"""Resolve shared equipment definitions, prices and English text."""
from __future__ import annotations

from dataclasses import dataclass, field
from functools import cache
import json
import math
from pathlib import Path
import re
from typing import Any

try:
    from jsonschema import Draft7Validator as _Draft7Validator
except ImportError:
    _Draft7Validator = None

from codegen_common import load_json_object, load_jsonl

from .context import CodegenContext
from .numeric_rules import decimal_text, exact, whole_gold

SHOP_TABS = (
    "consumables", "attributes", "weapons_armor", "misc", "secretshop",
    "basics", "support", "magics", "defense", "weapons", "artifacts",
)
ROLES = ("PHYSICAL", "MAGICAL", "TANK_AURA", "UNIVERSAL")
# Engine names and the convenience aliases used by existing tooltip templates.
ENGINE_FIELDS = {
    "AbilityDuration": "duration", "AbilityCooldown": "cooldown",
    "AbilityCastRange": "castRange", "AbilityCastPoint": "castPoint",
    "AbilityManaCost": "manaCost", "AbilityHealthCost": "healthCost", "AbilityCharges": "abilityCharges",
    "AbilityChargeRestoreTime": "abilityChargeRestoreTime", "AOERadius": "aoeRadius",
    "ItemInitialCharges": "initialCharges",
}
TRAIT_FLAGS = {"cannotMiss", "breakImmune", "permanentLotus"}
TRAIT_KEYS = {
    "hpRegenAmpKey", "mpRegenAmpKey", "bonusStrPctKey", "bonusAgiPctKey",
    "consecHitPctKey", "consecHitMaxKey",
    "onHitAttrMagicPctKey", "pureAtkHitsKey", "symmetryPctKey", "symmetryDurKey",
    "attackLifestealKey", "spellLifestealKey",
}
_LUA_FIELDS = {
    "scriptFile", "behavior", "texture", "targetTeam", "targetType", "targetFlags",
    "displayCharges", "requiresCharges", "droppable",
}
_POLICY_FIELDS = {"cat", "w", "cap", "mode", "offset", "round"}
MODE_CODES = {"both": 0, "offset": 1, "client_only": 2, "inverse": 3}
ROUND_CODES = {"int": 0, "tenths": 1, "hundredths": 2}
GOLD_KEYS: frozenset[str] = frozenset({"ot_creep", "round_gold_base", "round_gold_cap", "transmute_gold"})
ITEM_GOLD_KEYS: dict[str, frozenset[str]] = {
    "item_pirate_hat": frozenset({"ot_leader"}),
}
Number = int | float
ValueMap = dict[str, dict[str, Any]]


def _number(value: Any) -> bool:
    return type(value) in (int, float) and math.isfinite(value)


def validate_potency_policy(key: str, spec: dict[str, Any], categories: ValueMap | None = None) -> None:
    """Category defaults and per-field overrides share one set of numeric rules."""
    default = categories is None
    fields = _POLICY_FIELDS - {"cat"} if default else _POLICY_FIELDS
    if not isinstance(spec, dict) or spec.keys() - fields:
        raise ValueError(f"{key}: expected a potency policy with only {sorted(fields)}")
    if not default and spec.get("cat") not in categories:
        raise ValueError(f"{key}: unknown potency category {spec.get('cat')!r}")
    if (default or "mode" in spec) and spec.get("mode") not in MODE_CODES:
        raise ValueError(f"{key}: invalid potency mode {spec.get('mode')!r}")
    if (default or "round" in spec) and spec.get("round") not in ROUND_CODES:
        raise ValueError(f"{key}: invalid rounding tier {spec.get('round')!r} (expected int, tenths, or hundredths)")
    if default and "w" not in spec:
        raise ValueError(f"{key}: specify weight w")
    if any(not _number(spec[k]) for k in ("w", "cap", "offset") if k in spec):
        raise ValueError(f"{key}: expected a numeric weight, cap or offset")
    weight = spec.get("w", 1)
    if not 0 <= weight <= 1 and not (default and weight == -1):
        raise ValueError(f"{key}: invalid attribute share {weight!r}")
    if spec.get("cap", 0) < 0:
        raise ValueError(f"{key}: expected a nonnegative magnitude cap")


