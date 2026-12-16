"""Hero Ability Overhaul System (`data/balance/ability_overhauls.json`) codegen."""

from __future__ import annotations

import math
from pathlib import Path
import re
import struct
import tomllib
from typing import Any

from codegen_common import load_jsonl, ts_num, ts_str, write_text_if_changed
from roster.ability_pfx_overrides import resolve_commander_ability_pfx_plan

from .ability_units import extra_values, hook_values, present_ability_value
from .context import CodegenContext, extract_kv_nums, parse_kv1
from .numeric_scale import decimal_text, exact
from .hero_catalogs import load_ability_overhauls
from .hero_tooltips import effect_catalog_ts, load_hero_text, native_base

# Per-ability keys only. Values such as strength_damage and debuff-only
# vulnerabilities must continue to use their normal rank and talent values.
# These overrides also apply to native abilities reached via companions,
# draft copies, illusions and enemy loadouts.
NATIVE_HERO_DISABLED_SPECIALS: dict[str, tuple[str, ...]] = {
    "abaddon_frostmourne": ("curse_attack_speed", "curse_self_attack_speed"),
    "abyssal_underlord_atrophy_aura": ("bonus_damage_from_creep", "bonus_damage_from_hero", "bonus_shared_by_allies_pct"),
    "arc_warden_magnetic_field": ("attack_speed_bonus", "evasion_chance"),
    "axe_berserkers_call": ("bonus_armor",),
    "axe_culling_blade": ("speed_bonus", "armor_bonus", "armor_per_stack"),
    "bane_nightmare": ("bonus_attack_speed",),
    "bloodseeker_bloodrage": ("spell_amp", "attack_speed", "base_damage_amp"),
    "bloodseeker_thirst": ("bonus_movement_speed", "active_movement_speed"),
    "bounty_hunter_wind_walk": ("bonus_move_speed_pct",),
    "brewmaster_drunken_brawler": ("brewed_up_bonus",),
    "bristleback_warpath": ("damage_per_stack", "aspd_per_stack", "move_speed_per_stack"),
    "broodmother_insatiable_hunger": ("bonus_damage", "lifesteal_pct", "bat_bonus"),
    "broodmother_spin_web": ("bonus_movespeed",),
    "centaur_double_edge": ("shard_str_pct",),
    "centaur_stampede": ("damage_reduction",),
    "chen_penitence": ("bonus_movement_speed", "bonus_attack_speed", "self_attack_range_bonus"),
    "clinkz_death_pact": ("health_gain",),
    "clinkz_strafe": ("attack_speed_bonus", "attack_range_bonus"),
    "clinkz_wind_walk": ("move_speed_bonus_pct",),
    "dark_seer_ion_shell": ("bonus_health",),
    "dark_seer_surge": ("speed_boost",),
    "dark_willow_shadow_realm": ("attack_range_bonus",),
    "dawnbreaker_fire_wreath": ("movespeed_bonus_self_max", "movespeed_bonus_ally_max"),
    "dazzle_innate_weave": ("affects_allies", "ally_multiplier", "heal_amplification_pct"),
    "dazzle_shallow_grave": ("heal_amplify", "attack_speed_per_missing_health"),
    "death_prophet_witchcraft": ("movement_speed_pct",),
    "doom_bringer_devour": ("bonus_spell_amp_pct",),
    "doom_bringer_scorched_earth": ("bonus_health_regen", "bonus_movement_speed_pct"),
    "dragon_knight_elder_dragon_form": ("bonus_movement_speed", "bonus_attack_range", "bonus_ability_cast_range", "bonus_attack_damage", "magic_resistance"),
    "drow_ranger_glacier": ("attack_range_bonus",),
    "drow_ranger_wave_of_silence": ("bonus_movespeed",),
    "earth_spirit_stone_caller": ("attack_damage_per_stone", "attack_damage_per_stone_used"),
    "elder_titan_ancestral_spirit": ("move_pct_creeps", "move_pct_heroes", "damage_creeps", "damage_heroes", "armor_creeps", "armor_heroes"),
    "faceless_void_time_zone": ("bonus_attack_speed", "bonus_move_speed"),
    "hoodwink_scurry": ("movement_speed_pct",),
    "huskar_berserkers_blood": ("maximum_attack_speed", "maximum_health_regen", "maximum_magic_resist"),
    "invoker_alacrity": ("bonus_attack_speed", "bonus_damage", "bonus_attack_range"),
    "invoker_exort": ("intelligence_bonus", "bonus_damage_per_instance"),
    "invoker_quas": ("strength_bonus", "hp_regen_per_instance"),
    "invoker_wex": ("agility_bonus", "move_speed_per_instance", "attack_speed_per_instance"),
    "keeper_of_the_light_spirit_form": ("movement_speed", "cast_range"),
    "kez_ravens_veil": ("bonus_ms",),
    "kez_switch_weapons": ("katana_swap_bonus_damage", "sai_swap_bonus_movement_speed"),
    "legion_commander_duel": ("reward_damage",),
    "legion_commander_overwhelming_odds": ("bonus_armor_heroes", "bonus_armor_creeps", "bonus_attack_speed_creeps", "bonus_attack_speed"),
    "legion_commander_press_the_attack": ("move_speed", "hp_regen"),
    "life_stealer_infest": ("bonus_health", "bonus_movement_speed"),
    "life_stealer_open_wounds": ("attack_speed_on_target",),
    "life_stealer_rage": ("movespeed_bonus", "bonus_armor", "status_resist", "magic_resist"),
    "lina_fiery_soul": ("bonus_spell_damage", "fiery_soul_attack_speed_bonus", "fiery_soul_move_speed_bonus"),
    "lina_flame_cloak": ("spell_amp", "magic_resistance"),
    "lion_finger_of_death": ("punch_bonus_movespeed", "punch_bonus_damage_base"),
    "lion_mana_drain": ("movespeed_bonus_when_empty_pct",),
    "lone_druid_savage_roar": ("bonus_speed", "shard_attack_speed"),
    "lone_druid_true_form": ("bonus_armor", "bonus_attack_damage", "attack_speed_pct"),
    "luna_lunar_orbit": ("bonus_movement_speed",),
    "lycan_shapeshift": ("bonus_night_vision", "health_bonus"),
    "magnataur_empower": ("bonus_damage_pct", "self_multiplier_bonus_per_stack"),
    "magnataur_reverse_polarity": ("stats_per_stack",),
    "marci_unleash": ("bonus_movespeed",),
    "meepo_megameepo": ("stats_pct",),
    "mirana_invis": ("bonus_movement_speed", "evasion"),
    "mirana_solar_flare": ("max_attack_speed_increase", "evasion"),
    "monkey_king_jingu_mastery": ("bonus_damage", "lifesteal"),
    "monkey_king_wukongs_command": ("bonus_armor",),
    "necrolyte_reapers_scythe": ("hp_per_kill", "mana_per_kill"),
    "nevermore_dark_lord": ("bonus_armor_per_stack",),
    "nevermore_frenzy": ("bonus_attack_speed", "bonus_move_speed"),
    "nevermore_necromastery": ("necromastery_damage_per_soul", "attack_range_bonus"),
    "night_stalker_darkness": ("bonus_damage",),
    "night_stalker_hunter_in_the_night": ("bonus_movement_speed_pct_night", "bonus_attack_speed_night", "bonus_status_resist_night"),
    "nyx_assassin_vendetta": ("movement_speed", "health_regen_rate_scepter", "mana_regen_rate_scepter", "free_pathing_movement_speed_bonus", "attack_range_bonus"),
    "obsidian_destroyer_equilibrium": ("mana_as_ms",),
    "ogre_magi_bloodlust": ("bonus_movement_speed", "bonus_attack_speed", "self_bonus"),
    "omniknight_angelic_flight": ("movement_speed", "hp_regen"),
    "omniknight_degen_aura": ("bonus_damage_per_stack",),
    "omniknight_guardian_angel": ("heal_and_regen_amp",),
    "omniknight_repel": ("bonus_str", "status_resistance", "hp_regen"),
    "oracle_diviners_deck": ("spell_amplification", "int_bonus_pct"),
    "oracle_false_promise": ("bonus_armor",),
    "phantom_assassin_blur": ("active_movespeed_bonus",),
    "phantom_assassin_phantom_strike": ("bonus_attack_speed",),
    "phantom_lancer_phantom_edge": ("bonus_agility", "evasion"),
    "primal_beast_uproar": ("bonus_damage_per_stack", "roared_bonus_attack_speed", "roared_bonus_armor"),
    "pudge_dismember": ("gluttony_strength_bonus",),
    "pudge_flesh_heap": (),
    "pugna_decrepify": ("bonus_heal_amp_pct_allies", "bonus_movement_speed_allies"),
    "pugna_life_drain": ("spell_amp_drain_rate", "spell_amp_drain_rate_ward", "spell_amp_drain_max", "max_spell_amp_drain_pct"),
    "rattletrap_overclocking": ("bonus_movement_speed", "bonus_attack_speed", "bonus_armor_pct"),
    "rattletrap_power_cogs": ("bonus_armor",),
    "razor_static_link": ("drain_rate", "attack_speed_factor", "move_speed_factor"),
    "ringmaster_strongman_tonic": ("strength_bonus_base", "strength_bonus_per_level"),
    "shadow_demon_soul_catcher": ("bonus_spell_amp",),
    "shredder_reactive_armor": ("bonus_armor", "bonus_hp_regen"),
    "silencer_brain_drain": ("permanent_int_steal_amount", "silenced_bonus_int_steal_amount"),
    "silencer_glaives_of_wisdom": ("int_steal",),
    "slardar_amplify_damage": ("has_self_buff",),
    "slardar_sprint": ("bonus_speed",),
    "slark_saltwater_shiv": ("health_rest_steal", "regen_steal", "ms_steal"),
    "slark_fish_bait": ("attack_speed",),
    "slark_shadow_dance": ("bonus_movement_speed", "bonus_regen", "attack_speed"),
    "sniper_take_aim": ("active_attack_range_bonus", "attack_speed"),
    "spirit_breaker_bulldoze": ("movement_speed", "status_resistance"),
    "spirit_breaker_empowering_haste": ("bonus_movespeed_pct_extra",),
    "spirit_breaker_greater_bash": ("bonus_movespeed_pct",),
    "storm_spirit_overload": ("shard_attack_speed_bonus",),
    "sven_gods_strength": ("gods_strength_damage", "bonus_slow_resistance"),
    "sven_warcry": ("movespeed", "bonus_armor", "base_barrier_amount"),
    "templar_assassin_refraction": ("bonus_damage", "bonus_damage_per_instance_burn"),
    "templar_assassin_meld": ("bonus_armor",),
    "terrorblade_demon_zeal": ("berserk_bonus_attack_speed", "berserk_bonus_movement_speed"),
    "terrorblade_metamorphosis": ("bonus_damage",),
    "tidehunter_kraken_shell": ("bonus_reduction_per_kill",),
    "tinker_eureka": ("max_cdr",),
    "treant_overgrowth": ("strength_bonus",),
    "treant_super_bloom": ("strength_bonus",),
    "troll_warlord_battle_trance": ("attack_speed", "attack_speed_share_percent", "movement_speed", "status_resistance"),
    "troll_warlord_berserkers_rage": ("bonus_move_speed", "bonus_armor"),
    "troll_warlord_fervor": ("attack_speed", "armor_per_stack"),
    "troll_warlord_rampage": ("attack_speed", "status_resistance"),
    "troll_warlord_switch_stance": ("armor_per_interval",),
    "tusk_drinking_buddies": ("movespeed_bonus", "armor_bonus"),
    "undying_decay": ("str_steal",),
    "undying_flesh_golem": ("str_percentage", "movement_bonus"),
    "ursa_enrage": ("damage_reduction", "status_resistance", "damage_increase"),
    "ursa_overpower": ("attack_speed_bonus_pct", "slow_resist"),
    "vengefulspirit_retribution": ("bonus_damage",),
    "visage_silent_as_the_grave": ("movespeed_bonus", "bonus_damage"),
    "windrunner_windrun": ("movespeed_bonus_pct",),
    "winter_wyvern_arctic_burn": ("attack_range_bonus",),
    "wisp_overcharge": ("bonus_spell_amp", "bonus_attack_speed", "bonus_armor", "bonus_mres", "hp_regen", "spell_lifesteal"),
}


def disabled_hero_values(ability: str, values: Any) -> dict[str, str]:
    if not isinstance(values, dict):
        return {}
    return {k: "0" for k in NATIVE_HERO_DISABLED_SPECIALS.get(ability, ()) if k in values}


INVOKER_AD_ABILITIES: tuple[str, ...] = (
    "invoker_cold_snap_ad",
    "invoker_forge_spirit_ad",
    "invoker_deafening_blast_ad",
)

_INVOKER_AD_OWNER_HERO: dict[str, str] = {
    "invoker_cold_snap_ad": "npc_dota_hero_bounty_hunter",
    "invoker_deafening_blast_ad": "npc_dota_hero_bounty_hunter",
    "invoker_forge_spirit_ad": "npc_dota_hero_enigma",
}

INVOKER_AD_ULTIMATES: dict[str, dict[str, str]] = {
    "invoker_deafening_blast_ad": {
        "AbilityCooldown": "36 32 28",
        "AbilityManaCost": extra_values("invoker_deafening_blast_ad")["AbilityManaCost"],
    },
}

INVOKER_AD_ULT_VAL_OVERRIDES: dict[str, dict[str, str]] = {
    "invoker_deafening_blast_ad": {
        "damage": extra_values("invoker_deafening_blast_ad")["damage"],
        "knockback_duration": "1.3 1.6 1.9",
        "disarm_duration": "2.5 3.5 4.5",
        "radial_count": "12",
    },
}

# Shared by the native tooltip and the compact Panorama ability catalog.
MARCI_THROW_DESC_ZH = (
    "将举起的敌人投向目标点。落地对 %landing_radius% 码内的敌人造成 %impact_damage% 点魔法伤害，"
    "每投出 1 人增加 %bonus_dmg_per_thrown_unit% 点。减速 %movement_slow_pct%%%，持续 %debuff_duration% 秒。"
)
DEAFENING_BLAST_DESC_ZH = (
    f"向四周发出 {INVOKER_AD_ULT_VAL_OVERRIDES['invoker_deafening_blast_ad']['radial_count']} 道声波，"
    "对沿途敌人造成魔法伤害，击退并缴械。"
)

KEZ_SWITCH_WEAPONS_PASSIVE_BEHAVIOR = (
    "DOTA_ABILITY_BEHAVIOR_PASSIVE | DOTA_ABILITY_BEHAVIOR_HIDDEN "
    "| DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE | DOTA_ABILITY_BEHAVIOR_FORCE_NO_INNATE_UI"
)

KEZ_FIXED_KIT_OVERRIDES: dict[str, dict[str, dict[str, str]]] = {
    "kez_falcon_rush": {
        "top": {
            "AbilityBehavior": (
                "DOTA_ABILITY_BEHAVIOR_NO_TARGET | DOTA_ABILITY_BEHAVIOR_IMMEDIATE "
                "| DOTA_ABILITY_BEHAVIOR_IGNORE_BACKSWING | DOTA_ABILITY_BEHAVIOR_SHOW_IN_GUIDES"
            ),
            "LinkedAbility": "",
        },
        "vals": {},
    },
    "kez_talon_toss": {
        "top": {
            "AbilityBehavior": (
                "DOTA_ABILITY_BEHAVIOR_UNIT_TARGET | DOTA_ABILITY_BEHAVIOR_AOE "
                "| DOTA_ABILITY_BEHAVIOR_IGNORE_BACKSWING | DOTA_ABILITY_BEHAVIOR_SHOW_IN_GUIDES"
            ),
            "LinkedAbility": "",
        },
        "vals": {},
    },
    "kez_shodo_sai": {
        "top": {
            "AbilityBehavior": (
                "DOTA_ABILITY_BEHAVIOR_POINT | DOTA_ABILITY_BEHAVIOR_IMMEDIATE "
                "| DOTA_ABILITY_BEHAVIOR_IGNORE_BACKSWING | DOTA_ABILITY_BEHAVIOR_DONT_CANCEL_MOVEMENT "
                "| DOTA_ABILITY_BEHAVIOR_SHOW_IN_GUIDES"
            ),
            "LinkedAbility": "",
        },
        "vals": {
            "parry_only_heroes": "0",
        },
    },
    "kez_ravens_veil": {
        "top": {
            "AbilityBehavior": (
                "DOTA_ABILITY_BEHAVIOR_NO_TARGET | DOTA_ABILITY_BEHAVIOR_IGNORE_BACKSWING "
                "| DOTA_ABILITY_BEHAVIOR_SHOW_IN_GUIDES"
            ),
            "AbilityUnitTargetType": "DOTA_UNIT_TARGET_HERO | DOTA_UNIT_TARGET_BASIC",
            "LinkedAbility": "",
        },
        "vals": {
            "mark_only_heroes": "0",
        },
    },
    "kez_echo_slash": {
        "top": {
            "LinkedAbility": "",
        },
        "vals": {},
    },
    "kez_grappling_claw": {
        "top": {
            "LinkedAbility": "",
        },
        "vals": {},
    },
    "kez_kazurai_katana": {
        "top": {
            "LinkedAbility": "",
        },
        "vals": {},
    },
    "kez_raptor_dance": {
        "top": {
            "LinkedAbility": "",
        },
        "vals": {
            "lifesteal_from_creeps": "100",
        },
    },
    "bounty_hunter_wind_walk_ally": {
        "top": {
            "IsGrantedByShard": "0",
            "AbilityBehavior": (
                "DOTA_ABILITY_BEHAVIOR_UNIT_TARGET | DOTA_ABILITY_BEHAVIOR_HIDDEN "
                "| DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE"
            ),
        },
        "vals": {},
    },
    "riki_poison_dart": {
        "top": {
            "IsGrantedByShard": "0",
            "AbilityBehavior": (
                "DOTA_ABILITY_BEHAVIOR_UNIT_TARGET | DOTA_ABILITY_BEHAVIOR_HIDDEN "
                "| DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE"
            ),
        },
        "vals": {},
    },
}

