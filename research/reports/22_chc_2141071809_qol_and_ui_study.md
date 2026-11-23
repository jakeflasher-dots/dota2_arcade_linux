# Report 22 — Workshop `2141071809` (*Custom Hero Clash*) Deep Study: Quality-of-Life Mechanics, Panorama UI/UX Craft & Actionable Integration Blueprint for `outworld_tavern`

**Workshop Reference**: `2141071809` (*CUSTOM HERO CLASH* / *乱战先锋*)  
**Unpacked Archive**: `/home/jakeshea/dota2-arcade-linux/research/unpacked/2141071809_custom_hero_clash/` (`521.22 MiB` VPK · `804` plaintext Lua VScripts · `0` encrypted Lua modules · `66` XML + `65` CSS + `108` JS decoded Panorama files · `14` nested map VPKs · full `addon_schinese.txt`)  
**Target Addon Mapping**: `addons/outworld_tavern/` (`100% SANDBOX` mode · `-language schinese` · 8-Slot OMG Myriad Forge · 3×2 Board + 8 Bench + 9 Armory · Unified `F4` Shop · `214px` Tactical Minimap · 8-Biome Multi-Tier Mountain Battlegrounds)

---

## Executive Summary

*Custom Hero Clash* (`2141071809`) is one of the longest-running, highest-retention OMG ability-draft arena/PvE-wave hybrids on the Dota 2 Arcade. Auditing all `239` decoded Panorama files (`66` XML, `65` CSS, `108` JS) and `804` plaintext server VScripts alongside `outworld_tavern`'s current V5/V7 Lite HUD (`hud_tavern.ts`, `hud_omg_forge.ts`, `omg_engine.ts`, `combat_damage_hub.ts`, `armory_engine.ts`) yields two clear conclusions:

1. **Where `outworld_tavern` Already Outperforms CHC Engineering-Wise (`120+ FPS` Guardrails)**:
   - `outworld_tavern` enforces **zero runtime `$.CreatePanel` churn**, **monotonic `rev`-gated CustomNetTables** (`0` JSON stringification), **GPU `scaleX()` bars & `translate3d()` world callouts**, **`s2r://` strict URI validation**, **conditional full-vitality overhead HP/MP bar hiding** (`modifier_ot_ally_vitality_bar`), and **`100%` bottom-HUD clearance (`y < 752`)**.
   - By contrast, several legacy CHC Panorama scripts rely on frame-0 `$.Schedule(0, ...)` polling loops (`ability_charges/index.js`, `round_panel.js`, `gold_history.js`, `shop_extender.js`), runtime `$.CreatePanel` / `RemoveAndDeleteChildren()` churn (`dps_counter.js`, `round_panel.js`), and expensive `blur: gaussian(8..10)` passes (`dps_counter.css`) that degrade Linux Vulkan frame pacing. **We must adopt CHC's UX designs while strictly re-implementing them on `outworld_tavern`'s static, `rev`-gated architecture.**

2. **Where CHC's Veteran UX Polish Exposes High-Value, Low-Risk Wins for `outworld_tavern`**:
   - **Per-Spell / Per-Item Combat Damage Breakdown (`dps_counter.js/.lua`)**: `outworld_tavern`'s `#OtDpsMeter` currently shows unit totals (`Commander` + `6` Board slots), **but `#OtDps0..6` rows have zero `onmouseover` tooltips**, leaving players unable to tell which drafted OMG spell, item proc, basic attack, or summon actually carried the round.
   - **Client-Instant Multi-Stop Camera Distance & Smooth Focus (`settings.lua`, `barrage.js`, `camera.lua`, `actions.js`)**: `outworld_tavern` currently uses a rigid 2-state server override (`1380/1750` Prep, `1750/2050` Combat), and `#OtCommanderPill` has no click-to-focus/follow action — right as the terrain overhaul introduces multi-tier mountain bastions (`Tier 1=256, Tier 2=384, Tier 3=512+`) where `2250` panoramic sightlines and Z-aware minimap panning shine.
   - **In-Place `Q/W/E/D/F` OMG Slot Reordering + Chase-Roll Protection (`draggable_abilities.js`, `reorder.lua`, `ability_select.js`)**: `OmgLoadoutEngine` currently locks drafted Basic spells into whichever slot they were bought into (`BASIC_0..4`), with no way to swap `Q <-> W <-> E <-> D <-> F` for muscle memory, and hides server-computed Edict-Counter (`1.75×`) / Faction-Bridge (`1.85×`) roll matches behind `[Alt+Hover]`.
   - **Native `F4` Shop Collision Auto-Tuck & Prep Stash Auto-Sweep (`dps_counter.js`, `ability_select.js`, `override_dota_ui.js`, `round_manager.lua`)**: CHC listens to `#shop.ShopOpen` so right-docked custom HUD panels automatically slide out of the way of Valve's `F4` Shop, and sweeps Stash `9..14` into free inventory slots on return to base.
   - **Mid-Combat Wave/Anomaly Modifier Hover Pill & `0.35s` Modal Spawn Click-Shield (`round_panel.js`, `ability_select.js`, `drop_select.js`)**: CHC prevents frantic end-of-wave kiting clicks from accidentally selecting Card #1 on modal pop-in, and keeps active round modifiers hover-inspectable mid-fight (crucial for `outworld_tavern`'s `ANOMALY` rooms, whose Edicts only un-redact when `COMBAT` starts!).

---

## Part 1 — Exhaustive Audit of CHC (`2141071809`) QoL & Panorama UI/UX Patterns

### 1.1 Spell, Talent, Innate & Ability-Draft Inspection

