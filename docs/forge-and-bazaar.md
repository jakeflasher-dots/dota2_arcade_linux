# Round skill draft, Body Forge, Skill Bazaar and combat rewards

## Round skill draft

**技能战利品** is a separate five-card reward for each of the 34 rounds. Choose a native ability, click a highlighted slot and confirm, or explicitly skip. The preview shows the old skill, any mutation or Mirage prize you will lose and the gold remaining after purchase. Hold **Alt** over a card to read the native tooltip.

| Encounter | Reward order |
| --- | --- |
| Hero fight, farm, hidden encounter or Act Boss | Choose Forge Tokens or gold. Then resolve the Commander skill reward to enter the next round. |
| Gauntlet or Mirage | Collect the payout, even on a surviving timeout. Resolve the skill reward, then spend Score in the Bazaar. Replacing the skill named in a won Mirage prize forfeits that free mutation. The preview also flags swaps that would remove a required damage source or the last castable spell. |
| Sovereign | The clear is recorded first. The final pick updates your ending kit. Passing proceeds directly to the victory report without banking another redraw. |

| What you draw | Where it goes | What happens to ranks |
| --- | --- | --- |
| Active basic | Q, W, E or D | Replacing a birth basic (Q/W/E) keeps trained SP ranks up to the new legal cap and refunds excess points. Filling drafted slot D (even if later reordered with Q/W/E) auto-levels at Commander levels **1, 4, 8 and 12** (`autoLevelBasicLevels`) without spending skill points. |
| Passive basic | Q, W, E, D or one of two extra passive slots | Q/W/E follow the birth SP rule; D auto-levels at **1, 4, 8 and 12** (`autoLevelBasicLevels`). Extra passives (`被动 1–2`) auto-level at Commander levels **1, 4, 8 and 12** (`autoLevelPassiveLevels`), up to their native cap. |
| Ultimate, including a passive ultimate | R or F | Replacing birth R keeps legal SP ranks. Filling drafted slot F (even if swapped with R) auto-levels at Commander levels **7, 14 and 21** (`autoLevelUltimateLevels`) without spending skill points; drafting F before level 7 holds it at rank 0 until Commander level 7 automatically unlocks it. |

Empty D and F slots stay visible on the native six-button bar (`ot_omg_empty_basic` / `ot_omg_empty_ult`, `MaxLevel = 0`, non-learnable) so Q/W/E/D/F/R positions never collapse or shift hotkeys. The birth innate stays with the Commander. You can change its mutation in the Bazaar. Native skills enter without a mutation. A pick is final for that round, removes the outgoing mutation without a refund and ends any pending Bazaar undo. Reordering two eligible slots moves the skills, their auto-leveling/SP origin and their mutations together.

**A decision after round one.** Say you have 600 gold after collecting your spoils. The first card is free and offers an active basic. The second leans toward passives and the third favors ultimates. The last two draw from all three categories. Picking a tier III passive for 200 gold leaves 400 to carry over. Taking the free card preserves all 600. You can also keep the whole starting kit and save a redraw. Your unspent gold carries over at face value. The next round adds its stipend and any Investor’s Blessing dividend.

- A tier I, II, III or IV card normally costs 0, 100, 200 or 300 gold. The first card stays free at every tier. On rounds **6, 13, 20, 27 and 34**, that card draws from tier III or IV while available.
- Skipping banks one free redraw, up to three, for use on later rewards. A redraw replaces the whole hand and uses saved redraws first. Paid redraws cost 120 and 240 gold, then stop until the next round. You keep the hand and pay nothing if fewer than five fresh skills remain.
- If an ability is still loading, the server installs it when ready. **取消并跳过** cancels the pending selection and passes. A failed installation leaves the reward available and refunds its price.
- A retry grants no extra draft. A Sandbox build bookmark preserves the bank. It can restore a saved hand, seed and redraw counters while you are choosing that same earned reward. Older valid three-card hands keep their order and gain up to two legal offers. If a saved choice becomes unavailable after a kit or balance change, the remaining legal choices keep their positions wherever space permits. Loading a build during preparation cannot grant credit for a fight or reopen a completed reward.

