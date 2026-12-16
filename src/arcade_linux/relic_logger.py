"""Offline skinchanger relic mode. Change appearance records without touching unit or power data."""
from __future__ import annotations

import argparse
from contextlib import nullcontext
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile

from .skinchanger_capture import CACHE_DIR, REPO_ROOT, parse_kv1_localization_tokens, parse_kv1_nested
from .local_bridge import AddonLock
from .relic_appearances import courier_entries, courier_styles, courier_variant, resolve_appearances, resource_paths
from .steam_locator import locate_native_game_dir
from .vpk_reader import VpkArchive, open_vpk
from .workshop import build_custom_addon


def _object(raw: bytes | str, source: str) -> dict:
    def unique(pairs: list[tuple[str, object]]) -> dict:
        out = {}
        for key, value in pairs:
            if key in out:
                raise ValueError(f"duplicate JSON key {key!r}")
            out[key] = value
        return out

    def invalid(value: str) -> None:
        raise ValueError(f"invalid JSON number {value}")

    try:
        result = json.loads(raw, object_pairs_hook=unique, parse_constant=invalid)
    except ValueError as exc:
        raise ValueError(f"{source}: {exc}") from exc
    if not isinstance(result, dict):
        raise ValueError(f"{source}: expected an object")
    return result


def _write(path: Path, payload: bytes, expected: bytes | None = None) -> None:
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        temp = Path(tmp.name)
        try:
            tmp.write(payload)
            tmp.flush()
            if path.exists():
                temp.chmod(path.stat().st_mode)
            if expected is not None and path.read_bytes() != expected:
                raise ValueError(f"{path} changed since read. Reload before editing.")
            os.replace(temp, path)
        finally:
            temp.unlink(missing_ok=True)


def _encode(data: dict) -> bytes:
    return (json.dumps(data, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False) + "\n").encode()


def _index(pak: VpkArchive, path: Path) -> dict:
    # Separate from the hero wearable cache, which discards courier modifiers.
    st = path.stat()
    stamp = [2, str(path.resolve()), st.st_size, st.st_mtime_ns]
    cache = CACHE_DIR / "relic-couriers.json"
    try:
        index = json.loads(cache.read_bytes())
        if index["stamp"] == stamp and isinstance(index["couriers"], dict):
            return index["couriers"]
    except (OSError, ValueError, KeyError, TypeError):
        pass
    entries = parse_kv1_nested(pak.read("scripts/items/items_game.txt").decode("utf-8-sig"))["items_game"]["items"]
    couriers = courier_entries(entries)
    del entries
    for language in ("schinese", "english"):
        strings = parse_kv1_localization_tokens(
            pak.read(f"resource/localization/items_{language}.txt").decode("utf-8-sig", errors="replace")
        )
        for item in couriers.values():
            item[language] = strings.get(item.get("item_name", "").lstrip("#").lower(), "")
    _write(cache, _encode(dict(stamp=stamp, couriers=couriers)))
    return couriers


def _search(args: argparse.Namespace, couriers: dict, before: dict, pak: VpkArchive) -> None:
    assigned: dict[str, set[str]] = {}
    for uid, art in before.items():
        if "prop" in art:
            for path in resource_paths(art):
                assigned.setdefault(path, set()).add(uid)
    form, team = args.form or "ground", args.team or "radiant"
    for number in sorted(couriers, key=int):
        item = couriers[number]
        names = f"{number} {item['schinese']} {item['english'] or item['name']}"
        if args.search.casefold() not in names.casefold():
            continue
        try:
            styles = [args.style] if args.style is not None else [None, *courier_styles(item)]
        except ValueError as exc:
            print(names, exc)
            continue
        for style in styles:
            try:
                art = courier_variant(item, dict(courier=int(number), form=form, team=team, style=style))
            except (KeyError, ValueError):
                continue
            paths = resource_paths(art)
            used = set().union(*(assigned.get(p, set()) for p in paths))
            status = " ".join(sorted(used)) or "available"
            if any(path not in pak for path in paths):
                status = "missing resource"
            print(names, form, team, f"style={style if style is not None else 'default'}", status,
                  art["prop"]["model"], art["uri"])


def _commit(path: Path, initial: bytes, payload: bytes, changed: list[str], backup: Path,
            args: argparse.Namespace) -> None:
    # Hold the same reentrant lock through replacement, compilation and possible
    # rollback. Otherwise another build could consume a transaction that fails.
    with AddonLock("outworld_tavern") if not args.no_build else nullcontext():
        snapshot = _encode(dict(changed=changed, before=initial.decode(), after=hashlib.sha256(payload).hexdigest()))
        with tempfile.NamedTemporaryFile(prefix="relic-appearance-recovery-", suffix=".json",
                                         dir=CACHE_DIR, delete=False) as tmp:
            recovery = Path(tmp.name)
            tmp.write(snapshot)
        try:
            _write(path, payload, initial)
        except BaseException:
            recovery.unlink(missing_ok=True)
            raise
        try:
            if not args.no_build:
                build_custom_addon("outworld_tavern", compile_maps=False)
        except BaseException:
            print(f"Build interrupted or failed. Check generated outputs. Backup at {recovery}")
            _write(path, initial, payload)
            raise
        if path.read_bytes() != payload:
            raise ValueError(f"Appearance changed during build. Kept the competing edit. Backup at {recovery}")
        if args.undo:
            # One-step undo is consumed only after a successful restore.
            backup.unlink()
            recovery.unlink()
        else:
            os.replace(recovery, backup)


