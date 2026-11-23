# 05 — Official Dota Auto Chess (`1613886175.vpk`) Engineering Reference

**Author:** `workshop-doc-researcher` · **Date:** 2026-11-22 · **Target Archive:** `/home/jakeshea/.local/share/Steam/steamapps/workshop/content/570/1613886175/1613886175.vpk` (`990,021,490` B / `944.16 MiB`, VPK v2, `8,138` entries)

> [!NOTE]
> **Scope & Verification Methodology**
> All findings in this reference were extracted directly from `1613886175.vpk` using `research/repos/vpk` and custom Source 2 `RED2` / `BinaryKV3` (`v0–v5`, LZ4 & Zstd) / `EntityLump` (`.vents_c`) / `PanoramaLayout` (`LaCo`) decoders. All `97` server/client `.lua` files (`addon_game_mode.lua` = `43,855` lines, `1,047` functions), `13` NPC/DAC KeyValues tables (`npc_units_custom.txt` = `47,562` lines, `1,116` unit blocks), `80` compiled Panorama UI files (`34` `.vxml_c`, `31` `.vjs_c`, `15` `.vcss_c`), and `202` nested map `.vpk` archives are unencrypted and reproducibly inspectable on Linux.

---

## 1. VPK Inventory & Addon Configuration

### 1.1 Archive Breakdown (`8,138` Entries, `944.16 MiB`)

| Top-Level Directory | File Count | Total Size | Contents & Architectural Purpose |
| :--- | ---: | ---: | :--- |
| `panorama/` | `1,602` | `337.61 MiB` | `34` `.vxml_c`, `31` `.vjs_c`, `15` `.vcss_c`, `1,522` `.vtex_c` (shop cards, courier avatars, codex, store/pass art, brush/spotlight masks) |
| `models/` | `2,469` | `327.07 MiB` | Custom courier rigs + `models/hero_models/<hero>/<hero>[|1|11].vmdl_c` star-tier chess piece meshes |
| `materials/` | `333` | `174.03 MiB` | Custom chessboard skins, unit/courier materials, world-space overlays, particle sprites |
| `maps/` | `202` | `65.07 MiB` | Playable host `.vpk` maps (`casual_1x8_ob`, `ranked_1x8`, `casual_2x4_ob`, `ranked_2x4`, `casual_1x4`) + `maps/chessboard/base.vpk` & `chessboard01..55.vpk` cosmetic islands + **`~190` tiny (`~10 KB`) `maps/chess/chess_<hero>.vpk` 3D shop card studio maps** |
| `sounds/` | `91` | `20.24 MiB` | Custom stingers, combine SFX, roulette/card-flip audio (`.vsnd_c`) |
| `effect/` | `2,693` | `6.40 MiB` | Gameplay & cosmetic particles (`effect/combine_chess/`, `effect/remind_chess/`, `effect/hero_effect/`) |
| `scripts/` | `113` | `5.92 MiB` | `97` plaintext UTF-8 `.lua` VScripts + `13` NPC/DAC KV `.txt` files + `custom_net_tables.txt` + `custom.gameevents` + `shops.txt` |
| `resource/` | `127` | `4.92 MiB` | `6` `addon_*.txt` UTF-16LE localization files (`english`, `schinese`, `tchinese`, `russian`, `korean`, `koreana`), `custom_game_whitelist.txt`, `108` Flash3 `.png` ability/item icons |
| `sm/` + `content/` + `particles/` | `476` | `2.66 MiB` | Unusual courier ambient FX (`sm/`), world tile drag FX (`particles/ui/selection/selection_grid_drag.vpcf_c`) |
| `soundevents/` + `<root>` | `12` | `0.24 MiB` | `addoninfo.txt`, `dac_config.txt`, `dac_http_kv.txt`, `panorama_debugger.cfg`, `5` `.vsndevts_c` |

### 1.2 `addoninfo.txt` & `custom_net_tables.txt`

