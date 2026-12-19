"""Lotus Sandbox summaries. Reuse the local console drain, with no network endpoint."""
from __future__ import annotations

import argparse
import csv
from datetime import datetime, timezone
import io
import json
import math
import os
from pathlib import Path
import re
import secrets
import sys
import time
import zlib

from .ahb_bridge import atomic_bytes, keyvalues
from .lotus_build import SANDBOX

OUTPUT = Path("/home/jakeshea/Documents/lotus_ascent_telemetry")
_MARKER = b"[LOTUS_RESULT] "
_FRAME_BYTES = 384
_MAX_BYTES = 256 * 1024
_MAX_PENDING = 8
_MAX_AGE = 10.0
_FRAME = re.compile(rb"(\d{1,6}) (\d{1,10}) (\d{1,3}) (\d{1,3}) ([0-9a-f]{2,768})[ \t\r]*$")
_FIELDS = ("hp", "maxHp", "stamina", "maxStamina", "mana", "maxMana",
           "damage", "hpDamage", "staminaDamage", "dps", "healing", "attacks", "impacts", "misses",
           "casts", "physical", "magical", "pure", "maxHit", "guard", "deflect", "breaks", "firstBreak",
           "exposedSeconds", "refills")
_COLUMNS = ("batchId", "index", "total", "hero", "heroName", "opponent", "result", "reason",
            "seconds", "seed", "level", "stage", "phase", "control", "ai", "preset", "timeout", "revision")
_HEADER = (*_COLUMNS, *(f"{side}_{field}" for side in ("commander", "enemy") for field in _FIELDS), "jsonFile")


def arena_request(args: argparse.Namespace, addon: Path) -> dict[str, str | int | float] | None:
    options = {k: v for k in ("only", "exclude", "seed", "timeout", "opponent")
               if (v := getattr(args, "arena_" + k)) is not None}
    if not args.arena_sweep:
        if options:
            raise ValueError("Arena batch options require --arena-sweep")
        return None
    if args.addon != "lotus_ascent" or args.workshop_id or args.map not in (None, SANDBOX):
        raise ValueError("--arena-sweep requires --addon lotus_ascent --map lotus_sandbox")
    if args.prepare_only or args.bridge_only:
        raise ValueError("--arena-sweep needs a fresh Sandbox launch")
    if "seed" in options and not 1 <= options["seed"] <= 2147483646:
        raise ValueError("--arena-seed must be between 1 and 2147483646")
    if "timeout" in options and (not math.isfinite(options["timeout"]) or options["timeout"] <= 0):
        raise ValueError("--arena-timeout must be a positive number of seconds")

    from .lotus_appearance import commander_heroes
    roster = set(commander_heroes(addon))
    selected = roster
    for key in ("only", "exclude"):
        if key not in options:
            continue
        ids = [part.strip().upper() for part in options[key].split(",")]
        if not all(ids) or set(ids) - roster or len(set(ids)) != len(ids):
            raise ValueError(f"--arena-{key} needs distinct Commander IDs from the roster, e.g. CM021,CM050")
        options[key] = ",".join(ids)
        selected = set(ids) if key == "only" else selected.difference(ids)
    if not selected:
        raise ValueError("Arena filters exclude every Commander")
    return options


def _kv(path: Path, fields: dict) -> None:
    atomic_bytes(path, (keyvalues({"lotus": fields}) + "\n").encode(), mode=0o600)


def _problem(exc: Exception) -> str:
    # Keep errors safe for both KeyValues and an in-game text notification.
    return re.sub(r'[^a-zA-Z0-9 .,()_:/.+-]', " ", str(exc))[:200] or type(exc).__name__


def _unique_fields(fields: list[tuple]) -> dict:
    obj = dict(fields)
    if len(fields) != len(obj):
        raise ValueError("Duplicate JSON field")
    return obj


def _cell(value: object) -> object:
    if isinstance(value, str):
        if value.lstrip().startswith(("=", "+", "-", "@")):
            return "'" + value
    elif value is not None and type(value) not in (int, float, bool):
        raise ValueError("Expected a scalar CSV column")
    return value


def _row(record: dict, batch: dict, filename: str, first: bool) -> bytes:
    values = {**record, "batchId": batch["id"], "opponent": batch["opponent"],
              "index": batch["index"], "total": batch["total"], "timeout": batch["timeout"],
              "phase": 2 if record.get("phase") == 2 else None}
    cells = [values.get(name) for name in _COLUMNS]
    for side in ("commander", "enemy"):
        stats = record.get(side)
        if stats is not None and not isinstance(stats, dict):
            raise ValueError(f"Invalid {side} summary")
        cells.extend((stats or {}).get(name) for name in _FIELDS)
    stream = io.StringIO(newline="")
    writer = csv.writer(stream, lineterminator="\n")
    if first:
        writer.writerow(_HEADER)
    writer.writerow([*map(_cell, cells), filename])
    return stream.getvalue().encode("utf-8")


