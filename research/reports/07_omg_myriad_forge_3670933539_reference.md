# 07 — OMG: Myriad Forge / 万象熔炉 (`3670933539.vpk`) Deep Engineering Reference

**Author:** `workshop-doc-researcher` · **Date:** 2026-11-22 · **Target Archive:** `/home/jakeshea/.local/share/Steam/steamapps/workshop/content/570/3670933539/3670933539.vpk` (`299,001,546` B / `285.15 MiB`, VPK v2, `1,749` entries, `source_folder = "omg15_publish"`, published `2026-11-19 19:31:13`)

> [!IMPORTANT]
> **Executive Architectural Summary**
> `OMG: Myriad Forge` (`万象熔炉`, internal codename `omg15`) is a modern **TypeScriptToLua + React-Panorama (Webpack)** Dota 2 custom game published in November 2026. Unlike older server-gated OMG builds such as `2748923393` (*DOTA OMG 4+2*, which blocks localhost via `GetDedicatedServerKeyV2` code encryption and a `CustomServerGate` — see [Report 02](02_localhost_arcade_and_bridge_analysis.md)), **`3670933539` compiles `625 / 625` encrypted TSTL wrappers under `mode="pseudo"` (`0` `mode="v3"` server-only modules) alongside `56` plaintext `.lua` core/utility modules**, allowing both client-predicted Lua modifiers and local listen-server sessions to boot cleanly. Every layer below was inspected read-only without decrypting any `XDecrypt` ciphertext — combining the `56` plaintext VScripts, `34` NPC KV files, `65` nettable contracts, `9` decoded `.vpk` map `EntityLump`s, `136` decoded Panorama `.vxml_c` / `.vcss_c` / `.vjs_c` bundles, `22` custom model entries, `42` material entries, and `575` particle entries.

---

## 1. VPK Inventory, Build Toolchain & Execution Model

### 1.1 Archive Breakdown (`1,749` Entries, `298,909,008` B Uncompressed Payload)

| Top-Level Directory | File Count | Total Size | Breakdown by Asset Type & Role |
| :--- | ---: | ---: | :--- |
| `panorama/` | `366` | `113.33 MiB` | **`136` Custom Code Files** (`45` `.vxml_c`, `50` `.vcss_c`, `41` `.vjs_c`) + `230` `.vtex_c` UI textures |
| `maps/` | `9` | `112.21 MiB` | `9` nested map `.vpk` archives: `sandbox`, `pve`, `pvp`, `omg15`, `5v5new1`, `5v5new`, `5v5`, `10v10`, `10v10server` |
| `scripts/` | `717` | `41.43 MiB` | `681` `.lua` files (`41.22 MiB`), `34` `scripts/npc/*.txt` KV tables, `custom_net_tables.txt` (`65` tables), `shops.txt` |
| `materials/` | `42` | `8.14 MiB` | `18` `.vmat_c` (`daimao` v006/v007, `skill_craft_loot`, `overviews`) + `24` `.vtex_c` (`default_*`, diffuse/spec, minimaps) |
| `models/` | `22` | `4.17 MiB` | `15` `.vmdl_c` (`daimao_v006..v016`, `skill_craft_*`, `elemental_weaver` probe) + `2` `.vmat_c` + `5` `.vtex_c` (`ew_rigged_probe_vmorf.vtex_c`) |
| `resource/` | `16` | `3.62 MiB` | `addon_schinese.txt` (`5,973` lines), `addon_english.txt`, `addon_russian.txt`, `3` `.csv` sheets, `custom_game_whitelist.txt`, `9` `overviews/*.txt` |
| `particles/` | `575` | `2.14 MiB` | `525` compiled `.vpcf_c` (`1.53 MiB`) + **`50` raw KV3 source `.vpcf` files (`0.62 MiB`)** |
| `<root>` | `2` | `0.01 MiB` | KV3 `addoninfo.txt` (`855` B), root `shops.txt` (`13,577` B) |

### 1.2 KV3 `addoninfo.txt` & Unlisted Map Discovery
```kv3
{
    IsPlayable = 1
    maps = [ "5v5", "10v10", "10v10server" ]
    DefaultMap = "5v5"
    CheckAFKPlayers = false
    HeroGuidesSupported = false
    MinimalPrecache = false
    MinPlayers = 1
    MaxPlayers = 20
    PenaltiesEnabled = false
    TeamCount = -1
    map_options = [
        { name = "5v5",         display_name = "5v5",         map = "5v5",         MaxPlayers = 10 },
        { name = "10v10",       display_name = "10v10",       map = "10v10",       MaxPlayers = 20 },
        { name = "10v10server", display_name = "10v10server", map = "10v10server", MaxPlayers = 20 },
    ]
}
```
- **Six Unlisted Development / Mode Maps**: Only `5v5`, `10v10`, and `10v10server` appear in `addoninfo.txt`. The remaining six `.vpk` maps (`sandbox`, `pve`, `pvp`, `omg15`, `5v5new`, `5v5new1`) are shipped inside `maps/` for Tools/developer/dedicated-host launch (`dota_launch_custom_game <addon> sandbox`). Note `MinimalPrecache = false` works safely here because `npc_units_custom.txt` and `heroes.txt` are nearly empty — all `126` heroes are loaded dynamically via `HeroPrecacheRuntime` (§4.1)!