_PCT_TOKEN_RE = re.compile(r"%([a-zA-Z_][a-zA-Z0-9_]*)%")
_DOTA_LOC_PCT_SCAN_RE = re.compile(
    r"%%"
    r"|%-?[df]MODIFIER_PROPERTY_[A-Z0-9_]+%"
    r"|%([a-zA-Z_][a-zA-Z0-9_]*)%"
    r"|%"
)


def _escape_literal_pct_for_dota_loc(text: str, valid_keys: set[str] | None = None) -> str:
    """Escape any standalone literal `%` as `%%` while preserving `%%`, valid `%key%` tokens, and `MODIFIER_PROPERTY` tokens."""
    if "%" not in text:
        return text
    vk = valid_keys or set()

    def _rep(m: re.Match[str]) -> str:
        tok = m.group(0)
        if tok == "%%":
            return "%%"
        if len(tok) > 1:
            g1 = m.group(1)
            if g1 is None:
                return tok
            if g1 in vk:
                return tok
            raise ValueError(f"Unknown ability placeholder %{g1}% in {text!r}")
        return "%%"

    return _DOTA_LOC_PCT_SCAN_RE.sub(_rep, text)
_AD_OMG_SUFFIX_RE = re.compile(r"\s*(?:（OMG）|\(OMG\)|\(AD\)|（AD）)\s*$")
_AOE_INCREASE_EXACT_KEYS: frozenset[str] = frozenset({
    "radius",
    "start_width",
    "end_width",
    "pinball_width",
    "cone_distance",
})
_AOE_INCREASE_EXCLUDE_KEYS: frozenset[str] = frozenset({
    "search_radius",
    "ally_latch_search_radius",
    "hero_search_radius",
})


def _is_aoe_increase_key(key: str) -> bool:
    kl = key.lower()
    if kl in _AOE_INCREASE_EXCLUDE_KEYS:
        return False
    return kl in _AOE_INCREASE_EXACT_KEYS or kl.endswith("_radius")


def _wrap_aoe_ability_value(key: str, val_s: str) -> str | dict[str, str]:
    if _is_aoe_increase_key(key):
        return {"value": val_s, "affected_by_aoe_increase": "1"}
    return val_s

def _strip_ad_omg_suffix(s: str) -> str:
    return _AD_OMG_SUFFIX_RE.sub("", s).strip()


def _fmt_kv_scalar(val: Any) -> str:
    if isinstance(val, bool):
        return "1" if val else "0"
    if isinstance(val, int):
        return str(val)
    if isinstance(val, float):
        return decimal_text(val)
    if isinstance(val, (list, tuple)):
        return " ".join(_fmt_kv_scalar(x) for x in val)
    return str(val).strip()


def _parse_val_nums(val: Any) -> int | float | list[float]:
    if isinstance(val, dict):
        val = val.get("value", 0)
    if isinstance(val, bool):
        return 1 if val else 0
    if isinstance(val, (int, float)):
        return int(val) if isinstance(val, float) and val.is_integer() else val
    nums = extract_kv_nums(_fmt_kv_scalar(val))
    if not nums:
        return 0
    if len(nums) == 1:
        v = nums[0]
        return int(v) if float(v).is_integer() else float(v)
    return [int(x) if float(x).is_integer() else float(x) for x in nums]


def _ensure_behavior_token(raw_beh: str, req_token: str) -> str:
    toks = [t for t in re.split(r"[\s|]+", raw_beh) if t]
    dedup: list[str] = []
    for t in toks:
        if t not in dedup:
            dedup.append(t)
    if req_token not in dedup:
        dedup.append(req_token)
    return " | ".join(dedup)


def _record_native_projections(projections: dict[int | float, float], owner: str,
                               parsed: int | float | list[float]) -> None:
    """Keep distinct source amounts even when they share one C++ float."""
    for value in parsed if isinstance(parsed, list) else (parsed,):
        try:
            narrowed, = struct.unpack("f", struct.pack("f", value))
        except (OverflowError, struct.error) as exc:
            raise ValueError(f"{owner}: {value!r} cannot be represented in native KV") from exc
        if not math.isfinite(narrowed) or (value and not narrowed):
            raise ValueError(f"{owner}: {value!r} would overflow or underflow a native KV float")
        if narrowed != value:
            projections[value] = narrowed


def _extract_flat_vpk_ability_values(adef: dict[str, Any] | None) -> dict[str, str]:
    out: dict[str, str] = {}
    if not isinstance(adef, dict):
        return out
    av = adef.get("AbilityValues")
    if isinstance(av, dict):
        for k, v in av.items():
            ks = str(k).strip()
            if not ks or ks.startswith("special_bonus"):
                continue
            if isinstance(v, dict):
                if "value" in v and not isinstance(v["value"], dict):
                    s = _fmt_kv_scalar(v["value"])
                    if s:
                        out[ks] = s
            elif isinstance(v, (str, int, float)):
                s = _fmt_kv_scalar(v)
                if s:
                    out[ks] = s
    return out


def _rescale_4_rank_str_to_3(raw: str) -> str | None:
    toks = str(raw).strip().split()
    if len(toks) != 4:
        return None
    try:
        vals = [exact(t) for t in toks]
    except ValueError:
        return None
    mid = (vals[1] + vals[2]) / 2
    return " ".join(decimal_text(x) for x in (vals[0], mid, vals[3]))


def _extrapolate_3_rank_str_to_4(raw: str) -> str | None:
    toks = str(raw).strip().split()
    if len(toks) != 3:
        return None
    try:
        vals = [exact(t) for t in toks]
    except ValueError:
        return None
    v4 = vals[2] + (vals[2] - vals[1])
    if all(v >= 0 for v in vals) and v4 < 0:
        v4 = 0.0
    v4_str = decimal_text(v4)
    return " ".join((toks[0], toks[1], toks[2], v4_str))


def _apply_overhaul_kv_val_rules(
    tgt_ab: str,
    merged_vals: dict[str, str],
    raw_vpk_av: dict[str, Any] | None,
    bonus_max_level: int,
) -> None:
    if "mortimer_min_range_override" in merged_vals:
        merged_vals["min_range"] = merged_vals["mortimer_min_range_override"]
    if bonus_max_level <= 0 or not isinstance(raw_vpk_av, dict):
        return
    skip_keys = {
        "AbilityCooldown",
        "AbilityCastRange",
        "AbilityCharges",
        "AbilityChargeRestoreTime",
        "AbilityManaCost",
    }
    for vk, raw_entry in raw_vpk_av.items():
        vks = str(vk).strip()
        if not vks or vks.startswith("special_bonus") or vks in skip_keys or vks in merged_vals:
            continue
        raw_val = raw_entry.get("value") if isinstance(raw_entry, dict) else raw_entry
        if raw_val is None or isinstance(raw_val, dict):
            continue
        ext = _extrapolate_3_rank_str_to_4(str(raw_val))
        if ext is not None:
            merged_vals[vks] = ext


def _rescale_invoker_ult_ability_values(
    raw_av: dict[str, Any],
    explicit_ovs: dict[str, str],
) -> tuple[dict[str, Any], dict[str, str]]:
    """Return `(updated_av_dict, kv_override_values)` with all 4-rank VPK values rescaled cleanly to 3 ranks."""
    updated_av: dict[str, Any] = {}
    ov_flat: dict[str, str] = {}
    for k, v in raw_av.items():
        ks = str(k).strip()
        if isinstance(v, dict):
            sub = dict(v)
            if "value" in sub and not isinstance(sub["value"], dict):
                rescaled = _rescale_4_rank_str_to_3(str(sub["value"]))
                if rescaled is not None:
                    sub["value"] = rescaled
                    ov_flat[ks] = rescaled
            updated_av[ks] = sub
        elif isinstance(v, (str, int, float)):
            rescaled = _rescale_4_rank_str_to_3(str(v))
            if rescaled is not None:
                updated_av[ks] = rescaled
                ov_flat[ks] = rescaled
            else:
                updated_av[ks] = v
        else:
            updated_av[ks] = v

    for ok, ov in explicit_ovs.items():
        ov_flat[ok] = ov
        prev = updated_av.get(ok)
        if isinstance(prev, dict):
            sub = dict(prev)
            sub["value"] = ov
            updated_av[ok] = sub
        else:
            updated_av[ok] = ov
    return updated_av, ov_flat


def load_overhaul_specs(ctx: CodegenContext) -> None:
    ctx.overhaul_rows = load_ability_overhauls(ctx.data_dir)
    load_hero_text(ctx, NATIVE_HERO_DISABLED_SPECIALS)
    for row in ctx.overhaul_rows:
        for language in ("zh", "en"):
            for text in row[language]:
                if not isinstance(text, str) or not text.strip():
                    raise ValueError(f"{row['id']}.{language} requires a title and description")
                unknown = set(_PCT_TOKEN_RE.findall(text)) - row["vals"].keys()
                if unknown:
                    raise ValueError(f"{row['id']}.{language} unknown tooltip fields {sorted(unknown)}")
                if "%" in _PCT_TOKEN_RE.sub("", text).replace("%%", ""):
                    raise ValueError(f"{row['id']}.{language} requires %key% for values and %% for a literal percent")
        for extra_field in ("scepter_zh", "scepter_en", "shard_zh", "shard_en"):
            extra_text = row.get(extra_field)
            if not extra_text:
                continue
            if not isinstance(extra_text, str) or not extra_text.strip():
                raise ValueError(f"{row['id']}.{extra_field} must be a non-empty string when present")
            unknown = set(_PCT_TOKEN_RE.findall(extra_text)) - row["vals"].keys()
            if unknown:
                raise ValueError(f"{row['id']}.{extra_field} unknown tooltip fields {sorted(unknown)}")
            if "%" in _PCT_TOKEN_RE.sub("", extra_text).replace("%%", ""):
                raise ValueError(f"{row['id']}.{extra_field} requires %key% for values and %% for a literal percent")


def _resolve_base_texture_for_ability(ctx: CodegenContext, ab_name: str) -> str:
    if ab_name.endswith("_ad"):
        stem = ab_name[:-3]
        if f"panorama/images/spellicons/{stem}_png.vtex_c" in ctx.pak:
            return stem
    if f"panorama/images/spellicons/{ab_name}_png.vtex_c" in ctx.pak:
        return ab_name
    adef = ctx.all_ab_defs_for_compat.get(ab_name, {})
    tex = str(adef.get("AbilityTextureName", "")).strip() if isinstance(adef, dict) else ""
    if tex and f"panorama/images/spellicons/{tex}_png.vtex_c" in ctx.pak:
        return tex
    if ab_name == "oracle_prognosticate" and "panorama/images/spellicons/oracle_false_promise_png.vtex_c" in ctx.pak:
        return "oracle_false_promise"
    return "rubick_arcane_supremacy"


_NON_PIERCING_PHYS_PURE_OT_ABS: frozenset[str] = frozenset()


def _build_overhaul_custom_ab_def(ctx: CodegenContext, row: dict[str, Any]) -> dict[str, Any]:
    tgt_ab = str(row["target_ability"])
    rt_ab = str(row["runtime_ability"])
    base_def = ctx.all_ab_defs_for_compat.get(tgt_ab, {})
    if not isinstance(base_def, dict):
        base_def = {}
    base_parent_name = str(base_def.get("_base", "")).strip()
    parent_def = ctx.all_ab_defs_for_compat.get(base_parent_name, {}) if base_parent_name else {}
    if not isinstance(parent_def, dict):
        parent_def = {}

    raw_vals = row.get("vals") or {}
    has_radius_key = "radius" in raw_vals
    merged_vals: dict[str, Any] = {}
    for vk, vv in raw_vals.items():
        k_str = str(vk)
        if isinstance(vv, dict):
            norm_dict = {str(dk): _fmt_kv_scalar(dv) for dk, dv in vv.items()}
            if _is_aoe_increase_key(k_str):
                norm_dict["affected_by_aoe_increase"] = "1"
            merged_vals[k_str] = norm_dict
        else:
            merged_vals[k_str] = _wrap_aoe_ability_value(k_str, _fmt_kv_scalar(vv))

    explicit_tex = str(row.get("texture") or "").strip()
    if explicit_tex:
        tex = explicit_tex
    else:
        tex = _resolve_base_texture_for_ability(ctx, tgt_ab)
    beh = str(row.get("behavior") or base_def.get("AbilityBehavior") or parent_def.get("AbilityBehavior") or "DOTA_ABILITY_BEHAVIOR_NO_TARGET")
    is_innate_overhaul = (
        row.get("birth_slot") == "innate0"
        or (
            "birth_slot" not in row
            and (
                str(base_def.get("Innate", "0")) == "1"
                or str(parent_def.get("Innate", "0")) == "1"
                or "DOTA_ABILITY_BEHAVIOR_INNATE_UI" in beh
            )
        )
    )
    if is_innate_overhaul:
        beh = _ensure_behavior_token(beh, "DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE")
    is_pure_passive = (
        "DOTA_ABILITY_BEHAVIOR_PASSIVE" in beh
        and "DOTA_ABILITY_BEHAVIOR_NO_TARGET" not in beh
        and "DOTA_ABILITY_BEHAVIOR_POINT" not in beh
        and "DOTA_ABILITY_BEHAVIOR_UNIT_TARGET" not in beh
        and "DOTA_ABILITY_BEHAVIOR_TOGGLE" not in beh
        and "DOTA_ABILITY_BEHAVIOR_ATTACK" not in beh
    )
    is_pure_no_target = (
        "DOTA_ABILITY_BEHAVIOR_NO_TARGET" in beh
        and "DOTA_ABILITY_BEHAVIOR_POINT" not in beh
        and "DOTA_ABILITY_BEHAVIOR_UNIT_TARGET" not in beh
        and "DOTA_ABILITY_BEHAVIOR_AOE" not in beh
    )
    strip_target_and_range = is_pure_passive or is_pure_no_target

    is_lv1_ult = int(row.get("unlock_level", 0)) == 1
    is_scepter_1rank = rt_ab == "ot_bloodseeker_blood_mist"
    base_type = str(base_def.get("AbilityType") or parent_def.get("AbilityType") or "")
    is_ult = is_lv1_ult or ("ULTIMATE" in base_type)
    if is_lv1_ult:
        max_lvl = 4
    elif is_scepter_1rank or is_innate_overhaul:
        max_lvl = 1
    elif is_ult:
        max_lvl = int(str(base_def.get("MaxLevel") or "3").split()[0]) + int(row.get("bonus_max_level", 0))
    else:
        max_lvl = 4 + int(row.get("bonus_max_level", 0))

    dmg_type = str(row.get("damage_type") or "")
    spell_imm = str(row.get("spell_immunity_type") or "").strip()
    spell_disp = str(row.get("spell_dispellable_type") or "").strip()
    raw_team_str = str(row.get("target_team") or "")
    is_enemy_phys_or_pure_active = (
        not is_pure_passive
        and dmg_type in ("DAMAGE_TYPE_PHYSICAL", "DAMAGE_TYPE_PURE")
        and rt_ab not in _NON_PIERCING_PHYS_PURE_OT_ABS
        and "DOTA_UNIT_TARGET_TEAM_FRIENDLY" not in raw_team_str
        and spell_imm != "SPELL_IMMUNITY_ENEMIES_NO"
    )
    if is_enemy_phys_or_pure_active and not spell_imm:
        spell_imm = "SPELL_IMMUNITY_ENEMIES_YES"
    cast_pt = str(row.get("cast_point") or ("0.0" if is_pure_passive else (base_def.get("AbilityCastPoint") or parent_def.get("AbilityCastPoint") or "0.2")))
    cast_anim = str(base_def.get("AbilityCastAnimation") or parent_def.get("AbilityCastAnimation") or "ACT_DOTA_CAST_ABILITY_1")

    adef: dict[str, Any] = {
        "BaseClass": "ability_lua",
        "ScriptFile": str(row["script_file"]),
        "AbilityTextureName": tex,
        "AbilityBehavior": beh,
        "MaxLevel": str(max_lvl),
        "AbilityCastPoint": cast_pt,
        "AbilityCastAnimation": cast_anim,
        "AbilityValues": merged_vals,
    }
    if is_ult:
        adef["AbilityType"] = "ABILITY_TYPE_ULTIMATE"
    if "birth_slot" in row:
        adef["AbilityType"] = "ABILITY_TYPE_BASIC"
        adef["Innate"] = "1" if row["birth_slot"] == "innate0" else "0"
    elif is_innate_overhaul:
        adef["Innate"] = "1"
    if row.get("has_shard"):
        adef["HasShardUpgrade"] = "1"
    if row.get("has_scepter"):
        adef["HasScepterUpgrade"] = "1"
    if is_scepter_1rank:
        adef["IsGrantedByScepter"] = "1"
        adef["HasScepterUpgrade"] = "1"
    if is_lv1_ult:
        adef["RequiredLevel"] = "1"
        adef["LevelsBetweenUpgrades"] = "5"
    if not strip_target_and_range:
        raw_team = row.get("target_team")
        if raw_team:
            adef["AbilityUnitTargetTeam"] = str(raw_team)
        raw_tt = row.get("target_type")
        if raw_tt:
            tt = str(raw_tt)
            if "DOTA_UNIT_TARGET_HERO" in tt and "DOTA_UNIT_TARGET_BASIC" not in tt and "DOTA_UNIT_TARGET_ALL" not in tt:
                tt = f"{tt} | DOTA_UNIT_TARGET_BASIC"
            adef["AbilityUnitTargetType"] = tt
        raw_tf = str(row.get("target_flags") or "").strip()
        if is_enemy_phys_or_pure_active and "DOTA_ABILITY_BEHAVIOR_UNIT_TARGET" in beh:
            if not raw_tf or raw_tf == "DOTA_UNIT_TARGET_FLAG_NONE":
                raw_tf = "DOTA_UNIT_TARGET_FLAG_MAGIC_IMMUNE_ENEMIES"
            elif "DOTA_UNIT_TARGET_FLAG_MAGIC_IMMUNE_ENEMIES" not in raw_tf:
                raw_tf = f"{raw_tf} | DOTA_UNIT_TARGET_FLAG_MAGIC_IMMUNE_ENEMIES"
        if raw_tf:
            adef["AbilityUnitTargetFlags"] = raw_tf
    if dmg_type:
        adef["AbilityUnitDamageType"] = dmg_type
    if spell_imm:
        adef["SpellImmunityType"] = spell_imm
    if spell_disp:
        adef["SpellDispellableType"] = spell_disp
    if row.get("cooldown") is not None:
        adef["AbilityCooldown"] = _fmt_kv_scalar(row["cooldown"])
    if row.get("mana_cost") is not None:
        adef["AbilityManaCost"] = _fmt_kv_scalar(row["mana_cost"])
    if not is_pure_passive and row.get("cast_range") is not None:
        adef["AbilityCastRange"] = _fmt_kv_scalar(row["cast_range"])
    if has_radius_key and not is_pure_passive:
        adef["AOERadius"] = "%radius%"
    if row.get("charges") is not None:
        chg_str = _fmt_kv_scalar(row["charges"])
        scep_extra_chg = (row.get("vals") or {}).get("max_extra_charges") if row.get("has_scepter") else None
        if scep_extra_chg is not None:
            merged_vals["AbilityCharges"] = {
                "value": chg_str,
                "special_bonus_scepter": f"+{_fmt_kv_scalar(scep_extra_chg)}",
            }
        else:
            adef["AbilityCharges"] = chg_str
            merged_vals["AbilityCharges"] = chg_str
    if row.get("charge_restore_time") is not None:
        crt_str = _fmt_kv_scalar(row["charge_restore_time"])
        adef["AbilityChargeRestoreTime"] = crt_str
        merged_vals["AbilityChargeRestoreTime"] = crt_str
    if row.get("ability_damage") is not None:
        adef["AbilityDamage"] = _fmt_kv_scalar(row["ability_damage"])
    if str(row["runtime_ability"]) == "ot_marci_grapple":
        adef["LinkedAbility"] = "ot_marci_grapple_throw"
    return adef


