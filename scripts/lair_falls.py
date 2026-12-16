"""Water ribbons following the actual cliff lip, from the springs down to the abyss."""
from __future__ import annotations

from math import atan2, cos, degrees, dist, radians, sin, tau

from arcade_linux.mapgen import home_sanctuary_vmap as hs
from court import Surface, WHITE
from lair_fossils import ATLAS, tile
from lair_relief import BED, DECK, FEEDER_LIP, FEEDER_SHORE, FEEDER_Y, RIVER_WATER, WATER, offset

_CURRENT = "materials/models/effects/riverflow.vmat"


def _prop(entities, model, origin, yaw, scale, color, *, pitch=0):
    entities.append(hs.make_entity_spec("prop_static", origin, {
        "model": model + ".vmdl", "solid": "0", "baketoworld": "1",
        "disableshadows": "1", "rendertocubemaps": "0", "rendercolor": color,
    }, angles=(pitch, yaw, 0), scales=scale))


def _mist(entities, origin, yaw):
    entities.append(hs.make_entity_spec("info_particle_system", origin, {
        "effect_name": "particles/world_environmental_fx/map_riverflow_waterfall_splash_mist_small.vpcf",
        "start_active": "1", "snapshot_file": "",
    }, angles=(0, yaw, 0)))


def _ribbon(s, columns, weights, *, stone=False):
    """Keep texture travel continuous from the horizontal approach into the drop.
    The recessed wet shelf stops the luminous cliff backdrop showing through.
    """
    rows = []
    for i, column in enumerate(columns):
        u = i / (len(columns) - 1)
        edge = min(1., 9 * u, 9 * (1 - u))
        variation = .81 + .14 * cos(37 * u) + .05 * sin(18 * u)
        run = 0.
        strip = []
        for j, (point, value) in enumerate(zip(column, weights, strict=True)):
            if j:
                run += dist(column[j-1], point)
            if stone:
                uv = tile("pool", .05 + .9 * u, .04 + .90 * j / (len(column) - 1))
                tint = (.48 * value, .76 * value, .83 * value, 1.)
            else:
                # The stock scroll direction is -V. A gradual phase offset
                # leaves separate streaks in the fastest part of the current.
                uv = (u, run / 396 + .055 * sin(u * 13))
                light = edge * variation * value
                tint = (.66 * light, .90 * light, light, light)
            strip.append((point, uv, tint))
        rows.append(strip)

    for a, b in zip(rows, rows[1:]):
        for j in range(len(a) - 1):
            for triangle in ((a[j], a[j+1], b[j]), (b[j+1], b[j], a[j+1])):
                face = s.panel([p for p, _, _ in triangle], ATLAS if stone else _CURRENT, WHITE)
                for (_, data), (_, uv, tint) in zip(face.corners, triangle, strict=True):
                    data.update(uv0=uv, tint=tint)


def _shelf(s, entities, ground, x, y, angle, width, reach, height, *, cliff=False, ivy=0):
    """A rooted rock shelf. The submerged edge shares its bed with the terrain."""
    hit = ground(x, y)
    if not hit:
        return
    z = hit[0]
    c, d = cos(radians(angle)), sin(radians(angle))
    phase = x / 43 + y / 71
    rings = []
    # Local +X faces downstream. The lower courses bite into the cliff,
    # while the top shelves project over the cascading water.
    for drift, scale, h in ((-12, .91, -317 if cliff else -61),
                            (8, 1., -28), (12, .91, .54 * height), (0, .66, height)):
        ring = []
        for i in range(8):
            a = tau * i / 8 + .17
            r = scale * (1 + .13 * cos(phase + 2.26 * i) + .08 * sin(4.7 * i))
            u, v = drift + reach * r * cos(a), width * r * sin(a)
            px, py = x + c * u - d * v, y + d * u + c * v
            lift = .14 * height * sin(phase + i * 1.96) - .10 * height * cos(a)
            ring.append((px, py, z + h + lift))
        rings.append(ring)
    for j, (bottom, top) in enumerate(zip(rings, rings[1:])):
        for i in range(8):
            k = (i + 1) % 8
            colors = ((.32, .47, .51), (.53, .64, .60), (.69, .79, .64))
            face = s.panel((bottom[i], bottom[k], top[k], top[i]), ATLAS, colors[j])
            for n, (_, attrs) in enumerate(face.corners):
                attrs["uv0"] = tile("cliff", (i + int(n in (1, 2))) / 8, 1 - (j + int(n >= 2)) / 3)
    crown = (x, y, z + height * 1.04)
    for i, p in enumerate(rings[-1]):
        face = s.panel((crown, rings[-1][i-1], p), ATLAS, (.74, .83, .67))
        for (px, py, _), attrs in face.corners:
            span = max(width, reach)
            attrs["uv0"] = tile("cliff", .5 + .48 * (px - x) / span, .5 - .45 * (py - y) / span)
    if ivy:
        _prop(entities, "maps/journey_assets/props/foliage/journey_ivy005",
              (x, y, crown[2] - 6), angle + 31, (.58, .54, .58), "148 177 118")
        if cliff:
            # The stock hanging ivy has its long edge on local X, with
            # the leaf curtain extending towards -Y and down from its stem.
            _prop(entities, f"maps/ti10_assets/bushes/ivy_ti10_0{ivy}",
                  (x, y, crown[2] - 11), angle + 90, (.42, .65, .87), "113 160 128")
            _prop(entities, "models/props_cave/cave_roots_02",
                  (x + .79 * reach * c, y + .79 * reach * d, z - 73), angle,
                  (.54, .75, .48), "93 122 104")


