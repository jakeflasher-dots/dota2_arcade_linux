"""North bell gate, built into the court's single noncolliding architecture mesh."""

from __future__ import annotations

from dataclasses import dataclass
from math import cos, exp, sin, tau
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from court import Color, P, Surface


# Timber and stone receive directional light. The cast relief, silk and
# translucent paper have their own falloff painted into the mesh.
_SILL = (0.32, 0.41, 0.46)
_ASHLAR = (0.78, 0.82, 0.81)
_LACQUER = (0.99, 0.73, 0.56)
_HEARTWOOD = (0.48, 0.44, 0.40)
_BRONZE = (0.65, 0.57, 0.52)
_GILT = (1.0, 0.94, 0.77)
_PATINA = (0.29, 0.54, 0.75)
_JADE = (0.42, 0.68, 0.62)
_CHANNEL = (0.22, 0.39, 0.39)
_INK = (0.14, 0.22, 0.26)


def _shade(tint: Color, strength: float) -> Color:
    return tint[0] * strength, tint[1] * strength, tint[2] * strength


def _frieze(s: Surface, points: tuple[P, P, P, P], light: float) -> None:
    """The upper fifth of the bell wrap is a continuous studded meander."""
    s.detail(points, "bronze", _shade(_GILT, light),
             ((0, .195), (1, .195), (1, .01), (0, .01)))


def _rail(s: Surface, x: float, y: float, z: float, bottom: float) -> None:
    """A sloping stone cheek, with a cast apron and a lifted nose at the stair foot."""
    def course(width: float, front: float, rear: float) -> list[P]:
        return [
            (x - width, y + 1, front), (x + width, y + 1, front),
            (x + width, y + 130, rear), (x - width, y + 130, rear),
        ]

    last = course(28, bottom, bottom)
    for w, dz, material, tint in (
        (28, -33, s.stone, _SILL), (24, -27, s.stone, _ASHLAR),
        (25, -24, s.brass, _GILT), (25, -18, s.stone, _SILL),
        (21, -14, s.stone, _ASHLAR),
    ):
        top = course(w, z + dz, z + 49 + dz)
        s.wall(last, top, material, tint)
        last = top
    s.panel(last, s.stone, _ASHLAR)
    # Read the bronze pattern along the incline. The transverse axis runs west.
    a, b, c, d = course(12, z - 13.4, z + 35.6)
    _frieze(s, (b, c, d, a), .59)
    s.pier((x, y + 24, z - 28), [
        (0, 22, s.stone, _SILL), (24, 21, s.stone, _ASHLAR),
        (28, 17, s.brass, _GILT), (32, 13, s.brass, _PATINA),
        (39, 16, s.brass, _BRONZE), (48, 7, s.brass, _GILT),
        (52, 4, s.brass, _PATINA),
    ])


def _guardians(s: Surface, y: float, walk: float) -> None:
    """Collars around the two existing guardian figures in garden.py."""
    for side in (-1, 1):
        x = side * 681
        s.pier((x, y + 128, walk), [
            (-3, 92, s.stone, _SILL), (25, 92, s.stone, _SILL),
            (32, 84, s.stone, _ASHLAR), (37, 76, s.brass, _PATINA),
            (49, 76, s.stone, _SILL), (53, 83, s.brass, _BRONZE),
            (59, 83, s.stone, _ASHLAR), (64, 77, s.stone, _SILL),
        ])
        # The front facet of the octagonal course faces south.
        front = y + 128 - 76 * cos(tau / 16) - .65
        _frieze(s, ((x - 28, front, walk + 37), (x + 28, front, walk + 37),
                    (x + 28, front, walk + 49), (x - 28, front, walk + 49)), .53)


