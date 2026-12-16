"""Fossils and mineral outcrops in the highland tree breaks."""

from __future__ import annotations

from collections.abc import Sequence
from math import cos, exp, hypot, pi, sin, tau
from typing import TYPE_CHECKING

from lair_relief import WATER

if TYPE_CHECKING:
    from court import Color, P, Surface
    from lair import LairArt

ATLAS = "materials/stamina_lab/lair_fossils.vmat"
GLOW = "materials/stamina_lab/fortress_lens.vmat"
_TILES = {"skull": (0., 0.), "pool": (.5, 0.), "cliff": (0., .5), "bone": (.5, .5)}


def tile(name: str, u: float, v: float) -> tuple[float, float]:
    x, y = _TILES[name]
    return x + .008 + .484 * u, y + .008 + .484 * v


def _cross(a: P, b: P) -> P:
    return a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]


def _unit(a: P) -> P:
    length = hypot(*a)
    if length < 1.e-6:
        raise ValueError(f"Collapsed fossil profile {a}")
    return a[0] / length, a[1] / length, a[2] / length


def _bone(s: Surface, spine: Sequence[tuple[float, float, float, float]], *,
          tint: Color = (.88, .86, .73), sides: int = 7) -> None:
    """Sweep an oval through the joints. Carry the grain along the whole curve."""
    rings: list[list[tuple[P, P]]] = []
    across = (0., 0., 1.)
    for i, (x, y, z, radius) in enumerate(spine):
        a = spine[max(0, i - 1)]
        b = spine[min(len(spine) - 1, i + 1)]
        axis = _unit((b[0] - a[0], b[1] - a[1], b[2] - a[2]))
        if i == 0 and abs(axis[2]) > .8:
            across = (0., 1., 0.)
        up = _unit(_cross(axis, across))
        across = _cross(up, axis)
        ring = []
        for j in range(sides):
            theta = tau * j / sides
            c, d = cos(theta), .82 * sin(theta)
            normal = (c * across[0] + d * up[0], c * across[1] + d * up[1], c * across[2] + d * up[2])
            point = (x + radius * normal[0], y + radius * normal[1], s.z + z + radius * normal[2])
            ring.append((point, _unit(normal)))
        rings.append(ring)
    for i, (a, b) in enumerate(zip(rings, rings[1:])):
        for j in range(sides):
            k = (j + 1) % sides
            corners = (a[j], a[k], b[k], b[j])
            face = s.panel([p for p, _ in corners], ATLAS, tint)
            for n, ((_, data), (_, normal)) in enumerate(zip(face.corners, corners, strict=True)):
                u = (j + int(n in (1, 2))) / sides
                v = (i + int(n >= 2)) / (len(rings) - 1)
                data["uv0"] = tile("bone", u, 1 - v)
                data["normal"] = normal
                light = (.48 + .52 * min(1., v * 3.1)) * (.84 + .16 * normal[2])
                data["tint"] = (tint[0] * light, tint[1] * light, tint[2] * light, 1.)
    # The base is embedded in the strata or in the skull.
    cap = s.panel([p for p, _ in rings[-1]], ATLAS, tint)
    for j, (_, data) in enumerate(cap.corners):
        data["uv0"] = tile("bone", .5 + .12 * cos(tau * j / sides), .5 + .12 * sin(tau * j / sides))


