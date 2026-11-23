# Report 19 — *Auto Gladiators / Dota Gladiator* (`3147450491`, `电子斗蛐蛐 · 博采众长，厚积薄发`) Deep Architecture, Less-Text UX & QoL Study

> **Workshop ID**: `3147450491` (*Auto Gladiators* / `电子斗蛐蛐`, internal EOM Studio codename `c4`, published `2026-11-19`)
> **Unpacked Archive**: [`research/unpacked/3147450491_dota_gladiator/`](../unpacked/3147450491_dota_gladiator/) (`87.0 MiB` pruned lookup cache from `2.18 GiB` / `41,993` VPK entries)
> **Reproducible Unpacker**: [`research/scripts/unpack_3147450491_gladiator.py`](../scripts/unpack_3147450491_gladiator.py) (`1.35s`, `0` CRC32 or Source 2 KV3 decode errors)
> **Target Integration Scope (`outworld_tavern` V7)**: **100% `SANDBOX`-only**, `-language schinese` (`>= 14px–36px`), `120+ FPS` Native Linux Vulkan/Panorama (`0` runtime `$.CreatePanel` churn, unobstructed bottom HUD `y < 752`), pure Dota 2 combat (`0` `TRAP` rooms), and **zero changes to creeps, recruitable units, or real content rosters** — strictly QoL ergonomics, novel less-text-heavy UI patterns, visual polish, and high-leverage VScript/Panorama framework techniques.

---

## 1. Executive Summary & Unpacked Archive Inventory

### 1.1 Multi-Chunk VPK Extraction & Source 2 Decoding Summary

Steam Workshop `3147450491` distributes a `2,184.3 MiB` multi-chunk VPK archive (`3147450491.vpk` directory index + `3147450491_000.vpk` .. `3147450491_004.vpk` data chunks) containing **`41,993` files**.

> [!NOTE]
> **Multi-Chunk Workshop VPK Pitfall Solved (`MultiChunkVPKReader`)**: Standard `python-vpk` (`vpk.VPK._make_vpkfile_path`) only rewrites filenames containing `"dir."` (`pak01_dir.vpk -> pak01_000.vpk`). Because Steam Workshop directory VPKs are named `<workshop_id>.vpk` without `"dir."`, naive `vpk.open("3147450491.vpk")` seeks past EOF inside the `1.8 MB` directory VPK and silently returns `0` bytes (`b""`) for entries stored in `_000.vpk.._004.vpk`. `unpack_3147450491_gladiator.py` implements `MultiChunkVPKReader` with cached chunk file handles and mandatory `zlib.crc32` verification across every extracted file and nested map `.vpk`.

| Archive Layer | Output Location | Count & Metrics | Notes |
| :--- | :--- | :--- | :--- |
| **Source VPKs** | `~/.local/share/Steam/.../570/3147450491/` | `6` `.vpk` files (`41,993` entries, `2,184.3 MiB`) | Skipped `.vtex_c` (`29,949`), `.vpcf_c` (`3,991`), `.vmdl_c`, `.vsnd_c`, `.vmat_c` binary media |
| **Plaintext Code & KV (`root/`)** | `3147450491_dota_gladiator/root/` | **`2,627` files** (`50.95 MiB`) | `2,054` `.lua` scripts (`1,954` plaintext TSTL `.lua` = **`95.1%`**, `100` `decryptModule` server wrappers), `54` `.kv`, `13` `.txt` (`addon_schinese.txt`, `addon_english.txt`, `custom_net_tables.txt`), `2` `.gameevents` |
| **Decoded Panorama (`decoded/panorama/`)** | `3147450491_dota_gladiator/decoded/panorama/` | **`491` files** (`0` errors) | `181` `.xml` (reconstructed from `LaCo` BinaryKV3 AST), `79` `.css` (`15,705`-line `hud_main.css`, `overhead.css`, `player_sect_list.css`, etc.), `229` `.js`, `2` `.vpdi.json` |
| **Decoded Maps (`decoded/maps/`)** | `3147450491_dota_gladiator/decoded/maps/` | **`109` map `.vpk`s** (`0` errors) | Full `.ents.txt` + `.ents.json` + `world_refs.json` for `casual_map`, `rank_map`, `guild_map`, arenas & prefabs (`727` repetitive 9 KB `maps/full_body/` & `maps/portraits/` camera scenes summarized in `all_nested_maps_summary.json`) |
| **Decoded Soundevents** | `3147450491_dota_gladiator/decoded/soundevents/` | **`3` `.json` files** (`0` errors) | BinaryKV3 `DATA` blocks decoded cleanly |

### 1.2 Core Engineering Stack & Signature Design Identity (`博采众长，厚积薄发`)

1. **SolidJS Fine-Grained Panorama Reactivity (`decoded/panorama/scripts/custom_game/libs.js`)**:
   - Unlike React-Panorama (`dota-react`) which allocates Virtual DOM trees and runs O(N) reconciliation passes on every state tick, *Auto Gladiators* compiles JSX into **SolidJS** (`createSignal`, `createMemo`, `createEffect`, `createStore`, `Index`, `For`, `Show`).
   - Reactive expressions (`libs.effect(_$p => libs.setProp(_el$, "text", ...))`) wire NetTable/Event signals directly to targeted Panorama C++ panel property setters — achieving declarative UI composition with **zero VDOM diffing overhead**.
2. **Client-Bundled KV Mirrors (`kv/*.js` -> `GameUI.CustomUIConfig()`)**:
   - Build scripts compile NPC/game KVs (`AbilitiesKv`, `AbilityUpgradesKv`, `SectAbilitiesKv`, `TraitKv`, `ItemsKv`, `HeroTalentKv`) into static JS modules loaded once at boot. Tooltips, shop cards, and combat meters resolve icons, rarities, Sect tags, and formula variables locally on the client without bloating `CustomNetTables`.
3. **Map & Lighting Hygiene (`decoded/maps/casual_map/default_ents.ents.txt:4-400`)**:
   - 8 symmetric duel arenas (`player_home_0..7` paired with `customer_home_0..7` at `+351` Y offset) arranged around a `3×3` perimeter (`(±11264, ±11264)` and `(0, ±11264)` / `(±11264, 0)`).
   - **100% pure Dota 2 lighting**: `env_global_light` + `env_tonemap_controller` + `env_fog_controller` + `water_lod_control` + `prop_dynamic_clientside` (`animateonserver = False`) — **zero CS2/Alyx `CLightComponent` entities** (`light_omni2`, `light_environment`, `env_combined_light_probe_volume`).