def _approach(s: Surface, y: float, z: float, bottom: float) -> None:
    """Five bevelled courses of worn flags lead up to the shaded bell platform."""
    s.box((0, y + 245, (z + bottom) / 2 - 1), (816, 280, z - bottom - 2), s.stone, _SILL)
    for row in range(4):
        front = y + 105 + row * 70
        for col in range(8):
            left = (col - 4) * 102
            slab = s.panel(
                [(left + a, front + b, z) for a, b in ((1, 1), (101, 1), (101, 69), (1, 69))],
                s.stone,
                _ASHLAR,
            )
            # Shadow directly under the bell and reflected amber light from
            # the lanterns and screens on the wet stone either side.
            for (px, py, _), attrs in slab.corners:
                shade = 0.60 - 0.38 * exp(-(px * px + (py - y - 132) ** 2) / 18000)
                amber = 0.43 * exp(-((abs(px) - 426) ** 2 + (py - y - 77) ** 2) / 17600)
                amber += 0.49 * exp(-((abs(px) - 195) ** 2 + (py - y - 157) ** 2) / 6900)
                attrs["tint"] = (shade + amber, shade + amber * 0.52, shade + amber * 0.13, 1.0)

    for i in range(5):
        front = y + i * 21
        top = z - (4 - i) * 8
        # Side masonry closes the stair ends and the curb seals the bottom.
        # Only the riser and the exposed mortar bed need faces.
        s.panel([(-280, front, top - 8), (280, front, top - 8),
                 (280, front, top - 2), (-280, front, top - 2)], s.stone, _SILL)
        s.panel([(-280, front, top - 2), (280, front, top - 2),
                 (280, front + 21, top - 2), (-280, front + 21, top - 2)], s.stone, _SILL)
        s.panel(
            [(-280, front, top - 2), (280, front, top - 2),
             (280, front + 2, top), (-280, front + 2, top)], s.stone, _ASHLAR,
        )
        joints = (-280, -168, -56, 56, 168, 280) if i % 2 else (-280, -224, -112, 0, 112, 224, 280)
        for j, (left, right) in enumerate(zip(joints, joints[1:])):
            # Use the same weathered stone as the gallery walk. Expose a
            # narrow strip of the mortar bed between alternate treads.
            slab = s.panel([(left + .6, front + 2, top), (right - .6, front + 2, top),
                            (right - .6, front + 21, top), (left + .6, front + 21, top)], s.trim, _ASHLAR)
            u0 = .016 + ((i + j) % 3) * .10
            u1 = u0 + (right - left) / 152
            samples = ((u0, .482), (u1, .482), (u1, .266), (u0, .266))
            for ((x, _, _), attrs), uv in zip(slab.corners, samples, strict=True):
                light = .81 - .055 * i + .05 * cos(i + 4 * j)
                warm = exp(-((abs(x) - 181) / 90) ** 2) * (i + 1) / 5
                attrs["uv0"] = uv
                attrs["tint"] = (light + .32 * warm, light + .085 * warm, light - .12 * warm, 1.0)
    for sign in (-1, 1):
        _rail(s, sign * 308, y, z, bottom)


def _lantern(s: Surface, x: float, y: float, z: float) -> None:
    """A ribbed paper globe hangs from a short outrigger, above a silk drop."""
    s.box((x, y + 41, z + 236), (24, 126, 16), s.cedar, _HEARTWOOD)
    s.box((x, y, z + 207), (5, 5, 50), s.brass, _BRONZE)
    s.pier((x, y, z + 96), [
        (0, 12, s.cedar, _HEARTWOOD),
        (5, 21, s.brass, _GILT),
        (11, 19, s.cedar, _HEARTWOOD),
        (24, 31, s.paper, (1.0, 0.64, 0.32)),
        (65, 31, s.paper, (1.0, 0.91, 0.72)),
        (78, 19, s.paper, (1.0, 0.57, 0.30)),
        (82, 22, s.brass, _GILT),
        (90, 12, s.cedar, _HEARTWOOD),
    ])
    s.pier((x, y, z + 49), [
        (0, 7, s.cedar, _LACQUER), (30, 3, s.cedar, _LACQUER),
        (35, 7, s.brass, _GILT), (41, 5, s.brass, _BRONZE),
        (48, 3, s.brass, _GILT),
    ], sides=6)


