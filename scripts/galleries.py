"""Over-water lantern pavilions and low covered walks on the two court flanks."""

from __future__ import annotations

from math import ceil, cos, sin, tau
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from court import P, Surface


_WET = (.23, .32, .39)
_ASH = (.66, .72, .76)
_BEAM = (.45, .35, .29)
_RED = (1.0, .66, .51)
_GOLD = (1.0, .96, .76)
_JADE = (.27, .61, .65)
_INK = (.13, .27, .32)
_CAST = (.74, .71, .62)


def _fascia(s: Surface, a: P, b: P, u: float, v: float) -> None:
    """A shadow line, an inset band of cast bosses and a lacquered lower lip."""
    def drop(p: P, amount: float) -> P:
        return p[0], p[1], p[2] - amount

    left, right = drop(a, 5), drop(b, 5)
    foot, end = drop(a, 13), drop(b, 13)
    s.panel((left, right, b, a), s.stone, _INK)
    s.detail((foot, end, right, left), "bronze", _CAST, ((u, .19), (v, .19), (v, .01), (u, .01)))
    s.panel((drop(a, 19), drop(b, 19), end, foot), s.cedar, _RED)


def _canopy(s: Surface, x: float, y: float, z: float) -> None:
    """Four swept tile slopes. Scaled copies of each eave keep every course planar."""
    corners = ((-184, -160), (184, -160), (184, 160), (-184, 160))
    # Horizontal scale, height above the eave and V on the tile sheet.
    courses = ((1., 0, 1.), (.72, 10, .76), (.45, 35, .49), (.22, 71, .22), (.07, 103, 0.))
    steps = (-1., -.83, -.57, 0., .57, .83, 1.)
    for (ax, ay), (bx, by) in zip(corners, corners[1:] + corners[:1]):
        below: list[P] = []
        for scale, rise, v in courses:
            row = [
                (x + scale * (ax + bx + (bx - ax) * t) / 2,
                 y + scale * (ay + by + (by - ay) * t) / 2,
                 z + rise + 29 * t**4 * scale)
                for t in steps
            ]
            for i, (a, b) in enumerate(zip(steps, steps[1:])):
                # Restart U at the central seam. Ribs run straight down to the drip edge.
                u = 1 if a < 0 else 0
                if not below:
                    _fascia(s, row[i], row[i + 1], u + a, u + b)
                    continue
                uv = ((u + a * old, prior), (u + b * old, prior), (u + b * scale, v), (u + a * scale, v))
                s.detail((below[i], below[i + 1], row[i + 1], row[i]), "roof", (.87, .96, 1.), uv)
            below, old, prior = row, scale, v

        # A gilded central rib between two raised ceramic shoulders. Continue
        # the hip past the corner into a short, steeply upturned beak.
        sx, sy = ax / 184, ay / 160
        prev: list[P] = []
        for scale, rise in [(1.078, 64), (1.047, 41)] + [(r, h + 29 * r) for r, h, _ in courses]:
            section = [(x + ax * scale - sy * d, y + ay * scale + sx * d, z + rise + h)
                       for d, h in ((-7, -3), (-2, 8), (2, 8), (7, -3))]
            if prev:
                for j in range(3):
                    gilt = j == 1 or scale > 1
                    s.panel((prev[j], prev[j + 1], section[j + 1], section[j]),
                            s.brass if gilt else s.stone, _GOLD if gilt else _JADE)
            else:
                s.panel(section[::-1], s.brass, _GOLD)
            prev = section

    # A bronze lotus cap covers the small square opening where the hips meet.
    s.pier((x, y, z + 100), [
        (0, 25, s.stone, _INK), (7, 25, s.stone, _JADE), (10, 28, s.brass, _GOLD),
        (17, 15, s.brass, _CAST), (24, 9, s.stone, _JADE), (32, 14, s.brass, _GOLD),
        (43, 9, s.brass, _CAST), (59, 1.5, s.brass, _GOLD),
    ])


