#!/usr/bin/env python3
"""Pure-Python Binary DMX v9 (`model 22` `.dmx` & `vmap 29` `.vmap`) Reader, Clipper & Writer.

Supports:
  1. Lossless binary DMX v9 (`<!-- dmx encoding binary 9 format ... -->`) parsing & serialization
     with zero-copy packed byte arrays for bulk float/int/vector streams (`< 0.7s` on 233 MiB `.vmap`).
  2. `DmeModel` / `DmeVertexData` `.dmx` extraction, spatial AABB & circle clipping/excision,
     rigid 2D `SO(2)` rotation + 3D translation + smooth Z-remap, multi-`DmeFaceSet` merging,
     and `binary 9 format model 22` `.dmx` + ModelDoc28 `.vmdl` emission.
  3. `CMapMesh` (`CDmePolygonMesh`) half-edge decoding, Sutherland-Hodgman AABB clipping & circle
     excision/extraction, rigid 2D `SO(2)` rotation + 3D translation + smooth Z-remap, automatic
     non-manifold edge & pinch-vertex splitting, and `binary 9 format vmap 29` serialization
     (compatible with both `s2v` `.vmap` elements and `home_sanctuary_vmap` specs).
"""
from __future__ import annotations

from dataclasses import dataclass, field
import math
from pathlib import Path
import struct
from typing import Any, Callable
import uuid

# Binary DMX v9 attribute type codes (`1..16` scalars, `33..48` arrays = `32 + base_type`)
AT_ELEMENT = 1
AT_INT = 2
AT_FLOAT = 3
AT_BOOL = 4
AT_STRING = 5
AT_VOID = 6
AT_TIME = 7
AT_COLOR = 8
AT_VECTOR2 = 9
AT_VECTOR3 = 10
AT_VECTOR4 = 11
AT_QANGLE = 12
AT_QUATERNION = 13
AT_VMATRIX = 14
AT_UINT64 = 15
AT_UINT8 = 16

AT_ELEMENT_ARRAY = 33
AT_INT_ARRAY = 34
AT_STRING_ARRAY = 37
AT_VECTOR2_ARRAY = 41
AT_VECTOR3_ARRAY = 42
AT_VECTOR4_ARRAY = 43

SCALAR_FORMATS: dict[int, tuple[str, int]] = {
    AT_INT: ("<i", 4),
    AT_FLOAT: ("<f", 4),
    AT_BOOL: ("<B", 1),
    AT_TIME: ("<i", 4),
    AT_COLOR: ("4B", 4),
    AT_VECTOR2: ("<2f", 8),
    AT_VECTOR3: ("<3f", 12),
    AT_VECTOR4: ("<4f", 16),
    AT_QANGLE: ("<3f", 12),
    AT_QUATERNION: ("<4f", 16),
    AT_VMATRIX: ("<16f", 64),
    AT_UINT64: ("<Q", 8),
    AT_UINT8: ("<B", 1),
}

DMX_UUID_NS = uuid.UUID("6c9a5e31-42f0-4a89-9d72-18f40e719c2a")


def det_guid_bytes(tag: str) -> bytes:
    """Generate a deterministic 16-byte DMX element GUID."""
    return uuid.uuid5(DMX_UUID_NS, tag).bytes_le


def write_bytes_if_changed(path: Path, payload: bytes) -> bool:
    """Write binary payload to `path` only when bytes differ from disk."""
    if path.is_file() and path.stat().st_size == len(payload) and path.read_bytes() == payload:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(payload)
    return True


@dataclass
class DmxElement:
    """Single DMX v9 element: `(type_name, name, guid_16b, attrs)` where `attrs[k] = (atype, val)`.

    For numeric array types (`atype > 32` and `base_type in SCALAR_FORMATS`), `val` is stored as a
    packed `(count, raw_bytes)` tuple for fast zero-overhead parsing and serialization.
    """

    type_name: str
    name: str
    guid: bytes
    attrs: dict[str, tuple[int, Any]] = field(default_factory=dict)


@dataclass
class DmxDocument:
    """Complete binary DMX v9 document (`model 22`, `vmap 29`, `vmap 40`, etc.)."""

    encoding_name: str
    encoding_ver: int
    format_name: str
    format_ver: int
    prefix_elements: list[dict[str, tuple[int, Any]]] = field(default_factory=list)
    elements: list[DmxElement] = field(default_factory=list)

    def add_element(
        self,
        type_name: str,
        name: str = "",
        attrs: dict[str, tuple[int, Any]] | None = None,
        guid: bytes | None = None,
    ) -> int:
        idx = len(self.elements)
        g = guid if guid is not None else det_guid_bytes(f"{self.format_name}:{idx}:{type_name}:{name}")
        self.elements.append(DmxElement(type_name=type_name, name=name, guid=g, attrs=dict(attrs or {})))
        return idx


# =============================================================================================
# 1. Binary DMX v9 Reader & Writer
# =============================================================================================
def read_dmx_v9(path_or_bytes: Path | str | bytes) -> DmxDocument:
    """Parse a binary DMX v9 file or byte buffer into a `DmxDocument`."""
    data = path_or_bytes if isinstance(path_or_bytes, (bytes, bytearray)) else Path(path_or_bytes).read_bytes()
    nul = data.index(b"\x00", 0, 160)
    header_str = data[:nul].decode("ascii").strip()
    # Header form: <!-- dmx encoding binary 9 format vmap 29 -->
    parts = header_str.replace("<!--", "").replace("-->", "").split()
    if len(parts) < 6 or parts[0] != "dmx" or parts[1] != "encoding" or parts[4] != "format":
        raise ValueError(f"Invalid DMX header: {header_str!r}")
    enc_name = parts[2]
    enc_ver = int(parts[3])
    fmt_name = parts[5]
    fmt_ver = int(parts[6])
    if enc_name != "binary" or enc_ver != 9:
        raise ValueError(f"Unsupported DMX encoding {enc_name} {enc_ver} (expected binary 9)")

    pos = nul + 1
    (n_prefix,) = struct.unpack_from("<i", data, pos)
    pos += 4
    strings: list[str] = []

    def read_cstr() -> str:
        nonlocal pos
        end = data.index(b"\x00", pos)
        s = data[pos:end].decode("utf-8", errors="surrogateescape")
        pos = end + 1
        return s

    def read_attr_value(atype: int, in_prefix: bool) -> Any:
        nonlocal pos
        if atype == AT_ELEMENT:
            (idx,) = struct.unpack_from("<i", data, pos)
            pos += 4
            if idx == -2:
                return ("ext", read_cstr())
            return idx
        if atype == AT_STRING:
            if in_prefix:
                return read_cstr()
            (sidx,) = struct.unpack_from("<i", data, pos)
            pos += 4
            return strings[sidx] if sidx >= 0 else ""
        if atype == AT_VOID:
            (blen,) = struct.unpack_from("<i", data, pos)
            pos += 4
            b = data[pos : pos + blen]
            pos += blen
            return b
        if atype in SCALAR_FORMATS:
            fmt, sz = SCALAR_FORMATS[atype]
            val = struct.unpack_from(fmt, data, pos)
            pos += sz
            return val[0] if len(val) == 1 else val
        if atype > 32:
            base_t = atype - 32
            (cnt,) = struct.unpack_from("<i", data, pos)
            pos += 4
            if base_t == AT_STRING:
                return [read_cstr() for _ in range(cnt)]
            if base_t == AT_ELEMENT:
                out_el: list[Any] = []
                for _ in range(cnt):
                    (idx,) = struct.unpack_from("<i", data, pos)
                    pos += 4
                    if idx == -2:
                        out_el.append(("ext", read_cstr()))
                    else:
                        out_el.append(idx)
                return out_el
            if base_t == AT_VOID:
                out_v: list[bytes] = []
                for _ in range(cnt):
                    (blen,) = struct.unpack_from("<i", data, pos)
                    pos += 4
                    out_v.append(data[pos : pos + blen])
                    pos += blen
                return out_v
            if base_t in SCALAR_FORMATS:
                _, sz = SCALAR_FORMATS[base_t]
                nbytes = cnt * sz
                raw = data[pos : pos + nbytes]
                pos += nbytes
                return (cnt, raw)
        raise ValueError(f"Unsupported DMX v9 attribute type {atype} at offset {pos}")

    prefix_elements: list[dict[str, tuple[int, Any]]] = []
    for _ in range(n_prefix):
        (na,) = struct.unpack_from("<i", data, pos)
        pos += 4
        pattrs: dict[str, tuple[int, Any]] = {}
        for _ in range(na):
            aname = read_cstr()
            atype = data[pos]
            pos += 1
            pattrs[aname] = (atype, read_attr_value(atype, True))
        prefix_elements.append(pattrs)

    (n_strings,) = struct.unpack_from("<i", data, pos)
    pos += 4
    strings = [read_cstr() for _ in range(n_strings)]

    (n_elements,) = struct.unpack_from("<i", data, pos)
    pos += 4
    elements: list[DmxElement] = []
    for _ in range(n_elements):
        ti, ni = struct.unpack_from("<ii", data, pos)
        pos += 8
        guid = data[pos : pos + 16]
        pos += 16
        elements.append(DmxElement(type_name=strings[ti], name=strings[ni], guid=guid))

    for el in elements:
        (na,) = struct.unpack_from("<i", data, pos)
        pos += 4
        attrs: dict[str, tuple[int, Any]] = {}
        for _ in range(na):
            (ani,) = struct.unpack_from("<i", data, pos)
            pos += 4
            atype = data[pos]
            pos += 1
            attrs[strings[ani]] = (atype, read_attr_value(atype, False))
        el.attrs = attrs

    if pos != len(data):
        raise ValueError(f"DMX v9 trailing bytes: parsed {pos} of {len(data)}")

    return DmxDocument(
        encoding_name=enc_name,
        encoding_ver=enc_ver,
        format_name=fmt_name,
        format_ver=fmt_ver,
        prefix_elements=prefix_elements,
        elements=elements,
    )


def pack_int_array(vals: list[int] | tuple[int, ...]) -> tuple[int, bytes]:
    n = len(vals)
    return (n, struct.pack(f"<{n}i", *vals) if n else b"")


def pack_vec2_array(vals: list[tuple[float, float]]) -> tuple[int, bytes]:
    n = len(vals)
    if not n:
        return (0, b"")
    flat: list[float] = []
    for x, y in vals:
        flat.extend((x, y))
    return (n, struct.pack(f"<{2 * n}f", *flat))


