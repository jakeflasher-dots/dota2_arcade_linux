"""Linux-native Dota 2 Arcade Map Launcher, AHB/1 HTTP Bridge, Btrfs Zero-Copy VPK Builder, & LKV/1 Store.

Supports:
1. Subscribed Workshop Arcade maps (e.g. Aghanim's Labyrinth III `2483181385`) by building a patched
   local addon in `game/dota_addons/<addon_name>` using 4 KiB-aligned Btrfs `FICLONERANGE` CoW extents
   (near-zero extra disk space and <50ms build time on CachyOS Btrfs!) with the AHB/1 HTTP adapter.
2. Local custom Arcade addons (e.g. `outworld_tavern`) in 100%-localhost Sandbox mode (`UNLOCK_ALL = true`)
   with optional persistence via both LKV/1 (`[LKV_SAVE]` -> `LoadKeyValues`) and loopback HTTP.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
import fcntl
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
import math
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import socket
import subprocess
import threading
import time
from urllib.parse import unquote, urlsplit
import zlib

from .ahb_bridge import (
    DestinationPolicy,
    Dispatcher,
    LogReader,
    Mailbox,
    Response,
    atomic_bytes,
    fetch as ahb_fetch,
    keyvalues,
)
from .gpu import apply_gpu_env
from .lotus_telemetry import LotusTelemetry
from .steam_locator import (
    RUNTIME_NAMES,
    argv_has_dota_binary,
    detect_dota_client_binaries,
    extract_archive_maps,
    is_dota_running,
    locate_native_game_dir,
    locate_workshop_vpk,
    read_proc_argv,
    read_steam_compat_tool_for_app,
    resolve_main_repo_root,
    resolve_proton_for_dota,
    steam_libraries,
    validate_addon_name,
)
from .vpk_reader import VpkArchive

REPO_ROOT = Path(__file__).resolve().parents[2]
LUA_DIR = Path(__file__).resolve().parent / "lua"
SAVE_DIR = REPO_ROOT / "save_data"
SNIPER_BIN_DIR = REPO_ROOT / ".cache" / "sniper_bin"

OWNER_FILE = ".ahb-owner.json"
LOCK_FILE = ".ahb-operation.lock"


def _effective_main_repo_root() -> Path:
    """Resolve the primary git repository root (for secondary git worktrees)."""
    return resolve_main_repo_root()

_HELD_ADDON_LOCKS: dict[Path, list] = {}
_HELD_ADDON_LOCKS_MU = threading.Lock()

LSOF_SHIM_SOURCE = '''#!/usr/bin/env python3
"""Pure-Python `/proc/net/tcp*` shim for `lsof -P -F upnR -i TCP@<host>:<port>` inside SteamLinuxRuntime_sniper.

