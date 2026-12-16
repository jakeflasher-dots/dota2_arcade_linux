"""Client-side vegetation, river washes and native seasonal wildlife."""
from math import atan2, cos, degrees, hypot, sin

from arcade_linux.mapgen import home_sanctuary_vmap as mesh
from stonework import center_x, flight
from watershed import inner_falls

JOURNEY = "maps/journey_assets/props/"
PINE = JOURNEY + "trees/journey_armandpine/journey_armandpine_01.vmdl"
MAPLE = JOURNEY + "trees/journey_maple/journey_maple02.vmdl"
CRANE = "maps/journey_assets/characters/journey_crane/crane.vmdl"
WILD = "models/props_wildlife/"
THRONE = "models/events/crownfall/survivors/imperia_throne/imperia_throne.vmdl"
THRONE_OFFSET, THRONE_SCALE = 434, 0.51
MOSS_ROCK = "models/heroes/dawnbreaker/debut/models/rocks/rock_forest/rocks_forest_01.vmdl"
WINTER = "models/props_winter/"
PALACE = "models/events/crownfall/survivors/architecture/palace/"
MIST = "maps/ti10_assets/model_fx/vapor_ti10_01.vmdl"


def prop(model, x, y, z, size, yaw, *, color="255 255 255", shadow=True):
    return mesh.make_entity_spec("prop_static", (x, y, z), {
        "model": model, "solid": "0", "CreateNavObstacle": "0", "disableshadows": str(int(not shadow)),
        "rendercolor": color, "fademindist": "-1", "fademaxdist": "0",
    }, angles=(0, yaw, 0), scales=(size,) * 3)


def tree(x, y, z, scale, yaw, maple=False, fir=None, snow=False):
    if fir and not snow:
        # Static pines can be batched together by the map compiler.
        yield prop(f"models/props_tree/tree_pinestatic_{fir}.vmdl", x, y, z-12, scale, yaw,
                   color=("184 217 217" if int(yaw) % 3 else "167 206 223") if fir == "02" else "196 222 194")
        yield mesh.make_entity_spec("ent_fow_blocker_node", (x, y, z+64), {})
        return
    # Journey trees and the winter pines have an empty default bodygroup zero.
    model = MAPLE if maple else PINE
    if snow:
        model = f"models/props_tree/tree_pine_0{2 if fir == '02' else 1}_heavysnow.vmdl"
    yield mesh.make_entity_spec("prop_dynamic_clientside", (x, y, z-10), {
        "model": model, "solid": "0", "CreateNavObstacle": "0", "AnimateOnServer": "0",
        "body": "1", "setbodygroup": "1", "bodygroups": "{\n\tdefault = 1\n}",
        "rendercolor": "222 240 255" if snow else "197 133 81" if maple else "144 195 166",
    }, angles=(0, yaw, 0), scales=(scale,) * 3)
    yield mesh.make_entity_spec("ent_fow_blocker_node", (x, y, z+64), {})


def animate(model, clip, x, y, z, scale, yaw, *, wildlife=True):
    actor = mesh._declarative_prop_to_entity_spec(0, 0, mesh._prop_dict(
        model, x, y, z, classname="ambient_creatures" if wildlife else "prop_dynamic_clientside",
        yaw=yaw, scale=scale, anim=clip, solid="0", disable_shadows="1"))
    actor.properties.update(AnimateOnServer="0", CreateNavObstacle="0", randomizecycle="1")
    return actor


def effect(name, x, y, z, yaw=0):
    kv = {"effect_name": f"particles/{name}.vpcf", "start_active": "1", "snapshot_file": ""}
    return mesh.make_entity_spec("info_particle_system", (x, y, z), kv, angles=(0, yaw, 0))


def bank(island, side, y):
    """Trace inward from the stream to the first real shore, including coves."""
    surface = island.water(y)
    x = island.shore(side, y)[1]
    for _ in range(13):
        if island.ground(x-side*42, y) >= surface:
            land = x-side*42
            for _ in range(6):
                mid = (land+x)/2
                if island.ground(mid, y) >= surface:
                    land = mid
                else:
                    x = mid
            return x
        x -= side*42
    return None


def crag(x, y, z, width, height, yaw, seed, snow):
    """Keep the original proportions. Bury the base and let the terrain carry the rise."""
    variant = 1 if width > 342 else 2
    suffix = "_snow" if snow else ""
    if not snow and (seed % 3 or width > 245):
        # A broad shoulder and a second mossy lip. These rocks pivot in
        # their interior, unlike cliff_wall, whose pivot is at the toe.
        kind = 1 if variant == 2 else (4 if seed%2 else 5)
        model = MOSS_ROCK.replace("01.vmdl", f"0{kind}.vmdl")
        scale = width/{1: 330, 4: 432, 5: 510}[kind]
        rock = prop(model, x, y, z+min(height*0.47, scale*119), scale, yaw, color="179 194 188")
        rock.angles = (16*cos(seed), yaw+23*sin(seed), 14*sin(seed*3))
        return rock
    model = f"models/props_nature/cliff_wall00{variant}{suffix}.vmdl"
    scale = min(width/(452 if variant == 1 else 340), height/293)
    tint = "108 126 148" if snow else "98 108 90"
    rock = prop(model, x, y, z, scale, yaw, color=tint)
    rock.angles = (9*cos(seed), yaw+17*sin(seed), 10*sin(seed*3))
    return rock