### 1.3 Two-Tier `utils/decrypt.lua` Policy (`mode="pseudo"` vs `mode="v3"`)
Inspection of plaintext `scripts/vscripts/utils/decrypt.lua` reveals why `3670933539` avoids the client-VM crash and localhost lock that broke earlier encrypted OMG forks:
1. **`mode="pseudo"` (`625` of `625` wrapped `.lua` files)**: Derives a deterministic 16-hex-char AES-128-CBC key in pure Lua (`xorshift32` over `"mxr|omg15|vlt|2026r1|omg|p15"`). Because Source 2's **Client Lua VM** (`addon_game_mode_client.lua` -> `ModifierRegistration`) has no access to `GetDedicatedServerKeyV3`, `decrypt.lua` explicitly enforces: `"Encrypted script requires server-only v3 key. Move this file to pseudo policy or exclude it from encryption."` In this release, **100% of wrapped modules use `mode="pseudo"`** (`0` files use `mode="v3"`).
2. **`server/core/cloud_config.lua` & `cloudtransport.lua` (Plaintext)**: Cloud profile/settlement calls check `isCloudBaseConfigured()`; when `GetDedicatedServerKeyV3("cloudbase")` is absent or `"Invalid_NotOnDedicatedServer"` on localhost, cloud transport degrades gracefully (`{ ok = false, code = ... }`) rather than replacing `Activate()` with a lockout stub.

---

## 2. Map Architecture (`9` Map VPKs Deep Comparison)

Decoding `world.vwrld_c`, `RERL` blend/model/particle tables, `resource/overviews/*.txt`, and every `entities/default_ents.vents_c` (`EntityLump`) across all `9` map `.vpk`s reveals **four distinct evolutionary map families**:

| Map VPK | VPK Size | Files | Entities | `world_bounds` (`min` .. `max`) | Overview `(pos_x, pos_y, scale)` | Trees / Lights / Triggers / `info_target`s | Architectural Role & Key Custom Anchors |
| :--- | ---: | ---: | ---: | :--- | :---: | :---: | :--- |
| **`sandbox.vpk`** | `4.14 MiB` | `59` | **`98`** | `(-7168,-8192,0)` .. `(7168,7168,256)` | `(-8192, 8192, 16.0)` | `0` / `0` / `0` / **`11`** | **Pure Boss & VFX Testbed**: Zero lanes, zero towers, zero trees, zero shops/triggers! `11` Swordmaster Ritual Boss & 5-player staging `info_target`s. |
| **`pve.vpk`** | `12.62 MiB` | `209` | **`1,507`** | `(-7680,-10176,0)` .. `(8960,7744,512)` | `(-8832, 8768, 18.5)` | `1,061` / `39` / `5` / **`3`** | Compact 2-lane (`mid`+`bot`) jungle/arena map (`4` neutral camps, `10` towers) + `[PR#]boss_spawn_cube` at `(-1984, 2048, 195.4)`. |
| **`pvp.vpk`** | `12.62 MiB` | `210` | **`1,557`** | `(-7680,-10176,0)` .. `(8960,7744,512)` | `(-8832, 8768, 18.5)` | `1,103` / `39` / `5` / **`3`** | Sibling of `pve.vpk` (`+42` trees, `+6` world particles, identical `world_bounds`, spawners, and `[PR#]boss_spawn_cube`). |
| **`5v5new.vpk`** | `12.56 MiB` | `202` | **`1,477`** | `(-7680,-10176,0)` .. `(8960,7744,512)` | `(-8832, 8768, 18.5)` | `1,063` / `42` / `5` / **`3`** | Earlier iteration of the `18.5`-scale compact 2-lane base (`17` `path_corner`s vs `40` in `pve`/`pvp`, `[PR#]boss_spawn_cube`). |
| **`5v5new1.vpk`** | `12.90 MiB` | `235` | **`1,456`** | `(-8192,-10688,0)` .. `(9472,8000,512)` | `(-9216, 9024, 19.25)` | `1,043` / `38` / `7` / **`7`** | Expanded `19.25`-scale variant adding one-way fountain teleporters: `trigger_multiple` `goodportal_oneway_in` / `badportal_oneway_in` -> `goodportal_way_out1/2` & `badportal_way_out1/2` + `boss_spawn_cube`. |
| **`omg15.vpk`** | `18.33 MiB` | `873` | **`2,410`** | `(-11264,-12224,0)` .. `(11264,11328,512)` | `(-12288, 12352, 24.0)` | `1,151` / `69` / `7` / **`9`** | **Full-Scale Colosseum Prototype (`24.0` scale)**: Adds `mod_radiant_coloseum_000/003.vmat` & `water_coloseum_000.vmat`, `6` neutral spawners, one-way base portals, `[PR#]money_tree1`, `[PR#]boss_spawn_roshan` `(11040.7, -11032.3, 16)`, and `[PR#]boss_spawn_cube` `(-4480, 5376, 147.4)`. |
| **`5v5.vpk`** | `13.01 MiB` | `258` | **`1,448`** | `(-11264,-10176,0)` .. `(8960,11328,512)` | `(-12416, 12352, 22.0)` | `1,013` / `39` / **`9`** / **`53`** | **Production Live Map (`DefaultMap`)**: Adds Northwest Courier-Draft Island (`(-9907.5, 10772.7)`), `pvp_swordmaster_*` ritual arena, `BlueOgrePainting` `(2583.4, -2505.4, 16)`, and `4× omg_neutral_block_01..04` triggers! |
| **`10v10.vpk`** | `13.01 MiB` | `258` | **`1,448`** | `(-11264,-10176,0)` .. `(8960,11328,512)` | `(-12416, 12352, 22.0)` | `1,013` / `39` / **`9`** / **`53`** | Byte-identical `1,448`-entity layout to `5v5.vpk`, paired with `MaxPlayers = 20` in `addoninfo.txt`. |
| **`10v10server.vpk`** | `13.02 MiB` | `258` | **`1,448`** | `(-11264,-10176,0)` .. `(8960,11328,512)` | `(-12416, 12352, 22.0)` | `1,013` / `39` / **`9`** / **`53`** | Dedicated-server A/B benchmark clone of `10v10.vpk`: `precache_policy.lua` switches **only** `10v10server` to `"legacy_tables"` precache (`omg_late_join_engine_probe.lua` also targets this map). |

