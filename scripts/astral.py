"""Twin Moon. Two suspended temple chains over a moving star field."""
from __future__ import annotations

from itertools import groupby
from math import ceil, cos, exp, hypot, sin, sqrt, tau

from arcade_linux.mapgen import home_sanctuary_vmap as mesh
from gardens import MIST, THRONE_OFFSET, WILD, animate, effect, prop, tree, JOURNEY
from landscape import Island, RIDGE
from arcade_linux.mapgen.home_sanctuary_vmap import smoothstep
from stonework import center_x, flight, SEAT
from surfaces import Batch
from watershed import reaches

TI = "maps/ti10_assets/"
SKY = "materials/models/ui/events/darkmoon_starfield.vmat"
NEBULA = "materials/lotus_ascent/nebula.vmat"
CLIP = "materials/tools/toolsclip.vmat"
BONE = (.85,.85,.79)


def light(x,y,z,color,radius):
    return mesh.make_entity_spec("env_deferred_light_client_only", (x,y,z), {
        "lightcolor": color+" 255", "radius": str(radius), "intensity": "1.5", "falloff": "1.0"})


# The first galleries are continuous. Their two halves fracture at 05..11.
# The crossing is an independent central shrine. Above 13 the two ruined
# acropoleis rise again, coming together in one last hanging garden at 24.
# Each digit is the number of neighbouring landings on one mass of rock.
SHELVES = (
    "1", "3", "22", "32", "33", "112", "22",
    "111", "211", "1211", "1112", "22", "212",
    "22", "32", "22", "113", "22", "31",
    "22", "211", "23", "32", "22", "3", "1", "1",
)
GARDEN = "maps/journey_assets/blends/mod_radiant_journey_path_000.vmat"
GROTTO = "maps/cavern_assets/blends/mod_radiant_cavern_path_000.vmat"
MOSAIC = "materials/blends/mod_radiant_coloseum_000.vmat"
SANCTUM = TI+"blends/mod_radiant_ti10_000.vmat"
CASTLE = "models/events/crownfall/survivors/"
QUARRY = CASTLE+"side_buildings/cf_event_bg_rock.vmdl"
CAVE = "maps/cavern_assets/models/"
GEODE = CAVE+"statues/geode_radiant.vmdl"
COLONNADE = "models/props_stone/column/colosseum_column00"
MOON = "models/heroes/dawnbreaker/debut/models/ruins/battlemaiden_ruins_moon.vmdl"
TEMPLE = CASTLE+"architecture/throne_room/cf_throne_room_entrance_combined.vmdl"
ORACLE = "models/props_structures/statue_mystical001.vmdl"
PRIEST = "models/props/statues/priest/statue_priest.vmdl"
ALTAR = "models/heroes/pedestal/effigy_pedestal_ti5.vmdl"
FLORET = TI+"flowers/flowers_ti10_01.vmdl"
STONE = "models/props_structures/crystal001_refract.vmdl"

# A few distant peaks punctuate the space between the two orbits. Keep the
# central sky open at the long crossing and above the final fall.
INNER = (
    (3,  14,-62,405,155,"cedar"),
    (5, -63, 10,501,174,"moon"),
    (7,-124, 81,374,143,"crag"),
    (9,  36,-71,452,163,"geode"),
    (10,-15, 74,601,125,"crag"),
    (14, 62, 18,443,151,"ruin"),
    (16, -8, 39,541,156,"watch"),
    (18, 88, 12,399,186,"moon"),
    (20,-81, 71,528,130,"grove"),
    (22, 49,-23,619,155,"watch"),
)
WEST = ("cedar","cedar","moon","cedar","ruin","watch","crag",
        "geode","crag","geode","crag","watch","guardian",
        "ruin","grove","watch","ruin","moon","grove",
        "watch","grove","shrine","grove","watch","guardian")
EAST = ("cedar","ruin","cedar","moon","cedar","ruin","geode",
        "crag","geode","crag","watch","geode","guardian",
        "watch","ruin","grove","watch","ruin","shrine",
        "grove","shrine","watch","grove","shrine","guardian")


