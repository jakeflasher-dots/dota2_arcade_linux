# How the roster selects spell and summon visuals

Start with the item's equipped style and its hero. The same item can supply a model, a different spell, a persistent effect, a status shader or a combination of those. The [cast audit](HERO_CAST_EFFECTS.md) covers scripted cast bindings. The [ambient study](AMBIENT_COSMETICS.md) covers the separate persistent effects. The [animation study](WEARABLE_ANIMATIONS.md) explains how the props move.

For the active selection, use the [Commander](../data/units/commanders.jsonl) and [boss](../data/units/units_bosses.jsonl) loadouts with the [resolver](../scripts/roster/ability_pfx_overrides.py). It emits the native manifest at `game/particles/units/.ot_econ_pfx_manifest.json` and script lookups at `src/vscripts/data/cosmetic_vfx_generated.ts`.

## Resolving an equipped set

- Read the equipped definitions, including empty-model ability effects, and apply the selected style, material group and required Arcana level. A default piece in an equipped persona slot can change an ability. Lich's 876, 877 and 879 are examples. His Gaze status shader belongs to that persona.
- Preserve all candidate replacements for the same particle until the Arcana and Immortal combination has been resolved. This lets Phantom Assassin's TI8 dagger and Arcana select their combined projectile and debuff together. A preview-only creation is excluded from gameplay.
- Restrict global replacements to the owning hero or an explicit shared item treatment. Spirit Breaker's Charge and Sven's God's Strength have distinct status assets. Generic lifesteal, silence and illusion shaders are shared by several heroes and remain available for other users. Scripted casts can still request an equipped effect directly. The same restriction avoids replacing Sniper's Headshot for every unit because of Snapfire's Lil' Shredder.
- Bosses keep their own model, material, animation, ambient recipe and explicitly scripted effects. Their identical twins reuse those recipes.
- A summon family uses the selected `entity_model` entry. The generator expands numbered names from the installed `npc_units.txt`. Spawning a matching unit sets its current and original model. A transformation such as Lone Druid's True Form uses `hero_model_change` keyed by the original model path.

## How scripted casts use a new demo loadout

The normal skinchanger apply and rebuild flow resolves definitions and styles again. The cache key includes the actual loadout. The [generator](../scripts/roster/ability_pfx_overrides.py) and [carrier manifest](../scripts/tavern/kv_units.py) share the same selection. Both the base paths in the overhaul sources and the selected script effects enter the precache. The generated tables are available in the server and client modifier VMs.

- Use `Oh.createSpellParticle` for particle handles and `Oh.spellParticle` for tracking projectiles, modifier effects, status shaders and one-shot paths. The shared linear projectile router resolves its input. Pass the original spell path. A missing replacement keeps the original. An explicit empty replacement suppresses only that layer.
- Use `Oh.optionalSpellParticle` for keys that have no stock particle, including Axe's helmet jets and Mirana's named status shader. A shared item path can use a hero-specific lookup, as Spirit Link does for lifesteal.
- An invisible thinker never passes through the native summon's model assignment. `Oh.spawnVisualProp` gives it a nonblocking, round-tracked model. Keep the handle on the modifier, move it with the effect and release it on destruction. The generator reads spawn, idle and movement clips from each selected model. The [socket helper](../src/vscripts/modifiers/particle_bindings.ts) can use a separately dressed wearable.
- For CM056, the selected Direstone tower uses the retail 0.8 scale. The effect starts at the tower, its Soul Rip beams end on the targets, and the same item's zombie and destruction models or effects apply. The secondary Pale Mausoleum definition must not supply a different tower's ambient. The Fall 2020 variant can suppress cast and destruction layers while binding its torch effects to the model.

The two Kez rows and bosses sharing a base hero still share the native path selection. The primary Commander wins, followed by the primary boss for a boss-only hero. Simultaneous independent native effects for different outfits of the same hero would require a different mechanism.

## Boss pairs on dedicated non-Commander rigs

All 17 Act Boss pairs now use dedicated boss-only or non-colliding rigs (`0` Commander–Boss rig collisions across the roster). Pairs `EB027`–`EB034` use four dedicated boss-only heroes so their outfits, spells and animations never collide with any playable Commander.

