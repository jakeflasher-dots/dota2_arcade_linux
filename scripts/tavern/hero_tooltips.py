"""Hero tooltip text shared by the draft, birth catalog and native HUD.

The fixed bonuses come from the same input as the Lua modifier. Never pass
those numbers through a disabled retail special or an item stat conversion.
"""

from __future__ import annotations

import math
import re
import tomllib
from typing import Any

from codegen_common import source_float, ts_num, ts_str

from .context import CodegenContext, extract_kv_nums
from .numeric_scale import combat, decimal_text, exact, number, quantize_fraction

_PASSIVES = {
    "attack": ("攻击力", "attack damage"),
    "speed": ("攻速", "attack speed"),
    "move": ("移速", "movement speed"),
    "armor": ("护甲", "armor"),
    "regen": ("生命恢复", "health regeneration"),
    "evade": ("闪避", "evasion"),
    "status": ("状态抗性", "status resistance"),
    "area": ("作用范围", "area of effect"),
}
_CASTS = ("barrier", "heal", "pulse")
_VALUE = re.compile(r"%([a-zA-Z_][a-zA-Z0-9_]*)%")
_IDENTIFIER = re.compile(r"[a-z][a-z0-9_]*")


def _quantity(value: Any, source: str, *, allow_zero: bool = False) -> None:
    if type(value) not in (int, float) or not math.isfinite(value) or value < 0 or (not allow_zero and value == 0):
        bounds = "non-negative" if allow_zero else "positive"
        raise ValueError(f"{source} must be a finite {bounds} number")


def load_hero_text(ctx: CodegenContext, disabled: dict[str, tuple[str, ...]]) -> None:
    path = ctx.data_dir / "balance" / "hero_ability_effects.toml"
    with path.open("rb") as stream:
        cfg = tomllib.load(stream, parse_float=source_float)
    if set(cfg) != {"rank_bonus_pct", "barrier_seconds", "pulse_radius", "passives", "casts"}:
        raise ValueError(f"{path} requires rank_bonus_pct, barrier_seconds, pulse_radius, passives and casts")
    for key in ("rank_bonus_pct", "barrier_seconds", "pulse_radius"):
        _quantity(cfg[key], f"{path}.{key}", allow_zero=key == "rank_bonus_pct")
    swapped = {row["target_ability"] for row in ctx.overhaul_rows if row["runtime_ability"] != row["target_ability"]}
    overhaul_targets = {row["target_ability"] for row in ctx.overhaul_rows}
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
    for group in ("passives", "casts"):
        for effect in cfg[group].values():
            for key in ("attack", "regen", "heal", "barrier", "pulse"):
                if key in effect:
                    effect[key] = combat(effect[key])
    ctx.hero_ability_effects = cfg

    path = ctx.data_dir / "ui" / "hero_ability_text.toml"
    with path.open("rb") as stream:
        text = tomllib.load(stream, parse_float=source_float)
    if set(text) != {"base", "shard", "scepter", "hide", "modifier"}:
        raise ValueError(f"{path} requires base, shard, scepter, hide and modifier tables")
    for section, entries in text.items():
        if not isinstance(entries, dict):
            raise ValueError(f"{path}.{section} must be a table")
        for name, content in entries.items():
            if section == "modifier":
                if not name.startswith("modifier_") or not _IDENTIFIER.fullmatch(name) or content not in disabled:
                    raise ValueError(f"{path}.{section}.{name} must refer to a stat-suppressed ability")
                continue
            if section == "hide":
                if name not in disabled and name not in overhaul_targets:
                    raise ValueError(f"{path}.{section}.{name} must refer to a stat-suppressed or overhauled ability")
            elif name not in disabled:
                raise ValueError(f"{path}.{section}.{name} is not a stat-suppressed ability")
            if not isinstance(content, list) or not content or not all(isinstance(s, str) and s.strip() for s in content):
                raise ValueError(f"{path}.{section}.{name} requires non-empty strings")
            if section == "hide":
                if not all(_IDENTIFIER.fullmatch(key) for key in content):
                    raise ValueError(f"{path}.{section}.{name} requires lowercase tooltip suffixes")
            elif len(content) != 2:
                raise ValueError(f"{path}.{section}.{name} requires Chinese and English text")
    uncovered = disabled.keys() - effects - text["base"].keys() - overhaul_targets
    if uncovered:
        raise ValueError(f"{path} missing descriptions for suppressed abilities {sorted(uncovered)}")
    ctx.hero_ability_text = text
    early_ults = {row["target_ability"] for row in ctx.overhaul_rows if row["unlock_level"] == 1}
    for spec in ctx.omg_abilities_data["specs"]:
        name = spec["abilityName"]
        if "{effect}" in spec["desc"]:
            if name not in effects:
                raise ValueError(f"{name} has no scripted effect for its {{effect}} card text")
            ranks = 4 if name in early_ults else spec["maxLevel"]
            spec["desc"] = spec["desc"].replace("{effect}", _effect(ctx, name, 0, ranks))
        elif name in effects:
            raise ValueError(f"Use {{effect}} in {name}'s card so the numbers follow hero_ability_effects.toml")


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


