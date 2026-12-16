# What the official Dota terrains teach us about the four climbs

A player should recognise a mountain in the space **between two decisions**. On the [four route plans](four-routes.md) the same 7,616 units of ascent tell different stories. On the first flight look for the bend of a river, a lava fissure, open sky or the edge of a trench. On the last flight look back for the same feature. Trees, snow and lamps can reinforce the journey. If removing those accents makes the two views interchangeable, the relief needs more work.

| Mountain | Shape that should read at normal camera distance | Detail that should survive a close look |
| --- | --- | --- |
| [Natural](../scripts/relief.py) | Side valleys pull apart and rejoin the path. A bend in the water should reveal a crossing several stops ahead. | Pine roots follow the dry ledges. Snow reaches different parts of a buttress at different heights. |
| [Infernal](infernal.md) | The two arms close around one gate three times. Molten rock is visible between the arms. | Graves become sentinels, then pillars. The last arch picks up the colour of the flow beneath the first crossing. |
| [Astral](astral.md) | Two separate arcs hang over open sky. The one chance to change sides sits in the middle at 12C. | The undersides of islands taper into the distance. The bright instruments have rims, depth and a clear orientation. |
| [Underwater](abyss.md) | Narrow straits open into fans of connected ruins. The ground falls away at the ends of broken spans. | Ship timbers lean, the pier tops stay level, coral attaches to the rock and animals inhabit different depths. |

## Evidence and scope

The [archive manifest](../../../research/unpacked/official_dota2_742_maps/vpk_file_manifest.json) records client **7004**, source revision 11300839, 2 December 2026. Its [decoded map index](../../../research/unpacked/official_dota2_742_maps/decoded/maps/all_nested_maps_summary.json) contains 15 packages. Fourteen are playable map references, including the base map. The fifteenth, `modular_library_radiant_00`, is a workshop library and is excluded below. The same archive indexes 101 prefabs, 30 tilesets and [1,375 model bounds](../../../research/unpacked/official_dota2_742_maps/decoded/pak01_vmdl_bounds.json). The [earlier master study](../../../research/reports/24_official_dota2_742_and_terrains_master_study.md) and [living scenery catalogue](../../../research/reports/20_vivid_trees_flowers_grass_wildlife_catalog.md) give additional context.

The [installed cosmetic catalogue](terrain-catalog.md) cross-references the item schema, all 13 terrain definitions, Crownfall, all 16 preview scenes and the shared asset VPK with Source 2 Viewer CLI. The installed `game/dota/steam.inf` records client **7034**, revision 11341737, 14 December 2026. The two tables below have different scopes. An instance in a compiled aggregate, an entity in a lump and a live rendered object are different units. Package bytes exclude resources resolved from the shared game VPKs. Use [in-game measurements](performance.md) for RAM, VRAM and frame time.

### What gets baked into the world

The linked world nodes give fragment counts per aggregate. Package size and grass data come from the 7004 map index. Tilt is the percentage of transformed aggregate instances tilted more than 2° in the decoder. A zero grass file can coexist with thousands of bushes and trees.

| Archive VPK | MiB | Prop instances | Tilt | Grass materials / KiB | Examples from the base layer |
| --- | ---: | ---: | ---: | ---: | --- |
| [dota][base] | 27.58 | 11,577 | 8.53% | 4 / 2,562 | 2,281 campfire rocks, 1,317 oak leaf groups, 1,148 flowers |
| [crownfall][crown] | 23.23 | 9,107 | 8.25% | 4 / 2,634 | 2,076 campfire rocks, 1,025 flowers, 1,002 oak leaf groups |
| [carnival][carnival] | 44.61 | 12,588 | 22.30% | 11 / 5,936 | 1,572 string lights, 855 river rocks |
| [ti10][ti10] | 24.56 | 12,395 | 8.77% | 3 / 1,525 | 3,791 bushes, 2,923 temple stairs, 2,891 cliff pieces |
| [journey][journey] | 23.52 | 15,777 | 5.01% | 12 / 4,679 | 3,170 short wall sections, 2,099 ivy groups |
| [reef][reef] | 23.69 | 11,337 | 40.15% | 8 / 3,672 | 3,320 gratings, 2,484 coral pieces, 1,320 abyssal cliff pieces |
| [cavern][cavern] | 22.28 | 14,205 | 7.56% | 4 / 1,683 | 3,646 Dire nonwalkable path pieces, 1,159 groups of fungus |
| [coloseum][col] | 19.37 | 17,900 | 7.16% | 0 / 0 | 4,946 temple stairs, 4,508 groups of column ivy |
| [jungle][jungle] | 24.52 | 16,315 | 7.07% | 8 / 7,565 | 3,836 plant groups, 2,574 rubble pieces, 1,743 temple corners |
| [desert][desert] | 21.77 | 10,243 | 9.50% | 0 / 0 | 2,110 tintable bushes, 1,003 leafy succulents |
| [winter][winter] | 22.47 | 12,559 | 7.39% | 0 / 0 | 3,878 snow bushes, 1,328 snow debris pieces |
| [autumn][autumn] | 23.32 | 10,929 | 9.17% | 7 / 4,273 | 1,381 autumn bush groups, 1,255 oak leaf groups |
| [spring][spring] | 24.40 | 11,209 | 8.99% | 8 / 4,345 | 2,392 spring bushes, 985 temple stairs |
| [summer][summer] | 23.80 | 11,291 | 8.71% | 8 / 4,658 | 1,282 oak leaf groups, 1,132 Dire summer bushes |

