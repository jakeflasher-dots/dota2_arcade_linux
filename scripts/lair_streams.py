"""Water and vertex-painted banks for the two highland springs and the mid ford."""
from __future__ import annotations

from collections import defaultdict
from dataclasses import replace
from math import cos, floor, hypot, sin

from arcade_linux.mapgen import map_helpers as ot
from arcade_linux.mapgen import dmx_v9_codec as dc
from lair_relief import FEEDER_LIP, FEEDER_SHORE, FEEDER_Y, RIVER_WATER, WATER, river_axis, stream

_WEST = "materials/blends/mod_radiant_spring_riverbed_path_000.vmat"
_EAST = "materials/blends/mod_dire_riverbed_path_000.vmat"


def flow_texture(offset, span, fortress_offset=None):
    """Match the stock linear flow texture. Its first row faces negative world Y."""
    pitch = 16
    size = 2*span // pitch
    if size*pitch != 2*span or size % 4:
        raise ValueError("Water flow bounds must fit the 16-unit grid and DXT1 blocks")
    pixels = bytearray(bytes((11, 20, 0, 255))*size*size)
    inv_sqrt2 = 0.7071067811865476
    for j in range(size):
        y = (j+.5)*pitch - span
        if -1400 < y < 900:
            axis = river_axis(y)
            slope = (river_axis(y-48) - river_axis(y+48)) / 96
            for i in range(size):
                x = (i+.5)*pitch - span - offset
                if not -2304 < x < 1376:
                    continue
                distance, (dx, dy) = stream(x, y)
                mid = abs(x - axis)
                if mid < distance and y < 865:
                    # The fast thread swings across the bend and picks up the
                    # lateral push of the east fall on its way to the south lip.
                    dx, dy = slope + .16*sin(y/96 + x/68), -1.
                    dx -= .71 * (1 - ot.smoothstep(32, 215, hypot(x-FEEDER_SHORE, y-FEEDER_Y)))
                    strength = 1 - ot.smoothstep(65, 245, mid)
                else:
                    strength = 1 - ot.smoothstep(28, 186, distance)
                if strength > 0:
                    # RG carries the heading, B attenuates the current under
                    # the banks. Fading the vector as well loses the ripples.
                    scale = 124 / hypot(dx, dy)
                    k = 4*(j*size+i)
                    pixels[k:k+3] = bytes((round(128-scale*dx), round(128+scale*dy), round(255*strength)))
        # Stage 2 Dark Carnival river flows NW -> SE across local X in [-1088..+512], Y in [-576..+832].
        if fortress_offset is not None and -600 < y < 860:
            for i in range(size):
                fx = (i+.5)*pitch - span - fortress_offset
                if not -1120 < fx < 544:
                    continue
                u = (fx + y) * inv_sqrt2  # mid-lane axis (river center ~ -90)
                v = (fx - y) * inv_sqrt2  # NW -> SE river axis
                if not (-480 < u < 310 and -1220 < v < 520):
                    continue
                bank = abs(u + 90.0)
                strength = 1.0 - ot.smoothstep(180.0, 390.0, bank)
                if strength > 0:
                    ripple = 0.14 * sin(v / 110.0 + u / 80.0)
                    dx = inv_sqrt2 + ripple * inv_sqrt2
                    dy = -inv_sqrt2 + ripple * inv_sqrt2
                    scale = 124 / hypot(dx, dy)
                    k = 4 * (j * size + i)
                    pixels[k:k+3] = bytes((round(128 - scale * dx), round(128 + scale * dy), round(255 * strength)))
    return ot.encode_tga_rgba(size, size, pixels)


def _shore(x, y, z):
    """Signed distance to the material change, in widths of the blending band."""
    upper = x <= -704 or x >= 448 or (x >= FEEDER_LIP and -704 <= y <= -384)
    level = WATER if upper else RIVER_WATER
    wave = .14*sin(x/51 + y/69) + .11*cos(y/38 - x/96)
    shore = (level+8-z)/13 if upper else (level+43-z)/56
    # Carry the dry path between and beyond the broken blocks of the ford.
    approach = min((524-abs(x)) / 113, (176-abs(y-.19*x)) / 84)
    return max(shore, approach) + wave, level


def _mix(a, b, t):
    return tuple(u + (v-u)*t for u, v in zip(a, b, strict=True))


