"""Reed beds, floating lotuses and native wildlife at the highland waterline."""

from __future__ import annotations

from collections.abc import Callable
from math import atan2, cos, degrees, radians, sin
from typing import Any

from arcade_linux.mapgen import home_sanctuary_vmap as hs
from lair_relief import POOLS, RIVER_WATER, WATER, river_axis

_JOURNEY = "maps/journey_assets/props/foliage"
_POT = "models/props_consumables/balloons/frogling_balloon/water_creep_camp_fish_pot"
_PADS = "maps/ti10_assets/lilypads/lilypads_ti10_02"


def _outside_ford(x: float, y: float, radius: float) -> bool:
    # Include the horizontal footprint, projected onto the normal of the path.
    return abs(x) > 524 + radius or abs(y - .19 * x) > 155 + 1.02 * radius


def _static(entities: list[hs.SanctuaryEntitySpec], model: str, x: float, y: float, z: float,
            yaw: float, size: float, height: float, tint: str, *, roll: float = 0.) -> None:
    entities.append(hs.make_entity_spec(
        "prop_static", (x, y, z), {
            "model": model + ".vmdl", "solid": "0", "skin": "0", "rendercolor": tint + " 255",
            "rendertocubemaps": "0", "disableshadows": "1", "baketoworld": "1",
        }, angles=(0, yaw, roll), scales=(size, size, height),
    ))


def _floating(entities: list[hs.SanctuaryEntitySpec], model: str, x: float, y: float, z: float,
              yaw: float, size: float, tint: str) -> None:
    """Both animated lily groups use the same local-only native sequence."""
    entities.append(hs.make_entity_spec(
        "prop_dynamic_clientside", (x, y, z), {
            "model": model + ".vmdl", "solid": "0", "skin": "0", "rendercolor": tint + " 255",
            "rendertocubemaps": "0", "disableshadows": "1", "createnavobstacle": "0",
            "idleanim": "float1", "defaultanim": "float1", "use_animgraph": "0",
            "randomizecycle": "1", "animateonserver": "0", "idleanimationloopmode": "ANIM_LOOP_MODE_LOOPING",
        }, angles=(0, yaw, 0), scales=(size, size, size),
    ))


def _clump(entities: list[hs.SanctuaryEntitySpec],
           ground: Callable[[float, float], tuple[float, float] | None],
           clear: Callable[[float, float, float], bool],
           x: float, y: float, water: float, angle: float, rock: int, reeds: float) -> None:
    """Group a broken shelf, trailing leaves and a patch of reeds on one waterline.
    Positive distances go up the bank. The reed sign picks the end of the shelf.
    """
    dx, dy = cos(radians(angle)), sin(radians(angle))
    hand = 1 if reeds >= 0 else -1

    def foot(up: float, along: float, radius: float) -> tuple[float, float, float] | None:
        px, py = x + dx * up - dy * along, y + dy * up + dx * along
        hit = ground(px, py)
        if not hit or not clear(px, py, radius) or not water - 17 <= hit[0] <= water + 38:
            return None
        return px, py, hit[0]

    # The long axis of the three angular river-edge meshes is local Y.
    # Sink the lower third into the bank. About 30–40 units remain above
    # water, with a low wind-swaying canopy tucked against the drier face.
    if rock:
        size, height, twist = {5: (.44, .31, 12), 6: (.48, .34, -22), 8: (.51, .32, 7)}[rock]
        base = foot(6, 0, 89)
        if base:
            px, py, z = base
            _static(entities, f"models/props_rock/riveredge_rock00{rock}a", px, py, min(water, z) - 19,
                    angle + twist * hand, size, height, "186 197 169" if x < 0 else "161 178 179")
            leaves = foot(34, -hand * 21, 64)
            if leaves:
                lx, ly, lz = leaves
                _static(entities, "models/props_nature/bush_00", lx, ly, max(lz-4, min(water, z)+12),
                        angle + 31 * hand, .77, .98, "187 209 148" if x < 0 else "162 185 147")
            if rock != 6:
                ivy = foot(9, -hand * 51, 53)
                if ivy:
                    ix, iy, iz = ivy
                    _static(entities, f"{_JOURNEY}/journey_ivy005", ix, iy, iz - 3,
                            angle - 67 * hand, .39, .48, "145 173 118")
    if not reeds:
        return
    # A cattail crown and an offset, shorter fan share the same wet pocket.
    # Re-sample both beds. The slope can rise by 20 units inside a single tuft.
    size = abs(reeds)
    span = hand * (54 if rock else 8)
    tall = foot(-14, span, 78 * size)
    if tall:
        px, py, z = tall
        _static(entities, "models/props_nature/cattails002", px, py, z - 6, angle + 51 * hand,
                size, size * .72, "193 184 127" if x < 0 else "198 170 114")
    fan = foot(-4, span + hand * 24, 72 * size)
    if fan:
        px, py, z = fan
        _static(entities, f"{_JOURNEY}/grass_river_02", px, py, z - 5, angle - 63 * hand,
                size * .54, size * .35, "139 162 95" if x < 0 else "157 160 105")


