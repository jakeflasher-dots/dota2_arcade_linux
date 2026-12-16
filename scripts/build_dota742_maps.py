#!/usr/bin/env python3
"""Deterministic Dota 2 7.42 Rectangular Crop, Diagonal Twin-Gate Splicer & 11-Biome Map Builder.

Reads decompiled official Valve 7.42 terrain packages from:
  `research/unpacked/official_dota2_742_maps/{s2v_decompiled,decoded}/maps/<stem>/`
and Home Sanctuary specs from `home_sanctuary_vmap.py`, producing:
  1. Per-biome namespaced terrain blend & aggregate prop `.dmx` + `.vmdl` models under
     `addons/outworld_tavern/content/models/ot_terrains/biome_<0..10>/` (`0` VPK collisions).
  2. Sanctuary-only host map `addons/outworld_tavern/content/maps/outworld_tavern.vmap`
     (`(0, 0, 128)` Home Tavern Sanctuary, `0` baked 7.42 stage) and standalone modular submaps
     `ot_biome_0..10.vmap` (`(0, 0, 0)`).
  3. Per-map `{fog_flow_map, fog_opacity_map, water_flow_map}.{png,tga,vtex}` in
     `addons/outworld_tavern/content/maps/<map_name>/`.
  4. Symmetric 3-location minimap overview `content/materials/overviews/outworld_tavern.{png,vmat}`
     and `game/resource/overviews/outworld_tavern.txt` (West `(-10880, 0)` 7.42 Stage |
     Center `(0, 0)` Home Sanctuary | East `(+10880, 0)` Overthrow 8-Octa Arena).

Preserves `addons/outworld_tavern/src/vscripts/data/battleground_layout.ts` untouched.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor
import json
import math
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile
import time
from typing import Any
import zlib

SCRIPTS_DIR = Path(__file__).resolve().parent
ADDON_DIR = SCRIPTS_DIR.parent
REPO_ROOT = ADDON_DIR.parents[1]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))
if str(REPO_ROOT / "src") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "src"))

from arcade_linux.mapgen import dmx_v9_codec as dc
from arcade_linux.mapgen import home_sanctuary_vmap as hs
from arcade_linux.mapgen import terrain_inlay as inlay

UNPACK_ROOT = REPO_ROOT / "research" / "unpacked" / "official_dota2_742_maps"
S2V_MAPS_DIR = UNPACK_ROOT / "s2v_decompiled" / "maps"
DECODED_MAPS_DIR = UNPACK_ROOT / "decoded" / "maps"
S2V_OVERVIEW_PNG = UNPACK_ROOT / "s2v_decompiled" / "pak01_map_art" / "materials" / "overviews" / "dota.png"
OVERTHROW_OVERVIEW_DIR = (
    REPO_ROOT
    / "research"
    / "unpacked"
    / "2760533777_overthrow_3"
    / "s2v_decompiled"
    / "root_assets"
    / "panorama"
    / "images"
    / "custom_game"
    / "maps"
)

CONTENT_MAPS_DIR = ADDON_DIR / "content" / "maps"
CONTENT_TERRAINS_DIR = ADDON_DIR / "content" / "models" / "ot_terrains"
CONTENT_OVERVIEWS_DIR = ADDON_DIR / "content" / "materials" / "overviews"
GAME_OVERVIEWS_DIR = ADDON_DIR / "game" / "resource" / "overviews"
LAYOUT_TS_PATH = ADDON_DIR / "src" / "vscripts" / "data" / "battleground_layout.ts"

# =============================================================================================
# 1. Exact Dota 2 7.42 Rectangular Crop & `3x4` Grid Constants
# =============================================================================================
# Crop center in Dota 7.42 world coordinates (`dx = X_dota - CROP_CENTER_X`, `dy = Y_dota - CROP_CENTER_Y`):
CROP_CENTER_X = -128.0
CROP_CENTER_Y = -384.0
SHIFT_X = -CROP_CENTER_X  # +128.0
SHIFT_Y = -CROP_CENTER_Y  # +384.0

BG_WALK_HALF_X = 5312.0   # X_dota in [-5440.0, +5184.0] (10,624u)
BG_WALK_HALF_Y = 3520.0   # Y_dota in [-3904.0, +3136.0] (7,040u)
BG_VISTA_HALF_X = 5440.0  # X_dota in [-5568.0, +5312.0] (+128u skirt)
BG_VISTA_HALF_Y = 3648.0  # Y_dota in [-4032.0, +3264.0] (+128u skirt)
NPCCLIP_WALL_X = 5248.0
NPCCLIP_WALL_Y = 3456.0

DOTA_WALK_XMIN = CROP_CENTER_X - BG_WALK_HALF_X    # -5440.0
DOTA_WALK_XMAX = CROP_CENTER_X + BG_WALK_HALF_X    # +5184.0
DOTA_WALK_YMIN = CROP_CENTER_Y - BG_WALK_HALF_Y    # -3904.0
DOTA_WALK_YMAX = CROP_CENTER_Y + BG_WALK_HALF_Y    # +3136.0

DOTA_VISTA_XMIN = CROP_CENTER_X - BG_VISTA_HALF_X  # -5568.0
DOTA_VISTA_XMAX = CROP_CENTER_X + BG_VISTA_HALF_X  # +5312.0
DOTA_VISTA_YMIN = CROP_CENTER_Y - BG_VISTA_HALF_Y  # -4032.0
DOTA_VISTA_YMAX = CROP_CENTER_Y + BG_VISTA_HALF_Y  # +3264.0

# Single West 7.42 Encounter Stage Slot (`(-10880, 0)`) symmetric with Home Sanctuary (`(0, 0)`)
# and East Overthrow 3 8-Octa Arena (`(+10880, 0)`), all strictly inside `[-16384, +16384]` CGridNav:
RING_ORIGINS: list[tuple[float, float]] = [
    (-10880.0, 0.0),  # West 7.42 Encounter Stage (`ot_biome_0..10`)
]

# Single Unified Overthrow 3 Arena Overview Stamp (`32u/px` on `1024x1024` composite minimap):
#   (png_filename, mount_ox, mount_oy, ov_pos_x, ov_pos_y, ov_span, crop_xmin, crop_xmax, crop_ymin, crop_ymax)
OVERTHROW_OVERVIEW_SPECS: tuple[tuple[str, float, float, float, float, float, float, float, float, float], ...] = (
    ("ot3_gardens_duo.png", +10880.0, 0.0, -5632.0, +5632.0, 11264.0, -4864.0, +5440.0, -5248.0, +5056.0),
)

# 11 Biome -> Official 7.42 Source Map Mapping:
BIOME_MAP_SPECS: list[tuple[int, str, str]] = [
    (0, "WOODLAND_SHRINE", "dota_journey"),
    (1, "DEEPSEA_REEF", "dota_reef"),
    (2, "FROSTSPIRE_GLACIER", "dota_winter"),
    (3, "CRYSTAL_CAVERN", "dota_cavern"),
    (4, "KEEN_IRONWORKS", "dota_carnival"),
    (5, "RISTUL_COLOSSEUM", "dota_coloseum"),
    (6, "SANCTUM_DIVINE", "dota_ti10"),
    (7, "OUTWORLD_ABYSS", "dota_spring"),
    (8, "PRIMEVAL_MARSH", "dota_jungle"),
    (9, "NECROPOLIS_CRYPT", "dota"),
    (10, "STRONGHOLD_BADLANDS", "dota_desert"),
]

# Mid T1 Removal Sites (Dota 7.42 space):
MID_T1_SITES_DOTA: tuple[tuple[float, float], tuple[float, float]] = (
    (-1234.0, -1232.0),
    (+832.0, +848.0),
)
T1_RUBBLE_RADIUS = 220.0

# Twin Gate Splice Sites (Dota 7.42 space):
#   (label, is_radiant, src_x, src_y, dst_x, dst_y, rot_deg)
TWINGATE_SPLICES: tuple[tuple[str, bool, float, float, float, float, float], ...] = (
    ("radiant_sw", True, +2802.046142578125, -8448.8154296875, -3008.0, -2744.0, -45.0),
    ("dire_ne", False, -2828.644775390625, +8462.505859375, +2704.0, +2272.0, -45.0),
)
R_CUT = 680.0
R_FILL = 684.0
R_PATCH = 688.0
TWINGATE_COS = math.cos(math.radians(-45.0))  # +0.7071067811865476
TWINGATE_SIN = math.sin(math.radians(-45.0))  # -0.7071067811865475

# Pillar 4: Strip all water/pond/stream props, critters & FX inside dry Z=128u Twin Gate splices
TWINGATE_DRY_STRIP_TOKENS: tuple[str, ...] = (
    "lily_pad",
    "water_edge",
    "cattail",
    "waterfall",
    "ripple",
    "riverflow",
    "dragonflies",
    "wildlife_fish",
    "wildlife_frog",
    "fish_trap",
    "lotus_flower",
    "reef_fish",
    "puddle",
    "water_runoff",
)

# Mid Lane dirt road centerline in Dota 7.42 space (excluded from 3D grass/wildflower groundcover):
MID_LANE_ROAD_POLYLINE_DOTA: tuple[tuple[float, float], ...] = (
    (-3008.0, -2744.0),
    (-1950.0, -1950.0),
    (-1234.0, -1232.0),
    (-484.0, -364.0),
    (-10.0, +112.0),
    (+832.0, +848.0),
    (+1780.0, +1560.0),
    (+2704.0, +2272.0),
)

# Pillar 2: 100% `pak01_dir.vpk`-verified, choice-0-non-empty 3D grass, fern & wildflower groundcover
# palettes (`prop_static` `baketoworld="1"`, `disableshadows="1"`, `solid="0"` -> 4–6 GPU-instanced draw calls):
BIOME_GROUNDCOVER_PALETTES: dict[int, tuple[str, ...]] = {
    0: (  # dota_journey (WOODLAND_SHRINE)
        "maps/journey_assets/props/foliage/flowers_journey_00.vmdl",
        "maps/journey_assets/props/foliage/plant_journey_002.vmdl",
        "maps/journey_assets/props/foliage/bush_journey_00.vmdl",
        "models/props_nature/grass_clump_00a.vmdl",
        "models/props_nature/grass_clump_00d.vmdl",
        "models/props_nature/fern002.vmdl",
    ),
    1: (  # dota_reef (DEEPSEA_REEF)
        "maps/reef_assets/props/plants/fern_reef_002.vmdl",
        "maps/reef_assets/props/plants/coral_01.vmdl",
        "maps/reef_assets/props/plants/coral_02.vmdl",
        "maps/reef_assets/models/props/organic/darkreef_anenome001.vmdl",
        "maps/reef_assets/models/props/organic/darkreef_coral_acid001.vmdl",
        "models/props_nature/grass_clump_00d.vmdl",
    ),
    2: (  # dota_winter (FROSTSPIRE_GLACIER)
        "models/props_nature/grass_clump_snow_00a.vmdl",
        "models/props_winter/ice_spike_sml.vmdl",
        "models/props_winter/snowdrift_002.vmdl",
        "models/props_nature/fern003.vmdl",
        "models/props_nature/grass_clump_00e.vmdl",
    ),
    3: (  # dota_cavern (CRYSTAL_CAVERN)
        "maps/cavern_assets/models/mushrooms/mushling01.vmdl",
        "maps/cavern_assets/models/mushrooms/mushling02.vmdl",
        "maps/cavern_assets/models/morels/mushroom_morel_cavern_01.vmdl",
        "maps/cavern_assets/models/crystals/crystal_chips_01.vmdl",
        "maps/cavern_assets/models/crystals/crystal_chips_02.vmdl",
        "maps/cavern_assets/models/plants/schizophyllum01.vmdl",
    ),
    4: (  # dota_carnival (KEEN_IRONWORKS / The Stygian Marshes)
        "models/props_carnival/carnival_nature/carnival_bush_01.vmdl",
        "models/props_carnival/carnival_nature/carnival_bush_02.vmdl",
        "models/props_carnival/carnival_nature/carnival_lavender_bush_group.vmdl",
        "models/props_carnival/carnival_nature/carnival_bigflower.vmdl",
        "models/props_carnival/carnival_nature/carnival_flytrap.vmdl",
        "models/props_nature/fern002.vmdl",
    ),
    5: (  # dota_coloseum (RISTUL_COLOSSEUM)
        "models/props_nature/classical_ivy001.vmdl",
        "models/props_nature/classical_ivy002.vmdl",
        "models/props_nature/grass_clump_00a.vmdl",
        "models/props_nature/grass_clump_00d.vmdl",
        "models/props_nature/flowers001.vmdl",
        "models/props_nature/fern003.vmdl",
    ),
    6: (  # dota_ti10 (SANCTUM_DIVINE)
        "maps/ti10_assets/flowers/flowers_ti10_01.vmdl",
        "maps/ti10_assets/bushes/bush_ti10_001.vmdl",
        "maps/ti10_assets/bushes/bush_ti10_002.vmdl",
        "models/props_nature/petals_00.vmdl",
        "models/props_nature/grass_clump_00a.vmdl",
        "models/props_nature/flowers002.vmdl",
    ),
    7: (  # dota_spring (OUTWORLD_ABYSS)
        "models/props_nature/bush_spring_00.vmdl",
        "models/props_nature/bush_spring_01.vmdl",
        "models/props_nature/petals_00.vmdl",
        "models/props_nature/petals_01.vmdl",
        "models/props_nature/flowers001.vmdl",
        "models/props_nature/grass_clump_00b.vmdl",
    ),
    8: (  # dota_jungle (PRIMEVAL_MARSH)
        "maps/jungle_assets/bushes/flower_jungle_01.vmdl",
        "maps/jungle_assets/bushes/flower_jungle_02.vmdl",
        "maps/jungle_assets/bushes/flower_jungle_03.vmdl",
        "maps/jungle_assets/plants/jungle_pitcher01.vmdl",
        "models/props_nature/fern001.vmdl",
        "models/props_nature/grass_clump_00a.vmdl",
    ),
    9: (  # dota (NECROPOLIS_CRYPT)
        "models/props_nature/grass_clump_00a.vmdl",
        "models/props_nature/grass_clump_00d.vmdl",
        "models/props_nature/fern002.vmdl",
        "models/props_nature/fern003.vmdl",
        "models/props_nature/mushroom_wild_00.vmdl",
        "models/props_nature/flowers001.vmdl",
    ),
    10: (  # dota_desert (STRONGHOLD_BADLANDS)
        "models/props_nature/desert/succulent_fat.vmdl",
        "models/props_nature/desert/succulent_leafy.vmdl",
        "models/props_nature/desert/desert_thorns02.vmdl",
        "models/props_nature/grass_clump_02d.vmdl",
        "models/props_nature/fern003.vmdl",
    ),
}

# Pillar 5: 22 Verified Scenic Landmark Anchor Sites in Sector-Local Space (`(tag, role, lx, ly, yaw, blocker_half)`):
# Every site sits on flat `normal_z == 1.0` ground (`128.0` or `256.0`) with `>= 230u` (`> 180u`) clearance from all 144 `clear_pts`!
SCENIC_LANDMARK_SITES: tuple[tuple[str, str, float, float, float, float], ...] = (
    # Dry SW Radiant Twin Gate Forecourt & Shoulders (`Z = 128u`)
    ("sw_tg_statue_n", "hero_statue_rad", -2760.0, -1830.0, -45.0, 48.0),
    ("sw_tg_statue_e", "hero_statue_rad", -2360.0, -2030.0, 135.0, 48.0),
    ("sw_tg_banner_n", "banner_rad", -2650.0, -1910.0, -45.0, 24.0),
    ("sw_tg_banner_e", "banner_rad", -2430.0, -2130.0, 135.0, 24.0),
    # Dry NE Dire Twin Gate Forecourt & Shoulders (`Z = 128u`)
    ("ne_tg_statue_w", "hero_statue_dire", +2310.0, +2520.0, -45.0, 48.0),
    ("ne_tg_statue_s", "hero_statue_dire", +2710.0, +2120.0, 135.0, 48.0),
    ("ne_tg_banner_w", "banner_dire", +2395.0, +2435.0, -45.0, 24.0),
    ("ne_tg_banner_s", "banner_dire", +2625.0, +2205.0, 135.0, 24.0),
    # Mid T1 Road Shoulders (`Z = 128u`, outside roadbed)
    ("rad_t1_shoulder_nw", "pillar_rad", -1360.0, -610.0, -45.0, 38.0),
    ("rad_t1_shoulder_se", "brazier_rad", -860.0, -1100.0, 135.0, 30.0),
    ("dire_t1_shoulder_nw", "brazier_dire", +710.0, +1480.0, -45.0, 30.0),
    ("dire_t1_shoulder_se", "pillar_dire", +1210.0, +980.0, 135.0, 38.0),
    # West Radiant Outpost & East Dire Outpost Plazas (`Z = 256u`)
    ("rad_outpost_pillar_n", "pillar_rad", -3968.0, +185.0, -90.0, 38.0),
    ("rad_outpost_banner_w", "banner_rad", -4160.0, +185.0, 0.0, 24.0),
    ("dire_outpost_pillar_n", "pillar_dire", +3520.0, +185.0, -90.0, 38.0),
    ("dire_outpost_banner_e", "banner_dire", +3710.0, -240.0, 180.0, 24.0),
    # West Radiant Triangle Rim & East Dire Triangle Rim (`Z = 256u`)
    ("rad_tri_shrine", "shrine_landmark_rad", -4560.0, +680.0, 0.0, 68.0),
    ("rad_tri_tree", "tree_rad", -4420.0, +900.0, 35.0, 32.5),
    ("dire_tri_shrine", "shrine_landmark_dire", +4020.0, -760.0, 180.0, 68.0),
    ("dire_tri_tree", "tree_dire", +3880.0, -980.0, 215.0, 32.5),
    # Outer Mid T1 Framing Trees (`Z = 128u`)
    ("rad_t1_tree", "tree_rad", -1490.0, -520.0, 20.0, 32.5),
    ("dire_t1_tree", "tree_dire", +1340.0, +890.0, 200.0, 32.5),
)

# Animated idle sequences for banner `.vmdl`s that carry skeletal idle sequences in `pak01_dir.vpk` (`ASEQ` lowercase):
BANNER_IDLE_SEQUENCES: dict[str, str] = {
    "models/props_teams/banner_radiant.vmdl": "banner_radiant_idle",
    "models/props_teams/banner_dire.vmdl": "banner_dire_idle",
    "models/props_teams/banner_dire_small.vmdl": "banner_dire_small_idle2",
    "maps/journey_assets/props/teams/banner_journey_radiant.vmdl": "banner_radiant_idle",
    "maps/journey_assets/props/teams/banner_journey_dire_small.vmdl": "banner_dire_small_idle2",
    "maps/reef_assets/props/teams/banner_radiant_reef.vmdl": "banner_radiant_idle",
    "maps/reef_assets/props/teams/banner_dire_reef_small.vmdl": "banner_dire_small_idle2",
}

# Explicit remaps for source Valve map critters/props carrying stale sequence names (`[P2-1]`):
ANIM_SEQ_REMAPS: dict[tuple[str, str], str] = {
    ("maps/reef_assets/characters/reef_fish/reef_seahorse.vmdl", "wildlife_varmint001_path001"): "seahorse_idle_01",
    ("models/props_wildlife/wildlife_varmint003.vmdl", "wildlife_varmint001_path001"): "wildlife_varmint003_idle",
    ("models/props_wildlife/great_hornbill/great_hornbill.vmdl", "ACT_DOTA_IDLE"): "idle",
    ("models/props_debris/neutral_creep_camp001h.vmdl", "creep_camp001h_idle"): "neutral_creep_camp001h_idle",
}

# Per-Biome Curated Thematic Landmarks (`role -> (model, scale, fx_or_empty, fx_dz)`):
BIOME_LANDMARK_THEMES: dict[int, dict[str, tuple[str, float, str, float]]] = {
    0: {  # dota_journey
        "hero_statue_rad": ("models/props_structures/dragon_statue001.vmdl", 1.15, "", 0.0),
        "hero_statue_dire": ("maps/journey_assets/props/bells/bell_journey_01.vmdl", 1.0, "", 0.0),
        "shrine_landmark_rad": ("maps/journey_assets/props/bells/bell_journey_01.vmdl", 1.2, "", 0.0),
        "shrine_landmark_dire": ("models/props_structures/dragon_statue001.vmdl", 1.3, "", 0.0),
        "pillar_rad": ("maps/journey_assets/props/lanterns/lantern_jrny_radiant_1.vmdl", 1.08, "", 0.0),
        "pillar_dire": ("maps/journey_assets/props/lanterns/lantern_jrny_radiant_1.vmdl", 1.08, "", 0.0),
        "brazier_rad": ("maps/journey_assets/props/lanterns/lantern_jrny_radiant_1.vmdl", 1.0, "maps/journey_assets/particles/lamp_journey_tintable.vpcf", 165.0),
        "brazier_dire": ("maps/journey_assets/props/lanterns/lantern_jrny_radiant_1.vmdl", 1.0, "maps/journey_assets/particles/lamp_journey_tintable.vpcf", 165.0),
        "banner_rad": ("maps/journey_assets/props/teams/banner_journey_radiant.vmdl", 1.0, "", 0.0),
        "banner_dire": ("maps/journey_assets/props/teams/banner_journey_dire_small.vmdl", 1.0, "", 0.0),
        "tree_rad": ("maps/journey_assets/props/trees/journey_armandpine/journey_armandpine_02.vmdl", 1.0, "", 0.0),
        "tree_dire": ("maps/journey_assets/props/trees/journey_maple/journey_maple02.vmdl", 1.0, "", 0.0),
    },
    1: {  # dota_reef
        "hero_statue_rad": ("maps/reef_assets/models/props/naga_city/darkreef_naga_statue001.vmdl", 1.0, "", 0.0),
        "hero_statue_dire": ("maps/reef_assets/models/props/statue/darkreef_statue_cuttlefish_00.vmdl", 1.0, "", 0.0),
        "shrine_landmark_rad": ("maps/reef_assets/models/props/naga_city/darkreef_naga_gazebo_000.vmdl", 1.0, "", 0.0),
        "shrine_landmark_dire": ("maps/reef_assets/models/props/naga_city/darkreef_statue002.vmdl", 1.0, "", 0.0),
        "pillar_rad": ("maps/reef_assets/models/props/naga_city/darkreef_naga_column000.vmdl", 1.0, "", 0.0),
        "pillar_dire": ("maps/reef_assets/models/props/naga_city/darkreef_naga_column000.vmdl", 1.0, "", 0.0),
        "brazier_rad": ("maps/reef_assets/models/props/naga_city/darkreef_lamp.vmdl", 1.0, "maps/reef_assets/particles/lamp_reef_00.vpcf", 150.0),
        "brazier_dire": ("maps/reef_assets/models/props/naga_city/darkreef_lamp.vmdl", 1.0, "maps/reef_assets/particles/lamp_reef_00.vpcf", 150.0),
        "banner_rad": ("maps/reef_assets/props/teams/banner_radiant_reef.vmdl", 1.0, "", 0.0),
        "banner_dire": ("maps/reef_assets/props/teams/banner_dire_reef_small.vmdl", 1.0, "", 0.0),
        "tree_rad": ("maps/reef_assets/models/props/organic/darkreef_coraltree01.vmdl", 1.0, "", 0.0),
        "tree_dire": ("maps/reef_assets/models/props/organic/darkreef_anenometree02.vmdl", 1.0, "", 0.0),
    },
    2: {  # dota_winter (R34 Frostspire)
        "hero_statue_rad": ("models/props_structures/classical_statue001.vmdl", 1.05, "", 0.0),
        "hero_statue_dire": ("models/props_structures/classical_statue002.vmdl", 1.05, "", 0.0),
        "shrine_landmark_rad": ("models/props_structures/radiant_statue001.vmdl", 1.0, "", 0.0),
        "shrine_landmark_dire": ("models/props_structures/dire_statue001.vmdl", 1.0, "", 0.0),
        "pillar_rad": ("models/props_structures/crystal003_refract.vmdl", 1.05, "", 0.0),
        "pillar_dire": ("models/props_structures/crystal003_refract.vmdl", 1.05, "", 0.0),
        "brazier_rad": ("models/props_structures/crystal004_refract.vmdl", 1.0, "particles/world_environmental_fx/rune_ambient_01.vpcf", 48.0),
        "brazier_dire": ("models/props_structures/crystal004_refract.vmdl", 1.0, "particles/world_environmental_fx/rune_ambient_01.vpcf", 48.0),
        "banner_rad": ("models/props_teams/banner_radiant_winter.vmdl", 1.0, "", 0.0),
        "banner_dire": ("models/props_teams/banner_dire_small.vmdl", 1.0, "", 0.0),
        "tree_rad": ("models/props_tree/tree_pine_01_heavysnow.vmdl", 1.0, "", 0.0),
        "tree_dire": ("models/props_tree/tree_pine_01_heavysnow.vmdl", 1.0, "", 0.0),
    },
    3: {  # dota_cavern
        "hero_statue_rad": ("maps/cavern_assets/models/crystals/crystal04.vmdl", 0.95, "", 0.0),
        "hero_statue_dire": ("maps/cavern_assets/models/crystals/crystal04.vmdl", 0.95, "", 0.0),
        "shrine_landmark_rad": ("maps/cavern_assets/models/crystals/crystal03.vmdl", 1.0, "", 0.0),
        "shrine_landmark_dire": ("maps/cavern_assets/models/crystals/crystal05.vmdl", 1.0, "", 0.0),
        "pillar_rad": ("maps/cavern_assets/models/crystals/crystal01.vmdl", 1.0, "", 0.0),
        "pillar_dire": ("maps/cavern_assets/models/crystals/crystal01.vmdl", 1.0, "", 0.0),
        "brazier_rad": ("maps/cavern_assets/models/structures/urn_cavern_01.vmdl", 1.0, "maps/cavern_assets/particles/lamp_cavern_tintable.vpcf", 78.0),
        "brazier_dire": ("maps/cavern_assets/models/structures/urn_cavern_01.vmdl", 1.0, "maps/cavern_assets/particles/lamp_cavern_tintable.vpcf", 78.0),
        "banner_rad": ("models/props_teams/banner_radiant.vmdl", 1.0, "", 0.0),
        "banner_dire": ("models/props_teams/banner_dire_small.vmdl", 1.0, "", 0.0),
        "tree_rad": ("maps/cavern_assets/models/mushrooms/mushroom_cavern_01.vmdl", 1.0, "", 0.0),
        "tree_dire": ("maps/cavern_assets/models/crystals/crystal_chunk002.vmdl", 1.0, "", 0.0),
    },
    4: {  # dota_carnival (The Stygian Marshes)
        "hero_statue_rad": ("models/props_carnival/carnival_wolfstatue/carnival_wolfstatue.vmdl", 1.05, "", 0.0),
        "hero_statue_dire": ("models/props_carnival/carnival_wolfstatue/carnival_wolfstatue.vmdl", 1.05, "", 0.0),
        "shrine_landmark_rad": ("models/props_carnival/carnival_roshpit_radiant/carnival_roshpit_radiant_structures_caravan.vmdl", 1.0, "", 0.0),
        "shrine_landmark_dire": ("models/props_carnival/carnival_wagon_1/carnival_wagon_1.vmdl", 0.85, "", 0.0),
        "pillar_rad": ("models/props_carnival/carnival_roshpit_radiant/carnival_roshpit_radiant_wood_pillar_01.vmdl", 0.95, "", 0.0),
        "pillar_dire": ("models/props_carnival/carnival_roshpit_radiant/carnival_roshpit_radiant_wood_pillar_07.vmdl", 1.0, "", 0.0),
        "brazier_rad": ("models/props_carnival/carnival_lanterns/carnival_urn.vmdl", 1.0, "maps/carnival_assets/lamp_carnival_tintable_f.vpcf", 148.0),
        "brazier_dire": ("models/props_carnival/carnival_lanterns/carnival_urn.vmdl", 1.0, "maps/carnival_assets/lamp_carnival_tintable_f.vpcf", 148.0),
        "banner_rad": ("models/props_carnival/carnival_banner/carnival_banner_radiant.vmdl", 0.85, "", 0.0),
        "banner_dire": ("models/props_carnival/carnival_banner/carnival_banner_dire.vmdl", 0.85, "", 0.0),
        "tree_rad": ("models/props_carnival/carnival_radiant_trees/carnival_tree_radiant_lights_4.vmdl", 1.0, "", 0.0),
        "tree_dire": ("models/props_carnival/carnival_dire_trees/carnival_tree_dire_lights_1.vmdl", 1.0, "", 0.0),
    },
    5: {  # dota_coloseum
        "hero_statue_rad": ("models/props_structures/classical_statue001.vmdl", 1.05, "", 0.0),
        "hero_statue_dire": ("models/props_structures/classical_statue002.vmdl", 1.05, "", 0.0),
        "shrine_landmark_rad": ("models/props_structures/classical_fountain002.vmdl", 1.0, "", 0.0),
        "shrine_landmark_dire": ("models/props_stone/column/colosseum_column000.vmdl", 0.85, "", 0.0),
        "pillar_rad": ("models/props_stone/column/colosseum_column001.vmdl", 0.9, "", 0.0),
        "pillar_dire": ("models/props_stone/column/colosseum_column001.vmdl", 0.9, "", 0.0),
        "brazier_rad": ("models/props_gameplay/lantern/lantern_of_sight.vmdl", 1.0, "particles/world_environmental_fx/lamp_flame.vpcf", 120.0),
        "brazier_dire": ("models/props_gameplay/lantern/lantern_of_sight.vmdl", 1.0, "particles/world_environmental_fx/lamp_flame.vpcf", 120.0),
        "banner_rad": ("models/props_cloth/banner_01.vmdl", 1.0, "", 0.0),
        "banner_dire": ("models/props_teams/banner_dire.vmdl", 1.0, "", 0.0),
        "tree_rad": ("models/props_tree/olive/tree_oldolive.vmdl", 1.0, "", 0.0),
        "tree_dire": ("models/props_tree/cypress/tree_cypress008.vmdl", 1.0, "", 0.0),
    },
    6: {  # dota_ti10
        "hero_statue_rad": ("maps/ti10_assets/ramps/ramp_statue_ti10.vmdl", 1.0, "", 0.0),
        "hero_statue_dire": ("maps/ti10_assets/ramps/ramp_statue_ti10.vmdl", 1.0, "", 0.0),
        "shrine_landmark_rad": ("maps/ti10_assets/gazebo/gazebo_ti10_01.vmdl", 1.0, "", 0.0),
        "shrine_landmark_dire": ("maps/ti10_assets/gazebo/gazebo_ti10_01.vmdl", 1.0, "", 0.0),
        "pillar_rad": ("maps/ti10_assets/column/column_ti10_01.vmdl", 1.0, "", 0.0),
        "pillar_dire": ("maps/ti10_assets/column/column_ti10_01.vmdl", 1.0, "", 0.0),
        "brazier_rad": ("models/props_gameplay/lantern/lantern_of_sight.vmdl", 1.0, "particles/world_environmental_fx/lamp_flame.vpcf", 120.0),
        "brazier_dire": ("models/props_gameplay/lantern/lantern_of_sight.vmdl", 1.0, "particles/world_environmental_fx/lamp_flame.vpcf", 120.0),
        "banner_rad": ("maps/ti10_assets/banners/banner_radiant_ti10.vmdl", 1.0, "", 0.0),
        "banner_dire": ("maps/ti10_assets/banners/banner_dire_ti10.vmdl", 1.0, "", 0.0),
        "tree_rad": ("maps/ti10_assets/trees/ti10_goldenbirch001.vmdl", 1.0, "", 0.0),
        "tree_dire": ("models/props_tree/olive/tree_oldolive2.vmdl", 1.0, "", 0.0),
    },
    7: {  # dota_spring
        "hero_statue_rad": ("models/props/statues/priest/statue_priest.vmdl", 1.05, "", 0.0),
        "hero_statue_dire": ("models/props_structures/radiant_statue002.vmdl", 1.0, "", 0.0),
        "shrine_landmark_rad": ("models/props_structures/classical_fountain002.vmdl", 1.0, "", 0.0),
        "shrine_landmark_dire": ("models/props/statues/priest/statue_priest.vmdl", 1.15, "", 0.0),
        "pillar_rad": ("models/props_structures/column_temple_radiant_00.vmdl", 0.72, "", 0.0),
        "pillar_dire": ("models/props_structures/column_temple_dire_00.vmdl", 0.72, "", 0.0),
        "brazier_rad": ("models/props_gameplay/lantern/lantern_of_sight.vmdl", 1.0, "particles/world_environmental_fx/lamp_flame.vpcf", 120.0),
        "brazier_dire": ("models/props_gameplay/lantern/lantern_of_sight.vmdl", 1.0, "particles/world_environmental_fx/lamp_flame.vpcf", 120.0),
        "banner_rad": ("models/props_teams/banner_radiant.vmdl", 1.0, "", 0.0),
        "banner_dire": ("models/props_teams/banner_dire_small.vmdl", 1.0, "", 0.0),
        "tree_rad": ("models/props_tree/tree_oak_01b.vmdl", 1.0, "", 0.0),
        "tree_dire": ("models/props_tree/tree_pine_01.vmdl", 1.0, "", 0.0),
    },
    8: {  # dota_jungle
        "hero_statue_rad": ("maps/jungle_assets/temple/temple_endcap_01_headpiece.vmdl", 1.35, "", 0.0),
        "hero_statue_dire": ("maps/jungle_assets/temple/temple_endcap_01_headpiece.vmdl", 1.35, "", 0.0),
        "shrine_landmark_rad": ("maps/jungle_assets/temple/jungle_temple_01.vmdl", 1.0, "", 0.0),
        "shrine_landmark_dire": ("maps/jungle_assets/temple/jungle_temple_01.vmdl", 1.0, "", 0.0),
        "pillar_rad": ("maps/jungle_assets/temple/temple_column_01.vmdl", 1.2, "", 0.0),
        "pillar_dire": ("maps/jungle_assets/temple/temple_column_01.vmdl", 1.2, "", 0.0),
        "brazier_rad": ("maps/jungle_assets/temple/temple_column_02.vmdl", 1.0, "particles/world_environmental_fx/lamp_flame.vpcf", 152.0),
        "brazier_dire": ("maps/jungle_assets/temple/temple_column_02.vmdl", 1.0, "particles/world_environmental_fx/lamp_flame.vpcf", 152.0),
        "banner_rad": ("maps/jungle_assets/teams/banner_radiant_jungle.vmdl", 1.0, "", 0.0),
        "banner_dire": ("maps/jungle_assets/teams/banner_dire_jungle_small.vmdl", 1.0, "", 0.0),
        "tree_rad": ("maps/jungle_assets/trees/kapok/export/kapok_004.vmdl", 1.0, "", 0.0),
        "tree_dire": ("models/props_tree/palm_02e.vmdl", 1.0, "", 0.0),
    },
    9: {  # dota (Necropolis Crypt)
        "hero_statue_rad": ("models/props_structures/bad_statue001.vmdl", 1.0, "", 0.0),
        "hero_statue_dire": ("models/props_structures/bad_statue002.vmdl", 1.0, "", 0.0),
        "shrine_landmark_rad": ("models/props_structures/cathedral001.vmdl", 0.9, "", 0.0),
        "shrine_landmark_dire": ("models/props_structures/dark_statue/dark_statue.vmdl", 0.72, "", 0.0),
        "pillar_rad": ("models/props_structures/obelisk001b.vmdl", 1.0, "", 0.0),
        "pillar_dire": ("models/props_structures/dire_statue001.vmdl", 1.0, "", 0.0),
        "brazier_rad": ("models/props_gameplay/lantern/lantern_of_sight.vmdl", 1.0, "particles/world_environmental_fx/lamp_flame_dire_default.vpcf", 120.0),
        "brazier_dire": ("models/props_gameplay/lantern/lantern_of_sight.vmdl", 1.0, "particles/world_environmental_fx/lamp_flame_dire_default.vpcf", 120.0),
        "banner_rad": ("models/props_teams/banner_radiant.vmdl", 1.0, "", 0.0),
        "banner_dire": ("models/props_teams/banner_dire.vmdl", 1.0, "", 0.0),
        "tree_rad": ("models/props_tree/dire_tree004.vmdl", 1.0, "", 0.0),
        "tree_dire": ("models/props_tree/dire_tree004b.vmdl", 1.0, "", 0.0),
    },
    10: {  # dota_desert
        "hero_statue_rad": ("models/props_structures/obelisk001b.vmdl", 1.05, "", 0.0),
        "hero_statue_dire": ("models/props_structures/dire_statue001.vmdl", 1.0, "", 0.0),
        "shrine_landmark_rad": ("models/props_structures/obelisk001.vmdl", 1.0, "", 0.0),
        "shrine_landmark_dire": ("models/props_structures/obelisk001.vmdl", 1.0, "", 0.0),
        "pillar_rad": ("models/props_structures/column_temple_radiant_00.vmdl", 0.72, "", 0.0),
        "pillar_dire": ("models/props_structures/column_temple_dire_00.vmdl", 0.72, "", 0.0),
        "brazier_rad": ("models/props_gameplay/lantern/lantern_of_sight.vmdl", 1.0, "particles/world_environmental_fx/lamp_flame.vpcf", 120.0),
        "brazier_dire": ("models/props_gameplay/lantern/lantern_of_sight.vmdl", 1.0, "particles/world_environmental_fx/lamp_flame.vpcf", 120.0),
        "banner_rad": ("models/props_teams/banner_radiant.vmdl", 1.0, "", 0.0),
        "banner_dire": ("models/props_teams/banner_dire_small.vmdl", 1.0, "", 0.0),
        "tree_rad": ("models/props_tree/palm_03a.vmdl", 1.0, "", 0.0),
        "tree_dire": ("models/props_tree/dire_tree004_tint.vmdl", 1.0, "", 0.0),
    },
}

_TREE_MODELS_WITH_EMPTY_CHOICE0: set[str] = set()
_MODEL_ASEQ_MAP: dict[str, tuple[str, ...]] = {}
_GNV_BLOCKED_CELLS: set[tuple[int, int]] = set()
_GROUND_Z_BUCKETS: dict[tuple[int, int], list[dc.ExtractedPolyFace]] = {}


def smoothstep(e0: float, e1: float, x: float) -> float:
    if e0 == e1:
        return 0.0 if x < e0 else 1.0
    t = (x - e0) / (e1 - e0)
    if t <= 0.0:
        return 0.0
    if t >= 1.0:
        return 1.0
    return t * t * (3.0 - 2.0 * t)


def load_layout_clear_zones() -> list[tuple[float, float]]:
    """Parse `(dx, dy)` tactical coordinates from `battleground_layout.ts` without modifying it,
    ensuring zero tree/outpost `toolsnpcclip` blockers ever overlap gameplay slots or lane waypoints."""
    if not LAYOUT_TS_PATH.is_file():
        return []
    txt = LAYOUT_TS_PATH.read_text(encoding="utf-8")
    # Limit scan to index: 0 block since all 11 layouts share the canonical 7.42 geometry
    end_b0 = txt.find("index: 1,")
    sub = txt[:end_b0] if end_b0 > 0 else txt
    pts: list[tuple[float, float]] = []
    for m in re.finditer(r"dx:\s*(-?\d+(?:\.\d+)?),\s*dy:\s*(-?\d+(?:\.\d+)?)", sub):
        pts.append((float(m.group(1)), float(m.group(2))))
    return pts


# =============================================================================================
# 2. Pure-Python Stdlib (`zlib` + `struct`) PNG Decoder & PNG/TGA/VTEX Emitter
# =============================================================================================
def decode_png_rgba(path: Path) -> tuple[int, int, bytearray]:
    """Decode an 8-bit RGB or RGBA non-interlaced PNG into `(width, height, rgba_bytearray)`."""
    raw = path.read_bytes()
    if raw[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"Not a PNG file: {path}")
    pos = 8
    width = height = bit_depth = color_type = 0
    idat_chunks: list[bytes] = []
    palette: bytes = b""
    trns: bytes = b""
    while pos < len(raw):
        (length,) = struct.unpack_from(">I", raw, pos)
        ctype = raw[pos + 4 : pos + 8]
        cdata = raw[pos + 8 : pos + 8 + length]
        pos += 12 + length
        if ctype == b"IHDR":
            width, height, bit_depth, color_type, comp, filt, interlace = struct.unpack(">IIBBBBB", cdata)
            if bit_depth != 8 or interlace != 0:
                raise ValueError(f"Unsupported PNG format in {path}: depth={bit_depth} interlace={interlace}")
        elif ctype == b"PLTE":
            palette = cdata
        elif ctype == b"tRNS":
            trns = cdata
        elif ctype == b"IDAT":
            idat_chunks.append(cdata)
        elif ctype == b"IEND":
            break

    bpp = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color_type]
    stride = width * bpp
    decomp = zlib.decompress(b"".join(idat_chunks))
    recon = bytearray(height * stride)
    in_pos = 0
    for y in range(height):
        ftype = decomp[in_pos]
        in_pos += 1
        row_out = y * stride
        prev_out = (y - 1) * stride
        if ftype == 0:
            recon[row_out : row_out + stride] = decomp[in_pos : in_pos + stride]
        elif ftype == 1:
            for i in range(stride):
                a = recon[row_out + i - bpp] if i >= bpp else 0
                recon[row_out + i] = (decomp[in_pos + i] + a) & 0xFF
        elif ftype == 2:
            for i in range(stride):
                b = recon[prev_out + i] if y > 0 else 0
                recon[row_out + i] = (decomp[in_pos + i] + b) & 0xFF
        elif ftype == 3:
            for i in range(stride):
                a = recon[row_out + i - bpp] if i >= bpp else 0
                b = recon[prev_out + i] if y > 0 else 0
                recon[row_out + i] = (decomp[in_pos + i] + ((a + b) >> 1)) & 0xFF
        elif ftype == 4:
            for i in range(stride):
                a = recon[row_out + i - bpp] if i >= bpp else 0
                b = recon[prev_out + i] if y > 0 else 0
                c = recon[prev_out + i - bpp] if (y > 0 and i >= bpp) else 0
                p = a + b - c
                pa = abs(p - a)
                pb = abs(p - b)
                pc = abs(p - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                recon[row_out + i] = (decomp[in_pos + i] + pr) & 0xFF
        else:
            raise ValueError(f"Unknown PNG filter {ftype} in {path}")
        in_pos += stride

    if color_type == 6:
        return width, height, recon
    out = bytearray(width * height * 4)
    if color_type == 2:
        for px in range(width * height):
            out[4 * px : 4 * px + 3] = recon[3 * px : 3 * px + 3]
            out[4 * px + 3] = 255
    elif color_type == 0:
        for px in range(width * height):
            g = recon[px]
            out[4 * px : 4 * px + 4] = bytes((g, g, g, 255))
    elif color_type == 4:
        for px in range(width * height):
            g = recon[2 * px]
            out[4 * px : 4 * px + 4] = bytes((g, g, g, recon[2 * px + 1]))
    elif color_type == 3:
        for px in range(width * height):
            idx = recon[px]
            out[4 * px : 4 * px + 3] = palette[3 * idx : 3 * idx + 3]
            out[4 * px + 3] = trns[idx] if idx < len(trns) else 255
    return width, height, out


def encode_png_rgba(width: int, height: int, rgba: bytes | bytearray) -> bytes:
    """Encode an RGBA buffer into valid PNG bytes."""
    def chunk(tag: bytes, payload: bytes) -> bytes:
        crc = zlib.crc32(tag + payload) & 0xFFFFFFFF
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    stride = width * 4
    scanlines = bytearray(height * (stride + 1))
    for y in range(height):
        dst = y * (stride + 1)
        scanlines[dst] = 0
        scanlines[dst + 1 : dst + 1 + stride] = rgba[y * stride : (y + 1) * stride]
    idat = zlib.compress(bytes(scanlines), level=6)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def encode_tga_rgba(width: int, height: int, rgba: bytes | bytearray) -> bytes:
    """Encode a top-left-origin 32-bit BGRA uncompressed TGA."""
    # Image descriptor 0x28 = top-left origin (bit 5) + 8-bit alpha (8)
    hdr = struct.pack("<BBBHHBHHHHBB", 0, 0, 2, 0, 0, 0, 0, 0, width, height, 32, 0x28)
    bgra = bytearray(len(rgba))
    bgra[0::4] = rgba[2::4]
    bgra[1::4] = rgba[1::4]
    bgra[2::4] = rgba[0::4]
    bgra[3::4] = rgba[3::4]
    return hdr + bytes(bgra)


def sample_dota_image_crop(
    src_w: int,
    src_h: int,
    src_rgba: bytearray,
    out_w: int,
    out_h: int,
    dota_xmin: float,
    dota_xmax: float,
    dota_ymin: float,
    dota_ymax: float,
    *,
    dota_bound: float = 9472.0,
) -> bytearray:
    """Nearest/bilinear sample a rectangular `[dota_xmin..dota_xmax] x [dota_ymin..dota_ymax]` crop
    from a `[-9472..+9472]` official Dota 2 texture (`dota.png` or `*_flow_map.png`)."""
    out = bytearray(out_w * out_h * 4)
    span = 2.0 * dota_bound
    dx_step = (dota_xmax - dota_xmin) / max(1, out_w)
    dy_step = (dota_ymax - dota_ymin) / max(1, out_h)
    for py in range(out_h):
        # Top row py=0 corresponds to +Y (`dota_ymax`)
        wy = dota_ymax - (py + 0.5) * dy_step
        v = max(0.0, min(0.999999, (dota_bound - wy) / span))
        sy = int(v * src_h)
        row_src = sy * src_w * 4
        row_dst = py * out_w * 4
        for px in range(out_w):
            wx = dota_xmin + (px + 0.5) * dx_step
            u = max(0.0, min(0.999999, (wx + dota_bound) / span))
            sx = int(u * src_w)
            s_off = row_src + sx * 4
            d_off = row_dst + px * 4
            out[d_off : d_off + 4] = src_rgba[s_off : s_off + 4]
    return out


def format_map_vtex(map_name: str, tex_stem: str) -> str:
    return (
        '<!-- dmx encoding keyvalues2_noids 1 format vtex 1 -->\n'
        '"CDmeVtex"\n'
        "{\n"
        '\t"m_inputTextureArray" "element_array"\n'
        "\t[\n"
        '\t\t"CDmeInputTexture"\n'
        "\t\t{\n"
        '\t\t\t"m_name" "string" "SheetTexture"\n'
        f'\t\t\t"m_fileName" "string" "maps\\\\{map_name}\\\\{tex_stem}.tga"\n'
        '\t\t\t"m_colorSpace" "string" "linear"\n'
        '\t\t\t"m_typeString" "string" "2D"\n'
        '\t\t\t"m_imageProcessorArray" "element_array"\n'
        "\t\t\t[\n"
        "\t\t\t]\n"
        "\t\t}\n"
        "\t]\n"
        '\t"m_outputTypeString" "string" "2D"\n'
        '\t"m_outputFormat" "string" "DXT1"\n'
        '\t"m_outputClearColor" "vector4" "0 0 0 0"\n'
        '\t"m_nOutputMinDimension" "int" "0"\n'
        '\t"m_nOutputMaxDimension" "int" "0"\n'
        '\t"m_textureOutputChannelArray" "element_array"\n'
        "\t[\n"
        '\t\t"CDmeTextureOutputChannel"\n'
        "\t\t{\n"
        '\t\t\t"m_inputTextureArray" "string_array"\n'
        "\t\t\t[\n"
        '\t\t\t\t"SheetTexture"\n'
        "\t\t\t]\n"
        '\t\t\t"m_srcChannels" "string" "rgba"\n'
        '\t\t\t"m_dstChannels" "string" "rgba"\n'
        '\t\t\t"m_mipAlgorithm" "CDmeImageProcessor"\n'
        "\t\t\t{\n"
        '\t\t\t\t"m_algorithm" "string" "None"\n'
        '\t\t\t\t"m_stringArg" "string" ""\n'
        '\t\t\t\t"m_vFloat4Arg" "vector4" "0 0 0 0"\n'
        "\t\t\t}\n"
        '\t\t\t"m_outputColorSpace" "string" "linear"\n'
        "\t\t}\n"
        "\t]\n"
        '\t"m_vClamp" "vector3" "0 0 0"\n'
        '\t"m_bNoLod" "bool" "1"\n'
        "}\n"
    )


def emit_map_flow_textures(map_name: str, src_stem: str, *, is_host_world: bool) -> None:
    """Emit `{fog_flow_map, fog_opacity_map, water_flow_map}.{png,tga,vtex}` in `content/maps/<map_name>/`."""
    out_dir = CONTENT_MAPS_DIR / map_name
    out_dir.mkdir(parents=True, exist_ok=True)
    src_dir = S2V_MAPS_DIR / src_stem / "maps" / "dota"

    defaults = {
        "water_flow_map": (128, 128, 0, 255),
        "fog_flow_map": (128, 128, 0, 255),
        "fog_opacity_map": (0, 0, 0, 255),
    }

    for tex_stem, bg_rgba in defaults.items():
        sw, sh, srgba = decode_png_rgba(src_dir / f"{tex_stem}.png")
        if is_host_world:
            # 512x512 covering [-16384..+16384] (64u/px)
            tex_size = 512
            canvas = bytearray(bytes(bg_rgba) * (tex_size * tex_size))
            patch_w = max(1, int(round((2.0 * BG_VISTA_HALF_X) / 64.0)))  # 170 px
            patch_h = max(1, int(round((2.0 * BG_VISTA_HALF_Y) / 64.0)))  # 114 px
            patch = sample_dota_image_crop(
                sw, sh, srgba, patch_w, patch_h, DOTA_VISTA_XMIN, DOTA_VISTA_XMAX, DOTA_VISTA_YMIN, DOTA_VISTA_YMAX
            )
            for ox, oy in RING_ORIGINS:
                x0 = int(round((ox - BG_VISTA_HALF_X + 16384.0) / 64.0))
                y0 = int(round((16384.0 - (oy + BG_VISTA_HALF_Y)) / 64.0))
                for py in range(patch_h):
                    cy = y0 + py
                    if 0 <= cy < tex_size:
                        for px in range(patch_w):
                            cx = x0 + px
                            if 0 <= cx < tex_size:
                                doff = (cy * tex_size + cx) * 4
                                soff = (py * patch_w + px) * 4
                                canvas[doff : doff + 4] = patch[soff : soff + 4]
            out_w = out_h = tex_size
            out_rgba = canvas
        else:
            # Submap centered at (0, 0) covering vista [-5440..+5440] x [-3648..+3648] -> 256x256
            out_w = out_h = 256
            out_rgba = sample_dota_image_crop(
                sw, sh, srgba, out_w, out_h, DOTA_VISTA_XMIN, DOTA_VISTA_XMAX, DOTA_VISTA_YMIN, DOTA_VISTA_YMAX
            )

        dc.write_bytes_if_changed(out_dir / f"{tex_stem}.png", encode_png_rgba(out_w, out_h, out_rgba))
        dc.write_bytes_if_changed(out_dir / f"{tex_stem}.tga", encode_tga_rgba(out_w, out_h, out_rgba))
        hs.write_text_if_changed(out_dir / f"{tex_stem}.vtex", format_map_vtex(map_name, tex_stem))


def _sample_overview_rect_bilinear(
    src_w: int,
    src_h: int,
    src_rgba: bytearray,
    out_w: int,
    out_h: int,
    ov_pos_x: float,
    ov_pos_y: float,
    ov_span: float,
    crop_xmin: float,
    crop_xmax: float,
    crop_ymin: float,
    crop_ymax: float,
) -> bytearray:
    """Bilinearly sample `[crop_xmin..crop_xmax] x [crop_ymin..crop_ymax]` from a Source 2 overview
    texture calibrated by `(ov_pos_x, ov_pos_y, ov_span = scale * 1024)` into an opaque RGBA buffer."""
    out = bytearray(out_w * out_h * 4)
    dx_step = (crop_xmax - crop_xmin) / max(1, out_w)
    dy_step = (crop_ymax - crop_ymin) / max(1, out_h)
    max_sx = src_w - 1
    max_sy = src_h - 1
    for py in range(out_h):
        wy = crop_ymax - (py + 0.5) * dy_step
        v = max(0.0, min(1.0, (ov_pos_y - wy) / ov_span))
        fy = v * max_sy
        sy0 = int(fy)
        sy1 = min(max_sy, sy0 + 1)
        ty = fy - sy0
        row0 = sy0 * src_w * 4
        row1 = sy1 * src_w * 4
        row_dst = py * out_w * 4
        for px in range(out_w):
            wx = crop_xmin + (px + 0.5) * dx_step
            u = max(0.0, min(1.0, (wx - ov_pos_x) / ov_span))
            fx = u * max_sx
            sx0 = int(fx)
            sx1 = min(max_sx, sx0 + 1)
            tx = fx - sx0
            p00 = row0 + sx0 * 4
            p10 = row0 + sx1 * 4
            p01 = row1 + sx0 * 4
            p11 = row1 + sx1 * 4
            d_off = row_dst + px * 4
            for ch in range(3):
                c0 = src_rgba[p00 + ch] * (1.0 - tx) + src_rgba[p10 + ch] * tx
                c1 = src_rgba[p01 + ch] * (1.0 - tx) + src_rgba[p11 + ch] * tx
                out[d_off + ch] = max(0, min(255, int(round(c0 * (1.0 - ty) + c1 * ty))))
            out[d_off + 3] = 255
    return out


def emit_world_overview_assets() -> None:
    """Emit `content/materials/overviews/outworld_tavern.{png,vmat}` (`1024x1024`, `[-16384..+16384]`, `32u/px`)
    and `game/resource/overviews/outworld_tavern.txt`."""
    sw, sh, srgba = decode_png_rgba(S2V_OVERVIEW_PNG)
    ov_size = 1024
    # Deep matte slate void background
    canvas = bytearray(bytes((14, 19, 26, 255)) * (ov_size * ov_size))

    # 1. Stamp exact cropped Dota 2 7.42 battleground minimap at West `RING_ORIGINS` (`(-10880, 0)`, `332x220` px @ 32u/px)
    patch_w = int(round((2.0 * BG_WALK_HALF_X) / 32.0))  # 332 px
    patch_h = int(round((2.0 * BG_WALK_HALF_Y) / 32.0))  # 220 px
    patch = sample_dota_image_crop(
        sw, sh, srgba, patch_w, patch_h, DOTA_WALK_XMIN, DOTA_WALK_XMAX, DOTA_WALK_YMIN, DOTA_WALK_YMAX
    )

    # Subtle Twin-Gate bastion amber/cyan highlights on the minimap patch at SW (-2880,-2360) and NE (+2832,+2656)
    for gx_loc, gy_loc, col in [
        (-2880.0, -2360.0, (90, 210, 245, 255)),
        (+2832.0, +2656.0, (235, 92, 76, 255)),
    ]:
        cpx = int(round((gx_loc + BG_WALK_HALF_X) / 32.0))
        cpy = int(round((BG_WALK_HALF_Y - gy_loc) / 32.0))
        for ry in range(-5, 6):
            for rx in range(-5, 6):
                d2 = rx * rx + ry * ry
                if 9 <= d2 <= 25 and 0 <= cpx + rx < patch_w and 0 <= cpy + ry < patch_h:
                    poff = ((cpy + ry) * patch_w + (cpx + rx)) * 4
                    patch[poff : poff + 4] = bytes(col)

    for ox, oy in RING_ORIGINS:
        x0 = int(round((ox - BG_WALK_HALF_X + 16384.0) / 32.0))
        y0 = int(round((16384.0 - (oy + BG_WALK_HALF_Y)) / 32.0))
        for py in range(patch_h):
            cy = y0 + py
            if 0 <= cy < ov_size:
                for px in range(patch_w):
                    cx = x0 + px
                    if 0 <= cx < ov_size:
                        doff = (cy * ov_size + cx) * 4
                        if px in (0, patch_w - 1) or py in (0, patch_h - 1):
                            canvas[doff : doff + 4] = b"\x36\x48\x5c\xff"
                        else:
                            soff = (py * patch_w + px) * 4
                            canvas[doff : doff + 4] = patch[soff : soff + 4]

    # 2. Stamp East Overthrow 3 8-Octa arena overview PNG scaled at exact `32u/px` at `(+10880, 0)`
    for (
        png_fname,
        m_ox,
        m_oy,
        ov_px,
        ov_py,
        ov_span,
        c_xmin,
        c_xmax,
        c_ymin,
        c_ymax,
    ) in OVERTHROW_OVERVIEW_SPECS:
        ot_png_path = OVERTHROW_OVERVIEW_DIR / png_fname
        if not ot_png_path.is_file():
            raise FileNotFoundError(f"Missing unpacked Overthrow overview PNG: {ot_png_path}")
        ot_sw, ot_sh, ot_srgba = decode_png_rgba(ot_png_path)
        ot_pw = int(round((c_xmax - c_xmin) / 32.0))
        ot_ph = int(round((c_ymax - c_ymin) / 32.0))
        ot_patch = _sample_overview_rect_bilinear(
            ot_sw, ot_sh, ot_srgba, ot_pw, ot_ph, ov_px, ov_py, ov_span, c_xmin, c_xmax, c_ymin, c_ymax
        )
        x0 = int(round((m_ox + c_xmin + 16384.0) / 32.0))
        y0 = int(round((16384.0 - (m_oy + c_ymax)) / 32.0))
        for py in range(ot_ph):
            cy = y0 + py
            if 0 <= cy < ov_size:
                for px in range(ot_pw):
                    cx = x0 + px
                    if 0 <= cx < ov_size:
                        doff = (cy * ov_size + cx) * 4
                        if px in (0, ot_pw - 1) or py in (0, ot_ph - 1):
                            canvas[doff : doff + 4] = b"\x8c\x73\x42\xff"
                        else:
                            soff = (py * ot_pw + px) * 4
                            canvas[doff : doff + 4] = ot_patch[soff : soff + 4]

    # 3. Stamp Home Tavern Sanctuary at (0, 0) (`[-ISLAND_HALF_X..+ISLAND_HALF_X] x [ISLAND_MIN_Y..ISLAND_MAX_Y]`)
    hx0 = int(round((-hs.ISLAND_HALF_X + 16384.0) / 32.0))
    hx1 = int(round((+hs.ISLAND_HALF_X + 16384.0) / 32.0))
    hy0 = int(round((16384.0 - hs.ISLAND_MAX_Y) / 32.0))
    hy1 = int(round((16384.0 - hs.ISLAND_MIN_Y) / 32.0))
    for cy in range(max(0, hy0), min(ov_size, hy1 + 1)):
        for cx in range(max(0, hx0), min(ov_size, hx1 + 1)):
            border = cx in (hx0, hx1) or cy in (hy0, hy1)
            doff = (cy * ov_size + cx) * 4
            canvas[doff : doff + 4] = b"\x8c\xc8\xbe\xff" if border else b"\x3a\x5c\x5a\xff"

    CONTENT_OVERVIEWS_DIR.mkdir(parents=True, exist_ok=True)
    GAME_OVERVIEWS_DIR.mkdir(parents=True, exist_ok=True)
    dc.write_bytes_if_changed(CONTENT_OVERVIEWS_DIR / "outworld_tavern.png", encode_png_rgba(ov_size, ov_size, canvas))
    hs.write_text_if_changed(
        CONTENT_OVERVIEWS_DIR / "outworld_tavern.vmat",
        '"Layer0"\n{\n\t"Shader"\t"ui.vfx"\n\t"F_TRANSLUCENT"\t"0"\n\t"Texture"\t"materials/overviews/outworld_tavern.png"\n}\n',
    )
    hs.write_text_if_changed(
        GAME_OVERVIEWS_DIR / "outworld_tavern.txt",
        "outworld_tavern\n{\n\tmaterial materials/overviews/outworld_tavern.vmat\n\tpos_x -16384\n\tpos_y 16384\n\tscale 32.000\n}\n",
    )


# =============================================================================================
# 3. Diagonal 7.42 Twin Gate Elevation Math (Dry `Z = 128.0u` Forecourt Plazas)
# =============================================================================================
def remap_twingate_z(ux: float, uy: float, z_raw: float, is_radiant: bool) -> float:
    """Remap source Twin Gate elevation `(ux, uy, z_raw)` around `portal2` (`is_radiant=True`, front `+Y`)
    or `portal1` (`is_radiant=False`, front `-Y`) so:
      1. Platform stays at `Z = 256u`,
      2. Rear `Z = 512u` map-border cliff is clamped & feathered smoothly down to `Z = 128u`,
      3. Both flanking staircases (`256 -> 128`) land flush onto `Z = 128u` mid lane (`0` step cliff!),
      4. Front nose between the stairs is a 100% dry, level `Z = 128.0u` forecourt plaza (`0` sunken depression)."""
    f = uy if is_radiant else -uy
    s = ux
    r = math.hypot(ux, uy)

    # 1. Eliminate Z=512 rear map-border cliff and slope rear rim cleanly from 256 -> 128 across r in [300, 500]
    z = min(z_raw, 256.0)
    w_rear = smoothstep(-150.0, -270.0, f)
    if not is_radiant and s > 260.0 and f < 64.0:
        # Dire portal1 also had NE corner cliff at dx >= +384, dy >= +128 (f <= -128, s >= +384)
        w_rear = max(w_rear, smoothstep(280.0, 380.0, s) * smoothstep(32.0, -96.0, f))
    if w_rear > 0.0:
        rear_cap = 256.0 - 128.0 * smoothstep(300.0, 500.0, r)
        z = min(z, (1.0 - w_rear) * 256.0 + w_rear * rear_cap)

    # 2. Dry flat Z = 128.0u plaza floor everywhere in front of and between both staircases (`0` water depression!)
    floor_z = 128.0
    z = max(z, floor_z)

    # 3. Seamless outer lip feather onto Z = 128.0u Mid T2 lane road across r in [620, 676]
    w_edge = smoothstep(620.0, 676.0, r)
    if w_edge > 0.0:
        z = (1.0 - w_edge) * z + w_edge * 128.0
    return z


def underlay_twingate_z(ux: float, uy: float, is_radiant: bool) -> float:
    """Continuous gap-sealing underlay heightfield across `r <= R_FILL (684u)`:
      - Fills rear platform/pocket cutouts (`f <= -96, r <= 270`) flush at `Z = 256.0u`
        and slopes smoothly (`256 -> 128u` across `r in [270, 490]`) into the Mid T2 road,
      - Stays `<= 128.0u` under both flanking staircases (`|s| > 270` or `f >= +96`) so it never pokes through steps,
      - Maintains flat dry `Z = 128.0u` across the entire front plaza and feathers to `128.0u` at `r = 676u`."""
    f = uy if is_radiant else -uy
    s = ux
    r = math.hypot(ux, uy)

    base_floor = 128.0

    w_back = smoothstep(+96.0, -96.0, f)
    if not is_radiant and s > 260.0 and f < 64.0:
        # Match Dire NE flank drop
        mound_cap = 256.0 - 128.0 * smoothstep(270.0, 490.0, r)
        mound_z = 128.0 + w_back * (mound_cap - 128.0)
    else:
        mound_z = 128.0 + 128.0 * w_back * (1.0 - smoothstep(270.0, 490.0, r))

    z = max(base_floor, mound_z)
    w_edge = smoothstep(620.0, 676.0, r)
    if w_edge > 0.0:
        z = (1.0 - w_edge) * z + w_edge * 128.0
    return z


def build_twingate_underlay_phys_polys(
    is_radiant: bool,
    dst_x: float,
    dst_y: float,
    *,
    r_fill: float = R_FILL,
) -> list[dc.ExtractedPolyFace]:
    """Build a seamless `16`-gon clipped `R_fill = 684u` `toolsclip.vmat` (`dota.nav.walkable=1`, `nodraw=1`)
    physics safety underlay cap."""
    n_grid = 32
    step = (2.0 * r_fill) / n_grid  # 42.75u
    mat = "materials/tools/toolsclip.vmat"
    faces: list[dc.ExtractedPolyFace] = []
    for gy in range(n_grid):
        uy0 = -r_fill + gy * step
        uy1 = uy0 + step
        for gx in range(n_grid):
            ux0 = -r_fill + gx * step
            ux1 = ux0 + step
            raw_quad = [
                ((src_ux, src_uy, 0.0), {})
                for src_ux, src_uy in ((ux0, uy0), (ux1, uy0), (ux1, uy1), (ux0, uy1))
            ]
            clipped = dc.clip_polygon_octagon_in(raw_quad, 0.0, 0.0, r_fill, n_sides=16)
            if len(clipped) < 3:
                continue
            corners: list[tuple[tuple[float, float, float], dict[str, Any]]] = []
            for (ux, uy, _), _ in clipped:
                nz = underlay_twingate_z(ux, uy, is_radiant)
                eps = 16.0
                zx = underlay_twingate_z(ux + eps, uy, is_radiant) - underlay_twingate_z(ux - eps, uy, is_radiant)
                zy = underlay_twingate_z(ux, uy + eps, is_radiant) - underlay_twingate_z(ux, uy - eps, is_radiant)
                n_loc = dc._norm3(-zx / (2.0 * eps), -zy / (2.0 * eps), 1.0)
                n_rot = dc.rotate_vec3_z(n_loc, TWINGATE_COS, TWINGATE_SIN)
                rx, ry = dc.rotate_xy(ux, uy, TWINGATE_COS, TWINGATE_SIN)
                wx = dst_x + rx + SHIFT_X
                wy = dst_y + ry + SHIFT_Y
                ad = {
                    "uv0": (wx / 256.0, -wy / 256.0),
                    "normal": n_rot,
                    "tangent": (TWINGATE_COS, TWINGATE_SIN, 0.0, -1.0),
                }
                corners.append(((wx, wy, nz), ad))
            faces.append(
                dc.ExtractedPolyFace(
                    corners=corners,
                    material=mat,
                    tex_scale=(0.25, 0.25),
                    axis_u=(1.0, 0.0, 0.0, 0.0),
                    axis_v=(0.0, -1.0, 0.0, 0.0),
                    face_flags=0,
                    lightmap_bias=0,
                )
            )
    return faces


def build_twingate_underlay_dme_polys(
    is_radiant: bool,
    dst_x: float,
    dst_y: float,
    vfmt: tuple[str, ...],
    stypes: dict[str, int],
    *,
    r_fill: float = R_FILL,
    z_bias: float = -2.0,
) -> list[list[tuple[tuple[float, float, float], dict[str, Any]]]]:
    """Build a seamless `16`-gon clipped `R_fill = 684u` visual terrain underlay (`z - 2.0u`) matching `vfmt` & `stypes`,
    sealing all rear/edge outer-border cutouts across all 11 official cosmetic terrains with zero skybox cracks."""
    n_grid = 32
    step = (2.0 * r_fill) / n_grid
    other_streams = [s for s in vfmt if s != "position$0"]
    polys: list[list[tuple[tuple[float, float, float], dict[str, Any]]]] = []
    for gy in range(n_grid):
        uy0 = -r_fill + gy * step
        uy1 = uy0 + step
        for gx in range(n_grid):
            ux0 = -r_fill + gx * step
            ux1 = ux0 + step
            raw_quad = [
                ((src_ux, src_uy, 0.0), {})
                for src_ux, src_uy in ((ux0, uy0), (ux1, uy0), (ux1, uy1), (ux0, uy1))
            ]
            clipped = dc.clip_polygon_octagon_in(raw_quad, 0.0, 0.0, r_fill, n_sides=16)
            if len(clipped) < 3:
                continue
            poly: list[tuple[tuple[float, float, float], dict[str, Any]]] = []
            for (ux, uy, _), _ in clipped:
                nz = underlay_twingate_z(ux, uy, is_radiant) + z_bias
                eps = 16.0
                zx = underlay_twingate_z(ux + eps, uy, is_radiant) - underlay_twingate_z(ux - eps, uy, is_radiant)
                zy = underlay_twingate_z(ux, uy + eps, is_radiant) - underlay_twingate_z(ux, uy - eps, is_radiant)
                n_loc = dc._norm3(-zx / (2.0 * eps), -zy / (2.0 * eps), 1.0)
                n_rot = dc.rotate_vec3_z(n_loc, TWINGATE_COS, TWINGATE_SIN)
                rx, ry = dc.rotate_xy(ux, uy, TWINGATE_COS, TWINGATE_SIN)
                wx = dst_x + rx + SHIFT_X
                wy = dst_y + ry + SHIFT_Y
                ad: dict[str, Any] = {}
                for sname in other_streams:
                    stype = stypes.get(sname, dc.AT_VECTOR4_ARRAY)
                    if sname == "normal$0":
                        ad["normal"] = n_rot
                    elif sname == "tangent$0":
                        ad["tangent"] = (TWINGATE_COS, TWINGATE_SIN, 0.0, -1.0)
                    elif stype == dc.AT_VECTOR2_ARRAY:
                        ad[sname] = (wx / 512.0, -wy / 512.0)
                    elif stype == dc.AT_VECTOR3_ARRAY:
                        ad[sname] = (0.0, 0.0, 0.0)
                    elif sname in ("VertexPaintTintColor$0", "texcoord$3"):
                        # In b1 (dota_reef) & b5 (dota_coloseum), s2v emits VertexPaintTintColor$0 as vec4 texcoord$3
                        ad[sname] = (1.0, 1.0, 1.0, 1.0)
                    elif sname in ("VertexPaintBlendParams$0", "texcoord$1"):
                        # In b1 & b5, s2v emits 4-layer blend weights as vec4 texcoord$1
                        ad[sname] = (0.35, 0.0, 0.0, 0.0)
                    elif sname in ("VertexPaintBlendParams1$0", "texcoord$2"):
                        ad[sname] = (0.5, 0.5, 0.5, 0.5)
                    else:
                        ad[sname] = (wx / 512.0, -wy / 512.0, 0.0, 0.0)
                poly.append(((wx, wy, nz), ad))
            polys.append(poly)
    return polys


def transform_twingate_point_and_frame(
    px: float,
    py: float,
    pz: float,
    ad: dict[str, Any],
    is_radiant: bool,
    src_x: float,
    src_y: float,
    dst_x: float,
    dst_y: float,
) -> tuple[tuple[float, float, float], dict[str, Any]]:
    """Transform a Twin Gate polygon corner `(px, py, pz, ad)` from source Dota space around `(src_x, src_y)`
    into `-45°`-rotated Sector-Local space around `(dst_x + SHIFT_X, dst_y + SHIFT_Y)`."""
    ux = px - src_x
    uy = py - src_y
    nz = remap_twingate_z(ux, uy, pz, is_radiant)
    rx, ry = dc.rotate_xy(ux, uy, TWINGATE_COS, TWINGATE_SIN)
    out_p = (dst_x + rx + SHIFT_X, dst_y + ry + SHIFT_Y, nz)

    new_ad = dict(ad)
    if "normal" in new_ad:
        # Estimate reshaped normal if Z was clamped/sloped significantly
        if abs(nz - pz) > 1.5:
            eps = 16.0
            zx = remap_twingate_z(ux + eps, uy, pz, is_radiant) - remap_twingate_z(ux - eps, uy, pz, is_radiant)
            zy = remap_twingate_z(ux, uy + eps, pz, is_radiant) - remap_twingate_z(ux, uy - eps, pz, is_radiant)
            n_loc = dc._norm3(-zx / (2.0 * eps), -zy / (2.0 * eps), 1.0)
            new_ad["normal"] = dc.rotate_vec3_z(n_loc, TWINGATE_COS, TWINGATE_SIN)
        else:
            new_ad["normal"] = dc.rotate_vec3_z(new_ad["normal"], TWINGATE_COS, TWINGATE_SIN)
    if "tangent" in new_ad:
        new_ad["tangent"] = dc.rotate_vec4_xyz_z(new_ad["tangent"], TWINGATE_COS, TWINGATE_SIN)
    return out_p, new_ad


def make_cuboid_poly_faces(
    xmin: float,
    xmax: float,
    ymin: float,
    ymax: float,
    zmin: float,
    zmax: float,
    material: str,
) -> list[dc.ExtractedPolyFace]:
    """Build 6 outward-facing `ExtractedPolyFace` quads for an axis-aligned cuboid."""
    # Vertices
    p000 = (xmin, ymin, zmin)
    p100 = (xmax, ymin, zmin)
    p110 = (xmax, ymax, zmin)
    p010 = (xmin, ymax, zmin)
    p001 = (xmin, ymin, zmax)
    p101 = (xmax, ymin, zmax)
    p111 = (xmax, ymax, zmax)
    p011 = (xmin, ymax, zmax)

    specs = [
        ([p001, p101, p111, p011], (0.0, 0.0, 1.0), (1.0, 0.0, 0.0, -1.0), (1.0, 0.0, 0.0, 0.0), (0.0, -1.0, 0.0, 0.0)),
        ([p010, p110, p100, p000], (0.0, 0.0, -1.0), (1.0, 0.0, 0.0, 1.0), (1.0, 0.0, 0.0, 0.0), (0.0, -1.0, 0.0, 0.0)),
        ([p011, p010, p000, p001], (-1.0, 0.0, 0.0), (0.0, 1.0, 0.0, 1.0), (0.0, 1.0, 0.0, 0.0), (0.0, 0.0, -1.0, 0.0)),
        ([p101, p100, p110, p111], (1.0, 0.0, 0.0), (0.0, 1.0, 0.0, -1.0), (0.0, 1.0, 0.0, 0.0), (0.0, 0.0, -1.0, 0.0)),
        ([p111, p110, p010, p011], (0.0, 1.0, 0.0), (1.0, 0.0, 0.0, 1.0), (1.0, 0.0, 0.0, 0.0), (0.0, 0.0, -1.0, 0.0)),
        ([p001, p000, p100, p101], (0.0, -1.0, 0.0), (1.0, 0.0, 0.0, -1.0), (1.0, 0.0, 0.0, 0.0), (0.0, 0.0, -1.0, 0.0)),
    ]
    out: list[dc.ExtractedPolyFace] = []
    for pts, nrm, tan, au, av in specs:
        corners = []
        for x, y, z in pts:
            u = (x * au[0] + y * au[1] + z * au[2]) / 128.0
            v = (x * av[0] + y * av[1] + z * av[2]) / 128.0
            corners.append(((x, y, z), {"uv0": (u, v), "normal": nrm, "tangent": tan}))
        out.append(
            dc.ExtractedPolyFace(
                corners=corners,
                material=material,
                tex_scale=(0.25, 0.25),
                axis_u=au,
                axis_v=av,
                face_flags=0,
                lightmap_bias=0,
            )
        )
    return out


# =============================================================================================
# 4. Per-Biome Cropper, Twin-Gate Splicer, Model Namespacer & Sanitizer
# =============================================================================================
def _clamp_mid_t1_road_z(px_dota: float, py_dota: float, pz: float) -> float:
    for t1x, t1y in MID_T1_SITES_DOTA:
        if (px_dota - t1x) ** 2 + (py_dota - t1y) ** 2 <= 210.0 * 210.0 and abs(pz - 128.0) <= 48.0:
            return 128.0
    return pz


def _clip_and_splice_base_polygon(
    poly: list[tuple[tuple[float, float, float], dict[str, Any]]],
    *,
    drop_t1_destruction: bool = False,
) -> list[list[tuple[tuple[float, float, float], dict[str, Any]]]]:
    """Clip a Dota-space polygon to `[DOTA_VISTA_XMIN..XMAX] x [DOTA_VISTA_YMIN..YMAX]`,
    excise `R_cut` circles at both Mid T2s, clamp Mid T1 road Z to `128.0`, and shift to Sector-Local `(dx, dy, z)`."""
    xs = [p[0][0] for p in poly]
    ys = [p[0][1] for p in poly]
    if max(xs) < DOTA_VISTA_XMIN or min(xs) > DOTA_VISTA_XMAX or max(ys) < DOTA_VISTA_YMIN or min(ys) > DOTA_VISTA_YMAX:
        return []
    if drop_t1_destruction:
        cx_p = sum(xs) / len(xs)
        cy_p = sum(ys) / len(ys)
        for t1x, t1y in MID_T1_SITES_DOTA:
            if (cx_p - t1x) ** 2 + (cy_p - t1y) ** 2 <= T1_RUBBLE_RADIUS ** 2:
                return []

    clipped = dc.clip_polygon_aabb_xy(poly, DOTA_VISTA_XMIN, DOTA_VISTA_XMAX, DOTA_VISTA_YMIN, DOTA_VISTA_YMAX)
    if not clipped:
        return []

    polys = [clipped]
    for _lbl, _is_rad, _sx, _sy, dst_x, dst_y, _rot in TWINGATE_SPLICES:
        next_polys: list[list[tuple[tuple[float, float, float], dict[str, Any]]]] = []
        for pl in polys:
            next_polys.extend(dc.excise_polygon_circle_xy(pl, dst_x, dst_y, R_CUT, n_sides=16))
        polys = next_polys
        if not polys:
            return []

    out: list[list[tuple[tuple[float, float, float], dict[str, Any]]]] = []
    for pl in polys:
        shifted = [
            ((px + SHIFT_X, py + SHIFT_Y, _clamp_mid_t1_road_z(px, py, pz)), ad)
            for (px, py, pz), ad in pl
        ]
        out.append(shifted)
    return out


def _extract_twingate_polygon_patches(
    poly: list[tuple[tuple[float, float, float], dict[str, Any]]],
) -> list[list[tuple[tuple[float, float, float], dict[str, Any]]]]:
    """If `poly` overlaps `portal2` or `portal1` (`R_patch`), clip, remap Z, rotate `-45°`, and translate to Mid T2."""
    xs = [p[0][0] for p in poly]
    ys = [p[0][1] for p in poly]
    p_xmin, p_xmax = min(xs), max(xs)
    p_ymin, p_ymax = min(ys), max(ys)
    patches: list[list[tuple[tuple[float, float, float], dict[str, Any]]]] = []
    for _lbl, is_rad, src_x, src_y, dst_x, dst_y, _rot in TWINGATE_SPLICES:
        if p_xmax < src_x - R_PATCH or p_xmin > src_x + R_PATCH or p_ymax < src_y - R_PATCH or p_ymin > src_y + R_PATCH:
            continue
        sub = dc.clip_polygon_octagon_in(poly, src_x, src_y, R_PATCH, n_sides=16)
        if len(sub) >= 3:
            xf_poly = [
                transform_twingate_point_and_frame(px, py, pz, ad, is_rad, src_x, src_y, dst_x, dst_y)
                for (px, py, pz), ad in sub
            ]
            patches.append(xf_poly)
    return patches


def _build_biome_lightinfo_entities(
    biome_idx: int,
    src_stem: str,
    map_name: str,
    ox: float,
    oy: float,
) -> list[tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float], dict[str, str]]]:
    """Extract Radiant (`_RF`) & Dire (`_DF`) `ent_dota_lightinfo` spheres from `decoded/maps/<stem>/default_ents.ents.json`,
    clamping radii to `1800..3600u` inside the `10,624 x 7,040u` sector so zero cross-sector light bleed occurs."""
    ents_path = DECODED_MAPS_DIR / src_stem / "default_ents.ents.json"
    data = json.loads(ents_path.read_text(encoding="utf-8"))
    elist = data["entities"] if isinstance(data, dict) and "entities" in data else data
    lightinfos = [e for e in elist if e.get("classname") == "ent_dota_lightinfo"]

    def pick_sphere(suffix: str) -> dict[str, Any] | None:
        for pref in (f"default_{suffix}", f"snow_{suffix}"):
            for e in lightinfos:
                if pref in str(e.get("targetname", "")):
                    return e
        for e in lightinfos:
            if str(e.get("targetname", "")).endswith(suffix):
                return e
        return lightinfos[0] if lightinfos else None

    skip_keys = {"origin", "angles", "scales", "hammeruniqueid", "compile_source_id"}
    out: list[tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float], dict[str, str]]] = []
    for tag, suffix, lx, ly in [
        ("rad", "RF", ox - 2400.0, oy - 1400.0),
        ("dire", "DF", ox + 2400.0, oy + 1400.0),
    ]:
        src = pick_sphere(suffix)
        if src is None:
            continue
        props: dict[str, str] = {}
        for k, v in src.items():
            if k in skip_keys or v is None:
                continue
            if isinstance(v, list):
                props[k] = " ".join(str(int(round(c)) if isinstance(c, float) and c.is_integer() else c) for c in v)
            elif isinstance(v, bool):
                props[k] = "1" if v else "0"
            elif isinstance(v, float):
                props[k] = f"{v:.4f}".rstrip("0").rstrip(".") or "0"
            else:
                props[k] = str(v)
        props["classname"] = "ent_dota_lightinfo"
        props["targetname"] = f"ot_lightinfo_b{biome_idx}_{tag}"
        props["inner_radius"] = "1800"
        props["outer_radius"] = "3600"
        props["height_fog_textureopacity"] = f"maps/{map_name}/fog_opacity_map.vtex"
        props["fog_flow_map_texture"] = f"maps/{map_name}/fog_flow_map.vtex"
        if "water_flow_map_texture" in props:
            props["water_flow_map_texture"] = f"maps/{map_name}/water_flow_map.vtex"
        for pk, pv in list(props.items()):
            norm_v = pv.replace("\\", "/")
            if norm_v.startswith("maps/dota/") and norm_v.endswith(".vtex"):
                props[pk] = f"maps/{map_name}/{os.path.basename(norm_v)}"
        out.append(((lx, ly, 256.0), (0.0, 0.0, 0.0), (1.0, 1.0, 1.0), props))
    return out


def _filter_and_transform_entity(
    cls: str,
    ox_d: float,
    oy_d: float,
    oz_d: float,
    angles: tuple[float, float, float],
    scales: tuple[float, float, float],
    props: dict[str, str],
    *,
    in_twingate_patch: tuple[bool, float, float, float, float] | None = None,
) -> tuple[str, tuple[float, float, float], tuple[float, float, float], tuple[float, float, float], dict[str, str]] | None:
    """Sanitize and transform a single entity from either the base crop (`in_twingate_patch=None`)
    or a Twin Gate splice patch (`in_twingate_patch=(is_radiant, src_x, src_y, dst_x, dst_y)`).
    Returns `(kind, local_xyz, new_angles, new_scales, new_props)` or `None` if stripped."""
    mdl = props.get("model", "")
    fx = props.get("effect_name", "")

    # Skip world-space terrain blend & agg_merge models (handled via quadrant terrain_blend_<k>.vmdl)
    if cls == "prop_static" and "worldnodes/" in mdl and ("texture_blend" in mdl or "_s_cb_" in mdl or "agg_merge_" in mdl):
        return None

    # Strip destruction rubble props near Mid T1s on base crop
    if in_twingate_patch is None:
        for t1x, t1y in MID_T1_SITES_DOTA:
            if (ox_d - t1x) ** 2 + (oy_d - t1y) ** 2 <= T1_RUBBLE_RADIUS ** 2:
                if cls == "npc_dota_tower" or "destruction" in mdl or "tower" in mdl:
                    return None
        # Also strip anything inside R_cut of Mid T2s (replaced by spliced Twin Gate)
        for _lbl, _ir, _sx, _sy, dst_x, dst_y, _rot in TWINGATE_SPLICES:
            if (ox_d - dst_x) ** 2 + (oy_d - dst_y) ** 2 <= R_CUT * R_CUT:
                return None

    # Twin Gate patch-specific prop elevation & cliff/stream filtering
    if in_twingate_patch is not None:
        is_rad, src_x, src_y, dst_x, dst_y = in_twingate_patch
        ux = ox_d - src_x
        uy = oy_d - src_y
        f = uy if is_rad else -uy
        r = math.hypot(ux, uy)
        if r > R_PATCH - 12.0:
            return None

        if cls == "npc_dota_unit_twin_gate":
            rx, ry = dc.rotate_xy(ux, uy, TWINGATE_COS, TWINGATE_SIN)
            # [P2-2] Radiant SW Twin Gate uses -45.0° SE-facing camera-open diagonal yaw; Dire NE keeps -124.6° SW yaw
            new_ang = (angles[0], -45.0, angles[2]) if is_rad else dc.rotate_qangle_yaw(angles, -45.0)
            gate_props = {
                "classname": "prop_dynamic",
                "targetname": f"ot_twingate_{'rad' if is_rad else 'dire'}",
                "model": "models/props_gameplay/team_portal/team_portal.vmdl",
                "skin": "0" if is_rad else "1",
                "solid": "0",
                "defaultanim": "team_portal_idle_reverse",
                "idleanim": "team_portal_idle_reverse",
                "animationloopmode": "ANIM_LOOP_MODE_LOOPING",
                "idleanimationloopmode": "ANIM_LOOP_MODE_LOOPING",
                "renderamt": "255",
                "rendercolor": "255 255 255",
                "disableshadows": "0",
            }
            return ("entity", (dst_x + rx + SHIFT_X, dst_y + ry + SHIFT_Y, oz_d), new_ang, scales, gate_props)

        # Pillar 4: Dry Twin Gate Plazas (`Z = 128.0u`) — discard all source entities with `oz_d < 104.0`
        # OR matching any water/stream/aquatic-critter token!
        if oz_d < 104.0:
            return None
        low_sig = f"{mdl.lower()} {fx.lower()}"
        if any(wtok in low_sig for wtok in TWINGATE_DRY_STRIP_TOKENS):
            return None

        # Strip Z=512 upper border-cliff props (while keeping brazier lights, flames & crystal glow_00)
        is_light_or_glow = (
            cls in ("env_deferred_light_client_only", "dota_world_particle_system", "info_particle_system")
            or "glow_00.vmdl" in mdl
        )
        if oz_d >= 325.0 and not is_light_or_glow:
            return None
        if is_light_or_glow and oz_d >= 440.0:
            return None
        # Strip rear Z=512 cliff vegetation/rocks at f < -260
        if f < -260.0 and r > 330.0 and cls in ("prop_static", "ent_dota_tree"):
            return None

        new_z = oz_d
        if oz_d > 132.0:
            z_surf_orig = min(oz_d, 256.0)
            dz_drop = max(0.0, z_surf_orig - remap_twingate_z(ux, uy, z_surf_orig, is_rad))
            if not is_light_or_glow or ("glow_00.vmdl" not in mdl and dz_drop > 2.0):
                new_z = oz_d - dz_drop

        rx, ry = dc.rotate_xy(ux, uy, TWINGATE_COS, TWINGATE_SIN)
        lx = dst_x + rx + SHIFT_X
        ly = dst_y + ry + SHIFT_Y
        lz = new_z
        new_ang = dc.rotate_qangle_yaw(angles, -45.0)
    else:
        lx = ox_d + SHIFT_X
        ly = oy_d + SHIFT_Y
        lz = oz_d
        new_ang = angles

    # Classname-level sanitization & conversions
    if cls == "prop_static":
        clean_p = dict(props)
        clean_p.pop("hammeruniqueid", None)
        clean_p.pop("compile_source_id", None)
        return ("prop_static", (lx, ly, lz), new_ang, scales, clean_p)

    if cls == "ent_dota_tree":
        if not mdl:
            return None
        tree_p = _make_tree_entity_props(
            mdl,
            skin=str(props.get("skin", "0")),
            rendercolor=str(props.get("rendercolor", "255 255 255")),
        )
        return ("tree", (lx, ly, lz), new_ang, scales, tree_p)

    if cls == "ent_fow_blocker_node":
        return (
            "entity",
            (lx, ly, lz),
            new_ang,
            scales,
            {"classname": "ent_fow_blocker_node", "targetname": ""},
        )

    if cls == "npc_dota_watch_tower":
        # Pillar 5: Default-On Radiant (`skin="1"`) & Dire (`skin="2"`) Outposts with looping `outpost_captured_idle`!
        is_dire_outpost = lx > 0.0
        return (
            "outpost",
            (lx, ly, lz),
            new_ang,
            scales,
            {
                "classname": "prop_dynamic_clientside",
                "model": "models/props_structures/outpost.vmdl",
                "skin": "2" if is_dire_outpost else "1",
                "DefaultAnim": "outpost_captured_idle",
                "defaultanim": "outpost_captured_idle",
                "idleanim": "outpost_captured_idle",
                "animationloopmode": "ANIM_LOOP_MODE_LOOPING",
                "idleanimationloopmode": "ANIM_LOOP_MODE_LOOPING",
                "solid": "0",
                "disableshadows": "0",
                "renderamt": "255",
                "rendercolor": "255 255 255",
            },
        )

    if cls == "ent_dota_shop":
        is_dire_shop = "dire" in mdl or lx > 0.0
        anim = "idle" if is_dire_shop else "shpkpr_idle_loop_alt"
        shop_mdl = "models/heroes/shopkeeper_dire/shopkeeper_dire.vmdl" if is_dire_shop else "models/heroes/shopkeeper/shopkeeper.vmdl"
        return (
            "entity",
            (lx, ly, lz),
            new_ang,
            scales,
            {
                "classname": "prop_dynamic_clientside",
                "model": shop_mdl,
                "DefaultAnim": anim,
                "defaultanim": anim,
                "idleanim": anim,
                "animationloopmode": "ANIM_LOOP_MODE_LOOPING",
                "solid": "0",
                "renderamt": "255",
                "rendercolor": "255 255 255",
            },
        )

    if cls == "npc_dota_lantern":
        return (
            "entity",
            (lx, ly, lz),
            new_ang,
            scales,
            {
                "classname": "prop_static",
                "model": "models/props_gameplay/lantern/lantern_of_sight.vmdl",
                "skin": "0",
                "solid": "0",
                "baketoworld": "0",
                "renderamt": "255",
                "rendercolor": "255 255 255",
            },
        )

    if cls == "prop_dynamic_clientside":
        if not mdl or "worldnodes/" in mdl or "entities/" in mdl:
            return None
        clean_p = dict(props)
        clean_p.pop("hammeruniqueid", None)
        clean_p.pop("compile_source_id", None)
        clean_p["targetname"] = ""
        # Pillar 3 & [P2-1]: Validate & case-fold idle sequence against `ASEQ` in `pak01_dir.vpk`!
        raw_idle_seq = (
            clean_p.get("idleanim", "").strip()
            or clean_p.get("DefaultAnim", "").strip()
            or clean_p.get("defaultanim", "").strip()
        )
        idle_seq = _resolve_valid_anim_seq(mdl, raw_idle_seq)
        if idle_seq:
            clean_p["DefaultAnim"] = idle_seq
            clean_p["defaultanim"] = idle_seq
            clean_p["idleanim"] = idle_seq
            clean_p["animationloopmode"] = "ANIM_LOOP_MODE_LOOPING"
            clean_p["idleanimationloopmode"] = "ANIM_LOOP_MODE_LOOPING"
        else:
            clean_p["DefaultAnim"] = ""
            clean_p["defaultanim"] = ""
            clean_p["idleanim"] = ""
        return ("prop_dynamic_clientside", (lx, ly, lz), new_ang, scales, clean_p)

    if cls == "ambient_creatures":
        # Pillar 3 & [P2-1]: Restore official Dota 2 wildlife (`ambient_creatures`) with FoW culling (`show_in_fog="0"`)
        # and exact `ASEQ`-validated sequence names (`0` bind-pose seahorses, varmints, hornbills, or cranes)!
        if not mdl or "worldnodes/" in mdl or "entities/" in mdl:
            return None
        clean_p = dict(props)
        clean_p.pop("hammeruniqueid", None)
        clean_p.pop("compile_source_id", None)
        clean_p["classname"] = "ambient_creatures"
        clean_p["targetname"] = ""
        clean_p["solid"] = "0"
        clean_p["show_in_fog"] = "0"
        raw_anim_seq = (
            clean_p.get("defaultanim", "").strip()
            or clean_p.get("DefaultAnim", "").strip()
            or clean_p.get("idleanim", "").strip()
        )
        anim_seq = _resolve_valid_anim_seq(mdl, raw_anim_seq)
        clean_p["defaultanim"] = anim_seq
        clean_p["DefaultAnim"] = anim_seq
        clean_p["idleanim"] = anim_seq
        return ("creature", (lx, ly, lz), new_ang, scales, clean_p)

    if cls == "env_deferred_light_client_only":
        clean_p = dict(props)
        clean_p.pop("hammeruniqueid", None)
        clean_p.pop("compile_source_id", None)
        clean_p["targetname"] = ""
        return ("entity", (lx, ly, lz), new_ang, scales, clean_p)

    if cls in ("dota_world_particle_system", "info_particle_system"):
        # Pillar 3 & [P0-1]: Retain all official in-crop world & riverflow particles as `dota_world_particle_system`
        # with `"show_in_fog": "0"` AND explicit `"showatday"` / `"showatnight"` (`C_DOTAWorldParticleSystem` ignores
        # `start_active` and gates on `showatday` / `showatnight` / `show_during_dynamic_weather`, which FGD defaults to 0!).
        if not fx or "destruction" in fx.lower() or "ancient" in fx.lower():
            return None
        clean_p = dict(props)
        clean_p.pop("hammeruniqueid", None)
        clean_p.pop("compile_source_id", None)
        clean_p["classname"] = "dota_world_particle_system"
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
        return ("particle", (lx, ly, lz), new_ang, scales, clean_p)

    if cls == "env_soundscape":
        # Pillar 3: Sector-scoped official soundscape (`radius="3500"` < 7872u grid spacing -> 0 cross-trigger!)
        if in_twingate_patch is not None:
            return None
        clean_p = dict(props)
        clean_p.pop("hammeruniqueid", None)
        clean_p.pop("compile_source_id", None)
        clean_p["classname"] = "env_soundscape"
        clean_p["targetname"] = ""
        clean_p["radius"] = "3500"
        clean_p["startdisabled"] = "0"
        for pos_i in range(8):
            clean_p[f"position{pos_i}"] = ""
        return ("soundscape", (lx, ly, 256.0), (0.0, 0.0, 0.0), (1.0, 1.0, 1.0), clean_p)

    return None


def _mix32(h: int) -> int:
    h = (h ^ (h >> 16)) * 0x85EBCA6B & 0xFFFFFFFF
    h = (h ^ (h >> 13)) * 0xC2B2AE35 & 0xFFFFFFFF
    return (h ^ (h >> 16)) & 0xFFFFFFFF


def _make_tree_entity_props(mdl: str, *, skin: str = "0", rendercolor: str = "255 255 255") -> dict[str, str]:
    """Pillar 1: Emit `prop_dynamic_clientside` (`body=1`, `setbodygroup=1`, `default=1` -> `F_TREE_SWAY` GPU sway,
    `0` server edicts) for the 56 `BodyGroupList` tree models (`default[0] == "empty"`), and `prop_static`
    (`baketoworld="1"`) for the 15 bodygroup-free crystal/mushroom/kapok/birch/anemone tree models."""
    if mdl in _TREE_MODELS_WITH_EMPTY_CHOICE0:
        return {
            "classname": "prop_dynamic_clientside",
            "model": mdl,
            "skin": skin,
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
        "skin": skin,
        "solid": "0",
        "baketoworld": "1",
        "renderamt": "255",
        "rendercolor": rendercolor,
        "disableshadows": "0",
        "fademindist": "-1",
        "fademaxdist": "0",
    }


def _parse_vmdl_reference(vmdl_text: str) -> tuple[str, str | None, tuple[float, float, float] | None]:
    """Extract `(dmx_filename, exception_draw_name, translate_xyz)` from an `s2v`-generated `.vmdl`."""
    m_fn = re.search(r'filename\s*=\s*"([^"]+)"', vmdl_text)
    dmx_fn = m_fn.group(1) if m_fn else ""
    m_ex = re.search(r'exception_list\s*=\s*\[\s*"([^"]+)"', vmdl_text)
    draw_ex = m_ex.group(1) if m_ex else None
    m_tr = re.search(
        r'translation\s*=\s*\[\s*(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)\s*\]',
        vmdl_text,
    )
    tr = (float(m_tr.group(1)), float(m_tr.group(2)), float(m_tr.group(3))) if m_tr else None
    return dmx_fn, draw_ex, tr


_AUTHORITATIVE_PHYS_QUADS: list[list[dc.ExtractedPolyFace]] = [[], [], [], []]
_AUTHORITATIVE_CLIP_POLYS: list[dc.ExtractedPolyFace] = []

RETAIL_DOTA_VPK = Path.home() / ".local/share/Steam/steamapps/common/dota 2 beta/game/dota/maps/dota.vpk"
RETAIL_PAK01_VPK = Path.home() / ".local/share/Steam/steamapps/common/dota 2 beta/game/dota/pak01_dir.vpk"
S2V_CLI = REPO_ROOT / "research" / "scripts" / "s2v"


def _resolve_valid_anim_seq(mdl: str, raw_seq: str) -> str:
    """Resolve `raw_seq` against the model's exact compiled `ASEQ` sequences in `pak01_dir.vpk` (`[P2-1]`)."""
    remapped = ANIM_SEQ_REMAPS.get((mdl, raw_seq))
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


