# OMG: Myriad Forge (`3670933539`) — Full VPK Unpack, Ability Draft / Skill-Craft Deep Dive & `outworld_tavern` Integration Blueprint

- **Workshop ID**: `3670933539` (*OMG: Myriad Forge* / 万象熔炉, internal addon folder `dota_x_template`)
- **Source Archive**: `/home/jakeshea/.local/share/Steam/steamapps/workshop/content/570/3670933539/3670933539.vpk` (`299,001,546` bytes / `285.15 MiB`)
- **Reusable Unpacker & Binary Decoder**: `research/scripts/unpack_3670933539_all_vpks.py`
- **Permanent Unpacked Tree** (gitignored on disk, lean grep-ready default `38 MiB` / `330` pure text/code/JSON files; pass `--keep-binaries` to retain raw `.vtex_c`/`.vmdl_c`/nested `.vpk`/ciphertext blobs): `research/unpacked/3670933539_omg_myriad_forge/`
  - `root/` — Lean logic & KV source tree (`155` files: all `56` plaintext `.lua` VScripts, `34` `scripts/npc/*.txt` KV tables, `custom_net_tables.txt`, `addoninfo.txt`, `50` raw `.vpcf` KV3 files, `resource/addon_schinese.txt` + `overviews/*.txt`; `625` `XDecrypt` ciphertext stubs indexed in `decoded/encrypted_vscripts_manifest.json` and pruned along with `.vtex_c`/`.vmdl_c`/foreign localization bloat)
  - `decoded/panorama/` — All `136` compiled Panorama resources decoded to readable `.xml` (`45`), `.css` (`50`), and `.js` (`41`) with `0` decode errors
  - `decoded/maps/<map_name>/` — Decoded `CEntityLump` (`.ents.json` + `.ents.txt`), `World_t` (`.vwrld.json`), and compact `WorldNode_t` (`.vwnod.json`) across all `9` recursively unpacked nested map VPKs (`2,562` inner entries inspected, `0` unknown MurmurHash2 field keys)
  - `decoded/asset_manifest.json`, `decoded/encrypted_vscripts_manifest.json` & `decoded/unpack_summary.json` — Complete `RERL` + `KV3` dependency manifest across `525` `.vpcf_c`, `50` `.vpcf`, `15` `.vmdl_c`, `20` `.vmat_c`, and all `625` encrypted VScript module paths
- **Companion High-Level Reference**: `research/reports/07_omg_myriad_forge_3670933539_reference.md` (high-level architectural overview; this report provides the full unpacked file/map inventory, byte-level subsystem schemas, code citations, and concrete `outworld_tavern` integration blueprint).

> **Ethical & Clean-Room Note**: Of the `681` `.lua` files in `root/scripts/vscripts/`, `55` bootstrap/utility/precache/runtime files are plaintext Lua (`addon_game_mode.lua`, `addon_game_mode_client.lua`, `omg_late_join_engine_probe.lua`, `utils/*.lua`), while `626` files are `XDecrypt` ciphertext payloads loaded via `GameRules.XDecrypt` (`root/scripts/vscripts/utils/decrypt.lua`). We **do not** decrypt or circumvent `XDecrypt` protection; 100% of server/client contracts, formulas, state machines, and schemas documented below are derived cleanly from the `55` plaintext Lua modules, `681` module filenames, `34` `scripts/npc/*.txt` KV tables, `65` `custom_net_tables.txt` channels, `addon_schinese.txt` (`5,973` lines), `136` decoded Panorama `.xml/.css/.js` files, `9` decoded map entity lumps, and `610` decoded model/material/particle manifests.

---

## 1. Complete VPK & Nested-Map Inventory

### 1.1 Unpacker & Source 2 Binary Decoder Pipeline (`research/scripts/unpack_3670933539_all_vpks.py`)

Running `.venv/bin/python research/scripts/unpack_3670933539_all_vpks.py` completes in **`2.81s`** with **`0` errors**:

1. **Outer VPK Extraction (`root/`)**: Iterates `vpk.open(SOURCE_VPK)` (`research/repos/vpk`) and writes all `1,749` entries preserving directory hierarchy.
2. **Recursive Nested Map VPK Extraction (`maps_unpacked/<map>/`)**: Opens every `root/maps/*.vpk` (`9` VPKs) and extracts all `2,562` inner map entries (`world.vwrld_c`, `entities/default_ents.vents_c`, `worldnodes/node000.vwnod_c`, `world_visibility.vvis_c`, `world_physics.vhcg`, `.gnv` GridNav, `.trm` terrain mesh, `.vgrass`, `.vrman_c`, baked `.vmdl_c` tile/prop meshes, and cubemap `.vtex_c` textures).
3. **Compiled Resource Decoding (`decoded/`)**:
   - **Resource Container Parser**: Parses the Source 2 resource header (`file_size`, `header_version == 12`, `resource_version`, `block_offset`, `block_count`) and iterates 4-CC blocks (`RERL`, `DATA`, `LaCo`, `SrMa`, `MVTX`, `ASEQ`, etc.).
   - **KV3 Binary v1–v5 Decompressor**: Supports magic signatures `VKV\x03` through `KV3\x05` with uncompressed, LZ4 (`ctypes` binding to `liblz4.so.1`), and ZSTD (`ctypes` binding to `libzstd.so.1`) single-stream and two-stream (`BlockCompress` 2-bit nibble mask) codecs.
   - **Panorama `LaCo` Decompiler**: Strips the `4 + crc32 + uint16_len` Panorama wrapper header on `.vxml_c` (`LaCo` binary XML AST -> indented `.xml`), `.vcss_c` (compiled stylesheet -> formatted `.css`), and `.vjs_c` (esbuild JS bundle -> `.js`).
   - **`CEntityLump` & MurmurHash2 Field Resolver**: Decodes both modern `m_keyValues3Data` (`EntityKeyValueData_t` v1) and legacy `m_keyValuesData` streams, resolving `MurmurHash2(key, seed=0x31415926)` hashes against the `4,400+` Source 2 entity property dictionary in `research/repos/ValveResourceFormat/ValveResourceFormat/Resource/ResourceTypes/EntityLumpKnownKeys.cs` (**`0` unresolved hash keys across all `13,820` entity instances in the `9` maps**).

### 1.2 Outer VPK (`3670933539.vpk`) File Breakdown

| Extension | File Count | Uncompressed Role & Location under `research/unpacked/3670933539_omg_myriad_forge/root/` |
| :--- | ---: | :--- |
| `.lua` | `681` | `scripts/vscripts/` (`55` plaintext Lua modules + `626` `XDecrypt` server/shared modules across `addon_init.lua`, `addon_game_mode.lua`, `abilities/`, `modifiers/`, `items/`, `modules/`, `game/`, `utils/`) |
| `.vpcf_c` | `525` | `particles/` compiled Source 2 VFX (`particles/omg/native_skill_vfx/{juggernaut,marci}/`, `particles/omg/skill_craft/`, `particles/omg/crossover/`, `particles/omg/boss_*/`) |
| `.vtex_c` | `259` | `materials/` & `panorama/images/` compiled textures, ability icons, map overviews (`materials/overviews/*.vtex_c`), Tarot cards, and gem sprites |
| `.txt` | `51` | `addoninfo.txt`, `scripts/custom_net_tables.txt` (`65` tables), `scripts/soundevents/`, `resource/addon_{schinese,english,tchinese,russian}.txt`, and `34` `scripts/npc/*.txt` KV files |
| `.vpcf` | `50` | `particles/` raw uncompiled KV3 particle source definitions retained inside the VPK |
| `.vcss_c` | `50` | `panorama/layout/custom_game/**/*.vcss_c` -> decoded to `decoded/panorama/**/*.css` |
| `.vxml_c` | `45` | `panorama/layout/custom_game/**/*.vxml_c` (`custom_ui_manifest.vxml_c` + `44` HUD panels) -> decoded to `decoded/panorama/**/*.xml` |
| `.vjs_c` | `41` | `panorama/layout/custom_game/**/*.vjs_c` & `panorama/scripts/custom_game/*.vjs_c` -> decoded to `decoded/panorama/**/*.js` |
| `.vmat_c` | `20` | `materials/` compiled custom materials (`daimao`, `skill_craft_ability_bubble_visible_v003`, `skill_craft_gem_visible_v003`, `overviews/*.vmat_c`) |
| `.vmdl_c` | `15` | `models/` (`1` `elemental_weaver` toolchain probe, `10` `daimao_v006..v016.vmdl_c` companion rigs, `4` `skill_craft_*` world loot meshes) |
| `.vpk` | `9` | `maps/{sandbox,5v5new,pvp,pve,5v5new1,5v5,10v10,10v10server,omg15}.vpk` (`117.66 MiB` combined) |
| `.csv` | `3` | Data tables (`scripts/` metadata exports) |
| **Total** | **`1,749`** | **`298,909,008` bytes uncompressed** (`299,001,546` bytes outer VPK container) |

Note on `addoninfo.txt` (`root/addoninfo.txt`): declares `maps = "5v5 10v10 pve"` (`MaxPlayers = 10` on `5v5`, `20` on `10v10`, `5` on `pve`), `HeroGuidesSupported = 1`, `ForceDefaultGuide = 1`, `ShouldForceDefaultGuide = 1`, and `14` default keybindings (`AbilityDraftToggle` `Alt+D`, `SkillCraftPanel` `B`, `AttributeTalentToggle` `N`, `TarotToggle` `T`, `SkillSwapToggle` `K`, `SkillbarEditorToggle` `L`, `DarkMoonDice` `Ctrl+F5`, etc.). The remaining `6` map VPKs (`sandbox`, `pvp`, `5v5new`, `5v5new1`, `10v10server`, `omg15`) remain packaged inside `root/maps/` for dev testing, dedicated-server A/B benchmarking, and legacy modes.

