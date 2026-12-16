"""Emit `game/resource/addon_schinese.txt` and `game/resource/addon_english.txt`."""

from __future__ import annotations

from .item_units import presentation_values
from .encounter_units import normalize_encounter

from pathlib import Path
import re
from typing import Any

from codegen_common import load_jsonl, resolve_pct_vars, write_text_if_changed

from .context import (
    ROSTER_SKIPPED_CONSTRUCT_ROLES,
    CodegenContext,
    parse_kv1,
)

_LOC_KV_LINE_RE = re.compile(r'^[ \t]*"([a-zA-Z0-9_:]+)"[ \t]+"((?:\\.|[^"\\\r\n])*)"')

def _ensure_timewarped_en(raw: str) -> str:
    s = str(raw).strip()
    if not s:
        return s
    if s.lower().startswith("timewarped "):
        return s
    return f"Timewarped {s}"


def _read_pak_loc_map(pak: Any, rel: str) -> dict[str, str]:
    if pak is None or rel not in pak:
        return {}
    raw_loc_b = pak[rel].read()
    raw_loc_txt = (
        raw_loc_b.decode("utf-16-le", "replace")
        if raw_loc_b.startswith(b"\xff\xfe")
        else raw_loc_b.decode("utf-8-sig", "replace")
    )
    out: dict[str, str] = {}
    for line in raw_loc_txt.splitlines():
        if line.lstrip().startswith("//"):
            continue
        m_uk = _LOC_KV_LINE_RE.match(line)
        if m_uk is not None:
            out[m_uk.group(1).lower()] = m_uk.group(2).replace('\\"', '"')
    return out


def _resolve_shop_item_english_title(
    row: dict[str, Any],
    en_ab_loc: dict[str, str],
) -> str:
    iname = str(row["itemName"]).strip()
    explicit = row.get("nameEn")
    if explicit:
        return _ensure_timewarped_en(explicit)
    stem = str(
        row.get("iconStem")
        or iname.replace("item_ot_tw_", "", 1).replace("item_ot_", "", 1).replace("item_", "", 1)
    ).strip()
    for cand in (
        f"dota_tooltip_ability_{iname}",
        f"dota_tooltip_ability_{iname}:n",
        f"dota_tooltip_ability_item_{stem}",
        f"dota_tooltip_ability_item_{stem}:n",
    ):
        val = en_ab_loc.get(cand, "").strip()
        if val:
            return _ensure_timewarped_en(val)
    raise ValueError(f"[addon_english.txt] Could not resolve English title for {iname!r} (iconStem={stem!r})")


def _scan_registered_vscript_modifiers(vscripts_dir: Path) -> list[tuple[str, bool]]:
    """Scan all `@registerModifier` classes across `src/vscripts/` via 2-pass inheritance walk."""
    class_decl_re = re.compile(
        r"""(?:@registerModifier\([^)]*?(?:,\s*["']([^"']+)["'])?\s*\)\s*)?"""
        r"""(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z0-9_]+)"""
        r"""(?:\s+extends\s+([A-Za-z0-9_.]+))?[^{]*\{""",
        re.MULTILINE,
    )
    hidden_true_re = re.compile(
        r"\bIsHidden\s*\([^)]*\)(?:\s*:\s*boolean)?\s*\{\s*return\s+true\s*;",
        re.MULTILINE,
    )
    hidden_any_re = re.compile(r"\bIsHidden\s*\([^)]*\)(?:\s*:\s*boolean)?\s*\{", re.MULTILINE)

    # Pass 1: collect class hierarchy & direct IsHidden overrides across all `.ts` files.
    local_info: dict[tuple[Path, str], tuple[str, bool | None]] = {}
    global_info: dict[str, tuple[str, bool | None]] = {}
    registered: dict[str, tuple[Path, str]] = {}

    for ts_path in sorted(vscripts_dir.rglob("*.ts")):
        txt = ts_path.read_text(encoding="utf-8")
        matches = list(class_decl_re.finditer(txt))
        for idx, m in enumerate(matches):
            alias, cls_name, raw_base = m.group(1), m.group(2), m.group(3)
            body_end = matches[idx + 1].start() if idx + 1 < len(matches) else len(txt)
            body = txt[m.end() : body_end]
            base_name = raw_base.split(".")[-1] if raw_base else ""
            if hidden_true_re.search(body):
                direct_hidden: bool | None = True
            elif hidden_any_re.search(body):
                direct_hidden = False
            else:
                direct_hidden = None
            local_info[(ts_path, cls_name)] = (base_name, direct_hidden)
            if cls_name not in global_info or "export " in m.group(0):
                global_info[cls_name] = (base_name, direct_hidden)
            if "@registerModifier" in m.group(0):
                mod_nm = alias or cls_name
                if mod_nm not in registered:
                    registered[mod_nm] = (ts_path, cls_name)

    # Pass 2: walk base classes so subclasses of OtPermanentHiddenModifier / UnitHiddenPassiveModifier /
    # OtPakItemHookBase / OtItemPassiveBase inherit hidden status, while dynamic overrides (e.g. Relic) stay visible.
    def _resolve_hidden(ts_path: Path, cls_name: str) -> bool:
        cur_path: Path | None = ts_path
        cur_cls = cls_name
        visited: set[str] = set()
        while cur_cls and cur_cls not in visited:
            visited.add(cur_cls)
            info = local_info.get((cur_path, cur_cls)) if cur_path is not None else None
            if info is None:
                info = global_info.get(cur_cls)
                cur_path = None
            if info is None:
                return False
            parent_cls, direct_hidden = info
            if direct_hidden is not None:
                return direct_hidden
            cur_cls = parent_cls
        return False

    return sorted((mod_nm, _resolve_hidden(ts_path, cls_name)) for mod_nm, (ts_path, cls_name) in registered.items())


