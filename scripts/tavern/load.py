"""Load game data and resolve derived catalog fields before code generation."""

from __future__ import annotations

import math
from pathlib import Path
import tomllib
from typing import Any

from arcade_linux.steam_locator import locate_native_game_dir
from arcade_linux.vpk_reader import open_vpk
from codegen_common import load_json_object, load_jsonl, source_float

from .balance_config import load_balance_sections
from .context import CodegenContext, parse_kv1
from .item_catalog import load_items

_DEFAULT_DATA_DIR = Path(__file__).resolve().parents[2] / "data"

_SCEPTER_SHARD_EXCLUDED_BUCKETS: frozenset[str] = frozenset({
    "bucket_b",
    "bucket_c",
    "bucket_d",
    "retired_4plus2",
})

AI_CAST_SPEC_OPT_FIELDS: tuple[str, ...] = (
    "dualTeam",
    "reqDisabled",
    "inAttackRange",
    "selfHpBelow",
    "minSelfHpPct",
    "allyHpBelow",
    "targetHpBelow",
    "targetHpAbove",
    "minEnemiesNear",
    "aoeRadius",
    "aheadCircleOffset",
    "cooldownSumGte",
    "minCombatSec",
    "noReadySpells",
    "fleeing",
    "nonHeroCreepOnly",
    "meleeOrTankOnly",
    "checkLotus",
    "checkLinken",
    "piercesBkb",
    "targetPosOverride",
    "stopChannel",
    "dontCancelChannel",
    "isDisable",
    "disableDur",
)

_AI_CAST_REQ_FIELDS: frozenset[str] = frozenset({
    "id",
    "isItem",
    "tier",
    "weight",
    "behavior",
    "targetTeam",
})
_AI_CAST_ALL_FIELDS: frozenset[str] = _AI_CAST_REQ_FIELDS | frozenset(AI_CAST_SPEC_OPT_FIELDS)
_AI_CAST_BEHAVIORS: frozenset[str] = frozenset({"NO_TARGET", "UNIT_TARGET", "POINT", "TOGGLE", "TREE"})
_AI_CAST_TARGET_TEAMS: frozenset[str] = frozenset({"ENEMY", "FRIENDLY", "SELF"})
_AI_CAST_BOOL_OPT: frozenset[str] = frozenset({
    "dualTeam",
    "reqDisabled",
    "inAttackRange",
    "noReadySpells",
    "fleeing",
    "nonHeroCreepOnly",
    "meleeOrTankOnly",
    "checkLotus",
    "checkLinken",
    "piercesBkb",
    "targetPosOverride",
    "stopChannel",
    "dontCancelChannel",
    "isDisable",
})
_AI_CAST_RATIO_OPT: frozenset[str] = frozenset({
    "selfHpBelow",
    "minSelfHpPct",
    "allyHpBelow",
    "targetHpBelow",
    "targetHpAbove",
})
_AI_CAST_POS_NUM_OPT: frozenset[str] = frozenset({"aoeRadius", "aheadCircleOffset"})
_AI_CAST_NONNEG_NUM_OPT: frozenset[str] = frozenset({"cooldownSumGte", "minCombatSec", "disableDur"})
_AI_CAST_POS_INT_OPT: frozenset[str] = frozenset({"minEnemiesNear"})


def _req_exact_keys(row: dict[str, Any], expected: frozenset[str], ctx_label: str) -> None:
    keys = set(row.keys())
    missing = sorted(expected - keys)
    extra = sorted(keys - expected)
    if missing:
        raise ValueError(f"{ctx_label}: missing required keys {missing}")
    if extra:
        raise ValueError(f"{ctx_label}: unrecognized keys {extra}")


def _req_nonempty_str(val: Any, ctx_label: str) -> str:
    if not isinstance(val, str) or not val.strip() or val != val.strip():
        raise ValueError(f"{ctx_label}: must be a trimmed non-empty string, got {val!r}")
    return val


def _req_bool(val: Any, ctx_label: str) -> bool:
    if not isinstance(val, bool):
        raise ValueError(f"{ctx_label}: must be a boolean, got {val!r}")
    return val


def _req_int(val: Any, ctx_label: str, *, lo: int | None = None, hi: int | None = None) -> int:
    if isinstance(val, bool) or not isinstance(val, int):
        raise ValueError(f"{ctx_label}: must be an integer, got {val!r}")
    if lo is not None and val < lo:
        raise ValueError(f"{ctx_label}: must be >= {lo}, got {val}")
    if hi is not None and val > hi:
        raise ValueError(f"{ctx_label}: must be <= {hi}, got {val}")
    return val


