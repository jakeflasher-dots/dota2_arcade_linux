# Hero abilities and attribute scaling

Follow the ability ID from the [overhaul catalog](../data/balance/ability_overhauls.json) to its runtime implementation. The [catalog reader](../scripts/tavern/hero_catalogs.py) applies shared defaults and uses `target_ability` when `runtime_ability` is omitted. Some scripts hook a native ability. Others run as separate `ot_*` abilities. Check both names before changing values or copy.

## Converting hero data

Author amounts in the original units. The [common settings](../data/balance/combat_and_scaling.toml) currently divide combat amounts by 5 and attributes by 5, while gold stays in whole vanilla gold (no gold divisor). Divisors must be positive integers. A divisor of 1 preserves the original units. The [ability rules](../data/balance/ability_units.toml) assign each field a dimension. The [converter](../scripts/tavern/ability_units.py) applies magnitude-guarded clean integerization once: exact integers (`min 1` if positive) for Hero/unit `StatusHealth`, `StatusMana`, `AttackDamageMin/Max`, `AttributeBase*`, and `AbilityDamage` / `AbilityManaCost` / `AbilityHealthCost`; and magnitude-guarded quantization (`|v| ≥ 1 → int`, `0.1 ≤ |v| < 1 → 0.1`, `0 < |v| < 0.1 → 0.01`) for other dimensional specials and attribute gains. Keep the order of ranks and use a signed decimal for each nonzero amount. A field that explicitly allows zero can be disabled with zero.

| Rule | Applies to | Example |
| --- | --- | --- |
| `combat` and `tavernCombat` | HP, mana, attack, damage, healing, barriers, amounts per second and flat thresholds | `AbilityDamage`/`AbilityManaCost` become exact ints; Predator’s 0.24 damage per missing percentage point becomes 0.05 (`0.048` quantized to `0.01`). |
| `attribute` | Base attributes (exact int), level gains, talent bonuses and temporary attribute changes | Base 22 Agility becomes exact int `4`; a 2.5/lv gain becomes `0.5/lv`. |
| `combatPerAttribute` | Damage or healing per point of Strength, Agility or Intelligence | An attack for 70% of the primary attribute stays 70% (`5/5 = 1`). |
| `scalarPerAttribute` | Unchanged units per attribute point | Each Agility supplies 5 attack speed and 5/6 armor. |
| `scalar` | Percentages of an already converted resource, damage per mana, seconds, distances, hit counts and true counters | A 7% maximum HP loss still removes 7%. |
| `baseResistance` | Starting magic resistance on a summoned unit | Start at 0%. Retain Intelligence, inherited defense and temporary effects. |
| `currency` | Flat gold fields and per-ability exceptions | Source gold divides by 50 (round-half-up, min 1 for positive grants): Infernal Feast pays 1/1/2/2 gold. |

For a coefficient, multiply the original number by the input divisor and divide by the output divisor. Distance stays unchanged. Rank one of Storm Spirit’s remapped Ball Lightning therefore uses `32 + 0.024 × distance`, or 56 damage before mitigation at 1,000 units. Changes to time, attack intervals or application counts would change the spell.

Declare new authored specials in `fields` or `fieldsUnchanged`. Use `exceptions` when two abilities reuse a key with different units. Huskar’s `burn_damage` is flat DPS. Underlord’s `burn_damage` is a share of maximum HP. A percent label alone cannot distinguish damage per attribute from an ordinary fraction. Existing `mechanics` rows describe nonnegative source amounts for scripted hooks. Zero disables a minimum or bonus where permitted. Divisors and repeating trigger thresholds must stay positive.

The generator checks retail percentage labels against the flat-value rules. Review every conflicting field against the actual ability. Add a per-ability rule for the intended dimension even when a percent marker is correct. Greater Bash deals a percentage of movement speed, so its coefficient still uses the combat divisor. This also applies to the scripted bash. The draft variants ending in `_ad` inherit the source ability’s exceptions.