def _screens(s: Surface, y: float, z: float) -> None:
    """Recess the middle bay around the back of the casting. The two side
    screens step forward to catch the eye below the deep eave."""
    for sign in (-1, 1):
        x = sign * 206
        sill = y + 163
        s.box((x, sill + 6, z + 96), (194, 11, 192), s.cedar, _HEARTWOOD)
        for u in (-48, 48):
            left = x + u - 46
            for h in (13, 103):
                screen = s.detail(((left, sill, z + h), (left + 92, sill, z + h),
                                   (left + 92, sill, z + h + 88), (left, sill, z + h + 88)), "window")
                for (px, _, pz), attrs in screen.corners:
                    # The paper is brightest behind each middle mullion.
                    warm = .36 + .57 * exp(-((px - x) / 104) ** 2 - ((pz - z - 74) / 97) ** 2)
                    attrs["tint"] = (warm, warm * .84, warm * .62, 1.0)
        for u in (-95, 0, 95):
            s.box((x + u, sill, z + 100), (7, 11, 198), s.cedar, _HEARTWOOD)
        s.box((x, sill, z + 7), (196, 22, 14), s.cedar, _LACQUER)
        s.box((x, sill, z + 102), (196, 13, 6), s.brass, _PATINA)
        s.box((sign * 114, y + 210, z + 99), (9, 94, 195), s.cedar, _HEARTWOOD)
    for x in (-110, 0):
        s.detail(((x, y + 254, z + 4), (x + 110, y + 254, z + 4),
                  (x + 110, y + 254, z + 120), (x, y + 254, z + 120)),
                 "window", (.43, .29, .20))
    s.box((0, y + 260, z + 99), (228, 10, 198), s.cedar, _HEARTWOOD)
    s.box((0, y + 252, z + 121), (232, 14, 11), s.cedar, _LACQUER)


def _banner(s: Surface, x: float, y: float, z: float, kind: str) -> None:
    """A pinned top hem and slack folds billowing toward the stair."""
    s.box((x, y + 32, z + 5), (10, 74, 9), s.cedar, _HEARTWOOD)
    s.box((x, y, z + 2), (78, 7, 7), s.brass, _BRONZE)
    for side in (-1, 1):
        s.box((x + side * 37, y, z + 2), (6, 10, 10), s.brass, _GILT)

    def silk(u: float, v: float) -> P:
        bend = sin(tau * (u - .14 * v))
        return (
            x + 61 * (u - .5) + 10 * v * v,
            y - 22 * v * v + bend * (3 + 5 * v),
            z - 179 * v + 8 * v * (u - .5) + v * v * 3 * bend,
        )

    # Carry the full painting across the folds. A diagonal per cell preserves
    # the bowed hem without twisting the face normal at the corners.
    folds = (0, .20, .43, .65, .84, 1)
    for j in range(5):
        top, bottom = j / 5, (j + 1) / 5
        for left, right in zip(folds, folds[1:]):
            for uv in (((left, bottom), (right, bottom), (right, top)),
                       ((left, bottom), (right, top), (left, top))):
                cloth = s.detail([silk(u, v) for u, v in uv], kind, uv=uv)
                for (_, attrs), (u, v) in zip(cloth.corners, uv, strict=True):
                    light = .66 - .14 * cos(tau * (u - .14 * v)) + .15 * v
                    attrs["tint"] = (light, light * .93, light * .83, 1.0)


