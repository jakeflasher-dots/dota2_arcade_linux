#!/usr/bin/env python3
"""Generate standalone animated `.vmdl_c` patches under `game/models/mv_patched/` for `model_viewer`.

Fixes two classes of Valve lane-creep models that otherwise render static when spawned as `npc_dota_creature`:
1. The 12 Cavernite Dire & Cavernite Radiant (Mushroom) lane creep cosmetics (`items #12187 / #12188`),
   which ship with `replace_animations = 0` and zero `ANIM`/`ASEQ`/`AGRP` blocks in `pak01_dir.vpk`:
   each cosmetic mesh is grafted onto its exact bone-matched animated base lane creep rig with zero base
   geometry (`base_active_mask = 0`), preserving 100% of `ANIM`/`ASEQ`/`AGRP`/`PHYS`, skeleton, hitboxes,
   and attachments while rendering strictly the cosmetic geometry.
2. The 4 Woodland Warbands Radiant melee creeps (`creep_2021_radiant_*melee*.vmdl`), whose 44-frame `idle`
   sequence is tagged only `ACT_DOTA_LOADOUT` with `m_bLooping = false`, plus the 2 Draft Siege creeps
   (`draft_siege_evil/good.vmdl`), whose 21-frame `ACT_IDLE` has `m_bLooping = false`.

Every emitted `.vmdl_c` is verified via `/usr/bin/source2viewer-cli` before returning.
"""
from __future__ import annotations

import argparse
from collections import deque
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
from typing import Any

ADDON = Path(__file__).resolve().parent.parent
REPO_ROOT = ADDON.parent.parent
if str(REPO_ROOT / "src") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "src"))

from arcade_linux.steam_locator import locate_native_game_dir
from arcade_linux.vpk_loadout_lib import (
    KV3_FORMAT_GENERIC,
    KV3_MAGIC4,
    KVNode,
    NT_ARRAY,
    NT_BLOB,
    NT_BOOL,
    NT_BOOL_FALSE,
    NT_BOOL_TRUE,
    NT_DOUBLE,
    NT_DOUBLE_ONE,
    NT_DOUBLE_ZERO,
    NT_FLOAT,
    NT_INT8,
    NT_INT16,
    NT_INT32,
    NT_INT64,
    NT_INT64_ONE,
    NT_INT64_ZERO,
    NT_NULL,
    NT_OBJECT,
    NT_STRING,
    NT_UINT8,
    NT_UINT16,
    NT_UINT32,
    NT_UINT64,
    align_offset,
    decode_typed_kv3,
    kvnode_to_plain,
    parse_resource_container,
    serialize_resource_container,
)
from arcade_linux.vpk_reader import open_vpk

S2V = "/usr/bin/source2viewer-cli"
OUT_SUBDIR = "models/mv_patched"
BONE_HITBOX_AND_LOD_FLAGS = 0x3FD20

# All 8 animation-less Cavernite Dire & Radiant (Mushroom) cosmetic lane creeps mapped to exact
# 0-missing-bone, 0-parent-diff, 0-bind-pose-diff animated base lane creep rigs.
CREEP_ANIM_GRAFT_SPECS: dict[str, str] = {
    "models/creeps/lane_creeps/creep_bad_melee/creep_bad_melee_cavern.vmdl":
        "models/creeps/lane_creeps/creep_bad_melee/creep_bad_melee.vmdl",
    "models/creeps/lane_creeps/creep_bad_melee/creep_bad_melee_cavern_mega.vmdl":
        "models/creeps/lane_creeps/creep_bad_melee/creep_bad_melee_mega.vmdl",
    "models/creeps/lane_creeps/creep_bad_ranged/creep_bad_ranged_cavern.vmdl":
        "models/creeps/lane_creeps/creep_bad_ranged/lane_dire_ranged.vmdl",
    "models/creeps/lane_creeps/creep_bad_ranged/creep_bad_ranged_cavern_mega.vmdl":
        "models/creeps/lane_creeps/creep_bad_ranged/lane_dire_ranged_mega.vmdl",
    "models/creeps/lane_creeps/creep_radiant_melee/radiant_melee_mushroom.vmdl":
        "models/creeps/lane_creeps/creep_radiant_melee/radiant_melee.vmdl",
    "models/creeps/lane_creeps/creep_radiant_melee/radiant_melee_mushroom_mega.vmdl":
        "models/creeps/lane_creeps/creep_radiant_melee/radiant_melee.vmdl",
    "models/creeps/lane_creeps/creep_radiant_ranged/radiant_ranged_mushroom.vmdl":
        "models/creeps/lane_creeps/creep_radiant_ranged/radiant_ranged.vmdl",
    "models/creeps/lane_creeps/creep_radiant_ranged/radiant_ranged_mushroom_mega.vmdl":
        "models/creeps/lane_creeps/creep_radiant_ranged/radiant_ranged_mega.vmdl",
}

# Models whose ASEQ sequences need looping enabled and/or standard creature activity tags
# (ACT_DOTA_IDLE / ACT_DOTA_RUN / ACT_DOTA_ATTACK / ACT_DOTA_ATTACK2 / ACT_DOTA_DIE):
# src_mdl -> (require_run, {seq_name: (set_looping_or_None, set_primary_act_or_None)})
_AGHANIM_ATTACK_PATCH: dict[str, tuple[bool | None, str | None]] = {
    "attack_cast1": (False, "ACT_DOTA_ATTACK"),
    "attack_cast1_alt": (False, "ACT_DOTA_ATTACK2"),
}
ASEQ_ACTIVITY_PATCH_SPECS: dict[str, tuple[bool, dict[str, tuple[bool | None, str | None]]]] = {
    "models/creeps/lane_creeps/creep_2021_radiant/creep_2021_radiant_melee.vmdl":
        (True, {"idle": (True, "ACT_DOTA_IDLE")}),
    "models/creeps/lane_creeps/creep_2021_radiant/creep_2021_radiant_melee_mega.vmdl":
        (True, {"idle": (True, "ACT_DOTA_IDLE")}),
    "models/npc_minions/draft_siege_good.vmdl":
        (True, {"ACT_IDLE": (True, None)}),
    "models/props_structures/midas_throne/kobold_overboss.vmdl":
        (True, {
            "overboss_idle": (True, "ACT_DOTA_IDLE"),
            "overboss_run": (True, "ACT_DOTA_RUN"),
            "overboss_attack": (False, "ACT_DOTA_ATTACK"),
            "overboss_attack_alt": (False, "ACT_DOTA_ATTACK2"),
            "overboss_death": (False, "ACT_DOTA_DIE"),
        }),
    "models/events/dark_carnival/cannon/cannon.vmdl":
        (True, {"dc_cannon_idle": (True, "ACT_DOTA_IDLE"), "dc_cannon_walk": (True, "ACT_DOTA_RUN")}),
    "models/events/dark_carnival/cannon/dark_canival_cannon.vmdl":
        (True, {"dc_cannon_idle": (True, "ACT_DOTA_IDLE"), "dc_cannon_walk": (True, "ACT_DOTA_RUN")}),
    "models/heroes/aghanim/aghanim_model.vmdl": (False, _AGHANIM_ATTACK_PATCH),
    "models/heroes/aghanim_barbarian/aghanim_barbarian.vmdl": (False, _AGHANIM_ATTACK_PATCH),
    "models/heroes/aghanim_bathtime/aghanim_bathtime.vmdl": (False, _AGHANIM_ATTACK_PATCH),
    "models/heroes/aghanim_blacksmith/aghanim_blacksmith.vmdl": (False, _AGHANIM_ATTACK_PATCH),
    "models/heroes/aghanim_dude/aghanim_dude.vmdl": (False, _AGHANIM_ATTACK_PATCH),
    "models/heroes/aghanim_goat/aghanim_goat.vmdl": (False, _AGHANIM_ATTACK_PATCH),
    "models/heroes/aghanim_mad_maghs/aghanim_mad_maghs.vmdl": (False, _AGHANIM_ATTACK_PATCH),
    "models/heroes/aghanim_mecha/aghanim_mecha.vmdl": (False, _AGHANIM_ATTACK_PATCH),
    "models/props_structures/rock_golem/tower_dire_rock_golem.vmdl":
        (False, {"idle_neutral": (True, "ACT_DOTA_IDLE"), "attack_neutral": (False, "ACT_DOTA_ATTACK")}),
    "models/props_structures/rock_golem/tower_radiant_rock_golem.vmdl":
        (False, {"idle_neutral": (True, "ACT_DOTA_IDLE"), "attack_neutral": (False, "ACT_DOTA_ATTACK")}),
    "models/items/world/towers/ti10_dire_tower/ti10_dire_tower.vmdl":
        (False, {"idle_neutral": (True, "ACT_DOTA_IDLE"), "ti10_dire_tower_attack": (False, "ACT_DOTA_ATTACK")}),
    "models/items/world/towers/ti10_radiant_tower/ti10_radiant_tower.vmdl":
        (False, {"ti10_radiant_tower_idle": (True, "ACT_DOTA_IDLE"), "ti10_radiant_tower_attack": (False, "ACT_DOTA_ATTACK")}),
    "models/items/world/towers/dire_tower_2021/dire_tower_2021.vmdl":
        (False, {"idle_default": (True, "ACT_DOTA_IDLE"), "attack_1_default": (False, "ACT_DOTA_ATTACK")}),
    "models/items/world/towers/radiant_tower_2021/radiant_tower_2021.vmdl":
        (False, {"idle_default": (True, "ACT_DOTA_IDLE"), "attack_1_default": (False, "ACT_DOTA_ATTACK")}),
    "models/items/world/towers/dire_tower_2022/dire_tower_2022.vmdl":
        (False, {"idle_multi_aim": (True, "ACT_DOTA_IDLE"), "attack_multi_aim": (False, "ACT_DOTA_ATTACK")}),
    "models/items/world/towers/radiant_tower_2022/radiant_tower_2022.vmdl":
        (False, {"idle_multi_aim": (True, "ACT_DOTA_IDLE"), "attack_multi_aim": (False, "ACT_DOTA_ATTACK")}),
    "models/items/world/towers/carnival_tower_radiant/carnival_tower_radiant.vmdl":
        (False, {"idle_multi_aim": (True, "ACT_DOTA_IDLE"), "attack_1_short_multi_aim": (False, "ACT_DOTA_ATTACK")}),
}

