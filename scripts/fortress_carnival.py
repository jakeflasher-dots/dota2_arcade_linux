"""Build Stage 2 (Fortress) from nested `maps/my_last_hit.vpk` reskinned in Dark Carnival cosmetics.

Ingests strictly the 39 authoritative `n0_lr0_*` worldnode assets (14,336 terrain blend polys across
11 desert materials and 2 vertex formats), bit-exact `my_last_hit.gnv` navigation (`94x70`), and
117 `ent_dota_tree` / `my_last_hit.trm` trunks recentered by `(+128, +384, 0)` onto Stage 2's local
coordinate frame (`[-3008..+3008] x [-2240..+2240]`, river `Z = 0`, plateaus & Heart pads `Z = 128`).
"""
from __future__ import annotations

from collections import defaultdict, deque
from math import floor, hypot, sqrt
from pathlib import Path
import struct
from typing import Any

from arcade_linux.mapgen import map_helpers as ot
from arcade_linux.mapgen import dmx_v9_codec as dc
from arcade_linux.mapgen import home_sanctuary_vmap as hs

ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = ROOT.parents[1]
UNPACKED = REPO_ROOT / "research" / "unpacked" / "3754979273_my_last_hit" / "maps"
VMAP_SRC = UNPACKED / "my_last_hit.vmap"
GNV_SRC = UNPACKED / "my_last_hit.gnv"
TRM_SRC = UNPACKED / "my_last_hit.trm"
WORLDNODES_DIR = UNPACKED / "my_last_hit" / "worldnodes"

MODEL_DIR = "models/ot_terrains/sl_fortress"
RECENTER_X = 128.0
RECENTER_Y = 384.0
GRID = 64
RIVER_WATER_Z = 16.0
SKIRT_CLIP_Z = -768.0
EXPECTED_TERRAIN_POLYS = 14336
EXPECTED_TREE_COUNT = 117

# 11/11 Desert -> Dark Carnival multiblend.vfx material remap (all 10 targets verified in pak01_dir.vpk).
TERRAIN_BLEND_REMAP: dict[str, str] = {
    "materials/blends/radiant_desert_000.vmat":
        "materials/blends/carnival/mod_radiant_carnival_000.vmat",
    "materials/blends/mod_radiant_path_destruction_000.vmat":
        "materials/blends/carnival/mod_radiant_carnival_000.vmat",
    "materials/blends/radiant_desert_path_000.vmat":
        "materials/blends/carnival/mod_radiant_carnival_path_000.vmat",
    "materials/blends/radiant_desert_path_003.vmat":
        "materials/blends/carnival/mod_radiant_carnival_path_001.vmat",
    "materials/blends/radiant_desert_riverbed_path_000.vmat":
        "materials/blends/carnival/mod_radiant_carnival_riverbed_path_000.vmat",
    "materials/blends/dire_desert_000.vmat":
        "materials/blends/carnival/mod_dire_carnival_000.vmat",
    "materials/blends/dire_desert_path_000.vmat":
        "materials/blends/carnival/mod_dire_carnival_path_000.vmat",
    "materials/blends/dire_desert_path_cracked_000.vmat":
        "materials/blends/carnival/mod_dire_carnival_path_cracked_000.vmat",
    "materials/blends/dire_desert_riverbed_path_000.vmat":
        "materials/blends/carnival/mod_dire_carnival_riverbed_path_000.vmat",
    "materials/blends/radiant_dire_desert_001.vmat":
        "materials/blends/carnival/mod_radiant_dire_carnival_000.vmat",
    "materials/blends/radiant_dire_desert_path_001.vmat":
        "materials/blends/carnival/mod_radiant_dire_carnival_path_000.vmat",
}

# Verified Carnival _inspector trees with measured native heights (normalized to authentic Dota tree scale).
RADIANT_TREES: tuple[tuple[str, float, float], ...] = (
    ("models/props_carnival/carnival_radiant_trees/carnival_tree_radiant_1_inspector.vmdl", 1201.9, 0.27),
    ("models/props_carnival/carnival_radiant_trees/carnival_tree_radiant_2_inspector.vmdl", 1144.4, 0.25),
    ("models/props_carnival/carnival_radiant_trees/carnival_tree_radiant_3_inspector.vmdl", 1174.1, 0.27),
    ("models/props_carnival/carnival_radiant_trees/carnival_tree_radiant_4_inspector.vmdl", 1110.7, 0.30),
    ("models/props_carnival/carnival_radiant_trees/carnival_tree_radiant_1_lights_inspector.vmdl", 1201.9, 0.27),
    ("models/props_carnival/carnival_radiant_trees/carnival_tree_radiant_2_lights_inspector.vmdl", 1144.4, 0.25),
    ("models/props_carnival/carnival_radiant_trees/carnival_tree_radiant_3_lights_inspector.vmdl", 1174.1, 0.27),
    ("models/props_carnival/carnival_radiant_trees/carnival_tree_radiant_4_lights_inspector.vmdl", 1110.7, 0.30),
)
DIRE_TREES: tuple[tuple[str, float, float], ...] = (
    ("models/props_carnival/carnival_dire_trees/carnival_tree_dire_1_inspector.vmdl", 1187.3, 0.26),
    ("models/props_carnival/carnival_dire_trees/carnival_tree_dire_2_inspector.vmdl", 1047.8, 0.33),
    ("models/props_carnival/carnival_dire_trees/carnival_tree_dire_3_inspector.vmdl", 1093.9, 0.26),
    ("models/props_carnival/carnival_dire_trees/carnival_tree_dire_4_inspector.vmdl", 1047.3, 0.34),
    ("models/props_carnival/carnival_dire_trees/carnival_tree_dire_6_inspector.vmdl", 1187.3, 0.26),
    ("models/props_carnival/carnival_dire_trees/carnival_tree_dire_2_lights_inspector.vmdl", 1047.8, 0.30),
    ("models/props_carnival/carnival_dire_trees/carnival_tree_dire_lights_1_inspector.vmdl", 1187.3, 0.25),
)

