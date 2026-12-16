# Lotus Ascent

Climb four mountains in a single-player campaign, or pick one for a short trip. A full run takes 104 forward blinks and clears 104 encounters. Each climb takes 26 blinks from the ferry at Z 256 to the throne at Z 7,872. After 24 ordinary encounters, you face the Act Boss and then your Mirror. Each mountain has its own survey, connected paths, landmarks, lighting and [journal art](docs/illustrations.md).

| Map argument | Mountain | Route | Complete paths |
| --- | --- | --- | ---: |
| `lotus_ascent` | [Lotus Ascent · Natural](docs/route-topology.md) | Switchback 24 winds from the carp pools to the snow line. Traverse the mountain in two or three steps. | 8,221 |
| `lotus_infernal` | [Mount Cineris · Infernal](docs/infernal.md) | Three mandatory gates divide the volcanic climb into four independent choices of approach. | 43,680 |
| `lotus_astral` | [Twin Moon · Astral](docs/astral.md) | Two observatory chains share a single optional transfer at 12C. | 123,093 |
| `lotus_abyss` | [Drowned Stair · Underwater](docs/abyss.md) | Wide reefs feed paired channels, then spread out again. Four interior junctions offer three exits. | 272,484 |

[Interactive diagrams](../../.cache/lotus_ascent/mountains/index.html) · [Route analysis](docs/four-routes.md) · [Terrain study](docs/terrain-study.md) · [Installed cosmetic catalogue](docs/terrain-catalog.md) · [In-game gallery](../../.cache/lotus_ascent/mountains/photos.html) · [Live profiles and campaign recommendation](docs/performance.md)

