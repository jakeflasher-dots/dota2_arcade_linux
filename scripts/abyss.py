"""The Drowned Stair. Hand-surveyed shoals, coral fans, cavern shafts and a lost city."""
from __future__ import annotations

from math import atan, atan2, cos, degrees, hypot, sin, tau

from arcade_linux.mapgen import home_sanctuary_vmap as mesh
from arcade_linux.mapgen.home_sanctuary_vmap import smoothstep
from gardens import THRONE_OFFSET, animate, prop as static_prop
from landscape import Island
from stonework import PORCELAIN, center_x, flight


REEF = "maps/reef_assets/"
CITY = REEF + "models/props/naga_city/darkreef_"
REEF_ROCK = REEF + "models/props/rock/darkreef_"
GROWTH = REEF + "models/props/organic/darkreef_"
FERN = REEF + "props/plants/fern_reef_002.vmdl"
WRECK = REEF + "models/props/shipwreck/darkreef_"
AMPHORAE = REEF + "props/pottery/pottery_sunken_00.vmdl"
SHELL = REEF + "models/props/camp/darkreef_"
CHAINS = REEF + "models/props/chains/darkreef_"
BEAST = REEF + "characters/"
CORAL = REEF + "props/plants/coral_"
RAYS = "maps/cavern_assets/models/lightrays/lightrays_cavern_01.vmdl"
CUTTLEFISH = REEF + "models/props/statue/darkreef_statue_cuttlefish_00.vmdl"
CAVE = "maps/cavern_assets/models/"
KARST = CAVE + "stalagmites/"
CRYSTALS = CAVE + "crystals/"
TEMPLE = "maps/jungle_assets/temple/temple_"
DUNES = REEF + "blends/mod_radiant_dire_reef_000.vmat"
FLOOR = "maps/cavern_assets/blends/mod_radiant_cavern_riverbed_000.vmat"

# Side, lean of broken mast, yaw, and distance from the landing.
MASTS = (
    ("01C", 1, 21, 166, 344), ("02A", -1, 27, -16, 363),
    ("03D", 1, 34, 196, 379),
    ("05A", -1, -43, 42, 350),
)

# Coral stacks at the mouth of the garden. Unlike the large cliffs ringing
# the scene these grow *between* the routes. The two sides of the third
# stack are broken away where the western branch cut through its rim.
# (Tier, x, local northing, growth radius, summit above that tier)
STACKS = (
    (5, 335, 195, 152, 64), (6,-660, 240, 181, 133),
    (7, 426, 225, 141, 174), (8,-317, 279, 162, 171),
    (9, 211, 315, 172, 142), (10, 585, 316, 158, 197),
    (11, 863, 165, 111, 121),
)

# Eastern and western fault traces pass through the interior daylight
# shafts. The stone teeth lean out over deep water. Their positions use
# the same tier references as the buried cells.
# (Tier, x, local northing, exposed height, orientation)
SPIRES = (
    (11,  491,  90, 156,  19), (12, -673, -57, 259,  71),
    (12,  123, 103, 189, 141), (13, -417,-143, 180, 122),
    (13,  785, 117, 266,-131), (14,  555,  41, 143, 103),
    (14,-1216, 148, 303,  74), (15,-1067, -65, 155, -33),
    (15,  969,  65, 189, -89), (16, -227,  66, 174,  34),
    (16,  804,-101, 159, -17), (17, -111, 154, 177,  11),
    (17, 1084, 137, 281,-123), (18,  878,  35, 213, 124),
    (18, -111,-161, 133,  77), (19, -240, 126, 116, -98),
)

# Centred over the wide cuts between the branches, well clear of a plinth.
# Each profile gives an inlet in (east, north, east radius, north radius,
# signed skew, depth). The deepest run winds through the old prison.
GULLIES = (
    (-252,-6840, 226,590, -.41,144), (362,-6250, 239,542, -.27,157),
    (-166,-5353, 324,526, -.61,153), (-22,-4361, 279,652,.09,324),
    (475,-3428, 201,529, .08,211), (-98,-2978, 247,670, .54,268),
    (-132,-2223, 239,512, .33,234), (540,-1577, 262,538, -.11,242),
    (107,-525, 285,724, -.46,387), (23,585, 324,773,.18,538),
    (-65,1318, 278,673,-.55,437), (294,1754, 293,531,-.01,362),
    (40,2377, 263,586, .01,341), (-401,3182, 222,693,.31,244),
    (-167,3776, 290,631,.09,326), (-131,4487, 246,526,-.20,174),
    (432,4803, 252,553, .06,280), (-293,5502, 291,482,.16,202),
    (93,6285, 283,652,-.08,177),
)

# Non-route shelves on the outside of the settlement keep the sculptures
# upright. The final rotunda and its stairs share a continuous level court.
BUTTRESSES = (
    ("06A", -1, 256, 97), ("06B", 1, 256, 97),
    ("11A", -1, 229, 77), ("11C", 1, 229, 77),
    ("12A", -1, 278, 115), ("12B", 1, 278, 115),
    ("19A", -1, 287, 107), ("19B", 1, 287, 107),
    ("23A", -1, 275, 97), ("23D", 1, 275, 97),
    ("B", -1, 336, 109), ("B", 1, 336, 109),
)

# The wreck's cargo sits on a low ledge, below the level of the plates.
CARGO = (("S",1,373),("01A",-1,247),("03A",-1,265),("04E",1,239))
PEARLS = (("03B",-1), ("06A",1), ("14D",1), ("19B",-1))

# Shafts between adjoining ledges where the smaller jellies surface.
# Each coordinate is relative to that tier's surveyed northing.
SHAFTS = {13:(139,-52), 14:(-604,37), 15:(-571,-13), 16:(304,-51),
          17:(-512,44), 18:(248,-32)}

# The old city street runs up the unoccupied shelves between causeways.
# Each mark gives the stop to the west, its north offset and column scale.
ARCADE = (
    ("20B",17,.42), ("21B",25,.34), ("21D",12,.38),
    ("22A",-4,.39), ("22C",35,.30), ("22D",-13,.34),
    ("23A",28,.42), ("23C",28,.43),
)

# The broken prison wall zigzags in the clefts below the causeways.
# Each mark gives tier, x, north offset, height of the
# broken tip relative to the landing, yaw, and whether a cell survives.
RIBS = (
    (12,-570,199,-45,72,False), (12,774,183,12,116,False),
    (13,136,-11,-105,76,True), (13,-1023,-128,91,114,False),
    (14,-593,-39,-92,71,False), (14,1078,-146,124,111,True),
    (15,-38,3,14,59,True), (15,-1437,-222,133,117,False),
    (16,313,28,-111,85,False), (16,-857,-41,22,121,True),
    (17,-512,-29,-107,67,True), (17,1067,-99,77,122,False),
    (18,269,8,-86,78,False), (18,-1076,78,102,118,False),
)

# The cargo scattered over the middle ridges and the last remnant of
# the rigging give way to a succession of broad table-corals.
CROCKERY = ("02B","03B","04A","04C","05B")
NURSERY = ("07B","08C","09A","09C","10B","10D","11A")

# Successive districts emerge first on one side of the mountain. The
# west garden reaches down into the wrecks. A brine tongue sweeps in from
# the east at 12, then the palace wall rises out of it from the west at 19.
def districts(x, y):
    head = 68*sin(x/184)+41*cos(x/93)
    garden = smoothstep(-4870,-3900,y+head-253*sin(x/651))
    prison = smoothstep(-1140,-191,y-head+257*sin((x+143)/593))
    palace = smoothstep(3190,4182,y+head-219*sin((x+314)/732))
    return 1-garden, garden-prison, prison-palace, palace

