# Mount Cineris

The mountain is a procession through a city built over a volcano. At the foot, coffins and candles still line the road. The upper gate repeats the proportions of the graves on the first terrace. The fire beneath the bridges also lights the rose window above the crypt door.

## A route through three gates

The [graph](../data/topology/infernal.json) contains 24 ordinary tiers, 77 ordinary stops and 117 links including the entrance, boss and final threshold. It has 32 binary choices and two three-way choices after the initial fork. All three intermediate gates are ordinary encounters. Every run visits 06A, 12A and 18A. Arrival at each one restores the full set of options for the next district.

| District | Entry → exit | Ordered widths through the district | Routes between gates | What to look for |
| --- | --- | --- | ---: | --- |
| Ashen Graveyard | S → 06A | 3, 4, 4, 3, 2, 1 | 14 | The inner path gives an early choice of burial aisles. A central sinkhole keeps the two aisles apart until 04B. |
| Crimson Abbey | 06A → 12A | 2, 4, 5, 4, 3, 1 | 12 | The two cloisters have unequal exits. Only the west feeds 09C, which can still cross to the east gallery. |
| Magma Rift | 12A → 18A | 3, 5, 6, 4, 2, 1 | 10 | The side routes commit early. Going through 14C delays that choice until the rim of the caldera. |
| Bloodmoon Court | 18A → B | 2, 3, 5, 4, 4, 2, 1 | 26 | The inner balcony 20B offers three exits. The two outer courts offer their own pair of exits. Two paths join at the boss. |

Each count comes from starting with a single path at the first gate, then adding predecessor counts at each subsequent stop. Multiplying the four counts gives **43,680 complete sequences**. B → T is fixed. These counts describe the topology, independent of the figure seed. They do not measure player preference. For a future campaign, a one-off reward at a gate would reach every player. Place mutually exclusive outcomes on the arms before that gate.

## How the scenery supports the choice

The [survey](../data/infernal.toml) sets individual seats, the alternating gate centreline at X −205, +206 and −233, and all 26 changes in elevation. The [mountain module](../scripts/infernal.py) contains four main fissures, three secondary vents, 22 rock spurs and individual foundations for crypt furniture. Only the central trails from 14B–D span the void. The outer routes cling to the cliff. Close to 15–17 the basalt ledges reveal how the route separates on either side of the lava.

The campaign captures at 06A, 12A and 18A showed very similar dark banks behind each gate. The revised mountain changes the shape and cover of the land around each path. The [official terrain study](terrain-study.md) explains how the material layers, models and lights were selected.

| Looking uphill from | Landform and palette | Detail near the route |
| --- | --- | --- |
| S | Low rolling ridges with broad ash deposits and narrow veins of cooling lava. Dire autumn supplies cracked sand and ochre litter. | Desert thorns grow among the graves. Stygian Marshes urns, candles and dark rock outcrops frame the procession. |
| 06A | Opposing shelves extend by up to 164 world units over the old channel. Their lee supports the only surviving pines on the climb. Overgrown Empire plants and roots cover the upper shelf and trail over the edge. | Ancient jungle masonry emerges from the lava. TI10 ivy hangs from the broken alcoves and Journey shrubs grow among the columns. |
| 12A | The outside channels widen by up to 127 units. Three subsidiary fractures open in the ochre Desert stone. The red flow splits around TI10 Dire rock and the taller calcite chimneys of the Emerald Abyss. | The banks close around small sulphur vents. The central vent widens to 388 units at tier 16. |
| 18A | The flow tightens, the skyline rises again and pale ash gathers on the high ledges. The cold surface uses Dire winter textures above the hot waterline. | Chapels with ruby lancets appear in the hollows. Emerald Abyss fortress walls emerge on both banks before wrapping behind the rose window at the summit. |

The campaign capture at 18A showed teeth of contrasting colour along a cliff face. The previous generator assigned each triangle to a district based on a single corner. A face now follows its centre, and the painted seam continues across the adjoining faces. All four ridge materials sample the same `cliff_wall002` at scale 6 on layer 3. Their native colours differ substantially. On a shared edge each side scales its tint to match the lower value of each colour channel. Elsewhere the local tint returns over a band 131 units wide. At the paved edge only the two layers common to the path and its paired hillside remain.

Thirty hand-placed shelf candidates put detail below the lip of an approaching landing. The generator skips occupied locations and cuts the remaining pockets to their own elevation. The roots, urns and chapel roofs share those exact locations. All of these additions are static. The banks and molten flow share the same surveyed spill heights. The district changes need no extra particle systems.

