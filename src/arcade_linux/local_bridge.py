"""Linux-native Dota 2 Arcade Map Launcher, AHB/1 HTTP Bridge, Btrfs Zero-Copy VPK Builder, & LKV/1 Store.

Supports:
1. Subscribed Workshop Arcade maps (e.g. Aghanim's Labyrinth III `2483181385`) by building a patched
   local addon in `game/dota_addons/<addon_name>` using 4 KiB-aligned Btrfs `FICLONERANGE` CoW extents
   (near-zero extra disk space and <50ms build time on CachyOS Btrfs!) with the AHB/1 HTTP adapter.
2. Static VPK playability inspection (`inspect_workshop_vpk`) to tell before launching whether a Workshop
   map works natively on localhost, needs AHB/1 HTTP forwarding, or is author-locked via `GetDedicatedServerKey*`.
3. Local custom Arcade addons (e.g. `outworld_tavern`) in 100%-localhost Sandbox mode (`UNLOCK_ALL = true`)
   with optional persistence via both LKV/1 (`[LKV_SAVE]` -> `LoadKeyValues`) and loopback HTTP.
"""
from __future__ import annotations

import fcntl
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import struct
import subprocess
import sys
import threading
import time
from urllib.parse import unquote, urlsplit
import zlib

from .gpu import apply_gpu_env
from .steam_locator import (
    RUNTIME_NAMES,
    argv_has_dota_binary,
    detect_dota_client_binaries,
    extract_addoninfo_maps,
    extract_archive_maps,
    is_dota_running,
    locate_native_game_dir,
    locate_workshop_vpk,
    read_proc_argv,
    read_steam_compat_tool_for_app,
    read_workshop_title,
    resolve_proton_for_dota,
    steam_libraries,
    validate_addon_name,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
AGHS_DIR = REPO_ROOT / "vendor" / "aghs_launcher"
SAVE_DIR = REPO_ROOT / "save_data"
SNIPER_BIN_DIR = REPO_ROOT / ".cache" / "sniper_bin"

OWNER_FILE = ".ahb-owner.json"
LOCK_FILE = ".ahb-operation.lock"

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
            if path.read_bytes() == raw and (path.stat().st_mode & 0o777) == 0o755:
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


# Linux FICLONERANGE ioctl: struct file_clone_range { __s64 src_fd, __u64 src_offset, __u64 src_length, __u64 dest_offset }
FICLONERANGE = 0x4020940D
LKV_SAVE_LINE = re.compile(rb"\[LKV_SAVE\] ([0-9a-f]{32}):([A-Za-z0-9_]{1,64}):([0-9a-f]{1,16}):(\d+)/(\d+):([0-9a-f]*)\s*$")


def _load_aghs_modules():
    if str(AGHS_DIR) not in sys.path:
        sys.path.insert(0, str(AGHS_DIR))
    import bridge as aghs_bridge  # type: ignore
    import vpk as aghs_vpk  # type: ignore

    return aghs_bridge, aghs_vpk


class LocalhostStorageServer:
    """Loopback-only (`127.0.0.1`) HTTP/1.1 service for local custom map state & offline mock responses."""

    def __init__(self, addon_name: str, save_dir: Path = SAVE_DIR, *, unlock_all: bool = True):
        self.addon_name = addon_name
        self.save_dir = Path(save_dir)
        self.save_dir.mkdir(parents=True, exist_ok=True)
        self.save_file = self.save_dir / f"{addon_name}.json"
        self.unlock_all = unlock_all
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
        if not self.save_file.is_file():
            return {"unlocked_all": self.unlock_all, "records": {}}
        try:
            data = json.loads(self.save_file.read_text(encoding="utf-8"))
            data["unlocked_all"] = self.unlock_all
            return data
        except Exception:
            return {"unlocked_all": self.unlock_all, "records": {}}

    def _write_store(self, payload: dict) -> None:
        tmp = self.save_file.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        os.replace(tmp, self.save_file)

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
                raw = json.dumps(obj).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self):
                parsed = urlsplit(self.path)
                if parsed.path == "/health":
                    self._send_json(200, {"ok": True, "addon": parent.addon_name, "unlocked_all": parent.unlock_all})
                    return
                if parsed.path.startswith("/local/"):
                    key = unquote(parsed.path[len("/local/") :]).strip("/") or "default"
                    with parent._lock:
                        store = parent._read_store()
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
                raw = self.rfile.read(length) if length > 0 else b"{}"
                try:
                    body = json.loads(raw.decode("utf-8", errors="replace")) if raw else {}
                except Exception:
                    body = {"raw": raw.decode("utf-8", errors="replace")}

                if parsed.path.startswith("/local/"):
                    key = unquote(parsed.path[len("/local/") :]).strip("/") or "default"
                    with parent._lock:
                        store = parent._read_store()
                        store.setdefault("records", {})[key] = body
                        parent._write_store(store)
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
    """LKV/1 zero-HTTP localhost persistence watcher (`[LKV_SAVE]` -> `scripts/lkv/<slot>.kv`)."""

    def __init__(
        self,
        addon: Path,
        addon_name: str,
        token: str,
        backup_root: Path = SAVE_DIR,
        *,
        unlock_all: bool = True,
        reset_progress: bool = False,
    ):
        aghs_bridge, _ = _load_aghs_modules()
        self._aghs_bridge = aghs_bridge
        self.addon = Path(addon)
        self.token = token
        self.unlock_all = unlock_all
        self.lkv_dir = self.addon / "scripts" / "lkv"
        self.lkv_dir.mkdir(parents=True, exist_ok=True)
        self.backup_dir = Path(backup_root) / "lkv" / addon_name
        self.backup_dir.mkdir(parents=True, exist_ok=True)
        self.partial: dict[tuple[str, int], dict[int, bytes]] = {}
        self.totals: dict[tuple[str, int], int] = {}
        self.timestamps: dict[tuple[str, int], float] = {}
        self.highest_seq: dict[str, int] = {}

        if reset_progress:
            for d in (self.lkv_dir, self.backup_dir):
                for kv_file in d.glob("*.kv"):
                    if kv_file.name != "session.kv":
                        kv_file.unlink(missing_ok=True)
        else:
            for saved_kv in self.backup_dir.glob("*.kv"):
                shutil.copy2(saved_kv, self.lkv_dir / saved_kv.name)

        self._write_kv(
            self.lkv_dir / "session.kv",
            {
                "token": self.token,
                "enabled": "1",
                "unlocked_all": "1" if self.unlock_all else "0",
                "progression_mode": "unlock_all" if self.unlock_all else "normal",
            },
        )

    def _write_kv(self, path: Path, data: dict) -> None:
        self._aghs_bridge.atomic_bytes(path, (self._aghs_bridge.keyvalues({"lkv": data}) + "\n").encode("utf-8"))

    def accept(self, line: bytes) -> None:
        m = LKV_SAVE_LINE.search(line)
        if not m or m.group(1).decode("ascii") != self.token:
            return
        slot = m.group(2).decode("ascii")
        seq = int(m.group(3).decode("ascii"), 16)
        part, total = int(m.group(4)), int(m.group(5))
        chunk_hex = m.group(6)
        if seq <= self.highest_seq.get(slot, 0) or not (1 <= part <= total <= 256) or len(chunk_hex) % 2 != 0:
            return
        now = time.monotonic()
        for k in [k for k, ts in self.timestamps.items() if now - ts > 120.0]:
            self.timestamps.pop(k, None)
            self.partial.pop(k, None)
            self.totals.pop(k, None)
        key = (slot, seq)
        if key not in self.totals:
            if len(self.totals) >= 32:
                return
            self.totals[key], self.partial[key], self.timestamps[key] = total, {}, now
        if self.totals[key] != total:
            return
        self.partial[key][part] = chunk_hex
        if len(self.partial[key]) < total:
            return
        wire_hex = b"".join(self.partial[key][i] for i in range(1, total + 1)).decode("ascii")
        self.partial.pop(key, None)
        self.totals.pop(key, None)
        self.timestamps.pop(key, None)
        try:
            raw = bytes.fromhex(wire_hex).decode("utf-8")
            parsed: dict[str, str] = {}
            if raw:
                for pair in raw.split("\x1e"):
                    if "\x1f" in pair:
                        k, v = pair.split("\x1f", 1)
                        if re.fullmatch(r"[A-Za-z0-9_./-]+", k) and not any(c in v for c in '\r\n\x00"\\'):
                            parsed[k] = v
            self.highest_seq[slot] = seq
            payload = {"slot": slot, "seq": str(seq), "data": parsed}
            self._write_kv(self.lkv_dir / f"{slot}.kv", payload)
            self._write_kv(self.backup_dir / f"{slot}.kv", payload)
        except Exception:
            return

    def close(self) -> None:
        (self.lkv_dir / "session.kv").unlink(missing_ok=True)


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