| CHC Module | Exact Unpacked Files | Standout UX / VScript Pattern | Mapping & Assessment for `outworld_tavern` |
| :--- | :--- | :--- | :--- |
| **Draft Card Linked-Skill Badges** | `decoded/panorama/layout/custom_game/ability_select/ability_select.js` (`L188–203`, `L291–299`) + `scripts/ability_kv.js` (`L270–285`) | Calls `Abilities.GetLinkedAbilities(ability_name, true)` to display up to `3` mini `DOTAAbilityImage` badges (`#AbilitiesBonus_container`) on any draft card that grants companion sub-abilities (e.g., *Shadowraze*, *Sun Ray*, *Tree Grab/Throw*, *Astral Spirit*), each wired with independent `DOTAShowAbilityTooltip`. | `outworld_tavern` already ref-counts `LINKED_COMPANIONS` on the server (`omg_engine.ts:921–1031`), and mentioning companion sub-skills inside `OtOmgOffer` hover tooltips (or `1` static companion badge) clarifies multi-button spells before purchase. |
| **Mid-Flip Reroll Deal Animation** | `ability_select/ability_select.js` (`L219–244`) | On reroll, staggers cards by `0.05s * idx`, triggers `.rerolled` flip/spin class, swaps `abilityname` and localized label at `+0.20s` mid-flip so texture swap is masked by motion, and clears `.rerolled` at `+0.38s`. | Crisp tactile feel; `hud_tavern.ts:1500–1512` already uses staggered `.DealAnim` (`0.025s * idx`) on Tavern cards — adding the same lightweight `.DealAnim` class toggle to `OtOmgOffer0..7` on `ot_omg_reroll` makes Forge refreshes feel equally punchy at `0` layout cost. |
| **Chase-Skill Accidental-Reroll Lock (`BlockByFavourite`)** | `ability_select/ability_select.js` (`L215–218`, `L281–288`, `L575`) + `settings.lua` (`L31`, `L86–91`) | Highlights chase/favourite spells with `.BFavourite` (`favourite_border_png`) and applies `BlockByFavourite` (`0.5s–1.0s` cooldown lock on Reroll/Dismiss) whenever a chase spell appears so rapid reroll clicking cannot skip it. | Directly transferable to **Myriad Forge (`hud_omg_forge.ts`)**: when a `Tier 4` or **Active Door Edict Counter** spell rolls in `OtOmgOffer0..7`, a `0.45s` debounce on `#OtOmgRerollBtn` prevents muscle-memory `F5`/click spam from rolling past a jackpot offer! |
| **`0.5s` Modal Pop-In Input Shield** | `ability_select/ability_select.js` (`L272–275`), `drop_select/drop_select.js` (`L22–25`), `innates_upgrades/innates_upgrades.js` (`L11–14`) | Disables card activation (`enabled = false`) for `0.5s` (`0.35s–0.5s`) when a modal slides onto the screen so mid-combat right/left clicking never accidentally picks Choice #1 on frame 1. | **High-value, 5-line fix** for `hud_tavern.ts` (`DOORS`, `REWARD`, `MILESTONE_SHOP` transitions right after combat ends). |
| **In-Place `Q/W/E/D/F/R` Slot Reorder (`SwapAbilities`)** | `draggable_abilities/draggable_abilities.js` (`L108–231`), `ability_controls/ability_controls.js` (`L117–131`), `game/hero_builder/reorder.lua` (`L20–73`), `filters/order.lua` (`L9–19`, `L215–219`) | Overlays draggable handles on the ability bar (`F8` or tiny HUD button above stat branch) and executes server `reorder_entity:SwapAbilities(moved_name, next_name, true, true)`, preserving ability level, cooldown, charges, and autocast state. Auto-cancels if the hero issues a move/attack/cast order. | **Top gap in `outworld_tavern` Myriad Forge**: `OmgLoadoutEngine` (`omg_engine.ts`) currently has **no `BASIC_0..4` (`Q/W/E/D/F`) slot swap**! Allowing `[Shift+Click]` or drag-and-drop between unlocked Basic slots in `#OtOmgForgeDrawer` (swapping ratcheted `currentTier` ceilings + `SwapAbilities` + `signatureSlotId`) solves hotkey muscle-memory friction cleanly without touching native `#abilities` DOM. |
| **Innate HUD Slot & Upgrade Tree** | `innates_display/innates_display.js` (`L5–76`), `innates_upgrades/innates_upgrades.js` (`L10–90`) | Repurposes `#inventory_tpscroll_container` (`DOTA_KEYBIND_INVENTORYTP`) to display/cast/Alt-ping the hero's innate ability, and injects earned innate upgrades directly into `#DOTAAbilityTooltip`. | `outworld_tavern` already provides the static `#OtCmdInnateStrip` (`x=310..478, y=706..736`, `hud_omg_forge.xml:47–62`) with `DOTAShowAbilityTooltipForEntityIndex` hover. |
| **In-Game Sandbox / Demo Inspector** | `test_mode/index.js` (`L1–800`), `game/testmode/index.lua` | Categorized picker modals with auto-focused search inputs (`HeroSearchTextEntry`, `AbilitySearchTextEntry`, `RoundSearchTextEntry`), WTF toggle, dummy/round spawner, and custom layout round preview tooltips (`round_tooltip.xml`). | Validates `outworld_tavern`'s `100% SANDBOX` philosophy (`+1万金` button, instant biome switcher, `ot_cmd_*` console tools, `ot_ui_playtest` harness). |

---

### 1.2 Synergy Badges, Combo Exclusions & Attack-Capability Guards