# Facing the climb, each grove occupies one specific cleft between stops.
# Fields are the left stop, offset north, size and yaw in radians.
GROVES = (
    ("01A",35,1.05,.34), ("01B",-30,.78,-.31),
    ("02A",-35,.77,-.27), ("02C",14,1.05,.18), ("03C",-34,1.14,-.38),
    ("04B",-29,.83,-.4), ("04D",28,.98,.12), ("05A",49,1.24,.42),
    ("06A",-14,1.36,.06), ("07A",23,1,.28), ("07C",32,.95,-.54),
    ("08A",36,.80,.43), ("08B",-25,1.12,-.29), ("08D",21,1.16,.22),
    ("08E",-12,.82,-.51), ("09B",5,1.43,-.23), ("09D",26,.97,.22),
    ("10A",31,.95,.08), ("10C",-34,1.17,.54), ("11B",31,1.17,-.55),
    ("12A",1,1.39,-.08), ("13A",-11,.91,.36), ("14B",28,1.18,-.34),
    ("15A",37,.75,.19), ("15D",12,.86,-.25), ("16B",-9,1.07,.26),
    ("17C",-19,.92,-.34), ("18A",31,1.28,-.43), ("19A",-15,1.27,.23),
    ("20A",22,1.23,.32), ("20C",-17,1.13,-.34), ("21A",41,.94,.06),
    ("21C",25,.91,.55), ("21E",16,.80,-.5), ("22B",14,1.16,.28),
    ("23B",17,1.07,-.37), ("24A",17,.95,.37), ("24B",17,.95,-.37),
)

# Sea-fan branches meet at shared stalk centres. Offsets and widths are in
# world units before variation by colony. The outer tips grow back upright.
FAN = (
    ((0,-28,14),(0,21,12),(-7,46,10),(4,82,7),(-7,108,5),(-1,138,3)),
    ((0,21,9),(-26,38,7),(-46,73,6),(-39,106,3)),
    ((-26,38,6),(-52,49,5),(-70,73,4),(-73,95,2)),
    ((-46,73,5),(-59,87,4),(-57,119,2)),
    ((-7,46,6),(-23,77,5),(-20,100,4),(-28,122,2)),
    ((4,82,5),(21,108,4),(22,132,2)),
    ((0,21,9),(31,48,8),(33,81,6),(49,103,4),(50,124,3)),
    ((31,48,6),(55,68,5),(73,78,4),(77,106,2)),
    ((33,81,5),(28,96,4),(33,118,2)),
    ((55,68,5),(57,89,4),(67,98,2)),
)


def prop(model, *args, **kwargs):
    # Reef's polished marble clips on the top deck under a neutral tint.
    if model.startswith(CITY):
        kwargs.setdefault("color", "89 90 108" if "column_" in model else "170 147 155")
    return static_prop(model, *args, **kwargs)


def reef_details(sites, pillars, throne, boss):
    """Batch the branching corals and glazed architectural details."""
    xyz, normals, faces, colors = [], [], [], []
    for x,y,z,size,yaw,region in sites:
        seed = sin(.907*x+.73*y)
        c, s = cos(yaw), sin(yaw)
        coral = (
            ((.35,.17,.10),(.78,.45,.24),(.97,.84,.59)),
            ((.36,.06,.22),(.94,.26+.10*seed,.34-.16*seed),(1.,.72,.44)),
            ((.20,.10,.41),(.56,.39,.87),(.57,.98,1.)),
            ((.33,.16,.17),(.84,.40+.09*seed,.35),(.97,.87,.70)),
        )[region-1]
        for j, branch in enumerate(FAN):
            last = None
            for k, (dx,h,r) in enumerate(branch):
                # All limbs follow the same current so the forks stay joined.
                u = size*(dx*(.94+.08*seed)+seed*h*.12)
                v = size*16*sin(h/42+dx/45+seed)
                px, py = x+u*c-v*s, y+u*s+v*c
                pz = z+size*h*(1+.11*seed+.13*sin(dx/51+seed))
                tip = k == len(branch)-1
                t = smoothstep(13,83,h)
                tint = coral[2] if tip else tuple(a+(b-a)*t for a,b in zip(*coral[:2]))
                ring = []
                for q in range(5):
                    theta = tau*q/5+j*1.13
                    nx, ny = cos(theta),sin(theta)
                    ring.append(len(xyz))
                    xyz.append((px+r*size*nx,py+r*size*ny,pz))
                    normals.append(mesh._norm3(nx,ny,.22 if not tip else 1.12))
                    colors.append((*tint,1.))
                if last:
                    for q in range(5):
                        faces.extend(((last[q-1],last[q],ring[q]), (ring[q],ring[q-1],last[q-1])))
                if tip:
                    faces.append(tuple(ring))
                last = ring

    # Sea-green tiles, bronze eaves and a pearl finial. Eight shell lobes
    # meet the shortened arcade. Lower the whole roof together so its
    # pearl stays in the camera frustum on long jumps from the ferry.
    coral_faces = len(faces)
    jade, deep, gilt = (.25,.51,.51), (.14,.26,.34), (.73,.62,.44)
    bronze, pearl = (.38,.33,.25), (.78,.92,.89)

    def turned(x, y, z, scale, profile, sides=12, *, cap=True):
        last = None
        for i,(h,radius,flute,color) in enumerate(profile):
            ring = []
            prev = profile[max(i-1,0)]
            following = profile[min(i+1,len(profile)-1)]
            slope = (prev[1]-following[1])/(following[0]-prev[0])
            for j in range(sides):
                angle = tau*j/sides
                a,b = cos(angle),sin(angle)
                lobe = cos(8*angle)
                r = scale*(radius+flute*lobe)
                ring.append(len(xyz))
                xyz.append((x+r*a,y+r*b,z+scale*h))
                normals.append(mesh._norm3(a,b,slope))
                # Weather the bronze rebates, and pick out the raised
                # stone ribs over the eight shell lobes.
                shade = .89+.08*sin(j*91+h*.21)+.05*cos(j*57+h*.42)
                if flute:
                    shade *= .79+.19*lobe
                if sides == 96 and 460 <= h <= 534:
                    shade *= 1.28 if j%12 == 0 else .60 if j%12 == 1 else 1
                colors.append((color[0]*shade,color[1]*shade,color[2]*shade,1.))
            if last:
                for j in range(sides):
                    faces.extend(((last[j-1],last[j],ring[j]),(ring[j],ring[j-1],last[j-1])))
            else:
                faces.append(tuple(reversed(ring)))
            last = ring
        if cap:
            faces.append(tuple(last))

    cy = throne.y+THRONE_OFFSET
    # The Naga colonnade has an untextured base. A fluted bronze and jade
    # dais covers it while leaving the four carved shafts exposed.
    turned(0,cy,throne.z,1,(
        (-37,177,6,deep),(4,174,6,bronze),(9,168,4,gilt),
        (12,163,3,jade),(16,159,2,deep),(17,145,0,gilt),(18,136,0,jade),
    ),64)
    turned(0,cy,throne.z-76,1,(
        (417,118,0,deep), (429,141,0,bronze), (439,151,0,gilt),
        (447,150,0,deep), (457,159,9,gilt), (465,157,9,gilt),
        (470,135,13,deep), (478,130,13,jade), (481,129,13,deep),
        (484,129,13,jade), (495,110,14,jade), (498,109,14,deep),
        (500,109,14,jade), (511,86,10,jade), (514,85,10,deep),
        (517,84,10,jade), (523,62,7,jade),
        (529,39,5,deep), (534,44,0,gilt), (540,21,0,bronze),
        (546,23,0,jade), (560,25,0,pearl), (574,17,0,pearl), (581,5,0,pearl),
    ), 96)
    for stop in (throne,boss):
        scale = stop.radius/148
        turned(stop.x,stop.y,stop.z,scale,(
            (-71,170,3,deep),(-14,177,1,bronze),(2,173,2,deep),
            (3,167,2,gilt),(4,162,2,deep),(5,151,1,jade),(6,143,0,bronze),
            (7,141,0,deep),(8,138,0,deep),
        ),48,cap=False)  # The encounter basin occupies the open centre.
    for x,y,z,scale in pillars:
        turned(x,y,z,scale,(
            (-307,113,6,deep),(-34,105,4,jade),(-24,92,3,bronze),
            (-7,80,0,deep), (12,60,0,deep), (17,57,0,gilt), (23,51,0,bronze),
            (34,44,0,jade), (45,39,0,deep),
        ))
        turned(x,y,z,scale,(
            (401,27,0,bronze), (421,34,0,gilt), (441,42,3,deep),
            (458,44,3,jade), (466,46,3,gilt), (473,42,0,bronze),
            (477,41,0,deep), (485,35,3,jade), (489,28,2,bronze),
            (494,18,0,pearl),(502,6,0,pearl),
        ),24)
    topology = mesh.build_halfedges(len(xyz), faces)
    indices = topology[1]
    count = len(faces)
    return mesh.make_poly_mesh_spec(
        (0,0,0), xyz, faces, [0]*coral_faces+[1]*(count-coral_faces),
        [PORCELAIN, "materials/ot_sanctuary/ot_inlay_stone.vmat"],
        [((xyz[j][0]+.37*xyz[j][2])/75,(-xyz[j][1]-.81*xyz[j][2])/75) for j in indices],
        [normals[j] for j in indices], [mesh._tangent(normals[j],1,0,0,-1) for j in indices],
        None, [(0.25,0.25)]*count, [(1,0,0,0)]*count, [(0,-1,0,0)]*count,
        topology, he_tint=[colors[j] for j in indices], physics="none",
        disable_shadows=1, render_to_cubemaps=0, tag="reef_ornaments")