def paint_bed(material, piece):
    """Repaint the actual sloping terrain. Never stack a second floor under the water."""
    edge = [_shore(*p) for p, _ in piece]
    if all(m <= 0 for m, level in edge):
        return material, piece

    corners = []
    for (p, source), (m, level) in zip(piece, edge, strict=True):
        x, y, z = p
        attr = source.copy()
        water = ot.smoothstep(-9, 15, level-z)
        shoal = ot.smoothstep(0, .85, m)
        # Both banks use the same river rock in deep water. Expose chipped
        # cliff stone on the shoulders and worn sand/stone between the steps.
        rough = ot.smoothstep(122, 224, abs(y-.19*x))
        tint = .80 + .05*sin(x/76+y/60) + .03*cos(y/41) - .10*shoal + .22*water
        attr["texcoord$0"] = (x/128, -y/128)
        attr["VertexPaintTintColor$0"] = (tint, tint, tint, .24 + .18*water)
        attr["VertexPaintBlendParams$0"] = _mix(
            (0., (.06+.21*rough)*shoal, .04*shoal, .53*rough*shoal),
            (.08, .81 + .09*cos(y/73+x/56), .21 + .09*sin(x/48), .12), water)
        attr["VertexPaintBlendParams1$0"] = _mix((.53, .53, .72, 1.), (.76, .76, .82, .89), water)
        corners.append((p, attr))
    return (_WEST if sum(p[0] for p, _ in piece) < 0 else _EAST), corners


def blend_shores(by_material):
    """Feather grass from the actual shared edge, even where the bank levels off."""
    if not by_material.get(_WEST) or not by_material.get(_EAST):
        raise ValueError("Both banks must reach the mid river")

    def key(point):
        return tuple(round(v, 2) for v in point)

    def vertices(wet):
        return {key(p) for mat, faces in by_material.items() if (mat in (_WEST, _EAST)) == wet
                for face in faces for p, _ in face}

    # Spring sand_path009 and Dire stone_path007 respectively match layer
    # zero of the adjacent turf and ash. Paint identical edge attributes on
    # both faces. Use the existing blend masks to grow grass back inland.
    border = vertices(True) & vertices(False)
    if not border:
        raise ValueError("The wet banks must share their lip with the plateau")
    cells = defaultdict(list)
    width = 168
    for p in border:
        cells[floor(p[0]/width), floor(p[1]/width)].append(p)
    fades = {}
    for mat, faces in by_material.items():
        wet = mat in (_WEST, _EAST)
        for face in faces:
            for i, (p, source) in enumerate(face):
                point = key(p)
                if wet and point not in border:
                    continue
                x, y, z = point
                if point not in fades:
                    a, b = floor(x/width), floor(y/width)
                    d = min((hypot(x-u, y-v, z-w) for j in range(a-1, a+2) for k in range(b-1, b+2)
                             for u, v, w in cells.get((j, k), ())), default=width)
                    fades[point] = ot.smoothstep(0, width-19+15*sin(y/68+x/94), d)
                fade = fades[point]
                if fade >= 1:
                    continue
                tone = .80 + .05*sin(x/76+y/60) + .03*cos(y/41)
                attr = source.copy()
                for name, lip in (("VertexPaintBlendParams$0", (0., 0., 0., 0.)),
                                  ("VertexPaintBlendParams1$0", (.53, .53, .72, 1.)),
                                  ("VertexPaintTintColor$0", (tone, tone, tone, .4 if x < 0 else 0.))):
                    attr[name] = _mix(lip, attr[name], fade)
                face[i] = (p, attr)


def add_streams(doc, ids, land):
    """One flat water surface per elevation, cut to the same outline as the cliffs."""
    layers = {WATER: [], RIVER_WATER: []}
    for face in land.land:
        pts = [p for p, _ in face.corners]
        x0, x1 = min(p[0] for p in pts), max(p[0] for p in pts)
        y0, y1 = min(p[1] for p in pts), max(p[1] for p in pts)
        low = min(p[2] for p in pts)
        # Cut the upper tributary at the cascade. Its surface must never
        # extend over the lower slopes of the ford.
        upper = x1 <= -704 or (x0 >= FEEDER_LIP and y0 >= -704 and y1 <= 768 and
                               (x0 >= 448 or (y1 <= -384 and low >= 210)))
        level = WATER if upper else RIVER_WATER
        if low >= level:
            continue
        corners = []
        for x, y, z in pts:
            uv = (-y/30720, -x/30720)
            corners.append(((x, y, level), {
                "uv0": uv, "uv1": uv, "normal": (0., 0., 1.), "tangent": (0., -1., 0., -1.),
                "tint": (0., 0., 0., 0.), "blend0": (0., 0., 0., 0.),
            }))
        layers[level].append(replace(face, corners=corners, material="materials/water/water_generic_000.vmat"))
    indices = []
    for name, level in (("sl_streams", WATER), ("sl_mid_river", RIVER_WATER)):
        idx = dc.add_cmap_mesh_from_polys(doc, ids, layers[level], {
            "name": name, "physicsType": "none", "disableShadows": 1, "renderToCubemaps": 0,
        })
        if idx is None:
            raise ValueError(f"No {name} surface on the highland stream beds")
        indices.append(idx)
    return indices
