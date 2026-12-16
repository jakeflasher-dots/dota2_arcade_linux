#!/usr/bin/env python3
"""Standalone Zero-PCG Home Tavern Sanctuary `(0, 0, 128.0)` Geometry & Entity Emitter.

Provides structured `SanctuaryMeshSpec` (`CDmePolygonMesh` half-edge buffers) and `SanctuaryEntitySpec`
(`CMapEntity` + child `CMapMesh`) dataclasses via `build_home_sanctuary_specs()` and
`build_global_entities_specs()` for direct embedding into binary DMX v9 `.vmap` files
(`dmx_v9_codec.py` / `build_dota742_maps.py`).

Covers the calibrated `(0, 0, 128.0)` Home Tavern Sanctuary (`ot_home_origin`):
  - Deep Matte Midnight-Slate Open Ocean (`[-4096..+4096] x [-3584..+3584]`, `MOAT_WATER_Z = 56.0u`,
    `MOAT_BED_Z = -24.0u`).
  - Symmetric Celadon-Stone Bridge-Island (`[-1744..+1744] x [-920..+760]`, `FLOOR_Z = 128.0u`),
    `48x24` mossy multiblend courtyard lawn (`VertexPaintBlendParams1:0` softness baked in),
    cross-plank timber walkways, West/East balustrades & 5-bay cascading side waterfalls + white crane.
  - `36`-gon star-compass medallion & sacred basalt apron centered on `(0.0, -307.0)`, `3` equal-height
    solemn triangle podium pillars (`Z_stand = 272.0u`, `dz = +144.0u`),
    three grounded North Encounter Portal plinths (Z = 138.0u),
    `2` Commander stone seals (`Z = 130.0u`), `3` East Martial Dummy plinths (`Z_stand = 148.0u`),
    West Soul-Furnace Blacksmith plinth (`(-780, -210, 144)`), NW Real-Scale Tormentor Bazaar Shrine
    (`(-1308, +110, 156)` + `mapedgeclip` blocker), grounded SW Shopkeeper Deck & `trigger_shop`,
    `5` sculpted glowing amber post-lanterns, `ot_lightinfo_home`, and global world/player-start entities.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import math
from pathlib import Path
from typing import Any, Callable

from . import terrain_inlay as inlay

HOME_ORIGIN_X: float = 0.0
HOME_ORIGIN_Y: float = 0.0
FLOOR_Z: float = 128.0
MOAT_WATER_Z: float = 56.0
MOAT_BED_Z: float = -24.0

OCEAN_X_HALF: float = 4096.0
OCEAN_Y_HALF: float = 3584.0

# Symmetric `±256u` X-expanded Bridge-Island Bounds (`Y` unchanged for `256u` modular railing & portal alignment):
ISLAND_HALF_X: float = 1744.0
ISLAND_MIN_Y: float = -920.0
ISLAND_MAX_Y: float = +760.0

# Default subterranean 4-corner `.gnv` lattice anchors covering the `3 x 4` 7.42 + Overthrow submap grid
# (`X in [-16320, +16320]`, `Y in [-16320, +16320]`, strictly inside Source 2 `±16,384u` CGridNav):
DEFAULT_GNV_EXT_X: float = 16320.0
DEFAULT_GNV_EXT_Y: float = 16320.0

# Synchronized Home Sanctuary Gameplay Coordinates (`arena_props.ts`, `GameMode.ts`, `hud_tavern.ts`):
PILLAR_STAND_DZ: float = 144.0  # Stand Z = 272.0u above FLOOR_Z = 128.0u
RELIC_PILLARS: tuple[tuple[float, float, float], ...] = (
    (0.0, -60.0, PILLAR_STAND_DZ),      # P0: North-Apex Pillar (slot 0)
    (-285.0, -430.0, PILLAR_STAND_DZ),  # P1: Front-Left Pillar (slot 1)
    (+285.0, -430.0, PILLAR_STAND_DZ),  # P2: Front-Right Pillar (slot 2)
)
PLAZA_TRIANGLE_CENTROID_XY: tuple[float, float] = (0.0, -307.0)

PORTAL_XS: tuple[float, float, float] = (-488.0, 0.0, +488.0)
PORTAL_LOCAL_Y: float = +500.0
PORTAL_PLINTH_Z: float = 138.0  # dz = +10.0u
PORTAL_PLINTH_RADIUS: float = 204.0
PORTAL_COLLAR_SCALE: float = 1.14

COMMANDER_STANDBY_XY: tuple[float, float] = (-550.0, -470.0)
COMMANDER_FRONTLINE_XY: tuple[float, float] = (-550.0, -264.0)
COMMANDER_SEAL_Z: float = 130.0  # dz = +2.0u

DUMMY_SPOTS_XY: tuple[tuple[float, float], ...] = (
    (+1020.0, -264.0),
    (+1185.0, -162.0),
    (+1185.0, -366.0),
)
DUMMY_STAND_Z: float = 148.0  # dz = +20.0u

SHOP_ORIGIN_XY: tuple[float, float] = (-1245.0, -520.0)
SOUL_FURNACE_XY: tuple[float, float] = (-780.0, -210.0)
SOUL_FURNACE_STAND_Z: float = 144.0  # dz = +16.0u
BAZAAR_TORMENTOR_XY: tuple[float, float] = (-1308.0, +110.0)
BAZAAR_TORMENTOR_STAND_Z: float = 156.0  # dz = +28.0u (2-tier basalt/marble altar top)

POST_LANTERN_SPOTS: tuple[tuple[float, float, float], ...] = (
    (-622.0, -816.0, 130.0),
    (+622.0, -816.0, 130.0),
    (-1610.0, -828.0, 130.0),
    (+1610.0, -828.0, 130.0),
    (-244.0, +706.0, 130.0),
)

# Bespoke Matte Sanctuary Materials (`content/materials/ot_sanctuary/*` & `pak01_dir.vpk`):
MAT_MARBLE_PODIUM: str = "materials/ot_sanctuary/ot_matte_marble_podium.vmat"
MAT_SMOKED_BASALT: str = "materials/models/props_stone/stone_universal001c.vmat"
MAT_PLAZA_MEDALLION: str = "materials/ot_sanctuary/ot_plaza_medallion.vmat"
MAT_ARCANE_WELL: str = "materials/ot_sanctuary/ot_arcane_ring_well.vmat"
MAT_AMBER_LANTERN: str = "materials/ot_sanctuary/ot_amber_lantern.vmat"
MAT_CELADON_WALL: str = "maps/journey_assets/props/walls_128/materials/wall128_02.vmat"
MAT_DARK_SLATE: str = "materials/stone/stone_tile005simple.vmat"
MAT_WOOD_WALKWAY: str = "materials/blends/blend_woodboards_000.vmat"
MAT_COURTYARD_LAWN: str = "maps/journey_assets/blends/mod_radiant_journey_path_000.vmat"
MAT_GNV_ANCHOR_TOP: str = "materials/blends/mod_dire_coloseum_000.vmat"
MAT_GNV_ANCHOR_SIDE: str = "maps/ti10_assets/ramps/steps_001.vmat"
MAT_MAPEDGECLIP: str = "materials/tools/mapedgeclip.vmat"

NEUTRAL_OVERLAY_TINT: tuple[float, float, float, float] = (0.85, 0.83, 0.79, 1.0)
BLEND_SOFTNESS_VEC: tuple[float, float, float, float] = (0.55, 0.55, 0.55, 0.50)

WORLDSPAWN_ENTITY_PROPS: dict[str, str] = {
    "classname": "worldspawn",
    "targetname": "",
    "skyname": "materials/skybox/sky_dota_000.vmat",
    "startdark": "0",
    "pvstype": "0",
    "maxpropscreenwidth": "-1",
    "minpropscreenwidth": "0",
    "prefab_has_runtime_entity_by_default": "0",
}

# Half-edge topology for an 8-vertex, 24-half-edge, 6-quad-face outward-normal cuboid (`CDmePolygonMesh`):
_BOX_V_EDGE: list[int] = [18, 6, 22, 12, 8, 9, 14, 19]
_BOX_V_DATA: list[int] = [0, 1, 2, 3, 4, 5, 6, 7]
_BOX_E_VERT: list[int] = [1, 0, 6, 1, 2, 6, 3, 1, 5, 4, 3, 5, 7, 3, 5, 6, 7, 4, 7, 0, 2, 0, 4, 2]
_BOX_E_OPP: list[int] = [1, 0, 3, 2, 5, 4, 7, 6, 9, 8, 11, 10, 13, 12, 15, 14, 17, 16, 19, 18, 21, 20, 23, 22]
_BOX_E_NEXT: list[int] = [2, 18, 4, 6, 21, 14, 11, 1, 10, 23, 12, 15, 17, 7, 9, 3, 19, 8, 13, 20, 22, 0, 16, 5]
_BOX_E_FACE: list[int] = [0, 5, 0, 3, 0, 4, 3, 5, 1, 4, 1, 3, 1, 5, 4, 3, 2, 1, 5, 2, 2, 0, 2, 4]
_BOX_E_DATA: list[int] = [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11]
_BOX_E_VDATA: list[int] = [1, 0, 3, 2, 5, 4, 7, 6, 9, 8, 11, 10, 13, 12, 15, 14, 17, 16, 19, 18, 21, 20, 23, 22]
_BOX_F_EDGE: list[int] = [21, 17, 22, 15, 14, 7]
_BOX_F_DATA: list[int] = [0, 1, 2, 3, 4, 5]

_BOX_FACE_NORMALS: list[tuple[float, float, float]] = [
    (0.0, 0.0, 1.0),
    (0.0, 0.0, -1.0),
    (-1.0, 0.0, 0.0),
    (1.0, 0.0, 0.0),
    (0.0, 1.0, 0.0),
    (0.0, -1.0, 0.0),
]
_BOX_FACE_TANGENTS: list[tuple[float, float, float, float]] = [
    (1.0, 0.0, 0.0, -1.0),
    (1.0, 0.0, 0.0, 1.0),
    (0.0, 1.0, 0.0, 1.0),
    (0.0, 1.0, 0.0, -1.0),
    (1.0, 0.0, 0.0, 1.0),
    (1.0, 0.0, 0.0, -1.0),
]
_BOX_FACE_AXIS_U: list[tuple[float, float, float, float]] = [
    (1.0, 0.0, 0.0, 0.0),
    (1.0, 0.0, 0.0, 0.0),
    (0.0, 1.0, 0.0, 0.0),
    (0.0, 1.0, 0.0, 0.0),
    (1.0, 0.0, 0.0, 0.0),
    (1.0, 0.0, 0.0, 0.0),
]
_BOX_FACE_AXIS_V: list[tuple[float, float, float, float]] = [
    (0.0, -1.0, 0.0, 0.0),
    (0.0, -1.0, 0.0, 0.0),
    (0.0, 0.0, -1.0, 0.0),
    (0.0, 0.0, -1.0, 0.0),
    (0.0, 0.0, -1.0, 0.0),
    (0.0, 0.0, -1.0, 0.0),
]

def write_text_if_changed(path: Path, content: str) -> bool:
    """Write UTF-8 text to `path` only when bytes actually changed."""
    data = content.encode("utf-8")
    if path.is_file() and path.read_bytes() == data:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return True


def clamp01(v: float) -> float:
    return 0.0 if v <= 0.0 else (1.0 if v >= 1.0 else v)


def smoothstep(e0: float, e1: float, x: float) -> float:
    if e0 == e1:
        return 0.0 if x < e0 else 1.0
    t = (x - e0) / (e1 - e0)
    if t <= 0.0:
        return 0.0
    if t >= 1.0:
        return 1.0
    return t * t * (3.0 - 2.0 * t)


def _norm3(x: float, y: float, z: float) -> tuple[float, float, float]:
    ln = math.sqrt(x * x + y * y + z * z) or 1.0
    return (x / ln, y / ln, z / ln)


def _tangent(n: tuple[float, float, float], ux: float, uy: float, uz: float, sign: float) -> tuple[float, float, float, float]:
    d = n[0] * ux + n[1] * uy + n[2] * uz
    tx, ty, tz = _norm3(ux - n[0] * d, uy - n[1] * d, uz - n[2] * d)
    return (tx, ty, tz, sign)


def split_pinch_vertices(
    positions: list[tuple[float, float, float]],
    faces: list[tuple[int, ...]],
) -> tuple[list[tuple[float, float, float]], list[tuple[int, ...]]]:
    """Guarantee single edge-connected vertex fans for 100% manifold `CDmePolygonMesh` half-edges."""
    v_faces: dict[int, list[int]] = {}
    for fi, loop in enumerate(faces):
        for v in loop:
            v_faces.setdefault(v, []).append(fi)
    new_pos = list(positions)
    remap: dict[tuple[int, int], int] = {}
    for v, flist in v_faces.items():
        if len(flist) <= 1:
            continue
        fset = set(flist)
        nbrs: dict[int, list[int]] = {f: [] for f in flist}
        edge_owner: dict[int, list[int]] = {}
        for f in flist:
            loop = faces[f]
            k = len(loop)
            idx = loop.index(v)
            for w in (loop[(idx - 1) % k], loop[(idx + 1) % k]):
                edge_owner.setdefault(w, []).append(f)
        for shared in edge_owner.values():
            if len(shared) == 2 and shared[0] in fset and shared[1] in fset:
                nbrs[shared[0]].append(shared[1])
                nbrs[shared[1]].append(shared[0])
        seen: set[int] = set()
        comp_idx = 0
        for f in flist:
            if f in seen:
                continue
            comp = []
            st = [f]
            seen.add(f)
            while st:
                cur = st.pop()
                comp.append(cur)
                for nb in nbrs[cur]:
                    if nb not in seen:
                        seen.add(nb)
                        st.append(nb)
            if comp_idx > 0:
                nv = len(new_pos)
                new_pos.append(new_pos[v])
                for cf in comp:
                    remap[(cf, v)] = nv
            comp_idx += 1
    out_faces = [tuple(remap.get((fi, v), v) for v in loop) for fi, loop in enumerate(faces)] if remap else faces
    used = sorted({v for loop in out_faces for v in loop})
    if len(used) == len(new_pos):
        return new_pos, out_faces
    idx_map = {v: i for i, v in enumerate(used)}
    return [new_pos[v] for v in used], [tuple(idx_map[v] for v in loop) for loop in out_faces]


def build_halfedges(
    n_v: int,
    faces: list[tuple[int, ...]],
) -> tuple[list[int], list[int], list[int], list[int], list[int], list[list[int]]]:
    """Build & validate Source 2 `CDmePolygonMesh` manifold half-edge tables."""
    edge_id: dict[tuple[int, int], int] = {}
    e_vert: list[int] = []
    e_face: list[int] = []
    face_hes: list[list[int]] = []
    for f, loop in enumerate(faces):
        hs = []
        k = len(loop)
        for t in range(k):
            a = loop[t]
            b = loop[(t + 1) % k]
            lo, hi = (a, b) if a < b else (b, a)
            e = edge_id.get((lo, hi))
            if e is None:
                e = len(e_vert) // 2
                edge_id[(lo, hi)] = e
                e_vert.extend((hi, lo))
                e_face.extend((-1, -1))
            h = 2 * e if a < b else 2 * e + 1
            if e_face[h] != -1:
                raise ValueError(f"non-manifold directed edge {a}->{b}")
            e_face[h] = f
            hs.append(h)
        face_hes.append(hs)
    n_he = len(e_vert)
    e_next = [-1] * n_he
    for hs in face_hes:
        k = len(hs)
        for t in range(k):
            e_next[hs[t]] = hs[(t + 1) % k]
    start_of: dict[int, int] = {}
    for h in range(n_he):
        if e_face[h] == -1:
            src = e_vert[h ^ 1]
            if src in start_of:
                raise ValueError(f"non-manifold boundary vertex {src}")
            start_of[src] = h
    for h in range(n_he):
        if e_face[h] == -1:
            e_next[h] = start_of[e_vert[h]]
    v_edge = [-1] * n_v
    for hs in face_hes:
        for h in hs:
            src = e_vert[h ^ 1]
            if v_edge[src] == -1:
                v_edge[src] = h
    f_edge = [hs[0] for hs in face_hes]
    return v_edge, e_vert, e_next, e_face, f_edge, face_hes


# =============================================================================================
# 1. Structured Mesh & Entity Specs (`dmx_v9_codec.py` & `.kv2.vmap` Dual-Compatible)
# =============================================================================================
@dataclass
class SanctuaryMeshSpec:
    """Complete manifold `CMapMesh` + `CDmePolygonMesh` payload ready for DMX v9 or KV2 serialization."""

    tag: str
    origin: tuple[float, float, float]
    angles: tuple[float, float, float]
    scales: tuple[float, float, float]
    tint_rgba: tuple[int, int, int, int]
    physics_type: str
    smoothing_angle: float
    disable_shadows: int
    render_to_cubemaps: int
    materials: list[str]
    v_edge: list[int]
    v_data: list[int]
    e_vert: list[int]
    e_opp: list[int]
    e_next: list[int]
    e_face: list[int]
    e_data: list[int]
    e_vdata: list[int]
    f_edge: list[int]
    f_data: list[int]
    positions: list[tuple[float, float, float]]
    uvs: list[tuple[float, float]]
    normals: list[tuple[float, float, float]]
    tangents: list[tuple[float, float, float, float]]
    he_tint: list[tuple[float, float, float, float]] | None = None
    he_blend0: list[tuple[float, float, float, float]] | None = None
    he_blend1: list[tuple[float, float, float, float]] | None = None
    edge_flags: list[int] = field(default_factory=list)
    face_tex_scale: list[tuple[float, float]] = field(default_factory=list)
    face_axis_u: list[tuple[float, float, float, float]] = field(default_factory=list)
    face_axis_v: list[tuple[float, float, float, float]] = field(default_factory=list)
    face_mat_idx: list[int] = field(default_factory=list)
    face_flags: list[int] = field(default_factory=list)
    face_lm_bias: list[int] = field(default_factory=list)
    subd_levels: list[int] = field(default_factory=list)


@dataclass
class SanctuaryEntitySpec:
    """Complete `CMapEntity` payload (including optional child `CMapMesh` blocks such as `trigger_shop`)."""

    classname: str
    origin: tuple[float, float, float]
    angles: tuple[float, float, float]
    scales: tuple[float, float, float]
    properties: dict[str, str]
    child_meshes: list[SanctuaryMeshSpec] = field(default_factory=list)


@dataclass
class HomeSanctuaryBundle:
    """Self-contained `(0, 0, 128.0)` Home Tavern Sanctuary meshes, entities, and asset references."""

    meshes: list[SanctuaryMeshSpec]
    entities: list[SanctuaryEntitySpec]
    asset_references: list[str]


def _collect_mesh_assets(m: SanctuaryMeshSpec, out: set[str]) -> None:
    for mat in m.materials:
        if mat:
            out.add(mat)


def _collect_entity_assets(e: SanctuaryEntitySpec, out: set[str]) -> None:
    for pk, pv in e.properties.items():
        if not pv:
            continue
        if pk == "model" and pv.endswith(".vmdl"):
            out.add(pv)
        elif pv.endswith((".vmat", ".vpcf", ".vtex")):
            out.add(pv)
    for cm in e.child_meshes:
        _collect_mesh_assets(cm, out)


# =============================================================================================
# 2. Mesh Builders (`make_box_mesh_spec`, `make_poly_mesh_spec`, Lofts, Lanterns, Lawn)
# =============================================================================================
def make_box_mesh_spec(
    min_xyz: tuple[float, float, float],
    max_xyz: tuple[float, float, float],
    top_mat: str,
    side_mat: str | None = None,
    *,
    angles: tuple[float, float, float] = (0.0, 0.0, 0.0),
    physics_type: str = "none",
    tint_rgba: tuple[int, int, int, int] = (255, 255, 255, 255),
    tex_world_size: float = 256.0,
    is_multiblend: bool = False,
    blend_weights: tuple[float, float, float, float] = (0.0, 0.30, 0.0, 0.0),
    blend_softness: tuple[float, float, float, float] = (0.0, 0.0, 0.0, 0.0),
    disable_shadows: int = 0,
    render_to_cubemaps: int = 1,
    tag: str = "box",
) -> SanctuaryMeshSpec:
    if not (min_xyz[0] < max_xyz[0] and min_xyz[1] < max_xyz[1] and min_xyz[2] < max_xyz[2]):
        raise ValueError(f"invalid box bounds: {min_xyz} .. {max_xyz}")
    cx = 0.5 * (min_xyz[0] + max_xyz[0])
    cy = 0.5 * (min_xyz[1] + max_xyz[1])
    cz = 0.5 * (min_xyz[2] + max_xyz[2])
    hx = 0.5 * (max_xyz[0] - min_xyz[0])
    hy = 0.5 * (max_xyz[1] - min_xyz[1])
    hz = 0.5 * (max_xyz[2] - min_xyz[2])

    verts: list[tuple[float, float, float]] = [
        (-hx, -hy, +hz),
        (+hx, -hy, +hz),
        (-hx, +hy, +hz),
        (+hx, -hy, -hz),
        (-hx, +hy, -hz),
        (+hx, +hy, -hz),
        (+hx, +hy, +hz),
        (-hx, -hy, -hz),
    ]
    if not side_mat or side_mat == top_mat:
        mats = [top_mat]
        mat_idx = [0, 0, 0, 0, 0, 0]
    else:
        mats = [top_mat, side_mat]
        mat_idx = [0, 1, 1, 1, 1, 1]

    uvs = [(0.0, 0.0)] * 24
    normals = [(0.0, 0.0, 1.0)] * 24
    tangents = [(1.0, 0.0, 0.0, -1.0)] * 24
    use_local_uv = any(abs(a) > 1e-4 for a in angles)
    for e in range(24):
        fv = _BOX_E_VDATA[e]
        f = _BOX_E_FACE[e]
        vx, vy, vz = verts[_BOX_E_VERT[e]]
        wx, wy, wz = (vx, vy, cz + vz) if use_local_uv else (cx + vx, cy + vy, cz + vz)
        au = _BOX_FACE_AXIS_U[f]
        av = _BOX_FACE_AXIS_V[f]
        u = (wx * au[0] + wy * au[1] + wz * au[2] + au[3]) / tex_world_size
        v = (wx * av[0] + wy * av[1] + wz * av[2] + av[3]) / tex_world_size
        uvs[fv] = (u, v)
        normals[fv] = _BOX_FACE_NORMALS[f]
        tangents[fv] = _BOX_FACE_TANGENTS[f]

    he_tint = [(1.0, 1.0, 1.0, 0.0)] * 24 if is_multiblend else None
    he_blend0 = [blend_weights] * 24 if is_multiblend else None
    he_blend1 = [blend_softness] * 24 if is_multiblend else None

    return SanctuaryMeshSpec(
        tag=tag,
        origin=(cx, cy, cz),
        angles=angles,
        scales=(1.0, 1.0, 1.0),
        tint_rgba=tint_rgba,
        physics_type=physics_type,
        smoothing_angle=40.0,
        disable_shadows=disable_shadows,
        render_to_cubemaps=render_to_cubemaps,
        materials=mats,
        v_edge=list(_BOX_V_EDGE),
        v_data=list(_BOX_V_DATA),
        e_vert=list(_BOX_E_VERT),
        e_opp=list(_BOX_E_OPP),
        e_next=list(_BOX_E_NEXT),
        e_face=list(_BOX_E_FACE),
        e_data=list(_BOX_E_DATA),
        e_vdata=list(_BOX_E_VDATA),
        f_edge=list(_BOX_F_EDGE),
        f_data=list(_BOX_F_DATA),
        positions=verts,
        uvs=uvs,
        normals=normals,
        tangents=tangents,
        he_tint=he_tint,
        he_blend0=he_blend0,
        he_blend1=he_blend1,
        edge_flags=[0] * 12,
        face_tex_scale=[(0.25, 0.25)] * 6,
        face_axis_u=list(_BOX_FACE_AXIS_U),
        face_axis_v=list(_BOX_FACE_AXIS_V),
        face_mat_idx=mat_idx,
        face_flags=[0] * 6,
        face_lm_bias=[0] * 6,
        subd_levels=[0] * 24,
    )


def make_rotated_90_box_mesh_spec(
    world_min_xyz: tuple[float, float, float],
    world_max_xyz: tuple[float, float, float],
    top_mat: str,
    side_mat: str | None = None,
    *,
    physics_type: str = "none",
    tint_rgba: tuple[int, int, int, int] = (255, 255, 255, 255),
    tex_world_size: float = 128.0,
    is_multiblend: bool = False,
    blend_weights: tuple[float, float, float, float] = (0.0, 0.0, 0.0, 0.0),
    tag: str = "rot90_box",
) -> SanctuaryMeshSpec:
    cx = 0.5 * (world_min_xyz[0] + world_max_xyz[0])
    cy = 0.5 * (world_min_xyz[1] + world_max_xyz[1])
    whx = 0.5 * (world_max_xyz[0] - world_min_xyz[0])
    why = 0.5 * (world_max_xyz[1] - world_min_xyz[1])
    return make_box_mesh_spec(
        (cx - why, cy - whx, world_min_xyz[2]),
        (cx + why, cy + whx, world_max_xyz[2]),
        top_mat,
        side_mat,
        angles=(0.0, 90.0, 0.0),
        physics_type=physics_type,
        tint_rgba=tint_rgba,
        tex_world_size=tex_world_size,
        is_multiblend=is_multiblend,
        blend_weights=blend_weights,
        tag=tag,
    )


def make_poly_mesh_spec(
    origin: tuple[float, float, float],
    positions: list[tuple[float, float, float]],
    faces: list[tuple[int, ...]],
    face_mat: list[int],
    mats: list[str],
    he_uv: list[tuple[float, float]],
    he_nrm: list[tuple[float, float, float]],
    he_tan: list[tuple[float, float, float, float]],
    he_blend0: list[tuple[float, float, float, float]] | None,
    face_scale: list[tuple[float, float]],
    face_au: list[tuple[float, float, float, float]],
    face_av: list[tuple[float, float, float, float]],
    topo: tuple | None = None,
    *,
    he_tint: list[tuple[float, float, float, float]] | None = None,
    he_blend1: list[tuple[float, float, float, float]] | None = None,
    physics: str = "default",
    disable_shadows: int = 0,
    render_to_cubemaps: int = 1,
    tag: str = "mesh",
) -> SanctuaryMeshSpec:
    n_v = len(positions)
    v_edge, e_vert, e_next, e_face, f_edge, _fh = topo if topo else build_halfedges(n_v, faces)
    n_he = len(e_vert)
    n_e = n_he // 2
    n_f = len(faces)
    eff_tint: list[tuple[float, float, float, float]] | None = None
    if he_blend0 is not None or he_tint is not None:
        eff_tint = list(he_tint) if he_tint is not None else [(1.0, 1.0, 1.0, 0.0)] * n_he
    eff_blend1 = list(he_blend1) if he_blend1 is not None else ([BLEND_SOFTNESS_VEC] * n_he if he_blend0 is not None else None)
    return SanctuaryMeshSpec(
        tag=tag,
        origin=origin,
        angles=(0.0, 0.0, 0.0),
        scales=(1.0, 1.0, 1.0),
        tint_rgba=(255, 255, 255, 255),
        physics_type=physics,
        smoothing_angle=60.0,
        disable_shadows=disable_shadows,
        render_to_cubemaps=render_to_cubemaps,
        materials=list(mats),
        v_edge=list(v_edge),
        v_data=list(range(n_v)),
        e_vert=list(e_vert),
        e_opp=[h ^ 1 for h in range(n_he)],
        e_next=list(e_next),
        e_face=list(e_face),
        e_data=[h >> 1 for h in range(n_he)],
        e_vdata=list(range(n_he)),
        f_edge=list(f_edge),
        f_data=list(range(n_f)),
        positions=list(positions),
        uvs=list(he_uv),
        normals=list(he_nrm),
        tangents=list(he_tan),
        he_tint=eff_tint,
        he_blend0=list(he_blend0) if he_blend0 is not None else None,
        he_blend1=eff_blend1,
        edge_flags=[0] * n_e,
        face_tex_scale=list(face_scale),
        face_axis_u=list(face_au),
        face_axis_v=list(face_av),
        face_mat_idx=list(face_mat),
        face_flags=[0] * n_f,
        face_lm_bias=[0] * n_f,
        subd_levels=[0] * n_he,
    )


# =============================================================================================
# 3. Parametric Sanctuary Contours, Lofts, Lanterns, Courtyard Lawn & Flow Ribbons
# =============================================================================================
def circle_contour_xy(radius: float, n_verts: int = 24, phase_rad: float = 0.0) -> list[tuple[float, float]]:
    step = 2.0 * math.pi / n_verts
    return [
        (round(radius * math.cos(phase_rad + k * step), 3), round(radius * math.sin(phase_rad + k * step), 3))
        for k in range(n_verts)
    ]


def star_compass_medallion_contour_xy(n_verts: int = 36, scale: float = 1.0) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    step = 2.0 * math.pi / n_verts
    for k in range(n_verts):
        theta = k * step
        cusp = abs(math.cos(2.0 * theta)) ** 6
        r = scale * (385.0 + 32.0 * cusp)
        pts.append((round(r * math.cos(theta), 3), round(r * math.sin(theta), 3)))
    return pts


def triangle_plaza_apron_contour_xy() -> list[tuple[float, float]]:
    """Convex symmetric basalt plaza apron centered on `(0.0, -307.0)` cradling `P0, P1, P2`."""
    return [
        (-368.0, -355.0),
        (+368.0, -355.0),
        (+458.0, -265.0),
        (+458.0, +42.0),
        (+184.0, +417.0),
        (-184.0, +417.0),
        (-458.0, +42.0),
        (-458.0, -265.0),
    ]


def fluted_column_contour_xy(radius: float, n_flutes: int = 16, flute_depth: float = 4.2) -> list[tuple[float, float]]:
    """Classical `n_flutes`-flute concave column shaft contour (`4` verts/flute: arris + concave channel)."""
    pts: list[tuple[float, float]] = []
    total_v = n_flutes * 4
    step = 2.0 * math.pi / total_v
    offsets = (0.0, 0.65 * flute_depth, flute_depth, 0.65 * flute_depth)
    for k in range(total_v):
        theta = k * step
        r = radius - offsets[k & 3]
        pts.append((round(r * math.cos(theta), 3), round(r * math.sin(theta), 3)))
    return pts


def chamfered_rect_contour_xy(hx: float, hy: float, chamfer: float) -> list[tuple[float, float]]:
    c = min(chamfer, 0.45 * min(hx, hy))
    return [
        (round(-hx + c, 3), round(-hy, 3)),
        (round(+hx - c, 3), round(-hy, 3)),
        (round(+hx, 3), round(-hy + c, 3)),
        (round(+hx, 3), round(+hy - c, 3)),
        (round(+hx - c, 3), round(+hy, 3)),
        (round(-hx + c, 3), round(+hy, 3)),
        (round(-hx, 3), round(+hy - c, 3)),
        (round(-hx, 3), round(-hy + c, 3)),
    ]


def _build_triangle_pillar_lofts(slot_idx: int, cx: float, cy: float, z_stand: float) -> list[dict[str, Any]]:
    """Build 4 watertight stacked classical podium lofts (`Z = 127.5 -> 272.0u`, `physics = 'default'`)."""
    z_top = round(z_stand, 2)
    base_spec: dict[str, Any] = {
        "cx": cx,
        "cy": cy,
        "contour_xy": chamfered_rect_contour_xy(146.0, 146.0, 44.0),
        "rings": [
            (1.000, 1.000, FLOOR_Z - 0.5, 0.72),   # Z = 127.5: stepped chamfered basalt base
            (0.992, 0.992, FLOOR_Z + 10.8, 0.90),  # Z = 138.8
            (0.968, 0.968, FLOOR_Z + 12.0, 0.96),  # Z = 140.0: basalt bevel ledge
            (0.840, 0.840, FLOOR_Z + 12.1, 0.78),  # Z = 140.1: stepped celadon marble plinth (scale 0.84)
            (0.840, 0.840, FLOOR_Z + 24.8, 0.96),  # Z = 152.8
            (0.820, 0.820, FLOOR_Z + 26.0, 1.00),  # Z = 154.0: marble plinth top
        ],
        "band_mats": [
            MAT_SMOKED_BASALT,
            MAT_SMOKED_BASALT,
            MAT_SMOKED_BASALT,
            MAT_MARBLE_PODIUM,
            MAT_MARBLE_PODIUM,
        ],
        "cap_mat": MAT_MARBLE_PODIUM,
        "cap_uv_bounds": None,
        "cap_uv_world": 128.0,
        "side_uv_world": 128.0,
        "crease_deg": 32.0,
        "physics": "default",
        "tag": f"pillar_{slot_idx}_base",
    }

    collar_spec: dict[str, Any] = {
        "cx": cx,
        "cy": cy,
        "contour_xy": circle_contour_xy(104.0, 32),
        "rings": [
            (1.000, 1.000, FLOOR_Z + 25.5, 0.74),  # Z = 153.5 (r = 104)
            (1.029, 1.029, FLOOR_Z + 29.5, 0.94),  # Z = 157.5 (r = 107, lower torus bulge)
            (0.981, 0.981, FLOOR_Z + 33.5, 0.88),  # Z = 161.5 (r = 102)
            (0.904, 0.904, FLOOR_Z + 37.5, 0.76),  # Z = 165.5 (r = 94, recessed scotia collar)
            (0.933, 0.933, FLOOR_Z + 41.0, 0.96),  # Z = 169.0 (r = 97, upper astragal)
            (0.885, 0.885, FLOOR_Z + 44.5, 0.90),  # Z = 172.5 (r = 92, shaft seat)
        ],
        "band_mats": [
            MAT_MARBLE_PODIUM,
            MAT_MARBLE_PODIUM,
            MAT_SMOKED_BASALT,
            MAT_MARBLE_PODIUM,
            MAT_MARBLE_PODIUM,
        ],
        "cap_mat": MAT_MARBLE_PODIUM,
        "cap_uv_bounds": None,
        "cap_uv_world": 128.0,
        "side_uv_world": 128.0,
        "crease_deg": 42.0,
        "physics": "default",
        "tag": f"pillar_{slot_idx}_collar",
    }

    shaft_spec: dict[str, Any] = {
        "cx": cx,
        "cy": cy,
        "contour_xy": fluted_column_contour_xy(84.0, 16, 4.2),
        "rings": [
            (1.000, 1.000, FLOOR_Z + 43.8, 0.80),   # Z = 171.8 (r = 84)
            (1.024, 1.024, FLOOR_Z + 56.0, 0.90),   # Z = 184.0 (r = 86)
            (1.048, 1.048, FLOOR_Z + 72.0, 0.98),   # Z = 200.0 (r = 88, classical entasis peak)
            (1.042, 1.042, FLOOR_Z + 86.0, 0.97),   # Z = 214.0 (r = 87.5)
            (1.020, 1.020, FLOOR_Z + 98.0, 0.94),   # Z = 226.0 (r = 85.7)
            (1.000, 1.000, FLOOR_Z + 108.5, 0.86),  # Z = 236.5 (r = 84)
        ],
        "band_mats": [MAT_MARBLE_PODIUM] * 5,
        "cap_mat": MAT_MARBLE_PODIUM,
        "cap_uv_bounds": None,
        "cap_uv_world": 128.0,
        "side_uv_world": 128.0,
        "crease_deg": 32.0,
        "physics": "default",
        "tag": f"pillar_{slot_idx}_shaft",
    }

    capital_crown_spec: dict[str, Any] = {
        "cx": cx,
        "cy": cy,
        "contour_xy": circle_contour_xy(116.0, 32),
        "rings": [
            (0.724, 0.724, FLOOR_Z + 107.5, 0.76),  # Z = 235.5 (r = 84, echinus start)
            (0.759, 0.759, FLOOR_Z + 111.0, 0.88),  # Z = 239.0 (r = 88, necking ring)
            (0.810, 0.810, FLOOR_Z + 116.5, 0.92),  # Z = 244.5 (r = 94, lower echinus)
            (0.888, 0.888, FLOOR_Z + 123.5, 0.96),  # Z = 251.5 (r = 103, mid echinus)
            (0.966, 0.966, FLOOR_Z + 132.0, 0.98),  # Z = 260.0 (r = 112, echinus crest)
            (1.000, 1.000, FLOOR_Z + 133.2, 0.82),  # Z = 261.2 (r = 116, abacus overhang shadow)
            (1.000, 1.000, round(z_top - 1.6, 2), 0.98),  # Z = 270.4 (r = 116, solemn abacus fascia)
            (0.974, 0.974, z_top, 1.00),            # Z = 272.0 (r = 113, flat walkable top cap)
        ],
        "band_mats": [
            MAT_SMOKED_BASALT,
            MAT_MARBLE_PODIUM,
            MAT_MARBLE_PODIUM,
            MAT_MARBLE_PODIUM,
            MAT_SMOKED_BASALT,
            MAT_MARBLE_PODIUM,
            MAT_MARBLE_PODIUM,
        ],
        # Map one complete ring to the face, centered on the hero's standing point.
        "cap_mat": MAT_ARCANE_WELL,
        "cap_uv_bounds": (0.0, 0.0, 1.0, 1.0),
        "side_uv_world": 128.0,
        "crease_deg": 42.0,
        "physics": "default",
        "tag": f"pillar_{slot_idx}_capital_crown",
    }

    return [base_spec, collar_spec, shaft_spec, capital_crown_spec]


def build_sculpted_loft_specs() -> list[dict[str, Any]]:
    plaza_cx, plaza_cy = PLAZA_TRIANGLE_CENTROID_XY
    medallion_scale = 0.84
    medallion_cap_r = round(417.0 * medallion_scale * 0.985, 3)
    lofts: list[dict[str, Any]] = [
        {
            "cx": plaza_cx,
            "cy": plaza_cy,
            "contour_xy": triangle_plaza_apron_contour_xy(),
            "rings": [
                (1.000, 1.000, 127.60, 0.74),
                (0.994, 0.994, 128.45, 0.88),
            ],
            "band_mats": [MAT_SMOKED_BASALT],
            "cap_mat": MAT_SMOKED_BASALT,
            "cap_uv_bounds": None,
            "cap_uv_world": 192.0,
            "side_uv_world": 128.0,
            "crease_deg": 32.0,
            "physics": "none",
            "disable_shadows": 1,
            "render_to_cubemaps": 0,
            "tag": "plaza_basalt_apron",
        },
        {
            "cx": plaza_cx,
            "cy": plaza_cy,
            "contour_xy": star_compass_medallion_contour_xy(36, scale=medallion_scale),
            "rings": [
                (1.000, 1.000, 128.40, 0.80),
                (0.992, 0.992, 130.20, 0.95),
                (0.985, 0.985, 130.80, 1.00),
            ],
            "band_mats": [MAT_MARBLE_PODIUM, MAT_MARBLE_PODIUM],
            "cap_mat": MAT_PLAZA_MEDALLION,
            "cap_uv_bounds": (0.0, 0.0, 1.0, 1.0),
            "cap_half_extents": (medallion_cap_r, medallion_cap_r),
            "side_uv_world": 128.0,
            "crease_deg": 38.0,
            "physics": "none",
            "disable_shadows": 1,
            "render_to_cubemaps": 0,
            "tag": "plaza_medallion",
        },
    ]

    for slot_idx, (px_pil, py_pil, dz_pil) in enumerate(RELIC_PILLARS):
        lofts.extend(_build_triangle_pillar_lofts(slot_idx, px_pil, py_pil, FLOOR_Z + dz_pil))

    for p_idx, px in enumerate(PORTAL_XS):
        lofts.append(
            {
                "cx": px,
                "cy": PORTAL_LOCAL_Y,
                "contour_xy": circle_contour_xy(PORTAL_PLINTH_RADIUS, 32),
                "rings": [
                    (1.05, 1.05, 127.5, 0.84),
                    (1.03, 1.03, 133.5, 0.94),
                    (1.00, 1.00, PORTAL_PLINTH_Z, 1.00),
                ],
                "band_mats": [MAT_MARBLE_PODIUM, MAT_MARBLE_PODIUM],
                "cap_mat": MAT_MARBLE_PODIUM,
                "cap_uv_bounds": None,
                "cap_uv_world": 128.0,
                "side_uv_world": 128.0,
                "crease_deg": 38.0,
                "physics": "default",
                "tag": f"portal_plinth_{p_idx}",
            }
        )

    for c_tag, (cx_c, cy_c) in (("standby", COMMANDER_STANDBY_XY), ("frontline", COMMANDER_FRONTLINE_XY)):
        lofts.append(
            {
                "cx": cx_c,
                "cy": cy_c,
                "contour_xy": circle_contour_xy(66.0, 24),
                "rings": [
                    (1.06, 1.06, 127.6, 0.84),
                    (1.00, 1.00, COMMANDER_SEAL_Z, 1.00),
                ],
                "band_mats": [MAT_MARBLE_PODIUM],
                "cap_mat": MAT_ARCANE_WELL,
                "cap_uv_bounds": (0.0, 0.0, 1.0, 1.0),
                "cap_half_extents": (66.0, 66.0),
                "side_uv_world": 128.0,
                "crease_deg": 38.0,
                "physics": "default",
                "tag": f"commander_seal_{c_tag}",
            }
        )

    for d_idx, (dx_d, dy_d) in enumerate(DUMMY_SPOTS_XY):
        lofts.append(
            {
                "cx": dx_d,
                "cy": dy_d,
                "contour_xy": circle_contour_xy(74.0, 24),
                "rings": [
                    (1.12, 1.12, 127.5, 0.84),
                    (1.10, 1.10, 136.0, 0.94),
                    (1.02, 1.02, 139.2, 0.78),
                    (1.04, 1.04, 144.5, 0.94),
                    (1.00, 1.00, DUMMY_STAND_Z, 1.00),
                ],
                "band_mats": [MAT_MARBLE_PODIUM, MAT_SMOKED_BASALT, MAT_MARBLE_PODIUM, MAT_MARBLE_PODIUM],
                "cap_mat": MAT_MARBLE_PODIUM,
                "cap_uv_bounds": None,
                "cap_uv_world": 128.0,
                "side_uv_world": 128.0,
                "crease_deg": 38.0,
                "physics": "default",
                "tag": f"dummy_plinth_{d_idx}",
            }
        )

    fx_sf, fy_sf = SOUL_FURNACE_XY
    lofts.append(
        {
            "cx": fx_sf,
            "cy": fy_sf,
            "contour_xy": circle_contour_xy(80.0, 24),
            "rings": [
                (1.12, 1.12, 127.5, 0.82),
                (1.09, 1.09, 134.5, 0.92),
                (1.02, 1.02, 137.5, 0.76),
                (1.04, 1.04, 141.5, 0.94),
                (1.00, 1.00, SOUL_FURNACE_STAND_Z, 1.00),
            ],
            "band_mats": [MAT_SMOKED_BASALT, MAT_MARBLE_PODIUM, MAT_SMOKED_BASALT, MAT_MARBLE_PODIUM],
            "cap_mat": MAT_SMOKED_BASALT,
            "cap_uv_bounds": None,
            "cap_uv_world": 128.0,
            "side_uv_world": 128.0,
            "crease_deg": 38.0,
            "physics": "default",
            "tag": "soul_furnace_plinth",
        }
    )

    tx_bt, ty_bt = BAZAAR_TORMENTOR_XY
    lofts.append(
        {
            "cx": tx_bt,
            "cy": ty_bt,
            "contour_xy": circle_contour_xy(212.0, 36),
            "rings": [
                (1.076, 1.076, 127.5, 0.78),  # lower basalt step r = 228.1u
                (1.070, 1.070, 140.8, 0.90),
                (1.057, 1.057, 142.0, 0.96),
                (1.008, 1.008, 142.2, 0.78),  # upper marble cap tier r = 212u
                (1.008, 1.008, 154.6, 0.96),
                (1.000, 1.000, BAZAAR_TORMENTOR_STAND_Z, 1.00),
            ],
            "band_mats": [
                MAT_SMOKED_BASALT,
                MAT_SMOKED_BASALT,
                MAT_SMOKED_BASALT,
                MAT_MARBLE_PODIUM,
                MAT_MARBLE_PODIUM,
            ],
            "cap_mat": MAT_MARBLE_PODIUM,
            "cap_uv_bounds": None,
            "cap_uv_world": 212.0,
            "side_uv_world": 128.0,
            "crease_deg": 38.0,
            "physics": "default",
            "tag": "bazaar_tormentor_plinth",
        }
    )

    return lofts


def build_lofted_profile_mesh_spec(ox: float, oy: float, spec: dict[str, Any]) -> SanctuaryMeshSpec:
    cx = float(spec["cx"])
    cy = float(spec["cy"])
    contour_xy: list[tuple[float, float]] = list(spec["contour_xy"])
    rings: list[tuple[float, float, float, float]] = list(spec["rings"])
    band_mats: list[str] = list(spec["band_mats"])
    cap_mat = str(spec["cap_mat"])
    cap_uv_bounds: tuple[float, float, float, float] | None = spec.get("cap_uv_bounds")
    cap_uv_world = float(spec.get("cap_uv_world", 128.0))
    side_uv_world = float(spec.get("side_uv_world", 128.0))
    crease_deg = float(spec.get("crease_deg", 38.0))
    physics = str(spec.get("physics", "default"))
    disable_shadows = int(spec.get("disable_shadows", 0))
    render_to_cubemaps = int(spec.get("render_to_cubemaps", 1))
    tag = str(spec.get("tag", "loft"))

    m_cnt = len(contour_xy)
    l_cnt = len(rings)
    if m_cnt < 3 or l_cnt < 2 or len(band_mats) != l_cnt - 1:
        raise ValueError(f"invalid loft spec {tag}: contour={m_cnt}, rings={l_cnt}, band_mats={len(band_mats)}")

    mats: list[str] = []
    mat_to_idx: dict[str, int] = {}
    for mat_p in [*band_mats, cap_mat]:
        if mat_p not in mat_to_idx:
            mat_to_idx[mat_p] = len(mats)
            mats.append(mat_p)

    positions: list[tuple[float, float, float]] = []
    for sx_r, sy_r, z_r, _ao_r in rings:
        for bx, by in contour_xy:
            positions.append((round(sx_r * bx, 3), round(sy_r * by, 3), round(z_r, 3)))
    z_cap = round(rings[-1][2], 3)
    v_center = len(positions)
    positions.append((0.0, 0.0, z_cap))

    s_arc = [0.0] * (m_cnt + 1)
    for m_i in range(m_cnt):
        x0, y0 = contour_xy[m_i]
        x1, y1 = contour_xy[(m_i + 1) % m_cnt]
        s_arc[m_i + 1] = s_arc[m_i] + math.hypot(x1 - x0, y1 - y0)
    mean_rad = max(16.0, s_arc[m_cnt] / (2.0 * math.pi))

    v_prof = [0.0] * l_cnt
    for k_i in range(l_cnt - 1):
        sx0, sy0, z0, _ = rings[k_i]
        sx1, sy1, z1, _ = rings[k_i + 1]
        dr = mean_rad * 0.5 * ((sx1 - sx0) + (sy1 - sy0))
        dz = z1 - z0
        step_len = math.hypot(dr, dz)
        if step_len <= 1e-4:
            raise ValueError(f"degenerate loft step {k_i} in {tag}")
        v_prof[k_i + 1] = v_prof[k_i] + step_len

    sx_top, sy_top, _, _ = rings[-1]
    if spec.get("cap_half_extents") is not None:
        cap_hx, cap_hy = float(spec["cap_half_extents"][0]), float(spec["cap_half_extents"][1])
    else:
        cap_hx = max(1.0, max(abs(sx_top * bx) for bx, _ in contour_xy))
        cap_hy = max(1.0, max(abs(sy_top * by) for _, by in contour_xy))

    def _eval_cap_uv(lx: float, ly: float) -> tuple[float, float]:
        if cap_uv_bounds is not None:
            u0, v0, u1, v1 = cap_uv_bounds
            tu = clamp01((lx + cap_hx) / (2.0 * cap_hx))
            tv = clamp01((cap_hy - ly) / (2.0 * cap_hy))
            return (u0 + tu * (u1 - u0), v0 + tv * (v1 - v0))
        return ((ox + cx + lx) / cap_uv_world, -(oy + cy + ly) / cap_uv_world)

    faces: list[tuple[int, ...]] = []
    face_mat: list[int] = []
    f_uvs: list[tuple[tuple[float, float], ...]] = []
    f_aos: list[tuple[float, ...]] = []

    n_side_faces = (l_cnt - 1) * m_cnt
    for k_i in range(l_cnt - 1):
        ao0 = float(rings[k_i][3])
        ao1 = float(rings[k_i + 1][3])
        v0_uv = -v_prof[k_i] / side_uv_world
        v1_uv = -v_prof[k_i + 1] / side_uv_world
        m_idx = mat_to_idx[band_mats[k_i]]
        for m_i in range(m_cnt):
            m_nxt = (m_i + 1) % m_cnt
            faces.append((k_i * m_cnt + m_i, k_i * m_cnt + m_nxt, (k_i + 1) * m_cnt + m_nxt, (k_i + 1) * m_cnt + m_i))
            u0_uv = s_arc[m_i] / side_uv_world
            u1_uv = s_arc[m_i + 1] / side_uv_world
            f_uvs.append(((u0_uv, v0_uv), (u1_uv, v0_uv), (u1_uv, v1_uv), (u0_uv, v1_uv)))
            f_aos.append((ao0, ao0, ao1, ao1))
            face_mat.append(m_idx)

    cap_m_idx = mat_to_idx[cap_mat]
    uv_ctr = _eval_cap_uv(0.0, 0.0)
    top_base = (l_cnt - 1) * m_cnt
    for m_i in range(m_cnt):
        m_nxt = (m_i + 1) % m_cnt
        va = top_base + m_i
        vb = top_base + m_nxt
        faces.append((va, vb, v_center))
        pa, pb = positions[va], positions[vb]
        f_uvs.append((_eval_cap_uv(pa[0], pa[1]), _eval_cap_uv(pb[0], pb[1]), uv_ctr))
        f_aos.append((1.0, 1.0, 1.0))
        face_mat.append(cap_m_idx)

    topo = build_halfedges(len(positions), faces)
    e_vert, face_hes = topo[1], topo[5]
    n_he = len(e_vert)
    n_f = len(faces)
    cos_thr = math.cos(math.radians(crease_deg))

    f_nrm: list[tuple[float, float, float]] = [(0.0, 0.0, 1.0)] * n_f
    v_side_faces: list[list[int]] = [[] for _ in range(len(positions))]
    for fi, loop in enumerate(faces):
        p0, p1, p2 = positions[loop[0]], positions[loop[1]], positions[loop[2]]
        ux, uy, uz = p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]
        vx, vy, vz = p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]
        f_nrm[fi] = _norm3(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
        if fi < n_side_faces:
            for vi in loop:
                v_side_faces[vi].append(fi)

    contour_tan: list[tuple[float, float]] = []
    for m_i in range(m_cnt):
        xp, yp = contour_xy[(m_i - 1) % m_cnt]
        xn, yn = contour_xy[(m_i + 1) % m_cnt]
        dx_c, dy_c = xn - xp, yn - yp
        ln_c = math.hypot(dx_c, dy_c) or 1.0
        contour_tan.append((dx_c / ln_c, dy_c / ln_c))

    he_uv: list[tuple[float, float]] = [(0.0, 0.0)] * n_he
    he_nrm: list[tuple[float, float, float]] = [(0.0, 0.0, 1.0)] * n_he
    he_tan: list[tuple[float, float, float, float]] = [(1.0, 0.0, 0.0, -1.0)] * n_he
    he_tint: list[tuple[float, float, float, float]] = [(1.0, 1.0, 1.0, 1.0)] * n_he
    face_au: list[tuple[float, float, float, float]] = [(1.0, 0.0, 0.0, 0.0)] * n_f
    face_av: list[tuple[float, float, float, float]] = [(0.0, -1.0, 0.0, 0.0)] * n_f

    for fi, hs in enumerate(face_hes):
        d_len = len(hs)
        fnx, fny, fnz = f_nrm[fi]
        is_cap = fi >= n_side_faces
        if not is_cap:
            ct_x, ct_y = contour_tan[fi % m_cnt]
            face_au[fi] = (ct_x, ct_y, 0.0, 0.0)
            face_av[fi] = (0.0, 0.0, -1.0, 0.0)
        for t_i, h in enumerate(hs):
            corner = (t_i + 1) % d_len
            vi = e_vert[h]
            if vi != faces[fi][corner]:
                raise ValueError(f"halfedge head mismatch in {tag}")
            he_uv[h] = f_uvs[fi][corner]
            ao_v = round(f_aos[fi][corner], 3)
            he_tint[h] = (ao_v, ao_v, ao_v, 1.0)
            if is_cap:
                he_nrm[h] = (0.0, 0.0, 1.0)
                he_tan[h] = (1.0, 0.0, 0.0, -1.0)
            else:
                sx_n = sy_n = sz_n = 0.0
                for fj in v_side_faces[vi]:
                    gnx, gny, gnz = f_nrm[fj]
                    if fnx * gnx + fny * gny + fnz * gnz >= cos_thr:
                        sx_n += gnx
                        sy_n += gny
                        sz_n += gnz
                nrm = _norm3(sx_n, sy_n, sz_n) if (sx_n * sx_n + sy_n * sy_n + sz_n * sz_n) > 1e-9 else (fnx, fny, fnz)
                he_nrm[h] = nrm
                tx_c, ty_c = contour_tan[vi % m_cnt]
                he_tan[h] = _tangent(nrm, tx_c, ty_c, 0.0, -1.0)

    return make_poly_mesh_spec(
        (ox + cx, oy + cy, 0.0),
        positions,
        faces,
        face_mat,
        mats,
        he_uv,
        he_nrm,
        he_tan,
        None,
        [(0.25, 0.25)] * n_f,
        face_au,
        face_av,
        topo,
        he_tint=he_tint,
        physics=physics,
        disable_shadows=disable_shadows,
        render_to_cubemaps=render_to_cubemaps,
        tag=tag,
    )


def build_closed_cylinder_mesh_spec(
    ox: float,
    oy: float,
    cx: float,
    cy: float,
    *,
    radius: float,
    z_min: float,
    z_max: float,
    n_verts: int = 16,
    material: str = MAT_MAPEDGECLIP,
    physics: str = "default",
    disable_shadows: int = 1,
    render_to_cubemaps: int = 0,
    tag: str = "closed_cylinder_clip",
) -> SanctuaryMeshSpec:
    """Build a watertight, closed manifold N-gon cylinder mesh (`0`-edict `mapedgeclip.vmat` `.gnv` blocker)."""
    if n_verts < 3 or radius <= 0.0 or z_min >= z_max:
        raise ValueError(f"invalid closed cylinder spec {tag}: n={n_verts}, r={radius}, z=[{z_min}, {z_max}]")
    contour = circle_contour_xy(radius, n_verts)
    positions: list[tuple[float, float, float]] = []
    for bx, by in contour:
        positions.append((bx, by, round(z_min, 3)))
    for bx, by in contour:
        positions.append((bx, by, round(z_max, 3)))
    v_bot_center = len(positions)
    positions.append((0.0, 0.0, round(z_min, 3)))
    v_top_center = len(positions)
    positions.append((0.0, 0.0, round(z_max, 3)))

    faces: list[tuple[int, ...]] = []
    for k in range(n_verts):
        k_nxt = (k + 1) % n_verts
        faces.append((k, k_nxt, n_verts + k_nxt, n_verts + k))
    for k in range(n_verts):
        k_nxt = (k + 1) % n_verts
        faces.append((n_verts + k, n_verts + k_nxt, v_top_center))
    for k in range(n_verts):
        k_nxt = (k + 1) % n_verts
        faces.append((k_nxt, k, v_bot_center))

    topo = build_halfedges(len(positions), faces)
    e_vert, face_hes = topo[1], topo[5]
    n_he = len(e_vert)
    n_f = len(faces)
    he_uv: list[tuple[float, float]] = [(0.0, 0.0)] * n_he
    he_nrm: list[tuple[float, float, float]] = [(0.0, 0.0, 1.0)] * n_he
    he_tan: list[tuple[float, float, float, float]] = [(1.0, 0.0, 0.0, -1.0)] * n_he
    face_au: list[tuple[float, float, float, float]] = [(1.0, 0.0, 0.0, 0.0)] * n_f
    face_av: list[tuple[float, float, float, float]] = [(0.0, -1.0, 0.0, 0.0)] * n_f

    for fi, hs in enumerate(face_hes):
        p0, p1, p2 = positions[faces[fi][0]], positions[faces[fi][1]], positions[faces[fi][2]]
        ux, uy, uz = p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]
        vx, vy, vz = p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]
        nrm = _norm3(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
        tan = _tangent(nrm, 1.0, 0.0, 0.0, -1.0) if abs(nrm[0]) < 0.9 else _tangent(nrm, 0.0, 1.0, 0.0, -1.0)
        if fi < n_verts:
            face_au[fi] = (tan[0], tan[1], 0.0, 0.0)
            face_av[fi] = (0.0, 0.0, -1.0, 0.0)
        for h in hs:
            px, py, pz = positions[e_vert[h]]
            he_uv[h] = (px / 128.0, (pz if fi < n_verts else -py) / 128.0)
            he_nrm[h] = nrm
            he_tan[h] = tan

    return make_poly_mesh_spec(
        (ox + cx, oy + cy, 0.0),
        positions,
        faces,
        [0] * n_f,
        [material],
        he_uv,
        he_nrm,
        he_tan,
        None,
        [(0.25, 0.25)] * n_f,
        face_au,
        face_av,
        topo,
        he_tint=None,
        physics=physics,
        disable_shadows=disable_shadows,
        render_to_cubemaps=render_to_cubemaps,
        tag=tag,
    )


def build_square_post_lanterns_mesh_spec(
    ox: float,
    oy: float,
    spots: list[tuple[float, float, float]],
) -> SanctuaryMeshSpec:
    positions: list[tuple[float, float, float]] = []
    faces: list[tuple[int, ...]] = []
    face_mat: list[int] = []
    f_uvs: list[tuple[tuple[float, float], ...]] = []
    f_aos: list[tuple[float, ...]] = []

    prof: tuple[tuple[float, float, float], ...] = (
        (18.0, -1.0, 0.62),
        (17.5, +6.5, 0.72),
        (14.5, +9.0, 0.78),
        (14.5, +31.0, 1.00),
        (19.0, +32.8, 0.76),
        (13.0, +36.2, 0.84),
        (4.5, +38.5, 0.90),
    )
    band_mat_ids = (1, 1, 0, 1, 1, 1)

    for cx_l, cy_l, z0_l in spots:
        v_base = len(positions)
        for hw_r, dz_r, _ao_r in prof:
            zz = round(z0_l + dz_r, 2)
            positions.extend(
                [
                    (round(cx_l - hw_r, 2), round(cy_l - hw_r, 2), zz),
                    (round(cx_l + hw_r, 2), round(cy_l - hw_r, 2), zz),
                    (round(cx_l + hw_r, 2), round(cy_l + hw_r, 2), zz),
                    (round(cx_l - hw_r, 2), round(cy_l + hw_r, 2), zz),
                ]
            )
        v_apex = len(positions)
        positions.append((round(cx_l, 2), round(cy_l, 2), round(z0_l + 39.5, 2)))

        for k_r, m_id in enumerate(band_mat_ids):
            ao0 = prof[k_r][2]
            ao1 = prof[k_r + 1][2]
            for s_i in range(4):
                s_nxt = (s_i + 1) % 4
                q = (v_base + k_r * 4 + s_i, v_base + k_r * 4 + s_nxt, v_base + (k_r + 1) * 4 + s_nxt, v_base + (k_r + 1) * 4 + s_i)
                faces.append(q)
                face_mat.append(m_id)
                if m_id == 0:
                    f_uvs.append(((0.0, 1.0), (1.0, 1.0), (1.0, 0.0), (0.0, 0.0)))
                    f_aos.append((1.0, 1.0, 0.66, 0.66))
                else:
                    f_uvs.append(((0.0, 1.0), (0.5, 1.0), (0.5, 0.75), (0.0, 0.75)))
                    f_aos.append((ao0, ao0, ao1, ao1))

        top_ring = v_base + (len(prof) - 1) * 4
        for s_i in range(4):
            s_nxt = (s_i + 1) % 4
            faces.append((top_ring + s_i, top_ring + s_nxt, v_apex))
            face_mat.append(1)
            f_uvs.append(((0.0, 0.5), (0.25, 0.5), (0.125, 0.25)))
            f_aos.append((0.90, 0.90, 0.95))

    topo = build_halfedges(len(positions), faces)
    e_vert, face_hes = topo[1], topo[5]
    n_he = len(e_vert)
    n_f = len(faces)
    he_uv: list[tuple[float, float]] = [(0.0, 0.0)] * n_he
    he_nrm: list[tuple[float, float, float]] = [(0.0, 0.0, 1.0)] * n_he
    he_tan: list[tuple[float, float, float, float]] = [(1.0, 0.0, 0.0, -1.0)] * n_he
    he_tint: list[tuple[float, float, float, float]] = [(1.0, 1.0, 1.0, 1.0)] * n_he

    for fi, hs in enumerate(face_hes):
        p0, p1, p2 = positions[faces[fi][0]], positions[faces[fi][1]], positions[faces[fi][2]]
        ux, uy, uz = p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]
        vx, vy, vz = p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]
        nrm = _norm3(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
        tan = _tangent(nrm, 1.0, 0.0, 0.0, -1.0) if abs(nrm[0]) < 0.9 else _tangent(nrm, 0.0, 1.0, 0.0, -1.0)
        d_len = len(hs)
        for t_i, h in enumerate(hs):
            corner = (t_i + 1) % d_len
            if e_vert[h] != faces[fi][corner]:
                raise ValueError(f"halfedge head mismatch at face {fi}")
            he_uv[h] = f_uvs[fi][corner]
            he_nrm[h] = nrm
            he_tan[h] = tan
            ao_v = f_aos[fi][corner]
            he_tint[h] = (ao_v, ao_v, ao_v, 1.0)

    return make_poly_mesh_spec(
        (ox, oy, 0.0),
        positions,
        faces,
        face_mat,
        [MAT_AMBER_LANTERN, MAT_SMOKED_BASALT],
        he_uv,
        he_nrm,
        he_tan,
        None,
        [(0.25, 0.25)] * n_f,
        [(1.0, 0.0, 0.0, 0.0)] * n_f,
        [(0.0, 0.0, -1.0, 0.0)] * n_f,
        topo,
        he_tint=he_tint,
        physics="none",
        disable_shadows=0,
        render_to_cubemaps=0,
        tag="sanctuary_post_lanterns",
    )


def build_home_courtyard_lawn_mesh_spec(ox: float, oy: float) -> SanctuaryMeshSpec:
    nx_g, ny_g = 48, 24
    x0, x1 = -1548.0, +1548.0
    y0, y1 = -692.0, +740.0
    nvx = nx_g + 1
    positions: list[tuple[float, float, float]] = []
    v_blend: list[tuple[float, float, float, float]] = []
    v_tint: list[tuple[float, float, float, float]] = []

    for j in range(ny_g + 1):
        vy = round(y0 + (y1 - y0) * (j / ny_g), 2)
        for i in range(nx_g + 1):
            vx = round(x0 + (x1 - x0) * (i / nx_g), 2)
            positions.append((vx, vy, FLOOR_Z))
            base_rx = 1430.0
            rill_ymin, rill_ymax = (-120.0, 540.0) if vx < 0.0 else (-684.0, 336.0)
            rill_x = base_rx + 20.0 * math.sin(max(rill_ymin, min(vy, rill_ymax)) / 185.0)
            dy_rill = max(0.0, vy - rill_ymax, rill_ymin - vy)
            d_rill = math.hypot(abs(vx) - rill_x, dy_rill)
            wet_bed = 1.0 - smoothstep(10.0, 36.0, d_rill)
            wet_bank = 1.0 - smoothstep(18.0, 68.0, d_rill)
            mottle = 0.5 + 0.5 * math.sin(vx / 145.0 + 0.6) * math.cos(vy / 135.0 - 0.4)
            north_stone = smoothstep(640.0, 735.0, vy) * (1.0 - smoothstep(520.0, 700.0, abs(vx)))
            w1 = round(min(0.68, 0.28 * north_stone + 0.56 * wet_bed), 2)
            w2 = round(min(0.76, 0.22 * mottle + 0.44 * wet_bank), 2)
            if w1 + w2 > 0.96:
                sc_b = 0.96 / (w1 + w2)
                w1, w2 = round(w1 * sc_b, 2), round(w2 * sc_b, 2)
            v_blend.append((w1, w2, 0.0, 0.0))
            ao = 0.94 - 0.26 * wet_bed - 0.08 * wet_bank - 0.05 * mottle
            v_tint.append((round(ao * 0.93, 3), round(ao * 0.99, 3), round(ao * 0.90, 3), 0.35))

    faces: list[tuple[int, ...]] = []
    for j in range(ny_g):
        for i in range(nx_g):
            v00 = j * nvx + i
            v10 = v00 + 1
            v01 = v00 + nvx
            v11 = v01 + 1
            faces.append((v00, v10, v11, v01))

    topo = build_halfedges(len(positions), faces)
    e_vert = topo[1]
    n_he = len(e_vert)
    n_f = len(faces)
    he_uv: list[tuple[float, float]] = [(0.0, 0.0)] * n_he
    he_bl: list[tuple[float, float, float, float]] = [(0.0, 0.0, 0.0, 0.0)] * n_he
    he_tn: list[tuple[float, float, float, float]] = [(0.92, 0.98, 0.90, 0.35)] * n_he
    for h in range(n_he):
        vi = e_vert[h]
        px, py, _ = positions[vi]
        he_uv[h] = ((ox + px) / 160.0, -(oy + py) / 160.0)
        he_bl[h] = v_blend[vi]
        he_tn[h] = v_tint[vi]

    return make_poly_mesh_spec(
        (ox, oy, 0.0),
        positions,
        faces,
        [0] * n_f,
        [MAT_COURTYARD_LAWN],
        he_uv,
        [(0.0, 0.0, 1.0)] * n_he,
        [(1.0, 0.0, 0.0, -1.0)] * n_he,
        he_bl,
        [(0.25, 0.25)] * n_f,
        [(1.0, 0.0, 0.0, 0.0)] * n_f,
        [(0.0, -1.0, 0.0, 0.0)] * n_f,
        topo,
        he_tint=he_tn,
        he_blend1=[BLEND_SOFTNESS_VEC] * n_he,
        physics="default",
        disable_shadows=0,
        render_to_cubemaps=1,
        tag="home_courtyard_lawn",
    )


class _OverlayBatcher:
    def __init__(self, ox: float, oy: float) -> None:
        self.ox = ox
        self.oy = oy
        self._by_mat: dict[str, dict[str, Any]] = {}

    def add_declarative_overlay(
        self,
        ov: dict[str, Any],
        z_sampler: Callable[[float, float], float],
    ) -> None:
        cx = float(ov["cx"])
        cy = float(ov["cy"])
        half_w = float(ov["half_w"])
        half_h = float(ov["half_h"])
        yaw_deg = float(ov.get("yaw", 0.0))
        z_lift = float(ov.get("z_lift", 1.2))
        material = str(ov["material"])

        lh_w, lh_h = half_w, half_h
        if abs((abs(yaw_deg) % 180.0) - 90.0) < 1e-2 and half_h > 2.5 * half_w:
            lh_w, lh_h = half_h, half_w

        rad = math.radians(yaw_deg)
        ca, sa = math.cos(rad), math.sin(rad)
        positions: list[tuple[float, float, float]] = []
        uvs_grid: list[tuple[float, float]] = []
        for r in range(2):
            v01 = float(r)
            ly = -lh_h + 2.0 * lh_h * v01
            for c in range(2):
                u01 = float(c)
                lx = -lh_w + 2.0 * lh_w * u01
                wx = cx + lx * ca - ly * sa
                wy = cy + lx * sa + ly * ca
                positions.append((wx, wy, float(z_sampler(wx, wy)) + z_lift))
                uvs_grid.append((u01, 1.0 - v01))

        faces: list[tuple[int, ...]] = [(0, 1, 3, 2)]
        f_uvs = [(uvs_grid[0], uvs_grid[1], uvs_grid[3], uvs_grid[2])]
        topo = build_halfedges(len(positions), faces)
        e_vert, face_hes = topo[1], topo[5]
        n_he = len(e_vert)
        he_uv = [(0.0, 0.0)] * n_he
        for fi, hs in enumerate(face_hes):
            for t_i, h in enumerate(hs):
                he_uv[h] = f_uvs[fi][(t_i + 1) % len(hs)]

        b = self._by_mat.setdefault(
            material,
            {
                "positions": [],
                "faces": [],
                "v_edge": [],
                "e_vert": [],
                "e_next": [],
                "e_face": [],
                "f_edge": [],
                "he_uv": [],
                "he_nrm": [],
                "he_tan": [],
                "face_scale": [],
                "face_au": [],
                "face_av": [],
            },
        )
        v0 = len(b["positions"])
        h0 = len(b["e_vert"])
        f0 = len(b["faces"])
        v_edge_p, e_vert_p, e_next_p, e_face_p, f_edge_p, _ = topo
        b["positions"].extend(positions)
        b["faces"].extend(tuple(v0 + vi for vi in f) for f in faces)
        b["v_edge"].extend(h0 + ve for ve in v_edge_p)
        b["e_vert"].extend(v0 + ev for ev in e_vert_p)
        b["e_next"].extend(h0 + en for en in e_next_p)
        b["e_face"].extend((-1 if ef < 0 else f0 + ef) for ef in e_face_p)
        b["f_edge"].extend(h0 + fe for fe in f_edge_p)
        b["he_uv"].extend(he_uv)
        b["he_nrm"].extend([(0.0, 0.0, 1.0)] * n_he)
        b["he_tan"].extend([(ca, sa, 0.0, -1.0)] * n_he)
        b["face_scale"].append((0.25, 0.25))
        b["face_au"].append((ca, sa, 0.0, 0.0))
        b["face_av"].append((sa, -ca, 0.0, 0.0))

    def build_specs(self) -> list[SanctuaryMeshSpec]:
        out: list[SanctuaryMeshSpec] = []
        for material, b in self._by_mat.items():
            nf = len(b["faces"])
            n_he = len(b["e_vert"])
            topo = (b["v_edge"], b["e_vert"], b["e_next"], b["e_face"], b["f_edge"], None)
            out.append(
                make_poly_mesh_spec(
                    (self.ox, self.oy, 0.0),
                    b["positions"],
                    b["faces"],
                    [0] * nf,
                    [material],
                    b["he_uv"],
                    b["he_nrm"],
                    b["he_tan"],
                    None,
                    b["face_scale"],
                    b["face_au"],
                    b["face_av"],
                    topo,
                    he_tint=[NEUTRAL_OVERLAY_TINT] * n_he,
                    physics="none",
                    disable_shadows=1,
                    render_to_cubemaps=0,
                    tag="overlay",
                )
            )
        return out


def build_flow_ribbon_mesh_spec(
    ox: float,
    oy: float,
    ribbon: dict[str, Any],
    *,
    uv_repeat: float = 384.0,
) -> SanctuaryMeshSpec | None:
    raw_pts = ribbon.get("points") or []
    pts: list[tuple[float, float, float]] = []
    for p in raw_pts:
        px, py, pz = float(p[0]), float(p[1]), float(p[2])
        if not pts or math.hypot(px - pts[-1][0], py - pts[-1][1]) >= 2.0:
            pts.append((px, py, pz))
    if len(pts) < 2:
        return None

    hw = max(8.0, float(ribbon["half_w"]))
    material = str(ribbon["material"])
    raw_center = ribbon.get("center_rgb", (0.16, 0.21, 0.22, 0.42))
    rgb_cap = 0.96 if bool(ribbon.get("allow_bright_tint", False)) else 0.22
    cr_pk = min(rgb_cap, max(0.0, float(raw_center[0])))
    cg_pk = min(rgb_cap, max(0.0, float(raw_center[1])))
    cb_pk = min(rgb_cap, max(0.0, float(raw_center[2])))
    ca_pk = min(1.0, max(0.0, float(raw_center[3]) if len(raw_center) > 3 else 0.42))
    m = len(pts)
    positions: list[tuple[float, float, float]] = []
    uv_rows: list[tuple[tuple[float, float], tuple[float, float], tuple[float, float]]] = []
    end_weights: list[float] = []
    tan_rows: list[tuple[float, float, float]] = []
    s_acc = 0.0

    for k in range(m):
        x, y, z = pts[k]
        if k > 0:
            s_acc += math.sqrt((x - pts[k - 1][0]) ** 2 + (y - pts[k - 1][1]) ** 2 + (z - pts[k - 1][2]) ** 2)
        p_prev = pts[max(0, k - 1)]
        p_next = pts[min(m - 1, k + 1)]
        dx_t = p_next[0] - p_prev[0]
        dy_t = p_next[1] - p_prev[1]
        dz_t = p_next[2] - p_prev[2]
        len_xy = math.hypot(dx_t, dy_t) or 1.0
        tx2, ty2 = dx_t / len_xy, dy_t / len_xy
        nx_l, ny_l = -ty2, tx2
        positions.append((x - nx_l * hw, y - ny_l * hw, z))
        positions.append((x, y, z))
        positions.append((x + nx_l * hw, y + ny_l * hw, z))
        u_val = s_acc / uv_repeat
        uv_rows.append(((u_val, 0.0), (u_val, 0.5), (u_val, 1.0)))
        end_weights.append(0.15 if (k == 0 or k == m - 1) else 1.0)
        tan_rows.append(_norm3(dx_t, dy_t, dz_t))

    faces: list[tuple[int, ...]] = []
    face_uvs: list[tuple[tuple[float, float], ...]] = []
    face_weights: list[tuple[float, float, float, float]] = []
    face_tans: list[tuple[float, float, float]] = []
    for k in range(m - 1):
        r0, m0, l0 = 3 * k, 3 * k + 1, 3 * k + 2
        r1, m1, l1 = 3 * (k + 1), 3 * (k + 1) + 1, 3 * (k + 1) + 2
        w0, w1 = end_weights[k], end_weights[k + 1]
        faces.append((r0, r1, m1, m0))
        face_uvs.append((uv_rows[k][0], uv_rows[k + 1][0], uv_rows[k + 1][1], uv_rows[k][1]))
        face_weights.append((0.0, 0.0, w1, w0))
        face_tans.append(tan_rows[k])
        faces.append((m0, m1, l1, l0))
        face_uvs.append((uv_rows[k][1], uv_rows[k + 1][1], uv_rows[k + 1][2], uv_rows[k][2]))
        face_weights.append((w0, w1, 0.0, 0.0))
        face_tans.append(tan_rows[k])

    positions, faces = split_pinch_vertices(positions, faces)
    topo = build_halfedges(len(positions), faces)
    e_vert, face_hes = topo[1], topo[5]
    n_he = len(e_vert)
    he_uv = [(0.0, 0.0)] * n_he
    he_nrm = [(0.0, 0.0, 1.0)] * n_he
    he_tan = [(1.0, 0.0, 0.0, -1.0)] * n_he
    he_tint = [(0.0, 0.0, 0.0, 0.0)] * n_he
    for fi, hs in enumerate(face_hes):
        f_uv = face_uvs[fi]
        f_w = face_weights[fi]
        tx3, ty3, tz3 = face_tans[fi]
        p0, p1, p2 = positions[faces[fi][0]], positions[faces[fi][1]], positions[faces[fi][2]]
        ux, uy, uz = p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]
        vx, vy, vz = p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]
        nrm = _norm3(uy * vz - uz * vy, uz * vx - ux * vz, max(1e-3, ux * vy - uy * vx))
        t_vec = _tangent(nrm, tx3, ty3, tz3, -1.0)
        for t_i, h in enumerate(hs):
            v_slot = (t_i + 1) % len(hs)
            he_uv[h] = f_uv[v_slot]
            he_nrm[h] = nrm
            he_tan[h] = t_vec
            wt = f_w[v_slot]
            he_tint[h] = (round(cr_pk * wt, 4), round(cg_pk * wt, 4), round(cb_pk * wt, 4), round(ca_pk * wt, 4))
    nf = len(faces)
    return make_poly_mesh_spec(
        (ox, oy, 0.0),
        positions,
        faces,
        [0] * nf,
        [material],
        he_uv,
        he_nrm,
        he_tan,
        None,
        [(0.375, 0.375)] * nf,
        [(1.0, 0.0, 0.0, 0.0)] * nf,
        [(0.0, -1.0, 0.0, 0.0)] * nf,
        topo,
        he_tint=he_tint,
        physics="none",
        disable_shadows=1,
        render_to_cubemaps=0,
        tag="flow_ribbon",
    )


# =============================================================================================
# 4. Declarative Sanctuary Props, Lighting, Overlays & Complete Bundle Builder
# =============================================================================================
def fmt_f(v: float) -> str:
    if abs(v) < 1e-6:
        return "0"
    s = f"{v:.4f}".rstrip("0").rstrip(".")
    return "0" if s in ("-0", "") else s


def _scale_vec3(scale: float | tuple[float, float, float]) -> tuple[float, float, float]:
    if isinstance(scale, (tuple, list)):
        return (round(float(scale[0]), 4), round(float(scale[1]), 4), round(float(scale[2]), 4))
    s = round(float(scale), 4)
    return (s, s, s)


def make_entity_spec(
    classname: str,
    origin: tuple[float, float, float],
    props: dict[str, str],
    *,
    angles: tuple[float, float, float] = (0.0, 0.0, 0.0),
    scales: tuple[float, float, float] = (1.0, 1.0, 1.0),
    child_meshes: list[SanctuaryMeshSpec] | None = None,
) -> SanctuaryEntitySpec:
    return SanctuaryEntitySpec(
        classname=classname,
        origin=origin,
        angles=angles,
        scales=scales,
        properties={"classname": classname, **{str(k): str(v) for k, v in props.items()}},
        child_meshes=list(child_meshes) if child_meshes else [],
    )


def _prop_dict(
    model: str,
    dx: float,
    dy: float,
    z: float,
    *,
    classname: str = "prop_static",
    pitch: float = 0.0,
    yaw: float = 0.0,
    roll: float = 0.0,
    scale: float | tuple[float, float, float] = 1.0,
    skin: str = "0",
    rendercolor: str = "255 255 255 255",
    solid: str = "0",
    anim: str = "",
    disable_shadows: str = "0",
) -> dict[str, Any]:
    return {
        "classname": classname,
        "model": model,
        "dx": round(float(dx), 2),
        "dy": round(float(dy), 2),
        "z": round(float(z), 2),
        "pitch": round(float(pitch), 2),
        "yaw": round(float(yaw), 2),
        "roll": round(float(roll), 2),
        "scale": _scale_vec3(scale) if isinstance(scale, tuple) else round(float(scale), 4),
        "skin": str(skin),
        "rendercolor": str(rendercolor),
        "solid": str(solid),
        "anim": str(anim),
        "disable_shadows": str(disable_shadows),
    }


def _declarative_prop_to_entity_spec(ox: float, oy: float, p: dict[str, Any]) -> SanctuaryEntitySpec:
    cls = str(p.get("classname", "prop_static"))
    model = str(p.get("model", ""))
    dx = float(p["dx"])
    dy = float(p["dy"])
    z = float(p["z"])
    pitch = float(p.get("pitch", 0.0))
    yaw = float(p.get("yaw", 0.0))
    roll = float(p.get("roll", 0.0))
    scale = _scale_vec3(p.get("scale", 1.0))
    skin = str(p.get("skin", "0"))
    rendercolor = str(p.get("rendercolor", "255 255 255 255"))
    solid = str(p.get("solid", "0"))
    anim = str(p.get("anim", ""))
    dis_shd = str(p.get("disable_shadows", "0"))

    if cls == "prop_dynamic_client_fadeout":
        kv = {
            "model": model,
            "solid": "0",
            "skin": skin,
            "CreateNavObstacle": "0",
            "AnimateOnServer": "0",
            "disableshadows": "1",
            "renderamt": "255",
            "rendercolor": rendercolor,
            "fade_out_mode": "1",
            "fade_time": "0.5",
            "fade_radius": "0.6",
            "fade_radius_end": "0.2",
        }
        if anim:
            kv["DefaultAnim"] = anim
        return make_entity_spec(cls, (ox + dx, oy + dy, z), kv, angles=(pitch, yaw, roll), scales=scale)

    if cls in ("prop_dynamic_clientside", "ambient_creatures"):
        is_critter = cls == "ambient_creatures"
        kv = {
            "model": model,
            "solid": "0",
            "skin": skin,
            "DefaultAnim": anim,
            "defaultanim": anim,
            "idleanim": anim,
            "disableshadows": dis_shd,
            "fademindist": "4800" if is_critter else "-1",
            "fademaxdist": "6000" if is_critter else "0",
            "renderamt": "255",
            "rendercolor": rendercolor,
        }
        if anim:
            kv["animationloopmode"] = "ANIM_LOOP_MODE_LOOPING"
            kv["idleanimationloopmode"] = "ANIM_LOOP_MODE_LOOPING"
        if is_critter:
            kv["showatday"] = "1"
            kv["showatnight"] = "1"
            kv["show_in_fog"] = "1"
        else:
            kv["CreateNavObstacle"] = "0"
            kv["AnimateOnServer"] = "0"
        return make_entity_spec(cls, (ox + dx, oy + dy, z), kv, angles=(pitch, yaw, roll), scales=scale)

    return make_entity_spec(
        "prop_static",
        (ox + dx, oy + dy, z),
        {
            "model": model,
            "solid": solid,
            "skin": skin,
            "disableshadows": dis_shd,
            "screenspacefade": "0",
            "fademindist": "-1",
            "fademaxdist": "0",
            "fadescale": "1",
            "detailgeometry": "0",
            "baketoworld": "0",
            "renderamt": "255",
            "rendercolor": rendercolor,
            "rendertocubemaps": "1",
            "precomputelightprobes": "1",
            "bakelighting": "-1",
            "disableinlowquality": "0",
        },
        angles=(pitch, yaw, roll),
        scales=scale,
    )


def _build_home_lightinfo_kv(map_stem: str = "outworld_tavern") -> dict[str, str]:
    return {
        "targetname": "ot_lightinfo_home",
        "inner_radius": "2500",
        "outer_radius": "3800",
        "color_day": "196 204 208 255",
        "color_night": "196 204 208 255",
        "light_scale_day": "3.20",
        "light_scale_night": "3.20",
        "ambient_color_day": "98 148 158 255",
        "ambient_scale_day": "3.15",
        "ambient_color_night": "98 148 158 255",
        "ambient_scale_night": "3.15",
        "shadow_color_day": "116 148 148 255",
        "shadow_color_night": "116 148 148 255",
        "shadow_secondary_color_day": "142 162 156 255",
        "shadow_secondary_color_night": "142 162 156 255",
        "shadow_scale_day": "0.95",
        "shadow_scale_night": "0.95",
        "shadow_ground_scale_day": "0.90",
        "shadow_ground_scale_night": "0.90",
        "specular_color_day": "128 162 170 255",
        "specular_color_night": "128 162 170 255",
        "specular_power_day": "-1",
        "specular_power_night": "-1",
        "light_direction_day": "55 315 0",
        "light_direction_night": "55 315 0",
        "ambient_direction_day": "0 115 0",
        "ambient_direction_night": "0 115 0",
        "specular_direction_day": "64 285 0",
        "specular_direction_night": "64 285 0",
        "fog_color_day": "148 184 192",
        "fog_color_night": "148 184 192",
        "fog_start_day": "2600",
        "fog_start_night": "2600",
        "fog_end_day": "7600",
        "fog_end_night": "7600",
        "fow_darkess_day": "2.5",
        "fow_darkess_night": "2.5",
        "skybox_material_day": "materials/skybox/sky_ti9.vmat",
        "skybox_material_night": "materials/skybox/sky_ti9.vmat",
        "skybox_tint_color_day": "255 255 255 255",
        "skybox_tint_color_night": "255 255 255 255",
        "height_fog_type": "0",
        "height_fog_color_day": "176 206 214 0",
        "height_fog_color_night": "176 206 214 0",
        "height_fog_max_z": "72.0",
        "height_fog_density_day": "0.07",
        "height_fog_density_night": "0.07",
        "height_fog_falloff": "0.82",
        "height_fog_texture0": "materials/dev/fow_clouds_01.vtex",
        "height_fog_texture1": "materials/dev/fow_drifts_00.vtex",
        "height_fog_scale0": "4096.0",
        "height_fog_scale1": "2048.0",
        "height_fog_scroll0U_day": "5",
        "height_fog_scroll0V_day": "-5",
        "height_fog_scroll0U_night": "5",
        "height_fog_scroll0V_night": "-5",
        "height_fog_scroll1U_day": "10",
        "height_fog_scroll1V_day": "-10",
        "height_fog_scroll1U_night": "10",
        "height_fog_scroll1V_night": "-10",
        "height_fog_caustic_speed_scale": "1.0",
        "height_fog_caustic_amplitude_scale": "0.12",
        "height_fog_textureopacity": f"maps/{map_stem}/fog_opacity_map.vtex",
        "fog_flow_map_texture": f"maps/{map_stem}/fog_flow_map.vtex",
        "water_flow_map_texture": f"maps/{map_stem}/water_flow_map.vtex",
        "height_fog_exclusion_height_bias": "128.0",
        "weather_type": "3",
        "weather_effect": "particles/rain_fx/econ_moonlight_fireflies.vpcf",
    }


def _collect_sanctuary_props_lights_overlays_ribbons() -> tuple[
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
]:
    props: list[dict[str, Any]] = []
    overlays: list[dict[str, Any]] = []
    deferred_lights: list[dict[str, Any]] = []
    flow_ribbons: list[dict[str, Any]] = []

    water_edge_cycle = (
        "models/effects/water_edges_00.vmdl",
        "models/effects/water_edges_01.vmdl",
        "models/effects/water_edges_02.vmdl",
        "models/effects/water_edges_03.vmdl",
        "models/effects/water_edges_03b.vmdl",
    )
    waterfall_ys = (-620.0, -310.0, 0.0, +310.0, +620.0)
    for sx, out_yaw in ((-1.0, 180.0), (+1.0, 0.0)):
        x_shift = sx * 792.0
        for b_i, wy in enumerate(waterfall_ys):
            props.extend(
                [
                    _prop_dict("models/effects/waterfall_02.vmdl", sx * 962.0 + x_shift, wy, 58.0, yaw=out_yaw, scale=(0.22, 0.28, 0.115), solid="0", disable_shadows="1"),
                    _prop_dict("models/effects/waterfall_pour_splash_00.vmdl", sx * 994.0 + x_shift, wy, 44.0, pitch=3.7, yaw=out_yaw, scale=(1.30, 0.88, 1.15), solid="0", disable_shadows="1"),
                    _prop_dict("models/effects/waterfall_contact_radial_01.vmdl", sx * 1022.0 + x_shift, wy, 54.5, yaw=out_yaw, scale=(1.22, 1.22, 1.0), solid="0", disable_shadows="1"),
                    _prop_dict(water_edge_cycle[b_i % len(water_edge_cycle)], sx * 986.0 + x_shift, wy, 56.8, yaw=(out_yaw + 90.0) % 360.0, scale=1.12, solid="0", disable_shadows="1"),
                ]
            )
        flow_ribbons.append(
            {
                "points": [(sx * 1036.0 + x_shift, round(780.0 - k * 170.0, 1), 56.45) for k in range(11)],
                "half_w": 92.0,
                "material": "materials/models/effects/riverflow.vmat",
                "center_rgb": (0.74, 0.86, 0.90, 0.88),
                "allow_bright_tint": True,
            }
        )

    props.append(
        _prop_dict(
            "maps/journey_assets/characters/journey_crane/crane.vmdl",
            +1927.0,
            +470.0,
            138.0,
            classname="ambient_creatures",
            yaw=-135.0,
            scale=1.05,
            anim="crane_preening",
            solid="0",
            disable_shadows="1",
        )
    )

    # Lower ocean cliff walls around all 4 borderlines (East, West, South, North):
    for wy_wall in (-768.0, -512.0, -256.0, 0.0, +256.0, +512.0, +632.0):
        props.append(_prop_dict("maps/journey_assets/props/walls_128/wall_jrny_radiant_128_str_1.vmdl", -1768.0, wy_wall, 0.0, yaw=-90.0, solid="0"))
        props.append(_prop_dict("maps/journey_assets/props/walls_128/wall_jrny_radiant_128_str_1.vmdl", +1768.0, wy_wall, 0.0, yaw=+90.0, solid="0"))
    props.extend(
        [
            _prop_dict("maps/journey_assets/props/walls_128/wall_jrny_radiant_128_str_4.vmdl", +1768.0, -939.5, 0.0, yaw=+90.0, solid="0"),
            _prop_dict("maps/journey_assets/props/walls_128/wall_jrny_radiant_128_str_4.vmdl", -1768.0, -929.0, -6.0, yaw=-90.0, solid="0"),
            _prop_dict("maps/journey_assets/props/walls_128/wall_jrny_radiant_128_str_2.vmdl", -1600.0, -936.0, 0.0, yaw=0.0, solid="0"),
            _prop_dict("maps/journey_assets/props/walls_128/wall_jrny_radiant_128_str_4.vmdl", -1739.8, -936.0, -6.0, yaw=0.0, solid="0"),
        ]
    )
    for sx_wall in (-1408.0, -1152.0, -896.0, -640.0, -384.0, -128.0, +128.0, +384.0, +640.0, +896.0, +1152.0, +1408.0, +1664.0):
        props.append(_prop_dict("maps/journey_assets/props/walls_128/wall_jrny_radiant_128_str_1.vmdl", sx_wall, -936.0, 0.0, yaw=0.0, solid="0"))
    for nx_cliff in (-1664.0, -1408.0, -1152.0, -896.0, -640.0, -384.0, -128.0, +128.0, +384.0, +640.0, +896.0, +1152.0, +1408.0, +1664.0):
        props.append(_prop_dict("maps/journey_assets/props/walls_128/wall_jrny_radiant_128_str_1.vmdl", nx_cliff, +768.0, 0.0, yaw=180.0, solid="0"))

    # 1) East borderline fence (X = +1740, Y in [-908, +748], yaw = +90):
    for wy_east in (-768.0, -512.0, -256.0, 0.0, +256.0, +512.0):
        props.append(_prop_dict("maps/journey_assets/props/walls_128/railing_jrny_radiant_128_str_1.vmdl", +1740.0, wy_east, 122.0, yaw=+90.0, solid="0"))
    props.append(_prop_dict("maps/journey_assets/props/walls_128/railing_jrny_radiant_128_str_3.vmdl", +1740.0, +736.0, 122.0, yaw=+90.0, solid="0"))
    for py_east in (-908.0, -640.0, -384.0, -128.0, +128.0, +384.0, +640.0, +748.0):
        props.append(_prop_dict("maps/journey_assets/props/walls_128/railing_jrny_radiant_128_post_1.vmdl", +1740.0, py_east, 121.5, yaw=+90.0, scale=0.78, solid="0"))

    # 2) West borderline fence (X = -1740, Y in [-908, +748], yaw = -90, framing Secret Shop dock opening [-796, -680]):
    props.extend(
        [
            _prop_dict("maps/journey_assets/props/walls_128/railing_jrny_radiant_128_str_3.vmdl", -1740.0, -896.0, 122.0, yaw=-90.0, solid="0"),
            _prop_dict("maps/journey_assets/props/walls_128/railing_jrny_radiant_128_str_4.vmdl", -1740.0, -672.0, 122.0, yaw=-90.0, solid="0"),
            _prop_dict("maps/journey_assets/props/walls_128/railing_jrny_radiant_128_str_3.vmdl", -1740.0, +640.0, 122.0, yaw=-90.0, solid="0"),
        ]
    )
    for wy_west in (-512.0, -256.0, 0.0, +256.0, +512.0):
        props.append(_prop_dict("maps/journey_assets/props/walls_128/railing_jrny_radiant_128_str_1.vmdl", -1740.0, wy_west, 122.0, yaw=-90.0, solid="0"))
    for py_west in (-908.0, -796.0, -680.0, -640.0, -384.0, -128.0, +128.0, +384.0, +640.0, +748.0):
        props.append(_prop_dict("maps/journey_assets/props/walls_128/railing_jrny_radiant_128_post_1.vmdl", -1740.0, py_west, 121.5, yaw=-90.0, scale=0.78, solid="0"))

    # 3) North borderline fence (Y = +748, X in [-1740, +1740], yaw = 180):
    for nx_str3 in (-1728.0, -1632.0, +1536.0, +1632.0):
        props.append(_prop_dict("maps/journey_assets/props/walls_128/railing_jrny_radiant_128_str_3.vmdl", nx_str3, +748.0, 122.0, yaw=180.0, solid="0"))
    for nx_str1 in (-1408.0, -1152.0, -896.0, -640.0, -384.0, -128.0, +128.0, +384.0, +640.0, +896.0, +1152.0, +1408.0):
        props.append(_prop_dict("maps/journey_assets/props/walls_128/railing_jrny_radiant_128_str_1.vmdl", nx_str1, +748.0, 122.0, yaw=180.0, solid="0"))
    for px_north in (-1632.0, -1536.0, -1280.0, -1024.0, -768.0, -512.0, -256.0, 0.0, +256.0, +512.0, +768.0, +1024.0, +1280.0, +1536.0, +1632.0):
        props.append(_prop_dict("maps/journey_assets/props/walls_128/railing_jrny_radiant_128_post_1.vmdl", px_north, +748.0, 121.5, yaw=180.0, scale=0.78, solid="0"))

    # 4) South borderline fence (Y = -908, X in [-1740, +1740], yaw = 0):
    for sx_str3 in (-1632.0, -1536.0, +1632.0, +1728.0):
        props.append(_prop_dict("maps/journey_assets/props/walls_128/railing_jrny_radiant_128_str_3.vmdl", sx_str3, -908.0, 122.0, yaw=0.0, solid="0"))
    for sx_str1 in (-1408.0, -1152.0, -896.0, -640.0, -384.0, -128.0, +128.0, +384.0, +640.0, +896.0, +1152.0, +1408.0):
        props.append(_prop_dict("maps/journey_assets/props/walls_128/railing_jrny_radiant_128_str_1.vmdl", sx_str1, -908.0, 122.0, yaw=0.0, solid="0"))
    for px_south in (-1632.0, -1536.0, -1280.0, -1024.0, -768.0, -512.0, -256.0, 0.0, +256.0, +512.0, +768.0, +1024.0, +1280.0, +1536.0, +1632.0):
        props.append(_prop_dict("maps/journey_assets/props/walls_128/railing_jrny_radiant_128_post_1.vmdl", px_south, -908.0, 121.5, yaw=0.0, scale=0.78, solid="0"))

    shop_tent_x, shop_tent_y, shop_tent_z, shop_tent_yaw = -1350.0, -555.0, 130.0, 35.0
    props.append(
        _prop_dict(
            "models/props_structures/secretshop_radiant002.vmdl",
            shop_tent_x,
            shop_tent_y,
            shop_tent_z,
            classname="prop_dynamic_client_fadeout",
            yaw=shop_tent_yaw,
            scale=1.0,
            solid="0",
        )
    )
    shop_rot = math.radians(shop_tent_yaw)
    c_sh, s_sh = math.cos(shop_rot), math.sin(shop_rot)
    for local_x, local_y, rel_z, fpitch, fyaw_local, froll, fsc in (
        (-84.04, -27.52, +367.11, 5.35, 5.76, 19.92, 1.000),
        (-93.54, +145.50, +364.85, -4.61, 6.65, -7.07, 1.000),
        (-47.31, -108.21, +262.36, 5.17, 33.07, -12.47, 0.548),
        (+6.62, -183.87, +266.84, 5.17, 33.07, 19.53, 0.548),
    ):
        fx = shop_tent_x + (local_x * c_sh - local_y * s_sh)
        fy = shop_tent_y + (local_x * s_sh + local_y * c_sh)
        props.append(
            _prop_dict(
                "models/props_structures/secretshop_radiant002_flag.vmdl",
                fx,
                fy,
                shop_tent_z + rel_z,
                classname="prop_dynamic_clientside",
                pitch=fpitch,
                yaw=(fyaw_local + shop_tent_yaw) % 360.0,
                roll=froll,
                scale=fsc,
                solid="0",
                disable_shadows="1",
            )
        )
    props.extend(
        [
            _prop_dict("models/props_debris/wooden_boat002.vmdl", -1837.0, -720.0, 58.0, yaw=65.0, scale=1.25, rendercolor="164 134 98 255", solid="0"),
            _prop_dict("models/props_structures/shopkeeper_table001.vmdl", -1212.0, -400.0, 129.6, yaw=20.0, scale=0.88, solid="0"),
            _prop_dict("models/props_structures/shopkeeper_table_props001.vmdl", -1212.0, -400.0, 129.6, yaw=20.0, scale=0.88, solid="0"),
            _prop_dict("models/props_debris/candles004.vmdl", -1202.0, -359.0, 129.9, yaw=-25.0, scale=1.0, solid="0", disable_shadows="1"),
            _prop_dict("models/props_debris/shop_set_seat001.vmdl", -1272.0, -383.0, 129.6, yaw=-55.0, scale=0.96, solid="0"),
        ]
    )
    deferred_lights.append({"dx": -1285.0, "dy": -535.0, "z": 206.0, "rgb": (255, 186, 98), "radius": 360.0, "intensity": 2.05})

    fx_sf, fy_sf = SOUL_FURNACE_XY
    props.extend(
        [
            _prop_dict(
                "models/events/crownfall/survivors/architecture/palace/cf_palace_floor_circle_c.vmdl",
                fx_sf,
                fy_sf,
                SOUL_FURNACE_STAND_Z - 1.2,
                yaw=0.0,
                scale=(0.84, 0.77, 1.0),
                rendercolor="232 188 148 255",
                solid="0",
            ),
            _prop_dict(
                "models/heroes/pedestal/effigy_pedestal_ti13/effigy_pedestal_ti13_radiant.vmdl",
                fx_sf,
                fy_sf,
                SOUL_FURNACE_STAND_Z + 14.0,
                yaw=-30.0,
                scale=0.85,
                solid="0",
            ),
        ]
    )
    deferred_lights.append({"dx": fx_sf, "dy": fy_sf, "z": 226.0, "rgb": (255, 206, 120), "radius": 320.0, "intensity": 2.65})

    tx_bt, ty_bt = BAZAAR_TORMENTOR_XY
    props.extend(
        [
            _prop_dict(
                "models/props_gameplay/divine_sentinel/divine_sentinel.vmdl",
                tx_bt,
                ty_bt,
                160.0,
                classname="prop_dynamic_clientside",
                yaw=0.0,
                scale=0.42,
                anim="divine_sentinel_open_idle",
                solid="0",
                disable_shadows="0",
            ),
            _prop_dict(
                "models/props_gameplay/divine_sentinel/divine_sentinel_monster.vmdl",
                tx_bt,
                ty_bt,
                196.0,
                classname="prop_dynamic_clientside",
                yaw=-56.0,
                scale=0.70,
                anim="divine_sentinel_cube_idle_loop",
                solid="0",
                disable_shadows="0",
            ),
        ]
    )
    deferred_lights.append({"dx": tx_bt, "dy": ty_bt, "z": 440.0, "rgb": (138, 198, 255), "radius": 480.0, "intensity": 2.75})

    n_rill_pts = 22
    for sx_r in (+1.0,):
        base_rx = 1430.0
        y_start, y_end = (540.0, -120.0) if sx_r < 0.0 else (336.0, -684.0)
        pts_rill_base: list[tuple[float, float, float]] = []
        pts_rill_foam: list[tuple[float, float, float]] = []
        for k_r in range(n_rill_pts):
            t_r = k_r / (n_rill_pts - 1)
            yr = y_start + t_r * (y_end - y_start)
            xr = sx_r * (base_rx + 20.0 * math.sin(yr / 185.0))
            pts_rill_base.append((round(xr, 2), round(yr, 2), 128.55))
            pts_rill_foam.append((round(xr, 2), round(yr, 2), 128.80))
        flow_ribbons.append(
            {
                "points": pts_rill_base,
                "half_w": 26.0,
                "material": "materials/models/effects/riverflow.vmat",
                "center_rgb": (0.86, 0.92, 0.90, 0.92),
                "allow_bright_tint": True,
            }
        )
        flow_ribbons.append(
            {
                "points": pts_rill_foam,
                "half_w": 24.0,
                "material": "materials/water/water_flow.vmat",
                "center_rgb": (0.90, 0.95, 0.92, 0.95),
                "allow_bright_tint": True,
            }
        )

    river_rock_models = (
        "models/props_nature/river_rocks001.vmdl",
        "models/props_nature/river_rocks002.vmdl",
        "models/props_nature/river_rocks003.vmdl",
    )
    pebble_specs: tuple[tuple[float, float, float, float], ...] = (
        (-244.0, +632.0, 0.32, 85.0),
        (+1400.0, -636.0, 0.44, 145.0),
        (+1458.0, -552.0, 0.36, 35.0),
        (+1330.0, -618.0, 0.34, 95.0),
        (+1460.0, -372.0, 0.30, 175.0),
        (+1406.0, -96.0, 0.34, 55.0),
        (+1458.0, +164.0, 0.38, 125.0),
        (+1448.0, +336.0, 0.44, 15.0),
        (+244.0, +632.0, 0.32, 160.0),
        (-1488.0, -892.0, 0.40, 20.0),
        (+1488.0, -892.0, 0.40, 160.0),
    )
    for p_i, (px_p, py_p, p_sc, p_yaw) in enumerate(pebble_specs):
        props.append(
            _prop_dict(
                river_rock_models[p_i % 3],
                px_p,
                py_p,
                126.2,
                yaw=p_yaw,
                scale=p_sc,
                rendercolor="216 210 194 255",
                solid="0",
                disable_shadows="1",
            )
        )

    props.append(
        _prop_dict("models/props/ruins/spring_ruins_moon.vmdl", 0.0, +226.0, 52.0, yaw=-90.0, scale=0.68, rendercolor="166 176 166 255", solid="0")
    )

    overlays.extend(
        [
            {"material": "maps/journey_assets/overlays/journey_motif002.vmat", "cx": 0.0, "cy": +226.0, "half_w": 128.0, "half_h": 96.0, "yaw": 0.0, "z_lift": 0.95},
            {"material": "maps/journey_assets/overlays/journey_motif001.vmat", "cx": -244.0, "cy": +246.0, "half_w": 68.0, "half_h": 54.0, "yaw": 12.0, "z_lift": 0.92},
            {"material": "maps/journey_assets/overlays/journey_motif001.vmat", "cx": +244.0, "cy": +246.0, "half_w": 68.0, "half_h": 54.0, "yaw": -16.0, "z_lift": 0.92},
        ]
    )

    for ix, iy, iz, iyaw, isc in (
        (-520.0, +784.0, 88.0, 172.0, 0.96),
        (-168.0, +784.0, 88.0, -172.0, 0.94),
        (+182.0, +784.0, 88.0, 174.0, 0.96),
        (+535.0, +784.0, 88.0, -170.0, 0.94),
        (-1760.0, -240.0, 88.0, -85.0, 1.04),
        (-1760.0, +280.0, 88.0, -95.0, 1.04),
        (+1760.0, -240.0, 88.0, 85.0, 1.04),
        (+1760.0, +280.0, 88.0, 95.0, 1.04),
    ):
        props.append(_prop_dict("maps/journey_assets/props/foliage/journey_ivy005.vmdl", ix, iy, iz, yaw=iyaw, scale=isc, solid="0", disable_shadows="1"))

    for px_portal in PORTAL_XS:
        props.append(
            _prop_dict(
                "models/props_gameplay/temple_portal001.vmdl",
                px_portal,
                PORTAL_LOCAL_Y,
                round(PORTAL_PLINTH_Z - 33.89 * PORTAL_COLLAR_SCALE, 2),
                yaw=0.0,
                scale=PORTAL_COLLAR_SCALE,
                rendercolor="188 198 190 255",
                solid="0",
            )
        )

    for px_pil, py_pil, dz_pil in RELIC_PILLARS:
        z_crown = FLOOR_Z + dz_pil  # 272.0u
        props.extend(
            [
                _prop_dict(
                    "models/props_structures/good_column_base002.vmdl",
                    px_pil,
                    py_pil,
                    FLOOR_Z,
                    yaw=-90.0,
                    scale=1.26,
                    rendercolor="204 214 206 255",
                    solid="0",
                ),
                _prop_dict(
                    "models/heroes/pedestal/effigy_pedestal_ti13/effigy_pedestal_ti13_radiant.vmdl",
                    px_pil,
                    py_pil,
                    round(z_crown - 21.2, 2),
                    yaw=-90.0,
                    scale=1.0,
                    solid="0",
                ),
            ]
        )
        deferred_lights.append(
            {
                "dx": px_pil,
                "dy": py_pil,
                "z": round(z_crown + 90.0, 2),  # 362.0u warm relic illumination
                "rgb": (255, 224, 168),
                "radius": 340.0,
                "intensity": 2.65,
            }
        )

    for dx_d, dy_d in DUMMY_SPOTS_XY:
        props.append(
            _prop_dict(
                "models/events/crownfall/survivors/architecture/palace/cf_palace_floor_circle_c.vmdl",
                dx_d,
                dy_d,
                DUMMY_STAND_Z - 1.2,
                yaw=0.0,
                scale=(0.79, 0.72, 1.0),
                solid="0",
            )
        )

    for lx_post, ly_post, _lz_post in POST_LANTERN_SPOTS:
        deferred_lights.append({"dx": lx_post, "dy": ly_post, "z": 162.0, "rgb": (255, 186, 88), "radius": 280.0, "intensity": 3.1})

    return props, deferred_lights, overlays, flow_ribbons


def build_lantern_quay() -> inlay.Stonework:
    """Lay the visual routes above the lawn and the existing 130.8u medallion."""
    stone = inlay.Stonework()

    # Slate ties each pair of pillar bases together. Keep the seal and cap surfaces free.
    for i, (x, y, _) in enumerate(RELIC_PILLARS):
        tx, ty, _ = RELIC_PILLARS[i - 1]
        a = math.atan2(ty - y, tx - x)
        run = math.hypot(tx - x, ty - y) - 208
        mx, my = (x + tx) / 2, (y + ty) / 2
        stone.bar(mx, my, 131.35, run, 54, a, inlay.SHADE)
        stone.bar(mx, my, 131.85, run, 42, a, inlay.SLATE)
        for side in (-1, 1):
            stone.bar(mx + side * 0.28 * run * math.cos(a), my + side * 0.28 * run * math.sin(a),
                      132.4, run * 0.28, 6, a, inlay.BRASS)
        if y < PLAZA_TRIANGLE_CENTROID_XY[1]:
            stone.bar(x, -623, 131.4, 115, 55, math.pi / 2, inlay.SLATE)
            stone.bar(x, -635, 132, 66, 7, math.pi / 2, inlay.CELADON)

    # Extend the medallion toward the quay with a flat three-part brass arc.
    # This leaves the south approach entirely traversable.
    for angle in (235, 260, 285):
        stone.arc(0, -307, 129.6, 426, 18, angle, angle + 20, inlay.SLATE, 8)
        stone.arc(0, -307, 130.3, 425, 4, angle + 2, angle + 18, inlay.BRASS, 8)

    # Only the three permanent doors have physical bases. Leave equal space for two temporary arches.
    step = PORTAL_XS[1] - PORTAL_XS[0]
    for px in (PORTAL_XS[0] - step, *PORTAL_XS, PORTAL_XS[-1] + step):
        for start in (200, 302):
            stone.arc(px, PORTAL_LOCAL_Y, 129.3, 232, 15, start, start + 38, inlay.SLATE, 7)
            stone.arc(px, PORTAL_LOCAL_Y, 130.0, 226, 4, start + 3, start + 35, inlay.BRASS, 6)
        stone.bar(px, 271, 129.6, 120, 27, 0, inlay.SLATE)
        stone.bar(px, 271, 130.2, 74, 7, 0, inlay.CELADON)

    # Glazed fan of tiles behind the Bazaar. Clear the shrine's 204u radius.
    bx, by = BAZAAR_TORMENTOR_XY
    for i in range(7):
        angle = 20 + i * 19
        stone.arc(bx, by, 130.7, 255, 25, angle, angle + 17, inlay.CHALK if i % 2 else inlay.CELADON, 4)
        stone.arc(bx, by, 131.4, 250, 5, angle + 1, angle + 16, inlay.BRASS, 4)

    # A short run of warm board ends points from the shop across the curb toward the Forge.
    fx, fy = SOUL_FURNACE_XY
    heading = math.atan2(fy - SHOP_ORIGIN_XY[1], fx - SHOP_ORIGIN_XY[0])
    c, s = math.cos(heading), math.sin(heading)
    for i, offset in enumerate((158, 238, 318)):
        for plank in (-1, 0, 1):
            x = fx - offset * c - plank * 28 * s
            y = fy - offset * s + plank * 28 * c
            stone.bar(x, y, 131.5, 73, 24, heading, (0.49, 0.32, 0.19) if plank else (0.62, 0.43, 0.25))
            if i != 1:
                stone.bar(x + 25 * c, y + 25 * s, 132, 5, 16, heading, inlay.BRASS)

    # Painted end grain and a small notch behind each practice plinth.
    for dx, dy in DUMMY_SPOTS_XY:
        stone.bar(dx, dy + 105, 129.4, 81, 33, 0, (0.43, 0.28, 0.17))
        stone.bar(dx, dy + 105, 130.0, 68, 23, 0, (0.72, 0.53, 0.33))
        stone.bar(dx, dy + 105, 130.6, 44, 6, 0, (0.48, 0.32, 0.21))
    return stone


def build_home_sanctuary_specs(
    *,
    ox: float = HOME_ORIGIN_X,
    oy: float = HOME_ORIGIN_Y,
    include_gnv_anchors: bool = True,
    gnv_ext_x: float = DEFAULT_GNV_EXT_X,
    gnv_ext_y: float = DEFAULT_GNV_EXT_Y,
    map_stem: str = "outworld_tavern",
) -> HomeSanctuaryBundle:
    """Build all `(0, 0, 128.0)` Home Tavern Sanctuary meshes & entities as pure Python specs."""
    meshes: list[SanctuaryMeshSpec] = []
    entities: list[SanctuaryEntitySpec] = []

    # 0. Subterranean 4-corner `.gnv` bounds anchors covering the `3 x 4` submap grid:
    if include_gnv_anchors:
        for sx_min, sx_max in ((-gnv_ext_x, -gnv_ext_x + 64.0), (gnv_ext_x - 64.0, gnv_ext_x)):
            for sy_min, sy_max in ((-gnv_ext_y, -gnv_ext_y + 64.0), (gnv_ext_y - 64.0, gnv_ext_y)):
                meshes.append(
                    make_box_mesh_spec(
                        (sx_min, sy_min, -512.0),
                        (sx_max, sy_max, -496.0),
                        MAT_GNV_ANCHOR_TOP,
                        MAT_GNV_ANCHOR_SIDE,
                        physics_type="default",
                        tex_world_size=256.0,
                        is_multiblend=True,
                        blend_weights=(0.0, 0.0, 1.0, 0.0),
                        blend_softness=BLEND_SOFTNESS_VEC,
                        tag="gnv_bounds_anchor",
                    )
                )

    # 1. Deep Matte Midnight-Slate Open Ocean (`[-4096..+4096] x [-3584..+3584]`):
    meshes.append(
        make_box_mesh_spec(
            (ox - OCEAN_X_HALF, oy - OCEAN_Y_HALF, -40.0),
            (ox + OCEAN_X_HALF, oy + OCEAN_Y_HALF, MOAT_BED_Z),
            MAT_DARK_SLATE,
            physics_type="none",
            tint_rgba=(40, 66, 88, 255),
            tex_world_size=512.0,
            disable_shadows=1,
            render_to_cubemaps=0,
            tag="home_ocean_bed",
        )
    )
    meshes.append(
        make_box_mesh_spec(
            (ox - OCEAN_X_HALF, oy - OCEAN_Y_HALF, 40.0),
            (ox + OCEAN_X_HALF, oy + OCEAN_Y_HALF, MOAT_WATER_Z),
            "materials/water/water_dota.vmat",
            physics_type="none",
            tex_world_size=512.0,
            disable_shadows=1,
            render_to_cubemaps=0,
            tag="home_ocean_water",
        )
    )

    # 2. Symmetric Rectangular Celadon-Stone Bridge-Island Foundation (`[-1744..+1744] x [-920..+760]`):
    for f_mn, f_mx in (
        ((ox - ISLAND_HALF_X, oy + ISLAND_MIN_Y, -28.0), (ox + ISLAND_HALF_X, oy + ISLAND_MAX_Y, 127.6)),
        ((ox - ISLAND_HALF_X, oy + ISLAND_MIN_Y, 120.0), (ox - 1548.0, oy + ISLAND_MAX_Y, FLOOR_Z)),
        ((ox + 1548.0, oy + ISLAND_MIN_Y, 120.0), (ox + ISLAND_HALF_X, oy + ISLAND_MAX_Y, FLOOR_Z)),
        ((ox - 1548.0, oy + ISLAND_MIN_Y, 120.0), (ox + 1548.0, oy - 692.0, FLOOR_Z)),
        ((ox - 1548.0, oy + 740.0, 120.0), (ox + 1548.0, oy + ISLAND_MAX_Y, FLOOR_Z)),
    ):
        meshes.append(
            make_box_mesh_spec(
                f_mn,
                f_mx,
                MAT_COURTYARD_LAWN,
                MAT_CELADON_WALL,
                physics_type="default",
                tint_rgba=(168, 186, 174, 255),
                tex_world_size=256.0,
                is_multiblend=True,
                blend_weights=(0.0, 0.24, 0.0, 0.0),
                blend_softness=BLEND_SOFTNESS_VEC,
                tag="home_island_foundation",
            )
        )

    # 2b. Lush Mossy Green Courtyard Lawn (`[-1548..+1548] x [-692..+740]`, `Z = 128.0u`):
    meshes.append(build_home_courtyard_lawn_mesh_spec(ox, oy))

    # 3. Matte Dark Cross-Plank Timber Walkways, Grounded SW Shop Deck & Smoked-Basalt Curbs:
    for w_mn, w_mx in (
        ((ox + 1548.0, oy - 692.0, 128.0), (ox + 1700.0, oy + 724.0, 129.2)),
        ((ox - 1700.0, oy - 176.0, 128.0), (ox - 1548.0, oy + 724.0, 129.2)),
        ((ox - 1700.0, oy - 916.0, 128.0), (ox - 1048.0, oy - 176.0, 129.2)),
        ((ox - 1048.0, oy - 916.0, 128.0), (ox - 568.0, oy - 692.0, 129.2)),
        ((ox + 568.0, oy - 916.0, 128.0), (ox + 1700.0, oy - 692.0, 129.2)),
        ((ox - 568.0, oy - 916.0, 128.0), (ox + 568.0, oy - 836.0, 129.2)),
    ):
        meshes.append(
            make_rotated_90_box_mesh_spec(
                w_mn,
                w_mx,
                MAT_WOOD_WALKWAY,
                MAT_DARK_SLATE,
                physics_type="none",
                tint_rgba=(155, 114, 77, 255) if w_mx[0] == ox - 1048.0 else (116, 94, 68, 255),
                tex_world_size=128.0,
                is_multiblend=True,
                blend_weights=(0.0, 0.0, 0.0, 0.0),
                tag="home_wood_walkway",
            )
        )
    for curb_mn, curb_mx in (
        ((ox - 1548.0, oy - 176.0, 128.0), (ox - 1536.0, oy + 732.0, 131.2)),
        ((ox - 1548.0, oy - 184.0, 128.0), (ox - 1040.0, oy - 172.0, 130.6)),
        ((ox - 1052.0, oy - 692.0, 128.0), (ox - 1040.0, oy - 172.0, 130.6)),
        ((ox + 1536.0, oy - 692.0, 128.0), (ox + 1548.0, oy + 732.0, 131.2)),
        ((ox - 1712.0, oy - 430.0, 128.0), (ox - 1700.0, oy + 732.0, 131.2)),
        ((ox + 1700.0, oy - 892.0, 128.0), (ox + 1712.0, oy + 732.0, 131.2)),
    ):
        meshes.append(
            make_box_mesh_spec(
                curb_mn,
                curb_mx,
                MAT_SMOKED_BASALT,
                MAT_DARK_SLATE,
                physics_type="none",
                tint_rgba=(142, 152, 146, 255),
                tex_world_size=128.0,
                tag="home_walkway_curb",
            )
        )

    # 4. Relic pillars, medallion, encounter portals, practice ground and lanterns.
    for loft_spec in build_sculpted_loft_specs():
        meshes.append(build_lofted_profile_mesh_spec(ox, oy, loft_spec))
    meshes.append(
        build_closed_cylinder_mesh_spec(
            ox,
            oy,
            BAZAAR_TORMENTOR_XY[0],
            BAZAAR_TORMENTOR_XY[1],
            radius=204.0,
            z_min=120.0,
            z_max=620.0,
            n_verts=24,
            material=MAT_MAPEDGECLIP,
            physics="default",
            disable_shadows=1,
            render_to_cubemaps=0,
            tag="bazaar_tormentor_clip",
        )
    )
    meshes.append(
        make_box_mesh_spec(
            (ox - 1620.0, oy - 760.0, 120.0),
            (ox - 1190.0, oy - 345.0, 320.0),
            MAT_MAPEDGECLIP,
            physics_type="default",
            disable_shadows=1,
            render_to_cubemaps=0,
            tag="secret_shop_clip",
        )
    )
    meshes.append(build_square_post_lanterns_mesh_spec(ox, oy, list(POST_LANTERN_SPOTS)))

    # 6. Overlays, Flow Ribbons, Origin Marker, Lightinfo, Shop Trigger + Shopkeeper, Props & Deferred Lights:
    raw_props, raw_dlights, raw_overlays, raw_ribbons = _collect_sanctuary_props_lights_overlays_ribbons()
    ov_batch = _OverlayBatcher(ox, oy)
    for ov in raw_overlays:
        ov_batch.add_declarative_overlay(ov, lambda _x, _y: FLOOR_Z)
    meshes.extend(ov_batch.build_specs())

    for fr in raw_ribbons:
        fr_spec = build_flow_ribbon_mesh_spec(ox, oy, fr)
        if fr_spec is not None:
            meshes.append(fr_spec)

    entities.append(make_entity_spec("info_target", (ox, oy, FLOOR_Z), {"targetname": "ot_home_origin"}))
    entities.append(make_entity_spec("ent_dota_lightinfo", (ox, oy, 180.0), _build_home_lightinfo_kv(map_stem)))

    shop_trig_mesh = make_box_mesh_spec(
        (ox - 1920.0, oy - 1100.0, 64.0),
        (ox + 1920.0, oy + 1100.0, 384.0),
        "materials/tools/toolstrigger.vmat",
        physics_type="default",
        tex_world_size=256.0,
        tag="home_trigger_shop_hull",
    )
    entities.append(
        make_entity_spec(
            "trigger_shop",
            (ox, oy, 224.0),
            {
                "targetname": "ot_trigger_shop_home",
                "shoptype": "0",
                "spawnflags": "4097",
                "StartDisabled": "0",
                "filtername": "",
                "useLocalOffset": "0",
            },
            child_meshes=[shop_trig_mesh],
        )
    )
    shop_dx, shop_dy = SHOP_ORIGIN_XY
    entities.append(
        make_entity_spec(
            "ent_dota_shop",
            (ox + shop_dx, oy + shop_dy, 129.4),
            {
                "targetname": "ot_shop_home",
                "shoptype": "0",
                "model": "models/props_gameplay/shopkeeper_fountain/shopkeeper_fountain.vmdl",
                "DefaultAnim": "idle",
                "solid": "0",
                "disableshadows": "0",
                "renderamt": "255",
                "rendercolor": "255 255 255",
                "teamnumber": "0",
                "direside": "0",
                "vulnerableoncreepspawn": "0",
                "useLocalOffset": "0",
            },
            angles=(0.0, 35.0, 0.0),
        )
    )

    for p_home in raw_props:
        entities.append(_declarative_prop_to_entity_spec(ox, oy, p_home))
    for dl in raw_dlights:
        r, g, b_c = dl["rgb"]
        entities.append(
            make_entity_spec(
                "env_deferred_light",
                (ox + float(dl["dx"]), oy + float(dl["dy"]), float(dl["z"])),
                {
                    "lightcolor": f"{int(r)} {int(g)} {int(b_c)} 220",
                    "radius": fmt_f(float(dl.get("radius", 380.0))),
                    "intensity": fmt_f(float(dl.get("intensity", 2.3))),
                    "spawnflags": "1",
                },
            )
        )

    assets: set[str] = set()
    for m in meshes:
        _collect_mesh_assets(m, assets)
    for e in entities:
        _collect_entity_assets(e, assets)

    return HomeSanctuaryBundle(
        meshes=meshes,
        entities=entities,
        asset_references=sorted(assets),
    )


def build_global_entities_specs(
    *,
    world_bounds_min: tuple[float, float, float] = (-16384.0, -16384.0, -1536.0),
    world_bounds_max: tuple[float, float, float] = (+16384.0, +16384.0, +3328.0),
    minimap_min: tuple[float, float, float] = (-16384.0, -16384.0, 128.0),
    minimap_max: tuple[float, float, float] = (+16384.0, +16384.0, 128.0),
    map_stem: str = "outworld_tavern",
    include_player_start_dota: bool = True,
) -> tuple[list[SanctuaryEntitySpec], list[str]]:
    """Build calibrated host-map global entities (`world_bounds`, player starts, `env_global_light`, fog/tonemap/water/wind)."""
    wb_min_s = f"{fmt_f(world_bounds_min[0])} {fmt_f(world_bounds_min[1])} {fmt_f(world_bounds_min[2])}"
    wb_max_s = f"{fmt_f(world_bounds_max[0])} {fmt_f(world_bounds_max[1])} {fmt_f(world_bounds_max[2])}"
    ents: list[SanctuaryEntitySpec] = [
        make_entity_spec("world_bounds", (0.0, 0.0, 0.0), {"min": wb_min_s, "max": wb_max_s}),
        make_entity_spec("dota_minimap_boundary", minimap_min, {}),
        make_entity_spec("dota_minimap_boundary", minimap_max, {}),
        make_entity_spec("info_player_start_goodguys", (0.0, -560.0, 136.0), {"Disabled": "0"}),
        make_entity_spec("info_player_start_badguys", (0.0, 560.0, 136.0), {"Disabled": "0"}, angles=(0.0, 180.0, 0.0)),
    ]
    if include_player_start_dota:
        ents.append(make_entity_spec("info_player_start_dota", (0.0, -560.0, 136.0), {"Disabled": "0"}))
    ents.extend(
        [
            make_entity_spec("info_courier_spawn_radiant", (-256.0, -560.0, 136.0), {}),
            make_entity_spec("ent_dota_game_events", (0.0, 0.0, 144.0), {}),
            make_entity_spec(
                "env_global_light",
                (0.0, 0.0, 240.0),
                {
                    "StartDisabled": "0",
                    "ambientangles": "0 115 0",
                    "color": "196 204 208 255",
                    "lightscale": "3.4",
                    "ambientcolor1": "96 146 158 255",
                    "ambientscale1": "2.9",
                    "ambientcolor2": "46 72 118 255",
                    "ambientscale2": "0.85",
                    "ambientcolor3": "46 72 118 255",
                    "groundscale": "0.65",
                    "specularangles": "64 285 0",
                    "specularpower": "22",
                    "specularcolor": "190 205 225 255",
                    "fov": "5",
                    "nearz": "4",
                    "enableshadows": "1",
                    "fow_darkness": "2.7",
                    "dota_no_clouds": "0",
                    "texturename": "materials/effects/light_clouds_00.vtex",
                    "cloudscale": "6500",
                    "cloud1speed": "120",
                    "cloud1direction": "0 165 0",
                    "cloud2speed": "80",
                    "cloud2direction": "0 145 0",
                    "height_fog_textureopacity": f"maps/{map_stem}/fog_opacity_map.vtex",
                    "fog_flow_map_texture": f"maps/{map_stem}/fog_flow_map.vtex",
                    "water_flow_map_texture": f"maps/{map_stem}/water_flow_map.vtex",
                    "height_fog_exclusion_height_bias": "128.0",
                },
                angles=(66.0, 330.0, 0.0),
            ),
            make_entity_spec(
                "env_fog_controller",
                (0.0, 192.0, 240.0),
                {
                    "spawnflags": "1",
                    "fogenable": "1",
                    "fogblend": "0",
                    "use_angles": "0",
                    "fogcolor": "42 52 72 255",
                    "fogcolor2": "68 82 108 255",
                    "fogdir": "1 0 0",
                    "fogstart": "2600.0",
                    "fogend": "7600.0",
                    "fogmaxdensity": "0.52",
                    "fogexponent": "2.0",
                    "farz": "14000",
                    "HDRColorScale": "1.0",
                },
            ),
            make_entity_spec(
                "env_tonemap_controller",
                (0.0, -192.0, 240.0),
                {
                    "targetname": "ot_tonemap_master",
                    "master": "1",
                    "MinExposure": "1.0",
                    "MaxExposure": "1.0",
                    "percent_bright_pixels": "-1.0",
                    "percent_target": "-1.0",
                    "rate": "2.0",
                },
            ),
            make_entity_spec(
                "water_lod_control",
                (0.0, 384.0, 240.0),
                {
                    "cheapwaterstartdistance": "4500",
                    "cheapwaterenddistance": "7000",
                },
            ),
            make_entity_spec(
                "env_wind",
                (0.0, -384.0, 240.0),
                {
                    "minwind": "14",
                    "maxwind": "30",
                    "windradius": "-1",
                    "mingust": "38",
                    "maxgust": "65",
                    "mingustdelay": "12",
                    "maxgustdelay": "22",
                    "gustduration": "5",
                    "gustdirchange": "20",
                },
            ),
        ]
    )
    assets: set[str] = {"materials/skybox/sky_dota_000.vmat"}
    for e in ents:
        _collect_entity_assets(e, assets)
    return ents, sorted(assets)
