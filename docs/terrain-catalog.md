# Terrain cosmetics in the installed Dota client

**Reef's Edge and The Emerald Abyss fit together at the riverbed.** Valve shipped an actual junction between the two surfaces. The first colour input of `maps/cavern_assets/blends/mod_radiant_cavern_riverbed_000.vmat` uses the very same compiled `ground_reef_02` texture as the Radiant path in Reef. Start with a coral shelf, expose this common texture on the broken lip, then run the cavern riverbed into the trench. Reserve the luminous cave formations for the dark side of the break. This preserves a clear change in depth even without any animals or particles.

## What is available

The 14 December 2026 installation identifies itself as client **7034**, source revision **11341737**. In `scripts/items/items_game.txt` there are 13 `terrain` prefab items. Twelve override `maps/dota.vmap`. Default Terrain keeps the base map. The extra Crownfall map has its own VPK and navigation, with no terrain slot in this schema. The equipped name in the following table comes from the English item token. Map spelling follows the installed VPK, including the single s in `coloseum`.

| Item ID | Terrain | Map stem | World materials | Wildlife models | FX paths | Weather effect from the item |
| ---: | --- | --- | ---: | ---: | ---: | --- |
| 590 | Default Terrain | `dota` | 123 | 18 | 30 | — |
| 11171 | Seasonal Terrain - Spring | `dota_spring` | 125 | 19 | 30 | `spring_terrain` |
| 12289 | Seasonal Terrain - Summer | `dota_summer` | 124 | 19 | 31 | `summer_terrain` |
| 11904 | Seasonal Terrain - Autumn | `dota_autumn` | 125 | 20 | 29 | `autumn_terrain` |
| 11444 | Seasonal Terrain - Winter | `dota_winter` | 129 | 9 | 26 | `winter_terrain` |
| 11339 | Desert Terrain | `dota_desert` | 123 | 16 | 29 | `desert_terrain` |
| 11316 | Immortal Gardens | `dota_coloseum` | 114 | 17 | 30 | `coloseum_terrain` |
| 11476 | [The King's New Journey](https://www.dota2.com/700/monkeyking/) | `dota_journey` | 118 | 12 | 31 | `journey_terrain` |
| 11946 | [Reef's Edge](https://www.dota2.com/international2017/battlepass/?l=english) | `dota_reef` | 104 | 8 | 26 | `reef_terrain` |
| 12022 | [The Emerald Abyss](https://www.dota2.com/international2018/battlepass/?l=english) | `dota_cavern` | 124 | 12 | 26 | — |
| 12921 | [Overgrown Empire](https://www.dota2.com/international2019/battlepass/?l=english) | `dota_jungle` | 118 | 17 | 33 | `econ_dynamic_rain` |
| 21441 | [Sanctums of the Divine](https://www.dota2.com/newsentry/2506765302062331649) | `dota_ti10` | 112 | 14 | 27 | — |
| 36257 | The Stygian Marshes, [Dark Carnival](https://www.dota2.com/cosmicchaos) | `dota_carnival` | 172 | 18 | 32 | — |
| — | Crownfall | `dota_crownfall` | 106 | 19 | 25 | — |

The counts are **distinct shared paths per package**. World materials include direct references from world nodes, their compiled model and mesh resources across layers, including destruction. They exclude materials reached only through an external model. Wildlife is counted by model on `ambient_creatures`. FX paths combine `info_particle_system` and `dota_world_particle_system`. Both counts use the default entity lump. Separate clips on one animal still count as one model. See [the terrain study](terrain-study.md) for placement counts, physical dimensions and light fields. The weather column lists the item modifier only. A blank entry leaves room for environmental effects within a map.

All 16 terrain previews were also unpacked. There is one named preview per item, plus Carnival's separate base, Dire and Radiant views. The default preview contains 99 entries while Cavern has 299. The latter uses four wildlife models compared with twelve on the full map. The Reef preview has three compared with eight. Use a preview to study the composition of a single bend. Reference the full package for side channels, rare species and ruined structures. The other root packages include nine numbered legacy battlefields from 6.83 through 7.37, alternate layouts, tutorials, editor and loadout scenes. None is the terrain target of a current item. The catalogue lists their names separately.

## Combining the sets on an ascent

The [surface channel table](terrain-study.md#terrain-paint-seams-and-light) gives the numeric shader slots. A common colour texture makes a useful place to join two sets. Normals, vertex tint, UV scale and reveal masks still need to agree. Where the sets have no shared surface, end one at a visible physical boundary such as an exposed fault, a crumbling pier or the apron of a paved court.

| Climb | Lower slopes | Intermediate change | Upper slopes |
| --- | --- | --- | --- |
| [Natural](../scripts/gardens.py) | Spring's grass replaces slot 1. Its sand, long grass in slot 2 and cliff in slot 3 can meet the stock Radiant bank. | Summer and stock Radiant use the same four compiled colour textures. Change the canopy, rock overhang and pools. Autumn exchanges the sand and both grasses. Join it on the exposed cliff. | Winter retains the cliff. Paint snow across the open ledges before the sheltered roots. Leave a dark pine beneath each pale drift to show thickness. |
| [Infernal](infernal.md) | The Stygian Marshes and Dire Autumn share cracked soil in slot 2. A few dark boughs can carry that shape into the ravine. | Dire Jungle's cliff uses plants and roots in slots 1 and 2. Pull both back at exposed rock. The current Desert map uses `dire_desert_000`, with cracked soil in slot 2, while `mod_dire_desert_000` uses sand there. | Dire Winter puts snow in slot 1. Use that as a light ash deposit around sheltered ruins, with bare obsidian and a narrow hot flow on the exposed faces. |
| [Astral](astral.md) | Journey's moss and armand pines give a grounded scale before the first sky gap. Its narrow stone pillars have deep roots below their pivots. | Cavern provides the mineral shelf. Set the crystal debris on a ledge. Reserve Immortal Gardens' upright olive and column silhouettes for the ruins further up. | TI10's Radiant slot 0 repeats Journey's `moss005` under the golden stone. Its vertical buttresses give the islands a constructed rim beneath Crownfall's palace. |
| [Underwater](abyss.md) | Reef has a blank surface material and a flow material. Its kelp, open coral and shoals give height to the water column. | Cavern adds the connecting riverbed, cave pearls and fractured geodes. Its own world also references a pair of dedicated `water_cavern` surfaces, including a slope version. | Jungle supplies collapsed architecture with visible roots. Contrast horizontal carved stone against tilted coral and rock, with open water separating the raised city from the trench. |

Material filenames can be ambiguous. The Journey map and preview use `maps/journey_assets/blends/mod_radiant_journey_path_000.vmat` with moss and cut stone. The same basename under `materials/blends/` gives sand and angled paving. The Dire Carnival map references `materials/blends/mod_dire_carnival_000.vmat` with paving in slot 0. Its namesake in `materials/blends/carnival/` begins with cliff instead. Search the full resource path and check the world reference column before placing any pair.

## Selecting model variants

An in-game inspection revealed pale rectangular blocks under the small corals. The `MDAT` surface records explain why. Of the 490 dedicated terrain models, 14 refer to a material under `materials/dev/`. The sole material on `darkreef_coralcliff006` is `gray_25`, while `darkreef_coralcliff002` has the textured rock face at almost the same scale. The reefs now use the latter. The older Naga gazebo includes both a textured shaft and a gray component. The summit fits a new shell roof and a jade dais to that colonnade. [Live comparison](../../../.cache/lotus_ascent/mountains/photos.html#process)

The catalogue records these references in `asset_models[path].development`. This is a material audit. Some of these references are deliberate effects, including invisible water planes. A development material alone does not establish how the asset renders.

Of the 490 models under `maps/*_assets/`, seven declare an empty `default` group at index 0. Journey's three armand pines and maple, Reef's two kelp trees and its coral tree use index 1 for the living model and index 2 for the inspector. Preserve the client prop's selected group when deciding which scenery can become static. A different case is Journey's crane. Its optional `fish` group lets it appear with a catch. Reef's Radiant fish offers eight body variants numbered 0–7. The [local catalogue](../../../.cache/lotus_ascent/terrain-catalog/catalog.json) records the exact group names under `asset_models`.

## Light, weather and effects

The client also has ten weather definitions including Default Weather. The other nine use numeric codes for Snow (1), Rain (2), Moonbeam (3), Pestilence (4), Harvest (5), Sirocco (6), Spring (7), Ash (8) and Aurora (9). The two series of seven river-vial item definitions cover Chrome, Dry, Slime, Oil, Electric, Potion and Blood. These effects change the conditions over existing ground. The terrain itself has separate water, illumination and scenery. Equipping one of these items or changing global display settings is unnecessary.

For four acts consider the **whole effect hierarchy** before choosing what to activate. The numbers below count direct `m_ChildRef` fields decoded from compiled DATA. They measure neither actual active particles nor per-frame cost.

| Candidate | Direct children | Reason to select or limit it |
| --- | ---: | --- |
| Reef `reef_terrain` | 1 | Its local continuous emitter is disabled. The child `econ_weather_underwater` has three more systems for motes, another water layer and beams. Use a local shoal for a visible foreground cue. |
| Summer `summer_terrain` | 3 | Even a parent with a declared particle limit of zero can start seeds, motes and a screen layer. |
| Jungle `econ_dynamic_rain` | 5 | The parent has a declared maximum of 2,000. A specific broken aqueduct calls for a local runoff. |
| `econ_weather_pestilence` | 7 | Brings fog, ash, blood rain, bats and insects together. For a single gate choose only the relevant moving subject. |
| `econ_weather_ash` | 4 | Includes smoke. Preserve the visibility of the next fork under both sun and shadow. |
| `econ_weather_aurora` | 2 | Includes a screen layer. A moving star material beneath an island preserves parallax and does not tint the HUD. |
| `map_riverflow_waterfall_top_splash` | 4 | One source can support multiple visible layers. Prioritise falls visible from a decision point. |

The item definitions also carry unrelated overrides. For example, Winter contains 29 NPC material overrides, and Reef includes pause and death colour corrections. Choose individual installed models, materials and local effects. Copying an entire cosmetic into a custom game would change unrelated presentation.

## Reproduce the inventory

The [research tool](../tools/terrain_catalog.py) uses Source 2 Viewer CLI 21.2.7894. Set `DOTA_GAME` to the installed `game/dota` folder for a nonstandard Steam library. Run from the repository root.

```bash
.venv/bin/python addons/lotus_ascent/tools/terrain_catalog.py
cd .cache/lotus_ascent/terrain-catalog
rg 'mod_radiant_(cavern_riverbed|reef_path)' materials.tsv
rg 'ambient_creatures.*(axolotl|jelly|seahorse)' entities.tsv
jq '.particles["maps/reef_assets/particles/reef_terrain.vpcf"]' catalog.json
```

The tool reads package metadata and decodes only the needed resource blocks. It writes the following local research files and discards temporary VPK extracts. Nothing in the game reads these files.

- [catalog.json](../../../.cache/lotus_ascent/terrain-catalog/catalog.json) records the source version, cosmetics with repeated modifiers preserved, world references, entity groups, texture inputs, model names and effect settings. The scan read 72,933 default-lump entries across the 14 full maps plus 2,298 entries across the 16 previews. The seven dedicated `maps/*_assets/` folders containing models supply 490 model paths. Shared trees, monuments and wildlife also appear outside those folders.
- [materials.tsv](../../../.cache/lotus_ascent/terrain-catalog/materials.tsv) lists 687 materials under `materials/blends/`, `materials/water/` and `maps/*_assets/`. These include 304 `multiblend` materials and 66 `water_dota` materials. The colour columns follow the numeric compiled slot. The JSON retains complete texture paths, including normals and masks.
- [entities.tsv](../../../.cache/lotus_ascent/terrain-catalog/entities.tsv) groups the default-lump references found in the shared VPK by package, class, resource and default clip. The particle section in the JSON decodes 463 descriptors under the map asset directories and the rain, winter and world environmental FX folders. Child references outside these folders remain visible as paths. Missing fields mean the compiled data omitted a value.