def _skull(s: Surface) -> None:
    """Relief of the great beast, tilted towards the camera on the northern lip."""
    # Pixel coordinates on the 1254-square master. Each row clips the silhouette
    # at its cheeks, brow, nasal ridge or snout, including the two orbital hollows.
    cx, cy = -19, 1160

    def point(u: float, v: float) -> P:
        x = u - 314
        bone = 152 - .19 * v + 34 * (1 - (x / 314) ** 2)
        bone -= 16 * exp(-((abs(x) - 127) / 58) ** 2 - ((v - 147) / 52) ** 2)
        bone += 22 * exp(-(x / 80) ** 2 - ((v - 311) / 144) ** 2)
        return (cx + .68 * x + .097 * v, cy - .62 * v + .075 * x, s.z + bone)

    rows = []
    for v, left in ((13, 118), (36, 55), (82, 36), (143, 17), (186, 27), (225, 21),
                    (277, 49), (335, 83), (392, 125), (439, 161), (474, 216), (503, 266)):
        rows.append([(left + (628 - 2 * left) * t, v) for t in (0., .14, .29, .41, .5, .59, .71, .86, 1.)])
    for back, front in zip(rows, rows[1:]):
        for i in range(len(front) - 1):
            uv = (front[i], front[i + 1], back[i + 1], back[i])
            face = s.panel([point(u, v) for u, v in uv], ATLAS, (.93, .93, .89))
            for (_, data), (u, v) in zip(face.corners, uv, strict=True):
                data["uv0"] = (u / 1254, v / 1254)

    # The sides recede under the bone, casting a dark cleft over the fangs.
    contour = rows[-1][:-1] + [r[-1] for r in rows[:0:-1]] + rows[0][:0:-1] + [r[0] for r in rows[:-1]]
    for i, uv in enumerate(contour):
        x, y, z = point(*contour[i - 1])
        a, b, h = point(*uv)
        base = s.z - 31
        side = s.panel(((x, y, z), (.83 * x + .17 * cx, y + 34, base),
                        (.83 * a + .17 * cx, b + 34, base), (a, b, h)), ATLAS, (.34, .29, .23))
        for (_, data), (u, v) in zip(side.corners, ((0., 0.), (0., 1.), (.16, 1.), (.16, 0.)), strict=True):
            data["uv0"] = tile("bone", u, v)

    for sign in (-1, 1):
        # Swept horns, with one shorter, broken crown.
        horn = [(145, -34, 128, 45), (183, -12, 144, 41), (223, 28, 158, 33),
                (259, 44, 182, 26), (285, 41, 214, 18), (305, 24, 242, 11)]
        if sign < 0:
            horn.extend(((315, -13, 266, 6), (311, -47, 282, 1.8)))
        _bone(s, [(cx + sign * x, cy + y, z, r) for x, y, z, r in horn], sides=9)
        for x, y, length, radius in ((39, 469, 59, 12), (88, 444, 99, 19), (138, 402, 63, 12),
                                     (170, 348, 60, 11), (207, 296, 48, 9)):
            px, py, pz = point(314 + sign * x, y)
            _bone(s, [(px + sign * dx, py - depth * length, pz - s.z - length * drop, radius * width)
                      for dx, depth, drop, width in ((0, 0., .04, 1.), (2, .30, .16, .95),
                                                    (1, .53, .42, .69), (-4, .72, .65, .42),
                                                    (-9, .88, .81, .085))], sides=6)

    for x in (189, 443):
        px, py, pz = point(x, 143)
        # Bright pinpoints sit just in front of the recessed orbit.
        iris = s.panel(((px - 4.5, py, pz + 6), (px, py - 4, pz + 5),
                        (px + 4.5, py, pz + 6), (px, py + 4, pz + 7)), GLOW, (1., .42, .04))
        iris.corners[-1][1]["tint"] = (1., .94, .63, 1.)


