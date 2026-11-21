"""Unit & integration tests for dota2-arcade-linux."""
from __future__ import annotations

import json
from pathlib import Path
import struct
import urllib.error
import urllib.request
import zlib

import pytest

from arcade_linux.gpu import apply_gpu_env, detect_gpus
from arcade_linux.local_bridge import (
    LKVStoreDaemon,
    LocalhostStorageServer,
    _load_aghs_modules,
    write_patched_vpk_aligned,
)
from arcade_linux.steam_locator import extract_addoninfo_maps, validate_addon_name
from arcade_linux.workshop import copy_reflink_or_copy2, validate_addon_kv_files


def test_validate_addon_kv_files():
    assert validate_addon_kv_files("localhost_arena") == []


def test_extract_addoninfo_maps_kv1_and_kv3():
    kv1 = '''"AddonInfo"\n{\n\t"maps" "rank fun mid"\n\t"IsPlayable" "1"\n}\n'''
    assert extract_addoninfo_maps(kv1) == ["rank", "fun", "mid"]

    kv1_unquoted = '''"AddonInfo"\n{\n\tmaps\t\t"template_map"\n\t"IsTemplate"\t"1"\n}\n'''
    assert extract_addoninfo_maps(kv1_unquoted) == ["template_map"]

    kv3 = '''<!-- kv3 encoding:text -->\n{\n\tmaps = [ "ex", ]\n\tDefaultMap = "ex"\n\tmap_options = [\n\t\t{ map = "aghanim3"\n\t\t  MaxPlayers = 4 },\n\t\t{ map = "ex"\n\t\t  MaxPlayers = 1 }\n\t]\n}\n'''
    assert extract_addoninfo_maps(kv3) == ["aghanim3", "ex"]


def test_gpu_env_routing():
    gpus = detect_gpus()
    assert isinstance(gpus["nvidia"], bool)
    env_nv = apply_gpu_env({"PYTHONPATH": "/leak", "QT_QPA_PLATFORM": "wayland"}, gpu="nvidia", headless=False, for_proton=True, ui_scale=1.5)
    assert "PYTHONPATH" not in env_nv
    assert "QT_QPA_PLATFORM" not in env_nv
    if gpus["nvidia"]:
        assert env_nv["__NV_PRIME_RENDER_OFFLOAD"] == "1"
        assert env_nv["__VK_LAYER_NV_optimus"] == "NVIDIA_only"
        assert env_nv["__GLX_VENDOR_LIBRARY_NAME"] == "nvidia"
        assert env_nv["DXVK_FILTER_DEVICE_NAME"] == "NVIDIA"
        assert "VK_DRIVER_FILES" not in env_nv  # must not break PRIME presentation on AMD-driven XWayland!

    env_amd = apply_gpu_env(env_nv, gpu="amd", headless=True, for_proton=True)
    if gpus["amd"]:
        assert env_amd["__GLX_VENDOR_LIBRARY_NAME"] == "mesa"
        assert "__NV_PRIME_RENDER_OFFLOAD" not in env_amd