The [curated innate catalog](../data/balance/ability_units.toml) uses `[extras]` for casts, hits, radii, cooldowns and `hero_levelup` auto-scaled values across all 13 `ot_innate_*` abilities declared in [`CURATED_INNATE_KV_SPECS`](../scripts/tavern/kv_abilities.py) (`Innate = "1"`, `MaxLevel = "1"`, `DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE`; 4 retained in [`ot_olden_innates.ts`](../src/vscripts/units/abilities/ot_olden_innates.ts) and 9 in [`ot_curated_innates.ts`](../src/vscripts/units/abilities/ot_curated_innates.ts)). A scalar stays fixed; a `{ value, hero_levelup, levelup_interval }` inline table scales automatically with Commander level. Count requirements (`casts_required`, `hits_required`, `max_targets`, `max_stacks`) must be positive integers, and percent-capped fields stay in `0..100`. Obsolete `ot_innate_forging_perfection` and `ot_innate_eternal_flame` have been removed. Under `[exceptions]`, `sniper_keen_scope.bonus_damage_for_range` uses `"combat"` (`1.50/+0.05` → `0.3/+0.01` per 100 units) for `÷5` combat parity.

The [hero generator](../scripts/tavern/kv_heroes.py) resolves exact-integer Hero KV bases (`StatusHealth` around 40 base before hero offset, `StatusMana`, `AttackDamageMin/Max`, `AttributeBaseStrength/Agility/Intelligence`) before applying the attribute contribution. It preserves zero mana on Huskar and the special base on Ogre Magi. At runtime, when [rpg_attributes.toml](../data/balance/rpg_attributes.toml) is enabled, the Commander applies its 2-pool RPG base stats and `0.5/lv` attribute growth (`6 pts × 0.5/lv = 3.0/lv`, cap `2.0/lv`) O(1) via native C++ `SetBase*` / `SetPrimaryAttribute`, while Enemy CM hero encounters keep their exact-int KV hero bases. One point of Strength supplies 20 HP and Valve’s built-in 0.1 HP/s. One Intelligence supplies 12 mana and Valve’s built-in 0.05 mana/s. The native Intelligence resistance contribution remains enabled. Primary damage is 1 per point, and universal damage is 0.45 per point of any attribute.

## What counts as an investment

The [attribute ledger](../src/vscripts/core/attribute_bonus_ledger.ts) reads the trained `special_bonus_attributes` grant of +0.5 to all attributes per rank. The generator expands the cumulative ranks from `trainingPerRank`. The legacy `attribute_bonus` ability uses its own converted `attribute_bonus_all` special. It also reads flat all-stat, Strength, Agility and Intelligence talents, including `ad_` aliases. The ledger ignores live stat differences. Starting attributes, natural growth and temporary modifiers stay outside the [conversion calculation](static-stats.md).

Morphling's [Syntropy Tide](../src/vscripts/units/abilities/ot_overhaul_batch_d.ts) is an explicit exception for a learned skill. Its passive grants **3 / 4 / 6 / 7** Strength and Agility. Those values count while the learned ability and its passive modifier are present. The dispel, wave damage, knockback and slow resolve independently.

## Replacing a learned skill

