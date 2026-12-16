#!/usr/bin/env python3
"""Deterministic Overthrow 3 Whole-Arena Submap Compiler (`ot_biome_11.vmap`).

Reads unpacked & `s2v`-decompiled Workshop `2760533777` (Overthrow 3) packages from:
  `research/unpacked/2760533777_overthrow_3/{s2v_decompiled,decoded}/`
and produces:
  1. `addons/outworld_tavern/content/maps/ot_biome_11.vmap` (`OVERTHROW_GARDENS`, `ot3_gardens_duo`,
     `shift = (0, 0)`, mounted at `(+10880, 0, 0)` shared by R4 / R9 / R13, bounds `[-4864, +5440] x [-5248, +5056]`).
  2. Namespaced worldnode terrain blend & aggregate prop `.dmx` + `.vmdl` models under
     `addons/outworld_tavern/content/models/ot_terrains/biome_11/` (`0` VPK collisions).
  3. `{fog_flow_map, fog_opacity_map, water_flow_map}.{png,tga,vtex}` (`256x256`) under
     `addons/outworld_tavern/content/maps/ot_biome_11/`.
  4. Custom non-`pak01` Overthrow models & particle systems copied cleanly into
     `addons/outworld_tavern/content/{models,particles}/` with `100%` recursive dependency verification.
"""
from __future__ import annotations

import argparse
import collections
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
import json
import math
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
from typing import Any

SCRIPTS_DIR = Path(__file__).resolve().parent
ADDON_DIR = SCRIPTS_DIR.parent
REPO_ROOT = ADDON_DIR.parents[1]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))
if str(REPO_ROOT / "src") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "src"))

from arcade_linux.mapgen import dmx_v9_codec as dc
from arcade_linux.mapgen import home_sanctuary_vmap as hs
import build_dota742_maps as b742
from arcade_linux.mapgen import terrain_inlay as inlay

OVERTHROW_ROOT = REPO_ROOT / "research" / "unpacked" / "2760533777_overthrow_3"
S2V_UNPACKED_DIR = OVERTHROW_ROOT / "s2v_decompiled" / "maps_unpacked"
S2V_ROOT_ASSETS_DIR = OVERTHROW_ROOT / "s2v_decompiled" / "root_assets"
DECODED_MAPS_DIR = OVERTHROW_ROOT / "decoded" / "maps"

RETAIL_PAK01_VPK = Path.home() / ".local/share/Steam/steamapps/common/dota 2 beta/game/dota/pak01_dir.vpk"
WORKSHOP_2760533777_VPK = Path.home() / ".local/share/Steam/steamapps/workshop/content/570/2760533777/2760533777.vpk"
S2V_CLI = REPO_ROOT / "research" / "scripts" / "s2v"

CONTENT_DIR = ADDON_DIR / "content"
CONTENT_MAPS_DIR = CONTENT_DIR / "maps"
CONTENT_TERRAINS_DIR = CONTENT_DIR / "models" / "ot_terrains"
LAYOUT_TS_PATH = ADDON_DIR / "src" / "vscripts" / "data" / "battleground_layout.ts"

PRIMARY_BLACK_VMAT = "materials/dev/primary_black.vmat"
DARK_MATTE_REPLACEMENT_VMAT = "materials/models/props_stone/stone_universal001c.vmat"


@dataclass(frozen=True)
class OverthrowBiomeSpec:
    biome_idx: int
    biome_id: str
    src_stem: str
    mount_origin: tuple[float, float]
    ent_bounds: tuple[float, float, float, float]   # (xmin, xmax, ymin, ymax)
    mesh_bounds: tuple[float, float, float, float]  # (xmin, xmax, ymin, ymax) strictly inside +-16384 when mounted
    overview_calib: tuple[float, float, float]      # (pos_x, pos_y, world_span) from resource/overviews/<stem>.txt
    default_soundscape: str


OVERTHROW_BIOME_SPECS: tuple[OverthrowBiomeSpec, ...] = (
    OverthrowBiomeSpec(
        biome_idx=11,
        biome_id="OVERTHROW_GARDENS",
        src_stem="ot3_gardens_duo",
        mount_origin=(+10880.0, 0.0),
        ent_bounds=(-4864.0, +5440.0, -5248.0, +5056.0),
        mesh_bounds=(-4864.0, +5440.0, -5248.0, +5056.0),
        overview_calib=(-5632.0, +5632.0, 11264.0),
        default_soundscape="default_day",
    ),
)

CUSTOM_MODEL_SPECS: tuple[tuple[str, str], ...] = (
    (
        "models/props_structures/midas_throne/overthrow_throne_desert_cushions.vmdl",
        "models/props_structures/midas_throne/overthrow_throne_desert_cushions_overthrow_throne_desert_cushions.dmx",
    ),
    (
        "models/gardenofskulls/arena_center_comparison.vmdl",
        "models/gardenofskulls/arena_center_comparison_unnamed_1.dmx",
    ),
    (
        "models/gardenofskulls/skullfountain.vmdl",
        "models/gardenofskulls/skullfountain_unnamed_1.dmx",
    ),
)

# Strip custom Overthrow `experience_border_*` (child `experience_border_a2.vpcf` references an unbound CP6 `.vsnap`
# snapshot when FoW disperses) and `dropzone_ambient*` particles from `ot_biome_11.vmap`.
STRIPPED_PARTICLE_SUBSTRINGS: tuple[str, ...] = (
    "experience_border",
    "dropzone_ambient",
)

STRIPPED_ENTITY_CLASSES: frozenset[str] = frozenset(
    {
        "worldspawn",
        "world_bounds",
        "dota_minimap_boundary",
        "env_global_light",
        "env_fog_controller",
        "env_tonemap_controller",
        "water_lod_control",
        "env_wind",
        "dota_custom_game_events",
        "ent_dota_game_events",
        "info_player_start",
        "info_player_start_dota",
        "info_player_start_goodguys",
        "info_player_start_badguys",
        "info_courier_spawn",
        "ent_dota_shop",
        "trigger_shop",
        "trigger_no_wards",
        "dota_item_rune_spawner",
        "path_track",
        "path_corner",
        "ent_fow_revealer",
        "npc_dota_base",
        "logic_auto",
        "game_ragdoll_manager",
        "light_omni2",
        "light_environment",
        "light_barn",
        "light_rect",
        "env_combined_light_probe_volume",
    }
)

_TREE_EMPTY_CHOICE0: set[str] = set()
_MODEL_ASEQ_MAP: dict[str, tuple[str, ...]] = {}


def _normalize_skin(raw_skin: str) -> str:
    s = str(raw_skin or "0").strip()
    if not s or s.lower() == "default":
        return "0"
    return s


def _remap_material(mat: str) -> str:
    norm = mat.replace("\\", "/")
    if norm == PRIMARY_BLACK_VMAT:
        return DARK_MATTE_REPLACEMENT_VMAT
    return norm


def _tide_garden_path(corners: list[tuple[inlay.Point, dict[str, Any]]]) -> None:
    """Keep the original spring path UVs, with a calmer mix of worn stone and cracked sand."""
    for (x, y, _), attrs in corners:
        distance = math.hypot(x, y)
        if distance >= 1240.0:
            continue
        weight = 1.0 - hs.smoothstep(890.0, 1240.0, distance)
        grain = 0.5 + 0.5 * math.sin(x / 97.0 + 0.32 * math.cos(y / 176.0))
        for key, target in (
            ("VertexPaintTintColor$0", (0.79 + 0.05 * grain, 0.91, 0.89)),
            ("VertexPaintBlendParams$0", (0.015, 0.12 + 0.08 * grain, 0.0)),
        ):
            src = attrs[key]
            attrs[key] = (*[s + weight * (t - s) for s, t in zip(src, target)], src[3])


