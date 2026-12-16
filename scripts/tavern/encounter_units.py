"""Resolve encounter source units once before rendering KV, server data or HUD text."""
from __future__ import annotations

import math
from typing import Any

from .numeric_scale import attribute, combat, coefficient, rules


def _convert(row: dict[str, Any], fields: str, source: str, *, attr: bool = False) -> None:
    converter = attribute if attr else combat
    for field in fields.split():
        raw = row.get(field)
        if type(raw) not in (int, float) or not math.isfinite(raw):
            raise ValueError(f"{source}.{field}: expected finite {'attribute' if attr else 'combat'} units")
        value = converter(raw)
        if not math.isfinite(value) or (raw != 0 and value == 0):
            raise ValueError(f"{source}.{field}: value {raw!r} cannot be represented in the encounter catalog")
        row[field] = value


def normalize_director(server: dict[str, Any]) -> None:
    """Prices, valuation units, budget weights, direct bossStats and all time/ratio inputs stay unchanged."""
    group_labels = (
        ("encounters", "director_curves.encounters"),
        ("tactical", "tactical_rules.combatThresholds"),
        ("unitCombat", "unit_mechanics.unitCombat"),
    )
    for group, label in group_labels:
        values = server[group]
        if not isinstance(values, dict) or not values:
            raise ValueError(f"{label} must be a nonempty table")
        _convert(values, " ".join(values), label)
        for key, value in values.items():
            if value < 0:
                raise ValueError(f"{label}.{key} must be nonnegative in source combat units")
    troop = server["unitCombat"]
    for field in ("shieldCapacity", "injuryCapacity", "injuryHalf", "maxHealthBonusHeroCap", "maxHealthBonusCreepCap"):
        if troop[field] <= 0:
            raise ValueError(f"unit_mechanics.unitCombat.{field} must be positive")
    if min(troop["shardMinimumDamage"], troop["skeletonMinimumDamage"]) < troop["summonSpread"]:
        raise ValueError("unit_mechanics.unitCombat.summonSpread cannot exceed the minimum summon attack")
    status = server["unitStatus"]
    if not isinstance(status, dict) or not status:
        raise ValueError("unit_mechanics.unitStatus must be a nonempty table")
    for key, value in status.items():
        if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
            raise ValueError(f"unit_mechanics.unitStatus.{key} must be nonnegative and finite")
        if (key.endswith("StackCap") or key == "stackDecayFlat") and (type(value) is not int or value < 1):
            raise ValueError(f"unit_mechanics.unitStatus.{key} requires a positive whole number")
        if (key.endswith("Duration") or key in ("iceHalf", "injuryDecayInterval")) and value <= 0:
            raise ValueError(f"unit_mechanics.unitStatus.{key} must be positive")
        if (key.endswith("DecayPct") or key == "slowPct") and value > 100:
            raise ValueError(f"unit_mechanics.unitStatus.{key} must not exceed 100%")
    for name in ("teamWeightHealth", "frontlineHealth", "supportWeightHealth", "assassinEhp", "minimumTargetEhp",
                 "netDrainMinimum", "reserveHitScale", "casterTargetScale", "attackWeight", "healthWeight",
                 "currentHealthWeight", "areaHealthWeight"):
        if server["tactical"][name] <= 0:
            raise ValueError(f"tactical_rules.combatThresholds.{name} is a divisor and must be positive")
    weights = server.pop("tacticalWeights")
    if not isinstance(weights, dict) or not weights:
        raise ValueError("tactical_rules.combatWeights must be a nonempty table")
    for key, value in weights.items():
        if type(value) not in (int, float) or not math.isfinite(value) or value < 0 or key in server["tactical"]:
            raise ValueError(f"tactical_rules.combatWeights.{key}: expected one unique nonnegative finite value")
        server["tactical"][key] = coefficient(value, "combat", "scalar")
    if min(server["encounters"]["initialPhysicalDamage"], server["encounters"]["initialMagicalDamage"],
           server["encounters"]["initialPureDamage"]) <= 0:
        raise ValueError("director_curves.encounters initial damage priors must be positive")
    if server["encounters"]["churnHpFloor"] <= 0:
        raise ValueError("director_curves.encounters.churnHpFloor must be positive")


