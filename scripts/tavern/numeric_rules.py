"""Vanilla 1x numeric rules and exact rational helpers for Lotus Ascent codegen."""
from __future__ import annotations

from decimal import Decimal
from fractions import Fraction
from functools import cache
import math
from pathlib import Path
import tomllib
from typing import Any

from codegen_common import source_float

_CONFIG = Path(__file__).resolve().parents[2] / "data/balance/combat_and_scaling.toml"
_ATTRIBUTE_RATES = ("hpPerStr", "manaPerInt", "primaryDamage", "universalDamage")
_BUILTIN_REGEN_RATES = ("hpRegenPerStr", "manaRegenPerInt")
_RULE_KEYS = {
    "baseMagicResistancePct",
    "innateMeleeBlockPct",
    "maximumAttackSpeed",
    "baseHealth",
    "baseMana",
    "trainingPerRank",
    "armorNumerator",
    "armorDenominator",
    "speedPerAgi",
    "damageCarryCutoff",
    *_ATTRIBUTE_RATES,
    *_BUILTIN_REGEN_RATES,
}
_TEMP_ATTR_SCALING_KEYS = {"spellAmpWeight", "itemPotencyWeight", "clampNegativeToZero"}


def validate_rules(config: dict) -> None:
    label = "server.numericRules"
    if not isinstance(config, dict) or config.keys() != _RULE_KEYS:
        raise ValueError(f"{label} requires exactly {sorted(_RULE_KEYS)}")
    for key, value in config.items():
        where = f"{label}.{key}"
        if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
            raise ValueError(f"{where} must be a nonnegative finite number")
        if key in {"maximumAttackSpeed", "armorDenominator"}:
            if type(value) is not int or not 1 <= value <= 2**31 - 1:
                raise ValueError(f"{where} requires a positive signed 32-bit integer")
        if key == "innateMeleeBlockPct" and type(value) is not int:
            raise ValueError(f"{where} requires an integer percentage for SetInnateMeleeDamageBlockPercent")
        if key.endswith("Pct") and value > 100:
            raise ValueError(f"{where} cannot exceed 100%")
        if key == "baseHealth" and value <= 0:
            raise ValueError(f"{where} must be positive")


@cache
def rules() -> dict[str, int | float]:
    with _CONFIG.open("rb") as stream:
        doc = tomllib.load(stream, parse_float=source_float)
    config = doc.get("server", {}).get("numericRules")
    validate_rules(config)
    return config


def exact(value: Any) -> Fraction:
    """Parse rank strings and decimal authoring values without binary arithmetic."""
    if isinstance(value, Fraction):
        return value
    try:
        return Fraction(str(value))
    except (ValueError, ZeroDivisionError) as exc:
        raise ValueError(f"Expected a finite numeric source value, got {value!r}") from exc


def number(value: Fraction) -> int | float:
    """Convert an exact Fraction to the Lua/JS numeric representation."""
    if value.denominator == 1 and abs(value.numerator) <= 2**53 - 1:
        return value.numerator
    result = float(value)
    if not math.isfinite(result) or (value and result == 0) or (value.denominator == 1 and result != value):
        raise ValueError(f"Unrepresentable gameplay value {value} for Lua/JS")
    return result


def decimal_text(value: Any) -> str:
    """KV1 plain decimal notation, retaining the entire round-trip significand."""
    v = number(exact(value))
    return str(v) if isinstance(v, int) else format(Decimal(str(v)), "f")


def whole_gold(value: Any, *, minimum: int = 0) -> int:
    """Validate a nonnegative whole-integer vanilla gold amount."""
    if type(minimum) is not int or minimum < 0:
        raise ValueError(f"whole_gold minimum must be a nonnegative integer, got {minimum!r}")
    raw = exact(value)
    if raw < 0:
        raise ValueError(f"Expected a nonnegative gold amount, got {value!r}")
    if raw.denominator != 1:
        raise ValueError(f"Expected a whole-integer gold amount, got {value!r}")
    val = int(raw.numerator)
    if val == 0:
        return 0
    if val < minimum:
        raise ValueError(f"Expected gold amount >= {minimum}, got {val}")
    return val


def derived_stats() -> dict[str, int | float]:
    raw = rules()
    return {
        **{key: number(exact(raw[key])) for key in _ATTRIBUTE_RATES},
        **{key: number(exact(raw[key])) for key in _BUILTIN_REGEN_RATES},
        "armorPerAgi": number(exact(raw["armorNumerator"]) / raw["armorDenominator"]),
        "speedPerAgi": number(exact(raw["speedPerAgi"])),
        "trainingPerRank": number(exact(raw["trainingPerRank"])),
        "baseHealth": number(exact(raw["baseHealth"])),
        "baseMana": number(exact(raw["baseMana"])),
    }