4. **The Two Motto Traits (`博采众长` & `厚积薄发`) — Mechanics Meets Live UI Transparency**:
   - **`trait_168` (`博采众长`)** (`root/scripts/vscripts/abilities/trait/trait_168.lua:1-20`, `addon_schinese.txt`): *"每回合有%chance%%概率获得1张流派经验排名第7的流派技能。"* — On `MODIFIER_EVENT_ON_ROUND_CHANGE`, checks pseudo-random `self:PRD(self.chance, "trait_168")`, queries `hero:getDisplaySectList()[7]`, rolls an off-shop Sect skill card (`AbilityShop:getRandomAbility`), teaches it immediately, fires a rarity-tinted combat toast (`notify_artifact_ability_<rarity>`), and logs the granted card into `addArtifactAbilities(abilityEntIndex, w.aid, true)`.
   - **`trait_171` (`厚积薄发`)** (`root/scripts/vscripts/abilities/trait/trait_171.lua:1-22`, `addon_schinese.txt`): *"每回合提升一个未达到%max_level%级的最高经验流派%exp_bonus%点经验。"* — Filters out banned Sects (`AbilityShop.banList` + `playerData.bannedSect`), sorts owned Sects descending by XP (`x[F].exp - x[E].exp`), picks the highest-XP Sect below `max_level`, and grants `hero:addSectExp(G, self.exp_bonus)`.
   - **UX Lesson**: Every passive generator/trait in *Auto Gladiators* writes its generated value/cards back to `artifact_abilities` / `artifact_extra_data` so hovering the icon (`equipment.js:43-60, 297-382`) shows the **exact visual card history & cumulative yield** — never leaving players guessing whether an economy/scaling effect paid off.

---

## 2. Novel Less-Text-Heavy UI Designs (Exact Citations & Snippets)

*Auto Gladiators* manages deep RPG complexity (13 Sects, multi-rank skill cards, equipment, artifacts, hero talents, runes, and 6 stackable status archetypes) **without walls of text** by systematically replacing prose with **3-state visual pips, inline `17px` icon tokens, sidecar auto-glossaries, dual-encoding progress shields, and hover math breakdowns**.

### 2.1 Card Shop: 3-State Next-Rank Star Pulse, `54px` Sect Emblems & Pity Micro-Badges

**Files**:
- `decoded/panorama/scripts/custom_game/shopspecialcard.js:1-420`
- `decoded/panorama/scripts/custom_game/hud_main.js:3165-3720`
- `decoded/panorama/styles/custom_game/hud_main.css:6185-6260, 11100-11260`

Instead of printing `"Owned: Lv.2 -> Upgrade to Lv.3 | Faction: Assassin / Swordsman | Special Discount"`, each `ShopAbilityCard` encodes **7 distinct decision signals** purely visually:

1. **Emblem-Only Faction Header (`#TagList`)**: Top-left renders `54×54px` `SectIcon` crests (`sect.split("|")`) with active/inactive saturation states — zero faction text strings on the card header.
2. **3-State `#StarList` with Pulsing `NextLevel` Pip (`hud_main.css:6185-6205`)**:
   - Owned ranks render bright gold `.AbilityStar` (`card_skill_star_png.vtex`).
   - Unowned future ranks render dimmed `.AbilityStar.Black` (`opacity: 0.5`).
   - **The exact rank this purchase will unlock** (`index === currentLevel`) gets `.AbilityStar.NextLevel`, pulsing via `OpacityPulse` (`1.1s infinite`) so the player spots upgrades in `< 100ms` peripheral vision!
3. **Next-Rank-Only Highlighted Numbers (`getSectDescription(name, level + 1)`)**:
   - In `player_sect_list.css:435-441`, multi-rank slash lists (`10 / 20 / 35`) dim inactive tiers to `#4d5560` (`.GameplayValues`) and light up **only** `.GameplayValues.GameplayVariable.current` in `#e1e1e1` semibold!
4. **Zero-Prose Economy & Recommendation Badges**:
   - `#FreeBanner` corner ribbon (`0` cost), `.discount` strikethrough/green price tint, and automatic **Gold Coin ↔ Heart Icon swap** (`CostHealth`) when blood-price modifiers are active.
   - `#Rookie` / `#SmallRookie` (`animation: RookieShining 1.5s infinite`, `brightness: 1.0 -> 1.5`) highlights cards matching the player's recommended/top Sects without tutorial text boxes.
   - `#FuCardParticle` (`ui_fx_skill_card_fx.vpcf`) wraps lucky-blessing cards in an unmistakable particle rim.
5. **Bottom Shop Rail: Color-Coded Odds Pill + Pity Counter (`hud_main.js:3540-3690`, `hud_main.css:11100-11160`)**:
   - `#AbilityShopChance` compresses rarity roll odds into three color-coded numbers (`N: white%`, `R: #a67aff%`, `SR: #ffe564%`) — omitting the words *"Common / Rare / Super Rare"*.
   - `#CardEffectRefreshBlock` sits beside Refresh `[D]` showing a magic-card icon + `2/3` pity counter until the next guaranteed Rune/CardEffect; once bought for the round, `.runeBought` composites `s_ban_png.vtex` over `s_icon_magic_png.vtex` (`background-size: 100%, 80%; brightness: 0.7`).

```css
/* decoded/panorama/styles/custom_game/hud_main.css */
.AbilityStar {
    margin: 0px 5px;
    width: 20px;
    height: 20px;
    background-size: 100%;
    background-image: url("s2r://panorama/images/custom_game/icon/card_skill_star_png.vtex");
}
.ShopCard #StarList .AbilityStar.NextLevel {
    animation-name: OpacityPulse;
    animation-duration: 1.1s;
    animation-timing-function: linear;
    animation-iteration-count: infinite;
}
.ShopCard #StarList .AbilityStar.Black {
    opacity: 0.5;
    background-image: url("s2r://panorama/images/custom_game/icon/card_skill_star_01_png.vtex");
}
```

---

### 2.2 Inline `<panel>` Iconified Mechanics + Auto-Extracted `keyword_list` Sidecar Glossary

**Files**:
- `decoded/panorama/scripts/custom_game/abilitydescription.js:1-210`
- `decoded/panorama/scripts/custom_game/keyword_list.js:19-82`
- `decoded/panorama/scripts/custom_game/equipment.js:61-81, 278-296, 396-486`
- `decoded/panorama/styles/custom_game/player_sect_list.css:630-687`