def _modifier_label_zh(name: str) -> str:
    """Only a short category for an otherwise unnamed effect. Never invent mechanics."""
    if name.startswith(("modifier_ot_tw_", "modifier_ot_item_", "modifier_ot_relic_", "modifier_ot_pak_")):
        return "装备效果"
    if name.startswith("modifier_ot_mutator_"):
        return "技能改造"
    if name.startswith("modifier_ot_keystone_"):
        return "首领遗物"
    if name.startswith("modifier_ot_sovereign_"):
        return "虚空主宰"
    if name.startswith(("mod_ot_u_", "modifier_ot_u_", "modifier_ot_oh_", "modifier_ot_overhaul_")):
        return "技能效果"
    return "战场状态"


def _fallback_modifier_tooltip_en(mod_name: str) -> tuple[str, str]:
    """Generate clean English fallback tooltip title & description for modifiers."""
    if mod_name.startswith("modifier_ot_tw_") or mod_name.startswith("modifier_ot_item_"):
        return ("Timewarped Relic Passive", "Passive stats and effects granted by a Timewarped Relic.")
    if mod_name.startswith("modifier_ot_mutator_"):
        return ("Ability Mutator Effect", "Active status effect from an ability mutator.")
    if mod_name.startswith("modifier_ot_omg_") or mod_name.startswith("modifier_ot_keystone_"):
        return ("Commander Mastery Effect", "Active Commander skill or boss relic effect.")
    if mod_name.startswith("modifier_ot_sovereign_"):
        return ("Void Sovereign Authority", "Battlefield effect from the Void Sovereign.")
    if mod_name.startswith("mod_ot_u_"):
        return ("Unit Combat Effect", "Active status effect from a unit combat ability.")
    return ("Outworld Tavern Effect", "Active battlefield status effect.")


def _build_localization_vars_registry(ctx: CodegenContext, zh: list[tuple[str, str]]) -> dict[str, dict[str, Any]]:
    reg: dict[str, dict[str, Any]] = {k: dict(v) for k, v in ctx.item_param_maps.items()}
    for row in (*ctx.historical_items_list, *ctx.shop_timewarped_list):
        name = row["itemName"]
        reg[name] = presentation_values(row, reg[name])
    reg["BALANCE:aegis"] = ctx.balance_sections["combat"]["aegis"]
    director = ctx.balance_sections["director"]
    reg["UNIT_STATUS"] = {**director["unitStatus"], **director["unitCombat"]}
    for row in load_jsonl(ctx.data_dir / "encounters" / "archetypes_and_edicts.jsonl"):
        if row.get("kind") == "EDICT":
            normalize_encounter(row)
            # The encounter preview and modifier share one name and default description;
            # stack-count overrides in localization_zh.jsonl win via last-wins deduplication.
            zh.append((f"DOTA_Tooltip_{row['modifier']}", row["name_zh"]))
            eid = str(row["id"]).strip()
            params = dict(row.get("params") or {})
            desc_zh = str(row.get("desc_zh") or "").strip()
            if desc_zh:
                zh.append((
                    f"DOTA_Tooltip_{row['modifier']}_Description",
                    resolve_pct_vars(desc_zh, params, ctx_label=f"EDICT:{eid}", keep_kv_double_pct=True),
                ))
            reg[f"EDICT:{eid}"] = params
            for al in row.get("aliases") or []:
                al_s = str(al).strip()
                if al_s:
                    reg[f"EDICT:{al_s}"] = params

    for sec_k, sec_v in ctx.balance_sections.items():
        if isinstance(sec_v, dict):
            reg[f"BALANCE:{sec_k}"] = dict(sec_v)
    return reg