def _timber(s: Surface, y: float, z: float) -> None:
    """Receding posts, cross-ties and stepped bracket arms beneath the two roofs."""
    _screens(s, y, z)
    for sign in (-1, 1):
        x = sign * 338
        s.pier((x, y + 164, z), [
            (-2, 45, s.stone, _SILL),
            (12, 45, s.stone, _SILL),
            (23, 36, s.stone, _ASHLAR),
            (32, 33, s.brass, _PATINA),
            (40, 27, s.brass, _GILT),
            (182, 24, s.cedar, _LACQUER),
            (188, 27, s.brass, _GILT),
            (198, 27, s.cedar, _HEARTWOOD),
            (203, 32, s.brass, _BRONZE),
        ])
        s.pier((x, y + 321, z), [
            (-2, 35, s.stone, _SILL),
            (25, 35, s.stone, _SILL),
            (35, 22, s.brass, _BRONZE),
            (263, 21, s.cedar, _HEARTWOOD),
        ], sides=6)
        s.box((x, y + 218, z + 258), (44, 299, 27), s.cedar, _HEARTWOOD)
        for level, length, depth, tint in (
            (207, 89, 84, _LACQUER),
            (221, 130, 110, _HEARTWOOD),
            (235, 70, 180, _LACQUER),
            (249, 218, 66, _LACQUER),
        ):
            s.box((x, y + 164, z + level), (length, depth, 14), s.cedar, tint)
        for dx in (-76, 76):
            s.box((x + dx, y + 139, z + 239), (21, 112, 15), s.brass, _PATINA)
        _lantern(s, sign * 426, y + 77, z)

    s.box((0, y + 139, z + 223), (931, 46, 28), s.cedar, _LACQUER)
    s.box((0, y + 139, z + 207), (941, 50, 5), s.brass, _GILT)
    s.box((0, y + 139, z + 244), (999, 57, 15), s.cedar, _HEARTWOOD)
    s.box((0, y + 321, z + 251), (768, 48, 26), s.cedar, _HEARTWOOD)

    _banner(s, -266, y + 77, z + 202, "banner")
    _banner(s, 266, y + 77, z + 202, "banner3")

    # Recessed upper gallery. The ridge hides the lower edge of the infill.
    s.box((0, y + 224, z + 354), (645, 152, 114), s.cedar, _HEARTWOOD)
    for x in (-248, -124, 0, 124, 248):
        s.detail(((x - 51, y + 147, z + 317), (x + 51, y + 147, z + 317),
                  (x + 51, y + 147, z + 381), (x - 51, y + 147, z + 381)),
                 "window", (.47, .37, .27), ((0, .81), (1, .81), (1, .19), (0, .19)))
    for x in (-310, -186, -62, 62, 186, 310):
        s.box((x, y + 145, z + 364), (25, 24, 111), s.cedar, _LACQUER)
    s.box((0, y + 224, z + 385), (695, 188, 8), s.brass, _GILT)
    s.box((0, y + 224, z + 397), (746, 218, 17), s.cedar, _LACQUER)


