# Report 24 — Official Valve Dota 2 7.42 (`dota.vpk`) + 13 Official Immortal/Seasonal Terrains & 98 Hammer Prefabs/Tilesets Master Study

- **Build Inspected**: `ClientVersion=6989`, `SourceRevision=11264029` (`Nov 20 2026`, Official Dota 2 7.42)
- **Unpacked Archive**: [`research/unpacked/official_dota2_742_maps/`](../unpacked/official_dota2_742_maps/) (`255 MiB`, `14` official `.vpk` maps + `68` official `.vmap` prefabs + `30` official `.vmap` tilesets + `pak01_vmdl_bounds.json`)
- **Reproducible Unpacker**: [`research/scripts/unpack_official_dota2_maps.py`](../scripts/unpack_official_dota2_maps.py) (`17.98s`, `0` decode errors)

---

## 1. Executive Summary: Why Valve's Official Dota 2 7.42 Map Surpasses Almost All Custom Maps

While custom Workshop maps often excel at a single arena gimmick, binary inspection of **`dota.vpk` (7.42)** alongside **all 12 official Valve Immortal/Crownfall/Seasonal Terrain VPKs** reveal **seven masterclass engineering & artistic techniques** that give official Dota 2 its unmatched tactile realism, readability, and regional identity:

1. **Balanced `56.13%` Walkable vs. `43.65%` Sculpted Cliff/Massif Ratio (`320 × 328` GridNav = `20,480 × 20,992u`, `0.00%` Blocked Interior Holes)**:
   - Built on `_dotatilegrid_stepheight = 128` (`0..1,024u` gameplay tiers: `Z = 0u` river/streams, `Z = 128u` main jungle/lanes, `Z = 256u` highground bastions/ancients/ward cliffs, `Z = 384u` fountain/upper rims, `Z = 512..3,350u` outer alpine vista peaks).
   - Uses **`393× ent_fow_blocker_node`** entities (`64u` surgical sightline curtains) around Roshan pits, Lotus Pools, Tormentors, and shrines instead of clunky camera-occluding rock boxes.
2. **7.38–7.42 *Wandering Waters* Flowing River & Perimeter Stream Architecture**:
   - Combines **`83× water_generic_000.vmat`** + **`82× materials/models/effects/riverflow.vmat`** + **`17× materials/water/water_flow.vmat`** + **`8× waterfall_00.vmat`** + baked **`maps/dota/water_flow_map.vtex_c`** (`dota_riverflow_fx.vmap` prefab) with **`8× dota_movespeed_modifier_path`** C++ spline currents (`radius = 192..544u` on perimeter streams).
   - Borders wet banks with **`320× water_edges_00..03b.vmdl`**, **`97× lily_pads_edge_00.vmdl`**, **`902× river_rocks001`**, **`117× cattails001.vmdl` + `97× lily_pads001.vmdl` (`prop_dynamic_clientside` wind/water sway, `0` server edicts!)**, **`82×` animated `wildlife_fish001..005`**, **`32× wildlife_frog001/003`**, and **`26× water_creep_camp_fish_trap / fish_pot`** amphibious camp props!
3. **`62.9%` `<64u` & `86.5%` `<96u` Prop Co-Location Across `12,785` 3D Placements (`median NN = 53.1u`)**:
   - Every single tree (`2,394` `ent_dota_tree`) is accompanied by **`1.42` understory shrubs/ferns** (`1,317× tree_oak_leaves_05` + `1,075× tree_oak_leaves_08` + `998× plants001` = `3,390` shrubs) plus **`2,035` golden/white wildflower clumps** (`1,148× flowers_00` + `887× flowers_02`) and **`2.62 MB` `.vgrass`** (`card_flowers_default_001` + `card_grass_default_001..003`).
4. **`100%` Cheek-Framed Staircases & `87.9%` Slope-Tilted Cliff Walls**:
   - Pairs **`965× temple_stairs001`** + **`33× temple_stairs_blocks002`** with **`173×` dedicated modular ramp cheek & corner returns** (`models/props_structures/ramp_wall_lft/rt_001a..002b`, `ramp_ext_lft/rt_001a..002a`, `ramp_int_lft/rt_001a..002a` — `001` Radiant limestone, `002` Dire obsidian!).
   - Tilts **`225 / 256` (`87.9%`)** of `cliff_wall003` instances `> 2°` to hug hillside gradients, skirted by **`2,281× campfire_rocks001`** and **`69× ground_edge001_tintable.vmat`** conformal AO decals.
