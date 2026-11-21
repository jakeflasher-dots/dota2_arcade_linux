# dota2-arcade-linux

A unified **CachyOS + Hyprland + Hybrid NVIDIA/AMD** toolkit and starter workspace for:
1. **Running Valve's Windows-only Dota 2 Workshop Tools (`dota2cfg.exe`, Hammer, Asset Browser, Particle Editor, `resourcecompiler.exe`, `vconsole`) via Proton alongside your native Linux Dota 2 install** — *without ever switching Dota 2 builds back and forth or duplicating the ~77 GB game*.
2. **Authoring & playing 100%-localhost custom Dota 2 Arcade maps** where **everything is unlocked from the start**, zero external servers are needed, and optional cross-match save data lives purely on `localhost`.
3. **Inspecting & playing subscribed Steam Workshop Arcade maps on native Linux Dota 2** via a Linux-native port of the AHB/1 `CreateHTTPRequestScriptVM` console/KeyValues bridge + **4 KiB-aligned Btrfs `FICLONERANGE` zero-copy VPK patching** (~20 ms build, ~0 extra disk space).

---

## Quick Start

### 1. System & Installation Health Check
```bash
./arcade doctor
```
Displays Hyprland/XWayland status, hybrid GPU detection (AMD Radeon iGPU + NVIDIA RTX 5060 Laptop dGPU), native Dota 2 build ID, matched Proton + `SteamLinuxRuntime_4` / `SteamLinuxRuntime_sniper` container status, Workshop Tools depot manifests, subscribed Workshop VPKs, and custom repo addons.

### 2. Milestone 1 — Launch Dota 2 Workshop Tools (No Build Switching!)
Workshop Tools live at `~/.local/share/dota2-workshop-tools` (~2 GB of Windows binaries + Workshop Tools DLC `381450`, sharing ~76 GB of native Linux Dota 2 assets and `dota_addons/`):

```bash
# Install or update Workshop Tools automatically (uses running Steam client for DLC 381450; zero password prompts):
./arcade tools setup

# Open Valve's Workshop Tools Addon Selector GUI (dota2cfg.exe) on NVIDIA RTX 5060 with HiDPI scaling:
./arcade tools launch --cfg

# Boot directly into Workshop Tools (-tools + Hammer + Asset Browser + VConsole) on our custom addon:
./arcade tools launch --addon localhost_arena --map localhost_arena --vconsole-terminal

# Open the PySide6 desktop launcher GUI (uses repo .venv):
./arcade tools gui

# Headlessly compile any Panorama / Hammer / Particle / Material source asset via resourcecompiler.exe:
./arcade tools compile addons/localhost_arena/content/panorama/layout/custom_game/hud_arena.xml
./arcade tools compile addons/localhost_arena/content/maps/localhost_arena.vmap   # ~6.3s Fast Compile!

# Sync custom addon changes to Dota 2, or pull Hammer/Particle Editor saves back into git:
./arcade tools sync-addon localhost_arena
./arcade tools pull-addon localhost_arena
```

### 3. Play Custom & Subscribed Arcade Maps on Native Linux Dota 2 (`localhost`)

```bash
# Play our custom 100%-localhost starter Arcade map (`addons/localhost_arena`) on native Linux Dota 2:
./arcade play --addon localhost_arena --map localhost_arena

# List all downloaded Steam Workshop VPKs and their playable maps:
./arcade list-workshop

# Statically inspect any subscribed Workshop VPK for localhost playability vs dedicated-server-key locks:
./arcade inspect 2483181385   # Aghanim's Labyrinth III -> PLAYABLE_WITH_AHB_BRIDGE
./arcade inspect 2748923393   # DOTA OMG 4+2 -> BLOCKED_BY_AUTHOR_SERVER_KEY

# Prepare & launch Aghanim's Labyrinth III on native Linux Dota 2 with Btrfs zero-copy VPK + AHB/1 HTTP bridge:
./arcade play --workshop-id 2483181385 --map aghanim3
```

---

## Key CachyOS + Hyprland Fixes Over Upstream Tools

During local research and hardware auditing (see [`research/reports/`](research/README.md)), we identified and fixed several critical Linux blockers in upstream `leamare/dota2-tools-linux` and `xGinzx/aghs_launcher`:

1. **Proton 11 / Experimental Container Mismatch (`SteamLinuxRuntime_4` vs `sniper`)**:
   - Upstream `dota2-tools-linux` hard-coded `SteamLinuxRuntime_sniper` (glibc 2.31), causing Proton 11 & current `Proton - Experimental` (`experimental-11.0-*`, which declare `require_tool_appid 4183110` in `toolmanifest.vdf`) to fail prefix creation or mismatch runtimes.
   - `arcade_linux.workshop` reads `<proton>/toolmanifest.vdf` dynamically and pairs Proton 11 / Experimental with **`SteamLinuxRuntime_4`** and Proton 8–10 / `GE-Proton10-34` with **`SteamLinuxRuntime_sniper`**.
