"""One-way conversion at authoring boundaries. All inputs are in source units."""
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
_SCALE_KEYS = {"combatDivisor", "attributeDivisor"}
_ATTRIBUTE_RATES = ("hpPerStr", "manaPerInt", "primaryDamage", "universalDamage")
_BUILTIN_REGEN_RATES = ("hpRegenPerStr", "manaRegenPerInt")
_RULE_KEYS = {"baseMagicResistancePct", "innateMeleeBlockPct", "maximumAttackSpeed",
              "baseHealth", "baseMana", "trainingPerRank", "armorNumerator", "armorDenominator",
              "speedPerAgi", "damageCarryCutoff", *_ATTRIBUTE_RATES, *_BUILTIN_REGEN_RATES}


def validate_settings(units: dict, config: dict) -> None:
    for label, table, keys in (("server.numericScale", units, _SCALE_KEYS),
                               ("server.numericRules", config, _RULE_KEYS)):
        if not isinstance(table, dict) or table.keys() != keys:
            raise ValueError(f"{label} requires exactly {sorted(keys)}")
        for key, value in table.items():
            where = f"{label}.{key}"
            if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
                raise ValueError(f"{where} must be a nonnegative finite number")
            if key in _SCALE_KEYS | {"maximumAttackSpeed", "armorDenominator"}:
                if type(value) is not int or not 1 <= value <= 2**31 - 1:
                    raise ValueError(f"{where} requires a positive signed 32-bit integer")
            if key == "innateMeleeBlockPct" and type(value) is not int:
                raise ValueError(f"{where} requires an integer percentage for SetInnateMeleeDamageBlockPercent")
            if key.endswith("Pct") and value > 100:
                raise ValueError(f"{where} cannot exceed 100%")
            if key == "baseHealth" and value <= 0:
                raise ValueError(f"{where} must be positive")


@cache
def _settings() -> tuple[dict, dict]:
    with _CONFIG.open("rb") as stream:
        doc = tomllib.load(stream, parse_float=source_float)
    units = doc["server"].get("numericScale")
    config = doc["server"].get("numericRules")
    validate_settings(units, config)
    return units, config


def scale() -> dict[str, int]:
    return _settings()[0]


def rules() -> dict[str, int | float]:
    return _settings()[1]


def exact(value: Any) -> Fraction:
    """Parse rank strings and decimal authoring values without binary arithmetic."""
    if isinstance(value, Fraction):
        return value
    try:
        return Fraction(str(value))
    except (ValueError, ZeroDivisionError) as exc:
        raise ValueError(f"Expected a finite numeric source value, got {value!r}") from exc


def number(value: Fraction) -> int | float:
    """Quantize only to the actual numeric representation of the Lua/JS consumer."""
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


def _divisor(unit: str) -> int:
    if unit == "scalar":
        return 1
    if unit in ("combat", "attribute"):
        return scale()[unit + "Divisor"]
    raise ValueError(f"Unclassified numerical unit {unit!r}")


def quantize_int_fraction(raw: Fraction, *, minimum: int = 0) -> int:
    """Round-half-up away from zero to an exact integer, preserving zero and clamping nonzero magnitude to minimum."""
    if type(minimum) is not int or minimum < 0:
        raise ValueError(f"quantize_int_fraction minimum must be a nonnegative integer, got {minimum!r}")
    if raw == 0:
        return 0
    sign = -1 if raw < 0 else 1
    rounded = int((abs(raw) + Fraction(1, 2)).__floor__())
    if minimum > 0:
        rounded = max(minimum, rounded)
    return sign * rounded


def quantize_fraction(raw: Fraction) -> int | float:
    """Magnitude-guarded clean quantization for shrunk combat/attribute values:
    - |val| >= 1.0       -> exact integer (round-half-up)
    - 0.1 <= |val| < 1.0 -> clean 1 decimal (round-half-up to 0.1)
    - 0 < |val| < 0.1    -> clean 2 decimals (round-half-up to 0.01, min 0.01)
    - val == 0           -> 0
    """
    if raw == 0:
        return 0
    sign = -1 if raw < 0 else 1
    mag = abs(raw)
    if mag >= 1:
        return sign * int((mag + Fraction(1, 2)).__floor__())
    if mag >= Fraction(1, 10):
        tenths = int((mag * 10 + Fraction(1, 2)).__floor__())
        if tenths >= 10:
            return sign * 1
        return number(Fraction(sign * tenths, 10))
    hundredths = max(1, int((mag * 100 + Fraction(1, 2)).__floor__()))
    if hundredths >= 10:
        return number(Fraction(sign * 1, 10))
    return number(Fraction(sign * hundredths, 100))


def coefficient(value: Any, input_unit: str, output_unit: str) -> int | float:
    return number(exact(value) * _divisor(input_unit) / _divisor(output_unit))


def combat(value: Any) -> int | float:
    return quantize_fraction(exact(value) / _divisor("combat"))


def combat_int(value: Any, *, minimum: int = 0) -> int:
    return quantize_int_fraction(exact(value) / _divisor("combat"), minimum=minimum)


def attribute(value: Any) -> int | float:
    return quantize_fraction(exact(value) / _divisor("attribute"))


def attribute_int(value: Any, *, minimum: int = 0) -> int:
    return quantize_int_fraction(exact(value) / _divisor("attribute"), minimum=minimum)