5. **Four Distinct Outer 7.42 Regional Mini-Biomes Inside One World**:
   - **NW Mines & Stream (`x < -5200, y > +1800`)**: `mines_tileset.vmap` (`mod_mines_path_000`, `mines_rock_000`, `mine_column_01.vmap` with `jakiro_lava_flow.vmat`), `238× temple_stairs001`, `mushrooms_wild_00`, `web_dire_00`, and `prop_dynamic_client_fadeout` `dark_statue.vmdl`.
   - **SE Graveyard & Stream (`x > +5200, y < -1800`)**: `cathedral001.vmdl`, `stone_block004`, `bones_tintable_002`, `candles001`, `urn001..002`, mossy `log002`.
   - **SW Sacred Well & Lotus Pool (`fountain_of_life_update.vmdl`)**: `78× crystal001..005_refract.vmdl`, `32× glow_00.vmdl`, `40× radiant_lightrays.vmdl`, `74× petals_plumblossom_00.vmat`, `103× tree_bamboo_01..02`.
   - **NE Dire Quarry / Statue / Tormentor**: `80×` tilted `dire_chain001_tint`, `115× vapors_white_001..002`, `24× bad_puddle_lava_00.vmat`, `30× statue001`, `dire_river_statue.vmdl`.
6. **Multi-Sphere Intra-Map Atmospheric Color Grading (`env_global_light` + `40` `ent_dota_lightinfo` Spheres + `327` `env_deferred_light_client_only`)**:
   - Global `lightscale = 5.0` (`66°` sun pitch, `[216, 208, 207]`), `ambientscale1 = 5.0` (`[63, 144, 169]` teal sky fill), `ambientscale2 = 1.0` (`[230, 175, 177]` warm ground bounce), `fow_darkness = 2.7`, `light_clouds_00.vtex` (`cloudscale = 6500`), and baked `fog_opacity_map` + `fog_flow_map`.
   - Splits **every weather preset across 4 regional `ent_dota_lightinfo` spheres (`_RF`, `_RB`, `_DT`, `_DF`)**: moving from SW Radiant (`[216,208,207]` ivory sun / `[63,144,169]` teal sky / `[199,229,248]` mist) across the river into NE Dire (`[200,194,251]` lavender sun / `[73,94,200]` indigo ambient / `[227,216,233]` violet mist) creates a seamless **intra-battlefield atmospheric transition**!
7. **Official Prefabs & 12 Immortal Terrain Blueprints (`9,107 – 17,900` Aggregate Props Each)**:
   - Every cosmetic terrain (`dota_ti10`, `dota_journey`, `dota_reef`, `dota_cavern`, `dota_coloseum`, `dota_jungle`, `dota_desert`, `dota_winter`, `dota_autumn`, `dota_spring`, `dota_summer`, `dota_crownfall`) inherits `dota.vpk`'s exact `320×328` `.gnv` while demonstrating how Valve's own environment team kits out **all 8 of our `outworld_tavern` biome themes**!

---

## 2. Official 14-Map Binary Comparison Matrix