def _silk(s: Surface, x: float, y: float, z: float, side: int, kind: str, width: float) -> None:
    """A diagonal silk hanging faces south and inwards. Each fold shares a wind curve."""
    across = (0., .25, .48, .74, 1.)
    prev: list[P] = []
    for v in (0., .19, .56, .87, 1.):
        wind = 11 * v**2 + 3 * sin(7 * v + side)
        row = []
        for u in across:
            along = width * (u - .5)
            fold = 2.8 * cos(tau * (u + .1))
            row.append((x + .8 * along - side * .6 * fold + wind,
                        y - side * .6 * along - .8 * fold - 9 * v**2,
                        z - 3 * width * v + 3 * u))
        if prev:
            for i, (a, b) in enumerate(zip(across, across[1:])):
                tone = (.69, .85, .79, .64)[i]
                s.detail((row[i], row[i + 1], prev[i + 1], prev[i]), kind,
                         (tone, tone * .93, tone * .88), ((a, v), (b, v), (b, last), (a, last)))
        else:
            a, b = row[0], row[-1]
            s.panel((a, b, (b[0], b[1], b[2] + 5), (a[0], a[1], a[2] + 5)), s.brass, _GOLD)
        prev, last = row, v


def _lantern(s: Surface, x: float, y: float, z: float) -> None:
    """Copper-capped paper lantern with a red silken tassel."""
    s.pier((x, y, z), [
        (-95, 4, s.cedar, _RED), (-76, 2, s.cedar, _RED), (-71, 13, s.brass, _GOLD),
        (-62, 20, s.paper, (1., .49, .24)), (-31, 20, s.paper, (1., .87, .58)),
        (-23, 12, s.paper, (1., .55, .28)), (-18, 14, s.brass, _GOLD),
        (-15, 2, s.cedar, _BEAM), (0, 2, s.brass, _CAST),
    ], sides=6)


def _screen(s: Surface, a: P, b: P, height: float, light: float) -> None:
    """Vertical panel between the posts. A closed bay carries embossed cloud scrolls."""
    face = (a, b, (b[0], b[1], b[2] + height), (a[0], a[1], a[2] + height))
    if light:
        s.detail(face, "window", (light, light * .91, light * .77))
    else:
        s.detail(face, "bronze", _CAST)


def _pavilion(s: Surface, x: float, y: float, z: float, side: int) -> None:
    """The tall, four-post hall projects towards the water beyond the covered walks."""
    s.box((x, y, z + 30), (310, 274, 19), s.cedar, _BEAM)
    s.box((x, y, z + 41), (315, 279, 5), s.brass, _CAST)
    s.box((x, y, z + 48), (308, 272, 9), s.cedar, _RED)
    s.box((x, y, z + 124), (235, 205, 151), s.cedar, _BEAM)
    for sign in (-1, 1):
        for end in (-1, 1):
            px, py = x + sign * 128, y + end * 114
            s.pier((px, py, z), [
                (0, 25, s.stone, _WET), (17, 25, s.stone, _ASH), (26, 19, s.stone, _WET),
                (55, 17, s.cedar, _BEAM), (62, 19, s.brass, _GOLD), (175, 14, s.cedar, _RED),
                (181, 17, s.brass, _GOLD), (191, 18, s.cedar, _BEAM),
            ])
            # Alternating block and arm pairs carry the broad overhang.
            s.box((px, py, z + 185), (43, 36, 9), s.cedar, _RED)
            s.box((px, py, z + 194), (29, 73, 10), s.cedar, _BEAM)
            s.box((px, py, z + 203), (79, 32, 10), s.cedar, _RED)
        # Viewed from the south and from the court, across the water.
        for half in (-1, 1):
            xa = x + 56 * half
            _screen(s, (xa + sign * 55, y + sign * 104, z + 62),
                    (xa - sign * 55, y + sign * 104, z + 62), 114, .98 if half != side else .57)
            ya = y + 50 * half
            _screen(s, (x + sign * 119, ya - sign * 49, z + 62),
                    (x + sign * 119, ya + sign * 49, z + 62), 114, .93 if half < 0 else .76)
        s.box((x, y + sign * 106, z + 120), (9, 7, 130), s.cedar, _RED)
        s.box((x + sign * 120, y, z + 120), (7, 9, 130), s.cedar, _RED)
        s.box((x, y + sign * 111, z + 184), (271, 24, 16), s.cedar, _RED)
        s.box((x + sign * 125, y, z + 184), (24, 227, 15), s.cedar, _BEAM)
    s.box((x, y, z + 209), (300, 264, 15), s.cedar, _BEAM)
    s.box((x - side * 141, y - 126, z + 199), (9, 44, 8), s.cedar, _BEAM)
    _silk(s, x - side * 141, y - 144, z + 195, side, "banner" if side < 0 else "banner3", 47)
    for j, offset in enumerate((-53, 46) if side < 0 else (12,)):
        s.box((x - side * 147, y + offset, z + 192), (67, 10, 10), s.cedar, _RED)
        _lantern(s, x - side * 170, y + offset, z + 192 - j * 3)
    _canopy(s, x, y, z + 214)


