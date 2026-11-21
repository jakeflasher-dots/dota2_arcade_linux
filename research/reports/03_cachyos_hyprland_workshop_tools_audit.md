# 03 — CachyOS + Hyprland audit of `leamare/dota2-tools-linux` (Workshop Tools via Proton)

Auditor: `hyprland-tools-auditor` · Date: 2026-11-21 · Repo at `research/repos/dota2-tools-linux` (HEAD `eaa725e updated CI`)

I inspected things read-only. I did not launch Steam, Dota, Proton or the Steam Linux Runtime, and I wrote nothing into
`~/.local/share/dota2-workshop-tools` or the Steam folders. A scratch helper script is in
`~/.gemini/antigravity-cli/brain/5ee8a117-…/scratch/soname_check.py`. Its output was unreliable (see §4.3), so no finding depends on it.

---

## 0. TL;DR — what matters on this machine

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | **Blocker** | The default Proton (`Proton - Experimental`) is now **`experimental-11.0-20261112`**. Its `toolmanifest.vdf` asks for **`require_tool_appid 4183110` = Steam Linux Runtime 4.0 (`SteamLinuxRuntime_4`)**. `proton.runtime_entry()` and `core.launch_command()` **hard-code `SteamLinuxRuntime_sniper`** (3.0). Every 11.x build installed here (Experimental, `Proton 11.0` = `proton-11.0-2e`, `GE-Proton11-1`, `proton-cachyos-slr`) is now launched in the wrong container. Only `GE-Proton10-34` and `Proton 8.0` (both `1628350` = sniper) match. | Pick the runtime from the selected Proton's `toolmanifest.vdf` (patch P1). Until then use **GE-Proton10-34**, or turn off the container. |
| 2 | High | The README line *"11.0 can't create the tools' prefix … use Experimental"* is **out of date**. `diff "Proton 11.0/proton" "Proton - Experimental/proton"` shows **no prefix/setup differences**, only per-appid quirks, NVAPI auto-disable and `nvngx_update.exe`/`igdext64.dll` copies. Both are 11.0 builds made for steamrt4 (`ntdll.so` needs `GLIBC_2.38`; sniper ships glibc 2.31). Whatever broke 11.0 in sniper will now break Experimental the same way. | Choose Proton by runtime, not by version name (§4). |
| 3 | High | `proton_run()` (resourcecompiler/dmxconvert path) **ignores the return code of the first `proton run cmd /c exit`**. If prefix creation fails, plain `wine` makes a **vanilla prefix with no DXVK DLLs**. With `dxgi=n,b` it then falls back to builtin wined3d (OpenGL), which needs a display that was deliberately removed. Result: **"Failed to create the DXGI Factory"**. This is the most likely real mechanism behind "can't create the prefix". The function also hard-codes `files/bin/wine`, so **Proton 8.0 (`dist/bin/wine`) crashes it**. | Patch P3. |
| 4 | High (hybrid GPU) | Nothing is set for GPU selection. On this laptop **RADV (Radeon 610M) is Vulkan GPU0** and the NVIDIA RTX 5060 Laptop is GPU1 (`vulkaninfo --summary`). DXVK puts discrete GPUs first by default, so `dota2.exe -tools` will *probably* land on NVIDIA. But that is implicit, it doesn't cover `-vulkan` / vkd3d / gamescope, and the NVIDIA Optimus layer (`VK_LAYER_NV_optimus`) is **only enabled when `__NV_PRIME_RENDER_OFFLOAD=1`** (`/usr/share/vulkan/implicit_layer.d/nvidia_layers.json`). | Set explicit PRIME + DXVK/VKD3D filters per launch (patch P2, §3). |
| 5 | High (desktop integration) | With a venv for PySide6 (the system has no PySide6/PyQt6), the **desktop-menu launcher still runs `/usr/bin/python3`**. `install_app()` copies the app, and the `dota2-tools` shell script only tries `/usr/bin/python3` and then `python3` from PATH. The GUI then dies with `ModuleNotFoundError: PySide6`. | Patch P5 (`$DOTA2_TOOLS_PYTHON` / bundled venv), or use the AppImage. |
| 6 | Medium | Btrfs: `shutil.copy2` on Python 3.14 **already uses `copy_file_range()`** (`/usr/lib/python3.14/shutil.py:59,324-334`). On the same btrfs filesystem that clones extents, so `cp --reflink=auto` would **gain nothing** for the <1 MiB copies. The real btrfs win is to **reflink the ≥1 MiB files instead of symlinking them** (source and tools folder are both on `/dev/nvme0n1p2[/@home]`). That removes the "the tools write through a symlink into Steam's files" risk at ~0 extra space. | Optional patch P4 (FICLONE with a symlink fallback). |
| 7 | Medium | Hyprland: `xwayland.force_zero_scaling = true` at **scale 1.6** makes Hammer and the other Qt tools render 1:1, so they are sharp but **tiny**. Tools windows will have class **`steam_app_570`** (Proton/winex11 + `SteamGameId=570`). No current rule matches them. `^(dota2)$` + `immediate` targets the *native* client only, which is fine. | Window rules + Wine DPI / `QT_SCALE_FACTOR` (§5). |
| 8 | Low | `terminal.py` doesn't know `XDG_CURRENT_DESKTOP=Hyprland` and `$TERMINAL` is unset. It falls through to the first installed terminal: **kitty** is the only one, so it *works*. But it ignores the user's wrapper (`~/.config/hypr/scripts/kitty` → `--config ~/.config/hypr/kitty/kitty.conf`; `~/.config/kitty/` is **empty**), so the VConsole window loses the theme and float rule. | Set `"terminal"` in settings.json, or patch P6. |
| 9 | Info | Python 3.14.10: every module compiles with `-W error` (no PEP 765 `return-in-finally` warnings, no invalid escapes). `uvx pyflakes dota2tools` is clean (rc 0). No removed stdlib modules are used (`imghdr`, `cgi`, `pipes`, `distutils`…). Only `ThreadPoolExecutor` is used, so the 3.14 forkserver default change doesn't matter. `appinfo.vdf` magic is `0x07564429` (v29), which the parser supports. | No action. |

---

## 1. Machine facts (verified)