def validate_potency_config(config: dict[str, Any]) -> None:
    fields = {"enabled", "inverseFloorRatio", "categories", "castKeys"}
    if not isinstance(config, dict) or config.keys() != fields:
        raise ValueError(f"customItemPotencyConfig requires exactly {sorted(fields)}")
    if type(config["enabled"]) is not bool:
        raise ValueError("customItemPotencyConfig.enabled must be a boolean")
    ratio = config["inverseFloorRatio"]
    if not _number(ratio) or not 0 < ratio <= 1:
        raise ValueError("inverseFloorRatio must be greater than zero and at most one")
    categories = config["categories"]
    if not isinstance(categories, dict) or not categories or not isinstance(config["castKeys"], dict):
        raise ValueError("customItemPotencyConfig requires category and cast key tables")
    for key, spec in categories.items():
        validate_potency_policy(f"categories.{key}", spec)
    for key, spec in config["castKeys"].items():
        if key not in ENGINE_FIELDS:
            raise ValueError(f"castKeys.{key}: unknown engine field")
        validate_potency_policy(f"castKeys.{key}", spec, categories)


def resolve_policy(
    owner: str,
    spec: dict[str, Any],
    categories: ValueMap,
    *,
    is_gold: bool = False,
) -> dict[str, Any]:
    """Resolve cap/offset limits verbatim at vanilla 1x scale."""
    cat_name = spec["cat"]
    category = categories[cat_name]
    is_count = cat_name in ("effect_count", "inverse_count")
    resolved_round = spec.get("round", category["round"])
    if (is_gold or is_count) and resolved_round != "int":
        kind = "gold" if is_gold else cat_name
        raise ValueError(f"{owner} ({kind}): discrete field requires round = 'int', got {resolved_round!r}")
    result = dict(spec)
    for key in ("cap", "offset"):
        if key in spec or key in category:
            limit = spec[key] if key in spec else category[key]
            if is_gold:
                result[key] = whole_gold(limit)
            elif is_count:
                raw = exact(limit)
                if raw.denominator != 1:
                    raise ValueError(
                        f"{owner} ({cat_name}): discrete field requires whole-integer {key}, got {limit!r}"
                    )
                result[key] = int(raw.numerator)
            else:
                result[key] = limit
    return result


def _validate_item_values(row: dict[str, Any], categories: ValueMap) -> None:
    name = row["itemName"]
    values = row["values"]
    item_gold = GOLD_KEYS | ITEM_GOLD_KEYS.get(name, frozenset())
    gold_keys: list[str] = []
    for key, value in values.items():
        is_gold = key in item_gold
        if is_gold:
            values[key] = whole_gold(value, minimum=1)
            gold_keys.append(key)
        spec = row["potencyKeys"].get(key)
        if spec is not None:
            row["potencyKeys"][key] = resolve_policy(f"{name}.{key}", spec, categories, is_gold=is_gold)
    row["goldKeys"] = gold_keys
    for key in list(row["engine"]):
        link = row["engineKeys"].get(key)
        if link:
            row["engine"][key] = values[link]
        if key in {"ItemInitialCharges", "AbilityCharges"}:
            count = row["engine"][key]
            if type(count) is not int or count < 0:
                raise ValueError(f"{name}.{key} must have whole nonnegative charges")


@dataclass(frozen=True, slots=True, kw_only=True)
class Effect:
    values: ValueMap
    companion: bool = False
    spellTrigger: bool = False


