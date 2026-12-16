"""Constants, rig/VFX rule loader, and KV/Lua formatting helpers for `scripts/roster/`."""

from __future__ import annotations

import math
from pathlib import Path
from tavern.numeric_scale import decimal_text, exact, quantize_int_fraction
import re
from typing import Any

from arcade_linux.vpk_loadout_lib import (
    DEFAULT_RIG_MATERIAL_GROUPS,
    NS_EXTRA_PRECACHE_PARTICLES,
    extract_unit_loadout,
    load_jsonl,
)


LUA_CHUNK_SIZE = 100
NIAN_PORTRAIT_URI = "s2r://panorama/images/econ/items/courier/nian_courier/nian_courier_png.vtex"

HERO_BOSS_IDLE_LOOP_BY_NPC: dict[str, str] = {
    "npc_dota_hero_sven": "Hero_Sven.IdleLoop.Automaton",
    "npc_dota_hero_legion_commander": "Hero_LegionCommander.IdleLoop.Automaton",
    "npc_dota_hero_bristleback": "Hero_Bristleback.IdleLoop.Automaton",
    "npc_dota_hero_tidehunter": "Hero_Tidehunter.IdleLoop.Automaton",
    "npc_dota_hero_lich": "Hero_Lich.IdleLoop.Automaton",
    "npc_dota_hero_life_stealer": "Hero_LifeStealer.IdleLoop.Automaton",
    "npc_dota_hero_pugna": "Hero_Pugna.IdleLoop.Automaton",
    "npc_dota_hero_morphling": "Hero_Morphling.IdleLoop.Automaton",
    "npc_dota_hero_oracle": "Hero_Oracle.IdleLoop.Automaton",
    "npc_dota_hero_axe": "Hero_Axe.IdleLoop.Automaton",
    "npc_dota_hero_ringmaster": "Hero_RingMaster.IdleLoop",
}

NON_ROSTER_CONSTRUCT_ROLES: frozenset[str] = frozenset({
    "EDICT_SHATTER_PROP",
    "DIRE_HEART_CONSTRUCT",
    "SOVEREIGN_CRYSTAL",
    "TRAINING_DUMMY",
})

PURE_STAT_KV_AURA_SUFFIXES: tuple[str, ...] = (
    "_war_banner_aura",
    "_conduit_haste_aura",
    "_bastion_ward_aura",
)

PURE_STAT_KV_AURA_PROP_MAP: dict[str, str] = {
    "bonus_dmg_pct": "MODIFIER_PROPERTY_BASEDAMAGEOUTGOING_PERCENTAGE",
    "bonus_as": "MODIFIER_PROPERTY_ATTACKSPEED_BONUS_CONSTANT",
    "bonus_ms_pct": "MODIFIER_PROPERTY_MOVESPEED_BONUS_PERCENTAGE",
    "spell_amp_pct": "MODIFIER_PROPERTY_SPELL_AMPLIFY_PERCENTAGE",
    "mp_regen": "MODIFIER_PROPERTY_MANA_REGEN_CONSTANT",
    "bonus_armor": "MODIFIER_PROPERTY_PHYSICAL_ARMOR_BONUS",
    "bonus_mr_pct": "MODIFIER_PROPERTY_MAGICAL_RESISTANCE_BONUS",
    "hp_regen": "MODIFIER_PROPERTY_HEALTH_REGEN_CONSTANT",
}

COMMANDER_SYNERGY_TAG_ZH: dict[str, str] = {
    "AEGIS_BARRIER": "护盾减伤", "AERIAL_LONG_RANGE": "远程输出", "AMBUSH_BACKSTAB_CRIT": "背刺暴击",
    "ARTILLERY_SPLASH": "范围轰炸", "BLOODLUST_ATTACK_SPEED": "高攻速", "BLOOD_SACRIFICE_BERSERK": "燃血输出",
    "BROOD_SWARM_DEVOUR": "召唤虫群", "CHAIN_LIGHTNING_TEMPEST": "雷电链伤", "CHAOS_CLEAVE_DOOM": "范围重击",
    "CHITIN_CARAPACE_THORNS": "护甲反伤", "CHRONO_SPELL_ECHO": "技能回响", "CONSTRUCT_ENERGY_SHIELD": "能量护盾",
    "CORPSE_REANIMATION": "亡灵召唤", "DECAY_CURSE_FEAR": "诅咒削弱", "DECOY_PUPPET_TAUNT": "嘲讽控场",
    "ENTANGLE_ROOT": "缠绕定身", "FREEZE_CHILL_SLOW": "冰霜减速", "GLACIAL_ARMOR_BULWARK": "寒冰护甲",
    "HELLFIRE_IGNITE_DOT": "持续灼烧", "HEX_POLYMORPH_CHAOS": "妖术变形", "HOLY_HEAL_MORALE": "治疗增益",
    "LIVING_REGEN": "生命恢复", "LOW_HP_ENRAGE": "残血爆发", "MARTIAL_COUNTER_EVADE": "闪避反击",
    "MIRAGE_ILLUSION_SWARM": "分身幻象", "MULTICAST_GAMBLE_SPIKE": "多重施法", "NATURE_FAE_SWARM": "自然召唤",
    "PETRIFY_ARMOR_PIERCE": "护甲削减", "PIRATE_PLUNDER_BOUNTY": "额外赏金", "PURE_MANA_SCALING": "法力纯伤",
    "RETALIATION_ARMOR": "护甲反击", "RIPTIDE_WET_SHRED": "破甲减抗", "SANDSTORM_MISS_BLIND": "致盲落空",
    "SHATTER_CRIT_BURST": "冰霜爆发", "SMOKE_BLIND_EVASION": "烟幕闪避", "SOLAR_PHARAOH_CURSE": "烈日诅咒",
    "STAMPEDE_STUN_KNOCKBACK": "冲锋眩晕", "TENTACLE_PULL_ROOT": "拉扯控制", "TURRET_OVERCLOCK": "火力倾泻",
    "VAMPIRIC_LEECH": "攻击吸血", "VENOM_ACID_SHRED": "剧毒破甲", "VORTEX_GRAVITY_GROUP": "聚怪控场",
}

