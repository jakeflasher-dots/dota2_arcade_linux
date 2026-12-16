"""Emit `game/scripts/npc/npc_abilities_custom.txt` and `game/scripts/npc/npc_abilities_override.txt`."""

from __future__ import annotations

import re
from typing import Any

from codegen_common import ts_num, write_text_if_changed

from .ability_extras import extra_values, patch_native_definition
from .numeric_rules import exact
from .context import CodegenContext, parse_kv1
from .load import CONFLICT_SCEPTER_SHARD_EXCLUDED_GRANTS

# Tier 4 Full-Roster VPK-Verified KV Overrides:
# 1. Creep-Level Caps: allow Lv 1-2 casts on Level 5 `EC*` wave creeps & Level 6 `EC*` / `EB*` creatures.
CREEP_LEVEL_CAP_OVERRIDES: dict[str, dict[str, str]] = {
    "doom_bringer_devour": {"creep_level": "6 6 6 6"},
    "clinkz_death_pact": {"creep_level": "6 6 6 6"},
    "enchantress_enchant": {"level_req": "6 6 6 6"},
}

# 2. PvE Creep-Penalty Normalization (`ConsideredHero "0"` `EC*`/`EB*` creatures):
# Verified against VPK `AbilityValues` & `server.dll` (`luminosity` `heal *= 1 - heal_from_creeps/100`).
PVE_CREEP_PENALTY_OVERRIDES: dict[str, dict[str, str]] = {
    "batrider_sticky_napalm": {"creep_damage_pct": "100"},
    "tidehunter_kraken_shell": {"creep_reduction_penalty_pct": "0"},
    "dawnbreaker_luminosity": {"heal_from_creeps": "0"},
    "marci_bodyguard": {"creep_lifesteal_reduction_pct": "0"},
    "phantom_assassin_phantom_strike": {"creep_lifesteal_penalty": "0"},
    "bloodseeker_sanguivore": {"creep_lifesteal_reduction_pct": "0"},
    "kez_raptor_dance": {"lifesteal_from_creeps": "100"},
    "kez_shodo_sai": {"parry_only_heroes": "0"},
    "kez_ravens_veil": {"mark_only_heroes": "0"},
    "legion_commander_overwhelming_odds": {"shield_counts_non_hero_damage": "1"},
    "grimstroke_soul_chain": {"creep_duration_pct": "100"},
}

def _boss_values(ctx: CodegenContext) -> dict[str, dict[str, str]]:
    return {
        name: {key: " ".join(map(ts_num, raw)) if isinstance(raw, list) else ts_num(raw)
               for key, raw in values.items()}
        for name, values in ctx.balance_sections["combat"]["bossAbilityValues"].items()
    }


def _collect_verified_extra_ability_values(ab_name: str, adef: dict[str, Any]) -> dict[str, str]:
    raw_vpk_av = adef.get("AbilityValues")
    if not isinstance(raw_vpk_av, dict):
        return {}
    out: dict[str, str] = {}
    for table in (CREEP_LEVEL_CAP_OVERRIDES, PVE_CREEP_PENALTY_OVERRIDES):
        ov_map = table.get(ab_name)
        if not ov_map:
            continue
        for k, v in ov_map.items():
            if k in raw_vpk_av:
                out[k] = v
    return out

_CURATED_INNATE_BEHAVIOR = "DOTA_ABILITY_BEHAVIOR_PASSIVE | DOTA_ABILITY_BEHAVIOR_INNATE_UI | DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE"
_BOSS_NATIVE_INNATES: frozenset[str] = frozenset({
    "lich_death_charge",
    "pugna_oblivion_savant",
    "bane_ichor_of_nyctasha",
    "enigma_event_horizon",
    "tinker_eureka",
})
# Active non-overridden native birth innates whose retail 7.42 AbilityBehavior carries
# FORCE_NO_INNATE_UI | HIDDEN; unhide them so they appear cleanly in the HUD innate slot.
_UNHIDE_NATIVE_BIRTH_INNATES: frozenset[str] = frozenset({
    "dark_seer_aggrandize",
    "pangolier_fortune_favors_the_bold",
    "slark_essence_shift",
})
_CURATED_INNATE_WHOLE_FIELDS: frozenset[str] = frozenset({
    "casts_required",
    "hits_required",
    "max_targets",
    "max_stacks",
})
_CURATED_INNATE_PCT_CAPPED_FIELDS: frozenset[str] = frozenset({
    "mana_refund_pct",
    "ult_cd_shave_pct",
    "barrier_cap_pct",
    "hp_threshold_pct",
    "max_hp_dmg_pct",
    "max_hp_pct",
    "slow_move_pct",
    "mr_per_stack_pct",
})

