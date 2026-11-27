# SPDX-License-Identifier: MIT
# Adapted from `leamare/dota2-tools-linux` (`vconsole.py` & `terminal.py`, MIT License).
"""Source 2 VConsole TCP (`127.0.0.1:29000`) client, LKV command mailbox dispatcher, and Linux terminal launcher.

Maintains a single persistent TCP connection per game session: under Wine/Proton, Dota 2 accepts
one VConsole socket at a time, and rapid connect/disconnect churn during map load can crash the engine.
For `outworld_tavern` live playtesting, `dispatch_arcade_command` uses the atomic `scripts/lkv/playtest_cmd.kv`
mailbox as the primary channel and falls back to TCP `127.0.0.1:29000` `CMND` packets only when needed.
Pure Python 3.11+ standard library.
"""
from __future__ import annotations

import importlib
import os
from pathlib import Path
import re
import shlex
import shutil
import socket
import struct
import subprocess
import sys
import threading
import time
from typing import Callable

from .ahb_bridge import atomic_bytes, keyvalues
from .steam_locator import detect_dota_client_binaries, is_dota_running, locate_native_game_dir, validate_addon_name

REPO_ROOT = Path(__file__).resolve().parents[2]

_MAILBOX_SEQ_FILE_RE = re.compile(r'"seq"\s+"(\d+)"')
_MAILBOX_SEQ_LOG_RE = re.compile(rb"\[OT_MAILBOX\]\s+seq=(\d+)\b")

_CONVAR_TO_MAILBOX_CMD: dict[str, str] = {
    "ot_force_biome": "biome",
    "ot_bench_200v200": "bench_200v200",
    "ot_cam_tour": "cam_tour",
    "ot_test_universal_spells": "test_universal_spells",
    "ot_cmd_move_unit": "swap_units",
}

TERMINALS: dict[str, list[str]] = {
    "kitty": ["kitty"],
    "foot": ["foot"],
    "alacritty": ["alacritty", "-e"],
    "ghostty": ["ghostty", "-e"],
    "wezterm": ["wezterm", "start", "--"],
    "konsole": ["konsole", "-e"],
    "gnome-terminal": ["gnome-terminal", "--"],
    "ptyxis": ["ptyxis", "--"],
    "kgx": ["kgx", "--"],
    "xfce4-terminal": ["xfce4-terminal", "-x"],
    "mate-terminal": ["mate-terminal", "-x"],
    "lxterminal": ["lxterminal", "-e"],
    "terminator": ["terminator", "-x"],
    "tilix": ["tilix", "-e"],
    "st": ["st", "-e"],
    "xterm": ["xterm", "-e"],
    "x-terminal-emulator": ["x-terminal-emulator", "-e"],
}

DESKTOP_TERMINALS: dict[str, list[str]] = {
    "Hyprland": ["kitty", "foot", "alacritty", "ghostty", "wezterm"],
    "KDE": ["konsole"],
    "GNOME": ["ptyxis", "kgx", "gnome-terminal"],
    "XFCE": ["xfce4-terminal"],
    "MATE": ["mate-terminal"],
    "LXQt": ["qterminal"],
    "X-Cinnamon": ["gnome-terminal"],
}


def installed_terminals() -> list[str]:
    """Return known terminal emulators present on `PATH`."""
    return [name for name in TERMINALS if shutil.which(name)]


def detect_terminal() -> str:
    """Detect the preferred terminal emulator (`$TERMINAL`, Hyprland/desktop native, else first installed)."""
    hypr_kitty = Path.home() / ".config" / "hypr" / "kitty" / "kitty.conf"
    if os.environ.get("HYPRLAND_INSTANCE_SIGNATURE") and hypr_kitty.is_file() and shutil.which("kitty"):
        return f"kitty --class kitty-float --config {hypr_kitty}"
    env = os.environ.get("TERMINAL", "").strip()
    if env:
        parts = shlex.split(env)
        if parts and shutil.which(parts[0]):
            return env
    for desktop in os.environ.get("XDG_CURRENT_DESKTOP", "").split(":"):
        for name in DESKTOP_TERMINALS.get(desktop, ()):
            if shutil.which(name):
                return name
    have = installed_terminals()
    return have[0] if have else ""


def build_terminal_command(setting: str, argv: list[str]) -> list[str]:
    """Construct the argv opening a terminal window to execute `argv`."""
    chosen = (setting or "").strip() or detect_terminal()
    if not chosen:
        raise RuntimeError("No supported terminal emulator found on PATH; set `terminal` in `.dota2_tools/settings.json`.")
    if "{}" in chosen:
        head, _, tail = chosen.partition("{}")
        return [*shlex.split(head), *argv, *shlex.split(tail)]
    parts = shlex.split(chosen)
    if len(parts) == 1 and parts[0] in TERMINALS:
        return [*TERMINALS[parts[0]], *argv]
    return [*parts, *(["-e"] if len(parts) == 1 else []), *argv]