def _wing(s: Surface, x: float, start: float, end: float, z: float, side: int, south: bool) -> None:
    """A lower gallery runs under each end of the pavilion's eaves."""
    length = end - start
    bays = max(1, ceil((length - 40) / 138))
    points = [start + 18 + (length - 36) * i / bays for i in range(bays + 1)]
    mid = (start + end) / 2
    s.box((x, mid, z + 31), (152, length - 14, 14), s.cedar, _BEAM)
    s.box((x, mid, z + 43), (148, length - 12, 10), s.cedar, _RED)
    s.box((x, mid, z + 103), (108, length - 40, 116), s.cedar, _BEAM)
    s.box((x, mid, z + 149), (149, length - 24, 14), s.cedar, _RED)

    for y in points:
        for sign in (-1, 1):
            px = x + sign * 60
            s.pier((px, y, z), [
                (0, 14, s.stone, _WET), (22, 14, s.stone, _ASH), (53, 11, s.brass, _GOLD),
                (131, 9, s.cedar, _RED), (137, 11, s.brass, _CAST),
            ], sides=6)
            s.box((px, y, z + 140), (42, 27, 11), s.cedar, _BEAM)

    # Alternate closed and half-lit bays at different points along the two shores.
    for i, (a, b) in enumerate(zip(points, points[1:])):
        px = x - side * 55
        lo, hi = (a + 9, b - 9) if side < 0 else (b - 9, a + 9)
        light = (0., .83, .60, .98)[(i + side + int(south)) % 4]
        _screen(s, (px, lo, z + 55), (px, hi, z + 55), 82, light)
    if south:
        _screen(s, (x - 49, start + 18, z + 54), (x + 49, start + 18, z + 54), 83, .97)
        if side > 0:
            _silk(s, x - 68, start + 22, z + 139, side, "banner2", 28)
        else:
            _lantern(s, x + 78, start + 31, z + 142)

    # The shallow roof follows the long axis. Only the free end curls up.
    for sign in (-1, 1):
        ys = [start] + points[1:-1] + [end]
        if sign < 0:
            ys.reverse()
        for a, b in zip(ys, ys[1:]):
            ra = 16 if a == (start if south else end) else 0
            rb = 16 if b == (start if south else end) else 0
            below = None
            for dx, dz, v in ((88, 158, 1.), (44, 166, .75), (0, 193, .46)):
                high = ((x + sign * dx, a, z + dz + ra), (x + sign * dx, b, z + dz + rb))
                if below:
                    s.detail((below[0], below[1], high[1], high[0]), "roof", (.78, .87, .95),
                             ((0., prior), (1., prior), (1., v), (0., v)))
                else:
                    _fascia(s, high[0], high[1], 0, 1)
                below, prior = high, v
            s.panel(((x + sign * 6, a, z + 191 + ra), (x + sign * 6, b, z + 191 + rb),
                     (x, b, z + 201 + rb), (x, a, z + 201 + ra)), s.brass, _CAST)

    # Close the free gable with a fan of dark cedar below the tile courses.
    y = start if south else end
    peak = [(x + dx, y, z + h + 16) for dx, h in ((-88, 158), (-44, 166), (0, 193), (44, 166), (88, 158))]
    for a, b in zip(peak, peak[1:]):
        face = ((a[0], y, z + 151), (b[0], y, z + 151), b, a)
        s.panel(face if south else face[::-1], s.cedar, _RED)