Two useful extremes are Colosseum and Reef. The smallest package in this table has the most prop instances. Its stairs and ivy alone account for 9,454 fragments. The repeated architectural rhythm is a good candidate for building in batches. Reef has roughly eight times Journey's proportion of tilted props. A coral reef can follow the terrain normal, while dressed stone needs a foundation. The tilt statistic covers the entire sample and does not identify which particular props tilted.

### What stays in the entity list

These counts come from `default_ents.vents_c` alone in each installed VPK. They exclude the separate base and destruction layers. For example, [archived TI10](../../../research/unpacked/official_dota2_742_maps/decoded/maps/dota_ti10/) has 2,214 trees in its default lump plus 77 in the Dire base and 103 in the Radiant base for a total of 2,394. Its installed default lump has 2,221 trees.

| Client 7034 | All entries | Trees | Client props | Fadeouts | Wildlife | Info FX | World FX | Local lights | Light volumes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| dota | 4,857 | 2,221 | 355 | 1 | 227 | 226 | 721 | 327 | 40 |
| crownfall | 4,617 | 2,352 | 168 | 1 | 166 | 228 | 632 | 294 | 40 |
| carnival | 4,709 | 2,221 | 301 | 136 | 196 | 283 | 563 | 230 | 40 |
| ti10 | 6,474 | 2,221 | 206 | 1,699 | 180 | 227 | 778 | 384 | 40 |
| journey | 5,091 | 2,221 | 193 | 67 | 622 | 226 | 846 | 140 | 38 |
| reef | 4,591 | 2,221 | 62 | 391 | 292 | 229 | 504 | 149 | 4 |
| cavern | 7,839 | 2,221 | 72 | 2,003 | 196 | 229 | 2,285 | 90 | 4 |
| coloseum | 5,360 | 2,221 | 110 | 957 | 293 | 226 | 658 | 116 | 40 |
| jungle | 6,239 | 2,221 | 204 | 430 | 765 | 225 | 1,560 | 53 | 42 |
| desert | 4,653 | 2,221 | 220 | 1 | 255 | 226 | 658 | 146 | 38 |
| winter | 4,227 | 2,221 | 152 | 1 | 149 | 226 | 371 | 336 | 32 |
| autumn | 4,684 | 2,221 | 305 | 1 | 287 | 225 | 601 | 265 | 40 |
| spring | 4,878 | 2,221 | 291 | 1 | 368 | 226 | 833 | 159 | 40 |
| summer | 4,714 | 2,221 | 318 | 1 | 277 | 226 | 618 | 274 | 40 |

The columns after the total are `ent_dota_tree`, `prop_dynamic_clientside`, `prop_dynamic_client_fadeout`, `ambient_creatures`, `info_particle_system`, `dota_world_particle_system`, `env_deferred_light_client_only` and `ent_dota_lightinfo`. Other entity classes contribute to the total. Weather, day and night options can coexist in a lump. One particle entry may spawn many child systems.

To inspect a particular map, set `DOTA_GAME` to the installed `game/dota` directory. The extraction uses the wildcard because Crownfall has its own internal map path. The result is a local research file.

