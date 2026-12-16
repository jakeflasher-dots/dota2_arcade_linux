"""Global balance input for the game, encounter compiler and local catalog tools.

Each file supplies server settings plus an explicit subset shared with the HUD.
Campaign metadata is derived from the same ordered rounds that the server uses.
"""

from __future__ import annotations

import math
from pathlib import Path
import re
import tomllib
from typing import Any

from codegen_common import load_forge_catalog, load_jsonl, load_legacy_keystones, source_float

from .item_catalog import validate_potency_config
from .numeric_scale import attribute, coefficient, combat, exact, normalize_combat, number, whole_gold

_FILES = {
    "economy": "economy_and_shop.toml",
    "combat": "combat_and_scaling.toml",
    "omg": "omg_and_bazaar.toml",
    "director": "director_curves.toml",
    "bodyForge": "body_forge.toml",
    "rpgAttributes": "rpg_attributes.toml",
}
_RPG_POOL1_KEYS = ("str", "agi", "int", "atk", "armor", "ms", "bat", "hp", "hp_regen", "mp_regen")
_RPG_POOL2_KEYS = ("str_g", "agi_g", "int_g")
_BOSS_REF_ROUND_RE = re.compile(r"^R([1-9]\d*)$")
Settings = dict[str, Any]


def _check_value(value: Any, source: str) -> None:
    # TOML dates, times and non-finite floats cannot be encoded as gameplay literals.
    if isinstance(value, dict):
        for key, child in value.items():
            _check_value(child, f"{source}.{key}")
    elif isinstance(value, list):
        for i, child in enumerate(value):
            _check_value(child, f"{source}[{i}]")
    elif isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError(f"{source}: expected a finite number")
    elif not isinstance(value, (str, bool, int)):
        raise ValueError(f"{source}: unsupported {type(value).__name__} value")


def _numbers(values: Any, name: str, length: int | None = None) -> list[int | float]:
    if not isinstance(values, list) or not values or any(type(v) not in (int, float) for v in values):
        raise ValueError(f"{name} must be a non-empty numeric array")
    if length is not None and len(values) != length:
        raise ValueError(f"{name} needs {length} entries, got {len(values)}")
    return values


def _odds(rows: Any, name: str, count: int | None, width: int) -> None:
    if not isinstance(rows, list) or not rows:
        raise ValueError(f"{name} must be a non-empty list of probability rows")
    if count is not None and len(rows) != count:
        raise ValueError(f"{name} needs {count} rows")
    for i, row in enumerate(rows):
        weights = _numbers(row, f"{name}[{i}]", width)
        if min(weights) < 0 or not math.isclose(sum(weights), 100):
            raise ValueError(f"{name}[{i}] must contain non-negative percentages totaling 100")


def _load_max_level(data_dir: Path) -> int:
    with (data_dir / "balance" / _FILES["bodyForge"]).open("rb") as stream:
        bf_doc = tomllib.load(stream, parse_float=source_float)
    xp = bf_doc.get("server", {}).get("customHeroXpTable")
    if not isinstance(xp, list) or len(xp) < 2:
        raise ValueError("body_forge.toml [server].customHeroXpTable must have at least 2 levels")
    return len(xp)


def _load_tier_count(data_dir: Path) -> int:
    tiers = load_jsonl(data_dir / "encounters" / "hero_encounter_tiers.jsonl")
    if not tiers:
        raise ValueError("hero_encounter_tiers.jsonl must be nonempty")
    return len(tiers)


def _validate_boss_stats(stats: Settings, rpg_attrs: Settings) -> None:
    fields = set("str agi int atk asFlat hp mp hpRegen manaRegen armor evasionPct msFlat buffDurPct "
                 "debuffDurPct atkRange castRange aoeBonus batReduction msMaxBonus status souvenirs whetstone".split())
    if type(stats.get("capRatio")) not in (int, float) or not 0 <= stats["capRatio"] <= 1:
        raise ValueError("director.bossStats.capRatio must be a fraction from 0 to 1")
    required_keys = {"capRatio", "weight", "normalizer", "reference"}
    if not required_keys <= set(stats) <= required_keys | {"base", "growth"}:
        raise ValueError("director.bossStats requires capRatio, weight, normalizer, reference (and optional base, growth)")
    p1, p2 = rpg_attrs["pool1"], rpg_attrs["pool2"]
    rpg_base = {
        k: number(exact(p1[k]["floor"]) + exact(p1[k]["defaultPoints"]) * exact(p1[k]["step"]))
        for k in ("str", "agi", "int")
    }
    rpg_growth = {
        k: number(exact(p2[f"{k}_g"]["floor"]) + exact(p2[f"{k}_g"]["defaultPoints"]) * exact(p2[f"{k}_g"]["step"]))
        for k in ("str", "agi", "int")
    }
    explicit_base = "base" in stats
    explicit_growth = "growth" in stats
    if not explicit_base:
        stats["base"] = rpg_base
    if not explicit_growth:
        stats["growth"] = rpg_growth
    for group, keys in (("normalizer", fields), ("weight", fields), ("base", {"str", "agi", "int"}),
                        ("growth", {"str", "agi", "int"})):
        table = stats[group]
        if not isinstance(table, dict) or set(table) != keys:
            raise ValueError(f"director.bossStats.{group} must contain exactly {sorted(keys)}")
        for key, value in table.items():
            if type(value) not in (float, int) or value < 0 or (group == "normalizer" and not value):
                raise ValueError(f"director.bossStats.{group}.{key} must be nonnegative and normalizers positive")
    ref_table = stats["reference"]
    if not isinstance(ref_table, dict) or not ref_table:
        raise ValueError("director.bossStats.reference must be a nonempty table of R<n> valuation targets")
    for key, value in ref_table.items():
        if not isinstance(key, str) or not _BOSS_REF_ROUND_RE.match(key):
            raise ValueError(f"director.bossStats.reference key {key!r} must match R<positive int>")
        if type(value) not in (float, int) or value < 0:
            raise ValueError(f"director.bossStats.reference.{key} must be nonnegative")
    if rpg_attrs["enabled"]:
        for group, explicit, expected in (("base", explicit_base, rpg_base), ("growth", explicit_growth, rpg_growth)):
            if explicit and any(exact(stats[group][k]) != exact(v) for k, v in expected.items()):
                raise ValueError(
                    f"director.bossStats.{group} {stats[group]} disagrees with rpg_attributes.toml defaults {expected}"
                )


