#!/usr/bin/env python3
"""Shared deterministic TypeScript/KV formatting, source loading and file helpers."""
from __future__ import annotations

from collections.abc import Iterable, Mapping
from functools import cache
import json
from decimal import Decimal
import math
from pathlib import Path
import re
from typing import Any, NamedTuple

PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
_TS_IDENT_RE = re.compile(r"[A-Za-z_$][A-Za-z0-9_$]*")
_PCT_VAR_RE = re.compile(r"%([a-zA-Z_][a-zA-Z0-9_]*)%")
_CPP_MOD_PROP_RE = re.compile(r"%[+-]?[df]MODIFIER_PROPERTY_[A-Z0-9_]+%")

__all__ = [
    "PNG_MAGIC",
    "kv_num",
    "kv_pairs",
    "load_forge_catalog",
    "load_json_object",
    "load_jsonl",
    "load_legacy_keystones",
    "png_size",
    "resolve_pct_vars",
    "source_float",
    "ts_ident_or_str",
    "ts_literal",
    "ts_module",
    "ts_num",
    "ts_str",
    "write_text_if_changed",
]

class ForgeCatalog(NamedTuple):
    stats: dict[str, dict[str, Any]]
    legendaries: dict[str, dict[str, Any]]


@cache
def load_forge_catalog(path: Path) -> ForgeCatalog:
    """Keep the Forge UI, saved indices and modifiers in the same order."""
    groups: dict[str, dict[str, dict[str, Any]]] = {
        "stat_affix": {}, "legendary_effect": {},
    }
    for row in load_jsonl(path):
        kind, key = row.get("record_type"), row.get("id")
        if kind == "keystone":
            raise ValueError(f"{path}: keystone rows moved to data/items/boss_relics.json")
        if kind not in groups:
            raise ValueError(f"{path}: unknown record_type {kind!r}. Global settings belong in body_forge.toml")
        if not isinstance(key, str) or not key.strip() or key in groups[kind]:
            raise ValueError(f"{path}: missing or duplicate {kind} ID {key!r}")
        groups[kind][key] = row
    for kind, rows in groups.items():
        indices = [row.get("ord") for row in rows.values()]
        if not rows or any(type(i) is not int or i < 0 for i in indices) or len(set(indices)) != len(indices):
            raise ValueError(f"{path}: {kind} requires distinct nonnegative ord values")
        groups[kind] = dict(sorted(rows.items(), key=lambda entry: entry[1]["ord"]))
    return ForgeCatalog(groups["stat_affix"], groups["legendary_effect"])


@cache
def load_legacy_keystones(boss_relics_path: Path) -> dict[str, dict[str, Any]]:
    """Load the 10 bookmark-backed legacy keystones (`bitIndex` 0..9) from `data/items/boss_relics.json`."""
    config = load_json_object(boss_relics_path)
    relics = config.get("relics")
    if not isinstance(relics, list) or not relics:
        raise ValueError(f"{boss_relics_path}: expected nonempty relics array")
    rows: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    seen_bits: set[int] = set()
    for row in relics:
        if not isinstance(row, dict) or "bitIndex" not in row or row["bitIndex"] is None:
            continue
        key = row.get("id")
        bit = row.get("bitIndex")
        relic_name = row.get("name")
        icon_key = row.get("iconKey")
        params = row.get("values")
        if not isinstance(key, str) or not key.strip() or key in seen_ids:
            raise ValueError(f"{boss_relics_path}: missing or duplicate legacy keystone ID {key!r}")
        if type(bit) is not int or bit < 0 or bit in seen_bits:
            raise ValueError(f"{boss_relics_path}: legacy keystone {key} requires distinct nonnegative integer bitIndex")
        if not isinstance(relic_name, str) or not relic_name.strip():
            raise ValueError(f"{boss_relics_path}: legacy keystone {key} requires name")
        if not isinstance(icon_key, str) or not icon_key.strip():
            raise ValueError(f"{boss_relics_path}: legacy keystone {key} requires iconKey")
        if not isinstance(params, dict) or not params:
            raise ValueError(f"{boss_relics_path}: legacy keystone {key} requires values")
        seen_ids.add(key)
        seen_bits.add(bit)
        rows.append({
            "id": key,
            "bitIndex": bit,
            "zhName": relic_name,
            "iconKey": icon_key,
            "params": dict(params),
        })
    if seen_bits != set(range(10)):
        raise ValueError(f"{boss_relics_path}: legacy keystones require exact bitIndex set 0..9, got {sorted(seen_bits)}")
    rows.sort(key=lambda entry: entry["bitIndex"])
    return {entry["id"]: entry for entry in rows}