```sh
source2viewer-cli -i "$DOTA_GAME/maps/dota_reef.vpk" -o .cache/lotus_ascent/reef-study -f '*/default_ents.vents_c' -d -q
awk -F '"' '/^classname /{a[$2]++} END{for(k in a) print a[k],k}' .cache/lotus_ascent/reef-study/maps/dota/entities/default_ents.vents | sort -rn
```

## Terrain paint, seams and light

Four channels in a material give the artist four specific surfaces. The same vertex values can give entirely different results when the material changes. The samples below follow the compiled `g_tColor0` through `g_tColor3` indices in the [installed shader table](../../../.cache/lotus_ascent/terrain-catalog/materials.tsv). Several materials serialize these slots in the order 0, 2, 1, 3. Reading them in file order would swap the riverbed and rock on Cavern. The [stock blends](../../../research/unpacked/official_dota2_742_maps/s2v_decompiled/pak01_map_art/materials/blends/) and [map-specific blends](../../../research/unpacked/official_dota2_742_maps/s2v_decompiled/pak01_map_art/maps/) give the corresponding source names. Journey uses the map-specific version, Carnival the top-level stock version. Texture directories, `_color` and extensions are omitted. Reveal masks, tint, normals and specular maps still affect the final pixels.

| Material | 0 | 1 | 2 | 3 |
| --- | --- | --- | --- | --- |
| mod_radiant_000 | sand_path009 | grass_long_01 | grass_long_00 | cliff_wall002 |
| mod_radiant_path_000 | sand_path009 | grass_long_01 | grass_long_00 | stone_path001_angled |
| mod_radiant_riverbed_path_000 | sand_path001 | river_rock001 | river_rock001 | cliff_wall002 |
| mod_dire_000 | cliff_wall002 | dirt_cracked_patchy_00 | sand_cracked001 | cliff_wall002 |
| mod_dire_path_000 | stone_path007_tintable | dirt_cracked_patchy_00 | sand_cracked001 | sand_path009 |
| mod_dire_temple_000 | tile_ground001b | tile_ground001 | tile_ground001 | sand002 |
| mod_dire_carnival_000 | stone_path007_carnival_tintable | sand_cracked_carnival | sand_cracked_autumn_001 | cliff_wall002 |
| mod_dire_desert_000 | stone001 | stone_path003 | sand002 | cliff_wall002 |
| dire_desert_000 | stone001 | stone_path003 | dirt_cracked_patchy_00 | cliff_wall002 |
| mod_dire_winter_000 | cliff_wall002 | snow_directional_00 | sand_cracked001 | cliff_wall002 |
| dire_jungle_cliff_01 | cliff_wall002 | plants_02 | roots_01 | cliff_wall002 |
| mod_radiant_coloseum_000 | rocky_01 | grass_long_01 | grass_long_00 | tile_ground004 |
| mod_radiant_journey_path_000 | moss005 | grass_bumpy_01 | grass_bumpy_00 | stone004 |
| mod_radiant_reef_path_000 | ground_reef_02 | ground_reef_01 | rocky_01 | ground_reef_03 |
| mod_radiant_cavern_riverbed_000 | ground_reef_02 | cavern_riverbed_00 | cavern_riverbed_00 | cavern_floor_01 |
| mod_radiant_cavern_path_000 | cavern_floor_06 | cavern_floor_08b | cavern_riverbed_00 | cavern_floor_06 |
| mod_radiant_ti10_000 | moss005 | grass_ti10_02 | grass_ti10_01 | radiant_stone_ti10_01 |
| radiant_jungle_01 | radiant_jungle_dirt_01 | plants_01 | roots_01 | radiant_jungle_path_01 |
| mod_radiant_spring_000 | sand_path009 | ground_spring_00 | grass_long_00 | cliff_wall002 |
| mod_radiant_summer_000 | sand_path009 | grass_long_01 | grass_long_00 | cliff_wall002 |
| mod_radiant_autumn_000 | sand_path001 | grass_long_autumn_01 | grass_long_autumn_00 | cliff_wall002 |
| mod_radiant_winter_000 | sand_path009 | grass_00e_snow | snow_directional_00 | cliff_wall002 |

