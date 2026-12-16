"""Shared route geometry, inlaid waymarks and recessed encounter plinths."""
from math import cos, hypot, sin, tau

from arcade_linux.mapgen import terrain_inlay as stone

MOSS = (0.62, 0.72, 0.61)
SHALE = (0.42, 0.52, 0.54)
ASH = (0.87, 0.90, 0.83)
RECESS = (0.24, 0.32, 0.31)
METAL = (0.81, 0.62, 0.33)
WAYMARK = (.95,.76,.43)
GLAZE = {"C": (0.89, 0.63, 0.28), "H": (0.78, 0.36, 0.21), "E": (0.21, 0.76, 0.72),
         "B": (0.68, 0.13, 0.12), "T": (1.0, 0.88, 0.52), "S": ASH}
RADIUS, BOSS_RADIUS, SEAT = 148, 212, 3
PORCELAIN = "materials/lotus_ascent/porcelain.vmat"
BLUE_STONE = (0.32, 0.41, 0.55)
FROST = (0.78, 0.88, 0.98)


def edging(batch, bottom, top, tint):
    for k in range(len(top)):
        batch.face([bottom[k-1], bottom[k], top[k], top[k-1]], tint)


def road_points(a, b):
    """Same quadratic bend for the paved verge, trail and native movement orders."""
    dx, dy = b.x - a.x, b.y - a.y
    for i in range(9):
        t = i / 8
        yield a.x + dx*t + 4*a.bow*t*(1-t), a.y + dy*t


def flight(a, b):
    """North limits of this climb, taken at its two landings."""
    return a.y+a.radius+32, b.y-b.radius-32


def center_x(a, b, y):
    t = (y-a.y)/(b.y-a.y)
    return a.x + t*(b.x-a.x) + 4*a.bow*t*(1-t)


def basin(batch, p, ground):
    """A low twelve-sided seat flanked by taller dressed stones at east and west."""
    def vertex(radius, angle, z):
        r = radius * p.radius / RADIUS
        return p.x + r*cos(angle), p.y + r*sin(angle), p.z+z

    step = tau/12
    angles = [(i-0.5)*step for i in range(12)]
    # A sunken central bed and dark joint behind the individually cut capstones.
    base = [vertex(RADIUS, t, -3) for t in angles]
    lip = [vertex(RADIUS-7, t, 8) for t in angles]
    seat = [vertex(112, t, SEAT) for t in angles]
    if any(abs(ground(x, y) - p.z) > 0.1 for x, y, _ in [*base, (p.x, p.y, p.z)]):
        raise ValueError(f"{p.id} needs a level terrace under its pedestal")
    if batch.suspended:
        # The effigy pedestal and carved palace inlay form the seat.
        return
    edging(batch, base, lip, SHALE)
    edging(batch, lip, seat, RECESS)
    icy = p.region == 4
    batch.face(seat, BLUE_STONE if icy else (0.54, 0.64, 0.62))
    if p.kind in ("B", "T"):
        # A lotus inlaid in the two matching summit seats.
        for i in range(8):
            theta = tau*i/8
            batch.face([vertex(r, theta + a, SEAT+0.5) for r, a in
                        [(20, 0), (59, -0.27), (100, 0), (59, 0.27)]], METAL)
            batch.face([vertex(r, theta + a, SEAT+1) for r, a in
                        [(30, 0), (59, -0.18), (88, 0), (59, 0.18)]], GLAZE[p.kind])
    for k, theta in enumerate(angles):
        a, b = theta+0.013, theta+step-0.013
        z = (29, 21, 13, 9, 13, 21)[k % 6]
        # An inward bevel shadows the recessed bed. Low north/south sills frame the approaches.
        profile = [(144, 1), (141, z-4), (136, z), (118, z), (112, z-4), (109, 2)]
        left = [vertex(r, a, h) for r, h in profile]
        right = [vertex(r, b, h) for r, h in profile]
        bands = (BLUE_STONE, METAL, FROST if k % 3 else ASH, BLUE_STONE, RECESS) if icy else (
            SHALE, ASH, MOSS if k % 3 else ASH, SHALE, RECESS)
        for j, tint in enumerate(bands):
            batch.face([left[j], right[j], right[j+1], left[j+1]], tint)
        batch.face(left, SHALE)
        batch.face(right[::-1], SHALE)
        # A matched pair of enamel clasps, set into the raised shoulders.
        if k in (0, 6):
            middle = theta+step/2
            for half, arc, dz, color in [(10, 0.15, 0.45, METAL), (7, 0.11, 1, GLAZE[p.kind])]:
                batch.face([vertex(127+r, middle+t, z+dz) for r, t in
                            [(-half, 0), (0, -arc), (half, 0), (0, arc)]], color)
                batch.faces[-1].material = PORCELAIN


class Masonry(stone.Stonework):
    # Tint the fitted stone at build time. Keep enamel encounter clasps and
    # directional arrows identical so those cues survive changes of palette.
    PALETTES = {
        "lotus_infernal": ((.28,.21,.28), (.58,.44,.43), (.93,.46,.18)),
        "lotus_astral": ((.33,.47,.59), (.88,.87,.82), (.98,.70,.30)),
        "lotus_abyss": ((.39,.52,.49), (.88,.82,.64), (.76,.50,.30)),
    }

    def __init__(self, name):
        super().__init__()
        self.palette = self.PALETTES.get(name)
        self.suspended = name == "lotus_astral"

    def face(self, points, tint):
        if self.palette and tint != WAYMARK and tint not in GLAZE.values():
            bed, cap, bronze = self.palette
            if tint == METAL or tint == MOSS and len(points) != 4:
                tint = bronze
            elif tint not in (RECESS,):
                weight = max(0, min(1, (sum(tint)/3-.34)*2.12))
                tint = tuple(b+(c-b)*weight for b,c in zip(bed,cap))
        super().face(points,tint)


def masonry(island, stone_paths):
    name, stops, ground = island.map_name, island.stops, island.ground
    batch = Masonry(name)
    flights = {}
    for p in stops:
        basin(batch, p, ground)
        for dest in p.to:
            flights.setdefault(p.row, []).append((p, stops[dest]))
    for branches in flights.values():
        # Check the ordering of the actual parabolas, including between
        # adjacent trails. The difference is quadratic in the northing.
        for (a, b), (p, q) in zip(branches, branches[1:]):
            lo, hi = max(a.y,p.y)+115, min(b.y,q.y)-115
            def gap(t):
                y = lo+(hi-lo)*t
                return center_x(p,q,y)-center_x(a,b,y)
            c, m, e = gap(0), gap(0.5), gap(1)
            u = 2*(e+c-2*m)
            v = e-c-u
            closest = min(c, e)
            if u > 0 and -2*u < v < 0:
                closest = min(closest, gap(-v/(2*u)))
            if closest < 36:
                raise ValueError(f"Tight or crossing paths at {a.id} → {b.id} and {p.id} → {q.id}")
        for a, b in branches:
            stone_paths.join(batch, a, b, branches)
    return batch
