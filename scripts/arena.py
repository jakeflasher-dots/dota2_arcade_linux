#!/usr/bin/env python3
"""Self-contained Source 2 VMAP 29 court & material generator for Stamina Lab (`stamina_lab.vmap`).

Imports shared Source 2 map helpers (`dmx_v9_codec`, `home_sanctuary_vmap`, `map_helpers`)
from `arcade_linux.mapgen` at build time with zero runtime cross-addon dependencies.
"""

from __future__ import annotations

import math
from pathlib import Path
import struct
import sys
from typing import Any
import zlib

ADDON_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = ADDON_DIR.parents[1]
if str(REPO_ROOT / "src") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "src"))

from arcade_linux.mapgen import dmx_v9_codec as dc
from arcade_linux.mapgen import home_sanctuary_vmap as hs
from arcade_linux.mapgen import map_helpers as dota_maps
import court as court_art
from garden import add_garden

COURT_TEXTURES = {
    "arena_slate_floor": "court_rain_wide.png",
    "arena_court_trim": "court_trim.png",
    "arena_temple_craft": "temple_craft.png",
    "arena_glazed_tiles": "temple_craft.png",
    "arena_pond": "temple_pond.png",
    "lair_fossils": "lair_fossils.png",
}

FORBIDDEN_ENTITY_CLASSES: frozenset[str] = frozenset(
    {
        "ent_dota_tree",
        "light_omni",
        "light_omni2",
        "light_spot",
        "light_ortho",
        "light_barn",
        "light_environment",
        "env_deferred_light",
        "env_deferred_light_client_only",
    }
)


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def encode_png_rgba(width: int, height: int, rgba: bytes | bytearray) -> bytes:
    """Encode an uncompressed-filter RGBA8 PNG using Python stdlib only."""
    if len(rgba) != width * height * 4:
        raise ValueError(f"PNG buffer length mismatch: expected {width * height * 4}, got {len(rgba)}")
    rows = bytearray()
    stride = width * 4
    for y in range(height):
        rows.append(0)
        off = y * stride
        rows.extend(rgba[off : off + stride])
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(rows), level=6)
    return b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")


def _clamp_u8(v: float) -> int:
    iv = int(round(v))
    return 0 if iv < 0 else (255 if iv > 255 else iv)


def _hash2(ix: int, iy: int, seed: int) -> float:
    n = (ix * 374761393 + iy * 668265263 + seed * 1442695041) & 0xFFFFFFFF
    n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
    n = n ^ (n >> 16)
    return (n & 0xFFFF) / 65535.0


def _tile_noise(u: float, v: float, period: int, seed: int, *, rows: int | None = None) -> float:
    rows = rows or period
    fx = (u * period) % period
    fy = (v * rows) % rows
    x0 = int(math.floor(fx)) % period
    y0 = int(math.floor(fy)) % rows
    x1 = (x0 + 1) % period
    y1 = (y0 + 1) % rows
    tx = fx - math.floor(fx)
    ty = fy - math.floor(fy)
    sx = tx * tx * (3.0 - 2.0 * tx)
    sy = ty * ty * (3.0 - 2.0 * ty)
    a = _hash2(x0, y0, seed)
    b = _hash2(x1, y0, seed)
    c = _hash2(x0, y1, seed)
    d = _hash2(x1, y1, seed)
    return (a * (1.0 - sx) + b * sx) * (1.0 - sy) + (c * (1.0 - sx) + d * sx) * sy


def _make_slate_normal(size: int = 256) -> bytes:
    """Independent, subtle mineral relief over the single slate painting."""
    heights = [
        _tile_noise(x / size, y / size, 22, 31) * 0.31
        + _tile_noise(x / size, y / size, 79, 73) * 0.15
        + _tile_noise(x / size, y / size, 103, 91) * 0.07
        for y in range(size)
        for x in range(size)
    ]
    normal = bytearray()
    for y in range(size):
        for x in range(size):
            gx = heights[y * size + (x + 1) % size] - heights[y * size + (x - 1) % size]
            gy = heights[(y + 1) % size * size + x] - heights[(y - 1) % size * size + x]
            normal.extend(_clamp_u8(127.5 * (v + 1)) for v in hs._norm3(-gx, gy, 1.0))
            normal.append(255)
    return encode_png_rgba(size, size, normal)


