"""Shared expansion of the hero ability overhaul catalog for all code generators."""

from __future__ import annotations

from math import isfinite, pi
from pathlib import Path
from typing import Any

from codegen_common import load_json_object
from .ability_extras import validate_ability_value
from .numeric_rules import exact


def _catalog(
    path: Path, collection: str, defaults_key: str, default_fields: set[str],
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    doc = load_json_object(path)
    if set(doc) != {collection, defaults_key}:
        raise ValueError(f"{path} requires exactly {defaults_key} and {collection}")
    defaults = doc[defaults_key]
    if not isinstance(defaults, dict) or set(defaults) != default_fields:
        raise ValueError(f"{path}.{defaults_key} requires {sorted(default_fields)}")
    rows = doc[collection]
    if not isinstance(rows, list) or not rows or not all(isinstance(row, dict) for row in rows):
        raise ValueError(f"{path}.{collection} must be a non-empty array of objects")
    return defaults, rows


_ALLOWED_OVERHAUL_ROW_KEYS: frozenset[str] = frozenset({
    "id",
    "hero_npc",
    "target_ability",
    "linked_abilities",
    "runtime_ability",
    "birth_slot",
    "script_file",
    "unlock_level",
    "bonus_max_level",
    "behavior",
    "texture",
    "target_team",
    "target_type",
    "target_flags",
    "damage_type",
    "spell_immunity_type",
    "spell_dispellable_type",
    "cast_point",
    "cooldown",
    "charges",
    "charge_restore_time",
    "mana_cost",
    "cast_range",
    "ability_damage",
    "has_shard",
    "has_scepter",
    "shard_en",
    "scepter_en",
    "drops_vanilla_scepter_reason",
    "drops_vanilla_shard_reason",
    "vals",
    "en",
})


_DRUID_BIRTH = {
    "lone_druid_guardian_bear": ("lone_druid_spirit_bear", "basic1"),
    "lone_druid_spirit_link": ("lone_druid_spirit_link", "innate0"),
}


def _validate_druid_birth(row: dict[str, Any]) -> None:
    oid = row["id"]
    target, slot = _DRUID_BIRTH[oid]
    if (row["hero_npc"] != "npc_dota_hero_lone_druid" or row["target_ability"] != target
            or row["runtime_ability"] != "ot_" + target or row.get("birth_slot") != slot
            or row["script_file"] != "units/abilities/ot_overhaul_druid.lua"
            or row["unlock_level"] or row["bonus_max_level"]):
        raise ValueError(f"{oid} requires the {slot} replacement for {target} with the original save ID")
    values = row["vals"]
    if slot == "innate0":
        expected_keys = {
            "shared_lifesteal_pct",
            "damage_redirect_pct",
            "solo_cd_shave_sec",
            "solo_cd_shave_icd",
            "scepter_lifesteal_pct",
            "scepter_spell_heal_share_pct",
            "scepter_redirect_pct",
            "scepter_bear_death_cd_refund_pct",
            "scepter_surge_duration",
            "scepter_surge_barrier_pct",
        }
        if (row.get("behavior") != "DOTA_ABILITY_BEHAVIOR_PASSIVE | DOTA_ABILITY_BEHAVIOR_INNATE_UI | DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE"
                or set(values) != expected_keys):
            raise ValueError(f"{oid} requires exact Guardian Bond + Scepter keys {sorted(expected_keys)} on a non-learnable passive innate")
        for pct_k in (
            "shared_lifesteal_pct",
            "damage_redirect_pct",
            "scepter_lifesteal_pct",
            "scepter_spell_heal_share_pct",
            "scepter_redirect_pct",
            "scepter_bear_death_cd_refund_pct",
            "scepter_surge_barrier_pct",
        ):
            val = values[pct_k]
            if type(val) not in (int, float) or not isfinite(val) or not 0 <= val <= 100:
                raise ValueError(f"{oid}.{pct_k} must be in [0, 100]")
        for pos_k in ("solo_cd_shave_sec", "solo_cd_shave_icd", "scepter_surge_duration"):
            val = values[pos_k]
            if type(val) not in (int, float) or not isfinite(val) or val <= 0:
                raise ValueError(f"{oid}.{pos_k} must be positive")
        return
    if (row.get("behavior") != "DOTA_ABILITY_BEHAVIOR_NO_TARGET"
            or set(values) != {"duration", "inherit_pct", "spawn_distance"}):
        raise ValueError(f"{oid} requires a no-target summon with duration, inherit_pct and spawn_distance")
    for key in ("cast_point", "cooldown", "mana_cost", "spawn_distance"):
        raw = values[key] if key == "spawn_distance" else row.get(key)
        if type(raw) not in (int, float, str) or exact(raw) < 0:
            raise ValueError(f"{oid}.{key} must be a nonnegative amount")
    for key in ("duration", "inherit_pct"):
        ranks = [exact(v) for v in str(values[key]).split()]
        if (len(ranks) != 4 or ranks[0] <= 0 or any(a >= b for a, b in zip(ranks, ranks[1:]))
                or (key == "inherit_pct" and ranks[-1] > 100)):
            raise ValueError(f"{oid}.{key} requires four positive increasing ranks, inheritance at most 100%")


_RIPTIDE_KEYS: tuple[str, ...] = (
    "radius", "damage", "stun_duration", "soak_duration", "soak_move_slow_pct", "soak_attack_slow",
    "puddle_duration", "puddle_radius", "scepter_puddle_radius_bonus", "collapse_damage", "collapse_root_duration",
    "shard_amp_duration", "shard_max_puddles", "shard_armor_reduction", "shard_puddle_radius",
    "shard_scepter_puddle_radius_bonus", "shard_puddle_duration", "shard_collapse_damage",
    "shard_collapse_root_duration",
)

_CORROSIVE_TIDE_KEYS: tuple[str, ...] = (
    "armor_reduction", "duration", "soak_duration", "soak_move_slow_pct", "soak_attack_slow",
    "puddle_duration", "puddle_radius", "scepter_puddle_radius_bonus", "collapse_damage", "collapse_root_duration",
)


def _parse_slardar_ranks(oid: str, values: dict[str, Any], keys: tuple[str, ...], rank_count: int) -> dict[str, list[float]]:
    ranks: dict[str, list[float]] = {}
    for key in keys:
        raw = values.get(key)
        if raw is None or isinstance(raw, bool):
            raise ValueError(f"{oid}.{key} is required")
        try:
            nums = [float(v) for v in str(raw).split()]
        except ValueError as exc:
            raise ValueError(f"{oid}.{key} requires numerical values") from exc
        if len(nums) not in (1, rank_count) or any(not isfinite(n) or n < 0 for n in nums):
            raise ValueError(f"{oid}.{key} needs one or {rank_count} nonnegative finite values")
        ranks[key] = nums * rank_count if len(nums) == 1 else nums
    return ranks


def _validate_slardar_puddle_contract(oid: str, ranks: dict[str, list[float]], rank_count: int) -> None:
    for key in ("puddle_radius", "puddle_duration"):
        if min(ranks[key]) <= 0:
            raise ValueError(f"{oid}.{key} must be positive")
    if max(ranks["soak_move_slow_pct"]) >= 100:
        raise ValueError(f"{oid}.soak_move_slow_pct must stay below 100 percentage points")
    for i in range(rank_count):
        soak = ranks["soak_duration"][i]
        if soak == 0 and (ranks["soak_move_slow_pct"][i] > 0 or ranks["soak_attack_slow"][i] > 0):
            raise ValueError(f"{oid}: rank {i + 1} has Soaked slows but soak_duration 0; "
                             "set both slows to 0 or give soak_duration a positive value")
        if ranks["collapse_root_duration"][i] > 0 and soak < ranks["puddle_duration"][i]:
            raise ValueError(f"{oid}: rank {i + 1} soak_duration must be at least puddle_duration so the collapse "
                             "can root Soaked enemies; set collapse_root_duration to 0 to disable the root")


def _validate_riptide_crush(values: dict[str, Any]) -> None:
    """Slardar's Slithereen Crush: validate W puddle, Scepter radius bonus, and Shard Corrosive Haze fallback."""
    oid = "slardar_riptide_crush"
    ranks = _parse_slardar_ranks(oid, values, _RIPTIDE_KEYS, 4)
    if min(ranks["radius"]) <= 0:
        raise ValueError(f"{oid}.radius must be positive")
    _validate_slardar_puddle_contract(oid, ranks, 4)
    for i in range(4):
        if ranks["shard_max_puddles"][i] > 0 and ranks["shard_amp_duration"][i] > 0:
            if ranks["shard_puddle_radius"][i] <= 0 or ranks["shard_puddle_duration"][i] <= 0:
                raise ValueError(f"{oid}: rank {i + 1} shard puddle needs positive shard_puddle_radius and shard_puddle_duration; "
                                 "set shard_max_puddles to 0 to disable the extra Shard puddle")
            if ranks["shard_collapse_root_duration"][i] > 0 and ranks["soak_duration"][i] < ranks["shard_puddle_duration"][i]:
                raise ValueError(f"{oid}: rank {i + 1} soak_duration must be at least shard_puddle_duration so the Shard puddle "
                                 "can root Soaked enemies; set shard_collapse_root_duration to 0 to disable the root")


def _validate_corrosive_tide(values: dict[str, Any]) -> None:
    """Slardar's Corrosive Haze: ultimate armor shred + Riptide Puddle matching W's soak and collapse contract."""
    oid = "slardar_corrosive_tide"
    ranks = _parse_slardar_ranks(oid, values, _CORROSIVE_TIDE_KEYS, 3)
    if min(ranks["duration"]) <= 0:
        raise ValueError(f"{oid}.duration must be positive")
    _validate_slardar_puddle_contract(oid, ranks, 3)


def _validate_bogg(values: dict[str, Any]) -> None:
    for key in (
        "duration", "damage_per_second", "madness_per_second", "shield_base", "clone_hp_pct",
        "slow_resistance", "move_speed", "damage_radius", "damage_tick_rate", "shard_horror_threshold",
        "roll_radius", "roll_tumble_ratio", "roll_start_tilt",
        "shard_horror_cap", "shard_horror_duration", "clone_cap", "ai_refresh_remaining", "chase_distance",
        "return_distance", "mirror_duplicate_window", "mirror_pending_duration", "mirror_cast_range_bonus",
        "spawn_distance", "minimum_hp", "resistance_floor", "resistance_cap", "native_bloodstone_area",
    ):
        value = values.get(key)
        levels = key in {"duration", "damage_per_second", "madness_per_second", "shield_base"}
        if type(value) not in (int, float) and not (levels and isinstance(value, str)):
            raise ValueError(f"bex_bogg_clone_summon requires numeric {key}")
        try:
            ranks = [float(n) for n in str(value).split()]
        except ValueError as err:
            raise ValueError(f"bex_bogg_clone_summon.{key} needs numeric values") from err
        if len(ranks) not in (1, 3) or any(not isfinite(n) or n < 0 for n in ranks):
            raise ValueError(f"bex_bogg_clone_summon.{key} needs one or three nonnegative finite values")
        if key in {"duration", "damage_tick_rate", "shard_horror_threshold", "shard_horror_duration",
                   "mirror_pending_duration", "minimum_hp", "move_speed", "damage_radius"} and min(ranks) <= 0:
            raise ValueError(f"bex_bogg_clone_summon.{key} must be positive")
        if key in {"shard_horror_cap", "clone_cap"} and type(value) is not int:
            raise ValueError(f"bex_bogg_clone_summon.{key} must be an integer")
    if values["clone_cap"] not in (1, 2):
        raise ValueError("bex_bogg_clone_summon.clone_cap must be 1 or 2")
    if not 0 <= values["roll_tumble_ratio"] <= 1:
        raise ValueError("bex_bogg_clone_summon.roll_tumble_ratio must be between 0 and 1")
    if not 0 <= values["roll_start_tilt"] < 90:
        raise ValueError("bex_bogg_clone_summon.roll_start_tilt must be in [0, 90) degrees")
    if 0 < pi * values["roll_radius"] <= values["move_speed"] * values["damage_tick_rate"]:
        raise ValueError("bex_bogg_clone_summon.roll_radius must be 0 or allow less than half a turn per damage pulse")
    if not values["resistance_floor"] <= values["resistance_cap"] <= 100:
        raise ValueError("bex_bogg_clone_summon requires 0 ≤ resistance_floor ≤ resistance_cap ≤ 100")


def _validate_pulse_values(oid: str, values: dict[str, Any]) -> None:
    def amount(key: str, *, percent: bool = False, positive: bool = False) -> float:
        value = values.get(key)
        if type(value) not in (int, float) or not isfinite(value) or value < 0:
            raise ValueError(f"{oid}.{key} must be a nonnegative finite number")
        if positive and value == 0:
            raise ValueError(f"{oid}.{key} must be positive")
        if percent and value > 100:
            raise ValueError(f"{oid}.{key} cannot exceed 100 percent")
        return value

    if oid == "bloodseeker_blood_mist_scepter":
        stop = amount("stop_hp_pct", percent=True)
        off = amount("ai_off_hp_pct", percent=True)
        on = amount("ai_on_hp_pct", percent=True)
        if not stop <= off < on:
            raise ValueError(f"{oid} requires stop_hp_pct <= ai_off_hp_pct < ai_on_hp_pct")
    elif oid == "lifestealer_parasitic_frenzy":
        amount("pulse_heal_pct", percent=True)
    elif oid == "lc_cauterizing_brand":
        amount("barrier_pct")
        amount("lifesteal_pct", percent=True)
        amount("max_range", positive=True)
        amount("buff_duration", positive=True)
        if amount("icd", positive=True) < 0.1:
            raise ValueError(f"{oid}.icd requires at least 0.1 seconds")


def load_ability_overhauls(data_dir: Path) -> list[dict[str, Any]]:
    """An omitted runtime ability hooks the original spell. Explicit replacements retain their IDs."""
    path = data_dir / "balance" / "ability_overhauls.json"
    defaults, rows = _catalog(path, "overhauls", "defaults", {"linked_abilities", "unlock_level", "bonus_max_level"})
    seen_ids: set[str] = set()
    seen_targets: set[str] = set()
    seen_runtimes: set[str] = set()
    for i, row in enumerate(rows):
        row.setdefault("runtime_ability", row.get("target_ability"))
        for key, value in defaults.items():
            row.setdefault(key, value.copy() if isinstance(value, list) else value)
        for key in ("id", "hero_npc", "target_ability", "runtime_ability", "script_file"):
            if not isinstance(row.get(key), str) or not row[key].strip():
                raise ValueError(f"{path}.overhauls[{i}] requires a non-empty {key}")
        oid = row["id"].strip()
        tgt_ab = row["target_ability"].strip()
        rt_ab = row["runtime_ability"].strip()
        links = row["linked_abilities"]
        if not isinstance(links, list) or not all(isinstance(name, str) and name.strip() for name in links):
            raise ValueError(f"Expected a list of linked abilities on {oid!r} in {path}")
        for key in ("unlock_level", "bonus_max_level"):
            if type(row[key]) is not int or row[key] < 0:
                raise ValueError(f"Expected a non-negative integer {key} on {oid!r} in {path}")
        unknown_keys = set(row.keys()) - _ALLOWED_OVERHAUL_ROW_KEYS
        if unknown_keys:
            raise ValueError(f"Unknown overhaul keys {sorted(unknown_keys)!r} on {oid!r} in {path}")
        if rt_ab != tgt_ab and not rt_ab.startswith("ot_"):
            raise ValueError(f"Expected runtime_ability == target_ability or 'ot_*' on {oid!r} in {path}")
        if oid in seen_ids:
            raise ValueError(f"Duplicate overhaul id {oid!r} in {path}")
        if tgt_ab in seen_targets:
            raise ValueError(f"Duplicate target_ability {tgt_ab!r} on {oid!r} in {path}")
        if rt_ab in seen_runtimes:
            raise ValueError(f"Duplicate runtime_ability {rt_ab!r} on {oid!r} in {path}")
        en = row.get("en")
        if not isinstance(en, list) or len(en) != 2:
            raise ValueError(f"Expected an English title and description on {oid!r} in {path}")
        if not isinstance(row.get("vals"), dict) or not row["vals"]:
            raise ValueError(f"Expected non-empty vals dict on {oid!r} in {path}")
        if oid in _DRUID_BIRTH:
            _validate_druid_birth(row)
        elif oid == "pa_fan_of_knives_veil":
            if (row["hero_npc"] != "npc_dota_hero_phantom_assassin"
                    or tgt_ab != "phantom_assassin_blur"
                    or rt_ab != "ot_phantom_assassin_blur"
                    or row.get("birth_slot") != "innate0"
                    or "DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE" not in str(row.get("behavior") or "")):
                raise ValueError(f"{oid} requires birth_slot='innate0' and DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE on PA Blur")
            if len(str(row.get("cooldown") or "").split()) != 1:
                raise ValueError(f"{oid}.cooldown must be a single scalar for MaxLevel 1 innate")
            for k in ("blur_cooldown", "mirage_charges", "veil_cut_pct"):
                if not isinstance(row["vals"].get(k), dict):
                    raise ValueError(f"{oid}.{k} must be a hero_levelup object")
        elif oid == "skywrath_shield_of_the_scion":
            if (row["hero_npc"] != "npc_dota_hero_skywrath_mage"
                    or tgt_ab != "skywrath_mage_shield_of_the_scion"
                    or rt_ab != "ot_skywrath_mage_shield_of_the_scion"
                    or row.get("birth_slot") != "innate0"
                    or "DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE" not in str(row.get("behavior") or "")
                    or "DOTA_ABILITY_BEHAVIOR_INNATE_UI" not in str(row.get("behavior") or "")
                    or "DOTA_ABILITY_BEHAVIOR_PASSIVE" not in str(row.get("behavior") or "")):
                raise ValueError(
                    f"{oid} requires birth_slot='innate0' and passive innate behavior on Skywrath Shield of the Scion"
                )
            req_scion_keys = {
                "bonus_intelligence", "armor_per_stack", "stack_duration",
                "max_stacks", "icd", "hero_stacks", "creep_stacks",
            }
            if set(row["vals"]) != req_scion_keys:
                raise ValueError(f"{oid} requires exact Shield of the Scion keys {sorted(req_scion_keys)}")
            for sk in req_scion_keys:
                sval = exact(row["vals"][sk])
                if sval < 0 or (sk in ("stack_duration", "max_stacks", "hero_stacks") and sval <= 0):
                    raise ValueError(f"{oid}.{sk} has invalid value {row['vals'][sk]!r}")
                if sk in ("max_stacks", "hero_stacks", "creep_stacks") and sval.denominator != 1:
                    raise ValueError(f"{oid}.{sk} must be a whole integer, got {row['vals'][sk]!r}")
        elif "birth_slot" in row:
            raise ValueError(f"{oid}.birth_slot has no matching replacement in {path}")
        _validate_pulse_values(oid, row["vals"])
        if oid == "oracle_diviners_deck":
            for key in ("omen_duration", "omen_radius", "omen_search_radius",
                        "ruin_burst_pct", "ruin_min_damage", "grace_barrier_pct", "grace_heal_pct"):
                value = row["vals"].get(key)
                if type(value) not in (int, float) or not isfinite(value) or value < 0:
                    raise ValueError(f"{oid}.{key} must be a nonnegative finite number")
                if key in ("omen_duration", "omen_radius", "omen_search_radius") and value <= 0:
                    raise ValueError(f"{oid}.{key} must be positive")
                if key == "grace_barrier_pct" and value > 100:
                    raise ValueError(f"{oid}.{key} must be in [0, 100]")
        if oid == "bex_bogg_clone_summon":
            _validate_bogg(row["vals"])
        if oid == "slardar_riptide_crush":
            _validate_riptide_crush(row["vals"])
        if oid == "slardar_corrosive_tide":
            _validate_corrosive_tide(row["vals"])
        # Validate numeric rank strings and hero_levelup tables at vanilla 1x scale.
        for key in ("mana_cost", "ability_damage"):
            if row.get(key) is not None:
                row[key] = validate_ability_value(rt_ab, key, row[key])
        row["vals"] = {key: validate_ability_value(rt_ab, key, value)
                       for key, value in row["vals"].items()}
        seen_ids.add(oid)
        seen_targets.add(tgt_ab)
        seen_runtimes.add(rt_ab)
    if missing := _DRUID_BIRTH.keys() - seen_ids:
        raise ValueError(f"{path} missing Lone Druid birth slots for {sorted(missing)}")
    return rows