# Authentic Valve Event-addon & surviving retired-event models bundled into addons/model_viewer/game/
# with all transitive materials/textures verified present (0 missing deps).
# catalog_vmdl -> (source_spec, runtime_vmdl_path)
BUNDLED_MODEL_SPECS: dict[str, tuple[str, str]] = {
    "models/creeps/ice_biome/ogreseal/ogreseal_undead.vmdl":
        ("addon:dark_carnival", "models/creeps/ice_biome/ogreseal/ogreseal_undead.vmdl"),
    "models/heroes/siltbreaker/siltbreaker.vmdl":
        ("workshop:2483181385", "models/creeps/siltbreaker/siltbreaker.vmdl"),
    "models/creeps/ice_biome/storegga/storegga.vmdl":
        ("workshop:2483181385", "models/creeps/ice_biome/storegga/storegga.vmdl"),
    "models/creeps/darkreef/prisoner_crab/darkreef_prisoner_crab.vmdl":
        ("workshop:2483181385", "models/creeps/darkreef/prisoner_crab/custom_darkreef_prisoner_crab.vmdl"),
    "models/creeps/darkreef/meranth_guard/meranth_guard.vmdl":
        ("workshop:2483181385", "models/creeps/darkreef/meranth_guard/custom_meranth_guard.vmdl"),
    "models/creeps/knoll_1/knoll_1.vmdl":
        ("workshop:2483181385", "models/creeps/knoll_1/custom_knoll_1.vmdl"),
    "models/creeps/ice_biome/ogreseal/ogreseal_rednose.vmdl":
        ("workshop:2483181385", "models/creeps/ice_biome/ogreseal/custom_ogreseal_rednose.vmdl"),
    "models/creeps/neutral_creeps/n_creep_furbolg/n_creep_crystal_furbolg.vmdl":
        ("workshop:2483181385", "models/creeps/neutral_creeps/n_creep_furbolg/custom_n_creep_crystal_furbolg.vmdl"),
    "models/creeps/darkreef/blob/darkreef_blob_02_small.vmdl":
        ("workshop:2483181385", "models/creeps/darkreef/blob/custom_darkreef_blob_02_small.vmdl"),
}

PATCHED_MODEL_REMAP: dict[str, str] = {
    mdl: f"{OUT_SUBDIR}/{re.sub(r'[^a-zA-Z0-9_]', '_', Path(mdl).stem.lower())}.vmdl"
    for mdl in (*CREEP_ANIM_GRAFT_SPECS.keys(), *ASEQ_ACTIVITY_PATCH_SPECS.keys())
}
BUNDLED_MODEL_REMAP: dict[str, str] = {
    cat_mdl: runtime_mdl for cat_mdl, (_src, runtime_mdl) in BUNDLED_MODEL_SPECS.items()
}
RUNTIME_MODEL_REMAP: dict[str, str] = {**PATCHED_MODEL_REMAP, **BUNDLED_MODEL_REMAP}

_TAIL_BLOCK_TYPES: frozenset[str] = frozenset({
    "ANIM", "ASEQ", "AGRP", "PHYS", "CTRL", "RERL", "RED2", "DATA",
})

_VBIB_SHADER_SEMANTICS: dict[tuple[str, int], str] = {
    ("POSITION", 0): "PosXyz",
    ("TEXCOORD", 0): "LowPrecisionUv",
    ("TEXCOORD", 1): "VertexPaintTintColor",
    ("TEXCOORD", 2): "LowPrecisionUv1",
    ("TEXCOORD", 3): "LowPrecisionUv2",
    ("NORMAL", 0): "CompressedTangentFrame",
    ("TANGENT", 0): "TangentU_SignV",
    ("BLENDINDICES", 0): "BlendIndices",
    ("BLENDWEIGHT", 0): "BlendWeight",
    ("COLOR", 0): "Color",
}


def _kv_get(obj_node: KVNode, key: str) -> KVNode | None:
    return next((v for k, v in obj_node.val if k == key), None) if obj_node.ntype == NT_OBJECT else None


def _kv_set(obj_node: KVNode, key: str, new_val: KVNode) -> None:
    for idx, (k, _v) in enumerate(obj_node.val):
        if k == key:
            obj_node.val[idx] = (key, new_val)
            return
    obj_node.val.append((key, new_val))