_CURATED_INNATE_EN_TOKENS: tuple[tuple[str, str], ...] = (
    ("DOTA_Tooltip_ability_ot_innate_thaumaturgy_weave", "Dual-School Weave"),
    ("DOTA_Tooltip_ability_ot_innate_thaumaturgy_weave_Description", "Casting two different active abilities within %weave_duration%s refunds %mana_refund_pct%%% of the second spell's mana cost and reduces the first spell's remaining cooldown by %cd_shave_sec%s."),
    ("DOTA_Tooltip_ability_ot_innate_thaumaturgy_weave_weave_duration", "CHAIN WINDOW:"),
    ("DOTA_Tooltip_ability_ot_innate_thaumaturgy_weave_cd_shave_sec", "PRIOR COOLDOWN REDUCTION:"),
    ("DOTA_Tooltip_ability_ot_innate_thaumaturgy_weave_mana_refund_pct", "%MANA REFUND:"),
    ("DOTA_Tooltip_modifier_ot_innate_thaumaturgy_primed", "Dual-School Weave"),
    ("DOTA_Tooltip_modifier_ot_innate_thaumaturgy_primed_Description", "Cast a different active ability to refund mana and reduce the previous ability's cooldown."),
    ("DOTA_Tooltip_ability_ot_innate_murmurwood_echo", "Cadence Refresh"),
    ("DOTA_Tooltip_ability_ot_innate_murmurwood_echo_Description", "Every %casts_required% active ability casts (excluding items and toggles), applies a basic dispel to self and refreshes the basic ability with the longest remaining cooldown. If all basic abilities are ready, reduces the longest ultimate cooldown by %ult_cd_shave_pct%%%."),
    ("DOTA_Tooltip_ability_ot_innate_murmurwood_echo_casts_required", "ACTIVE CASTS REQUIRED:"),
    ("DOTA_Tooltip_ability_ot_innate_murmurwood_echo_ult_cd_shave_pct", "%ULTIMATE COOLDOWN CUT:"),
    ("DOTA_Tooltip_modifier_ot_innate_murmurwood_echo", "Cadence Refresh"),
    ("DOTA_Tooltip_modifier_ot_innate_murmurwood_echo_Description", "Stacks track active ability casts toward dispelling self and refreshing a basic ability or cutting ultimate cooldown."),
    ("DOTA_Tooltip_ability_ot_innate_soul_eater_rite", "Soul Harvest"),
    ("DOTA_Tooltip_ability_ot_innate_soul_eater_rite_Description", "Dying enemies leave souls for %soul_duration%s. Landing an attack or scoring a kill harvests souls within %move_harvest_radius%, and casting an active ability harvests souls within %cast_harvest_radius%, firing up to 4 soul bolts at enemies within %wight_radius%, each dealing %wight_stat_dmg_pct%%% primary attribute magical damage."),
    ("DOTA_Tooltip_ability_ot_innate_soul_eater_rite_soul_duration", "SOUL DURATION:"),
    ("DOTA_Tooltip_ability_ot_innate_soul_eater_rite_cast_harvest_radius", "CAST HARVEST RADIUS:"),
    ("DOTA_Tooltip_ability_ot_innate_soul_eater_rite_move_harvest_radius", "ATTACK / KILL HARVEST RADIUS:"),
    ("DOTA_Tooltip_ability_ot_innate_soul_eater_rite_wight_stat_dmg_pct", "%SOUL BOLT ATTRIBUTE DAMAGE:"),
    ("DOTA_Tooltip_ability_ot_innate_soul_eater_rite_wight_radius", "BOLT SEARCH RADIUS:"),
    ("DOTA_Tooltip_ability_ot_innate_overheat_detonation", "Overheat Detonation"),
    ("DOTA_Tooltip_ability_ot_innate_overheat_detonation_Description", "Every %damage_threshold% spell damage an enemy takes from you triggers a %aoe_radius%-radius detonation dealing %detonation_damage% magical damage."),
    ("DOTA_Tooltip_ability_ot_innate_overheat_detonation_damage_threshold", "DAMAGE THRESHOLD:"),
    ("DOTA_Tooltip_ability_ot_innate_overheat_detonation_aoe_radius", "DETONATION RADIUS:"),
    ("DOTA_Tooltip_ability_ot_innate_overheat_detonation_detonation_damage", "DETONATION MAGIC DAMAGE:"),
    ("DOTA_Tooltip_ability_ot_innate_battle_crescendo", "Battle Crescendo"),
    ("DOTA_Tooltip_ability_ot_innate_battle_crescendo_Description", "Every %hits_required% attacks unleashes a %cleave_radius%-radius shock slash dealing %attack_dmg_pct%%% attack damage as bonus physical damage and a %ministun_duration%s ministun (%icd%s ICD)."),
    ("DOTA_Tooltip_ability_ot_innate_battle_crescendo_hits_required", "ATTACKS REQUIRED:"),
    ("DOTA_Tooltip_ability_ot_innate_battle_crescendo_cleave_radius", "SLASH RADIUS:"),
    ("DOTA_Tooltip_ability_ot_innate_battle_crescendo_attack_dmg_pct", "%ATTACK DAMAGE:"),
    ("DOTA_Tooltip_ability_ot_innate_battle_crescendo_ministun_duration", "MINISTUN DURATION:"),
    ("DOTA_Tooltip_ability_ot_innate_battle_crescendo_icd", "INTERNAL COOLDOWN:"),
    ("DOTA_Tooltip_modifier_ot_innate_battle_crescendo", "Battle Crescendo"),
    ("DOTA_Tooltip_modifier_ot_innate_battle_crescendo_Description", "Stacks count attacks toward the next AoE shock slash and ministun."),
    ("DOTA_Tooltip_ability_ot_innate_iron_retaliation", "Iron Retaliation"),
    ("DOTA_Tooltip_ability_ot_innate_iron_retaliation_Description", "Every %hp_threshold_pct%%% Max HP taken in combat emits a %shock_radius%-radius shockwave dealing %max_hp_dmg_pct%%% Max HP physical damage and slowing enemies by %slow_move_pct%%% move speed and %slow_attack% attack speed for %slow_duration%s (%icd%s ICD)."),
    ("DOTA_Tooltip_ability_ot_innate_iron_retaliation_hp_threshold_pct", "%DAMAGE TAKEN THRESHOLD:"),
    ("DOTA_Tooltip_ability_ot_innate_iron_retaliation_shock_radius", "SHOCKWAVE RADIUS:"),
    ("DOTA_Tooltip_ability_ot_innate_iron_retaliation_max_hp_dmg_pct", "%MAX HP DAMAGE:"),
    ("DOTA_Tooltip_ability_ot_innate_iron_retaliation_slow_move_pct", "%MOVE SLOW:"),
    ("DOTA_Tooltip_ability_ot_innate_iron_retaliation_slow_attack", "ATTACK SPEED SLOW:"),
    ("DOTA_Tooltip_ability_ot_innate_iron_retaliation_slow_duration", "SLOW DURATION:"),
    ("DOTA_Tooltip_ability_ot_innate_iron_retaliation_icd", "INTERNAL COOLDOWN:"),
    ("DOTA_Tooltip_modifier_ot_innate_iron_retaliation_slow", "Iron Retaliation Slow"),
    ("DOTA_Tooltip_modifier_ot_innate_iron_retaliation_slow_Description", "Movement and attack speed reduced by Iron Retaliation."),
    ("DOTA_Tooltip_ability_ot_innate_spellblade_surge", "Spellblade Surge"),
    ("DOTA_Tooltip_ability_ot_innate_spellblade_surge_Description", "For %buff_duration%s after casting an active ability, your next attack splashes in a %splash_radius% radius for %stat_dmg_pct%%% primary attribute magical damage and reduces armor by %armor_reduction% for %debuff_duration%s (%icd%s ICD)."),
    ("DOTA_Tooltip_ability_ot_innate_spellblade_surge_buff_duration", "CHARGE DURATION:"),
    ("DOTA_Tooltip_ability_ot_innate_spellblade_surge_splash_radius", "SPLASH RADIUS:"),
    ("DOTA_Tooltip_ability_ot_innate_spellblade_surge_stat_dmg_pct", "%ATTRIBUTE DAMAGE:"),
    ("DOTA_Tooltip_ability_ot_innate_spellblade_surge_armor_reduction", "ARMOR REDUCTION:"),
    ("DOTA_Tooltip_ability_ot_innate_spellblade_surge_debuff_duration", "ARMOR SHRED DURATION:"),
    ("DOTA_Tooltip_ability_ot_innate_spellblade_surge_icd", "INTERNAL COOLDOWN:"),
    ("DOTA_Tooltip_modifier_ot_innate_spellblade_surge_buff", "Spellblade Surge"),
    ("DOTA_Tooltip_modifier_ot_innate_spellblade_surge_buff_Description", "Next attack triggers an AoE magical splash and armor shred."),
    ("DOTA_Tooltip_modifier_ot_innate_spellblade_surge_debuff", "Spellblade Shred"),
    ("DOTA_Tooltip_modifier_ot_innate_spellblade_surge_debuff_Description", "Armor reduced by Spellblade Surge."),
    ("DOTA_Tooltip_ability_ot_innate_ricochet_barrage", "Ricochet Barrage"),
    ("DOTA_Tooltip_ability_ot_innate_ricochet_barrage_Description", "Every %hits_required% attacks bounces to up to %max_targets% other enemies within %bounce_radius%, dealing %bounce_dmg_pct%%% of the attack damage as physical damage."),
    ("DOTA_Tooltip_ability_ot_innate_ricochet_barrage_hits_required", "ATTACKS REQUIRED:"),
    ("DOTA_Tooltip_ability_ot_innate_ricochet_barrage_bounce_radius", "BOUNCE RADIUS:"),
    ("DOTA_Tooltip_ability_ot_innate_ricochet_barrage_max_targets", "MAX BOUNCE TARGETS:"),
    ("DOTA_Tooltip_ability_ot_innate_ricochet_barrage_bounce_dmg_pct", "%BOUNCE DAMAGE:"),
    ("DOTA_Tooltip_modifier_ot_innate_ricochet_barrage", "Ricochet Barrage"),
    ("DOTA_Tooltip_modifier_ot_innate_ricochet_barrage_Description", "Stacks count attacks toward the next multi-target bounce."),
    ("DOTA_Tooltip_ability_ot_innate_pack_resonance", "Pack Resonance"),
    ("DOTA_Tooltip_ability_ot_innate_pack_resonance_Description", "Every %hits_required% combined attacks from the Commander, summons, or illusions on the same enemy detonates a %burst_radius%-radius pack burst dealing %stat_dmg_pct%%% primary attribute physical damage and reducing armor by %armor_reduction% for %debuff_duration%s (%target_icd%s per-target ICD)."),
    ("DOTA_Tooltip_ability_ot_innate_pack_resonance_hits_required", "HITS REQUIRED:"),
    ("DOTA_Tooltip_ability_ot_innate_pack_resonance_burst_radius", "BURST RADIUS:"),
    ("DOTA_Tooltip_ability_ot_innate_pack_resonance_stat_dmg_pct", "%ATTRIBUTE DAMAGE:"),
    ("DOTA_Tooltip_ability_ot_innate_pack_resonance_armor_reduction", "ARMOR REDUCTION:"),
    ("DOTA_Tooltip_ability_ot_innate_pack_resonance_debuff_duration", "ARMOR SHRED DURATION:"),
    ("DOTA_Tooltip_ability_ot_innate_pack_resonance_target_icd", "PER-TARGET COOLDOWN:"),
    ("DOTA_Tooltip_modifier_ot_innate_pack_resonance_debuff", "Pack Resonance Shred"),
    ("DOTA_Tooltip_modifier_ot_innate_pack_resonance_debuff_Description", "Armor reduced by Pack Resonance."),
    ("DOTA_Tooltip_ability_ot_innate_execution_mark", "Execution Mark"),
    ("DOTA_Tooltip_ability_ot_innate_execution_mark_Description", "Attacking enemies below %hp_threshold_pct%%% HP marks them for %mark_duration%s, increasing damage taken from the Commander and owned summons by %bonus_dmg_pct%%%. Kills reduce active basic cooldowns by %kill_cd_shave%s (%kill_icd%s ICD)."),
    ("DOTA_Tooltip_ability_ot_innate_execution_mark_hp_threshold_pct", "%HP THRESHOLD:"),
    ("DOTA_Tooltip_ability_ot_innate_execution_mark_mark_duration", "MARK DURATION:"),
    ("DOTA_Tooltip_ability_ot_innate_execution_mark_bonus_dmg_pct", "%BONUS DAMAGE TAKEN:"),
    ("DOTA_Tooltip_ability_ot_innate_execution_mark_kill_cd_shave", "KILL COOLDOWN REDUCTION:"),
    ("DOTA_Tooltip_ability_ot_innate_execution_mark_kill_icd", "KILL COOLDOWN ICD:"),
    ("DOTA_Tooltip_modifier_ot_innate_execution_mark_debuff", "Execution Mark"),
    ("DOTA_Tooltip_modifier_ot_innate_execution_mark_debuff_Description", "Taking increased damage from the marking Commander."),
    ("DOTA_Tooltip_ability_ot_innate_vanguard_disruption", "Vanguard Disruption"),
    ("DOTA_Tooltip_ability_ot_innate_vanguard_disruption_Description", "Spell hits stack disruption for %stack_duration%s, reducing armor by %armor_per_stack% and magic resistance by %mr_per_stack_pct%%% per stack (max %max_stacks%, %stack_icd%s per-target ICD). Reaching max stacks triggers a %burst_radius%-radius implosion dealing %stat_dmg_pct%%% primary attribute magical damage."),
    ("DOTA_Tooltip_ability_ot_innate_vanguard_disruption_armor_per_stack", "ARMOR REDUCTION PER STACK:"),
    ("DOTA_Tooltip_ability_ot_innate_vanguard_disruption_mr_per_stack_pct", "%MAGIC RESIST REDUCTION PER STACK:"),
    ("DOTA_Tooltip_ability_ot_innate_vanguard_disruption_stack_duration", "MARK DURATION:"),
    ("DOTA_Tooltip_ability_ot_innate_vanguard_disruption_max_stacks", "MAX STACKS:"),
    ("DOTA_Tooltip_ability_ot_innate_vanguard_disruption_stack_icd", "PER-TARGET STACK ICD:"),
    ("DOTA_Tooltip_ability_ot_innate_vanguard_disruption_burst_radius", "IMPLOSION RADIUS:"),
    ("DOTA_Tooltip_ability_ot_innate_vanguard_disruption_stat_dmg_pct", "%ATTRIBUTE IMPLOSION DAMAGE:"),
    ("DOTA_Tooltip_modifier_ot_innate_vanguard_disruption_debuff", "Vanguard Disruption"),
    ("DOTA_Tooltip_modifier_ot_innate_vanguard_disruption_debuff_Description", "Armor and magic resistance reduced; implodes for magical damage at max stacks."),
    ("DOTA_Tooltip_ability_ot_innate_solar_pulse", "Solar Pulse"),
    ("DOTA_Tooltip_ability_ot_innate_solar_pulse_Description", "Casting an active ability emits a %pulse_radius%-radius pulse healing self and nearby allies for %max_hp_pct%%% of the caster's Max HP and dealing equal magical damage to enemies (%icd%s ICD)."),
    ("DOTA_Tooltip_ability_ot_innate_solar_pulse_pulse_radius", "PULSE RADIUS:"),
    ("DOTA_Tooltip_ability_ot_innate_solar_pulse_max_hp_pct", "%CASTER MAX HP HEAL & DAMAGE:"),
    ("DOTA_Tooltip_ability_ot_innate_solar_pulse_icd", "INTERNAL COOLDOWN:"),
)


