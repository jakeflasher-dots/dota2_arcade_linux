"""Broken shrines and cliff roosts around the two highlands."""

from __future__ import annotations

from collections.abc import Callable
from math import atan, cos, degrees, radians, sin

from arcade_linux.mapgen import home_sanctuary_vmap as hs
from lair_relief import DECK, HILLS, RIVER_BED, offset

_JOURNEY = "maps/journey_assets/props"
_TEMPLE = "maps/jungle_assets/temple"
_COLUMN = "maps/ti10_assets/column/column_ti10_01"
_STONE = "models/props_structures"
_CRANE = "maps/journey_assets/characters/journey_crane/crane"
_VULTURE = "models/props_wildlife/mesh/vulture001"
_SNAKE = "maps/jungle_assets/wildlife/snake/jungle_snake"
_LIMESTONE = "168 187 170"
_SLATE = "105 133 153"
_IRON = "143 133 147"
_RUST = "176 129 108"
_MOSS = "143 162 106"
_BASE = -674


def _broken_stair(entities: list[hs.SanctuaryEntitySpec], x: float, y: float, run: float,
                  blocked: Callable[[float, float], bool]) -> None:
    """Seat individual carved stones on the radial grade of the two northern hills."""
    west = x < 0
    inward = 1 if west else -1
    stone = (181, 175, 147) if west else (131, 142, 138)
    leaves = "152 181 116" if west else "148 127 95"

    def place(asset, a, b, z, scales, tint, yaw=0., *, pitch=0., roll=0., shadow=False):
        entities.append(hs.make_entity_spec(
            "prop_static", (a, b, z), {
                "model": asset + ".vmdl", "solid": "0", "skin": "0", "baketoworld": "1",
                "rendercolor": tint, "disableshadows": "0" if shadow else "1", "rendertocubemaps": "0",
            }, angles=(pitch, yaw, roll), scales=scales,
        ))

    # Native step widths from MDAT. These cut and split profiles have a
    # 66-unit tread depth and a pivot about 16 units below the high face.
    widths = {1: 76.78, 2: 102.09, 3: 90.88, 4: 135.15, 5: 164.87, 8: 90.04}
    courses = (
        ((3, 74), (4, 121)),
        ((4, 131), (2, 91)),
        ((8, 76), (1, 69), (3, 82)),
        ((2, 88), (5, 147)),
        ((1, 56), (4, 115), (3, 62)),
        ((5, 153), (1, 74)),
        ((2, 86), (3, 76), (8, 65)),
        ((4, 126), (2, 93)),
        ((3, 79), (5, 149)),
    )
    spacing = run * .076
    for i, pieces in enumerate(courses[::inward]):
        b = y - .97 * run + i * spacing
        edge = x + 7 * sin(i * 1.49 + inward) - (sum(w for _, w in pieces) + 3 * (len(pieces)-1)) / 2
        for j, (shape, width) in enumerate(pieces):
            phase = 1.7*i + 4.1*j + .74*inward
            a, py = edge + width/2, b + 2.8*cos(phase)
            edge += width + 3
            # Match the sideways fall at both ends of a long step. Keep
            # the tread nearly level up the hill so its chipped lip is visible.
            flip = (i + j + int(west)) % 2
            yaw = 180*flip + 2.7*sin(phase)
            u, v = cos(radians(yaw)) * width*.43, sin(radians(yaw)) * width*.43
            pitch = degrees(atan((offset(a-u, py-v) - offset(a+u, py+v)) / (.86*width)))
            height = DECK + offset(a, py) - 3.8 + 2.1*sin(phase)
            depth = spacing * (.98 + .08*cos(phase)) / 66
            tint = " ".join(str(round(c * (.96 + .09*cos(phase*1.23)))) for c in stone)
            place(f"{_STONE}/stair_step00{shape}", a, py, height,
                  (width / widths[shape], depth, .90), tint, yaw, pitch=pitch, roll=-3 if flip else 3)

    # A few broken returns and tucked-in plants mark the old sides. Keep
    # the debris out of the walking line and clear of existing trunks.
    for across, t, asset, yaw, size, sink in (
        (-140, .86, f"{_STONE}/stair_block002", 9, .71, 13),
        (-165, .79, "models/props_nature/fern003", 74, .66, 9),
        (146, .73, "models/props_nature/chipped_rocks002", -32, .93, 10),
        (158, .77, "models/props_nature/bush_00", 49, .58, 9),
        (-145, .55, f"{_STONE}/stair_block001", -17, .87, 3),
        (-135, .49, "models/props_nature/chipped_rocks004", 71, 1.16, 5),
        (148, .50, "models/props_nature/fern002", 8, .55, 9),
    ):
        a, b = x + across*inward, y - t*run
        if blocked(a, b):
            continue
        leaf = "fern" in asset or "bush" in asset
        tint = leaves if leaf else ("155 156 131" if west else "108 118 121")
        place(asset, a, b, DECK + offset(a, b) - sink, (size, size, size), tint, yaw*inward)

    # Each coal bowl begins 217.75 units above its native pivot. Key the
    # bowl into a broad coping block on a deep, upright stone pedestal.
    a, b = x + 161*inward, y - run*.43
    base = DECK + offset(a, b)
    tint = "189 175 140" if west else "147 142 131"
    place(f"{_STONE}/stair_block003", a, b, base-9, (.99, .98, .71), tint, 4*inward, shadow=True)
    cap = base - 9 + 78.27*.71 + 6
    place(f"{_STONE}/stair_block001", a, b, cap, (1.42, 1.10, .68), tint, 3*inward)
    pivot = cap + 16.31*.68 - 4 - 217.75*.50
    for variant in ("bowl_01", "bowl_coals_01"):
        place(f"{_TEMPLE}/temple_{variant}", a, b, pivot, (.50, .50, .50), "218 183 128")
    entities.append(hs.make_entity_spec("info_particle_system", (a, b, pivot + 131), {
        "effect_name": "particles/world_environmental_fx/fire_camp_01_flame.vpcf", "start_active": "1",
    }))