def _make_wetness_mask(size: int = 256) -> bytes:
    """Match the painted ring in the packed texture, including its non-square aspect."""
    cx, cy = court_art.INLAY_CENTER
    rx, ry = court_art.INLAY_RADII
    pixels = bytearray()
    for j in range(size):
        v = (j + .5) / size
        for i in range(size):
            u = (i + .5) / size
            radius = math.hypot((u - cx) / rx, (v - cy) / ry)
            noise = _tile_noise(u, v, 21, 39) - 0.5
            metal = max(0.0, 1 - abs(radius - .865) * 7)
            water = min(1.0, max(0.0, (radius + noise * .22 - 1) * 4.7))
            strength = _clamp_u8(33 + 110 * metal + 139 * water + 38 * noise)
            pixels.extend((strength, strength, strength, 255))
    return encode_png_rgba(size, size, pixels)


def _make_cedar_texture(size: int = 128) -> bytes:
    """Dark iron-oxide lacquer with an exposed cedar grain."""
    rgba = bytearray()
    for y in range(size):
        v = y / size
        for x in range(size):
            u = x / size
            warp = 0.08 * _tile_noise(u, v, 4, 73)
            fiber = _tile_noise(u, v + warp, 6, 37, rows=76)
            knots = _tile_noise(u, v, 8, 41)
            grain = 42 * (knots - 0.5) + 52 * (fiber - 0.5)
            rgba.extend((_clamp_u8(126 + grain), _clamp_u8(52 + grain * 0.63), _clamp_u8(36 + grain * 0.46), 255))
    return encode_png_rgba(size, size, rgba)


def _make_brass_texture(size: int = 128) -> bytes:
    """Muted brushed antique brass texture for narrow court rings."""
    rgba = bytearray(size * size * 4)
    for y in range(size):
        v = y / size
        for x in range(size):
            u = x / size
            brush = (_tile_noise(u, v, 8, 101, rows=64) - 0.5) * 18.0
            patina = (_tile_noise(u, v, 8, 211) - 0.5) * 14.0
            idx = (y * size + x) * 4
            rgba[idx] = _clamp_u8(162.0 + brush + patina * 0.8)
            rgba[idx + 1] = _clamp_u8(134.0 + brush * 0.85 + patina * 0.7)
            rgba[idx + 2] = _clamp_u8(76.0 + brush * 0.55 + patina * 0.4)
            rgba[idx + 3] = 255
    return encode_png_rgba(size, size, rgba)


def _make_stone_step_texture(size: int = 256) -> bytes:
    """Layered stone grain on the lanterns, posts, roofs and stair faces."""
    rgba = bytearray(size * size * 4)
    for y in range(size):
        v = y / size
        for x in range(size):
            u = x / size
            warp = _tile_noise(u, v, 5, 109) - 0.5
            bed = _tile_noise(u, v + .17 * warp, 10, 307, rows=38) - .5
            grit = _tile_noise(u, v, 66, 401) - .5
            flecks = _hash2(x, y, 309) - .5
            grain = 30 * warp + 37 * bed + 31 * grit + 19 * flecks
            idx = (y * size + x) * 4
            rgba[idx] = _clamp_u8(89 + grain)
            rgba[idx + 1] = _clamp_u8(98 + grain)
            rgba[idx + 2] = _clamp_u8(108 + grain - 12 * warp)
            rgba[idx + 3] = 255
    return encode_png_rgba(size, size, rgba)