def inject_overhaul_and_invoker_ab_defs(ctx: CodegenContext) -> None:
    """Register all 10 `invoker_*_ad` and `ot_*` overhaul abilities into `ctx` before compat/meta emission."""
    rows: list[dict[str, Any]] = ctx.overhaul_rows
    invoker_ult_raw_av: dict[str, dict[str, Any]] = {}
    invoker_ult_ov_vals: dict[str, dict[str, str]] = {}

    # 1. Ensure all 10 `invoker_*_ad` abilities have full `birth_ability_meta`, clean titles & rescaled 3-rank ult values:
    for inv_ab in INVOKER_AD_ABILITIES:
        raw_ad = ctx.all_ab_defs_for_compat.get(inv_ab, {})
        adef = dict(raw_ad) if isinstance(raw_ad, dict) else {}
        base_nm = inv_ab[:-3]
        base_def = ctx.all_ab_defs_for_compat.get(base_nm, {})
        if isinstance(base_def, dict):
            merged_inv = dict(base_def)
            merged_inv.update(adef)
            base_av = base_def.get("AbilityValues")
            ad_av = adef.get("AbilityValues")
            if isinstance(base_av, dict) or isinstance(ad_av, dict):
                merged_av = dict(base_av) if isinstance(base_av, dict) else {}
                if isinstance(ad_av, dict):
                    merged_av.update(ad_av)
                merged_inv["AbilityValues"] = merged_av
            adef = merged_inv
        is_ult = inv_ab in INVOKER_AD_ULTIMATES
        if is_ult:
            adef["AbilityType"] = "ABILITY_TYPE_ULTIMATE"
            adef["MaxLevel"] = "3"
            adef.update(INVOKER_AD_ULTIMATES[inv_ab])
            raw_av_copy = dict(adef.get("AbilityValues") or {}) if isinstance(adef.get("AbilityValues"), dict) else {}
            invoker_ult_raw_av[inv_ab] = raw_av_copy
            rescaled_av, ov_flat = _rescale_invoker_ult_ability_values(
                raw_av_copy,
                INVOKER_AD_ULT_VAL_OVERRIDES.get(inv_ab, {}),
            )
            adef["AbilityValues"] = rescaled_av
            invoker_ult_ov_vals[inv_ab] = ov_flat
        ctx.all_ab_defs_for_compat[inv_ab] = adef
        ctx.ab_to_hero_for_proj[inv_ab] = "npc_dota_hero_invoker"
        raw_cn = ctx.ab_schinese_map.get(inv_ab.lower()) or ctx.ab_schinese_map.get(base_nm.lower(), inv_ab)
        cn_nm = _strip_ad_omg_suffix(str(raw_cn)) or inv_ab
        dmg_t = str(adef.get("AbilityUnitDamageType", ""))
        role_tag = "MAGICAL" if "MAGICAL" in dmg_t else ("PHYSICAL" if "PHYSICAL" in dmg_t else "UNIVERSAL")
        ctx.birth_ability_meta[inv_ab] = {
            "cnName": cn_nm,
            "heroNpc": _INVOKER_AD_OWNER_HERO.get(inv_ab, "npc_dota_hero_invoker"),
            "category": "ULTIMATE" if is_ult else "BASIC",
            "maxLevel": 3 if is_ult else 4,
            "isPassive": False,
            "hasScepter": str(adef.get("HasScepterUpgrade", "0")) == "1",
            "hasShard": str(adef.get("HasShardUpgrade", "0")) == "1",
            "roleTag": role_tag,
        }
        tex = _resolve_base_texture_for_ability(ctx, inv_ab)
        if f"panorama/images/spellicons/{inv_ab}_png.vtex_c" not in ctx.pak:
            ctx.hero_fallback_icons[inv_ab] = f"s2r://panorama/images/spellicons/{tex}_png.vtex"

    setattr(ctx, "invoker_ult_raw_av", invoker_ult_raw_av)
    setattr(ctx, "invoker_ult_ov_vals", invoker_ult_ov_vals)

    # 2. Build & register custom `ot_*` overhaul abilities (`runtime_ability != target_ability`):
    custom_ab_defs: dict[str, dict[str, Any]] = {}
    for row in rows:
        tgt_ab = str(row["target_ability"])
        rt_ab = str(row["runtime_ability"])
        is_lua_override = rt_ab != tgt_ab
        if not is_lua_override:
            continue
        adef = _build_overhaul_custom_ab_def(ctx, row)
        custom_ab_defs[rt_ab] = adef
        ctx.all_ab_defs_for_compat[rt_ab] = adef
        h_npc = str(row["hero_npc"])
        ctx.ab_to_hero_for_proj[rt_ab] = h_npc

        tgt_meta = ctx.birth_ability_meta.get(tgt_ab, {})
        is_ult = adef.get("AbilityType") == "ABILITY_TYPE_ULTIMATE"
        beh = str(adef.get("AbilityBehavior", ""))
        is_passive = (
            ("DOTA_ABILITY_BEHAVIOR_PASSIVE" in beh)
            and ("DOTA_ABILITY_BEHAVIOR_NO_TARGET" not in beh)
            and ("DOTA_ABILITY_BEHAVIOR_POINT" not in beh)
            and ("DOTA_ABILITY_BEHAVIOR_UNIT_TARGET" not in beh)
            and ("DOTA_ABILITY_BEHAVIOR_TOGGLE" not in beh)
        )
        base_cn = str(row["zh"][0]).strip()
        dmg_t = str(adef.get("AbilityUnitDamageType", ""))
        if "MAGICAL" in dmg_t:
            role_tag = "MAGICAL"
        elif "PHYSICAL" in dmg_t:
            role_tag = "PHYSICAL"
        elif is_passive:
            role_tag = "TANK_AURA"
        else:
            role_tag = str(tgt_meta.get("roleTag") or "UNIVERSAL")
        base_tgt_def = ctx.all_ab_defs_for_compat.get(tgt_ab, {})
        is_tgt_innate = (row["birth_slot"] == "innate0" if "birth_slot" in row else
                         isinstance(base_tgt_def, dict) and str(base_tgt_def.get("Innate", "0")) == "1")
        meta_entry: dict[str, Any] = {
            "cnName": base_cn,
            "heroNpc": h_npc,
            "category": (
                "ULTIMATE"
                if is_ult
                else (
                    "INNATE"
                    if ("DOTA_ABILITY_BEHAVIOR_INNATE_UI" in beh or is_tgt_innate)
                    else str(tgt_meta.get("category") or "BASIC")
                )
            ),
            "maxLevel": int(adef["MaxLevel"]),
            "isPassive": is_passive,
            "hasScepter": str(adef.get("HasScepterUpgrade", "0")) == "1",
            "hasShard": str(adef.get("HasShardUpgrade", "0")) == "1",
            "roleTag": role_tag,
        }
        if not is_passive and bool(tgt_meta.get("isActiveInnate", False)):
            meta_entry["isActiveInnate"] = True
        elif is_passive and meta_entry["category"] == "INNATE" and tgt_ab in ctx.birth_ability_meta:
            tgt_meta["isPassive"] = True
            tgt_meta.pop("isActiveInnate", None)
        ctx.birth_ability_meta[rt_ab] = meta_entry
        if "birth_slot" in row:
            # Saved names, mutation checks, enemy previews and Mirage kits
            # all refer to the same effective ability as the spawned handle.
            meta_entry["spawnName"] = rt_ab
            ctx.birth_ability_meta[tgt_ab] = dict(meta_entry)
            if isinstance(base_tgt_def, dict):
                ctx.native_ab_defs.setdefault(tgt_ab, base_tgt_def)
            ctx.all_ab_defs_for_compat[tgt_ab] = adef
        elif rt_ab != tgt_ab:
            # Propagate runtime compat definition & passivity onto the logical target ability
            # so birth commanders and cross-hero drafters see identical Bazaar mutation eligibility.
            if isinstance(base_tgt_def, dict):
                ctx.native_ab_defs.setdefault(tgt_ab, base_tgt_def)
            ctx.all_ab_defs_for_compat[tgt_ab] = adef
            if tgt_ab in ctx.birth_ability_meta:
                tgt_entry = dict(ctx.birth_ability_meta[tgt_ab])
                tgt_entry["isPassive"] = meta_entry["isPassive"]
                tgt_entry["category"] = meta_entry["category"]
                tgt_entry["roleTag"] = meta_entry["roleTag"]
                tgt_entry["maxLevel"] = meta_entry["maxLevel"]
                tgt_entry["hasScepter"] = meta_entry["hasScepter"]
                tgt_entry["hasShard"] = meta_entry["hasShard"]
                if meta_entry.get("isActiveInnate"):
                    tgt_entry["isActiveInnate"] = True
                else:
                    tgt_entry.pop("isActiveInnate", None)
                ctx.birth_ability_meta[tgt_ab] = tgt_entry
        tex = str(adef["AbilityTextureName"])
        ctx.hero_fallback_icons[rt_ab] = f"s2r://panorama/images/spellicons/{tex}_png.vtex"

    # 2b. Update native C++ override metadata & `all_ab_defs_for_compat` (`runtime_ability == target_ability`):
    native_vpk_av: dict[str, dict[str, Any]] = {}
    native_vpk_target_meta: dict[str, tuple[str, str, str]] = {}
    for row in rows:
        tgt_ab = str(row["target_ability"])
        rt_ab = str(row["runtime_ability"])
        if rt_ab != tgt_ab:
            continue
        base_def = ctx.all_ab_defs_for_compat.get(tgt_ab)
        if tgt_ab not in native_vpk_av and isinstance(base_def, dict):
            raw_av = base_def.get("AbilityValues")
            native_vpk_av[tgt_ab] = dict(raw_av) if isinstance(raw_av, dict) else {}
            native_vpk_target_meta[tgt_ab] = (
                str(base_def.get("AbilityUnitTargetType", "")).strip(),
                str(base_def.get("AbilityUnitTargetFlags", "")).strip(),
                str(base_def.get("AbilityBehavior", "")).strip(),
            )
        if not isinstance(base_def, dict):
            continue
        updated_def = dict(base_def)
        is_lv1_ult = int(row.get("unlock_level", 0)) == 1
        bonus_max_lv = int(row.get("bonus_max_level", 0))
        if is_lv1_ult:
            if tgt_ab in ctx.birth_ability_meta:
                ctx.birth_ability_meta[tgt_ab]["maxLevel"] = 4
                ctx.birth_ability_meta[tgt_ab]["category"] = "ULTIMATE"
            updated_def["AbilityType"] = "ABILITY_TYPE_ULTIMATE"
            updated_def["RequiredLevel"] = "1"
            updated_def["LevelsBetweenUpgrades"] = "5"
            updated_def["MaxLevel"] = "4"
        elif bonus_max_lv > 0:
            prev_max = int(str(updated_def.get("MaxLevel") or "3").split()[0])
            new_max = prev_max + bonus_max_lv
            updated_def["MaxLevel"] = str(new_max)
            if tgt_ab in ctx.birth_ability_meta:
                ctx.birth_ability_meta[tgt_ab]["maxLevel"] = new_max

        av_copy = dict(updated_def.get("AbilityValues") or {}) if isinstance(updated_def.get("AbilityValues"), dict) else {}

        def _set_av(key: str, val_s: str) -> None:
            if isinstance(av_copy.get(key), dict):
                sub = dict(av_copy[key])
                sub["value"] = val_s
                if "hero_levelup" in sub:
                    sub["hero_levelup"] = "0"
                av_copy[key] = sub
            else:
                av_copy[key] = val_s

        if row.get("cooldown") is not None:
            cd_s = _fmt_kv_scalar(row["cooldown"])
            updated_def["AbilityCooldown"] = cd_s
            if "AbilityCooldown" in av_copy:
                _set_av("AbilityCooldown", cd_s)
        if row.get("has_scepter"):
            updated_def["HasScepterUpgrade"] = "1"
            if tgt_ab in ctx.birth_ability_meta:
                ctx.birth_ability_meta[tgt_ab]["hasScepter"] = True
        if row.get("has_shard"):
            updated_def["HasShardUpgrade"] = "1"
            if tgt_ab in ctx.birth_ability_meta:
                ctx.birth_ability_meta[tgt_ab]["hasShard"] = True
        if row.get("mana_cost") is not None:
            updated_def["AbilityManaCost"] = _fmt_kv_scalar(row["mana_cost"])
            for key in ("AbilityManaCost", "AbilityManacost"):
                if key in av_copy:
                    _set_av(key, updated_def["AbilityManaCost"])
        if row.get("cast_range") is not None:
            cr_s = _fmt_kv_scalar(row["cast_range"])
            updated_def["AbilityCastRange"] = cr_s
            if "AbilityCastRange" in av_copy:
                _set_av("AbilityCastRange", cr_s)
        if row.get("charges") is not None:
            chg_s = _fmt_kv_scalar(row["charges"])
            updated_def["AbilityCharges"] = chg_s
            _set_av("AbilityCharges", chg_s)
        if row.get("charge_restore_time") is not None:
            crt_s = _fmt_kv_scalar(row["charge_restore_time"])
            updated_def["AbilityChargeRestoreTime"] = crt_s
            _set_av("AbilityChargeRestoreTime", crt_s)
        if row.get("ability_damage") is not None:
            updated_def["AbilityDamage"] = _fmt_kv_scalar(row["ability_damage"])
            if "AbilityDamage" in av_copy:
                _set_av("AbilityDamage", updated_def["AbilityDamage"])
        if row.get("behavior") is not None:
            updated_def["AbilityBehavior"] = str(row["behavior"])
        if row.get("target_team") is not None:
            updated_def["AbilityUnitTargetTeam"] = str(row["target_team"])
        if row.get("target_type") is not None:
            updated_def["AbilityUnitTargetType"] = str(row["target_type"])
        if row.get("target_flags") is not None:
            updated_def["AbilityUnitTargetFlags"] = str(row["target_flags"])
        if row.get("damage_type") is not None:
            updated_def["AbilityUnitDamageType"] = str(row["damage_type"])

        row_merged_vals = {
            str(vk): (vv if isinstance(vv, dict) else _fmt_kv_scalar(vv))
            for vk, vv in (row.get("vals") or {}).items()
        }
        scalar_vals = {k: v for k, v in row_merged_vals.items() if isinstance(v, str)}
        _apply_overhaul_kv_val_rules(tgt_ab, scalar_vals, native_vpk_av.get(tgt_ab), bonus_max_lv)
        for vks, vvs in scalar_vals.items():
            _set_av(vks, vvs)
        for vks, vvs in row_merged_vals.items():
            if isinstance(vvs, dict):
                av_copy[vks] = {str(dk): _fmt_kv_scalar(dv) for dk, dv in vvs.items()}

        updated_def["AbilityValues"] = av_copy
        ctx.all_ab_defs_for_compat[tgt_ab] = updated_def

    # Keep the mutation catalog's inputs consistent with the final C++ KV while
    # preserving dictionary structure so linked Scepter/Shard/talent grants stay zeroed.
    for name in NATIVE_HERO_DISABLED_SPECIALS:
        definition = ctx.all_ab_defs_for_compat.get(name)
        if not isinstance(definition, dict):
            continue
        values = definition.get("AbilityValues")
        removed = disabled_hero_values(name, values)
        if removed and isinstance(values, dict):
            merged_values = dict(values)
            for rk, rv in removed.items():
                prev = merged_values.get(rk)
                if isinstance(prev, dict):
                    entry = dict(prev)
                    entry["value"] = rv
                    if "hero_levelup" in entry:
                        entry["hero_levelup"] = "0"
                    for bk in list(entry):
                        if bk.startswith(("special_bonus_", "ad_special_bonus_")):
                            entry[bk] = f"={rv}"
                    merged_values[rk] = entry
                else:
                    merged_values[rk] = rv
            ctx.all_ab_defs_for_compat[name] = {**definition, "AbilityValues": merged_values}

    setattr(ctx, "overhaul_native_vpk_av", native_vpk_av)
    setattr(ctx, "overhaul_native_vpk_target_meta", native_vpk_target_meta)

    # 2c. Dual-Variant Fixed-Kit Kez (`CM022` Katana + `CM137` Sai) compat & passive innate metadata:
    sw_def = ctx.all_ab_defs_for_compat.get("kez_switch_weapons")
    if isinstance(sw_def, dict):
        sw_copy = dict(sw_def)
        sw_copy["AbilityBehavior"] = KEZ_SWITCH_WEAPONS_PASSIVE_BEHAVIOR
        sw_copy["AbilityCooldown"] = "0"
        sw_av = dict(sw_copy.get("AbilityValues") or {}) if isinstance(sw_copy.get("AbilityValues"), dict) else {}
        prev_cd = sw_av.get("AbilityCooldown")
        if isinstance(prev_cd, dict):
            cd_sub = dict(prev_cd)
            cd_sub["value"] = "0"
            cd_sub["hero_levelup"] = "0"
            sw_av["AbilityCooldown"] = cd_sub
        else:
            sw_av["AbilityCooldown"] = {"value": "0", "hero_levelup": "0"}
        sw_copy["AbilityValues"] = sw_av
        ctx.all_ab_defs_for_compat["kez_switch_weapons"] = sw_copy
    if "kez_switch_weapons" in ctx.birth_ability_meta:
        ctx.birth_ability_meta["kez_switch_weapons"]["isPassive"] = True
        ctx.birth_ability_meta["kez_switch_weapons"]["isActiveInnate"] = False
    native_row_val_keys: dict[str, set[str]] = {
        str(r["target_ability"]): {str(vk) for vk in (r.get("vals") or {}).keys()}
        for r in rows
        if str(r["runtime_ability"]) == str(r["target_ability"])
    }
    for kz_ab, kz_spec in KEZ_FIXED_KIT_OVERRIDES.items():
        kz_def = ctx.all_ab_defs_for_compat.get(kz_ab)
        if isinstance(kz_def, dict):
            kz_copy = dict(kz_def)
            for tk, tv in kz_spec["top"].items():
                kz_copy[tk] = tv
            if kz_spec["vals"]:
                kz_av = dict(kz_copy.get("AbilityValues") or {}) if isinstance(kz_copy.get("AbilityValues"), dict) else {}
                row_keys = native_row_val_keys.get(kz_ab, set())
                for vk, vv in kz_spec["vals"].items():
                    if vk in row_keys:
                        continue
                    if isinstance(kz_av.get(vk), dict):
                        sub = dict(kz_av[vk])
                        sub["value"] = vv
                        if "hero_levelup" in sub:
                            sub["hero_levelup"] = "0"
                        kz_av[vk] = sub
                    else:
                        kz_av[vk] = vv
                kz_copy["AbilityValues"] = kz_av
            ctx.all_ab_defs_for_compat[kz_ab] = kz_copy
        if kz_ab in ctx.birth_ability_meta:
            ctx.birth_ability_meta[kz_ab]["isPassive"] = False

    # Companion Throw sub-ability for Marci Porter's Gauntlets:
    if "ot_marci_grapple" in custom_ab_defs:
        marci = custom_ab_defs["ot_marci_grapple"]
        throw_def: dict[str, Any] = {
            "BaseClass": "ability_lua",
            "ScriptFile": "units/abilities/ot_overhaul_batch_c.lua",
            "AbilityTextureName": "marci_grapple",
            "AbilityBehavior": "DOTA_ABILITY_BEHAVIOR_POINT | DOTA_ABILITY_BEHAVIOR_AOE | DOTA_ABILITY_BEHAVIOR_HIDDEN | DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE | DOTA_ABILITY_BEHAVIOR_IGNORE_BACKSWING",
            "AbilityUnitDamageType": "DAMAGE_TYPE_MAGICAL",
            "MaxLevel": "4",
            "AbilityCastPoint": "0.1",
            "AbilityCastRange": decimal_text(exact(marci["AbilityCastRange"]) +
                                               exact(marci["AbilityValues"]["bonus_throw_range"])),
            "AbilityCooldown": "0.0",
            "AbilityManaCost": "0",
            "LinkedAbility": "ot_marci_grapple",
            "AbilityValues": {
                key: marci["AbilityValues"][key] for key in
                ("landing_radius", "impact_damage", "bonus_dmg_per_thrown_unit", "movement_slow_pct", "debuff_duration")
            },
        }
        custom_ab_defs["ot_marci_grapple_throw"] = throw_def
        ctx.all_ab_defs_for_compat["ot_marci_grapple_throw"] = throw_def
        ctx.hero_fallback_icons["ot_marci_grapple_throw"] = "s2r://panorama/images/spellicons/marci_grapple_png.vtex"
        ctx.birth_ability_meta["ot_marci_grapple_throw"] = {
            "cnName": "搬运投掷",
            "heroNpc": "npc_dota_hero_marci",
            "category": "BASIC",
            "maxLevel": 4,
            "isPassive": False,
            "hasScepter": False,
            "hasShard": False,
            "roleTag": "MAGICAL",
        }

    # Global linear projectile router ability mounted on `npc_ot_omg_vfx_carrier`:
    proj_router_def: dict[str, Any] = {
        "BaseClass": "ability_lua",
        "ScriptFile": "units/abilities/ot_overhaul_common.lua",
        "AbilityTextureName": "invoker_alacrity",
        "AbilityBehavior": "DOTA_ABILITY_BEHAVIOR_PASSIVE | DOTA_ABILITY_BEHAVIOR_HIDDEN | DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE",
        "MaxLevel": "1",
    }
    custom_ab_defs["ot_overhaul_proj_router"] = proj_router_def
    ctx.all_ab_defs_for_compat["ot_overhaul_proj_router"] = proj_router_def

    setattr(ctx, "overhaul_custom_ab_defs", custom_ab_defs)
    validate_aghs_scepter_and_shard_preservation(ctx, custom_ab_defs)
    validate_special_keys_and_cross_file_integrity(ctx, custom_ab_defs)