def pack_vec3_array(vals: list[tuple[float, float, float]]) -> tuple[int, bytes]:
    n = len(vals)
    if not n:
        return (0, b"")
    flat: list[float] = []
    for x, y, z in vals:
        flat.extend((x, y, z))
    return (n, struct.pack(f"<{3 * n}f", *flat))


def pack_vec4_array(vals: list[tuple[float, float, float, float]]) -> tuple[int, bytes]:
    n = len(vals)
    if not n:
        return (0, b"")
    flat: list[float] = []
    for x, y, z, w in vals:
        flat.extend((x, y, z, w))
    return (n, struct.pack(f"<{4 * n}f", *flat))


def unpack_int_array(packed: tuple[int, bytes]) -> list[int]:
    cnt, raw = packed
    return list(struct.unpack(f"<{cnt}i", raw)) if cnt else []


def unpack_vec2_array(packed: tuple[int, bytes]) -> list[tuple[float, float]]:
    cnt, raw = packed
    return [struct.unpack_from("<2f", raw, i * 8) for i in range(cnt)]


def unpack_vec3_array(packed: tuple[int, bytes]) -> list[tuple[float, float, float]]:
    cnt, raw = packed
    return [struct.unpack_from("<3f", raw, i * 12) for i in range(cnt)]


def unpack_vec4_array(packed: tuple[int, bytes]) -> list[tuple[float, float, float, float]]:
    cnt, raw = packed
    return [struct.unpack_from("<4f", raw, i * 16) for i in range(cnt)]


def to_dmx_Bytes(doc: DmxDocument) -> bytes:
    """Serialize a `DmxDocument` into exact binary DMX v9 bytes."""
    str_to_idx: dict[str, int] = {}
    strings: list[str] = []

    def intern(s: str) -> int:
        idx = str_to_idx.get(s)
        if idx is None:
            idx = len(strings)
            str_to_idx[s] = idx
            strings.append(s)
        return idx

    # Pre-intern all element header & body strings in deterministic order
    for el in doc.elements:
        intern(el.type_name)
        intern(el.name)
    for el in doc.elements:
        for k, (at, val) in el.attrs.items():
            intern(k)
            if at == AT_STRING:
                intern(val)

    def enc_cstr(s: str) -> bytes:
        return s.encode("utf-8", errors="surrogateescape") + b"\x00"

    def write_attr_value(out: bytearray, atype: int, val: Any, in_prefix: bool) -> None:
        if atype == AT_ELEMENT:
            if isinstance(val, tuple) and len(val) == 2 and val[0] == "ext":
                out.extend(struct.pack("<i", -2))
                out.extend(enc_cstr(val[1]))
            else:
                out.extend(struct.pack("<i", int(val)))
            return
        if atype == AT_STRING:
            if in_prefix:
                out.extend(enc_cstr(val))
            else:
                out.extend(struct.pack("<i", intern(val)))
            return
        if atype == AT_VOID:
            b = bytes(val)
            out.extend(struct.pack("<i", len(b)))
            out.extend(b)
            return
        if atype in SCALAR_FORMATS:
            fmt, _ = SCALAR_FORMATS[atype]
            if isinstance(val, (tuple, list)):
                out.extend(struct.pack(fmt, *val))
            else:
                out.extend(struct.pack(fmt, val))
            return
        if atype > 32:
            base_t = atype - 32
            if base_t == AT_STRING:
                out.extend(struct.pack("<i", len(val)))
                for s in val:
                    out.extend(enc_cstr(s))
                return
            if base_t == AT_ELEMENT:
                out.extend(struct.pack("<i", len(val)))
                for item in val:
                    if isinstance(item, tuple) and len(item) == 2 and item[0] == "ext":
                        out.extend(struct.pack("<i", -2))
                        out.extend(enc_cstr(item[1]))
                    else:
                        out.extend(struct.pack("<i", int(item)))
                return
            if base_t == AT_VOID:
                out.extend(struct.pack("<i", len(val)))
                for b in val:
                    bb = bytes(b)
                    out.extend(struct.pack("<i", len(bb)))
                    out.extend(bb)
                return
            if base_t in SCALAR_FORMATS:
                fmt, sz = SCALAR_FORMATS[base_t]
                if isinstance(val, tuple) and len(val) == 2 and isinstance(val[1], (bytes, bytearray, memoryview)):
                    cnt, raw = val
                    out.extend(struct.pack("<i", cnt))
                    out.extend(raw)
                else:
                    cnt = len(val)
                    out.extend(struct.pack("<i", cnt))
                    for item in val:
                        if isinstance(item, (tuple, list)):
                            out.extend(struct.pack(fmt, *item))
                        else:
                            out.extend(struct.pack(fmt, item))
                return
        raise ValueError(f"Unsupported DMX v9 write attribute type {atype}")

    out = bytearray()
    hdr = f"<!-- dmx encoding {doc.encoding_name} {doc.encoding_ver} format {doc.format_name} {doc.format_ver} -->\n\x00"
    out.extend(hdr.encode("ascii"))

    # Prefix elements
    out.extend(struct.pack("<i", len(doc.prefix_elements)))
    for pattrs in doc.prefix_elements:
        out.extend(struct.pack("<i", len(pattrs)))
        for k, (at, val) in pattrs.items():
            out.extend(enc_cstr(k))
            out.append(at)
            write_attr_value(out, at, val, True)

    # String table
    out.extend(struct.pack("<i", len(strings)))
    for s in strings:
        out.extend(enc_cstr(s))

    # Element headers
    out.extend(struct.pack("<i", len(doc.elements)))
    for el in doc.elements:
        out.extend(struct.pack("<ii", str_to_idx[el.type_name], str_to_idx[el.name]))
        out.extend(el.guid)

    # Element bodies
    for el in doc.elements:
        out.extend(struct.pack("<i", len(el.attrs)))
        for k, (at, val) in el.attrs.items():
            out.extend(struct.pack("<iB", str_to_idx[k], at))
            write_attr_value(out, at, val, False)

    return bytes(out)


def write_dmx_v9(path: Path | str, doc: DmxDocument) -> bool:
    return write_bytes_if_changed(Path(path), to_dmx_Bytes(doc))


# =============================================================================================
# 2. Rigid 2D `SO(2)` + 3D Geometry Math & Sutherland-Hodgman Polygon Clipping
# =============================================================================================
def rotate_xy(x: float, y: float, cos_t: float, sin_t: float) -> tuple[float, float]:
    return (x * cos_t - y * sin_t, x * sin_t + y * cos_t)


def rotate_vec3_z(v: tuple[float, float, float], cos_t: float, sin_t: float) -> tuple[float, float, float]:
    return (v[0] * cos_t - v[1] * sin_t, v[0] * sin_t + v[1] * cos_t, v[2])


def rotate_vec4_xyz_z(
    v: tuple[float, float, float, float], cos_t: float, sin_t: float
) -> tuple[float, float, float, float]:
    return (v[0] * cos_t - v[1] * sin_t, v[0] * sin_t + v[1] * cos_t, v[2], v[3])


def rotate_qangle_yaw(angles: tuple[float, float, float], deg: float) -> tuple[float, float, float]:
    """Rotate Source 2 `QAngle(pitch, yaw, roll)` around world Z by `deg` (`Rz(yaw) Ry(pitch) Rx(roll)`)."""
    yaw = (angles[1] + deg) % 360.0
    if yaw > 180.0:
        yaw -= 360.0
    return (angles[0], yaw, angles[2])


def _lerp_tuple(a: tuple[float, ...], b: tuple[float, ...], t: float) -> tuple[float, ...]:
    om = 1.0 - t
    return tuple(om * x + t * y for x, y in zip(a, b))


def _norm3(x: float, y: float, z: float) -> tuple[float, float, float]:
    ln = math.sqrt(x * x + y * y + z * z)
    if ln < 1e-8:
        return (0.0, 0.0, 1.0)
    return (x / ln, y / ln, z / ln)


def clip_polygon_halfplane(
    poly: list[tuple[tuple[float, float, float], dict[str, Any]]],
    nx: float,
    ny: float,
    offset: float,
) -> list[tuple[tuple[float, float, float], dict[str, Any]]]:
    """Clip a 3D polygon with per-corner interpolated attributes to `nx * x + ny * y >= offset`."""
    n = len(poly)
    if n < 3:
        return []
    dists = [nx * p[0][0] + ny * p[0][1] - offset for p in poly]
    if all(d >= -1e-5 for d in dists):
        return poly
    if all(d < -1e-5 for d in dists):
        return []

    out: list[tuple[tuple[float, float, float], dict[str, Any]]] = []
    for i in range(n):
        j = (i + 1) % n
        p_a, attr_a = poly[i]
        p_b, attr_b = poly[j]
        da = dists[i]
        db = dists[j]
        in_a = da >= -1e-5
        in_b = db >= -1e-5
        if in_a:
            out.append((p_a, attr_a))
        if in_a != in_b:
            denom = da - db
            t = 0.0 if abs(denom) < 1e-9 else max(0.0, min(1.0, da / denom))
            ip = (
                p_a[0] + t * (p_b[0] - p_a[0]),
                p_a[1] + t * (p_b[1] - p_a[1]),
                p_a[2] + t * (p_b[2] - p_a[2]),
            )
            iattr: dict[str, Any] = {}
            for k, va in attr_a.items():
                vb = attr_b[k]
                if k == "normal":
                    nx_l, ny_l, nz_l = _lerp_tuple(va, vb, t)
                    iattr[k] = _norm3(nx_l, ny_l, nz_l)
                elif k == "tangent":
                    tx_l, ty_l, tz_l, tw_l = _lerp_tuple(va, vb, t)
                    tnx, tny, tnz = _norm3(tx_l, ty_l, tz_l)
                    iattr[k] = (tnx, tny, tnz, va[3])
                else:
                    iattr[k] = _lerp_tuple(va, vb, t)
            out.append((ip, iattr))
    return out if len(out) >= 3 else []


def clip_polygon_aabb_xy(
    poly: list[tuple[tuple[float, float, float], dict[str, Any]]],
    xmin: float,
    xmax: float,
    ymin: float,
    ymax: float,
) -> list[tuple[tuple[float, float, float], dict[str, Any]]]:
    """Sutherland-Hodgman clip a 3D polygon to `[xmin, xmax] x [ymin, ymax]`."""
    res = clip_polygon_halfplane(poly, +1.0, 0.0, xmin)
    if not res:
        return []
    res = clip_polygon_halfplane(res, -1.0, 0.0, -xmax)
    if not res:
        return []
    res = clip_polygon_halfplane(res, 0.0, +1.0, ymin)
    if not res:
        return []
    return clip_polygon_halfplane(res, 0.0, -1.0, -ymax)