CARNIVAL_BUSHES: tuple[str, ...] = (
    "models/props_carnival/carnival_nature/carnival_bush_01.vmdl",
    "models/props_carnival/carnival_nature/carnival_bush_02.vmdl",
    "models/props_carnival/carnival_nature/carnival_lavender_bush_group.vmdl",
)
CARNIVAL_FLOWERS: tuple[str, ...] = (
    "models/props_carnival/carnival_nature/carnival_bigflower.vmdl",
    "models/props_carnival/carnival_nature/carnival_flytrap.vmdl",
    "models/props_carnival/carnival_nature/carnival_lavender_bush_group.vmdl",
)
CARNIVAL_RAD_ROCKS: tuple[str, ...] = (
    "models/props_carnival/carnival_radiant_rocks/carnival_radiant_rock1.vmdl",
    "models/props_carnival/carnival_radiant_rocks/carnival_radiant_rock2.vmdl",
    "models/props_carnival/carnival_radiant_rocks/carnival_radiant_rock3.vmdl",
    "models/props_carnival/carnival_radiant_rocks/carnival_radiant_rock4.vmdl",
)
CARNIVAL_DIRE_ROCKS: tuple[str, ...] = (
    "models/props_carnival/carnival_dire_rocks/carnival_dire_rock1_1.vmdl",
    "models/props_carnival/carnival_dire_rocks/carnival_dire_rock1_2.vmdl",
    "models/props_carnival/carnival_dire_rocks/carnival_dire_rock2.vmdl",
    "models/props_carnival/carnival_dire_rocks/carnival_dire_rock3.vmdl",
)

# 1:1 bbox-verified mapping for temple_stairs001_0_draw0..9 -> Dark Carnival ramp/curb models.
STAIRS_DRAW_REMAP: dict[str, tuple[str, str]] = {
    "draw0": ("models/props_carnival/carnival_ramps/models/carnival_ramp_wall_sngl_001a.vmdl", "220 212 228"),
    "draw1": ("models/props_carnival/carnival_ramps/models/carnival_ramp_int_cntr_001a.vmdl", "220 212 228"),
    "draw2": ("models/props_carnival/carnival_ramps/models/carnival_ramp_ext_cntr_001b.vmdl", "220 212 228"),
    "draw3": ("models/props_carnival/carnival_ramps/models/carnival_ramp_ext_cntr_001a1.vmdl", "220 212 228"),
    "draw4": ("models/props_carnival/carnival_ramps/models/carnival_ramp_int_cntr_001c.vmdl", "220 212 228"),
    "draw5": ("models/props_structures/stair_step001.vmdl", "134 122 146"),
    "draw6": ("models/props_structures/stair_step002.vmdl", "134 122 146"),
    "draw7": ("models/props_structures/stair_step003.vmdl", "134 122 146"),
    "draw8": ("models/props_structures/stair_step004.vmdl", "134 122 146"),
    "draw9": ("models/props_structures/stair_step005.vmdl", "134 122 146"),
}

# Authoritative terrain blend worldnode DMX files strictly from nested maps/my_last_hit.vpk.
AUTHORITATIVE_TERRAIN_DMX: tuple[str, ...] = (
    "n0_lr0_agg_merge_dire_desert_path_000_0_meshset_0.dmx",
    "n0_lr0_agg_merge_mod_radiant_path_destruction_000_0_meshset_0.dmx",
    "n0_lr0_agg_merge_mod_radiant_path_destruction_000_1_meshset_0.dmx",
    "n0_lr0_agg_merge_radiant_desert_000_0_meshset_0.dmx",
    "n0_lr0_agg_merge_radiant_desert_path_000_0_meshset_0.dmx",
    "n0_lr0_agg_merge_radiant_desert_path_003_0_meshset_0.dmx",
    "n0_lr0_agg_merge_radiant_desert_riverbed_path_000_0_meshset_0.dmx",
    "n0_lr0_agg_merge_radiant_dire_desert_001_0_meshset_0.dmx",
    "n0_lr0_agg_merge_radiant_dire_desert_path_001_0_meshset_0.dmx",
    "n0_lr0_c0_s_cb_b_mesh_worldspace_texture_blend_meshset_0.dmx",
    "n0_lr0_c1_s_cb_b_mesh_worldspace_texture_blend_meshset_0.dmx",
    "n0_lr0_c2_s_cb_b_mesh_worldspace_texture_blend_meshset_0.dmx",
    "n0_lr0_c3_s_cb_b_mesh_meshset_0.dmx",
    "n0_lr0_c3_s_cb_b_mesh_worldspace_texture_blend_meshset_0.dmx",
    "n0_lr0_c4_s_cb_b_mesh_meshset_0.dmx",
)


def inputs() -> list[Path]:
    return [
        VMAP_SRC,
        GNV_SRC,
        TRM_SRC,
        *(WORLDNODES_DIR / name for name in AUTHORITATIVE_TERRAIN_DMX),
    ]


