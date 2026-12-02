"""Transactional Two-Mode Post-Quit Skinchanger & VPK/Wargame `.jsonl` Synchronizer.

Implements:
- Mode 1 (`--mode auto`): Groups session loadouts by `hero_npc` in appearance order:
    1st -> `CM*` Commander (`commanders.jsonl`)
    2nd -> `AH*` Recruitable Ally Captain (`troops.jsonl`), falling back to `EH*[0]` when `hero_npc` has `0` `AH*`
    3rd -> first unassigned `EH*` Enemy Captain (`troops.jsonl`; raises `SkinchangerValidationError` if none remains)
    4th+ -> raises `SkinchangerValidationError`
- Mode 2 (`--mode pair`): Prints `#1..#N` loadout summary table and pairs against `--uids` or interactive TTY input
  (`CM*`/`CMD_*`/`cmd_default_*`, `AH*`, `EH*`, `EB*`, `AC*`, `EC*`, `-`/`SKIP`, `q`), enforcing roster guards:
    * `CM001..127`: 1:1 `hero_npc` match + `bound_summons` preservation/update
    * `AH001..110` / `EH001..106`: same-hero or cross-hero swap, `SM01..20` summon orphan guard, melee<->ranged stats sync
    * `EB001..022`: `HERO_SKIN_UNIT` boss update (`EB011`/`EB022` Sovereign preserved) + `EB001` `CREATURE_BOSS -> HERO_SKIN_UNIT` at `451.5u`
    * `AC001..180` / `EC001..078`: `HERO_CREEP_UNIT` conversion, `EC*` `gauntlet_role` guard, `UNIT_BENCH200_POOLS` (`16` ground + `8` air/side) guard
- Unified `apply_loadout_to_unit_record(rec, loadout)` writing `rec["loadout"]` across all unit files while syncing
  derived VPK metadata into `data/units/_vpk_cache/*.jsonl` and atomic `save_data/backups_<YYYYMMDD_HHMMSS>/` snapshots.
"""
from __future__ import annotations

import copy
from dataclasses import dataclass
from datetime import datetime
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from typing import Any

from .demo_logger import _base_key, parse_kv1_nested
from .local_bridge import REPO_ROOT, SAVE_DIR
from .steam_locator import locate_native_game_dir
from .vpk_loadout_lib import (
    ModelVpkMeta,
    NON_WEARABLE_PATH_SUBSTRINGS,
    NS_NIGHT_MODEL,
    PATCHED_MODEL_REMAP,
    SUMMON_KIND_SUBSTRINGS,
    Source2ModelInspector,
    ZERO_HITBOX_UNIT_MODELS,
    ZERO_VPK_COSMETIC_HEROES,
    clean_commander_skinset_zh,
    compute_canonical_skinset_signature,
    extract_non_default_wearable_models,
    extract_unit_loadout,
    filter_unit_wearables,
    is_crown_contributing_wearable,
    is_non_wearable_unit_model,
    is_tiny_rig,
    load_jsonl,
    load_vpk_cache_jsonl,
    render_model,
    resolve_ns_night_wearables,
    resolve_ta_or_io_projectile,
    resolve_vpk_cache_path,
    sanitize_short_cjk,
    serialize_jsonl,
    split_tiny_body_and_weapon,
    validate_unit_loadout,
)
from .vpk_reader import VpkArchive, open_vpk

DEFAULT_UNITS_DIR = REPO_ROOT / "addons" / "outworld_tavern" / "data" / "units"

_WEAPON_CROWN_EXCL_SUBSTRS: tuple[str, ...] = (
    "weapon", "sword", "spear", "lance", "halberd", "staff", "bow", "dagger", "axe", "hammer", "club", "banner",
)

_FACTION_TROOP_LABELS: dict[str, tuple[str, str]] = {
    "01_haven_celestial_dynasty": ("钧天圣堂", "HAVEN_CELESTIAL"),
    "02_sylvan_verdant_rampart": ("翠微灵森", "SYLVAN"),
    "03_fortress_primeval_hive": ("瘴泽蛊巢", "FORTRESS"),
    "04_necropolis_carnival_crypt": ("幽都诡园", "NECROPOLIS_CARNIVAL"),
    "05_inferno_hellforge_pit": ("劫火魔渊", "INFERNO"),
    "06_academy_clockwork_oasis": ("蜃楼机枢", "ACADEMY_FACTORY"),
    "07_dungeon_underdark_shadow": ("九渊影庭", "DUNGEON"),
    "08_stronghold_savage_clans": ("大荒战庭", "STRONGHOLD"),
    "09_glacial_abyss_cove": ("北溟霜湾", "FROST_COVE"),
    "10_conflux_astral_sanctum": ("太虚星垣", "CONFLUX"),
}
_TROOP_RANK_ZH: dict[str, str] = {"NORMAL": "普通", "ELITE": "精英", "CHAMPION": "王牌"}
_TROOP_RANK_EN: dict[str, str] = {"NORMAL": "Normal", "ELITE": "Elite", "CHAMPION": "Champion"}


