#!/usr/bin/env python3
"""Compile four surveys, their charts and the four-act caravan."""
from __future__ import annotations

import argparse
from copy import deepcopy
from dataclasses import asdict, dataclass
import hashlib
import json
from itertools import chain
from pathlib import Path
import sys
import tomllib

ADDON = Path(__file__).resolve().parents[1]
MAPGEN = ADDON.parents[1] / "src/arcade_linux/mapgen"
sys.path.insert(0, str(ADDON / "tools"))
sys.path.insert(0, str(ADDON.parents[1] / "src"))

from chart import chart
from route_graph import read_graph
from watershed import FLOW_EXTENT
from arcade_linux.mapgen.hud_typography import parse_hud_fontsizes_kv
from arcade_linux.mapgen.home_sanctuary_vmap import write_text_if_changed
from arcade_linux.mapgen.dmx_v9_codec import write_bytes_if_changed
from gardens import THRONE_OFFSET, THRONE_SCALE
from landscape import build_landscape, FLOOR, MAP
from stonework import RADIUS, BOSS_RADIUS, SEAT, flight

MOUNTAINS = {MAP: "route", "lotus_infernal": "infernal", "lotus_astral": "astral", "lotus_abyss": "abyss"}
REGIONS = {"start": 1, "ferry": 1, "pine": 2, "maple": 3, "frost": 4, "summit": 4}


@dataclass(frozen=True)
class Stop:
    id: str
    row: int
    lane: int
    region: int
    kind: str
    x: int
    y: int
    z: int
    to: list[int]
    radius: int
    bow: int
    facing: int
    scale: float
    crossing: str


@dataclass(frozen=True)
class Terrace:
    """Independent survey datum for rock, water and planting, even between two stops."""
    row: int
    region: int
    kind: str
    x: int
    y: int
    z: int
    radius: int
    crossing: str
    west: tuple[int, ...]
    east: tuple[int, ...]
    spill: tuple[int, ...]


def integer(data: dict, key: str, low: int, high: int, where: str = "route") -> int:
    value = data.get(key)
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{where} {key} must be an integer in {low}..{high}, got {value!r}")
    return value


def vector(values, ranges, where):
    if not isinstance(values, list) or len(values) != len(ranges):
        raise ValueError(f"{where} needs {len(ranges)} world-unit coordinates")
    for n, (low, high) in zip(values, ranges):
        if type(n) is not int or not low <= n <= high:
            raise ValueError(f"{where} coordinate {n!r} must be an integer in {low}..{high}")
    return tuple(values)


