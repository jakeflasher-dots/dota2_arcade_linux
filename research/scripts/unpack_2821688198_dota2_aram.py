#!/usr/bin/env python3
"""
Lean VPK Unpacker & Comprehensive Source 2 Resource / Map Lump Decoder for:
  Workshop 2821688198 — DOTA2 ARAM (`aram_ic_publish`, `2821688198_dota2_aram`)

Responsibilities:
1. Read Workshop VPK archive (`2821688198.vpk`, plus multi-chunk support if present) with CRC32 verification.
2. Extract lightweight source, data, localization, and compiled Panorama/config entries into `<out>/root/`:
   - `scripts/**` (`.lua`, `.kv`, `.txt`, `.txt_old`, `.gameevents`, `.json`, `.py`)
   - `itembuilds/**` (`.txt`, `.kv`)
   - `resource/**` (`.txt`, `.kv`, `.res` — EN/CN/RU localization, map overviews)
   - `panorama/**` (`.vxml_c`, `.vcss_c`, `.vjs_c`, `.vpdi_c`, `.txt`, `.cfg`)
   - `soundevents/**` (`.vsndevts_c`) and `<root>` (`addoninfo.txt`)
   Skipping bulky binary media (`.vtex_c`, `.vmdl_c`, `.vsnd_c`, `.vpcf_c`, `.vmesh_c`, `.vphys_c`, `.vmat_c`,
   `.vsnap_c`, `.vanim_c`, `.vagrp_c`, `.webm`, `.png`, `.dat`, raw nested `.vpk`) unless `--full-binaries` is passed.
3. Decode compiled Source 2 resources into `<out>/decoded/`:
   - Panorama `.vxml_c` -> `decoded/panorama/**/*.xml` (reconstructed from `LaCo` BinaryKV3 AST, `DATA` fallback)
   - Panorama `.vcss_c` -> `decoded/panorama/**/*.css` (stripped Panorama image header + pretty-indented CSS)
   - Panorama `.vjs_c`  -> `decoded/panorama/**/*.js`  (decoded `DATA` UTF-8 JS)
   - Panorama `.vpdi_c` -> `decoded/panorama/**/*.vpdi.json`
   - Soundevents `.vsndevts_c` -> `decoded/soundevents/**/*.json`
   - Materials `.vmat_c` -> `decoded/materials/**/*.vmat.json`
   - All 5 nested `maps/**/*.vpk` archives (`test`, `lobby`, `aram_w-t-f`, `rank_all`, `10v10`) -> `decoded/maps/<map>/`:
     * `*.ents.txt` + `*.ents.json` (decoded `.vents_c` EntityLump across `default_ents` and `world_layer_*`)
     * `world.vwrld.json` (decoded `world.vwrld_c` `DATA` + `RERL` + world bounds + lighting info)
     * `n0.vwnod.json` + `worldnode_placements.json` + `prop_and_terrain_manifest.json` (decoded `worldnodes/*.vwnod_c`,
       `.vmap_c` `RERL`, sub-`.vmdl_c` `RERL` + `MDAT` `m_sceneObjects` 3D bounds, exact per-instance 3x4 transforms /
       world-space aggregate mesh bounds, conformal overlays, terrain blend `.vmat`s, and `.vgrass` card `.vmat`s)
     * `vhcg_summary.json` (decoded `.vhcg` 128u/32u height collision grid: Z quantiles, terrace steps, relief)
     * `gridnav_summary.json` + `gridnav_ascii.txt` (decoded `.gnv` GridNav cell flags, bounds, walkable/void/blocked %, ASCII map)
     * `trm_summary.json` (decoded `.trm` tree-map metadata)
   - Cross-check all map & custom VPK `.vmdl`/`.vmat`/`.vpcf` paths against vanilla Dota 2 `pak01_dir.vpk` ->
     `decoded/pak01_asset_crosscheck.json` + exact `MDAT` 3D model bounds -> `decoded/pak01_vmdl_bounds.json`
   - Complete VPK archive & decode manifest -> `vpk_file_manifest.json` + `decoded/unpack_summary.json`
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
import shutil
import struct
import sys
import tempfile
import time
from binascii import crc32 as calc_crc32
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, BinaryIO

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
    "/home/jakeshea/.local/share/Steam/steamapps/workshop/content/570/2821688198/2821688198.vpk"
)
DEFAULT_PAK01_VPK = Path(
    "/home/jakeshea/.local/share/Steam/steamapps/common/dota 2 beta/game/dota/pak01_dir.vpk"
)
DEFAULT_OUT_DIR = REPO_ROOT / "research" / "unpacked" / "2821688198_dota2_aram"


# ---------------------------------------------------------------------------
# Multi-Chunk Workshop VPK Reader
# ---------------------------------------------------------------------------


class MultiChunkVPKReader:
    """Fast, CRC32-verified reader for single-file and multi-chunk Steam Workshop VPK v1/v2 archives."""

    def __init__(self, dir_vpk_path: Path) -> None:
        self.dir_vpk_path = dir_vpk_path
        self.pak = vpk.open(str(dir_vpk_path))
        self.pak.read_index()
        self._handles: dict[int, BinaryIO] = {}

    def __enter__(self) -> MultiChunkVPKReader:
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        self.close()

    def close(self) -> None:
        for fp in self._handles.values():
            try:
                fp.close()
            except Exception:
                pass
        self._handles.clear()

    def _resolve_chunk_path(self, archive_index: int) -> Path:
        if archive_index == 0x7FFF:
            return self.dir_vpk_path
        name = self.dir_vpk_path.name
        if "dir." in name:
            cand = self.dir_vpk_path.with_name(
                name.replace("english", "").replace("dir.", f"{archive_index:03d}.")
            )
            if cand.is_file():
                return cand
        stem = self.dir_vpk_path.stem
        cand_ws = self.dir_vpk_path.with_name(f"{stem}_{archive_index:03d}{self.dir_vpk_path.suffix}")
        if cand_ws.is_file():
            return cand_ws
        raise FileNotFoundError(
            f"Missing VPK chunk {archive_index:03d} for {self.dir_vpk_path} (tried {cand_ws})"
        )

    def _get_handle(self, archive_index: int) -> BinaryIO:
        fp = self._handles.get(archive_index)
        if fp is None:
            cpath = self._resolve_chunk_path(archive_index)
            fp = cpath.open("rb")
            self._handles[archive_index] = fp
        return fp

    @property
    def tree(self) -> dict[str, tuple[bytes, int, int, int, int, int]]:
        return self.pak.tree  # type: ignore[return-value]

    def read_entry(self, rel_path: str, *, verify_crc: bool = True) -> bytes:
        preload, expected_crc, _preload_len, archive_idx, archive_off, file_len = self.pak.tree[rel_path]
        if file_len == 0:
            data = preload
        else:
            fp = self._get_handle(archive_idx)
            fp.seek(archive_off)
            chunk = fp.read(file_len)
            if len(chunk) != file_len:
                raise IOError(
                    f"Short VPK read for {rel_path} (archive={archive_idx}, expected={file_len}, got={len(chunk)})"
                )
            data = preload + chunk if preload else chunk
        if verify_crc and (calc_crc32(data) & 0xFFFFFFFF) != expected_crc:
            raise ValueError(
                f"CRC32 mismatch on {rel_path}: expected 0x{expected_crc:08X}, got 0x{calc_crc32(data) & 0xFFFFFFFF:08X}"
            )
        return data


# ---------------------------------------------------------------------------
# Native LZ4 & ZSTD Bindings via ctypes
# ---------------------------------------------------------------------------


class NativeCompression:
    def __init__(self) -> None:
        lz4_name = ctypes.util.find_library("lz4") or "/usr/lib/liblz4.so"
        zstd_name = ctypes.util.find_library("zstd") or "/usr/lib/libzstd.so"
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
        dst = ctypes.create_string_buffer(max(1, expected_len))
        written = self.zstd.ZSTD_decompress(dst, expected_len, src, len(src))
        if self.zstd.ZSTD_isError(written) or written != expected_len:
            raise ValueError(f"ZSTD decompress mismatch: expected {expected_len}, got {written}")
        return dst.raw[:expected_len]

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
# Source 2 Resource Container, RERL & BinaryKV3 (v0..v5) Decoder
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
        if pos + 12 > len(data):
            break
        btype = data[pos : pos + 4].decode("ascii", errors="replace")
        rel_off, bsize = struct.unpack_from("<iI", data, pos + 4)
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
    offset, count = struct.unpack_from("<iI", block_data, 0)
    if count == 0:
        return []
    pos = offset
    refs: list[dict[str, str]] = []
    for _ in range(count):
        if pos + 16 > len(block_data):
            break
        res_id = struct.unpack_from("<Q", block_data, pos)[0]
        str_rel = struct.unpack_from("<i", block_data, pos + 8)[0]
        str_pos = pos + 8 + str_rel
        name, _ = read_cstr(block_data, str_pos)
        refs.append({"id": f"0x{res_id:016X}", "name": name.replace("\\", "/")})
        pos += 16
    return refs


KV3_MAGIC0 = 0x03564B56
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

    if magic == 0x2D2D213C:
        end = block.find(b"\x00")
        txt = block[: end if end >= 0 else len(block)].decode("utf-8", errors="replace")
        return {"_kv3_text": txt}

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

    pos = 20
    comp_method = struct.unpack_from("<I", block, pos)[0]
    pos += 4

    comp_frame_size = 0
    count_b2 = 0
    count_types = 0
    count_blocks = 0
    size_blobs_bytes = 0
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
            count_b2, _size_block_comp_sizes = struct.unpack_from("<ii", block, pos)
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
        if dtype in (15, 26):
            return 0
        if dtype in (16, 27):
            return 1
        if dtype == 17:
            return 0.0
        if dtype == 18:
            return 1.0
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
            if sub_t == 23 and keep_blobs_as_bytes:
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


def json_safe(obj: Any) -> Any:
    if isinstance(obj, (bytes, bytearray)):
        return f"<bytes:{len(obj)}>"
    if isinstance(obj, dict):
        return {str(k): json_safe(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [json_safe(x) for x in obj]
    return obj


# ---------------------------------------------------------------------------
# Panorama Decoders (.vxml_c -> .xml, .vcss_c -> .css, .vjs_c -> .js, .vpdi_c -> .vpdi.json)
# ---------------------------------------------------------------------------


def parse_panorama_data_block(
    data_block: bytes, resource_version: int, is_plaintext_js: bool = False
) -> tuple[str, list[dict[str, Any]], int]:
    if not data_block:
        return "", [], 0
    if is_plaintext_js or len(data_block) < 6:
        return data_block.decode("utf-8", errors="replace"), [], 0
    crc_val, img_count = struct.unpack_from("<IH", data_block, 0)
    pos = 6
    has_img_crc = resource_version >= 3
    images: list[dict[str, Any]] = []
    for _ in range(img_count):
        name, pos = read_cstr(data_block, pos)
        if pos + 4 > len(data_block):
            break
        w, h = struct.unpack_from("<HH", data_block, pos)
        pos += 4
        icrc = 0
        if has_img_crc and pos + 4 <= len(data_block):
            icrc = struct.unpack_from("<I", data_block, pos)[0]
            pos += 4
        images.append({"name": name, "width": w, "height": h, "crc32": f"0x{icrc:08X}"})
    text = data_block[pos:].decode("utf-8", errors="replace")
    return text, images, crc_val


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


def decode_panorama_xml(res_bytes: bytes) -> tuple[str, list[dict[str, Any]]]:
    res = parse_resource_container(res_bytes)
    by_type = res["by_type"]
    text, images, _ = parse_panorama_data_block(by_type.get("DATA", b""), res["resource_version"])
    if "LaCo" in by_type:
        laco = decode_binary_kv3(by_type["LaCo"])
        root = laco.get("m_AST", {}).get("m_pRoot") if isinstance(laco, dict) else None
        if isinstance(root, dict):
            buf = io.StringIO()
            buf.write("<!-- xml reconstructed from Source 2 LaCo AST -->\n")
            _print_laco_node(root, buf, 0)
            return buf.getvalue(), images
    return text, images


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


def decode_panorama_css(res_bytes: bytes) -> tuple[str, list[dict[str, Any]]]:
    res = parse_resource_container(res_bytes)
    by_type = res["by_type"]
    rerl = decode_rerl(by_type["RERL"]) if "RERL" in by_type else []
    text, images, crc_val = parse_panorama_data_block(
        by_type.get("DATA", b""), res["resource_version"]
    )
    header_lines = [
        f"/* Decoded from Source 2 .vcss_c (ver={res['resource_version']}, crc32=0x{crc_val:08X}, images={len(images)}, rerl={len(rerl)}) */"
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
    need_pretty = ("SrMa" in by_type or (len(text) > 160 and text.count("\n") < 3)) and bool(text.strip())
    pretty = prettify_css(text) if need_pretty else text
    return "\n".join(header_lines) + "\n\n" + pretty, images


def decode_panorama_js(res_bytes: bytes) -> tuple[str, list[dict[str, Any]]]:
    res = parse_resource_container(res_bytes)
    is_plain = res["resource_version"] >= 4
    text, images, _ = parse_panorama_data_block(
        res["by_type"].get("DATA", b""), res["resource_version"], is_plaintext_js=is_plain
    )
    return text, images


def decode_panorama_vpdi(res_bytes: bytes) -> dict[str, Any]:
    res = parse_resource_container(res_bytes)
    by_type = res["by_type"]
    rerl = decode_rerl(by_type["RERL"]) if "RERL" in by_type else []
    out: dict[str, Any] = {
        "resource_version": res["resource_version"],
        "blocks": [{"type": b["type"], "size": b["size"]} for b in res["blocks"]],
        "rerl_count": len(rerl),
        "rerl": [r["name"] for r in rerl],
    }
    for bname in ("DATA", "RED2"):
        if bname in by_type:
            try:
                out[bname.lower()] = json_safe(decode_binary_kv3(by_type[bname]))
            except Exception as exc:
                out[f"{bname.lower()}_raw_text"], _, _ = parse_panorama_data_block(
                    by_type[bname], res["resource_version"], is_plaintext_js=True
                )
                out[f"{bname.lower()}_note"] = str(exc)
    return out


# ---------------------------------------------------------------------------
# MurmurHash2 & EntityLump (.vents_c / .ents_c) Decoder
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
    fgd_dir = Path("/home/jakeshea/.local/share/Steam/steamapps/common/dota 2 beta/game/dota")
    for fgd in fgd_dir.glob("*.fgd"):
        try:
            ftxt = fgd.read_text(encoding="utf-8", errors="ignore")
            for m in re.finditer(r"^\s*([a-zA-Z0-9_]+)\s*\(", ftxt, re.MULTILINE):
                k = m.group(1)
                table.setdefault(murmur_hash2_vrf(k), k.lower())
        except Exception:
            pass
    for k in (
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
        "skyname",
        "color_warp_texture",
        "_dotatilegrid_stepheight",
        "_dotatilegrid_minheight",
        "_dotatilegrid_maxheight",
    ):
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
        if ftype == 0x06:
            v: Any = blob[pos] != 0
            pos += 1
            return v
        if ftype == 0x01:
            v = _clean_float(round(struct.unpack_from("<f", blob, pos)[0], 4))
            pos += 4
            return v
        if ftype == 0x22:
            v = _clean_float(round(struct.unpack_from("<d", blob, pos)[0], 6))
            pos += 8
            return v
        if ftype == 0x09:
            rgba = list(blob[pos : pos + 4])
            pos += 4
            return rgba
        if ftype == 0x05:
            v = struct.unpack_from("<i", blob, pos)[0]
            pos += 4
            return v
        if ftype in (0x0D, 0x25, 0x26):
            v = struct.unpack_from("<I", blob, pos)[0]
            pos += 4
            return v
        if ftype == 0x1A:
            v = struct.unpack_from("<q", blob, pos)[0]
            pos += 8
            return v
        if ftype == 0x21:
            v = struct.unpack_from("<Q", blob, pos)[0]
            pos += 8
            return v
        if ftype in (0x03, 0x0E, 0x27, 0x2D, 0x2E):
            x, y, z = struct.unpack_from("<fff", blob, pos)
            pos += 12
            return f"{x:g} {y:g} {z:g}"
        if ftype in (0x02, 0x11, 0x1C, 0x1E, 0x35):
            s, pos = read_cstr(blob, pos)
            return s
        raise ValueError(f"Unknown EntityFieldType 0x{ftype:X} at pos {pos}")

    for _ in range(kv_count):
        khash = struct.unpack_from("<I", blob, pos)[0]
        pos += 4
        val = read_typed()
        kname = known_keys.get(khash, f"hash_{khash:08x}")
        props[kname] = val

    for _ in range(attr_count):
        khash = struct.unpack_from("<I", blob, pos)[0]
        pos += 4
        kname, pos = read_cstr(blob, pos)
        val = read_typed()
        known_keys.setdefault(khash, kname.lower())
        props[f"attr:{kname.lower()}"] = val

    return props


def decode_entity_lump(
    res_bytes: bytes, known_keys: dict[int, str]
) -> tuple[dict[str, Any], str]:
    res = parse_resource_container(res_bytes)
    by_type = res["by_type"]
    rerl = [r["name"] for r in decode_rerl(by_type["RERL"])] if "RERL" in by_type else []
    if "DATA" not in by_type:
        empty = {"name": "", "child_lumps": [], "rerl": rerl, "entity_count": 0, "class_counts": {}, "entities": []}
        return empty, "# Empty EntityLump\n"
    data_kv = decode_binary_kv3(by_type["DATA"], keep_blobs_as_bytes=True)
    if not isinstance(data_kv, dict):
        empty = {"name": "", "child_lumps": [], "rerl": rerl, "entity_count": 0, "class_counts": {}, "entities": []}
        return empty, "# Empty EntityLump\n"

    lump_name = str(data_kv.get("m_name", ""))
    child_lumps = data_kv.get("m_childLumps", []) or []
    raw_ents = data_kv.get("m_entityKeyValues", []) or []

    entities: list[dict[str, Any]] = []
    class_counts: Counter[str] = Counter()
    lines: list[str] = [
        f"# EntityLump: {lump_name or '(default)'}",
        f"# Child Lumps: {', '.join(str(x) for x in child_lumps) or '(none)'}",
        "",
    ]

    for idx, ekv in enumerate(raw_ents):
        if not isinstance(ekv, dict):
            continue
        props: dict[str, Any] = {}
        if "keyValues3Data" in ekv and isinstance(ekv["keyValues3Data"], dict):
            vals = ekv["keyValues3Data"].get("values", {})
            if isinstance(vals, dict):
                for k, v in vals.items():
                    known_keys.setdefault(murmur_hash2_vrf(k), k.lower())
                    props[k.lower()] = json_safe(v)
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

        conns: list[dict[str, Any]] = []
        for c in ekv.get("m_connections", []) or []:
            if isinstance(c, dict):
                conns.append(
                    {
                        "output": c.get("m_outputName", ""),
                        "target": c.get("m_targetName", ""),
                        "input": c.get("m_inputName", ""),
                        "param": c.get("m_overrideParam", ""),
                        "delay": c.get("m_flDelay", 0.0),
                        "times_to_fire": c.get("m_nTimesToFire", -1),
                    }
                )
        if conns:
            props["_connections"] = conns
        entities.append(props)

        lines.append(f"===={idx}==== [{classname}] {props.get('targetname', '')}")
        for pk, pv in props.items():
            if pk in ("_connections", "classname"):
                continue
            lines.append(f"  {pk:<28} {pv}")
        for conn in conns:
            lines.append(
                f"  @{conn['output']} -> {conn['target']}.{conn['input']}"
                f"({conn['param']}) delay={conn['delay']}"
            )

    structured = {
        "name": lump_name,
        "child_lumps": child_lumps,
        "rerl": rerl,
        "entity_count": len(entities),
        "class_counts": dict(class_counts.most_common()),
        "entities": entities,
    }
    return structured, "\n".join(lines) + "\n"


# ---------------------------------------------------------------------------
# Map Lumps: GridNav (.gnv), Height Collision Grid (.vhcg), TreeMap (.trm), Grass (.vgrass), WorldNode (.vwnod_c)
# ---------------------------------------------------------------------------


def _quantiles(vals: list[float]) -> dict[str, float]:
    if not vals:
        return {}
    s = sorted(vals)
    n = len(s)

    def q(p: float) -> float:
        idx = min(n - 1, max(0, int(round(p * (n - 1)))))
        return round(float(s[idx]), 2)

    return {
        "count": n,
        "min": round(float(s[0]), 2),
        "p05": q(0.05),
        "p10": q(0.10),
        "p25": q(0.25),
        "median": q(0.50),
        "p75": q(0.75),
        "p90": q(0.90),
        "p95": q(0.95),
        "max": round(float(s[-1]), 2),
    }


def decode_gridnav_gnv(raw: bytes) -> tuple[dict[str, Any], str]:
    if len(raw) < 32:
        return {"error": f"gnv too short ({len(raw)}B)"}, ""
    magic, edge_size, off_x, off_y, width, height, min_x, min_y = struct.unpack_from(
        "<Ifffiiii", raw, 0
    )
    if magic != 0xFADEBEAD:
        return {"error": f"bad gnv magic 0x{magic:08X}"}, ""
    max_x = min_x + width - 1
    max_y = min_y + height - 1
    ncells = width * height
    grid = raw[32 : 32 + ncells]

    empty_cnt = 0
    traversable_cnt = 0
    blocked_cnt = 0
    hero_block_cnt = 0
    creature_block_cnt = 0
    ward_block_cnt = 0
    raw_flag_hist: Counter[str] = Counter()

    for b in grid:
        raw_flag_hist[f"0x{b:02X}"] += 1
        if b == 0:
            empty_cnt += 1
        if b & 0x01:
            traversable_cnt += 1
        if b & 0x02:
            blocked_cnt += 1
        if b & 0x04:
            hero_block_cnt += 1
        if b & 0x08:
            creature_block_cnt += 1
        if b & 0x10:
            ward_block_cnt += 1

    walkable_pure = sum(1 for b in grid if (b & 0x01) and not (b & 0x0E))
    denom = max(1, len(grid))

    step = max(1, 2 if max(width, height) > 120 else 1)
    ascii_lines = [
        f"# GridNav {width}x{height} (edge={edge_size:g}u, step={step} => {edge_size*step:g}u/char)",
        f"# World bounds: X=[{min_x*edge_size:.0f}, {(max_x+1)*edge_size:.0f}], Y=[{min_y*edge_size:.0f}, {(max_y+1)*edge_size:.0f}]",
        "# Legend: ' '=Empty/Void(0x0), '.'=Walkable, '#'=Ward+Blocked(Cliff/Wall), '+'=Blocked(Water/Rim/Prop)",
        "",
    ]
    for y in range(height - 1, -1, -step):
        row_chars: list[str] = []
        for x in range(0, width, step):
            b = grid[y * width + x]
            if b == 0:
                ch = " "
            elif b & 0x10:
                ch = "#"
            elif b & 0x0E:
                ch = "+"
            elif b & 0x01:
                ch = "."
            else:
                ch = "?"
            row_chars.append(ch)
        ascii_lines.append("".join(row_chars))

    summary = {
        "width": width,
        "height": height,
        "total_cells": len(grid),
        "edge_size": edge_size,
        "offset": [off_x, off_y],
        "cell_bounds": {"min_x": min_x, "min_y": min_y, "max_x": max_x, "max_y": max_y},
        "world_bounds": {
            "min_x": round(min_x * edge_size, 1),
            "min_y": round(min_y * edge_size, 1),
            "max_x": round((max_x + 1) * edge_size, 1),
            "max_y": round((max_y + 1) * edge_size, 1),
            "span_x": round(width * edge_size, 1),
            "span_y": round(height * edge_size, 1),
        },
        "counts": {
            "empty_void_0x00": empty_cnt,
            "walkable_unblocked": walkable_pure,
            "traversable_flag_0x01": traversable_cnt,
            "blocked_flag_0x02": blocked_cnt,
            "hero_blocking_0x04": hero_block_cnt,
            "creature_blocking_0x08": creature_block_cnt,
            "ward_blocking_cliff_0x10": ward_block_cnt,
        },
        "percentages": {
            "empty_void_pct": round(100.0 * empty_cnt / denom, 2),
            "walkable_unblocked_pct": round(100.0 * walkable_pure / denom, 2),
            "blocked_pct": round(100.0 * blocked_cnt / denom, 2),
            "ward_blocking_cliff_pct": round(100.0 * ward_block_cnt / denom, 2),
        },
        "raw_flag_histogram": dict(raw_flag_hist.most_common()),
    }
    return summary, "\n".join(ascii_lines) + "\n"


def decode_vhcg(raw: bytes) -> dict[str, Any]:
    if len(raw) < 128 or raw[:4] != b"vhcg":
        return {"error": f"invalid vhcg header ({len(raw)}B)"}
    ver, hdr_off, nx, ny, sub_res = struct.unpack_from("<5i", raw, 4)
    cell_size, min_x, min_y = struct.unpack_from("<3f", raw, 24)
    ncells = nx * ny
    coarse_end = hdr_off + ncells * 9
    if coarse_end > len(raw):
        return {"error": f"vhcg truncated coarse table ({len(raw)} < {coarse_end})"}

    sub_stride = sub_res * sub_res
    sub_pos = coarse_end

    void_cells = 0
    flat_valid_cells = 0
    subdivided_cells = 0
    sample_heights: list[float] = []
    cell_reliefs: list[float] = []
    terrace_64_hist: Counter[int] = Counter()
    step_deltas: Counter[int] = Counter()
    coarse_z_grid: list[float | None] = [None] * ncells

    pos = hdr_off
    for idx in range(ncells):
        z_min, z_max, flag = struct.unpack_from("<ffB", raw, pos)
        pos += 9
        if flag == 0:
            if z_max <= -16000.0:
                void_cells += 1
            else:
                flat_valid_cells += 1
                sample_heights.append(z_max)
                coarse_z_grid[idx] = z_max
                terrace_64_hist[int(round(z_max / 64.0) * 64)] += 1
        else:
            subdivided_cells += 1
            valid_sub: list[float] = []
            if sub_pos + sub_stride * 4 <= len(raw):
                vals = struct.unpack_from(f"<{sub_stride}f", raw, sub_pos)
                sub_pos += sub_stride * 4
                valid_sub = [v for v in vals if v > -16000.0 and not math.isnan(v)]
            if valid_sub:
                med = sorted(valid_sub)[len(valid_sub) // 2]
                coarse_z_grid[idx] = med
                cell_reliefs.append(max(valid_sub) - min(valid_sub))
                sample_heights.extend(valid_sub)
                terrace_64_hist[int(round(med / 64.0) * 64)] += 1
            elif z_max > -16000.0:
                coarse_z_grid[idx] = z_max
                sample_heights.append(z_max)
                terrace_64_hist[int(round(z_max / 64.0) * 64)] += 1

    for y in range(ny):
        for x in range(nx):
            z0 = coarse_z_grid[y * nx + x]
            if z0 is None:
                continue
            if x + 1 < nx:
                z1 = coarse_z_grid[y * nx + (x + 1)]
                if z1 is not None and abs(z1 - z0) >= 32.0:
                    step_deltas[int(round(abs(z1 - z0) / 32.0) * 32)] += 1
            if y + 1 < ny:
                z2 = coarse_z_grid[(y + 1) * nx + x]
                if z2 is not None and abs(z2 - z0) >= 32.0:
                    step_deltas[int(round(abs(z2 - z0) / 32.0) * 32)] += 1

    return {
        "version": ver,
        "nx": nx,
        "ny": ny,
        "total_cells_128u": ncells,
        "sub_grid_resolution": sub_res,
        "cell_size": cell_size,
        "world_bounds": {
            "min_x": min_x,
            "min_y": min_y,
            "max_x": min_x + nx * cell_size,
            "max_y": min_y + ny * cell_size,
            "span_x": nx * cell_size,
            "span_y": ny * cell_size,
        },
        "cell_breakdown": {
            "void_cells": void_cells,
            "flat_valid_cells": flat_valid_cells,
            "subdivided_sloped_cells": subdivided_cells,
            "unread_trailing_bytes": len(raw) - sub_pos,
        },
        "z_elevation_quantiles": _quantiles(sample_heights),
        "sloped_cell_internal_relief_quantiles": _quantiles(cell_reliefs),
        "dominant_64u_terrace_elevations": [
            {"z_band_64u": z_band, "cells_128u": cnt}
            for z_band, cnt in terrace_64_hist.most_common(20)
        ],
        "adjacent_128u_cliff_step_deltas": [
            {"delta_z_32u": dz, "edge_count": cnt}
            for dz, cnt in step_deltas.most_common(15)
        ],
    }


def decode_trm(raw: bytes) -> dict[str, Any]:
    if len(raw) < 20 or raw[:4] != b"trmp":
        return {"size_bytes": len(raw)}
    ver, cell_sz, unk1, tree_cnt = struct.unpack_from("<4I", raw, 4)
    return {
        "magic": "trmp",
        "version": ver,
        "grid_step": cell_sz,
        "flags": unk1,
        "header_count": tree_cnt,
        "size_bytes": len(raw),
    }


def decode_vgrass_materials(raw: bytes) -> dict[str, Any]:
    mats = sorted(
        {
            m.decode("utf-8", errors="ignore").lstrip("\\/").replace("\\", "/")
            for m in re.findall(rb"[a-zA-Z0-9_/\\]+\.vmat", raw)
        }
    )
    ver = struct.unpack_from("<I", raw, 0)[0] if len(raw) >= 4 else 0
    hdr_cnt = struct.unpack_from("<I", raw, 4)[0] if len(raw) >= 8 else 0
    return {
        "size_bytes": len(raw),
        "version": ver,
        "header_field_1": hdr_cnt,
        "material_count": len(mats),
        "materials": mats,
    }


def _extract_mdat_bounds(mdat_kv: Any) -> tuple[list[float] | None, list[float] | None, list[dict[str, Any]]]:
    """Extract union `(min_bounds, max_bounds, draw_bounds)` from Source 2 `MDAT` block (`m_sceneObjects` or top-level)."""
    if not isinstance(mdat_kv, dict):
        return None, None, []
    mins: list[list[float]] = []
    maxs: list[list[float]] = []
    draw_bounds: list[dict[str, Any]] = []
    if isinstance(mdat_kv.get("m_vMinBounds"), list) and len(mdat_kv["m_vMinBounds"]) >= 3:
        mins.append([float(x) for x in mdat_kv["m_vMinBounds"][:3]])
    if isinstance(mdat_kv.get("m_vMaxBounds"), list) and len(mdat_kv["m_vMaxBounds"]) >= 3:
        maxs.append([float(x) for x in mdat_kv["m_vMaxBounds"][:3]])
    for so in mdat_kv.get("m_sceneObjects", []) or []:
        if not isinstance(so, dict):
            continue
        bmin = so.get("m_vMinBounds")
        bmax = so.get("m_vMaxBounds")
        if isinstance(bmin, list) and len(bmin) >= 3:
            mins.append([float(x) for x in bmin[:3]])
        if isinstance(bmax, list) and len(bmax) >= 3:
            maxs.append([float(x) for x in bmax[:3]])
        for db in so.get("m_drawBounds", []) or []:
            if isinstance(db, dict):
                dmin = db.get("m_vMinBounds")
                dmax = db.get("m_vMaxBounds")
                if isinstance(dmin, list) and isinstance(dmax, list) and len(dmin) >= 3 and len(dmax) >= 3:
                    draw_bounds.append(
                        {
                            "min": [round(float(x), 2) for x in dmin[:3]],
                            "max": [round(float(x), 2) for x in dmax[:3]],
                        }
                    )
    if not mins or not maxs:
        return None, None, draw_bounds
    union_min = [round(min(v[i] for v in mins), 2) for i in range(3)]
    union_max = [round(max(v[i] for v in maxs), 2) for i in range(3)]
    return union_min, union_max, draw_bounds


def _decompose_3x4_full(
    mat12: list[Any],
) -> tuple[float, float, float, float, float, float, float, float, float, float]:
    """Extract `(tx, ty, tz, pitch, yaw, roll, sx, sy, sz, tilt_deg_from_up)` from a Source 2 3x4 transform."""
    if len(mat12) == 3 and isinstance(mat12[0], list):
        r0, r1, r2 = mat12[0], mat12[1], mat12[2]
        m00, m01, m02, tx = float(r0[0]), float(r0[1]), float(r0[2]), float(r0[3])
        m10, m11, m12, ty = float(r1[0]), float(r1[1]), float(r1[2]), float(r1[3])
        m20, m21, m22, tz = float(r2[0]), float(r2[1]), float(r2[2]), float(r2[3])
    elif len(mat12) >= 12:
        m00, m01, m02, tx, m10, m11, m12, ty, m20, m21, m22, tz = [float(x) for x in mat12[:12]]
    else:
        return 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 0.0

    sx = math.sqrt(m00 * m00 + m10 * m10 + m20 * m20)
    sy = math.sqrt(m01 * m01 + m11 * m11 + m21 * m21)
    sz = math.sqrt(m02 * m02 + m12 * m12 + m22 * m22)
    fx, fy, fz = (m00 / sx, m10 / sx, m20 / sx) if sx > 1e-6 else (1.0, 0.0, 0.0)
    lx, ly, lz = (m01 / sy, m11 / sy, m21 / sy) if sy > 1e-6 else (0.0, 1.0, 0.0)
    uz = (m22 / sz) if sz > 1e-6 else 1.0

    xy_dist = math.hypot(fx, fy)
    if xy_dist > 1e-4:
        yaw = math.degrees(math.atan2(fy, fx))
        pitch = math.degrees(math.atan2(-fz, xy_dist))
        roll = math.degrees(math.atan2(lz, uz))
    else:
        yaw = math.degrees(math.atan2(-lx, ly))
        pitch = math.degrees(math.atan2(-fz, xy_dist))
        roll = 0.0

    up_clamped = max(-1.0, min(1.0, uz))
    tilt_deg = math.degrees(math.acos(abs(up_clamped)))
    return tx, ty, tz, pitch, yaw, roll, sx, sy, sz, tilt_deg


def _parse_vec3_str(s: Any) -> tuple[float, float, float] | None:
    if isinstance(s, (list, tuple)) and len(s) >= 3:
        try:
            return float(s[0]), float(s[1]), float(s[2])
        except Exception:
            return None
    if isinstance(s, str):
        parts = s.split()
        if len(parts) >= 3:
            try:
                return float(parts[0]), float(parts[1]), float(parts[2])
            except Exception:
                return None
    return None


LIGHTING_ENV_CLASSES = {
    "worldspawn",
    "env_global_light",
    "ent_dota_lightinfo",
    "env_fog_controller",
    "env_tonemap_controller",
    "env_tonemap_controller2",
    "sky_camera",
    "water_lod_control",
    "env_deferred_light",
    "env_wind",
    "color_correction",
    "env_cubemap",
    "env_cubemap_box",
    "env_combined_light_probe_volume",
    "light_omni2",
    "light_environment",
    "light_spot",
    "light_ortho",
}


def decode_nested_map_vpk_bytes(
    vpk_bytes: bytes,
    map_rel_no_ext: str,
    decoded_maps_dir: Path,
    known_keys: dict[int, str],
) -> tuple[dict[str, Any], set[str]]:
    """Decode every lump inside a nested `maps/*.vpk` and return (summary_dict, external_asset_paths)."""
    fd, tmp_name = tempfile.mkstemp(suffix=".vpk")
    os.close(fd)
    tmp_p = Path(tmp_name)
    external_assets: set[str] = set()
    try:
        tmp_p.write_bytes(vpk_bytes)
        npak = vpk.open(str(tmp_p))
        entries = sorted(npak)
        total_bytes = 0
        ext_hist: Counter[str] = Counter()
        for ep in entries:
            meta = npak.get_file_meta(ep)
            total_bytes += meta["file_length"] + len(meta["preload"])
            fname = ep.rsplit("/", 1)[-1]
            ext = ("." + fname.rsplit(".", 1)[1].lower()) if "." in fname else "(none)"
            ext_hist[ext] += 1

        out_dir = decoded_maps_dir / map_rel_no_ext
        out_dir.mkdir(parents=True, exist_ok=True)

        map_prefix = f"maps/{map_rel_no_ext}/"
        lumps_summary: list[dict[str, Any]] = []
        lighting_fog_skybox_entities: list[dict[str, Any]] = []
        entity_models_counter: Counter[str] = Counter()
        entity_model_classes: dict[str, Counter[str]] = defaultdict(Counter)
        entity_tree_models: Counter[str] = Counter()
        entity_tree_scales: list[float] = []
        entity_tree_z: list[float] = []
        entity_prop_z: list[float] = []
        entity_particles_counter: Counter[str] = Counter()
        wildlife_entities: list[dict[str, Any]] = []

        vmap_external_refs: list[str] = []
        world_data_out: dict[str, Any] = {}
        worldnode_summary: dict[str, Any] = {}
        gnv_summary: dict[str, Any] | None = None
        vhcg_summary: dict[str, Any] | None = None
        trm_summary: dict[str, Any] | None = None
        vgrass_summary: dict[str, Any] | None = None
        baked_world_textures: list[str] = []

        # Map internal sub-vmdl_c -> RERL materials & MDAT min/max bounds + drawBounds
        internal_vmdl_info: dict[str, dict[str, Any]] = {}
        for ep in entries:
            if ep.endswith(".vtex_c") and (
                "water_flow" in ep or "fog_" in ep or "light" in ep or "colorwarp" in ep
            ):
                baked_world_textures.append(ep)
            if ep.startswith(map_prefix) and ep.endswith(".vmdl_c") and "world_physics" not in ep:
                try:
                    raw_m = npak.get_file(ep).read()
                    res_m = parse_resource_container(raw_m)
                    m_rerl = [r["name"] for r in decode_rerl(res_m["by_type"].get("RERL", b""))]
                    for mr in m_rerl:
                        if not mr.startswith(map_prefix):
                            external_assets.add(mr)
                    min_b = None
                    max_b = None
                    draw_b: list[dict[str, Any]] = []
                    if "MDAT" in res_m["by_type"]:
                        mdat = decode_binary_kv3(res_m["by_type"]["MDAT"])
                        min_b, max_b, draw_b = _extract_mdat_bounds(mdat)
                    key_no_c = ep[:-2] if ep.endswith("_c") else ep
                    internal_vmdl_info[key_no_c] = {
                        "rerl": m_rerl,
                        "min_bounds": min_b,
                        "max_bounds": max_b,
                        "draw_bounds": draw_b,
                    }
                except Exception:
                    pass

        for ep in entries:
            if ep.endswith(".vmap_c"):
                raw = npak.get_file(ep).read()
                res = parse_resource_container(raw)
                refs = [r["name"] for r in decode_rerl(res["by_type"].get("RERL", b""))]
                vmap_external_refs = sorted({r for r in refs if not r.startswith(map_prefix)})
                external_assets.update(vmap_external_refs)

            elif ep.endswith((".vents_c", ".ents_c")):
                raw = npak.get_file(ep).read()
                lump, dump_txt = decode_entity_lump(raw, known_keys)
                for r in lump.get("rerl", []):
                    if not r.startswith(map_prefix):
                        external_assets.add(r)
                ext_len = 8 if ep.endswith(".vents_c") else 7
                stem = Path(ep).name[:-ext_len]
                (out_dir / f"{stem}.ents.txt").write_text(dump_txt, encoding="utf-8")
                (out_dir / f"{stem}.ents.json").write_text(
                    json.dumps(lump, indent=2, ensure_ascii=False), encoding="utf-8"
                )
                lumps_summary.append(
                    {
                        "file": ep,
                        "entity_count": lump["entity_count"],
                        "class_counts": lump["class_counts"],
                    }
                )
                for ent in lump["entities"]:
                    cname = str(ent.get("classname", ""))
                    if (
                        cname in LIGHTING_ENV_CLASSES
                        or "light" in cname
                        or "fog" in cname
                        or "sky" in cname
                        or "tonemap" in cname
                        or "water" in cname
                    ):
                        lighting_fog_skybox_entities.append({"lump": ep, **ent})
                        cwarp = str(ent.get("color_warp_texture", "") or "").replace("\\", "/")
                        if cwarp:
                            external_assets.add(cwarp)
                    mdl = str(ent.get("model", "") or "").replace("\\", "/")
                    orig = _parse_vec3_str(ent.get("origin"))
                    scl = _parse_vec3_str(ent.get("scales"))
                    if mdl:
                        if not mdl.startswith(map_prefix):
                            external_assets.add(mdl)
                        entity_models_counter[mdl] += 1
                        entity_model_classes[mdl][cname] += 1
                        if cname == "ent_dota_tree":
                            entity_tree_models[mdl] += 1
                            if scl:
                                entity_tree_scales.append(round((scl[0] + scl[1] + scl[2]) / 3.0, 3))
                            if orig:
                                entity_tree_z.append(orig[2])
                        else:
                            if orig:
                                entity_prop_z.append(orig[2])
                        if (
                            "wildlife" in mdl
                            or "ambient" in cname
                            or "fish" in mdl
                            or "bird" in mdl
                            or "butterfly" in mdl
                            or "monkey" in mdl
                            or "crane" in mdl
                            or "owl" in mdl
                            or "turtle" in mdl
                            or "frog" in mdl
                            or "bat" in mdl
                        ):
                            wildlife_entities.append(
                                {
                                    "classname": cname,
                                    "model": mdl,
                                    "origin": ent.get("origin"),
                                    "scales": ent.get("scales"),
                                    "defaultanim": ent.get("defaultanim") or ent.get("idle_anim"),
                                }
                            )
                    fx = str(ent.get("effect_name", "") or "").replace("\\", "/")
                    if fx:
                        external_assets.add(fx)
                        entity_particles_counter[fx] += 1

            elif ep.endswith("world.vwrld_c"):
                raw = npak.get_file(ep).read()
                res = parse_resource_container(raw)
                refs = [r["name"] for r in decode_rerl(res["by_type"].get("RERL", b""))]
                kv = json_safe(decode_binary_kv3(res["by_type"]["DATA"])) if "DATA" in res["by_type"] else {}
                world_data_out = {"file": ep, "rerl": refs, "data": kv}
                (out_dir / "world.vwrld.json").write_text(
                    json.dumps(world_data_out, indent=2, ensure_ascii=False), encoding="utf-8"
                )

            elif ep.endswith(".vwnod_c"):
                raw = npak.get_file(ep).read()
                res = parse_resource_container(raw)
                refs = [r["name"] for r in decode_rerl(res["by_type"].get("RERL", b""))]
                for r in refs:
                    if not r.startswith(map_prefix):
                        external_assets.add(r)
                kv = decode_binary_kv3(res["by_type"]["DATA"]) if "DATA" in res["by_type"] else {}
                if isinstance(kv, dict):
                    scene_objs = kv.get("m_sceneObjects", []) or []
                    agg_objs = kv.get("m_aggregateSceneObjects", []) or []
                    clutter_objs = kv.get("m_clutterSceneObjects", []) or []
                    info_overlays = kv.get("m_infoOverlays", []) or []
                    layer_names = kv.get("m_layerNames", []) or []
                    scene_obj_layers = kv.get("m_sceneObjectLayerIndices", []) or []
                    agg_obj_layers = kv.get("m_aggregateSceneObjectLayerIndices", []) or []

                    ext_scene_models: Counter[str] = Counter()
                    ext_scene_z: list[float] = []
                    ext_scene_scales: list[float] = []
                    overlay_materials: Counter[str] = Counter()
                    nomerge_materials: Counter[str] = Counter()
                    nomerge_z_mins: list[float] = []
                    nomerge_z_maxs: list[float] = []

                    detailed_scene_placements: list[dict[str, Any]] = []
                    detailed_overlay_placements: list[dict[str, Any]] = []
                    detailed_agg_prop_placements: list[dict[str, Any]] = []

                    for s_idx, so in enumerate(scene_objs):
                        if not isinstance(so, dict):
                            continue
                        rmdl = str(so.get("m_renderableModel", "") or "").replace("\\", "/")
                        tmat = so.get("m_vTransform", [])
                        tx, ty, tz, pitch, yaw, roll, sx, sy, sz, _tilt = (
                            _decompose_3x4_full(tmat)
                            if tmat
                            else (0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 0.0)
                        )
                        scl = (sx + sy + sz) / 3.0
                        l_idx = scene_obj_layers[s_idx] if s_idx < len(scene_obj_layers) else 0
                        l_name = layer_names[l_idx] if isinstance(l_idx, int) and 0 <= l_idx < len(layer_names) else str(l_idx)
                        tint_val = so.get("m_vTintColor")
                        if rmdl and not rmdl.startswith(map_prefix):
                            ext_scene_models[rmdl] += 1
                            external_assets.add(rmdl)
                            ext_scene_z.append(tz)
                            ext_scene_scales.append(round(scl, 3))
                            detailed_scene_placements.append(
                                {
                                    "kind": "external_model",
                                    "model": rmdl,
                                    "layer": l_name,
                                    "origin": [round(tx, 2), round(ty, 2), round(tz, 2)],
                                    "angles": [round(pitch, 2), round(yaw, 2), round(roll, 2)],
                                    "scales": [round(sx, 3), round(sy, 3), round(sz, 3)],
                                    "tint": tint_val,
                                }
                            )
                        elif rmdl in internal_vmdl_info:
                            info = internal_vmdl_info[rmdl]
                            if "_mesh_overlay" in rmdl:
                                for mr in info["rerl"]:
                                    overlay_materials[mr] += 1
                                detailed_overlay_placements.append(
                                    {
                                        "source": rmdl,
                                        "layer": l_name,
                                        "materials": info["rerl"],
                                        "min_bounds": info["min_bounds"],
                                        "max_bounds": info["max_bounds"],
                                    }
                                )
                            elif "_nomerge" in rmdl or "_worldspace_texture_blend" in rmdl:
                                for mr in info["rerl"]:
                                    nomerge_materials[mr] += 1
                                if isinstance(info["min_bounds"], list) and len(info["min_bounds"]) >= 3:
                                    nomerge_z_mins.append(float(info["min_bounds"][2]))
                                if isinstance(info["max_bounds"], list) and len(info["max_bounds"]) >= 3:
                                    nomerge_z_maxs.append(float(info["max_bounds"][2]))

                    for ov in info_overlays:
                        if not isinstance(ov, dict):
                            continue
                        omat = str(ov.get("m_pMaterial", "") or "").replace("\\", "/")
                        if omat and not omat.startswith(map_prefix):
                            external_assets.add(omat)
                            overlay_materials[omat] += 1
                        detailed_overlay_placements.append(
                            {
                                "source": "m_infoOverlays",
                                "material": omat,
                                "raw": json_safe(ov),
                            }
                        )

                    terrain_blend_aggs: list[dict[str, Any]] = []
                    prop_aggs_list: list[dict[str, Any]] = []
                    all_agg_prop_z: list[float] = []
                    all_agg_prop_scales: list[float] = []
                    all_agg_tilted_count = 0
                    all_agg_total_fragments = 0

                    for a_idx, ao in enumerate(agg_objs):
                        if not isinstance(ao, dict):
                            continue
                        rmdl = str(ao.get("m_renderableModel", "") or "").replace("\\", "/")
                        frags = ao.get("m_fragmentTransforms", []) or []
                        meshes = ao.get("m_aggregateMeshes", []) or []
                        l_idx = agg_obj_layers[a_idx] if a_idx < len(agg_obj_layers) else 0
                        l_name = layer_names[l_idx] if isinstance(l_idx, int) and 0 <= l_idx < len(layer_names) else str(l_idx)
                        sub_info = internal_vmdl_info.get(
                            rmdl, {"rerl": [], "min_bounds": None, "max_bounds": None, "draw_bounds": []}
                        )
                        mats = sub_info["rerl"]
                        is_world_merge = ("_world_" in rmdl) or ("_agg_merge_" in rmdl)
                        if is_world_merge:
                            terrain_blend_aggs.append(
                                {
                                    "model": rmdl,
                                    "layer": l_name,
                                    "materials": mats,
                                    "mesh_count": len(meshes),
                                    "min_bounds": sub_info["min_bounds"],
                                    "max_bounds": sub_info["max_bounds"],
                                }
                            )
                        else:
                            zs: list[float] = []
                            scls: list[float] = []
                            tilts = 0
                            inst_records: list[dict[str, Any]] = []
                            if frags:
                                for f_i, fr in enumerate(frags):
                                    if isinstance(fr, list):
                                        fx, fy, fz, fpitch, fyaw, froll, fsx, fsy, fsz, ftilt = _decompose_3x4_full(fr)
                                        fscl = (fsx + fsy + fsz) / 3.0
                                        zs.append(fz)
                                        scls.append(fscl)
                                        if ftilt > 2.0:
                                            tilts += 1
                                        inst_records.append(
                                            {
                                                "origin": [round(fx, 2), round(fy, 2), round(fz, 2)],
                                                "angles": [round(fpitch, 2), round(fyaw, 2), round(froll, 2)],
                                                "scales": [round(fsx, 3), round(fsy, 3), round(fsz, 3)],
                                                "mesh_tint": (
                                                    meshes[f_i].get("m_vTintColor")
                                                    if f_i < len(meshes) and isinstance(meshes[f_i], dict)
                                                    else None
                                                ),
                                            }
                                        )
                            else:
                                # World-space baked aggregate instances: extract exact AABB per instance from draw_bounds or meshes
                                dbounds = sub_info.get("draw_bounds", [])
                                for m_i, m_entry in enumerate(meshes):
                                    if not isinstance(m_entry, dict):
                                        continue
                                    bmin = m_entry.get("m_vMinBounds")
                                    bmax = m_entry.get("m_vMaxBounds")
                                    if (not bmin or not bmax) and m_i < len(dbounds):
                                        bmin = dbounds[m_i]["min"]
                                        bmax = dbounds[m_i]["max"]
                                    if isinstance(bmin, list) and isinstance(bmax, list) and len(bmin) >= 3 and len(bmax) >= 3:
                                        cx = 0.5 * (float(bmin[0]) + float(bmax[0]))
                                        cy = 0.5 * (float(bmin[1]) + float(bmax[1]))
                                        cz = float(bmin[2])
                                        zs.append(cz)
                                        inst_records.append(
                                            {
                                                "center_xy_min_z": [round(cx, 2), round(cy, 2), round(cz, 2)],
                                                "min_bounds": [round(float(v), 2) for v in bmin[:3]],
                                                "max_bounds": [round(float(v), 2) for v in bmax[:3]],
                                                "mesh_tint": m_entry.get("m_vTintColor"),
                                            }
                                        )
                                if not inst_records and dbounds:
                                    for db in dbounds:
                                        bmin = db["min"]
                                        bmax = db["max"]
                                        cx = 0.5 * (bmin[0] + bmax[0])
                                        cy = 0.5 * (bmin[1] + bmax[1])
                                        zs.append(bmin[2])
                                        inst_records.append(
                                            {
                                                "center_xy_min_z": [round(cx, 2), round(cy, 2), round(bmin[2], 2)],
                                                "min_bounds": bmin,
                                                "max_bounds": bmax,
                                            }
                                        )

                            all_agg_prop_z.extend(zs)
                            all_agg_prop_scales.extend(scls)
                            all_agg_tilted_count += tilts
                            inst_cnt = len(frags) if frags else max(len(meshes), len(inst_records))
                            all_agg_total_fragments += inst_cnt
                            prop_aggs_list.append(
                                {
                                    "aggregate_model": rmdl,
                                    "layer": l_name,
                                    "materials": mats,
                                    "instance_count": inst_cnt,
                                    "has_fragment_transforms": bool(frags),
                                    "tilted_gt_2deg_count": tilts,
                                    "scale_min": round(min(scls), 3) if scls else None,
                                    "scale_max": round(max(scls), 3) if scls else None,
                                    "z_min": round(min(zs), 2) if zs else None,
                                    "z_median": round(sorted(zs)[len(zs) // 2], 2) if zs else None,
                                    "z_max": round(max(zs), 2) if zs else None,
                                    "bounds_min": sub_info["min_bounds"],
                                    "bounds_max": sub_info["max_bounds"],
                                }
                            )
                            detailed_agg_prop_placements.append(
                                {
                                    "aggregate_model": rmdl,
                                    "layer": l_name,
                                    "materials": mats,
                                    "instance_count": inst_cnt,
                                    "bounds_min": sub_info["min_bounds"],
                                    "bounds_max": sub_info["max_bounds"],
                                    "instances": inst_records,
                                }
                            )

                    prop_aggs_list.sort(key=lambda x: x["instance_count"], reverse=True)
                    worldnode_summary = {
                        "file": ep,
                        "layer_names": layer_names,
                        "rerl_count": len(refs),
                        "scene_object_count": len(scene_objs),
                        "aggregate_scene_object_count": len(agg_objs),
                        "clutter_scene_object_count": len(clutter_objs),
                        "info_overlay_count": len(info_overlays),
                        "grass_file": str(kv.get("m_grassFileName", "")).replace("\\", "/"),
                        "external_scene_models": dict(ext_scene_models.most_common()),
                        "external_scene_z_quantiles": _quantiles(ext_scene_z),
                        "conformal_overlay_materials": dict(overlay_materials.most_common()),
                        "nomerge_and_worldblend_materials": dict(nomerge_materials.most_common()),
                        "nomerge_mesh_z_bounds": {
                            "min_z": round(min(nomerge_z_mins), 2) if nomerge_z_mins else None,
                            "max_z": round(max(nomerge_z_maxs), 2) if nomerge_z_maxs else None,
                        },
                        "terrain_blend_aggregates": terrain_blend_aggs,
                        "prop_aggregates_total_instances": all_agg_total_fragments,
                        "prop_aggregates_tilted_gt_2deg": all_agg_tilted_count,
                        "prop_aggregates_tilted_pct": round(
                            100.0 * all_agg_tilted_count / max(1, all_agg_total_fragments), 2
                        ),
                        "prop_aggregates_z_quantiles": _quantiles(all_agg_prop_z),
                        "prop_aggregates_scale_quantiles": _quantiles(all_agg_prop_scales),
                        "prop_aggregates": prop_aggs_list,
                    }
                    stem_wn = Path(ep).name[: -len(".vwnod_c")]
                    (out_dir / f"{stem_wn}.vwnod.json").write_text(
                        json.dumps(worldnode_summary, indent=2, ensure_ascii=False), encoding="utf-8"
                    )
                    (out_dir / "worldnode_placements.json").write_text(
                        json.dumps(
                            {
                                "file": ep,
                                "layer_names": layer_names,
                                "scene_objects": detailed_scene_placements,
                                "prop_aggregates": detailed_agg_prop_placements,
                                "overlays": detailed_overlay_placements,
                            },
                            indent=2,
                            ensure_ascii=False,
                        ),
                        encoding="utf-8",
                    )

            elif ep.endswith(".vgrass"):
                vgrass_summary = decode_vgrass_materials(npak.get_file(ep).read())
                external_assets.update(vgrass_summary.get("materials", []))

            elif ep.endswith(".gnv"):
                gnv_summary, gnv_ascii = decode_gridnav_gnv(npak.get_file(ep).read())
                (out_dir / "gridnav_summary.json").write_text(
                    json.dumps(gnv_summary, indent=2, ensure_ascii=False), encoding="utf-8"
                )
                if gnv_ascii:
                    (out_dir / "gridnav_ascii.txt").write_text(gnv_ascii, encoding="utf-8")

            elif ep.endswith((".vhcg", ".vhcg_c")):
                vhcg_summary = decode_vhcg(npak.get_file(ep).read())
                (out_dir / "vhcg_summary.json").write_text(
                    json.dumps(vhcg_summary, indent=2, ensure_ascii=False), encoding="utf-8"
                )

            elif ep.endswith(".trm"):
                trm_summary = decode_trm(npak.get_file(ep).read())
                (out_dir / "trm_summary.json").write_text(
                    json.dumps(trm_summary, indent=2, ensure_ascii=False), encoding="utf-8"
                )

        # Categorize vmap_external_refs by extension
        vmap_by_ext: dict[str, list[str]] = defaultdict(list)
        for r in vmap_external_refs:
            rext = ("." + r.rsplit(".", 1)[1].lower()) if "." in r.rsplit("/", 1)[-1] else "(none)"
            vmap_by_ext[rext].append(r)

        manifest_obj = {
            "map": f"maps/{map_rel_no_ext}.vpk",
            "baked_world_textures": baked_world_textures,
            "vmap_external_ref_counts": {k: len(v) for k, v in sorted(vmap_by_ext.items())},
            "vmap_external_refs_by_ext": dict(sorted(vmap_by_ext.items())),
            "lighting_fog_skybox_entities": lighting_fog_skybox_entities,
            "entity_trees": {
                "total_trees": sum(entity_tree_models.values()),
                "by_model": dict(entity_tree_models.most_common()),
                "scale_quantiles": _quantiles(entity_tree_scales),
                "z_quantiles": _quantiles(entity_tree_z),
            },
            "entity_models": [
                {
                    "model": m,
                    "count": c,
                    "classes": dict(entity_model_classes[m].most_common()),
                }
                for m, c in entity_models_counter.most_common()
            ],
            "entity_non_tree_prop_z_quantiles": _quantiles(entity_prop_z),
            "entity_particles": dict(entity_particles_counter.most_common()),
            "wildlife_and_critter_entities": wildlife_entities,
            "vgrass": vgrass_summary,
            "worldnode_overview": {
                k: v
                for k, v in worldnode_summary.items()
                if k != "prop_aggregates"
            },
        }
        (out_dir / "prop_and_terrain_manifest.json").write_text(
            json.dumps(manifest_obj, indent=2, ensure_ascii=False), encoding="utf-8"
        )

        map_summary = {
            "map_vpk": f"maps/{map_rel_no_ext}.vpk",
            "vpk_size_bytes": len(vpk_bytes),
            "entry_count": len(entries),
            "entry_extensions": dict(ext_hist.most_common()),
            "total_uncompressed_bytes": total_bytes,
            "lumps": lumps_summary,
            "vmap_external_asset_count": len(vmap_external_refs),
            "entity_trees_total": sum(entity_tree_models.values()),
            "entity_particles_unique": len(entity_particles_counter),
            "worldnode_scene_objects": worldnode_summary.get("scene_object_count", 0),
            "worldnode_prop_aggregate_instances": worldnode_summary.get("prop_aggregates_total_instances", 0),
            "vgrass_size_bytes": vgrass_summary["size_bytes"] if vgrass_summary else 0,
            "vgrass_material_count": vgrass_summary["material_count"] if vgrass_summary else 0,
            "gridnav_dimensions": (
                f"{gnv_summary['width']}x{gnv_summary['height']}"
                if gnv_summary and "width" in gnv_summary
                else None
            ),
            "gridnav_walkable_pct": (
                gnv_summary["percentages"]["walkable_unblocked_pct"]
                if gnv_summary and "percentages" in gnv_summary
                else None
            ),
            "vhcg_z_quantiles": (
                vhcg_summary.get("z_elevation_quantiles")
                if vhcg_summary
                else None
            ),
            "lighting_fog_skybox_classes": list(
                dict.fromkeys(e.get("classname", "") for e in lighting_fog_skybox_entities)
            ),
        }
        return map_summary, external_assets
    finally:
        if tmp_p.exists():
            tmp_p.unlink()


# ---------------------------------------------------------------------------
# Lean Root Extraction Filter Rules
# ---------------------------------------------------------------------------

BULKY_MEDIA_EXTS = {
    ".vtex_c",
    ".vmdl_c",
    ".vsnd_c",
    ".vpcf_c",
    ".vmesh_c",
    ".vphys_c",
    ".vmat_c",
    ".vsnap_c",
    ".vanim_c",
    ".vagrp_c",
    ".vseq_c",
    ".vmorf_c",
    ".webm",
    ".png",
    ".jpg",
    ".dat",
    ".vpk",
}


def should_extract_to_root(rel_path: str, ext: str, full_binaries: bool) -> bool:
    if full_binaries:
        return True
    if ext in BULKY_MEDIA_EXTS:
        return False
    if rel_path.startswith(("scripts/", "itembuilds/")):
        return True
    if rel_path.startswith("resource/"):
        return ext in (".txt", ".kv", ".res")
    if rel_path.startswith("panorama/"):
        return ext in (".vxml_c", ".vcss_c", ".vjs_c", ".vpdi_c", ".txt", ".cfg")
    if rel_path.startswith("soundevents/"):
        return ext == ".vsndevts_c"
    if "/" not in rel_path:
        return ext in (".txt", ".cfg", ".kv", ".json")
    return False


# ---------------------------------------------------------------------------
# Vanilla Dota 2 `pak01_dir.vpk` Asset Cross-Checker & `.vmdl_c` Bounds Decoder
# ---------------------------------------------------------------------------


def crosscheck_and_measure_pak01_assets(
    pak01_path: Path,
    map_referenced_assets: set[str],
    workshop_vpk_paths: set[str],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Cross-check map-referenced `.vmdl`, `.vmat`, `.vpcf` against `pak01_dir.vpk` and decode `.vmdl_c` 3D bounds."""
    if not pak01_path.is_file():
        err = {"error": f"pak01_dir.vpk not found at {pak01_path}"}
        return err, err

    with MultiChunkVPKReader(pak01_path) as pak01_reader:
        pak01_set = set(pak01_reader.tree.keys())

        def normalize_uncompiled(p: str) -> str:
            p = p.strip().replace("\\", "/")
            if p.endswith("_c"):
                p = p[:-2]
            return p

        def in_vpk_set(uncomp_path: str, tree_set: set[str]) -> bool:
            return (uncomp_path + "_c") in tree_set or uncomp_path in tree_set

        relevant_exts = (".vmdl", ".vmat", ".vpcf")
        clean_map_refs = sorted(
            {
                normalize_uncompiled(p)
                for p in map_referenced_assets
                if normalize_uncompiled(p).endswith(relevant_exts)
            }
        )

        stock_only: dict[str, list[str]] = defaultdict(list)
        stock_overridden_in_workshop: dict[str, list[str]] = defaultdict(list)
        custom_workshop_only: dict[str, list[str]] = defaultdict(list)
        missing_unresolved: dict[str, list[str]] = defaultdict(list)

        for p in clean_map_refs:
            ext = "." + p.rsplit(".", 1)[1].lower()
            in_pak01 = in_vpk_set(p, pak01_set)
            in_ws = in_vpk_set(p, workshop_vpk_paths)
            if in_pak01 and not in_ws:
                stock_only[ext].append(p)
            elif in_pak01 and in_ws:
                stock_overridden_in_workshop[ext].append(p)
            elif in_ws and not in_pak01:
                custom_workshop_only[ext].append(p)
            else:
                missing_unresolved[ext].append(p)

        ws_top_assets: dict[str, dict[str, Any]] = {}
        for ext in relevant_exts:
            ws_items = sorted(
                normalize_uncompiled(k)
                for k in workshop_vpk_paths
                if normalize_uncompiled(k).endswith(ext)
            )
            overrides = [x for x in ws_items if in_vpk_set(x, pak01_set)]
            pure_custom = [x for x in ws_items if not in_vpk_set(x, pak01_set)]
            ws_top_assets[ext] = {
                "total_in_workshop_vpk": len(ws_items),
                "overrides_pak01_count": len(overrides),
                "pure_custom_count": len(pure_custom),
                "overrides_pak01": overrides,
                "pure_custom_sample": pure_custom[:80],
            }

        # Decode exact MDAT 3D bounds + material groups for all pak01-present .vmdl assets referenced by ARAM maps
        vmdl_bounds_table: dict[str, Any] = {}
        pak01_vmdls = sorted(set(stock_only.get(".vmdl", [])) | set(stock_overridden_in_workshop.get(".vmdl", [])))
        for vmdl_path in pak01_vmdls:
            comp_key = vmdl_path + "_c"
            if comp_key not in pak01_set:
                continue
            try:
                raw_m = pak01_reader.read_entry(comp_key, verify_crc=False)
                res_m = parse_resource_container(raw_m)
                min_b: list[float] | None = None
                max_b: list[float] | None = None
                if "MDAT" in res_m["by_type"]:
                    mdat_kv = decode_binary_kv3(res_m["by_type"]["MDAT"])
                    min_b, max_b, _ = _extract_mdat_bounds(mdat_kv)
                mat_groups: list[str] = []
                if "DATA" in res_m["by_type"]:
                    data_kv = decode_binary_kv3(res_m["by_type"]["DATA"])
                    if isinstance(data_kv, dict):
                        for mg in data_kv.get("m_materialGroups", []) or []:
                            if isinstance(mg, dict) and "m_name" in mg:
                                mat_groups.append(str(mg["m_name"]))
                        if (min_b is None or max_b is None) and isinstance(data_kv.get("m_modelInfo"), dict):
                            mi = data_kv["m_modelInfo"]
                            vmin = mi.get("m_vViewMin") or mi.get("m_vHullMin")
                            vmax = mi.get("m_vViewMax") or mi.get("m_vHullMax")
                            if isinstance(vmin, list) and isinstance(vmax, list) and len(vmin) >= 3 and len(vmax) >= 3:
                                if any(abs(float(x)) > 1e-3 for x in vmin + vmax):
                                    min_b = [round(float(x), 2) for x in vmin[:3]]
                                    max_b = [round(float(x), 2) for x in vmax[:3]]
                span_b = (
                    [round(max_b[i] - min_b[i], 2) for i in range(3)]
                    if (min_b is not None and max_b is not None)
                    else None
                )
                vmdl_bounds_table[vmdl_path] = {
                    "min_bounds": min_b,
                    "max_bounds": max_b,
                    "span_xyz": span_b,
                    "skins": mat_groups,
                }
            except Exception as exc:
                vmdl_bounds_table[vmdl_path] = {"error": str(exc)}

        crosscheck = {
            "pak01_dir_vpk": str(pak01_path),
            "pak01_total_entries": len(pak01_set),
            "map_referenced_totals": {
                "total_unique_vmdl_vmat_vpcf": len(clean_map_refs),
                "vanilla_pak01_direct_usable": sum(len(v) for v in stock_only.values()),
                "vanilla_pak01_overridden_by_workshop": sum(
                    len(v) for v in stock_overridden_in_workshop.values()
                ),
                "custom_workshop_only": sum(len(v) for v in custom_workshop_only.values()),
                "unresolved": sum(len(v) for v in missing_unresolved.values()),
            },
            "map_referenced_vanilla_pak01": dict(sorted(stock_only.items())),
            "map_referenced_overridden_in_workshop": dict(sorted(stock_overridden_in_workshop.items())),
            "map_referenced_custom_workshop_only": dict(sorted(custom_workshop_only.items())),
            "map_referenced_unresolved": dict(sorted(missing_unresolved.items())),
            "top_level_workshop_vpk_asset_audit": ws_top_assets,
        }
        return crosscheck, vmdl_bounds_table