def clip_polygon_octagon_in(
    poly: list[tuple[tuple[float, float, float], dict[str, Any]]],
    cx: float,
    cy: float,
    radius: float,
    n_sides: int = 16,
) -> list[tuple[tuple[float, float, float], dict[str, Any]]]:
    """Clip a 3D polygon to the interior of a regular `n_sides`-gon inscribed around `(cx, cy, radius)`."""
    res = poly
    step = 2.0 * math.pi / n_sides
    for k in range(n_sides):
        ang = (k + 0.5) * step
        nx = -math.cos(ang)
        ny = -math.sin(ang)
        # Point (cx + r*cos(ang), cy + r*sin(ang)) satisfies nx*x + ny*y = nx*cx + ny*cy - r
        off = nx * cx + ny * cy - radius
        res = clip_polygon_halfplane(res, nx, ny, off)
        if not res:
            return []
    return res


def excise_polygon_circle_xy(
    poly: list[tuple[tuple[float, float, float], dict[str, Any]]],
    cx: float,
    cy: float,
    radius: float,
    n_sides: int = 16,
) -> list[list[tuple[tuple[float, float, float], dict[str, Any]]]]:
    """Subtract a regular `n_sides`-gon hole `(cx, cy, radius)` from convex/planar polygon `poly`,
    returning 0..N exterior sub-polygons with zero overlap and zero T-gap."""
    # Quick accept / reject
    r_max_sq = 0.0
    r_min_sq = float("inf")
    for (px, py, _), _ in poly:
        dsq = (px - cx) ** 2 + (py - cy) ** 2
        if dsq > r_max_sq:
            r_max_sq = dsq
        if dsq < r_min_sq:
            r_min_sq = dsq
    if r_max_sq <= radius * radius * 0.96:
        return []
    # Check polygon bbox vs circle bbox
    xs = [p[0][0] for p in poly]
    ys = [p[0][1] for p in poly]
    if max(xs) < cx - radius or min(xs) > cx + radius or max(ys) < cy - radius or min(ys) > cy + radius:
        return [poly]

    pieces: list[list[tuple[tuple[float, float, float], dict[str, Any]]]] = []
    rem = poly
    step = 2.0 * math.pi / n_sides
    for k in range(n_sides):
        ang = (k + 0.5) * step
        ux = math.cos(ang)
        uy = math.sin(ang)
        # Exterior half-plane: ux*(x - cx) + uy*(y - cy) >= radius  <=>  ux*x + uy*y >= ux*cx + uy*cy + radius
        bound = ux * cx + uy * cy + radius
        outside_piece = clip_polygon_halfplane(rem, ux, uy, bound)
        if len(outside_piece) >= 3:
            pieces.append(outside_piece)
        # Keep interior remainder: -ux*x - uy*y >= -bound
        rem = clip_polygon_halfplane(rem, -ux, -uy, -bound)
        if not rem:
            break
    return pieces


# =============================================================================================
# 3. `DmeModel` / `DmeVertexData` (`model 22` `.dmx`) Mesh Extraction & Emission
# =============================================================================================
STREAM_UNPACKERS: dict[int, tuple[Callable[[tuple[int, bytes]], list[Any]], Callable[[list[Any]], tuple[int, bytes]]]] = {
    AT_VECTOR2_ARRAY: (unpack_vec2_array, pack_vec2_array),
    AT_VECTOR3_ARRAY: (unpack_vec3_array, pack_vec3_array),
    AT_VECTOR4_ARRAY: (unpack_vec4_array, pack_vec4_array),
}


@dataclass
class DmeExtractedSubmesh:
    vertex_format: tuple[str, ...]
    stream_types: dict[str, int]
    # material_path -> list of polygons, each polygon is list of `(pos_xyz, attr_dict)`
    mat_polygons: dict[str, list[list[tuple[tuple[float, float, float], dict[str, Any]]]]]


_S2V_MULTIBLEND_VEC4_REMAP: dict[str, str] = {
    "texcoord$3": "VertexPaintTintColor$0",
    "texcoord$1": "VertexPaintBlendParams$0",
    "texcoord$2": "VertexPaintBlendParams1$0",
}


def extract_dme_model_submeshes(doc: DmxDocument) -> list[DmeExtractedSubmesh]:
    """Extract all `DmeMesh` submeshes and their full vertex streams from a `model 22` `.dmx`.

    Canonicalizes `s2v` `ModelExtract` `multiblend.vfx` `AT_VECTOR4_ARRAY` streams
    (`texcoord$3` -> `VertexPaintTintColor$0`, `texcoord$1` -> `VertexPaintBlendParams$0`,
    `texcoord$2` -> `VertexPaintBlendParams1$0`) whenever the canonical target is absent.
    """
    results: list[DmeExtractedSubmesh] = []
    for el in doc.elements:
        if el.type_name != "DmeMesh":
            continue
        cur_idx = el.attrs["currentState"][1]
        if cur_idx < 0:
            continue
        vdata = doc.elements[cur_idx]
        raw_vfmt = tuple(vdata.attrs["vertexFormat"][1])
        if "position$0" not in raw_vfmt:
            continue

        canon_vfmt: list[str] = []
        stream_types: dict[str, int] = {}
        stream_vals: dict[str, list[Any]] = {}
        stream_indices: dict[str, list[int]] = {}
        for raw_sname in raw_vfmt:
            at, packed = vdata.attrs[raw_sname]
            sname = raw_sname
            if at == AT_VECTOR4_ARRAY and raw_sname in _S2V_MULTIBLEND_VEC4_REMAP:
                mapped = _S2V_MULTIBLEND_VEC4_REMAP[raw_sname]
                if mapped not in raw_vfmt and mapped not in stream_types:
                    sname = mapped
            canon_vfmt.append(sname)
            unpack_fn, _ = STREAM_UNPACKERS[at]
            stream_types[sname] = at
            stream_vals[sname] = unpack_fn(packed)
            idx_key = f"{raw_sname}Indices"
            if idx_key in vdata.attrs:
                stream_indices[sname] = unpack_int_array(vdata.attrs[idx_key][1])
            else:
                stream_indices[sname] = list(range(len(stream_vals[sname])))

        vfmt = tuple(canon_vfmt)
        pos_arr = stream_vals["position$0"]
        pos_idx = stream_indices["position$0"]
        other_streams = [s for s in vfmt if s != "position$0"]

        mat_polys: dict[str, list[list[tuple[tuple[float, float, float], dict[str, Any]]]]] = {}
        for fs_idx in el.attrs["faceSets"][1]:
            fs_el = doc.elements[fs_idx]
            mat_idx = fs_el.attrs["material"][1]
            mat_name = doc.elements[mat_idx].attrs["mtlName"][1]
            raw_faces = unpack_int_array(fs_el.attrs["faces"][1])
            bucket = mat_polys.setdefault(mat_name, [])
            cur_loop: list[int] = []
            for vi in raw_faces:
                if vi < 0:
                    if len(cur_loop) >= 3:
                        poly: list[tuple[tuple[float, float, float], dict[str, Any]]] = []
                        for corner in cur_loop:
                            p = pos_arr[pos_idx[corner]]
                            ad: dict[str, Any] = {}
                            for sname in other_streams:
                                key = "normal" if sname == "normal$0" else ("tangent" if sname == "tangent$0" else sname)
                                ad[key] = stream_vals[sname][stream_indices[sname][corner]]
                            poly.append((p, ad))
                        bucket.append(poly)
                    cur_loop = []
                else:
                    cur_loop.append(vi)
        results.append(DmeExtractedSubmesh(vertex_format=vfmt, stream_types=stream_types, mat_polygons=mat_polys))
    return results