def _req_num(
    val: Any,
    ctx_label: str,
    *,
    lo: float | None = None,
    hi: float | None = None,
    strict_lo: bool = False,
) -> float:
    if isinstance(val, bool) or not isinstance(val, (int, float)) or not math.isfinite(float(val)):
        raise ValueError(f"{ctx_label}: must be a finite number, got {val!r}")
    fval = float(val)
    if lo is not None and (fval <= lo if strict_lo else fval < lo):
        op = ">" if strict_lo else ">="
        raise ValueError(f"{ctx_label}: must be {op} {lo}, got {val}")
    if hi is not None and fval > hi:
        raise ValueError(f"{ctx_label}: must be <= {hi}, got {val}")
    return fval


def _load_omg_blacklists_and_exclusions(data_dir: Path) -> dict[str, Any]:
    path = data_dir / "omg" / "ability_blacklists.jsonl"
    rows = load_jsonl(path)

    blacklisted: list[str] = []
    seen_blacklisted: set[str] = set()
    minion_abilities: set[str] = set()
    minion_prefixes: list[str] = []
    seen_minion_prefixes: set[str] = set()
    chained_subs: set[str] = set()
    scepter_shard_excluded: set[str] = set()
    companion_passive_map: dict[str, tuple[str, ...]] = {}
    boss_skip: list[str] = []
    seen_boss_skip: set[str] = set()
    stand_crash: list[str] = []
    seen_stand_crash: set[str] = set()

    for idx, br in enumerate(rows, start=1):
        loc = f"{path}:{idx}"
        rt = _req_nonempty_str(br.get("record_type"), f"{loc}.record_type")
        if rt in ("blacklist", "draft_blacklist"):
            _req_exact_keys(br, frozenset({"record_type", "ability"}), loc)
            ab = _req_nonempty_str(br["ability"], f"{loc}.ability")
            if ab in seen_blacklisted:
                raise ValueError(f"{loc}: duplicate blacklist ability {ab!r}")
            seen_blacklisted.add(ab)
            blacklisted.append(ab)
        elif rt == "minion_excluded":
            keys = set(br.keys())
            if keys == {"record_type", "ability"}:
                ab = _req_nonempty_str(br["ability"], f"{loc}.ability")
                if ab in minion_abilities:
                    raise ValueError(f"{loc}: duplicate minion_excluded ability {ab!r}")
                minion_abilities.add(ab)
            elif keys == {"record_type", "prefix"}:
                pref = _req_nonempty_str(br["prefix"], f"{loc}.prefix")
                if pref in seen_minion_prefixes:
                    raise ValueError(f"{loc}: duplicate minion_excluded prefix {pref!r}")
                seen_minion_prefixes.add(pref)
                minion_prefixes.append(pref)
            else:
                raise ValueError(
                    f"{loc}: minion_excluded row must have exact keys (record_type, ability) or (record_type, prefix)"
                )
        elif rt == "chained_sub_excluded":
            _req_exact_keys(br, frozenset({"record_type", "ability"}), loc)
            ab = _req_nonempty_str(br["ability"], f"{loc}.ability")
            if ab in chained_subs:
                raise ValueError(f"{loc}: duplicate chained_sub_excluded ability {ab!r}")
            chained_subs.add(ab)
        elif rt == "scepter_shard_excluded":
            _req_exact_keys(br, frozenset({"record_type", "bucket", "ability"}), loc)
            bucket = _req_nonempty_str(br["bucket"], f"{loc}.bucket")
            if bucket not in _SCEPTER_SHARD_EXCLUDED_BUCKETS:
                raise ValueError(
                    f"{loc}.bucket: expected one of {sorted(_SCEPTER_SHARD_EXCLUDED_BUCKETS)}, got {bucket!r}"
                )
            ab = _req_nonempty_str(br["ability"], f"{loc}.ability")
            if ab in scepter_shard_excluded:
                raise ValueError(f"{loc}: duplicate scepter_shard_excluded ability {ab!r}")
            scepter_shard_excluded.add(ab)
        elif rt == "companion_passive_map":
            _req_exact_keys(br, frozenset({"record_type", "ability", "passives"}), loc)
            ab = _req_nonempty_str(br["ability"], f"{loc}.ability")
            if ab in companion_passive_map:
                raise ValueError(f"{loc}: duplicate companion_passive_map ability {ab!r}")
            raw_passives = br["passives"]
            if not isinstance(raw_passives, list) or not raw_passives:
                raise ValueError(f"{loc}.passives: must be a non-empty list of ability names")
            cleaned: list[str] = []
            for p_idx, raw_p in enumerate(raw_passives):
                p_nm = _req_nonempty_str(raw_p, f"{loc}.passives[{p_idx}]")
                if p_nm in cleaned:
                    raise ValueError(f"{loc}.passives: duplicate passive {p_nm!r}")
                cleaned.append(p_nm)
            companion_passive_map[ab] = tuple(cleaned)
        elif rt == "boss_skip":
            _req_exact_keys(br, frozenset({"record_type", "ability"}), loc)
            ab = _req_nonempty_str(br["ability"], f"{loc}.ability")
            if ab in seen_boss_skip:
                raise ValueError(f"{loc}: duplicate boss_skip ability {ab!r}")
            seen_boss_skip.add(ab)
            boss_skip.append(ab)
        elif rt == "stand_crash":
            _req_exact_keys(br, frozenset({"record_type", "ability"}), loc)
            ab = _req_nonempty_str(br["ability"], f"{loc}.ability")
            if ab in seen_stand_crash:
                raise ValueError(f"{loc}: duplicate stand_crash ability {ab!r}")
            seen_stand_crash.add(ab)
            stand_crash.append(ab)
        else:
            raise ValueError(f"{loc}: unknown or retired record_type {rt!r} in {path}")

    return {
        "blacklisted": blacklisted,
        "minion_excluded_abilities": frozenset(minion_abilities),
        "minion_excluded_prefixes": tuple(minion_prefixes),
        "chained_sub_excluded": frozenset(chained_subs),
        "scepter_shard_excluded": frozenset(scepter_shard_excluded),
        "companion_passive_map": companion_passive_map,
        "boss_skip": tuple(boss_skip),
        "stand_crash": tuple(stand_crash),
    }