def _tide_garden_banks(biome_idx: int) -> inlay.Stonework:
    """Orient the two dry lips of each pool from the same bearings used by the waves."""
    stage = LAYOUT_TS_PATH.read_text(encoding="utf-8").split(f"index: {biome_idx},", 1)[1]
    camps = stage.split("neutralCampHubs: [", 1)[1].split("]", 1)[0]
    banks = inlay.Stonework()
    for dx, dy in re.findall(r"dx:\s*(-?[\d.]+),\s*dy:\s*(-?[\d.]+)", camps):
        x, y = float(dx), float(dy)
        angle = math.atan2(y, x)
        c, s = math.cos(angle), math.sin(angle)
        for side in (-1, 1):
            # The Gardens terrace reaches Z 128 beyond its irregular inner embankment.
            def block(radius: float, across: float, length: float, width: float, lift: float, color: inlay.RGB) -> None:
                banks.bar(radius * c - side * across * s, radius * s + side * across * c,
                          128.0 + lift, length, width, angle + side * math.pi / 2, color)

            block(1942, 282, 286, 88, 0.7, inlay.SHADE)
            block(1942, 215, 136, 74, 1.1, inlay.SLATE)
            block(1942, 353, 122, 74, 1.1, (0.35, 0.46, 0.48))
            block(1911, 217, 115, 8, 1.6, inlay.CELADON)
            if x == 0 and y > 0:
                for lip in (1942, 1962):
                    block(lip, 212, 110, 9, 1.8, inlay.BRASS)
            elif x == 0:
                block(1950, 225, 134, 31, 1.8, inlay.CHALK)
            else:
                block(1953, 206, 93, 12, 1.8, inlay.CELADON)
                block(1929, 325, 58, 12, 1.8, inlay.CELADON)
            block(2007, 371, 98, 21, 0.85, inlay.SLATE)
            block(2013, 275, 49, 17, 0.85, (0.45, 0.54, 0.48))
    return banks


def load_overthrow_layout_clear_pts(biome_idx: int) -> list[tuple[float, float]]:
    """Parse `(dx, dy)` tactical coordinates for `index: <biome_idx>` (+ shared throne ring choke anchors)
    from `battleground_layout.ts` without modifying it."""
    if not LAYOUT_TS_PATH.is_file():
        return [(0.0, 416.0)]
    txt = LAYOUT_TS_PATH.read_text(encoding="utf-8")
    arr_pos = txt.find("export const BATTLEGROUND_LAYOUTS")
    shared_hdr = txt[:arr_pos] if arr_pos > 0 else ""
    marker = f"index: {biome_idx},"
    s_pos = txt.find(marker)
    if s_pos < 0:
        return [(0.0, 416.0)]
    e_pos = txt.find(f"index: {biome_idx + 1},", s_pos)
    block = shared_hdr + "\n" + (txt[s_pos:e_pos] if e_pos > 0 else txt[s_pos:])
    pts: list[tuple[float, float]] = []
    for m in re.finditer(r"dx:\s*(-?\d+(?:\.\d+)?),\s*dy:\s*(-?\d+(?:\.\d+)?)", block):
        pts.append((float(m.group(1)), float(m.group(2))))
    return pts or [(0.0, 416.0)]


def index_overthrow_models() -> tuple[set[str], dict[str, tuple[str, ...]]]:
    """Inspect `m_meshGroups` on all Overthrow `ent_dota_tree` models and index `ASEQ` sequences on animated props."""
    tree_mdls: set[str] = set()
    anim_mdls: set[str] = set()
    for spec in OVERTHROW_BIOME_SPECS:
        ents_p = DECODED_MAPS_DIR / spec.src_stem / "default_ents.ents.json"
        data = json.loads(ents_p.read_text(encoding="utf-8"))
        elist = data["entities"] if isinstance(data, dict) and "entities" in data else data
        for e in elist:
            cls = str(e.get("classname", ""))
            mdl = str(e.get("model", "") or "").replace("\\", "/").strip()
            if not mdl or "/worldnodes/" in mdl or "/entities/" in mdl or "invisiblebox" in mdl:
                continue
            if cls == "ent_dota_tree":
                tree_mdls.add(mdl)
            elif cls in ("ambient_creatures", "prop_dynamic_clientside", "prop_dynamic_client_fadeout"):
                anim_mdls.add(mdl)

    empty_c0_trees: set[str] = set()
    for m in sorted(tree_mdls):
        data_txt = subprocess.run(
            [str(S2V_CLI), "-i", str(RETAIL_PAK01_VPK), "-f", f"{m}_c", "-b", "DATA"],
            check=True,
            capture_output=True,
            text=True,
        ).stdout
        m_mg = re.search(r"m_meshGroups\s*=\s*\[(.*?)\]", data_txt, re.S)
        mg_str = m_mg.group(1) if m_mg else ""
        if "empty" in mg_str or "stump" in mg_str:
            empty_c0_trees.add(m)

    aseq_map: dict[str, tuple[str, ...]] = {}
    for m in sorted(anim_mdls):
        aseq_txt = subprocess.run(
            [str(S2V_CLI), "-i", str(RETAIL_PAK01_VPK), "-f", f"{m}_c", "-b", "ASEQ"],
            check=False,
            capture_output=True,
            text=True,
        ).stdout
        m_arr = re.search(r"m_localSequenceNameArray\s*=\s*\[(.*?)\]", aseq_txt, re.S)
        seqs = tuple(s.strip().strip('"') for s in (m_arr.group(1).split(",") if m_arr else []) if s.strip())
        aseq_map[m] = seqs

    return empty_c0_trees, aseq_map


def sync_custom_overthrow_assets() -> list[str]:
    """Copy custom Overthrow `.vmdl` + `.dmx` models into `content/`."""
    copied_models: list[str] = []
    for vmdl_rel, dmx_rel in CUSTOM_MODEL_SPECS:
        src_vmdl = S2V_ROOT_ASSETS_DIR / vmdl_rel
        src_dmx = S2V_ROOT_ASSETS_DIR / dmx_rel
        dc.write_bytes_if_changed(CONTENT_DIR / vmdl_rel, src_vmdl.read_bytes())
        dc.write_bytes_if_changed(CONTENT_DIR / dmx_rel, src_dmx.read_bytes())
        copied_models.append(vmdl_rel)
    return sorted(copied_models)


def _resolve_valid_anim_seq(mdl: str, raw_seq: str) -> str:
    remapped = b742.ANIM_SEQ_REMAPS.get((mdl, raw_seq))
    if remapped is not None:
        raw_seq = remapped
    seqs = _MODEL_ASEQ_MAP.get(mdl)
    if seqs is None:
        return raw_seq
    if not seqs:
        return ""
    if raw_seq:
        if raw_seq in seqs:
            return raw_seq
        low = raw_seq.lower()
        for s in seqs:
            if s.lower() == low:
                return s
    non_bind = [s for s in seqs if "bindpose" not in s.lower()]
    return non_bind[0] if non_bind else seqs[0]


def _make_tree_entity_props(mdl: str, *, skin: str = "0", rendercolor: str = "255 255 255") -> dict[str, str]:
    if mdl in _TREE_EMPTY_CHOICE0:
        return {
            "classname": "prop_dynamic_clientside",
            "model": mdl,
            "skin": _normalize_skin(skin),
            "body": "1",
            "setbodygroup": "1",
            "bodygroups": "{\n\tdefault = 1\n}",
            "solid": "0",
            "renderamt": "255",
            "rendercolor": rendercolor,
            "disableshadows": "0",
            "fademindist": "-1",
            "fademaxdist": "0",
        }
    return {
        "classname": "prop_static",
        "model": mdl,
        "skin": _normalize_skin(skin),
        "solid": "0",
        "baketoworld": "1",
        "renderamt": "255",
        "rendercolor": rendercolor,
        "disableshadows": "0",
        "fademindist": "-1",
        "fademaxdist": "0",
    }


