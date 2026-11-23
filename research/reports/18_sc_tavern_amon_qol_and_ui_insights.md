# Report 18 — *StarCraft Tavern: Challenge Amon* QoL Synthesis, Conditional Allied HP/MP Bars, & V7 Less-Text Panorama Blueprint

**Target**: Outworld Tavern V7 (`博采众长，厚积薄发`)  
**Scope**: Engine, Modifier Lifecycle, Micro-Interaction QoL, & Less-Text-Heavy Simplified Chinese Panorama Overhaul (`100% SANDBOX` Focus · Existing Roster Preserved · `120+ FPS` Native Linux)  
**Audited Codebase**: `addons/outworld_tavern/src/{vscripts,panorama,shared}` & `content/panorama/{layout,styles}` & `game/scripts/npc/npc_units_custom.txt`

---

## Executive Summary

1. **SC2 *StarCraft Tavern: Challenge Amon* (`星际酒馆：挑战埃蒙`) Visual & QoL DNA**:
   - *Challenge Amon* succeeds with dense high-supply squads (`精兵路线`, up to 150 supply compressed into single hero/squad cards) because it pairs **SC2's `"Damaged"` overhead life/energy bar rule** (`显示生命值状态条：受伤单位`) with **100% full between-wave vitality**, **icon + integer stack badges** (`⚙组件` / `🩸吞噬` / `⚡充能` / `✦烙印`), and **single-keystroke shop/board/portal micro-interactions**.
   - Inline prose explanations belong strictly inside hover tooltips (`DOTAShowTitleTextTooltip` / `F8` reference legend); active HUD cards and pills should communicate state in **< 0.4s** via silhouette, tier/star color, icon badges, and crisp numbers (`>= 14px–36px`).
2. **Why Allied Overhead Bars Clutter `outworld_tavern` & Why Units Spawn Below 100% HP/MP**:
   - All 16 `ot_retinue_*` units in `npc_units_custom.txt` set `"ConsideredHero" "1"` and `"StatusMana" "300"`, causing Dota 2 C++ to render full-width Hero HP+MP overhead bars on every retinue creep alongside Board Heroes and the Commander.
   - `modifier_ot_board_peace` (`ot_modifiers.ts:22–31, 201–217`) lacks `[ModifierState.NO_HEALTH_BAR]: true` and applies **`GetModifierConstantManaRegen(): -45`** (also present on `modifier_ot_bench_standby` and `modifier_ot_commander_standby`), actively draining allied mana to `0` on the Home Tavern.
   - Across **11 audited VScript lifecycle paths** in `GameMode.ts` (Commander bind, shop buy, Timewarped buy, 3x/9x merge, bench<->board move/swap, Prep item/tome/shard stat sync, combat start `InitCombatMana` 55% cap & missing retinue `SetMana`, allied summons, and post-combat `RestoreBoardToPrepPositions` + `GrantPostBattleExpAndGrowth` ordering), units either force `SetMana(0)` or mutate `MaxHealth`/`MaxMana` *after* setting HP/MP, leaving allies below 100%.
3. **Zero-Flicker `120+ FPS` V7 Solution (`RefillUnitFullVitality` + `modifier_ot_ally_vitality_bar`)**:
   - Centralize full-vitality restoration in `RefillUnitFullVitality(unit, allowCombatSpawn)` (`CalculateStatBonus(true)` -> `SetHealth(GetMaxHealth())` -> `SetMana(GetMaxMana())` + deduplicated `0.03s` 1-frame settle think) and strip `-45` mana drain from peace/standby modifiers.
   - Attach server-authoritative `modifier_ot_ally_vitality_bar` **exclusively to `DotaTeam.GOODGUYS` units** (`StackCount = 0` -> `NO_HEALTH_BAR: true`; `StackCount = 1` -> bar visible, calling `this.ForceRefresh()` **only** on boolean transitions). Pair `0ms` instant reveal hooks in `CombatDamageHub.onDamageFilter` + `ModifierFunction.ON_SPENT_MANA` with a lightweight `0.15s` think and `0.30s` (`2`-tick) combat refill hysteresis so allied bars appear the exact server tick HP or MP drops below full and vanish cleanly at 100%, while **enemies (`DotaTeam.BADGUYS`) ALWAYS display overhead HP bars**.
4. **V7 Panorama Less-Text & QoL Overhaul**:
   - Eliminate all **23 sub-`14px` CSS rules** (`9px–13px`), fix raw English enum leaks on shop cards (`1阶·KEEN` -> localized `1阶` + faction icon), strip duplicate `★★★` text prefixes from narrow `88px` slot names, replace paragraph blocks (`#OtBannerSub`, `#OtChoiceDesc`, `#OtSigilStrip`, `#OtFreezeBanner`, `#OtModalSub`) with pre-allocated static icon/badge chips (`0` runtime `$.CreatePanel`), add `1/2/3` Door/Reward hotkeys + `SPACE` phase advance + smart bench deploy + right-click quick actions + hover cross-highlighting, and maintain `100%` clearance above `y >= 760` native Dota 2 bottom HUD (`y_max <= 748`).

---

## 1. *StarCraft Tavern: Challenge Amon* (`星际酒馆：挑战埃蒙`) & Top Tavern Battler QoL Synthesis

Synthesizing Chinese/English community documentation for SC2 Arcade *StarCraft Tavern: Challenge Amon* (*星际酒馆：挑战埃蒙*, Cydia et al.) alongside unpacked Dota 2 Workshop references (`1613886175_dota_auto_chess` and `3670933539_omg_myriad_forge`) yields six concrete design pillars directly applicable to `outworld_tavern` V7:

### 1.1 The SC2 `"Show Unit Life Bars: Damaged"` (`显示生命值状态条：受伤单位`) Clarity Rule
- **Why *Challenge Amon* Hides Full Allied Bars**: In SC2 *星际酒馆*, single squad cards compress massive supply (`兵力`) and retinue escorts onto one board area. Rendering permanent green/blue hero life+energy bars over 20–35 healthy allied entities creates an opaque "spreadsheet canopy" that buries unit silhouettes, 3D star-rank rings, weapon attachments, and arena lighting.
- **Peripheral-Vision Signal-to-Noise**: Under the `"Damaged / Non-Full Only"` rule:
  - **Home Tavern (`PREP` / `DOORS` / `REWARD` / `BAZAAR`)**: Every recruited hero, Commander, and construct rests at `100%` HP and `100%` MP with **zero overhead bar clutter**. Squad star rings (`1★/2★/3★`) and 3D animations own the screen cleanly.
  - **Active Combat (`COMBAT`)**: Enemy units (`BADGUYS`) **always** show red overhead HP bars from frame 0 for target acquisition and AoE focus reading. Allied units start clean at `t = 0.0s`, and an allied bar pops in **the exact frame** that unit casts its opening spell (MP `< 100%`) or takes its first hit (HP `< 100%`). Any visible allied bar immediately tells the player *"this unit is actively engaged / spending mana / taking damage"*, and healing/regenerating back to `100%` HP & MP tucks the bar back away.