def read_route(survey) -> tuple[list[Stop], list[Terrace], dict[str, int]]:
    data = tomllib.loads((ADDON / f"data/{survey}.toml").read_text(encoding="utf-8"))
    name = data.get("graph")
    if not isinstance(name, str) or not name.replace("-", "").replace("_", "").isalnum():
        raise ValueError("graph must be the name of a local topology")
    path = ADDON / "data/topology" / f"{name}.json"
    if not path.is_file():
        raise ValueError(f"No route topology at {path}")
    graph = read_graph(path)
    if graph.key != name:
        raise ValueError(f"Expected graph {name}, found {graph.key}")
    rows = data.get("terrace")
    if not isinstance(rows, list) or len(rows) != len(graph.rows):
        raise ValueError(f"{graph.key} needs exactly one terrace for each of its {len(graph.rows)} tiers")
    seed = data.get("encounter_seed")
    if not isinstance(seed, str) or not seed:
        raise ValueError("encounter_seed needs a nonempty string")
    kinds = graph.labels(seed)
    growth = integer(data, "model_growth_pct", 0, 40) / 100
    ids = {k: i for i, k in enumerate(chain.from_iterable(graph.rows))}
    stops, terraces = [], []
    for i, (row, keys, section) in enumerate(zip(rows, graph.rows, graph.regions, strict=True)):
        where = f"terrace {i} ({section})"
        if section not in REGIONS or not isinstance(row, dict):
            raise ValueError(f"Unknown or malformed {where}")
        region = REGIONS[section]
        y = integer(row, "y", -FLOW_EXTENT+128, FLOW_EXTENT-128, where)
        z = integer(row, "z", FLOOR, 8704, where)
        if i and (not 520 <= y-terraces[-1].y <= 740 or z <= terraces[-1].z):
            raise ValueError(f"{where} must climb 520..740 units north of the previous terrace")
        crossing = row.get("crossing")
        if crossing not in ("cut", "timber", "viaduct"):
            raise ValueError(f"{where} needs cut, timber or viaduct")
        sites = row.get("sites")
        if not isinstance(sites, dict) or set(sites) != set(keys):
            raise ValueError(f"{where} needs coordinates for exactly {keys}")
        decks = row.get("decks", keys)
        if not isinstance(decks, list) or not decks or any(k not in keys for k in decks):
            raise ValueError(f"{where} decks must name sites on this terrace")
        first = keys.index(decks[0])
        if keys[first:first+len(decks)] != decks or crossing == "cut" and "decks" in row:
            raise ValueError(f"{where} decks must name one west-to-east group on a bridge terrace")
        banks = [vector(row.get(side), ((240, 720), (130, 365), (300, 1120)), f"{where} {side}")
                 for side in ("west", "east")]
        radius = BOSS_RADIUS if keys == ["B"] else RADIUS
        for lane, k in enumerate(keys):
            x, dy, dz, bow = vector(sites[k], ((-1632, 1632), (-48, 48), (0, 160), (-64, 64)), k)
            if k in ("S", "B", "T") and (x or dy or dz):
                raise ValueError(f"{k} needs a centred landing")
            if lane and x - stops[-1].x < 414:
                raise ValueError(f"{k} needs at least 414 units east of the previous basin")
            facing = round(18 - lane * 36 / (len(keys)-1)) if len(keys) > 1 else 0
            scale = round(1 + growth * (i-1) / max(1, len(rows)-4), 4) if k in kinds else 1.0
            stops.append(Stop(k, i, lane, region, kinds.get(k, k), x, y+dy, z+dz,
                              [ids[dst] for dst in graph.edges[k]], radius, bow, facing, scale, crossing if k in decks else "cut"))
        mid = len(keys)//2
        axis = (sites[keys[mid]][0] + sites[keys[-1-mid]][0])//2
        spill = ()
        if i+1 < len(rows):
            spill = vector(row.get("spill"), ((y+220, y+610), (60, 160)), f"{where} spill")
            lip, run = spill
            next_y = integer(rows[i+1], "y", -FLOW_EXTENT+128, FLOW_EXTENT-128, f"terrace {i+1}")
            if lip-run < y+160 or lip > next_y-120:
                raise ValueError(f"{where} waterfall encroaches on a landing")
        elif "spill" in row or crossing != "cut":
            raise ValueError("The throne has no outgoing spillway or bridge")
        terraces.append(Terrace(i, region, keys[0] if keys[0] in ("S","B","T") else "ridge",
                                axis, y, z, radius, crossing, *banks, spill))
    if stops[0].z != FLOOR:
        raise ValueError(f"The ferry starts at {FLOOR}")
    for p in stops:
        for index in p.to:
            q = stops[index]
            foot, lip = flight(p, q)
            if not 0 < q.z-p.z <= 512 or lip-foot < 140:
                raise ValueError(f"{p.id} → {q.id} needs 1..512 units of rise and room for the trail")
    # These four flanking paths should read as such in world space too.
    review = tomllib.loads((ADDON / "data/topology/review.toml").read_text())
    for line in (review["traversals"] if name == "switchback24" else ()):
        if len(line) < 2 or any(k not in ids for k in line):
            raise ValueError(f"Unknown or incomplete traverse {line}")
        route = [stops[ids[k]] for k in line]
        for p, q in zip(route, route[1:]):
            if ids[q.id] not in p.to or (q.x-p.x)*(route[-1].x-route[0].x) <= 0:
                raise ValueError(f"The traverse {line} needs uninterrupted lateral movement at {p.id}")
    settings = {"stride": round((stops[-1].y - stops[0].y) / (len(rows)-1)),
                "seat": SEAT, "encounters": len(rows)-1, "throneOffset": THRONE_OFFSET,
                "throneRadius": round(590 * THRONE_SCALE), "throneHeight": round(916 * THRONE_SCALE)}
    return stops, terraces, settings


