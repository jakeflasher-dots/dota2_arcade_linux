"""Height changes to the cropped terrain. The blend, collision and bank props
all use the same piecewise planar relief, including at the former valley seam.
"""
from __future__ import annotations

from functools import lru_cache
from math import ceil, cos, floor, hypot, sin

from arcade_linux.mapgen import dmx_v9_codec as dc
from arcade_linux.mapgen.home_sanctuary_vmap import _norm3

DECK = 256
WATER = 232
BED = WATER - 16
RIVER_BED = 128
RIVER_WATER = RIVER_BED + 16
GRID = 64
BANK_RUN = 4 * GRID
FEEDER_LIP = 5 * GRID
FEEDER_Y = -540
# Start the climb far enough inside the channel to reach the upper bed at
# the stream lip. The water surface is 16 units above both beds.
FEEDER_FOOT = FEEDER_LIP - BANK_RUN * (BED - RIVER_BED) / (DECK - RIVER_BED)
FEEDER_SHORE = FEEDER_FOOT + BANK_RUN * (RIVER_WATER - RIVER_BED) / (DECK - RIVER_BED)
# Crest centres, horizontal radii of the foot and vertical rise. The 128-unit
# steps lead to cleared high camps. Nothing is stacked on the two ward spires.
HILLS = ((-720, 1330, 546, 623, 128), (609, 1136, 456, 592, 128),
         (-646, -1208, 504, 423, 128))
POOLS = ((-1300, 245, 328, 211), (862, 35, 310, 194))
BROOKS = (
    ((-1110, 630), (-1260, 420), (-1300, 245), (-1530, 120), (-1650, -112),
     (-1970, -208), (-2144, -208)),
    ((1070, 598), (1030, 390), (782, 212), (862, 35), (762, -182),
     (571, -320), (461, -497), (347, FEEDER_Y)),
)


def _ramp(t):
    return min(1., max(0., t))


def _smooth(t):
    a = _ramp(t)
    return a*a*(3-2*a)


def river_axis(y):
    """The central ford crosses a bend between the skull and the southern falls."""
    return -80*sin(y/338)*_smooth((853-y)/301)*_smooth((1215+y)/328)


def _channel(x, y, height):
    if abs(x) > 896 or y >= 1088:
        return height
    axis = river_axis(y)
    side = abs(x-axis)
    # Keep the original run under the ford stairs. Elsewhere allow four
    # navigation cells per 128-unit rise. Narrow the water at the southern
    # outlet so the eastern camp entrance still sits on the level deck.
    ford = _smooth((526-abs(y-.19*x))/285)
    foot = 159 + 17*cos(y/87) + 10*sin(y/117 + x/142) - 48*_smooth((y-477)/249)
    foot += (118-foot)*_smooth((-y-688)/319)
    if x > 0:
        # The feeder reaches its upper bed at X=320. Keep a shallow
        # gradient beneath it by starting the incline in the river.
        feeder = _smooth((260-abs(y-FEEDER_Y))/190)
        foot += feeder*(FEEDER_FOOT-axis-foot)
    # Let the grade continue above DECK until it meets the hillside.
    # Switching straight to the full hill height at DECK left a ledge
    # between the southern camp and the river.
    # Above the spring lip, ease into the two summits over three cells.
    spring = (y-768)/128 if y < 896 else 1 + (y-896)/192
    bank = max(0., (side-foot)/(BANK_RUN + 20*ford), spring)
    return min(height, RIVER_BED + (DECK-RIVER_BED)*bank)


def stream(x, y):
    """Distance to the nearest reach and its downhill unit vector."""
    best = float("inf")
    for path in BROOKS:
        for (u, v), (a, b) in zip(path, path[1:]):
            dx, dy = a-u, b-v
            t = _ramp(((x-u)*dx+(y-v)*dy)/(dx*dx+dy*dy))
            dist = (x-u-dx*t)**2 + (y-v-dy*t)**2
            if dist < best:
                best = dist
                length = hypot(dx, dy)
                flow = dx/length, dy/length
    return best**.5, flow


