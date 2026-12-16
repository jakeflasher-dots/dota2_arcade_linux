#!/usr/bin/env python3
"""Deterministic KV, Slim Server/UI Catalog, Balance, AI Cast Spec, Icon Precache CSS & Localization generator for `addons/outworld_tavern`.

Combines the authored JSON, JSONL, TOML and HUD font settings under `data/`
with the installed Dota resources through the tavern, roster and encounter builders.
"""

from __future__ import annotations

import hashlib
from pathlib import Path
import sys

SCRIPTS_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPTS_DIR.parents[2]
sys.path.insert(0, str(SCRIPTS_DIR))
sys.path.insert(0, str(REPO_ROOT / "src"))

from codegen_common import write_text_if_changed
from encounters import generate_all
from roster.ability_pfx_overrides import emit_ability_pfx_overrides
from tavern.context import CodegenContext
from tavern.enemy_and_hazards import compute_enemy_and_hazard_data
from tavern.icons import emit_icons_and_precache_css
from tavern.kv_abilities import emit_abilities_kv
from tavern.kv_heroes import emit_heroes_and_roster
from tavern.kv_items_shops import emit_items_and_shops
from tavern.kv_units import open_units_kv
from tavern.load import load_raw, normalize
from tavern.localization import emit_localization
from tavern.mutators import emit_mutator_pools
from tavern.ts_catalogs import emit_ts_catalogs

ADDON_DIR = REPO_ROOT / "addons" / "outworld_tavern"
DATA_DIR = ADDON_DIR / "data"


_EXPECTED_GENERATED_TS: dict[str, frozenset[str]] = {
    "vscripts/shared": frozenset({
        "ability_amounts_generated.ts",
        "ability_mutator_pools_generated.ts",
        "ability_projections_generated.ts",
        "attr_damage_scaling_generated.ts",
        "boss_relics_generated.ts",
        "client_modifier_tuning_generated.ts",
        "innate_vfx_generated.ts",
        "item_base_values_generated.ts",
        "item_potency_specials_generated.ts",
        "item_traits_generated.ts",
        "rpg_attributes_generated.ts",
    }),
    "vscripts/data": frozenset({
        "ai_cast_specs_generated.ts",
        "balance_generated.ts",
        "commanders_generated.ts",
        "cosmetic_vfx_generated.ts",
        "ec_passive_pool_generated.ts",
        "edict_params_generated.ts",
        "encounters_generated.ts",
        "hero_birth_generated.ts",
        "items_server_generated.ts",
        "omg_pool_generated.ts",
        "overhauls_generated.ts",
        "units_catalog_generated.ts",
    }),
    "panorama/generated": frozenset({
        "balance_ui_generated.ts",
        "campaign_ui_generated.ts",
        "catalog_revision_generated.ts",
        "commanders_ui_generated.ts",
        "icon_fallbacks_ui_generated.ts",
        "items_ui_generated.ts",
        "omg_ui_generated.ts",
    }),
}


def prune_stale_generated_ts() -> None:
    """Remove retired *_generated.ts files hidden by .gitignore so TSTL never compiles orphan .lua."""
    src = ADDON_DIR / "src"
    for rel_dir, expected in _EXPECTED_GENERATED_TS.items():
        directory = src / rel_dir
        if not directory.is_dir():
            continue
        for path in sorted(directory.glob("*_generated.ts")):
            if path.name not in expected:
                path.unlink()
                print(f"[gen_tavern_kv] pruned stale generated catalog: {rel_dir}/{path.name}")
        missing = sorted(name for name in expected if not (directory / name).is_file())
        if missing:
            raise RuntimeError(f"gen_tavern_kv missing expected generated TS in {rel_dir}: {missing}")
    for retired in (
        ADDON_DIR / "content" / "panorama" / "styles" / "custom_game" / "ot_factions_generated.css",
        ADDON_DIR / "game" / "panorama" / "styles" / "custom_game" / "ot_factions_generated.vcss_c",
    ):
        if retired.is_file():
            retired.unlink()
            print(f"[gen_tavern_kv] pruned retired generated asset: {retired.relative_to(ADDON_DIR)}")


def emit_hud_catalog_revision() -> None:
    """A changed balance file or pure helper invalidates the shared HUD data on reload."""
    src = ADDON_DIR / "src"
    digest = hashlib.sha256()
    for relative in (
        "panorama/shared/hud_catalog_data.ts",
        "panorama/generated/items_ui_generated.ts",
        "panorama/generated/omg_ui_generated.ts",
        "panorama/generated/icon_fallbacks_ui_generated.ts",
        "vscripts/shared/ability_amounts_generated.ts",
        "vscripts/shared/item_potency_specials_generated.ts",
        "vscripts/shared/item_potency_specials_shared.ts",
    ):
        digest.update((src / relative).read_bytes())
    write_text_if_changed(src / "panorama/generated/catalog_revision_generated.ts",
                          f'export const HUD_CATALOG_REVISION = "{digest.hexdigest()}";\n')


def main() -> None:
    ctx = CodegenContext(
        repo_root=REPO_ROOT,
        addon_dir=ADDON_DIR,
        data_dir=DATA_DIR,
    )
    load_raw(ctx)
    normalize(ctx)
    emit_mutator_pools(ctx)
    open_units_kv(ctx)
    emit_items_and_shops(ctx)
    emit_heroes_and_roster(ctx)
    pfx_stats = emit_ability_pfx_overrides(ADDON_DIR, pak=ctx.pak, commanders_rows=ctx.commanders_rows)
    compute_enemy_and_hazard_data(ctx)
    emit_ts_catalogs(ctx)
    emit_icons_and_precache_css(ctx)
    emit_abilities_kv(ctx)
    emit_localization(ctx)

    generate_all(ADDON_DIR, pak=ctx.pak)
    emit_hud_catalog_revision()
    prune_stale_generated_ts()

    hud_typo_script = SCRIPTS_DIR / "gen_hud_typography.py"
    if hud_typo_script.is_file():
        import gen_hud_typography  # type: ignore

        rc = gen_hud_typography.main()
        if rc not in (0, None):
            raise RuntimeError(f"gen_hud_typography.main() failed with exit code {rc}")

    ctx.print_summary()
    total_cm_heroes = len({str(r.get("hero_npc") or "").strip() for r in ctx.commanders_rows if r.get("hero_npc")})
    print(
        f"[ability_pfx_overrides] cm={pfx_stats.commanders_with_overrides}/{total_cm_heroes}, "
        f"vpcf={pfx_stats.vpcf_count}, null_stubs={pfx_stats.null_stub_count}, vsnap={pfx_stats.vsnap_count}, "
        f"cycles_excluded={pfx_stats.excluded_cycles_count}, "
        f"written={pfx_stats.written_count}, pruned={pfx_stats.pruned_count}, "
        f"total={pfx_stats.total_bytes / 1048576:.2f} MiB"
    )


if __name__ == "__main__":
    main()