```kv
"AddonInfo"
{
    maps                  "casual_1x8_ob ranked_1x8 casual_2x4_ob ranked_2x4 casual_1x4"
    "IsPlayable"          "1"
    "HeroGuidesSupported" "1"
    "PenaltiesEnabled"    "0"
    "MinimalPrecache"     "1"
    "TeamCount"           "-1"
    "Default_Keys"        {}
    "casual_1x8_ob"       { "MaxPlayers" "12" } // 8 solo teams (6..13) + 4 OB spectators (team 1)
    "ranked_1x8"          { "MaxPlayers" "8"  }
}
```

- **`MinimalPrecache = "1"`**: Prevents the engine from eagerly loading all `1,116` units in `npc_units_custom.txt` during map load, delegating load-screen precaching to `Precache(context)` and runtime star/cosmetic upgrades to `PrecacheUnitByNameAsync`.
- **`scripts/custom_net_tables.txt` (`15` Tables)**:
  - `dac_table`, `player_info_table`, `ranking_top_table`, `setting_table`, `quest_table`, `player_id_table`, `game_info`, `chess_pool_table`, `hp_bar_table`, `unit_table`, `match_history_table`, `chess_kv_table`, `casino_table`, `ability_kv_table`, `player_team_select_table`.
  - **KV-to-NetTable Pattern (`chess_kv_table` & `ability_kv_table`)**: At server boot, `addon_game_mode.lua` parses `npc_units_custom.txt` and `npc_abilities_custom.txt` via `LoadKeyValues` and publishes per-piece base stats (`AttackDamageMin`, `ArmorPhysical`, `StatusHealth`, `AttackRate`, abilities) and ability `AbilitySpecial` values into nettables so Panorama's Codex (`#panel_list`) and tooltips display live `1★/2★/3★` numbers from a single source of truth.

### 1.3 Source 2 Compiled Panorama Container Notes (`RED2`)
Decoding compiled Panorama files inside Workshop VPKs requires handling three distinct `RED2` block layouts:
1. **`.vjs_c` (Resource v4)**: `DATA` block holds raw UTF-8 JavaScript starting at byte `0`.
2. **`.vcss_c`**: `DATA` block begins with `uint32 crc32 + image_ref_table` (terminated by `\x00`), followed immediately by UTF-8 CSS rules.
3. **`.vxml_c` (Resource v3)**: `DATA` block holds only a short image-reference header; the actual XML DOM resides in the **`LaCo` block** as an LZ4- or Zstd-compressed `BinaryKV3` AST (`m_AST.m_pRoot` or legacy `{ styles, scripts, snippets, Panel }`).

---

## 2. Multi-Island Terrain & Submap Architecture

Drodo structures Official Dota Auto Chess across three distinct nested `.vpk` tiers inside `maps/`:

```mermaid
flowchart LR
    H["Host Map<br/>maps/casual_1x8_ob.vpk<br/>(545 KiB, 30 ents)"] -->|"DOTA_SpawnMapAtPosition<br/>3x3 Ring (±4000u)"| B["8x Player Chessboards<br/>maps/chessboard/base.vpk<br/>chessboard01..55.vpk (0.8–2.0 MiB)"]
    H -->|"DOTAScenePanel map=..."| P["~190 Portrait Studios<br/>maps/chess/chess_&lt;hero&gt;.vpk<br/>(~10 KiB each, 4 ents)"]
```