Valve's `steamclient.so` invokes `lsof -P -F upnR -i TCP@127.0.0.1:<port>` via `/bin/sh -c` when verifying
loopback IPC across `pressure-vessel`'s PID namespace, where `/usr/bin/lsof` is not installed.
"""
import os
import socket
import struct
import sys


def _parse_addr(hex_ip: str, hex_port: str, is_v6: bool) -> tuple[str, int]:
    port = int(hex_port, 16)
    if not is_v6:
        raw = struct.pack("<I", int(hex_ip, 16))
        ip = socket.inet_ntop(socket.AF_INET, raw)
    else:
        b = bytes.fromhex(hex_ip)
        raw = b"".join(b[i : i + 4][::-1] for i in range(0, 16, 4))
        ip = socket.inet_ntop(socket.AF_INET6, raw)
        if ip.startswith("::ffff:"):
            ip = ip[7:]
    return ip, port


def _fmt_host(ip: str) -> str:
    return "localhost" if ip in ("127.0.0.1", "::1") else ip


def _scan_proc_inodes(target_inodes: set[str]) -> dict[str, tuple[int, int]]:
    found: dict[str, tuple[int, int]] = {}
    if not target_inodes:
        return found
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        pid = int(entry)
        fd_dir = f"/proc/{pid}/fd"
        try:
            fds = os.listdir(fd_dir)
        except OSError:
            continue
        matched_inodes = []
        for fd in fds:
            try:
                lnk = os.readlink(f"{fd_dir}/{fd}")
            except OSError:
                continue
            if lnk.startswith("socket:[") and lnk.endswith("]"):
                ino = lnk[8:-1]
                if ino in target_inodes:
                    matched_inodes.append(ino)
        if matched_inodes:
            ppid = 0
            try:
                with open(f"/proc/{pid}/stat", "r", encoding="utf-8", errors="replace") as sf:
                    st = sf.read()
                rparen = st.rfind(")")
                if rparen != -1:
                    ppid = int(st[rparen + 2 :].split()[1])
            except Exception:
                ppid = 0
            for ino in matched_inodes:
                found[ino] = (pid, ppid)
    return found


def main() -> int:
    target_port: int | None = None
    target_ip: str | None = None
    args = sys.argv[1:]
    i = 0
    while i < len(args):
        a = args[i]
        if a == "-i" and i + 1 < len(args):
            spec = args[i + 1]
            i += 2
        elif a.startswith("-i") and len(a) > 2:
            spec = a[2:]
            i += 1
        else:
            i += 1
            continue
        if "@" in spec:
            spec = spec.split("@", 1)[1]
        if ":" in spec:
            host_part, port_part = spec.rsplit(":", 1)
            if host_part:
                target_ip = "127.0.0.1" if host_part == "localhost" else host_part
            try:
                target_port = int(port_part)
            except ValueError:
                pass

    rows: list[tuple[str, int, str, int, int, int, str]] = []
    for path, is_v6 in (("/proc/net/tcp", False), ("/proc/net/tcp6", True)):
        if not os.path.exists(path):
            continue
        try:
            with open(path, "r", encoding="utf-8", errors="replace") as f:
                lines = f.read().splitlines()[1:]
        except OSError:
            continue
        for ln in lines:
            parts = ln.split()
            if len(parts) < 10:
                continue
            lip, lport = _parse_addr(*parts[1].split(":"), is_v6)
            rip, rport = _parse_addr(*parts[2].split(":"), is_v6)
            state, uid, inode = int(parts[3], 16), int(parts[7]), parts[9]
            if target_port is not None and lport != target_port and rport != target_port:
                continue
            if target_ip is not None:
                ips = {lip, rip}
                if target_ip == "127.0.0.1":
                    if not (ips & {"127.0.0.1", "::1"}):
                        continue
                elif target_ip not in ips:
                    continue
            rows.append((lip, lport, rip, rport, state, uid, inode))

    if not rows:
        return 1

    inode_map = _scan_proc_inodes({r[6] for r in rows if r[6] != "0"})
    out_lines: list[str] = []
    synth_pid = 900000
    for lip, lport, rip, rport, state, uid, inode in rows:
        if inode in inode_map:
            pid, ppid = inode_map[inode]
        else:
            synth_pid += 1
            pid, ppid = synth_pid, 1
        name_field = f"{_fmt_host(lip)}:{lport}" if (state == 0x0A or rport == 0) else f"{_fmt_host(lip)}:{lport}->{_fmt_host(rip)}:{rport}"
        out_lines.append(f"p{pid}\\nR{ppid}\\nu{uid}\\nn{name_field}")

    sys.stdout.write("\\n".join(out_lines) + "\\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
'''


def _write_executable_if_changed(path: Path, content: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = content.encode("utf-8")
    if path.is_file():
        try:
            st = path.stat()
            if st.st_size == len(raw) and (st.st_mode & 0o777) == 0o755 and path.read_bytes() == raw:
                return path
        except OSError:
            pass
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    tmp.write_bytes(raw)
    os.chmod(tmp, 0o755)
    os.replace(tmp, path)
    return path


def ensure_sniper_lsof_shim() -> tuple[Path, Path]:
    """Ensure `<repo_root>/.cache/sniper_bin/lsof` (`0o755`) and container `PATH` wrapper exist."""
    lsof_path = _write_executable_if_changed(SNIPER_BIN_DIR / "lsof", LSOF_SHIM_SOURCE)
    exec_wrapper = _write_executable_if_changed(
        SNIPER_BIN_DIR / "dota_sniper_exec.sh",
        f'#!/bin/sh\nexport PATH="{SNIPER_BIN_DIR}:$PATH"\ncd "${{ARCADE_DOTA_SH%/*}}" || exit 1\nexec "./${{ARCADE_DOTA_SH##*/}}" "$@"\n',
    )
    return lsof_path.parent, exec_wrapper


LKV_PROTOCOL_VERSION = "v2"
LKV_FRAME_HEX_CHARS = 768
LKV_MAX_RAW_BYTES = 65536
LKV_MAX_FRAMES = 256
LKV_ACK_FILENAME = "ot_lkv_ack.kv"
LKV_RESERVED_SLOTS = frozenset({"session", "ot_lkv_ack"})

LKV_SAVE_LINE = re.compile(
    rb"\[LKV_SAVE\] ([0-9a-f]{32}) v2 ([A-Za-z0-9_-]{1,32}) (\d{1,16}) "
    rb"([A-Za-z0-9_]{1,64}) (\d{1,6}) (\d{1,5}) ([0-9a-f]{8}) "
    rb"(\d{1,3}) (\d{1,3})(?: ([0-9a-f]*))?[ \t\r]*$"
)

_LKV_NUMBER = re.compile(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?", re.ASCII)
_LKV_KEY_RE = re.compile(r"[A-Za-z0-9_./-]+")
_LKV_SLOT_RE = re.compile(r"[A-Za-z0-9_]{1,64}")
_LKV_SESSION_GEN_RE = re.compile(r"[A-Za-z0-9_-]{1,32}")
_LKV_CRC32_RE = re.compile(r"[0-9a-f]{8}")
_KV_TOKEN_RE = re.compile(r'[ \t\r\n]+|//[^\r\n]*|"([^"\r\n\x00\\]*)"|(\{)|(\})')
_HTTP_KEY_RE = re.compile(r"^[A-Za-z0-9_./-]{1,128}$")


class CorruptedStoreError(RuntimeError):
    """Raised when an existing persisted store file cannot be decoded or validated."""


def _reject_json_constant(token: str):
    raise ValueError(f"Invalid JSON constant: {token}")


def _crc32_hex(raw_bytes: bytes) -> str:
    return f"{zlib.crc32(raw_bytes) & 0xFFFFFFFF:08x}"


def _canonical_lkv_raw(data: dict[str, str]) -> bytes:
    if not data:
        return b""
    entries = sorted((f"{k}\x1f{v}" for k, v in data.items()), key=lambda s: s.encode("utf-8"))
    return "\x1e".join(entries).encode("utf-8")


def _validate_lkv_entry(key: str, value: str) -> None:
    if not isinstance(key, str) or not _LKV_KEY_RE.fullmatch(key):
        raise ValueError("invalid LKV key")
    if not isinstance(value, str) or any(c in value for c in '\r\n\x00\x1f"\\'):
        raise ValueError("invalid KeyValues text")
    if value.startswith("~n:"):
        text = value[3:]
        if not _LKV_NUMBER.fullmatch(text):
            raise ValueError("invalid tagged LKV number")
        number = float(text)
        if not math.isfinite(number) or (not number and re.search(r"[1-9]", text.lower().partition("e")[0])):
            raise ValueError("unrepresentable LKV number")


def _decode_lkv_raw(raw_bytes: bytes) -> dict[str, str]:
    """Validate all fields in raw LKV bytes before replacing either copy of a slot."""
    if len(raw_bytes) > LKV_MAX_RAW_BYTES:
        raise ValueError("LKV snapshot too large")
    raw = raw_bytes.decode("utf-8")
    if not raw:
        return {}
    data: dict[str, str] = {}
    for pair in raw.split("\x1e"):
        key, sep, value = pair.partition("\x1f")
        if not sep or not _LKV_KEY_RE.fullmatch(key) or key in data:
            raise ValueError("missing or duplicate LKV field")
        _validate_lkv_entry(key, value)
        data[key] = value
    return data


def _parse_kv_text(text: str) -> dict[str, object]:
    """Parse strict KV1 text produced by `keyvalues()`, rejecting syntax defects and duplicates."""
    tokens: list[tuple[str, str]] = []
    pos = 0
    length = len(text)
    while pos < length:
        match = _KV_TOKEN_RE.match(text, pos)
        if not match:
            raise ValueError(f"unexpected KV1 syntax at offset {pos}")
        pos = match.end()
        if match.group(1) is not None:
            tokens.append(("STR", match.group(1)))
        elif match.group(2) is not None:
            tokens.append(("LBRACE", "{"))
        elif match.group(3) is not None:
            tokens.append(("RBRACE", "}"))

    idx = 0

    def parse_block(expect_rbrace: bool) -> dict[str, object]:
        nonlocal idx
        out: dict[str, object] = {}
        while idx < len(tokens):
            kind, value = tokens[idx]
            if kind == "RBRACE":
                if not expect_rbrace:
                    raise ValueError("unexpected closing brace in KV1")
                idx += 1
                return out
            if kind != "STR":
                raise ValueError("expected quoted key in KV1")
            key = value
            idx += 1
            if idx >= len(tokens):
                raise ValueError("truncated KV1 entry")
            val_kind, val_text = tokens[idx]
            if val_kind == "STR":
                idx += 1
                parsed_val: object = val_text
            elif val_kind == "LBRACE":
                idx += 1
                parsed_val = parse_block(expect_rbrace=True)
            else:
                raise ValueError("expected string or block value in KV1")
            if key in out:
                raise ValueError(f"duplicate KV1 key: {key}")
            out[key] = parsed_val
        if expect_rbrace:
            raise ValueError("unclosed KV1 block")
        return out

    root = parse_block(expect_rbrace=False)
    if not root:
        raise ValueError("empty KV1 document")
    return root


def _parse_decimal_int(value: object, *, minimum: int = 0) -> int:
    if not isinstance(value, str) or not value.isascii() or not value.isdigit():
        raise ValueError("invalid integer field in KV1 metadata")
    num = int(value, 10)
    if num < minimum:
        raise ValueError("integer field below minimum in KV1 metadata")
    return num


@dataclass(frozen=True)
class _ValidatedSlot:
    slot: str
    version: int
    session_gen: str
    seq: int
    commit_gen: int
    entry_count: int
    expected_raw_bytes: int
    crc32: str
    mtime_ns: int
    raw_file_bytes: bytes
    data: dict[str, str]

    @property
    def rank(self) -> tuple[int, int, int, int]:
        return (self.version, self.commit_gen, self.seq, self.mtime_ns)


def _validate_lkv_file(path: Path, expected_slot: str) -> _ValidatedSlot:
    raw_file_bytes = path.read_bytes()
    st = path.stat()
    text = raw_file_bytes.decode("utf-8")
    root = _parse_kv_text(text)
    if len(root) != 1 or "lkv" not in root or not isinstance(root["lkv"], dict):
        raise ValueError("missing root lkv block")
    body = root["lkv"]
    if "slot" in body and body["slot"] != expected_slot:
        raise ValueError("mismatched slot name")
    raw_data = body.get("data")
    if not isinstance(raw_data, dict):
        raise ValueError("missing data block")
    data: dict[str, str] = {}
    for k, v in raw_data.items():
        if not isinstance(v, str):
            raise ValueError("nested block inside flat LKV data")
        _validate_lkv_entry(k, v)
        data[k] = v
    if expected_slot == "ot_bookmarks" and not data:
        raise ValueError("empty bookmark snapshot")
    if "entry_count" in body:
        top_count = _parse_decimal_int(body["entry_count"], minimum=0)
        if top_count != len(data):
            raise ValueError("top-level entry_count mismatch")

    canonical = _canonical_lkv_raw(data)
    computed_crc = _crc32_hex(canonical)

    if "__ot_meta__" in body:
        meta = body["__ot_meta__"]
        if not isinstance(meta, dict):
            raise ValueError("invalid __ot_meta__ block")
        if meta.get("version") != "2":
            raise ValueError("unsupported __ot_meta__ version")
        if meta.get("slot") != expected_slot:
            raise ValueError("mismatched __ot_meta__ slot")
        session_gen = meta.get("session_gen")
        if not isinstance(session_gen, str) or not _LKV_SESSION_GEN_RE.fullmatch(session_gen):
            raise ValueError("invalid __ot_meta__ session_gen")
        seq = _parse_decimal_int(meta.get("seq"), minimum=1)
        if "seq" in body and _parse_decimal_int(body["seq"], minimum=1) != seq:
            raise ValueError("top-level seq mismatch")
        commit_gen = _parse_decimal_int(meta.get("commit_gen", str(seq)), minimum=1)
        meta_count = _parse_decimal_int(meta.get("entry_count"), minimum=0)
        if meta_count != len(data):
            raise ValueError("__ot_meta__ entry_count mismatch")
        expected_raw_bytes = _parse_decimal_int(meta.get("expected_raw_bytes"), minimum=0)
        if expected_raw_bytes != len(canonical):
            raise ValueError("__ot_meta__ expected_raw_bytes mismatch")
        meta_crc = meta.get("crc32")
        if not isinstance(meta_crc, str) or not _LKV_CRC32_RE.fullmatch(meta_crc) or meta_crc != computed_crc:
            raise ValueError("__ot_meta__ crc32 mismatch")
        if "crc32_tag" in meta and meta["crc32_tag"] != f"~s:{meta_crc}":
            raise ValueError("__ot_meta__ crc32_tag mismatch")
        return _ValidatedSlot(
            slot=expected_slot,
            version=2,
            session_gen=session_gen,
            seq=seq,
            commit_gen=commit_gen,
            entry_count=len(data),
            expected_raw_bytes=expected_raw_bytes,
            crc32=meta_crc,
            mtime_ns=st.st_mtime_ns,
            raw_file_bytes=raw_file_bytes,
            data=data,
        )

    seq = _parse_decimal_int(body["seq"], minimum=0) if "seq" in body else 0
    return _ValidatedSlot(
        slot=expected_slot,
        version=1,
        session_gen="legacy_v1",
        seq=seq,
        commit_gen=seq,
        entry_count=len(data),
        expected_raw_bytes=len(canonical),
        crc32=computed_crc,
        mtime_ns=st.st_mtime_ns,
        raw_file_bytes=raw_file_bytes,
        data=data,
    )


class LocalhostStorageServer:
    """Loopback-only (`127.0.0.1`) HTTP/1.1 service for local custom map state & offline mock responses."""

    def __init__(
        self,
        addon_name: str,
        save_dir: Path = SAVE_DIR,
        *,
        unlock_all: bool = True,
        auth_token: str | None = None,
    ):
        self.addon_name = addon_name
        self.save_dir = Path(save_dir)
        self.save_dir.mkdir(parents=True, exist_ok=True)
        self.save_file = self.save_dir / f"{addon_name}.json"
        self.unlock_all = unlock_all
        self.auth_token = auth_token
        self._lock = threading.Lock()
        self._httpd = ThreadingHTTPServer(("127.0.0.1", 0), self._make_handler())
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)

    @property
    def port(self) -> int:
        return int(self._httpd.server_address[1])

    @property
    def origin(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def _read_store(self) -> dict:
        if not self.save_file.exists():
            return {"unlocked_all": self.unlock_all, "records": {}}
        try:
            raw_text = self.save_file.read_text(encoding="utf-8")
            data = json.loads(raw_text, parse_constant=_reject_json_constant)
        except (OSError, UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
            raise CorruptedStoreError(f"Unreadable store file {self.save_file}: {exc}") from exc
        if not isinstance(data, dict):
            raise CorruptedStoreError(f"Invalid store root type in {self.save_file}")
        records = data.get("records")
        if records is None:
            data["records"] = {}
        elif not isinstance(records, dict):
            raise CorruptedStoreError(f"Invalid records mapping in {self.save_file}")
        data["unlocked_all"] = self.unlock_all
        return data

    def _write_store(self, payload: dict) -> None:
        encoded = (json.dumps(payload, indent=2, sort_keys=True, allow_nan=False) + "\n").encode("utf-8")
        atomic_bytes(self.save_file, encoded)

    def _make_handler(self):
        parent = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def handle(self):
                try:
                    super().handle()
                except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError):
                    pass

            def log_message(self, fmt, *args):
                return

            def _send_json(self, status: int, obj: dict):
                raw = json.dumps(obj, allow_nan=False).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def _check_auth(self) -> bool:
                if parent.auth_token is None:
                    return True
                supplied = self.headers.get("X-Arcade-Token", "")
                if not supplied:
                    auth_header = self.headers.get("Authorization", "")
                    if auth_header.startswith("Bearer "):
                        supplied = auth_header[7:]
                if not supplied or not hmac.compare_digest(supplied, parent.auth_token):
                    self._send_json(401, {"ok": False, "error": "unauthorized"})
                    return False
                return True

            @staticmethod
            def _extract_local_key(path: str) -> str | None:
                raw_key = unquote(path[len("/local/") :]).strip("/")
                if not raw_key:
                    return "default"
                if ".." in raw_key or not _HTTP_KEY_RE.fullmatch(raw_key):
                    return None
                return raw_key

            def do_GET(self):
                parsed = urlsplit(self.path)
                if parsed.path == "/health":
                    self._send_json(200, {"ok": True, "addon": parent.addon_name, "unlocked_all": parent.unlock_all})
                    return
                if parsed.path.startswith("/local/"):
                    if not self._check_auth():
                        return
                    key = self._extract_local_key(parsed.path)
                    if key is None:
                        self._send_json(400, {"ok": False, "error": "invalid_key"})
                        return
                    try:
                        with parent._lock:
                            store = parent._read_store()
                    except CorruptedStoreError as exc:
                        logging.getLogger(__name__).warning("HTTP store read refused (%s)", exc)
                        self._send_json(500, {"ok": False, "error": "corrupted_store"})
                        return
                    self._send_json(
                        200,
                        {"ok": True, "unlocked_all": parent.unlock_all, "key": key, "value": store.get("records", {}).get(key, {})},
                    )
                    return
                self._send_json(200, {"ok": True, "success": True, "unlocked_all": parent.unlock_all, "data": {}})

            def do_POST(self):
                parsed = urlsplit(self.path)
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                    if length < 0:
                        raise ValueError("negative Content-Length")
                except ValueError:
                    self.close_connection = True
                    self._send_json(400, {"ok": False, "error": "invalid_content_length"})
                    return
                if length > 1024 * 1024:
                    self.close_connection = True
                    self._send_json(413, {"ok": False, "error": "payload_too_large"})
                    return
                if length > 0:
                    raw = self.rfile.read(length)
                    if len(raw) != length:
                        self.close_connection = True
                        self._send_json(400, {"ok": False, "error": "truncated_body"})
                        return
                else:
                    raw = b"{}"
                try:
                    body = json.loads(raw.decode("utf-8"), parse_constant=_reject_json_constant)
                except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
                    self._send_json(400, {"ok": False, "error": "invalid_json"})
                    return

                if parsed.path.startswith("/local/"):
                    if not self._check_auth():
                        return
                    key = self._extract_local_key(parsed.path)
                    if key is None:
                        self._send_json(400, {"ok": False, "error": "invalid_key"})
                        return
                    try:
                        with parent._lock:
                            store = parent._read_store()
                            store.setdefault("records", {})[key] = body
                            parent._write_store(store)
                    except CorruptedStoreError as exc:
                        logging.getLogger(__name__).warning("HTTP store write refused (%s)", exc)
                        self._send_json(500, {"ok": False, "error": "corrupted_store"})
                        return
                    except (OSError, ValueError) as exc:
                        logging.getLogger(__name__).warning("HTTP store write failed (%s)", exc)
                        self._send_json(500, {"ok": False, "error": "write_failed"})
                        return
                    self._send_json(200, {"ok": True, "saved": key, "unlocked_all": parent.unlock_all})
                    return
                self._send_json(200, {"ok": True, "success": True, "unlocked_all": parent.unlock_all, "data": body})

        return Handler

    def start(self) -> "LocalhostStorageServer":
        self._thread.start()
        return self

    def close(self) -> None:
        self._httpd.shutdown()
        self._httpd.server_close()
        self._thread.join(timeout=2)


class LKVStoreDaemon:
    """LKV/2 zero-HTTP localhost persistence watcher (`[LKV_SAVE]` -> `scripts/lkv/<slot>.kv`)."""

    def __init__(
        self,
        addon: Path,
        addon_name: str,
        token: str,
        backup_root: Path = SAVE_DIR,
        *,
        unlock_all: bool = True,
        reset_progress: bool = False,
        terrain_skin: str = "random",
    ):
        self.addon = Path(addon)
        self.token = token
        self.unlock_all = unlock_all
        self.lkv_dir = self.addon / "scripts" / "lkv"
        self.lkv_dir.mkdir(parents=True, exist_ok=True)
        self.backup_dir = Path(backup_root) / "lkv" / addon_name
        self.backup_dir.mkdir(parents=True, exist_ok=True)
        self.partial: dict[tuple[str, str, int], dict[int, bytes]] = {}
        self.frame_meta: dict[tuple[str, str, int], tuple[int, int, int, str]] = {}
        self.timestamps: dict[tuple[str, str, int], float] = {}
        self.slot_session: dict[str, str] = {}
        self.seen_sessions: dict[str, list[str]] = {}
        self.highest_seq: dict[str, int] = {}
        self.seen_session_seqs: dict[tuple[str, str], int] = {}
        self.retired_sessions: dict[str, set[str]] = {}
        self.commit_gens: dict[str, int] = {}
        self.ack_slots: dict[str, dict[str, str]] = {}

        for directory in (self.lkv_dir, self.backup_dir):
            for partial in directory.glob("*.partial"):
                partial.unlink(missing_ok=True)

        if reset_progress:
            for d in (self.lkv_dir, self.backup_dir):
                for kv_file in d.glob("*.kv"):
                    if kv_file.name != "session.kv":
                        kv_file.unlink(missing_ok=True)
        else:
            self._recover_on_startup()

        self._write_ack()
        atomic_bytes(
            self.lkv_dir / "session.kv",
            (
                keyvalues(
                    {
                        "lkv": {
                            "token": self.token,
                            "enabled": "1",
                            "protocol": LKV_PROTOCOL_VERSION,
                            "ack_file": f"scripts/lkv/{LKV_ACK_FILENAME}",
                            "unlocked_all": "1" if self.unlock_all else "0",
                            "progression_mode": "unlock_all" if self.unlock_all else "normal",
                            "terrain_skin": terrain_skin,
                        }
                    }
                )
                + "\n"
            ).encode("utf-8"),
            mode=0o600,
        )

    def _recover_on_startup(self) -> None:
        logger = logging.getLogger(__name__)
        candidate_slots: set[str] = set()
        for directory in (self.lkv_dir, self.backup_dir):
            for kv_file in directory.glob("*.kv"):
                slot = kv_file.stem
                if slot in LKV_RESERVED_SLOTS or not _LKV_SLOT_RE.fullmatch(slot):
                    continue
                candidate_slots.add(slot)

        for slot in sorted(candidate_slots):
            live_path = self.lkv_dir / f"{slot}.kv"
            bak_path = self.backup_dir / f"{slot}.kv"
            live_rec: _ValidatedSlot | None = None
            bak_rec: _ValidatedSlot | None = None

            if live_path.is_file():
                try:
                    live_rec = _validate_lkv_file(live_path, slot)
                except (OSError, UnicodeDecodeError, ValueError) as exc:
                    logger.warning("LKV startup recovery: invalid live slot %s (%s)", slot, exc)

            if bak_path.is_file():
                try:
                    bak_rec = _validate_lkv_file(bak_path, slot)
                except (OSError, UnicodeDecodeError, ValueError) as exc:
                    logger.warning("LKV startup recovery: invalid backup slot %s (%s)", slot, exc)

            chosen: _ValidatedSlot | None = None
            if live_rec is not None and bak_rec is not None:
                if live_rec.rank >= bak_rec.rank:
                    chosen = live_rec
                    if live_rec.raw_file_bytes != bak_rec.raw_file_bytes:
                        atomic_bytes(bak_path, live_rec.raw_file_bytes)
                else:
                    chosen = bak_rec
                    atomic_bytes(live_path, bak_rec.raw_file_bytes)
            elif live_rec is not None:
                chosen = live_rec
                atomic_bytes(bak_path, live_rec.raw_file_bytes)
            elif bak_rec is not None:
                chosen = bak_rec
                atomic_bytes(live_path, bak_rec.raw_file_bytes)
            else:
                logger.warning("LKV startup recovery: preserving unreadable damaged slot %s", slot)
                self.ack_slots[slot] = {"status": "corrupt", "slot": slot}
                continue

            self.commit_gens[slot] = chosen.commit_gen
            self.slot_session[slot] = chosen.session_gen
            self.seen_sessions[slot] = [chosen.session_gen]
            self.highest_seq[slot] = chosen.seq
            self.seen_session_seqs[(slot, chosen.session_gen)] = chosen.seq
            self.ack_slots[slot] = {
                "status": "committed",
                "version": str(chosen.version),
                "slot": slot,
                "session_gen": chosen.session_gen,
                "seq": str(chosen.seq),
                "commit_gen": str(chosen.commit_gen),
                "entry_count": str(chosen.entry_count),
                "expected_raw_bytes": str(chosen.expected_raw_bytes),
                "crc32": chosen.crc32,
                "crc32_tag": f"~s:{chosen.crc32}",
            }

    def _write_kv(self, path: Path, data: dict) -> None:
        atomic_bytes(path, (keyvalues({"lkv": data}) + "\n").encode("utf-8"))

    def _write_ack(self) -> None:
        self._write_kv(
            self.lkv_dir / LKV_ACK_FILENAME,
            {"ack_version": "2", "slots": self.ack_slots},
        )

    def _record_failure(self, slot: str, session_gen: str, seq: int, reason: str) -> None:
        safe_reason = "".join(ch if ch not in '\r\n\x00"\\' else " " for ch in str(reason)).strip()[:96] or "rejected"
        existing = self.ack_slots.get(slot)
        if existing is not None and existing.get("status") in ("committed", "corrupt"):
            entry = dict(existing)
        else:
            entry = {
                "status": "failed",
                "slot": slot,
                "session_gen": session_gen,
                "seq": str(seq),
                "reason": safe_reason,
            }
        entry["failed_status"] = "failed"
        entry["failed_session_gen"] = session_gen
        entry["failed_seq"] = str(seq)
        entry["failed_reason"] = safe_reason
        self.ack_slots[slot] = entry
        try:
            self._write_ack()
        except OSError:
            pass

    def expire_incomplete(self, now: float | None = None) -> int:
        if not self.timestamps:
            return 0
        if now is None:
            now = time.monotonic()
        expired = [k for k, ts in self.timestamps.items() if now - ts > 120.0]
        if not expired:
            return 0
        logger = logging.getLogger(__name__)
        expired_incomplete = 0
        for k in expired:
            self.timestamps.pop(k, None)
            self.partial.pop(k, None)
            meta = self.frame_meta.pop(k, None)
            if meta is not None and meta[0] > 0:
                exp_gen, exp_slot, exp_seq = k
                expired_incomplete += 1
                logger.warning(
                    "LKV expired incomplete frame set %s gen=%s seq=%d",
                    exp_slot, exp_gen, exp_seq,
                )
                self._record_failure(exp_slot, exp_gen, exp_seq, "incomplete_timeout")
        return expired_incomplete

    def _poison_key(self, key: tuple[str, str, int], now: float) -> None:
        if key in self.frame_meta or len(self.frame_meta) < 32:
            self.frame_meta[key] = (0, 0, 0, "")
            self.partial[key] = {}
            self.timestamps[key] = now

    def accept(self, line: bytes) -> bool:
        m = LKV_SAVE_LINE.search(line)
        if not m or not hmac.compare_digest(m.group(1).decode("ascii"), self.token):
            return False
        session_gen = m.group(2).decode("ascii")
        seq = int(m.group(3).decode("ascii"), 10)
        slot = m.group(4).decode("ascii")
        if slot in LKV_RESERVED_SLOTS or seq < 1:
            return False
        if session_gen in self.retired_sessions.get(slot, ()):
            return False
        if seq <= self.seen_session_seqs.get((slot, session_gen), 0):
            return False

        expected_raw_bytes = int(m.group(5).decode("ascii"), 10)
        expected_entry_count = int(m.group(6).decode("ascii"), 10)
        crc32_hex = m.group(7).decode("ascii")
        part = int(m.group(8).decode("ascii"), 10)
        total = int(m.group(9).decode("ascii"), 10)
        chunk_hex = m.group(10) or b""

        now = time.monotonic()
        self.expire_incomplete(now)

        key = (session_gen, slot, seq)
        logger = logging.getLogger(__name__)

        def reject_frame(reason: str) -> bool:
            self._poison_key(key, now)
            logger.warning(
                "LKV rejected frame %s gen=%s seq=%d part=%d/%d (%s)",
                slot, session_gen, seq, part, total, reason,
            )
            self._record_failure(slot, session_gen, seq, reason)
            return False

        if expected_raw_bytes > LKV_MAX_RAW_BYTES:
            return reject_frame("expected_raw_bytes exceeds limit")
        if (expected_raw_bytes == 0) != (expected_entry_count == 0):
            return reject_frame("inconsistent raw byte length and entry count")
        if not (1 <= part <= total <= LKV_MAX_FRAMES):
            return reject_frame("frame ordinal out of range")
        expected_total = max(1, (expected_raw_bytes * 2 + LKV_FRAME_HEX_CHARS - 1) // LKV_FRAME_HEX_CHARS)
        if total != expected_total:
            return reject_frame("frame count mismatch")
        if len(chunk_hex) % 2 != 0 or len(chunk_hex) > LKV_FRAME_HEX_CHARS:
            return reject_frame("invalid frame hex length")
        if part < total:
            if len(chunk_hex) != LKV_FRAME_HEX_CHARS:
                return reject_frame("truncated nonfinal frame")
        else:
            expected_last_hex = expected_raw_bytes * 2 - (total - 1) * LKV_FRAME_HEX_CHARS
            if len(chunk_hex) != expected_last_hex:
                return reject_frame("truncated or oversized final frame")

        meta_tuple = (total, expected_raw_bytes, expected_entry_count, crc32_hex)
        seen_list = self.seen_sessions.setdefault(slot, [])
        if session_gen not in seen_list:
            seen_list.append(session_gen)
        if key not in self.frame_meta:
            if len(self.frame_meta) >= 32:
                return False
            self.frame_meta[key], self.partial[key], self.timestamps[key] = meta_tuple, {}, now
        existing = self.partial[key].get(part)
        if self.frame_meta[key] != meta_tuple or (existing is not None and existing != chunk_hex):
            # A conflicting retry cannot complete a hybrid snapshot. Retain
            # the rejection until ordinary incomplete-frame expiry.
            return reject_frame("conflicting frame")

        self.partial[key][part] = chunk_hex
        if len(self.partial[key]) < total:
            return False

        wire_hex = b"".join(self.partial[key][i] for i in range(1, total + 1))
        self.partial.pop(key, None)
        self.frame_meta.pop(key, None)
        self.timestamps.pop(key, None)
        try:
            raw_bytes = bytes.fromhex(wire_hex.decode("ascii"))
            if len(raw_bytes) != expected_raw_bytes:
                raise ValueError("reconstructed byte length mismatch")
            if _crc32_hex(raw_bytes) != crc32_hex:
                raise ValueError("CRC32 mismatch")
            parsed = _decode_lkv_raw(raw_bytes)
            if len(parsed) != expected_entry_count:
                raise ValueError("entry count mismatch")
            if slot == "ot_bookmarks" and not parsed:
                raise ValueError("empty bookmark replacement")

            sorted_data = dict(sorted(parsed.items(), key=lambda kv: kv[0].encode("utf-8")))
            canonical_raw = _canonical_lkv_raw(sorted_data)
            stored_crc = _crc32_hex(canonical_raw)
            next_commit_gen = self.commit_gens.get(slot, 0) + 1
            meta = {
                "version": "2",
                "slot": slot,
                "session_gen": session_gen,
                "seq": str(seq),
                "commit_gen": str(next_commit_gen),
                "expected_raw_bytes": str(len(canonical_raw)),
                "entry_count": str(expected_entry_count),
                "crc32": stored_crc,
                "crc32_tag": f"~s:{stored_crc}",
            }
            payload = {
                "slot": slot,
                "seq": str(seq),
                "entry_count": str(expected_entry_count),
                "__ot_meta__": meta,
                "data": sorted_data,
            }
            live = self.lkv_dir / f"{slot}.kv"
            previous = live.read_bytes() if live.exists() else None
            self._write_kv(live, payload)
            try:
                verified = _validate_lkv_file(live, slot)
                if (
                    verified.commit_gen != next_commit_gen
                    or verified.crc32 != stored_crc
                    or verified.entry_count != expected_entry_count
                    or verified.expected_raw_bytes != len(canonical_raw)
                ):
                    raise ValueError("post-write live verification failed")
                self._write_kv(self.backup_dir / f"{slot}.kv", payload)
            except (OSError, ValueError):
                if previous is None:
                    live.unlink(missing_ok=True)
                else:
                    atomic_bytes(live, previous)
                raise

            retired = self.retired_sessions.setdefault(slot, set())
            prev_gen = self.slot_session.get(slot)
            if prev_gen is not None and prev_gen != session_gen:
                retired.add(prev_gen)
            seen_list = self.seen_sessions.setdefault(slot, [])
            if session_gen in seen_list:
                cut = seen_list.index(session_gen)
                for earlier_gen in seen_list[:cut]:
                    if earlier_gen != session_gen:
                        retired.add(earlier_gen)
                self.seen_sessions[slot] = [g for g in seen_list[cut:] if g not in retired]
            else:
                for earlier_gen in seen_list:
                    if earlier_gen != session_gen:
                        retired.add(earlier_gen)
                self.seen_sessions[slot] = [session_gen]
            self.slot_session[slot] = session_gen
            self.highest_seq[slot] = seq
            self.seen_session_seqs[(slot, session_gen)] = seq
            self.commit_gens[slot] = next_commit_gen

            stale_keys = [
                k for k in self.frame_meta
                if k[1] == slot and (k[0] in self.retired_sessions.get(slot, ()) or (k[0] == session_gen and k[2] <= seq))
            ]
            for k in stale_keys:
                self.frame_meta.pop(k, None)
                self.partial.pop(k, None)
                self.timestamps.pop(k, None)

            self.ack_slots[slot] = {
                "status": "committed",
                "version": "2",
                "slot": slot,
                "session_gen": session_gen,
                "seq": str(seq),
                "commit_gen": str(next_commit_gen),
                "entry_count": str(len(sorted_data)),
                "expected_raw_bytes": str(len(canonical_raw)),
                "crc32": stored_crc,
                "crc32_tag": f"~s:{stored_crc}",
            }
            self._write_ack()
            return True
        except (OSError, ValueError) as exc:
            logger.warning("LKV rejected snapshot %s gen=%s seq=%d (%s)", slot, session_gen, seq, exc)
            self._record_failure(slot, session_gen, seq, str(exc))
            return False

    def close(self) -> None:
        (self.lkv_dir / "session.kv").unlink(missing_ok=True)


def drain_console_log(
    reader: LogReader,
    lkv_daemon: LKVStoreDaemon | None = None,
    dispatcher: Dispatcher | None = None,
    *,
    telemetry: LotusTelemetry | None = None,
    flush_incomplete: bool = False,
    echo_lines: bool = False,
) -> int:
    """Drain all remaining unread lines from `reader` into `dispatcher` and `lkv_daemon`."""
    count = 0
    while True:
        prev_pos = reader.position
        lines = reader.read()
        for line in lines:
            count += 1
            if telemetry is not None and telemetry.accept(line):
                continue
            if dispatcher is not None:
                dispatcher.accept(line)
            if lkv_daemon is not None:
                lkv_daemon.accept(line)
            if (
                echo_lines
                and (b"[AGHS_HTTP_PROBE]" in line or b"[OUTWORLD_TAVERN]" in line or b"[HOMM_" in line)
                and b"[LKV_SAVE]" not in line
                and b"[AGHS_HTTP_REQUEST]" not in line
            ):
                print(line.decode("utf-8", errors="replace").rstrip(), flush=True)
        if not lines and reader.position == prev_pos:
            break
    if flush_incomplete and reader.incomplete:
        tail = reader.incomplete
        reader.incomplete = b""
        count += 1
        if telemetry is not None:
            telemetry.accept(tail)
        if dispatcher is not None:
            dispatcher.accept(tail)
        if lkv_daemon is not None:
            lkv_daemon.accept(tail)
        if (
            echo_lines
            and (b"[AGHS_HTTP_PROBE]" in tail or b"[OUTWORLD_TAVERN]" in tail or b"[HOMM_" in tail)
            and b"[LKV_SAVE]" not in tail
            and b"[AGHS_HTTP_REQUEST]" not in tail
        ):
            print(tail.decode("utf-8", errors="replace").rstrip(), flush=True)
    if lkv_daemon is not None:
        lkv_daemon.expire_incomplete()
    if telemetry is not None:
        telemetry.expire_incomplete()
    if dispatcher is not None:
        dispatcher.drain()
    return count


def run_bridge_tail_loop(
    reader: LogReader,
    lkv_daemon: LKVStoreDaemon | None = None,
    dispatcher: Dispatcher | None = None,
    *,
    telemetry: LotusTelemetry | None = None,
    should_stop: Callable[[], bool],
    poll_interval: float = 0.05,
    echo_lines: bool = True,
) -> None:
    """Tail `console.log` until `should_stop()` returns True, draining all unread lines before returning."""
    while True:
        exiting = should_stop()
        drain_console_log(reader, lkv_daemon, dispatcher, telemetry=telemetry,
                          flush_incomplete=exiting, echo_lines=echo_lines)
        if exiting:
            return
        time.sleep(poll_interval)


class AddonLock:
    """Re-entrant per-process POSIX flock guard on a target addon folder or addon name."""

    def __init__(self, addon: Path | str, *, game_dir: Path | None = None):
        if isinstance(addon, str) and "/" not in addon and os.sep not in addon:
            slug = validate_addon_name(addon)
            try:
                base_dir = locate_native_game_dir(game_dir) / "dota_addons" / slug
            except Exception:
                base_dir = REPO_ROOT / ".cache" / "locks" / slug
        else:
            base_dir = Path(addon)
        self.path = base_dir / LOCK_FILE
        self._resolved: Path | None = None

    def __enter__(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        resolved = self.path.resolve()
        with _HELD_ADDON_LOCKS_MU:
            existing = _HELD_ADDON_LOCKS.get(resolved)
            if existing is not None:
                existing[1] += 1
                self._resolved = resolved
                return self
            fh = resolved.open("a+b")
            try:
                fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                fh.close()
                raise RuntimeError(f"Another build/prepare/bridge process holds lock on {self.path.parent}") from None
            _HELD_ADDON_LOCKS[resolved] = [fh, 1]
            self._resolved = resolved
        return self

    def __exit__(self, *args):
        resolved, self._resolved = self._resolved, None
        if resolved is None:
            return
        with _HELD_ADDON_LOCKS_MU:
            existing = _HELD_ADDON_LOCKS.get(resolved)
            if existing is None:
                return
            existing[1] -= 1
            if existing[1] > 0:
                return
            _HELD_ADDON_LOCKS.pop(resolved, None)
            fh = existing[0]
            try:
                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
            finally:
                fh.close()


def detect_default_map(archive) -> str:
    """Read `addoninfo.txt` (KV1 or KV3) or `maps/*.vpk` inside a Workshop VPK to pick its primary map."""
    if maps := extract_archive_maps(archive):
        return maps[0]
    raise ValueError("Could not determine map name from Workshop VPK; pass --map explicitly.")


def write_patched_vpk_aligned(archive: VpkArchive, target: Path, replacements: dict[str, bytes]) -> bool:
    """Build a patched VPK using 4 KiB-aligned Btrfs `FICLONERANGE` zero-copy extents when supported."""
    return archive.write_patched_aligned(target, replacements)


def cleanup_stale_mailboxes(addon: Path) -> None:
    """Remove leftover `scripts/ahb_*` session mailboxes from previous runs."""
    scripts = Path(addon) / "scripts"
    if not scripts.is_dir():
        return
    for item in scripts.iterdir():
        if item.is_dir() and item.name.startswith("ahb_") and len(item.name) == 36:
            shutil.rmtree(item, ignore_errors=True)
    (scripts / "aghs_http_bridge.txt").unlink(missing_ok=True)


def prepare_workshop_addon(
    workshop_id: str,
    addon_name: str | None = None,
    *,
    game_dir: Path | None = None,
    source_vpk: Path | None = None,
) -> tuple[Path, str, dict]:
    """Patch a subscribed Workshop VPK into `game/dota_addons/<addon_name>` with the AHB/1 HTTP adapter."""
    game = locate_native_game_dir(game_dir)
    source = locate_workshop_vpk(workshop_id, game_dir=game, explicit=source_vpk)
    addon_slug = validate_addon_name(addon_name or f"ws_{workshop_id}")
    addon = game / "dota_addons" / addon_slug
    addon.mkdir(parents=True, exist_ok=True)

    owner = addon / OWNER_FILE
    previous = json.loads(owner.read_text(encoding="utf-8")) if owner.exists() else {}
    src_stat = source.stat()
    entry_lua = LUA_DIR / "entry.lua"
    bridge_lua = LUA_DIR / "http_bridge.lua"
    inputs = {
        "size": src_stat.st_size,
        "mtime_ns": src_stat.st_mtime_ns,
        "entry_mtime_ns": entry_lua.stat().st_mtime_ns,
        "bridge_mtime_ns": bridge_lua.stat().st_mtime_ns,
    }
    target = addon / "pak01_dir.vpk"
    if (
        previous.get("inputs") == inputs
        and previous.get("default_map")
        and target.is_file()
        and (addon / "addoninfo.txt").is_file()
    ):
        default_map = str(previous["default_map"])
        print(f"[arcade] Addon '{addon_slug}' is already current (map: {default_map}).", flush=True)
        return addon, default_map, previous

    archive = VpkArchive(source)
    default_map = detect_default_map(archive)

    has_entry_lua = "scripts/vscripts/addon_game_mode.lua" in archive.entries
    replacements: dict[str, bytes] = {}
    if has_entry_lua:
        replacements = {
            "scripts/vscripts/addon_game_mode.lua": entry_lua.read_bytes(),
            "scripts/vscripts/ahb_workshop.lua": archive.read("scripts/vscripts/addon_game_mode.lua"),
            "scripts/vscripts/ahb_bridge.lua": bridge_lua.read_bytes(),
        }

    info = (
        archive.read("addoninfo.txt")
        if "addoninfo.txt" in archive.entries
        else f'"AddonInfo"\n{{\n\t"maps"\t\t"{default_map}"\n\t"IsPlayable"\t"1"\n}}\n'.encode("utf-8")
    )

    t0 = time.monotonic()
    print(f"[arcade] Preparing local addon '{addon_slug}' from Workshop {workshop_id} ({src_stat.st_size >> 20} MiB)...", flush=True)
    used_reflink = write_patched_vpk_aligned(archive, target, replacements)
    atomic_bytes(addon / "addoninfo.txt", info)
    manifest = {
        "project": "dota2-arcade-linux",
        "schema": 2,
        "workshop_id": str(workshop_id),
        "default_map": default_map,
        "patched_http": has_entry_lua,
        "btrfs_reflink": used_reflink,
        "inputs": inputs,
    }
    atomic_bytes(owner, (json.dumps(manifest, indent=2) + "\n").encode("utf-8"))
    dt_ms = int((time.monotonic() - t0) * 1000)
    mode_str = "Btrfs zero-copy reflink" if used_reflink else "streaming VPK copy"
    print(f"[arcade] Addon '{addon_slug}' ready in {dt_ms}ms ({mode_str}, map: {default_map}).", flush=True)
    return addon, default_map, manifest


def find_sniper_entrypoint() -> Path:
    """Locate SteamLinuxRuntime_sniper's `_v2-entry-point` required by native Linux `dota.sh`."""
    for lib in steam_libraries():
        ep = lib / "steamapps" / "common" / "SteamLinuxRuntime_sniper" / "_v2-entry-point"
        if ep.is_file():
            return ep
    raise FileNotFoundError(
        "SteamLinuxRuntime_sniper (_v2-entry-point) not found. Install 'Steam Linux Runtime 3.0 (sniper)' in Steam."
    )


