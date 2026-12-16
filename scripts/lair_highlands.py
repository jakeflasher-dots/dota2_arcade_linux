"""Join Tavern's two triangle camps around the mid river before Source 2 compilation.

The original ramps face the missing river. Cut at the plateau lip instead, then
use precisely that contour for the terrain, cliff walls, movement and spawn checks.
"""
from __future__ import annotations

from collections import defaultdict, deque
from dataclasses import replace
from math import ceil, copysign, floor, hypot
from pathlib import Path

from arcade_linux.mapgen import map_helpers as ot
from arcade_linux.mapgen import dmx_v9_codec as dc
from arcade_linux.mapgen import home_sanctuary_vmap as hs
from lair_relief import DECK, GRID, RIVER_BED, WATER, offset, river_axis, sculpt
from lair_streams import add_streams, blend_shores, paint_bed

ROOT = Path(__file__).resolve().parents[1]
TAVERN = ROOT.parent / "outworld_tavern/content"
SOURCE = TAVERN / "maps/ot_biome_9.vmap"
BLENDS = TAVERN / "models/ot_terrains/biome_9"
MODEL = "models/ot_terrains/sl_lair/triangles"
# These are local coordinates in the already shifted Tavern map.
CUT = 3200
STEP = 128
MIN_WALK_NORMAL_Z = .78
WARDS = ((-1024, -640), (1536, 1152))
OUTPOSTS = ((-768, -64), (320, -64))


def inputs() -> list[Path]:
    return [SOURCE, *sorted(BLENDS.glob("terrain_blend_q*.dmx"))]


def outputs() -> list[Path]:
    return [ROOT / "content" / (MODEL + suffix) for suffix in (".dmx", ".vmdl")]


def _local(x: float) -> float:
    return x - copysign(CUT, x)


