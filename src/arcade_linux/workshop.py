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

import bisect
import fcntl
import json
import os
from pathlib import Path, PurePosixPath
import re
import shlex
import shutil
import stat
import subprocess
import sys
import time
from typing import Any
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

from .gpu import apply_gpu_env, is_hyprland
from .steam_locator import (
    DOTA_APPID,
    RECOMMENDED_PROTON_APPID,
    RUNTIME_NAMES,
    is_steam_running,
    list_installed_protons,
    locate_dota_appmanifest,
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

LOGIN_DEPOTS: frozenset[int] = frozenset({381450})
DEPOTDOWNLOADER_URL = (
    "https://github.com/SteamRE/DepotDownloader/releases/download/"
    "DepotDownloader_3.4.0/DepotDownloader-linux-x64.zip"
)
DEFAULT_TOOLS_DIR = Path.home() / ".local" / "share" / "dota2-workshop-tools"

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


def configure_hyprland_defaults(tools: WorkshopTools) -> None:
    """Configure Hyprland-friendly kitty terminal in `.dota2_tools/settings.json` if unset."""
    s = tools.settings
    hypr_kitty = Path.home() / ".config" / "hypr" / "kitty" / "kitty.conf"
    if not s.get("terminal") and hypr_kitty.is_file() and shutil.which("kitty"):
        s["terminal"] = f"kitty --class kitty-float --config {hypr_kitty}"
        tools.save_settings(s)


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
        if not if_needed:
            print(f"[workshop] Workshop Tools up to date at build {tgt['buildid']} ({tools.root})", flush=True)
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
    print(f"[workshop] Workshop Tools ready at build {tgt['buildid']} ({tools.root})", flush=True)
    return tools.root


def _build_tools_game_command(
    *,
    cfg_launcher: bool = False,
    addon: str = "",
    map_name: str = "",
    vconsole: bool = True,
    terrain_skin: str | None = None,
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
        if terrain_skin and "+ot_terrain_skin" not in extra and "-ot_terrain_skin" not in extra:
            skin = str(terrain_skin).strip()
            argv += ["-ot_terrain_skin", skin, "+ot_terrain_skin", skin]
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
    terrain_skin: str | None = None,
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
        terrain_skin=terrain_skin,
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
    raw_abs = Path(os.path.abspath(os.path.expanduser(str(content_file))))
    raw_suf = raw_abs.suffix.lower()
    if raw_suf == ".css" and raw_abs.is_file():
        validate_panorama_css_text(raw_abs.read_text(encoding="utf-8"), str(raw_abs))
    elif raw_suf == ".xml" and raw_abs.is_file():
        validate_panorama_xml_text(raw_abs.read_text(encoding="utf-8"), str(raw_abs))

    tools = get_workshop_tools(tools_dir, require_compiler=True)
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
        _prune_orphan_tree(src_game / "resource", dst_game / "resource")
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


_FORBIDDEN_PANO_GLYPHS: frozenset[str] = frozenset({"\u2726", "\u21bb"})
_CSS_COMMENT_OR_STR_RE = re.compile(
    r'"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\'|/\*.*?\*/|/\*[\s\S]*$',
    re.DOTALL,
)
_CSS_PUNCT_RE = re.compile(
    r'"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\'|url\(\s*(?:"(?:\\.|[^"\\\n])*"\s*|\'(?:\\.|[^\'\\\n])*\'\s*|[^)"\'\n]*)\)|[{};]|"|\'',
    re.IGNORECASE,
)
_CSS_COMMA_SPLIT_RE = re.compile(r'"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\'|[(),]|"|\'')
_CSS_SEG_SCAN_RE = re.compile(r'"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\'|[()>+~\[\]\s]|::|"|\'')
_CSS_STR_OR_URL_RE = re.compile(
    r'"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\'|url\(\s*(?:"(?:\\.|[^"\\\n])*"\s*|\'(?:\\.|[^\'\\\n])*\'\s*|[^)"\'\n]*)\)',
    re.IGNORECASE,
)
_CSS_STR_RE = re.compile(r'"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\'')
_NON_WS_RE = re.compile(r"\S")
_CSS_IDENT_RE = re.compile(r"^[A-Za-z_-][A-Za-z0-9_-]*$")
_CSS_AT_KW_RE = re.compile(r"([A-Za-z_-][A-Za-z0-9_-]*)")
_CSS_KEYFRAME_HDR_RE = re.compile(r"^@keyframes\s+(?:'([^'\n]*\S[^'\n]*)'|\"([^\"\n]*\S[^\"\n]*)\")$")
_CSS_KEYFRAME_STEP_RE = re.compile(r"^(?:from|to|(?:\d+(?:\.\d+)?|\.\d+)%)$", re.IGNORECASE)
_CSS_FORBIDDEN_PROPS: frozenset[str] = frozenset({"clip-path", "backdrop-filter"})
_CSS_FORBIDDEN_FUNC_RE = re.compile(r"(?:\b(?:var|calc|clamp)|(?<![A-Za-z0-9_-])blur)\s*\(", re.IGNORECASE)
_CSS_NOT_SPACE_RE = re.compile(r":not\s+\(", re.IGNORECASE)
_CSS_NOT_CASE_RE = re.compile(r":not\(", re.IGNORECASE)
_CSS_PSEUDO_FUNC_SUFFIX_RE = re.compile(r"(:[A-Za-z_-][A-Za-z0-9_-]*)$")
_CSS_NTH_ARG_RE = re.compile(r"^(?:odd|even|[+]?\d+)$", re.IGNORECASE)
_CSS_SIMPLE_TOKEN_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"^\.[A-Za-z_-][A-Za-z0-9_-]*$"),
    re.compile(r"^#[A-Za-z_-][A-Za-z0-9_-]*$"),
    re.compile(r"^:[A-Za-z_-][A-Za-z0-9_-]*$"),
    re.compile(r"^[A-Za-z][A-Za-z0-9_]*$"),
)
_XML_COMMENT_OR_CDATA_RE = re.compile(r"<!\[CDATA\[.*?\]\]>|<!--.*?-->", re.DOTALL)
_XML_SNIPPET_TAG_RE = re.compile(r"<snippet\b")
_XML_INCLUDE_TAG_RE = re.compile(r"<include\b")
_XML_CUSTOM_UI_TAG_RE = re.compile(r"<CustomUIElement\b")


def _build_nl_offsets(text: str) -> list[int]:
    offsets: list[int] = []
    pos = -1
    while True:
        pos = text.find("\n", pos + 1)
        if pos == -1:
            return offsets
        offsets.append(pos)


def _line_at_offset(nl_offsets: list[int], pos: int) -> int:
    return bisect.bisect_right(nl_offsets, pos) + 1


def _skip_ws(text: str, pos: int, end: int | None = None) -> int:
    limit = len(text) if end is None else end
    m = _NON_WS_RE.search(text, pos, limit)
    return m.start() if m is not None else limit


def _check_forbidden_pano_glyphs(active_text: str, source_label: str, nl_offsets: list[int], kind: str) -> None:
    if "\u2726" not in active_text and "\u21bb" not in active_text:
        return
    for ch in _FORBIDDEN_PANO_GLYPHS:
        idx = active_text.find(ch)
        if idx != -1:
            line = _line_at_offset(nl_offsets, idx)
            raise RuntimeError(
                f"{source_label}:{line}: Forbidden missing-font glyph {ch!r} (U+{ord(ch):04X}) in active {kind}"
            )


def _strip_css_comments(text: str, source_label: str) -> str:
    """Strip CSS `/* ... */` comments outside quotes while preserving exact 1-based line numbers."""
    def _repl(m: re.Match[str]) -> str:
        tok = m.group(0)
        if tok[0] in ("'", '"'):
            return tok
        if not tok.endswith("*/"):
            line = text.count("\n", 0, m.start()) + 1
            raise RuntimeError(f"{source_label}:{line}: Unclosed CSS comment '/*'")
        nl = tok.count("\n")
        if nl > 0:
            return "\n" * nl
        # Preserve token separation only when comment sits directly between word chars (e.g. `1px/*c*/solid`).
        before = text[m.start() - 1] if m.start() > 0 else " "
        after = text[m.end()] if m.end() < len(text) else " "
        if (before.isalnum() or before in "_-") and (after.isalnum() or after in "_-"):
            return " "
        return ""

    return _CSS_COMMENT_OR_STR_RE.sub(_repl, text)


def _strip_css_quotes(text: str) -> str:
    return _CSS_STR_RE.sub(" ", text)


def _normalize_css_value(val: str) -> str:
    if '"' not in val and "'" not in val:
        return " ".join(val.split())
    parts: list[str] = []
    last = 0
    for m in _CSS_STR_RE.finditer(val):
        chunk = " ".join(val[last : m.start()].split())
        if chunk:
            parts.append(chunk)
        parts.append(m.group(0))
        last = m.end()
    tail = " ".join(val[last:].split())
    if tail:
        parts.append(tail)
    return " ".join(parts).strip()


def _validate_css_not_clause(seg: str, source_label: str, sel_line: int, full_sel: str) -> None:
    if _CSS_NOT_SPACE_RE.search(seg):
        raise RuntimeError(
            f"{source_label}:{sel_line}: Invalid ':not (' whitespace in selector {full_sel!r}"
        )
    not_matches = list(_CSS_NOT_CASE_RE.finditer(seg))
    if len(not_matches) > 1:
        raise RuntimeError(
            f"{source_label}:{sel_line}: Chained ':not()' in compound selector segment is unsupported by Panorama "
            f"(max 1 per segment): {seg!r}"
        )
    if not not_matches:
        return
    m = not_matches[0]
    pdepth = 1
    idx = m.end()
    while idx < len(seg) and pdepth > 0:
        ch = seg[idx]
        if ch == "(":
            pdepth += 1
        elif ch == ")":
            pdepth -= 1
        idx += 1
    if pdepth != 0:
        raise RuntimeError(f"{source_label}:{sel_line}: Unclosed ':not(' in selector {full_sel!r}")
    arg = seg[m.end() : idx - 1].strip()
    if not arg or not any(pat.fullmatch(arg) for pat in _CSS_SIMPLE_TOKEN_PATTERNS):
        raise RuntimeError(
            f"{source_label}:{sel_line}: Invalid ':not(...)' argument {arg!r} in selector {full_sel!r}"
        )


