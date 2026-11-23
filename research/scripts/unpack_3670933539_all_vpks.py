#!/usr/bin/env python3
"""
Reusable VPK Unpacker & Source 2 Resource Decoder for Workshop 3670933539 (OMG: Myriad Forge / 万象熔炉).

Responsibilities:
1. Extract all entries from 3670933539.vpk into `<out>/root/`.
2. Recursively unpack every nested `.vpk` archive (all 9 map VPKs under `maps/*.vpk`, plus any deeper
   nested `.vpk`s if present) into `<out>/maps_unpacked/<map_name>/`.
3. Decode compiled Source 2 resources into `<out>/decoded/`:
   - Panorama `.vxml_c` -> `.xml` (reconstructed from `LaCo` KV3 AST, or `DATA` fallback)
   - Panorama `.vcss_c` -> `.css` (stripped Panorama image header + pretty-formatted CSS)
   - Panorama `.vjs_c`  -> `.js`  (raw UTF-8 JS for v4+ or stripped Panorama header)
   - Map `.vents_c`     -> `.ents.txt` + `.ents.json` (RERL + BinaryKV3 EntityLump + Entity I/O connections)
   - Map `.vwrld_c` / `.vwnod_c` -> `.vwrld.json` / `.vwnod.json` (RERL + BinaryKV3 world/node graphs)
   - `.vpcf_c`, `.vmdl_c`, `.vmat_c` RERL dependency & KV3 metadata -> `<out>/decoded/asset_manifest.json`
   - Complete archive & map inventory -> `<out>/decoded/unpack_summary.json`
"""

from __future__ import annotations

import argparse
import ctypes
import ctypes.util
import html
import io
import json
import math
import os
import re
import struct
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
VPK_LIB_PATH = REPO_ROOT / "research" / "repos" / "vpk"
VRF_KNOWN_KEYS_CS = (
    REPO_ROOT
    / "research"
    / "repos"
    / "ValveResourceFormat"
    / "ValveResourceFormat"
    / "Resource"
    / "ResourceTypes"
    / "EntityLumpKnownKeys.cs"
)

if str(VPK_LIB_PATH) not in sys.path:
    sys.path.insert(0, str(VPK_LIB_PATH))

import vpk  # type: ignore[import-untyped]

DEFAULT_WORKSHOP_VPK = Path(
    "/home/jakeshea/.local/share/Steam/steamapps/workshop/content/570/3670933539/3670933539.vpk"
)
DEFAULT_OUT_DIR = REPO_ROOT / "research" / "unpacked" / "3670933539_omg_myriad_forge"


# ---------------------------------------------------------------------------
# Native LZ4 & ZSTD Bindings via ctypes
# ---------------------------------------------------------------------------


class NativeCompression:
    def __init__(self) -> None:
        lz4_name = ctypes.util.find_library("lz4")
        zstd_name = ctypes.util.find_library("zstd")
        if not lz4_name:
            raise RuntimeError("System liblz4 not found via ctypes.util.find_library('lz4')")
        if not zstd_name:
            raise RuntimeError("System libzstd not found via ctypes.util.find_library('zstd')")

        self.lz4 = ctypes.CDLL(lz4_name)
        self.lz4.LZ4_decompress_safe.argtypes = [
            ctypes.c_char_p,
            ctypes.c_char_p,
            ctypes.c_int,
            ctypes.c_int,
        ]
        self.lz4.LZ4_decompress_safe.restype = ctypes.c_int

        self.lz4.LZ4_decompress_safe_usingDict.argtypes = [
            ctypes.c_char_p,
            ctypes.c_char_p,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_char_p,
            ctypes.c_int,
        ]
        self.lz4.LZ4_decompress_safe_usingDict.restype = ctypes.c_int

        self.zstd = ctypes.CDLL(zstd_name)
        self.zstd.ZSTD_decompress.argtypes = [
            ctypes.c_void_p,
            ctypes.c_size_t,
            ctypes.c_void_p,
            ctypes.c_size_t,
        ]
        self.zstd.ZSTD_decompress.restype = ctypes.c_size_t
        self.zstd.ZSTD_isError.argtypes = [ctypes.c_size_t]
        self.zstd.ZSTD_isError.restype = ctypes.c_uint

        self.zstd.ZSTD_createDStream.argtypes = []
        self.zstd.ZSTD_createDStream.restype = ctypes.c_void_p
        self.zstd.ZSTD_initDStream.argtypes = [ctypes.c_void_p]
        self.zstd.ZSTD_initDStream.restype = ctypes.c_size_t
        self.zstd.ZSTD_freeDStream.argtypes = [ctypes.c_void_p]
        self.zstd.ZSTD_freeDStream.restype = ctypes.c_size_t
        self.zstd.ZSTD_decompressStream.argtypes = [
            ctypes.c_void_p,
            ctypes.c_void_p,
            ctypes.c_void_p,
        ]
        self.zstd.ZSTD_decompressStream.restype = ctypes.c_size_t

    def decompress_lz4(self, src: bytes, expected_len: int) -> bytes:
        if expected_len == 0:
            return b""
        dst = ctypes.create_string_buffer(expected_len)
        written = self.lz4.LZ4_decompress_safe(src, dst, len(src), expected_len)
        if written != expected_len:
            raise ValueError(f"LZ4 decompress mismatch: expected {expected_len}, got {written}")
        return dst.raw

    def decompress_lz4_with_dict(self, src: bytes, max_dst_len: int, dict_bytes: bytes) -> bytes:
        dst = ctypes.create_string_buffer(max_dst_len)
        written = self.lz4.LZ4_decompress_safe_usingDict(
            src,
            dst,
            len(src),
            max_dst_len,
            dict_bytes,
            len(dict_bytes),
        )
        if written < 0:
            raise ValueError(f"LZ4 chained decompress failed with code {written}")
        return dst.raw[:written]

    def decompress_zstd(self, src: bytes, expected_len: int) -> bytes:
        if len(src) == 0 and expected_len == 0:
            return b""
        dst = ctypes.create_string_buffer(expected_len)
        written = self.zstd.ZSTD_decompress(dst, expected_len, src, len(src))
        if self.zstd.ZSTD_isError(written) or written != expected_len:
            raise ValueError(f"ZSTD decompress mismatch: expected {expected_len}, got {written}")
        return dst.raw

    def decompress_zstd_blobs(self, src: bytes, blob_lengths: list[int]) -> list[bytes]:
        total_out = sum(blob_lengths)
        if total_out == 0:
            return [b"" for _ in blob_lengths]

        class ZSTD_Buffer(ctypes.Structure):
            _fields_ = [
                ("src_or_dst", ctypes.c_void_p),
                ("size", ctypes.c_size_t),
                ("pos", ctypes.c_size_t),
            ]

        dstream = self.zstd.ZSTD_createDStream()
        if not dstream:
            raise RuntimeError("ZSTD_createDStream failed")
        try:
            self.zstd.ZSTD_initDStream(dstream)
            in_buf_raw = ctypes.create_string_buffer(src, len(src))
            out_buf_raw = ctypes.create_string_buffer(total_out)
            in_buf = ZSTD_Buffer(ctypes.cast(in_buf_raw, ctypes.c_void_p), len(src), 0)
            out_buf = ZSTD_Buffer(ctypes.cast(out_buf_raw, ctypes.c_void_p), total_out, 0)

            while out_buf.pos < total_out or in_buf.pos < len(src):
                prev_in, prev_out = in_buf.pos, out_buf.pos
                ret = self.zstd.ZSTD_decompressStream(
                    dstream, ctypes.byref(out_buf), ctypes.byref(in_buf)
                )
                if self.zstd.ZSTD_isError(ret):
                    raise ValueError(f"ZSTD_decompressStream error: {ret}")
                if ret == 0 and in_buf.pos < len(src):
                    self.zstd.ZSTD_initDStream(dstream)
                elif in_buf.pos == prev_in and out_buf.pos == prev_out:
                    break

            joined = out_buf_raw.raw[:total_out]
            out_blobs: list[bytes] = []
            cursor = 0
            for blen in blob_lengths:
                out_blobs.append(joined[cursor : cursor + blen])
                cursor += blen
            return out_blobs
        finally:
            self.zstd.ZSTD_freeDStream(dstream)


CODEC = NativeCompression()


# ---------------------------------------------------------------------------
# Source 2 Resource Container & RERL Parser
# ---------------------------------------------------------------------------