class Highland:
    """A cross section every terrain tile, with sloping sides between sections."""

    def __init__(self, cfg, source):
        self.hx = cfg["width"] // 2
        self.hy = cfg["height"] // 2
        self.trees = []
        self.edges = {}
        # Query the original walk mesh including its ward spires, before clipping.
        groups = [dc.extract_cmap_mesh_faces(source, i)[0] for i, el in enumerate(source.elements)
                  if el.type_name == "CMapMesh" and el.name == "ot_ground_physics"]
        if len(groups) != 4:
            raise ValueError(f"{SOURCE} must contain Tavern's four ground quadrants")
        ot._GROUND_Z_BUCKETS = ot.build_ground_z_index(groups)
        for x in range(-self.hx, self.hx + 1, STEP):
            # Inset one half cell from the last level tread so the open faces
            # of the old ramps and the riverbed never survive on the rim.
            south, north = [], []
            for side in ((-1, 1) if x == 0 else ((-1,) if x < 0 else (1,))):
                for direction, edge in ((-1, south), (1, north)):
                    y = 0
                    while y < self.hy:
                        sample = ot.query_authoritative_ground_z(x + CUT * side, direction * (y + 32))
                        if sample is None or sample[0] < DECK - 1:
                            break
                        y += 32
                    edge.append(y - 32)
            if min(*south, *north) < 192:
                raise ValueError(f"No continuous triangle highland at local x={x}")
            self.edges[x] = (-min(south), min(north))
        # Clip the truncated east / west tips back a little to round the exposed headlands.
        self.edges[-self.hx] = (-880, 288)
        self.edges[self.hx] = (-224, 1440)
        self.land = []
        for faces in groups:
            for face in faces:
                if max(p[2] for p, _ in face.corners) < DECK - 32:
                    continue
                for piece in self.crop(face.corners):
                    self.land.append(replace(face, corners=piece))
        ot._GROUND_Z_BUCKETS = ot.build_ground_z_index([self.land])
        for x, y in WARDS:
            if abs((self.ground(x, y) or (0,))[0] - 512) > 1:
                raise ValueError(f"Missing ward cliff at ({x}, {y})")
        for y in range(-1088, 1089, 64):
            for x in (-1, 0, 1):
                if abs((self.ground(x, y) or (0,))[0] - DECK - offset(x, y)) > 1:
                    raise ValueError(f"Missing terrain at the river join ({x}, {y})")
            if y <= 768 and abs((self.ground(river_axis(y), y) or (0,))[0] - RIVER_BED) > 1:
                raise ValueError(f"Discontinuous mid river bed at y={y}")

    def crop(self, polygon):
        """Keep all original per-corner values, interpolating just the split edges."""
        xs = [p[0] for p, _ in polygon]
        if max(xs) < 0:
            dx = CUT
        elif min(xs) > 0:
            dx = -CUT
        else:
            return  # The source river and mid-lane geometry never reach the two camps.
        xmin, xmax = min(xs) + dx, max(xs) + dx
        if xmin >= self.hx or xmax <= -self.hx or (xmin >= 0 and dx > 0) or (xmax <= 0 and dx < 0):
            return
        if min(p[1] for p, _ in polygon) > self.hy or max(p[1] for p, _ in polygon) < -self.hy:
            return
        first = max(-self.hx if dx > 0 else 0, floor(xmin / STEP) * STEP)
        end = min(0 if dx > 0 else self.hx, ceil(xmax / STEP) * STEP)
        local = [((x + dx, y, z), data) for (x, y, z), data in polygon]
        for x in range(first, end, STEP):
            a, b = self.edges[x]
            c, d = self.edges[x + STEP]
            bottom, top = (c - a) / STEP, (d - b) / STEP
            poly = dc.clip_polygon_halfplane(local, 1, 0, x)
            poly = dc.clip_polygon_halfplane(poly, -1, 0, -x - STEP)
            poly = dc.clip_polygon_halfplane(poly, -bottom, 1, a - bottom * x)
            poly = dc.clip_polygon_halfplane(poly, top, -1, top * x - b)
            if poly:
                yield from sculpt(poly)

    def ground(self, x, y):
        return ot.query_authoritative_ground_z(x, y)

    def on_surface(self, x, y, *, check_grade=False):
        """Check the crop and ward cliffs without borrowing a neighbouring face's slope."""
        point = self.ground(x, y)
        return (point is not None and abs(point[0] - DECK - offset(x, y)) <= 7
                and (not check_grade or point[1] >= MIN_WALK_NORMAL_Z))

    def trunk(self, x, y):
        return any(abs(x - tx) <= 61 and abs(y - ty) <= 61 for tx, ty in self.trees)

    def blocked(self, x, y):
        return not self.on_surface(x, y, check_grade=True) or self.trunk(x, y)

    def contour(self):
        # Clockwise, as seen from above.
        return ([(x, y1) for x, (_, y1) in self.edges.items()] +
                [(x, y0) for x, (y0, _) in reversed(self.edges.items())])


def _bake_blend(land, entities):
    """Keep the original terrain streams outside the incised river and springs."""
    by_material = defaultdict(list)
    quarters = set()
    streams = None
    for path in inputs()[1:]:
        for model in dc.extract_dme_model_submeshes(dc.read_dmx_v9(path)):
            if "VertexPaintBlendParams$0" not in model.vertex_format:
                continue
            if streams and streams != (model.vertex_format, model.stream_types):
                raise ValueError(f"Unexpected terrain streams in {path.name}")
            streams = model.vertex_format, model.stream_types
            for material, polygons in model.mat_polygons.items():
                if "riverbed" in material:
                    continue
                for polygon in polygons:
                    if max(p[2] for p, _ in polygon) >= DECK - 32:
                        for piece in land.crop(polygon):
                            surface, corners = paint_bed(material, piece)
                            by_material[surface].append(corners)
                            if "blends/" in material:
                                quarters.add((sum(p[0] for p, _ in piece) < 0, sum(p[1] for p, _ in piece) < 0))
    if not streams or len(quarters) != 4 or not all(any(side in mat for mat in by_material)
                                                    for side in ("radiant", "dire")):
        raise ValueError(f"All four terrain blend quadrants are required from {BLENDS}")
    blend_shores(by_material)
    model = dc.build_dme_model_dmx("sl_triangles", *streams, by_material)
    if model is None:
        raise ValueError("Both highland terrain meshes were clipped away")
    mesh, resource = outputs()
    mesh.parent.mkdir(parents=True, exist_ok=True)
    dc.write_dmx_v9(mesh, model)
    hs.write_text_if_changed(resource, dc.format_simple_vmdl(MODEL + ".dmx"))
    entities.append(hs.make_entity_spec("prop_static", (0, 0, 0), {
        "model": MODEL + ".vmdl", "solid": "0", "baketoworld": "1", "rendercolor": "255 255 255",
        "renderamt": "255", "renderwithdynamic": "0", "disableinlowquality": "0",
    }))
    return sum(map(len, by_material.values()))