For the [shared terrain builder](../scripts/landscape.py), classify faces before painting the final edges. A Radiant landing and a grassy ridge can share layers 0–2. Keep layer 3 away from that joint or the flagstones will turn into a cliff at the material boundary. Near a bank the base sand can meet the gravel with almost no layer weight. At the snowline use the shared cliff and taper the tint per face corner. A narrow spike can have a nearly vertical averaged normal when its two slopes cancel, so the builder also examines neighbour grades. At a Dire temple joint the two materials lack an identical texture. Hide that change at the apron of a constructed platform and review it from both directions in the client.

### Daylight in the source files

These values come from the named `ent_dota_lightinfo` entries in [decoded map folders](../../../research/unpacked/official_dota2_742_maps/decoded/maps/), file `default_ents.ents.json`. Values are day RGB triplets and the day ambient scalar. The direct light scale is 5 in all examples. The fields describe inputs to the renderer. The camera, overlapping volumes, shadow colours, material response and weather can all affect the result.

| Map and volume | Direct | Ambient | Ambient scale | Height fog density |
| --- | --- | --- | ---: | ---: |
| Base and Crownfall default_RF | 216 208 207 | 63 144 169 | 5 | 0 |
| Base and Crownfall default_DF | 200 194 251 | 73 94 200 | 5 | 0 |
| Journey default_RF | 252 236 233 | 81 159 255 | 2 | 0.15 |
| Journey default_DF | 236 207 255 | 255 89 0 | 1 | 0.15 |
| Reef default_RF | 139 159 189 | 0 123 255 | 5 | 1 |
| Cavern default_RF | 171 181 255 | 55 221 49 | 2 | 0 |
| TI10 default_RF | 188 221 243 | 93 163 255 | 2 | 0 |
| TI10 default_DF | 180 226 233 | 36 255 156 | 1 | 0 |
| Winter snow_RF | 120 141 217 | 0 0 0 | 5 | 0 |
| Autumn default_RF | 244 217 255 | 183 194 255 | 5 | 0 |