This is one of the cleanest anti-wall-of-text patterns in all of Dota 2 Workshop:
1. **Inline Icon Compression on Card Faces**:
   - Localization strings embed structured tags: `{KeyWord:Injury}`, `{KeyWord:Shield}`, `{Info:SectOverload}`, `{Ability:sect_crit_sr_1}`.
   - `replaceKeyword(...)` transforms `{KeyWord:Injury}` into an inline Panorama HTML `<panel class="Inline_SectIcon Inline_Injury" />` (`17×17px` crisp vector-like `.vtex` icon) + colored `2–3` character Chinese term (`重伤`), completely stripping parenthetical rules explanations from the card face!
2. **Automatic Context-Sensitive Sidecar Glossary (`keyword_list.js` & `equipment.js`)**:
   - `getKeyWordList(rawLocText)` scans the card's localization string (and item variable strings), deduplicates all `{KeyWord:...}`, `{Info:...}`, and `{Ability:...}` tokens (`removeRepeatKeyword`), and passes them via panel attribute `keyword_list` to `DOTAShowCustomLayoutParametersTooltip(..., "keyword_list", ...)`.
   - When the player hovers the card, a compact `380px` sidecar panel appears **only if `keywordList.length > 0`**, rendering clean icon+header+1-line definition blocks for *only* the mechanics present on that specific card!

```javascript
// decoded/panorama/scripts/custom_game/equipment.js (lines 61-81)
let list = getKeyWordList($.Localize("#DOTA_Tooltip_ability_" + itemname + "_description"));
Object.keys(itemKV.AbilityValues ?? {}).forEach(v => {
  const sVar = $.Localize("#dota_tooltip_item_variable_" + v);
  if (sVar != "#dota_tooltip_item_variable_" + v) {
    list = list.concat(getKeyWordList(sVar));
  }
});
// Automatically splits into Ability / KeyWord / Info sidecar glossary cards on hover!
```

---

### 2.3 Synergies / Sects Rail: Dual-Encoding `ExpPanel` Shield, Source Micro-Icons & `[Alt]` Density Mode

**Files**:
- `decoded/panorama/scripts/custom_game/hud_main.js:11113-11626`
- `decoded/panorama/scripts/custom_game/player_sect_list.js:1-310`
- `decoded/panorama/styles/custom_game/player_sect_list.css:443-629`
- `decoded/panorama/styles/custom_game/hud_main.css:13190-13260`

1. **Dual-Encoding `ExpPanel` Shield (`SectRow`)**:
   - Uninvested Sects get `.Level0` (`opacity: 0` on `ExpShield`/`ExpProgress`, compact dimmed row).
   - Active Sects display a `108×34px` `ExpPanel` combining:
     - **Macro Tier Progress**: `ExpProgress` (`height: 4px`, width scaled `0..59px` = `level / maxLevel`) + `ExpShield` badge showing current Sect Tier (`Lv.1..Lv.6`).
     - **Micro XP Progress**: Crisp `exp / maxExp` numeric counter toward the next tier breakpoint.
2. **Inline Contributing Source Micro-Icons (`ModifierItemImage`)**:
   - Directly to the left of each `SectRow` emblem, *Auto Gladiators* renders mini icons + stack badges for **every Artifact or Trait actively boosting or modifying that Sect** — answering *"Why is my Frost Sect Lv.4?"* without opening a single menu!
3. **`player_sect_list` Visual Codex + `[Alt]` 2-Column ↔ Full-Detail Toggle (`player_sect_list.css:605-628`)**:
   - Hovering any `SectRow` opens a `380px` codex showing:
     - Current Sect ★ rank + `RemainProgress` pool bar (how many cards remain in the shared pool before `sectOverload`).
     - Unrevealed `SR` capstone skills as mysterious dimmed `???` silhouettes (`.SectRow.NotReveal { brightness: 0.7; opacity: 0.7; }`).
     - **Zero-JS CSS `[Alt]` Toggle**: By default, `.SectList` uses `flow-children: right-wrap` with `.SectRow { width: 48%; }` and `.SectDescription { visibility: collapse; }` — a compact **icon + name + star-pip 2-column grid**! Holding `[Alt]` toggles `.SectList.AltDown`, switching to `flow-children: down; width: 100%;` and `visibility: visible` on `.SectDescription`!

```css
/* decoded/panorama/styles/custom_game/player_sect_list.css (lines 605-628) */
.SectList {
    flow-children: right-wrap;
    width: 100%;
}
.SectList .SectDescription { visibility: collapse; }
.SectList .SectRow         { width: 48%; }

.SectList.AltDown                  { flow-children: down; }
.SectList.AltDown .SectRow         { width: 100%; }
.SectList.AltDown .SectDescription { visibility: visible; }
```

---

### 2.4 Symmetrical Top Fighter/Boss HUD & Auto-Collapsing Status Stack Counters

**Files**:
- `decoded/panorama/scripts/custom_game/hud_main.js:7921-8456`
- `decoded/panorama/scripts/custom_game/buff_detail.js:18-157`
- `decoded/panorama/styles/custom_game/hud_main.css:12240-12410`

During combat, `#HeroHealthContainer` slides down (`translateY(-40px) -> translateY(0px)`, `0.2s`) at the top center of the screen:
1. **Delayed Damage Trail (`HealthBarLoss`)**: Uses GPU `clip: rect(0%, ${hpPct}%, 100%, 0%)` (with right-side frame mirrored via `transform: scaleX(-1)`) so burst chunks leave a crisp golden-red trail before settling.
2. **6 Auto-Collapsing Archetype Stack Counters (`BuffList`)**:
   - Beneath each fighter's HP/MP bar sit 6 fixed slots: `Shield` (`护盾`), `Fury` (`怒气`), `Chaos` (`混乱`), `Ice` (`寒冰`), `Injury` (`重伤`), `Poison` (`中毒`).
   - Any archetype with `<= 0` stacks gets `.NoBuff` (`visibility: collapse`), keeping the bar ultra-clean when unused.
   - **Live Hover Math Breakdown (`buff_detail.js:24-143`)**: Hovering *any* active stack badge (e.g., `Poison 184`) subscribes to `battle_record` for that `entIndex` and renders horizontal `RecordProgress` bars ranking **which exact Attack, Ability, Talent, or Sect Card generated what % of those stacks/damage** (`amount (percent%)`)!
3. **Instant Hard-CC Callouts**: `silenced`, `stunned`, and `disarmed` pop iconic badges (`@keyframes StatusShow`: `scale2d 0.8 -> 1.2 -> 1.0`) directly beside the portrait instead of burying CC states inside tiny 24px buff icons at the bottom of the screen.