### 1.3 Complete 9-Map Nested VPK Comparison (`maps_unpacked/*` & `decoded/maps/*`)

Every nested map VPK contains `1` `.vents_c`, `1` `.vwrld_c`, `1` `.vwnod_c`, `1` `.vvis_c`, `1` `.vmap_c`, `1` `.vhcg`, `1` `.trm`, `1` `.gnv`, `3` `.vrman_c`, `3` `.vtex_c` cubemaps, `1` `.vgrass` (except `sandbox`), and `45..858` baked `.vmdl_c` world/cliff/prop meshes:

| Map Name (`maps/<name>.vpk`) | VPK Bytes | Uncomp. Bytes | Files (`.vmdl_c`) | Entities | `world_bounds` (`min` -> `max`) | Towers / Trees / Spawners | Key `info_target`s, Triggers & Map-Specific Differences |
| :--- | ---: | ---: | ---: | ---: | :--- | ---: | :--- |
| **`sandbox`** | `4,336,973` | `4,333,420` | `59` (`45`) | `98` | `[-7168, -8192, 0]` -> `[7168, 7168, 256]` | `0` / `0` / `0` | Flat zero-lane boss & VFX testbed (`0` trees, `0` shops, `0` triggers, no `.vgrass`). Contains `11` `info_target`s for the Swordmaster boss ritual: `sandbox_swordmaster_center` `(0,0,128)`, `swordmaster_ritual_sword_anchor` `(0,520,128)`, `sandbox_swordmaster_boss_spawn`, `sandbox_swordmaster_edge_north/south/east/west`, and `sandbox_swordmaster_player_start_1..5`. |
| **`5v5new`** | `13,174,883` | `13,163,897` | `202` (`187`) | `1,477` | `[-7680, -10176, 0]` -> `[8960, 7744, 512]` | `10` / `997` / `4` | Early compact **2-lane** (`mid` + `bot`) PvP arena: `2` `npc_dota_fort`, `4` `npc_dota_barracks`, `10` `npc_dota_tower` (`tower1/2/3_mid`, `tower1/2_bot` per team — no top lane), `2` `dota_item_rune_spawner`, `4` `npc_dota_neutral_spawner`, `2` shops, `[PR#]boss_spawn_cube` at `(1536, -1536, 0)`. |
| **`pve`** | `13,235,959` | `13,224,642` | `209` (`194`) | `1,507` | `[-7680, -10176, 0]` -> `[8960, 7744, 512]` | `10` / `997` / `4` | Published **5-player Co-op PvE** map (`MaxPlayers = 5` in `addoninfo.txt`). Shares the compact 2-lane geometry of `5v5new` + extra `dota_world_particle_system` (`140` vs `117`), `prop_dynamic_clientside` (`52`), and `[PR#]boss_spawn_cube` encounter staging. Overview material (`materials/overviews/pve.vmat_c`) points to `5v5new_tga_4f8d2eb7.vtex`. |
| **`pvp`** | `13,233,938` | `13,222,576` | `210` (`195`) | `1,557` | `[-7680, -10176, 0]` -> `[8960, 7744, 512]` | `10` / `997` / `4` | Internal PvP variant of the compact 2-lane layout (`155` `dota_world_particle_system`, `60` `ambient_creatures`, `[PR#]boss_spawn_cube`). |
| **`5v5new1`** | `13,525,138` | `13,511,989` | `235` (`220`) | `1,456` | `[-8192, -10688, 0]` -> `[9472, 8000, 512]` | `10` / `989` / `4` | Expanded-margin 2-lane transitional map (`+512` border padding). Introduces **one-way portal pairs**: `goodportal_oneway_in` (`trigger_multiple`) -> `goodportal_oneway_out` (`info_target`) and `badportal_oneway_in` -> `badportal_oneway_out`, alongside `[PR#]boss_spawn_cube`. |
| **`omg15`** | `19,221,992` | `19,170,083` | `873` (`858`) | `2,410` | `[-11264, -12224, 0]` -> `[11264, 11328, 512]` | `12` / `1,304` / `8` | Large **Colosseum / Multi-Boss Prototype** (`858` baked `.vmdl_c` chunks, `455` `prop_dynamic_clientside`, `12` towers, `8` neutral spawners, `4` shops, `3` `npc_dota_fort` incl. neutral objective). Unique targets: `money_tree1`, `boss_spawn_roshan`, and `boss_spawn_cube`. |
| **`5v5`** | `13,641,415` | `13,627,299` | `258` (`243`) | `1,448` | `[-11264, -10176, 0]` -> `[8960, 11328, 512]` | `10` / `1,013` / `4` | Published **5v5 Production Map**. Extends the NW quadrant (`x: -11264..-7680, y: 7744..11328`) to embed three dedicated sub-arenas inside the same world: **(1) NW Courier Skill-Draft Amphitheater**, **(2) Swordmaster Ritual Arena** (`pvp_swordmaster_*`), and **(3) Blue Ogre Painting Stage** (`BlueOgrePainting`), plus `4` neutral camp spawn-blocker triggers (`omg_neutral_block_01..04`). |
| **`10v10`** | `13,643,222` | `13,629,076` | `258` (`243`) | `1,448` | `[-11264, -10176, 0]` -> `[8960, 11328, 512]` | `10` / `1,013` / `4` | Published **10v10 Production Map** (`20` players). Identical `1,448`-entity topology to `5v5` (`53` `info_target`s, `5` `trigger_multiple`s, `10` towers, `4` barracks, NW Courier Draft Island + Swordmaster + Blue Ogre arenas); uses `on_demand_heroes` async precache policy in `precache_policy.lua`. |
| **`10v10server`** | `13,647,912` | `13,633,648` | `258` (`243`) | `1,448` | `[-11264, -10176, 0]` -> `[8960, 11328, 512]` | `10` / `1,013` / `4` | **Dedicated-Server Precache Benchmark Clone** of `10v10`. Identical `1,448` entities, but `root/scripts/vscripts/utils/precache_policy.lua` explicitly checks `mapName == "10v10server"` and switches from `"on_demand_heroes"` to `"legacy_tables"` synchronous boot precache for live A/B memory/hitch testing! |

#### Production NW Sub-Arena Coordinates (`decoded/maps/5v5/maps__5v5__entities__default_ents.ents.json`)

In `5v5`, `10v10`, and `10v10server`, the `53` `info_target` entities and `5` `trigger_multiple` volumes partition the NW island off-lane from the main 2-lane battlefield:

- **Physical Courier Skill-Draft Amphitheater**:
  - Center & Camera: `skill_pool` at `(-9907.508, 9912.690, 256.0)` and `pvp_courier_draft_camera` at `(-9907.508, 10772.690, 256.0)`
  - `10` Radial Courier Spawn Anchors (`pvp_courier_draft_spawn_01..10`): Arranged in a symmetric decagon of radius `~920` HU around `skill_pool` — e.g., `spawn_01` `(-9907.508, 10832.690, 256.0)`, `spawn_02` `(-9366.745, 10656.988, 256.0)`, `spawn_03` `(-9032.536, 10196.985, 256.0)` ... `spawn_10` `(-10448.271, 10656.988, 256.0)`
  - `36` Skill Pedestal Pickup Anchors (`pvp_courier_draft_pickup_01..36`): Concentric rings inside the amphitheater where world ability bubbles spawn during the physical courier contest
- **Swordmaster Ritual Arena (`pvp_swordmaster_*`)**: `pvp_swordmaster_center`, `pvp_swordmaster_boss_spawn`, `pvp_swordmaster_ritual_sword_anchor`, `pvp_swordmaster_edge_{north,south,east,west}`, `pvp_swordmaster_player_start_1..5`
- **Blue Ogre Painting Stage**: `BlueOgrePainting` `info_target` + world UI anchor (`blue_ogre_painting_world` NetTable)
- **Neutral Camp Blocker Triggers**: `omg_neutral_block_01..04` (`trigger_multiple`) + central `[PR#]boss_spawn_cube`

---

## 2. OMG Ability Draft Core Engine

### 2.1 Mode-Specific Hero Pools (`herolist.txt`, `herolist_pve.txt`, `herolist_pvp.txt`)

`root/scripts/npc/` ships three distinct hero whitelist files (`126` hero keys each), while `root/scripts/vscripts/utils/full_hero_precache_manifest.lua` lists `127` `npc_dota_hero_*` entries (adding `npc_dota_hero_largo`):