@dataclass(frozen=True, slots=True, kw_only=True)
class Item:
    itemName: str
    name: str
    shopTab: str
    roleTag: str
    desc: str
    effects: list[Effect]
    rarity: int | None = None
    intrinsicOwner: str | None = None
    iconStem: str = ""
    statLabels: list[list[str]] = field(default_factory=list)
    lua: dict[str, Any] | None = None
    traits: dict[str, str | bool] = field(default_factory=dict)
    engine: dict[str, Any] = field(default_factory=dict)
    stats: dict[str, Number] = field(default_factory=dict)
    shared: ValueMap = field(default_factory=dict)
    disabled: list[str] = field(default_factory=list)
    damageAttrShare: Number | None = None

    def validate(self, neutral: bool) -> None:
        if not re.fullmatch(r"item_[a-z0-9_]+", self.itemName) or not all(
            isinstance(s, str) and s.strip() for s in (self.name, self.desc)
        ):
            raise ValueError("invalid item ID or missing title or description")
        if self.shopTab not in SHOP_TABS or self.roleTag not in ROLES:
            raise ValueError(f"unknown tab or role {self.shopTab!r}, {self.roleTag!r}")
        if (self.rarity is not None) != neutral or (neutral and (
            type(self.rarity) is not int or self.rarity not in range(1, 5)
        )):
            raise ValueError("rarity 1–4 belongs to neutral purchases only")
        if self.damageAttrShare is not None and (
            not _number(self.damageAttrShare) or not 0 <= self.damageAttrShare <= 1
        ):
            raise ValueError("damageAttrShare must be between zero and one")
        if not isinstance(self.iconStem, str):
            raise ValueError("invalid icon name")
        if not 1 <= len(self.effects) <= 2:
            raise ValueError("declare one or two item effects")
        for effect in self.effects:
            if not isinstance(effect.companion, bool) or not isinstance(effect.spellTrigger, bool):
                raise ValueError("companion and spellTrigger must be boolean")
            if effect.spellTrigger and not effect.companion:
                raise ValueError("spellTrigger requires a companion effect")
        companions = sum(e.companion for e in self.effects)
        if companions > 1 or (companions and self.lua is not None):
            raise ValueError("only a native item can have one companion")
        if self.intrinsicOwner is not None:
            if self.lua is not None:
                raise ValueError("only native items can replace their intrinsic")
            if self.intrinsicOwner == "companion" and not companions:
                raise ValueError("a replacement companion must be registered in effects")
            if self.intrinsicOwner == "damageHub" and self.engine.get("ItemInitialCharges") != {"from": "round_charges"}:
                raise ValueError("a lethal damage save must use the shared round_charges bank")
        if self.lua is not None:
            extra = self.lua.keys() - _LUA_FIELDS
            if extra or not self.lua.get("behavior") or not self.lua.get("scriptFile"):
                raise ValueError(f"invalid Lua metadata, expected scriptFile and behavior, extra {sorted(extra)}")
            for key, value in self.lua.items():
                if key in ("displayCharges", "requiresCharges", "droppable"):
                    if type(value) is not int or value not in (0, 1):
                        raise ValueError(f"lua.{key} must be 0 or 1")
                elif not isinstance(value, str) or not value.strip():
                    raise ValueError(f"lua.{key} must be text")
        if not isinstance(self.disabled, list) or not isinstance(self.statLabels, list) or any(
            not isinstance(pair, list) or len(pair) != 2 or not all(isinstance(s, str) and s for s in pair)
            for pair in self.statLabels
        ):
            raise ValueError("expected disabled key list and statLabels [key, label] pairs")
        if self.lua is not None and self.stats:
            missing_stat_labels = set(self.stats) - {k for k, _ in self.statLabels}
            if missing_stat_labels:
                raise ValueError(
                    f"custom Lua item with stats requires statLabels for {sorted(missing_stat_labels)}"
                )

    def compile(self, profile: dict[str, Any], categories: ValueMap) -> dict[str, Any]:
        """Resolve authored fields once. Both native and scripted items use the same maps."""
        values: dict[str, Number] = {}
        policies: ValueMap = {}
        fixed: dict[str, str] = {}
        owners: dict[str, str] = {}

        def add(key: str, base: Number, owner: str) -> None:
            if key in ENGINE_FIELDS or key in values or not re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_]*", key) or not _number(base):
                raise ValueError(f"reserved, invalid or repeated numeric field {key!r} in {owner}")
            values[key] = base
            owners[key] = owner

        for key, base in self.stats.items():
            add(key, base, "Base stat")
        for owner, group in [("Shared", self.shared), *((f"Effect {i}", e.values) for i, e in enumerate(self.effects, 1))]:
            for key, spec in group.items():
                add(key, spec["base"], owner)
                if "fixed" in spec:
                    if set(spec) != {"base", "fixed"} or not isinstance(spec["fixed"], str) or not spec["fixed"].strip():
                        raise ValueError(f"{key} needs a fixed purpose and no scaling rule")
                    fixed[key] = spec["fixed"]
                else:
                    policy = {k: v for k, v in spec.items() if k != "base"}
                    validate_potency_policy(key, policy, categories)
                    policies[key] = policy
        for key in self.disabled:
            add(key, 0, "Disabled")

        if self.itemName == "item_ot_tw_heart":
            if "shock_interval_sec" not in fixed or values["shock_interval_sec"] <= 0:
                raise ValueError("item_ot_tw_heart.shock_interval_sec must be fixed and positive in seconds")
            for key in ("shock_hp_restore_req_pct", "shock_mp_restore_req_pct", "shock_dmg_mult_pct",
                        "shock_hp_cost_pct", "shock_overflow_cap_pct"):
                if key not in values or values[key] < 0:
                    raise ValueError(f"item_ot_tw_heart.{key} must be a nonnegative percentage")
        if self.itemName == "item_ot_tw_reality_hourglass":
            if "settle_ticks" in values or values.get("settle_duration", 0) <= 0:
                raise ValueError("item_ot_tw_reality_hourglass needs a positive settle_duration and no settle_ticks")
        if self.itemName in {"item_ot_tw_crellas_crozier", "item_ot_tw_spirit_vessel"}:
            key = "enemy_hp_drain" if self.itemName == "item_ot_tw_spirit_vessel" else "activation_max_hp_pct"
            if key not in values or not 0 <= values[key] <= 100:
                raise ValueError(f"{self.itemName}.{key} must be a percentage from 0 to 100")
        if self.itemName == "item_ot_tw_berserkers_sabatons":
            for key in ("sac_hp_floor_pct", "sac_drain_max_hp_pct"):
                if key not in values or not 0 <= values[key] <= 100:
                    raise ValueError(f"item_ot_tw_berserkers_sabatons.{key} must be a percentage from 0 to 100")
            if values.get("unholy_health_drain_per_second", -1) < 0:
                raise ValueError("item_ot_tw_berserkers_sabatons needs nonnegative unholy_health_drain_per_second")
            if "unholy_bonus_strength" in values and values["unholy_bonus_strength"] < 0:
                raise ValueError("item_ot_tw_berserkers_sabatons.unholy_bonus_strength must be nonnegative")
            if "unholy_bonus_slow_resistance" in values and not 0 <= values["unholy_bonus_slow_resistance"] <= 100:
                raise ValueError("item_ot_tw_berserkers_sabatons.unholy_bonus_slow_resistance must be in [0, 100]")

        for effect in self.effects:
            if any(k.startswith("ot_") for k in effect.values) != effect.companion:
                raise ValueError("only effects with ot_ values must set companion to true")

        for key, target in self.traits.items():
            if key in TRAIT_FLAGS and isinstance(target, bool):
                continue
            if key == "symmetryFrom" and target in ("PHYSICAL", "MAGICAL"):
                continue
            if key not in TRAIT_KEYS or target not in values:
                raise ValueError(f"unknown trait or missing special {key} = {target!r}")

        links: dict[str, str] = {}
        engine: dict[str, Any] = {}
        for key, value in self.engine.items():
            if isinstance(value, dict):
                if key not in ENGINE_FIELDS or set(value) != {"from"} or value["from"] not in values:
                    raise ValueError(f"invalid engine link {key} = {value!r}")
                links[key] = value["from"]
                value = values[links[key]]
            if self.lua is None and key in ("ItemPermanent", "ItemDisplayCharges"):
                if type(value) is not int or value not in (0, 1):
                    raise ValueError(f"{key} must be 0 or 1")
            elif key in ENGINE_FIELDS:
                if not _number(value):
                    raise ValueError(f"{key} must be a number or a field link")
            elif key != "AbilityBehavior" or self.lua is not None or not isinstance(value, str):
                raise ValueError(f"unexpected engine field {key}")
            engine[key] = value

        row = {
            **profile, "name": self.name, "roleTag": self.roleTag, "shopTab": self.shopTab,
            "iconStem": self.iconStem, "rarity": self.rarity, "intrinsicOwner": self.intrinsicOwner,
            "desc": self.desc, "statLabels": self.statLabels,
            "values": values, "potencyKeys": policies, "engine": engine, "engineKeys": links,
            "traits": self.traits, "fixed": fixed, "owners": owners,
        }
        if self.lua is not None:
            row["customLua"] = self.lua
        for effect in self.effects:
            if effect.companion:
                row["relicModifier"] = "modifier_ot_relic_" + self.itemName.removeprefix("item_")
                row["spellTrigger"] = effect.spellTrigger
        return row


