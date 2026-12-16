"""Shared constants, `EncounterData` container, and raw JSONL loaders for `scripts/encounters/`."""

from __future__ import annotations

from dataclasses import dataclass, field
import math
from pathlib import Path
import tomllib
from typing import Any

from codegen_common import load_json_object, load_jsonl, resolve_pct_vars
from tavern.item_catalog import item_definitions

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
ADDON_DIR_DEFAULT = SCRIPTS_DIR.parent

HERO_SLOTS_PER_ATTR = 40

REQUIRED_DHC_KINDS: tuple[str, ...] = (
    "CREEP_TIER_PROMOTION_RULES",
    "ELITE_CREEP_PROMOTION_RULES",
    "EC_PASSIVE_POOL_RULES",
    "EDICT_ROLL_BUDGET_RULES",
)
REQUIRED_STAT_PROFILES: tuple[str, ...] = ("REGULAR",)


@dataclass
class EncounterData:
    root: Path
    refs: dict[str, Any]
    edicts: dict[str, dict[str, Any]]
    edict_alias_map: dict[str, str]
    stat_profiles: dict[str, dict[str, Any]]
    starting_commander_level: int = 1

    # Raw JSONL lists for compile phase
    hero_tier_rows: list[dict[str, Any]] = field(default_factory=list)
    bg_rows: list[dict[str, Any]] = field(default_factory=list)
    cm_arch_rows: list[dict[str, Any]] = field(default_factory=list)

    # Compiled structures populated by `compile_all_encounters`
    hero_tiers: dict[int, dict[str, Any]] = field(default_factory=dict)
    dire_heart_and_creeps: dict[str, dict[str, Any]] = field(default_factory=dict)
    cm_archetype_builds: dict[str, dict[str, Any]] = field(default_factory=dict)
    cm_hero_archetypes: dict[str, str] = field(default_factory=dict)
    act_scalings: dict[str, dict[str, Any]] = field(default_factory=dict)
    act_bosses: dict[str, dict[str, Any]] = field(default_factory=dict)
    mirage_rules: dict[str, Any] = field(default_factory=dict)
    boss_combat_rules: dict[str, Any] = field(default_factory=dict)

    def norm_edict(self, eid: str, _ctx: str = "") -> str:
        return self.edict_alias_map.get(eid, eid)


def _require_num(
    row: dict[str, Any],
    key: str,
    ctx: str,
    *,
    integer: bool = False,
    low: float = -math.inf,
    high: float = math.inf,
    strict_low: bool = False,
) -> int | float:
    if key not in row:
        raise ValueError(f"{ctx}: missing required numeric field {key!r}")
    val = row[key]
    allowed = (int,) if integer else (int, float)
    if type(val) not in allowed or not math.isfinite(val):
        raise ValueError(f"{ctx}.{key}: expected finite {'integer' if integer else 'number'}, got {val!r}")
    if (val <= low if strict_low else val < low) or val > high:
        op = ">" if strict_low else ">="
        raise ValueError(f"{ctx}.{key}: expected {op} {low} and <= {high}, got {val!r}")
    return val


def _require_bool(row: dict[str, Any], key: str, ctx: str) -> bool:
    if key not in row or type(row[key]) is not bool:
        raise ValueError(f"{ctx}.{key}: expected explicit boolean, got {row.get(key)!r}")
    return row[key]


