# 兽巢 · The two highland camps

Select **兽巢** to look around. **开始挑战** starts a 60-second defense on the Radiant side of a new midlane river. Take the ford to the Dire bank, cross either pond, climb the stepped paths or take a pack around a ward cliff. A death ends the attempt. The two high ward rocks keep their markings. They are terrain landmarks and confer no new ability.

## Source and placement

The [map builder](../scripts/lair_highlands.py) consumes Outworld Tavern's existing local 7.42 crop. Its X and Y coordinates already include Tavern's shift of (+128, +384). All coordinates below are local to the lair. The host applies the [stage offset](../data/stages.toml) once, when writing the map.

| Feature | Radiant | Dire |
|---|---:|---:|
| X interval in the Tavern map | −5,248 to −3,200 | 3,200 to 5,248 |
| Local translation along X | +3,200 | −3,200 |
| Former outpost clearing | (−768, −64) | (320, −64) |
| Ward summit at Z 512 | (−1,024, −640) | (1,536, 1,152) |
| Pond centre | (−1,300, 245) | (862, 35) |

Both source halves meet at X 0. A new river bends through this join. Its facing ramps and deep banks follow the layout of 7.42 mid at a compact scale. The builder samples Tavern's four ground quadrants to locate the upper lip. It clips the collision, material blends and selected overlays to the same outline. Outside the wet banks and the two approaches, the original turf and ash retain their texture coordinates and vertex-paint weights. The [fossil atlas](../references/texture-masters/lair_fossils.png) supplies the skull, ribs, mineral seeps and exposed rock.

The builder omits both outposts and their accessories, including their beams, lights and old collision boxes. It recreates the walk blockers at the edge, around high rock and at retained trunks. The native source marks each high ward spot with a small plane above a separate rock. Each rock uses the original yaw and nonuniform scale. The [prop table](../scripts/lair_models.py) maps the aggregate draws to installed models, matched using draw bounds, index count and selected material.

## Elevations and water

The [relief](../scripts/lair_relief.py) is applied to the original ground and the visible terrain in the same 64-unit triangles. This keeps collision, foliage, props and waterbanks aligned. The main surface sits at Z 256, the three upper camps at 384, and the ward tops at 512. The riverbed is at 128 and its surface is at 144. The upper ponds have the same 16-unit depth, from 216 to 232. Water has no collision. The current is visual and applies no movement modifier.

The [central current](../scripts/lair_streams.py) emerges under the skull. The eastern pond feeds it partway down the channel. The river spills over the southern cliff. A second brook spills west from the Radiant pond. [Waterfall models](../scripts/lair_falls.py) use animated materials. The map stores flow directions in the water texture. The rock walls and lower mist have no playable floor. [The shrine ruins](../scripts/lair_ruins.py), [shoreline plants and wildlife](../scripts/lair_banks.py) and [the gorge](../scripts/lair_chasm.py) are part of the compiled stage. No gameplay units, new server timers or per-frame camera corrections drive the scenery.

The two stair flights use the installed `ramp_wall_cntr_001b` and `001c` models. Each has five worn rises. Smaller stone fragments break up the landing and continue below the waterline. The walk surface runs continuously underneath the steps. Rocks, reeds and lily pads sit in groups outside the crossing. Each northern hill has nine staggered courses of individual stone steps fitted to the slope.

Source 2 Viewer showed that the stock midlane uses `water_generic_000` over a shallow bed. The lab paints `mod_radiant_spring_riverbed_path_000` and `mod_dire_riverbed_path_000` directly onto the slopes. Spring sand shares the base texture of the original Radiant grass. Stone paving meets the Dire ash. The builder matches the paint on both sides of each material boundary and brings the turf back over 134–164 units. Both beds use the same wet gravel under the current.

The map encodes one flow sample per 16 world units. The first row faces negative world Y. The generator estimates heading and strength from the stock texture and bends the field towards the southern falls. The channel interpretation comes from comparing the extracted texture with the course of the stock river. Each outlet samples the actual cliff outline and carries the current over a recessed shelf. Mist gathers below the lip.

