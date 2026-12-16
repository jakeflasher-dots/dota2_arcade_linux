"""One worn climbing path per directed edge, from the ground to the hanging gardens."""
from math import ceil, cos, hypot, sin

from arcade_linux.mapgen.home_sanctuary_vmap import smoothstep
from stonework import WAYMARK, PORCELAIN, center_x, flight
from surfaces import Batch


# Paving and tint in daylight. Layer 3 carries the dressed stone. Native rock on the verge is painted separately.
BLENDS = "materials/blends/"
FERN = BLENDS + "mod_radiant_path_000.vmat"
GLACIER = BLENDS + "mod_radiant_winter_path_000.vmat"
MOSAIC = BLENDS + "mod_radiant_coloseum_000.vmat"
CLIFF = BLENDS + "mod_radiant_000.vmat"
CAVERN = "maps/cavern_assets/blends/mod_radiant_cavern_path_000.vmat"
REEF = "maps/reef_assets/blends/mod_radiant_reef_path_000.vmat"
GARDEN = "maps/journey_assets/blends/mod_radiant_journey_path_000.vmat"
GOLD = "maps/ti10_assets/blends/mod_radiant_ti10_000.vmat"

TRAILS = {
    "lotus_ascent": (
        (FERN, (.96,.91,.74)),
        (GARDEN, (.82,.91,.86)),
        (FERN, (1.,.84,.70)),
        (GLACIER, (.87,.95,1.))),
    "lotus_infernal": (
        (FERN, (.96,.81,.70)),
        (GARDEN, (.95,.85,.82)),
        (MOSAIC, (.99,.81,.68)),
        (MOSAIC, (.96,.76,.81))),
    "lotus_astral": (
        (GARDEN, (.92,.92,.79)),
        (MOSAIC, (.69,.82,.98)),
        (MOSAIC, (.89,.84,.97)),
        (GOLD, (.98,.90,.76))),
    "lotus_abyss": (
        (REEF, (1.,.81,.87)),
        (REEF, (.72,.83,.90)),
        (CAVERN, (.59,.74,.98)),
        (MOSAIC, (.80,.84,.99))),
}