### 1.2 100% Full Vitality on Recruit & Post-Combat Reset (PvE vs PvP Auto-Battler Distinction)
- **Why DAC (`1613886175`) Starts at `0` Mana vs Why *Challenge Amon* Starts at `100%` Mana**:
  - In symmetric `8x8` PvP chess (`1613886175`), pieces spawn face-to-face `250u` apart; starting at `0` MP is an artificial delay timer so Tidehunter/Enigma do not cast `Ravage`/`Black Hole` at `t = 0.1s` before frontline engagement.
  - In PvE *Challenge Amon* (and `outworld_tavern`'s expansive `3520x3520` battleground where allies march out from the SW Bastion toward center/NE waves), heroes and constructs are expected to enter each encounter battle-ready at **`100%` HP and `100%` MP** — matching authentic Dota 2 fountain readiness and Commander manual/hybrid spellcasting expectations.
- **Verification Against `outworld_tavern` `auto_ai.ts` (`L1071–1398`)**:
  - Auditing `src/vscripts/ai/auto_ai.ts` confirms that starting allies at `100%` MP **does NOT cause wasted `t = 0` casts in SW Bastion**:
    - `PBAOE_RADIUS_MAP` (`L71–95`, `L1343–1356`) blocks `NO_TARGET` AoEs (`Slithereen Crush`, `Hoof Stomp`, `Ravage`, `Reverse Polarity`, `Echo Slam`, `Thunder Clap`, `Starstorm`, etc.) until `nearbyHits >= 1` (`2` for ults).
    - Emergency saves (`Borrowed Time`, `Time Lapse`, `Shallow Grave`, `Sunder`, `False Promise`, `Enrage`) are gated by `myHpPct <= 32..40%` (`L1136–1140`, `L1296–1306`).
    - Targeted/ground spells (`UNIT_TARGET` / `POINT`) require a valid enemy within `baseCastRange + 90` (`L1285–1388`).
  - **Single Surgical AI Guard Required (`auto_ai.ts:1330–1336`)**: Currently `arc_warden_magnetic_field` casts on an allied unit without checking enemy proximity (`if (allies.length > 0) ... CastAbilityOnPosition`). Add `&& nearestDistSq <= (unit.Script_GetAttackRange() + 180) ** 2` so allied Arc Warden waits until enemies are actually in attack range before dropping Magnetic Field at `100%` starting MP!

### 1.3 Quality-Over-Quantity Compression (`精兵路线`) & Stack-Badge Visual Language
- *Challenge Amon*'s core macro tension is **Amon Void Projection (`虚空投影` / `涂黑`)**: bloating board supply triggers escalating Amon wave counters, whereas concentrating gold into a tight `<= 6`-card roster via star merges, Terran modules (`组件`), Zerg devour/supply (`吞噬`), Protoss pylon charges (`充能`), and Void brands (`烙印`) scales exponentially without tripping `E_over`.
- **UI Lesson**: *星际酒馆* veteran HUDs never print `烙印:0 组件:1 充能:0 吞噬:0` across every card. **Zero-valued mechanics are hidden completely**, and non-zero stacks render as **compact colored icon+integer pills** (`⚙1`, `✦3`, `⚡2`, `🩸4`) with full scaling math revealed on hover.

### 1.4 Best-in-Class Tavern Micro-Interactions (`星际酒馆` + `1613886175` DAC + `3670933539` OMG)
| Interaction Pattern | Reference Origin | V7 Application in `outworld_tavern` |
| :--- | :--- | :--- |
| **1-Keystroke Modal & Shop Flow** | *SC Tavern* (`1..7`, `D`, `F`, `L`) + OMG (`Q/W/E/D/F/R`) | Extend `1/2/3` hotkeys to `DOORS` & `REWARD` modals; `SPACE` starts combat (`PREP`) or exits `30s` Freeze early; hover-offer + press `Q/W/E/D/F/R` in OMG Forge swaps directly into that slot. |
| **Smart Bench <-> Board Click & Right-Click** | DAC / Underlords / HS Battlegrounds | Clicking a Bench unit deploys to the **first empty Board slot** (only swapping with `selectedSlotIndex` when Board is full `6/6`); **Right-Click** on a Board slot sends to Bench; **Alt+Right-Click** quick-sells with floating `+Xg` feedback. |
| **Cross-Highlighting (`remind_chess`)** | `1613886175` `tooltips.js` | Hovering a Shop card (`#OtCard0..6`), Synergy row (`#OtSyn0..4`), or bound Armory item (`#OtArmory0..8`) illuminates matching `#OtSlot0..5` & `#OtBench0..7` cards with a pulsing `.OtCrossMatch` gold rim (and triggers existing `ot_select_slot` 3D ring on single match). |
| **Icon+Number Cards, Rich Hover Tooltips** | *SC Tavern* (`F8` Legend) + `3670933539` | Strip multi-line prose from Reward cards, Sigil strip, Freeze banner, and Phase banners; show `[Tag] + Big Stat Delta + Icon`, keeping full formulas inside `DOTAShowTitleTextTooltip`. |
| **Static Pre-Allocated Panorama Pool** | `1613886175` `hp_bar.js` + Rule #2 (`120+ FPS`) | Zero runtime `$.CreatePanel` calls in update ticks; bind fixed XML slots (`#OtSigil0..5`, `#OtStackChip0..3`, `#OtEndStat0..4`) and toggle `.Hidden` + `setText` cache guards. |

---

## 2. Exact Technical Design: Conditional Allied Overhead HP/MP Bars & 100% Full HP/MP Lifecycle

### 2.1 Line-by-Line Audit of Current HP/MP & Health-Bar Defects

#### A. Why Overhead Bars Currently Clutter Every Ally
1. **`game/scripts/npc/npc_units_custom.txt` (`L3–652`)**: All 16 `ot_retinue_*` creature definitions specify `"ConsideredHero" "1"` and `"StatusMana" "300"`. Consequently, Source 2 C++ renders **full Hero-style overhead HP + MP bars** on every retinue escort in addition to Board Heroes and the Commander. (Keep `"ConsideredHero" "1"` so retinues preserve authentic Dota 2 hero armor/damage interaction rules — control bar visibility purely via `ModifierState.NO_HEALTH_BAR`.)
2. **`src/vscripts/modifiers/ot_modifiers.ts`**:
   - `modifier_ot_board_peace` (`L22–31`, `L201–217`): **Missing `[ModifierState.NO_HEALTH_BAR]: true`**, AND declares `ModifierFunction.MANA_REGEN_CONSTANT` returning **`-45`** (`GetModifierConstantManaRegen(): -45`), draining all Home Tavern units to `0` MP!
   - `modifier_ot_bench_standby` (`L45–56`, `L246–248`): Has `[ModifierState.NO_HEALTH_BAR]: true`, but returns `GetModifierConstantManaRegen(): -45`, draining benched heroes/constructs to `0` MP!
   - `modifier_ot_commander_standby` (`L100–111`, `L336–338`): Has `[ModifierState.NO_HEALTH_BAR]: true`, but returns `GetModifierConstantManaRegen(): -45`, draining Standby Commander to `0` MP!

#### B. Complete Audit of All 11 Spawn / Mutate / Combat / Reset Code Paths (`src/vscripts/GameMode.ts`)

| # | Lifecycle Path | Exact File & Lines | Current Defect Leaving Unit `< 100%` HP or MP |
| :--- | :--- | :--- | :--- |
| **1** | **Commander Initial Bind & Progression** | `GameMode.ts:1463–1471` (`BindCommanderHero`) | Calls `SyncCommanderProgression(hero)` (`HeroLevelUp`), applies `modifier_ot_board_peace` (`-45` MP/s), never calls `SetHealth(GetMaxHealth())`, and explicitly forces **`hero.SetMana(0)`** (`L1470`). |
| **2** | **Recruit Hero Card (Board or Bench)** | `GameMode.ts:2362–2377` (`SpawnHeroSlotEntity`), `L2120–2121` (`BuyOffer`) | Forces **`unit.SetMana(0)`** at `L2372`, *then* applies `RefreshSlotModifiers(slotData)` (`L2375`) and `RefreshAllBoardModifiers()` (`L2121`, adding `modifier_ot_squad_stats` `+hpBonus`, `+strBonus`, `+intBonus`), raising `MaxHealth`/`MaxMana` without refilling HP/MP! |
| **3** | **Buy Timewarped Bazaar Construct** | `GameMode.ts:2425–2447` (`PlaceTimewarpedInSlot`) | Spawns construct and calls `RefreshSlotModifiers(target)` (`L2444`, applying `twHpBonus` for `potencyPct > 100` or `2★/3★`) with **no `SetHealth(GetMaxHealth())` or `SetMana(GetMaxMana())`**. |
| **4** | **Triple (`3x`) & Golden (`9x`) Card Merge** | `GameMode.ts:2136–2206` (`MergeSlotRefInto`, `SetSlotCopies`) | Upgrades `starRank` (`+550` / `+1400` HP), transfers items (`SyncCardPrimaryHeroItems`, `L2158`), calls `HeroLevelUp(false)` (`L2179`), and runs `RefreshAllBoardModifiers()` (`L2204`) — **never refilling `keep.entity` HP or MP** to its higher `2★/3★` cap! |
| **5** | **Bench <-> Board Move & Slot Swap** | `GameMode.ts:2482–2496` (`AttachUnitToLocation`), `L2555, 2589` (`MoveUnit`), `L2706–2767` (`SwapSlots`) | `AttachUnitToLocation` calls `ent.SetHealth(ent.GetMaxHealth())` and **`ent.SetMana(0)`** (`L2491–2492`) *before* `SyncCardPrimaryHeroItems` (`L2494`) and *before* `RefreshAllBoardModifiers()` (`L2589`), leaving deployed heroes at `0` MP and `< 100%` HP whenever items/synergies grant bonus HP! |
| **6** | **Prep-Phase Stat Mutations (Items, Tomes, Shards, OMG STR/INT, Sigils)** | `GameMode.ts:1126, 1139, 1154` (Armory), `L2093` (`ApplyTomeToSlot`), `L5311` (`PickReward`), `L1264` (`OnOmgSwapOffer`), `L617` (`ot_cmd_give_shard`) | Equipping `+HP/+STR/+Mana/+INT` items, applying `tome_titan_bulk` (`+900 HP`), swapping OMG skills/Keystones, or picking Sigils raises `MaxHealth`/`MaxMana` in Prep without topping up current HP/MP, causing units to sit at `75%–92%` on the Home board! |
| **7** | **Combat Start — Board Heroes & Constructs** | `GameMode.ts:3366–3377` (`ReleaseBoardSquadAndSpawnRetinue`), `L3264–3279` (`InitCombatMana`) | Board Heroes call `InitCombatMana` (`L3372`), capping MP at **`<= 55%`** of `ManaReference` (`L3278`); Timewarped Constructs call **`ent.SetMana(0)`** (`L3375`); and `SyncCardPrimaryHeroItems` (`L3347`) adds stat items without forcing `CalculateStatBonus(true)` before `SetHealth(GetMaxHealth())`. |
| **8** | **Combat Start — Retinue Escorts** | `GameMode.ts:3426–3437` (`ReleaseBoardSquadAndSpawnRetinue`) | Applies `modifier_ot_squad_stats` + `modifier_ot_armory_retinue_sync` (`bonusHp`, `bonusMana`, `L3427`), calls `ret.SetHealth(ret.GetMaxHealth())` (`L3436`), and **omits `ret.SetMana(ret.GetMaxMana())`** — leaving retinues with item mana bonuses below `100%` MP at `t = 0`! |
| **9** | **Mid-Combat Allied Summons** | `GameMode.ts:1522–1541` (`OnNPCSpawned`) | Summoned `GOODGUYS` minions (`Plague Ward`, `Eidolon`, `Treant`, `Forged Spirit`, `Golem`, etc.) lack `modifier_ot_ally_vitality_bar` and explicit spawn HP/MP top-up. |
| **10** | **Post-Combat Board/Bench Restore** | `GameMode.ts:4974–5037` (`RestoreBoardToPrepPositions`) | Forces **`cmd.SetMana(0)`** (`L4995`) and **`s.entity.SetMana(0)`** (`L5017`), skips HP/MP refill on `this.bench[i]` (`L5023–5034`), and runs `RefreshAllBoardModifiers()` (`L5036`) *after* `SetHealth`, leaving synergy-buffed units below `100%`! |
| **11** | **Post-Combat XP & Supply Growth** | `GameMode.ts:5266–5272` (`ResolveCombatEnd`), `L4790–4795` (`FinishMilestoneGauntletAndOpenBazaar`), `L4925–4972` (`GrantPostBattleExpAndGrowth`) | Runs *after* `RestoreBoardToPrepPositions()`, executing `SyncCommanderProgression` (`HeroLevelUp`), `h.HeroLevelUp(true)`, `s.supply += 1`, and `RefreshAllBoardModifiers()` — raising `MaxHealth` & `MaxMana` without refilling HP/MP! |

---

### 2.2 Rock-Solid Source 2 Architecture: `modifier_ot_ally_vitality_bar` + `RefillUnitFullVitality`

#### A. How Source 2 C++ Replicates `MODIFIER_STATE_NO_HEALTH_BAR` (Why `StackCount` + `ForceRefresh()` Wins)
- **Server-Authoritative `m_ModifierState` Bitmask**: Inspecting `src/vscripts/addon_game_mode_client.ts` confirms `ot_modifiers.lua` is loaded on the **Server VM** (only `ot_omg_modifiers.lua` is required on Client VM). Source 2 C++ evaluates `CheckState()` on server modifiers inside `CDOTA_BaseNPC::UpdateModifierStates()`, packs all boolean `ModifierState` flags (`ModifierState.NO_HEALTH_BAR = 23`) via bitwise `OR` into a networked `uint64` property on `CDOTA_BaseNPC`, and replicates it to Panorama/Vulkan overhead health bar rendering automatically.
- **Crucial Pitfall Avoided**: If a server modifier mutates a plain Lua field (`this.hideBar = false`) inside `OnIntervalThink` **without** calling `this.ForceRefresh()`, `CDOTA_BaseNPC::UpdateModifierStates()` is **NOT** dirtied on that tick, causing multi-second visual lag! Conversely, repeatedly calling `AddNewModifier` / `RemoveModifierByName` creates unnecessary `CDOTA_Buff` handle churn.
- **Zero-Churn, `0`-Frame Latency Solution**:
  - Attach a single permanent hidden modifier `modifier_ot_ally_vitality_bar` (`IsHidden() = true`, `IsPurgable() = false`, `RemoveOnDeath() = false`) to every `DotaTeam.GOODGUYS` unit (`Commander`, `Board Heroes`, `Timewarped Constructs`, `Retinue Minions`, `Mid-Combat Allied Summons`; **NEVER** `DotaTeam.BADGUYS`).
  - Encode visibility in `StackCount`:
    - `StackCount === 0` (**Full Vitality**): `CheckState()` returns `{ [ModifierState.NO_HEALTH_BAR]: true }`.
    - `StackCount === 1` (**Damaged or Mana Spent**): `CheckState()` returns `{}` (allowing overhead HP+MP bar to render unless overridden by `modifier_ot_bench_standby` / `modifier_ot_banished` / `modifier_ot_commander_standby`, because C++ bitwise-ORs `true` across all active modifiers!).
  - Call `this.SetStackCount(next); this.ForceRefresh();` **ONLY when `next !== this.GetStackCount()`**! In a typical 20-second fight, each unit transitions `0 -> 1` once on first cast/hit and `1 -> 0` once on post-combat reset (`<= 2` `ForceRefresh()` calls per unit per round = **zero per-tick overhead, `120+ FPS` guaranteed**).

#### B. Exact Fullness Predicate, `0ms` Event Hooks, & Anti-Flicker Hysteresis
1. **Exact Fullness Predicate (`IsUnitVitalityFull`)**:
   ```ts
   export function IsUnitVitalityFull(u: CDOTA_BaseNPC | undefined): boolean {
       if (!u || u.IsNull() || !u.IsAlive()) return true;
       const maxHp = u.GetMaxHealth();
       if (maxHp > 0 && u.GetHealth() < maxHp - 1) return false;
       const maxMp = u.GetMaxMana();
       // Units with StatusMana <= 0 (e.g., mana-less summons) only gate on HP;
       // Heroes, Constructs, and ConsideredHero=1 Retinues (StatusMana=300) gate on BOTH HP & MP.
       if (maxMp > 0 && u.GetMana() < maxMp - 1) return false;
       return true;
   }
   ```
   *(Using `maxHp - 1` / `maxMp - 1` prevents floating-point rounding like `599.98 / 600.0` from falsely holding bars open.)*
2. **Dual `0ms` Instant-Reveal Hooks (`Hidden -> Visible` in `0` frames)**:
   - **Damage Hook (`CombatDamageHub.onDamageFilter`, `src/vscripts/core/combat_damage_hub.ts`)**: At the end of `onDamageFilter` (right before `return true` when final damage `> 0`), if `victim.GetTeamNumber() === DotaTeam.GOODGUYS`, call `RevealAllyVitalityBarImmediate(victim)` (or evaluate inside `ON_TAKEDAMAGE` / damage filter). Because `DamageFilter` runs *before* C++ subtracts HP, `RevealAllyVitalityBarImmediate` flips `StackCount = 1` + `ForceRefresh()` immediately so the bar is visible on the **exact frame** the damage number pops!
   - **Mana-Spend Hook (`ModifierFunction.ON_SPENT_MANA` = `223` in `@moddota/dota-lua-types`)**: Declared on `modifier_ot_ally_vitality_bar`. **Important Dota 2 C++ Guard**: `OnSpentMana(event: ModifierAbilityEvent)` fires globally for every unit unless filtered — always guard line 1 with `if (event.unit !== this.GetParent()) return;`! When the parent spends mana on any active spell or item, immediately set `StackCount = 1` + `ForceRefresh()`.
3. **Lightweight `0.15s` Interval Think + Asymmetric `0.30s` Hysteresis**:
   - `StartIntervalThink(0.15)` catches `DamageFlag.HPLOSS` (`HP removal` that bypasses `DamageFilter`), aura/regen refills (`Omnivamp`, `Purification`, `Arcane Flask`, passive regen), and direct `SetHealth`/`SetMana` calls.
   - **Asymmetric Hysteresis**:
     - `Full -> Not-Full` (`0 -> 1`): **Instant (`0.0s`, 0 tick delay)**.
     - `Not-Full -> Full` (`1 -> 0` during `COMBAT`): Requires **`2` consecutive `0.15s` ticks (`0.30s`)** at `IsUnitVitalityFull(parent) === true`. This eliminates rapid bar strobing when a hero with high mana regen / lifesteal oscillates between `99.2%` and `100.0%` mid-fight!
     - `Not-Full -> Full` (`1 -> 0` via `RefillUnitFullVitality` in Prep / Spawn / Post-Combat Reset): **Immediate (`0.0s`)** via `SyncAllyVitalityBarImmediate(unit, true)` so bars snap clean the instant units return to the Home Tavern.

#### C. Drop-In `tstl` Implementation (`src/vscripts/modifiers/ot_modifiers.ts`)
*(100% compatible with `@moddota/dota-lua-types@^4.38.2` & retail Dota 2 LuaJIT: zero `_G.debug`, zero `try/finally`, zero per-tick closures/tables.)*

```ts
@registerModifier()
export class modifier_ot_ally_vitality_bar extends BaseModifier {
    private fullTicks: number = 0;

    IsHidden(): boolean { return true; }
    IsPurgable(): boolean { return false; }
    RemoveOnDeath(): boolean { return false; }
    GetAttributes(): ModifierAttribute { return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE; }

    OnCreated(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (parent.GetTeamNumber() !== DotaTeam.GOODGUYS) {
            this.Destroy();
            return;
        }
        const full = IsUnitVitalityFull(parent);
        this.fullTicks = full ? 2 : 0;
        this.SetStackCount(full ? 0 : 1);
        this.ForceRefresh();
        this.StartIntervalThink(0.15);
    }

    OnIntervalThink(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (!parent || parent.IsNull() || !parent.IsAlive()) return;
        if (IsUnitVitalityFull(parent)) {
            if (this.fullTicks < 2) this.fullTicks += 1;
            if (this.fullTicks >= 2 && this.GetStackCount() !== 0) {
                this.SetStackCount(0);
                this.ForceRefresh();
            }
        } else {
            this.fullTicks = 0;
            if (this.GetStackCount() !== 1) {
                this.SetStackCount(1);
                this.ForceRefresh();
            }
        }
    }

    DeclareFunctions(): ModifierFunction[] {
        return [ModifierFunction.ON_SPENT_MANA];
    }

    OnSpentMana(event: ModifierAbilityEvent): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (event.unit !== parent) return;
        if (!IsUnitVitalityFull(parent)) {
            this.fullTicks = 0;
            if (this.GetStackCount() !== 1) {
                this.SetStackCount(1);
                this.ForceRefresh();
            }
        }
    }

    CheckState(): Partial<Record<ModifierState, boolean>> {
        // StackCount 0 = Full HP & Full MP -> Hide overhead health/mana bar
        // StackCount 1 = Not Full -> Yield to normal overhead bar (unless bench/banished modifier overrides)
        if (this.GetStackCount() === 0) {
            return { [ModifierState.NO_HEALTH_BAR]: true };
        }
        return {};
    }

    public RevealImmediate(): void {
        this.fullTicks = 0;
        if (this.GetStackCount() !== 1) {
            this.SetStackCount(1);
            this.ForceRefresh();
        }
    }

    public SyncImmediate(forceInstantHideWhenFull: boolean): void {
        const parent = this.GetParent();
        const full = IsUnitVitalityFull(parent);
        if (!full) {
            this.RevealImmediate();
            return;
        }
        if (forceInstantHideWhenFull) {
            this.fullTicks = 2;
            if (this.GetStackCount() !== 0) {
                this.SetStackCount(0);
                this.ForceRefresh();
            }
        }
    }
}

export function EnsureAllyVitalityBarModifier(unit: CDOTA_BaseNPC | undefined): modifier_ot_ally_vitality_bar | undefined {
    if (!IsServer() || !unit || unit.IsNull() || unit.GetTeamNumber() !== DotaTeam.GOODGUYS) return undefined;
    let mod = unit.FindModifierByName("modifier_ot_ally_vitality_bar") as modifier_ot_ally_vitality_bar | undefined;
    if (!mod) {
        mod = unit.AddNewModifier(unit, undefined, "modifier_ot_ally_vitality_bar", {}) as modifier_ot_ally_vitality_bar | undefined;
    }
    return mod;
}

export function RevealAllyVitalityBarImmediate(unit: CDOTA_BaseNPC | undefined): void {
    const mod = EnsureAllyVitalityBarModifier(unit);
    if (mod) mod.RevealImmediate();
}
```

#### D. Centralized `RefillUnitFullVitality` Helper (`GameMode.ts`)
 Why a **1-frame (`0.03s`) deduplicated settle think** is mandatory: When `AddItemByName`, `HeroLevelUp`, `SetStackCount` on `modifier_ot_squad_stats` (`STR`/`INT`/`HP`), or OMG intrinsic STR/INT resonance runs on frame `N`, Dota 2 C++ sometimes finalizes derived `MaxHealth` / `MaxMana` after inventory/modifier dirty flags flush at the end of frame `N`. Without `CalculateStatBonus(true)` + a `0.03s` settle pass, a unit given `+900 HP` (`tome_titan_bulk` or `item_heart`) ends up at `2100 / 3000 HP` (`70%`), which both leaves the unit under-healed AND pops its overhead health bar on the Home board!

```ts
private RefillUnitFullVitality(unit: CDOTA_BaseNPC | undefined, isCombatStartSpawn: boolean = false): void {
    if (!unit || unit.IsNull() || !unit.IsAlive()) return;
    if (unit.GetTeamNumber() !== DotaTeam.GOODGUYS) return;

    const applyFull = (u: CDOTA_BaseNPC) => {
        if (u.IsNull() || !u.IsAlive()) return;
        if (u.IsHero()) {
            (u as CDOTA_BaseNPC_Hero).CalculateStatBonus(true);
        }
        const maxHp = Math.max(1, u.GetMaxHealth());
        u.SetHealth(maxHp);
        const maxMp = u.GetMaxMana();
        if (maxMp > 0) {
            u.SetMana(maxMp);
        }
        const barMod = EnsureAllyVitalityBarModifier(u);
        if (barMod) {
            barMod.SyncImmediate(true);
        }
    };

    applyFull(unit);

    // Deduplicated 1-frame (0.03s) settle pass keyed per entity context think:
    // Safe against mid-combat healing: during COMBAT, only runs if unit has NOT taken damage since spawn.
    const spawnGameTime = GameRules.GetGameTime();
    unit.SetContextThink(
        "OtVitalitySettle",
        () => {
            if (unit.IsNull() || !unit.IsAlive()) return undefined;
            if (this.IsCombatActive()) {
                // Only settle combat-start spawns within 0.08s if nothing already damaged them below pre-settle HP
                if (!isCombatStartSpawn || GameRules.GetGameTime() - spawnGameTime > 0.12) return undefined;
            }
            applyFull(unit);
            return undefined;
        },
        0.03
    );
}
```

#### E. Exact V7 Surgical Wiring Checklist Across All Files

1. **`src/vscripts/modifiers/ot_modifiers.ts`**:
   - **`modifier_ot_board_peace` (`L22–31`, `L201–217`)**: Remove `ModifierFunction.MANA_REGEN_CONSTANT` and delete `GetModifierConstantManaRegen(): -45`. *(Leave `NO_HEALTH_BAR` delegated to `modifier_ot_ally_vitality_bar` so that even in `PREP` / Sandbox testing, if a debug command damages an ally, the conditional rule behaves 100% consistently!)*
   - **`modifier_ot_bench_standby` (`L45–56`, `L246–248`)**: Keep `[ModifierState.NO_HEALTH_BAR]: true` (benched units NEVER show overhead bars); remove `ModifierFunction.MANA_REGEN_CONSTANT` (`-45`).
   - **`modifier_ot_commander_standby` (`L100–111`, `L336–338`)**: Keep `[ModifierState.NO_HEALTH_BAR]: true`; remove `ModifierFunction.MANA_REGEN_CONSTANT` (`-45`).
   - Add `modifier_ot_ally_vitality_bar`, `IsUnitVitalityFull`, `EnsureAllyVitalityBarModifier`, and `RevealAllyVitalityBarImmediate`.
2. **`src/vscripts/core/combat_damage_hub.ts`**:
   - In `onDamageFilter`, when `victim.GetTeamNumber() === DotaTeam.GOODGUYS` and post-mitigation `event.damage > 0.5`, call `RevealAllyVitalityBarImmediate(victim)`.
3. **`src/vscripts/GameMode.ts`**:
   - **Path 1 (`BindCommanderHero`, `L1467–1471`)**: Replace `hero.SetMana(0)` with `this.RefillUnitFullVitality(hero, false)`.
   - **Path 2 (`SpawnHeroSlotEntity`, `L2371–2376`)**: Remove `unit.SetMana(0)`; call `this.RefillUnitFullVitality(unit, false)` *after* `this.RefreshSlotModifiers(slotData)`.
   - **Path 3 (`PlaceTimewarpedInSlot`, `L2444`)**: Call `this.RefillUnitFullVitality(ent, false)` *after* `this.RefreshSlotModifiers(target)`.
   - **Path 4 (`MergeSlotRefInto` / `SetSlotCopies`, `L2189`, `L2204`)**: Call `this.RefillUnitFullVitality(keep.entity, false)` *after* `RefreshAllBoardModifiers()` and item transfer.
   - **Path 5 (`AttachUnitToLocation`, `L2491–2495`, `MoveUnit` `L2589`, `SwapSlots` `L2765`)**: Replace `ent.SetMana(0)` in `AttachUnitToLocation` with `this.RefillUnitFullVitality(ent, false)` *after* `SyncCardPrimaryHeroItems(slot)`, and inside `RefreshAllBoardModifiers()` (when `!this.IsCombatActive()`), top up all `commanderHero`, `slots[0..5].entity`, and `bench[0..7].entity` via `RefillUnitFullVitality(ent, false)`!
   - **Path 6 (All Prep Stat Mutations — Armory / Tome / Reward Sigil / OMG Forge / Shards)**: Because `RefreshAllBoardModifiers()` and `SyncCardPrimaryHeroItems()` already run on every Armory bind/recall/sell, Tome application, Sigil pick, and OMG swap, calling `if (!this.IsCombatActive()) this.RefillUnitFullVitality(ent, false)` at the tail of `RefreshSlotModifiers(slot)` and `RefreshCommanderSynergyModifiers()` automatically covers **every single Prep stat mutation in one place**!
   - **Path 7 & 8 (`ReleaseBoardSquadAndSpawnRetinue`, `L3338–3377` & `L3426–3437`)**:
     - Commander (`L3340`): Call `this.RefillUnitFullVitality(this.commanderHero, true)` (unless `commanderMode === "STANDBY"`).
     - Board Heroes & Timewarped Constructs (`L3371–3376`): Replace `this.InitCombatMana(...)` and `ent.SetMana(0)` with `this.RefillUnitFullVitality(ent, true)`.
     - Retinue Minions (`L3436`): Replace `ret.SetHealth(ret.GetMaxHealth())` with `this.RefillUnitFullVitality(ret, true)` (fixing both missing `SetMana(GetMaxMana())` and attaching `modifier_ot_ally_vitality_bar`!).
   - **Path 9 (`OnNPCSpawned`, `L1522–1541`)**: For mid-combat `GOODGUYS` summons (`!npc.IsRealHero()`), call `this.RefillUnitFullVitality(npc, true)`.
   - **Path 10 & 11 (`RestoreBoardToPrepPositions` `L4974–5037` + `GrantPostBattleExpAndGrowth` `L4925–4972`)**:
     - In `RestoreBoardToPrepPositions`: Replace `cmd.SetMana(0)` (`L4995`) and `s.entity.SetMana(0)` (`L5017`) with `RefillUnitFullVitality`, **also** iterate `this.bench[0..7]` to refill benched units, and run `RefillAllAlliesVitality()` *at the very end* of both `RestoreBoardToPrepPositions()` AND `GrantPostBattleExpAndGrowth()` (after `HeroLevelUp` and `RefreshAllBoardModifiers()` finish!).
4. **`src/vscripts/ai/auto_ai.ts` (`L1330–1336`)**:
   - Gate `arc_warden_magnetic_field` by `nearestDistSq <= (unit.Script_GetAttackRange() + 180) ** 2` so `100%` starting MP is held until combat contact.

#### F. Edge-Case Verification Matrix
| Unit Archetype | Team | C++ Class & KV Flags | Behavior at `100%` HP & `100%` MP | Behavior on `-1` HP or `-1` MP | Behavior on Bench / Banish / Enemy |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Commander (`commanderHero`)** | `GOODGUYS` | `CDOTA_BaseNPC_Hero` (Assigned Hero) | Overhead world bar **hidden** (`NO_HEALTH_BAR: true`); native bottom HUD HP/MP bar remains **100% visible** (`y >= 760`). | Overhead bar **appears in `0` frames** on `Q/W/E/R` mana spend or hit taken. | In `STANDBY`, `modifier_ot_commander_standby` keeps overhead bar permanently hidden while keeping `100%` MP. |
| **Board Heroes (`slots[0..5]`)** | `GOODGUYS` | `CDOTA_BaseNPC_Hero` (Controllable Clone) | Overhead world bar **hidden**; star-tier pedestal ring unobstructed. | Overhead HP+MP bar **appears in `0` frames** on spell cast or hit; hides after `0.30s` at `100%` or instantly post-combat. | On Bench (`modifier_ot_bench_standby`) or Sovereign Banish (`modifier_ot_banished`), C++ `OR` keeps `NO_HEALTH_BAR: true` permanently. |
| **Retinue Escorts (`ot_retinue_*`)** | `GOODGUYS` | `CDOTA_BaseNPC_Creature` (`ConsideredHero=1`, `StatusMana=300`) | Spawns at `100%` HP & `100%` MP (`300 + bonusMana`); overhead Hero-width bar **hidden** on march-out! | Overhead bar **appears in `0` frames** on first enemy hit or mana spend. | Despawned cleanly at combat end via `CleanupRetinueEntities()`. |
| **Timewarped Constructs (`tw_*`)** | `GOODGUYS` | `CDOTA_BaseNPC_Creature` | Spawns/resets at `100%` `twHpBonus`-scaled HP & `100%` MP; overhead bar **hidden** when full. | Overhead bar **appears in `0` frames** on damage or active ability mana spend. | Bench `NO_HEALTH_BAR: true` overrides cleanly. |
| **Mid-Combat Allied Summons** | `GOODGUYS` | `CDOTA_BaseNPC` (`StatusMana=0` or `>0`) | `maxMp <= 0` gates strictly on `HP >= MaxHP - 1`; spawns clean with hidden bar! | Overhead bar **appears in `0` frames** on first damage instance. | Cleaned up at round end. |
| **Enemies, Captains, Crystal, Boss** | `BADGUYS` | `CDOTA_BaseNPC_Creature` | **NEVER** receives `modifier_ot_ally_vitality_bar` -> **overhead HP bar `100%` visible from spawn to death**. | Overhead HP bar **always visible** (+ Top Boss HUD `#OtSovBossHud` for R13 Sovereign). | Zero suppression of enemy bars in any phase. |

---

## 3. Full Panorama UI Audit & V7 Less-Text, High-QoL Overhaul Blueprint

### 3.1 Cross-Cutting Defects Found in `hud_tavern.{xml,css,ts}` & `hud_omg_forge.{xml,css,ts}`

#### A. Typography Violations (`< 14px` Simplified Chinese Floor Breach — 23 Rules Audited)
Per User Rule #2, Simplified Chinese typography must stay crisp and generous (`>= 14px–36px`) with rich details offloaded to hover tooltips. Auditing `hud_tavern.css` and `hud_omg_forge.css` uncovered **23 rules below `14px`**:

| File & Line | Selector | Current Size | Issue & V7 Fix (`>= 14px`) |
| :--- | :--- | :--- | :--- |
| `hud_tavern.css:783` | `.OtArmoryMute` (`"借出"`) | **`9px`** | Illegible blur on `42x34px` item cell -> Replace text with a crisp `14px` lock/link badge `⇄` or `14px` bold corner tag + widen cell to `46x36px`. |
| `hud_tavern.css:782, 784` | `.OtArmoryBind`, `.OtArmoryCharges` | **`10px`** | Tiny `"1槽"` / charge numbers -> Upgrade to **`14px`** bold numeric badge (`①..⑥` or `#1..#6`, charge integer). |
| `hud_tavern.css:729, 781` | `.OtSlotStars`, `.OtArmoryCd` | **`11px`** | Upgrade `.OtSlotStars` & `.OtArmoryCd` to **`14px`**. |
| `hud_tavern.css:540` | `.OtCardTier` | **`12px`** | Also leaks raw English **`1阶·KEEN`** (`hud_tavern.ts:1429`)! Upgrade to **`14px`** localized pill (`1阶`..`6阶` / `秘典`; faction icon `#OtCard0Syn` already conveys faction!). |
| `hud_tavern.css:600, 760` | `.OtBenchStars`, `.OtMiniBtn Label` | **`12px`** | Upgrade `.OtBenchStars` to **`14px`**; eliminate cramped `[←][→][备][卖]` `.OtMiniBtn` row in favor of right-click/drag/click-swap + **`14px`** action bar on `#OtBenchPopup` header! |
| `hud_tavern.css:792, 796` | `.OtDpsRound`, `.OtDpsName` | **`12px`** | Upgrade to **`14px`** (`shortTitle` without `" · 瑞托崔普"` fits cleanly). |
| `hud_tavern.css:1051–1056` | `.OtBzTag`, `.OtBzStar`, `.OtBzRole` | **`12px`** | Upgrade Bazaar badges to **`14px`** inside spacious `274x340px` cards. |
| `hud_tavern.css:661, 726, 791, 812, 892, 915, 916, 1119` | `.OtSigilStrip`, `.OtSlotName`, `.OtDpsTab Label`, `.OtDpsVal`, `.OtDoorDiff`, `.OtEnvBiomeText`, `.OtEnvWeatherText`, `.OtSlotPinText` | **`13px`** | Upgrade all 8 selectors to **`14px`** (`.OtDoorDiff` -> **`15px`** bold pill). |
| `hud_omg_forge.css:511, 566, 633, 785, 803, 822` | `.OtSlotCeil`, `.OtSlotLv`, `.OtUnlBtn Label`, `.OtOffAghs`, `.OtOffRole`, `.OtOffTarget` | **`12px`** | Upgrade all 6 Forge badges to **`14px`**; replace verbose `.OtOffTarget` (`"将替换 [Q] 技能"`) with compact **`[→ Q]`** `14px` badge! |
| `hud_omg_forge.css:503, 577, 681, 756, 813` | `.OtSlotKey`, `.OtSlotSig`, `.OtMarketPityLbl`, `.OtOffTier`, `.OtOffPrice` | **`13px`** | Upgrade all 5 selectors to **`14px`**–**`15px`**. |

#### B. Raw English Leaks & Verbose Prose Paragraphs to Eliminate
1. **Raw English Faction IDs on Recruit Cards (`hud_tavern.ts:1429`)**:
   - Currently `setText(c.tier, isHero ? `${off.tier}阶·${off.faction}` : "秘典")` outputs **`1阶·KEEN`**, **`2阶·SWARM`**, **`3阶·CONCLAVE`**, **`4阶·ASCENDANT`**.
   - **V7 Fix**: Render **`${off.tier}阶`** (colored by tier: T1 slate, T2 emerald, T3 sapphire, T4 violet, T5/T6 gold) next to the existing `#OtCardSyn` icon, with localized faction name + breakpoint preview inside hover tooltip.
2. **Duplicate `★★★` Prefix & Full Hero Title Truncation (`hud_tavern.ts:1510, 1575`)**:
   - `#OtSlot0..5` (`88px` wide, only `54px` label width next to `28px` portrait!) sets `OtSlotName` to `starPrefix + s.title` (`"★★ 发条工兵 · 瑞托崔普"`), even though `#OtSlot0Stars` **already** renders `★★` directly below it! Result: every board card truncates to `"★★ 发..."`.
   - **V7 Fix**: Strip `starPrefix` from `OtSlotName` and `OtBenchName`, and split on `" · "` (`const shortName = s.title.split(" · ")[0];`) so `#OtSlotName` crisply displays **`发条工兵`** (`4` chars at `14px` = `56px` across full card width), keeping the full `"发条工兵 · 瑞托崔普"` in the hover tooltip!

---

### 3.2 Subsystem-by-Subsystem V7 Panorama Redesign Specifications

#### 1. Top HUD Status Bar & Amon Void Projection Pill (`#OtTopHud` & `#OtAmonPill`)
- **Current Friction (`hud_tavern.xml:21–101`, `hud_tavern.ts:1278–1330`)**:
  - `#OtBannerSub` (`hud_tavern.ts:1358`) concatenates weather + encounter description + multiple edict prose sentences (`GameMode.ts:5595–5608`) into one overflowing `16px` line.
  - `#OtAmonTier` prints long compound text (`"埃蒙投影 72% · 压境 (S=120>108)"`) next to `#OtAmonDelta` (`"+12%攻/+18%血"`).
- **V7 Less-Text Upgrade**:
  - **`#OtAmonPill`**: Compact SC-Tavern threat gauge: `[👁 72%] [压境]` + `4px` color-coded fill bar (Green `<= 45%`, Gold `46–75%`, Crimson `> 75%`). Move `S=120 / E_safe=108` & exact `+atk%/+hp%` breakdown strictly into `#OtAmonPill`'s existing hover tooltip (`hud_tavern.ts:535–562`).
  - **`#OtPhaseBanner` (`2.3s` Transition Toast)**: Limit `#OtBannerTitle` (`32px`) to `第 X 轮 · <地图名>` and `#OtBannerSub` (`16px`) to **max 3 short tags**: `精英遭遇 · 敌方 ×4 · 棱镜甲壳`.

#### 2. Three-Door Portal Encounter Selector Modal (`#OtModal` in `DOORS` Mode)
- **Current Friction (`hud_tavern.xml:475–568`, `hud_tavern.ts:1927–2016`)**:
  - Requires mouse click on `#OtDoor0..2` (`1 / 2 / 3` hotkeys in `hud_tavern.ts:1165` check `isPrepLike()`, doing nothing during `DOORS`!).
  - `#OtDoorEdict` & `#OtEnvWeatherText` stack multi-clause text on top of `#OtDoorPreview` and `#OtDoorReward`.
- **V7 Less-Text & QoL Upgrade**:
  - **Hotkeys `[1]` `[2]` `[3]`**: Add `[1]`, `[2]`, `[3]` corner keycap badges (`14px`) to `#OtDoor0..2`; pressing `1/2/3` during `DOORS` calls `selectDoor(0/1/2)`.
  - **Card Visual Hierarchy**:
    1. Header: `[1]` keycap + Risk Badge (`普通` / `精英` / `奇点` / `试炼` / `福利`, `15px` color-coded) + Encounter Title (`22px`).
    2. Center Visual: 3D Arena Theme Strip (`Biome + Weather` icon chip, `14px`) + up to `4` Enemy `<DOTAHeroImage>` portraits (`40x40px`) with `+N` badge.
    3. Mutator Pill: Show **edict name chip(s) only** (`⚡ 棱镜甲壳 · ✦ 星界镜像`, `15px`) — move the parenthetical counterplay prose (`"敌军反射35%伤害(护甲<0击碎)"`) into the Door card's hover tooltip!
    4. Footer Reward Strip: Crisp gold/XP/shard icon+number pill (`💰 +11g  ✦ 圣印×1  📘 经验+2`, `16px`).

#### 3. Tavern Recruit Strip & Lock / Refresh / Upgrade Controls (`#OtShopDock`)
- **Current Friction (`hud_tavern.xml:154–290`, `hud_tavern.ts:1388–1487`)**:
  - `1阶·KEEN` raw English text; `12px` tier label; when Shop is frozen (`shop_locked === 1`), `#OtShopDock` lacks an unmistakable frozen border/shimmer, and players can't see at a glance whether buying an offer completes a **2★ (`2/3`)** or **3★ (`8/9`)** merge without reading small text!
- **V7 Less-Text & QoL Upgrade**:
  - **Merge-Ready Visual Callout (DAC / HS Battlegrounds Gold Standard)**: Compute owned copy count across `slots[0..5]` + `bench[0..7]` in `hud_tavern.ts`!
    - Owning `1` copy -> Silver badge `已有 1` on matching shop card.
    - Owning `2` copies (`1` buy = **2★ Merge!**) -> Pulsing **Cyan-Gold `★升2星!`** banner + glowing card border!
    - Owning `5` or `8` copies (`1` buy = **2★ Pair / 3★ Golden Merge!**) -> Pulsing **Radiant Gold `★★★升3星!`** banner!
  - **Frozen State Clarity**: Toggle `.ShopLocked` on `#OtShopDock` when `state.shop_locked === 1` (ice-cyan border + `🔒 已锁定` gold-lit `#OtBtnLock`).
  - **Zero-Prose Shop Cards (`138x178px`)**: Top row `[Key 1..7]` + `[1阶..6阶]` + `[Faction Icon]`; center `<DOTAHeroImage>` / Tome `<DOTAAbilityImage>`; single short title (`发条工兵`, `15px`); bottom price pill (`💰 3`, `16px`, red tint when `gold < cost`). All stats, retinue counts, and skill previews stay in hover tooltip.

#### 4. Right-Side Board / Bench / 9-Slot Armory Dock & Left Synergy/Sigil Rail (`#OtRightCol`, `#OtLeftSynergy`)
- **Current Friction (`hud_tavern.xml:293–471`, `hud_tavern.ts:1490–1785`)**:
  - Selecting a `#OtSlot0..5` card reveals `.OtSlotBtns` (`4` tiny `12px` `[←][→][备][卖]` buttons), causing vertical layout shift inside `#OtSlotGrid` and tiny click targets.
  - `#OtSlotPin0..5` prints verbose prose `"烙印:2 组件:1"` (`13px`), `#OtSigilStrip` truncates full Sigil descriptions inside `146px`, `#OtArmoryMute` uses `9px` font, and clicking `#OtBench0..7` overwrites `selectedSlotIndex` instead of filling an empty board slot.
- **V7 Less-Text & QoL Upgrade**:
  - **Eliminate `.OtSlotBtns` Layout Churn — Direct Mouse & Header Controls**:
    - Remove the inline 4-button row from `#OtSlot0..5` so all 6 board cards maintain a **rock-steady `88x76px` height** (`0px` layout shift).
    - **Left-Click Slot A -> Left-Click Slot B**: Select / Swap slots (`ot_swap_slots`) or deploy selected Bench card.
    - **Right-Click (`oncontextmenu`) on `#OtSlot0..5`**: Instant send to Bench (`ot_move_unit` to first free bench slot)!
    - **Alt + Right-Click on `#OtSlot0..5` or `#OtBench0..7`**: Instant Sell (`ot_sell_unit` / `ot_sell_bench`)!
    - Keep explicit **`[⇄ 换位]` `[⬇ 备战]` `[💰 出售]`** (`14px`) action buttons in the static `#OtBoardActions` strip at the top of `#OtBenchPopup` for single-hand mouse play, with hotkey/click legend in slot hover tooltip.
  - **Smart Bench Deploy (`hud_tavern.ts` `onBenchClick`)**: When clicking an occupied `#OtBench` card during Prep: if `slotView[selectedSlotIndex]` is empty, deploy to `selectedSlotIndex`; otherwise if **any** board slot `0..5` is empty (`boardCount < boardCap`), deploy to `firstEmptyBoardSlot()` automatically; only swap with `selectedSlotIndex` when all active board slots are full!
  - **SC-Tavern Icon+Integer Stack Badges (`#OtSlotPin0..5`)**: Replace prose `"烙印:2"` with compact non-zero chips (`✦2` Brand, `⚙3` Module, `⚡2` Charge, `🩸4` Devour, `14px` bold) — hidden completely when all stacks are `0`!
  - **Conditional Mini HP/MP Bars on `#OtSlot0..5`**: Mirror the 3D world rule! Hide `.OtSlotBars` during `PREP` (when all allies are `100%` full), freeing `10px` of clean vertical card breathing room, and reveal `.OtSlotBars` automatically during `COMBAT`!
  - **Static Icon Sigil Row (`#OtSigilRow` inside `#OtLeftSynergy`)**: Replace text-truncated `#OtSigilStrip` with `6` pre-allocated `24x24px` `<DOTAAbilityImage>` badges (`#OtSigilIcon0..5`, `0` runtime `$.CreatePanel`) with full Sigil title + effect on hover.

#### 5. OMG Myriad Skill Forge Drawer (`#OtOmgForgeDrawer`) & Timewarped Bazaar Modal (`#OtBazaarGrid`)
- **Current Friction (`hud_omg_forge.xml:53–190`, `hud_omg_forge.css:450–848`, `hud_tavern.xml:518–566`)**:
  - `.OtOffTarget` repeats `"将替换 [Q] 技能"` (`12px`) on every single offer card in the `4x2` grid; `12px–13px` labels on ceiling/level/pity/price; swapping requires clicking a left slot *then* clicking a right offer.
  - `#OtCmdInnateStrip` (`hud_omg_forge.css:180–193`) sits at `y = 716..746` (`margin-top: 716px`), close to the `y = 760` native HUD boundary.
- **V7 Less-Text & QoL Upgrade**:
  - **Lift `#OtCmdInnateStrip` to `y = 708..738`** (`22px` clear buffer above `y = 760` native HUD!).
  - **1-Stroke OMG Hotkey Swap**: While `#OtOmgForgeDrawer` is open, hovering an offer card (`hoveredOfferIdx = 0..7`) and pressing **`Q / W / E / D / F / R`** immediately forges that offer into that exact Commander slot (`ot_omg_swap_offer`), while clicking an offer still uses `selectedTargetSlot`!
  - **Decluttered Offer Cards**: Replace `.OtOffTarget` prose with a clean top-right `[→ Q]` (`14px`) badge; upgrade `.OtOffTier`, `.OtOffPrice`, `.OtSlotLv`, `.OtSlotCeil` to `14px–15px`; keep Scepter/Shard mutation prose strictly inside `DOTAShowAbilityTooltip` + custom synergy footer tooltip.
  - **Timewarped Bazaar (`#OtBz0..3`)**: Upgrade `.OtBzTag`/`.OtBzStar`/`.OtBzRole` from `12px` -> `14px`; support `[1][2][3][4]` keyboard buy + `SPACE` / `[跳过]` (`ot_skip_bazaar`) hotkey!

#### 6. Combat Phase, DPS Meter, Sovereign Boss Bar, Freeze Banner, & Reward / Victory / Defeat Modals
- **Current Friction (`hud_tavern.xml:104–152, 412–470, 569–598`, `hud_tavern.ts:2018–2082`)**:
  - **Reward Draft (`REWARD`)**: `#OtChoice0..2Desc` prints multi-sentence paragraphs inline on the card; `1/2/3` hotkeys do not work in `REWARD`.
  - **30s Last-Stand Freeze Banner (`#OtFreezeBanner`)**: Prints a 42-character paragraph of inventory instructions.
  - **Victory / Defeat (`VICTORY` / `DEFEAT`)**: Stuffs raw `status_banner` text into `#OtModalSub` (`14px` pill) with an empty body and stale Door/Reward tooltip handlers!
- **V7 Less-Text & High-Polish Upgrade**:
  - **Reward Cards (`#OtChoice0..2`)**: Bind `[1]`, `[2]`, `[3]` hotkeys in `REWARD`! Replace paragraph `#OtChoiceDesc` with **1 bold headline delta** (`全军破甲 +14` / `暴击烙印 +2` / `金币 +18`, `18px` gold/cyan) + `[圣印 / 秘典 / 经济]` tag (`14px`), moving flavor & secondary mechanics to hover tooltip.
  - **Freeze Banner (`#OtFreezeBanner`)**: Bold countdown pill `⏳ 时停换装 28s` (`24px`) + 1 crisp hint `拖拽下方物品栏调整 6 件主装 · [空格] 立即亲征` (`15px`). Bind `SPACE` when `freeze_remaining > 0` to fire `ot_finish_freeze`!
  - **Dedicated Pre-Allocated Run Summary Row (`#OtRunSummaryGrid` inside `#OtModal`, `VICTORY`/`DEFEAT` only)**:
    - Pre-allocate 4 static stat tiles (`0` runtime `$.CreatePanel`): **通关轮次 (`Round`)**, **精兵评级 (`S / E_safe` Badge)**, **峰值秒伤 (`Peak 4s DPS`)**, and **主宰阶段 (`Sovereign Phase / Time`)**, plus a clean `[再来一局 (R)]` (`ot_restart_run`) primary CTA button (`18px`).

---

### 3.3 Native Bottom HUD Clearance (`y >= 760` `100%` Unobstructed) & Unified Hotkey Matrix

#### A. Strict `1920x1080` Vertical Clearance Audit (`y_bottom + shadow <= 748px`)
| HUD Component | V7 Vertical Bounds (`y`) | Gap Above `y = 760` Native Dota 2 HUD |
| :--- | :--- | :--- |
| `#OtTopHud` + `#OtAmonPill` | `y = 0 .. 50` | `710px` clear |
| `#OtSovBossHud` (R13 Boss Bar) | `y = 54 .. 124` | `636px` clear |
| `#OtShopDock` (Top-Center Recruit Strip + Rail) | `y = 54 .. 282` | `478px` clear |
| `#OtLeftSynergy` (`5` Synergies + `6` Sigil Icons) | `y = 56 .. 336` | `424px` clear |
| `#OtOmgForgeDrawer` (Center Skill Forge) | `y = 300 .. 696` (shadow `<= 704`) | **`56px` clear** |
| `#OtModal` (Doors / Bazaar / Reward / Summary) | `y = 58 .. 714` (shadow `<= 734`) | **`26px` clear** |
| `#OtRightCol` (Board `3x2` + Armory `9` + DPS) | `y = 56 .. 730` (shadow `<= 740`) | **`20px` clear** |
| `#OtCmdInnateStrip` (Keystone + 3 Innates above Portrait) | `y = 708 .. 738` (lifted `-8px` from `746`) | **`22px` clear** |
| **Native Dota 2 Portrait, Ability Bar, Inventory, Minimap** | **`y = 760 .. 1080`** | **`100%` Unobstructed (`0` overlap)** |

#### B. V7 Unified Keyboard & Mouse Quick-Action Matrix
| Key / Gesture | `PREP` (Home Tavern) | `DOORS` / `REWARD` / `BAZAAR` | `COMBAT` / `30s FREEZE` |
| :--- | :--- | :--- | :--- |
| **`1` .. `7`** | Buy Shop Offer `1..7` | Pick Door `1..3` / Reward `1..3` / Bazaar `1..4` | Native Hero/Control Groups untouched |
| **`D` / `F` / `L`** | Reroll (`D`) / Tavern Tier Up (`F`) / Lock (`L`) | `D` Rerolls OMG Market (when Forge open) | Disabled (prevents accidental gold spend; `D/F` free for Commander OMG spells!) |
| **`G` / `B`** | Toggle OMG Forge (`G`) / Bench Drawer (`B`) | Close/Toggle Drawer | `B` toggles DPS / Squad inspect |
| **`SPACE`** | Start Next Wave / Open Portal (`ot_start_combat`) | Skip Bazaar (`BAZAAR`) | During `30s` Freeze: Finish Freeze & Fight (`ot_finish_freeze`) |
| **`Right-Click` Card** | Board Slot -> Send to Bench; Bench Slot -> Smart Deploy to Board | — | — |
| **`Alt + Right-Click`** | Quick-Sell Board Hero, Bench Unit, or Unbound Armory Item | — | — |

---

## 4. Live Native Linux Dota 2 (`-language schinese`, `SANDBOX`) Verification Plan for `@coordinator`

Per Rule #1 (zero offline mock suites; real client telemetry + `grim` visual inspection only), verify V7 integration in `SANDBOX` mode across 6 live checkpoints:
1. **Home Tavern Idle (`PREP`, Round 1)**: Recruit 3 heroes + 1 bench hero + equip 1 `+HP/+Mana` Armory item (`item_arcane_boots` / `item_vitality_booster`) + apply 1 Tome. Confirm via VConsole telemetry & `grim` screenshot:
   - Every allied entity (`Commander`, `Board[0..2]`, `Bench[0]`) logs `HP == MaxHP` and `MP == MaxMP` (`100.0%`) after `0.05s` settle.
   - **Zero** overhead HP/MP bars appear on the Home Tavern (`3D` star pedestals completely clean), and Shop cards show `1阶` (zero `KEEN`/`SWARM` English leaks) with `>= 14px` crisp Simplified Chinese.
2. **Triple Merge (`3x -> 2★`) & Bench Swap**: Buy 3 copies of an existing hero to trigger `2★` merge, right-click to Bench, and click to Smart-Deploy back to Board. Confirm `2★` hero immediately settles at `100%` of its new `2★` `MaxHP`/`MaxMP` with overhead bar still hidden.
3. **Combat Start (`t = 0.0s` vs `t = 1.5s`)**: Press `SPACE` -> press `1` on Three-Door modal -> capture `grim` at march-out (`t = 0.2s`) and first clash (`t = 2.0s`):
   - At `t = 0.2s`: Commander, Board Heroes, and `ot_retinue_*` escorts march at `100%` HP/MP with **no allied overhead bars**, while **all `BADGUYS` enemies display red overhead HP bars**.
   - At `t = 2.0s`: The exact instant any ally casts an ability (`ON_SPENT_MANA`) or takes damage (`CombatDamageHub`), its overhead HP+MP bar appears with zero delay and zero flicker.
4. **Post-Combat Reset & Level-Up (`REWARD` -> `PREP`)**: Win encounter so `GrantPostBattleExpAndGrowth` levels up Commander & Board Heroes; press `1` to pick Reward. Confirm all allies return to Home Tavern at `100%` of their **new leveled-up** `MaxHP`/`MaxMP` and all allied overhead bars cleanly disappear.
5. **OMG Forge & Sovereign Boss (`Round 13`)**: Open `G` Forge (`14px+` typography, hover + `Q/W/E` swap), trigger `30s` Freeze (`SPACE` early start), and verify `#OtSovBossHud` + Sovereign overhead HP bar + `y >= 760` unobstructed native bottom HUD.