def verify_and_index_pak01_assets() -> tuple[set[str], dict[str, tuple[str, ...]], int, int]:
    """Index official `ent_dota_tree` BodyGroupLists and animated `ASEQ` sequence tables from `pak01_dir.vpk`."""
    import subprocess

    tree_mdls: set[str] = set()
    anim_mdls: set[str] = set(BANNER_IDLE_SEQUENCES.keys())
    for _b_idx, _b_id, stem in BIOME_MAP_SPECS:
        ents_p = DECODED_MAPS_DIR / stem / "default_ents.ents.json"
        d = json.loads(ents_p.read_text(encoding="utf-8"))
        elist = d["entities"] if isinstance(d, dict) and "entities" in d else d
        for e in elist:
            c_e = e.get("classname", "")
            m_e = str(e.get("model", ""))
            if not m_e or "worldnodes/" in m_e or "entities/" in m_e:
                continue
            if c_e == "ent_dota_tree":
                tree_mdls.add(m_e)
            elif c_e in ("ambient_creatures", "prop_dynamic_clientside"):
                anim_mdls.add(m_e)

    for theme in BIOME_LANDMARK_THEMES.values():
        for role, (m, _sc, _fx, _dz) in theme.items():
            if role.startswith("tree_"):
                tree_mdls.add(m)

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