def write_text_if_changed(path: Path, content: str) -> bool:
    """Write UTF-8 text to `path` only when bytes actually changed (`home_sanctuary_vmap` left untouched)."""
    data = content.encode("utf-8")
    if path.is_file() and path.read_bytes() == data:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return True


def ts_str(val: Any) -> str:
    """Emit a deterministic UTF-8 JSON string literal for TypeScript codegen."""
    return json.dumps(str(val), ensure_ascii=False)


def ts_num(val: int | float | bool) -> str:
    """Emit a finite round-trip literal without a fixed decimal-place policy."""
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, int):
        if abs(val) > 2**53 - 1 and float(val) != val:
            raise ValueError(f"Integer {val} cannot round-trip in TypeScript")
        return str(val)
    fv = float(val)
    if not math.isfinite(fv):
        raise ValueError(f"Nonfinite TypeScript literal {val!r}")
    if fv == 0.0:
        return "0"
    return str(int(fv)) if fv.is_integer() else repr(fv)


def ts_ident_or_str(key: str) -> str:
    return key if _TS_IDENT_RE.fullmatch(key) else ts_str(key)


def ts_literal(
    val: Any,
    *,
    quote_keys: bool = False,
    multiline: bool = False,
    indent: str = "    ",
    _depth: int = 0,
) -> str:
    """Format a Python scalar/list/tuple/dict as a deterministic TypeScript literal."""
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, (int, float)):
        return ts_num(val)
    if isinstance(val, str):
        return ts_str(val)
    if isinstance(val, (list, tuple)):
        if not val:
            return "[]"
        if multiline:
            pad = indent * (_depth + 1)
            end_pad = indent * _depth
            items = [f"{pad}{ts_literal(v, quote_keys=quote_keys, multiline=True, indent=indent, _depth=_depth + 1)}," for v in val]
            return "[\n" + "\n".join(items) + f"\n{end_pad}]"
        return "[" + ", ".join(ts_literal(v, quote_keys=quote_keys) for v in val) + "]"
    if isinstance(val, dict):
        if not val:
            return "{}"
        fmt_k = ts_str if quote_keys else ts_ident_or_str
        if multiline:
            pad = indent * (_depth + 1)
            end_pad = indent * _depth
            items = [
                f"{pad}{fmt_k(str(k))}: {ts_literal(v, quote_keys=quote_keys, multiline=True, indent=indent, _depth=_depth + 1)},"
                for k, v in val.items()
            ]
            return "{\n" + "\n".join(items) + f"\n{end_pad}}}"
        parts = [f"{fmt_k(str(k))}: {ts_literal(v, quote_keys=quote_keys)}" for k, v in val.items()]
        return "{ " + ", ".join(parts) + " }"
    raise TypeError(f"Unsupported TS literal value: {val!r}")


def ts_module(header: str, body: Iterable[str]) -> str:
    """Combine a verbatim module banner/header with body lines and a trailing newline."""
    hdr = header.rstrip("\n")
    body_txt = "\n".join(body)
    if hdr and body_txt:
        return f"{hdr}\n{body_txt}\n"
    return f"{hdr or body_txt}\n"


def kv_num(val: Any) -> str:
    """Format a scalar number/string for Valve KeyValues1 blocks."""
    if isinstance(val, bool):
        return "1" if val else "0"
    if isinstance(val, int):
        return str(val)
    if isinstance(val, float):
        if val != 0 and not 1.401298464324817e-45 <= abs(val) <= 3.4028234663852886e38:
            raise ValueError(f"{val!r} exceeds the finite nonzero range of a KV float")
        return format(Decimal(ts_num(val)), "f")
    return str(val)