def outputs() -> list[Path]:
    base = ROOT / "content" / MODEL_DIR
    return [
        base / "terrain_carnival_0.dmx",
        base / "terrain_carnival_0.vmdl",
        base / "terrain_carnival_1.dmx",
        base / "terrain_carnival_1.vmdl",
    ]


def _interp_attr(a: Any, b: Any, t: float) -> Any:
    if isinstance(a, tuple) and isinstance(b, tuple):
        return tuple(u + (v - u) * t for u, v in zip(a, b, strict=True))
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return a + (b - a) * t
    return a


def _clip_z_min(
    poly: list[tuple[tuple[float, float, float], dict[str, Any]]],
    z_min: float,
) -> list[tuple[tuple[float, float, float], dict[str, Any]]]:
    """Clip a 3D polygon with interpolated corner attributes to `z >= z_min`."""
    n = len(poly)
    if n < 3:
        return []
    dists = [p[0][2] - z_min for p in poly]
    if all(d >= -1e-5 for d in dists):
        return poly
    if all(d < -1e-5 for d in dists):
        return []
    out: list[tuple[tuple[float, float, float], dict[str, Any]]] = []
    for i in range(n):
        j = (i + 1) % n
        p1, a1 = poly[i]
        p2, a2 = poly[j]
        d1, d2 = dists[i], dists[j]
        in1, in2 = d1 >= -1e-5, d2 >= -1e-5
        if in1:
            out.append((p1, a1))
        if in1 != in2:
            denom = d1 - d2
            t = 0.0 if abs(denom) < 1e-9 else max(0.0, min(1.0, d1 / denom))
            px = p1[0] + (p2[0] - p1[0]) * t
            py = p1[1] + (p2[1] - p1[1]) * t
            pz = z_min
            attr = {k: _interp_attr(a1[k], a2[k], t) for k in a1}
            out.append(((px, py, pz), attr))
    return out if len(out) >= 3 else []


def _poly_normal(pts: list[tuple[float, float, float]]) -> tuple[float, float, float]:
    ax, ay, az = pts[0]
    bx, by, bz = pts[1]
    cx, cy, cz = pts[2]
    nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay)
    ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az)
    nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    length = sqrt(nx * nx + ny * ny + nz * nz)
    if length < 1e-9:
        return (0.0, 0.0, 0.0)
    return (nx / length, ny / length, nz / length)


def _fortress_light(arena: dict[str, Any]) -> dict[str, str]:
    """Authentic dota_carnival.vpk twilight lighting isolated cleanly to Stage 2."""
    map_name = str(arena["map"]["name"])
    sky_mat = str(arena["materials"]["skybox"])
    kv: dict[str, str] = {
        "targetname": "sl_fortress_light",
        "inner_radius": "3600",
        "outer_radius": "4100",
        "weather_type": "0",
        "height_fog_type": "0",
        "height_fog_max_z": "64.0",
        "height_fog_falloff": "1.0",
        "height_fog_textureopacity": f"maps/{map_name}/fog_opacity_map.vtex",
        "fog_flow_map_texture": f"maps/{map_name}/fog_flow_map.vtex",
        "water_flow_map_texture": f"maps/{map_name}/water_flow_map.vtex",
    }
    for period in ("day", "night"):
        kv.update({
            f"color_{period}": "249 223 235 255",
            f"light_scale_{period}": "5",
            f"light_direction_{period}": "45 345 0",
            f"ambient_color_{period}": "88 73 115 255",
            f"ambient_scale_{period}": "5",
            f"ambient_direction_{period}": "0 5 0",
            f"shadow_color_{period}": "101 112 132 255",
            f"shadow_secondary_color_{period}": "179 155 207 255",
            f"shadow_scale_{period}": "2.5",
            f"shadow_ground_scale_{period}": "2.5",
            f"specular_color_{period}": "179 178 184 255",
            f"specular_power_{period}": "-1",
            f"specular_direction_{period}": "70 340 0",
            f"fog_color_{period}": "185 148 158",
            f"fog_start_{period}": "1500",
            f"fog_end_{period}": "3500",
            f"fow_darkess_{period}": "0",
            f"skybox_material_{period}": sky_mat,
            f"skybox_tint_color_{period}": "185 162 212 255",
            f"height_fog_color_{period}": "138 146 176 0",
            f"height_fog_density_{period}": "0",
        })
    return kv


