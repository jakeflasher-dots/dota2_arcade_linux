"""Focused validation for Bogg visual data and Time Manipulation snapshots."""

import json
from pathlib import Path
import sys
import unittest

ADDON = Path(__file__).resolve().parents[1] / "addons" / "outworld_tavern"
sys.path.insert(0, str(ADDON / "scripts"))
from tavern.hero_catalogs import _validate_bogg, _validate_dilation

ROWS = {row["id"]: row["vals"] for row in json.loads(
    (ADDON / "data/balance/ability_overhauls.json").read_text()
)["overhauls"]}


class OverhaulTuningTests(unittest.TestCase):
    def test_roll_inputs(self):
        values = ROWS["bex_bogg_clone_summon"]
        _validate_bogg(values)
        _validate_bogg(dict(values, roll_radius=0, roll_tumble_ratio=0, roll_start_tilt=0))
        for key in ("roll_radius", "roll_tumble_ratio", "roll_start_tilt"):
            with self.subTest(key=key):
                with self.assertRaisesRegex(ValueError, key):
                    _validate_bogg({k: v for k, v in values.items() if k != key})
            for value in (True, -1, "10 20 30", float("nan"), float("inf")):
                with self.subTest(key=key, value=value), self.assertRaisesRegex(ValueError, key):
                    _validate_bogg({**values, key: value})
        for overrides in ({"roll_tumble_ratio": 1.1}, {"roll_start_tilt": 90},
                          {"roll_radius": 1, "move_speed": 300, "damage_tick_rate": 0.25}):
            with self.subTest(**overrides), self.assertRaisesRegex(ValueError, "roll_"):
                _validate_bogg({**values, **overrides})

    def test_dilation_inputs(self):
        values = ROWS["void_time_manipulation"]
        _validate_dilation(values)
        _validate_dilation(dict(values, agi_scale=0, cdr_per_pulse=0, tick_interval="0.25 0.5 0.75 1"))
        for key, value in [("tick_interval", 0.24), ("tick_interval", "1 1 1 0"), ("radius", 0),
                           ("duration", -1), ("agi_scale", "0 1"), ("cdr_per_pulse", float("nan"))]:
            with self.subTest(key=key, value=value), self.assertRaisesRegex(ValueError, key):
                _validate_dilation({**values, key: value})