def test_btrfs_reflink_copy_and_aligned_vpk_patch():
    # Use a temp dir on /home (Btrfs) rather than /tmp (tmpfs) so FICLONE / FICLONERANGE can be exercised!
    repo_scratch = Path(__file__).resolve().parents[1] / "save_data" / "_pytest_btrfs"
    repo_scratch.mkdir(parents=True, exist_ok=True)
    try:
        src = repo_scratch / "source.bin"
        dst = repo_scratch / "cloned.bin"
        payload = b"dota2-arcade-linux-btrfs-test" * 512
        src.write_bytes(payload)
        copy_reflink_or_copy2(src, dst)
        assert dst.read_bytes() == payload

        _, aghs_vpk = _load_aghs_modules()
        vpk_src = repo_scratch / "orig.vpk"
        vpk_dst = repo_scratch / "patched.vpk"
        big_map = b"M" * (64 * 1024 + 321)
        orig_lua = b"function Activate() return 1 end"
        entries = {
            "addoninfo.txt": aghs_vpk.Entry(zlib.crc32(b'"AddonInfo" {}'), 0x7FFF, 0, len(b'"AddonInfo" {}')),
            "scripts/vscripts/addon_game_mode.lua": aghs_vpk.Entry(
                zlib.crc32(orig_lua), 0x7FFF, len(b'"AddonInfo" {}'), len(orig_lua)
            ),
            "maps/demo.vpk": aghs_vpk.Entry(
                zlib.crc32(big_map), 0x7FFF, len(b'"AddonInfo" {}') + len(orig_lua), len(big_map)
            ),
        }
        data = b'"AddonInfo" {}' + orig_lua + big_map
        tree = aghs_vpk.directory(entries)
        vpk_src.write_bytes(struct.pack("<7I", 0x55AA1234, 2, len(tree), len(data), 0, 0, 0) + tree + data)

        arc = aghs_vpk.Archive(vpk_src)
        new_lua = b"-- patched\nfunction Activate() return 2 end"
        build_id, used_reflink = write_patched_vpk_aligned(
            arc, vpk_dst, {"scripts/vscripts/addon_game_mode.lua": new_lua}
        )
        assert len(build_id) == 64
        assert isinstance(used_reflink, bool)
        verified = aghs_vpk.Archive(vpk_dst)
        assert verified.read("scripts/vscripts/addon_game_mode.lua") == new_lua
        assert verified.read("maps/demo.vpk") == big_map
    finally:
        import shutil

        shutil.rmtree(repo_scratch, ignore_errors=True)


def test_addon_name_validation_blocks_traversal():
    assert validate_addon_name("localhost_arena") == "localhost_arena"
    assert validate_addon_name("ws_2483181385") == "ws_2483181385"
    for bad in ("", "../escape", "foo/bar", ".hidden", "1starts_digit", "bad space"):
        with pytest.raises(ValueError):
            validate_addon_name(bad)


def test_localhost_storage_oversized_and_malformed_post_rejected(tmp_path: Path):
    srv = LocalhostStorageServer("test_limits", save_dir=tmp_path).start()
    try:
        big = b"x" * (1024 * 1024 + 64)
        req = urllib.request.Request(
            f"{srv.origin}/local/too_big",
            data=big,
            headers={"Content-Type": "application/octet-stream"},
            method="POST",
        )
        with pytest.raises((urllib.error.HTTPError, urllib.error.URLError)) as exc_info:
            urllib.request.urlopen(req, timeout=5)
        if isinstance(exc_info.value, urllib.error.HTTPError):
            assert exc_info.value.code == 413
        else:
            assert isinstance(exc_info.value.reason, (BrokenPipeError, ConnectionResetError))

        # Subsequent normal request still works cleanly!
        with urllib.request.urlopen(f"{srv.origin}/health", timeout=5) as resp:
            assert json.loads(resp.read().decode("utf-8"))["ok"] is True
    finally:
        srv.close()


