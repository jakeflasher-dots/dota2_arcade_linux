"""Curated ability extras, native KV patches and hero hook constants (vanilla 1x scale)."""

from __future__ import annotations

from functools import cache
import math
from pathlib import Path
import tomllib
from typing import Any

from codegen_common import source_float

from .numeric_rules import decimal_text, exact, number, rules

_SOURCE = Path(__file__).resolve().parents[2] / "data/balance/ability_extras.toml"

ATTRIBUTES = (
    "AttributeBaseStrength",
    "AttributeBaseAgility",
    "AttributeBaseIntelligence",
    "AttributeStrengthGain",
    "AttributeAgilityGain",
    "AttributeIntelligenceGain",
)
UNIT_COMBAT = (
    "StatusHealth",
    "StatusHealthRegen",
    "StatusMana",
    "StatusManaRegen",
    "AttackDamageMin",
    "AttackDamageMax",
)
# Native summon specials that initialize the summon's base magic resistance.
_BASE_RESISTANCE_KEYS: frozenset[str] = frozenset({
    "bear_magic_resistance",
    "hawk_base_magic_resist",
    "eidolon_magic_resist",
})
_HERO_LEVELUP_KEYS: frozenset[str] = frozenset({
    "value",
    "hero_levelup",
    "levelup_interval",
    "levelup_max",
})


@cache
def catalog() -> dict[str, Any]:
    with _SOURCE.open("rb") as stream:
        cfg = tomllib.load(stream, parse_float=source_float)
    expected = {"summons", "extras", "helperUnits", "mechanics"}
    if cfg.keys() != expected:
        raise ValueError(f"{_SOURCE}: expected tables {sorted(expected)}")
    summons = cfg["summons"]
    if not isinstance(summons, dict) or summons.keys() != {"families"} or not isinstance(summons["families"], str):
        raise ValueError(f"{_SOURCE}: [summons] requires string table families")
    for name, keys in (
        ("invoker_deafening_blast_ad", {"damage", "AbilityManaCost"}),
        ("visage_lurker", {"max_stacks", "stack_gain_time", "cooldown_speed_per_stack", "linger_duration"}),
    ):
        if set(cfg["extras"].get(name, {})) != keys:
            raise ValueError(f"{_SOURCE}: extras.{name} requires exactly {sorted(keys)} for KV and tooltips")
    lurker = {k: exact(v) for k, v in cfg["extras"]["visage_lurker"].items()}
    if (
        lurker["max_stacks"].denominator != 1
        or lurker["max_stacks"] < 1
        or lurker["stack_gain_time"] <= 0
        or lurker["cooldown_speed_per_stack"] < 0
        or lurker["linger_duration"] < 0
    ):
        raise ValueError(
            f"{_SOURCE}: visage_lurker needs positive whole stacks, a positive interval and nonnegative speed/linger"
        )
    for npc, row in cfg["helperUnits"].items():
        if not isinstance(row, dict) or not row or set(row) - set(UNIT_COMBAT):
            raise ValueError(f"{_SOURCE}: invalid helper unit fields for {npc}")
        for key, value in row.items():
            if type(value) not in (int, float) or not math.isfinite(value) or exact(value) < 0 or (
                key == "StatusHealth" and not value
            ):
                raise ValueError(f"{_SOURCE}: invalid combat amount for {npc}.{key}")
    if not isinstance(cfg["mechanics"], dict) or not cfg["mechanics"]:
        raise ValueError(f"{_SOURCE}: [mechanics] must be a nonempty table")
    return cfg


def _validate_hero_levelup_dict(value: dict[str, Any]) -> None:
    keys = set(value)
    if "value" not in keys or "hero_levelup" not in keys or not keys <= _HERO_LEVELUP_KEYS:
        raise ValueError(
            f"hero_levelup table requires 'value', 'hero_levelup' and optional interval/max, got {sorted(keys)}"
        )
    for k in ("value", "hero_levelup"):
        toks = str(value[k]).split()
        if len(toks) != 1:
            raise ValueError(f"hero_levelup.{k} requires a single numerical value, got {value[k]!r}")
        number(exact(toks[0]))
    for k in ("levelup_interval", "levelup_max"):
        if k in value:
            toks = str(value[k]).split()
            if len(toks) != 1:
                raise ValueError(f"hero_levelup.{k} requires a single positive integer, got {value[k]!r}")
            iv = exact(toks[0])
            if iv.denominator != 1 or iv < 1:
                raise ValueError(f"hero_levelup.{k} must be a positive integer, got {value[k]!r}")


