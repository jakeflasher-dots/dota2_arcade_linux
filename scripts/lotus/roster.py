"""Generate the picker, display NPCs and lightweight encounter layer independently of Hammer."""
from __future__ import annotations

from dataclasses import dataclass, replace
import json
from pathlib import Path
import subprocess
import sys
import tomllib

from arcade_linux.lotus_appearance import _idle
from arcade_linux.steam_locator import locate_native_game_dir
from arcade_linux.vpk_reader import open_vpk
from arcade_linux.workshop import _stat_stamp
from codegen_common import write_text_if_changed


ADDON = Path(__file__).resolve().parents[2]
ROOT = ADDON.parents[1]
CACHE = ROOT / ".cache/lotus_ascent"
SCRIPTS = ADDON / "scripts"
SRC = ADDON / "src/vscripts"
DATA = ADDON / "data"
GAME = ADDON / "game"
PAK = locate_native_game_dir() / "dota/pak01_dir.vpk"


def gameplay() -> list[dict]:
    """Compile the local fork once per gameplay edit. A route or costume edit is cheaper."""
    entry = SCRIPTS / "gen_lotus_kv.py"
    paths = [entry, SCRIPTS / "lotus/guide.py", SCRIPTS / "codegen_common.py", SCRIPTS / "patch_unit_hitboxes.py", PAK,
             ROOT / "src/arcade_linux/vpk_loadout_lib.py", ROOT / "src/arcade_linux/lotus_appearance.py",
             ADDON / "content/particles/outworld_tavern", SRC / "items", SRC / "units/abilities",
             SRC / "modifiers", SRC / "addon_game_mode.ts", SRC / "addon_game_mode_client.ts"]
    for folder in ("tavern", "roster", "encounters"):
        paths.extend((SCRIPTS / folder).rglob("*.py"))
    for folder in ("balance", "items", "encounters", "ai", "units", "omg", "ui"):
        paths.extend(p for p in (DATA / folder).rglob("*") if p.is_file() and p.name not in
                     {"visits.toml", "appearances.json", "roster.json", "courier_previews.json",
                      "encounter.kv.in", "hud_fontsizes.kv", "symbols.toml"})
    digest = _stat_stamp(paths)
    stamp = CACHE / "gameplay.json"
    manifest = CACHE / "commanders.json"
    previous = json.loads(stamp.read_text()) if stamp.exists() else {}
    if previous.get("source") != digest or not all((ROOT / p).is_file() for p in previous.get("outputs", [])):
        if subprocess.run([sys.executable, str(entry)], cwd=ROOT).returncode:
            raise ValueError("Could not compile Commander data. See the generator error above.")
        outputs = [manifest, CACHE / "ability_tokens.kv", GAME / "scripts/shops.txt",
                   ADDON / "src/panorama/generated/equipment.ts", ADDON / "src/panorama/generated/picker_icons.ts"]
        for folder, pattern in [(GAME / "scripts/npc", "*.txt"), (GAME / "scripts/npc/units", "*.kv"),
                                (GAME / "scripts/vscripts/units/data", "*_specs.lua"),
                                (SRC / "units/data", "*_specs.d.ts"), (SRC / "data", "*_generated.ts"),
                                (SRC / "shared", "*_generated.ts"), (GAME / "models/ot_hitbox_units", "*.vmdl_c")]:
            outputs.extend(p for p in folder.glob(pattern) if not p.name.startswith("lotus_") and
                           p.name not in {"npc_lotus.kv", "climbers_generated.ts", "outfits_generated.ts", "route_generated.ts"})
        write_text_if_changed(stamp, json.dumps(dict(source=digest, outputs=sorted(str(p.relative_to(ROOT)) for p in outputs))))
    return json.loads(manifest.read_text())


@dataclass(frozen=True)
class PlacedStop:
    """Route stop with orthogonal encounter kind and Mega flag (post-VMAP build)."""
    id: str
    row: int
    lane: int
    region: int
    kind: str
    mega: bool
    x: int
    y: int
    z: int
    to: list[int]
    radius: int
    bow: int
    facing: int
    scale: float
    crossing: str


def _place(stop, kind: str, mega: bool = False) -> PlacedStop:
    return PlacedStop(
        id=stop.id, row=stop.row, lane=stop.lane, region=stop.region,
        kind=kind, mega=mega, x=stop.x, y=stop.y, z=stop.z, to=stop.to,
        radius=stop.radius, bow=stop.bow, facing=stop.facing,
        scale=stop.scale, crossing=stop.crossing,
    )