### 2.1 How `sandbox.vpk` & `pve.vpk` Differ From Production PvP Maps (`5v5` / `10v10`)
1. **`sandbox.vpk` (`98` Entities — Dedicated Iteration & Ritual Boss Stage)**:
   - Strips out **100% of MOBA infrastructure** (`0` trees, `0` towers/barracks/fountains, `0` lane/neutral spawners, `0` brush triggers) and uses only 3 lightweight Radiant blends (`mod_radiant_000.vmat`, `mod_radiant_path_000.vmat`, `mod_radiant_riverbed_path_000.vmat`) + `water_generic_000.vmat` (`4.14 MiB` total -> sub-second load in Tools!).
   - Houses `11` explicit `info_target` choreographic anchors in the NE quadrant around `(3104, 3744, 192)`:
     - `sandbox_swordmaster_boss_center`, `sandbox_swordmaster_boss_spawn` `(3104, 3744, 192)`, `sandbox_swordmaster_boss_camera_focus` `(3072, 4160, 320)`, `swordmaster_ritual_sword_anchor` `(3237.4, 3997.6, 128)`, `swordmaster_arena_center` `(3274.5, 3901.5, 128)`, `swordmaster_intro_focus` `(2912, 3136, 128)`, and a 5-hero semi-circular formation `sandbox_swordmaster_player_start_1..5`.
   - Single global `ent_dota_lightinfo` (`origin = [544, 32, 144]`, `inner_radius = 100`, `outer_radius = 11000`, `color_day = [194, 181, 181]`) + `env_global_light` (`angles = [66, 330, 0]`, `lightscale = 5.0`, `ambientcolor1 = [84, 142, 254]`, `fow_darkness = 2.7`).
2. **`pve.vpk` vs `5v5.vpk` / `10v10.vpk`**:
   - Both `pve.vpk` and `pvp.vpk` use the **2-lane (`mid` + `bot`, zero top lane!)** compact battlefield (`world_bounds` `[-7680..-10176]..[8960..7744]`) with `[PR#]boss_spawn_cube` at `(-1984, 2048, 195.4)` and two `ent_dota_lightinfo` spheres (`8089_default` Radiant `[-5952, -6865, 400]` and `8091_badside base light1` Dire `[6784, 5952, 528]`, `outer_radius = 11000`).
   - Production **`5v5.vpk` / `10v10.vpk`** extends `world_bounds` NW to `(-11264, +11328)` specifically to embed an **off-battlefield NW Courier Skill-Draft Amphitheater** centered at `skill_pool` / `pvp_courier_draft_camera` `(-9907.5, 10772.7, 0)`:
     - `10` outer player courier spawns arranged on a exact **`1,500u`-radius decagon (`36°` yaw increments: `180°, 216°, 252°, ..., 144°`)** (`pvp_courier_draft_spawn_01..10`) surrounding concentric inner rings of physical skill pickup pedestals (`pvp_courier_draft_pickup_01..36` -> `51` custom `info_target`s total!), plus `pvp_courier_draft_return_radiant` / `_dire` fountain return anchors, `pvp_swordmaster_*` arena anchors at `(-2112, 2464, 192)`, `BlueOgrePainting` at `(2583.4, -2505.4, 16)` (with `effigy_pedestal_juggernaut_arcana.vmdl` & `ancient_exile_weapon_arcana.vmdl` in `RERL`!), and `4× trigger_multiple` neutral-camp blockers (`omg_neutral_block_01..04`).

---

## 3. Panorama UI Architecture (`136` Code Files + `230` `.vtex_c` Textures)

