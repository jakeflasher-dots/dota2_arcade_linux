"""Pure-Python Valve VPK (v1 / v2) archive reader (`0` external dependencies).

Supports:
- Multi-archive directory VPKs (`pak01_dir.vpk` -> sibling `pak01_%03d.vpk` when `archive_index != 0x7FFF`)
- Single-file / inline VPKs (`archive_index == 0x7FFF`, e.g. compiled Source 2 map `.vpk` files)
- Preload bytes concatenated seamlessly before archive payload bytes
- Drop-in API compatibility with `valve_vpk.open(...)`:
  `path in pak`, `iter(pak)`, `len(pak)`, `pak[path].read()`, and `pak.get_file(path).read()`.
"""
from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
import re
import struct
from typing import Iterator

VPK_SIGNATURE = 0x55AA1234
VPK_INLINE_ARCHIVE_INDEX = 0x7FFF
VPK_ENTRY_TERMINATOR = 0xFFFF
_ENTRY_STRUCT = struct.Struct("<IHHIIH")
_DIR_SUFFIX_RE = re.compile(r"dir\.vpk$", re.IGNORECASE)


def _norm_rel_path(path: str) -> str:
    return path.replace("\\", "/").lstrip("/")


@dataclass(frozen=True, slots=True)
class VpkEntry:
    path: str
    crc32: int
    preload: bytes
    archive_index: int
    archive_offset: int
    file_length: int

    @property
    def total_length(self) -> int:
        return len(self.preload) + self.file_length


class VpkFile:
    """File-like reader for a single entry inside a VPK archive."""

    def __init__(self, archive: VpkArchive, entry: VpkEntry) -> None:
        self._archive = archive
        self._entry = entry
        self.filepath = entry.path
        self.crc32 = entry.crc32
        self.preload = entry.preload
        self.preload_length = len(entry.preload)
        self.archive_index = entry.archive_index
        self.archive_offset = entry.archive_offset
        self.file_length = entry.file_length
        self.length = entry.total_length
        self._offset = 0

    def __enter__(self) -> VpkFile:
        return self

    def __exit__(self, exc_type, exc_val, exc_tb) -> None:
        self.close()

    def close(self) -> None:
        pass

    def tell(self) -> int:
        return self._offset

    def seek(self, offset: int, whence: int = os.SEEK_SET) -> int:
        if whence == os.SEEK_SET:
            target = offset
        elif whence == os.SEEK_CUR:
            target = self._offset + offset
        elif whence == os.SEEK_END:
            target = self.length + offset
        else:
            raise ValueError(f"Invalid whence: {whence}")
        if target < 0:
            raise OSError("Cannot seek before start of VPK entry")
        self._offset = min(target, self.length)
        return self._offset

    def read(self, size: int = -1) -> bytes:
        if size == 0 or self._offset >= self.length:
            return b""

        remaining = self.length - self._offset
        want = remaining if size < 0 else min(size, remaining)
        if want <= 0:
            return b""

        chunks: list[bytes] = []
        if self._offset < self.preload_length:
            pre_take = min(want, self.preload_length - self._offset)
            chunks.append(self.preload[self._offset : self._offset + pre_take])
            self._offset += pre_take
            want -= pre_take

        if want > 0 and self.file_length > 0:
            body_off = self._offset - self.preload_length
            body_take = min(want, self.file_length - body_off)
            if body_take > 0:
                archive_path = self._archive.resolve_archive_path(self.archive_index)
                with archive_path.open("rb") as af:
                    af.seek(self.archive_offset + body_off)
                    data = af.read(body_take)
                chunks.append(data)
                self._offset += len(data)

        return chunks[0] if len(chunks) == 1 else b"".join(chunks)