- **Server-Driven Synergy & Exclusion Filtering (`game/hero_builder/abilities.lua:150–174`, `swap_abilities.js:51–90`)**:
  - CHC maintains `ABILITY_EXCLUSIONS_KV` (preventing broken or non-functional passive pairs from co-rolling) and `HERO_EXCLUSIONS_KV`, while visually badging `.SwapLocked` / `.BannedAbility` in `ability_builds` and `swap_abilities`.
  - `game/hero_builder/attack_capability.lua` (`AttackCapabilityChanger`) watches `ATTACK_TYPE_MODIFIERS` (e.g., Dragon Form, Metamorphosis, Berserker's Rage) so heroes dynamically switching between Melee and Ranged attack capabilities always restore `hero.original_attack_capability` cleanly when buffs expire.
- **Direct Lesson for `outworld_tavern`**:
  - In `omg_engine.ts:1543–1552`, `rollForgeOffersInternal` **already boosts offer weights by `1.85×` when `sp.factionBridge` matches an active Board Faction and `1.75×` when `sp.synergyTag` counters a current Door Edict**!
  - However, in `hud_omg_forge.ts:515–524`, `OtOmgOffer0..7` only prints `神杖·魔晶` in `vc.aghs` and `物理核心 · 发条共鸣` in `vc.role` — **it never tells the player whether that resonance is currently ACTIVE on their Board or whether the spell COUNTERS the selected Door's Edict!** Highlighting active synergy/counter matches with a crisp `破敕!` / `共鸣!` tag on `vc.aghs` turns hidden server math into immediate player delight.

---

### 1.3 Quick-Cast, Autocast Toggles & Smart Order Filtering

- **Autocast State Management (`creatures/ai/general.lua:83–84`, `modifier_auto_attack.lua:564–566`, `heroes/hero_bounty_hunter/bounty_hunter_jinada.lua:40–41`)**:
  - Whenever an AI unit or orb/proc ability initializes (`jinada`, `searing_arrows`, `frost_arrows`, etc.), CHC checks `if not ability:GetAutoCastState() then ability:ToggleAutoCast() end`.
  - In `outworld_tavern`:
    - Allied squad AI (`auto_ai.ts`) handles board units automatically, and `omg_engine.ts:1091` safely turns off `ToggleAutoCast()` when *removing* a replaced spell.
    - **Subtle Commander Friction**: When the Commander equips a pure attack-modifier orb in Myriad Forge (e.g., `drow_ranger_frost_arrows`, `jakiro_liquid_fire`, `huskar_burning_spear`, `clinkz_searing_arrows`, `enchantress_impetus`, `obsidian_destroyer_arcane_orb`, `tusk_walrus_punch`), it defaults to `AutoCast = false`, forcing manual `Alt+Key` toggling — and if toggled on, round-reset / re-bind paths should preserve the Commander's chosen `GetAutoCastState()`! Auto-enabling `ToggleAutoCast()` on newly forged attack-orb abilities (while letting the player toggle it off freely via native `Alt+Q/W/E/D/F/R` and keeping their preference across rounds) saves repetitive clicks every run.
- **Native Auto-Attack Settings Sync (`auto_attack_settings/index.js:1–61`)**:
  - CHC briefly queries `PopupSettings` on game start to read the player's Dota 2 Auto-Attack & Summoned-Unit Auto-Attack preferences. *(Note: Opening & closing `DOTAShowSettingsPopup` via `$.CreatePanel` at start causes a 1-frame popup flash; `outworld_tavern` does NOT need this hack because native C++ handles Commander auto-attack directly when `GameUI` leaves standard unit orders intact!)*
- **Arena-Bound & Fountain Cast Guards (`game/filters/order.lua:161–167, 313–383`)**:
  - Blocks targeted enemy casts while at the home fountain (`modifier_hero_refreshing`), blocks wasting 0-charge abilities (`#dota_hud_error_no_charges`), prevents selling active channel/leap items (`item_ogre_seal_totem` crash guard, `L156`), and auto-cancels UI ability-reorder mode if a movement/combat order arrives (`L215–219`).

---

### 1.4 DPS, Damage-Source & Economy Recap Telemetry

- **CHC's Per-Instance Damage Recap (`dps_counter/dps_counter.js:61–221`, `dps_counter.css`, `game/dps_counter.lua:38–124`)**:
  - **Server (`dps_counter.lua:38–82`)**: Resolves `inflictor:GetAbilityName()`, falling back to `"illusion"` (`unit:IsIllusion()`), `"summon"` (`hero ~= unit`), or `"attack"` (`hero == unit`). Accumulates `{ damage_type, damage_category, damage, count }` per source, broadcasting every `3s` during PvE waves and immediately at `OnRoundEndForTeam` with exact `end_time - start_time`.
  - **Client (`dps_counter.js:61–200`)**:
    - Top header displays `[第 N 回合] 伤害分解` + live millisecond round timer (`time.toFixed(3)` -> best adapted as `0.1s` `time.toFixed(1)`).
    - Summary header shows color-coded totals + a 3-segment stacked bar: **Physical** (`rgb(190, 16, 16)`), **Magical** (`#0ecde6`), **Pure** (`rgb(204, 174, 5)`).
    - Per-source rows show the spell/item/attack/summon icon, formatted damage (`FormatBigNumber`), hit/cast count (`×N`), native `DOTAShowAbilityTooltip` on hover, and `Alt+Click` chat ping (`alt_ping_dps_instance`).
  - **Economy Ledger (`gold_history/gold_history.js:99–116`)**: Tracks per-round creep gold, completion bonus, clear time, and cumulative income on a toggleable drawer.
- **Mapping onto `outworld_tavern` (`combat_damage_hub.ts` + `hud_tavern.ts`)**:
  - `outworld_tavern`'s `#OtDpsMeter` (`hud_tavern.ts:1816–1890`) already renders `7` static GPU `scaleX()` rows (`输出` / `承伤` / `治疗` tabs) with `0` `$.CreatePanel` churn.
  - **Missing Link**: `#OtDps0..6` rows currently have **zero hover tooltip and zero click-to-focus**, and `CombatDamageHub` (`combat_damage_hub.ts:558`) checks `const hasInflictor = infIdx > 0` without recording per-ability/per-item damage breakdown! Adding an `O(1)` cached `inflictorIdx -> sourceName` map in `CombatDamageHub` and binding a hover tooltip on `dpsRows[0..6].root` delivers `100%` of CHC's spell-by-spell analytical depth in **zero extra screen pixels**!

---

### 1.5 Camera Zoom, Smooth Panning & Focus Helpers

- **CHC Camera Architecture (`game/webapi/settings.lua:47–62`, `barrage/barrage.js:409`, `libraries/camera.lua:184–252`, `scripts/actions.js:25–32`)**:
  1. **Client-Side `GameUI.SetCameraDistance(dist)` (`1200..3000`)**: Applied directly in Panorama JS (`barrage.js:409`) with `0.2s` slider debounce (`settings.js:161–171`). Unlike server-only `SetCameraDistanceOverride`, client `GameUI.SetCameraDistance` responds on the exact frame the player clicks!
  2. **Smooth Pan + Automatic Unlock (`actions.js:25–32`)**:
     ```js
     GameUI.SetCameraTargetPosition(event.location, event.move_duration); // 0.5s smooth glide
     $.Schedule(0.5, () => GameUI.SetCameraTarget(-1)); // guarantee camera is never stuck locked!
     ```
  3. **Centroid Action Tracking (`camera.lua:45–59, 93–110`)**: Moves an invisible `150`-speed fly dummy toward the live hero centroid during duels when spectating/following, respecting per-player `smooth_camera` preferences.
- **Why This Matters Right Now for `outworld_tavern`'s Terrain Overhaul**:
  - As `outworld_tavern` restores dramatic multi-tier mountain peaks (`Z = 256 / 384 / 512+`), sunken river canyons, and 3-lane approaches (`halfSpan = 4864`), `1380 / 1750 / 2050` needs a wider **`2250` Panoramic (`全景`)** stop so highland cliff archers/bosses never clip the top bezel, `#OtCommanderPill` needs **1-click Commander select + center (`F1`-style)** and **right-click smooth follow toggle**, and `panCameraFromMinimapUV` (`hud_tavern.ts:3249`) should target terrain/unit Z rather than flat `ISLAND_FLOOR_Z = 128`.

---

### 1.6 Shop, Stash & Consumable QoL

- **Native `F4` Shop Collision Avoidance (`dps_counter.js:201, 289–294, 389`, `ability_select.js:621–623, 667`, `ability_builds.js:221–227`)**:
  - CHC hooks both `$.RegisterEventHandler("PanelStyleChanged", DOTA_SHOP, ...)` (checking `DOTA_SHOP.BHasClass("ShopOpen")`) and unhandled `DOTAHUDShopOpened` / `DOTAHUDShopClosed` events to set `dotaHud.SetHasClass("BShopOpen_Custom", true)` and **auto-hide right-docked custom panels whenever the native `F4` Shop is open**!
  - **Direct Win for `outworld_tavern`**: `#OtRightCol` (`width: 288px, align: right top, margin-top: 56px`) sits directly over the right side of the screen where Valve's `F4` `#shop` opens. Sliding `#OtRightCol` (`translateX(310px)`, `opacity: 0`) whenever `Game.IsShopOpen()` is true in `PREP` eliminates `100%` of visual overlap between `#OtRightCol` and the native Dota 2 Shop!
- **Courier Deadweight Cleanup (`override_dota_ui.js:29–47`)**:
  - Explicitly hides `#SelectCourierHotkey`, `#CourierDeliverHotkey`, `#DeliverItemsButton`, and `#OverflowIndicator` inside `#shop_launcher_block` so disabling courier UI never leaves orphan sub-buttons in the bottom-right corner (`y >= 760` stays `100%` clean).
- **`Auto-Stash` Sweep on Return to Base (`round_manager.lua:497–505`) & `Shift+Buy` Consumables (`filters/item.lua:64–135`, `actions.js:34–49`)**:
  - Automatically transfers items from Stash slots `9..14` into free Hero Inventory/Backpack slots `0..8` upon returning to base (`PREP`), ensuring shop purchases never sit forgotten in hidden Stash slots.

---

### 1.7 Buff / Status Clarity & Cooldown Precision

- **CDR-Aware Cooldown & Charge Ring Overlays (`scripts/better_cooldown.js`, `libraries/better_cooldown.lua`, `ability_charges/index.js`)**:
  - `better_cooldown.lua` syncs unit `GetCooldownReduction()` and `GetAbilityChargeRestoreTime(-1)` on `dota_player_used_ability` so custom radial overlays (`clip: radial(50% 50%, 0deg, -Xdeg)`) reflect real CDR.
  - `ability_charges/index.js` displays a green circular recharge border (`#8bdd4f`) around ability/item charge badges and switches the main slot face to the remaining charge restore countdown when `charges === 0`.
- **`Alt+Click` Buff/Debuff Inspection (`scripts/ping_modifiers_fix.js`, `libraries/ping_modifier_fix.lua`)**:
  - Attaches `Alt+Click` handlers to `#buffs` and `#debuffs` children (`0.5s` anti-spam guard) to format localized modifier name, stack count, and remaining duration.
- **Engineering Verdict for `outworld_tavern`**:
  - **Do NOT port `better_cooldown.js` (`60Hz` `$.Schedule(1/60)`) or `ability_charges/index.js` (`$.Schedule(0)` per-frame loop)**: `outworld_tavern` already runs `modifier_ot_omg_spell_upgrade` on `@both` Server & Client VMs (`addon_game_mode_client.lua`), so Valve's native C++ ability bar & tooltips compute CDR, mana cost reduction, and AoE bonuses natively in C++ at `0` JS cost!

---

### 1.8 Round / Wave Preview Banners & Hover Enemy-Spell Inspector

- **CHC `#RoundInfo` & `#RoundQuestion` Hover Drawer (`round_panel/round_panel.js:183–258`, `round_panel.css:293–324`)**:
  - Displays round number, wave name, Boss/MiniBoss mask (`round_boss_mask_png.vtex`), Auto-Ready checkbox, and a `?` button (`question_button_png` -> morphs into `question_button_skull_png` whenever `BHasDifficultyScalers` is active!).
  - Hovering `#RoundInfo` reveals multi-column enemy intelligence:
    1. **Active Difficulty Scalers** (`Tier I..V` with highlighted `<span class='GameplayVariable'>` numbers),
    2. **Special Round Totems** (`#special_round_effects`), and
    3. **Enemy Creep/Boss Active & Passive Abilities** (icon, active/passive bevel, mana cost, cooldown, and localized description).
- **World-Anchored Interactive Totem Tooltips (`totem_tooltips/totem_tooltip_manager.js:10–78`)**:
  - Projects world `3D` positions via `Game.WorldToScreenX/Y` and attaches `UIShowCustomLayoutParametersTooltip` on hover. *(Note: `outworld_tavern`'s `#OtWorldOverlay` in `hud_tavern.ts:1190–1277` already implements a superior `0.10s` `translate3d()` version clamped to `y <= 685` and `0Hz` in `COMBAT`!)*
- **Direct Application to `outworld_tavern`**:
  - In `outworld_tavern`, `DOORS` has great pre-combat preview cards — **except during `COMBAT` (especially in `ANOMALY` rooms, where enemy identity & Edicts are redacted `???` until `COMBAT` starts, `hud_tavern.ts:1137`)**, `#OtOpenDoorsBtn` hides when `PREP` ends! Making `#OtPhasePill` / `#OtBiomeActiveBadge` display a live Edict/Anomaly indicator in `COMBAT` with a full hover breakdown of the active wave's revealed Edicts + Amon Counter-Skills closes this exact mid-combat blind spot.

---

### 1.9 Hover Tooltips & Native `#DOTAAbilityTooltip` Extenders

CHC demonstrates three clean Panorama tooltip patterns:
1. **Global Native `#DOTAAbilityTooltip` Extender (`tooltip_extender/tooltip_extender.js:31–63, 170–207, 314–330`)**:
   - Registers `$.RegisterForUnhandledEvent("DOTAShowAbilityTooltip")` and `DOTAShowAbilityTooltipForEntityIndex`, parenting a **single pre-built static XML block** (`#Custom_AbilityTarget`) into Valve's `Tooltips -> DOTAAbilityTooltip -> AbilityDetails` right after `#AbilityTarget`!
   - Dynamically populates **Damage Category** (`攻击` `#FF8800` / `法术` `#FC65FF` / `复合` `#00FFEA`), **Damage Flags** (`生命值移除` / `反射` / `忽略基础护甲` / `无技能增强`), **Ability Draft Notes**, and **Inline Aghanim's Scepter / Shard Upgrades** without replacing Valve's native C++ ability tooltip!
2. **Delayed Micro-Button Tooltips (`ability_controls.js:40–53`)**:
   - Uses a `0.35s–0.5s` `$.Schedule` (cancelled on `onmouseout`) on small central toolbar buttons so sweeping the mouse across the center of the screen never flashes unwanted popups.
3. **Client-Side Special Value Formatter (`scripts/ability_kv.js:198–261`)**:
   - Highlights the active ability level (`<span class="GameplayVariable">`) and applies damage-type CSS classes (`DamageTypePhysical`, `DamageTypeMagical`, `DamageTypePure`).

---

### 1.10 Visual Framing, Simplified Chinese Typography (`>=14px–36px`), HUD Clearance & Performance Audit

Auditing CHC's `addon_schinese.txt` and `65` CSS files against `outworld_tavern`'s guardrails:

| Engineering Dimension | CHC (`2141071809`) Implementation | `outworld_tavern` Guardrail Verdict |
| :--- | :--- | :--- |
| **Simplified Chinese Typography** | Headers `20px–30px`, damage/stat rows `16px–18px`, hints `15px–17px` (`text-overflow: shrink`, heavy `2px 2px 4px 2 #00000090` drop shadows). Only 1 minor violation (`#selection_reroll_count` at `13px`, `ability_select.css:344`). | **Adopt `14px–32px` CJK sizing + `text-overflow: shrink` + crisp dark shadows**; keep `0` sub-`14px` rules. |
| **Bottom Native HUD (`y >= 760`)** | Violates bottom clearance in 3 places: `#RoundGrid` (`margin-bottom: 37px` -> `y ≈ 968`), `#PreparePanel` (`margin-bottom: 57px`), and `#innate_ability` injected into `#inventory_tpscroll_container`. | **Reject bottom-HUD injection**: keep `100%` of custom UI strictly at `y < 752` (`#OtCmdInnateStrip` at `y = 706..736`, `#OtMinimapWrap` top-left or clear of native HUD). |
| **Right-Handed / Flipped Minimap (`.HUDFlipped`)** | Consistently supports `.HUDFlipped` (`ability_select.css:26`, `dps_counter.css:24`, `round_panel.css:361`). | Good defensive CSS practice alongside `Wide16x9` (`16:9` vs `16:10`). |
| **Runtime DOM Churn (`$.CreatePanel`)** | Heavy runtime `$.CreatePanel` + `RemoveAndDeleteChildren()` in `dps_counter.js`, `round_panel.js`, `ability_select.js`, and **per-frame `DOTAShopItem` creation/deletion in `shop_extender.js:222–237`**! | **Strictly Reject**: use `100%` pre-allocated XML pools (`0` runtime `$.CreatePanel`). |
| **JS Timer Cadence & GPU Blur** | Five `$.Schedule(0, ...)` every-frame loops + `blur: gaussian(8..10)` in `dps_counter.css:48, 302`. | **Strictly Reject**: use event-driven / `rev`-gated updates (`0.08s–0.15s` max when active, `0Hz` when idle) and `0` Gaussian blur passes for locked `120+ FPS` on Native Linux Vulkan. |

---

## Part 2 — Top 5 Highest-Value, Low-Risk QoL & UI Enhancements for `outworld_tavern`

Ranked by **Gameplay Clarity & Polish Impact ÷ Implementation Risk**, designed to integrate cleanly alongside the multi-tier mountain terrain overhaul with **zero new complex UI screens**, **zero runtime `$.CreatePanel`**, **`>= 14px` Simplified Chinese typography**, and **`100%` `y < 752` clearance**:

| Rank | Enhancement | Inspired By (CHC) | Target `outworld_tavern` Files | Risk / Perf Cost |
| :---: | :--- | :--- | :--- | :---: |
| **#1** | **Per-Spell / Per-Item Combat Damage Breakdown Tooltip on `#OtDps0..6` + Live Round Clear Timer + Click-to-Focus** | `dps_counter.js` + `game/dps_counter.lua` | `combat_damage_hub.ts`, `contracts.d.ts`, `hud_tavern.ts` | **Very Low** (`0` new XML panels, `O(1)` inflictor cache) |
| **#2** | **Client-Instant 3-Stop Camera Zoom (`1420 / 1800 / 2250`), `#OtCommanderPill` Quick-Focus / Follow & Elevation-Aware Minimap Pan** | `settings.lua`, `barrage.js`, `camera.lua`, `actions.js` | `hud_tavern.ts`, `GameMode.ts` | **Very Low** (`0ms` client zoom, ideal for `Z=256..512` mountains) |
| **#3** | **Myriad Forge `Q/W/E/D/F` In-Place Slot Reordering + Live `破敕`/`共鸣` Offer Badges + `0.45s` Chase-Roll Reroll Guard + Orb Autocast** | `draggable_abilities.js`, `reorder.lua`, `ability_select.js`, `general.lua` | `omg_engine.ts`, `GameMode.ts`, `contracts.d.ts`, `hud_omg_forge.ts/.css` | **Low** (reuses existing `OtOmgOffer0..7` & `SwapAbilities`) |
| **#4** | **Zero-Collision Native `F4` Shop Auto-Tuck (`#OtRightCol`) + Courier Button Cleanup + Prep-Phase Stash `9..14` Auto-Sweep** | `dps_counter.js`, `override_dota_ui.js`, `round_manager.lua` | `hud_tavern.ts/.css`, `armory_engine.ts` | **Very Low** (~35 LOC total, eliminates right-edge overlap) |
| **#5** | **Mid-Combat Active Edict / Revealed-Anomaly Top-Bar Hover Inspector + `0.35s` Modal Pop-In Click-Shield** | `round_panel.js`, `ability_select.js`, `drop_select.js` | `hud_tavern.ts`, `GameMode.ts` | **Very Low** (~30 LOC total, fixes `ANOMALY` mid-combat blind spot) |

---

### Detailed Blueprint #1 — Per-Spell / Per-Item Combat Recap Tooltip on `#OtDpsMeter` + Live Clear Timer

#### Problem Solved
In `hud_tavern.ts:1816–1890`, `#OtDpsMeter` renders `7` static unit rows (`Commander` + `6` Board slots), **but hovering `#OtDps0..6` currently shows nothing**! Players testing 8-slot OMG builds + 6 items + Faction bridges in `SANDBOX` cannot see whether *Storm Bolt*, *Chain Frost*, *Maelstrom*, basic attacks, or summons dealt the lion's share of damage, nor compare live elapsed round seconds against Amon's benchmark (`last_base_sec`).

#### Zero-Churn Architecture
1. **Server (`src/vscripts/core/combat_damage_hub.ts`)**:
   - Add `private inflictorNameCache: Record<number, string | undefined> = {};` cleared in `BeginCombatRound`.
   - Inside `onDamageFilter` (`L835`, where `statRows[aKey]` already increments `dealtPhys`/`dealtMag`/`dealtPure`), resolve source key in `O(1)`:
     - If `infIdx > 0`: look up `this.inflictorNameCache[infIdx]`; on first miss only, call `EntIndexToHScript(ev.entindex_inflictor_const)?.GetAbilityName()` and cache it!
     - Else if `attacker !== undefined && attackerEntry?.entindex !== attackerIdx`: `"summon"` (retinue/ward/eidolon damage rolled into parent slot).
     - Else: `"attack"`.
   - Accumulate `{ dmg, hits, dtype }` in `r.sources[srcKey]` (`Record<string, { dmg: number; hits: number; dtype: number }>`), plus record `combatStartTime = GameRules.GetGameTime()` in `BeginCombatRound`.
   - In `BuildStatsPayload` (`L410`, called **only** on throttled `dirty` flushes and `EndCombatRound`), pack `elapsed_sec: math.max(0.1, math.floor((now - this.combatStartTime) * 10) / 10)` and top-5 sorted `sources_csv` (`"ability_or_item:dmg:hits:dtype,..."`) onto each `OtCombatStatRowPayload`.
2. **Client (`src/panorama/hud_tavern.ts`)**:
   - Display `第3轮 · 11.4s` in `#OtDpsRound` (`L1854`).
   - Wire `dpsRows[i]` (`onactivate` -> select & camera-focus that unit; `onmouseover` -> `DOTAShowTitleTextTooltip` formatting the top 5 damage sources with localized Chinese spell/item names via `$.Localize("#DOTA_Tooltip_ability_" + src)`, hit counts `×N`, `%` share, `秒均 DPS`, physical/magical/pure split, and taken/reflect/heal totals!).

```ts
// Drop-in hover & click wiring for static dpsRows[0..6] in hud_tavern.ts (0 CreatePanel!):
let cachedDpsSorted: NetworkedData<OtCombatStatRowPayload>[] = [];

dpsRows.forEach((v, i) => {
    v.root?.SetPanelEvent("onactivate", () => {
        const r = cachedDpsSorted[i];
        if (!r) return;
        if (r.key === "commander") {
            const cmdEnt = Players.GetPlayerHeroEntityIndex(Players.GetLocalPlayer());
            if (cmdEnt > 0 && Entities.IsValidEntity(cmdEnt)) {
                GameUI.SelectUnit(cmdEnt, false);
                const org = Entities.GetAbsOrigin(cmdEnt);
                if (org) GameUI.SetCameraTargetPosition(org, 0.16);
            }
        } else {
            const sIdx = parseInt(r.key, 10);
            if (!isNaN(sIdx) && sIdx >= 0 && sIdx < BOARD_SLOTS) selectSlot(sIdx, true);
        }
    });
    bindTooltipTitle(v.root, () => {
        const r = cachedDpsSorted[i];
        if (!r) return null;
        const stats = CustomNetTables.GetTableValue("ot_combat_stats", "live");
        const dur = Math.max(0.5, stats?.elapsed_sec || 1);
        const total = Math.max(0, r.dealt_total || 0);
        const dps = Math.round(total / dur);
        const lines: string[] = [
            `• 总输出 ${fmtComma(total)} (${fmtComma(dps)}/秒) — 物理 ${fmtComma(r.dealt_phys)} / 魔法 ${fmtComma(r.dealt_mag)} / 纯粹 ${fmtComma(r.dealt_pure)}`,
        ];
        if (r.sources_csv) {
            lines.push("• 伤害来源明细 (前5项)：");
            for (const entry of r.sources_csv.split(",")) {
                const [rawName, dmgStr, hitsStr, dtStr] = entry.split(":");
                if (!rawName) continue;
                const dmg = parseInt(dmgStr || "0", 10) || 0;
                const pct = total > 0 ? Math.round((dmg * 100) / total) : 0;
                const srcCn =
                    rawName === "attack"
                        ? "普通攻击"
                        : rawName === "summon"
                          ? "随从/召唤物"
                          : $.Localize(`#DOTA_Tooltip_ability_${rawName}`);
                const dtCn = dtStr === "2" ? "魔" : dtStr === "4" ? "纯" : "物";
                lines.push(`  ▸ ${srcCn} [${dtCn}]：${fmtComma(dmg)} (${pct}% · ${hitsStr}次)`);
            }
        }
        lines.push(
            `• 承受伤害：${fmtComma(r.taken_total)} (反伤 ${fmtComma(r.taken_reflect)}) · 治疗恢复：${fmtComma(r.healed_total || 0)}`,
        );
        return [`${r.label} · 实战伤害分解 (${dur.toFixed(1)}s)`, lines.join("\n")];
    });
});
```

---

### Detailed Blueprint #2 — Client-Instant 3-Stop Camera Zoom (`1420 / 1800 / 2250`), Commander Quick-Focus & Mountain-Z Minimap Panning

#### Problem Solved
1. With the terrain overhaul restoring multi-tier mountain peaks (`Z = 256, 384, 512+`) and carved river gorges across `9728×9728` arenas, a binary server-side zoom (`1750` vs `2050` in Combat) lacks a true panoramic tactical stop (`2250`) for reading 3-lane cliff ambushes and Round 13 Sovereign arena mechanics, and incurs a C->S->C roundtrip instead of instant client response.
2. `#OtCommanderPill` (`hud_tavern.xml:45–48`) sits prominently in the Top Bar with `hittest="true"` for tooltips, yet clicking it does nothing when the player wants to snap the camera back to their Commander!
3. `panCameraFromMinimapUV` (`hud_tavern.ts:3249–3254`) always passes `ISLAND_FLOOR_Z = 128`, causing slight vertical frustum offset when clicking northern `Z = 384..512` mountain bastions on the minimap.

