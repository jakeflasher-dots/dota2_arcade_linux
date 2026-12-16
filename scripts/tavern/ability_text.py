"""English Commander and equipment tooltips for the Lotus localization file."""

from __future__ import annotations

import json
import re
import tomllib

from arcade_linux.skinchanger_capture import parse_kv1_localization_tokens
from codegen_common import ts_num, write_text_if_changed

from .ability_extras import extra_values
from .context import ROSTER_SKIPPED_CONSTRUCT_ROLES, CodegenContext, extract_kv_nums
from .hero_tooltips import spell_emphasis
from .kv_abilities import CURATED_INNATE_KV_SPECS
from .numeric_rules import decimal_text, exact
from .overhauls import (
    INVOKER_AD_ABILITIES, INVOKER_AD_ULT_VAL_OVERRIDES, NATIVE_HERO_DISABLED_SPECIALS,
    _escape_literal_pct_for_dota_loc, _interpolate_known_vals, _strip_ad_omg_suffix,
)

_LABELS = {
    "attack": "attack damage", "speed": "attack speed", "move": "movement speed",
    "armor": "armor", "regen": "health regeneration", "evade": "evasion",
    "status": "status resistance", "area": "area of effect",
}


def _passive_or_cast(ctx: CodegenContext, name: str) -> str:
    """Describe the exact bonuses from the shared rank table."""
    cfg = ctx.hero_ability_effects
    effect = cfg["passives"].get(name) or cfg["casts"].get(name)
    if not effect:
        return ""
    ranks = ctx.birth_ability_meta.get(name, {}).get("maxLevel")
    if not ranks:
        levels = extract_kv_nums(ctx.all_ab_defs_for_compat.get(name, {}).get("MaxLevel", ""))
        ranks = int(levels[0]) if levels else 1
    gain = exact(cfg["rank_bonus_pct"]) / 100

    def amount(key: str) -> str:
        value = exact(effect[key])
        if not gain or ranks == 1 or ranks > 6:
            return decimal_text(value)
        return "/".join(decimal_text(value * (1 + gain * i)) for i in range(ranks))

    target = "the allied target" if name in {
        "invoker_alacrity", "legion_commander_press_the_attack", "ogre_magi_bloodlust"
    } else "the caster"
    if name in cfg["passives"]:
        parts = []
        for key in effect:
            suffix = "%%" if key in ("evade", "status") else ""
            parts.append(f"[effect]+{amount(key)}{suffix}[/] {_LABELS[key]}")
        body = ", ".join(parts) + "."
    elif "heal" in effect:
        body = f"[trigger]On cast[/], [effect]restore {amount('heal')} health[/] to {target}."
    elif "barrier" in effect:
        body = f"[trigger]On cast[/], grant {target} a [effect]{amount('barrier')} universal barrier[/] for {ts_num(cfg['barrier_seconds'])}s."
    else:
        body = f"[trigger]On cast[/], deal [effect]{amount('pulse')} physical damage[/] to enemies within {ts_num(cfg['pulse_radius'])} units of {target}."
    if gain and ranks > 6:
        body += f" Each rank adds {ts_num(cfg['rank_bonus_pct'])}%% of the base amount."
    return spell_emphasis(body, colored=True)


