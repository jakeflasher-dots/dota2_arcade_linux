"""Resolve a courier definition to one existing model and its matching economy icon."""
from __future__ import annotations

import math
import re
from typing import Any


def courier_entries(items: dict) -> dict[str, dict]:
    """The build and offline editor must see identical, unflattened visual blocks."""
    return {k: v for k, v in items.items() if k.isdecimal() and isinstance(v, dict) and v.get("prefab") == "courier"}


def _variant_fields(entry: dict) -> tuple[list[dict], dict[str, dict], str | None, dict[str, str]]:
    # parse_kv1_nested preserves numbered and repeated modifier/visuals blocks.
    mods: list[dict] = []
    styles: dict[str, dict] = {}
    alt_icons: dict[str, str] = {}
    vis_skin: str | None = None
    for key, visual in entry.items():
        if key.partition("__dup")[0] != "visuals" or not isinstance(visual, dict):
            continue
        raw_skin = visual.get("skin")
        if raw_skin is not None and not isinstance(raw_skin, dict):
            skin_str = str(raw_skin)
            if vis_skin is not None and vis_skin != skin_str:
                raise ValueError(f"Ambiguous visuals skin on {entry['name']}")
            vis_skin = skin_str
        for field, value in visual.items():
            if not isinstance(value, dict):
                continue
            base = field.partition("__dup")[0]
            if base == "styles":
                for slot, details in value.items():
                    number = slot.partition("__dup")[0]
                    if not number.isdecimal() or not isinstance(details, dict):
                        continue
                    if number in styles and styles[number] != details:
                        raise ValueError(f"Ambiguous style {number} on {entry['name']}")
                    styles[number] = details
            elif base == "alternate_icons":
                for slot, details in value.items():
                    number = slot.partition("__dup")[0]
                    if not number.isdecimal() or not isinstance(details, dict):
                        continue
                    icon_path = details.get("icon_path")
                    if isinstance(icon_path, str):
                        if number in alt_icons and alt_icons[number] != icon_path:
                            raise ValueError(f"Ambiguous alternate icon {number} on {entry['name']}")
                        alt_icons[number] = icon_path
            elif value.get("type") in ("courier", "courier_flying", "model_skin"):
                mods.append(value)
    return mods, styles, vis_skin, alt_icons


def courier_styles(entry: dict) -> list[int]:
    mods, styles, _, _ = _variant_fields(entry)
    return sorted({int(k) for k in styles} | {
        int(m["style"]) for m in mods if str(m.get("style", "")).isdecimal()
    })


def _matches(choices: list[dict], team: str, style: str | None) -> list[dict]:
    selected = [m for m in choices if m.get("style") == style]
    exact = [m for m in selected if m.get("asset", "").lower() == team]
    return exact or [m for m in selected if not m.get("asset")]