def stone_colour(row, x):
    # Biome boundaries follow cracks in the shelf. Individual outcrops
    # already show the next stone before both routes enter that district.
    tier = row + .45*sin(x/290) + .21*cos(x/116)
    if tier < 5.85:
        return GARDEN, (.78,.92,.79), (.48,.69,.65)
    if tier < 11.6:
        return GROTTO, (.63,.78,.99) if x<0 else (.63,.89,.92), (.44,.51,.85)
    if tier < 18.5:
        return MOSAIC, (.88,.85,.96), (.53,.57,.79)
    return SANCTUM, (.96,.91,.80), (.70,.59,.65)


def headland(batch, row, x0, x1, width, reach, height, seed, *, small=False):
    """Loft one irregular, cliff-sided garden over the broken Crownfall rocks.

    The centre line follows the authored heights of the stops. Each slab
    has a true turf-to-mosaic blend, a shallow lip and a separate, vertically
    UV-mapped cliff. Erosion can affect the edge but never a landing.
    """
    material, lawn, wall = stone_colour(row,(x0+x1)/2)
    span = x1-x0+2*width
    nx = max(10,ceil(span/(47 if small else 32)))
    ny = 8 if small else max(12,ceil(2*reach/34))
    pool = []
    for i in range(nx+1):
        x = x0-width + span*i/nx
        cy,cz = height(x)
        dx = max(0,x0-x,x-x1)/width
        half = reach*sqrt(1-.925*dx**3)
        wave = sin(x/78+seed)+.48*cos(x/34-.7*seed)
        strip = []
        for j in range(ny+1):
            t = 2*j/ny-1
            r = max(dx,abs(t))
            edge = smoothstep(.77,1,r)
            grain = .43*sin(.046*x+cy/19+t*7)+.39*cos(cy/121+.016*x-t*8)+.18*cos(.13*x+t)
            px = x+edge*14*grain
            py = cy+t*half+(13*wave+9*grain)*edge
            shade = .91+.065*grain-.16*edge
            z = cz-1 + edge*(-11+10*grain)
            meadow = smoothstep(.41,.94,r+.18*grain)
            tile = .98-.87*meadow
            if material == GROTTO:
                mix = (.07+.12*meadow,.24+.46*meadow,.16+.15*grain,0)
            else:
                mix = (.48*meadow,.58*meadow,tile,0)
            strip.append(batch.vertex(px,py,z,tuple(c*shade for c in lawn),
                         (px/128,-py/128),mix))
            if i and j:
                a,b,c,d = pool[-1][j-1],strip[j-1],strip[j],pool[-1][j]
                batch.face((a,b,c),material)
                batch.face((a,c,d),material)
        pool.append(strip)

    outline = [strip[0] for strip in pool[:-1]] + pool[-1][:-1]
    outline += [strip[-1] for strip in pool[:0:-1]] + pool[0][:0:-1]
    length = 0
    last = []
    for n,v in enumerate(outline+[outline[0]]):
        x,y,z = batch.positions[v]
        if n:
            length += hypot(x-oldx,y-oldy)
        oldx,oldy = x,y
        dx = x-max(x0,min(x1,x))
        dy = y-height(x)[0]
        u = 1/max(1,hypot(dx,dy))
        grain = .51*sin(x/35+seed)+.49*cos(y/28+x/147)
        seam = sin(y/16+x/18)
        lip = 6+8*grain
        ring = []
        for k,(expansion,drop,lightness) in enumerate((
                (0,0,.98),(lip,22+7*grain,.88),(lip+5*seam,53+7*grain,.79),
                (-19+17*grain,99+14*seam,.69),(-66+18*grain,156+16*seam,.52),
                (-110+17*grain,207+22*grain,.37))):
            f = expansion*(.65 if small else 1.)*u
            tint = tuple(c*lightness*(.94+.08*grain) for c in wall)
            ring.append(batch.vertex(x+dx*f,y+dy*f,z-drop*(.65 if small else 1.),
                        tint,(length/236,(drop-z)/228),(.04,.04,.96,0)))
            if k and last:
                batch.face((last[k-1],last[k],ring[k]),RIDGE)
                batch.face((last[k-1],ring[k],ring[k-1]),RIDGE)
        last = ring


def crag(x,y,z,r,seed,region):
    # Centre the asymmetric Crownfall rock at its widest section. It has
    # about 20 units above the pivot and a deep, shattered underside.
    yaw = (seed*137+13)%360
    theta = tau*yaw/360
    scale = r/69
    tint = ("161 190 185","128 147 207","154 157 199","192 168 174")[region-1]
    rock = prop(QUARRY,x+scale*7*(cos(theta)-sin(theta)),y+scale*7*(sin(theta)+cos(theta)),
                z-24*scale,scale,yaw,color=tint)
    rock.scales = (scale,scale,scale*(.86+.16*sin(seed*2.7)))
    return rock


