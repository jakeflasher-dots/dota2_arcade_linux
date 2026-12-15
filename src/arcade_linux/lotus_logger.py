"""Import Hero Demo appearances into Lotus without mutating a combat roster."""
from __future__ import annotations

import argparse
from datetime import datetime
from pathlib import Path
import sys

from .local_bridge import AddonLock, SAVE_DIR
from .lotus_appearance import commander_heroes, resolve_appearances
from .relic_logger import _encode, _object, _write
from .skinchanger import NormalizedLoadout, SkinchangerError, normalize_demo_loadout_row, parse_pair_tokens
from .vpk_loadout_lib import load_jsonl
from .workshop import ADDONS_ROOT, build_custom_addon

ADDON = ADDONS_ROOT / "lotus_ascent"
UNITS = ADDON / "data" / "units"
APPEARANCES = UNITS / "appearances.json"


def _targets(raw: list[str], mode: str) -> list[str]:
    ids = []
    heroes = commander_heroes(ADDON)
    for token in parse_pair_tokens(raw):
        uid = token.upper().removeprefix("#")
        if mode == "pair" and uid in ("-", "SKIP"):
            ids.append("-")
            continue
        if uid == "P":
            uid = "CM021"
        if uid not in {"C", "H", "B", "E", "L", "N"} and uid not in heroes:
            raise ValueError(f"Unknown Lotus UID {token!r}. Choose a CM ID, C, L, N, H, B or E. Mirrors follow their CM.")
        if uid in ids:
            raise ValueError(f"Repeated Lotus UID #{uid}.")
        ids.append(uid)
    if not ids:
        raise ValueError("Supply at least one target UID.")
    return ids


def validate_options(args: argparse.Namespace, parser: argparse.ArgumentParser) -> str:
    """Choose the capture sources before launching or replacing a session."""
    if args.units_dir is not None:
        parser.error("--units-dir is a Tavern option. Lotus always edits its own appearance file.")
    if args.item_def is not None and (args.mode != "courier" or args.item_def <= 0):
        parser.error("--item-def needs a positive definition with -m courier.")
    if args.mode == "reset" or args.item_def is not None:
        if not args.uids:
            parser.error(f"{args.mode} requires --uids.")
        if args.output or args.automaton or args.export_automatons or args.append or args.include_stock or args.apply_only:
            parser.error(f"{args.mode} works directly on Lotus. Omit the Hero Demo capture options.")
    elif args.mode == "courier" and not args.output:
        if args.append or args.apply_only:
            parser.error("Use -o to identify the existing courier session.")
        args.output = SAVE_DIR / datetime.now().strftime("lotus-couriers-%Y%m%d-%H%M%S-%f.jsonl")
    ids = []
    if args.uids:
        if args.mode == "auto":
            parser.error("Use -m pair for explicit --uids.")
        try:
            ids = _targets(args.uids, args.mode)
        except ValueError as exc:
            parser.error(str(exc))
        if args.mode == "courier" and ids != ["E"]:
            parser.error("Courier mode targets #E. Omit --uids or use --uids E.")
    if args.output and (not args.apply_only or args.export_automatons):
        if args.output.expanduser().resolve().is_relative_to(ADDONS_ROOT):
            parser.error("Choose a capture path outside addons/, such as save_data/lotus.jsonl.")
    if args.apply_only or args.mode == "reset" or args.item_def is not None:
        return "hero"
    if args.mode == "courier" or "E" in ids:
        if args.automaton or args.export_automatons:
            parser.error("Automaton heroes cannot be assigned to a courier.")
        if args.no_launch or args.launch_mode == "steam":
            parser.error("Demo Courier needs the logger's direct launch. Omit --no-launch and use --launch-mode direct.")
        return "both" if set(ids) - {"E", "-"} else "courier"
    if ids or args.automaton or args.export_automatons or args.no_launch or args.launch_mode == "steam":
        return "hero"
    return "both"


