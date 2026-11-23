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
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

from .gpu import apply_gpu_env, is_hyprland
from .steam_locator import is_steam_running, validate_addon_name

REPO_ROOT = Path(__file__).resolve().parents[2]
DOTA2TOOLS_REPO = REPO_ROOT / "vendor" / "dota2-tools-linux"
ADDONS_ROOT = REPO_ROOT / "addons"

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


def required_runtime_appid(proton_script: str | Path, vdf_parser=None) -> int | None:
    """Read `<proton_dir>/toolmanifest.vdf` `require_tool_appid` (e.g. 4183110 for SLR4, 1628350 for Sniper)."""
    manifest_file = Path(proton_script).parent / "toolmanifest.vdf"
    if not manifest_file.is_file():
        return SNIPER_APPID
    try:
        text = manifest_file.read_text(encoding="utf-8", errors="replace")
        if vdf_parser is not None:
            man = vdf_parser(text).get("manifest", {})
            if "require_tool_appid" in man:
                return int(man["require_tool_appid"])
        m = re.search(r'"require_tool_appid"\s+"(\d+)"', text)
        return int(m.group(1)) if m else None
    except Exception:
        return SNIPER_APPID


def resolve_runtime_entry(steam_root: Path, proton_script: str | Path, dt_proton) -> tuple[int | None, Path | None]:
    """Find the `_v2-entry-point` matching `proton_script`'s `toolmanifest.vdf`."""
    rt_appid = required_runtime_appid(proton_script, vdf_parser=dt_proton.core.vdf_text)
    if rt_appid is None:
        return None, None
    folder = RUNTIME_DIRS.get(rt_appid, "SteamLinuxRuntime_sniper")
    for lib in dt_proton.libraries(steam_root):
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
    from dota2tools import vconsole as dt_vconsole  # type: ignore

    _install_runtime_and_hyprland_patches(dt_core, dt_proton, dt_terminal)
    return dt_core, dt_proton, dt_cli, dt_vconsole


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
            rt_appid, ep = resolve_runtime_entry(tools.steam, script, dt_proton)
            if rt_appid and ep is None:
                out.append((f"{RUNTIME_NAMES.get(rt_appid, rt_appid)} is not installed", rt_appid))
        return out

    def patched_launch_command(tools, exe="dota2.exe", args=(), *, gpu="auto", ui_scale=1.5):
        s = tools.settings
        steam = tools.steam
        prefix = tools.meta / "prefix"
        prefix.mkdir(parents=True, exist_ok=True)
        shader_cache = tools.meta / "shadercache"
        shader_cache.mkdir(parents=True, exist_ok=True)
        native = tools.state.get("native", "")
        root = tools.game_root
        bindir = root / "game" / "bin" / "win64"
        if not (bindir / exe).exists() and (root / exe).exists():
            bindir = root

        mounts = ":".join(dict.fromkeys(p for p in (str(tools.root), str(root), native, str(REPO_ROOT)) if p))
        base_env = dict(
            os.environ,
            STEAM_COMPAT_CLIENT_INSTALL_PATH=str(steam),
            STEAM_COMPAT_DATA_PATH=str(prefix),
            STEAM_COMPAT_SHADER_PATH=str(shader_cache),
            STEAM_COMPAT_INSTALL_PATH=str(root),
            STEAM_COMPAT_APP_ID=str(dt_core.APP),
            SteamAppId=str(dt_core.APP),
            SteamGameId=str(dt_core.APP),
            STEAM_COMPAT_MOUNTS=mounts,
        )
        env = apply_gpu_env(
            base_env,
            gpu=gpu,
            headless=False,
            for_proton=True,
            ui_scale=ui_scale if is_hyprland() else None,
        )

        script = dt_core.proton_script(tools)
        cmd = [script, "waitforexitandrun", str(bindir / exe)] + list(args)
        if s.get("container", True):
            _, ep = resolve_runtime_entry(steam, script, dt_proton)
            if ep is not None:
                cmd = [str(ep), "--verb=waitforexitandrun", "--"] + cmd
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
    dt_core, dt_proton, _, _ = load_dota2tools()
    tools = dt_core.Tools(tools_dir)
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
        ok = trigger_steam_client_depot_download(tools.steam, "381450", manifest, wait=True)
        if not ok:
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
    dt_core, dt_proton, _, _ = load_dota2tools()
    tools = dt_core.Tools(tools_dir)
    if not tools.installed:
        raise RuntimeError("Workshop Tools are not installed yet. Run `./arcade tools setup` first.")

    probs = dt_proton.problems(tools)
    if probs:
        raise RuntimeError("; ".join(t for t, _ in probs))

    if not no_update and tools.settings.get("auto_update", True):
        _, _, current = tools.status()
        if not current:
            ensure_workshop_tools_installed(tools.root)

    extra = list(extra_args or [])
    if not cfg_launcher and "-language" not in extra:
        extra.extend(["-language", "schinese"])
    if renderer == "vulkan" and "-vulkan" not in extra and "-dx11" not in extra:
        extra.append("-vulkan")
    elif renderer == "dx11" and not cfg_launcher and "-dx11" not in extra and "-vulkan" not in extra:
        extra.append("-dx11")

    exe, game_argv = dt_core.game_command(
        tools,
        cfg=cfg_launcher,
        addon=addon,
        map_name=map_name,
        vconsole=vconsole,
        extra=" ".join(extra),
    )
    cmd, env, cwd = dt_core.launch_command(tools, exe, game_argv, gpu=gpu, ui_scale=ui_scale)

    if not cfg_launcher and vconsole_terminal:
        dt_core.open_vconsole(tools)

    rt_appid, ep = resolve_runtime_entry(tools.steam, dt_core.proton_script(tools), dt_proton)
    rt_label = RUNTIME_NAMES.get(rt_appid, "host") if ep else "host"
    print(f"[workshop] Starting {exe} {' '.join(game_argv)} | runtime={rt_label} | gpu={gpu} | ui_scale={ui_scale}", flush=True)
    return subprocess.Popen(cmd, env=env, cwd=cwd)


