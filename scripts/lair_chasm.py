"""An open drop below the joined camps. All of these surfaces are visual only."""
from __future__ import annotations

from math import atan2, ceil, cos, degrees, hypot, sin, tau

from arcade_linux.mapgen import home_sanctuary_vmap as hs
from court import Surface, WHITE
from lair_fossils import ATLAS, tile
from lair_relief import DECK, RIVER_WATER, WATER, offset

_KARST = "maps/journey_assets/props/rocks/journey_stoneforest03.vmdl"
_IVY = "maps/ti10_assets/bushes/ivy_ti10_08.vmdl"
_REEF = "maps/reef_assets/models/props/rock/darkreef_abyss_coralcliff004.vmdl"
_PILLAR = "maps/journey_assets/props/rocks/journey_stoneforest01.vmdl"
_ROOT = "models/props_tree/root001.vmdl"


def _place(entities, model, pos, yaw, scale, color):
    entities.append(hs.make_entity_spec("prop_static", pos, {
        "model": model, "solid": "0", "rendercolor": color, "baketoworld": "1",
        "disableshadows": "1", "rendertocubemaps": "0",
    }, angles=(0, yaw, 0), scales=scale))


def _connect(s, columns, material, span, colors):
    """Clockwise strips, each with a measured UV run independent of the slope."""
    for i, a in enumerate(columns):
        b = columns[(i+1) % len(columns)]
        u0, u1 = i % span / span, (i % span + 1) / span
        for j in range(len(a)-1):
            points = (a[j], b[j], b[j+1], a[j+1])
            v0, v1 = j/(len(a)-1), (j+1)/(len(a)-1)
            uvs = ((u0, v0), (u1, v0), (u1, v1), (u0, v1))
            for tri in ((0, 1, 3), (2, 3, 1)):
                face = s.panel([points[k] for k in tri], material, WHITE)
                for k, (_, attrs) in zip(tri, face.corners, strict=True):
                    attrs["uv0"] = tile("cliff", *uvs[k]) if material == ATLAS else uvs[k]
                    attrs["tint"] = (*colors[j + (k >= 2)], 1.)


def _precipice(s, contour, entities):
    # Split the long cut ends, too. Each column has a tufted, overhanging
    # crown and retreats into shadow below the line of the walking surface.
    rim = []
    for (x, y), (a, b) in zip(contour, contour[1:]+contour[:1]):
        outlet = (y < -864 and abs(x) < 480) or x <= -1984
        count = ceil(hypot(a-x, b-y)/(22 if outlet else 79))
        rim.extend((x+(a-x)*i/count, y+(b-y)*i/count) for i in range(count))
    rock = []
    for i, (x, y) in enumerate(rim):
        prev, nxt = rim[i-1], rim[(i+1) % len(rim)]
        dx, dy = prev[1]-nxt[1], nxt[0]-prev[0]
        nx, ny = dx/hypot(dx, dy), dy/hypot(dx, dy)
        ax, ay = x/hypot(x, y), y/hypot(x, y)
        fault = .63*sin(i*1.437) + .37*cos(i*.39)
        crest = 18 + 10*sin(i*.69) + 6*cos(i*.193)
        profile = [
            (x-28*nx, y-28*ny, 245), (x, y, 258+4*fault),
            (x+crest*nx, y+crest*ny, 260+10*fault),
            (x+32*nx, y+32*ny, 210+23*fault),
        ]
        for off, z in ((12+24*fault, 106+34*fault), (55+29*fault, -58+67*fault),
                       (35+51*fault, -181+55*fault), (94+69*fault, -415+64*fault),
                       (141+51*fault, -786)):
            profile.append((x+off*ax, y+off*ay, z))
        lift = offset(x, y)
        # A continuous wet sill sits under each crest. Sink the overhang
        # below the water even where the outlet cuts the rim at an angle.
        level = WATER if x <= -1984 and abs(y+208) < 234 else (
            RIVER_WATER if y < -864 and abs(x) < 306 else None)
        sill = level is not None and DECK + lift < level + 18
        column = [(px, py, z+lift*max(0., min(1., (z+478)/569))) for px, py, z in profile]
        if sill:
            column = [(px, py, min(z, level - 7)) for px, py, z in column]
        rock.append(column)
        if sill:
            continue
        # Narrow, rooted spurs break up the bare cut wall. Keep the highest
        # stone just under the lip and anchor the ivy above the deep shadow.
        if i % 9 == 4 and lift > -16:
            angle = degrees(atan2(ny, nx))
            for along, out, drop, extent in ((0, 27, 24, 4.7), (94, 37, 91, 3.2)):
                high = DECK + lift - drop + 18*fault
                height = (high+719)/204
                _place(entities, _KARST, (x+out*nx-along*ny, y+out*ny+along*nx, high-142*height),
                       angle+71*fault+along, (extent, extent*.78, height), "110 152 156")
            _place(entities, _IVY, (x+11*nx, y+11*ny, DECK+lift-11), angle+90,
                   (.71, .84, 1.21), "147 196 142")
        elif i % 13 == 3 and lift > -16:
            _place(entities, _ROOT, (x+8*nx, y+8*ny, 240+lift), degrees(atan2(ny, nx)),
                   (.65, .71, .81), "149 137 129")
    _connect(s, rock, ATLAS, 8, [
        (.42, .51, .38), (.87, .87, .69), (.71, .77, .70), (.61, .68, .69),
        (.56, .65, .72), (.48, .62, .68), (.37, .54, .62), (.28, .45, .55), (.23, .42, .49),
    ])