def read_figures() -> dict:
    figures = tomllib.loads((ADDON / "data/figures.toml").read_text(encoding="utf-8"))
    if set(figures) != set("CHEB"):
        raise ValueError("figures.toml needs one model pair for each of C, H, E and B")
    for kind, pair in figures.items():
        if not isinstance(pair, dict) or set(pair) != {"live", "cleared"}:
            raise ValueError(f"figures.toml {kind} must define live and cleared models")
        for state in ("live", "cleared"):
            spec = pair[state]
            where = f"figures.toml {kind}.{state}"
            if not isinstance(spec, dict):
                raise ValueError(f"{where} must be a table")
            if not isinstance(spec.get("model"), str) or not spec["model"].endswith(".vmdl"):
                raise ValueError(f"{where} needs a .vmdl model")
            if not isinstance(spec.get("idle"), str) or (state == "live" and not spec["idle"]):
                raise ValueError(f"{where} needs an idle sequence, blank only for a static marker")
            if type(spec.get("scale")) not in (int, float) or not 0 < spec["scale"] <= 2:
                raise ValueError(f"{where} scale must be greater than zero and at most 2")
            if type(spec.get("lift")) not in (int, float) or not -8 <= spec["lift"] <= 64:
                raise ValueError(f"{where} lift must be in -8..64")
            integer(spec, "yaw", -180, 180, where)
    return figures


def residency(catalog) -> dict:
    config = tomllib.loads((ADDON / "data/residency.toml").read_text())
    order = config.get("campaign")
    if not isinstance(order,list) or not all(isinstance(k,str) for k in order) or sorted(order) != sorted(catalog):
        raise ValueError(f"campaign must contain every mountain exactly once from {list(MOUNTAINS)}")
    # Keep route coordinates and the flow map independent of play order.
    # A 7,936-unit corridor leaves a margin inside the engine's ±16,384 grid.
    positions = {MAP:-3968, "lotus_infernal":-11904, "lotus_astral":3968, "lotus_abyss":11904}
    if max(catalog, key=lambda k: len(catalog[k][1])) != MAP:
        raise ValueError("the shared cast must fit on the Natural mountain")
    config["center"] = MAP
    config["stages"] = [{"map": k,"x": positions[k]} for k in order]
    integer(config, "keep_through_tier", 2, 24, "residency")
    return config


def unit_sources(figures: dict, template: str, initial: str, commanders: list[dict], previews: dict) -> tuple[dict, str, dict]:
    """Keep Hammer's baked previews stable. Resolve appearances for both runtime views."""
    data = ADDON / "data/units"
    roster = json.loads((data / "roster.json").read_text())
    if set(roster) != {"M", *figures} or any(not rec.get("name") for rec in roster.values()):
        raise ValueError("roster.json needs one named entry per encounter type")
    saved = data / "appearances.json"
    from arcade_linux.lotus_appearance import resolve_appearances
    edits = json.loads(saved.read_text()) if saved.is_file() else {}
    if not isinstance(edits, dict):
        raise ValueError("appearances.json must be keyed by unit UID")
    courier = edits.setdefault("E", {"kind": "courier", "item_def": roster["E"]["item_def"]})
    changes = resolve_appearances(ADDON, edits)
    roster["E"]["item_def"] = courier["item_def"]
    preview = previews.get(str(courier["item_def"]), {"event": "Courier", "rewards": []})
    # Story copy is client-only. The selected figure needs just two symbol keys.
    roster["E"].update(event=preview["event"], rewards=preview["rewards"])
    for key, entry in [*previews.items(), *roster.items()]:
        rewards = entry.get("rewards", [])
        if not isinstance(rewards, list) or len(rewards) > 4 or len(rewards) != len(set(rewards)):
            raise ValueError(f"{key} needs up to four distinct preview rewards")
        if "event" in entry and (("XP" in rewards) != (entry["event"] == "XP")):
            raise ValueError(f"{key} only the dedicated XP courier can award XP")

    npc_dir = ADDON / "game/scripts/npc"
    unit_kv = (data / "encounter.kv.in").read_text()
    units = ['"DOTAUnits"', '{']
    from lotus.roster import picker
    picker(commanders, initial, changes, unit_kv, units)
    result = deepcopy(figures)
    for uid, rec in roster.items():
        if uid == "M":
            continue  # A Mirror uses the selected CM's fitted scene and persistent UID.
        custom = changes.get(uid)
        rec["custom"] = bool(custom)
        if custom:
            rec["name"] = custom["name"]
        scene_unit = "npc_lotus_" + uid.lower()
        if custom:
            result[uid].update({k: custom[k] for k in ("live", "cleared") if k in custom})
        spec = result[uid]["live"]
        if uid == "E":
            continue  # Couriers have neither a versus scene nor a gameplay NPC.
        # These KV keys exist only for the loadout camera. All mountain figures
        # stay non-selectable props, including custom outfits.
        scale = min(1, spec["scale"]) if custom else (0.57 if uid == "B" else 0.8 if uid == "NM" else 1)
        units.append(unit_kv.replace("@NPC@", scene_unit).replace("@MODEL@", spec["model"])
                     .replace("@SCALE@", str(scale)))
        template = template.replace("@scene" + uid + "@", scene_unit)
    if "@scene" in template:
        raise ValueError("Unresolved @scene placeholder in lotus.xml.in")
    write_text_if_changed(npc_dir / "units/npc_lotus.kv", "\n".join(units + ["}", ""]))
    return result, template, roster