def whole_gold(value: Any, *, minimum: int = 0) -> int:
    """Validate a nonnegative whole-integer vanilla gold amount (no divisor)."""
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
        **{key: coefficient(raw[key], "attribute", "combat") for key in _ATTRIBUTE_RATES},
        **{key: number(exact(raw[key])) for key in _BUILTIN_REGEN_RATES},
        "armorPerAgi": coefficient(exact(raw["armorNumerator"]) / raw["armorDenominator"], "attribute", "scalar"),
        "speedPerAgi": coefficient(raw["speedPerAgi"], "attribute", "scalar"),
        "trainingPerRank": attribute(raw["trainingPerRank"]),
        "baseHealth": combat(raw["baseHealth"]),
        "baseMana": combat(raw["baseMana"]),
    }


def normalize_combat(server: dict, shared: dict) -> None:
    from .ability_units import ability_value

    validate_settings(server["numericScale"], server["numericRules"])
    shared["derivedStats"] = derived_stats()
    for key in ("enemyCmBaseHpFloor", "creepChampionMinBaseHp", "damageEventThreshold"):
        server[key] = combat(server[key])
    for key in ("hp", "attack"):
        stats = server["commanderCatalogStats"]
        stats[key] = combat(stats[key])
    for name, row in server["bossAbilityValues"].items():
        for key, value in row.items():
            row[key] = ability_value(name, key, value)
    mana = server["manaGain"]
    resources = {"referenceMin", "reference", "referenceMax", "minimum", "hurtMax",
                 "attackMax", "attackBase", "attackDamageCap", "ordinaryPerSec",
                 "milestonePerSec", "eliteActiveMinimum", "eliteActiveFill"}
    ratios = {"hurtManaFraction", "hurtDamageRatio", "attackDamageRatio", "hurtScaleMin", "hurtScaleMax",
              "attackScaleMin", "attackScaleMax", "attackInterval"}
    amounts = {"telemetryHealthReference", "zeroManaBossDamageCap", "zeroManaBreakBase",
               "zeroManaBreakPerRank", "lethalDamageBuffer", "arrowDamageCap", "hookDamageCap",
               "frostbiteAncientBase", "frostbiteAncientPerRank"}
    for section, keys, dimensional in (("manaGain", resources | ratios, resources),
                                       ("combatAmounts", amounts, amounts)):
        row = server[section]
        if row.keys() != keys:
            raise ValueError(f"{section} requires exactly {sorted(keys)}")
        for key, value in row.items():
            if type(value) not in (int, float) or value < 0:
                raise ValueError(f"{section}.{key} must be a nonnegative amount")
            if key in dimensional:
                row[key] = combat(value)
    if not (0 < mana["referenceMin"] <= mana["reference"] <= mana["referenceMax"]
            and mana["hurtScaleMin"] <= mana["hurtScaleMax"]
            and mana["attackScaleMin"] <= mana["attackScaleMax"]):
        raise ValueError("manaGain requires positive reference mana and ordered reference and scale ranges")

    hero = server["heroCombat"]
    required = {"cullingBase", "cullingPerRank", "cullingSurplus", "enchantDamage", "enchantPerRank",
                "assumptionMinimum", "unownedWardBase", "hauntDamage", "hauntPerRank", "reflectionMinimum",
                "maledictBase", "maledictPerRank", "protectedPactBase", "protectedPactPerRank",
                "protectedCreepBase", "protectedCreepPerRank", "duelRestorePerRank",
                "coilInitialMinimum", "coilBreakMinimum"}
    if hero.keys() != required:
        raise ValueError(f"Check heroCombat flat amounts: {sorted(required ^ hero.keys())}")
    for key, value in hero.items():
        if type(value) not in (int, float) or value < 0:
            raise ValueError(f"heroCombat.{key} must be a nonnegative amount")
        hero[key] = combat(value)
    eclipse = server["eclipse"]
    if "casterManaPerInt" in eclipse:
        raise ValueError("eclipse.casterManaPerInt is derived from server.numericRules.manaPerInt")
    if set(eclipse) != {"targetManaPerInt", "targetIntLimit", "statMultiplierThreshold"}:
        raise ValueError("eclipse requires exactly targetManaPerInt, targetIntLimit and statMultiplierThreshold")
    mana_per_int = server["numericRules"]["manaPerInt"]
    if type(mana_per_int) not in (int, float) or mana_per_int <= 0:
        raise ValueError("numericRules.manaPerInt must be positive to derive eclipse.casterManaPerInt")
    eclipse["casterManaPerInt"] = coefficient(mana_per_int, "attribute", "combat")
    if type(eclipse["targetManaPerInt"]) not in (int, float) or eclipse["targetManaPerInt"] <= 0:
        raise ValueError("eclipse.targetManaPerInt must be positive")
    eclipse["targetManaPerInt"] = coefficient(eclipse["targetManaPerInt"], "attribute", "combat")
    if not 0 <= eclipse["targetIntLimit"] <= 1 or eclipse["statMultiplierThreshold"] <= 0:
        raise ValueError("eclipse requires targetIntLimit in [0,1] and a positive threshold")
    eclipse["damagePerAttributeScale"] = coefficient(1, "attribute", "combat")
    basis = server["itemAttributeBasis"]
    for key in ("allMinimum", "primaryMinimum", "primaryMaximum", "allPerAttackSum", "primaryPerAttackSum",
                "universalShare"):
        if type(basis[key]) not in (int, float) or basis[key] < 0:
            raise ValueError(f"itemAttributeBasis.{key} must be a nonnegative amount")
        if key.endswith("PerAttackSum"):
            basis[key] = coefficient(basis[key], "combat", "attribute")
        elif key != "universalShare":
            basis[key] = attribute(basis[key])
    if basis["primaryMaximum"] < basis["primaryMinimum"]:
        raise ValueError("itemAttributeBasis.primaryMaximum must cover primaryMinimum")
