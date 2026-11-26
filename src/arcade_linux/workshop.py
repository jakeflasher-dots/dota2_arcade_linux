"""Enhanced Dota 2 Workshop Tools manager for CachyOS + Hyprland + Btrfs + Hybrid GPU.

Wraps `leamare/dota2-tools-linux` (`dota2tools`) and fixes all CachyOS / Proton 11 / Hyprland blockers:
1. **Runtime auto-matching (`toolmanifest.vdf`)**: Proton 11 / Proton Experimental (`experimental-11.0-*`)
   requires `SteamLinuxRuntime_4` (`appid 4183110`), whereas Proton 8–10 / `GE-Proton10-34` require
   `SteamLinuxRuntime_sniper` (`appid 1628350`). Upstream hard-coded Sniper, breaking Proton 11 prefix setup!
2. **Automated zero-credential Steam client depot downloading** via `steam "+download_depot 570 381450 <manifest>"`
   with safe completion detection via `console_log.txt`.
3. **Hybrid AMD + NVIDIA RTX 5060 GPU offload & env scrubbing**: Strips host `PYTHONPATH` / Wayland `QT_*`
   before launching Proton, enables NVIDIA Optimus + DXVK filters, sets `QT_SCALE_FACTOR` for HiDPI XWayland,
   and configures Hyprland's kitty config for VConsole.
4. **Robust headless `resourcecompiler.exe`** checking prefix creation & `dxgi.dll`/`d3d11.dll` inside the
   matching Steam Linux Runtime container.
"""
from __future__ import annotations

import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

from .gpu import apply_gpu_env, is_hyprland
from .steam_locator import is_steam_running, steam_libraries, validate_addon_name

REPO_ROOT = Path(__file__).resolve().parents[2]
DOTA2TOOLS_REPO = REPO_ROOT / "vendor" / "dota2-tools-linux"
ADDONS_ROOT = REPO_ROOT / "addons"
BUILD_STAMPS_DIR = REPO_ROOT / ".cache" / "build_stamps"

_MAIN_REPO_CACHE: Path | None = None