def _bake_terrain_and_ground(
    doc: Any,
    ids: Any,
    entities: list[hs.SanctuaryEntitySpec],
) -> tuple[list[int], int, int, int]:
    """Remap all 11 terrain blends to Dark Carnival, emit walkable toolsclip ground & river water."""
    # Guard against stale worldnodes in the unpack directory.
    stale_nodes = [
        p.name for p in WORLDNODES_DIR.glob("*.dmx")
        if p.name.startswith("node000_") or "overlay" in p.name or "water_desert" in p.name
    ]
    if stale_nodes:
        raise ValueError(f"Stale worldnodes detected in {WORLDNODES_DIR}: {stale_nodes[:5]}")

    buckets: dict[tuple[tuple[str, ...], tuple[tuple[str, int], ...]], dict[str, list]] = {}
    ground_faces: list[dc.ExtractedPolyFace] = []
    water_faces: list[dc.ExtractedPolyFace] = []
    total_blend_polys = 0
    flipped_count = 0
    seen_source_mats: set[str] = set()

    for filename in AUTHORITATIVE_TERRAIN_DMX:
        dmx_path = WORLDNODES_DIR / filename
        if not dmx_path.is_file():
            raise ValueError(f"Missing authoritative my_last_hit worldnode DMX: {dmx_path}")
        dmx_doc = dc.read_dmx_v9(dmx_path)
        for sub in dc.extract_dme_model_submeshes(dmx_doc):
            fmt_key = (tuple(sub.vertex_format), tuple(sorted(sub.stream_types.items())))
            for src_mat, polys in sub.mat_polygons.items():
                if src_mat not in TERRAIN_BLEND_REMAP:
                    raise ValueError(f"Unexpected non-blend material {src_mat!r} in {filename}")
                seen_source_mats.add(src_mat)
                dst_mat = TERRAIN_BLEND_REMAP[src_mat]
                mat_map = buckets.setdefault(fmt_key, defaultdict(list))
                is_skirt = "destruction" in src_mat
                for poly in polys:
                    total_blend_polys += 1
                    recentered = [
                        ((p[0] + RECENTER_X, p[1] + RECENTER_Y, p[2]), attr)
                        for p, attr in poly
                    ]
                    # Visual terrain mesh: clip canyon drop-off cleanly at Z = -768.
                    vis_poly = _clip_z_min(recentered, SKIRT_CLIP_Z)
                    if vis_poly:
                        mat_map[dst_mat].append(vis_poly)

                    # Walkable ground CMapMesh strictly from the 11 terrain blends (Z >= -16, |nz| >= 0.5).
                    pts = [p for p, _ in recentered]
                    if max(p[2] for p in pts) >= -16.0:
                        _, _, nz = _poly_normal(pts)
                        if abs(nz) >= 0.5:
                            walk_pts = list(reversed(pts)) if nz < 0.0 else pts
                            if nz < 0.0:
                                flipped_count += 1
                            corners = [
                                (
                                    p,
                                    {
                                        "uv0": (p[0] / 128.0, -p[1] / 128.0),
                                        "uv1": (0.0, 0.0),
                                        "normal": (0.0, 0.0, 1.0),
                                        "tangent": (1.0, 0.0, 0.0, 1.0),
                                        "tint": (1.0, 1.0, 1.0, 1.0),
                                        "blend0": (0.0, 0.0, 0.0, 0.0),
                                    },
                                )
                                for p in walk_pts
                            ]
                            ground_faces.append(
                                dc.ExtractedPolyFace(
                                    corners=corners,
                                    material="materials/tools/toolsclip.vmat",
                                    tex_scale=(0.25, 0.25),
                                    axis_u=(1.0, 0.0, 0.0, 0.0),
                                    axis_v=(0.0, -1.0, 0.0, 0.0),
                                    face_flags=0,
                                    lightmap_bias=0,
                                )
                            )

                    # Clipped non-colliding Carnival river water (Z = 16.0 over non-skirt ground_z < 16).
                    if not is_skirt:
                        zmin = min(p[2] for p in pts)
                        if -32.0 <= zmin < RIVER_WATER_Z:
                            _, _, nz = _poly_normal(pts)
                            wpts = list(reversed(pts)) if nz < 0.0 else pts
                            wcorners = []
                            for x, y, _ in wpts:
                                uv = (-y / 30720.0, -x / 30720.0)
                                wcorners.append((
                                    (x, y, RIVER_WATER_Z),
                                    {
                                        "uv0": uv,
                                        "uv1": uv,
                                        "normal": (0.0, 0.0, 1.0),
                                        "tangent": (0.0, -1.0, 0.0, -1.0),
                                        "tint": (0.0, 0.0, 0.0, 0.0),
                                        "blend0": (0.0, 0.0, 0.0, 0.0),
                                    },
                                ))
                            water_faces.append(
                                dc.ExtractedPolyFace(
                                    corners=wcorners,
                                    material="materials/water/water_carnival_000.vmat",
                                    tex_scale=(0.25, 0.25),
                                    axis_u=(1.0, 0.0, 0.0, 0.0),
                                    axis_v=(0.0, -1.0, 0.0, 0.0),
                                    face_flags=0,
                                    lightmap_bias=0,
                                )
                            )

    if total_blend_polys != EXPECTED_TERRAIN_POLYS:
        raise ValueError(
            f"Expected exactly {EXPECTED_TERRAIN_POLYS} authoritative terrain blend polys, got {total_blend_polys}"
        )
    if seen_source_mats != set(TERRAIN_BLEND_REMAP):
        raise ValueError(f"Missing terrain blend materials: {sorted(set(TERRAIN_BLEND_REMAP) - seen_source_mats)}")
    if len(buckets) != 2:
        raise ValueError(f"Expected 2 authoritative vertex formats, got {len(buckets)}")

    # Order deterministic: vertex-painted Format 0 first, plain Format 1 second.
    ordered_buckets = sorted(
        buckets.items(),
        key=lambda item: (0 if "VertexPaintBlendParams$0" in item[0][0] else 1, item[0][0]),
    )
    out_dir = ROOT / "content" / MODEL_DIR
    out_dir.mkdir(parents=True, exist_ok=True)
    for b_idx, ((vfmt, stypes_items), mat_map) in enumerate(ordered_buckets):
        stem = f"terrain_carnival_{b_idx}"
        model_dmx = dc.build_dme_model_dmx(f"sl_fortress_{b_idx}", vfmt, dict(stypes_items), mat_map)
        if model_dmx is None:
            raise ValueError(f"Empty Carnival terrain bucket {stem}")
        dmx_out = out_dir / f"{stem}.dmx"
        vmdl_out = out_dir / f"{stem}.vmdl"
        dc.write_dmx_v9(dmx_out, model_dmx)
        hs.write_text_if_changed(vmdl_out, dc.format_simple_vmdl(f"{MODEL_DIR}/{stem}.dmx"))
        entities.append(hs.make_entity_spec("prop_static", (0.0, 0.0, 0.0), {
            "model": f"{MODEL_DIR}/{stem}.vmdl",
            "solid": "0",
            "baketoworld": "1",
            "rendercolor": "255 255 255",
            "renderamt": "255",
            "renderwithdynamic": "0",
            "disableinlowquality": "0",
        }))

    # Patch the single walkable plateau-lip GNV cell raw (-352, -1376) -> local (-224, -992) at Z=128
    # (all surrounding plateau neighbors are Z=128) AND add the Z=-2.0 full-arena bedrock safety slab.
    ground_faces.extend(
        ot.make_cuboid_poly_faces(-256.0, -192.0, -1024.0, -960.0, 112.0, 128.0, "materials/tools/toolsclip.vmat")
    )
    ground_faces.extend(
        ot.make_cuboid_poly_faces(-3008.0, 3008.0, -2240.0, 2240.0, -18.0, -2.0, "materials/tools/toolsclip.vmat")
    )

    indices: list[int] = []
    ground_idx = dc.add_cmap_mesh_from_polys(doc, ids, ground_faces, {
        "name": "sl_fortress_ground",
        "physicsType": "default",
        "disableShadows": 1,
        "renderToCubemaps": 0,
    })
    if ground_idx is None:
        raise ValueError("Failed to emit sl_fortress_ground CMapMesh")
    indices.append(ground_idx)

    water_idx = dc.add_cmap_mesh_from_polys(doc, ids, water_faces, {
        "name": "sl_fortress_river",
        "physicsType": "none",
        "disableShadows": 1,
        "renderToCubemaps": 0,
    })
    if water_idx is None:
        raise ValueError("Failed to emit sl_fortress_river CMapMesh")
    indices.append(water_idx)

    return indices, total_blend_polys, flipped_count, len(water_faces)


