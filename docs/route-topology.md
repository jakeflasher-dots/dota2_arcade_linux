# Lotus Ascent · Switchback 24

[Interactive route map](../../../.cache/lotus_ascent/switchbacks/index.html) · [Printable SVG](../../../.cache/lotus_ascent/switchbacks/switchback24.svg) · [Exact counts](../../../.cache/lotus_ascent/switchbacks/review.json) · [Four-mountain comparison](four-routes.md)

[Switchback 24](../data/topology/switchback24.json) is the Natural mountain. It offers **8,221 complete paths**, each with 9–16 decisions, including the first choice at the ferry. A crossing takes two or three moves. There are four places to make one.

The three-way trailhead leads to four districts of six tiers each. Of the 105 ordinary stops, 71 have one exit and 34 have two. Every itinerary passes through 24 ordinary encounters and the Black Dragon. The player clears the dragon by leaving its pedestal for the throne. The trailhead (S), dragon (B) and throne (T) bring the total to 108 landings.

## Four crossings

Read the diagram from bottom to top. Within a tier, letters run from west to east. The easternmost stop is 04E on a five-stop tier and 07D on a four-stop tier. Every edge goes up exactly one tier. Edges never cross. No step between ordinary tiers covers more than half the mountain's normalized width.

| District | Crossing | Alternative | Complete paths using the crossing |
| --- | --- | --- | ---: |
| Lotus Ferry to Pine Ridge | 04A → 05B → 06C → 07D | Stay west via 05A or change course at 05B for 06B. | 690 |
| Pine Ridge to Maple Pool | 11D → 12B → 13A | Stay east via 12C, then choose 13C or 13D. | 1,665 |
| Maple Pool | 14A → 15B → 16C → 17D | The path via 16B leads to another ridge. The two sides can meet again at tier 22. | 856 |
| Frostcrown | 21D → 22C → 23B → 24A | Take 22D to approach the dragon from the east. | 904 |

**Twelve complete routes include all four crossings.** Select *All four in one run* to trace one. Every highlighted segment uses existing edges. From 11D, choosing 12B keeps 13A available. Taking 12C gives up that option, and the two paths cannot meet before tier 16.

| District | Tiers | Stops per tier, in climbing order | Exits per tier |
| --- | --- | --- | --- |
| Lotus Ferry | 01–06 | 3 · 4 · 5 · 5 · 4 · 4 | 4 · 7 · 7 · 6 · 6 · 6 |
| Pine Ridge | 07–12 | 4 · 5 · 6 · 5 · 4 · 3 | 6 · 6 · 6 · 6 · 6 · 5 |
| Maple Pool | 13–18 | 4 · 5 · 5 · 4 · 4 · 5 | 5 · 6 · 7 · 6 · 6 · 6 |
| Frostcrown | 19–24 | 6 · 5 · 4 · 4 · 4 · 3 | 7 · 6 · 6 · 5 · 5 · 3 |

All three exits on tier 24 go to the dragon. Including the three edges leaving the trailhead and the last edge to the throne gives 143 edges. The graph format allows any tier width. A single stop creates a mandatory passage. Empty bands take no turns.

## How sparsity affects the climb

| Metric | [Legacy 20](../data/topology/legacy20.json) | [Ridge 24](../data/topology/ridge24.json) | Switchback 24 |
| --- | ---: | ---: | ---: |
| Ordinary tiers | 20 | 24 | 24 |
| Ordinary stops | 60 | 126 | 105 |
| Edges between ordinary tiers | 84 | 216 | 136 |
| Edges between consecutive ordinary tiers | 4–5 | 6–13 | 4–7 |
| Share of possible extra edges used | 71.1% | 91.9% | 36.6% |
| Crossings in at most three steps | 5 | 0 | 4 |
| Longest stretch of single-exit steps | 7 | 2 | 3 |
| Decisions per complete route, including the start | 7–19 | 16–24 | 9–16 |
| Pairs of exits separated for at least three tiers | 2 | 4 | 11 |
| Expected shared stops across two independent runs | 8.52 / 20 | 6.08 / 24 | 7.02 / 24 |
| Complete stop sequences | 7,526 | 5,071,002 | 8,221 |

Ridge 24 offers millions of sequences, yet 93 of its 100 pairs of exits can rejoin after a single tier apart. On Switchback 24, only 10 of 34 pairs can do so. The sparser plan lets a choice carry through a longer stretch of the landscape.

### Counting method

