"""Transactional Two-Mode Post-Quit Skinchanger & `/usr/bin/source2viewer-cli` VPK/Wargame Synchronizer.

Implements:
- Mode 1 (`--mode auto`): Groups session loadouts by `hero_npc` in appearance order:
    1st -> `CM*` Commander (`commanders.jsonl`)
    2nd -> `AH*` Recruitable Ally Captain (`troops.jsonl`), falling back to `EH*[0]` when `hero_npc` has `0` `AH*`
    3rd -> first unassigned `EH*` Enemy Captain (`troops.jsonl`; raises `SkinchangerValidationError` if none remains)
    4th+ -> raises `SkinchangerValidationError`
- Mode 2 (`--mode pair`): Prints `#1..#N` loadout summary table and pairs against `--uids` or interactive TTY input
  (`CM*`/`CMD_*`/`cmd_default_*`, `AH*`, `EH*`, `EB*`, `AC*`, `EC*`, `-`/`SKIP`, `q`), enforcing roster guards:
    * `CM001..127`: 1:1 `hero_npc` match + `bound_summons` preservation/update
    * `AH001..110` / `EH001..053`: same-hero or cross-hero swap, `SM01..20` summon orphan guard, melee<->ranged stats sync
    * `EB001..011`: `HERO_SKIN_UNIT` boss update (`EB011` Sovereign preserved) + `EB001` `CREATURE_BOSS -> HERO_SKIN_UNIT` at `451.5u`
    * `AC001..180` / `EC001..078`: `HERO_CREEP_UNIT` conversion, `EC*` `gauntlet_role` guard, `UNIT_BENCH200_POOLS` (`16` ground + `8` air/side) guard
- VPK & `/usr/bin/source2viewer-cli` (with pure-Python `VpkArchive` + BinaryKV3 fallback) synchronizer:
    * Syncs newly referenced `.vmdl` & econ items into `model_meshgroups.jsonl`, `econ_itemdefs.jsonl`, `econ_vfx.jsonl`,
      and `wearable_activity_modifiers.json` (`wearable_act_mods` + overwriting `special_attach_itemdefs[uid] = item_styles`)
    * Recomputes `wargame_unit_specs.jsonl` in-place (`vmdl_z_min`, `vmdl_z_max`, `unscaled_crown_z`, `target_world_z`,
      `new_scale`, `world_xy`, `body_vis_r`, `proj_collision_size`, `health_bar_offset`, `attack_cap`, `attack_range`,
      `projectile_model`, `projectile_speed`)
- Atomic `save_data/backups_<YYYYMMDD_HHMMSS>/` snapshot, `os.replace` writes, optional `./arcade build outworld_tavern --skip-maps`,
  and automatic snapshot rollback on non-zero build exit.
"""
from __future__ import annotations

import copy
import ctypes
import ctypes.util
from dataclasses import dataclass
from datetime import datetime
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
from typing import Any

from .demo_logger import _base_key, parse_kv1_nested
from .local_bridge import REPO_ROOT, SAVE_DIR
from .steam_locator import locate_native_game_dir
from .vpk_reader import VpkArchive, open_vpk

DEFAULT_UNITS_DIR = REPO_ROOT / "addons" / "outworld_tavern" / "data" / "units"
SOURCE2VIEWER_BIN = Path("/usr/bin/source2viewer-cli")

DEFAULT_TINY_TREE_MODEL = "models/heroes/tiny/tiny_tree/tiny_tree.vmdl"
TINY_BASE_ANIM_MODEL = "models/heroes/tiny/tiny_04/tiny_04.vmdl"
NS_DAY_MODEL = "models/heroes/nightstalker/nightstalker.vmdl"
NS_NIGHT_MODEL = "models/heroes/nightstalker/nightstalker_night.vmdl"

ZERO_HITBOX_UNIT_MODELS: tuple[str, ...] = (
    "models/events/crownfall/shmup_shooting/the_plague_burner_mount_shmup.vmdl",
    "models/heroes/mars/mars_soldier.vmdl",
    "models/heroes/techies/fx_techies_remote_cart.vmdl",
    "models/heroes/techies/fx_techies_remote_cart_elephant.vmdl",
    "models/items/techies/farming_techies_cart/farming_techies_cart.vmdl",
)
PATCHED_MODEL_REMAP: dict[str, str] = {
    mdl: f"models/ot_hitbox_units/{re.sub(r'[^a-zA-Z0-9_]', '_', Path(mdl).stem.lower())}.vmdl"
    for mdl in ZERO_HITBOX_UNIT_MODELS
}

NON_WEARABLE_PATH_SUBSTRINGS: tuple[str, ...] = (
    "invisiblebox.vmdl",
    "error.vmdl",
    "prop_null.vmdl",
    "/pedestal/",
    "/bear/",
    "spirit_bear",
    "viciouskrait_panda",
    "true_form",
    "/boar/",
    "beast_boar",
    "warhound",
    "fotw_wolf",
    "/hawk/",
    "fotw_eagle",
    "_raven.vmdl",
    "_owl.vmdl",
    "telepathy_hawk",
    "/spiderling/",
    "_spiderling",
    "/furion/treant/",
    "_treant.vmdl",
    "shroomthing",
    "lakad_coconut",
    "/wolves/",
    "_wolves_",
    "_summons.vmdl",
    "lycan_wolf.vmdl",
    "/forge_spirit/",
    "forge_spirit",
    "forged_spirit",
    "/eidolon/",
    "eidelon.vmdl",
    "_eidolon",
    "cosmic_probe",
    "severed_shades",
    "/familiar",
    "_familiar",
    "vulture_wraith",
    "/golem/",
    "archivist_golem",
    "warlock_demon",
    "doom_of_ithogoaki",
    "pitlord_ultimate",
    "burning_army",
    "immortal_army",
    "_summon.vmdl",
    "exorcism",
    "_spirit_alt.vmdl",
    "peacock_priest_spirit",
    "mermaids_queen_spirit",
    "dp_tomb_queen_ability",
    "scalefiends_hatred_familiars",
    "carrion_bloom_ghosts",
    "darkwood_eulogy_spirit",
    "supernova",
    "/phoenix/ultimate/",
    "_egg.vmdl",
    "dark_owl_owlet",
    "sun_pyramid",
    "_cog.vmdl",
    "_cogs.vmdl",
    "power_cog",
    "sun_idol",
    "star_cogs",
    "farm_mechanic_ability",
    "experiment_subject_no08",
    "furnators_furnace",
    "remote_cart",
    "proximity_mine",
    "prox_mine",
    "remote_mine",
    "fx_bigshot_mine",
    "pirate_of_treasures_mines",
    "immortal_sign",
    "_sign.vmdl",
    "_sign/",
    "_bomb.vmdl",
    "remotebomb",
    "palico_bomb",
    "sapper_squad_bomb",
    "trap_invis",
    "psionic_trap",
    "homing_missile",
    "/sigil/",
    "_sigil.vmdl",
    "tombstone",
    "direstones_corruption_minion",
    "idol_tower",
    "flesh_golem",
    "healing_ward",
    "jugg_healing_ward",
    "/ward/",
    "/wards/",
    "wd_ward",
    "mechamancer_ward",
    "deathbringer_ward",
    "serpent_ward",
    "plague_ward",
    "nether_ward",
    "rubick_arcana_base",
    "rubick_arcana_cube",
    "rubick_dark_willow",
    "_rubick.vmdl",
    "spirit_bear_rubick",
    "rattletrap_cog_rubick",
    "rubick_arcana_phoenix_egg",
    "rubick_visage_familiar",
    "fx_techies_remote_cart_rubick",
    "dragon_knight_dragon.vmdl",
    "rathalos_capcom.vmdl",
    "_shapeshift_form.vmdl",
    "dreadhunt_demon.vmdl",
    "heroes/terrorblade/demon.vmdl",
    "heroes/muerta/muerta_ult.vmdl",
)

SUMMON_KIND_SUBSTRINGS: dict[str, tuple[str, ...]] = {
    "spirit_bear": ("/bear/", "spirit_bear", "viciouskrait_panda"),
    "treant": ("/furion/treant/", "_treant.vmdl", "treant/", "shroomthing", "lakad_coconut"),
    "spiderling": ("/spiderling/", "_spiderling"),
    "familiar": ("/familiar", "_familiar", "vulture_wraith", "scalefiends_hatred_familiars"),
    "golem": ("/golem/", "archivist_golem", "warlock_demon", "doom_of_ithogoaki"),
    "forge_spirit": ("/forge_spirit/", "forge_spirit", "forged_spirit"),
    "boar": ("/boar/", "beast_boar", "beast_deming"),
    "hawk": ("/hawk/", "fotw_eagle", "_raven.vmdl", "_owl.vmdl", "telepathy_hawk", "beastmaster_bird"),
    "wolves": ("/wolves/", "_wolves_", "lycan_wolf", "fotw_wolf", "warhound"),
    "eidolon": ("/eidolon/", "eidelon.vmdl", "_eidolon", "cosmic_probe", "severed_shades"),
}

_CJK_ONLY_RE = re.compile(r"[\u4e00-\u9fff]+")
_VALID_SHORT_CJK_RE = re.compile(r"^[\u4e00-\u9fff]{1,6}$")
_SLOT_SUFFIX_STRIPS: tuple[str, ...] = (
    "捆绑包", "套装", "武器", "副手", "王冠", "护腕", "长剑", "面具", "肩铠",
    "腰带", "头部", "手臂", "背部", "尾部", "利爪", "护肩", "头饰", "披风",
    "坐骑", "战斧", "坚盾", "战矛", "战盔", "护甲", "铠甲", "腿部", "颈部", "底座",
)
_WEAPON_CROWN_EXCL_SUBSTRS: tuple[str, ...] = (
    "weapon", "sword", "spear", "lance", "halberd", "staff", "bow", "dagger", "axe", "hammer", "club", "banner",
)


class SkinchangerError(Exception):
    """Base error for skinchanger validation or execution failures."""


class SkinchangerValidationError(SkinchangerError):
    """Raised when loadout/UID pairing or roster invariants fail validation (`0` bytes written)."""


class SkinchangerCancelledError(SkinchangerError):
    """Raised when the user explicitly cancels interactive `--mode pair` with `q`."""


@dataclass(frozen=True)
class NormalizedLoadout:
    index: int
    hero_npc: str
    hero_zh: str
    hero_en: str
    skin_name_zh: str
    skin_name_en: str
    rig_model: str
    rig_material_group: str
    rig_bodygroups: dict[str, int]
    wearable_models: list[str]
    raw_models: list[str]
    model_styles: dict[str, dict[str, Any]]
    item_defs: list[str]
    item_styles: list[list[int]]
    entity_model_overrides: dict[str, str]
    bundle_def_id: int | None


@dataclass(frozen=True)
class ModelVpkMeta:
    model: str
    m_meshGroups: list[str]
    m_refMeshGroupMasks: list[int]
    m_refLODGroupMasks: list[int]
    m_nDefaultMeshGroupMask: int
    material_groups: list[str]
    embedded_vpcfs: list[str]
    vmdl_z_min: float
    vmdl_z_max: float
    unscaled_xy: float


@dataclass(frozen=True)
class PlannedMutation:
    loadout: NormalizedLoadout
    target_uid: str
    category: str  # "CM" | "AH" | "EH" | "EB" | "AC" | "EC"
    prev_summary: str
    new_summary: str


def _render_model(mdl: str) -> str:
    return PATCHED_MODEL_REMAP.get(mdl, mdl)


def is_non_wearable_unit_model(mdl: str, hero_npc: str = "") -> bool:
    ml = (mdl or "").strip().lower()
    if not ml:
        return True
    if hero_npc == "npc_dota_hero_techies" and "_arms/" in ml:
        return True
    if hero_npc in ("npc_dota_hero_shredder", "npc_dota_hero_sven") and ("siege_golem_" in ml or "glittering_hawk_" in ml):
        return False
    return any(sub in ml for sub in NON_WEARABLE_PATH_SUBSTRINGS)


def filter_unit_wearables(models: list[str], rig_model: str, hero_npc: str) -> list[str]:
    rig_norm = (rig_model or "").strip().lower()
    out: list[str] = []
    seen: set[str] = set()
    for m in models:
        ms = str(m or "").strip()
        ml = ms.lower()
        if not ml or ml == rig_norm or ml in seen or is_non_wearable_unit_model(ms, hero_npc):
            continue
        if rig_norm == "models/heroes/luna/luna.vmdl" and ml == "models/heroes/luna/luna_head.vmdl":
            continue
        seen.add(ml)
        out.append(ms)
    return out


def split_tiny_body_and_weapon(rig_mdl: str, wearables: list[str]) -> tuple[str, list[str]]:
    rl = (rig_mdl or "").lower()
    rig_is_grow4 = any(tok in rl for tok in ("lvl_04", "_t4", "_large", "_giant_04", "tiny_astral_order_back", "tiny_04"))
    body_mdl = rig_mdl if rig_is_grow4 else ""
    weap_mdls: list[str] = []
    for wm in wearables:
        wl = wm.lower()
        if "tiny_01" in wl or "tiny_02" in wl or "tiny_03" in wl:
            continue
        if any(tok in wl for tok in ("weapon", "sword", "_tree", "club", "palm", "haunted_tree", "crystal_vine")):
            weap_mdls.append(wm)
        elif not body_mdl and any(tok in wl for tok in ("lvl_04", "_t4", "_large", "_giant_04", "_back.vmdl", "_04.vmdl")):
            body_mdl = wm
    if not weap_mdls:
        weap_mdls.append(DEFAULT_TINY_TREE_MODEL)
    eff_rig = body_mdl if body_mdl else TINY_BASE_ANIM_MODEL
    return eff_rig, weap_mdls