def add_banks(entities: list[hs.SanctuaryEntitySpec],
              ground: Callable[[float, float], tuple[float, float] | None],
              blocked: Callable[[float, float], bool], cfg: dict[str, Any]) -> None:
    """Resolve each art placement against the depressed walk surface at map build time."""
    starts = [cfg["commander"], *cfg["spawns"]]

    def clear(x: float, y: float, radius: float) -> bool:
        # The lower river slopes also cross the pond water elevation. Keep
        # the old tributary decorations off those slopes and the new fall.
        if abs(x - river_axis(y)) < 350 or (x - 360)**2 + (y + 560)**2 < (102 + radius)**2:
            return False
        return (_outside_ford(x, y, radius) and not blocked(x, y) and
                all((x - a)**2 + (y - b)**2 >= (165 + radius)**2 for a, b, _ in starts))

    def shore(x: float, y: float, outward: float, radius: float) -> tuple[float, float] | None:
        """Find the wet-to-dry crossing along the bank normal, accounting for the hills."""
        dx, dy = cos(radians(outward)), sin(radians(outward))
        previous = None
        for distance in range(-96, 97, 16):
            point = ground(x + dx * distance, y + dy * distance)
            if previous and point and previous[0] < WATER <= point[0]:
                t = distance - 16 * (point[0] - WATER) / (point[0] - previous[0])
                px, py = x + dx * t, y + dy * t
                if clear(px, py, radius):
                    return px, py
            previous = point
        return None

    # Keep open reaches between the planted bends. The long creek on the
    # east has two dry approaches, one beside the camp and one by the fall.
    for x, y, angle, rock, reed in (
        (-1191, 639, 151, 0, .66), (-1408, 449, 108, 5, -.65),
        (-1083, 399, 56, 6, .76), (-1001, 166, -31, 0, -.62),
        (-1266, 31, -84, 8, .51), (-1520, 5, -25, 0, -.57),
        (-1657, 0, 149, 6, -.71), (-1907, -114, 106, 5, 0),
        (990, 508, 164, 8, .64), (719, -133, -137, 0, .68),
        (1037, -122, -62, 6, -.72), (814, -221, -42, 8, 0),
        (508, -353, 166, 0, .61), (596, -510, -16, 5, -.53),
    ):
        edge = shore(x, y, angle, 36)
        if edge:
            _clump(entities, ground, clear, *edge, WATER, angle, rock, reed)

    # One discarded fish pot at the inlet, half buried as in the 7.42 camps.
    pot = shore(-1319, 506, 176, 40)
    if pot:
        _static(entities, _POT, *pot, WATER - 5, -131, .77, .77, "192 165 136")

    # The Journey pads have five bones and a looping float sequence. The
    # flowers share their pivot and sit just above the moving leaf planes.
    for x, y, yaw, scale, bloom in (
        (-1331, 363, 99, .49, 1), (-1434, 323, -12, .48, 0),
        (-1110, 237, -13, .44, 0), (-1198, 116, 53, .36, 0),
        (893, -99, 89, .41, 2), (1012, -71, 23, .42, 0), (787, -106, -24, .33, 0),
    ):
        # Fit the long axis of each raft into actual wet ground. Move it
        # inward if a gravel bar has shortened the available water surface.
        dx, dy = cos(radians(yaw)), sin(radians(yaw))
        cx, cy, _, _ = POOLS[0 if x < 0 else 1]
        length = 192 if bloom else 114
        for pull in (0., .18, .35):
            px, py = x + pull * (cx - x), y + pull * (cy - y)
            if not clear(px, py, (217 if bloom else 151) * scale):
                continue
            if any(not (hit := ground(px + scale * (a * dx - b * dy),
                                      py + scale * (a * dy + b * dx))) or hit[0] > WATER - 1
                   for a, b in ((0, 0), (-94, 0), (83, 0), (0, -length), (0, length))):
                continue
            z = WATER + 1.1 - (3.5 * scale if bloom else 0)
            if bloom:
                _floating(entities, f"{_JOURNEY}/lily_pads_journey_001", px, py, z, yaw, scale, "139 180 149")
                _static(entities, f"{_JOURNEY}/lotus_flower_journey_00{bloom}", px, py, z + 1.8,
                        yaw, scale, scale, "206 185 173")
            else:
                _static(entities, _PADS, px, py, z, yaw, scale, scale, "106 148 127")
            break

    # Match the stock ambient_creatures frog and its looping idle sequence.
    for x, y, outward in ((-1153, 48, -73), (1146, -34, -26), (393, -623, 166)):
        edge = shore(x, y, outward, 27)
        if edge:
            entities.append(hs.make_entity_spec(
                "ambient_creatures", (*edge, WATER - 1), {
                    "model": "models/props_wildlife/wildlife_frog001.vmdl",
                    "skin": "0", "solid": "0", "createnavobstacle": "0", "animateonserver": "0",
                    "use_animgraph": "0", "scriptedmovement": "0", "randomizecycle": "1",
                    "defaultanim": "wildlife_frog001_idle", "idleanim": "wildlife_frog001_idle",
                    "showatnight": "1", "showatday": "1", "show_in_fog": "0", "disableshadows": "1",
                    "rendercolor": "200 214 161", "renderamt": "255", "rendertocubemaps": "0",
                }, angles=(0, outward + 171, 0), scales=(1.03, 1.03, 1.03),
            ))
    # Each single-dragonfly graph already provides its own 48-unit flight offset.
    for x, y in ((-1220, 265), (899, -79)):
        hit = ground(x, y)
        if hit and hit[0] < WATER and clear(x, y, 72):
            entities.append(hs.make_entity_spec(
                "dota_world_particle_system", (x, y, WATER), {
                    "effect_name": "particles/world_creature_fx/dragonfly.vpcf", "start_active": "1",
                    "showatnight": "1", "showatday": "1", "show_in_fog": "0", "snapshot_file": "",
                },
            ))