class VpkArchive:
    """Read-only index and extractor for Valve VPK v1/v2 directory or inline archives."""

    def __init__(self, path: str | os.PathLike[str], *, path_enc: str = "utf-8") -> None:
        self.vpk_path = Path(path)
        self.path_enc = path_enc
        self.signature = 0
        self.version = 0
        self.tree_length = 0
        self.header_length = 0
        self.embed_chunk_length = 0
        self.chunk_hashes_length = 0
        self.self_hashes_length = 0
        self.signature_length = 0
        self._entries: dict[str, VpkEntry] = {}
        self._lower_index: dict[str, str] = {}
        self._archive_paths: dict[int, Path] = {}
        self._load()

    def _load(self) -> None:
        with self.vpk_path.open("rb") as f:
            hdr = f.read(12)
            if len(hdr) < 12:
                raise ValueError(f"Truncated VPK header: {self.vpk_path}")
            self.signature, self.version, self.tree_length = struct.unpack("<3I", hdr)
            if self.signature != VPK_SIGNATURE:
                raise ValueError(f"Invalid VPK magic 0x{self.signature:08x} in {self.vpk_path}")
            if self.version == 1:
                self.header_length = 12
            elif self.version == 2:
                ext_hdr = f.read(16)
                if len(ext_hdr) < 16:
                    raise ValueError(f"Truncated VPK v2 header: {self.vpk_path}")
                (
                    self.embed_chunk_length,
                    self.chunk_hashes_length,
                    self.self_hashes_length,
                    self.signature_length,
                ) = struct.unpack("<4I", ext_hdr)
                self.header_length = 28
            else:
                raise ValueError(f"Unsupported VPK version {self.version} in {self.vpk_path}")

            tree_buf = f.read(self.tree_length)
            if len(tree_buf) < self.tree_length:
                raise ValueError(f"Truncated VPK directory tree in {self.vpk_path}")

        inline_base = self.header_length + self.tree_length
        pos = 0
        end = len(tree_buf)
        enc = self.path_enc
        unpack_entry = _ENTRY_STRUCT.unpack_from
        entries = self._entries
        lower_idx = self._lower_index

        while pos < end:
            nul = tree_buf.find(b"\x00", pos)
            if nul < 0:
                raise ValueError(f"Unterminated extension string in VPK tree: {self.vpk_path}")
            ext = tree_buf[pos:nul].decode(enc, "replace")
            pos = nul + 1
            if not ext:
                break
            ext_suffix = "" if ext == " " else f".{ext}"

            while pos < end:
                nul = tree_buf.find(b"\x00", pos)
                if nul < 0:
                    raise ValueError(f"Unterminated directory string in VPK tree: {self.vpk_path}")
                dir_raw = tree_buf[pos:nul].decode(enc, "replace")
                pos = nul + 1
                if not dir_raw:
                    break
                if dir_raw == " ":
                    dir_prefix = ""
                else:
                    dir_prefix = dir_raw.replace("\\", "/").strip("/") + "/"

                while pos < end:
                    nul = tree_buf.find(b"\x00", pos)
                    if nul < 0:
                        raise ValueError(f"Unterminated filename string in VPK tree: {self.vpk_path}")
                    name = tree_buf[pos:nul].decode(enc, "replace")
                    pos = nul + 1
                    if not name:
                        break

                    if pos + 18 > end:
                        raise ValueError(f"Truncated VPK entry metadata in {self.vpk_path}")
                    crc32, preload_len, archive_idx, archive_off, file_len, terminator = unpack_entry(tree_buf, pos)
                    pos += 18
                    if terminator != VPK_ENTRY_TERMINATOR:
                        raise ValueError(
                            f"Invalid VPK entry terminator 0x{terminator:04x} for {dir_prefix}{name}{ext_suffix}"
                        )

                    if preload_len > 0:
                        if pos + preload_len > end:
                            raise ValueError(f"Truncated VPK preload payload in {self.vpk_path}")
                        preload = tree_buf[pos : pos + preload_len]
                        pos += preload_len
                    else:
                        preload = b""

                    real_off = inline_base + archive_off if archive_idx == VPK_INLINE_ARCHIVE_INDEX else archive_off
                    rel_path = f"{dir_prefix}{name}{ext_suffix}"
                    entries[rel_path] = VpkEntry(
                        path=rel_path,
                        crc32=crc32,
                        preload=preload,
                        archive_index=archive_idx,
                        archive_offset=real_off,
                        file_length=file_len,
                    )
                    lower_idx[rel_path.lower()] = rel_path

    def resolve_archive_path(self, archive_index: int) -> Path:
        if archive_index == VPK_INLINE_ARCHIVE_INDEX:
            return self.vpk_path
        cached = self._archive_paths.get(archive_index)
        if cached is not None:
            return cached

        name = self.vpk_path.name
        parent = self.vpk_path.parent
        candidates: list[Path] = []
        if _DIR_SUFFIX_RE.search(name):
            candidates.append(parent / _DIR_SUFFIX_RE.sub(f"{archive_index:03d}.vpk", name))
            if "english" in name.lower():
                stripped = re.sub(r"_?english", "", name, flags=re.IGNORECASE)
                candidates.append(parent / _DIR_SUFFIX_RE.sub(f"{archive_index:03d}.vpk", stripped))
        else:
            candidates.append(parent / f"{self.vpk_path.stem}_{archive_index:03d}.vpk")

        chosen = candidates[0]
        for cand in candidates:
            if cand.is_file():
                chosen = cand
                break
        self._archive_paths[archive_index] = chosen
        return chosen

    def _lookup_key(self, rel_path: str) -> str | None:
        norm = _norm_rel_path(rel_path)
        if norm in self._entries:
            return norm
        return self._lower_index.get(norm.lower())

    def __contains__(self, rel_path: object) -> bool:
        if not isinstance(rel_path, str):
            return False
        return self._lookup_key(rel_path) is not None

    def __iter__(self) -> Iterator[str]:
        return iter(self._entries)

    def __len__(self) -> int:
        return len(self._entries)

    def get_file(self, rel_path: str) -> VpkFile:
        key = self._lookup_key(rel_path)
        if key is None:
            raise KeyError(f"Path not found in VPK ({self.vpk_path.name}): {rel_path}")
        return VpkFile(self, self._entries[key])

    def __getitem__(self, rel_path: str) -> VpkFile:
        return self.get_file(rel_path)

    def __enter__(self) -> VpkArchive:
        return self

    def __exit__(self, exc_type, exc_val, exc_tb) -> None:
        self.close()

    def close(self) -> None:
        pass


def open_vpk(path: str | os.PathLike[str], *, path_enc: str = "utf-8") -> VpkArchive:
    """Open a Valve VPK v1/v2 archive (`pak01_dir.vpk` or inline `.vpk`)."""
    return VpkArchive(path, path_enc=path_enc)