def _ledge(s: LairArt, x: float, y: float, rx: float, ry: float, h: float, yaw: float) -> None:
    """Tumbled, undercut shale with a broken crown and roots on its outside face."""
    base = s.level(x, y)
    if base is None:
        return
    n = 9
    phase = x * .014 - y * .026
    c, d = cos(yaw), sin(yaw)
    rings = []
    for j, (width, height) in enumerate(((1., -62), (.89, h * .69), (.67, h))):
        ring = []
        for i in range(n):
            theta = tau * i / n
            r = width * (1 + .14 * sin(i * 2.63 + phase) + .07 * cos(j + i * 4.1))
            u, v = r * rx * cos(theta), r * ry * sin(theta)
            px, py = x + c * u - d * v, y + d * u + c * v
            ground = s.level(px, py)
            # The crown overhangs the north rim. Elsewhere bury the skirt
            # in the actual hillside and let the upper rock follow the grade.
            if ground is None:
                if abs(x) > 230 or y < 925:
                    return
                ground = base
            z = ground + height + h * (.14 * sin(i * 1.73 + phase) + .12 * cos(theta))
            ring.append((px, py, z))
        rings.append(ring)
    for j, (lower, upper) in enumerate(zip(rings, rings[1:])):
        for i in range(n):
            k = (i + 1) % n
            shade = (.44, .54, .52) if j == 0 else (.86, .94, .89)
            face = s.panel((lower[i], lower[k], upper[k], upper[i]), ATLAS, shade)
            for a, (_, data) in enumerate(face.corners):
                data["uv0"] = tile("cliff", (i + int(a in (1, 2))) / n, 1 - .5 * (j + int(a >= 2)))
    peak = (x, y, base + h * 1.12)
    for i, p in enumerate(rings[-1]):
        face = s.panel((peak, rings[-1][i - 1], p), ATLAS, (.76, .86, .77))
        for (px, py, _), data in face.corners:
            scale = .42 / max(rx, ry)
            data["uv0"] = tile("cliff", .5 + scale * (px - x), .5 - scale * (py - y))


def _rib_banks(s: LairArt) -> None:
    """Arc fragments of a spine out of the ground beside existing stands of trees."""
    # Base of spine, direction along it, bone count, spread and rib height.
    for x, y, angle, count, spread, height in (
        (-786, 283, .91, 4, 47, 83), (786, 508, -2.02, 4, 48, 73),
        (-473, 556, .30, 3, 42, 63), (959, -316, -1.27, 4, 45, 54),
        (-668, -642, 1.07, 3, 45, 51), (-1284, 601, -.48, 3, 51, 71),
        (-329, -1080, 3.47, 3, 57, 48),
    ):
        ux, uy = cos(angle), sin(angle)
        for i in range(count):
            bx = x + ux * i * spread
            by = y + uy * i * spread
            base = s.site(bx, by, 24)
            if base is None:
                continue
            extent = height * (1.1 - .095 * i + .08 * cos(i * 4.7))
            # The root and tip both curve into the field. Intermediate joints
            # push outward so silhouettes read as ribs from above.
            spine = []
            for along, inward, up, r in (
                (0, 0, -.16, .17), (.03, -.09, .29, .145), (.07, .04, .71, .141),
                (.13, .32, .94, .117), (.24, .69, 1., .087),
                (.37, .98, .87, .052), (.42, 1.14, .69, .012),
            ):
                spine.append((bx + extent * (ux * along + uy * inward),
                              by + extent * (uy * along - ux * inward), base - s.z + extent * up, extent * r))
            _bone(s, spine, sides=6)


def _seep(s: LairArt, x: float, y: float, rx: float, ry: float, angle: float) -> None:
    """Shallow wet rock depressions. A few wet edges catch the cyan glow."""
    base = s.site(x, y, rx)
    if base is None:
        return
    offset = 3.3 if abs(x) < 228 else 1.2
    n = 17
    c, d = cos(angle), sin(angle)
    lip, bed = [], []
    for j in range(n):
        a = tau * j / n
        r = 1 + .21 * cos(3 * a + x) + .12 * sin(7 * a + y)
        u, v = r * rx * cos(a), r * ry * sin(a)
        dx, dy = c * u - d * v, d * u + c * v
        outer = s.level(x + dx, y + dy)
        inner = s.level(x + .90 * dx, y + .90 * dy)
        # A puddle only collects on a nearly level shelf. Submerge the
        # outside edge in the local stone instead of spanning a slope.
        if outer is None or inner is None or min(outer, inner) <= WATER or abs(outer - base) > 4:
            return
        lip.append((x + dx, y + dy, outer + offset - 2.25))
        bed.append((x + .90 * dx, y + .90 * dy, inner + offset + .76))
    for i in range(n):
        face = s.panel(((x, y, base + offset + .8), bed[i - 1], bed[i]), ATLAS, (.67, .92, .91))
        for (px, py, _), data in face.corners:
            scale = .34 / max(rx, ry)
            data["uv0"] = tile("pool", .5 + (px - x) * scale, .5 - (py - y) * scale)
        level = .21 + .79 * max(0., cos(i * 1.8 + y))
        s.panel((lip[i - 1], lip[i], bed[i], bed[i - 1]), GLOW, (.036, .49 * level, .43 * level))


