"""Mount Cineris. Four circuits climb through the gates of a flooded necropolis."""
from __future__ import annotations

from functools import lru_cache
from math import ceil, cos, hypot, sin, tau

from arcade_linux.mapgen import home_sanctuary_vmap as mesh
from arcade_linux.mapgen.terrain_inlay import Stonework
from arcade_linux.mapgen.home_sanctuary_vmap import smoothstep
from gardens import animate, effect, prop, THRONE_OFFSET
from landscape import Island
from relief import Channel, carve
from stonework import PORCELAIN, center_x, flight


BLEND = "materials/blends/"
LAVA = BLEND + "dire_lava_tint_00.vmat"
CRYPT = "models/architecture/crypt/crypt_"
STRUCTURE = "models/props_structures/"
CANDLES = "models/props_debris/candles00"
ROCK = "models/props_rock/badside_rocks00"
THORNS = "models/props_nature/temple_thorns00"
RAVEN = "models/props_wildlife/carnival_raven.vmdl"
BRACKEN = "models/props_nature/bush_autumn_01.vmdl"
UNDERGROWTH = "maps/journey_assets/props/foliage/bush_journey_00.vmdl"
IVY = "maps/ti10_assets/bushes/ivy_ti10_08.vmdl"
DRIFT = "models/props_winter/snowdrift_001.vmdl"
JUNGLE = "maps/jungle_assets/"
CAVERN = "maps/cavern_assets/models/"
STYGIAN = "models/props_carnival/"
THORN_TREE = "models/props_nature/desert/desert_thorns01.vmdl"
OBSIDIAN = "maps/ti10_assets/rocks/rock_dire_ti10_0"

# Magma follows the spaces the player cannot cross. The two middle aprons
# drain through the abbey undercroft. Only the rift has a full open caldera.
FISSURES = (
    Channel("Funeral pyre", ((1.73, 2, 0), (2, -21, 101), (2.68, -43, 74),
                     (3, -75, 120), (3.27, -72, 0))),
    Channel("Cloister drain", ((6.67, -145, 0), (7, -93, 82), (7.5, -110, 63),
                    (8, -16, 110), (8.57, 193, 81), (9, 325, 101), (9.56, 256, 83))),
    Channel("Crucible", ((14.41, 47, 86), (14.80, 31, 153), (15, -20, 191),
                    (15.56, -125, 118), (16, -142, 194), (16.52, -153, 129),
                    (17, -239, 174), (17.55, -234, 95))),
    Channel("Blood oath", ((21.77, 97, 0), (22, 53, 78), (22.52, 18, 110), (23, -12, 72),
                    (23.6, -6, 105), (24, 2, 78), (24.27, 8, 0))),
)

# Subsidiary fractures under the long routes to the caldera. They drain
# into the same lava sheet as the central vent at different altitudes.
FEEDERS = (
    Channel("Bellows", ((12.68,-163,0),(13,-195,57),(13.54,-199,116),(14,-210,64),
                        (14.41,-96,30),(14.6,-40,0))),
    Channel("Slag run", ((13.57,666,0),(14,778,51),(14.54,899,88),(15,1091,48),
                         (15.36,939,0))),
    Channel("West sill", ((14.44,-944,0),(15,-1155,46),(15.46,-959,69),(15.78,-886,0))),
)

# Volcanic ridges. East and west alternate high shoulders at each of the
# three single-node gates. Coordinates are independent of the natural map.
SCARPS = (
    (-1360,-7360,524,622,-.32,205), (1454,-6970,442,740,.54,238),
    (-1935,-6160,478,921,.42,345), (1717,-5760,634,888,-.66,286),
    (-1019,-4216,462,696,.23,259), (1146,-3930,518,533,.55,-195),
    (-1767,-3180,488,770,-.58,278), (1955,-2624,474,826,-.21,269),
    (-1066,-1278,484,895,.31,359), (1247,-658,542,862,-.40,360),
    (-1503,318,790,1194,-.78,-183), (1612,311,698,939,.83,-232),
    (-2321,1164,643,981,.35,455), (2250,1317,571,961,.09,430),
    (-1370,2553,666,724,.46,345), (991,2795,588,779,-.27,311),
    (-1286,4131,522,697,-.68,272), (1489,4526,684,752,.38,288),
    (-1981,5154,557,797,.25,299), (2062,5347,593,746,-.41,392),
    (-1145,6840,470,1012,.42,269), (1158,6890,529,892,-.48,263),
)

GATES = ("S", "06A", "12A", "18A", "B", "T")
# Each west and east buttress is recut at its site's level. Allow the
# outer reaches of the terrace to drop sharply into the lava.
COURTS = {"S": 369, "06A": 395, "12A": 382, "18A": 405, "B": 382, "T": 445}

# Surveyed pockets on the front of the escarpment, where the normal camera
# can see the district as it approaches. Each pin cuts a shelf at a specific
# elevation relative to its upper landing. Keep their centres off the trails.
# (upper landing, easting, setback, descent, radius, feature)
POCKETS = (
    ("01A", 258, 143, 100, 54, "urn"),  ("01C",-237, 130, 120, 45, "thorn"),
    ("02A", 247, 146, 132, 65, "thorn"),("02C",-221, 175, 141, 54, "urn"),
    ("03B",-180,  76,  46, 37, "urn"),  ("03C", 238,  89,  84, 55, "thorn"),
    ("04B",-286,  40,  61, 58, "thorn"),("04C",-231, 119,  94, 52, "urn"),
    ("05B",-307, 135,  97, 61, "thorn"),
    ("07A",-252, 159,  92, 82, "abbey"),("07B", 228, 185,  90, 72, "root"),
    ("08A", 275, 117, 129, 68, "root"), ("08D",-220, 112,  88, 59, "abbey"),
    ("09A", 205,  92,  63, 54, "abbey"),("09C",-249, 146, 119, 68, "root"),
    ("09D", 278, 115,  91, 56, "root"), ("10A", 231,  93,  76, 56, "root"),
    ("10C", 259,  42,  81, 74, "abbey"),("11A",-228, 127,  89, 61, "root"),
    ("11B", 297, 134, 111, 58, "abbey"),
    ("19A", 258, 193, 103, 56, "vault"),("20B", 246, 145, 115, 62, "vault"),
    ("21A", 230, 129,  91, 61, "vault"),("21E",-220, 128,  89, 58, "vault"),
    ("22B",-255, 119,  98, 56, "vault"),("22C", 261, 120,  77, 63, "vault"),
    ("23A", 199, 110, 106, 49, "vault"),("23D",-202, 124, 124, 54, "vault"),
    ("24A",-322, 138,  96, 78, "vault"),("24B", 322, 138,  96, 78, "vault"),
)