def parse_resource_container(data: bytes) -> dict[str, Any]:
    if len(data) < 16:
        raise ValueError("Resource file shorter than 16-byte header")
    file_size, header_ver, res_ver, block_off_rel, block_count = struct.unpack_from(
        "<IHHII", data, 0
    )
    if header_ver != 12:
        raise ValueError(f"Unexpected Source 2 resource header version: {header_ver}")
    table_start = 8 + block_off_rel
    blocks: list[dict[str, Any]] = []
    by_type: dict[str, bytes] = {}
    for i in range(block_count):
        pos = table_start + i * 12
        btype = data[pos : pos + 4].decode("ascii", errors="replace")
        rel_off, bsize = struct.unpack_from("<II", data, pos + 4)
        abs_off = pos + 4 + rel_off
        bdata = data[abs_off : abs_off + bsize]
        blocks.append({"type": btype, "offset": abs_off, "size": bsize, "data": bdata})
        by_type[btype] = bdata
    return {
        "file_size": file_size,
        "header_version": header_ver,
        "resource_version": res_ver,
        "blocks": blocks,
        "by_type": by_type,
    }


def read_cstr(buf: bytes | memoryview, pos: int) -> tuple[str, int]:
    if isinstance(buf, memoryview):
        raw = buf.tobytes()
        end = raw.find(b"\x00", pos)
        if end < 0:
            return raw[pos:].decode("utf-8", errors="replace"), len(raw)
        return raw[pos:end].decode("utf-8", errors="replace"), end + 1
    end = buf.find(b"\x00", pos)
    if end < 0:
        return buf[pos:].decode("utf-8", errors="replace"), len(buf)
    return buf[pos:end].decode("utf-8", errors="replace"), end + 1


def decode_rerl(block_data: bytes) -> list[dict[str, str]]:
    if len(block_data) < 8:
        return []
    offset, count = struct.unpack_from("<II", block_data, 0)
    if count == 0:
        return []
    pos = offset
    refs: list[dict[str, str]] = []
    for _ in range(count):
        res_id = struct.unpack_from("<Q", block_data, pos)[0]
        str_rel = struct.unpack_from("<i", block_data, pos + 8)[0]
        str_pos = pos + 8 + str_rel
        name, _ = read_cstr(block_data, str_pos)
        refs.append({"id": f"0x{res_id:016X}", "name": name})
        pos += 16
    return refs


# ---------------------------------------------------------------------------
# Source 2 BinaryKV3 Decoder (Versions 0..5 + BlockCompress / LZ4 / ZSTD)
# ---------------------------------------------------------------------------

KV3_MAGIC0 = 0x03564B56
KV3_ENCODING_BINARY = bytes(
    [0x00, 0x05, 0x86, 0x1B, 0xD8, 0xF7, 0xC1, 0x40, 0xAD, 0x82, 0x75, 0xA4, 0x82, 0x67, 0xE7, 0x14]
)
KV3_ENCODING_BC = bytes(
    [0x46, 0x1A, 0x79, 0x95, 0xBC, 0x95, 0x6C, 0x4F, 0xA7, 0x0B, 0x05, 0xBC, 0xA1, 0xB7, 0xDF, 0xD2]
)
KV3_ENCODING_LZ4 = bytes(
    [0x8A, 0x34, 0x47, 0x68, 0xA1, 0x63, 0x5C, 0x4F, 0xA1, 0x97, 0x53, 0x80, 0x6F, 0xD9, 0xB1, 0x19]
)


def block_fast_decompress(buf: bytes, start: int) -> bytes:
    raw_size = struct.unpack_from("<I", buf, start)[0]
    pos = start + 4
    if raw_size >= 0x80000000:
        size = raw_size & 0x7FFFFFFF
        return buf[pos : pos + size]
    size = raw_size
    out = bytearray(size)
    out_pos = 0
    mask = 0
    bits_left = 0
    while out_pos < size:
        if bits_left == 0:
            mask = struct.unpack_from("<H", buf, pos)[0]
            pos += 2
            bits_left = 16
        if mask & 1:
            off_sz = struct.unpack_from("<H", buf, pos)[0]
            pos += 2
            offset = (off_sz >> 4) + 1
            length = (off_sz & 0xF) + 3
            src_idx = out_pos - offset
            for _ in range(length):
                out[out_pos] = out[src_idx]
                out_pos += 1
                src_idx += 1
        else:
            out[out_pos] = buf[pos]
            out_pos += 1
            pos += 1
        mask >>= 1
        bits_left -= 1
    return bytes(out)


class LaneBuffer:
    __slots__ = ("b1", "p1", "b2", "p2", "b4", "p4", "b8", "p8")

    def __init__(
        self,
        b1: bytes = b"",
        b2: bytes = b"",
        b4: bytes = b"",
        b8: bytes = b"",
    ) -> None:
        self.b1 = b1
        self.p1 = 0
        self.b2 = b2
        self.p2 = 0
        self.b4 = b4
        self.p4 = 0
        self.b8 = b8
        self.p8 = 0

    def u8(self) -> int:
        v = self.b1[self.p1]
        self.p1 += 1
        return v

    def i8(self) -> int:
        v = struct.unpack_from("<b", self.b1, self.p1)[0]
        self.p1 += 1
        return v

    def i16(self) -> int:
        v = struct.unpack_from("<h", self.b2, self.p2)[0]
        self.p2 += 2
        return v

    def u16(self) -> int:
        v = struct.unpack_from("<H", self.b2, self.p2)[0]
        self.p2 += 2
        return v

    def i32(self) -> int:
        v = struct.unpack_from("<i", self.b4, self.p4)[0]
        self.p4 += 4
        return v

    def u32(self) -> int:
        v = struct.unpack_from("<I", self.b4, self.p4)[0]
        self.p4 += 4
        return v

    def f32(self) -> float:
        v = struct.unpack_from("<f", self.b4, self.p4)[0]
        self.p4 += 4
        return v

    def i64(self) -> int:
        v = struct.unpack_from("<q", self.b8, self.p8)[0]
        self.p8 += 8
        return v

    def u64(self) -> int:
        v = struct.unpack_from("<Q", self.b8, self.p8)[0]
        self.p8 += 8
        return v

    def f64(self) -> float:
        v = struct.unpack_from("<d", self.b8, self.p8)[0]
        self.p8 += 8
        return v


def _align(offset: int, alignment: int) -> int:
    rem = offset % alignment
    return offset if rem == 0 else offset + (alignment - rem)


def _clean_float(val: float) -> float | str:
    if math.isnan(val):
        return "NaN"
    if math.isinf(val):
        return "Inf" if val > 0 else "-Inf"
    return val