### 3.1 React-Panorama Shell, Capability Gating & Unified Design Language
- **`custom_ui_manifest.vxml_c`**: Loads global `x-nettable-dispatcher.vjs` in `<scripts>` and mounts `38` modular `CustomUIElement`s (`1` `EndScreen`, `1` `GameSetup`, `3` `HeroSelection`, and `33` independent React `Hud` roots).
- **Zero-Overhead Capability Gating**: Every React HUD bundle wraps its root in a lightweight gate reading `CustomNetTables` `("mode_state", "current")` and `("boot_status", "server")`. If a module's capability flag (`gameplayModules` / `capabilities.swordmasterBoss` / `pveRoute` / `puzzleRuntime`) is inactive on the current map, it renders `<Panel hittest={false} hittestchildren={false}/>` with zero timers or listeners.
- **Compile-Time `@define` Inlining (`common/ui_theme.vcss_c`) & Unified Obsidian-Bronze Theme (`common/craft_unified_overrides.vcss_c`)**:
  - `common/ui_theme.vcss_c` (`0` runtime CSS bytes in `DATA`, `SrMa` source map only) holds `@define` tokens inlined by Valve's CSS compiler.
  - `common/craft_unified_overrides.vcss_c` (`18,650` chars) enforces a cohesive **Obsidian + Burnished Bronze** palette across all 15+ modal/craft panels:
    - Backdrop scrim: `#010306e8`
    - Primary card surface: `background-color: #020509f4; border: 1px solid #5d4829; border-top: 1px solid #af8950; border-radius: 0px; box-shadow: fill #000000d8 0px 0px 28px 0px, inset #c99a4f18 0px 0px 16px 0px;`
    - Interactive beveled buttons (`.forge-button`, `.shape-gems-entry`, etc.): `border: 1px solid #6d5027; border-top: 1px solid #d7ad67; background-color: gradient(linear, 0% 0%, 0% 100%, from(#182434), color-stop(0.48, #0a111b), to(#03070c));` (`:hover { brightness: 1.08; }`, `:active { brightness: 0.94; }`, `:disabled { brightness: 0.6; saturation: 0.25; wash-color: #7f8a99aa; }`).
  - `common/skill_facet_badge.vcss_c`: Compact `34×18px` (`16×16px` `.is-compact`) teal-gold facet pill (`from(#24575aef), to(#183235f5); border: 1px solid #e1be77; box-shadow: #6be0d244 0 0 5px 1px;`).

### 3.2 The `_/image_precache0.vcss_c` Trick (`229` `background-image: url(...)` Entries)
`panorama/layout/custom_game/_/image_precache0.vcss_c` (`83,674` B) contains a single rule `.image-precache` listing **`229` `background-image: url("s2r://panorama/images/custom_game/..._png.vtex");` declarations** (`attribute_talent/major_icons/*`, `tarot/*`, `pve_route/*`, `menu/*`, `forge/*`).
- **Why This Solves a Notorious Source 2 Packaging Bug**: Valve's `resourcecompiler` / Workshop VPK bundler discovers custom Panorama `.png` dependencies by scanning static XML/CSS references — **it cannot see dynamic string concatenations inside React/TypeScript** (`src={`file://{images}/custom_game/tarot/${cardId}.png`}`). Auto-generating `_/image_precache0.css` over `content/panorama/images/custom_game/**/*` guarantees `100%` of dynamic icons are compiled into `.vtex_c`, packed into the published `.vpk`, and pre-warmed in GPU memory!

### 3.3 Deep Dive Into Key Custom Panorama Subsystems

1. **`boss_encounter_hud/` — Multi-Phase Raid Boss HUD & Cinematic Letterbox**:
   - Subscribes to `CustomNetTables` `("pve_boss_state", "state")` + events `ui_boss_intro` / `ui_boss_presentation_cancel`.
   - Renders cinematic `.boss-letterbox-top/bottom` bars during `lifecycle-intro`, transitioning into a top-center `62%` (`640–920px × 151px`, `z-index: 950`) `.boss-hud-frame` (`border-top: 2px solid #c99a4f`).
   - Features a `42×42px` `.boss-portrait`, `.boss-name` (`23px #f3dfb2`), `.boss-phase-name`, `.boss-health-percent`, and a `31px` `.boss-health-track` with a **`0.1s` `#e58a3ec7` amber damage trail** behind a `#d53a31 -> #4c080d` crimson fill (which switches in `.phase-3` to an infinite `1.15s` pulsing `boss-health-phase-three` molten gradient!).
   - Below the HP bar, renders either **10 Swordmaster Ritual Energy segments** (`.boss-swordmaster-energy-segment.is-filled`) OR a **live Boss Mechanic stage & cast progress bar** (`.boss-mechanic-stage`, `.boss-mechanic-name`, `.boss-mechanic-fill`), plus footer counters for living wards (`wardAlive / wardTotal`), Enrage countdown (`sandbox_boss_enrage`), and `.boss-arena-warning` boundary alerts.