def write_sources(catalog: dict, figures: dict, config: dict) -> None:
    from lotus.events import event_index
    from lotus.roster import encounters, english, gameplay
    from lotus.symbols import book_columns, legend

    # Verify authored marble material and textures owned by this addon.
    marble = ADDON / "content/materials/ot_sanctuary"
    for name in ("ot_inlay_stone.vmat", "ot_matte_marble_podium_color.png",
                 "ot_matte_marble_podium_normal.png", "ot_matte_marble_podium_ao.png"):
        if not (marble / name).is_file():
            raise FileNotFoundError(f"Missing Lotus marble asset: {marble / name}")
    template = (ADDON / "src/panorama/lotus.xml.in").read_text(encoding="utf-8")
    cards = [
        f'<Button id="Ref{i}" class="Ref" acceptsfocus="false" hittestchildren="false">'
        f'<DOTAItemImage id="RefIcon{i}" /><Panel id="RefRelic{i}" class="RelicArt" />'
        f'<Label id="RefTitle{i}" /></Button>'
        for i in range(12)]
    # Read across each pair. The last page fills both sides from the top.
    template = template.replace("<!-- reference items -->", book_columns(cards[::2], cards[1::2]))
    commanders = gameplay()
    visits = encounters(catalog, figures)
    visitors = json.loads((ADDON / "data/units/courier_previews.json").read_text())
    figures, template, roster = unit_sources(figures, template, visits["initial_commander"], commanders, visitors)
    template = legend(template, roster, visitors)
    template = event_index(template, visitors, roster["E"]["item_def"])
    english()
    panorama = ADDON / "content/panorama"
    layout = panorama / "layout/custom_game"
    # Keep chart allocation off the critical transition frame. Each panel
    # has its own IDs, and only the active chart participates in layout.
    pages = []
    for name, (_, stops) in catalog.items():
        pages.append(f'<Panel id="Map_{name}" class="MapSheet" hittest="false">{chart(stops,name)}</Panel>')
    write_text_if_changed(layout / "lotus.xml",template.replace("<!-- charts -->","\n".join(pages)))
    fonts = parse_hud_fontsizes_kv(ADDON / "data/ui/hud_fontsizes.kv")
    tokens = "".join(f"@define fs_{key}: {size}px;\n" for _, group in fonts for key, size in group)
    write_text_if_changed(panorama / "styles/custom_game/fonts_generated.css", tokens)
    # Dynamic scene and item identifiers alone do not compile source PNGs.
    relics = sorted((panorama / "images/custom_game/boss_relics").glob("*.png"))
    rules = "".join(f'.Relic_{p.stem} {{ background-image: url("file://{{images}}/custom_game/boss_relics/{p.name}"); }}\n'
                    for p in relics)
    write_text_if_changed(panorama / "styles/custom_game/relics_generated.css", rules)
    routes = {name: {"route": settings, "stops": [asdict(p) for p in stops]}
              for name,(settings,stops) in catalog.items()}
    write_text_if_changed(ADDON / "src/vscripts/shared/route_generated.ts",
                          "// Generated from data/topology, the mountain surveys and data/figures.toml.\n"
                          f"export const FIGURES = {json.dumps(figures)};\n"
                          f"export const ROSTER = {json.dumps(roster)};\n"
                          f"export const STAGES = {json.dumps(config['stages'])};\n"
                          f"export const CENTER = {json.dumps(config['center'])};\n"
                          f"export const CATALOG: Record<string, Mountain> = {json.dumps(routes)};\n")