def _validate_css_functional_pseudos(seg: str, source_label: str, sel_line: int, full_sel: str) -> None:
    if "(" not in seg:
        return
    idx = 0
    n = len(seg)
    while idx < n:
        lp = seg.find("(", idx)
        if lp == -1:
            break
        m_pseudo = _CSS_PSEUDO_FUNC_SUFFIX_RE.search(seg, 0, lp)
        if m_pseudo is None:
            raise RuntimeError(
                f"{source_label}:{sel_line}: Unsupported functional syntax '(' in Panorama CSS selector {full_sel!r}"
            )
        pseudo = m_pseudo.group(1)
        pseudo_l = pseudo.lower()
        if pseudo_l not in (":not", ":nth-child", ":nth-last-child"):
            raise RuntimeError(
                f"{source_label}:{sel_line}: Unsupported W3C functional pseudo-class '{pseudo}(...)' "
                f"in Panorama CSS selector {full_sel!r}"
            )
        pdepth = 1
        cur = lp + 1
        while cur < n and pdepth > 0:
            ch = seg[cur]
            if ch == "(":
                pdepth += 1
            elif ch == ")":
                pdepth -= 1
            cur += 1
        if pdepth != 0:
            raise RuntimeError(f"{source_label}:{sel_line}: Unclosed '{pseudo}(' in selector {full_sel!r}")
        if pseudo_l in (":nth-child", ":nth-last-child"):
            arg = seg[lp + 1 : cur - 1].strip()
            if not arg or not _CSS_NTH_ARG_RE.fullmatch(arg):
                raise RuntimeError(
                    f"{source_label}:{sel_line}: Invalid '{pseudo}(...)' argument {arg!r} "
                    f"(expected odd, even, or integer) in selector {full_sel!r}"
                )
        idx = cur


def _validate_single_css_selector(sel: str, source_label: str, sel_line: int) -> None:
    if len(sel) >= 240:
        raise RuntimeError(
            f"{source_label}:{sel_line}: Selector exceeds temp buffer size ({len(sel)} >= 240 chars): {sel[:80]!r}"
        )
    if (
        "(" not in sel
        and ")" not in sel
        and "+" not in sel
        and "~" not in sel
        and "[" not in sel
        and "]" not in sel
        and "::" not in sel
        and ">" not in sel
        and '"' not in sel
        and "'" not in sel
        and ":not" not in sel.lower()
    ):
        return
    if _CSS_NOT_SPACE_RE.search(sel):
        raise RuntimeError(
            f"{source_label}:{sel_line}: Invalid ':not (' whitespace in selector {sel!r}"
        )
    pdepth = 0
    seg_start = 0
    tokens: list[str] = []
    for m in _CSS_SEG_SCAN_RE.finditer(sel):
        tok = m.group(0)
        if tok in ('"', "'"):
            raise RuntimeError(f"{source_label}:{sel_line}: Unclosed string in selector {sel!r}")
        if tok[0] in ('"', "'"):
            continue
        if tok == "(":
            pdepth += 1
            continue
        if tok == ")":
            pdepth -= 1
            if pdepth < 0:
                raise RuntimeError(f"{source_label}:{sel_line}: Unbalanced ')' in selector {sel!r}")
            continue
        if pdepth > 0:
            continue
        if tok in ("+", "~"):
            raise RuntimeError(
                f"{source_label}:{sel_line}: Unsupported combinator in selector ({tok!r}): {sel!r}"
            )
        if tok in ("[", "]"):
            raise RuntimeError(
                f"{source_label}:{sel_line}: Unsupported attribute selector in Panorama CSS: {sel!r}"
            )
        if tok == "::":
            raise RuntimeError(
                f"{source_label}:{sel_line}: Unsupported pseudo-element '::' in Panorama CSS: {sel!r}"
            )
        if tok == ">" or tok.isspace():
            seg = sel[seg_start : m.start()]
            if seg:
                tokens.append(seg)
            if tok == ">":
                tokens.append(">")
            seg_start = m.end()
    if pdepth != 0:
        raise RuntimeError(f"{source_label}:{sel_line}: Unbalanced '(' in selector {sel!r}")
    tail = sel[seg_start:]
    if tail:
        tokens.append(tail)
    if not tokens:
        raise RuntimeError(f"{source_label}:{sel_line}: Empty selector")
    prev_was_gt = False
    for i, tok in enumerate(tokens):
        if tok == ">":
            if i == 0 or i == len(tokens) - 1 or prev_was_gt:
                raise RuntimeError(f"{source_label}:{sel_line}: Invalid '>' combinator in selector {sel!r}")
            prev_was_gt = True
            continue
        prev_was_gt = False
        _validate_css_not_clause(tok, source_label, sel_line, sel)
        _validate_css_functional_pseudos(tok, source_label, sel_line, sel)


def _validate_css_selector_list(hdr: str, hdr_start: int, source_label: str, nl_offsets: list[int]) -> None:
    if "," not in hdr and "(" not in hdr and ")" not in hdr and '"' not in hdr and "'" not in hdr:
        ws_skipped = _skip_ws(hdr, 0)
        sel = hdr.strip()
        sel_line = _line_at_offset(nl_offsets, hdr_start + ws_skipped)
        if not sel:
            raise RuntimeError(f"{source_label}:{sel_line}: Empty selector in selector list")
        _validate_single_css_selector(sel, source_label, sel_line)
        return
    pdepth = 0
    seg_start = 0
    pieces: list[tuple[str, int]] = []
    for m in _CSS_COMMA_SPLIT_RE.finditer(hdr):
        tok = m.group(0)
        if tok in ('"', "'"):
            raise RuntimeError(
                f"{source_label}:{_line_at_offset(nl_offsets, hdr_start + m.start())}: Unclosed string in selector"
            )
        if tok[0] in ('"', "'"):
            continue
        if tok == "(":
            pdepth += 1
        elif tok == ")":
            pdepth -= 1
            if pdepth < 0:
                raise RuntimeError(
                    f"{source_label}:{_line_at_offset(nl_offsets, hdr_start + m.start())}: Unbalanced ')' in selector"
                )
        elif tok == "," and pdepth == 0:
            pieces.append((hdr[seg_start : m.start()], hdr_start + seg_start))
            seg_start = m.end()
    if pdepth != 0:
        raise RuntimeError(
            f"{source_label}:{_line_at_offset(nl_offsets, hdr_start)}: Unbalanced '(' in selector"
        )
    pieces.append((hdr[seg_start:], hdr_start + seg_start))

    for raw_piece, piece_offset in pieces:
        ws_skipped = _skip_ws(raw_piece, 0)
        sel = raw_piece.strip()
        sel_line = _line_at_offset(nl_offsets, piece_offset + ws_skipped)
        if not sel:
            raise RuntimeError(f"{source_label}:{sel_line}: Empty selector in selector list")
        _validate_single_css_selector(sel, source_label, sel_line)


def _validate_css_declaration(
    stmt: str, stmt_offset: int, cleaned: str, source_label: str, nl_offsets: list[int]
) -> None:
    def _err_line() -> int:
        return _line_at_offset(nl_offsets, _skip_ws(cleaned, stmt_offset))

    colon_idx = stmt.find(":")
    if colon_idx == -1:
        raise RuntimeError(f"{source_label}:{_err_line()}: Missing colon in declaration {stmt!r}")
    prop = stmt[:colon_idx].strip()
    val = stmt[colon_idx + 1 :].strip()
    if not _CSS_IDENT_RE.fullmatch(prop):
        raise RuntimeError(f"{source_label}:{_err_line()}: Invalid CSS property name {prop!r}")
    if prop.lower() in _CSS_FORBIDDEN_PROPS:
        raise RuntimeError(f"{source_label}:{_err_line()}: Unsupported browser CSS property '{prop}'")
    if not val:
        raise RuntimeError(f"{source_label}:{_err_line()}: Missing value for CSS property '{prop}'")
    # Unquoted ':' outside `url(...)` in a value indicates a missing semicolon between two properties.
    if ":" in val:
        val_no_str_url = _CSS_STR_OR_URL_RE.sub(" ", val)
        if ":" in val_no_str_url:
            raise RuntimeError(f"{source_label}:{_err_line()}: Missing semicolon after property '{prop}'")
    if "(" in val:
        val_l = val.lower()
        if "var" in val_l or "calc" in val_l or "clamp" in val_l or "blur" in val_l:
            val_unquoted = _strip_css_quotes(val)
            func_m = _CSS_FORBIDDEN_FUNC_RE.search(val_unquoted)
            if func_m is not None:
                raise RuntimeError(
                    f"{source_label}:{_err_line()}: Unsupported browser CSS function '{func_m.group(0).strip()}' in '{prop}'"
                )


def _validate_css_at_statement(
    stmt: str,
    kw: str,
    stmt_line: int,
    source_label: str,
    defines: dict[str, tuple[int, str]],
) -> None:
    if "@" in _CSS_STR_OR_URL_RE.sub(" ", stmt[1:]):
        raise RuntimeError(f"{source_label}:{stmt_line}: @{kw} missing semicolon")
    after_kw = stmt[1 + len(kw) :]
    if not after_kw or not after_kw[0].isspace():
        raise RuntimeError(f"{source_label}:{stmt_line}: Invalid @{kw} syntax: {stmt!r}")
    body = after_kw.strip()
    if kw == "import":
        if not body:
            raise RuntimeError(f"{source_label}:{stmt_line}: Empty @import target")
        return
    if ":" not in body:
        raise RuntimeError(f"{source_label}:{stmt_line}: @define missing colon: {stmt!r}")
    name_raw, val_raw = body.split(":", 1)
    name = name_raw.strip()
    val = val_raw.strip()
    if not _CSS_IDENT_RE.fullmatch(name):
        raise RuntimeError(f"{source_label}:{stmt_line}: Invalid @define identifier {name!r}")
    if not val:
        raise RuntimeError(f"{source_label}:{stmt_line}: Empty @define value for '{name}'")
    if ":" in val:
        val_no_str_url = _CSS_STR_OR_URL_RE.sub(" ", val)
        if ":" in val_no_str_url:
            raise RuntimeError(f"{source_label}:{stmt_line}: @define missing semicolon after '{name}'")
    if "(" in val:
        val_l = val.lower()
        if "var" in val_l or "calc" in val_l or "clamp" in val_l or "blur" in val_l:
            func_m = _CSS_FORBIDDEN_FUNC_RE.search(_strip_css_quotes(val))
            if func_m is not None:
                raise RuntimeError(
                    f"{source_label}:{stmt_line}: Unsupported browser CSS function '{func_m.group(0).strip()}' in @define '{name}'"
                )
    norm_val = _normalize_css_value(val)
    if name in defines:
        prev_line, prev_val = defines[name]
        if prev_val != norm_val:
            raise RuntimeError(
                f"{source_label}:{stmt_line}: Conflicting duplicate @define '{name}' "
                f"(previously defined on line {prev_line})"
            )
    defines[name] = (stmt_line, norm_val)