def build_dme_model_dmx(
    model_name: str,
    vertex_format: tuple[str, ...],
    stream_types: dict[str, int],
    mat_polygons: dict[str, list[list[tuple[tuple[float, float, float], dict[str, Any]]]]],
) -> DmxDocument | None:
    """Build a valid `binary 9 format model 22` `DmxDocument` from triangulated/polygon `mat_polygons`."""
    # Flatten vertices (deduplicating exact `(pos, attrs)` tuples within each mesh)
    vert_map: dict[Any, int] = {}
    other_streams = [s for s in vertex_format if s != "position$0"]
    pos_list: list[tuple[float, float, float]] = []
    other_lists: dict[str, list[Any]] = {s: [] for s in other_streams}
    faceset_specs: list[tuple[str, list[int]]] = []

    for mat_name in sorted(mat_polygons.keys()):
        polys = mat_polygons[mat_name]
        if not polys:
            continue
        f_ints: list[int] = []
        for poly in polys:
            if len(poly) < 3:
                continue
            # Fan-triangulate polygons with > 3 sides for clean GPU vertex cache
            c_indices: list[int] = []
            for pos_xyz, ad in poly:
                qx = round(pos_xyz[0], 3)
                qy = round(pos_xyz[1], 3)
                qz = round(pos_xyz[2], 3)
                key_parts = [qx, qy, qz]
                for sname in other_streams:
                    ak = "normal" if sname == "normal$0" else ("tangent" if sname == "tangent$0" else sname)
                    val = ad[ak]
                    key_parts.extend(round(c, 4) for c in val)
                vkey = tuple(key_parts)
                vidx = vert_map.get(vkey)
                if vidx is None:
                    vidx = len(pos_list)
                    vert_map[vkey] = vidx
                    pos_list.append((pos_xyz[0], pos_xyz[1], pos_xyz[2]))
                    for sname in other_streams:
                        ak = "normal" if sname == "normal$0" else ("tangent" if sname == "tangent$0" else sname)
                        other_lists[sname].append(ad[ak])
                c_indices.append(vidx)
            for k in range(1, len(c_indices) - 1):
                i0, i1, i2 = c_indices[0], c_indices[k], c_indices[k + 1]
                if i0 != i1 and i1 != i2 and i2 != i0:
                    f_ints.extend((i0, i1, i2, -1))
        if f_ints:
            faceset_specs.append((mat_name, f_ints))

    if not faceset_specs or not pos_list:
        return None

    n_verts = len(pos_list)
    idx_packed = pack_int_array(list(range(n_verts)))

    doc = DmxDocument(encoding_name="binary", encoding_ver=9, format_name="model", format_ver=22)
    # Pre-create elements in exact s2v canonical order
    root_idx = doc.add_element("DmElement", "root")
    mdl_idx = doc.add_element("DmeModel", model_name)
    mdl_xf_idx = doc.add_element("DmeTransform", "", {"position": (AT_VECTOR3, (0.0, 0.0, 0.0)), "orientation": (AT_QUATERNION, (0.0, 0.0, 0.0, 1.0))})
    dag_idx = doc.add_element("DmeDag", model_name)
    dag_xf_idx = doc.add_element("DmeTransform", "", {"position": (AT_VECTOR3, (0.0, 0.0, 0.0)), "orientation": (AT_QUATERNION, (0.0, 0.0, 0.0, 1.0))})
    mesh_idx = doc.add_element("DmeMesh", model_name)

    vdata_attrs: dict[str, tuple[int, Any]] = {
        "vertexFormat": (AT_STRING_ARRAY, list(vertex_format)),
        "jointCount": (AT_INT, 0),
        "flipVCoordinates": (AT_BOOL, 0),
        "position$0": (AT_VECTOR3_ARRAY, pack_vec3_array(pos_list)),
        "position$0Indices": (AT_INT_ARRAY, idx_packed),
    }
    for sname in other_streams:
        at = stream_types[sname]
        _, pack_fn = STREAM_UNPACKERS[at]
        vdata_attrs[sname] = (at, pack_fn(other_lists[sname]))
        vdata_attrs[f"{sname}Indices"] = (AT_INT_ARRAY, idx_packed)
    vdata_idx = doc.add_element("DmeVertexData", "bind", vdata_attrs)

    fs_indices: list[int] = []
    for fs_i, (mat_name, f_ints) in enumerate(faceset_specs):
        fs_el_idx = doc.add_element("DmeFaceSet", f"fs_{fs_i}")
        mat_el_idx = doc.add_element("DmeMaterial", "material", {"mtlName": (AT_STRING, mat_name)})
        doc.elements[fs_el_idx].attrs = {
            "faces": (AT_INT_ARRAY, pack_int_array(f_ints)),
            "material": (AT_ELEMENT, mat_el_idx),
        }
        fs_indices.append(fs_el_idx)

    xflist_xf_idx = doc.add_element("DmeTransform", "", {"position": (AT_VECTOR3, (0.0, 0.0, 0.0)), "orientation": (AT_QUATERNION, (0.0, 0.0, 0.0, 1.0))})
    xflist_idx = doc.add_element("DmeTransformsList", "", {"transforms": (AT_ELEMENT_ARRAY, [xflist_xf_idx])})
    axis_idx = doc.add_element("DmeAxisSystem", "", {"upAxis": (AT_INT, 3), "forwardParity": (AT_INT, 1), "coordSys": (AT_INT, 0)})
    tags_idx = doc.add_element("DmeExportTags", "exportTags", {"source": (AT_STRING, "outworld_tavern dmx_v9_codec")})

    doc.elements[root_idx].attrs = {
        "skeleton": (AT_ELEMENT, mdl_idx),
        "model": (AT_ELEMENT, mdl_idx),
        "exportTags": (AT_ELEMENT, tags_idx),
    }
    doc.elements[mdl_idx].attrs = {
        "transform": (AT_ELEMENT, mdl_xf_idx),
        "shape": (AT_ELEMENT, -1),
        "visible": (AT_BOOL, 1),
        "children": (AT_ELEMENT_ARRAY, [dag_idx]),
        "jointList": (AT_ELEMENT_ARRAY, [mdl_idx]),
        "baseStates": (AT_ELEMENT_ARRAY, [xflist_idx]),
        "axisSystem": (AT_ELEMENT, axis_idx),
    }
    doc.elements[dag_idx].attrs = {
        "transform": (AT_ELEMENT, dag_xf_idx),
        "shape": (AT_ELEMENT, mesh_idx),
        "visible": (AT_BOOL, 1),
        "children": (AT_ELEMENT_ARRAY, []),
    }
    doc.elements[mesh_idx].attrs = {
        "visible": (AT_BOOL, 1),
        "bindState": (AT_ELEMENT, -1),
        "currentState": (AT_ELEMENT, vdata_idx),
        "baseStates": (AT_ELEMENT_ARRAY, [vdata_idx]),
        "deltaStates": (AT_ELEMENT_ARRAY, []),
        "faceSets": (AT_ELEMENT_ARRAY, fs_indices),
        "deltaStateWeights": (AT_VECTOR2_ARRAY, (0, b"")),
        "deltaStateWeightsLagged": (AT_VECTOR2_ARRAY, (0, b"")),
    }
    return doc


def format_simple_vmdl(
    dmx_rel_path: str,
    *,
    draw_exception: str | None = None,
    translate_xyz: tuple[float, float, float] | None = None,
) -> str:
    """Format a ModelDoc28 `.vmdl` referencing `dmx_rel_path`."""
    imp_block = ""
    if draw_exception:
        imp_block = (
            "\n\t\t\t\t\t\timport_filter = \n"
            "\t\t\t\t\t\t{\n"
            "\t\t\t\t\t\t\texclude_by_default = true\n"
            "\t\t\t\t\t\t\texception_list = \n"
            "\t\t\t\t\t\t\t[\n"
            f'\t\t\t\t\t\t\t\t"{draw_exception}",\n'
            "\t\t\t\t\t\t\t]\n"
            "\t\t\t\t\t\t}"
        )
    mod_block = ""
    if translate_xyz is not None:
        tx, ty, tz = translate_xyz
        mod_block = (
            "\t\t\t{\n"
            '\t\t\t\t_class = "ModelModifierList"\n'
            "\t\t\t\tchildren = \n"
            "\t\t\t\t[\n"
            "\t\t\t\t\t{\n"
            '\t\t\t\t\t\t_class = "ModelModifier_Translate"\n'
            f"\t\t\t\t\t\ttranslation = [ {tx:.6f}, {ty:.6f}, {tz:.6f} ]\n"
            "\t\t\t\t\t},\n"
            "\t\t\t\t]\n"
            "\t\t\t},\n"
        )
    return (
        "<!-- kv3 encoding:text:version{e21c7f3c-8a33-41c5-9977-a76d3a32aa0d} "
        "format:modeldoc28:version{fb63b6ca-f435-4aa0-a2c7-c66ddc651dca} -->\n"
        "{\n"
        "\trootNode = \n"
        "\t{\n"
        '\t\t_class = "RootNode"\n'
        "\t\tchildren = \n"
        "\t\t[\n"
        "\t\t\t{\n"
        '\t\t\t\t_class = "BoneMarkupList"\n'
        "\t\t\t\tchildren = [  ]\n"
        '\t\t\t\tbone_cull_type = "None"\n'
        "\t\t\t},\n"
        "\t\t\t{\n"
        '\t\t\t\t_class = "RenderMeshList"\n'
        "\t\t\t\tchildren = \n"
        "\t\t\t\t[\n"
        "\t\t\t\t\t{\n"
        '\t\t\t\t\t\t_class = "RenderMeshFile"\n'
        '\t\t\t\t\t\tname = "meshset_0"\n'
        f'\t\t\t\t\t\tfilename = "{dmx_rel_path}"{imp_block}\n'
        "\t\t\t\t\t},\n"
        "\t\t\t\t]\n"
        "\t\t\t},\n"
        f"{mod_block}"
        "\t\t]\n"
        "\t}\n"
        "}\n"
    )


# =============================================================================================
# 4. `CMapMesh` (`CDmePolygonMesh`) Half-Edge Decoder, Manifold Repair & `vmap 29` Emitter
# =============================================================================================
@dataclass
class ExtractedPolyFace:
    """Decoded polygon face from `CDmePolygonMesh` with per-corner and per-face attributes."""

    # Each corner: `(world_xyz, {"uv0":.., "uv1":.., "blend0":.., "tint":.., "normal":.., "tangent":..})`
    corners: list[tuple[tuple[float, float, float], dict[str, Any]]]
    material: str
    tex_scale: tuple[float, float]
    axis_u: tuple[float, float, float, float]
    axis_v: tuple[float, float, float, float]
    face_flags: int
    lightmap_bias: int