def _load_director_domain_splits(data_dir: Path, server: Settings) -> None:
    """Merge AI tactical thresholds/weights and unit combat/status from their domain TOMLs."""
    moved_ai = {"tactical", "tacticalWeights"} & server.keys()
    if moved_ai:
        raise ValueError(
            f"Remove {sorted(moved_ai)} from director_curves.toml; authored in data/ai/tactical_rules.toml"
        )
    moved_units = {"unitCombat", "unitStatus"} & server.keys()
    if moved_units:
        raise ValueError(
            f"Remove {sorted(moved_units)} from director_curves.toml; authored in data/units/unit_mechanics.toml"
        )

    tactical_path = data_dir / "ai" / "tactical_rules.toml"
    with tactical_path.open("rb") as stream:
        tactical_doc = tomllib.load(stream, parse_float=source_float)
    expected_tactical = {"tuning", "combatThresholds", "combatWeights", "bossTargetFilter"}
    if not isinstance(tactical_doc, dict) or tactical_doc.keys() != expected_tactical:
        raise ValueError(f"{tactical_path}: expected exact sections {sorted(expected_tactical)}")
    for sec in ("combatThresholds", "combatWeights"):
        tbl = tactical_doc[sec]
        if not isinstance(tbl, dict) or not tbl:
            raise ValueError(f"{tactical_path}: [{sec}] must be a nonempty table")
        _check_value(tbl, f"tactical_rules.{sec}")
    server["tactical"] = dict(tactical_doc["combatThresholds"])
    server["tacticalWeights"] = dict(tactical_doc["combatWeights"])

    unit_mech_path = data_dir / "units" / "unit_mechanics.toml"
    with unit_mech_path.open("rb") as stream:
        unit_mech_doc = tomllib.load(stream, parse_float=source_float)
    expected_units = {"commander", "unitCombat", "unitStatus"}
    if not isinstance(unit_mech_doc, dict) or unit_mech_doc.keys() != expected_units:
        raise ValueError(f"{unit_mech_path}: expected exact sections {sorted(expected_units)}")
    for sec in ("commander", "unitCombat", "unitStatus"):
        tbl = unit_mech_doc[sec]
        if not isinstance(tbl, dict) or not tbl:
            raise ValueError(f"{unit_mech_path}: [{sec}] must be a nonempty table")
        _check_value(tbl, f"unit_mechanics.{sec}")
    server["unitCombat"] = dict(unit_mech_doc["unitCombat"])
    server["unitStatus"] = dict(unit_mech_doc["unitStatus"])


def _validate_director_curves(server: Settings) -> None:
    if type(server["leanV"]) not in (int, float) or server["leanV"] <= 0:
        raise ValueError("director.leanV must be positive")
    tanh_cfg = server["amonTanhMax"]
    tanh_pcts = {"hpPct", "atkPct", "asFlat", "spellAmpPct"}
    tanh_scales = {"hpScale", "atkScale", "asScale", "spellAmpScale"}
    if not isinstance(tanh_cfg, dict) or set(tanh_cfg) != tanh_pcts | tanh_scales:
        raise ValueError(f"director.amonTanhMax requires exactly {sorted(tanh_pcts | tanh_scales)}")
    for key, value in tanh_cfg.items():
        if type(value) not in (int, float) or value < 0 or (key in tanh_scales and value <= 0):
            raise ValueError(f"director.amonTanhMax.{key} must be positive (scale) or nonnegative")
    armor_caps = server["amonArmorCapByRank"]
    if not isinstance(armor_caps, dict) or set(armor_caps) != {"SOVEREIGN", "ELITE", "NORMAL"} or any(
        type(v) not in (int, float) or v < 0 for v in armor_caps.values()
    ):
        raise ValueError("director.amonArmorCapByRank requires nonnegative SOVEREIGN, ELITE and NORMAL caps")
    mr_caps = server["amonMrCapByRank"]
    if not isinstance(mr_caps, dict) or set(mr_caps) != {"SOVEREIGN", "ELITE", "NORMAL", "ARCANE_DAMPEN"} or any(
        type(v) not in (int, float) or not 0 <= v <= 100 for v in mr_caps.values()
    ):
        raise ValueError("director.amonMrCapByRank requires 0–100 percentages for SOVEREIGN, ELITE, NORMAL and ARCANE_DAMPEN")
    sr_caps = server["amonStatusResByRank"]
    sr_keys = {"SOVEREIGN_BASE", "SOVEREIGN_MAX", "ACT_BOSS_BASE", "ELITE_MAX", "NORMAL_MAX"}
    if not isinstance(sr_caps, dict) or set(sr_caps) != sr_keys or any(
        type(v) not in (int, float) or not 0 <= v <= 100 for v in sr_caps.values()
    ):
        raise ValueError(f"director.amonStatusResByRank requires 0–100 percentages for {sorted(sr_keys)}")
    if sr_caps["SOVEREIGN_BASE"] > sr_caps["SOVEREIGN_MAX"]:
        raise ValueError("director.amonStatusResByRank.SOVEREIGN_BASE cannot exceed SOVEREIGN_MAX")
    for key in ("levelStepValuationCost", "itemPotencyValuationWeight", "warChestFlexWeight",
                "wealthUnderFloorSlope", "adaptiveExcessPct", "adaptiveExcessCap", "actOpeningExcessPct"):
        if type(server[key]) not in (int, float) or server[key] < 0:
            raise ValueError(f"director.{key} must be a nonnegative number")
    if type(server["warChestFlexTopCount"]) is not int or server["warChestFlexTopCount"] < 0:
        raise ValueError("director.warChestFlexTopCount must be a nonnegative integer")