def validate_panorama_css_text(text: str, source_label: str) -> dict[str, tuple[int, str]]:
    """Validate one Panorama CSS buffer against `panorama.dll` (`stylefile.cpp`) rules and return `@define` tokens."""
    cleaned = _strip_css_comments(text, source_label)
    nl_offsets = _build_nl_offsets(cleaned)
    _check_forbidden_pano_glyphs(cleaned, source_label, nl_offsets, "CSS")

    defines: dict[str, tuple[int, str]] = {}
    # state: 0 = top-level, 1 = inside @keyframes, 2 = style declarations, 3 = keyframe step declarations
    state = 0
    last_pos = 0
    block_line = 1
    kf_line = 1

    for m in _CSS_PUNCT_RE.finditer(cleaned):
        tok = m.group(0)
        if tok in ('"', "'"):
            raise RuntimeError(f"{source_label}:{_line_at_offset(nl_offsets, m.start())}: Unclosed string in CSS")
        if tok not in ("{", "}", ";"):
            continue

        if state == 0:
            if tok == "}":
                raise RuntimeError(f"{source_label}:{_line_at_offset(nl_offsets, m.start())}: Unmatched '}}' in CSS")
            if tok == ";":
                stmt = cleaned[last_pos : m.start()].strip()
                if not stmt:
                    raise RuntimeError(
                        f"{source_label}:{_line_at_offset(nl_offsets, m.start())}: Unexpected top-level ';'"
                    )
                if not stmt.startswith("@"):
                    raise RuntimeError(
                        f"{source_label}:{_line_at_offset(nl_offsets, m.start())}: Unexpected ';' in selector header"
                    )
                stmt_line = _line_at_offset(nl_offsets, _skip_ws(cleaned, last_pos, m.start()))
                kw_m = _CSS_AT_KW_RE.match(stmt, 1)
                kw = kw_m.group(1) if kw_m else ""
                if kw == "keyframes":
                    raise RuntimeError(f"{source_label}:{stmt_line}: Invalid @keyframes rule (missing '{{')")
                if kw not in ("define", "import"):
                    raise RuntimeError(
                        f"{source_label}:{stmt_line}: Unsupported CSS at-rule '@{kw}' "
                        "(only @define, @keyframes, @import are supported in Panorama)"
                    )
                _validate_css_at_statement(stmt, kw, stmt_line, source_label, defines)
                last_pos = m.end()
            elif tok == "{":
                hdr_raw = cleaned[last_pos : m.start()]
                hdr = hdr_raw.strip()
                if hdr.startswith("@"):
                    stmt_line = _line_at_offset(nl_offsets, _skip_ws(cleaned, last_pos, m.start()))
                    kw_m = _CSS_AT_KW_RE.match(hdr, 1)
                    kw = kw_m.group(1) if kw_m else ""
                    if kw == "keyframes":
                        if not _CSS_KEYFRAME_HDR_RE.fullmatch(hdr):
                            raise RuntimeError(
                                f"{source_label}:{stmt_line}: Invalid @keyframe name (missing quotes or empty): {hdr!r}"
                            )
                        state = 1
                        kf_line = stmt_line
                    elif kw in ("define", "import"):
                        raise RuntimeError(f"{source_label}:{stmt_line}: @{kw} missing semicolon")
                    else:
                        raise RuntimeError(
                            f"{source_label}:{stmt_line}: Unsupported CSS at-rule '@{kw}' "
                            "(only @define, @keyframes, @import are supported in Panorama)"
                        )
                else:
                    _validate_css_selector_list(hdr_raw, last_pos, source_label, nl_offsets)
                    state = 2
                    block_line = _line_at_offset(nl_offsets, m.start())
                last_pos = m.end()
        elif state == 1:
            if tok == "}":
                if cleaned[last_pos : m.start()].strip():
                    raise RuntimeError(
                        f"{source_label}:{_line_at_offset(nl_offsets, m.start())}: "
                        "Invalid @keyframes step (expected '{')"
                    )
                state = 0
                last_pos = m.end()
            elif tok == ";":
                raise RuntimeError(
                    f"{source_label}:{_line_at_offset(nl_offsets, m.start())}: Invalid @keyframes step (expected '{{')"
                )
            elif tok == "{":
                step_hdr = cleaned[last_pos : m.start()].strip()
                step_line = _line_at_offset(nl_offsets, _skip_ws(cleaned, last_pos, m.start()))
                step_parts = [p.strip() for p in step_hdr.split(",")]
                if not step_parts or any(not p or not _CSS_KEYFRAME_STEP_RE.fullmatch(p) for p in step_parts):
                    raise RuntimeError(f"{source_label}:{step_line}: Invalid @keyframes step header {step_hdr!r}")
                state = 3
                block_line = _line_at_offset(nl_offsets, m.start())
                last_pos = m.end()
        else:
            if tok == "{":
                raise RuntimeError(
                    f"{source_label}:{_line_at_offset(nl_offsets, m.start())}: "
                    "Unexpected '{' inside declaration block (missing '}' or nested rules unsupported)"
                )
            if tok == ";":
                stmt = cleaned[last_pos : m.start()].strip()
                if stmt:
                    _validate_css_declaration(stmt, last_pos, cleaned, source_label, nl_offsets)
                last_pos = m.end()
            elif tok == "}":
                tail = cleaned[last_pos : m.start()].strip()
                if tail:
                    tail_line = _line_at_offset(nl_offsets, _skip_ws(cleaned, last_pos, m.start()))
                    raise RuntimeError(f"{source_label}:{tail_line}: Missing semicolon in declaration {tail!r}")
                state = 1 if state == 3 else 0
                last_pos = m.end()

    if state in (1, 3):
        raise RuntimeError(f"{source_label}:{kf_line}: Unclosed @keyframes block '{{'")
    if state == 2:
        raise RuntimeError(f"{source_label}:{block_line}: Unclosed '{{' in style block")
    tail = cleaned[last_pos:].strip()
    if tail:
        tail_line = _line_at_offset(nl_offsets, _skip_ws(cleaned, last_pos))
        if tail.startswith("@"):
            kw_m = _CSS_AT_KW_RE.match(tail, 1)
            kw = kw_m.group(1) if kw_m else ""
            if kw in ("define", "import"):
                raise RuntimeError(f"{source_label}:{tail_line}: @{kw} missing semicolon")
            if kw == "keyframes":
                raise RuntimeError(f"{source_label}:{tail_line}: Unclosed @keyframes rule (missing '{{')")
            raise RuntimeError(
                f"{source_label}:{tail_line}: Unsupported CSS at-rule '@{kw}' "
                "(only @define, @keyframes, @import are supported in Panorama)"
            )
        raise RuntimeError(f"{source_label}:{tail_line}: Unexpected trailing selector without '{{'")

    return defines


def _strip_xml_comments(text: str, *, strip_cdata: bool = False) -> str:
    def _repl(m: re.Match[str]) -> str:
        tok = m.group(0)
        if strip_cdata or tok.startswith("<!--"):
            return "".join("\n" if ch == "\n" else " " for ch in tok)
        return tok

    return _XML_COMMENT_OR_CDATA_RE.sub(_repl, text)


def _normalize_panorama_include_rel(src: str) -> str | None:
    s = src.strip()
    if s.startswith("s2r://panorama/"):
        rel = s[len("s2r://panorama/") :]
    elif s.startswith("file://{resources}/"):
        rel = s[len("file://{resources}/") :]
    else:
        return None
    rel = rel.lstrip("/").replace("\\", "/")
    lower_rel = rel.lower()
    for ext, mapped in (
        (".vcss_c", ".css"),
        (".vcss", ".css"),
        (".vjs_c", ".js"),
        (".vjs", ".js"),
        (".vxml_c", ".xml"),
        (".vxml", ".xml"),
    ):
        if lower_rel.endswith(ext):
            rel = rel[: -len(ext)] + mapped
            break
    return rel


def _is_custom_game_panorama_rel(rel: str) -> bool:
    parts = PurePosixPath(rel).parts
    return len(parts) >= 3 and parts[0] in ("styles", "scripts", "layout") and "custom_game" in parts[1:]


