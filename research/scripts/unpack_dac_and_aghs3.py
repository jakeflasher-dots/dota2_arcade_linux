#!/usr/bin/env python3
"""
Lean, Grep-Fast VPK Unpacker & Source 2 Resource Decoder for:
  1. Workshop 1613886175 — Official Dota Auto Chess (`1613886175_dota_auto_chess`)
  2. Workshop 2483181385 — Aghanim's Labyrinth III (`2483181385_aghanims_labyrinth3`)

Default Mode (Lean Code/KV/Decoded-UI/Decoded-Map Archive):
  - Discards heavy binary assets (`.vtex_c`, `.vmdl_c`, `.vsnd_c`, `.vpcf_c`, `.vmat_c`, `.vmesh_c`,
    `.vanim_c`, `.vagrp_c`, `.vsnap_c`, `.png`, raw nested `.vpk` blobs), compiled Panorama/soundevent
    duplicates (`.vxml_c`, `.vcss_c`, `.vjs_c`, `.vsndevts_c` — already decoded under `decoded/`),
    foreign-language localization bloat (`addon_russian.txt`, `addon_japanese.txt`, `addon_korean*.txt`,
    `addon_tchinese.txt`, `word_filter_cache_1.dat`), and Aghs3's 2,615 1-line hex `decryptModule(...)`
    ciphertext wrappers (cataloged cleanly in `decoded/vscripts_encrypted_module_catalog.json`).
  - Preserves 100% of plaintext VScript `.lua` code, `scripts/npc/**` & `scripts/**` `.kv`/`.txt`/`.gameevents`
    data, `addoninfo.txt`, `addon_english.txt` + `addon_schinese.txt` (ID -> name lookup), `overviews/*.txt`,
    100% of decoded Panorama `.xml`/`.css`/`.js`, decoded `.vsndevts_c` JSONs, and decoded map `.vents_c`
    entity/lightinfo dumps!
  - Pass `--full-binaries` only if raw `.vtex_c`/`.vmdl_c`/`.vsnd_c` extraction is explicitly needed.
"""

from __future__ import annotations

import argparse
import ctypes
import ctypes.util
import html
import json
import os
import re
import shutil
import struct
import sys
import tempfile
import time
from collections import Counter, defaultdict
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

DEFAULT_DAC_VPK = Path(
    "/home/jakeshea/.local/share/Steam/steamapps/workshop/content/570/1613886175/1613886175.vpk"
)
DEFAULT_AGHS3_VPK = Path(
    "/home/jakeshea/.local/share/Steam/steamapps/workshop/content/570/2483181385/2483181385.vpk"
)
DEFAULT_UNPACKED_ROOT = REPO_ROOT / "research" / "unpacked"

MAGIC0 = 0x03564B56  # VKV\x03
COMPRESSION_FRAME_SIZE = 16384


# ---------------------------------------------------------------------------
# Native LZ4 & Zstd Bindings via ctypes (+ Python 3.14 compression.zstd)
# ---------------------------------------------------------------------------

_lz4_path = ctypes.util.find_library("lz4") or "/usr/lib/liblz4.so"
liblz4 = ctypes.CDLL(_lz4_path)
liblz4.LZ4_decompress_safe.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int, ctypes.c_int]
liblz4.LZ4_decompress_safe.restype = ctypes.c_int
liblz4.LZ4_decompress_safe_usingDict.argtypes = [
    ctypes.c_char_p,
    ctypes.c_char_p,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_char_p,
    ctypes.c_int,
]
liblz4.LZ4_decompress_safe_usingDict.restype = ctypes.c_int

_zstd_path = ctypes.util.find_library("zstd") or "/usr/lib/libzstd.so"
libzstd = ctypes.CDLL(_zstd_path)
libzstd.ZSTD_decompress.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_size_t]
libzstd.ZSTD_decompress.restype = ctypes.c_size_t

try:
    from compression import zstd as std_zstd  # type: ignore[attr-defined]
except ImportError:
    std_zstd = None


def align_up(offset: int, alignment: int) -> int:
    return (offset + alignment - 1) & ~(alignment - 1)


def _lz4_decompress(comp: bytes, out_len: int) -> bytes:
    if out_len == 0:
        return b""
    dst = ctypes.create_string_buffer(out_len)
    n = liblz4.LZ4_decompress_safe(comp, dst, len(comp), out_len)
    if n != out_len:
        raise ValueError(f"LZ4 decompress mismatch: expected {out_len}, got {n}")
    return dst.raw[:out_len]


def _zstd_decompress(comp: bytes, out_len: int) -> bytes:
    if out_len == 0 and len(comp) == 0:
        return b""
    if std_zstd is not None:
        try:
            dec = std_zstd.decompress(comp)
            if len(dec) == out_len:
                return dec
        except Exception:
            pass
    dst = ctypes.create_string_buffer(max(1, out_len))
    n = libzstd.ZSTD_decompress(dst, out_len, comp, len(comp))
    if n != out_len:
        raise ValueError(f"ZSTD decompress mismatch: expected {out_len}, got {n}")
    return dst.raw[:out_len]


# ---------------------------------------------------------------------------
# Source 2 Resource Container, RERL & BinaryKV3 (v0..v5) Decoder
# ---------------------------------------------------------------------------


def parse_red2_blocks(raw: bytes) -> tuple[int, dict[str, bytes]]:
    if len(raw) < 16:
        return 0, {}
    _, hdr_ver, res_ver, blk_off, blk_cnt = struct.unpack_from("<IHHII", raw, 0)
    if hdr_ver != 12:
        return 0, {}
    pos = 8 + blk_off
    out: dict[str, bytes] = {}
    for _ in range(blk_cnt):
        if pos + 12 > len(raw):
            break
        btype = raw[pos : pos + 4].decode("latin1", errors="replace")
        rel_off, bsz = struct.unpack_from("<iI", raw, pos + 4)
        actual = pos + 4 + rel_off
        out[btype] = raw[actual : actual + bsz]
        pos += 12
    return res_ver, out


def parse_rerl(rerl: bytes) -> list[str]:
    if len(rerl) < 8:
        return []
    rel_off, cnt = struct.unpack_from("<iI", rerl, 0)
    base = rel_off
    out: list[str] = []
    for i in range(cnt):
        epos = base + i * 16
        if epos + 16 > len(rerl):
            break
        _, str_rel = struct.unpack_from("<Qi", rerl, epos)
        spos = epos + 8 + str_rel
        end = rerl.find(b"\x00", spos)
        if end >= spos:
            out.append(rerl[spos:end].decode("utf-8", errors="replace"))
    return out


