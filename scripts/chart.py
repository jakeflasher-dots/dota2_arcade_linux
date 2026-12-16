"""Generate the fixed Panorama atlas from the same world positions and edges as the terrain."""
from __future__ import annotations

from itertools import groupby
from math import atan2, degrees, hypot
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from lotus.roster import PlacedStop


def bead(kind: str, mega_slot: bool = False) -> str:
    """Keep the pin rim and backing independent of the icon's wash color."""
    glyph = '<Panel class="Glyph" />' if kind == "S" else f'<Panel class="Glyph Route_{kind}" />'
    pip = '<Panel class="MegaPip"><Panel class="MegaFlame" /></Panel>' if mega_slot else ""
    return f'<Panel class="Bead">{glyph}</Panel>{pip}'


def chart(stops: list[PlacedStop], name: str) -> str:
    # #Chart is 280 x 640. Fit click targets to the available space and
    # align peers to one tier so switchbacks are easy to trace.
    tiers = [list(peers) for _, peers in groupby(stops, key=lambda p: p.row)]
    west = min(p.x for p in stops)
    east = max(p.x for p in stops)
    south, north = stops[0].y, stops[-1].y
    if any(len(p.to) > 3 for p in stops):
        raise ValueError("the HUD has three route buttons per stop")
    left, right = 42, 264
    rise = 594
    height = min(22, rise / (len(tiers) - 1))
    parts = []
    points = []
    last_y = 30 + rise + height
    for row, peers in enumerate(tiers):
        # Leave space for the boss and summit at the head of the route.
        icons = min(2, len(tiers) - 1 - row)
        center = sum(p.y for p in peers) / len(peers)
        y = round(16 + 7 * icons + rise * (north - center) / (north - south))
        y = max(16 + 7 * icons + height * (len(tiers) - 1 - row), min(last_y - height, y))
        last_y = y
        boundary = row and peers[0].region != tiers[row - 1][0].region
        style = "RowNumber Chapter" if boundary else "RowNumber"
        parts.append(f'<Label class="{style}" style="position: 0px {y-10:g}px 0px; vertical-align: top;" text="{row:02}" />')
        width = min(26, (right - left) / max(1, len(peers) - 1))
        last_x = left - width
        for lane, stop in enumerate(peers):
            x = round(left + (right-left) * (stop.x-west) / (east-west)) if east > west else (left+right)//2
            x = max(last_x + width, min(right - width * (len(peers) - 1 - lane), x))
            points.append((x, y, width))
            last_x = x
    for i, stop in enumerate(stops):
        x, y, _ = points[i]
        for dest in stop.to:
            ex, ey, _ = points[dest]
            length = hypot(ex - x, ey - y)
            angle = degrees(atan2(ex - x, y - ey))
            parts.append(f'<Panel id="{name}Road{i}_{dest}" class="Road" hittest="false" '
                         f'style="position: {(x+ex)/2-1:g}px {(y+ey-length)/2:.2f}px 0px; '
                         f'height: {length:.2f}px; transform: rotateZ({angle:.3f}deg);" />')
    for i, stop in enumerate(stops):
        x, y, width = points[i]
        classes = "Pin Mega" if stop.mega else "Pin"
        parts.append(f'<Button id="{name}Pin{i}" class="{classes}" acceptsfocus="false" hittestchildren="false" '
                     f'style="position: {x-width/2:g}px {y-height/2:g}px 0px; '
                     f'width: {width:g}px; height: {height:g}px;">'
                     f'{bead(stop.kind, mega_slot=stop.kind in ("C", "N"))}</Button>')
    return "\n                ".join(parts)
