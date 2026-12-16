"""South bridge and votive lights. These faces never enter the navigation mesh."""

from __future__ import annotations

from math import cos, sin, tau
from typing import TYPE_CHECKING, Any

from perimeter import BRIDGE_SPAN, rail_pitch, rail_setback, south_walk_y

if TYPE_CHECKING:
    from court import P, Surface


_IRON = (.22, .30, .34)
_ASH = (.61, .70, .73)
_LACQUER = (.86, .61, .54)
_BRONZE = (.68, .68, .48)
_GOLD = (.99, .90, .71)


def _votive(s: Surface, x: float, y: float, z: float, radius: float, angle: float) -> None:
    """Four paper panes, a floating cedar tray and a folded copper rim."""
    def square(scale: float, h: float) -> list[P]:
        return [(x + radius * scale * cos(angle + k * tau / 4),
                 y + radius * scale * sin(angle + k * tau / 4), z + h * radius)
                for k in range(4)]

    base, rim = square(1.05, -.13), square(1.24, .20)
    s.wall(base, rim, s.cedar, _LACQUER)
    s.panel(rim, s.brass, _BRONZE)
    low, high = square(.79, .20), square(.91, 1.68)
    for i in range(4):
        s.detail((low[i - 1], low[i], high[i], high[i - 1]), "window", (1, .84, .62))
    lid = square(.96, 1.79)
    s.wall(high, lid, s.brass, _GOLD)
    s.panel(lid, s.paper, (1., .77, .44))


def _bridge(s: Surface, court: dict[str, Any]) -> None:
    """A shallow arch follows the two open front rail bays down to the garden."""
    setback = rail_setback(court)
    half = rail_pitch(s.hx + setback)
    level = s.z - court["perimeter_step_drop"]
    start = south_walk_y(court)
    span = BRIDGE_SPAN
    pieces = 16
    # The first short pair of rails meets the two existing posts on the walk.
    stations = [(-s.hy - setback, level)] + [
        (start - span * i / pieces, level + 232 * i * (pieces - i) / pieces**2)
        for i in range(pieces + 1)
    ]
    for i, ((y0, z0), (y1, z1)) in enumerate(zip(stations, stations[1:])):
        def top(a: float, b: float, lift: float) -> tuple[P, P, P, P]:
            return ((a, y1, z1 + lift), (b, y1, z1 + lift), (b, y0, z0 + lift), (a, y0, z0 + lift))

        if i:
            # Worn stone transverse treads separated by thin recessed joints.
            s.panel(top(-half - 12, half + 12, 0), s.stone, _IRON)
            for col in range(3):
                a = -half + col * 2 * half / 3
                b = a + 2 * half / 3
                tone = .77 + .07 * cos(i * 3.2 + col * 2.6)
                slab = s.panel(((a + .7, y1 + .68, z1 + 1), (b - .7, y1 + .68, z1 + 1),
                                (b - .7, y0 - .68, z0 + 1), (a + .7, y0 - .68, z0 + 1)),
                               s.trim, (tone * .91, tone, tone))
                u = .25 * ((i + col) % 4)
                for (_, attrs), uv in zip(slab.corners, ((u+.011, .146), (u+.239, .146),
                                                         (u+.239, .037), (u+.011, .037)), strict=True):
                    attrs["uv0"] = uv

        for sign in (-1, 1):
            x = sign * half
            # The arch deepens at the abutments and tapers to its crown.
            if i:
                outer = x + sign * 12
                face = ((outer, y1, z1 - 27 + (z1 - level) * .23),
                        (outer, y0, z0 - 27 + (z0 - level) * .23),
                        (outer, y0, z0), (outer, y1, z1))
                s.panel(face[::sign], s.stone, _ASH)
            for offset, height, radius, mat, hue in (
                (0, 9, 12, s.stone, _ASH), (27, 38, 7, s.cedar, _LACQUER), (38, 41, 8, s.brass, _GOLD)
            ):
                for side in (-1, 1):
                    px = x + side * radius
                    face = ((px, y1, z1 + offset), (px, y0, z0 + offset),
                            (px, y0, z0 + height), (px, y1, z1 + height))
                    s.panel(face[::side], mat, hue)
                s.panel(top(x - radius, x + radius, height), mat, hue)
            if i % 4 == 0:
                s.pier((x, y1, z1), [
                    (-1, 18, s.stone, _IRON), (9, 17, s.stone, _ASH), (12, 12, s.brass, _BRONZE),
                    (40, 12, s.cedar, _LACQUER), (46, 16, s.brass, _GOLD), (51, 13, s.brass, _BRONZE),
                ], sides=6)
                if i in (0, pieces):
                    _votive(s, x, y1, z1 + 51, 18, tau / 8)
                else:
                    s.pier((x, y1, z1 + 51), [(0, 11, s.brass, _GOLD), (12, 3, s.brass, _BRONZE)], sides=6)
    # The lower landing continues beyond the last pair of lanterns.
    s.box((0, start - span - 209, level - 28), (half * 2 + 77, 418, 56), s.stone, _ASH)


def add_approach(s: Surface, court: dict[str, Any]) -> None:
    _bridge(s, court)
    # Offsets from the south walk. Leave a channel between each group and the
    # next rock island. Small rafts nearer the bank follow the current.
    bank = south_walk_y(court)
    for u, depth, width, turn in (
        (-.34, 88, 17, .57), (-.41, 139, 12, .29), (-.53, 147, 15, .95),
        (-.92, 63, 12, .68), (-1.03, 105, 18, .98), (-1.11, 177, 14, .34),
        (.32, 54, 13, .52), (.39, 93, 18, .76), (.76, 195, 13, .36),
        (.89, 134, 20, .84), (.95, 78, 15, .44),
    ):
        _votive(s, s.hx * u, bank - depth, s.water_z, width, turn)
