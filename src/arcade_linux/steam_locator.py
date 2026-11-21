"""Cross-platform (Linux-first) Steam, native Dota 2, Workshop VPK, and process discovery."""
from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
import re
import subprocess

APP_ID = "570"
WORKSHOP_DLC_ID = "313250"
WORKSHOP_DEPOT_ID = "381450"
SAFE_ADDON_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,63}$")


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

    # 1. KV3 `map_options = [ { map = "aghanim3" ... } ]`
    for m in re.finditer(r'\bmap\s*=\s*"([^"]+)"', text):
        add(m.group(1))

    # 2. KV3 `maps = [ "ex", "main" ]`
    for block in re.finditer(r'\bmaps\s*=\s*\[(.*?)\]', text, flags=re.DOTALL):
        for item in re.finditer(r'"([^"]+)"', block.group(1)):
            add(item.group(1))

    # 3. KV1 `"maps" "rank fun mid"` or `maps "template_map"`
    for m in re.finditer(r'(?im)^\s*"?maps"?\s+"([^"]+)"', text):
        for part in m.group(1).split():
            add(part)

    # 4. DefaultMap fallback
    for m in re.finditer(r'(?im)^\s*"?DefaultMap"?\s*(?:=|\s+)\s*"([^"]+)"', text):
        add(m.group(1))

    return seen


def steam_roots() -> list[Path]:
    """Discover Steam root directories on Linux (and Windows fallback)."""
    candidates: list[Path] = []
    if env_steam := os.environ.get("STEAM_DIR"):
        candidates.append(Path(env_steam).expanduser())
    home = Path.home()
    candidates.extend([
        home / ".local" / "share" / "Steam",
        home / ".steam" / "steam",
        home / ".steam" / "root",
        home / ".var" / "app" / "com.valvesoftware.Steam" / ".local" / "share" / "Steam",
    ])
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
                lib = Path(raw.replace("\\\\", "\\"))
                try:
                    real = lib.resolve()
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
    steamapps_dirs: list[Path] = []
    if game_dir:
        # game_dir = .../steamapps/common/dota 2 beta/game -> parents[2] is .../steamapps
        if len(game_dir.parents) >= 3:
            steamapps_dirs.append(game_dir.parents[2])
    steamapps_dirs.extend(lib / "steamapps" for lib in steam_libraries())
    seen: set[Path] = set()
    for sa in steamapps_dirs:
        if sa in seen:
            continue
        seen.add(sa)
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
            title = ""
            pub = sub / "publish_data.txt"
            if pub.is_file():
                kv = parse_vdf_kv_pairs(pub.read_text(encoding="utf-8", errors="replace"))
                title = kv.get("title", "")
            maps: list[str] = []
            if vpk_archive_cls is not None:
                try:
                    arc = vpk_archive_cls(vpk_file)
                    if "addoninfo.txt" in arc.entries:
                        info_txt = arc.read("addoninfo.txt").decode("utf-8", errors="replace")
                        maps = extract_addoninfo_maps(info_txt)
                    if not maps:
                        maps = sorted(
                            Path(e).stem for e in arc.entries if e.startswith("maps/") and e.endswith(".vpk")
                        )
                except Exception:
                    pass
            items.append(
                WorkshopItem(
                    workshop_id=sub.name,
                    vpk_path=vpk_file,
                    size_bytes=vpk_file.stat().st_size,
                    title=title or f"Workshop {sub.name}",
                    maps=maps,
                )
            )
    return items


def is_dota_running() -> bool:
    """Check whether native Linux `dota2` or Proton `dota2.exe` is currently running."""
    res = subprocess.run(
        ["pgrep", "-f", r"(linuxsteamrt64/dota2|win64/dota2\.exe)"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return res.returncode == 0


def is_steam_running() -> bool:
    res = subprocess.run(["pgrep", "-x", "steam"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return res.returncode == 0