The [post-combat draft](forge-and-bazaar.md#round-skill-draft) gives a native ability without a mutation. On birth slots (`Q/W/E` basics and `R` ultimate), the [loadout engine](../src/vscripts/core/omg_engine.ts) transfers trained SP ranks up to the new legal limit and refunds any excess points. Drafted extra active slots (`D` basic, `F` ultimate) and extra passive slots (`被动 1–2`) auto-level with Commander level via `autoLevelBasicLevels`, `autoLevelUltimateLevels` and `autoLevelPassiveLevels` (`[1, 4, 8, 12]` and `[7, 14, 21]`) in [omg_and_bazaar.toml](../data/balance/omg_and_bazaar.toml) without consuming skill points. The fixed birth innate uses `MaxLevel = 1` (fixed or `hero_levelup` auto-scaling).

When checking a replacement, follow the outgoing intrinsic modifier and any linked abilities. For example, replacing Syntropy Tide must remove its recorded Strength and Agility when the passive is gone. A replacement can change [the build revision](static-stats.md#when-values-change) even if all three invested attributes stay equal. Buying a mutation on an untrained spell leaves its rank at zero until the player trains it.

## Act Boss Oracle innate

[Diviner’s Deck (`ot_oracle_prognosticate`)](../src/vscripts/units/abilities/ot_overhaul_innates.ts) is retained for Act Boss `EB009` only (removed from Dazzle’s Scepter/Shard grants, while `ot_witch_doctor_gris_gris` / `wd_voodoo_talisman` has been deleted completely). It keeps separate configured and live bonuses: Break suppresses direct Spell Amp, healing and regeneration amplification, and cooldown reduction, then state changes restore the current configured values when Break ends. This leaves Bogg’s permanent inheritance and invested attributes intact.

In [ability_overhauls.json](../data/balance/ability_overhauls.json), the amplification and cooldown fields use nonnegative percentage points. Set a field to zero to disable it. Oracle’s `round_barrier` uses nonnegative shield points (`240` source → `48` after `÷5`) and `round_barrier_seconds` uses positive seconds (`12`). Zero shield points disable the grant. The 48-point, 12-second opening barrier can trigger during Break. The first eligible activation per wearer and round claims it, including a late spawn or an ambush wake. Respawning, refreshing the intrinsic, or removing Break cannot claim a second shield. The first practice session can grant a shield before the first deployment.

## Reading scripted effects

| Example | Runtime behavior | Where to look |
| --- | --- | --- |
| Quantum Gauntlets | Vacuum hits enable 30% cleave for 12 seconds. | [Dark Seer](../src/vscripts/units/abilities/ot_overhaul_batch_a.ts) |
| Claw Shredder | Empowered Overpower attacks deal 6/8/10/12 extra physical damage. Kills refresh the duration and add an attack, up to 20 charges. | [Ursa](../src/vscripts/units/abilities/ot_overhaul_batch_b.ts) |
| Overclock Salvo | Four-rank basic (`ot_sniper_take_aim`) refunds 2.5–5.5s cooldown and +1 charge on other basics, grants a barrier and launches homing rockets. | [Redistributed](../src/vscripts/units/abilities/ot_overhaul_redistributed.ts) |
| Slot-bake unified basics | `ot_nevermore_shadowraze` (3-in-1 cascade), `ot_jakiro_liquid_fire` (dual fire+ice orb), `ot_troll_warlord_whirling_axes` (ranged+melee), `ot_naga_siren_ensnare` (auto-reel) and `ot_phoenix_sun_ray` (glide + recast cancel) eliminate twin and D/F sub-buttons. | [Slot-bake](../src/vscripts/units/abilities/ot_overhaul_slot_bake.ts) |
| Grand Magus Mimicry | Hits enemies in 380 units, increases magic damage taken by 16/22/28% for 6s and fires 6 echo bolts. | [Mimicry](../src/vscripts/units/abilities/ot_overhaul_batch_d.ts) |
| Curated O(1) innates | 13 vanilla-style `MaxLevel = 1` non-learnable passive innates (`ot_innate_*`, `hero_levelup` auto-scaling) driven purely by combat events (`0` flat Forge stats); e.g., `ot_innate_thaumaturgy_weave`, `ot_innate_battle_crescendo`, `ot_innate_pack_resonance`. | [Olden](../src/vscripts/units/abilities/ot_olden_innates.ts) and [Curated innates](../src/vscripts/units/abilities/ot_curated_innates.ts) |
| Kept innate bridges | Doom’s `doom_bringer_lvl_pain` applies a 2.5s O(1) PvE fire-pillar curse (`15%` of damage dealt in 250 units); Monkey King’s `mk_trickster_jab` fires a 19-damage physical counter-sweep (2s ICD, no passive evasion); Tusk’s `tusk_bitter_chill` runs as a native C++ Aura. | [Innates](../src/vscripts/units/abilities/ot_overhaul_innates.ts) |
| Storm Lifedrain | Static Link reduces target attack damage by **1/2/4/5** per second. It deals 24/38/52/66 magic damage per second, heals and turns excess healing into mana. | [Razor](../src/vscripts/units/abilities/ot_overhaul_batch_e1.ts) |
| Saltwater Shiv | Pure-Lua attack orb (`ot_slark_saltwater_shiv`) applies stacking victim debuff `modifier_ot_oh_saltwater_loss` (`4/8/12/16%` move speed, HP regen, healing and lifesteal reduction per stack, up to 4 stacks for 12s, refreshing on hit — 100% Static-Stats compliant debuff-only with zero buffs on Slark). | [Innates](../src/vscripts/units/abilities/ot_overhaul_innates.ts) |
| Bogg | The [owner record](temporary-effects-and-polling.md#how-to-remove-boggs-stat-polling) supplies permanent Spell Amp and area on summon and build changes. The invested fraction remains separate for damping. Rolling and Madness keep their timed pulse. | [Bex](../src/vscripts/units/abilities/ot_overhaul_bex.ts) |

Target debuffs, direct damage, healing, barriers and charge counters can change throughout combat. These effects do not count as additional invested attributes. [Skill mutations](ability-mutators-and-modifiers.md) have their own compatibility and event rules.

## Lone Druid

Lone Druid starts with Entangle on Q, Summon Spirit Bear on W, Savage Roar on E and True Form on R. Spirit Link is the fixed innate. The three starting basic spells can be reordered across Q/W/E/D and replaced through the usual skill draft. [Older bookmarks](forge-and-bazaar.md#sandbox-bookmark-units) retain their spell IDs.

| Summon Spirit Bear rank | Lifetime | Share of permanent stats |
| --- | --- | --- |
| 1 | 12 seconds | 30% |
| 2 | 16 seconds | 45% |
| 3 | 20 seconds | 60% |
| 4 | 24 seconds | 75% |

W costs zero mana and has a 30-second cooldown. Each caster can have one living bear. The [summon](../src/vscripts/units/abilities/ot_overhaul_druid.ts) fights independently. Spirit Link heals the other partner for 25% of attack damage dealt via native 7.42a `Heal(float)` (which accumulates sub-1 HP directly in C++). Break on the owner suspends the effect.

The [owner's committed build](../src/vscripts/core/spirit_bear_stats.ts) supplies each bear with its own snapshot at summon time. The share applies to attributes, health, mana, regeneration, offense, defenses, speed, ranges, lifesteal and amplification. The bear keeps the owner's level, primary attribute, attack type and base attack time. Native attribute contributions are subtracted before applying the remaining bonuses. The summon carries no items, relic powers or separate investment in F5. Temporary owner effects stay on the owner.

The bear uses [Bogg's cast rules](../src/vscripts/units/abilities/ot_overhaul_bex.ts) to echo eligible active basic spells from its own position at the owner's trained rank. The echo costs the owner no extra mana. W itself, items, ultimates, passive abilities, toggles, auras and excluded follow-up commands cannot trigger another cast. The bear has no independent spell rotation. Death of either partner, expiry, loss of W, Commander replacement or round cleanup ends the link, discards pending casts and retires the summon.

Tune both spells in [ability_overhauls.json](../data/balance/ability_overhauls.json). `duration` uses four increasing positive values in seconds and `inherit_pct` uses four increasing percentages up to 100. `spawn_distance` uses nonnegative world units. Zero removes the spawn offset. `shared_lifesteal_pct` accepts 0 through 100. Zero disables the cross-heal.

## Native ability handling

[`NATIVE_HERO_DISABLED_SPECIALS`](../scripts/tavern/overhauls.py) matches exposed native fields by exact ability and special name and sets every matched value to `"0"`. The generator also accounts for linked talents and upgrade fields. Retired and non-roster innates (47 entries, including `keeper_of_the_light_bright_speed` and `dragon_knight_dragon_blood`) have been pruned, while Bucket 4 and kept innate stat-trims add `troll_warlord_switch_stance.armor_per_interval`, `earth_spirit_stone_caller.attack_damage_per_stone`, `earth_spirit_stone_caller.attack_damage_per_stone_used` and `death_prophet_witchcraft.movement_speed_pct` alongside `nevermore_necromastery`, `night_stalker_hunter_in_the_night`, `vengefulspirit_retribution`, `slark_saltwater_shiv` and hands-off `tinker_eureka`.

Cross-hero Scepter/Shard stat-stick innate grants have been removed from [`EXPLICIT_HERO_SCEPTER_SHARD_GRANTS`](../scripts/tavern/load.py) (`broodmother`, `dazzle`, `huskar`, `medusa` and `bounty_hunter`, with `bounty_hunter_big_game_hunter` also removed from `EXPLICIT_PARENT_TO_SCEPTER_SHARD_COMPANIONS`). Under the strict `4+2` bar (no D/F Scepter/Shard button grants), the map retains only the hidden passive Scepter aura `npc_dota_hero_bloodseeker` (`ot_bloodseeker_blood_mist`), while `riki_smoke_fan` is folded into `riki_tricks_of_the_trade` and `bex_tendril` into `ot_bex_howling_mass`. Act Boss innates `ot_ringmaster_dark_carnival_souvenirs` (`EB011`) and `ot_oracle_prognosticate` (`EB009`) remain on their boss rosters only, while `ot_witch_doctor_gris_gris` and `ot_ogre_magi_dumb_luck` have been deleted.

[Hero effect tuning](../data/balance/hero_ability_effects.toml) supplies the generated `HERO_ABILITY_EFFECTS` used by the [runtime modifier](../src/vscripts/units/abilities/ot_overhaul_innates.ts) and [tooltip generator](../scripts/tavern/hero_tooltips.py). All retired innate rows, `[eternal_flame]`, `[fixed]` (`slark_saltwater_shiv` is now the pure-Lua debuff-only orb `ot_slark_saltwater_shiv` in [ability_overhauls.json](../data/balance/ability_overhauls.json)), and spells replaced by pure-Lua kits in [`ot_overhaul_redistributed.ts`](../src/vscripts/units/abilities/ot_overhaul_redistributed.ts) have been removed, leaving **5** non-innate `[passives]` and **7** `[casts]`. The [native text catalog](../data/ui/hero_ability_text.toml) describes remaining native mechanics (including Vengeful Spirit’s Melee+Ranged hybrid rule, Shadow Fiend’s Shard, Night Stalker’s Scepter/Shard and Berserker’s Blood’s active Shard), hides obsolete fields and links modifier tooltips. The [overhaul hooks](../src/vscripts/units/abilities/ot_overhaul_common.ts) refresh these on skill and loadout changes. For `[passives]` and `[casts]`, the table gives scaled rank-one values (`combatDivisor = 5` with clean integerization); each additional trained rank adds 25% of the rank-one value.

| Group | Abilities and scaled rank-one values |
| --- | --- |
| Non-innate `[passives]` (5) | Warpath 6 attack & 12 move speed, Berserker’s Blood 28 attack speed & 2 HP/s, Jingu Mastery 4 attack, Reactive Armor 5 armor & 2 HP/s, Fervor 30 attack speed |
| `[casts]` — immediate healing (1) | Press the Attack 28 |
| `[casts]` — five-second barriers (2) | Bulldoze 32, Enrage 52 |
| `[casts]` — single physical pulse within 550 units (4) | Alacrity 30, Bloodlust 32, Demon Zeal 40, Rampage 40 |

At rank four, Berserker’s Blood grants 49 attack speed and 3.5 HP regeneration per second (rounded to `2/3/3/4` on cards). These are fixed combat bonuses. Fiery Soul still accumulates stacks from spell hits. Each stack adds a magical burn worth 3% of the attack’s damage over three seconds. Neither effect changes invested attributes.

On a qualifying cast in combat, the handler uses the friendly target's tangible unit when possible and otherwise the caster's. A pulse centers on that unit.

## Native boundaries and effect ownership

The [ability generator](../scripts/tavern/kv_abilities.py) follows native hero definitions, draft choices, talents, linked spells, summoned-unit kits and local replacements. Additive and assignment upgrades use the parent special’s unit. A relative `+50%` or `x2` stays relative. Native hooks, suppressed fields and local rank replacements take priority over inherited values. Give each new ability a compatible reader for all ranks, including its Shard and Scepter values.

The [unit generator](../scripts/tavern/kv_units.py) resolves inherited unit fields for native summon families, including both summon books. Register names created only in native code in `summons.families`. Use `summons.hitCount` for props whose HP counts attacks. Use `summons.spellHealth` when a native spawn template has a creation placeholder and the spell supplies the real HP. A Serpent Ward’s hit count stays whole. A Plague Ward uses ordinary health and retains its exact merged amounts while its entity lives. The books multiply the converted unit bases once. Ability-created Spirit Bears and hero copies use their own deployment and refresh events.

[Scripted barriers](../src/vscripts/units/abilities/ability_barrier.ts) keep the current amount and peak on the modifier. A one-point barrier that absorbs 0.24 has 0.76 left. [Scripted heals](../src/vscripts/shared/health_credit.ts) (`healFromEffect`, `HealCredit.heal`, `healFromSource`) pass directly to Dota 2 7.42a's native `Heal(float)` (bypassing weak-map heal banking because C++ accumulates fractional HP natively). Parasitic Frenzy tracks scheduled healing and damage-based healing separately; its burst counts the full attempted amounts, including overheal, once.

The [ability read helpers](../src/vscripts/core/ability_amounts.ts) keep exact authored flat ranks for `AbilityDamage` and `learnedAttributeAmount` while passing `readAbilityManaCost` directly through to native `ability.GetManaCost(level)` because every quantized `AbilityManaCost` rank is an exact integer.

The [overhaul generator](../scripts/tavern/overhauls.py) records the single-precision representation of each affected rank. A native read of 0.6000000238418579 for an authored 0.6 uses the original 0.6. A different live value remains in effect. The lookup adds no native queries. Sandbox overrides are read directly and can explicitly set zero.

A compile checks the emitted data. It cannot confirm fractional native HP, attack, damage ticks, healing, talent effects or native tooltip formatting. Keep the logical value as the source for any later calculation.