def generate(name, figures, skip_maps, surveys, center, additional=(), origin=0, spawn=None):
    stops, terraces, settings = surveys[center]
    # A branch edit must never sync a new server route over an old map.
    other_themes = set(MOUNTAINS.values()) - {MOUNTAINS[center], *(MOUNTAINS[m] for m, *_ in additional)}
    geometry = sorted(p for p in (ADDON / "scripts").glob("*.py")
                      if p.stem not in other_themes and p.stem not in
                      ("chart", "build_route", "codegen_common", "gen_lotus_kv", "patch_unit_hitboxes"))
    inputs = [*geometry, MAPGEN / "dmx_v9_codec.py",
              MAPGEN / "terrain_inlay.py", MAPGEN / "home_sanctuary_vmap.py", MAPGEN / "map_helpers.py"]
    key = hashlib.sha256(repr((center, stops, terraces, additional, origin, spawn)).encode())
    key.update(repr(figures).encode())
    for path in inputs:
        key.update(path.read_bytes())
    maps = ADDON / "content/maps"
    stamp = ADDON.parents[1] / f".cache/lotus_ascent/{name}.sha256"
    files = [maps / f"{name}.vmap"] + [
        maps / name / f"{base}.{ext}" for base in ("water_flow_map", "fog_opacity_map", "fog_flow_map")
        for ext in ("vtex", "tga")
    ]
    manifest = stamp.with_suffix(".scenery.json")
    if additional:
        files.append(manifest)
    if not stamp.exists() or stamp.read_text() != key.hexdigest() or not all(p.is_file() for p in files):
        if skip_maps:
            raise ValueError("map geometry changed or missing, run ./arcade build lotus_ascent with maps enabled")
        build_landscape(maps, center, stops, terraces, figures, stem=name,
                        additional=additional, origin=origin, spawn=spawn, manifest=manifest if additional else None,
                        omit=("actors",) if additional else ())
        write_text_if_changed(stamp, key.hexdigest())
    if skip_maps:
        compiled = ADDON / f"game/maps/{name}.vpk"
        if not compiled.is_file() or compiled.stat().st_mtime_ns < files[0].stat().st_mtime_ns:
            raise ValueError("the VMAP needs compiling, run ./arcade build lotus_ascent with maps enabled")
    if additional:
        # Server-only. The client HUD needs the routes, never the scenery recipes.
        write_text_if_changed(ADDON / "src/vscripts/scenery_generated.ts",
            'import type { Environment } from "./environment";\n'
            'export const SCENERY: Record<string, Environment> = '+manifest.read_text()+';\n')
        print(f"[{name}] {1+len(additional)} mountains, {len(stops)-2} shared actors")
    else:
        print(f"[{name}] {len(stops)-1} encounters including boss and Mirror, {sum(len(s.to) for s in stops)} edges, "
              f"{settings['encounters']} clears per run, {stops[-1].z - stops[0].z} units of ascent")


def surveys_and_config():
    surveys = {}
    for name, survey in MOUNTAINS.items():
        try:
            surveys[name] = read_route(survey)
        except (ValueError, KeyError) as exc:
            raise ValueError(f"{name} ({survey}.toml) — {exc}") from exc
    catalog = {name: (settings, stops) for name, (stops, _, settings) in surveys.items()}
    return surveys, catalog, residency(catalog)


def guests(surveys, config):
    return tuple((s["map"], s["x"], *surveys[s["map"]][:2])
                 for s in sorted(config["stages"], key=lambda s: s["x"]) if s["map"] != config["center"])


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--skip-maps", action="store_true")
    args = cli.parse_args()
    figures = read_figures()
    surveys, catalog, config = surveys_and_config()
    for name in MOUNTAINS:
        generate(name, figures, args.skip_maps, surveys, name)
    first = config["stages"][0]
    ferry = surveys[first["map"]][0][0]
    origin = next(s["x"] for s in config["stages"] if s["map"] == config["center"])
    generate("lotus_caravan", figures, args.skip_maps, surveys, config["center"], guests(surveys, config),
             origin=origin, spawn=(first["x"]+ferry.x,ferry.y,ferry.z+8))
    write_sources(catalog, figures, config)


if __name__ == "__main__":
    try:
        main()
    except ValueError as exc:
        sys.exit(f"Lotus Ascent build error — {exc}")