def decode_binary_kv3(block: bytes, keep_blobs_as_bytes: bool = False) -> Any:
    if len(block) < 4:
        return None
    magic = struct.unpack_from("<I", block, 0)[0]

    # Text KV3 fallback ("<!--")
    if magic == 0x2D2D213C:
        end = block.find(b"\x00")
        txt = block[: end if end >= 0 else len(block)].decode("utf-8", errors="replace")
        return {"_kv3_text": txt}

    # Legacy Version 0 (VKV\x03)
    if magic == KV3_MAGIC0:
        encoding_guid = block[4:20]
        pos = 36
        if encoding_guid == KV3_ENCODING_BC:
            uncomp = block_fast_decompress(block, pos)
        elif encoding_guid == KV3_ENCODING_LZ4:
            out_len = struct.unpack_from("<i", block, pos)[0]
            uncomp = CODEC.decompress_lz4(block[pos + 4 :], out_len)
        else:
            uncomp = block[pos:]

        upos = 0
        str_count = struct.unpack_from("<I", uncomp, upos)[0]
        upos += 4
        strings: list[str] = []
        for _ in range(str_count):
            s, upos = read_cstr(uncomp, upos)
            strings.append(s)

        def get_str0(idx: int) -> str:
            return strings[idx] if 0 <= idx < len(strings) else ""

        def read_type0() -> tuple[int, int]:
            nonlocal upos
            db = uncomp[upos]
            upos += 1
            fl = 0
            if db & 0x80:
                raw_fl = uncomp[upos]
                upos += 1
                if raw_fl & 1:
                    fl = 1
                elif raw_fl & 2:
                    fl = 2
                elif raw_fl & 8:
                    fl = 3
                elif raw_fl & 16:
                    fl = 4
                elif raw_fl & 32:
                    fl = 5
            return db & 0x7F, fl

        def read_val0(dtype: int, fl: int) -> Any:
            nonlocal upos
            if dtype == 1:
                return None
            if dtype == 2:
                v = uncomp[upos] != 0
                upos += 1
                return v
            if dtype == 13:
                return True
            if dtype == 14:
                return False
            if dtype == 15:
                return 0
            if dtype == 16:
                return 1
            if dtype == 3:
                v = struct.unpack_from("<q", uncomp, upos)[0]
                upos += 8
                return v
            if dtype == 4:
                v = struct.unpack_from("<Q", uncomp, upos)[0]
                upos += 8
                return v
            if dtype == 11:
                v = struct.unpack_from("<i", uncomp, upos)[0]
                upos += 4
                return v
            if dtype == 12:
                v = struct.unpack_from("<I", uncomp, upos)[0]
                upos += 4
                return v
            if dtype == 5:
                v = _clean_float(struct.unpack_from("<d", uncomp, upos)[0])
                upos += 8
                return v
            if dtype == 17:
                return 0.0
            if dtype == 18:
                return 1.0
            if dtype == 6:
                sid = struct.unpack_from("<i", uncomp, upos)[0]
                upos += 4
                sval = get_str0(sid)
                return {"_flag": fl, "_value": sval} if fl in (1, 2, 3, 4) else sval
            if dtype == 7:
                blen = struct.unpack_from("<i", uncomp, upos)[0]
                upos += 4
                raw_b = uncomp[upos : upos + blen]
                upos += blen
                return raw_b if keep_blobs_as_bytes else f"<blob:{len(raw_b)}B>"
            if dtype == 8:
                alen = struct.unpack_from("<i", uncomp, upos)[0]
                upos += 4
                arr = []
                for _ in range(alen):
                    dt, df = read_type0()
                    arr.append(read_val0(dt, df))
                return arr
            if dtype == 10:
                alen = struct.unpack_from("<i", uncomp, upos)[0]
                upos += 4
                dt, df = read_type0()
                return [read_val0(dt, df) for _ in range(alen)]
            if dtype == 9:
                olen = struct.unpack_from("<i", uncomp, upos)[0]
                upos += 4
                obj: dict[str, Any] = {}
                for _ in range(olen):
                    kid = struct.unpack_from("<i", uncomp, upos)[0]
                    upos += 4
                    kname = get_str0(kid)
                    dt, df = read_type0()
                    obj[kname] = read_val0(dt, df)
                return obj
            raise ValueError(f"Unsupported KV3 v0 node type: {dtype}")

        rt, rf = read_type0()
        return read_val0(rt, rf)

    version = magic & 0xFF
    sig = magic & 0xFFFFFF00
    if sig != 0x4B563300 or not (1 <= version <= 5):
        raise ValueError(f"Unsupported KV3 magic: 0x{magic:08X}")

    pos = 4
    _format_guid = block[pos : pos + 16]
    pos += 16
    comp_method = struct.unpack_from("<I", block, pos)[0]
    pos += 4

    comp_frame_size = 0
    count_b2 = 0
    count_types = 0
    count_blocks = 0
    size_blobs_bytes = 0
    size_block_comp_sizes = 0
    count_b1_buf2 = 0
    count_b2_buf2 = 0
    count_b4_buf2 = 0
    count_b8_buf2 = 0
    count_objs_buf2 = 0

    if version == 1:
        count_b1, count_b4, count_b8, size_uncomp_total = struct.unpack_from("<iiii", block, pos)
        pos += 16
        size_comp_total = len(block) - pos
        size_uncomp_buf1 = size_uncomp_total
        size_comp_buf1 = size_comp_total
        size_uncomp_buf2 = 0
        size_comp_buf2 = 0
    else:
        comp_dict_id, comp_frame_size = struct.unpack_from("<HH", block, pos)
        pos += 4
        if comp_dict_id != 0:
            raise ValueError(f"Unsupported KV3 compression dictionary {comp_dict_id}")
        (
            count_b1,
            count_b4,
            count_b8,
            count_types,
            _count_objs,
            _count_arrs,
            size_uncomp_total,
            size_comp_total,
            count_blocks,
            size_blobs_bytes,
        ) = struct.unpack_from("<iiiiHHiiii", block, pos)
        pos += 36

        if version >= 4:
            count_b2, size_block_comp_sizes = struct.unpack_from("<ii", block, pos)
            pos += 8

        if version >= 5:
            (
                size_uncomp_buf1,
                size_comp_buf1,
                size_uncomp_buf2,
                size_comp_buf2,
                count_b1_buf2,
                count_b2_buf2,
                count_b4_buf2,
                count_b8_buf2,
                _count_nodes,
                count_objs_buf2,
                _count_arrays5,
                _count_array_elems5,
            ) = struct.unpack_from("<12i", block, pos)
            pos += 48
        else:
            size_uncomp_buf1 = size_uncomp_total
            size_comp_buf1 = size_comp_total
            size_uncomp_buf2 = 0
            size_comp_buf2 = 0

    def read_buf_data(uncomp_sz: int, comp_sz: int) -> bytes:
        nonlocal pos
        if comp_method == 0:
            out = block[pos : pos + uncomp_sz]
            pos += uncomp_sz
            return out
        if comp_method == 1:
            out = CODEC.decompress_lz4(block[pos : pos + comp_sz], uncomp_sz)
            pos += comp_sz
            return out
        if comp_method == 2:
            out = CODEC.decompress_zstd(block[pos : pos + comp_sz], uncomp_sz)
            pos += comp_sz
            return out
        raise ValueError(f"Unsupported KV3 compression method: {comp_method}")

    size_decomp_buf1 = (
        size_uncomp_buf1 + size_blobs_bytes
        if (version < 5 and comp_method == 2)
        else size_uncomp_buf1
    )
    buf1_full = read_buf_data(size_decomp_buf1, size_comp_buf1)
    buf1_span = buf1_full[:size_uncomp_buf1]

    off = 0
    b1_1 = buf1_span[off : off + count_b1] if count_b1 > 0 else b""
    off += count_b1
    if count_b2 > 0:
        off = _align(off, 2)
        b1_2 = buf1_span[off : off + count_b2 * 2]
        off += count_b2 * 2
    else:
        b1_2 = b""
    if count_b4 > 0:
        off = _align(off, 4)
        b1_4 = buf1_span[off : off + count_b4 * 4]
        off += count_b4 * 4
    else:
        b1_4 = b""
    if count_b8 > 0:
        off = _align(off, 8)
        b1_8 = buf1_span[off : off + count_b8 * 8]
        off += count_b8 * 8
    else:
        b1_8 = b""
        if version < 5:
            off = _align(off, 8)

    lane1 = LaneBuffer(b1_1, b1_2, b1_4, b1_8)
    count_strings = lane1.i32()
    strings_v: list[str] = []

    blob_meta_buf = b""
    types_bytes = b""
    obj_lengths_bytes = b""

    if version >= 5:
        s_cursor = lane1.p1
        for _ in range(count_strings):
            s_val, s_cursor = read_cstr(lane1.b1, s_cursor)
            strings_v.append(s_val)
        lane1.p1 = s_cursor
        aux_lane = lane1

        buf2_span = read_buf_data(size_uncomp_buf2, size_comp_buf2)
        off2 = count_objs_buf2 * 4
        obj_lengths_bytes = buf2_span[:off2]

        b2_1 = buf2_span[off2 : off2 + count_b1_buf2] if count_b1_buf2 > 0 else b""
        off2 += count_b1_buf2
        if count_b2_buf2 > 0:
            off2 = _align(off2, 2)
            b2_2 = buf2_span[off2 : off2 + count_b2_buf2 * 2]
            off2 += count_b2_buf2 * 2
        else:
            b2_2 = b""
        if count_b4_buf2 > 0:
            off2 = _align(off2, 4)
            b2_4 = buf2_span[off2 : off2 + count_b4_buf2 * 4]
            off2 += count_b4_buf2 * 4
        else:
            b2_4 = b""
        if count_b8_buf2 > 0:
            off2 = _align(off2, 8)
            b2_8 = buf2_span[off2 : off2 + count_b8_buf2 * 8]
            off2 += count_b8_buf2 * 8
        else:
            b2_8 = b""

        types_bytes = buf2_span[off2 : off2 + count_types]
        off2 += count_types
        if count_blocks > 0:
            blob_meta_buf = buf2_span[off2:]
        main_lane = LaneBuffer(b2_1, b2_2, b2_4, b2_8)
    else:
        aux_lane = lane1
        main_lane = lane1
        s_start = off
        for _ in range(count_strings):
            s_val, off = read_cstr(buf1_span, off)
            strings_v.append(s_val)
        types_len = (
            (size_uncomp_total - off - 4)
            if version == 1
            else (count_types - off + s_start)
        )
        types_bytes = buf1_span[off : off + types_len]
        off += types_len
        if count_blocks > 0:
            blob_meta_buf = buf1_span[off:]

    blobs: list[bytes] = []
    if count_blocks > 0:
        end_lens = count_blocks * 4
        blob_lengths = list(struct.unpack_from(f"<{count_blocks}i", blob_meta_buf, 0))
        # Skip 4-byte 0xFFEEDD00 trailer after blob lengths
        frame_sizes_buf = blob_meta_buf[end_lens + 4 :]
        if comp_method == 0:
            for blen in blob_lengths:
                blobs.append(block[pos : pos + blen])
                pos += blen
        elif comp_method == 1:
            fs_pos = 0
            dict_tail = b""
            for blen in blob_lengths:
                chunks: list[bytes] = []
                got = 0
                while got < blen:
                    c_len = struct.unpack_from("<H", frame_sizes_buf, fs_pos)[0]
                    fs_pos += 2
                    c_src = block[pos : pos + c_len]
                    pos += c_len
                    max_chunk = min(comp_frame_size or blen, blen - got)
                    dec_chunk = CODEC.decompress_lz4_with_dict(c_src, max_chunk, dict_tail)
                    chunks.append(dec_chunk)
                    got += len(dec_chunk)
                    dict_tail = (dict_tail + dec_chunk)[-65536:]
                blobs.append(b"".join(chunks))
        elif comp_method == 2:
            if version >= 5:
                comp_blobs_sz = size_comp_total - size_comp_buf1 - size_comp_buf2
                blobs = CODEC.decompress_zstd_blobs(block[pos : pos + comp_blobs_sz], blob_lengths)
                pos += comp_blobs_sz
            else:
                b_cursor = size_uncomp_buf1
                for blen in blob_lengths:
                    blobs.append(buf1_full[b_cursor : b_cursor + blen])
                    b_cursor += blen

    t_pos = 0
    ol_pos = 0
    blob_idx = 0

    def get_str(sid: int) -> str:
        return strings_v[sid] if 0 <= sid < len(strings_v) else ""

    def read_type() -> tuple[int, int]:
        nonlocal t_pos
        db = types_bytes[t_pos]
        t_pos += 1
        fl = 0
        if version >= 3:
            if db & 0x80:
                fl = types_bytes[t_pos]
                t_pos += 1
            if db & 0x40:
                t_pos += 1
            db &= 0x3F
        else:
            if db & 0x80:
                raw_fl = types_bytes[t_pos]
                t_pos += 1
                if raw_fl & 1:
                    fl = 1
                elif raw_fl & 2:
                    fl = 2
                elif raw_fl & 8:
                    fl = 3
                elif raw_fl & 16:
                    fl = 4
                elif raw_fl & 32:
                    fl = 5
            db &= 0x7F
        return db, fl

    def read_packed_array(elem_type: int, lane: LaneBuffer, count: int) -> list[Any] | None:
        if elem_type == 2:
            raw = lane.b1[lane.p1 : lane.p1 + count]
            lane.p1 += count
            return [b != 0 for b in raw]
        if elem_type == 22:
            vals = list(struct.unpack_from(f"<{count}b", lane.b1, lane.p1))
            lane.p1 += count
            return vals
        if elem_type == 23:
            raw = lane.b1[lane.p1 : lane.p1 + count]
            lane.p1 += count
            return list(raw)
        if elem_type == 20:
            vals = list(struct.unpack_from(f"<{count}h", lane.b2, lane.p2))
            lane.p2 += count * 2
            return vals
        if elem_type == 21:
            vals = list(struct.unpack_from(f"<{count}H", lane.b2, lane.p2))
            lane.p2 += count * 2
            return vals
        if elem_type == 11:
            vals = list(struct.unpack_from(f"<{count}i", lane.b4, lane.p4))
            lane.p4 += count * 4
            return vals
        if elem_type == 12:
            vals = list(struct.unpack_from(f"<{count}I", lane.b4, lane.p4))
            lane.p4 += count * 4
            return vals
        if elem_type == 19:
            vals = [_clean_float(x) for x in struct.unpack_from(f"<{count}f", lane.b4, lane.p4)]
            lane.p4 += count * 4
            return vals
        if elem_type == 3:
            vals = list(struct.unpack_from(f"<{count}q", lane.b8, lane.p8))
            lane.p8 += count * 8
            return vals
        if elem_type == 4:
            vals = list(struct.unpack_from(f"<{count}Q", lane.b8, lane.p8))
            lane.p8 += count * 8
            return vals
        if elem_type == 5:
            vals = [_clean_float(x) for x in struct.unpack_from(f"<{count}d", lane.b8, lane.p8)]
            lane.p8 += count * 8
            return vals
        return None

    def read_val(dtype: int, fl: int, lane: LaneBuffer) -> Any:
        nonlocal ol_pos, blob_idx
        if dtype == 1:
            return None
        if dtype == 13:
            return True
        if dtype == 14:
            return False
        if dtype == 15:
            return 0
        if dtype == 16:
            return 1
        if dtype == 17:
            return 0.0
        if dtype == 18:
            return 1.0
        if dtype == 26:
            return 0
        if dtype == 27:
            return 1
        if dtype == 2:
            return lane.u8() != 0
        if dtype == 22:
            return lane.i8()
        if dtype == 23:
            return lane.u8()
        if dtype == 20:
            return lane.i16()
        if dtype == 21:
            return lane.u16()
        if dtype == 11:
            return lane.i32()
        if dtype == 12:
            return lane.u32()
        if dtype == 19:
            return _clean_float(lane.f32())
        if dtype == 3:
            return lane.i64()
        if dtype == 4:
            return lane.u64()
        if dtype == 5:
            return _clean_float(lane.f64())
        if dtype == 6:
            return get_str(main_lane.i32())
        if dtype == 7:
            if version < 2:
                blen = main_lane.i32()
                b = main_lane.b1[main_lane.p1 : main_lane.p1 + blen]
                main_lane.p1 += blen
            else:
                b = blobs[blob_idx]
                blob_idx += 1
            return b if keep_blobs_as_bytes else f"<blob:{len(b)}B>"
        if dtype == 8:
            alen = main_lane.i32()
            out_arr = []
            for _ in range(alen):
                dt, df = read_type()
                out_arr.append(read_val(dt, df, main_lane))
            return out_arr
        if dtype in (10, 24, 25):
            alen = main_lane.i32() if dtype == 10 else main_lane.u8()
            sub_t, sub_f = read_type()
            elem_lane = aux_lane if dtype == 25 else main_lane
            if dtype in (10, 24, 25) and sub_t == 23 and keep_blobs_as_bytes:
                raw_bytes = elem_lane.b1[elem_lane.p1 : elem_lane.p1 + alen]
                elem_lane.p1 += alen
                return raw_bytes
            packed = read_packed_array(sub_t, elem_lane, alen)
            if packed is not None:
                return packed
            return [read_val(sub_t, sub_f, elem_lane) for _ in range(alen)]
        if dtype == 9:
            if version >= 5:
                olen = struct.unpack_from("<i", obj_lengths_bytes, ol_pos)[0]
                ol_pos += 4
            else:
                olen = main_lane.i32()
            obj: dict[str, Any] = {}
            for _ in range(olen):
                kname = get_str(main_lane.i32())
                dt, df = read_type()
                obj[kname] = read_val(dt, df, main_lane)
            return obj
        raise ValueError(f"Unknown KV3 node type: {dtype}")

    rt, rf = read_type()
    return read_val(rt, rf, main_lane)