def _edit(args: argparse.Namespace) -> int:
    folder = REPO_ROOT / "addons/outworld_tavern/data/items"
    path = folder / "relic_appearances.json"
    initial = path.read_bytes()
    records = _object(initial, path.name)
    config = _object((folder / "boss_relics.json").read_bytes(), "boss_relics.json")
    labels = {row["relicUid"]: f"{row['bossUid']} {row['id']}" for row in config["relics"]}
    if args.show and args.show not in records:
        raise ValueError(f"Unknown relic {args.show}")
    pak_path = locate_native_game_dir(args.game_dir) / "dota/pak01_dir.vpk"
    pak = open_vpk(pak_path)
    couriers = _index(pak, pak_path)
    # A patch can retire the previously selected model. Permit repairing it
    # while requiring the entire prospective assignment to be valid.
    before = {}
    for uid, record in records.items():
        try:
            before[uid] = courier_variant(couriers[str(record["courier"])], record)
        except (KeyError, TypeError, ValueError) as exc:
            before[uid] = {"unresolved": str(exc)}
    if args.search is not None:
        _search(args, couriers, before, pak)
        return 0
    if args.list or args.show:
        for uid in ([args.show] if args.show else sorted(records)):
            art = before[uid]
            missing = [key for key in resource_paths(art) if key not in pak] if "prop" in art else []
            print(uid, labels.get(uid, "unknown"), records[uid], art, f"missing {missing}" if missing else "")
        return 0

    backup = CACHE_DIR / "relic-appearance-undo.json"
    if args.undo:
        undo = _object(backup.read_bytes(), backup.name)
        if args.undo not in undo["changed"] or undo["after"] != hashlib.sha256(initial).hexdigest():
            raise ValueError("Undo does not match the latest appearance transaction")
        payload = undo["before"].encode()
        updated = _object(payload, "undo")
    else:
        updated = records.copy()
        changes = ([_object(line, f"{args.batch}:{i}")
                    for i, line in enumerate(args.batch.read_text(encoding="utf-8").splitlines(), 1) if line.strip()]
                   if args.batch else [dict(relicUid=args.set, courier=args.courier, form=args.form or "ground",
                                            team=args.team or "radiant", style=args.style)])
        if not changes:
            raise ValueError("Batch must contain at least one relic appearance")
        touched = set()
        for change in changes:
            uid = change.pop("relicUid", None)
            if uid in touched or uid not in records:
                raise ValueError(f"Unknown or repeated relic {uid}")
            touched.add(uid)
            number = change.get("courier")
            if type(number) is not int or str(number) not in couriers:
                raise ValueError(f"{uid} has unknown courier {number}")
            new = courier_variant(couriers[str(number)], change)
            old_fit = records[uid].get("fit") if isinstance(records[uid], dict) else None
            if "fit" not in change and old_fit and new["prop"]["model"] == before[uid].get("prop", {}).get("model"):
                # The same pose keeps placement. Existing skin overrides may
                # otherwise hide the requested style or team material.
                fit = old_fit.copy()
                if any(change[key] != records[uid][key] for key in ("team", "style", "courier")):
                    fit.pop("skin", None)
                    fit.pop("materialGroup", None)
                if fit and change["form"] == records[uid]["form"]:
                    change["fit"] = fit
            updated[uid] = change
        payload = _encode(updated)
    after = resolve_appearances(config, updated, couriers, pak)
    changed = [uid for uid in records if updated[uid] != records[uid]]
    for uid in changed:
        print(uid, labels[uid], records[uid], before[uid], "->", updated[uid], after[uid], flush=True)
    if not changed or args.dry_run:
        return 0
    if not args.no_build and args.game_dir and locate_native_game_dir() / "dota/pak01_dir.vpk" != pak_path:
        raise ValueError("The build uses a different game directory. Use --no-build for an alternate installation.")
    _commit(path, initial, payload, changed, backup, args)
    return 0


def _uid(value: str) -> str:
    if not re.fullmatch(r"BR[0-9]{3}", value.upper()):
        raise argparse.ArgumentTypeError("Expected a relic UID such as BR005")
    return value.upper()


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="./arcade skinchanger -m relic", allow_abbrev=False)
    parser.add_argument("-m", "--mode", choices=["relic"], required=True)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--list", action="store_true")
    action.add_argument("--show", type=_uid)
    action.add_argument("--search")
    action.add_argument("--set", type=_uid)
    action.add_argument("--batch", type=Path, help="Apply a JSONL transaction of explicit relicUid and appearance fields")
    action.add_argument("--undo", type=_uid, help="Restore the entire latest transaction containing this UID")
    parser.add_argument("--courier", type=int)
    parser.add_argument("--style", type=int)
    parser.add_argument("--form", choices=["ground", "flying"])
    parser.add_argument("--team", choices=["radiant", "dire"])
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--no-build", action="store_true")
    parser.add_argument("--game-dir", type=Path)
    args = parser.parse_args(argv)
    if bool(args.set) != (args.courier is not None):
        parser.error("--courier and --set must be supplied together")
    if args.style is not None and args.style < 0:
        parser.error("--style must be a nonnegative integer")
    if not args.set and args.search is None and any(x is not None for x in (args.style, args.form, args.team)):
        parser.error("Variant options require --set or --search")
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    try:
        with (CACHE_DIR / "relic-appearance.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            return _edit(args)
    except (OSError, KeyError, ValueError, TypeError, RuntimeError, AttributeError) as exc:
        parser.error(str(exc))