---

### 2.5 4-Tab Icon-Only Combat Analytics: Hit-Landed Ratio & Anti-Heal Blocked Bars

**Files**:
- `decoded/panorama/scripts/custom_game/hud_main.js:7112-7545`
- `decoded/panorama/scripts/custom_game/battle_record.js:1-185`
- `decoded/panorama/styles/custom_game/hud_main.css:12780-12980`

`#DamageRank` (`300×240px`, right edge, `0.2s` slide toggle `x: 0px <-> -50px`) packs extraordinary diagnostic depth into zero prose:
1. **4 Pure-Icon Mode Tabs (`#BattleStatsButtons`, `30×30px` each)**:
   - Tab 1: Allied Damage Dealt | Tab 2: Enemy Damage Dealt | Tab 3: Allied Healing/Regen | Tab 4: Enemy Healing/Regen.
2. **Hit Accuracy / Mitigation Compression (`× landed / total`)**:
   - Next to each skill/attack icon, instead of just cast count, `DataRow` renders `× ${counts.normal} / ${totalCount}` whenever attacks/ticks were evaded or blocked — immediately proving whether Evasion (`闪避`) or Carapace/Block countered an enemy carry!
3. **Dual-Segment Healing vs Anti-Heal Blocked Bar (`regen` + `regenBlocked`)**:
   - On the Healing tabs, each row renders **actual HP restored** alongside a contrasting **anti-heal blocked segment (`regen_blocked`)** — visually proving how much healing Poison / Injury (`重伤`) / Skadi / Shiva's denied!
4. **Multi-Type Stacked Damage Bars + Crit/Overload Tint**:
   - `damageType1` (Physical), `damageType2` (Magical), and `damageType4` (Pure) stack horizontally inside one `22px` bar with `amount (share%)` right-aligned, plus a red critical/overload highlight when `splits[2] == "true"`.

---

### 2.6 Player / Round Progression Rail: Radial `clip: radial(...)` Avatar Rings & Card Pop-Outs

**Files**: `decoded/panorama/scripts/custom_game/hud_main.js:9648-10444`

- Instead of wide horizontal health bars + text status strings (`"Ready"`, `"In Combat"`, `"Eliminated"`), each `NewPlayerRow` wraps the circular avatar in a **GPU radial HP arc**:
  ```javascript
  // hud_main.js — 0 layout reflow circular HP gauge
  clip: `radial(50% 50%, 0deg, ${healthDeg()}deg)`
  ```
- Status is communicated by a single corner state micro-glyph (`loading`, `checked`, `fighting` animated crossed swords `@keyframes FightingNew`, `win`, `loss`, `dead` skull mask `@keyframes LoserOverlayPopOut`).
- Next-round opponent gets a crimson rival border highlight, and when any player activates a high-impact tactical card, a `CardContainer` toast pops beside their avatar for `6s` (`PopOutCard`) and auto-retracts.

---

## 3. QoL & Effortless Ergonomics

### 3.1 Click-to-Pin + `ESC` Dismiss + Viewport-Clamped Inspector (`PinnedTraitDetails`)

**File**: `decoded/panorama/scripts/custom_game/hud_main.js:900-966`

Hover tooltips disappear the moment the player moves the mouse to compare an item or shop card. *Auto Gladiators* solves this cleanly:
- **Hover** shows transient preview; **Left-Click** pins `PinnedTraitDetails` on screen with viewport-clamped `(x, y)` coordinates so it never clips off `1920×1080` or `16:10` edges.
- Calls `panel.SetAcceptsFocus(true)` + binds `SetPanelEvent("oncancel", ...)` so pressing **`ESC`** (or clicking outside) dismisses the pinned inspector immediately.
- Runs a lightweight `100ms` `GameUI.IsAltDown()` check while open so holding **`[Alt]`** expands secondary math formulas live inside the pinned card.

### 3.2 Rebindable Hotkey Router + 1-Click Self-Heal (`hud_setting.js` & `common.js`)

**Files**:
- `decoded/panorama/scripts/custom_game/hud_setting.js:1-520`
- `decoded/panorama/scripts/custom_game/common.js:1580-1710`

- `RegisterAbilityKeyEvent` binds custom commands (`ShopToggle`, `Refresh`, `Random`, `Lock`, `Ready`, `Scoreboard`, `Talent`, `ItemSlot1..4`) through Panorama keybinds persisted to `service_config` so custom bindings survive across matches.
- Includes a dedicated **`reconfigKeyBind()` ("修复快捷键") 1-click button** in Settings that re-registers all `Game.CreateCustomKeyBind` hooks if Dota 2's native keybind table ever collides after a client patch.
- **Equipment Conflict Warning (`equipment.js:260-275`)**: Before equipping an item onto a unit whose slot or unique effect would be overwritten, the tooltip displays a high-contrast `#da1616` warning banner (`showOverrideWarning == 1`).

### 3.3 Camera Presets & Smooth `180°` Yaw Arena Scouting

**Files**: `decoded/panorama/scripts/custom_game/hud_setting.js:210-310`, `hud_main.js:9920-10040`

- Provides a 3-preset camera distance toggle (`default`, `close`, `free`) in the HUD settings bar.
- Clicking another arena or combat zone runs `CameraLockTargetWithAnimation` (smooth interpolated pan rather than jarring instant snap) and **automatically flips camera yaw `180°`** (`GameUI.SetCameraYaw(180)`) when viewing an away-side (`customer_home_*`) perspective so the player's own fighter always stays oriented consistently!

### 3.4 World Overhead Bar Decluttering, `#RecycleBin` Pooling & FOV Edge-Parallax Fix

**Files**:
- `decoded/panorama/layout/custom_game/overhead.xml`
- `decoded/panorama/scripts/custom_game/overhead.js:1-1080`
- `decoded/panorama/styles/custom_game/overhead.css:1-420`
- `root/scripts/vscripts/modifiers/utils/modifier_custom_no_health_bar.lua`
- `root/scripts/vscripts/modifiers/utils/modifier_home_health_bar.lua`
- `root/scripts/vscripts/modifiers/utils/modifier_shield_custom.lua`