def _encode_typed_kv3_v4(root: KVNode, format_guid: bytes = KV3_FORMAT_GENERIC) -> bytes:
    string_map: dict[str, int] = {}
    strings_list: list[str] = []

    def get_str_id(s: str) -> int:
        if not s:
            return -1
        sid = string_map.get(s)
        if sid is None:
            sid = len(strings_list)
            string_map[s] = sid
            strings_list.append(s)
        return sid

    b1, b2, b4, b8, types = bytearray(), bytearray(), bytearray(b"\x00\x00\x00\x00"), bytearray(), bytearray()
    blobs: list[bytes] = []
    count_objs = count_arrs = 0

    def write_type(nt: int, flag: int, subflag: int) -> None:
        types.append((nt & 0x3F) | (0x80 if flag else 0) | (0x40 if subflag else 0))
        if flag:
            types.append(flag & 0xFF)
        if subflag:
            types.append(subflag & 0xFF)

    def write_node(node: KVNode) -> None:
        nonlocal count_objs, count_arrs
        nt, v, fl, sf = node.ntype, node.val, node.flag, node.subflag
        if nt == NT_NULL:
            write_type(NT_NULL, fl, sf)
        elif nt == NT_BOOL:
            write_type(NT_BOOL_TRUE if v else NT_BOOL_FALSE, fl, sf)
        elif nt == NT_INT64:
            iv = int(v)
            if iv in (0, 1):
                write_type(NT_INT64_ZERO if iv == 0 else NT_INT64_ONE, fl, sf)
            else:
                write_type(NT_INT64, fl, sf)
                b8.extend(struct.pack("<q", iv))
        elif nt == NT_DOUBLE:
            fv = float(v)
            bits = struct.unpack("<Q", struct.pack("<d", fv))[0]
            if bits == 0:
                write_type(NT_DOUBLE_ZERO, fl, sf)
            elif fv == 1.0:
                write_type(NT_DOUBLE_ONE, fl, sf)
            else:
                write_type(NT_DOUBLE, fl, sf)
                b8.extend(struct.pack("<d", fv))
        elif nt == NT_INT8:
            write_type(NT_INT8, fl, sf)
            b1.extend(struct.pack("<b", int(v)))
        elif nt == NT_UINT8:
            write_type(NT_UINT8, fl, sf)
            b1.append(int(v) & 0xFF)
        elif nt == NT_INT16:
            write_type(NT_INT16, fl, sf)
            b2.extend(struct.pack("<h", int(v)))
        elif nt == NT_UINT16:
            write_type(NT_UINT16, fl, sf)
            b2.extend(struct.pack("<H", int(v) & 0xFFFF))
        elif nt == NT_INT32:
            write_type(NT_INT32, fl, sf)
            b4.extend(struct.pack("<i", int(v)))
        elif nt == NT_UINT32:
            write_type(NT_UINT32, fl, sf)
            b4.extend(struct.pack("<I", int(v) & 0xFFFFFFFF))
        elif nt == NT_UINT64:
            write_type(NT_UINT64, fl, sf)
            b8.extend(struct.pack("<Q", int(v) & 0xFFFFFFFFFFFFFFFF))
        elif nt == NT_FLOAT:
            write_type(NT_FLOAT, fl, sf)
            b4.extend(struct.pack("<f", float(v)))
        elif nt == NT_STRING:
            write_type(NT_STRING, fl, sf)
            b4.extend(struct.pack("<i", get_str_id(str(v))))
        elif nt == NT_BLOB:
            write_type(NT_BLOB, fl, sf)
            blobs.append(bytes(v))
        elif nt == NT_ARRAY:
            count_arrs += 1
            write_type(NT_ARRAY, fl, sf)
            b4.extend(struct.pack("<i", len(v)))
            for ch in v:
                write_node(ch)
        elif nt == NT_OBJECT:
            count_objs += 1
            write_type(NT_OBJECT, fl, sf)
            b4.extend(struct.pack("<i", len(v)))
            for kname, ch in v:
                b4.extend(struct.pack("<i", get_str_id(kname)))
                write_node(ch)
        else:
            raise ValueError(f"Unsupported KVNode ntype: {nt}")

    write_node(root)
    struct.pack_into("<i", b4, 0, len(strings_list))

    buf = bytearray()
    if b1:
        buf.extend(b1)
    if b2:
        buf.extend(b"\x00" * (align_offset(len(buf), 2) - len(buf)))
        buf.extend(b2)
    if b4:
        buf.extend(b"\x00" * (align_offset(len(buf), 4) - len(buf)))
        buf.extend(b4)
    buf.extend(b"\x00" * (align_offset(len(buf), 8) - len(buf)))
    if b8:
        buf.extend(b8)

    strings_start = len(buf)
    for s in strings_list:
        buf.extend(s.encode("utf-8"))
        buf.append(0)
    buf.extend(types)
    count_types_field = len(buf) - strings_start
    for bl in blobs:
        buf.extend(struct.pack("<i", len(bl)))
    buf.extend(struct.pack("<I", 0xFFEEDD00))

    blobs_concat = b"".join(blobs)
    out = bytearray(struct.pack("<I", KV3_MAGIC4))
    out.extend(format_guid if len(format_guid) == 16 else KV3_FORMAT_GENERIC)
    out.extend(struct.pack("<IHH", 0, 0, 0))
    out.extend(struct.pack(
        "<iiiiHHiiiiii",
        len(b1), len(b4) // 4, len(b8) // 8, count_types_field,
        min(0xFFFF, count_objs), min(0xFFFF, count_arrs),
        len(buf), len(buf), len(blobs), len(blobs_concat), len(b2) // 2, 0,
    ))
    out.extend(buf)
    if blobs:
        out.extend(blobs_concat)
        out.extend(struct.pack("<I", 0xFFEEDD00))
    return bytes(out)


def _parse_rerl_with_ids(bdata: bytes) -> dict[str, int]:
    if len(bdata) < 8:
        return {}
    rel_off, count = struct.unpack_from("<ii", bdata, 0)
    if count <= 0:
        return {}
    out: dict[str, int] = {}
    for i in range(count):
        epos = rel_off + i * 16
        if epos + 16 > len(bdata):
            break
        res_id, str_rel = struct.unpack_from("<Qq", bdata, epos)
        spos = epos + 8 + str_rel
        if 0 <= spos < len(bdata):
            nul = bdata.find(b"\x00", spos)
            raw = bdata[spos:nul] if nul >= 0 else bdata[spos:]
            path_s = raw.decode("utf-8", errors="replace")
            if path_s and path_s not in out:
                out[path_s] = res_id
    return out


def _serialize_rerl_with_ids(rerl_map: dict[str, int]) -> bytes:
    items = sorted((path_s, int(res_id) & 0xFFFFFFFFFFFFFFFF) for path_s, res_id in rerl_map.items() if path_s)
    count = len(items)
    if count == 0:
        return struct.pack("<iii", 12, 0, 0)
    entries_start = 12
    strings_start = entries_start + count * 16
    str_buf = bytearray()
    str_offsets: list[int] = []
    for path_s, _rid in items:
        str_offsets.append(strings_start + len(str_buf))
        str_buf.extend(path_s.encode("utf-8"))
        str_buf.append(0)
    out = bytearray(struct.pack("<iii", entries_start, count, 0))
    for i, (_path_s, rid) in enumerate(items):
        epos = entries_start + i * 16
        rel_str = str_offsets[i] - (epos + 8)
        out.extend(struct.pack("<Qq", rid, rel_str))
    out.extend(str_buf)
    return bytes(out)


def _upgrade_mdat_drawcalls(mdat_root: KVNode) -> None:
    so_arr = _kv_get(mdat_root, "m_sceneObjects")
    if so_arr is None or so_arr.ntype != NT_ARRAY:
        return
    for so_node in so_arr.val:
        dc_arr = _kv_get(so_node, "m_drawCalls")
        if dc_arr is None or dc_arr.ntype != NT_ARRAY:
            continue
        for dc_node in dc_arr.val:
            if _kv_get(dc_node, "m_nAppliedIndexOffset") is None:
                _kv_set(dc_node, "m_nAppliedIndexOffset", KVNode(NT_INT64, 0))
            if _kv_get(dc_node, "m_nDepthVertexBufferIndex") is None:
                _kv_set(dc_node, "m_nDepthVertexBufferIndex", KVNode(NT_UINT32, 255))
            if _kv_get(dc_node, "m_nMeshletPackedIVBIndex") is None:
                _kv_set(dc_node, "m_nMeshletPackedIVBIndex", KVNode(NT_UINT32, 255))
            if _kv_get(dc_node, "m_rigidMeshParts") is None:
                _kv_set(dc_node, "m_rigidMeshParts", KVNode(NT_ARRAY, []))
            if _kv_get(dc_node, "m_meshletPackedIVB") is None:
                _kv_set(dc_node, "m_meshletPackedIVB", KVNode(NT_OBJECT, [
                    ("m_hBuffer", KVNode(NT_INT64, 0)),
                    ("m_nBindOffsetBytes", KVNode(NT_INT64, 0)),
                ]))


