"""Retail style conditions shared by the ambient and ability particle generators."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from arcade_linux.skinchanger_capture import parse_kv1_nested


@dataclass
class EconVisuals:
    modifiers: dict[str, tuple[dict[str, Any], ...]]
    styles: dict[str, dict[str, dict[str, Any]]]
    attachments: dict[str, dict[str, Any]]
    item_meta: dict[str, dict[str, str]]

    def active(
        self, ds: str, kind: str, style: str, arcana_level: int,
    ) -> tuple[dict[str, Any], ...]:
        """Resolve authored variants per asset, including the base style of single-style items."""
        candidates = [
            m for m in self.modifiers.get(ds, ())
            if m["type"] == kind and m.get("spawn_in_loadout_only") != "1"
        ]
        variants: dict[str, set[str]] = {}
        for m in candidates:
            variants.setdefault(m.get("asset", ""), set()).add(m.get("style", "*"))

        selected = []
        for m in candidates:
            defined = variants[m.get("asset", "")]
            use_style = style if style in defined or "*" in defined else "0"
            if m.get("style", "*") in ("*", use_style):
                selected.append(m)

        # A two-style Arcana can refit an older accessory that only distinguishes base and Arcana.
        levels: dict[str, int] = {}
        for m in selected:
            if "required_arcana_level" in m:
                asset = m.get("asset", "")
                level = int(m["required_arcana_level"])
                if level <= arcana_level:
                    levels[asset] = max(levels.get(asset, -1), level)
        return tuple(
            m for m in selected
            if "required_arcana_level" not in m
            or int(m["required_arcana_level"]) == levels.get(m.get("asset", ""))
        )

    def arcana_level(self, active_defs: Iterable[tuple[str, str]]) -> int:
        return max(
            (int(m["level"]) for ds, style in active_defs for m in self.active(ds, "arcana_level", style, 0)),
            default=0,
        )

    def rig_style(self, ds: str, material_group: str, fallback: str) -> str:
        """Map an authored hero material back to its style, distinct from the wearable skin."""
        for m in self.modifiers.get(ds, ()):
            if m["type"] == "model_skin" and m.get("skin") == material_group:
                return m.get("style", fallback)
        return fallback


_visuals: EconVisuals | None = None
_source_pak: Any = None


def load_econ_visuals(pak: Any) -> EconVisuals:
    global _visuals, _source_pak
    if _visuals is not None and _source_pak is pak:
        return _visuals
    text = pak["scripts/items/items_game.txt"].read().decode("utf-8-sig")
    root = parse_kv1_nested(text)["items_game"]
    modifiers = {}
    styles = {}
    item_meta = {}
    for ds, item in root["items"].items():
        visual = item.get("visuals")
        if not visual:
            continue
        modifiers[ds] = tuple(
            m for m in visual.values() if isinstance(m, dict) and "type" in m
        )
        # Model-only summons and persona defaults can predate the local particle cache.
        item_meta[ds] = {
            "prefab": item.get("prefab", ""),
            "slot": item.get("item_slot", ""),
            "rarity": item.get("item_rarity", ""),
        }
        if "styles" in visual:
            styles[ds] = visual["styles"]
    attachments = {
        row["system"]: row for row in root["attribute_controlled_attached_particles"].values() if "system" in row
    }
    _source_pak = pak
    _visuals = EconVisuals(modifiers, styles, attachments, item_meta)
    return _visuals
