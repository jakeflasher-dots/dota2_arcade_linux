"""Mountain garden for the Stamina Lab monastery court."""

from __future__ import annotations

from typing import Any

from arcade_linux.mapgen import home_sanctuary_vmap as hs
from perimeter import POND_DROP, rail_pitch, rail_setback


# The normal Journey trees have an empty default body group. The inspector
# variants expose one rigid, fully leafed mesh with the same wind material.
# Their heights are 582, 594 and 396 units, so scale the crowns and height
# independently to fit the boughs below the top of the native camera.
_JOURNEY = "maps/journey_assets/props"
_MAPLE = f"{_JOURNEY}/trees/journey_maple/journey_maple02_inspector.vmdl"
_PINE = f"{_JOURNEY}/trees/journey_armandpine/journey_armandpine_01_inspector.vmdl"
_BENT_PINE = f"{_JOURNEY}/trees/journey_armandpine/journey_armandpine_02_inspector.vmdl"
_SHORE_PINE = f"{_JOURNEY}/trees/journey_armandpine/journey_armandpine_03_inspector.vmdl"
_SPIRE = f"{_JOURNEY}/rocks/journey_stoneforest01.vmdl"
_PEAK = f"{_JOURNEY}/rocks/journey_stoneforest02.vmdl"
_TOOTH = f"{_JOURNEY}/rocks/journey_stoneforest04.vmdl"
_SHRUB = f"{_JOURNEY}/foliage/bush_journey_01.vmdl"
_FERN = f"{_JOURNEY}/foliage/plant_journey_002.vmdl"
_LOTUS = f"{_JOURNEY}/foliage/lotus_flower_journey_001.vmdl"
_IVY = f"{_JOURNEY}/foliage/journey_ivy005.vmdl"
_OUTCROP = "models/heroes/dawnbreaker/debut/models/rocks/rock_forest/rocks_forest_04.vmdl"
_ROOTS = "models/props_tree/root001.vmdl"
_ROCKS = "models/props_nature/river_rocks001.vmdl"
_STONES = "models/props_nature/river_rocks002.vmdl"

_VERMILION = "231 75 37 255"
_COPPER = "187 103 66 255"
_NEEDLES = "91 133 127 255"
_PINE_SHADE = "81 127 158 255"
_DISTANT = "97 125 164 255"
_SLATE = "139 160 185 255"
_MOSS = "113 136 123 255"
_BARK = "151 126 109 255"
_FRONDS = "127 164 145 255"
_WET_STONE = "99 121 142 255"


