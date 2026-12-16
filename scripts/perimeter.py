"""Coping, gallery, reflecting pool and rail in the court's render-only mesh."""

from __future__ import annotations

from dataclasses import dataclass
from math import ceil, cos, exp, floor
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from court import Color, P, Surface


_JOINT = (.14, .20, .24)
_SLATE = (.59, .68, .74)
_TIMBER = (.60, .51, .45)
_BRONZE = (.80, .72, .57)
_PATINA = (.36, .51, .54)
POND_DROP = 18
BRIDGE_SPAN = 528


def south_walk_y(court: dict[str, Any]) -> float:
    return -court["height"] / 2 - court["perimeter_curb_width"] - court["perimeter_step_width"]


def bridge_camera_y(court: dict[str, Any]) -> float:
    """Frame the far pair of lanterns 16 units south of the camera target."""
    return south_walk_y(court) - BRIDGE_SPAN + 16


def pond_bounds(court: dict[str, Any]) -> tuple[float, float, float]:
    """East, south and north ends of the water sheet, buried inside the ridge."""
    rim = court["perimeter_curb_width"] + court["perimeter_step_width"]
    rx, ry = court["width"] / 2 + rim, court["height"] / 2 + rim
    # Keep the southern mountain feet behind the bridge and its landing.
    return rx + 640, bridge_camera_y(court) - 1024, ry + 512


@dataclass(frozen=True)
class _Edge:
    """Local coordinates run along a side, then out from the playing surface."""

    nx: int
    ny: int
    half: float
    distance: float

    def point(self, along: float, out: float, z: float) -> P:
        d = self.distance + out
        return self.ny * along + self.nx * d, -self.nx * along + self.ny * d, z

    def span(self, inner: float, outer: float) -> float:
        # North and south own the square corners of every course.
        return self.half + (outer if self.ny else inner)


def _trim(s: Surface, points: tuple[P, P, P, P], row: int, u0: float, u1: float,
          near: float = 1, far: float = 0, light: tuple[float, float] = (1, 1)) -> None:
    """Each quarter of court_trim has a small inset to protect its mip edges."""
    face = s.panel(points, s.trim, _SLATE)
    samples = ((u0, near, light[0]), (u1, near, light[0]), (u1, far, light[1]), (u0, far, light[1]))
    for ((x, y, _), attrs), (u, v, value) in zip(face.corners, samples, strict=True):
        attrs["uv0"] = (u, .25 * row + .009 + .232 * v)
        warm = s.light(x, y)
        attrs["tint"] = (value * (.86 + .14 * warm), value * (.94 - .26 * warm),
                         value * (1 - .61 * warm), 1.0)


def _coping(s: Surface, edge: _Edge, width: float, top: float, walk: float) -> None:
    """Cut individual dressed blocks with a darker mortar bed below the bevels."""
    p = edge.point
    half = edge.span(0, width)
    bed = top - 2
    s.panel((p(-half, 0, bed), p(half, 0, bed), p(half, width, bed), p(-half, width, bed)), s.stone, _JOINT)
    a, b = edge.half, edge.half + width
    s.panel((p(-a, 0, s.z), p(a, 0, s.z), p(a, 0, bed), p(-a, 0, bed)), s.stone, _SLATE)
    s.panel((p(-b, width, bed), p(b, width, bed), p(b, width, walk), p(-b, width, walk)), s.stone, _SLATE)

    count = max(4, round(half / width))
    pitch = 2 * half / count
    for i in range(count):
        a = i * pitch - half + .6
        b = a + pitch - 1.2
        low = [p(a, 0, bed), p(b, 0, bed), p(b, width, bed), p(a, width, bed)]
        high = [p(a + 1, 1.6, top), p(b - 1, 1.6, top), p(b - 1, width - 1.6, top), p(a + 1, width - 1.6, top)]
        s.wall(low, high, s.stone, _SLATE)
        u = .25 * ((i + edge.nx + 2 * edge.ny) % 4)
        tone = .90 + .08 * cos(i * 5.3)
        _trim(s, tuple(high), 0, u + .003, u + .247, light=(tone, .78))


def _walk(s: Surface, edge: _Edge, offset: float, width: float, z: float) -> None:
    """Two rows of wet paving with contact shade at the riser."""
    p = edge.point
    half = edge.span(offset, offset + width)
    # One row of the sheet has an 8:1 aspect. Crop the last run instead of
    # pulling a reflection across the entire gallery. Meet at a shared texel.
    pitch = 8 * width
    profile = ((0, .35), (.12, .84), (.86, .81), (1, .52))
    for i in range(ceil(2 * half / pitch)):
        a = -half + pitch * i
        b = min(half, a + pitch)
        reverse = (i + (edge.nx < 0)) % 2
        u = .994 if reverse else .006
        end = u + (-.988 if reverse else .988) * (b - a) / pitch
        for (f, shade), (g, next_shade) in zip(profile, profile[1:]):
            d, e = offset + f * width, offset + g * width
            v0, v1 = (f, g) if edge.ny < 0 else (1 - f, 1 - g)
            _trim(s, (p(a, d, z), p(b, d, z), p(b, e, z), p(a, e, z)),
                  1, u, end, v0, v1, (shade, next_shade))
    h = edge.half + offset + width
    d = offset + width
    s.panel((p(-h, d, z), p(h, d, z), p(h, d, s.water_z), p(-h, d, s.water_z)), s.stone, _SLATE)