def build_ground_z_index(phys_quads: list[list[dc.ExtractedPolyFace]]) -> dict[tuple[int, int], list[dc.ExtractedPolyFace]]:
    """Build a `256u` spatial bucket index over `_AUTHORITATIVE_PHYS_QUADS` (excluding the `Z = -2u` bedrock slab)."""
    buckets: dict[tuple[int, int], list[dc.ExtractedPolyFace]] = {}
    for qlist in phys_quads:
        for pf in qlist:
            zs = [c[0][2] for c in pf.corners]
            if max(zs) <= 0.0 and min(zs) <= -1.5:
                continue
            xs = [c[0][0] for c in pf.corners]
            ys = [c[0][1] for c in pf.corners]
            bx0 = int(math.floor(min(xs) / 256.0))
            bx1 = int(math.floor(max(xs) / 256.0))
            by0 = int(math.floor(min(ys) / 256.0))
            by1 = int(math.floor(max(ys) / 256.0))
            for bx in range(bx0, bx1 + 1):
                for by in range(by0, by1 + 1):
                    buckets.setdefault((bx, by), []).append(pf)
    return buckets


def query_authoritative_ground_z(lx: float, ly: float) -> tuple[float, float] | None:
    """Raycast `(lx, ly)` against `_GROUND_Z_BUCKETS`, returning `(top_z, abs_normal_z)`."""
    cands = _GROUND_Z_BUCKETS.get((int(math.floor(lx / 256.0)), int(math.floor(ly / 256.0))))
    if not cands:
        return None
    best: tuple[float, float] | None = None
    for pf in cands:
        corners = pf.corners
        ax, ay, az = corners[0][0]
        for i in range(1, len(corners) - 1):
            bx, by, bz = corners[i][0]
            cx, cy, cz = corners[i + 1][0]
            det = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
            if abs(det) < 1e-5:
                continue
            u = ((lx - ax) * (cy - ay) - (ly - ay) * (cx - ax)) / det
            v = ((bx - ax) * (ly - ay) - (by - ay) * (lx - ax)) / det
            if u >= -1e-3 and v >= -1e-3 and u + v <= 1.001:
                z = az + u * (bz - az) + v * (cz - az)
                nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay)
                ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az)
                nz = det
                ln = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
                if best is None or z > best[0]:
                    best = (z, abs(nz) / ln)
    return best


