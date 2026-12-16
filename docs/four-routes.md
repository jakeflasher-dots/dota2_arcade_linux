# Four mountain routes

[Explore the routes](../../../.cache/lotus_ascent/mountains/index.html) · [Download all counts](../../../.cache/lotus_ascent/mountains/figures.json) · [Graph calculations](../tools/route_graph.py) · [Atlas generator](../tools/mountain_atlas.py)

Select **Explore key forks** to see where all exits from a highlighted fork can first meet. Change **Trace** to **Next three tiers** and compare which destinations each exit rules out. Then select **Most heroes** and switch between **Current encounters** and **Alternate seed**. The four charts share the same horizontal scale and line up by tier. Select any node for its actual elevation.

## One campaign, four kinds of decision

The [campaign](../data/residency.toml) starts on Lotus Ascent and continues through Mount Cineris, Twin Moon and Drowned Stair. Each act climbs from 256 to 7,872 world units. The run takes **104 forward moves**, including 96 ordinary encounters, four bosses and four Mirrors. Every route leads from the boss to the Mirror at the throne. Transfers between mountains are separate. Total uphill travel is 30,464 units. Each move follows one of at most three exits into the next tier.

| Mountain | Ordinary sites / all links | Sites per tier | Two-way / three-way forks | Complete routes | Choices | Mean choices | Mean shared tiers |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [Lotus Ascent](../data/route.toml) | 105 / 143 | 3–6 | 34 / 0 | 8,221 | 9–16 | 11.89 | 7.02 |
| [Mount Cineris](../data/infernal.toml) | 77 / 117 | 1–6 | 32 / 2 | 43,680 | 11–18 | 13.23 | 10.18 |
| [Twin Moon](../data/astral.toml) | 103 / 160 | 3–6 | 53 / 0 | 123,093 | 11–23 | 15.35 | 6.80 |
| [Drowned Stair](../data/abyss.toml) | 96 / 152 | 2–6 | 44 / 4 | 272,484 | 9–23 | 14.91 | 8.17 |

Drowned Stair has the most complete routes. Twin Moon offers the most choices on average. Lotus Ascent has the most forks that keep their exits apart for at least three tiers. These measures describe three different things a player can experience during the same length of climb.

Every act starts at a single landing. With the current independent routes the four counts multiply to **12,044,302,103,942,559,360** possible itineraries. The useful range for one run is **40–80 decisions**. Under the equal-exit model the mean is about **55.38**. These figures come from the deployed graphs. They do not predict player preferences.

### Lotus Ascent · Cross the mountain over several turns

[Switchback 24](../data/topology/switchback24.json) has 136 links between ordinary tiers. Connecting every pair on consecutive tiers would need 458. Eleven of its 34 ordinary forks keep the two exits apart for at least three tiers. At 05B and 15B that separation lasts six tiers. Look beyond the immediate encounters before choosing. Every ordinary site has a bypass, and no forced stretch lasts more than three moves.

| Direction | Traverse | Complete routes that use it |
| --- | --- | ---: |
| West to east | 04A → 05B → 06C → 07D | 690 |
| East to west | 11D → 12B → 13A | 1,665 |
| West to east | 14A → 15B → 16C → 17D | 856 |
| East to west | 21D → 22C → 23B → 24A | 904 |

A single route may use several traverses.

### Mount Cineris · Choose again at each gate

[06A, 12A and 18A](../data/topology/infernal.json) are mandatory. The four districts allow 14, 12, 10 and 26 paths respectively. Their product gives the 43,680 complete routes. Even a player committed to four forced moves after 14A can choose any of the 26 final approaches after 18A. Gatehouses at the breaks in the lava signal the next opportunity to change plans.

### Twin Moon · One chance to cross between chains

The [two island chains](../data/topology/astral.json) branch frequently. Of 53 ordinary forks, 47 can rejoin after a single intervening tier. The exceptions at 01B and 12C separate the exits for 10 and 12 tiers respectively. The two paths out of 12C can first meet at the boss.

Of 42,636 routes through 12C, 5,382 travel from 11B to 13C and 17,331 from 11C to 13B. That makes **22,713 crossings**, about 18.45% of all routes. The others through 12C return to their original side. The mid-mountain temple marks this last chance to switch sides.

### Drowned Stair · Find a way around the bottleneck

[Tiers 06, 12 and 19](../data/topology/abyss.json) each narrow to two channels. Tiers 08, 15 and 21 spread out to six sites. The forks at 03B, 06A, 14D and 19B have three exits. Every ordinary site has a bypass, yet 18B alone lies on 224,460 complete routes, about 82.38%. Compare the three exits at 14D with the four forced moves from 14C to 18B.

## How the seed changes the route

Each example uses the mountain's configured `encounter_seed`. The alternate appends `/alt`. Exits at a fork lead to different encounter types, so two routes produce different encounter sequences at the first split. Counting only the totals for creeps, heroes and courier events groups many of those sequences together.

| Seed | Distinct totals | Alternate totals | Maxima by type, creep / hero / event | Alternate maxima |
| --- | ---: | ---: | ---: | ---: |
| lotus-A | 122 | 130 | 16 / 12 / 17 | 15 / 17 / 14 |
| cineris-vespers | 142 | 153 | 13 / 18 / 15 | 15 / 16 / 17 |
| moonwake | 181 | 134 | 16 / 19 / 15 | 15 / 14 / 16 |
| mother-of-pearl | 147 | 172 | 14 / 14 / 17 | 16 / 16 / 15 |

Each maximum uses its own best path. The alternate seed lowers Twin Moon's maximum hero count from 19 to 14 and raises Lotus Ascent's from 12 to 17. When selecting a seed, inspect the extremes, the mandatory gates and both sides of the exchange. These two examples show sensitivity to the seed. A broader sample would be needed to describe typical outcomes.

## Methods and references

- **Layout.** The fixed connections are independent of coordinates, elevations and terrain, following the distinction between missions and spaces in [Dormans and Bakkes](https://research.hva.nl/p/en/research-outputs/generating-missions-and-spaces-for-adaptable-play-experiences). [Ware and colleagues](https://www.cs.kent.edu/~jmaletic/cs63903/papers/Ware02.pdf) found that line continuity and crossings affected shortest-path recognition. The maps preserve west-to-east order and disallow crossings between neighbouring tiers.
- **Routes.** Accumulate counts forward from S and backward from T. Multiply the two counts at a site to get complete routes through it. Each choice includes at least two exits. Decisions include the first choice at S, while fork counts include only ordinary sites. The longest forced stretch excludes the last moves to B and T.
- **Separation.** Advance the set of reachable destinations from each exit independently. The first nonempty intersection of all sets is the earliest possible merge. Count the intervening tiers. At a three-way fork, two exits meeting early still leave the third separate. Only a sole site on a tier is mandatory in these graphs.
- **Averages.** Give each exit an equal chance at its fork. A site with reach probability p contributes p² to the mean shared tiers of two independent runs. Sum across ordinary sites. Giving every complete route equal probability instead yields 7.72, 10.54, 7.10 and 8.91 shared tiers respectively. [Bazzaz and Cooper](https://pcgworkshop.com/archive/bazzaz2025uncertainty.pdf) studied uncertainty in 20,000 recorded runs. The entropy in this atlas uses the equal-exit model alone.
- **Regeneration.** Run `.venv/bin/python addons/lotus_ascent/tools/mountain_atlas.py` from the repository root. The generator reads all four surveys and the configured campaign order. The analysis runs when publishing the diagrams, so route counting adds no in-game work.