class LotusTelemetry:
    """One reader per launch. The game supplies no file names or paths."""

    def __init__(self, addon: Path, sweep: dict | None):
        self.session = "lt" + secrets.token_hex(12)
        self.stem = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ_") + self.session[2:12]
        self.request = addon / "scripts" / "lotus_telemetry.kv"
        self.ack = addon / "scripts" / "lotus_telemetry_ack.kv"
        self.pending: dict[str, tuple[float, int, int, bytearray]] = {}
        self.replies: dict[str, str] = {}
        self.count = 0
        self.batch: tuple[str, int, int, Path] | None = None
        self.csv_identity: tuple[int, int, int] | None = None
        self.sweep_pending = sweep is not None
        try:
            self.request.unlink(missing_ok=True)
            self.ack.unlink(missing_ok=True)
            OUTPUT.mkdir(mode=0o700, parents=True, exist_ok=True)
            if not os.access(OUTPUT, os.W_OK | os.X_OK):
                raise PermissionError(f"Cannot write to {OUTPUT}")
            _kv(self.ack, {"session": self.session})
            _kv(self.request, {"session": self.session, "version": 1, "sweep": int(sweep is not None),
                               **(sweep or {})})
        except OSError as exc:
            self.close()
            if sweep is not None:
                raise RuntimeError(f"Cannot prepare Arena results: {exc}") from exc
            print(f"[Lotus] Sandbox summaries unavailable: {exc}", file=sys.stderr, flush=True)
            return
        print(f"[Lotus] Sandbox summaries → {OUTPUT}", flush=True)

    def close(self) -> None:
        self.expire_incomplete(final=True)
        for path in (self.request, self.ack):
            try:
                path.unlink(missing_ok=True)
            except OSError as exc:
                print(f"[Lotus] Cannot remove launch file {path}: {exc}", file=sys.stderr, flush=True)
        if self.batch:
            _, index, total, path = self.batch
            if index < total:
                print(f"[Lotus] Arena stopped at {index}/{total}. Saved rows remain in {path}", flush=True)

    def _reply(self, key: str, message: str) -> bool:
        self.pending.pop(key, None)
        self.replies[key] = message
        if len(self.replies) > 2 * _MAX_PENDING:
            self.replies.pop(next(iter(self.replies)))
        try:
            _kv(self.ack, {"session": self.session, **self.replies})
        except OSError as exc:
            print(f"[Lotus] Cannot acknowledge {key}: {exc}", file=sys.stderr, flush=True)
            return False
        return True

    def _reject(self, key: str, exc: Exception) -> None:
        print(f"[Lotus] Cannot save fight {key}: {exc}", file=sys.stderr, flush=True)
        self._reply(key, "Failed: " + _problem(exc))

    def expire_incomplete(self, *, final: bool = False) -> None:
        if not self.pending:
            return
        cutoff = time.monotonic() - _MAX_AGE
        for key, (started, length, _, data) in tuple(self.pending.items()):
            if final or started <= cutoff:
                self._reject(key, ValueError(f"Incomplete summary ({len(data)} of {length} bytes)"))

    def accept(self, line: bytes) -> bool:
        if _MARKER not in line:
            return False
        _, _, body = line.partition(_MARKER)
        tag, _, body = body.partition(b" ")
        if tag != self.session.encode("ascii"):
            return False
        if self.sweep_pending and body.rstrip() == b"claimed":
            self.sweep_pending = False
            try:
                _kv(self.request, {"session": self.session, "version": 1, "sweep": 0})
            except OSError as exc:
                print(f"[Lotus] Cannot retire the Arena request: {exc}", file=sys.stderr, flush=True)
            return True
        token, _, frame = body.partition(b" ")
        if not re.fullmatch(rb"r[A-Za-z0-9_]{1,60}", token):
            print("[Lotus] Invalid summary identifier", file=sys.stderr, flush=True)
            return True
        key = token.decode("ascii")
        if key in self.replies:
            return True
        try:
            match = _FRAME.fullmatch(frame)
            if not match:
                raise ValueError("Invalid or truncated summary frame")
            length, checksum, part, total = map(int, match.groups()[:4])
            if not 0 < length <= _MAX_BYTES or total != (length + _FRAME_BYTES - 1) // _FRAME_BYTES:
                raise ValueError("Invalid summary size or frame count")
            if not 1 <= part <= total:
                raise ValueError("Invalid frame index")
            if key not in self.pending:
                if len(self.pending) >= _MAX_PENDING:
                    raise ValueError("Too many pending summaries")
                self.pending[key] = (time.monotonic(), length, checksum, bytearray())
            _, size, check, data = self.pending[key]
            if size != length or check != checksum or len(data) != (part - 1) * _FRAME_BYTES:
                raise ValueError("Missing or out-of-order summary frame")
            data.extend(bytes.fromhex(match[5].decode("ascii")))
            if len(data) != min(length, part * _FRAME_BYTES):
                raise ValueError("Truncated summary frame")
            if part != total:
                return True
            if zlib.adler32(data) != checksum:
                raise ValueError("Summary checksum mismatch")
            record = json.loads(data.decode("utf-8"), object_pairs_hook=_unique_fields)
            message = self._save(record)
        except (ValueError, TypeError, RecursionError, OverflowError, OSError, KeyError) as exc:
            self._reject(key, exc)
        else:
            if self._reply(key, "ok"):
                print(f"[Lotus] {message}", flush=True)
        return True

    def _save(self, record: dict) -> str:
        if not isinstance(record, dict) or record.get("kind") != "sandbox":
            raise ValueError("Expected a Sandbox result")
        stage = record.get("stage")
        if stage not in ("arena", "lair", "fortress") or not isinstance(record.get("result"), str) or not record["result"]:
            raise ValueError("Missing Sandbox stage or outcome")
        if type(record.get("seconds")) not in (int, float) or record["seconds"] < 0:
            raise ValueError("Invalid elapsed combat time")
        encoded = (json.dumps(record, ensure_ascii=False, allow_nan=False, sort_keys=True,
                              separators=(",", ":")) + "\n").encode("utf-8")
        self.count += 1
        stem = f"{self.stem}_{self.count:06d}"
        path = OUTPUT / f"{stem}_{stage}.json"
        batch = record.get("batch")
        if batch is not None:
            if not isinstance(batch, dict) or stage != "arena":
                raise ValueError("Expected Arena batch metadata")
            if (not isinstance(batch.get("id"), str) or not batch["id"] or
                    batch.get("opponent") not in ("chiwei", "cosmic_king") or
                    not re.fullmatch(r"CM[0-9]{3}", str(batch.get("uid"))) or batch["uid"] != record.get("hero")):
                raise ValueError("Invalid Arena batch identity")
            if any(type(batch.get(k)) is not int or batch[k] < 1 for k in ("index", "total")):
                raise ValueError("Invalid Arena case numbering")
            index, total = batch["index"], batch["total"]
            if index > total:
                raise ValueError("Arena index exceeds batch size")
            if index == 1:
                table = OUTPUT / f"{stem}_arena.csv"
            else:
                if not self.batch or self.batch[:3] != (batch["id"], index - 1, total):
                    raise ValueError("Missing or repeated Arena result")
                table = self.batch[3]
            row = _row(record, batch, path.name, index == 1)
        if path.exists():
            raise FileExistsError(f"Refusing to overwrite {path}")
        atomic_bytes(path, encoded, mode=0o600)
        if batch is None:
            return f"Saved {stage} → {path}"
        if index == 1:
            if table.exists():
                raise FileExistsError(f"Refusing to overwrite {table}")
            atomic_bytes(table, row, mode=0o600)
            stat = table.stat(follow_symlinks=False)
            self.csv_identity = stat.st_dev, stat.st_ino, len(row)
        else:
            # A user can read a running batch. Never append to a replacement
            # file or leave a partial row behind after a short write.
            fd = os.open(table, os.O_WRONLY | os.O_APPEND | os.O_NOFOLLOW)
            try:
                stat = os.fstat(fd)
                if self.csv_identity != (stat.st_dev, stat.st_ino, stat.st_size):
                    raise ValueError(f"Arena CSV changed outside the launcher: {table}")
                try:
                    if os.write(fd, row) != len(row):
                        raise OSError("Short write to Arena CSV")
                    os.fsync(fd)
                except OSError:
                    os.ftruncate(fd, stat.st_size)
                    raise
                self.csv_identity = stat.st_dev, stat.st_ino, stat.st_size + len(row)
            finally:
                os.close(fd)
        self.batch = batch["id"], index, total, table
        return f"Arena {index}/{total} {batch['uid']} vs {batch['opponent']} → {path}  {table}"