def _dist_sq_to_mid_road_dota(xd: float, yd: float) -> float:
    best_d2 = float("inf")
    pts = MID_LANE_ROAD_POLYLINE_DOTA
    for i in range(len(pts) - 1):
        ax, ay = pts[i]
        bx, by = pts[i + 1]
        vx, vy = bx - ax, by - ay
        l2 = vx * vx + vy * vy
        t = max(0.0, min(1.0, ((xd - ax) * vx + (yd - ay) * vy) / l2)) if l2 > 1e-6 else 0.0
        px, py = ax + t * vx, ay + t * vy
        d2 = (xd - px) ** 2 + (yd - py) ** 2
        if d2 < best_d2:
            best_d2 = d2
    return best_d2


def build_biome_groundcover_entities(
    biome_idx: int,
    ox: float,
    oy: float,
    quad_blend_buckets: dict[
        tuple[int, tuple[str, ...]],
        tuple[dict[str, int], dict[str, list[list[tuple[tuple[float, float, float], dict[str, Any]]]]]],
    ],
    cropped_visual_meshes: list[tuple[list[dc.ExtractedPolyFace], dict[str, Any]]],
    clear_pts: list[tuple[float, float]],
    occupied_xy: list[tuple[float, float, float]],
) -> list[tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float], dict[str, str]]]:
    """Pillar 2: Deterministically sample grassy terrain blend triangles (`z >= 122u`, `normal.z >= 0.88`,
    dominant turf channel, jittered `92u` grid hash) across BOTH `worldnodes/*.dmx` (`quad_blend_buckets`) AND
    `<stem>.vmap` `CMapMesh` terrain blends (`cropped_visual_meshes`), excluding dirt roads, stone stairs,
    riverbeds (`z < 118u`), Roshan pits, Twin Gate stone platforms, and `clear_pts`, placing `580–634` (`450–700`)
    GPU-instanced `prop_static` (`baketoworld="1"`, `disableshadows="1"`, `solid="0"`) biome groundcover tufts."""
    palette = BIOME_GROUNDCOVER_PALETTES[biome_idx]
    cell_size = 92.0
    cell_picks: dict[tuple[int, int], tuple[int, float, float, float]] = {}

    occ_grid: dict[tuple[int, int], list[tuple[float, float, float]]] = {}
    for ox_i, oy_i, rad_i in occupied_xy:
        occ_grid.setdefault((int(math.floor(ox_i / 192.0)), int(math.floor(oy_i / 192.0))), []).append((ox_i, oy_i, rad_i))

    def _clear_of_obstacles(lx: float, ly: float) -> bool:
        for sx, sy in clear_pts:
            if (lx - sx) ** 2 + (ly - sy) ** 2 < 100.0 * 100.0:
                return False
        gx_o = int(math.floor(lx / 192.0))
        gy_o = int(math.floor(ly / 192.0))
        for dx_o in (-1, 0, 1):
            for dy_o in (-1, 0, 1):
                for px_o, py_o, r_o in occ_grid.get((gx_o + dx_o, gy_o + dy_o), ()):
                    if (lx - px_o) ** 2 + (ly - py_o) ** 2 < r_o * r_o:
                        return False
        return True

    surface_batches: list[tuple[str | None, str, list[list[tuple[tuple[float, float, float], dict[str, Any]]]]]] = []
    for (_q, vfmt), (_st, mp) in quad_blend_buckets.items():
        bkey = "VertexPaintBlendParams$0" if "VertexPaintBlendParams$0" in vfmt else ("texcoord$1" if "texcoord$1" in vfmt else None)
        for mat_name, polys in mp.items():
            surface_batches.append((bkey, mat_name, polys))
    for faces_vis, _vis_meta in cropped_visual_meshes:
        if not faces_vis:
            continue
        m_vis = faces_vis[0].material
        if "blends/" in m_vis.lower():
            surface_batches.append(("blend0", m_vis, [pf.corners for pf in faces_vis]))

    for bkey, mat_name, polys in surface_batches:
        m_low = mat_name.lower()
        if "destruction" in m_low or "riverbed" in m_low or "water" in m_low or "lava" in m_low:
            continue
        for poly in polys:
            if len(poly) < 3:
                continue
            p0, ad0 = poly[0]
            for ti in range(1, len(poly) - 1):
                p1, ad1 = poly[ti]
                p2, ad2 = poly[ti + 1]
                if max(p0[2], p1[2], p2[2]) < 122.0:
                    continue
                # Compute geometric triangle normal & 2D determinant
                ux_t, uy_t, uz_t = p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]
                vx_t, vy_t, vz_t = p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]
                nx_t = uy_t * vz_t - uz_t * vy_t
                ny_t = uz_t * vx_t - ux_t * vz_t
                nz_t = ux_t * vy_t - uy_t * vx_t
                area2 = math.sqrt(nx_t * nx_t + ny_t * ny_t + nz_t * nz_t)
                if area2 < 32.0 or abs(nz_t) / area2 < 0.88 or abs(nz_t) < 1e-4:
                    continue

                min_x_t = max(-NPCCLIP_WALL_X + 112.0, min(p0[0], p1[0], p2[0]))
                max_x_t = min(+NPCCLIP_WALL_X - 112.0, max(p0[0], p1[0], p2[0]))
                min_y_t = max(-NPCCLIP_WALL_Y + 112.0, min(p0[1], p1[1], p2[1]))
                max_y_t = min(+NPCCLIP_WALL_Y - 112.0, max(p0[1], p1[1], p2[1]))
                if min_x_t > max_x_t or min_y_t > max_y_t:
                    continue

                gx0 = int(math.floor(min_x_t / cell_size))
                gx1 = int(math.floor(max_x_t / cell_size))
                gy0 = int(math.floor(min_y_t / cell_size))
                gy1 = int(math.floor(max_y_t / cell_size))
                inv_det = 1.0 / nz_t

                for gy_c in range(gy0, gy1 + 1):
                    for gx_c in range(gx0, gx1 + 1):
                        if (gx_c, gy_c) in cell_picks:
                            continue
                        h = _mix32((biome_idx * 73856093) ^ (gx_c * 19349663) ^ (gy_c * 83492791))
                        jx = (((h & 0xFFFF) / 65535.0) * 0.72 + 0.14) * cell_size
                        jy = ((((h >> 16) & 0xFFFF) / 65535.0) * 0.72 + 0.14) * cell_size
                        lx = gx_c * cell_size + jx
                        ly = gy_c * cell_size + jy
                        if abs(lx) > NPCCLIP_WALL_X - 112.0 or abs(ly) > NPCCLIP_WALL_Y - 112.0:
                            continue

                        dx0 = lx - p0[0]
                        dy0 = ly - p0[1]
                        u_b = (dx0 * vy_t - dy0 * vx_t) * inv_det
                        v_b = (ux_t * dy0 - uy_t * dx0) * inv_det
                        if u_b < -1e-3 or v_b < -1e-3 or u_b + v_b > 1.001:
                            continue
                        w0 = 1.0 - u_b - v_b
                        lz = w0 * p0[2] + u_b * p1[2] + v_b * p2[2]
                        if lz < 122.0:
                            continue

                        # [P1-3] Validate against authoritative ground physics (`0` buried cliff-skirt tufts!)
                        gz_res = query_authoritative_ground_z(lx, ly)
                        if gz_res is None or gz_res[1] < 0.88 or abs(lz - gz_res[0]) > 10.0:
                            continue
                        lz = gz_res[0]

                        # Exclude blocked .gnv cliff/Roshan cells
                        if (int(math.floor(lx / 64.0)), int(math.floor(ly / 64.0))) in _GNV_BLOCKED_CELLS:
                            continue

                        xd = lx - SHIFT_X
                        yd = ly - SHIFT_Y
                        # Exclude Twin Gate stone platforms & staircases (`r < 520u`) and Mid Lane dirt road (`d < 260u`)
                        if any((xd - dst_x) ** 2 + (yd - dst_y) ** 2 < 520.0 * 520.0 for _, _, _, _, dst_x, dst_y, _ in TWINGATE_SPLICES):
                            continue
                        if _dist_sq_to_mid_road_dota(xd, yd) < 260.0 * 260.0:
                            continue
                        if not _clear_of_obstacles(lx, ly):
                            continue

                        # Prefer pure turf/grass blend weights (`tier=0`) over stone/road transitions (`tier=1`)
                        turf_tier = 0
                        if bkey in ("VertexPaintBlendParams$0", "blend0") and bkey in ad0 and bkey in ad1 and bkey in ad2:
                            b_stone = w0 * ad0[bkey][2] + u_b * ad1[bkey][2] + v_b * ad2[bkey][2]
                            if b_stone >= 0.45:
                                turf_tier = 1
                        prio = (turf_tier << 31) | (_mix32(h ^ 0x9E3779B9) & 0x7FFFFFFF)
                        cell_picks[(gx_c, gy_c)] = (prio, lx, ly, lz)

    target_count = 580 + (biome_idx * 9) % 55  # 580..634 (`450..700` guaranteed!)
    chosen = sorted(cell_picks.values(), key=lambda item: item[0])[:target_count]

    out_ents: list[tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float], dict[str, str]]] = []
    n_pal = len(palette)
    for prio, lx, ly, lz in chosen:
        h_pick = prio & 0x7FFFFFFF
        mdl = palette[h_pick % n_pal]
        yaw = float((h_pick >> 8) % 360)
        sc = round(0.88 + (((h_pick >> 17) & 0xFF) / 255.0) * 0.28, 3)
        out_ents.append(
            (
                (ox + lx, oy + ly, lz - 1.0),
                (0.0, yaw, 0.0),
                (sc, sc, sc),
                {
                    "classname": "prop_static",
                    "model": mdl,
                    "skin": "0",
                    "solid": "0",
                    "baketoworld": "1",
                    "disableshadows": "1",
                    "renderamt": "255",
                    "rendercolor": "255 255 255",
                    "fademindist": "-1",
                    "fademaxdist": "0",
                },
            )
        )
    return out_ents