def _hero_record(row: NormalizedLoadout) -> dict:
    """Keep only the fitted rig, visible styles and English presentation fields."""
    styles = {}
    for model in row.wearable_models:
        source = row.model_styles.get(model)
        if source is not None:
            if not isinstance(source, dict):
                raise ValueError(f"Invalid model style for {model} in row {row.index}.")
            styles[model] = {key: source[key] for key in ("material_group", "econ_skin", "bodygroups") if key in source}
    name = row.hero_en
    if not name or name == row.hero_npc or not name.isascii():
        name = row.hero_npc.removeprefix("npc_dota_hero_").replace("_", " ").title()
    return {"kind": "hero", "loadout": {
        "hero_npc": row.hero_npc,
        "hero_en": name,
        "rig_model": row.rig_model,
        "rig_material_group": row.rig_material_group,
        "rig_bodygroups": row.rig_bodygroups,
        "wearable_models": row.wearable_models,
        "model_styles": styles,
        "item_defs": row.item_defs,
        "item_styles": row.item_styles,
    }}


def _choose(options: list[dict], title: str) -> dict | None:
    if not options:
        raise ValueError("No demo couriers in this session.")
    if len(options) == 1:
        return options[0]
    print(title)
    for i, row in enumerate(options, 1):
        print(f"  {i}. {row['summary_en']}")
    if not sys.stdin.isatty():
        raise ValueError("Run --apply-only in a terminal to select a courier. No changes applied.")
    while True:
        reply = input("Choose by number for #E, or q to cancel > ").strip().lower()
        if reply in ("q", "quit", "exit"):
            return None
        if reply.isdecimal() and 1 <= int(reply) <= len(options):
            return options[int(reply) - 1]


def _courier_record(row: dict) -> dict | None:
    if "candidates" in row:
        row = _choose(row["candidates"], "These couriers share the spawned model. Select the appearance you tried.")
        if row is None:
            return None
    edit = {"kind": "courier", "item_def": row["item_def"]}
    if row.get("style") is not None:
        edit["style"] = row["style"]
    return edit


def _session_edits(path: Path, mode: str, tokens: list[str] | None) -> dict[str, dict]:
    records = load_jsonl(path.expanduser().resolve())
    if not records:
        raise ValueError("The session is empty.")
    couriers = [rec for rec in records if rec.get("kind") == "courier"]
    if mode == "courier" or (mode == "auto" and len(couriers) == len(records)) or (
        mode == "pair" and tokens and _targets(tokens, mode) == ["E"] and len(records) == len(couriers)
    ):
        choice = _choose(couriers, "Choose one of the couriers you tried.")
        edit = _courier_record(choice) if choice else None
        return {"E": edit} if edit else {}
    rows = [None if rec.get("kind") == "courier" else normalize_demo_loadout_row(rec, i, source_label=str(path))
            for i, rec in enumerate(records, 1)]
    roster = _object((UNITS / "roster.json").read_bytes(), "roster.json")
    heroes = commander_heroes(ADDON)
    if mode == "auto":
        # Never route a second copy into an unrelated creep or boss.
        ids = []
        for row in rows:
            if row is None:
                raise ValueError("Mixed hero and courier session. Use -m pair --apply-only to choose which rows to keep.")
            targets = [u for u, npc in heroes.items() if npc == row.hero_npc and u not in ids]
            if roster["H"]["hero"] == row.hero_npc and "H" not in ids:
                targets.append("H")
            if len(targets) != 1:
                choices = ", ".join(targets) or "no unused matching Commander"
                raise ValueError(f"Row {row.index} ({row.hero_npc}) has {choices}. Use -m pair --uids to choose.")
            ids.append(targets[0])
    else:
        if tokens is None:
            if not sys.stdin.isatty():
                raise ValueError("Lotus pair mode needs --uids or an interactive terminal.")
            for i, row in enumerate(rows, 1):
                summary = f"{row.hero_en} — {row.skin_name_en}" if row else f"Courier — {records[i-1]['summary_en']}"
                print(f"{i}. {summary}")
            print("Enter CM IDs from the picker or one of these route templates")
            print("  ".join(f"#{uid} {roster[uid]['name']}" for uid in ("C", "L", "N", "H", "B", "E")))
            answer = input("Enter one UID per row, '-' to skip or 'q' to cancel > ")
            if answer.strip().lower() in ("q", "quit", "exit"):
                return {}
            tokens = [answer]
        ids = _targets(tokens, mode)
        if len(ids) != len(rows):
            raise ValueError(f"Expected {len(rows)} UIDs, received {len(ids)}. Use '-' to skip a row.")
    edits = {}
    for i, (uid, row) in enumerate(zip(ids, rows, strict=True), 1):
        if uid == "-":
            continue
        if row is None:
            if uid != "E":
                raise ValueError(f"Row {i} is a courier. Assign E or skip it with '-'.")
            edit = _courier_record(records[i-1])
            if not edit:
                return {}
            edits[uid] = edit
            continue
        if uid == "E":
            raise ValueError(f"Row {i} is a hero. #E requires a Demo Courier capture.")
        if uid in heroes and row.hero_npc != heroes[uid]:
            raise ValueError(f"Row {row.index} cannot dress #{uid}. Expected {heroes[uid]}.")
        edits[uid] = _hero_record(row)
    return edits