When no eligible skills remain, the campaign continues without spending gold or banking a redraw. If a donor, destination or supporting skill changes while loading, select again. A failed native swap preserves the old skill and mutation.

The [balance guide](data-authoring.md#balancing-the-skill-draft) gives the odds and tuning examples.

### Fixed birth innates

Every playable Commander starts with a permanent, non-learnable vanilla-style birth innate on `INNATE_0` (`Innate = "1"`, `MaxLevel = "1"`, `DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE`, never consumes SP). Dead, map-incompatible and Body-Forge-duplicate native innates are swapped directly in `npc_heroes_custom.txt` via [`innate_assignments.toml`](../data/balance/innate_assignments.toml) (**59** active non-native overrides: **58** Commanders drawing from the curated O(1) R3 library below plus Puck on `visage_lurker`). Phantom Assassin (`CM087`) bakes `ot_phantom_assassin_blur` directly into `Ability7` (`birth_slot = "innate0"`) as a `MaxLevel = 1` active innate scaling via `hero_levelup` (`blur_cooldown`, `mirage_charges`, `veil_cut_pct`). All other playable Commanders retain their curated native innates (with Forge-duplicate stat halves trimmed on Night Stalker, Shadow Fiend, Troll Warlord, Monkey King, Earth Spirit and Death Prophet). Obsolete custom innates (`ot_innate_forging_perfection` and `ot_innate_eternal_flame`) have been removed.

All **13** curated `ot_innate_*` abilities (4 retained in [`ot_olden_innates.ts`](../src/vscripts/units/abilities/ot_olden_innates.ts) and 9 in [`ot_curated_innates.ts`](../src/vscripts/units/abilities/ot_curated_innates.ts)) use `Innate = "1"`, `MaxLevel = "1"` and `DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE`, scaling automatically with Commander level via native `AbilityValues` `hero_levelup` / `levelup_interval` blocks (event-driven refresh on hero level-up, zero polling), grant zero flat Forge-duplicate stats and carry full **Skill Bazaar (`F7`, 技能集市)** mutation (**技能改造**) compatibility on `INNATE_0` (`PASSIVE_PROC | INNATE` capability masks via [`kv_abilities.py`](../scripts/tavern/kv_abilities.py) and [`mutators.py`](../scripts/tavern/mutators.py)).

| Curated R3 innate | Chinese name | Hero-level scaled mechanic (`MaxLevel = 1`, `hero_levelup`) | Commanders |
| --- | --- | --- | ---: |
| `ot_innate_thaumaturgy_weave` | 交替施法 | Alternating two different active spells within 4.5s refunds 100% mana of the second and shaves 1.2s (+0.2s every 7 levels) off the first. | 6 |
| `ot_innate_murmurwood_echo` | 连施刷新 | Every 6 active casts basic-dispels self and refreshes the longest basic cooldown (or shaves R/F by 25%, +2% every 6 levels). | 3 |
| `ot_innate_soul_eater_rite` | 收魂追击 | Fallen enemies leave 6s souls harvested on attack/kill within 360 units or on cast within 450 units, launching up to 4 homing bolts for 80% (+12% every 6 levels) primary attribute magic damage. | 4 |
| `ot_innate_overheat_detonation` | 过热爆裂 | Every 30 spell damage dealt to a victim detonates a 400-unit burst for 9 (+2 every 6 levels) magic damage (replaces `ot_lina_combustion`). | 3 |
| `ot_innate_battle_crescendo` | 连斩震击 | Every 4th attack unleashes a 325-unit physical shockwave for 50% (+8% every 6 levels) attack damage + 0.3s ministun (0.4s ICD). | 7 |
| `ot_innate_iron_retaliation` | 承伤震击 | Every 25% max HP damage taken blasts 400 units for 8% (+2% every 7 levels) max HP physical damage and slows MS 30% / AS 30 for 2.5s (2.5s ICD). | 6 |
| `ot_innate_spellblade_surge` | 魔刃溅射 | Active casts prime the next attack within 5s for a 275-unit splash dealing 80% (+16% every 6 levels) primary attribute magic damage and −2 (−1 every 9 levels) armor for 4s (1.2s ICD). | 6 |
| `ot_innate_ricochet_barrage` | 弹射齐射 | Every 3rd attack bounces to up to 2 enemies within 475 units for 50% (+4% every 6 levels) attack damage as non-proc physical damage. | 6 |
| `ot_innate_pack_resonance` | 群攻破甲 | Six combined attacks from the Commander and owned summons/illusions/clones detonate a 300-unit burst for 90% (+16% every 6 levels) primary attribute physical damage and −3 (−1 every 12 levels) armor for 4s (1.5s target ICD). | 6 |
| `ot_innate_execution_mark` | 残血处决 | Attacking targets below 45% HP marks them for +10% (+3% every 7 levels) damage taken from the Commander for 3s; kills shave 1.0s (+0.2s every 7 levels) off basic cooldowns (0.8s ICD). | 4 |
| `ot_innate_vanguard_disruption` | 破阵内爆 | Spell hits stack −1 armor and −3% magic resistance for 5s (max 5, 0.5s target ICD); at 5 stacks, detonates in 275 units for 90% (+16% every 6 levels) primary attribute magic damage. | 3 |
| `ot_innate_solar_pulse` | 圣光脉冲 | Active casts pulse 450 units, healing nearby allies and damaging nearby enemies for 4% (+1% every 7 levels) of the Commander’s max HP (2.5s ICD). | 4 |

`魔刃溅射` uses a per-Commander VFX theme from `[innate_vfx.ot_innate_spellblade_surge.*]` (2-tier `default` → `hero.<hero_npc>`) in [`innate_assignments.toml`](../data/balance/innate_assignments.toml), generated into `shared/innate_vfx_generated.ts` and precached from that table. Each theme sets the primed-buff ambient, an on-hit burst on the target, a ground splash at the target and a sound. Unlisted carriers fall back to the void/astral `default`, which Void Spirit also uses. Slardar has deep water (river surge, high-contrast Slithereen water plume, Divine Anchor Torrent geyser splash). Kunkka has a rising tide (Torrent bubbles, Ghost Ship spray, Torrent geyser ring). Tiny uses stone (rolling rubble, Craggy shards, Boulder Smash dust), and Elder Titan uses astral echo (spirit energy, magical Echo impact, titan dust). The generator rejects Mjollnir's Overload particles and disk-overridden looping particles such as `slardar_crush_entity.vpcf`. The `残血处决` mark uses Bloodseeker's low-health vision glow.

## Choosing a direction

Open Body Forge (**锻体属性**) with **N** or the golden effigy in the sanctuary. Spend one Forge Token (锻体令) to draw five offers. Slot one favors the Commander’s primary attribute, or any of the three attributes for universal heroes. Slot three favors defense. A reroll costs 200 gold and spends no additional token.

Each completed Forge grants **36** Commander XP up to level 30. The optional XP stat starts at 80 and can fill only the gap left after that grant. It leaves the pool when the fixed XP alone reaches level 30. The Forge is the only source of XP during normal play.

The [six Forge tiers](../data/balance/body_forge.toml) start at **0, 12, 28, 48, 72 and 100** completed Forges. Tier determines the rarity odds. Common, rare, epic and legendary picks multiply the stat by exact integers **1, 2, 3 and 4** respectively (`raritySingleMult = [1, 2, 3, 4]`). A legendary offer also includes one of six special effects.

The [source records](../data/balance/body_forge_specs.jsonl) hold direct gameplay `stat_affix` and `legendary_effect` rows only (never divided by `combat.numericScale`). Every `(baseA × raritySingleMult × specialty)` product is an exact integer or exact `.5` half (`gold` and `xp` stay whole integers). All 17 boss relics (including the 10 legacy keystones) live in [boss_relics.json](../data/items/boss_relics.json).

| Common offer | Base amount | Normal (`×1/×2/×3/×4`) | Specialty `×2` (`×2/×4/×6/×8`) |
| --- | ---: | --- | --- |
| Strength, Agility or Intelligence | +1 | 1 / 2 / 3 / 4 | 2 / 4 / 6 / 8 |
| All Attributes (`all_stats`, Common tier) | +0.5 | 0.5 / 1 / 1.5 / 2 | 1 / 2 / 3 / 4 |
| Attack | +1 | 1 / 2 / 3 / 4 | 2 / 4 / 6 / 8 |
| Attack speed | +5 | 5 / 10 / 15 / 20 | 10 / 20 / 30 / 40 |
| Health | +25 | 25 / 50 / 75 / 100 | 50 / 100 / 150 / 200 |
| Mana | +15 | 15 / 30 / 45 / 60 | 30 / 60 / 90 / 120 |
| Health or Mana regeneration | +0.5/s | 0.5 / 1 / 1.5 / 2 /s | 1 / 2 / 3 / 4 /s |
| Armor | +1 | 1 / 2 / 3 / 4 | 2 / 4 / 6 / 8 |
| Evasion (cap 50%) | +2% | 2 / 4 / 6 / 8% | 4 / 8 / 12 / 16% |
| Move speed (cap +150) | +5 | 5 / 10 / 15 / 20 | 10 / 20 / 30 / 40 |
| Buff / Debuff duration (linear cap `durationCapPct = 60%`) | +2% | 2 / 4 / 6 / 8% | 4 / 8 / 12 / 16% |
| Gold | +100 gold | 100 / 200 / 300 / 400 gold | 200 / 400 / 600 / 800 gold |
| Bonus XP | +80 | 80 / 160 / 240 / 320 | 160 / 320 / 480 / 640 |

Generation computes each rarity and mastery combination once into `BODY_FORGE_AWARDS`. Manual and bulk choices use the exact amount on the card, capped by remaining headroom on capped stats. Buff and debuff duration accumulate linearly up to the hard cap (`durationCapPct = 60%`, replacing the old `tanh` curve) and retire from the pool once capped. The [invested-attribute ledger](static-stats.md) records the permanent investment (`str`/`agi`/`int` + `all_stats`, all applied as 100% green modifier bonuses via `modifier_ot_squad_stats`) and cleanly rounds F5 Spell Amp and Item Potency curve outputs to `0.1%` (`math.floor(pct * 10 + 0.5) / 10`) so runtime and HUD match 1:1.

| Preference | Eligible stats for the second slot |
| --- | --- |
| 均衡 | Strength, agility, intelligence, all attributes (`all_stats`) |
| 强攻 | Damage, attack speed, strength, agility |
| 法术 | Intelligence, mana, mana regeneration, debuff duration |
| 生存 | Health, health regeneration, evasion, armor |
| 机动 | Movement speed, buff duration, debuff duration |

A selected direction gives slot two a 65% chance to draw from that family. Slots avoid capped stats and duplicate offers. Bulk Forge weights matching choices by 1.35, accounts for specialized rolls and discounts XP overflow, pausing for a pending mastery.

## Masteries

At **10** and **42** completed Forges, pick a different permanent mastery for the run. The same five card positions become the mastery picker. No token is spent on that choice.

| Mastery | Effect |
| --- | --- |
| 保留属性 | Right-click one offer to keep it through the next paid refresh. Right-click again to release it. |
| 防御加选 | Every third Forge by total count gives another defense offer in slot four. |
| 连续升阶 | After three common or rare selections in a row, the next eligible draw promotes one common or rare offer by one tier. |
| 多样返还 | Picking six different stats returns one token and restarts the collection. |
| 专精强化 | Every **fifth** selection of a given stat (`specialtyInterval = 5`) doubles (`×2`, `+100%`) its value (`specialtyBonusPct = 100`). The card includes that increase. |

Rarity, stat choice and legendary effects use separate seeded streams. After three consecutive drafts below epic, the fourth includes at least one epic or legendary offer. Paid refreshes count. A retained offer stays unchanged. Legendary effects rotate through eligible choices before repeating, subject to individual caps. The **six** [legendary chase extras](../data/balance/body_forge_specs.jsonl) (`ord` 0–5: `free_reforge` `+1` token, `attack_range` `+30` cap `210`, `cast_range` `+45` cap `270`, `aoe_effect` `+15` cap `150`, `bat_reduction` `-0.05s` cap `0.25s`, `movespeed_max` `+25` cap `175`) keep their indices now that `all_stats` lives in the Common-tier stat pool.

## Skill Bazaar

Open **F7** (**技能集市**). The Bazaar ([skill_bazaar.ts](../src/vscripts/core/skill_bazaar.ts)) sells [mutations](ability-mutators-and-modifiers.md#acquisition-and-prices) (**技能改造**) for equipped Commander abilities, including `INNATE_0` across all 12 active curated `ot_innate_*` innates, `visage_lurker` and kept native innates. Each skill can hold one. A first mutation costs 160 Score for the innate or an extra passive, 190 for Q/W/E/D and 240 for R/F. Replacing a mutation costs 25 and clears its counters. A rule on a rank-zero spell waits until you learn it. Hover to compare [cross-skill combinations](ability-mutators-and-modifiers.md#cross-skill-combinations).

The nine cells favor different eligible skills, pairs and new effects. A draft pick rebuilds the shelf against the new kit and preserves your remaining refreshes. Reordering updates the target labels. Manual refreshes deprioritize unsold offers. If there are no fresh choices, the market restores the offers and random state without spending Score, a refresh or the undo opportunity.

The market grants two free refreshes, then charges 30, 60, 120 and finally 240 Score per refresh. Exchange Score for a Forge Token in **N**. Outside combat, you can undo the most recent eligible skill purchase. Purchases during combat are final. See [server purchase rules](../src/vscripts/game/tavern_shop_and_court.ts).

## Combat and settlement

On combat victory, [round flow](../src/vscripts/game/combat_round_flow.ts) settles round gold (`BALANCE.economy.roundGoldBase` + Investor dividend), Forge Tokens, Bazaar Score, and (for Boss fights) a Boss Relic, then opens the 5-card [Commander skill draft](../src/vscripts/core/ability_loot.ts). Kill bounties ([enemy_kill_bounty.ts](../src/vscripts/core/enemy_kill_bounty.ts)) pay directly in whole vanilla gold with coin feedback.

## Tuning locations

- [Forge settings](../data/balance/body_forge.toml) define progression, XP, preferences, rarity and mastery timing. [Forge records](../data/balance/body_forge_specs.jsonl) define direct gameplay stat affixes and legendary effects only (all 17 [boss relics](boss-relics.md) live in [boss_relics.json](../data/items/boss_relics.json)).
- [Skill settings](../data/balance/omg_and_bazaar.toml) define `[shared]` auto-level schedules (`autoLevelBasicLevels`, `autoLevelUltimateLevels`, `autoLevelPassiveLevels`), draft weights, redraws, gold prices and mutation costs. [Mutation pools](../data/omg/ability_mutator_pools.jsonl) author per-mutation `params`, `combat_fields` (divided by `combatDivisor`), `%var%` tooltips, cross-skill `partner_idx`/`pair_effect_zh` pairs and `savant_glow` HUD flags. [Innate assignments](../data/balance/innate_assignments.toml) and [`ability_units.toml`](../data/balance/ability_units.toml) (`[extras]`) define non-native Commander birth innates and `MaxLevel = 1` `hero_levelup` curated innate tuning. [Ability records](../data/omg/abilities.json) supply all draftable active basics, passive basics and ultimates and their descriptions. Equipment, including the four [Forge-themed items](../src/vscripts/items/ot_forge_path_items.ts), is purchased independently in **F4**.
- The [Forge engine](../src/vscripts/core/body_forge_engine.ts), [Forge catalog](../src/vscripts/core/body_forge_catalog.ts) and [build committer](../src/vscripts/core/commander_build_commit.ts) implement drafts and stat commits. The UI uses generated balance data and server payloads.
- [Kill bounties](../src/vscripts/core/enemy_kill_bounty.ts), the optional [director](../src/vscripts/core/amon_director.ts) and [round flow](../src/vscripts/game/combat_round_flow.ts) handle combat payouts and scaling.
