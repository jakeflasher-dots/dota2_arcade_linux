"""Shared pure-stdlib Source 2 map texture, cuboid, spatial ground-Z, and hash helpers."""
from __future__ import annotations

import math
import struct

from . import dmx_v9_codec as dc

_GROUND_Z_BUCKETS: dict[tuple[int, int], list[dc.ExtractedPolyFace]] = {}


def smoothstep(e0: float, e1: float, x: float) -> float:
    if e1 == e0:
        return 0.0 if x < e0 else 1.0
    t = max(0.0, min(1.0, (x - e0) / (e1 - e0)))
    return t * t * (3.0 - 2.0 * t)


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


def _mix32(h: int) -> int:
    h = (h ^ (h >> 16)) * 0x85EBCA6B & 0xFFFFFFFF
    h = (h ^ (h >> 13)) * 0xC2B2AE35 & 0xFFFFFFFF
    return (h ^ (h >> 16)) & 0xFFFFFFFF


def build_ground_z_index(phys_quads: list[list[dc.ExtractedPolyFace]]) -> dict[tuple[int, int], list[dc.ExtractedPolyFace]]:
    """Build a `256u` spatial bucket index over ground quads (excluding any `Z <= -1.5u` bedrock slab)."""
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