def _load_trm_coords() -> set[tuple[int, int]]:
    raw = TRM_SRC.read_bytes()
    if len(raw) < 65 or raw[:4] != b"trmp":
        raise ValueError(f"Unexpected tree map header in {TRM_SRC}")
    count = (len(raw) - 65) // 12
    coords: set[tuple[int, int]] = set()
    for i in range(count):
        tx, ty, _flags = struct.unpack_from("<iii", raw, 65 + i * 12)
        coords.add((tx, ty))
    return coords


def _add_trees_and_props(
    vmap_doc: Any,
    entities: list[hs.SanctuaryEntitySpec],
) -> tuple[list[tuple[float, float, float]], int]:
    """Convert all 117 trees to Carnival _inspector props + FoW blockers and reskin desert props."""
    trm_coords = _load_trm_coords()
    trees: list[tuple[float, float, float]] = []
    prop_count = 0

    for el in vmap_doc.elements:
        if el.type_name != "CMapEntity":
            continue
        raw_props = vmap_doc.elements[el.attrs["entity_properties"][1]].attrs
        kv = {k: v for k, (_, v) in raw_props.items()}
        cls = kv.get("classname", "")
        rx, ry, rz = el.attrs["origin"][1]
        angles = el.attrs["angles"][1]
        scales = el.attrs["scales"][1]
        lx, ly, lz = rx + RECENTER_X, ry + RECENTER_Y, rz
        is_rad = (lx + ly) < -128.0
        key = ot._mix32(round(lx / 32.0) * 193 + round(ly / 32.0) * 419)

        if cls == "ent_dota_tree":
            if (round(rx), round(ry)) not in trm_coords:
                raise ValueError(f"ent_dota_tree at raw ({rx}, {ry}) missing from my_last_hit.trm")
            palette = RADIANT_TREES if is_rad else DIRE_TREES
            # ~30% lighted trees, 70% dark silhouette trees for moody Dark Carnival twilight.
            if (key % 10) < 3:
                sub_pal = [t for t in palette if "lights" in t[0]]
            else:
                sub_pal = [t for t in palette if "lights" not in t[0]]
            mdl, base_h, spread = sub_pal[(key >> 4) % len(sub_pal)]
            var = 0.90 + ((key >> 10) % 21) * 0.01
            target_h = (255.0 if is_rad else 270.0) * var
            sx = sy = spread * var
            sz = target_h / base_h
            entities.append(hs.make_entity_spec(
                "prop_static",
                (lx, ly, lz - 5.0),
                {
                    "model": mdl,
                    "solid": "0",
                    "baketoworld": "1",
                    "rendercolor": "244 232 246" if is_rad else "222 210 228",
                    "disableshadows": "0",
                },
                angles=(0.0, float((key >> 16) % 360), 0.0),
                scales=(sx, sy, sz),
            ))
            entities.append(hs.make_entity_spec("ent_fow_blocker_node", (lx, ly, lz + 64.0), {}))
            trees.append((lx, ly, lz))
            continue

        if cls not in ("prop_static", "prop_dynamic_clientside"):
            continue

        mdl = kv.get("model", "")
        if not mdl:
            continue

        # Terrain chunks & water bowls already handled in _bake_terrain_and_ground.
        if "n0_lr0_agg_merge_" in mdl or "n0_lr0_c" in mdl:
            continue

        # Strictly strip fountains, lightrays, radiant tower base, floating/fountain oak leaves,
        # dry-riverbed decals, and desert heat haze.
        if any(skip in mdl for skip in (
            "fountain_radiant_00",
            "fountain_dire_00",
            "radiant_lightrays",
            "radiant_tower_base002",
            "tree_oak_leaves_05",
            "tree_oak_leaves_08",
            "water_edges_",
            "vapors_white_001",
        )):
            continue

        out_mdl = ""
        out_tint = "230 220 236"
        out_scales = scales
        out_angles = angles
        out_z = lz
        shadow = "1"
        lamp_fx_dz: float | None = None

        if "ramp_int_lft_001a" in mdl:
            out_mdl = "models/props_carnival/carnival_ramps/models/carnival_ramp_int_lft_001a.vmdl"
            out_tint = "220 212 228"
            shadow = "0"
        elif "ramp_int_rt_001a" in mdl:
            out_mdl = "models/props_carnival/carnival_ramps/models/carnival_ramp_int_rt_001a.vmdl"
            out_tint = "220 212 228"
            shadow = "0"
        elif "agg_prop_temple_stairs001_" in mdl:
            draw_tag = Path(mdl).stem.split("_")[-1]
            if draw_tag in STAIRS_DRAW_REMAP:
                out_mdl, out_tint = STAIRS_DRAW_REMAP[draw_tag]
                shadow = "0" if draw_tag in ("draw0", "draw1", "draw2", "draw3", "draw4") else "1"
        elif "agg_prop_bush_tintable_01_" in mdl or "agg_prop_desert_leafy_succulent01_" in mdl:
            out_mdl = CARNIVAL_BUSHES[key % len(CARNIVAL_BUSHES)]
            out_tint = "220 214 236" if is_rad else "188 172 204"
            out_scales = tuple(s * 0.92 for s in scales)
        elif "agg_prop_flowers_02_" in mdl or "agg_prop_desert_thorns01_" in mdl:
            out_mdl = CARNIVAL_FLOWERS[key % len(CARNIVAL_FLOWERS)]
            out_tint = "235 220 245" if is_rad else "200 176 212"
            out_scales = tuple(s * 0.9 for s in scales)
        elif "agg_prop_stone_wall002_" in mdl:
            out_mdl = "models/props_carnival/carnival_base_walls/carnival_base_wall_1.vmdl"
            out_tint = "218 206 226"
            shadow = "0"
        elif "agg_prop_stone_wall003_" in mdl:
            out_mdl = "models/props_carnival/carnival_base_walls/carnival_base_wall_2.vmdl"
            out_tint = "218 206 226"
            shadow = "0"
        elif "agg_prop_cliff_wall002_" in mdl:
            out_mdl = (CARNIVAL_RAD_ROCKS if is_rad else CARNIVAL_DIRE_ROCKS)[key % 4]
            out_tint = "190 178 205"
            shadow = "0"
        elif "agg_prop_ground_rock001_" in mdl:
            out_mdl = (CARNIVAL_RAD_ROCKS if is_rad else CARNIVAL_DIRE_ROCKS)[key % 4]
            out_tint = "185 174 198"
        elif "agg_prop_river_rocks001_" in mdl:
            out_mdl = "models/props_nature/river_rocks001.vmdl"
            out_tint = "132 126 148"
        elif "agg_prop_campfire_rocks001_" in mdl:
            out_mdl = "models/props_nature/campfire_rocks001.vmdl"
            out_tint = "136 126 150"
        elif "agg_prop_bones_tintable_002_" in mdl:
            out_mdl = "models/props_bones/bones_tintable_002.vmdl"
            out_tint = "172 160 184"
        elif "agg_prop_statue001_" in mdl:
            out_mdl = "models/props_carnival/carnival_wolfstatue/carnival_wolfstatue.vmdl"
            out_tint = "232 222 240"
            out_scales = (1.05, 1.05, 1.05)
            shadow = "0"
        elif "agg_prop_temple_column001b_" in mdl:
            out_mdl = "models/props_carnival/carnival_roshpit_radiant/carnival_roshpit_radiant_wood_pillar_01.vmdl"
            out_tint = "230 218 232"
            shadow = "0"
        elif "agg_prop_temple_obelisk001_" in mdl:
            out_mdl = "models/props_carnival/carnival_dire_fountain/carnival_dire_fountain_pillar.vmdl"
            out_tint = "224 210 232"
            shadow = "0"
        elif "agg_prop_tent_dk_color_" in mdl:
            out_mdl = "models/props_carnival/carnival_wagon_1/carnival_wagon_1.vmdl"
            out_tint = "235 225 235"
            out_scales = (0.85, 0.85, 0.85)
            shadow = "0"
        elif "agg_prop_urn001_" in mdl:
            out_mdl = "models/props_carnival/carnival_lanterns/carnival_urn.vmdl"
            out_tint = "240 228 238"
            lamp_fx_dz = 140.0
            shadow = "0"
        elif "agg_prop_urn002_" in mdl or "agg_prop_urn002b_" in mdl:
            out_mdl = (
                "models/props_carnival/carnival_lanterns/carnival_lantern_radiant.vmdl"
                if is_rad
                else "models/props_carnival/carnival_lanterns/carnival_lantern_dire.vmdl"
            )
            out_tint = "242 232 242"
            lamp_fx_dz = 110.0
            shadow = "0"
        elif "banner_radiant" in mdl:
            out_mdl = "models/props_carnival/carnival_banner/carnival_banner_radiant.vmdl"
            out_scales = (0.85, 0.85, 0.85)
            out_tint = "245 238 250"
            shadow = "0"
        elif "banner_dire_small" in mdl:
            out_mdl = "models/props_carnival/carnival_banner/carnival_banner_dire.vmdl"
            out_scales = (0.85, 0.85, 0.85)
            out_tint = "240 226 238"
            shadow = "0"
        elif "cattails001" in mdl:
            out_mdl = "models/props_carnival/carnival_nature/carnival_lily_pads_model.vmdl"
            out_z = RIVER_WATER_Z + 0.5
            out_tint = "220 214 236"
        elif "web_dire_" in mdl or "neutral_creep_camp001e" in mdl:
            out_mdl = mdl
            out_tint = "168 152 184"
        else:
            continue

        entities.append(hs.make_entity_spec(
            "prop_static",
            (lx, ly, out_z),
            {
                "model": out_mdl,
                "solid": "0",
                "baketoworld": "1",
                "rendercolor": out_tint,
                "disableshadows": shadow,
            },
            angles=out_angles,
            scales=out_scales,
        ))
        prop_count += 1
        if lamp_fx_dz is not None:
            entities.append(hs.make_entity_spec("info_particle_system", (lx, ly, out_z + lamp_fx_dz), {
                "effect_name": "maps/carnival_assets/lamp_carnival_tintable_f.vpcf",
                "start_active": "1",
                "snapshot_file": "",
            }))

    if len(trees) != EXPECTED_TREE_COUNT:
        raise ValueError(f"Expected {EXPECTED_TREE_COUNT} trees from my_last_hit.vmap, got {len(trees)}")

    # Add curated Dark Carnival twilight stringlights, river lily pads, and ambient fireflies
    # strictly outside walkable mid-lane sightlines.
    for pos, yaw, mdl in (
        ((-1560.0, -1380.0, 128.0), 45.0, "models/props_carnival/carnival_stringlights/carnival_radiant_stringlights_02.vmdl"),
        ((1260.0, 1260.0, 128.0), 225.0, "models/props_carnival/carnival_stringlights/carnival_dire_stringlights_02.vmdl"),
        ((-640.0, 384.0, RIVER_WATER_Z + 0.5), 25.0, "models/props_carnival/carnival_nature/carnival_lily_pads_model.vmdl"),
        ((128.0, -256.0, RIVER_WATER_Z + 0.5), 140.0, "models/props_carnival/carnival_nature/carnival_lily_pads_model.vmdl"),
    ):
        entities.append(hs.make_entity_spec(
            "prop_static",
            pos,
            {"model": mdl, "solid": "0", "baketoworld": "1", "rendercolor": "240 232 246", "disableshadows": "1"},
            angles=(0.0, yaw, 0.0),
        ))
        prop_count += 1

    for fx_pos, fx_name in (
        ((-1472.0, -1152.0, 164.0), "particles/world_creature_fx/carnival_fireflies.vpcf"),
        ((-2304.0, -1664.0, 164.0), "particles/world_creature_fx/carnival_fireflies.vpcf"),
        ((1088.0, 960.0, 164.0), "particles/world_creature_fx/carnival_dire_fireflies.vpcf"),
        ((2112.0, 1472.0, 164.0), "particles/world_creature_fx/carnival_dire_fireflies.vpcf"),
        ((-320.0, 192.0, RIVER_WATER_Z + 2.0), "particles/world_environmental_fx/map_riverflow_edges.vpcf"),
    ):
        entities.append(hs.make_entity_spec("info_particle_system", fx_pos, {
            "effect_name": fx_name,
            "start_active": "1",
            "snapshot_file": "",
        }))

    return trees, prop_count


