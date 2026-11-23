# AGENTS.md — Agile Agentic Dota 2 Custom Arcade Studio (Antigravity + Codex)

This repository is operated as an **agile, high-FPS, 100% agentic Dota 2 custom Arcade studio** on **CachyOS Linux + Hyprland + NVIDIA RTX 5060**:
- **Human Role (Creative Director)**: Guides core mechanics, rules, and game feel; never needs to manually open Hammer, Workshop Tools, or compiler CLIs.
- **Agent Roles (`Antigravity` + `codex exec`)**: Author clean TypeScript/VScript/Panorama/KV/VMAP frameworks, optimize Native Linux performance (`120+ FPS` engine headroom, `60 FPS` default direct-launch cap with automatic `machine_convars.vcfg` & `video.txt` snapshot/restore), and **personally launch and playtest the real Native Linux Dota 2 client (`-language schinese`)** to verify every feature visually and interactively.

---

## 1. Agile Real-Client Playtesting Doctrine (Zero Ceremonial Test Suites)

- **No Static Mock Suites or Checksum Ceremony**: Do **not** build, maintain, or trust offline battle-simulation harnesses (`pytest` mocks), regex asset scanners, or SHA256/MD5 hash-checking scripts. Static scripts only test static assumptions against static assumptions and miss real Source 2 C++, Vulkan, Panorama layout, and LuaJIT runtime behavior.
- **Fast Compile -> Live In-Game Playtesting**: Use `./arcade build outworld_tavern --skip-maps` for pure VScript/Panorama iterations and `.venv/bin/python addons/outworld_tavern/scripts/gen_outworld_vmap.py && ./arcade build outworld_tavern && .venv/bin/python addons/outworld_tavern/scripts/gen_outworld_vmap.py --verify-gnv` when map/XML/CSS resources change. Launch the **real Native Linux Dota 2 client (`-language schinese`)** and exercise every mechanic live.
- **Live `console.log` + `grim` Screenshots Are Ground Truth**: Verify every UI state, layout boundary, tooltip, item projection, Last Stand timefreeze, 3-lane Hero-Chassis Milestone Gauntlet, and V8 mountain sightline by checking live `console.log` (`0` runtime errors, `0` `PANORAMA_SCRIPT_ERROR`, `0` `invalid order`) and inspecting real full-window `grim` screenshots. Never disturb an active manual user session without checking `console.log` activity first.

---

## 2. Core Game Mode & Design Guardrails (`outworld_tavern`)

1. **100% `SANDBOX`-Only Active Mode**: Develop, default, and playtest exclusively in **`SANDBOX` mode** (`+arcade_unlock_all 1`). Leave `STANDARD` mode strictly as an inert placeholder while core mechanics evolve — **never** execute or test `--normal` / `STANDARD` runs.
2. **Pure Dota 2 Combat — Zero `TRAP` Rooms**: Never design or include `TRAP` rooms or gimmick trap modes. Encounters belong strictly to authentic Dota 2 combat archetypes (`NORMAL`, `ELITE`, `BONUS`, `TRIAL`, `ANOMALY`).
3. **Simplified Chinese Playable Target**: Default all launches to `-language schinese` with crisp Chinese typography (`>= 14px–36px`), non-conflicting function-key shortcuts (`F5–F8`), elaborative hover tooltips, and `100%` unobstructed native Dota 2 bottom HUD (`y >= 760`: crisp un-silenced Commander 3D portrait, OMG abilities, `+` skill/talent level-ups, 6+3 inventory, bottom-left `214px` tactical minimap, and unified-gold native `F4` shop).

---

## 3. Native Linux Performance & Source 2 Engineering Rules