def extract_cmap_mesh_faces(doc: DmxDocument, cmap_mesh_idx: int) -> tuple[list[ExtractedPolyFace], dict[str, Any]]:
    """Decode a `CMapMesh` element into world-space `ExtractedPolyFace` polygons + mesh metadata."""
    cm = doc.elements[cmap_mesh_idx]
    ox, oy, oz = cm.attrs.get("origin", (AT_VECTOR3, (0.0, 0.0, 0.0)))[1]
    meta = {
        "name": cm.name,
        "tintColor": cm.attrs.get("tintColor", (AT_COLOR, (255, 255, 255, 255)))[1],
        "renderAmt": cm.attrs.get("renderAmt", (AT_INT, 255))[1],
        "physicsType": cm.attrs.get("physicsType", (AT_STRING, "default"))[1],
        "physicsGroup": cm.attrs.get("physicsGroup", (AT_STRING, ""))[1],
        "physicsInteractsAs": cm.attrs.get("physicsInteractsAs", (AT_STRING, ""))[1],
        "physicsInteractsWith": cm.attrs.get("physicsInteractsWith", (AT_STRING, ""))[1],
        "physicsInteractsExclude": cm.attrs.get("physicsInteractsExclude", (AT_STRING, ""))[1],
        "smoothingAngle": cm.attrs.get("smoothingAngle", (AT_FLOAT, 40.0))[1],
        "bakelighting": cm.attrs.get("bakelighting", (AT_BOOL, 1))[1],
        "precomputelightprobes": cm.attrs.get("precomputelightprobes", (AT_BOOL, 1))[1],
        "renderToCubemaps": cm.attrs.get("renderToCubemaps", (AT_BOOL, 1))[1],
        "disableShadows": cm.attrs.get("disableShadows", (AT_INT, 0))[1],
        "visexclude": cm.attrs.get("visexclude", (AT_BOOL, 0))[1],
        "disableHeightDisplacement": cm.attrs.get("disableHeightDisplacement", (AT_BOOL, 0))[1],
    }

    pm = doc.elements[cm.attrs["meshData"][1]]
    materials = list(pm.attrs["materials"][1])
    if not materials:
        return [], meta

    v_data_idx = unpack_int_array(pm.attrs["vertexDataIndices"][1])
    e_vert = unpack_int_array(pm.attrs["edgeVertexIndices"][1])
    e_next = unpack_int_array(pm.attrs["edgeNextIndices"][1])
    e_vdata = unpack_int_array(pm.attrs["edgeVertexDataIndices"][1])
    f_edge = unpack_int_array(pm.attrs["faceEdgeIndices"][1])
    f_data = unpack_int_array(pm.attrs["faceDataIndices"][1])

    # Vertex streams
    va = doc.elements[pm.attrs["vertexData"][1]]
    positions: list[tuple[float, float, float]] = []
    for s_idx in va.attrs["streams"][1]:
        st = doc.elements[s_idx]
        if st.attrs["semanticName"][1] == "position":
            positions = unpack_vec3_array(st.attrs["data"][1])
            break
    if not positions:
        return [], meta

    # Face-vertex streams
    fva = doc.elements[pm.attrs["faceVertexData"][1]]
    n_fva = fva.attrs["size"][1]
    uv0 = [(0.0, 0.0)] * n_fva
    uv1: list[tuple[float, float]] | None = None
    blend0: list[tuple[float, float, float, float]] | None = None
    blend1: list[tuple[float, float, float, float]] | None = None
    tint: list[tuple[float, float, float, float]] | None = None
    normals = [(0.0, 0.0, 1.0)] * n_fva
    tangents = [(1.0, 0.0, 0.0, -1.0)] * n_fva
    for s_idx in fva.attrs["streams"][1]:
        st = doc.elements[s_idx]
        sem = st.attrs["semanticName"][1]
        sem_i = st.attrs["semanticIndex"][1]
        if sem == "texcoord" and sem_i == 0:
            uv0 = unpack_vec2_array(st.attrs["data"][1])
        elif sem == "texcoord" and sem_i == 1:
            uv1 = unpack_vec2_array(st.attrs["data"][1])
        elif sem == "VertexPaintBlendParams" and sem_i == 0:
            blend0 = unpack_vec4_array(st.attrs["data"][1])
        elif sem == "VertexPaintBlendParams1" or (sem == "VertexPaintBlendParams" and sem_i == 1):
            blend1 = unpack_vec4_array(st.attrs["data"][1])
        elif sem == "VertexPaintTintColor":
            tint = unpack_vec4_array(st.attrs["data"][1])
        elif sem == "normal":
            normals = unpack_vec3_array(st.attrs["data"][1])
        elif sem == "tangent":
            tangents = unpack_vec4_array(st.attrs["data"][1])

    # Face streams
    fa = doc.elements[pm.attrs["faceData"][1]]
    n_fa = fa.attrs["size"][1]
    f_tex_scale = [(0.25, 0.25)] * n_fa
    f_axis_u = [(1.0, 0.0, 0.0, 0.0)] * n_fa
    f_axis_v = [(0.0, -1.0, 0.0, 0.0)] * n_fa
    f_mat_idx = [0] * n_fa
    f_flags = [0] * n_fa
    f_lm_bias = [0] * n_fa
    for s_idx in fa.attrs["streams"][1]:
        st = doc.elements[s_idx]
        sem = st.attrs["semanticName"][1]
        if sem == "textureScale":
            f_tex_scale = unpack_vec2_array(st.attrs["data"][1])
        elif sem == "textureAxisU":
            f_axis_u = unpack_vec4_array(st.attrs["data"][1])
        elif sem == "textureAxisV":
            f_axis_v = unpack_vec4_array(st.attrs["data"][1])
        elif sem == "materialindex":
            f_mat_idx = unpack_int_array(st.attrs["data"][1])
        elif sem == "flags":
            f_flags = unpack_int_array(st.attrs["data"][1])
        elif sem == "lightmapScaleBias":
            f_lm_bias = unpack_int_array(st.attrs["data"][1])

    faces_out: list[ExtractedPolyFace] = []
    for fi, h_start in enumerate(f_edge):
        if h_start < 0:
            continue
        corners: list[tuple[tuple[float, float, float], dict[str, Any]]] = []
        h = h_start
        guard = 0
        while True:
            v_idx = e_vert[h]
            px, py, pz = positions[v_data_idx[v_idx]]
            fvi = e_vdata[h]
            ad: dict[str, Any] = {
                "uv0": uv0[fvi],
                "normal": normals[fvi],
                "tangent": tangents[fvi],
            }
            if uv1 is not None:
                ad["uv1"] = uv1[fvi]
            if blend0 is not None:
                ad["blend0"] = blend0[fvi]
            if blend1 is not None:
                ad["blend1"] = blend1[fvi]
            if tint is not None:
                ad["tint"] = tint[fvi]
            corners.append(((ox + px, oy + py, oz + pz), ad))
            h = e_next[h]
            guard += 1
            if h == h_start or guard > 256:
                break
        if len(corners) >= 3:
            fdi = f_data[fi]
            mi = f_mat_idx[fdi]
            mat = materials[mi] if 0 <= mi < len(materials) else materials[0]
            faces_out.append(
                ExtractedPolyFace(
                    corners=corners,
                    material=mat,
                    tex_scale=f_tex_scale[fdi],
                    axis_u=f_axis_u[fdi],
                    axis_v=f_axis_v[fdi],
                    face_flags=f_flags[fdi],
                    lightmap_bias=f_lm_bias[fdi],
                )
            )
    return faces_out, meta


def _build_manifold_halfedges_from_polys(
    faces: list[ExtractedPolyFace],
) -> tuple[
    list[tuple[float, float, float]],
    list[int],
    list[int],
    list[int],
    list[int],
    list[list[int]],
    list[ExtractedPolyFace],
]:
    """Quantize shared vertices (`0.05u`), split any non-manifold edges or pinch boundary vertices,
    and build guaranteed-valid `CDmePolygonMesh` half-edge tables `(positions, v_edge, e_vert, e_next, e_face, face_hes, valid_faces)`."""
    pos_map: dict[tuple[int, int, int], int] = {}
    positions: list[tuple[float, float, float]] = []
    raw_loops: list[tuple[list[int], ExtractedPolyFace]] = []

    for pf in faces:
        loop: list[int] = []
        clean_corners: list[tuple[tuple[float, float, float], dict[str, Any]]] = []
        for p, ad in pf.corners:
            qk = (int(round(p[0] * 20.0)), int(round(p[1] * 20.0)), int(round(p[2] * 20.0)))
            vi = pos_map.get(qk)
            if vi is None:
                vi = len(positions)
                pos_map[qk] = vi
                positions.append(p)
            if not loop or loop[-1] != vi:
                loop.append(vi)
                clean_corners.append((p, ad))
        if len(loop) >= 2 and loop[0] == loop[-1]:
            loop.pop()
            clean_corners.pop()
        # Ensure unique vertices inside single polygon loop
        if len(loop) >= 3 and len(set(loop)) == len(loop):
            pf_clean = ExtractedPolyFace(
                corners=clean_corners,
                material=pf.material,
                tex_scale=pf.tex_scale,
                axis_u=pf.axis_u,
                axis_v=pf.axis_v,
                face_flags=pf.face_flags,
                lightmap_bias=pf.lightmap_bias,
            )
            raw_loops.append((loop, pf_clean))

    if not raw_loops:
        return [], [], [], [], [], [], []

    # Step 1: Detach any face whose directed edge `(a, b)` is already used, or undirected edge `{a, b}` has > 2 faces
    used_dir: set[tuple[int, int]] = set()
    undir_cnt: dict[tuple[int, int], int] = {}
    loops: list[list[int]] = []
    valid_faces: list[ExtractedPolyFace] = []
    for loop, pf in raw_loops:
        k = len(loop)
        conflict = False
        for t in range(k):
            a, b = loop[t], loop[(t + 1) % k]
            lo, hi = (a, b) if a < b else (b, a)
            if (a, b) in used_dir or undir_cnt.get((lo, hi), 0) >= 2:
                conflict = True
                break
        if conflict:
            # Detach this polygon onto fresh duplicate vertices so 0 faces are lost!
            new_loop: list[int] = []
            for v in loop:
                nv = len(positions)
                positions.append(positions[v])
                new_loop.append(nv)
            loop = new_loop
        for t in range(k):
            a, b = loop[t], loop[(t + 1) % k]
            lo, hi = (a, b) if a < b else (b, a)
            used_dir.add((a, b))
            undir_cnt[(lo, hi)] = undir_cnt.get((lo, hi), 0) + 1
        loops.append(loop)
        valid_faces.append(pf)

    # Step 2: Split pinch vertices (vertices where incident faces form > 1 edge-connected fan component)
    # Note: Two faces f1, f2 sharing vertex v are fan-adjacent ONLY when they share an edge incident to v
    # with OPPOSITE directed half-edges `(w -> v)` in one face and `(v -> w)` in the other.
    for _pass in range(2):
        v_faces: dict[int, list[int]] = {}
        for fi, loop in enumerate(loops):
            for v in loop:
                v_faces.setdefault(v, []).append(fi)
        changed = False
        for v, flist in list(v_faces.items()):
            if len(flist) <= 1:
                continue
            fset = set(flist)
            nbrs: dict[int, list[int]] = {f: [] for f in flist}
            in_edge_owner: dict[int, int] = {}
            out_edge_owner: dict[int, int] = {}
            for f in flist:
                lp = loops[f]
                k = len(lp)
                idx = lp.index(v)
                prev_v = lp[(idx - 1) % k]  # directed edge prev_v -> v
                next_v = lp[(idx + 1) % k]  # directed edge v -> next_v
                in_edge_owner[prev_v] = f
                out_edge_owner[next_v] = f
            for w, f_in in in_edge_owner.items():
                f_out = out_edge_owner.get(w)
                if f_out is not None and f_out != f_in and f_in in fset and f_out in fset:
                    nbrs[f_in].append(f_out)
                    nbrs[f_out].append(f_in)
            seen: set[int] = set()
            comp_idx = 0
            for f in flist:
                if f in seen:
                    continue
                comp: list[int] = []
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
                    nv = len(positions)
                    positions.append(positions[v])
                    for cf in comp:
                        lp = loops[cf]
                        loops[cf] = [nv if x == v else x for x in lp]
                    changed = True
                comp_idx += 1
        if not changed:
            break

    # Compact unused vertices
    used_vs = sorted({v for lp in loops for v in lp})
    if len(used_vs) < len(positions):
        remap = {v: i for i, v in enumerate(used_vs)}
        positions = [positions[v] for v in used_vs]
        loops = [[remap[v] for v in lp] for lp in loops]

    # Step 3: Build half-edges (Note: `edgeVertexIndices[h]` is target vertex `b` of `a -> b`,
    # so `face_hes[f][t]` has target `loop[(t + 1) % k]`, matching `corners[(t + 1) % k]`!)
    n_v = len(positions)
    edge_id: dict[tuple[int, int], int] = {}
    e_vert: list[int] = []
    e_face: list[int] = []
    face_hes: list[list[int]] = []
    for f, lp in enumerate(loops):
        hs: list[int] = []
        k = len(lp)
        for t in range(k):
            a = lp[t]
            b = lp[(t + 1) % k]
            lo, hi = (a, b) if a < b else (b, a)
            e = edge_id.get((lo, hi))
            if e is None:
                e = len(e_vert) // 2
                edge_id[(lo, hi)] = e
                e_vert.extend((hi, lo))
                e_face.extend((-1, -1))
            h = 2 * e if a < b else 2 * e + 1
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
            start_of[e_vert[h ^ 1]] = h
    for h in range(n_he):
        if e_face[h] == -1:
            e_next[h] = start_of[e_vert[h]]

    v_edge = [-1] * n_v
    for hs in face_hes:
        for h in hs:
            src = e_vert[h ^ 1]
            if v_edge[src] == -1:
                v_edge[src] = h

    return positions, v_edge, e_vert, e_next, e_face, face_hes, valid_faces


