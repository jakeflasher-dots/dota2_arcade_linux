"""Render-only fossils and wet shale on the two joined Dota highlands."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from arcade_linux.mapgen import dmx_v9_codec as dc
from arcade_linux.mapgen import home_sanctuary_vmap as hs
from court import Surface
from lair_dressing import dress_lair
from lair_fossils import add_fossils
from lair_relief import DECK, WATER, offset

Ground = Callable[[float, float], tuple[float, float] | None]
Blocked = Callable[[float, float], bool]


class LairArt(Surface):
    """Local coordinates of the splice. All height lookups are at map build time."""

    def __init__(self, arena: dict[str, Any], config: dict[str, Any], ground: Ground, blocked: Blocked):
        super().__init__(arena)
        self.hx = config["width"] / 2
        self.hy = config["height"] / 2
        self.z = float(DECK)
        self.ground = ground
        self.blocked = blocked
        self.units = [config["commander"], *config["spawns"]]

    def level(self, x: float, y: float) -> float | None:
        """Sample hillsides and riverbed, excluding vertical drops and the ward spires."""
        if abs(x) > self.hx or abs(y) > self.hy:
            return None
        hit = self.ground(x, y)
        if hit is None or hit[1] < .78 or abs(hit[0] - DECK - offset(x, y)) > 7:
            return None
        return hit[0]

    def site(self, x: float, y: float, radius: float) -> float | None:
        """Keep accents off trunks and the space the packs need to form up."""
        z = self.level(x, y)
        if z is None or z <= WATER + 1 or self.blocked(x, y):
            return None
        for ux, uy, _ in self.units:
            if (ux - x) ** 2 + (uy - y) ** 2 < (165 + radius) ** 2:
                return None
        for dx, dy in ((radius, 0), (0, radius), (-radius, 0), (0, -radius)):
            edge = self.level(x + dx, y + dy)
            if edge is None or edge <= WATER or abs(z - edge) > max(5, .61 * radius):
                return None
        return z


def add_lair_dressing(doc: dc.DmxDocument, ids: dc.VmapNodeIdGen, arena: dict[str, Any],
                      config: dict[str, Any], entities: list[hs.SanctuaryEntitySpec],
                      ground: Ground, blocked: Blocked) -> list[int]:
    """Place only collision-free accents. The highland crop owns terrain, trees and paths."""
    fossils = LairArt(arena, config, ground, blocked)
    add_fossils(fossils)
    dress_lair(entities, fossils)
    return [fossils.write(doc, ids, "sl_lair_fossils", solid=False)]
