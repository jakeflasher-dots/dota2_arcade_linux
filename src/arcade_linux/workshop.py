# SPDX-License-Identifier: MIT
# Portions of the hybrid Workshop Tools depot/symlink model adapted from `leamare/dota2-tools-linux` (MIT License).
"""Self-contained Dota 2 Workshop Tools manager & incremental builder for CachyOS + Hyprland + Btrfs + Hybrid GPU.

Manages `~/.local/share/dota2-workshop-tools` alongside either Proton (`win64/dota2.exe`) or Native Linux Dota 2:
1. **Runtime auto-matching (`toolmanifest.vdf`)**: Pairs Proton 11 / Experimental / `proton-cachyos-slr` with
   `SteamLinuxRuntime_4` (`appid 4183110`) and Proton 8–10 with `SteamLinuxRuntime_sniper` (`appid 1628350`).
2. **Proton `800 MB` Zero-Download CoW Fast Path + Verified Steam Client DLC Import**:
   - Clones Windows depots `373302` & `373303` instantaneously via Btrfs `FICLONE` when Steam's `dota 2 beta`
     already has matching manifests on Proton, falling back to `DepotDownloader` (`v3.4.0`) on Native Linux.
   - Downloads Workshop Tools DLC (`381450`) via running Steam client (`+download_depot 570 381450 <manifest>` +
     `steam://open/console` reminder), strictly verifying `logs/console_log.txt` completion, expected file count,
     and compiler binary sentinels (`resourcecompiler.exe`, `dmxconvert.exe`, `vrad3.exe`, `hammer.dll`) before import.
3. **Hybrid AMD + NVIDIA RTX 5060 GPU offload & env scrubbing** and headless `resourcecompiler.exe` / `dmxconvert.exe`.
"""
from __future__ import annotations

import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import stat
import subprocess
import sys
import time
from typing import Any
import urllib.request
import zipfile

from .gpu import apply_gpu_env, is_hyprland
from .steam_locator import (
    DOTA_APPID,
    RECOMMENDED_PROTON_APPID,
    RUNTIME_DIRS,
    RUNTIME_NAMES,
    SLR4_APPID,
    SNIPER_APPID,
    SOLDIER_APPID,
    is_steam_running,
    list_installed_protons,
    locate_dota_appmanifest,
    proton_required_runtime_appid,
    resolve_dota_target_manifests,
    resolve_main_repo_root,
    resolve_slr_entrypoint,
    select_preferred_proton,
    steam_roots,
    validate_addon_name,
)
from .vconsole import open_vconsole_terminal

REPO_ROOT = Path(__file__).resolve().parents[2]
ADDONS_ROOT = REPO_ROOT / "addons"
BUILD_STAMPS_DIR = REPO_ROOT / ".cache" / "build_stamps"

FICLONE = 0x40049409
LINK_MIN = 1 << 20  # 1 MiB: >= linked as symlink, < cloned/copied so tools never mutate Steam's files

DEPOTS: tuple[int, ...] = (373302, 373303, 381450)
LOGIN_DEPOTS: frozenset[int] = frozenset({381450})
DEPOTDOWNLOADER_URL = (
    "https://github.com/SteamRE/DepotDownloader/releases/download/"
    "DepotDownloader_3.4.0/DepotDownloader-linux-x64.zip"
)
DEFAULT_TOOLS_DIR = Path.home() / ".local" / "share" / "dota2-workshop-tools"
LEGACY_DESKTOP_ENTRY = Path.home() / ".local" / "share" / "applications" / "dota2-workshop-tools.desktop"

CLIENT_DIRS: tuple[str, ...] = ("steamrt64", "steamrt32", "ubuntu12_64", "ubuntu12_32", "")

REQUIRED_COMPILER_RELPATHS: tuple[str, ...] = (
    "game/bin/win64/dota2.exe",
    "game/bin/win64/resourcecompiler.exe",
    "game/bin/win64/dmxconvert.exe",
    "game/bin/win64/vrad3.exe",
    "game/bin/win64/dota2cfg.exe",
    "game/bin/win64/tools/hammer.dll",
)
DEPOT_381450_SENTINELS: tuple[str, ...] = (
    "game/bin/win64/resourcecompiler.exe",
    "game/bin/win64/dmxconvert.exe",
    "game/bin/win64/vrad3.exe",
    "game/bin/win64/dota2cfg.exe",
    "game/bin/win64/tools/hammer.dll",
    "content/core",
)

SKIP_DIRS: frozenset[str] = frozenset({
    "game/bin/linuxsteamrt64",
    "game/dota/bin/linuxsteamrt64",
    "game/core/bin/linuxsteamrt64",
    "game/bin/win64",
    "game/dota/bin/win64",
    "game/core/bin/win64",
    "content",
    "game/dota_addons",
})
SKIP_FILES: frozenset[str] = frozenset({"game/dota.sh"})
SHARED_DIRS: tuple[str, ...] = ("game/dota_addons", "content/dota_addons")
LEGACY_SETTINGS_DROP_KEYS: frozenset[str] = frozenset({"builds", "render"})


def _default_settings(steam_root: Path | None = None) -> dict[str, Any]:
    sr = steam_root or (steam_roots()[0] if steam_roots() else (Path.home() / ".local" / "share" / "Steam"))
    pref = select_preferred_proton(list_installed_protons(sr))
    default_proton = str(pref["path"]) if pref else str(sr / "steamapps" / "common" / "Proton - Experimental" / "proton")
    return {
        "steam": str(sr),
        "native": "",
        "proton": default_proton,
        "username": "",
        "container": True,
        "auto_update": True,
        "terminal": "",
        "launch": {
            "addon": "",
            "map": "",
            "vconsole": True,
            "extra": "",
            "tray": True,
            "vconsole_terminal": False,
        },
    }


def _merged_dict(base: dict[str, Any], over: dict[str, Any]) -> dict[str, Any]:
    out = dict(base)
    for k, v in over.items():
        if k in LEGACY_SETTINGS_DROP_KEYS:
            continue
        out[k] = _merged_dict(base[k], v) if isinstance(v, dict) and isinstance(base.get(k), dict) else v
    return out


def winpath(path: str | os.PathLike) -> str:
    """Convert a POSIX path to Wine's `Z:\\...` drive path."""
    return "Z:" + str(path).replace("/", "\\")


def _resolve_main_repo_root() -> Path:
    return resolve_main_repo_root(REPO_ROOT)


def _ensure_worktree_node_modules() -> Path:
    """Auto-symlink `<main_repo>/node_modules` and `<main_repo>/.venv` into secondary git worktrees when missing."""
    main_repo = _resolve_main_repo_root()
    if main_repo != REPO_ROOT:
        for name in ("node_modules", ".venv"):
            local_p = REPO_ROOT / name
            main_p = main_repo / name
            if not local_p.exists() and not local_p.is_symlink() and main_p.is_dir():
                try:
                    local_p.symlink_to(main_p)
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
    return proton_required_runtime_appid(proton_script)


def resolve_runtime_entry(steam_root: Path | None, proton_script: str | Path) -> tuple[int | None, Path | None]:
    """Find the `_v2-entry-point` matching `proton_script`'s `toolmanifest.vdf`."""
    return resolve_slr_entrypoint(steam_root, proton_script)


