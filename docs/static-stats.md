# Invested attributes and combat snapshots

The Commander's **invested bonus Strength, Agility and Intelligence** feed two independent conversions, Spell Amp (技强) and Item Potency (器威). The [attribute ledger](../src/vscripts/core/attribute_bonus_ledger.ts) rebuilds the totals from owned sources and stores the fractions in [per-unit state](../src/vscripts/core/unit_state_soa.ts). Damage events read the committed values.

For specific rules, see [equipment and blessings](static-stats-items.md), [hero abilities](static-stats-heroes.md), [item potency](item-potency.md) and [temporary effects and polling](temporary-effects-and-polling.md).

## How a build is counted

| Source | Treatment |
| --- | --- |
| Forge and training | Count flat Forge attributes, trained attribute levels, flat stat talents and Morphling's learned Strength and Agility while the Syntropy passive is present. |
| Gear | Read [physical slots 0–8, 15 and 16](../src/vscripts/shared/equipment_slots.ts) once each, including all three backpack slots. Storage and saved set references contribute nothing. A temporary mute leaves ownership intact. |
| Seed of Growth | Purchased per-level progression counts. Its policy has zero attribute weight so the growth cannot amplify itself. |
| Starting and combat stats | Ignore starting attributes, automatic level growth, temporary transformations, drains and percentage boosts. These effects can still influence ordinary combat calculations. |

The [shared calculation](../src/vscripts/shared/attr_damage_scaling_shared.ts) uses the full invested totals with a minimum of zero. It applies the [configured weights](../data/balance/combat_and_scaling.toml), then multiplies the weighted total by the attribute divisor once to recover the original F5 input. Both curves retain their original knees and numerator units. The [attribute ledger](../src/vscripts/core/attribute_bonus_ledger.ts) cleanly rounds both F5 outputs to `0.1` percentage points (`math.floor(pct * 10 + 0.5) / 10`) before storing them as fractions (`ampPct / 100`, `potencyPct / 100`), so runtime math and HUD displays match 1:1. A hero with zero eligible attributes earns zero from both curves. Direct bonuses on items still apply.

For a Strength hero with +1 STR, +1 AGI and +1 INT, the weighted value is `1 + 0.35 × (1 + 1) = 1.7`. The curve input is `1.7 × 5 = 8.5`. A universal hero with the same investment uses `0.62 × (1 + 1 + 1) × 5 = 9.3`. A Common Body Forge +1 Strength grant (or +0.5 `all_stats`) contributes its full invested value to this calculation. Its native health contribution uses 20 HP per Strength. Temporary Strength changes can affect native health while leaving investment unchanged.

## Commander RPG base stats & 5-way squad modifier split

Two zero-polling architectures separate permanent chassis stats from invested green bonuses:

- **O(1) Commander RPG initialization & level-up growth ([commander_rpg_stats.ts](../src/vscripts/core/commander_rpg_stats.ts)):** When [rpg_attributes.toml](../data/balance/rpg_attributes.toml) is enabled, the Commander's Pool 1 base chassis (`SetBaseMaxHealth`, `SetBaseDamageMin/Max`, `SetPhysicalArmorBaseValue`, `SetBaseMoveSpeed`, `SetBaseAttackTime`, `SetBaseHealthRegen`, `SetBaseManaRegen`, `SetPrimaryAttribute`) and Pool 2 per-level attribute growth (`SetBaseStrength`, `SetBaseAgility`, `SetBaseIntellect` computed idempotently as `base + (level - 1) × growth`, never via relative `ModifyBase*`) are applied directly in C++ on spawn, level-up, clone/Mirage creation, prep restore and bookmark load (`0` modifiers, `0` per-tick polling). Base attributes and natural growth stay outside the invested-attribute ledger. Enemy hero encounters (`CM*`) keep their exact-int KV hero bases.
- **5-way aspect-split `modifier_ot_squad_stats` ([ot_core_stat_modifiers.ts](../src/vscripts/modifiers/ot_core_stat_modifiers.ts)):** All Body Forge stats apply as **100% green bonus** modifier values with zero base-stat baking for Forge, split across five non-overlapping modifiers (`12 + 12 + 4 + 1 + 1 = 30` functions):
  1. `modifier_ot_squad_stats` (12 core combat/attribute functions: flat HP/MP, flat HP/MP regen, bonus damage, attack speed, bonus armor, STR/AGI/INT bonus, evasion, flat move speed; plus cached inspector/tx fields).
  2. `modifier_ot_squad_caster_def` (12 caster/defensive functions: extra HP%, HP regen%, MR, incoming/outgoing damage%, Spell Amp%, physical block, CDR%, mana cost%, status resistance, buff amp, caster status resistance) — attached only when any of its 12 values is non-zero.
  3. `modifier_ot_squad_range_util` (4 range/utility functions: attack range bonus, max move speed bonus, AoE bonus, cast range bonus) — attached only when any of its 4 values is non-zero, eliminating `GetAttackRange()` O(N×M) crossing on units without range bonuses.
  4. `modifier_ot_bat_adjust` (1 `BASE_ATTACK_TIME_CONSTANT_ADJUST` function) — single-owner stacked flat BAT adjuster (`UnitStateSoA.batAdjustSources`) combining non-mutable Forge BAT reduction with mutable Butterfly and Boss Relic `fury_body` reductions (required because Dota 2's engine evaluates `BASE_ATTACK_TIME_CONSTANT_ADJUST` via `GetHighestPriority` and subtracts positive values: `(effectiveBase - adjust) * pctMult`), attached only when non-zero.
  5. `modifier_ot_persistent_min_hp` (1 `MIN_HEALTH` function) — attached only on persistent real non-illusion heroes (Commander).

**BAT on the HUD:** When the Commander's `batAdjustSources` grant list changes, `setUnitBatAdjust` calls `markCommanderBatAdjustDirty` in [unit_state_soa.ts](../src/vscripts/core/unit_state_soa.ts). This sets `NET_BODY_FORGE`. The next `ot_body_forge/commander` publish runs `buildBatHud` in [commander_build_commit.ts](../src/vscripts/core/commander_build_commit.ts) and adds `cmd_bat_total_adjust`, `cmd_bat_mutable_adjust`, `cmd_bat_sources` (`forge`/`butterfly`/`fury_body`/`other`), `cmd_bat_base`, `cmd_bat_effective` and `cmd_attack_interval`. These are committed values. Muted suppresses the mutable part without republishing, so the hover reports that amount separately. The 主帅属性与加成 attack-speed cell shows `+AS/-0.30s`. Its hover lists base → adjusted BAT, each source and the seconds per attack. No polling is used.

## When values change

| Boundary | Behavior |
| --- | --- |
| Build change | [Body Forge](../src/vscripts/core/body_forge_engine.ts) replaces the invested sum on build commits. Sales, set switches, undo and restoration can remove contributions without subtracting temporary debuffs from live stats. |
| [Commander skill reward](../src/vscripts/core/ability_loot.ts) | A successful replacement updates the learned kit and rebuilds the Commander record. The fight that earned the offer has already settled. The next deployment reads the updated values. A card’s tier, gold price and saved redraws contribute no attributes. |
| Item refresh | Compare direct and attribute potency separately. Their weights can differ even when the displayed total stays equal. Rebind the relevant specials and [refresh strong Manta copies](../src/vscripts/items/ot_timewarped_common.ts). |
| [Spirit Bear](static-stats-heroes.md#lone-druid) | The owner commits permanent stats at build boundaries. Each summon takes its own rank-scaled snapshot and fights independently until it expires. |
| Copies and opponents | A strong Manta copy follows its owner’s item potency, including a Mirage owner. The [damage filter](../src/vscripts/core/combat_damage_hub.ts) uses the higher equipment contribution from carrier and owner once. Ordinary enemy loadouts use their own equipment potency. A [Mirage](../src/vscripts/core/mirage_duel_spawner.ts) commits attribute potency with the ledger’s mirror flag, which sets its attribute Spell Amp contribution to zero. |
| Deployment | [Combat setup](../src/vscripts/game/combat_round_flow.ts) resolves pending inventory changes, restores the preparation baseline and refreshes modifiers before the encounter. Combat reuses the recorded Spell Amp and Item Potency. Opening orders and edict exchanges contribute no attributes. |
| Reused entity index | Reset the per-unit scaling columns on recycling. The build revision also identifies changes to gear or learned skills that leave the three attribute totals equal. |

### Boss difficulty

[Amon](../src/vscripts/core/boss_valuation.ts) uses a separate assessment for Act Boss and Sovereign fights. It compares the Commander’s level with the scheduled level and values natural attributes (from the active [RPG allocation](../data/balance/rpg_attributes.toml) when enabled, or the hero KV roster otherwise) relative to the reference hero, learned bonuses, effective Forge rolls, permanent skill bonuses and eligible progression. A hero below the reference can have a negative starting difference. The first reforge still changes that value.

The [encounter valuation](../src/vscripts/game/combat_round_flow.ts) counts equipped gear, purchased blessings and active relics. War Chest contents, inactive sets and temporary buffs add nothing to the boss assessment. Amon freezes these inputs for the whole deployment, including later twins and both Sovereign stages. Natural growth affects this comparison while remaining outside the two invested-attribute curves.

### Deployment HP and Strength

**Equipment changes, reforges and level gains count at the next deployment.** The server takes [one maximum-HP reading](../src/vscripts/shared/legacy_relics.ts) per wearer with BR001 or BR003 after its equipment and health bonuses settle. BR003 also takes one Strength reading for a real hero. Creatures use zero for that term. A wearer with both powers shares the HP reading. A wearer with neither needs no pulse snapshot.

| Power | Unscaled player amount | Timing at base potency |
| --- | --- | --- |
| BR001 圣盾护体 | `64 + 0.12 × deployment max HP` shield | First shield after 1.25 seconds, then every 3.5 seconds. |
| BR003 巨兽践踏 | `2.2 × deployment STR + 0.045 × deployment max HP` magical damage | Stomp every second. Each stomp still selects nearby enemies and applies its slow. |

With 500 maximum HP and 20 Strength **after** applying the relics, the base grant is 124 shield points and the stomp deals 66.5 magical damage before mitigation. A temporary mid-fight loss of Strength leaves that amount unchanged. If preparation changes the next deployment to 600 maximum HP and 24 Strength, the base amounts become 136 and 79.8. The [relic catalog](../data/items/boss_relics.json) applies separate boss coefficients and potency rules.

The Commander keeps those amounts across the Sovereign handoff. Each [new boss body](../src/vscripts/game/combat_round_flow.ts) and [Mirage](../src/vscripts/core/mirage_duel_spawner.ts) gets its own snapshot when it enters. [Round cleanup](../src/vscripts/items/ot_boss_relics.ts) releases the bindings. The next deployment starts fresh. BR001 is separate from the [Commander’s resurrection charges](../src/vscripts/core/commander_aegis.ts).

### Other effect lifetimes

[Health, mana and recurring effects](temporary-effects-and-polling.md#health-mana-and-recurring-effects) covers deployment and cast snapshots, timed payments and damage-triggered thresholds. Maximum pools set the size of recurring effects. One-off attacks and casts can still use a current balance or deficit.

- [奶酪护盾](../src/vscripts/items/ot_timewarped_items_d.ts) captures maximum mana at acquisition or a committed build change. Both cap and regeneration use that value through combat. The [regeneration clock](../src/vscripts/items/ot_timewarped_common.ts) reads the stored rate only while recovering.
- [时间操纵](../src/vscripts/units/abilities/ot_overhaul_batch_e1.ts) calculates its Agility term once per cast. A recast updates the targets it reaches. A purge ends the affected target’s pulses.
- [Bogg](temporary-effects-and-polling.md#how-to-remove-boggs-stat-polling) follows permanent changes to the owner’s Spell Amp and area by event. Owner buffs and drains stay outside that record. Each summon rolls according to its own travel.
- [Act Boss Oracle and armor edicts](temporary-effects-and-polling.md#effects-that-can-remain-event-driven) react to state changes, modifier notifications and combat events. A silent armor stack change may wait for the next event.

## Boss relics and other shared effects

The [relic catalog](../data/items/boss_relics.json) and [Forge records](../data/balance/body_forge_specs.jsonl) define the following unscaled player values. Up to three active passive slots in [BossRelicController](../src/vscripts/core/boss_relic_controller.ts) activate [boss relic powers](boss-relics.md) without consuming inventory slots. The Commander, Mirage and each boss body have independent bindings and counters. Manta copies, summons and spell proxies receive no relic powers. Inactive relics contribute nothing.

| Power | Effect |
| --- | --- |
| 攻法交错 | While equipped, +24% Spell Amp, +130 attack speed, +15% movement speed and +15% all damage. |
| 怒火战躯 | While equipped, +25% base attack damage and −0.18 seconds base attack time. Fury pulses counter Ice. |
| 三重减伤 | [Triad](../src/vscripts/shared/legacy_relics.ts) reduces physical, magical and pure damage by 15%, then by a third of 70% of the remainder. The combined reduction is `15% + 85% × 70% / 3` before other limits. |
| 奥术刻印, Commander | Track distinct eligible spells cast by the Commander in real combat, including spells used before acquiring the relic. Commit them once if the Commander survives settlement. At base, each of up to eight runes grants 5% Spell Amp and 3% cooldown reduction while equipped. |
| 奥术刻印, enemy and Mirage | Count distinct eligible learned active spells on application or refresh. |
| 魔能附击 | On a qualifying hit, add magical damage equal to 90% of attack damage at base potency. The boss coefficient is 32%. Apply Item Potency once. |

[Private source items](temporary-effects-and-polling.md#why-some-debuffs-keep-an-item-alive) preserve engine attribution for damage, healing, mana drain and debuffs. They stay outside inventory and the ledger. A tracked debuff can retain its original source through a swap or death until the effect ends.

[Skill mutations](ability-mutators-and-modifiers.md) can bank a cast, defer damage or store a barrier. [M35 and M36](ability-mutators-and-modifiers.md#recovery-from-attacks-and-casts) restore current health or mana. None of these effects enters the attribute ledger. The [damage filter](../src/vscripts/core/combat_damage_hub.ts) handles ability-specific damping separately from item potency. Individual item fields can have caps and inverse floors. There is no global Item Potency ceiling.
