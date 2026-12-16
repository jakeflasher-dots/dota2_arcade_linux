#!/usr/bin/env python3
"""Standalone cold Source 2 `.vmdl_c` HitboxSet & Attachment patcher (`models/ot_hitbox_units/*.vmdl_c`).

Synthesizes lossless `default`, `select_low`, and `select_high` hitbox sets, `attach_hitloc` / `attach_attack1`
attachments, and `ACT_DOTA_RUN` sequence bindings for the 5 zero-hitbox Valve unit models. No-ops immediately on warm
runs when all 5 target `.vmdl_c` files already exist unless `--force` (`force=True`) is requested.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import struct
import sys
from typing import Any

SCRIPTS_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPTS_DIR.parents[2]
if str(REPO_ROOT / "src") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "src"))

from arcade_linux.steam_locator import locate_native_game_dir
from arcade_linux.vpk_loadout_lib import (
    ATTACHMENT_PATCH_UNIT_MODELS,
    COMPOSITE_CREEP_ANIM_GRAFT_SPECS,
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
    NT_INT16,
    NT_INT32,
    NT_INT64,
    NT_INT64_ONE,
    NT_INT64_ZERO,
    NT_INT8,
    NT_NULL,
    NT_OBJECT,
    NT_STRING,
    NT_UINT16,
    NT_UINT32,
    NT_UINT64,
    NT_UINT8,
    PATCHED_MODEL_REMAP,
    ZERO_HITBOX_UNIT_MODELS,
    align_offset,
    decode_typed_kv3,
    kvnode_to_plain,
    murmur2,
    parse_resource_container,
    serialize_resource_container,
)
from arcade_linux.vpk_reader import open_vpk

DEFAULT_ADDON_GAME_DIR = REPO_ROOT / "addons" / "outworld_tavern" / "game"
BONE_HITBOX_AND_LOD_FLAGS = 0x3FD20

ZERO_HITBOX_UNIT_MODEL_SET: frozenset[str] = frozenset(ZERO_HITBOX_UNIT_MODELS)
CREEP_2021_RADIANT_IDLE_PATCH_MODELS: frozenset[str] = frozenset({
    "models/creeps/lane_creeps/creep_2021_radiant/creep_2021_radiant_melee.vmdl",
    "models/creeps/lane_creeps/creep_2021_radiant/creep_2021_radiant_melee_mega.vmdl",
    "models/creeps/lane_creeps/creep_2021_radiant/creep_2021_radiant_flagbearer_melee.vmdl",
    "models/creeps/lane_creeps/creep_2021_radiant/creep_2021_radiant_flagbearer_melee_mega.vmdl",
})
MARS_MOLTEN_BORE_ARMOR = "models/items/mars/mars_divine_soldier_armor/mars_divine_soldier_armor.vmdl"
# Head-local eye surface centers. The retail particle adds its own two-unit forward offset.
MARS_EYE_SOCKETS = (
    ("attach_eye_l_fx", (2.32, 10.31, 4.59)),
    ("attach_eye_r_fx", (2.33, 10.32, -4.47)),
)
EXTRA_PATCHED_MODEL_REMAP: dict[str, str] = {
    mdl: f"models/ot_hitbox_units/{re.sub(r'[^a-zA-Z0-9_]', '_', Path(mdl).stem.lower())}.vmdl"
    for mdl in (*ATTACHMENT_PATCH_UNIT_MODELS, *COMPOSITE_CREEP_ANIM_GRAFT_SPECS.keys(), MARS_MOLTEN_BORE_ARMOR)
}
PATCHED_MODEL_REMAP.update(EXTRA_PATCHED_MODEL_REMAP)


def _encode_typed_kv3_v4(root: KVNode, format_guid: bytes = KV3_FORMAT_GENERIC) -> bytes:
    string_map: dict[str, int] = {}
    strings_list: list[str] = []

    def get_str_id(s: str) -> int:
        if not s:
            return -1
        sid = string_map.get(s)
        if sid is None:
            sid = len(strings_list); string_map[s] = sid; strings_list.append(s)
        return sid

    b1, b2, b4, b8, types = bytearray(), bytearray(), bytearray(b"\x00\x00\x00\x00"), bytearray(), bytearray()
    blobs: list[bytes] = []
    count_objs = count_arrs = 0

    def write_type(nt: int, flag: int, subflag: int) -> None:
        types.append((nt & 0x3F) | (0x80 if flag else 0) | (0x40 if subflag else 0))
        if flag: types.append(flag & 0xFF)
        if subflag: types.append(subflag & 0xFF)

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
                write_type(NT_INT64, fl, sf); b8.extend(struct.pack("<q", iv))
        elif nt == NT_DOUBLE:
            fv = float(v)
            bits = struct.unpack("<Q", struct.pack("<d", fv))[0]
            if bits == 0:
                write_type(NT_DOUBLE_ZERO, fl, sf)
            elif fv == 1.0:
                write_type(NT_DOUBLE_ONE, fl, sf)
            else:
                write_type(NT_DOUBLE, fl, sf); b8.extend(struct.pack("<d", fv))
        elif nt == NT_INT8:
            write_type(NT_INT8, fl, sf); b1.extend(struct.pack("<b", int(v)))
        elif nt == NT_UINT8:
            write_type(NT_UINT8, fl, sf); b1.append(int(v) & 0xFF)
        elif nt == NT_INT16:
            write_type(NT_INT16, fl, sf); b2.extend(struct.pack("<h", int(v)))
        elif nt == NT_UINT16:
            write_type(NT_UINT16, fl, sf); b2.extend(struct.pack("<H", int(v) & 0xFFFF))
        elif nt == NT_INT32:
            write_type(NT_INT32, fl, sf); b4.extend(struct.pack("<i", int(v)))
        elif nt == NT_UINT32:
            write_type(NT_UINT32, fl, sf); b4.extend(struct.pack("<I", int(v) & 0xFFFFFFFF))
        elif nt == NT_UINT64:
            write_type(NT_UINT64, fl, sf); b8.extend(struct.pack("<Q", int(v) & 0xFFFFFFFFFFFFFFFF))
        elif nt == NT_FLOAT:
            write_type(NT_FLOAT, fl, sf); b4.extend(struct.pack("<f", float(v)))
        elif nt == NT_STRING:
            write_type(NT_STRING, fl, sf); b4.extend(struct.pack("<i", get_str_id(str(v))))
        elif nt == NT_BLOB:
            write_type(NT_BLOB, fl, sf); blobs.append(bytes(v))
        elif nt == NT_ARRAY:
            count_arrs += 1; write_type(NT_ARRAY, fl, sf); b4.extend(struct.pack("<i", len(v)))
            for ch in v:
                write_node(ch)
        elif nt == NT_OBJECT:
            count_objs += 1; write_type(NT_OBJECT, fl, sf); b4.extend(struct.pack("<i", len(v)))
            for kname, ch in v:
                b4.extend(struct.pack("<i", get_str_id(kname))); write_node(ch)
        else:
            raise ValueError(f"Unsupported KVNode ntype: {nt}")

    write_node(root)
    struct.pack_into("<i", b4, 0, len(strings_list))

    buf = bytearray()
    if b1: buf.extend(b1)
    if b2: buf.extend(b"\x00" * (align_offset(len(buf), 2) - len(buf))); buf.extend(b2)
    if b4: buf.extend(b"\x00" * (align_offset(len(buf), 4) - len(buf))); buf.extend(b4)
    buf.extend(b"\x00" * (align_offset(len(buf), 8) - len(buf)))
    if b8: buf.extend(b8)

    strings_start = len(buf)
    for s in strings_list:
        buf.extend(s.encode("utf-8")); buf.append(0)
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
        out.extend(blobs_concat); out.extend(struct.pack("<I", 0xFFEEDD00))
    return bytes(out)


def _quat_conj_rotate(q: list[float], v: tuple[float, float, float]) -> tuple[float, float, float]:
    qx, qy, qz, qw = -float(q[0]), -float(q[1]), -float(q[2]), float(q[3])
    n = math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw)
    qx, qy, qz, qw = (qx / n, qy / n, qz / n, qw / n) if n > 1e-8 else (0.0, 0.0, 0.0, 1.0)
    vx, vy, vz = v
    tx, ty, tz = 2.0 * (qy * vz - qz * vy), 2.0 * (qz * vx - qx * vz), 2.0 * (qx * vy - qy * vx)
    return (vx + qw * tx + (qy * tz - qz * ty), vy + qw * ty + (qz * tx - qx * tz), vz + qw * tz + (qx * ty - qy * tx))


def _kv_get(obj_node: KVNode, key: str) -> KVNode | None:
    return next((v for k, v in obj_node.val if k == key), None) if obj_node.ntype == NT_OBJECT else None


def _kv_set(obj_node: KVNode, key: str, new_val: KVNode) -> None:
    for idx, (k, _v) in enumerate(obj_node.val):
        if k == key:
            obj_node.val[idx] = (key, new_val)
            return
    obj_node.val.append((key, new_val))


def _make_vec3_f32(x: float, y: float, z: float) -> KVNode:
    return KVNode(NT_ARRAY, [KVNode(NT_FLOAT, float(x)), KVNode(NT_FLOAT, float(y)), KVNode(NT_FLOAT, float(z))])


def _make_hitbox_node(
    hb_name: str, bone_name: str, min_b: tuple[float, float, float], max_b: tuple[float, float, float], hb_index: int
) -> KVNode:
    return KVNode(NT_OBJECT, [
        ("m_name", KVNode(NT_STRING, hb_name)),
        ("m_sSurfaceProperty", KVNode(NT_STRING, "default")),
        ("m_sBoneName", KVNode(NT_STRING, bone_name)),
        ("m_vMinBounds", _make_vec3_f32(*min_b)),
        ("m_vMaxBounds", _make_vec3_f32(*max_b)),
        ("m_flShapeRadius", KVNode(NT_FLOAT, 0.0)),
        ("m_nBoneNameHash", KVNode(NT_UINT32, murmur2(bone_name.lower().encode("utf-8")))),
        ("m_nGroupId", KVNode(NT_INT64, 0)),
        ("m_nShapeType", KVNode(NT_INT64, 0)),
        ("m_bTranslationOnly", KVNode(NT_BOOL, False)),
        ("m_CRC", KVNode(NT_UINT32, murmur2(f"{hb_name}:{bone_name}:{hb_index}".encode("utf-8")))),
        ("m_cRenderColor", KVNode(NT_ARRAY, [KVNode(NT_UINT8, 0) for _ in range(4)])),
        ("m_nHitBoxIndex", KVNode(NT_INT64, hb_index)),
    ])


def _make_hitboxset_entry(set_name: str, hitboxes: list[KVNode]) -> KVNode:
    return KVNode(NT_OBJECT, [
        ("key", KVNode(NT_STRING, set_name)),
        ("value", KVNode(NT_OBJECT, [
            ("m_name", KVNode(NT_STRING, set_name)),
            ("m_nNameHash", KVNode(NT_UINT32, murmur2(set_name.lower().encode("utf-8")))),
            ("m_HitBoxes", KVNode(NT_ARRAY, hitboxes)),
            ("m_SourceFilename", KVNode(NT_STRING, "")),
        ])),
    ])


def _make_attachment_entry(att_name: str, bone_name: str, offset: tuple[float, float, float]) -> KVNode:
    q_id = lambda: KVNode(NT_ARRAY, [KVNode(NT_FLOAT, 0.0), KVNode(NT_FLOAT, 0.0), KVNode(NT_FLOAT, 0.0), KVNode(NT_FLOAT, 1.0)])
    return KVNode(NT_OBJECT, [
        ("key", KVNode(NT_STRING, att_name)),
        ("value", KVNode(NT_OBJECT, [
            ("m_name", KVNode(NT_STRING, att_name)),
            ("m_influenceNames", KVNode(NT_ARRAY, [KVNode(NT_STRING, bone_name), KVNode(NT_STRING, ""), KVNode(NT_STRING, "")])),
            ("m_vInfluenceRotations", KVNode(NT_ARRAY, [q_id(), q_id(), q_id()])),
            ("m_vInfluenceOffsets", KVNode(NT_ARRAY, [_make_vec3_f32(*offset), _make_vec3_f32(0.0, 0.0, 0.0), _make_vec3_f32(0.0, 0.0, 0.0)])),
            ("m_influenceWeights", _make_vec3_f32(1.0, 0.0, 0.0)),
            ("m_bInfluenceRootTransform", KVNode(NT_ARRAY, [KVNode(NT_BOOL, False) for _ in range(3)])),
            ("m_nInfluences", KVNode(NT_INT64, 1)),
            ("m_bIgnoreRotation", KVNode(NT_BOOL, False)),
        ])),
    ])


def patched_unit_hitbox_paths(addon_game_dir: Path | None = None) -> list[tuple[str, str, Path]]:
    eff_dir = addon_game_dir or DEFAULT_ADDON_GAME_DIR
    return [(src_m, dst_m, eff_dir / (dst_m + "_c")) for src_m, dst_m in PATCHED_MODEL_REMAP.items()]


def are_patched_unit_hitboxes_present(addon_game_dir: Path | None = None) -> bool:
    script_mtime = Path(__file__).stat().st_mtime
    for _src_m, _dst_m, out_path in patched_unit_hitbox_paths(addon_game_dir):
        if not out_path.is_file():
            return False
        st = out_path.stat()
        if st.st_size <= 1024 or st.st_mtime < script_mtime:
            return False
    return True


def ensure_patched_unit_hitboxes(
    pak: Any = None,
    addon_game_dir: Path | None = None,
    *,
    force: bool = False,
    dota_game_dir: Path | None = None,
) -> list[Path]:
    """Emit model patches for hitboxes, animation grafts and wearable attachment points."""
    if isinstance(pak, Path) and addon_game_dir is None:
        addon_game_dir, pak = pak, None
    eff_addon_game_dir = (addon_game_dir or DEFAULT_ADDON_GAME_DIR).expanduser().resolve()
    if not force and are_patched_unit_hitboxes_present(eff_addon_game_dir):
        return []
    if pak is None:
        pak = open_vpk(locate_native_game_dir(dota_game_dir) / "dota" / "pak01_dir.vpk")

    written: list[Path] = []
    for src_mdl, dst_mdl, out_path in patched_unit_hitbox_paths(eff_addon_game_dir):
        if src_mdl in COMPOSITE_CREEP_ANIM_GRAFT_SPECS:
            _graft_animated_creep_vmdl(
                pak=pak,
                addon_game_dir=eff_addon_game_dir,
                skin_mdl=src_mdl,
                base_rig_mdl=COMPOSITE_CREEP_ANIM_GRAFT_SPECS[src_mdl],
                dst_mdl=dst_mdl,
                out_path=out_path,
            )
            written.append(out_path)
            continue
        rc = parse_resource_container(pak[src_mdl + "_c"].read())
        dkv_plain = kvnode_to_plain(decode_typed_kv3(rc["by_type"]["DATA"])[1])
        mdat_decoded = [decode_typed_kv3(blk["data"]) for blk in rc["blocks"] if blk["type"] == "MDAT"]
        mdat_plain = [kvnode_to_plain(root) for _fguid, root in mdat_decoded]

        skel = dkv_plain.get("m_modelSkeleton") or {}
        bnames: list[str] = list(skel.get("m_boneName") or [])
        bparents: list[int] = list(skel.get("m_nParent") or [])
        bpos: list[list[float]] = list(skel.get("m_bonePosParent") or [])
        brot: list[list[float]] = list(skel.get("m_boneRotParent") or [])
        root_idx = next((idx for idx, par in enumerate(bparents) if int(par) == -1), 0)
        root_bone = bnames[root_idx] if root_idx < len(bnames) else "root"
        rpos = bpos[root_idx] if root_idx < len(bpos) else [0.0, 0.0, 0.0]
        rrot = brot[root_idx] if root_idx < len(brot) else [0.0, 0.0, 0.0, 1.0]

        def world_to_local(x0: float, y0: float, z0: float, x1: float, y1: float, z1: float) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
            pts = [
                _quat_conj_rotate(rrot, (px - float(rpos[0]), py - float(rpos[1]), pz - float(rpos[2])))
                for px in (x0, x1) for py in (y0, y1) for pz in (z0, z1)
            ]
            return (
                (min(p[0] for p in pts), min(p[1] for p in pts), min(p[2] for p in pts)),
                (max(p[0] for p in pts), max(p[1] for p in pts), max(p[2] for p in pts)),
            )

        scene_objs = [obj for m in mdat_plain for obj in (m.get("m_sceneObjects") or []) if isinstance(obj, dict)]
        bounds = [
            (obj["m_vMinBounds"], obj["m_vMaxBounds"])
            for obj in scene_objs
            if isinstance(obj.get("m_vMinBounds"), list) and len(obj["m_vMinBounds"]) == 3
            and isinstance(obj.get("m_vMaxBounds"), list) and len(obj["m_vMaxBounds"]) == 3
        ]
        w_min = [min(float(pair[0][i]) for pair in bounds) for i in range(3)] if bounds else [-45.0, -45.0, 0.0]
        w_max = [max(float(pair[1][i]) for pair in bounds) for i in range(3)] if bounds else [45.0, 45.0, 120.0]
        cx, cy = 0.5 * (w_min[0] + w_max[0]), 0.5 * (w_min[1] + w_max[1])
        hx = max(36.0, min(125.0, 0.5 * (w_max[0] - w_min[0]) * 0.82))
        hy = max(36.0, min(125.0, 0.5 * (w_max[1] - w_min[1]) * 0.82))
        z_lo = max(-10.0, w_min[2]) if w_max[2] > 40.0 else w_min[2]
        z_hi = max(z_lo + 60.0, w_max[2])
        l_min, l_max = world_to_local(cx - hx, cy - hy, z_lo, cx + hx, cy + hy, z_hi)

        mdat_idx = 0
        new_blocks: list[tuple[str, bytes]] = []
        skel_set = set(bnames)
        for blk in rc["blocks"]:
            btype, bdata = blk["type"], blk["data"]
            if btype == "MDAT":
                fguid, root = mdat_decoded[mdat_idx]
                mdoc = mdat_plain[mdat_idx]
                mdat_idx += 1
                if src_mdl == MARS_MOLTEN_BORE_ARMOR:
                    # Preserve the wearable's mesh and collision data on both detail levels.
                    _kv_set(root, "m_attachments", KVNode(NT_ARRAY, [
                        _make_attachment_entry(name, "head", offset) for name, offset in MARS_EYE_SOCKETS
                    ]))
                    new_blocks.append((btype, _encode_typed_kv3_v4(root, fguid)))
                    continue
                mdat_bones = list((mdoc.get("m_skeleton") or {}).get("m_bones") or [])
                major_bones = sorted(
                    [
                        b for b in mdat_bones
                        if str(b.get("m_boneName", "")) in skel_set
                        and float(b.get("m_flSphereRadius") or 0.0) >= 18.0
                        and max(float(x) for x in ((b.get("m_bbox") or {}).get("m_vecSize") or [0.0, 0.0, 0.0])) >= 12.0
                    ],
                    key=lambda b: (0 if b.get("m_boneName") == root_bone else 1, -float(b.get("m_flSphereRadius") or 0.0)),
                )[:12]
                default_hbs: list[KVNode] = []
                for b in major_bones:
                    bname, bc, bs = str(b["m_boneName"]), b["m_bbox"]["m_vecCenter"], b["m_bbox"]["m_vecSize"]
                    ex, ey, ez = max(16.0, float(bs[0]) + 8.0), max(16.0, float(bs[1]) + 8.0), max(16.0, float(bs[2]) + 8.0)
                    default_hbs.append(_make_hitbox_node(
                        bname, bname,
                        (float(bc[0]) - ex, float(bc[1]) - ey, float(bc[2]) - ez),
                        (float(bc[0]) + ex, float(bc[1]) + ey, float(bc[2]) + ez),
                        len(default_hbs),
                    ))
                default_hbs.append(_make_hitbox_node("body_hull", root_bone, l_min, l_max, len(default_hbs)))
                if z_lo > 16.0:
                    shx, shy = min(hx, max(56.0, 0.55 * hx)), min(hy, max(56.0, 0.55 * hy))
                    s_min, s_max = world_to_local(cx - shx, cy - shy, 4.0, cx + shx, cy + shy, z_lo + 20.0)
                    default_hbs.append(_make_hitbox_node("flight_column", root_bone, s_min, s_max, len(default_hbs)))

                sel_z_lo = min(4.0, z_lo)
                full_min, full_max = world_to_local(cx - hx, cy - hy, sel_z_lo, cx + hx, cy + hy, z_hi)
                high_min, high_max = world_to_local(cx - 0.85 * hx, cy - 0.85 * hy, sel_z_lo, cx + 0.85 * hx, cy + 0.85 * hy, z_hi)
                sel_low = [_make_hitbox_node("select_hull_low", root_bone, full_min, full_max, 0)]
                sel_high = [_make_hitbox_node("select_hull_high", root_bone, high_min, high_max, 0)]
                for b in major_bones:
                    bname = str(b["m_boneName"])
                    if bname != root_bone and bname in ("spine1", "spine_2", "spine_1", "pelvis", "bicep_L", "bicep_R", "cart_single_joint"):
                        bc, bs = b["m_bbox"]["m_vecCenter"], b["m_bbox"]["m_vecSize"]
                        ex, ey, ez = max(28.0, float(bs[0]) + 16.0), max(28.0, float(bs[1]) + 16.0), max(28.0, float(bs[2]) + 16.0)
                        b_min = (float(bc[0]) - ex, float(bc[1]) - ey, float(bc[2]) - ez)
                        b_max = (float(bc[0]) + ex, float(bc[1]) + ey, float(bc[2]) + ez)
                        sel_low.append(_make_hitbox_node(f"sel_low_{bname}", bname, b_min, b_max, len(sel_low)))
                        sel_high.append(_make_hitbox_node(f"sel_high_{bname}", bname, b_min, b_max, len(sel_high)))
                existing_hbsets = _kv_get(root, "m_hitboxsets")
                has_default_hitboxes = False
                if existing_hbsets is not None and existing_hbsets.ntype == NT_ARRAY and len(existing_hbsets.val) > 0:
                    for hset_it in existing_hbsets.val:
                        k_n = _kv_get(hset_it, "key")
                        hval = _kv_get(hset_it, "value")
                        hbs_n = _kv_get(hval, "m_HitBoxes") if hval is not None else None
                        if (
                            k_n is not None
                            and k_n.ntype == NT_STRING
                            and str(k_n.val).strip().lower() == "default"
                            and hbs_n is not None
                            and hbs_n.ntype == NT_ARRAY
                            and len(hbs_n.val) > 0
                        ):
                            has_default_hitboxes = True
                            break
                if src_mdl in ZERO_HITBOX_UNIT_MODEL_SET:
                    _kv_set(root, "m_hitboxsets", KVNode(NT_ARRAY, [
                        _make_hitboxset_entry("default", default_hbs),
                        _make_hitboxset_entry("select_low", sel_low),
                        _make_hitboxset_entry("select_high", sel_high),
                    ]))
                elif not has_default_hitboxes:
                    if existing_hbsets is None or existing_hbsets.ntype != NT_ARRAY:
                        _kv_set(root, "m_hitboxsets", KVNode(NT_ARRAY, [
                            _make_hitboxset_entry("default", default_hbs),
                            _make_hitboxset_entry("select_low", sel_low),
                            _make_hitboxset_entry("select_high", sel_high),
                        ]))
                    else:
                        kept_sets = [
                            h for h in existing_hbsets.val
                            if not (
                                (_kv_get(h, "key") is not None)
                                and str(_kv_get(h, "key").val).strip().lower() == "default"
                            )
                        ]
                        kept_names = {
                            str(_kv_get(h, "key").val).strip().lower()
                            for h in kept_sets
                            if _kv_get(h, "key") is not None
                        }
                        new_sets = [_make_hitboxset_entry("default", default_hbs), *kept_sets]
                        if "select_low" not in kept_names:
                            new_sets.append(_make_hitboxset_entry("select_low", sel_low))
                        if "select_high" not in kept_names:
                            new_sets.append(_make_hitboxset_entry("select_high", sel_high))
                        _kv_set(root, "m_hitboxsets", KVNode(NT_ARRAY, new_sets))

                by_bname = {str(b.get("m_boneName")): b for b in mdat_bones if b.get("m_boneName")}
                att_bone = next(
                    (c for c in ("spine1", "spine_2", "spine_1", "pelvis", "bomb_single_joint") if c in by_bname),
                    root_bone if root_bone in by_bname else (mdat_bones[0]["m_boneName"] if mdat_bones else root_bone),
                )
                center = ((by_bname.get(att_bone) or {}).get("m_bbox") or {}).get("m_vecCenter") or [0.0, 0.0, 0.0]
                atts_node = _kv_get(root, "m_attachments")
                if atts_node is None or atts_node.ntype != NT_ARRAY:
                    atts_node = KVNode(NT_ARRAY, [])
                    _kv_set(root, "m_attachments", atts_node)
                existing_att_nodes: dict[str, KVNode] = {}
                for it in atts_node.val:
                    kn = _kv_get(it, "key")
                    if kn is not None and kn.ntype == NT_STRING:
                        existing_att_nodes[str(kn.val)] = it

                def _clone_attachment_pose(src_name: str) -> tuple[str, tuple[float, float, float]] | None:
                    src_node = existing_att_nodes.get(src_name)
                    if src_node is None:
                        return None
                    val_node = _kv_get(src_node, "value")
                    if val_node is None:
                        return None
                    inf_names = _kv_get(val_node, "m_influenceNames")
                    inf_offs = _kv_get(val_node, "m_vInfluenceOffsets")
                    if inf_names is None or inf_names.ntype != NT_ARRAY or not inf_names.val:
                        return None
                    bn = str(inf_names.val[0].val or "").strip()
                    if not bn:
                        return None
                    off = (0.0, 0.0, 0.0)
                    if inf_offs is not None and inf_offs.ntype == NT_ARRAY and inf_offs.val:
                        v0 = inf_offs.val[0]
                        if v0.ntype == NT_ARRAY and len(v0.val) >= 3:
                            off = (float(v0.val[0].val), float(v0.val[1].val), float(v0.val[2].val))
                    return bn, off

                for req_att in ("attach_hitloc", "attach_attack1"):
                    if req_att not in existing_att_nodes:
                        cloned = None
                        if req_att == "attach_attack1":
                            for alias_nm in ("attach_attack2", "attach_attack", "attach_weapon", "attach_hitloc"):
                                cloned = _clone_attachment_pose(alias_nm)
                                if cloned is not None:
                                    break
                        if cloned is not None:
                            c_bone, c_off = cloned
                            atts_node.val.append(_make_attachment_entry(req_att, c_bone, c_off))
                        else:
                            atts_node.val.append(_make_attachment_entry(req_att, att_bone, (float(center[0]), float(center[1]), float(center[2]))))
                new_blocks.append((btype, _encode_typed_kv3_v4(root, fguid)))
            elif btype == "DATA":
                fguid, root = decode_typed_kv3(bdata)
                nm_node = _kv_get(root, "m_name")
                if nm_node is not None and nm_node.ntype == NT_STRING:
                    nm_node.val = dst_mdl
                skel_node = _kv_get(root, "m_modelSkeleton")
                if skel_node is not None:
                    flags_node = _kv_get(skel_node, "m_nFlag")
                    if flags_node is not None and flags_node.ntype == NT_ARRAY:
                        if src_mdl == MARS_MOLTEN_BORE_ARMOR:
                            head_flag = flags_node.val[bnames.index("head")]
                            head_flag.val = int(head_flag.val) | 0x20  # BONE_USED_BY_ATTACHMENT
                        else:
                            for fn in flags_node.val:
                                fn.val = int(fn.val) | BONE_HITBOX_AND_LOD_FLAGS
                new_blocks.append((btype, _encode_typed_kv3_v4(root, fguid)))
            elif btype == "ASEQ":
                fguid, root = decode_typed_kv3(bdata)
                snm = _kv_get(root, "m_sName")
                if snm is not None and snm.ntype == NT_STRING and str(snm.val).startswith("!embedded_sequence_data!"):
                    snm.val = f"!embedded_sequence_data!{dst_mdl}"
                src_norm = Path(src_mdl).as_posix().lower()
                if src_norm == "models/heroes/mars/mars_soldier.vmdl":
                    seqs = _kv_get(root, "m_localS1SeqDescArray")
                    if seqs and seqs.ntype == NT_ARRAY:
                        for seq in seqs.val:
                            name_n = _kv_get(seq, "m_sName")
                            if name_n and name_n.ntype == NT_STRING and name_n.val == "mars_soldier_run":
                                acts = _kv_get(seq, "m_activityArray")
                                if acts is None:
                                    acts = KVNode(NT_ARRAY, [])
                                    _kv_set(seq, "m_activityArray", acts)
                                if acts.ntype == NT_ARRAY:
                                    acts.val.append(KVNode(NT_OBJECT, [
                                        ("m_name", KVNode(NT_STRING, "ACT_DOTA_RUN")),
                                        ("m_nActivity", KVNode(NT_INT64, 0)),
                                        ("m_nFlags", KVNode(NT_INT64, 0)),
                                        ("m_nWeight", KVNode(NT_INT64, 1)),
                                    ]))
                                break
                elif src_norm in CREEP_2021_RADIANT_IDLE_PATCH_MODELS:
                    seqs = _kv_get(root, "m_localS1SeqDescArray")
                    if seqs and seqs.ntype == NT_ARRAY:
                        for seq in seqs.val:
                            name_n = _kv_get(seq, "m_sName")
                            if name_n and name_n.ntype == NT_STRING and name_n.val == "idle":
                                acts = _kv_get(seq, "m_activityArray")
                                if acts is None:
                                    acts = KVNode(NT_ARRAY, [])
                                    _kv_set(seq, "m_activityArray", acts)
                                if acts.ntype == NT_ARRAY:
                                    has_idle = any(
                                        (_kv_get(a, "m_name") is not None and _kv_get(a, "m_name").val == "ACT_DOTA_IDLE")
                                        for a in acts.val
                                    )
                                    if not has_idle:
                                        acts.val.append(KVNode(NT_OBJECT, [
                                            ("m_name", KVNode(NT_STRING, "ACT_DOTA_IDLE")),
                                            ("m_nActivity", KVNode(NT_INT64, 0)),
                                            ("m_nFlags", KVNode(NT_INT64, 0)),
                                            ("m_nWeight", KVNode(NT_INT64, 1)),
                                        ]))
                                break
                new_blocks.append((btype, _encode_typed_kv3_v4(root, fguid)))
            elif btype == "CTRL":
                fguid, root = decode_typed_kv3(bdata)
                for pkey in ("pool_size_hint_mesh", "pool_size_hint"):
                    pn = _kv_get(root, pkey)
                    if pn is not None and pn.ntype in (NT_INT32, NT_UINT32, NT_INT64, NT_UINT64):
                        pn.val = int(pn.val) + 16384
                new_blocks.append((btype, _encode_typed_kv3_v4(root, fguid)))
            else:
                new_blocks.append((btype, bdata))

        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_bytes(serialize_resource_container(rc["resource_version"], new_blocks))
        written.append(out_path)

    return written


_ensure_patched_hitbox_models = ensure_patched_unit_hitboxes

_COMPOSITE_TAIL_BLOCK_TYPES: frozenset[str] = frozenset({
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


def _read_vmdl_c_bytes(pak: Any, addon_game_dir: Path, mdl_path: str) -> bytes:
    norm = mdl_path.strip().lstrip("/")
    rel_c = norm + "_c"
    local_c = addon_game_dir / rel_c
    if local_c.is_file():
        return local_c.read_bytes()
    if rel_c in pak:
        return pak[rel_c].read()
    raise FileNotFoundError(f"Model resource not found in addon or pak01_dir.vpk: {rel_c}")


def _split_meshgroup_label(full_name: str) -> tuple[str, int | None]:
    body = full_name
    mk = full_name.find("#&")
    if mk >= 0:
        body = full_name[:mk].rstrip("_")
    sep = body.rfind("_@")
    if sep > 0 and body[sep + 2 :].isdigit():
        return body[:sep], int(body[sep + 2 :])
    return body, None


def _compute_active_meshgroup_mask(data_plain: dict[str, Any], bgs_override: dict[str, int] | None) -> int:
    raw_def = data_plain.get("m_nDefaultMeshGroupMask", 0xFFFFFFFFFFFFFFFF)
    mask = (int(raw_def) & 0xFFFFFFFFFFFFFFFF) if raw_def is not None else 0xFFFFFFFFFFFFFFFF
    mgs = [str(x) for x in (data_plain.get("m_meshGroups") or [])]
    if not mgs or not bgs_override:
        return mask
    by_group: dict[str, list[tuple[int, int | None]]] = {}
    for bit_i, full in enumerate(mgs[:64]):
        bg_nm, choice_idx = _split_meshgroup_label(full)
        by_group.setdefault(bg_nm, []).append((bit_i, choice_idx))
    for bg_nm, target_choice in bgs_override.items():
        entries = by_group.get(str(bg_nm))
        if not entries:
            continue
        t_int = int(target_choice)
        for bit_i, _cidx in entries:
            mask &= ~(1 << bit_i)
        for bit_i, cidx in entries:
            if cidx == t_int or (cidx is None and t_int != 0):
                mask |= 1 << bit_i
    return mask & 0xFFFFFFFFFFFFFFFF


def _build_material_group_remap(data_plain: dict[str, Any], target_mg: str) -> dict[str, str]:
    if not target_mg or target_mg == "default":
        return {}
    mat_groups = [mg for mg in (data_plain.get("m_materialGroups") or []) if isinstance(mg, dict)]
    if len(mat_groups) < 2:
        return {}
    base_mats = [str(x) for x in (mat_groups[0].get("m_materials") or [])]
    chosen = next((mg for mg in mat_groups if str(mg.get("m_name") or "") == target_mg), None)
    if chosen is None and target_mg.isdigit():
        idx = int(target_mg)
        if 0 <= idx < len(mat_groups):
            chosen = mat_groups[idx]
    if chosen is None:
        return {}
    dst_mats = [str(x) for x in (chosen.get("m_materials") or [])]
    if len(base_mats) != len(dst_mats):
        return {}
    return {src: dst for src, dst in zip(base_mats, dst_mats) if src and dst and src != dst}


def _upgrade_mdat_drawcalls(mdat_root: KVNode, mat_remap: dict[str, str]) -> None:
    so_arr = _kv_get(mdat_root, "m_sceneObjects")
    if so_arr is None or so_arr.ntype != NT_ARRAY:
        return
    for so_node in so_arr.val:
        dc_arr = _kv_get(so_node, "m_drawCalls")
        if dc_arr is None or dc_arr.ntype != NT_ARRAY:
            continue
        for dc_node in dc_arr.val:
            if mat_remap:
                mat_n = _kv_get(dc_node, "m_material")
                if mat_n is not None and mat_n.ntype == NT_STRING:
                    mapped = mat_remap.get(str(mat_n.val))
                    if mapped:
                        mat_n.val = mapped
                        mat_n.flag = 1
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
        # Legacy MBUF stores the compression and buffer flags above the 26-bit stride.
        stride = es & 0x03FFFFFF
        compressed = ds < ec * stride
        node = _make_ctrl_vbuf_node(blk_idx, ec, stride, compressed and not es & 0x04000000, fields)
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
        node = _make_ctrl_ibuf_node(blk_idx, iec, stride, compressed and not ies & 0x04000000)
        _kv_set(node, "m_bCompressedZSTD", KVNode(NT_BOOL, compressed and bool(ies & 0x08000000)))
        ib_nodes.append(node)
    return vb_nodes, ib_nodes


def synthesize_composite_hero_vmdl(
    pak: Any,
    addon_game_dir: Path | None,
    *,
    hero_tag: str,
    base_rig_mdl: str,
    base_mg: str,
    base_bgs: dict[str, int],
    wearables: list[str],
    w_bg_map: dict[str, dict[str, int]],
    w_mg_map: dict[str, str],
    force: bool = False,
    portrait_source_dir: Path | None = None,
) -> str:
    """Synthesize a content-addressed composite `.vmdl_c` merging `base_rig_mdl` + `wearables`.

    Keeps `"DisableWearables" "1"` intact across all heroes while allowing Source 2 C++
    `C_OP_RenderModels` (`PM_TYPE_CONTROL_POINT`) afterimage / phantom particles (e.g. Kez's
    Echo Slash & Falcon Rush) to render the complete hero body, weapons, and future custom
    cosmetics directly from the hero's root `.vmdl_c`.
    """
    eff_game_dir = (addon_game_dir or DEFAULT_ADDON_GAME_DIR).expanduser().resolve()
    clean_tag = re.sub(r"[^a-z0-9_]", "_", hero_tag.strip().lower()) or "hero"
    spec_payload = json.dumps(
        {
            "v": 1,
            "rig": base_rig_mdl,
            "mg": base_mg if base_mg != "default" else "",
            "bgs": sorted((str(k), int(v)) for k, v in (base_bgs or {}).items()),
            "w": [
                [
                    wm,
                    (w_mg_map.get(wm) or "") if w_mg_map.get(wm) != "default" else "",
                    sorted((str(k), int(v)) for k, v in (w_bg_map.get(wm) or {}).items()),
                ]
                for wm in wearables
                if wm
            ],
        },
        separators=(",", ":"),
    )
    digest = hashlib.sha1(spec_payload.encode("utf-8")).hexdigest()[:10]
    dst_mdl = f"models/ot_hitbox_units/{clean_tag}_composite_{digest}.vmdl"
    out_path = eff_game_dir / (dst_mdl + "_c")
    if not force and out_path.is_file() and out_path.stat().st_size > 4096:
        return dst_mdl

    # Offline portrait exports live in a temporary directory, never in the addon.
    source_dir = portrait_source_dir or eff_game_dir
    base_rc = parse_resource_container(_read_vmdl_c_bytes(pak, source_dir, base_rig_mdl))
    if "CTRL" not in base_rc["by_type"] or "DATA" not in base_rc["by_type"]:
        raise ValueError(f"Base rig missing CTRL/DATA block: {base_rig_mdl}")

    ctrl_guid, ctrl_root = decode_typed_kv3(base_rc["by_type"]["CTRL"])
    data_guid, data_root = decode_typed_kv3(base_rc["by_type"]["DATA"])
    ctrl_plain = kvnode_to_plain(ctrl_root)
    data_plain = kvnode_to_plain(data_root)
    rerl_map = _parse_rerl_with_ids(base_rc["by_type"].get("RERL", b""))

    red2_decoded: tuple[bytes, KVNode] | None = None
    child_res_list: list[str] = []
    if "RED2" in base_rc["by_type"]:
        r2_guid, r2_root = decode_typed_kv3(base_rc["by_type"]["RED2"])
        red2_decoded = (r2_guid, r2_root)
        crl_n = _kv_get(r2_root, "m_ChildResourceList")
        if crl_n is not None and crl_n.ntype == NT_ARRAY:
            child_res_list = [str(x.val) for x in crl_n.val if x.ntype == NT_STRING and x.val]

    mesh_blocks: list[tuple[str, bytes]] = []
    tail_raw_blocks: list[tuple[str, bytes]] = []
    in_tail = False
    for blk in base_rc["blocks"]:
        bt, bd = blk["type"], blk["data"]
        if bt in _COMPOSITE_TAIL_BLOCK_TYPES:
            in_tail = True
        if in_tail:
            if bt not in _COMPOSITE_TAIL_BLOCK_TYPES:
                raise ValueError(f"Unexpected interleaved mesh block {bt} after tail in {base_rig_mdl}")
            tail_raw_blocks.append((bt, bd))
        else:
            mesh_blocks.append((bt, bd))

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

    comp_bnames = [str(x.val) for x in sk_bname_n.val]
    comp_bmap: dict[str, int] = {bn: idx for idx, bn in enumerate(comp_bnames)}

    base_ems_plain: list[dict[str, Any]] = list(ctrl_plain.get("embedded_meshes") or [])
    if not base_ems_plain:
        raise ValueError(f"No embedded_meshes in {base_rig_mdl}")

    # Decode base MDATs to gather attachment names, cloth remapping tail, and base FlexController order
    base_mdat_nodes: dict[int, tuple[bytes, KVNode]] = {}
    existing_att_names: set[str] = set()
    for em_p in base_ems_plain:
        db_idx = int(em_p.get("m_nDataBlock", em_p.get("data_block", -1)))
        if 0 <= db_idx < len(mesh_blocks) and db_idx not in base_mdat_nodes:
            mg_b, mr_b = decode_typed_kv3(mesh_blocks[db_idx][1])
            base_mdat_nodes[db_idx] = (mg_b, mr_b)
            atts_n = _kv_get(mr_b, "m_attachments")
            if atts_n is not None and atts_n.ntype == NT_ARRAY:
                for att_it in atts_n.val:
                    kn = _kv_get(att_it, "key")
                    if kn is not None and kn.ntype == NT_STRING and kn.val:
                        existing_att_names.add(str(kn.val))

    base_mat_remap = _build_material_group_remap(data_plain, base_mg)
    if base_mat_remap:
        for _db_i, (_mg_b, mr_b) in base_mdat_nodes.items():
            _upgrade_mdat_drawcalls(mr_b, base_mat_remap)

    em0 = base_ems_plain[0]
    em0_db = int(em0.get("m_nDataBlock", em0.get("data_block", 0)))
    em0_mb = int(em0.get("m_nMorphBlock", em0.get("morph_block", -1)))
    em0_mdat_plain = kvnode_to_plain(base_mdat_nodes[em0_db][1])
    nb0 = len((em0_mdat_plain.get("m_skeleton") or {}).get("m_bones") or [])
    base_flex_map: dict[str, int] = {}
    nfc0 = 0
    if 0 <= em0_mb < len(mesh_blocks):
        mr0_plain = kvnode_to_plain(decode_typed_kv3(mesh_blocks[em0_mb][1])[1])
        fcs0 = [str(fc.get("m_szName") or "") for fc in (mr0_plain.get("m_FlexControllers") or []) if isinstance(fc, dict)]
        nfc0 = len(fcs0)
        base_flex_map = {fn: idx for idx, fn in enumerate(fcs0) if fn}

    base_starts = [int(x) for x in (data_plain.get("m_remappingTableStarts") or [0])]
    base_remap_all = [int(x) for x in (data_plain.get("m_remappingTable") or [])]
    en0 = base_starts[1] if len(base_starts) > 1 else len(base_remap_all)
    base_cloth_tail = base_remap_all[base_starts[0] + nb0 + nfc0 : en0]

    base_active_mask = _compute_active_meshgroup_mask(data_plain, base_bgs)
    base_mg_masks = [int(x) & 0xFFFFFFFFFFFFFFFF for x in (data_plain.get("m_refMeshGroupMasks") or [])]
    base_lod_masks = [int(x) for x in (data_plain.get("m_refLODGroupMasks") or [])]

    ctrl_ems_node = _kv_get(ctrl_root, "embedded_meshes")
    if ctrl_ems_node is None or ctrl_ems_node.ntype != NT_ARRAY:
        raise ValueError(f"Invalid embedded_meshes array in {base_rig_mdl}")

    kept_em_nodes: list[KVNode] = []
    comp_lod_masks: list[KVNode] = []
    comp_mg_masks: list[KVNode] = []
    comp_remap_starts: list[KVNode] = []
    comp_remap_vals: list[KVNode] = []

    for bi, em_node in enumerate(ctrl_ems_node.val):
        b_mask = base_mg_masks[bi] if bi < len(base_mg_masks) else 0xFFFFFFFFFFFFFFFF
        if (b_mask & base_active_mask) == 0:
            continue
        new_mi = len(kept_em_nodes)
        _kv_set(em_node, "m_nMeshIndex", KVNode(NT_INT64, new_mi))
        kept_em_nodes.append(em_node)
        comp_lod_masks.append(KVNode(NT_UINT32, base_lod_masks[bi] if bi < len(base_lod_masks) else 1))
        comp_mg_masks.append(KVNode(NT_UINT64, 0xFFFFFFFFFFFFFFFF))
        comp_remap_starts.append(KVNode(NT_UINT32, len(comp_remap_vals)))
        st_b = base_starts[bi] if bi < len(base_starts) else 0
        en_b = base_starts[bi + 1] if (bi + 1) < len(base_starts) else len(base_remap_all)
        comp_remap_vals.extend(KVNode(NT_INT32, x) for x in base_remap_all[st_b:en_b])

    extra_att_entries: list[KVNode] = []

    lod_starts = [0]
    for w_idx, wm in enumerate(wearables):
        if not wm:
            continue
        lod_starts.append(len(comp_lod_masks))
        w_rc = parse_resource_container(_read_vmdl_c_bytes(pak, source_dir, wm))
        if "CTRL" not in w_rc["by_type"] or "DATA" not in w_rc["by_type"]:
            continue
        for r_path, r_id in _parse_rerl_with_ids(w_rc["by_type"].get("RERL", b"")).items():
            rerl_map.setdefault(r_path, r_id)

        _, w_ctrl_root = decode_typed_kv3(w_rc["by_type"]["CTRL"])
        _, w_data_root = decode_typed_kv3(w_rc["by_type"]["DATA"])
        w_ctrl_plain = kvnode_to_plain(w_ctrl_root)
        w_data_plain = kvnode_to_plain(w_data_root)

        # Append any extra cosmetic jiggle/cloth child bones not present on base_rig_mdl
        w_skel_n = _kv_get(w_data_root, "m_modelSkeleton")
        if w_skel_n is not None and w_skel_n.ntype == NT_OBJECT:
            wb_names_n = _kv_get(w_skel_n, "m_boneName")
            wb_parents_n = _kv_get(w_skel_n, "m_nParent")
            wb_spheres_n = _kv_get(w_skel_n, "m_boneSphere")
            wb_flags_n = _kv_get(w_skel_n, "m_nFlag")
            wb_pos_n = _kv_get(w_skel_n, "m_bonePosParent")
            wb_rot_n = _kv_get(w_skel_n, "m_boneRotParent")
            wb_scale_n = _kv_get(w_skel_n, "m_boneScaleParent")
            if wb_names_n is not None and wb_parents_n is not None and wb_flags_n is not None and wb_pos_n is not None and wb_rot_n is not None:
                wb_names = [str(x.val) for x in wb_names_n.val]
                wb_parents = [int(x.val) for x in wb_parents_n.val]
                for wbi, wbn in enumerate(wb_names):
                    if wbn in comp_bmap:
                        continue
                    par_w = wb_parents[wbi] if wbi < len(wb_parents) else -1
                    par_comp = comp_bmap.get(wb_names[par_w], 0) if 0 <= par_w < len(wb_names) else 0
                    new_bi = len(comp_bnames)
                    comp_bnames.append(wbn)
                    comp_bmap[wbn] = new_bi
                    sk_bname_n.val.append(KVNode(NT_STRING, wbn))
                    sk_parent_n.val.append(KVNode(NT_INT32, par_comp))
                    if sk_sphere_n is not None and wb_spheres_n is not None and wbi < len(wb_spheres_n.val):
                        sk_sphere_n.val.append(wb_spheres_n.val[wbi])
                    w_fl_val = int(wb_flags_n.val[wbi].val) if wbi < len(wb_flags_n.val) else 0
                    sk_flag_n.val.append(KVNode(NT_UINT32, w_fl_val | 0xC00))
                    sk_pos_n.val.append(wb_pos_n.val[wbi])
                    sk_rot_n.val.append(wb_rot_n.val[wbi])
                    if sk_scale_n is not None:
                        if wb_scale_n is not None and wbi < len(wb_scale_n.val):
                            sk_scale_n.val.append(wb_scale_n.val[wbi])
                        else:
                            sk_scale_n.val.append(KVNode(NT_FLOAT, 1.0))

        w_active_mask = _compute_active_meshgroup_mask(w_data_plain, w_bg_map.get(wm))
        w_mat_remap = _build_material_group_remap(w_data_plain, w_mg_map.get(wm, ""))
        w_mg_masks = [int(x) & 0xFFFFFFFFFFFFFFFF for x in (w_data_plain.get("m_refMeshGroupMasks") or [])]
        w_lod_masks = [int(x) for x in (w_data_plain.get("m_refLODGroupMasks") or [])]
        w_ems_node = _kv_get(w_ctrl_root, "embedded_meshes")
        w_ems_plain = list(w_ctrl_plain.get("embedded_meshes") or [])
        if w_ems_node is None or w_ems_node.ntype != NT_ARRAY:
            continue

        for w_mi, w_em_p in enumerate(w_ems_plain):
            wm_mask = w_mg_masks[w_mi] if w_mi < len(w_mg_masks) else 0xFFFFFFFFFFFFFFFF
            if (wm_mask & w_active_mask) == 0:
                continue
            w_lod = w_lod_masks[w_mi] if w_mi < len(w_lod_masks) else 1
            w_db_idx = int(w_em_p.get("m_nDataBlock", w_em_p.get("data_block", -1)))
            if not (0 <= w_db_idx < len(w_rc["blocks"])):
                continue
            w_mdat_guid, w_mdat_root = decode_typed_kv3(w_rc["blocks"][w_db_idx]["data"])
            w_mdat_plain = kvnode_to_plain(w_mdat_root)

            # Collect unique wearable attachments onto base MDATs, then clear wearable MDAT attachments/hitboxes
            w_atts_n = _kv_get(w_mdat_root, "m_attachments")
            if w_atts_n is not None and w_atts_n.ntype == NT_ARRAY and w_atts_n.val:
                for att_it in w_atts_n.val:
                    kn = _kv_get(att_it, "key")
                    if kn is not None and kn.ntype == NT_STRING and kn.val and str(kn.val) not in existing_att_names:
                        existing_att_names.add(str(kn.val))
                        extra_att_entries.append(att_it)
                _kv_set(w_mdat_root, "m_attachments", KVNode(NT_ARRAY, []))
            _kv_set(w_mdat_root, "m_hitboxsets", KVNode(NT_ARRAY, []))
            _upgrade_mdat_drawcalls(w_mdat_root, w_mat_remap)

            # Morph block & FlexController remapping
            w_mb_idx = int(w_em_p.get("m_nMorphBlock", w_em_p.get("morph_block", -1)))
            w_morph_tex = str(w_em_p.get("morph_texture") or "")
            new_morph_blk = -1
            flex_remap: list[int] = []
            if 0 <= w_mb_idx < len(w_rc["blocks"]):
                w_mrph_bytes = w_rc["blocks"][w_mb_idx]["data"]
                w_mrph_plain = kvnode_to_plain(decode_typed_kv3(w_mrph_bytes)[1])
                w_fcs = [
                    str(fc.get("m_szName") or "")
                    for fc in (w_mrph_plain.get("m_FlexControllers") or [])
                    if isinstance(fc, dict)
                ]
                flex_remap = [base_flex_map.get(fn, 0) for fn in w_fcs]
                new_morph_blk = len(mesh_blocks)
                mesh_blocks.append(("MRPH", w_mrph_bytes))
                if w_morph_tex and w_morph_tex not in child_res_list:
                    child_res_list.append(w_morph_tex)

            # Vertex / Index buffer blocks (either modern MVTX/MIDX or MBUF VBIB)
            w_em_node = w_ems_node.val[w_mi]
            w_vbs_node = _kv_get(w_em_node, "m_vertexBuffers")
            w_ibs_node = _kv_get(w_em_node, "m_indexBuffers")
            if w_vbs_node is not None and w_vbs_node.ntype == NT_ARRAY and w_ibs_node is not None and w_ibs_node.ntype == NT_ARRAY:
                new_vb_nodes: list[KVNode] = []
                for vb_n in w_vbs_node.val:
                    old_bi_n = _kv_get(vb_n, "m_nBlockIndex")
                    if old_bi_n is None:
                        continue
                    old_bi = int(old_bi_n.val)
                    new_bi = len(mesh_blocks)
                    mesh_blocks.append(("MVTX", w_rc["blocks"][old_bi]["data"]))
                    _kv_set(vb_n, "m_nBlockIndex", KVNode(NT_INT64, new_bi))
                    new_vb_nodes.append(vb_n)
                new_ib_nodes: list[KVNode] = []
                for ib_n in w_ibs_node.val:
                    old_bi_n = _kv_get(ib_n, "m_nBlockIndex")
                    if old_bi_n is None:
                        continue
                    old_bi = int(old_bi_n.val)
                    new_bi = len(mesh_blocks)
                    mesh_blocks.append(("MIDX", w_rc["blocks"][old_bi]["data"]))
                    _kv_set(ib_n, "m_nBlockIndex", KVNode(NT_INT32, new_bi))
                    new_ib_nodes.append(ib_n)
            else:
                vbib_idx = int(w_em_p.get("vbib_block", w_em_p.get("m_nVBIBBlock", -1)))
                if not (0 <= vbib_idx < len(w_rc["blocks"])):
                    continue
                new_vb_nodes, new_ib_nodes = _unpack_mbuf_to_mvtx_midx(
                    w_rc["blocks"][vbib_idx]["data"], mesh_blocks
                )

            new_mdat_blk = len(mesh_blocks)
            mesh_blocks.append(("MDAT", _encode_typed_kv3_v4(w_mdat_root, w_mdat_guid)))

            raw_em_name = str(w_em_p.get("m_Name") or w_em_p.get("name") or f"w{w_idx}_m{w_mi}")
            new_mi = len(kept_em_nodes)
            em_fields: list[tuple[str, KVNode]] = [
                ("m_Name", KVNode(NT_STRING, f"w{w_idx}_{raw_em_name}")),
                ("m_nMeshIndex", KVNode(NT_INT64, new_mi)),
                ("m_nDataBlock", KVNode(NT_INT32, new_mdat_blk)),
                ("m_nMorphBlock", KVNode(NT_INT64 if new_morph_blk >= 0 else NT_INT32, new_morph_blk)),
                ("m_vertexBuffers", KVNode(NT_ARRAY, new_vb_nodes)),
                ("m_indexBuffers", KVNode(NT_ARRAY, new_ib_nodes)),
                ("m_toolsBuffers", KVNode(NT_ARRAY, [])),
                ("m_nVBIBBlock", KVNode(NT_INT32, -1)),
                ("m_nToolsVBBlock", KVNode(NT_INT32, -1)),
            ]
            if new_morph_blk >= 0 and w_morph_tex:
                em_fields.append(("morph_texture", KVNode(NT_STRING, w_morph_tex, flag=1)))
            kept_em_nodes.append(KVNode(NT_OBJECT, em_fields))

            w_mdat_bones = [
                str(b.get("m_boneName") or "")
                for b in ((w_mdat_plain.get("m_skeleton") or {}).get("m_bones") or [])
                if isinstance(b, dict)
            ]
            bone_remap = [comp_bmap.get(bn, 0) for bn in w_mdat_bones]
            comp_lod_masks.append(KVNode(NT_UINT32, int(w_lod)))
            comp_mg_masks.append(KVNode(NT_UINT64, 0xFFFFFFFFFFFFFFFF))
            comp_remap_starts.append(KVNode(NT_UINT32, len(comp_remap_vals)))
            comp_remap_vals.extend(
                KVNode(NT_INT32, x) for x in (*bone_remap, *flex_remap, *base_cloth_tail)
            )

    if portrait_source_dir is not None:
        # A wearable with only gameplay detail still belongs in the close-up.
        # Choose the finest available level independently for each piece.
        for start, end in zip(lod_starts, [*lod_starts[1:], len(comp_lod_masks)]):
            masks = comp_lod_masks[start:end]
            if not masks:
                raise ValueError(f"No active portrait mesh at index {start} on {base_rig_mdl}")
            level = min((int(m.val) & -int(m.val) for m in masks if m.val), default=1)
            for mask in masks:
                mask.val = 1 if not mask.val or mask.val & level else 2

    # Re-encode base MDAT blocks if material group or extra wearable attachments changed them
    if base_mat_remap or extra_att_entries:
        for db_idx, (mg_b, mr_b) in base_mdat_nodes.items():
            if extra_att_entries:
                atts_n = _kv_get(mr_b, "m_attachments")
                if atts_n is None or atts_n.ntype != NT_ARRAY:
                    atts_n = KVNode(NT_ARRAY, [])
                    _kv_set(mr_b, "m_attachments", atts_n)
                atts_n.val.extend(extra_att_entries)
            mesh_blocks[db_idx] = ("MDAT", _encode_typed_kv3_v4(mr_b, mg_b))

    # Update DATA block
    _kv_set(data_root, "m_name", KVNode(NT_STRING, dst_mdl))
    _kv_set(data_root, "m_refMeshes", KVNode(NT_ARRAY, []))
    _kv_set(data_root, "m_meshGroups", KVNode(NT_ARRAY, []))
    _kv_set(data_root, "m_materialGroups", KVNode(NT_ARRAY, []))
    _kv_set(data_root, "m_nDefaultMeshGroupMask", KVNode(NT_UINT64, 0xFFFFFFFFFFFFFFFF))
    _kv_set(data_root, "m_refMeshGroupMasks", KVNode(NT_ARRAY, comp_mg_masks))
    _kv_set(data_root, "m_refLODGroupMasks", KVNode(NT_ARRAY, comp_lod_masks))
    _kv_set(data_root, "m_remappingTableStarts", KVNode(NT_ARRAY, comp_remap_starts))
    _kv_set(data_root, "m_remappingTable", KVNode(NT_ARRAY, comp_remap_vals))

    # Place non-CTRL/RERL/RED2/DATA tail blocks (ANIM, ASEQ, AGRP, PHYS) and record shifted indices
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

    # Update CTRL block indices & pool hints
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
            pn.val = int(pn.val) + 262144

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
    return dst_mdl


def _graft_animated_creep_vmdl(
    *,
    pak: Any,
    addon_game_dir: Path,
    skin_mdl: str,
    base_rig_mdl: str,
    dst_mdl: str,
    out_path: Path,
) -> Path:
    """Composite-graft an animation-less creep mesh (`skin_mdl`) onto `base_rig_mdl` with `base_active_mask = 0`.

    Preserves 100% of `base_rig_mdl`'s `ANIM`/`ASEQ`/`AGRP`/`PHYS` blocks, skeleton indices, `"default"`
    hitboxset, and `attach_hitloc`/`attach_attack1` attachments while rendering strictly `skin_mdl`'s geometry.
    """
    base_rc = parse_resource_container(_read_vmdl_c_bytes(pak, addon_game_dir, base_rig_mdl))
    skin_rc = parse_resource_container(_read_vmdl_c_bytes(pak, addon_game_dir, skin_mdl))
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
        if blk["type"] in _COMPOSITE_TAIL_BLOCK_TYPES
    ]
    tail_types_present = {bt for bt, _ in tail_raw_blocks}
    if "ANIM" not in tail_types_present or "ASEQ" not in tail_types_present:
        raise RuntimeError(f"Base creep rig lacks ANIM/ASEQ blocks: {base_rig_mdl}")

    # Decode base primary MDAT for native "default" hitboxset and attachments
    base_ems_plain: list[dict[str, Any]] = list(ctrl_plain.get("embedded_meshes") or [])
    if not base_ems_plain:
        raise ValueError(f"No embedded_meshes in base creep rig: {base_rig_mdl}")
    base_em0_db = int(base_ems_plain[0].get("m_nDataBlock", base_ems_plain[0].get("data_block", 0)))
    _, base_mdat_root = decode_typed_kv3(base_rc["blocks"][base_em0_db]["data"])
    base_hbsets_node = _kv_get(base_mdat_root, "m_hitboxsets")
    base_atts_node = _kv_get(base_mdat_root, "m_attachments")
    if base_hbsets_node is None or base_hbsets_node.ntype != NT_ARRAY or not base_hbsets_node.val:
        raise RuntimeError(f"Base creep rig lacks m_hitboxsets: {base_rig_mdl}")
    if base_atts_node is None or base_atts_node.ntype != NT_ARRAY:
        base_atts_node = KVNode(NT_ARRAY, [])

    # Preserve base skeleton bone order 0..N-1 for ANIM/ASEQ parity, append any extra skin bones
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
                par_s = sb_parents[sbi] if sbi < len(sb_parents) else -1
                par_comp = comp_bmap_ci.get(sb_names[par_s].lower(), 0) if 0 <= par_s < len(sb_names) else 0
                new_bi = len(comp_bnames)
                comp_bnames.append(sbn)
                comp_bmap_ci[sbn.lower()] = new_bi
                sk_bname_n.val.append(KVNode(NT_STRING, sbn))
                sk_parent_n.val.append(KVNode(NT_INT32, par_comp))
                if sk_sphere_n is not None and sb_spheres_n is not None and sbi < len(sb_spheres_n.val):
                    sk_sphere_n.val.append(sb_spheres_n.val[sbi])
                s_fl_val = int(sb_flags_n.val[sbi].val) if sbi < len(sb_flags_n.val) else 0
                sk_flag_n.val.append(KVNode(NT_UINT32, s_fl_val | BONE_HITBOX_AND_LOD_FLAGS))
                sk_pos_n.val.append(sb_pos_n.val[sbi])
                sk_rot_n.val.append(sb_rot_n.val[sbi])
                if sk_scale_n is not None:
                    if sb_scale_n is not None and sbi < len(sb_scale_n.val):
                        sk_scale_n.val.append(sb_scale_n.val[sbi])
                    else:
                        sk_scale_n.val.append(KVNode(NT_FLOAT, 1.0))

    # Build hitbox bone remap tail directly from base_hbsets_node in exact hitbox iteration order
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

    # Base rig meshes are hidden (`base_active_mask = 0`): emit strictly `skin_mdl` mesh blocks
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
        _upgrade_mdat_drawcalls(s_mdat_root, {})

        # Attach base_rig's verified hitboxsets & attachments (preserving any extra skin attachments like attach_banner)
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
        bone_remap = [comp_bmap_ci.get(bn.lower(), 0) for bn in s_mdat_bones]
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


def prune_stale_composite_vmdls(addon_game_dir: Path | None, active_composite_mdls: set[str]) -> int:
    eff_game_dir = (addon_game_dir or DEFAULT_ADDON_GAME_DIR).expanduser().resolve()
    out_dir = eff_game_dir / "models" / "ot_hitbox_units"
    if not out_dir.is_dir():
        return 0
    active_files = {Path(m).name + "_c" for m in active_composite_mdls if m}
    removed = 0
    for cand in out_dir.glob("*_composite_*.vmdl_c"):
        if cand.name not in active_files:
            cand.unlink(missing_ok=True)
            removed += 1
    return removed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Patch zero-hitbox Dota 2 unit models into game/models/ot_hitbox_units/*.vmdl_c")
    parser.add_argument("--force", action="store_true", help="Re-generate all patched `.vmdl_c` files even if already present")
    parser.add_argument("--addon-game-dir", type=Path, default=DEFAULT_ADDON_GAME_DIR, help="Target addon game/ directory")
    parser.add_argument("--game-dir", type=Path, default=None, help="Explicit Dota 2 native game/ directory")
    args = parser.parse_args(argv)

    written = ensure_patched_unit_hitboxes(addon_game_dir=args.addon_game_dir, force=args.force, dota_game_dir=args.game_dir)
    if written:
        print(f"[patch_unit_hitboxes] Wrote {len(written)} patched model(s) -> {args.addon_game_dir / 'models/ot_hitbox_units'}")
    else:
        print(f"[patch_unit_hitboxes] All {len(PATCHED_MODEL_REMAP)} patched models already up-to-date.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