# West and east niches share exact offsets with their carved footings.
NICHES = (
    ("01A",-211,-55,"gravestone005",.68,-47),
    ("01A",222,15,"coffin002",.44,79),
    ("01C",225,-39,"gravestone005",.74,-127),
    ("02B",-232,-8,"coffin001",.46,-89),
    ("02C",221,-12,"gravestone004",1.17,-83),
    ("03A",-182,74,"gravestone003",1.05,-39),
    ("03C",231,6,"coffin002",.39,81),
    ("04B",-222,7,"gravestone005",.88,-55),
    ("04B",222,7,"gravestone005",.88,-114),
    ("05A",-211,5,"gravestone003",1.21,-55),
    ("05B",211,5,"gravestone004",1.26,-104),
    ("07A",-216,18,"dire_statue001",.66,-63),
    ("07B",216,18,"dire_statue002",.66,-119),
    ("09C",-209,31,"dire_column001",.52,-61),
    ("09C",209,31,"dire_column001",.52,-108),
    ("11A",-208,-30,"dire_statue002",.67,-73),
    ("11C",208,-30,"dire_statue001",.67,-123),
    ("13B",-215,16,"gravestone005",.80,-61),
    ("13B",215,16,"gravestone005",.80,-119),
    ("17A",-217,-27,"dire_statue001",.73,-48),
    ("17B",217,-27,"dire_statue002",.73,-132),
    ("19A",-210,14,"dire_statue002",.65,-69),
    ("19B",210,14,"dire_statue001",.65,-108),
    ("20B",-215,-31,"dire_column001",.57,-58),
    ("20B",215,-31,"dire_column001",.57,-115),
    ("21C",-221,40,"dire_statue001",.52,-72),
    ("21C",221,40,"dire_statue002",.52,-99),
    ("23B",-211,8,"dire_statue002",.62,-41),
    ("23C",211,8,"dire_statue001",.62,-137),
    ("24A",-225,-6,"dire_column001",.81,-64),
    ("24B",225,-6,"dire_column001",.81,-114),
)


# Keep the broken graveyard rail close enough to read in the player's view.
# The two ends use the same local datum as the surviving gatehouse walls.
# (seat, outward side, setback from seat, shift uphill, type, facing)
VERGES = (
    ("S", -1, 396, 47, "trunk", 32), ("S", 1, 401, 21, "trunk", 115),
    ("01A",-1,290, 44,"rail",-14), ("01C",1,310,47,"rail",192),
    ("02A",-1,272,-24,"trunk",225), ("02D",1,276,40,"rail",176),
    ("03A",-1,272,18,"rail",5), ("03D",1,265,-10,"trunk",85),
    ("04A",-1,316,61,"trunk",23), ("04C",1,268,16,"rail",160),
    ("05A",-1,288,42,"rail",-28), ("05B",1,312,15,"trunk",147),
    ("07A",-1,321,79,"arch",0), ("07B",1,314,79,"arch",180),
    ("08A",-1,264,25,"trunk",67), ("08D",1,287,-36,"trunk",111),
    ("09A",-1,331,35,"arch",-8), ("09E",1,285,-3,"spire",180),
    ("10A",-1,279,14,"spire",14), ("10D",1,311,45,"arch",184),
    ("11A",-1,324,52,"arch",22), ("11C",1,319,41,"arch",158),
    ("13A",-1,257,31,"spire",10), ("13C",1,249,21,"spire",172),
    ("19A",-1,320,41,"arch",-7), ("19B",1,305,36,"arch",184),
    ("20A",-1,267,-3,"trunk",113), ("20C",1,283,-27,"spire",175),
    ("21A",-1,264,5,"spire",0), ("21E",1,279,18,"trunk",282),
    ("22A",-1,318,21,"arch",8), ("22D",1,290,6,"spire",186),
    ("23A",-1,261,8,"spire",-5), ("23D",1,316,13,"arch",166),
    ("24A",-1,324,21,"arch",24), ("24B",1,329,15,"arch",156),
)


def incandescent_surface(points, faces, uvs, colors, heat, normals, tag):
    """Vertex paint the two self-lit layers of the stock Dire lava material."""
    topo = mesh.build_halfedges(len(points), faces)
    idx = topo[1]
    return mesh.make_poly_mesh_spec(
        (0, 0, 0), points, faces, [0]*len(faces), [LAVA], [uvs[v] for v in idx],
        [normals[v] for v in idx], [(1, 0, 0, -1)]*len(idx), [heat[v] for v in idx],
        [(0.25, 0.25)]*len(faces), [(1, 0, 0, 0)]*len(faces), [(0, -1, 0, 0)]*len(faces),
        topo, he_tint=[colors[v] for v in idx], he_blend1=[(.55, .50, .51, 0)]*len(idx),
        physics="none", disable_shadows=1, render_to_cubemaps=0, tag=tag,
    )


