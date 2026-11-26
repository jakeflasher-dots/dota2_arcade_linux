# SPDX-License-Identifier: MIT
# Adapted from `leamare/dota2-tools-linux` (`vconsole.py` & `terminal.py`, MIT License).
"""Source 2 VConsole TCP (`127.0.0.1:29000`) client and Hyprland/Linux terminal launcher.

Maintains a single persistent TCP connection per game session: under Wine/Proton, Dota 2 accepts
one VConsole socket at a time, and rapid connect/disconnect churn during map load can crash the engine.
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

REPO_ROOT = Path(__file__).resolve().parents[2]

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