_TS_BLOCK_COMMENT_RE = re.compile(r"/\*[\s\S]*?\*/")
_TS_LINE_COMMENT_RE = re.compile(r"//[^\n]*")
_TS_REG_ABILITY_RE = re.compile(
    r"""@registerAbility\(\s*(?:["']([^"']+)["'])?\s*\)\s*(?:export\s+)?class\s+([A-Za-z0-9_]+)"""
)
_TS_REG_MODIFIER_RE = re.compile(
    r"""@registerModifier\([^)]*?(?:,\s*["']([^"']+)["'])?\s*\)\s*(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z0-9_]+)"""
)
_GET_OH_VAL_RE = re.compile(r"""\bgetOverhaulVal\s*\([^,]+,\s*["']([^"']+)["']\s*,\s*["']([^"']+)["']""")
_HAS_OH_KEY_RE = re.compile(r"""\bhasOverhaulValKey\s*\(\s*["']([^"']+)["']\s*,\s*["']([^"']+)["']""")
_GET_LINKED_SPECIAL_RE = re.compile(r"""\bgetLinkedAbilitySpecial\s*\([^,]+,\s*["']([^"']+)["']\s*,\s*["']([^"']+)["']""")
_SELF_SPECIAL_RE = re.compile(
    r"""(?:this\.GetSpecialValueFor\s*\(|\bOh\.special\s*\(\s*this\s*,|\bInt\.sv\s*\(\s*this\s*,)\s*["']([^"']+)["']"""
)
_TOP_LEVEL_SPECIAL_KEYS: frozenset[str] = frozenset({
    "AbilityCooldown",
    "AbilityManaCost",
    "AbilityManacost",
    "AbilityCastRange",
    "AbilityDamage",
    "AbilityCharges",
    "AbilityChargeRestoreTime",
    "AbilityDuration",
    "AbilityChannelTime",
    "AbilityCastPoint",
    "AOERadius",
})


def _strip_ts_comments(text: str) -> str:
    no_block = _TS_BLOCK_COMMENT_RE.sub(lambda m: "\n" * m.group(0).count("\n"), text)
    return _TS_LINE_COMMENT_RE.sub("", no_block)


def _has_vanilla_aghs_upgrade(raw_def: dict[str, Any] | None, kind: str) -> bool:
    if not isinstance(raw_def, dict):
        return False
    if kind == "scepter":
        if str(raw_def.get("HasScepterUpgrade", "0")).strip() == "1":
            return True
        if str(raw_def.get("IsGrantedByScepter", "0")).strip() == "1":
            return True
        bonus_prefix = "special_bonus_scepter"
        req_key = "RequiresScepter"
    else:
        if str(raw_def.get("HasShardUpgrade", "0")).strip() == "1":
            return True
        if str(raw_def.get("IsGrantedByShard", "0")).strip() == "1":
            return True
        bonus_prefix = "special_bonus_shard"
        req_key = "RequiresShard"
    av = raw_def.get("AbilityValues")
    if isinstance(av, dict):
        for entry in av.values():
            if isinstance(entry, dict):
                if str(entry.get(req_key, "0")).strip() == "1":
                    return True
                if any(str(k).startswith(bonus_prefix) for k in entry):
                    return True
    return False


def _extract_ts_ability_scope(ts_text: str, rt_ab: str) -> str:
    matches = list(_TS_REG_ABILITY_RE.finditer(ts_text))
    for idx, m in enumerate(matches):
        ab_nm = (m.group(1) or m.group(2) or "").strip()
        if ab_nm != rt_ab:
            continue
        start = m.start()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(ts_text)
        return ts_text[start:end]
    return ""


def validate_aghs_scepter_and_shard_preservation(
    ctx: CodegenContext,
    custom_ab_defs: dict[str, dict[str, Any]],
) -> None:
    """Enforce strict Aghanim's Scepter & Shard parity across custom Lua rewrites, native hooks, and 4+2 active bar."""
    errors: list[str] = []

    ts_cache: dict[str, str] = {}

    def _read_script_ts(script_file: str) -> str:
        ts_rel = script_file[:-4] + ".ts" if script_file.endswith(".lua") else script_file
        if ts_rel not in ts_cache:
            ts_path = ctx.addon_dir / "src" / "vscripts" / ts_rel
            ts_cache[ts_rel] = _strip_ts_comments(ts_path.read_text(encoding="utf-8")) if ts_path.is_file() else ""
        return ts_cache[ts_rel]

    native_vpk_av: dict[str, dict[str, Any]] = getattr(ctx, "overhaul_native_vpk_av", {})

    for row in ctx.overhaul_rows:
        oid = str(row["id"])
        tgt_ab = str(row["target_ability"])
        rt_ab = str(row["runtime_ability"])
        raw_vanilla = ctx.native_ability_sources.get(tgt_ab) or ctx.native_ab_defs.get(tgt_ab)
        is_custom_lua = rt_ab != tgt_ab
        is_scepter_1rank = rt_ab == "ot_bloodseeker_blood_mist"

        if is_custom_lua:
            adef = custom_ab_defs.get(rt_ab, {})
            # 1. Dropped vanilla Scepter / Shard parity check.
            has_scepter = bool(row.get("has_scepter")) or is_scepter_1rank
            has_shard = bool(row.get("has_shard"))
            drops_scepter_reason = str(row.get("drops_vanilla_scepter_reason") or "").strip()
            drops_shard_reason = str(row.get("drops_vanilla_shard_reason") or "").strip()

            if _has_vanilla_aghs_upgrade(raw_vanilla, "scepter") and not has_scepter and not drops_scepter_reason:
                errors.append(
                    f"{oid} ({rt_ab}): replaces vanilla Scepter ability {tgt_ab!r} without has_scepter=true or drops_vanilla_scepter_reason"
                )
            if _has_vanilla_aghs_upgrade(raw_vanilla, "shard") and not has_shard and not drops_shard_reason:
                errors.append(
                    f"{oid} ({rt_ab}): replaces vanilla Shard ability {tgt_ab!r} without has_shard=true or drops_vanilla_shard_reason"
                )

            # 2. Tooltip text presence when JSON enables has_scepter / has_shard.
            if row.get("has_scepter"):
                if not str(row.get("scepter_zh") or "").strip() or not str(row.get("scepter_en") or "").strip():
                    errors.append(f"{oid} ({rt_ab}): has_scepter=true requires non-empty scepter_zh and scepter_en")
            if row.get("has_shard"):
                if not str(row.get("shard_zh") or "").strip() or not str(row.get("shard_en") or "").strip():
                    errors.append(f"{oid} ({rt_ab}): has_shard=true requires non-empty shard_zh and shard_en")

            # 3. Runtime TS check when JSON enables has_scepter / has_shard.
            if row.get("has_scepter") or row.get("has_shard"):
                ts_txt = _read_script_ts(str(row["script_file"]))
                ab_scope = _extract_ts_ability_scope(ts_txt, rt_ab) or ts_txt
                if row.get("has_scepter") and not re.search(
                    r"\bHasScepter\s*\(|\bhas[A-Za-z0-9_]*Scepter\s*\(|modifier_item_ultimate_scepter", ab_scope
                ):
                    errors.append(
                        f"{oid} ({rt_ab}): has_scepter=true but {row['script_file']} has no HasScepter()/modifier_item_ultimate_scepter check"
                    )
                if row.get("has_shard") and not re.search(
                    r"\bHasShard\s*\(|\bhas[A-Za-z0-9_]*Shard\s*\(|modifier_item_aghanims_shard", ab_scope
                ):
                    errors.append(
                        f"{oid} ({rt_ab}): has_shard=true but {row['script_file']} has no HasShard()/modifier_item_aghanims_shard check"
                    )

            # 4. Strict 4+2 active bar compliance (no Scepter/Shard active D/F sub-ability).
            beh = str(adef.get("AbilityBehavior") or "")
            is_passive_beh = (
                "DOTA_ABILITY_BEHAVIOR_PASSIVE" in beh
                and "DOTA_ABILITY_BEHAVIOR_NO_TARGET" not in beh
                and "DOTA_ABILITY_BEHAVIOR_POINT" not in beh
                and "DOTA_ABILITY_BEHAVIOR_UNIT_TARGET" not in beh
                and "DOTA_ABILITY_BEHAVIOR_TOGGLE" not in beh
            )
            if (
                (str(adef.get("IsGrantedByScepter", "0")) == "1" or str(adef.get("IsGrantedByShard", "0")) == "1")
                and not is_passive_beh
                and not is_scepter_1rank
            ):
                errors.append(
                    f"{oid} ({rt_ab}): Scepter/Shard active granted ability violates strict 4+2 active bar rule"
                )
        else:
            # 5. Native hook tooltip presence when JSON enables has_scepter / has_shard.
            if row.get("has_scepter"):
                if not str(row.get("scepter_zh") or "").strip() or not str(row.get("scepter_en") or "").strip():
                    errors.append(f"{oid} ({tgt_ab}): has_scepter=true requires non-empty scepter_zh and scepter_en")
            if row.get("has_shard"):
                if not str(row.get("shard_zh") or "").strip() or not str(row.get("shard_en") or "").strip():
                    errors.append(f"{oid} ({tgt_ab}): has_shard=true requires non-empty shard_zh and shard_en")
            # 6. Rank-expanded native hook check for special_bonus_scepter/shard rank count parity.
            bonus_max_lv = int(row.get("bonus_max_level", 0))
            unlock_lv = int(row.get("unlock_level", 0))
            if bonus_max_lv > 0 or unlock_lv == 1:
                updated_def = ctx.all_ab_defs_for_compat.get(tgt_ab, {})
                new_max = int(str(updated_def.get("MaxLevel") or "4").split()[0])
                raw_av = native_vpk_av.get(tgt_ab) or (
                    raw_vanilla.get("AbilityValues") if isinstance(raw_vanilla, dict) else {}
                )
                if isinstance(raw_av, dict):
                    for vk, ventry in sorted(raw_av.items()):
                        if not isinstance(ventry, dict):
                            continue
                        for bk, bv in sorted(ventry.items()):
                            if not str(bk).startswith(("special_bonus_scepter", "special_bonus_shard")):
                                continue
                            toks = str(bv).strip().split()
                            if len(toks) > 1 and len(toks) != new_max:
                                errors.append(
                                    f"{oid} ({tgt_ab}.{vk}.{bk}): rank series {bv!r} has {len(toks)} tokens != expanded MaxLevel {new_max}"
                                )

    if errors:
        preview = "\n  - ".join(errors[:20])
        more = f"\n  ... (+{len(errors) - 20} more)" if len(errors) > 20 else ""
        raise ValueError(
            f"validate_aghs_scepter_and_shard_preservation failed ({len(errors)} violation(s)):\n  - {preview}{more}"
        )


