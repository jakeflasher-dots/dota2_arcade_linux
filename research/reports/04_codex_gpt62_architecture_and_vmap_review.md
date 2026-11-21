# 04 — Architecture and `.vmap`/`resourcecompiler.exe` review

**Audit date:** 2026-11-21 (America/New_York)  
**Repository:** `/home/jakeshea/dota2-arcade-linux`  
**Scope:** read-only inspection of repository files, installed Workshop Tools files, and live process metadata. No file under `src/`, `addons/`, `tests/`, `~/.local/share/Steam`, or `~/.local/share/dota2-workshop-tools` was modified, and no process was killed or signalled.

## 1. Executive summary

1. **PID 141171 is not making normal forward progress at the 09:30:54 snapshot.** It had then been alive for about 12 minutes, had 92 threads, ~1.55 GiB RSS, and its main thread was sleeping in `ntsync_schedule`; 81 threads were in `futex_wait`, eight in `ntsync_schedule`, and three in `poll`. A five-second read-only sample showed unchanged user/system CPU ticks, only ~14 KiB additional reads and ~18 KiB writes. This is an internal wait/deadlock or an unreported long stage, not a busy CPU compile.
2. **The process is doing the expensive map path in-process.** `visbuilder.dll`, `worldrenderer.dll`, `physicsbuilder.dll`, `navsystem.dll`, `steamaudio.dll`, and `embree3.dll` are loaded. There are no compiler child processes. `worldrendererbuilder.dll` and `navbuilder.dll` do not exist in this build; their functionality is in `worldrenderer.dll` and `navsystem.dll`/`physicsbuilder.dll`.
3. **The current command is not Hammer Fast Compile.** Hammer's PE strings identify a Fast preset as “Build World, Physics, and NAV, but no vis or lighting”. The command in the process adds `-vis`, omits `-nav`, and omits Hammer's `-maxtextureres 256 -quiet -html -unbufferedio -threads N` options. It is therefore a hybrid partial/full map build, and `-vis` is the most important avoidable cost.
4. **Hammer's static command construction is recoverable but not one single hard-coded string.** The base is `resourcecompiler.exe -fshallow -maxtextureres 256 -quiet -html -unbufferedio -i "…" … -threads %i -nop4 -outroot …`, with builder flags appended according to the selected preset/settings. Full/Final additionally expose `-vis`, `-nav`, `-gridnav`, `-bakelighting`, `-lightmapVRadQuality {0,1,2}`, `-lightmapMaxResolution %d`, compression/filter/deterministic switches, and optional `-steamaudio_gpu`.
5. **`DISPLAY` is absent, but it is not the best explanation for this particular stall.** The process successfully initialized Vulkan/D3D11 and is using the NVIDIA render node (`renderD129`, RTX 5060); it has no X11/Wayland display socket. Headless Vulkan is functioning. Headless map stages can still exercise Win32/D3D/Steam Audio paths, so a display-less incompatibility remains a secondary hypothesis, not the observed primary one.
6. **Steam API is a real dependency.** `resourcecompiler.dll` imports `SteamInternal_SteamAPI_Init`, `SteamAPI_IsSteamRunning`, `SteamAPI_GetHSteamUser`, and related functions. The process has `SteamAppId=570`, several Wine/Steam-related Unix sockets, and a running Steam client, so “Steam is not running” is not evidenced in this snapshot. Removing Steam/API context is a useful later A/B test, but was not run under this read-only audit.
7. **The parse error is a real content/configuration defect, but probably not the sole stall.** `scripts/surfaceproperties_steamaudio.txt` is absent as a loose file in both the Workshop Tools and native Dota trees, while Dota's `gameinfo.gi` sets `SoundSystem/SteamAudioEnabled=1`. The process has two `CSteamAudio…` worker threads and loads `steamaudio.dll`. Treat the error as an actionable prerequisite/config issue and disable/avoid Steam Audio for a minimal test if the tool supports it.
8. **The repository's largest correctness risks are independent of the binary stall:** no timeout around `compile_resource`; stale Proton prefixes are reused across Proton changes and only `dxgi.dll` (not `d3d11.dll`) is checked; custom-addon launches do not use `AddonLock`; addon names are not validated against path traversal; the reflink VPK path does not re-check source mtime and can leave `.building` files on verification errors; the HTTP bridge can desynchronise an HTTP/1.1 connection for bodies over 1 MiB; and Steam-launched Dota tracking is not PID-associated.