def _outlet(s, entities, contour, ground, normal, center, water):
    """Project the actual polygon into across-stream and downstream coordinates.
    The southern bank is oblique and its two shoulders can differ by hundreds
    of units in Y. Each strip starts on its own section of the cut.
    """
    nx, ny = normal
    rim = [(nx * y - ny * x, nx * x + ny * y) for x, y in contour]

    def edge(t):
        return max(u + (t - a) * (v - u) / (b - a)
                   for (a, u), (b, v) in zip(rim, rim[1:] + rim[:1])
                   if a != b and min(a, b) <= t <= max(a, b))

    def point(t, along, z):
        d = edge(t) + along
        return nx * d - ny * t, ny * d + nx * t, z

    def bank(sign):
        # Find the exact wet span on the bank, independent of the width
        # farther up the channel. The water sits 16 units above the bed.
        previous = center
        for i in range(1, 45):
            t = center + sign * 8 * i
            x, y, _ = point(t, 0, water)
            if DECK + offset(x, y) >= water:
                for _ in range(6):
                    mid = (previous + t) * .5
                    x, y, _ = point(mid, 0, water)
                    if DECK + offset(x, y) >= water:
                        t = mid
                    else:
                        previous = mid
                return previous
            previous = t
        raise ValueError(f"No dry bank at waterfall {normal}, side {sign}")

    left, right = bank(-1), bank(1)
    # Keep every corner of the original land contour in the ribbon.
    knots = [left, *sorted({t for t, _ in rim if left < t < right}), right]
    stations = []
    for a, b in zip(knots, knots[1:]):
        count = max(1, round((b - a) / 19))
        stations.extend(a + (b - a) * i / count for i in range(count))
    stations.append(right)
    shelf, current = [], []
    for t in stations:
        fault = .67 * sin(t / 19) + .33 * cos(t / 37)
        shelf.append([point(t, d, water + h) for d, h in (
            (-18, -6), (0, -1), (21, -1), (42, -8), (57 + 3 * fault, -23),
            (68 + 7 * fault, -60), (39, -113), (-18, -166),
        )])
        current.append([point(t, d + spread * fault, water + h) for d, h, spread in (
            (-96, 1.2, 0), (-51, 1.7, 0), (-14, 2.1, 0), (12, 3.1, 1),
            (31, 1, 2), (49, -6, 3), (64, -21, 4), (79, -53, 6), (96, -123, 10),
            (116, -235, 13), (143, -431, 19), (168, -655, 26), (184, -903, 34),
        )])
    _ribbon(s, shelf, (1., 1., 1., .86, .72, .56, .26, .12), stone=True)
    _ribbon(s, current, (0., .20, .58, .85, 1., .96, .82, .78, .68, .58, .41, .18, 0.))

    yaw = degrees(atan2(ny, nx))
    south = ny < 0
    for sign, t in ((-1, left), (1, right)):
        for along, back, w, reach, h, ivy in ((32, 24, 72, 81, 46, 8), (101, 43, 82, 102, 62, 6),
                                             (7, 59, 39, 38, 21, 0)):
            x, y, _ = point(t + sign * along, -back, water)
            _shelf(s, entities, ground, x, y, yaw + sign * 11, w, reach,
                   h * (.87 if sign < 0 else 1.), cliff=True, ivy=ivy)

    # A wider, quietly moving surface carries the fast strands. Native
    # splashes sit on its crest, aligned with the local bend in the rim.
    for i, u in enumerate((.21, .53, .82) if south else (.26, .71)):
        t = left + u * (right - left)
        slope = (edge(t + 20) - edge(t - 20)) / 40
        turn = yaw - degrees(atan2(slope, 1)) * .65
        _prop(entities, f"models/effects/waterfall_splash_small_0{i}", point(t, 20, water + 4), turn,
              (1.21, 1.09, 1.04), "179 215 227")
        _prop(entities, "models/effects/waterfall_pour_smooth_ext_01", point(t, 35, water - 171), turn,
              (1.22, 1.37 if south else 1., 1.29), "162 204 224")
    # The cave sheet's bend is centred 46 units downstream and 8 up.
    # Its broad, tapering tail reaches the mist without a detached second drop.
    for u in ((.33, .71) if south else (.48,)):
        t = left + u * (right - left)
        _prop(entities, "models/effects/waterfall_cave_02", point(t, -3, water - 27), yaw,
              (1.13, 1.55 if south else 1.81, 2.97), "166 201 219", pitch=-7)
    _mist(entities, point(center, 203, water - 778), yaw)


