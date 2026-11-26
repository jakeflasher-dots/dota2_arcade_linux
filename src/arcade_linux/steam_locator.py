"""Linux Steam, native/Proton Dota 2, Workshop VPK, and process discovery."""
from __future__ import annotations

from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import subprocess
from typing import Any

APP_ID = "570"
SOLDIER_APPID = 1391110
SNIPER_APPID = 1628350
SLR4_APPID = 4183110

RUNTIME_DIRS: dict[int, str] = {
    SOLDIER_APPID: "SteamLinuxRuntime_soldier",
    SNIPER_APPID: "SteamLinuxRuntime_sniper",
    SLR4_APPID: "SteamLinuxRuntime_4",
}
RUNTIME_NAMES: dict[int, str] = {
    SOLDIER_APPID: "Steam Linux Runtime 2.0 (soldier)",
    SNIPER_APPID: "Steam Linux Runtime 3.0 (sniper)",
    SLR4_APPID: "Steam Linux Runtime 4.0 (steamrt4)",
}
STEAM_BUILTIN_PROTON_ALIASES: dict[str, tuple[str, ...]] = {
    "Proton - Experimental": ("proton_experimental", "experimental"),
    "Proton 11.0": ("proton_11", "proton_next"),
    "Proton 10.0": ("proton_10",),
    "Proton 9.0": ("proton_9",),
    "Proton 8.0": ("proton_8",),
    "Proton Hotfix": ("proton_hotfix",),
}
SAFE_ADDON_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,63}$")
_NON_GAME_ARGV0 = frozenset(
    {"grep", "egrep", "fgrep", "rg", "pgrep", "pkill", "python", "python3", "bash", "sh", "zsh", "fish"}
)


def validate_addon_name(name: str) -> str:
    """Ensure an addon name is a single safe Source 2 directory identifier (no `/` or `..`)."""
    cleaned = (name or "").strip()
    if not SAFE_ADDON_NAME.fullmatch(cleaned):
        raise ValueError(
            f"Invalid addon name {name!r}: must start with a letter and contain only ASCII letters, digits, and '_'."
        )
    return cleaned


@dataclass(frozen=True)
class WorkshopItem:
    workshop_id: str
    vpk_path: Path
    size_bytes: int
    title: str
    maps: list[str]


def parse_vdf_kv_pairs(text: str) -> dict[str, str]:
    """Lightweight flat KeyValues extractor for publish_data.txt / addoninfo.txt (KV1 & KV3)."""
    pairs: dict[str, str] = {}
    for m in re.finditer(r'(?m)^\s*"?([A-Za-z0-9_]+)"?\s*(?:=|\s+)\s*"([^"]*)"', text):
        pairs.setdefault(m.group(1).lower(), m.group(2))
    return pairs


def extract_addoninfo_maps(text: str) -> list[str]:
    """Extract playable map names from either KV1 (`"maps" "a b"`) or KV3 (`maps = [...]`, `map_options`)."""
    seen: list[str] = []

    def add(name: str):
        name = name.strip()
        if name and name not in seen:
            seen.append(name)

    for m in re.finditer(r'\bmap\s*=\s*"([^"]+)"', text):
        add(m.group(1))
    for block in re.finditer(r'\bmaps\s*=\s*\[(.*?)\]', text, flags=re.DOTALL):
        for item in re.finditer(r'"([^"]+)"', block.group(1)):
            add(item.group(1))
    for m in re.finditer(r'(?im)^\s*"?maps"?\s+"([^"]+)"', text):
        for part in m.group(1).split():
            add(part)
    for m in re.finditer(r'(?im)^\s*"?DefaultMap"?\s*(?:=|\s+)\s*"([^"]+)"', text):
        add(m.group(1))
    return seen


def read_workshop_title(vpk_path: Path, default: str = "") -> str:
    """Read Workshop item title from sibling `publish_data.txt` if present."""
    pub = vpk_path.parent / "publish_data.txt"
    if pub.is_file():
        if title := parse_vdf_kv_pairs(pub.read_text(encoding="utf-8", errors="replace")).get("title", ""):
            return title
    return default