def murmur2_token(key: str) -> int:
    if not key:
        return 0
    raw = bytearray(key.encode("utf-8"))
    for i, b in enumerate(raw):
        if 65 <= b <= 90:
            raw[i] = b + 32
    m = 0x5BD1E995
    h = (0x31415926 ^ len(raw)) & 0xFFFFFFFF
    idx = 0
    n = len(raw)
    while idx <= n - 4:
        k = struct.unpack_from("<I", raw, idx)[0]
        k = (k * m) & 0xFFFFFFFF
        k ^= k >> 24
        k = (k * m) & 0xFFFFFFFF
        h = ((h * m) & 0xFFFFFFFF) ^ k
        idx += 4
    rem = n - idx
    if rem > 0:
        tail = 0
        for j in range(n - 1, idx - 1, -1):
            tail = (tail << 8) | raw[j]
        h = ((h ^ tail) * m) & 0xFFFFFFFF
    h ^= h >> 13
    h = (h * m) & 0xFFFFFFFF
    h ^= h >> 15
    return h


_KNOWN_KEYS_TABLE: dict[int, str] | None = None


def get_known_keys_table() -> dict[int, str]:
    global _KNOWN_KEYS_TABLE
    if _KNOWN_KEYS_TABLE is not None:
        return _KNOWN_KEYS_TABLE
    tbl: dict[int, str] = {}
    if VRF_KNOWN_KEYS_CS.exists():
        txt = VRF_KNOWN_KEYS_CS.read_text(encoding="utf-8", errors="replace")
        for m in re.finditer(r'^\s*"([^"]+)",', txt, re.MULTILINE):
            k = m.group(1)
            tbl.setdefault(murmur2_token(k), k)
    fgd_dir = Path("/home/jakeshea/.local/share/Steam/steamapps/common/dota 2 beta/game/dota")
    for fgd in fgd_dir.glob("*.fgd"):
        try:
            ftxt = fgd.read_text(encoding="utf-8", errors="ignore")
            for m in re.finditer(r"^\s*([a-zA-Z0-9_]+)\s*\(", ftxt, re.MULTILINE):
                k = m.group(1)
                tbl.setdefault(murmur2_token(k), k)
        except Exception:
            pass
    _KNOWN_KEYS_TABLE = tbl
    return tbl


class _Lane:
    __slots__ = ("b1", "o1", "b2", "o2", "b4", "o4", "b8", "o8")

    def __init__(self, b1: bytes = b"", b2: bytes = b"", b4: bytes = b"", b8: bytes = b"") -> None:
        self.b1 = memoryview(b1)
        self.o1 = 0
        self.b2 = memoryview(b2)
        self.o2 = 0
        self.b4 = memoryview(b4)
        self.o4 = 0
        self.b8 = memoryview(b8)
        self.o8 = 0

    def u8(self) -> int:
        v = self.b1[self.o1]
        self.o1 += 1
        return v

    def i8(self) -> int:
        v = struct.unpack_from("<b", self.b1, self.o1)[0]
        self.o1 += 1
        return v

    def i16(self) -> int:
        v = struct.unpack_from("<h", self.b2, self.o2)[0]
        self.o2 += 2
        return v

    def u16(self) -> int:
        v = struct.unpack_from("<H", self.b2, self.o2)[0]
        self.o2 += 2
        return v

    def i32(self) -> int:
        v = struct.unpack_from("<i", self.b4, self.o4)[0]
        self.o4 += 4
        return v

    def u32(self) -> int:
        v = struct.unpack_from("<I", self.b4, self.o4)[0]
        self.o4 += 4
        return v

    def f32(self) -> float:
        v = struct.unpack_from("<f", self.b4, self.o4)[0]
        self.o4 += 4
        return v

    def i64(self) -> int:
        v = struct.unpack_from("<q", self.b8, self.o8)[0]
        self.o8 += 8
        return v

    def u64(self) -> int:
        v = struct.unpack_from("<Q", self.b8, self.o8)[0]
        self.o8 += 8
        return v

    def f64(self) -> float:
        v = struct.unpack_from("<d", self.b8, self.o8)[0]
        self.o8 += 8
        return v

    def span(self, fmt: str, lane_idx: int, count: int) -> list[Any]:
        if lane_idx == 1:
            res = list(struct.unpack_from(f"<{count}{fmt}", self.b1, self.o1))
            self.o1 += count
            return res
        if lane_idx == 2:
            res = list(struct.unpack_from(f"<{count}{fmt}", self.b2, self.o2))
            self.o2 += count * 2
            return res
        if lane_idx == 4:
            res = list(struct.unpack_from(f"<{count}{fmt}", self.b4, self.o4))
            self.o4 += count * 4
            return res
        res = list(struct.unpack_from(f"<{count}{fmt}", self.b8, self.o8))
        self.o8 += count * 8
        return res


def _decode_kv3_v0(buf: bytes) -> Any:
    ulen = struct.unpack_from("<i", buf, 36)[0] if len(buf) >= 40 else 0
    if 0 < ulen < 64_000_000 and len(buf) > 40:
        try:
            raw = _lz4_decompress(buf[40:], ulen)
        except Exception:
            raw = buf[36:]
    else:
        raw = buf[36:]

    off = 0
    scnt = struct.unpack_from("<I", raw, off)[0]
    off += 4
    strings: list[str] = []
    for _ in range(scnt):
        nul = raw.find(b"\x00", off)
        strings.append(raw[off:nul].decode("utf-8", errors="replace"))
        off = nul + 1

    def get_s(i: int) -> str:
        return strings[i] if 0 <= i < len(strings) else ""

    def rtype() -> int:
        nonlocal off
        b = raw[off]
        off += 1
        if b & 0x80:
            off += 1
        return b & 0x7F

    def rval(dt: int) -> Any:
        nonlocal off
        if dt == 1:
            return None
        if dt == 2:
            v = raw[off] != 0
            off += 1
            return v
        if dt == 13:
            return True
        if dt == 14:
            return False
        if dt == 15:
            return 0
        if dt == 16:
            return 1
        if dt == 17:
            return 0.0
        if dt == 18:
            return 1.0
        if dt == 3:
            v = struct.unpack_from("<q", raw, off)[0]
            off += 8
            return v
        if dt == 4:
            v = struct.unpack_from("<Q", raw, off)[0]
            off += 8
            return v
        if dt == 11:
            v = struct.unpack_from("<i", raw, off)[0]
            off += 4
            return v
        if dt == 12:
            v = struct.unpack_from("<I", raw, off)[0]
            off += 4
            return v
        if dt == 5:
            v = struct.unpack_from("<d", raw, off)[0]
            off += 8
            return v
        if dt == 6:
            sid = struct.unpack_from("<i", raw, off)[0]
            off += 4
            return get_s(sid)
        if dt == 7:
            bl = struct.unpack_from("<i", raw, off)[0]
            off += 4
            b = raw[off : off + bl]
            off += bl
            return b
        if dt == 8:
            al = struct.unpack_from("<i", raw, off)[0]
            off += 4
            return [rval(rtype()) for _ in range(al)]
        if dt == 10:
            al = struct.unpack_from("<i", raw, off)[0]
            off += 4
            st = rtype()
            return [rval(st) for _ in range(al)]
        if dt == 9:
            ol = struct.unpack_from("<i", raw, off)[0]
            off += 4
            d = {}
            for _ in range(ol):
                k = get_s(struct.unpack_from("<i", raw, off)[0])
                off += 4
                d[k] = rval(rtype())
            return d
        raise ValueError(f"v0 unknown type {dt}")

    return rval(rtype())


