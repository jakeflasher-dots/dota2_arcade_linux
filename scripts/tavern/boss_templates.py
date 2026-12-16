"""One physical baseline per role for roster KV and encounter generation."""
from __future__ import annotations

import math
from typing import Any


def number(row: dict[str, Any], key: str, *, integer: bool = False, low: float = 0) -> float:
    v = row.get(key)
    if type(v) not in (int, float) or (integer and type(v) is not int) or not math.isfinite(v) or v < low:
        raise ValueError(f"Boss data requires {key} >= {low} ({'integer' if integer else 'number'}), got {v!r}")
    return v


def boss_bases(rows: list[dict[str, Any]]) -> dict[str, Any]:
    configs = [r for r in rows if r.get("kind") == "BOSS_BASES"]
    if len(configs) != 1:
        raise ValueError("boss_and_gauntlets.jsonl needs exactly one BOSS_BASES")
    base = configs[0]
    number(base, "tier", integer=True, low=1)
    number(base, "spawnLevel", integer=True, low=1)
    number(base, "arrivalLockSec")
    number(base, "spellPctPerLevel")
    correction = base["levelCorrection"]
    gap = number(correction, "maxLevelGap", integer=True)
    for k in ("hpPctPerLevel", "attackPctPerLevel"):
        if gap * number(correction, k) >= 100:
            raise ValueError(f"BOSS_BASES.levelCorrection.{k} can zero out combat stats")
    if set(base["roles"]) != {"TANK", "ASSASSIN"}:
        raise ValueError("BOSS_BASES.roles requires exactly TANK and ASSASSIN")
    for role, stats in base["roles"].items():
        for key in ("atk_min", "atk_max", "hp", "mana"):
            if number(stats, key) <= 0:
                raise ValueError(f"BOSS_BASES.{role}.{key} must be positive")
        number(stats, "armor")
        for key in ("bat", "hp_regen", "mana_regen"):
            number(stats, key)
        if stats["bat"] <= 0 or stats["atk_min"] > stats["atk_max"]:
            raise ValueError(f"Invalid {role} attack interval or damage bounds")
    return base


def apply_boss_bases(units: list[dict[str, Any]], rules: list[dict[str, Any]]) -> None:
    base = boss_bases(rules)
    for body in units:
        role = body.get("combat_role")
        if "stats" in body or "unit_tier" in body or role not in base["roles"]:
            raise ValueError(f"{body['uid']} needs a role and cannot override BOSS_BASES")
        body["stats"] = dict(base["roles"][role], level=base["spawnLevel"])
        body["unit_tier"] = base["tier"]