def extract_archive_maps(archive) -> list[str]:
    """Extract playable map names from a Workshop `vpk.Archive` (`addoninfo.txt` or `maps/*.vpk` fallback)."""
    if "addoninfo.txt" in archive.entries:
        if maps := extract_addoninfo_maps(archive.read("addoninfo.txt").decode("utf-8", errors="replace")):
            return maps
    return sorted(Path(e).stem for e in archive.entries if e.startswith("maps/") and e.endswith(".vpk"))


def steam_roots() -> list[Path]:
    """Discover Steam root directories on Linux."""
    home = Path.home()
    candidates = ([Path(env_s).expanduser()] if (env_s := os.environ.get("STEAM_DIR")) else []) + [
        home / ".local" / "share" / "Steam",
        home / ".steam" / "steam",
        home / ".steam" / "root",
        home / ".var" / "app" / "com.valvesoftware.Steam" / ".local" / "share" / "Steam",
    ]
    resolved: list[Path] = []
    seen: set[Path] = set()
    for path in candidates:
        try:
            real = path.resolve()
        except OSError:
            continue
        if real.is_dir() and real not in seen and (real / "steamapps").is_dir():
            seen.add(real)
            resolved.append(real)
    return resolved


def steam_libraries(steam_root: Path | None = None) -> list[Path]:
    """Return all Steam library folders (each containing a `steamapps/` directory)."""
    roots = [steam_root.expanduser().resolve()] if steam_root else steam_roots()
    libraries: list[Path] = []
    seen: set[Path] = set()
    for root in roots:
        if root not in seen and (root / "steamapps").is_dir():
            seen.add(root)
            libraries.append(root)
        vdf = root / "steamapps" / "libraryfolders.vdf"
        if vdf.is_file():
            text = vdf.read_text(encoding="utf-8", errors="replace")
            for raw in re.findall(r'"path"\s*"((?:\\.|[^"\\])*)"', text):
                try:
                    real = Path(raw.replace("\\\\", "\\")).resolve()
                except OSError:
                    continue
                if real not in seen and (real / "steamapps").is_dir():
                    seen.add(real)
                    libraries.append(real)
    return libraries


def locate_native_game_dir(explicit: str | Path | None = None) -> Path:
    """Locate Dota 2's `game/` folder (containing `dota_addons/` and `dota/`, for either Native or Proton depots)."""
    if explicit:
        p = Path(explicit).expanduser().resolve()
        if (p / "game" / "dota_addons").is_dir():
            return p / "game"
        if (p / "dota_addons").is_dir():
            return p
        raise ValueError(f"--game-dir {p} does not contain dota_addons/")
    for lib in steam_libraries():
        game = lib / "steamapps" / "common" / "dota 2 beta" / "game"
        if (game / "dota_addons").is_dir() or (game / "dota").is_dir():
            return game.resolve()
    raise FileNotFoundError("Could not find Dota 2 installation in Steam libraries.")


def detect_dota_client_binaries(game_dir: Path) -> dict[str, Path | None]:
    """Detect available Native Linux (`dota.sh` + `linuxsteamrt64/dota2`) and Windows/Proton (`win64/dota2.exe`) binaries."""
    dota_sh = game_dir / "dota.sh"
    native_bin = game_dir / "bin" / "linuxsteamrt64" / "dota2"
    win64_exe = game_dir / "bin" / "win64" / "dota2.exe"
    tools_root = Path(os.environ.get("DOTA2_TOOLS_DIR") or (Path.home() / ".local" / "share" / "dota2-workshop-tools"))
    tools_exe = tools_root / "game" / "bin" / "win64" / "dota2.exe"
    return {
        "native_sh": dota_sh if (dota_sh.is_file() and native_bin.is_file()) else None,
        "native_bin": native_bin if native_bin.is_file() else None,
        "proton_exe": win64_exe if win64_exe.is_file() else None,
        "workshop_exe": tools_exe if tools_exe.is_file() else None,
    }


