# Three hostile encounter stages

All three stages ship in the standalone `stamina_lab` host. Each has a separate navigation island and enclosure. Units stay inside their stage. You can pan past its borders during preparation and combat without changing the encounter. Click the active tab to return to the action. Choosing a different tab discards that attempt and opens the destination in preparation. The native lower HUD and native minimap remain usable.

| Stage | Local walkable envelope | World centre X | Encounter |
|---|---:|---:|---|
| [演武场](../references/live/stages/duel.jpg) | 2,048 × 1,536 | 0 | Existing duel, calibration and practice modes |
| [双城堡垒](../references/live/stages/fortress.jpg) | 3,200 × 2,176 | +6,912 | Timed assault against two hostile garrisons |
| [兽巢](../references/live/highlands/camps.jpg) | 4,096 × 3,584 | −6,912 | Timed survival on the joined highlands |

The court keeps its full [south bridge view](../references/live/stages/bridge.jpg). Its ordinary fights end when one combatant dies. Infinite HP remains a practice setting. The prototype reports defeat within the current attempt so the other stages stay accessible. Campaign loss and encounter selection belong to a future integration. No Lotus Ascent content or runtime was changed.

## Fortress

The footprint is 2.21 times that of the court before obstacles. 青锋 starts in the low road at Z 128. Four ramps climb 128 units over a 384-unit run. The two high grounds differ by 128 units along Y. Their northern crossing lets a survivor change sides without descending. Two flywheels split the low approach. The [southern water channel](../references/live/stages/fortress-south.jpg), watch lights and pipework are scenery outside the navigation clips.

[天辉](../references/live/stages/radiant.jpg) and [夜魇](../references/live/stages/dire.jpg) each have a working tower, a destructible barracks and one mechanical heart. Both garrisons fight the Commander. Starting an assault commits a single private 50/50 draw from a server-side stream. Looking around in preparation never advances it. The HUD receives visible objective progress only. Players cannot distinguish the two outcomes by comparing HP, defenders, protection or ambient effects.

- Choose **进攻天辉** or **进攻夜魇** to start the clock and attack that side's tower. Destroying the tower makes its own heart vulnerable. Automatic orders advance to the heart.
- A manual attack, move, stop or hold cancels the planned advance. Click either remaining route to resume automatic targeting. Right-click a barracks to stop its future waves. Its current soldiers keep fighting.
- Each surviving barracks sends two melee guards and an archer every six seconds, including the first group at the start. Each side supports ten living soldiers. The buildings use custom NPC definitions so a decoy's death can never trigger native Ancient victory.
- Breaking the [decoy](../references/live/stages/decoy.jpg) leaves the clock and enemies running. Switch to the other route. The real heart ends the assault immediately. The score is `floor(max_score × half_time / (half_time + elapsed_seconds))`. The current maximum is 10,000 points and the half-score time is 30 seconds. A death yields no score.

## Lair

[Eight approaches](../data/stages.toml) surround the two [triangle camps](highlands.md). The Commander starts on the Radiant high ground. Opposing ramps descend to a broad, shallow ford. The two ponds and the river can all be crossed. Three rises, two ward cliffs and the trees split the ground routes. The edge follows the cliff, so the bounding box includes some empty space.

The first pack enters from four directions. Later groups add ranged trolls, bears and centaurs. Fresh health is set only at birth. At each escalation the server replaces the damage, movement speed and base attack interval of surviving creatures from the original unit data. Multipliers never compound. The native target order keeps a body-blocked creature pursuing the Commander.

| From second | Wave spacing in seconds | Pack size | Living cap | Damage multiplier | Speed multiplier |
|---:|---:|---:|---:|---:|---:|
| 0 | 4.0 | 4 | 12 | 1.00 | 1.00 |
| 12 | 3.2 | 5 | 16 | 1.15 | 1.10 |
| 25 | 2.8 | 6 | 20 | 1.35 | 1.20 |
| 39 | 2.3 | 7 | 24 | 1.55 | 1.35 |
| 51 | 1.8 | 8 | 28 | 1.85 | 1.50 |

A full pack can block a retreat. Move before it surrounds you or focus a ranged attacker. Only waves that spawn at least one unit advance the visible count. Damage admission closes at the server's 60-second deadline. A death before that deadline ends the attempt without a respawn.

## Integration and performance

