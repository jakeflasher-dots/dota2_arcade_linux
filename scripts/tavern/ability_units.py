"""Dimensional conversions shared by KV, the native talent graph and Tavern.

Sources are in original units. Special keys are scoped to their ability where
readers disagree. Never use localized strings or a current live stat as input.
"""

from __future__ import annotations

from functools import cache
from pathlib import Path
import re
import tomllib
from typing import Any

from codegen_common import source_float

from .numeric_scale import (
    attribute,
    attribute_int,
    coefficient,
    combat,
    combat_int,
    decimal_text,
    exact,
    number,
    quantize_fraction,
    quantize_int_fraction,
    rules,
    scale,
)

_SOURCE = Path(__file__).resolve().parents[2] / "data/balance/ability_units.toml"
_TYPES = {
    "combat": ("scalar", "combat"),
    "attribute": ("scalar", "attribute"),
    "combatPerAttribute": ("attribute", "combat"),
    "scalarPerAttribute": ("attribute", "scalar"),
    "scalarPerCombat": ("combat", "scalar"),
    "attributePerCombat": ("combat", "attribute"),
    "scalar": ("scalar", "scalar"),
}
_DIMENSIONAL = re.compile(
    r"damage|dmg|heal|strength|agility|intelligen|intellect|mana|"
    r"(?:^|_)(?:hp|mp|str|agi|int|attr|attributes?|stats?|atk|dps)(?:_|$)|"
    r"barrier|shield|regen|burn|block|absorb|life_drain|threshold|restore|drain|base_attack|attack_bonus", re.I
)
_TOP_LEVEL = ("AbilityDamage", "AbilityManaCost", "AbilityHealthCost")
_EXACT_INT_KEYS = frozenset({
    "AbilityDamage",
    "AbilityManaCost",
    "AbilityManacost",
    "AbilityHealthCost",
    "mc",
    "mana_cost",
})
_ENGLISH_LABEL = re.compile(r'"DOTA_Tooltip_ability_([\w]+)"\s+"((?:\\.|[^"\\])*)"', re.I)
ATTRIBUTES = (
    "AttributeBaseStrength", "AttributeBaseAgility", "AttributeBaseIntelligence",
    "AttributeStrengthGain", "AttributeAgilityGain", "AttributeIntelligenceGain",
)
_BASE_ATTRIBUTES = frozenset({
    "AttributeBaseStrength", "AttributeBaseAgility", "AttributeBaseIntelligence",
})
UNIT_COMBAT = (
    "StatusHealth", "StatusHealthRegen", "StatusMana", "StatusManaRegen", "AttackDamageMin", "AttackDamageMax",
)
_UNIT_INT_COMBAT = frozenset({
    "StatusHealth", "StatusMana", "AttackDamageMin", "AttackDamageMax",
})


@cache
def catalog() -> dict[str, Any]:
    with _SOURCE.open("rb") as stream:
        cfg = tomllib.load(stream, parse_float=source_float)
    expected = {"fields", "fieldsUnchanged", "talents", "exceptions", "summons", "neutral",
                "extras", "helperUnits", "currency", "mechanics"}
    if cfg.keys() != expected:
        raise ValueError(f"{_SOURCE}: expected tables {sorted(expected)}")
    names: dict[str, str] = {}
    for kind, keys in (*cfg["fields"].items(), *cfg["fieldsUnchanged"].items()):
        if kind not in _TYPES and kind != "baseResistance":
            raise ValueError(f"{_SOURCE}: unknown ability dimension {kind!r}")
        for key in keys.split():
            if key in names:
                raise ValueError(f"{_SOURCE}: conflicting ability dimensions for {key} ({names[key]}, {kind})")
            names[key] = kind
    cfg["byKey"] = names
    cfg["gold"] = set(cfg["currency"]["amounts"].split())
    for name, row in cfg["exceptions"].items():
        for key, kind in row.items():
            if kind not in _TYPES and kind != "currency":
                raise ValueError(f"{_SOURCE}: {name}.{key} unknown dimension {kind!r} for KV")
    for key, value in cfg["neutral"].items():
        if exact(value) < 0:
            raise ValueError(f"{_SOURCE}: neutral.{key} must be a nonnegative amount in original combat units")
    for name, keys in (("invoker_deafening_blast_ad", {"damage", "AbilityManaCost"}),
                       ("ot_ec_familiar_stone_dive", {"slam_damage"})):
        if set(cfg["extras"].get(name, {})) != keys:
            raise ValueError(f"{_SOURCE}: extras.{name} requires exactly {sorted(keys)} for KV and tooltips")
    for npc, row in cfg["helperUnits"].items():
        if not row or set(row) - set(UNIT_COMBAT):
            raise ValueError(f"{_SOURCE}: invalid native unit fields for {npc}")
        for key, value in row.items():
            if exact(value) < 0 or (key == "StatusHealth" and not value):
                raise ValueError(f"{_SOURCE}: invalid combat amount for {npc}.{key}")
    return cfg