def read_steam_compat_tool_for_app(steam_root: Path | None = None, app_id: str = APP_ID) -> str | None:
    """Read Steam's `config/config.vdf` `CompatToolMapping` entry for `app_id` (returns Proton tool name or None)."""
    roots = [steam_root.expanduser().resolve()] if steam_root else steam_roots()
    for root in roots:
        cfg = root / "config" / "config.vdf"
        if not cfg.is_file():
            continue
        try:
            txt = cfg.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        m_map = re.search(r'"CompatToolMapping"\s*\{', txt)
        if not m_map:
            continue
        # Walk balanced braces of CompatToolMapping block:
        pos = m_map.end()
        depth = 1
        while pos < len(txt) and depth > 0:
            if txt[pos] == "{":
                depth += 1
            elif txt[pos] == "}":
                depth -= 1
            pos += 1
        block = txt[m_map.end() : max(m_map.end(), pos - 1)]
        m_app = re.search(rf'"{re.escape(str(app_id))}"\s*\{{([^}}]*)\}}', block, flags=re.DOTALL)
        if m_app:
            name_m = re.search(r'"name"\s+"([^"]*)"', m_app.group(1))
            if name_m:
                tool_name = name_m.group(1).strip()
                if tool_name and not tool_name.lower().startswith(("steamlinuxruntime", "sniper", "soldier")):
                    return tool_name
    return None


def proton_required_runtime_appid(proton_script: str | Path) -> int | None:
    """Read `<proton_dir>/toolmanifest.vdf` `require_tool_appid` (e.g. 4183110 for SLR4, 1628350 for Sniper)."""
    manifest_file = Path(proton_script).parent / "toolmanifest.vdf"
    if not manifest_file.is_file():
        return SNIPER_APPID
    try:
        m = re.search(r'"require_tool_appid"\s+"(\d+)"', manifest_file.read_text(encoding="utf-8", errors="replace"))
        return int(m.group(1)) if m else None
    except Exception:
        return SNIPER_APPID


def resolve_slr_entrypoint(steam_root: Path | None, proton_script: str | Path) -> tuple[int | None, Path | None]:
    """Find the Steam Linux Runtime `_v2-entry-point` matching `proton_script`'s `toolmanifest.vdf`."""
    rt_appid = proton_required_runtime_appid(proton_script)
    if rt_appid is None:
        return None, None
    folder = RUNTIME_DIRS.get(rt_appid, "SteamLinuxRuntime_sniper")
    for lib in steam_libraries(steam_root):
        ep = lib / "steamapps" / "common" / folder / "_v2-entry-point"
        if ep.is_file():
            return rt_appid, ep
    return rt_appid, None


def list_installed_protons(steam_root: Path | None = None) -> list[dict[str, Any]]:
    """Discover all installed Proton builds across user/system `compatibilitytools.d` and Steam libraries."""
    roots = [steam_root.expanduser().resolve()] if steam_root else steam_roots()
    custom_bases: list[Path] = []
    for r in roots:
        custom_bases.append(r / "compatibilitytools.d")
    custom_bases.extend([
        Path("/usr/share/steam/compatibilitytools.d"),
        Path("/usr/local/share/steam/compatibilitytools.d"),
    ])

    candidate_scripts: list[Path] = []
    seen_scripts: set[Path] = set()
    for base in custom_bases:
        if base.is_dir():
            for script in sorted(base.glob("*/proton")):
                if script.is_file():
                    real = script.resolve()
                    if real not in seen_scripts:
                        seen_scripts.add(real)
                        candidate_scripts.append(script)

    for lib in steam_libraries(steam_root):
        common = lib / "steamapps" / "common"
        if common.is_dir():
            for script in sorted(common.glob("*/proton")):
                if script.is_file():
                    real = script.resolve()
                    if real not in seen_scripts:
                        seen_scripts.add(real)
                        candidate_scripts.append(script)

    out: list[dict[str, Any]] = []
    for script in candidate_scripts:
        folder = script.parent
        compat_names: list[str] = [folder.name]
        display_name = folder.name
        ct_vdf = folder / "compatibilitytool.vdf"
        if ct_vdf.is_file():
            try:
                ct_txt = ct_vdf.read_text(encoding="utf-8", errors="replace")
                for m_internal in re.finditer(r'"([^"]+)"\s*\{\s*(?://[^\n]*\n\s*)*"install_path"', ct_txt):
                    iname = m_internal.group(1).strip()
                    if iname and iname not in compat_names:
                        compat_names.append(iname)
                m_disp = re.search(r'"display_name"\s+"([^"]+)"', ct_txt)
                if m_disp:
                    display_name = m_disp.group(1).strip()
            except OSError:
                pass
        for alias in STEAM_BUILTIN_PROTON_ALIASES.get(folder.name, ()):
            if alias not in compat_names:
                compat_names.append(alias)
        rt_appid = proton_required_runtime_appid(script)
        out.append({
            "name": folder.name,
            "display_name": display_name,
            "compat_names": compat_names,
            "path": script,
            "runtime_appid": rt_appid,
        })
    return out