def open_vconsole_terminal(tools_dir: Path, terminal_setting: str = "", port: int = 29000) -> list[str]:
    """Spawn a detached terminal window running `./arcade tools --dir <tools_dir> vconsole --port <port>`."""
    arcade_script = REPO_ROOT / "arcade"
    if arcade_script.is_file():
        base_argv = [str(arcade_script)]
    else:
        base_argv = [sys.executable, "-m", "arcade_linux.cli"]
    argv = [*base_argv, "tools", "--dir", str(tools_dir), "vconsole", "--port", str(port)]
    cmd = build_terminal_command(terminal_setting, argv)
    subprocess.Popen(cmd, start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return cmd


class VConsole:
    """Persistent Source 2 VConsole binary protocol client (`CMND` / `PRNT`, version `0x00D40000`)."""

    def __init__(self, port: int = 29000) -> None:
        self.port = int(port)
        self.sock: socket.socket | None = None
        self.lines: list[str] = []
        self.lock = threading.Lock()
        self.reader: threading.Thread | None = None

    def connect(self, timeout: float = 600.0, alive: Callable[[], bool] = lambda: True) -> bool:
        """Connect to `127.0.0.1:<port>`, retrying until the game listens or `alive()` returns False."""
        end = time.monotonic() + timeout
        while time.monotonic() < end and alive():
            try:
                sock = socket.create_connection(("127.0.0.1", self.port), timeout=5.0)
                sock.settimeout(None)
                self.sock = sock
                self.reader = threading.Thread(target=self._read, daemon=True)
                self.reader.start()
                return True
            except OSError:
                time.sleep(2.0)
        return False

    def _read(self) -> None:
        sock = self.sock
        if sock is None:
            return
        buf = b""
        while True:
            try:
                d = sock.recv(1 << 16)
            except OSError:
                break
            if not d:
                break
            buf += d
            while len(buf) >= 12:
                kind = buf[:4]
                _, length, _ = struct.unpack(">IHH", buf[4:12])
                if length < 12 or len(buf) < length:
                    break
                body, buf = buf[12:length], buf[length:]
                if kind == b"PRNT" and len(body) > 28:
                    text = body[28:].split(b"\x00", 1)[0].decode("utf-8", "replace")
                    with self.lock:
                        self.lines.extend(text.splitlines() or [""])

    def send(self, command: str) -> None:
        if self.sock is None:
            raise OSError("VConsole is not connected")
        body = command.encode("utf-8") + b"\x00"
        self.sock.sendall(b"CMND" + struct.pack(">IHH", 0x00D40000, 12 + len(body), 0) + body)

    def mark(self) -> int:
        with self.lock:
            return len(self.lines)

    def wait_for(
        self,
        pattern: str,
        timeout: float = 300.0,
        since: int = 0,
        alive: Callable[[], bool] = lambda: True,
    ) -> str | None:
        rx = re.compile(pattern)
        end = time.monotonic() + timeout
        i = since
        while time.monotonic() < end and alive():
            with self.lock:
                new = self.lines[i:]
                i = len(self.lines)
            for ln in new:
                if rx.search(ln):
                    return ln
            time.sleep(0.25)
        return None

    def wait_loaded(self, timeout: float = 900.0, alive: Callable[[], bool] = lambda: True) -> str | None:
        return self.wait_for(r"signon state \w+ -> SIGNONSTATE_FULL", timeout=timeout, alive=alive)

    def close(self) -> None:
        if self.sock is not None:
            try:
                self.sock.close()
            except OSError:
                pass
            self.sock = None


def resolve_active_console_log(game_dir: Path | None = None) -> Path:
    """Resolve the active Dota 2 `console.log` across Steam `game/dota/` and Workshop Tools."""
    base_game = locate_native_game_dir(game_dir)
    candidates = [base_game / "dota" / "console.log"]
    try:
        bins = detect_dota_client_binaries(base_game)
        ws_exe = bins.get("workshop_exe")
        if ws_exe is not None:
            candidates.append(ws_exe.parents[2] / "dota" / "console.log")
    except Exception:
        pass
    existing = [p for p in candidates if p.is_file()]
    if existing:
        return max(existing, key=lambda p: p.stat().st_mtime_ns)
    return candidates[0]


def _read_log_delta(log_path: Path, start_offset: int) -> bytes:
    if not log_path.is_file():
        return b""
    try:
        size = log_path.stat().st_size
        offset = 0 if size < start_offset else start_offset
        with log_path.open("rb") as fh:
            fh.seek(offset)
            return fh.read()
    except OSError:
        return b""


def _next_mailbox_seq(cmd_kv_path: Path, log_path: Path) -> int:
    seq = 0
    if cmd_kv_path.is_file():
        try:
            m = _MAILBOX_SEQ_FILE_RE.search(cmd_kv_path.read_text(encoding="utf-8", errors="replace"))
            if m:
                seq = max(seq, int(m.group(1)))
        except OSError:
            pass
    if log_path.is_file():
        try:
            size = log_path.stat().st_size
            tail_start = max(0, size - (2 << 20))
            with log_path.open("rb") as fh:
                fh.seek(tail_start)
                chunk = fh.read()
            for m_log in _MAILBOX_SEQ_LOG_RE.finditer(chunk):
                seq = max(seq, int(m_log.group(1)))
        except OSError:
            pass
    return seq + 1


def _sanitize_kv_token(val: str) -> str:
    return "".join(ch for ch in val if ch not in '\r\n\x00"\\')


def _parse_mailbox_tokens(command_line: str) -> dict[str, str]:
    try:
        tokens = shlex.split(command_line.strip())
    except ValueError:
        tokens = command_line.strip().split()
    if not tokens:
        raise ValueError("Command string cannot be empty.")
    raw_cmd = tokens[0]
    mapped = _CONVAR_TO_MAILBOX_CMD.get(raw_cmd)
    if mapped is None:
        if raw_cmd.startswith("ot_cmd_"):
            mapped = raw_cmd[len("ot_cmd_") :]
        else:
            mapped = raw_cmd
    args = [_sanitize_kv_token(t) for t in tokens[1:]]
    return {
        "cmd": _sanitize_kv_token(mapped),
        "a1": args[0] if len(args) > 0 else "",
        "a2": args[1] if len(args) > 1 else "",
        "a3": args[2] if len(args) > 2 else "",
        "a4": args[3] if len(args) > 3 else "",
        "s1": _sanitize_kv_token(" ".join(tokens[1:])),
    }


def _send_vconsole_oneshot(command_line: str, port: int, wait_sec: float) -> tuple[bool, list[str]]:
    vc = VConsole(port=port)
    try:
        sock = socket.create_connection(("127.0.0.1", int(port)), timeout=0.6)
        sock.settimeout(None)
        vc.sock = sock
        vc.reader = threading.Thread(target=vc._read, daemon=True)
        vc.reader.start()
        mark = vc.mark()
        vc.send(command_line)
        if wait_sec > 0:
            time.sleep(wait_sec)
        with vc.lock:
            vc_lines = list(vc.lines[mark:])
        return True, vc_lines
    except OSError:
        return False, []
    finally:
        vc.close()


def dispatch_arcade_command(
    command_line: str,
    *,
    addon_name: str = "outworld_tavern",
    wait_sec: float = 0.8,
    port: int = 29000,
    game_dir: Path | None = None,
) -> tuple[str, int | None, str]:
    """Send `command_line` via `scripts/lkv/playtest_cmd.kv` (primary) or TCP `:29000` (fallback) and return `(channel, seq, delta_log)`."""
    cmd_clean = command_line.strip()
    if not cmd_clean:
        raise ValueError("Pass a non-empty command string to `./arcade cmd`.")

    slug = validate_addon_name(addon_name)
    base_game = locate_native_game_dir(game_dir)
    log_path = resolve_active_console_log(base_game)
    start_offset = log_path.stat().st_size if log_path.is_file() else 0

    lkv_dir = base_game / "dota_addons" / slug / "scripts" / "lkv"
    mailbox_active = lkv_dir.is_dir() and (
        (lkv_dir / "session.kv").is_file()
        or (lkv_dir / "playtest_enable.kv").is_file()
        or is_dota_running()
    )

    wait_clamped = max(0.0, float(wait_sec))

    if mailbox_active:
        cmd_kv_path = lkv_dir / "playtest_cmd.kv"
        seq = _next_mailbox_seq(cmd_kv_path, log_path)
        fields = _parse_mailbox_tokens(cmd_clean)
        payload = {"seq": str(seq), **fields}
        atomic_bytes(cmd_kv_path, (keyvalues({"playtest": payload}) + "\n").encode("utf-8"))

        deadline = time.monotonic() + wait_clamped
        ack_re = re.compile(rf"\[OT_MAILBOX\]\s+seq={seq}\b[^\r\n]*\bstatus=(OK|UNHANDLED)\b".encode("ascii"))
        saw_ok = False
        saw_unhandled = False
        while time.monotonic() < deadline:
            delta = _read_log_delta(log_path, start_offset)
            m_ack = ack_re.search(delta)
            if m_ack is not None:
                if m_ack.group(1) == b"OK":
                    saw_ok = True
                    # Give synchronous VScript command handlers a brief window to flush output lines:
                    rem = min(0.15, max(0.0, deadline - time.monotonic()))
                    if rem > 0:
                        time.sleep(rem)
                else:
                    saw_unhandled = True
                break
            time.sleep(0.05)

        if saw_ok:
            delta_bytes = _read_log_delta(log_path, start_offset)
            return "mailbox", seq, delta_bytes.decode("utf-8", errors="replace")

        # Fallback to TCP VConsole on `status=UNHANDLED` or missing `[OT_MAILBOX] ... status=OK` ack:
        vc_log_offset = log_path.stat().st_size if log_path.is_file() else start_offset
        vc_wait = wait_clamped if saw_unhandled else max(0.25, min(wait_clamped, 0.5))
        ok_vc, vc_lines = _send_vconsole_oneshot(cmd_clean, port=port, wait_sec=vc_wait)
        if ok_vc:
            vc_delta = _read_log_delta(log_path, vc_log_offset).decode("utf-8", errors="replace")
            merged = vc_delta if vc_delta.strip() else "\n".join(vc_lines)
            return "vconsole", None, merged

        if not saw_unhandled and (lkv_dir / "session.kv").is_file() and not is_dota_running():
            delta_bytes = _read_log_delta(log_path, start_offset)
            return "mailbox", seq, delta_bytes.decode("utf-8", errors="replace")

        reason = "returned status=UNHANDLED" if saw_unhandled else f"did not ack seq={seq} within {wait_clamped:.2f}s"
        raise RuntimeError(
            f"LKV mailbox {reason} for {cmd_clean!r}, and fallback TCP VConsole (127.0.0.1:{port}) is unreachable."
        )

    ok_vc, vc_lines = _send_vconsole_oneshot(cmd_clean, port=port, wait_sec=wait_clamped)
    if ok_vc:
        delta_after = _read_log_delta(log_path, start_offset).decode("utf-8", errors="replace")
        merged = delta_after if delta_after.strip() else "\n".join(vc_lines)
        return "vconsole", None, merged

    raise RuntimeError(
        f"Neither active LKV mailbox ({lkv_dir}) nor TCP VConsole (127.0.0.1:{port}) is reachable. "
        f"Launch `{slug}` first via `./arcade play -a {slug}`."
    )


def run_vconsole_shell(port: int = 29000) -> int:
    """Interactive terminal VConsole session; reconnects across game restarts until `Ctrl+D` / `Ctrl+C`."""
    try:
        importlib.import_module("readline")
    except ImportError:
        pass

    state: dict[str, object] = {"vc": None, "up": False}
    stop = threading.Event()

    def _keep_connected() -> None:
        while not stop.is_set():
            print(f"[vconsole] Waiting for Dota 2 VConsole on 127.0.0.1:{port} (start game with -vconsole)...", flush=True)
            vc = VConsole(port)
            if not vc.connect(timeout=1e9, alive=lambda: not stop.is_set()):
                return
            state["vc"] = vc
            state["up"] = True
            print("[vconsole] Connected — type console commands and press Enter (Ctrl+D to quit).", flush=True)
            shown = 0
            while not stop.is_set() and vc.reader is not None and vc.reader.is_alive():
                with vc.lock:
                    new = vc.lines[shown:]
                    shown = len(vc.lines)
                for line in new:
                    print(line, flush=True)
                time.sleep(0.1)
            state["up"] = False
            vc.close()
            if not stop.is_set():
                print("[vconsole] Game closed; waiting for next session...", flush=True)
                time.sleep(2.0)

    threading.Thread(target=_keep_connected, daemon=True).start()
    try:
        while True:
            line = input()
            if not line.strip():
                continue
            vc_obj = state.get("vc")
            if state.get("up") and isinstance(vc_obj, VConsole):
                try:
                    vc_obj.send(line)
                except OSError:
                    print("[vconsole] Command not sent: connection dropped.", flush=True)
            else:
                print("[vconsole] Not connected yet.", flush=True)
    except (EOFError, KeyboardInterrupt):
        pass
    finally:
        stop.set()
        vc_obj = state.get("vc")
        if isinstance(vc_obj, VConsole):
            vc_obj.close()
    return 0