def _validate_skill_market(server: Settings, shared: Settings, max_level: int) -> None:
    for label, amount_keys, scalar_keys in (
        ("castBridge", {"medusaHealth", "medusaHealthPerLevel"},
         {"signatureChanceCapPct", "cooldownCapPct"}),
        ("mutationCombat", {"baseDamage", "damagePerLevel", "damageProbeLimit", "standMana",
                            "sealDamageCap", "delayDamageCap", "reserveDamageCap"},
         {"intAmpShare", "creatureInt", "damagePerInt", "sealHealthCostPct", "barrierHealthCapPct",
          "barrierGainPct", "sealGainPct", "delayGainPct"}),
    ):
        row = server[label]
        if row.keys() != amount_keys | scalar_keys:
            raise ValueError(f"{label} requires {sorted(amount_keys | scalar_keys)}")
        for key, value in row.items():
            if type(value) not in (int, float) or value < 0 or (key.endswith("Pct") and value > 100):
                raise ValueError(f"{label}.{key} must be a nonnegative amount or 0–100 percent")
            if key in amount_keys:
                row[key] = combat(value)
    mutation = server["mutationCombat"]
    if mutation["intAmpShare"] > 1 or min(mutation[k] for k in ("damageProbeLimit", "standMana",
            "sealDamageCap", "delayDamageCap", "reserveDamageCap")) <= 0:
        raise ValueError("intAmpShare must be in [0,1] and mutation capacities positive")
    mutation["creatureInt"] = attribute(mutation["creatureInt"])
    mutation["damagePerInt"] = coefficient(mutation["damagePerInt"], "attribute", "combat")
    if "lootPassiveLevels" in server or "lootPassiveLevels" in shared:
        raise ValueError("lootPassiveLevels is retired; configure autoLevelPassiveLevels under [shared]")
    for key in ("autoLevelBasicLevels", "autoLevelUltimateLevels", "autoLevelPassiveLevels"):
        levels = _numbers(shared[key], key)
        if (
            not levels
            or any(type(v) is not int for v in levels)
            or levels != sorted(set(levels))
            or levels[0] < 1
            or levels[-1] > max_level
        ):
            raise ValueError(
                f"{key} must be a non-empty strictly increasing list of whole Commander levels in 1..{max_level}"
            )
    prices = shared["bazaarCmdMutScore"]
    if not isinstance(prices, dict) or set(prices) != {"INNATE", "BASIC", "ULTIMATE"}:
        raise ValueError("bazaarCmdMutScore requires INNATE, BASIC and ULTIMATE prices")
    for price in (*prices.values(), shared["bazaarCmdMutSwapScore"]):
        if type(price) is not int or price <= 0:
            raise ValueError("mutation and swap prices must be positive integers")
    if min(_numbers(shared["bazaarRefreshMultipliers"], "bazaarRefreshMultipliers")) < 0:
        raise ValueError("negative refresh multiplier")
    roles = server["bazaarShelfRoles"]
    if not isinstance(roles, list) or len(roles) != 9 or roles.count("featured") != 1 or (
        set(roles) - {"install", "synergy", "pivot", "featured", "open"}
    ):
        raise ValueError("bazaarShelfRoles needs nine valid cells with one featured Mirage cell")
    for key in ("passiveMutationHealth", "passiveMutationMana"):
        if type(server[key]) not in (int, float) or server[key] < 0:
            raise ValueError(f"{key} must be a nonnegative resource amount")
        server[key] = combat(server[key])
    for key in ("passiveMutationAttacks", "passiveMutationCasts"):
        if type(server[key]) is not int or server[key] <= 0:
            raise ValueError(f"{key} must be a positive integer")
    for key in ("bazaarNativeWeight", "bazaarBuildWeight", "bazaarPairWeight"):
        if type(server[key]) not in (int, float) or server[key] < 0:
            raise ValueError(f"{key} must be a nonnegative weight")
    priority_keys = {
        "repeatCard", "newSlot", "unfilled", "repeatSlot", "repeatFamily", "avoidFamily",
        "repeatRule", "pivot", "pivotOwned", "synergy", "featured", "featureNew",
    }
    if not isinstance(server["bazaarPriority"], dict) or set(server["bazaarPriority"]) != priority_keys or any(
        type(v) not in (int, float) or v < 0 for v in server["bazaarPriority"].values()
    ):
        raise ValueError(f"bazaarPriority requires nonnegative weights for {sorted(priority_keys)}")
    tab = shared["bazaarTabs"]["mut"]
    for key in ("freeRefreshes", "maxRefreshes", "refreshCost"):
        if type(tab[key]) is not int or tab[key] < 0:
            raise ValueError(f"bazaarTabs.mut.{key} must be a nonnegative integer")
    if tab["freeRefreshes"] > tab["maxRefreshes"]:
        raise ValueError("bazaar free refreshes cannot exceed maxRefreshes")

    loot = server["abilityLoot"]
    if not isinstance(loot, dict):
        raise ValueError("abilityLoot must be a table")
    rows = loot["categoryWeights"]
    if not isinstance(rows, list) or not 1 <= len(rows) <= 5:
        raise ValueError("abilityLoot.categoryWeights needs one row per card (1–5)")
    for i, row in enumerate(rows):
        weights = _numbers(row, f"categoryWeights[{i}]", 3)
        if min(weights) < 0 or sum(weights) <= 0:
            raise ValueError(f"categoryWeights[{i}] must have a positive sum and no negative weights")
    if min(_numbers(loot.get("fallbackCategoryWeights"), "fallbackCategoryWeights", 3)) <= 0:
        raise ValueError("abilityLoot.fallbackCategoryWeights needs three positive category weights")
    multipliers = _numbers(loot["kitRoleMultipliers"], "kitRoleMultipliers", len(rows))
    if min(multipliers + _numbers([loot["repeatRoleMultiplier"], loot["defaultWeight"]], "abilityLoot weights")) <= 0:
        raise ValueError("abilityLoot role multipliers and defaultWeight must be positive")
    for key in ("startingRerolls", "skipRerolls", "rerollCap", "freeCards"):
        if type(loot[key]) is not int or loot[key] < 0:
            raise ValueError(f"abilityLoot.{key} must be a nonnegative integer")
    if loot["freeCards"] > len(rows) or loot["startingRerolls"] > loot["rerollCap"]:
        raise ValueError("abilityLoot free cards or starting rerolls exceed capacity")
    _numbers(loot["goldByTier"], "goldByTier", 4)
    for key in ("goldByTier", "rerollGold"):
        if not isinstance(loot[key], list) or any(type(v) is not int or v < 0 for v in loot[key]):
            raise ValueError(f"abilityLoot.{key} requires whole nonnegative gold")
        loot[key] = [whole_gold(v) for v in loot[key]]
    _odds(loot.get("tierOdds"), "abilityLoot.tierOdds", None, 4)
    if "featuredRounds" in loot:
        raise ValueError("Remove retired abilityLoot.featuredRounds")
    if not isinstance(loot["tierOverrides"], dict) or not isinstance(loot["weights"], dict):
        raise ValueError("abilityLoot tierOverrides and weights must be tables")
    for tier in [loot["featuredMinTier"], *loot["tierOverrides"].values()]:
        if type(tier) is not int or not 1 <= tier <= 4:
            raise ValueError("abilityLoot tiers must be integers from 1 to 4")
    for name, weight in loot["weights"].items():
        if type(weight) not in (float, int) or weight < 0:
            raise ValueError(f"abilityLoot.weights.{name} must be nonnegative")
    for key in ("meleeOnly", "rangedOnly"):
        if not isinstance(loot[key], list) or any(not isinstance(v, str) for v in loot[key]):
            raise ValueError(f"abilityLoot.{key} must contain ability names")
    if set(loot["meleeOnly"]) & set(loot["rangedOnly"]):
        raise ValueError("an ability cannot be both meleeOnly and rangedOnly")
    labels = loot["roleLabels"]
    if not isinstance(labels, dict) or set(labels) != {"MAGICAL", "PHYSICAL", "TANK_AURA", "SUMMON_CONTROL", "UNIVERSAL"} or (
        any(not isinstance(v, str) or not v.strip() for v in labels.values())
    ):
        raise ValueError("abilityLoot needs a label for every ability role")


