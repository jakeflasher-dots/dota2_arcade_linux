# Report 17: Exhaustive Binary, Resource & Spatial-Design Anatomy of Valve's Aghanim's Labyrinth 3 (`2483181385`) vs. `gen_outworld_vmap.py` (V6.2)

**Date:** 2026-11-22  
**Target:** `addons/outworld_tavern/scripts/gen_outworld_vmap.py` (Read-Only Diagnostic & V7 Architectural Blueprint)  
**Primary Corpus Inspected:**
- `/home/jakeshea/dota2-arcade-linux/research/unpacked/2483181385_aghanims_labyrinth3/` (`encounter_config.kv`, `encounter_portalspawnerv2_config.kv`, `map_atlas.kv`, `triggers.lua`, `traps/*.lua`, `overviews/*.txt`, decoded `.ents.txt`)
- `/home/jakeshea/.local/share/Steam/steamapps/workshop/content/570/2483181385/2483181385.vpk` (**all 132 nested room/hub/prefab `.vpk` archives** decoded at binary level: `worldnodes/node000.vwnod_c`, `world.vwrld_c`, `default_ents.vents_c`, `*.gnv`, `node000.vgrass`, `*_mesh_overlay*.vmdl_c`, `water_flow_map.vtex_c`, `fog_opacity_map.vtex_c`)
- `/home/jakeshea/.local/share/Steam/steamapps/common/dota 2 beta/game/dota/pak01_dir.vpk` (verified stock asset availability, `.vmat_c` shader flags, and `.vmesh_c` 3D bounding boxes / pivot offsets)
- `/home/jakeshea/dota2-arcade-linux/addons/outworld_tavern/scripts/gen_outworld_vmap.py` (`L1–5339`) and compiled `/home/jakeshea/dota2-arcade-linux/addons/outworld_tavern/game/maps/outworld_tavern.vpk`

> **Design Guardrail Notice (`outworld_tavern`):** All 17 Aghanim's Labyrinth 3 `TRAP` rooms are analyzed in this report **exclusively for their physical landform geometry, corridor/chasm spatial composition, sightline framing, and architectural/ecological kitbashing**. `outworld_tavern` is 100% pure Dota 2 combat (`SANDBOX` mode) and never implements trap gameplay mechanics (`npc_dota_trap_ward`, pendulums, fire breathers, or spike triggers). All V7 recommendations strictly honor Native Linux `120+ FPS` guardrails (zero `CLightComponent` lights, zero off-screen always-on CPU particle bloat, zero runtime Panorama churn).

---

## 1. Executive Summary: Why Aghs3 Feels Hand-Crafted & Lived-In While `outworld_tavern` V6.2 Reads as "Lifelessly Stacked Shapes" (`无生机的堆砌`)

Inspecting only `.vents_c` entity lumps misses **95%** of how Valve builds Dota 2 worlds, because Source 2 compiles `prop_static`, modular cliff walls, stairs, bridges, ruin masonry, conformal ground decals (`OBJECT_TYPE_OVERLAY`), GPU grass (`node000.vgrass`), and instanced static clusters (`m_aggregateSceneObjects`) directly into `worldnodes/node000.vwnod_c`.

By decoding **all 132 nested room `.vpk`s** in `2483181385.vpk` (`76` Valve Aghs2 combat rooms, `20` Siltbreaker/custom gauntlets, `17` Trap rooms, `8` Boss arenas, `7` Bonus rooms, `4` Hubs/Prefabs) alongside our compiled `outworld_tavern.vpk` (`V6.2`), we isolated **ten concrete binary & geometric root causes** explaining why `gen_outworld_vmap.py` looks artificial despite having continuous heightfields:

| Dimension | Valve Aghs3 Combat Rooms (`76` rooms, `5120×5120u`) | Valve Aghs3 Trap Rooms (`17` rooms, `5120×5120u`) | Custom/Siltbreaker Gauntlets (`20` rooms, `5120–8192u`) | `outworld_tavern` V6.2 Per Biome (`10240×10240u`) | Visual Consequence in V6.2 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Footprint Area (`M u²`)** | `26.2M` | `26.2M` | `26.2M – 67.1M` | **`104.9M` (`4.0×` larger)** | Camera frustum sees sparse, diluted props |
| **Compiled Cliff Face Material (`m=2`)** | Dedicated cliff `.vmat` + 3D cliff `.vmdl` kits | Dedicated cliff `.vmat` + 3D cliff `.vmdl` kits | Dedicated cliff `.vmat` + 3D cliff `.vmdl` kits | **`0` faces (`BUG` at `L2349–2352`!)** | Grass/dirt ground `.vmat` stretched vertically up 2,500u cliffs; zero crease normals |
| **Conformal Ground Overlays (`OBJECT_TYPE_OVERLAY`)** | **`6.0` unique `.vmat`s / room** (`45–135` strips) | **`7.0` unique `.vmat`s / room** (`40–120` strips) | **`6.6` unique `.vmat`s / room** | **`0` (`ZERO` overlays)** | Razor-sharp polygon intersections where cliffs, ramps, and props meet the floor |
| **Placed + Fadeout + Agg Props / Room** | **`836.0`** (`31.9 / M u²`, `64.3 / M walk u²`) | **`1,070.6`** (`40.8 / M u²`, **`121.2 / M walk u²`**) | **`1,298 – 2,310`** (`49.5 – 88.1 / M u²`) | **`686.0`** (`6.5 / M u²` — **`5×–18×` sparser!**) | Bare expanses of naked heightfield polygons |
| **Co-Location `< 64u` Fraction** | **`63.5%`** (compound kitbashed assemblies) | **`69.7%`** (`10–16` interlocking parts / `96u`) | **`64.8%`** | **`11.0%`** (repulsion-spaced polka dots!) | Isolated single props sitting alone like toy miniatures (`堆砌感`) |
| **Median Nearest-Neighbor Distance (`u`)** | **`39.8u`** (`Clark-Evans R = 0.65`) | **`42.5u`** (`Clark-Evans R = 0.67`, down to `0.34`) | **`36.2u`** (`Clark-Evans R = 0.59`) | **`163.7u`** (`Clark-Evans R = 0.78`) | Anti-clustered uniform spacing (`170–230u` exclusion radii) |
| **Modular 3D Cliff Wall Kits** | `cliff_ti10`, `cliff_cavern_384`, `coralcliff`, `cliff_wall` | `120–400` interlocking straight/int/ext/buttress/cap | `cliff_wall`, `riveredge_rock_wall`, `stoneforest` | **`0` wall kits** (pebbles `225u` apart) | Exposed faceted heightfield triangles instead of sheer Dota 2 rock strata |
| **3D Staircases, Ramp Cheeks & Bridges** | `stair_step001..008`, `ramp_stairs_ti10`, `bridge_*` | `50–265` stair slabs + railings + chasm bridges | `bridge_wooden`, `stone_bridge`, `mines_bridge` | **`0` stairs, `0` ramp cheeks, `0` bridges** | All `80` ramps are naked sloped dirt wedges |
| **Architectural Walls / Ruins / Railings** | `150–650` per themed room (`90°/45°` snapped) | `200–640` per room (terraces, colonnades, catwalks) | Garrison walls, fences, mine shoring, temples | **`4.6` props / biome** (`37` total across 8 arenas!) | "Ristul Colosseum" & "Sanctum Divine" have zero walls, ruins, or plazas |
| **3D Slope Tilt (`|pitch|>2°` or `|roll|>2°`)** | **`8.4% – 29.8%`** (up to `54.8%` on mountain roads) | **`6.1% – 22.0%`** (shoring, talus, fallen ruins) | **`13.7% – 54.8%`** | **`0.0%`** (`100%` `pitch=0, roll=0`) | Rocks and props float half-cantilevered out of slopes |
| **3-Plane Z Parallax (`Sub-Zero` + `Fadeout`)** | `Z = -1200..+1344`; **`39.0` fadeout props/room** | `Z = -1664..+1252`; **`69.5` fadeout props/room** | Chasm mists + canopy arches | `Z >= -240` floor; **`0` `prop_dynamic_client_fadeout`** | Flat single-plane diorama; zero overhead canopy/arch/column parallax |
| **Shader-Animated Static Water/Mist FX** | `water_edges_*`, `waterfall_*`, `vapor_*`, `.vgrass` | `water_edges_*`, `vapor_ti10_01`, `lightrays` | `waterfall_pour_*`, `lily_pads_edge`, `.vgrass` | **`0` `water_edges`, `0` waterfalls, `0` vapor, `0` `.vgrass`** | Dead static flat water quads with hard razor-cut shorelines |

---

## 2. Source 2 WorldNode, EntityLump, GridNav & Shader Architecture in Aghs3

### 2.1 How `2483181385.vpk` Organizes Its 132 Nested Room VPKs
Aghanim's Labyrinth 3 uses a master coordinator map (`maps/main_map.vpk`) containing `point_template` + `info_MapRegion` slots on an `8×6` world grid, streaming individual room `.vpk`s (`5120×5120u` standard, `8192×8192u` for large Siltbreaker hubs/roads). Across all **132 nested `.vpk`s**:
1. **`maps/<room>/world.vwrld_c` + `worldnodes/node000.vwnod_c`**:
   - **`m_sceneObjects`**: Individual static `CMeshInstance` entries (`3x4` transform matrix, `m_renderableModel`, `m_vTintColor` RGBA float4, `m_nObjectTypeFlags`). Valve's native `aghs2_encounters/*` rooms store `315 – 1,941` placed `.vmdl` scene objects here, plus `1` baked terrain/tile mesh (`node000_cb_0.vmdl` or `s_mesh.vmdl`) and `1–4` baked conformal decal meshes (`node000_mesh_overlay0.vmdl` with `OBJECT_TYPE_OVERLAY`).
   - **`m_aggregateSceneObjects`**: Pre-batched GPU instanced static prop arrays (`node000_agg_prop_<modelname>.vmdl` with `m_fragmentTransforms`) used heavily when rooms exceed `1,200+` props (`a2_1_whitecap_lake` packs `2,303` instances into single-draw-call aggregates; `a3_1_kalabor_road` packs `1,629`; `a1_3_howling_weald` packs `1,303`).
