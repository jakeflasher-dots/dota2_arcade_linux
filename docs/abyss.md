# The Drowned Stair

A broken hull rests below the western shore. Far above it, the shell rotunda looks down on a flooded city. The same tide that scattered the wreck has opened a route through three straits. Each strait keeps two ways forward. The navigable gaps shift from the centre to the east and then west.

## Reading the tide

| District | Tiers | Widths | What to look for |
| --- | --- | --- | --- |
| Wreck Bay | 01–06 | 3, 5, 4, 5, 3, 2 | From the sandbar, take a path past the masts and amphorae. The shell at 03B marks the first three-way choice. Reach 06A to enter the broad western garden, or 06B to keep access to the eastern gallery. |
| Coral Court | 07–12 | 4, 6, 5, 5, 3, 2 | The central finger at 07C offers two encounters leading to 09C. The eastern finger at 07D can stay isolated until 11B. Two columns at the second narrows have the same bronze capitals as the temple above. |
| Glowdeep | 13–18 | 3, 4, 6, 5, 4, 3 | Broken cells protrude between mineral chimneys below the aqueduct. The three exits at 14D lead to different options above the trench. All four landings at 17 can reach 18B, but only the outside approaches can avoid it. |
| Tide Palace | 19–24 | 2, 4, 6, 5, 4, 3 | Between two sentinels, 19A can reach the westernmost pier. 19B can reach the central and eastern piers. Their overlap at 20B offers the second or third route through the six districts. Three raised approaches converge on the boss and the rotunda. |

One itinerary visits all four pearl-shell junctions at 03B, 06A, 14D and 19B.

```text
S → 01B → 02C → 03B → 04C → 05B → 06A → 07C → 08C → 09C → 10C → 11B → 12B
  → 13C → 14D → 15E → 16D → 17C → 18B → 19B → 20C → 21D → 22C → 23B → 24B → B → T
```

[The graph](../data/topology/abyss.json) fixes the legal moves. [The survey](../data/abyss.toml) sets the landings and excavated spans. The placement seed is `mother-of-pearl`.

## How the three terrain sets fit together

Valve's [Reef’s Edge](https://www.dota2.com/international2017/battlepass/) supplies the living shallows, Dark Reef prison and Naga architecture. [The Emerald Abyss](https://www.dota2.com/international2018/battlepass/) is the cavern set. Its crystals, cave pearls and axolotls give the deep fissures a different ecology. [Overgrown Empire](https://www.dota2.com/international2019/battlepass/) contributes carved blocks, buried galleries and a pair of flooded temple entrances. Its rain, trees and ground plants would break the impression of being underwater.

The [terrain generator](../scripts/abyss.py) moves the boundary of each district across roughly 950–1,000 world units, with the transition starting earlier on one shore. The three joins use different landforms.

| Crossing | Geology and landmarks |
| --- | --- |
| Wreck Bay to Coral Court | Ripples run obliquely across the broad sand tongue. Seven surveyed coral heads develop shallow cups above blue sediment. Orange and pink acid coral colonise the exposed rims. Anemones and table corals grow in the sheltered pockets. |
| Coral Court to Glowdeep | The shelf breaks first in the east. The sediment drops from a nominal 352 units below the route to 793. Cavern pinnacles rise through prison cells. The tallest crystals lean over the water. Small jellyfish drift through six gaps between the causeways. |
| Glowdeep to Tide Palace | Three courses of old quay masonry emerge from the silt. Their squared profile cuts across the climb. Ruined galleries run along the outside banks and eight smaller columns mark an old street. Two gates flank the rotunda, with a break in the back reef behind the pearl. |

The initial three-act playthrough revealed lime squares around flat landings, dark rocks suspended above the shallow cut and too much green behind the temple. The revised terrain keeps paving on the climbing trails. A continuous sediment blend runs across the edges of the pedestals. The light in the upper court uses pale blue fill. A short shelf under the wreck supports its entire keel. The [live gallery](../../../.cache/lotus_ascent/mountains/photos.html) is the place to judge the result.

The first four-act run exposed another problem. At 22A the broken columns appeared to float over the trench. The sediment around the rotunda looked bare and purple, with an unweathered blue roof above it. The next pass gave the columns deeper roots and broken stone footings. Bands of darker sediment follow the current, anemones occupy the gaps between landings and shelf coral grows on the rim behind the temple. Two layered plinths frame the dragon and throne, leaving both encounter basins open. The eaves use the same veined stone as the landings, with eight pearls at the ends of the ribs.

## Asset and placement notes

The [7.42 reference](../../../research/unpacked/official_dota2_742_maps/decoded/maps/dota_reef/prop_and_terrain_manifest.json), [terrain guide](../../outworld_tavern/docs/ARCADE_TERRAIN.md) and [importer](../../outworld_tavern/scripts/build_dota742_maps.py) informed the treatment of paving and sediment. Source 2 Viewer exposed a useful meeting point between the terrain sets. The fourth colour of the [mixed Reef blend](../../../research/unpacked/official_dota2_742_maps/s2v_decompiled/pak01_map_art/maps/reef_assets/blends/mod_radiant_dire_reef_000.vmat) and the first colour of the [Cavern riverbed](../../../research/unpacked/official_dota2_742_maps/s2v_decompiled/pak01_map_art/maps/cavern_assets/blends/mod_radiant_cavern_riverbed_000.vmat) both use `ground_reef_02`. Each triangle crossing the boundary paints those layers along the join. The two materials use different normal maps and texture scales, so the join follows a narrow underwater strait.

Source 2 Viewer also supplied local model bounds from the installed game.

- The large broken ship extends from about −250 to +921 on its local X axis. Its stern is near the pivot. The two rowboat halves have their origins at the break in the keel. Those offsets determine how far each piece projects over the channel.
- `stalagmite_cavern_03` has 276 units below its pivot and 289 above. The upper portion is fitted to the depth of its own fissure. The narrowest locations omit the companion crystal. The cliffs, coral and chamber walls are non-solid.
- The Reef gazebo spans roughly 263 × 262 × 505 world units. Its eight-lobed roof sits 434 units beyond T. The Jungle gate extends almost entirely along local negative Y, so each side of the court places the supporting shelf in front of the gate's origin.
- The [Cavern entity lump](../../../research/unpacked/official_dota2_742_maps/decoded/maps/dota_cavern/default_ents.ents.txt) uses `axolotl_anim_model.vmdl`. The two animals at the straits use its stationary idle. They occupy two former jellyfish slots. The [Reef lump](../../../research/unpacked/official_dota2_742_maps/decoded/maps/dota_reef/default_ents.ents.txt) and animation blocks supply short patrol loops for anglerfish and hatchetfish, a stationary seahorse animation and the large jellyfish's float and idle sequences.

## Cost boundaries

The sediment, caustic streaks, light shafts and silhouette changes are baked into the map. One non-solid mesh contains the small sea fans, roof, plinths and capitals. Kelp and branching coral trees use client models with body group 1 because the default group is empty. Animals, lamps and particle systems use the shared scenery lifecycle.

Source 2 Viewer reports a ten-particle ceiling, 4,000-unit maximum draw distance and two-second no-draw sleep for the shoal effect. The separate bubble emitter permits up to 300 particles per system, so its placement is limited to nine vents. Lamps use the one-sprite glow resource and a dedicated local light. The full Reef lamp chains seven child systems. Asset limits and placements are design inputs. See the [performance report](performance.md) for measured client costs.
