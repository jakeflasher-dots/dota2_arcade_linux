"""Index installed terrain items, their maps and shader inputs using Source 2 Viewer.

Research only. The addon's build and runtime never read this catalogue.
"""
from __future__ import annotations

import argparse
from collections import Counter
import csv
import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[3]
GAME = Path.home() / ".local/share/Steam/steamapps/common/dota 2 beta/game/dota"
FIELDS = re.compile(r'^\s*"([^"]+)"\s+"([^"]*)"', re.M)
PREVIEWS = "terrain_previews"


def viewer(path, *args):
    return subprocess.check_output(
        ["source2viewer-cli", "-i", path, *args], text=True, encoding="utf-8"
    )


def cosmetics(pak, work):
    items = "scripts/items/items_game.txt"
    names = "resource/localization/items_english.txt"
    viewer(pak, "-o", work, "-f", items + "," + names, "-q")
    english = dict(FIELDS.findall((work / names).read_text()))
    schema = (work / items).read_text()
    result = {"terrain": [], "weather": [], "river": []}
    # Valve emits one item at indentation two. Repeated asset_modifier
    # objects must remain separate, especially both day/night soundscapes.
    for key, block in re.findall(r'^\t\t"(\d+)"\n\t\t\{\n(.*?)^\t\t\}', schema, re.M | re.S):
        if '"terrain"' not in block and '"weather"' not in block and "rivervial_" not in block:
            continue
        kv = dict(FIELDS.findall(block))
        category = kv.get("prefab")
        if kv.get("item_slot") == "weather":
            category = "weather"
        elif kv.get("image_inventory", "").startswith("econ/tools/rivervial_"):
            category = "river"
        if category not in result:
            continue
        name = english.get(kv["item_name"].lstrip("#"), kv["name"])
        mods = [dict(FIELDS.findall(mod)) for mod in re.findall(
            r'"asset_modifier\d*"\s*\{([^{}]*)\}', block)]
        entry = dict(id=int(key), name=name, modifiers=mods)
        if category == "terrain":
            replacements = {m["modifier"] for m in mods if m.get("type") == "map_override"
                            and m["asset"] == "maps/dota.vmap"}
            if not replacements and kv.get("baseitem") == "1":
                replacements.add("maps/dota.vmap")
            if len(replacements) != 1:
                raise ValueError(f"{name} has ambiguous terrain targets {replacements}")
            entry["map"] = Path(replacements.pop()).stem
        result[category].append(entry)
    if not result["terrain"]:
        raise ValueError("No terrain definitions found in items_game.txt")
    return result


def materials(pak, work):
    folder = work / "inputs"
    prefixes = "materials/blends/,materials/water/,maps/*_assets/*"
    viewer(pak, "-o", folder, "-e", "vmat_c", "-f", prefixes, "-q")
    # Read compiled DATA without decompressing the textures. Some shaders
    # store 2 before 1, and m_name may precede or follow m_pValue.
    result = {}
    for data in viewer(folder, "--recursive", "-b", "DATA").split('m_materialName = "')[1:]:
        name = data.partition('"')[0]
        shader = re.search(r'm_shaderName = "([^"]+)"', data)[1]
        textures = {}
        for pair in re.findall(r'\{([^{}]+)\}', data):
            param = re.search(r'm_name = "(g_t[^"]*)"', pair)
            path = re.search(r'm_pValue = resource:"([^"]+)"', pair)
            if param and path:
                textures[param[1]] = path[1]
        result[name] = dict(shader=shader, textures=textures)
    if len(result) != len(list(folder.rglob("*.vmat_c"))):
        raise ValueError("Material count differs from extracted .vmat_c files")
    return result


def blocks(pak, folder, ext, prefixes, sections="DATA"):
    viewer(pak, "-o", folder, "-e", ext, "-f", prefixes, "-q")
    text = viewer(folder, "--recursive", "-b", sections)
    records = re.split(r"^\[\d+/\d+\] ", text, flags=re.M)[1:]
    if len(records) != len(list(folder.rglob("*." + ext))):
        raise ValueError(f"Source 2 Viewer returned an incomplete list of {ext} blocks")
    for data in records:
        path = Path(data.partition("\n")[0]).relative_to(folder)
        yield str(path).removesuffix("_c"), data


def models(pak, work):
    result = {}
    for path, data in blocks(pak, work / "models", "vmdl_c", "maps/*_assets/*", "DATA,MDAT"):
        groups = re.search(r'm_meshGroups =\s*\[([^\]]*)\]', data)
        surfaces = sorted(set(re.findall(r'm_material = resource:"([^"]+)"', data)))
        result[path] = {
            "mesh_groups": re.findall(r'"([^"]+)"', groups[1]) if groups else [],
            "materials": surfaces,
            "development": [p for p in surfaces if p.startswith("materials/dev/")],
        }
    return result