def _role_stats(stats: dict[str, Any], source: str) -> None:
    if "mr" in stats or "mag_res" in stats:
        raise ValueError(
            f"{source}: do not author 'mr'/'mag_res' on units or BOSS_BASES; "
            "base magic resistance is controlled globally by "
            "data/balance/combat_and_scaling.toml [server.numericRules].baseMagicResistancePct"
        )
    flat = "hp hp_regen atk_min atk_max mana mana_regen"
    unknown = stats.keys() - set(flat.split()) - {"armor", "bat", "level"}
    if unknown:
        raise ValueError(f"{source}: unclassified creature stat units for KV and server {sorted(unknown)}")
    _convert(stats, flat, source)
    if stats["hp"] <= 0 or stats["atk_min"] < 0 or stats["atk_max"] < stats["atk_min"] or stats["mana"] < 0:
        raise ValueError(f"{source}: invalid health, mana or attack bounds")
    stats["mr"] = rules()["baseMagicResistancePct"]


def normalize_unit(row: dict[str, Any]) -> None:
    uid = row["uid"]
    if "mr" in row or "mag_res" in row:
        raise ValueError(
            f"data/units/{uid}: do not author 'mr'/'mag_res'; "
            "base magic resistance is controlled globally by "
            "data/balance/combat_and_scaling.toml [server.numericRules].baseMagicResistancePct"
        )
    if row.get("health_unit") not in (None, "hits"):
        raise ValueError(f"data/units/{uid}.health_unit must be absent for HP or hits for a hit counter")
    if "stats" in row:
        _role_stats(row["stats"], f"data/units/{uid}.stats")
    elif row.get("role") != "UTILITY_UNIT":
        fields = "hp_regen base_atk atk_max mana"
        if "mana_regen" in row:
            fields += " mana_regen"
        # Shatter props and Brood Clutch count attacks. Other units consume HP.
        if row.get("health_unit") != "hits":
            fields += " base_hp"
        elif type(row["base_hp"]) is not int or row["base_hp"] <= 0:
            raise ValueError(f"units_constructs.jsonl {uid}.base_hp must be a positive hit count")
        _convert(row, fields, f"units_constructs.jsonl {uid}")
        if row["base_hp"] <= 0 or row["mana"] < 0 or not 0 <= row["base_atk"] <= row["atk_max"]:
            raise ValueError(f"units_constructs.jsonl {uid} invalid HP, mana or attack order")
        row["mag_res"] = rules()["baseMagicResistancePct"]


def normalize_boss_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    for row in rows:
        kind = row["kind"]
        if kind == "BOSS_BASES":
            for key, role in row["roles"].items():
                _role_stats(role, f"boss_and_gauntlets.jsonl BOSS_BASES.{key}")
        elif kind == "ACT_SCALING":
            for key in ("TANK", "ASSASSIN"):
                _convert(row[key], "hpFloor attackFloor attackSpread", f"ACT_SCALING.{row['act_tier']}.{key}")
        elif kind == "MIRAGE_RULES":
            row["boss_hp_floor_by_act"] = [combat(v) for v in row["boss_hp_floor_by_act"]]
    return rows


def normalize_encounter(row: dict[str, Any]) -> None:
    kind = row["kind"]
    if kind == "STAT_PROFILE":
        obsolete = {"hp_per_round", "atk_per_round", "preserve_base_damage"} & row.keys()
        if obsolete:
            raise ValueError(f"{kind}.{row['id']}: obsolete STAT_PROFILE fields {sorted(obsolete)} must be removed")
        _convert(row, "hp_floor atk_floor atk_spread mana_min", f"{kind}.{row['id']}")
    elif kind == "EDICT":
        params = row["params"]
        # The catalog explicitly identifies flat effects alongside ratio, geometry and timing data.
        fields = row.get("combat_fields", [])
        if not isinstance(fields, list) or not all(isinstance(k, str) and k in params for k in fields) or len(set(fields)) != len(fields):
            raise ValueError(f"EDICT.{row['id']}.combat_fields needs unique combat keys")
        for key in params:
            if type(params[key]) not in (int, float) or not math.isfinite(params[key]):
                raise ValueError(f"EDICT.{row['id']}.{key}: expected a finite parameter")
            if key in fields and ("Pct" in key or key.endswith(("Radius", "Sec", "Range", "Dist", "Pips", "Speed"))):
                raise ValueError(f"EDICT.{row['id']}.{key}: a fraction, count, time or distance cannot be a flat amount")
            is_amount = key.endswith(("Dmg", "Damage", "Dps", "damageCap", "BaseHp", "MinHp", "MinAttack",
                                        "backlashCap", "barrierFloor", "estimatedBonus"))
            if key not in fields and "Pct" not in key and is_amount:
                raise ValueError(f"EDICT.{row['id']}.{key}: classify combat units before emitting tooltip and server data")
        _convert(params, " ".join(fields), f"EDICT.{row['id']}")
