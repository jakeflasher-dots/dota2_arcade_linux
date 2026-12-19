"""Fit Hero Demo outfits and both forms of a courier to Lotus Ascent's fixed cast.

The importer and map generator share this resolver. Only the resulting root
models and their idle clips go to the client. The stock Boxhound uses the same
installed item schema as a captured courier.
"""
from __future__ import annotations

import hashlib
import re
import sys
import tomllib
from pathlib import Path

from .skinchanger_capture import parse_kv1_localization_tokens, parse_kv1_nested
from .relic_appearances import courier_variant
from .steam_locator import locate_native_game_dir
from .vpk_loadout_lib import (
    Source2ModelInspector,
    decode_kv3_plain,
    filter_unit_wearables,
    is_tiny_rig,
    load_jsonl,
    normalize_material_group_name,
    parse_resource_container,
    resolve_wearable_bodygroups,
    split_tiny_body_and_weapon,
)
from .vpk_reader import VpkArchive, open_vpk


def commander_heroes(addon: Path) -> dict[str, str]:
    """Resolve each playable hero from the same CM roster as the picker."""
    return {entry["uid"]: entry["hero_npc"] for entry in load_jsonl(addon / "data/units/commanders.jsonl")}


def _items(pak: VpkArchive, definitions: set[int]) -> dict[str, dict]:
    """Parse just the selected records in Valve's generated, tab-indented KV."""
    if not definitions:
        return {}
    raw = pak.read("scripts/items/items_game.txt")
    start = re.search(rb'(?m)^\t"items"\s*\{', raw)
    if start:
        end = raw.find(b"\n\t}", start.end())
        records = {}
        for number in definitions:
            key = str(number)
            pos = raw.find(b'\n\t\t"' + key.encode() + b'"', start.end(), end)
            close = raw.find(b"\n\t\t}", pos, end)
            if pos < 0 or close < 0:
                break
            records.update(parse_kv1_nested(raw[pos:close + 4].decode("utf-8")))
        if len(records) == len(definitions):
            return records
    # Preserve duplicate asset_modifier blocks if a client update reformats KV.
    table = parse_kv1_nested(raw.decode("utf-8-sig"))["items_game"]["items"]
    return {str(n): table[str(n)] for n in definitions if str(n) in table}


def _installed(pak: VpkArchive, path: str) -> str:
    if (not isinstance(path, str) or not re.fullmatch(r"models/[\w./ -]+\.vmdl", path)
            or any(p in ("", ".", "..") for p in path.split("/")) or path + "_c" not in pak):
        raise ValueError(f"Expected an installed Dota model, got {path!r}")
    return path


def _idle(pak: VpkArchive, model: str, activities: set[str]) -> str:
    """prop_dynamic needs the sequence name, including the original case."""
    block = parse_resource_container(pak.read(model + "_c"))["by_type"].get("ASEQ")
    candidates = []
    if block:
        for seq in decode_kv3_plain(block).get("m_localS1SeqDescArray", ()):
            name = seq.get("m_sName", "")
            tags = {entry["m_name"] for entry in seq.get("m_activityArray") or []}
            flags = seq.get("m_flags") or {}
            if not name or (isinstance(flags, dict) and not flags.get("m_bLooping", True)):
                continue
            if "ACT_DOTA_IDLE" in tags:
                extra = tags - {"ACT_DOTA_IDLE"}
                candidates.append(((len(extra - activities), -len(extra & activities)), name))
            elif not tags and name.lower() in ("idle", "idle_anim"):
                candidates.append(((99, 0), name))
    if not candidates:
        raise ValueError(f"No standing idle sequence on {model}")
    return min(candidates, key=lambda pair: pair[0])[1]


