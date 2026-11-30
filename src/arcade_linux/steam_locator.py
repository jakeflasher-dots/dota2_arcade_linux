"""Linux Steam, native/Proton Dota 2, binary/text VDF, Workshop VPK, and process discovery."""
from __future__ import annotations

from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import struct
import subprocess
from typing import Any

APP_ID = "570"
DOTA_APPID = 570
DOTA_WINDOWS_DEPOTS: tuple[int, ...] = (373302, 373303, 381450)
RECOMMENDED_PROTON_APPID = 1493710  # Proton - Experimental
PREFERRED_PROTON_NAMES: tuple[str, ...] = (
    "proton-cachyos-slr",
    "proton-cachyos",
    "Proton - Experimental",
)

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

_DEFAULT_REPO_ROOT = Path(__file__).resolve().parents[2]
_MAIN_REPO_CACHE: dict[Path, Path] = {}


def resolve_main_repo_root(repo_root: Path | None = None) -> Path:
    """Resolve the primary git repository root via `git rev-parse --git-common-dir` for secondary worktrees."""
    base = (repo_root or _DEFAULT_REPO_ROOT).resolve()
    cached = _MAIN_REPO_CACHE.get(base)
    if cached is not None:
        return cached
    resolved = base
    try:
        res = subprocess.run(
            ["git", "-C", str(base), "rev-parse", "--git-common-dir"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if res.returncode == 0 and res.stdout.strip():
            common_dir = (base / res.stdout.strip()).resolve()
            if common_dir.is_dir():
                resolved = common_dir.parent
    except Exception:
        pass
    _MAIN_REPO_CACHE[base] = resolved
    return resolved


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


def parse_vdf_text(text: str) -> dict[str, Any]:
    """Parse hierarchical Valve KeyValues1 text (`libraryfolders.vdf`, `appmanifest_*.acf`)."""
    if text.startswith("\ufeff"):
        text = text[1:]
    toks: list[str] = []
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if c == '"':
            j = i + 1
            buf: list[str] = []
            while j < n and text[j] != '"':
                if text[j] == "\\" and j + 1 < n:
                    j += 1
                    esc = text[j]
                    buf.append({"n": "\n", "t": "\t", "r": "\r", '"': '"', "\\": "\\"}.get(esc, esc))
                else:
                    buf.append(text[j])
                j += 1
            toks.append("".join(buf))
            i = j + 1
        elif c in "{}":
            toks.append(c)
            i += 1
        elif text.startswith("//", i):
            nl = text.find("\n", i)
            i = n if nl < 0 else nl + 1
        else:
            i += 1

    def _merge_dict(dst: dict[str, Any], src: dict[str, Any]) -> dict[str, Any]:
        for k, v in src.items():
            if isinstance(v, dict) and isinstance(dst.get(k), dict):
                _merge_dict(dst[k], v)
            else:
                dst[k] = v
        return dst

    def _parse_block(k: int) -> tuple[dict[str, Any], int]:
        out: dict[str, Any] = {}
        total = len(toks)
        while k < total and toks[k] != "}":
            key = toks[k]
            if key == "{" or k + 1 >= total:
                break
            if toks[k + 1] == "{":
                sub, k = _parse_block(k + 2)
                if k < total and toks[k] == "}":
                    k += 1
                if isinstance(out.get(key), dict):
                    _merge_dict(out[key], sub)
                else:
                    out[key] = sub
            else:
                out[key] = toks[k + 1]
                k += 2
        return out, k

    return _parse_block(0)[0]


def read_steam_appinfo(steam_root: Path, app_ids: set[int] | None = None) -> dict[int, dict[str, Any]]:
    """Parse `{appid: KeyValues}` from Steam's binary `appcache/appinfo.vdf` (v28 inline or v29+ string table).

    Adapted from `leamare/dota2-tools-linux` (MIT) and hardened for Binary KV1 value types `0..11`,
    explicit magic validation (`0x07564428` / `0x07564429+`), dynamic entry header verification, and early exit.
    """
    vdf_path = Path(steam_root) / "appcache" / "appinfo.vdf"
    if not vdf_path.is_file():
        raise FileNotFoundError(f"Steam appinfo cache not found: {vdf_path}")
    b = vdf_path.read_bytes()
    if len(b) < 16:
        raise ValueError(f"Truncated Steam appinfo.vdf ({len(b)} bytes): {vdf_path}")

    magic, _universe = struct.unpack_from("<II", b, 0)
    if (magic & 0xFFFFFF00) != 0x07564400:
        raise ValueError(f"Invalid appinfo.vdf magic 0x{magic:08x} in {vdf_path}")
    ver = magic & 0xFF
    if ver < 0x28:
        raise ValueError(f"Unsupported legacy appinfo.vdf version 0x{ver:02x} in {vdf_path}")

    has_string_table = ver >= 0x29
    strings: list[str] = []
    if has_string_table:
        (stoff,) = struct.unpack_from("<q", b, 8)
        if stoff < 16 or stoff + 4 > len(b):
            raise ValueError(f"Invalid appinfo.vdf v{ver:02x} string table offset {stoff}")
        (count,) = struct.unpack_from("<I", b, stoff)
        p = stoff + 4
        for _ in range(count):
            e = b.index(b"\x00", p)
            strings.append(b[p:e].decode("utf-8", "replace"))
            p = e + 1
        pos, end = 16, stoff
    else:
        pos, end = 8, len(b)

    def _read_kv(p: int) -> tuple[dict[str, Any], int]:
        d: dict[str, Any] = {}
        while True:
            t = b[p]
            p += 1
            if t in (8, 11):
                return d, p
            if has_string_table:
                idx = struct.unpack_from("<I", b, p)[0]
                k = strings[idx]
                p += 4
            else:
                e = b.index(b"\x00", p)
                k = b[p:e].decode("utf-8", "replace")
                p = e + 1
            if t == 0:
                v, p = _read_kv(p)
            elif t == 1:
                e = b.index(b"\x00", p)
                v = b[p:e].decode("utf-8", "replace")
                p = e + 1
            elif t == 2:
                v = struct.unpack_from("<i", b, p)[0]
                p += 4
            elif t == 3:
                v = struct.unpack_from("<f", b, p)[0]
                p += 4
            elif t in (4, 6):
                v = struct.unpack_from("<I", b, p)[0]
                p += 4
            elif t == 5:
                e = p
                while e + 1 < len(b) and b[e : e + 2] != b"\x00\x00":
                    e += 2
                v = b[p:e].decode("utf-16-le", "replace")
                p = e + 2
            elif t == 7:
                v = struct.unpack_from("<Q", b, p)[0]
                p += 8
            elif t == 9:
                v = struct.unpack_from("<h", b, p)[0]
                p += 2
            elif t == 10:
                v = struct.unpack_from("<q", b, p)[0]
                p += 8
            else:
                raise ValueError(f"appinfo.vdf: unknown binary KV type {t} at byte {p - 1}")
            d[k] = v

    # Entry header after `<II` (appid, size) is 60 bytes in v28/v29:
    # infostate(4) + last_updated(4) + access_token(8) + sha1_txt(20) + change_number(4) + sha1_bin(20).
    out: dict[int, dict[str, Any]] = {}
    while pos + 8 <= end:
        appid, size = struct.unpack_from("<II", b, pos)
        if appid == 0:
            break
        entry_end = pos + 8 + size
        if app_ids is None or appid in app_ids:
            kv_start = pos + 68
            if kv_start < entry_end and b[kv_start] != 0 and ver > 0x29:
                # Future-proof guard if Valve appends fields to the per-app header in v30+:
                for probe in range(pos + 68, min(entry_end, pos + 116), 4):
                    if b[probe] == 0:
                        kv_start = probe
                        break
            parsed_root, _ = _read_kv(kv_start)
            out[appid] = parsed_root.get("appinfo", parsed_root)
            if app_ids is not None and len(out) >= len(app_ids):
                break
        pos = entry_end
    return out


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
    """Extract playable map names from a Workshop `VpkArchive` (`addoninfo.txt` or `maps/*.vpk` fallback)."""
    entries = getattr(archive, "entries", archive)
    if "addoninfo.txt" in entries:
        raw = archive.read("addoninfo.txt") if hasattr(archive, "read") else archive["addoninfo.txt"].read()
        if maps := extract_addoninfo_maps(raw.decode("utf-8", errors="replace")):
            return maps
    return sorted(Path(e).stem for e in entries if e.startswith("maps/") and e.endswith(".vpk"))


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


def _resolve_steam_client_root(preferred: Path | None = None) -> Path:
    """Locate the primary Steam client root containing `appcache/appinfo.vdf`."""
    if preferred is not None:
        cand = Path(preferred).expanduser().resolve()
        if (cand / "appcache" / "appinfo.vdf").is_file():
            return cand
    for root in steam_roots():
        if (root / "appcache" / "appinfo.vdf").is_file():
            return root
    if preferred is not None:
        return Path(preferred).expanduser().resolve()
    roots = steam_roots()
    if roots:
        return roots[0]
    return Path.home() / ".local" / "share" / "Steam"


def locate_dota_appmanifest(
    steam_root: Path | None = None,
    explicit_dota_dir: str | Path | None = None,
) -> tuple[Path, dict[str, Any], Path]:
    """Locate Dota 2's install root (`.../dota 2 beta`), parsed `AppState` manifest, and Steam client root."""
    resolved_steam = _resolve_steam_client_root(steam_root)
    explicit_str = str(explicit_dota_dir or "").strip()
    if explicit_str:
        exp = Path(explicit_str).expanduser().resolve()
        if exp.name == "game" and (exp / "dota").is_dir():
            exp = exp.parent
        for anc in (exp.parent, *exp.parents):
            acf = anc / f"appmanifest_{DOTA_APPID}.acf"
            if acf.is_file():
                man = parse_vdf_text(acf.read_text(encoding="utf-8", errors="replace")).get("AppState", {})
                return exp, man, resolved_steam

    for lib in steam_libraries(steam_root):
        apps = lib / "steamapps"
        acf = apps / f"appmanifest_{DOTA_APPID}.acf"
        if not acf.is_file():
            continue
        man = parse_vdf_text(acf.read_text(encoding="utf-8", errors="replace")).get("AppState", {})
        installdir = man.get("installdir", "dota 2 beta")
        dota_root = Path(explicit_str).expanduser().resolve() if explicit_str else (apps / "common" / installdir).resolve()
        return dota_root, man, resolved_steam

    raise FileNotFoundError("Dota 2 (AppID 570) is not installed in any Steam library.")


def resolve_dota_target_manifests(
    steam_root: Path | None = None,
    explicit_dota_dir: str | Path | None = None,
) -> dict[str, Any]:
    """Resolve Dota 2's installed build, active branch, locally installed depots, and target Windows depot manifests."""
    dota_root, man, resolved_steam = locate_dota_appmanifest(steam_root, explicit_dota_dir)
    uc = man.get("UserConfig", {})
    mc = man.get("MountedConfig", {})
    branch = (
        (uc.get("BetaKey") if isinstance(uc, dict) else None)
        or (uc.get("betakey") if isinstance(uc, dict) else None)
        or (mc.get("BetaKey") if isinstance(mc, dict) else None)
        or "public"
    )
    app_data = read_steam_appinfo(resolved_steam, {DOTA_APPID}).get(DOTA_APPID, {})
    depots = app_data.get("depots", {})
    branches = depots.get("branches", {}) if isinstance(depots, dict) else {}
    branch_info = branches.get(branch, {}) if isinstance(branches, dict) else {}
    current_buildid = str(branch_info.get("buildid", "")) if isinstance(branch_info, dict) else ""

    manifests: dict[str, str] = {}
    for d in DOTA_WINDOWS_DEPOTS:
        d_entry = depots.get(str(d), {}) if isinstance(depots, dict) else {}
        m_map = d_entry.get("manifests", {}) if isinstance(d_entry, dict) else {}
        gid = m_map.get(branch) or m_map.get("public")
        if gid is None:
            raise KeyError(f"Missing manifest for Dota 2 depot {d} (branch={branch!r}) in {resolved_steam}/appcache/appinfo.vdf")
        manifests[str(d)] = str(gid["gid"] if isinstance(gid, dict) else gid)

    installed_depots: dict[str, str] = {}
    raw_inst = man.get("InstalledDepots", {})
    if isinstance(raw_inst, dict):
        for dep_id, dep_info in raw_inst.items():
            if isinstance(dep_info, dict) and "manifest" in dep_info:
                installed_depots[str(dep_id)] = str(dep_info["manifest"])

    try:
        state_flags_int = int(str(man.get("StateFlags", "0")).strip() or "0")
    except ValueError:
        state_flags_int = 0

    return {
        "native": str(dota_root),
        "dota_root": str(dota_root),
        "steam_root": str(resolved_steam),
        "buildid": str(man.get("buildid", "")),
        "branch": branch,
        "current": current_buildid,
        "state_flags": state_flags_int,
        "installed": (state_flags_int & 4) != 0,
        "installed_depots": installed_depots,
        "manifests": manifests,
    }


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


def _read_proton_version(folder: Path) -> str:
    try:
        parts = (folder / "version").read_text(encoding="utf-8", errors="replace").split()
        return parts[-1] if parts else ""
    except OSError:
        return ""


def list_installed_protons(steam_root: Path | None = None) -> list[dict[str, Any]]:
    """Discover all installed Proton builds across user/system `compatibilitytools.d` and Steam libraries."""
    roots = [steam_root.expanduser().resolve()] if steam_root else steam_roots()
    user_custom_dirs: set[Path] = set()
    custom_bases: list[Path] = []
    for r in roots:
        udir = (r / "compatibilitytools.d").resolve()
        user_custom_dirs.add(udir)
        custom_bases.append(r / "compatibilitytools.d")
    custom_bases.extend([
        Path("/usr/share/steam/compatibilitytools.d"),
        Path("/usr/local/share/steam/compatibilitytools.d"),
    ])

    # Tuple: `(script_path, appid, is_user_custom)`
    candidates: list[tuple[Path, int | None, bool]] = []
    seen_scripts: set[Path] = set()
    for base in custom_bases:
        if base.is_dir():
            is_user_custom = base.resolve() in user_custom_dirs
            for script in sorted(base.glob("*/proton")):
                if script.is_file():
                    real = script.resolve()
                    if real not in seen_scripts:
                        seen_scripts.add(real)
                        candidates.append((script, None, is_user_custom))

    for lib in steam_libraries(steam_root):
        apps = lib / "steamapps"
        common = apps / "common"
        if not common.is_dir():
            continue
        installdir_to_appid: dict[str, int] = {}
        for acf in apps.glob("appmanifest_*.acf"):
            try:
                st = parse_vdf_text(acf.read_text(encoding="utf-8", errors="replace")).get("AppState", {})
                if "installdir" in st and "appid" in st:
                    installdir_to_appid[str(st["installdir"])] = int(st["appid"])
            except (OSError, ValueError, TypeError):
                continue
        for script in sorted(common.glob("*/proton")):
            if script.is_file():
                real = script.resolve()
                if real not in seen_scripts:
                    seen_scripts.add(real)
                    candidates.append((script, installdir_to_appid.get(script.parent.name), False))

    out: list[dict[str, Any]] = []
    for script, appid, is_user_custom in candidates:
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
            "version": _read_proton_version(folder),
            "appid": appid,
            "custom": is_user_custom,
            "runtime_appid": rt_appid,
        })
    return out


def steam_install_app(appid: int) -> None:
    """Ask the running Steam client to install a tool/app (`steam://install/<appid>`)."""
    subprocess.Popen(
        ["xdg-open", f"steam://install/{int(appid)}"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def select_preferred_proton(protons: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Select preferred installed Proton (`proton-cachyos-slr`/`proton-cachyos` first, else `Proton - Experimental`)."""
    for pref in PREFERRED_PROTON_NAMES:
        pref_low = pref.lower()
        for p in protons:
            names_low = [
                str(p.get("name", "")).lower(),
                str(p.get("display_name", "")).lower(),
                *(str(c).lower() for c in p.get("compat_names", ())),
            ]
            if pref_low in names_low or any(pref_low in n for n in names_low):
                return p
    return protons[0] if protons else None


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
        chosen = select_preferred_proton(protons)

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
    if vpk_archive_cls is None:
        try:
            from .vpk_reader import VpkArchive

            vpk_archive_cls = VpkArchive
        except Exception:
            vpk_archive_cls = None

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