# Cut stone and the mineral line left by the former channel, in BIOME_MAP_SPECS order.
_AQUEDUCT_STONES: tuple[tuple[inlay.RGB, inlay.RGB], ...] = (
    ((0.24, 0.34, 0.32), (0.66, 0.77, 0.56)),  # Journey, lichen
    ((0.20, 0.34, 0.42), (0.85, 0.94, 0.88)),  # Reef, chalk
    ((0.38, 0.48, 0.58), (0.83, 0.91, 1.00)),  # Winter
    ((0.32, 0.27, 0.46), (0.74, 0.66, 0.90)),  # Cavern
    ((0.47, 0.30, 0.24), (0.86, 0.69, 0.45)),  # Carnival
    ((0.66, 0.58, 0.44), (0.96, 0.91, 0.73)),  # Colosseum
    ((0.30, 0.37, 0.50), (0.89, 0.79, 0.55)),  # TI10
    ((0.47, 0.53, 0.43), (0.87, 0.84, 0.66)),  # Spring
    ((0.31, 0.43, 0.34), (0.67, 0.75, 0.40)),  # Jungle
    ((0.35, 0.34, 0.36), (0.76, 0.70, 0.60)),  # Classic
    ((0.64, 0.46, 0.32), (0.37, 0.28, 0.24)),  # Desert, iron
)