class WorkshopTools:
    """State & directory handle for `~/.local/share/dota2-workshop-tools` (`.dota2_tools/{settings,state,links}.json`)."""

    def __init__(self, root: str | os.PathLike | None = None) -> None:
        raw_root = root or os.environ.get("DOTA2_TOOLS_DIR") or DEFAULT_TOOLS_DIR
        self.root = Path(raw_root).expanduser().resolve()
        self.meta = self.root / ".dota2_tools"
        self.settings_file = self.meta / "settings.json"
        self.state_file = self.meta / "state.json"
        self.links_file = self.meta / "links.json"

    def load(self, f: Path, default: Any) -> Any:
        if not f.is_file():
            return default
        try:
            return json.loads(f.read_text(encoding="utf-8"))
        except Exception:
            return default

    def save(self, f: Path, data: Any) -> None:
        self.meta.mkdir(parents=True, exist_ok=True)
        tmp = f.with_name(f".{f.name}.{os.getpid()}.tmp")
        tmp.write_text(json.dumps(data, indent=1) + "\n", encoding="utf-8")
        os.replace(tmp, f)

    @property
    def win64(self) -> Path:
        return self.root / "game" / "bin" / "win64"

    @property
    def settings(self) -> dict[str, Any]:
        loaded = self.load(self.settings_file, {})
        return _merged_dict(_default_settings(), loaded if isinstance(loaded, dict) else {})

    def save_settings(self, s: dict[str, Any]) -> None:
        cleaned = {k: v for k, v in s.items() if k not in LEGACY_SETTINGS_DROP_KEYS}
        self.save(self.settings_file, cleaned)

    @property
    def state(self) -> dict[str, Any]:
        loaded = self.load(self.state_file, {})
        return loaded if isinstance(loaded, dict) else {}

    def save_state(self, st: dict[str, Any]) -> None:
        self.save(self.state_file, st)

    @property
    def steam(self) -> Path:
        cfg_steam = Path(self.settings["steam"]).expanduser()
        if (cfg_steam / "steamapps").is_dir():
            return cfg_steam.resolve()
        roots = steam_roots()
        return roots[0] if roots else cfg_steam

    @property
    def dota_root(self) -> Path:
        s = self.settings
        return locate_dota_appmanifest(self.steam, s.get("native", ""))[0]

    @property
    def native(self) -> Path:
        """Backward-compatible alias for `.dota_root` (`.../steamapps/common/dota 2 beta`)."""
        return self.dota_root

    def missing_compiler_files(self) -> list[str]:
        return [rel for rel in REQUIRED_COMPILER_RELPATHS if not (self.root / rel).is_file()]

    @property
    def compiler_healthy(self) -> bool:
        return not self.missing_compiler_files()

    @property
    def installed(self) -> bool:
        return self.state_file.is_file() and self.compiler_healthy

    def target(self) -> dict[str, Any]:
        s = self.settings
        return resolve_dota_target_manifests(self.steam, s.get("native", ""))

    def status(self) -> tuple[dict[str, Any], dict[str, Any], bool]:
        """Return `(target_dict, state_dict, up_to_date_and_compiler_healthy)`."""
        tgt = self.target()
        st = self.state
        up_to_date = (
            self.compiler_healthy
            and st.get("buildid") == tgt["buildid"]
            and st.get("manifests") == tgt["manifests"]
        )
        return tgt, st, up_to_date

    def proton_script(self) -> Path:
        p = Path(self.settings["proton"]).expanduser()
        if p.is_file():
            return p
        protons = list_installed_protons(self.steam)
        pref = select_preferred_proton(protons)
        if pref is not None:
            return Path(pref["path"])
        return p

    def runtime_problems(self) -> list[tuple[str, int | None]]:
        """Check Proton script & matching Steam Linux Runtime availability: `[(reason, install_appid_or_None)]`."""
        out: list[tuple[str, int | None]] = []
        script = self.proton_script()
        if not script.is_file():
            has_any = bool(list_installed_protons(self.steam))
            out.append((f"Proton not found: {script}", None if has_any else RECOMMENDED_PROTON_APPID))
        elif self.settings.get("container", True):
            rt_appid, ep = resolve_runtime_entry(self.steam, script)
            if rt_appid and ep is None:
                out.append((f"{RUNTIME_NAMES.get(rt_appid, f'AppID {rt_appid}')} is not installed", rt_appid))
        return out


def steam_console_command(depot: int | str, manifest: str, app: int = DOTA_APPID) -> str:
    return f"download_depot {app} {depot} {manifest}"


def format_steam_console_reminder(manifest: str, *, depot: int | str = 381450) -> str:
    cmd = steam_console_command(depot, manifest)
    return (
        "┌─ Steam Console Required for Workshop Tools DLC (Depot 381450) ──────────────┐\n"
        "│ 1. Open Steam Console:  xdg-open steam://open/console                       │\n"
        f"│ 2. Paste & run:         {cmd:<51s} │\n"
        "│ 3. Wait for Steam to print 'Depot download complete' (~1.6 GB)              │\n"
        "└─────────────────────────────────────────────────────────────────────────────┘"
    )


def get_workshop_tools(
    tools_dir: Path | None = None,
    *,
    require_installed: bool = False,
    require_compiler: bool = False,
) -> WorkshopTools:
    """Return a `WorkshopTools` handle, optionally enforcing compiler binary integrity."""
    tools = WorkshopTools(tools_dir)
    if (require_installed or require_compiler) and not tools.compiler_healthy:
        missing = tools.missing_compiler_files()
        hint = "Run `./arcade tools update` first."
        try:
            mf = tools.target()["manifests"]["381450"]
            hint += f"\n  (Steam console command: `{steam_console_command(381450, mf)}` via `steam://open/console`)"
        except Exception:
            pass
        raise RuntimeError(
            f"Workshop Tools compiler binaries missing in {tools.root}: {', '.join(missing)}.\n  {hint}"
        )
    return tools


def _load_tools(tools_dir: Path | None = None, *, require_installed: bool = False):
    """Backward-compatible 3-tuple shim `(tools, None, None)`."""
    return get_workshop_tools(tools_dir, require_installed=require_installed), None, None


def configure_hyprland_defaults(tools: WorkshopTools) -> None:
    """Configure Hyprland-friendly kitty terminal in `.dota2_tools/settings.json` if unset."""
    s = tools.settings
    hypr_kitty = Path.home() / ".config" / "hypr" / "kitty" / "kitty.conf"
    if not s.get("terminal") and hypr_kitty.is_file() and shutil.which("kitty"):
        s["terminal"] = f"kitty --class kitty-float --config {hypr_kitty}"
        tools.save_settings(s)


def cleanup_legacy_tools_artifacts(tools: WorkshopTools | None = None) -> list[Path]:
    """Remove stale files left on disk by upstream `dota2-tools-linux` (`app/`, `builds.json`, `dota2-tools`, `.desktop`)."""
    t = tools or WorkshopTools()
    removed: list[Path] = []
    app_copy = t.meta / "app"
    if app_copy.is_dir() and not app_copy.is_symlink():
        shutil.rmtree(app_copy, ignore_errors=True)
        removed.append(app_copy)
    for fpath in (t.meta / "builds.json", t.root / "dota2-tools"):
        if fpath.is_file() or fpath.is_symlink():
            fpath.unlink(missing_ok=True)
            removed.append(fpath)
    if LEGACY_DESKTOP_ENTRY.is_file():
        try:
            body = LEGACY_DESKTOP_ENTRY.read_text(encoding="utf-8", errors="replace")
            if "dota2-tools" in body or ".dota2_tools/app" in body:
                LEGACY_DESKTOP_ENTRY.unlink(missing_ok=True)
                removed.append(LEGACY_DESKTOP_ENTRY)
        except OSError:
            pass
    return removed