def _load_explicit_hero_scepter_shard_grants(
    data_dir: Path,
    overrides_data: dict[str, Any] | None = None,
) -> dict[str, dict[str, tuple[str, ...]]]:
    path = data_dir / "omg" / "hero_overrides.json"
    doc = overrides_data if overrides_data is not None else load_json_object(path)
    raw = doc.get("explicitHeroScepterShardGrants")
    if not isinstance(raw, dict):
        raise ValueError(f"{path}: explicitHeroScepterShardGrants must be an object")
    out: dict[str, dict[str, tuple[str, ...]]] = {}
    for hero_npc, spec in raw.items():
        h_key = _req_nonempty_str(hero_npc, f"{path}.explicitHeroScepterShardGrants key")
        if not isinstance(spec, dict) or not spec:
            raise ValueError(f"{path}.explicitHeroScepterShardGrants.{h_key}: must be a non-empty object")
        extra_keys = sorted(set(spec.keys()) - {"scepter", "shard"})
        if extra_keys:
            raise ValueError(
                f"{path}.explicitHeroScepterShardGrants.{h_key}: unrecognized keys {extra_keys}"
            )
        entry: dict[str, tuple[str, ...]] = {}
        for kind in ("scepter", "shard"):
            if kind not in spec:
                continue
            raw_list = spec[kind]
            if not isinstance(raw_list, list) or not raw_list:
                raise ValueError(
                    f"{path}.explicitHeroScepterShardGrants.{h_key}.{kind}: must be a non-empty list"
                )
            cleaned: list[str] = []
            for idx, item in enumerate(raw_list):
                ab = _req_nonempty_str(item, f"{path}.explicitHeroScepterShardGrants.{h_key}.{kind}[{idx}]")
                if ab in cleaned:
                    raise ValueError(
                        f"{path}.explicitHeroScepterShardGrants.{h_key}.{kind}: duplicate grant {ab!r}"
                    )
                cleaned.append(ab)
            entry[kind] = tuple(cleaned)
        out[h_key] = entry
    return out


_DEFAULT_OMG_EXCLUSIONS = _load_omg_blacklists_and_exclusions(_DEFAULT_DATA_DIR)