def shards(x, y, z, size, yaw):
    """Broken ice clusters at the water's edge and on exposed rock."""
    rock = prop("models/props_structures/crystal001_refract.vmdl", x, y, z-30*size,
                size, yaw, color="81 151 184")
    rock.angles = (13*cos(x), yaw, 8*sin(y))
    yield rock


def brazier(x, y, z, scale, blue=False):
    yield prop(PALACE+"cf_palace_brazier.vmdl", x, y, z-3, scale, -90)
    yield effect("world_environmental_fx/"+("bluelamp_flame_torch" if blue else "fire_torch"),
                 x, y, z+139*scale)
    yield mesh.make_entity_spec("env_deferred_light_client_only", (x, y, z+105*scale), {
        "lightcolor": "74 200 255 255" if blue else "255 121 34 255", "radius": "246",
        "intensity": "1.9", "falloff": "1.0"})


def cascade(island, p, side, sector):
    """Tiered headrace, sheet, foam and a focus of spray below the larger drops."""
    if p.kind == "T":
        return
    reach = island.reaches[p.row]
    height = reach.upper-reach.lower
    if height < 30:
        return
    lip, toe = reach.lip, reach.toe
    x = island.shore(side, (lip+toe)/2)[1]
    snow = island.icy(lip)
    size = 0.76+0.19*sin(sector*7)
    if height > 205 and sector % 4 != 2:
        yield effect("world_environmental_fx/map_riverflow_waterfall_splash_medium", x, toe-31, reach.lower+3, -90)
        yield prop(MIST, x, toe-61, reach.lower+14, 0.77, 97*sector, color="158 187 210", shadow=False)
    yield prop("models/effects/waterfall_splash_small_00.vmdl", x, toe-10, reach.lower+1.5,
               size, -90, shadow=False)
    # A rock shoulder constricts the flow into a throat. The other bank
    # breaks up into smaller, partly submerged stones.
    for sign in (-1, 1):
        tx = x+sign*(147*size+67)
        if island.distance(tx, toe) < 200 or p.kind == "S" and sign != side:
            continue
        width = 198+68*cos(sector+sign)
        yield crag(tx, toe+28, reach.lower-55, width, height+67+45*sin(sector+sign),
                   0 if sign > 0 else 180, sector+sign, snow)
        if snow and sign == side and sector % 3:
            yield from shards(tx, toe-52, reach.lower-20, 0.60, 0 if side > 0 else 180)


def riverside(island, p, side, sector, yaw):
    yield from cascade(island, p, side, sector)
    y = p.y + 52*sin(yaw)
    surface = island.water(y)
    bx = bank(island, side, y)
    snow = p.region == 4
    if bx is not None:
        a, b = bank(island, side, y-54), bank(island, side, y+54)
        slope = (b-a)/108 if a is not None and b is not None else 0
        normal = degrees(atan2(-side*slope, side))
        if abs(slope) < 1:
            yield prop(f"models/effects/water_edges_0{sector%4}.vmdl", bx+side*22, y, surface+1,
                       0.76, normal, color="173 202 203", shadow=False)
        for j in range(4):
            ry = y+36*sin(j*4+sector)
            rx = bx+side*(36+j*26)
            model = "river_rocks" if j < 2 else "campfire_rocks"
            yield prop(f"models/props_nature/{model}00{(j+sector)%3+1}.vmdl", rx, ry,
                       island.ground(rx, ry)-8, 1.13-0.15*j, yaw+j*57, color="96 103 86")
        if sector % 3 == 1:
            yield prop("models/effects/southriver_ramp_water_01.vmdl", bx+side*104, y-32, surface+2,
                       0.56, -90, color="139 188 214", shadow=False)
        if not snow:
            for j in range(1+(sector%4 == 2)):
                ry = y - 70 - j*38
                rx = bank(island, side, ry)
                if rx is not None:
                    rx += side*12
                    yield prop("models/props_nature/cattails001.vmdl", rx, ry, island.ground(rx, ry)-6,
                               0.46+0.12*cos(sector+j), yaw+j*73, color="199 226 185", shadow=False)

    if p.kind == "T":
        return
    if snow or p.region == 2 and sector % 4 < 2:
        sy = p.y-102
        yield prop(MIST, island.shore(side, sy)[1]-side*70, sy, island.water(sy)+11,
                   1.2, yaw, color="158 185 214", shadow=False)
    if p.region == 1 or p.region == 3 and sector%3 == 0:
        sy = p.y-39
        sx = island.shore(side, sy)[1]
        z = island.water(sy)
        if sector in (1,4,7,10):
            yield prop("maps/ti10_assets/lilypads/lilypads_ti10_02.vmdl",sx,sy,z+1,.78,yaw,shadow=False)
        else:
            yield animate(JOURNEY+"foliage/lily_pads_journey_001.vmdl", "float1",
                          sx, sy, z-1, 0.69, yaw, wildlife=False)
        yield prop(JOURNEY+"foliage/lotus_flower_journey_001.vmdl", sx, sy, z, 0.58, yaw,
                   color="236 186 172", shadow=False)
        yield effect("world_creature_fx/dragonflies_group", sx, sy, z+22)
    if not snow and sector % 6 == 2:
        yield animate(WILD+"wildlife_fish005.vmdl", "wildlife_fish005_idle",
                      island.shore(side, p.y)[1], p.y, island.water(p.y)-10, 0.51, 90)