def add_pond(s: Surface, court: dict[str, Any]) -> None:
    """A continuous waterline under the galleries. Put texture turns behind the planted banks."""
    rim = court["perimeter_curb_width"] + court["perimeter_step_width"]
    rx, ry = s.hx + rim, s.hy + rim
    pitch = 1280
    origin_x, origin_y = -.71 * s.hx, -ry + 52

    def cuts(radius: float, origin: float, lo: float, hi: float) -> list[float]:
        stops = {lo, hi}
        for i in range(floor((lo - origin) / pitch) + 1, ceil((hi - origin) / pitch)):
            stops.add(origin + pitch * i)
        for direction in (-1, 1):
            for gap in (0, 32, 170, 395, 720, 1170):
                position = direction * (radius + gap)
                if lo < position < hi:
                    stops.add(position)
        return sorted(stops)

    def sample(t: float) -> float:
        return .004 + .992 * abs(t % 2 - 1)

    # One world-space projection across all four corners, with a darker edge
    # under the walk and broken pools of warm reflection beneath each pavilion.
    east, south, north = pond_bounds(court)
    xs = cuts(rx, origin_x, -east, east)
    ys = cuts(ry, origin_y, south, north)
    for y0, y1 in zip(ys, ys[1:]):
        for x0, x1 in zip(xs, xs[1:]):
            if x0 >= -rx and x1 <= rx and y0 >= -ry and y1 <= ry:
                continue
            panel = s.panel(((x0, y0, s.water_z), (x1, y0, s.water_z),
                             (x1, y1, s.water_z), (x0, y1, s.water_z)), s.pond, _SLATE)
            for (x, y, _), attrs in panel.corners:
                edge = max(abs(x) - rx, abs(y) - ry)
                light = (.9 - .57 * exp(-edge / 38)) * exp(-edge / 1170)
                lamp = exp(-((abs(x) - rx - 185) / 149)**2 - ((y + .42 * s.hy) / 170)**2)
                attrs["uv0"] = (sample((x - origin_x) / pitch), sample((y - origin_y) / pitch))
                attrs["tint"] = (light * (.86 + .41 * lamp), light * (.95 + .13 * lamp),
                                 light * (1 - .32 * lamp), 1.0)


def _post(s: Surface, point: P, height: float, corner: bool) -> None:
    """Stone shoe, copper ferrules and a turned cap at the railing junction."""
    s.pier(point, [
        (-1, 24, s.stone, _JOINT), (7, 24, s.stone, _SLATE),
        (13, 18, s.stone, _SLATE), (16, 18, s.brass, _PATINA),
        (19, 14, s.brass, _BRONZE), (height, 14, s.cedar, _TIMBER),
        (height + 3, 17, s.brass, _BRONZE), (height + 7, 17, s.brass, _PATINA),
        (height + 11, 10, s.brass, _BRONZE), (height + 16, 5, s.brass, _PATINA),
        (height + 19, 3, s.brass, _BRONZE),
    ], sides=8 if corner else 6)


def rail_setback(court: dict[str, Any]) -> float:
    return court["perimeter_curb_width"] + court["perimeter_step_width"] * .46


def rail_pitch(half: float) -> float:
    return half / max(3, round(half / 202))


def _railing(s: Surface, edge: _Edge, out: float, z: float) -> None:
    """Set each carved span into its two posts. Leave the north stair open."""
    p = edge.point
    half = edge.half + out
    pitch = rail_pitch(half)
    count = round(2 * half / pitch)
    height = 44 if edge.ny < 0 else 96
    previous = None
    for i in range(count + 1):
        a = -half + i * pitch
        if (edge.ny > 0 and abs(a) < 420) or (edge.ny < 0 and i == count // 2):
            previous = None
            continue
        corner = i in (0, count)
        # Side runs share their corner posts with both cross runs. The tall
        # shoulders catch the upper side rails even on the low southern edge.
        if edge.ny or not corner:
            _post(s, p(a, out, z), 96 if corner else height, corner)
        if previous is not None:
            x, y = previous + 4, a - 4
            top = z + height - 2
            base = top - (14 if height == 44 else 21)
            # The continuous red beams have a gilt bevel, a carved hand-rest
            # and a shadowed apron on either face. Ends are inside the posts.
            for side in (-1, 1):
                inner, outer = out + side * 9, out + side * 11
                l, r = (x, y) if side < 0 else (y, x)
                s.panel((p(l, inner, base), p(r, inner, base), p(r, outer, top - 3),
                         p(l, outer, top - 3)), s.cedar, _TIMBER)
                s.panel((p(l, outer, top - 3), p(r, outer, top - 3), p(r, inner, top),
                         p(l, inner, top)), s.brass, _BRONZE)
            _trim(s, (p(x, out - 9, top), p(y, out - 9, top), p(y, out + 9, top),
                      p(x, out + 9, top)), 3, .007, .993)
            if height > 44:
                depth = a - previous
                size = (depth, 10, 10) if edge.ny else (10, depth, 10)
                s.box(p((previous + a) / 2, out, z + 36), size, s.cedar, _TIMBER)
        previous = a


def add_perimeter(s: Surface, court: dict[str, Any]) -> None:
    curb, step = court["perimeter_curb_width"], court["perimeter_step_width"]
    walk = s.z - court["perimeter_step_drop"]
    for sign in (-1, 1):
        for edge in (_Edge(0, sign, s.hx, s.hy), _Edge(sign, 0, s.hy, s.hx)):
            _coping(s, edge, curb, s.curb_z, walk)
            _walk(s, edge, curb, step, walk)
            _railing(s, edge, rail_setback(court), walk)