def encounters(catalog: dict, figures: dict) -> dict:
    """Keep the original baked inlays and actors, including all dormant residency maps."""
    visits = tomllib.loads((DATA / "encounters/visits.toml").read_text())
    required = {
        ("S", False), ("C", False), ("C", True), ("N", False), ("N", True),
        ("H", False), ("E", False), ("B", False), ("M", False),
    }
    for name, (settings, stops) in catalog.items():
        rows = visits[name]
        if len(rows) != settings["encounters"] - 2:
            raise ValueError(f"{name} requires one visit group per ordinary tier")
        parsed = []
        for i, group in enumerate(rows, 1):
            tokens = group.split() if isinstance(group, str) else []
            if (len(tokens) != 3 or tokens[0] not in ("C", "C+")
                    or tokens[1] != "H" or tokens[2] not in ("E", "N", "N+")):
                raise ValueError(
                    f"{name} tier {i} needs one each of C/C+, H and E/N/N+. Mirror is reserved for the throne."
                )
            parsed.append(tuple((t.rstrip("+"), t.endswith("+")) for t in tokens))
        sites = [
            _place(p, *parsed[p.row - 1]["CHE".index(p.kind)]) if p.kind in "CHE" else _place(p, p.kind, False)
            for p in stops
        ]
        # T stays the surveyed throne location. Only the live catalog assigns
        # its opponent, outside the pool of baked actors that ends at B.
        boss, throne = sites[-2:]
        if (boss.kind != "B" or boss.to != [len(sites) - 1] or throne.id != "T" or throne.to
                or throne.row != boss.row + 1 or throne.row != settings["encounters"]):
            raise ValueError(f"{name} must end with the Act Boss leading directly to the throne")
        sites[-1] = replace(throne, kind="M", mega=False)
        if sum(p.kind == "M" for p in sites) != 1 or {(p.kind, p.mega) for p in sites} != required:
            raise ValueError(f"{name} must show every encounter type plus both Mega Creep and Mega Neutral")
        catalog[name] = settings, sites
    chest = figures["C"]["cleared"]
    with open_vpk(PAK) as pak:
        for uid in ("C", "L", "N", "NM"):
            spec = dict(visits["figures"][uid])
            if not (0 < spec["scale"] <= 2 and -180 <= spec["yaw"] <= 180 and -8 <= spec["lift"] <= 64):
                raise ValueError(f"Invalid presentation for {uid}")
            spec["idle"] = _idle(pak, spec["model"], set())
            figures[uid] = {"live": spec, "cleared": chest}
    return visits


def picker(records: list[dict], initial: str, changes: dict, unit_kv: str, units: list[str]) -> None:
    ui = ADDON / "src/panorama"
    layout = (ui / "commander_select.xml.in").read_text()
    tile = (ui / "picker/tile.xml.in").read_text()
    heroes = set()
    groups = {attr: [] for attr in ("STR", "AGI", "INT", "ALL")}
    choices, outfits = [], {}
    for cm in sorted(records, key=lambda x: x["name"].casefold()):
        uid, npc, attr = cm["uid"], cm["heroNpc"], cm["primaryAttr"]
        if (not uid.startswith("CM") or uid in outfits or attr not in groups
                or not npc.startswith("npc_dota_hero_") or npc in heroes):
            raise ValueError(f"Invalid or duplicate Commander {uid} ({npc}, {attr})")
        heroes.add(npc)
        override = changes.get(uid)
        live = override["live"] if override else cm
        choices.append(dict(uid=uid, heroNpc=npc, primaryAttr=attr, name=cm["name"],
                            skills=cm["birthAbilities"], ranged=not cm["isMelee"]))
        outfits[uid] = dict(heroNpc=npc, model=live["model"], scale=live["scale"], idle=live["idle"],
                            custom=bool(override))
        units.append(unit_kv.replace("@NPC@", "npc_lotus_" + uid.lower()).replace("@MODEL@", live["model"])
                     .replace("@SCALE@", str(min(live["scale"], 1))))
        groups[attr].append(tile.replace("@uid@", uid).replace("@heroNpc@", npc))
    if initial not in outfits:
        raise ValueError(f"Unknown initial Commander {initial}")
    for attr, tiles in groups.items():
        capacity = 36 if attr in ("STR", "AGI") else 24
        if len(tiles) > capacity or layout.count(f"<!-- {attr} -->") != 1:
            raise ValueError(f"Commander picker cannot fit {len(tiles)} {attr} tiles")
        layout = layout.replace(f"<!-- {attr} -->", "".join(tiles))
    write_text_if_changed(ADDON / "content/panorama/layout/custom_game/commander_select.xml", layout)
    write_text_if_changed(SRC / "shared/climbers_generated.ts",
                          f'export const INITIAL_CM = "{initial}";\n'
                          f'export const COMMANDERS: readonly Climber[] = {json.dumps(choices, ensure_ascii=False)};\n')
    write_text_if_changed(SRC / "data/outfits_generated.ts",
                          'interface Outfit { heroNpc: string; model: string; scale: number; idle: string; custom: boolean }\n'
                          f'export const OUTFITS: Record<string, Outfit> = {json.dumps(outfits)};\n')


def english() -> None:
    template = (DATA / "ui/english.kv.in").read_text()
    abilities = (CACHE / "ability_tokens.kv").read_text()
    if template.count("// ability names") != 1:
        raise ValueError("Missing ability token slot in english.kv.in")
    write_text_if_changed(GAME / "resource/addon_english.txt", template.replace("// ability names", abilities))