def summit(island):
    """A glacial amphitheatre with two springs pouring into the valley."""
    p = island.rows[-1]
    y = p.y + THRONE_OFFSET
    # Native base extends 523 south, 594 north and 579 either side. Its bottom is at +2.46.
    if THRONE_OFFSET-523*THRONE_SCALE <= p.radius:
        raise ValueError("the throne steps must stay clear of the last landing")
    for x in (-579, 579):
        for dy in (-523, 594):
            if abs(island.ground(x*THRONE_SCALE, y+dy*THRONE_SCALE) - p.z) > 0.1:
                raise ValueError("the throne needs a level court under its foundation")
    yield prop(THRONE, p.x, y, p.z-2, THRONE_SCALE, 0)
    yield effect("world_environmental_fx/bluefire_torch_glow", 0, y-18, p.z+157)
    for side in (-1, 1):
        yaw = 0 if side > 0 else 180
        yield from brazier(side*218, p.y+44, p.z, 0.83)
        yield from brazier(side*252, y-162, p.z, 0.72, True)
        for j, (dx, dy, width, height) in enumerate(((489, 394, 389, 404), (670, 264, 357, 340),
                                                   (426, 621, 338, 505), (745, 460, 466, 580))):
            tx, ty = side*dx, p.y+dy
            yield crag(tx, ty, p.z-103, width, height, yaw-26*side, j+side, True)
            if j in (0, 2):
                yield from shards(tx-17*side, ty-80, p.z+52, 1.34+0.22*cos(j+side), yaw)
        for j, (dx, dy) in enumerate(((397, 79), (574, -5), (514, 136), (662, 64))):
            tx, ty = side*dx, p.y+dy
            yield from tree(tx, ty, island.ground(tx, ty), 0.69+0.18*sin(j*5+side), side*dy, fir="02", snow=True)
        yield prop(WINTER+"snowdrift_004.vmdl", side*454, p.y+121, p.z-15, 0.84, yaw)
        yield from shards(side*353, p.y+137, p.z-8, 0.88, yaw)
        # Carry the natural cliff profile all the way up to the terrace rim.
        tx, ty = side*353, p.y-74
        tz = island.ground(tx, ty)
        yield from tree(tx+side*35, ty+19, tz-8, 0.51, 35*side, snow=True)
        yield from tree(side*528, p.y+527, p.z+50, 1.03, side*57, fir="02", snow=True)
        yield from tree(side*334, p.y+642, p.z-4, 0.85, side*93, fir="02", snow=True)
        fx, fy = island.falls[side]
        water = island.water(fy)
        # A top-anchored sheet falls from the notch into the pool. The sprite
        # and mist are confined to its base, clear of the summit and the route.
        sheet = prop("models/effects/waterfall_cave_02.vmdl", fx, fy+148, water+328, 1, -90, shadow=False)
        sheet.scales = (1.3, 1.7, 1.14)
        yield sheet
        yield prop("models/effects/waterfall_contact_radial_01.vmdl", fx, fy-18, water, 0.70, -90, shadow=False)
        yield effect("world_environmental_fx/map_riverflow_waterfall_splash_medium", fx, fy, water+3, -90)
        yield effect("world_environmental_fx/map_riverflow_waterfall_splash_mist_small", fx, fy-80, water+8)
        for j, dx in enumerate((-226, -113, 115, 257)):
            tx, ty = fx+dx, fy+267+62*sin(j*3+side)
            yield from tree(tx, ty, island.ground(tx, ty), 0.58+0.08*j, j*137, fir="02", snow=True)