MINION_ONLY_EXCLUDED_COMPANIONS: frozenset[str] = _DEFAULT_OMG_EXCLUSIONS["minion_excluded_abilities"]
MINION_ONLY_EXCLUDED_PREFIXES: tuple[str, ...] = _DEFAULT_OMG_EXCLUSIONS["minion_excluded_prefixes"]
CHAINED_SUB_ABILITY_EXCLUDED_GRANTS: frozenset[str] = _DEFAULT_OMG_EXCLUSIONS["chained_sub_excluded"]
CONFLICT_SCEPTER_SHARD_EXCLUDED_GRANTS: frozenset[str] = _DEFAULT_OMG_EXCLUSIONS["scepter_shard_excluded"]
OMG_COMPANION_PASSIVE_MAP: dict[str, tuple[str, ...]] = _DEFAULT_OMG_EXCLUSIONS["companion_passive_map"]
OMG_BOSS_SKIP_EXACT: tuple[str, ...] = _DEFAULT_OMG_EXCLUSIONS["boss_skip"]
OMG_STAND_CRASH_BLACKLIST: tuple[str, ...] = _DEFAULT_OMG_EXCLUSIONS["stand_crash"]
EXPLICIT_HERO_SCEPTER_SHARD_GRANTS: dict[str, dict[str, tuple[str, ...]]] = (
    _load_explicit_hero_scepter_shard_grants(_DEFAULT_DATA_DIR)
)


def is_minion_only_ability(ab_name: str, hero_slot_abs: set[str] | None = None) -> bool:
    """Return True for unit-only minion abilities excluded from hero companion maps."""
    if not ab_name:
        return True
    if ab_name in MINION_ONLY_EXCLUDED_COMPANIONS or ab_name.startswith(MINION_ONLY_EXCLUDED_PREFIXES):
        return True
    if hero_slot_abs is not None and len(hero_slot_abs) > 0 and ab_name not in hero_slot_abs:
        return True
    return False


def is_scepter_granted(ab_def: dict[str, Any] | None) -> bool:
    return isinstance(ab_def, dict) and str(ab_def.get("IsGrantedByScepter", "0")) == "1"


def is_shard_granted(ab_def: dict[str, Any] | None) -> bool:
    return isinstance(ab_def, dict) and str(ab_def.get("IsGrantedByShard", "0")) == "1"


def is_scepter_or_shard_gated_companion(
    parent_ab: str,
    child_ab: str,
    all_ab_defs: dict[str, dict[str, Any]],
) -> bool:
    """Return True when `child_ab` requires Scepter/Shard that `parent_ab` itself does not already require."""
    p_def = all_ab_defs.get(parent_ab)
    c_def = all_ab_defs.get(child_ab)
    return (
        (is_scepter_granted(c_def) and not is_scepter_granted(p_def))
        or (is_shard_granted(c_def) and not is_shard_granted(p_def))
    )


def filter_companion_map(
    raw_map: dict[str, list[str]],
    all_ab_defs: dict[str, dict[str, Any]],
    hero_slot_abs: set[str],
) -> dict[str, list[str]]:
    """Strip Scepter/Shard-gated sub-abilities and non-hero minion abilities from a companion mapping."""
    out: dict[str, list[str]] = {}
    for parent_ab, comp_list in sorted(raw_map.items()):
        p_key = str(parent_ab).strip()
        if not p_key or is_minion_only_ability(p_key, hero_slot_abs):
            continue
        cleaned: list[str] = []
        for raw_c in comp_list:
            c_key = str(raw_c).strip()
            if not c_key or c_key == p_key:
                continue
            if is_minion_only_ability(c_key, hero_slot_abs):
                continue
            if c_key in CONFLICT_SCEPTER_SHARD_EXCLUDED_GRANTS:
                continue
            if is_scepter_or_shard_gated_companion(p_key, c_key, all_ab_defs):
                continue
            if c_key not in cleaned:
                cleaned.append(c_key)
        if cleaned:
            out[p_key] = cleaned
    return out


def prune_chained_companions_from_grants(
    grant_map: dict[str, dict[str, list[str]]],
    excluded_children: set[str] | frozenset[str],
) -> dict[str, dict[str, list[str]]]:
    """Remove chained/conflict companion sub-abilities from top-level Scepter/Shard grant maps."""
    blocked = CHAINED_SUB_ABILITY_EXCLUDED_GRANTS | CONFLICT_SCEPTER_SHARD_EXCLUDED_GRANTS | excluded_children
    out: dict[str, dict[str, list[str]]] = {}
    for owner_key, spec in sorted(grant_map.items()):
        cleaned_spec: dict[str, list[str]] = {}
        for kind in ("scepter", "shard"):
            raw_list = spec.get(kind)
            if not raw_list:
                continue
            kept = [ab for ab in raw_list if ab not in blocked]
            if kept:
                cleaned_spec[kind] = kept
        if cleaned_spec:
            out[owner_key] = cleaned_spec
    return out