def _lookup_vpk_ability_def_fallback(pak: Any, ab_nm: str, cache: dict[str, dict[str, Any] | None]) -> dict[str, Any] | None:
    """Lazily resolve a non-roster VPK hero ability (e.g. `chen_penitence`) directly from `pak01_dir.vpk`."""
    if ab_nm in cache:
        return cache[ab_nm]
    if pak is None:
        cache[ab_nm] = None
        return None
    parts = ab_nm.split("_")
    for n in range(len(parts) - 1, 0, -1):
        hero_slug = "_".join(parts[:n])
        rel = f"scripts/npc/heroes/npc_dota_hero_{hero_slug}.txt"
        if rel not in pak:
            continue
        doc = parse_kv1(pak[rel].read().decode("utf-8-sig", "replace"))
        for hdef in (doc.get("DOTAHeroes") or {}).values():
            if not isinstance(hdef, dict):
                continue
            ab_defs = hdef.get("AbilityDefinitions")
            if isinstance(ab_defs, dict):
                for k, v in ab_defs.items():
                    if isinstance(v, dict):
                        cache[str(k)] = v
        if ab_nm in cache:
            return cache[ab_nm]
    cache[ab_nm] = None
    return None


def validate_special_keys_and_cross_file_integrity(
    ctx: CodegenContext,
    custom_ab_defs: dict[str, dict[str, Any]],
) -> None:
    """Validate special key lookups, rank series, NATIVE_HERO_DISABLED_SPECIALS, and cross-file orphans strictly."""
    errors: list[str] = []

    rows_by_id: dict[str, dict[str, Any]] = {str(r["id"]): r for r in ctx.overhaul_rows}
    rows_by_rt: dict[str, dict[str, Any]] = {
        str(r["runtime_ability"]): r
        for r in ctx.overhaul_rows
        if str(r["runtime_ability"]) != str(r["target_ability"])
    }

    # 1. Check every space-separated rank series in ability_overhauls.json vals against computed MaxLevel.
    for row in ctx.overhaul_rows:
        oid = str(row["id"])
        tgt_ab = str(row["target_ability"])
        rt_ab = str(row["runtime_ability"])
        adef = custom_ab_defs.get(rt_ab) if rt_ab != tgt_ab else ctx.all_ab_defs_for_compat.get(tgt_ab)
        raw_ml = (adef or {}).get("MaxLevel")
        if raw_ml is not None and str(raw_ml).strip():
            max_lvl = int(str(raw_ml).split()[0])
        elif str((adef or {}).get("Innate") or "0").strip() == "1":
            max_lvl = 1
        elif "ABILITY_TYPE_ULTIMATE" in str((adef or {}).get("AbilityType") or ""):
            max_lvl = 3
        elif tgt_ab in ctx.birth_ability_meta and ctx.birth_ability_meta[tgt_ab].get("maxLevel"):
            max_lvl = int(ctx.birth_ability_meta[tgt_ab]["maxLevel"])
        else:
            max_lvl = 4
        for vk, vv in sorted((row.get("vals") or {}).items()):
            toks = _fmt_kv_scalar(vv.get("value", "") if isinstance(vv, dict) else vv).split()
            if len(toks) not in (1, max_lvl):
                errors.append(
                    f"{oid}.vals.{vk}: rank series {vv!r} has {len(toks)} entries; expected 1 or MaxLevel ({max_lvl})"
                )

    # 2. Check NATIVE_HERO_DISABLED_SPECIALS against unmodified raw VPK AbilityValues/AbilitySpecial.
    vpk_fallback_cache: dict[str, dict[str, Any] | None] = {}
    for ab_nm, keys in sorted(NATIVE_HERO_DISABLED_SPECIALS.items()):
        raw_src = ctx.native_ability_sources.get(ab_nm)
        if not isinstance(raw_src, dict):
            raw_src = _lookup_vpk_ability_def_fallback(ctx.pak, ab_nm, vpk_fallback_cache)
        if not isinstance(raw_src, dict):
            errors.append(f"NATIVE_HERO_DISABLED_SPECIALS: unknown VPK ability {ab_nm!r}")
            continue
        raw_av = raw_src.get("AbilityValues") if isinstance(raw_src.get("AbilityValues"), dict) else {}
        raw_sp_keys: set[str] = set(raw_av.keys())
        raw_sp = raw_src.get("AbilitySpecial")
        if isinstance(raw_sp, dict):
            for sub in raw_sp.values():
                if isinstance(sub, dict):
                    raw_sp_keys.update(str(k) for k in sub)
        for dk in keys:
            if dk not in raw_sp_keys:
                errors.append(f"NATIVE_HERO_DISABLED_SPECIALS[{ab_nm!r}]: key {dk!r} missing from VPK AbilityValues")

    # 3. Scan ot_overhaul_*.ts & unit_tactical_ai.ts for getOverhaulVal / hasOverhaulValKey / GetSpecialValueFor / @registerAbility.
    ab_dir = ctx.addon_dir / "src" / "vscripts" / "units" / "abilities"
    ai_dir = ctx.addon_dir / "src" / "vscripts" / "units" / "ai"
    oh_ts_files = sorted(ab_dir.glob("ot_overhaul_*.ts"))
    tactical_ai_path = ai_dir / "unit_tactical_ai.ts"

    registered_ot_abs: dict[str, str] = {}
    scan_oh_val_files = list(oh_ts_files)
    if tactical_ai_path.is_file():
        scan_oh_val_files.append(tactical_ai_path)

    for fp in scan_oh_val_files:
        txt = _strip_ts_comments(fp.read_text(encoding="utf-8"))
        for m in _GET_OH_VAL_RE.finditer(txt):
            oid, key = m.group(1), m.group(2)
            row = rows_by_id.get(oid)
            if row is None:
                errors.append(f"{fp.name}: getOverhaulVal references unknown overhaul id {oid!r}")
            elif key not in (row.get("vals") or {}):
                errors.append(f"{fp.name}: getOverhaulVal({oid!r}, {key!r}) missing from ability_overhauls.json vals")
        for m in _HAS_OH_KEY_RE.finditer(txt):
            oid, key = m.group(1), m.group(2)
            row = rows_by_id.get(oid)
            if row is None:
                errors.append(f"{fp.name}: hasOverhaulValKey references unknown overhaul id {oid!r}")
            elif key not in (row.get("vals") or {}):
                errors.append(f"{fp.name}: hasOverhaulValKey({oid!r}, {key!r}) missing from ability_overhauls.json vals")

    for fp in oh_ts_files:
        txt = _strip_ts_comments(fp.read_text(encoding="utf-8"))
        matches = list(_TS_REG_ABILITY_RE.finditer(txt))
        for idx, m in enumerate(matches):
            ab_nm = (m.group(1) or m.group(2) or "").strip()
            if ab_nm.startswith("ot_"):
                registered_ot_abs[ab_nm] = fp.name
                if ab_nm in custom_ab_defs:
                    scope_end = matches[idx + 1].start() if idx + 1 < len(matches) else len(txt)
                    scope_txt = txt[m.start():scope_end]
                    adef = custom_ab_defs[ab_nm]
                    valid_keys = set((adef.get("AbilityValues") or {}).keys()) | _TOP_LEVEL_SPECIAL_KEYS
                    for sm in _SELF_SPECIAL_RE.finditer(scope_txt):
                        skey = sm.group(1)
                        if skey not in valid_keys:
                            errors.append(
                                f"{fp.name} ({ab_nm}): special lookup {skey!r} missing from custom_ab_defs[{ab_nm!r}]['AbilityValues']"
                            )

    # 4. Bidirectional ability_overhauls.json <-> @registerAbility('ot_*') integrity.
    system_ot_abs = frozenset({"ot_overhaul_proj_router", "ot_marci_grapple_throw"})
    for rt_ab, row in sorted(rows_by_rt.items()):
        if rt_ab not in registered_ot_abs:
            errors.append(
                f"ability_overhauls.json ({row['id']}): runtime_ability {rt_ab!r} has no @registerAbility in ot_overhaul_*.ts"
            )
    for rt_ab, fname in sorted(registered_ot_abs.items()):
        if rt_ab in system_ot_abs or rt_ab.startswith(("ot_ec_", "ot_u_")):
            continue
        if rt_ab not in rows_by_rt:
            errors.append(
                f"{fname}: orphaned @registerAbility({rt_ab!r}) not referenced by any row in ability_overhauls.json"
            )

    # 5. overhaul_modifiers_loc.jsonl <-> @registerModifier integrity.
    all_reg_mods: set[str] = set()
    vscripts_dir = ctx.addon_dir / "src" / "vscripts"
    for ts_p in sorted(vscripts_dir.rglob("*.ts")):
        txt = _strip_ts_comments(ts_p.read_text(encoding="utf-8"))
        for mm in _TS_REG_MODIFIER_RE.finditer(txt):
            all_reg_mods.add((mm.group(1) or mm.group(2) or "").strip())
    mod_loc_path = ctx.data_dir / "ui" / "overhaul_modifiers_loc.jsonl"
    if mod_loc_path.is_file():
        for mod_row in load_jsonl(mod_loc_path):
            mod_nm = str(mod_row.get("mod") or "").strip()
            if mod_nm.startswith("modifier_ot_") and mod_nm not in all_reg_mods:
                errors.append(
                    f"overhaul_modifiers_loc.jsonl: orphaned modifier {mod_nm!r} has no @registerModifier in src/vscripts/"
                )

    # 6. AI files (`unit_tactical_ai.ts` W2_MAPS, `unit_ai_hints.ts`, `data/ai/tactical_rules.toml`) `ot_*` integrity.
    valid_ot_ability_keys: set[str] = set(custom_ab_defs.keys()) | {
        "ot_omg_empty_basic",
        "ot_omg_empty_ult",
    }
    innate_toml = ctx.data_dir / "balance" / "innate_assignments.toml"
    if innate_toml.is_file():
        with innate_toml.open("rb") as fh:
            icfg = tomllib.load(fh)
        for v in (icfg.get("assignments") or {}).values():
            sv = str(v).strip()
            if sv.startswith("ot_"):
                valid_ot_ability_keys.add(sv)

    ai_key_re = re.compile(r"""(?:^|[{,\s])(?:["'])?(ot_[a-z0-9_]+)(?:["'])?\s*:""")
    for ai_fp in (tactical_ai_path, ai_dir / "unit_ai_hints.ts"):
        if not ai_fp.is_file():
            continue
        txt = _strip_ts_comments(ai_fp.read_text(encoding="utf-8"))
        for m in ai_key_re.finditer(txt):
            ab_k = m.group(1)
            if ab_k.startswith(("ot_u_", "ot_ec_", "ot_innate_")) or ab_k in valid_ot_ability_keys:
                continue
            errors.append(f"{ai_fp.name}: orphaned custom ability key {ab_k!r} not in custom_ab_defs")

    rules_toml = ctx.data_dir / "ai" / "tactical_rules.toml"
    if rules_toml.is_file():
        with rules_toml.open("rb") as fh:
            rcfg = tomllib.load(fh)
        blocked = (rcfg.get("bossTargetFilter") or {}).get("blockedSpells") or []
        for sp in blocked:
            sp_s = str(sp).strip()
            if sp_s.startswith("ot_") and sp_s not in valid_ot_ability_keys:
                errors.append(f"tactical_rules.toml: orphaned custom ability {sp_s!r} in bossTargetFilter.blockedSpells")

    if errors:
        preview = "\n  - ".join(errors[:20])
        more = f"\n  ... (+{len(errors) - 20} more)" if len(errors) > 20 else ""
        raise ValueError(
            f"validate_special_keys_and_cross_file_integrity failed ({len(errors)} violation(s)):\n  - {preview}{more}"
        )


validate_overhaul_specials_and_cross_file_integrity = validate_special_keys_and_cross_file_integrity


def _fmt_lua_ability_kv_block(ab_id: str, adef: dict[str, Any]) -> list[str]:
    ordered_top_keys = (
        "BaseClass",
        "ScriptFile",
        "AbilityType",
        "Innate",
        "AbilityBehavior",
        "AbilityUnitTargetTeam",
        "AbilityUnitTargetType",
        "AbilityUnitTargetFlags",
        "AbilityUnitDamageType",
        "SpellImmunityType",
        "SpellDispellableType",
        "AbilityTextureName",
        "RequiredLevel",
        "LevelsBetweenUpgrades",
        "MaxLevel",
        "HasScepterUpgrade",
        "HasShardUpgrade",
        "IsGrantedByScepter",
        "IsGrantedByShard",
        "LinkedAbility",
        "AbilityCastRange",
        "AOERadius",
        "AbilityCastPoint",
        "AbilityCastAnimation",
        "AbilityCooldown",
        "AbilityManaCost",
        "AbilityCharges",
        "AbilityChargeRestoreTime",
        "AbilityDamage",
    )
    out = [f'\t"{ab_id}"', "\t{"]
    for tk in ordered_top_keys:
        if tk in adef and str(adef[tk]).strip() != "":
            out.append(f'\t\t"{tk}"\t\t\t\t"{adef[tk]}"')
    av = adef.get("AbilityValues")
    if isinstance(av, dict) and av:
        out.extend(['\t\t"AbilityValues"', "\t\t{"])
        for vk, vv in av.items():
            if isinstance(vv, dict):
                out.extend([f'\t\t\t"{vk}"', "\t\t\t{"])
                for sk, sv in vv.items():
                    out.append(f'\t\t\t\t"{sk}"\t\t"{sv}"')
                out.append("\t\t\t}")
            else:
                out.append(f'\t\t\t"{vk}"\t\t"{vv}"')
        out.append("\t\t}")
    out.extend(["\t}", ""])
    return out


