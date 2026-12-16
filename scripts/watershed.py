"""Hydrology shared by the bed, water mesh, flow map and waterfall props."""
from dataclasses import dataclass
from math import ceil, cos, sin, pi

from arcade_linux.mapgen import map_helpers as dota
from arcade_linux.mapgen import home_sanctuary_vmap as mesh
from arcade_linux.mapgen.home_sanctuary_vmap import smoothstep

FLOW_EXTENT = 10240
SURFACE = "materials/water/water_autumn_000_slope.vmat"


@dataclass(frozen=True)
class Reach:
    lower: float
    upper: float
    toe: float
    lip: float

    def surface(self, y):
        # A pool has a horizontal surface. Between pools the sheet rolls over
        # the lip, accelerates and turns back into the tailwater at the toe.
        if y >= self.lip:
            return self.upper
        if y <= self.toe:
            return self.lower
        t = (self.lip-y)/(self.lip-self.toe)
        return self.upper - (self.upper-self.lower) * t*t*(1.9-0.9*t)


def reaches(rows):
    # The rivers lie progressively further below the walk as the valley deepens.
    # Limit incision on shallow or level maps so no upstream pool drains uphill.
    def pool(p):
        return p.z - 98 - min(204, (p.z-rows[0].z)*0.047)

    for a, b in zip(rows, rows[1:]):
        lip, run = a.spill
        yield Reach(pool(a), pool(b), lip-run, lip)


