# Boss relics

Each of the [17 Act Boss kits](../data/items/boss_relics.json) has a signature passive relic. Defeating an Act Boss grants an unowned Boss Relic via [BossRelicController](../src/vscripts/core/boss_relic_controller.ts), independent of the [skill draft](forge-and-bazaar.md#round-skill-draft).

## Equipment and storage

- A newly earned relic fills the first open active slot (`0`–`2`). If all 3 active slots are occupied, it stays in the Commander's owned pool. Each relic can be owned once; relics cannot be purchased, combined, sold or dropped.
- Open **F7** (War-Room) to use the compact 3-slot [Passive Boss Relics dock](../src/panorama/warroom/boss_relics_dock.ts) (`ot_relics.commander` / `ot_cmd_equip_boss_relic`) to assign or clear slots `0`–`2`.
- Boss relics are completely separate from the 11 physical inventory slots (`0–8, 15, 16`) managed by [CommanderInventory](../src/vscripts/core/commander_inventory.ts). Each active relic adds its configured combat value once (when optional Amon valuation is enabled); inactive owned relics contribute zero.
- Historical neutrals can use either physical special slot (`15` or `16`). Slot 15 also accepts Travel Boots II. Commander, Mirage and enemy bosses keep their own physical gear.

## Roster

| UID | Leader | Twin | Relic | Effect |
| --- | --- | --- | --- | --- |
| BR001 | EB001 Sven | EB014 | 圣盾护体 | Gain recurring shields that also clear vulnerability |
| BR002 | EB002 Legion Commander | EB015 | 决斗战旗 | Focus one target for a heavy strike |
| BR003 | EB003 Bristleback | EB016 | 巨兽践踏 | Increase size and health and stomp nearby enemies |
| BR004 | EB004 Tidehunter | EB017 | 回潮甲 | Answer repeated hits with a slowing wave |
| BR005 | EB005 Lich | EB018 | 法力护盾 | Split damage into mana and regain mana on kills |
| BR006 | EB006 Lifestealer | EB019 | 血宴獠牙 | Bank attacks to heal at low health |
| BR007 | EB007 Pugna | EB020 | 虚无灯芯 | Turn spell casts into a mana-draining attack |
| BR008 | EB008 Morphling | EB021 | 攻法交错 | Gain Spell Amp, attack speed, movement speed and damage together |
| BR009 | EB009 Oracle | EB022 | 碎甲重击 | Convert armor into pure damage and strip armor |
| BR010 | EB010 Axe | EB023 | 怒火战躯 | Increase base damage, shorten attack time and periodically clear frost |
| BR027 | EB027 Largo | EB031 | 闪避偏折 | Link evasion, spell dodge and a chance to avoid all damage |
| BR028 | EB028 Tinker | EB032 | 魔能附击 | Add magical damage on each qualifying attack |
| BR029 | EB029 Gyrocopter | EB033 | 三重减伤 | Reduce physical, magical and pure damage continuously |
| BR030 | EB030 Disruptor | EB034 | 奥术刻印 | Bank distinct spell casts at a surviving settlement |
| BR011 | EB011 Ringmaster | EB024 | 谢幕礼帽 | Bounce attacks back to the original target when it is alone |
| BR012 | EB012 Bane | EB025 | 梦魇沙漏 | Retaliate for damaging spells and earn silence through repeated hits |
| BR013 | EB013 Enigma | EB026 | 坍缩星核 | Place a delayed blast and feed it with further attacks |

## Attack and spell triggers

The same event rules apply to the wearer and the encounter owner. The catalog keeps separate boss coefficients. Armor Verdict, Arcane Strike and Curtain Call can pay out on each eligible attack. Duel Standard and Riptide Shell count hits. Feast Fang spends accumulated attacks at low health. Nether Wick stores the most recent spell’s mana cost until the next eligible attack. Nightmare Glass answers each damaging active spell and counts hits from unsilenced casters toward a silence. Collapse Core keeps one pending explosion, adding damage from subsequent attacks without postponing it.

## Implementation

The unified [relic catalog](../data/items/boss_relics.json) owns all 17 relics (including the ten legacy keystones carrying `bitIndex` 0–9 and `iconKey`), linking each permanent `BR` identifier to a leader, gameplay key, localized text, base `values`, `potency`, `bossOverrides` and a distinct `icon` slug pointing to `content/panorama/images/custom_game/boss_relics/<icon>.png` for 2D HUD and tooltip icons. `activeLimit` accepts whole counts from 0 to 3; zero keeps earned relics inactive. [Forge records](../data/balance/body_forge_specs.jsonl) hold direct gameplay Body Forge stat and legendary rows only.

[BossRelicController](../src/vscripts/core/boss_relic_controller.ts) tracks owned relic IDs and the 3 active passive slots (`ot_relics.commander`). [Runtime bindings](../src/vscripts/items/ot_boss_relics.ts) use a private unequipped item only for powers that need an engine source. The Mirage copies the active lineup with player coefficients and its own committed stats. Manta copies, summons and spell proxies receive no relic powers.

For the ten legacy keystone relics, [`modifier_ot_legacy_boss_relic`](../src/vscripts/items/ot_boss_relic_modifiers.ts) acts as a **0-func host** (no `DeclareFunctions` overhead per equipped relic). Active/stat callbacks live only on conditional children when needed:
- Enemy wearers (`BADGUYS`) with `triad_immunity`, `featherward`, or `rubick_legacy` attach a single shared enemy-only `modifier_ot_legacy_boss_relic_stats` child (never attached to the Commander), transmitting `dr`, `eva`, `sp` and `cdr`.
- Commander wearers with `rubick_legacy` attach conditional `modifier_ot_rubick_legacy_cdr` only while that relic is equipped.
- Powers with dedicated active/visual mechanics (`giant_tread`, `fury_body`, `interlaced`, etc.) attach their named child modifiers only while equipped.

BR001 and BR003 share [one maximum HP reading per wearer at deployment](static-stats.md#deployment-hp-and-strength). BR003 adds one Strength reading for real heroes. Equipping gear, reforging or gaining levels in preparation affects the next deployment. An in-fight change, a saved life or the transition to stage two leaves the Commander's current amounts intact. Each arriving boss takes its own snapshot.

Use original units in both the player record and each boss override. With `combatDivisor = 5`, the [converter](../scripts/tavern/numeric_scale.py) maps BR001’s 320 shield points to **64**. BR003 deals `2.2 × deployment STR + 0.045 × deployment maximum HP` before potency and defenses. BR004 deals **70** plus **1** damage per point of positive armor. BR009 deals **72%** of positive armor as pure damage, so 2 armor gives a 1.44 hit. BR005’s minimum mana restoration is **4** (`22 ÷ 5` quantized to exact integer). Enemy boss overrides pass through `roundItemPotencyValue` for rounding parity with player relics.

See [relic tuning](item-potency.md#boss-relics) for base values, boss overrides and potency, and [shared effects](static-stats.md#boss-relics-and-other-shared-effects) for rune settlement and equipment changes.

### Source lifetime

Only the seven triggered powers, Giant Tread, Armor Verdict and Arcane Strike allocate private source items. Each handle stays outside inventory. The other seven powers require no item. The server commits each wearer's coefficients independently. Changing potency updates an existing power without changing its counter. A missing native damage inflictor is rejected before attack classification and produces a single `[OT_RELIC]` warning.

Swaps stage incoming sources and modifiers before retiring displaced ones. A cancelled lethal hit keeps the current binding. Final death, stage retirement and round teardown remove its listeners and cancel pending blasts. The release queue waits until the native damage callback has unwound. A debuff can still hold a source even when the engine reports zero references. Riptide Shell and Nightmare Glass retain their exact handles until purge, expiry or stage cleanup. After the last tracked effect ends, the queue checks native references again before releasing the item through the roster bridge.

No match-wide source sharing is enabled; each wearer owns its private binding and source lifetime (cleaned up via [entity_lifecycle.ts](../src/vscripts/core/entity_lifecycle.ts)). Update `"icon"` in [boss_relics.json](../data/items/boss_relics.json) for 2D HUD and tooltip icons.