def validate_panorama_xml_text(
    text: str,
    source_label: str,
    *,
    pano_root: Path | None = None,
    css_defines_by_rel: dict[str, dict[str, tuple[int, str]]] | None = None,
) -> None:
    """Validate one Panorama layout XML buffer against `panorama.dll` (`layoutfile.cpp`) and repo invariants."""
    try:
        root = ET.fromstring(text)
    except ET.ParseError as exc:
        line, col = exc.position
        raise RuntimeError(f"{source_label}:{line}: Malformed Panorama XML (col {col}): {exc}") from exc

    active_xml = _strip_xml_comments(text)
    nl_offsets = _build_nl_offsets(active_xml)
    _check_forbidden_pano_glyphs(active_xml, source_label, nl_offsets, "XML")
    tag_xml = _strip_xml_comments(active_xml, strip_cdata=True)

    if root.tag == "root" and "id" in root.attrib:
        m_root = re.search(r"<root\b", tag_xml)
        rline = _line_at_offset(nl_offsets, m_root.start()) if m_root else 1
        raise RuntimeError(f"{source_label}:{rline}: <root> must not define an 'id' attribute")

    seen_snippets: dict[str, int] = {}
    for snip, m in zip(root.iter("snippet"), _XML_SNIPPET_TAG_RE.finditer(tag_xml)):
        sname = snip.attrib.get("name")
        if sname is None:
            continue
        sline = _line_at_offset(nl_offsets, m.start())
        if sname in seen_snippets:
            raise RuntimeError(
                f"{source_label}:{sline}: Duplicate snippet name {sname!r} "
                f"(first defined on line {seen_snippets[sname]})"
            )
        seen_snippets[sname] = sline

    include_lines = {
        id(el): _line_at_offset(nl_offsets, m.start())
        for el, m in zip(root.iter("include"), _XML_INCLUDE_TAG_RE.finditer(tag_xml))
    }

    seen_style_includes: dict[str, int] = {}
    for styles_el in root.findall(".//styles"):
        for inc in styles_el.findall(".//include"):
            raw_src = (inc.attrib.get("src") or "").strip()
            if not raw_src:
                continue
            iline = include_lines.get(id(inc), 1)
            norm_rel = _normalize_panorama_include_rel(raw_src)
            dedup_key = norm_rel if norm_rel is not None else raw_src
            if dedup_key in seen_style_includes:
                raise RuntimeError(
                    f"{source_label}:{iline}: Duplicate stylesheet <include> {raw_src!r} "
                    f"(first included on line {seen_style_includes[dedup_key]})"
                )
            seen_style_includes[dedup_key] = iline

    included_css_rels: list[tuple[str, int]] = []
    for inc in root.iter("include"):
        raw_src = (inc.attrib.get("src") or "").strip()
        if not raw_src:
            continue
        rel = _normalize_panorama_include_rel(raw_src)
        if rel is None or not _is_custom_game_panorama_rel(rel):
            continue
        iline = include_lines.get(id(inc), 1)
        if pano_root is not None and not (pano_root / rel).is_file():
            raise RuntimeError(
                f"{source_label}:{iline}: Missing Panorama include target '{rel}' (from {raw_src!r})"
            )
        if rel.lower().endswith(".css"):
            included_css_rels.append((rel, iline))

    if pano_root is not None:
        for ui_el, m in zip(root.iter("CustomUIElement"), _XML_CUSTOM_UI_TAG_RE.finditer(tag_xml)):
            raw_layout = (ui_el.attrib.get("layoutfile") or "").strip()
            if not raw_layout:
                continue
            rel = _normalize_panorama_include_rel(raw_layout)
            if rel is not None and _is_custom_game_panorama_rel(rel) and not (pano_root / rel).is_file():
                uline = _line_at_offset(nl_offsets, m.start())
                raise RuntimeError(
                    f"{source_label}:{uline}: Missing CustomUIElement layout target '{rel}' (from {raw_layout!r})"
                )

    if css_defines_by_rel is not None and included_css_rels:
        seen_defines: dict[str, tuple[str, int, str]] = {}
        for rel, inc_line in included_css_rels:
            defs = css_defines_by_rel.get(rel)
            if not defs:
                continue
            for d_name, (d_line, d_val) in defs.items():
                norm_val = _normalize_css_value(d_val)
                prev = seen_defines.get(d_name)
                if prev is not None:
                    prev_rel, prev_line, prev_val = prev
                    if prev_val != norm_val:
                        raise RuntimeError(
                            f"{source_label}:{inc_line}: Conflicting @define value for '{d_name}': "
                            f"{prev_rel}:{prev_line} ({prev_val!r}) vs {rel}:{d_line} ({norm_val!r})"
                        )
                else:
                    seen_defines[d_name] = (rel, d_line, norm_val)


_PX_VALUE_RE = re.compile(r"^\s*(?:([+-]?\d+(?:\.\d+)?)\s*px|([+-]?0(?:\.0+)?))\s*$", re.IGNORECASE)
_SE_FORBIDDEN_TAGS = frozenset({"Button", "TextEntry", "DropDown", "ToggleButton", "Slider"})
_SE_FORBIDDEN_CSS_PROPS = frozenset({
    "margin",
    "margin-top",
    "align",
    "position",
    "transform",
    "x",
    "y",
    "animation",
    "animation-name",
    "pre-transform-scale2d",
    "ui-scale",
})
_SE_HUD_FLIPPED_RE = re.compile(r"\.HudFlipped(?![A-Za-z0-9_-])")
_SE_NATIVE_SHOP_OPEN_RE = re.compile(r"\.NativeShopOpen(?![A-Za-z0-9_-])")
_SE_MINIMAP_SEL_RE = re.compile(r"\.Minimap[A-Za-z0-9_-]*")


def _strip_css_not_clauses(sel: str) -> str:
    """Strip `:not(...)` functional pseudo-classes before positive token matching."""
    if ":not(" not in sel.lower():
        return sel
    out: list[str] = []
    idx = 0
    n = len(sel)
    while idx < n:
        m = _CSS_NOT_CASE_RE.search(sel, idx)
        if m is None:
            out.append(sel[idx:])
            break
        out.append(sel[idx : m.start()])
        pdepth = 1
        cur = m.end()
        while cur < n and pdepth > 0:
            ch = sel[cur]
            if ch == "(":
                pdepth += 1
            elif ch == ")":
                pdepth -= 1
            cur += 1
        idx = cur
    return "".join(out)


def _iter_css_style_rules(cleaned: str) -> list[tuple[str, dict[str, str]]]:
    """Extract top-level CSS style rules `(selector_hdr, decls)` using the quote/url-aware `_CSS_PUNCT_RE` scanner."""
    rules: list[tuple[str, dict[str, str]]] = []
    # state: 0 = top-level, 1 = inside @keyframes, 2 = style declarations, 3 = keyframe step declarations
    state = 0
    last_pos = 0
    cur_hdr = ""
    cur_decls: dict[str, str] = {}

    def _add_decl(stmt: str) -> None:
        part = stmt.strip()
        if not part or ":" not in part:
            return
        prop, val = part.split(":", 1)
        cur_decls[prop.strip().lower()] = val.strip()

    for m in _CSS_PUNCT_RE.finditer(cleaned):
        tok = m.group(0)
        if tok not in ("{", "}", ";"):
            continue
        if state == 0:
            if tok == ";":
                last_pos = m.end()
            elif tok == "{":
                hdr = cleaned[last_pos : m.start()].strip()
                if hdr.startswith("@"):
                    state = 1
                else:
                    cur_hdr = hdr
                    cur_decls = {}
                    state = 2
                last_pos = m.end()
        elif state == 1:
            if tok == "}":
                state = 0
                last_pos = m.end()
            elif tok == "{":
                state = 3
                last_pos = m.end()
        elif state == 2:
            if tok == ";":
                _add_decl(cleaned[last_pos : m.start()])
                last_pos = m.end()
            elif tok == "}":
                _add_decl(cleaned[last_pos : m.start()])
                rules.append((cur_hdr, cur_decls))
                state = 0
                last_pos = m.end()
        else:
            if tok == "}":
                state = 1
                last_pos = m.end()
            elif tok == ";":
                last_pos = m.end()
    return rules


def _parse_px_val(raw: str) -> float | None:
    m = _PX_VALUE_RE.match(raw)
    if not m:
        return None
    return float(m.group(1)) if m.group(1) is not None else 0.0