def _composite(inspector: Source2ModelInspector, rig: str, group: str, body: dict,
               wearables: list[str], styles: dict) -> str:
    # Import the standalone writer only when an outfit actually needs baking.
    # Keep both the source and output scope separate from Tavern's generated models.
    scripts = str(Path(__file__).resolve().parents[2] / "addons/lotus_ascent/scripts")
    if scripts not in sys.path:
        sys.path.insert(0, scripts)
    from patch_unit_hitboxes import synthesize_composite_hero_vmdl

    pak = inspector.pak
    # The writer hashes paths and mesh selections. Include the source CRCs
    # as well so replacing a mesh in a Dota patch invalidates the outfit.
    stamp = hashlib.sha256()
    for path in [rig, *wearables]:
        stamp.update(pak[path + "_c"].crc32.to_bytes(4, "little"))
    w_bgs, w_groups = {}, {}
    for model in wearables:
        meta = inspector.inspect(model)
        style = styles.get(model, {})
        w_bgs[model] = resolve_wearable_bodygroups(vars(meta), rig, style.get("bodygroups"))
        raw = style.get("material_group") or str(style.get("econ_skin") or "")
        w_groups[model] = normalize_material_group_name(raw, meta.material_groups)
    base = inspector.inspect(rig)
    return synthesize_composite_hero_vmdl(
        pak, inspector.addon_game_dir, hero_tag="lotus_" + stamp.hexdigest()[:10],
        base_rig_mdl=rig, base_mg=normalize_material_group_name(group, base.material_groups),
        base_bgs=resolve_wearable_bodygroups(vars(base), rig, body, is_wearable=False),
        wearables=wearables, w_bg_map=w_bgs, w_mg_map=w_groups,
    )


def _fit(inspector: Source2ModelInspector, model: str, idle: str, seat: dict) -> dict:
    """Match the original figure's height, leaving clearance for spread wings."""
    ref = inspector.inspect(seat["model"])
    size = inspector.inspect(model)
    height = (ref.vmdl_z_max - ref.vmdl_z_min) / (size.vmdl_z_max - size.vmdl_z_min)
    breadth = 1.65 * ref.unscaled_xy / size.unscaled_xy
    scale = min(2, seat["scale"] * min(height, breadth))
    return dict(model=model, idle=idle, scale=round(scale, 4), yaw=seat["yaw"], lift=seat["lift"])


def _courier(inspector: Source2ModelInspector, number: int, items: dict, seats: dict, style: int | None) -> dict:
    entry = items.get(str(number))
    if not entry or entry.get("prefab") != "courier":
        raise ValueError(f"Item {number} is not a courier")
    pak = inspector.pak
    english = parse_kv1_localization_tokens(
        pak.read("resource/localization/items_english.txt").decode("utf-8-sig"))
    result = {"name": english.get(entry["item_name"].lstrip("#").lower()) or entry["name"]}
    for state, form in (("live", "flying"), ("cleared", "ground")):
        selection = dict(courier=number, form=form, team="radiant", style=style)
        prop = courier_variant(entry, selection)["prop"]
        model = _installed(pak, prop["model"])
        idle = _idle(pak, model, set())
        # Some economy items specify a skin on a single-material model.
        # Only a real alternate material set needs a separate compiled root.
        groups = inspector.inspect(model).material_groups
        group = normalize_material_group_name(prop["materialGroup"] or str(prop["skin"]), groups)
        if len(groups) > 1 and group in groups[1:]:
            model = _composite(inspector, model, group, {}, [], {})
        result[state] = _fit(inspector, model, idle, seats[state])
    return result


def _hero(inspector: Source2ModelInspector, uid: str, loadout: dict, items: dict, seats: dict) -> dict:
    pak = inspector.pak
    npc = loadout["hero_npc"]
    if not isinstance(npc, str) or not re.fullmatch(r"npc_dota_hero_[a-z0-9_]+", npc):
        raise ValueError(f"Invalid hero name {npc!r}")
    # Hero Demo merges the legacy roster with the individual hero definitions.
    hero = {}
    for path in ("scripts/npc/npc_heroes.txt", f"scripts/npc/heroes/{npc}.txt"):
        if path in pak:
            doc = parse_kv1_nested(pak.read(path).decode("utf-8-sig"))
            hero.update(doc.get("DOTAHeroes", {}).get(npc, {}))
    if not hero or npc in ("npc_dota_hero_base", "npc_dota_hero_target_dummy"):
        raise ValueError(f"Unknown hero {npc}")
    rig = _installed(pak, loadout["rig_model"])
    wearables = [_installed(pak, w) for w in loadout["wearable_models"]]
    wearables = filter_unit_wearables(wearables, rig, npc)
    body = {}
    activities = set()
    scale = hero.get("ModelScale", 1)
    allowed_rigs = {hero.get("Model")}
    # GSI gives equipped definitions and style indices. The captured models
    # already include refits. Also apply the rig edits tied to those styles.
    selected = {int(d): 0 for d in loadout["item_defs"]}
    selected.update((int(item), int(style)) for item, style in loadout["item_styles"])
    for item, style in selected.items():
        entry = items.get(str(item), {})
        for mod in (entry.get("visuals") or {}).values():
            if not isinstance(mod, dict) or mod.get("style", "") not in ("", str(style)):
                continue
            kind = mod.get("type")
            value = mod.get("modifier")
            if kind == "activity" and value:
                activities.add(value)
            elif kind == "entity_model" and mod.get("asset") == npc and value:
                allowed_rigs.add(value)
            elif kind == "bodygroup_visibility" and mod.get("asset") in (rig, npc) and value:
                body[value] = int(mod.get("value", 1))
            elif kind == "hero_scale" and mod.get("asset", "") in ("", npc):
                scale = value or mod.get("ModelScale", scale)
    if rig not in allowed_rigs:
        raise ValueError(f"{rig} is not a base or equipped rig for {npc}")
    if is_tiny_rig(npc, rig):
        rig, wearables, _ = split_tiny_body_and_weapon(rig, wearables)
    body.update(loadout["rig_bodygroups"])
    group = loadout["rig_material_group"]
    idle = _idle(pak, rig, activities)
    model = _composite(inspector, rig, group, body, wearables, loadout["model_styles"])
    if uid.startswith("CM"):
        live = dict(model=model, idle=idle, lift=0, scale=float(scale), yaw=seats["H"]["live"]["yaw"])
    else:
        live = _fit(inspector, model, idle, seats[uid]["live"])
    return dict(name=loadout["hero_en"], live=live)