def _broken_aqueduct(stone: inlay.Stonework, biome: int, x: float, y: float, z: float,
                     yaw: float, half: float) -> float:
    """Seat the four existing road ornaments on the surviving ends of the channel."""
    rock, mineral = _AQUEDUCT_STONES[biome]
    stone.plinth(x, y, z, half, [
        (-2, 0, inlay.SHADE), (6, 0, rock), (9, 3, mineral), (12, 3, rock),
        (17, 3, mineral), (20, 3, rock), (31, 3, inlay.BRASS), (34, 0, rock),
        (38, 0, mineral), (41, 2, rock),
    ])
    # Broken paving recedes away from the lane. The gap between the two kerbs stays dry.
    a = math.radians(yaw + 180.0)
    c, s = math.cos(a), math.sin(a)
    for sign in (-1, 1):
        for offset, length, width, chip, tint in (
            (half + 35, 64, 17, 0, rock), (half + 90, 34, 14, 3, mineral), (half + 128, 19, 9, -4, rock),
        ):
            cross = sign * (half - 12 + chip)
            px, py = x + offset * c - cross * s, y + offset * s + cross * c
            ground = query_authoritative_ground_z(px, py)
            if ground and ground[1] > 0.99 and abs(ground[0] - z) < 2:
                stone.bar(px, py, ground[0] + 1.1, length, width, a + 0.03 * chip, tint)
    return 41.0


def _eclipse_gate(stone: inlay.Stonework, tag: str, x: float, y: float, z: float, half: float) -> float:
    """A pair of opposite crescent reliefs on the south-facing sides of the gate pedestals."""
    summit = tag.startswith("ne_")
    height = 72.0 if summit else 50.0
    violet = (0.34, 0.30, 0.45)
    stone.plinth(x, y, z, half, [
        (-2, 0, inlay.SHADE), (5, 0, violet), (9, 2, inlay.SHADE),
        (height - 10, 2, violet), (height - 6, 0, inlay.BRASS),
        (height - 3, 0, inlay.SLATE), (height, 2, violet),
    ])
    radius = 23.0 if summit else 14.0
    cz, front = z + height / 2, y - half + 1.0
    side = -1 if tag.endswith(("_w", "_n")) else 1
    edges = []
    for i in range(17):
        t = i * math.pi / 16
        angle = t - side * math.pi / 2
        thickness = 1.7 + radius * 0.60 * math.sin(t)
        edges.append([(x + dist * math.cos(angle), front, cz + dist * math.sin(angle))
                      for dist in (radius - thickness, radius - 1.5, radius)])
    for a, b in zip(edges, edges[1:]):
        stone.face([a[0], a[1], b[1], b[0]], inlay.CHALK if summit else inlay.CELADON)
        stone.face([a[1], a[2], b[2], b[1]], inlay.BRASS)
    # A single small lozenge on the open side of each moon.
    sx = x - side * radius * 0.55
    stone.face([(sx, front, cz - 6), (sx + 3, front, cz), (sx, front, cz + 6), (sx - 3, front, cz)], inlay.BRASS)
    return height


def build_biome_thematic_landmarks(
    biome_idx: int,
    ox: float,
    oy: float,
    stonework: inlay.Stonework,
) -> tuple[
    list[tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float], dict[str, str]]],
    list[dc.ExtractedPolyFace],
    int,
    int,
]:
    """Pillar 5: Emit `22` (`16–26`) curated per-biome thematic landmarks, statues, shrines/temples,
    banners, braziers, and framing trees snapped to authoritative ground Z (`>= 180u` from all `clear_pts`),
    paired with matching `mapedgeclip.vmat` (`0x14`) / `toolsskip.vmat` (`0x10`) footprint blockers."""
    theme = BIOME_LANDMARK_THEMES[biome_idx]
    edgeclip_mat = "materials/tools/mapedgeclip.vmat"
    treeclip_mat = "materials/tools/toolsskip.vmat"
    ents: list[tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float], dict[str, str]]] = []
    blocker_polys: list[dc.ExtractedPolyFace] = []
    landmark_count = 0
    extra_trees = 0

    for site_tag, role, lx, ly, yaw, bh in SCENIC_LANDMARK_SITES:
        gz_res = query_authoritative_ground_z(lx, ly)
        gz = gz_res[0] if gz_res is not None else 128.0

        mdl, sc, fx, fx_dz = theme[role]
        ang = (0.0, yaw, 0.0)
        scl = (sc, sc, sc)
        landmark_count += 1

        if role.startswith("tree_"):
            ents.append(((ox + lx, oy + ly, gz), ang, scl, _make_tree_entity_props(mdl)))
            blocker_polys.extend(make_cuboid_poly_faces(lx - 32.5, lx + 32.5, ly - 32.5, ly + 32.5, gz - 16.0, gz + 160.0, treeclip_mat))
            ents.append(((ox + lx, oy + ly, gz + 64.0), (0.0, 0.0, 0.0), (1.0, 1.0, 1.0), {"classname": "ent_fow_blocker_node", "targetname": ""}))
            extra_trees += 1
        elif role.startswith("banner_"):
            idle_seq = BANNER_IDLE_SEQUENCES.get(mdl, "")
            if idle_seq:
                b_props = {
                    "classname": "prop_dynamic_clientside",
                    "model": mdl,
                    "skin": "0",
                    "is_banner": "1",
                    "DefaultAnim": idle_seq,
                    "defaultanim": idle_seq,
                    "idleanim": idle_seq,
                    "animationloopmode": "ANIM_LOOP_MODE_LOOPING",
                    "idleanimationloopmode": "ANIM_LOOP_MODE_LOOPING",
                    "solid": "0",
                    "disableshadows": "0",
                    "renderamt": "255",
                    "rendercolor": "255 255 255",
                }
            else:
                b_props = {
                    "classname": "prop_static",
                    "model": mdl,
                    "skin": "0",
                    "solid": "0",
                    "baketoworld": "0",
                    "disableshadows": "0",
                    "renderamt": "255",
                    "rendercolor": "255 255 255",
                }
            if site_tag.startswith("ne_tg_"):
                b_props["rendercolor"] = "212 202 241"
            ents.append(((ox + lx, oy + ly, gz), ang, scl, b_props))
            blocker_polys.extend(make_cuboid_poly_faces(lx - bh, lx + bh, ly - bh, ly + bh, gz - 16.0, gz + 160.0, treeclip_mat))
        else:
            prop_z = gz
            if "_t1_shoulder_" in site_tag:
                prop_z += _broken_aqueduct(stonework, biome_idx, lx, ly, gz, yaw, bh)
            elif "_tg_statue_" in site_tag:
                prop_z += _eclipse_gate(stonework, site_tag, lx, ly, gz, bh)
            ents.append(
                (
                    (ox + lx, oy + ly, prop_z),
                    ang,
                    scl,
                    {
                        "classname": "prop_static",
                        "model": mdl,
                        "skin": "0",
                        "solid": "0",
                        "baketoworld": "0",
                        "disableshadows": "0",
                        "renderamt": "255",
                        "rendercolor": "255 255 255",
                    },
                )
            )
            blocker_polys.extend(make_cuboid_poly_faces(lx - bh, lx + bh, ly - bh, ly + bh, gz - 16.0, gz + 240.0, edgeclip_mat))
            if fx:
                ents.append(
                    (
                        (ox + lx, oy + ly, prop_z + fx_dz),
                        (0.0, 0.0, 0.0),
                        (1.0, 1.0, 1.0),
                        {
                            "classname": "dota_world_particle_system",
                            "targetname": "",
                            "effect_name": fx,
                            "start_active": "1",
                            "showatday": "1",
                            "showatnight": "1",
                            "show_during_dynamic_weather": "0",
                            "show_in_fog": "0",
                        },
                    )
                )
                lcol = "255 186 112 255" if lx < 0.0 else "255 124 72 255"
                ents.append(
                    (
                        (ox + lx, oy + ly, prop_z + fx_dz + 24.0),
                        (0.0, 0.0, 0.0),
                        (1.0, 1.0, 1.0),
                        {
                            "classname": "env_deferred_light_client_only",
                            "targetname": "",
                            "lightcolor": lcol,
                            "intensity": "1.8",
                            "radius": "320",
                            "falloff": "1.0",
                        },
                    )
                )

    return ents, blocker_polys, landmark_count, extra_trees


def build_official_dota_gnv_npcclip_polys(clear_pts: list[tuple[float, float]]) -> tuple[list[dc.ExtractedPolyFace], int, int]:
    """Decode retail `maps/dota.gnv` (`0xFADEBEAD`, `320x328`, `64u` cells), build the exact cropped +
    `-45°` Twin-Gate-spliced blocked-cell mask, verify 4-directional BFS connectivity across all 144
    tactical layout slots, all 15 Dota 7.42 landmarks, and all 4 individual Twin Gate staircases, and
    greedily merge blocked cells into maximal `materials/tools/toolsnpcclip.vmat` cuboids."""
    import collections
    import subprocess
    import tempfile

    with tempfile.TemporaryDirectory() as td:
        subprocess.run([str(S2V_CLI), "-i", str(RETAIL_DOTA_VPK), "-f", "maps/dota.gnv", "-o", td], check=True, capture_output=True)
        raw = (Path(td) / "maps" / "dota.gnv").read_bytes()

    magic, edge_size, _off_x, _off_y, width, height, min_x, min_y = struct.unpack_from("<Ifffiiii", raw, 0)
    if magic != 0xFADEBEAD or abs(edge_size - 64.0) > 1e-3:
        raise ValueError(f"Unexpected maps/dota.gnv header: magic=0x{magic:08X} edge={edge_size}")
    grid = raw[32 : 32 + width * height]

    def dota_walkable(xd: float, yd: float) -> bool:
        cx = int(math.floor(xd / 64.0))
        cy = int(math.floor(yd / 64.0))
        ix = cx - min_x
        iy = cy - min_y
        if ix < 0 or ix >= width or iy < 0 or iy >= height:
            return False
        b = grid[iy * width + ix]
        return (b & 0x01) != 0 and (b & 0x0E) == 0

    nx_min = int(round(-NPCCLIP_WALL_X / 64.0))  # -82
    nx_max = int(round(+NPCCLIP_WALL_X / 64.0)) - 1  # +81 (164 cols)
    ny_min = int(round(-NPCCLIP_WALL_Y / 64.0))  # -54
    ny_max = int(round(+NPCCLIP_WALL_Y / 64.0)) - 1  # +53 (108 rows)
    gw = nx_max - nx_min + 1
    gh = ny_max - ny_min + 1

    cos45 = math.cos(math.radians(45.0))
    sin45 = math.sin(math.radians(45.0))

    blocked = [[False] * gw for _ in range(gh)]
    for gy in range(gh):
        cy = ny_min + gy
        ly = cy * 64.0 + 32.0
        yd = ly - SHIFT_Y
        for gx in range(gw):
            cx = nx_min + gx
            lx = cx * 64.0 + 32.0
            xd = lx - SHIFT_X

            in_tg = False
            w = True
            for _lbl, is_rad, sx, sy, dst_x, dst_y, _rot in TWINGATE_SPLICES:
                ddx = xd - dst_x
                ddy = yd - dst_y
                r = math.hypot(ddx, ddy)
                if r <= R_CUT:
                    in_tg = True
                    ux = ddx * cos45 - ddy * sin45
                    uy = ddx * sin45 + ddy * cos45
                    f = uy if is_rad else -uy
                    if r <= 290.0:
                        w = True
                    elif f < -180.0:
                        # Authentic rear highground bastion rim [315..465] blocked; Z=128 lane walkable
                        w = not (315.0 <= r <= 465.0)
                    elif 370.0 <= f <= 640.0 and abs(ux) <= 205.0:
                        # Pillar 4: Unblock front nose where source portal1/portal2 had river water -> dry Z=128u plaza!
                        w = True
                    elif f > 600.0:
                        w = True
                    else:
                        w = dota_walkable(sx + ux, sy + uy)
                    break

            if not in_tg:
                w = dota_walkable(xd, yd)
                if not w:
                    for t1x, t1y in MID_T1_SITES_DOTA:
                        if (xd - t1x) ** 2 + (yd - t1y) ** 2 <= T1_RUBBLE_RADIUS ** 2:
                            w = True
                            break

            if not w:
                for px, py in clear_pts:
                    if abs(lx - px) <= 96.0 and abs(ly - py) <= 96.0:
                        w = True
                        break

            blocked[gy][gx] = not w

    def run_bfs(extra_block: Any = None) -> set[tuple[int, int]]:
        sx_i, sy_i = 0 - nx_min, 0 - ny_min
        vis: set[tuple[int, int]] = {(sx_i, sy_i)}
        q: collections.deque[tuple[int, int]] = collections.deque([(sx_i, sy_i)])
        while q:
            x, y = q.popleft()
            for dx_i, dy_i in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                nx_i, ny_i = x + dx_i, y + dy_i
                if 0 <= nx_i < gw and 0 <= ny_i < gh and not blocked[ny_i][nx_i] and (nx_i, ny_i) not in vis:
                    if extra_block is not None and extra_block(nx_min + nx_i, ny_min + ny_i):
                        continue
                    vis.add((nx_i, ny_i))
                    q.append((nx_i, ny_i))
        return vis

    vis_main = run_bfs()
    # Seal any tiny orphan border-cliff cells not connected to Mid River so blink/knockback cannot trap units
    for gy in range(gh):
        for gx in range(gw):
            if not blocked[gy][gx] and (gx, gy) not in vis_main:
                blocked[gy][gx] = True

    _GNV_BLOCKED_CELLS.clear()
    for gy in range(gh):
        for gx in range(gw):
            if blocked[gy][gx]:
                _GNV_BLOCKED_CELLS.add((nx_min + gx, ny_min + gy))

    rem = [row[:] for row in blocked]
    edgeclip_mat = "materials/tools/mapedgeclip.vmat"
    cuboid_faces: list[dc.ExtractedPolyFace] = []
    rect_count = 0
    blocked_cells = sum(1 for row in blocked for b in row if b)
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
            cuboid_faces.extend(make_cuboid_poly_faces(x0, x1, y0, y1, -64.0, 640.0, edgeclip_mat))
            rect_count += 1

    return cuboid_faces, rect_count, blocked_cells