class VmapNodeIdGen:
    """Sequential `nodeID` & `referenceID` generator for `vmap 29` documents (`1` reserved for `CMapWorld`)."""

    def __init__(self, start_node_id: int = 1) -> None:
        self._node_id = start_node_id
        self.assets: set[str] = set()

    def next_id(self) -> tuple[int, int]:
        self._node_id += 1
        nid = self._node_id
        ref = (0xA573000000000000 | (nid & 0xFFFFFFFFFFFF)) & 0xFFFFFFFFFFFFFFFF
        return nid, ref

    def track(self, asset: str) -> None:
        if asset:
            self.assets.add(asset.replace("\\", "/"))


def _add_poly_stream(
    doc: DmxDocument,
    name: str,
    std_attr: str,
    sem_name: str,
    sem_idx: int,
    vb_loc: int,
    state_flags: int,
    atype: int,
    packed_data: tuple[int, bytes],
) -> int:
    return doc.add_element(
        "CDmePolygonMeshDataStream",
        name,
        {
            "standardAttributeName": (AT_STRING, std_attr),
            "semanticName": (AT_STRING, sem_name),
            "semanticIndex": (AT_INT, sem_idx),
            "vertexBufferLocation": (AT_INT, vb_loc),
            "dataStateFlags": (AT_INT, state_flags),
            "subdivisionBinding": (AT_ELEMENT, -1),
            "data": (atype, packed_data),
        },
    )


def add_cmap_mesh_from_polys(
    doc: DmxDocument,
    nid_gen: VmapNodeIdGen,
    faces: list[ExtractedPolyFace],
    meta: dict[str, Any],
    *,
    origin_offset: tuple[float, float, float] = (0.0, 0.0, 0.0),
) -> int | None:
    """Append a manifold `CMapMesh` built from `ExtractedPolyFace` polygons into `doc`."""
    positions, v_edge, e_vert, e_next, e_face, face_hes, valid_faces = _build_manifold_halfedges_from_polys(faces)
    if not valid_faces or not positions:
        return None

    ox, oy, oz = origin_offset
    if ox != 0.0 or oy != 0.0 or oz != 0.0:
        positions = [(p[0] + ox, p[1] + oy, p[2] + oz) for p in positions]

    n_v = len(positions)
    n_he = len(e_vert)
    n_e = n_he // 2
    n_f = len(valid_faces)

    # Deduplicate material list
    mats: list[str] = []
    mat_to_idx: dict[str, int] = {}
    for pf in valid_faces:
        if pf.material not in mat_to_idx:
            mat_to_idx[pf.material] = len(mats)
            mats.append(pf.material)
            nid_gen.track(pf.material)

    has_uv1 = any("uv1" in c[1] for pf in valid_faces for c in pf.corners)
    has_blend0 = any("blend0" in c[1] for pf in valid_faces for c in pf.corners)
    has_blend1 = any("blend1" in c[1] for pf in valid_faces for c in pf.corners)
    has_tint = any("tint" in c[1] for pf in valid_faces for c in pf.corners)

    uv0_arr = [(0.0, 0.0)] * n_he
    uv1_arr = [(0.0, 0.0)] * n_he if has_uv1 else None
    blend0_arr = [(0.0, 0.0, 0.0, 0.0)] * n_he if has_blend0 else None
    blend1_arr = [(0.0, 0.0, 0.0, 0.0)] * n_he if has_blend1 else None
    tint_arr = [(1.0, 1.0, 1.0, 1.0)] * n_he if has_tint else None
    nrm_arr = [(0.0, 0.0, 1.0)] * n_he
    tan_arr = [(1.0, 0.0, 0.0, -1.0)] * n_he

    f_tex_scale: list[tuple[float, float]] = []
    f_axis_u: list[tuple[float, float, float, float]] = []
    f_axis_v: list[tuple[float, float, float, float]] = []
    f_mat_idx: list[int] = []
    f_flags: list[int] = []
    f_lm_bias: list[int] = []

    for fi, (hs, pf) in enumerate(zip(face_hes, valid_faces)):
        k = len(hs)
        for t, h in enumerate(hs):
            # Half-edge h = loop[t] -> loop[(t + 1) % k], target corner is (t + 1) % k!
            _, ad = pf.corners[(t + 1) % k]
            uv0_arr[h] = ad["uv0"]
            nrm_arr[h] = ad["normal"]
            tan_arr[h] = ad["tangent"]
            if uv1_arr is not None and "uv1" in ad:
                uv1_arr[h] = ad["uv1"]
            if blend0_arr is not None and "blend0" in ad:
                blend0_arr[h] = ad["blend0"]
            if blend1_arr is not None and "blend1" in ad:
                blend1_arr[h] = ad["blend1"]
            if tint_arr is not None and "tint" in ad:
                tint_arr[h] = ad["tint"]
        f_tex_scale.append(pf.tex_scale)
        f_axis_u.append(pf.axis_u)
        f_axis_v.append(pf.axis_v)
        f_mat_idx.append(mat_to_idx[pf.material])
        f_flags.append(pf.face_flags)
        f_lm_bias.append(pf.lightmap_bias)

    s_pos = _add_poly_stream(doc, "position:0", "position", "position", 0, 0, 3, AT_VECTOR3_ARRAY, pack_vec3_array(positions))
    va_idx = doc.add_element("CDmePolygonMeshDataArray", "", {"size": (AT_INT, n_v), "streams": (AT_ELEMENT_ARRAY, [s_pos])})

    fv_streams = [
        _add_poly_stream(doc, "texcoord:0", "texcoord", "texcoord", 0, 0, 1, AT_VECTOR2_ARRAY, pack_vec2_array(uv0_arr)),
    ]
    if uv1_arr is not None:
        fv_streams.append(_add_poly_stream(doc, "texcoord:1", "texcoord1", "texcoord", 1, 0, 1, AT_VECTOR2_ARRAY, pack_vec2_array(uv1_arr)))
    if blend0_arr is not None:
        fv_streams.append(_add_poly_stream(doc, "VertexPaintBlendParams:0", "VertexPaintBlendParams", "VertexPaintBlendParams", 0, 0, 1, AT_VECTOR4_ARRAY, pack_vec4_array(blend0_arr)))
    if blend1_arr is not None:
        fv_streams.append(_add_poly_stream(doc, "VertexPaintBlendParams1:0", "VertexPaintBlendParams1", "VertexPaintBlendParams1", 0, 1, 1, AT_VECTOR4_ARRAY, pack_vec4_array(blend1_arr)))
    if tint_arr is not None:
        fv_streams.append(_add_poly_stream(doc, "VertexPaintTintColor:0", "VertexPaintTintColor", "VertexPaintTintColor", 0, 0, 1, AT_VECTOR4_ARRAY, pack_vec4_array(tint_arr)))
    fv_streams.append(_add_poly_stream(doc, "normal:0", "normal", "normal", 0, 0, 1, AT_VECTOR3_ARRAY, pack_vec3_array(nrm_arr)))
    fv_streams.append(_add_poly_stream(doc, "tangent:0", "tangent", "tangent", 0, 0, 1, AT_VECTOR4_ARRAY, pack_vec4_array(tan_arr)))
    fva_idx = doc.add_element("CDmePolygonMeshDataArray", "", {"size": (AT_INT, n_he), "streams": (AT_ELEMENT_ARRAY, fv_streams)})

    s_eflags = _add_poly_stream(doc, "flags:0", "flags", "flags", 0, 0, 3, AT_INT_ARRAY, pack_int_array([0] * n_e))
    ea_idx = doc.add_element("CDmePolygonMeshDataArray", "", {"size": (AT_INT, n_e), "streams": (AT_ELEMENT_ARRAY, [s_eflags])})

    f_streams = [
        _add_poly_stream(doc, "textureScale:0", "textureScale", "textureScale", 0, 0, 0, AT_VECTOR2_ARRAY, pack_vec2_array(f_tex_scale)),
        _add_poly_stream(doc, "textureAxisU:0", "textureAxisU", "textureAxisU", 0, 0, 0, AT_VECTOR4_ARRAY, pack_vec4_array(f_axis_u)),
        _add_poly_stream(doc, "textureAxisV:0", "textureAxisV", "textureAxisV", 0, 0, 0, AT_VECTOR4_ARRAY, pack_vec4_array(f_axis_v)),
        _add_poly_stream(doc, "materialindex:0", "materialindex", "materialindex", 0, 0, 8, AT_INT_ARRAY, pack_int_array(f_mat_idx)),
        _add_poly_stream(doc, "flags:0", "flags", "flags", 0, 0, 3, AT_INT_ARRAY, pack_int_array(f_flags)),
        _add_poly_stream(doc, "lightmapScaleBias:0", "lightmapScaleBias", "lightmapScaleBias", 0, 0, 1, AT_INT_ARRAY, pack_int_array(f_lm_bias)),
    ]
    fa_idx = doc.add_element("CDmePolygonMeshDataArray", "", {"size": (AT_INT, n_f), "streams": (AT_ELEMENT_ARRAY, f_streams)})

    subd_idx = doc.add_element(
        "CDmePolygonMeshSubdivisionData",
        "",
        {"subdivisionLevels": (AT_INT_ARRAY, pack_int_array([0] * n_he)), "streams": (AT_ELEMENT_ARRAY, [])},
    )

    pm_idx = doc.add_element(
        "CDmePolygonMesh",
        "",
        {
            "vertexEdgeIndices": (AT_INT_ARRAY, pack_int_array(v_edge)),
            "vertexDataIndices": (AT_INT_ARRAY, pack_int_array(list(range(n_v)))),
            "edgeVertexIndices": (AT_INT_ARRAY, pack_int_array(e_vert)),
            "edgeOppositeIndices": (AT_INT_ARRAY, pack_int_array([h ^ 1 for h in range(n_he)])),
            "edgeNextIndices": (AT_INT_ARRAY, pack_int_array(e_next)),
            "edgeFaceIndices": (AT_INT_ARRAY, pack_int_array(e_face)),
            "edgeDataIndices": (AT_INT_ARRAY, pack_int_array([h >> 1 for h in range(n_he)])),
            "edgeVertexDataIndices": (AT_INT_ARRAY, pack_int_array(list(range(n_he)))),
            "faceEdgeIndices": (AT_INT_ARRAY, pack_int_array([hs[0] for hs in face_hes])),
            "faceDataIndices": (AT_INT_ARRAY, pack_int_array(list(range(n_f)))),
            "materials": (AT_STRING_ARRAY, mats),
            "vertexData": (AT_ELEMENT, va_idx),
            "faceVertexData": (AT_ELEMENT, fva_idx),
            "edgeData": (AT_ELEMENT, ea_idx),
            "faceData": (AT_ELEMENT, fa_idx),
            "subdivisionData": (AT_ELEMENT, subd_idx),
        },
    )

    nid, ref = nid_gen.next_id()
    return doc.add_element(
        "CMapMesh",
        meta.get("name", ""),
        {
            "origin": (AT_VECTOR3, (0.0, 0.0, 0.0)),
            "angles": (AT_QANGLE, (0.0, 0.0, 0.0)),
            "scales": (AT_VECTOR3, (1.0, 1.0, 1.0)),
            "nodeID": (AT_INT, nid),
            "referenceID": (AT_UINT64, ref),
            "children": (AT_ELEMENT_ARRAY, []),
            "editorOnly": (AT_BOOL, 0),
            "force_hidden": (AT_BOOL, 0),
            "transformLocked": (AT_BOOL, 0),
            "variableTargetKeys": (AT_STRING_ARRAY, []),
            "variableNames": (AT_STRING_ARRAY, []),
            "meshData": (AT_ELEMENT, pm_idx),
            "cubeMapName": (AT_STRING, ""),
            "lightGroup": (AT_STRING, ""),
            "visexclude": (AT_BOOL, int(bool(meta.get("visexclude", 0)))),
            "renderwithdynamic": (AT_BOOL, 0),
            "disableHeightDisplacement": (AT_BOOL, int(bool(meta.get("disableHeightDisplacement", 0)))),
            "fademindist": (AT_FLOAT, -1.0),
            "fademaxdist": (AT_FLOAT, 0.0),
            "bakelighting": (AT_BOOL, int(bool(meta.get("bakelighting", 1)))),
            "precomputelightprobes": (AT_BOOL, int(bool(meta.get("precomputelightprobes", 1)))),
            "renderToCubemaps": (AT_BOOL, int(bool(meta.get("renderToCubemaps", 1)))),
            "disableShadows": (AT_INT, int(meta.get("disableShadows", 0))),
            "smoothingAngle": (AT_FLOAT, float(meta.get("smoothingAngle", 40.0))),
            "tintColor": (AT_COLOR, tuple(meta.get("tintColor", (255, 255, 255, 255)))),
            "renderAmt": (AT_INT, int(meta.get("renderAmt", 255))),
            "physicsType": (AT_STRING, str(meta.get("physicsType", "default"))),
            "physicsGroup": (AT_STRING, str(meta.get("physicsGroup", ""))),
            "physicsInteractsAs": (AT_STRING, str(meta.get("physicsInteractsAs", ""))),
            "physicsInteractsWith": (AT_STRING, str(meta.get("physicsInteractsWith", ""))),
            "physicsInteractsExclude": (AT_STRING, str(meta.get("physicsInteractsExclude", ""))),
            "useAsOccluder": (AT_BOOL, 0),
            "physicsSimplificationOverride": (AT_BOOL, 0),
            "physicsSimplificationError": (AT_FLOAT, 0.0),
        },
    )