def _bell(s: Surface, y: float, z: float) -> None:
    """Flared casting, projecting strike boss and a suspended transverse cedar ram."""
    # Five facets per engraved panel. Center a cloud on the front and tuck
    # the joints around the shoulders. The narrow rows carry the raised rims.
    sectors = 20
    casting: list[P] = []
    low_v = 1.0
    for height, radius, v, tint in (
        (14, 108, 1, None), (21, 110, 1, _BRONZE),
        (29, 102, .967, None), (34, 96, .965, _PATINA),
        (49, 90, .808, None), (52, 89, .80, _GILT),
        (120, 78, .20, None), (124, 80, .196, _GILT),
        (140, 78, .016, None), (144, 77, .98, _BRONZE),
        (162, 70, .83, None), (176, 53, .78, _PATINA),
        (185, 26, .63, _GILT), (191, 23, .62, _BRONZE),
        (211, 15, .55, _PATINA),
    ):
        angles = ((k - 2.5) * tau / sectors for k in range(sectors))
        course = [(radius * sin(a), y - radius * cos(a), z + height) for a in angles]
        if casting:
            if tint is not None:
                s.wall(casting, course, s.brass, tint)
            else:
                for i in range(sectors):
                    j = (i + 1) % sectors
                    u = (i % 5) / 5
                    # The warm window light grazes both shoulders, leaving
                    # a softer, darker patch below the hanging beam.
                    a = (i - 2) * tau / sectors
                    light = .51 + .17 * cos(a) + .18 * abs(sin(a)) - .10 * sin(a)
                    if height > 140:
                        light *= .73
                    s.detail((casting[i], casting[j], course[j], course[i]),
                             "bronze", _shade((1.0, .97, .87), light),
                             ((u, low_v), (u + .2, low_v), (u + .2, v), (u, v)))
        casting, low_v = course, v
    s.panel(casting, s.brass, _BRONZE)

    # Cast bosses follow the apothem of the taper between the two engraved bands.
    for k in (-4, -2, 2, 4):
        angle = k * tau / sectors
        nx, ny = sin(angle), -cos(angle)
        for h in (65, 85, 105):
            radius = (89 - (h - 52) * 11 / 68) * cos(tau / (2 * sectors))
            tip = (nx * (radius + 6), y + ny * (radius + 6), z + h)
            base = []
            for u, v in ((0, -6), (6, 0), (0, 6), (-6, 0)):
                r = radius - v * (11 / 68) * cos(tau / (2 * sectors)) - 0.6
                base.append((nx * r - ny * u, y + ny * r + nx * u, z + h + v))
            for j in range(4):
                s.panel((base[j - 1], base[j], tip), s.brass, _GILT if j in (2, 3) else _BRONZE)

    # Rings in the XZ plane wind toward the viewer (-Y).
    ring: list[P] = []
    for relief, radius, tint in ((66, 28, _PATINA), (88, 28, _PATINA), (93, 24, _GILT), (97, 17, _BRONZE)):
        points = [(radius * cos(tau * i / 12), y - relief, z + 85 + radius * sin(tau * i / 12)) for i in range(12)]
        if ring:
            s.wall(ring, points, s.brass, tint)
        ring = points
    # Sample the cast round stud in the center of the upper border.
    s.detail(ring, "bronze", (.92, .85, .69),
             [(.5 + x * .002, .108 - (h - z - 85) * .002) for x, _, h in ring])

    # YZ rings wind toward +X. The striking end stops short of the bell.
    ring = []
    for x, radius, material, tint in (
        (113, 12, s.brass, _BRONZE),
        (121, 16, s.brass, _GILT),
        (132, 16, s.brass, _PATINA),
        (137, 14, s.brass, _GILT),
        (216, 14, s.cedar, _LACQUER),
        (221, 16, s.brass, _GILT),
        (233, 16, s.brass, _BRONZE),
    ):
        points = [(x, y + radius * cos(tau * i / 8), z + 84 + radius * sin(tau * i / 8)) for i in range(8)]
        if ring:
            s.wall(ring, points, material, tint)
        else:
            s.panel(points[::-1], material, tint)
        ring = points
    s.panel(ring, s.brass, _GILT)
    for x in (128, 226):
        s.box((x, y, z + 149), (4, 4, 124), s.brass, _BRONZE)


@dataclass(frozen=True)
class _Roof:
    y: float
    z: float
    half: float
    depth: float
    rise: float
    lift: float
    bays: int

    def point(self, u: float, t: float, face: int = -1) -> P:
        """u crosses the hall. t goes up the shallow eave into the steeper crown."""
        taper = 1 - 0.21 * t
        return (
            u * self.half * taper,
            self.y + face * self.depth * (1 - t),
            self.z + self.rise * t * (0.36 + 0.64 * t) + self.lift * u**4 * taper,
        )

    def course(self, left: float, right: float, t: float) -> list[P]:
        # Scale the entire section, including the tile radius and corner lift.
        # Successive courses are homothetic, keeping the sloping facets planar.
        a, b = self.point(left, t), self.point(right, t)
        pitch = b[0] - a[0]
        return [
            (a[0] + pitch * f, a[1], a[2] + (b[2] - a[2]) * f + pitch * h)
            for f, h in _TILE
        ]