def validate_ability_value(name: str, key: str, value: Any) -> Any:
    """Validate an authored ability rank series or hero_levelup table without scaling."""
    try:
        if isinstance(value, dict):
            _validate_hero_levelup_dict(value)
            return value
        if isinstance(value, bool):
            raise ValueError("boolean value is not numeric")
        raw = value if isinstance(value, (tuple, list)) else str(value).split()
        if not raw:
            raise ValueError("missing rank values")
        for token in raw:
            number(exact(token))
        return value
    except (ValueError, TypeError, OverflowError) as exc:
        raise ValueError(f"{name}.{key}: invalid numeric value {value!r}") from exc


def extra_values(name: str) -> dict[str, str | dict[str, str]]:
    fields = catalog()["extras"].get(name)
    if not fields:
        raise ValueError(f"{_SOURCE}: missing extras.{name} for KV and tooltips")
    result: dict[str, str | dict[str, str]] = {}
    for key, value in fields.items():
        validated = validate_ability_value(name, key, value)
        if isinstance(validated, dict):
            norm_block: dict[str, str] = {"value": decimal_text(validated["value"])}
            hl_raw = str(validated["hero_levelup"]).strip()
            hl_num = exact(hl_raw)
            hl_prefix = "+" if hl_raw.startswith("+") and hl_num > 0 else ""
            norm_block["hero_levelup"] = hl_prefix + decimal_text(hl_num)
            for opt_k in ("levelup_interval", "levelup_max"):
                if opt_k in validated:
                    norm_block[opt_k] = decimal_text(exact(str(validated[opt_k]).strip()))
            result[key] = norm_block
        elif isinstance(validated, (str, int, float)):
            result[key] = " ".join(decimal_text(n) for n in str(validated).split())
        else:
            raise ValueError(f"{_SOURCE}: extras.{name}.{key} requires numerical KV ranks or hero_levelup table")
    return result


def unit_fields(source: dict[str, Any]) -> dict[str, int | float]:
    """Return only the global base magic resistance override, leaving retail 1x unit stats untouched."""
    del source
    return {"MagicalResistance": rules()["baseMagicResistancePct"]}


def patch_native_definition(
    name: str,
    definition: dict[str, Any],
    disabled: tuple[str, ...],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Return a patched read model and minimal KV override patch for a native ability."""
    if definition.get("AbilitySpecial"):
        raise ValueError(f"{name}.AbilitySpecial: legacy AbilitySpecial block is unsupported")
    result = dict(definition)
    patch: dict[str, Any] = {}
    values = definition.get("AbilityValues")
    if isinstance(values, dict):
        patched: dict[str, Any] = {}
        base_mr = rules()["baseMagicResistancePct"]
        for key, raw in values.items():
            if key in disabled:
                if isinstance(raw, dict):
                    converted: Any = dict(raw)
                    converted["value"] = "0"
                    if "hero_levelup" in converted:
                        converted["hero_levelup"] = "0"
                    for bk in list(converted):
                        if bk.startswith(("special_bonus_", "ad_special_bonus_")):
                            converted[bk] = "=0"
                else:
                    converted = "0"
            elif name == "special_bonus_attributes" and key == "value":
                # Valve's hidden all-stat talent stores cumulative grants.
                ranks = int(definition["MaxLevel"])
                step = exact(rules()["trainingPerRank"])
                amount = " ".join(decimal_text(number(step * i)) for i in range(1, ranks + 1))
                converted = {**raw, "value": amount} if isinstance(raw, dict) else amount
            elif key in _BASE_RESISTANCE_KEYS:
                mr_text = decimal_text(base_mr)
                if isinstance(raw, dict):
                    converted = {**raw, "value": mr_text}
                elif isinstance(raw, str):
                    converted = mr_text
                else:
                    converted = base_mr
            else:
                converted = raw
            patched[key] = converted
            if converted != raw:
                patch.setdefault("AbilityValues", {})[key] = converted
        result["AbilityValues"] = patched
    return result, patch


def hook_values() -> dict[str, int | float]:
    """Validate and emit hero hook constants from [mechanics] plus boggMana at vanilla 1x scale."""
    result: dict[str, int | float] = {}
    for key, raw in catalog()["mechanics"].items():
        if type(raw) not in (int, float) or not math.isfinite(raw) or exact(raw) < 0:
            raise ValueError(f"{_SOURCE}: invalid mechanics.{key} ({raw!r}) for hero hook")
        result[key] = raw
    for key in ("uproarDamageFloor", "wraithOverhealFloor", "summonMinHealth"):
        if key not in result or result[key] <= 0:
            raise ValueError(f"{_SOURCE}: mechanics.{key} needs a positive value")
    result["boggMana"] = number(exact(catalog()["helperUnits"]["npc_ot_bex_bogg_shuggoth"]["StatusMana"]))
    return result