def landmarks(island, reserve):
    """Place landmarks against named turns, with their own space before forest dressing."""
    def place(key, dx, dy, radius):
        p = island.named[key]
        x, y = p.x+dx, p.y+dy
        z = island.ground(x, y)
        if z < island.water(y)+24 or abs(z-p.z) > 24 or not reserve(x, y, radius):
            raise ValueError(f"{key} needs a dry {radius}-unit perch at {dx},{dy}, height error {z-p.z:.1f}, road {island.distance(x,y):.1f}")
        return x, y, z

    # Stone carp watch over the first wet crossing, facing into the grove.
    for key, side in (("02A",-1), ("02D",1), ("04A",-1), ("05D",1)):
        x, y, z = place(key, side*208, 8, 48)
        yield prop("models/props_structures/good_column_fishstatue001.vmdl",
                   x, y, z-6, 0.53, -90-52*side, color="175 197 184")
        yield prop(JOURNEY+"foliage/plant_journey_002.vmdl", x, y-47, z-4,
                   0.58, side*31, color="161 188 130", shadow=False)

    # Inset marker lamps on the inside of a turn. Low bases extend into the cliff.
    for key, side in (("05B",-1), ("05B",1), ("06C",-1), ("07D",1),
                      ("08B",1), ("08C",-1), ("11D",1), ("13A",-1), ("14A",-1),
                      ("15B",-1), ("15B",1), ("16C",-1), ("17D",1)):
        x, y, z = place(key, side*181, -27, 31)
        yield prop(JOURNEY+"ramps/endcap_jrny_radiant_lamp_1.vmdl", x, y, z-5, 0.88, -90)
        yield effect("world_environmental_fx/lamp_fire_glow", x, y, z+70)

    # At the saddle the two bells straddle the central lookout. One larger
    # bell overlooks the maple spring. The last stands by the eastern ford.
    for key, side, model, scale in (("12B",-1,1,0.65), ("12B",1,1,0.65),
                                    ("14D",-1,2,0.58), ("18E",1,1,0.73)):
        x, y, z = place(key, side*214, 8, 58)
        yield prop(JOURNEY+f"bells/bell_journey_0{model}.vmdl", x, y, z-8, scale, -90)
        # The four bell gardens trace the turning season. Keep the low
        # blossoms on the downhill side, leaving the view through the frame.
        petals = {"12B": "235 218 162", "14D": "245 163 89", "18E": "209 222 243"}
        for dx, dy, size in ((-21,-52,.44), (15,-62,.58), (53,-35,.34)):
            tx, ty = x + side*dx, y+dy
            ground = island.ground(tx,ty)
            if abs(ground-z) < 14:
                yield prop(JOURNEY+"foliage/flowers_journey_00.vmdl", tx, ty, ground-4,
                           size, dx*7, color=petals[key], shadow=False)

    # On the long, exposed west spur a single camp and fire mark the last
    # shelter. At the opposite rim a sequence of blue flames leads inland.
    x, y, z = place("20A", -249, 57, 91)
    yield prop("models/props_generic/tent_03a.vmdl", x, y, z-10, 0.36, -34)
    x, y, z = place("20A", -202, -71, 37)
    yield prop("models/props_debris/camp_fire001.vmdl", x, y, z-4, 0.64, -8)
    yield effect("world_environmental_fx/fire_torch", x, y, z+8)
    yield mesh.make_entity_spec("env_deferred_light_client_only", (x-42, y+31, z+71), {
        "lightcolor": "255 147 68 255", "radius": "214", "intensity": "2.0", "falloff": "1.0"})
    for key, side in (("21D",1), ("22C",1), ("23B",-1), ("24A",-1), ("24C",1)):
        x, y, z = place(key, side*196, -31, 39)
        yield from brazier(x, y, z, 0.69, True)
        if key in ("24A","24C"):
            # Frozen counterparts of the carp at the first river crossing.
            yield prop("models/props_structures/good_column_fishstatue001.vmdl",
                       x+side*24, y+92, island.ground(x+side*24,y+92)-9,
                       .48, -90-52*side, color="158 196 227")

    # Wind-shaped stands face one another across the narrow headrace.
    # Saplings sit down-slope of the trunks, leaving all path exits clear.
    for key, side, dy, size, kind in (
        ("06B", 1, -43, .69, "fir"), ("07C", -1, 21, .71, "fir"),
        ("09C", -1, -42, .73, "fir"), ("10B", 1, 29, .78, "fir"),
        ("11C", -1, -21, .64, "fir"), ("15A", -1, 23, .79, "maple"),
        ("16B", 1, -29, .57, "maple"), ("18A", -1, -4, .82, "maple"),
        ("20B", 1, -21, .52, "snow"), ("21C", -1, 34, .57, "snow"),
        ("23A", -1, -16, .64, "snow"),
    ):
        x, y, z = place(key, side*208, dy, 52)
        snow = kind == "snow"
        yield from tree(x, y, z-6, size, 47+side*64, maple=kind=="maple",
                        fir=None if kind=="maple" else "02", snow=snow)
        if snow:
            yield from shards(x-13*side, y-43, z-24, 0.63, -49)
        else:
            yield prop(JOURNEY+"foliage/bush_journey_01.vmdl", x, y-19, z-6, 0.64, -57,
                       color="146 183 140", shadow=False)

    # Different silhouettes on the inside of every major split. Keep tall
    # branches behind the actors and out of the three-way approaches.
    for key, side, dy, size, species in (
        ("01B",-1,-49,.60,"pine"), ("02C",-1,-25,.67,"fir"), ("03B",-1,18,.80,"pine"),
        ("03E",-1,-44,.53,"fir"), ("04B",1,-40,.66,"pine"), ("05A",1,35,.58,"fir"),
        ("06D",-1,-29,.61,"fir"), ("07A",1,-37,.71,"fir"), ("08E",-1,-29,.68,"fir"),
        ("09A",1,19,.83,"fir"), ("09D",1,-37,.65,"fir"), ("10C",1,-41,.67,"fir"),
        ("11A",1,-36,.68,"fir"), ("12C",1,-36,.92,"maple"), ("13B",-1,-23,.62,"maple"),
        ("13D",-1,-49,.64,"fir"), ("14B",-1,-37,.70,"maple"), ("14E",-1,-47,.61,"fir"),
        ("15D",1,28,.67,"maple"), ("16A",1,-43,.78,"maple"), ("16C",1,-31,.69,"fir"),
        ("17B",-1,-25,.63,"maple"), ("17D",-1,14,.62,"maple"), ("18D",-1,-48,.66,"maple"),
        ("19B",-1,-44,.67,"snow"), ("19F",-1,-13,.80,"snow"), ("20C",1,-48,.54,"snow"),
        ("21A",1,-42,.68,"snow"), ("22A",1,-37,.67,"snow"), ("23D",-1,-19,.72,"snow"),
    ):
        x, y, z = place(key, side*210, dy, 53)
        yaw = int(x+2*y)%360
        yield from tree(x, y, z, size, yaw, maple=species=="maple",
                        fir="02" if species in ("fir","snow") else None, snow=species=="snow")
        if species == "snow":
            yield prop(WINTER+"snowdrift_004.vmdl", x, y-19, z-13, 0.36, yaw, color="159 194 228")
        else:
            yield prop(JOURNEY+"foliage/bush_journey_00.vmdl", x, y-35, z-5, 0.62, yaw)
            if species == "maple":
                yield prop(JOURNEY+"foliage/flowers_journey_00.vmdl", x+14, y-62, z-3, 0.52, yaw,
                           color="243 172 107", shadow=False)