Valve's [New Frontiers map notes](https://www.dota2.com/newfrontiers) give the Graveyard and Mines distinct geographical roles. The two locations suggested a city in which burials, a religious procession and the furnace have a shared history. The [local 7.42 study](../../../research/reports/24_official_dota2_742_and_terrains_master_study.md) and [terrain authoring notes](../../outworld_tavern/docs/ARCADE_TERRAIN.md) informed the use of cliff layers and the practice of keeping high contrast near the boundaries. The [existing terrain importer](../../outworld_tavern/scripts/build_dota742_maps.py) filters out the destroyed-Ancient layers during cropping. Cineris uses its own curves and geometry and references the lava material directly.

The relevant source data is under [official_dota2_742_maps](../../../research/unpacked/official_dota2_742_maps/). The decoded Dota manifest associates `n0_lr1_agg_merge_dire_lava_0` with `materials/blends/dire_lava.vmat`. Inspecting its decompiled material shows two self-illuminated lava layers, a basalt layer and different scrolling rates. The first client pass revealed that the red channel dominated the scene, especially below 06A. The revised build uses `dire_lava_tint_00.vmat` and increases the basalt contribution near banks. One nonphysical sheet spans the authored spillways. Its surface coordinates accumulate distance down each fall. The [shared trail generator](../scripts/paths.py) carries light paving across the hot rock.

The second client pass showed a clear amber flow, but the eclipse at the summit looked flat against the door. The new `cathedral` mesh builder sets twelve pointed petals around an amber centre. Raised ribs catch light on angled faces. Dark backing separates the panes, which use the lava material for their inner glow. The narrow windows at 12A and 18A introduce the same pattern before it appears on the final bridge abutments and the towers at the summit. The glass and stonework occupy two nonphysical batches and add no effect emitters. At the foot, twenty extra sites for small stands of deadwood are screened for slope and clearance from the routes.

## Native references and runtime scope

Source 2 Viewer supplied the installed asset bounds, body groups and animation names. For the latest pass, I read the installed Dire blends from the game archive and inspected mesh data for 196 candidate native models. Valve's terrain previews for [The Emerald Abyss](https://www.dota2.com/international2018/battlepass/) and [Overgrown Empire](https://www.dota2.com/international2019/battlepass/) inspired the buried fortress and overgrown refuge. No decompiled Valve resource needs to ship with the addon.

| Reference | Inspected property | Design consequence |
| --- | --- | --- |
| `models/architecture/crypt/crypt_door_01_frame.vmdl` | Approximately 664 wide, 431 high | Fits the summit backdrop with a portal at the normal throne offset. |
| `models/architecture/crypt/crypt_pillar_01.vmdl` | Reaches Z 1,110 above its origin | Smaller columns on the crossing at 12A preserve the view of outgoing flights. |
| `maps/jungle_assets/roots/roots_bottom_01b.vmdl` | Z −320 to +70 | The crown sits at the upper shelf, with the root descending into the drop. |
| `maps/ti10_assets/rocks/rock_dire_ti10_01.vmdl` | X −70 to +92, Y −182 to +130, Z −260 to +175 | Turn the long side along the flow. Its pivot stays just above the molten surface. |
| `maps/cavern_assets/models/structures/wall_fortress_column_str_01.vmdl` | Z 148 to 1,191 | Lower the origin by 184 and use a 0.49 scale to bury the shaft in the rear wall. |
| `models/props_tree/dire_tree007.vmdl` | Body zero is empty | Select body one on the sparse client-side accent trees. Static dead trunks form the rest of the woods. |
| `models/props_wildlife/carnival_raven.vmdl` | `idle1` is an idle sequence | Six candidate perches use placement checks against stones and steep ground. |
| `particles/world_creature_fx/bats.vpcf` | Installed client 7034 specifies a 16-particle limit and two-second no-draw sleep | Three isolated colonies at the foot and gates. Actual offscreen cost requires live profiling. |
| `particles/dire_fx/dire_lava_gloops_10sec.vpcf` | Parent emitter references two child systems | Restrict activity to five spillways. Most lava motion is material scrolling. |

The geometry and decoration layout are built ahead of time. This module adds no recurring VScript work. Model bounds and authored emitter limits alone cannot establish frame time, VRAM cost or render visibility. Use the campaign's in-game capture results for those figures.