def _load_unit_reference_sets(units_dir: Path) -> dict[str, Any]:
    unit_uids: set[str] = set()
    commander_uids: set[str] = set()
    elite_tiers: dict[str, int] = {}
    universal_elite_uids: set[str] = set()
    bosses: dict[str, dict[str, Any]] = {}

    for row in load_jsonl(units_dir / "commanders.jsonl"):
        uid = str(row.get("uid", "")).strip()
        if not uid:
            raise ValueError("commanders.jsonl row missing non-empty uid")
        unit_uids.add(uid)
        commander_uids.add(uid)
        for bs in row.get("bound_summons") or []:
            suid = str(bs.get("summon_uid", "")).strip()
            if suid:
                unit_uids.add(suid)
    if not commander_uids:
        raise ValueError("commanders.jsonl must define at least one commander")

    for row in load_jsonl(units_dir / "units_creeps.jsonl"):
        uid = str(row.get("uid", "")).strip()
        if not uid:
            raise ValueError("units_creeps.jsonl row missing non-empty uid")
        unit_uids.add(uid)
        if uid.startswith("EC"):
            elite_tiers[uid] = row["unit_tier"]
            if str(row.get("universal_species") or "").strip():
                universal_elite_uids.add(uid)

    for row in load_jsonl(units_dir / "units_bosses.jsonl"):
        uid = str(row.get("uid", "")).strip()
        if not uid:
            raise ValueError("units_bosses.jsonl row missing non-empty uid")
        if uid in bosses or "stats" in row or "unit_tier" in row:
            raise ValueError(f"Duplicate boss or per-body tier/stats override on {uid}")
        bosses[uid] = row
        unit_uids.add(uid)
        for bs in row.get("bound_summons") or []:
            suid = str(bs.get("summon_uid", "")).strip()
            if suid:
                unit_uids.add(suid)

    construct_count = 0
    for row in load_jsonl(units_dir / "units_constructs.jsonl"):
        uid = str(row.get("uid", "")).strip()
        if not uid:
            raise ValueError("units_constructs.jsonl row missing non-empty uid")
        unit_uids.add(uid)
        construct_count += 1
    if construct_count == 0:
        raise ValueError("units_constructs.jsonl must define at least one construct")

    creep_base_passives: set[str] = {
        str(row["id"]).strip()
        for row in load_jsonl(units_dir / "ability_tuning.jsonl")
        if str(row.get("pool") or "") == "CREEP_BASE" and str(row.get("id") or "").strip()
    }

    purchases = item_definitions(units_dir.parent / "items")
    shop_items = {item.itemName for item in purchases if item.rarity is None}
    hist_items = {item.itemName: item.rarity for item in purchases if item.rarity is not None}

    return {
        "unit_uids": unit_uids,
        "bosses": bosses,
        "commander_uids": commander_uids,
        "elite_tiers": elite_tiers,
        "universal_elite_uids": universal_elite_uids,
        "creep_base_passives": creep_base_passives,
        "shop_items": shop_items,
        "hist_items": hist_items,
    }


def _load_starting_commander_level(data_dir: Path) -> int:
    bf_path = data_dir / "balance" / "body_forge.toml"
    with bf_path.open("rb") as stream:
        bf_doc = tomllib.load(stream)
    lvl = bf_doc.get("server", {}).get("startingCommanderLevel")
    if type(lvl) is not int or lvl < 1:
        raise ValueError(f"{bf_path}: [server].startingCommanderLevel must be a positive integer")
    return lvl