| Item | Value | Source |
|---|---|---|
| Kernel | `7.3.5-1-cachyos`, `linux-cachyos-nvidia-open 7.3.5-1` | `uname -r`, `pacman -Q` |
| Filesystem | `/dev/nvme0n1p2[/@home]` btrfs, `compress=zstd:1,ssd,discard=async,space_cache=v2`. **Steam library and `~/.local/share` are the same subvolume** | `findmnt -T` |
| Python | 3.14.10 (`/usr/bin/python3`). uv 0.13.9 has managed 3.12.13 / 3.13.13 / 3.14.3 installed. `venv` + `ensurepip` OK. **No PySide6, PyQt6, Pillow, numpy or cv2 system-wide** | `python3 -c`, `uv python list` |
| Hyprland | 0.57.2, **Lua config** (`~/.config/hypr/hyprland.lua` + `lua/*.lua`) | `hyprctl version` |
| Session env | `WAYLAND_DISPLAY=wayland-1`, `DISPLAY=:0`, `XDG_CURRENT_DESKTOP=Hyprland`, `GDK_SCALE=2`, `QT_IM_MODULES=wayland;fcitx`, `ELECTRON_OZONE_PLATFORM_HINT=auto`. **No `QT_QPA_PLATFORM` and no global `__GLX_VENDOR_LIBRARY_NAME`/`__NV_*`** (correct for a laptop where the iGPU drives the display) | `env`, `systemctl --user show-environment` |
| Monitor | `eDP-2` 2560x1600@60, scale 1.6. `HDMI-A-1` scale 1.6 | `lua/monitor.lua` |
| XWayland | `enabled`, `force_zero_scaling = true`, `use_nearest_neighbor = true` | `lua/misc.lua` |
| GPU render pin | Laptop branch: `AQ_DRM_DEVICES=/dev/dri/card1:/dev/dri/card2` (AMD first, NVIDIA second) | `lua/host_env.lua` |
| DRM | `card1` = AMD `0x1002:0x13c0` @ `0000:05:00.0` (renderD128). `card2` = NVIDIA `0x10de:0x2d59` @ `0000:01:00.0` (renderD129) | sysfs, `/dev/dri/by-path` |
| NVIDIA | **RTX 5060 Laptop GPU**, driver **620.70.06**, 8151 MiB | `nvidia-smi` |
| Vulkan ICDs | `nvidia_icd.json` (`libGLX_nvidia.so.0`, API 1.4.357), `radeon_icd.json` (`libvulkan_radeon.so`, API 1.4.363). Implicit layers: `VkLayer_MESA_device_select`, `nvidia_layers.json` (`VK_LAYER_NV_optimus`, enabled only by `__NV_PRIME_RENDER_OFFLOAD=1`) | `/usr/share/vulkan/*` |
| Vulkan order | **GPU0 = RADV "AMD Ryzen 9 9955HX (RADV RAPHAEL_MENDOCINO)" (integrated)**, GPU1 = NVIDIA (discrete) | `vulkaninfo --summary` |
| PRIME helper | `/usr/bin/prime-run` = `__NV_PRIME_RENDER_OFFLOAD=1 __VK_LAYER_NV_optimus=NVIDIA_only __GLX_VENDOR_LIBRARY_NAME=nvidia` | file |
| Terminals | only **kitty** (`/usr/bin/kitty`). Configs exist for alacritty/foot but the binaries are not installed. `$TERMINAL` unset | `which` |
| Tray | `org.kde.StatusNotifierWatcher` is on the session bus, so `QSystemTrayIcon` works. `org.freedesktop.Notifications` is present (mako) and `libnotify` is installed | `busctl --user list` |
| Missing optional tools | `gamescope`, `gamescopectl`, `xdotool` (map renderer "auto"), `source2viewer-cli`, `umu-run` | `which` |

### Proton / runtime inventory

| Build | `version` | `require_tool_appid` | Runtime it needs | Wine path |
|---|---|---|---|---|
| `Proton - Experimental` | `experimental-11.0-20261112-x86_64` | **4183110** | SteamLinuxRuntime_4 | `files/bin/wine` |
| `Proton 11.0` | `proton-11.0-2e-x86_64` | **4183110** | SteamLinuxRuntime_4 | `files/bin/wine` |
| `Proton 8.0` | `proton-8.0-5d` | 1628350 | sniper | **`dist/bin/wine`** (old layout + `proton_dist.tar`) |
| `GE-Proton10-34` | `GE-Proton10-34` | 1628350 | sniper | `files/bin/wine` (+`wine64`) |
| `GE-Proton11-1` | `GE-Proton11-1` | **4183110** | SteamLinuxRuntime_4 | `files/bin/wine` |
| `proton-cachyos-slr` (`/usr/share/steam/compatibilitytools.d`) | `cachyos-11.0-20261015-slr` | **4183110** | SteamLinuxRuntime_4 | `files/bin/wine` |

Both runtimes are installed: `SteamLinuxRuntime_sniper` (depot 3.0.20261021.266025, pressure-vessel 0.20261007.0, glibc 2.31) and
`SteamLinuxRuntime_4` (4.0.20261021.265997, Debian-13 based). Proton 11 `x86_64-unix/*.so` need `GLIBC_2.38` and `GLIBCXX_3.4.29`.
Host glibc is 2.44. pressure-vessel imports the host glibc when it is newer, which is why the sniper pairing
*might* limp along on Arch. Valve does not support it, and the outcome varies between machines.

---

## 2. Line-by-line audit of the code

### 2.1 `dota2tools/core.py`