def ravines(island):
    """Dress the watercourses inside the route, away from the border streams."""
    for i, reach in inner_falls(island):
        x = island.channel(reach.toe)[0]
        yield prop("models/effects/waterfall_splash_small_00.vmdl", x, reach.toe-20,
                   reach.lower+3, 0.62, -90, shadow=False)
        if i in (6, 9, 14, 16, 19, 20):
            yield effect("world_environmental_fx/map_riverflow_waterfall_splash_mist_small",
                         x, reach.toe-39, reach.lower+7)
    for i in (3, 4, 5, 6, 7, 8, 9, 10, 11, 14, 15, 16, 17, 18, 19, 20, 21):
        p = island.rows[i]
        x, width = island.channel(p.y)
        water = island.water(p.y)
        if i in (3, 4, 14, 15):
            for side in (-1, 1):
                tx, ty = x + side*width*0.42, p.y+side*64
                yield animate(JOURNEY+"foliage/lily_pads_journey_001.vmdl", "float1",
                              tx, ty, water-2, 0.60, side*78, wildlife=False)
                yield prop(JOURNEY+"foliage/lotus_flower_journey_002.vmdl", tx, ty, water+1,
                           0.46, side*78, color="233 166 157", shadow=False)
            yield effect("world_creature_fx/dragonflies_group", x, p.y, water+45)
        elif i in (8, 9, 11, 17, 18, 20):
            yield prop(MIST, x, p.y+43, water+18, 0.72, i*55, color="153 184 211", shadow=False)
        for side in (-1, 1):
            ty = p.y + side*58
            tx = island.channel(ty)[0]+side*width*0.8
            z = island.ground(tx, ty)
            if i>=19:
                yield from shards(tx, ty, z-12, 0.61, i*31)
            elif i in (6, 7, 8, 10, 11):
                yield prop(f"models/props_nature/river_rocks00{1+(i+side)%3}.vmdl", tx, ty,
                           min(z,water-13)-12, 0.68+0.07*side, i*51, color="94 109 108")
                if side == 1:
                    yield prop(JOURNEY+"foliage/grass_river_02.vmdl", tx, ty, z-6, 0.44, 71*i)