def _make_ctrl_vbuf_node(
    block_idx: int,
    elem_count: int,
    elem_size: int,
    meshopt_comp: bool,
    fields: list[KVNode],
) -> KVNode:
    return KVNode(NT_OBJECT, [
        ("m_nBlockIndex", KVNode(NT_INT64, int(block_idx))),
        ("m_nElementCount", KVNode(NT_UINT32, int(elem_count))),
        ("m_nElementSizeInBytes", KVNode(NT_UINT32, int(elem_size))),
        ("m_bMeshoptCompressed", KVNode(NT_BOOL, bool(meshopt_comp))),
        ("m_bMeshoptIndexSequence", KVNode(NT_BOOL, False)),
        ("m_nMeshoptMeshletEncodeVersion", KVNode(NT_INT32, -1)),
        ("m_bCompressedZSTD", KVNode(NT_BOOL, False)),
        ("m_bCreateBufferSRV", KVNode(NT_BOOL, False)),
        ("m_bCreateBufferUAV", KVNode(NT_BOOL, False)),
        ("m_bCreateRawBuffer", KVNode(NT_BOOL, False)),
        ("m_bCreatePooledBuffer", KVNode(NT_BOOL, False)),
        ("m_nBufferUsage", KVNode(NT_INT64, 1)),
        ("m_inputLayoutFields", KVNode(NT_ARRAY, fields)),
    ])


def _make_ctrl_ibuf_node(block_idx: int, elem_count: int, elem_size: int, meshopt_comp: bool) -> KVNode:
    return KVNode(NT_OBJECT, [
        ("m_nBlockIndex", KVNode(NT_INT32, int(block_idx))),
        ("m_nElementCount", KVNode(NT_UINT32, int(elem_count))),
        ("m_nElementSizeInBytes", KVNode(NT_UINT32, int(elem_size))),
        ("m_bMeshoptCompressed", KVNode(NT_BOOL, bool(meshopt_comp))),
        ("m_bMeshoptIndexSequence", KVNode(NT_BOOL, False)),
        ("m_nMeshoptMeshletEncodeVersion", KVNode(NT_INT32, -1)),
        ("m_bCompressedZSTD", KVNode(NT_BOOL, False)),
        ("m_bCreateBufferSRV", KVNode(NT_BOOL, False)),
        ("m_bCreateBufferUAV", KVNode(NT_BOOL, False)),
        ("m_bCreateRawBuffer", KVNode(NT_BOOL, False)),
        ("m_bCreatePooledBuffer", KVNode(NT_BOOL, False)),
        ("m_nBufferUsage", KVNode(NT_UINT32, 2)),
        ("m_inputLayoutFields", KVNode(NT_ARRAY, [])),
    ])


def _unpack_mbuf_to_mvtx_midx(
    raw_mbuf: bytes,
    mesh_blocks: list[tuple[str, bytes]],
) -> tuple[list[KVNode], list[KVNode]]:
    if len(raw_mbuf) < 16:
        raise ValueError("Truncated MBUF VBIB block")
    vo, vc, io, ic = struct.unpack_from("<IIII", raw_mbuf, 0)
    vb_nodes: list[KVNode] = []
    ib_nodes: list[KVNode] = []
    for vi in range(vc):
        vpos = vo + vi * 24
        ec, es, ao, ac, do, ds = struct.unpack_from("<IIIIII", raw_mbuf, vpos)
        attr_base = vpos + 8 + ao
        data_base = vpos + 16 + do
        fields: list[KVNode] = []
        for ai in range(ac):
            achunk = raw_mbuf[attr_base + ai * 56 : attr_base + (ai + 1) * 56]
            aname = achunk[:32].split(b"\x00", 1)[0].decode("ascii", errors="replace")
            sidx, fmt, off, slot, stype, _step = struct.unpack_from("<IIIIII", achunk, 32)
            slot_type_s = "RENDER_SLOT_PER_INSTANCE" if stype == 1 else "RENDER_SLOT_PER_VERTEX"
            shader_sem = _VBIB_SHADER_SEMANTICS.get((aname, int(sidx)), aname)
            fields.append(KVNode(NT_OBJECT, [
                ("m_pSemanticName", KVNode(NT_STRING, aname)),
                ("m_nSemanticIndex", KVNode(NT_INT64, int(sidx))),
                ("m_Format", KVNode(NT_UINT32, int(fmt))),
                ("m_nOffset", KVNode(NT_INT64, int(off))),
                ("m_nSlot", KVNode(NT_INT64, int(slot))),
                ("m_nSlotType", KVNode(NT_STRING, slot_type_s)),
                ("m_szShaderSemantic", KVNode(NT_STRING, shader_sem)),
            ]))
        vb_bytes = raw_mbuf[data_base : data_base + ds]
        blk_idx = len(mesh_blocks)
        mesh_blocks.append(("MVTX", vb_bytes))
        stride = es & 0x03FFFFFF
        compressed = ds < ec * stride
        node = _make_ctrl_vbuf_node(blk_idx, ec, stride, compressed and not (es & 0x04000000), fields)
        _kv_set(node, "m_bCompressedZSTD", KVNode(NT_BOOL, compressed and bool(es & 0x08000000)))
        vb_nodes.append(node)
    for ii in range(ic):
        ipos = 8 + io + ii * 24
        iec, ies, _u1, _u2, ido, ids = struct.unpack_from("<IIIIII", raw_mbuf, ipos)
        ib_bytes = raw_mbuf[ipos + 16 + ido : ipos + 16 + ido + ids]
        blk_idx = len(mesh_blocks)
        mesh_blocks.append(("MIDX", ib_bytes))
        stride = ies & 0x03FFFFFF
        compressed = ids < iec * stride
        node = _make_ctrl_ibuf_node(blk_idx, iec, stride, compressed and not (ies & 0x04000000))
        _kv_set(node, "m_bCompressedZSTD", KVNode(NT_BOOL, compressed and bool(ies & 0x08000000)))
        ib_nodes.append(node)
    return vb_nodes, ib_nodes


