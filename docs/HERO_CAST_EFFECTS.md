# Hero spell particle audit

This audit summarizes control points, emitters and stop operators for scripted casts, summoned units and projectiles across [the overhaul sources](../src/vscripts/units/abilities/) and the live [spell resolver](../scripts/roster/ability_pfx_overrides.py). Use the particle path to find current callers and generated lookups in `src/vscripts/data/cosmetic_vfx_generated.ts`.

## Reading the inventory

The study followed `m_ChildRef` recursively through the selected overrides using [Source 2 Viewer](https://github.com/ValveResourceFormat/ValveResourceFormat). Optional decompilations live under `research/hud2026/` in `design/retail/particles`, `vfx/variants/particles`, `vfx/io/particles` and `vfx/cast/particles`. Custom systems come from the addon's `content/particles`.

Each graph count includes the root. Graphs overlap, a parent can stop a child, and a child can write a control point (CP) internally. Snapfire's shotgun writes CP3 itself. Phoenix's TI10 launch uses CP1 as a velocity. Use the consumer’s graph to decide which inputs the caller must supply.

## Bindings by ability

| Ability or family | Source evidence and binding |
|---|---|
| Dark Willow, Bedlam | The thinker moves the equipped Jex model and uses the selected movement animation. The Immortal suppresses the default ambient. Tracking bolts use the equipped projectile and its impact endcap. |
| Mirana, Solar Eclipse | A hidden visual modifier shows the selected Moonlight recipient for the shield's duration. An equipped Mask of Metira supplies its status shader through the named economy key `MoonlightShadowStatusEffect`. |
| Meepo, Earthbind | `meepo_2022_earthbind_crimson.vpcf:70` emits continuously. Its model child writes CP1–5 and uses endcap decay. The clone and Poof roots own the net through the rooted modifier. Purge can stop it and start deflation. |
| Morphling and Phantom Lancer | Both Morph cleanses follow the body for 0.5 seconds. `morphling_replicate_b.vpcf:101` samples the original at CP1 while CP0 follows the copy. `phantom_lancer_fall20_immortal_spawn.vpcf:65` samples the new lancer at CP1. Its rope and sparks converge at CP2 on that lancer. |
| Arc Warden, Brewmaster, Dazzle, Elder Titan, Ember Spirit, Puck and Witch Doctor | The unit in an origin-follow call supplies CP0. The effects belong to the double, brewling, projected soul, ward, buffed unit or chained victim. Flux links the double to its victim. `dazzle_shadow_wave_impact.vpcf:36,91` locks to bones and samples a model at CP1. Each impact receives a victim there. |
| Doom, Clinkz and Night Stalker | Devour, Death Pact and Hunter use a victim model at CP0. The beneficiary follows at CP1. Doom's TI8 `devour_embers_c` attracts to CP4 and Hunter's blood stream to CP2. Empty casts retain their ground origin. Doom's personal aura receives the cast radius in CP1. |
| Undying, Soul Rip | `fall20_undying_soul_rip_damage_rope02.vpcf:54` runs from CP1 to CP0. The impact core samples CP0. The enemy receives that end and the elevated source supplies CP1 and CP2. |
| Lifestealer, Lone Druid and Ursa | Open Wounds blood, Spirit Bear spawn and cub Overpower sample their respective bodies. The timed Spirit Bear echoes eligible owner casts from its own position. Infest moves from launch point to landing point. Gold emergence uses the burst location for the local noise field. |
| Bex | `bex_howling_mass_aura_dark_ground.vpcf:148–155` reads radius at CP2.x. The summon carries the ground aura. `bex_howling_mass_damage_flash.vpcf:122–125` multiplies CP1.x by ten for particle count. The hit supplies unit intensity. Shriek binds CP2–5 to the [rolling model’s four heads](temporary-effects-and-polling.md#rolling-and-ground-contact) when visible and otherwise to the caster. CP1.z uses the ring’s 0.75 velocity factor and 2.48-second lifetime. |
| Timbersaw, Shadow Demon, Nyx, Bounty Hunter and Enigma | Gold Chakram, Shadow Poison, Vendetta blood, Jinada coins and Demonic Conversion receive actual struck units. The first Eidolon carries the conversion puff on an empty cast. Multi-hit bursts use the existing impact budget where appropriate. |
| Wraith King, Weaver and Drow (historical bindings) | The Arcana slow's looping body glow receives a slowed enemy and the scaled slow lifetime. Time Lapse uses the visible beneficiary at CP2 for its model children. Marksmanship follows that beneficiary too. |
| Anti-Mage, Slardar and Vengeful Spirit | Counter reads CP1.x as radius and CP1.y as a speed multiplier. Slardar's puddle takes radius at CP1 and lifetime at CP2. 回潮碎击, 侵蚀雾霭 and Shard Crush puddles bind `slardar_water_puddle.vpcf` CP1 to `(puddle_radius, 1, 1)` (including Scepter bonus) and CP2.x to `puddle_duration`. Vengeful's Arcana missile has internal movement with a CP2.x speed cap. The visual lifetime covers the full 900-unit range at 1,500 units per second plus a short tail. |
| Winter Wyvern and Spirit Breaker | The Curse parent already launches the drop child. Keep the zone stationary and the victim buff separate. Nether Strike end smoke samples the caster on physical arrivals. Projected casts keep the destination point. |
| Venomancer | The 2022 Immortal Nova has a fixed lead-in and propagation speed. A single `veno_2022_immortal_poison_nova_cast_flash.vpcf` marks the cast origin. The existing CP1-driven wave keeps its damage radius and timing. |

## Native casts with wrapper particles

Four selected zero-particle systems include the original spell as a child. Putting the unchanged wrapper at the original path would call itself. The [override generator](../scripts/roster/ability_pfx_overrides.py) retains the original operators and replaces the wrapper's reference to that original with its children in order. It merges the external resource references, omits the self-reference and preserves existing retail resource identifiers. Both the script and the engine use the resulting original path.

| Retail parent | Added children and inputs |
|---|---|
| `brewmaster_thunder_clap_elixir` | Adds two flame systems and a splash to the original Clap. |
| `morphling_adaptive_strike_ethereal` | Adds eight Ethereal Strike systems and carries over the wrapper's `C_OP_SetCPOrientationToPointAtCP` before emission. |
| `phantom_assassin_crit_arcana_swoop` and `phantom_assassin_crit_mechanical_arcana_swoop` | Each adds the same `phantom_assassin_crit_arcana_swoop_r` child to its own impact. The scripted wingman payoff selects the mechanical graph for siege models and buildings. The mechanical root emits `models/particle/good_siege_parts.vmdl`. The regular hit keeps its own impact and low-violence alternative. |

The other two recursive candidates have different structures. Huskar's wrapper contains only the original Life Break cast. Ursa's head system has its own emitters and model renderer. The scripted socket effects on the equipped cub remain separate.

## Scope of the source study

This was a static source review. Reachability includes optional and endcap children. The inventory predates the [scripted loadout resolver](ABILITY_COSMETICS.md#how-scripted-casts-use-a-new-demo-loadout). It excludes native C++ casts with no script path and does not establish texture, model, shader or live attachment availability. No in-game rendering or performance measurements are implied.