#### Clean Integration
- **3-Stop Client-Instant Camera Zoom (`#OtCamZoomBtn` in `hud_tavern.ts`)**:
  - Cycle `camZoomPreset` (`0 = 近景 1420`, `1 = 标准 1800`, `2 = 全景 2250`) immediately on the client via `GameUI.SetCameraDistance(dist)` (zero latency!) while notifying `GameMode.ts` (`SetCameraDistanceOverride(-1)` or matching `dist` so C++ server override never fights client `GameUI.SetCameraDistance`).
  - Auto-apply `1420` (crisp hero/card inspection) on the Home Tavern unless overridden, and `1850` / `2250` upon entering 3-lane `COMBAT` / `MILESTONE_COMBAT`. Right-clicking `#OtCamZoomBtn` resets to default distance and recenters on the active arena/Commander!
- **`#OtCommanderPill` Quick-Focus & Toggleable Smooth Follow**:
  - **Left-Click `#OtCommanderPill`**: Selects Commander (`GameUI.SelectUnit(cmdEnt, false)`) and glides camera (`0.18s`) to `Entities.GetAbsOrigin(cmdEnt)` (`actions.js:30–31` pattern).
  - **Right-Click `#OtCommanderPill`**: Toggles `commanderCamFollow` during `COMBAT` / `MILESTONE_COMBAT` (`GameUI.SetCameraTarget(cmdEnt)` when enabled, auto-releasing `GameUI.SetCameraTarget(-1)` if the player drags `#OtMinimapHit` or when combat ends!).