## 2. Evidence and method

### 2.1 Live PID 141171

Observed command line:

```text
Z:\home\jakeshea\.local\share\dota2-workshop-tools\game\bin\win64\resourcecompiler.exe \
  -fshallow -nop4 -world -entities -phys -vis -gridnav \
  -game Z:\home\jakeshea\.local\share\dota2-workshop-tools\game\dota \
  -i Z:\home\jakeshea\.local\share\dota2-workshop-tools\content\dota_addons\localhost_arena\maps\localhost_arena.vmap
```

Snapshot at 09:30:54:

| Item | Observation |
|---|---|
| Parent/session | PPID 1300 (`systemd --user`); separate Wine `start.exe` 141119 and `wineserver` 141121 exist, but no child of 141171 was found |
| State | `S<l+`, main `wchan=ntsync_schedule` |
| Lifetime | ~12:25 |
| Threads | 92; all tasks state `S` |
| Wait channels | 81 `futex_wait`, 8 `ntsync_schedule`, 3 `x64_sys_poll.cold` |
| RSS | 1,555,016 kB (about 1.55 GiB); anonymous RSS about 1.18 GiB |
| CPU sample | `/proc/PID/stat` user/system ticks unchanged over 5 s; `ps` ~0.2–0.4% aggregate |
| I/O sample | `rchar` +14,544 bytes, `wchar` +17,776 bytes, `read_bytes=0` over 5 s |
| FDs | The source `.vmap`, many Dota VPKs, DXVK cache files, `/dev/ntsync`, NVIDIA devices, both DRM render nodes, and three Unix sockets |
| Stack | `/proc/141171/stack` returned `Permission denied` (ptrace restriction); no invasive attach was attempted |
| Children | None. No `vrad3`, `navbuilder`, `visbuilder`, `resourcecompiler` child, `pressure-vessel`, or `pv-adverb` under this process |

`nvidia-smi` reports PID 141171 using 184 MiB on **NVIDIA GeForce RTX 5060 Laptop GPU**, with 0% GPU utilization at the sample. `/dev/dri/renderD129` is NVIDIA (`10de:2d59`); `/dev/dri/renderD128` is AMD (`1002:13c0`). The process maps both `libvulkan_radeon.so` and NVIDIA libraries (normal Vulkan ICD enumeration), but its active render-node FDs and CUDA/NVIDIA accounting show the dGPU path is selected.

The process environment contains `SteamAppId=570`, `SteamGameId=570`, `STEAM_COMPAT_*`, `DXVK_FILTER_DEVICE_NAME=NVIDIA`, `VKD3D_FILTER_DEVICE_NAME=NVIDIA`, `WINEPREFIX=…/rc_prefix/pfx`, and `WINEDEBUG=-all`; it contains neither `DISPLAY` nor `WAYLAND_DISPLAY`. The process is **not** in a pressure-vessel/SteamLinuxRuntime mount namespace: `/proc/PID/root` is `/` and its executable is Proton Experimental's host-side `wine64-preloader`. This is consistent with the intentional direct-Wine path in `workshop.py` (lines 372–375), not the GUI's SteamLinuxRuntime_4 launch path.

### 2.2 Installed binaries