def _validate_boss_values(groups: Any) -> None:
    ranks = {
        "pugna_nether_blast": {"blast_damage": 4, "AbilityCooldown": 1, "AbilityCharges": 1,
                               "AbilityChargeRestoreTime": 1, "structure_damage_mod": 1},
        "pugna_nether_ward": {"mana_multiplier": 4, "AbilityCastRange": 1, "attacks_to_destroy": 1},
        "pugna_life_drain": {"life_drain": 3, "AbilityCooldown": 1, "shard_damage_pct_from_ward": 1},
    }
    if not isinstance(groups, dict) or groups.keys() != ranks.keys():
        raise ValueError(f"bossAbilityValues requires {sorted(ranks)}")
    for ability, keys in ranks.items():
        values = groups[ability]
        if not isinstance(values, dict) or values.keys() != keys.keys():
            raise ValueError(f"bossAbilityValues.{ability} requires {sorted(keys)}")
        for key, count in keys.items():
            path = f"bossAbilityValues.{ability}.{key}"
            value = values[key]
            row = _numbers([value] if count == 1 else value, path, count)
            if min(row) <= 0 or (key in ("AbilityCharges", "attacks_to_destroy") and type(value) is not int):
                raise ValueError(f"{path} requires positive values and whole counts")


def _validate_rpg_attributes(shared: Settings) -> None:
    expected_top = {
        "enabled", "pool1Points", "medusaPool1BonusPts", "pool2Points",
        "zeroStrHeroes", "zeroManaHeroes",
        "zeroStrPool1RefundOrder", "zeroStrPool2RefundOrder", "zeroManaPool1RefundOrder",
        "pool1", "pool2", "medusaDefault", "presets",
    }
    if shared.keys() != expected_top:
        raise ValueError(f"rpg_attributes.toml [shared] requires exactly {sorted(expected_top)}")
    if type(shared["enabled"]) is not bool:
        raise ValueError("rpgAttributes.enabled must be a boolean")
    for key in ("pool1Points", "medusaPool1BonusPts", "pool2Points"):
        if type(shared[key]) is not int or shared[key] < 0:
            raise ValueError(f"rpgAttributes.{key} must be a nonnegative integer")
    for key in ("zeroStrHeroes", "zeroManaHeroes"):
        heroes = shared[key]
        if not isinstance(heroes, list) or any(not isinstance(h, str) or not h.startswith("npc_dota_hero_") for h in heroes):
            raise ValueError(f"rpgAttributes.{key} must list npc_dota_hero_* hero IDs")
    for order_key, expected_keys in (
        ("zeroStrPool1RefundOrder", set(_RPG_POOL1_KEYS) - {"str"}),
        ("zeroStrPool2RefundOrder", set(_RPG_POOL2_KEYS) - {"str_g"}),
        ("zeroManaPool1RefundOrder", set(_RPG_POOL1_KEYS) - {"mp_regen"}),
    ):
        order = shared[order_key]
        if (not isinstance(order, list) or any(not isinstance(k, str) for k in order)
                or len(order) != len(expected_keys) or set(order) != expected_keys):
            raise ValueError(f"rpgAttributes.{order_key} must be a permutation of {sorted(expected_keys)}")
    pool1 = shared["pool1"]
    pool2 = shared["pool2"]
    if not isinstance(pool1, dict) or set(pool1) != set(_RPG_POOL1_KEYS):
        raise ValueError(f"rpgAttributes.pool1 requires exactly {list(_RPG_POOL1_KEYS)}")
    if not isinstance(pool2, dict) or set(pool2) != set(_RPG_POOL2_KEYS):
        raise ValueError(f"rpgAttributes.pool2 requires exactly {list(_RPG_POOL2_KEYS)}")
    p1_default_sum = 0
    for key in _RPG_POOL1_KEYS:
        spec = pool1[key]
        req = {"floor", "step", "maxPoints", "defaultPoints"} | ({"spread"} if key == "atk" else set())
        if not isinstance(spec, dict) or spec.keys() != req:
            raise ValueError(f"rpgAttributes.pool1.{key} requires exactly {sorted(req)}")
        if type(spec["floor"]) not in (int, float) or type(spec["step"]) not in (int, float) or spec["step"] == 0:
            raise ValueError(f"rpgAttributes.pool1.{key} requires finite numeric floor and nonzero step")
        if type(spec["maxPoints"]) is not int or spec["maxPoints"] < 0:
            raise ValueError(f"rpgAttributes.pool1.{key}.maxPoints must be a nonnegative integer")
        if type(spec["defaultPoints"]) is not int or not 0 <= spec["defaultPoints"] <= spec["maxPoints"]:
            raise ValueError(f"rpgAttributes.pool1.{key}.defaultPoints must lie in 0..maxPoints")
        if key == "atk" and (type(spec["spread"]) is not int or spec["spread"] < 0):
            raise ValueError("rpgAttributes.pool1.atk.spread must be a nonnegative integer")
        if key == "bat":
            if spec["floor"] <= 0 or spec["floor"] + spec["step"] * spec["maxPoints"] <= 0:
                raise ValueError("rpgAttributes.pool1.bat floor and min BAT must stay positive")
        else:
            if spec["floor"] < 0 or spec["step"] <= 0:
                raise ValueError(f"rpgAttributes.pool1.{key} requires nonnegative floor and positive step")
            if (exact(spec["step"]) * 2).denominator != 1:
                raise ValueError(f"rpgAttributes.pool1.{key}.step must be an integer or .5 half")
        if key in ("hp", "ms") and spec["floor"] <= 0:
            raise ValueError(f"rpgAttributes.pool1.{key}.floor must be positive")
        p1_default_sum += spec["defaultPoints"]
    if p1_default_sum != shared["pool1Points"]:
        raise ValueError(f"rpgAttributes.pool1 defaultPoints sum {p1_default_sum} != pool1Points {shared['pool1Points']}")
    if set(shared["zeroStrHeroes"]) & set(shared["zeroManaHeroes"]):
        raise ValueError("rpgAttributes.zeroStrHeroes and zeroManaHeroes must be disjoint")
    if shared["zeroManaHeroes"] and pool1["mp_regen"]["defaultPoints"] != 0:
        raise ValueError("rpgAttributes.pool1.mp_regen.defaultPoints must be 0 when zeroManaHeroes is nonempty")
    p2_default_sum = 0
    for key in _RPG_POOL2_KEYS:
        spec = pool2[key]
        req = {"floor", "step", "maxPoints", "defaultPoints"}
        if not isinstance(spec, dict) or spec.keys() != req:
            raise ValueError(f"rpgAttributes.pool2.{key} requires exactly {sorted(req)}")
        if type(spec["floor"]) not in (int, float) or spec["floor"] < 0:
            raise ValueError(f"rpgAttributes.pool2.{key}.floor must be nonnegative")
        if (exact(spec["floor"]) * 4).denominator != 1:
            raise ValueError(f"rpgAttributes.pool2.{key}.floor must be a dyadic quarter (0.25/0.5 step) for exact float32/float64")
        if type(spec["step"]) not in (int, float) or spec["step"] <= 0:
            raise ValueError(f"rpgAttributes.pool2.{key}.step must be positive")
        if (exact(spec["step"]) * 4).denominator != 1:
            raise ValueError(f"rpgAttributes.pool2.{key}.step must be a dyadic quarter (0.25/0.5 step) for exact float32/float64")
        if type(spec["maxPoints"]) is not int or spec["maxPoints"] < 0:
            raise ValueError(f"rpgAttributes.pool2.{key}.maxPoints must be a nonnegative integer")
        if type(spec["defaultPoints"]) is not int or not 0 <= spec["defaultPoints"] <= spec["maxPoints"]:
            raise ValueError(f"rpgAttributes.pool2.{key}.defaultPoints must lie in 0..maxPoints")
        p2_default_sum += spec["defaultPoints"]
    if p2_default_sum != shared["pool2Points"]:
        raise ValueError(f"rpgAttributes.pool2 defaultPoints sum {p2_default_sum} != pool2Points {shared['pool2Points']}")
    all_stat_keys = set(_RPG_POOL1_KEYS) | set(_RPG_POOL2_KEYS)

    def check_alloc(row: Any, label: str, expected_p1: int, expected_p2: int, *, zero_str: bool = False) -> None:
        if not isinstance(row, dict):
            raise ValueError(f"{label} must be a table")
        p1_sum = 0
        for key in _RPG_POOL1_KEYS:
            pts = row.get(key)
            if type(pts) is not int or not 0 <= pts <= pool1[key]["maxPoints"]:
                raise ValueError(f"{label}.{key} must be an integer in 0..{pool1[key]['maxPoints']}")
            p1_sum += pts
        p2_sum = 0
        for key in _RPG_POOL2_KEYS:
            pts = row.get(key)
            if type(pts) is not int or not 0 <= pts <= pool2[key]["maxPoints"]:
                raise ValueError(f"{label}.{key} must be an integer in 0..{pool2[key]['maxPoints']}")
            p2_sum += pts
        if zero_str and (row["str"] != 0 or row["str_g"] != 0):
            raise ValueError(f"{label} requires str = 0 and str_g = 0")
        if p1_sum != expected_p1:
            raise ValueError(f"{label} Pool 1 points sum to {p1_sum}, expected {expected_p1}")
        if p2_sum != expected_p2:
            raise ValueError(f"{label} Pool 2 points sum to {p2_sum}, expected {expected_p2}")

    medusa_def = shared["medusaDefault"]
    if not isinstance(medusa_def, dict) or medusa_def.keys() != all_stat_keys:
        raise ValueError(f"rpgAttributes.medusaDefault requires exactly {sorted(all_stat_keys)}")
    check_alloc(
        medusa_def,
        "rpgAttributes.medusaDefault",
        shared["pool1Points"] + shared["medusaPool1BonusPts"],
        shared["pool2Points"],
        zero_str=True,
    )
    presets = shared["presets"]
    if not isinstance(presets, list) or not presets:
        raise ValueError("rpgAttributes.presets must be a nonempty array")
    default_alloc = {
        **{k: pool1[k]["defaultPoints"] for k in _RPG_POOL1_KEYS},
        **{k: pool2[k]["defaultPoints"] for k in _RPG_POOL2_KEYS},
    }
    seen_ids: set[str] = set()
    base_preset_keys = {"id", "name", "primaryAttr"}
    explicit_preset_keys = all_stat_keys | base_preset_keys
    for idx, preset in enumerate(presets):
        label = f"rpgAttributes.presets[{idx}]"
        if not isinstance(preset, dict):
            raise ValueError(f"{label} must be a table")
        if "useZeroStrDefault" in preset and type(preset["useZeroStrDefault"]) is not bool:
            raise ValueError(f"{label}.useZeroStrDefault must be a boolean")
        if "useDefaults" in preset:
            if preset["useDefaults"] is not True:
                raise ValueError(f"{label}.useDefaults must be true when present")
            allowed = base_preset_keys | {"useDefaults", "useZeroStrDefault"}
            if not (base_preset_keys | {"useDefaults"}) <= set(preset) <= allowed:
                raise ValueError(f"{label} with useDefaults = true cannot also specify manual stat keys")
            del preset["useDefaults"]
            preset.update(default_alloc)
        elif not explicit_preset_keys <= set(preset) <= explicit_preset_keys | {"useZeroStrDefault"}:
            raise ValueError(f"{label} requires exactly {sorted(explicit_preset_keys)} (or useDefaults = true)")
        pid, pname, pattr = preset["id"], preset["name"], preset["primaryAttr"]
        if not isinstance(pid, str) or not pid.strip() or pid in seen_ids:
            raise ValueError(f"{label}.id must be a unique nonempty string")
        seen_ids.add(pid)
        if not isinstance(pname, str) or not pname.strip():
            raise ValueError(f"{label}.name must be a nonempty string")
        if type(pattr) is not int or pattr not in (-1, 0, 1, 2, 3):
            raise ValueError(f"{label}.primaryAttr must be -1 (native), 0 (STR), 1 (AGI), 2 (INT), or 3 (ALL)")
        check_alloc(preset, label, shared["pool1Points"], shared["pool2Points"])