### 2.1 Minimal Global Host Map (`maps/casual_1x8_ob.vpk`, `558,437` B)
Decoded `default_ents.vents_c` (`30` entities total) and `casual_1x8_ob.vmap_c` `RERL` (`15` references) prove that the host map is an **ultra-lightweight infinite water & lighting shell**:
- **World Geometry**: A single merged water mesh (`maps/casual_1x8_ob/worldnodes/n0_lr0_agg_merge_water01_0.vmdl`) using `materials/example/water01.vmat`, `materials/skybox/sky_dota_000.vmat`, `materials/dev/fow_clouds_00.vtex`, and `materials/dev/fow_drifts_00.vtex`.
- **Exact Decoded Host Entities (`default_ents.vents_c`)**:
  - `worldspawn`: `skyname = "sky_day01_01"`, `mapusagetype = "standard"`.
  - `world_bounds`: `min = "-3366.7 -3112.45 8"`, `max = "3136 3264 8"`, `origin = [-3008, -3072, 268]`.
  - `env_global_light`: `angles = [30, 30, 0]`, `color = [170, 179, 189]`, `lightscale = 5.0`, `ambientcolor1 = [57, 100, 175]` (`ambientscale1 = 1.75`), `ambientcolor2 = [129, 139, 149]` (`ambientscale2 = 0.5`), `groundscale = 0.5`, `specularcolor = [161, 193, 181]` (`specularpower = 14`), `fow_darkness = 2.7`, `enableshadows = true`.
  - `ent_dota_lightinfo`: `origin = [-63.6, -419.1, 329.3]`, `inner_radius = 100.0`, `outer_radius = 11000.0`, `color_day = [155, 166, 177]`, `color_night = [141, 141, 180]`, `light_scale_day/night = 5.0`, `ambient_color_day = [105, 105, 105]`, `ambient_color_night = [47, 79, 79]`, `ambient_scale_day/night = 1.75`, `shadow_color_day = [146, 170, 197]`, `skybox_material_day/night = "materials/skybox/sky_dota_000.vmat"`, `fog_start = 1250`, `fog_end = 4500`.
  - `env_fog_controller`: `fogcolor = [230, 245, 251]`, `fogstart = 2500`, `fogend = 7500`, `farz = 6000`, `texturename = "effects/light_clouds_00"`, `cloudscale = 6500`.
  - `8× info_player_start_dota`, `9× path_corner`, `1× env_tonemap_controller`, `1× env_wind`, `1× dota_minimap_boundary`.

### 2.2 Cosmetic Chessboard Submaps (`maps/chessboard/base.vpk` & `chessboard01..55.vpk`)
Each of the 8 players sits on a `3×3` world ring (`_G.base_vector[6..13]`, spaced `4000` Hammer units apart around `(0, 0)`):
- **`maps/chessboard/base.vpk` (`759,491` B, `51` entries, `50` entities)**:
  - Places `16× point_clientui_world_panel` (`width = 128`, `height = 128`, `panel_dpi = 1.0..2.0`, `angles = "0 45 90"` for home / `"0 315 90"` for away) mounting `player_avatar_6..13.xml` and `player_avatar_oppo_6..13.xml` directly onto 3D signboards (`models/xingmingban/xingmingban01.vmdl`) beside each island!
- **Per-Skin Island VPKs (`chessboard01..55.vpk`, `0.88–2.01 MiB` each)**:
  - Compiled with `_dotatilegrid_fogbounds_min = "-4096 -4096 0"`..`max = "4096 4096 0"` and **two `dota_minimap_boundary` entities** framing the playable `2048 × 2048` island (`[-1024, -1030, -512]` to `[+1024, +1018, +768]`).
  - Terrain blends combine stock Valve `multiblend` materials (`materials/blends/mod_dire_000.vmat`, `mod_dire_path_000.vmat`, `maps/summer_assets/blends/mod_dire_summer_path_000.vmat`, `journey`, `cavern`, `reef`, `winter`, `ti10`) with overlays (`materials/overlays/petals_plumblossom_00.vmat`, `blood001.vmat`).
  - Perimeter lighting uses **`env_deferred_light_client_only`** (`3–7` per island) paired with `dota_world_particle_system` (`particles/addons_gameplay/lamp_flame_tintable.vpcf` / `candle_flame_medium_bl.vpcf`), `ent_dota_tree` (`17–23` trees), and `ambient_creatures` — keeping the central `8×8` (`1024 × 1024`) grid `100%` flat at `Z = 256` (`128` local offset).

### 2.3 Why Pre-Baked Multi-Island `.vmap` Beats `DOTA_SpawnMapAtPosition` for Custom Roguelikes
DAC calls `DOTA_SpawnMapAtPosition("maps/chessboard/chessboardXX", pos, ...)` at runtime **only** because 8 multiplayer opponents can equip arbitrary combinations of `55+` cosmetic boards (`55^8` permutations). However, `DOTA_SpawnMapAtPosition` introduces:
1. Asynchronous spawn-group loading stalls (`ManuallyTriggerSpawnGroupCompletion` race hazards).
2. Disjoint per-spawn-group physics/GridNav seams that contributed to DAC abandoning native pathfinding in favor of rooted Lua grid-hopping (§4.5).