def _build_overthrow_gnv_blocker_polys(
    spec: OverthrowBiomeSpec,
    tree_xy: list[tuple[float, float]],
    clear_pts: list[tuple[float, float]],
) -> tuple[list[dc.ExtractedPolyFace], int, int]:
    """Decode `maps/<stem>.gnv` (`64u` cells from `2760533777.vpk`, with `gridnav_ascii.txt` fallback),
    unblock `ent_dota_tree` cells (handled separately via `toolsskip.vmat` so flying pathing stays open),
    verify 4-directional BFS connectivity across all `battleground_layout.ts` points, and merge non-walkable
    cliff/chasm/void cells into greedy `materials/tools/mapedgeclip.vmat` (`0x14`) cuboids."""
    xmin, xmax, ymin, ymax = spec.mesh_bounds
    nx_min = int(math.ceil(xmin / 64.0))
    nx_max = int(math.floor(xmax / 64.0)) - 1
    ny_min = int(math.ceil(ymin / 64.0))
    ny_max = int(math.floor(ymax / 64.0)) - 1
    gw = nx_max - nx_min + 1
    gh = ny_max - ny_min + 1

    raw_gnv: bytes | None = None
    if WORKSHOP_2760533777_VPK.is_file():
        with tempfile.TemporaryDirectory() as td:
            td_p = Path(td)
            subprocess.run(
                [str(S2V_CLI), "-i", str(WORKSHOP_2760533777_VPK), "-f", f"maps/{spec.src_stem}.vpk", "-o", td],
                check=True,
                capture_output=True,
            )
            inner_vpk = td_p / "maps" / f"{spec.src_stem}.vpk"
            subprocess.run(
                [str(S2V_CLI), "-i", str(inner_vpk), "-f", f"maps/{spec.src_stem}.gnv", "-o", td],
                check=True,
                capture_output=True,
            )
            raw_gnv = (td_p / "maps" / f"{spec.src_stem}.gnv").read_bytes()

    if raw_gnv is not None:
        magic, edge_size, _ox, _oy, width, height, min_x, min_y = struct.unpack_from("<Ifffiiii", raw_gnv, 0)
        if magic != 0xFADEBEAD or abs(edge_size - 64.0) > 1e-3:
            raise ValueError(f"Unexpected {spec.src_stem}.gnv header: magic=0x{magic:08X} edge={edge_size}")
        grid = raw_gnv[32 : 32 + width * height]

        def src_walkable(cx: int, cy: int) -> bool:
            ix = cx - min_x
            iy = cy - min_y
            if ix < 0 or ix >= width or iy < 0 or iy >= height:
                return False
            b = grid[iy * width + ix]
            return (b & 0x01) != 0 and (b & 0x0E) == 0

    else:
        ga_lines = [
            ln
            for ln in (DECODED_MAPS_DIR / spec.src_stem / "gridnav_ascii.txt").read_text(encoding="utf-8").splitlines()
            if not ln.startswith("#") and len(ln) > 10
        ]
        wb = json.loads((DECODED_MAPS_DIR / spec.src_stem / "gridnav_summary.json").read_text(encoding="utf-8"))[
            "world_bounds"
        ]

        def src_walkable(cx: int, cy: int) -> bool:
            wx = cx * 64.0 + 32.0
            wy = cy * 64.0 + 32.0
            r = int((wb["max_y"] - wy) // 128.0)
            c = int((wx - wb["min_x"]) // 128.0)
            return 0 <= r < len(ga_lines) and 0 <= c < len(ga_lines[r]) and ga_lines[r][c] == "."

    # Cells covered by trees use `toolsskip.vmat` (`0x10`), not `mapedgeclip.vmat` (`0x14`)
    tree_cells: set[tuple[int, int]] = set()
    for tx, ty in tree_xy:
        tcx = int(math.floor(tx / 64.0))
        tcy = int(math.floor(ty / 64.0))
        tree_cells.add((tcx, tcy))

    # Do not place mapedgeclip on central Midas Throne prop cell itself (its own prop/clip handles hull; keep crisp ring)
    blocked = [[False] * gw for _ in range(gh)]
    for gy in range(gh):
        cy = ny_min + gy
        ly = cy * 64.0 + 32.0
        for gx in range(gw):
            cx = nx_min + gx
            lx = cx * 64.0 + 32.0
            w = src_walkable(cx, cy)
            if not w and (cx, cy) in tree_cells:
                # Only unblock tree cell if at least one 8-neighbor is walkable ground (i.e. not deep cliff interior)
                if any(src_walkable(cx + dx_n, cy + dy_n) for dx_n in (-1, 0, 1) for dy_n in (-1, 0, 1)):
                    w = True
            if not w:
                for px, py in clear_pts:
                    if abs(lx - px) <= 64.0 and abs(ly - py) <= 64.0:
                        w = True
                        break
            blocked[gy][gx] = not w

    # BFS from (0, 416) Commander / Throne wait plaza
    seed_gx = int(math.floor(0.0 / 64.0)) - nx_min
    seed_gy = int(math.floor(416.0 / 64.0)) - ny_min

    vis: set[tuple[int, int]] = {(seed_gx, seed_gy)}
    q: collections.deque[tuple[int, int]] = collections.deque([(seed_gx, seed_gy)])
    while q:
        x, y = q.popleft()
        for dx_i, dy_i in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            nx_i, ny_i = x + dx_i, y + dy_i
            if 0 <= nx_i < gw and 0 <= ny_i < gh and not blocked[ny_i][nx_i] and (nx_i, ny_i) not in vis:
                vis.add((nx_i, ny_i))
                q.append((nx_i, ny_i))

    # Seal disconnected outer-cliff plateau islands (e.g. Gardens Z=512 rim & Necropolis Z=752 rim)
    for gy in range(gh):
        for gx in range(gw):
            if not blocked[gy][gx] and (gx, gy) not in vis:
                blocked[gy][gx] = True

    rem = [row[:] for row in blocked]
    edgeclip_mat = "materials/tools/mapedgeclip.vmat"
    cuboid_faces: list[dc.ExtractedPolyFace] = []
    rect_count = 0
    blocked_cells = sum(1 for row in blocked for b in row if b)
    z_lo = -128.0
    z_hi = 896.0
    for y in range(gh):
        for x in range(gw):
            if not rem[y][x]:
                continue
            w_r = 1
            while x + w_r < gw and rem[y][x + w_r]:
                w_r += 1
            h_r = 1
            while y + h_r < gh and all(rem[y + h_r][x + k] for k in range(w_r)):
                h_r += 1
            for dy_i in range(h_r):
                for dx_i in range(w_r):
                    rem[y + dy_i][x + dx_i] = False
            x0 = (nx_min + x) * 64.0 + 2.0
            x1 = (nx_min + x + w_r) * 64.0 - 2.0
            y0 = (ny_min + y) * 64.0 + 2.0
            y1 = (ny_min + y + h_r) * 64.0 - 2.0
            cuboid_faces.extend(b742.make_cuboid_poly_faces(x0, x1, y0, y1, z_lo, z_hi, edgeclip_mat))
            rect_count += 1

    return cuboid_faces, rect_count, blocked_cells


def _build_overthrow_lightinfo_entity(
    spec: OverthrowBiomeSpec,
    map_name: str,
) -> tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float], dict[str, str]]:
    """Build `ent_dota_lightinfo` (`ot_lightinfo_biome_<11..13>`) at `(0, 0, 256)` with `outer_radius="6200"`
    covering the whole Overthrow arena without cross-sector light bleed."""
    ents_path = DECODED_MAPS_DIR / spec.src_stem / "default_ents.ents.json"
    data = json.loads(ents_path.read_text(encoding="utf-8"))
    elist = data["entities"] if isinstance(data, dict) and "entities" in data else data
    lightinfos = [e for e in elist if e.get("classname") == "ent_dota_lightinfo"]

    skip_keys = {"origin", "angles", "scales", "hammeruniqueid", "compile_source_id", "lump"}
    props: dict[str, str] = {}
    if lightinfos:
        src = lightinfos[0]
        for k, v in src.items():
            if k in skip_keys or v is None:
                continue
            if isinstance(v, list):
                vals = v[:3] if len(v) == 4 and "color" in k.lower() else v
                props[k] = " ".join(str(int(round(c)) if isinstance(c, float) and c.is_integer() else c) for c in vals)
            elif isinstance(v, bool):
                props[k] = "1" if v else "0"
            elif isinstance(v, float):
                props[k] = f"{v:.4f}".rstrip("0").rstrip(".") or "0"
            else:
                props[k] = str(v)

    # Normalize `ot_lightinfo_biome_11` to match official 7.42 `ot_biome_0..10`:
    # 3-channel RGB color strings (no 4-channel RGBA), `weather_type="0"`, and `min_gust_delay="0" < max_gust_delay`.
    for pk, pv in list(props.items()):
        if "color" in pk.lower():
            parts = pv.split()
            if len(parts) == 4:
                props[pk] = " ".join(parts[:3])

    props["classname"] = "ent_dota_lightinfo"
    props["targetname"] = f"ot_lightinfo_biome_{spec.biome_idx}"
    props["inner_radius"] = "4800"
    props["outer_radius"] = "6200"
    props["farz_override"] = "0"
    props["weather_type"] = "0"
    props["min_gust_delay"] = "0"
    try:
        max_gd = float(props.get("max_gust_delay", "10"))
    except ValueError:
        max_gd = 10.0
    if max_gd <= 0.0:
        props["max_gust_delay"] = "10"
    props["height_fog_textureopacity"] = f"maps/{map_name}/fog_opacity_map.vtex"
    props["fog_flow_map_texture"] = f"maps/{map_name}/fog_flow_map.vtex"
    props["water_flow_map_texture"] = f"maps/{map_name}/water_flow_map.vtex"
    for pk, pv in list(props.items()):
        norm_v = pv.replace("\\", "/")
        if norm_v.startswith(f"maps/{spec.src_stem}/") and norm_v.endswith(".vtex"):
            props[pk] = f"maps/{map_name}/{os.path.basename(norm_v)}"
    return ((0.0, 0.0, 256.0), (0.0, 0.0, 0.0), (1.0, 1.0, 1.0), props)