def load_balance_section(
    data_dir: Path,
    section: str,
    *,
    rpg_attrs: Settings | None = None,
    max_level: int | None = None,
    tier_count: int | None = None,
) -> tuple[Settings, Settings]:
    """Return all settings for one domain and its HUD subset, with no global mutable cache."""
    path = data_dir / "balance" / _FILES[section]
    try:
        with path.open("rb") as stream:
            doc = tomllib.load(stream, parse_float=source_float)
        if not doc or doc.keys() - {"server", "shared"}:
            raise ValueError("expected only [server] and/or [shared] tables")
        server, shared = doc.get("server", {}), doc.get("shared", {})
        if not isinstance(server, dict) or not isinstance(shared, dict):
            raise ValueError("server and shared must be tables")
        overlap = server.keys() & shared.keys()
        if overlap:
            raise ValueError(f"settings repeated in [server] and [shared]: {sorted(overlap)}")
        _check_value(doc, section)

        all_values = {**server, **shared}
        derived: Settings = {}
        ui_derived: Settings = {}
        if section == "economy":
            for retired in ("roundBaseGold", "warchestBuyCap", "contracts", "warchestPageSize",
                            "warchestMaxPages", "bearPriceMultiplier", "weekly"):
                if retired in all_values:
                    raise ValueError(f"Remove retired economy setting {retired!r}")
            for key in ("startingGold", "roundGoldBase", "abilityGoldCap", "namedEnemyBounty",
                        "heroSwapLossThreshold", "investorDividendCap", "killBountyEbFixed",
                        "killBountyCreepCapBase"):
                if type(server[key]) is not int or server[key] < 0:
                    raise ValueError(f"{key} requires whole nonnegative gold")
                server[key] = whole_gold(server[key])
            for name, lo_key, hi_key in (
                ("hero", "killBountyHeroMin", "killBountyHeroMax"),
                ("creep", "killBountyCreepMin", "killBountyCreepMax"),
            ):
                lo, hi = server[lo_key], server[hi_key]
                if type(lo) is not int or type(hi) is not int or not 0 <= lo <= hi:
                    raise ValueError(f"killBounty {name} needs ordered nonnegative whole bounds ({lo_key} <= {hi_key})")
            for key in ("startingForgeTokens", "roundForgeTokensPerRound"):
                if type(server[key]) is not int or server[key] < 0:
                    raise ValueError(f"{key} must be a nonnegative whole number of tokens")
            for key in ("sameRoundSellRefundPct", "sellRefundPct"):
                if type(server[key]) not in (int, float) or not 0 <= server[key] <= 100:
                    raise ValueError(f"{key} must be 0 to 100 percent")
            if type(shared["nativeGoldLimit"]) is not int or not 1 <= shared["nativeGoldLimit"] <= 2**31 - 1:
                raise ValueError("nativeGoldLimit must be a positive signed 32-bit integer")
        elif section == "combat":
            eff_max_level = max_level if max_level is not None else _load_max_level(data_dir)
            eff_tier_count = tier_count if tier_count is not None else _load_tier_count(data_dir)
            opt = server["optionalMechanics"]
            opt_keys = {"twinBossesEnabled", "amonDirectorEnabled", "mirageDuelEnabled"}
            if not isinstance(opt, dict) or set(opt) != opt_keys or any(type(v) is not bool for v in opt.values()):
                raise ValueError(f"optionalMechanics requires booleans {sorted(opt_keys)}")
            for key, limit in (("spellOmnivampShare", 1), ("zeroManaHealthPct", 100)):
                if type(server[key]) not in (int, float) or not 0 <= server[key] <= limit:
                    raise ValueError(f"{key} must be between 0 and {limit}")
            if type(server["batEngineSafetyFloor"]) not in (int, float) or not 0 < server["batEngineSafetyFloor"] <= 1:
                raise ValueError("batEngineSafetyFloor must lie in (0, 1] seconds")
            aoe = server["aoeSaturation"]
            aoe_keys = {
                "enabled", "defaultFullKnee", "defaultMinMult", "splashFullKnee", "splashMinMult",
                "captainMinMult", "tier0Weight", "tier4Weight", "troopWeight",
            }
            if not isinstance(aoe, dict) or set(aoe) != aoe_keys or type(aoe["enabled"]) is not bool:
                raise ValueError(f"aoeSaturation requires boolean enabled and {sorted(aoe_keys - {'enabled'})}")
            for key in ("defaultFullKnee", "splashFullKnee", "tier0Weight", "tier4Weight", "troopWeight"):
                if type(aoe[key]) not in (int, float) or aoe[key] < 0:
                    raise ValueError(f"aoeSaturation.{key} must be nonnegative")
            for key in ("defaultMinMult", "splashMinMult", "captainMinMult"):
                if type(aoe[key]) not in (int, float) or not 0 <= aoe[key] <= 1:
                    raise ValueError(f"aoeSaturation.{key} must lie in [0, 1]")
            summons = server["summonLimits"]
            if (not isinstance(summons, dict) or set(summons) != {"maxCombatSummonsDefault", "liveUnitSummonCutoff"}
                    or any(type(v) is not int or v < 0 for v in summons.values())):
                raise ValueError("summonLimits requires nonnegative integer maxCombatSummonsDefault and liveUnitSummonCutoff")
            _validate_boss_values(server.get("bossAbilityValues"))
            bursts = _numbers(server.get("creatureMaledictBurstPct"), "creatureMaledictBurstPct", 4)
            if min(bursts) < 0 or max(bursts) > 100:
                raise ValueError("creatureMaledictBurstPct must contain four percentages from 0 to 100")
            if server.get("enemyLoadoutMode") not in ("PROGRESSIVE", "ROUND_SCALED", "OFF", "FULL_6"):
                raise ValueError("enemyLoadoutMode must be PROGRESSIVE, ROUND_SCALED, OFF or FULL_6")
            for key, limit in (("enemySlotUnlockRounds", 6), ("enemyBossSlotUnlockRounds", 6),
                               ("enemyNeutralUnlockRounds", 2)):
                rounds = server.get(key)
                if (not isinstance(rounds, list) or not 1 <= len(rounds) <= limit or
                        any(type(r) is not int or r < 1 for r in rounds) or sorted(rounds) != rounds):
                    raise ValueError(f"{key} must list 1–{limit} nondecreasing positive whole encounter indices")
            for key in ("enemyCmEquipmentFromRound", "enemyCmUpgradesFromRound", "enemyCmHeartFromRound",
                        "enemyBossHeartFromRound", "enemyBossUpgradesFromRound"):
                if type(server.get(key)) is not int or server[key] < 0:
                    raise ValueError(f"{key} must be a nonnegative whole encounter index or zero to disable")
            levels = server.get("enemyCmUltimateLevels")
            if not isinstance(levels, list) or any(type(n) is not int or not 1 <= n <= eff_max_level for n in levels) or (
                sorted(set(levels)) != levels
            ):
                raise ValueError(f"enemyCmUltimateLevels must contain increasing hero levels in 1–{eff_max_level}")
            if type(server["creepChampionMinTier"]) is not int or not 1 <= server["creepChampionMinTier"] <= eff_tier_count:
                raise ValueError(f"creepChampionMinTier must be a tier in 1..{eff_tier_count}")
            stats = server["commanderCatalogStats"]
            if not isinstance(stats, dict) or set(stats) != {"hp", "attack", "armor"} or (
                any(type(n) not in (int, float) for n in stats.values()) or stats["hp"] <= 0 or stats["attack"] < 0
            ):
                raise ValueError("commanderCatalogStats requires numeric hp (>0), attack (>=0) and armor")
            for key in ("focusMarkDurationSec", "focusMarkIntervalSec"):
                if type(server.get(key)) not in (int, float) or server[key] < 0:
                    raise ValueError(f"{key} must be a nonnegative duration in seconds")
            if server["focusMarkIntervalSec"] == 0:
                raise ValueError("focusMarkIntervalSec must be positive")
            if type(server.get("focusMarkAmpPct")) not in (int, float) or server["focusMarkAmpPct"] < 0:
                raise ValueError("focusMarkAmpPct must be a nonnegative percentage")
            threshold = server["damageEventThreshold"]
            if type(threshold) not in (int, float) or threshold < 0:
                raise ValueError("damageEventThreshold must be nonnegative HP, or zero to disable filtering")
            reduction = server["damageReduction"]
            for key in ("combinedCapPct", "defaultSelfCapPct", "priorityRawPct", "prioritySelfPct"):
                parts = _numbers(reduction[key], key, 13) if key.startswith("priority") else _numbers([reduction[key]], key)
                if min(parts) < 0 or max(parts) > 100:
                    raise ValueError(f"damageReduction.{key} must use percentages from 0 to 100")
            for name, value in server["abilityAttrAmpShare"].items():
                if not name or type(value) not in (int, float) or not 0 <= value <= 1:
                    raise ValueError(f"abilityAttrAmpShare.{name} must be a fraction in [0,1]")
            normalize_combat(server, shared)
            for curve in ("attrSpellAmpCurve", "attrItemPotencyCurve"):
                points = shared[curve]
                for key in ("k1", "k2", "gamma", "delta", "beta", "alpha"):
                    if type(points[key]) not in (int, float) or points[key] < 0:
                        raise ValueError(f"{curve}.{key} must be a nonnegative finite number")
                if not 0 < points["k1"] < points["k2"] or not 0 < points["delta"] < points["gamma"]:
                    raise ValueError(f"{curve} requires 0 < k1 < k2 and 0 < delta < gamma")
            for name in ("prim", "off", "univ"):
                weight = shared["attrScalingWeights"][name]
                if type(weight) not in (int, float) or weight < 0:
                    raise ValueError(f"attrScalingWeights.{name} must be nonnegative")
            validate_potency_config(shared["customItemPotencyConfig"])
            aegis = server["aegis"]
            for key in ("startingCharges", "cleanRoundCharges"):
                if type(aegis.get(key)) is not int or aegis[key] < 0:
                    raise ValueError(f"aegis.{key} must count whole nonnegative charges")
            for key, value in aegis.items():
                if type(value) not in (int, float) or value < 0:
                    raise ValueError(f"aegis.{key} must be a nonnegative number")
            if aegis["protectionSecondsCap"] < aegis["protectionSeconds"] or aegis["protectionBonusMultiplierCap"] < 1:
                raise ValueError("Aegis protection limits cannot reduce base protection")
        elif section == "director":
            if shared:
                raise ValueError("director curves are server-only")
            if type(server["wealthFloorRatio"]) not in (int, float) or not 0 <= server["wealthFloorRatio"] <= 1:
                raise ValueError("wealthFloorRatio must be a fraction from 0 to 1")
            _validate_director_curves(server)
            eff_rpg_attrs = rpg_attrs if rpg_attrs is not None else load_balance_section(data_dir, "rpgAttributes")[0]
            _validate_boss_stats(server["bossStats"], eff_rpg_attrs)
            _load_director_domain_splits(data_dir, server)
            from .encounter_units import normalize_director
            normalize_director(server)
            prior = _numbers(server["priorValuationCurve"], "priorValuationCurve")
            if len(prior) < 2 or min(prior) < 0:
                raise ValueError("priorValuationCurve must have at least 2 nonnegative entries")
            clear_sec = _numbers(server["baseClearSecCurve"], "baseClearSecCurve", len(prior))
            if min(clear_sec) <= 0:
                raise ValueError("baseClearSecCurve must be positive")
        elif section == "omg":
            eff_max_level = (
                max_level
                if max_level is not None
                else load_balance_section(data_dir, "bodyForge")[0]["maxCommanderLevel"]
            )
            _validate_skill_market(server, shared, eff_max_level)
        elif section == "bodyForge":
            forge = load_forge_catalog(path.with_name("body_forge_specs.jsonl"))
            xp = _numbers(server["customHeroXpTable"], "customHeroXpTable")
            if len(xp) < 2 or xp[0] != 0 or any(type(n) is not int for n in xp) or xp != sorted(set(xp)):
                raise ValueError("customHeroXpTable must start at zero and increase in whole XP (>=2 levels)")
            start_lvl = server.get("startingCommanderLevel")
            if type(start_lvl) is not int or not 1 <= start_lvl <= len(xp):
                raise ValueError(f"startingCommanderLevel must be a whole level in 1..{len(xp)}")
            derived["maxCommanderLevel"] = len(xp)
            ui_derived["maxCommanderLevel"] = len(xp)
            for key in ("combinedDrCapPct", "combinedEvasionCapPct", "singleEvasionCapPct",
                        "squadDrCapPct", "squadUtilityCapPct", "durationCapPct"):
                if type(all_values[key]) not in (int, float) or not 0 <= all_values[key] <= 100:
                    raise ValueError(f"{key} must be 0 to 100 percent")
            if type(server["needSurvivalMinForges"]) is not int or server["needSurvivalMinForges"] < 0:
                raise ValueError("needSurvivalMinForges must be a nonnegative integer")
            if type(server["needSurvivalDefRatio"]) not in (int, float) or not 0 <= server["needSurvivalDefRatio"] <= 1:
                raise ValueError("needSurvivalDefRatio must lie in [0, 1]")
            if type(shared["focusOfferChance"]) not in (int, float) or not 0 <= shared["focusOfferChance"] <= 100:
                raise ValueError("focusOfferChance must lie in 0..100")
            if type(shared["reservedFocusGuaranteedCount"]) is not int or not 0 <= shared["reservedFocusGuaranteedCount"] <= 5:
                raise ValueError("reservedFocusGuaranteedCount must be an integer in 0..5")
            mastery_names = shared["masteryNames"]
            if not isinstance(mastery_names, list) or not mastery_names or any(
                not isinstance(n, str) or not n.strip() for n in mastery_names
            ):
                raise ValueError("masteryNames must be a nonempty list of nonempty strings")
            mastery_thresholds = _numbers(shared["masteryThresholds"], "masteryThresholds")
            if (any(type(t) is not int or t <= 0 for t in mastery_thresholds)
                    or mastery_thresholds != sorted(set(mastery_thresholds))
                    or len(mastery_thresholds) > len(mastery_names)):
                raise ValueError("masteryThresholds must be strictly ascending positive integers within masteryNames")
            for key in ("baseAttackSpeed", "minPulseIntervalSec"):
                if type(server[key]) not in (int, float) or server[key] <= 0:
                    raise ValueError(f"{key} must be positive")
            for key in ("squadMinBat", "spellCounterPct", "bulkPickDiminishPerPick",
                        "focusBulkWeight", "needSurvivalDefWeightMult", "optionRerollGoldCost"):
                if type(all_values[key]) not in (int, float) or all_values[key] < 0:
                    raise ValueError(f"{key} must be nonnegative")
            shared["optionRerollGoldCost"] = whole_gold(shared["optionRerollGoldCost"])
            weights = server["bulkScore"]
            if not isinstance(weights, dict) or set(weights) != {
                "nearCapRatio", "xpRetired", "xpNearMaxLevel", "xpNearMaxWeight", "freeReforge",
                "cappedLegendary", "batReduction", "otherLegendary",
            }:
                raise ValueError("bulkScore needs all Forge bulk weights and thresholds")
            if any(type(w) not in (int, float) or w < 0 for w in weights.values()) or weights["nearCapRatio"] > 1:
                raise ValueError("bulkScore requires nonnegative weights and a nearCapRatio between 0 and 1")
            if type(weights["xpNearMaxLevel"]) is not int or not 1 <= weights["xpNearMaxLevel"] <= len(xp):
                raise ValueError("bulkScore.xpNearMaxLevel must be a whole Commander level")
            if "all_stats" not in forge.stats:
                raise ValueError("body_forge_specs.jsonl requires all_stats as a Common-tier stat_affix")
            if "all_stats" in forge.legendaries:
                raise ValueError("body_forge_specs.jsonl must remove duplicate all_stats from legendary_effect")
            for sid, spec in forge.stats.items():
                base = spec.get("baseA")
                if type(base) not in (int, float) or not math.isfinite(base) or base < 0 or (sid == "xp" and not base):
                    raise ValueError(f"body_forge_specs.jsonl {sid}.baseA must be finite and nonnegative, XP positive")
                if "isFloatA" in spec or "isFloatA2" in spec:
                    raise ValueError(f"body_forge_specs.jsonl {sid} cannot specify decimal rounding flags")
            for sid, spec in forge.legendaries.items():
                value = spec.get("val")
                if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
                    raise ValueError(f"body_forge_specs.jsonl {sid}.val must be finite and nonnegative")
            if not 0 <= forge.stats["xp"]["headroomPenalty"] <= 1:
                raise ValueError("xp.headroomPenalty must lie between 0 and 1")
            for sid in ("evasion", "move_speed", "buff_duration", "debuff_duration"):
                spec = forge.stats[sid]
                if not 0 <= spec["headroomPenalty"] <= 1 or spec["capA"] < 0:
                    raise ValueError(f"{sid} needs a nonnegative cap and a headroom penalty between 0 and 1")
                if sid.endswith("_duration"):
                    if shared["durationCapPct"] > 0 and spec["capA"] > shared["durationCapPct"]:
                        raise ValueError(f"{sid}.capA ({spec['capA']}) cannot exceed durationCapPct ({shared['durationCapPct']})")
                    if not 0 <= spec["bulkWarnA"] <= spec["capA"]:
                        raise ValueError(f"{sid}.bulkWarnA must be between 0 and capA")
            for sid in ("attack_range", "cast_range", "aoe_effect", "bat_reduction", "movespeed_max"):
                if forge.legendaries[sid]["cap"] < 0:
                    raise ValueError(f"{sid} must have a nonnegative cap")
            quantity = forge.legendaries["free_reforge"]["val"]
            if type(quantity) is not int or quantity <= 0:
                raise ValueError("free_reforge.val must be a positive integer")
            if type(shared["specialtyBonusPct"]) is not int or shared["specialtyBonusPct"] < 0:
                raise ValueError("specialtyBonusPct must be a nonnegative integer percentage")
            runes = load_legacy_keystones(data_dir / "items" / "boss_relics.json")["rubick_legacy"]["params"]
            if type(runes["maxRunes"]) is not int or runes["maxRunes"] < 0:
                raise ValueError("rubick_legacy.maxRunes must be a nonnegative integer")
            _numbers([runes["spellAmpPerRunePct"], runes["cdrPerRunePct"]], "rubick_legacy rune bonuses")
            thresholds = _numbers(shared["heatThresholds"], "heatThresholds", 6)
            if thresholds[0] != 0 or thresholds != sorted(set(thresholds)) or any(type(n) is not int for n in thresholds):
                raise ValueError("heatThresholds must increase in whole Forges from zero")
            _odds(shared["furnaceOdds"], "furnaceOdds", len(thresholds), 4)
            for key in ("raritySingleMult", "rarityBulkWeight"):
                values = _numbers(all_values[key], key, 4)
                if min(values) < 0 or (key == "raritySingleMult" and any(type(v) is not int or v < 1 for v in values)):
                    raise ValueError(f"{key} must be nonnegative, and raritySingleMult requires positive integers")
            specialty_mult = 1 + exact(shared["specialtyBonusPct"]) / 100
            for sid, spec in forge.stats.items():
                for bonus in (1, specialty_mult):
                    for mult in shared["raritySingleMult"]:
                        prod = exact(spec["baseA"]) * exact(mult) * bonus
                        if prod.denominator not in (1, 2):
                            raise ValueError(
                                f"body_forge_specs.jsonl {sid}: product {prod} (baseA={spec['baseA']} * {mult} * {bonus}) "
                                "must be an exact integer or exact .5 half"
                            )
                        if sid in ("gold", "xp") and prod.denominator != 1:
                            raise ValueError(
                                f"body_forge_specs.jsonl {sid}: product {prod} must be an exact whole integer"
                            )
            for fam in shared["forgeFamilies"]:
                unknown = set(fam["stats"]) - set(forge.stats)
                if unknown:
                    raise ValueError(f"forgeFamilies.{fam['name']} references unknown stats {sorted(unknown)}")
            for key in ("defenseInterval", "specialtyInterval", "temperStreak", "diversityTarget",
                        "maxBulkForges", "epicPityRolls", "maxScoreTokenBuysPerAct", "scorePerForgeToken"):
                if type(all_values[key]) is not int or all_values[key] <= 0:
                    raise ValueError(f"{key} must be a positive integer")
            if type(shared["fixedXpPerForge"]) is not int or shared["fixedXpPerForge"] < 0:
                raise ValueError("fixedXpPerForge must be a nonnegative integer")
        elif section == "rpgAttributes":
            if server:
                raise ValueError("rpg_attributes.toml must only use [shared]")
            _validate_rpg_attributes(shared)

        all_values = {**server, **shared}
        overlap = all_values.keys() & derived.keys()
        if overlap:
            raise ValueError(f"remove derived settings from source: {sorted(overlap)}")
        return {**all_values, **derived}, {**shared, **ui_derived}
    except KeyError as exc:
        raise ValueError(f"{path}: missing required key {exc}") from exc
    except (ValueError, TypeError) as exc:
        raise ValueError(f"{path}: {exc}") from exc


def load_balance_sections(data_dir: Path) -> tuple[dict[str, Settings], dict[str, Settings]]:
    tier_count = _load_tier_count(data_dir)
    sections: dict[str, Settings] = {}
    ui_sections: dict[str, Settings] = {}
    sections["rpgAttributes"], ui_sections["rpgAttributes"] = load_balance_section(data_dir, "rpgAttributes")
    sections["bodyForge"], ui_sections["bodyForge"] = load_balance_section(data_dir, "bodyForge")
    max_level = sections["bodyForge"]["maxCommanderLevel"]
    for section in ("director", "economy", "combat", "omg"):
        sections[section], ui_sections[section] = load_balance_section(
            data_dir,
            section,
            rpg_attrs=sections["rpgAttributes"],
            max_level=max_level,
            tier_count=tier_count,
        )
    return sections, ui_sections