# Five ridges per square of the glazed tile painting. Lift their centerlines
# in the mesh and let the painted joins carry the six overlapping courses.
_TILE = ((0, 0), (.35, 0), (.44, .14), (.56, .14), (.65, 0), (1, 0))
_COURSES = (0.0, 0.38, 0.73, 1.0)


def _eave(s: Surface, row: list[P]) -> None:
    """Close each half-round tile with a dark ceramic face and a gilt nail."""
    left, a, b, c, d, right = row
    pitch = right[0] - left[0]
    x, y, z = (a[0] + d[0]) / 2, a[1], (a[2] + d[2]) / 2
    under_b = (b[0], y, b[2] - .28 * pitch)
    under_c = (c[0], y, c[2] - .28 * pitch)
    s.panel((a, under_b, under_c, d, c, b), s.stone, _CHANNEL)
    s.detail([(x + dx, y - 1, z + dz) for dx, dz in ((-5, -5), (5, -5), (5, 5), (-5, 5))],
             "bronze", (.72, .68, .59), ((.46, .149), (.54, .149), (.54, .069), (.46, .069)))

    # Recess the fascia away from the tile ends. Seat the narrow meander in
    # the red beam with a shadow gap between it and the drip tiles.
    for depth, drop, material, tint in (
        (4, 10, s.stone, _INK),
        (5, 20, s.brass, _GILT),
        (8, 26, s.cedar, _LACQUER),
    ):
        lower = [(p[0], y + depth, p[2] - drop) for p in (row[0], row[-1])]
        if material == s.brass:
            _frieze(s, (lower[0], lower[1], right, left), .56)
        else:
            s.panel((lower[0], lower[1], right, left), material, tint)
        left, right = lower


def _crest(s: Surface, roof: _Roof) -> None:
    """A closed ridge rolls up over the two hips."""
    def section(x: float, z: float, scale: float) -> list[P]:
        return [
            (x, roof.y + dy * scale, z + dz * scale)
            for dy, dz in ((-20, -18), (-20, 6), (-9, 22), (9, 22), (20, 6), (20, -18))
        ]

    ridge = []
    for u in (-1, -0.88, -0.70, -0.42, 0, 0.42, 0.70, 0.88, 1):
        x, _, z = roof.point(u, 1)
        ridge.append(section(x, z, 1))
    x, _, z = roof.point(1, 1)
    for dx, dz, scale in ((24, 12, 1.06), (40, 35, .91), (47, 59, .50)):
        ridge.insert(0, section(-x - dx, z + dz, scale))
        ridge.append(section(x + dx, z + dz, scale))
    for a, b in zip(ridge, ridge[1:]):
        for j in range(5):
            mat, color = (s.brass, _GILT) if j == 2 else (s.stone, _JADE if j in (1, 3) else _CHANNEL)
            s.panel((a[j], b[j], b[j + 1], a[j + 1]), mat, color)
        s.panel((a[-1], b[-1], b[0], a[0]), s.cedar, _HEARTWOOD)
    s.panel(ridge[0], s.brass, _GILT)
    s.panel(ridge[-1][::-1], s.brass, _GILT)