def resolve_ns_night_wearables(day_wearables: list[str]) -> list[str]:
    out: list[str] = []
    for wm in day_wearables:
        if wm.endswith("_night.vmdl"):
            out.append(wm)
        elif "/black_nihility/black_nihility_" in wm:
            out.append(wm.replace("/black_nihility/black_nihility_", "/black_nihility/black_nihility_night_"))
        elif wm.endswith(".vmdl"):
            out.append(wm[:-5] + "_night.vmdl")
        else:
            out.append(wm)
    return out


def sanitize_short_cjk(
    skin_name_zh: str,
    hero_zh: str,
    existing_zh: str = "",
    *,
    same_hero: bool = True,
    prefer_captain_suffix: bool = False,
) -> str:
    """Produce a guaranteed `1..6` pure CJK string (`^[\\u4e00-\\u9fff]{1,6}$`), preserving existing if no CJK."""
    existing_cjk = "".join(_CJK_ONLY_RE.findall(existing_zh or ""))[:6]
    hero_cjk = "".join(_CJK_ONLY_RE.findall(hero_zh or ""))[:6]

    raw = (skin_name_zh or "").strip()
    if raw in ("", "默认外观"):
        if same_hero and existing_cjk:
            return existing_cjk
        if hero_cjk:
            return hero_cjk[:6]
        return existing_cjk or "无名统领"

    cleaned = re.sub(r"[（(][^）)]*[）)]", "", raw)
    for pfx in (f"{hero_zh}·", f"{hero_zh} · ", f"{hero_zh}-", f"{hero_zh}—"):
        if hero_zh and cleaned.startswith(pfx):
            cleaned = cleaned[len(pfx) :].strip()
    primary_seg = re.split(r"[+＋/／|｜]", cleaned)[0].strip()
    sub_segs = [s.strip() for s in re.split(r"[-—·:：]", primary_seg) if s.strip()]
    core_seg = sub_segs[0] if sub_segs else primary_seg

    cjk = "".join(_CJK_ONLY_RE.findall(core_seg))
    for suf in _SLOT_SUFFIX_STRIPS:
        if cjk.endswith(suf) and len(cjk) - len(suf) >= 2:
            cjk = cjk[: -len(suf)]
            break

    if not cjk:
        cjk = "".join(_CJK_ONLY_RE.findall(cleaned))
    if not cjk:
        if existing_cjk and same_hero:
            return existing_cjk
        if hero_cjk:
            return hero_cjk[:6]
        return existing_cjk or "秘境精锐"

    if prefer_captain_suffix and hero_cjk and len(cjk) <= 4 and not cjk.endswith(hero_cjk[-2:]):
        merged = (cjk[:4] + hero_cjk[-2:])[:6]
        if _VALID_SHORT_CJK_RE.fullmatch(merged):
            return merged

    out = cjk[:6]
    assert _VALID_SHORT_CJK_RE.fullmatch(out), f"Invalid CJK short name {out!r}"
    return out


def clean_commander_skinset_zh(skin_name_zh: str) -> str:
    parts = [p.strip() for p in (skin_name_zh or "").split("+") if p.strip()]
    if not parts:
        return "传世统帅战甲"
    return " · ".join(parts[:2])[:42]


def find_custom_summon_model(loadout: NormalizedLoadout, kind_id: str, pak: VpkArchive | None) -> str | None:
    """Return a VPK-verified custom summon `.vmdl` logged in `loadout` for `kind_id`, or None."""
    needles = SUMMON_KIND_SUBSTRINGS.get(kind_id, ())
    if not needles:
        return None
    candidates: list[str] = []
    for _asset, mod_mdl in loadout.entity_model_overrides.items():
        if mod_mdl and mod_mdl.endswith(".vmdl"):
            candidates.append(mod_mdl)
    for rm in loadout.raw_models:
        if rm and rm.endswith(".vmdl"):
            candidates.append(rm)
    for cand in candidates:
        cl = cand.lower()
        if any(nd in cl for nd in needles) and "_rubick" not in cl and "pedestal" not in cl:
            if pak is None or (cand + "_c") in pak:
                return cand
    return None


# ---------------------------------------------------------------------------
# Pure-Python BinaryKV3 / RERL Fallback + `/usr/bin/source2viewer-cli` Inspector
# ---------------------------------------------------------------------------
class _FallbackCompression:
    def __init__(self) -> None:
        lz4_name = ctypes.util.find_library("lz4")
        zstd_name = ctypes.util.find_library("zstd")
        if not lz4_name or not zstd_name:
            raise RuntimeError("System liblz4 / libzstd not found for binary KV3 fallback")
        self.lz4 = ctypes.CDLL(lz4_name)
        self.lz4.LZ4_decompress_safe.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int, ctypes.c_int]
        self.lz4.LZ4_decompress_safe.restype = ctypes.c_int
        self.zstd = ctypes.CDLL(zstd_name)
        self.zstd.ZSTD_decompress.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_size_t]
        self.zstd.ZSTD_decompress.restype = ctypes.c_size_t
        self.zstd.ZSTD_isError.argtypes = [ctypes.c_size_t]
        self.zstd.ZSTD_isError.restype = ctypes.c_uint

    def decompress_lz4(self, src: bytes, expected_len: int) -> bytes:
        if expected_len == 0:
            return b""
        dst = ctypes.create_string_buffer(expected_len)
        if self.lz4.LZ4_decompress_safe(src, dst, len(src), expected_len) != expected_len:
            raise ValueError("LZ4 decompress size mismatch")
        return dst.raw

    def decompress_zstd(self, src: bytes, expected_len: int) -> bytes:
        if expected_len == 0:
            return b""
        dst = ctypes.create_string_buffer(expected_len)
        written = self.zstd.ZSTD_decompress(dst, expected_len, src, len(src))
        if self.zstd.ZSTD_isError(written) or written != expected_len:
            raise ValueError("ZSTD decompress size mismatch")
        return dst.raw


def _parse_rerl_binary(bdata: bytes) -> list[str]:
    if len(bdata) < 8:
        return []
    rel_off, count = struct.unpack_from("<ii", bdata, 0)
    if count <= 0:
        return []
    arr_start = rel_off
    out: list[str] = []
    for i in range(count):
        entry_pos = arr_start + i * 16
        if entry_pos + 16 > len(bdata):
            break
        _res_id, str_rel = struct.unpack_from("<Qq", bdata, entry_pos)
        s_pos = entry_pos + 8 + str_rel
        if 0 <= s_pos < len(bdata):
            nul = bdata.find(b"\x00", s_pos)
            raw = bdata[s_pos:nul] if nul >= 0 else bdata[s_pos:]
            out.append(raw.decode("utf-8", errors="replace"))
    return out


def _decode_kv3_plain_fallback(block: bytes, codec: _FallbackCompression) -> Any:
    """Minimal BinaryKV3 v1..v5 plain-Python object decoder for fallback when `source2viewer-cli` is absent."""
    magic = struct.unpack_from("<I", block, 0)[0]
    version = magic & 0xFF
    if (magic & 0xFFFFFF00) != 0x4B563300 or not (1 <= version <= 5):
        raise ValueError(f"Unsupported BinaryKV3 magic: 0x{magic:08X}")
    pos = 20
    comp_method = struct.unpack_from("<I", block, pos)[0]
    pos += 4
    count_b2 = count_types = size_blobs_bytes = 0
    count_b1_buf2 = count_b2_buf2 = count_b4_buf2 = count_b8_buf2 = count_objs_buf2 = 0
    if version == 1:
        count_b1, count_b4, count_b8, size_uncomp_total = struct.unpack_from("<iiii", block, pos)
        pos += 16
        size_uncomp_buf1, size_comp_buf1 = size_uncomp_total, len(block) - pos
        size_uncomp_buf2 = size_comp_buf2 = 0
    else:
        comp_dict_id, _ = struct.unpack_from("<HH", block, pos)
        pos += 4
        if comp_dict_id != 0:
            raise ValueError(f"Unsupported KV3 dict: {comp_dict_id}")
        (
            count_b1, count_b4, count_b8, count_types, _co, _ca,
            size_uncomp_total, size_comp_total, _cblk, size_blobs_bytes,
        ) = struct.unpack_from("<iiiiHHiiii", block, pos)
        pos += 36
        if version >= 4:
            count_b2, _ = struct.unpack_from("<ii", block, pos)
            pos += 8
        if version >= 5:
            (
                size_uncomp_buf1, size_comp_buf1, size_uncomp_buf2, size_comp_buf2,
                count_b1_buf2, count_b2_buf2, count_b4_buf2, count_b8_buf2,
                _cn, count_objs_buf2, _ca5, _cae5,
            ) = struct.unpack_from("<12i", block, pos)
            pos += 48
        else:
            size_uncomp_buf1, size_comp_buf1 = size_uncomp_total, size_comp_total
            size_uncomp_buf2 = size_comp_buf2 = 0

    def _align(o: int, a: int) -> int:
        r = o % a
        return o if r == 0 else o + (a - r)

    def _read_buf(usz: int, csz: int) -> bytes:
        nonlocal pos
        if comp_method == 0:
            d = block[pos : pos + usz]; pos += usz; return d
        if comp_method == 1:
            d = codec.decompress_lz4(block[pos : pos + csz], usz); pos += csz; return d
        if comp_method == 2:
            d = codec.decompress_zstd(block[pos : pos + csz], usz); pos += csz; return d
        raise ValueError(f"Unsupported KV3 comp_method {comp_method}")

    sz_d1 = size_uncomp_buf1 + size_blobs_bytes if (version < 5 and comp_method == 2) else size_uncomp_buf1
    buf1 = _read_buf(sz_d1, size_comp_buf1)[:size_uncomp_buf1]
    off = 0
    b1_1 = buf1[off : off + count_b1]; off += count_b1
    b1_2 = b""; b1_4 = b""; b1_8 = b""
    if count_b2 > 0:
        off = _align(off, 2); b1_2 = buf1[off : off + count_b2 * 2]; off += count_b2 * 2
    if count_b4 > 0:
        off = _align(off, 4); b1_4 = buf1[off : off + count_b4 * 4]; off += count_b4 * 4
    if count_b8 > 0:
        off = _align(off, 8); b1_8 = buf1[off : off + count_b8 * 8]; off += count_b8 * 8
    elif version < 5:
        off = _align(off, 8)

    l1 = [b1_1, 0, b1_2, 0, b1_4, 0, b1_8, 0]
    n_str = struct.unpack_from("<i", l1[4], l1[5])[0]; l1[5] += 4
    strings: list[str] = []
    if version >= 5:
        sc = l1[1]
        for _ in range(n_str):
            e = l1[0].find(b"\x00", sc)
            strings.append(l1[0][sc:e].decode("utf-8", "replace")); sc = e + 1
        l1[1] = sc
        aux = l1
        buf2 = _read_buf(size_uncomp_buf2, size_comp_buf2)
        o2 = count_objs_buf2 * 4
        obj_lens = buf2[:o2]
        b2_1 = buf2[o2 : o2 + count_b1_buf2]; o2 += count_b1_buf2
        b2_2 = b""; b2_4 = b""; b2_8 = b""
        if count_b2_buf2 > 0:
            o2 = _align(o2, 2); b2_2 = buf2[o2 : o2 + count_b2_buf2 * 2]; o2 += count_b2_buf2 * 2
        if count_b4_buf2 > 0:
            o2 = _align(o2, 4); b2_4 = buf2[o2 : o2 + count_b4_buf2 * 4]; o2 += count_b4_buf2 * 4
        if count_b8_buf2 > 0:
            o2 = _align(o2, 8); b2_8 = buf2[o2 : o2 + count_b8_buf2 * 8]; o2 += count_b8_buf2 * 8
        types_b = buf2[o2 : o2 + count_types]
        main = [b2_1, 0, b2_2, 0, b2_4, 0, b2_8, 0]
    else:
        obj_lens = b""
        aux = main = l1
        s_start = off
        for _ in range(n_str):
            e = buf1.find(b"\x00", off)
            strings.append(buf1[off:e].decode("utf-8", "replace")); off = e + 1
        t_len = (size_uncomp_total - off - 4) if version == 1 else (count_types - off + s_start)
        types_b = buf1[off : off + t_len]

    tp = olp = 0

    def rtype() -> int:
        nonlocal tp
        db = types_b[tp]; tp += 1
        if version >= 3:
            if db & 0x80: tp += 1
            if db & 0x40: tp += 1
            return db & 0x3F
        if db & 0x80: tp += 1
        return db & 0x7F

    def rnode(dt: int, ln: list[Any]) -> Any:
        nonlocal olp
        if dt == 1: return None
        if dt in (13, 14): return dt == 13
        if dt == 2: v = ln[0][ln[1]] != 0; ln[1] += 1; return v
        if dt in (15, 16): return 0 if dt == 15 else 1
        if dt in (26, 27): return 0 if dt == 26 else 1
        if dt in (17, 18): return 0.0 if dt == 17 else 1.0
        if dt == 22: v = struct.unpack_from("<b", ln[0], ln[1])[0]; ln[1] += 1; return v
        if dt == 23: v = ln[0][ln[1]]; ln[1] += 1; return v
        if dt == 20: v = struct.unpack_from("<h", ln[2], ln[3])[0]; ln[3] += 2; return v
        if dt == 21: v = struct.unpack_from("<H", ln[2], ln[3])[0]; ln[3] += 2; return v
        if dt == 11: v = struct.unpack_from("<i", ln[4], ln[5])[0]; ln[5] += 4; return v
        if dt == 12: v = struct.unpack_from("<I", ln[4], ln[5])[0]; ln[5] += 4; return v
        if dt == 19: v = struct.unpack_from("<f", ln[4], ln[5])[0]; ln[5] += 4; return v
        if dt == 3: v = struct.unpack_from("<q", ln[6], ln[7])[0]; ln[7] += 8; return v
        if dt == 4: v = struct.unpack_from("<Q", ln[6], ln[7])[0]; ln[7] += 8; return v
        if dt == 5: v = struct.unpack_from("<d", ln[6], ln[7])[0]; ln[7] += 8; return v
        if dt == 6:
            sid = struct.unpack_from("<i", main[4], main[5])[0]; main[5] += 4
            return strings[sid] if 0 <= sid < len(strings) else ""
        if dt == 7:
            return b""
        if dt == 8:
            al = struct.unpack_from("<i", main[4], main[5])[0]; main[5] += 4
            return [rnode(rtype(), main) for _ in range(al)]
        if dt in (10, 24, 25):
            if dt == 10:
                al = struct.unpack_from("<i", main[4], main[5])[0]; main[5] += 4
            else:
                al = main[0][main[1]]; main[1] += 1
            st = rtype()
            eln = aux if dt == 25 else main
            return [rnode(st, eln) for _ in range(al)]
        if dt == 9:
            if version >= 5:
                ol = struct.unpack_from("<i", obj_lens, olp)[0]; olp += 4
            else:
                ol = struct.unpack_from("<i", main[4], main[5])[0]; main[5] += 4
            out: dict[str, Any] = {}
            for _ in range(ol):
                sid = struct.unpack_from("<i", main[4], main[5])[0]; main[5] += 4
                k = strings[sid] if 0 <= sid < len(strings) else ""
                out[k] = rnode(rtype(), main)
            return out
        raise ValueError(f"Unsupported KV3 dtype {dt}")

    return rnode(rtype(), main)