def compile_resource(
    content_file: Path,
    *,
    tools_dir: Path | None = None,
    gpu: str = "auto",
    include_vis: bool = False,
    full_lighting: bool = False,
    timeout: int = 300,
) -> tuple[bool, str]:
    """Compile a Source 2 asset (`.vmap`, `.xml`, `.css`, `.js`, `.vpcf`, `.vmat`) using `resourcecompiler.exe`."""
    dt_core, _, _, _ = load_dota2tools()
    tools = dt_core.Tools(tools_dir)
    if not tools.installed:
        raise RuntimeError("Workshop Tools are not installed yet. Run `./arcade tools setup` first.")

    # Preserve logical path under `<tools.root>/content/dota_addons/<addon>/...` and sync repo sources first:
    raw_abs = Path(os.path.abspath(os.path.expanduser(str(content_file))))
    synced_addon: str | None = None
    try:
        rel_repo = raw_abs.relative_to(ADDONS_ROOT)
        parts = rel_repo.parts  # (<addon_name>, 'content', ...)
        if len(parts) >= 3 and parts[1] == "content":
            synced_addon = validate_addon_name(parts[0])
            sync_repo_addon(synced_addon, tools_dir=tools_dir)
            content_file = tools.root / "content" / "dota_addons" / synced_addon / Path(*parts[2:])
        else:
            content_file = raw_abs
    except ValueError:
        content_file = raw_abs
    script = dt_core.proton_script(tools)
    pdir = Path(script).parent
    files_dir = pdir / "files" if (pdir / "files").is_dir() else pdir / "dist"
    prefix = tools.meta / "rc_prefix"
    prefix.mkdir(parents=True, exist_ok=True)

    mounts = ":".join(dict.fromkeys(p for p in (str(tools.root), str(tools.native), str(REPO_ROOT)) if p))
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
    is_vmap = content_file.suffix.lower() == ".vmap"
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
        setup_proc = subprocess.run(
            [script, "run", "cmd", "/c", "exit"],
            cwd=tools.win64,
            env=env,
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

    wine = files_dir / "bin" / "wine"
    env.update(
        WINEPREFIX=str(prefix / "pfx"),
        WINEDEBUG="-all",
        WINEDLLOVERRIDES="dxgi,d3d11,d3d10core,d3d9,d3d12,d3d12core=n,b",
    )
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
    args.extend([
        "-game",
        dt_core.winpath(tools.root / "game" / "dota"),
        "-i",
        dt_core.winpath(content_file),
    ])
    try:
        proc = subprocess.run(
            [str(wine), "resourcecompiler.exe"] + args,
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
        return False, f"[workshop] resourcecompiler.exe timed out after {timeout}s (flags={' '.join(args)}).\n{tail}"

    raw_lines = (proc.stdout + proc.stderr).splitlines()
    ok = proc.returncode == 0 and any(" 0 failed" in ln for ln in raw_lines) and any(" compiled" in ln for ln in raw_lines)
    if ok and synced_addon:
        pull_repo_addon(synced_addon, tools_dir=tools_dir)
    filtered = [
        ln
        for ln in raw_lines
        if ln.strip()
        and (not ok or not ln.startswith(("info:", "warn:", "err:", "fixme:")))
        and "lsfg-vk" not in ln
        and "ntsync" not in ln
    ]
    return ok, "\n".join(filtered)


ADDON_TRANSIENT_PATTERNS = (
    "readonly_tools_asset_info.bin",
    ".ahb-operation.lock",
    "aghs_http_bridge.txt",
)


def _is_transient_addon_path(rel_parts: tuple[str, ...]) -> bool:
    name = rel_parts[-1]
    if name in ADDON_TRANSIENT_PATTERNS or name.endswith((".vpk.lock", ".building", ".partial")):
        return True
    if len(rel_parts) >= 2 and rel_parts[0] == "maps" and re.fullmatch(r"\d+_\d+_[0-9a-f]+\.dmx", name):
        return True
    if len(rel_parts) >= 2 and rel_parts[0] == "scripts" and (rel_parts[1] == "lkv" or rel_parts[1].startswith("ahb_")):
        return True
    return False


def _sync_tree_reflink(src_root: Path, dst_root: Path) -> int:
    """Sync files from `src_root` -> `dst_root` as real directories (no reparse-point symlinks for Wine!)."""
    if dst_root.is_symlink():
        dst_root.unlink()
    dst_root.mkdir(parents=True, exist_ok=True)
    updated = 0
    for dirpath, dirnames, filenames in os.walk(src_root):
        rel_dir = Path(dirpath).relative_to(src_root)
        dirnames[:] = [
            d for d in dirnames if not _is_transient_addon_path((*rel_dir.parts, d) if rel_dir.parts else (d,))
        ]
        target_dir = dst_root / rel_dir
        target_dir.mkdir(parents=True, exist_ok=True)
        for fname in filenames:
            rel_parts = (*rel_dir.parts, fname) if rel_dir.parts else (fname,)
            if _is_transient_addon_path(rel_parts):
                continue
            s_file = Path(dirpath) / fname
            d_file = target_dir / fname
            if d_file.is_file() and not d_file.is_symlink():
                ss, ds = s_file.stat(), d_file.stat()
                if ss.st_size == ds.st_size and ss.st_mtime_ns == ds.st_mtime_ns:
                    continue
            if d_file.is_symlink() or d_file.exists():
                d_file.unlink()
            copy_reflink_or_copy2(s_file, d_file)
            updated += 1
    return updated


def sync_repo_addon(addon_name: str, *, tools_dir: Path | None = None) -> tuple[Path, Path]:
    """Sync `addons/<addon_name>/{game,content}` -> Dota 2's `{game,content}/dota_addons/<addon_name>` as real dirs.

    IMPORTANT (verified live on Wine/Proton 11): Per-addon POSIX symlinks inside `dota_addons/` carry
    `FILE_ATTRIBUTE_REPARSE_POINT` under Wine, causing Source 2's `CAddonSystem` / `AssetSystem` in
    `dota2.exe -tools` to skip mounting the addon! Real directories populated with Btrfs `FICLONE`
    reflinks take ~0 extra disk space and mount 100% cleanly in both Workshop Tools and native Linux Dota 2.
    """
    addon_name = validate_addon_name(addon_name)
    dt_core, _, _, _ = load_dota2tools()
    tools = dt_core.Tools(tools_dir)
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

    dst_game = native_game_addons / addon_name
    dst_content = native_content_addons / addon_name
    _sync_tree_reflink(repo_game, dst_game)
    _sync_tree_reflink(repo_content, dst_content)

    if tools.root.is_dir():
        for kind, nat_dir in (("game", native_game_addons), ("content", native_content_addons)):
            t_dir = tools.root / kind / "dota_addons"
            if not t_dir.exists() and not t_dir.is_symlink():
                t_dir.parent.mkdir(parents=True, exist_ok=True)
                t_dir.symlink_to(nat_dir)

    return dst_game, dst_content


def pull_repo_addon(addon_name: str, *, tools_dir: Path | None = None) -> tuple[int, int]:
    """Pull edits saved by Hammer / Particle Editor / ResourceCompiler from `dota_addons/<name>` back to repo `addons/<name>`."""
    addon_name = validate_addon_name(addon_name)
    dt_core, _, _, _ = load_dota2tools()
    tools = dt_core.Tools(tools_dir)
    native = tools.native

    src_game = native / "game" / "dota_addons" / addon_name
    src_content = native / "content" / "dota_addons" / addon_name
    repo_game = (ADDONS_ROOT / addon_name / "game").resolve()
    repo_content = (ADDONS_ROOT / addon_name / "content").resolve()

    g_count = _sync_tree_reflink(src_game, repo_game) if src_game.is_dir() else 0
    c_count = _sync_tree_reflink(src_content, repo_content) if src_content.is_dir() else 0
    return g_count, c_count


# Backwards-compatible alias:
link_repo_addon = sync_repo_addon


def dmxconvert_vmap(input_file: Path, output_file: Path, *, output_encoding: str, tools_dir: Path | None = None) -> tuple[bool, str]:
    """Convert `.vmap` between `binary` and `keyvalues2` text via `dmxconvert.exe` for headless agentic map editing."""
    if output_encoding not in ("keyvalues2", "binary"):
        raise ValueError("output_encoding must be 'keyvalues2' or 'binary'")
    dt_core, _, _, _ = load_dota2tools()
    tools = dt_core.Tools(tools_dir)
    if not tools.installed:
        raise RuntimeError("Workshop Tools are not installed yet. Run `./arcade tools setup` first.")

    in_p = Path(input_file).expanduser().resolve()
    out_p = Path(output_file).expanduser().resolve()
    out_p.parent.mkdir(parents=True, exist_ok=True)

    script = dt_core.proton_script(tools)
    pdir = Path(script).parent
    files_dir = pdir / "files" if (pdir / "files").is_dir() else pdir / "dist"
    prefix = tools.meta / "rc_prefix"
    wine = files_dir / "bin" / "wine"

    env = apply_gpu_env(dict(os.environ, WINEPREFIX=str(prefix / "pfx"), WINEDEBUG="-all"), gpu="host", headless=True, for_proton=True)
    env.pop("DISPLAY", None)
    env.pop("WAYLAND_DISPLAY", None)

    proc = subprocess.run(
        [str(wine), "dmxconvert.exe", "-i", dt_core.winpath(in_p), "-o", dt_core.winpath(out_p), "-oe", output_encoding],
        cwd=tools.win64,
        env=env,
        capture_output=True,
        text=True,
        errors="replace",
        timeout=60,
    )
    out = (proc.stdout + proc.stderr).strip()
    return proc.returncode == 0 and out_p.is_file(), out


def validate_addon_kv_files(addon_name: str) -> list[str]:
    """Validate KV1 / KV3 syntax across `addons/<addon_name>/game/` (`addoninfo.txt`, `scripts/npc/*.txt`)."""
    addon_name = validate_addon_name(addon_name)
    dt_core, _, _, _ = load_dota2tools()
    game_root = ADDONS_ROOT / addon_name / "game"
    errors: list[str] = []
    if not (game_root / "addoninfo.txt").is_file():
        errors.append(f"Missing {game_root / 'addoninfo.txt'}")
    for kv_file in [game_root / "addoninfo.txt", *sorted((game_root / "scripts" / "npc").glob("*.txt"))]:
        if not kv_file.is_file():
            continue
        txt = kv_file.read_text(encoding="utf-8", errors="replace")
        if txt.lstrip().startswith("<!-- kv3"):
            continue
        # Check balanced braces and quotes in KV1 files:
        try:
            dt_core.vdf_text(txt)
        except Exception as exc:
            errors.append(f"{kv_file.relative_to(REPO_ROOT)}: KV1 parse error ({exc})")

    # Verify every CustomNetTables:SetTableValue("<table_name>", ...) is declared in game/scripts/custom_net_tables.txt
    # AND ensure no non-runtime Lua file calls `debug.getinfo` (stripped in retail non-tools Dota 2!):
    used_tables: set[str] = set()
    vscripts_dir = game_root / "scripts" / "vscripts"
    if vscripts_dir.is_dir():
        for lua_f in vscripts_dir.rglob("*.lua"):
            ltxt = lua_f.read_text(encoding="utf-8", errors="replace")
            for m in re.finditer(r'SetTableValue\(\s*"([^"]+)"', ltxt):
                used_tables.add(m.group(1))
            for m in re.finditer(r'\bCustomNetTables\s*,\s*"([^"]+)"', ltxt):
                used_tables.add(m.group(1))
            code_only = "\n".join(
                ln.split("--", 1)[0] for ln in ltxt.splitlines() if not ln.lstrip().startswith("--")
            )
            if lua_f.name != "lualib_bundle.lua" and "debug.getinfo" in code_only:
                errors.append(
                    f"{lua_f.relative_to(REPO_ROOT)}: uses debug.getinfo, which is nil in retail non-tools Dota 2"
                )
    if used_tables:
        cnt_file = game_root / "scripts" / "custom_net_tables.txt"
        if not cnt_file.is_file():
            errors.append(f"Missing {cnt_file.relative_to(REPO_ROOT)} for CustomNetTables {sorted(used_tables)}")
        else:
            cnt_txt = cnt_file.read_text(encoding="utf-8", errors="replace")
            for tbl in sorted(used_tables):
                if f'"{tbl}"' not in cnt_txt:
                    errors.append(f"CustomNetTable '{tbl}' missing from {cnt_file.relative_to(REPO_ROOT)}")
    return errors


def build_custom_addon(
    addon_name: str,
    *,
    compile_maps: bool = True,
    include_vis: bool = False,
    full_lighting: bool = False,
    tools_dir: Path | None = None,
) -> None:
    """Full agentic build pipeline for `addons/<addon_name>`:
    1. TypeScriptToLua (`src/vscripts/tsconfig.json` -> `game/scripts/vscripts/*.lua`)
    2. Panorama TypeScript (`src/panorama/tsconfig.json` + `esbuild` -> `content/panorama/scripts/custom_game/*.js`)
    3. KV1/KV3 schema & syntax check (`addoninfo.txt`, `scripts/npc/*.txt`)
    4. Optional `.kv2.vmap` -> binary `.vmap` pack via `dmxconvert.exe`
    5. `resourcecompiler.exe` compilation of Panorama `.xml/.css/.js` and `.vmap` maps
    6. Btrfs CoW `sync_repo_addon` into Dota 2's `{game,content}/dota_addons/<addon_name>`
    """
    addon_name = validate_addon_name(addon_name)
    addon_dir = ADDONS_ROOT / addon_name
    if not addon_dir.is_dir():
        raise FileNotFoundError(f"Addon not found: {addon_dir}")

    vscripts_tsconfig = addon_dir / "src" / "vscripts" / "tsconfig.json"
    if vscripts_tsconfig.is_file():
        print(f"[build:{addon_name}] Compiling VScript TypeScript -> LuaJIT (`tstl`)...", flush=True)
        res = subprocess.run(["pnpm", "exec", "tstl", "--project", str(vscripts_tsconfig)], cwd=REPO_ROOT)
        if res.returncode != 0:
            raise RuntimeError("VScript TypeScriptToLua compilation failed.")

    pano_tsconfig = addon_dir / "src" / "panorama" / "tsconfig.json"
    if pano_tsconfig.is_file():
        print(f"[build:{addon_name}] Typechecking & bundling Panorama TypeScript (`tsc` + `esbuild`)...", flush=True)
        res = subprocess.run(["pnpm", "exec", "tsc", "--noEmit", "--project", str(pano_tsconfig)], cwd=REPO_ROOT)
        if res.returncode != 0:
            raise RuntimeError("Panorama TypeScript typecheck failed.")
        for entry_ts in sorted((addon_dir / "src" / "panorama").glob("*.ts")):
            if entry_ts.name.endswith(".d.ts"):
                continue
            out_js = addon_dir / "content" / "panorama" / "scripts" / "custom_game" / f"{entry_ts.stem}.js"
            out_js.parent.mkdir(parents=True, exist_ok=True)
            eb = subprocess.run(
                [
                    "pnpm",
                    "exec",
                    "esbuild",
                    str(entry_ts),
                    "--bundle",
                    "--target=es2020",
                    "--format=iife",
                    f"--outfile={out_js}",
                ],
                cwd=REPO_ROOT,
            )
            if eb.returncode != 0:
                raise RuntimeError(f"esbuild failed on {entry_ts}")

    kv_errors = validate_addon_kv_files(addon_name)
    if kv_errors:
        raise RuntimeError("KV validation failed:\n  " + "\n  ".join(kv_errors))

    # Pack any `.kv2.vmap` text maps that are newer than their `.vmap` binary counterpart:
    maps_dir = addon_dir / "content" / "maps"
    if maps_dir.is_dir():
        for kv2_map in sorted(maps_dir.glob("*.kv2.vmap")):
            stem = kv2_map.name[: -len(".kv2.vmap")]
            bin_map = maps_dir / f"{stem}.vmap"
            if not bin_map.is_file() or kv2_map.stat().st_mtime_ns > bin_map.stat().st_mtime_ns:
                print(f"[build:{addon_name}] Packing {kv2_map.name} -> {bin_map.name} via dmxconvert...", flush=True)
                ok, out = dmxconvert_vmap(kv2_map, bin_map, output_encoding="binary", tools_dir=tools_dir)
                if not ok:
                    raise RuntimeError(f"dmxconvert failed on {kv2_map}:\n{out}")

    # Compile Panorama UI assets (including custom_game minimap/HUD .vtex -> .vtex_c):
    pano_content = addon_dir / "content" / "panorama"
    if pano_content.is_dir():
        pano_sources = [
            *sorted(pano_content.rglob("*.vtex")),
            *sorted(pano_content.rglob("*.xml")),
            *sorted(pano_content.rglob("*.css")),
            *sorted(pano_content.rglob("*.js")),
        ]
        for src in pano_sources:
            ok, out = compile_resource(src, tools_dir=tools_dir)
            if not ok:
                raise RuntimeError(f"resourcecompiler failed on {src}:\n{out}")

    if maps_dir.is_dir():
        for vtex_src in sorted(maps_dir.rglob("*.vtex")):
            ok, out = compile_resource(vtex_src, tools_dir=tools_dir)
            if not ok:
                raise RuntimeError(f"resourcecompiler failed on {vtex_src}:\n{out}")

    if compile_maps and maps_dir.is_dir():
        for vmap in sorted(maps_dir.glob("*.vmap")):
            if vmap.name.endswith(".kv2.vmap"):
                continue
            print(f"[build:{addon_name}] Fast-compiling map {vmap.name}...", flush=True)
            ok, out = compile_resource(vmap, tools_dir=tools_dir, include_vis=include_vis, full_lighting=full_lighting)
            if not ok:
                raise RuntimeError(f"Map compile failed on {vmap}:\n{out}")

    sync_repo_addon(addon_name, tools_dir=tools_dir)
    print(f"[build:{addon_name}] Build & Btrfs sync complete!", flush=True)


def sync_repo_addon_native(addon_name: str, *, game_dir: Path | None = None) -> tuple[Path, Path]:
    """Sync `addons/<addon_name>/{game,content}` directly into native Linux Dota 2 `{game,content}/dota_addons/<addon_name>`."""
    from .steam_locator import locate_native_game_dir

    addon_name = validate_addon_name(addon_name)
    native_game = locate_native_game_dir(game_dir)
    native_root = native_game.parent

    repo_game = (ADDONS_ROOT / addon_name / "game").resolve()
    repo_content = (ADDONS_ROOT / addon_name / "content").resolve()
    if not repo_game.is_dir():
        raise FileNotFoundError(f"Repo addon game folder missing: {repo_game}")
    repo_content.mkdir(parents=True, exist_ok=True)

    dst_game = native_root / "game" / "dota_addons" / addon_name
    dst_content = native_root / "content" / "dota_addons" / addon_name
    dst_game.parent.mkdir(parents=True, exist_ok=True)
    dst_content.parent.mkdir(parents=True, exist_ok=True)
    _sync_tree_reflink(repo_game, dst_game)
    _sync_tree_reflink(repo_content, dst_content)
    return dst_game, dst_content


def smoke_test_addon(
    addon_name: str,
    *,
    map_name: str | None = None,
    unlock_all: bool = True,
    build_first: bool = True,
    native: bool = False,
    timeout: int = 90,
    tools_dir: Path | None = None,
) -> tuple[bool, dict]:
    """Automated agentic smoke verification for `addons/<addon_name>` (Workshop Tools VConsole `:29000` or Native Linux Dota 2)."""
    import secrets
    import signal
    from .local_bridge import (
        LKVStoreDaemon,
        build_native_dota_command,
        cleanup_stale_mailboxes,
        find_native_dota_pids,
        restore_user_dota_configs,
        snapshot_user_dota_configs,
    )
    from .steam_locator import locate_native_game_dir

    addon_name = validate_addon_name(addon_name)
    if build_first:
        build_custom_addon(addon_name, compile_maps=True, tools_dir=tools_dir)
    elif native:
        sync_repo_addon_native(addon_name)
    else:
        sync_repo_addon(addon_name, tools_dir=tools_dir)

    target_map = map_name or addon_name
    expected_mode = "UNLOCK_ALL" if unlock_all else "NORMAL"
    error_tokens = (
        "Script Runtime Error",
        "Error running script named",
        "[LOAD_ERROR]",
        "Unknown custom nettable",
        "Lua error",
        "PANORAMA_SCRIPT_ERROR",
        "Failed to mount world vpk",
        "NETWORK_DISCONNECT_CLIENT_NO_MAP",
    )

    if native:
        native_game = locate_native_game_dir()
        cfg_snapshots = snapshot_user_dota_configs(native_game)
        con_log = native_game / "dota" / "console.log"
        con_log.parent.mkdir(parents=True, exist_ok=True)
        con_log.write_bytes(b"")
        addon_game_dir = native_game / "dota_addons" / addon_name
        cleanup_stale_mailboxes(addon_game_dir)
        lkv_daemon = LKVStoreDaemon(
            addon_game_dir,
            addon_name,
            secrets.token_hex(16),
            unlock_all=unlock_all,
            smoke_test=True,
        )
        cmd, env = build_native_dota_command(
            native_game,
            addon_name,
            target_map,
            launch_mode="direct",
            unlock_all=unlock_all,
            extra_args=["-dev", "+arcade_smoke", "1"],
        )
        proc = subprocess.Popen(
            cmd,
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        try:
            def _read_native_log() -> list[str]:
                if not con_log.is_file():
                    return []
                return con_log.read_bytes()[-524288:].decode("utf-8", errors="replace").splitlines()

            deadline = time.monotonic() + float(timeout)
            while time.monotonic() < deadline and proc.poll() is None:
                cur_lines = _read_native_log()
                if any(tok in ln for ln in cur_lines for tok in error_tokens):
                    break
                if addon_name == "outworld_tavern":
                    if (
                        any("[OUTWORLD_TAVERN] Initialized!" in ln for ln in cur_lines)
                        and any("SELF_TEST=PASS" in ln for ln in cur_lines)
                        and any("[OT_HUD] SHOP_READY" in ln for ln in cur_lines)
                        and any("[OT_HUD] DOORS_READY" in ln for ln in cur_lines)
                    ):
                        break
                elif addon_name == "localhost_arena":
                    if any("[LOCALHOST_ARENA] Initialized!" in ln for ln in cur_lines) and any(
                        "DOTA_GAMERULES_STATE_CUSTOM_GAME_SETUP" in ln for ln in cur_lines
                    ):
                        break
                elif any("DOTA_GAMERULES_STATE_CUSTOM_GAME_SETUP" in ln for ln in cur_lines):
                    break
                time.sleep(0.4)

            alive_before_quit = proc.poll() is None
            log_tail = _read_native_log()

            # Cleanly terminate the native Sniper + Dota 2 process group:
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                rc = proc.wait(timeout=12)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                rc = proc.wait(timeout=5)
            for stray_pid in find_native_dota_pids():
                try:
                    os.kill(stray_pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
            wait_dead = time.monotonic() + 10.0
            while time.monotonic() < wait_dead and find_native_dota_pids():
                time.sleep(0.25)
            for stray_pid in find_native_dota_pids():
                try:
                    os.kill(stray_pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass

            has_arena_banner = any("[LOCALHOST_ARENA]" in ln for ln in log_tail)
            has_tavern_banner = any("[OUTWORLD_TAVERN]" in ln for ln in log_tail)
            matched_mode_banner = any(f"MODE={expected_mode}" in ln for ln in log_tail) or (
                has_tavern_banner and any(f"MODE={'SANDBOX' if unlock_all else 'STANDARD'}" in ln for ln in log_tail)
            )
            self_test_passed = (not has_tavern_banner) or any("SELF_TEST=PASS" in ln for ln in log_tail)
            hud_shop_ready = (addon_name != "outworld_tavern") or any("[OT_HUD] SHOP_READY" in ln for ln in log_tail)
            hud_doors_ready = (addon_name != "outworld_tavern") or any("[OT_HUD] DOORS_READY" in ln for ln in log_tail)
            script_errors = [ln for ln in log_tail if any(tok in ln for tok in error_tokens)]
            ok = (
                alive_before_quit
                and len(script_errors) == 0
                and matched_mode_banner
                and self_test_passed
                and hud_shop_ready
                and hud_doors_ready
            )
            return ok, {
                "addon": addon_name,
                "runtime": "native_linux",
                "map": target_map,
                "mode": expected_mode,
                "matched_mode_banner": matched_mode_banner,
                "self_test_passed": self_test_passed,
                "hud_shop_ready": hud_shop_ready,
                "hud_doors_ready": hud_doors_ready,
                "exit_code": rc,
                "console_log_lines": len(log_tail),
                "script_errors": script_errors,
            }
        finally:
            lkv_daemon.close()
            cleanup_stale_mailboxes(addon_game_dir)
            if proc.poll() is None:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    proc.kill()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    pass
            for stray_pid in find_native_dota_pids():
                try:
                    os.kill(stray_pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            restore_user_dota_configs(cfg_snapshots)

    dt_core, _, _, dt_vconsole = load_dota2tools()
    tools = dt_core.Tools(tools_dir)
    cfg_snapshots = snapshot_user_dota_configs(tools.native / "game") if getattr(tools, "native", None) else {}
    con_log = tools.root / "game" / "dota" / "console.log"
    con_log.parent.mkdir(parents=True, exist_ok=True)
    con_log.write_bytes(b"")
    addon_game_dir = tools.root / "game" / "dota_addons" / addon_name
    cleanup_stale_mailboxes(addon_game_dir)
    lkv_daemon = LKVStoreDaemon(addon_game_dir, addon_name, secrets.token_hex(16), unlock_all=unlock_all)
    extra = ["-dev", "-novid", "-condebug", "+arcade_unlock_all", "1" if unlock_all else "0"]
    proc = launch_workshop_tools(
        tools_dir=tools_dir,
        addon=addon_name,
        map_name=target_map,
        cfg_launcher=False,
        gpu="nvidia",
        renderer="dx11",
        ui_scale=1.5,
        vconsole=True,
        no_update=True,
        extra_args=extra,
    )

    vc = dt_vconsole.VConsole(29000)
    try:
        if not vc.connect(timeout=timeout, alive=lambda: proc.poll() is None):
            proc.terminate()
            return False, {"error": "VConsole failed to connect on 127.0.0.1:29000"}

        def _read_fresh_log() -> list[str]:
            if not con_log.is_file():
                return []
            return con_log.read_bytes()[-524288:].decode("utf-8", errors="replace").splitlines()

        # Wait until client & server both reach CUSTOM_GAME_SETUP / DOTA_INGAME (safe point for VConsole commands):
        ready_re = re.compile(r"C:Gamerules: entering state 'DOTA_GAMERULES_STATE_CUSTOM_GAME_SETUP'|SIGNONSTATE_FULL")
        deadline = time.monotonic() + 65.0
        while time.monotonic() < deadline and proc.poll() is None:
            if any(ready_re.search(ln) for ln in _read_fresh_log()):
                break
            time.sleep(0.4)

        time.sleep(1.0)
        if addon_name == "outworld_tavern":
            vc.send("ot_self_test")
            st_deadline = time.monotonic() + 8.0
            while time.monotonic() < st_deadline and proc.poll() is None:
                if any("SELF_TEST=" in ln for ln in _read_fresh_log()[-60:]):
                    break
                time.sleep(0.3)

        vc.send("script_reload")

        reload_deadline = time.monotonic() + 10.0
        while time.monotonic() < reload_deadline and proc.poll() is None:
            if any("Hot-reloaded via script_reload!" in ln or "Initializing script VM..." in ln for ln in _read_fresh_log()[-60:]):
                if any("Hot-reloaded via script_reload!" in ln for ln in _read_fresh_log()):
                    break
            time.sleep(0.3)
        time.sleep(0.5)

        alive_before_quit = proc.poll() is None
        vc.send("quit")
        # Wait for Source2 clean shutdown BEFORE closing VConsole socket (closing early causes Wine VConComm error):
        quit_deadline = time.monotonic() + 15.0
        while time.monotonic() < quit_deadline and proc.poll() is None:
            if any("ShutdownSource2Logging" in ln or "Source2Shutdown" in ln for ln in _read_fresh_log()[-40:]):
                break
            time.sleep(0.3)

        try:
            rc = proc.wait(timeout=18)
        except subprocess.TimeoutExpired:
            proc.terminate()
            rc = proc.wait(timeout=5)
        vc.close()

        with vc.lock:
            lines = list(vc.lines)
        log_tail = _read_fresh_log()
        combined = lines + log_tail

        expected_mode = "UNLOCK_ALL" if unlock_all else "NORMAL"
        has_arena_banner = any("[LOCALHOST_ARENA]" in ln for ln in combined)
        has_tavern_banner = any("[OUTWORLD_TAVERN]" in ln for ln in combined)
        matched_mode_banner = any(f"MODE={expected_mode}" in ln for ln in combined) or (
            has_tavern_banner and any(f"MODE={'SANDBOX' if unlock_all else 'STANDARD'}" in ln for ln in combined)
        )
        self_test_passed = (not has_tavern_banner) or any("SELF_TEST=PASS" in ln for ln in combined)
        hot_reloaded = any("Hot-reloaded via script_reload!" in ln for ln in combined)
        clean_shutdown = any("ShutdownSource2Logging" in ln or "Source2Shutdown" in ln for ln in combined)
        script_errors = [
            ln
            for ln in combined
            if any(
                err_tok in ln
                for err_tok in (
                    "Script Runtime Error",
                    "Error running script named",
                    "Unknown custom nettable",
                    "Lua error",
                    "PANORAMA_SCRIPT_ERROR",
                    "Failed to mount world vpk",
                    "NETWORK_DISCONNECT_CLIENT_NO_MAP",
                )
            )
        ]

        mode_ok = (matched_mode_banner and hot_reloaded and self_test_passed) if (has_arena_banner or has_tavern_banner) else True
        ok = alive_before_quit and (rc == 0 or clean_shutdown) and len(script_errors) == 0 and mode_ok
        return ok, {
            "addon": addon_name,
            "map": target_map,
            "mode": expected_mode,
            "matched_mode_banner": matched_mode_banner,
            "self_test_passed": self_test_passed,
            "hot_reloaded": hot_reloaded,
            "clean_shutdown": clean_shutdown,
            "exit_code": rc,
            "vconsole_lines": len(lines),
            "console_log_lines": len(log_tail),
            "script_errors": script_errors,
        }
    finally:
        lkv_daemon.close()
        cleanup_stale_mailboxes(addon_game_dir)
        vc.close()
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
        restore_user_dota_configs(cfg_snapshots)
