# Dota 2 Arcade Research Library

Curated engineering reports, Workshop VPK reverse-engineering references, geomorphological PCG landform studies, and adversarial audit summaries supporting **Outworld Tavern (*幽冥酒馆：虚空试炼*)** on Native Linux (`CachyOS` + `Hyprland`).

## Canonical Reports (`research/reports/`)

### 1. Platform, Bridge & Workshop Reference Teardowns
- [`01_ecosystem_and_literature_survey.md`](reports/01_ecosystem_and_literature_survey.md) — Open-source Dota 2 custom game ecosystem (`tstl`, `@moddota`, Panorama) and academic literature survey.
- [`02_localhost_arcade_and_bridge_analysis.md`](reports/02_localhost_arcade_and_bridge_analysis.md) — Localhost listen-server hosting mechanics, `GetDedicatedServerKey` gates, and `AHB/1` + `LKV/1` bridge architecture.
- [`03_cachyos_hyprland_workshop_tools_audit.md`](reports/03_cachyos_hyprland_workshop_tools_audit.md) — Proton / Wine audit of Dota 2 Workshop Tools (`resourcecompiler.exe`, `dmxconvert.exe`, Hammer) alongside native Linux Dota 2.
- [`04_codex_gpt62_architecture_and_vmap_review.md`](reports/04_codex_gpt62_architecture_and_vmap_review.md) — Early state-machine and programmatic `.vmap` DMX architecture review.
- [`05_dota_auto_chess_1613886175_reference.md`](reports/05_dota_auto_chess_1613886175_reference.md) — Engineering reference for **Official Dota Auto Chess** (`1613886175.vpk`): board/bench UX, star-combine ceremony, mana formulas, parabolic tile hop, and spell AI heuristics.
- [`06_aghanims_labyrinth3_2483181385_reference.md`](reports/06_aghanims_labyrinth3_2483181385_reference.md) — Engineering reference for **Aghanim's Labyrinth III** (`2483181385.vpk`): encounter hub/submap lighting (`ent_dota_lightinfo`), doorway portals (`temple_portal001` + `team_portal`), affixes, and boss staging.
- [`07_omg_myriad_forge_3670933539_reference.md`](reports/07_omg_myriad_forge_3670933539_reference.md) — Reverse-engineering reference for **OMG: Myriad Forge / 万象熔炉** (`3670933539.vpk`): `HeroPrecacheRuntime`, VTEX icon precache CSS, `nodraw_lease`, and OMG ability/shard architecture.
- [`08_omg_3670933539_ability_draft_and_integration_blueprint.md`](reports/08_omg_3670933539_ability_draft_and_integration_blueprint.md) — Ability-draft mechanics and integration blueprint for `outworld_tavern`'s Myriad Forge (`[F7]`) and dual Commander stances.
- [`18_sc_tavern_amon_qol_and_ui_insights.md`](reports/18_sc_tavern_amon_qol_and_ui_insights.md) — QoL, vitality bar visibility, and Amon adaptive scaling UX studies.
- [`19_dota_gladiator_3147450491_deep_study.md`](reports/19_dota_gladiator_3147450491_deep_study.md) — Arena combat pacing, shop flow, and visual clarity teardown (`3147450491`).

### 2. Geomorphological PCG Terrain, Ecotones & Flora/Wildlife Studies
- [`15_algorithmic_randomized_landform_and_ecotone_pcg.md`](reports/15_algorithmic_randomized_landform_and_ecotone_pcg.md) — Stream-power erosion, stratified uplift, curved cobblestone road networks, and biome surface kits (`v7_landform_erosion.py`).
- [`17_aghs3_encounter_and_trap_terrain_anatomy.md`](reports/17_aghs3_encounter_and_trap_terrain_anatomy.md) — Deep anatomy of Aghs3 (`2483181385`) encounter & terrain elevation hierarchy, staircases, bridges, and sightline framing.
- [`18_sota_realistic_terrain_and_battlefield_pcg.md`](reports/18_sota_realistic_terrain_and_battlefield_pcg.md) — SOTA terrain PCG synthesis (Cordonnier `O(N)` stream-power erosion, Peytavie talus stabilization, Galin anisotropic road routing, Eikonal Lipschitz sightline envelopes -> **V8 Hollow Single-Shell Terrain**).
- [`20_vivid_trees_flowers_grass_wildlife_catalog.md`](reports/20_vivid_trees_flowers_grass_wildlife_catalog.md) — Verified `pak01_dir.vpk` 3-tier woodland canopies, flower hedges, riparian shore kits, and ambient wildlife VFX (`v7_ecotone_kits.py`).

### 3. Adversarial Reviews & Game-Theoretic Design Notes
- [`09_v5_codex_vscript_engine_audit.md`](reports/09_v5_codex_vscript_engine_audit.md) — V5 VScript & LuaJIT hot-loop audit summary.
- [`10_v5_codex_panorama_ui_audit.md`](reports/10_v5_codex_panorama_ui_audit.md) — V5 Panorama UI & layout audit summary.
- [`11_v5_codex_sessions_and_travel_resume.md`](reports/11_v5_codex_sessions_and_travel_resume.md) — Session continuity notes.
- [`12_v6_amon_challenge_and_game_theoretic_projection.md`](reports/12_v6_amon_challenge_and_game_theoretic_projection.md) — Amon Director game-theoretic threat prior + empirical clear-time projection math.
- [`13_v6_codex_amon_audit.md`](reports/13_v6_codex_amon_audit.md) — Codex audit of `amon_director.ts` and Sovereign encounter scaling.

## Local Unpacked Caches & Scripts
- [`scripts/`](scripts/) — Reusable Source 2 VPK / `RED2` / `BinaryKV3` / `EntityLump` extraction tools.
- [`docs/`](docs/README.md) — Offline Valve Developer Community & ModDota API reference mirrors.
- [`unpacked/`](unpacked/), [`repos/`](repos/), [`papers/`](papers/) *(gitignored local caches)* — Decoded Workshop VPKs, cloned reference SDKs, and downloaded preprints.