def _validate_tavern_selected_effects_lock(
    xml_text: str,
    css_texts_by_rel: dict[str, str],
    xml_label: str,
    pano_dir: Path,
) -> None:
    """Enforce the AGENTS.md §4 hard lock on `#OtSelectedEffects` bottom-right icon dock."""
    tavern_css_rel = "styles/custom_game/hud_tavern.css"
    if tavern_css_rel not in css_texts_by_rel:
        raise RuntimeError(
            f"{xml_label}: Missing required stylesheet {tavern_css_rel!r} for #OtSelectedEffects lock "
            "(AGENTS.md §4 hard lock)"
        )

    root = ET.fromstring(xml_text)
    parent_map = {child: parent for parent in root.iter() for child in parent}

    se_els = [el for el in root.iter() if el.attrib.get("id") == "OtSelectedEffects"]
    if not se_els:
        raise RuntimeError(
            f"{xml_label}: Missing #OtSelectedEffects panel (required by AGENTS.md §4 hard lock)"
        )
    if len(se_els) != 1:
        raise RuntimeError(
            f"{xml_label}: Duplicate #OtSelectedEffects panel ({len(se_els)} found, must be exactly 1; "
            "AGENTS.md §4 hard lock)"
        )
    se_el = se_els[0]

    direct_parent = parent_map.get(se_el)
    parent_classes = set((direct_parent.attrib.get("class") or "").split()) if direct_parent is not None else set()
    if direct_parent is None or "OtRoot" not in parent_classes:
        raise RuntimeError(
            f"{xml_label}: #OtSelectedEffects must be a direct child of .OtRoot "
            "(AGENTS.md §4 hard lock: never nest inside #OtBottomLeftDock or any other wrapper)"
        )

    if (se_el.attrib.get("hittest") or "").strip().lower() != "false":
        raise RuntimeError(
            f"{xml_label}: #OtSelectedEffects must set hittest=\"false\" "
            "(AGENTS.md §4 hard lock: non-interactive click-through readout)"
        )
    if (se_el.attrib.get("hittestchildren") or "").strip().lower() != "false":
        raise RuntimeError(
            f"{xml_label}: #OtSelectedEffects must set hittestchildren=\"false\" "
            "(AGENTS.md §4 hard lock: non-interactive click-through readout)"
        )

    se_classes = {c for c in (se_el.attrib.get("class") or "").split() if c and c != "Hidden"}
    if "OtSelectedEffects" not in se_classes:
        raise RuntimeError(
            f"{xml_label}: #OtSelectedEffects must retain class 'OtSelectedEffects' (AGENTS.md §4 hard lock)"
        )

    for node in se_el.iter():
        if "style" in node.attrib:
            raise RuntimeError(
                f"{xml_label}: Inline style= attribute is forbidden on #OtSelectedEffects and its descendants "
                "(AGENTS.md §4 hard lock)"
            )
        if node is not se_el:
            if node.tag in _SE_FORBIDDEN_TAGS:
                raise RuntimeError(
                    f"{xml_label}: Interactive <{node.tag}> is forbidden inside #OtSelectedEffects "
                    "(AGENTS.md §4 hard lock)"
                )
            if (node.attrib.get("hittest") or "").strip().lower() == "true":
                raise RuntimeError(
                    f"{xml_label}: Descendant {node.attrib.get('id') or node.tag!r} inside #OtSelectedEffects "
                    "must not set hittest=\"true\" (AGENTS.md §4 hard lock)"
                )
            if (node.attrib.get("hittestchildren") or "").strip().lower() == "true":
                raise RuntimeError(
                    f"{xml_label}: Descendant {node.attrib.get('id') or node.tag!r} inside #OtSelectedEffects "
                    "must not set hittestchildren=\"true\" (AGENTS.md §4 hard lock)"
                )
            nid = node.attrib.get("id") or ""
            if nid in ("OtSelectedEffectsHeading", "OtSelectedEffectsBody"):
                raise RuntimeError(
                    f"{xml_label}: Legacy prose/header node {nid!r} is forbidden inside #OtSelectedEffects "
                    "(AGENTS.md §4 hard lock: headerless icon-only pool)"
                )
            if node.tag == "Label" and (node.attrib.get("text") or "").strip() != "":
                raise RuntimeError(
                    f"{xml_label}: Static Label text={(node.attrib.get('text') or '').strip()!r} is forbidden inside "
                    "#OtSelectedEffects (AGENTS.md §4 hard lock: headerless icon-only strip)"
                )

    se_token_re = re.compile(
        r"(?:#OtSelectedEffects|\.(?:" + "|".join(re.escape(c) for c in sorted(se_classes)) + r"))(?![A-Za-z0-9_-])"
    )
    base_decls: dict[str, str] = {}
    saw_base = False
    flipped_decls: dict[str, str] = {}
    saw_flipped = False
    shop_open_decls: dict[str, str] = {}
    saw_shop_open = False

    for css_rel, css_text in sorted(css_texts_by_rel.items()):
        css_label = str(pano_dir / css_rel)
        cleaned_css = _strip_css_comments(css_text, css_label)
        for hdr, decls in _iter_css_style_rules(cleaned_css):
            sel_list = [s.strip() for s in hdr.split(",") if s.strip()]
            matched_sels: list[str] = []
            matched_stripped_sels: list[str] = []
            is_base_se = False
            is_flipped_se = False
            is_shop_open_se = False

            for sel in sel_list:
                if sel.startswith("@"):
                    continue
                stripped_sel = _strip_css_not_clauses(sel)
                tokens = [t for t in re.split(r"[\s>+~]+", stripped_sel) if t]
                if not tokens:
                    continue
                if not se_token_re.search(tokens[-1]):
                    continue
                matched_sels.append(sel)
                matched_stripped_sels.append(stripped_sel)
                if _SE_MINIMAP_SEL_RE.search(sel):
                    raise RuntimeError(
                        f"{css_label}: Forbidden minimap-dependent selector {sel!r} on #OtSelectedEffects "
                        "(AGENTS.md §4 hard lock: locked to bottom-right beside Neutral Item slot)"
                    )
                if css_rel == tavern_css_rel and stripped_sel == sel:
                    raw_tokens = [t for t in re.split(r"[\s>]+", sel) if t]
                    if len(raw_tokens) == 1 and raw_tokens[0] in (".OtSelectedEffects", "#OtSelectedEffects"):
                        is_base_se = True
                    elif len(raw_tokens) == 2 and raw_tokens[1] in (".OtSelectedEffects", "#OtSelectedEffects"):
                        if raw_tokens[0] in (".HudFlipped", ".OtRoot.HudFlipped", ".HudFlipped.OtRoot"):
                            is_flipped_se = True
                        elif raw_tokens[0] in (".NativeShopOpen", ".OtRoot.NativeShopOpen", ".NativeShopOpen.OtRoot"):
                            is_shop_open_se = True

            if not matched_sels:
                continue

            if is_base_se:
                saw_base = True
                base_decls.update(decls)
            if is_flipped_se:
                saw_flipped = True
                flipped_decls.update(decls)
            if is_shop_open_se:
                saw_shop_open = True
                shop_open_decls.update(decls)

            for bad_prop in _SE_FORBIDDEN_CSS_PROPS:
                if bad_prop in decls:
                    raise RuntimeError(
                        f"{css_label}: Forbidden property {bad_prop}: {decls[bad_prop]!r} on {matched_sels[0]!r} "
                        "(AGENTS.md §4 hard lock: no shorthands, transforms, offsets, or animations on #OtSelectedEffects)"
                    )

            all_flipped = all(_SE_HUD_FLIPPED_RE.search(s) is not None for s in matched_stripped_sels)
            all_shop_open = all(_SE_NATIVE_SHOP_OPEN_RE.search(s) is not None for s in matched_stripped_sels)
            if "visibility" in decls:
                vis = decls["visibility"].lower()
                if not all_shop_open:
                    raise RuntimeError(
                        f"{css_label}: #OtSelectedEffects must not declare visibility={decls['visibility']!r} "
                        f"outside .NativeShopOpen (found in {matched_sels[0]!r}; AGENTS.md §4 hard lock)"
                    )
                if vis != "collapse":
                    raise RuntimeError(
                        f"{css_label}: .NativeShopOpen #OtSelectedEffects must keep visibility: collapse, "
                        f"got {decls['visibility']!r} in {matched_sels[0]!r} (AGENTS.md §4 hard lock)"
                    )
            if "vertical-align" in decls and decls["vertical-align"].lower() != "bottom":
                raise RuntimeError(
                    f"{css_label}: #OtSelectedEffects must keep vertical-align: bottom, got {decls['vertical-align']!r} "
                    f"in {matched_sels[0]!r} (AGENTS.md §4 hard lock)"
                )
            if "horizontal-align" in decls:
                ha = decls["horizontal-align"].lower()
                if ha != "right" and not (ha == "left" and all_flipped):
                    raise RuntimeError(
                        f"{css_label}: #OtSelectedEffects must keep horizontal-align: right (left only under .HudFlipped), "
                        f"got {decls['horizontal-align']!r} in {matched_sels[0]!r} (AGENTS.md §4 hard lock)"
                    )
            if "margin-bottom" in decls:
                mb = _parse_px_val(decls["margin-bottom"])
                if mb is None or mb < 0.0 or mb > 24.0:
                    raise RuntimeError(
                        f"{css_label}: #OtSelectedEffects margin-bottom={decls['margin-bottom']!r} must be in [0px, 24px] "
                        "(AGENTS.md §4 hard lock: flush at the bottom between Neutral/TP and Shop/Gold)"
                    )
            if "margin-right" in decls:
                mr = _parse_px_val(decls["margin-right"])
                if all_flipped:
                    if mr is None or mr != 0.0:
                        raise RuntimeError(
                            f"{css_label}: .HudFlipped #OtSelectedEffects margin-right={decls['margin-right']!r} must be 0px "
                            "(AGENTS.md §4 hard lock)"
                        )
                elif mr is None or mr < 260.0 or mr > 360.0:
                    raise RuntimeError(
                        f"{css_label}: #OtSelectedEffects margin-right={decls['margin-right']!r} must be in [260px, 360px] "
                        "(AGENTS.md §4 hard lock: docked left of Shop/Gold and right of Neutral/TP)"
                    )
            if "margin-left" in decls:
                ml = _parse_px_val(decls["margin-left"])
                if all_flipped:
                    if ml is None or ml < 260.0 or ml > 360.0:
                        raise RuntimeError(
                            f"{css_label}: .HudFlipped #OtSelectedEffects margin-left={decls['margin-left']!r} must be in [260px, 360px] "
                            "(AGENTS.md §4 hard lock)"
                        )
                elif ml is None or ml != 0.0:
                    raise RuntimeError(
                        f"{css_label}: #OtSelectedEffects margin-left={decls['margin-left']!r} must be 0px outside .HudFlipped "
                        "(AGENTS.md §4 hard lock)"
                    )
            if "width" in decls:
                w_raw = decls["width"].lower()
                w_px = _parse_px_val(w_raw)
                if w_raw != "fit-children" and (w_px is None or w_px <= 0.0 or w_px > 360.0):
                    raise RuntimeError(
                        f"{css_label}: #OtSelectedEffects width={decls['width']!r} must be fit-children or in (0px, 360px] "
                        "(AGENTS.md §4 hard lock)"
                    )
            if "max-width" in decls:
                mw = _parse_px_val(decls["max-width"])
                if mw is None or mw <= 0.0 or mw > 360.0:
                    raise RuntimeError(
                        f"{css_label}: #OtSelectedEffects max-width={decls['max-width']!r} exceeds locked 360px cap "
                        "(AGENTS.md §4 hard lock)"
                    )
            if "min-width" in decls:
                mnw = _parse_px_val(decls["min-width"])
                if mnw is None or mnw < 0.0 or mnw > 360.0:
                    raise RuntimeError(
                        f"{css_label}: #OtSelectedEffects min-width={decls['min-width']!r} exceeds locked 360px cap "
                        "(AGENTS.md §4 hard lock)"
                    )
            if "height" in decls:
                h_raw = decls["height"].lower()
                h_px = _parse_px_val(h_raw)
                if h_raw != "fit-children" and (h_px is None or h_px <= 0.0 or h_px > 160.0):
                    raise RuntimeError(
                        f"{css_label}: #OtSelectedEffects height={decls['height']!r} must be fit-children or in (0px, 160px] "
                        "(AGENTS.md §4 hard lock)"
                    )
            if "max-height" in decls:
                mh = _parse_px_val(decls["max-height"])
                if mh is None or mh <= 0.0 or mh > 160.0:
                    raise RuntimeError(
                        f"{css_label}: #OtSelectedEffects max-height={decls['max-height']!r} exceeds locked 160px cap "
                        "(AGENTS.md §4 hard lock)"
                    )
            if "min-height" in decls:
                mnh = _parse_px_val(decls["min-height"])
                if mnh is None or mnh < 0.0 or mnh > 160.0:
                    raise RuntimeError(
                        f"{css_label}: #OtSelectedEffects min-height={decls['min-height']!r} exceeds locked 160px cap "
                        "(AGENTS.md §4 hard lock)"
                    )

    if not saw_base:
        raise RuntimeError(
            f"{pano_dir / tavern_css_rel}: Missing base .OtSelectedEffects / #OtSelectedEffects rule (AGENTS.md §4 hard lock)"
        )
    if base_decls.get("vertical-align", "").lower() != "bottom":
        raise RuntimeError(
            f"{pano_dir / tavern_css_rel}: Base .OtSelectedEffects must declare vertical-align: bottom (AGENTS.md §4 hard lock)"
        )
    if base_decls.get("horizontal-align", "").lower() != "right":
        raise RuntimeError(
            f"{pano_dir / tavern_css_rel}: Base .OtSelectedEffects must declare horizontal-align: right (AGENTS.md §4 hard lock)"
        )
    base_mb = _parse_px_val(base_decls.get("margin-bottom", ""))
    if base_mb is None or base_mb < 0.0 or base_mb > 24.0:
        raise RuntimeError(
            f"{pano_dir / tavern_css_rel}: Base .OtSelectedEffects must declare margin-bottom in [0px, 24px], "
            f"got {base_decls.get('margin-bottom')!r} (AGENTS.md §4 hard lock)"
        )
    base_mr = _parse_px_val(base_decls.get("margin-right", ""))
    if base_mr is None or base_mr < 260.0 or base_mr > 360.0:
        raise RuntimeError(
            f"{pano_dir / tavern_css_rel}: Base .OtSelectedEffects must declare margin-right in [260px, 360px], "
            f"got {base_decls.get('margin-right')!r} (AGENTS.md §4 hard lock)"
        )
    base_mw = _parse_px_val(base_decls.get("max-width", ""))
    if base_mw is None or base_mw <= 0.0 or base_mw > 360.0:
        raise RuntimeError(
            f"{pano_dir / tavern_css_rel}: Base .OtSelectedEffects must declare max-width <= 360px, "
            f"got {base_decls.get('max-width')!r} (AGENTS.md §4 hard lock)"
        )
    base_mh = _parse_px_val(base_decls.get("max-height", ""))
    if base_mh is None or base_mh <= 0.0 or base_mh > 160.0:
        raise RuntimeError(
            f"{pano_dir / tavern_css_rel}: Base .OtSelectedEffects must declare max-height <= 160px, "
            f"got {base_decls.get('max-height')!r} (AGENTS.md §4 hard lock)"
        )
    if not saw_flipped:
        raise RuntimeError(
            f"{pano_dir / tavern_css_rel}: Missing required .HudFlipped .OtSelectedEffects mirror rule "
            "(AGENTS.md §4 hard lock)"
        )
    if flipped_decls.get("horizontal-align", "").lower() != "left":
        raise RuntimeError(
            f"{pano_dir / tavern_css_rel}: .HudFlipped .OtSelectedEffects must declare horizontal-align: left, "
            f"got {flipped_decls.get('horizontal-align')!r} (AGENTS.md §4 hard lock)"
        )
    flipped_ml = _parse_px_val(flipped_decls.get("margin-left", ""))
    if flipped_ml is None or flipped_ml < 260.0 or flipped_ml > 360.0:
        raise RuntimeError(
            f"{pano_dir / tavern_css_rel}: .HudFlipped .OtSelectedEffects must declare margin-left in [260px, 360px], "
            f"got {flipped_decls.get('margin-left')!r} (AGENTS.md §4 hard lock)"
        )
    flipped_mr = _parse_px_val(flipped_decls.get("margin-right", ""))
    if flipped_mr is None or flipped_mr != 0.0:
        raise RuntimeError(
            f"{pano_dir / tavern_css_rel}: .HudFlipped .OtSelectedEffects must declare margin-right: 0px, "
            f"got {flipped_decls.get('margin-right')!r} (AGENTS.md §4 hard lock)"
        )
    if not saw_shop_open:
        raise RuntimeError(
            f"{pano_dir / tavern_css_rel}: Missing required .NativeShopOpen .OtSelectedEffects auto-hide rule "
            "(AGENTS.md §4 hard lock)"
        )
    if shop_open_decls.get("visibility", "").lower() != "collapse":
        raise RuntimeError(
            f"{pano_dir / tavern_css_rel}: .NativeShopOpen .OtSelectedEffects must declare visibility: collapse, "
            f"got {shop_open_decls.get('visibility')!r} (AGENTS.md §4 hard lock)"
        )