def _catalog_tokens(
    ctx: CodegenContext,
    ab_zh_loc: dict[str, str],
    ab_en_loc: dict[str, str],
    dota_zh_loc: dict[str, str],
) -> tuple[list[tuple[str, str]], list[tuple[str, str]]]:
    """Collect generated names and item descriptions without UI ordering directives."""
    vpk_n_suffix_keys_lo: set[str] = {
        k for k in (*ab_zh_loc.keys(), *ab_en_loc.keys()) if k.endswith(":n")
    }

    def needs_noun_suffix(row: dict[str, Any], item_nm: str) -> bool:
        return (
            f"dota_tooltip_ability_{item_nm}:n".lower() in vpk_n_suffix_keys_lo
            or row["nounSuffix"]
        )

    zh = [
        (str(row["npc_name"]), str(row["name_zh"]))
        for row in ctx.constructs_list if row["role"] not in ROSTER_SKIPPED_CONSTRUCT_ROLES
    ]
    hero_rows_by_npc: dict[str, list[dict[str, Any]]] = {}
    for cmd_row in ctx.commanders_rows:
        hero_npc = str(cmd_row.get("hero_npc") or "").strip()
        if hero_npc:
            hero_rows_by_npc.setdefault(hero_npc, []).append(cmd_row)
    for hero_npc, cmd_rows in sorted(hero_rows_by_npc.items()):
        if len(cmd_rows) == 1:
            hero_name_zh = str(cmd_rows[0]["short_name_zh"])
        else:
            # Shared hero_npc across multiple Commander variants (e.g. npc_dota_hero_kez -> CM022/CM137):
            # preserve Valve's official concise retail hero name so neither variant overrides the other.
            retail_hero_zh = ab_zh_loc.get(f"{hero_npc}:n".lower()) or dota_zh_loc.get(f"{hero_npc}:n".lower())
            hero_name_zh = retail_hero_zh if retail_hero_zh is not None else str(cmd_rows[0]["short_name_zh"])
        zh.append((hero_npc, hero_name_zh))
        zh.append((f"{hero_npc}:n", hero_name_zh))
    english_shop_title_tokens: list[tuple[str, str]] = []
    seen_stat_loc_keys_lo: set[str] = set(ctx.ab_schinese_map.keys())
    auto_stat_label_by_key: dict[str, str] = {
        str(r["key"]): str(r["label"]) for r in load_jsonl(ctx.data_dir / "ui" / "stat_labels_zh.jsonl")
    }

    def maybe_emit_stat_loc(item_nm: str, skey: str, slbl: str, *, force_override: bool = False) -> None:
        short_k_lo = f"{item_nm}_{skey}".lower()
        if not force_override and short_k_lo in seen_stat_loc_keys_lo:
            return
        seen_stat_loc_keys_lo.add(short_k_lo)
        zh.append((f"DOTA_Tooltip_Ability_{item_nm}_{skey}", slbl))

    for row in ctx.boss_relics:
        token = f"DOTA_Tooltip_Ability_{row['itemName']}"
        zh.append((token, row["name"]))
        zh.append((f"{token}_Description", row["tooltipDescZh"]))
        info = row["info"]
        if not info["legacy"]:
            modifier = f"DOTA_Tooltip_modifier_ot_boss_{info['id']}"
            zh.append((modifier, row["name"]))
            zh.append((f"{modifier}_Description", str(info["summaryZh"]).replace("%", "%%")))
        english_shop_title_tokens.append((token, row["itemName"].removeprefix("item_ot_boss_").replace("_", " ").title()))
    for row in (*ctx.historical_items_list, *ctx.shop_timewarped_list):
        name = row["itemName"]
        historical = row["rarity"] is not None
        en_title = _resolve_shop_item_english_title(row, ab_en_loc)
        for suffix in (("", ":n") if needs_noun_suffix(row, name) else ("",)):
            token = f"DOTA_Tooltip_Ability_{name}{suffix}"
            zh.append((token, row["name"]))
            english_shop_title_tokens.append((token, en_title))
        zh.append((f"DOTA_Tooltip_Ability_{name}_Description", row["tooltipDescZh"]))
        if "customLua" not in row:
            for key, value in row["values"].items():
                if key in auto_stat_label_by_key and (historical or value):
                    maybe_emit_stat_loc(name, key, auto_stat_label_by_key[key])
        for key, label in row["statTooltipsZh"]:
            maybe_emit_stat_loc(name, key, label, force_override=True)

    from .hero_tooltips import native_aux_tokens
    from .overhauls import NATIVE_HERO_DISABLED_SPECIALS

    zh.extend(native_aux_tokens(ctx, NATIVE_HERO_DISABLED_SPECIALS, 0, ab_zh_loc))
    english_shop_title_tokens.extend(native_aux_tokens(ctx, NATIVE_HERO_DISABLED_SPECIALS, 1, ab_en_loc))
    return zh, english_shop_title_tokens