- [Stage coordinates](../data/stages.toml) are local to each builder. [The host](../scripts/arena.py) translates geometry at bake time. Portal changes use the same positions and offsets to place the Commander. All navigation, collision and static decoration are compiled in advance. No map unloading or runtime terrain copying is involved.
- [Field data](../data/encounters.toml) selects the killable **试剑** profile. Arena settings are saved separately. The Commander keeps ordinary Guard, Perfect Deflect, Momentum, breaks and the native style 3 shield. Creeps and buildings have no Stamina and cannot produce a reciprocal Clash. No field score or reward is written to a campaign save.
- [The encounter controller](../src/vscripts/lab/fields.ts) uses wave deadlines, release and death events, plus a separate survival deadline. Forces live only on the current stage. The controller retires observers, orders, projectiles, persistent effects and visibility viewers at stage exit. In-flight projectiles are tracked by the target's existing attack listener. The six structure debris effects are released when the siege is reset.
- The [HUD](../src/panorama/lab/stages.ts) uses prebuilt panels. Its clock only updates on visible second boundaries. Hidden duel cards receive no per-hit field updates. No server timer samples unit stats. The [client camera](../src/panorama/lab/camera.ts) frames the opening, deployment, stage and route choices once. Dota handles panning across the shared world. There is no camera polling or border correction.
- The signed world grid includes the three islands and the hidden ownership pad. The [native world bounds](https://s2v.app/SchemaExplorer/dota2/server/CDOTACameraBounds) expose one min/max pair. Replacing that entity in a live session did not reliably confine free panning. A host sized to only the court also left opposing units invisible on the other islands. The shipping host covers the full set and gives both teams vision of the active encounter.

## Research and references

The [7.42 terrain changes](https://www.dota2.com/patches/7.42) motivated giving each fortress side a distinct approach while keeping travel distances comparable. Local study used the extracted `official_dota2_742_maps` reference, its Radiant and Dire ramp cheeks, the staged widening of lanes in `2821688198_dota2_aram`, and the lair entrances and grouped rooms in `2483181385_aghanims_labyrinth3`. The island designs and meshes are original. Valve models and effects are referenced by their installed paths. [Model notes](fortress-models.md) record the Source 2 Viewer findings, including the unusual Dire tower spelling. The Radiant destruction mesh references an absent alternate Dire hand material. The addon supplies a [bronze fallback](../content/materials/models/props_carnival/carnival_ancient/carnival_ancient_dire_hands.vmat) in its own content tree.

[Artwork sources and prompts](../references/texture-masters/stages.md) cover the painted floors, the stained glass and fossil sheets, and the illustrated minimap. The [fortress](../scripts/fortress.py) builds its own surfaces. The [lair](../scripts/lair_highlands.py) crops the high ground from the editable Tavern map and adds [the original skull and ribs](../scripts/lair_fossils.py), streams and cliff scenery at build time.

## Live verification on 16 December 2026

The following observations were made in the Dota window on Proton DX11. Scores use the server's unrounded elapsed time. The HUD rounds the clock to whole seconds.

| Run | Observed outcome |
|---|---|
| [6](../references/live/stages/session-6.txt) | The [Dire tower](../references/live/stages/siege.jpg) fell first. Its heart was the decoy. The timer continued until the Radiant heart fell at 47.73 seconds for 3,859 points. |
| [7](../references/live/stages/session-7.txt) | With persistent pursuit enabled, a moving Commander [survived 60 seconds](../references/live/stages/lair-result.jpg) with 20 kills. The replay [faced a larger horde](../references/live/stages/horde-press.jpg) and [ended on death](../references/live/stages/lair-fall.jpg) at 55.93 seconds with 67 kills. Choosing the real [Radiant heart first](../references/live/stages/fortress-down.jpg) won in 15.47 seconds for 6,598 points. A separate manual order took down the Dire barracks. Live switches returned to arena preparation. |
| [8](../references/live/stages/session-8.txt) | The [court duel](../references/live/stages/duel-end.jpg) ended on a kill with 31 Clashes and no unknown damage sources. The [Radiant tower](../references/live/stages/sun-siege.jpg), decoy and barracks fell on the next assault. [Destroying the Dire heart](../references/live/stages/dire-victory.jpg) won in 51.03 seconds for 3,702 points. |

Two earlier development launches stalled as the game entered play. Fighter creation, hero parking and camera selection now wait for the in-progress transition to finish. The next three launches all reached gameplay. The first of those three preceded the pursuit adjustment. This is a limited startup sample. No stress benchmark or video-settings change was performed. Stock Dota still logged unrelated panel layout and missing resource warnings.

The illustrated overview is approximate. Dota draws the live markers. Runs 6–8 predate free panning across stage borders and the [highland revision](highlands.md).
