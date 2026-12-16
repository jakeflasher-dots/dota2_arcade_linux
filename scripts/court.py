"""Static surfaces for the Stamina Lab court, assembled before Source 2 compilation.

The upper surface is one perfectly level slab. Vertex paint stores the blue-hour
shadows and warm paper-lantern pools, including a softer falloff along the paving.
The cranes are painted into the slab. The architecture outside the curb has no physics.
"""

from __future__ import annotations

from collections.abc import Sequence
from math import ceil, cos, exp, isfinite, sin, tau
from typing import Any

from arcade_linux.mapgen import dmx_v9_codec as dc
from arcade_linux.mapgen.terrain_inlay import Stonework
from belfry import add_belfry
from galleries import add_galleries
from perimeter import POND_DROP, add_perimeter, add_pond
from approach import add_approach
from mountains import add_mountains

P = tuple[float, float, float]
Color = tuple[float, float, float]
WHITE = (1.0, 1.0, 1.0)
RECESS = (0.32, 0.39, 0.46)
MOSS = (0.55, 0.64, 0.59)
SLATE = (0.78, 0.83, 0.89)
BRONZE = (0.72, 0.73, 0.61)
VERDIGRIS = (0.46, 0.66, 0.74)
DARK_WOOD = (0.33, 0.42, 0.43)
LACQUER = (0.93, 0.85, 0.71)
CEDAR = "materials/stamina_lab/arena_cedar.vmat"

# Outer bronze edge measured on the 1448 × 1086 painting. The compiler input
# packs it into 2048². Use the same registration for the UVs and reflectance.
INLAY_CENTER = (717 / 1448, 552 / 1086)
INLAY_RADII = (430 / 1448, 439 / 1086)

# Inset rectangles in the 1254² art master keep adjacent colours out of the
# reduced mip levels. The five glazed ribs span one repeat of the roof.
_CRAFT_RECTS = {
    "roof": (19, 8, 618, 618),
    "window": (636, 9, 1245, 616),
    "bronze": (8, 635, 618, 1245),
    "banner": (633, 634, 831, 1248),
    "banner2": (842, 634, 1039, 1248),
    "banner3": (1052, 634, 1248, 1248),
}
_QUAD_UVS = ((0, 1), (1, 1), (1, 0), (0, 0))


def _mul(color: Color, level: float) -> Color:
    return color[0] * level, color[1] * level, color[2] * level


def _mix(a: Color, b: Color, t: float) -> Color:
    return a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t


