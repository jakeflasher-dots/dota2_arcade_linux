"""Lotus Ascent terrain, lighting and compiled encounter layout."""
from __future__ import annotations

from bisect import bisect_right
from functools import lru_cache
from itertools import groupby
from math import ceil, cos, hypot, sin
from pathlib import Path
from importlib import import_module
from typing import TYPE_CHECKING

import json
from arcade_linux.mapgen import map_helpers as dota
from arcade_linux.mapgen import dmx_v9_codec as dc
from arcade_linux.mapgen import home_sanctuary_vmap as mesh
from arcade_linux.mapgen.home_sanctuary_vmap import smoothstep
from gardens import scenery
from relief import BENCHES, carve, CHANNELS, headwall, ribs
from watershed import FLOW_EXTENT, flow_texture, reaches, water_mesh
from stonework import center_x, flight, masonry, road_points, SEAT
from paths import Trails

if TYPE_CHECKING:
    from build_route import Stop, Terrace

MAP = "lotus_ascent"
# Keep the entire walkable route above zero. The client clamps its ground
# reference below the start and loses the marble lighting on negative terraces.
FLOOR = 256
PATH = "materials/blends/mod_radiant_path_000.vmat"
BED = "materials/blends/mod_radiant_riverbed_path_000.vmat"
RIDGE = "materials/blends/mod_radiant_000.vmat"
SNOW = "materials/blends/mod_radiant_winter_000.vmat"
FROST = "materials/blends/mod_radiant_winter_path_000.vmat"
ICE_BED = "materials/blends/mod_radiant_winter_riverbed_path_000.vmat"
GRID = 36