def escarpments(island, reserve):
    """Dress the exposed faces inside the graph, including the first split."""
    for i, (a, b) in enumerate(zip(island.rows, island.rows[1:])):
        if a.z == b.z:
            continue
        foot, lip = flight(a, b)
        y = (foot+lip)/2
        cuts = []
        for p in island.groups[i]:
            for dest in p.to:
                q = island.stops[dest]
                cuts.append(center_x(p, q, y))
        cuts.sort()
        span = island.span(i, y)
        if span:
            # Mist threading below the decks makes the depth of the cut visible.
            for j, (l, r) in enumerate(zip(cuts, cuts[1:])):
                x = (l+r)/2
                if r-l < 195 or not span[0] < x < span[1] or island.ground(x, y) >= island.water(y):
                    continue
                z = island.water(y)
                if j%2 or a.region == 4:
                    yield prop(MIST, x, y, z+26, min(1.05, (r-l)/288), i*17+j*90,
                               color="163 199 214", shadow=False)
                if a.region == 4:
                    yield from shards(x, y+14, z-14, min((r-l)/273, 1.45), 36 if x > 0 else 156)
                else:
                    yield prop("models/effects/southriver_ramp_water_00.vmdl", x, y, z+1,
                               min((r-l)/469, 0.79), 0 if x>0 else 180, color="166 201 212", shadow=False)
        # Two shoulders plus each sufficiently broad spur between branches.
        pockets = [cuts[0]-203-30*cos(i*3), cuts[-1]+217+36*sin(i*5)]
        pockets.extend((l+r)/2 for l, r in zip(cuts, cuts[1:]) if r-l > 213)
        for j, x in enumerate(pockets):
            channel = island.channel(y)
            if span and span[0] < x < span[1] or channel and abs(x-channel[0]) < channel[1]+85:
                continue
            seed = 41*i+j*13
            yaw = 90 + 165*(j%2) + 22*sin(seed)
            gap = island.distance(x, y)
            if gap < 91:
                continue
            lower = island.terrace(i, x)
            upper = island.terrace(i+1, x)
            height = upper-lower
            size = min((gap-53)/150, 1.08+0.15*sin(seed), height/155)
            ry = y - 64 + 21*sin(seed)
            snow = a.region == 4
            # Keep the entire angled rock clear of the lower turn of the
            # paths. Its visible shoulder is wider than its buried base.
            verge = min(island.distance(x, ry+k) for k in (-66, 0, 60))
            size = min(size, (verge-67)/160)
            if size > 0.33 and reserve(x, ry, 128*size):
                z = min(lower, island.ground(x, ry-62))
                if snow or j < 2 or seed % 3:
                    yield crag(x, ry+32, z-62, size*273, height+75+22*cos(seed), yaw, seed, snow)
                else:
                    rock = prop(MOSS_ROCK, x, ry, z+size*23, size, yaw, color="180 208 216")
                    rock.angles = (13*cos(seed), yaw, 12*sin(seed))
                    yield rock
            if snow:
                if size > 0.34 and seed%3 == 0:
                    yield from shards(x, ry-32, island.ground(x, ry-32)-8, 0.79*size, 28+seed*79)
                continue
            # Nest a low, spreading plant at the lip of the exposed rock.
            if seed % 4 != 2:
                for ty in range(int(y)-25, int(lip)+1, 8):
                    tz = island.ground(x, ty)
                    if tz < upper-8:
                        continue
                    width = min(island.distance(x, ty), island.distance(x, ty-60))-61
                    if width > 50:
                        yield prop(JOURNEY+"foliage/journey_ivy005.vmdl", x, ty+12, tz-11,
                                   min(1.23, width/91), seed*17, color="148 184 144", shadow=False)
                    break
            for dy, model, r in ((-104, "fern002", 36), (88, "fern003", 37)):
                tx, ty = x + 36*sin(seed+dy), y+dy+25*cos(seed)
                tz = island.ground(tx, ty)
                if tz > island.water(ty)+12 and reserve(tx, ty, r):
                    sprig = JOURNEY+"foliage/bush_journey_01.vmdl" if seed%3 else f"models/props_nature/{model}.vmdl"
                    yield prop(sprig, tx, ty, tz-8, 0.83+0.18*cos(seed), seed*71)
            # Crown the projecting shelves with young pines. The smaller
            # spur trees stay below the sight line to the actors above.
            side = 1 if j % 2 else -1
            if j < 2 or gap >= 141:
                for off in (83, 33, 134):
                    tx, ty = x + side*off, lip-16
                    tz = island.ground(tx, ty)
                    if tz > island.water(ty)+50 and reserve(tx, ty, 56):
                        yield from tree(tx, ty, tz, 0.50+0.09*cos(seed), seed*137, fir="02")
                        break


