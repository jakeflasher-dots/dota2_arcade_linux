# 06 — Aghanim's Labyrinth III (`2483181385.vpk`) Engineering Reference

**Author:** `workshop-doc-researcher` · **Date:** 2026-11-22 · **Target Archive:** `/home/jakeshea/.local/share/Steam/steamapps/workshop/content/570/2483181385/2483181385.vpk` (`1,896,521,787` B / `1.77 GiB`, VPK v2, `29,026` entries)

> [!NOTE]
> **Scope & Verification Methodology**
> All data in this reference was programmatically extracted (read-only) from `2483181385.vpk` and cross-checked against Base Dota 2 `pak01_dir.vpk` (`388,776` entries) using `research/repos/vpk` and our Source 2 `RED2` / `BinaryKV3` (`v1–v5`) / `EntityLump` (`.vents_c`) / `PanoramaLayout` (`LaCo`) decoders. Per project policy (see [Report 02](02_localhost_arcade_and_bridge_analysis.md)), no encrypted Lua modules (`decryptModule`) were decrypted; all room configs, unit/creature KeyValues, map entity lumps, `ent_dota_lightinfo` volumes, and compiled Panorama `.vxml_c` / `.vcss_c` / `.vjs_c` UI files are unencrypted and inspected directly.

---

## 1. VPK Inventory, KV3 `addoninfo.txt` & Localhost Execution Model

### 1.1 Archive Breakdown (`29,026` Entries, `1.77 GiB` Uncompressed Payload)

| Top-Level Directory | File Count | Total Size | Contents & Architectural Purpose |
| :--- | ---: | ---: | :--- |
| `materials/` | `1,484` | `556.45 MiB` | Custom biome terrain blends, Continuum Vault stone/void textures, post-process room preview materials |
| `maps/` | `278` | `474.22 MiB` | `277` nested `.vpk` archives: `aghanim3.vpk` / `ex.vpk` hub maps, `aghs2_encounters/*.vpk` & `map_encounters/**/*.vpk` biome/boss rooms, `scenes/encounter_image/*.vpk` 3D card dioramas, and `30` `maps/lightinfo/*.vpk` dynamic lighting spheres |
| `models/` | `1,868` | `436.62 MiB` | Boss/creature rigs (`custom_ogreseal_rednose`, Continuum architecture, portals, chests) |
| `panorama/` | `1,883` | `158.83 MiB` | Custom HUD, `encounter_selection/`, `hero_selection/`, `spot_found/`, `world_connector/`, `hud_damage_meter/`, `1,500+` `.vtex_c` assets |
| `particles/` | `20,329` | `71.05 MiB` | Boss telegraphs, `particles/ascension/*`, `particles/act_2/ogre_seal_*`, portal vortexes, biome weather FX |
| `scripts/` | `2,720` | `62.84 MiB` | `2,640` `.lua` files (`encrypt.lua` self-keyed AES wrapper + `18` `ascension_*.lua` + AI/room builders) + `80` plaintext `.kv`/`.txt` configs (`encounter_config.kv`, `game_play_units.kv`, `aghanim_creature.kv`, `creature.kv`, `custom_net_tables.txt`) |
| `sounds/` + `soundevents/` | `430` | `36.01 MiB` | `383` `.vsnd_c` audio tracks/stingers + `47` `.vsndevts_c` tables |
| `resource/` + `elements/` + `<root>` | `34` | `11.34 MiB` | Localization (`addon_schinese.txt`, `addon_english.txt`), KV3 `addoninfo.txt`, `publish_data.txt` |