The southern river is also crossable beside the orange mushrooms and bones above the falls. The bank rises continuously into the hill. The builder checks three adjacent rows of 64-unit cells across the river here, in addition to the stair crossing and all eight horde entrances. It samples heights at the corners to find the outer rim and ward cliffs, then measures each slope inside its own triangle. An unexpected steep face on open ground stops the build so it cannot silently become an invisible wall.

The rim, tree trunks, ward cliffs and steep spring under the skull retain their blockers. The native minimap still uses the original illustrated skull as a location marker, so its outline is approximate.

## Terrain references

[Valve's 7.42 notes](https://www.dota2.com/patches/7.42) give the map context. Measurements here came from the local editable map and the 7.42 data under `research/unpacked/official_dota2_742_maps/`. In particular, the border camps near (4,520, −8,336) and (−4,228, 8,140) in the original coordinates provided references for the shallow waterline and bank details. The southern placements group reeds, water lilies, fish traps, a frog and dragonflies around the wet clearing.

Source 2 Viewer was used to study the installed terrain packages and their shared models, materials and effects. The main references were the following.

| Local source | Applied detail |
|---|---|
| `dota` and Tavern biome 9 | Native highland surfaces, trees, paths, marked camps and elevated ward rocks |
| `dota_journey` | Maples, Armand pines, crags, tiled ruins, lilies and cranes |
| `dota_jungle` | Temple, carved statue with its snake, broadleaf crowns and braziers |
| `dota_cavern` | Rock faces, mineral deposits, fungi, shafts of light and fireflies |
| `dota_ti10` and `dota_reef` | Broken pillars, water plants and formations across the gorge |

## Rebuilding

The editable inputs are `addons/outworld_tavern/content/maps/ot_biome_9.vmap` and the corresponding `content/models/ot_terrains/biome_9/terrain_blend_q*.dmx` files. If these generated inputs are missing, the toolkit's [7.42 builder](../../outworld_tavern/scripts/build_dota742_maps.py) accepts `--biomes 9` with the local source packages present. The lab reads these inputs without modifying them.

With Dota closed, run `./arcade build stamina_lab --vis` from the repository root. The host generates its own terrain model and compiles the map. The model and map are build outputs. Play needs no Tavern mount or Lotus Ascent integration. The generator rejects missing ward tops, gaps at the join, unreachable deployment points or an outpost reference. The connected-cell count measures the generator's walk mask. Live movement remains the check for engine routing.

## Live checks on 16 December 2026

The [initial session](../references/live/highlands/initial.txt) reached 60 seconds with four kills. After adding the upper streams, the Commander [crossed back from Dire](../references/live/highlands/crossing.jpg) and [led the pack to the northwest summit](../references/live/highlands/pursuit.jpg). The [second session](../references/live/highlands/streams.txt) reached 60 seconds without a kill. Those pictures predate the central river.

The first river build opened on [both camps](../references/live/highlands/camps.jpg). In the live client, the Commander [entered the ford](../references/live/highlands/ford.jpg), returned to Radiant and [drew the horde across to Dire](../references/live/highlands/pursuit-mid.jpg). The [server log](../references/live/highlands/river.txt) records eight waves and three kills at the [60-second survival result](../references/live/highlands/survival.jpg). The [west ward cliff](../references/live/highlands/ward.jpg) remains above the approach. Across all three stages, clicking the active tab restores the view after panning.

Both of those Proton sessions returned exit code 1. The [first](../references/live/highlands/partial.txt) ended mid-wave. The second reached the survival result and ended later. Neither produced a new minidump or a Stamina Lab script error identifying the cause. The renderer reported resizing its draw list when first visiting the stage in both runs. These are individual play sessions, without a performance benchmark.

The first build with native river stairs and the new water surface [completed the 60-second defense](../references/live/highlands/first-steps.txt) with the Commander and pursuing creeps crossing the ford in both directions. That session returned exit code 1 after leaving the lair. A separate calibration session exited cleanly.

The next build set the height fog ceiling to −92. In the manual check, blue fog obscured the entire lair in preparation. The [map generator](../scripts/arena.py) now uses zero height fog density by day and night and clears the opacity mask. Local spray and distant haze remain. The next manual screenshots showed the southern bank clearly and exposed the blocked crossing beside the bones.