def _ford(entities: list[hs.SanctuaryEntitySpec]) -> None:
    """Two flights descending to the ford. Only the original grade carries units."""
    angle = atan(.19)  # Match the ramp axis used by lair_relief._channel.
    c, d = cos(angle), sin(angle)
    for side in (-1, 1):
        west = side < 0
        yaw = degrees(angle) - side * 90
        stone = "151 145 116" if west else "105 116 111"
        wet = "121 138 115" if west else "89 105 102"
        chip = "160 154 126" if west else "116 119 110"

        def place(model, run, across, height, scales, tint, twist=0., *,
                  pitch=0., roll=0., absolute=False, shadow=False, banked=False):
            x = side * (run*c - across*d)
            y = side * (run*d + across*c)
            z = height if absolute else DECK + offset(x, y) + height
            if banked:
                # Align the wide bases of the river plants to the local slope.
                a = radians(yaw + twist)
                u, v = 24 * cos(a), 24 * sin(a)
                pitch = -degrees(atan((offset(x+u, y+v) - offset(x-u, y-v)) / 48))
                roll = degrees(atan((offset(x-v, y+u) - offset(x+v, y-u)) / 48))
            entities.append(hs.make_entity_spec(
                "prop_static", (x, y, z), {
                    "model": f"models/{model}.vmdl", "solid": "0", "skin": "0",
                    "baketoworld": "1", "rendercolor": tint, "disableshadows": "0" if shadow else "1",
                    "rendertocubemaps": "0",
                }, angles=(pitch, yaw + twist, roll), scales=scales,
            ))
            return x, y, z

        # These native assemblies have five chipped rises. Their long
        # edges run along local X, with the low row at Y=-147 / -153.
        # Register their off-centre pivots and bank them into the bend.
        variant, center, width, tilt = ("b", 105, 1.23, .9) if west else ("c", 110, 1.18, 3.2)
        bearing = width * center
        place(f"props_structures/ramp_wall_cntr_001{variant}", 322, bearing * cos(radians(tilt)),
              RIVER_BED - 1 + bearing * sin(radians(tilt)), (width, 1.04, 1.), stone,
              pitch=tilt, absolute=True, shadow=True)

        # Break up the top landing and the submerged toe with individual
        # fragments. Each step pivots midway through its 33-unit thickness.
        for run, v, shape, length, depth, raised, twist in (
            (177, -106, 3, 1.03, .72, 12, -9), (168, -27, 1, .77, .70, 11, 6),
            (181, 81, 5, .99, .68, 13, 177), (209, 146, 8, .64, .81, 10, 8),
            (435, -113, 2, .92, .74, 9, -3), (449, 13, 5, .95, .76, 8, 181),
            (439, 128, 1, 1.03, .85, 10, 7), (486, 66, 3, .61, .57, 4, -14),
        ):
            place(f"props_structures/stair_step00{shape}", run, side*v, raised - 13,
                  (length, depth, .81), wet if run < 300 else chip, twist*side, roll=2.2)

        # Broken cheeks rise from the same slope as the treads. Leave gaps
        # for ferns and the worn river stones at the ends of the walls.
        for run, v, shape, width, length, height, dz, twist in (
            (219, 188, 2, .89, .78, .68, -19, 4), (310, 196, 2, .94, .94, .84, -18, -3),
            (405, 195, 3, .98, 1.03, .84, -13, 1), (450, -185, 2, .92, .84, .68, -16, -5),
            (350, -187, 3, .86, 1.06, .71, -18, 3), (247, -194, 2, .85, .91, .72, -21, -6),
        ):
            place(f"props_structures/stair_block00{shape}", run, v, dz,
                  (width, length, height), stone if run > 301 else wet, twist)
        # Leave room to see the returns. Set the plants into the crown of
        # each shelf so they remain visible over the stone from above.
        rock = "175 184 163" if west else "154 165 166"
        leaves = "188 212 129" if west else "167 168 125"
        place("props_rock/riveredge_rock003a", 316, -255, -39, (.54, .52, .48), rock, -9, roll=12, shadow=True)
        place("props_rock/riveredge_rock007a", 294, 253, -31, (.52, .55, .46), rock, 12, roll=10, shadow=True)
        place("props_rock/riveredge_rocks_small002", 176, -195, -11, (1., .86, .86), wet, 18)
        place("props_nature/chipped_rocks002", 490, -130, -8, (.76, .71, .59), chip, 74)
        place("props_nature/fern003", 328, -238, 24, (.81, .78, .72), leaves, 46, banked=True)
        place("props_nature/bush_00", 286, 248, 25, (.87, .92, .93), leaves, -59, banked=True)
        place("props_nature/bush_00", 408, -212, -3, (.84, .94, .91), leaves, 11, banked=True)
        place("props_nature/chipped_rocks004", 230, 199, -7, (1., .75, .81), wet, -21, banked=True)
        place("props_nature/fern002", 204, 183, -3, (.66, .75, .73), leaves, -29, banked=True)
        place("props_nature/cattails002", 167, -202, -5, (.58, .54, .42), "192 182 133", 47)
        place("props_nature/bush_00", 354, 205, -2, (.70, .83, 1.), leaves, 33, banked=True)

        # Rest the two braziers on opposite corner blocks. Both stay on
        # the outer shoulder, with the flames inside the open cups.
        cap = -13 + .84 * 78.27
        if west:
            x, y, z = place("props_structures/stair_urn001", 405, 195, cap - 5,
                            (.90, .90, .84), "211 183 143", shadow=True)
            flame = z + 78
        else:
            x, y, z = place("props_structures/bad_column_torch", 405, 195, cap + 7,
                            (.85, .85, .81), "202 167 133", 92, shadow=True)
            flame = z + 87
        entities.append(hs.make_entity_spec("info_particle_system", (x, y, flame), {
            "effect_name": "particles/world_environmental_fx/fire_camp_01_flame.vpcf", "start_active": "1",
        }))