- **KV3 `addoninfo.txt` Quirk**: `maps = ["ex"]` (`MaxPlayers = 1`), whereas the main 4-player cooperative campaign map `"aghanim3"` (`MaxPlayers = 4`) is declared **only** inside `map_options`. Custom launchers must parse both KV3 `maps` and `map_options`.
- **Self-Keyed Localhost Compatibility**: Unlike `GetDedicatedServerKey*`-locked maps, `encrypt.lua` derives its AES key locally without `GetDedicatedServerKey*`, so 100% of room/combat logic executes on a Linux listen server (only profile/store HTTP calls require `aghs_launcher`'s AHB/1 bridge).

---

## 2. Multi-Biome Room, Submap & `ent_dota_lightinfo` Architecture

### 2.1 Hub + Encounter Submap Architecture (`encounter_config.kv`, `2,353` Lines, `136` Rooms)
Aghanim's Labyrinth III boots into a compact starting hub (`maps/aghanim3.vpk` / `maps/ex.vpk`, `3.54 MiB`, `115` entities) and streams encounter rooms (`RoomSize` = `4456`, `5120`, `5632`, `6000`, `6144`, `6400`, or `6500` Hammer units) anchored at `map_spawner_point_small|mid|large`:

| Nested Map VPK | File Size | Decoded Entities | Architectural Role & Dominant Entity Composition |
| :--- | ---: | ---: | :--- |
| `maps/aghanim3.vpk` (and `maps/ex.vpk`) | `3.54 MiB` | `115` | Continuum Hub Relay Station: `43× info_target` (`teleport_encounter_hub_point_01`, portal anchors), `21× dota_world_particle_system`, `12× point_simple_obstruction`, `4× info_player_start_goodguys`, `1× ent_dota_lightinfo` (`r = 0..3300`). |
| `maps/aghs2_encounters/a1_2_sacred_grounds.vpk` | `2.60 MiB` | `229` | Overgrown Woodland Shrine: `53× info_target`, `44× ent_dota_tree`, `36× dota_world_particle_system`, `32× point_simple_obstruction`, `18× env_deferred_light`, `9× prop_dynamic`, `4× ent_dota_lightinfo`. |
| `maps/aghs2_encounters/a2_3_stonehall_citadel.vpk` | `3.50 MiB` | `465` | Rampart Citadel: `157× prop_dynamic_client_fadeout`, `127× ent_dota_tree`, `57× info_target`, `32× point_simple_obstruction`, `18× env_deferred_light`, `4× ent_dota_lightinfo`. |
| `maps/aghs2_encounters/a3_1_hidden_colosseum.vpk` | `2.81 MiB` | `450` | Subterranean Colosseum (`colosseum_column002`, `sconce_coloseum_001`): `265× prop_dynamic_client_fadeout`, `54× info_target`, `43× dota_world_particle_system`, `24× point_simple_obstruction`, `14× env_deferred_light`. |
| `maps/aghs2_encounters/a3_2_frigid_pinnacle.vpk` | `2.58 MiB` | `181` | Alpine Snow Peak: `41× info_target`, `32× point_simple_obstruction`, `26× ent_dota_tree`, `18× env_deferred_light`, `4× ent_dota_lightinfo` with `particles/rain_fx/econ_snow.vpcf`. |
| `maps/aghs2_encounters/dooms_soulforge.vpk` | `1.26 MiB` | `32` | Molten Hellfire Sanctum: `10× dota_world_particle_system`, `6× env_deferred_light`, `2× dota_minimap_boundary`, `1× ent_dota_lightinfo` (`sky_cavern_001.vmat` + `econ_weather_ash.vpcf`). |
| `maps/aghs2_encounters/oracle_sanctum.vpk` | `0.74 MiB` | `47` | Astral Marble Observatory: `23× prop_dynamic_client_fadeout`, `4× env_deferred_light_client_only`, `4× dota_world_particle_system`, `1× ent_dota_lightinfo`. |
| `maps/map_encounters/boss/a4_boss_rubick.vpk` | `1.20 MiB` | `1,686` | **Continuum Vault Apex Boss Arena**: `1,075× prop_dynamic` (`models/architecture/continuum/*`), `261× info_target`, `188× point_simple_obstruction`, `156× info_particle_system`, **paired dynamically with `30` `maps/lightinfo/lightinfo_a4_boss_rubick_*.vpk` submaps!** |

### 2.2 Exact Decoded `ent_dota_lightinfo` Spherical Volume Parameters
Aghs3 achieves instant, zero-shader-recompile mood transitions across rooms — and even mid-fight phase shifts during the Act 4 Rubick boss (`maps/lightinfo/lightinfo_a4_boss_rubick_<from>_to_<to>.vpk`, `~11–16 KiB` 2-entity VPKs containing only `worldspawn` + `ent_dota_lightinfo`) — using **`ent_dota_lightinfo`** spherical volumes (`inner_radius` .. `outer_radius`):

| Room / Lightinfo Volume | `inner .. outer_radius` | `color_day` (Sun RGB) | `ambient_color_day` | `skybox_material_day` | `height_fog_type` & `height_fog_texture0` | `weather_effect` |
| :--- | :---: | :---: | :---: | :--- | :--- | :--- |
| **`aghanim3` Hub Relay** | `0 .. 3300` | `172 183 198` | `102 145 192` | `materials/skybox/sky_dota_000.vmat` | `0` (Fog): `materials/dev/fow_clouds_01.vtex` | *(none)* |
| **`a1_2_sacred_grounds`** | `1200 .. 1400` | `145 157 164` | `145 157 164` | `materials/skybox/sky_dota_000.vmat` | `0` (Fog): `materials/dev/fow_clouds_00.vtex` | *(none)* |
| **`a3_1_hidden_colosseum`** | `1200 .. 1400` | `216 208 207` | `63 144 169` | `materials/skybox/sky_dota_000.vmat` | `0` (Fog): `materials/dev/fow_clouds_01.vtex` | *(none)* |
| **`a3_2_frigid_pinnacle`** | `1200 .. 1400` | `147 138 212` | `197 114 0` | `materials/skybox/sky_dota_004.vmat` | `0` (Fog): `materials/dev/fow_clouds_01.vtex` | `particles/rain_fx/econ_snow.vpcf` |
| **`dooms_soulforge`** | `1440 .. 1640` | `111 84 84` | `213 178 136` | `materials/skybox/sky_cavern_001.vmat` | `0` (Fog): `materials/dev/fow_clouds_01.vtex` | `particles/rain_fx/econ_weather_ash.vpcf` |
| **`oracle_sanctum`** | `1400 .. 1600` | `200 194 251` | `73 94 200` | `materials/skybox/sky_dota_000.vmat` | `0` (Fog): `materials/dev/fow_clouds_01.vtex` | *(none)* |
| **`rubick_*_to_ocean`** | `0 .. 4000` | `228 203 189` | `160 103 69` | `materials/skybox/sky_dota_000.vmat` | **`1` (Caustics!)**: `materials/dev/fow_caustics_00.vtex` | *(none)* |
| **`rubick_fire_to_origin`** | `0 .. 4000` | `222 250 230` | `227 98 0` | `materials/skybox/sky_dota_004.vmat` | **`1` (Projected Glyph!)**: `materials/particle/glyphs/runes_darkmagic_separated.vtex` | *(none)* |

> [!TIP]
> **Height-Fog Projection Mode (`height_fog_type = "1"`)**
> Switching `ent_dota_lightinfo.height_fog_type` from `"0"` (scrolling cloud mist `fow_clouds_00/01.vtex` + `fow_drifts_00.vtex`) to `"1"` projects animated **underwater caustics (`materials/dev/fow_caustics_00.vtex`)** or **arcane floor runes** across the entire arena floor in C++ with zero extra meshes or particle emitters!

### 2.3 Encounter Doorways & Continuum Portal Architecture
- **Invisible Interaction Proxy (`encounter_gate` in `game_play_units.kv`)**: Uses `"BaseClass" "npc_dota_creature"`, `"Model" "models/development/invisiblebox.vmdl"`, `"BoundsHullName" "DOTA_HULL_SIZE_SIEGE"`, `"RingRadius" "150"`, `"DonotShowStats" "1"`, driven by `portalspawnerv2.lua` and `modifier_aghanim_portal_npc.lua`.
- **3D Stone Plinth + Archway Triad (Verified in `pak01_dir.vpk`)**:
  1. **Floor Plinth**: `models/props_gameplay/temple_portal001.vmdl` (`310.0 × 308.1 × 50.5`, `z: 0..50.5`, `DefaultAnim = "temple_portal001_idle"`).
  2. **Standing Stone Arch**: `models/props_gameplay/team_portal/team_portal.vmdl` (`336.5 × 33.8 × 336.5`, **centered vertical pivot `minZ = -170.4 .. +166.1`**, so at `scale = 0.72` it must be raised by `+123u` above ground!). Exposes **3 built-in Material Groups**: `"0"` Radiant mossy stone, `"1"` Dire obsidian/magma stone, and `"2"` Hidden Temple gilded violet-gold stone (`templar_assassin`).
  3. **Bone-Locked Vortex VFX**: `particles/base_static/team_portal_ambient.vpcf` (and `_active` / `_dire_ambient`) binds bone `attach_portal` + `team_portal_model.vsnap` when attached via `PATTACH_ABSORIGIN_FOLLOW` onto `team_portal.vmdl`. Note that `aghanim_portal_emit.vpcf` is a **1-shot `C_OP_InstantaneousEmitter` burst** (ideal for enemy step-through emergence), whereas `aghanim_portal_summon.vpcf` is a continuous loop (`C_OP_ContinuousEmitter`).

---

## 3. Decoded Panorama UI Architecture

### 3.1 `encounter_selection.{xml,css,js}` — 3D Diorama Cards, `<DOTAParticleScenePanel>` & World-Pinned Portals
Decoded `encounter_selection.js` (`32,448` chars) and `encounter_selection.css` (`26,905` chars) consume `CustomNetTables` key `encounter_selection_data` (`optionList[i] = { encounter_name, Tags, eliteEffect, reward, dayNight, portalIndex, selecter, progress, bIsEliteEndless }`, `bHideEncounterInfo`) to answer **four tactical questions at a glance**:

1. **Live 3D Room Diorama + Anomaly Redaction (`#EncounterImage`)**:
   - Mounts `<DOTAScenePanel map="scenes/encounter_image/<room>" camera="camera_1" light="global_light" rotateonmousemove="true" particleonly="false" ignorepause="true" hittest="false"/>`, masked softly by `file://{images}/masks/hero_model_preview_mask_pregame.psd`.
   - When `keys.bHideEncounterInfo == true` (Anomaly / Hidden room), swaps `mapName` to `"scenes/encounter_image/encounter_unknow.vmap"` and redacts the title so enemy identity never leaks.
   - Mounts a second 3D prop scene (`scenes/ui/encounter_bonus_gold | encounter_bonus_life | encounter_bonus_chest1 | encounter_bonus_chest2`) for `REWARD_TYPE_GOLD / EXTRA_LIVES / TREASURE / NEUTRAL`.
2. **Direct `.vpcf` Portal Frame via `<DOTAParticleScenePanel>` (`encounter_selection.js` char `23,839`)**:
   ```javascript
   $.CreatePanel("DOTAParticleScenePanel", Encounter_Portal, "encounterPortal", {
       particleName: portalParticleName, // portal_general | portal_b | portal_trap | portal_bonus | portal_change | portal_hard_level
       particleonly: true,
       startActive: true,
       hittest: false,
       cameraOrigin: "700 0 0",
       lookAt: "0 0 0",
       fov: 60,
       squarePixels: true,
   });
   ```
   - Risk Palette: Normal `#7ab2ff`, Bonus `#93cbeb`, Elite `#ffd95a`, Anomaly/Change `#ebab3c`, Boss/Trial `#ff2500` / `#f73535`.
3. **World-Pinned Portal Callouts (`Game.WorldToScreenX/Y`)**:
   - Queries `Entities.GetAbsOrigin(unitIndex)` on each `encounter_gate` NPC, projects `(fX, fY) = (Game.WorldToScreenX(...) / actualuiscale_x, Game.WorldToScreenY(...) / actualuiscale_y)`, and anchors each door card directly over its 3D portal in world space.
4. **3-Piece Symmetric Ribbons & Metallic `border-brush` Gradients**:
   - Headers and nameplates pair left `name_container_edge.png` + `name_container_fill.png` (`width: fill-parent-flow(1.0)`) + center `name_container_middle.png` + mirrored right `name_container_edge.png` (`transform: scaleX(-1)`), framed by multi-stop `border: 1px solid #ffffff; border-brush: gradient(linear, 0% 0%, 0% 100%, from(#fff1ca), color-stop(0.45, #d7ad4b), to(#6b4e16));`.

### 3.2 `hero_card.js` (`<DOTAHeroMovie>`) & `spot_found.{css,js}` Intro Banners
- **Zero-Stutter Animated Hero Portraits (`hero_card.js`)**:
  - Uses `self.FindChildTraverse("DOTAHeroMovie").heroname = hero_name;` alongside DPI-normalized positioning (`x = (pos_x - width * 0.5 + 50) / parent.actualuiscale_x; parent.SetPositionInPixels(x, y, 0);`). Unlike `DOTAScenePanel`, mutating `<DOTAHeroMovie>.heroname` swaps hardware-decoded `.webm` portraits (`game/dota/panorama/videos/heroes/*.webm`, `141` stock heroes) in `<1ms` with zero render-target teardown.
- **Non-Blocking Room & Affix Intro Banner (`spot_found.css` & `spot_found.js`)**:
  - Anchored at `margin-top: 200px; horizontal-align: center; width: 800px; height: 105px;` with `transition-property: opacity; transition-duration: 1.24s; transition-timing-function: ease-out;`.
  - Combines `#BackgroundBlur` (`blur: gaussian(2px)`), `.NewSpotFoundBackground` (`opacity-mask: url("s2r://panorama/images/masks/spot_found_bg.jpg")`), `55px` gold gradient `.NewSpotFoundPaneInfoTitle` (`from(#ffecc1), to(#fff1ca)`), `30px` subtitle, mirrored `.BottomLine` (`hero_title_emblem.vsvg`), and `GetExHardNoticeEffects(data)` (reading `WCE_EXHARD_\d+` affixes from event or `CustomNetTables.GetTableValue("hd_game_global_data", "ex_hard")`).

---

## 4. Room Taxonomy, Ascension Modifiers & Creature Bosses

### 4.1 Room Types & Tags (`encounter_config.kv` Quantitative Census)
Across all `136` configured rooms in `scripts/npc/encounter_config/encounter_config.kv`:
- **`nEncounterType`**: `ROOM_TYPE_ENEMY` (`64`), `ROOM_TYPE_BOSS` (`44`), `ROOM_TYPE_TRAPS` (`17` — failure costs life runes/gold rather than ending the run, awards elite shard), `ROOM_TYPE_BONUS` (`9` — zero-death minigame/gold rooms), `ROOM_TYPE_STARTING` (`1`), `ROOM_TYPE_ENDLESS` (`1`).
- **Tactical Tags & Modifiers**: `Normal` (`1.0x`), `HardLevel` / `ELITE` (`+50%` HP/ATK + elite affixes + double shard/artifact roll), `TrapLevel`, `BonusLevel`, `BossLevel`, `Change` / `HIDDEN` (`bHideEncounterInfo = 1`, high-risk non-mainline rift).

### 4.2 Ascension Modifiers (`18` `ascension_*.lua` Scripts + `20` `WCE_EXHARD_1..20` Affixes)
Located under `scripts/vscripts/abilities/ascension_*.lua` (paired with `particles/ascension/*` and native hazard icons `file://{images}/events/aghanim/interface/hazard_*.png`):
- **Defensive / Counter-Build Edicts**: `ascension_armor` (Iron Bulwark flat armor), `ascension_magic_resist`, `ascension_magic_immunity` (avatar bursts), `ascension_heal_suppression`, `WCE_EXHARD` *Keep Out* (damage reduction vs attackers beyond threshold range), *Life in a Bubble*, and *Glimmer*.
- **Offensive / Death-Trigger Edicts**: `ascension_bomb` / *Last Words* (delayed AoE death detonation), `ascension_vengeance` (damage reflection / retaliation), `ascension_armor_sapping` (`ascension_armor_sapping_target.vpcf`), `ascension_chilling_touch`, `ascension_crit`, `ascension_damage`, `ascension_attack_speed`, `ascension_vampiric` (lifesteal), `ascension_meteoric` (periodic sky meteors), `ascension_embiggen` + `ascension_impatient` (enrage scaling), `ascension_extra_fast`, `ascension_flicker` (blink), and `ascension_drunken`.

### 4.3 Utility Units (`game_play_units.kv`) & Creature Bosses (`Ogre Seal`)
- **`scripts/npc/units/game_play_units.kv` (`305` lines)**: Defines invisible/utility world actors with `"DonotShowStats" "1"` and `"DonotShowBaseStats" "1"` (`encounter_gate`, `hd_dummy`, `custom_damage_test_unit` with `100,000` HP, `npc_hd_achievement` using `models/props_structures/outpost.vmdl`).
- **Ogre Seal Bosses (`creature.kv` & `aghanim_creature.kv` vs Base `pak01_dir.vpk`)**:
  - Aghs3 defines `npc_dota_creature_large_ogre_seal` (`custom_ogreseal_rednose.vmdl`, `ConsideredHero = 1`, `RingRadius = 65`, `HealthBarOffset = 250`, custom `particles/act_2/ogre_seal_{icebreak,suprise,warcry}*.vpcf`) and `npc_dota_creature_friendly_ogre_seal`.
  - **Zero-Extraction Native Reuse for `outworld_tavern`**: Base Dota 2 `pak01_dir.vpk` already ships `npc_dota_neutral_ogre_seal` (`models/creeps/ice_biome/ogreseal/ogreseal.vmdl_c`, `Ability1 = ogre_seal_flop`), `particles/items_fx/ogre_seal_totem*.vpcf`, and Panorama portraits `file://{images}/heroes/selection/npc_dota_neutral_ogre_seal.png` (`71×94`) + `file://{images}/heroes/npc_dota_neutral_ogre_seal.png` (`128×72`).