def _overlays(source, land, doc, ids):
    """Only material overlays on the original turf. No water, gates, or old blockers."""
    indices = []
    for i, obj in enumerate(source.elements):
        if obj.type_name != "CMapMesh" or obj.name.startswith("ot_"):
            continue
        if not obj.name.startswith(("ground_edge", "path_border", "petals_", "leaves_", "blood", "camp_marking")):
            continue
        faces, meta = dc.extract_cmap_mesh_faces(source, i)
        clipped = [replace(face, corners=p) for face in faces if max(c[0][2] for c in face.corners) >= DECK - 12
                   for p in land.crop(face.corners)]
        if clipped:
            meta.update(physicsType="none", disableShadows=1, renderToCubemaps=0)
            idx = dc.add_cmap_mesh_from_polys(doc, ids, clipped, meta)
            if idx is not None:
                indices.append(idx)
    return indices


def _tree(entities, land, x, y, angles, scale, cfg):
    """Retain the trunk grid. Use the complete, rigid crowns for static batching."""
    z = DECK + offset(x, y)
    if abs(x) <= (288 if y >= 544 else 160) or land.blocked(x, y) or z < WATER+6:
        return
    if 480 <= y <= 1152 and (abs(x+720) < 169 or abs(x-609) < 162):
        return
    if abs(x) <= 512 and abs(y-.19*x) < 149:
        return
    if any(hypot(x - a, y - b) < 144 for a, b, _ in [cfg["commander"], *cfg["spawns"]]):
        return
    if any(hypot(x - a, y - b) < 156 for a, b in OUTPOSTS):
        return
    # The full inspector meshes range from 582 to 1,217 units in height.
    # Normalize the crowns separately so a low pine doesn't obscure a fighter.
    deciduous = (
        ("maps/journey_assets/props/trees/journey_maple/journey_maple02_inspector.vmdl", 582, .60, "209 109 62"),
        ("maps/journey_assets/props/trees/journey_armandpine/journey_armandpine_01_inspector.vmdl", 594, .62, "121 177 147"),
        ("models/props_tree/tree_oak_01_inspector.vmdl", 696, .36, "177 206 130"),
        ("models/props_tree/tree_pine_01_inspector.vmdl", 804, .46, "136 189 162"),
        ("maps/jungle_assets/trees/kapok/export/kapok_003.vmdl", 313, .84, "161 184 113"),
    )
    bare = (
        ("models/props_tree/dire_tree004_inspector.vmdl", 687, .60, "220 210 214"),
        ("models/props_tree/dire_tree007_inspector.vmdl", 926, .31, "196 179 178"),
        ("models/props_tree/dire_tree008_inspector.vmdl", 1217, .23, "205 195 193"),
    )
    palette = deciduous if x < 0 else bare
    key = ot._mix32(round(x / 64) * 157 + round(y / 64) * 369)
    model, base, spread, tint = palette[key % len(palette)]
    factor = min(1., .50 + scale * .50) * (.90 + (key >> 8) % 17 * .01)
    height = (204 if y < 0 else 243) * factor
    if x > 0:
        height *= 1.09
    entities.append(hs.make_entity_spec("prop_static", (x, y, z - 5), {
        "model": model, "rendercolor": tint, "baketoworld": "1", "solid": "0",
    }, angles=angles, scales=(spread * factor, spread * factor, height / base)))
    entities.append(hs.make_entity_spec("ent_fow_blocker_node", (x, y, z + 64), {}))
    land.trees.append((x, y))


