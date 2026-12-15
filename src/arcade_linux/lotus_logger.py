"""Import Hero Demo appearances into Lotus without mutating a combat roster."""
from __future__ import annotations

import argparse
from pathlib import Path
import sys

from .local_bridge import AddonLock
from .lotus_appearance import resolve_appearances
from .relic_logger import _encode, _object, _write
from .skinchanger import NormalizedLoadout, SkinchangerError, load_demo_loadouts, parse_pair_tokens
from .workshop import ADDONS_ROOT, build_custom_addon

ADDON = ADDONS_ROOT / "lotus_ascent"
UNITS = ADDON / "data" / "units"
APPEARANCES = UNITS / "appearances.json"


def _targets(raw: list[str], mode: str) -> list[str]:
    ids = []
    for token in parse_pair_tokens(raw):
        uid = token.upper().removeprefix("#")
        if mode == "pair" and uid in ("-", "SKIP"):
            ids.append("-")
            continue
        if uid not in {"P", "C", "H", "B", "E"}:
            raise ValueError(f"Unknown Lotus UID {token!r}. Choose P, C, H, B or E.")
        if uid == "E" and mode == "pair":
            raise ValueError("Use -m courier --uids E --item-def NUMBER for the courier.")
        if uid in ids:
            raise ValueError(f"Repeated Lotus UID #{uid}.")
        ids.append(uid)
    if not ids:
        raise ValueError("Supply at least one target UID.")
    return ids


def validate_options(args: argparse.Namespace, parser: argparse.ArgumentParser) -> None:
    """Reject ambiguous targets before launching or replacing a session."""
    if args.units_dir is not None:
        parser.error("--units-dir is a Tavern option. Lotus always edits its own appearance file.")
    if args.mode in ("courier", "reset"):
        if not args.uids:
            parser.error(f"{args.mode} requires --uids.")
        if args.output or args.automaton or args.export_automatons or args.append or args.include_stock:
            parser.error(f"{args.mode} works directly on Lotus. Omit the Hero Demo capture options.")
    if args.mode == "courier":
        if args.item_def is None or args.item_def <= 0:
            parser.error("Courier mode requires a positive --item-def.")
    elif args.item_def is not None:
        parser.error("--item-def requires -m courier.")
    if args.uids:
        if args.mode == "auto":
            parser.error("Use -m pair for explicit --uids.")
        try:
            ids = _targets(args.uids, args.mode)
        except ValueError as exc:
            parser.error(str(exc))
        if args.mode == "courier" and ids != ["E"]:
            parser.error("Courier mode requires --uids E.")
    if args.output and (not args.apply_only or args.export_automatons):
        if args.output.expanduser().resolve().is_relative_to(ADDONS_ROOT):
            parser.error("Choose a capture path outside addons/, such as save_data/lotus.jsonl.")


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


def _heroes(path: Path, mode: str, tokens: list[str] | None) -> dict[str, dict]:
    rows = load_demo_loadouts(path.expanduser().resolve())
    roster = _object((UNITS / "roster.json").read_bytes(), "roster.json")
    if mode == "auto":
        # Never route a second copy into an unrelated creep or boss.
        ids = []
        for row in rows:
            uid = next((u for u in ("P", "H") if roster[u]["hero"] == row.hero_npc and u not in ids), None)
            if uid is None:
                raise ValueError(f"No unused Lotus match for row {row.index} ({row.hero_npc}). Use -m pair.")
            ids.append(uid)
    else:
        if tokens is None:
            if not sys.stdin.isatty():
                raise ValueError("Lotus pair mode needs --uids or an interactive terminal.")
            for row in rows:
                print(f"{row.index}. {row.hero_en} — {row.skin_name_en}")
            print("  ".join(f"#{uid} {roster[uid]['name']}" for uid in ("P", "C", "H", "B")))
            answer = input("Enter one UID per row, '-' to skip or 'q' to cancel > ")
            if answer.strip().lower() in ("q", "quit", "exit"):
                return {}
            tokens = [answer]
        ids = _targets(tokens, mode)
        if len(ids) != len(rows):
            raise ValueError(f"Expected {len(rows)} UIDs, received {len(ids)}. Use '-' to skip a row.")
    edits = {}
    for uid, row in zip(ids, rows, strict=True):
        if uid == "-":
            continue
        if uid == "P" and row.hero_npc != roster["P"]["hero"]:
            raise ValueError(f"Row {row.index} cannot replace the traveler. #P requires Juggernaut.")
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
        elif args.mode == "courier":
            edits = {"E": {"kind": "courier", "item_def": args.item_def}}
        elif output_path is not None and args.mode in ("auto", "pair"):
            edits = _heroes(output_path, args.mode, args.uids)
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
        for uid, appearance in edits.items():
            suffix = " (stock)" if appearance is None else ""
            name = roster[uid]["name"] if appearance is None else resolved[uid]["name"]
            print(f"[lotus] #{uid} {name}{suffix}")
        if args.no_build:
            print("[lotus] Saved. Run ./arcade build lotus_ascent --skip-maps to apply.")
        return 0
    except (OSError, EOFError, SkinchangerError, ValueError, TypeError, KeyError, RuntimeError, AttributeError, OverflowError) as exc:
        print(f"[lotus] {exc}", file=sys.stderr)
        return 1