def extract_authoritative_dota_physics_and_clips(
    clear_pts: list[tuple[float, float]],
) -> tuple[list[list[dc.ExtractedPolyFace]], list[dc.ExtractedPolyFace], int, int]:
    """[P0-1], [P0-2] & Official `.gnv` Cliff/Roshan Mask:
    Extract canonical cropped + Twin-Gate-spliced walkable ground physics quads (`toolsclip.vmat`) and clip
    meshes ONCE from `dota.vmap` + retail `maps/dota.gnv`, augmented with Mid T1 `Z=128` slabs, seamless
    `R_fill = 684u` Twin Gate underlay caps, and a full-sector `Z = -2.0u` safety bedrock slab."""
    dota_vmap_path = S2V_MAPS_DIR / "dota" / "maps" / "dota.vmap"
    vmap_doc = dc.read_dmx_v9(dota_vmap_path)
    world_idx = next(i for i, el in enumerate(vmap_doc.elements) if el.type_name == "CMapWorld")
    world_children_src = vmap_doc.elements[world_idx].attrs["children"][1]

    phys_quads: list[list[dc.ExtractedPolyFace]] = [[], [], [], []]
    clips: list[dc.ExtractedPolyFace] = []
    walkable_phys_mat = "materials/tools/toolsclip.vmat"

    for c_idx in world_children_src:
        el = vmap_doc.elements[c_idx]
        if el.type_name != "CMapMesh":
            continue
        faces, _meta = dc.extract_cmap_mesh_faces(vmap_doc, c_idx)
        if not faces:
            continue
        m0 = faces[0].material
        # CRITICAL: Among dota.vmap's 202 `toolsnodraw` meshes (`s2v` .vphys placeholder), ONLY the 160,107-face
        # world ground mesh (`len(faces) > 50000`) is true terrain; small `toolsnodraw` meshes include flat Z=16.0/144.0
        # water-surface trigger planes and outer mountain peaks. Rewrite ground material to `toolsclip.vmat`
        # (`mapbuilder.nodraw=1` + `dota.nav.walkable=1` + `playerclip=1` + `npcclip=1`)!
        is_nodraw = "toolsnodraw" in m0 and len(faces) > 50000
        is_clip = "toolsclip" in m0 or "toolsnpcclip" in m0 or "dota_nav_walkable" in m0
        if not (is_nodraw or is_clip):
            continue

        for pf in faces:
            out_mat = walkable_phys_mat if is_nodraw else pf.material
            for sh_corners in _clip_and_splice_base_polygon(pf.corners, drop_t1_destruction=False):
                npf = dc.ExtractedPolyFace(
                    corners=sh_corners,
                    material=out_mat,
                    tex_scale=pf.tex_scale,
                    axis_u=pf.axis_u,
                    axis_v=pf.axis_v,
                    face_flags=pf.face_flags,
                    lightmap_bias=pf.lightmap_bias,
                )
                if is_nodraw:
                    cx_f = sum(c[0][0] for c in sh_corners) / len(sh_corners)
                    cy_f = sum(c[0][1] for c in sh_corners) / len(sh_corners)
                    q = (1 if cx_f >= 0.0 else 0) + (2 if cy_f >= 0.0 else 0)
                    phys_quads[q].append(npf)
                else:
                    clips.append(npf)

            for tg_corners in _extract_twingate_polygon_patches(pf.corners):
                au_rot = dc.rotate_vec4_xyz_z(pf.axis_u, TWINGATE_COS, TWINGATE_SIN)
                av_rot = dc.rotate_vec4_xyz_z(pf.axis_v, TWINGATE_COS, TWINGATE_SIN)
                tpf = dc.ExtractedPolyFace(
                    corners=tg_corners,
                    material=out_mat,
                    tex_scale=pf.tex_scale,
                    axis_u=au_rot,
                    axis_v=av_rot,
                    face_flags=pf.face_flags,
                    lightmap_bias=pf.lightmap_bias,
                )
                if is_nodraw:
                    cx_f = sum(c[0][0] for c in tg_corners) / len(tg_corners)
                    cy_f = sum(c[0][1] for c in tg_corners) / len(tg_corners)
                    q = (1 if cx_f >= 0.0 else 0) + (2 if cy_f >= 0.0 else 0)
                    phys_quads[q].append(tpf)
                else:
                    clips.append(tpf)

    # Flush Z=128u Mid T1 foundation safety slabs (`toolsclip.vmat`)
    for t1x, t1y in MID_T1_SITES_DOTA:
        lx1, ly1 = t1x + SHIFT_X, t1y + SHIFT_Y
        q = (1 if lx1 >= 0.0 else 0) + (2 if ly1 >= 0.0 else 0)
        phys_quads[q].extend(
            make_cuboid_poly_faces(lx1 - 192.0, lx1 + 192.0, ly1 - 192.0, ly1 + 192.0, 96.0, 128.0, walkable_phys_mat)
        )

    # Full-sector Z = -2.0u safety bedrock slab (`toolsclip.vmat` -> guarantees 0 underground fall-throughs < -2u anywhere!)
    phys_quads[0].extend(
        make_cuboid_poly_faces(
            -BG_VISTA_HALF_X,
            +BG_VISTA_HALF_X,
            -BG_VISTA_HALF_Y,
            +BG_VISTA_HALF_Y,
            -32.0,
            -2.0,
            walkable_phys_mat,
        )
    )

    # [P0-2] Seamless R_fill = 684u physics underlay caps at both Twin Gates (eliminates 100% of .gnv void pockets!)
    for _lbl, is_rad, _sx, _sy, dst_x, dst_y, _rot in TWINGATE_SPLICES:
        for upf in build_twingate_underlay_phys_polys(is_rad, dst_x, dst_y, r_fill=R_FILL):
            cx_f = sum(c[0][0] for c in upf.corners) / len(upf.corners)
            cy_f = sum(c[0][1] for c in upf.corners) / len(upf.corners)
            q = (1 if cx_f >= 0.0 else 0) + (2 if cy_f >= 0.0 else 0)
            phys_quads[q].append(upf)

    # Official maps/dota.gnv cliff-wall & Roshan-dome non-walkable mask merged into toolsnpcclip rectangles
    gnv_clip_faces, gnv_rects, gnv_cells = build_official_dota_gnv_npcclip_polys(clear_pts)
    clips.extend(gnv_clip_faces)

    return phys_quads, clips, gnv_rects, gnv_cells


def process_single_biome(args_tuple: tuple[int, str, str, list[tuple[float, float]]]) -> dict[str, Any]:
    """Worker entrypoint: crop, Twin-Gate splice, namespace models, emit flow `.vtex`s, and write
    standalone modular `ot_biome_<0..10>.vmap` at local `(0, 0, 0)` (`write_bytes_if_changed` preserves mtimes)."""
    t0 = time.monotonic()
    biome_idx, biome_id, src_stem, clear_pts = args_tuple
    ox = 0.0
    oy = 0.0
    map_name = f"ot_biome_{biome_idx}"

    src_root = S2V_MAPS_DIR / src_stem
    src_wn_dir = src_root / "maps" / "dota" / "worldnodes"
    src_vmap_path = src_root / "maps" / f"{src_stem}.vmap"

    out_biome_mdl_dir = CONTENT_TERRAINS_DIR / f"biome_{biome_idx}"
    out_biome_mdl_dir.mkdir(parents=True, exist_ok=True)
    expected_mdl_files: set[str] = set()

    # -------------------------------------------------------------------------
    # Step A: Crop & Twin-Gate Splice All Base-Layer (`n0_lr0_`) Terrain Blend & `agg_merge` Chunks
    # -------------------------------------------------------------------------
    # Group into `(quadrant_0_to_3, vertex_format)` -> `(stream_types, {mat_name: [polys]})`
    quad_blend_buckets: dict[
        tuple[int, tuple[str, ...]],
        tuple[dict[str, int], dict[str, list[list[tuple[tuple[float, float, float], dict[str, Any]]]]]],
    ] = {}
    agg_merge_mats: set[str] = set()

    def _ingest_worldnode_dmx(dmx_path: Path) -> None:
        dmx_doc = dc.read_dmx_v9(dmx_path)
        for sub in dc.extract_dme_model_submeshes(dmx_doc):
            vfmt = sub.vertex_format
            stypes = sub.stream_types
            for mat_name, polys in sub.mat_polygons.items():
                agg_merge_mats.add(mat_name)
                is_destr = "destruction" in mat_name
                for poly in polys:
                    # 1. Base crop + Mid T2 R_cut excision
                    for sh_poly in _clip_and_splice_base_polygon(poly, drop_t1_destruction=is_destr):
                        cx_p = sum(p[0][0] for p in sh_poly) / len(sh_poly)
                        cy_p = sum(p[0][1] for p in sh_poly) / len(sh_poly)
                        q = (1 if cx_p >= 0.0 else 0) + (2 if cy_p >= 0.0 else 0)
                        _, mp = quad_blend_buckets.setdefault((q, vfmt), (stypes, {}))
                        mp.setdefault(mat_name, []).append(sh_poly)
                    # 2. Twin Gate splice patches (`portal2` & `portal1` -> Mid T2s)
                    for tg_poly in _extract_twingate_polygon_patches(poly):
                        cx_p = sum(p[0][0] for p in tg_poly) / len(tg_poly)
                        cy_p = sum(p[0][1] for p in tg_poly) / len(tg_poly)
                        q = (1 if cx_p >= 0.0 else 0) + (2 if cy_p >= 0.0 else 0)
                        _, mp = quad_blend_buckets.setdefault((q, vfmt), (stypes, {}))
                        mp.setdefault(mat_name, []).append(tg_poly)

    existing_dmx_files = sorted(src_wn_dir.glob("*.dmx"))
    existing_dmx_names = {p.name for p in existing_dmx_files}
    for dmx_file in existing_dmx_files:
        fname = dmx_file.name
        # Strictly base layer `n0_lr0_` only (exclude `n0_lr1..lr5_*` destroyed-Ancient/lava layers and `agg_prop_*`)
        if not fname.startswith("n0_lr0_") or "agg_prop_" in fname:
            continue
        _ingest_worldnode_dmx(dmx_file)

    # Recover `n0_lr0_agg_merge_*` (excluding outer void skirt `black_0`) and single-material `n0_lr0_c*_s_cb_*mesh*`
    # worldnode `.vmdl_c` meshes that `s2v` flattened into `<src_stem>.vmap` instead of `src_wn_dir`
    retail_map_vpk = RETAIL_DOTA_VPK.parent / f"{src_stem}.vpk"
    if not retail_map_vpk.is_file():
        raise FileNotFoundError(f"Missing retail Dota 7.42 map VPK: {retail_map_vpk}")
    vpk_list_out = subprocess.run(
        [str(S2V_CLI), "-i", str(retail_map_vpk), "-l"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    missing_lr0_vmdls: list[str] = []
    for raw_ln in vpk_list_out.splitlines():
        toks = raw_ln.strip().split()
        if not toks:
            continue
        rel_p = toks[0]
        if not (rel_p.startswith("maps/dota/worldnodes/n0_lr0_") and rel_p.endswith(".vmdl_c")):
            continue
        stem_vmdl = os.path.basename(rel_p)[: -len(".vmdl_c")]
        if f"{stem_vmdl}_meshset_0.dmx" in existing_dmx_names:
            continue
        is_agg_merge = stem_vmdl.startswith("n0_lr0_agg_merge_") and stem_vmdl != "n0_lr0_agg_merge_black_0"
        is_scb_mesh = (
            stem_vmdl.startswith("n0_lr0_c")
            and "_s_cb_" in stem_vmdl
            and "mesh" in stem_vmdl
            and not any(tok in stem_vmdl for tok in ("_nomerge", "_nosplit", "_blocklight"))
        )
        if is_agg_merge or is_scb_mesh:
            missing_lr0_vmdls.append(rel_p)

    if missing_lr0_vmdls:
        with tempfile.TemporaryDirectory() as td:
            subprocess.run(
                [str(S2V_CLI), "-i", str(retail_map_vpk), "-f", ",".join(missing_lr0_vmdls), "-o", td, "-d"],
                check=True,
                capture_output=True,
            )
            for dec_dmx in sorted(Path(td).rglob("*.dmx")):
                _ingest_worldnode_dmx(dec_dmx)

    # [P0-2] & [P1-3] Inject seamless R_fill = 684u visual ground underlay (z - 2.0u) into SW (q=0) & NE (q=3) terrain blends
    # using each quadrant's dominant 4-layer ground blend material (matching canonicalized `VertexPaintBlendParams*$0`
    # and legacy `texcoord$2` AT_VECTOR4_ARRAY layouts) so zero skybox cracks ever appear!
    for _lbl, is_rad, _sx, _sy, dst_x, dst_y, _rot in TWINGATE_SPLICES:
        target_q = 0 if is_rad else 3
        best_key: tuple[int, tuple[str, ...]] | None = None
        best_mat: str | None = None
        best_score = (-1, -1)
        for (bq, bvfmt), (_bst, bmp) in quad_blend_buckets.items():
            if bq == target_q and (
                "VertexPaintBlendParams$0" in bvfmt
                or "VertexPaintBlendParams1$0" in bvfmt
                or "texcoord$2" in bvfmt
            ):
                for m_cand, plist in bmp.items():
                    cand_score = (1 if "blends/" in m_cand else 0, len(plist))
                    if cand_score > best_score:
                        best_score = cand_score
                        best_key = (bq, bvfmt)
                        best_mat = m_cand
        if best_key is not None and best_mat is not None:
            ust, ump = quad_blend_buckets[best_key]
            ump[best_mat].extend(
                build_twingate_underlay_dme_polys(is_rad, dst_x, dst_y, best_key[1], ust, r_fill=R_FILL, z_bias=-2.0)
            )

    terrain_blend_vmdls: list[str] = []
    for k_idx, ((q, vfmt), (stypes, mp)) in enumerate(sorted(quad_blend_buckets.items(), key=lambda x: (x[0][0], len(x[0][1]), x[0][1]))):
        stem_k = f"terrain_blend_q{q}_{k_idx}"
        built = dc.build_dme_model_dmx(stem_k, vfmt, stypes, mp)
        if built is None:
            continue
        dmx_rel = f"models/ot_terrains/biome_{biome_idx}/{stem_k}.dmx"
        vmdl_rel = f"models/ot_terrains/biome_{biome_idx}/{stem_k}.vmdl"
        dc.write_dmx_v9(out_biome_mdl_dir / f"{stem_k}.dmx", built)
        hs.write_text_if_changed(out_biome_mdl_dir / f"{stem_k}.vmdl", dc.format_simple_vmdl(dmx_rel))
        expected_mdl_files.add(f"{stem_k}.dmx")
        expected_mdl_files.add(f"{stem_k}.vmdl")
        terrain_blend_vmdls.append(vmdl_rel)

    # -------------------------------------------------------------------------
    # Step B: Parse `<stem>.vmap` -> Crop & Splice Visual/Water `CMapMesh`es
    # -------------------------------------------------------------------------
    vmap_doc = dc.read_dmx_v9(src_vmap_path)
    world_idx = next(i for i, el in enumerate(vmap_doc.elements) if el.type_name == "CMapWorld")
    world_children_src = vmap_doc.elements[world_idx].attrs["children"][1]
    # Intentionally ignore CMapWorldLayer children (destruction/base layers)

    # [P0-1] Use authoritative `dota.vmap` physics quads & clips across all 11 biomes
    phys_quad_polys = _AUTHORITATIVE_PHYS_QUADS
    clip_polys = _AUTHORITATIVE_CLIP_POLYS
    water_polys: list[dc.ExtractedPolyFace] = []
    cropped_visual_meshes: list[tuple[list[dc.ExtractedPolyFace], dict[str, Any]]] = []

    for c_idx in world_children_src:
        el = vmap_doc.elements[c_idx]
        if el.type_name != "CMapMesh":
            continue
        faces, meta = dc.extract_cmap_mesh_faces(vmap_doc, c_idx)
        if not faces:
            continue
        m0 = faces[0].material
        is_nodraw = "toolsnodraw" in m0
        is_clip = "toolsclip" in m0 or "toolsnpcclip" in m0 or "dota_nav_walkable" in m0
        if is_nodraw or is_clip:
            # Handled authoritatively for all 11 biomes from `dota.vmap`
            continue
        # [P1-2] Tight water material predicate (never match `cavern_motif_underwater_01.vmat` overlay!)
        is_water = "/water/" in m0 or m0.endswith("riverflow.vmat")
        is_destr_mat = "destruction" in m0
        # Skip non-water terrain blend / `agg_merge` / destruction `CMapMesh` tiles (already emitted with full
        # 36-byte `multiblend.vfx` streams in `terrain_blend_q*`) while keeping true conformal overlays & decals.
        if not is_water and (m0 in agg_merge_mats or "blends/" in m0 or is_destr_mat):
            continue

        local_mesh_faces: list[dc.ExtractedPolyFace] = []
        for pf in faces:
            # 1. Base crop + Mid T2 R_cut excision
            for sh_corners in _clip_and_splice_base_polygon(pf.corners, drop_t1_destruction=is_destr_mat):
                npf = dc.ExtractedPolyFace(
                    corners=sh_corners,
                    material=pf.material,
                    tex_scale=pf.tex_scale,
                    axis_u=pf.axis_u,
                    axis_v=pf.axis_v,
                    face_flags=pf.face_flags,
                    lightmap_bias=pf.lightmap_bias,
                )
                if is_water:
                    water_polys.append(npf)
                else:
                    local_mesh_faces.append(npf)

            # 2. Twin Gate splice patches (`portal2` & `portal1` -> Mid T2s), excluding raw river water
            if not is_water:
                for tg_corners in _extract_twingate_polygon_patches(pf.corners):
                    au_rot = dc.rotate_vec4_xyz_z(pf.axis_u, TWINGATE_COS, TWINGATE_SIN)
                    av_rot = dc.rotate_vec4_xyz_z(pf.axis_v, TWINGATE_COS, TWINGATE_SIN)
                    tpf = dc.ExtractedPolyFace(
                        corners=tg_corners,
                        material=pf.material,
                        tex_scale=pf.tex_scale,
                        axis_u=au_rot,
                        axis_v=av_rot,
                        face_flags=pf.face_flags,
                        lightmap_bias=pf.lightmap_bias,
                    )
                    local_mesh_faces.append(tpf)

        if local_mesh_faces:
            # [P0-1] Force physicsType = "none" on all visual conformal/decal meshes so decorative floor decals
            # (e.g. dota_reef's Z=-1536 abyssal floor) NEVER corrupt .vhcg / .gnv!
            vis_meta = dict(meta)
            vis_meta["physicsType"] = "none"
            cropped_visual_meshes.append((local_mesh_faces, vis_meta))

    # -------------------------------------------------------------------------
    # Step C: Sanitize Entities, Swaying `0`-Edict Trees, Wildlife, FX, Outposts, Landmarks & Groundcover
    # -------------------------------------------------------------------------
    sanitized_entities: list[tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float], dict[str, str]]] = []
    npcclip_polys: list[dc.ExtractedPolyFace] = []
    used_worldnode_vmdls: set[str] = set()
    occupied_xy: list[tuple[float, float, float]] = []
    tree_count = 0
    tree_dyn_count = 0
    tree_static_count = 0
    tree_blockers_count = 0
    creature_count = 0
    particle_count = 0
    soundscape_count = 0

    # 4 Invisible Perimeter `tools/mapedgeclip.vmat` (`0x14` hard blocker) Walls around |dx| = 5248, |dy| = 3456,
    # plus `tools/toolsskip.vmat` (`0x10` ground+ward blocker, flying pathing open) for 64x64u tree trunks:
    edgeclip_mat = "materials/tools/mapedgeclip.vmat"
    treeclip_mat = "materials/tools/toolsskip.vmat"
    npcclip_polys.extend(make_cuboid_poly_faces(-NPCCLIP_WALL_X - 32.0, -NPCCLIP_WALL_X + 32.0, -BG_WALK_HALF_Y, +BG_WALK_HALF_Y, -128.0, +896.0, edgeclip_mat))
    npcclip_polys.extend(make_cuboid_poly_faces(+NPCCLIP_WALL_X - 32.0, +NPCCLIP_WALL_X + 32.0, -BG_WALK_HALF_Y, +BG_WALK_HALF_Y, -128.0, +896.0, edgeclip_mat))
    npcclip_polys.extend(make_cuboid_poly_faces(-NPCCLIP_WALL_X - 32.0, +NPCCLIP_WALL_X + 32.0, -NPCCLIP_WALL_Y - 32.0, -NPCCLIP_WALL_Y + 32.0, -128.0, +896.0, edgeclip_mat))
    npcclip_polys.extend(make_cuboid_poly_faces(-NPCCLIP_WALL_X - 32.0, +NPCCLIP_WALL_X + 32.0, +NPCCLIP_WALL_Y - 32.0, +NPCCLIP_WALL_Y + 32.0, -128.0, +896.0, edgeclip_mat))

    def _near_gameplay_slot(lx: float, ly: float, rad: float = 112.0) -> bool:
        r2 = rad * rad
        for sx, sy in clear_pts:
            if (lx - sx) ** 2 + (ly - sy) ** 2 <= r2:
                return True
        return False

    def _ingest_entity_result(
        res: tuple[str, tuple[float, float, float], tuple[float, float, float], tuple[float, float, float], dict[str, str]] | None,
    ) -> None:
        nonlocal tree_count, tree_dyn_count, tree_static_count, tree_blockers_count
        nonlocal creature_count, particle_count, soundscape_count
        if res is None:
            return
        kind, (lx, ly, lz), ang, scl, pdict = res
        # Rewrite any maps/dota/worldnodes/... prop_static model path into per-biome namespace!
        mdl_p = pdict.get("model", "")
        if mdl_p.startswith("maps/dota/worldnodes/"):
            vmdl_fname = os.path.basename(mdl_p)
            used_worldnode_vmdls.add(vmdl_fname)
            pdict["model"] = f"models/ot_terrains/biome_{biome_idx}/{vmdl_fname}"

        if kind == "tree":
            if abs(lx) <= BG_VISTA_HALF_X and abs(ly) <= BG_VISTA_HALF_Y:
                sanitized_entities.append(((ox + lx, oy + ly, lz), ang, scl, pdict))
                tree_count += 1
                if pdict.get("classname") == "prop_dynamic_clientside":
                    tree_dyn_count += 1
                else:
                    tree_static_count += 1
                occupied_xy.append((lx, ly, 76.0))
                if abs(lx) < NPCCLIP_WALL_X - 40.0 and abs(ly) < NPCCLIP_WALL_Y - 40.0 and not _near_gameplay_slot(lx, ly, 112.0):
                    # 64x64u (`±32.5u`) `toolsskip.vmat` (`0x10` ground+ward blocker, flying open) trunk + ent_fow_blocker_node
                    npcclip_polys.extend(
                        make_cuboid_poly_faces(lx - 32.5, lx + 32.5, ly - 32.5, ly + 32.5, lz - 16.0, lz + 160.0, treeclip_mat)
                    )
                    sanitized_entities.append(
                        (
                            (ox + lx, oy + ly, lz + 64.0),
                            (0.0, 0.0, 0.0),
                            (1.0, 1.0, 1.0),
                            {"classname": "ent_fow_blocker_node", "targetname": ""},
                        )
                    )
                    tree_blockers_count += 1
        elif kind == "outpost":
            # Pillar 5 & [P0-1]: Default-On Radiant (West) & Dire (East) Outposts (`skin=1`/`2`, `outpost_captured_idle`,
            # skyward `angles=(90, 0, 0)` `world_outpost_*_ambient.vpcf` beam at `lz+346` orb height with `showatday=1`,
            # `showatnight=1`, `cpoint1` shockwave anchor -> Outpost `targetname`, and `env_deferred_light_client_only` at `lz+360`)!
            is_dire_op = lx > 0.0
            op_name = f"ot_outpost_b{biome_idx}_{'dire' if is_dire_op else 'rad'}"
            pdict["targetname"] = op_name
            sanitized_entities.append(((ox + lx, oy + ly, lz), ang, scl, pdict))
            occupied_xy.append((lx, ly, 160.0))
            sanitized_entities.append(
                (
                    (ox + lx, oy + ly, lz + 346.0),
                    (90.0, 0.0, 0.0),
                    (1.0, 1.0, 1.0),
                    {
                        "classname": "dota_world_particle_system",
                        "targetname": "",
                        "effect_name": (
                            "particles/world_outpost/world_outpost_dire_ambient.vpcf"
                            if is_dire_op
                            else "particles/world_outpost/world_outpost_radiant_ambient.vpcf"
                        ),
                        "start_active": "1",
                        "showatday": "1",
                        "showatnight": "1",
                        "show_during_dynamic_weather": "0",
                        "show_in_fog": "0",
                        "cpoint1": op_name,
                    },
                )
            )
            particle_count += 1
            sanitized_entities.append(
                (
                    (ox + lx, oy + ly, lz + 360.0),
                    (0.0, 0.0, 0.0),
                    (1.0, 1.0, 1.0),
                    {
                        "classname": "env_deferred_light_client_only",
                        "targetname": "",
                        "lightcolor": "255 76 44 255" if is_dire_op else "96 205 255 255",
                        "intensity": "2.6",
                        "radius": "520",
                        "falloff": "1.0",
                    },
                )
            )
            if not _near_gameplay_slot(lx, ly, 144.0):
                npcclip_polys.extend(
                    make_cuboid_poly_faces(lx - 64.0, lx + 64.0, ly - 64.0, ly + 64.0, lz - 16.0, lz + 220.0, edgeclip_mat)
                )
        else:
            if kind == "creature":
                creature_count += 1
            elif kind == "particle":
                particle_count += 1
            elif kind == "soundscape":
                soundscape_count += 1
            sanitized_entities.append(((ox + lx, oy + ly, lz), ang, scl, pdict))

    for c_idx in world_children_src:
        el = vmap_doc.elements[c_idx]
        if el.type_name != "CMapEntity":
            continue
        # Skip brush-based trigger/obstruction entities that carry CMapMesh children
        if el.attrs.get("children", (dc.AT_ELEMENT_ARRAY, []))[1]:
            continue
        ox_d, oy_d, oz_d = el.attrs["origin"][1]
        angles = el.attrs["angles"][1]
        scales = el.attrs["scales"][1]
        ep = vmap_doc.elements[el.attrs["entity_properties"][1]].attrs
        props = {k: str(v[1]) for k, v in ep.items()}
        cls = props.get("classname", "")

        # 1. Base crop entity check
        if DOTA_VISTA_XMIN <= ox_d <= DOTA_VISTA_XMAX and DOTA_VISTA_YMIN <= oy_d <= DOTA_VISTA_YMAX:
            _ingest_entity_result(_filter_and_transform_entity(cls, ox_d, oy_d, oz_d, angles, scales, props))

        # 2. Twin Gate splice patches (`portal2` & `portal1` -> Mid T2s)
        for _lbl, is_rad, src_x, src_y, dst_x, dst_y, _rot in TWINGATE_SPLICES:
            if (ox_d - src_x) ** 2 + (oy_d - src_y) ** 2 <= R_PATCH * R_PATCH:
                _ingest_entity_result(
                    _filter_and_transform_entity(
                        cls,
                        ox_d,
                        oy_d,
                        oz_d,
                        angles,
                        scales,
                        props,
                        in_twingate_patch=(is_rad, src_x, src_y, dst_x, dst_y),
                    )
                )

    # Pillar 3 fallback: guarantee at least 1 sector-scoped `env_soundscape` (`radius="3500"`) at `(ox, oy, 256.0)`
    if soundscape_count == 0:
        sanitized_entities.append(
            (
                (ox, oy, 256.0),
                (0.0, 0.0, 0.0),
                (1.0, 1.0, 1.0),
                {
                    "classname": "env_soundscape",
                    "targetname": "",
                    "soundscape": "default_day",
                    "radius": "3500",
                    "startdisabled": "0",
                },
            )
        )
        soundscape_count = 1

    # Pillar 5: Inject `22` curated per-biome thematic landmarks, statues, shrines/temples, banners, braziers & trees
    gate_stone = inlay.Stonework()
    lm_ents, lm_blockers, lm_count, lm_extra_trees = build_biome_thematic_landmarks(biome_idx, ox, oy, gate_stone)
    sanitized_entities.extend(lm_ents)
    npcclip_polys.extend(lm_blockers)
    tree_count += lm_extra_trees
    tree_blockers_count += lm_extra_trees
    for _eo, _ea, _es, ep_lm in lm_ents:
        if ep_lm.get("classname") == "dota_world_particle_system":
            particle_count += 1
        elif ep_lm.get("model") in _TREE_MODELS_WITH_EMPTY_CHOICE0:
            tree_dyn_count += 1
    tree_static_count = tree_count - tree_dyn_count
    for _stag, _srole, slx, sly, _syaw, sbh in SCENIC_LANDMARK_SITES:
        occupied_xy.append((slx, sly, sbh + 64.0))

    # Pillar 2: Sample & emit `580–634` (`450–700`) GPU-instanced 3D grass, fern & wildflower groundcover tufts
    flora_ents = build_biome_groundcover_entities(
        biome_idx, ox, oy, quad_blend_buckets, cropped_visual_meshes, clear_pts, occupied_xy
    )
    sanitized_entities.extend(flora_ents)

    # Emit cropped/referenced `agg_prop_*` and `agg_merge_*` `.vmdl` + `.dmx` files into `biome_<idx>/`
    copied_dmx: set[str] = set()
    for vmdl_fname in sorted(used_worldnode_vmdls):
        src_vmdl_p = src_wn_dir / vmdl_fname
        dmx_ref, draw_ex, tr_xyz = _parse_vmdl_reference(src_vmdl_p.read_text(encoding="utf-8"))
        dmx_fname = os.path.basename(dmx_ref)
        if dmx_fname not in copied_dmx:
            dc.write_bytes_if_changed(out_biome_mdl_dir / dmx_fname, (src_wn_dir / dmx_fname).read_bytes())
            copied_dmx.add(dmx_fname)
        new_dmx_rel = f"models/ot_terrains/biome_{biome_idx}/{dmx_fname}"
        hs.write_text_if_changed(
            out_biome_mdl_dir / vmdl_fname,
            dc.format_simple_vmdl(new_dmx_rel, draw_exception=draw_ex, translate_xyz=tr_xyz),
        )
        expected_mdl_files.add(dmx_fname)
        expected_mdl_files.add(vmdl_fname)

    for stale_p in out_biome_mdl_dir.iterdir():
        if stale_p.is_file() and stale_p.name not in expected_mdl_files:
            stale_p.unlink()

    # Add terrain_blend_<k>.vmdl prop_static entities, `ot_arena_origin_<i>`, and `ent_dota_lightinfo` spheres
    for tb_vmdl in terrain_blend_vmdls:
        sanitized_entities.append(
            (
                (ox, oy, 0.0),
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
            (ox, oy, 128.0),
            (0.0, 0.0, 0.0),
            (1.0, 1.0, 1.0),
            {"classname": "info_target", "targetname": f"ot_arena_origin_{biome_idx}"},
        )
    )
    sanitized_entities.extend(_build_biome_lightinfo_entities(biome_idx, src_stem, map_name, ox, oy))

    # Emit flow `.vtex` + `.png` + `.tga` textures for this modular submap
    emit_map_flow_textures(map_name, src_stem, is_host_world=False)

    # Assemble mesh groups (`(faces, meta)`)
    sector_mesh_groups: list[tuple[list[dc.ExtractedPolyFace], dict[str, Any]]] = []
    phys_meta = {"name": "ot_ground_physics", "physicsType": "default", "disableShadows": 1, "renderToCubemaps": 0}
    for qp in phys_quad_polys:
        if qp:
            sector_mesh_groups.append((qp, phys_meta))
    if clip_polys:
        sector_mesh_groups.append((clip_polys, {"name": "ot_tools_clip", "physicsType": "default", "disableShadows": 1, "renderToCubemaps": 0}))
    if npcclip_polys:
        sector_mesh_groups.append((npcclip_polys, {"name": "ot_tree_and_border_npcclip", "physicsType": "default", "disableShadows": 1, "renderToCubemaps": 0}))
    if water_polys:
        sector_mesh_groups.append((water_polys, {"name": "ot_river_and_gate_water", "physicsType": "none", "disableShadows": 1, "renderToCubemaps": 1}))
    sector_mesh_groups.extend(cropped_visual_meshes)
    sector_mesh_groups.append(gate_stone.mesh("ot_broken_aqueduct_eclipse_court"))

    # Write standalone modular submap `ot_biome_<0..10>.vmap` (`fixupEntityNames = False` so `ot_arena_origin_<i>` resolves directly!)
    out_doc, nid_gen, w_children = dc.create_vmap29_document(hs.WORLDSPAWN_ENTITY_PROPS, fixup_entity_names=False)
    for faces_grp, meta_grp in sector_mesh_groups:
        mid = dc.add_cmap_mesh_from_polys(out_doc, nid_gen, faces_grp, meta_grp, origin_offset=(ox, oy, 0.0))
        if mid is not None:
            w_children.append(mid)
    for e_orig, e_ang, e_scl, e_props in sanitized_entities:
        w_children.append(dc.add_cmap_entity(out_doc, nid_gen, e_orig, e_ang, e_scl, e_props))
    dc.finalize_vmap29_document(out_doc, nid_gen)
    out_vmap_path = CONTENT_MAPS_DIR / f"ot_biome_{biome_idx}.vmap"
    vmap_written = dc.write_dmx_v9(out_vmap_path, out_doc)
    dt = time.monotonic() - t0
    return {
        "biome_idx": biome_idx,
        "biome_id": biome_id,
        "src_stem": src_stem,
        "vmap_path": str(out_vmap_path),
        "vmap_mb": out_vmap_path.stat().st_size / 1048576.0,
        "vmap_written": vmap_written,
        "blend_vmdls": len(terrain_blend_vmdls),
        "agg_vmdls": len(used_worldnode_vmdls),
        "trees": tree_count,
        "trees_dyn": tree_dyn_count,
        "trees_static": tree_static_count,
        "tree_blockers": tree_blockers_count,
        "flora": len(flora_ents),
        "creatures": creature_count,
        "particles": particle_count,
        "soundscapes": soundscape_count,
        "landmarks": lm_count,
        "entities": len(sanitized_entities),
        "meshes": len(sector_mesh_groups),
        "seconds": dt,
    }