For single-map multi-biome games like `outworld_tavern` (`8` fixed biomes), **pre-baking all 8 islands directly into one `.kv2.vmap`** at deterministic offsets `(col * 3584, row * 3584)` compiles a single unified `.gnv` GridNav and physics world in `~7s` (Fast Compile) and switches arenas in **`0ms`** with zero spawn-group stalls.

### 2.4 Tiny 3D Card Portrait Studio Maps (`maps/chess/chess_<hero>.vpk`, `~10.4 KiB`)
Decoded `maps/chess/chess_axe.vpk` (`10,446` B) contains **exact 4 entities** (`mapusagetype = "background"`, `backgroundmap = "1"`):
1. `worldspawn`: `worldname = "chess_axe"`, `mapusagetype = "background"`.
2. `env_global_light` (`targetname = "[PR#]global_light"`): `origin = "0 -200 100"`, `angles = "45 180 0"`, `lightscale = 1.8`, `color = [255, 255, 255, 1]`.
3. `point_camera` (`targetname = "[PR#]camera_1"`): `origin = "400 0 60"`, `angles = "0 180 0"`, `fov = 90.0`.
4. `portrait_world_unit`: `mapunitname = "npc_dota_hero_axe"`, `origin = "20 20 10"`, `angles = "0 10 0"`, `activity = "ACT_DOTA_IDLE"`, `spawn_wearable_item_defs = true`, `suppress_intro_effects = true`.

---

## 3. Decoded Panorama UI Architecture (`dac.{xml,css,js}`)

### 3.1 `custom_ui_manifest.xml` & Selective Default UI Masking (`ui.js`)
- Mounts `hp_bar.vxml_c` (`z-index: 0`), `battle_box.vxml_c`, and `dac.vxml_c` (`z-index: 200`) under `Hud`, while replacing `HeroSelection` and `FlyoutScoreboard` with `empty.vxml_c` so native hero pick and `TAB` scoreboard never flash over the custom HUD.
- `ui.js` disables `TOP_TIMEOFDAY`, `TOP_HEROES`, `FLYOUT_SCOREBOARD`, `INVENTORY_QUICKBUY`, `INVENTORY_COURIER`, `INVENTORY_PROTECT`, `SHOP_SUGGESTEDITEMS`, and `ENDGAME`, while **preserving `ACTION_PANEL`, `INVENTORY_PANEL`, and `ACTION_MINIMAP`** so clicking any board unit populates Dota's bottom portrait, stats, abilities, and 6-slot inventory unobstructed.

### 3.2 Shop Tray (`#panel_draw_card`), Rarity Palette, Shimmers & Brush Ribbons
- **Drawer Animation (`dac.css`)**: `#panel_draw_card` (`1450×400px`, `z-index: 800`) collapses toward top-left (`position: -370px -250px 0px; transform: scale3d(0.001, 0.001, 0.001)`) when closed and pops open in `0.2s` (`sound: "ui.settings_open"; sound-out: "Shop.PanelUp"`).
- **Canonical Cost / Tier Color Palette (`$1..$5` + `$6` SSR)**:
  - `$1` Common: `#b0c3d9` (`.color-cost1` / `.bg-cost1`)
  - `$2` Uncommon: `#5e98d9` (`.color-cost2` / `.bg-cost2`)
  - `$3` Rare: `#4b69ff` (`.color-cost3` / `.bg-cost3`)
  - `$4` Epic: `#d32ce6` (`.color-cost4` / `.bg-cost4`)
  - `$5` Legendary: `#e4ae39` (`.color-cost5` / `.bg-cost5`)
  - `$6` SSR Immortal: `#ade55c` (`.color-cost6` / `.bg-cost6`)