def _geodes(s: LairArt) -> None:
    """Two cool mineral colours tie the flanking camps to the mist below."""
    for i, (x, y, height) in enumerate((
        (-223, 966, 90), (212, 952, 103), (-693, 473, 73), (611, 476, 59),
        (-922, -189, 48), (840, -391, 60), (484, -775, 55), (-1284, 494, 56),
    )):
        base = s.site(x, y, 44)
        if base is None:
            continue
        top = (.51, .95, .76) if x < 0 else (.39, .82, 1.)
        for j, scale in enumerate((1., .66, .42)):
            angle = i * 1.8 + j * 2.12
            dx, dy = cos(angle), sin(angle)
            h, r = height * scale, height * .16 * scale
            root = s.level(x + dx * 13, y + dy * 13)
            if root is None or root <= WATER:
                continue
            rings = []
            for drift, radius, z in ((13, r, root - r - 6), (16 + .17 * h, r * .78, root + .73 * h)):
                rings.append([(x + dx * drift + radius * cos(k * tau / 5),
                               y + dy * drift + radius * sin(k * tau / 5), z) for k in range(5)])
            tip = (x + dx * (16 + .32 * h), y + dy * (16 + .32 * h), root + h)
            low, high = rings
            for k in range(5):
                light = .72 + .26 * cos(angle + k * 2.15)
                side = s.panel((low[k - 1], low[k], high[k], high[k - 1]), GLOW, (.02, .16, .19))
                for n, value in ((2, .47), (3, .81)):
                    side.corners[n][1]["tint"] = (*(c * light * value for c in top), 1.)
                s.panel((high[k - 1], high[k], tip), GLOW, tuple(c * light for c in top))


def _vertebrae(s: LairArt) -> None:
    """Broken runs of vertebrae. Each joint has its own saddle and paired processes."""
    for x, y, yaw, count, step in (
        (788, 792, .64, 6, 43), (-1092, 852, -.31, 4, 39), (-361, -1138, 2.12, 5, 37),
    ):
        for i in range(count):
            angle = yaw + .24 * sin(i * .84)
            dx, dy = cos(angle), sin(angle)
            z = s.site(x, y, 35)
            if z is not None:
                # Sink both end faces in the turf. The flared collars and
                # pinched waist emerge a little less with each successive disc.
                r = step * (.51 - .035 * i)
                disc = []
                for t, rise, width in ((-.52, -.51, .19), (-.34, .18, 1.), (-.11, .13, .70),
                                       (.14, .11, .69), (.33, .16, .95), (.52, -.51, .19)):
                    px, py = x + dx * t * step, y + dy * t * step
                    ground = s.level(px, py)
                    if ground is None:
                        break
                    disc.append((px, py, ground - s.z + r * rise, width * r))
                else:
                    _bone(s, disc, sides=6)
                    for side in (-1, 1):
                        _bone(s, [
                            (x - dy * side * reach * r, y + dx * side * reach * r,
                             z - s.z + up * r, width * r)
                            for reach, up, width in ((.33, -.29, .45), (1., .49, .31), (1.72, .62, .08))
                        ], sides=5, tint=(.77, .77, .65))
            x += dx * step
            y += dy * step