def resolve_appearances(addon: Path, overrides: dict, game_dir: Path | None = None) -> dict:
    """Resolve edited UIDs only, leaving stock cast generation independent of Steam."""
    if not isinstance(overrides, dict):
        raise ValueError("Lotus appearances must be an object keyed by UID")
    if not overrides:
        return {}
    if "P" in overrides:
        if "CM021" in overrides:
            raise ValueError("Legacy #P and #CM021 both target Juggernaut. Keep only one override.")
        overrides = dict(overrides)
        overrides["CM021"] = overrides.pop("P")
    heroes = commander_heroes(addon) if any(uid.startswith("CM") for uid in overrides) else {}
    seats = tomllib.loads((addon / "data/figures.toml").read_text(encoding="utf-8"))
    if {"C", "L"}.intersection(overrides):
        extra = tomllib.loads((addon / "data/encounters/visits.toml").read_text(encoding="utf-8"))
        seats.update((uid, {"live": spec}) for uid, spec in extra["figures"].items())
    wanted = set()
    for uid, entry in overrides.items():
        if (uid not in heroes and uid not in seats) or not isinstance(entry, dict):
            raise ValueError(f"Invalid Lotus appearance #{uid}")
        if uid == "E":
            number = entry.get("item_def")
            if entry.get("kind") != "courier" or type(number) is not int or number <= 0:
                raise ValueError("#E needs a courier item definition")
            wanted.add(number)
        else:
            if entry.get("kind") != "hero" or not isinstance(entry.get("loadout"), dict):
                raise ValueError(f"#{uid} needs a Hero Demo loadout")
            if uid in heroes and entry["loadout"].get("hero_npc") != heroes[uid]:
                raise ValueError(f"#{uid} requires a {heroes[uid]} loadout")
            try:
                wanted.update(int(d) for d in entry["loadout"]["item_defs"])
                wanted.update(int(d) for d, _ in entry["loadout"]["item_styles"])
            except (KeyError, TypeError, ValueError) as exc:
                raise ValueError(f"Invalid item list for #{uid}") from exc

    with open_vpk(locate_native_game_dir(game_dir) / "dota/pak01_dir.vpk") as pak:
        inspector = Source2ModelInspector(pak.vpk_path, pak, addon_game_dir=addon / "game")
        items = _items(pak, wanted)
        result = {}
        for uid, entry in overrides.items():
            try:
                if uid == "E":
                    if entry["item_def"] == 595:
                        result[uid] = dict(name="Default Courier", **seats["E"])
                    else:
                        result[uid] = _courier(inspector, entry["item_def"], items, seats["E"], entry.get("style"))
                else:
                    result[uid] = _hero(inspector, uid, entry["loadout"], items, seats)
            except (KeyError, TypeError, AttributeError, ValueError, OSError) as exc:
                raise ValueError(f"Cannot prepare Lotus appearance #{uid} ({exc})") from exc
    return result