def emit_overthrow_flow_textures(spec: OverthrowBiomeSpec, map_name: str) -> None:
    """Emit `256x256` `{fog_flow_map, fog_opacity_map, water_flow_map}.{png,tga,vtex}` in `content/maps/<map_name>/`."""
    out_dir = CONTENT_MAPS_DIR / map_name
    out_dir.mkdir(parents=True, exist_ok=True)
    src_dir = S2V_UNPACKED_DIR / spec.src_stem / "maps" / spec.src_stem

    defaults = {
        "water_flow_map": (128, 128, 0, 255),
        "fog_flow_map": (128, 128, 0, 255),
        "fog_opacity_map": (0, 0, 0, 255),
    }
    xmin, xmax, ymin, ymax = spec.mesh_bounds
    out_w = out_h = 256

    for tex_stem, bg_rgba in defaults.items():
        src_png = src_dir / f"{tex_stem}.png"
        if src_png.is_file():
            sw, sh, srgba = b742.decode_png_rgba(src_png)
            # Overthrow flow maps span [-8192..+8192]
            out_rgba = b742.sample_dota_image_crop(
                sw, sh, srgba, out_w, out_h, xmin, xmax, ymin, ymax, dota_bound=8192.0
            )
        else:
            out_rgba = bytearray(bytes(bg_rgba) * (out_w * out_h))

        dc.write_bytes_if_changed(out_dir / f"{tex_stem}.png", b742.encode_png_rgba(out_w, out_h, out_rgba))
        dc.write_bytes_if_changed(out_dir / f"{tex_stem}.tga", b742.encode_tga_rgba(out_w, out_h, out_rgba))
        hs.write_text_if_changed(out_dir / f"{tex_stem}.vtex", b742.format_map_vtex(map_name, tex_stem))