def test_localhost_storage_server_and_lkv_daemon(tmp_path: Path):
    srv = LocalhostStorageServer("test_addon", save_dir=tmp_path).start()
    try:
        with urllib.request.urlopen(f"{srv.origin}/health", timeout=5) as resp:
            health = json.loads(resp.read().decode("utf-8"))
            assert health["ok"] is True
            assert health["unlocked_all"] is True

        req = urllib.request.Request(
            f"{srv.origin}/local/player_profile",
            data=json.dumps({"best_wave": 42, "favorite_hero": "npc_dota_hero_juggernaut"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            saved = json.loads(resp.read().decode("utf-8"))
            assert saved["ok"] is True
            assert saved["saved"] == "player_profile"

        with urllib.request.urlopen(f"{srv.origin}/local/player_profile", timeout=5) as resp:
            loaded = json.loads(resp.read().decode("utf-8"))
            assert loaded["unlocked_all"] is True
            assert loaded["value"]["best_wave"] == 42
    finally:
        srv.close()

    # Test LKV/1 console save -> KeyValues file persistence (both unlock_all=True and normal mode unlock_all=False):
    addon = tmp_path / "my_addon"
    tok = "b" * 32
    lkv = LKVStoreDaemon(addon, "my_addon", tok, backup_root=tmp_path, unlock_all=False)
    sess_txt = (addon / "scripts" / "lkv" / "session.kv").read_text(encoding="utf-8")
    assert '"unlocked_all" "0"' in sess_txt
    assert '"progression_mode" "normal"' in sess_txt
    wire = "best_wave\x1f99\x1ehero\x1fjuggernaut".encode("utf-8").hex()
    lkv.accept(f"[LKV_SAVE] {tok}:profile:1:1/1:{wire}".encode("ascii"))
    slot_file = addon / "scripts" / "lkv" / "profile.kv"
    assert slot_file.is_file()
    txt = slot_file.read_text(encoding="utf-8")
    assert '"best_wave" "99"' in txt
    assert '"hero" "juggernaut"' in txt
    lkv.close()
    assert not (addon / "scripts" / "lkv" / "session.kv").exists()

    srv_normal = LocalhostStorageServer("normal_addon", save_dir=tmp_path, unlock_all=False).start()
    try:
        with urllib.request.urlopen(f"{srv_normal.origin}/health", timeout=5) as resp:
            h = json.loads(resp.read().decode("utf-8"))
            assert h["unlocked_all"] is False
    finally:
        srv_normal.close()


def test_ahb_lua_bridge_against_localhost_storage(tmp_path: Path):
    """End-to-end test: Lua 5.1 (`http_bridge.lua`) -> console.log -> Python Dispatcher -> LocalhostStorageServer -> KV mailbox -> Lua callback!"""
    import lupa.lua51 as lupa_mod  # type: ignore

    aghs_bridge, _ = _load_aghs_modules()
    srv = LocalhostStorageServer("lua_e2e", save_dir=tmp_path).start()
    try:
        addon = tmp_path / "addon"
        token = "a" * 32
        mailbox = aghs_bridge.Mailbox(addon, token)
        mailbox.write(
            addon / "scripts" / "aghs_http_bridge.txt",
            {"token": token, "probe": 0, "local_origin": srv.origin, "unlocked_all": 1},
        )
        policy = aghs_bridge.DestinationPolicy((), test_loopback=True)
        dispatcher = aghs_bridge.Dispatcher(mailbox, policy)

        lua = lupa_mod.LuaRuntime(unpack_returned_tuples=True)
        emitted_lines: list[bytes] = []

        def lua_print(msg):
            emitted_lines.append(str(msg).encode("utf-8"))

        def load_kv(rel_path):
            full = addon / str(rel_path)
            if not full.is_file():
                return None
            from dota2tools.core import vdf_text  # type: ignore

            parsed = vdf_text(full.read_text(encoding="utf-8"))
            root = next(iter(parsed.values())) if parsed else {}

            def to_lua(obj):
                if isinstance(obj, dict):
                    t = lua.table()
                    for k, v in obj.items():
                        t[k] = to_lua(v)
                    return t
                return obj

            return to_lua(root)

        lua.globals()["print_Engine"] = lua_print
        lua.globals()["LoadKeyValues"] = load_kv
        lua.globals()["RealTime"] = lambda: 100.0
        lua.globals()["IsDedicatedServer"] = lambda: False

        bridge_src = (Path(__file__).resolve().parents[1] / "vendor" / "aghs_launcher" / "lua" / "http_bridge.lua").read_text(encoding="utf-8")
        bridge_mod = lua.execute(bridge_src)
        assert bridge_mod.install() is True

        got_callback = {}

        def on_reply(res):
            got_callback["code"] = res["StatusCode"]
            got_callback["body"] = res["Body"]

        lua.globals()["on_reply"] = on_reply
        lua.execute(
            f'''
            local req = CreateHTTPRequestScriptVM("POST", "{srv.origin}/local/highscores")
            req:SetHTTPRequestRawPostBody("application/json", '{{"score": 9999}}')
            assert(req:Send(function(r) on_reply(r) end))
            '''
        )

        for ln in emitted_lines:
            dispatcher.accept(ln)
        dispatcher.close()

        bridge_mod.poll()
        assert got_callback["code"] == 200
        body = json.loads(got_callback["body"])
        assert body["ok"] is True
        assert body["saved"] == "highscores"
        assert body["unlocked_all"] is True
    finally:
        srv.close()