def validate_combat(server: dict, shared: dict) -> None:
    validate_rules(server["numericRules"])
    shared["derivedStats"] = derived_stats()

    temp_scaling = shared.get("tempAttrScaling")
    if not isinstance(temp_scaling, dict) or temp_scaling.keys() != _TEMP_ATTR_SCALING_KEYS:
        raise ValueError(f"shared.tempAttrScaling requires exactly {sorted(_TEMP_ATTR_SCALING_KEYS)}")
    for key in ("spellAmpWeight", "itemPotencyWeight"):
        val = temp_scaling[key]
        if type(val) not in (int, float) or not math.isfinite(val) or val < 0:
            raise ValueError(f"shared.tempAttrScaling.{key} must be a nonnegative finite number")
    if type(temp_scaling["clampNegativeToZero"]) is not bool:
        raise ValueError("shared.tempAttrScaling.clampNegativeToZero must be a boolean")

    for key in ("enemyCmBaseHpFloor", "damageEventThreshold"):
        val = server[key]
        if type(val) not in (int, float) or not math.isfinite(val) or val < 0:
            raise ValueError(f"{key} must be a nonnegative finite amount")

    mana = server["manaGain"]
    resources = {
        "referenceMin", "reference", "referenceMax", "minimum", "hurtMax",
        "attackMax", "attackBase", "attackDamageCap", "ordinaryPerSec",
        "milestonePerSec", "eliteActiveMinimum", "eliteActiveFill",
    }
    ratios = {
        "hurtManaFraction", "hurtDamageRatio", "attackDamageRatio", "hurtScaleMin",
        "hurtScaleMax", "attackScaleMin", "attackScaleMax", "attackInterval",
    }
    amounts = {
        "telemetryHealthReference", "zeroManaBossDamageCap", "zeroManaBreakBase",
        "zeroManaBreakPerRank", "lethalDamageBuffer", "arrowDamageCap", "hookDamageCap",
        "frostbiteAncientBase", "frostbiteAncientPerRank",
    }
    for section, keys in (("manaGain", resources | ratios), ("combatAmounts", amounts)):
        row = server[section]
        if not isinstance(row, dict) or row.keys() != keys:
            raise ValueError(f"{section} requires exactly {sorted(keys)}")
        for key, value in row.items():
            if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
                raise ValueError(f"{section}.{key} must be a nonnegative finite amount")
    if not (
        0 < mana["referenceMin"] <= mana["reference"] <= mana["referenceMax"]
        and mana["hurtScaleMin"] <= mana["hurtScaleMax"]
        and mana["attackScaleMin"] <= mana["attackScaleMax"]
    ):
        raise ValueError("manaGain requires positive reference mana and ordered reference and scale ranges")

    hero = server["heroCombat"]
    required = {
        "cullingBase", "cullingPerRank", "cullingSurplus", "enchantDamage", "enchantPerRank",
        "assumptionMinimum", "unownedWardBase", "hauntDamage", "hauntPerRank", "reflectionMinimum",
        "maledictBase", "maledictPerRank", "protectedPactBase", "protectedPactPerRank",
        "protectedCreepBase", "protectedCreepPerRank", "duelRestorePerRank",
        "coilInitialMinimum", "coilBreakMinimum",
    }
    if not isinstance(hero, dict) or hero.keys() != required:
        raise ValueError(f"Check heroCombat flat amounts: {sorted(required ^ set(hero))}")
    for key, value in hero.items():
        if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
            raise ValueError(f"heroCombat.{key} must be a nonnegative finite amount")

    eclipse = server["eclipse"]
    if "casterManaPerInt" in eclipse:
        raise ValueError("eclipse.casterManaPerInt is derived from server.numericRules.manaPerInt")
    if not isinstance(eclipse, dict) or set(eclipse) != {"targetManaPerInt", "targetIntLimit", "statMultiplierThreshold"}:
        raise ValueError("eclipse requires exactly targetManaPerInt, targetIntLimit and statMultiplierThreshold")
    mana_per_int = server["numericRules"]["manaPerInt"]
    if type(mana_per_int) not in (int, float) or mana_per_int <= 0:
        raise ValueError("numericRules.manaPerInt must be positive to derive eclipse.casterManaPerInt")
    eclipse["casterManaPerInt"] = number(exact(mana_per_int))
    if type(eclipse["targetManaPerInt"]) not in (int, float) or not math.isfinite(eclipse["targetManaPerInt"]) or eclipse["targetManaPerInt"] <= 0:
        raise ValueError("eclipse.targetManaPerInt must be positive")
    if not 0 <= eclipse["targetIntLimit"] <= 1 or eclipse["statMultiplierThreshold"] <= 0:
        raise ValueError("eclipse requires targetIntLimit in [0,1] and a positive threshold")
    eclipse["damagePerAttributeScale"] = 1

    basis = server["itemAttributeBasis"]
    expected_basis = {
        "allMinimum", "primaryMinimum", "primaryMaximum",
        "allPerAttackSum", "primaryPerAttackSum", "universalShare",
    }
    if not isinstance(basis, dict) or basis.keys() != expected_basis:
        raise ValueError(f"itemAttributeBasis requires exactly {sorted(expected_basis)}")
    for key in expected_basis:
        if type(basis[key]) not in (int, float) or not math.isfinite(basis[key]) or basis[key] < 0:
            raise ValueError(f"itemAttributeBasis.{key} must be a nonnegative finite amount")
    if basis["primaryMaximum"] < basis["primaryMinimum"]:
        raise ValueError("itemAttributeBasis.primaryMaximum must cover primaryMinimum")