def load_encounter_datasets(root: Path) -> EncounterData:
    from tavern.encounter_units import normalize_boss_rows, normalize_encounter
    enc_dir = root / "data" / "encounters"
    units_dir = root / "data" / "units"

    refs = _load_unit_reference_sets(units_dir)
    starting_level = _load_starting_commander_level(root / "data")

    ae_rows = load_jsonl(enc_dir / "archetypes_and_edicts.jsonl")
    edicts: dict[str, dict[str, Any]] = {}
    edict_alias_map: dict[str, str] = {}
    stat_profiles: dict[str, dict[str, Any]] = {}
    for row in ae_rows:
        normalize_encounter(row)
        kind = row.get("kind")
        rid = str(row.get("id", "")).strip()
        if not rid:
            raise ValueError(f"archetypes_and_edicts.jsonl {kind!r} row missing non-empty id")
        if kind == "EDICT":
            if rid in edicts:
                raise ValueError(f"Duplicate EDICT {rid!r} in archetypes_and_edicts.jsonl")
            row = dict(row)
            if "scope" in row:
                raise ValueError(f"EDICT[{rid}] must not define legacy 'scope' field")
            enabled = _require_bool(row, "enabled", f"EDICT[{rid}]")
            weight = _require_num(row, "weight", f"EDICT[{rid}]", low=0)
            row["enabled"] = enabled
            row["weight"] = int(weight) if float(weight).is_integer() else float(weight)
            for str_k in ("name_zh", "summary_zh", "desc_zh", "icon", "texture", "modifier"):
                val_s = str(row.get(str_k) or "").strip()
                if not val_s:
                    raise ValueError(f"EDICT[{rid}] missing required {str_k}")
                row[str_k] = val_s
            counters = row.get("counters")
            if not isinstance(counters, list) or any(not isinstance(c, str) or not c.strip() for c in counters):
                raise ValueError(f"EDICT[{rid}] 'counters' must be a list of non-empty item IDs")
            edict_params = row.get("params")
            if not isinstance(edict_params, dict) or not edict_params:
                raise ValueError(f"EDICT[{rid}] requires a non-empty 'params' object")
            row["summary_zh"] = resolve_pct_vars(row["summary_zh"], edict_params, ctx_label=f"EDICT[{rid}].summary_zh")
            row["desc_zh"] = resolve_pct_vars(row["desc_zh"], edict_params, ctx_label=f"EDICT[{rid}]")
            edicts[rid] = row
            for al in row.get("aliases") or []:
                al_s = str(al).strip()
                if not al_s:
                    raise ValueError(f"EDICT[{rid}] contains empty alias")
                if al_s in edict_alias_map:
                    raise ValueError(f"Duplicate edict alias {al_s!r} on EDICT[{rid}]")
                edict_alias_map[al_s] = rid
        elif kind == "STAT_PROFILE":
            if rid not in REQUIRED_STAT_PROFILES or rid in stat_profiles:
                raise ValueError(f"Unexpected or duplicate STAT_PROFILE {rid}")
            _require_num(row, "hp_floor", f"STAT_PROFILE[{rid}]", low=0)
            _require_num(row, "atk_floor", f"STAT_PROFILE[{rid}]", low=0)
            _require_num(row, "atk_spread", f"STAT_PROFILE[{rid}]", low=0)
            _require_num(row, "hp_scale_mult", f"STAT_PROFILE[{rid}]", low=0, strict_low=True)
            _require_num(row, "atk_scale_mult", f"STAT_PROFILE[{rid}]", low=0, strict_low=True)
            _require_num(row, "armor_floor", f"STAT_PROFILE[{rid}]")
            _require_num(row, "mana_min", f"STAT_PROFILE[{rid}]", low=0)
            stat_profiles[rid] = row
        else:
            raise ValueError(f"Unknown kind {kind!r} in archetypes_and_edicts.jsonl")

    missing_profiles = sorted(set(REQUIRED_STAT_PROFILES) - set(stat_profiles))
    if missing_profiles:
        raise ValueError(f"archetypes_and_edicts.jsonl missing stat profiles: {missing_profiles}")
    if not edicts or not any(ed["enabled"] for ed in edicts.values()):
        raise ValueError("archetypes_and_edicts.jsonl must define at least one enabled EDICT")

    dhc_rows = load_jsonl(enc_dir / "dire_heart_and_creeps.jsonl")
    dhc_by_kind: dict[str, dict[str, Any]] = {}
    for row in dhc_rows:
        dk = str(row.get("kind") or "").strip()
        if not dk:
            raise ValueError("dire_heart_and_creeps.jsonl row missing 'kind'")
        if dk in dhc_by_kind:
            raise ValueError(f"Duplicate kind {dk!r} in dire_heart_and_creeps.jsonl")
        dhc_by_kind[dk] = row
    missing_dhc = [k for k in REQUIRED_DHC_KINDS if k not in dhc_by_kind]
    if missing_dhc:
        raise ValueError(f"dire_heart_and_creeps.jsonl missing required kinds: {missing_dhc}")
    extra_dhc = sorted(set(dhc_by_kind) - set(REQUIRED_DHC_KINDS))
    if extra_dhc:
        raise ValueError(f"dire_heart_and_creeps.jsonl contains retired kinds: {extra_dhc}")

    # Load and validate creep_skinsets.json
    skinsets_path = units_dir / "creep_skinsets.json"
    presets = load_json_object(skinsets_path)
    if not presets:
        raise ValueError(f"{skinsets_path} must define at least one creep skinset preset")
    for sk_name, sk_spec in presets.items():
        if not isinstance(sk_spec, dict):
            raise ValueError(f"{skinsets_path}[{sk_name!r}] must be an object")
        if sk_spec.get("team_style") not in ("DIRE", "RADIANT"):
            raise ValueError(f"{skinsets_path}[{sk_name!r}].team_style must be 'DIRE' or 'RADIANT'")
        if not isinstance(sk_spec.get("prefix_zh"), str) or not sk_spec["prefix_zh"].strip():
            raise ValueError(f"{skinsets_path}[{sk_name!r}].prefix_zh must be a non-empty string")
        for proj_k in ("ranged_projectile", "siege_projectile"):
            if not isinstance(sk_spec.get(proj_k), str):
                raise ValueError(f"{skinsets_path}[{sk_name!r}].{proj_k} must be a string")
        for var_k in ("normal", "mega"):
            vmap = sk_spec.get(var_k)
            if not isinstance(vmap, dict):
                raise ValueError(f"{skinsets_path}[{sk_name!r}].{var_k} must be an object")
            for sp_k in ("melee", "flagbearer", "ranged", "siege"):
                sp_spec = vmap.get(sp_k)
                if (
                    not isinstance(sp_spec, dict)
                    or not isinstance(sp_spec.get("model"), str)
                    or not sp_spec["model"].strip()
                    or not isinstance(sp_spec.get("material_group"), str)
                ):
                    raise ValueError(f"{skinsets_path}[{sk_name!r}].{var_k}.{sp_k} requires model and material_group")

    creep_rules = dhc_by_kind["CREEP_TIER_PROMOTION_RULES"]
    if "skinset_presets" in creep_rules:
        raise ValueError(
            "dire_heart_and_creeps.jsonl CREEP_TIER_PROMOTION_RULES must not define 'skinset_presets'; "
            "author creep skinsets in data/units/creep_skinsets.json"
        )
    if "faction_ed_skinsets" in creep_rules or "ed_faction_passives" in creep_rules:
        raise ValueError(
            "dire_heart_and_creeps.jsonl CREEP_TIER_PROMOTION_RULES must not define obsolete "
            "'faction_ed_skinsets' or 'ed_faction_passives'; use flat 'active_ed_skinsets' and 'ed_base_passives'"
        )
    _require_bool(creep_rules, "synthesize_mega_ed", "CREEP_TIER_PROMOTION_RULES")
    _require_num(creep_rules, "mega_model_min_encounter_tier", "CREEP_TIER_PROMOTION_RULES", integer=True, low=1, high=6)
    for pos_k in ("mega_hp_mult", "mega_atk_mult", "mega_scale_mult"):
        _require_num(creep_rules, pos_k, "CREEP_TIER_PROMOTION_RULES", low=0, strict_low=True)
    for nonneg_k in ("mega_armor_bonus", "mega_as_bonus"):
        _require_num(creep_rules, nonneg_k, "CREEP_TIER_PROMOTION_RULES", low=0)
    _require_num(creep_rules, "mega_hb_extra_offset", "CREEP_TIER_PROMOTION_RULES", integer=True, low=0)
    active_skinsets = creep_rules.get("active_ed_skinsets")
    if not isinstance(active_skinsets, list) or not active_skinsets:
        raise ValueError("dire_heart_and_creeps.jsonl active_ed_skinsets must be a non-empty list")
    for sk in active_skinsets:
        if not isinstance(sk, str) or sk not in presets:
            raise ValueError(f"dire_heart_and_creeps.jsonl active_ed_skinset {sk!r} not in creep_skinsets.json")
    ed_base_passives = creep_rules.get("ed_base_passives")
    if (
        not isinstance(ed_base_passives, list)
        or not ed_base_passives
        or any(not isinstance(v, str) or not v.strip() for v in ed_base_passives)
        or len(set(ed_base_passives)) != len(ed_base_passives)
    ):
        raise ValueError(
            "dire_heart_and_creeps.jsonl ed_base_passives must be a non-empty list of distinct ability IDs"
        )
    unknown_ed_passives = [ab for ab in ed_base_passives if ab not in refs["creep_base_passives"]]
    if unknown_ed_passives:
        raise ValueError(
            f"dire_heart_and_creeps.jsonl ed_base_passives references unknown CREEP_BASE abilities: {unknown_ed_passives}"
        )
    species_weights = creep_rules.get("species_weights")
    req_species = ("melee", "flagbearer", "ranged", "siege", "familiar", "golem")
    if not isinstance(species_weights, dict) or set(species_weights.keys()) != set(req_species):
        raise ValueError(f"dire_heart_and_creeps.jsonl species_weights requires exact keys {list(req_species)}")
    sw_total = 0
    for sp_k in req_species:
        sw_v = _require_num(species_weights, sp_k, "CREEP_TIER_PROMOTION_RULES.species_weights", integer=True, low=0)
        sw_total += int(sw_v)
    if sw_total <= 0:
        raise ValueError("dire_heart_and_creeps.jsonl species_weights total must be positive")

    elite_rules = dhc_by_kind["ELITE_CREEP_PROMOTION_RULES"]
    _require_num(elite_rules, "heart_elite_chance_pct", "ELITE_CREEP_PROMOTION_RULES", low=0, high=100)
    for int_k in ("passive_draft_count", "unit_edict_count", "elite_hb_extra_offset"):
        _require_num(elite_rules, int_k, "ELITE_CREEP_PROMOTION_RULES", integer=True, low=0)
    for cap_k in ("max_active_pack_bullchargers", "max_pack_ground_thinkers"):
        _require_num(elite_rules, cap_k, "ELITE_CREEP_PROMOTION_RULES", integer=True, low=1)
    for pos_k in ("elite_hp_mult", "elite_atk_mult", "elite_scale_mult"):
        _require_num(elite_rules, pos_k, "ELITE_CREEP_PROMOTION_RULES", low=0, strict_low=True)
    for nonneg_k in ("elite_armor_bonus", "elite_as_bonus", "iron_bulwark_min_base_armor"):
        _require_num(elite_rules, nonneg_k, "ELITE_CREEP_PROMOTION_RULES", low=0)
    unit_edict_pool = elite_rules.get("unit_edict_pool")
    if not isinstance(unit_edict_pool, list) or not unit_edict_pool:
        raise ValueError("dire_heart_and_creeps.jsonl unit_edict_pool must be a non-empty list")
    for ue in unit_edict_pool:
        if not isinstance(ue, str) or ue not in edicts:
            raise ValueError(f"dire_heart_and_creeps.jsonl unit_edict_pool references unknown Edict {ue!r}")

    edict_roll = dhc_by_kind["EDICT_ROLL_BUDGET_RULES"]
    for objective in edict_roll["objective_edicts"]:
        if objective not in edicts:
            raise ValueError(f"dire_heart_and_creeps.jsonl references unknown objective Edict {objective!r}")
        if objective in unit_edict_pool:
            raise ValueError(f"Objective Edict {objective!r} cannot also be rolled on individual defenders")
    _require_num(edict_roll, "repeat_weight_pct", "EDICT_ROLL_BUDGET_RULES", low=1, high=100)
    counts_by_arch = edict_roll.get("counts_by_archetype")
    if not isinstance(counts_by_arch, dict) or not counts_by_arch:
        raise ValueError("dire_heart_and_creeps.jsonl counts_by_archetype must be a non-empty object")
    for req_arch, arr in counts_by_arch.items():
        if not isinstance(arr, list) or len(arr) != 6 or any(type(v) is not int or v < 0 for v in arr):
            raise ValueError(
                f"dire_heart_and_creeps.jsonl counts_by_archetype.{req_arch} requires 6 non-negative integers"
            )
    for pair in edict_roll.get("exclusion_pairs") or []:
        if not isinstance(pair, list) or len(pair) != 2:
            raise ValueError(f"dire_heart_and_creeps.jsonl invalid exclusion_pair: {pair!r}")
        for pe in pair:
            if not isinstance(pe, str) or pe not in edicts:
                raise ValueError(f"dire_heart_and_creeps.jsonl exclusion_pair references unknown Edict {pe!r}")

    for row in dhc_rows:
        normalize_encounter(row)

    return EncounterData(
        root=root,
        refs=refs,
        edicts=edicts,
        edict_alias_map=edict_alias_map,
        stat_profiles=stat_profiles,
        starting_commander_level=starting_level,
        dire_heart_and_creeps=dhc_by_kind,
        hero_tier_rows=load_jsonl(enc_dir / "hero_encounter_tiers.jsonl"),
        bg_rows=normalize_boss_rows(load_jsonl(enc_dir / "boss_and_gauntlets.jsonl")),
        cm_arch_rows=load_jsonl(root / "data" / "items" / "enemy_cm_archetype_builds.jsonl"),
    )