def add_sanctuary_mesh_spec(doc: DmxDocument, nid_gen: VmapNodeIdGen, m: Any) -> int:
    """Append a `home_sanctuary_vmap.SanctuaryMeshSpec` directly into `doc` (`vmap 29`)."""
    for mat in m.materials:
        nid_gen.track(mat)
    n_v = len(m.positions)
    n_he = len(m.e_vert)
    n_e = len(m.edge_flags)
    n_f = len(m.face_mat_idx)

    s_pos = _add_poly_stream(doc, "position:0", "position", "position", 0, 0, 3, AT_VECTOR3_ARRAY, pack_vec3_array(m.positions))
    va_idx = doc.add_element("CDmePolygonMeshDataArray", "", {"size": (AT_INT, n_v), "streams": (AT_ELEMENT_ARRAY, [s_pos])})

    fv_streams = [
        _add_poly_stream(doc, "texcoord:0", "texcoord", "texcoord", 0, 0, 1, AT_VECTOR2_ARRAY, pack_vec2_array(m.uvs)),
        _add_poly_stream(doc, "normal:0", "normal", "normal", 0, 0, 1, AT_VECTOR3_ARRAY, pack_vec3_array(m.normals)),
        _add_poly_stream(doc, "tangent:0", "tangent", "tangent", 0, 0, 1, AT_VECTOR4_ARRAY, pack_vec4_array(m.tangents)),
    ]
    if m.he_tint is not None:
        fv_streams.append(_add_poly_stream(doc, "VertexPaintTintColor:0", "", "VertexPaintTintColor", 0, 1, 1, AT_VECTOR4_ARRAY, pack_vec4_array(m.he_tint)))
    if m.he_blend0 is not None:
        fv_streams.append(_add_poly_stream(doc, "VertexPaintBlendParams:0", "", "VertexPaintBlendParams", 0, 1, 1, AT_VECTOR4_ARRAY, pack_vec4_array(m.he_blend0)))
    if m.he_blend1 is not None:
        fv_streams.append(_add_poly_stream(doc, "VertexPaintBlendParams1:0", "", "VertexPaintBlendParams1", 0, 1, 1, AT_VECTOR4_ARRAY, pack_vec4_array(m.he_blend1)))
    fva_idx = doc.add_element("CDmePolygonMeshDataArray", "", {"size": (AT_INT, n_he), "streams": (AT_ELEMENT_ARRAY, fv_streams)})

    s_eflags = _add_poly_stream(doc, "flags:0", "flags", "flags", 0, 0, 3, AT_INT_ARRAY, pack_int_array(m.edge_flags))
    ea_idx = doc.add_element("CDmePolygonMeshDataArray", "", {"size": (AT_INT, n_e), "streams": (AT_ELEMENT_ARRAY, [s_eflags])})

    f_streams = [
        _add_poly_stream(doc, "textureScale:0", "textureScale", "textureScale", 0, 0, 0, AT_VECTOR2_ARRAY, pack_vec2_array(m.face_tex_scale)),
        _add_poly_stream(doc, "textureAxisU:0", "textureAxisU", "textureAxisU", 0, 0, 0, AT_VECTOR4_ARRAY, pack_vec4_array(m.face_axis_u)),
        _add_poly_stream(doc, "textureAxisV:0", "textureAxisV", "textureAxisV", 0, 0, 0, AT_VECTOR4_ARRAY, pack_vec4_array(m.face_axis_v)),
        _add_poly_stream(doc, "materialindex:0", "materialindex", "materialindex", 0, 0, 8, AT_INT_ARRAY, pack_int_array(m.face_mat_idx)),
        _add_poly_stream(doc, "flags:0", "flags", "flags", 0, 0, 3, AT_INT_ARRAY, pack_int_array(m.face_flags)),
        _add_poly_stream(doc, "lightmapScaleBias:0", "lightmapScaleBias", "lightmapScaleBias", 0, 0, 1, AT_INT_ARRAY, pack_int_array(m.face_lm_bias)),
    ]
    fa_idx = doc.add_element("CDmePolygonMeshDataArray", "", {"size": (AT_INT, n_f), "streams": (AT_ELEMENT_ARRAY, f_streams)})

    subd_idx = doc.add_element(
        "CDmePolygonMeshSubdivisionData",
        "",
        {"subdivisionLevels": (AT_INT_ARRAY, pack_int_array(m.subd_levels)), "streams": (AT_ELEMENT_ARRAY, [])},
    )

    pm_idx = doc.add_element(
        "CDmePolygonMesh",
        "meshData",
        {
            "vertexEdgeIndices": (AT_INT_ARRAY, pack_int_array(m.v_edge)),
            "vertexDataIndices": (AT_INT_ARRAY, pack_int_array(m.v_data)),
            "edgeVertexIndices": (AT_INT_ARRAY, pack_int_array(m.e_vert)),
            "edgeOppositeIndices": (AT_INT_ARRAY, pack_int_array(m.e_opp)),
            "edgeNextIndices": (AT_INT_ARRAY, pack_int_array(m.e_next)),
            "edgeFaceIndices": (AT_INT_ARRAY, pack_int_array(m.e_face)),
            "edgeDataIndices": (AT_INT_ARRAY, pack_int_array(m.e_data)),
            "edgeVertexDataIndices": (AT_INT_ARRAY, pack_int_array(m.e_vdata)),
            "faceEdgeIndices": (AT_INT_ARRAY, pack_int_array(m.f_edge)),
            "faceDataIndices": (AT_INT_ARRAY, pack_int_array(m.f_data)),
            "materials": (AT_STRING_ARRAY, list(m.materials)),
            "vertexData": (AT_ELEMENT, va_idx),
            "faceVertexData": (AT_ELEMENT, fva_idx),
            "edgeData": (AT_ELEMENT, ea_idx),
            "faceData": (AT_ELEMENT, fa_idx),
            "subdivisionData": (AT_ELEMENT, subd_idx),
        },
    )

    nid, ref = nid_gen.next_id()
    return doc.add_element(
        "CMapMesh",
        m.tag,
        {
            "origin": (AT_VECTOR3, tuple(m.origin)),
            "angles": (AT_QANGLE, tuple(m.angles)),
            "scales": (AT_VECTOR3, tuple(m.scales)),
            "nodeID": (AT_INT, nid),
            "referenceID": (AT_UINT64, ref),
            "children": (AT_ELEMENT_ARRAY, []),
            "editorOnly": (AT_BOOL, 0),
            "force_hidden": (AT_BOOL, 0),
            "transformLocked": (AT_BOOL, 0),
            "variableTargetKeys": (AT_STRING_ARRAY, []),
            "variableNames": (AT_STRING_ARRAY, []),
            "meshData": (AT_ELEMENT, pm_idx),
            "cubeMapName": (AT_STRING, ""),
            "lightGroup": (AT_STRING, ""),
            "visexclude": (AT_BOOL, 0),
            "renderwithdynamic": (AT_BOOL, 0),
            "disableHeightDisplacement": (AT_BOOL, 0),
            "fademindist": (AT_FLOAT, -1.0),
            "fademaxdist": (AT_FLOAT, 0.0),
            "bakelighting": (AT_BOOL, 1),
            "precomputelightprobes": (AT_BOOL, 1),
            "renderToCubemaps": (AT_BOOL, int(bool(m.render_to_cubemaps))),
            "disableShadows": (AT_INT, int(m.disable_shadows)),
            "smoothingAngle": (AT_FLOAT, float(m.smoothing_angle)),
            "tintColor": (AT_COLOR, tuple(m.tint_rgba)),
            "renderAmt": (AT_INT, 255),
            "physicsType": (AT_STRING, str(m.physics_type)),
            "physicsGroup": (AT_STRING, ""),
            "physicsInteractsAs": (AT_STRING, ""),
            "physicsInteractsWith": (AT_STRING, ""),
            "physicsInteractsExclude": (AT_STRING, ""),
            "useAsOccluder": (AT_BOOL, 0),
            "physicsSimplificationOverride": (AT_BOOL, 0),
            "physicsSimplificationError": (AT_FLOAT, 0.0),
        },
    )