def light(x, y, z, hue, r=223, brightness=1.5):
    return mesh.make_entity_spec("env_deferred_light_client_only", (x, y, z), {
        "lightcolor": hue+" 255", "radius": str(r), "intensity": str(brightness), "falloff": "1.0",
    })


def current(name, x, y, z, yaw=0):
    return mesh.make_entity_spec("info_particle_system", (x,y,z), {
        "effect_name": REEF+f"particles/{name}.vpcf", "start_active": "1", "snapshot_file": "",
    }, angles=(0,yaw,0))


def lantern(x, y, z, scale, hue="52 238 234"):
    yield prop(CITY+"lamp.vmdl", x, y, z-2, scale, -90)
    yield current("lamp_reef_00_glow", x, y, z+149*scale)
    yield light(x, y, z+76*scale, hue, 164, 1.06)


def canopy(name, x, y, z, scale, yaw):
    # The kelp and branching coral tree have an empty group zero and an
    # alternate inspector mesh in slot two. Use only the game mesh.
    yield mesh.make_entity_spec("prop_dynamic_clientside", (x, y, z-10), {
        "model": GROWTH+name+".vmdl", "solid": "0", "CreateNavObstacle": "0", "AnimateOnServer": "0",
        "body": "1", "setbodygroup": "1", "bodygroups": "{\n\tdefault = 1\n}",
        "disableshadows": "1",
    }, angles=(0,yaw,0), scales=(scale,)*3)
    yield mesh.make_entity_spec("ent_fow_blocker_node", (x,y,z+61), {})