def _validate_draft7(instance: Any, schema: Any, defs: dict[str, Any], path: str = "<root>") -> list[str]:
    """Zero-dependency Draft-7 subset validator covering every keyword in item.schema.json."""
    if isinstance(schema, bool):
        return [] if schema else [f"{path}: disallowed by boolean schema"]
    if not isinstance(schema, dict):
        return []
    if "$ref" in schema:
        ref = schema["$ref"]
        if not isinstance(ref, str) or not ref.startswith("#/definitions/"):
            raise ValueError(f"Unsupported schema $ref {ref!r}")
        target = defs[ref.removeprefix("#/definitions/")]
        return _validate_draft7(instance, target, defs, path)
    errs: list[str] = []
    if "allOf" in schema:
        for sub in schema["allOf"]:
            errs.extend(_validate_draft7(instance, sub, defs, path))
    if "oneOf" in schema:
        matches = sum(1 for sub in schema["oneOf"] if not _validate_draft7(instance, sub, defs, path))
        if matches != 1:
            errs.append(f"{path}: expected exactly 1 matching oneOf branch, matched {matches}")
    if "not" in schema:
        if not _validate_draft7(instance, schema["not"], defs, path):
            errs.append(f"{path}: matched forbidden 'not' schema")
    if "if" in schema and "then" in schema:
        if not _validate_draft7(instance, schema["if"], defs, path):
            errs.extend(_validate_draft7(instance, schema["then"], defs, path))
    expected_type = schema.get("type")
    if expected_type is not None:
        ok_type = (
            (expected_type == "object" and isinstance(instance, dict))
            or (expected_type == "array" and isinstance(instance, list))
            or (expected_type == "string" and isinstance(instance, str))
            or (expected_type == "boolean" and type(instance) is bool)
            or (expected_type == "integer" and type(instance) is int)
            or (expected_type == "number" and type(instance) in (int, float) and math.isfinite(instance))
        )
        if not ok_type:
            return [f"{path}: expected type {expected_type}, got {type(instance).__name__}"]
    if "enum" in schema and instance not in schema["enum"]:
        errs.append(f"{path}: {instance!r} not in enum {schema['enum']}")
    if isinstance(instance, str) and "pattern" in schema:
        if re.search(schema["pattern"], instance) is None:
            errs.append(f"{path}: string {instance!r} does not match pattern {schema['pattern']!r}")
    if type(instance) in (int, float):
        if "minimum" in schema and instance < schema["minimum"]:
            errs.append(f"{path}: {instance} < minimum {schema['minimum']}")
        if "maximum" in schema and instance > schema["maximum"]:
            errs.append(f"{path}: {instance} > maximum {schema['maximum']}")
    if isinstance(instance, list):
        if "minItems" in schema and len(instance) < schema["minItems"]:
            errs.append(f"{path}: array length {len(instance)} < minItems {schema['minItems']}")
        if "maxItems" in schema and len(instance) > schema["maxItems"]:
            errs.append(f"{path}: array length {len(instance)} > maxItems {schema['maxItems']}")
        if schema.get("uniqueItems"):
            seen_items = [json.dumps(el, sort_keys=True, ensure_ascii=False) for el in instance]
            if len(set(seen_items)) != len(seen_items):
                errs.append(f"{path}: duplicate elements violate uniqueItems")
        items_spec = schema.get("items")
        if isinstance(items_spec, list):
            for idx, (el, sub) in enumerate(zip(instance, items_spec)):
                errs.extend(_validate_draft7(el, sub, defs, f"{path}[{idx}]"))
        elif items_spec is not None:
            for idx, el in enumerate(instance):
                errs.extend(_validate_draft7(el, items_spec, defs, f"{path}[{idx}]"))
    if isinstance(instance, dict):
        for req in schema.get("required", ()):
            if req not in instance:
                errs.append(f"{path}: missing required key {req!r}")
        for dep_key, dep_reqs in schema.get("dependencies", {}).items():
            if dep_key in instance:
                for req in dep_reqs:
                    if req not in instance:
                        errs.append(f"{path}: {dep_key!r} requires {req!r}")
        props = schema.get("properties", {})
        addl = schema.get("additionalProperties", True)
        prop_names = schema.get("propertyNames")
        for k, v in instance.items():
            if prop_names is not None:
                errs.extend(_validate_draft7(k, prop_names, defs, f"{path}.{k}<key>"))
            if k in props:
                errs.extend(_validate_draft7(v, props[k], defs, f"{path}.{k}"))
            elif addl is False:
                errs.append(f"{path}: unexpected property {k!r}")
            elif isinstance(addl, dict):
                errs.extend(_validate_draft7(v, addl, defs, f"{path}.{k}"))
    return errs


