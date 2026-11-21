# AGENTS.md — Agentic Dota 2 Custom Arcade Studio (Antigravity + Codex)

This repository is operated as a **100% agentic Dota 2 custom Arcade development studio** on **CachyOS Linux + Hyprland + NVIDIA RTX 5060**:
- **Human Role (Creative Director & Playtester)**: Never needs to manually open Hammer, Workshop Tools, or compiler CLIs. Inspects and plays the real custom Arcade game on native Linux Dota 2 and gives creative/gameplay feedback.
- **Agent Roles (`Antigravity` + `codex exec --yolo -m gpt-6.2-astra -c model_reasoning_effort="xhigh"`)**: Own all architecture, TypeScript/VScript/Panorama/KV/VMAP authoring, asset compilation, and automated VConsole `:29000` smoke verification.

---

## 1. Standard Toolchain & Performance Rules

### A. Server Gameplay (`addons/<addon>/src/vscripts/` -> `tstl` `luaTarget: "JIT"`)
- **Language**: Strict TypeScript compiled via **TypeScriptToLua (`tstl`)** targeting Dota 2's **LuaJIT (Lua 5.1 ABI)**.
- **Zero-Allocation Hot-Loop Rules** (combat thinkers, projectile ticks, damage/order filters, modifiers):
  - Use plain `for (let i = 0; i < n; i++)` numeric loops; **never** use `.map()`, `.filter()`, `.reduce()`, spread `...`, `Object.keys()`, or per-tick arrow closures in >=10 Hz thinkers or filters (they invoke `lualib` helpers and allocate GC tables).
  - Annotate engine free-function callbacks with `this: void` (or `@noSelf` / `@noSelfInFile`) where appropriate.
  - Register all Lua abilities/modifiers once at module load via `@registerAbility()` / `@registerModifier()` (`LinkLuaModifier`).
  - Keep `@reloadable` classes idempotent (`listenersRegistered` guard) so `script_reload` over VConsole `:29000` never duplicates event listeners or thinkers.
  - **Never hand-edit generated `.lua` files** in `game/scripts/vscripts/` (except standalone pure-Lua runtime bridges like `lkv_store.lua`).

### B. Client Panorama UI (`addons/<addon>/src/panorama/` -> `tsc` + `esbuild` + native XML/CSS)
- **Language**: Strict TypeScript (`@moddota/panorama-types`) bundled per panel via `esbuild` (`--target=es2020 --format=iife`) paired with native Panorama XML & CSS (`content/panorama/`).
- **Frame-Time Performance**: Prefer native Panorama panels + CSS transitions over React VDOM (`react-panorama-x`) for HUDs, combat bars, floating numbers, and bullet/wave indicators to guarantee zero V8 GC spikes during heavy fights.
- **Shared Contract**: Declare all `CustomNetTables` and `CustomGameEvents` in `addons/<addon>/src/shared/contracts.d.ts` (`CustomNetTableDeclarations` & `CustomGameEventDeclarations`). Remember booleans cross Dota's wire boundary as `0 | 1` and arrays cross as `"1".."N"` objects.

### C. Dual Progression Architecture (`unlock-all` vs `--normal`)
Every custom Arcade addon MUST support both play modes cleanly via `lkv_store.lua` (`Store.is_unlock_all()`) and `+arcade_unlock_all 1|0` — **100% on `localhost` with zero external HTTP dependencies**:
1. **Unlock-All Mode (Default — `./arcade play --addon <name>`)**: `Store.is_unlock_all() == true`. All heroes, tiers, relics, and sandbox testing conveniences are unlocked from `t=0`.
2. **Normal Progression Mode (`./arcade play --addon <name> --normal`)**: `Store.is_unlock_all() == false`. Sandbox cheats (`-gold`, `-lvlmax`, free HUD gold buttons) are disabled, and players earn currencies, relics, tiers, and achievements organically across matches, persisted locally in `save_data/lkv/<addon>/` (`--reset-progress` resets the local save).

### D. Programmatic Headless 3D Map Authoring (`.vmap` <-> `.kv2.vmap`)
Agents edit 3D maps without opening Hammer GUI:
1. Unpack binary `.vmap` -> KeyValues2 DMX text:
   ```bash
   ./arcade vmap unpack addons/<name>/content/maps/<map>.vmap
   ```
2. Edit/generate `CMapWorld.children` entities (`info_player_start_goodguys`, `npc_dota_scripted_spawner`, `path_track`, `env_global_light`, `ent_dota_game_events`, props, tile-grid arrays) preserving existing element UUIDs and generating fresh UUIDv4 + unique `nodeID`s for new nodes.
3. Pack & Fast-Compile (`~6.3s` via `dmxconvert.exe` + `resourcecompiler.exe` on XWayland `DISPLAY=:0`):
   ```bash
   ./arcade build <name>
   ```
   *(Note: Never strip `DISPLAY` on `.vmap` compiles, and omit `-vis` / `-bakelighting` during Fast Compile unless `--vis` or `--full-lighting` is explicitly requested.)*

---

## 2. Mandatory Agentic Verification Pipeline

Before handing any change back to the human for playtesting, agents MUST run:

```bash
# 1. Python & bridge unit/integration tests:
.venv/bin/pytest -v

# 2. Full TypeScriptToLua + Panorama esbuild + KV validation + ResourceCompiler + Btrfs real-dir sync:
./arcade build <addon_name>

# 3. Live VConsole (:29000) Smoke Verification (boots -tools, runs script_reload, asserts 0 runtime errors, exits cleanly):
./arcade smoke <addon_name>
./arcade smoke <addon_name> --normal
```

### Collaboration Protocol (`Antigravity` + `Codex`)
- Never run two concurrent `./arcade build`, `./arcade smoke`, or `resourcecompiler.exe` writers at the same time (they share `rc_prefix`, `dota_addons/<name>`, and TCP `:29000`).
- Remember Wine/Proton 11 treats per-addon POSIX symlinks in `dota_addons/` as `FILE_ATTRIBUTE_REPARSE_POINT` and skips mounting them; always sync via `./arcade build` or `./arcade tools sync-addon <name>` (real directories backed by zero-space Btrfs `FICLONE` reflinks).
- Consult `codex exec --yolo -m gpt-6.2-astra -c model_reasoning_effort="xhigh"` whenever architectural trade-offs, complex gameplay mechanics, or subtle Source 2 behaviors arise; surface any genuine design choices concisely to the human Creative Director.