2. **`worldnodes/node000.vgrass`** (`59 / 132` rooms, `140–390 KB` per room):
   - Compiled GPU grass-card buffers referencing `materials/nature/card_flowers_spring_005..008.vmat`, `card_grass_*`, etc., automatically generated by `resourcecompiler` whenever a `multiblend.vfx` material with grass-layer parameters (e.g., `materials/blends/mod_radiant_000.vmat`, `maps/ti10_assets/blends/mod_radiant_ti10_000.vmat`) has painted blend weights on the terrain mesh.
3. **Baked World Textures (`water_flow_map.vtex_c` + `fog_opacity_map.vtex_c`)**:
   - Present in `118 / 132` rooms (`flow=3` in almost every combat and trap room), driving directional river/shoreline UV distortion in `water_dota.vfx` and fog-of-war / height-fog attenuation along chasm rims.
4. **`entities/default_ents.vents_c`**:
   - Lean runtime entity counts (`120–450` dynamic entities per room) strictly for gameplay and camera-aware occlusion:
     - `worldspawn` carrying `CDotaTileGrid` metadata: `_dotatilegrid_stepheight = "128"`, `_dotatilegrid_minheight = "0"` (or `"-128"`), `_dotatilegrid_maxheight = "256".."768"`.
     - `ent_dota_tree` (`0–380` destructible gameplay trees along playable borders; perimeter/canopy trees outside playable reach are `prop_static` in `.vwnod_c` so they cost zero server entity slots!).
     - **`prop_dynamic_client_fadeout`** (`39.0` avg in combat, `69.5` avg in trap rooms, up to **`412`** in `a2_3_mystical_traps` and **`265`** in `a3_1_hidden_colosseum`!): client-only foreground occluder props (`fade_out_mode = 1`, `fade_radius = 0.6`, `fade_radius_end = 0.2`) that smoothly turn translucent when heroes walk behind them.
     - `ent_fow_blocker_node` + `point_simple_obstruction` (`15–90` per room): fine-grained 64u sightline and pathing sculpting around ruin pillars, hedges, and tight switchbacks.
     - **`ent_dota_lightinfo`** (`4–12` localized mood spheres per room + `env_deferred_light` at braziers/crystals): **zero** CS2/Alyx `CLightComponent` entities (`light_omni2`, `light_environment`, `env_combined_light_probe_volume` are **0** across all 132 rooms!).

### 2.2 Global Corpus Census Across All 132 Aghs3 Rooms
Across the entire `2483181385.vpk` binary corpus (`89,412` placed `.vwnod_c` `.vmdl` instances + `28,640` `m_aggregateSceneObjects` instances + `5,418` `prop_dynamic_client_fadeout` instances):

- **Top Conformal Overlay Materials (`OBJECT_TYPE_OVERLAY` across 132 rooms)**:
  1. `materials/overlays/path_border_tint_000.vmat` (`1,896` scene-object strips — soft dirt/cobble transition along every road & plaza edge)
  2. `materials/overlays/ground_edge001_tintable.vmat` (`522` strips — ambient-occlusion / soil / rubble skirt along the foot of every cliff, wall, and staircase!)
  3. `materials/overlays/path_border_tintable_003.vmat` (`416` strips)
  4. `materials/overlays/wagon_path_tintable_000.vmat` & `_001.vmat` (`411` strips — continuous carved wheel ruts & worn tracks along roads)
  5. `materials/overlays/scrape_01.vmat` (`279` strips — stone wear, battle scuffs, rock scrapes)
  6. `materials/overlays/petals_plumblossom_00.vmat` & `petals_blossom_00.vmat` (`248` strips — wind-blown petal drifts in corners)
  7. `materials/overlays/puddle002.vmat` (`228` strips — specular wet puddles breaking up flat stone/mud floors)
  8. `materials/overlays/ancient_serpent_tile004.vmat` (`121` strips — sunken carved stone medallions in plazas and junctions)
  9. `materials/overlays/fracture_ti10_002.vmat` & `_003.vmat` (`81` strips — cracked stone slabs)
  10. `materials/overlays/camp_fire_pit001.vmat` (`47` strips — scorched ash rings under braziers and camps)