def validate_panorama_sources(pano_dir: Path) -> None:
    """Validate all Panorama `.css` and `.xml` sources under `pano_dir`, raising `RuntimeError` on any violation."""
    if not pano_dir.is_dir():
        raise FileNotFoundError(f"Panorama directory missing: {pano_dir}")
    css_defines_by_rel: dict[str, dict[str, tuple[int, str]]] = {}
    css_texts_by_rel: dict[str, str] = {}
    for css_file in sorted(pano_dir.rglob("*.css")):
        if css_file.name.startswith("."):
            continue
        rel = css_file.relative_to(pano_dir).as_posix()
        raw_css = css_file.read_text(encoding="utf-8")
        css_texts_by_rel[rel] = raw_css
        css_defines_by_rel[rel] = validate_panorama_css_text(raw_css, str(css_file))
    for xml_file in sorted(pano_dir.rglob("*.xml")):
        if xml_file.name.startswith("."):
            continue
        rel = xml_file.relative_to(pano_dir).as_posix()
        raw_xml = xml_file.read_text(encoding="utf-8")
        validate_panorama_xml_text(
            raw_xml,
            str(xml_file),
            pano_root=pano_dir,
            css_defines_by_rel=css_defines_by_rel,
        )
        if rel == "layout/custom_game/hud_tavern.xml":
            _validate_tavern_selected_effects_lock(
                raw_xml,
                css_texts_by_rel,
                str(xml_file),
                pano_dir,
            )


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

    shared_css_names = (
        "ot_fontsizes_generated.css",
        "ot_tokens.css",
        "ot_icon_precache.css",
        "sl_fontsizes_generated.css",
    )
    shared_css_dirty = any(
        df.suffix.lower() == ".css" and df.name.lower() in shared_css_names
        for df in dirty_set
    )
    if raw_img_dirty_without_vtex or shared_css_dirty:
        dirty_set.update(css_xml_files)

    def _pano_sort_key(p: Path) -> tuple[int, str]:
        suf, name_l = p.suffix.lower(), p.name.lower()
        if suf == ".vtex":
            prio = 0
        elif suf == ".css" and ("precache" in name_l or name_l in shared_css_names):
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


def _stat_stamp(paths: list[Path]) -> str:
    """Zero-read `<2ms` `(rel_posix, st_size, st_mtime_ns)` stamp over files and directories."""
    entries: dict[str, tuple[int, int]] = {}
    repo_str = str(REPO_ROOT).rstrip("/\\")
    repo_prefix = repo_str + os.sep
    prefix_len = len(repo_prefix)
    for target in paths:
        if not target.exists():
            continue
        if target.is_file():
            st = target.stat()
            t_str = str(target)
            rel = t_str[prefix_len:].replace("\\", "/") if t_str.startswith(repo_prefix) else target.as_posix()
            entries[rel] = (st.st_size, st.st_mtime_ns)
        elif target.is_dir():
            for root, _dirs, files in os.walk(target):
                if root == repo_str:
                    rel_root = ""
                elif root.startswith(repo_prefix):
                    rel_root = root[prefix_len:].replace("\\", "/")
                else:
                    rel_root = root.replace("\\", "/")
                for fn in files:
                    fp = os.path.join(root, fn)
                    try:
                        st = os.stat(fp)
                    except OSError:
                        continue
                    rel = f"{rel_root}/{fn}" if rel_root else fn
                    entries[rel] = (st.st_size, st.st_mtime_ns)
    acc = 0xCBF29CE484222325
    total_sz = 0
    max_mt = 0
    for rel in sorted(entries):
        sz, mt = entries[rel]
        total_sz += sz
        if mt > max_mt:
            max_mt = mt
        for b in f"{rel}:{sz}:{mt}\0".encode("utf-8"):
            acc = ((acc ^ b) * 0x100000001B3) & 0xFFFFFFFFFFFFFFFF
    return f"{len(entries)}:{total_sz}:{max_mt}:{acc:016x}"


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


