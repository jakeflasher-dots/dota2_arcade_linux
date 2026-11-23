# Research Documentation & Reference Index (`research/docs/`)

Quick navigation to technical documentation, Source 2 binary format decoders, unpacked Workshop lookup caches, and reverse-engineered Workshop & PCG references in [`../reports/`](../reports/).

## Workshop VPK Engineering References & Unpacked Lookup Caches

| Workshop ID | Addon Title | Engineering Report | Unpacked Archive (`research/unpacked/`) | Primary Systems Documented |
| :--- | :--- | :--- | :--- | :--- |
| `1613886175` | **Official Dota Auto Chess** *(巨鸟多多自走棋)* | [`05_dota_auto_chess_1613886175_reference.md`](../reports/05_dota_auto_chess_1613886175_reference.md) | [`1613886175_dota_auto_chess/`](../unpacked/1613886175_dota_auto_chess/) | Board/bench UX, `$1..$6` borders, `1★/2★/3★` projectile combine, mana formulas, parabolic tile hop, and 45 spell AI rules. |
| `2483181385` | **Aghanim's Labyrinth III** *(阿哈利姆的天地迷宫3)* | [`06_aghanims_labyrinth3_2483181385_reference.md`](../reports/06_aghanims_labyrinth3_2483181385_reference.md) & [`17_aghs3_encounter_and_trap_terrain_anatomy.md`](../reports/17_aghs3_encounter_and_trap_terrain_anatomy.md) | [`2483181385_aghanims_labyrinth3/`](../unpacked/2483181385_aghanims_labyrinth3/) | `136` submaps + `30` `lightinfo` spheres, `temple_portal001` + `team_portal` doorways, terrain elevation hierarchy, staircases, bridges, and boss staging. |
| `3670933539` | **OMG: Myriad Forge** *(万象熔炉)* | [`07_omg_myriad_forge_3670933539_reference.md`](../reports/07_omg_myriad_forge_3670933539_reference.md) & [`08_omg_3670933539_ability_draft_and_integration_blueprint.md`](../reports/08_omg_3670933539_ability_draft_and_integration_blueprint.md) | [`3670933539_omg_myriad_forge/`](../unpacked/3670933539_omg_myriad_forge/) | `HeroPrecacheRuntime`, VTEX CSS icon precache, `nodraw_lease`, custom ability tooltip hijacks, and OMG ability/shard draft architecture. |
| `3147450491` | **Dota Gladiator** *(角斗士)* | [`19_dota_gladiator_3147450491_deep_study.md`](../reports/19_dota_gladiator_3147450491_deep_study.md) | [`3147450491_dota_gladiator/`](../unpacked/3147450491_dota_gladiator/) | Multi-chunk VPK layout, arena pacing, shop flow, and visual combat clarity. |

## Geomorphological PCG Terrain, Ecotones & Amon Scaling Reports

1. [`01_ecosystem_and_literature_survey.md`](../reports/01_ecosystem_and_literature_survey.md) — Ecosystem & literature survey.
2. [`02_localhost_arcade_and_bridge_analysis.md`](../reports/02_localhost_arcade_and_bridge_analysis.md) — Localhost listen-server hosting & `AHB/1` + `LKV/1` bridge analysis.
3. [`03_cachyos_hyprland_workshop_tools_audit.md`](../reports/03_cachyos_hyprland_workshop_tools_audit.md) — Linux / CachyOS + Hyprland Workshop Tools audit.
4. [`12_v6_amon_challenge_and_game_theoretic_projection.md`](../reports/12_v6_amon_challenge_and_game_theoretic_projection.md) — Game-theoretic threat prior & online empirical clear-time projection.
5. [`15_algorithmic_randomized_landform_and_ecotone_pcg.md`](../reports/15_algorithmic_randomized_landform_and_ecotone_pcg.md) — Stream-power erosion, stratified uplift, and curved cobblestone road routing.
6. [`18_sota_realistic_terrain_and_battlefield_pcg.md`](../reports/18_sota_realistic_terrain_and_battlefield_pcg.md) — SOTA terrain PCG synthesis & Eikonal Lipschitz sightline-safe hollow single-shell mountain architecture.
7. [`20_vivid_trees_flowers_grass_wildlife_catalog.md`](../reports/20_vivid_trees_flowers_grass_wildlife_catalog.md) — `pak01_dir.vpk` 3-tier woodland flora, flower hedges, riparian shore kits, and ambient wildlife VFX.

## Unpack & Decode Scripts (`research/scripts/`)

- [`../scripts/unpack_dac_and_aghs3.py`](../scripts/unpack_dac_and_aghs3.py) — Source 2 `RED2` / `BinaryKV3` / `Panorama` / `EntityLump` decoder for `1613886175` (DAC) and `2483181385` (Aghs3).
- [`../scripts/unpack_3670933539_all_vpks.py`](../scripts/unpack_3670933539_all_vpks.py) — Multi-VPK decoder for `3670933539` (OMG: Myriad Forge).
- [`../scripts/unpack_3147450491_gladiator.py`](../scripts/unpack_3147450491_gladiator.py) — Multi-chunk VPK unpacker for `3147450491` (Dota Gladiator).
