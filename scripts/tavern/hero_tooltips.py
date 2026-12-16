"""Compile English spell highlights and data-driven passive and cast effects."""

from __future__ import annotations

import math
import re
import tomllib
from typing import Any

from codegen_common import source_float, ts_num, ts_str

from .context import CodegenContext
from .numeric_rules import exact, number

_PASSIVES = ("attack", "speed", "move", "armor", "regen", "evade", "status", "area")
_CASTS = ("barrier", "heal", "pulse")

# Dota's native tooltip accepts inline font colors. Keep markup out of Lua
# descriptions and compact summaries, which also serve as plain-text labels.
_COLORS = {"trigger": "#FFD479", "effect": "#77E9C0", "limit": "#FF9D8F"}
_EMPHASIS = re.compile(r"\[(trigger|effect|limit)\]([^\[\]]+)\[/\]")


def spell_emphasis(text: str, *, colored: bool) -> str:
    def format_span(match: re.Match[str]) -> str:
        role, phrase = match.groups()
        if not phrase.strip() or phrase != phrase.strip():
            raise ValueError(f"Spell emphasis needs a phrase without leading or trailing spaces in {text!r}")
        return f"<font color='{_COLORS[role]}'>{phrase}</font>" if colored else phrase

    rendered = _EMPHASIS.sub(format_span, text)
    if "[" in rendered or "]" in rendered:
        raise ValueError(f"Unmatched or unknown spell emphasis in {text!r}")
    return rendered


def _quantity(value: Any, source: str, *, allow_zero: bool = False) -> None:
    if type(value) not in (int, float) or not math.isfinite(value) or value < 0 or (not allow_zero and value == 0):
        bounds = "non-negative" if allow_zero else "positive"
        raise ValueError(f"{source} must be a finite {bounds} number")


def load_hero_effects(ctx: CodegenContext, disabled: dict[str, tuple[str, ...]]) -> None:
    path = ctx.data_dir / "balance" / "hero_ability_effects.toml"
    with path.open("rb") as stream:
        cfg = tomllib.load(stream, parse_float=source_float)
    if set(cfg) != {"rank_bonus_pct", "barrier_seconds", "pulse_radius", "passives", "casts"}:
        raise ValueError(f"{path} requires rank_bonus_pct, barrier_seconds, pulse_radius, passives and casts")
    for key in ("rank_bonus_pct", "barrier_seconds", "pulse_radius"):
        _quantity(cfg[key], f"{path}.{key}", allow_zero=key == "rank_bonus_pct")
    swapped = {row["target_ability"] for row in ctx.overhaul_rows if row["runtime_ability"] != row["target_ability"]}
    effects: set[str] = set()
    for group, keys in (("passives", set(_PASSIVES)), ("casts", set(_CASTS))):
        if not isinstance(cfg[group], dict):
            raise ValueError(f"{path}.{group} must be a table")
        for name, effect in cfg[group].items():
            if name not in disabled or name in swapped or name in effects:
                raise ValueError(f"{path}.{group}.{name} requires one stat-suppressed native ability")
            if not isinstance(effect, dict) or not effect or not set(effect) <= keys or (group == "casts" and len(effect) != 1):
                raise ValueError(f"{path}.{group}.{name} has invalid effect fields, expected {sorted(keys)}")
            for key, amount in effect.items():
                _quantity(amount, f"{path}.{group}.{name}.{key}")
            effects.add(name)
    ctx.hero_ability_effects = cfg


def effect_catalog_ts(ctx: CodegenContext) -> list[str]:
    cfg = ctx.hero_ability_effects
    fields = (*_PASSIVES, *_CASTS)
    lines = [
        "export interface HeroAbilityEffect {",
        *(f"    {field}?: number;" for field in fields),
        "}",
        f"export const HERO_ABILITY_RANK_BONUS = {ts_num(number(exact(cfg['rank_bonus_pct']) / 100))};",
        f"export const HERO_BARRIER_SECONDS = {ts_num(cfg['barrier_seconds'])};",
        f"export const HERO_PULSE_RADIUS = {ts_num(cfg['pulse_radius'])};",
        "export const HERO_ABILITY_EFFECTS: Record<string, HeroAbilityEffect | undefined> = {",
    ]
    for group in ("passives", "casts"):
        for name, effect in cfg[group].items():
            values = ", ".join(f"{key}: {ts_num(val)}" for key, val in effect.items())
            lines.append(f"    {ts_str(name)}: {{ {values} }},")
    return [*lines, "};", ""]