def _build_gnv_navigation(
    doc: Any,
    ids: Any,
    stage: dict[str, Any],
    trees: list[tuple[float, float, float]],
) -> tuple[int, int, int]:
    """Emit bit-exact my_last_hit.gnv mapedgeclip.vmat cuboids + 65x65 toolsskip tree trunks + BFS assert."""
    raw = GNV_SRC.read_bytes()
    magic, edge_size, _ox, _oy, width, height, min_x, min_y = struct.unpack_from("<Ifffiiii", raw, 0)
    if magic != 0xFADEBEAD or abs(edge_size - float(GRID)) > 1e-3 or (width, height) != (94, 70):
        raise ValueError(f"Unexpected my_last_hit.gnv header: magic=0x{magic:08X}, edge={edge_size}, size={width}x{height}")
    grid = raw[32 : 32 + width * height]

    # Local cell origin: local_x = raw_x + 128 => local_cell_x = raw_cell_x + 2; local_y = raw_y + 384 => +6.
    shift_cx = int(RECENTER_X) // GRID  # +2
    shift_cy = int(RECENTER_Y) // GRID  # +6
    pad = 2  # 128u solid outer perimeter ring around the 94x70 GNV grid
    lx_min = min_x + shift_cx - pad  # -49 + 2 - 2 = -49
    ly_min = min_y + shift_cy - pad  # -41 + 6 - 2 = -37
    gw = width + 2 * pad
    gh = height + 2 * pad

    tree_cells: set[tuple[int, int]] = set()
    for tx, ty, _tz in trees:
        tree_cells.add((floor(tx / GRID), floor(ty / GRID)))

    # Mark cells that are NOT walkable in my_last_hit.gnv (including the 2-cell outer ring).
    gnv_blocked = [[True] * gw for _ in range(gh)]
    walkable_count = 0
    for iy in range(height):
        for ix in range(width):
            b = grid[iy * width + ix]
            if (b & 0x01) != 0 and (b & 0x0E) == 0:
                gnv_blocked[iy + pad][ix + pad] = False
                walkable_count += 1
    if walkable_count != 3263:
        raise ValueError(f"Expected 3263 walkable cells in my_last_hit.gnv, got {walkable_count}")

    def to_grid(pt: list[int] | tuple[float, float, float]) -> tuple[int, int]:
        return floor(pt[0] / GRID) - lx_min, floor(pt[1] / GRID) - ly_min

    # BFS across walkable GNV cells EXCLUDING the 117 tree trunks to verify all 10 landmarks are connected!
    landmarks: dict[str, list[int]] = {
        "commander": stage["commander"],
        "clash": stage["clash"],
        "radiant.heart": stage["radiant"]["heart"],
        "radiant.tower": stage["radiant"]["tower"],
        "radiant.melee_spawn": stage["radiant"]["melee_spawn"],
        "radiant.ranged_spawn": stage["radiant"]["ranged_spawn"],
        "dire.heart": stage["dire"]["heart"],
        "dire.tower": stage["dire"]["tower"],
        "dire.melee_spawn": stage["dire"]["melee_spawn"],
        "dire.ranged_spawn": stage["dire"]["ranged_spawn"],
    }

    def is_passable(gx: int, gy: int) -> bool:
        if not (0 <= gx < gw and 0 <= gy < gh) or gnv_blocked[gy][gx]:
            return False
        return (lx_min + gx, ly_min + gy) not in tree_cells

    start_gx, start_gy = to_grid(landmarks["clash"])
    if not is_passable(start_gx, start_gy):
        raise ValueError("Fortress clash landmark is not passable in GNV + tree mask")
    visited: set[tuple[int, int]] = {(start_gx, start_gy)}
    q: deque[tuple[int, int]] = deque([(start_gx, start_gy)])
    while q:
        gx, gy = q.popleft()
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            nx, ny = gx + dx, gy + dy
            if (nx, ny) not in visited and is_passable(nx, ny):
                visited.add((nx, ny))
                q.append((nx, ny))

    for name, pt in landmarks.items():
        lgx, lgy = to_grid(pt)
        if (lgx, lgy) not in visited:
            raise ValueError(f"BFS connectivity failure: Fortress landmark {name} {pt} unreachable from clash")

    # Seal any disconnected non-tree GNV pockets into mapedgeclip.vmat so blink/knockback cannot trap units.
    for gy in range(gh):
        for gx in range(gw):
            if not gnv_blocked[gy][gx] and (lx_min + gx, ly_min + gy) not in tree_cells and (gx, gy) not in visited:
                gnv_blocked[gy][gx] = True

    # Greedily merge all blocked GNV cells + outer perimeter ring into maximal mapedgeclip.vmat cuboids.
    rem = [row[:] for row in gnv_blocked]
    faces: list[dc.ExtractedPolyFace] = []
    rect_count = 0
    for gy in range(gh):
        for gx in range(gw):
            if not rem[gy][gx]:
                continue
            w_r = 1
            while gx + w_r < gw and rem[gy][gx + w_r]:
                w_r += 1
            h_r = 1
            while gy + h_r < gh and all(rem[gy + h_r][gx + k] for k in range(w_r)):
                h_r += 1
            for dy in range(h_r):
                for dx in range(w_r):
                    rem[gy + dy][gx + dx] = False
            x0 = (lx_min + gx) * GRID + 2.0
            x1 = (lx_min + gx + w_r) * GRID - 2.0
            y0 = (ly_min + gy) * GRID + 2.0
            y1 = (ly_min + gy + h_r) * GRID - 2.0
            faces.extend(ot.make_cuboid_poly_faces(x0, x1, y0, y1, -64.0, 640.0, "materials/tools/mapedgeclip.vmat"))
            rect_count += 1

    # Emit exact 65x65 toolsskip.vmat trunk blockers for all 117 Carnival trees.
    for tx, ty, tz in trees:
        faces.extend(
            ot.make_cuboid_poly_faces(
                tx - 32.5, tx + 32.5, ty - 32.5, ty + 32.5, tz - 32.0, tz + 160.0,
                "materials/tools/toolsskip.vmat",
            )
        )

    nav_idx = dc.add_cmap_mesh_from_polys(doc, ids, faces, {
        "name": "sl_fortress_nav_clips",
        "physicsType": "default",
        "disableShadows": 1,
        "renderToCubemaps": 0,
    })
    if nav_idx is None:
        raise ValueError("Failed to emit sl_fortress_nav_clips CMapMesh")
    return nav_idx, rect_count, len(visited)