# ---------------------------------------------------------------------------
# Panorama Decoders (.vxml_c -> .xml, .vcss_c -> .css, .vjs_c -> .js)
# ---------------------------------------------------------------------------


def parse_panorama_data_block(
    data_block: bytes, resource_version: int, is_plaintext_js: bool = False
) -> tuple[str, list[dict[str, Any]], int]:
    if is_plaintext_js:
        return data_block.decode("utf-8", errors="replace"), [], 0
    if len(data_block) < 6:
        return data_block.decode("utf-8", errors="replace"), [], 0
    crc32, img_count = struct.unpack_from("<IH", data_block, 0)
    pos = 6
    has_img_crc = resource_version >= 3
    images: list[dict[str, Any]] = []
    for _ in range(img_count):
        name, pos = read_cstr(data_block, pos)
        w, h = struct.unpack_from("<HH", data_block, pos)
        pos += 4
        icrc = 0
        if has_img_crc:
            icrc = struct.unpack_from("<I", data_block, pos)[0]
            pos += 4
        images.append({"name": name, "width": w, "height": h, "crc32": f"0x{icrc:08X}"})
    text = data_block[pos:].decode("utf-8", errors="replace")
    return text, images, crc32


def _laco_subnodes(node: dict[str, Any]) -> list[dict[str, Any]]:
    if "vecChildren" in node and isinstance(node["vecChildren"], list):
        return [c for c in node["vecChildren"] if isinstance(c, dict)]
    if "child" in node and isinstance(node["child"], dict):
        return [node["child"]]
    return []


def _format_laco_attr_val(attr_val: dict[str, Any]) -> str:
    val = str(attr_val.get("name", ""))
    etype = str(attr_val.get("eType", ""))
    if etype == "REFERENCE_COMPILED":
        return f'"s2r://{val}"'
    if etype == "REFERENCE_PASSTHROUGH":
        return f'"file://{val}"'
    return f'"{html.escape(val, quote=True)}"'