_S2V_BLOCK_SPLIT_RE = re.compile(r"^--- Data for block \"([A-Z0-9_]+)\" ---\s*$", re.MULTILINE)
_RERL_RES_RE = re.compile(r'm_pResourceName\s*=\s*"([^"]+)"')
_KV3_STR_ARRAY_ITEM_RE = re.compile(r'"((?:\\.|[^"\\])*)"')
_KV3_INT_RE = re.compile(r"-?\d+")
_KV3_MAT_GROUP_RE = re.compile(r'm_materialGroups\s*=\s*\[(.*?)\n\t\]', re.DOTALL)
_KV3_MNAME_RE = re.compile(r'm_name\s*=\s*"([^"]*)"')
_SCENE_MIN_RE = re.compile(r"m_vMinBounds\s*=\s*\[\s*([-+0-9.eE]+)\s*,\s*([-+0-9.eE]+)\s*,\s*([-+0-9.eE]+)\s*\]")
_SCENE_MAX_RE = re.compile(r"m_vMaxBounds\s*=\s*\[\s*([-+0-9.eE]+)\s*,\s*([-+0-9.eE]+)\s*,\s*([-+0-9.eE]+)\s*\]")


def _extract_kv3_top_field(data_txt: str, field_name: str) -> str:
    m = re.search(rf"^\t{re.escape(field_name)}\s*=\s*(.+?)(?=^\t[a-zA-Z_]\w*\s*=|\Z)", data_txt, re.MULTILINE | re.DOTALL)
    return m.group(1).strip() if m else ""


class Source2ModelInspector:
    """Extracts `.vmdl_c` `DATA`, `RERL`, and `MDAT` metadata via `/usr/bin/source2viewer-cli` with `VpkArchive` fallback."""

    def __init__(self, vpk_path: Path, pak: VpkArchive, addon_game_dir: Path | None = None) -> None:
        self.vpk_path = vpk_path
        self.pak = pak
        self.addon_game_dir = addon_game_dir or (REPO_ROOT / "addons" / "outworld_tavern" / "game")
        self.has_s2v = SOURCE2VIEWER_BIN.is_file() and os.access(SOURCE2VIEWER_BIN, os.X_OK)
        self._cache: dict[str, ModelVpkMeta] = {}
        self._fallback_codec: _FallbackCompression | None = None

    def model_exists(self, mdl: str) -> bool:
        if not mdl:
            return False
        rel_c = _render_model(mdl).lstrip("/") + "_c"
        raw_c = mdl.lstrip("/") + "_c"
        return (raw_c in self.pak) or (rel_c in self.pak) or (self.addon_game_dir / rel_c).is_file()

    def inspect(self, mdl: str) -> ModelVpkMeta:
        norm = mdl.strip().lstrip("/")
        if norm in self._cache:
            return self._cache[norm]

        vpk_rel_c = norm + "_c"
        local_c = self.addon_game_dir / (_render_model(norm) + "_c")
        if vpk_rel_c not in self.pak and not local_c.is_file():
            raise SkinchangerValidationError(f"Model not found in pak01_dir.vpk or local addon: {norm}")

        meta: ModelVpkMeta | None = None
        if self.has_s2v:
            try:
                meta = self._inspect_via_s2v(norm, vpk_rel_c, local_c)
            except Exception:
                meta = None
        if meta is None:
            meta = self._inspect_via_python_fallback(norm, vpk_rel_c, local_c)

        self._cache[norm] = meta
        return meta

    def _inspect_via_s2v(self, norm: str, vpk_rel_c: str, local_c: Path) -> ModelVpkMeta:
        if vpk_rel_c in self.pak:
            cmd = [str(SOURCE2VIEWER_BIN), "-i", str(self.vpk_path), "-f", vpk_rel_c, "-b", "DATA,RERL,MDAT"]
        else:
            cmd = [str(SOURCE2VIEWER_BIN), "-i", str(local_c), "-b", "DATA,RERL,MDAT"]
        proc = subprocess.run(cmd, check=True, capture_output=True, text=True, timeout=20)
        parts = _S2V_BLOCK_SPLIT_RE.split(proc.stdout)
        blocks_by_name: dict[str, list[str]] = {}
        for idx in range(1, len(parts), 2):
            bname = parts[idx]
            bbody = parts[idx + 1] if idx + 1 < len(parts) else ""
            blocks_by_name.setdefault(bname, []).append(bbody)

        rerl_txt = "\n".join(blocks_by_name.get("RERL", []))
        embedded_vpcfs = sorted({
            res for res in _RERL_RES_RE.findall(rerl_txt)
            if res.endswith(".vpcf") and "generic_gameplay/dust_impact" not in res
        })

        data_txt = "\n".join(blocks_by_name.get("DATA", []))
        mg_raw = _extract_kv3_top_field(data_txt, "m_meshGroups")
        m_mesh_groups = _KV3_STR_ARRAY_ITEM_RE.findall(mg_raw)

        rmask_raw = _extract_kv3_top_field(data_txt, "m_refMeshGroupMasks")
        ref_mesh_masks = [int(x) & 0xFFFFFFFFFFFFFFFF for x in _KV3_INT_RE.findall(rmask_raw)]

        lmask_raw = _extract_kv3_top_field(data_txt, "m_refLODGroupMasks")
        ref_lod_masks = [int(x) for x in _KV3_INT_RE.findall(lmask_raw)]

        def_mask_raw = _extract_kv3_top_field(data_txt, "m_nDefaultMeshGroupMask")
        def_ints = _KV3_INT_RE.findall(def_mask_raw)
        default_mask = (int(def_ints[0]) & 0xFFFFFFFFFFFFFFFF) if def_ints else 0xFFFFFFFFFFFFFFFF

        mat_groups: list[str] = []
        if mg_blk := _KV3_MAT_GROUP_RE.search(data_txt):
            mat_groups = _KV3_MNAME_RE.findall(mg_blk.group(1))

        # Parse scene object bounds across MDAT blocks first; fall back to hitbox bounds if empty
        scene_mins: list[tuple[float, float, float]] = []
        scene_maxs: list[tuple[float, float, float]] = []
        hb_mins: list[tuple[float, float, float]] = []
        hb_maxs: list[tuple[float, float, float]] = []
        for mdat_txt in blocks_by_name.get("MDAT", []):
            so_sec = mdat_txt.split("m_hitboxsets =", 1)[0]
            for m in _SCENE_MIN_RE.finditer(so_sec):
                scene_mins.append((float(m.group(1)), float(m.group(2)), float(m.group(3))))
            for m in _SCENE_MAX_RE.finditer(so_sec):
                scene_maxs.append((float(m.group(1)), float(m.group(2)), float(m.group(3))))
            if not scene_mins:
                for m in _SCENE_MIN_RE.finditer(mdat_txt):
                    hb_mins.append((float(m.group(1)), float(m.group(2)), float(m.group(3))))
                for m in _SCENE_MAX_RE.finditer(mdat_txt):
                    hb_maxs.append((float(m.group(1)), float(m.group(2)), float(m.group(3))))

        mins_use = scene_mins or hb_mins
        maxs_use = scene_maxs or hb_maxs
        if mins_use and maxs_use:
            x0, y0, z0 = min(p[0] for p in mins_use), min(p[1] for p in mins_use), min(p[2] for p in mins_use)
            x1, y1, z1 = max(p[0] for p in maxs_use), max(p[1] for p in maxs_use), max(p[2] for p in maxs_use)
            z_min = round(z0, 2)
            z_max = round(max(z0 + 20.0, z1), 2)
            unscaled_xy = round(max(36.0, x1 - x0, y1 - y0), 2)
        else:
            z_min, z_max, unscaled_xy = 0.0, 165.0, 140.0

        return ModelVpkMeta(
            model=norm,
            m_meshGroups=m_mesh_groups,
            m_refMeshGroupMasks=ref_mesh_masks,
            m_refLODGroupMasks=ref_lod_masks,
            m_nDefaultMeshGroupMask=default_mask,
            material_groups=mat_groups,
            embedded_vpcfs=embedded_vpcfs,
            vmdl_z_min=z_min,
            vmdl_z_max=z_max,
            unscaled_xy=unscaled_xy,
        )

    def _inspect_via_python_fallback(self, norm: str, vpk_rel_c: str, local_c: Path) -> ModelVpkMeta:
        if self._fallback_codec is None:
            self._fallback_codec = _FallbackCompression()
        raw = self.pak[vpk_rel_c].read() if vpk_rel_c in self.pak else local_c.read_bytes()
        _fsz, hdr_ver, _rver, blk_rel, blk_cnt = struct.unpack_from("<IHHII", raw, 0)
        if hdr_ver != 12:
            raise ValueError(f"Unexpected Source 2 header version {hdr_ver} in {norm}")
        t_start = 8 + blk_rel
        data_doc: dict[str, Any] = {}
        mdat_docs: list[dict[str, Any]] = []
        rerl_refs: list[str] = []
        for i in range(blk_cnt):
            p = t_start + i * 12
            btype = raw[p : p + 4].decode("ascii", "replace")
            roff, bsz = struct.unpack_from("<II", raw, p + 4)
            aoff = p + 4 + roff
            bdata = raw[aoff : aoff + bsz]
            if btype == "RERL":
                rerl_refs.extend(_parse_rerl_binary(bdata))
            elif btype == "DATA":
                obj = _decode_kv3_plain_fallback(bdata, self._fallback_codec)
                if isinstance(obj, dict):
                    data_doc = obj
            elif btype == "MDAT":
                obj = _decode_kv3_plain_fallback(bdata, self._fallback_codec)
                if isinstance(obj, dict):
                    mdat_docs.append(obj)

        embedded_vpcfs = sorted({
            r for r in rerl_refs
            if r.endswith(".vpcf") and "generic_gameplay/dust_impact" not in r
        })
        m_mesh_groups = [str(x) for x in (data_doc.get("m_meshGroups") or [])]
        ref_mesh_masks = [int(x) & 0xFFFFFFFFFFFFFFFF for x in (data_doc.get("m_refMeshGroupMasks") or [])]
        ref_lod_masks = [int(x) for x in (data_doc.get("m_refLODGroupMasks") or [])]
        raw_def = data_doc.get("m_nDefaultMeshGroupMask", 0xFFFFFFFFFFFFFFFF)
        default_mask = (int(raw_def) & 0xFFFFFFFFFFFFFFFF) if raw_def is not None else 0xFFFFFFFFFFFFFFFF
        mat_groups = [
            str(mg.get("m_name", ""))
            for mg in (data_doc.get("m_materialGroups") or [])
            if isinstance(mg, dict) and mg.get("m_name") is not None
        ]

        bounds: list[tuple[list[float], list[float]]] = []
        for md in mdat_docs:
            for so in md.get("m_sceneObjects") or []:
                if isinstance(so, dict) and isinstance(so.get("m_vMinBounds"), list) and isinstance(so.get("m_vMaxBounds"), list):
                    bounds.append((so["m_vMinBounds"], so["m_vMaxBounds"]))
        if bounds:
            x0 = min(float(b[0][0]) for b in bounds)
            y0 = min(float(b[0][1]) for b in bounds)
            z0 = min(float(b[0][2]) for b in bounds)
            x1 = max(float(b[1][0]) for b in bounds)
            y1 = max(float(b[1][1]) for b in bounds)
            z1 = max(float(b[1][2]) for b in bounds)
            z_min, z_max = round(z0, 2), round(max(z0 + 20.0, z1), 2)
            unscaled_xy = round(max(36.0, x1 - x0, y1 - y0), 2)
        else:
            z_min, z_max, unscaled_xy = 0.0, 165.0, 140.0

        return ModelVpkMeta(
            model=norm,
            m_meshGroups=m_mesh_groups,
            m_refMeshGroupMasks=ref_mesh_masks,
            m_refLODGroupMasks=ref_lod_masks,
            m_nDefaultMeshGroupMask=default_mask,
            material_groups=mat_groups,
            embedded_vpcfs=embedded_vpcfs,
            vmdl_z_min=z_min,
            vmdl_z_max=z_max,
            unscaled_xy=unscaled_xy,
        )