2. **`custom_ability_tooltip/` & `numeric_rewrite/` — Complete 6-Event Native Tooltip Hijack**:
   - Hooks `$.RegisterForUnhandledEvent` across **all 6 native C++ tooltip events**: `DOTAShowAbilityTooltip`, `DOTAShowAbilityTooltipForEntityIndex`, `DOTAShowAbilityTooltipForHero`, `DOTAShowAbilityTooltipForLevel`, `DOTAShowAbilityTooltipForGuide`, and `DOTAHideAbilityTooltip`.
   - Computes DPI-safe anchor coordinates (`panel.GetPositionWithinWindow().x / actualuiscale_x`), mounts a `560px` dark-cyan scanline React card (`z-index: 995`, live stack/evolution math from `crossover_skill_runtime`), and **suppresses Valve's C++ tooltip** using a re-entrancy boolean guard (`guard = true; $.DispatchEvent("DOTAHideAbilityTooltip"); guard = false;` repeated via `$.Schedule(0.03, ...)`).
   - `numeric_rewrite/` (*Dark Moon Dice* / `暗月骰仪`) piggybacks on the exact same 5 `DOTAShowAbilityTooltip*` listeners to track whichever ability/item/stat label the player is hovering — pressing **`Ctrl+F5`** opens a multi-faced dice roller (`D4/D6/...`, `ui_numeric_rewrite`) that rewrites the hovered ability's `AbilitySpecial` values across all levels with live `before -> after` previews!

3. **`crossover_warning_range/` — `33 Hz` Pure-Panorama `WorldToScreenX/Y` Danger-Zone Renderer**:
   - Instead of authoring dozens of custom ground-telegraph `.vpcf` particles for curved cones, rings, and polygons, `crossover_warning_range/script.js` subscribes to `crossover_warning_ranges` and runs a `0.03s` projection loop:
     - Projects 3D world segments `[x1,y1,z1] -> [x2,y2,z2]` via `Game.WorldToScreenX/Y`, positioning `5px` glowing red `.crossover-warning-segment` bars via `width = hypot(dx, dy)` and `transform: rotateZ(atan2(dy, dx) * 180 / Math.PI deg)` (`transform-origin: 0% 50%`, `CrossoverWarningPulse` `0.65s` brightness keyframe).
     - Fills circles and **hollow donut rings (`shape === "ring"`)** dynamically via `gradient(radial, 50% 50%, 0% 0%, 50% 50%, from(rgba(...,0)), color-stop(innerRatio, rgba(...,0)), color-stop(innerRatio+0.18, rgba(...,0.85*alpha)), to(rgba(...,0)))`.
     - Reports closed-loop client rendering telemetry back to the server via `ui_warning_range_renderer_ready` and `ui_warning_range_renderer_ack { revision, activeWarnings, projectedSegments }`.

4. **`bullet_hell/` — Embedded 2D `WASD + Shift` Touhou/Undertale Trial Arena**:
   - Places the hero into `modifier_bullet_hell_stasis` and opens a `940×610px` modal (`z-index: 960`) where the player steers `#BulletHellPlayer` (`<DOTAHeroImage heroimagestyle="icon">` + `.bullet-player-core` pinpoint hitbox) via `WASD` / Arrow keys + `Shift` precision slow-move for `30s` against seeded boss bullet patterns, complete with `HITBOX` overlay toggle, `低画质` low-FX toggle, frame-drop `catchUpDrops` accounting, and `重试同一种子` (retry same seed) vs new seed!

5. **Tarot (`tarot/`), Forge (`forge/`), Skill-Craft Gems (`skill_shape_gems/` + `skill_shape_qte/` + `skill_craft_loot_world_panel`) & Daimao HUD**:
   - **Tarot (`命运塔罗`, `tarot_state`)**: Floating `72×72px` circular HUD button (`margin-left: 500px; margin-bottom: 220px;`). Kills grant `+2` charges, assists `+1` (max `66`, `6` charges per 3-card Upright/Reversed draw). Supports hover-to-reveal, continuous-draw toggle, live `before -> after` `AbilitySpecial` diff lines, and automatic charge refund if no valid stat target remains.
   - **Forge (`锻体`, `forge`)**: Anchored above right HUD (`margin-right: 23.35%; margin-bottom: 10.74%`), offering rarity-colored stat anvils (including Legendary *Thousand Hammer* `千锤百炼`: `+1%` multiplicative bonus per completed Forge retroactively) + Bulk Forge confirmation.
   - **Skill-Craft Gems (`技能工艺`, `skill_shape_gems`)**: Overlays a constellation ring (`.skill-crafting-hud-ability-ring`) + **1 Shape Gem slot** (`形态宝石`, `translateY(-42px)`) + **Modifier Gem row** (`修饰器宝石`) directly onto native HUD ability slots! Gems track live combat **Growth Rank** (`effective_hits` or `normalized_damage`), `1000g` irreversible stat rerolls, permanent run-binding confirmation modals, a **72-tick radial QTE timing ring (`skill_shape_qte/`, `0.016s` `CircularProgressBar`)**, and **refractive glass bubble world loot panels (`skill_craft_loot_world_panel.xml` + `puzzle_shell/`)** using layered CSS radial specular gradients (`from(#ffffff70), color-stop(0.2, #a3e7ff20), to(#02091088)`).
   - **Daimao Companion HUD (`呆猫`, embedded in `skill_shape_gems`)**: Right-rail button (`margin-bottom: 242px`) opening a `460px` teal-bordered panel (`#0c1826fc`, `border: 1px solid #6bafc5`) controlling `ui_daimao_set_speed` (`慢走 / 普通 / 快速`), `ui_daimao_equip_weapon` (`空手 / 战锤 / 大棒 / 太刀 / 巨剑`), mirrored Scepter/Shard/equipment counts, and **Skill + Gem Escrow** (`daimao_escrow_hint`).
   - **PvE Star-Chart Route (`pve_shell/`), `hud_layout_fix/` & Typography**: `pve_shell` renders a parchment star-chart DAG (`route_star_chart_background_v1_png.vtex`) with `rotateZ` `.pve-route-edge` connectors and `ScrollParentToMakePanelFit`. `hud_layout_fix` hides modern stock Valve clutter (`ToggleScoreboardButton`, `InvokerInnateCard`, `RingmasterSouvenirCard`, `LargoSongCard`) and renders 3-layer `"Reaver", "Radiance"` (`24px bold`) floating **Elemental Reaction text** (`蒸发`, `冻结`, `超载` in `.is-fire/water/frost/electric` neon shadows) at `33 Hz` via `WorldToScreenX/Y`. Across all 50 `.vcss_c` files, typography sticks strictly to stock `"Reaver"`, `"Radiance"`, `titleFont`, and `monospace` at generous `15px–36px` sizes with heavy black `text-shadow` (`0 2px 5px 3 #000`) for crisp Simplified Chinese legibility.