def _add_ability_summaries(
    ctx: CodegenContext, tokens: list[tuple[str, str]], retail: dict[str, str],
) -> None:
    """The native ability strip asks for separate compact and upgrade descriptions.

    Preserve existing retail summaries for unchanged skills. A replacement has
    its own specials, so never copy its unresolved tokens onto the source ID.
    """
    overrides = {key.lower(): value for key, value in tokens}
    abilities = set(ctx.birth_ability_meta) | {spec["abilityName"] for spec in ctx.omg_abilities_data["specs"]}
    abilities.update(row["target_ability"] for row in ctx.overhaul_rows)
    for name in sorted(abilities):
        prefix = f"DOTA_Tooltip_Ability_{name}_"
        for kind in ("", "shard", "scepter"):
            desc = (prefix + (kind + "_" if kind else "") + "Description").lower()
            summary = prefix + "SummaryDescription" + ("_" + kind if kind else "")
            if summary.lower() in overrides:
                continue
            if desc in overrides:
                # This includes intentional blank upgrade text for removed bonuses.
                body = overrides[desc]
            elif retail.get(summary.lower()):
                continue
            else:
                body = retail.get(desc)
            if body is not None:
                plain = re.sub(r"<br\s*/?>|\\n", " ", body, flags=re.IGNORECASE)
                tokens.append((summary, re.sub(r"<[^>]+>", "", plain).strip()))