- **Brush-Masked Name Ribbon (`.panel_draw_card_name_brush`)**: Uses `opacity-mask: url("s2r://panorama/images/masks/brush_horizontal_psd.vtex"); background-color: #000; opacity: 0.15;` behind `<DOTAHeroImage heroimagestyle="icon">` and the tier-colored unit title.
- **5-Cost Shimmer (`scenes/plus_button`)**: For `cost == 5`, `dac.js` injects `<DOTAScenePanel style="width:300px;height:50px;" map="maps/scenes/plus_button.vmap" camera="camera_1" particleonly="true"/>` (stock Dota Plus UI shimmer in `pak01_dir.vpk`) into `#panel_draw_card_name_effect_i`.
- **Owned-Copy Upgrade Spotlight (`#panel_draw_card_guangzhao_0..4`)**: Whenever `keys.level_one_chess` matches `DRAW_CHESS_LIST[i]`, DAC unhides a `600×400px` `guangzhao2_png.vtex` vertical spotlight beam behind that card slot.

### 3.3 Why Dynamic `<DOTAScenePanel>` Caused Black Portraits & `800ms` `SHOW_DRAE_CARD_CD`
In `dac.js` (`L2040–2545`), every shop refresh destroyed `#hero_draw_card_box_i` children and called `CreateChildren` with `<DOTAScenePanel map="maps/chess/' + chess + '.vmap"/>`. In Source 2 Panorama, destroying and recreating a `DOTAScenePanel` while its async render target is still initializing corrupts the render target to **solid black**. Drodo had to throttle `OnShowDrawCard` behind an **`800ms` cooldown (`SHOW_DRAE_CARD_CD`)** and queue rapid `[D]` rerolls into `DRAW_CARD_QUEUE` (`0.2s` poll) — introducing noticeable reroll input lag.
- **Better Pattern**: Allocate static `<DOTAHeroMovie>` panels once in XML and mutate `.heroname` (`<1ms` hardware VP9 swap, zero render-target teardown, zero reroll cooldown), paired with static `particleonly="true"` `<DOTAScenePanel>` overlays toggled strictly via CSS `opacity`.

### 3.4 Context-Sensitive Synergy Strip (`#DrodoBuffs`) & Native `#AbilityTooltip` Injection
1. **Dual-Strip `#BuffContainer` Hijack (`dac.js` L6200–6427)**:
   - Injects `#DrodoDebuffs` (left, warm gold `#E7D291 -> #887845`, Species) and `#DrodoBuffs` (right, steel blue `#91C1F7 -> #4575A8`, Classes) directly above the native center HUD (`margin-bottom: 141px`).
   - Selecting your **Courier** shows `#DrodoBuffs` and hides native `#buffs/#debuffs`; clicking any **Board Piece** flips back to native `#buffs/#debuffs` for live combat inspection.
   - Above each `35×35px` `<DOTAAbilityImage>`, `FillDrodoCourierBuffContainer` stacks `6px`-tall segmented pip rows per breakpoint (`[3, 6, 9]` -> 3 rows of 3 pips; partial inactive synergies render at `brightness: 0.5; saturation: 0`).
2. **Unhandled `DOTAShowAbilityTooltip` Hook (`tooltips.js` L1–259)**:
   - Registers `$.RegisterForUnhandledEvent("DOTAShowAbilityTooltip", ...)`. When hovering `is_orc` / `is_warrior` etc., it traverses into Dota's C++ `#AbilityTooltip -> #Contents` to append `26×26px` `<DOTAHeroImage heroimagestyle="icon">` rosters (cost-colored, green checkmarks on owned units) **and** spawns world-space rings (`effect/remind_chess/21.vpcf`) under matching units on your 3D board until mouseout!