@cache
def item_definitions(folder: Path) -> tuple[Item, ...]:
    """Arrays preserve the order used by seeded enemy purchases. No VPK dependency."""
    schema = load_json_object(folder / "item.schema.json")
    validator = None
    if _Draft7Validator is not None:
        _Draft7Validator.check_schema(schema)
        validator = _Draft7Validator(schema)
    defs = schema.get("definitions", {})
    strings_path = folder.parent / "ui/items_english.json"
    english = load_json_object(strings_path)
    records: dict[str, Item] = {}
    for filename in ("shop.json", "neutral.json"):
        path = folder / filename
        source = load_json_object(path)
        if validator is not None:
            schema_errors = sorted(
                validator.iter_errors(source),
                key=lambda err: (tuple(str(part) for part in err.path), err.message),
            )
            if schema_errors:
                first = schema_errors[0]
                where = ".".join(str(part) for part in first.path) or "<root>"
                raise ValueError(f"{path}: item.schema.json validation failed at {where}: {first.message}")
        else:
            stdlib_errors = _validate_draft7(source, schema, defs)
            if stdlib_errors:
                raise ValueError(f"{path}: item.schema.json validation failed at {stdlib_errors[0]}")
        if source.keys() - {"$schema", "items"} or not isinstance(source.get("items"), list) or not source["items"]:
            raise ValueError(f"{path}: expected a nonempty items array")
        for index, row in enumerate(source["items"]):
            if not isinstance(row, dict):
                raise ValueError(f"{path}: expected an object at items[{index}]")
            try:
                text = english.get(row["itemName"])
                if (not isinstance(text, dict) or set(text) != {"name", "desc"}
                        or any(not isinstance(s, str) or not s.strip() or re.search(r"[\u3400-\u9fff]", s) for s in text.values())):
                    raise ValueError(f"{strings_path} needs an English name and description")
                entry = Item(**{**row, **text, "effects": [Effect(**e) for e in row["effects"]]})
                entry.validate(filename == "neutral.json")
                if entry.itemName in records:
                    raise ValueError("duplicate item ID")
                records[entry.itemName] = entry
            except (TypeError, KeyError, ValueError, AttributeError) as exc:
                raise ValueError(f"{path}: items[{index}] {row.get('itemName')}: {exc}") from exc
    unknown = english.keys() - records.keys()
    if unknown:
        raise ValueError(f"{strings_path}: unknown item IDs {sorted(unknown)}")
    return tuple(records.values())