BASE_ABILITY_VPCFS: tuple[str, ...] = (
    "particles/generic_gameplay/generic_lifesteal.vpcf",
    "particles/generic_gameplay/generic_hit_blood.vpcf",
    "particles/units/heroes/hero_mars/mars_shield_bash.vpcf",
    "particles/units/heroes/hero_sven/sven_spell_great_cleave.vpcf",
    "particles/units/heroes/hero_skywrath_mage/skywrath_mage_arcane_bolt.vpcf",
    "particles/units/heroes/hero_silencer/silencer_glaives_of_wisdom.vpcf",
    "particles/units/heroes/hero_magnataur/magnataur_shockwave.vpcf",
    "particles/units/heroes/hero_tinker/tinker_missile.vpcf",
    "particles/units/heroes/hero_lich/lich_chain_frost.vpcf",
    "particles/units/heroes/hero_tiny/tiny_craggy_cleave.vpcf",
    "particles/units/heroes/hero_templar_assassin/templar_assassin_ambient.vpcf",
    "particles/units/heroes/hero_templar_assassin/templar_assassin_psi_blade.vpcf",
    "particles/units/heroes/hero_templar_assassin/templar_assassin_base_attack.vpcf",
    "particles/econ/items/templar_assassin/templar_assassin_focal/ta_focal_psi_blade.vpcf",
    "particles/econ/items/templar_assassin/templar_assassin_focal/ta_focal_base_attack.vpcf",
    "particles/units/heroes/hero_skeletonking/wraith_king_ghosts_ambient.vpcf",
    "particles/units/heroes/hero_skeletonking/wraith_king_reincarnate.vpcf",
    "particles/units/heroes/hero_skeletonking/wraith_king_reincarnate_slow_debuff.vpcf",
    "particles/units/heroes/hero_skeletonking/skeleton_king_weapon_blur_critical.vpcf",
    "particles/units/heroes/hero_dragon_knight/dragon_knight_breathe_fire.vpcf",
    "particles/units/heroes/hero_jakiro/jakiro_dual_breath_ice.vpcf",
    "particles/units/heroes/hero_dragon_knight/dragon_knight_shard_fireball.vpcf",
    "particles/units/heroes/hero_visage/visage_stone_form.vpcf",
    "particles/neutral_fx/mud_golem_hurl_boulder.vpcf",
    "particles/neutral_fx/mud_golem_hurl_boulder_explode.vpcf",
    "particles/neutral_fx/skeleton_spawn.vpcf",
    "particles/units/heroes/hero_lone_druid/lone_druid_savage_roar.vpcf",
    "particles/units/heroes/hero_lone_druid/lone_druid_bear_entangle.vpcf",
    "particles/units/heroes/hero_treant/treant_overgrowth_vines.vpcf",
    "particles/units/heroes/hero_undying/undying_fg_aura.vpcf",
    "particles/units/heroes/hero_undying/undying_decay.vpcf",
    "particles/units/heroes/hero_marci/marci_unleash_cast.vpcf",
    "particles/units/heroes/hero_marci/marci_unleash_pulse.vpcf",
    "particles/units/heroes/hero_sven/sven_spell_gods_strength.vpcf",
    "particles/units/heroes/hero_dawnbreaker/dawnbreaker_solar_guardian_landing.vpcf",
    "particles/units/heroes/hero_jakiro/jakiro_liquid_fire_explosion.vpcf",
    "particles/units/heroes/hero_muerta/muerta_gunslinger.vpcf",
    "particles/units/heroes/hero_muerta/muerta_pierce_the_veil_spell_amp_bonus_glow.vpcf",
    "particles/neutral_fx/neutral_prowler_shaman_stomp.vpcf",
    "particles/neutral_fx/thunder_lizard_frenzy.vpcf",
    "particles/neutral_fx/thunderlizard_aghs_attack_explosion.vpcf",
    "particles/units/heroes/hero_rattletrap/clock_overclock_buff.vpcf",
    "particles/units/heroes/hero_rattletrap/rattletrap_rocket_flare_explosion.vpcf",
    "particles/units/heroes/hero_gyrocopter/gyro_calldown_explosion.vpcf",
    "particles/units/heroes/hero_legion_commander/legion_commander_duel_ring.vpcf",
    "particles/units/heroes/hero_necrolyte/necrolyte_scythe_start.vpcf",
    "particles/units/heroes/hero_axe/axe_culling_blade_kill.vpcf",
    "particles/units/heroes/hero_disruptor/disruptor_glimpse_targetstart.vpcf",
    "particles/units/heroes/hero_disruptor/disruptor_glimpse_travel.vpcf",
    "particles/units/heroes/hero_disruptor/disruptor_glimpse_targetend.vpcf",
    "particles/units/heroes/hero_faceless_void/faceless_void_timedialate.vpcf",
    "particles/units/heroes/hero_vengeful/vengeful_nether_swap.vpcf",
    "particles/units/heroes/hero_vengeful/vengeful_nether_swap_target.vpcf",
    "particles/units/heroes/hero_wisp/wisp_tether.vpcf",
    "particles/units/heroes/hero_puck/puck_waning_rift.vpcf",
    "particles/units/heroes/hero_puck/puck_illusory_orb_blink_out.vpcf",
    "particles/generic_gameplay/generic_silenced.vpcf",
    "particles/units/heroes/hero_nyx_assassin/nyx_assassin_spiked_carapace.vpcf",
    "particles/units/heroes/hero_phantom_lancer/phantom_lancer_spawn_illusion.vpcf",
    "particles/units/heroes/hero_dark_seer/dark_seer_wall_of_replica_replicate.vpcf",
    "particles/units/heroes/hero_broodmother/broodmother_spiderlings_spawn.vpcf",
    "particles/units/heroes/hero_phoenix/phoenix_fire_spirit_ground.vpcf",
    "particles/units/heroes/hero_phoenix/phoenix_supernova_reborn.vpcf",
    "particles/units/heroes/hero_sandking/sandking_caustic_finale_explode.vpcf",
    "particles/items3_fx/gleipnir_root.vpcf",
    *NS_EXTRA_PRECACHE_PARTICLES,
)