| File | Present | Size | Role/evidence |
|---|---:|---:|---|
| `tools/hammer.dll` | yes | 40,383,128 B | Hammer UI, preset labels and command construction strings |
| `resourcecompiler.dll` | yes | 57,936,024 B | Resource compiler and map builder registration/help strings |
| `visbuilder.dll` | yes | 1,855,128 B | `CVisBuilder::Build`, voxel/visibility builder |
| `worldrenderer.dll` | yes | 1,919,128 B | World renderer/map builder support |
| `navsystem.dll` | yes | 1,334,424 B | Recast/oriented nav generation and nav parameters |
| `physicsbuilder.dll` | yes | 14,435,480 B | Physics/world collision builder |
| `worldrendererbuilder.dll` | **no** | — | Not shipped under this name in this install |
| `navbuilder.dll` | **no** | — | Not shipped under this name in this install |
| `embree3.dll` | yes | 21,996,904 B | CPU ray tracing; the earlier log's “Initialized Embree v4.04.00.” is consistent with this path |
| `steamaudio.dll` | yes | 3,629,720 B | Steam Audio map/audio data path |

## 3. What Hammer passes for map compilation

### 3.1 Direct binary evidence

`strings -a -t x` on `tools/hammer.dll` yields these exact literals (hex offsets are file offsets):

```text
1e90ca8  Standard
1e90cb8  Build World, Physics, and NAV, but no vis or lighting
1e90d50  Fast
1e90d55  Compile
1e90d60  Full
1e90d65  Compile
1e90d70  Standard compile of all map components
1e90d98  Custom
1e90db8  Build Entities. Nothing else!
1e90e40  Only
1e90e45  Entities
1e90e50  Final
1e90e56  Compile
1e90e60  Build everything, including 'final' quality Lighting
1e91108   -debugvisgeo
1e91118   -skipauxfiles
1e91128   -nosettle
1e91138   -tileMeshBaseGeometry
1e91150   -deformables forced
1e91168   -deformables none
1e91180   -entities
1e91190   -world
1e91248   -rebake_surfacegraph
1e91270   -lightmapVRadQuality 0
1e91288   -lightmapVRadQuality 1
1e912a0   -bakelighting
1e912b0   -lightmapMaxResolution %d
1e91368   -nolightmaps
1e91388   -lightmapCompressionDisabled
1e913a8   -vrad3LargeBlockSize
1e913c0   -lightmapDisableFiltering
1e913e0   -disableLightingCalculations
1e91400   -lightmapVRadQuality 2
1e91418   -lightmapDeterministicCharts
1e91490   vrad3.exe -script check_raytracing_support.vrad3 -vulkan -gpuraytracing
1e915d4   -lod
1e9160c   -vis
1e91614   -phys
1e9166c   Nav
1e9176c   -nav
1e91778   -navdbg
1e916a8   -gridnav
1e91b48   -fshallow -maxtextureres 256 -quiet -html -unbufferedio -i "
1e91b88   resourcecompiler.exe
1e91ba0   "%s" -threads %i
1e91bd8   -breakpad
1e91be8   -nop4 -outroot 
1e926e8   -steamaudio_gpu
```

The binary also contains `-noasync_shaders`, `-retail`, `-noassert`, `-changelist "%s"`, and `-vprofjson "%s"` common build switches.

The literals prove the following **reconstructed command shape**; Hammer appends the builder switches selected in its build dialog rather than storing one complete Fast/Full command string:

```text
resourcecompiler.exe \
  -fshallow -maxtextureres 256 -quiet -html -unbufferedio \
  -i "<map.vmap>" [additional input(s)] -threads <N> \
  -nop4 -outroot <outroot> [common switches] [map-builder switches]
```

### 3.2 Presets (exact switch vocabulary, with the UI-controlled caveat)

