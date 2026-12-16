# Outworld Tavern terrain study

The [host](../scripts/home_sanctuary_vmap.py) stays at (0, 0, 128). [Arena setup](../src/vscripts/core/arena_props.ts) mounts one session-selected western skin at (−10,880, 0) and the eastern arena at (10,880, 0) once at startup. Keep these mounts for the session. See the [map build commands](../../../README.md#map-builds) and [engine constraints](../../../AGENTS.md#2-world-and-combat).

[The terrain plan](ARCADE_TERRAIN.svg) uses local Source units, north at positive Y. The east drawing combines three encounters that take place at different times. Both western treatments occupy the same stage. The home drawing shows the three baked plinths. Five-card drafts add two temporary outer portals.

![Tide Garden, Broken Aqueduct and Lantern Quay plans with a detail of Eclipse Court. Jade marks anchors and gold marks scenery.](ARCADE_TERRAIN.svg)

## Local map inputs

The [west and host builder](../scripts/build_dota742_maps.py) uses `research/unpacked/official_dota2_742_maps/`. The [east builder](../scripts/build_overthrow_maps.py) uses `research/unpacked/2760533777_overthrow_3/`. Both work with local decoded and decompiled map sources and the `research/scripts/s2v` wrapper. These directories are outside Git. The routine incremental build skips map regeneration.

## Implementation

### 1. Tide garden · 潮汐庭院 — east

**View.** Start on the commander at (0, 576). The eye follows the grain of worn limestone south across the throne to the opponent, then out to eight broken banks of slate. Each bank looks like the edge of a dry reflecting pool. A pair of clipped brass seams marks north, a single broad stone marks south and stepped cuts distinguish the side banks.

**Floor plan.** The original spring path uses stone, turf and sand. The builder blends towards cool, worn stone within 890 units, fading back to the original material by 1,240. This covers the usual frontal wave at X ±980 and Y −520…120, plus the mirror opponent’s 768-unit offset. Decorative blood overlays near the throne are omitted. The 1,250–1,650 band remains free of added marks for approaching gauntlet enemies. Paired banks center on radius 1,942, above the flat 128-unit terrace beyond the irregular inner embankments. Each bank leaves a 278-unit opening across its approach.

**Light and motion.** Use cool gray-green stone and warm dry edges under the existing Dota lighting. Place the strongest material contrast on the outer banks. Keep the central floor dry, with no animated caustics, animated compass or continuous experience ring. Wave direction comes from enemies. A stationary compass remains meaningful through a 360° rush and a duel.

**Integration.** In `scripts/build_overthrow_maps.py`, `_tide_garden_path` edits vertex paint on the rendered `mod_dire_spring_path_000` surfaces. `_tide_garden_banks` derives bearings from all eight `neutralCampHubs` in `src/vscripts/data/battleground_layout.ts`, including the offset southwest and northeast hubs. The builder selects `ot3_gardens_duo` for `ot_biome_11`. The stage retains its ±4,608 order clamp and original walk surface.

### 2. Lantern quay · 灯火码头 — home

**View.** From commander standby (−550, −470), read three ivory pillar caps first, the portal thresholds beyond them second and the service counters at either side third. A dark slate band connects the three pillar bases at (0, −60) and (±285, −430). Leave the caps at Z 272 free of pattern.

**Floor plan.** The south edge stays clear below the three active relic pillars. Warm boards run from the southwest deck toward the gold Forge effigy at (−780, −210). A fan of seven pale tiles backs the Bazaar altar, leaving its 204-unit blocker and click area intact. Three end-grain marks distinguish the practice area. The gates at X −976, −488, 0, 488 and 976 use the same threshold inlays at Y 500. Only the middle three have permanent plinths.

**Light and motion.** Warm light belongs on the lower lantern faces and wood deck. Keep the upper halves of the pillars cool. Restrict any changing portal emphasis to actual choice state. Keep lantern light below the portal plinths in visual prominence.

**Integration.** `build_lantern_quay` in `scripts/home_sanctuary_vmap.py` anchors the backing to `BAZAAR_TORMENTOR_XY` at (−1,308, 110). The 204-unit map blocker, [216-unit HUD hit radius](../src/panorama/tavern/dom_and_state.ts) and [224-unit movement exclusion](../src/vscripts/core/inventory_lock.ts) serve different purposes. Keep their centers aligned. The three pillar caps use the plain podium marble. Lantern faces have a vertical brightness gradient.

### 3. Broken aqueduct · 断渠古道 — west

**View.** A ruined watercourse crosses the road twice. From the southwest approach the player sees a pair of dry stone ends, then an open river crossing, then two chipped shoulders climbing toward the northeast summit. The missing center span keeps the vanguard visible.

**Floor plan.** Four 41-unit plinths sit under the existing ornaments at (−1,360, −610), (−860, −1,100), (710, 1,480) and (1,210, 980). Two mineral bands mark the former waterline. Paired fragments recede from the road and stop on changes in grade. This leaves the river, outpost approaches and both dry Twin Gate splices open.

**Light and motion.** Catch warm highlights on the uphill cut edges. Use the local palette for the body of the stone, with dark shell and chalk in Reef, sand and iron in Desert, and lichen and split basalt in Journey. Keep lit braziers recessed from the road. No stream effect crosses a player's path.

**Integration.** `_broken_aqueduct` uses `SCENIC_LANDMARK_SITES` and `_AQUEDUCT_STONES` in `scripts/build_dota742_maps.py`. Each ornament and any associated flame and light rise together. The original ground heights still drive the blockers. The walkable crop measures 10,624 × 7,040. A 128-unit skirt extends the view.

### 4. Eclipse court · 月蚀庭院 — western gates

**View.** Two shallow crescent reliefs face the camera beneath the northeast statues at (2,310, 2,520) and (2,710, 2,120). They frame the summit from the side. The floor beneath the boss stays plain. Smaller crescents at the southwest entry establish the connection early.

**Light and motion.** The reliefs pair chalk with charcoal recesses, narrow brass edges and a restrained violet tint on the existing northeast banners. No ground circle or permanent beam claims a fixed target position.

**Integration.** `_eclipse_gate` in `scripts/build_dota742_maps.py` raises the two summit statues on 72-unit bases and the southwest pair on 50-unit bases. Each crescent has a sixteen-part edge. The static meshes have no effect on encounter timing.

When [the second Sovereign stage spawns](../src/vscripts/game/combat_round_flow.ts), each summit relief emits a short burst of dust. Its origin is the face of the relief, independent of the locations of the moving bosses. The camera continues to follow combat.

[Terrain inlays](../scripts/terrain_inlay.py) combine the decorative geometry into a world mesh with `physicsType` set to `none`. The `ot_inlay_stone.vmat` material reuses podium textures without a walkable navigation attribute. The inlays add no units, light components or vision blockers.

## Design references

The following comparisons concern the sampled source maps. Local paths start at `research/unpacked/<project>/decoded/maps/`. Within each scene, **entities** means `default_ents.ents.txt`, **grid** means `gridnav_summary.json` and `gridnav_ascii.txt`, **heights** means `vhcg_summary.json`, **materials** means `prop_and_terrain_manifest.json` and **placements** means `worldnode_placements.json`. Grid counts include the original map margins. They describe the sampled files and cannot predict encounter density or performance.

| Project and scene | Evidence in the source | Lesson for the Tavern |
|---|---|---|
| `1613886175_dota_auto_chess/casual_1x8` | Entities place `center0…7` around `center8` at (0, −128) on a 2,048-unit pitch. The separate `chessboard/chessboard01` entities package local props, trees and effects. | Repeat the same recognizable profile on the three relic pillars. Their labels identify the slots. |
| `2483181385_aghanims_labyrinth3/map_encounters/` | In `hub/hub_relay_station`, entries occupy the south at Y −1,510 and −1,706, the portal sits northwest at (−818, 844), and vendors occupy the opposite side. In `boss/a2_boss_omexe_arena`, three attack markers span the northern half above the southern entry. See both entity files. | Separate the arrival view, destinations and combat staging by silhouette and bearing. |
| `3147450491_dota_gladiator/casual_map` | Entities offset `customer_home_0` by 351 units north of `player_home_0`. The hero display camera and cosmetic previews have their own positions. | Give each service a visible approach and a backdrop that leaves the clickable model exposed. |
| `3670933539_omg_myriad_forge/pve` | `maps__pve__entities__default_ents.ents.txt` separates mid spawners at (−4,608, −5,696) and (5,568, 4,352) from staging targets and named path corners. | Mark a route by its shoulders. A landmark can explain direction without claiming to show where a unit will spawn. |
| `2141071809_custom_hero_clash/ffa` | The grid has 7,146 unblocked cells across 357 × 259 cells. It shows repeated open islands separated by blocked areas. Materials pair Journey paving and riverbed paths. | Use broad shifts in surface texture to separate service areas while keeping the connecting floor traversable. |
| `2760533777_overthrow_3/ot3_gardens_duo` and `ot3_desert_octet` | Gardens has 18,335 unblocked cells, spring paths, a central experience particle and a fountain model near (1,440, −4,357). Desert has 10,802 unblocked cells and tinted fountains around (±4,156, −2,400). See grids, entities, materials and placements. | Give each perimeter sector an orientation cue. An experience ring would imply an objective the Tavern does not have. |
| `2781880190_wikibox/dota` | Its 320 × 328 grid and 58,917 unblocked cells match the retail base map totals. Entities group `ent_dota_lightinfo` by region and weather, including `default_RF`, `snow_RF` and `rain_RF`. Matching totals alone cannot establish identical navigation. | Keep recognizable geometry through changes in lighting. |
| `2821688198_dota2_aram/10v10` | The grid has 20,512 unblocked cells across 512 × 512. Heights span a median of 503 to a 95th percentile of 1,274. Materials combine Journey paths and step overlays with TI10 fractures. | Use a few short surface marks at changes in grade. Keep the tread and the lip of each ramp readable. |
| `3268777262_lanpang_hero_battles/untitled_1` | The grid has 163,860 unblocked cells across 512 × 512. Median sampled height is 16. Entities name a `hero_chaos` trigger and materials include TI10 terrain blends. | Broad flat space can host several encounter rules. Give the player orientation marks around its edge. |

### Retail 7.42 and material construction

[The west builder](../scripts/build_dota742_maps.py) defines the eleven source skins in `BIOME_MAP_SPECS`. The `official_dota2_742_maps/decoded/maps/` manifests show separate path and riverbed treatments in Journey, dedicated stone blends in Reef and Cavern, angled variants in Jungle and distinct ground and path treatments in Desert. A shared material reference says little about its visible coverage in the crop.

The material definitions below are independent examples from the archives. An archive can include unused materials.

- Under `official_dota2_742_maps/s2v_decompiled/pak01_map_art/materials/blends/`, `river002.vmat` combines path, rock, mud and embers with reveal masks. `mod_dire_000.vmat` assigns different tints to separate layers. Carry wear through the stone and earth layers, leaving the central route matte.
- Under each Workshop project's `s2v_decompiled/root_assets/`, Labyrinth's `materials/blends/kalabor_desert_001_no_nav.vmat` gives four layers a related warm tint. Gladiator's `models/eom/props/base_dragon_map/{wood,stone}_floor_1_color.vmat` pairs two distinct textures under the same simple lighting shader. Both techniques suit a coherent change from boardwalk to stone.
- Lanpang's `materials/solar_system/arena_floor.vmat` combines a nearly black tint with self-illumination settings. For our floor, retain enough diffuse detail to separate a dark hero, their shadow and a hazard boundary.