_PLACEHOLDER_RE = re.compile(r"\{([a-zA-Z0-9_]+)\}|%([a-zA-Z_][a-zA-Z0-9_]*)%")


def load_rig_and_vfx_rules(data_dir: Path) -> dict[str, Any]:
    rows = load_jsonl(data_dir / "rig_and_vfx_rules.jsonl")
    hero_sfx_overrides: dict[str, str] = {}
    hero_kv_anim: dict[str, dict[str, Any]] = {}
    rig_kv_anim_overrides: dict[str, dict[str, Any]] = {}
    rig_default_mg: dict[str, str] = dict(DEFAULT_RIG_MATERIAL_GROUPS)
    mobile_cast_rules: list[dict[str, Any]] = []
    invoker_kid_drivers: dict[str, dict[str, Any]] = {}
    persona_rig_substrs: tuple[str, ...] = ()
    body_safe_rig_vpcf_substrs: tuple[str, ...] = ()
    lc_dualwield_substrs: tuple[str, ...] = ()

    for row in rows:
        rt = str(row.get("rule_type") or "")
        if rt == "hero_sfx_override":
            hero_sfx_overrides[str(row["hero_npc"])] = str(row["soundfile"])
        elif rt == "hero_kv_anim":
            hero_kv_anim[str(row["hero_npc"])] = {k: row[k] for k in ("ms", "as", "ar", "agg") if k in row}
        elif rt == "arcana_rig_rule":
            mdl = str(row["model"])
            if "kv_anim" in row and isinstance(row["kv_anim"], dict):
                rig_kv_anim_overrides[mdl] = dict(row["kv_anim"])
            if "default_material_group" in row:
                rig_default_mg[mdl] = str(row["default_material_group"])
        elif rt == "mobile_cast_attack":
            mobile_cast_rules.append(row)
        elif rt == "special_rig_config":
            cfg_id = str(row.get("id") or "")
            if cfg_id == "invoker_kid_orbs":
                invoker_kid_drivers = dict(row.get("drivers") or {})
            elif cfg_id == "cosmetic_filter_substrings":
                persona_rig_substrs = tuple(str(x) for x in (row.get("persona_rig_substrings") or []))
                body_safe_rig_vpcf_substrs = tuple(str(x) for x in (row.get("body_safe_rig_vpcf_substrings") or []))
                lc_dualwield_substrs = tuple(str(x) for x in (row.get("lc_dualwield_weapon_substrings") or []))

    return {
        "hero_sfx_overrides": hero_sfx_overrides,
        "hero_kv_anim": hero_kv_anim,
        "rig_kv_anim_overrides": rig_kv_anim_overrides,
        "rig_default_mg": rig_default_mg,
        "mobile_cast_rules": mobile_cast_rules,
        "invoker_kid_drivers": invoker_kid_drivers,
        "persona_rig_substrs": persona_rig_substrs,
        "body_safe_rig_vpcf_substrs": body_safe_rig_vpcf_substrs,
        "lc_dualwield_substrs": lc_dualwield_substrs,
    }


def lua_str(s: Any) -> str:
    return '"' + str(s or "").replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ") + '"'


KV_INT_FIELDS: frozenset[str] = frozenset({
    "StatusHealth",
    "StatusMana",
    "AttackDamageMin",
    "AttackDamageMax",
})


def fmt_kv_int(field: str, val: Any) -> str:
    """Format Valve integer-only unit/hero KV fields (`StatusHealth`/`StatusMana`/`AttackDamageMin`/`AttackDamageMax`)."""
    if field not in KV_INT_FIELDS:
        raise ValueError(f"Unsupported integer KV field: {field!r}")
    if isinstance(val, bool) or val is None:
        raise ValueError(f"Expected a finite numeric value for {field}, got {val!r}")
    raw = exact(val)
    if raw < 0:
        raise ValueError(f"Expected a nonnegative numeric value for {field}, got {val!r}")
    min_val = 1 if field == "StatusHealth" else 0
    rounded = quantize_int_fraction(raw, minimum=1 if raw > 0 else 0)
    return str(max(min_val, rounded))


def fmt_kv_num(v: Any) -> str:
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def hero_soundfile_for_npc(hero_npc: str, sfx_overrides: dict[str, str]) -> str:
    if not hero_npc.startswith("npc_dota_hero_"):
        return ""
    if hero_npc in sfx_overrides:
        return sfx_overrides[hero_npc]
    return f"soundevents/game_sounds_heroes/game_sounds_{hero_npc.replace('npc_dota_hero_', '', 1)}.vsndevts"


def classify_mobile_cast_attack_spec(model_path: str, rules: list[dict[str, Any]]) -> dict[str, Any] | None:
    ml = (model_path or "").strip().lower()
    for r in rules:
        m = str(r.get("match") or "").lower()
        if m and ((ml.startswith(m)) if m.startswith("models/") else (m in ml)):
            return {
                "act": str(r["act"]), "proj": str(r.get("proj") or ""),
                "atk_pt": float(r["atk_pt"]),
                "ambient_fx": str(r.get("ambient_fx") or ""), "muzzle_att": str(r.get("muzzle_att") or ""),
            }
    return None