def blooms(x,y,z,side,seed,region):
    tint = ("224 215 198","149 183 242","211 158 214","255 208 145")[region-1]
    yield prop(TI+"bushes/bush_ti10_00"+str(1+seed%5)+".vmdl",x,y,z-8,.66,seed*71,
               color="170 190 210" if region in (2,3) else "192 207 162",shadow=False)
    yield prop(FLORET,x-side*14,y-17,z-5,.38+.045*cos(seed),seed*119,color=tint,shadow=False)


class Mountain(Island):
    """The camera traces a hidden grade. Cliffs and suspended gardens are non-solid."""
    FLOW = False
    map_name = "lotus_astral"
    GLOBAL = {"color":"184 199 236 255","ambientcolor1":"132 148 199 255",
              "ambientcolor2":"143 175 209 255", "lightscale":"3.1"}
    SUNLIGHT = (
        ("244 213 169","132 168 208","143 178 203","3.25","3.24"),
        ("140 206 244","121 137 192","157 159 213","3.14","3.42"),
        ("187 202 244","149 142 201","158 156 213","3.07","3.42"),
        ("251 202 154","144 158 213","164 174 223","3.31","3.36"),
    )

    def __init__(self, stops, terraces):
        self.stops, self.rows = stops, terraces
        self.northings = [t.y for t in terraces]
        self.south, self.north = self.northings[0], self.northings[-1]
        self.stride = (self.north-self.south)/(len(self.rows)-1)
        self.groups = [list(group) for _, group in groupby(stops, key=lambda p:p.row)]
        self.named = {p.id:p for p in stops}
        self.reaches = list(reaches(terraces))
        self.banks = []
        self.satellites = []
        for i, (row, group, parts) in enumerate(zip(terraces,self.groups,SHELVES,strict=True)):
            if sum(map(int,parts)) != len(group):
                raise ValueError(f"Twin Moon cliff spacing no longer fits tier {i}")
            k = 0
            for count in map(int,parts):
                span = group[k:k+count]
                k += count
                first, last = span[0], span[-1]
                width, reach = (232,188) if i < 7 or i >= 13 else (212,183)
                shift = 0
                if first.kind == "S":
                    width, reach, shift = 492,283,-43
                elif first.kind == "T":
                    width, reach, shift = 597,464,307
                elif first.kind == "B":
                    width, reach = 403,227
                elif first.id == "12C":
                    width, reach, shift = 252,309,109
                self.banks.append((i,first.x,last.x,width,reach,shift,span))
            if i >= 25:
                continue
            for side,bank,roles,p in ((-1,row.west,WEST,group[0]),(1,row.east,EAST,group[-1])):
                margin,radius,depth = bank
                x = p.x + side*(margin+168+(317 if not i else 0))
                y = p.y + (124 if not i else side*58+93*sin(i*2.7+side))
                self.satellites.append((i,x,y,max(99,p.z-depth),radius*.86,roles[i],side))
        for i,x,dy,depth,r,role in INNER:
            p = terraces[i]
            self.satellites.append((i,x,p.y+dy,p.z-depth,r,role,1 if x >= 0 else -1))
        for side in (-1,1):
            self.satellites.extend((
                (25,side*718,self.named["B"].y+83,self.named["B"].z-175,182,"shrine",side),
                (26,side*894,self.north+297,self.rows[-1].z-203,188,"watch",side),
            ))

    def ground(self, x, y):
        # The builder samples this for basin foundations and bottom faces of treads.
        i = self.section(y)[0]
        closest = None
        for group in self.groups[i:i+2]:
            for p in group:
                if hypot(x-p.x,y-p.y) <= p.radius+18:
                    return p.z
        for a in self.groups[i]:
            for destination in a.to:
                b = self.stops[destination]
                t = mesh.clamp01((y-a.y)/(b.y-a.y))
                slope = (b.x-a.x+4*a.bow*(1-2*t))/(b.y-a.y)
                u = x-(a.x+(b.x-a.x)*t+4*a.bow*t*(1-t))
                distance = abs(u)/hypot(1,slope)
                if closest is None or distance < closest[0]:
                    foot, lip = flight(a,b)
                    along = y+u*slope/(1+slope*slope)
                    z = a.z+(b.z-a.z)*mesh.clamp01((along-foot)/(lip-foot))
                    closest = distance, z-30
        return closest[1]

    def terrain(self):
        # A continuous toolsclip surface supports the native camera over the
        # empty lanes. Keep each shelf flat through the staggered landings.
        batch = Batch()
        prev = []
        xs = range(-4096, 4097, 64)
        for t in self.rows:
            extent = t.radius+49
            for y in (t.y-extent if t.row else self.south-1960,
                      t.y+extent if t.row+1<len(self.rows) else self.north+2120):
                current = [batch.vertex(x,y,self.terrace(t.row,x),BONE) for x in xs]
                if prev:
                    for i in range(1,len(current)):
                        batch.face((prev[i-1],prev[i],current[i]), CLIP)
                        batch.face((prev[i-1],current[i],current[i-1]), CLIP)
                prev = current
        return batch.mesh("astral_walk",physics="default")

    def backdrop(self):
        # A single opaque fullbright receiver keeps even offscreen islands
        # from casting shadows into the sky. Dota's global_lit_simple shader
        # excludes D_GLOBAL_LIGHT_SHADOWS for S_FULLBRIGHT and still accepts
        # vertex paint. The scrolling Dark Moon stars use one additive sheet.
        haze, stars = Batch(), Batch()
        for layer, dz, material in ((haze,0,NEBULA), (stars,8,SKY)):
            # Concentrate vertex colours near the playable arc. Share a
            # much coarser outer field with the scrolling star sheet.
            xs = set(range(-7680,7681,640))
            ys = set(range(-13440,14081,640))
            if not dz:
                xs.update(range(-3840,3841,128))
                ys.update(range(-9600,10881,128))
            prev = []
            for y in sorted(ys):
                z = 256-1020+0.475*(y-self.south)+dz
                row = []
                for x in sorted(xs):
                    field = (x+490*cos(y/852)+110*sin(y/174))
                    cloud = exp(-((field-320*sin(y/263))/680)**2)
                    gleam = 0.5+0.5*cos(y/244+x/319)*sin(x/280-y/671)
                    vein = exp(-((field+1250*sin(y/897))/271)**2)*gleam
                    # Interleaved bands of pearly dust trail across the
                    # climb. Their irregular boundaries are baked once.
                    arc = x + 971*sin(y/1342) + 323*cos(y/415) + 117*sin(y/132-x/220)
                    mist = exp(-(arc/(432+164*sin(y/423)))**2) * (.44+.56*gleam)
                    dust = exp(-((arc-689*cos(y/580+x/417))/304)**2)*(.72+.28*sin(x/101))
                    # The ray from a landing intersects this sky about one
                    # terrace farther north. Colors follow the physical sky,
                    # independently of the player's current stop.
                    a = smoothstep(-6200, -2850, y)
                    b = smoothstep(-978, 2670, y)
                    c = smoothstep(4100, 7740, y)
                    base = (.095 + .06*(1-a) + .11*b + .085*c,
                            .086 + .17*(1-a) + .02*b + .055*c,
                            .20 + .13*(1-a) + .09*b + .026*c)
                    k = .32*gleam + .39*cloud + .23*vein + .69*mist + .29*dust
                    halo = (.15 + .17*c, .18 - .045*b + .042*c, .23 - .158*c)
                    tint = tuple(min(.85,lo+k*hi) for lo,hi in zip(base,halo))
                    row.append(layer.vertex(x, y, z, tint if not dz else BONE,
                                            ((x+.31*y)/3120,(-y+.31*x)/3120)))
                if prev:
                    for j in range(1,len(row)):
                        layer.face((prev[j-1],prev[j],row[j],row[j-1]), material)
                prev = row
            yield layer.mesh("astral_starfield" if dz else "astral_nebula")

    def surfaces(self):
        yield from self.backdrop()
        shelf = Batch()
        for i,x0,x1,width,reach,shift,span in self.banks:
            def height(x):
                # Interpolate just the centreline. The surveyed seats
                # retain their individual elevation across the entire pad.
                for left,right in zip(span,span[1:]):
                    if x < right.x:
                        t = smoothstep(left.x,right.x,x)
                        return left.y+(right.y-left.y)*t+shift, self.terrace(i,x)
                return span[-1].y+shift, self.terrace(i,x)
            headland(shelf,i,x0,x1,width,reach,height,i*7+span[0].lane)
        for j,(i,x,y,z,r,role,side) in enumerate(self.satellites):
            headland(shelf,i,x,x,r,.87*r,lambda _: (y,z),j+80,small=True)
        yield shelf.mesh("astral_hanging_gardens",paint=True,shadow=True)

    def supports(self):
        # The shattered cliff beneath each bench shares a silhouette with
        # the small suspended shards underneath it. No collision or thinks.
        for i,x0,x1,width,reach,shift,span in self.banks:
            region = self.rows[i].region
            n = max(1,ceil((x1-x0+width*1.65)/367))
            for j in range(n):
                x = x0-width+(j+.5)*(x1-x0+width*2)/n
                y = min(span,key=lambda p:abs(p.x-x)).y+shift
                seed = i*43+j*7+span[0].lane
                if i == 26:
                    for m,dy in enumerate((-212,118,348)):
                        yield crag(x*.91,y+dy,span[0].z,267,seed+m,region)
                else:
                    yield crag(x,y,self.terrace(i,x),min(268,reach*1.12),seed,region)

            # Mark safe pockets between the incoming roads, not the cliff
            # directly below each figure. The clearance includes shrub crowns.
            if i < 1:
                continue
            for left,right in zip(span,span[1:]):
                x = (left.x+right.x)/2
                y = (left.y+right.y)/2+shift-reach+51
                if any(abs(x-center_x(a,b,y)) < 185 for a in self.groups[i-1]
                       for b in (self.stops[j] for j in a.to)):
                    continue
                z = self.terrace(i,x)
                if region == 2:
                    yield prop(CAVE+"crystals/crystal_shards_large_02.vmdl",x,y+15,z-5,.74,i*33)
                    yield prop(STONE,x+8,y+18,z-28,.82,i*41,color="125 197 233")
                    continue
                if region >= 3:
                    # Foot pivot at zero. Sink this architectural rib down
                    # the exposed cliff, beyond the bridge clearance.
                    yield prop(TI+"cliffs/cliff_buttress_ti10_01.vmdl",x,y-49,z-262,.64,-90,
                               color="185 191 206")
                yield prop(JOURNEY+"foliage/journey_ivy005.vmdl",x,y,z-8,.78,15,
                           color="152 169 145",shadow=False)
                yield from blooms(x,y+21,z,1,i,region)

    def observatories(self):
        for j,(i,x,y,z,r,role,side) in enumerate(self.satellites):
            region = self.rows[i].region
            yaw = -90-31*side
            size = min(1.16,r/154)
            yield crag(x,y,z,r,23*j,region)
            if role in ("cedar","grove","shrine"):
                if role=="cedar":
                    yield from tree(x,y+14,z-6,.72*size,j*73)
                    if i in (0,2,4,5):
                        yield prop(JOURNEY+"rocks/journey_stoneforest03.vmdl",x+side*59,y+28,z-5,
                                   .88*size,21*j,color="192 212 225")
                elif role=="shrine":
                    model = CASTLE+"foliage/palace/cf_palace_garden_topiary_statue_a.vmdl"
                    yield prop(model,x,y,z-8,.49*size,yaw,color="242 218 185")
                else:
                    yield from self.grove(x,y,z,size,j)
                yield from blooms(x-side*42,y-52,z,side,j,region)
            elif role in ("geode","crag"):
                if role=="geode":
                    yield prop(CAVE+"crystals/crystal_shards_large_02.vmdl",x,y-51,z-3,.78*size,yaw)
                    yield prop(GEODE,x,y+11,z-19,r/225,90,color="168 181 222")
                else:
                    yield prop(CAVE+"crystals/crystal_shards_large_01.vmdl",x,y,z-4,.88*size,yaw)
                    yield prop(STONE,x,y+11,z-34,1.34*size,32*j,color="128 144 227")
                    yield prop(STONE,x-side*55,y-24,z-21,.91*size,71*j,color="139 199 239")
            elif role in ("watch","ruin"):
                for sign,level in ((-1,1),(1,0)):
                    column = COLONNADE+("2" if role=="ruin" and level else "1")+".vmdl"
                    yield prop(column,x+sign*.42*r,y+level*34,z-6,
                               size*(.51+.12*level),sign*16,color="193 190 224")
                yield from blooms(x,y-38,z,side,j,region)
                if role=="watch" and i in (5,11,16,22):
                    yield animate(WILD+"snow_owl001.vmdl","snow_owl_idle",x,y-50,z+1,1.08,yaw)
            elif role=="moon":
                yield prop(MOON,x,y,z-1,r/255,yaw,color="223 204 165")
                yield prop(STONE,x,y,z-24,.93*size,j*53,color="137 180 230")
                yield from blooms(x+39,y-44,z,side,j,region)
            else:
                yield prop(ORACLE,x,y,z-3,.93*size,yaw,color="189 198 220")
                yield from blooms(x,y-46,z,side,j,region)
            if role in ("cedar","watch","grove","moon","guardian"):
                yield prop(JOURNEY+"foliage/journey_ivy005.vmdl",x,y-r*.59,z-6,min(.87,r/198),0,
                           color="168 196 175",shadow=False)
            if role in ("crag","geode","moon","guardian","shrine"):
                yield prop(MIST,x-side*72,y-92,z-136,1.75,yaw,color="153 184 224",shadow=False)
                yield crag(x+side*(r+94),y-81,z-168,36+14*sin(j),j*27,region)

    def grove(self,x,y,z,size,seed):
        yield prop(TI+"trees/ti10_goldenbirch001.vmdl",x,y,z-10,size,seed*73,
                   color="245 195 118" if seed%3 else "239 170 137")
        yield mesh.make_entity_spec("ent_fow_blocker_node",(x,y,z+64),{})

    def gardens(self):
        # Every site is named. Offsets measured from the pedestal place
        # silhouettes at an outside corner, never between the two paths.
        for key,side,dy,scale in (
            ("S",-1,-28,.71),("S",1,22,.64),("01A",-1,35,.54),("01C",1,-5,.61),
            ("02B",1,-9,.45),("02D",1,14,.60),("03A",-1,21,.58),("03C",1,9,.50),
            ("03E",1,-12,.55),("04A",-1,13,.44),("04D",-1,-12,.54),("05A",-1,9,.56),
            ("06D",1,32,.41),("13A",-1,14,.71),("13C",-1,-22,.64),
            ("14C",1,28,.76),("15A",-1,27,.88),("15D",1,-22,.77),("16B",1,8,.69),
            ("17D",1,15,.88),("18C",1,31,.64),("19A",-1,38,.85),("19D",1,-9,.69),
            ("20B",1,8,.9),("20C",-1,25,.75),("21B",1,-31,.69),("21E",1,29,.77),
            ("22A",-1,23,.84),("22D",-1,12,.76),("23D",1,3,.94),("24A",-1,43,.96),
            ("24C",1,-18,.92),
        ):
            p = self.named[key]
            x,y = p.x+side*(369 if not p.row else 192), p.y+dy
            if p.region<=2:
                yield from tree(x,y,p.z-4,scale,(p.row+side)*73)
            elif p.row<=16:
                yield from tree(x,y,p.z-3,scale*.65,p.row*73,maple=True)
            else:
                yield from self.grove(x,y,p.z,scale,p.row+side)
            yield from blooms(x,y-26,p.z,side,31*p.row+side,p.region)

        # The old stone markers disappear into the mineral seam in the
        # western arm first. They surface again on the ruined acropolis.
        for key,side,kind in (
            ("01B",-1,0),("01B",1,0),("02A",-1,2),("03B",-1,0),("04F",1,2),
            ("05D",1,1),("06A",-1,1),("06B",1,0),("06C",-1,1),
            ("07A",-1,1),("07B",-1,1),("07C",1,1),("08B",1,1),("08D",1,1),
            ("09A",-1,1),("09C",1,1),("09D",-1,1),("10B",1,1),("10D",1,1),
            ("11A",-1,1),("11B",1,2),("11C",-1,2),("11D",1,1),
            ("12A",-1,1),("12E",1,1),("13B",1,2),("13D",1,2),
            ("14A",-1,2),("14D",-1,2),("15B",1,3),("16A",-1,3),("16E",1,3),
            ("17B",1,2),("17C",-1,2),("18A",-1,3),("18D",-1,3),
            ("19B",1,2),("19C",-1,2),("20A",-1,3),("20D",1,3),("21C",-1,2),
            ("22C",1,3),("23A",-1,2),("23B",1,3),("23C",-1,3),("24B",-1,0),("24B",1,0),
        ):
            p = self.named[key]
            x,y,z = p.x+side*185,p.y+9,p.z
            if kind==0:
                yield prop(JOURNEY+"lanterns/lantern_jrny_radiant_1.vmdl",x,y,z-4,.64,-90)
            elif kind==1:
                yield prop(CAVE+"crystals/crystal_shards_large_02.vmdl",x,y,z-3,.47,p.row*22)
                yield prop(STONE,x,y,z-17,.67+.10*sin(p.row),p.row*71,color="123 175 220")
                yield prop(STONE,x-side*18,y-38,z-9,.39,side*33,color="182 139 216")
            elif kind==2:
                yield prop(PRIEST,x,y,z-4,.55,-90-side*46,color="186 199 211")
            else:
                yield prop(COLONNADE+"1.vmdl",x,y,z-7,.54,side*19,color="199 195 217")
            if kind!=1:
                yield from blooms(x,y-30,z,side,p.row+side,p.region)

    def scenery(self):
        yield from self.supports()
        yield from self.observatories()
        yield from self.gardens()
        for p in self.stops:
            scale = p.radius/83
            yield prop(ALTAR,p.x,p.y,p.z+SEAT-2*scale,scale,0,color="183 203 216")
            yield prop(CASTLE+"architecture/palace/cf_palace_floor_circle_a.vmdl",
                       p.x,p.y,p.z+SEAT+1,p.radius/101,0,color="211 192 155",shadow=False)
        for key in ("S","04C","12C","17A","22C"):
            p = self.named[key]
            yield effect("world_creature_fx/fireflies",p.x,p.y+35,p.z+64)

        p = self.named["12C"]
        # The old gate is a display prop. Both decisions continue to use
        # the authoritative graph and its existing order filter.
        gate = animate("models/props_gameplay/team_portal/team_portal.vmdl",
                       "team_portal_idle_reverse",p.x,p.y+243,p.z-7,.58,279,wildlife=False)
        gate.properties.update(skin="0",rendercolor="125 171 207")
        yield gate
        yield light(p.x,p.y+158,p.z+137,"89 191 251",282)

        for s in (-1,1):
            p = self.named["S"]
            yield prop(MOON,s*263,p.y-104,p.z-4,.37,-39*s,color="197 206 208")
            yield prop(JOURNEY+"lanterns/lantern_jrny_radiant_1.vmdl",s*256,p.y-111,p.z-4,.91,-90)
            yield prop(JOURNEY+"foliage/flowers_journey_00.vmdl",s*166,p.y-189,p.z-4,.7,s*75,shadow=False)
            p = self.named["12C"]
            yield prop(PRIEST,s*187,p.y-9,p.z-6,.63,-90-s*44,color="174 192 221")
            p = self.named["B"]
            yield prop(ORACLE,s*298,p.y+33,p.z-6,.70,-90-s*53,color="206 197 183")
            yield from blooms(s*280,p.y-48,p.z,s,s*11,4)
            p = self.named["T"]
            yield from self.grove(s*374,p.y+110,p.z,1.05,s*3)
            yield from self.grove(s*464,p.y+215,p.z,.86,s*11)
            yield from blooms(s*315,p.y+42,p.z,s,s+29,4)
            yield prop(PRIEST,s*230,p.y+42,p.z-4,.73,-90-s*25,color="204 202 194")
            yield light(s*191,p.y+232,p.z+157,"245 177 107",319)
        p = self.named["T"]
        yield prop(TEMPLE,0,p.y+464,p.z+1,.304,0,color="225 216 218")
        for side in (-1,1):
            # Two tall fluted towers overlap the narrow rear galleries.
            yield prop(TI+"column/column_ti10_01.vmdl",side*324,p.y+478,p.z-9,.86,0,color="191 192 202")
            yield prop(ORACLE,side*324,p.y+478,p.z+316,.31,-90-side*45,color="176 151 121")
            yield prop(CASTLE+"architecture/palace/cf_palace_brazier.vmdl",
                       side*163,p.y+238,p.z-4,.71,-90)
            yield effect("world_environmental_fx/bluefire_torch_glow",side*163,p.y+238,p.z+93)
            yield from blooms(side*255,p.y+244,p.z,side,7,4)
            yield from blooms(side*421,p.y+59,p.z-11,side,19,4)
        yield light(0,p.y+385,p.z+180,"125 195 255",401)