def _fmt_override_ability_value_lines(
    vals: dict[str, str],
    raw_vpk_av: dict[str, Any] | None,
    ability_name: str = "",
) -> list[str]:
    out: list[str] = ['\t\t"AbilityValues"', "\t\t{"]
    vpk_av = raw_vpk_av if isinstance(raw_vpk_av, dict) else {}
    for vk, vv in vals.items():
        if isinstance(vpk_av.get(vk), dict):
            vpk_dict = vpk_av[vk]
            sub_lines = [
                f'\t\t\t"{vk}"',
                "\t\t\t{",
                f'\t\t\t\t"value"\t\t"{vv}"',
            ]
            if "hero_levelup" in vpk_dict:
                sub_lines.append('\t\t\t\t"hero_levelup"\t\t"0"')
            if vk in NATIVE_HERO_DISABLED_SPECIALS.get(ability_name, ()):
                # A zero base alone leaves additive Scepter, Shard and talent grants active.
                for bonus_key in vpk_dict:
                    if bonus_key.startswith(("special_bonus_", "ad_special_bonus_")):
                        sub_lines.append(f'\t\t\t\t"{bonus_key}"\t\t"={vv}"')
            # Replace the native additive shard value to avoid counting the ward beam twice.
            if ability_name == "pugna_life_drain" and vk == "shard_damage_pct_from_ward":
                sub_lines.append(f'\t\t\t\t"special_bonus_shard"\t\t"={vv}"')
            sub_lines.append("\t\t\t}")
            out.extend(sub_lines)
        else:
            out.append(f'\t\t\t"{vk}"\t\t"{vv}"')
    out.append("\t\t}")
    return out


def format_overhaul_custom_abilities_kv(ctx: CodegenContext) -> list[str]:
    custom_ab_defs: dict[str, dict[str, Any]] = getattr(ctx, "overhaul_custom_ab_defs", {})
    lines: list[str] = ["\t// Hero Ability Overhaul Custom Lua Abilities (`ot_*`):"]
    for ab_id in sorted(custom_ab_defs):
        lines.extend(_fmt_lua_ability_kv_block(ab_id, custom_ab_defs[ab_id]))
    return lines


def format_invoker_ad_override_blocks(ctx: CodegenContext | None = None) -> list[str]:
    lines: list[str] = [
        "\t// Fixed-Kit Invoker `_ad` Ultimate Overrides (`ABILITY_TYPE_ULTIMATE`, `MaxLevel 3`):"
    ]
    raw_av_by_ult: dict[str, dict[str, Any]] = getattr(ctx, "invoker_ult_raw_av", {}) if ctx is not None else {}
    ov_vals_by_ult: dict[str, dict[str, str]] = getattr(ctx, "invoker_ult_ov_vals", {}) if ctx is not None else {}
    for inv_ult, top_fields in sorted(INVOKER_AD_ULTIMATES.items()):
        val_map = ov_vals_by_ult.get(inv_ult) or INVOKER_AD_ULT_VAL_OVERRIDES[inv_ult]
        lines.extend([
            f'\t"{inv_ult}"',
            "\t{",
            '\t\t"AbilityType"\t\t\t\t"ABILITY_TYPE_ULTIMATE"',
            '\t\t"MaxLevel"\t\t\t\t\t"3"',
            f'\t\t"AbilityCooldown"\t\t\t"{top_fields["AbilityCooldown"]}"',
            f'\t\t"AbilityManaCost"\t\t\t"{top_fields["AbilityManaCost"]}"',
            *_fmt_override_ability_value_lines(val_map, raw_av_by_ult.get(inv_ult)),
            "\t}",
        ])
    return lines


def format_kez_fixed_kit_override_blocks(ctx: CodegenContext | None = None) -> list[str]:
    lines: list[str] = [
        "\t// Dual-Variant Fixed-Kit Kez Overrides (`CM022` Katana + `CM137` Sai: strip HIDDEN, decouple LinkedAbility, creep parry/mark):"
    ]
    all_defs: dict[str, Any] = getattr(ctx, "all_ab_defs_for_compat", {}) if ctx is not None else {}
    native_oh_abs: set[str] = {
        str(r["target_ability"])
        for r in (ctx.overhaul_rows if ctx is not None else [])
        if str(r["runtime_ability"]) == str(r["target_ability"])
        and str(r["target_ability"]) not in INVOKER_AD_ULTIMATES
    }
    for ab_name, spec in sorted(KEZ_FIXED_KIT_OVERRIDES.items()):
        if ab_name in native_oh_abs:
            continue
        lines.append(f'\t"{ab_name}"')
        lines.append("\t{")
        for tk, tv in spec["top"].items():
            lines.append(f'\t\t"{tk}"\t\t\t"{tv}"')
        raw_av = all_defs.get(ab_name, {}).get("AbilityValues") if isinstance(all_defs.get(ab_name), dict) else None
        merged_vals = dict(spec["vals"])
        merged_vals.update(disabled_hero_values(ab_name, raw_av))
        if merged_vals:
            lines.extend(_fmt_override_ability_value_lines(merged_vals, raw_av if isinstance(raw_av, dict) else None, ability_name=ab_name))
        lines.append("\t}")
    return lines


def format_overhaul_native_override_blocks(ctx: CodegenContext) -> tuple[list[str], set[str]]:
    """Emit native C++ `npc_abilities_override.txt` blocks for all native hook rows where `rt_ab == tgt_ab`."""
    rows: list[dict[str, Any]] = ctx.overhaul_rows
    native_vpk_av: dict[str, dict[str, Any]] = getattr(ctx, "overhaul_native_vpk_av", {})
    native_vpk_target_meta: dict[str, tuple[str, str, str]] = getattr(ctx, "overhaul_native_vpk_target_meta", {})
    roster_creature_ovs: dict[str, dict[str, str]] = (ctx.roster_res or {}).get("creature_overrides", {})
    protected_birth_kit_abs: set[str] = set()
    for blay in (ctx.birth_layouts or {}).values():
        if isinstance(blay, dict):
            for bk in ("basic0", "basic1", "basic2", "ult0"):
                bv = str(blay.get(bk, "")).strip()
                if bv:
                    protected_birth_kit_abs.add(bv)
    innate_override_abs: set[str] = {
        str(sp["abilityName"])
        for sp in (ctx.omg_abilities_data or {}).get("specs", [])
        if str(sp.get("category", "")) == "INNATE" and str(sp["abilityName"]) not in protected_birth_kit_abs
    }

    boss_native_innates = frozenset({
        "lich_death_charge",
        "pugna_oblivion_savant",
        "bane_ichor_of_nyctasha",
        "enigma_event_horizon",
        "tinker_eureka",
    })
    all_innate_targets: set[str] = set(boss_native_innates) | set(innate_override_abs)
    for blay in (ctx.birth_layouts or {}).values():
        if isinstance(blay, dict):
            inn = str(blay.get("innate0", "")).strip()
            if inn:
                all_innate_targets.add(inn)

    native_rows: dict[str, dict[str, Any]] = {}
    for row in rows:
        tgt_ab = str(row["target_ability"])
        rt_ab = str(row["runtime_ability"])
        if rt_ab != tgt_ab or tgt_ab in INVOKER_AD_ULTIMATES:
            continue
        native_rows[tgt_ab] = row

    lines: list[str] = [
        "\t// Hero Ability Overhaul Native C++ Overrides (Lv-1 Ults, Charges & `%var%` AbilityValues):"
    ]
    emitted_names: set[str] = set()

    for tgt_ab, row in sorted(native_rows.items()):
        base_def = ctx.all_ab_defs_for_compat.get(tgt_ab, {})
        if not isinstance(base_def, dict):
            base_def = {}
        raw_vpk_av = native_vpk_av.get(tgt_ab)
        if raw_vpk_av is None:
            raw_av_cand = base_def.get("AbilityValues")
            raw_vpk_av = raw_av_cand if isinstance(raw_av_cand, dict) else {}

        fields: list[str] = []
        emitted_top_keys: set[str] = set()
        kez_spec = KEZ_FIXED_KIT_OVERRIDES.get(tgt_ab)
        kez_top = kez_spec["top"] if kez_spec is not None else {}
        is_lv1_ult = int(row.get("unlock_level", 0)) == 1
        if is_lv1_ult:
            fields.append('\t\t"AbilityType"\t\t\t\t"ABILITY_TYPE_ULTIMATE"')
            fields.append('\t\t"RequiredLevel"\t\t\t\t"1"')
            fields.append('\t\t"LevelsBetweenUpgrades"\t\t"5"')
            fields.append('\t\t"MaxLevel"\t\t\t\t\t"4"')
            emitted_top_keys.update({"AbilityType", "RequiredLevel", "LevelsBetweenUpgrades", "MaxLevel"})
        if row.get("has_scepter"):
            fields.append('\t\t"HasScepterUpgrade"\t\t\t"1"')
            emitted_top_keys.add("HasScepterUpgrade")
        if row.get("has_shard"):
            fields.append('\t\t"HasShardUpgrade"\t\t\t"1"')
            emitted_top_keys.add("HasShardUpgrade")
        if row.get("damage_type"):
            fields.append(f'\t\t"AbilityUnitDamageType"\t\t\t"{str(row["damage_type"]).strip()}"')
            emitted_top_keys.add("AbilityUnitDamageType")

        # Preserve extra-innate UI flags (`DependentOnAbility ""` + `FORCE_NO_INNATE_UI | HIDDEN`) for OMG INNATE specs
        # and enforce vanilla Dota 7.42 non-learnable MaxLevel 1 innate contract across Commander & Boss innates:
        is_innate_target = tgt_ab in all_innate_targets
        if is_innate_target:
            fields.append('\t\t"Innate"\t\t\t\t\t"1"')
            emitted_top_keys.add("Innate")
            if "MaxLevel" not in emitted_top_keys:
                fields.append('\t\t"MaxLevel"\t\t\t\t\t"1"')
                emitted_top_keys.add("MaxLevel")
            fields.append('\t\t"DependentOnAbility"\t\t\t""')
            emitted_top_keys.add("DependentOnAbility")
        raw_tt, raw_tf, raw_beh = native_vpk_target_meta.get(
            tgt_ab,
            (
                str(base_def.get("AbilityUnitTargetType", "")).strip(),
                str(base_def.get("AbilityUnitTargetFlags", "")).strip(),
                str(base_def.get("AbilityBehavior", "")).strip(),
            ),
        )
        if tgt_ab == "kez_switch_weapons":
            fields.append(f'\t\t"AbilityBehavior"\t\t\t\t"{KEZ_SWITCH_WEAPONS_PASSIVE_BEHAVIOR}"')
            emitted_top_keys.add("AbilityBehavior")
        elif tgt_ab in innate_override_abs:
            if "DependentOnAbility" not in emitted_top_keys:
                fields.append('\t\t"DependentOnAbility"\t\t\t""')
                emitted_top_keys.add("DependentOnAbility")
            pipe_tokens = [tok.strip() for tok in raw_beh.split("|") if tok.strip()]
            beh_tokens = [tok for tok in re.split(r"[\s|]+", raw_beh) if tok]
            if (
                "DOTA_ABILITY_BEHAVIOR_INNATE_UI" in beh_tokens
                or "DOTA_ABILITY_BEHAVIOR_FORCE_NO_INNATE_UI" not in pipe_tokens
                or "DOTA_ABILITY_BEHAVIOR_HIDDEN" not in pipe_tokens
                or "DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE" not in pipe_tokens
            ):
                cleaned_beh: list[str] = []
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
                fields.append(f'\t\t"AbilityBehavior"\t\t\t\t"{" | ".join(cleaned_beh)}"')
                emitted_top_keys.add("AbilityBehavior")
        elif "AbilityBehavior" in kez_top:
            beh_val = (
                _ensure_behavior_token(str(kez_top["AbilityBehavior"]), "DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE")
                if is_innate_target
                else str(kez_top["AbilityBehavior"])
            )
            fields.append(f'\t\t"AbilityBehavior"\t\t\t\t"{beh_val}"')
            emitted_top_keys.add("AbilityBehavior")
        elif is_innate_target:
            pipe_tokens = [tok.strip() for tok in raw_beh.split("|") if tok.strip()]
            beh_tokens = [tok for tok in re.split(r"[\s|]+", raw_beh) if tok]
            if "DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE" not in pipe_tokens or len(pipe_tokens) != len(beh_tokens):
                fields.append(
                    f'\t\t"AbilityBehavior"\t\t\t\t"{_ensure_behavior_token(raw_beh, "DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE")}"'
                )
                emitted_top_keys.add("AbilityBehavior")

        # Preserve universal creature targeting overrides (`ConsideredHero 0`) + explicit row target overrides:
        roster_ov = roster_creature_ovs.get(tgt_ab)
        tt = raw_tt
        tf = raw_tf
        if not tt and roster_ov:
            tt = str(roster_ov.get("tt", "")).strip()
        if not tf and roster_ov:
            tf = str(roster_ov.get("tf", "")).strip()

        explicit_team = str(row["target_team"]).strip() if row.get("target_team") else ""
        explicit_tt = str(row["target_type"]).strip() if row.get("target_type") else ""
        explicit_tf = str(row["target_flags"]).strip() if row.get("target_flags") else ""

        if explicit_team:
            fields.append(f'\t\t"AbilityUnitTargetTeam"\t\t\t"{explicit_team}"')
            emitted_top_keys.add("AbilityUnitTargetTeam")
        if tgt_ab == "axe_culling_blade":
            fields.append('\t\t"AbilityUnitTargetType"\t\t\t"DOTA_UNIT_TARGET_HERO | DOTA_UNIT_TARGET_BASIC"')
            fields.append('\t\t"AbilityUnitTargetFlags"\t\t"DOTA_UNIT_TARGET_FLAG_MAGIC_IMMUNE_ENEMIES"')
            emitted_top_keys.update({"AbilityUnitTargetType", "AbilityUnitTargetFlags"})
        elif explicit_tt:
            if "DOTA_UNIT_TARGET_HERO" in explicit_tt and "DOTA_UNIT_TARGET_BASIC" not in explicit_tt and "DOTA_UNIT_TARGET_ALL" not in explicit_tt:
                explicit_tt = f"{explicit_tt} | DOTA_UNIT_TARGET_BASIC"
            fields.append(f'\t\t"AbilityUnitTargetType"\t\t\t"{explicit_tt}"')
            emitted_top_keys.add("AbilityUnitTargetType")
        elif "AbilityUnitTargetType" in kez_top:
            fields.append(f'\t\t"AbilityUnitTargetType"\t\t\t"{kez_top["AbilityUnitTargetType"]}"')
            emitted_top_keys.add("AbilityUnitTargetType")
        elif (
            "DOTA_UNIT_TARGET_HERO" in tt
            and "DOTA_UNIT_TARGET_BASIC" not in tt
            and "DOTA_UNIT_TARGET_ALL" not in tt
        ):
            fields.append(f'\t\t"AbilityUnitTargetType"\t\t\t"{tt} | DOTA_UNIT_TARGET_BASIC"')
            emitted_top_keys.add("AbilityUnitTargetType")

        strip_not_ancients = bool(roster_ov and "DOTA_UNIT_TARGET_FLAG_NOT_ANCIENTS" in roster_ov.get("tf", ""))
        if tgt_ab != "axe_culling_blade":
            if explicit_tf:
                fields.append(f'\t\t"AbilityUnitTargetFlags"\t\t"{explicit_tf}"')
                emitted_top_keys.add("AbilityUnitTargetFlags")
            elif (
                "DOTA_UNIT_TARGET_FLAG_NOT_CREEP_HERO" in tf
                or (strip_not_ancients and "DOTA_UNIT_TARGET_FLAG_NOT_ANCIENTS" in tf)
            ):
                banned_flags = {"DOTA_UNIT_TARGET_FLAG_NOT_CREEP_HERO"}
                if strip_not_ancients:
                    banned_flags.add("DOTA_UNIT_TARGET_FLAG_NOT_ANCIENTS")
                rem_flags = [tok.strip() for tok in tf.split("|") if tok.strip() and tok.strip() not in banned_flags]
                new_tf = " | ".join(rem_flags) if rem_flags else "DOTA_UNIT_TARGET_FLAG_NONE"
                fields.append(f'\t\t"AbilityUnitTargetFlags"\t\t"{new_tf}"')
                emitted_top_keys.add("AbilityUnitTargetFlags")

        for tk, tv in kez_top.items():
            if tk not in emitted_top_keys:
                fields.append(f'\t\t"{tk}"\t\t\t"{tv}"')
                emitted_top_keys.add(tk)

        cd_val = _fmt_kv_scalar(row["cooldown"]) if row.get("cooldown") is not None else None
        if tgt_ab == "kez_switch_weapons" and cd_val is None:
            cd_val = "0"
        mc_val = _fmt_kv_scalar(row["mana_cost"]) if row.get("mana_cost") is not None else None
        if is_innate_target:
            if mc_val is None and len(str(base_def.get("AbilityManaCost", "")).split()) > 1:
                mc_val = str(base_def["AbilityManaCost"]).split()[0]
            if cd_val is None and len(str(base_def.get("AbilityCooldown", "")).split()) > 1:
                cd_val = str(base_def["AbilityCooldown"]).split()[0]
        cr_val = _fmt_kv_scalar(row["cast_range"]) if row.get("cast_range") is not None else None
        chg_val = _fmt_kv_scalar(row["charges"]) if row.get("charges") is not None else None
        crt_val = _fmt_kv_scalar(row["charge_restore_time"]) if row.get("charge_restore_time") is not None else None
        dmg_val = _fmt_kv_scalar(row["ability_damage"]) if row.get("ability_damage") is not None else None
        merged_vals: dict[str, str] = {}
        if kez_spec is not None:
            for vk, vv in kez_spec["vals"].items():
                merged_vals[str(vk)] = _fmt_kv_scalar(vv)
        for vk, vv in (row.get("vals") or {}).items():
            merged_vals[str(vk)] = _fmt_kv_scalar(vv)

        bonus_max_lv = int(row.get("bonus_max_level", 0))
        _apply_overhaul_kv_val_rules(tgt_ab, merged_vals, raw_vpk_av, bonus_max_lv)

        if cd_val is not None:
            fields.append(f'\t\t"AbilityCooldown"\t\t\t"{cd_val}"')
            if "AbilityCooldown" in raw_vpk_av:
                merged_vals["AbilityCooldown"] = cd_val
        if mc_val is not None:
            fields.append(f'\t\t"AbilityManaCost"\t\t\t"{mc_val}"')
            for key in ("AbilityManaCost", "AbilityManacost"):
                if key in raw_vpk_av:
                    merged_vals[key] = mc_val
        if cr_val is not None:
            fields.append(f'\t\t"AbilityCastRange"\t\t\t"{cr_val}"')
            if "AbilityCastRange" in raw_vpk_av:
                merged_vals["AbilityCastRange"] = cr_val
        if chg_val is not None:
            fields.append(f'\t\t"AbilityCharges"\t\t\t"{chg_val}"')
            merged_vals["AbilityCharges"] = chg_val
        if crt_val is not None:
            fields.append(f'\t\t"AbilityChargeRestoreTime"\t"{crt_val}"')
            merged_vals["AbilityChargeRestoreTime"] = crt_val
        if dmg_val is not None:
            fields.append(f'\t\t"AbilityDamage"\t\t\t\t"{dmg_val}"')
            if "AbilityDamage" in raw_vpk_av:
                merged_vals["AbilityDamage"] = dmg_val

        merged_vals.update(disabled_hero_values(tgt_ab, raw_vpk_av))
        if merged_vals:
            fields.extend(_fmt_override_ability_value_lines(merged_vals, raw_vpk_av, ability_name=tgt_ab))

        if fields:
            emitted_names.add(tgt_ab)
            lines.append(f'\t"{tgt_ab}"')
            lines.append("\t{")
            lines.extend(fields)
            lines.append("\t}")

    return lines, emitted_names