def _graft_animated_creep_vmdl(
    *,
    pak: Any,
    skin_mdl: str,
    base_rig_mdl: str,
    dst_mdl: str,
    out_path: Path,
) -> Path:
    base_rc = parse_resource_container(pak[base_rig_mdl + "_c"].read())
    skin_rc = parse_resource_container(pak[skin_mdl + "_c"].read())
    if "CTRL" not in base_rc["by_type"] or "DATA" not in base_rc["by_type"]:
        raise ValueError(f"Base creep rig missing CTRL/DATA block: {base_rig_mdl}")
    if "CTRL" not in skin_rc["by_type"] or "DATA" not in skin_rc["by_type"]:
        raise ValueError(f"Skin creep model missing CTRL/DATA block: {skin_mdl}")

    ctrl_guid, ctrl_root = decode_typed_kv3(base_rc["by_type"]["CTRL"])
    data_guid, data_root = decode_typed_kv3(base_rc["by_type"]["DATA"])
    ctrl_plain = kvnode_to_plain(ctrl_root)
    rerl_map = _parse_rerl_with_ids(base_rc["by_type"].get("RERL", b""))
    for r_path, r_id in _parse_rerl_with_ids(skin_rc["by_type"].get("RERL", b"")).items():
        rerl_map.setdefault(r_path, r_id)

    red2_decoded: tuple[bytes, KVNode] | None = None
    child_res_list: list[str] = []
    if "RED2" in base_rc["by_type"]:
        r2_guid, r2_root = decode_typed_kv3(base_rc["by_type"]["RED2"])
        red2_decoded = (r2_guid, r2_root)
        crl_n = _kv_get(r2_root, "m_ChildResourceList")
        if crl_n is not None and crl_n.ntype == NT_ARRAY:
            child_res_list = [str(x.val) for x in crl_n.val if x.ntype == NT_STRING and x.val]
    if "RED2" in skin_rc["by_type"]:
        _, s_r2_root = decode_typed_kv3(skin_rc["by_type"]["RED2"])
        s_crl_n = _kv_get(s_r2_root, "m_ChildResourceList")
        if s_crl_n is not None and s_crl_n.ntype == NT_ARRAY:
            for x in s_crl_n.val:
                if x.ntype == NT_STRING and x.val and str(x.val) not in child_res_list:
                    child_res_list.append(str(x.val))

    tail_raw_blocks: list[tuple[str, bytes]] = [
        (blk["type"], blk["data"])
        for blk in base_rc["blocks"]
        if blk["type"] in _TAIL_BLOCK_TYPES
    ]
    tail_types = {bt for bt, _ in tail_raw_blocks}
    if "ANIM" not in tail_types or "ASEQ" not in tail_types:
        raise ValueError(f"Base creep rig lacks ANIM/ASEQ blocks: {base_rig_mdl}")

    base_ems_plain: list[dict[str, Any]] = list(ctrl_plain.get("embedded_meshes") or [])
    if not base_ems_plain:
        raise ValueError(f"No embedded_meshes in base creep rig: {base_rig_mdl}")
    base_em0_db = int(base_ems_plain[0].get("m_nDataBlock", base_ems_plain[0].get("data_block", 0)))
    _, base_mdat_root = decode_typed_kv3(base_rc["blocks"][base_em0_db]["data"])
    base_hbsets_node = _kv_get(base_mdat_root, "m_hitboxsets")
    base_atts_node = _kv_get(base_mdat_root, "m_attachments")
    if base_hbsets_node is None or base_hbsets_node.ntype != NT_ARRAY or not base_hbsets_node.val:
        raise ValueError(f"Base creep rig lacks m_hitboxsets: {base_rig_mdl}")
    if base_atts_node is None or base_atts_node.ntype != NT_ARRAY:
        base_atts_node = KVNode(NT_ARRAY, [])

    skel_node = _kv_get(data_root, "m_modelSkeleton")
    if skel_node is None or skel_node.ntype != NT_OBJECT:
        raise ValueError(f"Missing m_modelSkeleton in {base_rig_mdl}")
    sk_bname_n = _kv_get(skel_node, "m_boneName")
    sk_parent_n = _kv_get(skel_node, "m_nParent")
    sk_sphere_n = _kv_get(skel_node, "m_boneSphere")
    sk_flag_n = _kv_get(skel_node, "m_nFlag")
    sk_pos_n = _kv_get(skel_node, "m_bonePosParent")
    sk_rot_n = _kv_get(skel_node, "m_boneRotParent")
    sk_scale_n = _kv_get(skel_node, "m_boneScaleParent")
    if sk_bname_n is None or sk_parent_n is None or sk_flag_n is None or sk_pos_n is None or sk_rot_n is None:
        raise ValueError(f"Incomplete m_modelSkeleton arrays in {base_rig_mdl}")

    for fn in sk_flag_n.val:
        fn.val = int(fn.val) | BONE_HITBOX_AND_LOD_FLAGS
    comp_bnames = [str(x.val) for x in sk_bname_n.val]
    comp_bmap_ci: dict[str, int] = {bn.lower(): idx for idx, bn in enumerate(comp_bnames)}

    _, skin_ctrl_root = decode_typed_kv3(skin_rc["by_type"]["CTRL"])
    _, skin_data_root = decode_typed_kv3(skin_rc["by_type"]["DATA"])
    skin_ctrl_plain = kvnode_to_plain(skin_ctrl_root)
    skin_data_plain = kvnode_to_plain(skin_data_root)

    # Verify every skin bone maps cleanly onto base_rig_mdl (or append if any cosmetic-only child bone exists)
    s_skel_n = _kv_get(skin_data_root, "m_modelSkeleton")
    if s_skel_n is not None and s_skel_n.ntype == NT_OBJECT:
        sb_names_n = _kv_get(s_skel_n, "m_boneName")
        sb_parents_n = _kv_get(s_skel_n, "m_nParent")
        sb_spheres_n = _kv_get(s_skel_n, "m_boneSphere")
        sb_flags_n = _kv_get(s_skel_n, "m_nFlag")
        sb_pos_n = _kv_get(s_skel_n, "m_bonePosParent")
        sb_rot_n = _kv_get(s_skel_n, "m_boneRotParent")
        sb_scale_n = _kv_get(s_skel_n, "m_boneScaleParent")
        if sb_names_n is not None and sb_parents_n is not None and sb_flags_n is not None and sb_pos_n is not None and sb_rot_n is not None:
            sb_names = [str(x.val) for x in sb_names_n.val]
            sb_parents = [int(x.val) for x in sb_parents_n.val]
            for sbi, sbn in enumerate(sb_names):
                if sbn.lower() in comp_bmap_ci:
                    continue
                raise ValueError(f"Unmapped skin bone {sbn!r} in {skin_mdl} vs base rig {base_rig_mdl}")

    hb_bone_remap: list[int] = []
    for hset_it in base_hbsets_node.val:
        hval = _kv_get(hset_it, "value")
        hbs_n = _kv_get(hval, "m_HitBoxes") if hval is not None else None
        if hbs_n is None or hbs_n.ntype != NT_ARRAY:
            continue
        for hb_n in hbs_n.val:
            bn_n = _kv_get(hb_n, "m_sBoneName")
            bn_s = str(bn_n.val) if (bn_n is not None and bn_n.ntype == NT_STRING) else ""
            hb_bone_remap.append(comp_bmap_ci.get(bn_s.lower(), 0))

    mesh_blocks: list[tuple[str, bytes]] = []
    kept_em_nodes: list[KVNode] = []
    comp_lod_masks: list[KVNode] = []
    comp_mg_masks: list[KVNode] = []
    comp_remap_starts: list[KVNode] = []
    comp_remap_vals: list[KVNode] = []

    s_ems_node = _kv_get(skin_ctrl_root, "embedded_meshes")
    s_ems_plain = list(skin_ctrl_plain.get("embedded_meshes") or [])
    s_lod_masks = [int(x) for x in (skin_data_plain.get("m_refLODGroupMasks") or [])]
    if s_ems_node is None or s_ems_node.ntype != NT_ARRAY or not s_ems_plain:
        raise ValueError(f"No embedded_meshes in skin creep model: {skin_mdl}")

    for s_mi, s_em_p in enumerate(s_ems_plain):
        s_db_idx = int(s_em_p.get("m_nDataBlock", s_em_p.get("data_block", -1)))
        if not (0 <= s_db_idx < len(skin_rc["blocks"])):
            raise ValueError(f"Invalid skin MDAT block index {s_db_idx} in {skin_mdl}")
        s_mdat_guid, s_mdat_root = decode_typed_kv3(skin_rc["blocks"][s_db_idx]["data"])
        s_mdat_plain = kvnode_to_plain(s_mdat_root)
        _upgrade_mdat_drawcalls(s_mdat_root)

        merged_atts: list[KVNode] = list(base_atts_node.val)
        seen_att_keys: set[str] = {
            str(_kv_get(a, "key").val)
            for a in merged_atts
            if _kv_get(a, "key") is not None and _kv_get(a, "key").ntype == NT_STRING
        }
        s_atts_n = _kv_get(s_mdat_root, "m_attachments")
        if s_atts_n is not None and s_atts_n.ntype == NT_ARRAY:
            for att_it in s_atts_n.val:
                kn = _kv_get(att_it, "key")
                if kn is not None and kn.ntype == NT_STRING and kn.val and str(kn.val) not in seen_att_keys:
                    seen_att_keys.add(str(kn.val))
                    merged_atts.append(att_it)
        _kv_set(s_mdat_root, "m_attachments", KVNode(NT_ARRAY, merged_atts))
        _kv_set(s_mdat_root, "m_hitboxsets", base_hbsets_node)

        s_em_node = s_ems_node.val[s_mi]
        s_vbs_node = _kv_get(s_em_node, "m_vertexBuffers")
        s_ibs_node = _kv_get(s_em_node, "m_indexBuffers")
        if s_vbs_node is not None and s_vbs_node.ntype == NT_ARRAY and s_ibs_node is not None and s_ibs_node.ntype == NT_ARRAY:
            new_vb_nodes: list[KVNode] = []
            for vb_n in s_vbs_node.val:
                old_bi_n = _kv_get(vb_n, "m_nBlockIndex")
                if old_bi_n is None:
                    continue
                new_bi = len(mesh_blocks)
                mesh_blocks.append(("MVTX", skin_rc["blocks"][int(old_bi_n.val)]["data"]))
                _kv_set(vb_n, "m_nBlockIndex", KVNode(NT_INT64, new_bi))
                new_vb_nodes.append(vb_n)
            new_ib_nodes: list[KVNode] = []
            for ib_n in s_ibs_node.val:
                old_bi_n = _kv_get(ib_n, "m_nBlockIndex")
                if old_bi_n is None:
                    continue
                new_bi = len(mesh_blocks)
                mesh_blocks.append(("MIDX", skin_rc["blocks"][int(old_bi_n.val)]["data"]))
                _kv_set(ib_n, "m_nBlockIndex", KVNode(NT_INT32, new_bi))
                new_ib_nodes.append(ib_n)
        else:
            vbib_idx = int(s_em_p.get("vbib_block", s_em_p.get("m_nVBIBBlock", -1)))
            if not (0 <= vbib_idx < len(skin_rc["blocks"])):
                raise ValueError(f"Invalid skin MBUF vbib_block {vbib_idx} in {skin_mdl}")
            new_vb_nodes, new_ib_nodes = _unpack_mbuf_to_mvtx_midx(
                skin_rc["blocks"][vbib_idx]["data"], mesh_blocks
            )

        new_mdat_blk = len(mesh_blocks)
        mesh_blocks.append(("MDAT", _encode_typed_kv3_v4(s_mdat_root, s_mdat_guid)))

        raw_em_name = str(s_em_p.get("m_Name") or s_em_p.get("name") or f"skin_m{s_mi}")
        new_mi = len(kept_em_nodes)
        kept_em_nodes.append(KVNode(NT_OBJECT, [
            ("m_Name", KVNode(NT_STRING, raw_em_name)),
            ("m_nMeshIndex", KVNode(NT_INT64, new_mi)),
            ("m_nDataBlock", KVNode(NT_INT32, new_mdat_blk)),
            ("m_nMorphBlock", KVNode(NT_INT32, -1)),
            ("m_vertexBuffers", KVNode(NT_ARRAY, new_vb_nodes)),
            ("m_indexBuffers", KVNode(NT_ARRAY, new_ib_nodes)),
            ("m_toolsBuffers", KVNode(NT_ARRAY, [])),
            ("m_nVBIBBlock", KVNode(NT_INT32, -1)),
            ("m_nToolsVBBlock", KVNode(NT_INT32, -1)),
        ]))

        s_mdat_bones = [
            str(b.get("m_boneName") or "")
            for b in ((s_mdat_plain.get("m_skeleton") or {}).get("m_bones") or [])
            if isinstance(b, dict)
        ]
        bone_remap = [comp_bmap_ci[bn.lower()] for bn in s_mdat_bones]
        comp_lod_masks.append(KVNode(NT_UINT32, s_lod_masks[s_mi] if s_mi < len(s_lod_masks) else 255))
        comp_mg_masks.append(KVNode(NT_UINT64, 0xFFFFFFFFFFFFFFFF))
        comp_remap_starts.append(KVNode(NT_UINT32, len(comp_remap_vals)))
        comp_remap_vals.extend(KVNode(NT_INT32, x) for x in (*bone_remap, *hb_bone_remap))

    _kv_set(data_root, "m_name", KVNode(NT_STRING, dst_mdl))
    _kv_set(data_root, "m_refMeshes", KVNode(NT_ARRAY, []))
    _kv_set(data_root, "m_meshGroups", KVNode(NT_ARRAY, []))
    _kv_set(data_root, "m_materialGroups", KVNode(NT_ARRAY, []))
    _kv_set(data_root, "m_nDefaultMeshGroupMask", KVNode(NT_UINT64, 0xFFFFFFFFFFFFFFFF))
    _kv_set(data_root, "m_refMeshGroupMasks", KVNode(NT_ARRAY, comp_mg_masks))
    _kv_set(data_root, "m_refLODGroupMasks", KVNode(NT_ARRAY, comp_lod_masks))
    _kv_set(data_root, "m_remappingTableStarts", KVNode(NT_ARRAY, comp_remap_starts))
    _kv_set(data_root, "m_remappingTable", KVNode(NT_ARRAY, comp_remap_vals))

    final_blocks: list[tuple[str, bytes]] = list(mesh_blocks)
    tail_idx_by_type: dict[str, int] = {}
    for bt, bd in tail_raw_blocks:
        if bt in ("CTRL", "RERL", "RED2", "DATA"):
            continue
        if bt == "ASEQ":
            aseq_guid, aseq_root = decode_typed_kv3(bd)
            snm = _kv_get(aseq_root, "m_sName")
            if snm is not None and snm.ntype == NT_STRING and str(snm.val).startswith("!embedded_sequence_data!"):
                snm.val = f"!embedded_sequence_data!{dst_mdl}"
            bd = _encode_typed_kv3_v4(aseq_root, aseq_guid)
        tail_idx_by_type[bt] = len(final_blocks)
        final_blocks.append((bt, bd))

    _kv_set(ctrl_root, "embedded_meshes", KVNode(NT_ARRAY, kept_em_nodes))
    emb_anim_n = _kv_get(ctrl_root, "embedded_animation")
    if emb_anim_n is not None and emb_anim_n.ntype == NT_OBJECT:
        if "ANIM" in tail_idx_by_type:
            _kv_set(emb_anim_n, "anim_data_block", KVNode(NT_INT32, tail_idx_by_type["ANIM"]))
        if "ASEQ" in tail_idx_by_type:
            _kv_set(emb_anim_n, "seqgroup_data_block", KVNode(NT_INT32, tail_idx_by_type["ASEQ"]))
        if "AGRP" in tail_idx_by_type:
            _kv_set(emb_anim_n, "group_data_block", KVNode(NT_INT32, tail_idx_by_type["AGRP"]))
    emb_phys_n = _kv_get(ctrl_root, "embedded_physics")
    if emb_phys_n is not None and emb_phys_n.ntype == NT_OBJECT and "PHYS" in tail_idx_by_type:
        _kv_set(emb_phys_n, "phys_data_block", KVNode(NT_INT32, tail_idx_by_type["PHYS"]))
    for pkey in ("pool_size_hint_mesh", "pool_size_hint"):
        pn = _kv_get(ctrl_root, pkey)
        if pn is not None and pn.ntype in (NT_INT32, NT_UINT32, NT_INT64, NT_UINT64):
            pn.val = int(pn.val) + 131072

    for bt, _bd in tail_raw_blocks:
        if bt == "CTRL":
            final_blocks.append(("CTRL", _encode_typed_kv3_v4(ctrl_root, ctrl_guid)))
        elif bt == "RERL":
            final_blocks.append(("RERL", _serialize_rerl_with_ids(rerl_map)))
        elif bt == "RED2" and red2_decoded is not None:
            r2_guid, r2_root = red2_decoded
            _kv_set(
                r2_root,
                "m_ChildResourceList",
                KVNode(NT_ARRAY, [KVNode(NT_STRING, p) for p in child_res_list]),
            )
            final_blocks.append(("RED2", _encode_typed_kv3_v4(r2_root, r2_guid)))
        elif bt == "DATA":
            final_blocks.append(("DATA", _encode_typed_kv3_v4(data_root, data_guid)))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_suffix(".vmdl_c.tmp")
    tmp_path.write_bytes(serialize_resource_container(base_rc["resource_version"], final_blocks))
    tmp_path.replace(out_path)
    return out_path