def particles(pak, work):
    prefixes = "maps/*_assets/*,particles/rain_fx/,particles/world_environmental_fx/,particles/winter_fx/"
    result = {}
    for path, data in blocks(pak, work / "particles", "vpcf_c", prefixes):
        kv = dict(re.findall(
            r"\b(m_nMaxParticles|m_flMaxDrawDistance|m_flNoDrawTimeToGoToSleep) = ([.\d-]+)", data))
        kv["children"] = re.findall(r'm_ChildRef = resource:"([^"]+)"', data)
        result[path] = kv
    return result


def world(path, work, stock):
    with TemporaryDirectory(dir=work) as folder:
        # Older preview maps still have separate .vmesh_c resources.
        viewer(path, "-o", folder, "-f", "*/worldnodes/*", "-e", "vwnod_c,vmdl_c,vmesh_c", "-q")
        refs = set(re.findall(r'm_pResourceName = "([^"]+)"',
                              viewer(folder, "--recursive", "-b", "RERL")))
        viewer(path, "-o", folder, "-d", "-f", "*/default_ents.vents_c", "-q")
        counts, groups = Counter(), Counter()
        for lump in Path(folder).rglob("default_ents.vents"):
            for entry in lump.read_text().split("\n\n"):
                kv = dict(re.findall(
                    r'^(classname|model|effect_name|DefaultAnim)\s+(?:resource_name:)?"([^"]*)"',
                    entry, re.M))
                if "classname" not in kv:
                    continue
                kind = kv["classname"]
                counts[kind] += 1
                src = kv.get("effect_name") or kv.get("model")
                if src and src in stock:
                    groups[kind, src, kv.get("DefaultAnim", "")] += 1
    return {
        "world": sorted(refs & stock),
        "classes": counts,
        "entities": [dict(type=kind, path=src, anim=anim, count=n)
                     for (kind, src, anim), n in groups.most_common()],
    }


def write_tables(folder, maps, inputs):
    with (folder / "materials.tsv").open("w") as file:
        table = csv.writer(file, delimiter="\t")
        table.writerow(["material", "shader", *[f"g_tColor{i}" for i in range(4)], "world_references"])
        for path, data in sorted(inputs.items()):
            colors = [Path(data["textures"].get(f"g_tColor{i}", "")).stem for i in range(4)]
            uses = [m for m, index in maps.items() if path in index["world"]]
            table.writerow([path, data["shader"], *colors, " ".join(uses)])
    with (folder / "entities.tsv").open("w") as file:
        table = csv.writer(file, delimiter="\t")
        table.writerow(["map", "type", "resource", "default_anim", "placements"])
        for name, data in maps.items():
            for row in data["entities"]:
                table.writerow([name, row["type"], row["path"], row["anim"], row["count"]])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--game", type=Path, default=os.environ.get("DOTA_GAME", GAME))
    parser.add_argument("--output", type=Path, default=ROOT / ".cache/lotus_ascent/terrain-catalog")
    args = parser.parse_args()
    pak = args.game / "pak01_dir.vpk"
    version = dict(line.split("=", 1) for line in (args.game / "steam.inf").read_text().splitlines()
                   if "=" in line)
    args.output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=args.output.resolve()) as tmp:
        work = Path(tmp)
        items = cosmetics(pak, work)
        inputs = materials(pak, work)
        stock = {line.partition(" CRC:")[0].removesuffix("_c") for line in
                 viewer(pak, "-l", "-e", "vmdl_c,vmat_c,vpcf_c").splitlines()}
        packages = {item["map"] for item in items["terrain"]}
        packages.add("dota_crownfall")
        root = args.game / "maps"
        packages.update(PREVIEWS + "/" + p.stem for p in (root / PREVIEWS).glob("*.vpk"))
        maps = {}
        for name in sorted(packages):
            maps[name] = world(root / (name + ".vpk"), work, stock)
            print(name, len(maps[name]["world"]), "shared world resources,",
                  sum(maps[name]["classes"].values()), "default entities", flush=True)
        report = dict(client=version, items=items, materials=inputs, maps=maps,
                      particles=particles(pak, work), asset_models=models(pak, work),
                      other_packages=sorted(p.stem for p in root.glob("*.vpk") if p.stem not in maps))
    (args.output / "catalog.json").write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    write_tables(args.output, maps, inputs)
    print(args.output)


if __name__ == "__main__":
    main()
