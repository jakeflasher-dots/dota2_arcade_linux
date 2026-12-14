"""Source-only checks for dimensional conversions shared by KV, VScript and HUD."""
from copy import deepcopy
from pathlib import Path
import sys
import tomllib
from types import SimpleNamespace
import unittest

ROOT = Path(__file__).resolve().parents[1]
ADDON = ROOT / "addons" / "outworld_tavern"
DATA = ADDON / "data"
sys.path[:0] = [str(ADDON / "scripts"), str(ROOT / "src")]

from tavern.ability_units import (
    ability_value, extra_values, normalized_definition, percent_hints, present_ability_value, unit_fields,
)
from tavern.hero_catalogs import load_ability_overhauls
from tavern.item_catalog import item_definitions, validate_potency_config
from tavern.item_units import (
    check_item_exceptions, normalize_item, normalize_policy, presentation_values, relic_value,
)
from tavern.kv_abilities import _merge_kv
from tavern.kv_items_shops import (
    _inherited_item_costs, _native_item_values, _precompile_items_data, _resolve_item_policies,
)
from tavern.kv_units import add_native_summons
from tavern.overhauls import _parse_val_nums, _record_native_projections


class AbilityUnits(unittest.TestCase):
    def test_float_projection_is_sparse_and_preserves_distinct_source_values(self):
        rounded = {}
        values = _parse_val_nums([0, 0.125, 0.6, 0.600000001])
        _record_native_projections(rounded, "sample.damage", values)
        self.assertEqual(rounded, {0.6: 0.6000000238418579, 0.600000001: 0.6000000238418579})
        for value in (1e-49, 1e40, float("nan")):
            with self.assertRaisesRegex(ValueError, "sample.damage"):
                _record_native_projections(rounded, "sample.damage", value)

    def test_native_inheritance_and_upgrades(self):
        source = {"AbilityDamage": "0 0.24 5", "AbilityManaCost": "0 12.5",
                  "AbilityValues": {"damage": "10 25", "barrier_amount": {"special_bonus_shard": "+1"}}}
        child = {"AbilityValues": {"damage": {
            "hero_levelup": "+1.25", "special_bonus_shard": "=5 =10",
            "special_bonus_unique_sample": "-2 +20%", "ad_special_bonus_unique_sample": "x2",
            "CalculateSpellDamageTooltip": "1",
        }, "barrier_amount": "12.5"}}
        raw = _merge_kv(source, child)
        original = deepcopy(raw)
        issues = []
        resolved, patch = normalized_definition("sample", raw, issues, set(), ())
        self.assertFalse(issues)
        self.assertEqual(raw, original)
        self.assertEqual(patch, resolved)
        self.assertEqual(patch["AbilityDamage"], "0 0.048 1")
        self.assertEqual(patch["AbilityManaCost"], "0 2.5")
        self.assertEqual(patch["AbilityValues"]["damage"], {
            "value": "2 5", "hero_levelup": "+0.25", "special_bonus_shard": "=1 =2",
            "special_bonus_unique_sample": "-0.4 +20%", "ad_special_bonus_unique_sample": "x2",
            "CalculateSpellDamageTooltip": "1",
        })
        self.assertEqual(patch["AbilityValues"]["barrier_amount"], {"value": "2.5", "special_bonus_shard": "+0.2"})

    def test_native_flat_damage_and_ratios(self):
        for name, key, value, expected in (
            ("huskar_burning_spear", "burn_damage", 10, 2),
            ("abyssal_underlord_firestorm", "burn_damage", 10, 10),
            ("necrolyte_heartstopper_aura", "aura_damage", 2.25, 2.25),
            ("spirit_breaker_greater_bash", "damage", 30, 6),
            ("morphling_adaptive_strike_agi", "damage_min", 0.5, 0.5),
            ("ad_riki_backstab", "damage_multiplier", 1.25, 1.25),
            ("special_bonus_strength_6", "value", 6, 1.2),
            ("ad_special_bonus_hp_250", "value", 250, 50),
            ("special_bonus_mp_regen_amp_25", "value", 25, 25),
        ):
            with self.subTest(name=name):
                self.assertEqual(ability_value(name, key, value), expected)
        self.assertEqual(extra_values("invoker_deafening_blast_ad")["AbilityManaCost"], "35 43 50")
        self.assertEqual(ability_value("bounty_hunter_jinada", "gold_steal", "15 25"), "1 1")
        self.assertEqual(present_ability_value("gold_steal", "1 1", "bounty_hunter_jinada"), "1 1")
        self.assertEqual(present_ability_value("gold_steal", "15 25", "sample"), "15 25")

    def test_hero_growth_and_training(self):
        raw = {"MaxLevel": "7", "AbilityValues": {"value": "2 4 6 8 10 12 14"}}
        _, patch = normalized_definition("special_bonus_attributes", raw, [], set(), ())
        self.assertEqual(patch["AbilityValues"]["value"], "0.4 0.8 1.2 1.6 2 2.4 2.8")
        self.assertEqual(unit_fields({"AttributeBaseAgility": "17", "AttributeStrengthGain": "2.75",
                                      "StatusHealth": "203", "StatusMana": 75, "StatusManaRegen": "0.05",
                                      "MagicalResistance": 25, "AttackDamageMin": 1}),
                         {"AttributeBaseAgility": 3.4, "AttributeStrengthGain": 0.55,
                          "StatusHealth": 40.6, "StatusMana": 15, "StatusManaRegen": 0.01,
                          "MagicalResistance": 0, "AttackDamageMin": 0.2})

    def test_inherited_summons_hit_counts_and_attack_bases(self):
        book = "npc_dota_necronomicon_archer_3"
        ward = "npc_dota_shadow_shaman_ward_1"
        defs = {
            "npc_dota_units_base": {"StatusHealth": "100", "AttackDamageMin": "10", "AttackDamageMax": "15"},
            book: {"StatusHealth": "225", "AttackDamageMin": "12.5", "Ability1": "book_passive"},
            ward: {"StatusHealth": "4", "Ability2": "ward_attack"},
            "summon": {"StatusMana": "15"},
            "child": {"include_keys_from": "summon", "Ability1": "child_cast"},
        }
        ctx = SimpleNamespace(native_unit_defs=defs, native_ability_sources={"spell": {"UnitName": "summon"}},
                              raw_pak_items_kv={}, native_ability_targets=set(), units_kv_lines=[], book_summon_bases={})
        add_native_summons(ctx)
        self.assertEqual(ctx.native_ability_targets, {"book_passive", "ward_attack", "child_cast"})
        self.assertEqual(ctx.book_summon_bases[book], {"hp": 45, "attackMin": 2.5, "attackMax": 3})
        block = "\n".join(ctx.units_kv_lines).split(f'"{ward}"')[1].split("}")[0]
        self.assertNotIn("StatusHealth", block)
        self.assertIn('"AttackDamageMax"\t\t"3"', block)
        defs["summon"]["include_keys_from"] = "child"
        with self.assertRaisesRegex(ValueError, "inheritance"):
            add_native_summons(ctx)

    def test_authored_overhauls(self):
        rows = {r["id"]: r["vals"] for r in load_ability_overhauls(DATA)}
        surge = rows["storm_lightning_surge"]
        self.assertEqual(float(surge["base_damage"].split()[0]) + 1000 * float(surge["distance_scale"].split()[0]), 56)
        frenzy = rows["lifestealer_parasitic_frenzy"]
        self.assertEqual(frenzy["pulse_damage"], "12 19 26")
        self.assertEqual(frenzy["healed_damage_scale"], "0.5 0.65 0.8")
        self.assertEqual(frenzy["max_hp_regen_pct"], "7.5 10.5 13.5")
        self.assertEqual(rows["razor_static_lifedrain"]["drain_attack"], "1.2 2.4 3.6 4.8")
        self.assertEqual(rows["oracle_diviners_deck"]["round_barrier"], 48)

    def test_reject_ambiguous_units_or_invalid_source(self):
        for name in ("spell", "item_inherited"):
            with self.assertRaisesRegex(ValueError, "new_hp_bonus"):
                ability_value(name, "new_hp_bonus", 0)
        for key, raw in (("bad_new_key", 0), ("damage", "1 NaN"), ("damage", "x2"), ("radius", "1 inf")):
            with self.assertRaisesRegex(ValueError, key):
                ability_value("sample", key, raw, strict=True)
        hints = percent_hints('"DOTA_Tooltip_ability_sample_Description" "Deals %damage%%% damage."')
        issues = []
        normalized_definition("sample", {"AbilityValues": {"damage": 5}}, issues, hints, ())
        self.assertIn("percent marker", issues[0])