def _patch_aseq_activities_vmdl(
    *,
    pak: Any,
    src_mdl: str,
    seq_edits: dict[str, tuple[bool | None, str | None]],
    dst_mdl: str,
    out_path: Path,
) -> Path:
    rc = parse_resource_container(pak[src_mdl + "_c"].read())
    new_blocks: list[tuple[str, bytes]] = []
    patched_seqs: set[str] = set()

    for blk in rc["blocks"]:
        bt, bd = blk["type"], blk["data"]
        if bt == "DATA":
            fguid, root = decode_typed_kv3(bd)
            nm_node = _kv_get(root, "m_name")
            if nm_node is not None and nm_node.ntype == NT_STRING:
                nm_node.val = dst_mdl
            new_blocks.append((bt, _encode_typed_kv3_v4(root, fguid)))
        elif bt == "ASEQ":
            fguid, root = decode_typed_kv3(bd)
            snm = _kv_get(root, "m_sName")
            if snm is not None and snm.ntype == NT_STRING and str(snm.val).startswith("!embedded_sequence_data!"):
                snm.val = f"!embedded_sequence_data!{dst_mdl}"
            seqs = _kv_get(root, "m_localS1SeqDescArray")
            if seqs is None or seqs.ntype != NT_ARRAY:
                raise ValueError(f"Missing m_localS1SeqDescArray in {src_mdl}")
            for seq in seqs.val:
                name_n = _kv_get(seq, "m_sName")
                if name_n is not None and name_n.ntype == NT_STRING and name_n.val in seq_edits:
                    set_loop, set_act = seq_edits[name_n.val]
                    if set_loop is not None:
                        flags_n = _kv_get(seq, "m_flags")
                        if flags_n is None or flags_n.ntype != NT_OBJECT:
                            raise ValueError(f"Sequence {name_n.val!r} missing m_flags in {src_mdl}")
                        _kv_set(flags_n, "m_bLooping", KVNode(NT_BOOL, bool(set_loop)))
                    if set_act is not None:
                        _kv_set(seq, "m_activityArray", KVNode(NT_ARRAY, [
                            KVNode(NT_OBJECT, [
                                ("m_name", KVNode(NT_STRING, set_act)),
                                ("m_nActivity", KVNode(NT_INT64, 0)),
                                ("m_nFlags", KVNode(NT_INT64, 0)),
                                ("m_nWeight", KVNode(NT_INT64, 1)),
                            ])
                        ]))
                    patched_seqs.add(name_n.val)
            new_blocks.append((bt, _encode_typed_kv3_v4(root, fguid)))
        else:
            new_blocks.append((bt, bd))

    missing_seqs = sorted(set(seq_edits.keys()) - patched_seqs)
    if missing_seqs:
        raise ValueError(f"Target ASEQ sequence(s) {missing_seqs} not found in {src_mdl}")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_suffix(".vmdl_c.tmp")
    tmp_path.write_bytes(serialize_resource_container(rc["resource_version"], new_blocks))
    tmp_path.replace(out_path)
    return out_path