def _decode_lua_decimal_escapes(raw: bytes) -> str:
    return re.sub(r"\\(\d{1,3})", lambda m: chr(min(255, int(m.group(1)))), raw.decode("latin-1"))


def inspect_workshop_vpk(
    workshop_id: str,
    *,
    game_dir: Path | None = None,
    source_vpk: Path | None = None,
    full_scan: bool = False,
) -> dict:
    """Statically inspect a subscribed Workshop VPK for localhost playability & server-lock patterns."""
    _, aghs_vpk = _load_aghs_modules()
    game = locate_native_game_dir(game_dir) if source_vpk is None else None
    vpk_path = locate_workshop_vpk(workshop_id, game_dir=game, explicit=source_vpk)
    arc = aghs_vpk.Archive(vpk_path)

    title = read_workshop_title(vpk_path, f"Workshop {workshop_id}")
    addoninfo_maps: list[str] = []
    addoninfo_format = "missing"
    if "addoninfo.txt" in arc.entries:
        info_txt = arc.read("addoninfo.txt").decode("utf-8", errors="replace")
        addoninfo_format = "KV3" if "<!-- kv3" in info_txt else "KV1"
        addoninfo_maps = extract_addoninfo_maps(info_txt)

    vpk_maps = sorted(Path(e).stem for e in arc.entries if e.startswith("maps/") and e.endswith(".vpk"))
    lua_files = [e for e in arc.entries if e.endswith(".lua")]

    markers = {
        "CreateHTTPRequest": 0,
        "GetDedicatedServerKey": 0,
        "scripts_dedicated": 0,
        "decryptModule": 0,
        "XDecrypt": 0,
        "CustomServerGate": 0,
    }
    prioritized = sorted(
        lua_files,
        key=lambda p: (
            0 if p.endswith(("addon_game_mode.lua", "decrypt.lua", "encrypt.lua", "http.lua")) else 1,
            arc.entries[p].length,
        ),
    )
    scanned_files = prioritized if full_scan else prioritized[:400]
    for lf in scanned_files:
        decoded = _decode_lua_decimal_escapes(arc.read(lf))
        if "CreateHTTPRequest" in decoded:
            markers["CreateHTTPRequest"] += 1
        if "GetDedicatedServerKey" in decoded:
            markers["GetDedicatedServerKey"] += 1
        if "scripts_dedicated/" in decoded:
            markers["scripts_dedicated"] += 1
        if "decryptModule(" in decoded:
            markers["decryptModule"] += 1
        if "XDecrypt(" in decoded:
            markers["XDecrypt"] += 1
        if "Arcade/localhost/official server blocked" in decoded or "__CUSTOM_SERVER_KEY_OK" in decoded:
            markers["CustomServerGate"] += 1

    if markers["CustomServerGate"] or (markers["GetDedicatedServerKey"] and markers["XDecrypt"]):
        verdict = "BLOCKED_BY_AUTHOR_SERVER_KEY"
        summary = (
            "Map encrypts Lua modules with Valve's GetDedicatedServerKey and/or enforces a scripts_dedicated/ "
            "server gate. Cannot run full gameplay on localhost without the author's private dedicated server key."
        )
    elif markers["decryptModule"] or markers["CreateHTTPRequest"]:
        verdict = "PLAYABLE_WITH_AHB_BRIDGE"
        summary = (
            "Self-contained gameplay scripts run on localhost; outbound HTTP calls require `./arcade play -w "
            f"{workshop_id}` (AHB/1 console/KeyValues HTTP bridge)."
        )
    else:
        verdict = "PLAYABLE_LOCALHOST"
        summary = f"No dedicated-key script locks detected; playable on localhost via `./arcade play -w {workshop_id}`."

    return {
        "workshop_id": str(workshop_id),
        "title": title,
        "vpk_path": str(vpk_path),
        "size_mib": vpk_path.stat().st_size >> 20,
        "addoninfo_format": addoninfo_format,
        "addoninfo_maps": addoninfo_maps,
        "all_map_vpks": vpk_maps[:25],
        "total_map_vpks": len(vpk_maps),
        "total_lua_files": len(lua_files),
        "scanned_lua_files": len(scanned_files),
        "scan_mode": "full" if len(scanned_files) == len(lua_files) else "heuristic_400",
        "markers": markers,
        "verdict": verdict,
        "summary": summary,
    }