class ItemUnits(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        config = tomllib.loads((DATA / "balance/combat_and_scaling.toml").read_text())["shared"]["customItemPotencyConfig"]
        validate_potency_config(config)
        categories = config["categories"]
        cls.rows = {}
        for item in item_definitions(DATA / "items"):
            row = item.compile({"itemName": item.itemName}, categories)
            normalize_item(row, categories)
            cls.rows[item.itemName] = row
        check_item_exceptions(list(cls.rows.values()))

    def test_authoritative_amounts_and_limits(self):
        dagon = self.rows["item_ot_tw_dagon_5"]["values"]
        self.assertEqual((dagon["damage"], dagon["bonus_potency"], dagon["charge_pct"]), (150, 15, 180))
        self.assertEqual(dagon["damage"] * (100 + dagon["bonus_potency"]) / 100, 172.5)
        self.assertEqual(self.rows["item_poor_mans_shield"]["values"]["ot_armor"], 12)
        self.assertEqual(self.rows["item_ot_tw_assault"]["potencyKeys"]["kill_armor_per_stack"]["cap"], 0.15)
        self.assertEqual(self.rows["item_swift_blink"]["values"]["bonus_agi_pct"], 50)
        self.assertEqual(self.rows["item_swift_blink"]["potencyKeys"]["bonus_agi_pct"]["cap"], 75)
        self.assertEqual(relic_value("strDmgPct", 220), 220)
        self.assertEqual(relic_value("armorFactor", 6), 1.2)
        hat = self.rows["item_pirate_hat"]
        self.assertEqual(presentation_values(hat, hat["values"])["ot_leader"], 1)
        self.assertEqual(hat["values"]["ot_leader"], 1)

    def test_inherited_item_ranks_and_disabled_fields(self):
        name = "item_sample_2"
        source = {name: {
            "AbilityManaCost": "15", "AbilityHealthCost": "7.5",
            "AbilitySpecial": {"01": {"var_type": "FIELD_INTEGER", "damage": "5 15 25"}},
            "AbilityValues": {"bonus_health": {"value": "100", "apply_effectiveness": "1"}},
        }}
        original = deepcopy(source)
        authored = {"bonus_health": 0}
        patch = _native_item_values(source, name, authored)
        self.assertEqual(patch["bonus_health"], {"value": 0, "apply_effectiveness": "0"})
        self.assertEqual(patch["damage"], "1 3 5")
        costs = _inherited_item_costs(name, source[name], {"AbilityManaCost": 0})
        self.assertEqual(costs, {"AbilityHealthCost": "1.5"})
        _, params = _precompile_items_data(source, {name: {"AbilityValues": patch, **costs}}, {})
        self.assertEqual(params[name]["damage"], 3)
        self.assertEqual(params[name]["healthCost"], "1.5")
        self.assertEqual(source, original)

    def test_category_defaults_apply_in_field_units_once(self):
        cats = {"flat": {"quantity": "continuous", "cap": 55, "offset": 1.25}}
        policy = {"cat": "flat"}
        self.assertEqual(normalize_policy("sample", "attribute", {**policy, "cap": 0}, cats),
                         {"cat": "flat", "cap": 0, "offset": 0.25})
        row = dict(itemName="item_sample", values={"damage": 12.5}, potencyKeys={"damage": policy},
                   engine={"AbilityManaCost": 12.5}, engineKeys={"AbilityManaCost": "damage"},
                   purchaseGold=10, desc="", tooltipDescZh="", statTooltipsZh=[])
        normalize_item(row, cats)
        config = {"castKeys": {"AbilityHealthCost": policy}, "categories": cats}
        ctx = SimpleNamespace(balance_sections={"combat": {"customItemPotencyConfig": config}},
                              historical_items_list=[], shop_timewarped_list=[row], item_costs={"item_sample": 10},
                              item_param_maps={"item_sample": {**row["values"], **row["engine"], "AbilityHealthCost": 2}})
        _resolve_item_policies(ctx)
        self.assertEqual(row["engine"]["AbilityManaCost"], 2.5)
        for field in ("damage", "AbilityManaCost", "AbilityHealthCost"):
            self.assertEqual(row["potencyKeys"][field], {"cat": "flat", "cap": 11, "offset": 0.25})
        self.assertEqual(policy, {"cat": "flat"})
        self.assertEqual(cats["flat"]["cap"], 55)

    def test_whole_counts_and_native_prices(self):
        with self.assertRaisesRegex(ValueError, "whole"):
            relic_value("charges", 2.5)
        with self.assertRaisesRegex(ValueError, "whole"):
            normalize_policy("charges", "count", {"cat": "effect", "cap": 1.5}, {"effect": {"quantity": "count"}})
        with self.assertRaisesRegex(ValueError, "incompatible"):
            normalize_policy("damage", "combat", {"cat": "effect"}, {"effect": {"quantity": "count"}})
        for price in (-1, 1.1, 2**31, "1 2", "NaN"):
            with self.subTest(price=price), self.assertRaisesRegex(ValueError, "ItemCost"):
                _precompile_items_data({}, {}, {"item_sample": {"ItemCost": price}})