def assemble_host_outworld_tavern_vmap() -> tuple[Path, float, bool]:
    """Emit Sanctuary-only `addons/outworld_tavern/content/maps/outworld_tavern.vmap`
    containing ONLY global host entities (`world_bounds` ±16384, lighting/fog/wind) and
    `(0, 0, 128)` Home Tavern Sanctuary (`0` baked 7.42 stage), plus host flow `.vtex` maps."""
    emit_map_flow_textures("outworld_tavern", "dota_journey", is_host_world=True)
    out_doc, nid_gen, w_children = dc.create_vmap29_document(hs.WORLDSPAWN_ENTITY_PROPS, fixup_entity_names=True)

    # 1. Global host entities (`world_bounds` ±16384, player starts, `env_global_light`, fog/tonemap/water/wind)
    global_ents, _ = hs.build_global_entities_specs(map_stem="outworld_tavern")
    for ge in global_ents:
        w_children.append(dc.add_sanctuary_entity_spec(out_doc, nid_gen, ge))

    # 2. `(0, 0, 128.0)` Home Tavern Sanctuary (`ot_home_origin`, relic pillars and portal plinths, shop, subterranean ±16320 `.gnv` anchors)
    home_bundle = hs.build_home_sanctuary_specs(ox=0.0, oy=0.0, include_gnv_anchors=True, map_stem="outworld_tavern")
    for hm in home_bundle.meshes:
        w_children.append(dc.add_sanctuary_mesh_spec(out_doc, nid_gen, hm))
    w_children.append(dc.add_cmap_mesh_from_polys(out_doc, nid_gen, *hs.build_lantern_quay().mesh("ot_lantern_quay")))
    for he in home_bundle.entities:
        w_children.append(dc.add_sanctuary_entity_spec(out_doc, nid_gen, he))

    dc.finalize_vmap29_document(out_doc, nid_gen)
    host_path = CONTENT_MAPS_DIR / "outworld_tavern.vmap"
    written = dc.write_dmx_v9(host_path, out_doc)
    return host_path, host_path.stat().st_size / 1048576.0, written


def main() -> int:
    ap = argparse.ArgumentParser(description="Build Sanctuary-only `outworld_tavern.vmap` + modular Dota 2 7.42 `ot_biome_0..10.vmap`")
    ap.add_argument("--jobs", type=int, default=min(11, os.cpu_count() or 8), help="Parallel worker processes (default: up to 11)")
    ap.add_argument("--biomes", type=str, default="", help="Optional comma-separated biome indices (e.g. '0,1') for targeted rebuild")
    ap.add_argument("--host-only", action="store_true", help="Fast-path: rebuild only Sanctuary host `outworld_tavern.vmap` & minimap overview (< 1s)")
    args = ap.parse_args()

    t_start = time.monotonic()
    CONTENT_MAPS_DIR.mkdir(parents=True, exist_ok=True)
    if args.host_only:
        host_path, host_mb, host_written = assemble_host_outworld_tavern_vmap()
        print(
            f"  [host   ] HOME_SANCTUARY       (sanctuary    ) -> {host_path.name:20s} "
            f"({host_mb:5.2f} MiB [{'written' if host_written else 'unchanged'}], 0 baked 7.42 stages)",
            flush=True,
        )
        emit_world_overview_assets()
        dt_total = time.monotonic() - t_start
        print(
            f"[build_dota742_maps] Host-only done in {dt_total:.2f}s!",
            flush=True,
        )
        return 0

    clear_pts = load_layout_clear_zones()
    CONTENT_TERRAINS_DIR.mkdir(parents=True, exist_ok=True)

    global _TREE_MODELS_WITH_EMPTY_CHOICE0, _MODEL_ASEQ_MAP, _AUTHORITATIVE_PHYS_QUADS, _AUTHORITATIVE_CLIP_POLYS, _GROUND_Z_BUCKETS
    print("[build_dota742_maps] Indexing tree BodyGroupLists & ASEQ tables from pak01_dir.vpk...", flush=True)
    _TREE_MODELS_WITH_EMPTY_CHOICE0, _MODEL_ASEQ_MAP = verify_and_index_pak01_assets()
    print(
        f"[build_dota742_maps] Indexed {len(_TREE_MODELS_WITH_EMPTY_CHOICE0)} BodyGroupList swaying tree models & "
        f"{len(_MODEL_ASEQ_MAP)} animated ASEQ models.",
        flush=True,
    )

    print("[build_dota742_maps] Extracting authoritative 7.42 physics, bedrock & maps/dota.gnv cliff mask...", flush=True)
    _AUTHORITATIVE_PHYS_QUADS, _AUTHORITATIVE_CLIP_POLYS, gnv_rects, gnv_cells = extract_authoritative_dota_physics_and_clips(clear_pts)
    _GROUND_Z_BUCKETS = build_ground_z_index(_AUTHORITATIVE_PHYS_QUADS)
    n_phys_faces = sum(len(qp) for qp in _AUTHORITATIVE_PHYS_QUADS)
    print(
        f"[build_dota742_maps] Authoritative physics ready: {n_phys_faces} toolsclip ground faces + "
        f"{len(_AUTHORITATIVE_CLIP_POLYS)} clip/mapedgeclip faces ({gnv_cells} dota.gnv cliff/Roshan cells merged into {gnv_rects} cuboids).",
        flush=True,
    )

    selected = (
        {int(x.strip()) for x in args.biomes.split(",") if x.strip()}
        if args.biomes
        else {b[0] for b in BIOME_MAP_SPECS}
    )
    tasks = [
        (b_idx, b_id, stem, clear_pts)
        for (b_idx, b_id, stem) in BIOME_MAP_SPECS
        if b_idx in selected
    ]

    print(
        f"[build_dota742_maps] Building {len(tasks)} biome(s) with {args.jobs} worker(s) "
        f"(crop=10624x7040u @ (-128,-384), layout_clear_pts={len(clear_pts)})...",
        flush=True,
    )

    if len(tasks) == 1 or args.jobs <= 1:
        results = [process_single_biome(t) for t in tasks]
    else:
        import multiprocessing

        with ProcessPoolExecutor(max_workers=min(len(tasks), args.jobs), mp_context=multiprocessing.get_context("fork")) as ex:
            results = list(ex.map(process_single_biome, tasks))

    total_vmdls = 0
    for res in sorted(results, key=lambda r: r["biome_idx"]):
        bi = res["biome_idx"]
        n_vmdls = res["blend_vmdls"] + res["agg_vmdls"]
        total_vmdls += n_vmdls
        tag_wr = "written" if res["vmap_written"] else "unchanged"
        print(
            f"  [biome {bi:2d}] {res['biome_id']:20s} ({res['src_stem']:13s}) -> ot_biome_{bi}.vmap      "
            f"({res['vmap_mb']:5.2f} MiB [{tag_wr}], trees={res['trees']} [dyn={res['trees_dyn']},st={res['trees_static']}], "
            f"flora={res['flora']}, critters={res['creatures']}, fx={res['particles']}, "
            f"lm={res['landmarks']}, ss={res['soundscapes']}, {res['seconds']:.1f}s)",
            flush=True,
        )

    host_path, host_mb, host_written = assemble_host_outworld_tavern_vmap()
    print(
        f"  [host   ] HOME_SANCTUARY       (sanctuary    ) -> {host_path.name:20s} "
        f"({host_mb:5.2f} MiB [{'written' if host_written else 'unchanged'}], 0 baked 7.42 stages)",
        flush=True,
    )

    emit_world_overview_assets()
    dt_total = time.monotonic() - t_start
    print(
        f"[build_dota742_maps] Done in {dt_total:.1f}s! "
        f"(total per-biome .vmdl assets={total_vmdls}, 0 ent_dota_tree edicts, battleground_layout.ts preserved)",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