| Official Map VPK | Size (`MiB`) | Total Entities | `ent_dota_tree` | Scene Objects | Aggregate Prop Instances | `.vgrass` Size & Card Count | Signature Kit Highlights |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- | :--- |
| **`dota.vpk` (7.42)** | `27.58` | `5,076` | `2,394` | `2,070` | `11,577` | `2,561 KB` (`4`) | `campfire_rocks` (`2,281`), oak shrubs (`2,392`), flowers (`2,035`), `temple_stairs` (`965`), `riverflow` (`82`) |
| **`dota_crownfall.vpk`** | `23.23` | `4,990` | `2,651` | `1,541` | `9,107` | `2,633 KB` (`4`) | Crownfall pines/oaks (`2,651`), `petals_plumblossom` (`80`), `wagon_path` (`65`), `ground_edge` (`63`) |
| **`dota_ti10.vpk`** | `24.56` | `6,734` | `2,394` | `1,301` | `12,395` | `1,525 KB` (`3`) | `bush_ti10_01` (`3,791`), `temple_stairs` (`2,923`), `ti10_tileset_cliffs` (`2,891`), `tree_oldolive2` (`878`), `ti10_goldenbirch` (`598`) |
| **`dota_journey.vpk`** | `23.52` | `5,319` | `2,394` | `1,554` | `15,777` | `4,678 KB` (`12`) | `wall128_composite` (`3,170`), `journey_ivy001` (`2,099`), `wall256_composite` (`1,362`), `journey_maple02` (`765`) |
| **`dota_reef.vpk`** | `23.69` | `4,806` | `2,394` | `1,815` | `11,337` | `3,671 KB` (`8`) | `darkreef_grating_01` (`3,320`), `coral_01` (`2,484`), `coralcliff` + `abyss_coralcliff` (`2,543`), `darkreef_kelp01` (`1,193`) |
| **`dota_cavern.vpk`** | `22.28` | `8,004` | `2,394` | `925` | `14,205` | `1,683 KB` (`4`) | Crystal trees (`1,534`), `schizophyllum2` (`1,159`), `cavecliff002` (`1,100`), `stalagmite_comp` (`884`) |
| **`dota_coloseum.vpk`** | `19.37` | `5,607` | `2,394` | `1,748` | **`17,900`** | `0 KB` (`0`) | `temple_stairs001` (`4,946`), `classical_column001_ivy001` (`4,508`), `wall_bricks/mortar` (`2,474`), `colosseum_column001` (`986`) |
| **`dota_jungle.vpk`** | `24.52` | `6,463` | `2,394` | `1,751` | `16,315` | **`7,565 KB`** (`8`) | `plants_jungle_001` (`3,836`), `jungle_temple_rubble/corner/wall` (`6,579`), `kapok_004` (`1,091`), `candles003` (`1,094`) |
| **`dota_desert.vpk`** | `21.77` | `4,884` | `2,394` | `1,892` | `10,243` | `0 KB` (`0`) | `campfire_rocks` (`2,222`), `bush_tintable` (`2,110`), `desert_leafy_succulent01` (`1,003`), `palm_03a` (`510`) |
| **`dota_winter.vpk`** | `22.47` | `4,435` | `2,394` | `1,590` | `12,559` | `0 KB` (`0`) | Heavy snow pines/oaks, snow cliff walls, frost shrubs, boreal lighting spheres |
| **`dota_autumn.vpk`** | `23.32` | `4,912` | `2,394` | `1,987` | `10,929` | `4,273 KB` (`7`) | `card_grass_autumn_001..005`, golden-russet oaks, leaf drifts |
| **`dota_spring.vpk`** | `24.40` | `5,101` | `2,394` | `2,114` | `11,209` | `4,345 KB` (`8`) | `bush_spring_02` (`2,392`), `card_flowers_spring_001..008`, cherry/plum blossom oaks |
| **`dota_summer.vpk`** | `23.80` | `4,933` | `2,394` | `1,923` | `11,291` | `4,657 KB` (`8`) | `bush_dire_summer_01` (`1,132`), `card_flowers_summer_001..010` |
| **`modular_library_radiant_00.vpk`** | `3.32` | `228` | `69` | `102` | `884` | `0 KB` (`0`) | Canonical spatial gallery of Valve's modular Radiant stairs, walls, plinths, and corners |

---

## 3. High-Value Official Hammer Prefabs for `outworld_tavern` (`workshop_tools_prefabs_and_tilesets.json`)

1. **Authentic Shopkeeper Quarters (`shop_keeper_radiant.vmap` & `shop_blacksmith_dire.vmap`)**:
   - Radiant Secret Shop compound: `secretshop_radiant002.vmdl` pavilion + `secretshop_radiant002_flag.vmdl` (`prop_dynamic_clientside` wind-fluttering banner) + `creep_camp001n.vmdl` + `creep_camp002c.vmdl` + `lamp_flame_tintable.vpcf`.
   - Dire Blacksmith compound: `shopkeeper_table001.vmdl` + `shopkeeper_table_props001.vmdl` + `wheel_barrow001.vmdl` + `candles004.vmdl` (`KEEN_IRONWORKS` / `RISTUL_COLOSSEUM` battleground shops!).
2. **Templar / Twin-Gate Portal Framing (`structure_map_portal.vmap` & `structure_map_templar_portal.vmap`)**:
   - Flanks `models/props_gameplay/team_portal/team_portal.vmdl` with twin guardian statues (`radiant_statue001.vmdl` & `radiant_statue002.vmdl`) + ambient statue glow — directly applicable to **Home Tavern's 3 North Encounter Portals**!
3. **Living River Current & Amphibious Camp Prefabs (`dota_riverflow_fx.vmap`, `creep_camp_river.vmap`, `rune_water_*.vmap`)**:
   - Layers `materials/models/effects/riverflow.vmat` UV-scrolling current strips with `grass_river_01..02.vmdl`, `lilypads_ti10_02.vmdl`, `reef_starfish.vmdl`, `fishing_debris_driftwood.vmdl`, `water_creep_camp_fish_trap.vmdl`, and `cracks_glow_000.vmat` rune decals + `env_deferred_light_client_only`.
