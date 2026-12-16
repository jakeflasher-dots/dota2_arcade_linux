"""Read the same ordered purchases for encounter validation, KV and both UI catalogs."""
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
from .item_units import check_item_exceptions, normalize_item
from .numeric_scale import decimal_text, whole_gold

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


@dataclass(frozen=True, slots=True, kw_only=True)
class Effect:
    name: str
    values: ValueMap
    companionText: str = ""
    spellTrigger: bool = False


@dataclass(frozen=True, slots=True, kw_only=True)
class Item:
    itemName: str
    name: str
    shopTab: str
    roleTag: str
    desc: str
    tooltipDescZh: str
    effects: list[Effect]
    rarity: int | None = None
    nameEn: str = ""
    iconStem: str = ""
    nounSuffix: bool = False
    statTooltipsZh: list[list[str]] = field(default_factory=list)
    lua: dict[str, Any] | None = None
    traits: dict[str, str | bool] = field(default_factory=dict)
    engine: dict[str, Any] = field(default_factory=dict)
    stats: dict[str, Number] = field(default_factory=dict)
    shared: ValueMap = field(default_factory=dict)
    disabled: list[str] = field(default_factory=list)
    damageAttrShare: Number | None = None

    def validate(self, historical: bool) -> None:
        if not re.fullmatch(r"item_[a-z0-9_]+", self.itemName) or not all(
            isinstance(s, str) and s.strip() for s in (self.name, self.desc, self.tooltipDescZh)
        ):
            raise ValueError("invalid item ID or missing title, summary or tooltip")
        if self.shopTab not in SHOP_TABS or self.roleTag not in ROLES:
            raise ValueError(f"unknown tab or role {self.shopTab!r}, {self.roleTag!r}")
        if (self.rarity is not None) != historical or (historical and (
            type(self.rarity) is not int or self.rarity not in range(1, 5)
        )):
            raise ValueError("rarity 1–4 belongs to historical purchases only")
        if self.damageAttrShare is not None and (
            not _number(self.damageAttrShare) or not 0 <= self.damageAttrShare <= 1
        ):
            raise ValueError("damageAttrShare must be between zero and one")
        if not isinstance(self.nounSuffix, bool) or not isinstance(self.nameEn, str) or not isinstance(self.iconStem, str):
            raise ValueError("invalid title or icon fields")
        for effect in self.effects:
            if not isinstance(effect.companionText, str) or (effect.companionText and not effect.companionText.strip()):
                raise ValueError("expected Chinese text for the companion")
            if not isinstance(effect.spellTrigger, bool) or (effect.spellTrigger and not effect.companionText):
                raise ValueError(f"{effect.name}: spellTrigger must be a boolean on a companion effect")
        names = [e.name.strip() for e in self.effects]
        if not 1 <= len(names) <= 2 or not all(names) or len(set(names)) != len(names):
            raise ValueError("declare one or two distinct named effects")
        companions = sum(bool(e.companionText) for e in self.effects)
        if companions > 1 or (companions and self.lua is not None):
            raise ValueError("only a native item can have one companion")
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
        if not isinstance(self.disabled, list) or not isinstance(self.statTooltipsZh, list) or any(
            not isinstance(pair, list) or len(pair) != 2 or not all(isinstance(s, str) and s for s in pair)
            for pair in self.statTooltipsZh
        ):
            raise ValueError("expected disabled key list and statTooltipsZh [key, label] pairs")
        if self.lua is not None and self.stats:
            missing_stat_labels = set(self.stats) - {k for k, _ in self.statTooltipsZh}
            if missing_stat_labels:
                raise ValueError(
                    f"custom Lua item with stats requires statTooltipsZh for {sorted(missing_stat_labels)}"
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
        for owner, group in [("Shared", self.shared), *((e.name, e.values) for e in self.effects)]:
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
            for key in ("sac_hp_floor_pct", "burn_limit_pct", "sac_drain_max_hp_pct"):
                if key not in values or not 0 <= values[key] <= 100:
                    raise ValueError(f"item_ot_tw_berserkers_sabatons.{key} must be a percentage from 0 to 100")
            if values.get("unholy_health_drain_per_second", -1) < 0:
                raise ValueError("item_ot_tw_berserkers_sabatons needs nonnegative unholy_health_drain_per_second")

        for effect in self.effects:
            if any(k.startswith("ot_") for k in effect.values) != bool(effect.companionText):
                raise ValueError(f"{effect.name}: keep companionText and its ot_ values together")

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
            "iconStem": self.iconStem, "nounSuffix": self.nounSuffix, "nameEn": self.nameEn, "rarity": self.rarity,
            "desc": self.desc, "tooltipDescZh": self.tooltipDescZh, "statTooltipsZh": self.statTooltipsZh,
            "values": values, "potencyKeys": policies, "engine": engine, "engineKeys": links,
            "traits": self.traits, "fixed": fixed, "owners": owners,
            "effects": [effect.name for effect in self.effects],
        }
        if self.lua is not None:
            row["customLua"] = self.lua
        if self.shopTab == "consumables":
            row["tooltipDescZh"] = (
                "<h1><font color='#F0C869'>永久祝福</font> · 限购 1 次，不占装备格</h1>" + self.tooltipDescZh
            )
        # Cards stand alone. Companion effects render under a unified passive heading
        # and also seed modifier_ot_relic_* tooltip localization.
        for effect in self.effects:
            if not effect.companionText:
                continue
            row["tooltipDescZh"] += (
                f"<br><h1><font color='#AEE6BE'>被动</font> · {effect.name}</h1>{effect.companionText}"
            )
            row["relicModifier"] = "modifier_ot_relic_" + self.itemName.removeprefix("item_")
            row["relicEffect"] = {"name": effect.name, "desc": effect.companionText}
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
    records: dict[str, Item] = {}
    for filename in ("shop.json", "historical.json"):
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
                entry = Item(**{**row, "effects": [Effect(**e) for e in row["effects"]]})
                entry.validate(filename == "historical.json")
                if entry.itemName in records:
                    raise ValueError("duplicate item ID")
                records[entry.itemName] = entry
            except (TypeError, KeyError, ValueError, AttributeError) as exc:
                raise ValueError(f"{path}: items[{index}] {row.get('itemName')}: {exc}") from exc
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

    for row in (*ctx.shop_timewarped_list, *ctx.historical_items_list):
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
        historical = item.rarity is not None
        try:
            row = item.compile(profile, config["categories"])
            normalize_item(row, config["categories"])
            if name == "item_ot_tw_investor_blessing":
                cap = decimal_text(ctx.balance_sections["economy"]["investorDividendCap"])
                for field in ("desc", "tooltipDescZh"):
                    row[field] = row[field].replace("{investorDividendCap}", cap)
        except (KeyError, AttributeError, TypeError, ValueError) as exc:
            filename = "historical.json" if historical else "shop.json"
            raise ValueError(f"{folder / filename}: {name}: {exc}") from exc
        (ctx.historical_items_list if historical else ctx.shop_timewarped_list).append(row)
    if prices:
        raise ValueError(f"{path}: profiles for unknown purchases {sorted(prices)}")
    check_item_exceptions(ctx.historical_items_list + ctx.shop_timewarped_list)
    _validate_item_registrations(ctx)
    config["damageAttrShare"] = shares