def _effect(ctx: CodegenContext, name: str, lang: int, levels: int | None = None) -> str:
    cfg = ctx.hero_ability_effects
    effect = cfg["passives"].get(name) or cfg["casts"].get(name)
    if not effect:
        return ""
    zh = lang == 0
    growth = exact(cfg["rank_bonus_pct"]) / 100
    if levels is None:
        levels = ctx.birth_ability_meta.get(name, {}).get("maxLevel")
    if levels is None:
        ranks = extract_kv_nums(ctx.all_ab_defs_for_compat.get(name, {}).get("MaxLevel", ""))
        if ranks:
            levels = int(ranks[0])

    def amount(key: str) -> str:
        base = effect[key]
        if not growth or levels == 1 or levels is None or levels > 6:
            return ts_num(base)
        return "/".join(decimal_text(quantize_fraction(exact(base) * (1 + growth * i))) for i in range(levels))

    if name in cfg["passives"]:
        parts = []
        for key in effect:
            unit = "%" if key in ("evade", "status") else (" 码" if zh and key == "area" else "")
            label = _PASSIVES[key][lang]
            value = f"+{amount(key)}{unit}"
            parts.append(f"{label} {value}" if zh else f"{value} {label}")
        result = "，".join(parts) + "。" if zh else ", ".join(parts) + "."
    else:
        target = name in {"invoker_alacrity", "legion_commander_press_the_attack", "ogre_magi_bloodlust"}
        unit = ("友方目标" if zh else "the allied target") if target else ("自身" if zh else "the caster")
        if "heal" in effect:
            n = amount("heal")
            result = f"施放时为{unit}恢复 {n} 点生命。" if zh else f"On cast, restores {n} health to {unit}."
        elif "barrier" in effect:
            n, seconds = amount("barrier"), ts_num(cfg["barrier_seconds"])
            result = (f"施放时为{unit}提供 {n} 点全伤害护盾，持续 {seconds} 秒。" if zh else
                      f"On cast, grants {unit} a {n} all-damage barrier for {seconds}s.")
        else:
            n, radius = amount("pulse"), ts_num(cfg["pulse_radius"])
            result = (f"施放时对{unit}周围 {radius} 码内的敌人造成 {n} 点物理伤害。" if zh else
                      f"On cast, deals {n} physical damage to enemies within {radius} of {unit}.")
    if growth and (levels is None or levels > 6):
        pct = ts_num(cfg["rank_bonus_pct"])
        result += f"每升 1 级，额外增加基础值的 {pct}%。" if zh else f" Each further rank adds {pct}% of the base amount."
    return result


def _has_nonzero_hero_levelup(raw: Any) -> bool:
    if not isinstance(raw, dict):
        return False
    hl = raw.get("hero_levelup")
    if hl is None:
        return False
    return any(n != 0 for n in extract_kv_nums(str(hl).replace("=", "")))