def collect_parent_scepter_shard_companions(
    all_ab_defs: dict[str, dict[str, Any]],
    hero_slot_abs: set[str],
    excluded_children: set[str] | frozenset[str] | None = None,
) -> dict[str, dict[str, list[str]]]:
    """Build deterministic `parent_ability -> { scepter?: [...], shard?: [...] }` from VPK links and explicit seeds."""
    acc: dict[str, dict[str, list[str]]] = {}
    base_blocked = CHAINED_SUB_ABILITY_EXCLUDED_GRANTS | CONFLICT_SCEPTER_SHARD_EXCLUDED_GRANTS
    blocked = (base_blocked | excluded_children) if excluded_children is not None else base_blocked

    def add_grant(parent_ab: str, kind: str, child_ab: str, *, allow_custom: bool = False) -> None:
        if not parent_ab or not child_ab or parent_ab == child_ab:
            return
        if child_ab in blocked:
            return
        if not allow_custom and is_minion_only_ability(child_ab, hero_slot_abs):
            return
        if allow_custom and is_minion_only_ability(child_ab, None):
            return
        bucket = acc.setdefault(parent_ab, {})
        lst = bucket.setdefault(kind, [])
        if child_ab not in lst:
            lst.append(child_ab)

    for ab_name in sorted(hero_slot_abs):
        adef = all_ab_defs.get(ab_name)
        if not isinstance(adef, dict):
            continue
        ad_extra = adef.get("AbilityDraftExtraAbilities")
        if isinstance(ad_extra, dict):
            for raw_ex, raw_val in sorted(ad_extra.items()):
                ex_ab = str(raw_ex).strip()
                if not ex_ab or ex_ab.startswith("special_bonus_") or is_minion_only_ability(ex_ab, hero_slot_abs):
                    continue
                ex_def = all_ab_defs.get(ex_ab)
                val_lo = str(raw_val).strip().lower()
                if (is_scepter_granted(ex_def) or val_lo == "scepter") and not is_scepter_granted(adef):
                    add_grant(ab_name, "scepter", ex_ab)
                if (is_shard_granted(ex_def) or val_lo == "shard") and not is_shard_granted(adef):
                    add_grant(ab_name, "shard", ex_ab)

        beh = str(adef.get("AbilityBehavior", ""))
        lk_ab = str(adef.get("LinkedAbility", "")).strip()
        if (
            lk_ab
            and not lk_ab.startswith("special_bonus_")
            and "DOTA_ABILITY_BEHAVIOR_HIDDEN" not in beh
            and not is_minion_only_ability(lk_ab, hero_slot_abs)
        ):
            lk_def = all_ab_defs.get(lk_ab)
            if is_scepter_granted(lk_def) and not is_scepter_granted(adef):
                add_grant(ab_name, "scepter", lk_ab)
            if is_shard_granted(lk_def) and not is_shard_granted(adef):
                add_grant(ab_name, "shard", lk_ab)

        dep_parent = str(adef.get("DependentOnAbility", "")).strip()
        if dep_parent and dep_parent in hero_slot_abs and not is_minion_only_ability(ab_name, hero_slot_abs):
            p_def = all_ab_defs.get(dep_parent)
            if is_scepter_granted(adef) and not is_scepter_granted(p_def):
                add_grant(dep_parent, "scepter", ab_name)
            if is_shard_granted(adef) and not is_shard_granted(p_def):
                add_grant(dep_parent, "shard", ab_name)

    return dict(sorted(acc.items()))