def _camp_assets(source, land, cfg, entities):
    from lair_models import AGG_MODELS, AGG_SKINS

    markers = rocks = 0
    for obj in source.elements:
        if obj.type_name != "CMapEntity":
            continue
        sx, y, z = obj.attrs["origin"][1]
        if not CUT <= abs(sx) <= CUT + land.hx or z < 207 or abs(y) > land.hy:
            continue
        x = _local(sx)
        if not land.ground(x, y):
            continue
        raw = source.elements[obj.attrs["entity_properties"][1]].attrs
        kv = {k: v for k, (_, v) in raw.items()}
        model = kv.get("model", "")
        angles, scales = obj.attrs["angles"][1], obj.attrs["scales"][1]
        if model.startswith("models/props_tree/"):
            _tree(entities, land, x, y, angles, scales[0], cfg)
            continue
        if kv.get("classname") != "prop_static":
            continue
        if model.startswith("models/ot_terrains/"):
            key = model.split("/")[-1]
            model = AGG_MODELS.get(key, "")
            kv["skin"] = AGG_SKINS.get(key, "0")
        # No outpost bases, ornaments, anonymous lights, beams, spawners, shops,
        # ramps down to the old river, or aggregate collision from the source.
        if not model.startswith(("models/props_nature/", "models/props_bones/", "models/props_debris/",
                                 "models/effects/wardspot", "models/effects/web_dire",
                                 "models/props_structures/crystal", "models/props_structures/urn")):
            continue
        if any(s in model for s in ("river_", "lily_", "cattail", "water_", "ramp_")):
            continue
        # Clear the old outpost crystals and bushes from both stair flights.
        if abs(x) < 145 or (abs(x) < 300 and y > 800) or (abs(x) < 526 and abs(y-.19*x) < 255):
            continue
        lift = offset(x, y)
        if DECK + lift < WATER and ("props_nature/" in model or abs(x) < 400):
            continue
        if model.endswith("wardspot_00.vmdl"):
            markers += 1
        if model.endswith("cliff_wall001.vmdl"):
            rocks += 1
        kv = {k: kv[k] for k in ("skin", "rendercolor", "renderamt") if k in kv}
        kv.update(model=model, solid="0", baketoworld="1", disableshadows="0" if z > DECK + 6 or
                  "cliff_wall" in model or "neutral_creep_camp" in model else "1")
        entities.append(hs.make_entity_spec("prop_static", (x, y, z+lift), kv, angles=angles, scales=scales))
    if markers != 2 or rocks != 2 or not land.trees:
        raise ValueError(f"Tavern triangle landmarks missing ({markers} ward markers, {rocks} ward rocks, "
                         f"{len(land.trees)} trees)")


