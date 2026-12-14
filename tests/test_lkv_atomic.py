"""PYTHONPATH=src .venv/bin/python -B -m unittest tests/test_lkv_atomic.py"""
import http.client
import io
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zlib

from arcade_linux.ahb_bridge import LogReader, atomic_bytes
from arcade_linux.local_bridge import (
    LKV_ACK_FILENAME,
    LKV_FRAME_HEX_CHARS,
    LKVStoreDaemon,
    LocalhostStorageServer,
    _parse_kv_text,
    _validate_lkv_file,
    run_bridge_tail_loop,
)


def _crc32_hex(raw_bytes: bytes) -> str:
    return f"{zlib.crc32(raw_bytes) & 0xFFFFFFFF:08x}"


def _build_v2_frames(
    token: str,
    slot: str,
    seq: int,
    raw: str,
    *,
    session_gen: str = "g1_test0001",
    expected_raw_bytes: int | None = None,
    expected_entry_count: int | None = None,
    crc32_hex: str | None = None,
) -> list[bytes]:
    raw_bytes = raw.encode("utf-8")
    exp_bytes = len(raw_bytes) if expected_raw_bytes is None else expected_raw_bytes
    if expected_entry_count is None:
        exp_count = 0 if not raw else len(raw.split("\x1e"))
    else:
        exp_count = expected_entry_count
    crc = _crc32_hex(raw_bytes) if crc32_hex is None else crc32_hex
    wire_hex = raw_bytes.hex()
    total = max(1, (len(wire_hex) + LKV_FRAME_HEX_CHARS - 1) // LKV_FRAME_HEX_CHARS)
    frames: list[bytes] = []
    for idx in range(1, total + 1):
        chunk = wire_hex[(idx - 1) * LKV_FRAME_HEX_CHARS : idx * LKV_FRAME_HEX_CHARS]
        line = (
            f"[LKV_SAVE] {token} v2 {session_gen} {seq} {slot} "
            f"{exp_bytes} {exp_count} {crc} {idx} {total} {chunk}"
        ).encode("ascii")
        frames.append(line)
    return frames


class StoreTests(unittest.TestCase):
    token = "b" * 32
    session_gen = "g1_initial01"

    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.store = LKVStoreDaemon(
            self.base / "addon", "test", self.token, backup_root=self.base / "backups"
        )
        self.addCleanup(self.store.close)
        self.paths = [root / "ot_bookmarks.kv" for root in (self.store.lkv_dir, self.store.backup_dir)]
        self.emit(1, "s_forge\x1f~s:v3|1|0.225\x1es_lv\x1f2")
        self.original = self.paths[0].read_bytes()
        self.assertIn(b'"entry_count" "2"', self.original)
        self.assertIn(b'"__ot_meta__"', self.original)
        self.assertIn(b'"crc32"', self.original)
        self.assertIn(b'"expected_raw_bytes"', self.original)
        self.assertIn(b'"session_gen" "g1_initial01"', self.original)
        self.assertEqual(self.original, self.paths[1].read_bytes())

    def emit(self, seq, raw, *, slot="ot_bookmarks", session_gen=None, **overrides):
        gen = self.session_gen if session_gen is None else session_gen
        for frame in _build_v2_frames(self.token, slot, seq, raw, session_gen=gen, **overrides):
            self.store.accept(frame)

    def unchanged(self):
        for path in self.paths:
            self.assertEqual(self.original, path.read_bytes())
        self.assertEqual(self.store.highest_seq.get("ot_bookmarks"), 1)
        self.assertEqual(self.store.commit_gens.get("ot_bookmarks"), 1)

    def test_session_kv_permissions(self):
        session_kv = self.store.lkv_dir / "session.kv"
        mode = stat.S_IMODE(session_kv.stat().st_mode)
        self.assertEqual(mode, 0o600)

    def test_bad_field_never_replaces_part_of_a_slot(self):
        with self.assertLogs("arcade_linux.local_bridge", level="WARNING"):
            for seq, bad in enumerate(
                (
                    "wrong field",
                    "k\x1fbad\n",
                    'k\x1f"',
                    "k\x1fa\x1fb",
                    "s_lv\x1f7",
                    "n\x1f~n:NaN",
                    "n\x1f~n:1e400",
                    "n\x1f~n:1e-500",
                    "n\x1f~n:0x1",
                    "n\x1f~n:0.225oops",
                ),
                2,
            ):
                self.emit(seq, f"s_lv\x1f2\x1e{bad}")
                self.unchanged()

    def test_partial_conflicting_and_late_frames(self):
        # Malformed frame counts and unversioned v1 lines are ignored/rejected.
        broken = ("9" * 5000) + "/1:61"
        self.store.accept(f"[LKV_SAVE] {self.token}:ot_bookmarks:2:{broken}".encode())
        # Legacy v1 envelope without integrity metadata must be rejected.
        self.store.accept(f"[LKV_SAVE] {self.token}:ot_bookmarks:2:1/1:{'s_lv\x1f9'.encode().hex()}".encode())
        self.unchanged()

        # Reserved slots (session, ot_lkv_ack) cannot be overwritten via [LKV_SAVE].
        session = self.store.lkv_dir / "session.kv"
        ack = self.store.lkv_dir / LKV_ACK_FILENAME
        initial_session = session.read_bytes()
        initial_ack = ack.read_bytes()
        self.emit(2, "a\x1f1", slot="session")
        self.emit(2, "a\x1f1", slot="ot_lkv_ack")
        self.assertEqual(session.read_bytes(), initial_session)
        self.assertEqual(ack.read_bytes(), initial_ack)

        # Build two distinct multi-frame (> 384 raw bytes) payloads for conflict test.
        raw_a = "big_a\x1f~s:" + ("a" * 420) + "\x1en\x1f~n:1e-10"
        raw_b = "big_a\x1f~s:" + ("b" * 420) + "\x1en\x1f~n:1e-10"
        frames_a = _build_v2_frames(self.token, "ot_bookmarks", 2, raw_a, session_gen=self.session_gen)
        frames_b = _build_v2_frames(self.token, "ot_bookmarks", 2, raw_b, session_gen=self.session_gen)
        self.assertEqual(len(frames_a), 2)
        with self.assertLogs("arcade_linux.local_bridge", level="WARNING"):
            self.store.accept(frames_a[0])
            self.store.accept(frames_b[0])  # conflicting part 1 / metadata poisons seq=2
            self.store.accept(frames_a[1])
        self.unchanged()

        # Out-of-order valid multi-frame seq=3 (frame 2 arrives before frame 1).
        frames_3 = _build_v2_frames(self.token, "ot_bookmarks", 3, raw_a, session_gen=self.session_gen)
        self.assertEqual(len(frames_3), 2)
        self.store.accept(frames_3[1])
        self.unchanged()
        self.store.accept(frames_3[0])
        self.assertEqual(self.paths[0].read_bytes(), self.paths[1].read_bytes())
        self.assertIn(b'"n" "~n:1e-10"', self.paths[0].read_bytes())

        # Late lower seq=2 within the same session_gen must be ignored.
        saved_after_3 = self.paths[0].read_bytes()
        self.emit(2, "s_lv\x1f8")
        self.assertEqual(self.paths[0].read_bytes(), saved_after_3)
        self.assertEqual(self.store.highest_seq.get("ot_bookmarks"), 3)

    def test_truncated_syntactically_valid_final_frame_rejected(self):
        # SAVE-01 P0 regression: final frame truncated on a clean field boundary so it remains
        # valid UTF-8 and valid KV syntax, yet is incomplete!
        full_raw = "slot1_hero\x1f~s:axe\x1eslot2_hero\x1f~s:lina"
        full_bytes = full_raw.encode("utf-8")
        truncated_raw = "slot1_hero\x1f~s:axe"  # syntactically valid KV payload!
        truncated_hex = truncated_raw.encode("utf-8").hex()
        line = (
            f"[LKV_SAVE] {self.token} v2 {self.session_gen} 2 ot_bookmarks "
            f"{len(full_bytes)} 2 {_crc32_hex(full_bytes)} 1 1 {truncated_hex}"
        ).encode("ascii")
        with self.assertLogs("arcade_linux.local_bridge", level="WARNING"):
            self.assertFalse(self.store.accept(line))
        self.unchanged()

        # Multi-frame payload whose final frame is truncated to a syntactically valid prefix.
        multi_full = "a_pad\x1f~s:" + ("x" * 380) + "\x1eb_keep\x1f1\x1ec_drop\x1f2"
        multi_bytes = multi_full.encode("utf-8")
        frames = _build_v2_frames(self.token, "ot_bookmarks", 3, multi_full, session_gen=self.session_gen)
        self.assertEqual(len(frames), 2)
        # Drop the trailing "\x1ec_drop\x1f2" (9 bytes = 18 hex chars) from frame 2!
        truncated_frame2 = frames[1][:-18]
        with self.assertLogs("arcade_linux.local_bridge", level="WARNING"):
            self.store.accept(frames[0])
            self.assertFalse(self.store.accept(truncated_frame2))
        self.unchanged()

    def test_wrong_crc_wrong_entry_count_and_truncated_nonfinal_frame_rejected(self):
        payload = "k1\x1f~s:alpha\x1ek2\x1f2"
        raw_bytes = payload.encode("utf-8")
        good_crc = _crc32_hex(raw_bytes)
        bad_crc = f"{int(good_crc, 16) ^ 1:08x}"

        # 1. Wrong CRC32 (exact byte length and entry count).
        with self.assertLogs("arcade_linux.local_bridge", level="WARNING"):
            self.emit(2, payload, crc32_hex=bad_crc)
        self.unchanged()

        # 2. Wrong expected_entry_count (exact byte length and matching CRC32).
        with self.assertLogs("arcade_linux.local_bridge", level="WARNING"):
            self.emit(3, payload, expected_entry_count=3)
        self.unchanged()

        # 3. Wrong expected_raw_bytes.
        with self.assertLogs("arcade_linux.local_bridge", level="WARNING"):
            self.emit(4, payload, expected_raw_bytes=len(raw_bytes) + 4)
        self.unchanged()

        # 4. Truncated nonfinal frame (part 1 of 2 shorter than full 768 hex chars).
        big_payload = "big\x1f~s:" + ("z" * 420)
        big_bytes = big_payload.encode("utf-8")
        big_frames = _build_v2_frames(self.token, "ot_bookmarks", 5, big_payload, session_gen=self.session_gen)
        self.assertEqual(len(big_frames), 2)
        # Shorten nonfinal frame 1 by 2 hex chars (1 raw byte).
        short_frame1 = big_frames[0][:-2]
        with self.assertLogs("arcade_linux.local_bridge", level="WARNING"):
            self.assertFalse(self.store.accept(short_frame1))
            # Even if valid frame 2 arrives later, poisoned seq=5 must not complete.
            self.assertFalse(self.store.accept(big_frames[1]))
        self.unchanged()

        # 5. Also verify a short nonfinal frame where the total length was shrunk into frame 2 fails.
        fake_p1 = (
            f"[LKV_SAVE] {self.token} v2 {self.session_gen} 6 ot_bookmarks "
            f"{len(big_bytes)} 1 {_crc32_hex(big_bytes)} 1 2 {big_bytes[:100].hex()}"
        ).encode("ascii")
        with self.assertLogs("arcade_linux.local_bridge", level="WARNING"):
            self.assertFalse(self.store.accept(fake_p1))
        self.unchanged()

    def test_backup_failure_restores_old_live_and_allows_retry(self):
        write = self.store._write_kv

        def fail_backup(path, data):
            if path == self.paths[1]:
                raise OSError("no space")
            write(path, data)

        with patch.object(self.store, "_write_kv", fail_backup), self.assertLogs("arcade_linux.local_bridge"):
            self.emit(2, "s_lv\x1f8")
        self.unchanged()
        # Ack file should reflect failure for seq=2 while preserving committed seq=1.
        ack_doc = _parse_kv_text((self.store.lkv_dir / LKV_ACK_FILENAME).read_text(encoding="utf-8"))
        slot_ack = ack_doc["lkv"]["slots"]["ot_bookmarks"]
        self.assertEqual(slot_ack["seq"], "1")
        self.assertEqual(slot_ack["failed_seq"], "2")

        self.emit(2, "s_lv\x1f8")
        self.assertEqual(self.paths[0].read_bytes(), self.paths[1].read_bytes())
        self.assertIn(b'"s_lv" "8"', self.paths[0].read_bytes())
        ack_doc2 = _parse_kv_text((self.store.lkv_dir / LKV_ACK_FILENAME).read_text(encoding="utf-8"))
        slot_ack2 = ack_doc2["lkv"]["slots"]["ot_bookmarks"]
        self.assertEqual(slot_ack2["seq"], "2")
        self.assertEqual(slot_ack2["commit_gen"], "2")
        self.assertNotIn("failed_seq", slot_ack2)

    def test_crash_recovery_preserves_newer_valid_live_over_older_backup(self):
        # SAVE-01B: Simulate crash after live was updated to gen 2, before backup updated from gen 1.
        gen1_bytes = self.original
        self.emit(2, "s_forge\x1f~s:v3|2|0.5\x1es_lv\x1f9")
        gen2_bytes = self.paths[0].read_bytes()
        self.assertNotEqual(gen1_bytes, gen2_bytes)
        self.assertEqual(self.paths[1].read_bytes(), gen2_bytes)

        # Roll back ONLY backup file to gen 1 to simulate hard crash between live and backup writes.
        self.paths[1].write_bytes(gen1_bytes)
        self.store.close()

        restarted = LKVStoreDaemon(
            self.base / "addon", "test", "c" * 32, backup_root=self.base / "backups"
        )
        self.addCleanup(restarted.close)
        # Live MUST NOT be overwritten by older backup; backup must be healed forward to gen 2!
        self.assertEqual(self.paths[0].read_bytes(), gen2_bytes)
        self.assertEqual(self.paths[1].read_bytes(), gen2_bytes)
        self.assertEqual(restarted.commit_gens.get("ot_bookmarks"), 2)

    def test_crash_recovery_restores_corrupt_live_from_valid_backup(self):
        # Case 1: Truncated garbage in live file -> restored from backup.
        self.paths[0].write_bytes(b'"lkv"\n{\n  "data" { "broken')
        self.store.close()

        with self.assertLogs("arcade_linux.local_bridge", level="WARNING"):
            restarted = LKVStoreDaemon(
                self.base / "addon", "test", "c" * 32, backup_root=self.base / "backups"
            )
        self.addCleanup(restarted.close)
        self.assertEqual(self.paths[0].read_bytes(), self.original)
        self.assertEqual(self.paths[1].read_bytes(), self.original)
        restarted.close()

        # Case 2: Syntactically valid KV in live file with silently altered value breaking CRC32!
        tampered = self.original.replace(b'"s_lv" "2"', b'"s_lv" "9"')
        self.assertNotEqual(tampered, self.original)
        self.paths[0].write_bytes(tampered)

        with self.assertLogs("arcade_linux.local_bridge", level="WARNING"):
            restarted2 = LKVStoreDaemon(
                self.base / "addon", "test", "d" * 32, backup_root=self.base / "backups"
            )
        self.addCleanup(restarted2.close)
        self.assertEqual(self.paths[0].read_bytes(), self.original)

        # Case 3: BOTH live and backup corrupt -> preserve damaged files and mark corrupt in ack!
        restarted2.close()
        damaged = b'"lkv"\n{ corrupt'
        self.paths[0].write_bytes(damaged)
        self.paths[1].write_bytes(damaged)
        with self.assertLogs("arcade_linux.local_bridge", level="WARNING"):
            restarted3 = LKVStoreDaemon(
                self.base / "addon", "test", "e" * 32, backup_root=self.base / "backups"
            )
        self.addCleanup(restarted3.close)
        self.assertEqual(self.paths[0].read_bytes(), damaged)
        self.assertEqual(self.paths[1].read_bytes(), damaged)
        ack_doc = _parse_kv_text((restarted3.lkv_dir / LKV_ACK_FILENAME).read_text(encoding="utf-8"))
        self.assertEqual(ack_doc["lkv"]["slots"]["ot_bookmarks"]["status"], "corrupt")

    def test_server_vm_restart_new_session_gen_resets_seq(self):
        # SAVE-01D: Commit seq 2 and 3 under initial session_gen.
        self.emit(2, "s_lv\x1f3")
        self.emit(3, "s_lv\x1f4")
        self.assertEqual(self.store.highest_seq.get("ot_bookmarks"), 3)
        self.assertEqual(self.store.commit_gens.get("ot_bookmarks"), 3)

        # Lower/equal seq within SAME session_gen is rejected.
        before = self.paths[0].read_bytes()
        self.emit(2, "s_lv\x1f99")
        self.emit(3, "s_lv\x1f99")
        self.assertEqual(self.paths[0].read_bytes(), before)

        # Simulated server VM restart: fresh session_gen starts again at seq=1 -> ACCEPTED!
        new_gen = "g4_restarted"
        self.emit(1, "s_lv\x1f10", session_gen=new_gen)
        self.assertIn(b'"s_lv" "10"', self.paths[0].read_bytes())
        self.assertIn(b'"session_gen" "g4_restarted"', self.paths[0].read_bytes())
        self.assertIn(b'"commit_gen" "4"', self.paths[0].read_bytes())
        self.assertEqual(self.paths[0].read_bytes(), self.paths[1].read_bytes())
        self.assertEqual(self.store.highest_seq.get("ot_bookmarks"), 1)
        self.assertEqual(self.store.commit_gens.get("ot_bookmarks"), 4)

        # Delayed frame from retired old session_gen (even with higher seq=4) is rejected!
        after_restart = self.paths[0].read_bytes()
        self.emit(4, "s_lv\x1f77", session_gen=self.session_gen)
        self.assertEqual(self.paths[0].read_bytes(), after_restart)

        # Replay of seq=1 in new_gen is rejected, while seq=2 in new_gen is accepted!
        self.emit(1, "s_lv\x1f88", session_gen=new_gen)
        self.assertEqual(self.paths[0].read_bytes(), after_restart)
        self.emit(2, "s_lv\x1f11", session_gen=new_gen)
        self.assertIn(b'"s_lv" "11"', self.paths[0].read_bytes())
        self.assertEqual(self.store.commit_gens.get("ot_bookmarks"), 5)

    def test_exit_drain_commits_final_save_before_loop_exits(self):
        # SAVE-01C: Final [LKV_SAVE] written immediately before process termination must be drained!
        console_log = self.base / "console.log"
        console_log.write_bytes(b"startup line\n")
        reader = LogReader(console_log)

        final_raw = "final_key\x1f~s:saved_at_quit\x1epad\x1f~s:" + ("p" * 400)
        final_frames = _build_v2_frames(self.token, "ot_bookmarks", 2, final_raw, session_gen=self.session_gen)
        self.assertEqual(len(final_frames), 2)

        ticks = 0

        def should_stop() -> bool:
            nonlocal ticks
            ticks += 1
            if ticks == 1:
                return False
            # Simulate Dota flushing final multi-frame save (without trailing newline on last line!)
            # immediately as it exits:
            with console_log.open("ab") as fh:
                fh.write(final_frames[0] + b"\n")
                fh.write(final_frames[1])  # no trailing newline before exit!
            return True

        run_bridge_tail_loop(reader, self.store, should_stop=should_stop, poll_interval=0.001, echo_lines=False)
        self.assertIn(b'"final_key" "~s:saved_at_quit"', self.paths[0].read_bytes())
        self.assertEqual(self.paths[0].read_bytes(), self.paths[1].read_bytes())
        self.assertEqual(self.store.commit_gens.get("ot_bookmarks"), 2)

    def test_atomic_bytes_fsyncs_file_and_directory(self):
        target = self.base / "durable.kv"
        fsync_calls: list[int] = []
        real_fsync = os.fsync

        def spy_fsync(fd: int):
            fsync_calls.append(fd)
            return real_fsync(fd)

        with patch("os.fsync", side_effect=spy_fsync):
            atomic_bytes(target, b"hello\n")

        self.assertEqual(target.read_bytes(), b"hello\n")
        # Expect at least 2 fsync calls: temp file fd + parent directory fd.
        self.assertGreaterEqual(len(fsync_calls), 2)

        # Dir fsync OSError (e.g. unsupported virtual filesystem) must log stderr warning and not fail atomic_bytes.
        call_num = 0

        def fail_second_fsync(fd: int):
            nonlocal call_num
            call_num += 1
            if call_num == 2:
                raise OSError("EINVAL dir fsync unsupported")
            return real_fsync(fd)

        err_buf = io.StringIO()
        with patch("os.fsync", side_effect=fail_second_fsync), patch("sys.stderr", err_buf):
            atomic_bytes(target, b"world\n")
        self.assertEqual(target.read_bytes(), b"world\n")
        self.assertIn("directory fsync failed", err_buf.getvalue())

    def test_expired_incomplete_frame_writes_failed_ack_and_lua_falls_back(self):
        # SAVE-01C: An incomplete multipart frame set expiring after 120s must write a failed ack
        # (`incomplete_timeout`) to ot_lkv_ack.kv, and Lua Store.status / Store.snapshot must
        # report "failed" and fall back to the durable disk snapshot instead of returning stale RAM!
        multi_payload = "k_big\x1f~s:" + ("m" * 420)
        frames = _build_v2_frames(self.token, "ot_bookmarks", 2, multi_payload, session_gen=self.session_gen)
        self.assertEqual(len(frames), 2)

        with patch("arcade_linux.local_bridge.time.monotonic", return_value=1000.0):
            self.assertFalse(self.store.accept(frames[0]))

        # Expire incomplete multipart frame set on a fresh slot too (no prior commit).
        fresh_frames = _build_v2_frames(self.token, "ot_fresh", 1, multi_payload, session_gen="g1_fresh")
        self.assertEqual(len(fresh_frames), 2)
        with patch("arcade_linux.local_bridge.time.monotonic", return_value=1000.0):
            self.assertFalse(self.store.accept(fresh_frames[0]))

        with patch("arcade_linux.local_bridge.time.monotonic", return_value=1125.0), self.assertLogs(
            "arcade_linux.local_bridge", level="WARNING"
        ):
            expired_count = self.store.expire_incomplete()
        self.assertEqual(expired_count, 2)
        self.unchanged()

        ack_doc = _parse_kv_text((self.store.lkv_dir / LKV_ACK_FILENAME).read_text(encoding="utf-8"))
        bm_ack = ack_doc["lkv"]["slots"]["ot_bookmarks"]
        self.assertEqual(bm_ack["status"], "committed")
        self.assertEqual(bm_ack["seq"], "1")
        self.assertEqual(bm_ack["failed_status"], "failed")
        self.assertEqual(bm_ack["failed_session_gen"], self.session_gen)
        self.assertEqual(bm_ack["failed_seq"], "2")
        self.assertEqual(bm_ack["failed_reason"], "incomplete_timeout")

        fresh_ack = ack_doc["lkv"]["slots"]["ot_fresh"]
        self.assertEqual(fresh_ack["status"], "failed")
        self.assertEqual(fresh_ack["session_gen"], "g1_fresh")
        self.assertEqual(fresh_ack["seq"], "1")
        self.assertEqual(fresh_ack["reason"], "incomplete_timeout")
        self.assertEqual(fresh_ack["failed_reason"], "incomplete_timeout")

        binary = shutil.which("luajit") or shutil.which("lua")
        if binary:
            durable_raw = b"s_lv\x1f2"
            durable_crc = _crc32_hex(durable_raw)
            lua_check = f"""
local durable_disk = {{
    slot = "ot_bookmarks",
    seq = "1",
    entry_count = "1",
    __ot_meta__ = {{
        version = "2",
        slot = "ot_bookmarks",
        session_gen = "g0_prior",
        seq = "1",
        commit_gen = "1",
        expected_raw_bytes = "{len(durable_raw)}",
        entry_count = "1",
        crc32 = "{durable_crc}",
        crc32_tag = "~s:{durable_crc}",
    }},
    data = {{ s_lv = "2" }},
}}
local ack_disk = {{ ack_version = "2", slots = {{}} }}
LoadKeyValues = function(path)
    if path == "scripts/lkv/session.kv" then
        return {{ token = string.rep("b", 32), ack_file = "scripts/lkv/ot_lkv_ack.kv" }}
    end
    if path == "scripts/lkv/ot_lkv_ack.kv" then
        return ack_disk
    end
    if path == "scripts/lkv/ot_bookmarks.kv" then
        return durable_disk
    end
    return {{}}
end
print_Engine = function() end
local store = dofile("addons/outworld_tavern/game/scripts/vscripts/lkv_store.lua")
store.init()

-- Queue a new save (seq=1 in this VM) with s_lv=99.
assert(store.save_snapshot("ot_bookmarks", {{ s_lv = 99 }}) == "queued")
local st_q = store.status("ot_bookmarks")
assert(st_q.state == "queued")
-- Before failure ack, in-memory queued snapshot is returned.
assert(store.snapshot("ot_bookmarks").s_lv == 99)

-- Daemon times out seq=1 and writes failed ack (preserving earlier committed disk snapshot).
ack_disk = {{
    ack_version = "2",
    slots = {{
        ot_bookmarks = {{
            status = "committed",
            version = "2",
            session_gen = "g0_prior",
            seq = "1",
            commit_gen = "1",
            failed_status = "failed",
            failed_session_gen = st_q.sessionGen,
            failed_seq = "1",
            failed_reason = "incomplete_timeout",
        }},
        ot_fresh = {{
            status = "failed",
            session_gen = st_q.sessionGen,
            seq = "2",
            reason = "incomplete_timeout",
            failed_session_gen = st_q.sessionGen,
            failed_seq = "2",
            failed_reason = "incomplete_timeout",
        }},
    }},
}}
local st_f = store.status("ot_bookmarks")
assert(st_f.state == "failed" and st_f.error == "incomplete_timeout")
-- Store.snapshot MUST NOT mask the failed save with s_lv=99; it must fall back to durable disk s_lv=2!
local snap_after_fail = store.snapshot("ot_bookmarks")
assert(snap_after_fail ~= nil and snap_after_fail.s_lv == 2)
-- Status still reports failed after fallback read.
assert(store.status("ot_bookmarks").state == "failed")

-- Fresh never-committed slot with status="failed" MUST NOT falsely report "committed"!
assert(store.save_snapshot("ot_fresh", {{ k = "uncommitted" }}) == "queued")
local st_fresh = store.status("ot_fresh")
assert(st_fresh.state == "failed" and st_fresh.error == "incomplete_timeout")
local fresh_snap = store.snapshot("ot_fresh")
assert(type(fresh_snap) == "table" and next(fresh_snap) == nil)
"""
            subprocess.run([binary, "-"], input=lua_check.encode("utf-8"), check=True)

    def test_uncommitted_earlier_writer_retired_when_newer_writer_commits(self):
        # SAVE-01D: Writer A starts a multi-frame save (never commits), then newer Writer B
        # commits. Writer A MUST be retired so its delayed part 2 or a later seq cannot
        # overwrite newer committed Writer B!
        writer_a_gen = "g2_writerA"
        writer_b_gen = "g3_writerB"
        payload_a = "writer\x1f~s:A_stale\x1epad\x1f~s:" + ("a" * 420)
        frames_a = _build_v2_frames(self.token, "ot_bookmarks", 1, payload_a, session_gen=writer_a_gen)
        self.assertEqual(len(frames_a), 2)

        # Writer A emits only part 1 of 2 (uncommitted!).
        self.assertFalse(self.store.accept(frames_a[0]))
        self.unchanged()

        # Newer Writer B commits a newer snapshot.
        self.emit(1, "writer\x1f~s:B_fresh", session_gen=writer_b_gen)
        committed_b = self.paths[0].read_bytes()
        self.assertIn(b'"writer" "~s:B_fresh"', committed_b)
        self.assertEqual(committed_b, self.paths[1].read_bytes())
        self.assertIn(writer_a_gen, self.store.retired_sessions["ot_bookmarks"])

        # Delayed part 2 of 2 from uncommitted Writer A MUST be rejected!
        self.assertFalse(self.store.accept(frames_a[1]))
        self.assertEqual(self.paths[0].read_bytes(), committed_b)
        self.assertEqual(self.paths[1].read_bytes(), committed_b)

        # Even a brand-new complete seq=2 from retired Writer A MUST be rejected!
        self.emit(2, "writer\x1f~s:A_late_seq2", session_gen=writer_a_gen)
        self.assertEqual(self.paths[0].read_bytes(), committed_b)
        self.assertEqual(self.paths[1].read_bytes(), committed_b)
        self.assertEqual(self.store.slot_session["ot_bookmarks"], writer_b_gen)

    def test_http_store_hardening(self):
        # SAVE-01E: Reject malformed JSON (400) and never wipe corrupted existing store (500).
        save_dir = self.base / "http_saves"
        server = LocalhostStorageServer("tavern_test", save_dir=save_dir, unlock_all=True).start()
        self.addCleanup(server.close)

        def req(method: str, path: str, body: bytes | None = None, headers: dict[str, str] | None = None):
            conn = http.client.HTTPConnection("127.0.0.1", server.port, timeout=5)
            try:
                hdrs = dict(headers or {})
                if body is not None:
                    hdrs.setdefault("Content-Length", str(len(body)))
                conn.request(method, path, body=body, headers=hdrs)
                resp = conn.getresponse()
                return resp.status, json.loads(resp.read().decode("utf-8"))
            finally:
                conn.close()

        # Valid POST & GET.
        status, data = req("POST", "/local/run1", json.dumps({"round": 12}).encode("utf-8"))
        self.assertEqual(status, 200)
        self.assertTrue(data["ok"])
        status, data = req("GET", "/local/run1")
        self.assertEqual(status, 200)
        self.assertEqual(data["value"], {"round": 12})

        # Malformed JSON payloads must return 400 and leave store untouched.
        for bad_body in (b"{not json", b"NaN", b'{"x": Infinity}', b"\xff\xfe"):
            status, data = req("POST", "/local/run1", bad_body)
            self.assertEqual(status, 400, f"Expected 400 for {bad_body!r}")
            self.assertFalse(data["ok"])
            self.assertEqual(data["error"], "invalid_json")

        # Existing valid record must still be intact.
        status, data = req("GET", "/local/run1")
        self.assertEqual(status, 200)
        self.assertEqual(data["value"], {"round": 12})

        # Corrupt the store file on disk -> GET and POST must return 500 and preserve damaged file!
        for corrupt_bytes in (b"{broken json on disk!!!", b'["not", "a", "dict"]', b'{"records": 123}'):
            server.save_file.write_bytes(corrupt_bytes)
            with self.assertLogs("arcade_linux.local_bridge", level="WARNING"):
                status, data = req("GET", "/local/run1")
                self.assertEqual(status, 500)
                self.assertEqual(data["error"], "corrupted_store")
                self.assertEqual(server.save_file.read_bytes(), corrupt_bytes)

                status, data = req("POST", "/local/run1", json.dumps({"round": 99}).encode("utf-8"))
                self.assertEqual(status, 500)
                self.assertEqual(data["error"], "corrupted_store")
                self.assertEqual(server.save_file.read_bytes(), corrupt_bytes)

        # Authenticated HTTP server checks X-Arcade-Token / Bearer token.
        auth_server = LocalhostStorageServer(
            "tavern_auth", save_dir=save_dir, unlock_all=True, auth_token="secret-token-123"
        ).start()
        self.addCleanup(auth_server.close)

        def auth_req(method: str, path: str, body: bytes | None = None, headers: dict[str, str] | None = None):
            conn = http.client.HTTPConnection("127.0.0.1", auth_server.port, timeout=5)
            try:
                hdrs = dict(headers or {})
                if body is not None:
                    hdrs.setdefault("Content-Length", str(len(body)))
                conn.request(method, path, body=body, headers=hdrs)
                resp = conn.getresponse()
                return resp.status, json.loads(resp.read().decode("utf-8"))
            finally:
                conn.close()

        status, _ = auth_req("GET", "/local/run1")
        self.assertEqual(status, 401)
        status, _ = auth_req("POST", "/local/run1", b'{"a":1}', {"X-Arcade-Token": "wrong"})
        self.assertEqual(status, 401)
        status, _ = auth_req("POST", "/local/run1", b'{"a":1}', {"X-Arcade-Token": "secret-token-123"})
        self.assertEqual(status, 200)
        status, data = auth_req("GET", "/local/run1", headers={"Authorization": "Bearer secret-token-123"})
        self.assertEqual(status, 200)
        self.assertEqual(data["value"], {"a": 1})

    def test_lua_tags_crc32_meta_status_and_vm_restart(self):
        binary = shutil.which("luajit") or shutil.which("lua")
        if not binary:
            self.skipTest("LuaJIT or Lua required")

        # 1. Verify Lua v2 framing, tags, __ot_meta__ validation, absent vs corrupt distinction,
        #    Store.status transitions, and pure-Lua CRC32 fallback parity!
        script = r"""
local disk = {}
local ack_disk = {}
local frames = {}
local function load()
    local store = dofile("addons/outworld_tavern/game/scripts/vscripts/lkv_store.lua")
    store.init()
    return store
end
LoadKeyValues = function(path)
    if path == "scripts/lkv/session.kv" then
        return {token = string.rep("b", 32), ack_file = "scripts/lkv/ot_lkv_ack.kv"}
    end
    if path == "scripts/lkv/ot_lkv_ack.kv" then
        return ack_disk
    end
    return disk
end
print_Engine = function(s) frames[#frames + 1] = s end

local store = load()
-- Initial status before any save or committed ack: memory
local st0 = store.status("ot_bookmarks")
assert(st0.state == "memory" and st0.queuedSeq == 0 and type(st0.sessionGen) == "string" and #st0.sessionGen > 0)

-- Absent slot returns {} when ack does not expect a committed snapshot.
disk = {}
ack_disk = {ack_version = "2", slots = {}}
local empty_abs = store.snapshot("ot_bookmarks")
assert(type(empty_abs) == "table" and next(empty_abs) == nil)

-- Corrupt/unreadable file returning {} when ack expects committed snapshot MUST return nil!
ack_disk = {ack_version = "2", slots = {ot_bookmarks = {status = "committed", version = "2", seq = "1", commit_gen = "1", session_gen = "g0_old"}}}
assert(store.snapshot("ot_bookmarks") == nil)

-- Explicit corrupt status in ack MUST return nil and status().state == "failed".
ack_disk = {ack_version = "2", slots = {ot_bookmarks = {status = "corrupt"}}}
assert(store.snapshot("ot_bookmarks") == nil)
assert(store.status("ot_bookmarks").state == "failed")

-- Reset ack for envelope/legacy/meta tests.
ack_disk = {ack_version = "2", slots = {}}
disk = {data = {x = "~n:broken", y = "3"}}
assert(store.snapshot("ot_bookmarks") == nil)
disk = {slot = "ot_bookmarks", entry_count = "2", data = {n = "~n:0.225"}}
assert(store.snapshot("ot_bookmarks") == nil)
disk.data.symbol = "~s:~n:0.1"
local old = store.snapshot("ot_bookmarks")
assert(old.n == 0.225 and old.symbol == "~n:0.1")

-- __ot_meta__ mismatch (wrong crc32 or wrong entry_count) MUST be rejected!
disk.__ot_meta__ = {
    version = "2", slot = "ot_bookmarks", session_gen = "g1_prev",
    seq = "1", entry_count = "2", expected_raw_bytes = "26", crc32 = "deadbeef"
}
assert(store.snapshot("ot_bookmarks") == nil)

local candidate = {n = 0.225, symbol = "~n:0.1", key = "0.1200", zh = "酒馆"}
assert(store.save_snapshot("ot_bookmarks", candidate) == "queued")
local st1 = store.status("ot_bookmarks")
assert(st1.state == "queued" and st1.queuedSeq == 1 and st1.sessionGen == st0.sessionGen)

-- Simulate daemon writing ack for seq=1 -> status becomes committed!
ack_disk = {ack_version = "2", slots = {ot_bookmarks = {status = "committed", version = "2", session_gen = st1.sessionGen, seq = "1", commit_gen = "1"}}}
local st2 = store.status("ot_bookmarks")
assert(st2.state == "committed" and st2.queuedSeq == 1 and st2.committedSeq == 1 and st2.commitGen == 1)

-- Unsaved mutations must not corrupt remembered snapshot.
candidate.key = "unsaved edit"
store.snapshot("ot_bookmarks").key = "different unsaved edit"
assert(store.snapshot("ot_bookmarks").key == "0.1200")
candidate.key = "0.1200"

assert(store.save_snapshot("session", candidate) == "invalid")
assert(store.save_snapshot("ot_lkv_ack", candidate) == "invalid")
assert(store.save_snapshot("ot_bookmarks", {}) == "invalid")
assert(store.save_snapshot("ot_bookmarks", {bad = "a\31b"}) == "invalid")
assert(store.save_snapshot("ot_bookmarks", {big = string.rep("x", 65537)}) == "invalid")
assert(store.save_snapshot("ot_bookmarks", {bad = 0/0}) == "invalid")
assert(store.snapshot("ot_bookmarks").symbol == "~n:0.1")

-- Reload within SAME Lua VM keeps sessionGen and increments seq to 2.
store = load()
assert(store.snapshot("ot_bookmarks").key == "0.1200")
assert(store.save_snapshot("ot_bookmarks", candidate) == "queued")
local st3 = store.status("ot_bookmarks")
assert(st3.state == "queued" and st3.queuedSeq == 2 and st3.sessionGen == st1.sessionGen)

-- Verify pure Lua 5.1 fallback CRC32 produces identical frame when bit library is absent!
local saved_bit = _G.bit
_G.bit = nil
assert(store.save_snapshot("ot_bookmarks", candidate) == "queued")
_G.bit = saved_bit

local emitted = {}
for _, line in ipairs(frames) do
    if line:find("[LKV_SAVE]", 1, true) then
        emitted[#emitted + 1] = line
        print(line)
    end
end
assert(#emitted == 3)
-- Compare CRC32 fields between bit-path (emitted[2]) and pure-Lua fallback (emitted[3])!
local crc2 = emitted[2]:match("^%[LKV_SAVE%] %S+ v2 %S+ %d+ %S+ %d+ %d+ ([0-9a-f]+) ")
local crc3 = emitted[3]:match("^%[LKV_SAVE%] %S+ v2 %S+ %d+ %S+ %d+ %d+ ([0-9a-f]+) ")
assert(crc2 == crc3 and #crc2 == 8)
"""
        lines = subprocess.check_output([binary, "-"], input=script.encode("utf-8")).splitlines()
        self.assertEqual(len(lines), 3)
        # Accept the Lua-generated v2 frame into Python LKVStoreDaemon!
        self.assertTrue(self.store.accept(lines[-1]))
        payload = self.paths[0].read_text(encoding="utf-8")
        self.assertIn('"key" "~s:0.1200"', payload)
        self.assertIn('"symbol" "~s:~n:0.1"', payload)
        self.assertIn('"n" "~n:0.225', payload)
        self.assertIn('"zh" "~s:酒馆"', payload)
        self.assertIn('"__ot_meta__"', payload)

        # Validate that Python's _validate_lkv_file verifies the committed file!
        validated = _validate_lkv_file(self.paths[0], "ot_bookmarks")
        self.assertEqual(validated.version, 2)
        self.assertEqual(validated.entry_count, 4)

        # 2. Verify Lua reads back the ACTUAL __ot_meta__ & data written by Python (including numeric coercion!),
        #    rejects single-byte data tampering, and a fresh second Lua VM generates a distinct session_gen
        #    accepted by the live daemon!
        lua_data_entries = ",\n        ".join(
            f'[{json.dumps(k, ensure_ascii=False)}] = {json.dumps(v, ensure_ascii=False)}'
            for k, v in validated.data.items()
        )
        read_and_restart_script = f"""
local meta_data = {{
    slot = "ot_bookmarks",
    seq = "{validated.seq}",
    entry_count = "{validated.entry_count}",
    __ot_meta__ = {{
        version = "2",
        slot = "ot_bookmarks",
        session_gen = "{validated.session_gen}",
        seq = {validated.seq},
        commit_gen = {validated.commit_gen},
        expected_raw_bytes = {validated.expected_raw_bytes},
        entry_count = {validated.entry_count},
        crc32 = "{validated.crc32}",
        crc32_tag = "~s:{validated.crc32}",
    }},
    data = {{
        {lua_data_entries}
    }},
}}
local ack_data = {{
    ack_version = "2",
    slots = {{
        ot_bookmarks = {{
            status = "committed",
            version = "2",
            session_gen = "{validated.session_gen}",
            seq = {validated.seq},
            commit_gen = {validated.commit_gen},
        }},
    }},
}}
LoadKeyValues = function(path)
    if path == "scripts/lkv/session.kv" then
        return {{token = string.rep("b", 32), ack_file = "scripts/lkv/ot_lkv_ack.kv"}}
    end
    if path == "scripts/lkv/ot_lkv_ack.kv" then return ack_data end
    return meta_data
end
local emitted = {{}}
print_Engine = function(s) emitted[#emitted + 1] = s end
local store = dofile("addons/outworld_tavern/game/scripts/vscripts/lkv_store.lua")
store.init()
local loaded = store.snapshot("ot_bookmarks")
assert(loaded ~= nil and loaded.key == "0.1200" and loaded.n == 0.225 and loaded.zh == "酒馆")
assert(store.status("ot_bookmarks").state == "committed")

-- Verify tampering with a single byte in data fails Lua __ot_meta__ CRC32 validation!
local saved_key = meta_data.data.key
meta_data.data.key = "~s:0.1201"
assert(store.snapshot("ot_bookmarks") == nil)
meta_data.data.key = saved_key

-- Verify Valve LoadKeyValues numeric coercion of an all-digit CRC32 still passes via crc32_tag!
local numeric_crc = "00000000"
local empty_meta = {{
    slot = "ot_records",
    seq = "1",
    entry_count = "0",
    __ot_meta__ = {{
        version = "2",
        slot = "ot_records",
        session_gen = "g1_numcrc",
        seq = 1,
        commit_gen = 1,
        expected_raw_bytes = 0,
        entry_count = 0,
        crc32 = 0,
        crc32_tag = "~s:" .. numeric_crc,
    }},
    data = {{}},
}}
local orig_loader = LoadKeyValues
LoadKeyValues = function(path)
    if path == "scripts/lkv/ot_records.kv" then return empty_meta end
    return orig_loader(path)
end
local rec_ok = store.snapshot("ot_records")
assert(type(rec_ok) == "table" and next(rec_ok) == nil)
LoadKeyValues = orig_loader

-- Fresh VM saves a multi-frame (> 384 raw bytes) snapshot with seq=1 under a NEW session_gen!
loaded.restarted = 1
loaded.long_build = string.rep("ab", 240)
assert(store.save_snapshot("ot_bookmarks", loaded) == "queued")
-- Also save an empty non-bookmark slot (ot_records) to test 0-byte v2 framing!
assert(store.save_snapshot("ot_records", {{}}) == "queued")
for _, line in ipairs(emitted) do
    if line:find("[LKV_SAVE]", 1, true) then print(line) end
end
"""
        vm2_lines = subprocess.check_output([binary, "-"], input=read_and_restart_script.encode("utf-8")).splitlines()
        self.assertEqual(len(vm2_lines), 3)  # 2 frames for ot_bookmarks + 1 frame for empty ot_records
        # Live daemon must accept fresh VM's multi-frame seq=1 because session_gen is distinct!
        self.assertFalse(self.store.accept(vm2_lines[0]))
        self.assertTrue(self.store.accept(vm2_lines[1]))
        self.assertIn(b'"restarted" "1"', self.paths[0].read_bytes())
        self.assertIn(b'"long_build" "~s:' + (b"ab" * 240) + b'"', self.paths[0].read_bytes())
        self.assertEqual(self.paths[0].read_bytes(), self.paths[1].read_bytes())
        self.assertNotEqual(self.store.slot_session["ot_bookmarks"], validated.session_gen)
        self.assertEqual(self.store.highest_seq["ot_bookmarks"], 1)
        # Accept empty non-bookmark slot ot_records too!
        self.assertTrue(self.store.accept(vm2_lines[2]))
        rec_valid = _validate_lkv_file(self.store.lkv_dir / "ot_records.kv", "ot_records")
        self.assertEqual(rec_valid.entry_count, 0)
        self.assertEqual(rec_valid.expected_raw_bytes, 0)
        self.assertEqual(rec_valid.crc32, "00000000")


if __name__ == "__main__":
    unittest.main()