def _springs(s, entities, ground):
    """Wrap the shorter playable pours over the two sloping beds."""
    z = RIVER_WATER
    for east in (False, True):
        current = []
        for k in range(-5, 6):
            fraction = k / 5
            if east:
                # Seat the moving water on the same grade units traverse.
                points = []
                for t, w in ((-.62, 48), (-.31, 53), (0., 52), (.21, 51), (.46, 48),
                             (.77, 54), (1., 63), (1.16, 69), (1.29, 72)):
                    x = FEEDER_LIP + t * (FEEDER_SHORE-FEEDER_LIP)
                    y = FEEDER_Y - fraction * w
                    h = DECK + offset(x, y) + WATER - BED
                    points.append((x, y, max(z, min(WATER, h)) + 1.5))
            else:
                section = ((876, DECK, 42), (850, DECK - 25, 49), (831, DECK - 48, 47),
                           (808, z + 45, 50), (790, z + 25, 51), (774, z + 10, 55),
                           (757, z + 2, 63), (732, z + 1, 69), (705, z + 1, 75))
                points = [(fraction * w, y, h) for y, h, w in section]
            current.append(points)
        _ribbon(s, current, (0., .24, .61, .83, .85, .72, .54, .23, 0.))

    for x, y, angle, width, reach, height, ivy in (
        (355, -465, 171, 49, 61, 43, 8), (319, -609, 194, 48, 64, 51, 6),
        (271, -480, 164, 32, 42, 34, 0), (235, -611, 178, 39, 52, 33, 8),
        (401, -597, 213, 37, 51, 20, 0), (437, -435, 201, 49, 55, 22, 0),
        (-81, 815, -74, 41, 54, 29, 8), (87, 837, -105, 47, 66, 26, 6),
    ):
        _shelf(s, entities, ground, x, y, angle, width, reach, height, ivy=ivy)
    for model, x, y, yaw, scale, color in (
        ("pour_smooth_ext_00", 0, 831, -90, (1.48, 1.04, (DECK+8-z)/139), "201 237 246"),
        ("pour_fast_00", 12, 838, -93, (1.45, 1.12, (DECK+5-z)/130), "190 222 229"),
        ("splash_small_03", 7, 765, -87, (1.33, 1.49, 1.16), "220 248 251"),
        ("contact_radial_01", 0, 746, -90, (.83, .59, 1), "159 202 212"),
        ("pour_smooth_ext_00", FEEDER_LIP, FEEDER_Y, 180, (2.72, .81, (WATER+9-z)/139), "173 221 232"),
        ("pour_fast_00", FEEDER_LIP+5, FEEDER_Y-6, 182, (2.89, .85, (WATER+6-z)/130), "193 228 242"),
        ("splash_small_00", FEEDER_SHORE, FEEDER_Y-2, 174, (1.10, 1.02, .89), "202 233 240"),
        ("contact_radial_02", FEEDER_SHORE-17, FEEDER_Y, 180, (.74, 1.14, 1), "161 202 213"),
    ):
        _prop(entities, "models/effects/waterfall_" + model,
              (x, y, z + (3 if "splash" in model else -4)), yaw, scale, color)


def add_falls(doc, ids, arena, entities, contour, ground):
    """Two solid-looking crests and four flowing surfaces, all collision free."""
    s = Surface(arena)
    _outlet(s, entities, contour, ground, (0, -1), 0, RIVER_WATER)
    _outlet(s, entities, contour, ground, (-1, 0), 208, WATER)
    _springs(s, entities, ground)
    return [s.write(doc, ids, "sl_lair_falls", solid=False)]