def emit_overhaul_units_kv(ctx: CodegenContext, kv_lines: list[str]) -> None:
    from .kv_units import helper_unit_kv

    kv_lines.append(
        f"""\t// Bex & Bogg Shuggoth (`ot_bex_howling_mass`) Spell-Mirroring Bogg Shuggoth Clone
\t"npc_ot_bex_bogg_shuggoth"
\t{{
\t\t"BaseClass"					"npc_dota_creature"
\t\t"Model"						"models/heroes/bex/bex_ultimate.vmdl"
\t\t"SoundSet"					"Hero_Bex"
\t\t"ModelScale"				"1.0"
\t\t"Level"						"1"
\t\t"ConsideredHero"			"0"
\t\t"HasInventory"				"0"
\t\t"BoundsHullName"			"DOTA_HULL_SIZE_HERO"
\t\t"AttackCapabilities"		"DOTA_UNIT_CAP_NO_ATTACK"
\t\t"MovementCapabilities"		"DOTA_UNIT_CAP_MOVE_GROUND"
\t\t"MovementSpeed"				"420"
\t\t"MovementTurnRate"			"0.90"
{helper_unit_kv("npc_ot_bex_bogg_shuggoth")}
\t\t"StatusHealthRegen"			"0.0"
\t\t"VisionDaytimeRange"		"900"
\t\t"VisionNighttimeRange"		"900"
\t\t"BountyXP"					"0"
\t\t"BountyGoldMin"				"0"
\t\t"BountyGoldMax"				"0"
\t\t"precache"
\t\t{{
\t\t\t"model"			"models/heroes/bex/bex_ultimate.vmdl"
\t\t\t"particle"		"particles/units/heroes/hero_bex/bex_rollingmass_cast.vpcf"
\t\t\t"particle"		"particles/units/heroes/hero_bex/bex_rollingmass_destroy.vpcf"
\t\t\t"particle"		"particles/units/heroes/hero_bex/bex_howling_mass_aura.vpcf"
\t\t\t"particle"		"particles/units/heroes/hero_bex/bex_howling_mass_damage.vpcf"
\t\t\t"particle"		"particles/units/heroes/hero_bex/bex_rollingmass_shriek_aoe.vpcf"
\t\t\t"particle"		"particles/units/heroes/hero_bex/bex_shriek_impact.vpcf"
\t\t\t"particle"		"particles/units/heroes/hero_bex/bex_madness_debuff.vpcf"
\t\t\t"particle"		"particles/units/heroes/hero_bex/bex_madness_debuff_status_effect.vpcf"
\t\t}}
\t}}"""
    )


def _gold_text(row: dict[str, Any], language: str, max_level: int) -> str:
    # Expand gold rank series into static localized strings.
    currency = {key: value for key, value in row["vals"].items() if "gold" in key}
    return _interpolate_known_vals(row[language][1], currency, max_level)


