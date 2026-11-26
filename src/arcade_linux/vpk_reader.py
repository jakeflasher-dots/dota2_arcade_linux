"""Pure-Python Valve VPK (v1 / v2) archive reader and Btrfs reflink patch builder (`0` external dependencies).

Supports:
- Multi-archive directory VPKs (`pak01_dir.vpk` -> sibling `pak01_%03d.vpk` or `<stem>_%03d.vpk` when `archive_index != 0x7FFF`)
- Single-file / inline VPKs (`archive_index == 0x7FFF`, e.g. Workshop `.vpk` and compiled Source 2 map `.vpk` files)
- Preload bytes concatenated seamlessly before archive payload bytes, with optional whole-entry CRC32 verification (`VpkArchive.read`)
- Raw directory `tree_hash` (SHA-256) for schema & Workshop build cache validation
- Patched single-file VPK v2 creation (`write_patched` & 4 KiB-aligned Btrfs `FICLONERANGE` zero-copy `write_patched_aligned`),
  adapted in part from Aghs Launcher (`Copyright (c) 2026 Aghs Launcher contributors`, MIT License — see `THIRD_PARTY_NOTICES.md`)
- Drop-in API compatibility with `valve_vpk` (`vpk.open(...)`, `pak.read_index()`, `pak.tree`, `pak.get_file_meta(path)`,
  `path in pak`, `iter(pak)`, `len(pak)`, `pak[path].read()`, and `pak.get_file(path).read()`).

SPDX-License-Identifier: MIT
"""
from __future__ import annotations

from dataclasses import dataclass
import fcntl
import hashlib
import os
from pathlib import Path
import re
import struct
from typing import Any, Iterator
import zlib

VPK_SIGNATURE = 0x55AA1234
VPK_INLINE_ARCHIVE_INDEX = 0x7FFF
VPK_ENTRY_TERMINATOR = 0xFFFF
MAX_DIRECTORY_BYTES = 128 * 1024 * 1024
FICLONERANGE = 0x4020940D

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
    section_offset: int = 0

    @property
    def length(self) -> int:
        return self.file_length

    @property
    def total_length(self) -> int:
        return len(self.preload) + self.file_length

    @classmethod
    def inline(
        cls,
        path: str,
        content: bytes,
        section_offset: int,
        preload: bytes = b"",
    ) -> VpkEntry:
        return cls(
            path=path,
            crc32=zlib.crc32(preload + content) & 0xFFFFFFFF,
            preload=preload,
            archive_index=VPK_INLINE_ARCHIVE_INDEX,
            archive_offset=0,
            file_length=len(content),
            section_offset=section_offset,
        )


def build_vpk_directory(entries: dict[str, VpkEntry]) -> bytes:
    """Serialize `entries` into a sorted VPK directory tree using `entry.section_offset`."""
    groups: dict[str, dict[str, dict[str, VpkEntry]]] = {}
    for path, entry in entries.items():
        if any(part in ("", ".", "..") for part in path.split("/")) or "\\" in path:
            raise ValueError(f"Invalid VPK entry path: {path!r}")
        if entry.archive_index != VPK_INLINE_ARCHIVE_INDEX:
            raise ValueError("Split VPK archives are not supported for single-file VPK patching")
        folder, _, filename = path.rpartition("/")
        name, dot, extension = filename.rpartition(".")
        if not dot:
            name, extension = filename, " "
        groups.setdefault(extension, {}).setdefault(folder or " ", {})[name] = entry

    output = bytearray()
    for extension, folders in sorted(groups.items()):
        output.extend(extension.encode("utf-8") + b"\x00")
        for folder, files in sorted(folders.items()):
            output.extend(folder.encode("utf-8") + b"\x00")
            for name, entry in sorted(files.items()):
                output.extend(name.encode("utf-8") + b"\x00")
                output.extend(
                    _ENTRY_STRUCT.pack(
                        entry.crc32 & 0xFFFFFFFF,
                        len(entry.preload),
                        entry.archive_index,
                        entry.section_offset,
                        entry.file_length,
                        VPK_ENTRY_TERMINATOR,
                    )
                )
                output.extend(entry.preload)
            output.extend(b"\x00")
        output.extend(b"\x00")
    output.extend(b"\x00")
    return bytes(output)