| Hammer preset | Builder set indicated by its description | Map switches exposed by the DLL | Practical reconstruction |
|---|---|---|---|
| **Fast Compile** | World, Physics, NAV; no VIS or lighting | `-world`, `-entities`, `-phys`, `-nav`, Dota-default `-gridnav` (or explicit `-gridnav`) | `… -world -entities -phys -nav [-gridnav]`; **no `-vis` and no `-bakelighting`** |
| **Full Compile** | Standard compile of all map components | Adds `-vis`, `-nav`, `-gridnav`, and any enabled surface/auxiliary stages | `… -world -entities -phys -vis -nav [-gridnav]` plus selected optional stages |
| **Only Entities** | Entities only | `-entities` | `… -entities` |
| **Final Compile** | Everything, including final-quality lighting | `-bakelighting`, `-lightmapVRadQuality 2`, `-lightmapMaxResolution %d`, optional deterministic/compression/filter switches, plus the full geometry/VIS/NAV set | Full set plus final lighting switches; may use `-steamaudio_gpu` when enabled |

The exact ordering and inclusion of `-entities`, `-nav`, `-gridnav`, surface effects, and Steam Audio depend on the toggles stored by Hammer. The table is the complete static switch vocabulary found in the shipped Hammer binary; it is more reliable than assuming a single command line for every game/preset. `resourcecompiler.dll` itself documents `-fshallow` as “force compile top-level resources, but only compile children and associates as needed”, while `-fshallow2` forces top-level resources and children but associates as needed.

`resourcecompiler.dll` also contains the map-specific diagnostics:

```text
DANGER! Running partial map compile (-world,-vis,etc) in a full force-build. You should use -fshallow.
You must build with -world before you can build with -vis! Couldn't find raytrace.rte
Unable to build nav. No physics world found.
resourcecompiler: using -vulkan for map compiles (ResourceCompiler/ForceVulkanForMapBuild)
```

Dota's current `game/dota/gameinfo.gi` says:

```text
ResourceCompiler/DefaultMapBuilders:
  "light"    "0"
  "envmap"   "0"
  "gridnav"  "1"
```

Thus Dota normally disables baked lighting/environment maps and enables GridNav by default. A normal Dota fast iteration should not request a VRad bake.

### 3.3 Comparison with this repository's `compile_resource`

`src/arcade_linux/workshop.py:395–407` currently builds:

```text
-fshallow -nop4 -world -entities -phys -vis -gridnav \
-game Z:\…\game\dota -i Z:\…\content\dota_addons\localhost_arena\maps\localhost_arena.vmap
```

Differences from Hammer Fast:

* **Adds `-vis`**, the expensive visibility stage that Fast explicitly omits.
* **Does not pass `-nav`**, although Hammer exposes a separate NAV builder and Fast is described as building NAV. It only passes `-gridnav`.
* Omits Hammer's `-maxtextureres 256`, `-quiet`, `-html`, `-unbufferedio`, `-threads N`, and `-outroot` options. These are not necessarily correctness requirements, but they make the CLI unlike Hammer and remove useful progress/reporting behavior.
* `--full-lighting` adds `-bakelighting -lightmapVRadQuality 1 -lightmapMaxResolution 1024`. Hammer's “Final” literal is quality **2**; quality 1 is not the same as Hammer Final. Dota's `gameinfo.gi` disables `light` by default, so this option should be documented as experimental/slow rather than a normal Dota requirement.
* The function has no timeout around the real `subprocess.run` (line 409), so an internal wait can block the CLI indefinitely.

This explains why fast Panorama compiles do not predict `.vmap` latency: `.xml/.css/.js` take the small Panorama compiler; the current `.vmap` explicitly enables VIS plus world/physics/entity/grid-nav and initializes the full map-builder graph.

## 4. Why this process can stall under headless Proton/Wine

### 4.1 What is ruled in/out by the snapshot