def _interpolate_known_vals(text: str, vals: dict[str, Any], max_level: int) -> str:
    def repl(m: re.Match[str]) -> str:
        k = m.group(1)
        if k in vals:
            raw_v = vals[k]
            if isinstance(raw_v, dict):
                hl_raw = raw_v.get("hero_levelup")
                raw_val = raw_v.get("value")
                if hl_raw is not None:
                    step_q = exact(str(hl_raw).strip().lstrip("=") or "0")
                    base_s = _fmt_kv_scalar("0" if raw_val is None else raw_val) or "0"
                    if step_q != 0:
                        base_q = exact(base_s.lstrip("="))
                        iv_raw = raw_v.get("levelup_interval")
                        iv_s = str(iv_raw).strip() if iv_raw is not None else ""
                        iv = max(1, int(exact(iv_s))) if iv_s else 1
                        steps = max(0, (max_level - 1) // iv)
                        lv_max_raw = raw_v.get("levelup_max")
                        lv_max_s = str(lv_max_raw).strip() if lv_max_raw is not None else ""
                        if lv_max_s:
                            lv_max = max(1, int(exact(lv_max_s)))
                            steps = min(steps, max(0, (lv_max - 1) // iv))
                        end_q = base_q + step_q * steps
                        lo_s = present_ability_value(k, decimal_text(abs(base_q)))
                        hi_s = present_ability_value(k, decimal_text(abs(end_q)))
                        return lo_s if lo_s == hi_s else f"{lo_s}–{hi_s}"
                    return present_ability_value(k, base_s).replace(" ", "/")
                base_s = _fmt_kv_scalar("" if raw_val is None else raw_val)
                return present_ability_value(k, base_s).replace(" ", "/")
            return present_ability_value(k, _fmt_kv_scalar(raw_v)).replace(" ", "/")
        return m.group(0)

    return _PCT_TOKEN_RE.sub(repl, text)


def _read_vpk_ability_tooltip_pair(pak: Any, ab_name: str, lang: str) -> tuple[str, str]:
    rel = f"resource/localization/abilities_{lang}.txt"
    if pak is None or rel not in pak:
        return ("", "")
    cache_attr = f"_vpk_ab_loc_{lang}"
    cached = getattr(pak, cache_attr, None)
    if cached is None:
        raw_b = pak[rel].read()
        raw_txt = raw_b.decode("utf-16-le", "replace") if raw_b.startswith(b"\xff\xfe") else raw_b.decode("utf-8-sig", "replace")
        tokens = parse_kv1(raw_txt).get("lang", {}).get("Tokens", {})
        cached = {str(k).lower(): str(v) for k, v in tokens.items()} if isinstance(tokens, dict) else {}
        setattr(pak, cache_attr, cached)
    ab_lo = ab_name.lower()
    stem_lo = ab_lo[:-3] if ab_lo.endswith("_ad") else ab_lo
    raw_title = cached.get(f"dota_tooltip_ability_{ab_lo}") or cached.get(f"dota_tooltip_ability_{stem_lo}") or ""
    desc = cached.get(f"dota_tooltip_ability_{ab_lo}_description") or cached.get(f"dota_tooltip_ability_{stem_lo}_description") or ""
    return (_strip_ad_omg_suffix(raw_title), desc.strip())


def build_overhaul_localization_tokens(ctx: CodegenContext) -> tuple[list[tuple[str, str]], list[tuple[str, str]]]:
    rows: list[dict[str, Any]] = ctx.overhaul_rows
    max_level = int(ctx.balance_sections["bodyForge"]["maxCommanderLevel"])
    custom_ab_defs: dict[str, dict[str, Any]] = getattr(ctx, "overhaul_custom_ab_defs", {})
    zh_tokens: list[tuple[str, str]] = [
        ("npc_ot_bex_bogg_shuggoth", "波格"),
        ("DOTA_Tooltip_ability_ot_bloodseeker_blood_mist_scepter_Description", "被动获得血雾。溢出治疗转为全伤害护盾，最多为最大生命的 %max_barrier_pct%%%。普攻或施法后自动激荡血雾，使自身与 %radius% 码内的敌人每秒受到施法者最大生命 %max_hp_dps_pct%%% 的魔法伤害并减速 %movement_slow%%%，生命值过低时自动平息。"),
    ]
    en_tokens: list[tuple[str, str]] = [
        ("npc_ot_bex_bogg_shuggoth", "Bogg Shuggoth"),
        ("DOTA_Tooltip_ability_ot_bloodseeker_blood_mist_scepter_Description", "Passively grants Blood Mist. Overhealing converts into a barrier up to %max_barrier_pct%%% Max HP. Attacking or casting triggers the Blood Mist aura, dealing %max_hp_dps_pct%%% Max HP/s magical damage and %movement_slow%%% slow in %radius% radius while above the health floor."),
    ]
    if "ot_marci_grapple_throw" in custom_ab_defs:
        zh_tokens.extend([
            ("DOTA_Tooltip_ability_ot_marci_grapple_throw", "搬运投掷"),
            ("DOTA_Tooltip_ability_ot_marci_grapple_throw_Description", MARCI_THROW_DESC_ZH),
        ])
        en_tokens.extend([
            ("DOTA_Tooltip_ability_ot_marci_grapple_throw", "Dispose Throw"),
            ("DOTA_Tooltip_ability_ot_marci_grapple_throw_Description", "Hurls all held units to the target area, dealing Dispose damage + %bonus_dmg_per_thrown_unit% bonus damage per thrown unit and slowing."),
        ])

    # Strict <=4-char Chinese localization (`技能特效`) for all lazy `npc_ot_abpfx_*` precache carriers:
    pfx_plan = resolve_commander_ability_pfx_plan(ctx.addon_dir, ctx.pak, ctx.commanders_rows)
    for carrier_unit in sorted(pfx_plan.ability_extra_precache):
        zh_tokens.append((carrier_unit, "技能特效"))
        en_tokens.append((carrier_unit, "Ability VFX Carrier"))

    # Clean Invoker `_ad` ability titles without `（OMG）` / `(AD)` suffixes:
    for inv_ab in INVOKER_AD_ABILITIES:
        inv_t_zh, _ = _read_vpk_ability_tooltip_pair(ctx.pak, inv_ab, "schinese")
        inv_t_en, _ = _read_vpk_ability_tooltip_pair(ctx.pak, inv_ab, "english")
        if inv_t_zh:
            zh_tokens.append((f"DOTA_Tooltip_ability_{inv_ab}", inv_t_zh))
        if inv_t_en:
            en_tokens.append((f"DOTA_Tooltip_ability_{inv_ab}", inv_t_en))
    zh_tokens.append((
        "DOTA_Tooltip_ability_invoker_deafening_blast_ad_Description",
        DEAFENING_BLAST_DESC_ZH,
    ))
    en_tokens.append((
        "DOTA_Tooltip_ability_invoker_deafening_blast_ad_Description",
        "Unleashes 12 mighty sonic waves in a 360° ring around the caster, dealing magical damage while knocking back and disarming all enemies struck.",
    ))

    # Localized tooltips for all visible overhaul modifiers (loaded from data/ui/overhaul_modifiers_loc.jsonl):
    values_by_target = {row["target_ability"]: row["vals"] for row in rows}
    mod_loc_path = ctx.data_dir / "ui" / "overhaul_modifiers_loc.jsonl"
    seen_oh_mods: set[str] = set()
    for mod_row in load_jsonl(mod_loc_path):
        mod_name = str(mod_row.get("mod") or "").strip()
        zh_pair = mod_row.get("zh")
        en_pair = mod_row.get("en")
        if (
            not mod_name
            or mod_name in seen_oh_mods
            or not isinstance(zh_pair, list) or len(zh_pair) != 2
            or not isinstance(en_pair, list) or len(en_pair) != 2
        ):
            raise ValueError(f"{mod_loc_path}: invalid or duplicate overhaul modifier entry {mod_row!r}")
        seen_oh_mods.add(mod_name)
        t_zh, d_zh = str(zh_pair[0]), str(zh_pair[1])
        t_en, d_en = str(en_pair[0]), str(en_pair[1])
        source = mod_row.get("source")
        if source is not None:
            src_key = str(source).strip()
            if src_key not in values_by_target:
                raise ValueError(f"{mod_loc_path}: unknown source ability {src_key!r} on {mod_name}")
            d_zh = _interpolate_known_vals(d_zh, values_by_target[src_key], max_level)
            d_en = _interpolate_known_vals(d_en, values_by_target[src_key], max_level)
        zh_tokens.append((f"DOTA_Tooltip_{mod_name}", _escape_literal_pct_for_dota_loc(t_zh)))
        zh_tokens.append((f"DOTA_Tooltip_{mod_name}_Description", _escape_literal_pct_for_dota_loc(d_zh)))
        en_tokens.append((f"DOTA_Tooltip_{mod_name}", _escape_literal_pct_for_dota_loc(t_en)))
        en_tokens.append((f"DOTA_Tooltip_{mod_name}_Description", _escape_literal_pct_for_dota_loc(d_en)))

    lua_rows = sorted(
        (r for r in rows if str(r["runtime_ability"]) != str(r["target_ability"])),
        key=lambda r: str(r["runtime_ability"]),
    )
    native_rows = sorted(
        (r for r in rows if str(r["runtime_ability"]) == str(r["target_ability"])),
        key=lambda r: str(r["target_ability"]),
    )

    for row in lua_rows:
        rt_ab = str(row["runtime_ability"])
        rt_def = ctx.all_ab_defs_for_compat.get(rt_ab)
        valid_rt_keys: set[str] = set(_extract_flat_vpk_ability_values(rt_def).keys())
        valid_rt_keys.update(str(k) for k in (row.get("vals") or {}).keys())
        title_zh = _escape_literal_pct_for_dota_loc(str(row["zh"][0]))
        title_en = _escape_literal_pct_for_dota_loc(str(row["en"][0]))
        notes_zh = _escape_literal_pct_for_dota_loc(_gold_text(row, "zh", max_level), valid_rt_keys)
        notes_en = (
            f"<font color='#F0C869'>[{title_en}]</font> "
            f"{_escape_literal_pct_for_dota_loc(_gold_text(row, 'en', max_level), valid_rt_keys)}"
        )
        zh_tokens.append((f"DOTA_Tooltip_ability_{rt_ab}", title_zh))
        zh_tokens.append((f"DOTA_Tooltip_ability_{rt_ab}_Description", notes_zh))
        en_tokens.append((f"DOTA_Tooltip_ability_{rt_ab}", title_en))
        en_tokens.append((f"DOTA_Tooltip_ability_{rt_ab}_Description", notes_en))
        if row.get("shard_zh"):
            zh_tokens.append((f"DOTA_Tooltip_ability_{rt_ab}_shard_Description", _escape_literal_pct_for_dota_loc(str(row["shard_zh"]), valid_rt_keys)))
        if row.get("shard_en"):
            en_tokens.append((f"DOTA_Tooltip_ability_{rt_ab}_shard_Description", _escape_literal_pct_for_dota_loc(str(row["shard_en"]), valid_rt_keys)))
        if row.get("scepter_zh"):
            zh_tokens.append((f"DOTA_Tooltip_ability_{rt_ab}_scepter_Description", _escape_literal_pct_for_dota_loc(str(row["scepter_zh"]), valid_rt_keys)))
        if row.get("scepter_en"):
            en_tokens.append((f"DOTA_Tooltip_ability_{rt_ab}_scepter_Description", _escape_literal_pct_for_dota_loc(str(row["scepter_en"]), valid_rt_keys)))

    for row in native_rows:
        tgt_ab = str(row["target_ability"])
        _base_t_zh, base_d_zh = _read_vpk_ability_tooltip_pair(ctx.pak, tgt_ab, "schinese")
        _base_t_en, base_d_en = _read_vpk_ability_tooltip_pair(ctx.pak, tgt_ab, "english")
        tgt_def = ctx.all_ab_defs_for_compat.get(tgt_ab)
        valid_tgt_keys: set[str] = set(_extract_flat_vpk_ability_values(tgt_def).keys())
        valid_tgt_keys.update(str(k) for k in (row.get("vals") or {}).keys())
        title_zh = _escape_literal_pct_for_dota_loc(str(row["zh"][0]))
        notes_zh = _escape_literal_pct_for_dota_loc(_gold_text(row, "zh", max_level), valid_tgt_keys)
        if notes_zh:
            notes_zh = f"<font color='#F0C869'>强化：</font>{notes_zh}"
        notes_en = (
            f"<font color='#F0C869'>[{_escape_literal_pct_for_dota_loc(str(row['en'][0]))}]</font> "
            f"{_escape_literal_pct_for_dota_loc(_gold_text(row, 'en', max_level), valid_tgt_keys)}"
        )
        if tgt_ab in NATIVE_HERO_DISABLED_SPECIALS:
            base_d_zh = native_base(ctx, tgt_ab, 0, for_ability_tooltip=True)
            base_d_en = native_base(ctx, tgt_ab, 1, for_ability_tooltip=True)
        key = f"DOTA_Tooltip_ability_{tgt_ab}_Description"
        zh_tokens.append((key, "<br><br>".join(filter(None, (base_d_zh, notes_zh)))))
        en_tokens.append((key, "<br><br>".join(filter(None, (base_d_en, notes_en)))))
        if row.get("shard_zh"):
            zh_tokens.append((f"DOTA_Tooltip_ability_{tgt_ab}_shard_Description", _escape_literal_pct_for_dota_loc(str(row["shard_zh"]), valid_tgt_keys)))
        if row.get("shard_en"):
            en_tokens.append((f"DOTA_Tooltip_ability_{tgt_ab}_shard_Description", _escape_literal_pct_for_dota_loc(str(row["shard_en"]), valid_tgt_keys)))
        if row.get("scepter_zh"):
            zh_tokens.append((f"DOTA_Tooltip_ability_{tgt_ab}_scepter_Description", _escape_literal_pct_for_dota_loc(str(row["scepter_zh"]), valid_tgt_keys)))
        if row.get("scepter_en"):
            en_tokens.append((f"DOTA_Tooltip_ability_{tgt_ab}_scepter_Description", _escape_literal_pct_for_dota_loc(str(row["scepter_en"]), valid_tgt_keys)))

    # Native IDs can remain visible in unbound previews even when play uses a
    # replacement. Resolve its own fields before copying text to the source ID,
    # and override/blank scepter & shard tokens so SummaryDescription never leaks
    # obsolete vanilla placeholders (`%soldier_count%`, `%dot_duration%`, etc.).
    by_target = {row["target_ability"]: row for row in rows}
    preview_names = set(NATIVE_HERO_DISABLED_SPECIALS) | {r["target_ability"] for r in lua_rows}
    for name in sorted(preview_names):
        row = by_target.get(name)
        if row and row["runtime_ability"] == name:
            continue
        for index, (lang, tokens) in enumerate((("zh", zh_tokens), ("en", en_tokens))):
            if row:
                desc = _escape_literal_pct_for_dota_loc(
                    _interpolate_known_vals(row[lang][1], row["vals"], max_level)
                )
                if desc:
                    tokens.append((f"DOTA_Tooltip_ability_{name}_Description", desc))
                for upg in ("scepter", "shard"):
                    raw_upg = row.get(f"{upg}_{lang}")
                    upg_desc = (
                        _escape_literal_pct_for_dota_loc(
                            _interpolate_known_vals(str(raw_upg), row["vals"], max_level)
                        )
                        if raw_upg
                        else ""
                    )
                    tokens.append((f"DOTA_Tooltip_ability_{name}_{upg}_Description", upg_desc))
            else:
                desc = native_base(ctx, name, index, for_ability_tooltip=True)
                if desc:
                    tokens.append((f"DOTA_Tooltip_ability_{name}_Description", desc))

    _REFACTORED_ABILITY_VAL_LABELS: dict[str, tuple[tuple[str, str, str], ...]] = {
        "sven_warcry": (
            ("radius", "威慑范围：", "INTIMIDATE RADIUS:"),
            ("damage_reduction_pct", "%敌军全伤害降低：", "%ENEMY DAMAGE REDUCTION:"),
            ("damage_block", "每层格挡伤害：", "BLOCK PER WARD:"),
            ("self_barrier", "魔晶施放护盾：", "SHARD CAST BARRIER:"),
            ("max_shield", "魔晶护盾上限：", "SHARD BARRIER CAP:"),
        ),
        "broodmother_insatiable_hunger": (
            ("barrier_amount", "甲壳护盾：", "CHITIN BARRIER:"),
            ("barrier_cap", "护盾上限：", "BARRIER CAP:"),
            ("siphon_damage", "噬咬魔法伤害：", "SIPHON MAGIC DAMAGE:"),
            ("summon_vuln_pct", "%召唤物易伤：", "%SUMMON VULNERABILITY:"),
        ),
        "omniknight_guardian_angel": (
            ("pulse_radius", "圣光柱范围：", "PILLAR RADIUS:"),
            ("base_pulse_damage", "圣光柱基础伤害：", "BASE PILLAR DAMAGE:"),
            ("max_burst_damage", "蓄能爆发上限：", "HOLY CHARGE CAP:"),
            ("heal_pct", "%伤害治疗转化：", "%DAMAGE TO HEAL:"),
        ),
        "dazzle_shadow_wave": (
            ("echo_damage", "回响物理伤害：", "ECHO PHYSICAL DAMAGE:"),
            ("echo_heal", "回响自身治疗：", "ECHO SELF HEAL:"),
            ("blight_duration", "减疗持续时间：", "BLIGHT DURATION:"),
            ("enemy_heal_reduc_pct", "%敌军治疗削减：", "%ENEMY HEAL REDUCTION:"),
            ("scepter_nova_damage", "神杖新星伤害：", "SCEPTER NOVA DAMAGE:"),
        ),
        "bex_madness": (
            ("boss_overload_damage", "首领过载爆发伤害：", "BOSS OVERLOAD DAMAGE:"),
        ),
        "razor_static_link": (
            ("drain_attack", "每层削弱攻击：", "ATTACK SAP PER STACK:"),
            ("drain_dps", "每秒汲取伤害：", "LIFEDRAIN MAGIC DPS:"),
            ("max_stacks", "最大电荷层数：", "MAX COIL STACKS:"),
            ("snap_base_damage", "引爆基础伤害：", "SNAP BASE DAMAGE:"),
            ("snap_damage_per_stack", "每层引爆伤害：", "SNAP DAMAGE PER STACK:"),
            ("snap_heal_pct", "%引爆治疗比例：", "%SNAP HEAL:"),
        ),
    }
    for ab_k, val_specs in _REFACTORED_ABILITY_VAL_LABELS.items():
        for vk, lbl_zh, lbl_en in val_specs:
            zh_tokens.append((f"DOTA_Tooltip_ability_{ab_k}_{vk}", lbl_zh))
            en_tokens.append((f"DOTA_Tooltip_ability_{ab_k}_{vk}", lbl_en))

    zh_tokens.append(("DOTA_Tooltip_ability_bex_madness_Note1", ""))
    en_tokens.append(("DOTA_Tooltip_ability_bex_madness_Note1", ""))

    return zh_tokens, en_tokens


def emit_overhauls_ts_catalog(ctx: CodegenContext) -> None:
    rows: list[dict[str, Any]] = ctx.overhaul_rows
    max_level = int(ctx.balance_sections["bodyForge"]["maxCommanderLevel"])
    out_path = ctx.addon_dir / "src" / "vscripts" / "data" / "overhauls_generated.ts"

    linked_abs: set[str] = set()
    for r in rows:
        linked_abs.add(str(r["target_ability"]))
        for lk in r.get("linked_abilities") or []:
            linked_abs.add(str(lk))
    linked_abs.update(INVOKER_AD_ABILITIES)
    linked_native_fallback_keys: dict[str, tuple[str, ...]] = {
        "dazzle_nothl_projection": ("poison_touch_hex",),
    }
    required_linked_fallback_keys: dict[str, set[str]] = {
        "ursa_earthshock": {"shock_radius"},
        "shredder_whirling_death": {"stat_loss_pct", "stat_loss_univ"},
        "dazzle_nothl_projection": {"poison_touch_hex"},
    }
    ab_dir = ctx.addon_dir / "src" / "vscripts" / "units" / "abilities"
    if ab_dir.is_dir():
        for ts_fp in sorted(ab_dir.glob("ot_overhaul_*.ts")):
            ts_txt = _strip_ts_comments(ts_fp.read_text(encoding="utf-8"))
            for lm in _GET_LINKED_SPECIAL_RE.finditer(ts_txt):
                lk_ab, lk_key = lm.group(1), lm.group(2)
                linked_abs.add(lk_ab)
                required_linked_fallback_keys.setdefault(lk_ab, set()).add(lk_key)
    linked_abs.update(required_linked_fallback_keys)

    lines: list[str] = [
        "// Auto-generated by scripts/gen_tavern_kv.py — DO NOT EDIT BY HAND",
        'import type { AbilityOverhaulSpec, CommanderBirthKitSpec, OverhaulValScalarOrArray } from "./overhaul_types";',
        'export type { AbilityOverhaulSpec, CommanderBirthKitSpec, OverhaulValScalarOrArray } from "./overhaul_types";',
        "",
        *effect_catalog_ts(ctx),
        "export const HERO_HOOK_VALUES = {",
        *(f"    {key}: {ts_num(val)}," for key, val in hook_values().items()),
        "} as const;",
        "const OVERHAUL_SPECS_GEN: readonly AbilityOverhaulSpec[] = [",
    ]

    by_target: dict[str, list[str]] = {}
    by_runtime: dict[str, list[str]] = {}
    default_swap_map: dict[str, str] = {}
    projections: dict[int | float, float] = {}

    for r in rows:
        oid = str(r["id"])
        tgt = str(r["target_ability"])
        rt = str(r["runtime_ability"])
        by_target.setdefault(tgt, []).append(oid)
        by_runtime.setdefault(rt, []).append(oid)
        if rt != tgt:
            default_swap_map[tgt] = rt

        val_parts: list[str] = []
        for vk, vv in sorted((r.get("vals") or {}).items()):
            parsed_v = _parse_val_nums(vv)
            _record_native_projections(projections, f"{oid}.{vk}", parsed_v)
            if isinstance(parsed_v, list):
                val_parts.append(f"{ts_str(vk)}: [{', '.join(ts_num(x) for x in parsed_v)}]")
            else:
                val_parts.append(f"{ts_str(vk)}: {ts_num(parsed_v)}")
        clean_desc_zh = _interpolate_known_vals(str(r["zh"][1]), r["vals"], max_level).replace("%%", "%")
        lines.append(
            f"    {{ id: {ts_str(oid)}, heroNpc: {ts_str(str(r['hero_npc']))}, "
            f"targetAbility: {ts_str(tgt)}, "
            f"runtimeAbility: {ts_str(rt)}, "
            f"unlockLevel: {int(r.get('unlock_level', 0))}, "
            f"damageType: {ts_str(str(r.get('damage_type', '')))}, "
            f"titleZh: {ts_str(str(r['zh'][0]))}, descZh: {ts_str(clean_desc_zh)}, "
            f"vals: {{ {', '.join(val_parts)} }} }},"
        )

    lines.extend([
        "];",
        "",
        "export const OVERHAUL_BY_ID_GEN: Readonly<Record<string, AbilityOverhaulSpec | undefined>> = {",
        *(f"    {ts_str(str(r['id']))}: OVERHAUL_SPECS_GEN[{idx}]," for idx, r in enumerate(rows)),
        "};",
        "",
        "export const OVERHAUL_IDS_BY_TARGET_AB_GEN: Readonly<Record<string, readonly string[] | undefined>> = {",
        *(f"    {ts_str(k)}: [{', '.join(ts_str(x) for x in v)}]," for k, v in sorted(by_target.items())),
        "};",
        "",
        "export const OVERHAUL_IDS_BY_RUNTIME_AB_GEN: Readonly<Record<string, readonly string[] | undefined>> = {",
        *(f"    {ts_str(k)}: [{', '.join(ts_str(x) for x in v)}]," for k, v in sorted(by_runtime.items())),
        "};",
        "",
        "export const OVERHAUL_TARGET_TO_RUNTIME_AB_GEN: Readonly<Record<string, string | undefined>> = {",
        *(f"    {ts_str(k)}: {ts_str(v)}," for k, v in sorted(default_swap_map.items())),
        "};",
        "",
        "export const OVERHAUL_RUNTIME_TO_TARGET_AB_GEN: Readonly<Record<string, string | undefined>> = {",
        *(f"    {ts_str(v)}: {ts_str(k)}," for k, v in sorted(default_swap_map.items())),
        "};",
        "",
        "export const OVERHAUL_LINKED_FALLBACK_VALS_GEN: Readonly<Record<string, Readonly<Record<string, OverhaulValScalarOrArray>> | undefined>> = {",
    ])

    for lk_ab in sorted(linked_abs):
        adef = ctx.all_ab_defs_for_compat.get(lk_ab, {})
        flat_map = _extract_flat_vpk_ability_values(adef)
        raw_native_def = ctx.native_ab_defs.get(lk_ab) or ctx.native_ability_sources.get(lk_ab)
        req_keys = required_linked_fallback_keys.get(lk_ab, set())
        native_keys = set(linked_native_fallback_keys.get(lk_ab, ())) | req_keys
        if native_keys and isinstance(raw_native_def, dict):
            native_flat = _extract_flat_vpk_ability_values(raw_native_def)
            for nk in native_keys:
                if nk not in flat_map and nk in native_flat:
                    flat_map[nk] = native_flat[nk]
        for src_def in (adef, raw_native_def):
            if not isinstance(src_def, dict):
                continue
            if src_def.get("AbilityDamage"):
                flat_map.setdefault("AbilityDamage", _fmt_kv_scalar(src_def["AbilityDamage"]))
            if src_def.get("AbilityDuration"):
                flat_map.setdefault("AbilityDuration", _fmt_kv_scalar(src_def["AbilityDuration"]))
        if "AbilityDuration" in req_keys and "AbilityDuration" not in flat_map and "duration" in flat_map:
            flat_map["AbilityDuration"] = flat_map["duration"]
        missing_req = sorted(rk for rk in req_keys if rk not in flat_map)
        if missing_req:
            raise ValueError(
                f"OVERHAUL_LINKED_FALLBACK_VALS_GEN: {lk_ab} missing required linked fallback keys {missing_req}"
            )
        kv_entries: list[str] = []
        for fk, fv in sorted(flat_map.items()):
            pv = _parse_val_nums(fv)
            _record_native_projections(projections, f"{lk_ab}.{fk}", pv)
            if isinstance(pv, list):
                kv_entries.append(f"{ts_str(fk)}: [{', '.join(ts_num(x) for x in pv)}]")
            else:
                kv_entries.append(f"{ts_str(fk)}: {ts_num(pv)}")
        lines.append(f"    {ts_str(lk_ab)}: {{ {', '.join(kv_entries)} }},")

    # Keep the projection table available independently to client item
    # modifiers. Ability amount readers need no hero catalog import.
    projection_lines = [
        "// Auto-generated by scripts/gen_tavern_kv.py — DO NOT EDIT BY HAND",
        "export const OVERHAUL_NATIVE_PROJECTIONS: Readonly<Record<number, number | undefined>> = {",
        *(f"    [{ts_num(source)}]: {ts_num(projection)}," for source, projection in sorted(projections.items())),
        "};",
    ]
    projection_path = ctx.addon_dir / "src/vscripts/shared/ability_projections_generated.ts"
    write_text_if_changed(projection_path, "\n".join(projection_lines) + "\n")

    lines.extend([
        "};",
        "",
        "export const INVOKER_BIRTH_KITS_BY_UID_GEN: Readonly<Record<string, CommanderBirthKitSpec | undefined>> = {",
    ])
    for cm in ctx.commanders_rows:
        bko = cm.get("birth_kit_override")
        if isinstance(bko, dict):
            uid = str(cm["uid"])
            lines.append(
                f"    {ts_str(uid)}: {{ uid: {ts_str(uid)}, "
                f"innate0: {ts_str(str(bko.get('innate0', '')))}, "
                f"basic0: {ts_str(str(bko.get('basic0', '')))}, "
                f"basic1: {ts_str(str(bko.get('basic1', '')))}, "
                f"basic2: {ts_str(str(bko.get('basic2', '')))}, "
                f"ult0: {ts_str(str(bko.get('ult0', '')))} }},"
            )
    lines.append("};")
    write_text_if_changed(out_path, "\n".join(lines) + "\n")