directory = build_vpk_directory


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
    """Index, extractor, and single-file patch builder for Valve VPK v1/v2 archives."""

    def __init__(self, path: str | os.PathLike[str], *, path_enc: str = "utf-8") -> None:
        self.vpk_path = Path(path)
        self.path = self.vpk_path
        self.path_enc = path_enc
        self.stat = self.vpk_path.stat()
        self.signature = 0
        self.version = 0
        self.tree_length = 0
        self.header_length = 0
        self.embed_chunk_length = 0
        self.chunk_hashes_length = 0
        self.self_hashes_length = 0
        self.signature_length = 0
        self.data_offset = 0
        self.data_size = 0
        self.tree_hash = ""
        self._entries: dict[str, VpkEntry] = {}
        self._lower_index: dict[str, str] = {}
        self._archive_paths: dict[int, Path] = {}
        self._compat_tree: dict[str, tuple[bytes, int, int, int, int, int]] | None = None
        self._load()

    def _load(self) -> None:
        with self.vpk_path.open("rb") as f:
            hdr = f.read(12)
            if len(hdr) < 12:
                raise ValueError(f"Truncated VPK header: {self.vpk_path}")
            self.signature, self.version, self.tree_length = struct.unpack("<3I", hdr)
            if self.signature != VPK_SIGNATURE:
                raise ValueError(f"Invalid VPK magic 0x{self.signature:08x} in {self.vpk_path}")
            if self.tree_length > MAX_DIRECTORY_BYTES:
                raise ValueError(f"VPK directory size {self.tree_length} exceeds limit in {self.vpk_path}")
            if self.version == 1:
                self.header_length = 12
                self.data_offset = 12 + self.tree_length
                self.data_size = self.stat.st_size - self.data_offset
                if self.data_size < 0:
                    raise ValueError(f"VPK directory exceeds file size in {self.vpk_path}")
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
                self.data_offset = 28 + self.tree_length
                self.data_size = self.embed_chunk_length
                total_sections = (
                    self.data_offset
                    + self.data_size
                    + self.chunk_hashes_length
                    + self.self_hashes_length
                    + self.signature_length
                )
                if total_sections > self.stat.st_size:
                    raise ValueError(f"VPK sections exceed file size in {self.vpk_path}")
            else:
                raise ValueError(f"Unsupported VPK version {self.version} in {self.vpk_path}")

            tree_buf = f.read(self.tree_length)
            if len(tree_buf) < self.tree_length:
                raise ValueError(f"Truncated VPK directory tree in {self.vpk_path}")

        self.tree_hash = hashlib.sha256(tree_buf).hexdigest()
        inline_base = self.data_offset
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

                    rel_path = f"{dir_prefix}{name}{ext_suffix}"
                    if any(part in ("", ".", "..") for part in rel_path.split("/")) or "\\" in rel_path:
                        raise ValueError(f"Invalid VPK entry path {rel_path!r} in {self.vpk_path}")
                    if archive_idx == VPK_INLINE_ARCHIVE_INDEX and archive_off + file_len > self.data_size:
                        raise ValueError(f"VPK entry {rel_path!r} exceeds inline data section in {self.vpk_path}")

                    real_off = inline_base + archive_off if archive_idx == VPK_INLINE_ARCHIVE_INDEX else archive_off
                    entries[rel_path] = VpkEntry(
                        path=rel_path,
                        crc32=crc32,
                        preload=preload,
                        archive_index=archive_idx,
                        archive_offset=real_off,
                        file_length=file_len,
                        section_offset=archive_off,
                    )
                    lower_idx[rel_path.lower()] = rel_path

        if pos != end:
            raise ValueError(f"Unexpected trailing bytes in VPK directory tree: {self.vpk_path}")

    @property
    def entries(self) -> dict[str, VpkEntry]:
        return self._entries

    def read_index(self) -> None:
        """`valve_vpk` compatibility no-op (directory index is loaded in `__init__`)."""
        pass

    @property
    def tree(self) -> dict[str, tuple[bytes, int, int, int, int, int]]:
        """Lazy `valve_vpk`-compatible `{path: (preload, crc32, preload_len, archive_idx, archive_offset, file_len)}` view."""
        if self._compat_tree is None:
            self._compat_tree = {
                p: (e.preload, e.crc32, len(e.preload), e.archive_index, e.archive_offset, e.file_length)
                for p, e in self._entries.items()
            }
        return self._compat_tree

    def get_file_meta(self, rel_path: str) -> dict[str, Any]:
        """`valve_vpk`-compatible metadata dictionary for `rel_path`."""
        key = self._lookup_key(rel_path)
        if key is None:
            raise KeyError(f"Path not found in VPK ({self.vpk_path.name}): {rel_path}")
        e = self._entries[key]
        return {
            "preload": e.preload,
            "crc32": e.crc32,
            "preload_length": len(e.preload),
            "archive_index": e.archive_index,
            "archive_offset": e.archive_offset,
            "file_length": e.file_length,
        }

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

    def read(self, rel_path: str, *, verify_crc: bool = True) -> bytes:
        """Read the full payload of `rel_path` (inline `0x7FFF` or multi-part `pak01_NNN.vpk`) and verify CRC32."""
        key = self._lookup_key(rel_path)
        if key is None:
            raise KeyError(f"Path not found in VPK ({self.vpk_path.name}): {rel_path}")
        entry = self._entries[key]
        data = VpkFile(self, entry).read()
        if len(data) != entry.total_length:
            raise ValueError(f"Truncated VPK entry payload: {rel_path}")
        if verify_crc and (zlib.crc32(data) & 0xFFFFFFFF) != (entry.crc32 & 0xFFFFFFFF):
            raise ValueError(f"Invalid VPK entry checksum: {rel_path}")
        return data

    def write_patched(self, target: str | os.PathLike[str], replacements: dict[str, bytes]) -> str:
        """Stream-build a self-contained VPK v2 with `replacements` appended after the original data section."""
        target_p = Path(target)
        if target_p.resolve() == self.vpk_path.resolve():
            raise ValueError("Cannot overwrite original Workshop VPK")
        entries = dict(self._entries)
        appended = bytearray()
        for name, content in replacements.items():
            entries[name] = VpkEntry.inline(name, content, self.data_size + len(appended))
            appended.extend(content)
        if self.data_size + len(appended) >= 2**32:
            raise ValueError("VPK data exceeds the 32-bit format limit")
        tree = build_vpk_directory(entries)
        temporary = target_p.with_name(target_p.name + ".building")
        original_hash = hashlib.sha256()
        try:
            with self.vpk_path.open("rb") as source, temporary.open("wb") as output:
                output.write(struct.pack("<7I", VPK_SIGNATURE, 2, len(tree), self.data_size + len(appended), 0, 0, 0))
                output.write(tree)
                source.seek(self.data_offset)
                remaining = self.data_size
                while remaining:
                    block = source.read(min(remaining, 8 * 1024 * 1024))
                    if not block:
                        raise ValueError("Workshop data was truncated during the build")
                    original_hash.update(block)
                    output.write(block)
                    remaining -= len(block)
                output.write(appended)
            current = self.vpk_path.stat()
            if (current.st_size, current.st_mtime_ns) != (self.stat.st_size, self.stat.st_mtime_ns):
                raise ValueError("Workshop download changed during the build; wait for Steam and try again")
            verified = VpkArchive(temporary)
            for name, content in replacements.items():
                if verified.read(name) != content:
                    raise ValueError("Patched archive verification failed")
            os.replace(temporary, target_p)
        finally:
            temporary.unlink(missing_ok=True)
        identity = self.tree_hash + original_hash.hexdigest()
        for name, content in sorted(replacements.items()):
            identity += name + hashlib.sha256(content).hexdigest()
        return hashlib.sha256(identity.encode("utf-8")).hexdigest()

    def write_patched_aligned(self, target: str | os.PathLike[str], replacements: dict[str, bytes]) -> tuple[str, bool]:
        """Build a patched VPK v2 using 4 KiB-aligned Btrfs `FICLONERANGE` zero-copy extents when supported."""
        target_p = Path(target)
        if target_p.resolve() == self.vpk_path.resolve():
            raise ValueError("Cannot overwrite original Workshop VPK")

        entries = dict(self._entries)
        appended = bytearray()
        for name, content in replacements.items():
            entries[name] = VpkEntry.inline(name, content, self.data_size + len(appended))
            appended.extend(content)
        if self.data_size + len(appended) >= 2**32:
            raise ValueError("VPK data exceeds the 32-bit format limit")

        pad_idx = 0
        while f"scripts/vscripts/__ahb_align_pad_{pad_idx}.txt" in entries:
            pad_idx += 1
        pad_name = f"scripts/vscripts/__ahb_align_pad_{pad_idx}.txt"
        base_entries = dict(entries)
        base_entries[pad_name] = VpkEntry.inline(pad_name, b"", 0, preload=b"")
        old_mod = self.data_offset % 4096
        need = (old_mod - ((28 + len(build_vpk_directory(base_entries))) % 4096)) % 4096
        pad_bytes = b" " * need
        base_entries[pad_name] = VpkEntry.inline(pad_name, b"", 0, preload=pad_bytes)
        aligned_tree = build_vpk_directory(base_entries)
        new_data_offset = 28 + len(aligned_tree)

        if new_data_offset % 4096 == old_mod and self.data_size >= 4096:
            temporary = target_p.with_name(target_p.name + ".building")
            try:
                src_aligned_off, dst_aligned_off = self.data_offset - old_mod, new_data_offset - old_mod
                with self.vpk_path.open("rb") as sf, temporary.open("w+b") as df:
                    clone_len = ((self.stat.st_size - src_aligned_off) // 4096) * 4096
                    if clone_len > 0:
                        arg = struct.pack("<qQQQ", sf.fileno(), src_aligned_off, clone_len, dst_aligned_off)
                        fcntl.ioctl(df.fileno(), FICLONERANGE, arg)
                    cloned_end_in_src = src_aligned_off + clone_len
                    needed_end_in_src = self.data_offset + self.data_size
                    if needed_end_in_src > cloned_end_in_src:
                        sf.seek(cloned_end_in_src)
                        tail = sf.read(needed_end_in_src - cloned_end_in_src)
                        df.seek(dst_aligned_off + clone_len)
                        df.write(tail)
                    df.truncate(new_data_offset + self.data_size)
                    header = struct.pack(
                        "<7I", VPK_SIGNATURE, 2, len(aligned_tree), self.data_size + len(appended), 0, 0, 0
                    )
                    df.seek(0)
                    df.write(header)
                    df.write(aligned_tree)
                    df.seek(new_data_offset + self.data_size)
                    df.write(appended)
                    df.flush()

                current = self.vpk_path.stat()
                if (current.st_size, current.st_mtime_ns) != (self.stat.st_size, self.stat.st_mtime_ns):
                    raise ValueError("Workshop download changed during the build; wait for Steam and try again")
                verified = VpkArchive(temporary)
                for name, content in replacements.items():
                    if verified.read(name) != content:
                        raise ValueError("Reflink VPK verification mismatch")
                os.replace(temporary, target_p)
                ident = f"{self.tree_hash}:{self.stat.st_size}:{self.stat.st_mtime_ns}"
                for name, content in sorted(replacements.items()):
                    ident += name + hashlib.sha256(content).hexdigest()
                return hashlib.sha256(ident.encode("utf-8")).hexdigest(), True
            except OSError:
                pass
            finally:
                temporary.unlink(missing_ok=True)

        return self.write_patched(target_p, replacements), False

    def __enter__(self) -> VpkArchive:
        return self

    def __exit__(self, exc_type, exc_val, exc_tb) -> None:
        self.close()

    def close(self) -> None:
        pass


def open_vpk(path: str | os.PathLike[str], *, path_enc: str = "utf-8") -> VpkArchive:
    """Open a Valve VPK v1/v2 archive (`pak01_dir.vpk` or inline `.vpk`)."""
    return VpkArchive(path, path_enc=path_enc)


open = open_vpk
VPK = VpkArchive
Archive = VpkArchive
Entry = VpkEntry