CURATED_INNATE_KV_SPECS: tuple[dict[str, Any], ...] = (
    # 3 retained Olden Era innates (`units/abilities/ot_olden_innates.lua`):
    {
        "abilityName": "ot_innate_thaumaturgy_weave",
        "scriptFile": "units/abilities/ot_olden_innates.lua",
        "texture": "rubick_arcane_supremacy",
        "behavior": _CURATED_INNATE_BEHAVIOR,
        "maxLevel": 1,
        "fields": ("weave_duration", "cd_shave_sec", "mana_refund_pct"),
    },
    {
        "abilityName": "ot_innate_murmurwood_echo",
        "scriptFile": "units/abilities/ot_olden_innates.lua",
        "texture": "enchantress_natures_attendants",
        "behavior": _CURATED_INNATE_BEHAVIOR,
        "maxLevel": 1,
        "fields": ("casts_required", "ult_cd_shave_pct"),
    },
    {
        "abilityName": "ot_innate_soul_eater_rite",
        "scriptFile": "units/abilities/ot_olden_innates.lua",
        "texture": "nevermore_dark_lord",
        "behavior": _CURATED_INNATE_BEHAVIOR,
        "damageType": "DAMAGE_TYPE_MAGICAL",
        "maxLevel": 1,
        "fields": ("soul_duration", "cast_harvest_radius", "move_harvest_radius", "wight_radius", "wight_stat_dmg_pct"),
    },
    # 9 curated O(1) event-driven innates (`units/abilities/ot_curated_innates.lua`):
    {
        "abilityName": "ot_innate_overheat_detonation",
        "scriptFile": "units/abilities/ot_curated_innates.lua",
        "texture": "lina_combustion",
        "behavior": _CURATED_INNATE_BEHAVIOR,
        "damageType": "DAMAGE_TYPE_MAGICAL",
        "maxLevel": 1,
        "fields": ("damage_threshold", "aoe_radius", "detonation_damage"),
    },
    {
        "abilityName": "ot_innate_battle_crescendo",
        "scriptFile": "units/abilities/ot_curated_innates.lua",
        "texture": "sven_great_cleave",
        "behavior": _CURATED_INNATE_BEHAVIOR,
        "damageType": "DAMAGE_TYPE_PHYSICAL",
        "maxLevel": 1,
        "fields": ("hits_required", "cleave_radius", "attack_dmg_pct", "ministun_duration", "icd"),
    },
    {
        "abilityName": "ot_innate_iron_retaliation",
        "scriptFile": "units/abilities/ot_curated_innates.lua",
        "texture": "centaur_return",
        "behavior": _CURATED_INNATE_BEHAVIOR,
        "damageType": "DAMAGE_TYPE_PHYSICAL",
        "maxLevel": 1,
        "fields": ("hp_threshold_pct", "shock_radius", "max_hp_dmg_pct", "slow_move_pct", "slow_attack", "slow_duration", "icd"),
    },
    {
        "abilityName": "ot_innate_spellblade_surge",
        "scriptFile": "units/abilities/ot_curated_innates.lua",
        "texture": "void_spirit_astral_step",
        "behavior": _CURATED_INNATE_BEHAVIOR,
        "damageType": "DAMAGE_TYPE_MAGICAL",
        "maxLevel": 1,
        "fields": ("buff_duration", "splash_radius", "stat_dmg_pct", "armor_reduction", "debuff_duration", "icd"),
    },
    {
        "abilityName": "ot_innate_ricochet_barrage",
        "scriptFile": "units/abilities/ot_curated_innates.lua",
        "texture": "luna_moon_glaive",
        "behavior": _CURATED_INNATE_BEHAVIOR,
        "damageType": "DAMAGE_TYPE_PHYSICAL",
        "maxLevel": 1,
        "fields": ("hits_required", "bounce_radius", "max_targets", "bounce_dmg_pct"),
    },
    {
        "abilityName": "ot_innate_pack_resonance",
        "scriptFile": "units/abilities/ot_curated_innates.lua",
        "texture": "lycan_feral_impulse",
        "behavior": _CURATED_INNATE_BEHAVIOR,
        "damageType": "DAMAGE_TYPE_PHYSICAL",
        "maxLevel": 1,
        "fields": ("hits_required", "burst_radius", "stat_dmg_pct", "armor_reduction", "debuff_duration", "target_icd"),
    },
    {
        "abilityName": "ot_innate_execution_mark",
        "scriptFile": "units/abilities/ot_curated_innates.lua",
        "texture": "bounty_hunter_track",
        "behavior": _CURATED_INNATE_BEHAVIOR,
        "maxLevel": 1,
        "fields": ("hp_threshold_pct", "mark_duration", "bonus_dmg_pct", "kill_cd_shave", "kill_icd"),
    },
    {
        "abilityName": "ot_innate_vanguard_disruption",
        "scriptFile": "units/abilities/ot_curated_innates.lua",
        "texture": "elder_titan_natural_order",
        "behavior": _CURATED_INNATE_BEHAVIOR,
        "damageType": "DAMAGE_TYPE_MAGICAL",
        "maxLevel": 1,
        "fields": ("armor_per_stack", "mr_per_stack_pct", "stack_duration", "max_stacks", "stack_icd", "burst_radius", "stat_dmg_pct"),
    },
    {
        "abilityName": "ot_innate_solar_pulse",
        "scriptFile": "units/abilities/ot_curated_innates.lua",
        "texture": "dawnbreaker_luminosity",
        "behavior": _CURATED_INNATE_BEHAVIOR,
        "damageType": "DAMAGE_TYPE_MAGICAL",
        "maxLevel": 1,
        "fields": ("pulse_radius", "max_hp_pct", "icd"),
    },
)

OLDEN_INNATE_KV_SPECS = CURATED_INNATE_KV_SPECS