def _ravine(s, entities):
    """An opposing cliff catches the blue light from the bottom of the gorge."""
    columns = []
    for i in range(160):
        angle = -i*tau/160
        nx, ny = cos(angle), sin(angle)
        radius = (abs(nx/2980)**4 + abs(ny/2610)**4)**(-.25)
        fault = .53*sin(i*1.73) + .31*cos(i*.43) + .16*sin(2.83*i)
        skyline = .18 + .82*max(0., ny)
        h = 590*skyline + 191*fault
        courses = ((-169, -880), (-180+163*fault, -429), (-125+153*fault, -211+76*fault),
                   (-91+170*fault, -161+51*fault), (61+130*fault, 44+h*.21), (83+126*fault, 66+h*.27),
                   (172+110*fault, 156+h*.65), (267+128*fault, 312+h), (428+72*fault, 144+h*.81),
                   (522+56*fault, 284+h*.82), (627+95*fault, 510+h*1.07),
                   (745+74*fault, 761+h*1.06), (847+83*fault, 1031+h))
        columns.append([(nx*(radius+r), ny*(radius+r), z) for r, z in courses])
        yaw = degrees(angle)
        if i % 7 == 1:
            r = radius-248-57*fault
            _place(entities, _REEF, (nx*r, ny*r, -334+144*fault), yaw+42,
                   (1.24, 1.28, 1.89), "108 152 162")
        if ny > -.55 and i % 5 == 2:
            r = radius-92+118*fault
            _place(entities, _PILLAR, (nx*r, ny*r, -197), yaw,
                   (2.31, 2.4, 2.25+1.23*fault), "123 156 169")
    # Broken pillars in the deep channel show how far the water drops.
    # The lower point of this particular mesh is 99 units below its pivot.
    for i, (x, y, tip, breadth) in enumerate((
        (-2132, 1031, -101, 2.75), (-2039, 984, -256, 2.03), (-1760, 2048, 41, 3.42),
        (-1536, 2233, -114, 3.0), (-502, 2100, -235, 2.11), (-213, 2034, -98, 3.2),
        (-105, 2128, -197, 2.5), (311, 1965, -122, 2.31), (1355, 2047, -108, 3.2),
        (2391, -498, -114, 2.9), (2272, -733, -53, 2.11), (2079, -869, -264, 2.5),
        (1007, -1297, -164, 3.78), (905, -1248, -57, 2.1), (797, -1162, -154, 2.8),
        (-685, -1773, -149, 2.95), (-525, -1952, -18, 3.26), (-395, -1909, -268, 2.52),
        (-2274, -1203, -215, 2.1), (-2365, -974, -18, 3.34),
    )):
        height = (tip+750)/341
        _place(entities, _PILLAR, (x, y, tip-242*height), i*127,
               (breadth, breadth*.89, height), "138 171 182")
    _connect(s, columns, s.mountain, 5, [
        (.34, .68, .74), (.55, .81, .79), (.48, .65, .69), (.56, .71, .74), (.41, .58, .62),
        (.54, .63, .67), (.48, .61, .67), (.45, .52, .58), (.32, .44, .54),
        (.37, .49, .56), (.32, .45, .54), (.36, .51, .55), (.40, .52, .56),
    ])


def _haze(s, entities):
    # Show dim, broken water between the pillars where the mist thins out.
    # Mirror on cell boundaries so no patch shows a stretched row of texels.
    def shade(x, y):
        r = (abs(x/2430)**4 + abs(y/2060)**4)**.25
        an = atan2(y, x)
        a = .71 + .14*cos(4*an) + .09*sin(x/147+y/236) + .06*sin(x/93-y/152)
        glow = a * max(0., 1-abs(r-.92)*2.65)
        return (.14+.23*glow, .28+.36*glow, .43+.48*glow, 1.)

    for x in range(-3328, 3328, 256):
        for y in range(-3072, 3072, 256):
            if abs(x+128)<1280 and abs(y+128)<512:
                continue
            quad = [(x+dx, y+dy, -640) for dx, dy in ((0, 0), (256, 0), (256, 256), (0, 256))]
            face = s.panel(quad, ATLAS, WHITE)
            for (px, py, _), attrs in face.corners:
                attrs["tint"] = shade(px, py)
                u, v = 1-abs(px/1280 % 2 - 1), 1-abs(py/1024 % 2 - 1)
                attrs["uv0"] = tile("pool", u, v)
    for x, y, z in ((-2280, 110, 27), (-1380, 1680, -18), (791, 1720, -9), (2275, 550, 8),
                    (1500, -731, 35), (-987, -1700, -65)):
        entities.append(hs.make_entity_spec("info_particle_system", (x, y, z),
                        {"effect_name": "particles/stamina_lab/sl_bank_mist.vpcf", "start_active": "1"}))


def add_chasm(doc, ids, arena, entities, contour):
    near = Surface(arena)
    _precipice(near, contour, entities)
    far = Surface(arena)
    _ravine(far, entities)
    _haze(far, entities)
    return [near.write(doc, ids, "sl_triangle_lip", solid=False),
            far.write(doc, ids, "sl_triangle_ravine", solid=False)]