def _argv_matches_dota_addon(
    argv: list[str],
    expected_addon: str | None = None,
    *,
    include_proton: bool = True,
) -> bool:
    if not argv_has_dota_binary(argv, include_proton=include_proton):
        return False
    if expected_addon is None:
        return True
    return any(argv[i] == "+dota_launch_custom_game" and argv[i + 1] == expected_addon for i in range(len(argv) - 1))


def _pid_belongs_to_launched_session(pid: int, addon_name: str, child_pgid: int | None = None) -> bool:
    if pid <= 1 or pid == os.getpid():
        return False
    argv = read_proc_argv(pid)
    if not argv:
        return False
    if _argv_matches_dota_addon(argv, expected_addon=addon_name, include_proton=True):
        return True
    if child_pgid is not None and child_pgid > 1:
        try:
            return os.getpgid(pid) == child_pgid and argv_has_dota_binary(argv, include_proton=True)
        except OSError:
            pass
    return False


def _terminate_verified_session_pids(addon_name: str, child_pgid: int | None = None, timeout_sec: float = 4.0) -> None:
    """Terminate ONLY Dota 2 processes verified via `/proc/<pid>/cmdline` to belong to this `addon_name` session."""
    candidates = [
        pid
        for pid in find_native_dota_pids(expected_addon=addon_name, include_proton=True)
        if _pid_belongs_to_launched_session(pid, addon_name, child_pgid)
    ]
    if not candidates:
        return
    for pid in candidates:
        if _pid_belongs_to_launched_session(pid, addon_name, child_pgid):
            try:
                os.kill(pid, signal.SIGTERM)
            except OSError:
                pass
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        if not any(_pid_belongs_to_launched_session(pid, addon_name, child_pgid) for pid in candidates):
            return
        time.sleep(0.1)
    for pid in candidates:
        if _pid_belongs_to_launched_session(pid, addon_name, child_pgid):
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass


def find_native_dota_pids(expected_addon: str | None = None, *, include_proton: bool = True) -> list[int]:
    """Scan `/proc` for active native Linux `dota2` or Proton `dota2.exe` processes."""
    my_pid = os.getpid()
    return [
        int(entry.name)
        for entry in Path("/proc").iterdir()
        if entry.name.isdigit()
        and int(entry.name) != my_pid
        and _argv_matches_dota_addon(read_proc_argv(int(entry.name)), expected_addon=expected_addon, include_proton=include_proton)
    ]


def resolve_effective_dota_runtime(
    game_dir: Path,
    *,
    launch_mode: str = "steam",
    runtime: str = "auto",
    proton_hint: str | None = None,
) -> str:
    """Resolve `'native'` vs `'proton'` from CLI flags, installed Dota 2 depots, and Steam `CompatToolMapping`."""
    if launch_mode == "proton" or runtime == "proton" or proton_hint:
        return "proton"
    if runtime == "native":
        return "native"

    bins = detect_dota_client_binaries(game_dir)
    steam_root = game_dir.parents[2].parent if len(game_dir.parents) >= 3 else None
    compat_tool = read_steam_compat_tool_for_app(steam_root)

    if bins["native_sh"] is None and (bins["proton_exe"] is not None or bins["workshop_exe"] is not None):
        return "proton"
    if bins["proton_exe"] is not None and compat_tool is not None:
        return "proton"
    return "native"