def cathedral(named, turrets):
    """The light behind the stonework is a single set of inset glass panes."""
    stone = Stonework()
    points, faces, uvs, colors, heat = [], [], [], [], []
    ivory, bronze, lead = (.67,.48,.39), (.82,.46,.18), (.19,.14,.21)
    roof, copper = (.25,.16,.22), (.55,.32,.19)
    amber, garnet = (.95,.84,.30,.1), (.77,.23,.26,.1)

    def pane(y, outline, color):
        first = len(points)
        for x,z in outline:
            points.append((x,y,z))
            uvs.append((x/381,-z/381))
            colors.append(color)
            heat.append((.96,.14,.38,0))
        faces.append(tuple(range(first,len(points))))

    def rib(y, path, width, tint):
        # A triangular section catches light on one side of each carved rib.
        for (x,z),(u,v) in zip(path,path[1:]):
            k = width/hypot(u-x,v-z)
            dx,dz = (v-z)*k,(x-u)*k
            a,b = (x,y-width,z),(u,y-width,v)
            stone.face([(x+dx,y,z+dz),(u+dx,y,v+dz),b,a],tint)
            stone.face([a,b,(u-dx,y,v-dz),(x-dx,y,z-dz)],tuple(c*.66 for c in tint))

    def lancet(x,y,z,w,h):
        # Pointed lights flank the upper two gates and the final archivolt.
        path = [(x-w,y,z), (x+w,y,z), (x+w,y,z+h*.66),
                (x+.73*w,y,z+h*.84), (x,y,z+h),
                (x-.73*w,y,z+h*.84), (x-w,y,z+h*.66)]
        stone.face(path,lead)
        for s in (-1,1):
            a = x+s*w*.39
            pane(y-3,[(a-.27*w,z+.08*h),(a+.27*w,z+.08*h),
                      (a+.27*w,z+.58*h),(a,z+.77*h),(a-.27*w,z+.58*h)],garnet)
        pane(y-3,[(x,z+.69*h),(x+.27*w,z+.8*h),(x,z+.92*h),(x-.27*w,z+.8*h)],amber)
        rib(y-4,[(u,v) for u,_,v in path+[path[0]]],w*.17,ivory)

    def spire(x,y,z,s):
        stone.plinth(x,y,z,53*s,[
            (-71*s,11*s,lead),(-22*s,11*s,ivory),(-17*s,0,bronze),
            (-6*s,0,copper),(0,7*s,lead),(32*s,12*s,roof),(146*s,47*s,lead),
            (157*s,44*s,bronze),(190*s,52*s,bronze)])
        for side in (-1,1):
            rib(y-37*s,[(x+side*35*s,z+31*s),(x,z+146*s)],3*s,bronze)

    p = named["T"]
    y = p.y+THRONE_OFFSET
    z = p.z+215
    # Twelve ruby lancets close around an amber centre. The gaps between
    # panes are backed with dark lead and raised radial mullions.
    def radial(r,a):
        return (r*cos(a),z+r*sin(a))

    ring = [radial(173,tau*j/48) for j in range(48)]
    stone.face([(x,y+48,h) for x,h in ring],lead)
    rib(y+24,ring+[ring[0]],12,ivory)
    for r in (38,148,161):
        rib(y+27,[radial(r,tau*j/48) for j in range(49)],5,bronze if r!=148 else ivory)
    for j in range(12):
        a = tau*j/12
        pane(y+41,[radial(r,a+t) for r,t in ((42,0),(77,-.18),(109,-.15),
                                             (143,0),(109,.15),(77,.18))],
             amber if j%3==0 else garnet)
        rib(y+31,[radial(36,a+.262),radial(111,a+.262),radial(147,a+.262)],4.8,ivory)
        pane(y+40,[radial(r,a+.262+t) for r,t in
                   ((93,0),(126,-.08),(145,0),(126,.08))],amber)
    pane(y+39,[radial(33,tau*j/12) for j in range(12)],amber)
    for s in (-1,1):
        rib(y-33,[(s*x,p.z+dz) for x,dz in ((207,8),(207,238),(193,310),
            (151,376),(92,426),(0,478))],17,ivory)
        rib(y-47,[(s*x,p.z+dz) for x,dz in ((188,8),(188,238),(170,306),
            (129,369),(75,410),(0,451))],5,bronze)
        spire(s*353,y+42,p.z+350,.98)
        spire(s*240,y-23,p.z+360,.65)
        lancet(s*352,y-21,p.z+76,35,244)
        lancet(s*470,y-14,p.z+21,45,238)

    for s in (-1,1):
        abbey = named["12A"]
        x = abbey.x+s*309
        spire(x,abbey.y+39,abbey.z+303,.72)
        lancet(x,abbey.y-3,abbey.z+64,29,220)
        court = named["18A"]
        x = court.x+s*367
        spire(x,court.y+68,court.z+299,.86)
        lancet(x,court.y+22,court.z+94,34,197)
        # The last flight crosses a cliff-fronted crypt. The windows are
        # below the summit, one on either side of the final ascent.
        # A low copper-edged hip roof hides the flat, reflective top of
        # each pier in the overhead view without masking the final landing.
        stone.plinth(s*233,p.y-159,p.z,76,[
            (-582,7,lead),(-69,7,copper),(-56,0,lead),(-30,0,copper),
            (-22,7,roof),(6,26,lead),(9,34,copper),(12,37,roof),
            (33,60,lead),(39,62,bronze),(56,73,copper)])
        lancet(s*233,p.y-232,p.z-285,44,220)

    # Buried chapels on the upper route have a short nave and a pitched
    # roof. Repeat the final rose's ruby and amber glass on their fronts.
    for x,y,z,r in turrets:
        w = min(43,r*.72)
        stone.plinth(x,y,z,w,[
            (-285,3,lead),(-7,0,copper),(0,6,lead),(98,6,lead),
            (104,0,ivory),(109,0,bronze),(115,4,lead),(153,w-8,roof),(164,w-5,bronze)])
        lancet(x,y-w-1,z+9,w*.51,83)

    yield incandescent_surface(points,faces,uvs,colors,heat,[(0,-1,0)]*len(points),"cineris_glass")
    # Keep each bevel's face normals and independent paint corners.
    corners,polys = [],[]
    for face in stone.faces:
        polys.append(tuple(range(len(corners),len(corners)+len(face.corners))))
        corners.extend(face.corners)
    topo = mesh.build_halfedges(len(corners),polys)
    def channel(name):
        return [corners[i][1][name] for i in topo[1]]
    n = len(polys)
    yield mesh.make_poly_mesh_spec(
        (0,0,0),[p for p,_ in corners],polys,[0]*n,[PORCELAIN],channel("uv0"),channel("normal"),
        channel("tangent"),None,[(.25,.25)]*n,[(1,0,0,0)]*n,[(0,0,-1,0)]*n,topo,
        he_tint=channel("tint"),physics="none",disable_shadows=1,render_to_cubemaps=0,tag="cineris_vault")


def brazier(x, y, z, scale):
    yield prop(STRUCTURE+"bad_column_torch.vmdl", x, y, z, scale, -90)
    yield effect("world_environmental_fx/fire_torch_flame", x, y, z+104*scale)
    yield ember_light(x, y, z+89*scale, 202*scale, 2.2)


def ember_light(x, y, z, radius, intensity):
    return mesh.make_entity_spec("env_deferred_light_client_only", (x, y, z), {
        "lightcolor": "255 79 31 255", "radius": str(round(radius)),
        "intensity": str(intensity), "falloff": "1.0",
    })


