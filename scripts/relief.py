"""Surveyed interior valleys and rock ribs, in the same world coordinates as route.toml."""
from __future__ import annotations

from bisect import bisect_right
from dataclasses import dataclass
from math import cos, sin

from arcade_linux.mapgen.home_sanctuary_vmap import smoothstep


@dataclass(frozen=True)
class Channel:
    name: str
    # (tier, easting, half-width of wet bed). Half-tier stations steer each fall.
    stations: tuple[tuple[float, int, int], ...]

    def at(self, tier):
        if tier < self.stations[0][0] or tier > self.stations[-1][0]:
            return None
        i = min(len(self.stations)-2, bisect_right(self.stations, (tier, 9999))-1)
        a, b = self.stations[i:i+2]
        t = (tier-a[0])/(b[0]-a[0])
        u = 0.65*t + 0.35*t*t*(3-2*t)
        return a[1]+(b[1]-a[1])*u, a[2]+(b[2]-a[2])*u


# The two long clefts occupy the space between arms which cannot rejoin for
# six tiers. Shallow inlets open to the east of the ferry and the maple pool.
CHANNELS = (
    Channel("Lotus Branch", ((2.42, 246, 40), (3, 172, 101), (3.57, 134, 72),
                   (4, 208, 86), (4.62, 341, 63), (5, 406, 75), (5.27, 403, 0))),
    Channel("Pine Brook", ((5.70, -191, 0), (6, -84, 98), (6.59, 29, 66), (7, 7, 96),
                   (7.53, -134, 83), (8, -189, 145), (8.5, -277, 106), (9, -465, 109),
                   (9.57, -422, 76), (10, -308, 110), (10.57, -166, 69),
                   (11, -127, 131), (11.54, -74, 56))),
    Channel("Maple Tarn", ((13.71, 320, 0), (14, 412, 92), (14.5, 485, 78),
                   (15, 435, 115), (15.49, 299, 64))),
    Channel("Ice Crevasse", ((15.45, -41, 47), (16, -101, 96), (16.52, -110, 63), (17, -47, 86),
                   (17.63, -218, 104), (18, -280, 132), (18.57, -122, 91), (19, -71, 111),
                   (19.57, -203, 70), (20, -251, 115), (20.5, -195, 86), (21, -71, 99),
                   (21.5, -36, 41))),
)

# Independent ridges and saddles on either bank, not repeated terracing.
# x, y, lateral and north radii, skew in x per y, signed vertical displacement.
# Long oblique spurs deflect the walls on the approaches to the four traverses.
SPURS = (
    (-1130,-6990, 446, 521, -0.5, 145), (1524,-6618, 632, 502, 0.28, -117),
    (-1702,-5630, 565, 809, 0.12, -136), (1744,-5010, 592, 773, -0.67, 241),
    (-1625,-3903, 486, 741, 0.23, 228), (1841,-3500, 706, 540, 0.68, -137),
    (-2316,-3090, 549, 776, -0.28, 255), (2144,-1968, 544, 928, -0.39, 253),
    (-2080,-1660, 695, 569, 0.29, -127), (-1588,-732, 517, 872, 0.67, 267),
    (1453,-226, 561, 866, 0.32, -142), (-1708,670, 501, 960, -0.29, -131),
    (2143,1138, 476, 789, -0.54, 272), (-1798,2079, 596, 821, 0.15, 219),
    (1809,2762, 626, 703, 0.61, -134), (-2133,3571, 567, 692, -0.62, 254),
    (-2044,4404, 546, 831, 0.43, 309), (2092,4211, 501, 891, -0.37, 297),
    (1582,5366, 564, 595, -0.24, -152), (-1714,5726, 508, 746, -0.22, 319),
    (1611,6136, 513, 881, -0.45, 296), (-1104,7278, 540, 842, 0.52, 268),
    (1233,7738, 492, 619, 0.22, 294),
)


def ribs(y):
    """Project just the local rock ribs onto one northing for the relief mesh."""
    result = []
    for x, cy, rx, ry, lean, rise in SPURS:
        u = (y-cy)/ry
        if abs(u) < 1:
            result.append((x+(y-cy)*lean, 1/rx, 1-u*u, rise))
    return result


def carve(z, bed, x, y, section, road, clearance, grain):
    """Hold the trail beds and foundations while the water cuts through the ridges."""
    if section is None or clearance <= 42 or road < 65:
        return z
    center, width = section
    dx = x - center + 12*grain + 7*cos(y/63)
    wall = abs(dx) - width
    if wall >= 144:
        return z
    edge = 1-smoothstep(-6, 132+12*sin(y/49), wall)
    open_cut = smoothstep(44, 99, clearance)*smoothstep(66, 131, road)
    return z + (bed-z)*open_cut*edge*smoothstep(0, 39, width)


# Extra level ground cut into the specific banks carrying each bell,
# the marker lamps on the lip of the gorge and the west shelter.
BENCHES = (
    ("12B", -214, 8, 70), ("12B", 214, 8, 70),
    ("14D", -214, 8, 73), ("18E", 214, 8, 73),
    ("06C", -181, -27, 38), ("08B", 181, -27, 38), ("08C", -181, -27, 38),
    ("16C", -181, -27, 38),
    ("06B", 208, -43, 42), ("07C", -208, 21, 43), ("09C", -208, -42, 43),
    ("10B", 208, 29, 44), ("11C", -208, -21, 42), ("16B", 208, -29, 48),
    ("15A", -208, 23, 50), ("18A", -208, -4, 54),
    ("20B", 208, -21, 43), ("21C", -208, 34, 50), ("23A", -208, -16, 47),
    ("07A", -193, -50, 67), ("13D", 193, -53, 65),
    ("21D", 196, -31, 65), ("24A", -196, -31, 62), ("24C", 196, -31, 68),
    ("20A", -249, 57, 118), ("20A", -202, -71, 62),
)


def headwall(x, north, wave, grain):
    """Two offset snow ridges behind the throne, extending beyond the far camera rays."""
    shelf = smoothstep(742, 1050, north + 57*wave + 33*grain)
    # The hollow above the springs opens toward the east. Off-centre
    # shoulders leave a dark notch visible between the two rear crests.
    ridge = 935+128*wave+74*grain
    if north > 950:
        for cx, cy, rx, ry, lean, rise in (
            (-2160, 1570, 559, 786, 0.62, 544), (-1137, 1472, 596, 592, -0.51, 651),
            (-405, 1840, 417, 695, 0.27, 429), (365, 1656, 525, 606, -0.41, 640),
            (1320, 1446, 516, 732, 0.29, 538), (2195, 1775, 667, 650, -0.57, 387),
            (-1923, 2520, 607, 810, -0.55, 518), (-674, 2676, 625, 695, -0.71, 710),
            (157, 2650, 390, 726, 0.34, 364), (961, 2340, 673, 576, -0.71, 718),
            (1938, 2622, 624, 741, 0.74, 512),
        ):
            dx = x-cx-lean*(north-cy)
            profile = (dx/rx)**2+((north-cy)/ry)**2
            ridge += rise * (1-smoothstep(0.02, 0.89, profile)) * smoothstep(950, 1160, north)
        ridge += 374*smoothstep(2170, 3200, north+252*wave)
    return ridge*shelf