def _make_lantern_texture(size: int = 128) -> bytes:
    """Warm amber fullbright lantern pane with dark frame border."""
    rgba = bytearray(size * size * 4)
    for y in range(size):
        ny = abs((y + 0.5) / size * 2.0 - 1.0)
        for x in range(size):
            nx = abs((x + 0.5) / size * 2.0 - 1.0)
            edge = max(nx, ny)
            idx = (y * size + x) * 4
            if edge > 0.86:
                rgba[idx] = 52
                rgba[idx + 1] = 44
                rgba[idx + 2] = 38
                rgba[idx + 3] = 255
            else:
                glow = max(0.0, 1.0 - math.hypot(nx * 0.86, ny * 0.84))
                fiber = (_hash2(x, y, 81) - 0.5) * 13.0
                rib = 0.73 if y % 13 < 2 else 1.0
                rgba[idx] = _clamp_u8((230 + 60 * glow + fiber) * rib)
                rgba[idx + 1] = _clamp_u8((131 + 108 * glow + fiber) * rib)
                rgba[idx + 2] = _clamp_u8((48 + 123 * glow + fiber) * rib)
                rgba[idx + 3] = 255
    return encode_png_rgba(size, size, rgba)


def ensure_arena_materials(addon_dir: Path) -> list[Path]:
    """Emit self-contained `content/materials/stamina_lab/arena_*.{png,vmat}` files."""
    mat_dir = addon_dir / "content" / "materials" / "stamina_lab"
    mat_dir.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []

    for source in COURT_TEXTURES.values():
        if not (mat_dir / source).is_file():
            raise ValueError(f"Missing authored court texture {mat_dir / source}")
    textures: list[tuple[str, bytes]] = [
        ("arena_cedar_color.png", _make_cedar_texture()),
        ("arena_slate_floor_normal.png", _make_slate_normal()),
        ("arena_slate_floor_refl.png", _make_wetness_mask()),
        ("arena_brass_inlay_color.png", _make_brass_texture(128)),
        ("arena_stone_step_color.png", _make_stone_step_texture()),
        ("arena_lantern_color.png", _make_lantern_texture(128)),
    ]
    for filename, payload in textures:
        p = mat_dir / filename
        dc.write_bytes_if_changed(p, payload)
        written.append(p)

    # Derive the VMAT filenames from the same material list the map compiler expects.
    surface_sources = {
        **COURT_TEXTURES,
        "arena_cedar": "arena_cedar_color.png",
        "arena_brass_inlay": "arena_brass_inlay_color.png",
        "arena_stone_step": "arena_stone_step_color.png",
        "arena_lantern": "arena_lantern_color.png",
        "fortress_lens": "",
    }
    for stem, texture in surface_sources.items():
        fields = {
            "shader": "global_lit_simple.vfx",
            "F_PAINT_VERTEX_COLORS": "1",
            "F_SPECULAR": "0",
            "g_vColorTint": "[1.000000 1.000000 1.000000 0.000000]",
            "TextureColor": f"materials/stamina_lab/{texture}",
        }
        if stem == "arena_slate_floor":
            fields.update(
                F_NORMAL_MAP="1",
                F_SPECULAR="1",
                g_flBumpStrength="0.54",
                g_flSpecularBloom="0.0",
                g_flSpecularIntensity="0.64",
                TextureReflectance="materials/stamina_lab/arena_slate_floor_refl.png",
                TextureNormal="materials/stamina_lab/arena_slate_floor_normal.png",
            )
        elif stem == "fortress_lens":
            fields.update(F_FULLBRIGHT="1", TextureColor="[1.0 1.0 1.0 1.0]")
        elif stem == "arena_brass_inlay":
            fields.update(F_SPECULAR="1", g_flSpecularIntensity="1.25", g_flSpecularBloom="0.0",
                          TextureReflectance="[0.32 0.32 0.32 0.0]")
        elif stem in ("arena_lantern", "arena_temple_craft"):
            fields["F_FULLBRIGHT"] = "1"
        lines = ["// Generated by addons/stamina_lab/scripts/arena.py", '"Layer0"', "{"]
        lines.extend(f'\t"{key}"\t\t"{value}"' for key, value in fields.items())
        if stem == "arena_slate_floor":
            lines.extend(['\t"Attributes"', "\t{", '\t\t"dota.nav.walkable"\t"1"', "\t}"])
        lines.extend(["}", ""])
        p = mat_dir / f"{stem}.vmat"
        hs.write_text_if_changed(p, "\n".join(lines))
        written.append(p)
    return written