- **Elevation-Aware Minimap Pan (`panCameraFromMinimapUV`)**:
  - Sample the nearest live unit Z in that minimap quadrant (or `ISLAND_FLOOR_Z + 160` in highland zones) so clicking a cliff enemy dot (`CliffDot`, `org[2] >= 210` at `hud_tavern.ts:3389`) frames the mountain terrace dead-center!

---

### Detailed Blueprint #3 — Myriad Forge `Q/W/E/D/F` In-Place Slot Reordering, Live `破敕`/`共鸣` Offer Badges, Chase-Roll Guard & Orb Autocast

#### Problem Solved
1. **Muscle-Memory Hotkey Trap**: In `OmgLoadoutEngine` (`omg_engine.ts`), if a player upgrades `Q` (`BASIC_0`) to `T3` and unlocks `D` (`BASIC_3`), they cannot swap their `Q` and `W` or `D` abilities to put mobility on `W` and stun on `Q`!
2. **Hidden Roll Intelligence**: `omg_engine.ts:1543–1552` already weights offers `1.85×` for active Board Factions and `1.75×` for active Door Edicts, yet `OtOmgOffer0..7` cards don't visually badge `破敕!` (counters current Door Edict) or `共鸣!` (matches active Board Faction), nor guard `#OtOmgRerollBtn` for `0.45s` when a chase `T4` / `破敕` offer appears.
3. **Orb Autocast Friction**: Newly forged attack-modifier orbs (`frost_arrows`, `liquid_fire`, `searing_arrows`, `burning_spear`, `arcane_orb`, `impetus`, `walrus_punch`) start with `AutoCast = false`.