def _dimension(name: str, key: str, strict: bool) -> str:
    cfg = catalog()
    n = name.removeprefix("ad_")
    exception = cfg["exceptions"].get(n, cfg["exceptions"].get(n.removesuffix("_ad"), {})).get(key)
    if exception:
        return exception
    if currency_key(name, key):
        return "currency"
    if n.startswith("special_bonus_") and key in ("value", "value2"):
        for kind in ("scalar", "attribute", "combat"):
            if n.startswith(tuple(cfg["talents"][kind].split())):
                return kind
        return "scalar"
    kind = cfg["byKey"].get(key)
    if kind:
        return kind
    # Explicit purchases use the separate item catalog. Any native special
    # inherited by an item follows the same checks as a native ability.
    if strict or _DIMENSIONAL.search(key):
        raise ValueError(f"{_SOURCE}: {name}.{key} has no units for ability KV and tooltip consumers")
    return "scalar"


def _currency_amount(raw: Any) -> int:
    return quantize_int_fraction(exact(raw), minimum=1)


def _scale_token(raw: Any, kind: str, *, exact_int: bool) -> int | float:
    if kind == "combat":
        return combat_int(raw, minimum=1) if exact_int else combat(raw)
    if kind == "attribute":
        return attribute_int(raw, minimum=1) if exact_int else attribute(raw)
    src, dst = _TYPES[kind]
    if exact_int:
        return quantize_int_fraction(exact(coefficient(raw, src, dst)), minimum=1)
    return coefficient(raw, src, dst)


def _convert(value: Any, kind: str, *, exact_int: bool = False) -> Any:
    if isinstance(value, dict):
        # Assignment and additive talent/shard/scepter bonuses use the special's
        # units. Multipliers, relative percentages, level selectors and flags do not.
        return {key: _convert(child, kind, exact_int=exact_int)
                if key in {"value", "hero_levelup"} or key.startswith(("special_bonus_", "ad_special_bonus_"))
                else child for key, child in value.items()}
    if isinstance(value, (tuple, list)):
        return type(value)(_convert(child, kind, exact_int=exact_int) for child in value)
    if kind == "scalar":
        return value
    if kind == "baseResistance":
        amount = rules()["baseMagicResistancePct"]
        return decimal_text(amount) if isinstance(value, str) else amount
    if kind == "currency":
        if not isinstance(value, str):
            return _currency_amount(value)
        out = []
        for token in value.split():
            if token.startswith(("x", "*")) or token.endswith("%"):
                out.append(token)
                continue
            op = token[0] if token[0] in "+=" else ""
            out.append(op + str(_currency_amount(token[len(op):])))
        if not out:
            raise ValueError("missing numerical ranks")
        return " ".join(out)
    if not isinstance(value, str):
        return _scale_token(value, kind, exact_int=exact_int)
    out = []
    for token in value.split():
        if token.startswith(("x", "*")) or token.endswith("%"):
            out.append(token)
            continue
        op = token[0] if token[0] in "+=" else ""
        out.append(op + decimal_text(_scale_token(token[len(op):], kind, exact_int=exact_int)))
    if not out:
        raise ValueError("missing numerical ranks")
    return " ".join(out)