def _add_court_clip(
    meshes: list[hs.SanctuaryMeshSpec],
    *,
    inner_hx: float,
    inner_hy: float,
    band_w: float,
    z_min: float,
    z_max: float,
    material: str,
) -> None:
    """Append four non-overlapping rectangular ring bars framing `[-inner_hx..+inner_hx] x [-inner_hy..+inner_hy]`."""
    outer_hx = inner_hx + band_w
    outer_hy = inner_hy + band_w
    bars = (
        ("west", (-outer_hx, -outer_hy, z_min), (-inner_hx, +outer_hy, z_max)),
        ("east", (+inner_hx, -outer_hy, z_min), (+outer_hx, +outer_hy, z_max)),
        ("south", (-inner_hx, -outer_hy, z_min), (+inner_hx, -inner_hy, z_max)),
        ("north", (-inner_hx, +inner_hy, z_min), (+inner_hx, +outer_hy, z_max)),
    )
    for label, b_min, b_max in bars:
        meshes.append(
            hs.make_box_mesh_spec(
                b_min,
                b_max,
                material,
                physics_type="default",
                tex_world_size=128.0,
                disable_shadows=1,
                render_to_cubemaps=0,
                tag=f"sl_court_clip_{label}",
            )
        )


def _fmt_vec3(v: list[float] | tuple[float, float, float]) -> str:
    return f"{float(v[0]):g} {float(v[1]):g} {float(v[2]):g}"


def _build_lightinfo_kv(arena: dict[str, Any]) -> dict[str, str]:
    lighting = arena["lighting"]
    materials = arena["materials"]
    sun_dir = _fmt_vec3(lighting["global_angles"])
    color = str(lighting["global_color"])
    key_scale = f"{float(lighting['global_lightscale']):.2f}"
    amb_color = str(lighting["ambient_color_1"])
    amb_scale = f"{float(lighting['ambient_scale_1']):.2f}"
    spec_color = str(lighting["specular_color"])
    sky_mat = str(materials["skybox"])
    fow_dark = f"{float(lighting['fow_darkness']):g}"

    kv: dict[str, str] = {
        "targetname": "sl_lightinfo",
        "inner_radius": "2600",
        "outer_radius": "4400",
        "weather_type": "0",
        "height_fog_type": "0",
        "height_fog_max_z": "64.0",
        "height_fog_falloff": "1.0",
    }
    for period in ("day", "night"):
        kv[f"color_{period}"] = color
        kv[f"light_scale_{period}"] = key_scale
        kv[f"ambient_color_{period}"] = amb_color
        kv[f"ambient_scale_{period}"] = amb_scale
        kv[f"shadow_color_{period}"] = "92 104 122 255"
        kv[f"shadow_secondary_color_{period}"] = "108 118 134 255"
        kv[f"shadow_scale_{period}"] = "0.75"
        kv[f"shadow_ground_scale_{period}"] = "0.75"
        kv[f"specular_color_{period}"] = spec_color
        kv[f"specular_power_{period}"] = f"{float(lighting['specular_power']):g}"
        kv[f"light_direction_{period}"] = sun_dir
        kv[f"ambient_direction_{period}"] = "0 120 0"
        kv[f"specular_direction_{period}"] = sun_dir
        kv[f"fog_color_{period}"] = lighting["mist_color"]
        kv[f"fog_start_{period}"] = str(lighting["mist_start"]) if lighting["mist_opacity"] else "14000"
        kv[f"fog_end_{period}"] = str(lighting["mist_end"]) if lighting["mist_opacity"] else "15000"
        kv[f"fow_darkess_{period}"] = fow_dark
        kv[f"skybox_material_{period}"] = sky_mat
        kv[f"skybox_tint_color_{period}"] = "178 198 224 255"
        kv[f"height_fog_color_{period}"] = "36 44 58 0"
        kv[f"height_fog_density_{period}"] = "0"
    return kv


