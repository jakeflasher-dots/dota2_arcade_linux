# Dota 2 Arcade Research Library

Curated engineering reports, Workshop VPK reverse-engineering references, and geomorphological PCG landform studies supporting **Outworld Tavern (*幽冥酒馆：虚空试炼*)** on Native Linux (`CachyOS` + `Hyprland`).

## Canonical Reports (`research/reports/`)

### 1. Platform, Bridge & Workshop Reference Teardowns
- [`01_ecosystem_and_literature_survey.md`](reports/01_ecosystem_and_literature_survey.md) — Open-source Dota 2 custom game ecosystem (`tstl`, `@moddota`, Panorama) and academic literature survey.
- [`02_localhost_arcade_and_bridge_analysis.md`](reports/02_localhost_arcade_and_bridge_analysis.md) — Localhost listen-server hosting mechanics, `GetDedicatedServerKey` gates, and `AHB/1` + `LKV/1` bridge architecture.
- [`03_cachyos_hyprland_workshop_tools_audit.md`](reports/03_cachyos_hyprland_workshop_tools_audit.md) — Proton / Wine audit of Dota 2 Workshop Tools (`resourcecompiler.exe`, `dmxconvert.exe`, Hammer) alongside native Linux Dota 2.
- [`05_dota_auto_chess_1613886175_reference.md`](reports/05_dota_auto_chess_1613886175_reference.md) — Engineering reference for **Official Dota Auto Chess** (`1613886175.vpk`): board/bench UX, star-combine ceremony, mana formulas, parabolic tile hop, and spell AI heuristics.
- [`06_aghanims_labyrinth3_2483181385_reference.md`](reports/06_aghanims_labyrinth3_2483181385_reference.md) — Engineering reference for **Aghanim's Labyrinth III** (`2483181385.vpk`): encounter hub/submap lighting (`ent_dota_lightinfo`), doorway portals (`temple_portal001` + `team_portal`), affixes, and boss staging.
- [`07_omg_myriad_forge_3670933539_reference.md`](reports/07_omg_myriad_forge_3670933539_reference.md) — Reverse-engineering reference for **OMG: Myriad Forge / 万象熔炉** (`3670933539.vpk`): `HeroPrecacheRuntime`, VTEX icon precache CSS, `nodraw_lease`, and OMG ability/shard architecture.
- [`08_omg_3670933539_ability_draft_and_integration_blueprint.md`](reports/08_omg_3670933539_ability_draft_and_integration_blueprint.md) — Ability-draft mechanics and integration blueprint for `outworld_tavern`'s Myriad Forge (`[F7]`) and dual Commander stances.
- [`18_sc_tavern_amon_qol_and_ui_insights.md`](reports/18_sc_tavern_amon_qol_and_ui_insights.md) — QoL, conditional vitality bar visibility, and adaptive scaling UX studies.
- [`19_dota_gladiator_3147450491_deep_study.md`](reports/19_dota_gladiator_3147450491_deep_study.md) — Arena combat pacing, shop flow, and visual clarity teardown (`3147450491`).
- [`22_chc_2141071809_qol_and_ui_study.md`](reports/22_chc_2141071809_qol_and_ui_study.md) — **Custom Hero Clash** (`2141071809.vpk`) QoL & Panorama HUD teardown: per-spell DPS tooltips, camera zoom presets, F4 shop layout hygiene, and ability synergy badges.

### 2. Geomorphological PCG Terrain, Central Arenas, Ecotones & Game-Theoretic Scaling
- [`12_v6_amon_challenge_and_game_theoretic_projection.md`](reports/12_v6_amon_challenge_and_game_theoretic_projection.md) — Amon Director game-theoretic threat prior + empirical clear-time projection math (`amon_director.ts`).
- [`17_aghs3_encounter_and_trap_terrain_anatomy.md`](reports/17_aghs3_encounter_and_trap_terrain_anatomy.md) — Deep anatomy of Aghs3 (`2483181385`) encounter & terrain elevation hierarchy, staircases, bridges, and sightline framing.
- [`18_sota_realistic_terrain_and_battlefield_pcg.md`](reports/18_sota_realistic_terrain_and_battlefield_pcg.md) — SOTA terrain PCG synthesis (`landform_erosion.py`: stream-power erosion, talus stabilization, anisotropic road routing, and zero-basin hollow single-shell mountains).
- [`20_vivid_trees_flowers_grass_wildlife_catalog.md`](reports/20_vivid_trees_flowers_grass_wildlife_catalog.md) — Verified `pak01_dir.vpk` 3-tier woodland canopies, flower hedges, riparian shore kits, and ambient wildlife VFX (`ecotone_kits.py`).
- [`21_chc_2141071809_landform_and_environment_study.md`](reports/21_chc_2141071809_landform_and_environment_study.md) — **Custom Hero Clash** (`2141071809.vpk`) landform & environment anatomy: crisp `128u` nested `高地 -> 高台 -> 高山` cliff steps, modular cliff walls, waterfalls, and foliage strata.
- [`23_dota2_aram_2821688198_central_arena_and_architecture_study.md`](reports/23_dota2_aram_2821688198_central_arena_and_architecture_study.md) — **Dota 2 ARAM** (`2821688198.vpk`) monumental central arena architecture: `(0, 0)` temple plazas, camera-safe colonnades (`prop_dynamic_client_fadeout`), NW elevated acropolises, and ceremonial twin stairs.
- [`24_official_dota2_742_and_terrains_master_study.md`](reports/24_official_dota2_742_and_terrains_master_study.md) — Official Valve Dota 2 `7.42` + Seasonal/Immortal Terrains master study: blend shader strata, riparian/waterfall composition, and worldnode static-prop aggregation budgets.

## Local Unpacked Caches & Scripts
- [`scripts/`](scripts/) — Reusable Source 2 VPK / `RED2` / `BinaryKV3` / `EntityLump` extraction tools.
- [`docs/`](docs/README.md) — Offline Valve Developer Community & ModDota API reference mirrors.
- [`unpacked/`](unpacked/), [`repos/`](repos/), [`papers/`](papers/) *(gitignored local caches)* — Decoded Workshop VPKs, cloned reference SDKs, and downloaded preprints.
