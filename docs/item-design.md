# Equipment choices in Outworld Tavern

Buy equipment in **F4**. Cards summarize what an item does. Hover for its values, triggers, limits and any additional effect shown under a gold heading. Numbers below are base values before **器威** and defenses. See [shop.json](../data/items/shop.json) and [historical.json](../data/items/historical.json) for all 157 purchases, [the tuning guide](item-potency.md) for scaling and [equipment stats](static-stats-items.md) for attribute accounting.

[Commander Aegis](../src/vscripts/core/commander_aegis.ts) tracks available run respawns separately from equipment; buying or refreshing gear cannot supply extra charges.

## How passives work

Neutral passives have no independent cooldown. On-hit damage can scale with every eligible hit. Control, spell blocks and death saves have separate requirements. Durations still define how long a spell lasts, how quickly an enemy must be hit again or when a delayed attack resolves. Active uses retain their own cooldowns.

| Item | How to earn the effect | How to spend it |
| --- | --- | --- |
| 碎颅锤 | Every eligible landed attack rolls for a bash. After a stun, all hammer carriers share the victim’s recovery count. | A successful bash during a stun or recovery still deals damage and adds an attack-based hit. Three unstunned hits at base allow a subsequent bash to stun again. |
| 深渊之刃 | Overwhelm pierces debuff immunity, deals 48 base physical damage, applies 1 pursuit stack and can blink a melee wielder into position. Each direct damage instance against a target adds 1 per-target pursuit stack (`pursuit_max_stacks = 4`, `pursuit_window = 4s`, `pursuit_icd = 0.1s`, refreshing duration; AoE/cleave never wipes stacks on another target). | At 4 stacks, the next direct hit consumes all 4 layers for `45%`–`75%` of average attack damage per layer (`180%`–`300%` AD at 4 layers) as physical damage and cuts Overwhelm’s remaining cooldown by `10%`–`15%` per layer (`40%`–`60%` at 4 layers, clamped `<= 85%`). |
| 恐鳌之心 | Restores 1.6% max HP/s and grants a single flat `heal_amp_pct` (`40%` base, cap `62.5%`, stacking additively across copies and Sabatons) while banking combat recovery every `0.5s` against deployment HP/MP pools. | Once banked recovery reaches the HP (`150%`) or MP (`75%`) threshold with an enemy in 500 units, Ventricular Shock spends 20% HP (nonlethal) to deal 60% deployment max HP magical damage. |
| 疯狂面具 | Each hit steals 5 attack speed for 10 seconds, up to 250, and refreshes the duration. The Mask also grants 25% attack lifesteal. | Changing targets removes the old slow. You keep half your stolen speed if the previous target is alive and all of it after a kill. |
| 智灭 | Hit unsilenced targets to build toward a silence. | Hits while the victim is silenced steal available mana and deal extra damage. |
| 亲王短刀 | Paid spell casts charge a hex. A hit on a hexed enemy marks it. | Cast a spell before the mark expires to damage that enemy. |
| 神镜盾 | Attack hits grant one charge and spell casts grant two. Store the strongest qualifying magical hit while charging. | Spend eight charges to block an eligible targeted spell. Casting sends a stored hit back to its source. |
| 凤凰余烬 · 不朽尸王的头盔 | Start combat with a limited reserve shared by same-name copies. | A lethal hit spends one save. Ash restores health and non-ultimate cooldowns. The Helm gives a final fighting window. Refreshing gear restores neither reserve. |

## Backpack combinations

All nine ordinary slots are active from the start. The three backpack slots (6–8) grant stats and passives and allow item casts. The two special slots (15 and 16) take historical neutrals, with Travel Boots II also allowed in slot 15. Passive [boss relics](boss-relics.md) occupy up to three independent passive slots (`F7`).