def format_unit_anim_kv_lines(
    hero_npc: str, rig_mdl: str, rig_kv_overrides: dict[str, dict[str, Any]], hero_kv_specs: dict[str, dict[str, Any]]
) -> list[str]:
    spec = rig_kv_overrides.get(rig_mdl) or hero_kv_specs.get(hero_npc)
    if not spec:
        return []
    out: list[str] = []
    if spec.get("agg"):
        out.append('\t\t"HasAggressiveStance"\t"1"')
    for short_k, kv_block_name in (
        ("ms", "MovementSpeedActivityModifiers"),
        ("as", "AttackSpeedActivityModifiers"),
        ("ar", "AttackRangeActivityModifiers"),
    ):
        pairs = spec.get(short_k)
        if pairs:
            inner = "\n".join(f'\t\t\t"{mk}"\t\t"{mv}"' for mk, mv in pairs)
            out.append(f'\t\t"{kv_block_name}"\n\t\t{{\n{inner}\n\t\t}}')
    return out


def render_dota_tooltip_desc(template_str: str, full_vals: dict[str, Any]) -> str:
    var_stash: list[str] = []

    def mask_var(m: re.Match[str]) -> str:
        k = m.group(1) or m.group(2)
        if k not in full_vals:
            raise ValueError(f"Unresolved tooltip placeholder %{k}% in: {template_str}")
        idx = len(var_stash)
        var_stash.append(f"%{k}%")
        return f"\x01{idx}\x02"

    masked = _PLACEHOLDER_RE.sub(mask_var, template_str)
    escaped = re.sub(r"%+", "%%", masked)
    if var_stash:
        escaped = re.sub(r"\x01(\d+)\x02", lambda m: var_stash[int(m.group(1))], escaped)
    return escaped


def render_kv_modifier_tooltip_desc(template_str: str, full_vals: dict[str, Any]) -> str:

    def sub(m: re.Match[str]) -> str:
        k = m.group(1) or m.group(2)
        if k not in full_vals:
            raise ValueError(f"Unresolved modifier tooltip placeholder %{k}% in: {template_str}")
        return fmt_kv_num(full_vals[k])

    resolved = _PLACEHOLDER_RE.sub(sub, template_str)
    return re.sub(r"%+", "%%", resolved)


def is_pure_stat_kv_aura(aid: str) -> bool:
    return any(aid.endswith(suf) for suf in PURE_STAT_KV_AURA_SUFFIXES)


def format_kv_pure_stat_aura_modifiers_block(aid: str, icon: str, vals: dict[str, Any]) -> str:
    # Preserve the deployment modifier ID applied by the roster bridge. Stats only affect the owner.
    prop_lines: list[str] = []
    for vk, vv in vals.items():
        if vk == "radius":
            continue
        if vk not in PURE_STAT_KV_AURA_PROP_MAP:
            raise ValueError(f"Unsupported pure-stat KV aura property {vk!r} on {aid}")
        prop_lines.append(f'\t\t\t\t\t"{PURE_STAT_KV_AURA_PROP_MAP[vk]}"\t"{fmt_kv_num(vv)}"')
    props_joined = "\n".join(prop_lines)
    return (
        '\t\t"Modifiers"\n'
        "\t\t{\n"
        f'\t\t\t"mod_{aid}_aura"\n'
        "\t\t\t{\n"
        '\t\t\t\t"IsHidden"\t\t\t"1"\n'
        '\t\t\t\t"IsPurgable"\t\t"0"\n'
        '\t\t\t\t"Attributes"\t\t"MODIFIER_ATTRIBUTE_IGNORE_INVULNERABLE"\n'
        f'\t\t\t\t"TextureName"\t\t"{icon}"\n'
        '\t\t\t\t"IsBuff"\t\t\t"1"\n'
        '\t\t\t\t"IsDebuff"\t\t\t"0"\n'
        '\t\t\t\t"Properties"\n'
        "\t\t\t\t{\n"
        f"{props_joined}\n"
        "\t\t\t\t}\n"
        "\t\t\t}\n"
        "\t\t}\n"
    )