### 3.5 Linear Countdown Bar, Stacked 3-Type DPS Meter, World HP Bars & Tile Drag/Swap
- **Zero-Timer Linear Countdown (`#round_time_bg`)**: `900×5px` bar with `transition-property: transform; transition-duration: 1s; transition-timing-function: linear;` updated once per second via `scale3d(t / total, 1, 1)`.
- **Stacked Physical / Pure / Magical DPS Meter (`#board_left`, `dac.js` L11074–11155)**: Each `.panel_damage_stat_row` uses `flow-children: right` with three `18px`-tall child panels (`#a02d27` Physical, `#d8af54` Pure, `#5a91cd` Magical) whose pixel widths scale proportionally (`transition-property: width; transition-duration: 0.3s`).
- **World-Space HP/MP & Summon Pie Bars (`hp_bar.js`)**: Projects `Game.WorldToScreenX/Y` with a `125px` perspective aspect correction, `0.2s` white damage-trail bar, dynamic `500 HP` tick splitters (`bar_width * 500 / max_hp`), and radial summon timer (`clip: radial(50% 50%, 0deg, deg)`).
- **World Grid Tile Drag (`dac.js` L5000–5245)**: Left-clicking a piece spawns `particles/ui/selection/selection_grid_drag.vpcf` (`CP4` = piece origin, `CP5` = `GameUI.GetScreenWorldPosition(cursor)`, `CP2 = [128, 128, 128]`), attaches `#cursor_hero_icon`, swaps/places on next left-click (`y = -1` bench works even during combat; `x < -3 || x > 12` river-toss sells!), and cancels cleanly on right-click (`cancel_pick_chess_position`).

---

## 4. Server VScript Architecture (`addon_game_mode.lua`, `43,855` Lines)

### 4.1 Two-Tier Precache & Retail Softlock Guards
- **Sync + Mutex-Serialized Async Precache (`Precache` L123–196 & `RequestPrecacheUnitAsync` L43427–43451)**:
  - Load-screen `Precache(context)` skips all `437` `courier_*` units, all `3★` `*11` units, and any `2★` unit backed by a `model_chess_*1` proxy.
  - `245` `model_chess_*` entries in `npc_units_custom.txt` strip abilities and soundevents down to `"Model"` + `"AttachWearables"`, and `RequestPrecacheUnitAsync` serializes `PrecacheUnitByNameAsync` behind a `_G.precache_busy` mutex (`0.2s` retry) so mid-round `2★/3★` combines never spike frame time.
- **`SafeAbortGame` Guard (L205–245)**: Calling `GameRules:SetGameWinner` before `DOTA_GAMERULES_STATE_HERO_SELECTION` softlocks retail clients on the loading screen; DAC polls `State_Get()` every `1.0s` until `>= HERO_SELECTION` before ending aborted lobbies.
- **Courier-as-Hero Economy (`npc_dota_hero_wisp`)**: Gold is mapped to Courier Mana (`0..100`), population cap (`1..10`) to Courier Hero Level, `Q/W/E/D/F` to native Courier abilities, and double-tapping `F` within `180ms` (`OnExpBook`, L28945–29010) atomically buys the exact XP needed to level up.

### 4.2 Round State Machine, Time-of-Day Shifts, Shop Lock & D+ Anti-Repeat
- **Phase & Lighting Cadence**: Transitions `PREPARE` (`30s`, `SetTimeOfDay(0.8)` warm dusk) -> `READY` (`5s` lock-in, Away clones materialize via `MirrorARound`) -> `BATTLE` (`up to 60s`, `SetTimeOfDay(0.3)` crisp daylight + warhorn) -> `RestoreARound` (destroys all combat/summoned entities and respawns clean `100%` HP / `0` MP units from `_G.mychess[team_id]["y_x"]`).
- **Shop Lock (`lock_panel_draw_card`)**: When locked, round-start automatic refresh skips `Draw5ChessAndShow`, preserving `h.curr_5_chess` intact without returning unbought cards to `_G.chess_pool[cost]`.
- **D+ 1-Roll Anti-Repeat (`h.ban_chess_list`, `Draw5ChessAndShow` L5356–5490)**: On manual paid reroll (`OnRefreshChess`), all 5 unbought cards from the previous hand are recorded into `h.ban_chess_list` and excluded from `DrawAChessFromChessPool` for that immediate roll, guaranteeing a paid `[D]` reroll never deals back the exact copies just skipped.