def _navigation(land, cfg, clip):
    """Seal the irregular rim and cliff cells. Reject a stranded horde entrance at bake time."""
    def cell(x, y):
        return floor(x / GRID), floor(y / GRID)

    def center(i):
        return (i + .5) * GRID

    walk = set()
    rim = set()
    half = GRID // 2
    for i in range(-land.hx // GRID - 1, land.hx // GRID + 1):
        for j in range(-land.hy // GRID - 1, land.hy // GRID + 1):
            x, y = center(i), center(j)
            # At a shared corner the ground query may pick a triangle in
            # any of four cells. Use only its height to seal the outer lip
            # and ward spires. Measure grade inside both halves of this cell.
            if any(not land.on_surface(x+a, y+b)
                   for a, b in ((0, 0), (half, half), (-half, half), (half, -half), (-half, -half))):
                rim.add((i, j))
                continue
            if land.trunk(x, y):
                continue
            for d in (-GRID/6, GRID/6):
                hit = land.ground(x+d, y+d)
                if hit is None:
                    raise ValueError(f"Missing terrain inside cell ({x}, {y})")
                if hit[1] < MIN_WALK_NORMAL_Z:
                    # The north spring drops vertically underneath the skull.
                    # Never silently build a wall across an open bank.
                    if not (768 < y < 896 and abs(x) < 384):
                        raise ValueError(f"Steep playable slope at ({x}, {y}), normal Z {hit[1]:.3f}")
                    rim.add((i, j))
                    break
            else:
                walk.add((i, j))

    start = cell(*cfg["commander"][:2])
    if start not in walk:
        raise ValueError("The highland deployment must be on open ground")
    todo = deque([start])
    walk.remove(start)
    connected = {start}
    while todo:
        i, j = todo.popleft()
        for nxt in ((i-1, j), (i+1, j), (i, j-1), (i, j+1)):
            if nxt in walk:
                connected.add(nxt)
                walk.remove(nxt)
                todo.append(nxt)
    rim.update(walk)
    locations = [(p[0], p[1]) for p in (cfg["commander"], *cfg["spawns"])]
    for x, y in (*OUTPOSTS, (0, 0), *locations):
        if any(cell(x + a, y + b) not in connected for a in (-40, 40) for b in (-40, 40)):
            raise ValueError(f"Unreachable spawn or former outpost clearing on the highland at ({x}, {y})")
    for x in range(-448, 449, 64):
        if any(cell(x, .19*x+dy) not in connected for dy in (-64, 0, 64)):
            raise ValueError(f"Main ford is obstructed at x={x}")
    # A path via the mid stairs is insufficient. Require a direct crossing
    # from the southern bone trail to the opposite bank above the falls.
    for y in (-928, -992, -1056):
        for x in range(-480, 353, GRID):
            if cell(x, y) not in connected:
                raise ValueError(f"Southern river crossing is obstructed at ({x}, {y})")
    # Rectangles follow the same 64-unit cell inset as Tavern. Exclude the
    # plateau's tree cells here, so one trunk has exactly one blocker.
    faces = []
    for x, y in land.trees:
        z = DECK + offset(x, y)
        faces.extend(ot.make_cuboid_poly_faces(x - 32.5, x + 32.5, y - 32.5, y + 32.5,
                                               z - 32, z + 160, "materials/tools/toolsskip.vmat"))
    for i, j in sorted(rim):
        if (i, j) not in rim:
            continue
        right, top = i + 1, j + 1
        while (right, j) in rim:
            right += 1
        while all((col, top) in rim for col in range(i, right)):
            top += 1
        for col in range(i, right):
            for row in range(j, top):
                rim.remove((col, row))
        faces.extend(ot.make_cuboid_poly_faces(i*GRID+2, right*GRID-2, j*GRID+2, top*GRID-2, -64, 768, clip))
    return faces, len(connected)


def add_lair(doc, ids, arena, config, entities, meshes):
    from lair import add_lair_dressing
    from lair_banks import add_banks, add_river_banks
    from lair_chasm import add_chasm
    from lair_falls import add_falls
    from lair_ruins import add_ruins

    source = dc.read_dmx_v9(SOURCE)
    previous = ot._GROUND_Z_BUCKETS
    try:
        land = Highland(config, source)
        count = _bake_blend(land, entities)
        _camp_assets(source, land, config, entities)
        clips, cells = _navigation(land, config, arena["materials"]["clip"])
        indices = _overlays(source, land, doc, ids)
        for tag, faces in (("sl_triangle_highlands", land.land), ("sl_triangle_edges", clips)):
            idx = dc.add_cmap_mesh_from_polys(doc, ids, faces, {
                "name": tag, "physicsType": "default", "disableShadows": 1, "renderToCubemaps": 0,
            })
            if idx is None:
                raise ValueError(f"Missing collision surface for {tag}")
            indices.append(idx)
        indices.extend(add_chasm(doc, ids, arena, entities, land.contour()))
        indices.extend(add_streams(doc, ids, land))
        add_banks(entities, land.ground, land.blocked, config)
        add_river_banks(entities, land.ground, land.blocked, config)
        indices.extend(add_falls(doc, ids, arena, entities, land.contour(), land.ground))
        add_ruins(entities, land.ground, land.blocked)
        indices.extend(add_lair_dressing(doc, ids, arena, config, entities, land.ground, land.blocked))
        if any("outpost" in str(e.properties).lower() for e in entities):
            raise ValueError("A former outpost dependency survived the crop")
        print(f"[stamina_lab] Twin highlands: {count} terrain faces, {len(land.trees)} trees, "
              f"2 ward cliffs, 0 outposts, {cells} connected cells, {len(entities)} map entities", flush=True)
        return indices
    finally:
        ot._GROUND_Z_BUCKETS = previous