* **Not a child-process wait:** no child builder executable exists. The builder DLLs execute in the one Wine process. `objdump -p` shows no `CreateProcess`, `ShellExecute`, or `WinExec` import in `resourcecompiler.dll`; it does show `WaitForSingleObject`/`WaitForSingleObjectEx` and thread-pool synchronization.
* **Not a busy CPU phase at the observation point:** CPU ticks did not advance for five seconds and almost every thread was asleep. This is consistent with a blocked stage, a lost worker wake-up, or a long wait on an external/driver event; it is not evidence that the RTX is currently crunching.
* **NVIDIA is available and selected:** the process has NVIDIA render nodes/devices and `nvidia-smi` accounts for it. Lack of PRIME variables is not preventing this headless invocation from opening a device; `DXVK_FILTER_DEVICE_NAME=NVIDIA` is present.
* **No X11/Wayland connection is open:** `DISPLAY`/`WAYLAND_DISPLAY` are unset and no display socket is in the process FD list. The lightweight Panorama result demonstrates that Wine can run a compiler headlessly, but it does not prove every map-builder path is display-independent.
* **Steam is available:** a Steam client is running and `resourcecompiler.dll` imports Steam API initialization/status functions. `SteamAppId=570` is present and Wine/Steam-related IPC sockets are open. The evidence does not show a Steam API timeout, but map/resource initialization can use Steam interfaces even when a small resource compiler does not.

### 4.2 Most likely contributors (in priority order)

1. **The requested `-vis` stage.** `visbuilder.dll` is loaded and its own text says it requires a prior world build and raytrace resource. Visibility voxelization/cluster merging can be large even for a modest `.vmap` if template geometry or bounds are large.
2. **The full in-process builder graph.** World renderer, physics, entities, GridNav, and VIS all allocate shared world/physics data. The 92-thread/1.55-GiB footprint and many VPKs show that this is not a small source parse.
3. **Steam Audio initialization/configuration.** Dota enables Steam Audio, `steamaudio.dll` is loaded, two Steam Audio worker threads exist, and the earlier run reported `Parse error on scripts/surfaceproperties_steamaudio.txt`. That file is absent as a loose file in both the Workshop Tools and native Dota trees. The error may be recoverable, but it is an unaddressed configuration defect and should be removed from the minimal repro.
4. **Embree/ray-tracing paths.** The earlier `Initialized Embree v4.04.00.` line and loaded `embree3.dll` show CPU ray tracing support is initialized. VIS/world raytrace or Steam Audio geometry can invoke this even when no baked lighting is requested.
5. **Wine synchronization/driver edge case.** `ntsync_schedule` is the main wait channel. A Wine/ntsync/DXVK worker event not completing can present exactly as low CPU and no disk reads. This is more plausible than a spawned nav/vis executable because none exists.
6. **Steam API/display assumptions.** `resourcecompiler.dll` has real Steam API imports, and map builders load D3D11/Vulkan/Win32 modules. If a future run is done with no Steam client, no `SteamAppId`, or a dummy display, behavior may differ. Current evidence does not isolate these as the cause.

### 4.3 Safe next experiments (not run in this audit)

These require an explicit non-read-only test window because they can write prefixes/output:

1. Use a disposable output/prefix and run a **true Fast** invocation with no `-vis` (and, if Hammer's preset confirms it, with `-nav`/`-gridnav`) and Hammer's `-maxtextureres 256 -quiet -html -unbufferedio -threads N`.
2. Run the same command with `-world` only, then add `-entities`, `-phys`, `-gridnav`, `-nav`, and finally `-vis` one stage at a time. Preserve the compiler's unfiltered log; do not use `WINEDEBUG=-all` during diagnosis.
3. Confirm whether a Dota Tools content path supplies `scripts/surfaceproperties_steamaudio.txt` through a VPK or whether the file is genuinely missing; repair the content/depot rather than masking the error.
4. Compare direct-Wine and the matching `SteamLinuxRuntime_4` wrapper with throwaway prefixes. The current repository intentionally avoids the wrapper because its `pv-adverb`/`wineserver` lifetime can block CLI return; that is a lifecycle workaround, not proof that direct host execution is fully supported.
5. If a run still stops with all threads asleep, capture a debugger backtrace or syscall trace in a disposable process. That is intentionally outside this read-only audit.

## 5. Architecture and edge-case review

### 5.1 High priority

#### A1 — `compile_resource` has no timeout or stage progress (high)

`workshop.py:409–427` calls `subprocess.run` without a timeout and captures all output. A deadlocked Wine/ntsync stage can therefore leave `./arcade tools compile` waiting forever with no stage boundary. Add a timeout, preserve the last N unfiltered lines, and report the selected builder flags. For diagnostics, retain `err:` lines instead of suppressing them when a compile is unsuccessful.

#### A2 — Prefix validity is under-checked and stale across Proton changes (high)

`workshop.py:351–387` reuses `rc_prefix` when `system.reg` and `dxgi.dll` exist. The first-time setup does check `setup_proc.returncode`, but the overall guard is still insufficient because it does not:

* verify `d3d11.dll`/other native DXVK DLLs alongside `dxgi.dll`;
* invalidate/reinitialize when the selected Proton version changes; or
* resolve old Proton layouts (`Proton 8.0` uses `dist/bin/wine`, not `files/bin/wine`).

A failed or stale prefix can fall back to builtin wined3d, which needs OpenGL/display and produces a misleading DXGI failure. Record the Proton `version` used for the prefix and require both `dxgi.dll` and `d3d11.dll` before compiling.

The direct-Wine choice avoids a known `SteamLinuxRuntime` CLI lifetime problem, but it also means the headless compiler does not receive the same container/library environment as the GUI. Treat the two paths as separate configurations.

#### A3 — Custom addon launches are not locked and addon names are not constrained (high)

`cli.py:177–200` uses `AddonLock` for the Workshop-ID branch, but the local `--addon` branch calls `serve_arcade_session` without the lock. `serve_arcade_session` then deletes stale mailboxes and rewrites `scripts/…/session.kv`. Two concurrent local launches can delete each other's mailbox, use different tokens, and corrupt LKV state.

`addon_name`, `addon_slug`, and `link_repo_addon` are also accepted as arbitrary path components. A value containing `/`, `..`, or an absolute path can escape `addons/` or `game/dota_addons/`. Validate names as a single safe directory name (`[A-Za-z0-9_]+` or the game's supported subset) before joining paths, and use the lock for both custom and Workshop sessions.

#### A4 — Reflink VPK build has source-change and cleanup races (high/medium)

`local_bridge.py:369–439` has good alignment and replacement verification, but:

* unlike `Archive.write_patched`, the FICLONERANGE path does not compare source size/mtime after cloning; a Steam update during the clone can produce a mixed archive;
* `pad_name = scripts/vscripts/ahb_align_pad.txt` silently overwrites a real source entry with the same name;
* only `OSError` is caught around the reflink path. A verification `ValueError` leaves `*.building` behind;
* the build ID omits an original data hash (the prepare manifest does include size/mtime/tree hash, but the lower-level function is weaker).

Keep the target atomic, compare source identity before/after, choose a collision-free pad name, and clean temporary files in `finally` for all exception types.

#### A5 — HTTP body cap can desynchronise keep-alive connections (medium/high)

`LocalhostStorageServer.do_POST` reads `min(Content-Length, 1 MiB)` but does not consume/reject the remainder when `Content-Length > 1 MiB`. Because the handler uses HTTP/1.1 keep-alive, leftover bytes can become the next request line. Reject oversized bodies with 413 before reading (or drain exactly the advertised body and close the connection). Also reject malformed/non-integer Content-Length with a clear 400 response.

### 5.2 Medium priority

#### A6 — Steam depot completion is tail/regex based (medium)

`steam_depot_download_complete` scans only the last 256 KiB and matches depot ID but not manifest. A large/rotated `console_log.txt`, an old completion line, or two manifest downloads can produce a false positive/negative. Track a unique start marker/time and require the expected manifest/content path, or use the downloader's own completion state.

#### A7 — Steam-launched Dota tracking is not PID-associated (medium)

`serve_arcade_session` launches `steam -applaunch 570`, then scans all `/proc` command lines for `linuxsteamrt64/dota2`. It cannot distinguish a Dota process started by another launcher. If Dota never appears it exits after 90 seconds with status 0; if an unrelated Dota appears it can attach to it. Capture a launch marker/Steam child relationship where possible, and surface timeout/nonzero Steam launch failures.

#### A8 — Static Workshop verdict is intentionally heuristic (medium)

`inspect_workshop_vpk` scans at most 400 prioritized Lua files (`local_bridge.py:314–321`). A server-key gate or HTTP call in an unscanned file is missed and the map can be labelled `PLAYABLE_LOCALHOST`. Report “heuristic, not proof”; offer a full scan mode for a definitive static result.

#### A9 — Hyprland rules match the wrong class for Proton windows (medium)

The supplied `dota2-workshop-tools.conf` has rules for `dota2cfg.exe` and `vconsole2.exe`, but the Workshop Tools XWayland windows are normally class `steam_app_570` because `SteamGameId=570`. The same file already has a title-qualified `steam_app_570` rule; make all popup rules use the verified `steam_app_570` class/title combination. The Lua rule's `float = true` inside a match table is also configuration-library-specific and should be checked against the installed Hyprland Lua API.

#### A10 — Btrfs-specific test is not portable (medium)

`tests/test_arcade_linux.py:54–105` assumes `/home` is Btrfs and asserts `used_reflink is True`. On ext4, CI, a different subvolume, or a filesystem that rejects `FICLONERANGE`, the implementation correctly falls back to a streaming copy but this test fails. Skip/parameterize the reflink assertion when the ioctl is unavailable; retain a separate correctness test for the fallback.

#### A11 — AHB default policy permits any global public origin (design trade-off)

`serve_arcade_session` passes an empty allowlist unless `--allow-origin` is supplied. `DestinationPolicy` still blocks private/reserved IPs, but allows any global HTTP(S) origin. That is appropriate for subscribed maps whose backend URLs are unknown, but it is not a strict “localhost-only” network policy. For the custom `localhost_arena` map no HTTP is used; document the distinction and use an explicit allowlist for untrusted Workshop content.

#### A12 — GUI/runtime integration remains a trade-off (medium)

`pyproject.toml` makes PySide6 a mandatory package dependency, while `arcade` claims CLI fallback to stdlib. The current `.venv` has PySide6/lupa, but a system install without the venv will either incur a heavy Qt dependency or fail GUI commands. Reports 01–03 also identify the upstream desktop launcher selecting `/usr/bin/python3` rather than a GUI venv, and the upstream runtime hard-coding `SteamLinuxRuntime_sniper`. Keep the runtime-manifest patch and explicit interpreter selection documented as prerequisites, not as guarantees supplied by this repository alone.

### 5.3 Local map/addon review

* `addoninfo.txt` lists `localhost_arena dota`; this is deliberate (custom map plus stock Dota map), but the default map is selected by the CLI as the addon name. A caller should pass `--map dota` explicitly when testing the stock map.
* `addon_game_mode.lua` enables `GameRules:EnableCustomGameSetupAutoLaunch(true)` while the launcher passes `+customgamesetup_enable_auto_launch 0`. The two controls disagree; the value applied later (the Lua call runs during game-mode initialization) determines behavior. Decide whether auto-launch is a launcher policy or map policy and document it.
* The script is “everything unlocked” by configuration, not by Valve Arcade entitlements. It does not and cannot create GC/lobby entitlements or dedicated-server keys; that is the correct localhost design.
* `OnNPCSpawned` levels only the first basic level-0 ability (`break` after one). The surrounding comments say “all heroes, talents, items” but the implementation does not grant all abilities/talents; this is a product wording mismatch, not a compiler issue.
* `Store.save` is correctly optional: without `scripts/lkv/session.kv` the map remains in-memory. With a daemon, session tokens isolate runs, but incomplete LKV frames have no time-based eviction in `LKVStoreDaemon.partial`/`totals`; a malformed log can retain memory until the daemon exits.
* The local HTTP server is loopback-only and writes JSON atomically under a mutex, which is sound for one session. It has no authentication; any local process can read/write the save file through the ephemeral port. That is acceptable for a private localhost tool, but should not be described as a security boundary.
* Three `224_228_*.dmx` files are present beside `localhost_arena.vmap`, each about 2.3 MB and with a `vmap 41` DMX header. They appear to be Hammer/recovery sidecars; they were not open in PID 141171. They are not evidence that the current compiler is processing them, but stale sidecars can make content directories confusing. Do not delete them during a running tools session.

## 6. Recommended repair order (no changes applied)

1. **Change the default map compile to a verified Fast preset:** remove `-vis`; use Hammer's `-maxtextureres 256 -quiet -html -unbufferedio -threads N`; decide explicitly whether Dota requires `-nav` in addition to `-gridnav`.
2. Add a **compile timeout**, stage/flag logging, and unfiltered failure-tail capture. Keep `-v`/diagnostic mode available.
3. Make `rc_prefix` version-aware; check setup return code plus `dxgi.dll` and `d3d11.dll`; resolve `files/bin/wine` vs `dist/bin/wine`.
4. Acquire `AddonLock` for local addons and validate addon names before any filesystem join. Fix VPK source identity checks, pad collisions, and temporary cleanup.
5. Reject oversized HTTP bodies before reading; add tests for malformed/oversized requests and concurrent launches.
6. Make Steam completion and Dota process tracking identity-aware; do not return success after the 90-second “not seen” timeout.
7. Correct Hyprland rules to the observed `steam_app_570` class and document the AHB global-origin trade-off.
8. Make the Btrfs test conditional and add fallback/non-Btrfs coverage.
9. After a permitted test window, run the staged `-world → -entities → -phys → -gridnav/-nav → -vis` matrix with a disposable prefix. Only then investigate Wine/ntsync or display workarounds.

## 7. Audit limitations

* No compiler rerun, Steam/Dota launch, Proton prefix reset, debugger attach, `strace`, or process termination was performed.
* `/proc/PID/stack` was inaccessible under the session's ptrace policy; wchan/task/FD/maps/environment evidence is complete for the permitted read-only inspection.
* Static PE string analysis recovers Hammer's switch vocabulary and base command but cannot prove every UI-toggle ordering; the supplied preset table explicitly marks that limitation.
* Existing reports 01–03 were treated as repository evidence and cross-checked against the live process; report 03's “no launch performed” statement predates the PID snapshot in this audit.

## Executive summary (for readers who jump to the end)

The map compile is not simply “slow because Wine”. The live process is a 92-thread, 1.55-GiB in-process Source 2 map build that has stopped making CPU progress while waiting in Wine synchronization. It has loaded VIS, world, physics, nav, Embree, Steam Audio, Vulkan/D3D11, and Steam API components; no child builder process exists. The command includes `-vis`, which Hammer's Fast preset explicitly omits, and it does not match Hammer's fast command line. Start with a true Fast build and stage-by-stage flags, then repair the missing Steam Audio surface-properties configuration. Treat no-display and Steam API as controlled A/B variables, not assumptions.

The repository is a useful skeleton, but before relying on it for unattended localhost authoring, fix compile timeouts/prefix validation, lock and validate addon paths, harden the reflink VPK path, fix HTTP size handling, and make Steam/Dota process tracking identity-aware. These are concrete correctness issues; no source or installed-game changes were made in this audit.