def scenery(island):
    ground, water = island.ground, island.water
    # Reserve the actual basins and curved paths first. Only the trunks need
    # separation from each other, allowing tree crowns to form a canopy.
    occupied = []

    def reserve(x, y, radius):
        if island.distance(x, y) < radius+58 or any(
                hypot(p.x-x, p.y-y) < p.radius+radius for p in island.stops):
            return False
        if any(abs(y-ty) < radius+r and hypot(x-tx, y-ty) < radius+r for tx, ty, r in occupied):
            return False
        occupied.append((x, y, radius))
        return True

    def level(x, y, r):
        z = ground(x, y)
        return max(abs(ground(x+dx, y+dy)-z) for dx, dy in ((r, 0), (-r, 0), (0, r), (0, -r)))

    def undergrowth(x, y, seed, snow):
        # Low grass cards and scree have simple static meshes and no obstacle,
        # collision, creature, shadow or particle cost.
        for j in range(6):
            angle = j*2.4 + seed
            tx, ty = x + (37+j*12)*cos(angle), y + (37+j*12)*sin(angle)
            tz = ground(tx, ty)
            if tz < water(ty)+8 or island.distance(tx, ty) < 70 or level(tx, ty, 15) > 20:
                continue
            if j < 2:
                model = f"campfire_rocks00{j+2}"
                color = "120 138 161" if snow else "84 94 79"
            else:
                model = "grass_clump_snow_00a" if snow else ("grass_clump_00a", "grass_clump_00d")[j%2]
                color = "186 201 219" if snow else "117 154 94"
            yield prop(f"models/props_nature/{model}.vmdl", tx, ty, tz-5,
                       0.63+0.27*cos(seed+j*5), seed*13+j*111, color=color, shadow=False)

    yield from summit(island)
    # Snow cornices and sparse stands on the two rear ridges. They only
    # come into view during free pan beyond the ceremonial court.
    for i, (x, dy, size, yaw) in enumerate((
        (-1796,1150,.84,114), (-1288,1290,1.04,70), (-813,1266,.80,128),
        (-390,1496,.93,90), (104,1415,.71,47), (694,1270,1.06,82),
        (1208,1185,.78,38), (1580,1302,.83,19), (1980,1600,.89,41),
        (-1981,2071,1.13,96), (-968,2016,.76,94), (-121,1878,1.04,64),
        (529,2116,.81,26), (1273,2004,1.10,85), (1870,2140,.85,72),
    )):
        y = island.north+dy
        # On this face the toe can sit several hundred units below the
        # centre. Embed the downhill half of the rock in the actual mesh.
        z = min(ground(x+dx*size, y+off*size)
                for dx, off in ((0,0), (-103,0), (103,0), (0,-135), (-84,-94), (84,-94)))
        yield crag(x, y, z-55, size*393, 358, yaw, i, True)
        if i in (0, 3, 5, 9, 10, 13):
            yield from shards(x-39, y-56, ground(x-39,y-56)-20, size*1.25, yaw)
        for dx, off in ((167,-53), (243,18), (198,110)):
            tx, ty = x+dx*size, y+off*size
            if level(tx,ty,16) < 38:
                yield from tree(tx,ty,ground(tx,ty)-14, size*0.89, yaw+off, fir="02", snow=True)
    # A broken tree line frames the open water south of the first landing.
    for x, dy, yaw, size in (
        (-2172, -92, 48, 1.06), (-1967, -210, 135, .94), (-1894, -337, 211, .73),
        (-2375, -168, 89, .91), (-2138, -375, 31, .75), (-1716, -459, 80, .56),
        (1897, -152, 109, .95), (2088, -322, 138, .74), (1732, -380, 79, .84),
        (2325, -148, 57, .81), (2372, -327, 23, .62),
    ):
        y = island.south + dy
        if level(x,y,18) < 33 and ground(x,y) > water(y)+61 and reserve(x,y,58):
            yield from tree(x, y, ground(x,y)-11, size, yaw, fir="02")
    yield from landmarks(island, reserve)
    yield from ravines(island)
    boss = island.rows[-2]
    yield mesh.make_entity_spec("env_deferred_light_client_only", (boss.x, boss.y-106, boss.z+256), {
        "lightcolor": "153 202 245 255", "radius": "389", "intensity": "1.25", "falloff": "1.0"})
    # A thin band of warm reflected light separates the dark wings
    # from the deep blue of the final approach.
    yield mesh.make_entity_spec("env_deferred_light_client_only", (boss.x+40, boss.y-57, boss.z+138), {
        "lightcolor": "255 157 93 255", "radius": "243", "intensity": "2.2", "falloff": "1.0"})
    for side in (-1, 1):
        x, y = side*252, boss.y-47
        yield from brazier(x, y, island.ground(x, y), 0.84)
        x, y = side*383, boss.y+97
        yield from shards(x, y, island.ground(x, y)-42, 1.36, 0 if side>0 else 180)
        for dx in (279, 346):
            reserve(side*dx, boss.y+36, 58)
    # Keep a pair of shallow perches clear of the forest at the ferry.
    for side in (-1, 1):
        tx, ty = side*526, island.south-157
        if reserve(tx, ty, 64):
            yield animate(CRANE, "crane_idle_01" if side < 0 else "crane_idle_02",
                          tx, ty, max(ground(tx, ty)-2, water(ty)-10), 0.94, -90-45*side)
        # A low collar of flowers breaks the outline of the ferry landing.
        for j, (dx, dy) in enumerate(((343, -70), (279, -151), (154, -189), (328, 92))):
            x, y = dx*side, island.south+dy+side*14
            z = ground(x, y)
            if z < water(y)+12 or level(x, y, 22) > 18:
                continue
            yield prop(JOURNEY+"foliage/flowers_journey_00.vmdl", x, y, z-5, 0.55, side*j*91,
                       color="239 211 186", shadow=False)
            if j != 2:
                yield from undergrowth(x, y, j+side, False)
        x, y = side*384, island.south+117+side*39
        if ground(x, y) > water(y)+38 and reserve(x, y, 69):
            yield from tree(x, y, ground(x, y)-10, 0.86, 38+side*71)
    yield from escarpments(island, reserve)
    for p, group in zip(island.rows, island.groups):
        i = p.row
        gate = not i or p.region != island.rows[i-1].region
        snow = p.region == 4
        if snow:
            # Bounded CP0 effects stay local to the snow line during free pan.
            for side in (-1, 1):
                yield effect("econ/items/drow/drow_arcana/drow_arcana_loadout_v2_falling_snow",
                             p.x+side*max(281,(group[-1].x-group[0].x)*0.32), p.y+82, p.z+126)
            if p.kind in ("B", "T") or gate:
                yield effect("units/heroes/hero_winter_wyvern/portrait_winter_wyvern_snow",
                             p.x+119, p.y+75, p.z+108)

        for side in (-1, 1):
            sector = i*2 + (side > 0)
            yaw = (i*137 + side*47) % 360
            yield from riverside(island, p, side, sector, yaw)

            # A buttress enters the water on the outside of each meander.
            # Keep its base under the streambed, including on the steeper tiers.
            for j in range(2):
                ty = p.y-117+j*234+52*cos(sector+j)
                tx = island.shore(side, ty)[1]+side*(235+46*sin(sector+j))
                yield crag(tx, ty, water(ty)-71, 330+85*sin(sector*7+j),
                           236+77*cos(sector+j)+p.region*35, 180 if side < 0 else 0, sector+j, snow)
            # Two contours of pines, planted in loose stands along the benches
            # between cliff faces. The tree line thickens toward the summit.
            for j, (shelf, dy) in enumerate(((313,-247), (669,-140), (329,-31), (813,118), (301,133),
                                            (599,233), (708,13), (1018,-192), (1099,167))):
                if p.region == 1 and (j+sector)%4 == 0:
                    continue
                ty = p.y + dy*island.stride/608 + 34*sin(sector+j*5)
                tx = island.shore(side, ty)[1] + side*(shelf-39*sin(ty/406+2*side) + 35*cos(yaw+j))
                z = ground(tx, ty)
                if z <= water(ty)+50 or level(tx, ty, 18) > 31 or not reserve(tx, ty, 62):
                    continue
                large = (sector+j*3) % 5 != 3
                scale = (1.01 if large else 0.87) + 0.20*cos(ty)
                yield from tree(tx, ty, z-19, scale, yaw+j*81, fir="02" if large else "03b", snow=snow)
                if j == 2 and not snow:
                    yield prop(JOURNEY+"foliage/bush_journey_01.vmdl", tx, ty, z-11, 0.69, yaw,
                               color="158 205 189", shadow=False)

            if p.kind == "T":
                continue

            outer = group[0 if side < 0 else -1]
            if gate:
                x = outer.x + side*(294 if not i else outer.radius+45)
                y = p.y-64
                if ground(x, y) > water(y)+20 and level(x, y, 23) < 9 and reserve(x, y, 35):
                    if not i:
                        yield prop(JOURNEY+"lanterns/lantern_jrny_radiant_1.vmdl", x, y, ground(x, y)-5, 0.84, -90)
                        yield effect("world_environmental_fx/lamp_fire_glow", x, y, ground(x,y)+126)
                    else:
                        yield from brazier(x, y, ground(x, y), 0.82)
            if p.kind == "B":
                continue
            if snow and i%2:
                tx, ty = outer.x+side*245, p.y-23
                if ground(tx, ty)>water(ty)+33 and reserve(tx, ty, 74):
                    yield from shards(tx, ty, ground(tx, ty)-29, 1.08, 0 if side>0 else 180)

            # Anchor staggered groves to the outermost encounter, so they
            # stay in the standard camera frame even at a narrow fork.
            for j, dy in enumerate((48, -104, 173, -192)):
                y = p.y + dy + 22*sin(sector*3+j)
                edge = outer.x if len(group) > 1 else side*(264 if not i else 170)
                for reach in (261+33*cos(i*7+j), 339, 218):
                    x = edge + side*reach
                    z = ground(x, y)
                    if z <= water(y)+28 or level(x, y, 17) > 28 or not reserve(x, y, 62):
                        continue
                    scale = (0.97 if not j else 0.79) + 0.13*cos(i+j)
                    accent = j == 0 and p.region in (1, 3)
                    yield from tree(x, y, z, scale, yaw+97*j, maple=p.region == 3 or sector % 7 == 1,
                                    fir=None if accent else "02", snow=snow)
                    if snow:
                        drift = "001" if (sector+j)%3 == 0 else "004"
                        yield prop(WINTER+f"snowdrift_{drift}.vmdl", x, y, z-16, 0.55, yaw)
                    elif p.region == 2:
                        yield prop(JOURNEY+"foliage/bush_journey_00.vmdl", x, y, z-9, 0.85, yaw)
                    else:
                        season = "spring" if p.region == 1 else "autumn"
                        large = (sector+j)%3 == 1
                        name = f"models/props_nature/bush_{season}_0{int(large)}.vmdl"
                        yield prop(name,x,y,z-8,.52 if large else .83,yaw,shadow=False)
                    if not snow and sector % 3 == 2 and not j:
                        yield effect("world_creature_fx/fireflies", x, y, z+50)
                    if j < 2:
                        yield from undergrowth(x, y, sector+j, snow)
                    break

            # Keep the more open saddles clear of additional canopy.
            if not snow and i in (1, 4, 13, 15, 17) and side == -1:
                yield effect("world_creature_fx/butterflies_512", outer.x, outer.y+71, outer.z+14)

            # Settle the birds on a nearby level perch, clear of stonework or trunks.
            for reach, dy in ((202, -138), (218, 112), (245, -36)):
                ax = outer.x + side*(reach if len(group) > 1 else reach+385)
                ay = p.y+dy
                az = ground(ax, ay)
                crane = p.region == 1 and sector % 3 == 0 and i > 0
                if az < water(ay) + (-12 if crane else 14) or level(ax, ay, 27) > 14 or not reserve(ax, ay, 53):
                    continue
                if crane:
                    yield animate(CRANE, "crane_idle_01" if side < 0 else "crane_idle_02",
                                  ax, ay, az-2, 0.90, -90-45*side)
                elif p.region == 4:
                    yield animate(WILD+"snow_owl001.vmdl", "snow_owl_idle", ax, ay, az+4, 0.88, yaw)
                else:
                    yield animate(WILD+"wildlife_birdsmall005.vmdl", "wildlife_birdsmall003_idle002",
                                  ax, ay, az, 1.19, yaw)
                break
            if not i:
                yield effect("world_creature_fx/butterflies_512", side*493, p.y-67, p.z+23)

    yield animate(WILD+"wildlife_turtle001.vmdl", "wildlife_turtle001_path001",
                  212, island.south-72, ground(212, island.south-72)+1, 0.79, 90)