def _hero_levelup_range_text(raw: dict[str, Any], max_level: int) -> str:
    raw_val = raw.get("value")
    base_str = str("0" if raw_val is None else raw_val).strip().lstrip("=") or "0"
    hl_str = str(raw.get("hero_levelup", "0")).strip().lstrip("=") or "0"
    base = exact(base_str)
    step = exact(hl_str)
    iv_raw = raw.get("levelup_interval")
    iv_str = str(iv_raw).strip() if iv_raw is not None else ""
    interval = max(1, int(exact(iv_str))) if iv_str else 1
    steps = max(0, (max_level - 1) // interval)
    lv_max_raw = raw.get("levelup_max")
    lv_max_str = str(lv_max_raw).strip() if lv_max_raw is not None else ""
    if lv_max_str:
        lv_max = max(1, int(exact(lv_max_str)))
        steps = min(steps, max(0, (lv_max - 1) // interval))
    end = base + step * steps
    lo_s = ts_num(abs(number(base)))
    hi_s = ts_num(abs(number(end)))
    return lo_s if lo_s == hi_s else f"{lo_s}–{hi_s}"


def _render(ctx: CodegenContext, section: str, name: str, lang: int, *, for_ability_tooltip: bool = False) -> str:
    pair = ctx.hero_ability_text[section].get(name)
    if not pair:
        return ""
    values = ctx.all_ab_defs_for_compat.get(name, {}).get("AbilityValues", {})
    overrides = ctx.balance_sections["combat"]["bossAbilityValues"].get(name, {})
    max_level = int(ctx.balance_sections["bodyForge"]["maxCommanderLevel"])
    template = pair[lang]
    scaling_keys: set[str] = set()

    def repl(match: re.Match[str]) -> str:
        key = match.group(1)
        if key in overrides:
            data = overrides[key]
            return "/".join(map(ts_num, data)) if isinstance(data, list) else ts_num(data)
        raw = values.get(key)
        if section == "base" and _has_nonzero_hero_levelup(raw):
            if for_ability_tooltip:
                scaling_keys.add(key)
                return f"%{key}%"
            return _hero_levelup_range_text(raw, max_level)
        if isinstance(raw, dict):
            raw = raw.get(f"special_bonus_{section}", raw.get("value"))
        numbers = extract_kv_nums(str(raw).replace("=", ""))
        if not numbers:
            raise ValueError(f"hero_ability_text.toml.{section}.{name} cannot resolve %{key}%")
        return "/".join(ts_num(abs(n)) for n in numbers)

    rendered = _VALUE.sub(repl, template)
    if for_ability_tooltip:
        for key in sorted(scaling_keys):
            if f"%{key}%" not in rendered:
                raise ValueError(
                    f"hero_tooltips.py: statically baked hero_levelup key {name}.{key} in ability tooltip"
                )
        return rendered
    return rendered.replace("%%", "%")


def native_base(ctx: CodegenContext, name: str, lang: int, *, for_ability_tooltip: bool = False) -> str:
    separator = "" if lang == 0 else " "
    eff = _effect(ctx, name, lang)
    if for_ability_tooltip and eff:
        eff = eff.replace("%", "%%")
    return separator.join(filter(None, (eff, _render(ctx, "base", name, lang, for_ability_tooltip=for_ability_tooltip))))


def _canonical_hide_suffix(suffix: str) -> str:
    if suffix == "scepter_description":
        return "scepter_Description"
    if suffix == "shard_description":
        return "shard_description"
    m_note = re.fullmatch(r"note(\d+)", suffix)
    if m_note:
        return f"Note{m_note.group(1)}"
    return suffix


def native_aux_tokens(
    ctx: CodegenContext, disabled: dict[str, tuple[str, ...]], lang: int, retail: dict[str, str],
) -> list[tuple[str, str]]:
    """Suppress only obsolete native fields. Separate text keeps real upgrades discoverable."""
    out: list[tuple[str, str]] = []
    overhaul_upgrade_overrides: set[tuple[str, str]] = set()
    for oh_row in ctx.overhaul_rows:
        if str(oh_row.get("runtime_ability") or oh_row["target_ability"]) != str(oh_row["target_ability"]):
            continue
        tgt = str(oh_row["target_ability"])
        if oh_row.get("shard_zh") or oh_row.get("shard_en"):
            overhaul_upgrade_overrides.add((tgt, "shard_description"))
        if oh_row.get("scepter_zh") or oh_row.get("scepter_en"):
            overhaul_upgrade_overrides.add((tgt, "scepter_description"))
    explicit_hides = ctx.hero_ability_text["hide"]
    all_targets = sorted(set(disabled) | set(explicit_hides))
    for name in all_targets:
        stem = f"DOTA_Tooltip_ability_{name}_"
        hidden = set(disabled.get(name, ())) | set(explicit_hides.get(name, ()))
        for suffix in ("shard_description", "scepter_description"):
            if (name, suffix) in overhaul_upgrade_overrides:
                hidden.discard(suffix)
                continue
            if suffix in hidden:
                continue
            body = retail.get((stem + suffix).lower(), "")
            if hidden.intersection(_VALUE.findall(body)):
                hidden.add(suffix)
        for suffix in sorted(hidden):
            out.append((stem + _canonical_hide_suffix(suffix), ""))
        if name in disabled:
            for kind in ("shard", "scepter"):
                if (name, f"{kind}_description") in overhaul_upgrade_overrides:
                    continue
                upgrade = _render(ctx, kind, name, lang, for_ability_tooltip=True)
                if upgrade:
                    out.append((stem + kind + "_Description", upgrade))
    for key, value in retail.items():
        match = re.fullmatch(r"dota_tooltip_ability_(\w+)_note(\d+)", key)
        if match:
            ab_name = match[1]
            if ab_name in disabled or ab_name in explicit_hides:
                hidden_keys = set(disabled.get(ab_name, ())) | set(explicit_hides.get(ab_name, ()))
                if f"note{match[2]}" in hidden_keys or hidden_keys.intersection(_VALUE.findall(value)):
                    out.append((f"DOTA_Tooltip_ability_{ab_name}_Note{match[2]}", ""))
    for modifier, name in ctx.hero_ability_text["modifier"].items():
        out.append((f"DOTA_Tooltip_{modifier}_Description", native_base(ctx, name, lang).replace("%", "%%")))
    return out