def process_overthrow_biome(spec: OverthrowBiomeSpec) -> dict[str, Any]:
    """Compile a single whole Overthrow arena submap (`ot_biome_11..13.vmap`, `shift = (0, 0)`)."""
    t0 = time.monotonic()
    biome_idx = spec.biome_idx
    map_name = f"ot_biome_{biome_idx}"
    exmin, exmax, eymin, eymax = spec.ent_bounds
    mxmin, mxmax, mymin, mymax = spec.mesh_bounds
    clear_pts = load_overthrow_layout_clear_pts(biome_idx)

    src_root = S2V_UNPACKED_DIR / spec.src_stem
    src_wn_dir = src_root / "maps" / spec.src_stem / "worldnodes"
    src_vmap_path = src_root / "maps" / f"{spec.src_stem}.vmap"

    out_biome_mdl_dir = CONTENT_TERRAINS_DIR / f"biome_{biome_idx}"
    if out_biome_mdl_dir.is_dir():
        shutil.rmtree(out_biome_mdl_dir)
    out_biome_mdl_dir.mkdir(parents=True, exist_ok=True)

    # -------------------------------------------------------------------------
    # Step A: Extract, Clip & Namespace Worldnode Terrain Blend `.dmx` Chunks
    # -------------------------------------------------------------------------
    quad_blend_buckets: dict[
        tuple[int, tuple[str, ...]],
        tuple[dict[str, int], dict[str, list[list[tuple[tuple[float, float, float], dict[str, Any]]]]]],
    ] = {}
    agg_blend_mats: set[str] = set()

    def _is_world_blend_vmdl_or_dmx(fname: str) -> bool:
        return "texture_blend" in fname or "_s_cb_" in fname or "node000_world_" in fname

    def _ingest_blend_dmx(dmx_path: Path) -> None:
        dmx_doc = dc.read_dmx_v9(dmx_path)
        for sub in dc.extract_dme_model_submeshes(dmx_doc):
            vfmt = sub.vertex_format
            stypes = sub.stream_types
            for raw_mat, polys in sub.mat_polygons.items():
                raw_norm = raw_mat.replace("\\", "/")
                mat_name = _remap_material(raw_norm)
                agg_blend_mats.add(raw_norm)
                agg_blend_mats.add(mat_name)
                for poly in polys:
                    xs = [p[0][0] for p in poly]
                    ys = [p[0][1] for p in poly]
                    if max(xs) < mxmin or min(xs) > mxmax or max(ys) < mymin or min(ys) > mymax:
                        continue
                    clipped = dc.clip_polygon_aabb_xy(poly, mxmin, mxmax, mymin, mymax)
                    if len(clipped) >= 3:
                        if mat_name == "materials/blends/mod_dire_spring_path_000.vmat":
                            _tide_garden_path(clipped)
                        cx_p = sum(p[0][0] for p in clipped) / len(clipped)
                        cy_p = sum(p[0][1] for p in clipped) / len(clipped)
                        q = (1 if cx_p >= 0.0 else 0) + (2 if cy_p >= 0.0 else 0)
                        _, mp = quad_blend_buckets.setdefault((q, vfmt), (stypes, {}))
                        mp.setdefault(mat_name, []).append(clipped)

    existing_dmx_files = sorted(src_wn_dir.glob("*.dmx"))
    existing_dmx_names = {p.name for p in existing_dmx_files}
    for dmx_file in existing_dmx_files:
        if not _is_world_blend_vmdl_or_dmx(dmx_file.name):
            continue
        _ingest_blend_dmx(dmx_file)

    # Recover `node000_world_lr0_agg*.vmdl_c` terrain/riverbed meshes from `maps/<src_stem>.vpk`
    # that `s2v` flattened into `<src_stem>.vmap` instead of `src_wn_dir`.
    with tempfile.TemporaryDirectory() as td:
        td_p = Path(td)
        local_map_vpk = OVERTHROW_ROOT / "root" / "maps" / f"{spec.src_stem}.vpk"
        if local_map_vpk.is_file():
            inner_vpk = local_map_vpk
        elif WORKSHOP_2760533777_VPK.is_file():
            subprocess.run(
                [str(S2V_CLI), "-i", str(WORKSHOP_2760533777_VPK), "-f", f"maps/{spec.src_stem}.vpk", "-o", td],
                check=True,
                capture_output=True,
            )
            inner_vpk = td_p / "maps" / f"{spec.src_stem}.vpk"
        else:
            raise FileNotFoundError(
                f"Missing Overthrow map VPK ({local_map_vpk} and {WORKSHOP_2760533777_VPK})"
            )

        wn_prefix = f"maps/{spec.src_stem}/worldnodes/node000_world_lr0_agg"
        vpk_list_out = subprocess.run(
            [str(S2V_CLI), "-i", str(inner_vpk), "-l"],
            check=True,
            capture_output=True,
            text=True,
        ).stdout
        missing_agg_vmdls: list[str] = []
        for raw_ln in vpk_list_out.splitlines():
            toks = raw_ln.strip().split()
            if not toks:
                continue
            rel_p = toks[0]
            if not (rel_p.startswith(wn_prefix) and rel_p.endswith(".vmdl_c")):
                continue
            stem_vmdl = os.path.basename(rel_p)[: -len(".vmdl_c")]
            if f"{stem_vmdl}_meshset_0.dmx" in existing_dmx_names:
                continue
            missing_agg_vmdls.append(rel_p)

        if missing_agg_vmdls:
            dec_dir = td_p / "dec"
            dec_dir.mkdir(parents=True, exist_ok=True)
            subprocess.run(
                [str(S2V_CLI), "-i", str(inner_vpk), "-f", ",".join(missing_agg_vmdls), "-o", str(dec_dir), "-d"],
                check=True,
                capture_output=True,
            )
            for dec_dmx in sorted(dec_dir.rglob("*.dmx")):
                _ingest_blend_dmx(dec_dmx)

    terrain_blend_vmdls: list[str] = []
    for k_idx, ((q, vfmt), (stypes, mp)) in enumerate(
        sorted(quad_blend_buckets.items(), key=lambda x: (x[0][0], len(x[0][1]), x[0][1]))
    ):
        stem_k = f"terrain_blend_q{q}_{k_idx}"
        built = dc.build_dme_model_dmx(stem_k, vfmt, stypes, mp)
        if built is None:
            continue
        dmx_rel = f"models/ot_terrains/biome_{biome_idx}/{stem_k}.dmx"
        vmdl_rel = f"models/ot_terrains/biome_{biome_idx}/{stem_k}.vmdl"
        dc.write_dmx_v9(out_biome_mdl_dir / f"{stem_k}.dmx", built)
        hs.write_text_if_changed(out_biome_mdl_dir / f"{stem_k}.vmdl", dc.format_simple_vmdl(dmx_rel))
        terrain_blend_vmdls.append(vmdl_rel)

    # -------------------------------------------------------------------------
    # Step B: Parse `<stem>.vmap` -> Clip Ground, Stairs, Cliffs, Overlays, Water & Clips
    # -------------------------------------------------------------------------
    vmap_doc = dc.read_dmx_v9(src_vmap_path)
    world_idx = next(i for i, el in enumerate(vmap_doc.elements) if el.type_name == "CMapWorld")
    world_children_src = vmap_doc.elements[world_idx].attrs["children"][1]

    sector_mesh_groups: list[tuple[list[dc.ExtractedPolyFace], dict[str, Any]]] = []
    water_polys: list[dc.ExtractedPolyFace] = []
    dropped_sky_meshes = 0

    for c_idx in world_children_src:
        el = vmap_doc.elements[c_idx]
        if el.type_name != "CMapMesh":
            continue
        faces, meta = dc.extract_cmap_mesh_faces(vmap_doc, c_idx)
        if not faces:
            continue

        zs_all = [pt[0][2] for pf in faces for pt in pf.corners]
        min_z_all, max_z_all = min(zs_all), max(zs_all)

        # Drop Necropolis radius=13,312 inverted sky-dome (`primary_black` & `toolsnodraw` at Z = +-13,312)
        if max_z_all > 2048.0 or min_z_all < -4096.0:
            dropped_sky_meshes += 1
            continue

        m0_raw = faces[0].material.replace("\\", "/")
        # Drop flat Z=16.0 water-surface `.vphys` trigger planes so units wade on Z=0 riverbed
        if "toolsnodraw" in m0_raw and abs(min_z_all - 16.0) < 0.6 and abs(max_z_all - 16.0) < 0.6:
            continue

        is_water = "/water/" in m0_raw or m0_raw.endswith("riverflow.vmat")
        is_overlay = "/overlays/" in m0_raw
        # Keep red exclusively for active hazards around the throne.
        if is_overlay and "/blood00" in m0_raw and any(
            math.hypot(pt[0][0], pt[0][1]) < 1650.0 for face in faces for pt in face.corners
        ):
            continue
        is_deep_abyss = max_z_all <= -128.0 and ("reflectivity_30" in m0_raw or PRIMARY_BLACK_VMAT in m0_raw)
        is_agg_blend_phys = (
            not is_water
            and not is_overlay
            and not is_deep_abyss
            and (m0_raw in agg_blend_mats or _remap_material(m0_raw) in agg_blend_mats or "blends/" in m0_raw)
        )

        clipped_faces: list[dc.ExtractedPolyFace] = []
        for pf in faces:
            xs = [c[0][0] for c in pf.corners]
            ys = [c[0][1] for c in pf.corners]
            if max(xs) < mxmin or min(xs) > mxmax or max(ys) < mymin or min(ys) > mymax:
                continue
            cp_corners = dc.clip_polygon_aabb_xy(pf.corners, mxmin, mxmax, mymin, mymax)
            if len(cp_corners) < 3:
                continue
            # Keep walkable `.vhcg`/`.gnv` collision identical via nodraw `toolsclip.vmat` while `terrain_blend_q*`
            # renders the uncorrupted 36-byte `multiblend.vfx` terrain and riverbed with zero Z-fighting.
            if is_agg_blend_phys:
                out_mat = "materials/tools/toolsclip.vmat"
            else:
                # Remap primary_black and prevent deep-abyss reflectivity_30 from carrying dota.nav.walkable
                out_mat = _remap_material(pf.material)
                if is_deep_abyss and "reflectivity_30" in out_mat:
                    out_mat = DARK_MATTE_REPLACEMENT_VMAT
            npf = dc.ExtractedPolyFace(
                corners=cp_corners,
                material=out_mat,
                tex_scale=pf.tex_scale,
                axis_u=pf.axis_u,
                axis_v=pf.axis_v,
                face_flags=pf.face_flags,
                lightmap_bias=pf.lightmap_bias,
            )
            if is_water:
                water_polys.append(npf)
            else:
                clipped_faces.append(npf)

        if clipped_faces:
            out_meta = dict(meta)
            if is_overlay or is_deep_abyss:
                out_meta["physicsType"] = "none"
            if "tools/" in m0_raw or is_agg_blend_phys:
                out_meta["disableShadows"] = 1
                out_meta["renderToCubemaps"] = 0
            sector_mesh_groups.append((clipped_faces, out_meta))

    sector_mesh_groups.append(_tide_garden_banks(biome_idx).mesh("ot_tide_garden"))
    if water_polys:
        sector_mesh_groups.append(
            (
                water_polys,
                {"name": "ot_arena_water", "physicsType": "none", "disableShadows": 1, "renderToCubemaps": 1},
            )
        )

    # Full-arena safety bedrock slab (`toolsclip.vmat`) below lowest arena floor
    bedrock_z_top = -64.0
    bedrock_faces = b742.make_cuboid_poly_faces(
        mxmin, mxmax, mymin, mymax, bedrock_z_top - 32.0, bedrock_z_top, "materials/tools/toolsclip.vmat"
    )
    sector_mesh_groups.append(
        (
            bedrock_faces,
            {"name": "ot_bedrock_safety_slab", "physicsType": "default", "disableShadows": 1, "renderToCubemaps": 0},
        )
    )

    # -------------------------------------------------------------------------
    # Step C: Sanitize Entities, Swaying `0`-Edict Trees, Towers/Fountains, Lanterns, Critters & FX
    # -------------------------------------------------------------------------
    sanitized_entities: list[
        tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float], dict[str, str]]
    ] = []
    tree_trunk_polys: list[dc.ExtractedPolyFace] = []
    used_worldnode_vmdls: set[str] = set()
    existing_fow_xy: list[tuple[float, float]] = []
    tree_xy: list[tuple[float, float]] = []

    stripped_oob_props = 0
    tower_fountain_props = 0
    lantern_props = 0
    tree_count = 0
    tree_dyn_count = 0
    tree_static_count = 0
    tree_blockers_count = 0
    creature_count = 0
    particle_count = 0
    light_count = 0
    soundscape_count = 0

    def _near_clear_pt(lx: float, ly: float, rad: float = 112.0) -> bool:
        r2 = rad * rad
        return any((lx - px) ** 2 + (ly - py) ** 2 <= r2 for px, py in clear_pts)

    # First pass: collect existing in-bounds `ent_fow_blocker_node` positions so tree FoW nodes don't duplicate
    for c_idx in world_children_src:
        el = vmap_doc.elements[c_idx]
        if el.type_name != "CMapEntity":
            continue
        if el.attrs.get("children", (dc.AT_ELEMENT_ARRAY, []))[1]:
            continue
        ox, oy, _oz = el.attrs["origin"][1]
        if not (exmin <= ox <= exmax and eymin <= oy <= eymax):
            continue
        ep = vmap_doc.elements[el.attrs["entity_properties"][1]].attrs
        if str(ep.get("classname", (0, ""))[1]) == "ent_fow_blocker_node":
            existing_fow_xy.append((ox, oy))

    tree_npcclip_mat = "materials/tools/toolsnpcclip.vmat"
    tree_skip_mat = "materials/tools/toolsskip.vmat"

    for c_idx in world_children_src:
        el = vmap_doc.elements[c_idx]
        if el.type_name != "CMapEntity":
            continue
        # Strip all brush-child trigger/obstruction entities (`trigger_shop`, `trigger_no_wards`, etc.)
        if el.attrs.get("children", (dc.AT_ELEMENT_ARRAY, []))[1]:
            continue

        ox, oy, oz = el.attrs["origin"][1]
        angles = el.attrs["angles"][1]
        scales = el.attrs["scales"][1]
        ep = vmap_doc.elements[el.attrs["entity_properties"][1]].attrs
        props = {k: str(v[1]) for k, v in ep.items()}
        cls = props.get("classname", "").strip()
        tname = props.get("targetname", "").strip()
        mdl = props.get("model", "").replace("\\", "/").strip()
        fx = props.get("effect_name", "").replace("\\", "/").strip()

        if cls in STRIPPED_ENTITY_CLASSES or cls.startswith("info_player_start"):
            continue
        if tname in ("@overboss", "@end_camera") or "invisiblebox.vmdl" in mdl:
            continue
        if cls == "ent_dota_lightinfo":
            # Replaced by calibrated `ot_lightinfo_biome_<11..13>`
            continue

        if not (exmin <= ox <= exmax and eymin <= oy <= eymax):
            if cls == "prop_static":
                stripped_oob_props += 1
            continue

        if cls == "prop_static":
            if not mdl or "/entities/" in mdl:
                continue
            if f"maps/{spec.src_stem}/worldnodes/" in mdl:
                wn_fname = os.path.basename(mdl)
                if _is_world_blend_vmdl_or_dmx(wn_fname):
                    # Handled via clipped quadrant `terrain_blend_q*` models
                    continue
                used_worldnode_vmdls.add(wn_fname)
                mdl = f"models/ot_terrains/biome_{biome_idx}/{wn_fname}"
            clean_p = dict(props)
            clean_p.pop("hammeruniqueid", None)
            clean_p.pop("compile_source_id", None)
            clean_p["classname"] = "prop_static"
            clean_p["model"] = mdl
            clean_p["skin"] = _normalize_skin(clean_p.get("skin", "0"))
            sanitized_entities.append(((ox, oy, oz), angles, scales, clean_p))
            continue

        if cls in ("ent_dota_fountain", "npc_dota_tower"):
            # Convert to pure visual `prop_static` (`0` live attacks/healing/edicts).
            # Note: In Necropolis FFA, `ent_dota_fountain` has empty `model=""` because the 8 Skull Fountains
            # are placed via `npc_dota_tower` (`models/gardenofskulls/skullfountain.vmdl`).
            if not mdl:
                continue
            vis_p = {
                "classname": "prop_static",
                "model": mdl,
                "skin": _normalize_skin(props.get("skin", "0")),
                "solid": "0",
                "baketoworld": "0",
                "disableshadows": str(props.get("disableshadows", "0")),
                "renderamt": str(props.get("renderamt", "255")),
                "rendercolor": str(props.get("rendercolor", "255 255 255")),
                "fademindist": "-1",
                "fademaxdist": "0",
            }
            sanitized_entities.append(((ox, oy, oz), angles, scales, vis_p))
            tower_fountain_props += 1
            continue

        if cls == "npc_dota_lantern":
            lan_mdl = mdl or "models/props_gameplay/lantern/lantern_of_sight.vmdl"
            lan_p = {
                "classname": "prop_static",
                "model": lan_mdl,
                "skin": _normalize_skin(props.get("skin", "0")),
                "solid": "0",
                "baketoworld": "0",
                "disableshadows": "0",
                "renderamt": str(props.get("renderamt", "255")),
                "rendercolor": str(props.get("rendercolor", "255 255 255")),
                "fademindist": "-1",
                "fademaxdist": "0",
            }
            sanitized_entities.append(((ox, oy, oz), angles, scales, lan_p))
            lantern_props += 1
            continue

        if cls == "ent_dota_tree":
            if not mdl:
                continue
            tree_p = _make_tree_entity_props(
                mdl,
                skin=props.get("skin", "0"),
                rendercolor=str(props.get("rendercolor", "255 255 255")),
            )
            sanitized_entities.append(((ox, oy, oz), angles, scales, tree_p))
            tree_xy.append((ox, oy))
            tree_count += 1
            if tree_p["classname"] == "prop_dynamic_clientside":
                tree_dyn_count += 1
            else:
                tree_static_count += 1

            if (
                mxmin + 48.0 < ox < mxmax - 48.0
                and mymin + 48.0 < oy < mymax - 48.0
                and not _near_clear_pt(ox, oy, 112.0)
            ):
                # Emit `toolsskip.vmat` (`0x10` CGridNav ground+ward blocker, flying open) + `toolsnpcclip.vmat` trunk
                tree_trunk_polys.extend(
                    b742.make_cuboid_poly_faces(
                        ox - 32.5, ox + 32.5, oy - 32.5, oy + 32.5, oz - 16.0, oz + 160.0, tree_skip_mat
                    )
                )
                tree_trunk_polys.extend(
                    b742.make_cuboid_poly_faces(
                        ox - 30.0, ox + 30.0, oy - 30.0, oy + 30.0, oz - 16.0, oz + 160.0, tree_npcclip_mat
                    )
                )
                tree_blockers_count += 1
                if not any((ox - fx_x) ** 2 + (oy - fx_y) ** 2 <= 32.0 * 32.0 for fx_x, fx_y in existing_fow_xy):
                    sanitized_entities.append(
                        (
                            (ox, oy, oz + 64.0),
                            (0.0, 0.0, 0.0),
                            (1.0, 1.0, 1.0),
                            {"classname": "ent_fow_blocker_node", "targetname": ""},
                        )
                    )
                    existing_fow_xy.append((ox, oy))
            continue

        if cls == "ent_fow_blocker_node":
            sanitized_entities.append(
                ((ox, oy, oz), angles, scales, {"classname": "ent_fow_blocker_node", "targetname": ""})
            )
            continue

        if cls in ("prop_dynamic_clientside", "prop_dynamic_client_fadeout", "prop_dynamic"):
            if not mdl or "/worldnodes/" in mdl or "/entities/" in mdl:
                continue
            clean_p = dict(props)
            clean_p.pop("hammeruniqueid", None)
            clean_p.pop("compile_source_id", None)
            if cls == "prop_dynamic":
                clean_p["classname"] = "prop_dynamic_clientside"
            clean_p["model"] = mdl
            clean_p["skin"] = _normalize_skin(clean_p.get("skin", "0"))
            clean_p["targetname"] = ""
            clean_p["solid"] = "0"
            raw_idle = (
                clean_p.get("idleanim", "").strip()
                or clean_p.get("DefaultAnim", "").strip()
                or clean_p.get("defaultanim", "").strip()
            )
            idle_seq = _resolve_valid_anim_seq(mdl, raw_idle) if raw_idle else ""
            if idle_seq:
                clean_p["DefaultAnim"] = idle_seq
                clean_p["defaultanim"] = idle_seq
                clean_p["idleanim"] = idle_seq
                clean_p["animationloopmode"] = "ANIM_LOOP_MODE_LOOPING"
                clean_p["idleanimationloopmode"] = "ANIM_LOOP_MODE_LOOPING"
            sanitized_entities.append(((ox, oy, oz), angles, scales, clean_p))
            continue

        if cls == "ambient_creatures":
            if not mdl or "/worldnodes/" in mdl or "/entities/" in mdl:
                continue
            clean_p = dict(props)
            clean_p.pop("hammeruniqueid", None)
            clean_p.pop("compile_source_id", None)
            clean_p["classname"] = "ambient_creatures"
            clean_p["model"] = mdl
            clean_p["targetname"] = ""
            clean_p["solid"] = "0"
            clean_p["show_in_fog"] = "0"
            raw_anim = (
                clean_p.get("defaultanim", "").strip()
                or clean_p.get("DefaultAnim", "").strip()
                or clean_p.get("idleanim", "").strip()
            )
            anim_seq = _resolve_valid_anim_seq(mdl, raw_anim)
            clean_p["defaultanim"] = anim_seq
            clean_p["DefaultAnim"] = anim_seq
            clean_p["idleanim"] = anim_seq
            sanitized_entities.append(((ox, oy, oz), angles, scales, clean_p))
            creature_count += 1
            continue

        if cls in ("env_deferred_light", "env_deferred_light_client_only"):
            clean_p = dict(props)
            clean_p.pop("hammeruniqueid", None)
            clean_p.pop("compile_source_id", None)
            clean_p["classname"] = "env_deferred_light_client_only"
            clean_p["targetname"] = ""
            sanitized_entities.append(((ox, oy, oz), angles, scales, clean_p))
            light_count += 1
            continue

        if cls in ("dota_world_particle_system", "info_particle_system"):
            if not fx:
                continue
            # Strip custom Overthrow `experience_border_*` (child `experience_border_a2.vpcf` references an unbound CP6
            # `.vsnap` snapshot when FoW disperses) and `dropzone_ambient*` particle entities unconditionally.
            fx_low = fx.lower()
            if any(tok in fx_low for tok in STRIPPED_PARTICLE_SUBSTRINGS):
                continue
            clean_p = dict(props)
            clean_p.pop("hammeruniqueid", None)
            clean_p.pop("compile_source_id", None)
            clean_p["classname"] = "dota_world_particle_system"
            clean_p["effect_name"] = fx
            clean_p["targetname"] = ""
            clean_p["start_active"] = "1"
            clean_p["show_in_fog"] = "0"
            s_day = "1" if str(clean_p.get("showatday", "0")).strip().lower() in ("1", "true") else "0"
            s_night = "1" if str(clean_p.get("showatnight", "0")).strip().lower() in ("1", "true") else "0"
            s_weath = "1" if str(clean_p.get("show_during_dynamic_weather", "0")).strip().lower() in ("1", "true") else "0"
            if cls == "info_particle_system" or (s_day == "0" and s_night == "0" and s_weath == "0"):
                s_day = "1"
                s_night = "1"
            clean_p["showatday"] = s_day
            clean_p["showatnight"] = s_night
            clean_p["show_during_dynamic_weather"] = s_weath
            for cp_i in range(64):
                cp_k = f"cpoint{cp_i}"
                if cp_k in clean_p:
                    clean_p[cp_k] = ""
            sanitized_entities.append(((ox, oy, oz), angles, scales, clean_p))
            particle_count += 1
            continue

        if cls == "env_soundscape":
            clean_p = dict(props)
            clean_p.pop("hammeruniqueid", None)
            clean_p.pop("compile_source_id", None)
            ss_name = clean_p.get("soundscape", "").strip()
            if not ss_name or ss_name.lower() == "nothing":
                ss_name = spec.default_soundscape
            clean_p["classname"] = "env_soundscape"
            clean_p["targetname"] = ""
            clean_p["soundscape"] = ss_name
            clean_p["radius"] = "4500"
            clean_p["startdisabled"] = "0"
            for pos_i in range(8):
                clean_p[f"position{pos_i}"] = ""
            sanitized_entities.append(((0.0, 0.0, 256.0), (0.0, 0.0, 0.0), (1.0, 1.0, 1.0), clean_p))
            soundscape_count += 1
            continue

    if soundscape_count == 0:
        sanitized_entities.append(
            (
                (0.0, 0.0, 256.0),
                (0.0, 0.0, 0.0),
                (1.0, 1.0, 1.0),
                {
                    "classname": "env_soundscape",
                    "targetname": "",
                    "soundscape": spec.default_soundscape,
                    "radius": "4500",
                    "startdisabled": "0",
                },
            )
        )
        soundscape_count = 1

    # -------------------------------------------------------------------------
    # Step D: Perimeter `toolsnpcclip` Walls + Authoritative `.gnv` Cliff/Chasm Blockers
    # -------------------------------------------------------------------------
    perimeter_and_gnv_polys: list[dc.ExtractedPolyFace] = []
    wall_thick = 62.0
    for wall_mat in ("materials/tools/toolsnpcclip.vmat", "materials/tools/mapedgeclip.vmat"):
        # West, East, South, North perimeter walls strictly inside `[mxmin, mxmax] x [mymin, mymax]`
        perimeter_and_gnv_polys.extend(
            b742.make_cuboid_poly_faces(
                mxmin + 2.0, mxmin + wall_thick, mymin + 2.0, mymax - 2.0, -128.0, +1024.0, wall_mat
            )
        )
        perimeter_and_gnv_polys.extend(
            b742.make_cuboid_poly_faces(
                mxmax - wall_thick, mxmax - 2.0, mymin + 2.0, mymax - 2.0, -128.0, +1024.0, wall_mat
            )
        )
        perimeter_and_gnv_polys.extend(
            b742.make_cuboid_poly_faces(
                mxmin + 2.0, mxmax - 2.0, mymin + 2.0, mymin + wall_thick, -128.0, +1024.0, wall_mat
            )
        )
        perimeter_and_gnv_polys.extend(
            b742.make_cuboid_poly_faces(
                mxmin + 2.0, mxmax - 2.0, mymax - wall_thick, mymax - 2.0, -128.0, +1024.0, wall_mat
            )
        )

    gnv_cuboids, gnv_rects, gnv_cells = _build_overthrow_gnv_blocker_polys(spec, tree_xy, clear_pts)
    perimeter_and_gnv_polys.extend(gnv_cuboids)
    perimeter_and_gnv_polys.extend(tree_trunk_polys)
    sector_mesh_groups.append(
        (
            perimeter_and_gnv_polys,
            {
                "name": "ot_overthrow_perimeter_and_gnv_npcclip",
                "physicsType": "default",
                "disableShadows": 1,
                "renderToCubemaps": 0,
            },
        )
    )

    # -------------------------------------------------------------------------
    # Step E: Emit Namespaced Aggregate `.vmdl` + `.dmx` Models into `biome_<11..13>/`
    # -------------------------------------------------------------------------
    copied_dmx: set[str] = set()
    for vmdl_fname in sorted(used_worldnode_vmdls):
        src_vmdl_p = src_wn_dir / vmdl_fname
        dmx_ref, draw_ex, tr_xyz = b742._parse_vmdl_reference(src_vmdl_p.read_text(encoding="utf-8"))
        dmx_fname = os.path.basename(dmx_ref)
        if dmx_fname not in copied_dmx:
            src_dmx_p = src_wn_dir / dmx_fname
            ddoc = dc.read_dmx_v9(src_dmx_p)
            mutated_dmx = False
            for el_d in ddoc.elements:
                if el_d.type_name == "DmeMaterial":
                    m_cur = str(el_d.attrs["mtlName"][1])
                    m_new = _remap_material(m_cur)
                    if m_new != m_cur:
                        el_d.attrs["mtlName"] = (dc.AT_STRING, m_new)
                        mutated_dmx = True
            if mutated_dmx:
                dc.write_dmx_v9(out_biome_mdl_dir / dmx_fname, ddoc)
            else:
                shutil.copyfile(src_dmx_p, out_biome_mdl_dir / dmx_fname)
            copied_dmx.add(dmx_fname)
        new_dmx_rel = f"models/ot_terrains/biome_{biome_idx}/{dmx_fname}"
        hs.write_text_if_changed(
            out_biome_mdl_dir / vmdl_fname,
            dc.format_simple_vmdl(new_dmx_rel, draw_exception=draw_ex, translate_xyz=tr_xyz),
        )

    # Add `terrain_blend_q*` `prop_static` entities, `ot_arena_origin_<11..13>`, and `ot_lightinfo_biome_<11..13>`
    for tb_vmdl in terrain_blend_vmdls:
        sanitized_entities.append(
            (
                (0.0, 0.0, 0.0),
                (0.0, 0.0, 0.0),
                (1.0, 1.0, 1.0),
                {
                    "classname": "prop_static",
                    "model": tb_vmdl,
                    "rendercolor": "255 255 255",
                    "renderamt": "255",
                    "renderwithdynamic": "0",
                    "rendertocubemaps": "1",
                    "disableinlowquality": "0",
                    "baketoworld": "1",
                },
            )
        )

    sanitized_entities.append(
        (
            (0.0, 0.0, 128.0),
            (0.0, 0.0, 0.0),
            (1.0, 1.0, 1.0),
            {"classname": "info_target", "targetname": f"ot_arena_origin_{biome_idx}"},
        )
    )
    sanitized_entities.append(_build_overthrow_lightinfo_entity(spec, map_name))

    # Emit flow `.png` + `.tga` + `.vtex` textures
    emit_overthrow_flow_textures(spec, map_name)

    # Write standalone dynamic submap `ot_biome_<11..13>.vmap` (`fixup_entity_names=False`)
    out_doc, nid_gen, w_children = dc.create_vmap29_document(hs.WORLDSPAWN_ENTITY_PROPS, fixup_entity_names=False)
    for faces_grp, meta_grp in sector_mesh_groups:
        mid = dc.add_cmap_mesh_from_polys(out_doc, nid_gen, faces_grp, meta_grp, origin_offset=(0.0, 0.0, 0.0))
        if mid is not None:
            w_children.append(mid)
    for e_orig, e_ang, e_scl, e_props in sanitized_entities:
        w_children.append(dc.add_cmap_entity(out_doc, nid_gen, e_orig, e_ang, e_scl, e_props))
    dc.finalize_vmap29_document(out_doc, nid_gen)

    out_vmap_path = CONTENT_MAPS_DIR / f"{map_name}.vmap"
    dc.write_dmx_v9(out_vmap_path, out_doc)

    dt = time.monotonic() - t0
    return {
        "biome_idx": biome_idx,
        "biome_id": spec.biome_id,
        "src_stem": spec.src_stem,
        "vmap_path": str(out_vmap_path),
        "vmap_mb": out_vmap_path.stat().st_size / 1048576.0,
        "blend_vmdls": len(terrain_blend_vmdls),
        "agg_vmdls": len(used_worldnode_vmdls),
        "stripped_oob_props": stripped_oob_props,
        "dropped_sky_meshes": dropped_sky_meshes,
        "tower_fountain_props": tower_fountain_props,
        "lantern_props": lantern_props,
        "trees": tree_count,
        "trees_dyn": tree_dyn_count,
        "trees_static": tree_static_count,
        "tree_blockers": tree_blockers_count,
        "creatures": creature_count,
        "particles": particle_count,
        "lights": light_count,
        "gnv_rects": gnv_rects,
        "gnv_cells": gnv_cells,
        "entities": len(sanitized_entities),
        "meshes": len(sector_mesh_groups),
        "asset_refs": sorted(nid_gen.assets),
        "seconds": dt,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Build unified Overthrow 3 arena submap (`ot_biome_11.vmap`)")
    ap.add_argument("--jobs", type=int, default=1, help="Parallel worker processes (default: 1)")
    ap.add_argument("--biomes", type=str, default="", help="Optional comma-separated biome indices (11)")
    args = ap.parse_args()

    t_start = time.monotonic()
    CONTENT_MAPS_DIR.mkdir(parents=True, exist_ok=True)
    CONTENT_TERRAINS_DIR.mkdir(parents=True, exist_ok=True)

    global _TREE_EMPTY_CHOICE0, _MODEL_ASEQ_MAP
    print("[build_overthrow_maps] Indexing Overthrow tree BodyGroups & critter ASEQ tables...", flush=True)
    _TREE_EMPTY_CHOICE0, _MODEL_ASEQ_MAP = index_overthrow_models()
    copied_mdls = sync_custom_overthrow_assets()
    print(
        f"[build_overthrow_maps] Custom assets synced: {len(copied_mdls)} models ({', '.join(os.path.basename(m) for m in copied_mdls)}).",
        flush=True,
    )

    selected = (
        {int(x.strip()) for x in args.biomes.split(",") if x.strip()}
        if args.biomes
        else {s.biome_idx for s in OVERTHROW_BIOME_SPECS}
    )
    tasks = [s for s in OVERTHROW_BIOME_SPECS if s.biome_idx in selected]

    if len(tasks) == 1 or args.jobs <= 1:
        results = [process_overthrow_biome(t) for t in tasks]
    else:
        import multiprocessing

        with ProcessPoolExecutor(max_workers=min(len(tasks), args.jobs), mp_context=multiprocessing.get_context("fork")) as ex:
            results = list(ex.map(process_overthrow_biome, tasks))

    results.sort(key=lambda r: r["biome_idx"])
    for res in results:
        print(
            f"  [biome {res['biome_idx']:2d}] {res['biome_id']:20s} ({res['src_stem']:18s}) -> ot_biome_{res['biome_idx']}.vmap "
            f"({res['vmap_mb']:5.2f} MiB, wn_blend={res['blend_vmdls']}, wn_agg={res['agg_vmdls']}, "
            f"trees={res['trees']} [dyn={res['trees_dyn']},st={res['trees_static']}], "
            f"twr_fnt={res['tower_fountain_props']}, lanterns={res['lantern_props']}, critters={res['creatures']}, "
            f"fx={res['particles']}, lights={res['lights']}, oob_stripped={res['stripped_oob_props']}, "
            f"gnv_rects={res['gnv_rects']}, {res['seconds']:.1f}s)",
            flush=True,
        )

    dt_total = time.monotonic() - t_start
    print(f"[build_overthrow_maps] Done in {dt_total:.1f}s!", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