_HERO_LEVELUP_KEYS: frozenset[str] = frozenset({"value", "hero_levelup", "levelup_interval", "levelup_max"})


def _validate_hero_levelup_dict(value: dict[str, Any]) -> None:
    keys = set(value)
    if "value" not in keys or "hero_levelup" not in keys or not keys <= _HERO_LEVELUP_KEYS:
        raise ValueError(f"hero_levelup table requires 'value', 'hero_levelup' and optional interval/max, got {sorted(keys)}")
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


def ability_value(name: str, key: str, value: Any, *, strict: bool = False) -> Any:
    kind = _dimension(name, key, strict)
    exact_int = key in _EXACT_INT_KEYS
    try:
        if strict:
            if isinstance(value, dict):
                _validate_hero_levelup_dict(value)
            else:
                # Authored rank series are numerical. Assignment, multiplier
                # and percentage operators belong only on native upgrade keys.
                raw = value if isinstance(value, (tuple, list)) else str(value).split()
                if not raw:
                    raise ValueError("missing rank values")
                for token in raw:
                    number(exact(token))
        return _convert(value, kind, exact_int=exact_int)
    except (ValueError, TypeError, OverflowError) as exc:
        raise ValueError(f"{_SOURCE}: {name}.{key} ({kind}) cannot emit {value!r} to ability KV and TS") from exc


def extra_values(name: str) -> dict[str, str | dict[str, str]]:
    fields = catalog()["extras"].get(name)
    if not fields:
        raise ValueError(f"{_SOURCE}: missing extras.{name} for KV and tooltips")
    result: dict[str, str | dict[str, str]] = {}
    for key, value in fields.items():
        converted = ability_value(name, key, value, strict=True)
        if isinstance(converted, dict):
            norm_block: dict[str, str] = {"value": decimal_text(converted["value"])}
            hl_raw = str(converted["hero_levelup"]).strip()
            hl_num = exact(hl_raw)
            hl_prefix = "+" if hl_raw.startswith("+") and hl_num > 0 else ""
            norm_block["hero_levelup"] = hl_prefix + decimal_text(hl_num)
            for opt_k in ("levelup_interval", "levelup_max"):
                if opt_k in converted:
                    norm_block[opt_k] = decimal_text(exact(str(converted[opt_k]).strip()))
            result[key] = norm_block
        elif isinstance(converted, (str, int, float)):
            result[key] = " ".join(decimal_text(n) for n in str(converted).split())
        else:
            raise ValueError(f"{_SOURCE}: extras.{name}.{key} requires numerical KV ranks or hero_levelup table")
    return result


def currency_key(name: str, key: str) -> bool:
    cfg = catalog()
    n = name.removeprefix("ad_")
    by_ability = cfg["currency"]["byAbility"]
    scoped = by_ability.get(n, by_ability.get(n.removesuffix("_ad"), ""))
    return key in cfg["gold"] or key in scoped.split()


def present_ability_value(key: str, raw: Any, name: str = "") -> Any:
    """Gold values stay in whole vanilla gold (no subunit division)."""
    return raw


def unit_fields(source: dict[str, Any], *, preserve_health: bool = False) -> dict[str, int | float]:
    result = {"MagicalResistance": rules()["baseMagicResistancePct"]}
    for key in UNIT_COMBAT:
        if key in source and source[key] != "" and not (key == "StatusHealth" and preserve_health):
            if key in _UNIT_INT_COMBAT:
                result[key] = combat_int(source[key], minimum=1)
            else:
                result[key] = combat(source[key])
    for key in ATTRIBUTES:
        if key in source:
            if key in _BASE_ATTRIBUTES:
                result[key] = attribute_int(source[key], minimum=1)
            else:
                result[key] = attribute(source[key])
    return result


