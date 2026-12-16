# Ability mutators and curated edicts

[Curated edicts catalog](../data/encounters/archetypes_and_edicts.jsonl)

**One skill can carry one mutator.** For example, M02 lets a ready spell save an extra use. Replacing it with M14 gives that spell a follow-up attack and removes its stored use. The skill keeps its native level. **Edicts** belong to enemies or encounters (15 curated combat edicts). A boss can carry both a spell mutator and a defense such as 分层重甲.

| Look up | What it covers |
| --- | --- |
| [Ability effects](#ability-effects) | The trigger, effect, limits and practical use of every M code |
| [Who can roll each family](#who-can-roll-each-family) | Commander, enemy hero and boss pools |
| [Skill compatibility](#skill-compatibility) | Skill types, exclusions, source lists and selection weights |
| [Cross-skill combinations](#cross-skill-combinations) | Six interactions between two of the same caster's spells |
| [Mutators against edicts](#mutators-against-edicts) | Tactical examples against surviving curated edicts |
| [Acquisition and prices](#acquisition-and-prices) | Score, replacements, refreshes and enemy slot counts |

## Ability effects

There are **25 single-level mutators**. An M code identifies the rule, regardless of who uses it or when it appears. Buying a mutator grants its whole behavior. Native skill levels, equipment, the Body Forge and signature bonuses scale independently.

- **Real cast** means the caster completed an eligible, learned active ability. Items, copied casts, passives, toggles, stop and cancel actions cannot advance a cast sequence. A real order must still pass targeting, mana, cooldown and control checks.
- **Hit** means a qualifying damage event from the associated skill. A spell can hit several enemies or hit one enemy several times. Rules limited to the first hit do not repeat for every damage event.
- **Spell power** for M07 uses the best eligible damage value below 3,000, with a floor of 17 + 3 × caster level + 1.1 × Intelligence. The [estimate](../src/vscripts/omg/omg_mutator_common.ts) applies the spell’s attribute scaling and limits the contribution of the Intelligence above the flat portion.
- Timers are nominal seconds and distances are Dota units. Damage is before the receiving target’s defenses unless a row specifies a confirmed amount. Resistance, immunity and missing targets can change the outcome.

### Cast timing and position

| Mutator | Trigger | Effect | Limits and play |
| --- | --- | --- | --- |
| [**M02 蓄能施法**](../src/vscripts/omg/mutator_topology.ts) · Bank a cast | Leave the spell ready for one full additional cooldown. Native charge spells must first reach full charges, then wait one charge recovery. | Store one use. The next real cast immediately restores one use of that spell. Each cast still pays its normal costs. | Begin each battle with no bank. Waiting during shopping, swapping the rule and practice resets cannot preload a battle. Casting before the bank fills restarts the wait after normal recovery. |
| [**M03 弹道回返**](../src/vscripts/omg/mutator_topology.ts) · Return path | A qualifying projectile actually damages an enemy. | After 0.08s a return path follows the caster’s current position at 1,200 units/s. It carries the first impact’s damage and damage type. | Width 220, up to 1,800 travel and 8 new targets. Each can be hit once. Outward hits are excluded. The initial projectile must hit within 5s. Move sideways to bring a fresh group into the return path. No second cast or repeated crowd control. |
| [**M04 施法移步**](../src/vscripts/omg/mutator_topology.ts) · Anchored channel | Begin a supported targeted or point channel. | The original channel continues while the caster can move within 450 of its start. Manual movement steers inside that radius. In automatic combat the caster tries to step away from threats within 325. | Keeps the native channel’s duration, aim and normal interruption rules. A forced move beyond the anchor breaks the channel. A root blocks repositioning. |
| [**M07 落点连线**](../src/vscripts/omg/mutator_lines.ts) · Link two aims | The same owner casts the bound spell and a different eligible spell within 6s, in either order. | Join both aim points with a 320-wide line. Deal one spell-power hit as magical damage to up to 16 enemies along the last 1,800 units. | Repeating the first half of the link does not move its starting point. An expired link does nothing. Wait 0.75s after completing a link. See M23. |

### Attacks, responses and protection

| Mutator | Trigger | Effect | Limits and play |
| --- | --- | --- | --- |
| [**M13 攻发技能**](../src/vscripts/omg/mutator_kinematics_conduit.ts) · Attack into spell | Land an attack while the bound ability is ready and its target is eligible. | Issue a real cast on the attacked enemy or its current position. It spends normal mana and uses the spell’s own cooldown. | Auto combat reserves M13 for attacks. Needs visibility, native cast range and a valid target. A silenced, stunned or channeling caster cannot deliver it. Choose a spell that can reach the same enemies as the attack. |
| [**M14 法术附击**](../src/vscripts/omg/mutator_kinematics_conduit.ts) · Spell into attack | The spell damages its first eligible enemy within 5s of casting. | One normal-strength instant attack against that enemy. Permitted equipment effects can trigger. | The target must still be alive and attackable when the attack resolves. The attack can miss. It cannot trigger another M13 cast. One area cast still gives only one attack. |
| [**M15 反制施法**](../src/vscripts/omg/mutator_kinematics_conduit.ts) · Answer a threat | An enemy casts within 1,100, an attack misses the owner, a single hit reaches 8% of owner max HP, or M32 blocks a hit. | Cast the owner’s ready bound spell at the source. It uses normal mana and cooldown. | Auto combat reserves M15 for reactions. The source must still be a legal target within the spell’s own range. Several small hits do not add up. M13 and M15 yield to a cast already in progress. |
| [**M16 护盾反震**](../src/vscripts/omg/mutator_calculus_zones.ts) · Barrier burst | A damaging hit converts 25% of the smaller of hit damage and target HP into a 5s barrier. | A combat break divides the absorbed amount as magical damage across up to 8 enemies within 425. | The barrier and total burst each cap at 20% of caster max HP. One shield can be active per owner. After a break wait 2.5s. Dispel or expiry gives no burst. |
| [**M17 扣血施印**](../src/vscripts/omg/mutator_calculus_zones.ts) · Interrupt seal | A damaging hit marks one enemy for 4s and costs 6% of the caster’s current HP, nonlethally. | Store 40% of the smaller of hit damage and current victim HP on each matching hit, up to **240** total. A spell attempt or channel breaks the seal, interrupts, silences for 1s and deals the stored amount as magical damage. | One target at a time. New seals have a 4s cooldown. Dispel or natural expiry loses the stored amount. M29 can release it early. A successful M31 charge can cover the HP cost. |

### Movement, damage timing and transfers

| Mutator | Trigger | Effect | Limits and play |
| --- | --- | --- | --- |
| [**M18 引力牵引**](../src/vscripts/omg/mutator_calculus_zones.ts) · Pull inward | Use a spell with a readable area radius. | Pull up to 8 enemies toward the aim by at most 150, stopping 48 from the center. Reach is the spell radius capped at 750, plus 100. | 2.5s cooldown. Periodic and continuing channeled spells pull again after 0.25s. Bosses, rooted, immune or already moving under forced motion are excluded. Can trigger M33. |
| [**M20 延迟爆发**](../src/vscripts/omg/mutator_calculus_zones.ts) · Delay damage | An eligible sustained spell hits the same enemy repeatedly. | Defer half each of the first two hits, up to **240** held per target. The third hit includes the held amount. | Hits must be at least 0.05s apart. Up to 16 targets. At 2.4s or an earlier dispel, remaining delayed damage settles as pure damage on a valid living target. The deferred part has already been deducted. |
| [**M21 减益转移**](../src/vscripts/omg/mutator_calculus_zones.ts) · Pass a debuff | A target dies with a supported effect belonging to this spell. | Pass the effect to one other eligible enemy within 650 that lacks the same effect. | Preserve remaining time up to 4s. Transfer cooldown 0.5s. A dispelled effect cannot pass and an existing copy cannot be overwritten. See the [eligible sources](#specific-source-lists). |
| [**M22 协同施法**](../src/vscripts/omg/mutator_calculus_zones.ts) · Allied origin | Cast with a living ally near the original aim. | After 0.18s, project the same spell once from the ally closest to that aim at 50% power and 50% control duration. | The ally must be within 1,400 of the aim and at least 120 from the caster. 3s cooldown. Eliminate escorts to deny a boss its second origin. |
| [**M23 连招终结**](../src/vscripts/omg/mutator_apex_laws.ts) · Sequence finisher | Within 8s of the first spell, complete a second spell and then cast the M23 skill. | After 0.12s, the finisher also projects from the first aim toward the second at 60% power and 50% control duration. | A completed M07 link can supply the second step. At most one step per frame. A unit spell reuses the second enemy or seeks one within 600 of that aim. The owner must finish. |
| [**M24 溢出储存**](../src/vscripts/omg/mutator_apex_laws.ts) · Save overkill | Kill an eligible enemy with this spell and deal more confirmed damage than its pre-hit HP. | Store the full excess up to **240**. A subsequent qualifying spell hit on a hero, boss, leader, promoted elite or Mirage adds the full reserve to that hit. | Wait 0.20s after a deposit. Other damaging spells can spend it. Leaders, persistent units, structures, the Heart and training dummies cannot fund it. With M30, a successful transfer can direct the payout. |

### Boundaries, dispels and escapes

| Mutator | Trigger | Effect | Limits and play |
| --- | --- | --- | --- |
| [**M26 出圈缠绕**](../src/vscripts/omg/mutator_apex_laws.ts) · Break the tether | A damaging impact or eligible debuff anchors the victim at its current position. | Moving more than 320 from the anchor during the next 4s snaps the tether and roots for 0.9s. | One active tether per skill, 5s cooldown. Stay inside the ring or dispel the marker before leaving. |
| [**M28 叠霜碎冰**](../src/vscripts/omg/mutator_apex_laws.ts) · Freeze and shatter | Successive hits at least 0.20s apart add frost. | One or two stacks slow by 10% or 20% for 4.5s. The third direct hit consumes frost and freezes for 1s, or 0.45s against a boss or Commander. | Another hit from the same owner after at least 0.10s of freeze shatters it. Up to 5 others in 425 gain one stack. Spread alone cannot freeze or shatter. |
| [**M29 提前引爆**](../src/vscripts/omg/mutator_olden_laws.ts) · Resolve early | Hit a target with a qualifying live damage effect from another source or the caster’s M17 seal. | Settle one supported effect early, consuming it. | A target can trigger once per 4s. An empty attempt leaves the trigger ready. Check the [eligible sources](#specific-source-lists) before relying on an item. |
| [**M30 击杀传印**](../src/vscripts/omg/mutator_olden_laws.ts) · Pass marks | The owner kills an ordinary enemy carrying the spell’s mark. | Move up to 3 existing native counters to one unmarked priority enemy within 650. | Preserve remaining duration up to 6.5s. Transfer cooldown 0.75s. The rule needs the spell’s own counters. Can direct M24’s next payout. |
| [**M31 驱散回收**](../src/vscripts/omg/mutator_olden_laws.ts) · Convert a dispel | Remove a positive effect from one enemy within 340 of the spell’s aim. | Store one cleanse for 8s. The next eligible support spell dispels debuffs from its friendly recipient. | One attempt every 4.5s. A failed dispel gives no charge. The friendly cleanse is a basic dispel. M17 can spend the charge instead to waive its HP cost. |
| [**M32 施法护壳**](../src/vscripts/omg/mutator_olden_laws.ts) · Protect a cast | Begin winding up or channeling an eligible spell. | Block one incoming enemy hit worth at least 3.5% max HP during the cast. | Lasts only for the cast, up to 5s. Cooldown 7.5s. Small hits pass through without spending the shell. HP loss bypasses it. A block can trigger M15. |
| [**M33 路线封锁**](../src/vscripts/omg/mutator_lines.ts) · Draw a boundary | Cast at a point or enemy. The first line runs from caster to aim. Within 12s a new cast instead connects the previous aim to the new one. | For 3s, entering or crossing the line roots each enemy once for 0.9s. M18 can trigger the root by pulling an enemy inside. | Width 270, length up to 1,800, maximum 16 targets. Endpoints less than 80 apart create a 500-unit segment along facing. A recast replaces the line. Stationary enemies receive no expiry hit. |
| [**M34 冲刺回返**](../src/vscripts/omg/mutator_olden_laws.ts) · Return from a dash | Use a qualifying dash and move 120–3,500 from the launch point. | After 0.55s return to the start if movement remains safe. | 5s cooldown. Channeling or inability to move cancels the return. Aim for an impact you want to leave immediately. |

### Recovery from attacks and casts

Each learned skill counts separately. Break pauses progress. Death, battle end or replacing the skill or its rule clears the count. Practice gives no progress.

| Mutator | Trigger | Effect | Limits and play |
| --- | --- | --- | --- |
| [**M35 普攻恢复**](../src/vscripts/omg/mutator_olden_laws.ts) · Recover health | Land 8 attacks on enemies in combat. | Heal the owner for **24 HP**. | Only the owner’s attacks count. The extra attack from M14 cannot advance this counter. |
| [**M36 施法回法**](../src/vscripts/omg/mutator_olden_laws.ts) · Recover mana | Complete 3 real casts in combat. | Restore **14 mana** to the owner. | Only the owner’s casts count. Items, toggles and projected spells grant no progress. |

## Who can roll each family

The [pool flags](../data/omg/ability_mutator_pools.jsonl) allow **20** Commander rules, **9** early enemy hero rules, **16** champion rules and **10** boss rules. The [enemy selector](../src/vscripts/core/enemy_cm_encounter_spawner.ts) excludes M21, M24 and M30 because a single opposing Commander offers no second target for a transfer or later overkill payout. This leaves **6** rules for tiers III–IV and **16** for tiers V–VI before checking skill compatibility. The table shows these effective pools.

| Mutator | Commander | III–IV enemy | V–VI enemy | Act boss and Sovereign |
| --- | --- | --- | --- | --- |
| M02 蓄能施法 | Yes | — | — | — |
| M03 弹道回返 | Yes | Yes | Yes | — |
| M04 施法移步 | Yes | Yes | Yes | — |
| M07 落点连线 | Yes | Yes | Yes | — |
| M13 攻发技能 | Yes | — | Yes | — |
| M14 法术附击 | Yes | — | Yes | — |
| M15 反制施法 | Yes | — | Yes | — |
| M16 护盾反震 | — | — | Yes | Yes |
| M17 扣血施印 | Yes | — | Yes | — |
| M18 引力牵引 | Yes | Yes | Yes | — |
| M20 延迟爆发 | — | — | Yes | Yes |
| M21 减益转移 | Yes | — | — | — |
| M22 协同施法 | — | — | — | Yes |
| M23 连招终结 | Yes | Yes | Yes | Yes |
| M24 溢出储存 | Yes | — | — | — |
| M26 出圈缠绕 | — | — | — | Yes |
| M28 叠霜碎冰 | — | — | Yes | Yes |
| M29 提前引爆 | Yes | — | — | — |
| M30 击杀传印 | Yes | — | — | — |
| M31 驱散回收 | Yes | — | Yes | Yes |
| M32 施法护壳 | Yes | — | Yes | Yes |
| M33 路线封锁 | Yes | Yes | Yes | Yes |
| M34 冲刺回返 | Yes | — | Yes | Yes |
| M35 普攻恢复 | Yes | — | — | — |
| M36 施法回法 | Yes | — | — | — |

## Skill compatibility

The [shared catalog](../src/vscripts/shared/omg_mutation_shared.ts) checks the skill’s traits before a roll. The table covers selection. Each effect must also meet its combat trigger.

- **Active** means an enemy or ally target, a point, a vector, an offensive no-target spell or a no-target buff. **Aimed** means enemy target, point or vector. **Control** includes debuffs. **Periodic** means a skill tagged for continuing damage. **Orb** means a basic attack modifier.
- **Standard** exclusions are passives, toggles and orbs. **Replay** exclusions also rule out skills tagged for clone restrictions, summons and dashes. A plus sign in the exclusions column adds to that list.
- The [affinity multiplier](../data/omg/ability_mutator_pools.jsonl) applies once if the skill has any favored trait. All family base weights are 1. The multiplier adjusts a weighted draw, with no change to the equipped effect.

| Family | Required traits | Exclusions | Favored traits | Affinity |
| --- | --- | --- | --- | --- |
| M02 | Active with cooldown ≥2s | Standard + channel and replay ban | Aimed | ×1.30 |
| M03 | Enemy target or point, damage and projectile speed. Dragon Slave can qualify without the speed tag. | Replay + channel, periodic and vector | Projectile speed | ×1.25 |
| M04 | Enemy target or point, channeled | Replay + vector | Point | ×1.40 |
| M07 | Aimed | Standard + channel and dash | Point | ×1.35 |
| M13 | Enemy target or point, cooldown ≥2s, damage or control | Replay + channel and vector | Enemy target | ×1.40 |
| M14 | Damaging active | Standard + summon | Area | ×1.30 |
| M15 | Enemy target or point, cooldown ≥2s, damage or control | Replay + channel and vector | Control | ×1.30 |
| M16 | Damaging active | Standard + summon | Area | ×1.30 |
| M17 | Damaging active | Standard + summon | Periodic | ×1.30 |
| M18 | Native impact radius with point or offensive no-target aim | Standard + summon | Area | ×1.35 |
| M20 | Periodic damage on an active or toggle | Passive and summon | Periodic | ×2.20 |
| M21 | Supported debuff source | All unlisted effects | Control | ×1.80 |
| M22 | Enemy target or point | Replay + channel and vector | Point | ×1.80 |
| M23 | Enemy target, point or offensive no-target | Replay + channel and vector | Point | ×3.00 |
| M24 | Damaging active | Standard + summon | Area | ×1.35 |
| M26 | Damaging active | Standard + summon | Control | ×1.60 |
| M28 | Damage on active, orb or toggle | Passive and summon | Periodic | ×1.45 |
| M29 | Damage on an active or orb, plus an available setup source | Passive and summon | Enemy target | ×1.80 |
| M30 | Supported counter source | All unlisted counters | Periodic | ×1.50 |
| M31 | Active | Standard | Ally target or no-target buff | ×1.50 |
| M32 | Active with cast point or channel | Standard | Channel | ×1.40 |
| M33 | Aimed | Standard | Control or point | ×1.50 |
| M34 | Active dash | Standard + channel | Dash | ×1.55 |
| M35 | Innate, passive, orb or toggle | — | Proc passive or orb | ×1.30 |
| M36 | Innate, passive, orb or toggle | Kits without a castable spell | Aura or stat passive | ×1.30 |

### Specific source lists

The [effect registry](../src/vscripts/shared/mutator_sources.ts) matches the producing spell and its actual modifier. A skill name on this list alone cannot make an expired, missing or different status eligible. Several reworked skills use different effects from their standard Dota versions.

| Family | Eligible sources | What qualifies |
| --- | --- | --- |
| M21 | Lion Hex, Shadow Shaman Hex, Poison Touch, Corrosive Haze, Venomous Gale, Viper Strike, Fire Spirits, Spawn Spiderlings, The Calling, Land Mines and Nether Swap | Only the registered timed effect can pass. For example, Nether Swap passes its associated armor effect. The displacement is not repeated. |
| M29 | Fire Spirits, Spawn Spiderlings, Fire Remnant, Venomous Gale, Scatterblast, Fiery Soul, Spirit Vessel, Starforge or the owner’s M17 seal | The seal takes priority. Otherwise consume one listed ongoing effect from a different allied source. Spirit Vessel uses the maximum HP recorded when the burn was applied or refreshed. Each remaining tick keeps its flat and percentage damage separate. The hit cannot supply its own damage effect. |
| M30 | Fury Swipes, Jingu Mastery, all three Shadowrazes and Shadow Poison | Move the source spell’s own counters from the defeated enemy. Eligibility depends on the equipped skill and the presence of its own mark. |

**Native overlap.** The catalog explicitly blocks M03 on Laguna Blade, M14 on God’s Rebuke, Sleight of Fist and Boundless Strike, M18 on Vacuum, Reverse Polarity and Black Hole, M31 on Fortune’s End and M32 on Refraction. Some similar effects elsewhere in the kit reduce offer weight instead.

## Cross-skill combinations

Each [pair](../src/vscripts/shared/omg_mutation_shared.ts) requires two different spells on one caster. The partner’s trigger still applies.

| Pair | What the first effect contributes | What the second effect can do |
| --- | --- | --- |
| M07 + M23 | Finish a link while one step is recorded. | Supply step two. The triggering spell and the link count at most once in the same frame. |
| M18 + M33 | A pull carries an enemy into an active line. | Trigger its root immediately, subject to the per-line hit limit. |
| M29 + M17 | Land a hit on the caster’s own live seal. | Break the seal early, resolving its stored damage and silence. This uses the M29 opportunity for that target. |
| M30 + M24 | Transfer native stacks onto a priority enemy. | Reserve the next payout for that recipient while its marker remains active. A transfer creates no extra damage to deposit. |
| M31 + M17 | Hold a charge from a successful dispel. | Spend the charge to cover the next eligible seal’s HP cost. It is then unavailable for a friendly cleanse. |
| M32 + M15 | Block a heavy hit while casting. | Remember the attacker for up to 5s. Once the protected cast ends, try a normal paid response if the source is still legal. |

### Worked examples

| Situation | Calculation | Decision |
| --- | --- | --- |
| M02 on a spell with an 8s cooldown | Ready at 0s, leave it unused until 8s to gain one extra cast. Spend both and wait for normal recovery before banking again. | Hold for an approaching wave or spend early to prevent an enemy cast. |
| M17 with 100 current HP | Without a dispel charge the mark costs 6 HP. Eligible hits of 30 and 20 against a healthy enemy store 20 magical damage. | If the enemy may never cast, arrange an M29 trigger before the seal expires. |
| M20 with three qualifying hits of 10 | The first two deal 5 each. The third deals 10 plus 10 held, for 30 total across the three hits. | Preserve enough HP for the delayed hit. A dispel can bring payment forward. |
| M24 with a 55.25 confirmed killing hit on 20 HP | Store 35.25. After 0.20s a qualifying hit of 40 against a priority target becomes 75.25 before that hit’s defenses. | A weakened troop can supply the excess. A fight with only a surviving boss cannot. |

### Mutators against edicts

These matchups depend on positioning and timing. They are separate from the six explicit interactions above.

| Enemy edict | Your mutator | How to use it | Limit |
| --- | --- | --- | --- |
| 蓄力重击 (`ENRAGE`) | M31 | Dispel a charging holder before its heavy attack. Removing a charge can also earn a friendly cleanse. | The holder can charge again. |
| 寒霜烙印 (`CRYO_BRAND`) | M31 | Remove an enemy buff, then use an eligible support cast to cleanse the affected ally. | Removing the enemy buff alone does not clear allied frost. |
| 分层重甲 (`IRON_BULWARK`) | M14 | Combine a regular Commander attack with spell damage and active item damage. | The extra attack skips the normal attack cooldown. It cannot supply the edict's regular-attack condition. |
| 远距壁垒 (`KEEP_OUT`) | M34 | Dash close to deliver a short-range hit, then return to safety. | A delayed hit may occur after returning to the weaker distance band. |
| 血债延迟 (`BLOOD_LEDGER`) | M32 | Use the protected spell to pressure the chalice before payment. | The shell cannot block deferred HP loss. A 2.5 hit leaves 1.25 in debt before any payments. |

## Acquisition and prices

### Commander and Bazaar

After choosing ordinary spoils, resolve the [Commander skill reward](forge-and-bazaar.md#round-skill-draft) before advancing. Milestones place the Commander reward between the challenge payout and the Bazaar. Round 34 places it before the victory screen. A retry earns no extra hand.

The default hand has five native skills. The first is free. Confirm a destination and pay the shown gold price, or skip to keep the current kit. A skip banks one free redraw up to a total of three, except on the final round. Replacing a skill discards its mutation without a Score refund and closes any pending purchase undo.

Spend Score on mutations in the [Skill Bazaar](../src/vscripts/core/skill_bazaar.ts). Open it with **F7**. Each equipped skill can carry one rule. The permanent innate and filled passive slots also qualify. A rule on an untrained skill activates at its first rank. Changing the rule resets its counters and preserves the skill's native rank.

| Purchase | Score | Conditions |
| --- | --- | --- |
| First rule on the innate or an extra passive | 160 | Innate or filled passive slot 2–3 |
| First rule on a basic spell | 190 | An eligible empty Q/W/E/D mutation slot |
| First rule on an ultimate | 240 | An eligible empty R/F mutation slot |
| Replace a rule | 25 | Any different eligible rule on a modified skill |
| Refresh | 0 / 0 / 30 / 60 / 120 / 240 | Two free per market. Each subsequent refresh costs 240 after the schedule reaches it. |

The [market configuration](../data/balance/omg_and_bazaar.toml) controls prices, shelf roles, offer weights and the two recovery effects. Changing the kit rebuilds eligible offers. Reordering keys keeps the cards and updates their targets. A skill swap never grants extra refreshes. At the start of each milestone, carried Score earns a 15% bonus, rounded down. Outside combat you can undo the last eligible mutation purchase. Combat purchases are final, and the Mirage duel locks mutation purchases. Exchange Score for Forge Tokens in Body Forge (N).

| Offer | How choices are selected |
| --- | --- |
| Cells 1–2 | Prefer different equipped skills and open mutation slots. |
| Cell 3 | Prefer a rule supported by the Commander’s equipment or other equipped rules. |
| Cell 4 | Prefer a different way to play, including replacements on occupied slots. |
| Cell 5 | Feature a compatible option. An unclaimed Mirage prize takes priority. |
| Cells 6–9 | Cells 6–8 favor skills still missing from the shelf and empty mutation slots. Cell 9 draws from all remaining eligible rules. |
| Weighting | The [offer logic](../src/vscripts/core/mutator_offers.ts) ranks candidates by shelf purpose, then draws within the highest-ranked group. A supported rule can receive ×1.8 weight, a pair on a different skill ×1.7 and recognized native overlap ×0.30. |
| Availability | M29 needs a different eligible damage source, such as M17 on a second skill, Spirit Vessel or Starforge. M36 needs an equipped spell capable of a real cast. Losing the setup can disable a purchase or leave an installed rule idle. |
| Refresh memory | A manual refresh gives unsold cards lower priority. If nothing new appears, the old offers, Score, refresh allowance, random state and undo opportunity stay intact. |

### Other paths and opponents

| Recipient | Rules |
| --- | --- |
| [Mirage stake](../src/vscripts/core/mirage_duel_spawner.ts) | The door previews a rule for a learned skill. After a win, keep the target through the skill reward to claim the free rule in the featured cell of F7. Replacing the target forfeits the prize. The claim survives refreshes until you buy a rule on that skill or leave the milestone market. A missing M29 setup can be restored by equipping a supported item. M36 needs a castable spell. If no rule fits at the duel, a win gives 200 extra Score. |
| [Ordinary enemy hero](../src/vscripts/core/enemy_cm_encounter_spawner.ts) | The encounter tier limits modified skills on each hero. A previewed rule needs a legal spell. Other skills stay native when no eligible choice exists. |
| [Act boss](../src/vscripts/omg/omg_arbiter.ts) | The encounter rolls a shared family that fits at least one spell in the leader's visible kit. Each spell uses that family when compatible. An incompatible spell can fall back to a suitable boss rule, preferring M20 then M26, or stay native. |

[Enemy hero tiers](../data/encounters/hero_encounter_tiers.jsonl) determine the maximum number of modified skills. Door type and tier jointly set the edict budget. A dash means no twin.

| Encounter tier | Leader maximum | Twin maximum | Eligible list |
| --- | --- | --- | --- |
| I | 0 | — | None |
| II | 0 | — | None |
| III | 1 | 0 | Early enemy hero |
| IV | 2 | 1 | Early enemy hero |
| V | 3 | 2 | Champion |
| VI | 4 | 3 | Champion |

### Variant identifiers

Variant IDs use `<baseAbility>:<M code>`, for example `lina_dragon_slave:M03`, parsed by [omg_mutation_shared.ts](../src/vscripts/shared/omg_mutation_shared.ts). M29 and M36 eligibility is verified against the equipped kit and equipment.
