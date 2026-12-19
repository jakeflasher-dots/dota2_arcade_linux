"""Unified CLI (`./arcade`) for Dota 2 Workshop Tools & Localhost Arcade Maps on Linux."""
from __future__ import annotations

import argparse
from contextlib import nullcontext
from pathlib import Path
import shlex
import sys

from .skinchanger_capture import (
    AUTOMATON_CHOICES,
    export_all_automaton_personas,
    serve_skinchanger_session,
)
from .lotus_build import SANDBOX, LotusBuild, resolve_host
from .lotus_telemetry import arena_request
from .local_bridge import (
    AddonLock,
    prepare_workshop_addon,
    serve_arcade_session,
)
from .skinchanger import apply_skinchanger_session
from .steam_locator import (
    extract_addoninfo_maps,
    is_dota_running,
    list_installed_protons,
    list_installed_workshop_items,
    locate_native_game_dir,
    steam_install_app,
    validate_addon_name,
)
from .vconsole import (
    open_vconsole_terminal,
    run_vconsole_shell,
)
from .workshop import (
    ADDONS_ROOT,
    RUNTIME_NAMES,
    build_custom_addon,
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


def cmd_build(args) -> int:
    build_custom_addon(
        validate_addon_name(args.addon_name),
        map_name=args.map,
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


def cmd_play(args, extra: list[str]) -> int:
    if not args.workshop_id and not args.addon:
        raise SystemExit("Pass either --workshop-id ID (for subscribed Workshop maps) or --addon NAME (for custom addons).")

    game_dir = locate_native_game_dir(args.game_dir)
    unlock_all = (args.mode != "normal") and (not args.normal)
    addon_slug = validate_addon_name(args.addon or f"ws_{args.workshop_id}")
    sweep = arena_request(args, ADDONS_ROOT / addon_slug)
    if sweep is not None and args.map is None:
        args.map = SANDBOX

    lotus = None
    if addon_slug == "lotus_ascent":
        if args.workshop_id:
            raise ValueError("Choose a separate addon name for Workshop content. lotus_ascent is a local addon.")
        host = resolve_host(ADDONS_ROOT / addon_slug, args.map)
        if host == SANDBOX and args.reset_progress:
            raise ValueError("--reset-progress would erase campaign progress. Repick in lotus_sandbox to reset practice.")
        tools = get_workshop_tools()
        if game_dir.resolve() != (tools.dota_root / "game").resolve():
            raise ValueError(f"Lotus staging uses {tools.dota_root / 'game'}, but --game-dir resolved to {game_dir}.")
        if not args.bridge_only and is_dota_running():
            raise RuntimeError("Dota 2 is already running. Quit Dota before staging Lotus, or use --bridge-only.")
        args.map = host

    with AddonLock(game_dir / "dota_addons" / addon_slug):
        if addon_slug == "lotus_ascent":
            lotus = LotusBuild(ADDONS_ROOT / addon_slug, args.map, tools)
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
                    if lotus:
                        lotus.stage_ready(tools_dir=None, sync=not args.bridge_only or not is_dota_running())
                    else:
                        sync_repo_addon(addon_slug, skip_maps=args.skip_maps)
                else:
                    build_custom_addon(
                        addon_slug,
                        map_name=args.map if lotus else None,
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
            language=args.language or ("english" if addon_slug == "lotus_ascent" else "schinese"),
            terrain_skin=args.terrain,
            allowed_origins=args.allow_origin,
            allow_loopback=True,
            offline_mock=args.offline_mock,
            probe=args.probe,
            arena_sweep=sweep,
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
        stats = relink_workshop_tools(tools)
        print(f"[workshop] Relinked Workshop Tools ({tools.root}): {stats}")
        return 0

    if sub == "launch":
        addon_slug = validate_addon_name(args.addon) if args.addon else ""
        lock = AddonLock(addon_slug) if addon_slug == "lotus_ascent" else nullcontext()
        with lock:
            if addon_slug == "lotus_ascent" and args.map:
                if is_dota_running():
                    raise RuntimeError("Quit Dota before staging Lotus for Workshop Tools.")
                tools = get_workshop_tools(args.dir)
                LotusBuild(ADDONS_ROOT / addon_slug, args.map, tools).stage_ready(tools_dir=args.dir)
            elif addon_slug and (ADDONS_ROOT / addon_slug / "game").is_dir():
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
                terrain_skin=args.terrain,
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
    if argv[:1] == ["skinchanger"]:
        # Keep relic-only switches out of the permissive hero launch parser,
        # including a mistaken mixed-mode invocation. Respect launch arguments
        # after the explicit "--" separator in existing auto and pair sessions.
        options = argv[:argv.index("--")] if "--" in argv else argv
        relic_actions = {"--set", "--undo", "--batch", "--list", "--search", "--show", "--courier",
                         "--form", "--team", "--style", "--dry-run"}
        if any(arg.partition("=")[0] in relic_actions or arg in ("--mode=relic", "-mrelic", "-m=relic") or
               (arg in ("-m", "--mode") and options[i+1:i+2] == ["relic"]) for i, arg in enumerate(options)):
            from .relic_logger import main as relic_main
            return relic_main(argv[1:])
    extra: list[str] = []
    if "--" in argv:
        idx = argv.index("--")
        argv, extra = argv[:idx], argv[idx + 1 :]

    parser = argparse.ArgumentParser(
        prog="arcade",
        description="Build and run local Dota 2 Arcade addons and Workshop maps on Linux.",
    )
    sub = parser.add_subparsers(dest="cmd")

    sub.add_parser("list-workshop", help="List downloaded Dota 2 Workshop VPKs and their map names")

    p_play = sub.add_parser("play", help="Prepare & launch a subscribed Workshop map or local custom addon on Native Linux or Proton Dota 2")
    p_play.add_argument("--workshop-id", "-w", help="Subscribed Steam Workshop ID (e.g. 2483181385)")
    p_play.add_argument("--addon", "-a", help="Local addon folder name (default: ws_<id> for Workshop, or repo addon name)")
    p_play.add_argument("--map", "-m", help="Map name inside addon (auto-detected from addoninfo.txt if omitted)")
    sweep = p_play.add_argument_group("Lotus Ascent live Sandbox Arena")
    sweep.add_argument("--arena-sweep", action="store_true", help="Start a live Arena batch on lotus_sandbox")
    sweep.add_argument("--arena-only", metavar="CM021,CM050", help="Restrict the batch to these Commander IDs")
    sweep.add_argument("--arena-exclude", metavar="CM021,CM050", help="Remove these Commander IDs from the batch")
    sweep.add_argument("--arena-seed", type=int, help="Positive starting Arena seed (up to 2147483646)")
    sweep.add_argument("--arena-timeout", type=float, help="Positive combat timeout in game seconds per matchup")
    sweep.add_argument("--arena-opponent", choices=("chiwei", "cosmic_king"), help="Run just this opponent (default both)")
    p_play.add_argument("--game-dir", type=Path, help="Explicit Dota 2 game/ directory")
    p_play.add_argument("--source", type=Path, help="Explicit Workshop .vpk path")
    p_play.add_argument("--port", type=int, default=27015)
    p_play.add_argument("--gpu", choices=["auto", "nvidia", "amd", "host"], default="auto")
    p_play.add_argument("--language", help="Dota UI language (English for Lotus Ascent, schinese otherwise)")
    p_play.add_argument(
        "--launch-mode",
        choices=["steam", "direct", "proton"],
        default="direct",
        help="Launch via a direct container (default), Steam, or explicit Proton.",
    )
    p_play.add_argument(
        "--runtime",
        choices=["auto", "native", "proton"],
        default="auto",
        help="Client runtime: auto-detect Native Linux vs. Proton Windows install (default), or force 'native' / 'proton'",
    )
    p_play.add_argument("--proton", help="Proton tool name or path when running Windows `dota2.exe` (default: Steam CompatToolMapping for 570, e.g. proton-cachyos-slr)")
    p_play.add_argument("--renderer", choices=["auto", "dx11", "vulkan"], default="auto", help="Graphics API override (-dx11 via DXVK or -vulkan; default: auto)")
    p_play.add_argument("--mode", choices=["sandbox", "normal"], default="sandbox", help="Sandbox enables testing controls by default. Normal uses separate progression and disables sandbox controls.")
    p_play.add_argument("--normal", "--no-unlock-all", dest="normal", action="store_true", help="Play in Normal Progression mode (alias for --mode normal)")
    p_play.add_argument(
        "--terrain",
        default="random",
        help="7.42 encounter terrain skin (+ot_terrain_skin): random|default|dota|journey|reef|winter|cavern|carnival|coloseum|ti10|spring|jungle|desert|0..10 (default: random)",
    )
    p_play.add_argument("--reset-progress", action="store_true", help="Reset saved local progression for this addon before starting")
    p_play.add_argument("--internet", action="store_true", help="Set sv_lan 0 instead of pure localhost sv_lan 1")
    p_play.add_argument("--prepare-only", action="store_true", help="Only build/patch the local addon without launching Dota")
    p_play.add_argument("--bridge-only", action="store_true", help="Run only the local HTTP/storage bridge without launching Dota")
    p_play.add_argument("--offline-mock", action="store_true", help="Return mock 200 OK JSON if remote Arcade backend is dead/offline")
    p_play.add_argument("--allow-origin", action="append", help="Restrict outbound HTTP bridge to specific origin(s)")
    p_play.add_argument("--probe", action="store_true", help="Run AHB/1 HTTP callback self-test on map activation")
    p_play.add_argument("--skip-maps", action="store_true", help="Skip `.vmap` -> `.vpk` map compilation when building custom addon")
    p_play.add_argument("--skip-vscripts", action="store_true", help="Skip VScript TypeScriptToLua (`tstl`) compilation when building custom addon")
    p_play.add_argument("--skip-panorama", action="store_true", help="Reuse compiled Panorama scripts and resources when available")
    p_play.add_argument("--no-build", action="store_true", help="Skip running `build_custom_addon` before launching custom addon (sync only)")

    p_build = sub.add_parser("build", help="Build and sync the addon, including maps unless --skip-maps is set")
    p_build.add_argument("addon_name", nargs="?", default="lotus_ascent", help="Repo addon name under `addons/`")
    p_build.add_argument("--map", "-m", help="Build one Lotus host with its shared battlefields. Omit for all maps.")
    p_build.add_argument("--skip-maps", action="store_true", help="Skip `.vmap` -> `.vpk` map compilation")
    p_build.add_argument("--skip-vscripts", action="store_true", help="Skip VScript TypeScriptToLua (`tstl`) compilation")
    p_build.add_argument("--skip-panorama", action="store_true", help="Reuse compiled Panorama scripts and resources when available")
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
    p_launch.add_argument(
        "--terrain",
        default=None,
        help="Optional 7.42 encounter terrain skin (+ot_terrain_skin): random|default|dota|journey|reef|winter|cavern|carnival|coloseum|ti10|spring|jungle|desert|0..10",
    )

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
        "skinchanger",
        help="Capture Demo Hero or Demo Courier appearances. Use -m relic --help for Tavern pedestal edits.",
        description="Capture spawned models and apply after Dota exits. For Lotus couriers click Demo Courier in the Armory.",
        epilog="Use --addon lotus_ascent with -m courier, -m pair -o session.jsonl --uids P '#H' E, "
               "or -m reset --uids C B.",
    )
    p_demo.add_argument(
        "--addon", choices=["outworld_tavern", "lotus_ascent"], default="lotus_ascent",
        help="Roster to update. Defaults to lotus_ascent. Lotus writes only its appearance overrides.",
    )
    p_demo.add_argument(
        "--output", "-o", type=Path,
        help="JSONL session, required for auto/pair. Courier uses a new save_data file if omitted. Existing files are replaced unless --append.",
    )
    p_demo.add_argument(
        "--mode", "-m", choices=["auto", "pair", "courier", "reset"], required=True,
        help="Match automatically, pair one UID per row, capture just the Lotus courier (#E), or restore stock Lotus models",
    )
    p_demo.add_argument(
        "--uids", nargs="+",
        help="Pair targets such as CM072 EC047 EB001 - for Tavern or CM021 C L N H B - for Lotus. Use E for a courier. Quote '#H' or type H.",
    )
    p_demo.add_argument("--item-def", type=int, help="Optional shortcut to assign a known courier definition without launching Dota")
    p_demo.add_argument(
        "--apply-only", action="store_true",
        help="Read a saved JSONL session without launching Dota 2",
    )
    p_demo.add_argument(
        "--append", action="store_true",
        help="Opt-in append to `--output` instead of the default clean per-session overwrite",
    )
    p_demo.add_argument(
        "--no-build", action="store_true",
        help="Skip the selected addon's incremental build after applying changes",
    )
    p_demo.add_argument(
        "--units-dir", type=Path, default=None,
        help="Optional override path to `data/units/` directory (defaults to `addons/outworld_tavern/data/units`)",
    )
    p_demo.add_argument("--include-stock", action="store_true", help="Also log stock heroes or the default donkey (skipped by default)")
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
    p_demo.add_argument("--language", help="Dota UI language (English for Lotus Ascent, schinese otherwise)")
    p_demo.add_argument("--launch-mode", choices=["direct", "steam", "proton"], default="direct", help="Launch via direct container (default), steam -applaunch 570, or explicit proton")
    p_demo.add_argument("--runtime", choices=["auto", "native", "proton"], default="auto", help="Auto-detect Native Linux vs. Proton Windows install, or force 'native' / 'proton'")
    p_demo.add_argument("--proton", help="Proton tool name or path for Proton launches")
    p_demo.add_argument("--renderer", choices=["auto", "dx11", "vulkan"], default="auto", help="Graphics API override (-dx11 / -vulkan)")
    p_demo.add_argument("--no-launch", action="store_true", help="Write GSI config and listen while you launch Dota 2 manually from Steam")

    args, unknown = parser.parse_known_args(argv)
    extra = unknown + extra

    if args.cmd is None:
        parser.print_help()
        return 0
    if args.cmd == "list-workshop":
        items = list_installed_workshop_items()
        for item in items:
            print(f"{item.workshop_id:12s}  {item.size_bytes >> 20:5d} MiB  maps=[{', '.join(item.maps)}]  {item.title}")
        return 0
    if args.cmd == "play":
        return cmd_play(args, extra)
    if args.cmd == "build":
        return cmd_build(args)
    if args.cmd == "vmap":
        return cmd_vmap(args)
    if args.cmd == "tools":
        return cmd_tools(args, extra)
    if args.cmd == "skinchanger":
        lotus = args.addon == "lotus_ascent"
        capture_source = "hero"
        # A misspelled or misplaced roster switch must never silently select
        # the default Tavern writer, including on an --apply-only invocation.
        if (sum(arg.partition("=")[0] == "--addon" for arg in argv) > 1
                or any(arg.partition("=")[0] == "--addon" or arg.rsplit("=", 1)[-1] == "lotus_ascent" for arg in extra)):
            p_demo.error("Specify --addon exactly once before the -- separator.")
        if args.mode in ("auto", "pair") and args.output is None:
            p_demo.error("Auto and pair require --output/-o.")
        if lotus:
            from . import lotus_logger
            if unknown:
                p_demo.error("Unrecognized arguments. Place Dota launch switches after --.")
            capture_source = lotus_logger.validate_options(args, p_demo)
            if args.mode == "reset" or args.item_def is not None:
                return lotus_logger.apply_session(args)
        elif args.mode in ("courier", "reset") or args.item_def is not None:
            p_demo.error("Courier, reset and --item-def require --addon lotus_ascent.")

        def apply_session(path: Path) -> int:
            if lotus:
                return lotus_logger.apply_session(args, path)
            return apply_skinchanger_session(
                output_path=path,
                mode=args.mode,
                uids=args.uids,
                no_build=args.no_build,
                units_dir=args.units_dir,
                game_dir=args.game_dir,
            )

        overwrite_session = not args.append
        if args.apply_only:
            if args.export_automatons:
                export_all_automaton_personas(
                    game_dir=args.game_dir,
                    output_path=args.output,
                    overwrite=overwrite_session,
                    mode=args.mode,
                )
            return apply_session(args.output)

        if args.export_automatons:
            export_all_automaton_personas(
                game_dir=args.game_dir,
                output_path=args.output,
                overwrite=overwrite_session,
                mode=args.mode,
            )
            if not args.automaton:
                return apply_session(args.output)

        resume_parts = ["./arcade", "skinchanger", "-o", str(args.output), "-m", args.mode, "--apply-only"]
        if lotus:
            resume_parts.extend(["--addon", args.addon])
        if args.units_dir:
            resume_parts.extend(["--units-dir", str(args.units_dir)])
        if args.game_dir:
            resume_parts.extend(["--game-dir", str(args.game_dir)])
        if args.uids:
            resume_parts.extend(["--uids", *args.uids])
        if args.no_build:
            resume_parts.append("--no-build")

        outcome = serve_skinchanger_session(
            game_dir=args.game_dir,
            output_path=args.output,
            mode=args.mode,
            overwrite=False if args.export_automatons else overwrite_session,
            include_stock=args.include_stock,
            automaton=args.automaton,
            launch=not args.no_launch,
            launch_mode=args.launch_mode,
            runtime=args.runtime,
            proton_hint=args.proton,
            renderer=args.renderer,
            gpu=args.gpu,
            language=args.language or ("english" if lotus else "schinese"),
            port=args.port,
            extra_args=extra,
            resume_cli_hint=shlex.join(resume_parts),
            capture_source=capture_source,
        )
        if outcome.interrupted or outcome.exit_code != 0:
            return outcome.exit_code
        has_saved_rows = (
            outcome.recorded_count > 0
            or (not lotus and args.append and outcome.output_path.is_file() and outcome.output_path.stat().st_size > 0)
        )
        if not has_saved_rows:
            print("[skinchanger] No loadouts to apply.", flush=True)
            return 0
        return apply_session(outcome.output_path)
    parser.print_help()
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