def _validate_ai_cast_spec_rows(
    rows: list[dict[str, Any]],
    *,
    expect_is_item: bool,
    path: Path,
    seen_ids: set[str],
) -> None:
    for idx, row in enumerate(rows, start=1):
        loc = f"{path}:{idx}"
        keys = set(row.keys())
        missing = sorted(_AI_CAST_REQ_FIELDS - keys)
        extra = sorted(keys - _AI_CAST_ALL_FIELDS)
        if missing:
            raise ValueError(f"{loc}: missing required cast-spec keys {missing}")
        if extra:
            raise ValueError(f"{loc}: unrecognized cast-spec keys {extra}")

        spec_id = _req_nonempty_str(row["id"], f"{loc}.id")
        if spec_id in seen_ids:
            raise ValueError(f"{loc}: duplicate cast-spec id {spec_id!r}")
        seen_ids.add(spec_id)

        is_item = _req_bool(row["isItem"], f"{loc}.isItem")
        if is_item is not expect_is_item:
            raise ValueError(f"{loc} ({spec_id}): expected isItem={expect_is_item}, got {is_item}")
        if expect_is_item and not spec_id.startswith("item_"):
            raise ValueError(f"{loc}: item cast spec id {spec_id!r} must start with 'item_'")
        if not expect_is_item and spec_id.startswith("item_"):
            raise ValueError(f"{loc}: ability cast spec id {spec_id!r} must not start with 'item_'")

        _req_int(row["tier"], f"{loc} ({spec_id}).tier", lo=1, hi=6)
        _req_num(row["weight"], f"{loc} ({spec_id}).weight", lo=0.0, strict_lo=True)

        behavior = _req_nonempty_str(row["behavior"], f"{loc} ({spec_id}).behavior")
        if behavior not in _AI_CAST_BEHAVIORS:
            raise ValueError(
                f"{loc} ({spec_id}).behavior: expected one of {sorted(_AI_CAST_BEHAVIORS)}, got {behavior!r}"
            )
        target_team = _req_nonempty_str(row["targetTeam"], f"{loc} ({spec_id}).targetTeam")
        if target_team not in _AI_CAST_TARGET_TEAMS:
            raise ValueError(
                f"{loc} ({spec_id}).targetTeam: expected one of {sorted(_AI_CAST_TARGET_TEAMS)}, got {target_team!r}"
            )

        for opt_k in keys - _AI_CAST_REQ_FIELDS:
            val = row[opt_k]
            floc = f"{loc} ({spec_id}).{opt_k}"
            if opt_k in _AI_CAST_BOOL_OPT:
                _req_bool(val, floc)
            elif opt_k in _AI_CAST_RATIO_OPT:
                _req_num(val, floc, lo=0.0, hi=1.0, strict_lo=True)
            elif opt_k in _AI_CAST_POS_NUM_OPT:
                _req_num(val, floc, lo=0.0, strict_lo=True)
            elif opt_k in _AI_CAST_NONNEG_NUM_OPT:
                _req_num(val, floc, lo=0.0)
            elif opt_k in _AI_CAST_POS_INT_OPT:
                _req_int(val, floc, lo=1)


_TACTICAL_RULES_SECTIONS: frozenset[str] = frozenset({
    "tuning",
    "combatThresholds",
    "combatWeights",
    "bossTargetFilter",
})
_TACTICAL_TUNING_KEYS: frozenset[str] = frozenset({
    "chase_hysteresis_sec",
    "min_cast_utility",
    "zone_overlap_ratio",
    "save_ttd_sec",
    "battle_start_phase_pulse_sec",
})
_TACTICAL_BOSS_FILTER_KEYS: frozenset[str] = frozenset({"blockedSpells"})