class Trails:
    """Paint one indexed surface per mountain. No entities or update tick per path."""

    def __init__(self, island):
        self.map = island.map_name
        self.ground = island.ground
        self.batch = Batch()

    def join(self, inlay, a, b, branches):
        # Curves use the very same bow as the order filter. Sample in
        # world units so long diagonals retain a continuous centre line.
        dx, dy, rise = b.x-a.x, b.y-a.y, b.z-a.z
        foot, lip = flight(a,b)
        length = hypot(dx,dy)
        seed = a.row*11+a.lane*7+b.lane*3
        material, tint = TRAILS[self.map][b.region-1]
        astral = self.map == "lotus_astral"
        stone = CLIFF
        rim = (.52,.46,.49) if self.map=="lotus_infernal" else (.60,.66,.80)
        if self.map == "lotus_ascent":
            rim = (.69,.75,.70)
            if b.region == 4:
                stone = BLENDS + "mod_radiant_winter_000.vmat"
                rim = (.89,.95,1.)
        if self.map == "lotus_abyss":
            rim = (.49,.65,.71)

        def exit_y(p, inner):
            outer = p.y
            for _ in range(12):
                y = .5*(outer+inner)
                if hypot(center_x(a,b,y)-p.x,y-p.y) > p.radius-6:
                    inner = y
                else:
                    outer = y
            return inner
        y0, y1 = exit_y(a,foot), exit_y(b,lip)
        if y1-y0 < 100:
            raise ValueError(f"No room for trail from {a.id} to {b.id}")

        # Tangent-aligned sections let the two shoulders of an inclined
        # traverse meet the terrain at the same height as the route cut.
        def section(y):
            t = (y-a.y)/dy
            slope = (dx+4*a.bow*(1-2*t))/dy
            norm = hypot(1,slope)
            x = center_x(a,b,y)
            clear = min((abs(x-center_x(p,q,y)) for p,q in branches
                         if p is not a or q is not b), default=530)
            # Narrow the saddle at forks. Crumbled sides may touch below
            # the tread, but the upper surfaces must remain separate.
            radius = (85 if b.kind == "T" else 64)+5*sin(seed+y/53)+4*cos(y/28)
            width = max(14,min(radius,clear*.425/norm))
            u = (y-y0)/(y1-y0)
            start, end = (foot-19,lip-21) if astral else (foot,lip)
            h = max(0,min(1,(y-start)/(end-start)))
            z = a.z+rise*(.83*h+.17*h*h*(3-2*h))
            fade = smoothstep(0,.15,u)*smoothstep(0,.15,1-u)

            def point(lateral):
                px,py = x+lateral/norm,y-lateral*slope/norm
                base = z-40 if astral else self.ground(px,py)
                d = abs(lateral)/width
                weather = 2*sin(px/28+py/33+seed)+1.2*cos(px/11-py/22)
                # Give the tread a flat bed. Preserve a little more cover over
                # the rough coral mesh where two triangulations cross between
                # sampled points. Taper only beneath the lip of a pedestal.
                cover = 16 if self.map=="lotus_abyss" else 11
                bed = z + (6+weather+2*sin(17*u+seed)-2*d*d)*fade
                bias = smoothstep(0,.085,u)*smoothstep(0,.085,1-u)
                height = max(bed,base+cover*bias) + 1.75
                return px,py,height
            return width,point

        # Strata under the path form a natural rock bridge where the ground
        # drops away. Where a trail meets the slope these faces are buried.
        cuts = max(10,ceil((y1-y0)*length/dy/(18 if self.map=="lotus_abyss" else 25)))
        if cuts%2:
            cuts += 1
        last = []
        batch = self.batch
        peak = None
        for j in range(cuts+1):
            t = j/cuts
            y = y0+(y1-y0)*t
            width, point = section(y)
            line = []
            for side in (-1,1):
                wave = .61*sin(seed+19*t+side*2)+.39*cos(seed*.75+31*t)
                f = 1.17+.12*wave
                lipx,lipy,lipz = point(side*width*f)
                depth = (69+37*wave+32*abs(2*t-1))*(1.15 if astral else 1)
                levels = ((.43,-depth,.40),(.98,-.63*depth,.59),
                          (1.04,-29+7*wave,.76),(1.,-12+4*wave,.92))
                wall = []
                for frac,drop,light in levels:
                    x = lipx+(frac-1)*(lipx-center_x(a,b,y))
                    yy = lipy+(frac-1)*(lipy-y)
                    wall.append(batch.vertex(x,yy,lipz+drop,tuple(v*light for v in rim),
                                (t*length/236,-(lipz+drop)/204),(.04,.04,.96,0)))
                if side<0:
                    line.extend(wall)
                    if j == cuts//2:
                        peak = width
                    for u in (-.87,-.48,0,.48,.87):
                        px,py,pz = point(u*width)
                        wear = .5+.5*sin(seed+px/41+py/89)
                        shoulder = smoothstep(.42,.91,abs(u))*(.42+.18*wear)
                        shade = (1-.17*shoulder)*(.97+.03*wear)
                        mix = (.37*shoulder,.42*shoulder,.99-.9*shoulder,0.)
                        # Arc length gives natural-sized paving on steep
                        # slopes instead of stretching stones up the cliff.
                        v = t*hypot(length*(y1-y0)/dy,rise)
                        line.append(batch.vertex(px,py,pz,tuple(c*shade for c in tint),
                                    ((width*u+seed*57)/66,-(v+seed*91)/66),mix))
                else:
                    line.extend(reversed(wall))
            if last:
                for k in range(len(line)-1):
                    face = material if 4<=k<8 else stone
                    batch.face((last[k],last[k+1],line[k+1]),face)
                    batch.face((last[k],line[k+1],line[k]),face)
                # A ceiling to the ravine, including under the sky roads.
                batch.face((last[0],line[0],line[-1]),stone)
                batch.face((last[0],line[-1],last[-1]),stone)
            last = line

        # Small brass pilgrim marks, aligned to the actual path triangles.
        # Avoid a dangling flat decal over a slope or repeated transverse bars.
        y = (y0+y1)/2
        scale = min(1.,peak/44)
        def stud(s,w):
            _,point = section(y+s*scale)
            x,py,z = point(w*scale)
            return x,py,z+5.0
        for side in (-1,1):
            inlay.face([stud(d,side*w) for d,w in
                        ((15,0),(-6,20),(-15,20),(1,0))][::-side],WAYMARK)
            inlay.faces[-1].material = PORCELAIN

    def mesh(self):
        return self.batch.mesh("mountain_trails",paint=True,shadow=True,separate={CLIFF,BLENDS+"mod_radiant_winter_000.vmat"})