class Mountain(Island):
    FLOW = False
    # Corresponding paving and cliff pairs have identical intermediate
    # layers. Their fourth channel is either paving or cliff_wall002 at 6x.
    MATERIALS = (
        BLEND+"mod_dire_autumn_path_000.vmat", JUNGLE+"blends/dire_jungle_01.vmat",
        BLEND+"dire_desert_path_cracked_000.vmat", BLEND+"mod_dire_winter_path_000.vmat",
        BLEND+"mod_dire_autumn_000.vmat", JUNGLE+"blends/dire_jungle_cliff_01.vmat",
        BLEND+"dire_desert_000.vmat", BLEND+"mod_dire_winter_000.vmat",
        BLEND+"mod_dire_rockwall_000.vmat",
    )
    # Native cliff tints differ even though all four sample the same rock.
    # Use their common colour range on the vertices shared by two districts.
    CLIFF_RGB = ((72,79,66), (128,117,124), (218,190,157), (86,95,97))
    # Cool fill keeps purple ash and scorched roots legible between the
    # limited pools of orange bounce lighting beside the spillways.
    GLOBAL = dict(color="227 179 158 255", lightscale="3.45",
                  ambientcolor1="151 132 185 255", ambientcolor2="192 164 190 255",
                  specularcolor="186 140 130 255", specularpower="29")
    SUNLIGHT = (
        ("226 189 169", "184 166 193", "215 188 202", "3.47", "4.35"),
        ("231 202 175", "153 182 199", "189 193 186", "3.39", "4.31"),
        ("252 174 139", "179 153 189", "211 161 159", "3.28", "4.12"),
        ("207 177 212", "168 173 218", "211 183 204", "3.36", "4.16"),
    )

    def __init__(self, stops, terraces):
        lookup = {p.id:p for p in stops}
        self.niches = [[] for _ in terraces]
        for key,dx,dy,model,scale,_ in NICHES:
            p = lookup[key]
            self.niches[p.row].append((p.x+dx,p.y+dy,p.z,68 if "dire" in model else 53))
        for key,side,dx,dy,kind,_ in VERGES:
            p = lookup[key]
            self.niches[p.row].append((p.x+side*dx,p.y+dy,p.z,75 if kind == "arch" else 60))
        super().__init__(stops,terraces)
        self.round_banks()
        self.cut_pockets()

    def cut_pockets(self):
        # Work only in a pin's local rectangle. A future route edit can
        # consume that pocket without undermining a plinth or a trail.
        self.pockets = []
        for key,dx,dy,descent,r,kind in POCKETS:
            p = self.named[key]
            x,y,z = p.x+dx,p.y-dy,p.z-descent
            if self.distance(x,y)<r+77 or z<self.water(y)+42:
                continue
            seats = self.groups[p.row]+self.groups[p.row-1]
            if any(hypot(q.x-x,q.y-y)<q.radius+r+15 for q in seats):
                continue
            if any(hypot(tx-x,ty-y)<tr+r for tx,ty,_,tr in self.niches[p.row]):
                continue
            self.pockets.append((x,y,r,kind))
            for j,u in enumerate(self.ys):
                if abs(u-y)>r+100:
                    continue
                for k,v in enumerate(self.xs):
                    if abs(v-x)>r+100:
                        continue
                    weight = 1-smoothstep(r-6,r+97,hypot(v-x,u-y))
                    if weight <= 0 or any(hypot(q.x-v,q.y-u)<q.radius+51 for q in seats):
                        continue
                    weight *= smoothstep(77,114,self.distance(v,u))
                    idx = j*len(self.xs)+k
                    old,paint,tint = self.samples[idx]
                    self.samples[idx] = (old+(z-old)*weight,paint,tint)

    @lru_cache(maxsize=4096)
    def shore(self, side, y):
        # Cool, accreted lava builds broad low banks beneath the ash grove.
        # A pair of garden terraces project from the abbey on opposite banks.
        # The flow widens below the furnace and pinches at the royal escarpment.
        coast,stream = super().shore(side,y)
        i,t,_,_ = self.section(y)
        u = i+t
        wood = 1-smoothstep(4,6.6,u)
        cloister = smoothstep(5.5,7,u)*(1-smoothstep(10.3,12,u))
        basin = smoothstep(11.9,13.7,u)*(1-smoothstep(16.6,18.3,u))
        court = smoothstep(18.2,20,u)*(1-smoothstep(23.7,25,u))
        terrace = cloister*(.55+.45*cos((u-8.3)*2.1+side))
        dx = wood*(72+37*cos(y/183+side))+terrace*164-40*basin+45*court
        width = max(91,abs(stream-coast)-wood*61-terrace*64+basin*127-court*33)
        coast += side*dx
        return coast,coast+side*width

    def terrain(self):
        sheet = super().terrain()
        gates = (self.rows[6].y+220,self.rows[12].y+180,self.rows[18].y+245)
        lines = []
        joins = []
        for x,y,z in sheet.positions:
            line = y+80*sin(x/314)+32*sin((x+y)/125)+13*cos(x/47)
            lines.append(line)
            near = min(range(3),key=lambda j: abs(line-gates[j]))
            joins.append((near,1-smoothstep(72,203,abs(line-gates[near]))))
        use = bytearray(len(lines))
        for k,edge in enumerate(sheet.f_edge):
            slot = sheet.face_mat_idx[k]%3
            if slot == 1:
                sheet.face_mat_idx[k] = 8
                continue
            nxt = sheet.e_next[edge]
            tri = (sheet.e_vert[edge],sheet.e_vert[nxt],sheet.e_vert[sheet.e_next[nxt]])
            line = sum(lines[v] for v in tri)/3
            district = sum(line>gate for gate in gates)
            cliff = slot==2 or any(joins[v][1]>0 for v in tri)
            sheet.face_mat_idx[k] = district+(4 if cliff else 0)
            for v in tri:
                use[v] |= 2 if cliff else 1
        for k,v in enumerate(sheet.e_vert):
            if sheet.e_face[k]<0:
                continue
            idx = sheet.face_mat_idx[sheet.e_face[k]]
            if idx == 8:
                continue
            if use[v] == 3:
                # The paving and cliff do not share their first or last
                # texture. Finish on the common litter, roots or snow.
                sheet.he_blend0[k] = (.95,.44,0,0)
            seam,f = joins[v]
            if not f:
                continue
            a,b,c,_ = sheet.he_blend0[k]
            sheet.he_blend0[k] = (a*(1-f),b*(1-f),c+(1-c)*f,0)
            tint = sheet.he_tint[k]
            left,right = self.CLIFF_RGB[seam:seam+2]
            own = self.CLIFF_RGB[idx%4]
            sheet.he_tint[k] = tuple(tint[i]*(1-f+f*min(left[i],right[i])/own[i])
                                     for i in range(3))+(tint[3],)
        return sheet

    def round_banks(self):
        # Smooth signed relief relative to the moving sheet. Smoothing
        # absolute Z would leave teeth where the two surfaces change slope.
        n = len(self.xs)
        surface = [self.water(y) for y in self.ys]
        relief = [s[0]-surface[v//n] for v,s in enumerate(self.samples)]
        for j,y in enumerate(self.ys[1:-1],1):
            i = self.section(y)[0]
            nearby = [p for row in self.groups[i:i+2] for p in row if abs(p.y-y)<340]
            for col,x in enumerate(self.xs[1:-1],1):
                v = j*n+col
                h = relief[v]
                if abs(x)>2720 or h < -44 or h > 135:
                    continue
                if any(hypot(p.x-x,p.y-y)<p.radius+85 for p in nearby) or self.distance(x,y)<115:
                    continue
                if any(hypot(tx-x,ty-y)<r+15 for group in self.niches[i:i+2] for tx,ty,_,r in group):
                    continue
                mean = (relief[v-1]+relief[v+1]+relief[v-n]+relief[v+n])*.25
                w = .72*(1-smoothstep(56,135,h))
                z,weights,tint = self.samples[v]
                self.samples[v] = (z+max(-24,min(22,mean-h))*w,weights,tint)

    @lru_cache(maxsize=2048)
    def contour(self, y):
        return [(x+lean*(y-cy), 1/rx, 1-((y-cy)/ry)**2, rise)
                for x,cy,rx,ry,lean,rise in SCARPS if abs(y-cy) < ry]

    @lru_cache(maxsize=2048)
    def channel(self, y):
        i = self.section(y)[0]
        u = i+(y-self.rows[i].y)/(self.rows[i+1].y-self.rows[i].y)
        for channel in FISSURES:
            span = channel.at(u)
            if span is not None:
                return span
        return None

    def sample(self, x, y):
        z, weights, _ = super().sample(x, y)
        i, t, _, _ = self.section(y)
        water = self.water(y)
        wave = sin(x/104+y/237)*cos(y/94-x/237)
        grain = .45*cos(x/39+y/65)+.55*sin(x/87-y/57)
        # Repeated solid landing in the eye of each circuit. The slab joins
        # both banks for a moment, then falls away behind the sentinels.
        station = self.groups[i + int(t >= .5)]
        if len(station) == 1:
            p = station[0]
            w = COURTS[p.id]
            dx = abs(x-p.x)
            dy = abs(y-p.y)
            court = (1-smoothstep(w-22,w+86,dx))*(1-smoothstep(105,178,dy))
            z += (p.z-z)*court

        # Terraced basalt ribs in the outlying ridges. The relief consists
        # of broader broken ledges here than in the natural mountain.
        side = 1 if x >= 0 else -1
        rim = side*(x-self.shore(side,y)[1])
        rough = smoothstep(128,389,rim)*smoothstep(20,162,z-water)
        if rough:
            u = i+t
            grove = 1-smoothstep(4,7,u)
            abbey = smoothstep(5,7,u)*(1-smoothstep(10,12,u))
            crown = smoothstep(17,20,u)*(1-smoothstep(24,26,u))
            z += rough*(39*sin(rim/101+2.7*side+sin(y/184))+21*grain+19*wave)
            # Low rolling woodlands, a pair of collapsed cloister benches,
            # then a second narrow skyline above the approach to the keep.
            z += rough*(grove*(water+164+77*wave-z)*.47 +
                        abbey*(water+248+44*cos(y/201)-z)*.59*(1-smoothstep(402,740,rim)) +
                        crown*(77+142*smoothstep(267,342,rim+69*wave)))
        # The foundry rims expose split basalt columns. Quantise the height
        # of each rib around a local shelf, then soften the face into the
        # common path bed. Protect every landing including its approach.
        if abs(x) < 2010 and self.rows[12].y < y < self.rows[19].y:
            strength = smoothstep(12,13,i+t)*(1-smoothstep(17,19,i+t))
            free = min(hypot(x-p.x,y-p.y)-p.radius for row in self.groups[i:i+2] for p in row)
            if free > 54:
                road = self.distance(x,y)
                face = smoothstep(54,130,free)*smoothstep(80,153,road)
                face *= strength*smoothstep(42,130,z-water)
                step = 86+16*wave
                level = round((z-water)/step)*step
                z += face*(level-(z-water)+24*cos((x+.38*y)/44))
                tier = i+(y-self.rows[i].y)/(self.rows[i+1].y-self.rows[i].y)
                for vein in FEEDERS:
                    z = carve(z,water-21,x,y,vein.at(tier),road,free,grain)
        # A low eroded apron exposes the roots in the ash wood. Above 06A
        # the surviving gardens perch on ledges with a steep drop below.
        if abs(x)<1700 and self.south<y<self.rows[12].y:
            free = min(hypot(x-p.x,y-p.y)-p.radius for row in self.groups[i:i+2] for p in row)
            if free>54:
                exposed = smoothstep(54,136,free)*smoothstep(82,153,self.distance(x,y))
                exposed *= smoothstep(48,142,z-water)
                slope = mesh.clamp01((y-self.rows[i].y)/(self.rows[i+1].y-self.rows[i].y))
                if i<6 and self.rows[i].crossing=="cut":
                    toe = self.terrace(i,x)
                    shoulder = toe+(self.terrace(i+1,x)-toe)*smoothstep(.21,.82,slope+.08*wave)
                    z += .68*exposed*(shoulder+33*wave+21*grain-z)
                elif 6<=i<=11:
                    ledge = .59+.12*wave
                    z += exposed*(122*smoothstep(.22,ledge,slope)
                                  *(1-smoothstep(ledge,.79,slope))+32*grain)
        for group in self.niches[i:i+2]:
            for tx,ty,seat,r in group:
                if abs(x-tx) > r+66 or abs(y-ty) > r+66:
                    continue
                # A cut beyond the half-width of a narrow inter-seat gap
                # must never reach into the neighbouring seat's foundation.
                if any(hypot(x-p.x,y-p.y)<p.radius+48 and p.z != seat for p in station):
                    continue
                z += (seat-z)*(1-smoothstep(r-8,r+66,hypot(x-tx,y-ty)))

        # Carry orange heat into the rock at the waterline. Reserve a
        # cooler strip behind each figure so silhouettes stay readable.
        melt = 1-smoothstep(18,174+39*wave,z-water)
        ash = .95+.03*grain+.02*wave
        u = i+t
        garden = smoothstep(5.8,7,u)*(1-smoothstep(11,12.5,u))
        heat = smoothstep(11.4,13,u)*(1-smoothstep(17.2,19,u))
        court = smoothstep(18,19.5,u)
        base = (1-.15*garden-.12*court-.26*heat, .96-.07*garden-.23*court-.31*heat,
                .95+.05*court-.22*heat)
        tint = tuple(a*ash + melt*(b-a*ash) for a,b in zip(base,(1,.61,.41))) + (.36,)
        # Blown leaves below the crypt, dense moss in the abbey, exposed
        # slabs of rust-red basalt then cold ash in wind shadows at altitude.
        layer = .63+.17*grain+.04*garden-.23*heat
        sand = .43+.26*wave+.07*grain+.09*garden+.09*heat
        if court:
            drift = smoothstep(123,265,z-water)*(.79+.16*wave+.05*grain)
            layer += court*(drift-layer)
            sand += court*(.83-.66*drift-sand)
        return z, (layer,sand,weights[2],0), tint

    def surfaces(self):
        # One connected, nonphysical lava sheet. Map V by actual distance
        # down the spill so texture speed remains coherent on vertical lips.
        xs = [self.xs[0], -2850, *range(-2304,2305,96), 2850, self.xs[-1]]
        ys = [self.ys[0], self.south-540]
        for reach in self.reaches:
            n = ceil((reach.toe-ys[-1])/119)
            start = ys[-1]
            ys.extend(start+(reach.toe-start)*j/n for j in range(1,n+1))
            ys.extend(reach.toe+j*(reach.lip-reach.toe)/5 for j in range(1,6))
        ys.extend((self.north+550,self.ys[-1]))
        points, faces, uvs, colors, heat, normals = [], [], [], [], [], []
        distance = 0
        for j,y in enumerate(ys):
            z = self.water(y)
            i,t,_,_ = self.section(y)
            exposed = smoothstep(11.5,13,i+t)*(1-smoothstep(17,19,i+t))
            cooling = (1-smoothstep(5,7,i+t))*.16 + smoothstep(18,22,i+t)*.12
            if j:
                distance += hypot(y-ys[j-1],z-self.water(ys[j-1]))
            normal = mesh._norm3(0,(self.water(y-8)-self.water(y+8))/16,1)
            for k,x in enumerate(xs):
                v = len(points)
                if j and k:
                    faces.append((v-len(xs)-1, v-len(xs), v, v-1))
                points.append((x,y,z))
                normals.append(normal)
                # The native layers scroll diagonally. Rotate texture space
                # so the visible flow follows the slope towards the ferry.
                uvs.append(((x-distance)/268,(-x-distance)/268))
                swirl = sin(x/126+y/79)*cos(y/151-x/99)
                # The flow cools into dark basalt against the channel walls.
                # Leave amber seams where it is moving fastest at the falls.
                edge = 0
                if abs(x) <= 2304 and 0 < j < len(ys)-1:
                    edge = smoothstep(-21,32,max(self.ground(x+dx,y)-z for dx in (-59,59)))
                crust = .53+.23*swirl + .09*cos(y/63) + .21*edge - .15*(1-normal[2])
                crust += cooling-.135*exposed
                heat.append((.91, mesh.clamp01(crust), .27-.14*swirl-.11*edge+.08*exposed, 0))
                colors.append((.62+.08*exposed,.65+.09*swirl-.10*exposed,.24,.14))
        yield incandescent_surface(points,faces,uvs,colors,heat,normals,"cineris_magma")

        yield from cathedral(self.named, ((x,y,self.ground(x,y),r)
                                         for x,y,r,kind in self.pockets if kind=="vault"))

    def gates(self):
        # The same two processional torches recur at each compulsory gate.
        # The guardians change from the buried, to the clergy, to the court.
        for j,key in enumerate(GATES[:-1]):
            p = self.named[key]
            for side in (-1,1):
                yaw = -90-32*side
                x = p.x + side*(266 if key == "B" else 212)
                yield from brazier(x, p.y-51, p.z-4, .94 if key == "S" else 1.05)
                tx, ty = p.x+side*(331 if key == "B" else 309), p.y+39
                if key == "S":
                    yield prop(STRUCTURE+"gravestone005.vmdl", tx, ty, p.z-8, .97, yaw)
                    yield prop(CANDLES+"1.vmdl", tx-side*21, ty-64, p.z, .83, yaw)
                elif key == "06A":
                    # The sarcophagus lid is 79.7 units above its origin.
                    # Seat the sentinel on that lid on the same axis.
                    yield prop(CRYPT+"tomb_02.vmdl", tx, p.y, p.z-7, .53, -90)
                    yield prop(CRYPT+"statue_01.vmdl", tx, p.y, p.z+34, 1.22, yaw)
                elif key == "12A":
                    yield prop(CRYPT+"pillar_01.vmdl", tx, ty, p.z-25, .30, 0, color="246 199 183")
                    yield prop(STRUCTURE+"dire_statue001.vmdl", tx, ty-105, p.z-8, .52, yaw)
                    yield prop(CANDLES+"1.vmdl", tx+side*37, ty-61, p.z-3, .85, yaw)
                elif key == "18A":
                    yield prop(CRYPT+"pillar_01.vmdl", p.x+side*367, p.y+68, p.z-24, .30, 0,
                               color="246 199 183")
                    yield prop(STRUCTURE+"dire_column001.vmdl", tx, ty-23, p.z-11, .73, yaw)
                    yield prop(CANDLES+"4.vmdl", tx, ty-104, p.z-3, 1.23, yaw)
                else:
                    yield prop(STRUCTURE+"dire_statue002.vmdl", tx, ty, p.z-11, .71, yaw)
            if j in (0,1,3):
                yield effect("world_creature_fx/bats", p.x-443, p.y+90, p.z+98, 21+51*j)

        p = self.named["T"]
        y = p.y + THRONE_OFFSET
        yield prop(CRYPT+"door_01_frame.vmdl", 0, y, p.z-2, 1.02, 0, color="255 198 180")
        yield prop(CRYPT+"door_01.vmdl", 0, y+98, p.z-4, 1, 0, color="123 77 103")
        yield prop(CRYPT+"statue_01.vmdl", 0, y-16, p.z-4, 1.22, -90)
        yield ember_light(0, y+6, p.z+173, 348, 2.7)
        for side in (-1,1):
            yield prop(CRYPT+"pillar_01.vmdl", side*353, y+42, p.z-28, .35, 0)
            yield prop(CRYPT+"wall_high_alcove_01.vmdl", side*473, y+57, p.z-30, .89, -90-29*side)
            # The keep continues through the gap behind the glass. Its
            # corner towers spring from the bank at the rear of the court.
            for dx,dy,angle in ((606,93,26),(780,194,41)):
                x,ty = side*dx,y+dy
                z = min(self.ground(x,ty),p.z)
                yield prop(CAVERN+"structures/wall_fortress_str_01.vmdl", x,ty,z-116,.92,
                           side*angle,color="164 127 151")
            yield prop(CAVERN+"structures/wall_fortress_column_str_01.vmdl",
                       side*704,y+126,p.z-184,.49,side*33,color="208 168 183")
            yield prop(STRUCTURE+"dire_statue001.vmdl", side*283, y-133, p.z-6, .75, -90-32*side)
            yield prop(CRYPT+"statue_01.vmdl", side*313, p.y+124, p.z-5, .99, -90-27*side)
            yield prop(CANDLES+"4.vmdl", side*271, p.y+72, p.z-4, .94, 54*side)
            yield from brazier(side*198, p.y+51, p.z, 1.04)
            yield prop(CANDLES+"1.vmdl", side*142, y-80, p.z, 1, -90)
            yield effect("world_environmental_fx/candle_flame_a_medium", side*151, y-74, p.z+38)
            for dx,dy,size in ((435,-24,.64), (502,69,.78), (529,180,.85), (656,240,1.04)):
                x, ty = side*dx, p.y+dy
                yield from self.tree(x,ty,size,32*side+dy)

    def tree(self, x, y, size, yaw, *, dire=False):
        z = self.ground(x,y)
        if self.rows[6].y+150 < y < self.rows[12].y:
            # The sheltered cloister is the one live stand on this slope.
            yield prop("models/props_tree/tree_pinestatic_02.vmdl",x,y,z-15,size,yaw,
                       color="146 181 147")
        elif dire:
            # The packaged Dire model's body zero is deliberately empty.
            yield mesh.make_entity_spec("prop_dynamic_clientside", (x,y,z-15), {
                "model": "models/props_tree/dire_tree007.vmdl", "solid": "0", "CreateNavObstacle": "0",
                "AnimateOnServer": "0", "body": "1", "setbodygroup": "1",
                "bodygroups": "{\n\tdefault = 1\n}", "rendercolor": "216 85 107",
            }, angles=(0,yaw,0), scales=(size,)*3)
        else:
            yield prop("models/props_tree/tree_dead_01.vmdl", x,y,z-18,size,yaw, color="224 174 186")
        yield mesh.make_entity_spec("ent_fow_blocker_node", (x,y,z+74), {})

    def districts(self, room):
        # Windblown leaves stop at the two sarcophagi. The warm shrubs
        # collect around exposed roots and along the cemetery rail.
        for key,dx,dy in (
            ("S",-235,-126),("S",253,-130),("S",58,-246),("01A",-204,61),
            ("01A",210,-83),("01C",-227,-38),("01C",227,80),("02A",-222,87),
            ("02B",180,-114),("02D",245,-68),("03A",-221,-81),("03B",-190,97),
            ("03C",187,-118),("04A",-244,-12),("04C",214,91),("05A",-262,-89),
            ("05B",229,78),("06A",-250,-103),("06A",250,-103),
        ):
            p = self.named[key]
            x,y = p.x+dx,p.y+dy
            if room(x,y,38,level=31):
                yield prop(BRACKEN,x,y,self.ground(x,y)-7,.49+.10*sin(dx),dy,
                           color="242 161 98",shadow=False)

        # The wild side of each wall alternates with the bend in the apse.
        # TI10's trailing ivy has its pivot at the upper, northern end.
        for key,side in (
            ("07A",-1),("07B",1),("08A",-1),("08B",1),("08D",1),("09A",-1),
            ("09B",1),("09D",-1),("09E",1),("10A",-1),("10C",1),("10D",1),
            ("11A",-1),("11B",-1),("11C",1),
        ):
            p = self.named[key]
            x,y = p.x+side*184,p.y-96
            if room(x,y,37,level=46):
                z = self.ground(x,y)
                yield prop(IVY,x,y,z+2,.53,-side*24,color="145 194 117",shadow=False)
                yield prop(UNDERGROWTH,x,y,z-7,.68,p.x,color="188 226 137",shadow=False)
            x,y = p.x+side*236,p.y+92
            if room(x,y,44,level=68):
                z = self.ground(x,y)
                yield prop(STRUCTURE+"bad_column001_broken001.vmdl",x,y,z-24,.61,side*52,
                           color="213 195 154")
                yield prop(UNDERGROWTH,x-side*18,y-23,z-8,.64,42,color="173 204 128",shadow=False)

        # A few long blades of fractured obsidian point up through the
        # crust. The adjacent sulphur chimneys in the feeder vents are
        # shorter. Their silhouettes change with the width of the river.
        for i,side,dy,size in ((14,-1,335,.41),(15,1,-17,.75),(15,-1,94,.49),
                               (16,-1,-64,.88),(16,1,125,.65),(17,-1,42,.79)):
            y = self.rows[i].y+dy
            section = self.channel(y)
            if section is None:
                raise ValueError(f"Basalt spire at {y} lies outside the surveyed rift")
            center,width = section
            x = center+side*.61*width
            if self.distance(x,y)>160:
                yield prop(OBSIDIAN+str(1+i%3)+".vmdl",x,y,self.water(y)+36,size,side*11,
                           color="213 114 99")
                yield prop(CAVERN+"stalagmites/stalagmite_mini_cavern_01.vmdl",
                           x-side*58,y-36,self.water(y)-18,size*.67,-dy,color="241 156 78")
        for i,dy,vent in ((13,15,0),(13,378,0),(14,241,1),(14,581,2)):
            y = self.rows[i].y+dy
            x,_ = FEEDERS[vent].at(i+dy/(self.rows[i+1].y-self.rows[i].y))
            if self.distance(x,y)>137:
                yield prop(CAVERN+"stalagmites/stalagmite_cavern_03.vmdl",
                           x,y,self.water(y)-28,.62,dy,color="225 146 91")

        # Violet ash banks at the feet of the upper court walls. A pair
        # of shorter drifts brings the cold side into the final dais.
        for key,side in (
            ("19A",-1),("19B",1),("20A",-1),("20B",1),("20C",1),
            ("21A",-1),("21B",1),("21C",-1),("21E",1),("22A",-1),("22C",-1),
            ("22D",1),("23A",-1),("23B",1),("23C",-1),("23D",1),("24A",-1),
            ("24B",1),("T",-1),("T",1),
        ):
            p = self.named[key]
            x,y = p.x+side*(371 if key=="T" else 212),p.y-84
            if room(x,y,41,level=49):
                yield prop(DRIFT,x,y,self.ground(x,y)-9,.56,89*side,color="175 137 171",shadow=False)

    def scenery(self):
        yield from self.gates()
        occupied = [(x,y,r) for x,y,r,_ in self.pockets]
        for x,y,r,kind in self.pockets:
            z = self.ground(x,y)
            yaw = (x+y)%360
            if kind=="thorn":
                yield prop(THORN_TREE,x,y,z-15,r/97,yaw,color="220 111 92")
                yield prop(BRACKEN,x+16,y-13,z-11,.56,yaw,color="246 141 98",shadow=False)
            elif kind=="urn":
                yield prop(STYGIAN+"carnival_lanterns/carnival_urn.vmdl",
                           x,y,z-7,r/74,-90,color="220 167 122")
                yield prop(STYGIAN+"carnival_candleholder/carnival_candleholder.vmdl",
                           x-16,y-r*.71,z-5,.74,-16,color="249 213 164",shadow=False)
            elif kind=="abbey":
                yield prop(JUNGLE+"temple/temple_column_01.vmdl",x,y,z-17,.94,yaw,
                           color="206 201 165")
                yield prop(JUNGLE+"temple/temple_rubble_05.vmdl",x-3,y-21,z-9,.65,yaw,
                           color="194 175 152")
                yield prop(JUNGLE+"bushes/bush_jungle_00.vmdl",x+29,y+15,z-8,.61,yaw,
                           color="198 193 120",shadow=False)
            elif kind=="root":
                # The pivot is near the top of a hanging root system.
                # The mesh descends 320 units in its local frame.
                yield prop(JUNGLE+"roots/roots_bottom_01b.vmdl",x-29,y-19,z-4,.44,0,
                           color="210 161 143")
                yield prop(JUNGLE+"bushes/bush_jungle_01.vmdl",x,y,z-7,.58,yaw,
                           color="171 190 139",shadow=False)
                yield prop(UNDERGROWTH,x-18,y+13,z-7,.64,-yaw,color="213 173 119",shadow=False)

        def room(x,y,r,*,level=0):
            if self.distance(x,y) < r+64:
                return False
            if any(abs(y-p.y)<p.radius+r and hypot(x-p.x,y-p.y)<p.radius+r for p in self.stops):
                return False
            if any(abs(y-ty)<r+radius and hypot(x-tx,y-ty)<r+radius for tx,ty,radius in occupied):
                return False
            if self.ground(x,y) <= self.water(y)+24:
                return False
            if level:
                z = self.ground(x,y)
                if any(abs(self.ground(x+u,y+v)-z) > level for u,v in ((r,0),(-r,0),(0,r),(0,-r))):
                    return False
            occupied.append((x,y,r))
            return True

        # Broken stands below the old cemetery walls. Short trunks in the
        # interior are separated from both path entrances and encounter rims.
        for key,dx,dy,size in (
            ("S",-290,-176,.65), ("S",-361,-93,.49), ("S",302,-159,.70), ("S",375,-96,.43),
            ("01A",-254,129,.68), ("01A",238,71,.45), ("01C",-226,77,.46), ("01C",280,132,.72),
            ("02A",266,29,.46), ("02B",-239,94,.42), ("02C",243,86,.49),
            ("02D",275,-79,.61), ("03A",-219,-74,.59), ("03B",-245,44,.53),
            ("03C",257,-62,.43), ("03D",253,104,.58), ("04A",-257,-66,.64),
            ("04C",248,89,.63), ("05A",-262,-89,.60), ("05B",232,103,.51),
        ):
            p = self.named[key]
            x,y = p.x+dx,p.y+dy
            if room(x,y,57,level=91):
                yield from self.tree(x,y,size,(dx+2*dy)%360,dire=key in ("01A","03B","05A"))
                yield prop(BRACKEN,x,y,self.ground(x,y)-9,size,dy,
                           color="219 127 89",shadow=False)

        # Place the low inner edge first. A few matching, higher silhouettes
        # repeat on the far bank behind it. The middle crater stays barren.
        for key,side,dx,dy,kind,yaw in VERGES:
            p = self.named[key]
            x,y = p.x+side*dx, p.y+dy
            if not room(x,y,66 if kind=="arch" else 48):
                continue
            z = self.ground(x,y)
            if kind == "trunk":
                yield from self.tree(x,y,.60+.08*sin(yaw),yaw,dire=key in ("01A","04A","05B","08D","20A"))
            elif kind == "rail":
                yield prop(STRUCTURE+"graveyard_fence003.vmdl",x,y,z-15,.82,yaw,color="228 197 181")
                yield prop(CRYPT+"bones_04.vmdl",x-side*32,y-17,z-3,.65,yaw,shadow=False)
            elif kind == "arch":
                yield prop(CRYPT+"wall_high_alcove_01.vmdl",x,y,z-36,.60,yaw,color="218 168 175")
                yield prop(CRYPT+"pillar_01.vmdl",x+side*7,y-59,z-42,.23,yaw,color="241 200 191")
                if p.region==2:
                    yield prop(IVY,x,y,z+185,.55,-side*77,color="179 203 139",shadow=False)
                    yield prop(UNDERGROWTH,x-side*42,y-22,z-9,.74,yaw,
                               color="164 216 122",shadow=False)
            else:
                yield prop(CRYPT+"pillar_01.vmdl",x,y,z-36,.29,yaw,color="231 188 175")
                yield prop(CRYPT+"bones_01.vmdl",x-side*42,y-41,z-5,.50,yaw,shadow=False)

        # Pairs of cenotaphs, ransacked coffins, interior candelabra and
        # surviving sentinels. Signed offset always references a named seat.
        for key,dx,dy,model,scale,yaw in NICHES:
            p = self.named[key]
            x,y = p.x+dx,p.y+dy
            r = 51 if "coffin" in model or "dire" in model else 28
            if room(x,y,r,level=34):
                yield prop(STRUCTURE+model+".vmdl", x,y,self.ground(x,y)-7,scale,yaw,
                           color="243 198 191" if p.region == 1 else "242 192 179")

        # Ravens perch at the tombs and at the rear of the chapels.
        for key,dx,dy,yaw in (("01B",-194,-30,37), ("02A",-193,-11,-4),
                              ("04C",191,-39,-153), ("07A",188,21,-31),
                              ("10D",-186,-38,-174), ("20A",191,-22,-71)):
            p = self.named[key]
            x,y = p.x+dx,p.y+dy
            if room(x,y,23,level=14):
                yield animate(RAVEN, "idle1", x,y,self.ground(x,y)+1,.87,yaw)

        # Sparse candle islands at individual crossing heads. Each flame
        # is local to one shoulder instead of following a moving actor.
        for key,dx in (("02A",199), ("02D",-199), ("08B",-185), ("08C",185),
                       ("11B",-190), ("11B",190), ("15B",-192), ("15E",192),
                       ("19A",194), ("19B",-194), ("22B",-194), ("22C",194)):
            p = self.named[key]
            x,y = p.x+dx,p.y-16
            if room(x,y,29,level=12):
                z = self.ground(x,y)
                yield prop(CANDLES+"1.vmdl", x,y,z-2,.98,0,shadow=False)
                yield effect("world_environmental_fx/candle_flame_a_medium", x+9,y,z+39)

        yield from self.districts(room)

        # Native soot-black trees, ash and buttresses on both outer profiles.
        # The foundry has no unburnt stands on its central slopes.
        for i,p in enumerate(self.rows):
            if p.kind == "T":
                continue
            for side in (-1,1):
                k = 2*i+(side>0)
                edge = self.groups[i][0 if side<0 else -1]
                yaw = (77*i+41*side)%360
                for j,dy in enumerate((-181,30,198)):
                    y = p.y+dy+31*cos(3*k+j)
                    stream = self.shore(side,y)[1]
                    x = stream + side*(183 + 62*sin(k+j))
                    if 13<=i<=17:
                        if j==1:
                            yield prop(CAVERN+"stalagmites/stalagmite_cavern_01.vmdl",
                                       x,y,self.water(y)-71,.78+.23*cos(yaw),yaw,color="203 122 95")
                        else:
                            yield prop(OBSIDIAN+str(1+(i+j)%3)+".vmdl",x,y,self.water(y)+89,
                                       1.12+.20*cos(yaw+j),side*15,color="214 136 120")
                    elif 7<=i<=11 and j==1:
                        yield prop(JUNGLE+"temple/temple_str_half_01.vmdl",x,y,self.water(y)+108,
                                   1.22,yaw,color="200 179 143")
                    elif i<=5:
                        yield prop(STYGIAN+"carnival_dire_rocks/carnival_dire_rock4.vmdl",
                                   x,y,self.water(y)-42,1.10+.26*cos(yaw+j),yaw+86*j,color="212 165 159")
                    elif i>=19 and j==1:
                        yield prop(CAVERN+"structures/wall_fortress_str_01.vmdl",
                                   x,y,self.water(y)-78,1.16,side*86,color="187 142 175")
                    else:
                        yield prop(ROCK+("1" if j!=1 else "2")+".vmdl", x,y,self.water(y)-39,
                                   1.29+.21*cos(yaw+j),yaw+86*j,color="188 144 162")
                if i in (0, 3, 5, 7, 9, 12, 14, 15, 17, 18, 20, 23, 24) and side == (-1 if i%2 else 1):
                    reach = self.reaches[i]
                    x = self.shore(side,reach.toe)[1]
                    yield ember_light(x-side*101,reach.toe,reach.lower+113,433,2.13)
                    if i in (3,9,14,17,23):
                        yield effect("dire_fx/dire_lava_gloops_10sec",x,reach.toe-43,reach.lower+8)
                for j,(reach,dy) in enumerate(((321,-174),(356,132),(703,-16),(820,224),(952,-235))):
                    y = p.y+dy+42*cos(yaw-j)
                    x = self.shore(side,y)[1]+side*(reach+59*sin(k*2+j))
                    z = self.ground(x,y)
                    if p.region == 3 or (j+k)%5 == 0:
                        yield prop(ROCK+"1.vmdl", x,y,z-81,1.72+.42*sin(k+j),yaw,color="194 115 131")
                    elif room(x,y,47,level=88):
                        size = .75+.13*cos(yaw-j)
                        yield from self.tree(x,y,size,yaw+49*j,dire=j==0 and k%3==0)
                        if i <= 5 and j<3:
                            yield prop(BRACKEN,x,y,z-11,.88,yaw,color="227 134 107",shadow=False)
                        elif 7<=i<=11 and j<3:
                            yield prop(UNDERGROWTH,x,y,z-11,1.28,yaw,color="151 184 125",shadow=False)
                if len(self.groups[i]) == 1:
                    continue
                x = edge.x+side*263
                y = edge.y-99
                if p.region in (1,2) and room(x,y,82,level=68):
                    yield from self.tree(x,y,.62+.08*sin(k),yaw,dire=k%4==0)
                if p.region == 3:
                    y = edge.y+41
                    if room(x,y,74,level=71):
                        yield prop(ROCK+"1.vmdl",x,y,self.ground(x,y)-37,.96,yaw,color="195 103 91")
                for j in range(2):
                    tx,ty = edge.x+side*(217+72*j), edge.y+103-j*124
                    if room(tx,ty,43,level=41):
                        yield prop(THORNS+str(2+(k+j)%3)+".vmdl",tx,ty,self.ground(tx,ty)-19,
                                   .40+.10*sin(k+j),yaw+j*80,color="243 119 117")
                if p.region in (2,4):
                    # Broken arcade outside the lava, offset from each fork.
                    y = p.y-33
                    x = self.shore(side,y)[1]+side*348
                    z = self.ground(x,y)
                    if room(x,y,81,level=94):
                        yield prop(CRYPT+"wall_high_alcove_01.vmdl", x,y,z-48,.89,
                                   180 if side>0 else 0,color="236 170 178")
                        if p.region==2:
                            yield prop(IVY,x,y,z+274,.71,-side*84,color="176 188 131",shadow=False)
                        yield prop(CRYPT+"pillar_01.vmdl",x+side*46,y+126,
                                   min(z,self.ground(x+side*46,y+126))-69,.45,0,color="224 167 178")

            # Native basalt outcrops and lamp niches separate the paths.
            if p.crossing == "cut":
                y = sum(flight(p,self.rows[i+1]))*.5
                cuts = sorted(center_x(a,self.stops[j],y) for a in self.groups[i] for j in a.to)
                for j,(lo,hi) in enumerate(zip(cuts,cuts[1:])):
                    x = (lo+hi)*.5
                    ch = self.channel(y)
                    if hi-lo<253 or ch and abs(x-ch[0])<ch[1]+72:
                        continue
                    size = min((hi-lo-167)/260,1.34)
                    if p.region==3:
                        # Anchor a volcanic plug into each uncrossed buttress,
                        # with its narrow side toward the climb.
                        if self.distance(x,y)>147 and room(x,y,68):
                            z = self.ground(x,y)
                            yield prop(OBSIDIAN+str(1+(i+j)%3)+".vmdl",x,y,z-23,
                                       min(.81,size),13*sin(x),color="183 121 116")
                    elif p.region in (2,4) and hi-lo>340:
                        x0,y0 = x,y-71
                        if room(x0,y0,58):
                            z = min(self.ground(x0,y0),self.terrace(i,x0))
                            yield prop(CRYPT+"statue_01.vmdl",x0,y0,z,.92,-90,color="226 183 169")
                    elif room(x,y-48,67*size):
                        z = min(self.ground(x,y-48),self.terrace(i,x))
                        yield prop(ROCK+"1.vmdl",x,y-48,z-32,size,114+38*j,color="230 181 168")
                        if p.region == 1:
                            yield prop(THORNS+"3.vmdl",x-18,y-72,z-16,size*.37,60,color="243 108 123")