def decode_kv3(buf: bytes) -> Any:
    if len(buf) < 4:
        return None
    magic = struct.unpack_from("<I", buf, 0)[0]
    if buf[:4] == b"<!--":
        end = buf.find(b"\x00")
        return buf[: end if end >= 0 else len(buf)].decode("utf-8", errors="replace")
    if magic == MAGIC0:
        return _decode_kv3_v0(buf)

    version = magic & 0xFF
    sig = magic & 0xFFFFFF00
    if sig != 0x4B563300 or not (1 <= version <= 5):
        raise ValueError(f"Unsupported KV3 magic: 0x{magic:08x}")

    pos = 20
    comp_method = struct.unpack_from("<I", buf, pos)[0]
    pos += 4

    count_b2 = 0
    count_types = 0
    count_blocks = 0
    size_bin_blobs = 0

    if version == 1:
        count_b1, count_b4, count_b8, size_uncomp_total = struct.unpack_from("<iiii", buf, pos)
        pos += 16
        size_comp_total = len(buf) - pos
        comp_frame_sz = 0
    else:
        _, comp_frame_sz = struct.unpack_from("<HH", buf, pos)
        pos += 4
        (
            count_b1,
            count_b4,
            count_b8,
            count_types,
            _cnt_obj,
            _cnt_arr,
            size_uncomp_total,
            size_comp_total,
            count_blocks,
            size_bin_blobs,
        ) = struct.unpack_from("<iiiiHHiiii", buf, pos)
        pos += 36

    if version >= 4:
        count_b2, _ = struct.unpack_from("<ii", buf, pos)
        pos += 8

    if version >= 5:
        (
            size_uncomp_buf1,
            size_comp_buf1,
            size_uncomp_buf2,
            size_comp_buf2,
            cnt_b1_buf2,
            cnt_b2_buf2,
            cnt_b4_buf2,
            cnt_b8_buf2,
            _cnt_nodes,
            cnt_obj_buf2,
            _cnt_arr2,
            _cnt_arr_elems,
        ) = struct.unpack_from("<12i", buf, pos)
        pos += 48
    else:
        size_comp_buf1 = size_comp_total
        size_uncomp_buf1 = size_uncomp_total
        size_uncomp_buf2 = 0
        size_comp_buf2 = 0
        cnt_b1_buf2 = cnt_b2_buf2 = cnt_b4_buf2 = cnt_b8_buf2 = cnt_obj_buf2 = 0

    size_decomp_buf1 = (
        size_uncomp_buf1 + size_bin_blobs if (version < 5 and comp_method == 2) else size_uncomp_buf1
    )

    def read_comp_buf(c_sz: int, u_sz: int) -> bytes:
        nonlocal pos
        if comp_method == 0:
            raw_s = buf[pos : pos + u_sz]
            pos += u_sz
            return raw_s
        raw_c = buf[pos : pos + c_sz]
        pos += c_sz
        if comp_method == 1:
            return _lz4_decompress(raw_c, u_sz)
        if comp_method == 2:
            return _zstd_decompress(raw_c, u_sz)
        raise ValueError(f"Unsupported compression method {comp_method}")

    buf1_full = read_comp_buf(size_comp_buf1, size_decomp_buf1)
    buf1_span = buf1_full[:size_uncomp_buf1]

    off = 0
    b1_1 = buf1_span[off : off + count_b1] if count_b1 > 0 else b""
    off += count_b1
    if count_b2 > 0:
        off = align_up(off, 2)
        b1_2 = buf1_span[off : off + count_b2 * 2]
        off += count_b2 * 2
    else:
        b1_2 = b""
    if count_b4 > 0:
        off = align_up(off, 4)
        b1_4 = buf1_span[off : off + count_b4 * 4]
        off += count_b4 * 4
    else:
        b1_4 = b""
    if count_b8 > 0:
        off = align_up(off, 8)
        b1_8 = buf1_span[off : off + count_b8 * 8]
        off += count_b8 * 8
    elif version < 5:
        off = align_up(off, 8)
        b1_8 = b""
    else:
        b1_8 = b""

    lane1 = _Lane(b1_1, b1_2, b1_4, b1_8)
    count_strings = lane1.i32()
    strings: list[str] = []
    aux_lane = lane1
    blob_sizes_tail = b""

    if version >= 5:
        s_bytes = bytes(lane1.b1[lane1.o1 :])
        p0 = 0
        for _ in range(count_strings):
            nul = s_bytes.find(b"\x00", p0)
            strings.append(s_bytes[p0:nul].decode("utf-8", errors="replace"))
            p0 = nul + 1
        lane1.o1 += p0
    else:
        main_lane = lane1
        s_start = off
        for _ in range(count_strings):
            nul = buf1_span.find(b"\x00", off)
            strings.append(buf1_span[off:nul].decode("utf-8", errors="replace"))
            off = nul + 1
        types_len = (size_uncomp_total - off - 4) if version == 1 else (count_types - off + s_start)
        types_bytes = buf1_span[off : off + types_len]
        off += types_len
        if count_blocks == 0:
            off += 4
        else:
            blob_sizes_tail = buf1_span[off:]
        obj_lengths: list[int] = []

    if version >= 5:
        buf2_span = read_comp_buf(size_comp_buf2, size_uncomp_buf2)
        off2 = cnt_obj_buf2 * 4
        obj_lengths = list(struct.unpack_from(f"<{cnt_obj_buf2}i", buf2_span, 0)) if cnt_obj_buf2 > 0 else []
        b2_1 = buf2_span[off2 : off2 + cnt_b1_buf2] if cnt_b1_buf2 > 0 else b""
        off2 += cnt_b1_buf2
        if cnt_b2_buf2 > 0:
            off2 = align_up(off2, 2)
            b2_2 = buf2_span[off2 : off2 + cnt_b2_buf2 * 2]
            off2 += cnt_b2_buf2 * 2
        else:
            b2_2 = b""
        if cnt_b4_buf2 > 0:
            off2 = align_up(off2, 4)
            b2_4 = buf2_span[off2 : off2 + cnt_b4_buf2 * 4]
            off2 += cnt_b4_buf2 * 4
        else:
            b2_4 = b""
        if cnt_b8_buf2 > 0:
            off2 = align_up(off2, 8)
            b2_8 = buf2_span[off2 : off2 + cnt_b8_buf2 * 8]
            off2 += cnt_b8_buf2 * 8
        else:
            b2_8 = b""
        main_lane = _Lane(b2_1, b2_2, b2_4, b2_8)
        types_bytes = buf2_span[off2 : off2 + count_types]
        off2 += count_types
        if count_blocks == 0:
            off2 += 4
        else:
            blob_sizes_tail = buf2_span[off2:]

    binary_blobs: list[bytes] = []
    if count_blocks > 0:
        blob_lens = list(struct.unpack_from(f"<{count_blocks}i", blob_sizes_tail, 0))
        bs_off = count_blocks * 4 + 4
        comp_sizes_slice = blob_sizes_tail[bs_off:]
        if comp_method == 0:
            for bl in blob_lens:
                binary_blobs.append(buf[pos : pos + bl])
                pos += bl
        elif comp_method == 1:
            cs_pos = 0
            history = b""
            frame_max = comp_frame_sz if comp_frame_sz > 0 else COMPRESSION_FRAME_SIZE
            for bl in blob_lens:
                if bl == 0:
                    binary_blobs.append(b"")
                    continue
                out_parts = bytearray()
                while len(out_parts) < bl:
                    c_blk_len = struct.unpack_from("<H", comp_sizes_slice, cs_pos)[0]
                    cs_pos += 2
                    c_chunk = buf[pos : pos + c_blk_len]
                    pos += c_blk_len
                    want = min(frame_max, bl - len(out_parts))
                    dst = ctypes.create_string_buffer(want)
                    dict_bytes = history[-65536:]
                    dec_n = liblz4.LZ4_decompress_safe_usingDict(
                        c_chunk, dst, c_blk_len, want, dict_bytes, len(dict_bytes)
                    )
                    if dec_n < 1:
                        raise ValueError("Failed chained LZ4 binary blob decode")
                    chunk_dec = dst.raw[:dec_n]
                    out_parts.extend(chunk_dec)
                    history = (history + chunk_dec)[-65536:]
                binary_blobs.append(bytes(out_parts))
        elif comp_method == 2:
            if version >= 5:
                size_comp_blobs = size_comp_total - size_comp_buf1 - size_comp_buf2
                raw_z = buf[pos : pos + size_comp_blobs]
                pos += size_comp_blobs
                all_blobs = _zstd_decompress(raw_z, size_bin_blobs)
                bo = 0
                for bl in blob_lens:
                    binary_blobs.append(all_blobs[bo : bo + bl])
                    bo += bl
            else:
                bo = size_uncomp_buf1
                for bl in blob_lens:
                    binary_blobs.append(buf1_full[bo : bo + bl])
                    bo += bl

    t_pos = 0
    obj_idx = 0
    blob_idx = 0

    def read_type() -> tuple[int, int]:
        nonlocal t_pos
        db = types_bytes[t_pos]
        t_pos += 1
        flag = 0
        if version >= 3:
            if db & 0x80:
                flag = types_bytes[t_pos]
                t_pos += 1
            if db & 0x40:
                t_pos += 1
            db &= 0x3F
        else:
            if db & 0x80:
                flag = types_bytes[t_pos]
                t_pos += 1
            db &= 0x7F
        return db, flag

    def get_str(sid: int) -> str:
        return strings[sid] if 0 <= sid < len(strings) else ""

    def read_packed(etype: int, ln: _Lane, cnt: int) -> list[Any] | None:
        if etype == 2:
            return [x != 0 for x in ln.span("B", 1, cnt)]
        if etype == 22:
            return ln.span("b", 1, cnt)
        if etype == 23:
            return ln.span("B", 1, cnt)
        if etype == 20:
            return ln.span("h", 2, cnt)
        if etype == 21:
            return ln.span("H", 2, cnt)
        if etype == 11:
            return ln.span("i", 4, cnt)
        if etype == 12:
            return ln.span("I", 4, cnt)
        if etype == 19:
            return ln.span("f", 4, cnt)
        if etype == 3:
            return ln.span("q", 8, cnt)
        if etype == 4:
            return ln.span("Q", 8, cnt)
        if etype == 5:
            return ln.span("d", 8, cnt)
        return None

    def read_val(dtype: int, ln: _Lane) -> Any:
        nonlocal obj_idx, blob_idx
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
            return ln.u8() != 0
        if dtype == 22:
            return ln.i8()
        if dtype == 23:
            return ln.u8()
        if dtype == 20:
            return ln.i16()
        if dtype == 21:
            return ln.u16()
        if dtype == 11:
            return ln.i32()
        if dtype == 12:
            return ln.u32()
        if dtype == 19:
            return ln.f32()
        if dtype == 3:
            return ln.i64()
        if dtype == 4:
            return ln.u64()
        if dtype == 5:
            return ln.f64()
        if dtype == 6:
            return get_str(main_lane.i32())
        if dtype == 7:
            if version < 2:
                blen = main_lane.i32()
                raw_b = bytes(main_lane.b1[main_lane.o1 : main_lane.o1 + blen])
                main_lane.o1 += blen
                return raw_b
            b = binary_blobs[blob_idx]
            blob_idx += 1
            return b
        if dtype == 8:
            alen = main_lane.i32()
            arr = []
            for _ in range(alen):
                dt, _ = read_type()
                arr.append(read_val(dt, main_lane))
            return arr
        if dtype in (10, 24, 25):
            alen = main_lane.i32() if dtype == 10 else main_lane.u8()
            sub_t, _ = read_type()
            elem_ln = aux_lane if dtype == 25 else main_lane
            packed = read_packed(sub_t, elem_ln, alen)
            if packed is not None:
                return packed
            return [read_val(sub_t, elem_ln) for _ in range(alen)]
        if dtype == 9:
            if version >= 5:
                olen = obj_lengths[obj_idx]
                obj_idx += 1
            else:
                olen = main_lane.i32()
            obj: dict[str, Any] = {}
            for _ in range(olen):
                dt, _ = read_type()
                kname = get_str(main_lane.i32())
                obj[kname] = read_val(dt, main_lane)
            return obj
        raise ValueError(f"Unknown KV3 node type {dtype}")

    rt, _ = read_type()
    return read_val(rt, main_lane)


