"""Compile signature Boss Relic passive equipment without admitting it to shop or enemy roll pools."""

from __future__ import annotations

import math
import re
from typing import Any

from codegen_common import (
    load_json_object, load_jsonl, resolve_pct_vars, ts_literal, write_text_if_changed,
)

from .context import CodegenContext
from .item_catalog import validate_potency_policy
from .item_units import normalize_policy, relic_unit, relic_value

_BOSS_MOD_RE = re.compile(r'@registerModifier\([^)]*"modifier_ot_boss_([a-z0-9_]+)"\)')


def _scan_boss_relic_signatures(ctx: CodegenContext) -> set[str]:
    """Scan both `items/ot_boss_relics.ts` and `items/ot_boss_relic_modifiers.ts` for registered boss relic modifiers."""
    items_dir = ctx.addon_dir / "src/vscripts/items"
    signatures: set[str] = set()
    for rel_name in ("ot_boss_relics.ts", "ot_boss_relic_modifiers.ts"):
        path = items_dir / rel_name
        if path.is_file():
            signatures.update(_BOSS_MOD_RE.findall(path.read_text(encoding="utf-8")))
    return signatures


def compile_boss_relics(ctx: CodegenContext) -> list[dict[str, Any]]:
    data = ctx.data_dir
    config = load_json_object(data / "items/boss_relics.json")
    default_value = config.get("combatValue")
    if type(default_value) is not int or default_value < 0:
        raise ValueError("boss_relics.json combatValue must be a nonnegative integer")
    unit_rows = load_jsonl(data / "units/units_bosses.jsonl")
    units = {u["uid"]: u for u in unit_rows}
    if len(units) != len(unit_rows):
        raise ValueError("Boss unit UIDs must be unique before assigning relics")
    limit_active = config["activeLimit"]
    if type(limit_active) is not int or not 0 <= limit_active <= 3:
        raise ValueError("boss_relics.json activeLimit must be an integer from 0 to 3")
    icon_dir = ctx.addon_dir / "content/panorama/images/custom_game/boss_relics"
    acts = {uid: u["pair_uid"] for uid, u in units.items() if u["combat_role"] == "TANK"}
    signatures = _scan_boss_relic_signatures(ctx)
    categories = ctx.balance_sections["combat"]["customItemPotencyConfig"]["categories"]
    profiles: list[dict[str, Any]] = []
    seen: set[str] = set()
    seen_icons: set[str] = set()
    legacy_ids: set[str] = set()
    legacy_bits: set[int] = set()
    leaders: set[str] = set()
    roster = []
    for row in config["relics"]:
        uid, key = row["bossUid"], row["id"]
        combat_value = row.get("combatValue", default_value)
        if type(combat_value) is not int or combat_value < 0:
            raise ValueError(f"{key}.combatValue must be a nonnegative integer")
        if uid in leaders or key in seen or not re.fullmatch(r"[a-z][a-z0-9_]*", key):
            raise ValueError(f"Duplicate boss or invalid relic identity {uid} / {key}")
        leaders.add(uid)
        seen.add(key)
        icon = row.get("icon")
        if not isinstance(icon, str) or not re.fullmatch(r"[a-z0-9_]+", icon) or icon in seen_icons:
            raise ValueError(f"Relic {key} requires a distinct icon slug matching ^[a-z0-9_]+$, got {icon!r}")
        icon_file = icon_dir / f"{icon}.png"
        if not icon_file.is_file() or icon_file.stat().st_size <= 0:
            raise ValueError(f"Relic {key}: missing or empty custom icon PNG {icon_file}")
        seen_icons.add(icon)
        is_legacy = "bitIndex" in row
        if is_legacy:
            bit_idx = row["bitIndex"]
            if type(bit_idx) is not int or not 0 <= bit_idx <= 9 or bit_idx in legacy_bits:
                raise ValueError(f"Relic {key}: bitIndex must be a distinct integer in 0..9, got {bit_idx!r}")
            if not isinstance(row.get("iconKey"), str) or not row["iconKey"].strip():
                raise ValueError(f"Relic {key}: legacy keystone requires nonempty iconKey")
            legacy_bits.add(bit_idx)
            legacy_ids.add(key)
        elif "iconKey" in row:
            raise ValueError(f"Relic {key}: iconKey belongs only on legacy keystones with bitIndex")
        boss = units.get(uid)
        if not boss or boss.get("combat_role") != "TANK":
            raise ValueError(f"Relic {key} must name a boss leader, got {uid!r}")
        twin = units.get(boss.get("pair_uid"))
        if (not twin or twin.get("combat_role") != "ASSASSIN"
                or boss["archetype_uid"] != uid or twin["archetype_uid"] != uid or twin["pair_uid"] != uid
                or acts.get(uid, twin["uid"]) != twin["uid"]):
            raise ValueError(f"Boss relic owner {uid} has an inconsistent assassin pair")
        values = row.get("values")
        title = row.get("nameZh")
        if not isinstance(values, dict) or not values:
            raise ValueError(f"Relic {key}: requires nonempty values table")
        if not isinstance(title, str) or not title.strip():
            raise ValueError(f"Relic {key}: requires nonempty nameZh")
        override = row.get("bossOverrides", {})
        fixed = set(row.get("fixed", []))
        scaled = row["potency"]
        if (set(values) != fixed | scaled.keys() or fixed.intersection(scaled)
                or override.keys() - values.keys()):
            raise ValueError(f"{key}: classify every base field exactly once and only override known values")
        for field, value in [*values.items(), *override.items()]:
            if type(value) not in (int, float) or not math.isfinite(value):
                raise ValueError(f"{key}.{field} requires a finite number")
            if field in {"hits", "charges", "maxRunes", "armorShredMaxStacks"} and (type(value) is not int or value < 1):
                raise ValueError(f"{key}.{field} must count whole positive stacks")
            if field in {"pulseIntervalSec", "delay", "cooldown"} and value <= 0:
                raise ValueError(f"{key}.{field} must be a positive interval")
        values = {k: relic_value(k, v) for k, v in values.items()}
        override = {k: relic_value(k, v) for k, v in override.items()}
        policies = {}
        for field, spec in scaled.items():
            spec = {"cat": spec} if isinstance(spec, str) else spec
            validate_potency_policy(f"{key}.{field}", spec, categories)
            policies[field] = normalize_policy(f"{key}.{field}", relic_unit(field), spec, categories)
        desc = resolve_pct_vars(row["descZh"], values, ctx_label=key)
        summary_vals = dict(values)
        if key == "triad_immunity" and "baseDrPct" in values and "cycleDrPct" in values:
            eff_dr = values["baseDrPct"] + (100.0 - values["baseDrPct"]) * values["cycleDrPct"] / 300.0
            summary_vals["effectiveDrPct"] = round(eff_dr, 1)
        summary = resolve_pct_vars(row["summaryZh"], summary_vals, ctx_label=f"{key}.summaryZh")
        name = f"item_ot_boss_{key}"
        if name in ctx.raw_pak_items_kv or any(
            r["itemName"] == name for r in (*ctx.historical_items_list, *ctx.shop_timewarped_list)
        ):
            raise ValueError(f"{name} must be exclusive to boss rewards")
        icon_texture = f"s2r://panorama/images/custom_game/boss_relics/{icon}_png.vtex"
        icon_stem = f"../custom_game/boss_relics/{icon}"
        roster.append(dict(
            relicUid=row["relicUid"], id=key, itemName=name, bossUid=uid, twinUid=twin["uid"], bossNameZh=boss["short_name_zh"],
            nameZh=title, texture=icon_texture, summaryZh=summary, descZh=desc,
            legacy=is_legacy, bossOverrides=override, combatValue=combat_value,
        ))
        profiles.append(dict(
            itemName=name, name=title, values=values, potencyKeys=policies, engine={}, purchaseGold=0,
            iconStem=icon_stem, bossRelic=True, tooltipDescZh=row["descZh"],
            info=roster[-1], fixed={k: "Safety cap" for k in fixed},
            customLua=dict(scriptFile="items/ot_boss_relics.lua", behavior="DOTA_ABILITY_BEHAVIOR_PASSIVE",
                           droppable=False),
        ))

    if legacy_bits != set(range(10)):
        raise ValueError(f"Boss relics must declare exact legacy bitIndex set 0..9, got {sorted(legacy_bits)}")
    if (leaders != acts.keys() or seen != legacy_ids | signatures
            or units.keys() != leaders | {r["twinUid"] for r in roster}):
        raise ValueError("Boss relics must cover each leader, twin, Forge-backed power and new intrinsic")
    lines = [
        "// Generated by scripts/gen_tavern_kv.py",
        "export interface BossRelic {",
        "    relicUid: string; id: string; itemName: string; bossUid: string; twinUid: string; bossNameZh: string;",
        "    nameZh: string; texture: string; summaryZh: string; descZh: string; legacy: boolean;",
        "    bossOverrides: Record<string, number>; combatValue: number;",
        "}",
        f"export const BOSS_RELIC_ACTIVE_LIMIT: number = {limit_active};",
        "export const BOSS_RELICS: BossRelic[] = [",
        *(f"    {ts_literal(row)}," for row in roster),
        "];",
    ]
    write_text_if_changed(ctx.addon_dir / "src/vscripts/shared/boss_relics_generated.ts", "\n".join(lines) + "\n")
    ctx.boss_relics = roster
    return profiles