def _print_laco_node(node: dict[str, Any], out: io.StringIO, indent: int = 0) -> None:
    pad = "    " * indent
    etype = str(node.get("eType", ""))

    def print_panel_base(tag: str) -> None:
        subs = _laco_subnodes(node)
        attrs = [n for n in subs if n.get("eType") == "PANEL_ATTRIBUTE"]
        children = [n for n in subs if n.get("eType") != "PANEL_ATTRIBUTE"]
        attr_str = ""
        for a in attrs:
            aname = a.get("name", "")
            aval = a.get("child", {})
            if isinstance(aval, dict):
                attr_str += f" {aname}={_format_laco_attr_val(aval)}"
        if not children:
            out.write(f"{pad}<{tag}{attr_str} />\n")
            return
        out.write(f"{pad}<{tag}{attr_str}>\n")
        for ch in children:
            _print_laco_node(ch, out, indent + 1)
        out.write(f"{pad}</{tag}>\n")

    if etype == "ROOT":
        print_panel_base("root")
    elif etype == "STYLES":
        print_panel_base("styles")
    elif etype == "SCRIPTS":
        print_panel_base("scripts")
    elif etype == "SNIPPETS":
        print_panel_base("snippets")
    elif etype == "PANEL":
        print_panel_base(str(node.get("name", "Panel")))
    elif etype == "INCLUDE":
        ref = node.get("child", {})
        if isinstance(ref, dict):
            out.write(f"{pad}<include src={_format_laco_attr_val(ref)} />\n")
    elif etype == "SCRIPT_BODY":
        content = str(node.get("name", ""))
        out.write(f"{pad}<script><![CDATA[{content}]]></script>\n")
    elif etype == "SNIPPET":
        sname = html.escape(str(node.get("name", "")), quote=True)
        out.write(f'{pad}<snippet name="{sname}">\n')
        for ch in _laco_subnodes(node):
            if ch.get("eType") != "PANEL_ATTRIBUTE":
                _print_laco_node(ch, out, indent + 1)
        out.write(f"{pad}</snippet>\n")


def decode_panorama_xml(res_bytes: bytes) -> str:
    res = parse_resource_container(res_bytes)
    by_type = res["by_type"]
    if "LaCo" in by_type:
        laco = decode_binary_kv3(by_type["LaCo"])
        root = laco.get("m_AST", {}).get("m_pRoot") if isinstance(laco, dict) else None
        if isinstance(root, dict):
            buf = io.StringIO()
            buf.write("<!-- xml reconstructed from Source 2 LaCo AST -->\n")
            _print_laco_node(root, buf, 0)
            return buf.getvalue()
    text, _, _ = parse_panorama_data_block(by_type.get("DATA", b""), res["resource_version"])
    return text


def prettify_css(raw_css: str) -> str:
    out: list[str] = []
    indent = 0
    in_str = False
    quote_ch = ""
    at_line_start = True

    def emit(s: str) -> None:
        nonlocal at_line_start
        if not s:
            return
        if at_line_start and s not in ("\n",):
            out.append("    " * max(indent, 0))
            at_line_start = False
        out.append(s)
        if s.endswith("\n"):
            at_line_start = True

    i = 0
    n = len(raw_css)
    while i < n:
        c = raw_css[i]
        if in_str:
            emit(c)
            if c == quote_ch and (i == 0 or raw_css[i - 1] != "\\"):
                in_str = False
        else:
            if c in ('"', "'") and (i == 0 or raw_css[i - 1] != "\\"):
                in_str = True
                quote_ch = c
                emit(c)
            elif c == ";":
                emit(";\n")
            elif c == "{":
                if not at_line_start:
                    emit(" ")
                emit("{\n")
                indent += 1
            elif c == "}":
                if not at_line_start:
                    emit("\n")
                indent = max(0, indent - 1)
                emit("}\n\n")
            elif c in ("\r", "\n"):
                if not at_line_start:
                    emit("\n")
            elif c in (" ", "\t") and at_line_start:
                pass
            else:
                emit(c)
        i += 1
    return "".join(out)


def decode_panorama_css(res_bytes: bytes) -> str:
    res = parse_resource_container(res_bytes)
    by_type = res["by_type"]
    rerl = decode_rerl(by_type["RERL"]) if "RERL" in by_type else []
    text, images, crc32 = parse_panorama_data_block(
        by_type.get("DATA", b""), res["resource_version"]
    )
    header_lines = [
        f"/* Decoded from Source 2 .vcss_c (ver={res['resource_version']}, crc32=0x{crc32:08X}, images={len(images)}, rerl={len(rerl)}) */"
    ]
    if not text.strip():
        header_lines.append(
            "/* Runtime CSS body is empty (compile-time @define token sheet; SrMa block present). */"
        )
    if images and len(images) <= 30:
        for img in images:
            header_lines.append(f"/* image: {img['name']} ({img['width']}x{img['height']}) */")
    elif images:
        header_lines.append(f"/* {len(images)} embedded Panorama image entries omitted from comment header */")
    pretty = prettify_css(text) if "SrMa" in by_type and text.strip() else text
    return "\n".join(header_lines) + "\n\n" + pretty


def decode_panorama_js(res_bytes: bytes) -> str:
    res = parse_resource_container(res_bytes)
    is_plain = res["resource_version"] >= 4
    text, _, _ = parse_panorama_data_block(
        res["by_type"].get("DATA", b""), res["resource_version"], is_plaintext_js=is_plain
    )
    return text


# ---------------------------------------------------------------------------
# MurmurHash2 & EntityLump (.vents_c) Decoder
# ---------------------------------------------------------------------------


def murmur_hash2_vrf(key: str) -> int:
    if not key:
        return 0
    raw = bytearray(key.encode("utf-8"))
    for idx, b in enumerate(raw):
        if 0x41 <= b <= 0x5A:
            raw[idx] = b + 0x20
    seed = 0x31415926
    m = 0x5BD1E995
    length = len(raw)
    h = (seed ^ length) & 0xFFFFFFFF
    i = 0
    while i <= length - 4:
        k = struct.unpack_from("<I", raw, i)[0]
        k = (k * m) & 0xFFFFFFFF
        k ^= k >> 24
        k = (k * m) & 0xFFFFFFFF
        h = ((h * m) ^ k) & 0xFFFFFFFF
        i += 4
    rem = length - i
    if rem > 0:
        tail = 0
        for j in range(length - 1, i - 1, -1):
            tail = ((tail << 8) | raw[j]) & 0xFFFFFFFF
        h = ((h ^ tail) * m) & 0xFFFFFFFF
    h ^= h >> 13
    h = (h * m) & 0xFFFFFFFF
    h ^= h >> 15
    return h & 0xFFFFFFFF


def load_known_entity_keys() -> dict[int, str]:
    table: dict[int, str] = {}
    if VRF_KNOWN_KEYS_CS.is_file():
        text = VRF_KNOWN_KEYS_CS.read_text(encoding="utf-8", errors="replace")
        for match in re.finditer(r'^\s*"([^"]+)",\s*$', text, re.MULTILINE):
            key = match.group(1)
            table[murmur_hash2_vrf(key)] = key.lower()
    # Ensure core Dota 2 entity keys are always present
    fallback_keys = [
        "classname",
        "targetname",
        "origin",
        "angles",
        "scales",
        "model",
        "skin",
        "hammeruniqueid",
        "spawnflags",
        "teamnumber",
        "effect_name",
        "start_active",
        "inner_radius",
        "outer_radius",
    ]
    for k in fallback_keys:
        table.setdefault(murmur_hash2_vrf(k), k)
    return table


def _parse_binary_entity_kv_blob(blob: bytes, known_keys: dict[int, str]) -> dict[str, Any]:
    if len(blob) < 12:
        return {}
    ver, kv_count, attr_count = struct.unpack_from("<III", blob, 0)
    if ver != 1:
        return {"_unsupported_entity_blob_version": ver}
    pos = 12
    props: dict[str, Any] = {}

    def read_typed() -> Any:
        nonlocal pos
        ftype = struct.unpack_from("<I", blob, pos)[0]
        pos += 4
        if ftype == 0x06:  # Boolean
            v = blob[pos] != 0
            pos += 1
            return v
        if ftype == 0x01:  # Float
            v = _clean_float(struct.unpack_from("<f", blob, pos)[0])
            pos += 4
            return v
        if ftype == 0x22:  # Float64
            v = _clean_float(struct.unpack_from("<d", blob, pos)[0])
            pos += 8
            return v
        if ftype == 0x09:  # Color32
            rgba = list(blob[pos : pos + 4])
            pos += 4
            return rgba
        if ftype == 0x05:  # Integer
            v = struct.unpack_from("<i", blob, pos)[0]
            pos += 4
            return v
        if ftype == 0x25:  # UInt
            v = struct.unpack_from("<I", blob, pos)[0]
            pos += 4
            return v
        if ftype == 0x1A:  # Integer64
            v = struct.unpack_from("<q", blob, pos)[0]
            pos += 8
            return v
        if ftype == 0x21:  # UInt64
            v = struct.unpack_from("<Q", blob, pos)[0]
            pos += 8
            return v
        if ftype in (0x03, 0x27):  # Vector or QAngle
            x, y, z = struct.unpack_from("<fff", blob, pos)
            pos += 12
            return f"{x:g} {y:g} {z:g}"
        if ftype == 0x1E:  # CString
            s, pos = read_cstr(blob, pos)
            return s
        raise ValueError(f"Unknown EntityFieldType 0x{ftype:X} at pos {pos}")

    for _ in range(kv_count):
        khash = struct.unpack_from("<I", blob, pos)[0]
        pos += 4
        val = read_typed()
        kname = known_keys.get(khash, f"vrf_unknown_key_{khash}")
        props[kname] = val

    for _ in range(attr_count):
        khash = struct.unpack_from("<I", blob, pos)[0]
        pos += 4
        kname, pos = read_cstr(blob, pos)
        val = read_typed()
        known_keys.setdefault(khash, kname.lower())
        props[kname.lower()] = val

    return props


