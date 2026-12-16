"""Resolve units after item links, shared effects and overrides are known."""
from __future__ import annotations

from functools import cache
from pathlib import Path
import tomllib
from typing import Any

from codegen_common import source_float

from .numeric_scale import attribute, attribute_int, coefficient, combat, combat_int, whole_gold

_UNITS = {"attribute", "combat", "attribute_to_combat", "combat_to_attribute", "count", "scalar", "gold"}


@cache
def _catalog() -> tuple[dict[str, str], dict[str, dict[str, str]], dict[str, str]]:
    path = Path(__file__).resolve().parents[2] / "data/items/value_units.toml"
    with path.open("rb") as stream:
        doc = tomllib.load(stream, parse_float=source_float)
    if doc.keys() != {"fields", "exceptions", "relics"} or doc["fields"].keys() != _UNITS:
        raise ValueError(f"{path}: declare fields in {sorted(_UNITS)} and per-item exceptions")
    keys: dict[str, str] = {}
    for unit, names in doc["fields"].items():
        for key in names:
            if key in keys:
                raise ValueError(f"{path}: conflicting item units for {key}")
            keys[key] = unit
    for name, changes in doc["exceptions"].items():
        for key, unit in changes.items():
            if key not in keys or unit not in _UNITS or unit == keys[key]:
                raise ValueError(f"{path}: invalid item override {name}.{key} = {unit}")
    relics: dict[str, str] = {}
    for unit, names in doc["relics"].items():
        if unit not in _UNITS:
            raise ValueError(f"{path}: invalid relic units {unit!r}")
        for key in names:
            if key in relics:
                raise ValueError(f"{path}: conflicting relic units for {key}")
            relics[key] = unit
    return keys, doc["exceptions"], relics


def item_unit(name: str, key: str) -> str:
    fields, exceptions, _ = _catalog()
    unit = exceptions.get(name, {}).get(key, fields.get(key))
    if unit is None:
        raise ValueError(f"{name}.{key} lacks units for KV, runtime and HUD in data/items/value_units.toml")
    return unit


def convert(value: int | float, unit: str, *, exact_int: bool = False) -> int | float:
    if unit == "combat":
        return combat_int(value, minimum=1) if exact_int else combat(value)
    if unit == "attribute":
        return attribute_int(value, minimum=1) if exact_int else attribute(value)
    if unit == "attribute_to_combat":
        return coefficient(value, "attribute", "combat")
    if unit == "combat_to_attribute":
        return coefficient(value, "combat", "attribute")
    if unit == "gold":
        return whole_gold(value, minimum=1)
    return value


def engine_unit(key: str) -> str:
    if key in {"AbilityManaCost", "AbilityHealthCost"}:
        return "combat"
    if key in {"ItemInitialCharges", "AbilityCharges"}:
        return "count"
    return "scalar"


def normalize_policy(owner: str, unit: str, spec: dict, categories: dict[str, dict]) -> dict:
    """Resolve limits in the units of the actual field, even for a shared default."""
    category = categories[spec["cat"]]
    resolved_round = spec.get("round", category["round"])
    if unit in {"count", "gold"} and resolved_round != "int":
        raise ValueError(f"{owner} ({unit}): discrete field requires round = 'int', got {resolved_round!r}")
    result = dict(spec)
    for key in ("cap", "offset"):
        if key in spec or key in category:
            limit = spec[key] if key in spec else category[key]
            if unit == "count" and type(limit) is not int:
                raise ValueError(f"{owner}.{key}: whole count required")
            result[key] = convert(limit, unit)
    return result


def relic_unit(key: str) -> str:
    unit = _catalog()[2].get(key)
    if unit is None:
        raise ValueError(f"value_units.toml: unclassified boss relic field {key!r} for KV, runtime and HUD")
    return unit


def relic_value(key: str, value: Any) -> int | float:
    unit = relic_unit(key)
    if unit == "count" and (type(value) is not int or value < 0):
        raise ValueError(f"boss relic {key}: whole nonnegative count required")
    return convert(value, unit)


def check_item_exceptions(rows: list[dict]) -> None:
    known = {row["itemName"]: row["values"] for row in rows}
    for name, changes in _catalog()[1].items():
        unknown = changes.keys() - known.get(name, {}).keys()
        if unknown:
            raise ValueError(f"value_units.toml: {name} has no item fields {sorted(unknown)} for KV and HUD")


def normalize_item(row: dict[str, Any], categories: dict[str, dict]) -> None:
    name = row["itemName"]
    values = row["values"]
    owners = row.get("owners", {})
    gold_keys = []
    for key, value in values.items():
        unit = item_unit(name, key)
        if unit == "gold":
            gold_keys.append(key)
        if unit == "count" and (type(value) is not int or value < 0):
            raise ValueError(f"{name}.{key}: whole nonnegative count required")
        # Non-regen base item stats always quantize to exact integers (min 1 if positive).
        is_exact_int_stat = owners.get(key) == "Base stat" and "regen" not in key.lower()
        values[key] = convert(value, unit, exact_int=is_exact_int_stat)
        spec = row["potencyKeys"].get(key)
        if spec is not None:
            row["potencyKeys"][key] = normalize_policy(f"{name}.{key}", unit, spec, categories)
    row["goldKeys"] = gold_keys
    for key, value in row["engine"].items():
        link = row["engineKeys"].get(key)
        if link:
            source = item_unit(name, link)
            expected = engine_unit(key)
            if source != expected:
                raise ValueError(f"{name}.{key} ({expected}) linked to {link} ({source}) with incompatible units")
            row["engine"][key] = values[link]
        elif engine_unit(key) == "combat":
            row["engine"][key] = combat_int(value, minimum=1)
        if engine_unit(key) == "count":
            count = row["engine"][key]
            if type(count) is not int or count < 0:
                raise ValueError(f"{name}.{key} must have whole nonnegative charges")


def presentation_values(row: dict, params: dict) -> dict:
    return dict(params)