class Surface(Stonework):
    """Reuse the shared polygon tangent builder and weld vertices once per layer."""

    cedar = CEDAR

    def __init__(self, arena: dict[str, Any]) -> None:
        super().__init__()
        mats = arena["materials"]
        self.floor = mats["floor"]
        self.trim = mats["trim"]
        self.roof = mats["roof"]
        self.craft = mats["craft"]
        self.pond = mats["pond"]
        self.mountain = mats["mountain"]
        self.stone = mats["stone"]
        self.brass = mats["brass"]
        self.paper = mats["lantern"]
        self.hx = arena["court"]["width"] * 0.5
        self.hy = arena["court"]["height"] * 0.5
        self.z = float(arena["map"]["floor_z"])
        self.curb_z = self.z + arena["court"]["perimeter_curb_rise"] + .95
        self.water_z = self.z - arena["court"]["perimeter_step_drop"] - POND_DROP
        self.grid = arena["map"]["grid_limit"]
        self.lights = arena["lanterns"]["positions"]
        self.threshold = self.hy + arena["court"]["perimeter_curb_width"] / 2

    def panel(self, points: Sequence[P], material: str, tint: Color) -> dc.ExtractedPolyFace:
        try:
            self.face(list(points), tint)
        except ZeroDivisionError as exc:
            raise ValueError(f"{material} has a degenerate panel at {points}") from exc
        face = self.faces[-1]
        face.material = material
        if material == self.paper:
            for (_, attributes), uv in zip(face.corners, _QUAD_UVS, strict=True):
                attributes["uv0"] = uv
        return face

    def detail(self, points: Sequence[P], kind: str, tint: Color = WHITE,
               uv: Sequence[tuple[float, float]] | None = None) -> dc.ExtractedPolyFace:
        """Relight tile roofs with the sun and bake the lantern-lit carvings under the eaves."""
        left, top, right, bottom = _CRAFT_RECTS[kind]
        face = self.panel(points, self.roof if kind == "roof" else self.craft, tint)
        for (_, attrs), (u, v) in zip(face.corners, _QUAD_UVS if uv is None else uv, strict=True):
            if not (-1e-6 <= u <= 1.000001 and -1e-6 <= v <= 1.000001):
                raise ValueError(f"{kind} UV {(u, v)} outside the temple sheet at {points}")
            attrs["uv0"] = ((left + (right - left) * u) / 1254, (top + (bottom - top) * v) / 1254)
        return face

    def write(self, doc: dc.DmxDocument, ids: dc.VmapNodeIdGen, name: str, *, solid: bool) -> int:
        for f in self.faces:
            for p, _ in f.corners:
                if any(not isfinite(t) or abs(t) >= self.grid for t in p):
                    raise ValueError(f"{name} vertex {p} is outside the Source 2 world")
        faces, meta = self.mesh(name)
        if solid:
            meta["physicsType"] = "default"
        idx = dc.add_cmap_mesh_from_polys(doc, ids, faces, meta)
        if idx is None:
            raise ValueError(f"{name} has no renderable geometry")
        return idx

    def light(self, x: float, y: float) -> float:
        """Warm pools at the configured lamp positions, computed once in the map builder."""
        d2 = min((x - lx) ** 2 + (y - ly) ** 2 for lx, ly, _ in self.lights)
        # A long penumbra points back to the paired lamps under the bell.
        gate = exp(-((abs(x) - 190) / 123) ** 2 - ((y - self.threshold) / 254) ** 2)
        return min(1.0, 0.59 * exp(-d2 / 27400) + 0.34 * exp(-d2 / 131000) + 0.55 * gate)

    def paint(self, x: float, y: float) -> Color:
        # Directional blue skylight in the centre and broken canopy shadows
        # along each wing. All attenuation is written to mesh colours once.
        edge = max(abs(x) / self.hx, abs(y) / self.hy)
        branches = sin(x / 88 + y / 71) + 0.63 * cos(y / 51 - x / 43) + 0.42 * sin(y / 25 + x / 57)
        shade = 0.16 * exp(-((abs(x) / self.hx - .84) ** 2 + (y / self.hy - .51) ** 2) / .16)
        light = min(1.0, 1.0 - 0.15 * edge**3 - 0.27 * edge**9 - shade * (1.0 + branches * .48))
        cool = _mul((0.93, 0.99, 1.0), light)
        return _mix(cool, (1.0, 0.55, 0.18), self.light(x, y))

    def slab(self, thickness: float) -> None:
        """One affine projection over a sealed, flat collision hull."""
        nx, ny = ceil(self.hx / 32), ceil(self.hy / 32)
        cx, cy = INLAY_CENTER
        rx, ry = INLAY_RADII
        # Fit inside the painting with a small sampling margin on each edge.
        # The ring and the outer leaves share a constant scale all the way out.
        guard = .015
        radius = max(self.hx * rx / (min(cx, 1 - cx) - guard),
                     self.hy * ry / (min(cy, 1 - cy) - guard))

        grid = [
            [((2 * i / nx - 1) * self.hx, (2 * j / ny - 1) * self.hy, self.z) for i in range(nx + 1)]
            for j in range(ny + 1)
        ]
        for row, nxt in zip(grid, grid[1:]):
            for i in range(nx):
                quad = (row[i], row[i + 1], nxt[i + 1], nxt[i])
                panel = self.panel(quad, self.floor, WHITE)
                for (x, y, _), attrs in panel.corners:
                    attrs["uv0"] = (cx + x * rx / radius, cy - y * ry / radius)
                    attrs["tint"] = (*self.paint(x, y), 1.0)
        # Counter-clockwise boundary. Share each edge with the upper and lower shell.
        edge = grid[0][:-1] + [r[-1] for r in grid[:-1]] + grid[-1][:0:-1] + [r[0] for r in grid[:0:-1]]
        bottom = self.z - thickness
        for a, b in zip(edge, edge[1:] + edge[:1]):
            l, r = (a[0], a[1], bottom), (b[0], b[1], bottom)
            self.panel((a, l, r, b), self.stone, RECESS)
            self.panel((l, (0.0, 0.0, bottom), r), self.stone, RECESS)

    def box(self, center: P, size: P, material: str, tint: Color) -> None:
        """Open-bottom timber or masonry, with the underside buried in its support."""
        x, y, z = center
        dx, dy, dz = (v * 0.5 for v in size)
        low = [(x + a * dx, y + b * dy, z - dz) for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        high = [(px, py, z + dz) for px, py, _ in low]
        self.wall(low, high, material, _mul(tint, 0.82))
        self.panel(high, material, tint)

    def wall(self, lower: list[P], upper: list[P], material: str, tint: Color) -> None:
        for j in range(len(lower)):
            self.panel((lower[j - 1], lower[j], upper[j], upper[j - 1]), material, tint)

    def pier(self, at: P, profile: Sequence[tuple[float, float, str, Color]], sides: int = 8) -> None:
        """Turn a masonry or copper profile. Each tint applies from the previous course."""
        x, y, z = at
        low: list[P] = []
        for dz, radius, material, tint in profile:
            ring = [
                (x + radius * cos(tau * (k + 0.5) / sides), y + radius * sin(tau * (k + 0.5) / sides), z + dz)
                for k in range(sides)
            ]
            if low:
                self.wall(low, ring, material, tint)
            low = ring
        self.panel(low, profile[-1][2], profile[-1][3])

    def lamp(self, origin: P) -> None:
        """Stone tōrō with stepped eaves, ribbed paper, dark mullions and a gilt finial."""
        x, y, z = origin
        self.pier(
            origin,
            [
                (-2, 42, self.stone, RECESS),
                (7, 42, self.stone, RECESS),
                (13, 35, self.stone, WHITE),
                (17, 35, self.brass, VERDIGRIS),
                (21, 23, self.stone, SLATE),
                (28, 19, self.stone, MOSS),
                (68, 15, self.stone, SLATE),
                (76, 25, self.stone, RECESS),
                (80, 31, self.brass, BRONZE),
                (85, 31, self.stone, MOSS),
                (88, 27, self.stone, WHITE),
            ],
        )
        # Thin warm shoji panes framed by a sill and mullions.
        self.box((x, y, z + 109), (34, 34, 42), self.paper, WHITE)
        for side in (-1, 1):
            self.box((x + side * 17, y, z + 109), (4, 2, 36), CEDAR, DARK_WOOD)
            self.box((x, y + side * 17, z + 109), (2, 4, 36), CEDAR, DARK_WOOD)
        for sx in (-1, 1):
            for sy in (-1, 1):
                self.box((x + 17 * sx, y + 17 * sy, z + 109), (4.5, 4.5, 42), CEDAR, DARK_WOOD)
        for dz in (93, 124):
            self.box((x, y, z + dz), (38, 38, 2.4), self.brass, BRONZE)
        self.pier(
            origin,
            [
                (130, 24, self.stone, RECESS),
                (134, 37, self.stone, RECESS),
                (137, 43, self.brass, BRONZE),
                (141, 43, self.stone, SLATE),
                (143, 32, self.stone, WHITE),
                (150, 20, self.stone, MOSS),
                (160, 11, self.stone, SLATE),
                (162, 11, self.brass, VERDIGRIS),
                (166, 5, self.brass, BRONZE),
                (171, 8, self.brass, BRONZE),
                (182, 1.8, self.brass, WHITE),
            ],
        )

    def eave_cords(self, court: dict[str, Any]) -> None:
        """Frame the north corners with sagging cords, votive slips and bronze chimes."""
        for side in (-1, 1):
            # One cord runs from the temple flank to an outboard red cedar mast.
            x, y = side * (self.hx + court["perimeter_curb_width"] * .63), self.hy * .29
            z = self.curb_z
            self.pier((x, y, z), [
                (0, 31, self.stone, RECESS), (15, 30, self.stone, MOSS),
                (26, 19, self.brass, VERDIGRIS), (32, 19, self.brass, BRONZE),
                (34, 11, CEDAR, DARK_WOOD), (179, 9, CEDAR, LACQUER),
                (183, 15, self.brass, BRONZE), (189, 15, self.stone, SLATE),
                (205, 5, self.brass, BRONZE), (213, 3, self.brass, WHITE),
            ], sides=6)

            def span(t: float) -> P:
                return (x + (side * 426 - x) * t,
                        y + (self.hy + 56 - y) * t,
                        z + 178 + t * 99 - 377 * t * (1 - t))

            # A fine, lit upper strand with a darker twisted edge below.
            for n in range(16):
                a, b = span(n / 16), span((n + 1) / 16)
                for offset, tint in ((0, BRONZE), (-2.4, DARK_WOOD)):
                    u, v = (a[0], a[1], a[2] + offset), (b[0], b[1], b[2] + offset)
                    pts = (u, v, (v[0], v[1], v[2] + 2.45), (u[0], u[1], u[2] + 2.45))
                    self.panel(pts if side < 0 else pts[::-1], self.brass, tint)

            for i, t in enumerate((.11, .23, .36, .44, .57, .68, .79, .92)):
                a, b, h = span(t)
                if i in (0, 3, 6):
                    self.pier((a, b, h - 36), [
                        (0, 12, self.brass, BRONZE), (3, 12, self.brass, WHITE),
                        (8, 8, self.brass, VERDIGRIS), (20, 7, self.brass, BRONZE),
                        (23, 3, self.brass, WHITE), (36, 1, self.brass, BRONZE),
                    ], sides=6)
                    h -= 34
                # Pendant lamps interrupt the rhythm of the small bronze bells.
                if i in (2, 5):
                    self.pier((a, b, h - 58), [
                        (0, 3, CEDAR, LACQUER), (10, 4, self.brass, BRONZE),
                        (14, 11, self.brass, BRONZE), (20, 15, self.paper, (1., .48, .24)),
                        (44, 15, self.paper, (1., .83, .62)), (50, 9, self.brass, BRONZE),
                        (58, 2, self.brass, BRONZE),
                    ], sides=6)
                    continue
                # The embroidered silk lifts to the east.
                self.box((a, b, h - 2), (9, 8, 6), self.brass, BRONZE)
                depth = 53 + 9 * sin(7 * i + side)
                edge = ((a - 9, b, h), (a + 9, b, h))
                v = 0.
                silk = ("banner", "banner2", "banner3")[i % 3]
                for t2 in (.34, .68, 1.0):
                    k = a + 17 * t2 * t2
                    edge2 = ((k - 9, b - 10 * t2, h - t2 * depth),
                             (k + 9, b - 6 * t2, h - t2 * (depth - 5)))
                    self.detail((edge2[0], edge2[1], edge[1], edge[0]), silk,
                                _mul(WHITE, .54 + .23 * t2), ((0, t2), (1, t2), (1, v), (0, v)))
                    edge, v = edge2, t2


def add_court(doc: dc.DmxDocument, ids: dc.VmapNodeIdGen, arena: dict[str, Any]) -> list[int]:
    """Keep the one collision hull separate from the static scenery meshes."""
    court = arena["court"]
    floor = Surface(arena)
    floor.slab(arena["map"]["slab_thickness"])
    decor = Surface(arena)
    add_perimeter(decor, court)
    add_belfry(decor, court)
    decor.eave_cords(court)
    for x, y, _ in decor.lights:
        decor.lamp((x, y, decor.curb_z))
    meshes = [
        floor.write(doc, ids, "sl_court_floor", solid=True),
        decor.write(doc, ids, "sl_court_architecture", solid=False),
    ]
    for name, build in (("pond", add_pond), ("ridge", add_mountains),
                        ("galleries", add_galleries), ("approach", add_approach)):
        layer = Surface(arena)
        build(layer, court)
        meshes.append(layer.write(doc, ids, f"sl_court_{name}", solid=False))
    return meshes
