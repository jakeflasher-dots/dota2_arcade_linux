"""Unified CLI (`./arcade`) for Dota 2 Workshop Tools & Localhost Arcade Maps on Linux."""
from __future__ import annotations

import argparse
from pathlib import Path
import sys

from .gpu import detect_gpus, hyprland_summary
from .local_bridge import (
    AddonLock,
    _load_aghs_modules,
    inspect_workshop_vpk,
    prepare_workshop_addon,
    serve_arcade_session,
)
from .steam_locator import (
    is_dota_running,
    is_steam_running,
    list_installed_workshop_items,
    locate_native_game_dir,
    steam_libraries,
    validate_addon_name,
)
from .workshop import (
    ADDONS_ROOT,
    RUNTIME_NAMES,
    build_custom_addon,
    compile_resource,
    dmxconvert_vmap,
    ensure_workshop_tools_installed,
    launch_workshop_tools,
    load_dota2tools,
    pull_repo_addon,
    resolve_runtime_entry,
    smoke_test_addon,
    sync_repo_addon,
)


def cmd_doctor(_args) -> int:
    print("=== System & Display (CachyOS / Hyprland / GPU) ===")
    for k, v in hyprland_summary().items():
        print(f"  {k:20s}: {v}")
    gpus = detect_gpus()
    print(f"  recommended_gpu     : {'nvidia' if gpus['nvidia'] else ('amd' if gpus['amd'] else 'host')}")

    print("\n=== Steam & Native Dota 2 ===")
    print(f"  steam_running       : {is_steam_running()}")
    print(f"  dota_running        : {is_dota_running()}")
    libs = steam_libraries()
    print(f"  steam_libraries     : {[str(p) for p in libs]}")
    try:
        game = locate_native_game_dir()
        print(f"  native_dota_game    : {game}")
    except Exception as exc:
        print(f"  native_dota_game    : ERROR ({exc})")

    print("\n=== Dota 2 Workshop Tools (Hybrid Proton + Native Links) ===")
    dt_core, dt_proton, _, _ = load_dota2tools()
    tools = dt_core.Tools()
    tgt, state, current = tools.status()
    print(f"  tools_dir           : {tools.root}")
    print(f"  installed           : {tools.installed}")
    print(f"  native_buildid      : {tgt['buildid']} (up_to_date={current})")
    print(f"  tools_buildid       : {state.get('buildid', 'not installed')}")
    script = dt_core.proton_script(tools)
    rt_appid, rt_ep = resolve_runtime_entry(tools.steam, script, dt_proton)
    print(f"  selected_proton     : {script}")
    print(f"  matched_runtime     : {RUNTIME_NAMES.get(rt_appid, rt_appid)} ({'installed' if rt_ep else 'MISSING'})")
    for d, m in tgt["manifests"].items():
        print(f"  depot {d}        : target={m} installed={state.get('manifests', {}).get(d)}")

    print("\n=== Downloaded Workshop Arcade VPKs ===")
    _, aghs_vpk = _load_aghs_modules()
    items = list_installed_workshop_items(vpk_archive_cls=aghs_vpk.Archive)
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
        args.addon_name,
        compile_maps=not args.skip_maps,
        include_vis=args.vis,
        full_lighting=args.full_lighting,
    )
    return 0


def cmd_smoke(args) -> int:
    import json

    ok, report = smoke_test_addon(
        args.addon_name,
        map_name=args.map,
        unlock_all=not args.normal,
        build_first=not args.no_build,
        native=args.native,
        timeout=args.timeout,
    )
    print(json.dumps(report, indent=2))
    return 0 if ok else 1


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


def cmd_extract_aghs3(args) -> int:
    import fnmatch

    addon_name = validate_addon_name(args.addon)
    _, aghs_vpk = _load_aghs_modules()
    items = list_installed_workshop_items(vpk_archive_cls=aghs_vpk.Archive)
    match = next((it for it in items if it.workshop_id == args.workshop_id), None)
    if match is None:
        print(f"Workshop item {args.workshop_id} is not installed locally.", file=sys.stderr)
        return 1
    arc = aghs_vpk.Archive(match.vpk_path)
    game_dst = ADDONS_ROOT / addon_name / "game"
    extracted = 0
    for rel_path in sorted(arc.entries):
        if fnmatch.fnmatch(rel_path, args.pattern):
            out_file = (game_dst / rel_path).resolve()
            if not str(out_file).startswith(str(game_dst.resolve()) + "/"):
                continue
            out_file.parent.mkdir(parents=True, exist_ok=True)
            out_file.write_bytes(arc.read(rel_path))
            extracted += 1
            if extracted >= args.limit:
                break
    print(f"[extract-aghs3] Extracted {extracted} file(s) matching '{args.pattern}' -> {game_dst}")
    return 0


