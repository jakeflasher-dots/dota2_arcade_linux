# dota2-arcade-linux

A unified **CachyOS + Hyprland + Hybrid NVIDIA/AMD** toolkit and **100% agentic custom Arcade game development workspace** for:
1. **Running Valve's Windows-only Dota 2 Workshop Tools (`dota2cfg.exe`, Hammer, Asset Browser, Particle Editor, `resourcecompiler.exe`, `dmxconvert.exe`, `vconsole`) via Proton alongside your native Linux Dota 2 install** — *without ever switching Dota 2 builds back and forth or duplicating the ~77 GB game*.
2. **Agentic authoring & verification of custom Dota 2 Arcade maps** (Antigravity + `codex exec` `gpt-6.2-astra:xhigh`) using **TypeScriptToLua (`tstl`, `luaTarget: "JIT"`)** for zero-allocation VScript + **TypeScript (`esbuild` -> V8 JS) + native Panorama XML/CSS** + programmatic `.vmap` <-> KeyValues2 text (`dmxconvert.exe`) + automated VConsole `:29000` smoke verification (`./arcade smoke`).
3. **Playing 100%-localhost custom & subscribed Arcade maps on native Linux Dota 2** in either:
   - **Unlock-All Mode (default)**: Everything unlocked from the start, generous sandbox perks enabled, zero external servers required.
   - **Normal Progression Mode (`--normal` / `--no-unlock-all`)**: Sandbox cheats disabled; earn Shards, Relic upgrades, and tier unlocks naturally across matches, persisted 100% locally in `save_data/<addon>/` (`--reset-progress` to reset).

---

## Quick Start

### 1. Play Custom & Subscribed Arcade Maps on Native Linux Dota 2 (`localhost`)

```bash
# Play our custom 100%-localhost Arcade map in default UNLOCK-ALL mode:
./arcade play --addon localhost_arena --map localhost_arena

# Play in NORMAL PROGRESSION mode (no unlock-all / no sandbox cheats; progression earned & saved locally):
./arcade play --addon localhost_arena --map localhost_arena --normal

# Reset saved local progression and start a fresh Normal Progression run:
./arcade play --addon localhost_arena --map localhost_arena --normal --reset-progress

# List & statically inspect subscribed Steam Workshop VPKs:
./arcade list-workshop
./arcade inspect 2483181385   # Aghanim's Labyrinth III -> PLAYABLE_WITH_AHB_BRIDGE

# Play Aghanim's Labyrinth III on native Linux Dota 2 (with or without unlock-all):
./arcade play --workshop-id 2483181385 --map aghanim3
./arcade play --workshop-id 2483181385 --map aghanim3 --normal
```

### 2. Agentic Build, Map Editing & Automated VConsole Smoke Pipeline

Humans never need to manually open Hammer or Workshop Tools — agents (`AGENTS.md`) compile TypeScript, edit `.kv2.vmap` maps, build VPKs, and smoke-test over TCP `:29000`:

```bash
# Full agentic build: TSTL (LuaJIT) + Panorama TS (tsc + esbuild) + KV check + resourcecompiler + 6.3s map compile + Btrfs sync:
./arcade build localhost_arena

# Fast code/UI-only rebuild (~1s, skips .vmap recompilation):
./arcade build localhost_arena --skip-maps

# Programmatic headless .vmap <-> editable KeyValues2 text conversion via dmxconvert.exe:
./arcade vmap unpack addons/localhost_arena/content/maps/localhost_arena.vmap
./arcade vmap pack addons/localhost_arena/content/maps/localhost_arena.kv2.vmap

# Automated live VConsole :29000 smoke verification (Unlock-All and Normal Progression modes):
./arcade smoke localhost_arena
./arcade smoke localhost_arena --normal
```

### 3. System Health & Optional Manual Workshop Tools Commands

```bash
# Check Hyprland/XWayland, hybrid GPUs, native Dota 2 build, SLR4/Proton container, depots, and addons:
./arcade doctor

# Install or update Workshop Tools automatically (uses running Steam client for DLC 381450; zero password prompts):
./arcade tools setup

# Optional: launch Workshop Tools GUI or Asset Browser / Hammer manually if ever desired:
./arcade tools launch --cfg
./arcade tools launch --addon localhost_arena --map localhost_arena --vconsole-terminal
```

---

## Key CachyOS + Hyprland Fixes Over Upstream Tools

During local research and hardware auditing (see [`research/README.md`](research/README.md) and [`research/reports/`](research/reports/)), we identified and fixed five critical Linux blockers in upstream `leamare/dota2-tools-linux` and `xGinzx/aghs_launcher`:

1. **Proton 11 / Experimental Container Mismatch (`SteamLinuxRuntime_4` vs `sniper`)**:
   - Upstream `dota2-tools-linux` hard-coded `SteamLinuxRuntime_sniper` (`1628350`), whereas current `Proton - Experimental` (`experimental-11.0-*`) declares `require_tool_appid 4183110` (`SteamLinuxRuntime_4`) in `toolmanifest.vdf`.
   - `arcade_linux.workshop` dynamically parses `<proton>/toolmanifest.vdf` and pairs Proton 11 / Experimental with **`SteamLinuxRuntime_4`** and Proton 8–10 / `GE-Proton10-34` with **`SteamLinuxRuntime_sniper`**.
2. **Zero-Credential Automated Steam Depot 381450 Download**:
   - `./arcade tools setup` dispatches `+download_depot 570 381450 <manifest>` directly to your running Steam client and verifies `"Depot download complete"` in `console_log.txt`.
3. **Hybrid AMD Display + NVIDIA RTX 5060 PRIME Offload & Env Scrubbing**:
   - Uses `__NV_PRIME_RENDER_OFFLOAD=1`, `__VK_LAYER_NV_optimus=NVIDIA_only`, `__GLX_VENDOR_LIBRARY_NAME=nvidia`, and `DXVK_FILTER_DEVICE_NAME=NVIDIA` *without* setting `VK_DRIVER_FILES=nvidia_icd.json` (preserving PRIME presentation to AMD-driven XWayland).
   - Scrubs host `PYTHONPATH` and Wayland `QT_*` variables and sets `QT_SCALE_FACTOR=1.5` (`--ui-scale`) for `2560x1600 @ 1.6x`.
4. **Fast 6.3-Second `.vmap` Compilation & Wine Reparse-Point Fix**:
   - Runs CLI `resourcecompiler.exe` and `dmxconvert.exe` directly via Proton Wine without the `pressure-vessel` subreaper hang, keeps XWayland `DISPLAY=:0`, and passes Hammer's Dota 2 Fast Compile switches (`-fshallow -maxtextureres 256 -unbufferedio -world -entities -phys -gridnav`), compiling `localhost_arena.vmap` -> `localhost_arena.vpk` in **6.3 seconds**.
   - Materializes real directories in `dota_addons/` via Btrfs `FICLONE` CoW reflinks instead of per-addon POSIX symlinks (which Wine exposes as `FILE_ATTRIBUTE_REPARSE_POINT`, causing Source 2 `CAddonSystem` to skip mounting).
5. **4 KiB-Aligned Btrfs `FICLONERANGE` Zero-Copy VPK Patching**:
   - Aligns patched VPK headers mod 4096 and clones ~1.9 GB Workshop VPK data via Btrfs `FICLONERANGE` in **~77 ms** with near-zero extra disk usage.

---

## Repository Layout

```text
dota2-arcade-linux/
├── AGENTS.md                      # Agentic development protocol (Antigravity + Codex, TSTL LuaJIT, Panorama TS, .vmap DMX)
├── arcade                         # Unified CLI entrypoint: doctor, build, smoke, vmap, play, inspect, list-workshop, tools
├── package.json                   # Shared Node toolchain: typescript@6.0.2, typescript-to-lua, @moddota/*-types, esbuild
├── pnpm-workspace.yaml            # pnpm v12 build & peer-dependency configuration
├── pyproject.toml                 # Python package & pytest / PySide6 / lupa config
├── src/arcade_linux/              # Core Linux & agentic pipeline modules
│   ├── cli.py                     # CLI commands & flag routing
│   ├── gpu.py                     # Hybrid NVIDIA/AMD PRIME offload, env scrubbing, HiDPI scaling
│   ├── steam_locator.py           # Linux Steam library, native Dota 2, KV1/KV3 addoninfo & Workshop scanner
│   ├── workshop.py                # SLR4/Sniper matcher, TSTL/esbuild/resourcecompiler builder, dmxconvert, VConsole smoke test
│   └── local_bridge.py            # Btrfs zero-copy VPK builder, AHB/1 HTTP bridge, LKV/1 save daemon, --normal / --reset-progress
├── addons/
│   └── localhost_arena/           # Starter custom Arcade map (dual Unlock-All & Normal Progression modes)
│       ├── src/shared/            # Shared VScript <-> Panorama NetTable & Event contracts (`contracts.d.ts`)
│       ├── src/vscripts/          # Strict TypeScriptToLua (`luaTarget: "JIT"`) game mode & Lua modifiers
│       ├── src/panorama/          # Vanilla TypeScript (`esbuild` -> V8 JS) HUD controller
│       ├── content/               # Hammer `.vmap`, Panorama `.xml/.css/.js`, particles, materials
│       └── game/                  # Emitted LuaJIT VScripts, `lkv_store.lua`, KV tables, compiled `_c` & `.vpk`
├── research/                      # Local research archive (21 cloned repos, 60+ docs, 6 arXiv papers, 4 audit reports)
└── tests/                         # Automated unit, KV validation & Lua-to-Python E2E bridge test suite
```

## Running Tests

```bash
.venv/bin/pytest -v
./arcade smoke localhost_arena
./arcade smoke localhost_arena --normal
```