def _lair_light(arena: dict[str, Any]) -> dict[str, str]:
    # Inherit zero height-fog density for both periods. A negative fog
    # ceiling covered the entire lair, including the high ground. Local
    # mist emitters at the falls and cliff faces supply the spray.
    props = _build_lightinfo_kv(arena)
    props.update(targetname="sl_chasm", inner_radius="2840", outer_radius="3600",
                 height_fog_textureopacity=f"maps/{arena['map']['name']}/fog_opacity_map.vtex",
                 fog_flow_map_texture=f"maps/{arena['map']['name']}/fog_flow_map.vtex",
                 water_flow_map_texture=f"maps/{arena['map']['name']}/water_flow_map.vtex")
    for period in ("day", "night"):
        # Midlane's grazing blue reflections and overhead daylight are local
        # to the highlands. Keep the two lamp-lit stages on their own rig.
        props.update({f"color_{period}": "216 208 207 255", f"light_scale_{period}": "5",
                      f"light_direction_{period}": "66 0 0", f"ambient_direction_{period}": "0 23 0",
                      f"ambient_color_{period}": "63 144 169 255", f"ambient_scale_{period}": "5",
                      f"shadow_color_{period}": "230 175 177 255", f"shadow_scale_{period}": "1",
                      f"shadow_secondary_color_{period}": "230 175 177 255", f"shadow_ground_scale_{period}": "1",
                      f"specular_color_{period}": "81 196 232 255", f"specular_power_{period}": "-1",
                      f"specular_direction_{period}": "64 283 0",
                      f"fog_color_{period}": "83 129 148", f"fog_start_{period}": "1510",
                      f"fog_end_{period}": "3080"})
    return props


def _add_fields(doc, ids, children, arena, stages, entities, meshes) -> None:
    """Keep authoring coordinates portable and translate each island once at bake time."""
    from fortress_carnival import add_fortress
    from lair_highlands import add_lair

    for name, builder in (("fortress", add_fortress), ("lair", add_lair)):
        stage = stages[name]
        offset = stage["offset"]
        local_entities, local_meshes = [], []
        if name == "lair":
            local_entities.append(hs.make_entity_spec("ent_dota_lightinfo", (0, 0, 320), _lair_light(arena)))
        indices = builder(doc, ids, arena, stage, local_entities, local_meshes)
        for idx in indices:
            mesh = doc.elements[idx]
            if mesh.type_name != "CMapMesh":
                raise ValueError(f"{name} returned a non-mesh node")
            t, (x, y, z) = mesh.attrs["origin"]
            mesh.attrs["origin"] = (t, (x+offset, y, z))
        children.extend(indices)
        for obj in [*local_entities, *local_meshes]:
            x, y, z = obj.origin
            obj.origin = (x+offset, y, z)
        entities.extend(local_entities)
        meshes.extend(local_meshes)