def emit_intrinsic_datadriven_abilities(ab_kv_lines: list[str]) -> None:
    for ab_nm, mod_nm, z_delta in (
        ("ot_u_intrinsic_air_hover0", "mod_ot_u_kv_air_hover0", "0"),
        ("ot_u_intrinsic_air_z110", "mod_ot_u_kv_air_z110", "110"),
        ("ot_u_intrinsic_air_z130", "mod_ot_u_kv_air_z130", "130"),
    ):
        ab_kv_lines.extend([
            f'\t"{ab_nm}"', "\t{",
            '\t\t"BaseClass"\t\t\t\t"ability_datadriven"',
            '\t\t"AbilityTextureName"\t"wisp_spirits"',
            '\t\t"AbilityBehavior"\t\t"DOTA_ABILITY_BEHAVIOR_PASSIVE | DOTA_ABILITY_BEHAVIOR_HIDDEN | DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE"',
            '\t\t"MaxLevel"\t\t\t\t"1"',
            '\t\t"Modifiers"', "\t\t{", f'\t\t\t"{mod_nm}"', "\t\t\t{",
            '\t\t\t\t"Passive"\t\t\t"1"', '\t\t\t\t"IsHidden"\t\t\t"1"',
            '\t\t\t\t"Attributes"\t\t"MODIFIER_ATTRIBUTE_IGNORE_INVULNERABLE | MODIFIER_ATTRIBUTE_PERMANENT"',
            '\t\t\t\t"States"', "\t\t\t\t{",
            '\t\t\t\t\t"MODIFIER_STATE_FLYING"\t\t\t\t\t"MODIFIER_STATE_VALUE_ENABLED"',
            '\t\t\t\t\t"MODIFIER_STATE_NO_UNIT_COLLISION"\t\t"MODIFIER_STATE_VALUE_ENABLED"',
            "\t\t\t\t}",
            '\t\t\t\t"Properties"', "\t\t\t\t{", f'\t\t\t\t\t"MODIFIER_PROPERTY_VISUAL_Z_DELTA"\t"{z_delta}"', "\t\t\t\t}",
            "\t\t\t}", "\t\t}", "\t}",
        ])
    ab_kv_lines.extend([
        '\t"ot_u_phase_pulse_applier"', "\t{",
        '\t\t"BaseClass"\t\t\t\t"ability_datadriven"',
        '\t\t"AbilityTextureName"\t"wisp_spirits"',
        '\t\t"AbilityBehavior"\t\t"DOTA_ABILITY_BEHAVIOR_PASSIVE | DOTA_ABILITY_BEHAVIOR_HIDDEN | DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE"',
        '\t\t"SpellImmunityType"\t\t"SPELL_IMMUNITY_ALLIES_YES"',
        '\t\t"MaxLevel"\t\t\t\t"1"',
        '\t\t"Modifiers"', "\t\t{", '\t\t\t"mod_ot_u_kv_phase_pulse"', "\t\t\t{",
        '\t\t\t\t"IsHidden"\t\t\t"1"', '\t\t\t\t"IsBuff"\t\t\t"1"', '\t\t\t\t"IsDebuff"\t\t\t"0"',
        '\t\t\t\t"IsPurgable"\t\t"0"', '\t\t\t\t"IsPurgeException"\t"0"',
        '\t\t\t\t"Attributes"\t\t"MODIFIER_ATTRIBUTE_IGNORE_INVULNERABLE"',
        '\t\t\t\t"States"', "\t\t\t\t{", '\t\t\t\t\t"MODIFIER_STATE_NO_UNIT_COLLISION"\t"MODIFIER_STATE_VALUE_ENABLED"', "\t\t\t\t}",
        "\t\t\t}",
        '\t\t\t"mod_ot_u_kv_free_path"', "\t\t\t{",
        '\t\t\t\t"IsHidden"\t\t\t"1"', '\t\t\t\t"IsBuff"\t\t\t"1"', '\t\t\t\t"IsDebuff"\t\t\t"0"',
        '\t\t\t\t"IsPurgable"\t\t"0"', '\t\t\t\t"IsPurgeException"\t"0"',
        '\t\t\t\t"Attributes"\t\t"MODIFIER_ATTRIBUTE_IGNORE_INVULNERABLE | MODIFIER_ATTRIBUTE_PERMANENT"',
        '\t\t\t\t"States"', "\t\t\t\t{",
        '\t\t\t\t\t"MODIFIER_STATE_FLYING_FOR_PATHING_PURPOSES_ONLY"\t"MODIFIER_STATE_VALUE_ENABLED"',
        '\t\t\t\t\t"MODIFIER_STATE_NO_UNIT_COLLISION"\t\t\t\t\t"MODIFIER_STATE_VALUE_ENABLED"',
        "\t\t\t\t}",
        "\t\t\t}", "\t\t}", "\t}",
    ])


def collect_unique_abilities(candidates: list[str], limit: int = 7) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for aid in candidates:
        if aid and aid not in seen:
            seen.add(aid)
            out.append(aid)
            if len(out) >= limit:
                break
    return out


def format_kv_precache_block(
    models: list[str],
    particles: list[str],
    soundfiles: list[str],
    particle_folders: list[str] | None = None,
) -> str:
    lines: list[str] = []
    seen_m: set[str] = set()
    for m in models:
        if m and m not in seen_m:
            seen_m.add(m); lines.append(f'\t\t\t"model"\t\t\t"{m}"')
    seen_p: set[str] = set()
    for p in particles:
        if p and p not in seen_p:
            seen_p.add(p); lines.append(f'\t\t\t"particle"\t\t"{p}"')
    seen_pf: set[str] = set()
    for pf in particle_folders or []:
        if pf and pf not in seen_pf:
            seen_pf.add(pf); lines.append(f'\t\t\t"particle_folder"\t"{pf}"')
    seen_s: set[str] = set()
    for s in soundfiles:
        if s and s not in seen_s:
            seen_s.add(s); lines.append(f'\t\t\t"soundfile"\t\t"{s}"')
    return ('\t\t"precache"\n\t\t{\n' + "\n".join(lines) + "\n\t\t}\n") if lines else ""


