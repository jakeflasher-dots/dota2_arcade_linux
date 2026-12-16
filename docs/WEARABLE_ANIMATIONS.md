# Wearable animation study

Select a named idle for a prop with independently animated bones. A model's first clip can be a death animation, as on Bristleback’s helmet. That helmet’s piston moves during `spike_ide_h`, including Valve’s spelling.

## Reading a model

Use the fitted meshes from [Commander](../data/units/commanders.jsonl) and [boss](../data/units/units_bosses.jsonl) loadouts. Night Stalker also has a night rig and separate night pieces. [Roster generation](../scripts/roster/builder.py) bakes worn pieces into the gameplay root for Kez, Storm Spirit, Ember Spirit and Spirit Breaker. Those pieces no longer have independent prop handles.

The source study compared bone names in the `DATA` skeletons, then followed the first local animation reference from each looping `ASEQ` sequence through the `AGRP` channel map into `ANIM` frame blocks. Varying angle, position or scale samples on bones absent from the parent indicate independent motion. A lengthy clip alone does not establish motion. Nature’s Prophet’s TI9 cape has a 521-frame `bind_pose` with no such change. Local notes, when available, are under `research/hud2026/animations/`.

## Choices in the dresser

The mapping in [wearable_idle_sequences.ts](../src/vscripts/units/data/wearable_idle_sequences.ts) uses the displayed model path across both Commander outfits and boss-only Tinker/Disruptor wearables. [unit_dresser.ts](../src/vscripts/units/unit_dresser.ts) starts the sequence once on the prop after bonemerge and material selection. The parent continues to drive shared bones, movement and attacks. The existing Io fallback remains separate.

| Outfit | Evidence and selection |
|---|---|
| Mars and Enchantress | Definitions 22264 and 29573 supply `crimson`. Mars’s `idle_crimson` animates 90 shield joints. Enchantress uses `ench_2022_immortal_idle_crimson`. |
| Zeus and Crystal Maiden | Zeus’s Arcana uses matching 247-frame lightning and arm loops. Crystal Maiden’s regular rig uses lowercase `act_dota_idle` on the shoulders. The separate Arcana variants would move a different set of joints. |
| Mirana and Winter Wyvern | Mirana’s mount starts with `cast1_starfall`. Its `idle_ti8` moves 31 extra joints. The Wyvern back uses the ordinary low-flight idle with 34 varying tracks by bone. |
| Venomancer and Slardar | Venomancer’s four Mechamancer pieces share `idle_mech_head_shoulders` for the equipped head and back. Slardar’s Takoyaki grip selects `ti9_idle_wide_grip` for the paired propellers. |
| Sand King, Viper, Phantom Lancer, Medusa and Elder Titan | Some named clips contain `loadout` but carry the ordinary game idle activity and animate private joints. These qualify. A required `loadout` activity modifier disqualifies Void Spirit’s armor. |
| Ursa and Lich | Ursa’s cub has 31 varying joints over 790 frames of `ti10_idle`. Lich’s gears have three over 127 frames of `dc_lich_idle`. The identically named root and staff idles have looping disabled. |
| Carnival bosses | Legion Commander’s two pieces animate 30 and 10 joints. Ringmaster’s head and armor animate 95 and 50. The cane eye has its own loop. The belt offers juggling and a loadout pose. Pugna’s gear bones are already on its rig. |

## Fitting rules

- **CM090 Tiny.** Definition 6786 uses `models/items/tiny_01/tiny_haunted_tree.vmdl`. Use growth markers in the filename so the directory name does not exclude Crystal Dryad. All six bones, including `Tree_1`, occur on the level-four Prestige rig.
- **CM050 Night Stalker.** Definition 32606 uses material slot 2 on both TI10 arm models. The two compiled names are `ns_ti10_immortal_arms_crimson` and `ns_ti10_immortal_arms_crimson_night`. The builder supplies the corresponding night name to the existing transformation code.

## Ability-driven styles

The following equipped variants use ability-driven styles from `visuals.styles[].auto_style_rule` in the installed `scripts/items/items_game.txt`. A preview condition, or an ability-only item without its wearable, does not justify a prop swap.

| Outfit | State and authored behavior |
|---|---|
| CM014 Sven | God's Strength changes Vigil Triumph (9449) and Vigil Odyssey (13811) from RGB (58,118,255) to (255,50,10). Vigil Signet (8189) turns (255,90,20). The sword and shield use CP1 for color and CP2.x for state. The helmet uses CP16 and CP15.x. The sword starts in `sven_ti7_default_idle`, plays the 51-frame `ti7_gods_strength_alt`, then holds `ti7_gods_strength_open_idle_alt` until the modifier ends. |
| CM047 Lifestealer | Golden Profane Union (9215) uses `lifestealer_immortal_back_golden.vmdl` with the `back` activity and `back_lifestealer_idle_alt` at rest. The resting particle binds CP1 to `attach_heart` on this mesh and leaves CP6 available for its snapshot. Rage switches that prop to `lifestealer_immortal_back_rage_golden.vmdl` and its own outline graph. It plays the 21-frame `rage_cast1_rage` followed by `rage_lifestealer_idle_alt`. Both models ship with the gold materials. The independently selected belt keeps its Cold Rage finish. |
| CM104 Troll Warlord | Bitter Lineage (7818) and the TI10 shoulder (14296) switch together. The weapon groups are `0` and `1`. The shoulder groups are `default` and `1`. The two axes and the shoulder use CP1 colors (14,123,239) at range and (239,56,15) in melee. |
| CM113 Slardar | Sprint toggles CP15.x on the golden TI10 head (14974). Both styles specify material 1. The back and weapon retain their own effects. |

Both cast clips use 30 fps in the model's `ANIM` block. The prop owns the follow-up idle timer. Losing the modifier cancels that timer and restores the resting sequence. The existing [transform watcher](../src/vscripts/units/abilities/unit_mod_states.ts) handles casts, expiry and combat cleanup. Troll keeps the watcher active for stance toggles. The dresser updates the live controls without resetting unrelated effects. Its saved style also applies when it recreates suspended particles.

## Scope of the source study

These are source observations for specific outfits. On-screen cloth simulation, clipping and phase alignment between independent props require client observation.