def cmd_inspect(args) -> int:
    import json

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
    game_dir = locate_native_game_dir(args.game_dir)
    unlock_all = not args.normal
    if args.workshop_id:
        addon_slug = args.addon or f"ws_{args.workshop_id}"
        with AddonLock(game_dir / "dota_addons" / addon_slug):
            _, default_map, _ = prepare_workshop_addon(
                args.workshop_id,
                addon_slug,
                game_dir=game_dir,
                source_vpk=args.source,
            )
            map_name = args.map or default_map
            if args.prepare_only:
                return 0
            return serve_arcade_session(
                game_dir,
                addon_slug,
                map_name,
                launch=not args.bridge_only,
                launch_mode=args.launch_mode,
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

    if not args.addon:
        raise SystemExit("Pass either --workshop-id ID (for subscribed Workshop maps) or --addon NAME (for custom addons).")

    addon_slug = validate_addon_name(args.addon)
    if (ADDONS_ROOT / addon_slug / "game").is_dir():
        sync_repo_addon(addon_slug)

    map_name = args.map or addon_slug
    with AddonLock(game_dir / "dota_addons" / addon_slug):
        return serve_arcade_session(
            game_dir,
            addon_slug,
            map_name,
            launch=not args.bridge_only,
            launch_mode=args.launch_mode,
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


def cmd_tools(args, extra: list[str]) -> int:
    sub = args.tools_cmd or "status"
    if sub == "setup":
        root = ensure_workshop_tools_installed(args.dir, proton_name=args.proton)
        print(f"[workshop] Ready at {root}")
        return 0
    if sub == "launch":
        if args.addon and (ADDONS_ROOT / args.addon / "game").is_dir():
            sync_repo_addon(args.addon, tools_dir=args.dir)
        proc = launch_workshop_tools(
            tools_dir=args.dir,
            addon=args.addon or "",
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
    if sub in ("sync-addon", "link-addon"):
        dst_game, dst_content = sync_repo_addon(args.addon_name, tools_dir=args.dir)
        print(f"Synced custom addon '{args.addon_name}' (Btrfs CoW real directories):\n  game    -> {dst_game}\n  content -> {dst_content}")
        return 0
    if sub == "pull-addon":
        g_cnt, c_cnt = pull_repo_addon(args.addon_name, tools_dir=args.dir)
        print(f"Pulled {g_cnt} game file(s) and {c_cnt} content file(s) back into addons/{args.addon_name}/")
        return 0

    # Delegate remaining subcommands (`gui`, `status`, `proton`, `vconsole`, `new-addon`, `render`, `builds`) to dota2tools CLI:
    _, _, dt_cli, _ = load_dota2tools()
    forwarded = []
    if args.dir:
        forwarded += ["--dir", str(args.dir)]
    forwarded.append(sub)
    forwarded.extend(extra)
    return dt_cli.main(forwarded) or 0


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

    p_play = sub.add_parser("play", help="Prepare & launch a subscribed Workshop map or local custom addon on native Linux Dota 2")
    p_play.add_argument("--workshop-id", "-w", help="Subscribed Steam Workshop ID (e.g. 2483181385)")
    p_play.add_argument("--addon", "-a", help="Local addon folder name (default: ws_<id> for Workshop, or repo addon name)")
    p_play.add_argument("--map", "-m", help="Map name inside addon (auto-detected from addoninfo.txt if omitted)")
    p_play.add_argument("--game-dir", type=Path, help="Explicit Dota 2 game/ directory")
    p_play.add_argument("--source", type=Path, help="Explicit Workshop .vpk path")
    p_play.add_argument("--port", type=int, default=27015)
    p_play.add_argument("--gpu", choices=["auto", "nvidia", "amd", "host"], default="auto")
    p_play.add_argument("--language", default="schinese", help="Dota 2 UI/localization language for playtesting (default: schinese)")
    p_play.add_argument("--fps-max", type=int, default=60, help="Frame rate cap (+fps_max & +fps_max_ui) for native Linux Dota 2 (default: 60; 0 disables override)")
    p_play.add_argument("--launch-mode", choices=["steam", "direct"], default="steam", help="Launch via `steam -applaunch 570` (default) or direct Sniper `dota.sh`")
    p_play.add_argument("--normal", "--no-unlock-all", dest="normal", action="store_true", help="Play in Normal Progression mode (disable unlock-all & sandbox cheats; earn & save unlocks locally)")
    p_play.add_argument("--reset-progress", action="store_true", help="Reset saved local progression for this addon before starting")
    p_play.add_argument("--internet", action="store_true", help="Set sv_lan 0 instead of pure localhost sv_lan 1")
    p_play.add_argument("--prepare-only", action="store_true", help="Only build/patch the local addon without launching Dota")
    p_play.add_argument("--bridge-only", action="store_true", help="Run only the local HTTP/storage bridge without launching Dota")
    p_play.add_argument("--offline-mock", action="store_true", help="Return mock 200 OK JSON if remote Arcade backend is dead/offline")
    p_play.add_argument("--allow-origin", action="append", help="Restrict outbound HTTP bridge to specific origin(s)")
    p_play.add_argument("--probe", action="store_true", help="Run AHB/1 HTTP callback self-test on map activation")

    p_build = sub.add_parser("build", help="Full agentic build: TSTL LuaJIT + esbuild Panorama TS + KV check + resourcecompiler + Btrfs sync")
    p_build.add_argument("addon_name", nargs="?", default="localhost_arena", help="Repo addon name under `addons/`")
    p_build.add_argument("--skip-maps", action="store_true", help="Skip `.vmap` -> `.vpk` map compilation")
    p_build.add_argument("--vis", action="store_true", help="Include visibility (`-vis`) stage during map compile")
    p_build.add_argument("--full-lighting", action="store_true", help="Include VRad baked lighting during map compile")

    p_smoke = sub.add_parser("smoke", help="Automated agentic verification: build addon, boot `-tools -vconsole`, verify zero script errors, and exit")
    p_smoke.add_argument("addon_name", nargs="?", default="localhost_arena")
    p_smoke.add_argument("--map", "-m", help="Map name to boot (default: addon name)")
    p_smoke.add_argument("--normal", "--no-unlock-all", dest="normal", action="store_true", help="Smoke-test Normal Progression mode instead of Unlock-All")
    p_smoke.add_argument("--no-build", action="store_true", help="Skip running `arcade build` before smoke test")
    p_smoke.add_argument("--native", action="store_true", help="Smoke-test directly on native Linux Dota 2 instead of Proton Workshop Tools")
    p_smoke.add_argument("--timeout", type=int, default=90)

    p_vmap = sub.add_parser("vmap", help="Programmatic headless `.vmap` <-> KeyValues2 text conversion (`dmxconvert.exe`)")
    v_sub = p_vmap.add_subparsers(dest="vmap_cmd", required=True)
    for vc_name, vc_help in (("unpack", "Convert binary `.vmap` -> editable `.kv2.vmap` text"), ("pack", "Convert `.kv2.vmap` text -> binary `.vmap`")):
        p_vc = v_sub.add_parser(vc_name, help=vc_help)
        p_vc.add_argument("input_file")
        p_vc.add_argument("output_file", nargs="?")

    p_ext = sub.add_parser("extract-aghs3", help="Selectively extract compiled `_c` icons/assets from local Workshop VPK 2483181385")
    p_ext.add_argument("--pattern", required=True, help="Glob pattern inside VPK, e.g. 'panorama/images/spellicons/*_png.vtex_c'")
    p_ext.add_argument("--addon", default="outworld_tavern", help="Target repo addon under `addons/`")
    p_ext.add_argument("--workshop-id", default="2483181385")
    p_ext.add_argument("--limit", type=int, default=200)

    p_tools = sub.add_parser("tools", help="Manage & launch Dota 2 Workshop Tools (Proton + native symlinks)")
    p_tools.add_argument("--dir", type=Path, help="Workshop tools directory (default: ~/.local/share/dota2-workshop-tools)")
    t_sub = p_tools.add_subparsers(dest="tools_cmd")

    p_setup = t_sub.add_parser("setup", help="Download/update Windows depots + DLC 381450 via running Steam client & link native files")
    p_setup.add_argument("--proton", help="Proton version to configure (default: Proton - Experimental)")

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
        ("link-addon", "Alias for `sync-addon`"),
        ("pull-addon", "Pull Hammer / Workshop Tools edits from `dota_addons/<name>` back into repo `addons/<name>`"),
    ):
        p_s = t_sub.add_parser(sync_cmd, help=help_txt)
        p_s.add_argument("addon_name", help="Name of addon under repo `addons/`")

    for passthrough in ("gui", "status", "proton", "vconsole", "new-addon", "render", "builds"):
        t_sub.add_parser(passthrough, help=f"Passthrough to dota2-tools `{passthrough}`")

    args, unknown = parser.parse_known_args(argv)
    extra = unknown + extra

    if args.cmd in (None, "doctor"):
        return cmd_doctor(args)
    if args.cmd == "list-workshop":
        _, aghs_vpk = _load_aghs_modules()
        items = list_installed_workshop_items(vpk_archive_cls=aghs_vpk.Archive)
        for item in items:
            print(f"{item.workshop_id:12s}  {item.size_bytes >> 20:5d} MiB  maps=[{', '.join(item.maps)}]  {item.title}")
        return 0
    if args.cmd == "inspect":
        return cmd_inspect(args)
    if args.cmd == "play":
        return cmd_play(args, extra)
    if args.cmd == "build":
        return cmd_build(args)
    if args.cmd == "smoke":
        return cmd_smoke(args)
    if args.cmd == "vmap":
        return cmd_vmap(args)
    if args.cmd == "extract-aghs3":
        return cmd_extract_aghs3(args)
    if args.cmd == "tools":
        return cmd_tools(args, extra)
    parser.print_help()
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