def resolve_proton_for_dota(
    game_dir: Path,
    *,
    proton_hint: str | None = None,
) -> tuple[Path, str, int | None, Path | None]:
    """Resolve `(proton_script, label, runtime_appid, runtime_entrypoint)` for launching Windows `dota2.exe`."""
    steam_root = game_dir.parents[2].parent if len(game_dir.parents) >= 3 else None
    protons = list_installed_protons(steam_root)

    def _match_query(q: str) -> dict[str, Any] | None:
        q_clean = q.strip()
        if not q_clean:
            return None
        q_path = Path(q_clean).expanduser()
        if q_path.is_file():
            return {"name": q_path.parent.name, "path": q_path, "runtime_appid": proton_required_runtime_appid(q_path)}
        if (q_path / "proton").is_file():
            ps = q_path / "proton"
            return {"name": q_path.name, "path": ps, "runtime_appid": proton_required_runtime_appid(ps)}
        q_low = q_clean.lower()
        for p in protons:
            if q_low in [c.lower() for c in p["compat_names"]] or q_low == p["display_name"].lower():
                return p
        for p in protons:
            if any(q_low in c.lower() for c in p["compat_names"]) or q_low in p["display_name"].lower():
                return p
        return None

    chosen: dict[str, Any] | None = None
    explicit = (proton_hint or os.environ.get("ARCADE_PROTON") or "").strip()
    if explicit:
        chosen = _match_query(explicit)
        if chosen is None:
            avail = ", ".join(p["name"] for p in protons) or "(none)"
            raise FileNotFoundError(f"Requested Proton {explicit!r} not found. Installed Proton tools: {avail}")

    if chosen is None:
        mapped = read_steam_compat_tool_for_app(steam_root, APP_ID)
        if mapped:
            chosen = _match_query(mapped)

    if chosen is None and steam_root is not None:
        cfg_info = steam_root / "steamapps" / "compatdata" / APP_ID / "config_info"
        if cfg_info.is_file():
            try:
                lines = cfg_info.read_text(encoding="utf-8", errors="replace").splitlines()
                for ln in lines[1:5]:
                    cand = Path(ln.strip())
                    for anc in (cand, *cand.parents):
                        if (anc / "proton").is_file():
                            chosen = _match_query(str(anc / "proton"))
                            break
                    if chosen is not None:
                        break
            except OSError:
                pass

    if chosen is None:
        wt_settings = Path.home() / ".local" / "share" / "dota2-workshop-tools" / ".dota2_tools" / "settings.json"
        if wt_settings.is_file():
            try:
                wt_p = json.loads(wt_settings.read_text(encoding="utf-8")).get("proton", "")
                if wt_p:
                    chosen = _match_query(str(wt_p))
            except Exception:
                pass

    if chosen is None:
        chosen = _match_query("Proton - Experimental") or (protons[0] if protons else None)

    if chosen is None:
        raise FileNotFoundError("No Proton installation found in Steam libraries or compatibilitytools.d.")

    script_path = Path(chosen["path"])
    rt_appid, rt_ep = resolve_slr_entrypoint(steam_root, script_path)
    if rt_appid is not None and rt_ep is None:
        rt_name = RUNTIME_NAMES.get(rt_appid, f"AppID {rt_appid}")
        raise FileNotFoundError(f"Proton '{chosen['name']}' requires {rt_name}, which is not installed in Steam.")
    return script_path, str(chosen["name"]), rt_appid, rt_ep