def add_ruins(entities: list[hs.SanctuaryEntitySpec],
              ground: Callable[[float, float], tuple[float, float] | None],
              blocked: Callable[[float, float], bool]) -> None:
    """Place the broken hill stairs and the ruined shrines over the drop."""

    def prop(model: str, x: float, y: float, z: float, yaw: float, size: float, tint: str,
             *, height: float | None = None) -> None:
        entities.append(hs.make_entity_spec(
            "prop_static", (x, y, z), {
                "model": model + ".vmdl", "skin": "0", "solid": "0",
                "rendercolor": tint + " 255", "disableshadows": "1", "rendertocubemaps": "0",
            }, angles=(0, yaw, 0), scales=(size, size, size if height is None else height),
        ))

    def animal(model: str, sequence: str, x: float, y: float, z: float,
               yaw: float, size: float, tint: str) -> None:
        # Native map wildlife. Each named ASEQ loops on its own client skeleton.
        entities.append(hs.make_entity_spec(
            "ambient_creatures", (x, y, z), {
                "model": model + ".vmdl", "skin": "0", "solid": "0", "createnavobstacle": "0",
                "defaultanim": sequence, "idleanim": sequence, "randomizecycle": "1",
                "animateonserver": "0", "use_animgraph": "0", "scriptedmovement": "0",
                "showatnight": "1", "showatday": "1", "show_in_fog": "0",
                "rendercolor": tint, "renderamt": "255", "disableshadows": "1",
                "rendertocubemaps": "0",
            }, angles=(0, yaw, 0), scales=(size, size, size),
        ))

    def crag(x: float, y: float, top: float, yaw: float, width: float, *, slender: bool = False) -> None:
        # MDAT heights for stoneforest03 and 04, identical in both stone sets.
        # Vary the width independently so the larger pieces can carry a cornice.
        prefix = f"{_JOURNEY}/rocks/journey_" if x < 0 else "models/props/stoneforest/"
        index, low, high = (4, -55.95, 94.24) if slender else (3, -62.48, 141.76)
        height = (top - _BASE) / (high - low)
        prop(f"{prefix}stoneforest0{index}", x, y, top - high * height, yaw, width,
             _SLATE if x < 0 else "108 105 130", height=height)

    def plinth(x: float, y: float, z: float, yaw: float, size: float) -> None:
        # The long axis of the cut stone runs along local Y. The taller of
        # the two broken karst shafts keys into the underside of the slab.
        dx, dy = 49 * size * cos(radians(yaw)), 49 * size * sin(radians(yaw))
        crag(x - dx, y - dy, z - 18, yaw + 47, 5.2 * size)
        crag(x + dx, y + dy, z - 41, yaw - 73, 4.8 * size, slender=True)
        height = .54 + .32 * size
        prop(f"{_STONE}/waterfall_stone_block", x, y, z - 138.24 * height,
             yaw + 90, size, _LIMESTONE if x < 0 else _IRON, height=height)

    _ford(entities)
    for x, y, _, run, _ in HILLS:
        if y > 0:
            _broken_stair(entities, x, y, run, blocked)
            continue
        # The southern approach is eroded down to a few half-buried stones.
        for u, t, shape, angle, scale in ((73, .85, 2, 167, .83), (108, .75, 1, 23, .66),
                                           (-86, .59, 3, 202, .75)):
            a, b = x + u, y + run*t
            if not blocked(a, b):
                prop(f"{_STONE}/stair_step00{shape}", a, b, DECK+offset(a, b)-5,
                     angle, scale, _LIMESTONE)

    # A Jungle door faces diagonally into the old Radiant camp. Its native
    # pivot lies behind the recessed doors, 80 units behind the slab centre.
    plinth(-1778, 1510, 204, 24, 1.33)
    prop(f"{_TEMPLE}/jungle_temple_01", -1814, 1590, 191, 24, 1.09, _LIMESTONE)
    prop(_COLUMN, -1911, 1422, 192, 24, .69, _LIMESTONE)
    prop(f"{_TEMPLE}/temple_column_01", -1620, 1533, 195, 22, .89, _LIMESTONE)
    prop(f"{_JOURNEY}/foliage/journey_ivy005", -1663, 1480, 196, 39, .87, _MOSS)
    crag(-1964, 1640, 397, 12, 4.1)
    crag(-2034, 1491, 136, -82, 3.9, slender=True)

    # In the native Jungle terrain, statue_idle_02 winds the snake up this
    # specific carving. Their pivots, yaw and uniform scale must coincide.
    plinth(-2220, 289, 179, 69, 1.06)
    statue = (-2220, 289, 170, 69, .88)
    prop(f"{_TEMPLE}/temple_statue_01", *statue, _LIMESTONE)
    animal(_SNAKE, "statue_idle_02", *statue, "218 205 161")
    prop(f"{_JOURNEY}/foliage/journey_ivy005", -2177, 217, 171, -117, .75, _MOSS)
    crag(-2269, 494, 314, -31, 4.2, slender=True)

    # A remnant of tiled gallery below the southern cliff. Keeping the roof
    # below the plateau preserves the camera's view over the near side.
    plinth(-1422, -1748, -87, -13, 1.05)
    for kind in ("wall", "roof"):
        prop(f"{_JOURNEY}/walls_256/{kind}_jrny_radiant_256_str_1",
             -1422, -1748, -59, -13, .92, "123 153 160", height=.72)
    crag(-1621, -1690, 78, 118, 4.2)
    crag(-1675, -1679, -95, 35, 3.6, slender=True)

    # A broken colonnade above the eastern spring, with a sentinel at the bend.
    plinth(2185, 1241, 197, 88, 1.15)
    prop("maps/ti10_assets/ramps/ramp_statue_ti10", 2184, 1252, 192, -63, 1.10,
         "212 173 132")
    crag(2251, 1423, 255, 91, 4.6)
    crag(2171, 1493, 123, 52, 4.2, slender=True)
    plinth(2218, 225, 148, 79, .98)
    prop(f"{_STONE}/column_temple_dire_00", 2242, 256, 136, 194, .55, _IRON)
    prop(f"{_STONE}/bad_column001_broken001", 2193, 147, 131, 171, .57, _RUST)
    crag(2286, 421, 256, 121, 3.9)

    # Only the broken feet of the eastern columns survive in the foreground.
    plinth(1480, -936, 40, 16, 1.13)
    prop(f"{_STONE}/bad_column001_broken001", 1419, -949, 25, -127, .87, _IRON)
    prop(f"{_STONE}/bad_column001_broken002", 1526, -915, 38, 21, .86, _RUST)
    crag(1680, -940, 156, -22, 5.4)
    crag(1755, -1066, 52, -64, 4.3, slender=True)
    crag(1592, -1138, -126, 150, 3.3, slender=True)

    # The upper camps overlook the remains of an elevated processional way.
    # Leave an opening behind the skull so that both horns read against the mist.
    for i, (x, y, z, yaw, h) in enumerate(((-986, 1932, 180, -10, 1.18), (-577, 1880, 115, -8, .91),
                                          (714, 1720, 134, 15, 1.06), (1108, 1944, 98, 21, .71))):
        plinth(x, y, z, yaw, .9)
        prop(_COLUMN, x, y, z-30, yaw, 1.33, "169 162 150", height=h)
        prop(f"{_TEMPLE}/temple_rubble_01", x-54, y-15, z-9, 44*i, 1.58, _MOSS)
        if i % 2:
            crag(x+108, y+37, z+42, yaw+40, 4.1)

    # Find the actual cut edge from the plateau surface. The little outcrops
    # back into it, with their birds looking inward from outside the walk mesh.
    for x, side, yaw, animation, size, drop in (
        (-1570, 1, -38, "crane_preening", .82, 37),
        (-1204, -1, 43, "crane_idle_02", .89, 49),
        (1294, -1, 153, "vulture001_idle", 1.02, 12),
        (886, 1, 214, "vulture001_idle", .92, 3),
    ):
        for distance in range(1792, 384, -16):
            hit = ground(x, side * distance)
            if hit is None or hit[1] < .78 or not 245 <= hit[0] <= 384:
                continue
            y = side * (distance + 81)
            if not blocked(x, y):
                break
            z = hit[0] - drop
            plinth(x, y, z, yaw + 90, .54)
            prop(f"{_STONE}/stair_block001", x, y, z - 3, yaw, 1.06, _SLATE)
            if x < 0:
                animal(_CRANE, animation, x, y, z + 13, yaw, size, "232 237 231")
            else:
                animal(_VULTURE, animation, x, y, z + 16, yaw, size, "175 151 139")
            break