def _validate_item_registrations(ctx: CodegenContext) -> None:
    """Check shop bindings against the authored modules loaded by both modifier VMs."""
    root = ctx.addon_dir / "src/vscripts"

    def item_modules(entry: str, table: str) -> set[str]:
        source = (root / entry).read_text(encoding="utf-8")
        block = re.search(rf"\b{table}\b[^=;]*=\s*\[(.*?)\]", source, re.DOTALL)
        if not block:
            raise ValueError(f"{entry}: missing module list {table}")
        return {name.replace(".", "/") for name in re.findall(r"""["'](items\.[\w.]+)["']""", block[1])}

    server = item_modules("addon_game_mode.ts", "SERVER_TIMEWARPED_ITEM_MODULES")
    client = item_modules("addon_game_mode_client.ts", "CLIENT_VM_MODULES")
    abilities: dict[str, set[str]] = {}
    modifiers: set[str] = set()
    for module in sorted(server & client):
        path = root / f"{module}.ts"
        if not path.is_file():
            raise ValueError(f"Missing item module {path}")
        source = path.read_text(encoding="utf-8")
        names = set(re.findall(r"""\bregisterAbilityClass\(\s*["'](\w+)["']\s*,""", source))
        # Both decorators permit an explicit name or default to the class name.
        for kind, args, cls in re.findall(
            r"^\s*@register(Ability|Modifier)\s*\(([^()]*)\)\s*(?:export\s+)?class\s+(\w+)", source, re.MULTILINE,
        ):
            alias = args if kind == "Ability" else args.partition(",")[2]
            name = alias.strip().rstrip(",").strip(" \t\r\n'\"") or cls
            (names if kind == "Ability" else modifiers).add(name)
        abilities[module] = names

    for row in (*ctx.shop_timewarped_list, *ctx.neutral_items_list):
        name = row["itemName"]
        if "customLua" in row:
            module = row["customLua"]["scriptFile"].removesuffix(".lua")
            if module not in abilities:
                raise ValueError(f"{name}: load {module}.ts in both server and client module lists")
            if name not in abilities[module]:
                raise ValueError(f"{name}: missing ability registration in {module}.ts")
        if "relicModifier" in row and row["relicModifier"] not in modifiers:
            raise ValueError(f"{name}: register {row['relicModifier']} in an item module loaded on server and client")