def emit_ability_tokens(ctx: CodegenContext) -> None:
    """Resolve rank series before the player owns a hero or ability handle."""
    data = ctx.data_dir / "ui"
    innates = tomllib.loads((data / "innates_english.toml").read_text(encoding="utf-8"))
    native = tomllib.loads((data / "hero_ability_text.toml").read_text(encoding="utf-8"))
    if set(innates) != {s["abilityName"] for s in CURATED_INNATE_KV_SPECS}:
        raise ValueError("innates_english.toml must supply the title and description of every custom innate")
    retail = parse_kv1_localization_tokens(
        ctx.pak.read("resource/localization/abilities_english.txt").decode("utf-8-sig"))
    limit = int(ctx.balance_sections["bodyForge"]["maxCommanderLevel"])
    prefix = "DOTA_Tooltip_ability_"
    tokens: dict[str, str] = {}

    def render(text: str, values: dict) -> str:
        # A hero-level field becomes its level-one to max-level range. A
        # multi-rank field becomes a slash-separated list in actual game units.
        resolved = _escape_literal_pct_for_dota_loc(_interpolate_known_vals(text, values, limit))
        return spell_emphasis(resolved, colored=True)

    def description(skill: str, body: str, upgrade: str = "") -> None:
        key = prefix + skill + "_"
        suffix = "_" + upgrade if upgrade else ""
        tokens[key + (upgrade + "_" if upgrade else "") + "Description"] = body
        plain = re.sub(r"<br\s*/?>|\\n", " ", body, flags=re.IGNORECASE)
        tokens[key + "SummaryDescription" + suffix] = re.sub(r"<[^>]+>", "", plain).strip()

    # Keep Valve hero names. The custom NPCs, summons and carriers have no
    # retail English strings. Live abilities bind to KV, detached labels do not.
    for row in ctx.constructs_list:
        if row["role"] not in ROSTER_SKIPPED_CONSTRUCT_ROLES:
            tokens[row["npc_name"]] = row["name_zh"]
    tokens.update(ctx.roster_res["unit_names"])
    for name, (title, bound, resolved) in ctx.roster_res["unit_skills"].items():
        key = prefix + name
        tokens[key] = title
        tokens[key + "_Description"] = bound
        tokens[key + "_SummaryDescription"] = resolved
    for name, (title, body) in ctx.roster_res["unit_modifiers"].items():
        key = "DOTA_Tooltip_" + name
        tokens[key] = title
        tokens[key + "_Description"] = body

    for name, (title, body) in innates.items():
        tokens[prefix + name] = title
        description(name, render(body, ctx.all_ab_defs_for_compat[name]["AbilityValues"]))

    # Native abilities with a replaced stat or explicit English text override.
    replaced = {r["target_ability"] for r in ctx.overhaul_rows if r["target_ability"] != r["runtime_ability"]}
    native_text_names = (
        set(NATIVE_HERO_DISABLED_SPECIALS)
        | native["hide"].keys()
        | native["base"].keys()
        | native["shard"].keys()
        | native["scepter"].keys()
    )
    for name in sorted(native_text_names):
        for suffix in set(NATIVE_HERO_DISABLED_SPECIALS.get(name, ())) | set(native["hide"].get(name, ())):
            if suffix in ("shard_description", "scepter_description"):
                description(name, "", suffix.removesuffix("_description"))
            else:
                tokens[prefix + name + "_" + suffix] = ""
        if name in replaced:
            continue
        values = ctx.all_ab_defs_for_compat.get(name, {}).get("AbilityValues", {})
        overrides = ctx.balance_sections["combat"]["bossAbilityValues"].get(name, {})
        for section in ("base", "shard", "scepter"):
            template = native[section].get(name, "")
            effect = _passive_or_cast(ctx, name) if section == "base" else ""
            if not template and not effect:
                continue
            fields = {}
            for key in re.findall(r"%([a-zA-Z_][a-zA-Z0-9_]*)%", template):
                raw = overrides.get(key, values.get(key))
                if isinstance(raw, dict):
                    raw = raw.get("special_bonus_" + section, raw)
                if raw is None:
                    raise ValueError(f"{name} has no {key} value for its {section} tooltip")
                if not isinstance(raw, dict):
                    if isinstance(raw, list):
                        raw = " ".join(ts_num(x) for x in raw)
                    ranks = extract_kv_nums(str(raw).replace("=", ""))
                    if not ranks:
                        raise ValueError(f"{name}.{key} needs a numeric rank series for its {section} tooltip")
                    raw = " ".join(ts_num(abs(x)) for x in ranks)
                fields[key] = raw
            body = " ".join(filter(None, (render(template, fields), effect)))
            description(name, body, "" if section == "base" else section)

    for row in ctx.overhaul_rows:
        name = row["runtime_ability"]
        source = row["target_ability"]
        title, text = row["en"]
        body = render(text, row["vals"])
        source_key = prefix + source
        if source != name:
            # Loadout panels may request the native name while the ability
            # icon requests its scripted wrapper. Both receive the same kit.
            default = retail.get(source_key.lower())
            tokens[prefix + name] = _strip_ad_omg_suffix(default) if default else title
            description(source, body)
        else:
            native_key = source_key + "_Description"
            base = tokens.get(native_key, "")
            if not base and source not in NATIVE_HERO_DISABLED_SPECIALS and source != "kez_switch_weapons":
                base = retail.get(native_key.lower(), "")
            body = "<br><br>".join(filter(None, (base, body)))
        description(name, body)
        for kind in ("shard", "scepter"):
            text = row.get(kind + "_en")
            if text:
                body = render(text, row["vals"])
                description(name, body, kind)
                if source != name:
                    description(source, body, kind)
            elif source != name:
                description(source, "", kind)

    for name in INVOKER_AD_ABILITIES:
        title = retail.get(prefix.lower() + name.removesuffix("_ad")) or retail.get(prefix.lower() + name)
        if title:
            tokens[prefix + name] = _strip_ad_omg_suffix(title)
    blast = "invoker_deafening_blast_ad"
    description(blast, render(
        "Release [effect]%radial_count% sonic waves[/] around you. Enemies hit take %damage% magical damage, "
        "are knocked back for %knockback_duration%s and are [effect]disarmed for %disarm_duration%s[/].",
        INVOKER_AD_ULT_VAL_OVERRIDES[blast]))
    throw = "ot_marci_grapple_throw"
    if throw in ctx.all_ab_defs_for_compat:
        tokens[prefix + throw] = "Dispose Throw"
        description(throw, render(
            "[effect]Throw held enemies[/] at the target area. Deal %impact_damage% magical damage within "
            "%landing_radius% units plus [effect]%bonus_dmg_per_thrown_unit% per thrown unit[/]. Slow enemies "
            "by %movement_slow_pct%%% for %debuff_duration%s.",
            ctx.all_ab_defs_for_compat[throw]["AbilityValues"]))
    description("visage_lurker", render(
        "[trigger]While undamaged[/], gain a stack of cooldown acceleration every %stack_gain_time%s, up to "
        "%max_stacks% stacks. Each stack grants [effect]%cooldown_speed_per_stack%%% cooldown acceleration[/]. "
        "Taking damage [limit]removes the stacks after %linger_duration%s[/].", extra_values("visage_lurker")))

    # Keep native special-value bindings on an equipped item. A compact
    # preview or detached modifier has no item handle, so use the base quote.
    for row in (*ctx.neutral_items_list, *ctx.shop_timewarped_list):
        key = prefix + row["itemName"]
        tokens[key] = tokens[key + ":n"] = row["name"]
        tokens[key + "_Description"] = row["desc"]
        tokens[key + "_SummaryDescription"] = row["summary"]
        for field, label in row["statLabels"]:
            tokens[key + "_" + field] = label
        if "relicModifier" in row:
            modifier = "DOTA_Tooltip_" + row["relicModifier"]
            tokens[modifier] = row["name"]
            tokens[modifier + "_Description"] = row["summary"]

    for row in ctx.boss_relics:
        key = prefix + row["itemName"]
        tokens[key] = tokens[key + ":n"] = row["name"]
        tokens[key + "_Description"] = row["info"]["descZh"]
        tokens[key + "_SummaryDescription"] = row["info"]["summaryZh"]

    def quote(value: str) -> str:
        return json.dumps(value.replace("\n", " "), ensure_ascii=False)

    lines = [f"{quote(k)} {quote(v)}" for k, v in sorted(tokens.items())]
    write_text_if_changed(ctx.repo_root / ".cache/lotus_ascent/ability_tokens.kv", "\n".join(lines) + "\n")
