#!/usr/bin/env python3
"""Build Lotus's local gameplay catalogs and dressed Commander scene models."""

from __future__ import annotations

from pathlib import Path
import sys

SCRIPTS_DIR = Path(__file__).resolve().parent
ADDON_DIR = SCRIPTS_DIR.parent
REPO_ROOT = ADDON_DIR.parents[1]
sys.path.insert(0, str(SCRIPTS_DIR))
sys.path.insert(0, str(REPO_ROOT / "src"))

from encounters import generate_all
from roster.ability_pfx_overrides import emit_ability_pfx_overrides
from tavern.ability_text import emit_ability_tokens
from tavern.context import CodegenContext
from tavern.enemy_and_hazards import compute_enemy_and_hazard_data
from tavern.kv_abilities import emit_abilities_kv
from tavern.kv_heroes import emit_heroes_and_roster
from tavern.kv_items_shops import emit_items_and_shops
from tavern.kv_units import open_units_kv
from tavern.load import load_raw, normalize
from tavern.mutators import emit_mutator_pools
from tavern.ts_catalogs import emit_ts_catalogs


def main() -> None:
    ctx = CodegenContext(repo_root=REPO_ROOT, addon_dir=ADDON_DIR, data_dir=ADDON_DIR / "data")
    load_raw(ctx)
    try:
        normalize(ctx)
        emit_mutator_pools(ctx)
        open_units_kv(ctx)
        emit_items_and_shops(ctx)
        emit_heroes_and_roster(ctx)
        fx = emit_ability_pfx_overrides(ADDON_DIR, pak=ctx.pak, commanders_rows=ctx.commanders_rows)
        compute_enemy_and_hazard_data(ctx)
        emit_ts_catalogs(ctx)
        emit_abilities_kv(ctx)
        emit_ability_tokens(ctx)
        generate_all(ADDON_DIR, pak=ctx.pak)
        ctx.print_summary()
        print(f"[lotus] {len(ctx.commanders_rows)} Commanders, {fx.vpcf_count} fitted spell effects")
    finally:
        ctx.pak.close()


if __name__ == "__main__":
    main()