def _standard(s: Surface, court: dict[str, Any], side: int) -> None:
    """A tall ceremonial hanging on the curb between the southern lamp and the rocks."""
    x = side * (s.hx + .63 * court["perimeter_curb_width"])
    y = -.54 * s.hy
    z = s.curb_z
    s.pier((x, y, z), [
        (-1, 31, s.stone, _WET), (11, 31, s.stone, _ASH), (20, 19, s.brass, _CAST),
        (29, 15, s.stone, _JADE), (36, 10, s.brass, _GOLD), (206, 7, s.cedar, _RED),
        (211, 12, s.brass, _CAST), (219, 10, s.brass, _GOLD), (225, 5, s.brass, _CAST),
        (233, 9, s.brass, _GOLD), (252, 1, s.brass, _CAST),
    ], sides=6)
    # A cantilever carries the silk clear of its own pole. Keep its long edge
    # parallel to the upper seam of the hanging.
    s.box((x, y - 15, z + 208), (10, 52, 8), s.cedar, _BEAM)
    rail = [(x + .8 * u, y - 32 - side * .6 * u, z + 207) for u in (-39, 39)]
    a, b = rail
    s.panel((a, b, (b[0], b[1], b[2] + 6), (a[0], a[1], a[2] + 6)), s.brass, _GOLD)
    for tip in rail:
        s.pier(tip, [(-3, 5, s.brass, _CAST), (3, 7, s.brass, _GOLD), (9, 3, s.brass, _CAST)], sides=6)
    _silk(s, x, y - 32, z + 205, side, "banner2" if side < 0 else "banner3", 61)


def _wall_bay(s: Surface, side: int, index: int) -> None:
    """Set a narrow glowing shrine and a projecting tile hood against each returning wall."""
    x = side * (552 + 239 * index)
    y = s.hy + 439 - 91 * index
    # Follow the wall's 21° turn. Its front projects 48 units from its pivot.
    def at(u: float, depth: float, height: float) -> P:
        return (x + .934 * u - side * .358 * depth, y - side * .358 * u - .934 * depth,
                s.water_z + height)

    def panel(a: float, b: float, bottom: float, top: float, depth: float) -> tuple[P, P, P, P]:
        return at(a, depth, bottom), at(b, depth, bottom), at(b, depth, top), at(a, depth, top)

    s.panel(panel(-95, 95, 98, 264, 52), s.cedar, _BEAM)
    for u in (-59, 0, 59):
        light = .51 if index == 1 else .68
        s.detail(panel(u - 26, u + 26, 137, 237, 54), "window", (light, light * .84, light * .64))
        s.panel(panel(u - 27, u + 27, 180, 184, 55), s.cedar, _RED)
    s.detail(panel(-86, 86, 111, 130, 54), "bronze", (.59, .54, .38),
             ((0, .18), (1, .18), (1, 0), (0, 0)))
    for sign in (-1, 1):
        s.pier(at(93 * sign, 54, 91), [
            (0, 11, s.brass, _CAST), (17, 7, s.brass, _GOLD),
            (150, 7, s.cedar, _RED), (158, 13, s.brass, _CAST),
        ], sides=6)
    s.panel(panel(-116, 116, 241, 252, 103), s.cedar, _RED)
    s.detail((at(-116, 103, 252), at(116, 103, 252), at(105, 35, 278), at(-105, 35, 278)),
             "roof", (.69, .79, .84), ((0, 1), (1, 1), (1, .68), (0, .68)))


def add_galleries(s: Surface, court: dict[str, Any]) -> None:
    """Keep the pavilions outside the rails and the northern planting clear."""
    water = s.water_z
    y = -.42 * s.hy
    for side in (-1, 1):
        _standard(s, court, side)
        for i in (1, 2):
            _wall_bay(s, side, i)
        _pavilion(s, side * (s.hx + 470), y, water, side)
        x = side * (s.hx + 500)
        _wing(s, x, -s.hy - 100, y - 116, water, side, True)
        _wing(s, x, y + 116, 0., water, side, False)