def load_tactical_rules(
    data_dir: Path,
) -> tuple[dict[str, Any], list[str]]:
    """Load and validate `[tuning]` and `[bossTargetFilter]` from `data/ai/tactical_rules.toml`."""
    path = data_dir / "ai" / "tactical_rules.toml"
    with path.open("rb") as stream:
        doc = tomllib.load(stream, parse_float=source_float)
    if not isinstance(doc, dict):
        raise ValueError(f"{path}: expected a TOML table")
    _req_exact_keys(doc, _TACTICAL_RULES_SECTIONS, str(path))
    for sec in _TACTICAL_RULES_SECTIONS:
        if not isinstance(doc[sec], dict):
            raise ValueError(f"{path}: [{sec}] must be a table")

    tuning = doc["tuning"]
    _req_exact_keys(tuning, _TACTICAL_TUNING_KEYS, f"{path}[tuning]")
    _req_num(tuning["chase_hysteresis_sec"], f"{path}[tuning].chase_hysteresis_sec", lo=0.0)
    _req_num(tuning["min_cast_utility"], f"{path}[tuning].min_cast_utility", lo=0.0, hi=1.0)
    _req_num(tuning["zone_overlap_ratio"], f"{path}[tuning].zone_overlap_ratio", lo=0.0, hi=1.0)
    _req_num(tuning["save_ttd_sec"], f"{path}[tuning].save_ttd_sec", lo=0.0, strict_lo=True)
    _req_num(tuning["battle_start_phase_pulse_sec"], f"{path}[tuning].battle_start_phase_pulse_sec", lo=0.0)

    boss_filter = doc["bossTargetFilter"]
    _req_exact_keys(boss_filter, _TACTICAL_BOSS_FILTER_KEYS, f"{path}[bossTargetFilter]")
    raw_blocked = boss_filter["blockedSpells"]
    if not isinstance(raw_blocked, list) or not raw_blocked:
        raise ValueError(f"{path}[bossTargetFilter].blockedSpells must be a nonempty list of spell/item names")
    blocked_spells: list[str] = []
    seen_blocked: set[str] = set()
    for idx, entry in enumerate(raw_blocked):
        name = _req_nonempty_str(entry, f"{path}[bossTargetFilter].blockedSpells[{idx}]")
        if name in seen_blocked:
            raise ValueError(f"{path}[bossTargetFilter].blockedSpells: duplicate entry {name!r}")
        seen_blocked.add(name)
        blocked_spells.append(name)

    return tuning, blocked_spells


def load_blocked_boss_target_spells(data_dir: Path) -> list[str]:
    """Return the validated canonical boss-target blocked spell/item list from `data/ai/tactical_rules.toml`."""
    return load_tactical_rules(data_dir)[1]


def _load_ai_and_blacklists(
    data_dir: Path,
) -> tuple[list[dict[str, Any]], dict[str, Any], dict[str, Any]]:
    item_path = data_dir / "ai" / "item_cast_specs.jsonl"
    ab_path = data_dir / "ai" / "ability_cast_specs.jsonl"
    item_rows = load_jsonl(item_path)
    ab_rows = load_jsonl(ab_path)

    seen_cast_ids: set[str] = set()
    _validate_ai_cast_spec_rows(item_rows, expect_is_item=True, path=item_path, seen_ids=seen_cast_ids)
    _validate_ai_cast_spec_rows(ab_rows, expect_is_item=False, path=ab_path, seen_ids=seen_cast_ids)

    tactical_tuning, _blocked_spells = load_tactical_rules(data_dir)

    merged_specs: list[dict[str, Any]] = [*item_rows, *ab_rows]
    merged_specs.sort(key=lambda r: (int(r["tier"]), -float(r["weight"]), str(r["id"])))

    exclusions = _load_omg_blacklists_and_exclusions(data_dir)
    return merged_specs, tactical_tuning, exclusions


def _load_linked_companions_keep_hidden(
    overrides_data: dict[str, Any],
    scepter_shard_excluded: frozenset[str],
    path: Path,
) -> dict[str, list[str]]:
    raw = overrides_data.get("linkedCompanions")
    if not isinstance(raw, dict):
        raise ValueError(f"{path}: linkedCompanions must be an object")
    out: dict[str, list[str]] = {}
    for parent_raw, comps_raw in raw.items():
        parent_ab = _req_nonempty_str(parent_raw, f"{path}.linkedCompanions key")
        if is_minion_only_ability(parent_ab):
            raise ValueError(f"{path}.linkedCompanions: minion-only parent {parent_ab!r} is not allowed")
        if not isinstance(comps_raw, list) or not comps_raw:
            raise ValueError(f"{path}.linkedCompanions.{parent_ab}: must be a non-empty list")
        cleaned: list[str] = []
        for idx, comp_raw in enumerate(comps_raw):
            comp_ab = _req_nonempty_str(comp_raw, f"{path}.linkedCompanions.{parent_ab}[{idx}]")
            if comp_ab == parent_ab:
                raise ValueError(f"{path}.linkedCompanions.{parent_ab}: self-referential companion {comp_ab!r}")
            if is_minion_only_ability(comp_ab):
                raise ValueError(
                    f"{path}.linkedCompanions.{parent_ab}: minion-only companion {comp_ab!r} is not allowed"
                )
            if comp_ab in scepter_shard_excluded:
                raise ValueError(
                    f"{path}.linkedCompanions.{parent_ab}: excluded companion {comp_ab!r} belongs only in "
                    "ability_blacklists.jsonl scepter_shard_excluded"
                )
            if comp_ab in cleaned:
                raise ValueError(f"{path}.linkedCompanions.{parent_ab}: duplicate companion {comp_ab!r}")
            cleaned.append(comp_ab)
        out[parent_ab] = cleaned
    return out


