# Twin Moon

The two paths belonged to a single mountain. At the bottom a curved ridge still connects broad, planted shelves. Higher up the western edge gives way to veins of blue rock. Whole pieces of the ridge now hang below the road. Only the small shrine at 12C can carry a traveler from one side to the other. On the far side the upper islands grow together again, until three paths reach a palace above the star field.

## Walking the two arms

| District | Geography | Consequence |
| --- | --- | --- |
| Stargazer’s Terrace | Journey moss, pines, stone lanterns and ivy at the edges of broad hanging gardens | 01A commits west, 01C east. 01B leaves that choice until the next step. |
| Prism Isles | The terraces break into smaller cliffs. Cold Cavern stone, geodes and detached rocks appear over a deep blue sky. | Approaching through 11B or 11C preserves the crossing. 12C is flanked by two stone sentinels. |
| Twin Moon Sanctum | Separated galleries of Colosseum paving, broken columns and maple courts | From 12C, choose 13B for the west or 13C for the east. Bypassing the shrine keeps the original side. |
| Gate of Heaven | The sky warms toward the high Crownfall palace, with TI10 gardens and golden birch at the last three approaches. | The west finishes at 24A. The east offers 24B and 24C. Both arms meet at the dragon. |

The [graph](../data/topology/astral.json) and [survey](../data/astral.toml) name each landing in west-to-east order. Removing 12C disconnects the two groups of ordinary sites between tiers 02 and 24. A traveler may return to the same side through the exchange. No ordinary stop is mandatory. The [comparative atlas](four-routes.md) counts routes that actually change sides.

## Building the islands

[The mountain builder](../scripts/astral.py) groups the surveyed seats into continuous shelves by row. For example, `212` at tier 12 means a two-stop garden, the isolated exchange and another two-stop garden. A group can look across a common terrace but movement always follows the explicit ascending roads. The generator rejects a row whose shelf widths no longer cover the graph. The visible terrain follows the landing heights, with a separate worn lip, tiled surface and cliff texture. A hidden toolsclip grade keeps the native camera above the gaps.

[The common trail builder](../scripts/paths.py) follows each bend from one pedestal to the next. The dark blue underside narrows where the rock has fractured away. The centre of the trail changes from Journey garden stone through Colosseum mosaic to TI10 paving. Small brass chevrons indicate the direction of travel. Vines occupy sheltered gaps between routes. The model positions come from the same route as the walking surface. All geometry is compiled ahead of play.

Source 2 Viewer supplied model bounds and material information from the local Dota installation. The palace entry uses the combined Crownfall model once, at the end of the climb. Its base extends substantially below the floor, so the floor is the placement reference. The gate at 12C is a single local animation. Its appearance has no teleport logic. The visible sky has a fullbright receiver and a separate scrolling Dark Moon star texture. Daylight still shades the actual buildings and vegetation.

The [official terrain study](terrain-study.md) explains the blend layers. [Tavern's terrain notes](../../outworld_tavern/docs/ARCADE_TERRAIN.md) informed separation of the visible island from its camera surface. The [gallery](../../../.cache/lotus_ascent/mountains/photos.html#process) documents the live route. The first prototype had bridge shadows on the star field and a repeated faceted pedestal. This version uses a separate sky layer and carved native inlays.