def warn_if_workshop_tools_drifted(tools: WorkshopTools) -> None:
    """Emit a fast (<2ms), non-blocking build-drift banner when Dota 2 updates ahead of Workshop Tools."""
    try:
        tgt, state, up_to_date = tools.status()
    except Exception:
        return
    if up_to_date:
        return
    if not tools.compiler_healthy:
        missing = ", ".join(Path(p).name for p in tools.missing_compiler_files()[:4])
        print(
            f"[workshop:WARN] Workshop Tools incomplete (missing {missing}); run `./arcade tools update` before compiling assets.",
            flush=True,
        )
        return
    drifted = [d for d, m in tgt["manifests"].items() if state.get("manifests", {}).get(d) != m]
    dlc_hint = ""
    if "381450" in drifted:
        dlc_hint = f" (Steam console: `{steam_console_command(381450, tgt['manifests']['381450'])}`)"
    print(
        f"[workshop:WARN] Workshop Tools build {state.get('buildid', 'none')} lags Dota 2 build {tgt['buildid']} "
        f"(drifted depots: {', '.join(drifted) or 'buildid'}). Run `./arcade tools update`{dlc_hint}.",
        flush=True,
    )


def _ensure_depotdownloader(tools: WorkshopTools) -> Path:
    """Download & unpack `DepotDownloader` (`v3.4.0`) with a 60s network timeout if not cached."""
    exe = tools.meta / "depotdownloader" / "DepotDownloader"
    if exe.is_file():
        return exe
    exe.parent.mkdir(parents=True, exist_ok=True)
    zpath = exe.parent / f"dd.{os.getpid()}.zip.tmp"
    try:
        print(f"[workshop] Fetching DepotDownloader v3.4.0 -> {exe.parent}...", flush=True)
        req = urllib.request.Request(DEPOTDOWNLOADER_URL, headers={"User-Agent": "dota2-arcade-linux"})
        with urllib.request.urlopen(req, timeout=60) as resp, zpath.open("wb") as out_f:
            shutil.copyfileobj(resp, out_f)
        with zipfile.ZipFile(zpath) as zf:
            zf.extractall(exe.parent)
        exe.chmod(exe.stat().st_mode | stat.S_IXUSR)
    finally:
        zpath.unlink(missing_ok=True)
    return exe


def resolve_steam_depot_content_dir(steam_root: Path, depot: int | str, app: int = DOTA_APPID) -> Path:
    """Locate Steam's `download_depot` staging directory across `steamrt64`/`ubuntu12_32`/etc."""
    sr = Path(steam_root)
    places = [
        (sr / d / "steamapps" / "content" / f"app_{app}" / f"depot_{depot}") if d else (sr / "steamapps" / "content" / f"app_{app}" / f"depot_{depot}")
        for d in CLIENT_DIRS
    ]
    for cand in places:
        if cand.is_dir():
            return cand
    if (sr / "steamrt64").is_dir():
        return places[0]
    return places[CLIENT_DIRS.index("ubuntu12_32")]


def steam_depot_download_status(
    steam_root: Path,
    depot: int | str,
    manifest: str | None = None,
    *,
    min_offset: int = 0,
) -> tuple[bool, int | None, Path | None]:
    """Inspect Steam's `logs/console_log.txt` (from `min_offset`) for `download_depot` progress & completion.

    Returns `(completed, expected_file_count, logged_depot_dir)`.
    """
    log_path = Path(steam_root) / "logs" / "console_log.txt"
    if not log_path.is_file():
        return False, None, None
    try:
        size = log_path.stat().st_size
        with log_path.open("rb") as lf:
            start_pos = min_offset if min_offset > 0 else max(0, size - 1048576)
            if start_pos > size:
                start_pos = max(0, size - 1048576)
            lf.seek(start_pos)
            tail = lf.read().decode("utf-8", errors="replace")
    except OSError:
        return False, None, None

    starts = list(re.finditer(rf"Downloading depot {re.escape(str(depot))}\b(?:\s*\((\d+)\s+files)?", tail))
    expected_files: int | None = None
    if starts and starts[-1].group(1):
        try:
            expected_files = int(starts[-1].group(1))
        except ValueError:
            expected_files = None

    man_pat = rf"\s*\(manifest {re.escape(str(manifest))}\)" if manifest else ""
    comp_re = re.compile(rf'Depot download complete\s*:\s*"([^"]*depot_{re.escape(str(depot))})"[^\r\n]*{man_pat}')
    completes = list(comp_re.finditer(tail))
    if completes and (not starts or completes[-1].start() > starts[-1].start()):
        raw_dir = completes[-1].group(1).replace("\\", "/")
        return True, expected_files, Path(raw_dir)
    return False, expected_files, None


def steam_depot_download_complete(steam_root: Path, depot: int | str, manifest: str | None = None) -> bool:
    """Return True if Steam's `logs/console_log.txt` records completion for `(depot, manifest)`."""
    return steam_depot_download_status(steam_root, depot, manifest)[0]


def _is_depot_staging_valid(
    staging_dir: Path,
    depot: int | str,
    expected_files: int | None = None,
) -> tuple[bool, int]:
    """Verify a `download_depot` staging directory has all compiler sentinels and full file count."""
    if not staging_dir.is_dir():
        return False, 0
    if int(depot) == 381450:
        for rel in DEPOT_381450_SENTINELS:
            if not (staging_dir / rel).exists():
                return False, 0
    file_count = sum(len(fns) for _, _, fns in os.walk(staging_dir))
    if file_count == 0:
        return False, 0
    if expected_files is not None and expected_files > 0 and file_count < expected_files:
        return False, file_count
    return True, file_count