---

## 4. Server VScripts (`681` `.lua` Files), `XNetTable` & `34` NPC KV Tables

### 4.1 Boot Sequence, Map-Scoped Precache & Concurrency-2 `HeroPrecacheRuntime`
1. **Entrypoint (`addon_game_mode.lua` & `addon_game_mode_client.lua`)**:
   - Server loads `lualib_bundle`, `utils/decrypt`, `utils/index` (`json`, `md5`, `popups`, `timers`, `sha`, `deflate`, `base64`), `modules.BootCoordinator` (`Activate -> boot:ActivateModules()`), and `utils.precache` (`Precache`).
   - Client loads `utils.decrypt`, `utils.index`, `modules.LuaFileRegistry`, and `modules.ModifierRegistration`.
2. **Map-Scoped Manifest Precache (`utils/precache.lua` & `utils/precache_policy.lua`)**:
   - Resolves scopes by `GetMapName()`: `"sandbox"` -> `{"shared", "sandbox"}`; `"5v5" | "10v10" | "10v10server"` -> `{"shared", "5v5"}`; others -> `{"shared"}`, logging millisecond timings per asset class (`particles`, `models`, `soundfiles`, `units`, `items`) plus explicit Tools-safe encounter hooks (`precacheSwordmasterBoss`, `precacheBlueOgrePainting`, `precacheBladeSlashVfx`).
   - `precache_policy.lua` sets `nativeStrategy = "on_demand_heroes"` on all maps except `"10v10server"` (`"legacy_tables"` benchmark control), skipping all `npc_dota_hero_*` entries during load-screen `Precache` (`startupCount=0`!).
3. **Concurrency-2 Async Hero Precache Queue (`utils/hero_precache.lua` + `full_hero_precache_manifest.lua`)**:
   - Maps every Dota ability (including hidden/facet sub-abilities and `omg_`-prefixed variants) to its owning `npc_dota_hero_*` via `ABILITY_PRECACHE_HEROES` (`68.7 KB` generated lookup table).
   - `HeroPrecacheRuntime` deduplicates concurrent requests per hero into `pending` waiter lists, drains **at most `2` concurrent `PrecacheUnitByNameAsync` calls (`self.active < 2`)** on a `0.03s` real-time (`useGameTime = false`) timer, enforces a `15s` per-call timeout (`90s` queue deadline) + `5s` failure retry cooldown, and aborts cleanly at `DOTA_GAMERULES_STATE_POST_GAME`.
4. **Generated Dummy-Unit Particle Tree Precache (`scripts/npc/native_skill_vfx_precache_{juggernaut,marci}.txt`)**:
   - Generated by `scripts/generate-native-skill-recolor-hero.ts`, these files define `11` `models/development/invisiblebox.vmdl` creatures (`npc_omg_vfx_precache_juggernaut_blade_fury`, etc.) whose `"precache"` blocks list **all `246` custom HSV-recolored child `.vpcf`s** (`particles/omg/native_skill_vfx/...`), allowing the server to stream an entire recolored skill family mid-match via a single `PrecacheUnitByNameAsync` call!

### 4.2 `XNetTable` (`utils/xnet-table/index.lua` + `x-nettable-dispatcher.js`)
To bypass Valve's hard **`2 MiB` total `CustomNetTables` memory ceiling** when syncing massive skill pools, gem catalogs, and player inventories:
- **Server (`XNetTable`)**: Stores global (`_data`) and per-player (`_player_data[playerId]`) tables, warns if the same `target.table.key` is mutated twice on the same `GameRules:GetGameTime()` frame, JSON-chunks payloads `>= 64 KiB` (`MTU = 65536`) as `"#<uid>#<count>#<idx>#<slice>"`, replays state on `player_connect_full`, and drains at most **`8` messages or `64 KiB` per `0.033s` heartbeat** via `Send_ServerToAllClients` / `Send_ServerToPlayer("x_net_table", ...)` (logging `[XNetTable][slow-heartbeat]` whenever frame cost `>= 8ms`).
- **Client (`x-nettable-dispatcher.js`)**: Reassembles `#uid#count#idx#` chunks, runs a cyclic-safe `WeakMap` deep-equality check against `window.__x_nettable_cache__[table][key]`, and emits `"x_net_table"` onto `GameUI.CustomUIConfig().EventBus` only when content actually changed.