# ---------------------------------------------------------------------------
# JSON / JSONL I/O & Econ VPK Metadata Index
# ---------------------------------------------------------------------------
def _load_jsonl(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        raise FileNotFoundError(f"Required JSONL file not found: {path}")
    rows: list[dict[str, Any]] = []
    for lineno, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        s = raw.strip()
        if not s or s.startswith("#") or s.startswith("//"):
            continue
        try:
            obj = json.loads(s)
        except json.JSONDecodeError as exc:
            raise SkinchangerValidationError(f"Malformed JSONL at {path}:{lineno}: {exc}") from exc
        if not isinstance(obj, dict):
            raise SkinchangerValidationError(f"Expected JSON object at {path}:{lineno}")
        rows.append(obj)
    return rows


def _serialize_jsonl(rows: list[dict[str, Any]]) -> str:
    return "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows)


def load_demo_loadouts(output_path: Path) -> list[NormalizedLoadout]:
    if not output_path.is_file():
        raise SkinchangerValidationError(f"Loadout JSONL file does not exist: {output_path}")
    raw_rows = _load_jsonl(output_path)
    if not raw_rows:
        raise SkinchangerValidationError(f"Loadout JSONL file is empty (`0` loadouts): {output_path}")

    out: list[NormalizedLoadout] = []
    for idx, row in enumerate(raw_rows, start=1):
        he = row.get("homm_export") if isinstance(row.get("homm_export"), dict) else row
        hero_npc = str(he.get("source_hero_npc") or row.get("hero_npc") or "").strip()
        if not hero_npc.startswith("npc_dota_hero_"):
            raise SkinchangerValidationError(f"Row #{idx} in {output_path} has invalid hero_npc={hero_npc!r}")

        hero_zh = str(he.get("source_hero_zh") or row.get("hero_zh") or hero_npc).strip()
        hero_en = str(he.get("source_hero_en") or row.get("hero_en") or hero_npc).strip()
        skin_zh = str(he.get("skin_name_zh") or row.get("skin_name_zh") or "默认外观").strip()
        skin_en = str(he.get("skin_name_en") or row.get("skin_name_en") or "Default Loadout").strip()
        rig_model = str(he.get("rig_model") or row.get("rig_model") or "").strip()
        if not rig_model:
            raise SkinchangerValidationError(f"Row #{idx} ({hero_npc}) in {output_path} is missing rig_model")

        rig_mg = str(he.get("rig_material_group") or row.get("rig_material_group") or "").strip()
        if rig_mg == "default":
            rig_mg = ""
        rig_bgs_raw = he.get("rig_bodygroups") or row.get("rig_bodygroups") or {}
        rig_bgs = {str(k): int(v) for k, v in rig_bgs_raw.items()} if isinstance(rig_bgs_raw, dict) else {}

        raw_w_list = [str(x).strip() for x in (he.get("wearable_models") or row.get("wearable_models") or row.get("models") or []) if str(x).strip()]
        custom_items = row.get("custom_items") if isinstance(row.get("custom_items"), list) else []
        raw_all_models = list(raw_w_list)
        for ci in custom_items:
            if isinstance(ci, dict) and ci.get("model"):
                cm = str(ci["model"]).strip()
                if cm and cm not in raw_all_models:
                    raw_all_models.append(cm)

        clean_wearables = filter_unit_wearables(raw_w_list, rig_model, hero_npc)

        ms_raw = he.get("model_styles") or row.get("model_styles") or {}
        model_styles = copy.deepcopy(ms_raw) if isinstance(ms_raw, dict) else {}

        item_defs = [str(d).strip() for d in (he.get("item_defs") or row.get("item_defs") or []) if str(d).strip().isdigit()]
        raw_istyles = he.get("item_styles") or row.get("item_styles")
        item_styles: list[list[int]] = []
        seen_style_defs: set[int] = set()
        if isinstance(raw_istyles, list):
            for pair in raw_istyles:
                if isinstance(pair, (list, tuple)) and len(pair) >= 2:
                    try:
                        di, si = int(pair[0]), int(pair[1])
                    except (TypeError, ValueError):
                        continue
                    if di not in seen_style_defs:
                        seen_style_defs.add(di)
                        item_styles.append([di, si])
        else:
            for ci in custom_items:
                if isinstance(ci, dict) and ci.get("slot") not in ("taunt", "taunt_persona_1", "action_item"):
                    try:
                        di = int(ci["item_def"])
                        si = int(ci.get("style_idx", 0) or 0)
                    except (KeyError, TypeError, ValueError):
                        continue
                    if di not in seen_style_defs:
                        seen_style_defs.add(di)
                        item_styles.append([di, si])
            for ds in item_defs:
                di = int(ds)
                if di not in seen_style_defs:
                    seen_style_defs.add(di)
                    item_styles.append([di, 0])

        emo_raw = he.get("entity_model_overrides") or row.get("entity_model_overrides") or {}
        emo = {str(k): str(v) for k, v in emo_raw.items() if k and v} if isinstance(emo_raw, dict) else {}

        bundle_def_id: int | None = None
        if he.get("bundle_def_id") is not None and str(he.get("bundle_def_id")).isdigit():
            bundle_def_id = int(he["bundle_def_id"])
        else:
            for ci in custom_items:
                if isinstance(ci, dict) and ci.get("bundle_def_id") is not None and str(ci["bundle_def_id"]).isdigit():
                    bundle_def_id = int(ci["bundle_def_id"])
                    break

        out.append(
            NormalizedLoadout(
                index=idx,
                hero_npc=hero_npc,
                hero_zh=hero_zh,
                hero_en=hero_en,
                skin_name_zh=skin_zh,
                skin_name_en=skin_en,
                rig_model=rig_model,
                rig_material_group=rig_mg,
                rig_bodygroups=rig_bgs,
                wearable_models=clean_wearables,
                raw_models=raw_all_models,
                model_styles=model_styles,
                item_defs=item_defs,
                item_styles=item_styles,
                entity_model_overrides=emo,
                bundle_def_id=bundle_def_id,
            )
        )
    return out


class _LazyVpkEconLookup:
    """Lazy reader for `items_game.txt` and `npc_heroes.txt` inside `pak01_dir.vpk`."""

    def __init__(self, pak: VpkArchive) -> None:
        self.pak = pak
        self._items_by_def: dict[str, dict[str, Any]] | None = None
        self._prefabs: dict[str, dict[str, Any]] | None = None
        self._heroes_kv: dict[str, dict[str, Any]] | None = None

    def items_and_prefabs(self) -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
        if self._items_by_def is None or self._prefabs is None:
            txt = self.pak["scripts/items/items_game.txt"].read().decode("utf-8-sig", errors="replace")
            ig = parse_kv1_nested(txt).get("items_game", {})
            raw_items = ig.get("items", {}) if isinstance(ig, dict) else {}
            raw_prefabs = ig.get("prefabs", {}) if isinstance(ig, dict) else {}
            self._items_by_def = {
                _base_key(k): v for k, v in raw_items.items() if _base_key(k).isdigit() and isinstance(v, dict)
            }
            self._prefabs = {_base_key(k): v for k, v in raw_prefabs.items() if isinstance(v, dict)}
        return self._items_by_def, self._prefabs

    def heroes_kv(self) -> dict[str, dict[str, Any]]:
        if self._heroes_kv is None:
            merged: dict[str, dict[str, Any]] = {}
            base_txt = self.pak["scripts/npc/npc_heroes.txt"].read().decode("utf-8-sig", errors="replace")
            base_root = parse_kv1_nested(base_txt).get("DOTAHeroes", {})
            if isinstance(base_root, dict):
                for hk, hv in base_root.items():
                    bk = _base_key(hk)
                    if bk.startswith("npc_dota_hero_") and isinstance(hv, dict):
                        merged[bk] = dict(hv)
            for en in sorted(self.pak):
                if en.startswith("scripts/npc/heroes/npc_dota_hero_") and en.endswith(".txt"):
                    htxt = self.pak[en].read().decode("utf-8-sig", errors="replace")
                    hdoc = parse_kv1_nested(htxt).get("DOTAHeroes", {})
                    if isinstance(hdoc, dict):
                        for hk, hv in hdoc.items():
                            bk = _base_key(hk)
                            if bk.startswith("npc_dota_hero_") and isinstance(hv, dict):
                                merged.setdefault(bk, {}).update(hv)
            self._heroes_kv = merged
        return self._heroes_kv


# ---------------------------------------------------------------------------
# Transactional Skinchanger State & Planner
# ---------------------------------------------------------------------------
class SkinchangerWorkspace:
    def __init__(self, units_dir: Path, game_dir: Path | None = None) -> None:
        self.units_dir = units_dir.expanduser().resolve()
        self.game_dir = locate_native_game_dir(game_dir)
        self.vpk_path = self.game_dir / "dota" / "pak01_dir.vpk"
        if not self.vpk_path.is_file():
            raise SkinchangerValidationError(f"Dota 2 pak01_dir.vpk not found at {self.vpk_path}")

        self.pak = open_vpk(self.vpk_path)
        self.inspector = Source2ModelInspector(self.vpk_path, self.pak)
        self.vpk_econ = _LazyVpkEconLookup(self.pak)

        # Load mutable in-memory copies of canonical `data/units/` tables
        self.commanders = _load_jsonl(self.units_dir / "commanders.jsonl")
        self.troops = _load_jsonl(self.units_dir / "troops.jsonl")
        self.bosses = _load_jsonl(self.units_dir / "units_bosses.jsonl")
        self.creeps = _load_jsonl(self.units_dir / "units_creeps.jsonl")
        self.wspecs = _load_jsonl(self.units_dir / "wargame_unit_specs.jsonl")
        self.meshgroups = _load_jsonl(self.units_dir / "model_meshgroups.jsonl")
        self.econ_itemdefs = _load_jsonl(self.units_dir / "econ_itemdefs.jsonl")
        self.econ_vfx = _load_jsonl(self.units_dir / "econ_vfx.jsonl")
        self.hero_kits_raw = _load_jsonl(self.units_dir / "hero_native_kits.jsonl")
        self.wam_doc: dict[str, Any] = json.loads(
            (self.units_dir / "wearable_activity_modifiers.json").read_text(encoding="utf-8")
        )
        self.short_names: dict[str, Any] = json.loads(
            (self.units_dir / "unit_short_names_zh.json").read_text(encoding="utf-8")
        )

        # Build fast indices
        self.cmd_by_uid: dict[str, dict[str, Any]] = {}
        self.cmd_by_hero: dict[str, dict[str, Any]] = {}
        self.alias_to_uid: dict[str, str] = {}
        for cm in self.commanders:
            uid = str(cm["uid"]).upper()
            h_npc = str(cm["hero_npc"])
            short = h_npc.replace("npc_dota_hero_", "", 1).lower()
            cid = str(cm["commander_id"]).lower()
            self.cmd_by_uid[uid] = cm
            self.cmd_by_hero[h_npc] = cm
            self.alias_to_uid[uid.lower()] = uid
            self.alias_to_uid[cid] = uid
            self.alias_to_uid[f"cmd_{short}"] = uid

        self.troop_cap_by_uid: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
        self.ah_by_hero: dict[str, list[str]] = {}
        self.eh_by_hero: dict[str, list[str]] = {}
        for tr in self.troops:
            caps = tr.get("hero_captains") or ([tr["hero_captain"]] if tr.get("hero_captain") else [])
            for idx_c, cap in enumerate(caps):
                uid = str(cap["uid"]).upper()
                self.troop_cap_by_uid[uid] = (tr, cap)
                self.alias_to_uid[uid.lower()] = uid
                if idx_c == 0:
                    h_npc = str(cap["source_hero_npc"])
                    if tr.get("is_recruit"):
                        self.ah_by_hero.setdefault(h_npc, []).append(uid)
                    else:
                        self.eh_by_hero.setdefault(h_npc, []).append(uid)

        self.boss_by_uid: dict[str, dict[str, Any]] = {}
        for bs in self.bosses:
            uid = str(bs["uid"]).upper()
            self.boss_by_uid[uid] = bs
            self.alias_to_uid[uid.lower()] = uid

        self.creep_by_uid: dict[str, dict[str, Any]] = {}
        for cr in self.creeps:
            uid = str(cr["uid"]).upper()
            self.creep_by_uid[uid] = cr
            self.alias_to_uid[uid.lower()] = uid

        self.wspec_by_uid: dict[str, dict[str, Any]] = {str(r["uid"]).upper(): r for r in self.wspecs}
        self.s5_wspec_by_hero: dict[str, dict[str, Any]] = {
            str(r["hero_npc"]): r for r in self.wspecs if r.get("source_bucket") == "UNIT_S5_127" and r.get("hero_npc")
        }
        self.s4b_wz_by_hero: dict[str, list[float]] = {}
        for r in self.wspecs:
            if r.get("wargame_tier") == "S4-B" and r.get("source_hero_npc"):
                self.s4b_wz_by_hero.setdefault(str(r["source_hero_npc"]), []).append(float(r["world_z"]))

        self.hero_kits_by_npc: dict[str, dict[str, Any]] = {
            str(r["hero_npc"]): r for r in self.hero_kits_raw if r.get("record_type") == "hero_kit"
        }

        # Canonical card_stats lookup by `(tavern_tier, is_ranged)` built from live `troops.jsonl`
        self.card_stats_by_tier_ranged: dict[tuple[int, bool], dict[str, int]] = {}
        for tr in self.troops:
            if tr.get("is_recruit") and isinstance(tr.get("card_stats"), dict):
                cap0 = (tr.get("hero_captains") or [tr.get("hero_captain")])[0]
                ws0 = self.wspec_by_uid.get(str(cap0["uid"]).upper(), {})
                is_rng = "RANGED" in str(ws0.get("attack_cap", ""))
                key = (int(tr.get("tavern_tier", 1)), is_rng)
                self.card_stats_by_tier_ranged.setdefault(key, dict(tr["card_stats"]))

        self.dirty_files: set[str] = set()

    def resolve_target_uid(self, raw_token: str) -> str:
        tok = raw_token.strip()
        low = tok.lower()
        if low in self.alias_to_uid:
            return self.alias_to_uid[low]
        raise SkinchangerValidationError(
            f"Unknown target UID {raw_token!r} (expected CM001..CM127 / CMD_<hero> / cmd_default_<hero>, "
            "AH001..AH110, EH001..EH053, EB001..EB011, AC001..AC180, EC001..EC078, or '-' / 'SKIP')."
        )

    def _category_of_uid(self, uid: str) -> str:
        for pfx in ("CM", "AH", "EH", "EB", "AC", "EC"):
            if uid.startswith(pfx):
                return pfx
        raise SkinchangerValidationError(f"UID {uid!r} is not a mutable unit category (CM/AH/EH/EB/AC/EC).")

    def _describe_existing_target(self, uid: str) -> str:
        cat = self._category_of_uid(uid)
        if cat == "CM":
            cm = self.cmd_by_uid[uid]
            return f"{cm['hero_npc']} ({cm.get('commander_skinset_zh', '')})"
        if cat in ("AH", "EH"):
            _tr, cap = self.troop_cap_by_uid[uid]
            return f"{cap['source_hero_npc']} ({cap.get('skin_name_zh', '')})"
        if cat == "EB":
            bs = self.boss_by_uid[uid]
            if bs.get("unit_kind") == "CREATURE_BOSS":
                return f"CREATURE_BOSS {bs.get('model')} ({bs.get('unit_title_zh', '')})"
            return f"{bs.get('source_hero_npc')} ({bs.get('unit_title_zh', '')})"
        cr = self.creep_by_uid[uid]
        if cr.get("unit_kind") == "HERO_CREEP_UNIT":
            return f"HERO_CREEP_UNIT {cr.get('hero_npc')} ({self.short_names.get(cat, {}).get(uid, '')})"
        return f"CREEP_SKIN_UNIT {cr.get('model')} ({self.short_names.get(cat, {}).get(uid, '')})"

    def plan_auto_mode(self, loadouts: list[NormalizedLoadout]) -> list[PlannedMutation]:
        grouped: dict[str, list[NormalizedLoadout]] = {}
        for ld in loadouts:
            grouped.setdefault(ld.hero_npc, []).append(ld)

        planned: list[PlannedMutation] = []
        for hero_npc, h_list in grouped.items():
            if hero_npc not in self.cmd_by_hero:
                raise SkinchangerValidationError(
                    f"Hero {hero_npc!r} (row #{h_list[0].index}) does not exist in commanders.jsonl."
                )
            if len(h_list) >= 4:
                raise SkinchangerValidationError(
                    f"--mode auto received {len(h_list)} loadouts for {hero_npc} "
                    f"(rows {[x.index for x in h_list]}); maximum is 3 (1st->CM*, 2nd->AH*/EH*[0], 3rd->EH*)."
                )

            cm_uid = str(self.cmd_by_hero[hero_npc]["uid"]).upper()
            ah_uids = sorted(self.ah_by_hero.get(hero_npc, []))
            eh_uids = sorted(self.eh_by_hero.get(hero_npc, []))
            used_eh: set[str] = set()

            for rank_idx, ld in enumerate(h_list, start=1):
                if rank_idx == 1:
                    tgt_uid = cm_uid
                elif rank_idx == 2:
                    if ah_uids:
                        tgt_uid = ah_uids[0]
                    elif eh_uids:
                        tgt_uid = eh_uids[0]
                        used_eh.add(tgt_uid)
                    else:
                        raise SkinchangerValidationError(
                            f"--mode auto cannot assign 2nd loadout for {hero_npc} (row #{ld.index}): "
                            f"{hero_npc} has 0 AH* Ally Captains and 0 EH* Enemy Captains in troops.jsonl."
                        )
                else:
                    rem_eh = [u for u in eh_uids if u not in used_eh]
                    if not rem_eh:
                        raise SkinchangerValidationError(
                            f"--mode auto cannot assign 3rd loadout for {hero_npc} (row #{ld.index}): "
                            f"no unassigned EH* Enemy Captain remains for {hero_npc} "
                            f"(AH={ah_uids}, EH={eh_uids})."
                        )
                    tgt_uid = rem_eh[0]
                    used_eh.add(tgt_uid)

                planned.append(
                    PlannedMutation(
                        loadout=ld,
                        target_uid=tgt_uid,
                        category=self._category_of_uid(tgt_uid),
                        prev_summary=self._describe_existing_target(tgt_uid),
                        new_summary=f"{ld.hero_npc} ({ld.hero_zh} · {ld.skin_name_zh})",
                    )
                )

        self.validate_planned_mutations(planned)
        return planned

    def validate_and_build_pair_plan(
        self, loadouts: list[NormalizedLoadout], raw_tokens: list[str]
    ) -> list[PlannedMutation]:
        tokens: list[str] = []
        for rt in raw_tokens:
            for sub in re.split(r"[\s,]+", rt.strip()):
                if sub:
                    tokens.append(sub)

        if len(tokens) != len(loadouts):
            raise SkinchangerValidationError(
                f"UID count mismatch: logged {len(loadouts)} loadout(s), but received {len(tokens)} target token(s) {tokens!r}."
            )

        planned: list[PlannedMutation] = []
        seen_uids: set[str] = set()
        for ld, tok in zip(loadouts, tokens):
            if tok.upper() in ("-", "SKIP"):
                continue
            uid = self.resolve_target_uid(tok)
            if uid in seen_uids:
                raise SkinchangerValidationError(f"Duplicate target UID {uid} in --mode pair assignment.")
            seen_uids.add(uid)
            planned.append(
                PlannedMutation(
                    loadout=ld,
                    target_uid=uid,
                    category=self._category_of_uid(uid),
                    prev_summary=self._describe_existing_target(uid),
                    new_summary=f"{ld.hero_npc} ({ld.hero_zh} · {ld.skin_name_zh})",
                )
            )

        self.validate_planned_mutations(planned)
        return planned

    def validate_planned_mutations(self, planned: list[PlannedMutation]) -> None:
        """Validate ALL roster guards and VPK model existence BEFORE mutating a single byte."""
        converted_creep_uids: set[str] = set()

        for pm in planned:
            ld = pm.loadout
            uid = pm.target_uid
            cat = pm.category

            if ld.hero_npc not in self.cmd_by_hero:
                raise SkinchangerValidationError(f"[{uid}] Unknown Dota 2 hero_npc={ld.hero_npc!r} on loadout #{ld.index}.")

            # Verify rig + wearables exist in pak01_dir.vpk
            is_tiny = ld.hero_npc == "npc_dota_hero_tiny" or "/tiny/" in ld.rig_model.lower() or "/tiny_0" in ld.rig_model.lower()
            eff_rig, eff_w = split_tiny_body_and_weapon(ld.rig_model, ld.wearable_models) if is_tiny else (ld.rig_model, ld.wearable_models)
            for mdl_chk in [eff_rig, *eff_w]:
                if not self.inspector.model_exists(mdl_chk):
                    raise SkinchangerValidationError(f"[{uid}] Missing VPK model {mdl_chk!r} on loadout #{ld.index}.")

            if cat == "CM":
                cm = self.cmd_by_uid[uid]
                if ld.hero_npc != cm["hero_npc"]:
                    raise SkinchangerValidationError(
                        f"[{uid}] Commander hero mismatch: {uid} ({cm['commander_id']}) belongs to {cm['hero_npc']}, "
                        f"cannot assign {ld.hero_npc} (127-hero Commander roster must stay 1:1)."
                    )
            elif cat == "EC":
                cr = self.creep_by_uid[uid]
                g_role = str(cr.get("gauntlet_role") or "").strip()
                if g_role:
                    raise SkinchangerValidationError(
                        f"[{uid}] Cannot convert Enemy Creep {uid} ({cr.get('creep_skin_id')}): "
                        f"reserved for neutral gauntlet_role={g_role!r} (SWARM/BRUISER/SHAMAN/ANCIENT)."
                    )
                converted_creep_uids.add(uid)
            elif cat == "AC":
                converted_creep_uids.add(uid)

        # Enforce `UNIT_BENCH200_POOLS` minimums (`16` ground + `8` air pure creeps per side) across batch
        if converted_creep_uids:
            ally_ground = ally_air = enm_ground = enm_air = 0
            for cr in self.creeps:
                c_uid = str(cr["uid"]).upper()
                if c_uid in converted_creep_uids:
                    continue
                if cr.get("unit_kind") == "HERO_CREEP_UNIT":
                    continue
                if cr.get("day_night_swap") or cr.get("creep_skin_id") == "creep_ex_ns_night":
                    continue
                if cr.get("bonemerge_models"):
                    continue
                ws = self.wspec_by_uid.get(c_uid, {})
                is_air = ws.get("loco") == "AIR"
                is_rec = cr.get("side_pool") == "RECRUITABLE_ONLY"
                if is_rec:
                    if is_air:
                        ally_air += 1
                    else:
                        ally_ground += 1
                else:
                    if is_air:
                        enm_air += 1
                    else:
                        enm_ground += 1

            if ally_ground < 16 or ally_air < 8 or enm_ground < 16 or enm_air < 8:
                raise SkinchangerValidationError(
                    "Converting requested creep(s) to HERO_CREEP_UNIT would violate UNIT_BENCH200_POOLS pure-creep minimums "
                    f"(need >=16 ground & >=8 air per side; after batch: ally_ground={ally_ground}, ally_air={ally_air}, "
                    f"enemy_ground={enm_ground}, enemy_air={enm_air})."
                )

    def _resolve_hero_attack_profile(
        self, hero_npc: str, wearables: list[str], item_styles: list[list[int]]
    ) -> tuple[str, int, str, int]:
        """Return `(attack_cap, base_hero_attack_range, projectile_vpcf, projectile_speed)`."""
        s5 = self.s5_wspec_by_hero.get(hero_npc, {})
        hkv = self.vpk_econ.heroes_kv().get(hero_npc, {})
        hkit = self.hero_kits_by_npc.get(hero_npc, {})

        atk_cap = str(hkv.get("AttackCapabilities") or s5.get("attack_cap") or "DOTA_UNIT_CAP_MELEE_ATTACK")
        if hero_npc == "npc_dota_hero_troll_warlord" and any("melee" in w.lower() for w in wearables):
            atk_cap = "DOTA_UNIT_CAP_MELEE_ATTACK"

        try:
            base_rng = int(s5.get("attack_range") or hkv.get("AttackRange") or (550 if "RANGED" in atk_cap else 150))
        except (TypeError, ValueError):
            base_rng = 550 if "RANGED" in atk_cap else 150

        if "RANGED" not in atk_cap:
            return "DOTA_UNIT_CAP_MELEE_ATTACK", base_rng, "", 1100

        base_proj = str(
            hkit.get("proj")
            or hkv.get("ProjectileModel")
            or s5.get("projectile_model")
            or "particles/base_attacks/generic_projectile.vpcf"
        ).strip()
        try:
            proj_spd = int(hkit.get("pspd") or hkv.get("ProjectileSpeed") or s5.get("projectile_speed") or 1100)
            if proj_spd <= 0:
                proj_spd = 1100
        except (TypeError, ValueError):
            proj_spd = 1100

        if hero_npc == "npc_dota_hero_templar_assassin":
            has_focal = any("psi_blades_immortal.vmdl" in w.lower() for w in wearables)
            base_proj = (
                "particles/econ/items/templar_assassin/templar_assassin_focal/ta_focal_base_attack.vpcf"
                if has_focal
                else "particles/units/heroes/hero_templar_assassin/templar_assassin_base_attack.vpcf"
            )
        elif hero_npc == "npc_dota_hero_wisp":
            has_cal = any("io_calavera" in w.lower() for w in wearables)
            base_proj = (
                "particles/econ/items/wisp/calavera/io_calavera_attack.vpcf"
                if has_cal
                else "particles/units/heroes/hero_wisp/wisp_base_attack.vpcf"
            )
            proj_spd = 1200

        # Apply item-level base_attack particle replacement (`items_game.txt` `"type": "particle"`) if present in VPK
        items_by_def, _ = self.vpk_econ.items_and_prefabs()
        eff_proj = base_proj
        for def_id, style_idx in item_styles:
            iv = items_by_def.get(str(def_id))
            vis = iv.get("visuals") if isinstance(iv, dict) else None
            if not isinstance(vis, dict):
                continue
            for vk, vv in vis.items():
                if not _base_key(vk).startswith("asset_modifier") or not isinstance(vv, dict):
                    continue
                if vv.get("type") != "particle":
                    continue
                st_f = str(vv.get("style", "") if "style" in vv else "").strip()
                if st_f not in ("", str(style_idx)):
                    continue
                asset_p = str(vv.get("asset", "") or "").strip()
                mod_p = str(vv.get("modifier", "") or "").strip()
                if asset_p == base_proj and mod_p.endswith(".vpcf") and (mod_p + "_c") in self.pak:
                    eff_proj = mod_p

        if (eff_proj + "_c") not in self.pak:
            eff_proj = "particles/base_attacks/generic_projectile.vpcf"

        return "DOTA_UNIT_CAP_RANGED_ATTACK", base_rng, eff_proj, proj_spd

    def _update_summons_if_matched(
        self, bound_summons: list[dict[str, Any]], loadout: NormalizedLoadout, *, same_hero: bool, owner_uid: str
    ) -> list[str]:
        """Preserve `bound_summons` (`SM01..SM20`); update summon `.vmdl` on same-hero swaps when logged."""
        touched_summon_models: list[str] = []
        if not bound_summons:
            return touched_summon_models
        if not same_hero:
            sm_uids = [str(bs.get("summon_uid", "")) for bs in bound_summons]
            print(f"[skinchanger] Guarded bound_summons {sm_uids} on {owner_uid} across cross-hero swap.", flush=True)
            return touched_summon_models

        for bs in bound_summons:
            kind_id = str(bs.get("kind_id", ""))
            custom_mdl = find_custom_summon_model(loadout, kind_id, self.pak)
            if custom_mdl and custom_mdl != bs.get("model"):
                sm_uid = str(bs.get("summon_uid", "")).upper()
                bs["model"] = custom_mdl
                touched_summon_models.append(custom_mdl)
                # Keep shared SM* (e.g. SM05 Spirit Bear across LD Commander + AH019) & wargame_unit_specs synced
                if sm_uid:
                    for cm in self.commanders:
                        for c_bs in cm.get("bound_summons") or []:
                            if str(c_bs.get("summon_uid", "")).upper() == sm_uid:
                                c_bs["model"] = custom_mdl
                                self.dirty_files.add("commanders.jsonl")
                    for tr in self.troops:
                        for c_cap in tr.get("hero_captains") or []:
                            for t_bs in c_cap.get("bound_summons") or []:
                                if str(t_bs.get("summon_uid", "")).upper() == sm_uid:
                                    t_bs["model"] = custom_mdl
                                    self.dirty_files.add("troops.jsonl")
                    if sm_uid in self.wspec_by_uid:
                        self._sync_summon_wspec(self.wspec_by_uid[sm_uid], custom_mdl)
        return touched_summon_models

    def _sync_summon_wspec(self, ws: dict[str, Any], summon_mdl: str) -> None:
        meta = self.inspector.inspect(summon_mdl)
        target_wz = max(45.0, float(ws.get("world_z") or 98.0))
        crown = max(35.0, meta.vmdl_z_max)
        new_sc = round(max(0.25, min(3.5, target_wz / crown)), 3)
        wxy = round(max(32.0, meta.unscaled_xy * new_sc), 1)
        ws["model"] = _render_model(summon_mdl)
        ws["vmdl_z_min"] = meta.vmdl_z_min
        ws["vmdl_z_max"] = meta.vmdl_z_max
        ws["unscaled_crown_z"] = crown
        ws["new_scale"] = new_sc
        ws["world_z"] = round(new_sc * crown, 1)
        ws["world_xy"] = wxy
        ws["body_vis_r"] = round(0.5 * wxy, 1)
        self.dirty_files.add("wargame_unit_specs.jsonl")

    def _sync_unit_wspec(
        self,
        uid: str,
        category: str,
        loadout: NormalizedLoadout,
        *,
        prev_hero_npc: str,
        converted_eb001: bool = False,
    ) -> list[str]:
        """Update `wargame_unit_specs.jsonl` row for `uid` and return all `.vmdl` paths to sync into VPK tables."""
        ws = self.wspec_by_uid[uid]
        expected_npc = f"npc_ot_u_{uid.lower()}"
        ws["npc_name"] = expected_npc

        is_tiny = (
            loadout.hero_npc == "npc_dota_hero_tiny"
            or "/tiny/" in loadout.rig_model.lower()
            or "/tiny_0" in loadout.rig_model.lower()
        )
        eff_rig, eff_w = (
            split_tiny_body_and_weapon(loadout.rig_model, loadout.wearable_models)
            if is_tiny
            else (loadout.rig_model, list(loadout.wearable_models))
        )

        rig_meta = self.inspector.inspect(eff_rig)
        s5_ref = self.s5_wspec_by_hero.get(loadout.hero_npc)
        if s5_ref and str(s5_ref.get("model")) == _render_model(eff_rig):
            base_rig_crown = min(rig_meta.vmdl_z_max, float(s5_ref.get("unscaled_crown_z") or rig_meta.vmdl_z_max))
        else:
            base_rig_crown = rig_meta.vmdl_z_max

        crown_candidates = [max(60.0, base_rig_crown)]
        xy_candidates = [rig_meta.unscaled_xy]
        for wm in eff_w:
            w_meta = self.inspector.inspect(wm)
            wl = wm.lower()
            if w_meta.unscaled_xy <= 340.0:
                xy_candidates.append(w_meta.unscaled_xy)
            if not any(tok in wl for tok in _WEAPON_CROWN_EXCL_SUBSTRS) and w_meta.vmdl_z_max <= 340.0:
                crown_candidates.append(w_meta.vmdl_z_max)

        unscaled_crown_z = round(max(crown_candidates), 2)
        unscaled_xy = max(xy_candidates)

        if category == "EB":
            target_world_z = 451.5
        elif category in ("AC", "EC"):
            target_world_z = 118.0
        elif category == "CM":
            cur_wz = float(ws.get("world_z") or 180.0)
            target_world_z = cur_wz if 110.0 <= cur_wz <= 290.0 else 180.0
        else:
            # S4-B (`AH*` / `EH*`)
            if loadout.hero_npc == prev_hero_npc and 105.0 <= float(ws.get("world_z") or 0.0) <= 260.0:
                target_world_z = float(ws["world_z"])
            elif s4b_list := self.s4b_wz_by_hero.get(loadout.hero_npc):
                s_sorted = sorted(s4b_list)
                target_world_z = round(s_sorted[len(s_sorted) // 2], 1)
            elif s5_ref:
                target_world_z = round(max(132.0, min(220.0, float(s5_ref["world_z"]) * 0.895)), 1)
            else:
                target_world_z = 160.0

        new_scale = round(max(0.25, min(4.0, target_world_z / max(60.0, unscaled_crown_z))), 3)
        world_z = round(new_scale * unscaled_crown_z, 1)
        world_xy = round(max(48.0, unscaled_xy * new_scale), 1)
        body_vis_r = round(0.5 * world_xy, 1)

        if category in ("AC", "EC") and ws.get("wargame_tier") != "S4-A":
            ws["wargame_tier"] = "S4-A"
            ws["tier_int"] = 1
            ws["bounds_hull_name"] = "DOTA_HULL_SIZE_HUGE"
            ws["collision_padding"] = 0.0
            ws["set_hull_radius_arg"] = 19.0
            ws["effective_padded_hull_radius"] = 19.0
            ws["ring_radius"] = 34
            ws["loco"] = "COMPACT"
            ws["fly_z"] = 0
            ws["sep_radius"] = 0
            ws["air_intrinsic"] = ""
            ws["should_do_fly_height_visual"] = 0
            ws["pathfinding_search_depth_scale"] = 0.35
            ws["move_speed"] = 310
            ws["turn_rate"] = 0.58

        if converted_eb001:
            hero_short = loadout.hero_npc.replace("npc_dota_hero_", "", 1)
            ws["unit_id"] = f"boss_eb001_{hero_short}"
            ws["source_hero_npc"] = loadout.hero_npc
            ws["ring_radius"] = 128
            ws["set_hull_radius_arg"] = 54.0
            ws["effective_padded_hull_radius"] = 54.0

        if category == "CM":
            ws["hero_npc"] = loadout.hero_npc
        elif category in ("AH", "EH", "EB"):
            ws["source_hero_npc"] = loadout.hero_npc

        set_hull = float(ws["set_hull_radius_arg"])
        loco = str(ws["loco"])
        proj_collision_size = max(14, int(round(set_hull + (24 if loco == "AIR" else 4))))

        if category == "EB":
            hbar = int(round(target_world_z * 1.18))
        elif category in ("AC", "EC"):
            hbar = max(140, int(round(world_z + 40.0)))
        else:
            hbar = max(150, int(round(unscaled_crown_z * 1.16)))

        atk_cap, hero_arng, proj_vpcf, proj_spd = self._resolve_hero_attack_profile(
            loadout.hero_npc, eff_w, loadout.item_styles
        )
        is_ranged = "RANGED" in atk_cap
        if category == "CM":
            atk_rng = hero_arng
        elif category == "EB":
            atk_rng = max(580, hero_arng) if is_ranged else 240
        elif category in ("AH", "EH"):
            atk_rng = max(350, hero_arng) if is_ranged else (175 if hero_arng >= 200 else 155)
        else:
            atk_rng = max(450, min(600, hero_arng)) if is_ranged else 155

        ws["model"] = _render_model(eff_rig)
        ws["vmdl_z_min"] = rig_meta.vmdl_z_min
        ws["vmdl_z_max"] = rig_meta.vmdl_z_max
        ws["unscaled_crown_z"] = unscaled_crown_z
        ws["new_scale"] = new_scale
        ws["world_z"] = world_z
        ws["world_xy"] = world_xy
        ws["body_vis_r"] = body_vis_r
        ws["proj_collision_size"] = proj_collision_size
        ws["health_bar_offset"] = hbar
        ws["attack_cap"] = atk_cap
        ws["attack_range"] = int(atk_rng)
        ws["projectile_model"] = proj_vpcf if is_ranged else ""
        ws["projectile_speed"] = int(proj_spd if is_ranged else 1100)
        self.dirty_files.add("wargame_unit_specs.jsonl")

        models_to_sync = [eff_rig, *eff_w]
        if loadout.hero_npc == "npc_dota_hero_night_stalker":
            if self.inspector.model_exists(NS_NIGHT_MODEL):
                models_to_sync.append(NS_NIGHT_MODEL)
            for nwm in resolve_ns_night_wearables(eff_w):
                if self.inspector.model_exists(nwm):
                    models_to_sync.append(nwm)
        return models_to_sync

    def _sync_vpk_metadata_tables(
        self, uid: str, loadout: NormalizedLoadout, models_to_sync: list[str]
    ) -> None:
        """Sync missing rows into `model_meshgroups.jsonl`, `econ_itemdefs.jsonl`, `econ_vfx.jsonl`, and `wearable_activity_modifiers.json`."""
        mg_by_model = {str(r["model"]): r for r in self.meshgroups}
        embedded_by_model = {
            str(r["model"]): r for r in self.econ_vfx if r.get("record_type") == "vmdl_embedded_vpcfs"
        }

        for raw_mdl in models_to_sync:
            mdl = raw_mdl.strip().lstrip("/")
            if not mdl or not self.inspector.model_exists(mdl):
                continue
            meta = self.inspector.inspect(mdl)
            if mdl not in mg_by_model and (len(meta.m_meshGroups) > 1 or len(meta.material_groups) > 1):
                new_mg_row = {
                    "model": mdl,
                    "m_meshGroups": meta.m_meshGroups,
                    "m_nDefaultMeshGroupMask": meta.m_nDefaultMeshGroupMask,
                    "m_refLODGroupMasks": meta.m_refLODGroupMasks,
                    "m_refMeshGroupMasks": meta.m_refMeshGroupMasks,
                    "material_groups": meta.material_groups,
                }
                self.meshgroups.append(new_mg_row)
                mg_by_model[mdl] = new_mg_row
                self.dirty_files.add("model_meshgroups.jsonl")

            if meta.embedded_vpcfs and mdl not in embedded_by_model:
                new_ev_row = {
                    "record_type": "vmdl_embedded_vpcfs",
                    "model": mdl,
                    "vpcfs": meta.embedded_vpcfs,
                }
                self.econ_vfx.append(new_ev_row)
                embedded_by_model[mdl] = new_ev_row
                self.dirty_files.add("econ_vfx.jsonl")

        # Sync missing `econ_itemdefs.jsonl` (`mp_to_items` + `wearable_bg_vis`), `econ_vfx.jsonl` (`item_vfx`),
        # and `wearable_activity_modifiers.json` (`wearable_act_mods` + `special_attach_itemdefs[uid]`)
        mp_rows_by_model = {
            str(r["model"]): r for r in self.econ_itemdefs if r.get("record_type") == "mp_to_items"
        }
        bg_vis_by_model = {
            str(r["model"]): r for r in self.econ_itemdefs if r.get("record_type") == "wearable_bg_vis"
        }
        item_vfx_by_def = {
            str(r["def_id"]): r for r in self.econ_vfx if r.get("record_type") == "item_vfx"
        }
        wearable_act_mods = self.wam_doc.setdefault("wearable_act_mods", {})
        special_attach = self.wam_doc.setdefault("special_attach_itemdefs", {})

        items_by_def, prefabs = self.vpk_econ.items_and_prefabs()
        for def_id_i, _style_i in loadout.item_styles:
            ds = str(def_id_i)
            iv = items_by_def.get(ds)
            if not isinstance(iv, dict):
                continue
            prefab = str(iv.get("prefab", "") or "").strip()
            p_dict = prefabs.get(prefab, {}) if isinstance(prefabs.get(prefab), dict) else {}
            slot = str(iv.get("item_slot") if "item_slot" in iv else p_dict.get("item_slot", "") or "").strip().lower()
            rarity = str(iv.get("item_rarity") if "item_rarity" in iv else p_dict.get("item_rarity", "") or "").strip().lower()
            used_heroes = [
                _base_key(hk) for hk, hv in (iv.get("used_by_heroes") or {}).items()
                if str(hv) == "1"
            ] if isinstance(iv.get("used_by_heroes"), dict) else ([loadout.hero_npc] if loadout.hero_npc else [])

            vis = iv.get("visuals") if isinstance(iv.get("visuals"), dict) else {}
            cand_mps: list[str] = []
            for mpk in ("model_player", "model_player3"):
                mpv = str(iv.get(mpk, "") or "").strip()
                if mpv and mpv not in cand_mps:
                    cand_mps.append(mpv)
            styles_blk = vis.get("styles") if isinstance(vis.get("styles"), dict) else (iv.get("styles") if isinstance(iv.get("styles"), dict) else {})
            if isinstance(styles_blk, dict):
                for sv in styles_blk.values():
                    if isinstance(sv, dict):
                        smp = str(sv.get("model_player", "") or "").strip()
                        if smp and smp not in cand_mps:
                            cand_mps.append(smp)

            arc_to_style: dict[str, int] = {}
            act_mods_for_item: list[str] = []
            bg_rules_for_item: list[dict[str, Any]] = []
            p_create: list[list[str]] = []
            p_repl: list[list[str]] = []
            attached_ps: list[str] = []
            entity_models: list[str] = []

            for vk, vv in vis.items():
                bk = _base_key(vk)
                if bk.startswith("attached_particlesystem") and isinstance(vv, dict):
                    sys_p = str(vv.get("system", "") or "").strip()
                    if sys_p and sys_p not in attached_ps:
                        attached_ps.append(sys_p)
                if not bk.startswith("asset_modifier") or not isinstance(vv, dict):
                    continue
                am_t = str(vv.get("type", "") or "").strip()
                am_st = str(vv.get("style", "*") if "style" in vv else "*").strip() or "*"
                if am_t == "arcana_level" and str(vv.get("level", "")).isdigit() and am_st.isdigit():
                    arc_to_style[str(vv["level"])] = int(am_st)
                elif am_t == "activity":
                    act_m = str(vv.get("modifier", "") or "").strip()
                    if act_m and act_m not in act_mods_for_item:
                        act_mods_for_item.append(act_m)
                elif am_t == "bodygroup_visibility":
                    b_asset = str(vv.get("asset", "") or "").strip()
                    b_mod = str(vv.get("modifier", "") or "").strip()
                    b_val = vv.get("value", 1)
                    if b_asset and b_mod and str(b_val).lstrip("-").isdigit():
                        bg_rules_for_item.append({"asset": b_asset, "bg": b_mod, "val": int(b_val)})
                elif am_t == "particle_create":
                    mod_p = str(vv.get("modifier", "") or "").strip()
                    if mod_p:
                        p_create.append([mod_p, am_st])
                elif am_t == "particle":
                    as_p = str(vv.get("asset", "") or "").strip()
                    md_p = str(vv.get("modifier", "") or "").strip()
                    if as_p and md_p:
                        p_repl.append([as_p, md_p, am_st])
                elif am_t == "entity_model":
                    md_e = str(vv.get("modifier", "") or "").strip()
                    if md_e and md_e not in entity_models:
                        entity_models.append(md_e)

            for mp_path in cand_mps:
                row_mp = mp_rows_by_model.get(mp_path)
                if row_mp is None:
                    row_mp = {
                        "record_type": "mp_to_items",
                        "model": mp_path,
                        "items": [
                            {
                                "def_id": int(def_id_i),
                                "prefab": prefab,
                                "slot": slot,
                                "heroes": used_heroes,
                                "arc_to_style": arc_to_style,
                            }
                        ],
                    }
                    self.econ_itemdefs.append(row_mp)
                    mp_rows_by_model[mp_path] = row_mp
                    self.dirty_files.add("econ_itemdefs.jsonl")
                elif not any(int(it.get("def_id", -1)) == int(def_id_i) for it in row_mp.get("items", [])):
                    row_mp.setdefault("items", []).append({
                        "def_id": int(def_id_i),
                        "prefab": prefab,
                        "slot": slot,
                        "heroes": used_heroes,
                        "arc_to_style": arc_to_style,
                    })
                    self.dirty_files.add("econ_itemdefs.jsonl")

                if bg_rules_for_item and mp_path not in bg_vis_by_model:
                    new_bg_row = {"record_type": "wearable_bg_vis", "model": mp_path, "rules": bg_rules_for_item}
                    self.econ_itemdefs.append(new_bg_row)
                    bg_vis_by_model[mp_path] = new_bg_row
                    self.dirty_files.add("econ_itemdefs.jsonl")

                if act_mods_for_item and mp_path.lower() not in wearable_act_mods and mp_path not in wearable_act_mods:
                    wearable_act_mods[mp_path] = list(act_mods_for_item)
                    self.dirty_files.add("wearable_activity_modifiers.json")

            if ds not in item_vfx_by_def and (p_create or p_repl or attached_ps):
                new_iv_row = {
                    "record_type": "item_vfx",
                    "def_id": ds,
                    "prefab": prefab,
                    "slot": slot,
                    "rarity": rarity,
                    "mp": cand_mps[0] if cand_mps else "",
                    "heroes": used_heroes,
                    "entity_models": entity_models,
                    "p_create": p_create,
                    "p_repl": p_repl,
                    "attached_ps": attached_ps,
                }
                self.econ_vfx.append(new_iv_row)
                item_vfx_by_def[ds] = new_iv_row
                self.dirty_files.add("econ_vfx.jsonl")

        # Always overwrite `special_attach_itemdefs[uid] = item_styles` so old Arcana/Immortal itemdef VFX never leak
        if loadout.item_styles:
            special_attach[uid] = [list(pair) for pair in loadout.item_styles]
        else:
            special_attach.pop(uid, None)
        self.dirty_files.add("wearable_activity_modifiers.json")

    def apply_mutations_in_memory(self, planned: list[PlannedMutation]) -> None:
        for pm in planned:
            ld = pm.loadout
            uid = pm.target_uid
            cat = pm.category

            if cat == "CM":
                cm = self.cmd_by_uid[uid]
                prev_hero = str(cm["hero_npc"])
                cm["rig_model"] = ld.rig_model
                cm["rig_material_group"] = ld.rig_material_group
                cm["rig_bodygroups"] = dict(ld.rig_bodygroups)
                cm["model_styles"] = copy.deepcopy(ld.model_styles)
                cm["commander_models"] = list(ld.wearable_models)
                cm["commander_item_defs"] = list(ld.item_defs)
                cm["commander_skinset_zh"] = clean_commander_skinset_zh(ld.skin_name_zh)
                cm["commander_skinset_en"] = ld.skin_name_en
                sum_mdls = self._update_summons_if_matched(
                    cm.get("bound_summons") or [], ld, same_hero=True, owner_uid=uid
                )
                self.dirty_files.add("commanders.jsonl")
                sync_mdls = self._sync_unit_wspec(uid, cat, ld, prev_hero_npc=prev_hero)
                self._sync_vpk_metadata_tables(uid, ld, sync_mdls + sum_mdls)

            elif cat in ("AH", "EH"):
                tr, cap = self.troop_cap_by_uid[uid]
                prev_hero = str(cap["source_hero_npc"])
                same_hero = ld.hero_npc == prev_hero
                prev_ws = self.wspec_by_uid[uid]
                was_ranged = "RANGED" in str(prev_ws.get("attack_cap", ""))

                cap["source_hero_npc"] = ld.hero_npc
                cap["source_hero_zh"] = ld.hero_zh
                cap["source_hero_en"] = ld.hero_en
                cap["skin_name_zh"] = ld.skin_name_zh
                cap["skin_name_en"] = ld.skin_name_en
                cap["rig_model"] = ld.rig_model
                cap["rig_material_group"] = ld.rig_material_group
                cap["rig_bodygroups"] = dict(ld.rig_bodygroups)
                cap["model_styles"] = copy.deepcopy(ld.model_styles)
                cap["bundle_def_id"] = ld.bundle_def_id
                cap["item_defs"] = list(ld.item_defs)
                cap["wearable_models"] = list(ld.wearable_models)

                sum_mdls = self._update_summons_if_matched(
                    cap.get("bound_summons") or [], ld, same_hero=same_hero, owner_uid=uid
                )
                sync_mdls = self._sync_unit_wspec(uid, cat, ld, prev_hero_npc=prev_hero)

                now_ranged = "RANGED" in str(self.wspec_by_uid[uid].get("attack_cap", ""))
                if now_ranged != was_ranged:
                    if cat == "AH" and isinstance(tr.get("card_stats"), dict):
                        tav_tier = int(tr.get("tavern_tier", 1))
                        ref_cs = self.card_stats_by_tier_ranged.get((tav_tier, now_ranged))
                        if ref_cs:
                            tr["card_stats"] = dict(ref_cs)
                        else:
                            cs = dict(tr["card_stats"])
                            if now_ranged:
                                cs["base_hp"] = max(480, int(round(cs.get("base_hp", 680) * 0.92)))
                                cs["base_atk"] = int(round(cs.get("base_atk", 54) * 1.10))
                                cs["base_armor"] = max(2, int(cs.get("base_armor", 5)) - 2)
                            else:
                                cs["base_hp"] = int(round(cs.get("base_hp", 650) * 1.08))
                                cs["base_atk"] = max(40, int(round(cs.get("base_atk", 60) * 0.92)))
                                cs["base_armor"] = int(cs.get("base_armor", 3)) + 2
                            tr["card_stats"] = cs
                    if isinstance(cap.get("stats"), dict) and "attack_range" in cap["stats"]:
                        cap["stats"]["attack_range"] = int(self.wspec_by_uid[uid]["attack_range"])

                if cat == "AH":
                    ah_rec = self.short_names.setdefault("AH", {}).setdefault(
                        uid, {"troop_zh": "精锐战团", "captain_zh": "精锐统领", "retinue_summary_zh": "精锐护卫"}
                    )
                    ah_rec["troop_zh"] = sanitize_short_cjk(
                        ld.skin_name_zh, ld.hero_zh, str(ah_rec.get("troop_zh", "")), same_hero=same_hero
                    )
                    ah_rec["captain_zh"] = sanitize_short_cjk(
                        ld.skin_name_zh,
                        ld.hero_zh,
                        str(ah_rec.get("captain_zh", "")),
                        same_hero=same_hero,
                        prefer_captain_suffix=True,
                    )
                else:
                    eh_map = self.short_names.setdefault("EH", {})
                    eh_map[uid] = sanitize_short_cjk(
                        ld.skin_name_zh,
                        ld.hero_zh,
                        str(eh_map.get(uid, "")),
                        same_hero=same_hero,
                        prefer_captain_suffix=True,
                    )
                self.dirty_files.add("troops.jsonl")
                self.dirty_files.add("unit_short_names_zh.json")
                self._sync_vpk_metadata_tables(uid, ld, sync_mdls + sum_mdls)

            elif cat == "EB":
                bs = self.boss_by_uid[uid]
                was_creature_boss = bs.get("unit_kind") == "CREATURE_BOSS"
                prev_hero = str(bs.get("source_hero_npc") or "")
                same_hero = (not was_creature_boss) and (ld.hero_npc == prev_hero)
                hero_short = ld.hero_npc.replace("npc_dota_hero_", "", 1)

                if was_creature_boss:
                    for obsolete_k in (
                        "boss_model_scale",
                        "boss_target_stature",
                        "creep_id",
                        "creep_skin_id",
                        "base_creep_id",
                        "model",
                        "material_group",
                        "bonemerge_models",
                        "spawn_mode",
                        "attack_activities",
                        "npc_units",
                        "include_as_recruitable_minion",
                        "source_name_en",
                        "source_name_zh",
                    ):
                        bs.pop(obsolete_k, None)
                    bs["unit_kind"] = "HERO_SKIN_UNIT"
                    bs["unit_id"] = f"boss_{uid.lower()}_{hero_short}"
                    bs.setdefault("bound_summons", [])
                    st = dict(bs.get("stats") or {})
                    st["level"] = 18
                    st["bat"] = 1.35
                    st["mana"] = 2400
                    st["mana_regen"] = max(60, int(st.get("mana_regen", 60)))
                    st["hp"] = max(6500, int(st.get("hp", 6500)))
                    st["hp_regen"] = max(12, int(st.get("hp_regen", 12)))
                    st["atk_min"] = max(185, int(st.get("atk_min", 185)))
                    st["atk_max"] = max(225, int(st.get("atk_max", 225)))
                    st["armor"] = max(12, int(st.get("armor", 12)))
                    st.setdefault("mr", 25)
                    bs["stats"] = st

                bs["source_hero_npc"] = ld.hero_npc
                bs["source_hero_zh"] = ld.hero_zh
                bs["source_hero_en"] = ld.hero_en
                bs["unit_title_zh"] = f"{ld.hero_zh}·{ld.skin_name_zh}"[:36]
                bs["skin_name_en"] = f"{ld.hero_en} — {ld.skin_name_en}"[:64]
                bs["rig_model"] = ld.rig_model
                bs["rig_material_group"] = ld.rig_material_group
                bs["rig_bodygroups"] = dict(ld.rig_bodygroups)
                bs["models"] = list(ld.wearable_models)
                bs["model_styles"] = copy.deepcopy(ld.model_styles)
                bs["item_defs"] = list(ld.item_defs)

                sum_mdls = self._update_summons_if_matched(
                    bs.get("bound_summons") or [], ld, same_hero=same_hero, owner_uid=uid
                )
                eb_map = self.short_names.setdefault("EB", {})
                eb_map[uid] = sanitize_short_cjk(
                    ld.skin_name_zh,
                    ld.hero_zh,
                    str(eb_map.get(uid, "")),
                    same_hero=same_hero,
                    prefer_captain_suffix=True,
                )
                self.dirty_files.add("units_bosses.jsonl")
                self.dirty_files.add("unit_short_names_zh.json")
                sync_mdls = self._sync_unit_wspec(
                    uid, cat, ld, prev_hero_npc=prev_hero, converted_eb001=was_creature_boss
                )
                self._sync_vpk_metadata_tables(uid, ld, sync_mdls + sum_mdls)

            elif cat in ("AC", "EC"):
                cr = self.creep_by_uid[uid]
                was_hero_creep = cr.get("unit_kind") == "HERO_CREEP_UNIT"
                prev_hero = str(cr.get("hero_npc") or "")
                same_hero = was_hero_creep and (ld.hero_npc == prev_hero)

                sync_mdls = self._sync_unit_wspec(uid, cat, ld, prev_hero_npc=prev_hero)
                is_ranged = "RANGED" in str(self.wspec_by_uid[uid].get("attack_cap", ""))

                cr["unit_kind"] = "HERO_CREEP_UNIT"
                cr["hero_npc"] = ld.hero_npc
                cr["rig_model"] = ld.rig_model
                cr["model"] = ld.rig_model
                cr["rig_material_group"] = ld.rig_material_group
                cr["material_group"] = ld.rig_material_group or "default"
                cr["rig_bodygroups"] = dict(ld.rig_bodygroups)
                cr["model_styles"] = copy.deepcopy(ld.model_styles)
                cr["wearable_models"] = list(ld.wearable_models)
                cr["bonemerge_models"] = []
                cr["item_defs"] = list(ld.item_defs)
                cr["ranged"] = is_ranged
                cr["tactical_role"] = "RANGED" if is_ranged else "MELEE"
                cr["notint"] = True if cat == "AC" else False
                cr["day_night_swap"] = ld.hero_npc == "npc_dota_hero_night_stalker"
                cr["source_name_zh"] = ld.hero_zh
                cr["source_name_en"] = ld.hero_en
                cr["unit_title_zh"] = f"{ld.hero_zh}·{ld.skin_name_zh}"[:36]
                cr["unit_title_en"] = f"{ld.hero_en} — {ld.skin_name_en}"[:64]

                if not was_hero_creep:
                    st_c = dict(cr.get("stats") or {})
                    st_c.setdefault("hp", 2600)
                    st_c.setdefault("hp_regen", 12)
                    st_c.setdefault("atk_min", 115)
                    st_c.setdefault("atk_max", 135)
                    st_c.setdefault("armor", 8)
                    st_c.setdefault("mr", 25)
                    st_c.setdefault("mana", 800)
                    st_c.setdefault("mana_regen", 30)
                    st_c["bat"] = 1.35
                    cr["stats"] = st_c

                cr_short_map = self.short_names.setdefault(cat, {})
                cr_short_map[uid] = sanitize_short_cjk(
                    ld.skin_name_zh, ld.hero_zh, str(cr_short_map.get(uid, "")), same_hero=same_hero
                )
                self.dirty_files.add("units_creeps.jsonl")
                self.dirty_files.add("unit_short_names_zh.json")
                self._sync_vpk_metadata_tables(uid, ld, sync_mdls)

    def serialize_dirty_files(self) -> dict[Path, str]:
        payloads: dict[Path, str] = {}
        mapping: dict[str, Any] = {
            "commanders.jsonl": lambda: _serialize_jsonl(self.commanders),
            "troops.jsonl": lambda: _serialize_jsonl(self.troops),
            "units_bosses.jsonl": lambda: _serialize_jsonl(self.bosses),
            "units_creeps.jsonl": lambda: _serialize_jsonl(self.creeps),
            "wargame_unit_specs.jsonl": lambda: _serialize_jsonl(self.wspecs),
            "model_meshgroups.jsonl": lambda: _serialize_jsonl(self.meshgroups),
            "econ_itemdefs.jsonl": lambda: _serialize_jsonl(self.econ_itemdefs),
            "econ_vfx.jsonl": lambda: _serialize_jsonl(self.econ_vfx),
            "wearable_activity_modifiers.json": lambda: json.dumps(self.wam_doc, ensure_ascii=False, indent=2) + "\n",
            "unit_short_names_zh.json": lambda: json.dumps(self.short_names, ensure_ascii=False, indent=2) + "\n",
        }
        for fname in sorted(self.dirty_files):
            payloads[self.units_dir / fname] = mapping[fname]()
        return payloads


def print_loadout_summary_table(loadouts: list[NormalizedLoadout]) -> None:
    print("\n=== Logged Hero Demo Loadouts ===", flush=True)
    print(f"  {'#':>3s}  {'hero_npc':30s}  {'hero_zh':8s}  {'wearables':>9s}  {'rig_model':46s}  skin_name_zh", flush=True)
    print("  " + "-" * 130, flush=True)
    for ld in loadouts:
        print(
            f"  #{ld.index:<2d}  {ld.hero_npc:30s}  {ld.hero_zh:8s}  {len(ld.wearable_models):9d}  "
            f"{ld.rig_model[:46]:46s}  {ld.skin_name_zh}",
            flush=True,
        )


def print_planned_mutations(planned: list[PlannedMutation], *, dry_run: bool = False) -> None:
    hdr = "DRY-RUN Planned Skinchanger Replacements" if dry_run else "Planned Skinchanger Replacements"
    print(f"\n=== {hdr} ({len(planned)} target UID(s)) ===", flush=True)
    if not planned:
        print("  (all loadouts skipped — 0 target UIDs selected)", flush=True)
        return
    for pm in planned:
        print(
            f"  [#{pm.loadout.index} -> {pm.target_uid:5s}] {pm.prev_summary}\n"
            f"               => {pm.new_summary} "
            f"(rig={pm.loadout.rig_model}, mg={pm.loadout.rig_material_group or 'default'}, "
            f"wearables={len(pm.loadout.wearable_models)}, item_styles={len(pm.loadout.item_styles)})",
            flush=True,
        )


def _create_backup_snapshot(units_dir: Path, output_path: Path) -> Path:
    eff_save_dir = SAVE_DIR if units_dir.resolve() == DEFAULT_UNITS_DIR.resolve() else (units_dir.parent / "save_data")
    eff_save_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    backup_dir = eff_save_dir / f"backups_{stamp}"
    seq = 1
    while backup_dir.exists():
        backup_dir = eff_save_dir / f"backups_{stamp}_{seq}"
        seq += 1
    backup_dir.mkdir(parents=True, exist_ok=False)
    shutil.copytree(units_dir, backup_dir / "units")
    if output_path.is_file():
        shutil.copy2(output_path, backup_dir / output_path.name)
    return backup_dir


def _restore_backup_snapshot(backup_dir: Path, units_dir: Path) -> None:
    snap_units = backup_dir / "units"
    if not snap_units.is_dir():
        return
    snap_names = {p.name for p in snap_units.iterdir() if p.is_file()}
    for cur in list(units_dir.iterdir()):
        if cur.is_file() and cur.name not in snap_names:
            cur.unlink(missing_ok=True)
    for src in snap_units.iterdir():
        if src.is_file():
            dst = units_dir / src.name
            tmp = dst.with_name(f".{dst.name}.rollback.{os.getpid()}.tmp")
            shutil.copy2(src, tmp)
            os.replace(tmp, dst)


def apply_skinchanger_session(
    *,
    output_path: Path,
    mode: str,
    uids: list[str] | None = None,
    no_build: bool = False,
    dry_run: bool = False,
    units_dir: Path | None = None,
    game_dir: Path | None = None,
) -> int:
    """Validate and transactionally apply `output_path` loadouts to `units_dir` under `auto` or `pair` mode."""
    resolved_output = output_path.expanduser().resolve()
    eff_units_dir = (units_dir or DEFAULT_UNITS_DIR).expanduser().resolve()

    try:
        loadouts = load_demo_loadouts(resolved_output)
        ws = SkinchangerWorkspace(eff_units_dir, game_dir=game_dir)

        if mode == "auto":
            if uids:
                raise SkinchangerValidationError("--uids can only be used with --mode pair (not --mode auto).")
            planned = ws.plan_auto_mode(loadouts)
        elif mode == "pair":
            print_loadout_summary_table(loadouts)
            if uids is not None:
                planned = ws.validate_and_build_pair_plan(loadouts, uids)
            else:
                if not sys.stdin.isatty():
                    raise SkinchangerValidationError(
                        "--mode pair requires either --uids <UID...> or an interactive TTY stdin."
                    )
                while True:
                    try:
                        raw_in = input(
                            f"\n[skinchanger] Enter {len(loadouts)} target UID(s) "
                            "(space/comma-separated: CM*, AH*, EH*, EB*, AC*, EC*, '-'/'SKIP' to skip, 'q' to cancel): "
                        ).strip()
                    except EOFError as exc:
                        raise SkinchangerCancelledError() from exc
                    if raw_in.lower() in ("q", "quit", "exit"):
                        raise SkinchangerCancelledError()
                    if not raw_in:
                        print("[skinchanger] Please enter target UIDs or 'q' to cancel.", flush=True)
                        continue
                    try:
                        planned = ws.validate_and_build_pair_plan(loadouts, [raw_in])
                        break
                    except SkinchangerValidationError as verr:
                        print(f"[skinchanger] Validation error: {verr}", flush=True)
        else:
            raise SkinchangerValidationError(f"Invalid mode {mode!r}; expected 'auto' or 'pair'.")

        print_planned_mutations(planned, dry_run=dry_run)
        if dry_run or not planned:
            if dry_run:
                print("[skinchanger] Dry-run complete (`0` files modified, build skipped).", flush=True)
            return 0

        ws.apply_mutations_in_memory(planned)
        serialized_files = ws.serialize_dirty_files()

        backup_dir = _create_backup_snapshot(eff_units_dir, resolved_output)
        print(f"[skinchanger] Created atomic backup snapshot -> {backup_dir}", flush=True)

        try:
            for dst_path, content in serialized_files.items():
                tmp_path = dst_path.with_name(f".{dst_path.name}.{os.getpid()}.tmp")
                tmp_path.write_text(content, encoding="utf-8")
                os.replace(tmp_path, dst_path)
            print(
                f"[skinchanger] Atomically updated {len(serialized_files)} file(s) in {eff_units_dir}: "
                f"{[p.name for p in serialized_files]}",
                flush=True,
            )
        except Exception as write_exc:
            print(f"[skinchanger] ERROR during write ({write_exc}); restoring backup from {backup_dir}...", flush=True)
            _restore_backup_snapshot(backup_dir, eff_units_dir)
            return 1

        if no_build:
            print("[skinchanger] Skipped addon build (--no-build).", flush=True)
            return 0

        build_cmd = [str(REPO_ROOT / "arcade"), "build", "outworld_tavern", "--skip-maps"]
        print(f"[skinchanger] Running {' '.join(build_cmd)}...", flush=True)
        proc = subprocess.run(build_cmd, cwd=REPO_ROOT)
        if proc.returncode != 0:
            print(
                f"[skinchanger] ERROR: Build exited with code {proc.returncode}! "
                f"Automatically rolling back {eff_units_dir} from {backup_dir}...",
                flush=True,
            )
            _restore_backup_snapshot(backup_dir, eff_units_dir)
            print(f"[skinchanger] Rollback complete; {eff_units_dir} restored cleanly.", flush=True)
            return proc.returncode or 1

        print("[skinchanger] Skinchanger apply + build succeeded!", flush=True)
        return 0

    except SkinchangerCancelledError:
        print("[skinchanger] Cancelled by user (`0` files modified).", flush=True)
        return 0
    except SkinchangerValidationError as exc:
        print(f"[skinchanger] ERROR: {exc}", file=sys.stderr, flush=True)
        return 1
