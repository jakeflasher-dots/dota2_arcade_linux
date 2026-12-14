"""Lone Druid slot, rank and save-ID contracts, without a mounted game."""
from copy import deepcopy
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
ADDON = ROOT / "addons" / "outworld_tavern"
DATA = ADDON / "data"
sys.path[:0] = [str(ADDON / "scripts"), str(ROOT / "src")]

from tavern.context import CodegenContext, parse_kv1
from tavern.hero_catalogs import _validate_druid_birth, load_ability_overhauls
from tavern.kv_heroes import _record_birth_ab_meta, _replace_birth_slots, _select_hero_birth_slots
from tavern.overhauls import _fmt_lua_ability_kv_block, inject_overhaul_and_invoker_ab_defs

HERO = "npc_dota_hero_lone_druid"
BEAR = "lone_druid_spirit_bear"
LINK = "lone_druid_spirit_link"


class DruidBirthTests(unittest.TestCase):
    def setUp(self):
        ctx = self.ctx = CodegenContext(ROOT, ADDON, DATA, pak={})
        ctx.overhaul_rows = load_ability_overhauls(DATA)
        self.changes = [row for row in ctx.overhaul_rows if row["hero_npc"] == HERO and "birth_slot" in row]
        self.bear = next(row for row in self.changes if row["target_ability"] == BEAR)
        self.link = next(row for row in self.changes if row["target_ability"] == LINK)
        self.abilities = [
            (1, "lone_druid_entangle", {}),
            (2, LINK, {"MaxLevel": "4", "AbilityBehavior": "DOTA_ABILITY_BEHAVIOR_PASSIVE"}),
            (3, "lone_druid_savage_roar", {}),
            (4, BEAR, {"MaxLevel": "1", "Innate": "1", "AbilityManaCost": "100"}),
            (6, "lone_druid_true_form", {"AbilityType": "ABILITY_TYPE_ULTIMATE"}),
        ]
        ctx.all_ab_defs_for_compat = {name: row for _, name, row in self.abilities}
        self.layout, _ = _select_hero_birth_slots(HERO, self.abilities, ctx.all_ab_defs_for_compat)

    def test_engine_slots_and_ability_aliases(self):
        self.assertEqual(self.layout["innate0"], BEAR)
        self.assertEqual(self.layout["basic1"], LINK)
        slots = _replace_birth_slots(self.layout, self.abilities, self.changes)
        self.assertEqual(slots, {2: "ot_" + BEAR, 4: "ot_" + LINK})
        self.assertEqual(self.layout, dict(innate0=LINK, basic0="lone_druid_entangle", basic1=BEAR,
                                          basic2="lone_druid_savage_roar", ult0="lone_druid_true_form"))
        ctx = self.ctx
        for key, name in self.layout.items():
            category = "INNATE" if key == "innate0" else "ULTIMATE" if key == "ult0" else "BASIC"
            _record_birth_ab_meta(ctx.all_ab_defs_for_compat, {}, ctx.birth_ability_meta, HERO, name, category)
        inject_overhaul_and_invoker_ab_defs(ctx)

        def emitted(name):
            runtime = "ot_" + name
            self.assertEqual(ctx.birth_ability_meta[name], ctx.birth_ability_meta[runtime])
            self.assertEqual(ctx.birth_ability_meta[name]["spawnName"], runtime)
            self.assertEqual(ctx.all_ab_defs_for_compat[name], ctx.overhaul_custom_ab_defs[runtime])
            kv = _fmt_lua_ability_kv_block(runtime, ctx.overhaul_custom_ab_defs[runtime])
            return parse_kv1("\n".join(kv))[runtime]

        bear = emitted(BEAR)
        self.assertEqual(ctx.birth_ability_meta[BEAR]["category"], "BASIC")
        self.assertEqual(ctx.birth_ability_meta[BEAR]["roleTag"], "SUMMON_CONTROL")
        self.assertFalse(ctx.birth_ability_meta[BEAR]["isPassive"])
        self.assertEqual((bear["Innate"], bear["MaxLevel"], bear["AbilityCooldown"], bear["AbilityManaCost"]),
                         ("0", "4", "30", "0"))
        self.assertEqual(bear["AbilityBehavior"], "DOTA_ABILITY_BEHAVIOR_NO_TARGET")
        self.assertEqual(bear["AbilityValues"], {"inherit_pct": "30 45 60 75", "duration": "12 16 20 24",
                                               "spawn_distance": "140"})
        link = emitted(LINK)
        self.assertEqual(ctx.birth_ability_meta[LINK]["category"], "INNATE")
        self.assertTrue(ctx.birth_ability_meta[LINK]["isPassive"])
        self.assertEqual((link["Innate"], link["MaxLevel"]), ("1", "1"))
        self.assertEqual(link["AbilityValues"], {"shared_lifesteal_pct": "25"})

    def test_native_slot_conflict(self):
        self.layout["basic1"] = "unrelated_spell"
        with self.assertRaisesRegex(ValueError, "birth replacements"):
            _replace_birth_slots(self.layout, self.abilities, self.changes)

    def test_reject_incomplete_or_invalid_ranks(self):
        for key, value in (("inherit_pct", "1 2 3"), ("inherit_pct", "30 45 60 105"),
                           ("duration", "10 0 30 40"), ("duration", "1 1 1 1"),
                           ("spawn_distance", -1), ("revive_time", 25)):
            row = deepcopy(self.bear)
            row["vals"][key] = value
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                _validate_druid_birth(row)
        for pct in (-1, 150, True):
            self.link["vals"]["shared_lifesteal_pct"] = pct
            with self.assertRaisesRegex(ValueError, "shared_lifesteal_pct"):
                _validate_druid_birth(self.link)
        self.link["vals"]["shared_lifesteal_pct"] = 0
        _validate_druid_birth(self.link)
