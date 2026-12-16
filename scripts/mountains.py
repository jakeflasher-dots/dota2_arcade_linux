"""A continuous rocky basin around the pond, built into one static mesh."""

from __future__ import annotations

from math import cos, hypot, sin
from typing import TYPE_CHECKING, Any

from perimeter import pond_bounds

if TYPE_CHECKING:
    from court import P, Surface


def _shore(court: dict[str, Any]) -> list[tuple[float, float]]:
    """Clockwise from the north-west. Cut back the bridge landing on the camera side."""
    east, south, north = pond_bounds(court)
    ledges = [
        (-east + 462, north - 127), (east - 525, north - 152),
        (east - 116, north - 546), (east - 130, south + 771),
        (east - 545, south + 333), (542, south + 294), (257, south + 88),
        (-281, south + 96), (-567, south + 319), (-east + 494, south + 344),
        (-east + 108, south + 740), (-east + 151, north - 554),
    ]
    path: list[tuple[float, float]] = []
    for (x, y), (x1, y1) in zip(ledges, ledges[1:] + ledges[:1]):
        count = max(1, round(hypot(x1 - x, y1 - y) / 126))
        for i in range(count):
            path.append((x + (x1 - x) * i / count, y + (y1 - y) * i / count))
    return path


def add_mountains(s: Surface, court: dict[str, Any]) -> None:
    """Join all four sides below the pond, with broken shelves and a high rear ridge."""
    east, south, north = pond_bounds(court)
    columns: list[list[P]] = []
    for i, (x, y) in enumerate(_shore(court)):
        # Radial offsets preserve the ordering of neighbouring columns, including
        # at the corners. The final courses recede behind the south camera.
        radius = hypot(x, y)
        nx, ny = x / radius, y / radius
        fault = 36 * sin(i * 2.71) + 22 * cos(i * .83)
        shoulder = .5 + .31 * sin(i * .96) + .19 * cos(i * 2.48)
        summit = 1120 + 344 * shoulder + 118 * sin(i * .43)
        courses = (
            (fault, -55),
            (fault + 24, 48 + 48 * shoulder),
            (fault + 95, 92 + 68 * shoulder),
            (fault * 1.4 + 121, 218 + 117 * shoulder),
            (fault * 1.6 + 194, 248 + 132 * shoulder),
            (fault * 2.2 + 237, 425 + 218 * shoulder),
            (fault * 1.7 + 342, 488 + 268 * shoulder),
            (fault * 2.3 + 413, summit),
        )
        column = [(x + nx * d, y + ny * d, s.water_z + h) for d, h in courses]
        # Both ends of the submerged-to-dry segment must overlap the water
        # footprint. Then every interpolated point between them does as well.
        for px, py, _ in column[:2]:
            if not (-east < px < east and south < py < north):
                raise ValueError(f"Mountain foot {(px, py)} leaves an open pond edge")
        columns.append(column)

    # Rock texture restarts at a recessed ledge. Each triangle has a real
    # face normal and matching tangent, even where an outcrop overhangs.
    rows = ((.98, .81), (.81, .68), (.68, .39), (.39, .31),
            (.31, .035), (.98, .80), (.80, .04))
    for i, (left, right) in enumerate(zip(columns, columns[1:] + columns[:1])):
        u = .03 + (i % 5) * .188
        for j, (bottom, top) in enumerate(rows):
            a, b = left[j], right[j]
            c, d = right[j + 1], left[j + 1]
            v = u + .188
            for points, coords in (
                ((a, b, d), ((u, bottom), (v, bottom), (u, top))),
                ((c, d, b), ((v, top), (u, top), (v, bottom))),
            ):
                face = s.panel(points, s.mountain, (1., 1., 1.))
                for (_, attrs), uv in zip(face.corners, coords, strict=True):
                    attrs["uv0"] = uv
                    if points[0] == c:
                        tx, ty, tz, w = attrs["tangent"]
                        attrs["tangent"] = (-tx, -ty, -tz, w)