A full-map RF volume can have inner and outer radii of 7,000 and 13,000. Transplanting that volume into a compact act could colour the next act. [Outworld Tavern's importer](../../outworld_tavern/scripts/build_dota742_maps.py) picks RF and DF entries by suffix, remaps their flow textures and uses 1,800 and 3,600 inside its crop. Lotus uses the same idea along the climb. Each district centres its light at the midpoint in both Y and Z. Half its diagonal plus 105 sets the inner radius and half plus 2,100 the outer. Day and night share the local palette. This keeps scouting consistent with visiting a node and avoids changes to the player's display settings.

The default Reef volume has caustic texture scales of 512 and 768 and a maximum height-fog Z of 384. A literal copy would be a poor match for a route that ends at 7,872. The [Drowned Stair](../scripts/abyss.py) instead ties colour and a broad caustic pattern to local depth, adds shafts in selected gaps and leaves the camera clear. The crimson mountain needs the opposite balance. Reduce very bright lava before lifting ambient light, so armour remains readable and the rock keeps its purple-grey fill.

## Composing the space around each fork

### Ordinary Dota, Crownfall and the river

Valve's [New Frontiers](https://www.dota2.com/newfrontiers) names distinct places such as the Graveyard and Mines on the outer edge. [Wandering Waters](https://www.dota2.com/wanderingwaters) subsequently describes streams moving from high ground past waterfalls, with smaller tributaries joining them. These are useful precedents for designing places a player can describe from memory. Lotus borrows the visual direction of flow. The hero still blinks uphill.

Among the fourteen packages, only `dota` and `dota_crownfall` contain their own standalone `.gnv` entries in both inventories. Both archived grids measure 320 × 328. Their walkable fractions are 56.13% and 57.18%, and their archived `.vhcg` heights have medians of 256 and 355.76 and 95th percentiles of 867.40 and 889.87. Crownfall also shares the base default RF and DF colours while changing the prop population. Its installed default lump has 500 `tree_pine_01` trees, 163 Radiant and 156 Dire firefly entries. A similar palette can accompany a different surface. Matching grid dimensions or tree counts cannot establish a shared traversable layout.

In the [base world node][base] look at the 97 `lily_pads_edge_00` and 75 `water_edges_00` instances alongside several other bank variants. There are also 126 `map_riverflow_edges` entries in the installed default lump. These supply three independent cues, a boundary, direction and scale.

* Start with the bank profile. In [Natural's watershed](../scripts/watershed.py), the pool level is its terrace height minus 98 and a further 4.7% of ascent, capped at 204 extra units. The outer streams therefore sit deeper near the summit. Each transition has its own surveyed lip and run.
* Keep motion continuous across bends. A 1,024² flow texture follows both winding outer banks and the occupied interior channels. The sheet uses `water_autumn_000_slope`. The whitewater atlas stretches over each fall. Short `riverflow` strips lie on the pools between them. The texture's V axis follows the stream. A long strip from summit to foot would visibly cross the face of each fall.
* Trace the real waterline. [The bank placement code](../scripts/gardens.py) samples the compiled triangle layout, then narrows a wet/dry bracket before placing an accent. This lets a cove exist between two boulders. Keep the centre of the water clear enough to see the riverbed. Save the largest splash for a drop a player can see from a landing.
* Read the material references in context. The archived maps contain examples of `water_ti10_000_slope`, `water_ice_generic_000_slope` and Reef's `water_blank_000`. A package can also reference resources for destroyed bases. The presence of a lava material in a Reef manifest alone gives no evidence that lava appears on the normal route.

### Journey, seasons and living forests

Valve's [Monkey King update](https://www.dota2.com/700/monkeyking/) introduces The King's New Journey. In the installed Journey default lump, 669 `journey_maple02` and 1,213 `armandpine` trees across three variants give the slopes a distinct skyline. There are 358 monkeys and 104 cranes under `ambient_creatures`, plus 17 monkey entries among the fadeouts. Counting by model alone would confuse two uses of one asset. The architectural contribution is equally important. Short walls survive in the [baked scene][journey] in much greater numbers than large landmarks. Place two or three broken lengths just behind a receding bend to suggest a larger structure.

Season | Installed observations | Application on the climb
--- | --- | ---
Spring | 67 `birdsmall004`, 52 `birdsmall005` and 161 `butterflies_512` effects | Give the first sunlit banks light movement below the scale of a courier. Keep wings and motes away from decision markers.
Summer | 38 spiders, 36 `fish005`, 33 millipedes. The Radiant terrain has the same four colour sources as the base. | Alter the density and height of vegetation to change how enclosed a path feels without another path material.
Autumn | 49 crows, 39 `fish005`, 35 millipedes. Fallen foliage comes in both bush and canopy groups. | Place warm litter under the remaining maples. Preserve cool slate on the exposed outer shoulder to make the windward side visible.
Winter | 524 heavy-snow pine variants and 18 snow owls. The dense ground cover is baked into the world despite the absent grass file. | Give snow ledges broad light shapes and a few darker branches. Leave the tread edges and feet of the encounter readable against the light ground.

The [terrain importer](../../outworld_tavern/scripts/build_dota742_maps.py) distinguishes models with an empty body-group zero from models that can bake directly. The former need body one on a client prop. Static shapes are a good choice where they cast the same silhouette. Check the actual model before making the conversion. The [Drowned Stair's canopy function](../scripts/abyss.py) applies this to kelp, and [Cineris](../scripts/infernal.py) does so for selected Dire trees. There is no need to make these trees destructible game entities.

### Colosseum, TI10 and Cavern

The installed Colosseum default lump pairs 225 sconces with 225 banner entries and includes 537 old olive trees, 432 `cypress008` and 421 `cypress010`. A predictable vertical interval makes a broad plaza read like a ceremonial approach. Use that interval to frame an upcoming convergence, then break it where a path has fallen away. Align the footing and statue to the same local datum. The first Infernal client view of 06A showed exactly how visible a 101-unit error could be from an elevated camera.

Valve calls the TI10 terrain [Sanctums of the Divine](https://www.dota2.com/newsentry/2506765302062331649). The installed default lump has 693 `column_ti10_01`, 196 ramp statues and 389 ivy elements across two variants as client fadeouts. On the [Astral route](../scripts/astral.py) the camera must see through the space between the islands. Move tall silhouettes to the outside of a fork and keep the exchange in open space. A thin hidden ground profile supports the camera across the gaps. Island rims and distant sky can then have independent geometry.

Cavern uses crystal formations in the tree slots. The three largest groups contain 502 `crystal_chunk004`, 488 `crystal03` and 449 `crystal_chunk002`. Above them are 1,321 `stalactite_cavern_01` fadeouts. Below them are 117 mushlings across three variants and 27 axolotls. The vertical scale changes by an order of magnitude between these groups. Use crystals as silhouettes, small wildlife to show how large the formations are and a shaft of light to indicate a gap in the rock. A dense layer of overhead stalactites would obscure a free camera on a narrow trail.

### Reef, Jungle and submerged ruins

Valve's [Reef's Edge](https://www.dota2.com/newsentry/2882822214138793916) has a particularly concentrated set of large plants. The installed default lump contains 1,124 `darkreef_kelp01`, 449 `darkreef_coraltree01`, 355 `darkreef_anenometree02` and 293 `darkreef_kelp02`, accounting for all 2,221 trees. Large jellies occupy 193 wildlife entries and seahorses another 75. Other groups include 10 starfish, five hatchetfish and four anglerfish. There are 84 Radiant shoal effects. The fish give the water a volume that a single patterned surface cannot establish.

The [Drowned Stair survey](../data/abyss.toml) and [its 19 hand-placed gullies](../scripts/abyss.py) put the deepest water between the surviving piers. Keep the bases of masts buried. Vary the angles of the broken timber, lean coral out of a dark cut and keep a pale horizontal line on a habitable pier. A large animal can be silhouetted against the open trench without being mistaken for an encounter. Use local shafts and submerged lamps to indicate the destination shore.

Jungle uses 1,031 kapok trees and 717 palms of one variant. Its 480 snakes, 63 great hornbills, 545 candle effects and 186 temple runoffs illustrate the difference between a canopy, an inhabited ruin and a water source. The [baked temple rubble][jungle] is an especially useful reference for the underwater city. Match the shape of the missing span to a piece of masonry below it. A few matching stones can explain the lost road better than random rubble at every junction.

### Carnival, Desert and the volcanic court

The seasonal spectacle of Carnival includes 1,572 baked string-light instances, 116 Carnival firefly entries and 90 Dire Carnival firefly entries. Desert relies heavily on silhouettes, including 481 palms of one variant, 310 cacti and 220 baobabs of another. These approaches suit different stretches of the same climb. Save the repeated lit motif for a landmark the player will reach. Isolate small groups of scorched trees against the skyline before the bare caldera.

The first live Infernal pass showed that full-strength `dire_lava` dominated even a large area of dark rock. The [tintable variant](../../../research/unpacked/official_dota2_742_maps/s2v_decompiled/pak01_map_art/materials/blends/dire_lava_tint_00.vmat) has separate `lava_03` and `lava_04` colours and retains the older self-illumination masks. The two hot layers scroll at −0.05 and −0.075 on both axes. Rotating the coordinates turns that diagonal into downhill flow. The revised generator increases basalt weight near the bank, eases the height **relative to the molten surface** around a drop, and reuses the material in the final eclipse. A warmer tint and a narrower band of light leave the gate torches room to stand out.

## Runtime implications for four acts

The [Outworld Tavern authoring notes](../../outworld_tavern/docs/ARCADE_TERRAIN.md) keep the centre of Tide Garden quiet and the heaviest contrast on the broken banks. The [importer](../../outworld_tavern/scripts/build_dota742_maps.py) uses eleven source stems. It filters the base terrain layer, treats decorative aggregates separately and joins local patches at cut, fill and patch radii of 680, 684 and 688. That narrow overlap is useful for joining fixed pieces cleanly. The game's full terrain packages also share the internal `maps/dota` namespace in most cases. Mounting whole reference packages together would introduce path conflicts. Reuse shared model and material references and give each mountain its own geography and map-local textures.

### Count descendants of an effect before placing it repeatedly

| Decompiled source | Authored behaviour | Implication |
| --- | --- | --- |
| [Reef shoal](../../../research/unpacked/official_dota2_742_maps/s2v_decompiled/particles/maps/reef_assets/particles/reef_fish_radiant_shoal_1.vpcf) | Limit 10, maximum draw distance 4,000, no-draw sleep 2 seconds | A useful local accent. Wait beyond the sleep period before sampling a stationary view. |
| [Reef lamp](../../../research/unpacked/official_dota2_742_maps/s2v_decompiled/particles/maps/reef_assets/particles/lamp_reef_00.vpcf) | Parent limit 5, seven direct child references | Use its glow alone where the flame assembly would be unreadable. |
| [Journey lamp](../../../research/unpacked/official_dota2_742_maps/s2v_decompiled/particles/maps/journey_assets/particles/lamp_journey_tintable.vpcf) | Parent limit 5, six direct children | A row of these lamps can introduce a large number of emitters even with a small parent cap. |
| [Cavern drip](../../../research/unpacked/official_dota2_742_maps/s2v_decompiled/particles/maps/cavern_assets/particles/cavern_drip_river.vpcf) | Parent limit 2, seven direct child references including caustics, warp and ripples | Reserve complex impacts for a few visible pools. Cavern has 317 river drips and 942 tip entries in its installed default lump. |

The two particle entity classes also differ. The importer sets explicit day, night and weather flags when using `dota_world_particle_system`. [The underwater lamps](../scripts/abyss.py) use `info_particle_system` and `start_active`. Even a declared sleep period alone cannot prove that all simulation, memory or draw submission costs vanish. A system may have children, a very large bounding box or a visible emitter just outside the interesting part of the view.

| Candidate | Likely advantage | Risk the live measurements must address |
| --- | --- | --- |
| One terrain with changing set dressing | Small common terrain allocation, fixed camera traces | A fixed ground profile cannot express all four routes, especially the gap under Astral and the deep piers of Reef. Distinct geometry still has to exist somewhere. |
| Three fully active mountains | Comparison with the earlier campaign on the same first landing | The fourth act needs another load. Compare this with four active mountains before attributing a difference to the scenery switch. |
| Four fully active mountains | Immediate access to all four scenes | Check whether offscreen actors, child effects and animated plants still consume CPU or GPU time. |
| Four landscapes with one active cast and local ambience | Preserves the view while limiting ongoing simulation to the act being played | Activation can hitch. Keep the static silhouette intact even when a distant emitter is absent. Check that the previous act has really stopped. |
| One act per map session | Gives each mountain its own world bounds, lighting and navigation | Requires a measured loading interval and explicit handoff of the campaign state. |

The existing switchbacks span Y −8,000…8,032 and the terrain extends well past the route. A four-way split of a 32,768-unit world leaves 8,192 units across each climb before allowing for margins. The critical checks are to keep the route at full width, bring the distant scenery inside the camera bounds and ensure light and water coordinates belong to the correct mountain. See the [performance report](performance.md) for the architecture comparison. The resource inventory cannot predict startup residency, offscreen simulation, activation stalls or how long a player waits for the next landing.

[base]: ../../../research/unpacked/official_dota2_742_maps/decoded/maps/dota/n0.vwnod.json
[crown]: ../../../research/unpacked/official_dota2_742_maps/decoded/maps/dota_crownfall/n0.vwnod.json
[carnival]: ../../../research/unpacked/official_dota2_742_maps/decoded/maps/dota_carnival/n0.vwnod.json
[ti10]: ../../../research/unpacked/official_dota2_742_maps/decoded/maps/dota_ti10/n0.vwnod.json
[journey]: ../../../research/unpacked/official_dota2_742_maps/decoded/maps/dota_journey/n0.vwnod.json
[reef]: ../../../research/unpacked/official_dota2_742_maps/decoded/maps/dota_reef/n0.vwnod.json
[cavern]: ../../../research/unpacked/official_dota2_742_maps/decoded/maps/dota_cavern/n0.vwnod.json
[col]: ../../../research/unpacked/official_dota2_742_maps/decoded/maps/dota_coloseum/n0.vwnod.json
[jungle]: ../../../research/unpacked/official_dota2_742_maps/decoded/maps/dota_jungle/n0.vwnod.json
[desert]: ../../../research/unpacked/official_dota2_742_maps/decoded/maps/dota_desert/n0.vwnod.json
[winter]: ../../../research/unpacked/official_dota2_742_maps/decoded/maps/dota_winter/n0.vwnod.json
[autumn]: ../../../research/unpacked/official_dota2_742_maps/decoded/maps/dota_autumn/n0.vwnod.json
[spring]: ../../../research/unpacked/official_dota2_742_maps/decoded/maps/dota_spring/n0.vwnod.json
[summer]: ../../../research/unpacked/official_dota2_742_maps/decoded/maps/dota_summer/n0.vwnod.json