def flow_texture(island, scale=1, origin=0) -> bytes:
    """Trace the thalweg downhill, spreading the current across the pools."""
    size = 1024
    extent = FLOW_EXTENT*scale
    cell = 2*extent/size
    pixels = bytearray(bytes((128, 128, 0, 255)) * size**2)
    for row in range(size):
        y = extent - (row+0.5)*cell
        grade = (island.water(y+24)-island.water(y-24))/48
        tracks = []
        for side in (-1, 1):
            coast, x = island.shore(side, y)
            across = (island.shore(side, y+64)[1] - island.shore(side, y-64)[1]) / 128
            tracks.append((x, abs(coast-x)+142, across))
        channel = island.channel(y)
        if channel:
            x, width = channel
            across = ((island.channel(y+48) or channel)[0] - (island.channel(y-48) or channel)[0])/96
            tracks.append((x, width+32, across))
        for x, width, across in tracks:
            x += origin
            for i in range(int((x-width)/cell), ceil((x+width)/cell)):
                d = (i+0.5)*cell-x
                strength = 1 - smoothstep(min(width/2,44), width, abs(d))
                speed = strength * (56 + 46*min(grade, 1) + 15*sin(y/172+d/81))
                offset = 4*(row*size + size//2 + i)
                pixels[offset] = round(128-speed*max(-1, min(1, across+0.19*sin(y/92))))
                pixels[offset+1] = round(128-speed)
                pixels[offset+2] = round(255*strength)
    return dota.encode_tga_rgba(size, size, pixels)


def chute(island, reach, side, seed):
    """Two overlapping tongues of whitewater. U selects a single strip on
    the native waterfall atlas. The V fade is anchored to the lip and toe."""
    def channel(y):
        if side:
            return island.shore(side,y)[1], 89 + 19*sin(seed)
        x, width = island.channel(y)
        return x, width*0.68
    positions, faces, uvs, normals = [], [], [], []
    for lane, tile in ((-1, 1), (1, 3)):
        base = len(positions)
        # Include every water mesh cross-section. Bow out just beyond
        # the sheet so it cannot cut the scrolling material in half.
        for j in range(8):
            t = max(0, min(1, (j-1)/5))
            y = reach.lip - (reach.lip-reach.toe)*t
            z = reach.surface(y)
            if j == 0:
                y += 47
            elif j == 7:
                y -= 125
            x, width = channel(min(reach.lip, max(reach.toe,y)))
            weight = sin(pi*t)
            y -= (11+7*lane)*weight
            drift = 19*sin(4*t+seed)*weight
            r = width*(0.62+0.12*lane+0.09*cos(seed+j*0.52))
            slope = (reach.surface(y+19)-reach.surface(y-19))/38
            for col in (-1, 1):
                px = x+drift+lane*width*0.31+col*r
                positions.append((px, y, z+4+weight*(9+3*col)))
                uvs.append(((tile+0.5+col*0.48)/16, j/7))
                normals.append(mesh._norm3(0, -slope, 1))
            if j:
                v = base+2*j
                faces.append((v, v+1, v-1, v-2))
    topo = mesh.build_halfedges(len(positions), faces)
    result = mesh.make_poly_mesh_spec(
        (0, 0, 0), positions, faces, [0]*len(faces), ["materials/models/effects/waterfall_00.vmat"],
        [uvs[v] for v in topo[1]], [normals[v] for v in topo[1]], [(1, 0, 0, -1)]*len(topo[1]),
        None, [(0.25, 0.25)]*len(faces), [(1, 0, 0, 0)]*len(faces), [(0, -1, 0, 0)]*len(faces), topo,
        physics="none", disable_shadows=1, render_to_cubemaps=0, tag="cascade",
    )
    result.tint_rgba = (145, 174, 181, 232)
    return result


def inner_falls(island):
    # Terminate inland channels under the rock bridges or into a pool.
    # Do not place a sheet where the submerged toe is missing.
    for i, reach in enumerate(island.reaches):
        for y in (reach.toe-58, reach.toe, reach.lip, reach.lip+30):
            c = island.channel(y)
            if not c or c[1] < 43 or island.ground(c[0], y) >= island.water(y):
                break
        else:
            yield i, reach


def water_mesh(island):
    # Share every break with the streambed triangulation. Single continuous
    # surface also covers the ravines beneath cross-valley bridges.
    ys = [island.ys[0]]
    for reach in island.reaches:
        ys.extend(reach.toe + k*(reach.lip-reach.toe)/5 for k in range(6))
    ys.append(island.ys[-1])
    positions = [(x, y, island.water(y)) for y in ys for x in (island.xs[0], island.xs[-1])]
    faces = [(v, v+1, v+3, v+2) for v in range(0, len(positions)-2, 2)]
    topo = mesh.build_halfedges(len(positions), faces)
    normals = [mesh._norm3(0, (island.water(y-8)-island.water(y+8))/16, 1) for y in ys]
    yield mesh.make_poly_mesh_spec(
        (0, 0, 0), positions, faces, [0]*len(faces), [SURFACE],
        [(positions[v][0]/512, -positions[v][1]/512) for v in topo[1]],
        [normals[v//2] for v in topo[1]], [(1, 0, 0, -1)]*len(topo[1]), None, [(0.25, 0.25)]*len(faces),
        [(1, 0, 0, 0)]*len(faces), [(0, -1, 0, 0)]*len(faces), topo,
        physics="none", disable_shadows=1, tag="river",
    )
    for i, reach in inner_falls(island):
        yield chute(island, reach, 0, i*7)
    for side in (-1, 1):
        for i, reach in enumerate(island.reaches):
            if reach.upper-reach.lower >= 30:
                yield chute(island, reach, side, 2*i+side)
        for i, (a, b) in enumerate(zip(island.reaches, island.reaches[1:])):
            # Keep the animated central strip on the flat water between falls.
            # A single long ribbon would slice diagonally through the drops.
            points = []
            for j in range(7):
                y = a.lip + (b.toe-a.lip)*j/6
                x = island.shore(side, y)[1] + 42*sin(y/129+i)
                points.append((x, y, a.upper-4))
            ribbon = mesh.build_flow_ribbon_mesh_spec(0, 0, {
                "points": points, "half_w": 90 + 26*sin(i*3+side),
                "material": "materials/models/effects/riverflow.vmat",
                "center_rgb": (0.53, 0.80, 0.84, 0.58), "allow_bright_tint": True,
            }, uv_repeat=1260)
            if ribbon is not None:
                # Dota scrolls riverflow along V. The mesh helper emits distance along U.
                ribbon.uvs[:] = [(across, -along) for along, across in ribbon.uvs]
                yield ribbon