def add_fortress(
    doc: Any,
    ids: Any,
    arena: dict[str, Any],
    stage: dict[str, Any],
    entities: list[hs.SanctuaryEntitySpec],
    meshes: list[hs.SanctuaryMeshSpec],
) -> list[int]:
    """Build Dark Carnival `my_last_hit` Stage 2 into local coordinates (translated by arena.py)."""
    del meshes
    vmap_doc = dc.read_dmx_v9(VMAP_SRC)

    entities.append(hs.make_entity_spec("ent_dota_lightinfo", (0.0, 0.0, 128.0), _fortress_light(arena)))
    indices, terrain_polys, flipped_tris, water_polys = _bake_terrain_and_ground(doc, ids, entities)
    trees, prop_count = _add_trees_and_props(vmap_doc, entities)
    nav_idx, clip_rects, connected_cells = _build_gnv_navigation(doc, ids, stage, trees)
    indices.append(nav_idx)

    print(
        f"[stamina_lab] Dark Carnival Fortress: {terrain_polys} terrain polys ({flipped_tris} flipped ground tris), "
        f"{water_polys} river faces, {len(trees)} trees, {prop_count} props, {clip_rects} GNV clip rects, "
        f"{connected_cells} BFS-connected cells (10/10 landmarks verified)",
        flush=True,
    )
    return indices