def _den(s: LairArt) -> None:
    """A low animal burrow cut into the west hillside under a pair of ancient ribs."""
    for x, y in ((-935, 1019), (-969, 946), (-1174, 863)):
        if s.site(x, y, 138) is not None:
            break
    else:
        return
    # Skin the crown from its buried back edge forward to a dark throat.
    # Sample each station on the ground so the entrance tilts with the hill.
    rows = []
    for i in range(13):
        a = i * pi / 12
        fault = cos(i * 2.91) + .42 * sin(i * 1.83)
        row = []
        for half, setback, rise, lift in ((143, 125, 0, -22), (145, 44, 104, -14),
                                           (118, -24, 99, -13), (89, -47, 76, -9), (69, -21, 53, -8)):
            px = x + (half + 6 * fault) * cos(a)
            py = y + setback + .42 * rise * sin(a)
            ground = s.level(px, py)
            if ground is None or ground <= WATER:
                return
            row.append((px, py, ground + lift + rise * (1 + .085 * fault) * sin(a)))
        rows.append(row)
    floor = s.level(x, y - 25)
    if floor is None:
        return
    center = (x, y - 25, floor - 6)
    colors = ((.56, .74, .53), (.82, .88, .68), (.62, .68, .47), (.18, .24, .24))
    for i, (left, right) in enumerate(zip(rows, rows[1:])):
        for j, tint in enumerate(colors):
            face = s.panel((left[j], right[j], right[j + 1], left[j + 1]), ATLAS, tint)
            for k, (_, data) in enumerate(face.corners):
                data["uv0"] = tile("cliff", (i + int(k in (1, 2))) / 12, (j + int(k >= 2)) / 4)
        s.panel((center, left[-1], right[-1]), GLOW, (.008, .015, .019))
    # Amber eyes set into the recess. The two sides of the arch each carry
    # a single rib, embedded along the shoulder of the opening.
    for sign in (-1, 1):
        px = x + sign * 11
        s.panel(((px - 4, y - 20, floor + 18), (px, y - 22, floor + 16),
                 (px + 4, y - 20, floor + 18), (px, y - 18, floor + 20)), GLOW, (.98, .45, .05))
        arc = []
        for i, r in enumerate((16, 13, 11, 8, 5, 1.4)):
            px, py, pz = rows[i if sign > 0 else 12 - i][2]
            arc.append((px, py - 4, pz - s.z + 3, r))
        _bone(s, arc, tint=(.71, .72, .64), sides=6)


def add_fossils(s: LairArt) -> None:
    """The main skeleton crowns the join, clear of the camp mouths and ward hills."""
    for x, y, rx, ry, h, angle in (
        (-16, 1064, 263, 189, 93, -.28), (-201, 1026, 116, 79, 58, -.84),
        (205, 1039, 97, 61, 51, .98), (29, 948, 196, 128, 45, .16),
    ):
        _ledge(s, x, y, rx, ry, h, angle)
    _skull(s)
    for x, y, angle in ((-749, 350, .96), (749, 460, 1.12), (-466, 580, .21),
                        (981, -353, 1.67), (-649, -621, 1.11), (-1248, 586, -.51)):
        if s.site(x, y, 71) is not None:
            _ledge(s, x, y, 115, 59, 29, angle)
    _rib_banks(s)
    _geodes(s)
    _vertebrae(s)
    _den(s)
    for x, y, rx, ry, angle in (
        (-612, 424, 71, 30, .65), (635, 398, 77, 35, .51), (89, 669, 86, 25, 1.15),
        (-84, -499, 64, 26, .92), (-1106, 531, 72, 32, .35), (876, -472, 61, 27, -.74),
    ):
        _seep(s, x, y, rx, ry, angle)
