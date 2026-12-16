"""Matte stone inlays shared by the three map builders."""
from __future__ import annotations

import math
from typing import Any

from . import dmx_v9_codec as dc

RGB = tuple[float, float, float]
Point = tuple[float, float, float]
STONE = "materials/ot_sanctuary/ot_inlay_stone.vmat"
SLATE = (0.25, 0.36, 0.41)
SHADE = (0.13, 0.19, 0.23)
BRASS = (0.96, 0.69, 0.33)
CHALK = (0.90, 0.94, 0.87)
CELADON = (0.50, 0.70, 0.65)


def _cross(a: Point, b: Point) -> Point:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _unit(p: Point) -> Point:
    scale = 1.0 / math.hypot(*p)
    return p[0] * scale, p[1] * scale, p[2] * scale


class Stonework:
    """Batch the decorative faces into a single collision-free world mesh."""

    def __init__(self) -> None:
        self.faces: list[dc.ExtractedPolyFace] = []

    def mesh(self, name: str) -> tuple[list[dc.ExtractedPolyFace], dict[str, Any]]:
        return self.faces, {"name": name, "physicsType": "none", "disableShadows": 1, "renderToCubemaps": 0}

    def face(self, points: list[Point], tint: RGB) -> None:
        p, q, r = points[:3]
        u = _unit((q[0] - p[0], q[1] - p[1], q[2] - p[2]))
        n = _unit(_cross(u, (r[0] - p[0], r[1] - p[1], r[2] - p[2])))
        v = _cross(u, n)
        corners = [
            (pt, {
                "uv0": ((pt[0] * u[0] + pt[1] * u[1] + pt[2] * u[2]) / 160.0,
                        (pt[0] * v[0] + pt[1] * v[1] + pt[2] * v[2]) / 160.0),
                "normal": n, "tangent": (*u, -1.0), "tint": (*tint, 1.0),
            })
            for pt in points
        ]
        self.faces.append(dc.ExtractedPolyFace(corners, STONE, (0.25, 0.25), (*u, 0.0), (*v, 0.0), 0, 0))

    def bar(self, x: float, y: float, z: float, length: float, width: float, yaw: float, tint: RGB) -> None:
        """A flush stone strip with asymmetric cut corners. Yaw is in radians."""
        a, b = length / 2, width / 2
        cut = min(b * 0.62, a * 0.32)
        c, s = math.cos(yaw), math.sin(yaw)
        contour = [(-a + cut, -b), (a, -b), (a, b - cut), (a - cut, b), (-a, b), (-a, -b + cut)]
        self.face([(x + i * c - j * s, y + i * s + j * c, z) for i, j in contour], tint)

    def arc(self, x: float, y: float, z: float, radius: float, width: float, start: float, end: float,
            tint: RGB, segments: int) -> None:
        """Flush inlay with a broken sweep, start and end in degrees."""
        edges = []
        for i in range(segments + 1):
            angle = math.radians(start + (end - start) * i / segments)
            edges.append([(x + r * math.cos(angle), y + r * math.sin(angle), z)
                          for r in (radius - width, radius)])
        for a, b in zip(edges, edges[1:]):
            self.face([a[0], a[1], b[1], b[0]], tint)

    def plinth(self, x: float, y: float, z: float, half: float, profile: list[tuple[float, float, RGB]]) -> None:
        """Chamfered masonry. Each profile row gives elevation, inset, and band color."""
        rings = []
        for dz, inset, _ in profile:
            w = half - inset
            c = 0.72 * w
            rings.append([(x + i, y + j, z + dz) for i, j in (
                (-c, -w), (c, -w), (w, -c), (w, c), (c, w), (-c, w), (-w, c), (-w, -c),
            )])
        for lower, upper, (_, _, color) in zip(rings, rings[1:], profile):
            for i in range(8):
                self.face([lower[i - 1], lower[i], upper[i], upper[i - 1]], color)
        self.face(rings[-1], profile[-1][2])