def percent_hints(text: str) -> set[str]:
    """Flag ambiguous labels for review. Localization never sets the units."""
    hints = set()
    for token, body in _ENGLISH_LABEL.findall(text):
        token = token.lower()
        if body.lstrip().startswith("%"):
            hints.add(token)
        if token.endswith("_description"):
            name = token.removesuffix("_description")
            for key in re.findall(r"%([a-zA-Z0-9_]+)%%%", body):
                hints.add(name + "_" + key.lower())
    return hints


def normalized_definition(name: str, definition: dict[str, Any], issues: list[str],
                          percentages: set[str], disabled: tuple[str, ...]) -> tuple[dict[str, Any], dict[str, Any]]:
    """Return a normalized read model and a minimal patch for retail KV."""
    result = dict(definition)
    patch: dict[str, Any] = {}
    for key in _TOP_LEVEL:
        raw = definition.get(key)
        if not raw:
            continue
        converted = ability_value(name, key, raw)
        if any(exact(v) for v in str(raw).split()):
            patch[key] = result[key] = converted
    values = definition.get("AbilityValues")
    if isinstance(values, dict):
        normalized: dict[str, Any] = {}
        cfg = catalog()
        reviewed = cfg["exceptions"].get(name, cfg["exceptions"].get(name.removesuffix("_ad"), {}))
        for key, raw in values.items():
            if key in disabled:
                if isinstance(raw, dict):
                    converted = dict(raw)
                    converted["value"] = "0"
                    if "hero_levelup" in converted:
                        converted["hero_levelup"] = "0"
                    for bk in list(converted):
                        if bk.startswith(("special_bonus_", "ad_special_bonus_")):
                            converted[bk] = "=0"
                else:
                    converted = "0"
                normalized[key] = converted
                if converted != raw:
                    patch.setdefault("AbilityValues", {})[key] = converted
                continue
            if (key not in reviewed and
                    cfg["byKey"].get(key) in ("combat", "attribute") and
                    (name + "_" + key).lower() in percentages):
                issues.append(f"{name}.{key} ({raw!r}): native percent marker conflicts with "
                              f"{cfg['byKey'][key]} units. Confirm the reader in {_SOURCE}.exceptions")
            if name == "special_bonus_attributes" and key == "value":
                # Valve's hidden all-stat talent stores cumulative grants.
                ranks = int(definition["MaxLevel"])
                step = exact(rules()["trainingPerRank"])
                attr_div = scale()["attributeDivisor"]
                amount = " ".join(decimal_text(number(step * i / attr_div)) for i in range(1, ranks + 1))
                converted = {**raw, "value": amount} if isinstance(raw, dict) else amount
            else:
                try:
                    converted = ability_value(name, key, raw)
                except ValueError as exc:
                    issues.append(f"{exc} (source {raw!r})")
                    continue
            normalized[key] = converted
            if converted != raw:
                patch.setdefault("AbilityValues", {})[key] = converted
        result["AbilityValues"] = normalized
    if definition.get("AbilitySpecial"):
        raise ValueError(f"{name}.AbilitySpecial: legacy ability data needs explicit units before KV emission")
    return result, patch


def hook_values() -> dict[str, int | float]:
    """Compile source-unit terms for spell hooks which have no native KV."""
    result: dict[str, int | float] = {}
    for kind, members in catalog()["mechanics"].items():
        if kind not in _TYPES:
            raise ValueError(f"{_SOURCE}: unknown hero hook dimension {kind!r}")
        for key, raw in members.items():
            if key in result or type(raw) not in (int, float) or exact(raw) < 0:
                raise ValueError(f"{_SOURCE}: invalid {key} ({kind}) for hero hook")
            result[key] = _convert(raw, kind)
    for key in ("uproarDamageFloor", "wraithOverhealFloor",
                "summonMinHealth"):
        if result[key] <= 0:
            raise ValueError(f"{_SOURCE}: {key} needs a positive value")
    result["boggMana"] = combat(catalog()["helperUnits"]["npc_ot_bex_bogg_shuggoth"]["StatusMana"])
    return result