- **Edge density.** Two adjacent tiers with *m* and *n* stops require at least max(*m*, *n*) edges to cover both tiers. For noncrossing connections, sort endpoint pairs from west to east. Both indices must be nondecreasing. Each new pair advances at least one index, giving an upper bound of *m* + *n* − 1. Across the 23 ordinary gaps, the limits are 110 and 181. Switchback uses 136 edges, or 26 of the 71 possible additions.
- **Crossings.** Stop *j* on an *n*-stop tier occupies position *j* / (*n* − 1) with zero-based indexing. Place a singleton at ½. From each outer stop, follow the graph for up to three steps and count paths that advance strictly toward the opposite edge and reach it. At a fork, separation counts tiers where the two paths cannot yet meet.
- **Paths.** Let P(v) count routes from the trailhead to v, and Q(v) count routes from v to the throne. P(v) × Q(v) gives the number through v. For a fixed sequence, multiply P at the start by Q at the end. Count decisions along complete routes and limit forced stretches to moves between ordinary tiers.
- **Overlap.** Divide probability equally at each fork. At each ordinary stop square the probability of reaching it, then sum across all stops. This estimates overlap under that choice rule. The calculation uses no player data.

### Stops to review when placing rewards

All six stops on tier 09 have a single exit. The western route 18A → 19A → 20A → 21A has three consecutive forced steps. The busiest stop, 12B, lies on 4,899 paths, or 59.6% of the total. Consistently attaching a rare reward to it could draw players away from other exits. At 05B and 15B, players can commit to opposite sides for six tiers. Both are good places to show upcoming events.

## Keeping encounters independent

The graph fixes each `id` and its ordered `to` list. At build time, `encounter_seed` and the ordered IDs of each tier determine the encounter assignment. The default `lotus-A` matches Layout A in the viewer. Restarting clears the trail and markers, preserving this assignment. A future per-run randomizer could keep the graph version, seed and assignment by stop ID for reconnects. S, B and T are fixed.

Each tier cycles through a seeded permutation of creeps, heroes and courier events. The counts on any tier differ by at most one. Destinations at each fork are consecutive, so the two or three exits on this mountain always offer different types. Two distinct paths therefore differ in encounter sequence at their first split, even if they later rejoin. A four-way fork would require a fourth type to preserve that guarantee.

| Encounter layout | Most heroes | Most creeps | Most courier events | Distinct count combinations |
| --- | ---: | ---: | ---: | ---: |
| A | 12 | 16 | 17 | 122 |
| B | 16 | 14 | 12 | 120 |

Each maximum comes from a separate search. The [graph reader](../tools/route_graph.py) carries a vector of three counts forward one tier at a time, keeping a representative path and total for each vector. Layout A includes a route with one creep, six heroes and 17 courier events. Balancing each tier still allows an entire journey to favour one type. The prototype leaves these extremes available.

## Research and limits

- [Mega Crit's design interview](https://www.gamedeveloper.com/game-platforms/road-to-the-igf-mega-crit-games-i-slay-the-spire-i-) connects route planning to risks and rewards. The choices at 11D and 15B apply that principle by giving up access to another stretch of the map.
- [Dormans and Bakkes](https://research.hva.nl/files/149264/453867_Dormans_Bakkes_-_Generating_Missions_and_Spaces_for_Adaptable_Play_Experiences.pdf) distinguish mission structure from spatial design. The four traverses defined where the shelves, climbing trails and streams would go.
- [Ware and colleagues](https://www.cs.kent.edu/~jmaletic/cs63903/papers/Ware02.pdf) examine turns and intersections in path tracing. Each crossing here advances in one direction, with no false junctions.
- [Bazzaz and Cooper](https://pcgworkshop.com/archive/bazzaz2025uncertainty.pdf) compare player-selected routes with the available routes. Our counts describe the whole graph. They cannot establish which route players prefer or how often they win.
- The [local Aghanim study](../../../research/reports/06_aghanims_labyrinth3_2483181385_reference.md) and its `default_room_config.kv` illustrate how to define candidate rooms by stage. The ordering, width and connections of Switchback 24 were designed independently.

## Regenerating the atlas

Run this from the repository root.

```bash
.venv/bin/python addons/lotus_ascent/tools/route_atlas.py
```

[The publisher](../tools/route_atlas.py) writes the three plans and both encounter examples to `.cache/lotus_ascent/switchbacks/`. Open `index.html` to scout up to three tiers or trace all four crossings. The node order in each tier determines west-to-east position. Only `to` creates an edge. Update [review.toml](../data/topology/review.toml) when changing the highlighted crossings. To draw a separate graph and calculate its statistics, append `--graph INPUT.json --out OUTPUT_DIRECTORY`.

## From graph to terrain

[The mountain survey](../data/route.toml) sets position, elevation and road curvature at each landing. [The builder](../scripts/build_route.py) reads stops in graph order, placing the centre of an even-width tier between the two middle stops. The choice panel only offers exits from the current stop. The climb extends from Y −8,000 to +8,032 and rises from Z 256 to 7,872. The standalone flow texture covers ±10,240.

[Relief](../scripts/relief.py) defines the four watercourses. The routes departing 05B and 15B follow opposite ridges, leaving steep walls and streambeds between them. [Landmarks](../scripts/gardens.py) include the paired bells at 12B, a camp at 20A and blue flames marking the last westward crossing from 21D. Preserve IDs and exits when editing the [terrain survey](../README.md#editing-the-mountain).
