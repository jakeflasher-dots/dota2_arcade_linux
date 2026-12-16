"""Shared KeyValues1 HUD typography font-size parser."""
from __future__ import annotations

from pathlib import Path
import re

KV_TOKEN_RE = re.compile(r'/\*[\s\S]*?\*/|//[^\r\n]*|"(?:\\.|[^"\\])*"|\{|\}|[^\s"{}]+')


def _unquote(tok: str) -> str:
    if len(tok) >= 2 and tok[0] == '"' and tok[-1] == '"':
        return tok[1:-1]
    return tok


def parse_hud_fontsizes_kv(path: Path) -> list[tuple[str, list[tuple[str, int]]]]:
    """Parse a 2-level HUD font-size KeyValues1 file preserving section & key order."""
    raw_text = path.read_text(encoding="utf-8")
    tokens = [
        t
        for t in KV_TOKEN_RE.findall(raw_text)
        if not t.startswith("//") and not t.startswith("/*")
    ]
    if len(tokens) < 3 or tokens[0] in ("{", "}") or tokens[1] != "{":
        raise ValueError(f"{path}: expected root block '<name> {{ ... }}'")
    idx = 2
    sections: list[tuple[str, list[tuple[str, int]]]] = []
    seen_keys: set[str] = set()

    while idx < len(tokens) and tokens[idx] != "}":
        sec_name = _unquote(tokens[idx])
        if sec_name in ("{", "}") or idx + 1 >= len(tokens) or tokens[idx + 1] != "{":
            raise ValueError(f"{path}: expected section '{sec_name}' followed by '{{'")
        idx += 2
        entries: list[tuple[str, int]] = []
        while idx < len(tokens) and tokens[idx] != "}":
            if idx + 1 >= len(tokens) or tokens[idx] in ("{", "}") or tokens[idx + 1] in ("{", "}"):
                raise ValueError(f"{path}: malformed key/value pair in section {sec_name!r}")
            key = _unquote(tokens[idx])
            raw_px = _unquote(tokens[idx + 1])
            try:
                px = int(raw_px, 10)
            except ValueError as exc:
                raise ValueError(f"{path}: section {sec_name!r} key {key!r} has non-integer px {raw_px!r}") from exc
            if px <= 0:
                raise ValueError(f"{path}: section {sec_name!r} key {key!r} must have px > 0, got {px}")
            if key in seen_keys:
                raise ValueError(f"{path}: duplicate font-size key {key!r}")
            seen_keys.add(key)
            idx += 2
            entries.append((key, px))
        if idx >= len(tokens) or tokens[idx] != "}":
            raise ValueError(f"{path}: unclosed section {sec_name!r}")
        idx += 1
        sections.append((sec_name, entries))

    if idx >= len(tokens) or tokens[idx] != "}":
        raise ValueError(f"{path}: missing closing '}}' for root block")
    if idx + 1 != len(tokens):
        raise ValueError(f"{path}: unexpected trailing tokens after root block: {tokens[idx + 1]!r}")
    if not sections or not seen_keys:
        raise ValueError(f"{path}: no font-size tokens found")

    return sections