#### Clean Integration
1. **Server `ReorderBasicSlots(slotIdA, slotIdB)` (`omg_engine.ts` + `ot_omg_reorder_slots` in `contracts.d.ts`)**:
   - Validate both `slotIdA` and `slotIdB` are unlocked `BASIC_0..4` slots (`slotA.category === "BASIC" && slotB.category === "BASIC"`) in `PREP` / `MILESTONE_PREP`, and neither has an in-flight async precache (`pendingPrecacheSlotAbility`).
   - If both have live ability handles on `hero`: call `hero.SwapAbilities(abA, abB, true, true)`. (If one slot is unlocked-but-empty `""`, place the non-empty ability into the target `barIndex` via `placeAbilityIntoBarIndex`.)
   - Swap `abilityName`, `currentTier` (so the player's paid tier ceiling moves *with* their preferred hotkey!), `abilityTier`, `currentLevel`, `maxLevel`, `isBirth`, `appliedSlotAbilityName`, and update `this.signatureSlotId` if it pointed to `slotIdA` or `slotIdB`! **Zero `AddAbility`/`RemoveAbility` calls, zero C++ handle churn!**
2. **Client Interaction (`hud_omg_forge.ts`)**:
   - Clicking an already-selected `BASIC` slot or `[Shift+Left-Click]` on another unlocked `BASIC` slot swaps `selectedSlotId <-> clickedSlotId` with `ui_select_arrow` feedback (mirroring `hud_tavern.ts:2641`'s `[Alt+Left-Click]` board-slot swap!).
3. **Live `破敕` / `共鸣` Card Badges & `0.45s` Chase-Roll Debounce**:
   - Add `matches_edict?: 0 | 1` and `matches_faction?: 0 | 1` booleans to `OtOmgOfferPayload` (`omg_engine.ts:1792`, computed right where `doorEdicts` and `activeFactions` are already known!).
   - In `hud_omg_forge.ts:515`, prepend `破敕` (emerald) or `共鸣` (gold) to `vc.aghs` and toggle `.CounterOffer` border glow on `vc.root`. When any newly rolled offer has `tier === 4 || matches_edict === 1`, set a `0.45s` guard on `#OtOmgRerollBtn` (`ability_select.js:284` pattern) so rapid rerolling never skips a key counter!
4. **Smart Attack-Orb Autocast Default**:
   - In `instantiateAndAttachSlotAbility` (`omg_engine.ts:1270`), if `(newAb.GetBehaviorInt() & AbilityBehavior.AUTOCAST) !== 0 && !newAb.GetAutoCastState()`, call `newAb.ToggleAutoCast()` once on equip, and preserve Commander `GetAutoCastState()` across round transitions (`RestoreBoardToPrepPositions`).

---

### Detailed Blueprint #4 — Zero-Collision Native `F4` Shop Auto-Tuck (`#OtRightCol`), Courier Cleanup & Prep Stash Auto-Sweep

#### Problem Solved
- Pressing `[F4]` (or clicking the Gold button) opens Valve's native `#shop` drawer on the right edge of the screen (`x ≈ 1480..1920`), directly overlapping `#OtRightCol` (`width: 288px, right: 6px, y: 56..732`).
- Residual courier sub-elements (`#OverflowIndicator`, `#DeliverItemsButton`) inside `#shop_launcher_block` can flicker if an item touches Stash `9..14`, and items bought while momentarily out of shop trigger bounds can sit in Stash `9..14` instead of entering Commander Armory `0..8`.

#### Clean Integration
1. **Panorama Auto-Tuck (`hud_tavern.ts` + `hud_tavern.css`)**:
   - Inside `syncNativeShopSelectionAndGold()` (`hud_tavern.ts:3176`, already running every `0.08s`):
     ```ts
     const nativeShopOpen = !isCombatActive() && Game.IsShopOpen();
     cls(P.rightCol, "NativeShopOpen", nativeShopOpen);
     if (nativeShopOpen && omgForgeDrawerOpen) {
         closeOmgForgeIfOpen(); // mutual exclusion so Forge and F4 Shop never collide
     }
     ```
   - Conversely, when opening Myriad Forge (`setOmgForgeOpen(true)` in `hud_omg_forge.ts:258`), if `Game.IsShopOpen()` is true, dispatch `$.DispatchEvent("DOTAHUDToggleShop")`!
   - In `hud_tavern.css`:
     ```css
     .OtRightCol {
         transition-property: transform, opacity;
         transition-duration: 0.16s;
     }
     .OtRightCol.NativeShopOpen {
         opacity: 0;
         transform: translateX(310px);
     }
     ```
   - In `syncNativeShopSelectionAndGold()`, collapse `["SelectCourierHotkey", "CourierDeliverHotkey", "DeliverItemsButton", "OverflowIndicator"]` under `cachedShopBtn` once (CHC `override_dota_ui.js:33–46`).
2. **Server Prep-Phase Stash Auto-Sweep (`src/vscripts/core/armory_engine.ts`)**:
   - In `ReconcileCommanderInventory(hero)` when `!this.inFrontlineLoanMute`: before scanning slots `0..8`, check Stash slots `9..14`; if any slot `0..8` is free, call `hero.SwapItems(stashSlot, freeArmorySlot)` (CHC `round_manager.lua:497–505` pattern, using `SwapItems` instead of `TakeItem`+`AddItem` to avoid handle churn!).

---

### Detailed Blueprint #5 — Mid-Combat Active Edict / Revealed-Anomaly Top-Bar Pill & `0.35s` Modal Pop-In Click-Shield

#### Problem Solved
1. **Mid-Combat `ANOMALY` Blind Spot**: `ANOMALY` doors intentionally redact enemy heroes and Edicts (`???`) during `DOORS` and `PREP`, revealing them only when `COMBAT` begins (`isDoorRedacted` at `hud_tavern.ts:1134–1138`). Yet the moment `COMBAT` begins, `#OtOpenDoorsBtn` hides (`hud_tavern.ts:1325`)! If the player misses the `2.2s` `#OtRoundBanner` toast, there is no top-bar badge to hover during `COMBAT` to read the newly revealed Edicts and counter hints!
2. **End-of-Combat Click-Through**: When the final creep dies while the player is furiously clicking near screen center to kite with their Commander, `#OtModal` (`REWARD` / `DOORS` / `MILESTONE_SHOP`) pops up immediately under the cursor and can consume the next click within `50ms`.

#### Clean Integration
1. **`0.35s` Modal Pop-In Click-Shield (`hud_tavern.ts`)**:
   - Track `let modalGuardUntil = 0;`. Inside `applyPhase()` (`L1308`), when `wantModal && !lastModalActiveSent`, set `modalGuardUntil = Game.GetTime() + 0.35;`.
   - Guard `chooseDoorByIndex`, `ot_pick_reward` click handler, and `buyTwUnit/Item/Shard` with `if (Game.GetTime() < modalGuardUntil) return;`! (`ot_ui_playtest` automated commands remain unaffected if needed, while real mouse click-through is `100%` eliminated.)
2. **Live Wave & Revealed-Anomaly Intelligence on `#OtPhasePill` (`hud_tavern.ts:2291–2302`)**:
   - During `PREP` and `COMBAT`, append active Edict count/short-name to `#OtPhasePill`'s hover tooltip by reading `CustomNetTables.GetTableValue("ot_doors", "current")` for `lastState.selected_door_id`:
     - Show exact **Active Wave Composition**, **All Active Edicts (including newly un-redacted `ANOMALY` Edicts in `COMBAT`!)** with `[已克制 / 建议克制]` tags, and **Amon Injected Skills**, plus add a subtle `.AnomalyRevealed` violet border accent to `#OtPhasePill` during `ANOMALY` combat so players immediately know they can hover it!

---

## Part 3 — Hands-On Live Verification Checklist (Native Linux Dota 2 Client · `-language schinese`)

Per User Rule #1 & #2 (**100% `SANDBOX` real-client playtesting, zero offline mock suites**), when integrating any of Enhancements `#1–#5` alongside the terrain overhaul:

1. **Lean Build**:
   - Run `tstl` + `esbuild` (plus `resourcecompiler` only if `hud_tavern.css` / `hud_omg_forge.css` / `.vmap` changed).
2. **Launch Real Native Linux Client (`-language schinese`) in `SANDBOX` Mode**:
   - Verify `0` VScript runtime errors and `0` Panorama layout/URI warnings in live `console.log`.
3. **Interactive VConsole + Live Mouse/Hotkey Playtest + `grim` Visual Inspection**:
   - **Enhancement #1 (`#OtDpsMeter` Spell Breakdown)**: Enter a `COMBAT` round with Commander Frontline + 2 Board Heroes + 1 active item; hover `#OtDps0` (`主帅`) and `#OtDps1` in both `COMBAT` and post-combat `PREP`, capture `grim` screenshot, and verify Simplified Chinese per-spell/item/attack/summon damage, hit counts, and `秒均 DPS`.
   - **Enhancement #2 (3-Stop Camera & Mountain Pan)**: Pan via `#OtMinimapHit` onto a `Z = 384..512` mountain bastion in Frostspire Glacier / Outworld Abyss, cycle `#OtCamZoomBtn` (`1420 -> 1800 -> 2250`), click `#OtCommanderPill` to snap back to Commander, and inspect framing at `120+ FPS`.
   - **Enhancement #3 (Myriad Forge Reorder & Badges)**: Open `[F7]` Myriad Forge, swap `Q <-> W` via `[Shift+Click]` (confirming ratcheted `≤T` ceiling and Signature `★` move with the slot and native HUD hotkeys update cleanly), and verify `破敕` / `共鸣` badges on `OtOmgOffer0..7`.
   - **Enhancement #4 (`F4` Shop Auto-Tuck & Stash Sweep)**: Press `[F4]` in `PREP`; capture `grim` screenshot confirming `#OtRightCol` slides cleanly out of `#shop`'s way, purchase an item into Armory/Stash, and press `[F7]` to confirm `#shop` auto-closes without overlap.
   - **Enhancement #5 (`ANOMALY` Combat Pill & Modal Shield)**: Pick an `ANOMALY` door, enter `COMBAT`, hover `#OtPhasePill` to verify un-redacted Edict details, and spam-click center screen as the wave ends to confirm the `0.35s` shield blocks accidental frame-1 Reward selection.
   - **Bottom-HUD Invariant Check**: Inspect all `grim` screenshots to confirm `100%` of custom UI stays at `y < 752` (`y >= 760` native Dota 2 HUD completely unobstructed) and all Simplified Chinese labels render at `>= 14px–36px`.