def format_creature_kv_block(
    *,
    model: str,
    wspec: dict[str, Any] | None = None,
    scale: float | None = None,
    considered_hero: bool = False,
    is_boss_creature: bool = False,
    is_ancient: bool = False,
    combat_hero_class: bool = True,
    has_inventory: bool = False,
    pf_scale: str = "1.0",
    level: int = 1,
    attack_cap: str = "DOTA_UNIT_CAP_NO_ATTACK",
    atk_min: int | float | str | None = None,
    atk_max: int | float | str | None = None,
    atk_rate: str = "",
    atk_pt: str = "",
    atk_range: int | str | None = None,
    acq_range: int | str | None = None,
    sound_set: str = "",
    soundfile: str = "",
    idle_sound_loop: str = "",
    minimap_icon: str = "",
    minimap_icon_size: int = 0,
    proj_model: str = "",
    proj_speed: int | str | None = None,
    move_cap: str = "DOTA_UNIT_CAP_MOVE_GROUND",
    move_speed: int | str | None = None,
    turn_rate: float | str | None = None,
    hp: int | float | str,
    hp_regen: int | float | None = None,
    mana: int | float | str | None = None,
    mana_regen: int | float | str | None = None,
    armor: float | None = None,
    mr: float | None = None,
    anim_ignores_scale: bool = True,
    anim_kv_lines: list[str] | None = None,
    abilities: list[str] | None = None,
    min_ability_slots: int = 4,
    vision_day: int = 0,
    vision_night: int = 0,
) -> list[str]:
    lines: list[str] = [
        '\t\t"BaseClass"\t\t\t\t"npc_dota_creature"',
        f'\t\t"Model"\t\t\t\t\t"{model}"',
    ]
    eff_scale = scale if scale is not None else (float(wspec["new_scale"]) if wspec is not None else None)
    if eff_scale is not None:
        lines.append(f'\t\t"ModelScale"\t\t\t"{eff_scale}"')
    lines.append(f'\t\t"ConsideredHero"\t\t"{"1" if considered_hero else "0"}"')
    if is_boss_creature:
        lines.extend([
            '\t\t"IsBossCreature"\t\t"1"',
            '\t\t"DisableClumpingBehavior"\t"1"',
        ])
    else:
        lines.append('\t\t"IsBossCreature"\t\t"0"')
    lines.append(f'\t\t"IsAncient"\t\t\t\t"{"1" if is_ancient else "0"}"')
    if minimap_icon:
        lines.append(f'\t\t"MinimapIcon"\t\t\t"{minimap_icon}"')
        if minimap_icon_size > 0:
            lines.append(f'\t\t"MinimapIconSize"\t\t"{int(minimap_icon_size)}"')
    if combat_hero_class:
        lines.extend([
            '\t\t"CombatClassAttack"\t\t"DOTA_COMBAT_CLASS_ATTACK_HERO"',
            '\t\t"CombatClassDefend"\t\t"DOTA_COMBAT_CLASS_DEFEND_HERO"',
        ])
    sd_fly = 1 if (wspec is not None and int(wspec.get("should_do_fly_height_visual", 0)) == 1) else 0
    fly_z_val = int(wspec.get("fly_z", 0)) if wspec is not None else 0
    lines.extend([
        f'\t\t"HasInventory"\t\t\t"{"1" if has_inventory else "0"}"',
        f'\t\t"ShouldDoFlyHeightVisual"\t"{sd_fly}"',
        *([f'\t\t"VisualZDelta"\t\t\t"{fly_z_val}"'] if sd_fly == 1 and fly_z_val > 0 else []),
        f'\t\t"PathfindingSearchDepthScale"\t"{pf_scale}"',
        f'\t\t"Level"\t\t\t\t\t"{int(level)}"',
        f'\t\t"AttackCapabilities"\t"{attack_cap}"',
    ])
    if atk_min is not None and atk_max is not None:
        lines.extend([
            f'\t\t"AttackDamageMin"\t\t"{fmt_kv_int("AttackDamageMin", atk_min)}"',
            f'\t\t"AttackDamageMax"\t\t"{fmt_kv_int("AttackDamageMax", atk_max)}"',
            f'\t\t"AttackRate"\t\t\t"{atk_rate}"',
            f'\t\t"AttackAnimationPoint"\t"{atk_pt}"',
            f'\t\t"AttackRange"\t\t\t"{atk_range}"',
            f'\t\t"AttackAcquisitionRange"\t"{acq_range}"',
            f'\t\t"AcquisitionRange"\t\t"{acq_range}"',
        ])
    if sound_set:
        lines.append(f'\t\t"SoundSet"\t\t\t\t"{sound_set}"')
    if soundfile:
        lines.append(f'\t\t"GameSoundsFile"\t\t"{soundfile}"')
    if idle_sound_loop:
        lines.append(f'\t\t"IdleSoundLoop"\t\t\t"{idle_sound_loop}"')
    if proj_model:
        lines.append(f'\t\t"ProjectileModel"\t\t"{proj_model}"')
    if proj_speed is not None:
        lines.append(f'\t\t"ProjectileSpeed"\t\t"{proj_speed}"')
    lines.append(f'\t\t"MovementCapabilities"\t"{move_cap}"')
    if move_speed is not None:
        lines.append(f'\t\t"MovementSpeed"\t\t\t"{move_speed}"')
    if turn_rate is not None:
        lines.append(f'\t\t"MovementTurnRate"\t\t"{turn_rate}"')
    lines.append(f'\t\t"StatusHealth"\t\t\t"{fmt_kv_int("StatusHealth", hp)}"')
    if hp_regen is not None:
        lines.append(f'\t\t"StatusHealthRegen"\t\t"{decimal_text(hp_regen)}"')
    if mana is not None and mana_regen is not None:
        lines.extend([
            f'\t\t"StatusMana"\t\t\t"{fmt_kv_int("StatusMana", mana)}"',
            f'\t\t"StatusManaRegen"\t\t"{decimal_text(mana_regen)}"',
        ])
    if armor is not None:
        lines.append(f'\t\t"ArmorPhysical"\t\t\t"{decimal_text(armor)}"')
    if mr is not None:
        lines.append(f'\t\t"MagicalResistance"\t\t"{decimal_text(mr)}"')
    if anim_ignores_scale:
        lines.append('\t\t"AnimationIgnoresModelScale"\t"1"')
    if anim_kv_lines:
        lines.extend(anim_kv_lines)
    kv_abs = abilities or []
    slot_cnt = max(min_ability_slots, len(kv_abs))
    for sl_i in range(1, slot_cnt + 1):
        lines.append(f'\t\t"Ability{sl_i}"\t\t\t\t"{kv_abs[sl_i - 1] if sl_i <= len(kv_abs) else ""}"')
    if wspec is not None:
        lines.extend([
            f'\t\t"BoundsHullName"\t\t"{wspec["bounds_hull_name"]}"',
            f'\t\t"ProjectileCollisionSize"\t"{wspec["proj_collision_size"]}"',
            f'\t\t"RingRadius"\t\t\t"{wspec["ring_radius"]}"',
            f'\t\t"HealthBarOffset"\t\t"{wspec["health_bar_offset"]}"',
        ])
    else:
        lines.append('\t\t"BoundsHullName"\t\t"DOTA_HULL_SIZE_HUGE"')
    lines.extend([
        f'\t\t"VisionDaytimeRange"\t"{int(vision_day)}"',
        f'\t\t"VisionNighttimeRange"\t"{int(vision_night)}"',
        '\t\t"BountyXP"\t\t\t\t"0"',
        '\t\t"BountyGoldMin"\t\t\t"0"',
        '\t\t"BountyGoldMax"\t\t\t"0"',
    ])
    return lines