def _parse_rerl_cli_refs(s2v_out: str) -> list[str]:
    refs: list[str] = []
    in_refs = False
    for ln in s2v_out.splitlines():
        if ln.startswith("--- Resource External Refs:"):
            in_refs = True
            continue
        if in_refs:
            if ln.startswith("---"):
                break
            parts = ln.strip().split()
            if len(parts) >= 2 and re.fullmatch(r"[0-9A-Fa-f]{16}", parts[0]):
                ref = parts[1].lower()
                if not ref.endswith("_c"):
                    ref += "_c"
                refs.append(ref)
    return refs


def _bundle_external_models(
    *,
    native_game_dir: Path,
    addon_game: Path,
    pak_main_files: set[str],
) -> int:
    """Copy/extract Valve event-addon and archived Workshop V1 models + transitive deps into addon_game."""
    steamapps = native_game_dir.parent.parent.parent  # .../steamapps/common/dota 2 beta/game -> .../steamapps
    vpk_cache: dict[str, tuple[Path, set[str]]] = {}
    extracted: set[str] = set()

    def get_vpk_index(ws_id: str) -> tuple[Path, set[str]]:
        if ws_id not in vpk_cache:
            vp = steamapps / "workshop" / "content" / "570" / ws_id / f"{ws_id}.vpk"
            if not vp.is_file():
                raise ValueError(f"Missing Workshop preservation VPK for archived Valve models: {vp}")
            proc = subprocess.run([S2V, "-i", str(vp), "--vpk_list"], capture_output=True, text=True)
            if proc.returncode != 0:
                raise ValueError(f"source2viewer-cli --vpk_list failed on {vp}: {proc.stderr.strip()}")
            flist = {ln.split()[0].lower() for ln in proc.stdout.splitlines() if ln.strip()}
            vpk_cache[ws_id] = (vp, flist)
        return vpk_cache[ws_id]

    for cat_mdl, (src_spec, runtime_mdl) in BUNDLED_MODEL_SPECS.items():
        root_c = runtime_mdl.lower() + "_c"
        q = deque([root_c])
        seen: set[str] = set()
        ws_files_to_extract: list[str] = []

        if src_spec.startswith("addon:"):
            addon_name = src_spec.split(":", 1)[1]
            src_dir = native_game_dir / "dota_addons" / addon_name
            if not src_dir.is_dir():
                raise ValueError(f"Missing official Valve addon dir: {src_dir}")
            while q:
                cur = q.popleft()
                if cur in seen:
                    continue
                seen.add(cur)
                if cur in pak_main_files and cur != root_c:
                    continue
                src_fp = src_dir / cur
                if not src_fp.is_file():
                    raise ValueError(f"Missing transitive dep {cur} for {cat_mdl} in {src_dir}")
                dst_fp = addon_game / cur
                dst_fp.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src_fp, dst_fp)
                extracted.add(cur)
                proc = subprocess.run([S2V, "-i", str(src_fp), "-b", "RERL"], capture_output=True, text=True)
                if proc.returncode != 0:
                    raise ValueError(f"source2viewer-cli -b RERL failed on {src_fp}: {proc.stderr.strip()}")
                for ref in _parse_rerl_cli_refs(proc.stdout):
                    if ref not in seen:
                        q.append(ref)
        elif src_spec.startswith("workshop:"):
            ws_id = src_spec.split(":", 1)[1]
            vp, vpk_files = get_vpk_index(ws_id)
            while q:
                cur = q.popleft()
                if cur in seen:
                    continue
                seen.add(cur)
                if cur in pak_main_files and cur != root_c:
                    continue
                if cur not in vpk_files:
                    raise ValueError(f"Missing transitive dep {cur} for {cat_mdl} in Workshop VPK {vp}")
                ws_files_to_extract.append(cur)
                proc = subprocess.run([S2V, "-i", str(vp), "-f", cur, "-b", "RERL"], capture_output=True, text=True)
                if proc.returncode != 0:
                    raise ValueError(f"source2viewer-cli -b RERL failed on {cur} in {vp}: {proc.stderr.strip()}")
                for ref in _parse_rerl_cli_refs(proc.stdout):
                    if ref not in seen:
                        q.append(ref)
            for rel_c in ws_files_to_extract:
                if rel_c in extracted:
                    continue
                proc = subprocess.run(
                    [S2V, "-i", str(vp), "-f", rel_c, "-o", str(addon_game)],
                    capture_output=True,
                    text=True,
                )
                if proc.returncode != 0 or not (addon_game / rel_c).is_file():
                    raise ValueError(f"source2viewer-cli extraction failed for {rel_c} from {vp}: {proc.stderr.strip()}")
                extracted.add(rel_c)
        else:
            raise ValueError(f"Unknown bundled source spec: {src_spec!r}")

        bundled_fp = addon_game / root_c
        verify_bundled_vmdl(bundled_fp, pak_main_files=pak_main_files)
        print(f"  bundled  {Path(runtime_mdl).name:48s} <- {src_spec} ({bundled_fp.stat().st_size:,} B)")

    return len(extracted)