def add_river_banks(entities: list[hs.SanctuaryEntitySpec],
                    ground: Callable[[float, float], tuple[float, float] | None],
                    blocked: Callable[[float, float], bool], cfg: dict[str, Any]) -> None:
    """Dress the lower river against its measured shoreline, leaving the ford open."""
    starts = [cfg["commander"], *cfg["spawns"]]

    def clear(x: float, y: float, radius: float) -> bool:
        # Leave the waterfall and the full diagonal crossing free of foliage,
        # including the ends of the longer shelves and floating leaf clusters.
        if not _outside_ford(x, y, radius) or (x > 0 and -730 - radius < y < -420 + radius):
            return False
        return (not blocked(x, y) and
                all((x - a)**2 + (y - b)**2 >= (165 + radius)**2 for a, b, _ in starts))

    def site(side: int, y: float, inset: float, radius: float) -> tuple[float, float, float] | None:
        # The grid triangles cut the bends at slightly different widths.
        # Measure from the channel outwards and rotate along the current.
        axis = river_axis(y)
        previous = ground(axis, y)
        for width in range(16, 369, 16):
            hit = ground(axis + side * width, y)
            if previous and hit and previous[0] < RIVER_WATER <= hit[0]:
                t = (hit[0] - RIVER_WATER) / (hit[0] - previous[0])
                x = axis + side * (width - 16 * t - inset)
                bed = ground(x, y)
                if bed is None or not clear(x, y, radius):
                    return None
                yaw = degrees(atan2(river_axis(y - 32) - river_axis(y + 32), 64))
                return x, bed[0], yaw
            previous = hit
        return None

    # Stagger the banks with tall rushes near the source and lower clumps by the ford.
    for side, y, rock, reeds in (
        (-1, 237, 6, -.56), (1, 306, 8, .53), (-1, 424, 5, .76),
        (1, 516, 6, .75), (-1, 658, 8, -.83), (1, 711, 5, 0.),
        (1, -230, 0, -.54), (-1, -310, 6, 0.), (1, -314, 5, .67),
        (-1, -490, 0, .66), (-1, -672, 8, -.75), (1, -845, 6, .64),
        (-1, -922, 5, .67), (-1, -1046, 0, .51),
    ):
        point = site(side, y, 0, 34)
        if point:
            x, _, yaw = point
            _clump(entities, ground, clear, x, y, RIVER_WATER, yaw + (180 if side < 0 else 0), rock, reeds)

    # Weathered wood caught between the stones, and a tipped wicker basket.
    # The long axes of the two washed-up branches run along local Y.
    for side, y, asset, inset, twist, size in (
        (-1, 544, "props_nature/log002", 6, 12, .68),
        (1, 439, "props_debris/bad_sticks002", 10, -21, .71),
        (-1, -821, "props_nature/log002", 8, -9, .51),
    ):
        point = site(side, y, inset, 95)
        if point:
            x, z, yaw = point
            _static(entities, f"models/{asset}", x, y, z - 4, yaw + twist, size, size, "150 135 118")
    basket = site(-1, 586, -20, 45)
    if basket:
        x, z, yaw = basket
        _static(entities, "models/props_debris/basket001", x, 586, z + 10, yaw + 11, .59, .59,
                "201 166 119", roll=77)

    # The stock water_edges shader scrolls on static geometry. Use short
    # sections, aligned to the bank, with clear water between them.
    for side, y, scale in ((-1, 406, .73), (1, 552, .78), (-1, -670, .88), (1, -844, .65),
                           (-1, 221, .74), (1, -218, .70)):
        point = site(side, y, 13, 123 * scale)
        if point:
            x, _, yaw = point
            _static(entities, "models/effects/water_edges_02", x, y, RIVER_WATER - 3,
                    yaw + (180 if side < 0 else 0), scale, scale, "185 201 212")

    # Midlane's five floating pads and their matching ripple stencil share
    # the same pivot, angle and size. Keep each raft out of the main current.
    for side, y, scale in ((-1, 435, .54), (1, 655, .49), (-1, -538, .51), (1, -876, .43)):
        point = site(side, y, 70, 258 * scale)
        if point is None:
            continue
        x, _, yaw = point
        c, s = cos(radians(yaw)), sin(radians(yaw))
        if any(not (p := ground(x + scale * (a*c - b*s), y + scale * (a*s + b*c)))
               or p[0] >= RIVER_WATER
               for a, b in ((-92, 0), (98, 0), (0, -192), (0, 147), (0, 0))):
            continue
        z = RIVER_WATER + 1.45 - 3.5 * scale
        _floating(entities, "models/props_nature/lily_pads001", x, y, z, yaw, scale, "173 205 171")
        _static(entities, "models/effects/lily_pads_edge_00", x, y, z, yaw, scale, scale, "139 170 174")

    # Twenty-vertex rafts nest in the sheltered sides of the reed beds.
    # Their short shadows sit within a unit of the surface at this scale.
    for side, y, size, twist in ((-1, 313, .38, -18), (1, 430, .43, 12), (1, 548, .36, 24),
                                 (-1, 615, .42, -7), (-1, -401, .40, 6), (-1, -649, .39, 19),
                                 (1, -291, .34, -9), (-1, -847, .35, 18)):
        point = site(side, y, 56, 151 * size)
        if point is None:
            continue
        x, _, yaw = point
        yaw += twist
        c, s = cos(radians(yaw)), sin(radians(yaw))
        if any(not (p := ground(x + size * (a*c - b*s), y + size * (a*s + b*c)))
               or p[0] >= RIVER_WATER - 1
               for a, b in ((-98, 0), (73, 0), (0, -90), (0, 114), (0, 0))):
            continue
        _static(entities, _PADS, x, y, RIVER_WATER + 1.1, yaw, size, size, "120 158 130")

    # The native fish idle fits under 16 units of water at these two scales.
    for y, drift, size in ((524, 119, .72), (570, 97, .61)):
        point = site(-1, y, drift, 32)
        if point is None or RIVER_WATER - point[1] < 15 * size + 2:
            continue
        x, z, yaw = point
        entities.append(hs.make_entity_spec(
            "ambient_creatures", (x, y, z + 2), {
                "model": "models/props_wildlife/wildlife_fish005.vmdl", "skin": "0", "solid": "0",
                "createnavobstacle": "0", "animateonserver": "0", "use_animgraph": "0",
                "defaultanim": "wildlife_fish005_idle", "idleanim": "wildlife_fish005_idle",
                "showatnight": "1", "showatday": "1", "show_in_fog": "0", "randomizecycle": "1",
                "rendercolor": "204 215 210", "renderamt": "255", "disableshadows": "1",
                "rendertocubemaps": "0",
            }, angles=(0, yaw + 88, 0), scales=(size, size, size),
        ))