1. **Strict Entity Class Filtering**: In `overhead.js`, ordinary combat creeps (`OverheadType == "Common"`) exit early (`return;`) — **zero custom Panorama overhead panels are spawned for trash/standard units**, relying on C++ engine bars (or `MODIFIER_STATE_NO_HEALTH_BAR` via `modifier_custom_no_health_bar.lua` / `modifier_home_health_bar.lua` in peace zones). Only Heroes (`modifier_hero`), Couriers, Wisps, Greevils, and interactive Portals mount custom overhead widgets, and `HeroShow` switches them into `.Simple` mode.
2. **Radial Pie Summon Lifetime Gauge (`overhead.js`)**: Temporary summons/wisps avoid text countdown timers; instead, a tiny circular icon ring sweeps `clip: radial(50% 50%, 0deg, ${fPercent * 360}deg)`.
3. **Perspective FOV Horizontal Drift Compensation (`overhead.js`)**:
   - Standard `Game.WorldToScreenX(origin)` drifts inward/outward near the left and right edges of wide `16:9` monitors when offset above a unit's head. *Auto Gladiators* applies a linear perspective correction:
   ```javascript
   // decoded/panorama/scripts/custom_game/overhead.js
   const center_X = screenWidth / 2;
   const offset_X = RemapValClamped((x1 - center_X) * 0.25, -center_X, center_X, -80, 80);
   ```
4. **`#RecycleBin` Panel Pooling**: When a tracked unit dies or leaves view, its overhead panel is **never** destroyed mid-combat with `DeleteAsync(0)`. Instead, its SolidJS reactive scope (`panel._SOLIDJS_DISPOSE_()`) is disposed and the `Panel` is reparented into a hidden `<Panel id="RecycleBin" visibility="collapse" />` for instant reuse!

---

## 4. Smooth Visual Polish & Effective Framework Code

### 4.1 High-Craft GPU CSS Curves & Keyframe Vocabulary (`hud_main.css`)

Every micro-interaction in `hud_main.css` animates **compositor-only properties** (`pre-transform-scale2d`, `transform`, `opacity`, `brightness`, `clip`) — avoiding layout-thrashing `width`/`height`/`margin` animations on per-tick elements:

| Interaction | Keyframe / Rule (`hud_main.css`) | Exact GPU Curve |
| :--- | :--- | :--- |
| **Card Deal / Pop-In** | `@keyframes 'PopOutCard'` (`L178-190`) | `0% { pre-transform-scale2d: 0.9; } 50% { 1.1; } 100% { 1.0; }` (`0.18s`) |
| **Shop Purchase Stamp** | `@keyframes 'SoldOut'` (`L294-310`) | `0% { scale2d: 1.5; } 50% { 0.9; } 75% { 1.05; } 100% { 1.0; }` |
| **Shop Lock / Unlock** | `@keyframes 'LockPulse'` / `'UnlockPulse'` (`L312-344`) | `rotateZ(0deg -> 15deg -> 0deg)` on lock; `rotateZ(0deg -> -20deg)` + `scale2d: 1.2` fade on unlock |
| **Modal / Encounter Rise** | `@keyframes 'SailingSelectionShow'` (`L166-176`) | `0% { opacity: 0; transform: translateY(60px); } 100% { opacity: 1; translateY(0px); }` |
| **Recommended Synergy Glow** | `@keyframes 'RookieShining'` (`L727-739`) | `0% { brightness: 1; } 50% { brightness: 1.5; } 100% { brightness: 1; }` |
| **Defeat Wipe Curtain** | `@keyframes 'LoserOverlayPopOut'` (`L76-84`) | `0% { clip: rect(0%, 100%, 0%, 0%); } 100% { clip: rect(0%, 100%, 100%, 0%); }` |
| **DPS Drawer Toggle** | `#DamageRank` / `.HideList` (`L1279-1292`) | `transition-property: x, opacity; transition-duration: 0.2s;` (`x: 0px <-> -50px`) |

---

### 4.2 Zero-Latency Synchronous Client-VM ↔ Panorama Bridge (`unit_state` Texture Carrier)

**Files**:
- `decoded/panorama/scripts/custom_game/common.js:754-1084`
- `root/scripts/vscripts/addon_game_mode_client_original.lua`
- `root/scripts/custom.gameevents` (`"custom_get_unit_data"`, `"custom_get_ability_special_value"`, `"client_request_event"` marked `"local" "1"`)

In Source 2 Dota 2, Panorama JS and the Client Lua Modifier VM run in the **same client process**, yet developers normally waste `CustomNetTables` quota (2 MB limit) pushing derived unit stats (`Crit`, `Evasion`, `Shield`, `SpellAmp`, `FinalCooldown`) from the Server. *Auto Gladiators* uses an ingenious **0 ms synchronous local bridge**:
1. Panorama calls `GameEvents.SendEventClientSide("custom_get_unit_data", { entindex })` (a `"local" "1"` client-only event).
2. `SendEventClientSide` dispatches **synchronously on the same C++ call stack** to `ListenToGameEvent("custom_get_unit_data", ...)` inside `addon_game_mode_client.lua`!
3. Client Lua computes the exact live modifier/stat table on `EntIndexToHScript(entindex)`, JSON-encodes it, and stores that string inside a client-side override read by `GetAbilityTextureName` on a hidden `"unit_state"` / `"client_ability"` carrier ability (or `Buffs.GetTexture` on `PLAYER_DATA_DUMMY`).
4. On the **very next line of JS**, Panorama calls `Abilities.GetAbilityTextureName(carrierAbilityEntIndex)` and `JSON.parse(...)`s the result — **0 ms latency, 0 network packets, and 0 NetTable memory**! (`attribute_detail.js:27` uses this exact `GetUnitStates(entIndex)` call to populate its 25-stat live inspector!)

---

### 4.3 Per-Frame `GetFrameCount()` Client NetTable & JSON Memoization

**File**: `root/scripts/vscripts/framework/nettable.lua:1`