_UNIT_NAME_PREFIXES: tuple[str, ...] = (
    "npc_ot_",
    "npc_dota_",
    "ot_cw_lane_",
    "ot_prop_",
    "ot_boss_",
    "ot_sanctuary_",
    "ot_dire_heart_",
    "nc_",
)
_UNIT_NAME_SKIP_SUFFIXES: tuple[str, ...] = ("_description", "_lore", "_title")
_UNIT_NAME_ZH_RE = re.compile(r"^[\u4e00-\u9fff]{1,4}$")


def _extract_kv_dict_keys(kv_path: Path, root_key: str) -> set[str]:
    if not kv_path.is_file():
        raise ValueError(f"[addon_schinese.txt] Expected generated KV file before localization check: {kv_path}")
    parsed = parse_kv1(kv_path.read_text(encoding="utf-8"))
    root = parsed.get(root_key)
    if not isinstance(root, dict):
        raise ValueError(f"[addon_schinese.txt] Missing top-level {root_key!r} block in {kv_path}")
    return {str(k) for k, v in root.items() if isinstance(v, dict)}


def _extract_custom_hero_overrides(kv_path: Path) -> set[str]:
    if not kv_path.is_file():
        raise ValueError(f"[addon_schinese.txt] Expected generated KV file before localization check: {kv_path}")
    parsed = parse_kv1(kv_path.read_text(encoding="utf-8"))
    root = parsed.get("DOTAHeroes")
    if not isinstance(root, dict):
        raise ValueError(f"[addon_schinese.txt] Missing top-level 'DOTAHeroes' block in {kv_path}")
    heroes: set[str] = set()
    for v in root.values():
        if isinstance(v, dict):
            ov = str(v.get("override_hero") or "").strip()
            if ov:
                heroes.add(ov)
    return heroes


