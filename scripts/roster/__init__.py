"""Modular Unit Roster codegen package (`addons/outworld_tavern/scripts/roster/`)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .builder import HeroNpcResult, RosterBuilder


def run_unit_roster_codegen(
    addon_dir: Path,
    pak: Any,
    birth_layouts: dict[str, dict[str, str]],
    birth_ability_meta: dict[str, dict[str, Any]],
    commander_stats: dict[str, int],
) -> dict[str, Any]:
    return RosterBuilder(addon_dir, pak, birth_layouts, birth_ability_meta, commander_stats).run()


__all__ = ["HeroNpcResult", "RosterBuilder", "run_unit_roster_codegen"]