def _slugify_ascii(text: str, fallback: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_")
    return slug or fallback


def _build_captain_unit_id(uid: str, ld: NormalizedLoadout, taken_ids: set[str]) -> str:
    hero_short = ld.hero_npc.replace("npc_dota_hero_", "", 1)
    skin_slug = _slugify_ascii(ld.skin_name_en.split("+")[0], uid.lower())[:28].rstrip("_")
    cand = f"skin_{hero_short}_{skin_slug}"
    return f"{cand}_{uid.lower()}" if cand in taken_ids else cand


def _format_troop_names(tr: dict[str, Any], ld: NormalizedLoadout) -> tuple[str, str]:
    fid = str(tr.get("fid") or "")
    def_zh_pfx, def_en_code = _FACTION_TROOP_LABELS.get(fid, ("幽冥战团", "FACTION"))
    is_rec = bool(tr.get("is_recruit", True))
    rk = str(tr.get("troop_rank") or "NORMAL").upper()
    tr_tier = int(tr.get("troop_tier") or 1)

    cur_zh = str(tr.get("troop_name_zh") or "")
    zh_pfx = cur_zh.split("·", 1)[0].strip() if "·" in cur_zh else def_zh_pfx
    zh_sfx = "(" + cur_zh.rsplit("(", 1)[1] if "(" in cur_zh else f"({'可招募' if is_rec else '敌方'}{_TROOP_RANK_ZH.get(rk, '普通')}战团)"
    zh_skin = clean_commander_skinset_zh(ld.skin_name_zh)
    zh_head = f"{ld.hero_zh}·{zh_skin}" if zh_skin in ("默认外观", "传世统帅战甲") else zh_skin

    cur_en = str(tr.get("troop_name_en") or "")
    en_sfx = (
        "(" + cur_en.rsplit("(", 1)[1]
        if "(" in cur_en
        else f"({def_en_code} T{tr_tier} {_TROOP_RANK_EN.get(rk, 'Normal')} {'Recruitable' if is_rec else 'Enemy'})"
    )
    en_parts = [p.strip() for p in ld.skin_name_en.split("+")[:2] if p.strip()]
    en_head = " + ".join(en_parts)[:56] if en_parts else f"{ld.hero_en} Loadout"
    if en_head.lower() == "default loadout":
        en_head = f"{ld.hero_en} — Default Loadout"

    return f"{zh_pfx}·{zh_head} {zh_sfx}", f"{en_head} {en_sfx}"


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
class PlannedMutation:
    loadout: NormalizedLoadout
    target_uid: str
    category: str  # "CM" | "AH" | "EH" | "EB" | "AC" | "EC"
    prev_summary: str
    new_summary: str


@dataclass(frozen=True)
class MutationValidationReport:
    errors: list[str]
    overlaps_by_model: dict[str, list[str]]


@dataclass(frozen=True)
class LiveLoadoutCheckResult:
    ok: bool
    slot_label: str
    target_uid: str | None
    errors: list[str]
    warnings: list[str]
    overlaps_by_model: dict[str, list[str]]
    next_hint: str


def parse_pair_tokens(raw_tokens: list[str]) -> list[str]:
    tokens: list[str] = []
    for rt in raw_tokens:
        for sub in re.split(r"[\s,]+", rt.strip()):
            if sub:
                tokens.append(sub)
    return tokens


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


def build_unit_loadout_dict(
    loadout: NormalizedLoadout,
    *,
    mp_to_items: dict[str, list[dict[str, Any]]] | None = None,
    ambient_vfx: list[Any] | None = None,
) -> dict[str, Any]:
    """Convert a logged `NormalizedLoadout` into the canonical `rec['loadout']` schema."""
    style_by_def = {int(pair[0]): int(pair[1]) for pair in loadout.item_styles if len(pair) >= 2}
    explicit_defs = set(style_by_def.keys()) | {int(d) for d in loadout.item_defs if str(d).isdigit()}
    mp_lookup = mp_to_items or {}
    used_defs: set[int] = set()
    items_out: list[dict[str, Any]] = []

    for wm in loadout.wearable_models:
        st_info = loadout.model_styles.get(wm, {}) if isinstance(loadout.model_styles, dict) else {}
        def_i = 0
        cands = mp_lookup.get(wm, [])
        if cands:
            best = sorted(
                cands,
                key=lambda c: (
                    1 if int(c.get("def_id", -1)) in style_by_def else 0,
                    1 if int(c.get("def_id", -1)) in explicit_defs else 0,
                    1 if loadout.hero_npc in (c.get("heroes") or []) else 0,
                    -int(c.get("def_id", 0)),
                ),
                reverse=True,
            )[0]
            def_i = int(best.get("def_id", 0))
        if def_i in style_by_def:
            style_i = style_by_def[def_i]
        elif isinstance(st_info, dict) and st_info.get("econ_skin") is not None:
            style_i = int(st_info["econ_skin"])
        else:
            style_i = 0

        if def_i > 0:
            used_defs.add(def_i)
        entry: dict[str, Any] = {"def": def_i, "style": max(0, style_i), "model": wm}
        if isinstance(st_info, dict):
            mg_w = str(st_info.get("material_group") or "").strip()
            if mg_w and mg_w != "default":
                entry["material_group"] = mg_w
            if isinstance(st_info.get("bodygroups"), dict) and st_info["bodygroups"]:
                entry["bodygroups"] = {str(k): int(v) for k, v in st_info["bodygroups"].items()}
        items_out.append(entry)

    # Preserve model-less kinetic / persona / special-attach item_styles so item VFX never drops
    for def_i, style_i in loadout.item_styles:
        if int(def_i) > 0 and int(def_i) not in used_defs:
            used_defs.add(int(def_i))
            items_out.append({"def": int(def_i), "style": max(0, int(style_i)), "model": "", "attach": "special_vfx"})

    return validate_unit_loadout({
        "base_npc": loadout.hero_npc,
        "skinset_zh": loadout.skin_name_zh,
        "rig_model": loadout.rig_model,
        "material_group": loadout.rig_material_group,
        "bodygroups": dict(loadout.rig_bodygroups),
        "items": items_out,
        "ambient_vfx": list(ambient_vfx or []),
    })


def apply_loadout_to_unit_record(
    rec: dict[str, Any], loadout: dict[str, Any], *, skin_name_en: str = ""
) -> dict[str, Any]:
    """Apply canonical `loadout` onto any unit `.jsonl` row (`CM*`/`AH*`/`EH*`/`EB*`/`AC*`/`EC*`), mirroring legacy keys if present."""
    try:
        norm = validate_unit_loadout(loadout)
    except ValueError as exc:
        raise SkinchangerValidationError(str(exc)) from exc

    rec["loadout"] = norm
    base_npc = norm["base_npc"]
    rig_model = norm["rig_model"]
    mat_group = norm["material_group"]
    bodygroups = dict(norm["bodygroups"])
    skinset_zh = norm["skinset_zh"]
    eff_skin_en = str(skin_name_en or loadout.get("skinset_en") or loadout.get("skin_name_en") or "").strip()
    wearables = [it["model"] for it in norm["items"] if it.get("model")]
    item_defs = [str(it["def"]) for it in norm["items"] if int(it.get("def", 0)) > 0]

    rebuilt_mstyles: dict[str, dict[str, Any]] = {}
    for it in norm["items"]:
        mdl_s = it.get("model", "")
        if not mdl_s:
            continue
        ms_entry: dict[str, Any] = {}
        if int(it.get("style", 0)) > 0:
            ms_entry["econ_skin"] = int(it["style"])
        if it.get("material_group"):
            ms_entry["material_group"] = str(it["material_group"])
        if it.get("bodygroups"):
            ms_entry["bodygroups"] = dict(it["bodygroups"])
        if ms_entry:
            rebuilt_mstyles[mdl_s] = ms_entry

    if base_npc.startswith("npc_dota_hero_"):
        hero_short = base_npc.replace("npc_dota_hero_", "", 1)
        if rec.get("unit_kind") == "CREATURE_BOSS":
            for obsolete_k in (
                "boss_model_scale", "boss_target_stature", "creep_id", "creep_skin_id", "base_creep_id",
                "model", "material_group", "bonemerge_models", "spawn_mode", "attack_activities",
                "npc_units", "include_as_recruitable_minion", "source_name_en", "source_name_zh",
            ):
                rec.pop(obsolete_k, None)
            rec["unit_kind"] = "HERO_SKIN_UNIT"
            uid_low = str(rec.get("uid", "eb001")).lower()
            rec["unit_id"] = f"boss_{uid_low}_{hero_short}"
            rec["source_hero_npc"] = base_npc
            if eff_skin_en:
                rec["skin_name_en"] = eff_skin_en
            rec.setdefault("bound_summons", [])
            st = dict(rec.get("stats") or {})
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
            rec["stats"] = st
        elif rec.get("unit_kind") == "CREEP_SKIN_UNIT":
            rec["unit_kind"] = "HERO_CREEP_UNIT"
            rec["hero_npc"] = base_npc
            rec["day_night_swap"] = base_npc == "npc_dota_hero_night_stalker"
            st_c = dict(rec.get("stats") or {})
            st_c.setdefault("hp", 2600)
            st_c.setdefault("hp_regen", 12)
            st_c.setdefault("atk_min", 115)
            st_c.setdefault("atk_max", 135)
            st_c.setdefault("armor", 8)
            st_c.setdefault("mr", 25)
            st_c.setdefault("mana", 800)
            st_c.setdefault("mana_regen", 30)
            st_c["bat"] = 1.35
            rec["stats"] = st_c
        elif rec.get("unit_kind") == "HERO_CREEP_UNIT":
            rec["day_night_swap"] = base_npc == "npc_dota_hero_night_stalker"

    # Mirror onto backward-compatible keys only when present on `rec`
    if "hero_npc" in rec and base_npc:
        rec["hero_npc"] = base_npc
    if "source_hero_npc" in rec and base_npc:
        rec["source_hero_npc"] = base_npc
    if "rig_model" in rec:
        rec["rig_model"] = rig_model
    if "model" in rec and rec.get("unit_kind") in ("HERO_CREEP_UNIT", "CREEP_SKIN_UNIT"):
        rec["model"] = rig_model
    if "rig_material_group" in rec:
        rec["rig_material_group"] = mat_group
    if "material_group" in rec:
        rec["material_group"] = mat_group or "default"
    if "rig_bodygroups" in rec:
        rec["rig_bodygroups"] = bodygroups
    if "model_styles" in rec:
        rec["model_styles"] = rebuilt_mstyles
    if "commander_models" in rec:
        rec["commander_models"] = list(wearables)
    if "wearable_models" in rec:
        rec["wearable_models"] = list(wearables)
    if "models" in rec:
        rec["models"] = list(wearables)
    if "bonemerge_models" in rec and base_npc.startswith("npc_dota_hero_"):
        rec["bonemerge_models"] = []
    if "commander_item_defs" in rec:
        rec["commander_item_defs"] = list(item_defs)
    if "item_defs" in rec:
        rec["item_defs"] = list(item_defs)
    if "commander_skinset_zh" in rec and skinset_zh:
        rec["commander_skinset_zh"] = clean_commander_skinset_zh(skinset_zh)
    if "commander_skinset_en" in rec and eff_skin_en:
        rec["commander_skinset_en"] = eff_skin_en
    if "skin_name_zh" in rec and skinset_zh:
        rec["skin_name_zh"] = skinset_zh
    if "skin_name_en" in rec and eff_skin_en:
        rec["skin_name_en"] = eff_skin_en

    if isinstance(rec.get("hero_captains"), list) and rec["hero_captains"]:
        cap0 = rec["hero_captains"][0]
        if isinstance(cap0, dict) and cap0 is not rec:
            apply_loadout_to_unit_record(cap0, norm, skin_name_en=eff_skin_en)

    return rec


def normalize_demo_loadout_row(
    row: dict[str, Any], index: int, *, source_label: str = "<session>"
) -> NormalizedLoadout:
    he = row.get("homm_export") if isinstance(row.get("homm_export"), dict) else row
    hero_npc = str(he.get("source_hero_npc") or row.get("hero_npc") or "").strip()
    if not hero_npc.startswith("npc_dota_hero_"):
        raise SkinchangerValidationError(f"Row #{index} in {source_label} has invalid hero_npc={hero_npc!r}")

    hero_zh = str(he.get("source_hero_zh") or row.get("hero_zh") or hero_npc).strip()
    hero_en = str(he.get("source_hero_en") or row.get("hero_en") or hero_npc).strip()
    skin_zh = str(he.get("skin_name_zh") or row.get("skin_name_zh") or "默认外观").strip()
    skin_en = str(he.get("skin_name_en") or row.get("skin_name_en") or "Default Loadout").strip()
    rig_model = str(he.get("rig_model") or row.get("rig_model") or "").strip()
    if not rig_model:
        raise SkinchangerValidationError(f"Row #{index} ({hero_npc}) in {source_label} is missing rig_model")

    rig_mg = str(he.get("rig_material_group") or row.get("rig_material_group") or "").strip()
    if rig_mg == "default":
        rig_mg = ""
    rig_bgs_raw = he.get("rig_bodygroups") or row.get("rig_bodygroups") or {}
    rig_bgs = {str(k): int(v) for k, v in rig_bgs_raw.items()} if isinstance(rig_bgs_raw, dict) else {}

    raw_w_list = [
        str(x).strip()
        for x in (he.get("wearable_models") or row.get("wearable_models") or row.get("models") or [])
        if str(x).strip()
    ]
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

    return NormalizedLoadout(
        index=index,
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


def load_demo_loadouts(output_path: Path) -> list[NormalizedLoadout]:
    if not output_path.is_file():
        raise SkinchangerValidationError(f"Loadout JSONL file does not exist: {output_path}")
    try:
        raw_rows = load_jsonl(output_path)
    except ValueError as exc:
        raise SkinchangerValidationError(str(exc)) from exc
    if not raw_rows:
        raise SkinchangerValidationError(f"Loadout JSONL file is empty (`0` loadouts): {output_path}")

    return [
        normalize_demo_loadout_row(row, idx, source_label=str(output_path))
        for idx, row in enumerate(raw_rows, start=1)
    ]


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


def _get_combat_view(rec: dict[str, Any]) -> dict[str, Any]:
    if isinstance(rec.get("combat"), dict):
        return rec["combat"]
    return rec


class SkinchangerWorkspace:
    def __init__(self, units_dir: Path, game_dir: Path | None = None) -> None:
        self.units_dir = units_dir.expanduser().resolve()
        self.game_dir = locate_native_game_dir(game_dir)
        self.vpk_path = self.game_dir / "dota" / "pak01_dir.vpk"
        if not self.vpk_path.is_file():
            raise SkinchangerValidationError(f"Dota 2 pak01_dir.vpk not found at {self.vpk_path}")

        self.pak = open_vpk(self.vpk_path)
        self.inspector = Source2ModelInspector(
            self.vpk_path, self.pak, error_cls=SkinchangerValidationError
        )
        self.vpk_econ = _LazyVpkEconLookup(self.pak)

        self.commanders = load_jsonl(self.units_dir / "commanders.jsonl")
        self.troops = load_jsonl(self.units_dir / "troops.jsonl")
        self.bosses = load_jsonl(self.units_dir / "units_bosses.jsonl")
        self.creeps = load_jsonl(self.units_dir / "units_creeps.jsonl")
        self.constructs = load_jsonl(self.units_dir / "units_constructs.jsonl") if (self.units_dir / "units_constructs.jsonl").is_file() else []

        # VPK derived caches live in `data/units/_vpk_cache/*.jsonl` (falling back to `data/units/` if unmigrated)
        self.meshgroups_path = resolve_vpk_cache_path(self.units_dir, "model_meshgroups.jsonl", for_write=True)
        self.econ_itemdefs_path = resolve_vpk_cache_path(self.units_dir, "econ_itemdefs.jsonl", for_write=True)
        self.econ_vfx_path = resolve_vpk_cache_path(self.units_dir, "econ_vfx.jsonl", for_write=True)
        self.wearable_act_mods_path = resolve_vpk_cache_path(self.units_dir, "wearable_act_mods.jsonl", for_write=True)
        self.vmdl_bboxes_path = resolve_vpk_cache_path(self.units_dir, "vmdl_bboxes.jsonl", for_write=True)

        self.meshgroups = load_vpk_cache_jsonl(self.units_dir, "model_meshgroups.jsonl")
        self.econ_itemdefs = load_vpk_cache_jsonl(self.units_dir, "econ_itemdefs.jsonl")
        self.econ_vfx = load_vpk_cache_jsonl(self.units_dir, "econ_vfx.jsonl")
        self.hero_kits_raw = load_vpk_cache_jsonl(self.units_dir, "hero_native_kits.jsonl")
        self.wearable_act_mods_rows = load_vpk_cache_jsonl(self.units_dir, "wearable_act_mods.jsonl", required=False)
        self.vmdl_bboxes_rows = load_vpk_cache_jsonl(self.units_dir, "vmdl_bboxes.jsonl", required=False)
        self.construct_by_uid: dict[str, dict[str, Any]] = {str(r["uid"]).upper(): r for r in self.constructs if "uid" in r}
        self.cmd_by_uid: dict[str, dict[str, Any]] = {}
        self.cmd_by_hero: dict[str, dict[str, Any]] = {}
        self.alias_to_uid: dict[str, str] = {}
        for cm in self.commanders:
            uid = str(cm["uid"]).upper()
            h_npc = str(extract_unit_loadout(cm)["base_npc"] or cm.get("hero_npc") or "")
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
            if isinstance(tr.get("hero_captains"), list) and tr["hero_captains"]:
                for idx_c, cap in enumerate(tr["hero_captains"]):
                    uid = str(cap["uid"]).upper()
                    self.troop_cap_by_uid[uid] = (tr, cap)
                    self.alias_to_uid[uid.lower()] = uid
                    if idx_c == 0:
                        h_npc = str(extract_unit_loadout(cap)["base_npc"] or cap.get("source_hero_npc") or "")
                        (self.ah_by_hero if tr.get("is_recruit") else self.eh_by_hero).setdefault(h_npc, []).append(uid)
            else:
                uid = str(tr.get("captain_uid") or tr["uid"]).upper()
                self.troop_cap_by_uid[uid] = (tr, tr)
                self.alias_to_uid[uid.lower()] = uid
                h_npc = str(extract_unit_loadout(tr)["base_npc"] or tr.get("source_hero_npc") or "")
                (self.ah_by_hero if tr.get("is_recruit") else self.eh_by_hero).setdefault(h_npc, []).append(uid)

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

        self.unit_rec_by_uid: dict[str, dict[str, Any]] = {
            **self.cmd_by_uid,
            **{u: cap for u, (_tr, cap) in self.troop_cap_by_uid.items()},
            **self.boss_by_uid,
            **self.creep_by_uid,
        }

        self.s5_combat_by_hero: dict[str, dict[str, Any]] = {}
        for uid, cm in self.cmd_by_uid.items():
            h_npc = str(extract_unit_loadout(cm)["base_npc"] or cm.get("hero_npc") or "")
            cb = _get_combat_view(cm)
            if h_npc and cb:
                self.s5_combat_by_hero[h_npc] = cb

        self.s4b_wz_by_hero: dict[str, list[float]] = {}
        for uid, (_tr, cap) in self.troop_cap_by_uid.items():
            h_npc = str(extract_unit_loadout(cap)["base_npc"] or cap.get("source_hero_npc") or "")
            cb = _get_combat_view(cap)
            if h_npc and cb.get("world_z"):
                self.s4b_wz_by_hero.setdefault(h_npc, []).append(float(cb["world_z"]))

        self.hero_kits_by_npc: dict[str, dict[str, Any]] = {
            str(r["hero_npc"]): r for r in self.hero_kits_raw if r.get("record_type") == "hero_kit"
        }
        self.mp_to_items_index: dict[str, list[dict[str, Any]]] = {
            str(r["model"]): list(r.get("items") or [])
            for r in self.econ_itemdefs
            if r.get("record_type") == "mp_to_items"
        }

        self.card_stats_by_tier_ranged: dict[tuple[int, bool], dict[str, int]] = {}
        for tr in self.troops:
            if tr.get("is_recruit") and isinstance(tr.get("card_stats"), dict):
                cap0 = tr["hero_captains"][0] if isinstance(tr.get("hero_captains"), list) and tr["hero_captains"] else tr
                cb0 = _get_combat_view(cap0)
                is_rng = "RANGED" in str(cb0.get("attack_cap", ""))
                key = (int(tr.get("tavern_tier", 1)), is_rng)
                self.card_stats_by_tier_ranged.setdefault(key, dict(tr["card_stats"]))

        self.dirty_paths: set[Path] = set()

    def resolve_target_uid(self, raw_token: str) -> str:
        low = raw_token.strip().lower()
        if low in self.alias_to_uid:
            return self.alias_to_uid[low]
        raise SkinchangerValidationError(
            f"Unknown target UID {raw_token!r} (expected CM001..CM127 / CMD_<hero> / cmd_default_<hero>, "
            "AH001..AH110, EH001..EH106, EB001..EB022, AC001..AC180, EC001..EC078, or '-' / 'SKIP')."
        )

    def _category_of_uid(self, uid: str) -> str:
        for pfx in ("CM", "AH", "EH", "EB", "AC", "EC"):
            if uid.startswith(pfx):
                return pfx
        raise SkinchangerValidationError(f"UID {uid!r} is not a mutable unit category (CM/AH/EH/EB/AC/EC).")

    def _describe_existing_target(self, uid: str) -> str:
        rec = self.unit_rec_by_uid[uid]
        ld = extract_unit_loadout(rec)
        short = str(rec.get("short_name_zh") or ld["skinset_zh"] or "")
        ident = ld["base_npc"] or f"{rec.get('unit_kind', 'UNIT')} {ld['rig_model']}"
        return f"{ident} ({short})"

    def _build_auto_assignments(self, loadouts: list[NormalizedLoadout]) -> list[PlannedMutation]:
        grouped: dict[str, list[NormalizedLoadout]] = {}
        for ld in loadouts:
            grouped.setdefault(ld.hero_npc, []).append(ld)

        by_index: dict[int, PlannedMutation] = {}
        for hero_npc, h_list in grouped.items():
            if hero_npc not in self.cmd_by_hero:
                raise SkinchangerValidationError(
                    f"Hero {hero_npc!r} (row #{h_list[0].index}) does not exist in commanders.jsonl."
                )
            cm_uid = str(self.cmd_by_hero[hero_npc]["uid"]).upper()
            ah_uids = sorted(self.ah_by_hero.get(hero_npc, []))
            eh_uids = sorted(self.eh_by_hero.get(hero_npc, []), key=lambda u: int(u[2:]))
            max_slots = 1 + len(ah_uids) + len(eh_uids)
            if len(h_list) > max_slots:
                raise SkinchangerValidationError(
                    f"--mode auto received {len(h_list)} loadouts for {hero_npc} "
                    f"(rows {[x.index for x in h_list]}); maximum is {max_slots} "
                    f"(1st->CM*, 2nd->AH*/EH*[0], 3rd+->remaining EH*)."
                )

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
                            f"--mode auto cannot assign #{rank_idx} loadout for {hero_npc} (row #{ld.index}): "
                            f"no unassigned EH* Enemy Captain remains for {hero_npc} "
                            f"(AH={ah_uids}, EH={eh_uids})."
                        )
                    tgt_uid = rem_eh[0]
                    used_eh.add(tgt_uid)

                by_index[ld.index] = PlannedMutation(
                    loadout=ld,
                    target_uid=tgt_uid,
                    category=self._category_of_uid(tgt_uid),
                    prev_summary=self._describe_existing_target(tgt_uid),
                    new_summary=f"{ld.hero_npc} ({ld.hero_zh} · {ld.skin_name_zh})",
                )

        return [by_index[ld.index] for ld in loadouts if ld.index in by_index]

    def plan_auto_mode(self, loadouts: list[NormalizedLoadout]) -> list[PlannedMutation]:
        planned = self._build_auto_assignments(loadouts)
        self.validate_planned_mutations(planned)
        return planned

    def validate_and_build_pair_plan(
        self, loadouts: list[NormalizedLoadout], raw_tokens: list[str]
    ) -> list[PlannedMutation]:
        tokens = parse_pair_tokens(raw_tokens)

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

    def _effective_mp_to_items(self, loadouts: list[NormalizedLoadout]) -> dict[str, list[dict[str, Any]]]:
        """Return `mp_to_items_index` enriched read-only with any unindexed VPK items referenced in `loadouts`."""
        missing_any = any(
            wm not in self.mp_to_items_index
            for ld in loadouts
            for wm in ld.wearable_models
        )
        if not missing_any:
            return self.mp_to_items_index

        merged: dict[str, list[dict[str, Any]]] = {k: list(v) for k, v in self.mp_to_items_index.items()}
        items_by_def, prefabs = self.vpk_econ.items_and_prefabs()
        for ld in loadouts:
            for def_id_i, _style_i in ld.item_styles:
                iv = items_by_def.get(str(def_id_i))
                if not isinstance(iv, dict):
                    continue
                prefab = str(iv.get("prefab", "") or "").strip()
                p_dict = prefabs.get(prefab, {}) if isinstance(prefabs.get(prefab), dict) else {}
                slot = str(iv.get("item_slot") if "item_slot" in iv else p_dict.get("item_slot", "") or "").strip().lower()
                used_heroes = (
                    [_base_key(hk) for hk, hv in (iv.get("used_by_heroes") or {}).items() if str(hv) == "1"]
                    if isinstance(iv.get("used_by_heroes"), dict)
                    else ([ld.hero_npc] if ld.hero_npc else [])
                )
                vis = iv.get("visuals") if isinstance(iv.get("visuals"), dict) else {}
                cand_mps: list[str] = []
                for mpk in ("model_player", "model_player3"):
                    mpv = str(iv.get(mpk, "") or "").strip()
                    if mpv and mpv not in cand_mps:
                        cand_mps.append(mpv)
                styles_blk = (
                    vis.get("styles")
                    if isinstance(vis.get("styles"), dict)
                    else (iv.get("styles") if isinstance(iv.get("styles"), dict) else {})
                )
                if isinstance(styles_blk, dict):
                    for sv in styles_blk.values():
                        if isinstance(sv, dict):
                            for smk in ("model_player", "model_player3"):
                                smp = str(sv.get(smk, "") or "").strip()
                                if smp and smp not in cand_mps:
                                    cand_mps.append(smp)
                meta_entry = {
                    "def_id": int(def_id_i),
                    "prefab": prefab,
                    "slot": slot,
                    "heroes": used_heroes,
                    "arc_to_style": {},
                }
                for mp_path in cand_mps:
                    bucket = merged.setdefault(mp_path, [])
                    if not any(int(it.get("def_id", -1)) == int(def_id_i) for it in bucket):
                        bucket.append(meta_entry)
        return merged

    def _check_creep_pool_minimums(self, converted_creep_uids: set[str]) -> str | None:
        if not converted_creep_uids:
            return None
        ally_ground = ally_air = enm_ground = enm_air = 0
        for cr in self.creeps:
            c_uid = str(cr["uid"]).upper()
            if c_uid in converted_creep_uids or cr.get("unit_kind") == "HERO_CREEP_UNIT":
                continue
            if cr.get("day_night_swap") or cr.get("creep_skin_id") == "creep_ex_ns_night":
                continue
            cr_ld = extract_unit_loadout(cr)
            if cr.get("bonemerge_models") or [it for it in cr_ld["items"] if it.get("model")]:
                continue
            cb = _get_combat_view(cr)
            is_air = cb.get("loco") == "AIR"
            if cr.get("side_pool") == "RECRUITABLE_ONLY":
                ally_air += int(is_air)
                ally_ground += int(not is_air)
            else:
                enm_air += int(is_air)
                enm_ground += int(not is_air)

        if (ally_ground + enm_ground) < 32 or (ally_air + enm_air) < 16:
            return (
                "Converting requested creep(s) to HERO_CREEP_UNIT would violate UNIT_BENCH200_POOLS pure-creep minimums "
                f"(need >=32 total ground & >=16 total air; after batch: ally_ground={ally_ground}, ally_air={ally_air}, "
                f"enemy_ground={enm_ground}, enemy_air={enm_air})."
            )
        return None

    def check_planned_mutations(
        self,
        planned: list[PlannedMutation],
        *,
        pending_future_uids: set[str] | None = None,
        focus_uid: str | None = None,
    ) -> MutationValidationReport:
        """Collect all roster guard, canonical signature uniqueness, and wearable-overlap errors without mutating state."""
        mp_lookup = self._effective_mp_to_items([pm.loadout for pm in planned])
        errors: list[str] = []
        overlaps_by_model: dict[str, list[str]] = {}
        converted_creep_uids: set[str] = {
            u for u in (pending_future_uids or ()) if u.startswith(("AC", "EC"))
        }
        planned_cand_by_uid: dict[str, dict[str, Any]] = {}

        for pm in planned:
            ld = pm.loadout
            uid = pm.target_uid
            cat = pm.category
            in_focus = focus_uid is None or uid == focus_uid

            if ld.hero_npc not in self.cmd_by_hero:
                if in_focus:
                    errors.append(f"[{uid}] Unknown Dota 2 hero_npc={ld.hero_npc!r} on loadout #{ld.index}.")
                continue

            cand_dict = build_unit_loadout_dict(ld, mp_to_items=mp_lookup)
            try:
                validate_unit_loadout(cand_dict, require_hero_npc=True, inspector=self.inspector)
            except (ValueError, SkinchangerValidationError) as exc:
                if in_focus:
                    errors.append(f"[{uid}] {exc} on loadout #{ld.index}.")
                continue
            planned_cand_by_uid[uid] = cand_dict

            if cat == "CM":
                cm = self.cmd_by_uid[uid]
                cm_hero = str(extract_unit_loadout(cm)["base_npc"] or cm.get("hero_npc") or "")
                if ld.hero_npc != cm_hero:
                    if in_focus:
                        errors.append(
                            f"[{uid}] Commander hero mismatch: {uid} ({cm['commander_id']}) belongs to {cm_hero}, "
                            f"cannot assign {ld.hero_npc} (127-hero Commander roster must stay 1:1)."
                        )
            elif cat == "EC":
                cr = self.creep_by_uid[uid]
                g_role = str(cr.get("gauntlet_role") or "").strip()
                if g_role:
                    if in_focus:
                        errors.append(
                            f"[{uid}] Cannot convert Enemy Creep {uid} ({cr.get('creep_skin_id')}): "
                            f"reserved for neutral gauntlet_role={g_role!r} (SWARM/BRUISER/SHAMAN/ANCIENT)."
                        )
                else:
                    converted_creep_uids.add(uid)
            elif cat == "AC":
                converted_creep_uids.add(uid)

        if errors and focus_uid is not None and focus_uid not in planned_cand_by_uid:
            return MutationValidationReport(errors=errors, overlaps_by_model=overlaps_by_model)

        # Enforce global canonical skinset signature uniqueness across all hero-rig units + zero-overlap on EH*/EB*:
        excluded_unlogged = (set(pending_future_uids) if pending_future_uids else set()) - set(planned_cand_by_uid.keys())
        eff_lo_by_uid: dict[str, dict[str, Any]] = {}
        for u_chk, rec_chk in self.unit_rec_by_uid.items():
            if u_chk in planned_cand_by_uid:
                eff_lo_by_uid[u_chk] = planned_cand_by_uid[u_chk]
                continue
            if u_chk in excluded_unlogged:
                continue
            if u_chk.startswith(("AC", "EC")) and rec_chk.get("unit_kind") != "HERO_CREEP_UNIT":
                continue
            if u_chk.startswith("EB") and rec_chk.get("unit_kind") == "CREATURE_BOSS":
                continue
            lo_chk = extract_unit_loadout(rec_chk)
            if lo_chk["base_npc"].startswith("npc_dota_hero_"):
                eff_lo_by_uid[u_chk] = lo_chk

        sigs_by_key: dict[tuple[str, str, str, frozenset[tuple[str, int | str]]], list[str]] = {}
        mdls_by_hero: dict[str, dict[str, list[str]]] = {}
        for u_chk, lo_chk in sorted(eff_lo_by_uid.items()):
            sig = compute_canonical_skinset_signature(lo_chk, mp_to_items=mp_lookup)
            bnpc = sig[0]
            sigs_by_key.setdefault(sig, []).append(u_chk)
            for wm_lc in extract_non_default_wearable_models(lo_chk, mp_to_items=mp_lookup):
                mdls_by_hero.setdefault(bnpc, {}).setdefault(wm_lc, []).append(u_chk)

        if focus_uid is not None:
            if focus_uid in eff_lo_by_uid:
                f_sig = compute_canonical_skinset_signature(eff_lo_by_uid[focus_uid], mp_to_items=mp_lookup)
                other_sig_owners = [u for u in sigs_by_key.get(f_sig, []) if u != focus_uid]
                if other_sig_owners:
                    errors.append(
                        f"[{focus_uid}] Duplicate canonical skinset signature on {f_sig[0]} between "
                        f"{other_sig_owners[0]} and {focus_uid}: rig={f_sig[1]!r}, mg={f_sig[2]!r}, "
                        f"wearables={sorted(f_sig[3])}."
                    )
        else:
            for sig, owners in sigs_by_key.items():
                if len(owners) <= 1:
                    continue
                bnpc = sig[0]
                is_zero_cosmetic_untouched = (
                    bnpc in ZERO_VPK_COSMETIC_HEROES
                    and not sig[3]
                    and all(u not in planned_cand_by_uid for u in owners)
                )
                if not is_zero_cosmetic_untouched:
                    errors.append(
                        f"Duplicate canonical skinset signature on {bnpc} between {owners[0]} and {owners[1]}: "
                        f"rig={sig[1]!r}, mg={sig[2]!r}, wearables={sorted(sig[3])}."
                    )

        touch_uids = (
            [focus_uid]
            if (focus_uid is not None and focus_uid in planned_cand_by_uid)
            else list(planned_cand_by_uid.keys())
        )
        for u_touch in touch_uids:
            cand_lo = planned_cand_by_uid[u_touch]
            bnpc_t = cand_lo["base_npc"]
            w_touch = extract_non_default_wearable_models(cand_lo, mp_to_items=mp_lookup)
            if u_touch.startswith(("EH", "EB")) and not w_touch:
                errors.append(
                    f"[{u_touch}] EH*/EB* loadout on {bnpc_t} must equip at least 1 non-default VPK wearable."
                )
                continue
            for wm_lc in sorted(w_touch):
                all_other_owners = [o for o in mdls_by_hero.get(bnpc_t, {}).get(wm_lc, []) if o != u_touch]
                if u_touch.startswith(("EH", "EB")):
                    sharers = all_other_owners
                else:
                    sharers = [o for o in all_other_owners if o.startswith(("EH", "EB"))]
                if sharers:
                    overlaps_by_model[wm_lc] = sharers
                    errors.append(
                        f"[{u_touch}] Wearable overlap on {bnpc_t}: non-default model {wm_lc!r} is already used by {sharers}."
                    )

        if focus_uid is None or focus_uid.startswith(("AC", "EC")):
            creep_err = self._check_creep_pool_minimums(converted_creep_uids)
            if creep_err:
                errors.append(creep_err)

        return MutationValidationReport(errors=errors, overlaps_by_model=overlaps_by_model)

    def validate_planned_mutations(self, planned: list[PlannedMutation]) -> None:
        """Validate ALL roster guards, global skinset uniqueness, and VPK model existence BEFORE mutating a single byte."""
        report = self.check_planned_mutations(planned)
        if report.errors:
            raise SkinchangerValidationError("\n[skinchanger] ERROR: ".join(report.errors))

    def _resolve_hero_attack_profile(
        self, hero_npc: str, wearables: list[str], item_styles: list[list[int]]
    ) -> tuple[str, int, str, int]:
        s5 = self.s5_combat_by_hero.get(hero_npc, {})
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
        except (TypeError, ValueError):
            proj_spd = 1100

        base_proj, proj_spd = resolve_ta_or_io_projectile(hero_npc, wearables, base_proj, proj_spd)

        items_by_def, _ = self.vpk_econ.items_and_prefabs()
        eff_proj = base_proj
        for def_id, style_idx in item_styles:
            iv = items_by_def.get(str(def_id))
            vis = iv.get("visuals") if isinstance(iv, dict) else None
            if not isinstance(vis, dict):
                continue
            for vk, vv in vis.items():
                if not _base_key(vk).startswith("asset_modifier") or not isinstance(vv, dict) or vv.get("type") != "particle":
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
                if sm_uid:
                    for cm in self.commanders:
                        for c_bs in cm.get("bound_summons") or []:
                            if str(c_bs.get("summon_uid", "")).upper() == sm_uid:
                                c_bs["model"] = custom_mdl
                                if isinstance(c_bs.get("combat"), dict):
                                    self._sync_summon_combat(c_bs["combat"], custom_mdl)
                                self.dirty_paths.add(self.units_dir / "commanders.jsonl")
                    for tr in self.troops:
                        caps = tr.get("hero_captains") or [tr]
                        for c_cap in caps:
                            for t_bs in c_cap.get("bound_summons") or []:
                                if str(t_bs.get("summon_uid", "")).upper() == sm_uid:
                                    t_bs["model"] = custom_mdl
                                    if isinstance(t_bs.get("combat"), dict):
                                        self._sync_summon_combat(t_bs["combat"], custom_mdl)
                                    self.dirty_paths.add(self.units_dir / "troops.jsonl")
                    if sm_uid in self.construct_by_uid:
                        sm_rec = self.construct_by_uid[sm_uid]
                        sm_rec["model"] = custom_mdl
                        if isinstance(sm_rec.get("loadout"), dict):
                            sm_rec["loadout"]["rig_model"] = custom_mdl
                        if isinstance(sm_rec.get("combat"), dict):
                            self._sync_summon_combat(sm_rec["combat"], custom_mdl)
                            self._upsert_unit_scale_ref(sm_uid, float(sm_rec["combat"]["new_scale"]))
                        self.dirty_paths.add(self.units_dir / "units_constructs.jsonl")
        return touched_summon_models

    def _upsert_unit_scale_ref(self, uid: str, ref_scale: float) -> None:
        if ref_scale <= 0:
            return
        u_clean = str(uid).strip()
        sc_round = round(float(ref_scale), 6)
        for row in self.vmdl_bboxes_rows:
            if row.get("record_type") == "unit_scale_ref" and str(row.get("uid") or "").strip() == u_clean:
                if row.get("ref_scale") != sc_round:
                    row["ref_scale"] = sc_round
                    self.dirty_paths.add(self.vmdl_bboxes_path)
                return
        self.vmdl_bboxes_rows.append({"record_type": "unit_scale_ref", "uid": u_clean, "ref_scale": sc_round})
        self.dirty_paths.add(self.vmdl_bboxes_path)

    def _sync_summon_combat(self, cb: dict[str, Any], summon_mdl: str) -> None:
        metrics = self.inspector.inspect_idle_wargame_metrics(summon_mdl)
        target_wz = max(45.0, float(cb.get("world_z") or 98.0))
        crown = max(35.0, metrics.unscaled_crown_z)
        new_sc = round(max(0.25, min(3.5, target_wz / crown)), 3)
        world_z = round(new_sc * crown, 1)
        wxy = round(max(32.0, metrics.unscaled_wingspan_xy * new_sc), 1)
        core_torso_r = round(max(16.0, metrics.unscaled_core_torso_r * new_sc), 1)
        cb["model"] = render_model(summon_mdl)
        cb["vmdl_z_min"] = metrics.vmdl_z_min
        cb["vmdl_z_max"] = metrics.vmdl_z_max
        cb["unscaled_crown_z"] = crown
        cb["new_scale"] = new_sc
        cb["world_z"] = world_z
        cb["world_xy"] = wxy
        cb["body_vis_r"] = round(core_torso_r + (2.0 if core_torso_r < 95.0 else 0.0), 1)
        if "health_bar_offset" in cb:
            cb["health_bar_offset"] = max(130, min(900, int(round(world_z + 37.0))))

    def _sync_unit_combat_geometry(
        self,
        uid: str,
        category: str,
        rec: dict[str, Any],
        loadout: NormalizedLoadout,
        *,
        prev_hero_npc: str,
        converted_eb001: bool = False,
    ) -> list[str]:
        """Recompute wargame scale/hull/attack metrics onto `rec['combat']`."""
        targets: list[dict[str, Any]] = []
        if isinstance(rec.get("combat"), dict):
            targets.append(rec["combat"])
        elif "new_scale" in rec or "set_hull_radius_arg" in rec:
            targets.append(rec)
        if not targets:
            cb_new: dict[str, Any] = {}
            rec["combat"] = cb_new
            targets.append(cb_new)

        cb0 = targets[0]
        eff_rig, eff_w, _ = (
            split_tiny_body_and_weapon(loadout.rig_model, loadout.wearable_models, ensure_default_tree=True)
            if is_tiny_rig(loadout.hero_npc, loadout.rig_model)
            else (loadout.rig_model, list(loadout.wearable_models), [])
        )

        rig_m = self.inspector.inspect_idle_wargame_metrics(eff_rig)
        s5_ref = self.s5_combat_by_hero.get(loadout.hero_npc)
        base_rig_crown = max(60.0, rig_m.unscaled_crown_z)
        slot_by_mdl: dict[str, str] = {}
        for row_ed in self.econ_itemdefs:
            if row_ed.get("record_type") != "mp_to_items":
                continue
            mdl_ed = str(row_ed.get("model") or "").strip()
            if not mdl_ed:
                continue
            picked_sl = ""
            for it_ed in row_ed.get("items") or []:
                if isinstance(it_ed, dict):
                    sl_ed = str(it_ed.get("slot") or "").strip().lower()
                    if sl_ed:
                        picked_sl = sl_ed
                        break
            slot_by_mdl[mdl_ed] = picked_sl

        eff_crown_z = base_rig_crown
        for wm in eff_w:
            w_m = self.inspector.inspect_idle_wargame_metrics(wm)
            raw_slot = slot_by_mdl.get(wm) or slot_by_mdl.get(render_model(wm)) or ""
            if is_crown_contributing_wearable(wm, raw_slot):
                w_idle_z = w_m.vmdl_z_max + rig_m.idle_root_dz
                if w_idle_z <= base_rig_crown + 72.0:
                    eff_crown_z = max(eff_crown_z, w_idle_z)

        unscaled_crown_z = round(eff_crown_z, 2)

        if category == "EB":
            target_world_z = 451.5
        elif category in ("AC", "EC"):
            target_world_z = 118.0
        elif category == "CM":
            cur_wz = float(cb0.get("world_z") or 180.0)
            target_world_z = cur_wz if 110.0 <= cur_wz <= 290.0 else 180.0
        else:
            if loadout.hero_npc == prev_hero_npc and 105.0 <= float(cb0.get("world_z") or 0.0) <= 260.0:
                target_world_z = float(cb0["world_z"])
            elif s4b_list := self.s4b_wz_by_hero.get(loadout.hero_npc):
                s_sorted = sorted(s4b_list)
                target_world_z = round(s_sorted[len(s_sorted) // 2], 1)
            elif s5_ref and s5_ref.get("world_z"):
                target_world_z = round(max(132.0, min(220.0, float(s5_ref["world_z"]) * 0.895)), 1)
            else:
                target_world_z = 160.0

        new_scale = round(max(0.25, min(4.0, target_world_z / max(60.0, unscaled_crown_z))), 3)
        world_z = round(max(32.0, new_scale * unscaled_crown_z), 1)
        world_xy = round(max(44.0, rig_m.unscaled_wingspan_xy * new_scale), 1)
        core_torso_r = round(max(16.0, rig_m.unscaled_core_torso_r * new_scale), 1)
        body_vis_r = round(core_torso_r + (5.0 if eff_w else (2.0 if core_torso_r < 95.0 else 0.0)), 1)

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

        hbar = max(130, min(900, int(round(world_z + 37.0))))

        for cb in targets:
            cb["npc_name"] = f"npc_ot_u_{uid.lower()}"
            if category in ("AC", "EC") and cb.get("wargame_tier") != "S4-A":
                cb.update({
                    "wargame_tier": "S4-A",
                    "tier_int": 1,
                    "bounds_hull_name": "DOTA_HULL_SIZE_HUGE",
                    "collision_padding": 0.0,
                    "set_hull_radius_arg": 19.0,
                    "effective_padded_hull_radius": 19.0,
                    "ring_radius": 34,
                    "loco": "COMPACT",
                    "fly_z": 0,
                    "sep_radius": 0,
                    "air_intrinsic": "",
                    "should_do_fly_height_visual": 0,
                    "pathfinding_search_depth_scale": 0.35,
                    "move_speed": 310,
                    "turn_rate": 0.58,
                })
            if converted_eb001:
                cb["ring_radius"] = 109
                cb["set_hull_radius_arg"] = 54.0
                cb["effective_padded_hull_radius"] = 54.0
                cb["loco"] = "COLOSSAL"

            set_hull = float(cb.get("set_hull_radius_arg") or (54.0 if category == "EB" else (19.0 if category in ("AC", "EC") else 24.0)))
            loco = str(cb.get("loco") or "COMPACT")
            is_air = (loco == "AIR") or (int(cb.get("fly_z") or 0) > 0)
            cb["model"] = render_model(eff_rig)
            cb["vmdl_z_min"] = rig_m.vmdl_z_min
            cb["vmdl_z_max"] = rig_m.vmdl_z_max
            cb["unscaled_crown_z"] = unscaled_crown_z
            cb["new_scale"] = new_scale
            cb["world_z"] = world_z
            cb["world_xy"] = world_xy
            cb["body_vis_r"] = body_vis_r
            cb["proj_collision_size"] = (
                max(22, min(38, int(round(17.0 + 0.29 * core_torso_r))))
                if is_air
                else max(20, min(68, int(round(0.75 * set_hull + 0.165 * core_torso_r + 4.0))))
            )
            cb["health_bar_offset"] = hbar
            cb["attack_cap"] = atk_cap
            cb["attack_range"] = int(atk_rng)
            cb["projectile_model"] = proj_vpcf if is_ranged else ""
            cb["projectile_speed"] = int(proj_spd if is_ranged else 1100)

        self._upsert_unit_scale_ref(uid, new_scale)

        models_to_sync = [eff_rig, *eff_w]
        if loadout.hero_npc == "npc_dota_hero_night_stalker":
            if self.inspector.model_exists(NS_NIGHT_MODEL):
                models_to_sync.append(NS_NIGHT_MODEL)
            for nwm in resolve_ns_night_wearables(eff_w):
                if self.inspector.model_exists(nwm):
                    models_to_sync.append(nwm)
        return models_to_sync

    def _sync_vpk_metadata_tables(self, uid: str, loadout: NormalizedLoadout, models_to_sync: list[str]) -> None:
        """Sync newly referenced `.vmdl` and econ items into `_vpk_cache/*.jsonl`."""
        mg_by_model = {str(r["model"]): r for r in self.meshgroups}
        embedded_by_model = {
            str(r["model"]): r for r in self.econ_vfx if r.get("record_type") == "vmdl_embedded_vpcfs"
        }
        bbox_by_model = {str(r.get("model")): r for r in self.vmdl_bboxes_rows if r.get("model")}

        for raw_mdl in models_to_sync:
            mdl = raw_mdl.strip().lstrip("/")
            if not mdl or not self.inspector.model_exists(mdl):
                continue
            meta: ModelVpkMeta = self.inspector.inspect(mdl)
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
                self.dirty_paths.add(self.meshgroups_path)

            if meta.embedded_vpcfs and mdl not in embedded_by_model:
                new_ev_row = {"record_type": "vmdl_embedded_vpcfs", "model": mdl, "vpcfs": meta.embedded_vpcfs}
                self.econ_vfx.append(new_ev_row)
                embedded_by_model[mdl] = new_ev_row
                self.dirty_paths.add(self.econ_vfx_path)

            rmdl = render_model(mdl)
            existing_bb = bbox_by_model.get(rmdl)
            if existing_bb is None or "unscaled_core_torso_r" not in existing_bb:
                metrics = self.inspector.inspect_idle_wargame_metrics(mdl)
                new_bb = metrics.to_bbox_dict(model_override=rmdl)
                if existing_bb is None:
                    self.vmdl_bboxes_rows.append(new_bb)
                    bbox_by_model[rmdl] = new_bb
                else:
                    existing_bb.update(new_bb)
                self.dirty_paths.add(self.vmdl_bboxes_path)

        mp_rows_by_model = {
            str(r["model"]): r for r in self.econ_itemdefs if r.get("record_type") == "mp_to_items"
        }
        bg_vis_by_model = {
            str(r["model"]): r for r in self.econ_itemdefs if r.get("record_type") == "wearable_bg_vis"
        }
        item_vfx_by_def = {
            str(r["def_id"]): r for r in self.econ_vfx if r.get("record_type") == "item_vfx"
        }
        act_mod_models = {str(r.get("model") or "").lower() for r in self.wearable_act_mods_rows}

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
            used_heroes = (
                [_base_key(hk) for hk, hv in (iv.get("used_by_heroes") or {}).items() if str(hv) == "1"]
                if isinstance(iv.get("used_by_heroes"), dict)
                else ([loadout.hero_npc] if loadout.hero_npc else [])
            )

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
            p_comb: list[list[str]] = []
            p_snap: list[list[str]] = []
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
                elif am_t == "particle_combined":
                    as_p = str(vv.get("asset", "") or "").strip()
                    md_p = str(vv.get("modifier", "") or "").strip()
                    if as_p and md_p:
                        p_comb.append([as_p, md_p, am_st])
                elif am_t == "particle_snapshot":
                    as_p = str(vv.get("asset", "") or "").strip()
                    md_p = str(vv.get("modifier", "") or "").strip()
                    if as_p and md_p:
                        p_snap.append([as_p, md_p, am_st])
                elif am_t == "entity_model":
                    md_e = str(vv.get("modifier", "") or "").strip()
                    if md_e and md_e not in entity_models:
                        entity_models.append(md_e)

            for mp_path in cand_mps:
                row_mp = mp_rows_by_model.get(mp_path)
                item_meta = {
                    "def_id": int(def_id_i),
                    "prefab": prefab,
                    "slot": slot,
                    "heroes": used_heroes,
                    "arc_to_style": arc_to_style,
                }
                if row_mp is None:
                    row_mp = {"record_type": "mp_to_items", "model": mp_path, "items": [item_meta]}
                    self.econ_itemdefs.append(row_mp)
                    mp_rows_by_model[mp_path] = row_mp
                    self.mp_to_items_index[mp_path] = row_mp["items"]
                    self.dirty_paths.add(self.econ_itemdefs_path)
                elif not any(int(it.get("def_id", -1)) == int(def_id_i) for it in row_mp.get("items", [])):
                    row_mp.setdefault("items", []).append(item_meta)
                    self.dirty_paths.add(self.econ_itemdefs_path)

                if bg_rules_for_item and mp_path not in bg_vis_by_model:
                    new_bg_row = {"record_type": "wearable_bg_vis", "model": mp_path, "rules": bg_rules_for_item}
                    self.econ_itemdefs.append(new_bg_row)
                    bg_vis_by_model[mp_path] = new_bg_row
                    self.dirty_paths.add(self.econ_itemdefs_path)

                if act_mods_for_item and mp_path.lower() not in act_mod_models:
                    self.wearable_act_mods_rows.append({"model": mp_path, "act_mods": list(act_mods_for_item)})
                    act_mod_models.add(mp_path.lower())
                    self.dirty_paths.add(self.wearable_act_mods_path)

            if ds in item_vfx_by_def:
                existing_iv = item_vfx_by_def[ds]
                if p_comb and existing_iv.get("p_comb") != p_comb:
                    existing_iv["p_comb"] = p_comb
                    self.dirty_paths.add(self.econ_vfx_path)
                if p_snap and existing_iv.get("p_snap") != p_snap:
                    existing_iv["p_snap"] = p_snap
                    self.dirty_paths.add(self.econ_vfx_path)
            elif p_create or p_repl or p_comb or p_snap or attached_ps:
                new_iv_row: dict[str, Any] = {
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
                if p_comb:
                    new_iv_row["p_comb"] = p_comb
                if p_snap:
                    new_iv_row["p_snap"] = p_snap
                self.econ_vfx.append(new_iv_row)
                item_vfx_by_def[ds] = new_iv_row
                self.dirty_paths.add(self.econ_vfx_path)

    def apply_mutations_in_memory(self, planned: list[PlannedMutation]) -> None:
        unit_file_by_cat = {
            "CM": "commanders.jsonl",
            "AH": "troops.jsonl",
            "EH": "troops.jsonl",
            "EB": "units_bosses.jsonl",
            "AC": "units_creeps.jsonl",
            "EC": "units_creeps.jsonl",
        }

        for pm in planned:
            ld = pm.loadout
            uid = pm.target_uid
            cat = pm.category
            rec = self.unit_rec_by_uid[uid]
            prev_ld = extract_unit_loadout(rec)
            prev_hero = prev_ld["base_npc"]
            was_creature_boss = cat == "EB" and rec.get("unit_kind") == "CREATURE_BOSS"
            was_pure_creep = cat in ("AC", "EC") and rec.get("unit_kind") != "HERO_CREEP_UNIT"
            same_hero = (not was_creature_boss) and (not was_pure_creep) and (ld.hero_npc == prev_hero)

            prev_cb = _get_combat_view(rec)
            was_ranged = "RANGED" in str(prev_cb.get("attack_cap", ""))

            # Sync VPK tables first so `mp_to_items_index` includes any newly discovered item_defs
            sync_mdls = self._sync_unit_combat_geometry(
                uid, cat, rec, ld, prev_hero_npc=prev_hero, converted_eb001=was_creature_boss
            )
            sum_mdls = self._update_summons_if_matched(
                rec.get("bound_summons") or [], ld, same_hero=same_hero or cat == "CM", owner_uid=uid
            )
            self._sync_vpk_metadata_tables(uid, ld, sync_mdls + sum_mdls)

            # Build & apply unified `rec["loadout"]` across ALL 4 unit categories via 1 mutator
            canonical_ld = build_unit_loadout_dict(
                ld, mp_to_items=self.mp_to_items_index, ambient_vfx=prev_ld["ambient_vfx"]
            )
            eff_skin_en = f"{ld.hero_en} — {ld.skin_name_en}"[:64] if cat == "EB" else ld.skin_name_en
            apply_loadout_to_unit_record(rec, canonical_ld, skin_name_en=eff_skin_en)

            now_cb = _get_combat_view(rec)
            now_ranged = "RANGED" in str(now_cb.get("attack_cap", ""))

            # Update localized metadata & melee<->ranged card stats where applicable
            if was_creature_boss or "source_hero_zh" in rec:
                rec["source_hero_zh"] = ld.hero_zh
            if was_creature_boss or "source_hero_en" in rec:
                rec["source_hero_en"] = ld.hero_en
            if cat == "EB" and not same_hero:
                hero_short = ld.hero_npc.replace("npc_dota_hero_", "", 1)
                rec["unit_id"] = f"boss_{uid.lower()}_{hero_short}"
            if "source_name_zh" in rec:
                rec["source_name_zh"] = ld.hero_zh
            if "source_name_en" in rec:
                rec["source_name_en"] = ld.hero_en
            if "unit_title_zh" in rec:
                rec["unit_title_zh"] = f"{ld.hero_zh}·{ld.skin_name_zh}"[:36]
            if "unit_title_en" in rec:
                rec["unit_title_en"] = f"{ld.hero_en} — {ld.skin_name_en}"[:64]
            if "bundle_def_id" in rec:
                rec["bundle_def_id"] = ld.bundle_def_id if ld.bundle_def_id is not None else ""

            if cat in ("AC", "EC"):
                if "ranged" in rec:
                    rec["ranged"] = now_ranged
                if "tactical_role" in rec:
                    rec["tactical_role"] = "RANGED" if now_ranged else "MELEE"
                if "notint" in rec:
                    rec["notint"] = cat == "AC"

            if cat in ("AH", "EH"):
                tr, cap = self.troop_cap_by_uid[uid]
                if tr is not rec:
                    if "skin_name_zh" in tr:
                        tr["skin_name_zh"] = ld.skin_name_zh
                    if "skin_name_en" in tr:
                        tr["skin_name_en"] = ld.skin_name_en
                    if "source_hero_npc" in tr:
                        tr["source_hero_npc"] = ld.hero_npc
                    if "source_hero_zh" in tr:
                        tr["source_hero_zh"] = ld.hero_zh
                    if "source_hero_en" in tr:
                        tr["source_hero_en"] = ld.hero_en
                if not same_hero:
                    taken_cap_ids = {
                        str(t.get("captain_unit_id") or t.get("unit_id") or "")
                        for t in self.troops
                        if t is not tr
                    }
                    new_cap_id = _build_captain_unit_id(uid, ld, taken_cap_ids)
                    if "captain_unit_id" in tr:
                        tr["captain_unit_id"] = new_cap_id
                    if "unit_id" in cap:
                        cap["unit_id"] = new_cap_id
                    new_tr_zh, new_tr_en = _format_troop_names(tr, ld)
                    if "troop_name_zh" in tr:
                        tr["troop_name_zh"] = new_tr_zh
                    if "troop_name_en" in tr:
                        tr["troop_name_en"] = new_tr_en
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
                        cap["stats"]["attack_range"] = int(now_cb["attack_range"])

            if cat != "CM":
                prefer_cap = cat in ("AH", "EH", "EB")
                rec["short_name_zh"] = sanitize_short_cjk(
                    ld.skin_name_zh,
                    ld.hero_zh,
                    str(rec.get("short_name_zh") or ""),
                    same_hero=same_hero,
                    prefer_captain_suffix=prefer_cap,
                )
                if cat in ("AH", "EH"):
                    tr, _cap = self.troop_cap_by_uid[uid]
                    if "troop_short_zh" in tr:
                        tr["troop_short_zh"] = sanitize_short_cjk(
                            ld.skin_name_zh,
                            ld.hero_zh,
                            str(tr.get("troop_short_zh") or ""),
                            same_hero=same_hero,
                            prefer_captain_suffix=(cat == "EH"),
                        )

            self.dirty_paths.add(self.units_dir / unit_file_by_cat[cat])

    def serialize_dirty_files(self) -> dict[Path, str]:
        serializers: dict[Path, Any] = {
            self.units_dir / "commanders.jsonl": lambda: serialize_jsonl(self.commanders),
            self.units_dir / "troops.jsonl": lambda: serialize_jsonl(self.troops),
            self.units_dir / "units_bosses.jsonl": lambda: serialize_jsonl(self.bosses),
            self.units_dir / "units_creeps.jsonl": lambda: serialize_jsonl(self.creeps),
            self.units_dir / "units_constructs.jsonl": lambda: serialize_jsonl(self.constructs),
            self.meshgroups_path: lambda: serialize_jsonl(self.meshgroups),
            self.econ_itemdefs_path: lambda: serialize_jsonl(self.econ_itemdefs),
            self.econ_vfx_path: lambda: serialize_jsonl(self.econ_vfx),
            self.wearable_act_mods_path: lambda: serialize_jsonl(self.wearable_act_mods_rows),
            self.vmdl_bboxes_path: lambda: serialize_jsonl(self.vmdl_bboxes_rows),
        }
        return {p: serializers[p]() for p in sorted(self.dirty_paths) if p in serializers}


class LiveSkinchangerValidator:
    """Real-time Hero Demo skinset duplication & wearable-overlap validator (`./arcade demo-logger`).

    Validates each newly settled Hero Demo loadout against `data/units/` AND previously accepted
    loadouts in the current session before `HeroDemoLoadoutRecorder` commits it, allowing
    overlapping/duplicate sets to be reported and cleared immediately while Dota 2 stays open.
    """

    def __init__(
        self,
        *,
        units_dir: Path | None = None,
        game_dir: Path | None = None,
        mode: str = "auto",
        uids: list[str] | None = None,
        existing_jsonl: Path | None = None,
    ) -> None:
        if mode not in ("auto", "pair"):
            raise SkinchangerValidationError(f"Invalid mode {mode!r}; expected 'auto' or 'pair'.")
        if mode == "auto" and uids:
            raise SkinchangerValidationError("--uids can only be used with --mode pair (not --mode auto).")

        eff_units_dir = (units_dir or DEFAULT_UNITS_DIR).expanduser().resolve()
        self.ws = SkinchangerWorkspace(eff_units_dir, game_dir=game_dir)
        self.mode = mode
        self.pair_targets: list[str | None] | None = None
        self.scheduled_uids: set[str] = set()

        if mode == "pair" and uids is not None:
            tokens = parse_pair_tokens(uids)
            if not tokens:
                raise SkinchangerValidationError("--uids requires at least 1 target token.")
            resolved_targets: list[str | None] = []
            seen_uids: set[str] = set()
            upfront_creeps: set[str] = set()
            for tok in tokens:
                if tok.upper() in ("-", "SKIP"):
                    resolved_targets.append(None)
                    continue
                uid = self.ws.resolve_target_uid(tok)
                if uid in seen_uids:
                    raise SkinchangerValidationError(f"Duplicate target UID {uid} in --mode pair assignment.")
                seen_uids.add(uid)
                if uid.startswith("EC"):
                    cr = self.ws.creep_by_uid[uid]
                    g_role = str(cr.get("gauntlet_role") or "").strip()
                    if g_role:
                        raise SkinchangerValidationError(
                            f"[{uid}] Cannot convert Enemy Creep {uid} ({cr.get('creep_skin_id')}): "
                            f"reserved for neutral gauntlet_role={g_role!r} (SWARM/BRUISER/SHAMAN/ANCIENT)."
                        )
                    upfront_creeps.add(uid)
                elif uid.startswith("AC"):
                    upfront_creeps.add(uid)
                resolved_targets.append(uid)

            creep_err = self.ws._check_creep_pool_minimums(upfront_creeps)
            if creep_err:
                raise SkinchangerValidationError(creep_err)

            self.pair_targets = resolved_targets
            self.scheduled_uids = seen_uids

        # Pre-index on-disk signatures & non-default wearables for untargeted `--mode pair`
        self._disk_sigs_by_key: dict[tuple[str, str, str, frozenset[tuple[str, int | str]]], list[str]] = {}
        self._disk_mdls_by_hero: dict[str, dict[str, list[str]]] = {}
        for u_chk, rec_chk in sorted(self.ws.unit_rec_by_uid.items()):
            if u_chk.startswith(("AC", "EC")) and rec_chk.get("unit_kind") != "HERO_CREEP_UNIT":
                continue
            if u_chk.startswith("EB") and rec_chk.get("unit_kind") == "CREATURE_BOSS":
                continue
            lo_chk = extract_unit_loadout(rec_chk)
            if not lo_chk["base_npc"].startswith("npc_dota_hero_"):
                continue
            sig = compute_canonical_skinset_signature(lo_chk, mp_to_items=self.ws.mp_to_items_index)
            self._disk_sigs_by_key.setdefault(sig, []).append(u_chk)
            for wm_lc in extract_non_default_wearable_models(lo_chk, mp_to_items=self.ws.mp_to_items_index):
                self._disk_mdls_by_hero.setdefault(sig[0], {}).setdefault(wm_lc, []).append(u_chk)

        self.accepted_loadouts: list[NormalizedLoadout] = []
        self.preloaded_hashes: set[str] = set()

        if existing_jsonl is not None and existing_jsonl.is_file() and existing_jsonl.stat().st_size > 0:
            raw_rows = load_jsonl(existing_jsonl)
            for idx, r_obj in enumerate(raw_rows, start=1):
                if isinstance(r_obj, dict) and r_obj.get("loadout_hash"):
                    self.preloaded_hashes.add(str(r_obj["loadout_hash"]))
                ld_pre = normalize_demo_loadout_row(r_obj, idx, source_label=str(existing_jsonl))
                res = self._validate_normalized(ld_pre)
                if not res.ok:
                    raise SkinchangerValidationError(
                        f"Existing --append file {existing_jsonl} failed validation at {res.slot_label}:\n"
                        + "\n[skinchanger] ERROR: ".join(res.errors)
                    )

    @property
    def accepted_count(self) -> int:
        return len(self.accepted_loadouts)

    @property
    def target_total(self) -> int | None:
        return len(self.pair_targets) if self.pair_targets is not None else None

    def describe_startup_banner(self) -> list[str]:
        if self.pair_targets is not None:
            total = len(self.pair_targets)
            lines = [f"[demo-logger] Real-time duplication guard active ({total} --uids target(s)):"]
            for idx, tgt in enumerate(self.pair_targets, start=1):
                done_tag = " [pre-loaded via --append]" if idx <= len(self.accepted_loadouts) else ""
                if tgt is None:
                    lines.append(f"                #{idx}/{total} -> SKIP{done_tag}")
                else:
                    lines.append(f"                #{idx}/{total} -> {tgt:5s} : {self.ws._describe_existing_target(tgt)}{done_tag}")
            return lines
        if self.mode == "auto":
            return [
                "[demo-logger] Real-time duplication guard active (mode=auto: 1st->CM*, 2nd->AH*/EH*[0], 3rd+->EH*; auto-clears overlaps)."
            ]
        return [
            "[demo-logger] Real-time duplication guard active (mode=pair interactive: auto-clears full-set duplicates; pass --uids for per-UID wearable overlap guard)."
        ]

    def _format_next_pair_hint(self) -> str:
        assert self.pair_targets is not None
        total = len(self.pair_targets)
        done = len(self.accepted_loadouts)
        if done >= total:
            uid_list = ", ".join(t or "SKIP" for t in self.pair_targets)
            return f"✓ All {total}/{total} target loadout(s) recorded cleanly ({uid_list}) — quit Dota 2 when ready to apply & build!"
        nxt_idx = done + 1
        nxt_uid = self.pair_targets[done]
        if nxt_uid is None:
            return f"Next up: Loadout #{nxt_idx}/{total} -> SKIP"
        return f"Next up: Loadout #{nxt_idx}/{total} -> {nxt_uid} ({self.ws._describe_existing_target(nxt_uid)})"

    def _format_retry_pair_hint(self, seq_no: int, tgt_uid: str | None) -> str:
        assert self.pair_targets is not None
        total = len(self.pair_targets)
        if tgt_uid is None:
            return f"Still waiting for Loadout #{seq_no}/{total} -> SKIP"
        return f"Still waiting for Loadout #{seq_no}/{total} -> {tgt_uid} ({self.ws._describe_existing_target(tgt_uid)})"

    def validate_and_commit_row(self, raw_rec: dict[str, Any]) -> LiveLoadoutCheckResult:
        seq_no = len(self.accepted_loadouts) + 1
        try:
            cand_ld = normalize_demo_loadout_row(raw_rec, seq_no, source_label="<live Hero Demo>")
        except SkinchangerValidationError as exc:
            return LiveLoadoutCheckResult(
                ok=False,
                slot_label=f"#{seq_no}",
                target_uid=None,
                errors=[str(exc)],
                warnings=[],
                overlaps_by_model={},
                next_hint=f"Still waiting for valid Loadout #{seq_no}.",
            )
        return self._validate_normalized(cand_ld)

    def _validate_normalized(self, cand_ld: NormalizedLoadout) -> LiveLoadoutCheckResult:
        seq_no = len(self.accepted_loadouts) + 1

        # Case 1: `--mode pair --uids ...` (exact target UID known for every slot)
        if self.mode == "pair" and self.pair_targets is not None:
            total = len(self.pair_targets)
            if seq_no > total:
                uid_labels = [t or "SKIP" for t in self.pair_targets]
                return LiveLoadoutCheckResult(
                    ok=False,
                    slot_label=f"#{seq_no}/{total} (extra)",
                    target_uid=None,
                    errors=[
                        f"All {total} --uids target(s) {uid_labels} already have valid loadouts (#1..#{total}); "
                        f"cleared extra Loadout #{seq_no} so --uids count stays {total}/{total} (quit Dota 2 to apply)."
                    ],
                    warnings=[],
                    overlaps_by_model={},
                    next_hint=self._format_next_pair_hint(),
                )

            tgt_uid = self.pair_targets[seq_no - 1]
            if tgt_uid is None:
                mp_lookup = self.ws._effective_mp_to_items([cand_ld])
                cand_dict = build_unit_loadout_dict(cand_ld, mp_to_items=mp_lookup)
                try:
                    validate_unit_loadout(cand_dict, require_hero_npc=True, inspector=self.ws.inspector)
                except (ValueError, SkinchangerValidationError) as exc:
                    return LiveLoadoutCheckResult(
                        ok=False,
                        slot_label=f"#{seq_no}/{total} -> SKIP",
                        target_uid=None,
                        errors=[f"[SKIP #{seq_no}] {exc}"],
                        warnings=[],
                        overlaps_by_model={},
                        next_hint=self._format_retry_pair_hint(seq_no, None),
                    )
                self.accepted_loadouts.append(cand_ld)
                return LiveLoadoutCheckResult(
                    ok=True,
                    slot_label=f"#{seq_no}/{total} -> SKIP",
                    target_uid=None,
                    errors=[],
                    warnings=[],
                    overlaps_by_model={},
                    next_hint=self._format_next_pair_hint(),
                )

            planned_so_far: list[PlannedMutation] = []
            for prev_ld, prev_tgt in zip(self.accepted_loadouts, self.pair_targets[: seq_no - 1]):
                if prev_tgt is None:
                    continue
                planned_so_far.append(
                    PlannedMutation(
                        loadout=prev_ld,
                        target_uid=prev_tgt,
                        category=self.ws._category_of_uid(prev_tgt),
                        prev_summary=self.ws._describe_existing_target(prev_tgt),
                        new_summary=f"{prev_ld.hero_npc} ({prev_ld.hero_zh} · {prev_ld.skin_name_zh})",
                    )
                )
            planned_so_far.append(
                PlannedMutation(
                    loadout=cand_ld,
                    target_uid=tgt_uid,
                    category=self.ws._category_of_uid(tgt_uid),
                    prev_summary=self.ws._describe_existing_target(tgt_uid),
                    new_summary=f"{cand_ld.hero_npc} ({cand_ld.hero_zh} · {cand_ld.skin_name_zh})",
                )
            )
            report = self.ws.check_planned_mutations(
                planned_so_far,
                pending_future_uids=self.scheduled_uids,
                focus_uid=tgt_uid,
            )
            if report.errors:
                return LiveLoadoutCheckResult(
                    ok=False,
                    slot_label=f"#{seq_no}/{total} -> {tgt_uid}",
                    target_uid=tgt_uid,
                    errors=report.errors,
                    warnings=[],
                    overlaps_by_model=report.overlaps_by_model,
                    next_hint=self._format_retry_pair_hint(seq_no, tgt_uid),
                )

            self.accepted_loadouts.append(cand_ld)
            return LiveLoadoutCheckResult(
                ok=True,
                slot_label=f"#{seq_no}/{total} -> {tgt_uid}",
                target_uid=tgt_uid,
                errors=[],
                warnings=[],
                overlaps_by_model={},
                next_hint=self._format_next_pair_hint(),
            )

        # Case 2: `--mode auto` (1st->CM*, 2nd->AH*/EH*[0], 3rd+->remaining EH*)
        if self.mode == "auto":
            trial_list = [*self.accepted_loadouts, cand_ld]
            try:
                planned_auto = self.ws._build_auto_assignments(trial_list)
            except SkinchangerValidationError as exc:
                return LiveLoadoutCheckResult(
                    ok=False,
                    slot_label=f"#{seq_no}",
                    target_uid=None,
                    errors=[str(exc)],
                    warnings=[],
                    overlaps_by_model={},
                    next_hint=f"Choose a hero with an unassigned auto-mode slot or customize a non-duplicating skinset (Loadout #{seq_no}).",
                )

            tgt_uid = planned_auto[-1].target_uid
            report = self.ws.check_planned_mutations(planned_auto, focus_uid=tgt_uid)
            if report.errors:
                return LiveLoadoutCheckResult(
                    ok=False,
                    slot_label=f"#{seq_no} -> {tgt_uid}",
                    target_uid=tgt_uid,
                    errors=report.errors,
                    warnings=[],
                    overlaps_by_model=report.overlaps_by_model,
                    next_hint=f"Still waiting for a non-duplicating skinset for {tgt_uid} ({self.ws._describe_existing_target(tgt_uid)}).",
                )

            self.accepted_loadouts.append(cand_ld)
            return LiveLoadoutCheckResult(
                ok=True,
                slot_label=f"#{seq_no} -> {tgt_uid}",
                target_uid=tgt_uid,
                errors=[],
                warnings=[],
                overlaps_by_model={},
                next_hint=f"Mapped #{seq_no} -> {tgt_uid} ({len(self.accepted_loadouts)} valid loadout(s) ready).",
            )

        # Case 3: `--mode pair` without `--uids` (interactive post-quit pairing)
        mp_lookup = self.ws._effective_mp_to_items([*self.accepted_loadouts, cand_ld])
        if cand_ld.hero_npc not in self.ws.cmd_by_hero:
            return LiveLoadoutCheckResult(
                ok=False,
                slot_label=f"#{seq_no}",
                target_uid=None,
                errors=[f"Unknown Dota 2 hero_npc={cand_ld.hero_npc!r} on loadout #{seq_no}."],
                warnings=[],
                overlaps_by_model={},
                next_hint=f"Still waiting for Loadout #{seq_no}.",
            )
        cand_dict = build_unit_loadout_dict(cand_ld, mp_to_items=mp_lookup)
        try:
            validate_unit_loadout(cand_dict, require_hero_npc=True, inspector=self.ws.inspector)
        except (ValueError, SkinchangerValidationError) as exc:
            return LiveLoadoutCheckResult(
                ok=False,
                slot_label=f"#{seq_no}",
                target_uid=None,
                errors=[f"[Loadout #{seq_no}] {exc}"],
                warnings=[],
                overlaps_by_model={},
                next_hint=f"Still waiting for Loadout #{seq_no}.",
            )

        cand_sig = compute_canonical_skinset_signature(cand_dict, mp_to_items=mp_lookup)
        bnpc = cand_sig[0]
        for prev_ld in self.accepted_loadouts:
            if prev_ld.hero_npc != bnpc:
                continue
            prev_dict = build_unit_loadout_dict(prev_ld, mp_to_items=mp_lookup)
            if compute_canonical_skinset_signature(prev_dict, mp_to_items=mp_lookup) == cand_sig:
                return LiveLoadoutCheckResult(
                    ok=False,
                    slot_label=f"#{seq_no}",
                    target_uid=None,
                    errors=[
                        f"Duplicate canonical skinset signature on {bnpc} between Session Loadout #{prev_ld.index} "
                        f"and Loadout #{seq_no}: rig={cand_sig[1]!r}, mg={cand_sig[2]!r}, wearables={sorted(cand_sig[3])}."
                    ],
                    warnings=[],
                    overlaps_by_model={},
                    next_hint=f"Still waiting for a distinct skinset for Loadout #{seq_no}.",
                )

        disk_sig_owners = self._disk_sigs_by_key.get(cand_sig, [])
        if disk_sig_owners and not (bnpc in ZERO_VPK_COSMETIC_HEROES and not cand_sig[3]):
            return LiveLoadoutCheckResult(
                ok=False,
                slot_label=f"#{seq_no}",
                target_uid=None,
                errors=[
                    f"Duplicate canonical skinset signature on {bnpc}: identical skinset is already used by "
                    f"{disk_sig_owners} (rig={cand_sig[1]!r}, mg={cand_sig[2]!r}, wearables={sorted(cand_sig[3])})."
                ],
                warnings=[],
                overlaps_by_model={},
                next_hint=f"Still waiting for a non-duplicating skinset for Loadout #{seq_no}.",
            )

        warnings: list[str] = []
        w_cand = extract_non_default_wearable_models(cand_dict, mp_to_items=mp_lookup)
        session_mdls: dict[str, list[str]] = {}
        for prev_ld in self.accepted_loadouts:
            if prev_ld.hero_npc != bnpc:
                continue
            prev_dict = build_unit_loadout_dict(prev_ld, mp_to_items=mp_lookup)
            for wm_p in extract_non_default_wearable_models(prev_dict, mp_to_items=mp_lookup):
                session_mdls.setdefault(wm_p, []).append(f"Loadout#{prev_ld.index}")
        for wm_lc in sorted(w_cand):
            sharers = [
                *self._disk_mdls_by_hero.get(bnpc, {}).get(wm_lc, []),
                *session_mdls.get(wm_lc, []),
            ]
            if sharers:
                warnings.append(
                    f"Wearable overlap note on {bnpc}: non-default model {wm_lc!r} is currently used by {sharers} "
                    "(rejected if paired to EH*/EB* other than that unit; pass --uids to enforce exact target rules live)."
                )

        self.accepted_loadouts.append(cand_ld)
        return LiveLoadoutCheckResult(
            ok=True,
            slot_label=f"#{seq_no}",
            target_uid=None,
            errors=[],
            warnings=warnings,
            overlaps_by_model={},
            next_hint=f"{len(self.accepted_loadouts)} valid loadout(s) recorded.",
        )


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
    snap_rel_files = {p.relative_to(snap_units) for p in snap_units.rglob("*") if p.is_file()}
    for cur in list(units_dir.rglob("*")):
        if cur.is_file() and cur.relative_to(units_dir) not in snap_rel_files:
            cur.unlink(missing_ok=True)
    for rel in sorted(snap_rel_files):
        src = snap_units / rel
        dst = units_dir / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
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
                dst_path.parent.mkdir(parents=True, exist_ok=True)
                tmp_path = dst_path.with_name(f".{dst_path.name}.{os.getpid()}.tmp")
                tmp_path.write_text(content, encoding="utf-8")
                os.replace(tmp_path, dst_path)
            rel_names = [str(p.relative_to(eff_units_dir)) for p in serialized_files]
            print(
                f"[skinchanger] Atomically updated {len(serialized_files)} file(s) in {eff_units_dir}: {rel_names}",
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