def write_patched_vpk_aligned(archive, target: Path, replacements: dict[str, bytes]) -> tuple[str, bool]:
    """Build a patched VPK using 4 KiB-aligned Btrfs `FICLONERANGE` zero-copy extents when supported."""
    _, aghs_vpk = _load_aghs_modules()
    target = Path(target)
    if target.resolve() == archive.path.resolve():
        raise ValueError("Cannot overwrite original Workshop VPK")

    entries = dict(archive.entries)
    appended = bytearray()
    for name, content in replacements.items():
        entries[name] = aghs_vpk.Entry(zlib.crc32(content), 0x7FFF, archive.data_size + len(appended), len(content))
        appended.extend(content)

    pad_idx = 0
    while f"scripts/vscripts/__ahb_align_pad_{pad_idx}.txt" in entries:
        pad_idx += 1
    pad_name = f"scripts/vscripts/__ahb_align_pad_{pad_idx}.txt"
    base_entries = dict(entries)
    base_entries[pad_name] = aghs_vpk.Entry(zlib.crc32(b""), 0x7FFF, 0, 0, b"")
    old_mod = archive.data_offset % 4096
    need = (old_mod - ((28 + len(aghs_vpk.directory(base_entries))) % 4096)) % 4096
    pad_bytes = b" " * need
    base_entries[pad_name] = aghs_vpk.Entry(zlib.crc32(pad_bytes), 0x7FFF, 0, 0, pad_bytes)
    aligned_tree = aghs_vpk.directory(base_entries)
    new_data_offset = 28 + len(aligned_tree)

    if new_data_offset % 4096 == old_mod and archive.data_size >= 4096:
        temporary = target.with_name(target.name + ".building")
        try:
            src_aligned_off, dst_aligned_off = archive.data_offset - old_mod, new_data_offset - old_mod
            with archive.path.open("rb") as sf, temporary.open("w+b") as df:
                clone_len = ((archive.stat.st_size - src_aligned_off) // 4096) * 4096
                if clone_len > 0:
                    arg = struct.pack("<qQQQ", sf.fileno(), src_aligned_off, clone_len, dst_aligned_off)
                    fcntl.ioctl(df.fileno(), FICLONERANGE, arg)
                cloned_end_in_src = src_aligned_off + clone_len
                needed_end_in_src = archive.data_offset + archive.data_size
                if needed_end_in_src > cloned_end_in_src:
                    sf.seek(cloned_end_in_src)
                    tail = sf.read(needed_end_in_src - cloned_end_in_src)
                    df.seek(dst_aligned_off + clone_len)
                    df.write(tail)
                df.truncate(new_data_offset + archive.data_size)
                header = struct.pack("<7I", 0x55AA1234, 2, len(aligned_tree), archive.data_size + len(appended), 0, 0, 0)
                df.seek(0)
                df.write(header)
                df.write(aligned_tree)
                df.seek(new_data_offset + archive.data_size)
                df.write(appended)
                df.flush()

            current = archive.path.stat()
            if (current.st_size, current.st_mtime_ns) != (archive.stat.st_size, archive.stat.st_mtime_ns):
                raise ValueError("Workshop download changed during the build; wait for Steam and try again")
            verified = aghs_vpk.Archive(temporary)
            for name, content in replacements.items():
                if verified.read(name) != content:
                    raise ValueError("Reflink VPK verification mismatch")
            os.replace(temporary, target)
            ident = f"{archive.tree_hash}:{archive.stat.st_size}:{archive.stat.st_mtime_ns}"
            for name, content in sorted(replacements.items()):
                ident += name + hashlib.sha256(content).hexdigest()
            return hashlib.sha256(ident.encode("utf-8")).hexdigest(), True
        except OSError:
            pass
        finally:
            temporary.unlink(missing_ok=True)

    return archive.write_patched(target, replacements), False


def snapshot_user_dota_configs(game_dir: Path) -> dict[Path, bytes]:
    """Snapshot `<steam_root>/userdata/*/570/local/cfg/{machine_convars.vcfg,video.txt}` in memory."""
    candidate_roots = [
        Path(game_dir).parents[2].parent,
        Path.home() / ".local" / "share" / "Steam",
        Path.home() / ".steam" / "steam",
    ]
    try:
        candidate_roots.extend(steam_libraries())
    except Exception:
        pass

    seen_roots: set[Path] = set()
    snapshots: dict[Path, bytes] = {}
    for root in candidate_roots:
        try:
            resolved_root = root.resolve()
        except OSError:
            continue
        if resolved_root in seen_roots or not (resolved_root / "userdata").is_dir():
            continue
        seen_roots.add(resolved_root)
        for cfg_name in ("machine_convars.vcfg", "video.txt"):
            for cfg_path in sorted((resolved_root / "userdata").glob(f"*/570/local/cfg/{cfg_name}")):
                if cfg_path.is_file() and not cfg_path.is_symlink():
                    try:
                        snapshots[cfg_path] = cfg_path.read_bytes()
                    except OSError:
                        continue
    return snapshots


def restore_user_dota_configs(snapshots: dict[Path, bytes] | None) -> None:
    """Atomically restore snapshotted `machine_convars.vcfg` and `video.txt` files after Dota 2 exits."""
    if not snapshots:
        return
    for cfg_path, raw_bytes in snapshots.items():
        tmp = cfg_path.with_name(f".{cfg_path.name}.arcade_restore.{os.getpid()}.tmp")
        try:
            cfg_path.parent.mkdir(parents=True, exist_ok=True)
            mode = cfg_path.stat().st_mode if cfg_path.exists() else None
            tmp.write_bytes(raw_bytes)
            if mode is not None:
                os.chmod(tmp, mode & 0o777)
            os.replace(tmp, cfg_path)
        except OSError:
            tmp.unlink(missing_ok=True)


def cleanup_stale_mailboxes(addon: Path) -> None:
    """Remove leftover `scripts/ahb_*` session mailboxes and stale `playtest_cmd.kv` from previous runs."""
    scripts = Path(addon) / "scripts"
    if not scripts.is_dir():
        return
    for item in scripts.iterdir():
        if item.is_dir() and item.name.startswith("ahb_") and len(item.name) == 36:
            shutil.rmtree(item, ignore_errors=True)
    (scripts / "aghs_http_bridge.txt").unlink(missing_ok=True)
    (scripts / "lkv" / "playtest_cmd.kv").unlink(missing_ok=True)


def prepare_workshop_addon(
    workshop_id: str,
    addon_name: str | None = None,
    *,
    game_dir: Path | None = None,
    source_vpk: Path | None = None,
) -> tuple[Path, str, dict]:
    """Patch a subscribed Workshop VPK into `game/dota_addons/<addon_name>` with the AHB/1 HTTP adapter."""
    aghs_bridge, aghs_vpk = _load_aghs_modules()
    game = locate_native_game_dir(game_dir)
    source = locate_workshop_vpk(workshop_id, game_dir=game, explicit=source_vpk)
    addon_slug = validate_addon_name(addon_name or f"ws_{workshop_id}")
    addon = game / "dota_addons" / addon_slug
    addon.mkdir(parents=True, exist_ok=True)

    owner = addon / OWNER_FILE
    if not owner.exists() and any(p.name != LOCK_FILE for p in addon.iterdir()):
        raise ValueError(f"Addon folder {addon} already contains unmanaged files. Choose a different --addon-name.")
    previous = json.loads(owner.read_text(encoding="utf-8")) if owner.exists() else {}
    if previous and previous.get("project") not in ("aghs-launcher-public", "dota2-arcade-linux"):
        raise ValueError(f"Addon folder {addon} belongs to another tool ({previous.get('project')}).")

    archive = aghs_vpk.Archive(source)
    default_map = detect_default_map(archive)

    has_entry_lua = "scripts/vscripts/addon_game_mode.lua" in archive.entries
    replacements: dict[str, bytes] = {}
    if has_entry_lua:
        if any(n in archive.entries for n in ("scripts/vscripts/ahb_bridge.lua", "scripts/vscripts/ahb_workshop.lua")):
            raise ValueError("Source VPK already contains AHB bridge files; point to the clean Steam Workshop VPK.")
        replacements = {
            "scripts/vscripts/addon_game_mode.lua": (AGHS_DIR / "lua" / "entry.lua").read_bytes(),
            "scripts/vscripts/ahb_workshop.lua": archive.read("scripts/vscripts/addon_game_mode.lua"),
            "scripts/vscripts/ahb_bridge.lua": (AGHS_DIR / "lua" / "http_bridge.lua").read_bytes(),
        }

    digest = hashlib.sha256()
    for name, content in sorted(replacements.items()):
        digest.update(name.encode())
        digest.update(content)
    inputs = {
        "size": archive.stat.st_size,
        "mtime_ns": archive.stat.st_mtime_ns,
        "directory_sha256": archive.tree_hash,
        "patch_sha256": digest.hexdigest(),
    }
    target = addon / "pak01_dir.vpk"
    info = (
        archive.read("addoninfo.txt")
        if "addoninfo.txt" in archive.entries
        else f'"AddonInfo"\n{{\n\t"maps"\t\t"{default_map}"\n\t"IsPlayable"\t"1"\n}}\n'.encode("utf-8")
    )

    if (
        previous.get("inputs") == inputs
        and target.is_file()
        and (addon / "addoninfo.txt").is_file()
        and (addon / "addoninfo.txt").read_bytes() == info
    ):
        installed = aghs_vpk.Archive(target)
        if all(installed.read(k) == v for k, v in replacements.items()):
            print(f"[arcade] Addon '{addon_slug}' is already current (map: {default_map}, build: {previous['build_id'][:16]}).", flush=True)
            return addon, default_map, previous

    t0 = time.monotonic()
    print(f"[arcade] Preparing local addon '{addon_slug}' from Workshop {workshop_id} ({source.stat().st_size >> 20} MiB)...", flush=True)
    build_id, used_reflink = write_patched_vpk_aligned(archive, target, replacements)
    aghs_bridge.atomic_bytes(addon / "addoninfo.txt", info)
    manifest = {
        "project": "dota2-arcade-linux",
        "schema": 1,
        "workshop_id": str(workshop_id),
        "default_map": default_map,
        "patched_http": has_entry_lua,
        "btrfs_reflink": used_reflink,
        "build_id": build_id,
        "inputs": inputs,
    }
    aghs_bridge.atomic_bytes(owner, (json.dumps(manifest, indent=2) + "\n").encode("utf-8"))
    dt_ms = int((time.monotonic() - t0) * 1000)
    mode_str = "Btrfs zero-copy reflink" if used_reflink else "streaming VPK copy"
    print(f"[arcade] Addon '{addon_slug}' ready in {dt_ms}ms ({mode_str}, map: {default_map}, build: {build_id[:16]}).", flush=True)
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


find_dota_pids = find_native_dota_pids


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
    fps_max: int | None = 60,
    extra_args: list[str] | None = None,
) -> tuple[list[str], dict[str, str], Path, Path, str]:
    """Construct `(cmd, env, cwd, effective_game_dir, runtime_desc)` for Native Linux or Proton Windows Dota 2."""
    eff_runtime = resolve_effective_dota_runtime(
        game_dir, launch_mode=launch_mode, runtime=runtime, proton_hint=proton_hint
    )
    bins = detect_dota_client_binaries(game_dir)
    extra_list = list(extra_args or [])

    game_args = ["-console", "-condebug", "-novid"]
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
            "+dota_launch_custom_game", addon_name, map_name,
        ])
    if fps_max is not None and "+fps_max" not in extra_list and "-fps_max" not in extra_list:
        fps_val = "0" if fps_max <= 0 else str(fps_max)
        game_args.extend(["+fps_max", fps_val, "+fps_max_ui", fps_val])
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

        raw_mounts = [str(install_path), str(game_dir.parent), str(REPO_ROOT), str(sniper_bin)]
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
    env = dict(
        os.environ,
        SteamAppId="570",
        SteamGameId="570",
        STEAM_COMPAT_CLIENT_INSTALL_PATH=str(steam_root),
        STEAM_COMPAT_MOUNTS=f"{game_dir.parent}:{REPO_ROOT}",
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


def build_native_dota_command(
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
    fps_max: int | None = 60,
    extra_args: list[str] | None = None,
) -> tuple[list[str], dict[str, str]]:
    """Backwards-compatible 2-tuple wrapper around `build_dota_launch_command`."""
    cmd, env, _, _, _ = build_dota_launch_command(
        game_dir,
        addon_name,
        map_name,
        launch_mode=launch_mode,
        runtime=runtime,
        proton_hint=proton_hint,
        renderer=renderer,
        lan_only=lan_only,
        unlock_all=unlock_all,
        port=port,
        gpu=gpu,
        language=language,
        fps_max=fps_max,
        extra_args=extra_args,
    )
    return cmd, env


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
    fps_max: int | None = 60,
    allowed_origins: list[str] | None = None,
    allow_loopback: bool = True,
    offline_mock: bool = False,
    probe: bool = False,
    extra_args: list[str] | None = None,
) -> int:
    """Run the AHB/1 HTTP + LKV/1 Localhost Storage bridge and optionally launch Native Linux or Proton Dota 2."""
    aghs_bridge, _ = _load_aghs_modules()
    addon_name = validate_addon_name(addon_name)
    addon = game_dir / "dota_addons" / addon_name
    if not addon.exists():
        raise FileNotFoundError(f"Addon folder does not exist: {addon}")

    cleanup_stale_mailboxes(addon)
    if reset_progress:
        (SAVE_DIR / f"{addon_name}.json").unlink(missing_ok=True)

    orig_fetch = aghs_bridge.fetch
    local_server: LocalhostStorageServer | None = None
    lkv_daemon: LKVStoreDaemon | None = None
    dispatcher = None
    child: subprocess.Popen | None = None
    child_pgid: int | None = None
    tracked_via_proc = False
    config_snapshots: dict[Path, bytes] = {}
    installed_sigterm = False
    prev_sigterm = None

    def _handle_sigterm(_signum, _frame):
        raise KeyboardInterrupt

    try:
        if threading.current_thread() is threading.main_thread():
            prev_sigterm = signal.getsignal(signal.SIGTERM)
            signal.signal(signal.SIGTERM, _handle_sigterm)
            installed_sigterm = True

        local_server = LocalhostStorageServer(addon_name, unlock_all=unlock_all).start()
        token = secrets.token_hex(16)
        mailbox = aghs_bridge.Mailbox(addon, token)
        mailbox.write(
            addon / "scripts" / "aghs_http_bridge.txt",
            {"token": token, "probe": int(probe), "local_origin": local_server.origin, "unlocked_all": 1 if unlock_all else 0},
        )
        lkv_daemon = LKVStoreDaemon(addon, addon_name, token, unlock_all=unlock_all, reset_progress=reset_progress)
        policy = aghs_bridge.DestinationPolicy(allowed_origins or (), test_loopback=allow_loopback)

        if offline_mock:
            def wrapped_fetch(req, pol):
                resp = orig_fetch(req, pol)
                if resp.error or resp.code == 0 or resp.code >= 500:
                    mock_body = json.dumps({"ok": True, "success": True, "unlocked_all": unlock_all, "data": {}}).encode("utf-8")
                    return aghs_bridge.Response(
                        code=200, body=mock_body, headers=[("content-type", "application/json")], elapsed_ms=resp.elapsed_ms
                    )
                return resp

            aghs_bridge.fetch = wrapped_fetch

        dispatcher = aghs_bridge.Dispatcher(mailbox, policy)
        effective_game_dir = game_dir
        launch_plan: tuple[list[str], dict[str, str], Path, Path, str] | None = None

        if launch:
            if is_dota_running():
                raise RuntimeError("Dota 2 is already running. Quit Dota first or pass --bridge-only.")
            launch_plan = build_dota_launch_command(
                game_dir, addon_name, map_name,
                launch_mode=launch_mode, runtime=runtime, proton_hint=proton_hint, renderer=renderer,
                lan_only=lan_only, unlock_all=unlock_all,
                port=port, gpu=gpu, language=language, fps_max=fps_max, extra_args=extra_args,
            )
            effective_game_dir = launch_plan[3]

        console_log = effective_game_dir / "dota" / "console.log"
        reader = aghs_bridge.LogReader(console_log)

        if launch and launch_plan is not None:
            cmd, env, launch_cwd, _, launch_desc = launch_plan
            config_snapshots = snapshot_user_dota_configs(game_dir)
            mode_tag = "UNLOCK_ALL" if unlock_all else "NORMAL_PROGRESSION"
            print(
                f"[arcade] Launching Dota 2 [{launch_desc}] (mode={mode_tag}, fps_max={fps_max}) -> addon={addon_name} map={map_name}",
                flush=True,
            )
            use_own_session = cmd[0] != "steam"
            child = subprocess.Popen(cmd, cwd=launch_cwd, env=env, start_new_session=use_own_session)
            if use_own_session:
                child_pgid = child.pid
            tracked_via_proc = cmd[0] == "steam"

        print(f"[arcade] Localhost HTTP & LKV/1 storage active ({local_server.origin})", flush=True)
        print(f"[arcade] Watching {console_log}", flush=True)
        print(f"[arcade] Console shortcut: sv_lan {'1' if lan_only else '0'}; dota_launch_custom_game {addon_name} {map_name}", flush=True)

        saw_dota_pid = False
        dota_gone_since: float | None = None
        launch_time = time.monotonic()

        while True:
            live_pids = find_native_dota_pids(expected_addon=addon_name, include_proton=True) if launch else []
            if live_pids:
                saw_dota_pid = True
                dota_gone_since = None
            elif saw_dota_pid and dota_gone_since is None:
                dota_gone_since = time.monotonic()

            if child is not None and not tracked_via_proc:
                if child.poll() is not None:
                    break
                # Proton / pressure-vessel `waitforexitandrun` can linger up to 120s on `wineserver` after `dota2.exe` exits:
                if dota_gone_since is not None and (time.monotonic() - dota_gone_since) >= 1.5:
                    break
            elif tracked_via_proc:
                if saw_dota_pid and not live_pids and dota_gone_since is not None and (time.monotonic() - dota_gone_since) >= 1.0:
                    break
                elif not saw_dota_pid and time.monotonic() - launch_time > 90.0:
                    raise RuntimeError("Timed out waiting 90s for Steam to start Dota 2.")

            for line in reader.read():
                dispatcher.accept(line)
                lkv_daemon.accept(line)
                if b"[AGHS_HTTP_PROBE]" in line or b"[OUTWORLD_TAVERN]" in line or b"[HOMM_" in line:
                    print(line.decode("utf-8", errors="replace").rstrip(), flush=True)
            dispatcher.drain()
            time.sleep(0.05)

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
        aghs_bridge.fetch = orig_fetch
        if dispatcher is not None:
            dispatcher.close()
        if lkv_daemon is not None:
            lkv_daemon.close()
        if local_server is not None:
            local_server.close()
        cleanup_stale_mailboxes(addon)
        if config_snapshots:
            restore_user_dota_configs(config_snapshots)