def add_cmap_entity(
    doc: DmxDocument,
    nid_gen: VmapNodeIdGen,
    origin: tuple[float, float, float],
    angles: tuple[float, float, float],
    scales: tuple[float, float, float],
    properties: dict[str, str],
    child_mesh_indices: list[int] | None = None,
) -> int:
    """Append a `CMapEntity` (with `DmePlugList` + `EditGameClassProps`) to `doc` (`vmap 29`)."""
    for pk, pv in properties.items():
        if not pv:
            continue
        if pk == "model" and pv.endswith(".vmdl"):
            nid_gen.track(pv)
        elif pv.endswith((".vmat", ".vpcf", ".vtex")):
            nid_gen.track(pv)

    plug_idx = doc.add_element(
        "DmePlugList",
        "",
        {
            "names": (AT_STRING_ARRAY, []),
            "dataTypes": (AT_INT_ARRAY, (0, b"")),
            "plugTypes": (AT_INT_ARRAY, (0, b"")),
            "descriptions": (AT_STRING_ARRAY, []),
        },
    )
    ep_attrs = {str(k): (AT_STRING, str(v)) for k, v in properties.items()}
    ep_idx = doc.add_element("EditGameClassProps", "", ep_attrs)
    nid, ref = nid_gen.next_id()
    return doc.add_element(
        "CMapEntity",
        "",
        {
            "origin": (AT_VECTOR3, origin),
            "angles": (AT_QANGLE, angles),
            "scales": (AT_VECTOR3, scales),
            "nodeID": (AT_INT, nid),
            "referenceID": (AT_UINT64, ref),
            "children": (AT_ELEMENT_ARRAY, list(child_mesh_indices or [])),
            "editorOnly": (AT_BOOL, 0),
            "force_hidden": (AT_BOOL, 0),
            "transformLocked": (AT_BOOL, 0),
            "variableTargetKeys": (AT_STRING_ARRAY, []),
            "variableNames": (AT_STRING_ARRAY, []),
            "relayPlugData": (AT_ELEMENT, plug_idx),
            "connectionsData": (AT_ELEMENT_ARRAY, []),
            "entity_properties": (AT_ELEMENT, ep_idx),
            "hitNormal": (AT_VECTOR3, (0.0, 0.0, 1.0)),
            "isProceduralEntity": (AT_BOOL, 0),
        },
    )


def add_sanctuary_entity_spec(doc: DmxDocument, nid_gen: VmapNodeIdGen, e: Any) -> int:
    child_ids = [add_sanctuary_mesh_spec(doc, nid_gen, cm) for cm in e.child_meshes]
    return add_cmap_entity(doc, nid_gen, e.origin, e.angles, e.scales, e.properties, child_ids)


def create_vmap29_document(
    worldspawn_props: dict[str, str],
    *,
    fixup_entity_names: bool = True,
) -> tuple[DmxDocument, VmapNodeIdGen, list[int]]:
    """Initialize a valid `binary 9 format vmap 29` `DmxDocument`, returning `(doc, nid_gen, world_children_list)`."""
    doc = DmxDocument(encoding_name="binary", encoding_ver=9, format_name="vmap", format_ver=29)
    nid_gen = VmapNodeIdGen(start_node_id=1)
    for pv in worldspawn_props.values():
        if pv.endswith((".vmat", ".vtex", ".vmdl", ".vpcf")):
            nid_gen.track(pv)

    root_idx = doc.add_element("CMapRootElement", "")
    cam_idx = doc.add_element(
        "CStoredCamera",
        "",
        {"position": (AT_VECTOR3, (0.0, -1150.0, 1120.0)), "lookat": (AT_VECTOR3, (0.0, -120.0, 128.0))},
    )
    cams_idx = doc.add_element("CStoredCameras", "", {"activecamera": (AT_INT, -1), "cameras": (AT_ELEMENT_ARRAY, [])})
    world_idx = doc.add_element("CMapWorld", "")
    w_plug_idx = doc.add_element(
        "DmePlugList",
        "",
        {
            "names": (AT_STRING_ARRAY, []),
            "dataTypes": (AT_INT_ARRAY, (0, b"")),
            "plugTypes": (AT_INT_ARRAY, (0, b"")),
            "descriptions": (AT_STRING_ARRAY, []),
        },
    )
    w_props_idx = doc.add_element("EditGameClassProps", "", {k: (AT_STRING, v) for k, v in worldspawn_props.items()})
    vis_idx = doc.add_element(
        "CVisibilityMgr",
        "",
        {
            "origin": (AT_VECTOR3, (0.0, 0.0, 0.0)),
            "angles": (AT_QANGLE, (0.0, 0.0, 0.0)),
            "scales": (AT_VECTOR3, (1.0, 1.0, 1.0)),
            "nodeID": (AT_INT, 0),
            "referenceID": (AT_UINT64, 0),
            "children": (AT_ELEMENT_ARRAY, []),
            "editorOnly": (AT_BOOL, 0),
            "force_hidden": (AT_BOOL, 0),
            "transformLocked": (AT_BOOL, 0),
            "variableTargetKeys": (AT_STRING_ARRAY, []),
            "variableNames": (AT_STRING_ARRAY, []),
            "nodes": (AT_ELEMENT_ARRAY, []),
            "hiddenFlags": (AT_INT_ARRAY, (0, b"")),
        },
    )
    vars_idx = doc.add_element(
        "CMapVariableSet",
        "",
        {
            "variableNames": (AT_STRING_ARRAY, []),
            "variableValues": (AT_STRING_ARRAY, []),
            "variableTypeNames": (AT_STRING_ARRAY, []),
            "variableTypeParameters": (AT_STRING_ARRAY, []),
            "m_ChoiceGroups": (AT_ELEMENT_ARRAY, []),
        },
    )
    sel_idx = doc.add_element(
        "CMapSelectionSet",
        "",
        {"children": (AT_ELEMENT_ARRAY, []), "selectionSetName": (AT_STRING, ""), "selectionSetData": (AT_ELEMENT, -1)},
    )

    world_children: list[int] = []
    doc.elements[world_idx].attrs = {
        "origin": (AT_VECTOR3, (0.0, 0.0, 0.0)),
        "angles": (AT_QANGLE, (0.0, 0.0, 0.0)),
        "scales": (AT_VECTOR3, (1.0, 1.0, 1.0)),
        "nodeID": (AT_INT, 1),
        "referenceID": (AT_UINT64, 0),
        "children": (AT_ELEMENT_ARRAY, world_children),
        "editorOnly": (AT_BOOL, 0),
        "force_hidden": (AT_BOOL, 0),
        "transformLocked": (AT_BOOL, 0),
        "variableTargetKeys": (AT_STRING_ARRAY, []),
        "variableNames": (AT_STRING_ARRAY, []),
        "relayPlugData": (AT_ELEMENT, w_plug_idx),
        "connectionsData": (AT_ELEMENT_ARRAY, []),
        "entity_properties": (AT_ELEMENT, w_props_idx),
        "nextDecalID": (AT_INT, 0),
        "fixupEntityNames": (AT_BOOL, 1 if fixup_entity_names else 0),
        "mapUsageType": (AT_STRING, "standard"),
    }
    doc.elements[root_idx].attrs = {
        "isprefab": (AT_BOOL, 0),
        "editorbuild": (AT_INT, 8600),
        "editorversion": (AT_INT, 400),
        "showgrid": (AT_BOOL, 1),
        "snaprotationangle": (AT_INT, 15),
        "gridspacing": (AT_FLOAT, 64.0),
        "show3dgrid": (AT_BOOL, 1),
        "itemFile": (AT_STRING, ""),
        "defaultcamera": (AT_ELEMENT, cam_idx),
        "3dcameras": (AT_ELEMENT, cams_idx),
        "world": (AT_ELEMENT, world_idx),
        "visbility": (AT_ELEMENT, vis_idx),
        "mapVariables": (AT_ELEMENT, vars_idx),
        "rootSelectionSet": (AT_ELEMENT, sel_idx),
        "m_ReferencedMeshSnapshots": (AT_ELEMENT_ARRAY, []),
        "m_bIsCordoning": (AT_BOOL, 0),
        "m_bCordonsVisible": (AT_BOOL, 0),
        "nodeInstanceData": (AT_ELEMENT_ARRAY, []),
    }
    return doc, nid_gen, world_children


def finalize_vmap29_document(doc: DmxDocument, nid_gen: VmapNodeIdGen) -> DmxDocument:
    """Populate `$prefix_element$.map_asset_references` on `doc` prior to writing."""
    doc.prefix_elements = [{"map_asset_references": (AT_STRING_ARRAY, sorted(nid_gen.assets))}]
    return doc