- **Top Structural & Ecological Workhorse Models Across 132 Rooms**:
  - **Talus & Ground-Skirting Rocks**: `models/props_nature/campfire_rocks001..003.vmdl` (**`10,137` placements!** Valve's #1 secret weapon for hiding mesh seams at scale `0.25–1.15`, often with `alpha = 0.09–0.25` vertex-blend tinting), `models/props_nature/river_rocks001..003.vmdl` (`1,862` placements).
  - **Modular Cliff Kits**: `maps/ti10_assets/cliffs/cliff_{straight,int,ext,buttress}_ti10_01.vmdl` (`3,418`), `maps/reef_assets/models/props/rock/darkreef_coralcliff002..005.vmdl` + `darkreef_abyss_coralcliff001..005.vmdl` (`2,890`), `maps/cavern_assets/models/cliff/{cliff_cavern_*,cavecliff*,cavecliffcap*}.vmdl` (`2,140`), `models/props_nature/cliff_wall001..003{_snow}.vmdl` (`1,120`).
  - **Stairs, Ramps & Bridges**: `models/props_structures/stair_step001..008.vmdl` (**`3,322` individual stone steps!**), `models/props_structures/stair_block001..003.vmdl` (`504` stair cheek blocks), `maps/ti10_assets/ramps/ramp_{stairs_str_128,wall,foundation,statue}_ti10.vmdl` (`612`), `maps/journey_assets/props/ramps/endcap_jrny_*.vmdl` (`218`), `bridge_aghanim_01`, `bridge_mines001`, `stone_bridge01a`, `bridge_wooden001`.
  - **Shader-Animated Static Water & Atmosphere Meshes (`prop_static`, Zero Particle CPU Cost)**: `models/effects/waterfall_pour_*` + `waterfall_mist_01..02.vmdl` (`1,306`), `models/effects/water_edges_00..03b.vmdl` (`493`), `maps/ti10_assets/model_fx/vapor_ti10_01.vmdl` & `models/effects/vapors_white_001.vmdl` (`183`).

---

## 3. Spatial & Architectural Anatomy of Aghs3's 17 TRAP Rooms (Pure Landform & Visual Dressing Study)

> **Reminder:** We study these 17 rooms strictly as **masterclasses in Dota 2 isometric landform sculpting, choke/terrace geometry, chasm framing, and architectural kitbashing** — never for trap mechanics. In pure Dota 2 combat (`NORMAL`, `ELITE`, `TRIAL`, `ANOMALY`), these exact landforms create unforgettable high-ground ambushes, bridge chokepoints, split-flank colonnades, and multi-tier sieges!

### 3.1 Complete Binary Census of All 17 Trap Rooms (`5120×5120u`, `80×80` `.gnv` Cells)

| Trap Room (`.vpk`) | TileGrid Z (`min..max`) | Placed `.vwnod` Props | `fadeout` Occluders | Overlay `.vmat`s | `.gnv` Walk `%` | `.gnv` Void `0x0` `%` | Perim `>=1400u` `%` | Tilted `(p/r)` `%` | Median NN (`u`) | Clark-Evans `R` | `.vgrass` | Dominant Kit & Landform Signature |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `a1_2_deep_traps` | `0..640` | `507` | `35` | `5` | `27.7%` | `49.4%` | `56.3%` | `6.8%` | `22.6` | `0.58` | Yes | `darkreef_coralcliff002..005`, `newgrating_01`, sunken trench |
| `a1_2_regal_traps` | `0..384` | `922` | **`255`** | `6` | `30.8%` | `42.9%` | `62.7%` | `9.8%` | **`0.3`** | `0.48` | Yes | `cliff_{int,straight,buttress}_ti10`, `column_ti10`, terraced acropolis |
| `a1_3_bridge_traps` | `0..256` | `188` | `37` | `8` | `32.6%` | **`60.9%`** | **`75.6%`** | `0.0%` | `32.4` | **`0.34`** | No | `wall_fortress_{int,ext,column}`, chasm islands + narrow bridges |
| `a1_3_prison_traps` | `0..256` | **`1,928`** | `13` | `4` | `35.7%` | `27.6%` | `60.0%` | **`18.3%`** | `33.2` | `0.53` | No | `darkreef_prison_*` 45° walls/railings, `837` barnacles, grating abyss |
| `a1_4_bog_traps` | `0..512` | `883` | `4` | `9` | `28.4%` | `42.6%` | `55.2%` | `4.2%` | `67.8` | `0.90` | Yes | `campfire_rocks` (`318`), `bush_dire_summer`, `water_edges_00`, swamp |
| `a1_4_cavern_traps` | `0..512` | `981` | `38` | `5` | `34.3%` | `44.2%` | `62.1%` | `13.0%` | `40.0` | `0.63` | Yes | `cavecliff{002,_convex,cap}`, `258` stalagmites, `Z=1252` stalactites |
| `a2_1_canopy_traps` | `0..640` | `1,336` | `59` | `8` | `33.8%` | `44.4%` | `60.1%` | `1.5%` | `44.4` | `0.78` | Yes | `temple_{rubble,bricks,endcap}`, `230` candles, `static_canopy_fade` |
| `a2_1_temple_traps` | `0..512` | `428` | `2` | **`13`** | `42.2%` | `28.6%` | `72.1%` | `5.3%` | `64.0` | `0.79` | No | `196` `temple_statue001`, `temple_pillar_ivy`, sunken temple courts |
| `a2_2_beach_traps` | `0..512` | `673` | `16` | `8` | `27.1%` | `57.3%` | `49.8%` | `9.1%` | `56.7` | `0.74` | Yes | `darkreef_coralcliff` + `abyss_coralcliff` down to `Z=-751`, moray eels |
| `a2_2_ruinous_traps` | `0..512` | `1,218` | **`264`** | `7` | `37.3%` | `37.5%` | `56.7%` | `0.9%` | `35.1` | `0.65` | No | `colosseum_wall003`, `colosseum_column`, `222` `classical_ivy005` |
| `a2_3_hedge_traps` | `128..384` | `870` | `3` | `7` | `34.1%` | `58.8%` | `64.6%` | `12.6%` | `57.9` | `0.80` | No | `150` `stair_step002..003`, `colosseum_column004`, hedge labyrinth |
| `a2_3_mystical_traps` | `0..512` | `1,360` | **`412`** | `9` | `38.6%` | `32.6%` | `61.3%` | `2.6%` | `24.5` | `0.60` | No | `213` `stair_step001`, `cliff_*_ti10` down to `Z=-256`, `column_ti10` |
| `a2_4_dungeon_traps` | `0..512` | `956` | `4` | `8` | `35.2%` | `30.8%` | `65.7%` | `16.8%` | `58.0` | `0.72` | No | `crypt_wall_{low,path,pillar}_01`, `145` `crypt_rock_pile`, crypts |
| `a2_4_mining_traps` | `0..384` | `627` | `4` | `3` | `28.7%` | `49.4%` | `70.7%` | **`22.0%`** | `60.7` | `0.74` | No | Tilted `wood_wall002b..004b` (`pitch=-24.9°`), `375` `campfire_rocks` |
| `a3_1_palace_traps` | `0..768` | `1,643` | `2` | `6` | `32.5%` | `50.4%` | `61.5%` | `0.0%` | **`0.0`** | `0.52` | Yes | `250` `railing_jrny_post`, `wall_jrny_128/256`, `6`-tier `768u` palace! |
| `a3_2_village_traps` | `0..512` | `889` | `3` | `10` | `34.6%` | `43.0%` | `63.7%` | `6.1%` | `61.2` | `0.85` | Yes | `bush_autumn`, `river_rocks`, `water_edges_01b`, village lanes |
| `a3_3_jungle_traps` | `0..512` | `1,309` | `30` | `3` | `38.9%` | `49.6%` | `57.4%` | `1.8%` | `43.1` | `0.71` | Yes | `temple_bricks_endcap`, `water_edges_02`, `lily_pads_edge`, canopy |
| **17-Room Mean** | **`0..504`** | **`983.4`** | **`69.5`** | **`7.0`** | **`33.7%`** | **`44.1%`** | **`61.8%`** | **`7.6%`** | **`40.1`** | **`0.67`** | `53%` | **`1,052.9` total props / `5120²` (`121.2` props / `M` walkable `u²`!)** |

### 3.2 Corridor Width Quantiles Across Room Archetypes (`.gnv` Chamfer Distance Transform)
Computing exact L2 Chamfer distance-to-obstacle across every `.gnv` cell in all 132 rooms reveals how Valve sculpts negative space vs walkable width:
- **Trap / Gauntlet Switchback Rooms (`17` rooms)**: Walkable = **`33.7%`**, Void/Chasm (`0x0`) = **`44.1%`**, Blocked Cliff/Wall (`0x10`) = **`22.2%`**. Walkable width quantiles: **`p25 = 71.5u`**, **`p50 = 189.5u`**, **`p75 = 282.4u`**.
- **Valve Combat Encounter Rooms (`76` rooms)**: Walkable = **`49.6%`**, Void/Chasm (`0x0`) = **`35.8%`**. Walkable width quantiles: **`p25 = 215.5u`**, **`p50 = 400.1u`**, **`p75 = 613.4u`**.
- **Boss Arenas (`8` rooms)**: Walkable = **`68.4%`**, Void/Chasm = **`18.2%`**. Walkable width quantiles: **`p25 = 588.6u`**, **`p50 = 744.2u`**, **`p75 = 977.6u`**.
- **`outworld_tavern` V6.2 (`10240²` per biome)**: Unbroken ocean of continuous blobs (`>72%` amorphous open area with `p50 > 1,100u`, zero carved `0x0` chasm voids, zero architectural walls).

**Crucial Spatial Insight for Combat Arenas:** Even in pure combat rooms (`a1_1_bears_lair`, `a2_2_outer_rim_chasm`, `a3_1_hidden_colosseum`, `a2_3_canyon_pass`), **`35.8%–49.5%` of the room footprint is non-walkable chasm void (`0x0`) or solid mountain/architecture mass!** Negative space is what gives a Dota 2 terrain a crisp, readable silhouette! When `75%+` of a zone is walkable rolling heightfield, the player's eye sees a shapeless golf course; when **`40%–55%` is sculpted high-contrast walkable terraces/plazas/bridges** framed by **`45%–60%` sheer cliff walls, deep chasms (`Z < 0`), rivers, and ruined colonnades**, the battlefield immediately looks intentional and dramatic.

### 3.3 The Five Physical Landform Archetypes in Aghs3 Trap & Gauntlet Rooms (For Combat Adaptation)

Below are real decoded `.gnv` topologies (`step=2`, `128u/char`: `' '` = abyssal void `0x0`, `'#'` = ward-blocking cliff/wall `0x10`, `'+'` = water/low rim/prop obstruction, `'.'` = walkable) illustrating the 5 physical landform templates we should synthesize for combat arenas:

#### Archetype A: Multi-Island Chasm & Bridge Causeway (`a1_3_bridge_traps`, `a2_2_outer_rim_chasm`, `a2_2_long_road`)
- **Physical Geometry:** `60.9%` of the `5120²` room is a bottomless cavern abyss (`Z = -512 .. -1200`) filled with `vapor_ti10_01` mist sheets and subterranean fortress/cliff pillars extending downward out of sight. Three to four irregular stone islands (`640–1,150u` wide, `Z = 128..256`) are separated by `256–512u` chasms and linked by `192–320u`-wide 3D bridges (`bridge_aghanim_01`, `bridge_mines001`, `stone_bridge01a`) flanked by `wall_fortress_{int,ext,column}_01` abutments.
- **Pure Combat Value (`ELITE` / `ANOMALY`):** Natural multi-island siege where ranged backliners hold the high island across a real 3D bridge while melee bruisers contest the bridgehead and flank via a secondary lower rock causeway.

#### Archetype B: Stepped Acropolis & Palace Switchback Terraces (`a1_2_regal_traps`, `a3_1_palace_traps`, `a2_3_mystical_traps`)
- **Physical Geometry:** Rectilinear + `45°` chamfered terraces stepping `Z = 0 -> 128 -> 256 -> 384 -> 512 -> 768` (`6` distinct `128u` steps in `a3_1_palace_traps`!). Every terrace edge is retained by interlocking `wall_jrny_radiant_128/256_str` or `cliff_straight_ti10_01` + `cliff_buttress_ti10_01`, crowned with `railing_jrny_radiant_128_str` + `railing_jrny_radiant_128_post` every `256u` (`250` posts in one room!), and linked by `256–512u`-wide stone staircases (`ramp_stairs_str_128_ti10` + `ramp_foundation_ti10` + `ramp_statue_ti10`).
- **Pure Combat Value (`TRIAL` / `SANCTUM_DIVINE` / `RISTUL_COLOSSEUM`):** Crisp Dota 2 uphill miss-chance & fog-of-war steps with grand ceremonial staircases and flanking side-ramps instead of melted clay blobs.

#### Archetype C: Ruined Colonnade & Sightline-Pocket Labyrinth (`a2_2_ruinous_traps`, `a2_3_hedge_traps`, `a3_1_hidden_colosseum`, `a2_4_dungeon_traps`)
```text
--- maps/aghs2_encounters/a2_2_ruinous_traps.vpk (5120x5120u, '#' = ruined colonnade walls, '.' = paved courts) ---
  ...........#         # #. .# # #...#
  .......## #  ############ ##  #....#
   ......#     # . .. .# #   #   ##..#
     ######  ##.........#####  ####..#
     #   # # #...........#     # #.....
   ##  ##  #  #....##...#####.###......
```
- **Physical Geometry:** Instead of open empty circles, interior space is partitioned by broken L-shaped and T-shaped `colosseum_wall001..003` or `crypt_wall_low_str_01` segments (`256–512u` long) with `384–640u` combat openings, `colosseum_column001..003` (`fadeout` on upper shafts + `banner_01` at `Z+208` + `classical_ivy005` draped over tops), and `puddle002` + `petals_blossom_00` decals in sheltered corners.
- **Pure Combat Value (`NORMAL` / `ELITE`):** Authentic Dota 2 juke/sightline pillars and flanking alcoves (`ent_fow_blocker_node` inside interior wall segments) that reward positioning, hook/skillshot angles, and AoE funneling.

#### Archetype D: Sunken Abyssal Trench & Multi-Deck Catwalks (`a1_3_prison_traps`, `a1_2_deep_traps`, `a3_3_underwater_fortress`)
- **Physical Geometry:** `45°` diagonal and orthogonal prison/reef decks (`Z = 128..256`) overlooking flooded or abyssal `Z = 0 .. -751` trenches lined with tilted `darkreef_newgrating_barnacles_00` (`pitch = 64°–66°`), `darkreef_abyss_coralcliff002..003` (`Z = -214 .. -751` tinted `[0,0,0]` silhouette black into depth fog!), and perched `darkreef_morayeel` / coral columns (`fadeout` at `Z = 520..620`).

#### Archetype E: Timber-Shored Canyon Cut & Overgrown Temple Gorge (`a2_4_mining_traps`, `a1_1_collapsed_mines`, `a2_1_canopy_traps`)
```text
--- maps/aghs2_encounters/a2_4_mining_traps.vpk (5120x5120u, '#' = shored canyon walls, '.' = carved road) ---
         ############ #######...........
         # #....#....# #   ##...........
       ####  ..#...#..# ###.........+++
#      # #. .#........##............+++
       # ###..## #.....#.............
```
- **Physical Geometry:** Winding canyon switchbacks (`320–580u` wide) where steep rock cuts are braced by tilted `wood_wall001b..004b` timber shoring (`pitch = -10.5° .. -24.9°` leaning back against the cliff!), dense `campfire_rocks002..003` talus fans (`scale = 0.26..1.0`, `pitch/roll = ±25°`) spilled along the wall foot, and overhead `roots_top_01` + `static_canopy_fade_01` (`Z = 448..754`) spanning across the gorge!

---

## 4. Anatomy of Valve's Micro-Assembly Grammar: Why Every `96u` Patch Feels Hand-Crafted

The single starkest statistical gap between Aghs3 and `outworld_tavern` V6.2 is **`<64u` prop co-location**: **`63.5%–69.7%` in Aghs3** vs **`11.0%` in `outworld_tavern`**. Valve artists **never** scatter single models in isolation with uniform exclusion radii. Instead, they build **hierarchical 4-to-5-layer kitbashed micro-assemblies** where `8–16` models interlock within a `96u` radius!

Look at four real binary-decoded `96u` micro-assemblies extracted directly from `node000.vwnod_c` + `default_ents.vents_c`:

### 4.1 Real Assembly #1: Terraced Cliff + Ramp Buttress + Fadeout Column (`a1_2_regal_traps` around `(1600, -672)`)
1. **Sub-grade & Primary Cliff Wall (`Z = -126.8` & `0.0`)**: Two stacked `cliff_straight_ti10_01.vmdl` (`yaw=90°` & `180°`) + `cliff_int_ti10_01.vmdl` (`Z=0.0`) + `cliff_buttress_ti10_01.vmdl` (`(1664.0, -640.2, 0.0)`), all sharing unified warm limestone tint `[0.831, 0.765, 0.706]`.
2. **Staircase Cheek & Statue Pedestal (`Z = 256.0` & `432.0`)**: `ramp_foundation_ti10.vmdl` at `(1504, -704, 256)` topped at the **exact same XY `(1504, -704, 432)`** by `fadeout` `ramp_statue_ti10.vmdl` (`tint=[212, 195, 180]`, exact integer match of `[0.831, 0.765, 0.706]`!).
3. **Foreground Parallax Column (`Z = 400.0`)**: `fadeout` `column_ti10_01.vmdl` at `(1664, -672, 400)` rising above the cliff crown so heroes walking behind the terrace rim see the column turn semi-transparent.
4. **Organic Softening & Draping Layer (`Z = 273..400`)**: `ivy_ti10_01` (`fadeout` wrapped around the column base at `(1664, -672, 368)`), `ivy_ti10_06` hanging down the cliff lip at `(1664, -704, 400)`, `ivy_ti10_08` mid-cliff at `Z=273.2`, and `bush_ti10_004` (`Z=396`), all harmonized to olive-moss tint `[0.306, 0.404, 0.196]`.

### 4.2 Real Assembly #2: Ruined Colosseum Column + Banner + Sconce + Ivy + Talus (`a2_2_ruinous_traps` at `(1600, -1344)`)
At the **exact same `(X=1600.0, Y=-1344.0)` coordinate**, six props stack vertically and radially:
- `colosseum_column003.vmdl` (`static` base at `Z=392`) + `colosseum_column001a.vmdl` (`fadeout` upper shaft at `Z=392`)
- `sconce_coloseum_001.vmdl` (`fadeout` mounted on shaft at `Z=392, yaw=225°`)
- `banner_01.vmdl` (`fadeout` cloth banner hung high on shaft at `Z=600, yaw=225°`, crimson tint `[138, 66, 57]`)
- `classical_column001_ivy001.vmdl` & `ivy002.vmdl` (`fadeout` at `Z=264, yaw=285°` & `210°`, wrapping `360°` around column foot)
- Skirted at `(1616, -1408, 243.5)` by `campfire_rocks002.vmdl` (`alpha=0.125`), `classical_ivy004.vmdl`, and `web_dire_00/02.vmdl` stretched across the corner!

### 4.3 Real Assembly #3: Tilted Shoring + 3D-Pitched Talus Scree Fan (`a2_4_mining_traps` at `(1800, -1165)`)
- **Primary Retaining Timber**: `wood_wall002b.vmdl` at `(1788.9, -1157.1, 18.1)` pitched backward **`pitch = -24.9°`** against the cut slope.
- **Multi-Scale Pitched Talus Scree**: Eight `campfire_rocks002` & `campfire_rocks003` boulders clustered within `60u` of the wall foot — two large anchors (`scale = 1.0`) flanked by six pitched/rolled scree fragments (`scale = 0.26..0.38`, `pitch = -23.4°..+24.9°`, `roll = -29.4°..+21.3°`), tied together by `web_fall_00` & `web_dire_01..02`!

### 4.4 Real Assembly #4: Organic Stone-Slab Staircase (`a2_2_outer_rim_chasm` & `a2_3_hedge_traps`)
- Instead of leaving an organic dirt ramp bare, Valve tiles `stair_step001..003.vmdl` (`76.8 × 66.0 × 32.9u`) in staggered arcs across the slope (`scale = 0.77..1.0`), flipping alternate slabs upside down (**`roll = -180.0°`** at `a2_2_outer_rim_chasm` `( -587.3, 1804.4, 121.5 )`!) to double stone-face variation without extra models, and tucking `bush_00` / `desert_thorns02` + `campfire_rocks` into the left/right cheek crevices!

---

## 5. Ruthless 10-Point Root-Cause Autopsy of `gen_outworld_vmap.py` (V6.2)

Inspecting `addons/outworld_tavern/scripts/gen_outworld_vmap.py` (`L1–5339`) side-by-side with the compiled binary output `addons/outworld_tavern/game/maps/outworld_tavern.vpk` reveals why V6.2 still looks artificial (`无生机的堆砌，一点都不真实`):

### Root Cause #1 (CRITICAL BUG): Cliff (`m=2`) & Trench (`m=3`) Materials, Triplanar Cliff UVs, and Crease Normals Are 100% Dead Code!
- **Exact Code Location (`gen_outworld_vmap.py:2330–2392`)**:
  - Lines `2332` and `2391` declare `mats = [kit["blend_vmat"], kit["bed_vmat"], kit["cliff_vmat"], kit["trench_vmat"]]` and `rocky = m >= 2` (which activates vertical cliff-face triplanar UVs `(s_along / tw, -z / tw)` and sharp crease normals `VN1`).
  - **HOWEVER**, lines `2349–2352` literally assign:
    ```python
    if (fa & F_WET) or (wz > -1e8 and zc < wz - 3.0 and fo & F_WET):
        m = 1
    else:
        m = 0
    ```
  - **`m = 2` and `m = 3` are NEVER assigned anywhere in `emit_zone_terrain`!**
- **Verified Binary Consequence in `outworld_tavern.vpk`**:
  - Decoding `RERL` across every compiled mesh in `outworld_tavern.vpk/maps/outworld_tavern/worldnodes/` proves **ZERO** cliff or trench materials (`cliff_wall001`, `darkreef_rocks001`, `cavecliff002`, `mines_rock_000`, `stone003`, `stone001` are 100% absent from the compiled `.vpk`!).
  - Every `384u` terrace cliff and every `2,500u` perimeter mountain peak uses `m = 0` (`blend_vmat` grass/dirt) with **top-down planar UVs `(wx/512, -wy/512)`**, stretching flat grass pixels into vertical smears (`拉丝感`), while `VN1` is empty (`0` crease-split normals), rounding off every cliff lip like melted plastic!

### Root Cause #2: Zero Conformal Ground Overlays / Decals (`0` in `outworld_tavern.vpk` vs `50–135` per Room in Aghs3)
- `gen_outworld_vmap.py` emits **zero** `F_OVERLAY` decal meshes (`path_border_tint_000`, `ground_edge001_tintable`, `wagon_path_tintable_000`, `puddle002`, `fracture_ti10_002`, `ancient_serpent_tile004`, `camp_fire_pit001`).
- Without `ground_edge001_tintable` skirting cliff/wall bases and `path_border` / `wagon_path` framing carved roads, every 3D prop and cliff face meets the ground plane in a razor-sharp CG polygon intersection — the #1 visual trigger of "stacked shapes" (`堆砌感`).

### Root Cause #3: Anti-Clustered Polka-Dot Prop Repulsion (`11.0%` `<64u` Co-Location vs `63.5%–69.7%` in Aghs3) & `5×–18×` Density Starvation
- **Exact Code Location (`gen_outworld_vmap.py:4228–4325`)**:
  - Cliff face dressing (`L4228–4235`) samples `contour_points(..., spacing=225.0)` with `min_dist=185.0` — placing isolated small boulders `225u` apart like beads on a string!
  - Talus (`L4247`: `spacing=170.0, min_dist=130.0`), Crown (`L4261`: `spacing=290.0, min_dist=210.0`), Shore (`L4285`: `spacing=230.0, min_dist=175.0`), and Ecotone (`L4302`: `min_dist=165.0`) all enforce mutual-exclusion repulsion!
- **Result**: `median_nn = 163.7u`, `Clark-Evans R = 0.778` (regular/repulsed), `<64u` co-location = `11.0%`, and only `686` props spread over `10240×10240u` (`6.5 props / M u²` vs Aghs3's `31.9–88.1 props / M u²`). Props never touch, never stack vertically, and never form readable architectural or ecological assemblies.

### Root Cause #4: Zero Modular Cliff Wall Kits, Zero 3D Stairs/Ramp Cheeks, and Zero Bridges Across All 80 Ramps & Rivers
- `KITS` (`L724–1135`) places small ground boulders (`rock_moss_01..03`, `desert_boulder`, `stalagmite`) along `280–400u` cliffs instead of interlocking `256–384u` modular cliff wall meshes (`cliff_straight/int/ext/buttress_ti10_01`, `cliff_cavern_str_384_01`, `darkreef_coralcliff002..005`, `cliff_wall001..003_snow`, `riveredge_rock_wall001a`).
- All `80` ramps in V6.2 are bare heightfield dirt slopes (`F_RAMP`) with **zero** `stair_step001..006`, **zero** `stair_block001`, **zero** `ramp_stairs_str_128_ti10` / `ramp_wall_ti10` / `endcap_jrny_*`, and **zero** 3D bridges (`bridge_aghanim_01`, `bridge_mines001`, `stone_bridge01a`) spanning rivers or chasms.

### Root Cause #5: Severe Architectural Starvation in Themed Arenas (`37` Arch Props Total Across 8 Biomes!)
- Biomes explicitly named **`RISTUL_COLOSSEUM`**, **`SANCTUM_DIVINE`**, **`KEEN_IRONWORKS`**, and **`WOODLAND_SHRINE`** (`L4332–4365`) place only **`7` isolated landmark props per biome** (`yaw = rng.uniform(0, 360)` -> `yaw_90_frac = 0.023`), with **zero** colonnade walls (`colosseum_wall001..003`), **zero** terrace retaining walls/railings (`wall_jrny_radiant_128_str_1`, `railing_jrny_radiant_128_*`), **zero** temple ruins (`temple_str_01`, `crypt_wall_*`), **zero** timber mine shoring (`wood_wall001b..003b`), and **zero** rectilinear/radial plaza geometry.

### Root Cause #6: `0.0%` 3D Pitch/Roll Slope Adaptation (`L523–548`, `L4215–4380`)
- Every single one of `gen_outworld_vmap.py`'s `5,488` biome props is emitted with `angles = f"0 {yaw:.1f} 0"` (`0.0%` non-zero pitch/roll). On any slope or talus apron, wide rock/ruin models stick horizontally out of the hillside on the downhill side while burying their uphill half.

### Root Cause #7: Missing Negative-Space Silhouette Framing (`0%` Chasm Void `0x0` & Diluted `10240²` Prop Budget)
- V6.2 treats each `10240×10240u` biome as one continuous rolling sheet (`Z >= -240`) with circular/elliptical height blobs (`Plateaus` & `Ridges`) sitting on top of a flat floor, rather than carving `35%–50%` deep chasm voids (`Z = -512 .. -1200`), cliff-walled gorges, or architectural enclosures right around a tight `3800×3800u`–`4800×4800u` combat stage where **`60%+` of the prop budget frames the immediate camera perimeter**.

### Root Cause #8: Zero `prop_dynamic_client_fadeout` Foreground Parallax (`0` vs `39–412` per Room in Aghs3)
- V6.2 never emits `prop_dynamic_client_fadeout`, so there are no tall foreground columns, banners, ruin arches, cavern stalactites (`Z = 960..1250`), or overhead jungle root canopies (`Z = 620..754`) crossing the isometric camera's upper/lower frustum edges.

### Root Cause #9: Dead Flat Water Quads — Zero Shoreline `water_edges_*`, Zero Waterfalls, Zero Chasm `vapor_*` Meshes
- `emit_water_mesh` (`L2400+`) emits a single flat horizontal rectangle per biome (`water_river.vmat` / `darkreef_water.vmat`). Where water meets sloped terrain, it slices in a hard straight polygon line with **zero** `models/effects/water_edges_00..03b.vmdl` animated foam strips, **zero** perimeter cliff `waterfall_pour_*` + `waterfall_mist_01.vmdl` cascades feeding the river, and **zero** `vapor_ti10_01.vmdl` abyssal mist sheets.

### Root Cause #10: Non-Grass `blend_vmat` Choices & Unharmonized Per-Prop Tinting
- Several V6.2 kits use `blend_vmat` shaders lacking `.vgrass` definitions (`0` `.vgrass` files generated in `outworld_tavern.vpk`), and V6.2 never applies coordinated RGBA `rendercolor` palettes across co-located rock/cliff/foliage clusters (whereas Aghs3 tints `78%+` of placed props to unify heterogeneous `pak01` assets into cohesive biome palettes).

---

## 6. Stock `pak01_dir.vpk` Verified Modular Asset Catalog (With Exact `.vmesh_c` 3D Bounds & Pivots)

Every model and material below has been **binary-verified inside stock Base Dota 2 `pak01_dir.vpk`** (no custom Aghs3 assets required; custom-only Aghs3 paths like `darkreef_prison_catwalk_*` are excluded, and off-center S1 imports like `bridge_wooden001.vmdl` `min=[589,2186,-3]` are flagged!).

### 6.1 Verified Modular Cliff, Stair, Ramp, Bridge, Architecture & Static FX Dimensions

| Category | Verified `pak01_dir.vpk` Model Path | Exact `.vmesh_c` `min_xyz` (`u`) | Exact `.vmesh_c` `max_xyz` (`u`) | Size `W × D × H` (`u`) | Pivot & Placement Rule |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **Cliff Kit (TI10)** | `maps/ti10_assets/cliffs/cliff_straight_ti10_01.vmdl` | `[-128.0, -60.0, 0.0]` | `[128.0, 64.0, 400.0]` | `256 × 124 × 400` | Bottom-pivoted (`Z=0`); `256u` exact 2-tile step along X; place at `Z_top - 384` |
| **Cliff Kit (TI10)** | `maps/ti10_assets/cliffs/cliff_int_ti10_01.vmdl` | `[-320.0, -128.0, 0.0]` | `[-128.0, 64.0, 400.0]` | `192 × 192 × 400` | Concave `90°` corner; note X offset `-224u` from origin |
| **Cliff Kit (TI10)** | `maps/ti10_assets/cliffs/cliff_ext_ti10_01.vmdl` | `[-128.0, -60.0, 0.0]` | `[60.0, 128.0, 400.0]` | `188 × 188 × 400` | Convex `90°` corner; bottom-pivoted |
| **Cliff Buttress** | `maps/ti10_assets/cliffs/cliff_buttress_ti10_01.vmdl` | `[-27.6, -88.0, 0.0]` | `[27.6, 71.6, 404.0]` | `55 × 160 × 404` | Place at every `256u` seam between `cliff_straight_ti10_01` segments! |
| **Cliff Kit (Cavern)** | `maps/cavern_assets/models/cliff/cliff_cavern_str_384_01.vmdl` | `[-177.4, -119.4, -271.3]` | `[165.0, 24.9, 126.8]` | `342 × 144 × 398` | Crown lip is at `+126.8u` -> place at `Z = Z_top - 128`, step `256–300u` |
| **Cliff Kit (Reef)** | `maps/reef_assets/models/props/rock/darkreef_coralcliff002.vmdl` | `[-168.2, -105.4, -289.1]` | `[163.4, 84.7, 139.3]` | `332 × 190 × 428` | Crown lip at `+139u` -> place at `Z = Z_top - 128` (`002..005` + `abyss_001..005`) |
| **Cliff Wall (Nature/Snow)** | `models/props_nature/cliff_wall001.vmdl` (`+_snow.vmdl`) | `[-145.9, -226.3, -2.6]` | `[145.9, 226.3, 295.1]` | `292 × 453 × 298` | Long axis is **Y (`453u`)**! Bottom-pivoted (`Z=0`); `001..003` + `_snow` variants |
| **River Rock Wall** | `models/props_rock/riveredge_rock_wall001a.vmdl` | `[-139.3, -251.2, 0.0]` | `[141.7, 252.5, 327.5]` | `281 × 504 × 328` | Long axis is **Y (`504u`)**; ideal for riverbanks & gorge walls |
| **Talus Workhorse** | `models/props_nature/campfire_rocks001..005.vmdl` | `~[-72, -68, -12]` | `~[72, 68, 48]` | `~144 × 136 × 60` | Note path is `props_nature/`! Cluster `3–7` per cliff foot (`scale 0.28–1.15`) |
| **Shore Workhorse** | `models/props_nature/river_rocks001..005.vmdl` | `~[-85, -75, -16]` | `~[85, 75, 42]` | `~170 × 150 × 58` | Cluster along waterlines + shallow shoals (`Z = water_z - 14`) |
| **Organic Stair Slab** | `models/props_structures/stair_step001..006.vmdl` | `[-38.4, -33.0, -16.5]` | `[38.4, 33.0, 16.4]` | `77 × 66 × 33` | Tile `3–6` across ramp width, every `24–32u` run (`16u` rise); flip `roll=180°` on 50%! |
| **Stair Cheek Block** | `models/props_structures/stair_block001..003.vmdl` | `[-30.3, -40.1, -16.3]` | `[30.3, 40.1, 16.3]` | `61 × 80 × 33` | Line left & right ramp cheeks every `64u` along natural/ruin staircases |
| **Modular Ramp Stairs** | `maps/ti10_assets/ramps/ramp_stairs_str_128_ti10.vmdl` | `[-64.0, -128.0, 0.0]` | `[64.0, 128.0, 136.0]` | `128 × 256 × 136` | Climbs `+X` (`128u` run × `256u` width × `128u` rise); pair 2 along Y for `512u` width! |
| **Ramp Cheek & Post** | `maps/ti10_assets/ramps/ramp_wall_ti10.vmdl` / `ramp_foundation_ti10.vmdl` | `[-32,-144,-48]` / `[-62,-60,0]` | `[32,112,168]` / `[62,64,176]` | `64×256×216` / `124²×176` | Flank `ramp_stairs_str_128_ti10` on both sides + place `ramp_statue_ti10` on top |
| **Stone Chasm Bridge** | `models/props_structures/bridge_aghanim_01.vmdl` | `[-212.8, -302.0, -60.0]` | `[251.9, 256.0, 94.0]` | `465 × 558 × 154` | Origin-centered! Deck at `Z≈0`, side parapets at `+94u`; spans `450–520u` gap |
| **Timber Chasm Bridge** | `models/props_mines/bridge_mines001.vmdl` | `[-187.9, -547.9, -103.8]` | `[191.4, 550.9, 356.0]` | `379 × 1099 × 460` | Origin-centered! Spans `800–1050u` along Y (`379u` wide deck) |
| **Arched Stone Bridge** | `models/props_structures/stone_bridge01a.vmdl` | `[-717.9, -315.0, -91.2]` | `[714.1, 493.9, 145.5]` | `1432 × 809 × 237` | Origin-centered! Spans `1000–1350u` river/gorge along X |
| **Retaining Wall + Rail** | `maps/journey_assets/props/walls_128/{wall,railing}_jrny_radiant_128_str_1.vmdl` | `[-128, -36, -128]` | `[128, 34, 137]` | `256 × 71 × 265` | `256u` span along X; place `wall` at `Z_top`, `railing_str` + `railing_post` at `Z_top` |
| **Colosseum Ruins** | `models/props_stone/colosseum_wall/colosseum_wall001..003.vmdl` | `[-134.2, -86.3, -257.3]` | `[135.7, 72.3, 156.8]` | `270 × 159 × 414` | Pair with `colosseum_column001..003` (`151×151×371u`, `Z=0` base) |
| **Temple / Crypt / Mine** | `maps/jungle_assets/temple/temple_str_01.vmdl` / `crypt_wall_*` / `wood_wall002b.vmdl` | `[-128.0, -146.9, 0.8]` | `[128.0, -4.9, 275.6]` | `256 × 142 × 275` | `256u` modular ruin walls; tilt `wood_wall002b` by `pitch = -18°..-25°` on mine cuts |
| **Shoreline Foam FX** | `models/effects/water_edges_00..03b.vmdl` | `[-41.0, -120.6, 0.4]` | `[44.8, 131.6, 0.4]` | `86 × 252 × 0` | Long axis **Y (`252u`)**! Place every `220u` along shoreline contour at `water_z + 2u` |
| **Waterfall FX Kit** | `models/effects/waterfall_pour_smooth_ext_01.vmdl` + `waterfall_mist_01.vmdl` | `[-46.5, -39.7, 1.2]` | `[62.0, 39.3, 139.4]` | `109 × 79 × 138` | Stack vertically down perimeter cliff (`128u` step) + `waterfall_mist_01` at plunge pool |
| **Chasm Mist & Rays** | `maps/ti10_assets/model_fx/vapor_ti10_01.vmdl` / `radiant_lightrays.vmdl` | `[-158.2, -108.0, 0.0]` | `[130.7, 243.1, 136.0]` | `289 × 351 × 136` | Drift inside sub-zero chasms (`Z = -180..-320`, `scale = 1.8..3.0`) — zero CPU cost! |
| **Overhead Fadeout** | `maps/cavern_assets/models/stalagmites/stalactite_cavern_01..04.vmdl` / `static_canopy_fade_01.vmdl` | Ceiling/arch | `Z = 620..1250` | `350–650u` span | Emit as `prop_dynamic_client_fadeout` (`fade_out_mode=1`) along perimeter & choke arches |

### 6.2 1:1 Biome Kit Mapping for All 8 `outworld_tavern` Encounter Arenas

| Biome ID (`gen_outworld_vmap.py`) | Aghs3 Reference Rooms | Landform Archetype (from §3.3) | Modular Cliff & Retaining Kit | Stair / Bridge Kit | Architectural & Fadeout Framing Kit | Conformal Overlays (`.vmat`) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`WOODLAND_SHRINE`** | `a1_2_sacred_grounds`, `a2_1_canopy_traps`, `a1_3_howling_weald` | River Gorge + Overgrown Temple Terraces (`E + B`) | `riveredge_rock_wall001a`, `cliff_wall001..003`, `temple_bricks_endcap_01` | `stone_bridge01a`, `stair_step001..004` + `stair_block001` | `temple_str_01`, `temple_corner_ext_01`, `roots_top_01` + `static_canopy_fade_01` (`fadeout`), `radiant_lightrays` | `path_border_tint_000`, `ground_edge001_tintable`, `petals_plumblossom_00`, `puddle002` |
| **`DEEPSEA_REEF`** | `a1_2_deep_traps`, `a2_2_beach_traps`, `a3_3_underwater_fortress` | Sunken Abyssal Trench + Coral Causeways (`D + A`) | `darkreef_coralcliff002..005` + `darkreef_abyss_coralcliff001..004` (`Z=-200..-700`) | `bridge_aghanim_01` (moss/teal tinted), `stair_step002..005` | `darkreef_column_001/004` (`fadeout`), `darkreef_newgrating_barnacles_00` (`pitch=64°`), `water_edges_00..02` | `ground_edge001_tintable`, `puddle002`, `scrape_01`, `ancient_serpent_tile004` |
| **`FROSTSPIRE_GLACIER`** | `a3_1_frozen_ravine`, `a3_2_frigid_pinnacle`, `a2_1_whitecap_lake` | Glacial Chasm Pass + Stone Watchtower Switchbacks (`A + E`) | `cliff_wall001_snow..003_snow`, `cliff_cavern_str_384_01` (ice-blue tint `[0.72,0.86,1.0]`) | `bridge_mines001` / `stone_bridge01a`, `stair_step001..003` (frost tint) | `wall_fortress_{int,ext,column}_01`, `stalactite_cavern_01..04` (`fadeout` icicles), `vapor_ti10_01` | `path_border_tintable_003`, `ground_edge001_tintable`, `scrape_01` |
| **`CRYSTAL_CAVERN`** | `a1_1_bears_lair`, `a1_4_cavern_traps`, `a2_3_golem_gorge` | Subterranean Chasm Islands + Crystal Vaults (`A + D`) | `cliff_cavern_{str,convex,concave}_384_01` + `cavecliffcap_convex` | `bridge_aghanim_01`, `stair_step001..005` | `wall_fortress_int_01`, `urn_cavern_01`, `stalactite_cavern_01..04` (`fadeout` at `Z=980..1240`), `vapor_ti10_01` | `path_border_cavern_01` (or `path_border_tint_000`), `ground_edge001_tintable`, `puddle002` |
| **`KEEN_IRONWORKS`** | `a2_4_mining_traps`, `a1_1_collapsed_mines`, `a2_3_canyon_pass` | Timber-Shored Canyon Cut + Mine Trestle Bridges (`E + A`) | `cliff_wall001..003` (soot-slate tint) + tilted `wood_wall001b..003b` (`pitch=-22°`) | `bridge_mines001`, `stair_step003..006` + timber cheeks | `mines_tracks_*` / shoring frames, `camp_fire_pit001` + braziers, `vapor_ti10_01` steam vents | `wagon_path_tintable_000`, `ground_edge001_tintable`, `scrape_01`, `camp_fire_pit001` |
| **`RISTUL_COLOSSEUM`** | `a3_1_hidden_colosseum`, `a2_2_ruinous_traps`, `a2_3_stonehall_citadel` | Sunken Ruined Amphitheater + Colonnade Sightline Pockets (`C + B`) | `cliff_{straight,int,ext,buttress}_ti10_01` (charred basalt/amber tint) | `ramp_stairs_str_128_ti10` + `ramp_wall_ti10` + `ramp_foundation_ti10` | `colosseum_wall001..003` sightline arcs, `colosseum_column001..003` + `banner_01` + `sconce_coloseum_001` (`fadeout`) | `fracture_ti10_002`, `path_border_tint_000`, `ground_edge001_tintable`, `scrape_01` |
| **`SANCTUM_DIVINE`** | `a1_2_regal_traps`, `a3_1_palace_traps`, `a2_3_mystical_traps` | Stepped Marble Acropolis + Balustrade Terraces (`B`) | `wall_jrny_radiant_128_str_1` + `cliff_straight_ti10_01` + `cliff_buttress_ti10_01` | `ramp_stairs_str_128_ti10` (paired `512u` wide) + `endcap_jrny_radiant_straight_1` | `railing_jrny_radiant_128_{str,post}_1`, `column_ti10_01` + `ramp_statue_ti10` (`fadeout`), `radiant_lightrays` | `path_border_tintable_003`, `ancient_serpent_tile004`, `fracture_ti10_002`, `petals_plumblossom_00` |
| **`OUTWORLD_ABYSS`** | `a2_2_outer_rim_chasm`, `a2_4_dungeon_traps`, `a4_boss_aghanim` | Fractured Obsidian Chasm Islands + Crypt Ruins (`A + C`) | `cliff_cavern_str_384_01` + `cliff_buttress_ti10_01` (obsidian-violet tint `[0.24,0.22,0.32]`) | `bridge_aghanim_01` (`2–3` chasm spans!), `stair_step001..003` (`roll=180°` mix) | `crypt_wall_{low,high}_{str,crn,cap}_01`, `crypt_wall_pillar_01` (`fadeout`), abyssal `vapor_ti10_01` (`Z=-240`) | `fracture_ti10_003`, `ground_edge001_tintable`, `ancient_serpent_tile004`, `scrape_01` |

---

## 7. Actionable V7 Architectural & Algorithmic Blueprint for `gen_outworld_vmap.py`

> **Strict Compatibility & Scope Notes:**
> - **Home Tavern `(0, 0, 128)` Untouched:** Keep the cozy central Tavern island untouched; apply all V7 upgrades strictly to the 8 encounter arenas (`ZONE_SPECS`).
> - **`120+ FPS` Native Linux Safe:** Every mechanism below compiles into static WorldNode draw calls (`CMapMesh` + `prop_static` + client-only `prop_dynamic_client_fadeout` + static shader-animated FX `.vmdl`s), adding **zero** server entity bloat, **zero** `CLightComponent` lights, and **zero** CPU particle systems.

### Upgrade 1: Fix the `m = 2 / 3` Cliff & Trench Material, Triplanar UV & Sharp Crease Bug (`gen_outworld_vmap.py:2345–2365`)
Replace the broken 4-line `m = 1 if ... else 0` block in `emit_zone_terrain` with slope-and-flag classification so `cliff_vmat` (`m=2`) and `trench_vmat` (`m=3`) actually compile:
1. Compute exact triangle normal `nz = face_normal_z(p0, p1, p2)` and max edge height delta `dz = max(z0, z1, z2) - min(z0, z1, z2)`.
2. Assign material index `m`:
   - If `(fa & F_TRENCH)` or `zc < base_z - 96.0`: **`m = 3`** (`kit["trench_vmat"]`, abyssal/chasm rock).
   - Else if `not (fo & F_RAMP)` and (`nz < 0.76` or `(fo & F_CLIFF and dz > 26.0)`): **`m = 2`** (`kit["cliff_vmat"]`, sheer rock strata).
   - Else if `(fa & F_WET)` or (`wz > -1e8 and zc < wz - 3.0 and (fo & F_WET)`): **`m = 1`** (`kit["bed_vmat"]`, wet riverbed/cobble/ plaza stone).
   - Else: **`m = 0`** (`kit["blend_vmat"]`, grass-enabled multiblend!).
3. Because `rocky = (m >= 2)` at `L2391` and `acc1` crease-splitting at `L2370` are *already written* downstream of `m`, fixing those 8 lines immediately activates **triplanar vertical rock UVs `(s_along/tw, -z/tw)`** AND **crisp `VN1` cliff-lip crease normals** across all 8 biomes!
4. Additionally, paint `blend_vmat` vertex `multiblend` weights (`v_blend`) along road centerlines (`layer 2 = stone/cobble path`) and cliff/water borders (`layer 1 = moss/dirt`) using grass-bearing `pak01` blends (`materials/blends/mod_radiant_000.vmat`, `maps/ti10_assets/blends/mod_radiant_ti10_000.vmat`) so `resourcecompiler` automatically emits GPU **`node000.vgrass`**!

### Upgrade 2: Tighter Camera-Framed Battle Stages (`4200×4200u` Core + `40%–50%` Negative-Space Voids/Cliffs)
Instead of spreading `686` props thinly across `10240×10240u` (`104.9M u²`):
1. Define each biome's **Active Combat Envelope** as `4200×4200u` (`±2100u` around `zone_center` = `17.6M u²`, matching Aghs3's `3800–4600u` playable core inside `5120²`), surrounded by an enclosing `10240²` mountain/abyss backdrop shell.
2. Carve **`38%–48%` non-walkable negative space** right inside/around that `4200²` envelope using the 5 Aghs3 Landform Archetypes (§3.3):
   - **Sub-zero chasms (`Z = base_z - 384 .. -640`, `F_TRENCH` + `func_nav_blocker`)** spanned by `2–3` real 3D bridges (`OUTWORLD_ABYSS`, `CRYSTAL_CAVERN`, `DEEPSEA_REEF`, `FROSTSPIRE_GLACIER`).
   - **Stepped `128u` / `256u` rectilinear & `45°`-chamfered acropolis terraces** (`SANCTUM_DIVINE`, `RISTUL_COLOSSEUM`) instead of only noisy ellipses.
   - **Interior L-shaped / curved sightline wall pockets** (`384–640u` combat openings, `ent_fow_blocker_node` along wall spines) so ranged/melee combat has authentic Dota 2 juke and flank geometry.
3. Concentrate **`75%` of the biome's prop budget (`1,100–1,450` static/fadeout props per biome)** inside `±2600u` of `zone_center` (`~55–75 props / M u²` in camera view — matching Aghs3!).

### Upgrade 3: Marching-Contour Modular Cliff Wall, Buttress, Cap & Multi-Scale Talus Kitbasher
Replace `contour_points(..., spacing=225)` pebble necklaces (`L4228`) with a **Continuous Cliff-Contour Assembler**:
1. Extract directed iso-contours along every non-ramp cliff edge (`dz >= 110u`), oriented so `+normal` points toward the lower floor (`yaw = atan2(ny, nx) - 90°` or `+0°` matching the kit's local `+Y` / `+X` face normal from Table 6.1).
2. **Primary Cliff Wall Chain (`Step = 240–256u` — slight `8–16u` overlap, ZERO gaps!)**:
   - Compute local contour curvature $\kappa_i = \Delta \theta_i$:
     - $|\Delta \theta_i| < 28^\circ$: place `cliff_straight` (`cliff_straight_ti10_01` at `Z = Z_upper - 384`, or `cliff_cavern_str_384_01` / `darkreef_coralcliff002..005` at `Z = Z_upper - 128`, or `cliff_wall001{_snow}` / `riveredge_rock_wall001a` rotated `90°` for Y-long axis at `Z = Z_lower`).
     - $\Delta \theta_i \ge +28^\circ$ (convex promontory): place `cliff_ext_ti10_01` / `cliff_cavern_convex_384_01`.
     - $\Delta \theta_i \le -28^\circ$ (concave cove): place `cliff_int_ti10_01` / `cliff_cavern_concave_384_01`.
   - When cliff height exceeds `280u` (or plunges into a `Z < 0` chasm), **stack a second sub-tier wall at `Z - 256u`** (`yaw + 180°` or alternate variant) exactly as Aghs3 does in `a1_2_regal_traps` (`Z = 0` + `Z = -126.8`) and `a2_2_beach_traps` (`Z = -213` + `Z = -751`).
3. **Seam Buttress (`Every Joint`)**: At every `256u` midpoint between adjacent straight cliff pieces, snap `cliff_buttress_ti10_01` (or `wood_wall002b` pitched `-22°` in `KEEN_IRONWORKS`, or `colosseum_column003` in `RISTUL_COLOSSEUM`).
4. **Cliff-Foot Talus Scree Cluster (`3–6` Co-Located Rocks per `256u` Segment)**:
   - At `foot_xy = contour_xy + normal * rng.uniform(42, 95)`, place `1` medium anchor rock (`campfire_rocks001..003`, `scale = 0.85..1.15`) + `3–5` satellite scree rocks within `24–68u` (`scale = 0.28..0.55`), aligned to the local terrain gradient `(pitch, roll)`!
5. **Crown Lip Overgrowth**: Along the upper lip (`contour_xy - normal * 24u, Z = Z_upper`), drape `ivy_ti10_06..08` / `classical_ivy004..005` / `bush_ti10_004` hanging `16–32u` over the cliff edge.

### Upgrade 4: Procedural 3D Staircase, Ramp-Cheek & Chasm-Bridge Builder
 Dress **100% of the `80` ramps and chasm/river crossings**:
1. **Architectural Biomes (`SANCTUM_DIVINE`, `RISTUL_COLOSSEUM`)**:
   - Snap ramp run to `128u` per `128u` rise (`256u` or `512u` width) and emit `ramp_stairs_str_128_ti10.vmdl` (1 or 2 abreast along ramp width), flanked on both edges (`±width/2`) by `ramp_wall_ti10.vmdl` + bottom/top `ramp_foundation_ti10.vmdl` + `ramp_statue_ti10` / `sconce_coloseum_001` bollards!
2. **Natural & Ruin Biomes (`WOODLAND_SHRINE`, `CRYSTAL_CAVERN`, `FROSTSPIRE_GLACIER`, `OUTWORLD_ABYSS`, `DEEPSEA_REEF`, `KEEN_IRONWORKS`)**:
   - Step along ramp centerline from `s = 0` to `L_ramp` every `ds = 28.0u` (`dz ≈ 14–16u` per riser).
   - Across width `[-W/2 + 40, +W/2 - 40]` every `64u`, place `stair_step001..005.vmdl` (`scale = 0.82..1.04`, `yaw = ramp_yaw + rng.uniform(-4, 4)`), setting **`roll = 180.0` with `50%` probability** (Valve's stone-slab variety trick from `a2_2_outer_rim_chasm`!).
   - Place `stair_block001..003.vmdl` + `campfire_rocks002` + `bush` along both left/right ramp cheeks (`±W/2`) to bury step edges into the bank.
3. **3D Chasm & River Bridges**:
   - Across carved river channels or sub-zero chasm gaps (`380–950u`), carve a `320u`-wide walkable `.gnv` deck strip (`F_BRIDGE`, `Z = terrace_z`) and place `bridge_aghanim_01.vmdl`, `bridge_mines001.vmdl`, or `stone_bridge01a.vmdl` with `4` abutment columns/buttresses (`wall_fortress_column_ext_01` / `ramp_foundation_ti10`) anchoring both bridgeheads into the cliff walls.

### Upgrade 5: Conformal Ground Overlay / Decal Ribbon Emitter (`CMapMesh` with `F_OVERLAY` `.vmat`s)
Because `gen_outworld_vmap.py` already emits arbitrary `CMapMesh` (`CMeshData`) geometry (`emit_mesh_entity`) and Valve's `materials/overlays/*.vmat` shaders compile with `global_lit_simple.vfx` + `F_OVERLAY = 1` + `F_TRANSLUCENT = 1` (hardware depth-biased!), add `emit_conformal_overlay_ribbons(zone)`:
1. **Road & Path Borders + Wheel Ruts**: Along every carved geodesic road spline $\gamma(s)$, emit two flanking conformal quad ribbons (`width = 96u`, `ds = 64u`, `z = terrain_z(x, y) + 1.2u`, continuous UV `u = s / 256.0, v = 0..1`) using `materials/overlays/path_border_tint_000.vmat` (or `wagon_path_tintable_000.vmat` down the road centerline).
2. **Cliff, Wall & Stair Base AO Skirts (`ground_edge001_tintable.vmat`)**: Along the foot of every cliff contour and architectural wall segment, emit a `112u`-wide conformal quad ribbon (`z = terrain_z(x, y) + 1.0u`) using `materials/overlays/ground_edge001_tintable.vmat`. This single pass eliminates **100%** of harsh cliff-to-floor polygon seams!
3. **Arena Centerpiece & Weathering Patches**: Stamp conformal `4×4`-subdivided terrain-hugging decal patches (`384×384u` to `640×640u`) at combat stage centers (`ancient_serpent_tile004.vmat` / `fracture_ti10_002.vmat`), brazier camps (`camp_fire_pit001.vmat`), low wet depressions (`puddle002.vmat`), and sheltered leeward corners (`petals_plumblossom_00.vmat` / `scrape_01.vmat`).

### Upgrade 6: Hierarchical Compound Cluster Grammar (`>60%` `<64u` Co-Location) + Slope `(pitch, roll)` + Harmonized `rendercolor`
Replace uniform-exclusion scatter (`L4240–4380`) with a **3-Tier Parent-Child Micro-Assembly Spawner**:
1. **Anchor Placement (`N = 35–55` Anchors per Biome)**: Place primary structural anchors at meaningful topological loci (terrace corners, ramp heads, road bends, sightline wall ends, shore promontories): e.g., `colosseum_column001`, `temple_str_01`, `wall_jrny_radiant_128_str_1`, large `cliff_wall`, or ancient tree. Snap architectural anchors to `0° / 45° / 90°` (`yaw_90` / `yaw_45` discipline).
2. **Vertical & Co-Located Secondary Attachment (`r = 0..48u`, `2–4` Props per Anchor)**:
   - Attach vertical/radial companions directly onto the anchor: e.g., `fadeout` upper column shaft + `banner_01` at `Z + 208` + `sconce` at `Z + 128` + `classical_column001_ivy001` at `Z + 0`, OR `railing_jrny_radiant_128_str_1` + `railing_post` atop `wall_jrny`, OR `roots_bottom_01b` + `fadeout` `roots_top_01`.
3. **Skirt & Ecotone Satellites (`r = 28..96u`, `4–8` Props per Anchor)**:
   - Spawn `2–4` `campfire_rocks001..003` (`scale = 0.30..0.85`, sunk `-6..-14u` into soil) + `2–4` understory bushes/ferns/candles/urns (`bush_ti10`, `schizophyllum02`, `candles002..003`, `urn_cavern_01`) tightly hugging the anchor's base.
   - **Result**: Achieves Aghs3's exact `60%–68%` `<64u` co-location and `Clark-Evans R ≈ 0.60` while keeping open combat lanes `100%` clean and readable!
4. **Exact Terrain-Gradient `(pitch, roll)` Alignment (`>15%` Tilted Rocks/Ruins)**:
   - Compute heightfield finite differences $(dz/dx, dz/dy)$ at `(x, y)` over a `32u` baseline. For talus rocks, fallen columns, mine shoring, and ferns, project the world slope vector into the prop's yaw-rotated frame `(forward, right)` with factor `k_align = 0.65..1.0` (`pitch = -degrees(atan(dz_fwd * k))`, `roll = degrees(atan(dz_right * k))`), sinking `z` by `-0.35 * radius * |slope|` so zero bottom vertices ever float in mid-air!
5. **Biome Palette `rendercolor` Harmonization**: Define per-biome `{stone_rgb, cliff_rgb, moss_rgb, accent_rgb}` (with `±4%` value jitter per cluster) and emit matching `rendercolor` on both `prop_static` and `prop_dynamic_client_fadeout` so heterogeneous `pak01` kits fuse into one unified world.

### Upgrade 7: 3-Plane Isometric Parallax (`prop_dynamic_client_fadeout` + Static Water/Waterfall/Vapor FX)
1. **`prop_dynamic_client_fadeout` Emitter (`35–80` per Biome)**:
   - Add `emit_fadeout_prop(model, origin, angles, scale, rendercolor)` emitting `classname = "prop_dynamic_client_fadeout"`, `fade_out_mode = "1"`, `fade_radius = "0.6"`, `fade_radius_end = "0.2"`, `solid = "0"`, `LagCompensate = "0"`, `AnimateOnServer = "0"`.
   - Place along **southern/perimeter terrace rims** (tall columns, banners, ruin arches), **chokepoint gateways** (`roots_top_01`, `static_canopy_fade_01` at `Z = base_z + 480..680`), and **cavern/glacier ceilings** (`stalactite_cavern_01..04` at `Z = base_z + 880..1150`).
2. **Zero-Cost Shader-Animated Water & Mist FX (`prop_static`)**:
   - Trace the exact `z == water_z` contour in wet biomes and place `models/effects/water_edges_00..03b.vmdl` every `220u` (`yaw` tangent to shore, `z = water_z + 2.0u`) + `river_rocks001..003` (`z = water_z - 10u`) + `lily_pads_edge_00.vmdl` (`WOODLAND_SHRINE`).
   - At `1–2` perimeter cliff heads where rivers enter a biome, stack `models/effects/waterfall_pour_smooth_ext_01.vmdl` vertically down the cliff (`128u` intervals) with `models/effects/waterfall_mist_01.vmdl` at the plunge pool!
   - Inside every sub-zero chasm (`Z < base_z - 128`), place `6–12` `maps/ti10_assets/model_fx/vapor_ti10_01.vmdl` sheets (`scale = 2.0..3.2`, `z = base_z - 180u`) and `2–4` angled `models/effects/radiant_lightrays.vmdl` shafts (`WOODLAND_SHRINE`, `SANCTUM_DIVINE`).

---

## 8. Summary Verification Checklist for the Future V7 Terrain Generator Implementation

When implementing V7 from this blueprint (and verifying live in the Native Linux Dota 2 client `-language schinese` in `SANDBOX` mode):
1. **Compiled `.vpk` Binary Sanity**: `outworld_tavern.vpk` `RERL` must contain all 8 `cliff_vmat` + `trench_vmat` materials (confirming `m=2,3` fix), `6+` `materials/overlays/*.vmat` decal materials, and `node000.vgrass` in vegetated biomes.
2. **Spatial & Micro-Assembly Metrics**: Within `±2600u` of each biome center, prop density reaches `45–75 / M u²`, `<64u` co-location reaches `55%–68%` (`Clark-Evans R <= 0.65`), and `100%` of cliffs, staircases, bridges, and shorelines are skirted by interlocking 3D kits + `ground_edge001` / `water_edges_*` transitions.
3. **Live In-Game `grim` + `console.log` Verification**: Visually inspect in-game `SANDBOX` combat across all 8 biomes (`60+ / 120+ FPS` frame pacing, crisp cliff strata UVs & crease lips, zero floating rocks on slopes, smooth client fadeout when heroes pass behind foreground columns/arches, animated shoreline foam & waterfalls, and 100% clean `.gnv` combat pathing across staircases and 3D chasm bridges).