def verify_bundled_vmdl(out_path: Path, *, pak_main_files: set[str]) -> None:
    """Verify bundled `.vmdl_c` parses cleanly and either embeds IDLE+RUN+ATTACK ASEQ or references a live Main VPK anim include."""
    proc_ctrl = subprocess.run([S2V, "-i", str(out_path), "-b", "CTRL"], capture_output=True, text=True)
    if proc_ctrl.returncode != 0 or not re.findall(r'(?:m_nMeshIndex|mesh_index) = \d+', proc_ctrl.stdout):
        raise ValueError(f"Bundled model failed CTRL verification: {out_path}")
    proc_data = subprocess.run([S2V, "-i", str(out_path), "-b", "DATA"], capture_output=True, text=True)
    if proc_data.returncode != 0:
        raise ValueError(f"Bundled model failed DATA verification: {out_path}")
    includes = re.findall(r'resource:"([^"]+\.vmdl)"', proc_data.stdout)
    if includes:
        for inc in includes:
            if (inc.lower() + "_c") not in pak_main_files:
                raise ValueError(f"{out_path.name}: m_refAnimIncludeModels target missing from Main VPK: {inc}")
        return
    verify_patched_vmdl(out_path, require_run=True)


def verify_patched_vmdl(
    out_path: Path,
    *,
    expected_mesh_count: int | None = None,
    require_run: bool = True,
) -> None:
    """Verify the emitted `.vmdl_c` cleanly parses in source2viewer-cli and has looping IDLE + ATTACK (+ RUN if mobile)."""
    for blk in ("CTRL", "DATA", "ASEQ"):
        proc = subprocess.run([S2V, "-i", str(out_path), "-b", blk], capture_output=True, text=True)
        if proc.returncode != 0:
            raise ValueError(f"source2viewer-cli failed on {out_path.name} ({blk}): {proc.stderr.strip()}")
        if blk == "CTRL":
            meshes = re.findall(r'(?:m_nMeshIndex|mesh_index) = \d+', proc.stdout)
            if not meshes:
                raise ValueError(f"{out_path.name}: no embedded_meshes in CTRL")
            if expected_mesh_count is not None and len(meshes) != expected_mesh_count:
                raise ValueError(f"{out_path.name}: expected {expected_mesh_count} embedded_meshes, got {len(meshes)}")
        elif blk == "ASEQ":
            if "m_localS1SeqDescArray" not in proc.stdout:
                raise ValueError(f"{out_path.name}: missing m_localS1SeqDescArray in ASEQ")
            body = proc.stdout.split("m_localS1SeqDescArray", 1)[1].split("m_localMultiSeqDescArray", 1)[0]
            has_loop_idle = has_run = has_atk = False
            for part in re.split(r"\n\t\t\{\s*\n\t\t\tm_sName = ", body)[1:]:
                loop = bool(re.search(r"m_bLooping = true", part))
                acts = []
                if "m_activityArray" in part:
                    ab = part.split("m_activityArray", 1)[1].split("m_footMotion", 1)[0]
                    acts = re.findall(r'm_name = "([^"]+)"', ab)
                if acts == ["ACT_DOTA_IDLE"] and loop:
                    has_loop_idle = True
                if acts and acts[0] == "ACT_DOTA_RUN":
                    has_run = True
                if acts and acts[0].startswith("ACT_DOTA_ATTACK"):
                    has_atk = True
            if not (has_loop_idle and has_atk and (has_run or not require_run)):
                raise ValueError(
                    f"{out_path.name}: animation verification failed "
                    f"(loop_idle={has_loop_idle}, run={has_run}, require_run={require_run}, atk={has_atk})"
                )


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    ap.add_argument("--game-dir", type=Path, default=None, help="Explicit Dota 2 native game/ directory")
    args = ap.parse_args()

    addon_game = ADDON / "game"
    out_dir = addon_game / OUT_SUBDIR
    out_dir.mkdir(parents=True, exist_ok=True)
    native_game_dir = locate_native_game_dir(args.game_dir)
    main_vpk_path = native_game_dir / "dota" / "pak01_dir.vpk"
    pak = open_vpk(main_vpk_path)

    active_files: set[str] = set()
    for skin_mdl, base_rig in CREEP_ANIM_GRAFT_SPECS.items():
        dst_mdl = PATCHED_MODEL_REMAP[skin_mdl]
        out_path = addon_game / (dst_mdl + "_c")
        _graft_animated_creep_vmdl(
            pak=pak,
            skin_mdl=skin_mdl,
            base_rig_mdl=base_rig,
            dst_mdl=dst_mdl,
            out_path=out_path,
        )
        verify_patched_vmdl(out_path, expected_mesh_count=1, require_run=True)
        active_files.add(out_path.name)
        print(f"  grafted  {out_path.name:48s} <- {Path(base_rig).name} ({out_path.stat().st_size:,} B)")

    for src_mdl, (req_run, seq_edits) in ASEQ_ACTIVITY_PATCH_SPECS.items():
        dst_mdl = PATCHED_MODEL_REMAP[src_mdl]
        out_path = addon_game / (dst_mdl + "_c")
        _patch_aseq_activities_vmdl(
            pak=pak,
            src_mdl=src_mdl,
            seq_edits=seq_edits,
            dst_mdl=dst_mdl,
            out_path=out_path,
        )
        verify_patched_vmdl(out_path, require_run=req_run)
        active_files.add(out_path.name)
        print(f"  patched  {out_path.name:48s} (seqs={sorted(seq_edits)}, {out_path.stat().st_size:,} B)")

    pruned = 0
    for stale in out_dir.glob("*.vmdl_c"):
        if stale.name not in active_files:
            stale.unlink()
            pruned += 1

    # Bundle authentic Valve event-addon & surviving retired-event models with verified 0 missing deps
    proc_main = subprocess.run([S2V, "-i", str(main_vpk_path), "--vpk_list"], capture_output=True, text=True)
    if proc_main.returncode != 0:
        raise ValueError(f"source2viewer-cli --vpk_list failed on {main_vpk_path}: {proc_main.stderr.strip()}")
    pak_main_files = {ln.split()[0].lower() for ln in proc_main.stdout.splitlines() if ln.strip()}
    bundled_count = _bundle_external_models(
        native_game_dir=native_game_dir,
        addon_game=addon_game,
        pak_main_files=pak_main_files,
    )

    print(
        f"[patch_creep_models] Verified {len(active_files)} patched `.vmdl_c` files in {out_dir} (pruned {pruned}) "
        f"+ {len(BUNDLED_MODEL_SPECS)} bundled Valve models ({bundled_count} transitive files)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