| Boss-only hero | Boss | Assassin twin | Relevant pair effects |
|---|---|---|---|
| Largo | EB027 | EB031 | Both cast Frogstomp (`largo_frogling_flippers` hook); the leader adds Catchy Lick and the twin adds Croak of Genius (`largo_swan_song_sheet` hook). |
| Tinker | EB028 | EB032 | Both cast Laser and March of the Machines with dedicated Tinker immortal wearables and idle sequences. |
| Gyrocopter (Flying Dutchman) | EB029 | EB033 | Both cast Call Down and Homing Missile alongside Guardian Sanctuary Bubble and armor-rending waves. |
| Disruptor | EB030 | EB034 | The boss casts Static Storm and Thunder Strike; the twin casts Kinetic Field and Thunder Strike. The loadout-only `disruptor_2022_immortal_ambient.vpcf` stays excluded. |

## Loadout examples

| Case | Source observation | Decision |
|---|---|---|
| Phantom Lancer and Drow Ranger | Item 14995 replaces the stock head with a refit. Drow head 34590 maps to the full shoulder at style 0 and to the shorter refit at style 1. | Use the refitted head under Concord Reversion and the matching style 0 shoulder on Drow. |
| Arc Warden | Item 19007 references a Battle Pass 2021 ambient absent from the sampled archive. | The studied CM118 loadout uses the hero aura, TI9 shoulders and Frostivus head. |
| Morphling | The boss requests `morphling_ebb_and_flow_hero_effect`. The retail hero file calls the phases of Ebb and Flow `swell_up_duration` and `swell_down_duration`. The archive ships the hero-effect controller as `morphling_swell_hero_effect`. | Publish that controller at the requested path inside the addon and precache it. CM111, EB008 and EB021 share this alias. It preserves the half-second endcap and leaves the innate's timing and scaling to the engine. |
| Medusa | The TI10 projectile uses the same CP1 attractor and CP3 child origin as the base snake. The sandbox reported a missing diffuse texture on the ordinary snakehead. The Crimson Witness material has its own texture. | Use definition 24090 with the same tail mesh, material 1 and matching Crimson ambient, first jump, subsequent jumps and return effect. The shared model also loads its first material, so the addon supplies a jade rim-lit surface for that slot. |
| Venomancer | The 2022 Poison Nova root delays emission by 0.8 seconds and uses a fixed outward speed of 400. The Tavern's radius and speed vary. | Use the short Immortal cast flash with the moving CP1-driven damage boundary. |
| Juggernaut | Definitions 7909 and 18369 target the same Healing Ward. | Use the selected ward model and its own effect, retaining the compatible heal effect on recipients. |
| Io | A fast seven-card orbit makes multiple retail wakes overlap. | See [the orbit breakdown](HUD_RENDERING.md#io-spirits) for the shortened wake, control points and impact timing. |

## Composed effects and exclusions

The build summary reports particle replacements, intentional empty systems, snapshots and excluded cycles for the selected outfits across all 107 unique Commander hero NPCs (108 Commanders) plus dedicated boss-only heroes. The equipped definitions for Kez, Muerta, Bex and boss-only Largo supply no regular spell replacement; these heroes retain their own rigs and authored spells.

Six retail item systems include the original spell as a child. Installing one directly at the spell's path would make it call itself. For four of them, `_compose_particle` in `scripts/roster/ability_pfx_overrides.py` inserts the original children where the item references the spell, preserves the surrounding item effects in order and removes the self-reference from the resource list. Engine casts and scripted casts can use the same path. The index counts these four roots under **Hero particle names**.

| Loadout | Engine root | Item treatment |
|---|---|---|
| CM016 Brewmaster | `brewmaster_thunder_clap` | Adds the Elixir effects to Thunder Clap. |
| CM111 Morphling, EB008 and EB021 | `morphling_adaptive_strike` | Adds the Ethereal effects and preserves the operator that orients the burst before emission. Both bosses share the Commander's path. |
| CM087 Phantom Assassin | `phantom_assassin_crit_impact` | Includes the Arcana swoop on ordinary critical hits. |
| CM087 Phantom Assassin | `phantom_assassin_crit_impact_mechanical` | Includes the separate mechanical Arcana swoop. The two dagger impact paths remain distinct. |

Two roots remain in **Excluded recursive roots**. Huskar's `huskar_life_break_cast` wrapper contains only the original child. His Life Break and spell-start replacements still apply. Ursa's `ursa_enrage_buff` supplies the native body glow. The Enrage hook in `ot_overhaul_batch_b.ts` adds smoke and flames at CP3 on the equipped cub's `attach_cub_head_fx` socket. The Enrage modifier owns both effects for its duration.

The exclusions apply to native path overrides. A scripted cast can request the item wrapper directly when the stock child remains intact. Graph counts do not establish live appearance or performance.