def build_arena_vmap(arena: dict[str, Any], stages: dict, addon_dir: Path = ADDON_DIR) -> Path:
    """Generate arena materials, flow textures, and binary DMX v9 `stamina_lab.vmap`."""
    from lair_streams import flow_texture

    ensure_arena_materials(addon_dir)

    map_cfg = arena["map"]
    court = arena["court"]
    anchors = arena["anchors"]
    holding = arena["holding"]
    lighting = arena["lighting"]
    materials = arena["materials"]

    map_name = str(map_cfg["name"])
    grid_limit = float(map_cfg["grid_limit"])
    floor_z = float(map_cfg["floor_z"])
    slab_t = float(map_cfg["slab_thickness"])

    hx = 0.5 * float(court["width"])
    hy = 0.5 * float(court["height"])
    clip_t = float(court["clip_wall_thickness"])
    clip_h = float(court["clip_wall_height"])

    mat_stone = str(materials["stone"])
    mat_clip = str(materials["clip"])
    mat_sky = str(materials["skybox"])

    meshes: list[hs.SanctuaryMeshSpec] = []
    entities: list[hs.SanctuaryEntitySpec] = []

    # The art pass owns the floor, illuminated curb caps, rails and lanterns.
    # Only the sealed slab and these edge clips can affect the grid.
    _add_court_clip(
        meshes,
        inner_hx=hx,
        inner_hy=hy,
        band_w=clip_t,
        z_min=floor_z - slab_t,
        z_max=floor_z + clip_h,
        material=mat_clip,
    )

    # Solid ground under the decorative pond keeps all five spawn points on
    # a separate nav island. Only the walkable top needs the floor attribute.
    hcx, hcy, hcz = (float(holding["center"][0]), float(holding["center"][1]), float(holding["center"][2]))
    hhx = 0.5 * float(holding["width"])
    hhy = 0.5 * float(holding["height"])
    meshes.append(
        hs.make_box_mesh_spec(
            (hcx - hhx, hcy - hhy, hcz - slab_t),
            (hcx + hhx, hcy + hhy, hcz),
            materials["floor"],
            mat_stone,
            physics_type="default",
            disable_shadows=1,
            render_to_cubemaps=0,
            tex_world_size=256.0,
            tag="sl_holding_floor",
        )
    )
    for label, b_min, b_max in (
        (
            "west",
            (hcx - hhx - clip_t, hcy - hhy - clip_t, hcz - slab_t),
            (hcx - hhx, hcy + hhy + clip_t, hcz + clip_h),
        ),
        (
            "east",
            (hcx + hhx, hcy - hhy - clip_t, hcz - slab_t),
            (hcx + hhx + clip_t, hcy + hhy + clip_t, hcz + clip_h),
        ),
        ("south", (hcx - hhx, hcy - hhy - clip_t, hcz - slab_t), (hcx + hhx, hcy - hhy, hcz + clip_h)),
        ("north", (hcx - hhx, hcy + hhy, hcz - slab_t), (hcx + hhx, hcy + hhy + clip_t, hcz + clip_h)),
    ):
        meshes.append(
            hs.make_box_mesh_spec(
                b_min,
                b_max,
                mat_clip,
                physics_type="default",
                disable_shadows=1,
                render_to_cubemaps=0,
                tag=f"sl_holding_clip_{label}",
            )
        )

    # Dota allocates the visibility grid from the compiled host at map load.
    # One shared native camera extent keeps the illustrated overview registered.
    # Leave at least two terrain tiles outside every walkable highland.
    span = math.ceil(max(abs(c["offset"]) + c["width"]/2 + 256 for c in stages.values()) / 512) * 512
    overview = f"materials/overviews/{map_name}"
    if not all((addon_dir / "content" / f"{overview}.{ext}").is_file() for ext in ("vmat", "png")):
        raise ValueError(f"{map_name} needs both a minimap texture and a material")
    hs.write_text_if_changed(addon_dir / "game" / "resource" / "overviews" / f"{map_name}.txt",
                             f"{map_name}\n{{\n\tmaterial {overview}.vmat\n"
                             f"\tpos_x {-span}\n\tpos_y {span}\n\tscale {span*2/1024:.3f}\n}}\n")
    wb_min, wb_max = (-span, -span, hcz - slab_t), (span, span, 256 + clip_h)
    mm_min, mm_max = (-span, -span, floor_z), (span, span, floor_z)

    hold_hero = tuple(float(x) for x in holding["hold_hero"])
    east_pos = tuple(float(x) for x in anchors["east"])
    west_pos = tuple(float(x) for x in anchors["west"])
    cam_mid = tuple(float(x) for x in anchors["camera_mid"])

    entities.extend(
        [
            hs.make_entity_spec(
                "world_bounds", (0.0, 0.0, 0.0),
                {"min": _fmt_vec3(wb_min), "max": _fmt_vec3(wb_max)}
            ),
            hs.make_entity_spec("dota_minimap_boundary", mm_min, {}),
            hs.make_entity_spec("dota_minimap_boundary", mm_max, {}),
            hs.make_entity_spec(
                "info_player_start_goodguys",
                (hold_hero[0], hold_hero[1], hold_hero[2] + 8.0),
                {"Disabled": "0"},
            ),
            hs.make_entity_spec(
                "info_player_start_dota",
                (hold_hero[0], hold_hero[1], hold_hero[2] + 8.0),
                {"Disabled": "0"},
            ),
            hs.make_entity_spec(
                "info_player_start_badguys",
                (east_pos[0], east_pos[1], east_pos[2] + 8.0),
                {"Disabled": "0"},
                angles=(0.0, 180.0, 0.0),
            ),
            hs.make_entity_spec("ent_dota_game_events", (0.0, 0.0, floor_z + 16.0), {}),
            hs.make_entity_spec(
                "env_global_light",
                (0.0, 0.0, floor_z + 112.0),
                {
                    "StartDisabled": "0",
                    "ambientangles": "0 120 0",
                    "color": str(lighting["global_color"]),
                    "lightscale": f"{float(lighting['global_lightscale']):g}",
                    "ambientcolor1": str(lighting["ambient_color_1"]),
                    "ambientscale1": f"{float(lighting['ambient_scale_1']):g}",
                    "ambientcolor2": str(lighting["ambient_color_2"]),
                    "ambientscale2": f"{float(lighting['ambient_scale_2']):g}",
                    "ambientcolor3": str(lighting["ambient_color_2"]),
                    "groundscale": "0.65",
                    "specularangles": _fmt_vec3(lighting["global_angles"]),
                    "specularpower": f"{float(lighting['specular_power']):g}",
                    "specularcolor": str(lighting["specular_color"]),
                    "fov": "5",
                    "nearz": "4",
                    "enableshadows": "1",
                    "fow_darkness": f"{float(lighting['fow_darkness']):g}",
                    "dota_no_clouds": "0",
                    "texturename": "materials/effects/light_clouds_00.vtex",
                    "cloudscale": "6500",
                    "cloud1speed": "38",
                    "cloud1direction": "0 327 0",
                    "cloud2speed": "24",
                    "cloud2direction": "0 312 0",
                    "height_fog_textureopacity": f"maps/{map_name}/fog_opacity_map.vtex",
                    "fog_flow_map_texture": f"maps/{map_name}/fog_flow_map.vtex",
                    "water_flow_map_texture": f"maps/{map_name}/water_flow_map.vtex",
                    "height_fog_exclusion_height_bias": f"{floor_z:g}",
                },
                angles=(
                    float(lighting["global_angles"][0]),
                    float(lighting["global_angles"][1]),
                    float(lighting["global_angles"][2]),
                ),
            ),
            hs.make_entity_spec("ent_dota_lightinfo", (0.0, 0.0, floor_z + 64.0), _build_lightinfo_kv(arena)),
            hs.make_entity_spec(
                "env_fog_controller",
                (0.0, 128.0, floor_z + 112.0),
                {
                    "spawnflags": "1",
                    "fogenable": "1" if lighting["mist_opacity"] else "0",
                    "fogblend": "0",
                    "use_angles": "0",
                    "fogcolor": lighting["mist_color"] + " 255",
                    "fogcolor2": lighting["mist_color"] + " 255",
                    "fogdir": "1 0 0",
                    "fogstart": str(lighting["mist_start"]),
                    "fogend": str(lighting["mist_end"]),
                    "fogmaxdensity": str(lighting["mist_opacity"]),
                    "fogexponent": "1.0",
                    "farz": "14000",
                    "HDRColorScale": "1.0",
                },
            ),
            hs.make_entity_spec(
                "env_tonemap_controller",
                (0.0, -128.0, floor_z + 112.0),
                {
                    "targetname": "sl_tonemap",
                    "master": "1",
                    "MinExposure": "1.0",
                    "MaxExposure": "1.0",
                    "percent_bright_pixels": "-1.0",
                    "percent_target": "-1.0",
                    "rate": "2.0",
                },
            ),
            hs.make_entity_spec(
                "water_lod_control",
                (0.0, 256.0, floor_z + 112.0),
                {"cheapwaterstartdistance": "10000", "cheapwaterenddistance": "20000"},
            ),
            hs.make_entity_spec(
                "env_wind",
                (0.0, -256.0, floor_z + 112.0),
                {
                    "minwind": "4",
                    "maxwind": "10",
                    "windradius": "-1",
                    "mingust": "12",
                    "maxgust": "20",
                    "mingustdelay": "15",
                    "maxgustdelay": "30",
                    "gustduration": "3",
                    "gustdirchange": "15",
                },
            ),
        ]
    )

    named_targets: list[tuple[str, tuple[float, float, float], tuple[float, float, float]]] = [
        ("sl_west", west_pos, (0.0, 0.0, 0.0)),
        ("sl_east", east_pos, (0.0, 180.0, 0.0)),
        ("sl_camera_mid", cam_mid, (0.0, 0.0, 0.0)),
        ("sl_hold_hero", hold_hero, (0.0, 0.0, 0.0)),
        ("sl_hold_cmd_m", tuple(float(x) for x in holding["hold_cmd_m"]), (0.0, 0.0, 0.0)),
        ("sl_hold_cmd_r", tuple(float(x) for x in holding["hold_cmd_r"]), (0.0, 0.0, 0.0)),
        ("sl_hold_ene_m", tuple(float(x) for x in holding["hold_ene_m"]), (0.0, 180.0, 0.0)),
        ("sl_hold_ene_r", tuple(float(x) for x in holding["hold_ene_r"]), (0.0, 180.0, 0.0)),
    ]
    for targetname, pos, ang in named_targets:
        entities.append(hs.make_entity_spec("info_target", pos, {"targetname": targetname}, angles=ang))

    add_garden(entities, arena)

    worldspawn_props = dict(hs.WORLDSPAWN_ENTITY_PROPS)
    worldspawn_props["skyname"] = mat_sky
    doc, ids, children = dc.create_vmap29_document(worldspawn_props, fixup_entity_names=True)
    children.extend(court_art.add_court(doc, ids, arena))
    _add_fields(doc, ids, children, arena, stages, entities, meshes)

    # Reject unsafe geometry and entity classes before serialization.
    for ent in entities:
        if ent.classname in FORBIDDEN_ENTITY_CLASSES:
            raise ValueError(f"arena.py emitted forbidden entity class {ent.classname!r}")
        for axis, coord in zip(("x", "y", "z"), ent.origin):
            if abs(coord) >= grid_limit:
                raise ValueError(f"Entity {ent.classname!r} {axis}={coord} exceeds ±{grid_limit}")
    for m in meshes:
        ox, oy, oz = m.origin
        for px, py, pz in m.positions:
            for axis, coord in (("x", ox + px), ("y", oy + py), ("z", oz + pz)):
                if abs(coord) >= grid_limit:
                    raise ValueError(f"Mesh {m.tag!r} vertex {axis}={coord} exceeds ±{grid_limit}")

    for m in meshes:
        children.append(dc.add_sanctuary_mesh_spec(doc, ids, m))
    for ent in entities:
        children.append(dc.add_sanctuary_entity_spec(doc, ids, ent))
    dc.finalize_vmap29_document(doc, ids)

    maps_dir = addon_dir / "content" / "maps"
    vmap_path = maps_dir / f"{map_name}.vmap"
    dc.write_dmx_v9(vmap_path, doc)

    # Keep the height-fog mask black across every island, including the
    # lair. The river current has its own independent texture.
    tex_dir = maps_dir / map_name
    for tex_stem, rgba_pixel in (
        ("fog_opacity_map", bytes((0, 0, 0, 255))),
        ("fog_flow_map", bytes((128, 128, 0, 255))),
        ("water_flow_map", bytes((128, 128, 0, 255))),
    ):
        pixels = rgba_pixel * (128 * 128)
        tga_bytes = (flow_texture(stages["lair"]["offset"], span, stages["fortress"]["offset"])
                     if tex_stem == "water_flow_map"
                     else dota_maps.encode_tga_rgba(128, 128, pixels))
        dc.write_bytes_if_changed(tex_dir / f"{tex_stem}.tga", tga_bytes)
        hs.write_text_if_changed(tex_dir / f"{tex_stem}.vtex", dota_maps.format_map_vtex(map_name, tex_stem))

    return vmap_path