### 4.3 Plaintext VScript Utilities & Subsystem Inventory (`681` `.lua` + `34` NPC KVs + `65` NetTables)
- **Reference-Counted `AddNoDraw` Leases (`utils/nodraw_lease.lua`)**: Calling raw `entity:AddNoDraw()` / `RemoveNoDraw()` from overlapping abilities (e.g. Omnislash + Astral + Bullet-Hell stasis) causes premature un-hiding bugs. `acquireNoDrawLease(ent)` / `releaseNoDrawLease(ent)` reference-counts `noDrawLeaseCounts[entIndex]` so `RemoveNoDraw()` only fires when the last lease releases!
- **Parameterized `CP62` HSV Slash Helper (`utils/juggernaut_single_slash.lua`)**: Computes mirror dash landing vectors and drives `juggernaut_omni_slash_rope_scepter.vpcf` (`CP2` start, `CP3` end, **`CP62` HSV recolor vector**).
- **In-Game FlameGraph Profiler (`utils/performance/flame_graph_profiler.lua` + `flame_graph.css`)**: Decorator-driven (`@ProfileClass`) `GetSystemTimeMS` call-tree profiler with self-calibrating timer offset (`executeTimeOffset`) and a live searchable `700px` draggable Panorama FlameGraph window!
- **681-File Module Architecture & Key Subsystems**:
  - `modules/` (`329` flat services + `43` `ability_enhancements/` + `33` `bot_ai/` + `23` `bot_v3/` + `14` `numeric_rewrite/` + `5` `skill_facets/` + `4` `late_join/` + `1` `skill_quest/`), `modifiers/` (`98`), `abilities/` (`60`), `utils/` (`33`), `items/` (`15`), `server/` (`5`).
  - **Daimao Companion (`npc_dota_skill_shape_courier_proxy` in `skill_shape_courier_units.txt` + `portraits_custom.txt`)**: `ModelScale = 2` world summon (`StatusMana = 10000`) that auto-casts collected abilities while holding socketed gems in escrow; `portraits_custom.txt` sets `"PreferModelNames" "1"` and configures a dedicated `PortraitFOV = 16` camera + `portraitbackground_gradient_top.vmat` specifically for `models/omg/units/daimao/daimao_v016.vmdl` so its HUD portrait frames cleanly despite `ModelScale = 2`!
  - **Boss Encounters (`boss_units.txt` & `boss_abilities.txt`)**: `npc_omg_boss_roshan` (`22,000` HP, `slam/bash/spell_block/frenzy`), stationary Ancient `npc_omg_boss_cube` (`models/props_gameplay/divine_sentinel/divine_sentinel_cube.vmdl`, `18,000` HP, `reflect/pulse/shell` — Valve's native Tormentor cube!), `npc_omg_boss_juggernaut`, and `npc_omg_swordmaster_ritual_boss`.
  - **82 Crossover LoL/HotS Abilities (`crossover_*_abilities.txt`)**: Precision vector/recast/shield/stack skills (`crossover_hots_genji_w_deflect`, `alarak_w_telekinesis`, `garrosh_e_wrecking_ball`, `sett_w_haymaker`, `ekko_r_chronobreak`, `smolder_q`, `jhin_whisper`, `zac_bloblet`).

---

## 5. Custom Models (`22`), Materials (`42`) & Particles (`575`)

1. **`daimao_v006..v016.vmdl_c` (`10` ModelDoc Iterations, `88–163 KiB` each)**:
   - Compiled via Source 2 ModelDoc (`MVTX`, `MIDX`, `MDAT`, `ANIM`, `ASEQ`, `AGRP`, `CTRL`, `m_bModelDoc = true`) with a `17`-bone biped/quadruped skeleton (`root`, `hip`, `spine_1`, `l/r_forearm`, `l/r_hand`, `neck`, ...) and `10` activity-mapped sequences (`ACT_DOTA_IDLE`, `ACT_DOTA_IDLE_RARE`, `ACT_DOTA_RUN`, `ACT_DOTA_ATTACK`, `ACT_DOTA_ATTACK2`, `ACT_DOTA_ATTACK_EVENT`, `ACT_DOTA_DIE`, `ACT_DOTA_FLINCH`, etc. — supporting four-foot sprint unarmed vs two-foot run armed!).
   - Uses 3 `global_lit_simple.vfx` materials (`daimao_body.vmat_c`, `daimao_eyes.vmat_c`, `daimao_head.vmat_c`) with `F_ALPHA_TEST = 1`, `F_SPECULAR = 1`, `g_flSpecularBloom = 0.2`, `g_flSpecularIntensity = 0.15`.
2. **Skill-Craft World Loot Props (`models/props/skill_craft_loot/*.vmdl_c`)**:
   - `skill_craft_ability_bubble.vmdl_c` (`23.9 KiB`), `skill_craft_modifier_gem.vmdl_c` (`64.0 KiB`), `skill_craft_modifier_gem_lozenge_v004.vmdl_c` (`6.4 KiB`), and `skill_craft_shape_gem.vmdl_c` (`50.3 KiB`).
   - Material evolution (`v001 -> v003`) shows the author testing `hero.vfx` (`F_USE_STATUS_EFFECTS_PROXY = 1`, `g_flRimLightScale = 2.4–3.0`, `g_flSpecularExponent = 48–64`) before settling on crisp high-bloom `global_lit_simple.vfx` (`v003`: `F_SPECULAR = 1`, `g_flSpecularIntensity = 2.0–2.8`, `g_flSpecularBloom = 0.55–0.90` + `default_refl.vtex`).
3. **`elemental_weaver` Morph-Target Toolchain Probe (`probe_v002/probe.vmdl_c`)**:
   - Contains `2` bones (`EW_TestRoot`, `EW_TestTip`), looping sequence `ew_probe_bend` (`ACT_DOTA_IDLE`), and a **`MRPH` morph-target block** backed by `ew_rigged_probe_vmorf.vtex_c` (`8,452` B) — a clean reference proof that custom rigged + vertex-morphed `.vmdl_c` assets compile and load inside Workshop VPKs.
4. **`575` Particles (`525` `.vpcf_c` + `50` Raw `.vpcf`)**:
   - Dominated by `particles/omg/native_skill_vfx/*` (`246` `CP62`-tintable skill clones), `faceless_void_time_zone` (`96`), `storm_spirit` (`87`), `elemental_reactions_v2` (`39`), and `crossover` (`26`). The `50` raw KV3 `.vpcf` files were accidentally included under `game/` alongside `content/` during automated VFX generation (`resourcecompiler` ignores raw `.vpcf` at runtime in favor of `.vpcf_c`).

---

## 6. Actionable High-Leverage Takeaways for `outworld_tavern`

| # | Technique from `3670933539` (`OMG: Myriad Forge`) | Direct Application to `outworld_tavern` |
| :-: | :--- | :--- |
| **1** | **Auto-Generated `_/image_precache0.css` Manifest** | Whenever `outworld_tavern` adds custom `.png` icons referenced dynamically in `hud_tavern.ts`, emit a build-time `_image_precache.css` rule so `resourcecompiler` compiles every `.vtex_c` and pre-warms GPU textures with zero first-open flicker. |
| **2** | **Multi-Phase Raid Boss HUD (`boss_encounter_hud/`)** | Upgrade Round 13 *Outworld Sovereign* (and Elite Ogre Seal) with a top-center `border-top: 2px solid #c99a4f` Boss Frame featuring a `0.1s` `#e58a3ec7` delayed damage trail, live **Sanity Eclipse / Cataclysm cast bar**, active Mirror Clone counter (`wardAlive / wardTotal`), and Enrage timer. |
| **3** | **6-Event Unhandled Ability Tooltip Hijack + Re-Entrancy Guard** | Hook all 5 `DOTAShowAbilityTooltip*` + `DOTAHideAbilityTooltip` events with the `0.03s` re-entrancy suppression guard (`custom_ability_tooltip/script.js`) to append live Faction Synergy / Star-Tier / Tome multipliers to hovered hero spells without fighting C++ tooltips. |
| **4** | **Pure-Panorama `WorldToScreenX/Y` Geometric Telegraphs** | Use `crossover_warning_range`'s CSS `rotateZ` line segments + radial donut gradients (`color-stop(innerRatio)`) for crisp, zero-`.vpcf` tactical overlays (e.g. `KEEP_OUT` `600u` ring or `VOID_RUPTURE` blast preview). |
| **5** | **Refractive Glass Bubble CSS (`skill_craft_loot_world_panel.css`)** | Apply the 3-layer radial specular lens (`from(#ffffff70), color-stop(0.2, #a3e7ff20), to(#02091088)`) to Astral Sigil / Timewarp Singularity orbs in `#OtModal` and world callouts. |
| **6** | **Reference-Counted `nodraw_lease` & Concurrency-2 `HeroPrecacheRuntime`** | Use `acquireNoDrawLease` / `releaseNoDrawLease` whenever hiding bench/transitioning units, and cap `PrecacheUnitByNameAsync` concurrency to `2` with waiter deduplication if expanding the hero catalog toward `50+` heroes. |
| **7** | **`portraits_custom.txt` (`PreferModelNames = 1`) + `divine_sentinel_cube.vmdl`** | If scaling custom creature bosses (`ModelScale != 1`, e.g. Ogre Seal or Valve's native Tormentor `models/props_gameplay/divine_sentinel/divine_sentinel_cube.vmdl` used by `npc_omg_boss_cube`!), add model-keyed cameras in `scripts/npc/portraits_custom.txt` so bottom-HUD 3D portraits frame cleanly. |