def inject_curated_innate_ab_defs(ctx: CodegenContext) -> None:
    """Register all 12 curated Lua passive innates into `ctx.all_ab_defs_for_compat`."""
    max_level = int(ctx.balance_sections["bodyForge"]["maxCommanderLevel"])
    for spec in CURATED_INNATE_KV_SPECS:
        ab_name = str(spec["abilityName"])
        values = extra_values(ab_name)
        if set(values) != set(spec["fields"]):
            raise ValueError(f"ability_extras.toml: extras.{ab_name} requires exactly {spec['fields']} for Lua/KV")
        for key, raw in values.items():
            if isinstance(raw, dict):
                raw_val = raw.get("value")
                base_val = exact("0" if raw_val is None else (str(raw_val).strip().lstrip("=") or "0"))
                step_val = exact(str(raw["hero_levelup"]).strip().lstrip("=") or "0")
                iv_raw = raw.get("levelup_interval")
                iv_str = str(iv_raw).strip() if iv_raw is not None else ""
                interval = max(1, int(exact(iv_str))) if iv_str else 1
                steps = max(0, (max_level - 1) // interval)
                lv_max_raw = raw.get("levelup_max")
                lv_max_str = str(lv_max_raw).strip() if lv_max_raw is not None else ""
                if lv_max_str:
                    lv_max = max(1, int(exact(lv_max_str)))
                    steps = min(steps, max(0, (lv_max - 1) // interval))
                end_val = base_val + step_val * steps
                if base_val < 0 or end_val < 0:
                    raise ValueError(f"ability_extras.toml: {ab_name}.{key} hero_levelup range must stay nonnegative")
                if key in _CURATED_INNATE_WHOLE_FIELDS and (
                    base_val < 1 or base_val.denominator != 1 or step_val.denominator != 1 or end_val < 1
                ):
                    raise ValueError(f"ability_extras.toml: {ab_name}.{key} requires positive whole counts")
                if key in _CURATED_INNATE_PCT_CAPPED_FIELDS and max(base_val, end_val) > 100:
                    raise ValueError(f"ability_extras.toml: {ab_name}.{key} may not exceed 100 percent")
            else:
                ranks = [exact(v) for v in str(raw).split()]
                if len(ranks) != 1 or ranks[0] < 0:
                    raise ValueError(
                        f"ability_extras.toml: {ab_name}.{key} must be a single nonnegative scalar or hero_levelup table"
                    )
                if key in _CURATED_INNATE_WHOLE_FIELDS and (ranks[0] < 1 or ranks[0].denominator != 1):
                    raise ValueError(f"ability_extras.toml: {ab_name}.{key} requires positive whole counts")
                if key in _CURATED_INNATE_PCT_CAPPED_FIELDS and ranks[0] > 100:
                    raise ValueError(f"ability_extras.toml: {ab_name}.{key} may not exceed 100 percent")
        adef: dict[str, Any] = {
            "BaseClass": "ability_lua",
            "ScriptFile": str(spec["scriptFile"]),
            "Innate": "1",
            "AbilityBehavior": str(spec["behavior"]),
            "AbilityTextureName": str(spec["texture"]),
            "MaxLevel": str(spec["maxLevel"]),
            "AbilityValues": values,
        }
        if spec.get("damageType"):
            adef["AbilityUnitDamageType"] = str(spec["damageType"])
        ctx.all_ab_defs_for_compat[ab_name] = adef


inject_olden_innate_ab_defs = inject_curated_innate_ab_defs


def _fmt_curated_lua_innate(spec: dict[str, Any]) -> list[str]:
    ab_id = str(spec["abilityName"])
    out = [
        f'\t"{ab_id}"',
        "\t{",
        '\t\t"BaseClass"\t\t\t\t\t\t"ability_lua"',
        f'\t\t"ScriptFile"\t\t\t\t\t"{spec["scriptFile"]}"',
        '\t\t"Innate"\t\t\t\t\t\t"1"',
        f'\t\t"AbilityBehavior"\t\t\t\t"{spec["behavior"]}"',
    ]
    if spec.get("damageType"):
        out.append(f'\t\t"AbilityUnitDamageType"\t\t\t"{spec["damageType"]}"')
    out.extend([
        f'\t\t"AbilityTextureName"\t\t\t"{spec["texture"]}"',
        f'\t\t"MaxLevel"\t\t\t\t\t\t"{int(spec["maxLevel"])}"',
        '\t\t"AbilityValues"',
        "\t\t{",
    ])
    for vk, vv in spec["abilityValues"].items():
        if isinstance(vv, dict):
            out.extend([f'\t\t\t"{vk}"', "\t\t\t{"])
            for sk, sv in vv.items():
                out.append(f'\t\t\t\t"{sk}"\t\t"{sv}"')
            out.append("\t\t\t}")
        else:
            out.append(f'\t\t\t"{vk}"\t\t"{vv}"')
    out.extend([
        "\t\t}",
        "\t}",
        "",
    ])
    return out


def _fmt_datadriven_ability(
    ab_id: str,
    texture: str,
    *,
    not_learnable: bool = False,
    damage_type: str = "",
) -> list[str]:
    beh = "DOTA_ABILITY_BEHAVIOR_PASSIVE | DOTA_ABILITY_BEHAVIOR_HIDDEN"
    if not_learnable:
        beh += " | DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE"
    out = [
        f'\t"{ab_id}"',
        "\t{",
        '\t\t"BaseClass"\t\t\t\t\t\t"ability_datadriven"',
        f'\t\t"AbilityBehavior"\t\t\t\t"{beh}"',
    ]
    if damage_type:
        out.append(f'\t\t"AbilityUnitDamageType"\t\t\t"{damage_type}"')
    out.extend([
        f'\t\t"AbilityTextureName"\t\t\t"{texture}"',
        '\t\t"MaxLevel"\t\t\t\t\t\t"1"',
        "\t}",
        "",
    ])
    return out


def _merge_kv(base: dict[str, Any], patch: dict[str, Any], *, specials: bool = False) -> dict[str, Any]:
    """Merge a partial native special without losing its other level or talent fields."""
    out = dict(base)
    for key, value in patch.items():
        prev = out.get(key)
        if isinstance(prev, dict) and isinstance(value, dict):
            out[key] = _merge_kv(prev, value, specials=key == "AbilityValues")
        elif specials and isinstance(prev, dict):
            out[key] = {**prev, "value": value}
        elif specials and prev is not None and isinstance(value, dict):
            out[key] = {"value": prev, **value}
        else:
            out[key] = value
    return out


def prepare_native_abilities(ctx: CodegenContext) -> None:
    """Resolve inheritance first, then feed the same ranks to Lua, KV and tooltips.

    A special_bonus_unique_* slot without a definition is a talent selector.
    Its value lives on each linked special. Several selectors can modify the
    same special with different operations, including percentage changes.
    """
    from .overhauls import INVOKER_AD_ABILITIES, KEZ_FIXED_KIT_OVERRIDES, NATIVE_HERO_DISABLED_SPECIALS

    targets = ctx.native_ability_targets
    targets.update(("attribute_bonus", "special_bonus_attributes"))
    targets.update(ctx.birth_ability_meta)
    targets.update(INVOKER_AD_ABILITIES)
    targets.update(KEZ_FIXED_KIT_OVERRIDES)
    targets.update(ctx.balance_sections["combat"]["bossAbilityValues"])
    for row in ctx.overhaul_rows:
        targets.add(row["target_ability"])
        targets.update(row["linked_abilities"])
    for row in (*ctx.omg_abilities_data["specs"], *ctx.amon_skills_data["skills"]):
        targets.add(row["abilityName"])
        targets.update(row.get("linkedCompanions", ()))
    for group in ("linkedCompanions", "heroTwinFamilyAbilities"):
        for parent, companions in ctx.omg_overrides_data.get(group, {}).items():
            targets.add(parent)
            targets.update(companions)
    for group in ctx.omg_overrides_data.get("heroBirthNormalizationOverrides", {}).values():
        targets.update(group.values())
    for grants in (ctx.hero_scepter_shard_grants, ctx.parent_to_scepter_shard_companions):
        for spec in grants.values():
            for kind in ("shard", "scepter"):
                targets.update(spec.get(kind, ()))
    for row in ctx.commanders_rows:
        targets.update((row.get("birth_kit_override") or {}).values())
    originals = dict(ctx.all_ab_defs_for_compat)
    for group in (NATIVE_HERO_DISABLED_SPECIALS, PVE_CREEP_PENALTY_OVERRIDES,
                  CREEP_LEVEL_CAP_OVERRIDES, CONFLICT_SCEPTER_SHARD_EXCLUDED_GRANTS):
        targets.update(k for k in group if k in originals)

    inherited: dict[str, dict[str, Any]] = {}

    def resolve(name: str, lineage: tuple[str, ...] = ()) -> dict[str, Any]:
        if name in lineage:
            raise ValueError(f"Native ability KV: recursive inheritance {lineage} -> {name}")
        if name not in originals:
            raise ValueError(f"Native ability KV: missing reachable definition {name!r} from {lineage or 'loadout'}")
        if name not in inherited:
            definition = originals[name]
            parent = definition.get("_base")
            if parent:
                # Defaults from ability_base must never overwrite inherited costs.
                child = ctx.native_ability_sources[name]
                definition = _merge_kv(resolve(parent, (*lineage, name)), child)
            inherited[name] = definition
        return inherited[name]

    pending = sorted(targets)
    issues: list[str] = []
    seen = set()
    while pending:
        name = pending.pop()
        if not name or name in seen or name.startswith(("ot_", "item_")):
            continue
        seen.add(name)
        if name not in originals and (name in ctx.global_ab_kv or name.startswith(("special_bonus_unique_", "ad_special_bonus_unique_"))):
            continue
        if name in ("default_attack", "generic_hidden", "ability_base"):
            continue
        try:
            definition = resolve(name)
            normalized, patch = patch_native_definition(
                name, definition, NATIVE_HERO_DISABLED_SPECIALS.get(name, ()),
            )
        except ValueError as exc:
            issues.append(str(exc))
            continue
        if patch:
            ctx.native_ability_patches[name] = patch
        ctx.all_ab_defs_for_compat[name] = normalized
        linked = {definition.get("LinkedAbility"), definition.get("_base")}
        extra = definition.get("AbilityDraftExtraAbilities")
        if isinstance(extra, dict):
            linked.update(extra)
        for link in sorted(filter(None, linked)):
            if link and link not in seen:
                targets.add(link)
                pending.append(link)

    if issues:
        raise ValueError(f"{len(issues)} invalid native ability fields:\n" + "\n".join(sorted(issues)))

    for name, row in _boss_values(ctx).items():
        definition = ctx.all_ab_defs_for_compat[name]
        values = definition.setdefault("AbilityValues", {})
        for key, value in row.items():
            previous = values.get(key)
            values[key] = {**previous, "value": value} if isinstance(previous, dict) else value
            if key in ("AbilityCharges", "AbilityChargeRestoreTime"):
                definition[key] = value

    # Link Omniknight's Lv10 cast-range talent (`special_bonus_unique_omniknight_2`, +200)
    # onto restored `omniknight_repel` (retail 7.42 links it only to retired `omniknight_martyr`).
    repel_def = ctx.all_ab_defs_for_compat.get("omniknight_repel")
    if isinstance(repel_def, dict):
        cast_range = str(repel_def.get("AbilityCastRange", "500")).strip() or "500"
        repel_cast_block = {
            "value": cast_range,
            "special_bonus_unique_omniknight_2": "+200",
        }
        repel_av = dict(repel_def.get("AbilityValues") or {})
        repel_av["AbilityCastRange"] = repel_cast_block
        repel_def["AbilityValues"] = repel_av
        ctx.native_ability_patches["omniknight_repel"] = _merge_kv(
            ctx.native_ability_patches.get("omniknight_repel", {}),
            {"AbilityValues": {"AbilityCastRange": repel_cast_block}},
        )


def _kv_fields(fields: dict[str, Any], indent: str) -> list[str]:
    lines: list[str] = []
    for key, value in fields.items():
        if isinstance(value, dict):
            lines.extend([f'{indent}"{key}"', indent + "{", *_kv_fields(value, indent + "\t"), indent + "}"])
        else:
            lines.append(f'{indent}"{key}"\t\t"{value}"')
    return lines


def _merge_numeric_overrides(ctx: CodegenContext, lines: list[str]) -> str:
    # Old emitters generate partial override blocks, some before the main loop
    # (Kez, Invoker and native hooks). Fold those last so intentional zeroes,
    # creature flags and per-rank replacements win over inherited defaults.
    overrides = parse_kv1("\n".join(lines) + "\n}\n")["DOTAAbilities"]
    for name, patch in ctx.native_ability_patches.items():
        overrides[name] = _merge_kv(patch, overrides.get(name, {}))
    ctx.emitted_override_count = len(overrides)
    return "\n".join([*lines[:4], *_kv_fields(overrides, "\t"), "}", ""])


def emit_abilities_kv(ctx: CodegenContext) -> None:
    inject_curated_innate_ab_defs(ctx)
    boss_values = _boss_values(ctx)
    merged_ab_defs = ctx.all_ab_defs_for_compat
    candidate_override_abs = ctx.native_ability_targets | set(ctx.top_level_ab_dmg_list) | set(ctx.roster_res["creature_overrides"])
    roster_creature_ovs: dict[str, dict[str, str]] = ctx.roster_res["creature_overrides"]

    curated_innate_kv_lines: list[str] = []
    for o_spec in CURATED_INNATE_KV_SPECS:
        values = ctx.all_ab_defs_for_compat[o_spec["abilityName"]]["AbilityValues"]
        curated_innate_kv_lines.extend(_fmt_curated_lua_innate({**o_spec, "abilityValues": values}))

    ab_custom_lines = [
        "// Auto-generated by scripts/gen_lotus_kv.py — DO NOT EDIT BY HAND",
        '#base "units/npc_abilities_units.kv"',
        '"DOTAAbilities"',
        "{",
        '\t"Version"\t\t"1"',
        "",
        *curated_innate_kv_lines,
        *__import__("tavern.overhauls", fromlist=["format_overhaul_custom_abilities_kv"]).format_overhaul_custom_abilities_kv(ctx),
        *_fmt_datadriven_ability("ot_omg_slot_placeholder", "obsidian_destroyer_astral_imprisonment", not_learnable=True),
        '\t"ot_omg_empty_basic"',
        "\t{",
        '\t\t"BaseClass"\t\t\t\t\t\t"ability_datadriven"',
        '\t\t"AbilityBehavior"\t\t\t\t"DOTA_ABILITY_BEHAVIOR_PASSIVE | DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE"',
        '\t\t"AbilityTextureName"\t\t\t"rubick_empty1"',
        '\t\t"MaxLevel"\t\t\t\t\t\t"0"',
        "\t}",
        "",
        '\t"ot_omg_empty_ult"',
        "\t{",
        '\t\t"BaseClass"\t\t\t\t\t\t"ability_datadriven"',
        '\t\t"AbilityBehavior"\t\t\t\t"DOTA_ABILITY_BEHAVIOR_PASSIVE | DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE"',
        '\t\t"AbilityTextureName"\t\t\t"rubick_empty1"',
        '\t\t"MaxLevel"\t\t\t\t\t\t"0"',
        "\t}",
        "",
        '\t// Preserved native innate for CM027 Puck (`puck_puckish` -> `visage_lurker`) with Visage purged from herolist:',
        '\t"visage_lurker"',
        "\t{",
        '\t\t"AbilityBehavior"\t\t\t\t"DOTA_ABILITY_BEHAVIOR_PASSIVE | DOTA_ABILITY_BEHAVIOR_INNATE_UI | DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE"',
        '\t\t"MaxLevel"\t\t\t\t\t\t"1"',
        '\t\t"Innate"\t\t\t\t\t\t"1"',
        '\t\t"IsBreakable"\t\t\t\t\t"1"',
        '\t\t"AbilityValues"',
        "\t\t{",
        *_kv_fields(extra_values("visage_lurker"), "\t\t\t"),
        "\t\t}",
        "\t}",
        "",
    ]
    abilities_custom_out = ctx.addon_dir / "game" / "scripts" / "npc" / "npc_abilities_custom.txt"
    write_text_if_changed(abilities_custom_out, "\n".join(ab_custom_lines).rstrip() + "\n}\n")
    ctx.abilities_custom_out = abilities_custom_out

    ab_override_lines = [
        "// Auto-generated by scripts/gen_lotus_kv.py — DO NOT EDIT BY HAND",
        '#base "npc_items_override.txt"',
        '"DOTAAbilities"',
        "{",
        "\t// Universal Creature Target Overrides (`ConsideredHero 0`, 0 Vanilla `special_override` Stat/Innate/Shard Mutations)",
    ]

    protected_birth_kit_abs: set[str] = set()
    commander_birth_innates: set[str] = set()
    for h_npc, blay in (ctx.birth_layouts or {}).items():
        if isinstance(blay, dict):
            for bk in ("basic0", "basic1", "basic2", "ult0"):
                bv = str(blay.get(bk, "")).strip()
                if bv:
                    protected_birth_kit_abs.add(bv)
            baked_slots = (ctx.birth_runtime_slots or {}).get(h_npc, {})
            inn_slot = 20 if h_npc == "npc_dota_hero_kez" else 7
            inn = str(baked_slots.get(inn_slot) or blay.get("innate0", "")).strip()
            if inn:
                commander_birth_innates.add(inn)

    innate_override_abs: set[str] = {
        str(sp["abilityName"])
        for sp in ctx.omg_abilities_data.get("specs", [])
        if str(sp.get("category", "")) == "INNATE" and str(sp["abilityName"]) not in protected_birth_kit_abs
    }
    all_native_innate_targets: set[str] = {
        ab for ab in (commander_birth_innates | _BOSS_NATIVE_INNATES | innate_override_abs)
        if not ab.startswith("ot_") and ab != "visage_lurker"
    }

    from .overhauls import (
        INVOKER_AD_ULTIMATES,
        KEZ_FIXED_KIT_OVERRIDES,
        NATIVE_HERO_DISABLED_SPECIALS,
        disabled_hero_values,
        _fmt_override_ability_value_lines,
        format_invoker_ad_override_blocks,
        format_kez_fixed_kit_override_blocks,
        format_overhaul_native_override_blocks,
    )

    ab_override_lines.extend(format_invoker_ad_override_blocks(ctx))
    ab_override_lines.extend(format_kez_fixed_kit_override_blocks(ctx))
    emitted_override_names: set[str] = set(INVOKER_AD_ULTIMATES.keys()) | set(KEZ_FIXED_KIT_OVERRIDES.keys())
    native_oh_lines, native_oh_names = format_overhaul_native_override_blocks(ctx)
    ab_override_lines.extend(native_oh_lines)
    emitted_override_names.update(native_oh_names)
    _SKIP_OVERRIDE_AB_NAMES = frozenset({"Version", "ability_base", "ability_lua", "ability_datadriven"})
    _PASSIVE_HIDDEN_SCEPTER_SHARD_GRANTS = frozenset({
        "dark_seer_normal_punch",
        "furion_curse_of_the_forest",
        "medusa_cold_blooded",
        "zuus_lightning_hands",
    })

    all_override_targets = (
        candidate_override_abs
        | all_native_innate_targets
        | {"chaos_knight_armageddons_flank_end"}
        | set(CONFLICT_SCEPTER_SHARD_EXCLUDED_GRANTS)
        | set(NATIVE_HERO_DISABLED_SPECIALS)
        | set(_PASSIVE_HIDDEN_SCEPTER_SHARD_GRANTS)
    )

    for ab_name in sorted(all_override_targets):
        if (
            ab_name.startswith(("ot_", "item_", "special_bonus_"))
            or ab_name in _SKIP_OVERRIDE_AB_NAMES
            or ab_name in emitted_override_names
        ):
            continue
        adef = ctx.native_ab_defs.get(ab_name) or merged_ab_defs.get(ab_name)
        if not isinstance(adef, dict):
            continue
        tt = str(adef.get("AbilityUnitTargetType", "")).strip()
        tf = str(adef.get("AbilityUnitTargetFlags", "")).strip()
        roster_ov = roster_creature_ovs.get(ab_name)
        if not tt and roster_ov:
            tt = str(roster_ov.get("tt", "")).strip()
        if not tf and roster_ov:
            tf = str(roster_ov.get("tf", "")).strip()
        override_fields: list[str] = []

        emitted_behavior = False
        if ab_name == "chaos_knight_armageddons_flank_end":
            # Prevent Chaos Knight from holding two `Innate "1"` abilities (`Ability7` + `Ability8`).
            override_fields.append('\t\t"Innate"\t\t\t\t\t"0"')
            raw_beh = str(adef.get("AbilityBehavior", ""))
            beh_tokens = [tok for tok in re.split(r"[\s|]+", raw_beh) if tok]
            cleaned_beh: list[str] = []
            for tok in beh_tokens:
                if tok not in cleaned_beh:
                    cleaned_beh.append(tok)
            for req_tok in ("DOTA_ABILITY_BEHAVIOR_HIDDEN", "DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE"):
                if req_tok not in cleaned_beh:
                    cleaned_beh.append(req_tok)
            override_fields.append(f'\t\t"AbilityBehavior"\t\t\t\t"{" | ".join(cleaned_beh)}"')
            emitted_behavior = True
        elif ab_name in all_native_innate_targets:
            override_fields.append('\t\t"Innate"\t\t\t\t\t"1"')
            override_fields.append('\t\t"MaxLevel"\t\t\t\t\t"1"')
            override_fields.append('\t\t"DependentOnAbility"\t\t\t""')
            for scalar_fld in ("AbilityManaCost", "AbilityCooldown"):
                raw_sc = str(adef.get(scalar_fld, "")).strip()
                if len(raw_sc.split()) > 1:
                    override_fields.append(f'\t\t"{scalar_fld}"\t\t\t"{raw_sc.split()[0]}"')
            raw_beh = str(adef.get("AbilityBehavior", ""))
            pipe_tokens = [tok.strip() for tok in raw_beh.split("|") if tok.strip()]
            beh_tokens = [tok for tok in re.split(r"[\s|]+", raw_beh) if tok]
            if ab_name in innate_override_abs:
                if (
                    "DOTA_ABILITY_BEHAVIOR_INNATE_UI" in beh_tokens
                    or "DOTA_ABILITY_BEHAVIOR_FORCE_NO_INNATE_UI" not in pipe_tokens
                    or "DOTA_ABILITY_BEHAVIOR_HIDDEN" not in pipe_tokens
                    or "DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE" not in pipe_tokens
                    or len(pipe_tokens) != len(beh_tokens)
                ):
                    cleaned_beh = []
                    for tok in beh_tokens:
                        if tok == "DOTA_ABILITY_BEHAVIOR_INNATE_UI":
                            continue
                        if tok not in cleaned_beh:
                            cleaned_beh.append(tok)
                    for req_tok in (
                        "DOTA_ABILITY_BEHAVIOR_FORCE_NO_INNATE_UI",
                        "DOTA_ABILITY_BEHAVIOR_HIDDEN",
                        "DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE",
                    ):
                        if req_tok not in cleaned_beh:
                            cleaned_beh.append(req_tok)
                    override_fields.append(f'\t\t"AbilityBehavior"\t\t\t\t"{" | ".join(cleaned_beh)}"')
                    emitted_behavior = True
            elif ab_name in _UNHIDE_NATIVE_BIRTH_INNATES:
                cleaned_beh = []
                for tok in beh_tokens:
                    if tok in ("DOTA_ABILITY_BEHAVIOR_FORCE_NO_INNATE_UI", "DOTA_ABILITY_BEHAVIOR_HIDDEN"):
                        continue
                    if tok not in cleaned_beh:
                        cleaned_beh.append(tok)
                for req_tok in ("DOTA_ABILITY_BEHAVIOR_INNATE_UI", "DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE"):
                    if req_tok not in cleaned_beh:
                        cleaned_beh.append(req_tok)
                override_fields.append(f'\t\t"AbilityBehavior"\t\t\t\t"{" | ".join(cleaned_beh)}"')
                emitted_behavior = True
            elif "DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE" not in pipe_tokens or len(pipe_tokens) != len(beh_tokens):
                cleaned_beh = []
                for tok in beh_tokens:
                    if tok not in cleaned_beh:
                        cleaned_beh.append(tok)
                if "DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE" not in cleaned_beh:
                    cleaned_beh.append("DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE")
                override_fields.append(f'\t\t"AbilityBehavior"\t\t\t\t"{" | ".join(cleaned_beh)}"')
                emitted_behavior = True

        # Keep conflict / overhaul-baked / retired twin & standalone D/F Scepter & Shard sub-abilities suppressed.
        if ab_name in CONFLICT_SCEPTER_SHARD_EXCLUDED_GRANTS:
            override_fields.append('\t\t"IsGrantedByScepter"\t\t\t"0"')
            override_fields.append('\t\t"IsGrantedByShard"\t\t\t"0"')
            if not emitted_behavior:
                raw_beh = str(adef.get("AbilityBehavior", ""))
                beh_tokens = [tok for tok in re.split(r"[\s|]+", raw_beh) if tok]
                cleaned_beh = []
                for tok in beh_tokens:
                    if tok not in cleaned_beh:
                        cleaned_beh.append(tok)
                for req_tok in ("DOTA_ABILITY_BEHAVIOR_HIDDEN", "DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE"):
                    if req_tok not in cleaned_beh:
                        cleaned_beh.append(req_tok)
                override_fields.append(f'\t\t"AbilityBehavior"\t\t\t\t"{" | ".join(cleaned_beh)}"')
                emitted_behavior = True
        elif ab_name in _PASSIVE_HIDDEN_SCEPTER_SHARD_GRANTS and not emitted_behavior:
            # Bucket A passive Scepter/Shard grants remain active at idx >= 6 with zero D/F button.
            if ab_name == "zuus_lightning_hands":
                override_fields.append('\t\t"AbilityBehavior"\t\t\t\t"DOTA_ABILITY_BEHAVIOR_PASSIVE | DOTA_ABILITY_BEHAVIOR_HIDDEN"')
            else:
                raw_beh = str(adef.get("AbilityBehavior", ""))
                beh_tokens = [tok for tok in re.split(r"[\s|]+", raw_beh) if tok]
                cleaned_beh = []
                for tok in beh_tokens:
                    if tok not in cleaned_beh:
                        cleaned_beh.append(tok)
                if "DOTA_ABILITY_BEHAVIOR_HIDDEN" not in cleaned_beh:
                    cleaned_beh.append("DOTA_ABILITY_BEHAVIOR_HIDDEN")
                override_fields.append(f'\t\t"AbilityBehavior"\t\t\t\t"{" | ".join(cleaned_beh)}"')
            emitted_behavior = True

        if ab_name != "enchantress_enchant":
            if ab_name == "terrorblade_sunder":
                override_fields.append('\t\t"AbilityUnitTargetType"\t\t\t"DOTA_UNIT_TARGET_HERO | DOTA_UNIT_TARGET_BASIC"')
            elif ab_name == "vengefulspirit_nether_swap":
                override_fields.append('\t\t"AbilityUnitTargetTeam"\t\t\t"DOTA_UNIT_TARGET_TEAM_BOTH"')
                override_fields.append('\t\t"AbilityUnitTargetType"\t\t\t"DOTA_UNIT_TARGET_HERO | DOTA_UNIT_TARGET_BASIC"')
            elif ab_name == "axe_culling_blade":
                override_fields.append('\t\t"AbilityUnitTargetType"\t\t\t"DOTA_UNIT_TARGET_HERO | DOTA_UNIT_TARGET_BASIC"')
                override_fields.append('\t\t"AbilityUnitTargetFlags"\t\t"DOTA_UNIT_TARGET_FLAG_MAGIC_IMMUNE_ENEMIES"')
            elif (
                "DOTA_UNIT_TARGET_HERO" in tt
                and "DOTA_UNIT_TARGET_BASIC" not in tt
                and "DOTA_UNIT_TARGET_ALL" not in tt
            ):
                override_fields.append(f'\t\t"AbilityUnitTargetType"\t\t\t"{tt} | DOTA_UNIT_TARGET_BASIC"')

            strip_not_ancients = bool(roster_ov and "DOTA_UNIT_TARGET_FLAG_NOT_ANCIENTS" in roster_ov.get("tf", ""))
            if ab_name != "axe_culling_blade" and (
                "DOTA_UNIT_TARGET_FLAG_NOT_CREEP_HERO" in tf
                or (strip_not_ancients and "DOTA_UNIT_TARGET_FLAG_NOT_ANCIENTS" in tf)
            ):
                banned_flags = {"DOTA_UNIT_TARGET_FLAG_NOT_CREEP_HERO"}
                if strip_not_ancients:
                    banned_flags.add("DOTA_UNIT_TARGET_FLAG_NOT_ANCIENTS")
                rem_flags = [tok.strip() for tok in tf.split("|") if tok.strip() and tok.strip() not in banned_flags]
                new_tf = " | ".join(rem_flags) if rem_flags else "DOTA_UNIT_TARGET_FLAG_NONE"
                override_fields.append(f'\t\t"AbilityUnitTargetFlags"\t\t"{new_tf}"')

        # The engine reads charge fields both on the ability and under AbilityValues.
        boss_av = boss_values.get(ab_name, {})
        for key in ("AbilityCharges", "AbilityChargeRestoreTime"):
            if key in boss_av:
                override_fields.append(f'\t\t"{key}"\t\t"{boss_av[key]}"')

        extra_av = _collect_verified_extra_ability_values(ab_name, adef)
        extra_av.update(boss_av)
        extra_av.update(disabled_hero_values(ab_name, adef.get("AbilityValues")))
        if extra_av:
            override_fields.extend(
                _fmt_override_ability_value_lines(extra_av, adef.get("AbilityValues"), ability_name=ab_name)
            )

        if override_fields:
            emitted_override_names.add(ab_name)
            ab_override_lines.append(f'\t"{ab_name}"')
            ab_override_lines.append("\t{")
            ab_override_lines.extend(override_fields)
            ab_override_lines.append("\t}")

    ab_override_text = _merge_numeric_overrides(ctx, ab_override_lines)
    abilities_override_out = ctx.addon_dir / "game" / "scripts" / "npc" / "npc_abilities_override.txt"
    write_text_if_changed(abilities_override_out, ab_override_text)
    ctx.abilities_override_out = abilities_override_out
    _validate_all_innates(ctx)


def _validate_all_innates(ctx: CodegenContext) -> None:
    """Enforce strict vanilla Dota 7.42 MaxLevel 1 non-learnable innate invariants at build time."""
    custom_abs = parse_kv1(ctx.abilities_custom_out.read_text(encoding="utf-8")).get("DOTAAbilities", {})
    override_abs = parse_kv1(ctx.abilities_override_out.read_text(encoding="utf-8")).get("DOTAAbilities", {})
    heroes_custom_path = ctx.addon_dir / "game" / "scripts" / "npc" / "npc_heroes_custom.txt"
    if not heroes_custom_path.is_file():
        raise ValueError(f"Innate validator: expected generated {heroes_custom_path}")
    custom_heroes = parse_kv1(heroes_custom_path.read_text(encoding="utf-8")).get("DOTAHeroes", {})

    def effective_ab(ab_name: str) -> dict[str, Any]:
        eff: dict[str, Any] = {}
        base = ctx.all_ab_defs_for_compat.get(ab_name)
        if isinstance(base, dict):
            eff = _merge_kv(eff, base)
        c_def = custom_abs.get(ab_name)
        if isinstance(c_def, dict):
            eff = _merge_kv(eff, c_def)
        o_def = override_abs.get(ab_name)
        if isinstance(o_def, dict):
            eff = _merge_kv(eff, o_def)
        return eff

    errors: list[str] = []
    required_innates: set[str] = {
        "ot_oracle_prognosticate",
        "ot_ringmaster_dark_carnival_souvenirs",
        *_BOSS_NATIVE_INNATES,
        *(str(spec["abilityName"]) for spec in CURATED_INNATE_KV_SPECS),
    }

    cmd_heroes = sorted({str(r.get("hero_npc") or "").strip() for r in ctx.commanders_rows if r.get("hero_npc")})
    for h_npc in cmd_heroes:
        raw_hero_txt = ctx.hero_kv_cache.get(h_npc)
        if not raw_hero_txt:
            errors.append(f"{h_npc}: missing cached VPK hero KV")
            continue
        vpk_h = parse_kv1(raw_hero_txt).get("DOTAHeroes", {}).get(h_npc, {})
        cust_h = custom_heroes.get(f"{h_npc}_ot", {})
        if not isinstance(cust_h, dict) or not cust_h:
            errors.append(f"{h_npc}: missing {h_npc}_ot in npc_heroes_custom.txt")
            continue
        innate_slots: list[tuple[int, str]] = []
        for slot_i in range(1, 36):
            key = f"Ability{slot_i}"
            if key in cust_h:
                ab_name = str(cust_h.get(key) or "").strip()
            else:
                ab_name = str(vpk_h.get(key, ctx.base_hero_kv.get(key, "")) or "").strip()
            if not ab_name or ab_name == "generic_hidden" or ab_name.startswith("special_bonus_"):
                continue
            eff = effective_ab(ab_name)
            if str(eff.get("Innate", "0")).strip() == "1":
                innate_slots.append((slot_i, ab_name))
        expected_slot = 20 if h_npc == "npc_dota_hero_kez" else 7
        if len(innate_slots) != 1 or innate_slots[0][0] != expected_slot:
            errors.append(
                f"{h_npc}: expected strictly 1 effective Innate '1' ability at Ability{expected_slot}, got {innate_slots}"
            )
        else:
            required_innates.add(innate_slots[0][1])

    for ab_name in sorted(required_innates):
        eff = effective_ab(ab_name)
        if not eff:
            errors.append(f"{ab_name}: missing effective ability definition")
            continue
        if str(eff.get("Innate", "")).strip() != "1":
            errors.append(f"{ab_name}: effective Innate must be '1', got {eff.get('Innate')!r}")
        if str(eff.get("MaxLevel", "")).strip() != "1":
            errors.append(f"{ab_name}: effective MaxLevel must be '1', got {eff.get('MaxLevel')!r}")
        raw_beh = str(eff.get("AbilityBehavior", "")).strip()
        pipe_tokens = [tok.strip() for tok in raw_beh.split("|") if tok.strip()]
        ws_tokens = [tok for tok in re.split(r"[\s|]+", raw_beh) if tok]
        if "DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE" not in ws_tokens or "DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE" not in pipe_tokens:
            errors.append(f"{ab_name}: effective AbilityBehavior lacks clean DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE ({raw_beh!r})")
        dep = str(eff.get("DependentOnAbility", "")).strip()
        if dep:
            errors.append(f"{ab_name}: innate must not set DependentOnAbility ({dep!r})")
        for fld in ("AbilityCooldown", "AbilityManaCost", "AbilityManacost"):
            raw_v = str(eff.get(fld, "")).strip()
            if len(raw_v.split()) > 1:
                errors.append(f"{ab_name}: MaxLevel 1 innate has multi-rank {fld}={raw_v!r}")
        av = eff.get("AbilityValues")
        if isinstance(av, dict):
            for vk, vv in av.items():
                if str(vk).startswith(("special_bonus_", "ad_special_bonus_")):
                    continue
                val_s = str(vv.get("value", "") if isinstance(vv, dict) else vv).strip()
                if len(val_s.split()) > 1:
                    errors.append(f"{ab_name}.AbilityValues.{vk}: MaxLevel 1 innate has multi-rank value {val_s!r}")

    for sp in (ctx.omg_abilities_data or {}).get("specs", []):
        if str(sp.get("category", "")) == "INNATE" and int(sp.get("maxLevel", 0)) != 1:
            errors.append(
                f"data/omg/abilities.json: INNATE {sp.get('abilityName')!r} has maxLevel={sp.get('maxLevel')!r}, expected 1"
            )

    if errors:
        raise ValueError(
            f"Innate contract validation failed ({len(errors)} violation(s)):\n" + "\n".join(f"  - {e}" for e in errors)
        )