class Mountain(Island):
    FLOW = False
    GLOBAL = dict(color="187 194 216 255", lightscale="3.1", ambientcolor1="90 141 189 255",
                  ambientcolor2="118 159 203 255", specularcolor="97 140 175 255", specularpower="29")
    SUNLIGHT = (
        ("206 196 179", "100 147 187", "131 167 181", "3.18", "3.42"),
        ("180 188 214", "83 146 207", "113 156 206", "3.16", "3.54"),
        ("148 162 224", "85 113 180", "101 133 197", "3.02", "3.58"),
        ("192 204 203", "91 149 175", "118 172 188", "2.92", "3.18"),
    )

    def __init__(self, stops, terraces):
        self.stations = [[] for _ in terraces]
        self.stacks = [[] for _ in terraces]
        for tier,x,dy,radius,top in STACKS:
            row = terraces[tier]
            self.stacks[tier].append((x,row.y+dy,radius,row.z+top))
        ids = {p.id:p for p in stops}
        gaps = {p.id:(p,q) for p,q in zip(stops,stops[1:]) if p.row == q.row}
        for key, side, gap, radius in BUTTRESSES:
            p = ids[key]
            self.stations[p.row].append((p.x+side*gap, p.y, p.z, radius))
        for key, side, gap in CARGO:
            p = ids[key]
            self.stations[p.row].append((p.x+side*gap,p.y-6,p.z-24,68))
        for key, side in PEARLS:
            p = ids[key]
            self.stations[p.row].append((p.x+side*202,p.y-12,p.z,44))
        self.beds = {}
        for key in (*CROCKERY,*NURSERY):
            p,q = gaps[key]
            x,y,z = (p.x+q.x)/2,(p.y+q.y)/2,min(p.z,q.z)-29
            self.stations[p.row].append((x,y,z,52))
            self.beds[key] = (x,y)
        self.arcade = {}
        for key,dy,size in ARCADE:
            p,q = gaps[key]
            x,y,z = (p.x+q.x)/2,(p.y+q.y)/2+dy,min(p.z,q.z)-53
            self.stations[p.row].append((x,y,z,53))
            self.arcade[key] = (x,y,size)
        # A pair of gate piers climbs halfway up the last cliff, framing
        # the final bridge without overlapping the two guardian statues.
        boss = ids["B"]
        self.gate = [(side*262,boss.y+282,boss.z+97) for side in (-1,1)]
        for x,y,z in self.gate:
            self.stations[boss.row].append((x,y,z,91))
        # A crab pot and a broken skiff mark the sunken cargo lanes. Sink
        # a larger hull into a sand shelf along the western channel.
        self.stations[0].append((-571,ids["S"].y+63,ids["S"].z-151,136))
        t = ids["T"]
        for side in (-1,1):
            self.stations[t.row].append((side*535,t.y+489,t.z-73,116))
        self.groves = {}
        for key, dy, size, yaw in GROVES:
            p,q = gaps[key]
            x,y = (p.x+q.x)/2,(p.y+q.y)/2+dy
            # Narrow shelves connect at their shoulders. At a strait a
            # single coral head grows out of the depths between the piers.
            z = min(p.z,q.z) - (103 if q.x-p.x > 608 else 39)
            self.stations[p.row].append((x,y,z,42*size))
            self.groves[key] = (x,y,size,yaw,p.region)
        super().__init__(stops, terraces)

    def water(self, y):
        # This is the boundary between chalk and abyssal sediment. The whole
        # route is submerged. There is no second water surface above the hero.
        i, t, _, _ = self.section(y)
        return (1-t)*self.rows[i].z + t*self.rows[i+1].z - 209

    def surfaces(self):
        yield reef_details(self.fans(),self.pillars(),self.named["T"],self.named["B"])

    def pillars(self):
        # The same shell capitals and stepped plinths survive on the last
        # colonnade below the breach and beside the palace at the summit.
        t = self.named["T"]
        for x,y,size in self.arcade.values():
            yield x,y,self.ground(x,y)-11,size
        for x,y,z in self.gate:
            yield x,y,z-5,.47
        for key,bank,gap,_ in BUTTRESSES:
            p = self.named[key]
            if p.row == 12:
                yield p.x+bank*gap,p.y,p.z-3,.74
        for side in (-1,1):
            for x,dy,scale in ((242,-128,.56),(334,137,.68),(202,265,.79)):
                px,py = side*x,t.y+THRONE_OFFSET+dy
                yield px,py,self.ground(px,py)-6,scale

    def fans(self):
        for key,(x,y,size,yaw,region) in self.groves.items():
            if region != 2 and key not in ("01B","03C","05A","13A","18A","19A","21E","24B"):
                continue
            clearance = min(self.distance(x,y)-77, min(hypot(p.x-x,p.y-y)-p.radius-9 for p in self.stops))
            size = min(size,clearance/89)
            if size > .46:
                yield x,y,self.ground(x,y)-4,size,yaw,region
                if region == 2 and size>.85:
                    # The sun-facing garden polyps grow in tiers.
                    px,py = x+24*sin(yaw*4),y-44
                    if self.distance(px,py)>127:
                        yield px,py,self.ground(px,py)-8,size*.61,yaw+.81,region
        # Frame the foot of the climb and grow large fans over the upper
        # wall of the palace, behind the outside statues.
        for side in (-1,1):
            for key,offset,dy,size,angle in (
                ("S",294,-156,1.04,-.21), ("T",358,37,1.12,.11),
                ("T",167,THRONE_OFFSET+12,.77,.24),
            ):
                x, y = offset*side,self.named[key].y+dy
                yield x,y,self.ground(x,y)-8,size,angle*side,self.named[key].region

    def sample(self, x, y):
        i, t, climb, _ = self.section(y)
        a, b = self.rows[i], self.rows[i+1]
        height = (1-t)*a.z+t*b.z
        bay,garden,depth,palace = districts(x,y)
        current = sin(y/137+x/220)*cos(y/209-x/163)
        grain = 0.6*cos(y/67+x/81) + 0.4*sin(y/43-x/54)
        # A broad shallow bank breaks into coral heads. In the prison
        # trench the same strata lean steeply into a narrow basalt chasm.
        bar = sin(y/86+x/149+current)
        tooth = abs(sin(x/67+sin(y/104)))*abs(cos(y/84-x/113))
        side = -1 if x < 0 else 1
        bank, axis = self.shore(side, y)
        outer = side*(x-axis)+55*current+24*grain
        shoreline = side*(x-bank)+38*grain
        bed = height-352+96*bay-441*depth+46*current+26*grain
        bed += 26*bay*bar + 97*garden*grain+depth*(148*tooth-74)
        # Two long reef walls with separate spurs rising out of the silt.
        lower, upper = (a.west,b.west) if side < 0 else (a.east,b.east)
        crest = (1-t)*lower[2]+t*upper[2]
        front = outer+109*sin(y/367+side*2)-46*cos(y/189)
        wall = (0.50*smoothstep(129,279,front)+0.50*smoothstep(430,626,front)
                +0.30*smoothstep(759,1124,front+115*grain))
        z = bed+wall*(crest+128*current+83*grain-83*bay+depth*(178+263*tooth))
        # Successive terraces of the lost city's retaining wall stand
        # above the sediment on both sides of the rising causeway.
        if palace:
            ledge = front+28*grain
            z += palace*(86*smoothstep(73,119,ledge)+93*smoothstep(304,376,ledge))
        if y >= self.north-210:
            # A cleft in the two enclosing reefs behind the rotunda leaves
            # the roof silhouetted against deep water. Keep two rocky arms
            # to support the arc of temple masonry.
            r = hypot(x,(y-self.north-394)*1.12)+34*grain+41*current
            gap = smoothstep(128,393,abs(x+33*grain))
            wall = 435*smoothstep(493,673,r)+330*smoothstep(781,1014,r)
            cap = (1-smoothstep(588,808,r))*smoothstep(382,491,r)
            z = max(z, bed+gap*(wall+cap*94)*smoothstep(self.north-210,self.north+44,y))
        if abs(x) < 1984:
            # Interleaved sandbars. These cut away the saddle between two
            # approaches without ever carving through the paths themselves.
            trough = 0
            for cx,cy,rx,ry,skew,drop in GULLIES:
                if abs(y-cy) < ry:
                    d = ((x-cx-(y-cy)*skew)/rx)**2+((y-cy)/ry)**2
                    trough += drop*(1-smoothstep(0.06,1,d))
            road, along, edge = self.nearest_road(x,y)
            d, seat = 415, height
            for group in self.groups[i:i+2]:
                for p in group:
                    dist = hypot(x-p.x,y-p.y)-p.radius
                    if dist < d:
                        d, seat = dist, p.z
            if y < self.south+217:
                d = min(d, hypot(x*.63,y-self.south+38)-151)
            if y > self.north-165:
                d = min(d, hypot(max(0,abs(x)-317), max(0,self.north-y+49,y-self.north-586))-107)
            low, high = self.terrace(i,x), self.terrace(i+1,x)
            base = low+(high-low)*climb
            shelf = low+(high-low)*smoothstep(0.27,0.73,climb+.12*grain)
            shelf += 38*current+22*grain-trough*(1-.44*bay+.37*depth)
            # Grooves across the chalk break up the vertical faces while
            # the margins of the climbing path stay stable and level.
            flute = 17*sin(x/31+grain+cos(y/44)) + 11*sin(x/27+y/39)
            # The sand tongue is continuous across the shallows. Small
            # raised cups and scalloped breaks replace the sand at 06.
            rim = d + 33*grain+22*current+flute
            rim -= bay*(75+29*bar)+garden*(34+25*grain)
            rim += depth*(47+53*tooth) - palace*(26+11*current)
            skerry = 1-smoothstep(94,267,rim)
            carved = 1-smoothstep(-174,89,shoreline)
            weight = carved*skerry
            z += (shelf-z)*weight
            # Sculpt exposed shoulders only. Keep the original survey
            # intact under every seat, tread, diagonal and bridge foot.
            apron = smoothstep(49,122,d)*smoothstep(74,157,road)*carved
            if apron:
                # Shallow, wind-scoured ridges near the wreck. Behind the
                # first strait raised rosettes leave pockets of blue silt.
                ripple = cos(x/98-y/30+1.6*bar)
                dune = height-83+51*bar+15*grain+17*ripple
                cup = sin(x/89+bar)*cos(y/72-x/169)
                bloom = 144*smoothstep(.15,.80,cup)-67*smoothstep(.48,.98,-cup)
                z += apron*(bay*(dune-z)*.84+garden*bloom)
                for sx,sy,r,top in self.stacks[i]:
                    ring = hypot((x-sx)*.86,y-sy)+18*grain
                    cup = top-39*(1-smoothstep(0,.52*r,ring))
                    z += (cup-z)*(1-smoothstep(.55*r,r,ring))*apron
                # On the basalt ledges, hard flutes project above the
                # prison cells and disappear under the first stone quays.
                z += apron*depth*(244*smoothstep(.35,.91,tooth)-89)
                if palace:
                    # Preserve the steps of the old sea wall in plan.
                    # Block courses run across the slope, unlike the round
                    # living reef heads beneath the garden.
                    block = abs((x+122+19*grain)%244-122)
                    slant = (y-a.y)+33*current+18*grain
                    quay = (a.z-147+89*smoothstep(189,228,slant)
                            +110*smoothstep(314,359,slant)
                            +134*smoothstep(430,462,slant)
                            -89*smoothstep(65,118,block))
                    z += (quay-z)*apron*palace*.77
            if edge:
                src,dst = edge
                foot, lip = flight(src,dst)
                rise = mesh.clamp01((along-foot)/(lip-foot))
                route = src.z+(dst.z-src.z)*rise
                if src.crossing == "cut":
                    bedrock = base+(route-base)*(1-smoothstep(65,151,road))
                    z += (bedrock-z)*(1-smoothstep(64,153,road))
                else:
                    # Recess the bed under the centre of each span and grow
                    # the two projecting shelves back beneath its abutments.
                    span = smoothstep(-0.15,.28,rise)*(1-smoothstep(.72,1.15,rise))
                    z += (bed-z)*span*(1-smoothstep(61,171,road))
                    z += (route-z)*(1-span)*(1-smoothstep(60,126,road))
            z += (seat-z)*(1-smoothstep(49,117,d))
            relief = smoothstep(49,81,d)*smoothstep(72,113,road)
            for benches in self.stations[i:i+2]:
                for bx, by, bz, r in benches:
                    z += (bz-z)*relief*(1-smoothstep(r,r+91,hypot(x-bx,y-by)))
            z -= 10*(1-smoothstep(46,83,road))*smoothstep(49,77,d)
        else:
            d = 415

        # Bake broad, crossing caustic streaks and a depth-dependent colour
        # falloff into the terrain. No projected light or screen-space pass.
        deep = smoothstep(44,349+123*depth,height-z)
        filament = 1-smoothstep(.05,.43,abs(sin(x/139+y/101+grain)+cos(x/79-y/133)))
        # A second, finer band of green algae traces the contours left
        # by the tide. Preserve the lighter hardstone around the plates.
        seam = cos((z-height)/38+grain+sin(x/55+y/42))
        algae = smoothstep(.49,.97,seam)*smoothstep(20,109,d)
        light = (.78+.11*current+.095*grain+.19*filament-.10*algae
                 +bay*(.061+.060*bar)+palace*.082-depth*.058)
        chalk = 1-smoothstep(9,65,d-12*grain)
        # Shell sand, malachite outcrops, indigo basalt and pale, silty
        # limestone. Depth colours are spatial and persist across cameras.
        ripples = .5+.5*cos(x/34+1.9*sin(y/68)+y/51)
        light *= .83+.11*ripples+.13*filament+.07*grain
        tint = (light*(.96*bay+.64*garden+.68*depth+.68*palace-.12*algae)*(1-.72*deep),
                light*(.89*bay+.92*garden+.86*depth+.81*palace+.10*algae)*(1-(.40+.33*depth)*deep),
                (.42+.52*light)*(.81*bay+garden+depth+.82*palace)*(1-(.16+.38*depth)*deep),
                .18+.14*garden+.30*depth+.09*palace)
        # A narrow contact of pale chalk runs beneath the second strait.
        # Both blends include ground_reef_02, in slots three and zero
        # respectively. Match those slots on either side of the contact.
        if depth+palace < .5:
            seam = smoothstep(.08,.30,depth)
            weights = ((.15+.14*current+.31*ripples+.06*garden)*(1-seam),
                       (.13+.36*garden-.11*grain)*(1-seam),
                       seam+(1-seam)*(.27+.24*bay+.25*chalk+.15*bar),0)
        else:
            seam = smoothstep(.70,.97,depth+palace)
            weights = ((.41+.22*depth+.19*grain+.13*ripples)*seam,
                       (.25+.37*palace+.18*current)*seam,
                       (.17+.14*grain+.41*chalk+.26*filament+.17*ripples)*seam,0)
        return z, weights, tuple(min(1,c) for c in tint)

    def terrain(self):
        # The route mesh already carries paving. Give the ground under it
        # an uninterrupted world-space blend extending under the plates.
        # The previous green squares came from switching to a grassier
        # material around each landing, where the normal had flattened.
        surface = super().terrain()
        surface.materials = [DUNES, FLOOR]
        cavern = [sum(districts(x,y)[2:]) >= .5 for x,y,z in surface.positions]
        # Keep every corner of an intersected face on the common layer.
        contacts = set()
        for f,edge in enumerate(surface.f_edge):
            e = surface.e_next[edge]
            verts = surface.e_vert[edge],surface.e_vert[e],surface.e_vert[surface.e_next[e]]
            count = sum(cavern[v] for v in verts)
            surface.face_mat_idx[f] = int(count >= 2)
            if 0 < count < 3:
                contacts.update(verts)
        for h,v in enumerate(surface.e_vert):
            f = surface.e_face[h]
            _, paint, tint = self.samples[v]
            if f >= 0 and v in contacts:
                paint = (0,0,0 if surface.face_mat_idx[f] else 1,0)
            surface.he_blend0[h] = paint
            surface.he_tint[h] = tint
        return surface

    def monuments(self):
        # The warm brass lamps are the last working lights from the wreck.
        s = self.rows[0]
        # Its pivot is near the stern. At 40% scale the bows extend 368
        # units along +X and the rigging rises 264 units above the keel.
        hull = prop("models/props_structures/ship_broken001.vmdl",
                    -492,s.y-47,s.z-177,.40,103,color="188 202 221")
        hull.angles = (-6,103,-13)
        yield hull
        for side in (-1, 1):
            x, y = 232*side, s.y-74
            yield from lantern(x,y,self.ground(x,y),.74,"109 224 238")
            yield prop(SHELL+"musselbig_001.vmdl", x+side*16,y-61,self.ground(x+side*16,y-61)-6,
                       .59,side*46)
            tx, ty = side*122, s.y-181
            yield prop(BEAST+"reef_fish/reef_starfish.vmdl",tx,ty,self.ground(tx,ty),.73,side*71)
            for dx,dy,size in ((216,-170,.61),(280,63,.89)):
                tx,ty = side*dx,s.y+dy
                yield prop(FERN,tx,ty,self.ground(tx,ty)-7,size,side*51,shadow=False)
        for j, (name,side,pitch,yaw,gap) in enumerate(MASTS):
            p = self.named[name]
            x, y = p.x+side*gap, p.y+44
            z = self.ground(x,y)
            mast = prop(WRECK+f"mast_0{j%2}.vmdl", x,y,z-52,.79,yaw)
            mast.angles = (pitch,yaw,-9*side)
            yield mast
            yield prop(SHELL+"barnaclebig_001.vmdl", x-side*44,y-48,self.ground(x-side*44,y-48)-9,.84,yaw)
        for name,side,offset in CARGO:
            p = self.named[name]
            x, y = p.x+side*offset, p.y-6
            yield prop(SHELL+"camp_chest_of_booty.vmdl",x,y,self.ground(x,y)-9,.74,-91+side*22)
            tx,ty = x+side*17,y-49
            yield prop(REEF+"props/fish_dead/reef_dead_fish_skele.vmdl",
                       tx,ty,self.ground(tx,ty)-7,.72,65*side,shadow=False)

        # The four large distributaries stand beside pearl-shell markers.
        for key,side in PEARLS:
            p = self.named[key]
            x, y = p.x+side*197, p.y-12
            yield prop(SHELL+"giantclam001.vmdl",x,y,self.ground(x,y)-6,.57,-83)
            yield light(x,y,p.z+37,"94 194 255",143,1.14)

        for x,y,z,scale in self.pillars():
            yield prop(CITY+"naga_column000.vmdl",x,y,z,scale,-90,color="176 188 208")
        for x,y,z in self.gate:
            side = 1 if x>0 else -1
            # Only the crest of the wall survives beneath the gateway.
            yield prop(TEMPLE+"str_half_01.vmdl",x,y,z-121,.90,side*12,color="141 165 195")
            yield prop(GROWTH+"anenome002.vmdl",x+side*54,y-33,z-9,.55,side*27,shadow=False)
            yield prop(FERN,x-side*42,y-41,z-7,.59,77*side,shadow=False)
        for key, side, gap, _ in BUTTRESSES:
            p = self.named[key]
            x, y = p.x+side*gap, p.y
            yaw = -90-side*45
            if p.row == 6:
                yield prop(CITY+"column_003.vmdl",x,y,p.z-8,.98,yaw)
                yield prop(FERN,x+side*41,y-42,p.z-6,.64,yaw,shadow=False)
            elif p.row == 11:
                yield from lantern(x,y,p.z,.88)
            elif p.row == 12:
                yield prop(GROWTH+"anenome001.vmdl",x+side*65,y-48,p.z-6,.48,yaw,shadow=False)
                yield prop(FERN,x-side*37,y-67,p.z-6,.68,yaw+114,shadow=False)
            elif p.row == 19:
                yield prop(CITY+"statue002.vmdl", x,y,p.z-11,.85,yaw)
                yield light(x-side*31,y-52,p.z+131,"144 187 239",247,1.25)
            else:
                yield prop(CITY+"naga_statue001.vmdl",x,y,p.z-4,.88 if p.kind=="B" else .70,yaw)
                yield light(x-side*15,y-64,p.z+82,"253 173 86",208,1.65)

        # Fragments of the prison hang low between the ribs of the old
        # aqueduct. Keep every chain out of the three navigable spans.
        for key, side, rotor in (("13A",-1,38), ("14A",-1,27), ("14D",1,185),
                                  ("15F",1,213), ("16A",-1,0), ("17D",1,126)):
            p = self.named[key]
            x, y = self.shore(side,p.y)[1], p.y
            z = self.ground(x,y)
            yield prop(CHAINS+"chains_004.vmdl",x,y,z-19,.76,rotor)
            yield prop(CHAINS+"chains_cell.vmdl",x,y,z+22,.67,rotor)
            yield prop(CUTTLEFISH,x+side*173,y-172,self.ground(x+side*173,y-172)+49,.84,rotor)
            yield light(x,y+21,p.z-157,"97 96 248",296,1.4)

        # Ruined gateposts at the break in the prison wall. The two
        # columns lean away from the head of the central trench.
        for key,side,yaw in (("15B",1,-77),("15C",-1,-123)):
            p = self.named[key]
            x,y = p.x+side*207,p.y+7
            z = self.ground(x,y)
            pillar = prop(CITY+"column_003.vmdl",x,y,z-52,.97,yaw)
            pillar.angles = (13*side,yaw,9)
            yield pillar
            yield prop(FERN,x,y-46,self.ground(x,y-46)-7,.49,yaw,
                       color="244 175 227",shadow=False)

        # The beast buried in the old prison recurs as a gold idol inside
        # the rotunda. Keep its silhouette visible between the four shafts.
        t = self.named["T"]
        cy = t.y+THRONE_OFFSET
        arcade = prop(CITY+"naga_gazebo_000.vmdl",0,cy,t.z-3,1.03,-90,color="171 168 177")
        arcade.scales = (1.03,1.03,.85)
        yield arcade
        yield prop(CUTTLEFISH,0,cy-40,t.z+114,.54,-90,color="255 177 89")
        yield light(0,cy-107,t.z+138,"255 179 83",199,1.42)
        yield light(0,cy-57,t.z+522,"117 231 255",193,2.4)
        yield current("lamp_reef_00_glow",0,cy,t.z+488)
        for side in (-1, 1):
            yield from lantern(side*207,t.y+49,t.z,.96,"244 183 97")
            # Flank the shrine with the older flood gates of the city.
            # The front of the temple is offset along local -Y.
            x,y = side*542,t.y+537
            yield prop("maps/jungle_assets/temple/jungle_temple_01.vmdl",x,y,
                       self.ground(x,y-54)-22,.74,-side*24,color="164 197 209")
            yield prop(TEMPLE+"rubble_05.vmdl",x,y-131,self.ground(x,y-131)-11,.86,side*28,
                       color="143 187 207",shadow=False)
            yield prop(CITY+"naga_statue001.vmdl",side*407,cy-16,t.z-45,.85,-90-64*side)
            yield prop(GROWTH+"anenome002.vmdl",side*295,t.y+126,t.z-8,.57,side*36)
            yield prop(CORAL+"01.vmdl",side*351,t.y+34,t.z-8,.71,side*81,
                       color="255 147 84",shadow=False)
            yield prop(SHELL+"musselbig_001.vmdl",side*169,cy-27,t.z-8,.67,-90+side*56)
            yield prop(FERN,side*323,cy-84,t.z-6,.87,side*33,shadow=False)
            yield prop(FERN,side*126,cy-115,t.z-6,.64,side*77,shadow=False)
            yield from canopy("coraltree01",side*474,t.y+93,self.ground(side*474,t.y+93),.88,side*29)
            for dx,dy,scale in ((274,202,1.14),(244,161,.92),(252,215,.86)):
                yield prop(KARST+"cave_pearl_02.vmdl",side*dx,t.y+dy,
                           self.ground(side*dx,t.y+dy)+1,scale,32*side,color="205 218 244")
            for dx,dy,scale in ((148,732,.79),(306,693,.82),(481,595,1.04),
                                (598,313,.96),(552,97,1.14),(445,-73,.96),(344,-134,.71)):
                x,y = side*dx,t.y+dy
                z = self.ground(x,y)
                yaw = -side*dx
                yield prop(REEF_ROCK+"coralcliff002.vmdl",x,y,z-52,scale,yaw,
                           color="137 180 190")
                yield prop(GROWTH+"shelfcoral_01.vmdl",x-side*21,y-38,z+61*scale-33,
                           .71*scale,yaw,color="241 156 112",shadow=False)
                yield prop(GROWTH+"anenome001.vmdl",x-side*47,y-47,z+49*scale-23,
                           .63*scale,yaw+47,color="191 192 245",shadow=False)
            for p in (t,self.named["B"]):
                x,y = side*(p.radius+85),p.y-95
                z = self.ground(x,y)
                yield prop(GROWTH+"coral_acid002.vmdl",x,y,z-13,.58,-side*53,
                           color="235 160 121",shadow=False)
                yield prop(SHELL+"musselbig_001.vmdl",x+side*35,y-30,z-5,.74,side*76)
        for i in range(8):
            a = tau*i/8
            yield prop(KARST+"cave_pearl_01.vmdl",149*cos(a),cy+149*sin(a),
                       t.z+380,.42,45*i,color="223 232 199",shadow=False)

    def reefs(self):
        # Anchor the remains of the colonnade on individual spurs.
        for i,p in enumerate(self.rows):
            if p.kind in ("T","B"):
                continue
            for side in (-1,1):
                rim = self.groups[i][0 if side < 0 else -1]
                for j,dy in enumerate((-124,102)):
                    if j == 0 and i in (0,1,6,11,12,19,23):
                        continue
                    x = rim.x+side*(223+44*j+27*sin(i*51+side))
                    y = rim.y+dy
                    if self.distance(x,y)<156:
                        continue
                    z = self.ground(x,y)
                    yaw = 23*i+side*47+j*89
                    size = .51+.14*cos(i+side)
                    yield prop(REEF_ROCK+"coralcliff002.vmdl",x,y,z-60,size,yaw,
                               color="155 175 190")
                    yield prop(GROWTH+"shelfcoral_01.vmdl",x,y-18,z+size*116-56,
                               size,yaw+13,color="226 170 130",shadow=False)
                    if j:
                        yield prop(GROWTH+"coral_acid002.vmdl",x,y,z+size*112-61,
                                   size,yaw+11,color="184 190 224",shadow=False)
            for a,b in zip(self.groups[i],self.groups[i][1:]):
                x = (a.x+b.x)*.5
                y = (a.y+b.y)*.5-91
                if self.distance(x,y)<146:
                    continue
                z = self.ground(x,y)
                yaw = i*31+x
                yield prop(REEF_ROCK+"coralcliff002.vmdl",x,y,z-41,.41,yaw,color="152 183 192")
                yield prop(GROWTH+"anenome001.vmdl",x-18,y,z-2,.46,yaw,shadow=False)
                if i%2:
                    yield prop(SHELL+"shellbig_001.vmdl",x+24,y+18,z-3,.50,yaw+58)

    def vents(self):
        """Cavern chimneys rise through the old prison. Leave each fork clear."""
        for i,x,dy,lift,yaw in SPIRES:
            p = self.rows[i]
            y = p.y+dy
            radius = min(self.distance(x,y)-79, min(hypot(q.x-x,q.y-y)-q.radius-11
                                                    for q in self.groups[i]))
            if radius < 49:
                continue
            z = self.ground(x,y)
            # The cavern model has a long root below its origin. Keep
            # that buried, even when the foot sits on a steep face.
            width = min(.91,radius/129)
            height = min(1.48,max(.48,(p.z+lift-z)/289))
            stack = prop(KARST+"stalagmite_cavern_03.vmdl",x,y,z,width,yaw,
                         color="151 206 223")
            stack.scales = (width,width,height)
            yield stack
            if radius > 75:
                # The crystal tips trail the current. Their bases sit
                # inside the limestone 60% of the way up the chimney.
                a = yaw*tau/360
                tx,ty = x+width*36*cos(a),y+width*36*sin(a)
                crystal = prop(CRYSTALS+"crystal_cavern_02.vmdl",
                               tx,ty,z+148*height,.47*width,yaw+47,color="118 223 222")
                crystal.angles = (-18,yaw,-13)
                yield crystal

    def quays(self):
        # Broken galleries are still embedded in the high banks. The
        # jungle temple block's local -Y faces into the channel.
        for key,side,dy,pitch in (("19A",-1,-198,-11),("20D",1,-208,8),
                                  ("21A",-1,-192,0),("21F",1,101,-16),
                                  ("22A",-1,31,9),("23D",1,143,0),("24A",-1,86,-6)):
            p = self.named[key]
            x,y = self.shore(side,p.y+dy)[0]+side*65,p.y+dy
            z = self.ground(x,y)
            yaw = -90*side
            for j in (0,1):
                sy = y+154*j
                block = prop(TEMPLE+f"str_0{1+(j+p.row)%3}.vmdl",x,sy,min(z+23*j,self.ground(x,sy))-61,.61,
                             yaw,color="155 182 216")
                block.angles = (pitch,yaw,3*j)
                yield block

    def colonies(self):
        # Long walls built in two staggered courses. Cliff pivots are
        # approximately 288 above the foot so the pieces stay embedded.
        for p, group in zip(self.rows,self.groups):
            i = p.row
            for side in (-1,1):
                rim = group[0 if side < 0 else -1]
                heading = 90 if side < 0 else -90
                for j, offset in enumerate((-151,152)):
                    y = p.y+offset+43*sin(i*7+side)
                    x = self.shore(side,y)[1]+side*(235+61*cos(i*3+j))
                    z = self.ground(x,y)
                    yaw = heading+23*cos(i*2+side+j)
                    if p.region == 3:
                        # The flank fractures into a cave wall overlain by
                        # tall, pale limestone spires at the second strait.
                        if j:
                            yield prop(CAVE+f"cliff/cliff_cavern_str_384_0{1+i%2}.vmdl",
                                       x,y,z-43,1.08,-heading,color="166 201 219")
                        else:
                            yaw += 7*side
                            yield prop(KARST+"stalagmite_cavern_02.vmdl",x,y,z-24,
                                       .84+.24*cos(i*3),yaw,color="128 178 203")
                            yield prop(CRYSTALS+"crystal_cavern_01.vmdl",x-side*73,y-47,
                                       z-12,.68,yaw,color="130 216 218")
                        continue
                    if p.region == 4:
                        # Broken basalt and sunken stone replace the
                        # living wall above the last break.
                        yield prop(REEF_ROCK+f"direcliff00{1+(i+j)%3}.vmdl",x,y,z-68,
                                   1.07,yaw+90,color="160 182 211")
                        continue
                    model = REEF_ROCK+f"coralcliff00{2+(i+j)%2}.vmdl"
                    hue = "216 190 166" if p.region == 1 else "157 212 209"
                    yield prop(model,x,y,z-36,.97+.13*sin(i+j),yaw,color=hue)
                    if p.region == 2 or (i+j+side)%3 == 0:
                        yield prop(GROWTH+f"shelfcoral_0{(i+j)%3}.vmdl",
                                   x-side*42,y-16,z+21,.72,yaw,shadow=False)

                # Alternate dense living shelves with quieter open stretches.
                # Root kelp and high coral away from the readable silhouettes.
                if p.region in (1,2) and i not in (2,5,11):
                    y = p.y+79*side
                    x = self.shore(side,y)[1]+side*(430+38*sin(i))
                    size = .82+.21*cos(i+side)
                    species = "kelp01" if p.region == 1 or side<0 and i%2 else "coraltree01"
                    yield from canopy(species,x,y,self.ground(x,y)-18,size,37*i+53*side)
                if p.kind in ("S","B","T"):
                    continue
                x, y = rim.x+side*(245+17*cos(i)), rim.y-115
                z = self.ground(x,y)
                if p.region == 3:
                    yield prop(KARST+"stalagmite_mini_cavern_01.vmdl",x,y,z-12,.87,
                               i*33,color="162 208 237")
                elif i not in (6,11,12,19,23) and self.distance(x,y)>148:
                    model = "anenometree02" if p.region==2 else f"anenome00{1+i%2}"
                    yield prop(GROWTH+model+".vmdl",x,y,z-21,.78+ .15*cos(i),77*i)
                if i in (4,7,9,10,16,18,20,21,24):
                    x, y = rim.x+side*280,rim.y+96
                    yield from canopy("coraltree01" if p.region!=3 else "kelp02",
                                      x,y,self.ground(x,y)-6,.65,45*i+side*41)
                if p.region == 4:
                    y = p.y-101
                    x = self.shore(side,y)[1]
                    z = self.ground(x,y)
                    yield prop(REEF_ROCK+"coralcliff002.vmdl",x,y,z-83,.91,heading,
                               color="156 186 203")
                    column = prop(CITY+f"column_00{1+i%2}.vmdl",x,y,z+12,.92,heading)
                    column.angles = (8*sin(i*7),heading,side*4)
                    yield column

            # Shells need a firm flat sole. On narrow or crumbling shelves
            # screen all four extremities before placing a small prop.
            for j, (l,r) in enumerate(zip(group,group[1:])):
                if l.id in self.arcade:
                    x,y,_ = self.arcade[l.id]
                    yield prop(TEMPLE+"rubble_02.vmdl",x+26,y-11,self.ground(x+26,y-11)-5,
                               .78,33*i,color="158 186 220",shadow=False)
                    yield prop(FERN,x,y-46,self.ground(x,y-46)-7,.63,27*i,shadow=False)
                    continue
                if l.id in self.beds:
                    x,y = self.beds[l.id]
                    z = self.ground(x,y)
                    if l.id in CROCKERY:
                        # The amphorae model has its pivot at the left end.
                        # Centre the actual 306-unit group on the shelf.
                        yield prop(AMPHORAE,x-44,y-9,z-8,.34,9,color="226 184 136",shadow=False)
                        if l.id in ("02B","05B"):
                            spar = prop(WRECK+"mast001.vmdl",x+31,y+20,z-17,.34,172)
                            spar.angles = (-14,172,3)
                            yield spar
                    else:
                        # The fluted acid corals grow along the exposed rim.
                        # In the sheltered pockets the larger anemones
                        # share a table with pale pink encrusting coral.
                        yaw = 53*i+21*j
                        if l.id in ("07B","09C","10D","11A"):
                            yield prop(GROWTH+"coral_acid002.vmdl",x,y,z-11,.69,yaw,
                                       color="227 156 185",shadow=False)
                            yield prop(GROWTH+"coral_acid001.vmdl",x-33,y-16,z-13,.51,
                                       yaw+117,color="245 188 130",shadow=False)
                        else:
                            yield prop(GROWTH+"shelfcoral_01.vmdl",x,y,z-3,.54,yaw,
                                       color="248 136 153",shadow=False)
                            yield prop(GROWTH+"anenome002.vmdl",x+16,y+11,z-5,.74,yaw+83,
                                       color="249 214 245",shadow=False)
                        yield prop(CORAL+"02.vmdl",x-31,y-32,z-5,.46,yaw,color="239 168 86",shadow=False)
                    continue
                if l.id in self.groves:
                    x,y,size,yaw,region = self.groves[l.id]
                    z = self.ground(x,y)
                    if self.distance(x,y) > 136:
                        if region == 1 and l.id not in ("01B","03C","05A"):
                            # The broken ends of both small boats have
                            # their pivot at the break in the keel.
                            side = 1 if l.id in ("01A","04B") else -1
                            boat = prop(f"models/props_debris/wooden_boat00{2 if side>0 else 1}.vmdl",
                                        x-47*side,y,z+1,.52,side*17,color="206 201 189")
                            boat.angles = (-11*side,side*17,23)
                            yield boat
                            continue
                        if region == 3:
                            yield prop(CRYSTALS+"crystal_cavern_02.vmdl",x,y,z-14,
                                       min(.69,.52*size),i*47,color="99 212 223")
                            continue
                        if region == 4 and l.id not in ("19A","21E","24B"):
                            yield prop(TEMPLE+"rubble_08.vmdl",x,y,z-9,.74,i*57,
                                       color="150 193 218",shadow=False)
                            continue
                        if r.x-l.x > 608:
                            yield prop(REEF_ROCK+"coralcliff002.vmdl",x,y,z-98,.74,90+9*j,
                                       color="173 159 192")
                        hue = ("252 192 127","255 134 88","164 150 243","217 221 159")[region-1]
                        yield prop(CORAL+"01.vmdl",x,y,z-10,min(.69,.53*size),31*i+71*j,
                                   color=hue,shadow=False)
                    continue
                if p.region == 3:
                    continue
                x = (l.x+r.x)/2
                y = (l.y+r.y)/2 + 41*sin(93*i+j)
                if self.distance(x,y) < 169 or any(
                        abs(x-(self.named[key].x+side*197)) < 87 for key,side in PEARLS
                        if self.named[key].row == i):
                    continue
                z = self.ground(x,y)
                if z < min(l.z,r.z)-77 or not self.level(x,y,z,30):
                    continue
                seed = 59*i+31*j
                if (i+j)%3==0:
                    yield prop(SHELL+"shellbig_001.vmdl", x,y,z-8,.69,seed)
                else:
                    yield prop(CORAL+"01.vmdl",x,y,z-8,.57,seed,shadow=False)
                tx, ty = x+13*cos(seed), y-49
                tz = self.ground(tx,ty)
                if self.distance(tx,ty)>164 and self.level(tx,ty,tz,19):
                    yield prop(BEAST+"reef_fish/reef_starfish.vmdl", tx,ty,tz-3,
                               .62,seed+21,shadow=False)
            if p.kind in ("B","T"):
                continue
            y = (p.y+self.rows[i+1].y)/2
            tracks = sorted(center_x(a,self.stops[k],y) for a in group for k in a.to)
            for j,(west,east) in enumerate(zip(tracks,tracks[1:])):
                x = (west+east)/2
                if east-west < 355 or min(self.distance(x,y+d) for d in (-48,0,48))<141:
                    continue
                yaw = j*53+29*i
                z = self.ground(x,y)
                if z < p.z-152:
                    continue
                if p.region == 1:
                    # Preserve the sweep of the current in the sand.
                    yield prop(SHELL+"musselbig_001.vmdl",x,y,z-11,.84,yaw)
                elif p.region == 3:
                    yield prop(KARST+"stalagmite_mini_cavern_02.vmdl",x,y,z-8,1.06,yaw)
                elif p.region == 4:
                    # Tangled coral on remnants of the upper colonnade.
                    yield prop(REEF_ROCK+"coralcliff002.vmdl",x,y,z-116,.63,yaw,
                               color="155 187 202")
                    yield prop(CITY+"column_003.vmdl",x,y,z-41,.89,yaw)
                    yield prop(FERN,x,y-38,self.ground(x,y-38)-7,.57,yaw,shadow=False)
                else:
                    # Table corals on spurs set deep into the rock. Use
                    # the same pivot so a split ravine never floats a cap.
                    variant = "abyss_coralcliff" if p.region==3 else "coralcliff"
                    yield prop(REEF_ROCK+variant+"002.vmdl",x,y,z-36,.65,yaw,color="158 146 181")
                    yield prop(GROWTH+f"shelfcoral_0{(j+i)%3}.vmdl",x,y,z+22,
                               min(.74,(east-west-124)/420),yaw,shadow=False)
                    yield prop(GROWTH+f"anenome00{1+j%2}.vmdl",x,y,z+12,.59,yaw+73,shadow=False)

    def level(self, x, y, z, radius):
        return all(abs(self.ground(x+dx,y+dy)-z) < .56*radius
                   for dx,dy in ((radius,0),(-radius,0),(0,radius),(0,-radius)))

    def prison(self):
        # Dark Reef's compact cell and rock variants share a 418-unit
        # profile. Stretch the submerged root down to meet the actual
        # sediment while leaving the broken crest and its footprint fixed.
        for i,x,dy,dz,yaw,cell in RIBS:
            row = self.rows[i]
            y = row.y+dy
            margin = min(self.distance(x,y)-66, min(hypot(p.x-x,p.y-y)-p.radius-9
                         for p in self.groups[i]))
            if margin<67:
                continue
            width = min(.78,margin/188)
            floor = self.ground(x,y)
            top = max(floor+58,row.z+dz)
            scale = max(.81,(top-floor+65)/418)
            model = REEF_ROCK+("abyss_coralcliffcell.vmdl" if cell else "abyss_coralcliff001.vmdl")
            rib = prop(model,x,y,top-130*scale,width,yaw,color="105 149 224")
            rib.scales = (width,width,scale)
            yield rib
            if cell and i in (14,15,16):
                yield prop(CHAINS+"cage_01.vmdl",x,y-17,top+7,.56*width,yaw+15,
                           color="155 183 204",shadow=False)
            elif margin>111:
                yield prop(GROWTH+"shelfcoral_01.vmdl",x,y-35,top-51,.39,yaw,
                           color="132 145 238",shadow=False)

    def tide_pools(self):
        """Small static colonies on the downhill lips between causeways."""
        for i, (row,upper) in enumerate(zip(self.rows,self.rows[1:])):
            if row.kind == "B":
                continue
            # Search only the upper third, distinct from the coral spurs
            # halfway up the long flights. Keep the two widest pockets.
            y = upper.y-187+25*sin(i*7)
            tracks = sorted(center_x(a,self.stops[k],y) for a in self.groups[i] for k in a.to)
            pockets = [(b-a,(a+b)/2) for a,b in zip(tracks,tracks[1:]) if b-a>249]
            for j, (width,x) in enumerate(sorted(pockets,reverse=True)[:2]):
                z = self.ground(x,y)
                if self.distance(x,y)<116 or z<row.z-48:
                    continue
                if any(hypot(p.x-x,p.y-y)<p.radius+46 for p in self.groups[i+1]):
                    continue
                # Align the little fern rosettes to the actual VMAP
                # triangles. The fronds point out from the cliff face.
                dx = (self.ground(x+21,y)-self.ground(x-21,y))/42
                dy = (self.ground(x,y+21)-self.ground(x,y-21))/42
                slope = hypot(dx,dy)
                yaw = degrees(atan2(dy,dx))
                s = min(.79,width/598)
                if row.region in (1,3,4):
                    if row.region == 1:
                        model = SHELL+"barnaclebig_001.vmdl"
                    elif row.region == 3:
                        model = CAVE+"plants/schizophyllum02.vmdl"
                    else:
                        model = TEMPLE+"rubble_02.vmdl"
                    cluster = prop(model,x,y,z-4,s,yaw,shadow=False)
                    cluster.angles = (-min(68,degrees(atan(slope))),yaw,0)
                    yield cluster
                    continue
                herb = prop(FERN,x,y,z-6,s,yaw,shadow=False)
                herb.angles = (-min(68,degrees(atan(slope))),yaw,0)
                yield herb
                dx = (-1 if (i+j)%2 else 1)*43
                xx,yy = x+dx,y+21
                if self.distance(xx,yy)>111:
                    rose = prop(CORAL+"02.vmdl",xx,yy,self.ground(xx,yy)-6,.52,
                                yaw,color="234 186 153" if row.region!=3 else "163 183 249",shadow=False)
                    rose.angles = herb.angles
                    yield rose
                if slope<1.6 and (i+2*j)%3:
                    xx,yy = x-.56*dx,y-24
                    yield prop(SHELL+"barnaclebig_001.vmdl",xx,yy,self.ground(xx,yy)-8,
                               .61,49*i,shadow=False)

    def life(self):
        # The shore shoals use the bounded ten-fish particle. The trench
        # uses local model loops, with no simulation or AI on the server.
        for i, side in ((0,1),(3,-1),(7,1),(10,-1),(20,-1),(23,1)):
            p = self.rows[i]
            x = self.shore(side,p.y)[1]
            yield current("reef_fish_radiant_shoal_1",x,p.y,p.z-88,side*24)
        for i, side in ((0,-1),(4,1),(6,-1),(9,1),(12,1),(15,-1),(18,1),(24,-1),(26,1)):
            p = self.rows[i]
            x,dy = SHAFTS[i] if i in SHAFTS else (self.shore(side,p.y)[1],0)
            yield current("bubbles_reef_ambient_00",x,p.y+dy,p.z-81,side*31)
        for i, side in ((0,-1),(1,1),(5,1),(6,-1),(8,1),(9,-1),(11,1),(21,-1),(24,1)):
            p = self.groups[i][0 if side < 0 else -1]
            yield animate(BEAST+"reef_fish/reef_seahorse.vmdl","seahorse_idle_stationary_lookaround",
                          p.x+side*237,p.y-108,p.z+46,1.28,-90-55*side)
        for i,side in ((2,1),(5,-1),(7,-1),(8,1),(10,1),(12,-1),(13,1),(14,-1),
                       (15,1),(16,-1),(17,1),(18,-1),(19,1),(22,-1),(25,1),(26,-1)):
            p = self.rows[i]
            x = self.shore(side,p.y)[1]
            if p.region == 3:
                yield animate(BEAST+"anglerfish/darkreef_anglerfish.vmdl",
                              f"darkreef_anglerfish_loop_128_0{1+i%3}",x,p.y,p.z-89,.95,side*90)
            elif p.region == 1:
                yield animate(BEAST+"hatchetfish/darkreef_hatchetfish.vmdl",
                              f"hatchetfish_loop_128_0{1+i%3}",x,p.y,p.z-62,.89,side*90)
            if i in (12,19):
                # The pale cave axolotls bask on opposite sides of the
                # two straits. Reuse an existing wildlife slot for each.
                brink = self.groups[i][0 if side < 0 else -1]
                yield animate(CAVE+"axolotl/axolotl_anim_model.vmdl","axolotl_idle",
                              brink.x+side*220,brink.y-102,brink.z+28,.91,21*side)
            elif p.region >= 2:
                jelly = BEAST+"darkreef_ambient_dire/darkreef_jelly_large.vmdl"
                actor = animate(jelly,"jelly_float_ambient_01",x,p.y,p.z-93,.96,31*i)
                actor.properties["rendercolor"] = "142 245 236"
                yield actor
                if i in SHAFTS:
                    cx,dy = SHAFTS[i]
                    cy = p.y+dy
                    z = max(p.z-21,self.ground(cx,cy)+58)
                    juvenile = animate(jelly,"jelly_small_idle_02",cx,cy,z,.71,31*i)
                    juvenile.properties["rendercolor"] = "233 167 250"
                    yield juvenile
        for i,side in ((0,1),(2,-1),(6,-1),(9,1),(12,-1),(19,1),(21,-1),(25,1),(26,-1)):
            p = self.rows[i]
            x = self.shore(side,p.y)[1]-side*104
            shaft = prop(RAYS,x,p.y,p.z-242,.61,52,color="92 190 217",shadow=False)
            shaft.angles = (11*side,56,-8)
            yield shaft

    def scenery(self):
        yield from self.monuments()
        yield from self.colonies()
        yield from self.prison()
        yield from self.vents()
        yield from self.quays()
        yield from self.reefs()
        yield from self.tide_pools()
        yield from self.life()