def _stringify_ent_prop(val: Any) -> str:
    if isinstance(val, list):
        return " ".join(str(x) for x in val)
    if isinstance(val, dict):
        return json.dumps(val, ensure_ascii=False)
    return str(val)


def decode_entity_lump(
    res_bytes: bytes, known_keys: dict[int, str]
) -> tuple[dict[str, Any], str]:
    res = parse_resource_container(res_bytes)
    by_type = res["by_type"]
    rerl = decode_rerl(by_type["RERL"]) if "RERL" in by_type else []
    data_kv = decode_binary_kv3(by_type["DATA"], keep_blobs_as_bytes=True)

    lump_name = data_kv.get("m_name", "") if isinstance(data_kv, dict) else ""
    child_lumps = data_kv.get("m_childLumps", []) if isinstance(data_kv, dict) else []
    raw_ents = data_kv.get("m_entityKeyValues", []) if isinstance(data_kv, dict) else []

    entities: list[dict[str, Any]] = []
    class_counts: Counter[str] = Counter()
    named_entities: list[dict[str, Any]] = []
    dump_lines: list[str] = []

    for idx, ekv in enumerate(raw_ents):
        if not isinstance(ekv, dict):
            continue
        props: dict[str, Any] = {}
        if "keyValues3Data" in ekv and isinstance(ekv["keyValues3Data"], dict):
            vals = ekv["keyValues3Data"].get("values", {})
            if isinstance(vals, dict):
                for k, v in vals.items():
                    if isinstance(v, (bytes, bytearray)):
                        props[k.lower()] = list(v)
                    else:
                        props[k.lower()] = v
        elif "m_keyValuesData" in ekv:
            raw_blob = ekv["m_keyValuesData"]
            if isinstance(raw_blob, list):
                raw_blob = bytes(raw_blob)
            if isinstance(raw_blob, (bytes, bytearray)):
                props = _parse_binary_entity_kv_blob(bytes(raw_blob), known_keys)

        classname = str(props.get("classname", ""))
        if not classname:
            continue
        class_counts[classname] += 1

        conns_out: list[dict[str, Any]] = []
        for conn in ekv.get("m_connections", []) or []:
            if isinstance(conn, dict):
                conns_out.append(
                    {
                        "output": conn.get("m_outputName", ""),
                        "target": conn.get("m_targetName", ""),
                        "input": conn.get("m_inputName", ""),
                        "param": conn.get("m_overrideParam", ""),
                        "delay": conn.get("m_flDelay", 0.0),
                        "times_to_fire": conn.get("m_nTimesToFire", -1),
                    }
                )

        ent_record: dict[str, Any] = {"index": idx, "properties": props}
        if conns_out:
            ent_record["connections"] = conns_out
        entities.append(ent_record)

        tname = str(props.get("targetname", "")).strip()
        if tname or conns_out or classname in (
            "info_target",
            "trigger_multiple",
            "npc_dota_scripted_spawner",
            "npc_dota_neutral_spawner",
            "ent_dota_lightinfo",
            "env_global_light",
            "worldspawn",
        ):
            named_entities.append(
                {
                    "index": idx,
                    "classname": classname,
                    "targetname": tname,
                    "origin": props.get("origin", ""),
                    "angles": props.get("angles", ""),
                    "model": props.get("model", ""),
                    "effect_name": props.get("effect_name", ""),
                    "connections": conns_out,
                }
            )

        dump_lines.append(f"===={idx}====")
        for pk, pv in props.items():
            dump_lines.append(f"{pk:<30} {_stringify_ent_prop(pv)}")
        for c in conns_out:
            delay_part = f"Delay={c['delay']} " if c["delay"] and float(c["delay"]) > 0 else ""
            ttf = c["times_to_fire"]
            ttf_part = "OnlyOnce " if ttf == 1 else (f"Only{ttf}Times " if ttf and ttf >= 2 else "")
            param_part = (
                f" {c['param']}" if c["param"] and c["param"] != "(null)" else ""
            )
            dump_lines.append(
                f"@{c['output']} {delay_part}{ttf_part}{c['input']} {c['target']}{param_part}"
            )
        dump_lines.append("")

    structured = {
        "lump_name": lump_name,
        "child_lumps": child_lumps,
        "rerl": rerl,
        "entity_count": len(entities),
        "class_counts": dict(class_counts.most_common()),
        "notable_entities": named_entities,
        "entities": entities,
    }
    return structured, "\n".join(dump_lines)


def decode_generic_kv3_resource(res_bytes: bytes) -> dict[str, Any]:
    res = parse_resource_container(res_bytes)
    by_type = res["by_type"]
    rerl = decode_rerl(by_type["RERL"]) if "RERL" in by_type else []
    decoded_blocks: dict[str, Any] = {}
    for b in res["blocks"]:
        btype = b["type"]
        if btype in ("DATA", "MDAT", "CTRL", "ASEQ", "AGRP", "PHYS"):
            try:
                decoded_blocks[btype] = decode_binary_kv3(b["data"], keep_blobs_as_bytes=False)
            except Exception as exc:  # noqa: BLE001
                decoded_blocks[btype] = {"_decode_note": str(exc), "_size": b["size"]}
    return {
        "resource_version": res["resource_version"],
        "blocks": [{"type": b["type"], "size": b["size"]} for b in res["blocks"]],
        "rerl": rerl,
        "kv3_blocks": decoded_blocks,
    }


def summarize_asset_resource(rel_path: str, raw_bytes: bytes) -> dict[str, Any]:
    res = parse_resource_container(raw_bytes)
    by_type = res["by_type"]
    rerl = decode_rerl(by_type["RERL"]) if "RERL" in by_type else []
    entry: dict[str, Any] = {
        "path": rel_path,
        "size_bytes": len(raw_bytes),
        "resource_version": res["resource_version"],
        "blocks": [{"type": b["type"], "size": b["size"]} for b in res["blocks"]],
        "rerl": [r["name"] for r in rerl],
    }
    if "DATA" in by_type:
        try:
            dkv = decode_binary_kv3(by_type["DATA"], keep_blobs_as_bytes=False)
            if isinstance(dkv, dict):
                entry["data_keys"] = list(dkv.keys())
                if rel_path.endswith(".vmdl_c"):
                    skel = dkv.get("m_modelSkeleton", {})
                    if isinstance(skel, dict) and "m_boneName" in skel:
                        entry["bones"] = skel["m_boneName"]
                    entry["mesh_groups"] = dkv.get("m_refMeshGroupMasks")
                elif rel_path.endswith(".vmat_c"):
                    entry["shader"] = dkv.get("m_shaderName")
                    entry["int_params"] = dkv.get("m_intParams")
                    entry["float_params"] = dkv.get("m_floatParams")
                    entry["vector_params"] = dkv.get("m_vectorParams")
                    entry["texture_params"] = dkv.get("m_textureParams")
                elif rel_path.endswith(".vpcf_c"):
                    for k in (
                        "m_Operators",
                        "m_Renderers",
                        "m_Initializers",
                        "m_Emitters",
                        "m_Children",
                    ):
                        if k in dkv and isinstance(dkv[k], list):
                            entry[k] = [
                                item.get("_class") or item.get("m_ChildRef")
                                for item in dkv[k]
                                if isinstance(item, dict)
                            ]
        except Exception as exc:  # noqa: BLE001
            entry["data_decode_error"] = str(exc)
    if "ASEQ" in by_type and rel_path.endswith(".vmdl_c"):
        try:
            aseq = decode_binary_kv3(by_type["ASEQ"], keep_blobs_as_bytes=False)
            if isinstance(aseq, dict) and isinstance(aseq.get("m_localS1SeqDescArray"), list):
                entry["sequences"] = [
                    {
                        "name": s.get("m_sName"),
                        "activities": [
                            a.get("m_name")
                            for a in (s.get("m_activityArray") or [])
                            if isinstance(a, dict)
                        ],
                    }
                    for s in aseq["m_localS1SeqDescArray"]
                    if isinstance(s, dict)
                ]
        except Exception:  # noqa: BLE001
            pass
    return entry