### 4.3 Full-Bench Smart Buy & `1★ / 2★ / 3★` Combine Ceremony
- **Full-Bench Smart Buy (`OnRequestBuyChess`, L25655–25795)**: Even when all 8 bench slots are full, `Find2SameChessInHandOrOnBoard` checks whether the clicked shop card completes a `2★` (or `2★ -> 3★` cascade); if so, the purchase succeeds immediately without needing an empty bench slot.
- **Recursive Combine Ceremony (`CombineChessPlusFindChess`, L18555–18780)**:
  - During Prep, merges across bench + board (preferring the highest-priority board cell); during Combat, merges bench-only so active fighters are never yanked mid-fight.
  - Transfers held items (`TransferItems`), launches tracking soul projectiles (`effect/combine_chess/1.vpcf`) from sacrificed copies to the upgraded unit, plays `PlayCombineSound` + `merge` voice line, steps `ModelScale` (`~18–25%` per star, e.g. `0.55 -> 0.65 -> 0.80`) + tiered `AttachWearables` `ItemDef` cosmetics + `SetChessSpecialLook(u)`, and **recursively re-runs** so `2× 2★ + 2× 1★ + 1× shop card -> 3★` cascades automatically.

### 4.4 Exact Combat Mana Formula (`DamageFilter` L30898–30925 & `MPRechargeBase` L36730)
All chess pieces spawn with `StatusMana = 100` (`0` if passive-only), `StatusStartingMana = 0`, and `StatusManaRegen = 0`:
1. **Mana Gained on Damage Taken**:
   $$\Delta \text{MP}_{\text{hurt}} = \min\!\left(20,\ \frac{\text{DamageTaken}}{5}\right)$$
2. **Mana Gained on Damage Dealt**:
   $$\Delta \text{MP}_{\text{hit}} = \min\!\left(20,\ \frac{\text{DamageDealt}}{10}\right) \times \text{AmplifyMPRecharge}(u)$$
   where `AmplifyMPRecharge(u)` stacks item/synergy multipliers (`+50%` Crown, `+100%` Void Stone, `+200%` Refresher, `+10%` per allied Mage).
3. **Passive Combat Trickle (`dac_guai_base`)**: Once `ai_started == true`, ticks `+Level * mana_per` every `1.0s` (`Level = 1 / 3 / 5` for `1★ / 2★ / 3★`).

### 4.5 Centrosymmetric Board Mirroring, Rooted Grid-Hopping & 45 Spell AI Heuristics
- **180° Point-Reflection Mirroring (`CentrosymmetryPosition`)**: Away units at `(x, y)` (`x ∈ 1..8, y ∈ 1..4`) spawn at `(9 - x, 9 - y)` (`y ∈ 8..5`) facing `(0, -1, 0)`, preserving left-vs-right flank geometry.
- **Selectable Prep Freeze (`jiaoxie_wudi`)**: Applies `DISARMED`, `ROOTED`, `INVULNERABLE`, `MAGIC_IMMUNE`, `ATTACK_IMMUNE`, and `NO_HEALTH_BAR` while **omitting** `UNSELECTABLE` and `COMMAND_RESTRICTED` (since creatures are not marked `SetControllableByPlayer`, players can click/inspect any unit while native move/attack orders are rejected).
- **Rooted Parabolic Grid-Hopping (`ChessAI` L6350–7890 & `lua_modifier/jump.lua`)**: Units stay `MODIFIER_STATE_ROOTED` throughout combat to eliminate navmesh clumping. When out of attack range, `FindNextStep` reserves `_G.unit[board][ny .. '_' .. nx] = 1` atomically and launches a parabolic jump (`speed = 1000`), followed on landing by a `0.03s` `parent:Stop()` + `SetForwardVector(dir)` snap fix.
- **Star-Staggered Wakeup & 45 Cast Archetypes (`_G.ability_behavior_list`)**: `3★` units wake in `0.1..0.5s`, `2★` in `0.6..1.0s`, `1★` and Assassins in `1.1..1.5s` (letting enemy frontliners step forward to open backline cells). Active spells dispatch across `45` specialized targeting functions — including `#10` highest-level un-hexed/un-doomed enemy, `#17` exact lethal HP execute target, `#29` `FindBestGridForCircleAOE` (64-cell scan maximizing AoE hits), `#31` `FindFarthestGridForAbility` (line AoE vector), and `#43` highest-DPS ally buffing.