def _resolve_main_repo_root() -> Path:
    """Resolve the primary git repository root via `git rev-parse --git-common-dir` for secondary worktrees."""
    global _MAIN_REPO_CACHE
    if _MAIN_REPO_CACHE is not None:
        return _MAIN_REPO_CACHE
    resolved = REPO_ROOT
    try:
        res = subprocess.run(
            ["git", "-C", str(REPO_ROOT), "rev-parse", "--git-common-dir"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if res.returncode == 0 and res.stdout.strip():
            common_dir = (REPO_ROOT / res.stdout.strip()).resolve()
            if common_dir.is_dir():
                resolved = common_dir.parent
    except Exception:
        pass
    _MAIN_REPO_CACHE = resolved
    return resolved


def _ensure_worktree_node_modules() -> Path:
    """Auto-symlink `<main_repo>/node_modules` into secondary git worktrees when missing."""
    main_repo = _resolve_main_repo_root()
    if main_repo != REPO_ROOT:
        local_nm = REPO_ROOT / "node_modules"
        main_nm = main_repo / "node_modules"
        if not local_nm.exists() and not local_nm.is_symlink() and main_nm.is_dir():
            try:
                local_nm.symlink_to(main_nm)
            except OSError:
                pass
    return main_repo


def _resolve_venv_python() -> str:
    """Locate `.venv/bin/python` in `REPO_ROOT` or `<main_repo>`, falling back to `sys.executable`."""
    local_py = REPO_ROOT / ".venv" / "bin" / "python"
    if local_py.is_file():
        return str(local_py)
    main_py = _resolve_main_repo_root() / ".venv" / "bin" / "python"
    if main_py.is_file():
        return str(main_py)
    return sys.executable

FICLONE = 0x40049409

SOLDIER_APPID = 1391110
SNIPER_APPID = 1628350
SLR4_APPID = 4183110

RUNTIME_DIRS = {
    SOLDIER_APPID: "SteamLinuxRuntime_soldier",
    SNIPER_APPID: "SteamLinuxRuntime_sniper",
    SLR4_APPID: "SteamLinuxRuntime_4",
}
RUNTIME_NAMES = {
    SOLDIER_APPID: "Steam Linux Runtime 2.0 (soldier)",
    SNIPER_APPID: "Steam Linux Runtime 3.0 (sniper)",
    SLR4_APPID: "Steam Linux Runtime 4.0 (steamrt4)",
}


def copy_reflink_or_copy2(src: str | os.PathLike, dst: str | os.PathLike) -> str:
    """Clone `src` -> `dst` instantaneously via Btrfs FICLONE CoW if on same Btrfs subvolume/fs, else copy2."""
    src_p, dst_p = Path(src), Path(dst)
    try:
        with src_p.open("rb") as sf, dst_p.open("wb") as df:
            fcntl.ioctl(df.fileno(), FICLONE, sf.fileno())
        shutil.copystat(src_p, dst_p, follow_symlinks=True)
        return str(dst_p)
    except OSError:
        return shutil.copy2(src_p, dst_p)


def required_runtime_appid(proton_script: str | Path) -> int | None:
    """Read `<proton_dir>/toolmanifest.vdf` `require_tool_appid` (e.g. 4183110 for SLR4, 1628350 for Sniper)."""
    manifest_file = Path(proton_script).parent / "toolmanifest.vdf"
    if not manifest_file.is_file():
        return SNIPER_APPID
    try:
        m = re.search(r'"require_tool_appid"\s+"(\d+)"', manifest_file.read_text(encoding="utf-8", errors="replace"))
        return int(m.group(1)) if m else None
    except Exception:
        return SNIPER_APPID


def resolve_runtime_entry(steam_root: Path, proton_script: str | Path) -> tuple[int | None, Path | None]:
    """Find the `_v2-entry-point` matching `proton_script`'s `toolmanifest.vdf`."""
    rt_appid = required_runtime_appid(proton_script)
    if rt_appid is None:
        return None, None
    folder = RUNTIME_DIRS.get(rt_appid, "SteamLinuxRuntime_sniper")
    for lib in steam_libraries(steam_root):
        ep = lib / "steamapps" / "common" / folder / "_v2-entry-point"
        if ep.is_file():
            return rt_appid, ep
    return rt_appid, None


def load_dota2tools():
    if str(DOTA2TOOLS_REPO) not in sys.path:
        sys.path.insert(0, str(DOTA2TOOLS_REPO))
    from dota2tools import cli as dt_cli  # type: ignore
    from dota2tools import core as dt_core  # type: ignore
    from dota2tools import proton as dt_proton  # type: ignore
    from dota2tools import terminal as dt_terminal  # type: ignore

    _install_runtime_and_hyprland_patches(dt_core, dt_proton, dt_terminal)
    return dt_core, dt_proton, dt_cli


def _load_tools(tools_dir: Path | None = None, *, require_installed: bool = False):
    dt_core, dt_proton, _ = load_dota2tools()
    tools = dt_core.Tools(tools_dir or os.environ.get("DOTA2_TOOLS_DIR"))
    if require_installed and not tools.installed:
        raise RuntimeError("Workshop Tools are not installed yet. Run `./arcade tools setup` first.")
    return tools, dt_core, dt_proton


def _install_runtime_and_hyprland_patches(dt_core, dt_proton, dt_terminal) -> None:
    """Live-patch `dota2tools` in memory so CLI & PySide6 GUI both use SLR4/Sniper matching + GPU offload."""
    if getattr(dt_core, "_arcade_linux_patched", False):
        return

    dt_terminal.DESKTOP_TERMINALS.setdefault("Hyprland", ["kitty", "foot", "alacritty", "ghostty", "wezterm"])

    def patched_problems(tools):
        s = tools.settings
        out = []
        script = dt_core.proton_script(tools)
        if not Path(script).exists():
            out.append((f"Proton not found: {script}", None if dt_proton.default_proton(tools.steam) else dt_proton.RECOMMENDED))
        elif s.get("container", True):
            rt_appid, ep = resolve_runtime_entry(tools.steam, script)
            if rt_appid and ep is None:
                out.append((f"{RUNTIME_NAMES.get(rt_appid, rt_appid)} is not installed", rt_appid))
        return out

    def patched_launch_command(tools, exe="dota2.exe", args=(), *, gpu="auto", ui_scale=1.5):
        s, steam = tools.settings, tools.steam
        prefix = tools.meta / "prefix"
        prefix.mkdir(parents=True, exist_ok=True)
        shader_cache = tools.meta / "shadercache"
        shader_cache.mkdir(parents=True, exist_ok=True)
        native = tools.state.get("native", "")
        root = tools.game_root
        bindir = root / "game" / "bin" / "win64"
        if not (bindir / exe).exists() and (root / exe).exists():
            bindir = root

        main_repo = _resolve_main_repo_root()
        mounts = ":".join(dict.fromkeys(
            p for p in (str(tools.root), str(root), native, str(REPO_ROOT), str(main_repo))
            if p and not p.startswith(("/usr/", "/lib/", "/bin/", "/sbin/"))
        ))
        script = dt_core.proton_script(tools)
        _, ep = resolve_runtime_entry(steam, script) if s.get("container", True) else (None, None)
        tool_paths = [str(Path(script).parent)] + ([str(ep.parent)] if ep is not None else [])
        base_env = dict(
            os.environ,
            STEAM_COMPAT_CLIENT_INSTALL_PATH=str(steam),
            STEAM_COMPAT_DATA_PATH=str(prefix),
            STEAM_COMPAT_SHADER_PATH=str(shader_cache),
            STEAM_COMPAT_INSTALL_PATH=str(root),
            STEAM_COMPAT_TOOL_PATHS=":".join(dict.fromkeys(tool_paths)),
            STEAM_COMPAT_APP_ID=str(dt_core.APP),
            SteamAppId=str(dt_core.APP),
            SteamGameId=str(dt_core.APP),
            STEAM_COMPAT_MOUNTS=mounts,
        )
        env = apply_gpu_env(base_env, gpu=gpu, headless=False, for_proton=True, ui_scale=ui_scale if is_hyprland() else None)

        cmd = [script, "waitforexitandrun", str(bindir / exe), *args]
        if ep is not None:
            cmd = [str(ep), "--verb=waitforexitandrun", "--", *cmd]
        return cmd, env, str(bindir)

    dt_proton.problems = patched_problems
    dt_core.launch_command = patched_launch_command
    dt_core._arcade_linux_patched = True


def configure_hyprland_defaults(tools) -> None:
    """Configure Hyprland-friendly kitty terminal in `.dota2_tools/settings.json` if unset."""
    s = tools.settings
    hypr_kitty = Path.home() / ".config" / "hypr" / "kitty" / "kitty.conf"
    if not s.get("terminal") and hypr_kitty.is_file() and shutil.which("kitty"):
        s["terminal"] = f"kitty --class kitty-float --config {hypr_kitty}"
        tools.save_settings(s)


def steam_depot_download_complete(steam_root: Path, depot: int | str, manifest: str | None = None) -> bool:
    """Verify in Steam's `logs/console_log.txt` that `download_depot` finished for the exact manifest."""
    log_path = Path(steam_root) / "logs" / "console_log.txt"
    if log_path.is_file():
        tail = log_path.read_bytes()[-524288:].decode("utf-8", errors="replace")
        starts = [m.start() for m in re.finditer(rf"Downloading depot {depot}\b", tail)]
        man_pat = rf"\s*\(manifest {re.escape(str(manifest))}\)" if manifest else ""
        completes = [m.start() for m in re.finditer(rf"Depot download complete : .*depot_{depot}\b[^\r\n]*{man_pat}", tail)]
        if completes and (not starts or completes[-1] > starts[-1]):
            return True
    return False


def trigger_steam_client_depot_download(
    steam_root: Path,
    depot: int | str,
    manifest: str,
    *,
    wait: bool = True,
    timeout: int = 1800,
) -> bool:
    """Automatically dispatch `+download_depot 570 <depot> <manifest>` to the running Steam client and wait."""
    if not is_steam_running():
        raise RuntimeError("Steam must be running and logged in to download Workshop Tools depot 381450.")

    if not steam_depot_download_complete(steam_root, depot, manifest):
        cmd_str = f"+download_depot 570 {depot} {manifest}"
        print(f"[workshop] Dispatching `{cmd_str}` to running Steam client...", flush=True)
        subprocess.Popen(["steam", cmd_str], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    if not wait:
        return steam_depot_download_complete(steam_root, depot, manifest)

    start_ts = time.monotonic()
    content_dir = Path(steam_root) / "steamrt64" / "steamapps" / "content" / "app_570" / f"depot_{depot}"
    last_report = 0.0
    while time.monotonic() - start_ts < timeout:
        if steam_depot_download_complete(steam_root, depot, manifest):
            print(f"[workshop] Steam finished downloading depot {depot} (manifest {manifest})!", flush=True)
            return True
        now = time.monotonic()
        if now - last_report >= 10.0:
            last_report = now
            size_mb = 0
            if content_dir.is_dir():
                try:
                    res = subprocess.run(["du", "-sm", str(content_dir)], capture_output=True, text=True, timeout=5)
                    if res.returncode == 0 and res.stdout:
                        size_mb = int(res.stdout.split()[0])
                except Exception:
                    pass
            print(f"[workshop] Waiting for Steam depot {depot} download... (~{size_mb} MiB unpacked so far)", flush=True)
        time.sleep(3.0)
    return False


def ensure_workshop_tools_installed(tools_dir: Path | None = None, *, proton_name: str | None = None) -> Path:
    """Install or update `~/.local/share/dota2-workshop-tools` automatically without switching Dota 2 builds."""
    tools, dt_core, dt_proton = _load_tools(tools_dir)
    if proton_name:
        found = dt_proton.by_name(tools.steam, proton_name)
        if not found:
            raise ValueError(f"Proton '{proton_name}' is not installed. Run `./arcade tools proton list`.")
        s = tools.settings
        s["proton"] = found["path"]
        tools.save_settings(s)

    configure_hyprland_defaults(tools)
    tgt, _, up_to_date = tools.status()
    if up_to_date and tools.installed:
        print(f"[workshop] Workshop Tools up to date at build {tgt['buildid']} ({tools.root})", flush=True)
        return tools.root

    try:
        dt_core.update(tools, use_client=True)
        configure_hyprland_defaults(tools)
        return tools.root
    except dt_core.NeedsClient as exc:
        manifest = tgt["manifests"]["381450"]
        print(f"[workshop] Depots 373302 & 373303 ready; completing Workshop Tools DLC depot 381450 ({manifest})...", flush=True)
        if not trigger_steam_client_depot_download(tools.steam, "381450", manifest, wait=True):
            raise RuntimeError(f"Timed out waiting for Steam depot 381450 download: {exc}") from None
        tools.save(tools.meta / "client_381450.json", {"manifest": str(manifest)})
        dt_core.update(tools, use_client=True)
        configure_hyprland_defaults(tools)
        return tools.root


def launch_workshop_tools(
    *,
    tools_dir: Path | None = None,
    addon: str = "",
    map_name: str = "",
    cfg_launcher: bool = False,
    gpu: str = "auto",
    renderer: str = "dx11",
    ui_scale: float = 1.5,
    vconsole: bool = True,
    vconsole_terminal: bool = False,
    no_update: bool = False,
    extra_args: list[str] | None = None,
) -> subprocess.Popen:
    """Launch Dota 2 Workshop Tools (`dota2cfg.exe` or `dota2.exe -tools`) via Proton + matching SLR runtime."""
    tools, dt_core, dt_proton = _load_tools(tools_dir, require_installed=True)
    if probs := dt_proton.problems(tools):
        raise RuntimeError("; ".join(t for t, _ in probs))

    if not no_update and tools.settings.get("auto_update", True):
        if not tools.status()[2]:
            ensure_workshop_tools_installed(tools.root)

    extra = list(extra_args or [])
    if not cfg_launcher and "-language" not in extra:
        extra.extend(["-language", "schinese"])
    if renderer == "vulkan" and "-vulkan" not in extra and "-dx11" not in extra:
        extra.append("-vulkan")
    elif renderer == "dx11" and not cfg_launcher and "-dx11" not in extra and "-vulkan" not in extra:
        extra.append("-dx11")

    exe, game_argv = dt_core.game_command(
        tools, cfg=cfg_launcher, addon=addon, map_name=map_name, vconsole=vconsole, extra=" ".join(extra)
    )
    cmd, env, cwd = dt_core.launch_command(tools, exe, game_argv, gpu=gpu, ui_scale=ui_scale)
    if not cfg_launcher and vconsole_terminal:
        dt_core.open_vconsole(tools)

    rt_appid, ep = resolve_runtime_entry(tools.steam, dt_core.proton_script(tools))
    rt_label = RUNTIME_NAMES.get(rt_appid, "host") if ep else "host"
    print(f"[workshop] Starting {exe} {' '.join(game_argv)} | runtime={rt_label} | gpu={gpu} | ui_scale={ui_scale}", flush=True)
    return subprocess.Popen(cmd, env=env, cwd=cwd)


def _prepare_rc_environment(
    tools,
    dt_core,
    *,
    gpu: str = "auto",
    is_vmap: bool = False,
) -> tuple[Path, Path, dict[str, str]]:
    """Initialize Proton `rc_prefix` (`dxgi.dll`/`d3d11.dll`) and build the `resourcecompiler.exe` environment."""
    script = dt_core.proton_script(tools)
    pdir = Path(script).parent
    files_dir = pdir / "files" if (pdir / "files").is_dir() else pdir / "dist"
    prefix = tools.meta / "rc_prefix"
    prefix.mkdir(parents=True, exist_ok=True)

    main_repo = _resolve_main_repo_root()
    mounts = ":".join(dict.fromkeys(p for p in (str(tools.root), str(tools.native), str(REPO_ROOT), str(main_repo)) if p))
    base_env = dict(
        os.environ,
        STEAM_COMPAT_DATA_PATH=str(prefix),
        STEAM_COMPAT_CLIENT_INSTALL_PATH=str(tools.steam),
        STEAM_COMPAT_INSTALL_PATH=str(tools.root),
        STEAM_COMPAT_APP_ID=str(dt_core.APP),
        SteamAppId=str(dt_core.APP),
        SteamGameId=str(dt_core.APP),
        STEAM_COMPAT_MOUNTS=mounts,
        PROTON_USE_XALIA="0",
    )
    # CRITICAL DISCOVERY: Upstream dota2-tools-linux strips `DISPLAY`, which works for single `.xml`/`.vmat`
    # assets, but deadlocks `.vmap` world/Embree/D3D11 map compilation in `ntsync`! Keeping `DISPLAY` on XWayland
    # (without opening any visible window) compiles `.vmap` (`-world -entities -phys -gridnav`) in ~7 seconds!
    env = apply_gpu_env(base_env, gpu=gpu, headless=not is_vmap, for_proton=True)
    if not is_vmap:
        env.pop("DISPLAY", None)
    env.pop("WAYLAND_DISPLAY", None)

    sys32 = prefix / "pfx" / "drive_c" / "windows" / "system32"
    ver_stamp = prefix / ".arcade_proton_version"
    want_ver = (pdir / "version").read_text(encoding="utf-8", errors="replace").strip() if (pdir / "version").is_file() else str(pdir)
    have_ver = ver_stamp.read_text(encoding="utf-8", errors="replace").strip() if ver_stamp.is_file() else ""

    if (
        not (prefix / "pfx" / "system.reg").is_file()
        or not (sys32 / "dxgi.dll").is_file()
        or not (sys32 / "d3d11.dll").is_file()
        or (have_ver and have_ver != want_ver)
    ):
        _, rt_ep = resolve_runtime_entry(tools.steam, script)
        setup_cmd = [script, "run", "cmd", "/c", "exit"]
        setup_env = dict(env)
        if rt_ep is not None:
            setup_env["STEAM_COMPAT_TOOL_PATHS"] = f"{pdir}:{rt_ep.parent}"
            setup_cmd = [str(rt_ep), "--verb=waitforexitandrun", "--", *setup_cmd]
        setup_proc = subprocess.run(
            setup_cmd,
            cwd=tools.win64,
            env=setup_env,
            capture_output=True,
            text=True,
            errors="replace",
            timeout=120,
        )
        if setup_proc.returncode != 0 or not (sys32 / "dxgi.dll").is_file() or not (sys32 / "d3d11.dll").is_file():
            tail = "\n".join((setup_proc.stdout + setup_proc.stderr).splitlines()[-20:])
            raise RuntimeError(f"Proton failed to initialize rc_prefix (rc={setup_proc.returncode}):\n{tail}")
        ver_stamp.write_text(want_ver + "\n", encoding="utf-8")
    elif not have_ver:
        ver_stamp.write_text(want_ver + "\n", encoding="utf-8")

    env.update(
        WINEPREFIX=str(prefix / "pfx"),
        WINEDEBUG="-all",
        WINEDLLOVERRIDES="dxgi,d3d11,d3d10core,d3d9,d3d12,d3d12core=n,b",
    )
    return files_dir / "bin" / "wine", prefix, env


def _filter_rc_output(proc: subprocess.CompletedProcess[str]) -> tuple[bool, str]:
    raw_lines = (proc.stdout + proc.stderr).splitlines()
    compiled_count = failed_count = 0
    saw_summary = False
    for ln in raw_lines:
        if " compiled" in ln and " failed" in ln:
            if m := re.search(r"(\d+)\s+compiled,\s+(\d+)\s+failed", ln):
                saw_summary = True
                compiled_count += int(m.group(1))
                failed_count += int(m.group(2))
    ok = proc.returncode == 0 and saw_summary and failed_count == 0 and compiled_count > 0
    filtered = [
        ln
        for ln in raw_lines
        if ln.strip()
        and (not ok or not ln.startswith(("info:", "warn:", "err:", "fixme:")))
        and "lsfg-vk" not in ln
        and "ntsync" not in ln
    ]
    return ok, "\n".join(filtered)


def _run_rc(wine: Path, tools, env: dict[str, str], args: list[str], *, timeout: int, detail: str) -> tuple[bool, str]:
    try:
        proc = subprocess.run(
            [str(wine), "resourcecompiler.exe", *args],
            cwd=tools.win64,
            env=env,
            capture_output=True,
            text=True,
            errors="replace",
            timeout=timeout,
        )
    except subprocess.TimeoutExpired as exc:
        out_so_far = ((exc.stdout or "") + "\n" + (exc.stderr or "")).strip()
        tail = "\n".join(out_so_far.splitlines()[-25:])
        return False, f"[workshop] resourcecompiler.exe timed out after {timeout}s ({detail}).\n{tail}"
    return _filter_rc_output(proc)


def compile_resources_batch(
    content_files: list[Path],
    *,
    tools_dir: Path | None = None,
    gpu: str = "auto",
    timeout: int = 300,
) -> tuple[bool, str]:
    """Batch-compile multiple pre-synced Source 2 content files in a SINGLE `resourcecompiler.exe` invocation."""
    if not content_files:
        return True, ""
    tools, dt_core, _ = _load_tools(tools_dir, require_installed=True)
    wine, prefix, env = _prepare_rc_environment(tools, dt_core, gpu=gpu, is_vmap=False)
    args = ["-f", "-nop4", "-game", dt_core.winpath(tools.root / "game" / "dota")]
    filelist_path: Path | None = None
    try:
        if len(content_files) == 1:
            args.extend(["-i", dt_core.winpath(content_files[0])])
        else:
            filelist_path = prefix / f"rc_batch_{os.getpid()}_{time.monotonic_ns()}.txt"
            filelist_path.write_text("\r\n".join(dt_core.winpath(f) for f in content_files) + "\r\n", encoding="utf-8")
            args.extend(["-filelist", dt_core.winpath(filelist_path)])
        return _run_rc(wine, tools, env, args, timeout=timeout, detail=f"count={len(content_files)}")
    finally:
        if filelist_path is not None:
            filelist_path.unlink(missing_ok=True)


def compile_resource(
    content_file: Path,
    *,
    tools_dir: Path | None = None,
    gpu: str = "auto",
    include_vis: bool = False,
    full_lighting: bool = False,
    timeout: int = 300,
    sync_addon: bool = True,
) -> tuple[bool, str]:
    """Compile a Source 2 asset (`.vmap`, `.xml`, `.css`, `.js`, `.vpcf`, `.vmat`) using `resourcecompiler.exe`."""
    tools, dt_core, _ = _load_tools(tools_dir, require_installed=True)

    raw_abs = Path(os.path.abspath(os.path.expanduser(str(content_file))))
    synced_addon: str | None = None
    try:
        parts = raw_abs.relative_to(ADDONS_ROOT).parts
        if len(parts) >= 3 and parts[1] == "content":
            addon_slug = validate_addon_name(parts[0])
            if sync_addon:
                synced_addon = addon_slug
                sync_repo_addon(synced_addon, tools_dir=tools_dir)
            content_file = tools.root / "content" / "dota_addons" / addon_slug / Path(*parts[2:])
        else:
            content_file = raw_abs
    except ValueError:
        content_file = raw_abs

    is_vmap = content_file.suffix.lower() == ".vmap"
    wine, _, env = _prepare_rc_environment(tools, dt_core, gpu=gpu, is_vmap=is_vmap)

    # Verified Dota 2 Fast Compile preset (`hammer.dll` + live stage matrix):
    # `-world -entities -phys -gridnav` builds world meshes, entities, physics, and Dota's 2D tile GridNav in ~7s!
    args = ["-fshallow" if is_vmap else "-f", "-nop4"]
    if is_vmap:
        threads = max(2, min(16, (os.cpu_count() or 8)))
        args.extend(["-maxtextureres", "256", "-unbufferedio", "-threads", str(threads), "-world", "-entities", "-phys", "-gridnav"])
        if include_vis or full_lighting:
            args.append("-vis")
        if full_lighting:
            args.extend(["-bakelighting", "-lightmapVRadQuality", "1", "-lightmapMaxResolution", "1024"])
    args.extend(["-game", dt_core.winpath(tools.root / "game" / "dota"), "-i", dt_core.winpath(content_file)])

    ok, filtered_out = _run_rc(wine, tools, env, args, timeout=timeout, detail=f"flags={' '.join(args)}")
    if ok and synced_addon:
        pull_repo_addon(synced_addon, tools_dir=tools_dir)
    return ok, filtered_out


ADDON_TRANSIENT_PATTERNS = (
    "readonly_tools_asset_info.bin",
    "tools_asset_info.bin",
    ".ahb-operation.lock",
    "aghs_http_bridge.txt",
)


def _is_transient_addon_path(rel_parts: tuple[str, ...]) -> bool:
    name = rel_parts[-1]
    if (
        name in ADDON_TRANSIENT_PATTERNS
        or name.startswith("tools_thumbnail_cache.sqlite3")
        or name.endswith((".vpk.lock", ".building", ".partial"))
    ):
        return True
    if len(rel_parts) >= 2 and rel_parts[0] == "maps" and re.fullmatch(r"\d+_\d+_[0-9a-f]+\.dmx", name):
        return True
    return len(rel_parts) >= 2 and rel_parts[0] == "scripts" and (
        rel_parts[1] == "lkv" or rel_parts[1].startswith("ahb_")
    )


def _is_preserved_vscript_orphan(rel_parts: tuple[str, ...]) -> bool:
    if not rel_parts:
        return True
    top = rel_parts[0]
    name = rel_parts[-1]
    if top == "lkv" or top.startswith("ahb_"):
        return True
    if name in ("aghs_http_bridge.txt", "lkv_store.lua") or name.startswith("ahb_"):
        return True
    return _is_transient_addon_path(("scripts", *rel_parts))


def _prune_orphan_tree(src_sub: Path, dst_sub: Path, *, preserve_fn=None) -> int:
    """Remove stale files (and empty dirs) in `dst_sub` that no longer exist in `src_sub`."""
    if not dst_sub.is_dir() or dst_sub.is_symlink():
        return 0
    removed = 0
    for dirpath, dirnames, filenames in os.walk(dst_sub, topdown=False):
        dp = Path(dirpath)
        rel_dir = dp.relative_to(dst_sub)
        for fname in filenames:
            rel_parts = (*rel_dir.parts, fname) if rel_dir.parts else (fname,)
            if preserve_fn is not None and preserve_fn(rel_parts):
                continue
            src_candidate = src_sub / rel_dir / fname
            if not src_candidate.exists() and not src_candidate.is_symlink():
                (dp / fname).unlink(missing_ok=True)
                removed += 1
        for dname in dirnames:
            d_path = dp / dname
            rel_d_parts = (*rel_dir.parts, dname) if rel_dir.parts else (dname,)
            if preserve_fn is not None and preserve_fn(rel_d_parts):
                continue
            src_d = src_sub / rel_dir / dname
            if d_path.is_symlink():
                if not src_d.exists() and not src_d.is_symlink():
                    d_path.unlink(missing_ok=True)
                    removed += 1
            elif d_path.is_dir() and not src_d.is_dir():
                try:
                    d_path.rmdir()
                except OSError:
                    pass
    return removed


def _prune_synced_addon_orphans(
    src_game: Path,
    dst_game: Path,
    src_content: Path | None = None,
    dst_content: Path | None = None,
) -> None:
    if dst_game.is_dir() and not dst_game.is_symlink():
        _prune_orphan_tree(
            src_game / "scripts" / "vscripts",
            dst_game / "scripts" / "vscripts",
            preserve_fn=_is_preserved_vscript_orphan,
        )
        _prune_orphan_tree(src_game / "scripts" / "npc", dst_game / "scripts" / "npc")
        for p_kind in ("layout", "scripts", "styles"):
            _prune_orphan_tree(
                src_game / "panorama" / p_kind / "custom_game",
                dst_game / "panorama" / p_kind / "custom_game",
            )
    if src_content is not None and dst_content is not None and dst_content.is_dir() and not dst_content.is_symlink():
        for p_kind in ("layout", "scripts", "styles"):
            _prune_orphan_tree(
                src_content / "panorama" / p_kind / "custom_game",
                dst_content / "panorama" / p_kind / "custom_game",
            )


def _sync_tree_reflink(
    src_root: Path,
    dst_root: Path,
    *,
    file_filter=None,
    skip_top_dirs: frozenset[str] = frozenset(),
    create_empty_dirs: bool = True,
) -> int:
    """Sync files from `src_root` -> `dst_root` as real directories (no reparse-point symlinks for Wine!)."""
    if not src_root.is_dir():
        return 0
    if dst_root.is_symlink():
        dst_root.unlink()
    dst_root.mkdir(parents=True, exist_ok=True)
    updated = 0
    for dirpath, dirnames, filenames in os.walk(src_root):
        rel_dir = Path(dirpath).relative_to(src_root)
        is_top = not rel_dir.parts
        dirnames[:] = [
            d
            for d in dirnames
            if not (is_top and d in skip_top_dirs)
            and not _is_transient_addon_path((*rel_dir.parts, d) if rel_dir.parts else (d,))
        ]
        target_dir = dst_root / rel_dir
        if create_empty_dirs:
            target_dir.mkdir(parents=True, exist_ok=True)
        for fname in filenames:
            if file_filter is not None and not file_filter(fname):
                continue
            rel_parts = (*rel_dir.parts, fname) if rel_dir.parts else (fname,)
            if _is_transient_addon_path(rel_parts):
                continue
            s_file, d_file = Path(dirpath) / fname, target_dir / fname
            if d_file.is_file() and not d_file.is_symlink():
                ss, ds = s_file.stat(), d_file.stat()
                if ss.st_size == ds.st_size and ss.st_mtime_ns == ds.st_mtime_ns:
                    continue
            if not create_empty_dirs:
                target_dir.mkdir(parents=True, exist_ok=True)
            if d_file.is_symlink() or d_file.exists():
                d_file.unlink()
            copy_reflink_or_copy2(s_file, d_file)
            updated += 1
    return updated


def _clean_addon_dir_preserving_lock(target_dir: Path) -> None:
    if not target_dir.is_dir() or target_dir.is_symlink():
        return
    for item in target_dir.iterdir():
        if item.name == ".ahb-operation.lock":
            continue
        if item.is_dir() and not item.is_symlink():
            shutil.rmtree(item)
        else:
            item.unlink(missing_ok=True)


def _pull_compiled_game_outputs(src_game: Path, dst_game: Path) -> int:
    """Pull compiled `*_c` and `.vpk` outputs from `src_game` into `dst_game` via Btrfs reflinks."""
    return _sync_tree_reflink(
        src_game, dst_game, file_filter=lambda fname: fname.endswith(("_c", ".vpk")), create_empty_dirs=False
    )


def _not_kv2_vmap(fname: str) -> bool:
    return not fname.endswith(".kv2.vmap")


def sync_repo_addon(
    addon_name: str,
    *,
    tools_dir: Path | None = None,
    clean: bool = False,
    skip_maps: bool = False,
) -> tuple[Path, Path]:
    """Sync `addons/<addon_name>/{game,content}` -> Dota 2's `{game,content}/dota_addons/<addon_name>` as real dirs.

    IMPORTANT (verified live on Wine/Proton 11): Per-addon POSIX symlinks inside `dota_addons/` carry
    `FILE_ATTRIBUTE_REPARSE_POINT` under Wine, causing Source 2's `CAddonSystem` / `AssetSystem` in
    `dota2.exe -tools` to skip mounting the addon! Real directories populated with Btrfs `FICLONE`
    reflinks take ~0 extra disk space and mount 100% cleanly in both Workshop Tools and native Linux Dota 2.
    """
    addon_name = validate_addon_name(addon_name)
    tools, _, _ = _load_tools(tools_dir)
    native = tools.native

    repo_game = (ADDONS_ROOT / addon_name / "game").resolve()
    repo_content = (ADDONS_ROOT / addon_name / "content").resolve()
    if not repo_game.is_dir():
        raise FileNotFoundError(f"Repo addon game folder missing: {repo_game}")
    repo_content.mkdir(parents=True, exist_ok=True)

    native_game_addons = native / "game" / "dota_addons"
    native_content_addons = native / "content" / "dota_addons"
    native_game_addons.mkdir(parents=True, exist_ok=True)
    native_content_addons.mkdir(parents=True, exist_ok=True)

    dst_game, dst_content = native_game_addons / addon_name, native_content_addons / addon_name
    if clean:
        _clean_addon_dir_preserving_lock(dst_game)
        _clean_addon_dir_preserving_lock(dst_content)

    content_skip_dirs = frozenset({"maps"}) if (skip_maps and not clean) else frozenset()
    _sync_tree_reflink(repo_game, dst_game)
    _sync_tree_reflink(repo_content, dst_content, file_filter=_not_kv2_vmap, skip_top_dirs=content_skip_dirs)
    _prune_synced_addon_orphans(repo_game, dst_game, repo_content, dst_content)

    if tools.root.is_dir():
        for kind, nat_dir, dst_sub, f_filt, skip_d in (
            ("game", native_game_addons, dst_game, None, frozenset()),
            ("content", native_content_addons, dst_content, _not_kv2_vmap, content_skip_dirs),
        ):
            t_dir = tools.root / kind / "dota_addons"
            if not t_dir.exists() and not t_dir.is_symlink():
                t_dir.parent.mkdir(parents=True, exist_ok=True)
                t_dir.symlink_to(nat_dir)
            else:
                t_sub = t_dir / addon_name
                try:
                    same_target = t_sub.exists() and t_sub.resolve() == dst_sub.resolve()
                except OSError:
                    same_target = False
                if not same_target:
                    if clean:
                        _clean_addon_dir_preserving_lock(t_sub)
                    _sync_tree_reflink(dst_sub, t_sub, file_filter=f_filt, skip_top_dirs=skip_d)
                    if kind == "game":
                        _prune_synced_addon_orphans(repo_game, t_sub)
                    else:
                        _prune_synced_addon_orphans(Path("/nonexistent"), Path("/nonexistent"), repo_content, t_sub)

    return dst_game, dst_content


def pull_repo_addon(addon_name: str, *, tools_dir: Path | None = None) -> tuple[int, int]:
    """Pull edits saved by Hammer / Particle Editor / ResourceCompiler from `dota_addons/<name>` back to repo `addons/<name>`."""
    addon_name = validate_addon_name(addon_name)
    tools, _, _ = _load_tools(tools_dir)
    native = tools.native
    repo_game = (ADDONS_ROOT / addon_name / "game").resolve()
    repo_content = (ADDONS_ROOT / addon_name / "content").resolve()
    return (
        _sync_tree_reflink(native / "game" / "dota_addons" / addon_name, repo_game),
        _sync_tree_reflink(native / "content" / "dota_addons" / addon_name, repo_content),
    )


def dmxconvert_vmap(input_file: Path, output_file: Path, *, output_encoding: str, tools_dir: Path | None = None) -> tuple[bool, str]:
    """Convert `.vmap` between `binary` and `keyvalues2` text via `dmxconvert.exe` for headless agentic map editing."""
    if output_encoding not in ("keyvalues2", "binary"):
        raise ValueError("output_encoding must be 'keyvalues2' or 'binary'")
    tools, dt_core, _ = _load_tools(tools_dir, require_installed=True)
    in_p, out_p = Path(input_file).expanduser().resolve(), Path(output_file).expanduser().resolve()
    out_p.parent.mkdir(parents=True, exist_ok=True)

    wine, _, env = _prepare_rc_environment(tools, dt_core, gpu="host", is_vmap=False)
    proc = subprocess.run(
        [str(wine), "dmxconvert.exe", "-i", dt_core.winpath(in_p), "-o", dt_core.winpath(out_p), "-oe", output_encoding],
        cwd=tools.win64,
        env=env,
        capture_output=True,
        text=True,
        errors="replace",
        timeout=60,
    )
    return proc.returncode == 0 and out_p.is_file(), (proc.stdout + proc.stderr).strip()


def _is_source_dirty(src_file: Path, compiled_file: Path, *, clean: bool = False) -> bool:
    return clean or not compiled_file.is_file() or src_file.stat().st_mtime_ns > compiled_file.stat().st_mtime_ns


def _collect_dirty_panorama_files(src_pano: Path, out_pano: Path, *, clean: bool = False) -> list[Path]:
    """Return dirty Panorama source files under `src_pano` in dependency order (`.vtex` -> `.css` -> `.js` -> `.xml`)."""
    if not src_pano.is_dir():
        return []
    ext_map = {".vtex": ".vtex_c", ".css": ".vcss_c", ".js": ".vjs_c", ".xml": ".vxml_c"}
    img_exts = {".png", ".jpg", ".psd", ".tga"}
    dirty_set: set[Path] = set()
    css_xml_files: list[Path] = []
    raw_images: list[Path] = []

    for dirpath, _, filenames in os.walk(src_pano):
        dp = Path(dirpath)
        for fname in filenames:
            sf = dp / fname
            suf = sf.suffix.lower()
            if suf in ext_map:
                if suf in (".css", ".xml"):
                    css_xml_files.append(sf)
                if _is_source_dirty(sf, out_pano / sf.relative_to(src_pano).with_suffix(ext_map[suf]), clean=clean):
                    dirty_set.add(sf)
            elif suf in img_exts:
                raw_images.append(sf)

    raw_img_dirty_without_vtex = False
    for img_f in raw_images:
        tag = img_f.suffix.lower()[1:]
        rel = img_f.relative_to(src_pano)
        if _is_source_dirty(img_f, out_pano / rel.parent / f"{rel.stem}_{tag}.vtex_c", clean=clean):
            wrapper_vtex = src_pano / rel.parent / f"{rel.stem}_{tag}.vtex"
            if wrapper_vtex.is_file():
                dirty_set.add(wrapper_vtex)
            else:
                raw_img_dirty_without_vtex = True

    shared_css_dirty = any(
        df.suffix.lower() == ".css"
        and df.name.lower() in (
            "ot_fontsizes_generated.css",
            "ot_tokens.css",
            "ot_factions_generated.css",
            "ot_icon_precache.css",
        )
        for df in dirty_set
    )
    if raw_img_dirty_without_vtex or shared_css_dirty:
        dirty_set.update(css_xml_files)

    def _pano_sort_key(p: Path) -> tuple[int, str]:
        suf, name_l = p.suffix.lower(), p.name.lower()
        if suf == ".vtex":
            prio = 0
        elif suf == ".css" and (
            "precache" in name_l
            or name_l in ("ot_fontsizes_generated.css", "ot_tokens.css", "ot_factions_generated.css")
        ):
            prio = 1
        elif suf == ".css":
            prio = 2
        elif suf == ".js":
            prio = 3
        elif suf == ".xml" and name_l != "custom_ui_manifest.xml":
            prio = 4
        else:
            prio = 5
        return (prio, str(p))

    return sorted(dirty_set, key=_pano_sort_key)


def _node_bin_cmd(tool: str) -> list[str]:
    main_repo = _ensure_worktree_node_modules()
    local_bin = REPO_ROOT / "node_modules" / ".bin" / tool
    if local_bin.is_file():
        return [str(local_bin)]
    main_bin = main_repo / "node_modules" / ".bin" / tool
    if main_bin.is_file():
        return [str(main_bin)]
    return ["pnpm", "exec", tool]


def _hash_build_inputs(paths: list[Path]) -> str:
    """Compute collision-free `blake2b` digest over sorted relative file paths and contents."""
    seen: set[Path] = set()
    entries: list[tuple[str, Path]] = []
    for target in paths:
        if not target.exists():
            continue
        candidates = [target] if target.is_file() else [p for p in target.rglob("*") if p.is_file()]
        for fp in candidates:
            resolved = fp.resolve()
            if resolved not in seen:
                seen.add(resolved)
                entries.append((fp.relative_to(REPO_ROOT).as_posix(), fp))
    h = hashlib.blake2b(digest_size=32)
    for rel_posix, fp in sorted(entries, key=lambda item: item[0]):
        data = fp.read_bytes()
        h.update(f"{rel_posix}:{len(data)}\0".encode("utf-8") + data + b"\0")
    return h.hexdigest()


def _load_build_stamp(addon_name: str) -> dict:
    stamp_file = BUILD_STAMPS_DIR / f"{addon_name}.json"
    try:
        data = json.loads(stamp_file.read_text(encoding="utf-8")) if stamp_file.is_file() else {}
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_build_stamp(addon_name: str, stamp: dict) -> None:
    BUILD_STAMPS_DIR.mkdir(parents=True, exist_ok=True)
    stamp_file = BUILD_STAMPS_DIR / f"{addon_name}.json"
    tmp = stamp_file.with_name(f".{stamp_file.name}.{os.getpid()}.tmp")
    try:
        tmp.write_text(json.dumps(stamp, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        os.replace(tmp, stamp_file)
    except OSError:
        tmp.unlink(missing_ok=True)


def build_custom_addon(
    addon_name: str,
    *,
    compile_maps: bool = True,
    skip_vscripts: bool = False,
    skip_panorama: bool = False,
    clean: bool = False,
    include_vis: bool = False,
    full_lighting: bool = False,
    tools_dir: Path | None = None,
) -> None:
    """Single-sync incremental build pipeline for `addons/<addon_name>`."""
    from .local_bridge import AddonLock

    addon_name = validate_addon_name(addon_name)
    addon_dir = ADDONS_ROOT / addon_name
    if not addon_dir.is_dir():
        raise FileNotFoundError(f"Addon not found: {addon_dir}")

    with AddonLock(addon_name):
        _ensure_worktree_node_modules()
        tools, _, _ = _load_tools(tools_dir)
        steam_dst_game = tools.native / "game" / "dota_addons" / addon_name
        stamp = {} if clean else _load_build_stamp(addon_name)

        if skip_vscripts and (
            not (addon_dir / "game" / "scripts" / "vscripts" / "addon_game_mode.lua").is_file()
            or not (addon_dir / "game" / "scripts" / "vscripts" / "lualib_bundle.lua").is_file()
        ):
            skip_vscripts = False
        if skip_panorama and not (
            addon_dir / "game" / "panorama" / "scripts" / "custom_game" / "hud_tavern.vjs_c"
        ).is_file():
            skip_panorama = False

        tavern_kv_gen = addon_dir / "scripts" / "gen_tavern_kv.py"
        if tavern_kv_gen.is_file():
            tavern_kv_outputs = [
                addon_dir / "game" / "scripts" / "npc" / "npc_units_custom.txt",
                addon_dir / "game" / "scripts" / "npc" / "units" / "npc_units_roster.kv",
                addon_dir / "game" / "scripts" / "npc" / "units" / "npc_abilities_units.kv",
                addon_dir / "game" / "scripts" / "npc" / "npc_abilities_custom.txt",
                addon_dir / "game" / "scripts" / "npc" / "herolist.txt",
                addon_dir / "game" / "scripts" / "npc" / "npc_heroes_custom.txt",
                addon_dir / "game" / "scripts" / "npc" / "neutral_items.txt",
                addon_dir / "game" / "scripts" / "npc" / "npc_items_custom.txt",
                addon_dir / "game" / "scripts" / "npc" / "npc_items_override.txt",
                addon_dir / "game" / "resource" / "addon_schinese.txt",
                addon_dir / "game" / "scripts" / "vscripts" / "units" / "data" / "roster_specs.lua",
                addon_dir / "game" / "scripts" / "vscripts" / "units" / "data" / "ability_specs.lua",
                addon_dir / "game" / "scripts" / "vscripts" / "units" / "data" / "precache_specs.lua",
                addon_dir / "src" / "vscripts" / "units" / "data" / "roster_specs.d.ts",
                addon_dir / "src" / "vscripts" / "units" / "data" / "ability_specs.d.ts",
                addon_dir / "src" / "vscripts" / "units" / "data" / "precache_specs.d.ts",
                addon_dir / "src" / "vscripts" / "data" / "factions_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "units_catalog_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "hero_birth_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "talent_flags_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "talents_server_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "items_server_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "omg_pool_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "encounters_generated.ts",
                addon_dir / "src" / "panorama" / "generated" / "campaign_ui_generated.ts",
                addon_dir / "src" / "panorama" / "generated" / "icon_fallbacks_ui_generated.ts",
                addon_dir / "src" / "panorama" / "generated" / "items_ui_generated.ts",
                addon_dir / "src" / "panorama" / "generated" / "talents_ui_generated.ts",
                addon_dir / "src" / "panorama" / "generated" / "omg_ui_generated.ts",
                addon_dir / "content" / "panorama" / "styles" / "custom_game" / "ot_factions_generated.css",
                addon_dir / "content" / "panorama" / "styles" / "custom_game" / "ot_icon_precache.css",
            ]
            hud_typo_gen = addon_dir / "scripts" / "gen_hud_typography.py"
            if hud_typo_gen.is_file() and (addon_dir / "data" / "ui" / "hud_fontsizes.kv").is_file():
                tavern_kv_outputs.append(
                    addon_dir / "content" / "panorama" / "styles" / "custom_game" / "ot_fontsizes_generated.css"
                )
            tavern_kv_inputs = [
                tavern_kv_gen,
                addon_dir / "scripts" / "gen_unit_roster.py",
                addon_dir / "scripts" / "gen_encounters.py",
                addon_dir / "scripts" / "handcrafted_common.py",
                hud_typo_gen,
                addon_dir / "data",
                addon_dir / "content" / "panorama" / "images" / "custom_game" / "attribute_talent",
                addon_dir / "content" / "panorama" / "images" / "custom_game" / "warroom",
            ]
            tavern_kv_digest = _hash_build_inputs(tavern_kv_inputs)
            tavern_kv_up_to_date = (
                not clean
                and stamp.get("tavern_kv_blake2b") == tavern_kv_digest
                and all(p.is_file() for p in tavern_kv_outputs)
            )
            if not tavern_kv_up_to_date:
                print(f"[build:{addon_name}] Regenerating Tavern KV, Lua specs & faction CSS (`gen_tavern_kv.py`)...", flush=True)
                py_cmd = _resolve_venv_python()
                if subprocess.run([py_cmd, str(tavern_kv_gen)], cwd=REPO_ROOT).returncode != 0:
                    raise RuntimeError("gen_tavern_kv.py failed.")
                if all(p.is_file() for p in tavern_kv_outputs):
                    stamp["tavern_kv_blake2b"] = tavern_kv_digest
                    _save_build_stamp(addon_name, stamp)

        vscripts_src = addon_dir / "src" / "vscripts"
        vscripts_tsconfig = vscripts_src / "tsconfig.json"
        if not skip_vscripts and vscripts_tsconfig.is_file():
            vscripts_out_dir = addon_dir / "game" / "scripts" / "vscripts"
            expected_luas = [
                vscripts_out_dir / f.relative_to(vscripts_src).with_suffix(".lua")
                for f in sorted(vscripts_src.rglob("*.ts"))
                if not f.name.endswith(".d.ts")
            ]
            saved_luas = stamp.get("vscripts_outputs")
            vscripts_digest = _hash_build_inputs(
                [vscripts_src, addon_dir / "src" / "shared", REPO_ROOT / "package.json", REPO_ROOT / "pnpm-lock.yaml"]
            )
            vscripts_up_to_date = (
                not clean
                and steam_dst_game.is_dir()
                and stamp.get("vscripts_blake2b") == vscripts_digest
                and bool(saved_luas)
                and all(p.is_file() for p in expected_luas)
                and all((vscripts_out_dir / rel).is_file() for rel in saved_luas)
            )
            if not vscripts_up_to_date:
                print(f"[build:{addon_name}] Compiling VScript TypeScript -> LuaJIT (`tstl`)...", flush=True)
                if subprocess.run([*_node_bin_cmd("tstl"), "--project", str(vscripts_tsconfig)], cwd=REPO_ROOT).returncode != 0:
                    raise RuntimeError("VScript TypeScriptToLua compilation failed.")
                stamp["vscripts_blake2b"] = vscripts_digest
                stamp["vscripts_outputs"] = sorted(
                    p.relative_to(vscripts_out_dir).as_posix() for p in vscripts_out_dir.rglob("*.lua")
                )
                _save_build_stamp(addon_name, stamp)

        pano_src = addon_dir / "src" / "panorama"
        pano_tsconfig = pano_src / "tsconfig.json"
        if not skip_panorama and pano_tsconfig.is_file():
            entry_ts_list = [p for p in sorted(pano_src.glob("*.ts")) if not p.name.endswith(".d.ts")]
            out_js_dir = addon_dir / "content" / "panorama" / "scripts" / "custom_game"
            expected_js = [out_js_dir / f"{p.stem}.js" for p in entry_ts_list]
            pano_digest = _hash_build_inputs([
                pano_src,
                addon_dir / "src" / "shared",
                addon_dir / "src" / "vscripts" / "data",
                REPO_ROOT / "package.json",
                REPO_ROOT / "pnpm-lock.yaml",
            ])
            pano_up_to_date = (
                not clean
                and steam_dst_game.is_dir()
                and stamp.get("panorama_blake2b") == pano_digest
                and all(p.is_file() for p in expected_js)
            )
            if not pano_up_to_date:
                print(f"[build:{addon_name}] Typechecking & bundling Panorama TypeScript (`tsc` + `esbuild`)...", flush=True)
                if subprocess.run([*_node_bin_cmd("tsc"), "--noEmit", "--project", str(pano_tsconfig)], cwd=REPO_ROOT).returncode != 0:
                    raise RuntimeError("Panorama TypeScript typecheck failed.")
                esbuild_cmd = _node_bin_cmd("esbuild")
                out_js_dir.mkdir(parents=True, exist_ok=True)
                for entry_ts in entry_ts_list:
                    out_js = out_js_dir / f"{entry_ts.stem}.js"
                    tmp_js = out_js.with_name(f".{entry_ts.stem}.{os.getpid()}.esbuild.tmp")
                    try:
                        eb_cmd = [*esbuild_cmd, str(entry_ts), "--bundle", "--target=es2020", "--format=iife", f"--outfile={tmp_js}"]
                        if subprocess.run(eb_cmd, cwd=REPO_ROOT).returncode != 0:
                            raise RuntimeError(f"esbuild failed on {entry_ts}")
                        new_bytes = tmp_js.read_bytes()
                        if out_js.is_file() and out_js.read_bytes() == new_bytes:
                            tmp_js.unlink(missing_ok=True)
                        else:
                            os.replace(tmp_js, out_js)
                    finally:
                        tmp_js.unlink(missing_ok=True)
                stamp["panorama_blake2b"] = pano_digest
                _save_build_stamp(addon_name, stamp)

        maps_dir = addon_dir / "content" / "maps"
        if compile_maps and maps_dir.is_dir():
            for kv2_map in sorted(maps_dir.glob("*.kv2.vmap")):
                bin_map = maps_dir / f"{kv2_map.name[:-len('.kv2.vmap')]}.vmap"
                if _is_source_dirty(kv2_map, bin_map, clean=clean):
                    print(f"[build:{addon_name}] Packing {kv2_map.name} -> {bin_map.name} via dmxconvert...", flush=True)
                    ok, out = dmxconvert_vmap(kv2_map, bin_map, output_encoding="binary", tools_dir=tools_dir)
                    if not ok:
                        raise RuntimeError(f"dmxconvert failed on {kv2_map}:\n{out}")

        dst_game, _dst_content = sync_repo_addon(addon_name, tools_dir=tools_dir, clean=clean, skip_maps=not compile_maps)
        tools_content_addon = tools.root / "content" / "dota_addons" / addon_name
        tools_game_addon = tools.root / "game" / "dota_addons" / addon_name
        rc_compiled_any = False

        if not skip_panorama:
            dirty_pano = _collect_dirty_panorama_files(tools_content_addon / "panorama", tools_game_addon / "panorama", clean=clean)
            if dirty_pano:
                print(f"[build:{addon_name}] Compiling {len(dirty_pano)} Panorama asset(s) in 1 batch...", flush=True)
                ok, out = compile_resources_batch(dirty_pano, tools_dir=tools_dir)
                if not ok:
                    raise RuntimeError(f"Batched Panorama resourcecompiler failed:\n{out}")
                rc_compiled_any = True

        src_particles, out_particles = tools_content_addon / "particles", tools_game_addon / "particles"
        if src_particles.is_dir():
            dirty_vpcf = [
                vf
                for vf in sorted(src_particles.rglob("*.vpcf"))
                if _is_source_dirty(vf, out_particles / vf.relative_to(src_particles).with_suffix(".vpcf_c"), clean=clean)
            ]
            if dirty_vpcf:
                print(f"[build:{addon_name}] Compiling {len(dirty_vpcf)} Particle `.vpcf` asset(s) in 1 batch...", flush=True)
                ok, out = compile_resources_batch(dirty_vpcf, tools_dir=tools_dir)
                if not ok:
                    raise RuntimeError(f"Batched Particle resourcecompiler failed:\n{out}")
                rc_compiled_any = True

        src_maps, out_maps = tools_content_addon / "maps", tools_game_addon / "maps"
        if compile_maps and src_maps.is_dir():
            dirty_map_vtex = [
                vt
                for vt in sorted(src_maps.rglob("*.vtex"))
                if _is_source_dirty(vt, out_maps / vt.relative_to(src_maps).with_suffix(".vtex_c"), clean=clean)
            ]
            if dirty_map_vtex:
                ok, out = compile_resources_batch(dirty_map_vtex, tools_dir=tools_dir)
                if not ok:
                    raise RuntimeError(f"Map .vtex resourcecompiler failed:\n{out}")
                rc_compiled_any = True

            for vmap in sorted(src_maps.glob("*.vmap")):
                if vmap.name.endswith(".kv2.vmap"):
                    continue
                if clean or include_vis or full_lighting or _is_source_dirty(vmap, out_maps / f"{vmap.stem}.vpk", clean=clean):
                    print(f"[build:{addon_name}] Fast-compiling map {vmap.name}...", flush=True)
                    ok, out = compile_resource(
                        vmap, tools_dir=tools_dir, include_vis=include_vis, full_lighting=full_lighting, sync_addon=False
                    )
                    if not ok:
                        raise RuntimeError(f"Map compile failed on {vmap}:\n{out}")
                    rc_compiled_any = True

        pulled = 0
        if rc_compiled_any or clean:
            if tools_game_addon.is_dir():
                try:
                    same_game = tools_game_addon.resolve() == dst_game.resolve()
                except OSError:
                    same_game = False
                if not same_game:
                    _pull_compiled_game_outputs(tools_game_addon, dst_game)
            pulled = _pull_compiled_game_outputs(dst_game, addon_dir / "game")
        print(f"[build:{addon_name}] Build & Btrfs sync complete! (pulled {pulled} updated compiled artifact(s))", flush=True)