def add_garden(entities: list[hs.SanctuaryEntitySpec], arena: dict[str, Any]) -> None:
    """Seat the garden on the raised curb, the outer step and the pond bed."""
    court = arena["court"]
    hx = court["width"] / 2
    hy = court["height"] / 2
    curb = court["perimeter_curb_width"]
    rim = curb + court["perimeter_step_width"]
    east = hx + rim
    side = hx + curb / 2
    back = hy + curb / 2
    south = -hy - rim
    floor_z = arena["map"]["floor_z"]
    step_z = floor_z - court["perimeter_step_drop"]
    pond_z = step_z - POND_DROP

    def place(
        model: str, x: float, y: float, yaw: float, scale: float, tint: str,
        *, height_scale: float | None = None, sink: int = 4, shadow: bool = False,
        skin: str = "0",
    ) -> None:
        # Match the elevations of the court, coping, step and pond.
        edge = max(abs(x) - hx, abs(y) - hy)
        if edge <= 0:
            ground = floor_z
        elif edge <= curb:
            ground = floor_z + court["perimeter_curb_rise"]
        else:
            ground = step_z if edge <= rim else pond_z
        entities.append(
            hs.make_entity_spec(
                "prop_static",
                (x, y, ground - sink),
                {
                    "model": model,
                    "skin": skin,
                    "solid": "0",
                    "rendercolor": tint,
                    "disableshadows": "0" if shadow else "1",
                    "rendertocubemaps": "0",
                },
                angles=(0.0, yaw, 0.0),
                scales=(scale, scale, scale if height_scale is None else height_scale),
            )
        )

    def ambient(effect: str, x: float, y: float, above: float) -> None:
        entities.append(hs.make_entity_spec(
            "info_particle_system",
            (x, y, floor_z + above),
            {"effect_name": f"particles/stamina_lab/sl_{effect}.vpcf", "start_active": "1", "snapshot_file": ""},
        ))

    # Rainwater pockets lie outside the inlay. All ambience belongs to the map,
    # so replaying the duel cannot multiply emitters or restart the weather.
    for sign in (-1, 1):
        ambient("maple_drift", (-.91 if sign < 0 else .69) * hx, .38 * hy, 241)
        ambient("bank_mist", sign * .91 * hx, (.49 if sign < 0 else .35) * hy, 46)
        # Two short curtains under the gate eaves, two above the flanking
        # walkways. They never track a hero or follow the camera.
        ambient("eave_rain", sign * 462, hy - 46, 316)
        ambient("eave_rain", sign * (hx + 118), -.55 * hy, 313)
        ambient("lantern_light", sign * rail_pitch(hx + rail_setback(court)),
                south - 8, step_z - floor_z + 74)
        ambient("lantern_light", sign * (hx + 300), -.42 * hy + (-60 if sign < 0 else 5),
                pond_z - floor_z + 152)
        ambient("rain_ripple", sign * .62 * hx, south - 174, pond_z - floor_z + 3)
    ambient("maple_drift", .82 * hx, -.53 * hy, 238)
    ambient("bank_mist", -.66 * hx, south - 162, pond_z - floor_z + 34)
    for u, v in ((-.86, .18), (.87, .31), (.54, .82), (-.85, -.68)):
        ambient("rain_ripple", hx * u, hy * v, 3.5)
    for x, y, _ in arena["lanterns"]["positions"]:
        ambient("lantern_light", x, y - 14, court["perimeter_curb_rise"] + 120)

    # Recessed gallery behind the gate. The side wings fan out to the rock
    # banks and leave the stair open. All six stone spans share a 256-unit pitch.
    for sign in (-1, 1):
        for i in range(3):
            place(f"{_JOURNEY}/walls_384/wall_jrny_radiant_384_str_{1 + i}.vmdl",
                  sign * (552 + 239 * i), hy + 439 - 91 * i,
                  -21 * sign, 1.0, _DISTANT, height_scale=.75)
        # Recess the buried bases of the carved figures in the stepped plinths.
        place("models/props_structures/statue001.vmdl", sign * 681, hy + 128, -90 - sign * 26,
              .87, _SLATE, sink=-134)
        ambient("lantern_light", sign * 426, hy + 69, court["perimeter_curb_rise"] + 192)

    # Stagger the blue ridges beyond the rails. Their buried stems meet the
    # pond, and the shorter ledges pick up a little more moonlight.
    place(_PEAK, -east - 157, 0.86 * hy, 32, 3.70, _DISTANT, height_scale=2.35)
    place(_TOOTH, -east - 46, 0.85 * hy, -51, 3.45, _SLATE, height_scale=2.26)
    place(_PEAK, -east - 32, 0.31 * hy, 117, 2.48, _DISTANT, height_scale=1.32)
    place(_PEAK, east + 112, 0.66 * hy, -31, 3.91, _DISTANT, height_scale=2.10)
    place(_TOOTH, east + 27, 0.48 * hy, 73, 3.29, _SLATE, height_scale=2.82, shadow=True)
    place(_ROCKS, east + 82, 0.33 * hy, 72, 2.62, _MOSS, sink=14)

    # Turn the exposed roots along the narrow curb. Set the stems down inside
    # the stones so the bases stay hidden when looking back from the gate.
    place(_PINE, -east - 9, 0.55 * hy, 18, 1.21, _PINE_SHADE, height_scale=0.65, shadow=True)
    place(_BENT_PINE, -side - 8, 0.76 * hy, -48, 1.25, _NEEDLES, height_scale=0.76, sink=10)
    place(_ROOTS, -side + 14, 0.75 * hy, 90, 0.64, _BARK, sink=5)
    place(_STONES, -side, 0.86 * hy, 87, 1.11, _MOSS, sink=10)
    place(_FERN, -side, 0.82 * hy, -89, 0.55, _FRONDS, sink=9)
    place(_SHRUB, -east - 57, 0.32 * hy, 19, 0.85, _COPPER, skin="1", sink=13)

    # East. The maple's longest limb lies on local -Y. Turn it toward the
    # duel, leaving the lantern below its crown visible from the south.
    place(_MAPLE, side + 7, 0.76 * hy, -90, 1.20, _VERMILION, height_scale=0.60, sink=10, shadow=True)
    place(_ROOTS, side - 15, 0.74 * hy, -90, 0.63, _BARK, sink=5)
    place(_ROCKS, side, 0.65 * hy, -3, 0.73, _WET_STONE, height_scale=0.94, sink=12)
    place(_FERN, side + 3, 0.69 * hy, 93, 0.50, _FRONDS, sink=8)

    # Break the ends of the north coping without crowding the stone figures.
    place(_ROCKS, -0.92 * hx, back, -4, 0.76, _SLATE, height_scale=0.95, sink=12)
    place(_FERN, -0.88 * hx, back + 2, 178, 0.52, _FRONDS, sink=9)
    place(_SHRUB, 0.98 * hx, back, 2, 0.34, _COPPER, skin="1", height_scale=0.56, sink=10)
    place(_STONES, 0.93 * hx, back - 2, -8, 0.95, _MOSS, sink=10)

    # Two distinct silhouettes in the gaps between the lamps and cord posts.
    place(_PEAK, -side, 0.12 * hy, -23, 1.40, _SLATE, height_scale=1.12, sink=22, shadow=True)
    place(_TOOTH, -side + 8, 0.06 * hy, 79, 1.48, _MOSS, height_scale=1.24, sink=17)
    place(_STONES, -side, -0.01 * hy, 93, 1.13, _WET_STONE, sink=12)
    place(_FERN, -side - 4, -0.07 * hy, 92, 0.49, _FRONDS, sink=9)
    place(_BENT_PINE, side + 7, 0.04 * hy, 148, 0.98, _NEEDLES, height_scale=0.50, sink=11)
    place(_ROCKS, side, 0, 91, 0.80, _MOSS, height_scale=1.05, sink=11, shadow=True)
    place(_FERN, side - 4, -0.04 * hy, -86, 0.47, _FRONDS, sink=8)

    # Let the western group trail along the side and the shorter copper
    # group wrap around the south-east corner. Keep the lamp plinths bare.
    place(_STONES, -side - 2, -0.68 * hy, 83, 1.04, _MOSS, sink=10)
    place(_FERN, -side, -0.73 * hy, 97, 0.52, _FRONDS, sink=9)
    place(_SHRUB, -side, -0.78 * hy, 4, 0.35, _FRONDS, height_scale=0.56, sink=10)
    place(_ROCKS, -0.87 * hx, -back, 182, 0.74, _WET_STONE, height_scale=0.84, sink=11)
    place(_FERN, -0.91 * hx, -back - 4, 4, 0.47, _FRONDS, sink=8)
    place(_SHRUB, side, -0.93 * hy, -3, 0.36, _COPPER, skin="1", height_scale=0.62, sink=11)
    place(_STONES, side - 4, -hy, 91, 1.11, _WET_STONE, sink=10)
    place(_FERN, hx, -back, -6, 0.54, _FRONDS, sink=10)

    # Foreground planting stays low. Root the two river stones in moss
    # shelves and break up the long reflections near the votive rafts.
    place(_OUTCROP, -.72 * hx, south - 190, 23, .86, _MOSS, height_scale=.57, sink=20)
    place(_OUTCROP, .59 * hx, south - 167, 162, .73, _WET_STONE, height_scale=.48, sink=13)
    place(_ROCKS, -0.71 * hx, south - 104, 13, 1.43, _WET_STONE, height_scale=1.13, sink=15)
    place(_SHRUB, -0.79 * hx, south - 96, 21, 0.55, _COPPER, skin="1", height_scale=0.85, sink=15)
    place(_FERN, -0.65 * hx, south - 75, 58, 0.58, _FRONDS, sink=9)
    place(_STONES, 0.52 * hx, south - 87, 31, 1.32, _MOSS, height_scale=1.07, sink=12)
    place(_FERN, 0.56 * hx, south - 101, -73, 0.72, _FRONDS, sink=12)
    place(_IVY, -.68 * hx, south - 157, 83, .91, _FRONDS, sink=-18)
    place(_SHRUB, .63 * hx, south - 138, -27, .73, _COPPER, sink=-16, skin="1")
    for x, y, yaw, size in (
        (-.54 * hx, south - 58, 84, .61), (.68 * hx, south - 67, -81, .63),
        (-east - 71, -.85 * hy, 12, .74), (east + 81, .13 * hy, 173, .91),
    ):
        place(_LOTUS, x, y, yaw, size, "193 184 174 255", sink=0)

    # The low corners bracket the open bridge. Leave a channel between the
    # banks and the timber arcades, especially below the hanging banners.
    place(_OUTCROP, -east - 46, south - 123, 139, 1.07, _WET_STONE, height_scale=.88, sink=16)
    place(_MAPLE, -east - 60, south - 138, 29, 1.14, _VERMILION, height_scale=.40, sink=-34)
    place(_SHRUB, -east + 53, south - 76, -71, .66, _COPPER, sink=-8, skin="1")
    place(_OUTCROP, east + 87, south - 98, -41, 1.13, _MOSS, height_scale=.78, sink=12)
    place(_BENT_PINE, east + 49, south - 102, 137, 1.12, _NEEDLES, height_scale=.48, sink=-28)
    place(_IVY, east - 8, south - 61, 154, .87, _FRONDS, sink=-19)
    place(_MAPLE, east + 313, south + 29, 78, 1.02, _COPPER, height_scale=.53)
    place(_SHORE_PINE, -east - 325, -.94 * hy, 22, .96, _PINE_SHADE, height_scale=.86)

    # A narrow, shader-animated cascade breaks out of the west ridge into
    # the pool. The upper edge meets the crag and the spray meets the water.
    falls_x, falls_y = -east - 312, .24 * hy
    place(_SPIRE, falls_x - 137, falls_y + 63, 24, 4.93, _DISTANT, height_scale=2.16)
    place(_OUTCROP, falls_x - 113, falls_y, 178, 1.23, _WET_STONE, height_scale=2.47, sink=-37)
    place("models/effects/waterfall_02.vmdl", falls_x, falls_y, -18, .34,
          "136 160 178 255", height_scale=.254, sink=5)
    place("models/effects/waterfall_pour_splash_00.vmdl", falls_x + 41, falls_y - 21,
          -18, 1.35, _SLATE, height_scale=.71, sink=16)
    place("models/effects/waterfall_contact_radial_01.vmdl", falls_x + 57, falls_y - 29,
          -18, 1.1, _SLATE, sink=1)
    ambient("bank_mist", falls_x + 65, falls_y - 29, pond_z - floor_z + 38)

    # Stagger the peaks behind the wall terminals and the covered wings.
    # These are rigid silhouettes. Leave shadows to the five nearer casters.
    for sign in (-1, 1):
        x = sign * (hx + 210)
        place(_SPIRE, x, hy + 316, 17 * sign, 4.22, _SLATE, height_scale=1.86)
        place(_PEAK, x + sign * 192, hy + 429, -45 * sign, 5.18, _DISTANT, height_scale=3.31)
        place(_MAPLE if sign < 0 else _PINE, x - sign * 67, hy + 168, 86 * sign, 1.26,
              _COPPER if sign < 0 else _PINE_SHADE, height_scale=.61)
        place(_SHORE_PINE, sign * 846, hy + 482, 62 * sign, 1.46, _NEEDLES, height_scale=1.19)
        place(_SPIRE, sign * 668, hy + 638, 116 * sign, 6.15, _DISTANT, height_scale=2.83)
        place(_BENT_PINE, sign * (east + 511), -.58 * hy, 101 * sign, 1.66,
              _PINE_SHADE, height_scale=.93)
        place(_OUTCROP, sign * (east + 578), -.33 * hy, -17 * sign, 1.52, _WET_STONE,
              height_scale=2.10)
        place(_OUTCROP, sign * 441, south - 484, 44 * sign, 1.15, _MOSS, height_scale=.73)
        place(_SHORE_PINE, sign * 468, south - 477, -39 * sign, 1.17, _NEEDLES, height_scale=.56)
    place(_SPIRE, east + 435, .34 * hy, 74, 5.42, _DISTANT, height_scale=2.23)
    place(_MAPLE, east + 222, .18 * hy, -126, 1.38, _VERMILION, height_scale=.74)

    # Taller karst pillars in front of the joined mountain faces, with a
    # saddle behind the bell roof. Keep the southern bridge approach low.
    for x, y, yaw, width, height in (
        (-418, hy + 566, 28, 4.65, 3.83),
        (-98, hy + 612, -19, 5.80, 2.68),
        (309, hy + 573, 93, 4.56, 4.07),
        (-east - 483, -.50 * hy, 10, 4.62, 3.09),
        (east + 505, -.12 * hy, 137, 4.89, 3.61),
        (east + 466, -.93 * hy, 72, 4.83, 2.19),
    ):
        place(_SPIRE, x, y, yaw, width, _DISTANT, height_scale=height)