def resolve_pct_vars(
    template: str,
    params: Mapping[str, Any],
    *,
    ctx_label: str = "",
    keep_kv_double_pct: bool = False,
) -> str:
    """Resolve `%var_name%` placeholders against `params` (failing fast on unknown keys)."""
    if not template:
        return ""
    mod_stash: list[str] = []

    def mask_cpp_mod(m: re.Match[str]) -> str:
        idx = len(mod_stash)
        mod_stash.append(m.group(0))
        return f"\x01{idx}\x02"

    masked = _CPP_MOD_PROP_RE.sub(mask_cpp_mod, str(template))

    def sub_var(m: re.Match[str]) -> str:
        k = m.group(1)
        if k not in params:
            prefix = f"[{ctx_label}] " if ctx_label else ""
            raise ValueError(f"{prefix}Unresolved %{k}% in {template!r} (available: {sorted(params)})")
        raw_v = params[k]
        prev_ch = masked[m.start() - 1] if m.start() > 0 else ""
        if prev_ch in ("-", "+"):
            try:
                fv = float(str(raw_v).split()[0])
                if fv < 0:
                    raw_v = -int(fv) if fv.is_integer() else -fv
            except ValueError:
                pass
        if isinstance(raw_v, str):
            parts = raw_v.split()
            if len(parts) == 1:
                try:
                    fv = float(parts[0])
                    return kv_num(fv)
                except ValueError:
                    pass
        return kv_num(raw_v)

    resolved = _PCT_VAR_RE.sub(sub_var, masked)
    if keep_kv_double_pct:
        resolved = re.sub(r"(?<!%)%(?!%)", "%%", resolved)
    else:
        resolved = resolved.replace("%%", "%")
    if mod_stash:
        resolved = re.sub(r"\x01(\d+)\x02", lambda m: mod_stash[int(m.group(1))], resolved)
    return resolved


def kv_pairs(pairs: Iterable[tuple[str, Any]], *, indent: int = 1, sep: str = "\t\t") -> list[str]:
    """Emit flat KeyValues1 `\"key\"\\t\\t\"val\"` lines at `indent` tab depth."""
    pad = "\t" * indent
    return [f'{pad}"{k}"{sep}"{v}"' for k, v in pairs]


def png_size(data: bytes) -> tuple[int, int]:
    """Read `(width, height)` from a PNG IHDR header (raises `ValueError` if corrupt)."""
    if len(data) < 24 or data[:8] != PNG_MAGIC or data[12:16] != b"IHDR":
        raise ValueError("Invalid PNG header")
    w = int.from_bytes(data[16:20], "big")
    h = int.from_bytes(data[20:24], "big")
    if w <= 0 or h <= 0:
        raise ValueError(f"Invalid PNG dimensions: {w}x{h}")
    return w, h


def _unique_pairs(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON key {key!r}")
        result[key] = value
    return result


def _invalid_constant(token: str) -> None:
    raise ValueError(f"invalid JSON number {token}")


def source_float(token: str) -> float:
    """Refuse an input that already loses significant digits in the reader."""
    value = float(token)
    if not math.isfinite(value) or Decimal(str(value)) != Decimal(token.replace("_", "")):
        raise ValueError(f"{token!r} cannot be preserved as a finite gameplay number")
    return value


def _parse_object(text: str, source: str) -> dict[str, Any]:
    try:
        obj = json.loads(text, object_pairs_hook=_unique_pairs, parse_constant=_invalid_constant, parse_float=source_float)
    except ValueError as exc:
        raise ValueError(f"{source}: {exc}") from exc
    if not isinstance(obj, dict):
        raise ValueError(f"{source}: expected a JSON object")
    return obj


def load_json_object(path: Path) -> dict[str, Any]:
    """Load an authored object, rejecting silent overwrites even inside nested records."""
    return _parse_object(path.read_text(encoding="utf-8"), str(path))


def load_jsonl(path: Path) -> list[dict[str, Any]]:
    """Deterministically parse a canonical `.jsonl` dataset into a list of dicts."""
    if not path.is_file():
        raise FileNotFoundError(f"Missing required .jsonl dataset: {path}")
    rows: list[dict[str, Any]] = []
    for lineno, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        line = raw.strip()
        if not line:
            continue
        rows.append(_parse_object(line, f"{path}:{lineno}"))
    return rows
