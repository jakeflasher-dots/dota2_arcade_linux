"""Sparse cave flora, half-buried bone piles and atmosphere for the paired camps."""

from __future__ import annotations

from math import atan, cos, degrees, radians, sin
from typing import TYPE_CHECKING

from arcade_linux.mapgen import home_sanctuary_vmap as hs
from lair_relief import WATER

if TYPE_CHECKING:
    from lair import LairArt


_CAVE = "maps/cavern_assets/models"
_MIST = "particles/stamina_lab/sl_bank_mist.vpcf"
_FIREFLIES = "maps/cavern_assets/particles/fireflies_radiant_cavern.vpcf"


def dress_lair(entities: list[hs.SanctuaryEntitySpec], s: LairArt) -> None:
    """Keep the original camp props, trees, roads and ward hills visible."""
    def prop(model: str, x: float, y: float, z: float, yaw: float, scale: float, tint: str,
             *, height: float | None = None, settle: bool = False) -> None:
        pitch, roll = 0., 0.
        if settle:
            # The derivative along each rotated model axis seats low debris
            # on a bank without tilting standing fungi or the hanging roots.
            a = radians(yaw)
            dx, dy = 28 * cos(a), 28 * sin(a)
            front, back = s.level(x + dx, y + dy), s.level(x - dx, y - dy)
            left, right = s.level(x - dy, y + dx), s.level(x + dy, y - dx)
            if front is None or back is None or left is None or right is None:
                return
            pitch = -degrees(atan((front - back) / 56))
            roll = degrees(atan((left - right) / 56))
        entities.append(hs.make_entity_spec(
            "prop_static", (x, y, z),
            {"model": f"{model}.vmdl", "solid": "0", "skin": "0", "rendercolor": tint,
             "disableshadows": "1", "rendertocubemaps": "0"},
            angles=(pitch, yaw, roll), scales=(scale, scale, height if height is not None else scale),
        ))

    def ambient(effect: str, x: float, y: float, height: float) -> None:
        z = s.level(x, y)
        if z is not None:
            entities.append(hs.make_entity_spec(
                "info_particle_system", (x, y, max(z, WATER) + height),
                {"effect_name": effect, "start_active": "1", "snapshot_file": ""},
            ))

    # Both models hang down from their origin. Anchor them under the horns
    # so the light stops just above the small crystals at the base of the jaw.
    for sign in (-1, 1):
        x = sign * 192
        prop(f"{_CAVE}/roots/roots_cavern_01", x, 1040, s.z + 137, -89 + sign * 24,
             .48, "112 153 126 255", height=.27)
        prop(f"{_CAVE}/glow_worms/glow_worms_01", x + sign * 16, 1053, s.z + 142,
             35 + sign * 40, .45, "137 202 186 255", height=.15)

    # Small amber caps on the west, pale mineral growth on the east. Keep
    # these in the treeline, away from the adjacent neutral camp circles.
    for i, (x, y, yaw) in enumerate((
        (-631, 369, 64), (-402, 493, 176), (-241, 922, 216), (-1331, 571, 12),
        (-639, -572, 95), (242, 940, 87), (692, 350, 50), (1006, -423, 133),
        (-807, 951, 61), (-1040, 946, 237), (928, 809, 115), (-437, -984, 142),
    )):
        z = s.site(x, y, 52)
        if z is None:
            continue
        prop(f"{_CAVE}/plants/schizophyllum0{1 + i % 3}", x, y, z - 4, yaw, .62,
             "144 179 122 255" if x < 0 else "112 132 158 255", settle=True)
        px, py = (x + 17, y - 9) if x < 0 else (x + 27, y - 24)
        base = s.level(px, py)
        if base is None or base <= WATER:
            continue
        if x < 0:
            prop(f"{_CAVE}/mushrooms/mushrooms_cavern_small_03", px, py,
                 base - 4, yaw + 175, .58, "229 144 77 255")
        else:
            prop(f"{_CAVE}/stalagmites/cave_pearl_path_01", px, py,
                 base - 2, yaw, 1.15, "123 196 199 255", settle=True)

    for x, y, yaw, group in ((-106, 795, -85, 2), (-604, 311, 35, 4), (712, 603, 111, 3),
                             (83, -634, 60, 4), (-608, -540, 152, 2),
                             (-919, 879, 18, 3), (817, 753, 87, 2), (-473, -1162, 132, 4)):
        z = s.site(x, y, 48)
        if z is not None:
            prop(f"models/props_bones/bones00{group}_set_tintable", x, y, z - 3, yaw,
                 .65, "198 183 151 255", settle=True)

    # Scrolling native light shafts cost no dynamic lights. Only these six
    # small map emitters persist independently of the encounter's waves.
    for x, y, yaw, scale, color in ((-941, 523, 137, .79, "171 160 131 255"),
                                    (866, 519, -38, .77, "91 136 127 255")):
        z = s.level(x, y)
        if z is not None:
            prop(f"{_CAVE}/lightrays/lightrays_cavern_01", x, y, z + 3, yaw, scale, color, height=.28)
    ambient(_FIREFLIES, -692, 441, 28)
    ambient(_FIREFLIES, 722, 458, 38)
    ambient(_MIST, 58, 874, 37)
    ambient(_MIST, -1087, 363, 24)
    ambient(_MIST, 1007, 243, 26)
    ambient(_MIST, -64, -681, 23)