@lru_cache(maxsize=8192)
def _height(x, y):
    uplift = 0.
    for a, b, rx, ry, rise in HILLS:
        d = hypot((x-a)/rx, (y-b)/ry)
        if d < 1:
            # Leave a broad shoulder on the far side of the ramp.
            t = _ramp((1-d)/.66)
            uplift = max(uplift, rise*(.67*t+.33*_smooth(t)))
    distance, _ = stream(x, y)
    wet = _smooth((168 + 16*sin(x/96-y/109) - distance)/150)
    for a, b, rx, ry in POOLS:
        radial = hypot((x-a)/rx, (y-b)/ry)
        if radial < 1.55:
            waviness = .048*sin((x+y)/57)+.036*cos((x-2*y)/114)
            wet = max(wet, _smooth((1.39 + waviness-radial)/.70))
    highland = DECK + uplift * (1-wet) - (DECK-BED)*wet
    return _channel(x, y, highland) - DECK


def offset(x, y):
    """Interpolate along exactly the diagonal used to cut the VMAP faces."""
    i, j = floor(x/GRID)*GRID, floor(y/GRID)*GRID
    u, v = (x-i)/GRID, (y-j)/GRID
    if u+v > 1:
        return ((u+v-1)*_height(i+GRID, j+GRID) + (1-u)*_height(i, j+GRID)
                + (1-v)*_height(i+GRID, j))
    return (1-u-v)*_height(i, j) + u*_height(i+GRID, j) + v*_height(i, j+GRID)


def _vertex(point, attrs):
    x, y, z = point
    dz = offset(x, y)
    dx = (offset(x+32, y) - offset(x-32, y))/64
    dy = (offset(x, y+32) - offset(x, y-32))/64
    if dx or dy or dz:
        attrs = attrs.copy()
        a, b, c = attrs["normal"]
        attrs["normal"] = _norm3(a-c*dx, b-c*dy, c)
        a, b, c, w = attrs["tangent"]
        attrs["tangent"] = (*_norm3(a, b, c+a*dx+b*dy), w)
        if "VertexPaintTintColor$0" in attrs:
            r, g, b, alpha = attrs["VertexPaintTintColor$0"]
            exposure = max(.54, 1 - .40*hypot(dx, dy))
            attrs["VertexPaintTintColor$0"] = (r*exposure, g*exposure, b*exposure, alpha)
    return (x, y, z+dz), attrs


def _finish(poly):
    # A vertex on an inclusive clipping plane can appear twice.
    if len(poly) >= 3:
        unique = [c for i, c in enumerate(poly) if c[0] != poly[i-1][0]]
        if len(unique) >= 3:
            yield [_vertex(p, attr) for p, attr in unique]


def sculpt(poly):
    """Split only the changed surface. Preserve the topology on untouched ground."""
    xs, ys, _ = zip(*(p for p, a in poly))
    ix, iy = floor(min(xs)/GRID)*GRID, floor(min(ys)/GRID)*GRID
    right = max(ix+GRID, ceil(max(xs)/GRID)*GRID)
    top = max(iy+GRID, ceil(max(ys)/GRID)*GRID)
    if not any(_height(x, y) for x in range(ix, right+1, GRID) for y in range(iy, top+1, GRID)):
        yield from _finish(poly)
        return
    for x in range(ix, right, GRID):
        strip = dc.clip_polygon_halfplane(poly, 1, 0, x)
        strip = dc.clip_polygon_halfplane(strip, -1, 0, -x-GRID)
        for y in range(iy, top, GRID):
            patch = dc.clip_polygon_halfplane(strip, 0, 1, y)
            patch = dc.clip_polygon_halfplane(patch, 0, -1, -y-GRID)
            if patch:
                yield from _finish(dc.clip_polygon_halfplane(patch, -1, -1, -x-y-GRID))
                yield from _finish(dc.clip_polygon_halfplane(patch, 1, 1, x+y+GRID))