def _load_vscripts_lua_allowlist(vscripts_tsconfig: Path) -> set[str]:
    """Build the non-TS `.lua` keep-allowlist from `tstl.noResolvePaths` + `lualib_bundle.lua`."""
    allowlist = {"lualib_bundle.lua"}
    try:
        cfg = json.loads(vscripts_tsconfig.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return allowlist
    tstl_cfg = cfg.get("tstl") if isinstance(cfg, dict) else None
    no_resolve = tstl_cfg.get("noResolvePaths") if isinstance(tstl_cfg, dict) else None
    if isinstance(no_resolve, list):
        for entry in no_resolve:
            if not isinstance(entry, str):
                continue
            norm = entry.strip().replace("\\", "/")
            if not norm:
                continue
            allowlist.add(norm if norm.endswith(".lua") else norm.replace(".", "/") + ".lua")
    return allowlist


def _prune_orphan_vscripts_luas(vscripts_out_dir: Path, keep_lua_rels: set[str]) -> int:
    """Remove stale `.lua` outputs under `vscripts_out_dir` not matched by active `.ts` sources or allowlist."""
    if not vscripts_out_dir.is_dir():
        return 0
    pruned = 0
    for lua_path in sorted(vscripts_out_dir.rglob("*.lua")):
        rel = lua_path.relative_to(vscripts_out_dir).as_posix()
        if rel in keep_lua_rels:
            continue
        lua_path.unlink(missing_ok=True)
        pruned += 1
        parent = lua_path.parent
        while parent != vscripts_out_dir:
            try:
                parent.rmdir()
            except OSError:
                break
            parent = parent.parent
    return pruned


_SL_VMAT_TEX_RE = re.compile(r'"Texture[^"]*"\s+"([^"]+)"', re.IGNORECASE)
_SL_VTEX_SRC_RE = re.compile(r'"m_fileName"\s+"string"\s+"([^"]+)"')
_SL_VPCF_LOCAL_DEP_RE = re.compile(r"""["'](materials[/\\]+stamina_lab[/\\]+[^"']+\.(?:vtex|vmat))["']""")
_SL_VSNDEVTS_SOUND_RE = re.compile(r"""["'](sounds/stamina_lab/[A-Za-z0-9_./-]+\.vsnd)["']""")


def _compile_stamina_lab_media(
    tools_content_addon: Path,
    tools_game_addon: Path,
    *,
    clean: bool,
    tools_dir: Path | None,
) -> bool:
    """Compile Stamina Lab textures/materials -> particles -> sound bank with strict dependency tracking."""
    compiled_any = False

    # 1. Dependent standalone `.vtex` and `.vmat` resources MUST compile before `.vpcf` roots and `.vmap`.
    src_materials, out_materials = tools_content_addon / "materials", tools_game_addon / "materials"
    if src_materials.is_dir():
        dirty_mat_assets: list[Path] = []
        seen_mat_assets: set[Path] = set()

        for vt in sorted(src_materials.rglob("*.vtex")):
            out_vt_c = out_materials / vt.relative_to(src_materials).with_suffix(".vtex_c")
            deps: list[Path] = []
            for raw_src in _SL_VTEX_SRC_RE.findall(vt.read_text(encoding="utf-8", errors="replace")):
                dep_path = tools_content_addon / raw_src.replace("\\\\", "/").replace("\\", "/")
                if not dep_path.is_file():
                    raise FileNotFoundError(f"Missing texture source {dep_path} referenced by {vt}")
                deps.append(dep_path)
                if dep_path.suffix == ".mks":
                    # Source 2 packs the animation from paths relative to its sheet.
                    for line in dep_path.read_text(encoding="utf-8").splitlines():
                        fields = line.split()
                        if fields and fields[0] == "frame":
                            if len(fields) != 3 or not (dep_path.parent / fields[1]).is_file():
                                raise ValueError(f"{dep_path}: invalid or missing frame in {line!r}")
                            deps.append(dep_path.parent / fields[1])
            if _is_source_dirty(vt, out_vt_c, clean=clean) or any(
                _is_source_dirty(dep, out_vt_c, clean=clean) for dep in deps
            ):
                if vt not in seen_mat_assets:
                    seen_mat_assets.add(vt)
                    dirty_mat_assets.append(vt)

        for vm in sorted(src_materials.rglob("*.vmat")):
            out_vm_c = out_materials / vm.relative_to(src_materials).with_suffix(".vmat_c")
            deps: list[Path] = []
            for raw_tex in _SL_VMAT_TEX_RE.findall(vm.read_text(encoding="utf-8", errors="replace")):
                rel_tex = raw_tex.replace("\\\\", "/").replace("\\", "/")
                cand = tools_content_addon / rel_tex
                if rel_tex.startswith("materials/stamina_lab/"):
                    if not cand.is_file():
                        raise FileNotFoundError(f"Missing texture source {cand} referenced by {vm}")
                    deps.append(cand)
                elif cand.is_file():
                    deps.append(cand)
            for sib in (vm.with_suffix(".png"), vm.with_suffix(".tga"), vm.with_suffix(".psd"), vm.with_suffix(".txt")):
                if sib.is_file():
                    deps.append(sib)
            if _is_source_dirty(vm, out_vm_c, clean=clean) or any(
                _is_source_dirty(dep, out_vm_c, clean=clean) for dep in deps
            ):
                if vm not in seen_mat_assets:
                    seen_mat_assets.add(vm)
                    dirty_mat_assets.append(vm)

        if dirty_mat_assets:
            print(
                f"[build:stamina_lab] Compiling {len(dirty_mat_assets)} Material/Texture asset(s) in 1 batch...",
                flush=True,
            )
            ok, out = compile_resources_batch(dirty_mat_assets, tools_dir=tools_dir)
            if not ok:
                raise RuntimeError(f"Batched Stamina Lab Material/Texture resourcecompiler failed:\n{out}")
            compiled_any = True

    # 2. Authored `.vpcf` particle roots (tracking local `materials/stamina_lab/*` dependencies).
    src_particles, out_particles = tools_content_addon / "particles", tools_game_addon / "particles"
    if src_particles.is_dir():
        dirty_vpcf: list[Path] = []
        for vf in sorted(src_particles.rglob("*.vpcf")):
            out_vf_c = out_particles / vf.relative_to(src_particles).with_suffix(".vpcf_c")
            deps: list[Path] = []
            for raw_dep_rel in _SL_VPCF_LOCAL_DEP_RE.findall(vf.read_text(encoding="utf-8", errors="replace")):
                dep_rel = raw_dep_rel.replace("\\\\", "/").replace("\\", "/")
                dep_src = tools_content_addon / dep_rel
                if not dep_src.is_file():
                    raise FileNotFoundError(f"Missing local particle texture/material {dep_src} referenced by {vf}")
                deps.append(dep_src)
                dep_compiled = tools_game_addon / f"{dep_rel}_c"
                if dep_compiled.is_file():
                    deps.append(dep_compiled)
            if _is_source_dirty(vf, out_vf_c, clean=clean) or any(
                _is_source_dirty(dep, out_vf_c, clean=clean) for dep in deps
            ):
                dirty_vpcf.append(vf)
        if dirty_vpcf:
            print(f"[build:stamina_lab] Compiling {len(dirty_vpcf)} Particle `.vpcf` asset(s) in 1 batch...", flush=True)
            ok, out = compile_resources_batch(dirty_vpcf, tools_dir=tools_dir)
            if not ok:
                raise RuntimeError(f"Batched Stamina Lab Particle resourcecompiler failed:\n{out}")
            compiled_any = True

    # 3. Stamina Lab audio bank (`stamina_lab.vsndevts` + referenced trimmed `.wav`/`.mp3` masters).
    for sound_root in (tools_content_addon / "sounds", tools_game_addon / "sounds"):
        if sound_root.is_dir():
            for bad in sorted(sound_root.rglob("*")):
                if bad.is_file() and bad.suffix.lower() in (".ogg", ".zip"):
                    raise RuntimeError(f"Forbidden raw archive/OGG under stamina_lab sounds/: {bad}")

    vsndevts = tools_content_addon / "soundevents" / "stamina_lab.vsndevts"
    if not vsndevts.is_file():
        raise FileNotFoundError(f"Missing Stamina Lab sound-event bank: {vsndevts}")
    referenced_vsnds = sorted(set(_SL_VSNDEVTS_SOUND_RE.findall(vsndevts.read_text(encoding="utf-8", errors="replace"))))
    if not referenced_vsnds:
        raise RuntimeError(f"{vsndevts} defines no sounds/stamina_lab/*.vsnd references")

    dirty_sounds: list[Path] = []
    seen_sounds: set[Path] = set()
    for vsnd_rel in referenced_vsnds:
        base_path = (tools_content_addon / vsnd_rel).with_suffix("")
        wav_path, mp3_path = base_path.with_suffix(".wav"), base_path.with_suffix(".mp3")
        src_sound = wav_path if wav_path.is_file() else (mp3_path if mp3_path.is_file() else None)
        if src_sound is None:
            raise FileNotFoundError(
                f"Missing sound master for {vsnd_rel!r} referenced by {vsndevts} (checked .wav and .mp3)"
            )
        out_vsnd_c = tools_game_addon / f"{vsnd_rel}_c"
        if _is_source_dirty(src_sound, out_vsnd_c, clean=clean) and src_sound not in seen_sounds:
            seen_sounds.add(src_sound)
            dirty_sounds.append(src_sound)

    out_ev_c = tools_game_addon / "soundevents" / "stamina_lab.vsndevts_c"
    ev_dirty = clean or bool(dirty_sounds) or _is_source_dirty(vsndevts, out_ev_c, clean=clean)
    audio_batch: list[Path] = [*dirty_sounds, *([vsndevts] if ev_dirty else [])]
    if audio_batch:
        print(
            f"[build:stamina_lab] Compiling {len(audio_batch)} Audio asset(s) "
            f"({len(dirty_sounds)} sound(s) + {'1' if ev_dirty else '0'} soundevent bank) in 1 batch...",
            flush=True,
        )
        ok, out = compile_resources_batch(audio_batch, tools_dir=tools_dir)
        if not ok:
            raise RuntimeError(f"Batched Stamina Lab Audio resourcecompiler failed:\n{out}")
        compiled_any = True

    return compiled_any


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
        steam_dst_game = tools.dota_root / "game" / "dota_addons" / addon_name
        stamp = {} if clean else _load_build_stamp(addon_name)

        if skip_vscripts and (
            not (addon_dir / "game" / "scripts" / "vscripts" / "addon_game_mode.lua").is_file()
            or not (addon_dir / "game" / "scripts" / "vscripts" / "lualib_bundle.lua").is_file()
        ):
            skip_vscripts = False
        if skip_panorama:
            pano_sentinel = (
                addon_dir / "game" / "panorama" / "scripts" / "custom_game" / "hud_stamina_lab.vjs_c"
                if addon_name == "stamina_lab"
                else addon_dir / "game" / "panorama" / "scripts" / "custom_game" / "hud_tavern.vjs_c"
            )
            if not pano_sentinel.is_file():
                skip_panorama = False

        if addon_name == "lotus_ascent":
            # The VMAP, walk destinations and Panorama chart share a single authored graph.
            command = [_resolve_venv_python(), str(addon_dir / "scripts" / "build_route.py")]
            if not compile_maps:
                command.append("--skip-maps")
            if subprocess.run(command, cwd=REPO_ROOT).returncode != 0:
                raise RuntimeError("Lotus Ascent route generation failed.")
        elif addon_name == "stamina_lab":
            command = [_resolve_venv_python(), str(addon_dir / "scripts" / "build_lab.py")]
            if not compile_maps:
                command.append("--skip-maps")
            if subprocess.run(command, cwd=REPO_ROOT).returncode != 0:
                raise RuntimeError("Stamina Lab generation and validation failed.")
            if compile_maps and not (addon_dir / "content" / "maps" / "stamina_lab.vmap").is_file():
                raise RuntimeError("Stamina Lab full build produced no generated content/maps/stamina_lab.vmap.")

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
                addon_dir / "game" / "resource" / "addon_english.txt",
                addon_dir / "game" / "particles" / "units" / ".ot_econ_pfx_manifest.json",
                addon_dir / "game" / "scripts" / "vscripts" / "units" / "data" / "roster_specs.lua",
                addon_dir / "game" / "scripts" / "vscripts" / "units" / "data" / "ability_specs.lua",
                addon_dir / "game" / "scripts" / "vscripts" / "units" / "data" / "precache_specs.lua",
                addon_dir / "src" / "vscripts" / "units" / "data" / "roster_specs.d.ts",
                addon_dir / "src" / "vscripts" / "units" / "data" / "ability_specs.d.ts",
                addon_dir / "src" / "vscripts" / "units" / "data" / "precache_specs.d.ts",
                addon_dir / "src" / "vscripts" / "shared" / "ability_amounts_generated.ts",
                addon_dir / "src" / "vscripts" / "shared" / "ability_mutator_pools_generated.ts",
                addon_dir / "src" / "vscripts" / "shared" / "ability_projections_generated.ts",
                addon_dir / "src" / "vscripts" / "shared" / "attr_damage_scaling_generated.ts",
                addon_dir / "src" / "vscripts" / "shared" / "client_modifier_tuning_generated.ts",
                addon_dir / "src" / "vscripts" / "shared" / "innate_vfx_generated.ts",
                addon_dir / "src" / "vscripts" / "shared" / "rpg_attributes_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "balance_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "ai_cast_specs_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "ec_passive_pool_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "edict_params_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "commanders_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "overhauls_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "units_catalog_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "cosmetic_vfx_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "hero_birth_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "items_server_generated.ts",
                addon_dir / "src" / "vscripts" / "shared" / "item_base_values_generated.ts",
                addon_dir / "src" / "vscripts" / "shared" / "item_potency_specials_generated.ts",
                addon_dir / "src" / "vscripts" / "shared" / "item_traits_generated.ts",
                addon_dir / "src" / "vscripts" / "shared" / "boss_relics_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "omg_pool_generated.ts",
                addon_dir / "src" / "vscripts" / "data" / "encounters_generated.ts",
                addon_dir / "src" / "panorama" / "generated" / "balance_ui_generated.ts",
                addon_dir / "src" / "panorama" / "generated" / "campaign_ui_generated.ts",
                addon_dir / "src" / "panorama" / "generated" / "catalog_revision_generated.ts",
                addon_dir / "src" / "panorama" / "generated" / "commanders_ui_generated.ts",
                addon_dir / "src" / "panorama" / "generated" / "icon_fallbacks_ui_generated.ts",
                addon_dir / "src" / "panorama" / "generated" / "items_ui_generated.ts",
                addon_dir / "src" / "panorama" / "generated" / "omg_ui_generated.ts",
                addon_dir / "content" / "panorama" / "styles" / "custom_game" / "ot_icon_precache.css",
            ]
            hud_typo_gen = addon_dir / "scripts" / "gen_hud_typography.py"
            if hud_typo_gen.is_file() and (addon_dir / "data" / "ui" / "hud_fontsizes.kv").is_file():
                tavern_kv_outputs.append(
                    addon_dir / "content" / "panorama" / "styles" / "custom_game" / "ot_fontsizes_generated.css"
                )
            tavern_kv_inputs = [
                tavern_kv_gen,
                REPO_ROOT / "src" / "arcade_linux" / "vpk_loadout_lib.py",
                REPO_ROOT / "src" / "arcade_linux" / "vpk_reader.py",
                REPO_ROOT / "src" / "arcade_linux" / "steam_locator.py",
                REPO_ROOT / "src" / "arcade_linux" / "skinchanger_capture.py",
                addon_dir / "scripts" / "codegen_common.py",
                addon_dir / "scripts" / "patch_unit_hitboxes.py",
                *sorted(
                    p
                    for pkg in ("tavern", "roster", "encounters")
                    if (addon_dir / "scripts" / pkg).is_dir()
                    for p in (addon_dir / "scripts" / pkg).rglob("*.py")
                ),
                hud_typo_gen,
                addon_dir / "data",
                addon_dir / "src" / "panorama" / "shared" / "hud_catalog_data.ts",
                addon_dir / "src" / "vscripts" / "addon_game_mode.ts",
                addon_dir / "src" / "vscripts" / "addon_game_mode_client.ts",
                addon_dir / "src" / "vscripts" / "shared" / "amount_modifier.ts",
                addon_dir / "src" / "vscripts" / "shared" / "item_potency_specials_shared.ts",
                addon_dir / "src" / "vscripts" / "modifiers",
                addon_dir / "src" / "vscripts" / "units" / "abilities",
                addon_dir / "src" / "vscripts" / "items",
                addon_dir / "content" / "particles" / "outworld_tavern",
                addon_dir / "content" / "panorama" / "images" / "custom_game" / "atelier_3a",
                addon_dir / "content" / "panorama" / "images" / "custom_game" / "boss_relics",
                tools.dota_root / "game" / "dota" / "pak01_dir.vpk",
            ]
            tavern_kv_digest = _stat_stamp(tavern_kv_inputs)
            tavern_kv_up_to_date = (
                not clean
                and stamp.get("tavern_kv_stat") == tavern_kv_digest
                and all(p.is_file() for p in tavern_kv_outputs)
            )
            if not tavern_kv_up_to_date:
                print(f"[build:{addon_name}] Regenerating Tavern KV, Lua specs & catalogs (`gen_tavern_kv.py`)...", flush=True)
                py_cmd = _resolve_venv_python()
                if subprocess.run([py_cmd, str(tavern_kv_gen)], cwd=REPO_ROOT).returncode != 0:
                    raise RuntimeError("gen_tavern_kv.py failed.")
                if all(p.is_file() for p in tavern_kv_outputs):
                    stamp["tavern_kv_stat"] = tavern_kv_digest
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
            vscripts_digest = _stat_stamp(
                [vscripts_src, addon_dir / "src" / "shared", REPO_ROOT / "package.json", REPO_ROOT / "pnpm-lock.yaml"]
            )
            vscripts_up_to_date = (
                not clean
                and steam_dst_game.is_dir()
                and stamp.get("vscripts_stat") == vscripts_digest
                and bool(saved_luas)
                and all(p.is_file() for p in expected_luas)
                and all((vscripts_out_dir / rel).is_file() for rel in saved_luas)
            )
            keep_lua_rels = {
                p.relative_to(vscripts_out_dir).as_posix() for p in expected_luas
            } | _load_vscripts_lua_allowlist(vscripts_tsconfig)
            if not vscripts_up_to_date:
                print(f"[build:{addon_name}] Compiling VScript TypeScript -> LuaJIT (`tstl`)...", flush=True)
                if subprocess.run([*_node_bin_cmd("tstl"), "--project", str(vscripts_tsconfig)], cwd=REPO_ROOT).returncode != 0:
                    raise RuntimeError("VScript TypeScriptToLua compilation failed.")
            pruned_luas = _prune_orphan_vscripts_luas(vscripts_out_dir, keep_lua_rels)
            if pruned_luas:
                print(f"[build:{addon_name}] Pruned {pruned_luas} orphan VScript .lua file(s).", flush=True)
            if not vscripts_up_to_date or pruned_luas:
                stamp["vscripts_stat"] = vscripts_digest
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
            pano_digest = _stat_stamp([
                Path(__file__),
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
                and stamp.get("panorama_stat") == pano_digest
                and all(p.is_file() for p in expected_js)
            )
            if not pano_up_to_date:
                print(f"[build:{addon_name}] Bundling Panorama TypeScript (`esbuild`)...", flush=True)
                esbuild_cmd = _node_bin_cmd("esbuild")
                out_js_dir.mkdir(parents=True, exist_ok=True)
                for entry_ts in entry_ts_list:
                    out_js = out_js_dir / f"{entry_ts.stem}.js"
                    tmp_js = out_js.with_name(f".{entry_ts.stem}.{os.getpid()}.esbuild.tmp")
                    try:
                        eb_cmd = [*esbuild_cmd, str(entry_ts), "--bundle", "--minify-syntax", "--minify-whitespace", "--charset=utf8", "--target=es2020", "--format=iife", f"--outfile={tmp_js}"]
                        if addon_name in ("outworld_tavern", "stamina_lab"):
                            # Shorten private bindings only. Panorama API names and panel IDs stay intact.
                            # Keep diagnostics readable within the native 16 KiB console line buffer.
                            eb_cmd.extend(["--minify-identifiers", "--line-limit=512"])
                        if subprocess.run(eb_cmd, cwd=REPO_ROOT).returncode != 0:
                            raise RuntimeError(f"esbuild failed on {entry_ts}")
                        if (
                            out_js.is_file()
                            and out_js.stat().st_size == tmp_js.stat().st_size
                            and out_js.read_bytes() == tmp_js.read_bytes()
                        ):
                            tmp_js.unlink(missing_ok=True)
                        else:
                            os.replace(tmp_js, out_js)
                    finally:
                        tmp_js.unlink(missing_ok=True)
                stamp["panorama_stat"] = pano_digest
                _save_build_stamp(addon_name, stamp)
            expected_js_names = {p.name for p in expected_js}
            if out_js_dir.is_dir():
                pruned_js = 0
                out_vjs_dir = addon_dir / "game" / "panorama" / "scripts" / "custom_game"
                for js_path in sorted(out_js_dir.glob("*.js")):
                    if js_path.name in expected_js_names:
                        continue
                    js_path.unlink(missing_ok=True)
                    (out_vjs_dir / f"{js_path.stem}.vjs_c").unlink(missing_ok=True)
                    pruned_js += 1
                if pruned_js:
                    print(f"[build:{addon_name}] Pruned {pruned_js} orphan Panorama .js bundle(s).", flush=True)

        if not skip_panorama and (addon_dir / "content" / "panorama").is_dir():
            pano_content_root = addon_dir / "content" / "panorama"
            pano_game_root = addon_dir / "game" / "panorama"
            pruned_pano_compiled = 0
            for sub_kind, compiled_ext, src_ext in (
                ("layout", ".vxml_c", ".xml"),
                ("styles", ".vcss_c", ".css"),
                ("scripts", ".vjs_c", ".js"),
            ):
                game_custom_dir = pano_game_root / sub_kind / "custom_game"
                content_custom_dir = pano_content_root / sub_kind / "custom_game"
                if not game_custom_dir.is_dir():
                    continue
                for compiled_path in sorted(game_custom_dir.rglob(f"*{compiled_ext}")):
                    rel_src = compiled_path.relative_to(game_custom_dir).with_suffix(src_ext)
                    if not (content_custom_dir / rel_src).is_file():
                        compiled_path.unlink(missing_ok=True)
                        pruned_pano_compiled += 1
            if pruned_pano_compiled:
                print(
                    f"[build:{addon_name}] Pruned {pruned_pano_compiled} orphan compiled Panorama file(s).",
                    flush=True,
                )
            validate_panorama_sources(pano_content_root)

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

        if addon_name == "stamina_lab":
            if _compile_stamina_lab_media(
                tools_content_addon, tools_game_addon, clean=clean, tools_dir=tools_dir
            ):
                rc_compiled_any = True
        else:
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
                or any(
                    _is_source_dirty(img, out_maps / vt.relative_to(src_maps).with_suffix(".vtex_c"), clean=clean)
                    for img in (vt.with_suffix(".tga"), vt.with_suffix(".png"))
                    if img.is_file()
                )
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
