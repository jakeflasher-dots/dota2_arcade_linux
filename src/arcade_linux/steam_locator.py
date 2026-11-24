"""Linux Steam, native Dota 2, Workshop VPK, and process discovery."""
from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
import re
import subprocess

APP_ID = "570"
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
    """Locate Dota 2's `game/` folder (containing `dota_addons/` and `dota/`)."""
    if explicit:
        p = Path(explicit).expanduser().resolve()
        if (p / "game" / "dota_addons").is_dir():
            return p / "game"
        if (p / "dota_addons").is_dir():
            return p
        raise ValueError(f"--game-dir {p} does not contain dota_addons/")
    for lib in steam_libraries():
        game = lib / "steamapps" / "common" / "dota 2 beta" / "game"
        if (game / "dota_addons").is_dir():
            return game.resolve()
    raise FileNotFoundError("Could not find native Dota 2 installation in Steam libraries.")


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


def argv_has_dota_binary(argv: list[str], *, include_proton: bool = False) -> bool:
    """Return True if NUL-split `argv` belongs to a native `dota2` (or Proton `dota2.exe`) process/wrapper."""
    if not argv or argv[0].replace("\\", "/").rsplit("/", 1)[-1].lower() in _NON_GAME_ARGV0:
        return False
    suffixes = ("/linuxsteamrt64/dota2", "/win64/dota2.exe") if include_proton else ("/linuxsteamrt64/dota2",)
    return any(tok.replace("\\", "/").endswith(suffixes) for tok in argv)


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