def format_skin_carrier_kv(
    carrier_npc: str,
    comment: str,
    models: list[str],
    particles: list[str],
    soundfiles: list[str],
    particle_folders: list[str] | None = None,
) -> str:
    pc_blk = format_kv_precache_block(models, particles, soundfiles, particle_folders).rstrip("\n")
    lines = [
        f"\t// {comment}",
        f'\t"{carrier_npc}"',
        "\t{",
        '\t\t"BaseClass"\t\t\t\t\t"npc_dota_creature"',
        '\t\t"Model"\t\t\t\t\t\t"models/development/invisiblebox.vmdl"',
        '\t\t"ModelScale"\t\t\t\t"0.01"',
        '\t\t"Level"\t\t\t\t\t\t"1"',
        '\t\t"ConsideredHero"\t\t\t"0"',
        '\t\t"HasInventory"\t\t\t\t"0"',
        '\t\t"AttackCapabilities"\t\t"DOTA_UNIT_CAP_NO_ATTACK"',
        '\t\t"MovementCapabilities"\t\t"DOTA_UNIT_CAP_MOVE_NONE"',
        '\t\t"MovementSpeed"\t\t\t\t"0"',
        '\t\t"StatusHealth"\t\t\t\t"1"',
        '\t\t"VisionDaytimeRange"\t\t"0"',
        '\t\t"VisionNighttimeRange"\t\t"0"',
        '\t\t"BountyXP"\t\t\t\t\t"0"',
        '\t\t"BountyGoldMin"\t\t\t\t"0"',
        '\t\t"BountyGoldMax"\t\t\t\t"0"',
    ]
    if pc_blk:
        lines.append(pc_blk)
    lines.append("\t}")
    return "\n".join(lines)


def unpack_unit_loadout(rec: dict[str, Any]) -> dict[str, Any]:
    lo = extract_unit_loadout(rec)
    items = lo["items"]
    models = [it["model"] for it in items if it["model"]]
    item_defs = [str(it["def"]) for it in items if int(it["def"]) > 0]
    item_styles = {str(it["def"]): str(it["style"]) for it in items if int(it["def"]) > 0}
    model_defs = {it["model"]: str(it["def"]) for it in items if it["model"] and int(it["def"]) > 0}
    sp_attach = [
        (int(it["def"]), int(it["style"]))
        for it in items
        if it.get("attach") == "special_vfx" and int(it["def"]) > 0
    ]
    model_styles: dict[str, dict[str, Any]] = {}
    for it in items:
        mdl = it["model"]
        if not mdl:
            continue
        st_d: dict[str, Any] = {}
        if int(it["style"]) > 0:
            st_d["econ_skin"] = int(it["style"])
        if it.get("material_group"):
            st_d["material_group"] = str(it["material_group"])
        if it.get("bodygroups"):
            st_d["bodygroups"] = dict(it["bodygroups"])
        if st_d:
            model_styles[mdl] = st_d
    ambient_vfx_items: list[dict[str, str]] = []
    for s in lo["ambient_vfx"]:
        if isinstance(s, str) and s.strip():
            ambient_vfx_items.append({"fx": s.strip(), "mdl": ""})
        elif isinstance(s, dict) and s.get("fx"):
            ambient_vfx_items.append({"fx": str(s["fx"]).strip(), "mdl": str(s.get("mdl") or "").strip()})
    afx_str = next((s for s in lo["ambient_vfx"] if isinstance(s, str) and s), str(rec.get("ambient_fx") or ""))
    if not afx_str and not lo["base_npc"]:
        afx_str = next(
            (str(s["fx"]) for s in lo["ambient_vfx"] if isinstance(s, dict) and s.get("fx") and not s.get("mdl")),
            "",
        )
    has_ambient_vfx = bool(ambient_vfx_items)
    return {
        "base_npc": lo["base_npc"],
        "skinset_zh": lo["skinset_zh"],
        "rig_model": lo["rig_model"],
        "rig_mg": lo["material_group"],
        "rig_bgs": lo["bodygroups"],
        "models": models,
        "item_defs": item_defs,
        "item_styles": item_styles,
        "model_defs": model_defs,
        "sp_attach": sp_attach,
        "model_styles": model_styles,
        "afx": afx_str,
        "ambient_vfx_items": ambient_vfx_items,
        "has_ambient_vfx": has_ambient_vfx,
    }


def fmt_wargame_spec_lua(ws: dict[str, Any]) -> str:
    bvr = float(ws.get("body_vis_r", round(0.5 * float(ws.get("world_xy", 0.0)), 1)))
    return (
        f"{{ tier = {int(ws['tier_int'])}, pad_hull = {float(ws['effective_padded_hull_radius'])}, "
        f"set_hull = {float(ws['set_hull_radius_arg'])}, loco = {lua_str(ws['loco'])}, "
        f"sep = {int(ws['sep_radius'])}, fly_z = {int(ws['fly_z'])}, "
        f"body_vis_r = {bvr} }}"
    )