2. **Zero-Credential Automated Steam Depot 381450 Download**:
   - Instead of stopping with an error asking you to manually paste `download_depot` into `steam://open/console`, `./arcade tools setup` dispatches `+download_depot 570 381450 <manifest>` directly to your running Steam client and verifies `"Depot download complete"` in `console_log.txt` (fixing an upstream race condition that could move a half-downloaded folder).
3. **Hybrid AMD Display + NVIDIA RTX 5060 PRIME Offload & Env Scrubbing**:
   - Uses `__NV_PRIME_RENDER_OFFLOAD=1`, `__VK_LAYER_NV_optimus=NVIDIA_only`, `__GLX_VENDOR_LIBRARY_NAME=nvidia`, and `DXVK_FILTER_DEVICE_NAME=NVIDIA` *without* breaking XWayland PRIME presentation on the AMD-driven display (`card1`).
   - Scrubs host `PYTHONPATH` and Wayland `QT_QPA_PLATFORM` before launching Proton so Windows Qt5 (`Qt5Widgets.dll` in Hammer & `dota2cfg.exe`) never aborts, and applies `QT_SCALE_FACTOR=1.5` (`--ui-scale`) so Workshop Tools are crisp and readable at `2560x1600 @ 1.6x` under Hyprland `xwayland.force_zero_scaling = true`.
4. **Fast 6.3-Second `.vmap` Compilation & Wine Reparse-Point Fix**:
   - Upstream `dota2-tools-linux` strips `DISPLAY` in `proton_run()` and uses `-f`, which deadlocks `.vmap` world/Embree/D3D11 compilation in `ntsync`. Keeping `DISPLAY` on XWayland and passing Hammer's true Dota 2 Fast Compile switches (`-fshallow -maxtextureres 256 -unbufferedio -world -entities -phys -gridnav`, omitting `-vis`) compiles `localhost_arena.vmap` -> `localhost_arena.vpk` in **6.3 seconds**.
   - Under Wine/Proton 11, per-addon POSIX symlinks inside `dota_addons/` carry `FILE_ATTRIBUTE_REPARSE_POINT`, causing Source 2's `CAddonSystem` / `AssetSystem` in `dota2.exe -tools` to skip mounting the addon. `sync-addon` / `pull-addon` uses real directories backed by Btrfs `FICLONE` CoW reflinks (~0 extra disk space, 100% compatible with Hammer, Asset Browser, and native Linux Dota 2).
5. **4 KiB-Aligned Btrfs `FICLONERANGE` Zero-Copy VPK Patching**:
   - Upstream `aghs_launcher` copies the entire ~1.9 GB Workshop VPK on every build and only runs on Windows (`winreg`, `tasklist`, `dota2.exe`).
   - `arcade_linux.local_bridge` aligns the patched VPK directory tree mod 4096 and clones the ~1.9 GB data section via Btrfs `FICLONERANGE` in milliseconds using near-zero extra disk space, then launches native Linux Dota 2 (`steam -applaunch 570` or direct Sniper `dota.sh`).

---

## Repository Layout

```text
dota2-arcade-linux/
├── arcade                         # Unified CLI entrypoint (uses .venv if available, else stdlib python3)
├── pyproject.toml                 # Python package & pytest / PySide6 / lupa config
├── src/arcade_linux/              # Core Linux toolkit
│   ├── cli.py                     # CLI commands: doctor, list-workshop, inspect, play, tools
│   ├── gpu.py                     # Hybrid NVIDIA/AMD PRIME offload, env scrubbing, Hyprland HiDPI scaling
│   ├── steam_locator.py           # Linux Steam library, native Dota 2, KV1/KV3 addoninfo & Workshop scanner
│   ├── workshop.py                # SLR4/Sniper runtime matcher, Steam DLC downloader, resourcecompiler, linker
│   └── local_bridge.py            # Btrfs zero-copy VPK builder, AHB/1 HTTP bridge, LKV/1 local save daemon
├── addons/
│   └── localhost_arena/           # Custom 100%-localhost starter Arcade map (all unlocked, VScript + Panorama + Hammer .vmap)
│       ├── content/               # Editable sources (.vmap, Panorama .xml/.css/.js, particles, materials)
│       └── game/                  # Runtime scripts (addon_game_mode.lua, lkv_store.lua, compiled _c & .vpk)
├── hyprland/                      # Optional Hyprland window rules (Lua & conf formats) for Hammer / Workshop Tools
├── research/                      # Local research archive (21 cloned repos, 60+ docs, 6 arXiv papers, 3 audit reports)
└── tests/                         # Automated unit & Lua-to-Python E2E bridge test suite
```

## Running Tests

```bash
.venv/bin/pytest -v
```