def _rake(s: Surface, roof: _Roof, side: int) -> None:
    """Turn a solid ceramic hip over the fascia. The underside comes all
    the way back into the cedar so the finial reads as a single curled cap."""
    front = [roof.point(side, t) for t in _COURSES]
    path = front + [roof.point(side, t, 1) for t in _COURSES[-2::-1]]
    for a, b in zip(path, path[1:]):
        wall = [(a[0], a[1], a[2] - 18), (b[0], b[1], b[2] - 18), b, a]
        s.panel(wall[::side], s.cedar, _HEARTWOOD)

    x, y, z = front[0]
    points = [
        (x + side * 29, y - 21, z + 46, .45),
        (x + side * 25, y - 17, z + 27, .73),
        (x + side * 15, y - 10, z + 10, .95),
        *((px, py, pz, 1.0) for px, py, pz in path),
    ]
    last: list[P] = []
    for px, py, pz, scale in points:
        edge = [(px + dx * scale, py, pz + dz * scale) for dx, dz in (
            (-16, -24), (-20, 1), (-10, 15), (-4, 18), (4, 18), (10, 15), (20, 1), (16, -24)
        )]
        if not last:
            s.panel(edge[::-1], s.brass, _GILT)
        else:
            for j in range(len(edge)):
                tint = _JADE if j in (2, 6) else _CHANNEL
                mat, color = (s.brass, _GILT) if j == 4 else (s.stone, tint)
                s.panel((last[j - 1], last[j], edge[j], edge[j - 1]), mat, color)
        last = edge
    s.panel(last, s.stone, _CHANNEL)
    # Hang the bronze wind bell directly through the lower face of the cap.
    s.pier((x, y + 3, z - 83), [
        (0, 3, s.brass, _PATINA), (11, 3, s.brass, _BRONZE),
        (13, 11, s.brass, _GILT), (17, 10, s.brass, _BRONZE),
        (29, 7, s.brass, _PATINA), (34, 3, s.brass, _GILT),
        (69, 2, s.brass, _BRONZE),
    ], sides=6)


def _canopy(s: Surface, roof: _Roof) -> None:
    """Detailed tapered barrel tiles face the court. The far slope shares the silhouette."""
    for i in range(roof.bays):
        left = 2 * i / roof.bays - 1
        right = 2 * (i + 1) / roof.bays - 1
        row = roof.course(left, right, 0)
        _eave(s, row)
        back = (roof.point(left, 0, 1), roof.point(right, 0, 1))
        a, b = back
        s.panel((a, b, (b[0], b[1], b[2] - 18), (a[0], a[1], a[2] - 18)), s.stone, _INK)
        for t0, t in zip(_COURSES, _COURSES[1:]):
            high = roof.course(left, right, t)
            weather = .94 + .055 * cos(i * 4.1 + t * 9.0)
            u = (i % 5) / 5
            for j, relief in enumerate((.92, .81, 1, .89, .92)):
                u0, u1 = u + _TILE[j][0] / 5, u + _TILE[j + 1][0] / 5
                s.detail((row[j], row[j + 1], high[j + 1], high[j]), "roof",
                         _shade((.94, .98, 1.0), weather * relief),
                         ((u0, 1 - t0), (u1, 1 - t0), (u1, 1 - t), (u0, 1 - t)))
            row = high
            upper = (roof.point(left, t, 1), roof.point(right, t, 1))
            s.detail((back[1], back[0], upper[0], upper[1]), "roof",
                     _shade((.68, .78, .87), weather),
                     ((u + .2, 1 - t0), (u, 1 - t0), (u, 1 - t), (u + .2, 1 - t)))
            back = upper
    _crest(s, roof)
    for side in (-1, 1):
        _rake(s, roof, side)


def add_belfry(surface: Surface, court: dict[str, Any]) -> None:
    """Add the north stair and bell pavilion to the render-only court decoration."""
    y = surface.hy
    z = surface.z + court["perimeter_curb_rise"] + 41
    walk = surface.z - court["perimeter_step_drop"]
    _guardians(surface, y, walk)
    _approach(surface, y, z, walk - 24)
    _timber(surface, y, z)
    _bell(surface, y + 128, z)
    _canopy(surface, _Roof(y + 224, z + 263, 626, 182, 106, 83, 20))
    _canopy(surface, _Roof(y + 224, z + 401, 419, 128, 100, 65, 15))