def courier_variant(entry: dict, selection: dict) -> dict:
    required = {"courier", "form", "team", "style"}
    if not isinstance(selection, dict) or not required <= selection.keys() <= required | {"fit"}:
        raise ValueError(f"Expected courier, form, team, style and optional fit in {selection}")
    form, team, style = selection["form"], selection["team"], selection["style"]
    if form not in ("ground", "flying") or team not in ("radiant", "dire"):
        raise ValueError("Choose ground or flying and radiant or dire")
    if style is not None and (type(style) is not int or style < 0):
        raise ValueError("Style must be null or a nonnegative integer")
    mods, styles, vis_skin, alt_icons = _variant_fields(entry)
    kind = "courier" if form == "ground" else "courier_flying"
    models = [m for m in mods if m["type"] == kind]
    tag = str(style) if style is not None else None
    if tag is not None and tag not in styles and not any(m.get("style") == tag for m in mods):
        raise ValueError(f"Unsupported style {style} on {entry['name']}")
    matches = _matches(models, team, tag)
    if not matches and tag is None:
        # Some couriers define model 0 instead of an unconditioned default.
        tag = "0"
        matches = _matches(models, team, tag)
    elif not matches and tag in styles and not any(m.get("style") == tag for m in models):
        # A material-only style uses the unconditioned rig. A model assigned
        # only to the opposite team must never silently become this rig.
        matches = _matches(models, team, None)
    paths = {m.get("modifier") for m in matches}
    if len(paths) != 1 or None in paths:
        raise ValueError(f"Expected one model on {entry['name']} for {selection}, found {paths}")
    model = paths.pop()
    variant = styles.get(tag, {}) if tag is not None else {}
    alt_key = str(variant["alternate_icon"]) if "alternate_icon" in variant else ""
    image = variant.get("image_inventory") or alt_icons.get(alt_key) or entry.get("image_inventory")
    if (not isinstance(model, str) or not isinstance(image, str) or not re.fullmatch(r"models/[\w./-]+\.vmdl", model)
            or not re.fullmatch(r"econ/[\w./-]+", image) or ".." in image + model
            or any(part in ("", ".") for path in (image, model) for part in path.split("/"))):
        raise ValueError(f"Unsupported courier paths {model}, {image}")

    fit = selection.get("fit", {})
    if not isinstance(fit, dict) or set(fit) - {"yaw", "scale", "height", "animation", "skin", "materialGroup"}:
        raise ValueError(f"Invalid fit for {model}")
    if "skin" in fit and "materialGroup" in fit:
        raise ValueError(f"Choose either a numeric skin or a materialGroup on {model}")
    skins = [m for m in mods if m["type"] == "model_skin" and not m.get("criteria")]
    active = _matches(skins, team, tag) or _matches(skins, team, None)
    groups = {v["skin"] for v in active if "skin" in v}
    if len(groups) > 1:
        raise ValueError(f"Ambiguous material group on {model}")
    skin = variant.get("skin")
    if skin is None:
        skin = vis_skin if vis_skin is not None else "0"
    group = variant.get("material_group", next(iter(groups), ""))
    if not str(skin).isdecimal():
        raise ValueError(f"Invalid numeric skin on {model}")
    prop = dict(model=model, yaw=-90, height=0, scale=1, animation="", skin=int(skin), materialGroup=group)
    if "skin" in fit:
        prop["materialGroup"] = ""
    elif "materialGroup" in fit:
        prop["skin"] = 0
    prop.update(fit)
    for k, low, high in (("yaw", -360, 360), ("height", -128, 256), ("scale", 0.01, 8), ("skin", 0, 255)):
        v = prop[k]
        if type(v) not in (int, float) or not low <= v <= high or not math.isfinite(v):
            raise ValueError(f"{model} {k} must be in [{low}, {high}]")
    if type(prop["skin"]) is not int:
        raise ValueError(f"Invalid skin on {model}")
    for key in ("animation", "materialGroup"):
        if not isinstance(prop[key], str) or not re.fullmatch(r"[a-zA-Z0-9_ -]{0,80}", prop[key]):
            raise ValueError(f"Invalid {key} on {model}")
    # Native item and spell textures resolve relative to their own image folders.
    return dict(prop=prop, stem="../" + image, uri=f"s2r://panorama/images/{image}_png.vtex")


def resource_paths(art: dict) -> tuple[str, str]:
    return art["prop"]["model"] + "_c", art["uri"].removeprefix("s2r://") + "_c"


def resolve_appearances(config: dict, selections: dict, couriers: dict[str, dict], pak: Any) -> dict:
    ids = [r.get("relicUid") for r in config["relics"]]
    if (any(not isinstance(uid, str) or not re.fullmatch(r"BR[0-9]{3}", uid) for uid in ids)
            or len(set(ids)) != len(ids) or set(ids) != selections.keys()):
        raise ValueError("Each BRnnn ID must appear exactly once in both relic catalogs")
    seen: dict[str, str] = {}
    out = {}
    for uid in ids:
        spec = selections[uid]
        number = spec.get("courier") if isinstance(spec, dict) else None
        if type(number) is not int or str(number) not in couriers:
            raise ValueError(f"{uid} has unknown courier {number}")
        try:
            art = courier_variant(couriers[str(number)], spec)
        except ValueError as exc:
            raise ValueError(f"{uid} {exc}") from exc
        for key in resource_paths(art):
            if key in seen:
                raise ValueError(f"{uid} and {seen[key]} share {key}. Select distinct couriers.")
            if key not in pak:
                raise ValueError(f"{uid} missing courier resource {key}")
            seen[key] = uid
        out[uid] = art
    return out