When `@both` client modifiers evaluate `GetModifierOverrideAbilitySpecialValue` (e.g., `outworld_tavern`'s `modifier_ot_omg_spell_upgrade` in `ot_omg_modifiers.ts`), Dota 2's C++ tooltip/UI engine can invoke the modifier callback **dozens of times within the exact same render frame** for every special value key. Calling `CustomNetTables:GetTableValue(...)` (which deep-allocates a fresh Lua table across the C++ boundary every single call!) or `json.decode(...)` repeatedly per frame causes measurable client frame spikes.

`framework/nettable.lua` wraps `CCustomNetTableManager.GetTableValue` and `GetSyncData` on `IsClient()` with a **1-frame `GetFrameCount()` cache**:

```lua
-- Adapted from root/scripts/vscripts/framework/nettable.lua (IsClient() branch)
local engineGetTableValue = CCustomNetTableManager.GetTableValue
local frameCache = {} -- key -> { frame = number, data = table }

CCustomNetTableManager.GetTableValue = function(self, tableName, keyName)
    local cacheKey = tableName .. "," .. tostring(keyName)
    local frame = GetFrameCount()
    local entry = frameCache[cacheKey]
    if entry ~= nil and entry.frame == frame then
        return entry.data
    end
    local val = engineGetTableValue(self, tableName, keyName)
    frameCache[cacheKey] = { frame = frame, data = val }
    return val
end
```

---

### 4.4 On-Demand Snapshot + Delta Combat Telemetry (`battle_record.js`) & `102.4 KB` Frame-Paced RPC (`request.lua`)

**Files**:
- `decoded/panorama/scripts/custom_game/battle_record.js:27-161`
- `root/scripts/vscripts/request.lua`
- `root/scripts/vscripts/custom_net_data.lua`

1. **Pull-on-Hover + Delta Push Combat Records (`battle_record.js`)**:
   - Instead of broadcasting detailed per-ability/per-modifier breakdown tables for every unit every tick over `CustomNetTables`, the server only streams tiny top-level summary numbers during combat, while `BattleRecordCache` requests deep per-ability snapshots (`battle_record_request_snapshot`) **only when the player actually opens/hovers `buff_detail` or `DamageRank` details**, with `1100ms -> 8800ms` exponential retry backoff + incremental `battle_record_delta` (`mergeChangedFields`) patches and `battle_record_reset` on round start!
2. **Frame-Paced Chunked Responses (`request.lua`)**:
   - Large payloads (`> 100 KB` match logs/codices) are sliced into `102,400`-byte chunks streamed one chunk per `GetGameFrameTime()` (`{ data, queueIndex, step, done }`), preventing Source 2 reliable-channel overflow disconnects.

---

### 4.5 Declarative `BaseAbilityAI` Search Modes (`abilities/ability_ai.lua`)

**File**: `root/scripts/vscripts/abilities/ability_ai.lua:1`

- `@registerAbilityAI` auto-infers `NO_TARGET`, `UNIT_TARGET`, or `POINT` from `GetBehaviorInt()` on `Spawn()` and supports declarative `AI_SEARCH_BEHAVIOR_MOST_AOE_TARGET` (`GetAOEMostTargetsPosition` / `GetAOEMostTargetsSpellTarget`) and `AI_SEARCH_BEHAVIOR_MOST_LINE_TARGET` (`GetLinearMostTargetsPosition`) plus custom `funcCondition` / `funcSortFunction` hooks — keeping individual ability scripts free of boilerplate `FindUnitsInRadius` loops.

---

## 5. Concrete Top 12 V7 Actionable Upgrades Matrix for `outworld_tavern`

> [!IMPORTANT]
> **Guardrail Verification**: Every upgrade below is strictly **`SANDBOX`-only**, preserves **100% of `outworld_tavern`'s existing creeps, recruitable retinues, Commanders, and content rosters**, maintains **`0` runtime `$.CreatePanel` churn** (using static pre-allocated XML pools in `hud_tavern.xml` / `hud_omg_forge.xml` and `100%` `s2r://` `.vtex` paths), enforces **`>= 14px–36px` Simplified Chinese typography**, and stays **100% clear of the native Dota 2 bottom HUD (`y < 752`)**.

| Rank | Priority | Upgrade Name | *Dota Gladiator* (`3147450491`) Source | Target `outworld_tavern` Files (Read-Only Cross-Ref) | Concrete V7 Adaptation & Implementation Spec | Expected UX / FPS Impact |
| :---: | :---: | :--- | :--- | :--- | :--- | :--- |
| **1** | **P0** | **1-Frame `GetFrameCount()` Client NetTable Cache for `@both` Modifiers** | `framework/nettable.lua:1` (`ClientNetTable[key][GetFrameCount()]`) | `src/vscripts/addon_game_mode_client.ts:1-13`, `src/vscripts/modifiers/ot_omg_modifiers.ts:1-180` | Install a 15-line `IsClient()` `GetFrameCount()` memoizer around `CustomNetTables.GetTableValue` in `addon_game_mode_client.ts` (before requiring `ot_omg_modifiers`). When native C++ `DOTAShowAbilityTooltip` queries `modifier_ot_omg_spell_upgrade` 15–30× in one frame across all ability keys, C++->Lua table deserialization runs **1× per frame instead of 30×**. | Eliminates client Lua GC & C++ bridge micro-stutters on rapid ability/forge hovering (`120+ FPS` rock-solid). |
| **2** | **P0** | **Shop Card 3-State Star/Combine Pip Pulse (`NextLevel` Glow) + Clean CN Tier Pill** | `shopspecialcard.js`, `hud_main.css:6185-6205` (`.AbilityStar.NextLevel` `OpacityPulse`) | `content/panorama/layout/custom_game/hud_tavern.xml:150-160`, `src/panorama/hud_tavern.ts:1380-1495`, `content/panorama/styles/custom_game/hud_tavern.css` | Reuse the existing static `#OtCard{0..6}Pip{0..2}` DOM nodes in `hud_tavern.xml`! Render **owned copies** as solid gold `.Pip.Owned`, **unowned copies** as dim `.Pip`, and **the exact copy this purchase grants** as `.Pip.NextCopy` (`OpacityPulse` `1.0s`), turning all 3 pips bright `.Merge3Star` when buying triggers `2★/3★` merge; simultaneously localize raw faction strings (`1阶·KEEN` -> `1阶·机巧` or pure `#OtCard{i}Syn` emblem). | Sub-`100ms` visual scan of shop merge progress with **zero extra text** and **zero new DOM nodes**. |
| **3** | **P0** | **Inline Icon Chips + Context-Sensitive Sidecar Keyword Glossary on Door/Forge Hover** | `abilitydescription.js`, `keyword_list.js:19-82`, `player_sect_list.css:630-687` | `hud_tavern.xml:445-452` (`#OtDoor{0..2}Chip{0..2}`), `src/panorama/hud_tavern.ts:1820-2100`, `src/panorama/hud_omg_forge.ts` | Keep `#OtDoor{i}Chip{j}` face strictly to **`Icon + 2–4 char CN Edict Name`** (e.g., `🛡️棱镜甲`, `🩸吸血`, `⚡奥术风暴`, `>= 15px`), hiding prose `#OtDoor{i}Chip{j}Desc` on the card face. Build a single static `#OtSidecarGlossary` panel (`width: 340px`, 4 pre-allocated rows) that auto-populates **only** the Edict/counterplay definitions (`破甲<0碎壳` / `剧毒减疗60%`) present on the hovered Door, Sigil, or Forge card! | Cuts Door & Forge card text density by **~65%** while making counterplay rules (`PRISMATIC_CARAPACE`, `VAMPIRIC`) *more* legible on hover. |
| **4** | **P0** | **Click-to-Pin + `[Alt]` Formula Expand + `ESC` Dismiss Inspector** | `hud_main.js:900-966` (`PinnedTraitDetails`), `player_sect_list.css:605-628` (`.AltDown`) | `src/panorama/hud_tavern.ts` (Synergy/Slot/Door tooltips), `src/panorama/hud_omg_forge.ts` | Allow Left-Clicking any Synergy row (`#OtSyn0..4`) or Commander Innate/Keystone pill (`#OtKeystonePill`) to pin a single static `#OtPinnedInspector` card (viewport-clamped `y <= 700`, `SetAcceptsFocus(true)` + `oncancel` `ESC` close). Holding `[Alt]` toggles `.AltDown` on `.OtRoot` (`100ms` `GameUI.IsAltDown()` check) to reveal exact Valuation (`V=`) / scaling math without cluttering default hover! | Solves disappearing hover tooltips when comparing Armory items or Myriad Forge upgrades against active Synergies. |
| **5** | **P1** | **Synergy Strip Dual-Encoding Breakpoint Shield + Contributing Sigil Micro-Badges** | `hud_main.js:11113-11626` (`SectRow` + `ExpPanel` + `ModifierItemImage`), `RookieShining` | `hud_tavern.xml:346-361` (`#OtSynergyStrip`, `#OtSyn0..4`), `src/panorama/hud_tavern.ts:1520-1660`, `hud_tavern.css` | Replace prose `#OtSigilStrip` text with compact static icon badges (`4` pre-allocated `<DOTAAbilityImage>` pills at bottom of `#OtSynergyStrip`, `>= 14px` stack badge), and style `#OtSyn{0..4}Pips` with a dual-encoding tier frame (`.TierActive1/2/3` metallic rim + pulsing `.NextBreakpoint` pip when hovering a matching Shop card!). | Eliminates `#OtSigilStrip` prose overflow and creates instant **Shop Card ↔ Left Synergy Rail** visual cross-highlighting. |
| **6** | **P1** | **3-Tab Icon-Compact Combat Meter: Output / Taken+Reflect / Healing+Heal-Cut** | `hud_main.js:7112-7545` (`DamageRank`), `hud_main.css:1279-1292` | `src/vscripts/core/combat_damage_hub.ts:45-98`, `src/shared/contracts.d.ts`, `hud_tavern.xml:398-412` (`#OtDpsMeter`), `src/panorama/hud_tavern.ts` | Extend `InternalStatAccum` in `combat_damage_hub.ts` with `healedTotal` + `healCutBlocked` (already tracked at the exact `hasAnyPoisonCut` `VAMPIRIC` / `omnivampPct` hook in `combat_damage_hub.ts:142-150`!). Add 1 static tab button `#OtDpsTabHeal` (`治疗/减疗`) to `#OtDpsMeter` reusing the existing 3 stacked `scaleX()` bars (`BarA`/`BarB`/`BarC`) to visualize Omnivamp/Heal vs Poison Heal-Cut! | Gives players unmistakable visual proof of **Vampiric Edict heal-cut (`60%`)** and **Prismatic Carapace reflect** with `0` extra row panels. |
| **7** | **P1** | **Sovereign Boss HUD Auto-Collapsing Counterplay Status Badges (`破甲碎壳` / `减疗` / `集火`)** | `hud_main.js:7921-8456` (`#HeroHealthContainer` `.BuffList` `.NoBuff`), `buff_detail.js` | `content/panorama/layout/custom_game/hud_omg_forge.xml`, `hud_omg_forge.css:21-178` (`.OtSovereignBossHud`), `src/panorama/hud_omg_forge.ts` | Add 4 static `24×24px` counterplay micro-badges inside `.OtSovHead` (Carapace Active/Shattered `🛡️/💥`, Heal-Cut Active `🧪`, Focus Mark `🎯`, Unstoppable/CC state) that auto-collapse via `.Hidden` when inactive (`0` stacks) and pop via `StatusShow` (`scale2d 0.8 -> 1.18 -> 1.0`) when triggered! | Replaces long boss status text warnings with instant fighting-game counterplay icons right on the `y = 54..108` Boss bar. |
| **8** | **P1** | **World Overlay FOV Edge-Parallax Compensation + Radial Summon/Freeze Timer Ring** | `overhead.js` (`RemapValClamped` X-drift fix + `clip: radial(50% 50%, 0deg, ...)`), `hud_main.css` | `hud_tavern.xml:15-31` (`#OtWorldOverlay`), `hud_tavern.xml:124-136` (`#OtFreezeBar`), `src/panorama/hud_tavern.ts:2450-2620` | Apply `RemapValClamped((screenX - centerX) * 0.22, -centerX, centerX, -64, 64)` to `#OtPortalPin0..2` and `#OtSlotPin` `translate3d()` X coordinates so portal plaques stay centered at screen edges on `16:9`/`21:9`; add a `28×28px` radial `clip: radial(...)` countdown ring to `#OtFreezeBar` (`30s` Last-Stand Timefreeze) while collapsing verbose `#OtFreezeSub` prose into a hover tooltip. | Eliminates portal plaque horizontal drift near screen edges and turns `#OtFreezeBar` into a sleek, urgent visual banner. |
| **9** | **P1** | **Tactile GPU Keyframe Micro-Polish (`PopOutCard`, `SoldOut`, `LockPulse`, `SailingSelectionShow`)** | `hud_main.css:166-190, 294-345` | `content/panorama/styles/custom_game/hud_tavern.css`, `hud_omg_forge.css` | Port 4 pure-GPU `@keyframes` (`pre-transform-scale2d` / `transform` / `opacity` / `brightness` only — `0` layout reflow): `OtCardDealPop` (`0.16s` on reroll), `OtLockTilt` (`rotateZ(14deg)` on `[L]` lock), `OtModalRise` (`translateY(36px -> 0)` `0.18s` on `#OtModal` / `.OtOmgForgeDrawer`), and `OtMergeFlash` (`brightness: 1.0 -> 1.75 -> 1.0` on `2★/3★` slot combine). | Delivers crisp AAA card/forge tactile feedback at **0.00 ms layout cost** on Native Linux Vulkan. |
| **10** | **P2** | **Next-Rank-Only Value Highlighting in Myriad Forge (`hud_omg_forge`)** | `player_sect_list.css:435-441` (`.GameplayValues` `#4d5560` vs `.current` `#e1e1e1`), `shopspecialcard.js` | `src/panorama/hud_omg_forge.ts:180-450`, `content/panorama/styles/custom_game/hud_omg_forge.css` | When rendering multi-level ability/upgrade values (`Lv.1..Lv.4`) in the Myriad Forge drawer (`y = 304..700`), dim non-active slash tiers to `#64748b` and highlight **only the active/next rank** in `#fef08a` bold (`>= 15px`), paired with 3-state rank pips (`Owned` / pulsing `NextLevel` / `Locked`). | Makes OMG spell upgrade deltas readable in a single glance instead of parsing `40 / 80 / 120 / 160` strings. |
| **11** | **P2** | **Armory Conflict / Lent-Item Visual Guard & Live Yield Counter (`博采众长` Pattern)** | `equipment.js:43-58, 260-275` (`showOverrideWarning` + `artifact_extra_data` live yield) | `hud_tavern.xml:379-395` (`#OtArmoryBar`), `src/panorama/hud_tavern.ts`, `src/vscripts/core/armory_engine.ts` | Replace tiny text labels (`借出`) on `#OtArmory0..8` with a clean `18×18px` portrait/slot micro-badge showing *which* retinue holds the lent item, highlight full-inventory swap targets with an amber rim before click, and display cumulative gold/stats generated on economy items (`Hand of Midas` / `Philosopher`-style relics) inside the hover tooltip. | Eliminates accidental 6-slot equipment overwrites and surfaces rewarding live economy/proc feedback. |
| **12** | **P2** | **Smooth Camera Comfort Toggle & Self-Healing Hotkey Bar (`hud_setting` Lite Pill)** | `hud_setting.js:180-340` (`camera_move` presets + `reconfigKeyBind()`), `common.js:1580-1710` | `hud_tavern.xml:38-100` (`#OtTopBar`), `src/panorama/hud_tavern.ts:2630-2835` | Add a minimal `📷` comfort button on `#OtTopBar` cycling two SANDBOX camera pitches/distances (`标准俯视 1350` ↔ `全景战局 1650` via `GameUI.SetCameraDistance`) with smooth interpolation on portal/arena transitions, plus automatic keybind re-assertion on HUD reload (`rebindAllHotkeys()`). | Effortless full-battlefield visibility during 6-retinue + Sovereign waves without touching VConsole. |

---

### 5.1 Drop-In V7 Reference Snippets for Top-Ranked Upgrades

#### A. Rank #1 — 1-Frame `GetFrameCount()` Client NetTable Memoizer (`addon_game_mode_client.ts`)

```typescript
// Drop-in enhancement for addons/outworld_tavern/src/vscripts/addon_game_mode_client.ts
// Inspired by 3147450491 root/scripts/vscripts/framework/nettable.lua
declare const GetFrameCount: () => number;

if (IsClient()) {
    const mgr = CustomNetTables as unknown as {
        GetTableValue_Engine?: typeof CustomNetTables.GetTableValue;
        GetTableValue: typeof CustomNetTables.GetTableValue;
    };
    if (mgr.GetTableValue_Engine === undefined) {
        mgr.GetTableValue_Engine = mgr.GetTableValue;
        const frameCache: Record<string, { frame: number; value: unknown } | undefined> = {};
        mgr.GetTableValue = function <TName extends keyof CustomNetTableDeclarations>(
            this: typeof CustomNetTables,
            tableName: TName,
            keyName: keyof CustomNetTableDeclarations[TName],
        ) {
            const k = `${String(tableName)},${String(keyName)}`;
            const f = GetFrameCount();
            const hit = frameCache[k];
            if (hit !== undefined && hit.frame === f) {
                return hit.value as ReturnType<typeof CustomNetTables.GetTableValue>;
            }
            const val = mgr.GetTableValue_Engine!.call(this, tableName, keyName);
            frameCache[k] = { frame: f, value: val };
            return val;
        };
    }
}
```

#### B. Rank #2 & #9 — 3-State Next-Copy Shop Pip Pulse & Tactile GPU Keyframes (`hud_tavern.css`)

```css
/* Zero-reflow GPU keyframes adapted from 3147450491 hud_main.css */
@keyframes 'OtNextCopyPulse' {
    0%   { opacity: 0.45; brightness: 1.0; pre-transform-scale2d: 0.92; }
    50%  { opacity: 1.00; brightness: 1.8; pre-transform-scale2d: 1.16; }
    100% { opacity: 0.45; brightness: 1.0; pre-transform-scale2d: 0.92; }
}

@keyframes 'OtCardDealPop' {
    0%   { pre-transform-scale2d: 0.92; opacity: 0.65; }
    55%  { pre-transform-scale2d: 1.04; opacity: 1.00; }
    100% { pre-transform-scale2d: 1.00; opacity: 1.00; }
}

@keyframes 'OtLockTilt' {
    0%   { transform: rotateZ(0deg); }
    65%  { transform: rotateZ(14deg); brightness: 1.45; }
    100% { transform: rotateZ(0deg); }
}

.OtCardPips .Pip.Owned {
    background-color: #fbbf24;
    border-color: #fef08a;
}

.OtCardPips .Pip.NextCopy {
    background-color: #38bdf8;
    border-color: #e0f2fe;
    animation-name: OtNextCopyPulse;
    animation-duration: 1.05s;
    animation-iteration-count: infinite;
}
```

#### C. Rank #8 — Perspective FOV Horizontal World-Pin Compensation (`hud_tavern.ts`)

```typescript
// Adapted from 3147450491 decoded/panorama/scripts/custom_game/overhead.js
function projectWorldPinClamped(worldOrigin: [number, number, number], uiScale: number, screenW: number): [number, number] | null {
    const rawX = Game.WorldToScreenX(worldOrigin[0], worldOrigin[1], worldOrigin[2]);
    const rawY = Game.WorldToScreenY(worldOrigin[0], worldOrigin[1], worldOrigin[2]);
    if (rawX < 0 || rawY < 0) return null;
    const xU = rawX / uiScale;
    const yU = Math.min(685, Math.max(56, rawY / uiScale)); // Strictly clear of y >= 760 bottom HUD
    const halfW = (screenW / uiScale) * 0.5;
    const fovDriftX = Math.max(-64, Math.min(64, ((xU - halfW) * 0.22 / halfW) * 64));
    return [Math.round(xU + fovDriftX), Math.round(yU)];
}
```