def _replace(expected: bytes | None, contents: bytes | None) -> None:
    if expected == contents:
        return
    if (APPEARANCES.read_bytes() if APPEARANCES.exists() else None) != expected:
        raise ValueError("A concurrent edit changed Lotus appearances. The newer file was kept.")
    if contents is None:
        APPEARANCES.unlink()
    else:
        _write(APPEARANCES, contents, expected)


def apply_session(args: argparse.Namespace, output_path: Path | None = None) -> int:
    """Validate the entire prospective outfit set, then atomically replace one file."""
    try:
        edits: dict[str, dict | None]
        if args.mode == "reset":
            edits = dict.fromkeys(_targets(args.uids, args.mode))
        elif args.mode == "courier" and args.item_def is not None:
            edits = {"E": {"kind": "courier", "item_def": args.item_def}}
        elif output_path is not None:
            edits = _session_edits(output_path, args.mode, args.uids)
        else:
            raise ValueError("Missing or invalid Lotus session.")
        if not edits:
            print("[lotus] No appearances selected.")
            return 0

        with AddonLock(ADDON.name):
            if UNITS.resolve() != UNITS or APPEARANCES.is_symlink():
                raise ValueError("Lotus appearance data must stay inside the addon.")
            original = APPEARANCES.read_bytes() if APPEARANCES.exists() else None
            proposed = _object(original, APPEARANCES.name) if original is not None else {}
            if "CM021" in edits:
                proposed.pop("P", None)
            for uid, appearance in edits.items():
                if appearance is None:
                    proposed.pop(uid, None)
                else:
                    proposed[uid] = appearance
            resolved = resolve_appearances(ADDON, proposed, game_dir=args.game_dir)
            payload = _encode(proposed) if proposed else None
            _replace(original, payload)
            if not args.no_build:
                try:
                    build_custom_addon(ADDON.name, compile_maps=False)
                except BaseException:
                    _replace(payload, original)
                    print("[lotus] Build failed or interrupted. Appearance data restored.", file=sys.stderr)
                    raise
        roster = _object((UNITS / "roster.json").read_bytes(), "roster.json")
        commanders = commander_heroes(ADDON)
        for uid, appearance in edits.items():
            suffix = " (stock)" if appearance is None else ""
            if appearance is not None:
                name = resolved[uid]["name"]
            elif uid in commanders:
                name = commanders[uid].removeprefix("npc_dota_hero_").replace("_", " ").title()
            else:
                name = roster[uid]["name"]
            print(f"[lotus] #{uid} {name}{suffix}")
        if args.no_build:
            print("[lotus] Saved. Run ./arcade build lotus_ascent --skip-maps to apply.")
        return 0
    except (OSError, EOFError, SkinchangerError, ValueError, TypeError, KeyError, RuntimeError, AttributeError, OverflowError) as exc:
        print(f"[lotus] {exc}", file=sys.stderr)
        return 1