def _validate_consolidated_unit_jsonl(
    units_dir: Path,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Load consolidated commander/construct `.jsonl` datasets and sync their scale bounds."""
    cmd_rows = load_jsonl(units_dir / "commanders.jsonl")
    from .encounter_units import normalize_unit
    construct_rows = load_jsonl(units_dir / "units_constructs.jsonl")
    for row in construct_rows:
        normalize_unit(row)

    from arcade_linux.vpk_loadout_lib import (
        load_econ_item_slots,
        load_unit_scale_refs,
        load_vmdl_bboxes,
        sync_unit_row_scale_bounds,
    )

    bboxes_cache = load_vmdl_bboxes(units_dir)
    scale_refs = load_unit_scale_refs(units_dir)
    econ_item_slots = load_econ_item_slots(units_dir)
    for r in (*cmd_rows, *construct_rows):
        sync_unit_row_scale_bounds(r, bboxes_cache, scale_refs, econ_item_slots)

    return cmd_rows, construct_rows


def load_raw(ctx: CodegenContext) -> None:
    """Resolve shared catalog sources for the engine, client and game rules."""
    game_dir = locate_native_game_dir()
    ctx.pak = open_vpk(game_dir / "dota" / "pak01_dir.vpk")
    items_txt = ctx.pak["scripts/npc/items.txt"].read().decode("utf-8", "replace")
    ctx.shops_vpk_txt = ctx.pak["scripts/shops.txt"].read().decode("utf-8", "replace")
    ctx.raw_pak_items_kv = parse_kv1(items_txt).get("DOTAAbilities", {})

    ctx.balance_sections, ctx.balance_ui_sections = load_balance_sections(ctx.data_dir)
    ctx.native_unit_defs = parse_kv1(
        ctx.pak["scripts/npc/npc_units.txt"].read().decode("utf-8-sig", "replace")
    )["DOTAUnits"]
    (
        ctx.ai_cast_specs,
        ctx.ai_tactical_tuning,
        omg_exclusions,
    ) = _load_ai_and_blacklists(ctx.data_dir)
    ctx.omg_blacklisted = omg_exclusions["blacklisted"]

    load_items(ctx)

    ctx.omg_abilities_data = load_json_object(ctx.data_dir / "omg" / "abilities.json")
    ctx.omg_fallbacks_data = load_json_object(ctx.data_dir / "omg" / "icon_fallbacks.json")
    overrides_path = ctx.data_dir / "omg" / "hero_overrides.json"
    ctx.omg_overrides_data = load_json_object(overrides_path)
    _load_explicit_hero_scepter_shard_grants(ctx.data_dir, ctx.omg_overrides_data)
    ctx.omg_keep_hidden = _load_linked_companions_keep_hidden(
        ctx.omg_overrides_data,
        omg_exclusions["scepter_shard_excluded"],
        overrides_path,
    )
    ctx.amon_skills_data = load_json_object(ctx.data_dir / "omg" / "amon_skills.json")
    ctx.commanders_rows, ctx.constructs_list = _validate_consolidated_unit_jsonl(ctx.data_dir / "units")
    from .overhauls import load_overhaul_specs

    load_overhaul_specs(ctx)


def normalize(ctx: CodegenContext) -> None:
    """Bind the normalized balance values consumed by rule and UI emitters."""
    loot = ctx.balance_sections["omg"]["abilityLoot"]
    # Apply overrides once so the HUD, valuation, loadout and loot cards agree.
    overrides = loot.pop("tierOverrides")
    requested = set(overrides) | set(loot["weights"]) | set(loot["meleeOnly"]) | set(loot["rangedOnly"])
    seen: set[str] = set()
    for spec in ctx.omg_abilities_data["specs"]:
        name = spec["abilityName"]
        if spec["category"] not in ("BASIC", "ULTIMATE"):
            continue
        if name in seen:
            raise ValueError(f"duplicate ability in draft catalog: {name}")
        seen.add(name)
        if name in overrides:
            spec["tier"] = overrides[name]
        if type(spec["tier"]) is not int or not 1 <= spec["tier"] <= 4:
            raise ValueError(f"{name} requires tier 1–4")
    if requested - seen:
        raise ValueError(f"abilityLoot references unknown or innate spells: {sorted(requested - seen)}")