def load_items(ctx: CodegenContext) -> None:
    folder = ctx.data_dir / "items"
    prices: dict[str, dict[str, Any]] = {}
    path = folder / "item_balance_profiles.jsonl"
    for profile in load_jsonl(path):
        name = profile.get("itemName")
        if not isinstance(name, str) or not name or name in prices:
            raise ValueError(f"{path}: missing or repeated profile ID {name!r}")
        required = {"purchaseGold", "combatValue", "enemyAvailabilityTier"}
        if profile.keys() - required - {"itemName", "buildTags"} or any(
            type(profile.get(k)) is not int or profile[k] < 0 for k in required
        ) or profile["enemyAvailabilityTier"] not in (1, 2, 3) or profile["purchaseGold"] > 2**31 - 1:
            raise ValueError(f"{path}: {name} needs nonnegative integer prices and an enemy tier from 1 to 3")
        profile["purchaseGold"] = whole_gold(profile["purchaseGold"], minimum=1)
        if profile["purchaseGold"] > ctx.balance_sections["economy"]["nativeGoldLimit"]:
            raise ValueError(f"{path}: {name}.purchaseGold exceeds the native purchase projection")
        prices[name] = profile

    config = ctx.balance_sections["combat"]["customItemPotencyConfig"]
    shares = {}
    for item in item_definitions(folder):
        name = item.itemName
        if name not in prices:
            raise ValueError(f"{path}: missing purchase profile for {name}")
        profile = prices.pop(name)
        extra = profile.get("buildTags", [])
        if not isinstance(extra, list) or not all(isinstance(tag, str) and tag for tag in extra):
            raise ValueError(f"{path}: {name} expected buildTags to be a list of strings")
        tags = [item.roleTag, item.shopTab, *extra]
        if len(tags) != len(set(tags)):
            raise ValueError(f"{path}: {name} duplicate tag, role and tab are inferred")
        profile["buildTags"] = tags
        if item.damageAttrShare is not None:
            shares[name] = item.damageAttrShare
        neutral = item.rarity is not None
        try:
            row = item.compile(profile, config["categories"])
            _validate_item_values(row, config["categories"])
            if name == "item_ot_tw_investor_blessing":
                cap = decimal_text(ctx.balance_sections["economy"]["investorDividendCap"])
                row["desc"] = row["desc"].replace("{investorDividendCap}", cap)
        except (KeyError, AttributeError, TypeError, ValueError) as exc:
            filename = "neutral.json" if neutral else "shop.json"
            raise ValueError(f"{folder / filename}: {name}: {exc}") from exc
        (ctx.neutral_items_list if neutral else ctx.shop_timewarped_list).append(row)
    if prices:
        raise ValueError(f"{path}: profiles for unknown purchases {sorted(prices)}")
    _validate_item_registrations(ctx)
    config["damageAttrShare"] = shares