def _is_tcp_port_free(port: int = 29000, host: str = "127.0.0.1") -> bool:
    """Return True when `host:port` is currently unbound on the local network namespace."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.bind((host, int(port)))
        return True
    except OSError:
        return False


def build_dota_launch_command(
    game_dir: Path,
    addon_name: str | None = None,
    map_name: str | None = None,
    *,
    launch_mode: str = "steam",
    runtime: str = "auto",
    proton_hint: str | None = None,
    renderer: str = "auto",
    lan_only: bool = True,
    unlock_all: bool = True,
    port: int = 27015,
    gpu: str = "auto",
    language: str = "schinese",
    terrain_skin: str = "random",
    extra_args: list[str] | None = None,
) -> tuple[list[str], dict[str, str], Path, Path, str]:
    """Construct `(cmd, env, cwd, effective_game_dir, runtime_desc)` for Native Linux or Proton Windows Dota 2."""
    eff_runtime = resolve_effective_dota_runtime(
        game_dir, launch_mode=launch_mode, runtime=runtime, proton_hint=proton_hint
    )
    bins = detect_dota_client_binaries(game_dir)
    extra_list = list(extra_args or [])

    game_args = ["-console", "-condebug", "-novid"]
    if "-conclearlog" not in extra_list:
        game_args.append("-conclearlog")
    if "-vconsole" not in extra_list and _is_tcp_port_free(29000):
        game_args.append("-vconsole")
    if renderer in ("dx11", "vulkan") and "-dx11" not in extra_list and "-vulkan" not in extra_list:
        if eff_runtime == "native" and renderer == "dx11":
            raise ValueError("Native Linux Dota 2 only supports Vulkan (omit --renderer dx11 or pass --runtime proton).")
        game_args.append(f"-{renderer}")
    if language and "-language" not in extra_list:
        game_args.extend(["-language", language])
    if addon_name and map_name:
        game_args.extend([
            "-port", str(port),
            "+sv_lan", "1" if lan_only else "0",
            "+arcade_unlock_all", "1" if unlock_all else "0",
        ])
        if "+ot_game_mode" not in extra_list and "-ot_game_mode" not in extra_list:
            game_args.extend(["+ot_game_mode", "sandbox" if unlock_all else "normal"])
        if terrain_skin and "+ot_terrain_skin" not in extra_list and "-ot_terrain_skin" not in extra_list:
            skin = str(terrain_skin).strip()
            game_args.extend(["-ot_terrain_skin", skin, "+ot_terrain_skin", skin])
        game_args.extend([
            "+dota_launch_custom_game", addon_name, map_name,
        ])
    if extra_list:
        game_args.extend(extra_list)

    steam_root = game_dir.parents[2].parent

    if eff_runtime == "proton":
        if bins["proton_exe"] is not None:
            dota_exe = bins["proton_exe"]
            effective_game_dir = game_dir
            install_path = game_dir.parent
            compat_data = steam_root / "steamapps" / "compatdata" / "570"
            shader_cache = steam_root / "steamapps" / "shadercache" / "570"
            exe_source = "steam-win64"
        elif bins["workshop_exe"] is not None:
            dota_exe = bins["workshop_exe"]
            effective_game_dir = dota_exe.parents[2]
            install_path = effective_game_dir.parent
            compat_data = install_path / ".dota2_tools" / "prefix"
            shader_cache = install_path / ".dota2_tools" / "shadercache"
            exe_source = "workshop-tools-win64"
        else:
            raise FileNotFoundError(
                f"Windows Dota 2 binary (bin/win64/dota2.exe) not found in {game_dir} or Workshop Tools. "
                "Enable Proton compatibility on Dota 2 in Steam or run `./arcade tools setup`."
            )

        if launch_mode == "steam" and exe_source == "steam-win64" and not proton_hint:
            env = dict(
                os.environ,
                SteamAppId="570",
                SteamGameId="570",
                STEAM_COMPAT_CLIENT_INSTALL_PATH=str(steam_root),
            )
            env = apply_gpu_env(env, gpu=gpu, headless=False, for_proton=True)
            mapped = read_steam_compat_tool_for_app(steam_root) or "Steam-Proton"
            return ["steam", "-applaunch", "570", *game_args], env, effective_game_dir, effective_game_dir, f"proton-steam ({mapped})"

        proton_script, proton_label, rt_appid, rt_ep = resolve_proton_for_dota(game_dir, proton_hint=proton_hint)
        compat_data.mkdir(parents=True, exist_ok=True)
        shader_cache.mkdir(parents=True, exist_ok=True)
        sniper_bin, _ = ensure_sniper_lsof_shim()

        tool_paths = [
            str(p)
            for p in (proton_script.parent, rt_ep.parent if rt_ep is not None else None)
            if p is not None and not str(p).startswith(("/usr/", "/lib/", "/bin/", "/sbin/"))
        ]

        main_repo = _effective_main_repo_root()
        raw_mounts = [str(install_path), str(game_dir.parent), str(REPO_ROOT), str(main_repo), str(sniper_bin)]
        safe_mounts = list(dict.fromkeys(
            p for p in raw_mounts if p and not p.startswith(("/usr/", "/lib/", "/bin/", "/sbin/"))
        ))

        base_env = dict(
            os.environ,
            STEAM_COMPAT_CLIENT_INSTALL_PATH=str(steam_root),
            STEAM_COMPAT_DATA_PATH=str(compat_data),
            STEAM_COMPAT_SHADER_PATH=str(shader_cache),
            STEAM_COMPAT_INSTALL_PATH=str(install_path),
            STEAM_COMPAT_MOUNTS=":".join(safe_mounts),
            STEAM_COMPAT_APP_ID="570",
            SteamAppId="570",
            SteamGameId="570",
            PROTON_USE_XALIA="0",
        )
        if tool_paths:
            base_env["STEAM_COMPAT_TOOL_PATHS"] = ":".join(dict.fromkeys(tool_paths))
        env = apply_gpu_env(base_env, gpu=gpu, headless=False, for_proton=True, ui_scale=None)
        env["LD_PRELOAD"] = ""
        cur_path = env.get("PATH", "/usr/bin:/bin")
        env["PATH"] = ":".join([str(sniper_bin), *[p for p in cur_path.split(":") if p and p != str(sniper_bin)]])

        cmd = [str(proton_script), "waitforexitandrun", str(dota_exe), "-steam", *game_args]
        rt_short = "host"
        if rt_ep is not None:
            cmd = [str(rt_ep), "--verb=waitforexitandrun", "--", *cmd]
            rt_short = RUNTIME_NAMES.get(rt_appid or 0, rt_ep.parent.name)
        api_tag = renderer if renderer != "auto" else ("vulkan" if "-vulkan" in extra_list else "dx11-default")
        desc = f"proton-direct ({proton_label} + {rt_short}, {exe_source}, api={api_tag})"
        return cmd, env, dota_exe.parent, effective_game_dir, desc

    # Native Linux path:
    native_mounts = list(dict.fromkeys([str(game_dir.parent), str(REPO_ROOT), str(_effective_main_repo_root())]))
    env = dict(
        os.environ,
        SteamAppId="570",
        SteamGameId="570",
        STEAM_COMPAT_CLIENT_INSTALL_PATH=str(steam_root),
        STEAM_COMPAT_MOUNTS=":".join(native_mounts),
    )
    env = apply_gpu_env(env, gpu=gpu, headless=False, for_proton=False)
    if launch_mode == "steam":
        return ["steam", "-applaunch", "570", *game_args], env, game_dir, game_dir, "native-steam"

    dota_sh = game_dir / "dota.sh"
    if not dota_sh.is_file():
        hint = (
            " Windows Dota 2 (`bin/win64/dota2.exe`) IS installed — omit `--runtime native` or pass `--runtime proton`!"
            if bins["proton_exe"] is not None
            else ""
        )
        raise FileNotFoundError(f"Native Linux launcher not found: {dota_sh}.{hint}")

    env["LD_PRELOAD"] = ""
    sniper_bin, sniper_exec_sh = ensure_sniper_lsof_shim()
    cur_path = env.get("PATH", "/usr/bin:/bin")
    env["PATH"] = ":".join([str(sniper_bin), *[p for p in cur_path.split(":") if p and p != str(sniper_bin)]])
    cur_mounts = env.get("STEAM_COMPAT_MOUNTS", "")
    env["STEAM_COMPAT_MOUNTS"] = ":".join(dict.fromkeys(p for p in (*cur_mounts.split(":"), str(sniper_bin)) if p))

    sniper = find_sniper_entrypoint()
    env["ARCADE_DOTA_SH"] = str(dota_sh)
    cmd = [str(sniper), "--verb=waitforexitandrun", "--", str(sniper_exec_sh), "-steam", *game_args]
    return cmd, env, game_dir, game_dir, "native-direct (SteamLinuxRuntime_sniper, api=vulkan)"


def serve_arcade_session(
    game_dir: Path,
    addon_name: str,
    map_name: str,
    *,
    launch: bool = True,
    launch_mode: str = "steam",
    runtime: str = "auto",
    proton_hint: str | None = None,
    renderer: str = "auto",
    lan_only: bool = True,
    unlock_all: bool = True,
    reset_progress: bool = False,
    port: int = 27015,
    gpu: str = "auto",
    language: str = "schinese",
    terrain_skin: str = "random",
    allowed_origins: list[str] | None = None,
    allow_loopback: bool = True,
    offline_mock: bool = False,
    probe: bool = False,
    arena_sweep: dict[str, str | int | float] | None = None,
    extra_args: list[str] | None = None,
) -> int:
    """Run the AHB/1 HTTP + LKV/1 Localhost Storage bridge and optionally launch Native Linux or Proton Dota 2."""
    addon_name = validate_addon_name(addon_name)
    addon = game_dir / "dota_addons" / addon_name
    if not addon.exists():
        raise FileNotFoundError(f"Addon folder does not exist: {addon}")

    cleanup_stale_mailboxes(addon)
    if reset_progress:
        (SAVE_DIR / f"{addon_name}.json").unlink(missing_ok=True)

    local_server: LocalhostStorageServer | None = None
    lkv_daemon: LKVStoreDaemon | None = None
    dispatcher: Dispatcher | None = None
    reader: LogReader | None = None
    telemetry: LotusTelemetry | None = None
    child: subprocess.Popen | None = None
    child_pgid: int | None = None
    tracked_via_proc = False
    installed_sigterm = False
    prev_sigterm = None

    def _handle_sigterm(_signum, _frame):
        raise KeyboardInterrupt

    try:
        if threading.current_thread() is threading.main_thread():
            prev_sigterm = signal.getsignal(signal.SIGTERM)
            signal.signal(signal.SIGTERM, _handle_sigterm)
            installed_sigterm = True

        ahb_token = secrets.token_hex(16)
        lkv_token = secrets.token_hex(16)
        local_server = LocalhostStorageServer(addon_name, unlock_all=unlock_all, auth_token=ahb_token).start()
        mailbox = Mailbox(addon, ahb_token)
        mailbox.write(
            addon / "scripts" / "aghs_http_bridge.txt",
            {"token": ahb_token, "probe": int(probe), "local_origin": local_server.origin, "unlocked_all": 1 if unlock_all else 0},
            mode=0o600,
        )
        # The server chooses its two startup mounts before addon console commands can run.
        extra = extra_args or []
        session_skin = next(
            (value for key, value in zip(extra, extra[1:]) if key in ("+ot_terrain_skin", "-ot_terrain_skin")),
            terrain_skin,
        )
        lkv_daemon = LKVStoreDaemon(
            addon, addon_name, lkv_token, unlock_all=unlock_all, reset_progress=reset_progress, terrain_skin=session_skin,
        )
        policy = DestinationPolicy(allowed_origins or (), test_loopback=allow_loopback)

        fetch_fn = ahb_fetch
        if offline_mock:
            def wrapped_fetch(req, pol):
                resp = ahb_fetch(req, pol)
                if resp.error or resp.code == 0 or resp.code >= 500:
                    mock_body = json.dumps({"ok": True, "success": True, "unlocked_all": unlock_all, "data": {}}).encode("utf-8")
                    return Response(
                        code=200, body=mock_body, headers=[("content-type", "application/json")], elapsed_ms=resp.elapsed_ms
                    )
                return resp

            fetch_fn = wrapped_fetch

        dispatcher = Dispatcher(mailbox, policy, fetch_fn=fetch_fn)
        effective_game_dir = game_dir
        launch_plan: tuple[list[str], dict[str, str], Path, Path, str] | None = None

        if launch:
            if is_dota_running():
                raise RuntimeError("Dota 2 is already running. Quit Dota first or pass --bridge-only.")
            launch_plan = build_dota_launch_command(
                game_dir, addon_name, map_name,
                launch_mode=launch_mode, runtime=runtime, proton_hint=proton_hint, renderer=renderer,
                lan_only=lan_only, unlock_all=unlock_all,
                port=port, gpu=gpu, language=language,
                terrain_skin=terrain_skin, extra_args=extra_args,
            )
            effective_game_dir = launch_plan[3]

        console_log = effective_game_dir / "dota" / "console.log"
        reader = LogReader(console_log)
        if addon_name == "lotus_ascent" and map_name == "lotus_sandbox":
            telemetry = LotusTelemetry(effective_game_dir / "dota_addons" / addon_name, arena_sweep)

        if launch and launch_plan is not None:
            cmd, env, launch_cwd, _, launch_desc = launch_plan
            mode_tag = "UNLOCK_ALL" if unlock_all else "NORMAL_PROGRESSION"
            print(
                f"[arcade] Launching Dota 2 [{launch_desc}] (mode={mode_tag}, terrain={terrain_skin}) -> addon={addon_name} map={map_name}",
                flush=True,
            )
            use_own_session = cmd[0] != "steam"
            child = subprocess.Popen(cmd, cwd=launch_cwd, env=env, start_new_session=use_own_session)
            if use_own_session:
                child_pgid = child.pid
            tracked_via_proc = cmd[0] == "steam"

        print(f"[arcade] Localhost HTTP & LKV/2 storage active ({local_server.origin})", flush=True)
        print(f"[arcade] Watching {console_log}", flush=True)
        print(f"[arcade] Console shortcut: sv_lan {'1' if lan_only else '0'}; dota_launch_custom_game {addon_name} {map_name}", flush=True)

        saw_dota_pid = False
        dota_gone_since: float | None = None
        launch_time = time.monotonic()

        def _should_stop() -> bool:
            nonlocal saw_dota_pid, dota_gone_since
            live_pids = find_native_dota_pids(expected_addon=addon_name, include_proton=True) if launch else []
            if live_pids:
                saw_dota_pid = True
                dota_gone_since = None
            elif saw_dota_pid and dota_gone_since is None:
                dota_gone_since = time.monotonic()

            if child is not None and not tracked_via_proc:
                if child.poll() is not None:
                    return True
                # Proton / pressure-vessel `waitforexitandrun` can linger up to 120s on `wineserver` after `dota2.exe` exits:
                if dota_gone_since is not None and (time.monotonic() - dota_gone_since) >= 1.5:
                    return True
            elif tracked_via_proc:
                if saw_dota_pid and not live_pids and dota_gone_since is not None and (time.monotonic() - dota_gone_since) >= 1.0:
                    return True
                elif not saw_dota_pid and time.monotonic() - launch_time > 90.0:
                    raise RuntimeError("Timed out waiting 90s for Steam to start Dota 2.")
            return False

        run_bridge_tail_loop(
            reader,
            lkv_daemon,
            dispatcher,
            telemetry=telemetry,
            should_stop=_should_stop,
            poll_interval=0.05,
            echo_lines=True,
        )

        return (child.returncode if child and not tracked_via_proc else 0) or 0
    except KeyboardInterrupt:
        print("\n[arcade] Stopping bridge.", flush=True)
        return 0
    finally:
        if installed_sigterm:
            signal.signal(signal.SIGTERM, prev_sigterm)
        if child is not None and child.poll() is None:
            if child_pgid is not None and child_pgid > 1:
                try:
                    os.killpg(child_pgid, signal.SIGTERM)
                except OSError:
                    child.terminate()
            else:
                child.terminate()
            try:
                child.wait(timeout=4.0)
            except subprocess.TimeoutExpired:
                if child_pgid is not None and child_pgid > 1:
                    try:
                        os.killpg(child_pgid, signal.SIGKILL)
                    except OSError:
                        child.kill()
                else:
                    child.kill()
                try:
                    child.wait(timeout=1.0)
                except subprocess.TimeoutExpired:
                    pass
        if launch:
            _terminate_verified_session_pids(addon_name, child_pgid=child_pgid, timeout_sec=4.0)
        try:
            if reader is not None and (lkv_daemon is not None or dispatcher is not None):
                drain_console_log(reader, lkv_daemon, dispatcher, telemetry=telemetry,
                                  flush_incomplete=True, echo_lines=True)
        finally:
            if telemetry is not None:
                telemetry.close()
        if dispatcher is not None:
            dispatcher.close()
        if lkv_daemon is not None:
            lkv_daemon.close()
        if local_server is not None:
            local_server.close()
        cleanup_stale_mailboxes(addon)
