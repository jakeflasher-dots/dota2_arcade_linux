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

### A. 11-Terrain Parametric Nested Landforms, Modular Submaps & Pure Dota Lighting (`gen_outworld_vmap.py` + `landform_erosion.py` + `ecotone_kits.py`)
- **Mandatory Nested `高地 (256u) -> 高台 (384u) -> 高山 (536..616u)` Landforms + Asymmetric Ambush Routing**: Every `9,728 × 9,728u` (`[-4864, +4864]`) battlefield pairs a single zero-basin (`Z >= 128u` dry floor, `Z = 114u` ankle-deep streams) hollow top-surface `CDmePolygonMesh` (`physicsType="default"`) with an `(0, 0)` Grand Central Temple Arena, a wide SW->Center cobblestone main road (`hw = 780..550u`), `0.5X`-width (`hw = 295u`) NW/SE side-lanes & bridges in the Left-Bottom (`u <= 0`) triangle, and a **roadless Right-Top (`u > 0`) Asymmetric Ambush Wilderness** of nested `高地/高台/高山` massifs, unpaved mountain defiles, rock staircases, woodland groves, wildflowers, monolith shrines, and `ambient_creatures`.
- **11-Terrain Split (`3` Static + `8` Modular `ot_biome_3..10` Submaps across `5` `Z=0` Ring Slots inside `±16,384u`)**: Pre-bake Home Tavern `(0, 0)` + static Sectors `0..2` (`WOODLAND_SHRINE`, `DEEPSEA_REEF`, and Final `Amon-Challenge` Sovereign Boss `FROSTSPIRE_GLACIER`) in `outworld_tavern.kv2.vmap`, and mount Sectors `3..10` (`CRYSTAL_CAVERN`, `KEEN_IRONWORKS`, `RISTUL_COLOSSEUM`, `SANCTUM_DIVINE`, `OUTWORLD_ABYSS`, `PRIMEVAL_MARSH`, `NECROPOLIS_CRYPT`, `STRONGHOLD_BADLANDS`) via `DOTA_SpawnMapAtPosition("ot_biome_<i>", ...)` into the 5 non-overlapping `Z=0` outer ring slots (`W, E, SW, S, SE` = `8` simultaneous `9,728×9,728u` battlegrounds per match inside `±16,384u` `CGridNav`, zero `world_bounds`/`ent_dota_shop` inside submaps, zero `UnloadSpawnGroupByHandle` on `ent_dota_tree` maps, and hard `<= 4,000 << 10,240` `CConcreteEntityList` non-networkable entity assertions).
- **Pure Dota 2 Lighting & Zero Off-Screen Particle Burn**: Use `env_global_light` + non-overlapping `ent_dota_lightinfo` spheres + `env_deferred_light` (never CS2/Alyx `CLightComponent` entities). Spawn active-biome wildlife/weather VFX only on the active combat sector and enable `SetUseUniversalShopMode(true)` alongside `ent_dota_shop` on Home + static sectors (`0.0s` backpack swap).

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