def _validate_schinese_unit_names(
    ctx: CodegenContext,
    tokens: list[tuple[str, str]],
    retail_zh: dict[str, str],
) -> None:
    npc_dir = ctx.addon_dir / "game" / "scripts" / "npc"
    all_unit_ids: set[str] = set()
    all_unit_ids |= _extract_kv_dict_keys(npc_dir / "npc_units_custom.txt", "DOTAUnits")
    all_unit_ids |= _extract_kv_dict_keys(npc_dir / "units" / "npc_units_roster.kv", "DOTAUnits")
    for row in ctx.constructs_list:
        if row["role"] not in ROSTER_SKIPPED_CONSTRUCT_ROLES:
            all_unit_ids.add(str(row["npc_name"]))

    all_hero_ids: set[str] = _extract_custom_hero_overrides(npc_dir / "npc_heroes_custom.txt")
    for cmd_row in ctx.commanders_rows:
        hero_npc = str(cmd_row.get("hero_npc") or "").strip()
        if hero_npc:
            all_hero_ids.add(hero_npc)

    known_unit_or_hero_keys_lo: set[str] = {u.lower() for u in all_unit_ids}
    for hero_npc in all_hero_ids:
        known_unit_or_hero_keys_lo.add(hero_npc.lower())
        known_unit_or_hero_keys_lo.add(f"{hero_npc}:n".lower())

    emitted_lo: dict[str, str] = {tk_raw.lower(): str(tv) for tk_raw, tv in tokens}
    violations: list[str] = []
    seen_violations: set[str] = set()

    def add_violation(msg: str) -> None:
        if msg not in seen_violations:
            seen_violations.add(msg)
            violations.append(msg)

    # 1. Validate every emitted unit/hero token WITHOUT stripping whitespace.
    for tk_raw, tv in tokens:
        kl = tk_raw.lower()
        if kl in ("language", "addon_game_name") or kl.startswith(("dota_tooltip", "ot_birth_")):
            continue
        is_unit_key = kl in known_unit_or_hero_keys_lo or (
            kl.startswith(_UNIT_NAME_PREFIXES) and not kl.endswith(_UNIT_NAME_SKIP_SUFFIXES)
        )
        if not is_unit_key:
            continue
        val_s = str(tv)
        if _UNIT_NAME_ZH_RE.fullmatch(val_s) is None:
            add_violation(f"{tk_raw}={val_s!r} (len={len(val_s)})")

    # 2. Cross-check every actual KV/catalog unit ID against emitted overrides + retail fallback.
    for uid in sorted(all_unit_ids):
        kl = uid.lower()
        if kl in emitted_lo:
            continue
        if kl in retail_zh:
            rval = str(retail_zh[kl])
            if _UNIT_NAME_ZH_RE.fullmatch(rval) is None:
                add_violation(f"{uid} [retail fallthrough]={rval!r} (len={len(rval)})")
        elif not kl.startswith("npc_dota_"):
            add_violation(f"{uid} [missing schinese localization]")

    # 3. Cross-check every actual custom/Commander hero ID (both base and `:n` noun token).
    for hero_npc in sorted(all_hero_ids):
        for hero_key in (hero_npc, f"{hero_npc}:n"):
            kl = hero_key.lower()
            if kl not in emitted_lo:
                rval = retail_zh.get(kl)
                if rval is not None:
                    add_violation(f"{hero_key} [missing override; retail]={rval!r} (len={len(rval)})")
                else:
                    add_violation(f"{hero_key} [missing schinese hero override]")

    if violations:
        preview = "; ".join(violations[:16])
        more = f" (+{len(violations) - 16} more)" if len(violations) > 16 else ""
        raise ValueError(
            f"[addon_schinese.txt] Unit Chinese localization must be 1-4 pure Chinese characters "
            f"with no punctuation/spaces ({len(violations)} violation(s)): {preview}{more}"
        )


