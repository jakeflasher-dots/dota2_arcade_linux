"""Unified CLI (`./arcade`) for Dota 2 Workshop Tools & Localhost Arcade Maps on Linux."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import sys
import time

from .demo_logger import (
    AUTOMATON_CHOICES,
    export_all_automaton_personas,
    serve_demo_logger_session,
)
from .gpu import detect_gpus, hyprland_summary
from .local_bridge import (
    AddonLock,
    inspect_workshop_vpk,
    prepare_workshop_addon,
    resolve_effective_dota_runtime,
    serve_arcade_session,
)
from .skinchanger import apply_skinchanger_session
from .steam_locator import (
    detect_dota_client_binaries,
    extract_addoninfo_maps,
    is_dota_running,
    is_steam_running,
    list_installed_protons,
    list_installed_workshop_items,
    locate_native_game_dir,
    read_steam_compat_tool_for_app,
    resolve_proton_for_dota,
    steam_install_app,
    steam_libraries,
    validate_addon_name,
)
from .vconsole import (
    dispatch_arcade_command,
    open_vconsole_terminal,
    resolve_active_console_log,
    run_vconsole_shell,
)
from .workshop import (
    ADDONS_ROOT,
    RUNTIME_NAMES,
    build_custom_addon,
    cleanup_legacy_tools_artifacts,
    compile_resource,
    dmxconvert_vmap,
    ensure_workshop_tools_installed,
    get_workshop_tools,
    launch_workshop_tools,
    pull_repo_addon,
    relink_workshop_tools,
    resolve_runtime_entry,
    sync_repo_addon,
)

RECOMMENDED_PROTON_APPID = 1493710  # Proton Experimental

_CHECK_FAST_CANDIDATE_RE = re.compile(
    rb"Script Runtime Error|LUA_ERR|PanoramaScript|unknown modifier type|"
    rb"ERROR_BADREQUEST|Failed to load|Error loading resource|slow.*think|took \d+\.\d+\s*ms|"
    rb"\[OT_PERF\]|\[OT_PERF_CLIENT\]|\[OT_BENCH_200V200\]",
    re.IGNORECASE,
)
_PANORAMA_EXCEPTION_RE = re.compile(
    r"(?:Uncaught|TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|"
    r"CompileError|Exception|JS Error|\.js:\d+)",
    re.IGNORECASE,
)
_SLOW_THINK_RE = re.compile(
    r"(?:slow\s+(?:script\s+)?think|think(?:er)?\s+.*\btook\s+\d+(?:\.\d+)?\s*ms)",
    re.IGNORECASE,
)
_KV_NUM_PAIR_RE = re.compile(r"([A-Za-z_][A-Za-z0-9_]*)=([-+]?\d+(?:\.\d+)?)")


def _append_unique_sample(bucket: list[str], line: str, limit: int = 8) -> None:
    if len(bucket) < limit and line not in bucket:
        bucket.append(line)


def inspect_console_log(log_path: Path, *, max_tail_bytes: int = 16 << 20) -> dict:
    """Fast `<20ms` single-pass offline audit of `console.log` for runtime errors, asset warnings & `[OT_*]` telemetry."""
    t0 = time.perf_counter()
    if not log_path.is_file():
        return {
            "ok": False,
            "exists": False,
            "log_path": str(log_path),
            "size_bytes": 0,
            "scanned_bytes": 0,
            "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
            "error": f"Log file not found: {log_path}",
        }

    size_bytes = log_path.stat().st_size
    start_pos = max(0, size_bytes - max_tail_bytes)
    with log_path.open("rb") as fh:
        if start_pos > 0:
            fh.seek(start_pos)
            fh.readline()
        raw = fh.read()

    counts = {
        "script_runtime_errors": 0,
        "lua_errors": 0,
        "panorama_exceptions": 0,
        "unknown_modifiers": 0,
        "asset_warnings": 0,
        "slow_thinkers": 0,
    }
    samples: dict[str, list[str]] = {k: [] for k in counts}

    ot_perf_lines: list[str] = []
    ot_perf_client_lines: list[str] = []
    ot_bench_lines: list[str] = []

    for m in _CHECK_FAST_CANDIDATE_RE.finditer(raw):
        line_start = raw.rfind(b"\n", 0, m.start()) + 1
        line_end = raw.find(b"\n", m.end())
        if line_end < 0:
            line_end = len(raw)
        line_bytes = raw[line_start:line_end]
        # Avoid double-counting a single line when multiple keywords match on the same line:
        if m.start() > line_start and _CHECK_FAST_CANDIDATE_RE.search(raw, line_start, m.start()) is not None:
            continue

        line = line_bytes.decode("utf-8", errors="replace").strip()
        if not line:
            continue

        low = line.lower()
        if "[ot_perf]" in low:
            ot_perf_lines.append(line)
            continue
        if "[ot_perf_client]" in low:
            ot_perf_client_lines.append(line)
            continue
        if "[ot_bench_200v200]" in low:
            ot_bench_lines.append(line)
            continue

        if "script runtime error" in low:
            counts["script_runtime_errors"] += 1
            _append_unique_sample(samples["script_runtime_errors"], line)
        if "lua_err" in low:
            counts["lua_errors"] += 1
            _append_unique_sample(samples["lua_errors"], line)
        if "panoramascript" in low and _PANORAMA_EXCEPTION_RE.search(line):
            counts["panorama_exceptions"] += 1
            _append_unique_sample(samples["panorama_exceptions"], line)
        if "unknown modifier type" in low:
            counts["unknown_modifiers"] += 1
            _append_unique_sample(samples["unknown_modifiers"], line)
        if "error_badrequest" in low or "failed to load" in low or "error loading resource" in low:
            counts["asset_warnings"] += 1
            _append_unique_sample(samples["asset_warnings"], line)
        if _SLOW_THINK_RE.search(line):
            counts["slow_thinkers"] += 1
            _append_unique_sample(samples["slow_thinkers"], line)

    def _summarize_kv_telemetry(lines: list[str], keys: tuple[str, ...]) -> dict:
        if not lines:
            return {"count": 0, "latest": None, "averages": {}, "peaks": {}}
        sums: dict[str, float] = {}
        hits: dict[str, int] = {}
        peaks: dict[str, float] = {}
        want = set(keys)
        for ln in lines:
            for k, v_str in _KV_NUM_PAIR_RE.findall(ln):
                if k in want:
                    val = float(v_str)
                    sums[k] = sums.get(k, 0.0) + val
                    hits[k] = hits.get(k, 0) + 1
                    peaks[k] = max(peaks.get(k, val), val)
        avgs = {k: round(sums[k] / hits[k], 2) for k in keys if k in hits}
        pks = {k: round(peaks[k], 2) for k in keys if k in peaks}
        return {
            "count": len(lines),
            "latest": lines[-1],
            "averages": avgs,
            "peaks": pks,
        }

    runtime_error_total = (
        counts["script_runtime_errors"]
        + counts["lua_errors"]
        + counts["panorama_exceptions"]
        + counts["unknown_modifiers"]
    )
    warning_total = counts["asset_warnings"] + counts["slow_thinkers"]

    return {
        "ok": runtime_error_total == 0,
        "exists": True,
        "log_path": str(log_path),
        "size_bytes": size_bytes,
        "scanned_bytes": len(raw),
        "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
        "runtime_error_total": runtime_error_total,
        "warning_total": warning_total,
        "counts": counts,
        "samples": samples,
        "telemetry": {
            "ot_perf": _summarize_kv_telemetry(
                ot_perf_lines,
                ("simRatio", "units", "mods", "aiMs", "mainMs", "dmgMs", "hubMs", "luaKB"),
            ),
            "ot_perf_client": _summarize_kv_telemetry(
                ot_perf_client_lines,
                ("fps", "avgFps", "minFps", "maxFps", "avgMs", "maxMs", "frameMs", "maxFrameMs", "frames"),
            ),
            "ot_bench_200v200": {
                **_summarize_kv_telemetry(
                    ot_bench_lines,
                    ("liveUnits", "dmgPerSec", "ordersPerSec", "aiTickMs", "lastAiTickMs"),
                ),
                "completed": any("COMPLETE" in ln for ln in ot_bench_lines),
            },
        },
    }


def cmd_send_command(args) -> int:
    try:
        channel, seq, delta_text = dispatch_arcade_command(
            args.command,
            addon_name=args.addon,
            wait_sec=args.wait,
            port=args.port,
            game_dir=args.game_dir,
        )
    except Exception as exc:
        print(f"[cmd] ERROR: {exc}", file=sys.stderr, flush=True)
        return 1

    seq_tag = f" seq={seq}" if seq is not None else ""
    print(f"[cmd:{channel}{seq_tag}] {args.command}", flush=True)
    if delta_text.strip():
        sys.stdout.write(delta_text if delta_text.endswith("\n") else delta_text + "\n")
        sys.stdout.flush()
    else:
        print(f"[cmd] (no new console.log lines within {args.wait:.2f}s)", flush=True)
    return 0


def cmd_check(args) -> int:
    log_path = args.log if args.log is not None else resolve_active_console_log(args.game_dir)
    report = inspect_console_log(Path(log_path))
    if args.json:
        print(json.dumps(report, indent=2, ensure_ascii=False))
        return 0 if report.get("ok") else 1

    if not report.get("exists"):
        print(f"[check] ERROR: {report.get('error')}", file=sys.stderr)
        return 1

    status_str = "CLEAN" if report["ok"] else "ERRORS_FOUND"
    print(
        f"=== Console Health Check [{status_str}] ({report['elapsed_ms']:.2f}ms, "
        f"{report['scanned_bytes'] >> 10} KiB scanned) ==="
    )
    print(f"  log_path              : {report['log_path']}")
    for key, val in report["counts"].items():
        print(f"  {key:22s}: {val}")
        for sample in report["samples"].get(key, ()):
            print(f"    -> {sample[:200]}")

    tel = report["telemetry"]
    for label, block in (
        ("[OT_PERF]", tel["ot_perf"]),
        ("[OT_PERF_CLIENT]", tel["ot_perf_client"]),
        ("[OT_BENCH_200V200]", tel["ot_bench_200v200"]),
    ):
        if block["count"] > 0:
            print(f"  {label:22s}: {block['count']} sample(s) | avg={block['averages']} | peak={block['peaks']}")
            print(f"    latest: {block['latest']}")
        else:
            print(f"  {label:22s}: (none)")

    return 0 if report["ok"] else 1


def cmd_doctor(_args) -> int:
    print("=== System & Display (CachyOS / Hyprland / GPU) ===")
    for k, v in hyprland_summary().items():
        print(f"  {k:20s}: {v}")
    gpus = detect_gpus()
    print(f"  recommended_gpu     : {'nvidia' if gpus['nvidia'] else ('amd' if gpus['amd'] else 'host')}")

    print("\n=== Steam & Dota 2 Client (Native Linux & Proton Windows) ===")
    print(f"  steam_running       : {is_steam_running()}")
    print(f"  dota_running        : {is_dota_running()}")
    libs = steam_libraries()
    print(f"  steam_libraries     : {[str(p) for p in libs]}")
    try:
        game = locate_native_game_dir()
        bins = detect_dota_client_binaries(game)
        steam_root = game.parents[2].parent if len(game.parents) >= 3 else None
        compat_570 = read_steam_compat_tool_for_app(steam_root)
        eff_rt = resolve_effective_dota_runtime(game, launch_mode="direct", runtime="auto")
        print(f"  dota_game_dir       : {game}")
        print(f"  native_linux_bin    : {bins['native_bin'] or 'not installed (Steam switched to Proton)'}")
        print(f"  proton_win64_exe    : {bins['proton_exe'] or bins['workshop_exe'] or 'not installed'}")
        print(f"  steam_compat_570    : {compat_570 or '(none — Native Linux)'}")
        print(f"  auto_play_runtime   : {eff_rt}")
        if eff_rt == "proton" or bins["proton_exe"] or bins["workshop_exe"]:
            try:
                ps, plabel, rt_id, rt_ep = resolve_proton_for_dota(game)
                print(f"  proton_play_target  : {plabel} ({ps}) -> {RUNTIME_NAMES.get(rt_id or 0, 'host')} ({'OK' if rt_ep else 'host'})")
            except Exception as p_exc:
                print(f"  proton_play_target  : ERROR ({p_exc})")
        protons = list_installed_protons(steam_root)
        print(f"  installed_protons   : {[p['name'] for p in protons]}")
    except Exception as exc:
        print(f"  dota_game_dir       : ERROR ({exc})")

    print("\n=== Dota 2 Workshop Tools (Hybrid Proton + Native Links) ===")
    try:
        tools = get_workshop_tools()
        tgt, state, current = tools.status()
        missing_compilers = tools.missing_compiler_files()
        print(f"  tools_dir           : {tools.root}")
        print(f"  installed           : {tools.installed}")
        print(f"  compiler_healthy    : {tools.compiler_healthy}")
        if missing_compilers:
            print(f"  missing_compilers   : {missing_compilers}")
        print(f"  native_buildid      : {tgt['buildid']} (up_to_date={current})")
        print(f"  tools_buildid       : {state.get('buildid', 'not installed')}")
        script = tools.proton_script()
        rt_appid, rt_ep = resolve_runtime_entry(tools.steam, script)
        print(f"  selected_proton     : {script}")
        print(f"  matched_runtime     : {RUNTIME_NAMES.get(rt_appid or 0, rt_appid)} ({'installed' if rt_ep else 'MISSING'})")
        for d, m in tgt["manifests"].items():
            print(f"  depot {d}        : target={m} installed={state.get('manifests', {}).get(d)}")
        if not current or not tools.compiler_healthy:
            m_381450 = tgt["manifests"].get("381450", "")
            print("  action_needed       : run `./arcade tools update`")
            if m_381450:
                print(f"  steam_console_cmd   : steam://open/console -> download_depot 570 381450 {m_381450}")
    except Exception as t_exc:
        print(f"  tools_status        : ERROR ({t_exc})")

    print("\n=== Downloaded Workshop Arcade VPKs ===")
    items = list_installed_workshop_items()
    if not items:
        print("  (none)")
    for item in items:
        print(
            f"  [{item.workshop_id}] {item.title} ({item.size_bytes >> 20} MiB) "
            f"maps={item.maps} -> {item.vpk_path}"
        )

    print("\n=== Repo Custom Addons (`addons/`) ===")
    if ADDONS_ROOT.is_dir():
        for sub in sorted(ADDONS_ROOT.iterdir()):
            if (sub / "game" / "addoninfo.txt").is_file():
                print(f"  {sub.name} -> {sub}")
    return 0


def cmd_build(args) -> int:
    build_custom_addon(
        validate_addon_name(args.addon_name),
        compile_maps=not args.skip_maps,
        skip_vscripts=args.skip_vscripts,
        skip_panorama=args.skip_panorama,
        clean=args.clean,
        include_vis=args.vis,
        full_lighting=args.full_lighting,
    )
    return 0


def cmd_vmap(args) -> int:
    inp = Path(args.input_file)
    if args.vmap_cmd == "unpack":
        out = Path(args.output_file) if args.output_file else inp.with_name(f"{inp.stem}.kv2.vmap")
        ok, msg = dmxconvert_vmap(inp, out, output_encoding="keyvalues2")
    else:
        stem = inp.name[: -len(".kv2.vmap")] if inp.name.endswith(".kv2.vmap") else inp.stem
        out = Path(args.output_file) if args.output_file else inp.with_name(f"{stem}.vmap")
        ok, msg = dmxconvert_vmap(inp, out, output_encoding="binary")
    print(msg)
    if ok:
        print(f"[vmap] Wrote {out}")
    return 0 if ok else 1


def cmd_inspect(args) -> int:
    info = inspect_workshop_vpk(
        args.workshop_id,
        game_dir=args.game_dir,
        source_vpk=args.source,
        full_scan=args.full_scan,
    )
    if args.json:
        print(json.dumps(info, indent=2))
        return 0
    print(f"=== Workshop Map Inspection: [{info['workshop_id']}] {info['title']} ===")
    print(f"  VPK Path          : {info['vpk_path']} ({info['size_mib']} MiB)")
    print(f"  AddonInfo Format  : {info['addoninfo_format']}")
    print(f"  Playable Maps     : {info['addoninfo_maps']}")
    print(f"  Map VPK Count     : {info['total_map_vpks']} (sample: {info['all_map_vpks'][:8]})")
    print(f"  Lua Script Count  : {info['scanned_lua_files']}/{info['total_lua_files']} scanned ({info['scan_mode']})")
    print(f"  Script Markers    : {info['markers']}")
    print(f"  Localhost Verdict : {info['verdict']}")
    print(f"  Summary           : {info['summary']}")
    return 0


def cmd_play(args, extra: list[str]) -> int:
    if not args.workshop_id and not args.addon:
        raise SystemExit("Pass either --workshop-id ID (for subscribed Workshop maps) or --addon NAME (for custom addons).")

    game_dir = locate_native_game_dir(args.game_dir)
    unlock_all = (args.mode != "normal") and (not args.normal)
    addon_slug = validate_addon_name(args.addon or f"ws_{args.workshop_id}")

    with AddonLock(game_dir / "dota_addons" / addon_slug):
        if args.workshop_id:
            _, default_map, _ = prepare_workshop_addon(
                args.workshop_id,
                addon_slug,
                game_dir=game_dir,
                source_vpk=args.source,
            )
            map_name = args.map or default_map
        else:
            if (ADDONS_ROOT / addon_slug / "game").is_dir():
                if args.bridge_only or args.no_build:
                    sync_repo_addon(addon_slug, skip_maps=args.skip_maps)
                else:
                    build_custom_addon(
                        addon_slug,
                        compile_maps=not args.skip_maps,
                        skip_vscripts=args.skip_vscripts,
                        skip_panorama=args.skip_panorama,
                    )

            map_name = args.map
            if not map_name:
                info_p = ADDONS_ROOT / addon_slug / "game" / "addoninfo.txt"
                if not info_p.is_file():
                    info_p = game_dir / "dota_addons" / addon_slug / "addoninfo.txt"
                if info_p.is_file():
                    maps = extract_addoninfo_maps(info_p.read_text(encoding="utf-8", errors="replace"))
                    if maps:
                        map_name = maps[0]
                map_name = map_name or addon_slug

        if args.prepare_only:
            return 0

        return serve_arcade_session(
            game_dir,
            addon_slug,
            map_name,
            launch=not args.bridge_only,
            launch_mode=args.launch_mode,
            runtime=args.runtime,
            proton_hint=args.proton,
            renderer=args.renderer,
            lan_only=not args.internet,
            unlock_all=unlock_all,
            reset_progress=args.reset_progress,
            port=args.port,
            gpu=args.gpu,
            language=args.language,
            fps_max=args.fps_max,
            allowed_origins=args.allow_origin,
            allow_loopback=True,
            offline_mock=args.offline_mock,
            probe=args.probe,
            extra_args=extra,
        )


def _cmd_tools_proton(tools, args) -> int:
    what = args.what or "list"
    name = (args.name or "").strip()
    protons = list_installed_protons(tools.steam)
    active_script = tools.proton_script()
    try:
        active_resolved = active_script.resolve() if active_script.exists() else active_script
    except OSError:
        active_resolved = active_script

    if what == "list":
        for p in protons:
            p_path = Path(p["path"])
            try:
                is_active = p_path.exists() and p_path.resolve() == active_resolved
            except OSError:
                is_active = p_path == active_script
            mark = "*" if is_active else " "
            ver = str(p.get("version") or "")
            appid = p.get("appid")
            kind = "custom" if p.get("custom") or not appid else f"Steam {appid}"
            rt_label = RUNTIME_NAMES.get(p.get("runtime_appid") or 0, "host")
            print(f"{mark} {p['name']:30s} {ver:32s} {kind:14s} runtime={rt_label}")
        rt_appid, rt_ep = resolve_runtime_entry(tools.steam, active_script)
        print(f"matched runtime: {RUNTIME_NAMES.get(rt_appid or 0, rt_appid)} ({'installed' if rt_ep else 'MISSING'})")
        return 0

    if what == "use":
        if not name:
            raise SystemExit("Pass a Proton folder name, display name, or script path (see `./arcade tools proton list`).")
        cand_path = Path(name).expanduser()
        chosen_path: Path | None = None
        chosen_label = name
        if cand_path.is_file():
            chosen_path, chosen_label = cand_path.resolve(), cand_path.parent.name
        elif (cand_path / "proton").is_file():
            chosen_path, chosen_label = (cand_path / "proton").resolve(), cand_path.name
        else:
            q_low = name.lower()
            for p in protons:
                names_low = [str(p["name"]).lower(), str(p.get("display_name", "")).lower(), str(p["path"]).lower()]
                names_low.extend(c.lower() for c in p.get("compat_names", ()))
                if q_low in names_low:
                    chosen_path, chosen_label = Path(p["path"]), str(p["name"])
                    break
        if chosen_path is None:
            avail = ", ".join(p["name"] for p in protons) or "(none)"
            raise SystemExit(f"Proton {name!r} not found. Installed: {avail}")
        s = tools.settings
        s["proton"] = str(chosen_path)
        tools.save_settings(s)
        print(f"[workshop] Configured Proton: {chosen_label} ({chosen_path})")
        return 0

    if what == "install":
        if name and not name.isdigit():
            raise SystemExit("Pass a numeric Steam AppID to `./arcade tools proton install [APPID]` (default: 1493710 = Proton Experimental).")
        appid = int(name) if name else RECOMMENDED_PROTON_APPID
        steam_install_app(appid)
        print(f"[workshop] Requested Steam to install AppID {appid}")
        return 0

    if what == "runtime":
        rt_appid, rt_ep = resolve_runtime_entry(tools.steam, active_script)
        if rt_ep is not None:
            print(f"[workshop] {RUNTIME_NAMES.get(rt_appid or 0, rt_appid)} is already installed ({rt_ep})")
        elif rt_appid is not None:
            steam_install_app(rt_appid)
            print(f"[workshop] Requested Steam to install {RUNTIME_NAMES.get(rt_appid, rt_appid)} ({rt_appid})")
        else:
            print("[workshop] Selected Proton does not require a Steam Linux Runtime container.")
        return 0

    return 0


def cmd_tools(args, extra: list[str]) -> int:
    sub = args.tools_cmd or "status"
    if sub in ("update", "setup"):
        tools = get_workshop_tools(args.dir)
        pruned = cleanup_legacy_tools_artifacts(tools)
        if pruned:
            print(f"[workshop] Cleaned {len(pruned)} legacy dota2-tools artifact(s).", flush=True)
        root = ensure_workshop_tools_installed(
            args.dir,
            proton_name=args.proton,
            if_needed=args.if_needed,
            manual_console=args.manual_console,
            username=args.username,
            qr=args.qr,
        )
        print(f"[workshop] Ready at {root}")
        return 0

    if sub == "status":
        tools = get_workshop_tools(args.dir)
        tgt, state, current = tools.status()
        missing = tools.missing_compiler_files()
        script = tools.proton_script()
        rt_appid, rt_ep = resolve_runtime_entry(tools.steam, script)
        print(
            f"dota_install     : {tgt['native']} (build {tgt['buildid']}, branch={tgt['branch']}, steam_current={tgt['current']})"
        )
        print(f"tools_dir        : {tools.root} (build {state.get('buildid', 'not installed')})")
        print(f"installed        : {tools.installed}")
        print(f"compiler_healthy : {tools.compiler_healthy}")
        if missing:
            print(f"missing_files    : {', '.join(missing)}")
        print(f"selected_proton  : {script}")
        print(f"matched_runtime  : {RUNTIME_NAMES.get(rt_appid or 0, rt_appid)} ({'installed' if rt_ep else 'MISSING'})")
        for d, m in tgt["manifests"].items():
            print(f"  depot {d}   : target={m}  installed={state.get('manifests', {}).get(d)}")
        if current and tools.compiler_healthy:
            print("status           : up to date (all Workshop Tools compilers healthy)")
        else:
            m_381450 = tgt["manifests"].get("381450", "")
            print("status           : update needed -> run `./arcade tools update`")
            if m_381450 and (state.get("manifests", {}).get("381450") != m_381450 or not tools.compiler_healthy):
                print(
                    "steam_console    : open `steam://open/console` and run:\n"
                    f"                   download_depot 570 381450 {m_381450}"
                )
        return 0

    if sub == "link":
        tools = get_workshop_tools(args.dir)
        pruned = cleanup_legacy_tools_artifacts(tools)
        stats = relink_workshop_tools(tools)
        print(f"[workshop] Relinked Workshop Tools ({tools.root}): {stats}")
        if pruned:
            print(f"[workshop] Cleaned {len(pruned)} legacy dota2-tools artifact(s).")
        return 0

    if sub == "launch":
        addon_slug = validate_addon_name(args.addon) if args.addon else ""
        if addon_slug and (ADDONS_ROOT / addon_slug / "game").is_dir():
            sync_repo_addon(addon_slug, tools_dir=args.dir)
        proc = launch_workshop_tools(
            tools_dir=args.dir,
            addon=addon_slug,
            map_name=args.map or "",
            cfg_launcher=args.cfg,
            gpu=args.gpu,
            renderer=args.renderer,
            ui_scale=args.ui_scale,
            vconsole=not args.no_vconsole,
            vconsole_terminal=args.vconsole_terminal,
            no_update=args.no_update,
            extra_args=extra,
        )
        return proc.wait()

    if sub == "compile":
        ok, out = compile_resource(
            Path(args.file),
            tools_dir=args.dir,
            gpu=args.gpu,
            include_vis=args.vis,
            full_lighting=args.full_lighting,
            timeout=args.timeout,
        )
        print(out)
        return 0 if ok else 1

    if sub == "sync-addon":
        dst_game, dst_content = sync_repo_addon(args.addon_name, tools_dir=args.dir)
        print(f"Synced custom addon '{args.addon_name}' (Btrfs CoW real directories):\n  game    -> {dst_game}\n  content -> {dst_content}")
        return 0

    if sub == "pull-addon":
        g_cnt, c_cnt = pull_repo_addon(args.addon_name, tools_dir=args.dir)
        print(f"Pulled {g_cnt} game file(s) and {c_cnt} content file(s) back into addons/{args.addon_name}/")
        return 0

    if sub == "proton":
        tools = get_workshop_tools(args.dir)
        return _cmd_tools_proton(tools, args)

    if sub == "vconsole":
        if args.terminal:
            tools = get_workshop_tools(args.dir)
            cmd = open_vconsole_terminal(tools.root, str(tools.settings.get("terminal", "")), port=args.port)
            print(f"[vconsole] Opened terminal: {' '.join(cmd)}")
            return 0
        return run_vconsole_shell(port=args.port)

    raise SystemExit(f"Unknown tools subcommand: {sub}")


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    extra: list[str] = []
    if "--" in argv:
        idx = argv.index("--")
        argv, extra = argv[:idx], argv[idx + 1 :]

    parser = argparse.ArgumentParser(
        prog="arcade",
        description="CachyOS + Hyprland toolkit for Dota 2 Workshop Tools & 100%-localhost Arcade maps.",
    )
    sub = parser.add_subparsers(dest="cmd")

    sub.add_parser("doctor", help="Inspect CachyOS/Hyprland/GPU, Steam, Dota 2, Workshop Tools, and addons")
    sub.add_parser("list-workshop", help="List downloaded Dota 2 Workshop VPKs and their map names")

    p_insp = sub.add_parser("inspect", help="Statically inspect a Workshop VPK for localhost playability & server-key locks")
    p_insp.add_argument("workshop_id", help="Subscribed Steam Workshop ID (e.g. 2483181385)")
    p_insp.add_argument("--game-dir", type=Path)
    p_insp.add_argument("--source", type=Path)
    p_insp.add_argument("--full-scan", action="store_true", help="Scan every Lua file in the VPK instead of top-400 heuristic")
    p_insp.add_argument("--json", action="store_true")

    p_cmd = sub.add_parser(
        "cmd",
        help="Send a live playtest/VConsole command (`playtest_cmd.kv` primary + TCP `:29000` fallback) and tail delta `console.log`",
    )
    p_cmd.add_argument("command", help='Playtest or console command string (e.g. "ot_cmd_perf_trace dump" or "ot_bookmark_save s1")')
    p_cmd.add_argument("--addon", "-a", default="outworld_tavern", help="Target addon folder name (default: outworld_tavern)")
    p_cmd.add_argument("--wait", "-w", type=float, default=0.8, help="Seconds to wait for mailbox ack / console.log output (default: 0.8)")
    p_cmd.add_argument("--port", type=int, default=29000, help="Fallback VConsole TCP port (default: 29000)")
    p_cmd.add_argument("--game-dir", type=Path, help="Explicit Dota 2 game/ directory")

    p_check = sub.add_parser(
        "check",
        help="Offline `<20ms` audit of `console.log` for Lua/Panorama errors, unknown modifiers, asset warnings, and `[OT_*]` telemetry",
    )
    p_check.add_argument("--log", type=Path, help="Explicit path to `console.log` (default: auto-detected Dota 2 `game/dota/console.log`)")
    p_check.add_argument("--game-dir", type=Path, help="Explicit Dota 2 game/ directory when `--log` is omitted")
    p_check.add_argument("--json", action="store_true", help="Output structured JSON health & telemetry report")

    p_play = sub.add_parser("play", help="Prepare & launch a subscribed Workshop map or local custom addon on Native Linux or Proton Dota 2")
    p_play.add_argument("--workshop-id", "-w", help="Subscribed Steam Workshop ID (e.g. 2483181385)")
    p_play.add_argument("--addon", "-a", help="Local addon folder name (default: ws_<id> for Workshop, or repo addon name)")
    p_play.add_argument("--map", "-m", help="Map name inside addon (auto-detected from addoninfo.txt if omitted)")
    p_play.add_argument("--game-dir", type=Path, help="Explicit Dota 2 game/ directory")
    p_play.add_argument("--source", type=Path, help="Explicit Workshop .vpk path")
    p_play.add_argument("--port", type=int, default=27015)
    p_play.add_argument("--gpu", choices=["auto", "nvidia", "amd", "host"], default="auto")
    p_play.add_argument("--language", default="schinese", help="Dota 2 UI/localization language for playtesting (default: schinese)")
    p_play.add_argument(
        "--fps-max",
        type=int,
        default=None,
        help="Optional frame rate cap (+fps_max & +fps_max_ui; omit to use native Dota 2 settings untouched; 0 disables cap explicitly)",
    )
    p_play.add_argument(
        "--launch-mode",
        choices=["steam", "direct", "proton"],
        default="steam",
        help="Launch via `steam -applaunch 570` (default), direct container (`dota.sh` or auto-detected Proton `dota2.exe`), or explicit `proton`",
    )
    p_play.add_argument(
        "--runtime",
        choices=["auto", "native", "proton"],
        default="auto",
        help="Client runtime: auto-detect Native Linux vs. Proton Windows install (default), or force 'native' / 'proton'",
    )
    p_play.add_argument("--proton", help="Proton tool name or path when running Windows `dota2.exe` (default: Steam CompatToolMapping for 570, e.g. proton-cachyos-slr)")
    p_play.add_argument("--renderer", choices=["auto", "dx11", "vulkan"], default="auto", help="Graphics API override (-dx11 via DXVK or -vulkan; default: auto)")
    p_play.add_argument("--mode", choices=["sandbox", "normal"], default="sandbox", help="Game mode: 'sandbox' (default: full testing tools & [F7] Forge) or 'normal' (roguelike progression, debug tools hidden/locked)")
    p_play.add_argument("--normal", "--no-unlock-all", dest="normal", action="store_true", help="Play in Normal Progression mode (alias for --mode normal)")
    p_play.add_argument("--reset-progress", action="store_true", help="Reset saved local progression for this addon before starting")
    p_play.add_argument("--internet", action="store_true", help="Set sv_lan 0 instead of pure localhost sv_lan 1")
    p_play.add_argument("--prepare-only", action="store_true", help="Only build/patch the local addon without launching Dota")
    p_play.add_argument("--bridge-only", action="store_true", help="Run only the local HTTP/storage bridge without launching Dota")
    p_play.add_argument("--offline-mock", action="store_true", help="Return mock 200 OK JSON if remote Arcade backend is dead/offline")
    p_play.add_argument("--allow-origin", action="append", help="Restrict outbound HTTP bridge to specific origin(s)")
    p_play.add_argument("--probe", action="store_true", help="Run AHB/1 HTTP callback self-test on map activation")
    p_play.add_argument("--skip-maps", action="store_true", help="Skip `.vmap` -> `.vpk` map compilation when building custom addon")
    p_play.add_argument("--skip-vscripts", action="store_true", help="Skip VScript TypeScriptToLua (`tstl`) compilation when building custom addon")
    p_play.add_argument("--skip-panorama", action="store_true", help="Skip Panorama `tsc`/`esbuild` & `.xml/.css/.js` compilation when building custom addon")
    p_play.add_argument("--no-build", action="store_true", help="Skip running `build_custom_addon` before launching custom addon (sync only)")

    p_build = sub.add_parser("build", help="Full agentic build: TSTL LuaJIT + esbuild Panorama TS + resourcecompiler + Btrfs sync")
    p_build.add_argument("addon_name", nargs="?", default="outworld_tavern", help="Repo addon name under `addons/`")
    p_build.add_argument("--skip-maps", action="store_true", help="Skip `.vmap` -> `.vpk` map compilation")
    p_build.add_argument("--skip-vscripts", action="store_true", help="Skip VScript TypeScriptToLua (`tstl`) compilation")
    p_build.add_argument("--skip-panorama", action="store_true", help="Skip Panorama `tsc`/`esbuild` & `.xml/.css/.js` compilation")
    p_build.add_argument("--clean", action="store_true", help="Force clean rebuild of all compiled resources")
    p_build.add_argument("--vis", action="store_true", help="Include visibility (`-vis`) stage during map compile")
    p_build.add_argument("--full-lighting", action="store_true", help="Include VRad baked lighting during map compile")

    p_vmap = sub.add_parser("vmap", help="Programmatic headless `.vmap` <-> KeyValues2 text conversion (`dmxconvert.exe`)")
    v_sub = p_vmap.add_subparsers(dest="vmap_cmd", required=True)
    for vc_name, vc_help in (("unpack", "Convert binary `.vmap` -> editable `.kv2.vmap` text"), ("pack", "Convert `.kv2.vmap` text -> binary `.vmap`")):
        p_vc = v_sub.add_parser(vc_name, help=vc_help)
        p_vc.add_argument("input_file")
        p_vc.add_argument("output_file", nargs="?")

    p_tools = sub.add_parser("tools", help="Manage & launch Dota 2 Workshop Tools (Proton compilers + native links)")
    p_tools.add_argument("--dir", type=Path, help="Workshop tools directory (default: ~/.local/share/dota2-workshop-tools)")
    t_sub = p_tools.add_subparsers(dest="tools_cmd")

    for upd_name, upd_help in (
        ("update", "Install/update Windows compiler depots (373302/373303 + Steam DLC 381450) & relink shared game files"),
        ("setup", "Alias for `tools update`: install/update Workshop Tools depots & relink shared game files"),
    ):
        p_upd = t_sub.add_parser(upd_name, help=upd_help)
        p_upd.add_argument("--proton", help="Proton version to configure (default: proton-cachyos-slr when installed, else Proton - Experimental)")
        p_upd.add_argument("--if-needed", action="store_true", help="Exit immediately if Workshop Tools match Dota 2's build and all compilers are healthy")
        p_upd.add_argument("--manual-console", action="store_true", help="Print `steam://open/console` `download_depot` instructions without auto-dispatching")
        p_upd.add_argument("--username", help="Optional Steam account username for DepotDownloader (otherwise uses running Steam client for 381450)")
        p_upd.add_argument("--qr", action="store_true", help="Log into DepotDownloader via Steam Mobile QR code (requires --username)")

    t_sub.add_parser("status", help="Inspect Workshop Tools build/manifest alignment and compiler binary integrity")
    t_sub.add_parser("link", help="Re-synchronize shared Dota 2 files and `dota_addons` links inside Workshop Tools")

    p_launch = t_sub.add_parser("launch", help="Launch Dota 2 Workshop Tools (`dota2cfg.exe` or `dota2.exe -tools`)")
    p_launch.add_argument("--addon", "-a", help="Addon name to open in Workshop Tools")
    p_launch.add_argument("--map", "-m", help="Map name to boot directly into")
    p_launch.add_argument("--cfg", action="store_true", help="Open Valve's Workshop Tools addon selector GUI (`dota2cfg.exe`)")
    p_launch.add_argument("--gpu", choices=["auto", "nvidia", "amd", "host"], default="auto")
    p_launch.add_argument("--renderer", choices=["dx11", "vulkan"], default="dx11")
    p_launch.add_argument("--ui-scale", type=float, default=1.5, help="Windows Qt5 scale factor on Hyprland HiDPI (default: 1.5)")
    p_launch.add_argument("--no-vconsole", action="store_true")
    p_launch.add_argument("--vconsole-terminal", action="store_true", help="Open live terminal VConsole client alongside tools")
    p_launch.add_argument("--no-update", action="store_true")

    p_comp = t_sub.add_parser("compile", help="Headlessly compile a content file (.vmap, .xml, .vpcf, .vmat) via resourcecompiler.exe")
    p_comp.add_argument("file", help="Path to content source file")
    p_comp.add_argument("--gpu", choices=["auto", "nvidia", "amd", "host"], default="auto")
    p_comp.add_argument("--vis", action="store_true", help="Include visibility (-vis) stage when compiling a .vmap")
    p_comp.add_argument("--full-lighting", action="store_true", help="Include VRad baked lighting (-vis -bakelighting) when compiling a .vmap")
    p_comp.add_argument("--timeout", type=int, default=300, help="Timeout in seconds for resourcecompiler.exe (default: 300)")

    for sync_cmd, help_txt in (
        ("sync-addon", "Sync `addons/<name>` into Dota 2's game & content dota_addons folders (Btrfs CoW real dirs)"),
        ("pull-addon", "Pull Hammer / Workshop Tools edits from `dota_addons/<name>` back into repo `addons/<name>`"),
    ):
        p_s = t_sub.add_parser(sync_cmd, help=help_txt)
        p_s.add_argument("addon_name", help="Name of addon under repo `addons/`")

    p_prot = t_sub.add_parser("proton", help="List or select Proton builds and matching Steam Linux Runtime containers")
    p_prot.add_argument("what", nargs="?", choices=["list", "use", "install", "runtime"], default="list")
    p_prot.add_argument("name", nargs="?", help="Proton folder/display name, script path, or Steam AppID")

    p_vc_tool = t_sub.add_parser("vconsole", help="Interactive TCP VConsole client (waits for running Dota 2 `-vconsole` on port 29000)")
    p_vc_tool.add_argument("--port", type=int, default=29000, help="VConsole TCP port (default: 29000)")
    p_vc_tool.add_argument("--terminal", action="store_true", help="Open VConsole in a new terminal window")

    p_demo = sub.add_parser(
        "demo-logger",
        help="Launch Dota 2 Armory & Hero Demo ('试玩英雄'), log customized loadouts to JSONL, and run transactional auto/pair skinchanger on exit",
    )
    p_demo.add_argument(
        "--output", "-o", type=Path, required=True,
        help="Required session JSONL path (overwritten by default unless --append; read directly under --apply-only)",
    )
    p_demo.add_argument(
        "--mode", "-m", choices=["auto", "pair"], required=True,
        help="Required post-quit skinchanger mode: 'auto' (1st->CM*, 2nd->AH*/EH*[0], 3rd->EH*) or 'pair' (#1..#N -> UIDs)",
    )
    p_demo.add_argument(
        "--uids", nargs="+",
        help="Pre-supplied target UIDs for `--mode pair` (e.g. CM072 AH079 AC056 EB001 -); prompts interactively on TTY if omitted",
    )
    p_demo.add_argument(
        "--apply-only", action="store_true",
        help="Skip launching Dota 2; read existing `--output` JSONL directly and execute `--mode {auto,pair}` skinchanger",
    )
    p_demo.add_argument(
        "--append", action="store_true",
        help="Opt-in append to `--output` instead of the default clean per-session overwrite",
    )
    p_demo.add_argument(
        "--no-build", action="store_true",
        help="Skip running `./arcade build outworld_tavern --skip-maps` after mutating `data/units/`",
    )
    p_demo.add_argument(
        "--dry-run", action="store_true",
        help="Validate and print exact planned UID replacements without mutating `data/units/` or running a build",
    )
    p_demo.add_argument(
        "--units-dir", type=Path, default=None,
        help="Optional override path to `data/units/` directory (defaults to `addons/outworld_tavern/data/units`)",
    )
    p_demo.add_argument("--include-stock", action="store_true", help="Also log unmodified 100%% default hero spawns (skipped by default)")
    p_demo.add_argument(
        "--automaton", "-A", choices=AUTOMATON_CHOICES,
        help="Boot directly into Hero Demo wearing a Dark Carnival Automaton Persona (axe, lc, oracle, morphling, bristleback)",
    )
    p_demo.add_argument(
        "--export-automatons", action="store_true",
        help="Directly export all 5 Dark Carnival Automaton Personas (Axe, LC, Oracle, Morphling, Bristleback) to `--output`",
    )
    p_demo.add_argument("--game-dir", type=Path, help="Explicit Dota 2 game/ directory")
    p_demo.add_argument("--port", type=int, default=0, help="Localhost GSI HTTP port (default: 0 = auto free port)")
    p_demo.add_argument("--gpu", choices=["auto", "nvidia", "amd", "host"], default="auto")
    p_demo.add_argument("--language", default="schinese", help="Dota 2 UI/localization language (default: schinese)")
    p_demo.add_argument(
        "--fps-max",
        type=int,
        default=None,
        help="Optional frame rate cap (+fps_max & +fps_max_ui; omit to use native Dota 2 settings untouched; 0 disables cap explicitly)",
    )
    p_demo.add_argument("--launch-mode", choices=["direct", "steam", "proton"], default="direct", help="Launch via direct container (default), steam -applaunch 570, or explicit proton")
    p_demo.add_argument("--runtime", choices=["auto", "native", "proton"], default="auto", help="Auto-detect Native Linux vs. Proton Windows install, or force 'native' / 'proton'")
    p_demo.add_argument("--proton", help="Proton tool name or path for Proton launches")
    p_demo.add_argument("--renderer", choices=["auto", "dx11", "vulkan"], default="auto", help="Graphics API override (-dx11 / -vulkan)")
    p_demo.add_argument("--no-launch", action="store_true", help="Write GSI config and listen while you launch Dota 2 manually from Steam")

    args, unknown = parser.parse_known_args(argv)
    extra = unknown + extra

    if args.cmd in (None, "doctor"):
        return cmd_doctor(args)
    if args.cmd == "list-workshop":
        items = list_installed_workshop_items()
        for item in items:
            print(f"{item.workshop_id:12s}  {item.size_bytes >> 20:5d} MiB  maps=[{', '.join(item.maps)}]  {item.title}")
        return 0
    if args.cmd == "inspect":
        return cmd_inspect(args)
    if args.cmd == "cmd":
        return cmd_send_command(args)
    if args.cmd == "check":
        return cmd_check(args)
    if args.cmd == "play":
        return cmd_play(args, extra)
    if args.cmd == "build":
        return cmd_build(args)
    if args.cmd == "vmap":
        return cmd_vmap(args)
    if args.cmd == "tools":
        return cmd_tools(args, extra)
    if args.cmd == "demo-logger":
        overwrite_session = not args.append
        if args.apply_only:
            if args.export_automatons:
                export_all_automaton_personas(
                    game_dir=args.game_dir,
                    output_path=args.output,
                    overwrite=overwrite_session,
                    mode=args.mode,
                )
            return apply_skinchanger_session(
                output_path=args.output,
                mode=args.mode,
                uids=args.uids,
                no_build=args.no_build,
                dry_run=args.dry_run,
                units_dir=args.units_dir,
                game_dir=args.game_dir,
            )

        if args.export_automatons:
            export_all_automaton_personas(
                game_dir=args.game_dir,
                output_path=args.output,
                overwrite=overwrite_session,
                mode=args.mode,
            )
            if not args.automaton:
                return apply_skinchanger_session(
                    output_path=args.output,
                    mode=args.mode,
                    uids=args.uids,
                    no_build=args.no_build,
                    dry_run=args.dry_run,
                    units_dir=args.units_dir,
                    game_dir=args.game_dir,
                )

        resume_parts = ["./arcade", "demo-logger", "-o", str(args.output), "-m", args.mode, "--apply-only"]
        if args.uids:
            resume_parts.extend(["--uids", *args.uids])
        if args.no_build:
            resume_parts.append("--no-build")
        if args.dry_run:
            resume_parts.append("--dry-run")

        outcome = serve_demo_logger_session(
            game_dir=args.game_dir,
            output_path=args.output,
            mode=args.mode,
            uids=args.uids,
            units_dir=args.units_dir,
            overwrite=False if args.export_automatons else overwrite_session,
            include_stock=args.include_stock,
            automaton=args.automaton,
            launch=not args.no_launch,
            launch_mode=args.launch_mode,
            runtime=args.runtime,
            proton_hint=args.proton,
            renderer=args.renderer,
            gpu=args.gpu,
            language=args.language,
            fps_max=args.fps_max,
            port=args.port,
            extra_args=extra,
            resume_cli_hint=" ".join(resume_parts),
        )
        if outcome.interrupted or outcome.exit_code != 0:
            return outcome.exit_code
        has_saved_rows = (
            outcome.recorded_count > 0
            or (args.append and outcome.output_path.is_file() and outcome.output_path.stat().st_size > 0)
        )
        if not has_saved_rows:
            print("[demo-logger] No loadouts to apply; skipping skinchanger.", flush=True)
            return 0
        return apply_skinchanger_session(
            output_path=outcome.output_path,
            mode=args.mode,
            uids=args.uids,
            no_build=args.no_build,
            dry_run=args.dry_run,
            units_dir=args.units_dir,
            game_dir=args.game_dir,
        )
    parser.print_help()
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