def fmt_construct_wargame_spec_lua(c_row: dict[str, Any]) -> str:
    hull = float(c_row["hull_radius"])
    bvr = float(c_row.get("body_vis_r", round(hull * 1.45, 1)))
    role = str(c_row.get("role", ""))
    tier_i = (
        6
        if role in ("SOVEREIGN_CRYSTAL", "TRAINING_DUMMY", "DIRE_HEART_CONSTRUCT")
        else (1 if role == "EDICT_SHATTER_PROP" else 2)
    )
    loco = "COLOSSAL" if hull >= 36.0 else ("COMPACT" if hull <= 18.0 else "BASTION")
    return (
        f"{{ tier = {tier_i}, pad_hull = {hull}, set_hull = {hull}, loco = {lua_str(loco)}, "
        f"sep = 0, fly_z = 0, body_vis_r = {bvr} }}"
    )


def emit_chunked_lua_map(
    lines: list[str], table_expr: str, fn_prefix: str, pairs_list: list[tuple[str, str]], chunk_size: int = LUA_CHUNK_SIZE
) -> None:
    lines.append(f"{table_expr} = {{}}")
    if not pairs_list:
        return
    chunk_id = 0
    for idx, (k_lua, v_lua) in enumerate(pairs_list):
        if idx % chunk_size == 0:
            if idx > 0:
                lines.append(f"end\n{fn_prefix}_{chunk_id}()")
                chunk_id += 1
            lines.append(f"local function {fn_prefix}_{chunk_id}()")
        lines.append(f"  {table_expr}[{k_lua}] = {v_lua}")
    lines.append(f"end\n{fn_prefix}_{chunk_id}()")


def emit_chunked_lua_array(
    lines: list[str], table_expr: str, fn_prefix: str, items: list[str], chunk_size: int = LUA_CHUNK_SIZE
) -> None:
    lines.append(f"{table_expr} = {{}}")
    if not items:
        return
    chunk_id = 0
    for idx, val_lua in enumerate(items, start=1):
        if (idx - 1) % chunk_size == 0:
            if idx > 1:
                lines.append(f"end\n{fn_prefix}_{chunk_id}()")
                chunk_id += 1
            lines.append(f"local function {fn_prefix}_{chunk_id}()")
        lines.append(f"  {table_expr}[{idx}] = {val_lua}")
    lines.append(f"end\n{fn_prefix}_{chunk_id}()")


# Valve C++ abilities whose modifiers/handlers perform `dynamic_cast<CDOTA_BaseNPC_Hero*>(caster)` without a nullptr check
# (e.g. `BountyHunter_StealGold` @ `server.dll + 0x16fc7ad`, `tiny_tree_grab` @ `+0x13f9e2d`, `tidehunter_leviathans_catch` @ `+0x13c6608`),
# causing an `0xC0000005` crash when an `npc_dota_creature` (`EC*` `HERO_CREEP_UNIT` / `EB*`) hits or casts against a real `CDOTA_BaseNPC_Hero`.
CREATURE_UNSAFE_NATIVE_HERO_ABILITIES: dict[str, str] = {
    "bounty_hunter_jinada": "ot_u_arcing_glaive_cleave",
    "bounty_hunter_cutpurse": "",
    "tiny_tree_grab": "",
    "tidehunter_leviathans_catch": "",
}


def _sanitize_creature_native_abilities(raw_ids: list[str], existing_abs: list[str]) -> list[str]:
    out: list[str] = []
    for aid in raw_ids:
        mapped = CREATURE_UNSAFE_NATIVE_HERO_ABILITIES.get(aid, aid)
        if mapped and mapped not in out and mapped not in existing_abs:
            out.append(mapped)
    return out


def assemble_hero_unit_abilities(
    hero_npc: str,
    unit_abs: list[str],
    captain_rank: str,
    is_boss_unit: bool,
    is_rec_troop: bool,
    hero_kits_map: dict[str, dict[str, Any]],
    ab_by_id: dict[str, dict[str, Any]],
    *,
    hero_kit_override: list[str] | None = None,
) -> tuple[list[str], list[str], bool]:
    hero_kit_info = hero_kits_map.get(hero_npc)
    clean_unit_abs = [a for a in unit_abs if a and CREATURE_UNSAFE_NATIVE_HERO_ABILITIES.get(a, a)]
    if hero_kit_override:
        override_abs = _sanitize_creature_native_abilities(
            [a for a in hero_kit_override if a],
            [],
        )
        visible = list(override_abs)
        for aid in clean_unit_abs:
            if aid not in visible:
                visible.append(aid)
        return visible, list(visible), (hero_kit_info is not None)
    include_native = (
        hero_kit_info is not None
        and hero_npc != "npc_dota_hero_chen"
        and ((captain_rank in ("NORMAL", "ELITE", "CHAMPION") and not is_rec_troop) or is_boss_unit)
    )
    if not include_native or hero_kit_info is None:
        return clean_unit_abs, clean_unit_abs, False

    nat_basics = _sanitize_creature_native_abilities(
        [d["id"] for d in hero_kit_info["nat"] if d["role"] != "ULTIMATE"],
        clean_unit_abs,
    )
    nat_ults = _sanitize_creature_native_abilities(
        [d["id"] for d in hero_kit_info["nat"] if d["role"] == "ULTIMATE"],
        clean_unit_abs + nat_basics,
    )
    unit_actives = [a for a in clean_unit_abs if a in ab_by_id and ab_by_id[a]["cast"] not in ("PASSIVE", "PASSIVE_AURA")]
    unit_passives = [a for a in clean_unit_abs if a not in unit_actives]
    visible = (
        (nat_basics + unit_actives + nat_ults + unit_passives)
        if captain_rank in ("ELITE", "CHAMPION", "BOSS")
        else (nat_basics + clean_unit_abs + nat_ults)
    )
    full = list(visible)
    for hid_sub in _sanitize_creature_native_abilities(list(hero_kit_info["hid"]), full):
        if hid_sub and hid_sub not in full:
            full.append(hid_sub)
    return visible, full, True