def json_safe(obj: Any) -> Any:
    if isinstance(obj, bytes):
        return f"<bytes:{len(obj)}>"
    if isinstance(obj, dict):
        return {str(k): json_safe(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [json_safe(x) for x in obj]
    return obj


# ---------------------------------------------------------------------------
# EntityLump (.vents_c) Decoder
# ---------------------------------------------------------------------------


def decode_entity_lump(vents_raw: bytes) -> dict[str, Any]:
    _, blks = parse_red2_blocks(vents_raw)
    rerl = parse_rerl(blks.get("RERL", b""))
    if "DATA" not in blks:
        return {"name": "", "child_lumps": [], "rerl": rerl, "entities": []}
    data_kv = decode_kv3(blks["DATA"])
    if not isinstance(data_kv, dict):
        return {"name": "", "child_lumps": [], "rerl": rerl, "entities": []}
    known = get_known_keys_table()
    entities: list[dict[str, Any]] = []
    for ekv in data_kv.get("m_entityKeyValues", []):
        props: dict[str, Any] = {}
        if "keyValues3Data" in ekv and isinstance(ekv["keyValues3Data"], dict):
            vals = ekv["keyValues3Data"].get("values")
            if isinstance(vals, dict):
                for k, v in vals.items():
                    known.setdefault(murmur2_token(k), k)
                    props[k.lower()] = json_safe(v)
        elif "m_keyValuesData" in ekv:
            raw_b = ekv["m_keyValuesData"]
            if isinstance(raw_b, list):
                raw_b = bytes(raw_b)
            if len(raw_b) >= 12:
                _, kv_cnt, attr_cnt = struct.unpack_from("<III", raw_b, 0)
                p = 12

                def read_field(key_hash: int, explicit_name: str | None) -> None:
                    nonlocal p
                    ftype = struct.unpack_from("<I", raw_b, p)[0]
                    p += 4
                    if ftype == 0x01:
                        val: Any = round(struct.unpack_from("<f", raw_b, p)[0], 4)
                        p += 4
                    elif ftype == 0x05:
                        val = struct.unpack_from("<i", raw_b, p)[0]
                        p += 4
                    elif ftype == 0x06:
                        val = raw_b[p] != 0
                        p += 1
                    elif ftype == 0x09:
                        val = list(raw_b[p : p + 4])
                        p += 4
                    elif ftype == 0x22:
                        val = round(struct.unpack_from("<d", raw_b, p)[0], 6)
                        p += 8
                    elif ftype == 0x1A:
                        val = struct.unpack_from("<q", raw_b, p)[0]
                        p += 8
                    elif ftype in (0x02, 0x11, 0x1C, 0x1E, 0x35):
                        end = raw_b.find(b"\x00", p)
                        val = raw_b[p:end].decode("utf-8", errors="replace")
                        p = end + 1
                    elif ftype in (0x03, 0x0E, 0x27, 0x2D, 0x2E):
                        x, y, z = struct.unpack_from("<3f", raw_b, p)
                        p += 12
                        val = f"{x:g} {y:g} {z:g}"
                    elif ftype in (0x0D, 0x25, 0x26):
                        val = struct.unpack_from("<I", raw_b, p)[0]
                        p += 4
                    elif ftype == 0x21:
                        val = struct.unpack_from("<Q", raw_b, p)[0]
                        p += 8
                    else:
                        raise ValueError(f"Unknown EntityFieldType 0x{ftype:x}")
                    if explicit_name is None:
                        kname = known.get(key_hash, f"hash_{key_hash:08x}").lower()
                        props[kname] = val
                    else:
                        known.setdefault(murmur2_token(explicit_name), explicit_name)
                        props[f"attr:{explicit_name.lower()}"] = val

                for _ in range(kv_cnt):
                    kh = struct.unpack_from("<I", raw_b, p)[0]
                    p += 4
                    read_field(kh, None)
                for _ in range(attr_cnt):
                    kh = struct.unpack_from("<I", raw_b, p)[0]
                    p += 4
                    end = raw_b.find(b"\x00", p)
                    kname = raw_b[p:end].decode("utf-8", errors="replace")
                    p = end + 1
                    read_field(kh, kname)

        conns = []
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
        if "classname" in props:
            entities.append(props)

    return {
        "name": data_kv.get("m_name", ""),
        "child_lumps": data_kv.get("m_childLumps", []),
        "rerl": rerl,
        "entity_count": len(entities),
        "class_counts": dict(Counter(str(e.get("classname", "")) for e in entities).most_common()),
        "entities": entities,
    }


def format_entity_dump_txt(lump: dict[str, Any]) -> str:
    lines = [
        f"# EntityLump: {lump.get('name') or '(default)'} | Entities: {lump.get('entity_count', 0)}",
        f"# Child Lumps: {', '.join(lump.get('child_lumps', [])) or '(none)'}",
        "",
    ]
    for idx, ent in enumerate(lump.get("entities", [])):
        lines.append(f"===={idx}==== [{ent.get('classname', '')}] {ent.get('targetname', '')}")
        for k, v in ent.items():
            if k in ("_connections", "classname"):
                continue
            lines.append(f"  {k:<28} {v}")
        for conn in ent.get("_connections", []):
            lines.append(
                f"  @{conn['output']} -> {conn['target']}.{conn['input']}"
                f"({conn['param']}) delay={conn['delay']}"
            )
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------------------
# Panorama (.vxml_c, .vcss_c, .vjs_c) Exact Decoders
# ---------------------------------------------------------------------------


def parse_panorama_data_block(
    res_ver: int, data: bytes, is_js: bool = False
) -> tuple[str, list[dict[str, Any]]]:
    if not data:
        return "", []
    if is_js and res_ver >= 4:
        return data.decode("utf-8", errors="replace"), []
    if len(data) < 6:
        return data.decode("utf-8", errors="replace"), []
    _, img_cnt = struct.unpack_from("<IH", data, 0)
    pos = 6
    images: list[dict[str, Any]] = []
    for _ in range(img_cnt):
        nul = data.find(b"\x00", pos)
        if nul < 0:
            break
        name = data[pos:nul].decode("utf-8", errors="replace")
        pos = nul + 1
        if pos + 4 > len(data):
            break
        w, h = struct.unpack_from("<HH", data, pos)
        pos += 4
        icrc = 0
        if res_ver >= 3 and pos + 4 <= len(data):
            icrc = struct.unpack_from("<I", data, pos)[0]
            pos += 4
        images.append({"name": name, "width": w, "height": h, "crc32": icrc})
    return data[pos:].decode("utf-8", errors="replace"), images


def prettify_minified_css(css: str) -> str:
    out: list[str] = []
    indent = 0
    in_str = False
    quote_ch = ""
    at_line_start = True

    def write_indent() -> None:
        nonlocal at_line_start
        if at_line_start and indent > 0:
            out.append("  " * indent)
            at_line_start = False

    for i, ch in enumerate(css):
        if in_str:
            out.append(ch)
            if ch == quote_ch and (i == 0 or css[i - 1] != "\\"):
                in_str = False
            continue
        if ch in ('"', "'") and (i == 0 or css[i - 1] != "\\"):
            write_indent()
            in_str = True
            quote_ch = ch
            out.append(ch)
        elif ch == "{":
            write_indent()
            out.append(" {\n")
            indent += 1
            at_line_start = True
        elif ch == "}":
            indent = max(0, indent - 1)
            if not at_line_start:
                out.append("\n")
                at_line_start = True
            write_indent()
            out.append("}\n\n")
            at_line_start = True
        elif ch == ";":
            write_indent()
            out.append(";\n")
            at_line_start = True
        elif ch in ("\r", "\n"):
            continue
        elif ch in (" ", "\t") and at_line_start:
            continue
        else:
            write_indent()
            out.append(ch)
    return "".join(out)


def decode_panorama_xml(vxml_raw: bytes) -> tuple[str, list[dict[str, Any]]]:
    res_ver, blks = parse_red2_blocks(vxml_raw)
    data_txt, images = parse_panorama_data_block(res_ver, blks.get("DATA", b""), is_js=False)
    if "LaCo" not in blks:
        return data_txt, images
    kv = decode_kv3(blks["LaCo"])
    ast_root = (
        kv.get("m_AST", {}).get("m_pRoot")
        if isinstance(kv, dict) and isinstance(kv.get("m_AST"), dict)
        else None
    )
    if not isinstance(ast_root, dict):
        return data_txt, images

    lines = ["<!-- Reconstructed from Source 2 Panorama LaCo BinaryKV3 AST -->"]

    def sub_nodes(n: dict[str, Any]) -> list[dict[str, Any]]:
        if "vecChildren" in n and isinstance(n["vecChildren"], list):
            return [x for x in n["vecChildren"] if isinstance(x, dict)]
        if "child" in n and isinstance(n["child"], dict):
            return [n["child"]]
        return []

    def fmt_attr_val(av: dict[str, Any]) -> str:
        val = str(av.get("name", ""))
        et = av.get("eType", "")
        if et == "REFERENCE_COMPILED":
            return f'"s2r://{val}"'
        if et == "REFERENCE_PASSTHROUGH":
            return f'"file://{val}"'
        return f'"{html.escape(val, quote=True)}"'

    def emit(node: dict[str, Any], indent: int = 0) -> None:
        pad = "  " * indent
        et = node.get("eType", "")
        if et == "INCLUDE":
            ref = node.get("child", {})
            lines.append(f"{pad}<include src={fmt_attr_val(ref)} />")
            return
        if et == "SCRIPT_BODY":
            lines.append(f"{pad}<script><![CDATA[{node.get('name', '')}]]></script>")
            return
        if et == "SNIPPET":
            sname = str(node.get("name", ""))
            lines.append(f'{pad}<snippet name="{html.escape(sname, quote=True)}">')
            for ch in sub_nodes(node):
                if ch.get("eType") != "PANEL_ATTRIBUTE":
                    emit(ch, indent + 1)
            lines.append(f"{pad}</snippet>")
            return
        tag_map = {
            "ROOT": "root",
            "STYLES": "styles",
            "SCRIPTS": "scripts",
            "SNIPPETS": "snippets",
        }
        tag = tag_map.get(et, str(node.get("name", et or "Panel")))
        subs = sub_nodes(node)
        attrs = [x for x in subs if x.get("eType") == "PANEL_ATTRIBUTE"]
        kids = [x for x in subs if x.get("eType") != "PANEL_ATTRIBUTE"]
        attr_str = "".join(
            f" {a.get('name', '')}={fmt_attr_val(a.get('child', {}))}" for a in attrs
        )
        if not kids:
            lines.append(f"{pad}<{tag}{attr_str} />")
        else:
            lines.append(f"{pad}<{tag}{attr_str}>")
            for k in kids:
                emit(k, indent + 1)
            lines.append(f"{pad}</{tag}>")

    emit(ast_root, 0)
    return "\n".join(lines) + "\n", images


def decode_panorama_css(vcss_raw: bytes) -> tuple[str, list[dict[str, Any]]]:
    res_ver, blks = parse_red2_blocks(vcss_raw)
    css_txt, images = parse_panorama_data_block(res_ver, blks.get("DATA", b""), is_js=False)
    if "SrMa" in blks or (len(css_txt) > 160 and css_txt.count("\n") < 3):
        css_txt = "/* Prettified from compiled Source 2 .vcss_c */\n\n" + prettify_minified_css(css_txt)
    return css_txt, images


def decode_panorama_js(vjs_raw: bytes) -> tuple[str, list[dict[str, Any]]]:
    res_ver, blks = parse_red2_blocks(vjs_raw)
    return parse_panorama_data_block(res_ver, blks.get("DATA", b""), is_js=True)


# ---------------------------------------------------------------------------
# Lean Filtering Rules (Honoring User Pruning Directive)
# ---------------------------------------------------------------------------

BINARY_BLOAT_EXTS = {
    ".vtex_c",
    ".vmdl_c",
    ".vsnd_c",
    ".vpcf_c",
    ".vmat_c",
    ".vmesh_c",
    ".vanim_c",
    ".vagrp_c",
    ".vsnap_c",
    ".vpk",
    ".vxml_c",
    ".vcss_c",
    ".vjs_c",
    ".vsndevts_c",
    ".png",
    ".jpg",
    ".dat",
    ".ini",
    ".vrman",
}

KEEP_RESOURCE_FILES = {
    "resource/addon_english.txt",
    "resource/addon_schinese.txt",
    "resource/custom_game_whitelist.txt",
}


def should_extract_lean_root(rel_path: str, ext: str) -> bool:
    if ext in BINARY_BLOAT_EXTS:
        return False
    if rel_path.startswith("resource/"):
        if rel_path in KEEP_RESOURCE_FILES or rel_path.startswith("resource/overviews/"):
            return True
        return False
    # Skip 1.77 MB DAC portraits.txt camera dump unless full binaries requested
    if rel_path == "scripts/npc/portraits.txt":
        return False
    return True


def decode_nested_map_vpk(
    npak: Any,
    map_rel_no_ext: str,
    decoded_maps_dir: Path,
    write_full_json: bool = False,
) -> dict[str, Any]:
    entries = sorted(npak)
    total_bytes = 0
    for ep in entries:
        meta = npak.get_file_meta(ep)
        total_bytes += meta["file_length"] + len(meta["preload"])

    out_dir = decoded_maps_dir / map_rel_no_ext
    out_dir.mkdir(parents=True, exist_ok=True)

    lumps_summary: list[dict[str, Any]] = []
    lightinfo_entities: list[dict[str, Any]] = []
    world_refs: dict[str, list[str]] = {}

    for ep in entries:
        if ep.endswith(".vents_c"):
            raw = npak.get_file(ep).read()
            lump = decode_entity_lump(raw)
            stem = Path(ep).name[: -len(".vents_c")]
            # Always write compact human-readable & grep-friendly .ents.txt;
            # write full .ents.json only for hub/featured maps so 164 maps don't duplicate 70 MB of JSON!
            (out_dir / f"{stem}.ents.txt").write_text(format_entity_dump_txt(lump), encoding="utf-8")
            if write_full_json:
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
                if ent.get("classname") in ("ent_dota_lightinfo", "env_global_light"):
                    lightinfo_entities.append({"lump": ep, **ent})
        elif ep == "maps/" + map_rel_no_ext.split("/")[-1] + "/world.vwrld_c" or ep.endswith("world.vwrld_c"):
            raw = npak.get_file(ep).read()
            _, blks = parse_red2_blocks(raw)
            refs = parse_rerl(blks.get("RERL", b""))
            if refs:
                world_refs[ep] = refs

    if world_refs:
        (out_dir / "world_refs.json").write_text(
            json.dumps(world_refs, indent=2, ensure_ascii=False), encoding="utf-8"
        )

    return {
        "map_vpk": f"{map_rel_no_ext}.vpk",
        "entry_count": len(entries),
        "total_bytes": total_bytes,
        "lumps": lumps_summary,
        "lightinfo_entities": lightinfo_entities,
        "world_ref_counts": {k: len(v) for k, v in world_refs.items()},
    }


def process_workshop_addon(
    addon_id: str,
    title: str,
    vpk_path: Path,
    out_dir: Path,
    full_binaries: bool,
    json_featured_maps: set[str],
    decode_map_predicate: Any,
) -> dict[str, Any]:
    t0 = time.time()
    print(f"\n=== Unpacking {addon_id} ({title}) -> {out_dir} (lean={not full_binaries}) ===")
    pak = vpk.open(str(vpk_path))

    # Clean generated subdirs while preserving hand-authored INDEX.md
    for sub in ("root", "decoded", "maps_unpacked", "vpk_file_manifest.json"):
        target = out_dir / sub
        if target.is_dir():
            shutil.rmtree(target)
        elif target.is_file():
            target.unlink()

    root_dir = out_dir / "root"
    decoded_dir = out_dir / "decoded"
    pano_out_dir = decoded_dir / "panorama"
    snd_out_dir = decoded_dir / "soundevents"
    maps_decoded_dir = decoded_dir / "maps"

    for d in (out_dir, root_dir, decoded_dir, pano_out_dir, snd_out_dir, maps_decoded_dir):
        d.mkdir(parents=True, exist_ok=True)

    kept_manifest_entries: list[dict[str, Any]] = []
    ext_counts: Counter[str] = Counter()
    ext_bytes: Counter[str] = Counter()
    dir_counts: Counter[str] = Counter()
    dir_bytes: Counter[str] = Counter()
    made_dirs: set[Path] = set()

    extracted_files = 0
    extracted_bytes = 0
    skipped_encrypted_lua: dict[str, list[dict[str, Any]]] = defaultdict(list)
    pano_counts = {"vxml_c": 0, "vcss_c": 0, "vjs_c": 0}
    pano_images_map: dict[str, list[dict[str, Any]]] = {}
    snd_count = 0
    nested_vpks: list[str] = []
    total_vpk_entries = 0

    for rel_path in sorted(pak):
        total_vpk_entries += 1
        meta = pak.get_file_meta(rel_path)
        sz = int(meta["file_length"] + len(meta["preload"]))
        top_dir = rel_path.split("/")[0] if "/" in rel_path else "(root)"
        fname = rel_path.rsplit("/", 1)[-1]
        ext = ("." + fname.rsplit(".", 1)[1].lower()) if "." in fname else "(none)"

        ext_counts[ext] += 1
        ext_bytes[ext] += sz
        dir_counts[top_dir] += 1
        dir_bytes[top_dir] += sz

        if rel_path.endswith(".vpk"):
            nested_vpks.append(rel_path)

        want_extract = full_binaries or should_extract_lean_root(rel_path, ext)
        need_decode_pano = ext in (".vxml_c", ".vcss_c", ".vjs_c")
        need_decode_snd = ext == ".vsndevts_c"

        raw_bytes: bytes | None = None
        if want_extract or need_decode_pano or need_decode_snd:
            raw_bytes = pak.get_file(rel_path).read()

        # In lean mode, catalog 1-line hex `decryptModule("...")` wrappers instead of dumping 58 MB of hex noise
        if want_extract and not full_binaries and ext == ".lua" and raw_bytes is not None:
            head_str = raw_bytes[:180].decode("utf-8", errors="ignore")
            if "decryptModule(" in head_str or rel_path == "scripts/vscripts/encrypt.lua":
                group_key = "/".join(rel_path.split("/")[:4])
                skipped_encrypted_lua[group_key].append({"path": rel_path, "bytes": sz})
                want_extract = False

        if want_extract and raw_bytes is not None:
            dst = root_dir / rel_path
            if dst.parent not in made_dirs:
                dst.parent.mkdir(parents=True, exist_ok=True)
                made_dirs.add(dst.parent)
            dst.write_bytes(raw_bytes)
            extracted_files += 1
            extracted_bytes += len(raw_bytes)
            kept_manifest_entries.append({"path": rel_path, "size": sz})

        if need_decode_pano and raw_bytes is not None:
            sub_rel = rel_path[len("panorama/") :] if rel_path.startswith("panorama/") else rel_path
            if ext == ".vxml_c":
                txt, imgs = decode_panorama_xml(raw_bytes)
                out_p = pano_out_dir / (sub_rel[: -len(".vxml_c")] + ".xml")
                pano_counts["vxml_c"] += 1
            elif ext == ".vcss_c":
                txt, imgs = decode_panorama_css(raw_bytes)
                out_p = pano_out_dir / (sub_rel[: -len(".vcss_c")] + ".css")
                pano_counts["vcss_c"] += 1
            else:
                txt, imgs = decode_panorama_js(raw_bytes)
                out_p = pano_out_dir / (sub_rel[: -len(".vjs_c")] + ".js")
                pano_counts["vjs_c"] += 1
            if out_p.parent not in made_dirs:
                out_p.parent.mkdir(parents=True, exist_ok=True)
                made_dirs.add(out_p.parent)
            out_p.write_text(txt, encoding="utf-8")
            if imgs:
                pano_images_map[rel_path] = imgs

        if need_decode_snd and raw_bytes is not None:
            _, blks = parse_red2_blocks(raw_bytes)
            if "DATA" in blks:
                kv = json_safe(decode_kv3(blks["DATA"]))
                sub_rel = rel_path[len("soundevents/") :] if rel_path.startswith("soundevents/") else rel_path
                out_p = snd_out_dir / (sub_rel[: -len(".vsndevts_c")] + ".json")
                out_p.parent.mkdir(parents=True, exist_ok=True)
                out_p.write_text(json.dumps(kv, indent=2, ensure_ascii=False), encoding="utf-8")
                snd_count += 1

    (decoded_dir / "panorama_image_refs.json").write_text(
        json.dumps(pano_images_map, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    if skipped_encrypted_lua:
        enc_total = sum(len(v) for v in skipped_encrypted_lua.values())
        (decoded_dir / "vscripts_encrypted_module_catalog.json").write_text(
            json.dumps(
                {
                    "note": "Catalog of 1-line decryptModule('<hex>') wrapper scripts omitted from root/ to keep rg fast and hex-noise-free.",
                    "total_encrypted_lua_files": enc_total,
                    "by_directory": dict(sorted(skipped_encrypted_lua.items())),
                },
                indent=2,
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )

    manifest_summary = {
        "workshop_id": addon_id,
        "title": title,
        "source_vpk": str(vpk_path),
        "source_vpk_size_bytes": vpk_path.stat().st_size,
        "total_vpk_entries": total_vpk_entries,
        "total_uncompressed_bytes": sum(ext_bytes.values()),
        "lean_mode": not full_binaries,
        "extracted_files_in_root": extracted_files,
        "extracted_bytes_in_root": extracted_bytes,
        "by_top_dir": {
            k: {"count": dir_counts[k], "bytes": dir_bytes[k]}
            for k, _ in dir_bytes.most_common()
        },
        "by_extension": {
            k: {"count": ext_counts[k], "bytes": ext_bytes[k]}
            for k, _ in ext_counts.most_common()
        },
        "extracted_root_entries": kept_manifest_entries,
    }
    (out_dir / "vpk_file_manifest.json").write_text(
        json.dumps(manifest_summary, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    nested_summaries: list[dict[str, Any]] = []
    lightinfo_table: list[dict[str, Any]] = []
    decoded_map_count = 0

    for mvpk in nested_vpks:
        map_no_ext = mvpk[len("maps/") : -len(".vpk")] if mvpk.startswith("maps/") else mvpk[: -len(".vpk")]
        want_decode = mvpk in json_featured_maps or decode_map_predicate(mvpk)
        if want_decode:
            fd, tmp_name = tempfile.mkstemp(suffix=".vpk")
            os.close(fd)
            tmp_p = Path(tmp_name)
            try:
                tmp_p.write_bytes(pak.get_file(mvpk).read())
                npak = vpk.open(str(tmp_p))
                msum = decode_nested_map_vpk(
                    npak,
                    map_no_ext,
                    maps_decoded_dir,
                    write_full_json=(mvpk in json_featured_maps),
                )
                nested_summaries.append(msum)
                decoded_map_count += 1
                if mvpk.startswith("maps/lightinfo/"):
                    lightinfo_table.append(msum)
            finally:
                if tmp_p.exists():
                    tmp_p.unlink()
        else:
            meta = pak.get_file_meta(mvpk)
            nested_summaries.append(
                {
                    "map_vpk": f"{map_no_ext}.vpk",
                    "vpk_size_bytes": int(meta["file_length"] + len(meta["preload"])),
                    "decoded_entities": False,
                }
            )

    (maps_decoded_dir / "all_nested_maps_summary.json").write_text(
        json.dumps(nested_summaries, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    if lightinfo_table:
        (maps_decoded_dir / "lightinfo_all_30_spheres.json").write_text(
            json.dumps(lightinfo_table, indent=2, ensure_ascii=False), encoding="utf-8"
        )

    elapsed = round(time.time() - t0, 2)
    run_summary = {
        "workshop_id": addon_id,
        "title": title,
        "lean_mode": not full_binaries,
        "elapsed_seconds": elapsed,
        "total_vpk_entries": total_vpk_entries,
        "extracted_files_in_root": extracted_files,
        "extracted_mib": round(extracted_bytes / 1048576, 2),
        "panorama_decoded": pano_counts,
        "soundevents_decoded": snd_count,
        "nested_map_vpks_total": len(nested_vpks),
        "nested_map_vpks_decoded": decoded_map_count,
    }
    (decoded_dir / "unpack_summary.json").write_text(
        json.dumps(run_summary, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    print(f"  Completed {addon_id} in {elapsed}s -> {json.dumps(run_summary)}")
    return run_summary


def main() -> None:
    parser = argparse.ArgumentParser(description="Lean unpack & decode for DAC (1613886175) and Aghs3 (2483181385).")
    parser.add_argument("--target", choices=["all", "dac", "aghs3"], default="all")
    parser.add_argument("--dac-vpk", type=Path, default=DEFAULT_DAC_VPK)
    parser.add_argument("--aghs3-vpk", type=Path, default=DEFAULT_AGHS3_VPK)
    parser.add_argument("--out-root", type=Path, default=DEFAULT_UNPACKED_ROOT)
    parser.add_argument(
        "--full-binaries",
        action="store_true",
        help="Extract heavy binary assets (.vtex_c/.vmdl_c/.vsnd_c/.vpcf_c) in addition to code, KVs, Panorama, and map entities.",
    )
    args = parser.parse_args()
    args.out_root.mkdir(parents=True, exist_ok=True)

    if args.target in ("all", "dac"):
        dac_featured = {
            "maps/casual_1x8_ob.vpk",
            "maps/chessboard/base.vpk",
            "maps/chessboard/chessboard01.vpk",
            "maps/chessboard/chessboard19.vpk",
            "maps/tile.vpk",
        }

        def dac_decode_pred(mvpk: str) -> bool:
            if mvpk.count("/") == 1:
                return True
            if mvpk.startswith(("maps/chessboard/", "maps/prefabs/")):
                return True
            return mvpk in ("maps/chess/chess_axe.vpk", "maps/ui/plus_button.vpk")

        process_workshop_addon(
            addon_id="1613886175",
            title="Official Dota Auto Chess",
            vpk_path=args.dac_vpk,
            out_dir=args.out_root / "1613886175_dota_auto_chess",
            full_binaries=args.full_binaries,
            json_featured_maps=dac_featured,
            decode_map_predicate=dac_decode_pred,
        )

    if args.target in ("all", "aghs3"):
        aghs3_featured = {
            "maps/aghanim3.vpk",
            "maps/ex.vpk",
            "maps/map_encounters/act_1/a1_2_sacred_grounds.vpk",
            "maps/map_encounters/act_2/a2_3_stonehall_citadel.vpk",
            "maps/map_encounters/act_3/a3_1_hidden_colosseum.vpk",
            "maps/map_encounters/act_3/a3_2_frigid_pinnacle.vpk",
            "maps/map_encounters/boss/dooms_soulforge.vpk",
            "maps/map_encounters/boss/oracle_sanctum.vpk",
            "maps/map_encounters/boss/a4_boss_rubick.vpk",
            "maps/map_encounters/bonus/bonus_level_meepo.vpk",
            "maps/map_encounters/bonus/bonus_level_pudge.vpk",
            "maps/map_encounters/bonus/bonus_level_sniper.vpk",
        }

        def aghs3_decode_pred(mvpk: str) -> bool:
            if mvpk.count("/") == 1:
                return True
            if mvpk.startswith(
                (
                    "maps/lightinfo/",
                    "maps/map_encounters/",
                    "maps/aghs2_encounters/",
                    "maps/prefabs/",
                    "maps/functional/",
                )
            ):
                return True
            return mvpk in (
                "maps/scenes/encounter_image/encounter_unknow.vpk",
                "maps/scenes/ui/encounter_bonus_chest1.vpk",
            )

        process_workshop_addon(
            addon_id="2483181385",
            title="Aghanim's Labyrinth III",
            vpk_path=args.aghs3_vpk,
            out_dir=args.out_root / "2483181385_aghanims_labyrinth3",
            full_binaries=args.full_binaries,
            json_featured_maps=aghs3_featured,
            decode_map_predicate=aghs3_decode_pred,
        )


if __name__ == "__main__":
    main()