def trigger_steam_client_depot_download(
    steam_root: Path,
    depot: int | str,
    manifest: str,
    *,
    wait: bool = True,
    timeout: int = 1800,
    manual_console: bool = False,
) -> Path:
    """Download `depot` (`381450`) via running Steam client with auto-IPC + explicit console reminder fallback."""
    if not is_steam_running():
        raise RuntimeError(
            "Steam must be running and logged in to download Workshop Tools DLC depot 381450.\n"
            + format_steam_console_reminder(manifest, depot=depot)
        )

    sr = Path(steam_root)
    completed, expected_files, logged_dir = steam_depot_download_status(sr, depot, manifest, min_offset=0)
    cand_dir = logged_dir if (logged_dir and logged_dir.is_dir()) else resolve_steam_depot_content_dir(sr, depot)
    if completed:
        valid, fcnt = _is_depot_staging_valid(cand_dir, depot, expected_files)
        if valid:
            print(f"[workshop] Verified complete staged depot {depot} ({fcnt} files) at {cand_dir}.", flush=True)
            return cand_dir
        if cand_dir.is_dir():
            print(
                f"[workshop] Removing incomplete staged depot {depot} ({fcnt}/{expected_files or '?'} files) at {cand_dir}...",
                flush=True,
            )
            shutil.rmtree(cand_dir, ignore_errors=True)
            (cand_dir.parent / f"state_{DOTA_APPID}_{depot}.patch").unlink(missing_ok=True)

    log_path = sr / "logs" / "console_log.txt"
    min_offset = log_path.stat().st_size if log_path.is_file() else 0

    print(format_steam_console_reminder(manifest, depot=depot), flush=True)

    if not manual_console:
        cmd_str = f"+download_depot {DOTA_APPID} {depot} {manifest}"
        print(f"[workshop] Auto-dispatching `steam {cmd_str}` to running Steam client...", flush=True)
        subprocess.Popen(["steam", cmd_str], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    elif sys.stdin.isatty():
        subprocess.Popen(["xdg-open", "steam://open/console"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    if not wait:
        return resolve_steam_depot_content_dir(sr, depot)

    start_ts = time.monotonic()
    last_report = 0.0
    opened_console_fallback = manual_console

    while time.monotonic() - start_ts < timeout:
        done_now, exp_now, dir_now = steam_depot_download_status(sr, depot, manifest, min_offset=min_offset)
        active_dir = dir_now if (dir_now and dir_now.is_dir()) else resolve_steam_depot_content_dir(sr, depot)

        if done_now:
            valid, fcnt = _is_depot_staging_valid(active_dir, depot, exp_now)
            if valid:
                print(f"[workshop] Steam finished downloading depot {depot} (manifest {manifest}, {fcnt} files)!", flush=True)
                return active_dir
        elif not log_path.is_file() and active_dir.is_dir():
            # Fallback when Steam's console_log.txt is unavailable: require sentinels + patch file + 5s quiescence
            patch_f = active_dir.parent / f"state_{DOTA_APPID}_{depot}.patch"
            valid, fcnt = _is_depot_staging_valid(active_dir, depot, None)
            if valid and patch_f.is_file() and (time.time() - patch_f.stat().st_mtime) >= 5.0:
                print(f"[workshop] Verified unpacked depot {depot} ({fcnt} files) at {active_dir}!", flush=True)
                return active_dir

        elapsed = time.monotonic() - start_ts
        if not opened_console_fallback and elapsed >= 12.0:
            # Check if Steam accepted the IPC command; if not, open Steam Console once on interactive TTY:
            started = active_dir.is_dir()
            if not started and log_path.is_file():
                try:
                    with log_path.open("rb") as lf:
                        lf.seek(min_offset)
                        started = f"Downloading depot {depot}".encode("utf-8") in lf.read()
                except OSError:
                    pass
            if not started:
                opened_console_fallback = True
                print(
                    f"[workshop] Steam did not auto-start `download_depot`; paste `{steam_console_command(depot, manifest)}` into Steam Console.",
                    flush=True,
                )
                if sys.stdin.isatty():
                    subprocess.Popen(["xdg-open", "steam://open/console"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        now = time.monotonic()
        if now - last_report >= 10.0:
            last_report = now
            size_mb = 0
            if active_dir.is_dir():
                try:
                    res = subprocess.run(["du", "-sm", str(active_dir)], capture_output=True, text=True, timeout=5)
                    if res.returncode == 0 and res.stdout:
                        size_mb = int(res.stdout.split()[0])
                except Exception:
                    pass
            print(f"[workshop] Waiting for Steam depot {depot} download... (~{size_mb} MiB unpacked so far)", flush=True)
        time.sleep(3.0)

    raise RuntimeError(
        f"Timed out after {timeout}s waiting for Steam depot {depot} (manifest {manifest}).\n"
        + format_steam_console_reminder(manifest, depot=depot)
    )


def _unlink_recorded_symlinks(tools: WorkshopTools) -> None:
    """Remove symlinks into `dota 2 beta` before writing depots so depot updates never write through into Steam."""
    links = tools.load(tools.links_file, {})
    if not isinstance(links, dict):
        return
    for rel, entry in list(links.items()):
        p = tools.root / rel
        if isinstance(entry, dict) and entry.get("kind") == "link" and p.is_symlink():
            p.unlink(missing_ok=True)
            del links[rel]
    tools.save(tools.links_file, links)


def _clone_proton_depot_from_dota(
    tools: WorkshopTools,
    dota_root: Path,
    depot: str,
    state: dict[str, Any],
) -> bool:
    """Fast-path (`<20ms` Btrfs `FICLONE`): clone Windows depot `373302` or `373303` from Proton `dota 2 beta`."""
    candidates: list[Path] = []
    if depot == "373302":
        if not (dota_root / "game" / "dota" / "shaders_pc_dir.vpk").is_file():
            return False
        for sub in ("game/core", "game/dota"):
            d = dota_root / sub
            if d.is_dir():
                candidates.extend(sorted(d.glob("shaders_pc_*.vpk")))
    elif depot == "373303":
        if not (dota_root / "game" / "bin" / "win64" / "dota2.exe").is_file():
            return False
        if not (dota_root / "game" / "dota" / "bin" / "win64" / "server.dll").is_file():
            return False
        for sub in ("game/bin/win64", "game/dota/bin/win64", "game/core/bin/win64"):
            d = dota_root / sub
            if d.is_dir():
                for dp, _, fns in os.walk(d):
                    for fn in fns:
                        if not fn.endswith(".mdmp"):
                            candidates.append(Path(dp) / fn)
    else:
        return False

    if not candidates:
        return False

    dlc_protected = set(state.get("client_files", {}).get("381450", []))
    cloned_rels: list[str] = []
    for src_f in candidates:
        rel = src_f.relative_to(dota_root).as_posix()
        dst_f = tools.root / rel
        dst_f.parent.mkdir(parents=True, exist_ok=True)
        if dst_f.is_symlink() or dst_f.is_file():
            dst_f.unlink(missing_ok=True)
        copy_reflink_or_copy2(src_f, dst_f)
        cloned_rels.append(rel)

    prev_cloned = set(state.get("proton_cloned_files", {}).get(depot, []))
    for stale_rel in prev_cloned - set(cloned_rels) - dlc_protected:
        sp = tools.root / stale_rel
        if sp.is_file() and not sp.is_symlink():
            sp.unlink(missing_ok=True)
    state.setdefault("proton_cloned_files", {})[depot] = sorted(cloned_rels)
    print(f"[workshop] Cloned depot {depot} ({len(cloned_rels)} files) via Btrfs CoW from Proton Dota 2.", flush=True)
    return True


def _import_staged_steam_depot(
    tools: WorkshopTools,
    staging_dir: Path,
    depot: str,
    state: dict[str, Any],
) -> None:
    """Import a verified Steam `download_depot` folder into `tools.root` safely across subvolumes/mounts."""
    files: list[str] = []
    for dirpath, _, names in os.walk(staging_dir):
        for name in names:
            src_f = Path(dirpath) / name
            rel = src_f.relative_to(staging_dir).as_posix()
            dst_f = tools.root / rel
            dst_f.parent.mkdir(parents=True, exist_ok=True)
            if dst_f.is_symlink() or dst_f.is_file():
                dst_f.unlink(missing_ok=True)
            copy_reflink_or_copy2(src_f, dst_f)
            src_f.unlink(missing_ok=True)
            files.append(rel)

    old = set(state.get("client_files", {}).get(depot, [])) - set(files)
    for rel in old:
        p = tools.root / rel
        if p.is_file() and not p.is_symlink():
            p.unlink(missing_ok=True)

    shutil.rmtree(staging_dir, ignore_errors=True)
    (staging_dir.parent / f"state_{DOTA_APPID}_{depot}.patch").unlink(missing_ok=True)
    (tools.meta / f"client_{depot}.json").unlink(missing_ok=True)
    state.setdefault("client_files", {})[depot] = sorted(files)
    print(f"[workshop] Imported depot {depot} from Steam client ({len(files)} files, {len(old)} obsolete removed).", flush=True)


def _link_shared_dota_content(tools: WorkshopTools, dota_root: Path) -> dict[str, int]:
    """Link (`>=1 MiB`) or Btrfs-clone (`<1 MiB`) shared OS-agnostic Dota 2 files into `tools.root`."""
    dota_root = Path(dota_root)
    raw_links = tools.load(tools.links_file, {})
    links: dict[str, Any] = raw_links if isinstance(raw_links, dict) else {}
    seen: set[str] = set()
    made = copied = 0

    for dirpath, dirnames, filenames in os.walk(dota_root):
        reld = os.path.relpath(dirpath, dota_root)
        reld = "" if reld == "." else reld.replace("\\", "/")
        dirnames[:] = [d for d in dirnames if (f"{reld}/{d}" if reld else d) not in SKIP_DIRS]
        for name in filenames:
            rel = f"{reld}/{name}" if reld else name
            if rel in SKIP_FILES or name.endswith(".mdmp"):
                continue
            src = Path(dirpath) / name
            dst = tools.root / rel
            try:
                st = src.stat()
            except FileNotFoundError:
                continue
            entry = links.get(rel)
            if entry is None and (dst.exists() or dst.is_symlink()):
                continue  # Provided by Windows depots 373302/373303/381450 or written by tools
            seen.add(rel)
            dst.parent.mkdir(parents=True, exist_ok=True)
            if st.st_size >= LINK_MIN:
                if not (dst.is_symlink() and os.readlink(dst) == str(src)):
                    if dst.exists() or dst.is_symlink():
                        dst.unlink(missing_ok=True)
                    dst.symlink_to(src)
                    made += 1
                links[rel] = {"kind": "link"}
            else:
                sig = [st.st_size, int(st.st_mtime)]
                if entry is None or entry.get("src") != sig or not dst.exists() or dst.is_symlink():
                    if dst.exists() or dst.is_symlink():
                        dst.unlink(missing_ok=True)
                    copy_reflink_or_copy2(src, dst)
                    copied += 1
                links[rel] = {"kind": "copy", "src": sig}

    gone = [rel for rel in list(links) if rel not in seen]
    for rel in gone:
        p = tools.root / rel
        if p.is_symlink() or p.is_file():
            p.unlink(missing_ok=True)
        links.pop(rel, None)

    for rel in SHARED_DIRS:
        src, dst = dota_root / rel, tools.root / rel
        src.mkdir(parents=True, exist_ok=True)
        if dst.is_symlink():
            continue
        if dst.exists():
            for item in dst.iterdir():
                if not (src / item.name).exists():
                    shutil.move(str(item), str(src / item.name))
            shutil.rmtree(dst)
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.symlink_to(src)

    tools.save(tools.links_file, links)
    print(
        f"[workshop] Linked {made} new, cloned {copied}, removed {len(gone)} ({len(links)} shared Dota 2 files).",
        flush=True,
    )
    return {"linked": made, "copied": copied, "removed": len(gone), "total": len(links)}


def relink_workshop_tools(tools: WorkshopTools | None = None) -> dict[str, int]:
    """Re-synchronize shared Dota 2 content symlinks & `<1 MiB` Btrfs clones in `tools.root`."""
    t = tools or WorkshopTools()
    return _link_shared_dota_content(t, t.dota_root)


def ensure_workshop_tools_installed(
    tools_dir: Path | None = None,
    *,
    proton_name: str | None = None,
    if_needed: bool = False,
    manual_console: bool = False,
    username: str | None = None,
    qr: bool = False,
) -> Path:
    """Install, update, or self-heal `~/.local/share/dota2-workshop-tools` cleanly."""
    tools = WorkshopTools(tools_dir)
    s = tools.settings
    changed_settings = False

    if proton_name:
        protons = list_installed_protons(tools.steam)
        q_low = proton_name.strip().lower()
        found = next(
            (
                p for p in protons
                if q_low == p["name"].lower()
                or q_low == str(p["path"]).lower()
                or q_low in [c.lower() for c in p.get("compat_names", ())]
            ),
            None,
        )
        if not found:
            raise ValueError(f"Proton '{proton_name}' is not installed. Run `./arcade tools proton list`.")
        s["proton"] = str(found["path"])
        changed_settings = True

    if username:
        s["username"] = username.strip()
        changed_settings = True
    if qr and not s.get("username"):
        raise ValueError("--qr requires --username <STEAM_ACCOUNT> so DepotDownloader can cache the refresh token.")
    if changed_settings or not tools.settings_file.is_file():
        tools.save_settings(s)

    configure_hyprland_defaults(tools)
    tgt, state, up_to_date = tools.status()

    if not tgt["installed"] or (tgt["current"] and tgt["buildid"] != tgt["current"]):
        raise RuntimeError(
            f"Dota 2 in Steam has an update pending (installed build {tgt['buildid']}, latest {tgt['current']}). "
            "Update Dota 2 in Steam first, then re-run `./arcade tools update`."
        )

    if up_to_date:
        cleanup_legacy_tools_artifacts(tools)
        if not if_needed:
            print(f"[workshop] Workshop Tools up to date & verified at build {tgt['buildid']} ({tools.root})", flush=True)
        return tools.root

    have = state.setdefault("manifests", {})
    # Self-heal if compiler binaries were deleted/corrupted while manifests falsely matched:
    if not tools.compiler_healthy:
        missing = tools.missing_compiler_files()
        print(f"[workshop] Repairing incomplete Workshop Tools install (missing: {', '.join(missing)})...", flush=True)
        if "game/bin/win64/dota2.exe" in missing:
            have.pop("373303", None)
        if any(m != "game/bin/win64/dota2.exe" for m in missing):
            have.pop("381450", None)

    dota_root = Path(tgt["dota_root"])
    installed_depots: dict[str, str] = tgt.get("installed_depots", {})
    use_dd_login = bool((username or qr) and s.get("username") and not manual_console)

    _unlink_recorded_symlinks(tools)
    try:
        for depot, manifest in tgt["manifests"].items():
            if have.get(depot) == manifest:
                continue
            is_login_depot = int(depot) in LOGIN_DEPOTS

            # 800 MB zero-download Btrfs CoW fast path when Steam Dota 2 is running on Proton:
            if not is_login_depot and installed_depots.get(depot) == manifest:
                if _clone_proton_depot_from_dota(tools, dota_root, depot, state):
                    have[depot] = manifest
                    continue

            if is_login_depot and not use_dd_login:
                staged_dir = trigger_steam_client_depot_download(
                    tools.steam,
                    depot,
                    manifest,
                    wait=True,
                    manual_console=manual_console,
                )
                _import_staged_steam_depot(tools, staged_dir, depot, state)
                have[depot] = manifest
                continue

            dd_exe = _ensure_depotdownloader(tools)
            cmd = [
                str(dd_exe),
                "-app", str(DOTA_APPID),
                "-depot", depot,
                "-manifest", manifest,
                "-dir", str(tools.root),
                "-os", "windows",
                "-osarch", "64",
            ]
            if tgt["branch"] != "public":
                cmd += ["-branch", tgt["branch"]]
            if is_login_depot:
                if qr:
                    cmd += ["-qr", "-remember-password"]
                else:
                    cmd += ["-username", s["username"], "-remember-password"]
            print(f"[workshop] DepotDownloader: depot {depot} (manifest {manifest})...", flush=True)
            rc = subprocess.call(cmd)
            if rc != 0:
                raise RuntimeError(f"DepotDownloader failed on depot {depot} (exit code {rc})")
            have[depot] = manifest
            (tools.meta / f"client_{depot}.json").unlink(missing_ok=True)
    finally:
        _link_shared_dota_content(tools, dota_root)
        tools.save_state(state)

    if tools.win64.is_dir():
        (tools.win64 / "steam_appid.txt").write_text(f"{DOTA_APPID}\n", encoding="utf-8")

    if not tools.compiler_healthy:
        raise RuntimeError(
            f"Workshop Tools update finished, but compiler binaries are still missing: {tools.missing_compiler_files()}"
        )

    state["buildid"] = tgt["buildid"]
    state["native"] = tgt["native"]
    tools.save_state(state)
    configure_hyprland_defaults(tools)
    cleanup_legacy_tools_artifacts(tools)
    print(f"[workshop] Workshop Tools ready & verified at build {tgt['buildid']} ({tools.root})", flush=True)
    return tools.root


def _build_tools_game_command(
    *,
    cfg_launcher: bool = False,
    addon: str = "",
    map_name: str = "",
    vconsole: bool = True,
    extra_args: list[str] | None = None,
) -> tuple[str, list[str]]:
    extra = list(extra_args or [])
    if cfg_launcher:
        return "dota2cfg.exe", ["-steam", "-dx11", *extra]
    argv = ["-steam", "-tools", "-nop4"]
    if addon:
        argv += ["-addon", addon]
    if vconsole:
        argv.append("-vconsole")
    if addon and map_name:
        argv += ["+dota_launch_custom_game", addon, map_name]
    argv.extend(extra)
    return "dota2.exe", argv


def _build_tools_proton_launch(
    tools: WorkshopTools,
    exe: str = "dota2.exe",
    args: list[str] | tuple[str, ...] = (),
    *,
    gpu: str = "auto",
    ui_scale: float = 1.5,
) -> tuple[list[str], dict[str, str], str]:
    s, steam = tools.settings, tools.steam
    prefix = tools.meta / "prefix"
    prefix.mkdir(parents=True, exist_ok=True)
    shader_cache = tools.meta / "shadercache"
    shader_cache.mkdir(parents=True, exist_ok=True)
    native = tools.state.get("native", "") or str(tools.dota_root)
    bindir = tools.win64

    main_repo = _resolve_main_repo_root()
    mounts = ":".join(dict.fromkeys(
        p for p in (str(tools.root), native, str(REPO_ROOT), str(main_repo))
        if p and not p.startswith(("/usr/", "/lib/", "/bin/", "/sbin/"))
    ))
    script = tools.proton_script()
    _, ep = resolve_runtime_entry(steam, script) if s.get("container", True) else (None, None)
    tool_paths = [str(script.parent)] + ([str(ep.parent)] if ep is not None else [])
    base_env = dict(
        os.environ,
        STEAM_COMPAT_CLIENT_INSTALL_PATH=str(steam),
        STEAM_COMPAT_DATA_PATH=str(prefix),
        STEAM_COMPAT_SHADER_PATH=str(shader_cache),
        STEAM_COMPAT_INSTALL_PATH=str(tools.root),
        STEAM_COMPAT_TOOL_PATHS=":".join(dict.fromkeys(tool_paths)),
        STEAM_COMPAT_APP_ID=str(DOTA_APPID),
        SteamAppId=str(DOTA_APPID),
        SteamGameId=str(DOTA_APPID),
        STEAM_COMPAT_MOUNTS=mounts,
    )
    env = apply_gpu_env(base_env, gpu=gpu, headless=False, for_proton=True, ui_scale=ui_scale if is_hyprland() else None)

    cmd = [str(script), "waitforexitandrun", str(bindir / exe), *args]
    if ep is not None:
        cmd = [str(ep), "--verb=waitforexitandrun", "--", *cmd]
    return cmd, env, str(bindir)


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
    tools = get_workshop_tools(tools_dir, require_installed=True)
    if probs := tools.runtime_problems():
        raise RuntimeError("; ".join(t for t, _ in probs))

    if not no_update and tools.settings.get("auto_update", True):
        if not tools.status()[2]:
            ensure_workshop_tools_installed(tools.root)

    extra = list(extra_args or [])
    if s_extra := str(tools.settings.get("launch", {}).get("extra", "")).strip():
        extra = [*shlex.split(s_extra), *extra]
    if not cfg_launcher and "-language" not in extra:
        extra.extend(["-language", "schinese"])
    if renderer == "vulkan" and "-vulkan" not in extra and "-dx11" not in extra:
        extra.append("-vulkan")
    elif renderer == "dx11" and not cfg_launcher and "-dx11" not in extra and "-vulkan" not in extra:
        extra.append("-dx11")

    exe, game_argv = _build_tools_game_command(
        cfg_launcher=cfg_launcher,
        addon=addon,
        map_name=map_name,
        vconsole=vconsole,
        extra_args=extra,
    )
    cmd, env, cwd = _build_tools_proton_launch(tools, exe, game_argv, gpu=gpu, ui_scale=ui_scale)
    if not cfg_launcher and vconsole_terminal:
        open_vconsole_terminal(tools.root, str(tools.settings.get("terminal", "")))

    rt_appid, ep = resolve_runtime_entry(tools.steam, tools.proton_script())
    rt_label = RUNTIME_NAMES.get(rt_appid or 0, "host") if ep else "host"
    print(f"[workshop] Starting {exe} {' '.join(game_argv)} | runtime={rt_label} | gpu={gpu} | ui_scale={ui_scale}", flush=True)
    return subprocess.Popen(cmd, env=env, cwd=cwd)


def _prepare_rc_environment(
    tools: WorkshopTools,
    *,
    gpu: str = "auto",
    is_vmap: bool = False,
) -> tuple[Path, Path, dict[str, str]]:
    """Initialize Proton `rc_prefix` (`dxgi.dll`/`d3d11.dll`) and build the `resourcecompiler.exe` environment."""
    if not tools.compiler_healthy:
        get_workshop_tools(tools.root, require_compiler=True)

    script = tools.proton_script()
    pdir = script.parent
    files_dir = pdir / "files" if (pdir / "files").is_dir() else pdir / "dist"
    prefix = tools.meta / "rc_prefix"
    prefix.mkdir(parents=True, exist_ok=True)

    main_repo = _resolve_main_repo_root()
    mounts = ":".join(dict.fromkeys(p for p in (str(tools.root), str(tools.dota_root), str(REPO_ROOT), str(main_repo)) if p))
    base_env = dict(
        os.environ,
        STEAM_COMPAT_DATA_PATH=str(prefix),
        STEAM_COMPAT_CLIENT_INSTALL_PATH=str(tools.steam),
        STEAM_COMPAT_INSTALL_PATH=str(tools.root),
        STEAM_COMPAT_APP_ID=str(DOTA_APPID),
        SteamAppId=str(DOTA_APPID),
        SteamGameId=str(DOTA_APPID),
        STEAM_COMPAT_MOUNTS=mounts,
        PROTON_USE_XALIA="0",
    )
    # Keep XWayland `DISPLAY` intact for both `proton` prefix init and `resourcecompiler.exe` (`Proton 11` / `ntsync`
    # hangs past 120s on `proton run cmd /c exit` and deadlocks `.vmap` builds when `DISPLAY` is stripped).
    env = apply_gpu_env(base_env, gpu=gpu, headless=not is_vmap, for_proton=True)
    env.pop("WAYLAND_DISPLAY", None)
    env.setdefault("PROTON_ENABLE_WAYLAND", "0")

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
        # Wipe disposable compiler prefix on Proton switches/upgrades or half-initialized failures so Proton never attempts slow/corrupt cross-build upgrades.
        if (prefix / "pfx").exists():
            wineserver_bin = files_dir / "bin" / "wineserver"
            if wineserver_bin.is_file():
                subprocess.run(
                    [str(wineserver_bin), "-k"],
                    env={**env, "WINEPREFIX": str(prefix / "pfx")},
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=10,
                    check=False,
                )
            shutil.rmtree(prefix / "pfx", ignore_errors=True)

        _, rt_ep = resolve_runtime_entry(tools.steam, script)
        setup_cmd = [str(script), "run", "cmd", "/c", "exit"]
        setup_env = dict(env)
        setup_env["PROTONFIXES_DISABLE"] = "1"
        setup_env["PROTON_FSR4_UPGRADE"] = "0"
        setup_env["PROTON_NO_D3D12"] = "1"
        setup_env["WINEDEBUG"] = "-all"
        if rt_ep is not None:
            setup_env["STEAM_COMPAT_TOOL_PATHS"] = f"{pdir}:{rt_ep.parent}"
            setup_cmd = [str(rt_ep), "--verb=run", "--", *setup_cmd]

        log_path = prefix / f".rc_init_{os.getpid()}.log"
        try:
            with log_path.open("w+", encoding="utf-8", errors="replace") as log_f:
                setup_proc = subprocess.run(
                    setup_cmd,
                    cwd=tools.win64,
                    env=setup_env,
                    stdin=subprocess.DEVNULL,
                    stdout=log_f,
                    stderr=subprocess.STDOUT,
                    timeout=120,
                )
                log_f.seek(0)
                setup_log = log_f.read()
        finally:
            log_path.unlink(missing_ok=True)

        if setup_proc.returncode != 0 or not (sys32 / "dxgi.dll").is_file() or not (sys32 / "d3d11.dll").is_file():
            tail = "\n".join(setup_log.splitlines()[-20:])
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


def _run_rc(wine: Path, tools: WorkshopTools, env: dict[str, str], args: list[str], *, timeout: int, detail: str) -> tuple[bool, str]:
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
    tools = get_workshop_tools(tools_dir, require_compiler=True)
    wine, prefix, env = _prepare_rc_environment(tools, gpu=gpu, is_vmap=False)
    args = ["-f", "-nop4", "-game", winpath(tools.root / "game" / "dota")]
    filelist_path: Path | None = None
    try:
        if len(content_files) == 1:
            args.extend(["-i", winpath(content_files[0])])
        else:
            filelist_path = prefix / f"rc_batch_{os.getpid()}_{time.monotonic_ns()}.txt"
            filelist_path.write_text("\r\n".join(winpath(f) for f in content_files) + "\r\n", encoding="utf-8")
            args.extend(["-filelist", winpath(filelist_path)])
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
    tools = get_workshop_tools(tools_dir, require_compiler=True)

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
    wine, _, env = _prepare_rc_environment(tools, gpu=gpu, is_vmap=is_vmap)

    args = ["-fshallow" if is_vmap else "-f", "-nop4"]
    if is_vmap:
        threads = max(2, min(16, (os.cpu_count() or 8)))
        args.extend(["-maxtextureres", "256", "-unbufferedio", "-threads", str(threads), "-world", "-entities", "-phys", "-gridnav"])
        if include_vis or full_lighting:
            args.append("-vis")
        if full_lighting:
            args.extend(["-bakelighting", "-lightmapVRadQuality", "1", "-lightmapMaxResolution", "1024"])
    args.extend(["-game", winpath(tools.root / "game" / "dota"), "-i", winpath(content_file)])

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
        _prune_orphan_tree(src_game / "panorama" / "images", dst_game / "panorama" / "images")
        _prune_orphan_tree(src_game / "particles", dst_game / "particles")
        _prune_orphan_tree(src_game / "models" / "ot_terrains", dst_game / "models" / "ot_terrains")
        _prune_orphan_tree(src_game / "maps", dst_game / "maps")
    if src_content is not None and dst_content is not None and dst_content.is_dir() and not dst_content.is_symlink():
        for p_kind in ("layout", "scripts", "styles"):
            _prune_orphan_tree(
                src_content / "panorama" / p_kind / "custom_game",
                dst_content / "panorama" / p_kind / "custom_game",
            )
        _prune_orphan_tree(src_content / "panorama" / "images", dst_content / "panorama" / "images")
        _prune_orphan_tree(src_content / "particles", dst_content / "particles")
        _prune_orphan_tree(src_content / "models" / "ot_terrains", dst_content / "models" / "ot_terrains")
        _prune_orphan_tree(src_content / "maps", dst_content / "maps")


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
    """Sync `addons/<addon_name>/{game,content}` -> Dota 2's `{game,content}/dota_addons/<addon_name>` as real dirs."""
    addon_name = validate_addon_name(addon_name)
    tools = get_workshop_tools(tools_dir)
    native = tools.dota_root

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

    game_skip_dirs = frozenset({"maps"}) if (skip_maps and not clean) else frozenset()
    content_skip_dirs = frozenset({"maps"}) if (skip_maps and not clean) else frozenset()
    _sync_tree_reflink(repo_game, dst_game, skip_top_dirs=game_skip_dirs)
    _sync_tree_reflink(repo_content, dst_content, file_filter=_not_kv2_vmap, skip_top_dirs=content_skip_dirs)
    _prune_synced_addon_orphans(repo_game, dst_game, repo_content, dst_content)

    if tools.root.is_dir():
        for kind, nat_dir, dst_sub, f_filt, skip_d in (
            ("game", native_game_addons, dst_game, None, game_skip_dirs),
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
    tools = get_workshop_tools(tools_dir)
    native = tools.dota_root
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
    tools = get_workshop_tools(tools_dir, require_compiler=True)
    in_p, out_p = Path(input_file).expanduser().resolve(), Path(output_file).expanduser().resolve()
    out_p.parent.mkdir(parents=True, exist_ok=True)

    wine, _, env = _prepare_rc_environment(tools, gpu="host", is_vmap=False)
    proc = subprocess.run(
        [str(wine), "dmxconvert.exe", "-i", winpath(in_p), "-o", winpath(out_p), "-oe", output_encoding],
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


def _hash_dir_stat_stamp(script_files: list[Path], asset_dirs: list[Path]) -> str:
    """Fast `<2ms` digest hashing small script/manifest bytes + `(name, size, mtime_ns)` of large source image dirs."""
    h = hashlib.blake2b(digest_size=32)
    for sf in script_files:
        if sf.is_file():
            rel = sf.relative_to(REPO_ROOT).as_posix()
            data = sf.read_bytes()
            h.update(f"F:{rel}:{len(data)}\0".encode("utf-8") + data + b"\0")
    for ad in asset_dirs:
        if ad.is_dir():
            rel_dir = ad.relative_to(REPO_ROOT).as_posix()
            entries: list[tuple[str, int, int]] = []
            with os.scandir(ad) as it:
                for de in it:
                    if de.is_file():
                        st = de.stat()
                        entries.append((de.name, st.st_size, st.st_mtime_ns))
            entries.sort(key=lambda item: item[0])
            for name, sz, mt in entries:
                h.update(f"D:{rel_dir}/{name}:{sz}:{mt}\0".encode("utf-8"))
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
        tools = get_workshop_tools(tools_dir)
        warn_if_workshop_tools_drifted(tools)
        steam_dst_game = tools.dota_root / "game" / "dota_addons" / addon_name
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

        crpg_sync_script = addon_dir / "scripts" / "sync_crpg_spellicons.py"
        polished_512_dir = REPO_ROOT / "assets" / "hero_ability_icons_alt" / "rpg_crpg_rebuild_v5" / "polished_512"
        if not skip_panorama and crpg_sync_script.is_file() and polished_512_dir.is_dir():
            crpg_manifest_json = polished_512_dir.parent / "manifest.json"
            crpg_manifest_css = addon_dir / "content" / "panorama" / "styles" / "custom_game" / "ot_crpg_spellicons_manifest.css"
            crpg_stat_digest = _hash_dir_stat_stamp([crpg_sync_script, crpg_manifest_json], [polished_512_dir])
            crpg_up_to_date = (
                not clean
                and stamp.get("crpg_spellicons_stat_blake2b") == crpg_stat_digest
                and crpg_manifest_css.is_file()
            )
            if not crpg_up_to_date:
                print(f"[build:{addon_name}] Syncing mutated CRPG spellicons from `polished_512` (`sync_crpg_spellicons.py`)...", flush=True)
                py_cmd = _resolve_venv_python()
                if subprocess.run([py_cmd, str(crpg_sync_script)], cwd=REPO_ROOT).returncode != 0:
                    raise RuntimeError("sync_crpg_spellicons.py failed.")
                stamp["crpg_spellicons_stat_blake2b"] = crpg_stat_digest
                _save_build_stamp(addon_name, stamp)

        tavern_kv_gen = addon_dir / "scripts" / "gen_tavern_kv.py"
        if tavern_kv_gen.is_file():
            tavern_kv_outputs = [
                addon_dir / "game" / "scripts" / "shops.txt",
                addon_dir / "game" / "scripts" / "npc" / "npc_units_custom.txt",
                addon_dir / "game" / "scripts" / "npc" / "units" / "npc_units_roster.kv",
                addon_dir / "game" / "scripts" / "npc" / "units" / "npc_abilities_units.kv",
                addon_dir / "game" / "scripts" / "npc" / "npc_abilities_custom.txt",
                addon_dir / "game" / "scripts" / "npc" / "npc_abilities_override.txt",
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
                addon_dir / "src" / "vscripts" / "shared" / "ability_mutator_pools_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "balance_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "ai_cast_specs_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "factions_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "units_catalog_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "hero_birth_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "items_server_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "heart_shop_config_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "omg_pool_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "encounters_generated.ts",
                addon_dir / "src" / "panorama" / "generated" / "balance_ui_generated.ts",
                addon_dir / "src" / "panorama" / "generated" / "campaign_ui_generated.ts",
                addon_dir / "src" / "panorama" / "generated" / "icon_fallbacks_ui_generated.ts",
                addon_dir / "src" / "panorama" / "generated" / "items_ui_generated.ts",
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
                addon_dir / "scripts" / "codegen_common.py",
                addon_dir / "scripts" / "gen_unit_roster.py",
                addon_dir / "scripts" / "gen_encounters.py",
                addon_dir / "scripts" / "home_sanctuary_vmap.py",
                hud_typo_gen,
                addon_dir / "data",
                addon_dir / "content" / "panorama" / "images" / "custom_game" / "warroom",
                addon_dir / "content" / "panorama" / "images" / "items" / "ot_tw",
                addon_dir / "content" / "panorama" / "images" / "spellicons" / "ot_crpg",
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
                addon_dir / "src" / "vscripts" / "shared",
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
                        eb_cmd = [*esbuild_cmd, str(entry_ts), "--bundle", "--minify-syntax", "--minify-whitespace", "--target=es2020", "--format=iife", f"--outfile={tmp_js}"]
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

        src_materials, out_materials = tools_content_addon / "materials", tools_game_addon / "materials"
        if src_materials.is_dir():
            dirty_vmat = [
                vm
                for vm in sorted(src_materials.rglob("*.vmat"))
                if _is_source_dirty(vm, out_materials / vm.relative_to(src_materials).with_suffix(".vmat_c"), clean=clean)
                or any(
                    _is_source_dirty(img, out_materials / vm.relative_to(src_materials).with_suffix(".vmat_c"), clean=clean)
                    for img in (vm.with_suffix(".png"), vm.with_suffix(".tga"), vm.with_suffix(".psd"), vm.with_suffix(".txt"))
                    if img.is_file()
                )
            ]
            if dirty_vmat:
                print(f"[build:{addon_name}] Compiling {len(dirty_vmat)} Material `.vmat` asset(s) in 1 batch...", flush=True)
                ok, out = compile_resources_batch(dirty_vmat, tools_dir=tools_dir)
                if not ok:
                    raise RuntimeError(f"Batched Material resourcecompiler failed:\n{out}")
                rc_compiled_any = True

        src_models, out_models = tools_content_addon / "models", tools_game_addon / "models"
        if src_models.is_dir():
            folder_mesh_mtime: dict[Path, int] = {}
            dirty_vmdl: list[Path] = []
            for vmdl in sorted(src_models.rglob("*.vmdl")):
                out_vmdl_c = out_models / vmdl.relative_to(src_models).with_suffix(".vmdl_c")
                if _is_source_dirty(vmdl, out_vmdl_c, clean=clean):
                    dirty_vmdl.append(vmdl)
                    continue
                parent_dir = vmdl.parent
                max_sib_ns = folder_mesh_mtime.get(parent_dir)
                if max_sib_ns is None:
                    max_sib_ns = 0
                    for sib in parent_dir.iterdir():
                        if sib.is_file() and sib.suffix.lower() in (".dmx", ".fbx", ".smd"):
                            max_sib_ns = max(max_sib_ns, sib.stat().st_mtime_ns)
                    folder_mesh_mtime[parent_dir] = max_sib_ns
                if max_sib_ns > out_vmdl_c.stat().st_mtime_ns:
                    dirty_vmdl.append(vmdl)
            if dirty_vmdl:
                print(f"[build:{addon_name}] Compiling {len(dirty_vmdl)} Model `.vmdl` asset(s) in 1 batch...", flush=True)
                ok, out = compile_resources_batch(dirty_vmdl, tools_dir=tools_dir, timeout=600)
                if not ok:
                    raise RuntimeError(f"Batched Model resourcecompiler failed:\n{out}")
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