[Spoon's Stash · 斯布恩的秘藏](../src/vscripts/items/ot_timewarped_items_f.ts) rewards arranging activations across the two rows. In combat, use a backpack active and a differently named active from the main or special slots within five seconds, in either order. For example, a melee Commander can close the gap with Abyssal Blade from the main row, then fire Shiva's Guard from the backpack at point-blank range. The pair restores 10% of missing health and 15% of missing mana at base.

Only the latest unpaired item cast counts. Hero spells and toggles leave it alone. A completed pair, death or the end of combat clears it. A build with few active items may prefer another defensive piece.

## The armor decision

| Purchase | What the player can do | Payoff before item potency and defenses |
| --- | --- | --- |
| 毁灭灵球 · Orb of Destruction | Hit an enemy, then push it away or let it chase you. The target has a visible mark. | The orb slows on hit. A living target explodes after 2 seconds for **11** magic damage to itself and up to 3 other enemies within 275 range. Moving 180 from the mark triggers **23** plus 135% of the marking hero’s primary attribute early. Other hits during the fuse immediately deal **11** to their targets. |
| 黯灭 · Desolator | Hit multiple enemies before they die, then carry the accumulated armor reduction into later fights. | The base reduction is 8 for 7 seconds. Qualifying kills deepen the reduction by 0.5 each, up to 32 additional points of armor reduction while equipped. |
| 寂灭 · Stygian Desolator | Focus on a single injured boss. Switching targets or leaving a gap over 3 seconds interrupts the chain. | Four hits trigger **28** physical damage plus 6% of missing health, with the extra part capped at **64** plus 145% of attack damage. The next hit starts another chain. |

Only Desolator applies armor reduction. With 40 primary attribute, the orb’s displaced blast deals **77** per victim at base. With 80 attack damage, Stygian’s missing-health component can reach **180**, for **208** total on a sufficiently wounded target. These examples illustrate how different investments affect the ceiling.

## Equipment synergies

Each item effect works independently. The pairs below highlight natural mechanical synergies across slots 0–8, 15 and 16:

| Handbook entry | Pair | How the two effects interact |
| --- | --- | --- |
| 连击续航 | 鱼叉 + 撒旦之邪力 | Use Harpoon to close the gap and reset the echo cooldown. The follow-up attacks can benefit from Satanic's lifesteal. |
| 推离引爆 | 毁灭灵球 + 通灵头带 | Mark first. The push can cross the orb threshold. The headband separately measures how far apart the two units end up. |
| 重甲追斩 | 黯灭 + 寂灭 | Armor reduction improves the physical fourth hit. Changing targets to collect Desolator stacks competes with the current Stygian chain. |
| 贴身蓄热 | 穷鬼盾 + 火焰斗篷 | Repeated hits grant a barrier. Taking attack damage from nearby enemies also builds heat for the cloak's burst. |
| 低血反攻 | 吸血鬼獠牙 + 骑士剑 | Below half health, attack an enemy with a higher health percentage. Recovering to 70% grants a barrier and a follow-up strike. |
| 远射穿透 | 望远镜 + 弩炮 | Start with an enemy-targeted spell at 500 range or further. The spell hits and slows the target's attacks. Fire from at least 450 range to strike enemies behind it. |
| 回蓝快攻 | 奥术指环 + 加速护符 | Use the ring, cast a mana-consuming spell within 4 seconds for both refunds, then attack within 3 seconds for extra physical damage. The ring alone allows 8 seconds. |
| 换手补给 | 斯布恩的秘藏 + 希瓦的守护 | Put Shiva’s Guard in the backpack and follow it with an active from another row. |
| 封喉窃法 | 智灭 + 血棘 | Silence the target first and drain it with attacks. |
| 追击破绽 | 深渊之刃 + 破天之矛 | Disarm the target and stack Abyssal Blade’s 4-layer pursuit mark to detonate while banking disarm hits. |
| 聚能连射 | 魔力箭袋 + 达贡之神力 | Use Dagon, then cast a costly spell to reload the beam and fuel the next one. |
| 潮汐折光 | 潮汐法珠 + 神镜盾 | Two different paid spells form a barrier while charging the next spell block. |
| 跃步突袭 | 疾风披肩 + 迅疾闪光 | Attack, blink far enough from that position, then attack again for both movement bonuses. |

## Companion index

The [shop](../data/items/shop.json) and [historical catalog](../data/items/historical.json) store each companion's values, policies and `companionText` with its parent effect. The [catalog loader](../scripts/tavern/item_catalog.py) creates the modifier binding. The four scripts below define target selection, event order and trigger conditions. [Boss relics](boss-relics.md) use a separate catalog.

### Equipment with overlapping effects and standard shop items

13 entries · [Combat rules](../src/vscripts/items/ot_relic_crossroads.ts)

| Shop name | Trigger and effect |
| --- | --- |
| 漩涡 | Focus attacks on one enemy. A paid spell discharges the stored hits into that target. Native lightning can still jump between enemies. |
| 毁灭灵球 | Displace the marked target for a stronger, earlier explosion. Further hits deal immediate damage without moving the mark. |
| 寂灭 | Keep attacking one wounded target to earn a fourth-hit finisher. |
| 林野长弓 | Each rear hit converts part of attack damage to a bonus magic hit. Each frontal hit slows the enemy’s attacks. |
| 魔力箭袋 | Grants true strike and bonus magic damage against targets without magic immunity. Casting a spell trims the quiver’s cooldown or, if ready, the last active item’s cooldown. Casting a nonrefreshable item clears that target. |
| 行巫之祸 | Dispel a group after it has spent mana. Each target's missing mana determines the extra hit. |
| 秘术师铠甲 | Maximum mana at activation sets the size and per-hit limit of a barrier that alternates physical and magical blocks. |
| 海盗帽 | Paid bounties grant limited bonus gold and increase damage on a follow-up strike. |
| 远行鞋 II | Time without taking enemy damage stores charges. The next attack spends them on physical damage and a slow. |
| 微光披风 | Cast after protecting an ally to reduce attack damage around the protected unit. |
| 圣洁吊坠 | Accumulate the listed spell cost, up to 240 per cast. Each 120 gives two charges and the remainder carries forward. A full locket earns no progress. |
| 风之杖 | A successful cyclone pulses damage around the suspended unit and spares the unit itself. |
| 破天之矛 | Bank hits on the disarmed enemy and collect the damage when the disarm ends. |

### Early and midgame equipment

20 entries · [Combat rules](../src/vscripts/items/ot_relic_openers.ts)

| Shop name | Trigger and effect |
| --- | --- |
| 穷鬼盾 | Take three attacks in a short window to gain a barrier. |
| 寒铁钢爪 | Finish the chopped target quickly or keep attacking the same leader for missing-health recovery and a follow-up strike. |
| 天鹰之戒 | Focus one enemy to refill mana. Overfill turns into a barrier. |
| 奥术指环 | Recover part of the next paid spell's cost after activation. |
| 臂甲 | The lowest attribute improves the post-cast barrier. |
| 魔童之爪 | Every attack crits. Open on a healthy new target for additional damage. A paid spell prepares another opener. |
| 精华指环 | Gain a barrier and recover a portion of missing health measured two seconds after use. |
| 吸血鬼獠牙 | Bite an enemy with a higher health percentage and heal from damage dealt. |
| 崎岖外衣 | Activate before a nearby enemy attacks for a barrier, a follow-up strike and an enemy attack penalty. |
| 加速护符 | Follow an active item with a spell for a mana refund and a follow-up strike. |
| 巨神残铁 | Taking magic damage primes an armor-based counterattack. |
| 网虫腿 | Move away from the activation point to root on the next qualifying attack. |
| 骑士剑 | Fall to half health and recover to 70% for a barrier and a follow-up strike. |
| 天诛之咒 | Strike the most recent attacker to return part of the hit. |
| 不朽尸王的头盔 | Once per round, fight on at 1 HP after a lethal hit. Each hit prepares the next strike. Nearby enemy hero or boss deaths extend the window. Buildings cannot be targeted. Expiry deals lethal damage. |
| 智灭 | Build silence on unsilenced targets, then deal extra damage and steal mana on every hit during silence. |
| 怨灵之契 | After placing the totem, collect souls from kills or repeated attacks on heroes and leaders. Incoming damage consumes one for health and mana. |
| 五锋长剑 | Every fifth hit splits into extra blades. The blades share an attack-based bonus and unused blades converge on the primary target. |
| 恶牛角 | Run through the crowd once per enemy to deal impact damage and slow it. |
| 亲王短刀 | Earn a hex by spending mana on spells. Hit a hexed enemy, then cast a spell before the mark expires. |

### Movement, timing and late equipment

20 entries · [Combat rules](../src/vscripts/items/ot_relic_vault.ts)

| Shop name | Trigger and effect |
| --- | --- |
| 闪灵 | Hold position after the stationary dispel for a barrier. |
| 忍者用具 | Distance from the smoke origin powers the first ambush attack. |
| 平世剑 | Strike a foe with more maximum health to exploit the difference. |
| 浩劫巨锤 | Each nearby enemy on activation strengthens the follow-up strike. |
| 无知小帽 | With little mana left, physical damage restores mana. |
| 神妙明灯 | Crossing the low-health threshold slows nearby attackers. The dispel and heal require separate recovery to rearm. |
| 永恒遗物 | Mark a controlled enemy. Follow-up hits against controlled enemies deal immediate damage. Continued control increases the first detonation. |
| 法术棱镜 | Cast while other active abilities cool down to recover mana per cooling ability. |
| 火焰斗篷 | Accumulate heat from nearby attacks. Every third charge releases a capped burst. |
| 风暴宝器 | Spells that cost mana strike nearby enemies with lightning. Distant spell damage also triggers retaliation against the caster. |
| 三元重戟 | Attack, cast and take damage within five seconds in any order for healing, mana and a follow-up strike. |
| 天崩 | Position for the delayed aftershock, which follows the wielder. |
| 弩炮 | Fire from long range to pierce enemies behind the primary target. |
| 极 | Missing health and the highest attribute together power a risky attack. |
| 神镜盾 | Charge a targeted block through attacks and casts. Store the strongest magical hit while charging and cast to send it back. |
| 原力鞋 | The pushed unit slows nearby enemies on arrival. |
| 先哲之石 | Attack different targets in the revealed area for one bonus per target. |
| 暗影邪典 | A successful banishment sets up an allied heal or an enemy hit on return. |
| 巨人之戒 | Walking reduces nearby enemies' attack speed after the required distance. Large jumps are excluded. |
| 林地神行靴 | Keep covering ground each second of the active to heal. |

### Situational equipment

19 entries · [Combat rules](../src/vscripts/items/ot_relic_outlands.ts)

| Shop name | Trigger and effect |
| --- | --- |
| 撕裂之鞭 | The first attacks after use can lash another nearby enemy. Consecutive hits against a lone target gain damage. |
| 通灵头带 | The increase in distance after a push determines the hit. |
| 食人魔海豹图腾 | Nearby enemies on landing determine the size of the barrier. |
| 殁境法杖 | The first spell after using the staff restores a share of maximum health. |
| 双面币 | Casting refills the lower of the current health and mana percentages. Ties favor mana. |
| 烈风护体 | Attackers slow during the active. Repeated attacks can build a barrier. |
| 雷火弹 | A distant attack weakens its source. |
| 致残之弩 | Attacking the shot’s target refunds cooldown. Completing the reload also produces a physical hit. |
| 烈士鳞甲 | Absorb magical damage to earn immediate healing. The active doubles progress. |
| 皮洛士斗篷 | Defeat the marked target before the link expires to heal missing health. |
| 祭礼长袍 | A nearby kill damages a limited number of enemies around the victim. |
| 望远镜 | Cast on a distant enemy for a physical hit and an attack speed penalty on the target. |
| 德尊血式 | The most recent paid spell loads the next attack with mana-based magic damage. |
| 简朴短帽 | Leaving stun or silence converts part of damage taken under control into a barrier and a counterattack. |
| 幻术师披风 | Creating the illusion lets the real wielder dodge projectiles and gain a barrier. |
| 艾维娜之羽 | Move far enough after low-health takeoff to heal once per flight. |
| 剥皮血囊 | Kill ordinary enemies or focus one leader for four hits during the 9s active. Attacking a hero or leader spends previously earned charges. A charge earned on that hit stays for the next one. |
| 回响之笼 | Slow the attacks of three distinct attackers within 4s. A single leader can also trigger the slow by dealing at least 18% of the wearer’s maximum HP in two or more damage events within 4s. |
| 超维视界怀表 | Leave a gap between casts to gain a barrier based on maximum mana. |

## Trigger and balance details

- The [shared companion modifier](../src/vscripts/items/ot_relic_core.ts) subscribes only to events each item uses. Each item name gets one companion per carrier. Weak illusions cannot trigger it. Kill subscriptions exclude illusions. The active combat gate applies to companion effects.
- Contact events resolve on landed hits. A pending delay is scheduled when the effect starts. Some movement checks sample positions during the effect, so brief movement between samples can be missed. Round boundaries destroy temporary effects, clear displayed counts and invalidate stored targets. A depth guard prevents synchronous bonus damage from recursively triggering another companion.
- [Item potency](item-potency.md) applies once. Quiver’s [scripted arrow](../src/vscripts/items/ot_relic_crossroads.ts) supplies the entire bonus. Witchbane still uses a [native attack supplement](../src/vscripts/items/ot_timewarped_items_e.ts).
- Force Field blocks either physical or magical damage first. More damage of the same type passes through until the opposite type is blocked. Pure damage never changes the pattern.
- [Pirate Hat](../src/vscripts/core/enemy_kill_bounty.ts) grants **1 whole gold** (`ot_creep`) upon completing **4** qualifying creep kills (up to 5 buffed creep strikes with potency) and **1 whole gold** on the first hero or boss kill (`ot_leader`, capped at **2 gold** with potency). This gives up to **2 extra gold** per combat at base, or **3 gold** at the leader cap. The extra is outside the normal creep cap and requires a positive base payout. The Dire Heart cannot qualify. Swapping the hat keeps the encounter's allowance. Failed hard encounters discard pending gold.
- At the [listed price](../data/items/item_balance_profiles.jsonl) of **31 gold**, Pirate Hat needs 16 full base payouts or 11 full capped payouts to recover its price in bonus gold alone. That comparison excludes resale, Investor’s Blessing dividends and follow-up damage. A late purchase depends heavily on its combat payoff.

## Design references

The pairings illustrate two criteria. One item can create conditions the other rewards, and either item should be useful by itself. Orb of Destruction benefits from forced movement and also detonates against a stationary target. Stygian rewards focusing a wounded target, while Desolator can benefit from spreading hits across an enemy pack.

For background on interactions see [Kritz and Gaina](https://arxiv.org/abs/2502.10304) and [Riot's balance discussion](https://www.leagueoflegends.com/en-gb/news/dev/dev-updated-approach-to-item-balancing/). Compilation alone cannot establish win rates or how often automatic targeting completes the combinations.

Related implementations include [secondary target selection in Shattered Pixel Dungeon](https://github.com/00-Evan/shattered-pixel-dungeon/blob/0fbf411d7e785c4cd99e2459d5361e2c534d65f6/core/src/main/java/com/shatteredpixel/shatteredpixeldungeon/items/weapon/enchantments/Eldritch.java), [heat in Dungeon Crawl Stone Soup](https://github.com/crawl/crawl/blob/852fe7fb8598569440e76e212df390a92d4f42bb/crawl-ref/source/art-func.h) and [timed attacker tracking in Tinker's Satchel](https://github.com/ThinkInvis/RoR2-TinkersSatchel/blob/80cf78011f855c1215b24f43683f763720fcf29d/Items/T1/MotionTracker.cs).