def emit_localization(ctx: CodegenContext) -> None:
    dota_zh_loc = _read_pak_loc_map(ctx.pak, "resource/localization/dota_schinese.txt")
    ab_zh_loc = _read_pak_loc_map(ctx.pak, "resource/localization/abilities_schinese.txt")
    ab_en_loc = _read_pak_loc_map(ctx.pak, "resource/localization/abilities_english.txt")
    retail_zh_loc = {**dota_zh_loc, **ab_zh_loc}
    schinese_tokens, english_shop_title_tokens = _catalog_tokens(ctx, ab_zh_loc, ab_en_loc, dota_zh_loc)
    vars_reg = _build_localization_vars_registry(ctx, schinese_tokens)
    for row in (*ctx.historical_items_list, *ctx.shop_timewarped_list):
        relic_mod = row.get("relicModifier")
        relic_eff = row.get("relicEffect")
        if not relic_mod or not isinstance(relic_eff, dict):
            continue
        item_name = str(row["itemName"])
        mod_title = str(relic_eff.get("name") or row["name"]).strip()
        raw_desc = str(relic_eff.get("desc") or "").strip()
        schinese_tokens.append((f"DOTA_Tooltip_{relic_mod}", mod_title))
        if raw_desc:
            resolved_desc = resolve_pct_vars(
                raw_desc,
                vars_reg[item_name],
                ctx_label=f"{relic_mod}_Description",
                keep_kv_double_pct=True,
            )
            schinese_tokens.append((f"DOTA_Tooltip_{relic_mod}_Description", resolved_desc))
    authored = ctx.data_dir / "ui" / "localization_zh.jsonl"
    seen: set[str] = set()
    for row in load_jsonl(authored):
        key = row["key"]
        if key.lower() in seen:
            raise ValueError(f"{authored}: repeated token {key}")
        seen.add(key.lower())
        # Empty values deliberately suppress stale retail tooltip lines.
        value = row["val"]
        source = row.get("vars_from")
        if source is not None:
            if source not in vars_reg:
                raise ValueError(f"{authored}: unknown source {source!r} for {key}")
            value = resolve_pct_vars(value, vars_reg[source], ctx_label=key, keep_kv_double_pct=True)
        schinese_tokens.append((key, value))

    schinese_tokens.extend(ctx.roster_res["ability_loc_zh"])
    schinese_tokens.extend(ctx.roster_res["mod_loc_zh"])
    schinese_tokens.extend(ctx.roster_res["unit_loc_zh"])
    from .overhauls import build_overhaul_localization_tokens

    oh_zh_tokens, oh_en_tokens = build_overhaul_localization_tokens(ctx)
    schinese_tokens.extend(oh_zh_tokens)
    schinese_tokens.extend((f"ot_birth_{key}", desc) for key, desc in ctx.birth_descriptions_zh.items())
    english_shop_title_tokens.extend(oh_en_tokens)

    omg_cfg = ctx.balance_sections["omg"]
    basic_curve = "/".join(str(x) for x in omg_cfg["autoLevelBasicLevels"])
    ult_curve = "/".join(str(x) for x in omg_cfg["autoLevelUltimateLevels"])
    schinese_tokens.extend([
        ("DOTA_Tooltip_ability_ot_omg_empty_basic", "待抽取普通技能位（D）"),
        (
            "DOTA_Tooltip_ability_ot_omg_empty_basic_Description",
            f"通过回合技能选牌获取额外普通技能。装备后随主帅等级自动升级（{basic_curve} 级），不消耗技能点。",
        ),
        ("DOTA_Tooltip_ability_ot_omg_empty_ult", "待抽取终极技能位（F）"),
        (
            "DOTA_Tooltip_ability_ot_omg_empty_ult_Description",
            f"通过回合技能选牌获取额外终极技能。装备后随主帅等级自动升级（{ult_curve} 级），不消耗技能点。",
        ),
    ])
    english_shop_title_tokens.extend([
        ("DOTA_Tooltip_ability_ot_omg_empty_basic", "Empty Basic Slot (D)"),
        (
            "DOTA_Tooltip_ability_ot_omg_empty_basic_Description",
            f"Draft an extra basic ability after clearing rounds. Automatically upgrades at Commander levels {basic_curve} without spending skill points.",
        ),
        ("DOTA_Tooltip_ability_ot_omg_empty_ult", "Empty Ultimate Slot (F)"),
        (
            "DOTA_Tooltip_ability_ot_omg_empty_ult_Description",
            f"Draft an extra ultimate ability after clearing rounds. Automatically upgrades at Commander levels {ult_curve} without spending skill points.",
        ),
        (
            "DOTA_Tooltip_ability_visage_lurker_Description",
            "The hero's ability cooldown durations are accelerated as long as they are not taking damage.<br><br>Grants a stack every %stack_gain_time%s without taking damage. Each stack grants %cooldown_speed_per_stack%%% cooldown acceleration with a max of %max_stacks% stacks. Stacks fade after %linger_duration%s upon taking any damage.",
        ),
        (
            "DOTA_Tooltip_ability_visage_lurker_Note2",
            "Affects all of the hero's ability cooldown durations, including spells already on cooldown.",
        ),
    ])
    _add_ability_summaries(ctx, schinese_tokens, ab_zh_loc)
    _add_ability_summaries(ctx, english_shop_title_tokens, ab_en_loc)

    english_shop_title_tokens.extend(_CURATED_INNATE_EN_TOKENS)
    english_shop_title_tokens.extend([
        ("DOTA_Tooltip_ability_ot_ec_familiar_stone_dive", "Stone Dive"),
        (
            "DOTA_Tooltip_ability_ot_ec_familiar_stone_dive_Description",
            "Every %dive_interval%s in combat, slams down in Stone Form across %radius% radius for %slam_damage% magic damage and a %stun_duration%s stun while restoring %self_heal_pct%%% Max HP.",
        ),
        ("DOTA_Tooltip_ability_ot_ec_familiar_stone_dive_radius", "SLAM RADIUS:"),
        ("DOTA_Tooltip_ability_ot_ec_familiar_stone_dive_slam_damage", "SLAM MAGIC DAMAGE:"),
        ("DOTA_Tooltip_ability_ot_ec_familiar_stone_dive_stun_duration", "STUN DURATION:"),
        ("DOTA_Tooltip_ability_ot_ec_familiar_stone_dive_dive_interval", "DIVE INTERVAL:"),
        ("DOTA_Tooltip_ability_ot_ec_familiar_stone_dive_self_heal_pct", "%MAX HP SELF-HEAL:"),
        ("DOTA_Tooltip_modifier_ot_ec_familiar_stone_dive", "Stone Dive"),
        ("DOTA_Tooltip_modifier_ot_ec_familiar_stone_dive_Description", "Periodically dive-bombs nearby enemies in Stone Form and restores Max HP."),
    ])

    existing_schinese_keys_lo: set[str] = {k.lower() for k, _v in schinese_tokens}
    existing_english_keys_lo: set[str] = {k.lower() for k, _v in english_shop_title_tokens}
    for reg_mod_name, is_hidden in _scan_registered_vscript_modifiers(ctx.addon_dir / "src" / "vscripts"):
        if is_hidden:
            continue
        tk = f"DOTA_Tooltip_{reg_mod_name}"
        dk = f"{tk}_Description"
        tk_lo = tk.lower()
        dk_lo = dk.lower()
        if tk_lo not in existing_schinese_keys_lo:
            schinese_tokens.append((tk, _modifier_label_zh(reg_mod_name)))
            existing_schinese_keys_lo.add(tk_lo)
        fb_en_title, fb_en_desc = _fallback_modifier_tooltip_en(reg_mod_name)
        if tk_lo not in existing_english_keys_lo:
            english_shop_title_tokens.append((tk, fb_en_title))
            existing_english_keys_lo.add(tk_lo)
        if dk_lo not in existing_english_keys_lo:
            english_shop_title_tokens.append((dk, fb_en_desc))
            existing_english_keys_lo.add(dk_lo)

    def _dedup_last_wins(tokens: list[tuple[str, str]]) -> list[tuple[str, str]]:
        last_idx: dict[str, int] = {}
        for i, (tk_raw, _tv) in enumerate(tokens):
            last_idx[tk_raw.lower()] = i
        return [(tk_raw, tv) for i, (tk_raw, tv) in enumerate(tokens) if last_idx[tk_raw.lower()] == i]

    def write_language(language: str, tokens: list[tuple[str, str]]) -> int:
        unique = _dedup_last_wins(tokens)
        if language == "schinese":
            _validate_schinese_unit_names(ctx, unique, retail_zh_loc)
        lines = ['"lang"', "{", f'\t"Language"\t\t"{language}"', '\t"Tokens"', "\t{"]
        for key, value in unique:
            safe = str(value).replace('\\"', '"').replace('"', '\\"').replace("\n", " ")
            lines.append(f'\t\t"{key}"\t\t"{safe}"')
        lines.extend(["\t}", "}"])
        write_text_if_changed(ctx.addon_dir / "game" / "resource" / f"addon_{language}.txt", "\n".join(lines) + "\n")
        return len(unique)

    ctx.schinese_tokens_count = write_language("schinese", schinese_tokens)
    write_language("english", english_shop_title_tokens)