### A. Hollow Single-Shell Sightline-Safe Terrain & Lighting (`gen_outworld_vmap.py` + `landform_erosion.py`)
- **Single Hollow Walkable Shell**: Emit a single top-surface `CDmePolygonMesh` (`physicsType="default"`, hollow underneath, `Z >= 96u`) with **zero interior `cliff_skirt` / AO-ribbon overhang meshes** and **zero protruding 3D `cliff_walls` / `stone_bridge01a` rubble props** inside `[-4864, +4864]`. Visual shell Z must match `.gnv` `m_flGroundHeight` (`>= 99.9%` agreement, `0` blocked interior cells).
- **Asymmetric Camera-Sightline Envelope**: Keep cardinal slope `<= 0.515`, diagonal slope `<= 0.672 < 0.68`, and Northward back-slope `<= 0.398 < tan(38°)` while preserving `~35%` `Z = 256..553u` scenic mountains (`高地视野` + `高地miss`) and `>= 2.5x` widened 3 cobblestone lanes (`1100–1560u`) so units climbing or descending any mountain face remain **100% unoccluded** in isometric view.
- **Pure Dota 2 Lighting & Zero Off-Screen Particle Burn**: Use `env_global_light` + non-overlapping `ent_dota_lightinfo` spheres + `env_deferred_light` (never CS2/Alyx `CLightComponent` entities). Spawn active-biome wildlife/weather VFX only on the active combat sector and place `ent_dota_shop` (`shoptype = "0"`) across Home + all 8 sectors (`0.0s` backpack swap).

### B. Server VScript (`src/vscripts/` -> `tstl` `luaTarget: "JIT"`)
- **Retail Precache-VM Safety**: Keep `addon_game_mode.ts` `Precache(context)` pure string/data only and lazy-load `GameMode` inside `Activate()` via `pcall(require, "GameMode")`. Stream non-showcase Commanders via `HeroPrecacheQueue` (`hero_birth_generated.ts` covers all 128 heroes).
- **Cross-Landform Pathing Lifecycle (`modifier_ot_free_terrain_pathing`)**: Apply `MODIFIER_STATE_FLYING_FOR_PATHING_PURPOSES_ONLY` to combat units during `COMBAT` / `MILESTONE_COMBAT` (preserving ground elevation for `高地视野` & `高地miss` and unit hull collision for `聚团卡位` — never `modifier_phased`), and explicitly strip it from persistent Commander/Board/Bench/Companion entities when restoring to `PREP`.
- **Unified Gold & Hero-Chassis Milestone Gauntlets**: Sync `this.gold` with `PlayerResource.SetGold` (`SetModifyGoldFilter` zeroes automatic C++ combat kill/assist gold while allowing `F4` shop `PURCHASE_ITEM` / `SELL_ITEM`). Spawn Milestone (`R3/R7/R10`) Neutral Guardians across all 3 lanes on disguised `CDOTA_BaseNPC_Hero` chassis with all native kill-streak/multikill banners, First Blood headers, and announcer lines disabled.
- **Zero-Allocation Hot Loops**: Use pre-allocated scratch arrays in `auto_ai.ts`, check effective mana via `ab.GetManaCost(-1)` before issuing orders, keep Retinue units (`ot_retinue_*`) inventory-less via `O(1)` stat modifiers, and cap concurrent wave creeps (`<= 18`) with deferred corpse cleanup.

### C. Client Panorama UI (`src/panorama/` + `content/panorama/`)
- **Static DOM Pools & `s2r://` Textures**: Pre-allocate panels statically in `hud_tavern.xml` and `hud_omg_forge.xml` (no `id` on root `<Panel>`, zero runtime `$.CreatePanel` churn), keep native `#KillStreak` / `#KillCam` / `#combat_events` / `#FightRecap` collapsed, and keep center HUD panels strictly at `y < 756`.

### D. Collaboration Protocol (`Antigravity` + `Codex`)
- Never run two concurrent `./arcade build`, `resourcecompiler.exe`, or Dota 2 client instances simultaneously.
- Consult `codex exec -s read-only` for adversarial code, math, and lifecycle audits before landing major milestones.