From the repository root, use the [toolkit setup](../../README.md#setup-and-build) and run these commands in sequence.

```bash
./arcade build lotus_ascent --vis
./arcade play --addon lotus_ascent --map lotus_caravan --launch-mode direct --runtime proton --renderer dx11 --no-build
```

The default map is the four-act campaign. Substitute any map from the table for a standalone climb. The launcher defaults to direct launch and English for this addon. Omit `--no-build` for quick iteration. To regenerate the four-way interactive diagrams and the numerical report, run `.venv/bin/python addons/lotus_ascent/tools/mountain_atlas.py`. The HTML is self-contained.

[Download the local review bundle](../../.cache/lotus_ascent/Lotus-Ascent-review.zip) for the diagrams, gallery, performance tables and captured intervals. The bundle and live session files are local research artifacts. The source and measured conclusions are tracked in Git.

## Play the campaign

Choose from 107 [Commanders](data/units/commanders.jsonl) across four attributes. Search by name or CM ID. Juggernaut starts highlighted. Select a portrait, review the five starting abilities, then choose a preset or spend points on base stats and growth. Press **Climb** to lock the build. The same Commander travels through all four acts.

Hover a skill in the picker for its English tooltip. Gold highlights when an effect triggers, jade highlights what it does, and coral marks a cost or limit.

Open **Legends** in the chart header to see the [map, reward and Commander stat symbols](docs/route-icons.md). The jade **?** marks an event. Click your Commander to see the corresponding icons and numbers on the lower-left card. The [temporary combat stats specification](docs/temporary-stats.md) documents the locked 1× numeric scale, zero-polling temporary attribute ledger and implemented hero/item restorations.

Dota's portrait, ability bar, health, mana and inventory appear at the bottom center. Hover a skill or item there to inspect it. The Commander card fits to the left of the native bar. Casting stays disabled on the mountain.

Open **Events** for the [40 proposed courier stories](docs/courier-events.md). Hover over a portrait to see the host, reward symbols and both choices. Click to keep that story selected. This is a read-only guide. The letters A and B label the offers.

Select **Items** to browse the equipment guide. Hover to preview an item and click to keep it selected. The guide uses your current Item Potency. Jade numbers show which values it changes. Previewing an item costs nothing and leaves your build unchanged.

| Category | Destination | Entries |
| --- | --- | ---: |
| TP Neutral | Passive only, slot 15 | 46 |
| Neutral | Active only, slot 16 | 31 |
| Gear | 75 physical items for six regular slots and three active backpack slots, plus five permanent blessings | 80 |
| Boss relics | Separate passive rack | 17 |

The [gameplay fork](docs/commander-port.md) includes the universal backpack rule. All three backpack slots contribute stats and support active items without a swap delay. The mountain remains a travel preview. It blocks ability and item casts to keep movement on the approved edges.

The route follows Lotus Ascent → Mount Cineris → Twin Moon → Drowned Stair. At each of the first three summits, press **Next** below the journal. **Restart** resets this mountain. At the final temple **New run** returns to the first mountain. Leaving the session ends the run.

To change the order, list all four maps exactly once in [residency.toml](data/residency.toml), then run `./arcade build lotus_ascent --vis`. The landscape stays in the same four corridors regardless of order. An act switch moves the cast and replaces the previous act's effects, local lights and living scenery. See the [live performance report](docs/performance.md) for measurements and optional comparison maps.

## Choose a path

- **Left-click a figure** to pin its preview in the lower left. Click it again or use **Find hero** to unpin. Hover a chart pin or route button for a temporary preview. Moving away restores the pinned figure, or the current unit by default.
- **Right-click a lit stop** or choose a path in the upper right to blink forward. Each button shows a direction and the destination's chart icon. The lower-left card shows the shared UID, encounter type, name and possible rewards. On a courier card the icon before the divider identifies the event. Only the top-left chart displays landing coordinates.
- **Enemy introductions** show both idle models over one of [16 district paintings](docs/encounters.md) for two seconds. Left-click or right-click to skip and stay at the same stop. Couriers appear directly on the trail.
- **Leaving an encounter clears it** through the Act Boss. The hero and live figure share the pedestal until you depart. Then the counter advances and the marker takes the center.
- **Face your Mirror once per act.** From the boss pedestal, right-click the throne landing or summit landmark, or press the last route button. This clears the boss and starts the Mirror introduction. When it ends or you skip it, your reflection freezes beside you and the journal shows all 26 clears.
- Click any pin on the left chart to look around without moving. Pan with the normal camera controls. **Find hero** returns to the current fork.
- Use **Restart** twice to reset mid-route. At the summit, one click restarts. Completed markers stay visible until you restart, change acts or leave the session.

| Stop | Chart | Before clearing | After clearing |
| --- | --- | --- | --- |
| Creep | Horned mask | Crystal Soldier | Open treasure chest |
| Mega Creep | Horned mask + ember Mega badge | Crystal Vanguard | Open treasure chest |
| Neutral | Paw | Mud Golem | Open treasure chest |
| Mega Neutral | Paw + ember Mega badge | Ancient Granite Golem | Open treasure chest |
| Hero-Creep | Helmet | Idle hero model | Matching stone effigy |
| Courier event | Circled question mark | Flying courier | Ground courier |
| Act Boss | Red skull | Black Dragon | Dragon statue |
| Mirror | Two figures | Selected Commander's outfit at the throne | Frozen silhouette |

The models are display props. Previewing a figure uses the local journey state without spawning a unit, sending a selection request to the server or polling the cursor. The reward and event icons are previews. Combat, loot, event dialogue and saved progression remain in design review. The game holds daylight and disables fog of war for the whole map.

Every act previews all [combat reward packages](docs/courier-plan.md#combat-encounters) across six base map icons plus the shared **Mega** modifier. Hover over the first three tiers of Natural to see Creep (`C`, Crystal Base Twin-Heart Last-Hit & 100%-HP Deny), Mega Creep (`C+`, Crystal Mega Twin-Heart Last-Hit & 100%-HP Deny — no timer, unrestricted abilities, failing grants **no rewards** rather than game over), Neutral, Mega Neutral, Hero-Creep and Courier. The boss and Mirror occupy the last two tiers. [Visit assignments](data/encounters/visits.toml) can change without rebuilding terrain. Legacy Creep/Elite-Creep combat kits (`ED*`/`EC*`, 72 abilities, 37 modifiers) have been purged and archived in [orphan-creep-abilities.html](docs/orphan-creep-abilities.html); all non-Crystal lane-creep cosmetics are reclassified to Neutral encounters ([neutral-encounters.html](docs/neutral-encounters.html) · [unique-creature-models.html](docs/unique-creature-models.html)). The [40 courier stories](docs/courier-events.md) remain proposals.

## Change an appearance with skinchanger

The [route roster](data/units/roster.json) and [Commander roster](data/units/commanders.jsonl) assign one key per template. Every copy uses that key in every act. For instance, Boxhound on the first tier and Boxhound at the summit both use **#E**. A route coordinate such as `03C` only locates a pedestal. Changing a model applies to all appearances of its template. Per-landing facing, growth and height remain independent.

| Key | Default | Appearance source |
| --- | --- | --- |
| #CM021 | Juggernaut | Matching Hero Demo outfit. The old #P command still works. |
| Other #CM IDs | Selected Commander | Matching Hero Demo outfit. Mirrors follow the same ID. |
| #C | Crystal Soldier | `[figures.C]` in `data/encounters/visits.toml` (Crystal Base) |
| #L | Crystal Vanguard | `[figures.L]` in `data/encounters/visits.toml` (Crystal Mega) |
| #N | Mud Golem | Explicit Hero Demo assignment |
| #NM | Ancient Granite Golem | `[figures.NM]` in `data/encounters/visits.toml` |
| #H | Muerta | Matching or explicitly assigned Hero Demo outfit |
| #B | Black Dragon | Explicit Hero Demo assignment |
| #E | Slobbering Strong Boxhound | Demo Courier |

### Capture a courier

With Dota closed, run this from the repository root. You can pick by appearance without looking up an item ID.

```bash
./arcade skinchanger --addon lotus_ascent -m courier
```

1. In **Armory → World → Couriers**, open the courier’s **ⓘ** details and click **Demo Courier**. Either Demo or Full Map works.
2. Wait for the courier to spawn on the playable map. The terminal prints its English name. Browsing the Armory, hovering a tile and viewing the 3D model leave the session unchanged.
3. To try several, leave the demo and use **Demo Courier** on each one. Quit Dota when done. A single match applies to **#E** automatically. With several choices, select a numbered name in the terminal or enter `q` to cancel.
4. The logger saves the session under `save_data/`, updates the flying and ground models, and rebuilds Lotus without recompiling terrain. To see the result, run `./arcade play --addon lotus_ascent --launch-mode direct --runtime proton --renderer dx11 --no-build`.

The same capture works with Tavern’s pair syntax. To keep a named session, run `./arcade skinchanger --addon lotus_ascent -m pair -o save_data/couriers.jsonl --uids E`. A named file is replaced on capture unless you add `--append`. Reopen it later with `./arcade skinchanger --addon lotus_ascent -m courier -o save_data/couriers.jsonl --apply-only`. Use a separate output file for a fresh session. Interrupting the logger skips automatic application.

The direct launcher uses Bubblewrap (`bwrap`) to mount a private, read-only copy of Hero Demo’s entry script in that process. The [spawn listener](../../src/arcade_linux/lua/demo_courier.lua) reads player zero’s first courier in each demo, then detaches. Steam’s installed script stays intact. The logger resolves the spawned model against the installed Radiant courier definitions. Shared models can prompt for a name. Model-specific styles are carried over, while color-only variations, gems and extra particle effects may differ. The default donkey is skipped unless you add `--include-stock`. Courier capture needs direct launch. Steam and `--no-launch` sessions only support hero wearables.

The [40 courier candidates](docs/courier-events.md) have [event and reward icons](data/units/courier_previews.json). Other compatible couriers use the generic courier icon. E01–E40 identify stories and are independent of **#E**. A known definition can still be applied directly with `./arcade skinchanger --addon lotus_ascent -m courier --uids E --item-def 12994`.

Local examples show [Billingsley’s Demo Courier button](../../.cache/lotus_ascent/screens/owl-demo.png), [his spawn on Full Map](../../.cache/lotus_ascent/screens/owl-spawned.png) and Honey Heist Baby Roshan in Lotus [before a blink](../../.cache/lotus_ascent/screens/courier-honey-pinned.png) and [after departure](../../.cache/lotus_ascent/screens/courier-honey-ground.png).

Restore the default Boxhound with `./arcade skinchanger --addon lotus_ascent -m reset --uids E`. The override file is `data/units/appearances.json`. Reset affects only the specified templates. Omit the hash on the command line or quote it as `'#E'` so the shell does not treat it as a comment.

### Capture a hero

Use `./arcade skinchanger --addon lotus_ascent -m pair -o save_data/session.jsonl --uids CM021` for Juggernaut. Use the ID shown in the picker for another Commander. The outfit applies to that CM, its Mirror and both introductions. Kez uses CM022. For Muerta, choose CM048 for the playable Commander or H for the Hero-Creep. Auto mode requires an unambiguous match. For mixed captures use pair mode with one UID per row and `-` to skip a row. To restore a Commander, use `./arcade skinchanger --addon lotus_ascent -m reset --uids CM021`.

## How Natural is built

The playable terrain is a fixed map with a hand-authored layout. Every landing is placed by ID. The survey sets the rise, width, bends, waterways and bridge approaches. Art direction for individual forks lives in [relief.py](scripts/relief.py) and [gardens.py](scripts/gardens.py). The map builder interpolates the ground between control points, drapes worn stone trails over the grade, fills in small vegetation and writes the Hammer VMAP. Regeneration replaces direct edits to the generated VMAP.

The graph and its [interactive atlas](../../.cache/lotus_ascent/switchbacks/index.html) use the same [graph reader](tools/route_graph.py) as the map. A node ID such as `09F` means the sixth landing from the west on tier nine. Only the destinations in its `to` array are reachable. The chart and the VScript catalog receive the same ordered destinations. All terrain, native model placements and the chart layout are prepared at build time. The server handles forward blinks, the current trail, figure swaps and restarts.

| Section | Landmarks and decisions |
| --- | --- |
| 01–06 · Lotus Ferry | A fork above the lotus pools, carved fish by the first gorge, then a long diagonal from 04A to 07D. |
| 07–12 · Pine Ridge | Two pine ridges separated by a stream. The branch at 05B stays divided until the bell terrace at 12B. The pass at 11D offers a short westbound traverse to 13A. |
| 13–18 · Maple Pool | A sheltered maple inlet and staggered stone bridges. Choose a side of the upper gorge at 15B. The arms cannot rejoin before 22C. |
| 19–24 · Frostcrown | An exposed western camp at 20A and blue braziers along the final switchback from 21D to 24A. Three bridges converge below the dragon. |
| B and T | A wide boss pedestal, a final climb to the throne, twin springs and a snow ridge behind the court. |

### Editing the mountain

Keep the approved [topology](data/topology/switchback24.json) fixed when refining the terrain. [route.toml](data/route.toml) has one `[[terrace]]` per tier, including S, B and T. All coordinates and lengths are in Dota world units.

| Setting | Meaning |
| --- | --- |
| `y`, `z` | North coordinate and reference height. Adjacent tiers are 520–740 units apart. Keep Y within ±10,112, start at Z 256 and stay at or below Z 8,704. |
| `sites` | Keyed by node ID. Each array gives absolute X (±1,632), Y offset (±48), added height (0–160) and the horizontal bow of outgoing roads (±64). Positive X points east. Keep adjacent seats at least 414 units apart along X. |
| `west`, `east` | Distance from the outer seat to the bank (240–720), from the bank to the stream axis (130–365) and opposite ridge relief (300–1,120). |
| `spill` | Absolute north coordinate of the waterfall lip and the 60–160 unit run down to the toe. Keep the lip 220–610 units north of its terrace, at least 120 short of the next. Keep the toe at least 160 north of the lower terrace. Omit at T. |
| `crossing`, `decks` | Use `cut` to retain the slope beneath the path. The earlier `timber` and `viaduct` survey tags both mark an excavated crossing. Optional `decks` limits the cut to one contiguous group of source IDs. All links share the continuous trail surface. |
| `encounter_seed` | A nonempty string, currently `lotus-A`. Rebuild with `lotus-B` to use the second example from the atlas. This changes live figure types and pedestal inlays while keeping ground and routes fixed. Restarting a run repeats the compiled arrangement. |
| `model_growth_pct` | Additional height of live ordinary figures by the last fork, from 0 to 40 percent. Set to 0 for constant scale. The traveler, boss and cleared markers retain their own sizes. |

Each link must climb 1–512 units. The generator rejects missing or crossing connections, uneven pedestal foundations, short climbs, invalid landmark sites and reversals of the four highlighted traverses. The [model pairs](data/figures.toml) define each idle, scale, lift and facing. The camera uses Dota's native distance with a 48° pitch. Lighting and weather are local to the addon.

Run `./arcade build lotus_ascent --vis` after edits to the mountain, topology or encounters to include Source 2 visibility data. The shorter `./arcade build lotus_ascent` skips that stage for quick iteration. HUD and script edits on an already built map can use `./arcade build lotus_ascent --skip-maps`. To regenerate the independent route atlas, run `.venv/bin/python addons/lotus_ascent/tools/route_atlas.py` from the repository root.

| Source | Responsibility |
| --- | --- |
| [build_route.py](scripts/build_route.py) | Validates the route, emits the shared catalog and reads [font tokens](data/ui/hud_fontsizes.kv) |
| [chart.py](scripts/chart.py) | Projects the landings onto the fixed Panorama buttons and roads |
| [relief.py](scripts/relief.py) | Positions the four inland channels, shelves, projecting rock and rear snow ridges |
| [landscape.py](scripts/landscape.py) | Builds the VMAP, terraces, cliff blends, snow line, encounter figures and lighting |
| [watershed.py](scripts/watershed.py) | Fits water, currents and whitewater to the pools and drops between terraces |
| [stonework.py](scripts/stonework.py) | Checks branch intersections and shapes the recessed pedestals |
| [paths.py](scripts/paths.py), [surfaces.py](scripts/surfaces.py) | Create curved rock spines with a separate native material palette for each mountain and height band |
| [gardens.py](scripts/gardens.py) | Places the pines, shoreline effects, seasonal wildlife, twin falls, braziers and throne |
| [environment.ts](src/vscripts/environment.ts) | Starts and retires local lights, animated scenery and particles on entry to each act |
| [addon_game_mode.ts](src/vscripts/addon_game_mode.ts) | Controls the hero, validates each choice, swaps the models and publishes progress |
| [lotus.ts](src/panorama/lotus.ts), [layout](src/panorama/lotus.xml.in), [styles](content/panorama/styles/custom_game/lotus.css) | Handle the camera, picking, chart and route controls |

The map uses the repository's DMX writer, geometry helpers and matte marble. The installed game supplies the model, terrain and icon references. The 7.42 Radiant and winter world meshes in `research/unpacked/official_dota2_742_maps/` informed the blend weights, gravel banks, rock tints and regional lighting. The generator creates its own terrain and uses the installed Radiant path, cliff and riverbed materials. Other references include Journey wildlife and Custom Hero Clash’s pines and waterfall effects. Source 2 Viewer supplied model bounds, bodygroups, animation names and material data. These extracts are unnecessary for rebuilding the demo.

## Illustration

The built-in imagegen tool created [the HUD landscape](content/panorama/images/custom_game/lotus_ascent/summit.png) from this prompt.

> Paint a wide 2:1 full-bleed landscape illustration for an original fantasy adventure game's chapter header. East Asian ink and gouache painting with articulate brush silhouettes, atmospheric layers of staggered tall stone spires with wind-shaped pines, a pale gold sun and a tiny roofed shrine on the upper right summit. A graceful footbridge with glowing lanterns crosses a serene turquoise river. One luminous coral lotus in the lower right foreground, a few flecks of gold. Frame the scene in very dark teal. Keep the left third dark, quiet and spacious for a later title overlay. Bold shapes that read at small size. No people, characters, text, letters, logos, UI, borders, seal or watermark.

The built-in imagegen tool also created [the winter chapter header](content/panorama/images/custom_game/lotus_ascent/glacier.png) with the first illustration as a style reference and this prompt.

> Paint a new original winter chapter header in the same East Asian ink and gouache painting style, bold brush silhouettes and atmospheric depth as the reference. Wide 2:1 full-bleed landscape, an epic wintry mountain vista. Dramatic dark indigo stone spires tipped with ice, a winding torch-lit stone stair on a snowy razor ridge leading to a distant black temple throne on the upper right summit among icy mountain peaks. A luminous chilly turquoise aurora and a pale gold moon, a distant black winged dragon in clear silhouette crossing the sky. A few orange torch flames gleam against the blue snow. Keep the left third clean, quiet and deep navy for a later title overlay. Simple bold silhouettes legible at 300 by 150 pixels. No people, heroes, recognizable characters, letters, text, seals, UI, borders, frame or watermark. Replace the entire summer composition with the frozen ridge, without flowers, river, bridge, or green foliage.