| File Path | Enabled (`"1"`) | Disabled (`"0"` / `0`) | Engineering Reason for Exclusions |
| :--- | ---: | :--- | :--- |
| `root/scripts/npc/herolist.txt` | **`125`** | `npc_dota_hero_kez` | `kez` weapon-stance sub-ability swap conflicts with generic 6-slot OMG skillbar |
| `root/scripts/npc/herolist_pve.txt` | **`122`** | `kez`, `invoker`, `phantom_lancer`, `monkey_king` | Prevents illusion/clone entity spam (`PL` Juxtapose, `MK` Wukong's Command soldiers) and hardcoded 10-spell `invoker` invoke slots in 5-player wave/boss PvE |
| `root/scripts/npc/herolist_pvp.txt` | **`120`** | `kez`, `invoker`, `phantom_lancer`, `monkey_king`, **`dazzle`**, **`meepo`** | Additionally bans `meepo` (Divided We Stand multi-hero item/draft edge cases) and `dazzle` (Nothl Projection soul-clone state desync in 10v10 PvP), even though dedicated server fallback modules (`meepocloneinheritance.lua`, `dazzleprojectioninheritance.lua`) exist for random/mutation edge cases |

### 2.2 Three Draft Modes End-to-End (`pvp_draft`, `pvp_courier_draft`)

OMG: Myriad Forge implements **three distinct Ability Draft frontends** controlled by `pvp_setup_vote` (`gameplay_modules`) and backed by NetTables `pvp_draft_shared`, `pvp_draft_private`, `pvp_draft_hero_info`, `pvp_courier_draft`, and `pvp_courier_draft_private`.

#### Mode A — Classic Seat/Lane Snake Turn Draft (`decoded/panorama/layout/custom_game/pvp_draft/script.js`, component `Fe`)

- **Board Layout**: Renders a **12-Hero Card Grid** per draft lane (`localLane.heroCards`, up to `12` hero cards, each displaying the hero portrait, primary attribute badge, innate icon, and `4` draftable abilities: `3` normal + `1` ultimate), flanked by `radiantIds` and `direIds` player seats (`1` hero model slot + `6` drafted ability slots per player).
- **Turn Queue & Bank Timer**: Driven by `pvp_draft_shared.state` (`turnOrder`, `activePlayerId`, `roundNumber`, `turnEndTime`, `bankTimeRemaining`).
- **Pre-Marking (`Alt`-Click)**: Players `Alt`-click any hero model or ability card to send:
  ```js
  GameEvents.SendCustomGameEventToServer("ui_pvp_draft_toggle_marker", {
      kind: "model" | "ability",
      targetKey: heroNameOrAbilityName
  });
  ```
  Team markers render live badges on cards so allies coordinate builds without colliding.
- **Draft Pick Execution**: Clicking an unpicked model or ability during a player's active turn sends:
  ```js
  GameEvents.SendCustomGameEventToServer("ui_pvp_draft_pick", {
      kind: "model" | "ability",
      heroName: card.heroName,      // when kind === "model"
      abilityName: slot.abilityName // when kind === "ability"
  });
  ```
- **Rich Chassis Popover (`PvpDraftHeroInfoPopover`)**: Hovering a hero model reads `CustomNetTables.GetTableValue("pvp_draft_hero_info", heroName)` and displays exact base chassis stats critical to OMG builds: Base Attack Time (`bat`), Attack Point / Backswing (`attackPoint`, `attackBackswing`), Attack Range & Projectile Speed, Turn Rate, Movement Speed, Hull Radius, Lv1 STR/AGI/INT + per-level gains, Innate ability, and all 4 Talent rows (Lv 10/15/20/25).

#### Mode B — Independent Simultaneous Draft (`decoded/panorama/layout/custom_game/pvp_draft/script.js`, component `Qe`)

When `shared.mode === "independent"`, all players draft simultaneously from private non-overlapping team pools stored in `pvp_draft_private[playerId]`:
1. **3 Featured Hero+Skill Bundles (`featured`)**: Full hero chassis paired with their canonical kit.
2. **6 Standalone Hero Chassis Options (`modelPool`)**: Refreshable via `GameEvents.SendCustomGameEventToServer("ui_pvp_draft_refresh_models", {})` (tracks remaining `modelRefreshCount`).
3. **25 Standalone Random Ability Cards (`abilityPool`)**: Non-overlapping across teammates so allies never roll duplicate conflicting ultimates; refreshable via `GameEvents.SendCustomGameEventToServer("ui_pvp_draft_refresh_abilities", {})`.
4. **Special Slot Hooks**:
   - When the **Blue Ogre Painting** module is enabled, `1` slot is pre-locked to `omg_blue_ogre_blank_canvas` (`root/scripts/npc/blue_ogre_painting_abilities.txt`), which players later paint into a real ability icon!
   - When **Courier Follow-up Contest** (`courierFollowupPicks > 0`) is enabled, players pick `5` skills in UI (`ui_pvp_draft_ready`) and contest their `6th` slot physically in the NW Amphitheater.

#### Mode C — Physical NW Amphitheater Courier Skill Contest (`decoded/panorama/layout/custom_game/pvp_courier_draft/script.js`)

- **State Machine (`pvp_courier_draft.state.phase`)**:
  `world_loading` -> `courier_ready` -> `contest_active` -> `fallback_fill` -> `applying` -> `review`
- **Courier Unit & Movement Ability (`root/scripts/npc/skill_shape_courier_units.txt` & `npc_abilities_custom.txt`)**:
  Each player controls a draft courier equipped with `hidden_skill_shape_courier_move`:
  ```kv
  "hidden_skill_shape_courier_move"
  {
      "BaseClass"             "ability_lua"
      "ScriptFile"            "abilities/skill_shape_courier_move"
      "AbilityBehavior"       "DOTA_ABILITY_BEHAVIOR_POINT | DOTA_ABILITY_BEHAVIOR_IMMEDIATE | DOTA_ABILITY_BEHAVIOR_IGNORE_BACKSWING"
      "AbilityCastRange"      "25000"
      "AbilityCastPoint"      "0.0"
      "AbilityCooldown"       "0.03"
  }
  ```
- **Pedestal Contest & Drop**: `36` world ability bubbles spawn at `pvp_courier_draft_pickup_01..36`. Walking onto a pedestal claims the skill into the player's draft bar; clicking an unwanted claimed slot fires `GameEvents.SendCustomGameEventToServer("ui_pvp_courier_draft_drop_skill", { slotIndex })`, ejecting the bubble back onto the arena floor for others to grab!
- **60 Hz Screen-Space World Overlay**: `pvp_courier_draft/script.js` runs `$.Schedule(1/60, tick)` projecting `Game.WorldToScreenX/Y` with exponential position smoothing (`lerp = 0.35`) to draw floating ability icons over every world bubble and a 6-slot progress bar above every player's courier. Disconnected players receive automated proxy picks during `fallback_fill`.

### 2.3 Server Loadout Application, Linked Sub-Abilities, Clones & Runtime Swaps

Inspecting the server module layout under `root/scripts/vscripts/modules/` and `utils/` reveals how OMG handles Dota 2's notoriously brittle multi-ability and clone edge cases:

1. **Loadout & Sub-Ability Grant Pipeline**:
   - `draftloadoutapplier.lua` strips default hero abilities (`RemoveAbility`), adds the `6` drafted mains (`AddAbility`), applies innate abilities, and sets initial hidden/activated flags.
   - `pvplinkedabilitygrantservice.lua`, `skilllinkage.lua`, and `childskilldistributor.lua` automatically attach required companion/sub-abilities (e.g., `shadow_demon_shadow_poison_release`, `phoenix_launch_fire_spirit`, `ancient_apparition_ice_blast_release`, `kunkka_return`, `bane_nightmare_end`, `rubick_telekinesis_land`, `elder_titan_return_spirit`, `puck_ethereal_jaunt`) in hidden overflow slots (`>= 6`) so `SwapAbilities` works seamlessly on any chassis.
   - `facetchildupgrade.lua` & `innate_dependent_upgrade_config.lua` level hidden innates or facet-linked helper abilities synchronously whenever their parent drafted spell levels up, preventing `0`-damage spells when a hero drafts an ability that normally reads values from its original owner's innate!
2. **Clone, Double & Illusion Skill Inheritance**:
   Five dedicated server modules synchronize drafted skills, Scepter/Shard states, Attribute Talents, and Skill-Craft gems onto non-primary hero entities:
   - `cloneinheritance.lua` (generic summon-hero clones & Monkey King soldiers)
   - `tempestdoubleinheritance.lua` (Arc Warden Tempest Double)
   - `meepocloneinheritance.lua` (Meepo clones)
   - `dazzleprojectioninheritance.lua` (Dazzle Nothl Projection soul)
   - `illusioninheritance.lua` (Manta / Rune / spell illusions)
3. **24-Slot Skillbar Reordering, Custom Overflow Hotkeys & HotS Talents (`decoded/panorama/layout/custom_game/skillbar_editor/script.js`)**:
   - Reads `CustomNetTables.GetTableValue("skillbar_bindings", String(playerId))` supporting up to **`24` ability slots**.
   - Dragging slots `0..5` reorders the main HUD bar via `SwapAbilities` (`GameEvents.SendCustomGameEventToServer("ui_skillbar_apply", { order })`).
   - Slots `6..23` (companion skills, passives, extra drafted skills) can be bound directly to custom keyboard keys (`Z, X, C, V, B, N, M, G, H, J, K, L`) on the client via `Game.CreateCustomKeyBind(key, cmdName)` -> `Abilities.ExecuteAbility(abilityEntIndex, heroEntIndex, false)` and persisted via `ui_skillbar_bind_overflow_key`. Any slot with a bound overflow key is locked against server `SwapAbilities` shuffling so keybinds never drift mid-fight!
   - Also renders the **HotS Talent Upgrade** drawer (`hots_talent_upgrade` NetTable, **`74` talents** gated at hero levels `1 / 4 / 7 / 13 / 16 / 20`, selected via `ui_hots_talent_pick`).
4. **Multi-Form Ability Variants (`decoded/panorama/layout/custom_game/pvp_ability_variants/script.js`)**:
   - Injects a floating `↔` button onto native `DOTAAbilityPanel` slots and intercepts right-click (`panel.SetPanelEvent("oncontextmenu", ...)` -> `ui_pvp_ability_variant_cycle`) to hot-swap curated OMG multi-form wrappers defined in `root/scripts/npc/npc_abilities_custom.txt`:
     - `omg_morphling_attribute_shift` (single-slot AGI/STR shift toggle instead of eating 2 slots)
     - `omg_ogre_magi_multicast_4` <-> `omg_ogre_magi_multicast_8`
     - `omg_tinker_rearm_manual` <-> `omg_tinker_rearm_auto`
     - `utils/alternate_cast.lua` (`omg_alt_cast_state_*` modifier stack protocol syncing autocast/alt-cast toggles across server & client Lua).
5. **Mid-Game Shop Skill Swap (`decoded/panorama/layout/custom_game/skill_swap/script.js`)**:
   - Requires standing in shop range: checks `Entities.IsInRangeOfShop(hero, shopType, true)` across shop masks `[0, 1, 2, 4, 5]`.
   - Swap charges accrue automatically by hero level: **Lv 15 (`+1`), Lv 20 (`+1`), Lv 25 (`+2`), Lv 30 (`+3`)** (plus shop tokens).
   - Supports swapping either **Innate** or **Normal/Ultimate** slots (`ui_skill_swap_open`, `ui_skill_swap_reroll`, `ui_skill_swap_apply`, `ui_skill_swap_cancel`) while preserving ability levels and transferring compatible Skill-Craft sockets.
6. **Attribute Talents (`decoded/panorama/layout/custom_game/attribute_talent/script.js`) — *属性天命 · 三才万象***:
   - Full `1,600 × 900` pan/zoom constellation canvas backed by `sandbox_attribute_talent` (`catalog_core`, `catalog_strength`, `catalog_agility`, `catalog_intelligence`).
   - **`103` total nodes** starting from `4` origin roots (`core`, `str`, `agi`, `int`), `30` maximum talent points, `1` full-tree reset per match (`ui_attribute_talent_reset`), and custom keystone abilities such as `attribute_talent_psionic_strike` (`root/scripts/npc/npc_abilities_custom.txt`).
7. **Skill Facet Restoration (`decoded/panorama/layout/custom_game/skill_facets/script.js`)**:
   - In standard Dota 2 Ability Draft, drafting an ability whose sub-mechanic depends on a specific Hero Facet fails when your chassis is a different hero.
   - OMG embeds a `61`-ability facet catalog (`fe` in `skill_facets/script.js`), stamps a teal-gold `◆` `.SkillFacetBadge` on those ability icons, and places a minimap-anchored `SkillFacetActivateButton` (`ui_skill_facet_activate`) that applies `modifier_skill_facet_restoration` (`skill_facet_activation` NetTable) to turn on the missing facet mechanic on any hero model!

### 2.4 On-Demand Async Hero Precache Queue (`root/scripts/vscripts/utils/hero_precache.lua`)

Precaching all `127` Dota heroes synchronously on boot overflows client memory and stalls map loading, while skipping hero precache causes invisible projectiles/models and server hitching when unpicked heroes' spells are cast. OMG solves this with `HeroPrecacheRuntime` (`utils/hero_precache.lua` + `utils/full_hero_precache_manifest.lua` mapping **`1,115` abilities -> owning `npc_dota_hero_*`**):

```lua
-- Excerpt: root/scripts/vscripts/utils/hero_precache.lua
local DEFAULT_MAX_CONCURRENT = 2
local DEFAULT_SINGLE_TIMEOUT = 15.0
local DEFAULT_QUEUE_TIMEOUT  = 90.0
local DEFAULT_RETRY_BACKOFF  = 5.0

-- Deduplicates concurrent requests per heroName, runs at most 2 PrecacheUnitByNameAsync
-- jobs in flight simultaneously, enforces 15s watchdog + 5s retry backoff, and notifies
-- all registered waiter callbacks once the owning hero's model/particles/sounds finish loading.
PrecacheUnitByNameAsync(heroName, function()
    entry.status = "done"
    finishEntry(self, entry, true, nil)
end, playerId)
```

---

## 3. Myriad Forge Skill-Craft (`skill_shape_gems`, `skill_shape_qte`, `skill_craft_loot`)

Skill-Craft (*万象熔炉 · 技能塑形*) is the signature build-crafting engine of `3670933539`: **any drafted native or custom spell** can be socketed with **1 Shape Gem (`塑形宝珠`) + 3 Modifier/Prism Gems (`棱镜 / 铭刻宝珠`)** to dynamically mutate its geometry, cast behavior, triggers, projectiles, damage formula, or companion links.

### 3.1 Semantic Tag Matrix & Socket Compatibility (`decoded/panorama/layout/custom_game/skill_shape_gems/script.js`)

Every ability entry in `CustomNetTables.GetTableValue("skill_shape_gems", String(playerId)).abilities[abilityName]` carries:
- **Socket Topology**: `shapeSlotCount = 1`, `modifierSlotCount = 3` (supports **empty-slot pre-placement** via `emptyPlacements` before an ability is even drafted or swapped into that slot!).
- **30 Semantic Ability Tags**:
  - *Cast & Targeting*: `active`, `passive`, `no-target`, `unit-target`, `point`, `channel`, `toggle`
  - *Geometry & Delivery*: `aoe`, `projectile`, `mobility`, `aura`, `summon`, `illusion`
  - *Mechanics*: `control`, `crit`, `duration`, `stack`, `charge`, `heal`, `shield`
  - *Damage & Elements*: `physical`, `magical`, `pure`, `fire`, `ice`, `lightning`, `poison`, `earth`, `light`, `void`
- **5 Trigger Hooks (`supportedModifierTriggers`)**: `on_cast`, `on_hit`, `on_delay_end`, `on_tick`, `on_end`.

### 3.2 Complete Catalog of All 52 Skill-Craft Gems (`23` Shape Gems + `29+` Modifier/Prism Gems)

#### A. 23 Shape Gems (`塑形宝珠` — `1` per skill, mutates spell delivery/geometry)

| Shape Gem ID | Chinese Name | Delivery / Geometry Mutation on Socketed Spell | Special Mechanics |
| :--- | :--- | :--- | :--- |
| `diffusion` | 扩散 | Expands AoE radius & converts single-point impacts into radial shockwaves | Scales AoE KVs dynamically |
| `boomerang` | 回旋 | Linear projectiles/waves reverse at max range and return to caster | Double-hit window on return path |
| `orbit` | 环绕 | Spawns persistent orbital instances revolving around the caster | Continuous contact ticks |
| `scatter` | 散射 | Fires multi-angle fan/cone copies (`+N` projectiles/lines) | Fractional per-ray damage |
| `chain` | 弹射 | Bounces unit-targeted or projectile spells between nearby enemies | Decay/growth per bounce |
| `echo` | 回响 | Re-casts the spell automatically after a short echo delay | Zero mana cost on echo |
| `delayed_fuse` | 延时引信 | Plants a ticking rune before detonating for amplified AoE & damage | Enables `on_delay_end` triggers |
| `seal` | 封印法阵 | Inscribes a ground sigil that arms and triggers when enemies step inside | Zone control conversion |
| `refraction` | 折射 | Splits impact vectors outward toward secondary targets on hit | Geometry deflection |
| `mirror_mapping` | 镜像映射 | Mirrors point/vector casts symmetrically across the caster's axis or twin clone | Dual-zone coverage |
| `ember` | 余烬 | Leaves burning ember zones at cast/impact locations | **Embeds 2nd Linked Skill** (`point+aoe`) |
| `star_link` | 星链 | Tethers hit targets together, sharing a portion of spell damage/control | Multi-target link |
| `warp_anchor` | 折跃锚点 | Drops a spatial anchor; recasting/expiring warps caster or pulls enemies | Mobility + combo setup |
| `burning_brand` | 烙印 | Brands hit enemies; brand detonation triggers secondary burst | **Embeds 2nd Linked Skill** (`point+aoe`) |
| `falling_star` | 坠星 | Calls down delayed celestial strikes onto marked impact coordinates | **Embeds 2nd Linked Skill** (`point+aoe` / `point+control`) |
| `spirit_bridge` | 灵桥 | Connects caster and target/ally with an energy beam affecting units crossing it | Line beam geometry |
| `lightning_conduit` | 雷导 | Turns hit targets into conduits that arc spells toward nearby enemies | **Embeds 2nd Linked Skill** (`point+projectile` / `point+aoe`) |
| `automation` | 自动施放 | Converts an active spell into a periodic zero-input auto-cast trigger | Ideal for passive/proc builds |
| `perfect_timing` | 完美时机 | Triggers an interactive radial QTE ring on cast for massive amplification | Opens `skill_shape_qte` HUD (`72`-tick ring) |
| `projectile_split` | 飞弹分裂 | Grants mid-flight active recast `hidden_skill_shape_projectile_split_recast` | Splits live projectile on demand! |
| `projectile_deflection` | 飞弹偏转 | Grants mid-flight active recast `hidden_skill_shape_projectile_deflection_recast` | Redirects live projectile toward cursor! |
| `phantom_casting` | 幻影施法 | Spawns an untargetable phantom at target/origin to execute the cast/channel | Safe remote channeling (`mobility`/channel synergy) |
| `courier_proxy` | 信使替身 | Summons the **Daimao (`呆毛`) Companion** (`npc_dota_skill_shape_courier_proxy`) to wield & auto-cast the skill (plus up to 5 world-looted skills!) | Bridges Skill-Craft into §6 Daimao system |

#### B. 29+ Prism & Modifier Gems (`棱镜 / 铭刻宝珠` — up to `3` per skill)

- **5 Core Prisms**: `chaos_prism` (random high-variance multiplier roll), `arcane_prism` (spell amp / mana conversion), `gold_prism` (gold-on-hit / wealth scaling), `focus_prism` (condenses AoE for single-target boss burst), `wide_prism` (widens AoE at slight base cost).
- **22 Conditional & Mechanical Modifiers**: `execution_gem` (low-HP cull bonus), `overload_gem` (high mana cost -> massive amp), `stack_doubling_gem` (2x modifier stacks per proc), `charge_doubling_gem` (2x ability charges via KV charge override), `duration_extension_gem`, `swift_chant_gem` (cast-point & channel haste), `blood_sacrifice_gem` (HP cost cast), `equilibrium_gem`, `frost_trace_gem`, `lucky_gem` (proc chance roll), `elemental_exposure_gem`, `armor_break_buildup_gem`, `ambush_stun_gem` (first-hit stun from fog/unseen), `resistance_flip_gem`, `affix_theft_gem` (steals monster/hero buffs), `longshot_gem` (distance-scaled damage), `close_quarters_gem` (point-blank amp), `lone_enemy_gem` (isolated duel bonus), `pack_hunt_gem` (ally proximity bonus), `trace_gem`, `first_touch_gem` (opening hit burst), `delayed_charge_gem`, `summon_guard_gem`, `passive_relay_gem`.
- **2 Infinite-Scaling Chronicle Gems**:
  - `tempered_record_gem` (*百炼*): Permanently scales gem potency with cumulative `effective_hits`.
  - `damage_record_gem` (*血书*): Permanently scales gem potency with cumulative `normalized_damage` dealt.

### 3.3 Cross-Ability Embedding, Mid-Flight Recasts & Radial QTE (`skill_shape_qte`)

1. **Cross-Ability Embedding (`Ze` compatibility matrix in `skill_shape_gems/script.js`)**:
   When a player sockets `ember`, `burning_brand`, `falling_star`, or `lightning_conduit` into Skill A, a **secondary Linked Ability slot** appears inside the Shape card (`GameEvents.SendCustomGameEventToServer("ui_skill_shape_link_ability", { abilityName, linkedAbilityName })`). Any drafted active skill matching the required tag filter (`point+aoe`, `point+control`, or `point+projectile`) can be embedded so Skill A's marks/embers/conduits automatically cast Skill B on hit!
2. **Mid-Flight Projectile Recasts (`root/scripts/npc/npc_abilities_custom.txt`)**:
   `hidden_skill_shape_projectile_split_recast` (`IMMEDIATE | NO_TARGET | IGNORE_PSEUDO_QUEUE`) and `hidden_skill_shape_projectile_deflection_recast` (`IMMEDIATE | POINT`) temporarily swap onto the caster's slot while a tracked projectile is airborne, letting the player press the hotkey a second time to fork or vector-steer any drafted linear projectile!
3. **72-Tick Radial QTE (`decoded/panorama/layout/custom_game/skill_shape_qte/script.js`)**:
   Equipping `perfect_timing` activates a `0.016s` (`~60 FPS`) Panorama ring renderer (`72` radial tick panels at `r = 104px`) tracking `startTime -> endTime`. Pressing the key when the sweep needle crosses `[targetAngle - perfectWidth/2, targetAngle + perfectWidth/2]` fires `ui_skill_shape_qte_attempt` for a **Perfect** tier spell-amp burst (`normalWidth` yields a smaller tier bonus).

### 3.4 Combat Growth, Stat Reroll, Run-Binding & Refractive World Loot Bubbles

- **Live Combat Growth**: Socketed gems level up during combat (`growth: { rank, maxRank, metric: "effective_hits" | "normalized_damage", progress, nextThreshold }`).
- **4-Second Armed Stat Reroll**: Double-clicking a gem's rolled affix line arms a `4.0s` confirmation state and sends `ui_skill_shape_gem_reroll_stat { gemUid, statIndex }`.
- **Nonce-Guarded Permanent Run Lock**: High-tier upgrades bind a gem permanently to an ability for the remainder of the match (`run_locked = true`) via a two-step nonce handshake (`ui_skill_shape_gem_confirm_bind { gemUid, abilityName, confirmNonce }`).
- **Drag-to-World Loot Sharing (`skill_craft_loot` NetTable + `omg_world_pickup_units.txt`)**:
  Dragging any gem or unequipped ability card outside the Forge window for `>= 0.25s` drops it physically into the map as `npc_omg_world_pickup` (`HullRadius = 24`, `UNSELECTABLE | NO_HEALTHBAR`, `StatusHealth = 1`) using `4` custom models in `root/models/props/skill_craft_loot/`:
  - `skill_craft_ability_bubble.vmdl_c` (`23,872` B -> `skill_craft_ability_bubble_visible_v003.vmat`)
  - `skill_craft_shape_gem.vmdl_c` (`50,300` B -> `skill_craft_gem_visible_v003.vmat`)
  - `skill_craft_modifier_gem.vmdl_c` (`64,000` B -> `skill_craft_gem_visible_v003.vmat`)
  - `skill_craft_modifier_gem_lozenge_v004.vmdl_c` (`6,396` B)
  Teammates see a refractive glass bubble floating in 3D space with the ability/gem icon inside and can walk over it (or send their Daimao companion!) to pick it up.

---

## 4. Tarot Card Draw & Chemical Rage Infusion

### 4.1 Tarot Card Draw Engine (`decoded/panorama/layout/custom_game/tarot/script.js`)

Tarot (*命运塔罗*) is a stochastic live KV-rewriting system backed by NetTables `tarot_state` and `dynamic_kv_target_state`.

- **Charge Economy**:
  - Hero Kill: **`+2` charges** | Hero Assist: **`+1` charge** | Shop consumable `item_omg_tarot_charge_token` (`5,000` gold in `root/scripts/npc/npc_items_custom.txt`): **`+6` charges**
  - Cost per Draw: **`6` charges** | Maximum Cap: **`66` charges** (`11` stored draws)
- **4-Stage Draw State Machine**:
  `inactive` -> `card` (3 facedown Major Arcana cards dealt, Upright or Reversed) -> `applying` (target ability + KV entry rewrite animation) -> `result` (before -> after delta summary).
- **Concurrency Lock & Receipt Protocol (`tarot_error_busy`)**:
  Because both **Tarot** and **Dark Moon Dice** (`Ctrl+F5`, `numeric_rewrite`) mutate the same server-side per-player dynamic KV table (`dynamic_kv_target_state`), the server serializes mutations via `modules/numericrewriteinteractionlock.lua`.
  - Every UI action (`open`, `draw`, `reveal`, `continue`, `close`) sends a monotonically increasing client `requestId`:
    ```js
    GameEvents.SendCustomGameEventToServer("ui_tarot_action", {
        action: "draw" | "reveal" | "continue" | "close",
        cardIndex: idx,
        continuous: isContinuousMode,
        requestId: ++seq
    });
    ```
  - Server replies in `tarot_state[playerId].lastReceipt` with `status: "accepted" | "synced" | "stopped"` or structured rejection codes: `tarot_error_busy`, `tarot_error_paused`, `tarot_error_applying`, `tarot_error_unavailable`, `tarot_error_refresh_failed`, `tarot_error_insufficient`, `tarot_error_stale`, `tarot_error_expired`.
  - **Auto-Retry on `busy`**: When `blockReason === "busy"` (e.g., Dark Moon Dice rewrite in flight), `tarot/script.js` schedules an automatic `0.5s` retry timer (`$.Schedule(0.5, ...)`), enforces a `mouseUp` latch (`g.current`) so held clicks cannot double-spend charges, supports `revealOnHover` sweep-flipping, and implements **Continuous Draw** (`连续占卜`) — which auto-flips and chains `6`-charge draws until charges `< 6` or the player closes the modal (which immediately fires `action: "close"` to halt server auto-chain).

### 4.2 Semantic Polarity Stat-Rewrite Math & Multi-Source Breakdown

Blindly multiplying all SpecialValues by `1.3x` in Dota 2 breaks abilities where *smaller* numbers are stronger (cooldowns, cast delays, tick intervals, mana cost, self-damage). OMG solves this via `semanticDescriptor.benefitPolarity` inside `dynamic_kv_target_state`:

| `benefitPolarity` | Examples of Ability SpecialValues | Upright / Buff Tarot Roll | Reversed / Penalty Roll | UI Color Class |
| :--- | :--- | :--- | :--- | :--- |
| `"higher_better"` | `damage`, `radius`, `stun_duration`, `max_charges`, `bonus_attack_speed` | Increases value (`+Δ`) | Decreases value (`-Δ`) | `.benefit` (green/gold) when `+Δ`, `.cost` (crimson) when `-Δ` |
| `"lower_better"` | `AbilityCooldown`, `AbilityManaCost`, `tick_interval`, `delay`, `self_damage_pct` | **Decreases** value (`-Δ`, clamped above floor) | Increases value (`+Δ`) | `.benefit` when `-Δ`, `.cost` when `+Δ` |
| `"contextual"` | `push_length`, `turn_rate_pct`, `projectile_speed` | Bidirectional roll | Bidirectional roll | `.uncertain` (violet/amber) |

Hovering any rewritten ability opens `#TarotAbilityTooltip`, which decomposes every SpecialValue across all **6 additive/multiplicative rewrite layers**:
$$\text{CurrentKV} = \text{Baseline} + \Delta_{\text{Dice}} + \Delta_{\text{Tarot}} + \Delta_{\text{SkillCraft}} + \Delta_{\text{SkillQuest}} + \Delta_{\text{Elemental}}$$

### 4.3 Chemical Rage Infusion (`decoded/panorama/layout/custom_game/chemical_rage_infusion/script.js`)

- **Trigger Ability**: `omg_chemical_rage_infusion` (`root/scripts/npc/npc_abilities_custom.txt` — `IMMEDIATE | NO_TARGET | NOT_LEARNABLE`, `0.5s` cooldown, granted via Alchemist/mutation/shop).
- **3-Column Permanent Item-to-Hero Fusion UI**:
  Reads `CustomNetTables.GetTableValue("chemical_rage_infusion", String(playerId))` (`items`, `heroes`, `infusions`) and presents:
  1. **Column 1 (`items`)**: Eligible real items currently in the caster's inventory/backpack (identified by live `itemEntIndex`).
  2. **Column 2 (`heroes`)**: Allied hero targets (self or teammates, identified by `targetEntIndex`, showing existing infused slots).
  3. **Column 3 (`infusions`)**: Preview of permanent passive stat/modifier transfer -> clicking **Infuse** sends:
     ```js
     GameEvents.SendCustomGameEventToServer("ui_chemical_rage_infusion_apply", {
         itemEntIndex: selectedItemEntIndex,
         targetEntIndex: selectedHeroEntIndex
     });
     ```
  The server destroys the physical item, frees the inventory slot, and permanently attaches its passive intrinsic modifier onto the target hero (tracked visually on the buff bar via `modifier_chemical_rage_infusion_display`, similar to Aghanim's Blessing / Moon Shard consumption generalized to items!).

---

## 5. Crossover & Boss Encounter Systems + Zero-Missing-Asset Precache Triad

### 5.1 82 LoL / HotS Crossover Abilities Across 6 KV Batches (`root/scripts/npc/crossover_*`)

`root/scripts/npc/` defines **`82` full Crossover spells** imported from *League of Legends*, *Heroes of the Storm*, and *Overwatch* into the OMG draft pool, backed by `crossover_skill_runtime` and `crossover_protection` NetTables:

| KV File under `root/scripts/npc/` | Count | Representative Abilities & Custom Source 2 Mechanics |
| :--- | ---: | :--- |
| `crossover_batch_01_abilities.txt` | `51` | Broad roster of LoL/HotS nukes, skillshots, dashes, shields, and ultimates integrated into normal/ultimate OMG draft pools |
| `crossover_passive_batch_02_abilities.txt` | `8` | Innate passives (`AbilityIsInnate = "1"`): `crossover_jhin_whisper` (4-shot reload + 4th-shot execute crit & haste), `crossover_thresh_damnation` (soul drops), `crossover_zac_cell_division` (bloblet revive), `crossover_brand_blaze`, `crossover_darius_hemorrhage`, etc. |
| `crossover_genji_abilities.txt` | `1` | `crossover_genji_w_deflect` — directional projectile/attack parry + cursor-aimed counter-reflection |
| `crossover_precision_wave_01_abilities.txt` | `19` | Divided into 6 engineering sub-waves (`p01`–`p06`):<br>• **`p01` Vector / Directional**: `alarak_w_telekinesis` (vector shove), `garrosh_e_wrecking_ball` (ally/enemy lob), `sett_w_haymaker` (grit shield + true-damage center line)<br>• **`p02` Timelines / Immortality Zones**: `ekko_r_chronobreak` (4.0s ring-buffer position/HP rewind), `medivh_w_force_of_will`, `kindred_r_lambs_respite` (symmetric HP floor zone)<br>• **`p03_tethers` & `p03_motion`**: `maiev_w_umbrage` (pull tether), `kelthuzad_e_chains` (2-stage pillar/enemy chain), `camille_e_hookshot` (wall latch + 2nd leap), `qhira_e_revolving_sweep` (360° target orbit controller)<br>• **`p04` Zones / Turret Charges / Portals**: `stukov_e_lurking_arm` (channeled silence pool), `junkrat_w_concussion_mine`, `azir_w_arise` (sand soldier charge summons), `bard_e_magical_journey` (terrain-traversing portal corridor)<br>• **`p05` Chain Barrels & Death-Delay Bailout**: `gangplank_e_powder_keg` (attackable HP-decaying barrels with chain-detonation graph), `renata_w_bailout` (damage-filter lethal intercept -> grey-HP burn decay that revives to `20%` HP on takedown!)<br>• **`p06` Rope Swing & Ally/Enemy Carry**: `akshan_e_heroic_swing` (circular grapple angular velocity controller firing rapid shots), `hogger_e_hogg_wild` (wall-bouncing spin), `kalista_r_fate_call`, `tahm_kench_r_devour` |
| `crossover_smolder_abilities.txt` | `1` | `crossover_smolder_q_super_scorcher_breath` — infinite stack dragon practice evolving behavior at **`25` stacks** (AoE splash), **`125` stacks** (back-cone bolts), and **`225` stacks** (% max-HP burn + execute threshold)! |
| `crossover_v1_aoe_abilities.txt` | `2` | Early AoE telegraph prototypes |

### 5.2 Custom Telegraph Renderer (`crossover_warning_range`) & Global Tooltip Hijack (`custom_ability_tooltip`)

1. **33 Hz Screen-Space Telegraph Overlay (`decoded/panorama/layout/custom_game/crossover_warning_range/script.js`)**:
   - Subscribes to `crossover_warning_ranges` NetTable and ticks every `0.03s` (`~33 Hz`).
   - Renders arbitrary **oriented line segments** and **annular donut / circle telegraphs** (`innerRadius`, `outerRadius`, team-colored radial CSS gradients) via `Game.WorldToScreenX/Y` without needing dedicated `.vpcf` particles for every spell radius!
   - Sends `GameEvents.SendCustomGameEventToServer("ui_warning_range_renderer_ack", {})` on mount so the server knows the client Panorama telegraph renderer is active and suppresses fallback debug particles.
2. **Global Ability Tooltip Hijack (`decoded/panorama/layout/custom_game/custom_ability_tooltip/script.js`)**:
   - Registers unhandled Panorama event listeners (`$.RegisterForUnhandledEvent`) across all **6 native tooltip entry points**:
     `DOTAShowAbilityTooltip`, `DOTAShowAbilityTooltipForEntityIndex`, `DOTAShowAbilityTooltipForLevel`, `DOTAShowAbilityTooltipForHero`, `DOTAShowAbilityShopItemTooltip`, and `DOTAHideAbilityTooltip`.
   - Uses a `0.03s` re-entrancy guard (`suppressHijackUntil`) to suppress stock tooltips and display custom dynamic KV values, Crossover stack evolutions, HotS talent diffs, Skill-Craft gem contributions, and Tarot polarities seamlessly everywhere in the HUD.

### 5.3 Boss Encounters, Bullet-Hell Trial & Blue Ogre Painting

- **4 Custom Boss Archetypes (`root/scripts/npc/boss_units.txt` & `boss_abilities.txt`)**:
  1. `npc_omg_boss_cube` (`models/props_gameplay/divine_sentinel/divine_sentinel_cube.vmdl`): Tormentor-style world boss at `boss_spawn_cube` casting `boss_cube_reflect`, `boss_cube_pulse`, and `boss_cube_shell`.
  2. `npc_omg_boss_roshan`: Escalating Roshan boss (`boss_roshan_slam`, `boss_roshan_breath`, `boss_roshan_rage`).
  3. `npc_omg_boss_juggernaut` (`60,000` HP, `AttachWearables` itemdefs `14955..14959`): Multi-phase Blade Master triggering phase transitions at **`66%` and `33%` HP**.
  4. `npc_omg_swordmaster_ritual_boss` (`72,000` HP, `models/heroes/juggernaut/juggernaut_arcana.vmdl`): Arena raid boss with a **`10`-segment `omniEnergy` bar**, **`37%` HP Sword Formation (`剑阵`) phase**, and `utils/juggernaut_single_slash.lua` deterministic single-slash choreography.
- **Boss Cinematic HUD & Tombstone Ledger (`decoded/panorama/layout/custom_game/boss_encounter_hud/script.js`)**:
  - Drives a **9-stage Smoothstep (`3t² - 2t³`) free-camera intro sequence** (`GameUI.SetCameraTargetPosition`, pitch/yaw/distance interpolation) panning from `swordmaster_ritual_sword_anchor` to the boss spawn before unlocking player control.
  - Renders the `Ge` **Tombstone Wipe/Revive Ledger** tracking fallen teammates' revive timers and boss phase thresholds.
- **60 Hz Deterministic Bullet-Hell Minigame (`decoded/panorama/layout/custom_game/bullet_hell/script.js`)**:
  - Pure 2D dodging trial against **Invoker / Zeus / Shadow Fiend** patterns (`puzzle_units.txt` + `puzzle_state` NetTable) using a seeded **`xorshift32` PRNG** running synchronously at `60 Hz` so client preview and server hit validation match without per-bullet entity networking!
- **Blue Ogre Icon Painting (`decoded/panorama/layout/custom_game/blue_ogre_painting/` — `889 KB` JS)**:
  - Full HSV brush/stroke canvas (`blue_ogre_painting_world` NetTable) coupled with an embedded **dual-head icon feature recognizer** that scores a player's hand-drawn doodle against Dota 2 ability icons and swaps `omg_blue_ogre_blank_canvas` into the recognized spell in real PvP matches!

### 5.4 The Zero-Missing-Asset Precache Triad (Solving Unpicked Hero VFX & Icons)

When a player on Crystal Maiden drafts Marci's *Rebound* or Juggernaut's *Omnislash* (and neither Marci nor Juggernaut is in the match), standard Dota 2 custom games suffer from red wireframe `ERROR` particles or blank grey HUD icons. `3670933539` eliminates this completely via a **three-layer architecture**:

1. **Layer 1 — `HeroPrecacheRuntime` (`utils/hero_precache.lua` + `full_hero_precache_manifest.lua`)**:
   Maps all `1,115` native abilities to their owning `npc_dota_hero_*` and runs concurrency-`2` `PrecacheUnitByNameAsync` in the background the moment an ability is rolled or picked in draft.
2. **Layer 2 — Invisible-Box Native Skill VFX Precache Units (`root/scripts/npc/native_skill_vfx_precache_{juggernaut,marci}.txt`)**:
   Auto-generated by `scripts/generate-native-skill-recolor-hero.ts`, defining **`11` zero-footprint `npc_dota_creature` carriers** (`Model = "models/development/invisiblebox.vmdl"`, `StatusHealth = 1`, `Vision = 0`) that bundle **`246` custom HSV-tintable `.vpcf` clones** (`particles/omg/native_skill_vfx/...` reading Control Point **`CP62`** for elemental/prism recoloring!). Precaching `npc_omg_vfx_precache_marci_companion_run` asynchronously loads only that single skill's `36` particles instead of an entire hero!
3. **Layer 3 — Hidden CSS Image Precache Sheet (`decoded/panorama/layout/custom_game/_/image_precache0.css`)**:
   A `24,778`-byte compiled stylesheet containing **`229` `background-image: url("s2r://...")` rules** mounted invisibly in `custom_ui_manifest.xml`, forcing Panorama's texture cache to resident-load custom ability, gem, Tarot, and Crossover icons before the first draft frame renders.

---

## 6. Daimao (`呆毛`) Companion Auto-Cast System (`daimao_*`, `skill_shape_courier_proxy`)

Daimao is a full **secondary 6-skill auto-battler hero-companion** summoned when a player equips the `courier_proxy` (`信使替身`) Shape Gem (`CustomNetTables.GetTableValue("daimao", String(playerId))`).

### 6.1 Unit KV, Custom `daimao_v006..v016` Rig & Portrait Camera

- **Unit Definition (`root/scripts/npc/skill_shape_courier_units.txt`)**:
  `npc_dota_skill_shape_courier_proxy` (`BaseClass = "npc_dota_creature"`, `Model = "models/omg/units/daimao/daimao_v016.vmdl"`, `ModelScale = 2.0`, `StatusMana = 10000`, `StatusManaRegen = 100`, `HasInventory = 1`, `ConsideredHero = 1`).
- **10 Custom Model Iterations (`decoded/asset_manifest.json`)**:
  `root/models/omg/units/daimao/` retains `daimao_v006..v012` and `v014..v016` (`10` `.vmdl_c` files; `daimao_v016.vmdl_c` is `162,750` bytes with `3` materials `daimao_{body,eyes,head}.vmat`, **`17` skeleton bones** incl. `l_fether_02`/`r_fether_02` ear-tufts, and **`105` animation sequences**). Crucially, those `105` sequences map not only generic `ACT_DOTA_CAST_ABILITY_1..6` and `ACT_DOTA_CHANNEL_ABILITY_1..6`, but dozens of **bespoke hero spell activities** (`ACT_DOTA_CAST_DRAGONBREATH`, `ACT_DOTA_ECHO_SLAM`, `ACT_DOTA_UNDYING_TOMBSTONE`, `ACT_DOTA_WHIRLING_AXES_RANGED`, `ACT_DOTA_VIPER_DIVE`, `ACT_DOTA_CAST_LIFE_BREAK_START`), so Daimao animates expressively no matter which hero's ability it auto-casts!
- **Custom Portrait Camera (`root/scripts/npc/portraits_custom.txt`)**:
  Sets `PreferModelNames = "1"` and defines tight `PortraitFOV = 16` framing on `models/omg/units/daimao/daimao_v016.vmdl` so the HUD unit portrait frames Daimao's face cleanly despite `ModelScale = 2.0`.

### 6.2 World Loot Skill Pickup, 6-Slot Auto-Cast AI & Gem Escrow

1. **6-Skill Loadout & World Bubble Looting**:
   - Slot `1` holds the player's `courier_proxy`-socketed primary skill; Slots `2..6` (`maxSkills = 6`) are filled by commanding Daimao (or the owner) to pick up team **World Ability Bubbles** (`skill_craft_ability_bubble.vmdl`).
   - All `6` skills **auto-level synchronously** with the owner hero's level. Companion sub-abilities unlocked by Aghanim's Scepter / Aghanim's Shard are granted in hidden bonus slots (`> 6`) without consuming the `6` main slots!
   - Server module `daimaoautocast.lua` runs a deterministic priority loop casting off-cooldown active spells on valid allies/enemies using Daimao's `10,000` mana pool.
2. **Zero-Loss Gem Escrow (`daimao_escrow_hint`)**:
   - If Daimao loots a world ability bubble that already had Shape/Modifier Gems bundled inside it, Daimao cannot execute nested gems directly — instead, the server places those bundled gems into **Escrow** (`escrowGems` in `daimao` NetTable).
   - If the player later unequips `courier_proxy` or swaps Daimao's skill out, all escrowed abilities and gems are safely refunded into the player's `pendingAbilities` / Forge bag (`0` item/gem loss!).

### 6.3 Owner Equipment Passive Mirroring, 9 Summon Artifacts & Stance Presets

- **Passive Item Mirroring (`modules/daimaoequipmentmirror.lua`)**:
  Mirrors passive bonuses (`modifier_item_*`), `equipmentCount`, Aghanim's Scepter, and Aghanim's Shard from the owner's 6 main inventory slots onto Daimao while explicitly **disabling active item abilities** (preventing double-Midas, double-BKB, or double-Refresher exploits).
- **9 Dedicated Summon-Scaling Items (`root/scripts/npc/npc_items_custom.txt`)**:
  `item_omg_summon_{str,agi,int}_{1,2,3}` — specialized shop artifacts that convert owner primary attributes into companion attack damage, spell amp, survivability, and cooldown haste.
- **Speed & Cosmetic Weapon Stances**:
  Players toggle `3` speed presets (`slow`, `normal`, `fast` — unarmed Daimao sprints on all fours; armed Daimao runs bipedally) and `8` cosmetic held weapons (`none`, `hammer`, `club`, `katana`, `greatsword`, `nature_staff`, `frost_staff`, `bow`).

---

## 7. Actionable Blueprint: Integrating OMG Ability Draft & Skill-Craft into `outworld_tavern`

`outworld_tavern` (`addons/outworld_tavern/`) has strict architectural invariants documented in `AGENTS.md`:
1. **Retail Linux Precache-VM Isolation**: `Precache(context)` runs in an isolated transient Lua VM where file-scope state does not carry over to `Activate()`, and unprecached runtime heroes/VFX hitch or render `ERROR`.
2. **TSTL Zero-Allocation Hot Loops & Pure Native Panorama**: Server VScripts compile via TypeScriptToLua (`luaTarget: "JIT"`, indexed `for (let i = 0; i < n; i++)` loops in combat/AI ticks), and Panorama compiles via `esbuild` (`src/panorama/hud_tavern.ts`) with **zero React/VDOM**.
3. **The Valuation ($V \le 105$) & Edict Puzzle Loop (`src/vscripts/core/valuation_math.ts`)**: `outworld_tavern` is an anti-inflationary tactical puzzle auto-battler where **lean smart synergies stay under the Valuation threshold ($V_{\text{lean}} = 105$, $\rho = 0$)** while mindless stat/board bloat triggers enemy **Projection Pressure** ($\rho > 0 \implies \text{projectionClones} \in \{1,2,3\}$) and **8 Boss/Wave Edicts** (`VOID_RUPTURE`, `PRISMATIC_CARAPACE`, `ARCANE_DAMPEN`, `IRON_BULWARK`, `ASTRAL_MIRROR`, `KEEP_OUT`, `VAMPIRIC`, `ENRAGE`) demand counter-adaptation.
4. **Dual Progression Modes (`lkv_store.lua`)**: Default `--unlock-all` (`100%` unlocked immediately) vs opt-in `--normal` persistent archive progression, plus offline headless verification via `simulateDeterministicBattle`.

Below is the concrete, file-by-file blueprint to bring OMG Ability Draft, Skill-Craft Gems, Tarot Rewrites, Crossover Spells, and Daimao-style Companion/Recruit Auto-Casting into `outworld_tavern` cleanly.

### 7.1 Gameplay & Valuation ($V$) Design — Fitting OMG Draft into the Anti-Bloat Puzzle

Instead of dumping a chaotic 24-skill sandbox on top of `outworld_tavern` and breaking `valuation_math.ts`, we integrate OMG mechanics as **Tactical Spell-Forging Counter-Play**:

1. **Commander & Recruitable Hero-Unit Spell Draft (`1` Innate + `3` Drafted Active/Passive Slots + `1` Ultimate Slot)**:
   - Between combat waves (or at Milestone Draft Altars), players draft spells for their **Commander** or **Recruited Hero-Units** from curated 3-card non-overlapping OMG packs (`DraftOffer`: `model/chassis` trait + `abilityId` + `semanticTags`).
   - **Valuation ($V$) Pricing Rule (`src/vscripts/core/valuation_math.ts`)**:
     - Replacing or smart-swapping within the **standard 4-spell lean kit (`slots 0..3`) costs `0` extra Valuation ($V$)** — just like Tomes and Timewarped upgrades (`tomes = 0 V` in `computeArmyValuation`)! Reward clever counter-drafting, not hoarding.
     - Unlocking **Overflow Spell Slots (`slot 4`, `slot 5`)** or summoning an extra **Daimao Arcane Familiar** adds explicit Valuation weight (`+18 V` per extra active spell slot beyond `4`; `+22 V` for an active Familiar body), feeding directly into `computeArmyValuation` so greedy 6-spell + Familiar boards trigger `projectionClones` ($\rho > 0$) unless kept lean!
2. **Skill-Craft Shape & Prism Gems as Edict Counter-Tools (`0` Valuation, High Puzzle Leverage)**:
   - Each drafted unit spell gets **`1` Shape Socket + `2` Prism/Modifier Sockets**:
     - Facing **`PRISMATIC_CARAPACE`** (`-85%` damage from hits `> 12%` max HP, rewards multi-hit)? Socket **`scatter`** (`散射` 3-ray split) or **`orbit`** (`环绕` rapid small ticks) + **`stack_doubling_gem`** to turn a heavy single nuke into multi-hit carapace shredders!
     - Facing **`VOID_RUPTURE`** (punishes clumping) or **`KEEP_OUT`** (punishes melee)? Socket **`phantom_casting`** (`幻影施法` remote cast) or **`longshot_gem`**!
     - Facing **`ARCANE_DAMPEN`** vs **`IRON_BULWARK`**? Socket **Damage-Type Prisms** (`physical_prism` / `arcane_prism`) or **Tarot Polarity Flips** to pivot your carry spell's damage channel mid-run without selling your 2-star chassis!
3. **Tarot Sanctuary Rewrites**:
   - Spend **Tarot Charges** (`+2` per elite/boss wave clear, `+1` per streak/bounty, cap `18`, cost `6`) between rounds to draw 3 Major Arcana cards that rewrite SpecialValues using OMG's exact `benefitPolarity` (`higher_better` vs `lower_better`) math.

### 7.2 Server-Side Precache & Asset Safety on Linux (`Precache-VM` Safe)

Adapt OMG's **Zero-Missing-Asset Triad** (§5.4) directly into `addons/outworld_tavern/scripts/gen_tavern_kv.py` and `src/vscripts/GameMode.ts`:

1. **Compile-Time Ability -> Hero & VFX Carrier Generation (`gen_tavern_kv.py`)**:
   - Emit `npc_units_custom.txt` invisible precache carriers (`Model = "models/development/invisiblebox.vmdl"`, `StatusHealth = 1`, `VisionDaytimeRange = 0`) grouped per OMG spell pack (`npc_ot_vfx_pack_<pack_id>`), plus `src/vscripts/data/omg_precache_manifest.ts` mapping every draftable `abilityId` -> `ownerHeroName` | `vfxCarrierUnit`.
2. **Runtime Concurrency-2 Async Precache Queue (`src/vscripts/core/hero_precache_queue.ts`)**:
   - Port the clean pattern from `root/scripts/vscripts/utils/hero_precache.lua`: instantiate the queue inside `Activate()` (never inside `Precache()`, respecting Retail Linux Precache-VM isolation!), cap `maxConcurrent = 2` `PrecacheUnitByNameAsync` calls with a `15.0s` watchdog timer, and trigger precache **as soon as a Draft Pack is rolled into the shop/altar** (before the player even clicks pick, guaranteeing zero first-cast hitching).
3. **Hidden Panorama Icon Precache CSS (`content/panorama/styles/ot_image_precache.css`)**:
   - Generate `background-image: url("s2r://panorama/images/spellicons/...")` rules for all curated OMG & Crossover spell icons and gem badges so Linux Vulkan/GL Panorama never flashes missing textures during fast rerolls.

### 7.3 Generic Semantic-Tag Auto-Cast Heuristic (`src/vscripts/ai/auto_ai.ts`)

Currently, `stepHeroAutoCombatAI` in `src/vscripts/ai/auto_ai.ts` casts `slot 0` (`ability_0`) when mana is full. When recruited units (or a **Daimao Arcane Familiar**) hold **up to `4..6` dynamically drafted OMG / Crossover spells**, extend `stepHeroAutoCombatAI` with a **zero-allocation bitmask + semantic-tag evaluator** (ported from OMG's `skill_shape_gems` tags + `daimaoautocast` priority rules):

```ts
// Blueprint addition for src/vscripts/ai/auto_ai.ts (TSTL zero-allocation loop)
export const enum OmgSpellRole {
    OPENING_CONTROL = 1, // tags: control | ambush
    AOE_CLUSTER     = 2, // tags: aoe | point
    ALLY_SAVE_BUFF  = 3, // tags: heal | shield | bailout
    EXECUTE_FINISH  = 4, // tags: crit | execution (< 35% HP target)
    SUSTAINED_DPS   = 5, // fallback unit-target / no-target
}

// Iterate slots 0..maxDraftSlots-1 with zero array/closure allocations:
for (let slot = 0; slot < 6; slot++) {
    const ab = unit.GetAbilityByIndex(slot);
    if (ab === undefined || ab.IsHidden() || ab.IsPassive() || !ab.IsFullyCastable()) continue;
    const beh = ab.GetBehaviorInt();
    // 1. DOTA_ABILITY_BEHAVIOR_NO_TARGET: check enemy count within GetCastRange / AoE radius
    // 2. DOTA_ABILITY_BEHAVIOR_UNIT_TARGET: pick lowest-HP enemy (EXECUTE) or lowest-HP ally (ALLY_SAVE_BUFF)
    // 3. DOTA_ABILITY_BEHAVIOR_POINT: cast at primary target origin (or cluster centroid of 2+ enemies)
    // Dispatch via ExecuteOrderFromTable({ UnitIndex, OrderType, AbilityIndex: ab.entindex(), ... })
}
```

And mirror every drafted spell's simplified tick/hit profile (`hitCount`, `damageType`, `basePotency`, `cooldownTicks`, `shapeGemId`, `prismIds`, `tarotMultiplier`) inside `src/vscripts/core/valuation_math.ts` (`simulateDeterministicBattle`), keeping `npm test` capable of running `1,000` headless OMG + Skill-Craft + Edict simulations in milliseconds!

### 7.4 Concrete File-by-File Implementation Roadmap for `addons/outworld_tavern/`

| Target File in `outworld_tavern` | Planned Addition / Responsibility (Strictly Phase-Gated) |
| :--- | :--- |
| `src/shared/contracts.d.ts` | Add `OmgDraftOfferNet`, `OmgUnitForgeStateNet` (`shapeGem`, `prismGems[2]`, `tarotDeltas`), `TarotDrawStateNet` (`charges`, `cards[3]`, `requestId`, `receiptStatus`), and C->S events `ot_omg_draft_pick`, `ot_skill_gem_socket`, `ot_tarot_action`. |
| `src/vscripts/data/omg_catalog.ts` | Curated Phase-1 pool of **`48` native Dota abilities** (with `ownerHero`, `companionSubAbilities`, `semanticTags`, `benefitPolarity` map), **`10` Shape Gems** (`scatter`, `orbit`, `boomerang`, `chain`, `echo`, `delayed_fuse`, `seal`, `phantom_casting`, `automation`, `courier_proxy`), **`12` Prism Gems**, and **`8` signature Crossover spells** (e.g., `sett_w_haymaker`, `ekko_r_chronobreak`, `gangplank_e_powder_keg`, `renata_w_bailout`, `smolder_q`). |
| `src/vscripts/core/hero_precache_queue.ts` | `Activate()`-scoped concurrency-`2` `PrecacheUnitByNameAsync` queue + invisible-box VFX pack loader. |
| `src/vscripts/omg/loadout_service.ts` | Safe `AddAbility` / `RemoveAbility` / `SwapAbilities` manager + linked sub-ability distributor + `modifier_ot_dynamic_kv_override` (`MODIFIER_PROPERTY_OVERRIDE_ABILITY_SPECIAL` & `OVERRIDE_ABILITY_SPECIAL_VALUE` reading unified `Baseline + Tarot + SkillCraft` deltas!). |
| `src/vscripts/omg/skill_craft_runtime.ts` | Zero-allocation spell-cast/hit dispatchers implementing Shape geometry (`scatter` fan projectiles, `echo` delayed recast, `orbit` ring thinker, `chain` bounce, `courier_proxy` Familiar summon) and Growth rank counters (`effective_hits` / `normalized_damage`). |
| `src/vscripts/core/valuation_math.ts` | Price overflow spell slots (`> 4`) and Familiar bodies into `computeArmyValuation`; model Shape multi-hit (`scatter`/`orbit`) vs `PRISMATIC_CARAPACE` and Prism damage-type shifts vs `ARCANE_DAMPEN` / `IRON_BULWARK` in `simulateDeterministicBattle`. |
| `src/vscripts/ai/auto_ai.ts` | Upgrade `stepHeroAutoCombatAI` from 1-slot `ability_0` to 6-slot bitmask + semantic-tag targeting (plus Familiar equipment-passive mirror without active item duplication). |
| `src/panorama/hud_tavern.ts` | Native Panorama (`$.CreatePanel`, zero React) **Spell Draft Drawer**, **1-Shape + 2-Prism Forge Sockets**, **3-Card Tarot Flip Modal** (with `requestId` receipt guard), and **`33 Hz` `WorldToScreenX/Y` Telegraph Renderer** for Crossover AoEs. |
| `src/vscripts/lkv/lkv_store.lua` | Persist unlocked Crossover packs, Shape/Prism codex discoveries, and Tarot Arcana unlocks under `--normal` mode while granting `100%` immediate access under default `--unlock-all` mode! |

---

## 8. Verification Summary of Unpacked Artifacts on Disk (`--lean` Grep-Ready Layout)

`research/scripts/unpack_3670933539_all_vpks.py` unpacks and inspects **100% of `3670933539.vpk` (`1,749` outer entries, `298.91 MiB`) and all `9` nested `maps/*.vpk` (`2,562` inner entries, `117.52 MiB`)**, decodes every Panorama/Map/Asset resource, and automatically prunes binary/ciphertext/foreign-localization bloat (`--keep-binaries` retains raw binaries when needed), leaving a **`38 MiB` (`330`-file), 100% text-searchable reference tree** permanently on disk under gitignored `research/unpacked/3670933539_omg_myriad_forge/`:

- `research/unpacked/3670933539_omg_myriad_forge/root/` — **`155` pure source/KV files** (`56` plaintext `.lua` VScripts, `34` `scripts/npc/*.txt` KV files, `custom_net_tables.txt`, `addoninfo.txt`, `soundevents`, `50` raw `.vpcf` KV3 files, `resource/addon_schinese.txt` for ability ID -> Chinese name lookup, and `resource/overviews/*.txt`)
- `research/unpacked/3670933539_omg_myriad_forge/decoded/panorama/` — **`136` decoded UI files** (`45 .xml`, `50 .css`, `41 .js`, `0` errors)
- `research/unpacked/3670933539_omg_myriad_forge/decoded/maps/{sandbox,5v5new,pvp,pve,5v5new1,5v5,10v10,10v10server,omg15}/` — **`36` decoded world/entity JSON & text dumps** (`9` maps × `4` files, `0` unknown MurmurHash2 keys)
- `research/unpacked/3670933539_omg_myriad_forge/decoded/{asset_manifest,encrypted_vscripts_manifest,unpack_summary}.json` — **`3` master JSON manifests** indexing all `610` binary models/materials/particles, `625` `XDecrypt` VScript module paths, and `9` nested map inventories (`0` errors)