| Lines | What it does | Assessment on this machine |
|---|---|---|
| 38-39 | DepotDownloader 3.4.0 linux-x64 zip | OK (self-contained .NET single file). Check that newer releases still have the same asset name before bumping. |
| 40-41, 59 | `DEFAULT_DIR`, `STEAM_ROOT=~/.local/share/Steam`, default Proton = `Proton - Experimental/proton` | The path exists. **The default now points at an 11.0/steamrt4 build** (see #1). |
| 45 `LINK_MIN = 1<<20` | ≥1 MiB → symlink, otherwise copy | See §2.1.1 (btrfs). |
| 49-52 | SKIP_DIRS / SHARED_DIRS | Fine. `game/dota_addons` and `content/dota_addons` become **directory symlinks into the native install**. That is intended (shared addons), but it means Hammer writes go straight into `steamapps/common/dota 2 beta/…/dota_addons`. Steam doesn't verify addon folders, so this is acceptable. |
| 128-163 `vdf_text` | Small KeyValues tokenizer | Escapes are collapsed (`\n` → `n`), and an unterminated quote gives `IndexError`. Low risk for `libraryfolders.vdf` / `appmanifest`. |
| 166-222 `appinfo` | v29 (string table) / v28 parser | The local `appinfo.vdf` magic is `0x07564429` = v29, which is supported. A future v30 magic would be parsed as v28 and quietly produce garbage. **Add an explicit magic check** (`raise` on unknown). |
| 225-234 `find_native` | First library that lists app 570 | OK. The native folder here is `steamapps/common/dota 2 beta` (the space is handled by `Path`). |
| 254 `steam_running` | `pgrep -x steam` | OK on Arch/CachyOS (`steam` is the process name). |
| 498-508 `depotdownloader` | Download + unzip | No checksum. Pin a sha256 if this gets hardened. |
| 554-583 `import_client` | Moves `download_depot` output | OK. Uses `os.replace` (same fs). |
| 586-622 `download` | DD per depot | OK. |
| 625-635 `unlink_links` | Removes symlinks before DD writes | Good safety measure (otherwise DD would write through symlinks into Steam's files). |
| 638-702 `link` | Walks the native install, symlinks or copies | See §2.1.1. `shutil.copy2` keeps mtime, and the change check uses `[size, int(mtime)]`. OK. |
| 755-781 `install_app` | Copies the app into `.dota2_tools/app`, writes the launcher and `.desktop` | **The launcher script picks Python itself** (see 2.4) and needs patch P5 for a venv. `.desktop` has `StartupWMClass=dota2-tools`, but on Wayland the Qt app_id is `setDesktopFileName("dota2-workshop-tools")` (gui.py:1286), so the two don't match. Set `StartupWMClass=dota2-workshop-tools`. |
| 791-798 `proton_script` | Falls back to the Experimental appid if the configured one is missing | It falls back to an 11.0/steamrt4 build. Combined with #1 that is a bad fallback. |
| **801-825 `launch_command`** | Env: `STEAM_COMPAT_*`, `SteamAppId=SteamGameId=570`, `STEAM_COMPAT_MOUNTS`. Wraps with `SteamLinuxRuntime_sniper/_v2-entry-point --verb=waitforexitandrun --` | **Bug #1** (hard-coded runtime). **No GPU env**, no `STEAM_COMPAT_SHADER_PATH` (the DXVK/vkd3d caches end up in the prefix and are lost when the prefix is rebuilt). It inherits `os.environ` unfiltered, so from the AppImage `APPDIR/APPIMAGE/ARGV0/OWD` and any `LD_LIBRARY_PATH`/`PYTHONHOME`/`SSL_CERT_FILE` the AppRun sets would leak into pressure-vessel and the Proton **python** script. From the source launcher, `PYTHONPATH=<repo>` leaks. I have not verified this against a real AppImage build, but scrubbing is cheap (P2). |
| 828-837 `game_command` | `dota2cfg.exe -steam -dx11` or `dota2.exe -steam -tools -nop4 [-addon] [-vconsole] [+dota_launch_custom_game]` | OK. `-dx11` means DXVK, so the DXVK filters apply. Don't add `-vulkan` for the tools (Hammer's viewport and the asset browser are tested on D3D11). |
| 840-849 `open_vconsole` | `terminal.command(setting, argv)` with stdout/stderr → DEVNULL | If the terminal fails to start, the user sees nothing. Log the error instead. |
| **864-889 `proton_run`** | See §2.2 | **Bug #3**. |
| 892-899 `resource_compile` | `ok` = rc 0 + `" 0 failed"` + `" compiled"` | Parsing output text is brittle but acceptable. |
| 926-928 `winpath` | `Z:` + backslashes | OK. Wine maps `Z:` → `/`, and the symlinked paths resolve. |
| 970-1002 `add_to_steam` | Writes `shortcuts.vdf` (Steam must be closed) | Not exercised here (we must not touch Steam files). It keeps a `.vdf.bak`. OK. |

#### 2.1.1 Btrfs: `shutil.copy2` vs `cp --reflink=auto`, symlink vs reflink

* **Copies (<1 MiB):** CPython 3.14's `shutil.copyfile` tries `os.copy_file_range()` first (`_USE_CP_COPY_FILE_RANGE`, lines 59/324-334), then `sendfile`.
  When source and destination are on the same btrfs filesystem, the kernel's `vfs_copy_file_range` uses `remap_file_range` (clone) first.
  So **`copy2` already reflinks on this machine.** `cp --reflink=auto` would add a subprocess per file (tens of thousands of small files) and save nothing. **Leave `copy2` alone.**
* **Symlinks (≥1 MiB):** they have two real downsides.
  1. A Windows tool that opens a ≥1 MiB base-game file for writing writes **into Steam's file**, and Steam's "verify" flags it. Today that is mitigated only by convention.
  2. Wine reports the symlink's *target* attributes. That is usually fine, but some Source 2 tools `stat`/`MoveFileEx` files next to the originals. With `vpk` files that is OK, with loose content it is risky.
* **Reflink option (P4):** `ioctl(FICLONE)` each ≥1 MiB file. Shared extents (zstd-compressed extents are shared as they are) cost ~0 extra space until one side changes.
  When Steam updates Dota, it writes *new* files. The tools' clones keep the old extents until `link()` runs again (it already runs on every update), so space use doubles **only for the changed files, and only until the relink**.
  Fall back to a symlink on `EXDEV`/`EOPNOTSUPP`/`EINVAL` (ext4, cross-filesystem libraries).
  Bookkeeping: record `{"kind":"reflink","src":[size,mtime]}` and treat it like `copy` for change detection.

### 2.2 `core.proton_run()` lines 864-889 — DXVK with no display, hybrid pitfalls

```python
env = dict(os.environ, STEAM_COMPAT_DATA_PATH=..., STEAM_COMPAT_CLIENT_INSTALL_PATH=..., PROTON_USE_XALIA="0",
           __GLX_VENDOR_LIBRARY_NAME="mesa", LIBGL_ALWAYS_SOFTWARE="1", GALLIUM_DRIVER="llvmpipe")
env.pop("DISPLAY"); env.pop("WAYLAND_DISPLAY")
if not (prefix/"pfx"/"system.reg").exists():
    subprocess.run([script, "run", "cmd", "/c", "exit"], ..., capture_output=True)   # rc ignored
wine = Path(script).parent / "files" / "bin" / "wine"                               # Proton 8.0 = dist/
env.update(WINEPREFIX=..., WINEDEBUG="-all", WINEDLLOVERRIDES="dxgi,d3d11,d3d10core,d3d9,d3d12,d3d12core=n,b")
```

Findings:

1. **The GL variables have no effect on DXVK.** `__GLX_VENDOR_LIBRARY_NAME=mesa`, `LIBGL_ALWAYS_SOFTWARE=1` and `GALLIUM_DRIVER=llvmpipe` only steer GLVND/Mesa **OpenGL**.
   DXVK is Vulkan: it still loads **both** ICDs (RADV and NVIDIA) and, by DXVK's discrete-first ordering, will pick the **RTX 5060**.
   The variables are harmless. They only matter if DXVK fails and Wine falls back to wined3d (which then gets llvmpipe and still has no display).
2. **Hybrid pitfall: every resourcecompile wakes the dGPU** from RTD3, which costs latency and battery.
   For texture/material compiles the iGPU is plenty. For map compiles with lighting (vrad3 bakes on the GPU) you want NVIDIA.
   **Make the choice explicit**: `DXVK_FILTER_DEVICE_NAME="RTX 5060"` (or `"RADV"`) plus `VKD3D_FILTER_DEVICE_NAME` for d3d12.
   Optionally `VK_DRIVER_FILES=/usr/share/vulkan/icd.d/radeon_icd.json` stops the NVIDIA ICD from loading at all.
   `VK_DRIVER_FILES` is the current loader name; `VK_ICD_FILENAMES` is the legacy name. Set both for older loaders.
3. **No display is OK for the NVIDIA Vulkan ICD** (it creates headless devices fine) and for RADV.
   The DXVK instance needs `VK_KHR_surface`, which the loader always exposes, so `CreateDXGIFactory` works with `DISPLAY` removed. That matches upstream's experience.
4. **The prefix-creation return code is ignored, so failures are silent.** If `proton run` fails (wrong runtime assumptions, a missing `default_pfx`, etc.), the next `wine` call auto-creates a **plain Wine prefix with no DXVK/vkd3d DLLs**.
   `dxgi=n,b` then finds no native dxgi and falls back to builtin wined3d, which tries OpenGL with no display, which gives **"Failed to create the DXGI Factory"**.
   Fix: check `rc`, check `pfx/drive_c/windows/system32/dxgi.dll` *and* `d3d11.dll` (Proton puts the DXVK copies there), and raise a clear error.
5. **Stale DXVK after a Proton update:** the `system.reg` existence check never re-runs `proton run`. When Proton is updated, `rc_prefix` keeps the *old* DXVK/vkd3d DLLs while the Wine binaries are new.
   Proton writes `STEAM_COMPAT_DATA_PATH/version`. Re-run `proton run` whenever that differs from `<proton>/version`.
6. **The Proton 8.0 layout** (`dist/bin/wine`, and `proton_dist.tar` must be extracted first by running `proton` once) crashes with `FileNotFoundError`. Resolve `files/` → `dist/`.
7. Running `wine` directly **outside** the SLR means Proton 11's steamrt4-built binaries run against host libraries. On CachyOS (glibc 2.44, current libstdc++) that is fine in practice.
   It is the same arrangement every non-SLR Proton user (e.g. `proton-cachyos` without `-slr`) relies on.
8. The output filter drops `info:/warn:/err:/fixme:` lines and `lsfg-vk`/`ntsync` noise. That is fine, but `err:` lines from DXVK are exactly what you want when the DXGI factory fails.
   Keep them when `rc != 0` or the summary is missing.

### 2.3 `dota2tools/proton.py`

| Lines | Finding |
|---|---|
| 22-23 | `RECOMMENDED = 1493710` (Experimental), `SNIPER = 1628350`. **Missing `SLR4 = 4183110`** (and `SOLDIER = 1391110` for completeness). |
| 53-75 `installed` | Enumerates Steam builds plus both `compatibilitytools.d` locations. `proton-cachyos-slr` shows up as `custom: False` (system dir, so not removable). Correct. |
| 99-111 `runtime_installed` / `runtime_entry` | **Hard-coded `SteamLinuxRuntime_sniper/_v2-entry-point`** → bug #1. |
| 131-139 `problems` | Only checks for sniper. With an 11.x build selected it reports "OK" and then launches the wrong container. |
| 163-195 `install_ge` | `tarfile.extractall(filter="data")`: good, and the 3.14 default anyway. sha512 is verified. Unauthenticated GitHub API (60 req/h) is fine. |

### 2.4 `dota2-tools` (shell launcher) and packaging

* `for c in /usr/bin/python3 python3` + "has PySide6 or PyQt6" probe. **On this machine neither interpreter has Qt**, so it falls back to `python3`. The CLI works (stdlib only); **the GUI fails**.
  The `.desktop` entry and `~/.local/share/dota2-workshop-tools/dota2-tools` → `.dota2_tools/app/dota2-tools` follow the same path → patch P5.
* `PYTHONPATH="$here…"` is exported into the whole process tree, including Proton's own python script inside the container. It is harmless today (no module-name clashes), but scrub it in `launch_command`.
* `packaging/appimage/build.sh`: python-appimage, **Python 3.12**, manylinux_2_28, prunes QML/Quick. `requirements.txt`: `PySide6-Essentials numpy pillow opencv-python-headless`.
  The AppImage would sidestep the PySide6 problem. It needs FUSE2 (`fuse2` package) or `APPIMAGE_EXTRACT_AND_RUN=1`.
* `entrypoint.sh` runs `python -I` (isolated): good, user site-packages can't interfere.
* CI lints with pyflakes on 3.12. I reproduced a clean pyflakes run locally on 3.14.

**GUI deps on 3.14:** `uv pip compile --python-version 3.14 --only-binary :all:` resolves `pyside6-essentials==6.9.3`, `numpy==2.5.5`, `pillow==13.0.0`,
`opencv-python-headless==5.1.0.95` as wheels. PySide6 wheels are `abi3`, so the resolver accepts them, but upstream only *tests* 3.12.
**Recommendation: build the venv with uv's managed CPython 3.12.13 (already installed).**

```bash
uv venv --python 3.12 ~/dota2-arcade-linux/.venv-d2tools
uv pip install --python ~/dota2-arcade-linux/.venv-d2tools/bin/python \
    PySide6-Essentials numpy pillow opencv-python-headless
# run from source without touching system python:
PYTHONPATH=~/dota2-arcade-linux/research/repos/dota2-tools-linux \
    ~/dota2-arcade-linux/.venv-d2tools/bin/python -m dota2tools --help
```

(System Qt alternative: `pacman -S pyside6` gives native-looking widgets. The audit brief asked for an isolated venv, hence uv.)

### 2.5 `dota2tools/terminal.py`

* `detect()`: `$TERMINAL` (unset) → `DESKTOP_TERMINALS[XDG_CURRENT_DESKTOP]` (**no `Hyprland` key**) → the first installed entry in dict order.
  konsole, gnome-terminal, … are absent, so it returns **`kitty`**, giving `["kitty", <argv>]`. That works.
* It doesn't use the user's kitty config (`~/.config/kitty/` is empty; the real config is `~/.config/hypr/kitty/kitty.conf`, used via `~/.config/hypr/scripts/kitty`), so the VConsole window opens unthemed and tiled.
* `qterminal` is listed under LXQt but missing from `TERMINALS`. It still works through the "unknown terminal → `-e`" path, so this is cosmetic.
* `command()`: `{}` templates go through `shlex.split`, so **`~` is not expanded**. Use absolute paths in the setting.
* **Settings fix that needs no code change** (`.dota2_tools/settings.json`, edit only when nothing is running):
  `"terminal": "kitty --class kitty-float --config /home/jakeshea/.config/hypr/kitty/kitty.conf"`
  With more than one token and no `{}`, `command()` returns `parts + argv` (no `-e`), which is correct for kitty. The `kitty-float` class picks up the existing `floating-terminals` rule.

### 2.6 `dota2tools/gui.py` (launch-relevant parts)

* 641-666 `launch`: `logf = open(game.log, "w")` is never closed (one fd leak per launch). The process starts with `start_new_session=True`, which is good: the tools survive if the launcher dies.
* 688-714 `to_tray`: the SNI watcher is present, so the launcher really hides to the tray. The fallback `showMinimized()` is a **no-op on Hyprland** (there is no minimize), but that path isn't taken here.
* 1282-1294 `main`: `setDesktopFileName("dota2-workshop-tools")` only once the .desktop exists. Before install, the Wayland app_id falls back to the interpreter/exe name. The window rules in §5 cover both.

### 2.7 `dota2tools/sfmauto.py` / `rendertab.py` (map renderer "auto")

* Needs `gamescope`, `gamescopectl`, `xdotool`. **None are installed** (`pacman -S gamescope xdotool`; `gamescopectl` ships with gamescope).
* `gamescope --backend headless` on a hybrid laptop picks *its own* Vulkan device. Add `--prefer-vk-device 10de:2d59` (NVIDIA) so gamescope and the DXVK inside it use the same GPU.
  If they differ, PRIME copies happen inside a headless compositor, which is slow and sometimes black.
* The gamescope child inherits `env` from `launch_command`. Once P1/P2 land, the runtime and GPU variables flow through. gamescope must wrap *outside* the SLR wrapper (it already does: `gamescope -- sh -c … <cmd>`).

### 2.8 Other modules

`builds.py`, `cli.py`, `dmxbin.py`, `lightbake.py`, `mapinfo.py`, `maprender.py`, `pngfast.py`, `rendertab.py`, `tiles.py`, `vconsole.py`, `prerun/*.py`:
these are pure Python, file formats or image work. I found nothing specific to this machine. `mapinfo.py` needs `source2viewer-cli` (AUR, not installed).
They use only `ThreadPoolExecutor` (no multiprocessing), so the 3.14 start-method change doesn't apply. No deprecated or removed APIs.

---

## 3. GPU offload: what to set so `dota2cfg.exe`, `dota2.exe -tools`, `hammer`, `resourcecompiler` use the RTX 5060

Desktop session: AMD iGPU drives eDP-2 (`AQ_DRM_DEVICES=card1:card2`), and NVIDIA is a PRIME render-offload source. Under Proton + pressure-vessel:

| Variable | Value | Why |
|---|---|---|
| `__NV_PRIME_RENDER_OFFLOAD` | `1` | Turns on `VK_LAYER_NV_optimus` (that is its `enable_environment`) and NVIDIA GLX offload. pressure-vessel passes it through and imports the host NVIDIA layer JSONs. |
| `__VK_LAYER_NV_optimus` | `NVIDIA_only` | Hides RADV from Vulkan clients, so DXVK, vkd3d-proton, winevulkan (`-vulkan`) and Source 2's own device pick all agree. |
| `__GLX_VENDOR_LIBRARY_NAME` | `nvidia` | Covers any GL path: CEF/overlay, and the wined3d fallback if DXVK ever fails. |
| `DXVK_FILTER_DEVICE_NAME` | `RTX 5060` | A substring of `NVIDIA GeForce RTX 5060 Laptop GPU`. A belt-and-braces fix for DXVK (D3D11, which the tools use with `-dx11`). |
| `VKD3D_FILTER_DEVICE_NAME` | `RTX 5060` | The same for d3d12 (vkd3d-proton). |
| `MESA_VK_DEVICE_SELECT` | `10de:2d59` | Only matters if the optimus filter isn't active. It makes the Mesa device-select layer order NVIDIA first. |
| *(don't set)* | `DRI_PRIME` | Mesa-only and pointless for the NVIDIA proprietary ICD. With `NVIDIA_only` it is redundant. |
| *(don't set)* | `GBM_BACKEND=nvidia-drm` / `VK_DRIVER_FILES=nvidia_icd.json` | `host_env.lua` already notes that `GBM_BACKEND` is wrong on this hybrid laptop. `VK_DRIVER_FILES` pointing only at NVIDIA can break presentation to an AMD-driven XWayland on some driver versions; the optimus layer is the supported route. |

Presentation path: Wine/winex11 → XWayland (served by Hyprland on the AMD GPU) → NVIDIA renders and the driver does the PRIME copy.
That is supported on 620.xx with `__NV_PRIME_RENDER_OFFLOAD=1`. Hyprland's `cursor.no_hardware_cursors = 2` (auto) already handles the NVIDIA multi-GPU cursor case.

For the **headless** `proton_run()` (resourcecompiler/dmxconvert): use `DXVK_FILTER_DEVICE_NAME`/`VKD3D_FILTER_DEVICE_NAME` only.
The PRIME variables are irrelevant without a display. Default to `RTX 5060` for map and lighting compiles; an "iGPU" setting (`RADV`) keeps the dGPU asleep for material and texture compiles.

Verification (no Steam needed, read-only): `__NV_PRIME_RENDER_OFFLOAD=1 __VK_LAYER_NV_optimus=NVIDIA_only vulkaninfo --summary` should list only the NVIDIA GPU.
For a launched session: set `DXVK_LOG_LEVEL=info DXVK_LOG_PATH=<tools>/.dota2_tools/` and check `dota2_d3d11.log` / `dota2_dxgi.log` for the `Found device: NVIDIA GeForce RTX 5060 Laptop GPU` and `Using adapter` lines.

---

## 4. Proton selection

### 4.1 Recommendation table (for this machine, today)

| Choice | Runtime | Upstream code as is | After P1 | Notes |
|---|---|---|---|---|
| **GE-Proton10-34** | sniper ✔ (matches the hard-coded runtime) | **Recommended now** | Good | Recent 10.x lsteamclient, DXVK 2.x, vkd3d-proton, dxvk-nvapi. It carries protonfixes. GE still works if `SteamGameId=570` triggers a fix for the *game*. |
| Proton - Experimental (11.0-20261112) | needs SLR4 | ✘ mismatched container (README's "known good" is out of date) | **Recommended** (upstream default, newest Steam API surface) | Re-test the README claim after P1. |
| Proton 11.0 (11.0-2e) | needs SLR4 | ✘ | Should behave like Experimental (the scripts differ only in quirks, §0 #2) | The README's "can't create prefix" was most likely the container mismatch or the silent `proton_run` failure (#3). |
| proton-cachyos-slr (11.0-20261015) | needs SLR4 | ✘ | OK. CachyOS-tuned (znver builds, ntsync). Fine for the GPU path, but not what upstream tested | Ships `protonfixes`. |
| GE-Proton11-1 | needs SLR4 | ✘ | OK | |
| Proton 8.0 (8.0-5d) | sniper | Partially: the launch works, **`proton_run` crashes (`dist/` layout)** | Not recommended | The README says 9.0 already "lacks a Steam API Dota needs", and 8.0 is older still. |
| Container off (`"container": false`) | host | Works with any build | n/a | Unsupported by Valve. On CachyOS the host libraries are newer than steamrt4, so it usually works. Use it as a quick A/B test, not as the default. |

### 4.2 Why "11.0 can't create the tools' prefix" (evidence)

* `diff "Proton 11.0/proton" "Proton - Experimental/proton"`: **no changes to `setup_prefix`, `default_pfx` or the `tracked_files` logic**.
  The only differences are the NVAPI `/proc/modules` auto-disable, `nvngx_update.exe`, `igdext64.dll`, extra per-appid quirks, `PROTON_USE_WOW64` read from `self.env`, and `FEX_DISKCACHE`.
  So the *current* Experimental and 11.0 will create prefixes the same way.
* Both `toolmanifest.vdf` files say `require_tool_appid "4183110"`. Steam runs them in **SteamLinuxRuntime_4**. dota2-tools runs them in **sniper**. Their unix-side libraries need `GLIBC_2.38`, and sniper ships 2.31.
  On hosts where pressure-vessel does *not* swap in a newer host glibc (or where another steamrt4-only library is needed), `wineboot` inside the container dies and the prefix is never created.
  When the README was written, Experimental was presumably still sniper-based, so the "Experimental works, 11.0 doesn't" observation fits this.
* On the CLI path (`proton_run`), the ignored `rc` turns any such failure into a later, misleading DXGI error (§2.2-4).

### 4.3 A test I deliberately did not run

Running the container writes into `SteamLinuxRuntime_*/var/` (Steam files), and the brief forbids that. When it is allowed, this A/B test proves P1 using a throwaway prefix:

```bash
S=~/.local/share/Steam; P="$S/steamapps/common/Proton - Experimental/proton"
for RT in SteamLinuxRuntime_sniper SteamLinuxRuntime_4; do
  T=$(mktemp -d); STEAM_COMPAT_CLIENT_INSTALL_PATH=$S STEAM_COMPAT_DATA_PATH=$T \
  "$S/steamapps/common/$RT/_v2-entry-point" --verb=waitforexitandrun -- "$P" waitforexitandrun cmd /c exit
  echo "$RT rc=$? dxgi=$(ls $T/pfx/drive_c/windows/system32/dxgi.dll 2>/dev/null)"; done
```

(My static soname comparison in `scratch/soname_check.py` was **inconclusive**: the runtime's deduplicated `files/` tree has no soname symlinks. I disregarded it.)

---

## 5. Hyprland: window rules, DPI and XWayland for Hammer and the Workshop Tools

### 5.1 What the tools look like to Hyprland

* All tools windows are **XWayland** (winex11) with class **`steam_app_570`**: Proton's winex11 derives WM_CLASS from `SteamGameId`, and `launch_command` sets it to 570.
  That covers the main tools window, Hammer, Material Editor, Asset Browser, Particle Editor, Model Doc, dialogs and popups.
  Before writing permanent rules, confirm with `hyprctl clients | grep -iE 'class|title'` while the tools are running.
* The native Linux Dota keeps class `dota2`. The existing `immediate` rule (`^(dota2)$`) only affects the native client, which is correct.
* `content = "game"` rules won't fire (XWayland/Wine sends no content-type), which is also correct: tearing in an editor is undesirable.
* The launcher (PySide6) is native Wayland with app_id `dota2-workshop-tools` (or the interpreter name before install).

### 5.2 Scaling: the main problem

With `force_zero_scaling = true` at 1.6×, XWayland clients get 2560x1600 physical pixels and no scaling. Hammer's Qt UI renders at 96 DPI, so it is sharp but about 62% of the intended size.
Options, in order of preference:

1. **Wine DPI in the tools prefix: 144 (1.5×) or 154 (1.6×).** winex11 reports it, and Valve's Windows-Qt5 tools scale fonts and most widgets from the system DPI.
   Apply with Proton's wine against `.dota2_tools/prefix/pfx` while the tools are **not running** (don't do this while the folder is being installed):
   `WINEPREFIX=…/.dota2_tools/prefix/pfx "<proton>/files/bin/wine" reg add 'HKCU\Control Panel\Desktop' /v LogPixels /t REG_DWORD /d 144 /f`
   As a code change: add a `"dpi": 144` setting and apply it in `launch_command` once per prefix (P2).
2. **`QT_SCALE_FACTOR=1.5`** in the launch env. Wine passes Unix env vars into the Windows process, and Windows Qt honours `QT_SCALE_FACTOR`.
   That gives uniform layout scaling, at the cost of slightly soft icons. Don't stack it with option 1 at full value; pick one, or use DPI 120 + `QT_SCALE_FACTOR=1.25`.
3. Leave it 1:1. This is best for Hammer's 3D viewport (native pixels), but the UI is tiny. It suits an external monitor at scale 1.
4. Experimental Wine-Wayland (`winewayland.drv`). `PROTON_ENABLE_WAYLAND=1` is honoured by **GE-Proton10-34, GE-Proton11-1 and proton-cachyos-slr** (verified by grep; GE also has `PROTON_WAYLAND_MONITOR`). It is **absent** from Valve's `Proton - Experimental` and `Proton 11.0` scripts.
   Fractional scaling works there, but Qt popup positioning, cursor warps and multi-window tools are flaky. **Not recommended for Hammer.**

**Never** use `xwayland.force_zero_scaling = false` globally just for this: it would blur every XWayland app at 1.6×.

Guard: strip `QT_QPA_PLATFORM`, `QT_PLUGIN_PATH`, `QT_STYLE_OVERRIDE` and `QT_QPA_PLATFORMTHEME` from the env passed to Proton. Windows Qt would try to honour a host `QT_QPA_PLATFORM=wayland` and abort.
None are set today, but users often add `QT_QPA_PLATFORM=wayland` to Hyprland env.

### 5.3 Proposed rules (Lua; append to `~/.config/hypr/lua/window_rules.lua` after verifying the class)

```lua
-- ─── Dota 2 Workshop Tools (Proton/XWayland; class from SteamGameId=570) ───
-- Editors, not games: no tearing, no VRR games, keep rendering when on another workspace (long compiles, vconsole output).
hl.window_rule({
    name             = "d2wt-editor",
    match            = { class = "^(steam_app_570)$" },
    immediate        = false,
    no_anim          = true,
    no_blur          = true,
    no_shadow        = true,
    opaque           = true,
    render_unfocused = true,
})
-- Main tools window / Hammer: big, tiled is fine; but the startup splash and "Asset Browser" popups float.
hl.window_rule({
    name   = "d2wt-popups-float",
    match  = { class = "^(steam_app_570)$", title = "^(Dota 2 Workshop Tools|Open|Save.*|Select.*|Confirm.*|Warning|Error|Compile.*|Build.*|Preferences.*)$" },
    float  = true,
    center = true,
})
-- Untitled transient Qt menus/tooltips from Wine: never steal focus (complements the generic fix-xwayland-drags rule).
hl.window_rule({
    name     = "d2wt-transients",
    match    = { class = "^(steam_app_570)$", title = "^$", float = true },
    no_focus = true,
})
-- Launcher (PySide6, native Wayland)
hl.window_rule({
    name  = "d2wt-launcher",
    match = { class = "^(dota2-workshop-tools|dota2-tools)$" },
    float = true, size = "1100 760", center = true,
})
```

Notes:

* `suppress-maximize-events` (`class .*`) already exists. Hammer asks to be maximized on start; if you want it maximized, add `fullscreen_state = "1 0"` to `d2wt-editor`, or maximize it by hand once.
* **Pointer:** Hammer's viewport mouse-look uses `XGrabPointer` + warps. XWayland emulates warps through pointer-constraints while the cursor is grabbed and hidden, which works on 0.57.
  If the camera "snaps", try `cursor { no_warps = false }` (the default) and **do not** add `confine_pointer` (the Elden Ring note in the user's config describes the same issue).
* Keep `misc.render_unfocused_fps = 30` (already set). It throttles a tools viewport that is visible but unfocused.
* Workspace: consider `workspace = "special:d2wt"` or a fixed workspace for `steam_app_570` so the many tool windows don't scatter.

---

## 6. Patches (proposed; not applied, since the upstream checkout is read-only for this audit)

### P1 — runtime from the Proton's toolmanifest (fixes bug #1)

```diff
--- a/dota2tools/proton.py
+++ b/dota2tools/proton.py
@@
 RECOMMENDED = 1493710          # Proton Experimental
-SNIPER = 1628350               # Steam Linux Runtime 3.0 (sniper)
+SOLDIER = 1391110              # Steam Linux Runtime 2.0 (soldier)
+SNIPER = 1628350               # Steam Linux Runtime 3.0 (sniper)
+SLR4 = 4183110                 # Steam Linux Runtime 4.0 (Proton 11+)
+RUNTIME_DIRS = {SOLDIER: "SteamLinuxRuntime_soldier", SNIPER: "SteamLinuxRuntime_sniper",
+                SLR4: "SteamLinuxRuntime_4"}
+RUNTIME_NAMES = {SOLDIER: "Steam Linux Runtime 2.0 (soldier)", SNIPER: "Steam Linux Runtime 3.0 (sniper)",
+                 SLR4: "Steam Linux Runtime 4.0"}
+
+
+def required_runtime(proton_script):
+    """The runtime appid a Proton build declares (toolmanifest.vdf require_tool_appid), or None
+    for a build meant to run on the host (e.g. proton-cachyos without -slr)."""
+    try:
+        man = core.vdf_text((Path(proton_script).parent / "toolmanifest.vdf").read_text()).get("manifest", {})
+        return int(man["require_tool_appid"]) if "require_tool_appid" in man else None
+    except (OSError, ValueError, KeyError):
+        return SNIPER
@@
-def runtime_installed(steam):
-    """Whether the Steam Linux Runtime (sniper) the tools run in is there."""
-    return any((lib / "steamapps" / "common" / "SteamLinuxRuntime_sniper" / "_v2-entry-point").exists()
-               for lib in libraries(steam))
-
-
-def runtime_entry(steam):
-    """The sniper runtime's entry point, or None."""
-    for lib in libraries(steam):
-        p = lib / "steamapps" / "common" / "SteamLinuxRuntime_sniper" / "_v2-entry-point"
-        if p.exists():
-            return p
-    return None
+def runtime_entry(steam, appid=SNIPER):
+    """The entry point of the runtime `appid`, or None."""
+    folder = RUNTIME_DIRS.get(appid)
+    for lib in libraries(steam) if folder else []:
+        p = lib / "steamapps" / "common" / folder / "_v2-entry-point"
+        if p.exists():
+            return p
+    return None
+
+
+def runtime_installed(steam, appid=SNIPER):
+    return runtime_entry(steam, appid) is not None
@@ def problems(tools):
-    if s.get("container", True) and not runtime_installed(tools.steam):
-        out.append(("The Steam Linux Runtime 3.0 (sniper) is not installed", SNIPER))
+    rt = required_runtime(core.proton_script(tools))
+    if s.get("container", True) and rt and not runtime_installed(tools.steam, rt):
+        out.append((f"The {RUNTIME_NAMES.get(rt, rt)} this Proton needs is not installed", rt))
     return out
--- a/dota2tools/core.py
+++ b/dota2tools/core.py
@@ def launch_command(tools, exe="dota2.exe", args=()):
-    cmd = [proton_script(tools), "waitforexitandrun", str(bindir / exe)] + list(args)
-    sniper = proton.runtime_entry(steam)
-    if sniper and s.get("container", True):
-        cmd = [str(sniper), "--verb=waitforexitandrun", "--"] + cmd
+    script = proton_script(tools)
+    cmd = [script, "waitforexitandrun", str(bindir / exe)] + list(args)
+    rt = proton.required_runtime(script)
+    entry = proton.runtime_entry(steam, rt) if rt else None
+    if entry and s.get("container", True):
+        cmd = [str(entry), "--verb=waitforexitandrun", "--"] + cmd
```

`cli.py` `proton runtime` should install `required_runtime(proton_script(tools))` instead of `SNIPER`, and `proton list` should show each build's runtime.

### P2 — clean env + GPU selection + DPI/shader cache in `launch_command`

```diff
+# Host variables that must not reach Proton / the Windows tools.
+ENV_SCRUB = ("PYTHONPATH", "PYTHONHOME", "QT_QPA_PLATFORM", "QT_PLUGIN_PATH", "QT_STYLE_OVERRIDE",
+             "QT_QPA_PLATFORMTHEME", "APPDIR", "APPIMAGE", "ARGV0", "OWD")
+GPU_ENV = {
+    "nvidia": {"__NV_PRIME_RENDER_OFFLOAD": "1", "__VK_LAYER_NV_optimus": "NVIDIA_only",
+               "__GLX_VENDOR_LIBRARY_NAME": "nvidia"},
+    "igpu": {"DRI_PRIME": "0"},
+    "auto": {},
+}
@@ DEFAULT_SETTINGS
+    # GPU for the tools on hybrid laptops: auto | nvidia | igpu; device: DXVK/VKD3D name filter.
+    "gpu": {"mode": "auto", "device": ""},
+    # Extra environment for the tools (e.g. {"QT_SCALE_FACTOR": "1.5"}); dpi: Wine LogPixels (0: leave).
+    "env": {}, "dpi": 0,
@@ def launch_command(tools, exe="dota2.exe", args=()):
-    env = dict(os.environ,
+    base = {k: v for k, v in os.environ.items() if k not in ENV_SCRUB}
+    if APPIMAGE:                     # the AppImage's own libraries must not leak into Proton
+        base.pop("LD_LIBRARY_PATH", None)
+    g = s.get("gpu", {})
+    env = dict(base, **GPU_ENV.get(g.get("mode", "auto"), {}),
+               STEAM_COMPAT_SHADER_PATH=str(tools.meta / "shadercache"),
                STEAM_COMPAT_CLIENT_INSTALL_PATH=str(steam),
@@
+    if g.get("device"):
+        env.setdefault("DXVK_FILTER_DEVICE_NAME", g["device"])
+        env.setdefault("VKD3D_FILTER_DEVICE_NAME", g["device"])
+    env.update({k: str(v) for k, v in s.get("env", {}).items()})
```

Settings for this laptop: `"gpu": {"mode": "nvidia", "device": "RTX 5060"}`, plus either `"dpi": 144` or `"env": {"QT_SCALE_FACTOR": "1.5"}`.
For the DPI value, write the registry key once with P3's `_wine()` helper before the first launch (`reg add … LogPixels`).

### P3 — robust `proton_run`

```diff
 def proton_run(tools, exe, args, prefix_name="cli_prefix"):
     script = proton_script(tools)
+    pdir = Path(script).parent
+    files = pdir / "files" if (pdir / "files").is_dir() else pdir / "dist"   # Proton <= 8: dist/
     prefix = tools.meta / prefix_name
     prefix.mkdir(parents=True, exist_ok=True)
     env = dict(os.environ, STEAM_COMPAT_DATA_PATH=str(prefix),
                STEAM_COMPAT_CLIENT_INSTALL_PATH=str(tools.steam), PROTON_USE_XALIA="0",
                __GLX_VENDOR_LIBRARY_NAME="mesa", LIBGL_ALWAYS_SOFTWARE="1", GALLIUM_DRIVER="llvmpipe")
     env.pop("DISPLAY", None)
     env.pop("WAYLAND_DISPLAY", None)
-    if not (prefix / "pfx" / "system.reg").exists():
-        subprocess.run([script, "run", "cmd", "/c", "exit"], cwd=tools.win64, env=env, capture_output=True)
-    wine = Path(script).parent / "files" / "bin" / "wine"
+    dev = tools.settings.get("gpu", {}).get("compile_device", "RTX 5060")   # "RADV": keep the dGPU asleep
+    if dev:
+        env.update(DXVK_FILTER_DEVICE_NAME=dev, VKD3D_FILTER_DEVICE_NAME=dev)
+    want = (pdir / "version").read_text().strip() if (pdir / "version").exists() else ""
+    have = (prefix / "version").read_text().strip() if (prefix / "version").exists() else ""
+    sys32 = prefix / "pfx" / "drive_c" / "windows" / "system32"
+    if not (prefix / "pfx" / "system.reg").exists() or have != want or not (sys32 / "dxgi.dll").exists():
+        p = subprocess.run([script, "run", "cmd", "/c", "exit"], cwd=tools.win64, env=env,
+                           capture_output=True, text=True, errors="replace")
+        if p.returncode != 0 or not (sys32 / "dxgi.dll").exists() or not (sys32 / "d3d11.dll").exists():
+            raise SystemExit(f"Proton could not set up {prefix} (rc {p.returncode}); last lines:\n"
+                             + "\n".join((p.stdout + p.stderr).splitlines()[-15:]))
+    wine = files / "bin" / "wine"
```

Also keep `err:` lines when `rc != 0` or the compile summary is missing (§2.2-8).

### P4 — optional btrfs/XFS reflinks instead of symlinks for ≥1 MiB files

```diff
+import errno, fcntl
+FICLONE = 0x40049409
+
+def reflink(src, dst):
+    """Copy-on-write clone (btrfs/XFS); False where the filesystem can't."""
+    tmp = dst.with_name(dst.name + ".d2t-tmp")
+    try:
+        with open(src, "rb") as fs, open(tmp, "wb") as fd:
+            fcntl.ioctl(fd.fileno(), FICLONE, fs.fileno())
+        shutil.copystat(src, tmp)
+        os.replace(tmp, dst)
+        return True
+    except OSError as e:
+        tmp.unlink(missing_ok=True)
+        if e.errno in (errno.EXDEV, errno.EOPNOTSUPP, errno.EINVAL, errno.ENOTTY):
+            return False
+        raise
@@ def link(tools, native, ui=None):
-            if st.st_size >= LINK_MIN:
+            if st.st_size >= LINK_MIN and tools.settings.get("reflink", True):
+                sig = [st.st_size, int(st.st_mtime)]
+                if entry and entry.get("kind") == "reflink" and entry.get("src") == sig and dst.is_file() \
+                        and not dst.is_symlink():
+                    links[rel] = entry; continue
+                if dst.is_symlink():
+                    dst.unlink()
+                if reflink(src, dst):
+                    links[rel] = {"kind": "reflink", "src": sig}; made += 1; continue
+            if st.st_size >= LINK_MIN:
                 ...existing symlink path...
```

`unlink_links()` must also remove `kind == "reflink"` entries before DepotDownloader runs. Otherwise DD's in-place writes go to a *clone*, which is harmless but defeats DD's manifest diffing.
Expected cost on this machine: metadata only (the shared extents stay zstd-compressed).

### P5 — launcher honours a venv / explicit interpreter

```diff
--- a/dota2-tools
+++ b/dota2-tools
-py=""
-for c in /usr/bin/python3 python3; do
+py=""
+for c in "${DOTA2_TOOLS_PYTHON:-}" "$here/.venv/bin/python" "$here/../venv/bin/python" /usr/bin/python3 python3; do
+  [ -n "$c" ] || continue
```

`install_app()` already copies the repo to `.dota2_tools/app/`. Create the venv at `.dota2_tools/venv` (picked up via `$here/../venv`), or export `DOTA2_TOOLS_PYTHON` in the generated launcher.
Also fix `.desktop`: `StartupWMClass=dota2-workshop-tools`.

### P6 — terminal detection for wlroots/Hyprland desktops

```diff
-DESKTOP_TERMINALS = {"KDE": ["konsole"], ...
+DESKTOP_TERMINALS = {"KDE": ["konsole"], "Hyprland": ["kitty", "foot", "alacritty", "ghostty", "wezterm"],
+                     "sway": ["foot", "alacritty", "kitty"], "niri": ["alacritty", "foot", "kitty"], ...
+    "qterminal": ["qterminal", "-e"],
```

### P7 — README correction

Replace the Proton note with: *"Use a Proton whose runtime is installed. Proton 11.x / Experimental-11 need **Steam Linux Runtime 4.0**, and Proton 8–10 / GE-Proton10 need **3.0 (sniper)**. The launcher reads this from the build's `toolmanifest.vdf`."*

---

## 7. Action list for this project (ordered)

1. **Now, without patches:** in settings choose `GE-Proton10-34` (runtime matches), *or* keep Experimental with `"container": false` as a quick A/B test.
2. Build the GUI venv with `uv venv --python 3.12` (§2.4) and launch via `PYTHONPATH=<repo> <venv>/bin/python -m dota2tools`, or use the AppImage (needs `fuse2` or `APPIMAGE_EXTRACT_AND_RUN=1`).
3. Apply P1 + P3 in a fork (they are small and self-contained). Then switch back to `Proton - Experimental` and re-test prefix creation. This should settle the README's 11.0 claim.
4. Apply P2 with `gpu.mode=nvidia`, `device="RTX 5060"`. Check the DXVK logs show the RTX 5060.
5. Scaling: try `LogPixels=144` first, then `QT_SCALE_FACTOR=1.5`. Add the §5.3 window rules after confirming the class with `hyprctl clients`.
6. Optional: P4 reflinks, P5 launcher, P6 terminal, and `pacman -S gamescope xdotool` for the renderer (add `--prefer-vk-device 10de:2d59`).