# ---------------------------------------------------------------------------
# Recursive VPK Extraction & Decoding Pipeline
# ---------------------------------------------------------------------------


def extract_vpk_archive(
    vpk_file: Path, dest_dir: Path
) -> tuple[list[tuple[str, int]], Counter[str], int]:
    pak = vpk.open(str(vpk_file))
    extracted: list[tuple[str, int]] = []
    ext_counts: Counter[str] = Counter()
    total_bytes = 0

    for rel_path in pak:
        clean_rel = rel_path.lstrip("/\\")
        out_path = dest_dir / clean_rel
        out_path.parent.mkdir(parents=True, exist_ok=True)
        payload = pak.get_file(rel_path).read()
        out_path.write_bytes(payload)
        sz = len(payload)
        total_bytes += sz
        extracted.append((clean_rel, sz))
        ext = clean_rel.rsplit(".", 1)[-1].lower() if "." in clean_rel else "noext"
        ext_counts[ext] += 1

    return extracted, ext_counts, total_bytes


def unpack_all(
    vpk_path: Path, out_dir: Path, *, keep_binaries: bool = False
) -> dict[str, Any]:
    t0 = time.monotonic()
    root_dir = out_dir / "root"
    maps_unpacked_dir = out_dir / "maps_unpacked"
    decoded_dir = out_dir / "decoded"

    for d in (root_dir, maps_unpacked_dir, decoded_dir):
        d.mkdir(parents=True, exist_ok=True)

    print(f"[1/4] Extracting outer VPK: {vpk_path} -> {root_dir}")
    root_files, root_exts, root_bytes = extract_vpk_archive(vpk_path, root_dir)
    print(
        f"      Extracted {len(root_files)} entries ({root_bytes:,} bytes) across {len(root_exts)} extensions."
    )

    # Recursively unpack nested .vpk files (queue supports arbitrary nesting depth)
    print(f"[2/4] Recursively unpacking nested .vpk archives -> {maps_unpacked_dir}")
    nested_queue: list[tuple[Path, str]] = []
    for rel_path, _ in sorted(root_files):
        if rel_path.lower().endswith(".vpk"):
            map_stem = Path(rel_path).stem
            nested_queue.append((root_dir / rel_path, map_stem))

    nested_summary: dict[str, Any] = {}
    while nested_queue:
        nested_vpk_path, label = nested_queue.pop(0)
        target_sub = maps_unpacked_dir / label
        n_files, n_exts, n_bytes = extract_vpk_archive(nested_vpk_path, target_sub)
        nested_summary[label] = {
            "source_vpk": str(nested_vpk_path.relative_to(out_dir)),
            "vpk_size_bytes": nested_vpk_path.stat().st_size,
            "entry_count": len(n_files),
            "uncompressed_bytes": n_bytes,
            "extensions": dict(n_exts.most_common()),
        }
        print(
            f"      Unpacked nested VPK '{label}': {len(n_files)} entries ({n_bytes:,} bytes)"
        )
        for sub_rel, _ in sorted(n_files):
            if sub_rel.lower().endswith(".vpk"):
                sub_label = f"{label}__{Path(sub_rel).stem}"
                nested_queue.append((target_sub / sub_rel, sub_label))

    # Decode Panorama UI (.vxml_c -> .xml, .vcss_c -> .css, .vjs_c -> .js)
    print(f"[3/4] Decoding compiled Panorama UI -> {decoded_dir / 'panorama'}")
    panorama_counts = {"xml": 0, "css": 0, "js": 0}
    panorama_errors: list[dict[str, str]] = []
    for rel_path, _ in sorted(root_files):
        if not rel_path.startswith("panorama/"):
            continue
        src_file = root_dir / rel_path
        try:
            if rel_path.endswith(".vxml_c"):
                out_p = decoded_dir / (rel_path[:-7] + ".xml")
                out_p.parent.mkdir(parents=True, exist_ok=True)
                out_p.write_text(decode_panorama_xml(src_file.read_bytes()), encoding="utf-8")
                panorama_counts["xml"] += 1
            elif rel_path.endswith(".vcss_c"):
                out_p = decoded_dir / (rel_path[:-7] + ".css")
                out_p.parent.mkdir(parents=True, exist_ok=True)
                out_p.write_text(decode_panorama_css(src_file.read_bytes()), encoding="utf-8")
                panorama_counts["css"] += 1
            elif rel_path.endswith(".vjs_c"):
                out_p = decoded_dir / (rel_path[:-6] + ".js")
                out_p.parent.mkdir(parents=True, exist_ok=True)
                out_p.write_text(decode_panorama_js(src_file.read_bytes()), encoding="utf-8")
                panorama_counts["js"] += 1
        except Exception as exc:  # noqa: BLE001
            panorama_errors.append({"path": rel_path, "error": str(exc)})
    print(f"      Decoded Panorama files: {panorama_counts} (errors={len(panorama_errors)})")

    # Decode Map .vents_c / .vwrld_c / .vwnod_c & build asset_manifest.json
    print(f"[4/4] Decoding map EntityLumps/Worlds & building asset_manifest.json")
    known_keys = load_known_entity_keys()
    decoded_maps_summary: dict[str, Any] = {}
    map_decode_errors: list[dict[str, str]] = []

    for map_name in sorted(nested_summary.keys()):
        m_root = maps_unpacked_dir / map_name
        m_dec = decoded_dir / "maps" / map_name
        m_dec.mkdir(parents=True, exist_ok=True)

        map_info: dict[str, Any] = {
            "entity_lumps": {},
            "worlds": {},
            "world_nodes": {},
        }

        for fpath in sorted(m_root.rglob("*")):
            if not fpath.is_file():
                continue
            rel_m = fpath.relative_to(m_root).as_posix()
            try:
                if rel_m.endswith(".vents_c"):
                    ent_json, ent_txt = decode_entity_lump(fpath.read_bytes(), known_keys)
                    stem = rel_m[:-8].replace("/", "__")
                    (m_dec / f"{stem}.ents.json").write_text(
                        json.dumps(ent_json, ensure_ascii=False, indent=2), encoding="utf-8"
                    )
                    (m_dec / f"{stem}.ents.txt").write_text(ent_txt, encoding="utf-8")
                    worldspawn_props = next(
                        (
                            e["properties"]
                            for e in ent_json["entities"]
                            if e["properties"].get("classname") == "worldspawn"
                        ),
                        {},
                    )
                    map_info["entity_lumps"][rel_m] = {
                        "entity_count": ent_json["entity_count"],
                        "class_counts": ent_json["class_counts"],
                        "world_mins": worldspawn_props.get("world_mins"),
                        "world_maxs": worldspawn_props.get("world_maxs"),
                        "custom_info_targets": [
                            e["targetname"]
                            for e in ent_json["notable_entities"]
                            if e["classname"] == "info_target" and e["targetname"]
                        ],
                    }
                elif rel_m.endswith(".vwrld_c"):
                    w_json = decode_generic_kv3_resource(fpath.read_bytes())
                    stem = rel_m[:-8].replace("/", "__")
                    (m_dec / f"{stem}.vwrld.json").write_text(
                        json.dumps(w_json, ensure_ascii=False, indent=2), encoding="utf-8"
                    )
                    map_info["worlds"][rel_m] = {
                        "rerl": [r["name"] for r in w_json["rerl"]],
                        "kv3_blocks": w_json["kv3_blocks"],
                    }
                elif rel_m.endswith(".vwnod_c"):
                    wn_json = decode_generic_kv3_resource(fpath.read_bytes())
                    stem = rel_m[:-8].replace("/", "__")
                    rerl_names = [r["name"] for r in wn_json["rerl"]]
                    if keep_binaries:
                        wn_payload: dict[str, Any] = wn_json
                    else:
                        # Compact summary without 35 MiB of per-prop 4x4 float transform matrices
                        wn_data = wn_json.get("kv3_blocks", {}).get("DATA", {})
                        scene_objs = wn_data.get("m_sceneObjects", []) if isinstance(wn_data, dict) else []
                        agg_objs = wn_data.get("m_aggregateSceneObjects", []) if isinstance(wn_data, dict) else []
                        wn_payload = {
                            "resource_version": wn_json.get("resource_version"),
                            "rerl_count": len(rerl_names),
                            "rerl": rerl_names,
                            "scene_object_count": len(scene_objs) if isinstance(scene_objs, list) else 0,
                            "aggregate_scene_object_count": len(agg_objs) if isinstance(agg_objs, list) else 0,
                            "layer_names": wn_data.get("m_layerNames", []) if isinstance(wn_data, dict) else [],
                        }
                    (m_dec / f"{stem}.vwnod.json").write_text(
                        json.dumps(wn_payload, ensure_ascii=False, indent=2), encoding="utf-8"
                    )
                    map_info["world_nodes"][rel_m] = {
                        "rerl_count": len(rerl_names),
                        "rerl": rerl_names,
                    }
            except Exception as exc:  # noqa: BLE001
                map_decode_errors.append({"map": map_name, "path": rel_m, "error": str(exc)})

        decoded_maps_summary[map_name] = map_info

    # Build asset_manifest.json across root (.vpcf_c, .vmdl_c, .vmat_c, raw .vpcf) + map RERLs
    root_particles: list[dict[str, Any]] = []
    root_models: list[dict[str, Any]] = []
    root_materials: list[dict[str, Any]] = []
    raw_vpcfs: list[dict[str, Any]] = []
    asset_errors: list[dict[str, str]] = []

    for rel_path, sz in sorted(root_files):
        fpath = root_dir / rel_path
        try:
            if rel_path.endswith(".vpcf_c"):
                root_particles.append(summarize_asset_resource(rel_path, fpath.read_bytes()))
            elif rel_path.endswith(".vmdl_c"):
                root_models.append(summarize_asset_resource(rel_path, fpath.read_bytes()))
            elif rel_path.endswith(".vmat_c"):
                root_materials.append(summarize_asset_resource(rel_path, fpath.read_bytes()))
            elif rel_path.endswith(".vpcf"):
                raw_vpcfs.append({"path": rel_path, "size_bytes": sz})
        except Exception as exc:  # noqa: BLE001
            asset_errors.append({"path": rel_path, "error": str(exc)})

    asset_manifest = {
        "workshop_id": "3670933539",
        "source_vpk": str(vpk_path),
        "counts": {
            "compiled_particles_vpcf_c": len(root_particles),
            "raw_particles_vpcf": len(raw_vpcfs),
            "compiled_models_vmdl_c": len(root_models),
            "compiled_materials_vmat_c": len(root_materials),
            "asset_decode_errors": len(asset_errors),
        },
        "models": root_models,
        "materials": root_materials,
        "particles": root_particles,
        "raw_vpcf_sources": raw_vpcfs,
        "map_world_dependencies": {
            m: {
                "worlds": info["worlds"],
                "world_node_rerls": {
                    wn: wdata["rerl"] for wn, wdata in info["world_nodes"].items()
                },
            }
            for m, info in decoded_maps_summary.items()
        },
        "errors": asset_errors,
    }
    (decoded_dir / "asset_manifest.json").write_text(
        json.dumps(asset_manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    pruned_stats: dict[str, Any] = {
        "lean_mode": not keep_binaries,
        "pruned_root_files": 0,
        "pruned_root_bytes": 0,
        "pruned_encrypted_lua_files": 0,
        "pruned_encrypted_lua_bytes": 0,
        "pruned_map_binary_files": 0,
        "pruned_map_binary_bytes": 0,
        "retained_plaintext_lua_files": 0,
    }
    encrypted_lua_manifest: list[dict[str, Any]] = []

    if not keep_binaries:
        import shutil

        # 1. Index & prune XDecrypt ciphertext hex-blob .lua wrappers while keeping all plaintext .lua
        vscripts_dir = root_dir / "scripts" / "vscripts"
        if vscripts_dir.is_dir():
            for lua_file in sorted(vscripts_dir.rglob("*.lua")):
                txt = lua_file.read_text(encoding="utf-8", errors="replace")
                if "XDecrypt" in txt and lua_file.name != "decrypt.lua":
                    sz = lua_file.stat().st_size
                    first_line = txt.splitlines()[0] if txt else ""
                    encrypted_lua_manifest.append(
                        {
                            "path": lua_file.relative_to(root_dir).as_posix(),
                            "size_bytes": sz,
                            "header": first_line[:160],
                        }
                    )
                    lua_file.unlink()
                    pruned_stats["pruned_encrypted_lua_files"] += 1
                    pruned_stats["pruned_encrypted_lua_bytes"] += sz
                else:
                    pruned_stats["retained_plaintext_lua_files"] += 1

        (decoded_dir / "encrypted_vscripts_manifest.json").write_text(
            json.dumps(
                {
                    "note": "Module index of XDecrypt-protected server scripts omitted in --lean mode (use --keep-binaries to retain raw ciphertext wrappers).",
                    "encrypted_count": len(encrypted_lua_manifest),
                    "retained_plaintext_count": pruned_stats["retained_plaintext_lua_files"],
                    "modules": encrypted_lua_manifest,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )

        # 2. Prune redundant binary blobs, compiled Panorama (already decoded in decoded/panorama/),
        #    nested map .vpks (already decoded in decoded/maps/), and bulky non-schinese localization CSV/TXT
        prune_exts = {
            ".vpk",
            ".vtex_c",
            ".vmdl_c",
            ".vmat_c",
            ".vpcf_c",
            ".vsnd_c",
            ".vxml_c",
            ".vcss_c",
            ".vjs_c",
            ".csv",
        }
        prune_loc_names = {
            "addon_english.txt",
            "addon_russian.txt",
            "addon_tchinese.txt",
        }
        for fpath in sorted(root_dir.rglob("*")):
            if not fpath.is_file():
                continue
            if fpath.suffix.lower() in prune_exts or (
                fpath.parent.name == "resource" and fpath.name in prune_loc_names
            ):
                sz = fpath.stat().st_size
                fpath.unlink()
                pruned_stats["pruned_root_files"] += 1
                pruned_stats["pruned_root_bytes"] += sz

        # Remove empty directories left behind in root/
        for dpath in sorted(root_dir.rglob("*"), reverse=True):
            if dpath.is_dir() and not any(dpath.iterdir()):
                dpath.rmdir()

        # 3. Prune raw binary map blobs in maps_unpacked/ (entities/worlds/nodes are decoded in decoded/maps/)
        if maps_unpacked_dir.is_dir():
            for fpath in maps_unpacked_dir.rglob("*"):
                if fpath.is_file():
                    pruned_stats["pruned_map_binary_files"] += 1
                    pruned_stats["pruned_map_binary_bytes"] += fpath.stat().st_size
            shutil.rmtree(maps_unpacked_dir)

    elapsed = round(time.monotonic() - t0, 2)
    unpack_summary = {
        "workshop_id": "3670933539",
        "source_vpk": str(vpk_path),
        "source_vpk_size_bytes": vpk_path.stat().st_size,
        "elapsed_seconds": elapsed,
        "root": {
            "entry_count": len(root_files),
            "uncompressed_bytes": root_bytes,
            "extensions": dict(root_exts.most_common()),
        },
        "nested_vpks": nested_summary,
        "decoded_panorama": {
            "counts": panorama_counts,
            "total_decoded": sum(panorama_counts.values()),
            "errors": panorama_errors,
        },
        "decoded_maps": decoded_maps_summary,
        "map_decode_errors": map_decode_errors,
        "asset_manifest_counts": asset_manifest["counts"],
        "pruning": pruned_stats,
    }
    (decoded_dir / "unpack_summary.json").write_text(
        json.dumps(unpack_summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    mode_tag = "full-binaries" if keep_binaries else "lean-grep-ready"
    print(
        f"[OK] Unpacked, decoded & finalized ({mode_tag}) 3670933539 in {elapsed}s -> {out_dir}"
    )
    return unpack_summary


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Unpack 3670933539.vpk + all nested map VPKs and decode Source 2 UI/entity/asset resources."
    )
    parser.add_argument(
        "--vpk",
        type=Path,
        default=DEFAULT_WORKSHOP_VPK,
        help="Path to outer 3670933539.vpk",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=DEFAULT_OUT_DIR,
        help="Destination directory for unpacked root/ and decoded/",
    )
    parser.add_argument(
        "--keep-binaries",
        action="store_true",
        help="Retain raw binary blobs (.vtex_c, .vmdl_c, nested .vpk, maps_unpacked/, XDecrypt hex wrappers, foreign localization).",
    )
    args = parser.parse_args()
    if not args.vpk.is_file():
        print(f"ERROR: VPK file not found: {args.vpk}", file=sys.stderr)
        return 1
    summary = unpack_all(args.vpk, args.out, keep_binaries=args.keep_binaries)
    errs = (
        len(summary["decoded_panorama"]["errors"])
        + len(summary["map_decode_errors"])
        + summary["asset_manifest_counts"]["asset_decode_errors"]
    )
    if errs > 0:
        print(f"WARNING: {errs} resource decode error(s) recorded in unpack_summary.json", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