class Island:
    map_name = MAP
    GLOBAL = {}
    FLOW = True
    MATERIALS = (PATH, BED, RIDGE, FROST, ICE_BED, SNOW,
                 "materials/blends/mod_radiant_spring_path_000.vmat",
                 "materials/blends/mod_radiant_spring_000.vmat",
                 "materials/blends/mod_radiant_autumn_path_000.vmat",
                 "materials/blends/mod_radiant_autumn_000.vmat")
    SUNLIGHT = (
        ("212 208 203", "111 151 172", "182 201 210", "3.42", "3.76"),
        ("197 209 220", "109 146 182", "163 191 210", "3.18", "3.55"),
        ("223 202 179", "115 148 173", "197 179 164", "3.35", "3.68"),
        ("175 194 216", "106 137 170", "161 184 211", "2.79", "3.07"),
    )

    def scenery(self):
        return scenery(self)

    def surfaces(self):
        return water_mesh(self) if self.map_name == MAP else ()

    def __init__(self, stops: list[Stop], terraces: list[Terrace]):
        self.stops = stops
        self.rows = terraces
        self.northings = [p.y for p in terraces]
        self.groups = [list(peers) for _, peers in groupby(stops, key=lambda p:p.row)]
        self.named = {p.id:p for p in stops}
        self.south, self.north = self.rows[0].y, self.rows[-1].y
        self.stride = (self.north-self.south)/(len(self.rows)-1)
        self.reaches = list(reaches(self.rows))
        self.falls = {}
        for side in (-1, 1):
            y = self.north + 230 + side*85
            self.falls[side] = (self.shore(side, y)[1], y)
        # Restrict verge-distance work to nearby segments at build time.
        self.roads = {}
        for a in stops:
            for dest in a.to:
                b = stops[dest]
                points = list(road_points(a, b))
                for (ax, ay), (bx, by) in zip(points, points[1:]):
                    dx, dy = bx - ax, by - ay
                    segment = (ax, ay, dx, dy, 1 / (dx * dx + dy * dy), a, b)
                    for band in range((int(ay)-330)//128, (int(by)+330)//128 + 1):
                        self.roads.setdefault(band, []).append(segment)
        self.limit = ceil((max(-self.south, self.north) + 1560) / GRID) * GRID
        # Coarser rows outside the playable ridge cover the unoccluded
        # far corners of the view when panning against a world boundary.
        self.xs = [-6144, -4608, *range(-4032,-3648,96), *range(-3648, -1728, 48),
                   *range(-1728, 1728, 32), *range(1728, 3649, 48),
                   *range(3744,4033,96), 4608, 6144]
        # Pin the main contour breaks, falls and landings. Side trails have
        # their own local bearing and height profile on this common lattice.
        cuts = [-self.limit, self.south]
        for a, b in zip(self.rows, self.rows[1:]):
            cuts.extend((*flight(a, b), b.y))
        cuts.append(self.limit)
        for reach in self.reaches:
            for k in range(6):
                y = reach.toe + k*(reach.lip-reach.toe)/5
                if all(abs(y-cut) > 8 for cut in cuts):
                    cuts.append(y)
        cuts.sort()
        self.ys = [-self.limit-1400]
        for a, b in zip(cuts, cuts[1:]):
            count = ceil((b-a)/GRID)
            self.ys.extend(a + (b-a)*j/count for j in range(count))
        self.ys.extend(range(self.limit, self.limit+1810, 90))
        self.ys.extend((self.limit+2610, self.limit+4420))
        self.benches = [[] for _ in self.rows]
        for key, dx, dy, r in (BENCHES if self.map_name == MAP else ()):
            p = self.named[key]
            self.benches[p.row].append((p.x+dx, p.y+dy, p.z, r))
        self.samples = [self.sample(x, y) for y in self.ys for x in self.xs]

    def water(self, y):
        return self.reaches[self.section(y)[0]].surface(y)

    def icy(self, y):
        i, t, _, _ = self.section(y)
        return self.rows[i + int(t >= 0.5)].region == 4

    @lru_cache(maxsize=2048)
    def section(self, y):
        """Level landings with the climb concentrated in the steeper trails."""
        i = max(0, min(len(self.rows)-2, bisect_right(self.northings, y)-1))
        a, b = self.rows[i], self.rows[i+1]
        t = smoothstep(a.y, b.y, y)
        foot, lip = flight(a, b)
        climb = mesh.clamp01((y-foot)/(lip-foot))
        winter = (1-t) * (a.region == 4) + t * (b.region == 4)
        return i, t, climb, winter

    def terrace(self, row, x):
        """Keep foundations flat while changing level in the space between seats."""
        group = self.groups[row]
        for l, r in zip(group, group[1:]):
            if x < r.x:
                if x <= l.x+194 or l.z == r.z:
                    return l.z
                return l.z+(r.z-l.z)*smoothstep(l.x+194, r.x-194, x)
        return group[-1].z

    @lru_cache(maxsize=4096)
    def channel(self, y):
        i = self.section(y)[0]
        tier = i+(y-self.rows[i].y)/(self.rows[i+1].y-self.rows[i].y)
        for valley in (CHANNELS if self.map_name == MAP else ()):
            section = valley.at(tier)
            if section is not None:
                return section
        return None

    @lru_cache(maxsize=2048)
    def contour(self, y):
        return ribs(y) if self.map_name == MAP else ()

    @lru_cache(maxsize=4096)
    def shore(self, side, y):
        """Follow separate west and east surveys and tighten the stream at each drop."""
        i, t, _, _ = self.section(y)
        def edge(row):
            p = self.rows[row]
            outer = self.groups[row][0 if side < 0 else -1]
            margin, width, _ = p.west if side < 0 else p.east
            return outer.x+side*margin, width

        a, w = edge(i)
        b, v = edge(i+1)
        bend = 31*sin(y/207+side) + 18*cos(y/104-side)
        narrows = 1 - smoothstep(25, 205, abs(y - self.reaches[i].lip))
        coast = (1-t)*a+t*b + bend - side*narrows*39
        width = (1-t)*w+t*v + 29*cos(y/228+side*2)-52*narrows
        return coast, coast + side*max(115, width)

    @lru_cache(maxsize=1024)
    def span(self, i, y):
        """Bridge groups include their entire gorge, ending halfway to a parallel cut."""
        if self.rows[i].crossing == "cut":
            return None
        tracks = [(center_x(a,self.stops[j],y), a.crossing != "cut") for a in self.groups[i] for j in a.to]
        west = next(k for k, (_,deck) in enumerate(tracks) if deck)
        east = max(k for k, (_,deck) in enumerate(tracks) if deck)
        l = (tracks[west-1][0]+tracks[west][0])/2 if west else -4600
        r = (tracks[east][0]+tracks[east+1][0])/2 if east+1<len(tracks) else 4600
        return l, r

    def nearest_road(self, x, y):
        d2 = 330**2
        along = y
        edge = None
        for ax, ay, dx, dy, scale, a, b in self.roads.get(int(y//128), ()):
            if abs(x-ax) > 490:
                continue
            t = max(0, min(1, ((x - ax)*dx + (y - ay)*dy)*scale))
            d = (x - ax - t*dx)**2 + (y - ay - t*dy)**2
            if d < d2:
                d2, along, edge = d, ay + t*dy, (a, b)
        return d2**0.5, along, edge

    def distance(self, x, y):
        return self.nearest_road(x, y)[0]

    def sample(self, x, y):
        i, t, climb, winter = self.section(y)
        low, high = self.terrace(i, x), self.terrace(i+1, x)
        floor = low + (high-low)*climb
        water = self.water(y)
        side = 1 if x >= 0 else -1
        coast, stream = self.shore(side, y)
        wave = sin(y/192+x/251)*cos(x/176-y/247)
        grain = 0.54*sin(x/71+y/89)+0.29*cos(x/39-y/55)+0.17*sin(y/22+x/35)
        reach = self.reaches[i]
        drop = 1 - smoothstep(46, 236, abs(y-reach.lip))
        offset = side*(x-stream)
        bar = smoothstep(34, 196, abs(offset+36*grain))
        depth = 26-15*bar + 6*wave + 4*grain + 7*cos(y/93+side)
        bed = water - max(6, depth)
        bank = max(side*(x-coast)-35*wave-22*grain,
                   self.south-y-369 + x*x/1220 + 52*wave + 18*grain, y-self.north-824)
        shore = 1-smoothstep(-174, 76, bank)

        # A steep gorge wall, sloping ledge and staggered upper escarpment.
        # The wall has a separate ridgeline so it can butt into the stream on
        # one side of a bend and recede into scree and trees on the other.
        distance = offset + 44*sin(y/406+2*side) + 29*wave + 18*grain + 52*drop
        ridge = 0.46*smoothstep(143, 257, distance) + 0.54*smoothstep(421, 602, distance)
        ridge += 0.39*smoothstep(944, 1160, distance+102*wave)
        ridge *= 1-smoothstep(560, 1590, self.south-y)
        alpine = smoothstep(self.south, self.north, y)
        a, b = self.rows[i], self.rows[i+1]
        lower, upper = (a.west, b.west) if side < 0 else (a.east, b.east)
        crest = (1-t)*lower[2]+t*upper[2] + 52*cos(y/241+side) + 62*wave + 24*grain
        for axis, scale, band, rise in self.contour(y):
            crest += rise * max(0, band-((x-axis)*scale)**2)**2
        bluff = smoothstep(-285, -158, bank) * smoothstep(-0.2, 0.75, sin(y/352+side*2)+wave)
        foot, lip = flight(a, b)
        mid = (foot+lip)*0.5 + 38*sin(x/157+i) + 22*cos(x/76+i*3)
        span = 50 + 10*sin(x/127-i*2)
        shelf = low + (high-low) * smoothstep(mid-span, mid+span, y)
        relief = 27*wave + 17*grain + bluff*(96+111*alpine)
        # The far bank follows its own broad saddles. A ledge in the river
        # must not leave a matching sawtooth in the mountain above it.
        hills = (1-t)*reach.lower+t*reach.upper-24+crest*ridge
        height = bed + (hills-bed)*smoothstep(0, 0.35, ridge) + shore*max(0, shelf-bed+relief)
        # Two springs feed the streams from separate notches in the summit headwall.
        if y >= self.north:
            fx, fy = self.falls[side]
            lateral = abs(x - fx)
            wall = smoothstep(54, 186, y-fy + 118*smoothstep(74, 215, lateral))
            wall *= 1 - smoothstep(343, 658, lateral)
            back = headwall(x, y-self.north, wave, grain)
            height = max(height, bed + max((366+46*wave)*wall, back))

        # Keep the landing footprints level, with independent narrow cuts for the paths.
        road, along, edge = self.nearest_road(x, y)
        d, seat_height = 330, None
        for group in self.groups[i:i+2]:
            for p in group:
                clearance = hypot(x-p.x,y-p.y)-p.radius
                if clearance < d:
                    d, seat_height = clearance, p.z
        d = min(d, hypot(x*0.47, y-self.south+35)-159+13*wave,
                hypot(max(0, abs(x)-305), max(0, self.north-y+83, y-self.north-750))-102)
        # Cross-slope flights follow the local branch bearing, leaving the
        # terraced hillside exposed in the wedges between them.
        if road < 133 and edge is not None and edge[0].row == i:
            src, dst = edge
            start, end = flight(src, dst)
            cut = mesh.clamp01((along-start)/(end-start))
            bedding = src.z + (dst.z-src.z)*cut
            floor += (bedding-floor)*(1-smoothstep(64, 126, road))
        if seat_height is not None:
            floor += (seat_height-floor)*(1-smoothstep(43, 82, d))
        # Deep notches between tracks, broad turf benches, and ribs of
        # exposed stone. Keep the rock parallel to the tread at each cut.
        ramp = smoothstep(59, 113, road)
        skirt = smoothstep(53, 134, d)
        crest_factor = smoothstep(101, 206, road) * smoothstep(60, 140, d)
        height += crest_factor * shore * (36+27*alpine) * (wave+grain)
        rock = shelf + (height-shelf)*smoothstep(74, 164, road)
        z = floor + (rock-floor)*ramp*skirt

        # The water sheet continues beneath the mountain. Cover it on the
        # dry slopes before excavating the designated channels and spans.
        if z < water+40:
            cover = (1-smoothstep(-122, 18, bank))*smoothstep(42,95,d)
            z += (water+40-z)*cover
        if a.crossing != "cut":
            # Remove the hillside beneath the span. The bridge mesh carries
            # its own stringers. Leave the two abutments on solid ground.
            phase = (y-foot)/(lip-foot)
            hollow = smoothstep(-0.18, 0.27, phase+0.12*grain+0.15*wave)
            hollow *= 1-smoothstep(0.74, 1.15, phase+0.11*wave)
            west, east = self.span(i, y)
            hollow *= max(0, 1-ridge)*smoothstep(46, 130, d)*smoothstep(-102, 102, min(x-west, east-x))
            z += (bed-z)*hollow

        z = carve(z, bed, x, y, self.channel(y), road, d, grain)
        for levels in self.benches[i:i+2]:
            for bx, by, bz, r in levels:
                if abs(x-bx) < r+90 and abs(y-by) < r+90:
                    w = 1-smoothstep(r-9, r+90, hypot(x-bx,y-by))
                    z += (bz-z)*w
        # Leave space for the raised pavement on a slanted
        # climb without cutting into the level footing of either pedestal.
        if edge is not None:
            recess = 1-smoothstep(47, 86, road)
            z -= min(11,max(0,z-water-9))*recess*smoothstep(43, 69, d)
        path = 1-smoothstep(-26, 28, d+12*wave+11*grain)
        grass = smoothstep(0, 40, z-water)*(1-path)
        pebbles = smoothstep(0, 15, water-z)
        weights = ((0.64+0.21*wave-0.27*winter)*grass + (0.63+0.21*wave)*pebbles,
                   (0.47-0.28*wave+0.18*winter)*grass + 0.32*pebbles, 0.93*path, 0.0)
        land = smoothstep(-12, 42, z-water)
        # Tint the shallow gravel bars turquoise. On land warmth gives way
        # to blue slate and wind-scoured snow just above the maple terraces.
        pine = smoothstep(5, 7, i+t)*(1-smoothstep(11, 13, i+t))
        rust = smoothstep(11, 14, i+t)*(1-winter)
        shade = 0.92+0.046*wave+0.032*grain-0.09*pine-0.03*ridge
        dry = (shade*(0.99-0.08*pine-0.06*winter+0.06*rust),
               shade*(1-0.09*rust), shade*(0.97-0.11*rust+0.08*pine+0.05*winter))
        wet = (0.66+0.1*wave, 0.85, 0.88)
        tint = tuple(min(1, w+(v-w)*land) for w,v in zip(wet,dry)) + (0.27*land,)
        return z, weights, tint

    def ground(self, x, y):
        """Barycentric height on the two actual VMAP triangles, including at a cliff toe."""
        i, j = bisect_right(self.xs, x)-1, bisect_right(self.ys, y)-1
        n = len(self.xs)
        if not (0 <= i < n-1 and 0 <= j < len(self.ys)-1):
            raise ValueError(f"off-map placement at ({x}, {y})")
        u = (x-self.xs[i]) / (self.xs[i+1]-self.xs[i])
        v = (y-self.ys[j]) / (self.ys[j+1]-self.ys[j])
        index = j*n+i
        a, b, c, d = (self.samples[index+k][0] for k in (0, 1, n, n+1))
        if u >= v:
            return (1-u)*a + (u-v)*b + v*d
        return (1-v)*a + (v-u)*c + u*d

    def terrain(self) -> mesh.SanctuaryMeshSpec:
        xs, ys = self.xs, self.ys
        n = len(xs)
        positions = [(x, y, self.samples[j*n+i][0]) for j, y in enumerate(ys) for i, x in enumerate(xs)]
        blends = [s[1] for s in self.samples]
        tints = [s[2] for s in self.samples]
        frost = []
        seasons = []
        normals, tangents, faces = [], [], []
        for j, y in enumerate(ys):
            for i in range(n):
                v = j*n+i
                west, east = positions[v-(i > 0)], positions[v+(i+1 < n)]
                south, north = positions[v-n*(j > 0)], positions[v+n*(j+1 < len(ys))]
                normal = mesh._norm3((west[2]-east[2]) / (east[0]-west[0]),
                                     (south[2]-north[2]) / (north[1]-south[1]), 1)
                normals.append(normal)
                tangents.append(mesh._tangent(normal, 1, 0, 0, -1))
                # The slope drives the cliff weight, so grass grows back on ledges
                # regardless of their absolute height above the start of the map.
                z, mix, tint = self.samples[v]
                # The two regional blends use the same cliff texture but
                # different tints. Run the snowline around individual buttresses,
                # through shared bare rock, rather than across a horizontal seam.
                x = xs[i]
                # Break first at the west waterfall and last at the east
                # bell. Stay between the benches inside the path network.
                west_cut = 71*(1-smoothstep(-1160,-270,x))
                east_cut = 50*smoothstep(370,1190,x)
                offset = west_cut-east_cut+21*sin(x/192)+17*cos(x/86)+12*sin(x/47+y/96)
                offset += smoothstep(1550, 2110, abs(x))*(82*sin(x/236)+51*cos(x/103))
                winter = self.section(y+offset)[3]
                frost.append(winter)
                if self.map_name == MAP:
                    # Follow the ridges around the pools. The forward edge
                    # of the autumn forest crosses the fork through bare rock.
                    band_y = y + offset + 116*sin(x/302+y/376)
                    spring = self.rows[6].y + 151 - band_y
                    leaves = band_y - self.rows[12].y - 162
                    seasons.append((spring,leaves))
                seam = 1-smoothstep(0.13, 0.35, abs(winter-0.5)) if self.map_name == MAP else 0
                if seasons:
                    seam = max(seam,1-smoothstep(42,153,abs(leaves)))
                    # Spring and Radiant have the same second turf channel.
                    share = 1-smoothstep(40,151,abs(spring))
                    mix = (mix[0]*(1-share),mix[1]+mix[0]*share,mix[2],0)
                    blends[v] = mix
                cliff = smoothstep(0.032, 0.19, 1-normal[2])
                # Central differences can flatten a narrow spur when the
                # opposite slopes cancel. Keep stone on both shoulders.
                steep = max(abs(z-nb[2])/max(1,abs(x-nb[0])+abs(y-nb[1]))
                            for nb in (west,east,south,north))
                cliff = max(cliff, smoothstep(0.72, 1.65, steep))
                cliff = max(seam, cliff)
                cliff *= smoothstep(0, 26, z-self.water(y))
                if cliff:
                    # The 7.42 Radiant bank uses its rock channel alone on
                    # steep faces. Taper grass out instead of stretching it.
                    rock = cliff*(0.89-0.21*winter) + seam*cliff*0.10
                    blends[v] = (mix[0]*(1-cliff), mix[1]*(1-cliff), rock, 0)
                    tints[v] = (tint[0], tint[1], tint[2], 0.27+0.73*cliff)
                if i+1 < n and j+1 < len(ys):
                    faces.extend(((v, v+1, v+n+1), (v, v+n+1, v+n)))
        topo = mesh.build_halfedges(len(positions), faces)
        indices = topo[1]
        depths = [self.water(y)-z for _, y, z in positions]
        materials = []
        cobbles = set()
        exposed = set()
        for face in faces:
            wet = [depths[v] > 0 for v in face]
            # Only the level landings use cobbles. Keep every shared edge on
            # the matching grass layers of the two Radiant materials.
            path = any(self.samples[v][1][2] > 0 for v in face) and all(
                normals[v][2] > 0.96 and abs(frost[v]-0.5) > 0.30 for v in face)
            snowy = sum(frost[v] for v in face) > 1.5
            slot = (3 if snowy else 0) + (1 if all(wet) else 0 if path else 2)
            if seasons and not snowy and not all(wet):
                spring = sum(seasons[v][0] for v in face)>0
                autumn = sum(seasons[v][1] for v in face)>0
                if spring or autumn:
                    slot = (6 if spring else 8) + int(not path)
            materials.append(slot)
            if path:
                cobbles.update(face)
            else:
                exposed.update(face)
            if any(wet) and not all(wet):
                # The blend channels mean different things in the two materials.
                # Meet on their sand texture across every shoreline edge.
                for v in face:
                    if depths[v] > 0:
                        blends[v] = (0, 0, 0, 0)
                        tints[v] = (*tints[v][:3], 0)
        # The third layer is paving on one material and cliff on the
        # other. Share turf at joints, keeping cobbles off a steep face.
        for v in cobbles:
            if v not in exposed:
                blends[v], tints[v] = self.samples[v][1:]
            elif depths[v] <= 0:
                blends[v] = (0.50, 0.46, 0, 0)
                tints[v] = (*tints[v][:3], 0.27)

        def corner_tint(he, v):
            # Match cliff_wall002 on the snowy side of the material boundary.
            tint = tints[v]
            face = topo[3][he]
            if self.map_name == MAP and face >= 0 and materials[face] == 5 and frost[v] < 0.98:
                w = 1-smoothstep(0.51, 0.98, frost[v])
                return (tint[0]*(1-0.23*w), tint[1]*(1-0.26*w), tint[2]*(1-0.40*w), tint[3])
            return tint

        return mesh.make_poly_mesh_spec(
            (0, 0, 0), positions, faces, materials, list(self.MATERIALS),
            [(positions[v][0]/128, -positions[v][1]/128) for v in indices],
            [normals[v] for v in indices], [tangents[v] for v in indices], [blends[v] for v in indices],
            [(0.25, 0.25)] * len(faces), [(1, 0, 0, 0)] * len(faces), [(0, -1, 0, 0)] * len(faces),
            topo, he_tint=[corner_tint(h, v) for h, v in enumerate(indices)],
            he_blend1=[(0.49, 0.62, 1.0, 0.0) if normals[v][2] < 0.89 else (0.50, 0.55, 0.45, 1.0)
                       for v in indices], tag="carved_gardens",
        )

    def world(self):
        low, high = self.south - 624, self.north + 672
        entities, _ = mesh.build_global_entities_specs(
            world_bounds_min=(-2240, low, FLOOR-768), world_bounds_max=(2240, high, self.rows[-1].z+2304),
            minimap_min=(-FLOW_EXTENT, -FLOW_EXTENT, FLOOR), minimap_max=(FLOW_EXTENT, FLOW_EXTENT, FLOOR),
            map_stem=self.map_name,
        )
        for ent in entities:
            if ent.classname == "info_courier_spawn_radiant":
                continue
            if ent.classname.startswith("info_player_start"):
                p = self.rows[-1] if ent.classname == "info_player_start_badguys" else self.rows[0]
                ent.origin = (p.x, p.y, p.z+8)
                ent.angles = (0, 90, 0)
            elif ent.classname == "env_fog_controller":
                ent.properties.update(fogenable="0", fogmaxdensity="0")
            elif ent.classname == "env_global_light":
                ent.angles = (62, 22, 0)
                ent.properties.update(color="209 205 201 255", lightscale="3.4", fow_darkness="0",
                                      ambientcolor1="109 146 170 255", ambientcolor2="151 167 186 255",
                                      specularcolor="81 138 165 255", specularpower="28")
                ent.properties.update(self.GLOBAL)
            elif ent.classname == "water_lod_control":
                ent.properties.update(cheapwaterstartdistance="10000", cheapwaterenddistance="20000")
            elif ent.classname == "env_tonemap_controller":
                ent.properties["targetname"] = "lotus_tonemap"
            yield ent

        # 7.42 uses overlapping lightinfo volumes. Their blend follows
        # the free camera, including previews away from the player.
        for region, (sun, sky, bounce, key, fill) in enumerate(self.SUNLIGHT, 1):
            rows = [p for p in self.rows if p.region == region]
            if not rows:
                continue
            start, end = rows[0], rows[-1]
            radius = hypot(end.y-start.y, end.z-start.z)*0.5
            light = mesh._build_home_lightinfo_kv(self.map_name)
            light.update(targetname=f"lotus_sky_{region}", inner_radius=str(int(radius+105)),
                         outer_radius=str(int(radius+2100)), weather_type="0")
            light.pop("weather_effect")
            for period in ("day", "night"):
                for name, value in {
                    "light_direction": "60 39 0", "ambient_direction": "0 23 0", "specular_power": "29",
                    "color": sun+" 255", "light_scale": key, "ambient_color": sky+" 255",
                    "shadow_color": bounce+" 255", "shadow_secondary_color": bounce+" 255",
                    "shadow_scale": "0.58", "shadow_ground_scale": "0.62",
                    "ambient_scale": fill, "fog_start": "1370", "fog_end": "4200",
                    "fog_color": "151 201 219", "height_fog_density": "0", "fow_darkess": "0",
                }.items():
                    light[f"{name}_{period}"] = value
            center = (0, (start.y+end.y)/2, (start.z+end.z)/2)
            yield mesh.make_entity_spec("ent_dota_lightinfo", center, light)


def new_island(name, stops, terraces):
    cls = Island if name == MAP else import_module(name.removeprefix("lotus_")).Mountain
    cls.map_name = name
    return cls(stops, terraces)


def live_category(ent):
    if ent.classname == "ambient_creatures":
        return "wildlife"
    if ent.classname in ("info_particle_system", "dota_world_particle_system"):
        return "particles"
    if ent.classname == "env_deferred_light_client_only":
        return "lights"
    # A client tree with a non-default mesh bodygroup is permanent vegetation.
    if ent.classname == "prop_dynamic_clientside" and ent.properties.get("DefaultAnim"):
        return "animation"
    return "scenery"


def record_decoration(environment, ent):
    """Live props and lights get spawn records. Named emitters start inert."""
    kv = ent.properties

    def vec(v):
        return " ".join(f"{n:.3f}" for n in v)

    position = dict(origin=vec(ent.origin), angles=vec(ent.angles))
    if ent.classname == "env_deferred_light_client_only":
        # The map compiler can remove named lamps. Record the transform
        # and instantiate a server-controlled light only while on this act.
        environment["lamps"].append({**kv, **position, "spawnflags":"1"})
        return
    if not kv.get("DefaultAnim") or len(set(ent.scales)) != 1:
        raise ValueError(f"Animated scenery needs an idle clip and uniform scale: {kv['model']}")
    environment["props"].append({**position, "model":kv["model"], "scale":str(ent.scales[0]),
        "rendercolor":kv["rendercolor"], "DefaultAnim":kv["DefaultAnim"], "skin":kv["skin"],
        "disableshadows":kv["disableshadows"]})


def assemble_island(doc, ids, children, island, figures, *, x=0, multiple=False, primary=True, spawn=None, recipes=None, omit=(), keep=0):
    """Emit the real world for both single-map builds and the optional residency scene."""
    name = island.map_name
    if recipes is not None:
        recipes[name] = dict(props=[], emitters=name+"_effects", lamps=[])
    cutoff = island.rows[keep].y+island.stride/2 if keep else -16384
    counts = dict(actors=0, particles=0, wildlife=0, lights=0, animation=0, scenery=0)
    for ent in (*island.world(), *island.scenery()):
        cls = ent.classname
        shared = cls in ("world_bounds", "dota_minimap_boundary", "env_global_light", "env_tonemap_controller",
                         "env_fog_controller", "water_lod_control", "env_wind", "ent_dota_game_events",
                         "info_player_start_goodguys", "info_player_start_badguys", "info_player_start_dota")
        if shared and not primary:
            continue
        if multiple and cls == "world_bounds":
            ent.properties.update(min=f"-14592 {island.south-624} {FLOOR-768}",
                                  max=f"14592 {island.north+672} {island.rows[-1].z+2304}")
        if multiple and cls == "dota_minimap_boundary":
            ent.origin = tuple(value*1.5 if k < 2 else value for k,value in enumerate(ent.origin))
        category = live_category(ent)
        if category in omit and ent.origin[1] > cutoff:
            continue
        if spawn and cls in ("info_player_start_goodguys","info_player_start_dota"):
            ent.origin = spawn
        elif x and (not shared or cls.startswith("info_player_start")):
            ent.origin = (ent.origin[0]+x,*ent.origin[1:])
            if not primary and "targetname" in ent.properties:
                ent.properties["targetname"] = name+"_"+ent.properties["targetname"]
        counts[category] += 1
        if recipes is not None:
            scene = recipes[name]
            if category in ("animation","wildlife","lights"):
                record_decoration(scene, ent)
                continue
            if category == "particles":
                # Non-aggregated server entities accept Start and DestroyImmediately.
                ent.classname = "info_particle_system"
                ent.properties.update(targetname=scene["emitters"], start_active="0",
                                      clientSideEntity="0", aggregate="0")
        children.append(dc.add_sanctuary_entity_spec(doc, ids, ent))

    for stop in island.stops[1:-1]:
        if "actors" in omit and stop.row > keep:
            continue
        live = figures[stop.kind]["live"]
        target = ("lotus" if primary else name) + "_stop_" + stop.id
        actor = mesh.make_entity_spec("prop_dynamic", (stop.x+x, stop.y, stop.z + SEAT + live["lift"]), {
            "model": live["model"], "targetname": target, "solid": "0",
            "CreateNavObstacle": "0", "DefaultAnim": live["idle"], "AnimateOnServer": "0",
            "animationloopmode": "ANIM_LOOP_MODE_LOOPING", "renderamt": "255", "idleanim": live["idle"],
            "idleanimationloopmode": "ANIM_LOOP_MODE_LOOPING", "randomizecycle": "1",
        }, angles=(0, live["yaw"] + stop.facing, 0), scales=(live["scale"] * stop.scale,) * 3)
        children.append(dc.add_sanctuary_entity_spec(doc, ids, actor))
        counts["actors"] += 1

    def add_surface(surface):
        if multiple:
            # Taper the spare outer skirt only, preserving the entire playable route.
            # No shared vertices or materials between the four mountains.
            extent = max(abs(v[0]) for v in surface.positions)
            if extent > 3940:
                factor = (3940-3160)/(extent-3160)
                def taper(u):
                    return u if abs(u) <= 3160 else (1 if u>0 else -1)*(3160+(abs(u)-3160)*factor)
                surface.positions = [(taper(u),v,w) for u,v,w in surface.positions]
            surface.origin = (surface.origin[0]+x,*surface.origin[1:])
        children.append(dc.add_sanctuary_mesh_spec(doc, ids, surface))

    for surface in island.surfaces():
        add_surface(surface)
    add_surface(island.terrain())
    trails = Trails(island)
    stones, surface = masonry(island, trails).mesh("marble_basins")
    add_surface(trails.mesh())
    surface["disableShadows"] = int(name == "lotus_astral")
    if x:
        for face in stones:
            face.corners = [((sx+x,sy,sz), attributes) for (sx,sy,sz), attributes in face.corners]
    roads = dc.add_cmap_mesh_from_polys(doc, ids, stones, surface)
    if roads is None:
        raise ValueError("the flagstones and basins yielded no geometry")
    children.append(roads)
    return counts


def build_landscape(maps: Path, name: str, stops: list[Stop], terraces: list[Terrace], figures: dict,
                    *, stem=None, additional=(), origin=0, spawn=None, manifest=None, omit=(), keep=0):
    island = new_island(name, stops, terraces)
    stem = stem or name
    doc, ids, children = dc.create_vmap29_document(mesh.WORLDSPAWN_ENTITY_PROPS, fixup_entity_names=True)
    recipes = {} if manifest else None
    stats = {name: assemble_island(doc, ids, children, island, figures, x=origin, multiple=bool(additional),
                                   recipes=recipes, spawn=spawn,
                                   omit=omit if not additional else (), keep=keep)}
    for stage, x, sites, rows in additional:
        stats[stage] = assemble_island(doc, ids, children, new_island(stage, sites, rows), figures,
                                       x=x, multiple=True, primary=False, recipes=recipes, omit=omit)
    dc.finalize_vmap29_document(doc, ids)
    dc.write_dmx_v9(maps / f"{stem}.vmap", doc)
    for tex, texture in [("fog_opacity_map", dota.encode_tga_rgba(128, 128, bytes((0, 0, 0, 255))*128**2)),
                          ("fog_flow_map", dota.encode_tga_rgba(128, 128, bytes((128, 128, 0, 255))*128**2)),
                          ("water_flow_map", flow_texture(island, 1.5 if additional else 1, origin) if island.FLOW else
                           dota.encode_tga_rgba(128, 128, bytes((128, 128, 0, 255))*128**2))]:
        dc.write_bytes_if_changed(maps / stem / f"{tex}.tga", texture)
        mesh.write_text_if_changed(maps / stem / f"{tex}.vtex", dota.format_map_vtex(stem, tex))
    if manifest:
        mesh.write_text_if_changed(manifest, json.dumps(recipes, separators=(",",":")))
    print(f"[{stem}] map entities {stats}", flush=True)
    return stats