def locate_workshop_vpk(workshop_id: str, game_dir: Path | None = None, explicit: str | Path | None = None) -> Path:
    """Locate `<workshop_id>.vpk` in Steam's workshop content folders."""
    if explicit:
        src = Path(explicit).expanduser().resolve()
        if not src.is_file():
            raise FileNotFoundError(f"Explicit Workshop VPK does not exist: {src}")
        return src
    steamapps_dirs = ([game_dir.parents[2]] if game_dir and len(game_dir.parents) >= 3 else []) + [
        lib / "steamapps" for lib in steam_libraries()
    ]
    for sa in dict.fromkeys(steamapps_dirs):
        candidate = sa / "workshop" / "content" / APP_ID / str(workshop_id) / f"{workshop_id}.vpk"
        if candidate.is_file():
            return candidate.resolve()
    raise FileNotFoundError(
        f"Workshop VPK {workshop_id}.vpk not found. Subscribe to item {workshop_id} in Steam and let it download."
    )


def list_installed_workshop_items(vpk_archive_cls=None) -> list[WorkshopItem]:
    """List all non-empty downloaded Dota 2 Workshop `.vpk` maps across Steam libraries."""
    items: list[WorkshopItem] = []
    seen_ids: set[str] = set()
    for lib in steam_libraries():
        base = lib / "steamapps" / "workshop" / "content" / APP_ID
        if not base.is_dir():
            continue
        for sub in sorted(base.iterdir()):
            if not sub.is_dir() or not sub.name.isdigit() or sub.name in seen_ids:
                continue
            vpk_file = sub / f"{sub.name}.vpk"
            if not vpk_file.is_file():
                continue
            seen_ids.add(sub.name)
            maps: list[str] = []
            if vpk_archive_cls is not None:
                try:
                    maps = extract_archive_maps(vpk_archive_cls(vpk_file))
                except Exception:
                    pass
            items.append(
                WorkshopItem(
                    workshop_id=sub.name,
                    vpk_path=vpk_file,
                    size_bytes=vpk_file.stat().st_size,
                    title=read_workshop_title(vpk_file, f"Workshop {sub.name}"),
                    maps=maps,
                )
            )
    return items


def read_proc_argv(pid: int) -> list[str]:
    """Read NUL-delimited `/proc/<pid>/cmdline` argv tokens without shell/substring ambiguity."""
    try:
        raw = Path(f"/proc/{pid}/cmdline").read_bytes().rstrip(b"\x00")
    except OSError:
        return []
    return [part.decode("utf-8", errors="replace") for part in raw.split(b"\x00")] if raw else []


def argv_has_dota_binary(argv: list[str], *, include_proton: bool = True) -> bool:
    """Return True if NUL-split `argv` belongs to a native `dota2` (or Proton `dota2.exe`) process/wrapper."""
    if not argv or argv[0].replace("\\", "/").rsplit("/", 1)[-1].lower() in _NON_GAME_ARGV0:
        return False
    suffixes = ("/linuxsteamrt64/dota2", "/win64/dota2.exe") if include_proton else ("/linuxsteamrt64/dota2",)
    return any(tok.replace("\\", "/").lower().endswith(suffixes) for tok in argv)


def is_dota_running() -> bool:
    """Check whether native Linux `dota2` or Proton `dota2.exe` is currently running."""
    my_pid = os.getpid()
    return any(
        entry.name.isdigit()
        and int(entry.name) != my_pid
        and argv_has_dota_binary(read_proc_argv(int(entry.name)), include_proton=True)
        for entry in Path("/proc").iterdir()
    )


def is_steam_running() -> bool:
    res = subprocess.run(["pgrep", "-x", "steam"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return res.returncode == 0