# ---------------------------------------------------------------------------
# Main Unpack & Decode Pipeline
# ---------------------------------------------------------------------------


def unpack_dota2_aram(
    vpk_path: Path,
    out_dir: Path,
    *,
    pak01_path: Path = DEFAULT_PAK01_VPK,
    full_binaries: bool = False,
) -> dict[str, Any]:
    t0 = time.monotonic()
    print(
        f"=== Unpacking Workshop 2821688198 (DOTA2 ARAM) -> {out_dir} (lean={not full_binaries}) ==="
    )

    for sub in ("root", "decoded", "vpk_file_manifest.json"):
        target = out_dir / sub
        if target.is_dir():
            shutil.rmtree(target)
        elif target.is_file():
            target.unlink()

    root_dir = out_dir / "root"
    decoded_dir = out_dir / "decoded"
    pano_out_dir = decoded_dir / "panorama"
    snd_out_dir = decoded_dir / "soundevents"
    mat_out_dir = decoded_dir / "materials"
    vdata_out_dir = decoded_dir / "vdata"
    maps_out_dir = decoded_dir / "maps"

    for d in (out_dir, root_dir, decoded_dir, pano_out_dir, snd_out_dir, mat_out_dir, maps_out_dir):
        d.mkdir(parents=True, exist_ok=True)

    pub_txt = vpk_path.parent / "publish_data.txt"
    if pub_txt.is_file():
        shutil.copy2(pub_txt, decoded_dir / "publish_data.txt")

    ext_counts: Counter[str] = Counter()
    ext_bytes: Counter[str] = Counter()
    dir_counts: Counter[str] = Counter()
    dir_bytes: Counter[str] = Counter()
    made_dirs: set[Path] = set()

    extracted_entries: list[dict[str, Any]] = []
    extracted_bytes = 0
    plaintext_lua_count = 0
    encrypted_lua_by_dir: dict[str, list[dict[str, Any]]] = defaultdict(list)

    pano_counts = {"vxml_c": 0, "vcss_c": 0, "vjs_c": 0, "vpdi_c": 0}
    pano_images_map: dict[str, list[dict[str, Any]]] = {}
    pano_errors: list[dict[str, str]] = []
    snd_count = 0
    mat_count = 0
    vdata_count = 0
    nested_vpks: list[str] = []

    chunk_files = sorted(vpk_path.parent.glob(f"{vpk_path.stem}*.vpk"))
    total_chunk_disk_bytes = sum(p.stat().st_size for p in chunk_files)

    with MultiChunkVPKReader(vpk_path) as reader:
        all_paths = sorted(reader.tree.keys())
        workshop_vpk_set = set(all_paths)
        total_vpk_entries = len(all_paths)

        for rel_path in all_paths:
            preload, _crc, preload_len, _aidx, _aoff, file_len = reader.tree[rel_path]
            sz = int(preload_len + file_len)
            top_dir = rel_path.split("/")[0] if "/" in rel_path else "(root)"
            fname = rel_path.rsplit("/", 1)[-1]
            ext = ("." + fname.rsplit(".", 1)[1].lower()) if "." in fname else "(none)"

            ext_counts[ext] += 1
            ext_bytes[ext] += sz
            dir_counts[top_dir] += 1
            dir_bytes[top_dir] += sz

            if ext == ".vpk":
                nested_vpks.append(rel_path)

            want_root = should_extract_to_root(rel_path, ext, full_binaries)
            want_pano = ext in (".vxml_c", ".vcss_c", ".vjs_c", ".vpdi_c")
            want_snd = ext == ".vsndevts_c"
            want_mat = ext == ".vmat_c"
            want_vdata = ext == ".vdata_c"

            if not (want_root or want_pano or want_snd or want_mat or want_vdata):
                continue

            raw_bytes = reader.read_entry(rel_path)

            if ext == ".lua":
                head_txt = raw_bytes[:240].decode("utf-8", errors="ignore")
                if "decryptModule(" in head_txt or rel_path.endswith("/encrypt.lua"):
                    grp = "/".join(rel_path.split("/")[:4])
                    encrypted_lua_by_dir[grp].append({"path": rel_path, "bytes": sz})
                else:
                    plaintext_lua_count += 1

            if want_root:
                clean_rel = rel_path.rstrip(" ")
                dst = root_dir / clean_rel
                if dst.parent not in made_dirs:
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    made_dirs.add(dst.parent)
                dst.write_bytes(raw_bytes)
                extracted_bytes += len(raw_bytes)
                extracted_entries.append({"path": clean_rel, "size": sz})

            if want_pano:
                sub_rel = rel_path[len("panorama/") :] if rel_path.startswith("panorama/") else rel_path
                try:
                    if ext == ".vxml_c":
                        txt, imgs = decode_panorama_xml(raw_bytes)
                        out_p = pano_out_dir / (sub_rel[: -len(".vxml_c")] + ".xml")
                        pano_counts["vxml_c"] += 1
                        out_p.parent.mkdir(parents=True, exist_ok=True)
                        out_p.write_text(txt, encoding="utf-8")
                    elif ext == ".vcss_c":
                        txt, imgs = decode_panorama_css(raw_bytes)
                        out_p = pano_out_dir / (sub_rel[: -len(".vcss_c")] + ".css")
                        pano_counts["vcss_c"] += 1
                        out_p.parent.mkdir(parents=True, exist_ok=True)
                        out_p.write_text(txt, encoding="utf-8")
                    elif ext == ".vjs_c":
                        txt, imgs = decode_panorama_js(raw_bytes)
                        out_p = pano_out_dir / (sub_rel[: -len(".vjs_c")] + ".js")
                        pano_counts["vjs_c"] += 1
                        out_p.parent.mkdir(parents=True, exist_ok=True)
                        out_p.write_text(txt, encoding="utf-8")
                    elif ext == ".vpdi_c":
                        vpdi_obj = decode_panorama_vpdi(raw_bytes)
                        imgs = []
                        out_p = pano_out_dir / (sub_rel[: -len(".vpdi_c")] + ".vpdi.json")
                        pano_counts["vpdi_c"] += 1
                        out_p.parent.mkdir(parents=True, exist_ok=True)
                        out_p.write_text(
                            json.dumps(vpdi_obj, indent=2, ensure_ascii=False), encoding="utf-8"
                        )
                    if imgs:
                        pano_images_map[rel_path] = imgs
                except Exception as exc:
                    pano_errors.append({"path": rel_path, "error": str(exc)})

            if want_snd:
                try:
                    res = parse_resource_container(raw_bytes)
                    if "DATA" in res["by_type"]:
                        kv = json_safe(decode_binary_kv3(res["by_type"]["DATA"]))
                        sub_rel = (
                            rel_path[len("soundevents/") :]
                            if rel_path.startswith("soundevents/")
                            else rel_path
                        )
                        out_p = snd_out_dir / (sub_rel[: -len(".vsndevts_c")] + ".json")
                        out_p.parent.mkdir(parents=True, exist_ok=True)
                        out_p.write_text(json.dumps(kv, indent=2, ensure_ascii=False), encoding="utf-8")
                        snd_count += 1
                except Exception as exc:
                    pano_errors.append({"path": rel_path, "error": str(exc)})

            if want_mat:
                try:
                    res = parse_resource_container(raw_bytes)
                    rerl = [r["name"] for r in decode_rerl(res["by_type"].get("RERL", b""))]
                    kv = (
                        json_safe(decode_binary_kv3(res["by_type"]["DATA"]))
                        if "DATA" in res["by_type"]
                        else {}
                    )
                    sub_rel = (
                        rel_path[len("materials/") :]
                        if rel_path.startswith("materials/")
                        else rel_path
                    )
                    out_p = mat_out_dir / (sub_rel[: -len(".vmat_c")] + ".vmat.json")
                    out_p.parent.mkdir(parents=True, exist_ok=True)
                    out_p.write_text(
                        json.dumps({"rerl": rerl, "data": kv}, indent=2, ensure_ascii=False),
                        encoding="utf-8",
                    )
                    mat_count += 1
                except Exception as exc:
                    pano_errors.append({"path": rel_path, "error": str(exc)})

            if want_vdata:
                try:
                    res = parse_resource_container(raw_bytes)
                    if "DATA" in res["by_type"]:
                        kv = json_safe(decode_binary_kv3(res["by_type"]["DATA"]))
                        out_p = vdata_out_dir / (rel_path[: -len(".vdata_c")] + ".json")
                        out_p.parent.mkdir(parents=True, exist_ok=True)
                        out_p.write_text(json.dumps(kv, indent=2, ensure_ascii=False), encoding="utf-8")
                        vdata_count += 1
                except Exception as exc:
                    pano_errors.append({"path": rel_path, "error": str(exc)})

        # Decode 100% of nested map VPKs
        known_keys = load_known_entity_keys()
        nested_summaries: list[dict[str, Any]] = []
        all_map_external_assets: set[str] = set()
        decoded_map_count = 0
        map_errors: list[dict[str, str]] = []

        for mvpk in nested_vpks:
            map_no_ext = mvpk[len("maps/") : -len(".vpk")] if mvpk.startswith("maps/") else mvpk[: -len(".vpk")]
            try:
                vpk_blob = reader.read_entry(mvpk)
                msum, ext_assets = decode_nested_map_vpk_bytes(
                    vpk_blob,
                    map_no_ext,
                    maps_out_dir,
                    known_keys,
                )
                nested_summaries.append(msum)
                all_map_external_assets.update(ext_assets)
                decoded_map_count += 1
            except Exception as exc:
                map_errors.append({"map": mvpk, "error": str(exc)})

    # Cross-check map & workshop assets against pak01_dir.vpk + measure 3D bounds
    pak01_crosscheck, pak01_vmdl_bounds = crosscheck_and_measure_pak01_assets(
        pak01_path,
        all_map_external_assets,
        workshop_vpk_set,
    )
    (decoded_dir / "pak01_asset_crosscheck.json").write_text(
        json.dumps(pak01_crosscheck, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    (decoded_dir / "pak01_vmdl_bounds.json").write_text(
        json.dumps(pak01_vmdl_bounds, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    (decoded_dir / "panorama_image_refs.json").write_text(
        json.dumps(pano_images_map, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    enc_total = sum(len(v) for v in encrypted_lua_by_dir.values())
    (decoded_dir / "vscripts_encrypted_module_catalog.json").write_text(
        json.dumps(
            {
                "workshop_id": "2821688198",
                "plaintext_lua_files": plaintext_lua_count,
                "encrypted_lua_files": enc_total,
                "by_directory": dict(sorted(encrypted_lua_by_dir.items())),
            },
            indent=2,
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    (maps_out_dir / "all_nested_maps_summary.json").write_text(
        json.dumps(
            {
                "total_nested_vpks": len(nested_vpks),
                "decoded_vpks": decoded_map_count,
                "decode_errors": map_errors,
                "maps": nested_summaries,
            },
            indent=2,
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    manifest_summary = {
        "workshop_id": "2821688198",
        "title": "DOTA2 ARAM",
        "source_folder": "aram_ic_publish",
        "source_dir_vpk": str(vpk_path),
        "chunk_vpk_files": [p.name for p in chunk_files],
        "total_vpk_disk_bytes": total_chunk_disk_bytes,
        "total_vpk_entries": total_vpk_entries,
        "total_uncompressed_bytes": sum(ext_bytes.values()),
        "lean_mode": not full_binaries,
        "extracted_files_in_root": len(extracted_entries),
        "extracted_bytes_in_root": extracted_bytes,
        "by_top_dir": {
            k: {"count": dir_counts[k], "bytes": dir_bytes[k]}
            for k, _ in dir_bytes.most_common()
        },
        "by_extension": {
            k: {"count": ext_counts[k], "bytes": ext_bytes[k]}
            for k, _ in ext_counts.most_common()
        },
        "extracted_root_entries": extracted_entries,
    }
    (out_dir / "vpk_file_manifest.json").write_text(
        json.dumps(manifest_summary, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    elapsed = round(time.monotonic() - t0, 2)
    unpack_summary = {
        "workshop_id": "2821688198",
        "title": "DOTA2 ARAM",
        "source_folder": "aram_ic_publish",
        "lean_mode": not full_binaries,
        "elapsed_seconds": elapsed,
        "total_vpk_disk_mib": round(total_chunk_disk_bytes / 1048576, 2),
        "total_vpk_entries": total_vpk_entries,
        "extracted_files_in_root": len(extracted_entries),
        "extracted_root_mib": round(extracted_bytes / 1048576, 2),
        "vscripts_lua": {
            "plaintext": plaintext_lua_count,
            "encrypted_decryptModule": enc_total,
        },
        "panorama_decoded": pano_counts,
        "panorama_decode_errors": pano_errors,
        "soundevents_decoded": snd_count,
        "materials_decoded": mat_count,
        "vdata_decoded": vdata_count,
        "nested_map_vpks_total": len(nested_vpks),
        "nested_map_vpks_decoded": decoded_map_count,
        "map_decode_errors": map_errors,
        "pak01_crosscheck_totals": pak01_crosscheck.get("map_referenced_totals", {}),
        "pak01_vmdl_bounds_decoded": len(pak01_vmdl_bounds),
    }
    (decoded_dir / "unpack_summary.json").write_text(
        json.dumps(unpack_summary, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    print(f"[OK] Completed 2821688198 in {elapsed}s -> {json.dumps(unpack_summary, ensure_ascii=False)}")
    return unpack_summary


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Lean VPK unpacker & Source 2 map/UI decoder for Workshop 2821688198 (DOTA2 ARAM)."
    )
    parser.add_argument("--vpk", type=Path, default=DEFAULT_WORKSHOP_VPK)
    parser.add_argument("--pak01", type=Path, default=DEFAULT_PAK01_VPK)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_DIR)
    parser.add_argument(
        "--full-binaries",
        action="store_true",
        help="Extract bulky binary media (.vtex_c, .vmdl_c, .vsnd_c, .vpcf_c, etc.) in addition to lean code/UI/KV.",
    )
    args = parser.parse_args()
    if not args.vpk.is_file():
        print(f"ERROR: VPK file not found: {args.vpk}", file=sys.stderr)
        return 1
    summary = unpack_dota2_aram(
        args.vpk,
        args.out,
        pak01_path=args.pak01,
        full_binaries=args.full_binaries,
    )
    errs = len(summary["panorama_decode_errors"]) + len(summary["map_decode_errors"])
    if errs > 0:
        print(f"WARNING: {errs} decode error(s) recorded in unpack_summary.json", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
