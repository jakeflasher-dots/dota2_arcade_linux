"""Ability mutator pool emission, ability compat masks, and tracking projectile KV3 extraction."""

from __future__ import annotations

import math
from pathlib import Path
import re
from typing import Any

from codegen_common import load_jsonl, resolve_pct_vars, ts_num, ts_str, write_text_if_changed

from .context import CodegenContext, extract_kv_nums
from .load import filter_companion_map, is_minion_only_ability, is_scepter_or_shard_gated_companion
from .numeric_scale import combat

EXPECTED_MUTATOR_IDXS: tuple[int, ...] = (
    2, 3, 4, 7, 13, 14, 15, 16, 17, 18, 20, 21, 22, 23, 24, 26, 28,
    29, 30, 31, 32, 33, 34, 35, 36,
)

_PASSIVE_TUNING = ("passiveMutationAttacks", "passiveMutationHealth", "passiveMutationCasts", "passiveMutationMana")

_OT_COMPAT_BIT_INDEX: dict[str, int] = {
    "ACT_UNIT_ENEMY": 0,
    "ACT_UNIT_ALLY": 1,
    "ACT_POINT_AOE": 2,
    "ACT_VECTOR": 3,
    "ACT_NOTGT_OFF": 4,
    "ACT_NOTGT_BUFF": 5,
    "CHANNELLED": 6,
    "TOGGLE": 7,
    "ATTACK_ORB": 8,
    "PASSIVE_PROC": 9,
    "PASSIVE_AURA_STAT": 10,
    "SUMMON_UNIT": 11,
    "MOBILITY_DASH": 12,
    "HAS_COOLDOWN_2S": 13,
    "HAS_CHARGES": 14,
    "HAS_DAMAGE": 15,
    "HAS_DEBUFF_CC": 16,
    "HAS_DOT_PERIODIC": 17,
    "HAS_HEAL_SHIELD": 18,
    "HAS_PROJ_SPEED": 19,
    "HAS_RNG_CHANCE": 20,
    "HAS_AOE_ZONE": 21,
    "HAS_MANA_COST": 22,
    "BAN_REPLAY_CLONE": 23,
    "HAS_CAST_POINT": 24,
    "HAS_PULL_RADIUS": 25,
    "INNATE": 26,
}

_STRICT_BAN_REPLAY_ABILITIES: frozenset[str] = frozenset({
    "invoker_invoke", "invoker_quas", "invoker_wex", "invoker_exort",
    "rubick_telekinesis",
    "arc_warden_tempest_double", "skeleton_king_reincarnation",
    "troll_warlord_switch_stance",
    "kez_switch_weapons", "monkey_king_mischief",
    "doom_bringer_devour", "clinkz_death_pact", "phoenix_sun_ray", "ot_phoenix_sun_ray",
    "phoenix_icarus_dive", "brewmaster_primal_split",
    "monkey_king_wukongs_command",
    "lone_druid_spirit_bear", "ot_lone_druid_spirit_bear",
    "weaver_time_lapse", "alchemist_unstable_concoction", "puck_phase_shift",
    "hoodwink_sharpshooter", "kunkka_x_marks_the_spot", "ancient_apparition_ice_blast",
    "bane_nightmare", "naga_siren_song_of_the_siren", "dazzle_nothl_projection",
    "tiny_tree_grab", "pangolier_gyroshell",
    "pangolier_rollup",
    "elder_titan_ancestral_spirit", "shredder_chakram", "dawnbreaker_celestial_hammer",
    "dawnbreaker_solar_guardian", "puck_illusory_orb",
    "primal_beast_onslaught", "ringmaster_tame_the_beasts", "keeper_of_the_light_illuminate",
    "tusk_snowball", "snapfire_gobble_up", "crystal_maiden_freezing_field",
    "largo_amphibian_rhapsody", "monkey_king_tree_dance",
    "spectre_haunt", "spectre_shadow_step", "techies_reactive_tazer",
    "centaur_work_horse", "rattletrap_jetpack", "ember_spirit_sleight_of_fist",
    "riki_tricks_of_the_trade", "juggernaut_omni_slash", "void_spirit_dissimilate",
    "bex_howling_mass", "ot_bex_howling_mass",
    # Block M02 (Multi-Charge) and M03 (Return/Replay) on cooldown-refund basic rework:
    "sniper_take_aim", "ot_sniper_take_aim",
})

_SELF_BUFF_NOTGT_ABILITIES: frozenset[str] = frozenset({
    "abaddon_borrowed_time", "antimage_counterspell",
    "bounty_hunter_wind_walk", "broodmother_insatiable_hunger",
    "clinkz_wind_walk",
    "dark_willow_shadow_realm", "death_prophet_exorcism", "doom_bringer_scorched_earth",
    "dragon_knight_elder_dragon_form", "earthshaker_enchant_totem", "ember_spirit_flame_guard",
    "enchantress_natures_attendants", "gyrocopter_flak_cannon",
    "juggernaut_blade_fury", "keeper_of_the_light_spirit_form", "life_stealer_rage",
    "lone_druid_true_form", "luna_lunar_orbit", "lycan_howl", "lycan_shapeshift",
    "marci_unleash", "medusa_stone_gaze", "mirana_invis", "muerta_pierce_the_veil",
    "necrolyte_ghost_shroud", "night_stalker_crippling_fear",
    "nyx_assassin_spiked_carapace", "nyx_assassin_vendetta",
    "obsidian_destroyer_objurgation", "omniknight_guardian_angel", "phantom_assassin_blur",
    "pudge_flesh_heap", "razor_eye_of_the_storm", "slark_shadow_dance",
    "snapfire_lil_shredder", "spirit_breaker_bulldoze",
    "sven_warcry", "templar_assassin_meld", "templar_assassin_refraction",
    "terrorblade_metamorphosis", "tidehunter_kraken_shell", "troll_warlord_battle_trance",
    "tusk_tag_team", "undying_flesh_golem", "ursa_enrage",
    "ursa_overpower",
    "visage_silent_as_the_grave", "weaver_shukuchi", "windrunner_windrun",
    "winter_wyvern_arctic_burn",
    # Redistributed self-buff / aura overhauls (both logical target and runtime ot_* names):
    "bloodseeker_bloodrage", "ot_bloodseeker_bloodrage",
    "brewmaster_drunken_brawler", "ot_brewmaster_drunken_brawler",
    "clinkz_strafe", "ot_clinkz_strafe",
    "nevermore_frenzy", "ot_nevermore_frenzy",
    "night_stalker_darkness", "ot_night_stalker_darkness",
    "sniper_take_aim", "ot_sniper_take_aim",
    "sven_gods_strength", "ot_sven_gods_strength",
})

_SUMMON_TRUE_ABILITIES: frozenset[str] = frozenset({
    "arc_warden_magnetic_field", "ot_arc_warden_magnetic_field",
    "arc_warden_tempest_double", "beastmaster_summon_raptor", "beastmaster_summon_razorback",
    "bex_cosmic_horrors", "brewmaster_primal_split",
    "chaos_knight_phantasm",
    "enchantress_enchant", "enigma_demonic_conversion", "furion_force_of_nature",
    "lycan_summon_wolves", "naga_siren_mirror_image",
    "lone_druid_spirit_bear", "ot_lone_druid_spirit_bear",
    "ot_abyssal_underlord_dark_portal", "ot_arc_warden_tempest_double", "ot_bex_howling_mass",
    "ot_brewmaster_primal_split",
    "ot_broodmother_spawn_spiderlings", "ot_clinkz_death_pact",
    "ot_clinkz_wind_walk", "ot_enchantress_enchant",
    "ot_enigma_forge_spirit", "ot_meepo_divided_we_stand",
    "ot_monkey_king_wukongs_command", "ot_morphling_replicate", "ot_phantom_lancer_juxtapose",
    "ot_phantom_lancer_phantom_edge", "ot_spectre_haunt", "ot_spectre_shadow_step",
    "shadow_shaman_mass_serpent_ward", "skeleton_king_bone_guard", "tinker_deploy_turrets",
    "undying_tombstone", "venomancer_plague_ward", "visage_summon_familiars",
    "warlock_eldritch_summoning", "warlock_rain_of_chaos",
})

_WEAPON_PROC_PASSIVES: frozenset[str] = frozenset({
    "abaddon_frostmourne", "alchemist_corrosive_weaponry", "antimage_mana_break",
    "broodmother_incapacitating_bite", "chaos_knight_chaos_strike", "clinkz_infernal_shred",
    "dawnbreaker_luminosity", "dragon_knight_wyrms_wrath", "drow_ranger_marksmanship",
    "earthshaker_slugger", "faceless_void_time_lock", "jakiro_double_trouble",
    "juggernaut_blade_dance", "legion_commander_moment_of_courage", "life_stealer_feast",
    "luna_moon_glaive", "meepo_ransack", "monkey_king_jingu_mastery", "naga_siren_rip_tide",
    "pangolier_lucky_shot", "phantom_assassin_coup_de_grace", "phantom_lancer_juxtapose",
    "riki_backstab", "riki_innate_backstab", "sandking_caustic_finale",
    "skeleton_king_mortal_strike", "slardar_bash",
    "snapfire_boomstick", "sniper_headshot", "spectre_desolate", "spirit_breaker_greater_bash",
    "storm_spirit_overload", "sven_great_cleave", "templar_assassin_psi_blades",
    "troll_warlord_berserkers_rage", "troll_warlord_fervor", "ursa_fury_swipes",
    "ursa_maul", "venomancer_poison_sting", "viper_predator",
})

_BOTH_TEAM_UNIT_TARGETS: frozenset[str] = frozenset({
    "abaddon_death_coil", "oracle_purifying_flames", "oracle_fates_edict",
    "winter_wyvern_splinter_blast", "rubick_telekinesis",
    "tiny_toss", "pudge_dismember",
    "wisp_tether", "largo_catchy_lick", "undying_soul_rip",
})

_NON_MOBILITY_OT_ABILITIES: frozenset[str] = frozenset({
    "ot_vengefulspirit_nether_swap",
    "ot_tusk_snowball",
})

_MOBILITY_SUBSTRINGS: tuple[str, ...] = (
    "blink", "teleport", "waveform", "ball_lightning", "astral_step", "timber_chain",
    "pounce", "icarus_dive", "rolling_boulder", "swashbuckle", "time_walk",
    "tricks_of_the_trade", "omni_slash", "burrowstrike", "scorpion_strike", "skewer",
    "phantom_strike", "blink_strike", "life_break", "charge_of_darkness", "shield_crash",
    "leap", "dissimilate", "sleight_of_fist", "nether_swap", "hookshot", "suicide",
    "heavenly_jump", "snowball", "tree_dance", "onslaught", "trample", "gyroshell",
    "companion_run", "solar_guardian", "grappling_claw", "echo_slash", "doppelwalk",
    "shadow_step", "relocate", "poof", "nether_strike", "earthshock",
    "fire_remnant", "hoodwink_scurry", "slardar_sprint", "dark_seer_surge", "centaur_stampede",
)

_PROJ_SPEED_EXTRACT_KEYS: tuple[str, ...] = (
    "projectile_speed", "missile_speed", "bolt_speed", "arrow_speed", "orb_speed",
    "hook_speed", "spear_speed", "wave_speed", "dagger_speed", "glaive_speed",
    "chain_speed", "snake_speed", "lance_speed", "blast_speed", "chaos_bolt_speed",
    "goo_speed", "initial_speed", "net_speed", "throw_speed", "magic_missile_speed",
    "speed",
)

_HERO_PARTICLE_DIR_ALIASES: dict[str, str] = {
    "crystal_maiden": "hero_crystalmaiden",
    "naga_siren": "hero_siren",
    "sand_king": "hero_sandking",
    "skeleton_king": "hero_skeletonking",
    "vengefulspirit": "hero_vengeful",
    "storm_spirit": "hero_stormspirit",
    "shadow_shaman": "hero_shadowshaman",
    "witch_doctor": "hero_witchdoctor",
    "drow_ranger": "hero_drow",
}

_LINEAR_WAVE_PROJ_EXCLUDE: frozenset[str] = frozenset({
    "death_prophet_carrion_swarm", "dragon_knight_breathe_fire", "jakiro_dual_breath",
    "lion_impale", "nyx_assassin_impale", "sandking_burrowstrike", "lina_dragon_slave",
    "magnataur_shockwave", "queenofpain_sonic_wave", "venomancer_venomous_gale",
    "mirana_arrow", "pudge_meat_hook", "mars_spear", "windrunner_powershot",
    "earthshaker_fissure", "earth_spirit_boulder_smash", "earth_spirit_geomagnetic_grip",
    "hoodwink_hunters_boomerang", "grimstroke_ink_creature", "razor_static_link",
    "kez_grappling_claw", "gyrocopter_homing_missile",
})

_EXPLICIT_ABILITY_PROJ_OVERRIDES: dict[str, str] = {
    "abaddon_death_coil": "particles/units/heroes/hero_abaddon/abaddon_death_coil.vpcf",
    "broodmother_spawn_spiderlings": "particles/units/heroes/hero_broodmother/broodmother_web_cast.vpcf",
    "naga_siren_ensnare": "particles/units/heroes/hero_siren/siren_net_projectile.vpcf",
    "ot_naga_siren_ensnare": "particles/units/heroes/hero_siren/siren_net_projectile.vpcf",
    "oracle_fortunes_end": "particles/units/heroes/hero_oracle/oracle_fortune_prj.vpcf",
    "jakiro_liquid_fire": "particles/units/heroes/hero_jakiro/jakiro_base_attack_fire.vpcf",
    "ot_jakiro_liquid_fire": "particles/units/heroes/hero_jakiro/jakiro_base_attack_fire.vpcf",
    "morphling_adaptive_strike_str": "particles/units/heroes/hero_morphling/morphling_adaptive_strike_str_proj.vpcf",
    "kez_talon_toss": "particles/units/heroes/hero_kez/kez_sai_toss.vpcf",
    "tinker_heat_seeking_missile": "particles/units/heroes/hero_tinker/tinker_missile.vpcf",
    "vengefulspirit_magic_missile": "particles/units/heroes/hero_vengeful/vengeful_magic_missle.vpcf",
    "ot_broodmother_spawn_spiderlings": "particles/units/heroes/hero_broodmother/broodmother_web_cast.vpcf",
    "ot_rubick_spell_steal": "particles/units/heroes/hero_rubick/rubick_spell_steal.vpcf",
    "ot_enchantress_enchant": "particles/units/heroes/hero_enchantress/enchantress_impetus.vpcf",
    "ot_shadow_demon_disruption": "particles/units/heroes/hero_shadow_demon/shadow_demon_base_attack.vpcf",
    "ot_batrider_flaming_lasso": "particles/units/heroes/hero_batrider/batrider_base_attack.vpcf",
    "ot_obsidian_destroyer_astral_imprisonment": "particles/units/heroes/hero_obsidian_destroyer/obsidian_destroyer_arcane_orb.vpcf",
    "ot_winter_wyvern_winters_curse": "particles/units/heroes/hero_winter_wyvern/wyvern_splinter.vpcf",
    "ot_terrorblade_sunder": "particles/units/heroes/hero_terrorblade/terrorblade_metamorphosis_base_attack.vpcf",
    "ot_bane_nightmare": "particles/units/heroes/hero_bane/bane_projectile.vpcf",
    "ot_spectre_shadow_step": "particles/units/heroes/hero_spectre/spectre_spectral_dagger_tracking.vpcf",
    "ot_clinkz_death_pact": "particles/units/heroes/hero_clinkz/clinkz_searing_arrow.vpcf",
}


def _compat_bm(*names: str) -> int:
    m = 0
    for n in names:
        m |= 1 << _OT_COMPAT_BIT_INDEX[n]
    return m


_PARAM_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_NON_COMBAT_PARAM_SUFFIXES = (
    "Radius", "Sec", "Range", "Dist", "Speed", "Width", "Length",
    "Targets", "Stacks", "Charges", "Cycles", "Hits", "Casts",
    "Attacks", "Hops", "Count", "Shots", "Limit", "Ticks", "Bonus",
)
_COMBAT_PARAM_SUFFIXES = ("DamageCap", "Health", "Mana", "Damage", "Dmg", "Heal", "Shield")


def _normalize_mutator_params(
    row: dict[str, Any],
    path: Path,
    idx: int,
    legacy_toml_vars: dict[str, Any],
) -> dict[str, Any]:
    raw_params = row.get("params")
    if not isinstance(raw_params, dict) or not raw_params:
        raise ValueError(f"{path}: M{idx:02d}.params must be a non-empty object")
    combat_fields = row.get("combat_fields", [])
    if (
        not isinstance(combat_fields, list)
        or any(not isinstance(k, str) or k not in raw_params for k in combat_fields)
        or len(set(combat_fields)) != len(combat_fields)
    ):
        raise ValueError(f"{path}: M{idx:02d}.combat_fields must list unique keys present in params")
    combat_set = set(combat_fields)
    compiled: dict[str, Any] = {}
    for key, val in raw_params.items():
        if not isinstance(key, str) or not _PARAM_KEY_RE.fullmatch(key):
            raise ValueError(f"{path}: M{idx:02d}.params.{key!r} must be a valid identifier")
        if isinstance(val, bool):
            if key in combat_set:
                raise ValueError(f"{path}: M{idx:02d}.params.{key} is boolean and cannot be in combat_fields")
            compiled[key] = val
            continue
        if type(val) not in (int, float) or not math.isfinite(val) or val < 0:
            raise ValueError(f"{path}: M{idx:02d}.params.{key} must be a nonnegative finite number or boolean")
        if key in combat_set:
            if "Pct" in key or key.endswith(_NON_COMBAT_PARAM_SUFFIXES):
                raise ValueError(
                    f"{path}: M{idx:02d}.params.{key}: a percentage, count, duration, speed or distance cannot be in combat_fields"
                )
            scaled = combat(val)
            if not math.isfinite(scaled) or (val != 0 and scaled == 0):
                raise ValueError(f"{path}: M{idx:02d}.params.{key}: value {val!r} collapsed under combat scaling")
            compiled[key] = scaled
        else:
            if "Pct" not in key and key.endswith(_COMBAT_PARAM_SUFFIXES):
                raise ValueError(
                    f"{path}: M{idx:02d}.params.{key}: classify flat combat/resource amounts in combat_fields"
                )
            compiled[key] = val
        if key in legacy_toml_vars and legacy_toml_vars[key] != compiled[key]:
            raise ValueError(
                f"{path}: M{idx:02d}.params.{key} ({compiled[key]!r}) disagrees with omg_and_bazaar.toml ({legacy_toml_vars[key]!r})"
            )
    return compiled


def emit_mutator_pools(ctx: CodegenContext) -> None:
    path = ctx.data_dir / "omg" / "ability_mutator_pools.jsonl"
    rows = load_jsonl(path)
    cfg_row: dict[str, Any] | None = None
    by_idx: dict[int, dict[str, Any]] = {}
    params_by_idx: dict[int, dict[str, Any]] = {}
    partner_by_idx: dict[int, int] = {}
    pair_effect_by_idx: dict[int, str] = {}
    savant_glow_idxs: list[int] = []
    expected_idx_set = set(EXPECTED_MUTATOR_IDXS)
    tuning = ctx.balance_sections["omg"]
    legacy_toml_vars = {**tuning, **tuning["mutationCombat"]}
    for r in rows:
        kind = str(r.get("kind", "")).strip()
        if kind == "CONFIG":
            cfg_row = r
        elif kind == "MUTATOR_POOL":
            idx = int(r["idx"])
            for key in ("allow_commander", "allow_enemy_hero", "allow_enemy_champion", "allow_boss"):
                if not isinstance(r.get(key), bool):
                    raise ValueError(f"{path}: M{idx:02d}.{key} must be a boolean")
            for key in ("weight_mult", "affinity_weight_mult"):
                value = r.get(key)
                if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
                    raise ValueError(f"{path}: M{idx:02d}.{key} must be a nonnegative finite weight")
            compiled_params = _normalize_mutator_params(r, path, idx, legacy_toml_vars)
            has_partner = "partner_idx" in r and r["partner_idx"] is not None
            has_pair_effect = "pair_effect_zh" in r and r["pair_effect_zh"] is not None
            if has_partner != has_pair_effect:
                raise ValueError(f"{path}: M{idx:02d} must declare both partner_idx and pair_effect_zh together")
            if has_partner:
                p_idx = r["partner_idx"]
                if type(p_idx) is not int or p_idx not in expected_idx_set or p_idx == idx:
                    raise ValueError(f"{path}: M{idx:02d}.partner_idx must be another valid mutator idx, got {p_idx!r}")
                raw_pair = r["pair_effect_zh"]
                if not isinstance(raw_pair, str) or not raw_pair.strip():
                    raise ValueError(f"{path}: M{idx:02d}.pair_effect_zh must be a non-empty string")
                partner_by_idx[idx] = p_idx
                pair_effect_by_idx[idx] = resolve_pct_vars(
                    raw_pair.strip(), compiled_params, ctx_label=f"{path}:M{idx:02d}.pair_effect_zh",
                )
            if "savant_glow" in r:
                if type(r["savant_glow"]) is not bool:
                    raise ValueError(f"{path}: M{idx:02d}.savant_glow must be a boolean")
                if r["savant_glow"]:
                    savant_glow_idxs.append(idx)
            text_fields: dict[str, str] = {}
            for src_key, dst_key in (
                ("title_zh", "titleCn"),
                ("badge_zh", "badgeCn"),
                ("summary_zh", "summaryCn"),
                ("desc_zh", "descCn"),
            ):
                raw_txt = r.get(src_key)
                if not isinstance(raw_txt, str) or not raw_txt.strip():
                    raise ValueError(f"{path}: M{idx:02d}.{src_key} must be a non-empty string")
                text_fields[dst_key] = resolve_pct_vars(
                    raw_txt.strip(), compiled_params, ctx_label=f"{path}:M{idx:02d}.{src_key}",
                )
            entry_d: dict[str, Any] = {
                "idx": idx,
                "code": str(r["code"]).strip(),
                "allowCommander": r["allow_commander"],
                "allowEnemyHero": r["allow_enemy_hero"],
                "allowBoss": r["allow_boss"],
                "allowEnemyChampion": r["allow_enemy_champion"],
                "weightMult": float(r["weight_mult"]),
                "affinityWeightMult": float(r["affinity_weight_mult"]),
                **text_fields,
            }
            if idx in by_idx or entry_d["code"] != f"M{idx:02d}":
                raise ValueError(f"Invalid or duplicate ability mutation {idx} in {path}")
            by_idx[idx] = entry_d
            params_by_idx[idx] = compiled_params
        else:
            raise ValueError(f"Unknown kind {kind!r} in {path}")
    if cfg_row is None or set(by_idx) != expected_idx_set:
        raise ValueError(f"Expected CONFIG and exactly the supported ability mutations in {path}")
    ctx.mutator_params = {by_idx[idx]["code"]: params_by_idx[idx] for idx in EXPECTED_MUTATOR_IDXS}
    raw_aff_tag_w = cfg_row.get("affinity_tag_weight_mult")
    if type(raw_aff_tag_w) not in (int, float) or not math.isfinite(raw_aff_tag_w) or raw_aff_tag_w <= 0:
        raise ValueError(f"{path}: CONFIG.affinity_tag_weight_mult must be a positive finite number")
    affinity_tag_w = float(raw_aff_tag_w)
    # Emit rendered strings and compact metadata only; runtime `MUTATOR_PARAMS_GEN` stays in
    # `client_modifier_tuning_generated.ts` (0 Panorama imports).

    boss_idxs = [idx for idx in EXPECTED_MUTATOR_IDXS if by_idx[idx]["allowBoss"]]
    ally_cmd_idxs = [idx for idx in EXPECTED_MUTATOR_IDXS if by_idx[idx]["allowCommander"]]
    enemy_hero_idxs = [idx for idx in EXPECTED_MUTATOR_IDXS if by_idx[idx]["allowEnemyHero"]]
    enemy_champ_idxs = [idx for idx in EXPECTED_MUTATOR_IDXS if by_idx[idx]["allowEnemyChampion"]]
    partner_lit = (
        "{ " + ", ".join(f"{idx}: {partner_by_idx[idx]}" for idx in sorted(partner_by_idx)) + " }"
        if partner_by_idx else "{}"
    )
    savant_lit = (
        "{ " + ", ".join(f"{idx}: true" for idx in sorted(savant_glow_idxs)) + " }"
        if savant_glow_idxs else "{}"
    )

    lines = [
        "// Auto-generated by scripts/gen_tavern_kv.py — DO NOT EDIT BY HAND",
        "/** Pure TypeScript Server === Client Ability mutation pools (`0` Lua/C++/server imports). */",
        "",
        "",
        "export interface MutatorPoolEntryGen {",
        "    readonly idx: number;",
        "    readonly code: string;",
        "    readonly allowCommander: boolean;",
        "    readonly allowEnemyHero: boolean;",
        "    readonly allowBoss: boolean;",
        "    readonly allowEnemyChampion: boolean;",
        "    readonly weightMult: number;",
        "    readonly affinityWeightMult: number;",
        "    readonly titleCn: string;",
        "    readonly badgeCn: string;",
        "    readonly summaryCn: string;",
        "    readonly descCn: string;",
        "}",
        "",
        "export interface MutatorPoolConfigGen {",
        "    readonly shareEncounterBossMutator: boolean;",
        "    readonly affinityTagWeightMult: number;",
        *(f"    readonly {key}: number;" for key in _PASSIVE_TUNING),
        "}",
        "",
        "export const MUTATOR_POOL_CONFIG_GEN: MutatorPoolConfigGen = {",
        f"    shareEncounterBossMutator: {'true' if cfg_row['share_encounter_boss_mutator'] else 'false'},",
        f"    affinityTagWeightMult: {ts_num(affinity_tag_w)},",
        *(f"    {key}: {ts_num(tuning[key])}," for key in _PASSIVE_TUNING),
        "};",
        "",
        "export const MUTATOR_POOL_BY_IDX_GEN: Readonly<Record<number, MutatorPoolEntryGen | undefined>> = {",
    ]
    for idx in EXPECTED_MUTATOR_IDXS:
        e = by_idx[idx]
        lines.append(
            f"    {idx}: {{ idx: {idx}, code: {ts_str(e['code'])}, "
            f"allowCommander: {'true' if e['allowCommander'] else 'false'}, "
            f"allowEnemyHero: {'true' if e['allowEnemyHero'] else 'false'}, "
            f"allowBoss: {'true' if e['allowBoss'] else 'false'}, "
            f"allowEnemyChampion: {'true' if e['allowEnemyChampion'] else 'false'}, "
            f"weightMult: {ts_num(e['weightMult'])}, "
            f"affinityWeightMult: {ts_num(e['affinityWeightMult'])}, "
            f"titleCn: {ts_str(e['titleCn'])}, "
            f"badgeCn: {ts_str(e['badgeCn'])}, "
            f"summaryCn: {ts_str(e['summaryCn'])}, "
            f"descCn: {ts_str(e['descCn'])} }},"
        )
    lines.extend([
        "};",
        "",
        f"export const COMMANDER_MUTATOR_IDXS_GEN: readonly number[] = [{', '.join(str(x) for x in ally_cmd_idxs)}];",
        f"export const ENEMY_HERO_MUTATOR_IDXS_GEN: readonly number[] = [{', '.join(str(x) for x in enemy_hero_idxs)}];",
        f"export const BOSS_MUTATOR_IDXS_GEN: readonly number[] = [{', '.join(str(x) for x in boss_idxs)}];",
        f"export const ENEMY_CHAMPION_MUTATOR_IDXS_GEN: readonly number[] = [{', '.join(str(x) for x in enemy_champ_idxs)}];",
        "",
        f"export const MUTATOR_PARTNER_BY_IDX: Readonly<Record<number, number>> = {partner_lit};",
        "export const MUTATOR_PAIR_EFFECT_BY_IDX: Readonly<Record<number, string>> = {",
        *(f"    {idx}: {ts_str(pair_effect_by_idx[idx])}," for idx in sorted(pair_effect_by_idx)),
        "};",
        f"export const MUTATOR_SAVANT_GLOW_INDICES: Readonly<Record<number, true>> = {savant_lit};",
    ])

    out_path = ctx.addon_dir / "src" / "vscripts" / "shared" / "ability_mutator_pools_generated.ts"
    write_text_if_changed(out_path, "\n".join(lines) + "\n")


def _extract_ab_specials_for_compat(adef: dict[str, Any]) -> dict[str, dict[str, Any]]:
    res: dict[str, dict[str, Any]] = {}
    meta_keys = {
        "var_type", "LinkedSpecialBonus", "LinkedSpecialBonusField", "LinkedSpecialBonusOperation",
        "CalculateSpellDamageTooltip", "RequiresScepter", "RequiresShard", "ad_linked_abilities", "levelkey",
    }
    ab_spec = adef.get("AbilitySpecial")
    if isinstance(ab_spec, dict):
        for entry in ab_spec.values():
            if not isinstance(entry, dict):
                continue
            meta = {ek: ev for ek, ev in entry.items() if ek in meta_keys}
            for ek, ev in entry.items():
                if ek not in meta_keys and not isinstance(ev, dict):
                    res[str(ek)] = {"nums": extract_kv_nums(ev), "meta": meta}

    ab_vals = adef.get("AbilityValues")
    if isinstance(ab_vals, dict):
        for k, v in ab_vals.items():
            if isinstance(v, dict):
                raw = str(v.get("value", ""))
                meta = {str(mk): mv for mk, mv in v.items() if mk != "value"}
                if raw == "" and "special_bonus_scepter" in v:
                    raw = str(v.get("special_bonus_scepter", ""))
                elif raw == "" and "special_bonus_shard" in v:
                    raw = str(v.get("special_bonus_shard", ""))
                res[str(k)] = {"nums": extract_kv_nums(raw), "meta": meta}
            else:
                res[str(k)] = {"nums": extract_kv_nums(v), "meta": {}}
    return res


def _max_ab_kv_num(adef: dict[str, Any], specials: dict[str, dict[str, Any]], key: str) -> float:
    mx = 0.0
    top_nums = extract_kv_nums(adef.get(key, ""))
    if top_nums:
        mx = max(mx, max(top_nums))
    sp = specials.get(key)
    if sp and sp["nums"]:
        mx = max(mx, max(sp["nums"]))
    return mx


def _build_merged_companion_maps(
    omg_keep_hidden: dict[str, list[str]],
    linked_comps: dict[str, list[str]],
    twin_fams: dict[str, list[str]],
    all_ab_defs: dict[str, dict[str, Any]],
    hero_slot_abs: set[str],
) -> tuple[dict[str, list[str]], dict[str, str]]:
    parent_to_comps: dict[str, list[str]] = {}
    comp_to_parent: dict[str, str] = {}
    for src_map in (linked_comps, twin_fams, omg_keep_hidden):
        for parent_ab, comp_list in sorted(src_map.items()):
            p_key = str(parent_ab).strip()
            if not p_key or is_minion_only_ability(p_key, hero_slot_abs):
                continue
            valid_children: list[str] = []
            for raw_c in comp_list:
                c_key = str(raw_c).strip()
                if not c_key or c_key == p_key:
                    continue
                if is_minion_only_ability(c_key, hero_slot_abs):
                    continue
                if is_scepter_or_shard_gated_companion(p_key, c_key, all_ab_defs):
                    continue
                if c_key not in valid_children:
                    valid_children.append(c_key)
            if not valid_children:
                continue
            dst = parent_to_comps.setdefault(p_key, [])
            for c_key in valid_children:
                if c_key not in dst:
                    dst.append(c_key)
                if c_key not in comp_to_parent:
                    comp_to_parent[c_key] = p_key
    return dict(sorted(parent_to_comps.items())), dict(sorted(comp_to_parent.items()))


_NON_DMG_TOOLTIP_KEYS: tuple[str, ...] = (
    "resist_debuff",
    "bonus_physical_damage",
    "bonus_attack_damage",
    "bonus_damage",
)
_HAS_DAMAGE_EXCLUDE_SUBSTRINGS: tuple[str, ...] = (
    "self_damage", "incoming_damage", "damage_incoming", "damage_in", "damage_reduction", "dmg_reduction",
    "damage_block", "damage_absorb", "damage_cleanse", "damage_reset_interval", "damage_barrier",
    "shield_per_damage_pct", "threshold", "amp", "bonus_attack_damage",
    "bonus_damage", "bonus_dmg_pct", "bonus_physical_damage", "outgoing_damage", "damage_out",
    "totem_damage", "wolf_damage", "treant_damage", "treant_bonus_hero_damage",
)


def _accumulate_special_compat_bits(
    m: int,
    f_sp: dict[str, dict[str, Any]],
    *,
    is_pass: bool = False,
    is_attack_orb: bool = False,
) -> int:
    for k, sp in f_sp.items():
        kl = k.lower()
        nums: list[float] = sp["nums"]
        meta: dict[str, Any] = sp["meta"]
        has_nz = any(n != 0 for n in nums)
        calc_tt = str(meta.get("CalculateSpellDamageTooltip", "")).strip()
        dmg_tt = str(meta.get("DamageTypeTooltip", "")).strip()
        if calc_tt == "1" and has_nz:
            m |= _compat_bm("HAS_DAMAGE")
        elif (
            dmg_tt
            and dmg_tt != "DAMAGE_TYPE_NONE"
            and calc_tt != "0"
            and has_nz
            and not any(b in kl for b in _NON_DMG_TOOLTIP_KEYS)
        ):
            m |= _compat_bm("HAS_DAMAGE")
        if str(meta.get("affected_by_aoe_increase", "")) == "1" and has_nz:
            m |= _compat_bm("HAS_AOE_ZONE")
        if not has_nz:
            continue
        dmg_words = ("damage", "dmg", "dps", "mana_burn", "mana_void") + (
            ("crit", "cleave") if (is_pass or is_attack_orb) else ()
        )
        skip_non_dmg = (
            (not is_pass and calc_tt == "0" and dmg_tt == "DAMAGE_TYPE_NONE")
            or kl == "all_damage"
            or kl.startswith("all_damage_")
            or (not is_pass and "cleave_damage" in kl)
        )
        if not skip_non_dmg and any(w in kl for w in dmg_words) and not any(
            bad in kl for bad in _HAS_DAMAGE_EXCLUDE_SUBSTRINGS
        ):
            m |= _compat_bm("HAS_DAMAGE")
        if any(
            w in kl
            for w in (
                "stun", "slow", "silence", "hex", "root", "leash", "fear", "taunt",
                "sleep", "debuff", "armor_reduction", "armor_reduc", "corruption", "miss_rate",
                "miss_chance", "miss_pct", "blind", "disarm", "break", "mr_per_stack_pct",
                "curse_duration", "prison_duration", "pull_distance", "pull_speed", "incoming_amp",
            )
        ) or (any(n < 0 for n in nums) and any(w in kl for w in ("armor", "resist", "move", "speed", "attack"))):
            m |= _compat_bm("HAS_DEBUFF_CC")
        if any(
            w in kl
            for w in ("dps", "damage_per_second", "burn_damage", "poison", "dot_", "tick_damage", "damage_per_tick", "wave_damage")
        ) or (
            any(w in kl for w in ("tick_interval", "tick_rate", "damage_interval", "burn_interval"))
            and (m & _compat_bm("HAS_DAMAGE")) != 0
        ):
            m |= _compat_bm("HAS_DOT_PERIODIC")
        if any(
            w in kl
            for w in (
                "heal", "regen", "barrier", "shield", "absorb", "lifesteal",
                "damage_reduction", "dmg_reduction", "physical_reduc", "damage_block",
                "evasion", "magic_resist", "status_resist",
            )
        ):
            m |= _compat_bm("HAS_HEAL_SHIELD")
        if any(
            w in kl
            for w in (
                "projectile_speed", "missile_speed", "bolt_speed", "arrow_speed", "orb_speed",
                "hook_speed", "spear_speed", "wave_speed", "dagger_speed", "glaive_speed",
                "chain_speed", "snake_speed", "lance_speed", "blast_speed", "chaos_bolt_speed",
                "goo_speed", "initial_speed", "net_speed", "throw_speed", "magic_missile_speed",
            )
        ) or (kl == "speed" and max(nums) >= 400):
            m |= _compat_bm("HAS_PROJ_SPEED")
        if any(w in kl for w in ("chance", "odds", "probability")) and any(1 <= n <= 99 for n in nums) and "reduce" not in kl:
            m |= _compat_bm("HAS_RNG_CHANCE")
        if any(w in kl for w in ("radius", "aoe", "area_of_effect", "width", "splash", "cleave_distance")):
            m |= _compat_bm("HAS_AOE_ZONE")
    return m


def _pull_radius_key(specials: dict[str, dict[str, Any]]) -> str | None:
    """Choose one live impact radius. A line width or a companion aura cannot drive a pull."""
    for key in ("radius", "aoe", "area_of_effect", "effect_radius", "aoe_radius",
                "impact_radius", "stun_radius", "explosion_radius", "damage_radius",
                "light_strike_array_aoe", "split_earth_radius", "torrent_aoe", "crush_radius"):
        entry = specials.get(key)
        if entry and any(n > 0 for n in entry["nums"]) and not entry["meta"].get("RequiresScepter"):
            return key
    return None


def _compute_ability_compat_mask(
    ab_name: str,
    all_ab_defs: dict[str, dict[str, Any]],
    parent_to_comps: dict[str, list[str]],
    specials_cache: dict[str, dict[str, dict[str, Any]]],
    overhaul_aliases: dict[str, str] | None = None,
) -> int:
    """Compute the shared ability traits, including effects owned by companion abilities."""
    d = all_ab_defs.get(ab_name, {})
    partner = (overhaul_aliases or {}).get(ab_name, "")

    def in_pair_set(names: frozenset[str]) -> bool:
        return ab_name in names or (bool(partner) and partner in names)

    sp_self = specials_cache.setdefault(ab_name, _extract_ab_specials_for_compat(d))
    beh = {t.strip() for t in str(d.get("AbilityBehavior", "")).split("|") if t.strip()}
    if ab_name == "troll_warlord_battle_trance" or beh == {"DOTA_ABILITY_BEHAVIOR_NONE"}:
        beh.add("DOTA_ABILITY_BEHAVIOR_NO_TARGET")
    team = str(d.get("AbilityUnitTargetTeam", ""))

    fam_names = [ab_name, *(c for c in parent_to_comps.get(ab_name, []) if c in all_ab_defs)]
    m = 0
    is_pass = "DOTA_ABILITY_BEHAVIOR_PASSIVE" in beh
    is_tog = "DOTA_ABILITY_BEHAVIOR_TOGGLE" in beh
    is_chan = "DOTA_ABILITY_BEHAVIOR_CHANNELLED" in beh or _max_ab_kv_num(d, sp_self, "AbilityChannelTime") > 0
    is_autocast_orb = "DOTA_ABILITY_BEHAVIOR_AUTOCAST" in beh and "DOTA_ABILITY_BEHAVIOR_ATTACK" in beh
    is_attack_orb = is_autocast_orb or ("DOTA_ABILITY_BEHAVIOR_ATTACK" in beh and not is_pass and not is_tog)

    if is_chan:
        m |= _compat_bm("CHANNELLED")
    if is_tog:
        m |= _compat_bm("TOGGLE")
    if is_attack_orb:
        m |= _compat_bm("ATTACK_ORB")

    if not is_pass and not is_tog and not is_autocast_orb:
        if "DOTA_ABILITY_BEHAVIOR_VECTOR_TARGETING" in beh:
            m |= _compat_bm("ACT_VECTOR", "ACT_POINT_AOE")
        if "DOTA_ABILITY_BEHAVIOR_UNIT_TARGET" in beh:
            if ab_name == "doom_bringer_doom":
                m |= _compat_bm("ACT_UNIT_ENEMY")
            elif "FRIENDLY" in team and "ENEMY" not in team and "BOTH" not in team and "CUSTOM" not in team:
                m |= _compat_bm("ACT_UNIT_ALLY")
            elif (
                "BOTH" in team
                or "CUSTOM" in team
                or ("FRIENDLY" in team and "ENEMY" in team)
                or in_pair_set(_BOTH_TEAM_UNIT_TARGETS)
            ):
                m |= _compat_bm("ACT_UNIT_ENEMY", "ACT_UNIT_ALLY")
            else:
                m |= _compat_bm("ACT_UNIT_ENEMY")
        if "DOTA_ABILITY_BEHAVIOR_POINT" in beh or "DOTA_ABILITY_BEHAVIOR_DIRECTIONAL" in beh:
            m |= _compat_bm("ACT_POINT_AOE")
        if "DOTA_ABILITY_BEHAVIOR_NO_TARGET" in beh:
            is_friendly_buff = (
                "FRIENDLY" in team
                and "ENEMY" not in team
                and ab_name not in ("luna_eclipse", "skeleton_king_bone_guard", "chaos_knight_phantasm")
            )
            if in_pair_set(_SELF_BUFF_NOTGT_ABILITIES) or is_friendly_buff:
                m |= _compat_bm("ACT_NOTGT_BUFF")
                if any(
                    x in ab_name
                    for x in (
                        "blade_fury", "scorched_earth", "exorcism", "lunar_orbit",
                        "stone_gaze", "spiked_carapace", "flame_guard", "eye_of_the_storm", "crippling_fear",
                    )
                ):
                    m |= _compat_bm("ACT_NOTGT_OFF")
            else:
                m |= _compat_bm("ACT_NOTGT_OFF")

    if in_pair_set(_SUMMON_TRUE_ABILITIES):
        m |= _compat_bm("SUMMON_UNIT")
    ab_lower = ab_name.lower()
    if not in_pair_set(_NON_MOBILITY_OT_ABILITIES) and (
        "DOTA_ABILITY_BEHAVIOR_ROOT_DISABLES" in beh or any(sub in ab_lower for sub in _MOBILITY_SUBSTRINGS)
    ):
        m |= _compat_bm("MOBILITY_DASH")

    cd_max = max(_max_ab_kv_num(d, sp_self, "AbilityCooldown"), _max_ab_kv_num(d, sp_self, "AbilityChargeRestoreTime"))
    if _max_ab_kv_num(d, sp_self, "AbilityCastPoint") > 0:
        m |= _compat_bm("HAS_CAST_POINT")
    if cd_max >= 2.0:
        m |= _compat_bm("HAS_COOLDOWN_2S")
    if _max_ab_kv_num(d, sp_self, "AbilityCharges") > 0:
        m |= _compat_bm("HAS_CHARGES")
    if _max_ab_kv_num(d, sp_self, "AbilityManaCost") > 0 or _max_ab_kv_num(d, sp_self, "AbilityManacost") > 0:
        m |= _compat_bm("HAS_MANA_COST")
    if in_pair_set(_STRICT_BAN_REPLAY_ABILITIES):
        m |= _compat_bm("BAN_REPLAY_CLONE")

    for fam_ab in fam_names:
        fd = all_ab_defs.get(fam_ab, {})
        f_sp = specials_cache.setdefault(fam_ab, _extract_ab_specials_for_compat(fd))
        dmg_type = str(fd.get("AbilityUnitDamageType", "")).strip()
        if (dmg_type not in ("", "DAMAGE_TYPE_NONE") and not is_pass) or _max_ab_kv_num(fd, f_sp, "AbilityDamage") > 0:
            if ab_name not in ("huskar_blood_magic", "oracle_prognosticate"):
                m |= _compat_bm("HAS_DAMAGE")
        if "DOTA_ABILITY_BEHAVIOR_AOE" in str(fd.get("AbilityBehavior", "")):
            m |= _compat_bm("HAS_AOE_ZONE")
        m = _accumulate_special_compat_bits(m, f_sp, is_pass=is_pass, is_attack_orb=is_attack_orb)

    if ab_name in ("lion_voodoo", "shadow_shaman_voodoo"):
        m |= _compat_bm("HAS_DEBUFF_CC")
        m &= ~_compat_bm("HAS_DAMAGE", "HAS_DOT_PERIODIC")
    elif ab_name == "ot_innate_solar_pulse":
        m |= _compat_bm("HAS_DAMAGE", "HAS_HEAL_SHIELD")
    elif ab_name == "ot_innate_execution_mark":
        m |= _compat_bm("HAS_DEBUFF_CC")
    if is_pass and not is_tog:
        proc_bits = _compat_bm(
            "ATTACK_ORB", "HAS_COOLDOWN_2S", "HAS_DAMAGE", "HAS_DEBUFF_CC", "HAS_RNG_CHANCE", "SUMMON_UNIT"
        )
        if ab_name in _WEAPON_PROC_PASSIVES or (m & proc_bits) != 0:
            m |= _compat_bm("PASSIVE_PROC")
        else:
            m |= _compat_bm("PASSIVE_AURA_STAT")

    return m


def _compute_top_level_ability_damage_set(
    candidate_abs: set[str],
    all_ab_defs: dict[str, dict[str, Any]],
    specials_cache: dict[str, dict[str, dict[str, Any]]],
) -> list[str]:
    out: list[str] = []
    for ab in sorted(candidate_abs):
        d = all_ab_defs.get(ab)
        if not isinstance(d, dict):
            continue
        top_nums = extract_kv_nums(d.get("AbilityDamage", ""))
        if not any(n > 0 for n in top_nums):
            continue
        sp = specials_cache.setdefault(ab, _extract_ab_specials_for_compat(d))
        if not any(k.lower() == "abilitydamage" for k in sp):
            out.append(ab)
    return out


def _is_tracking_proj_vpcf(
    vp: str,
    pak: Any,
    codec: Any,
    parse_resource_container: Any,
    decode_kv3_plain: Any,
    cache: dict[str, bool],
) -> bool:
    cached = cache.get(vp)
    if cached is not None:
        return cached
    res = False
    rc = parse_resource_container(pak[vp].read())
    for blk in rc["blocks"]:
        if blk["type"] != "DATA":
            continue
        doc = decode_kv3_plain(blk["data"], codec)
        if not isinstance(doc, dict):
            break
        ops = doc.get("m_Operators") or []
        has_mv_cp2 = False
        for op in ops:
            if isinstance(op, dict) and op.get("_class") == "C_OP_MaxVelocity":
                if op.get("m_nOverrideCP", -1) == 2:
                    has_mv_cp2 = True
                    break
                mv = op.get("m_flMaxVelocity")
                if isinstance(mv, dict) and mv.get("m_nControlPoint") == 2:
                    has_mv_cp2 = True
                    break
        if not has_mv_cp2:
            break
        fgs = doc.get("m_ForceGenerators") or []
        has_attract = any(isinstance(fg, dict) and fg.get("_class") == "C_OP_AttractToControlPoint" for fg in fgs)
        cons = doc.get("m_Constraints") or []
        has_path = any(isinstance(c, dict) and c.get("_class") == "C_OP_ConstrainDistanceToPath" for c in cons)
        res = has_attract or has_path
        break
    cache[vp] = res
    return res


def _build_generated_ability_proj_specs(
    pak: Any,
    ab_to_hero: dict[str, str],
    hero_proj_speeds: dict[str, int],
    all_ab_defs: dict[str, dict[str, Any]],
    specials_cache: dict[str, dict[str, dict[str, Any]]],
) -> dict[str, tuple[str, int]]:
    from arcade_linux.vpk_loadout_lib import decode_kv3_plain, get_native_codec, parse_resource_container

    codec = get_native_codec()
    hero_dir_vpcfs: dict[str, list[str]] = {}
    for p in pak:
        if p.startswith("particles/units/heroes/hero_") and p.endswith(".vpcf_c") and p.count("/") == 4:
            hero_dir_vpcfs.setdefault(p.split("/")[3], []).append(p)

    vpcf_tracking_cache: dict[str, bool] = {}

    def extract_proj_speed(ab_nm: str, h_npc: str) -> int:
        adef = all_ab_defs.get(ab_nm)
        if isinstance(adef, dict):
            sp = specials_cache.setdefault(ab_nm, _extract_ab_specials_for_compat(adef))
            for kp in _PROJ_SPEED_EXTRACT_KEYS:
                for sk, sv in sp.items():
                    skl = sk.lower()
                    if (kp == "speed" and skl == "speed") or (kp != "speed" and kp in skl):
                        pos = [n for n in sv["nums"] if n >= 300]
                        if pos:
                            return int(round(max(pos)))
        hspd = hero_proj_speeds.get(h_npc, 0)
        return hspd if hspd >= 400 else 1200

    ab_hero_full = dict(ab_to_hero)
    for extra_ab, extra_h in (
        ("morphling_adaptive_strike_str", "npc_dota_hero_morphling"),
        ("alchemist_unstable_concoction_throw", "npc_dota_hero_alchemist"),
        ("tiny_toss_tree", "npc_dota_hero_tiny"),
        ("tinker_heat_seeking_missile", "npc_dota_hero_tinker"),
    ):
        ab_hero_full.setdefault(extra_ab, extra_h)

    out: dict[str, tuple[str, int]] = {}
    for ov_ab, ov_vpcf in _EXPLICIT_ABILITY_PROJ_OVERRIDES.items():
        out[ov_ab] = (ov_vpcf, extract_proj_speed(ov_ab, ab_hero_full.get(ov_ab, "")))

    bad_fn_tokens = (
        "_child", "_model", "_dummy", "_old", "_copy", "_ti", "_immortal",
        "_arcana", "_persona", "_fallback", "_damageonly", "_purple", "_low", "_mid", "_ward",
    )
    proj_hint_tokens = ("_proj", "_projectile", "_prj", "_toss", "_arrow", "_cask", "_bolt", "_blast")

    for ab_nm, h_npc in sorted(ab_hero_full.items()):
        if ab_nm in out or ab_nm in _LINEAR_WAVE_PROJ_EXCLUDE:
            continue
        adef = all_ab_defs.get(ab_nm)
        if not isinstance(adef, dict):
            continue
        beh = str(adef.get("AbilityBehavior", ""))
        is_orb = "DOTA_ABILITY_BEHAVIOR_ATTACK" in beh
        is_ut = "DOTA_ABILITY_BEHAVIOR_UNIT_TARGET" in beh
        is_special_homing = ab_nm in ("skywrath_mage_concussive_shot", "queenofpain_scream_of_pain")
        if not (is_orb or is_ut or is_special_homing):
            continue
        sp = specials_cache.setdefault(ab_nm, _extract_ab_specials_for_compat(adef))
        has_spd = any(
            ((kp == "speed" and sk.lower() == "speed") or (kp != "speed" and kp in sk.lower()))
            and any(n >= 300 for n in sv["nums"])
            for kp in _PROJ_SPEED_EXTRACT_KEYS
            for sk, sv in sp.items()
        )
        if not has_spd and not is_orb:
            continue
        h_short = h_npc.replace("npc_dota_hero_", "", 1)
        folder = _HERO_PARTICLE_DIR_ALIASES.get(h_short, f"hero_{h_short}")
        if folder not in hero_dir_vpcfs:
            alt_folder = "hero_" + h_short.replace("_", "")
            if alt_folder in hero_dir_vpcfs:
                folder = alt_folder
        cands = hero_dir_vpcfs.get(folder, [])
        if not cands:
            continue
        ab_stem = ab_nm
        for pref in (h_short + "_", h_short.replace("_", "") + "_", folder.replace("hero_", "") + "_"):
            if ab_stem.startswith(pref):
                ab_stem = ab_stem[len(pref):]
                break
        ab_compact = ab_stem.replace("_", "")
        ab_tokens = [t for t in ab_stem.split("_") if len(t) >= 3]
        if not ab_tokens:
            continue
        scored: list[tuple[float, str]] = []
        for vp in cands:
            fn = vp.rsplit("/", 1)[1][:-7]
            if h_short != "rubick" and "rubick" in fn:
                continue
            if "base_attack" in fn or any(bad in fn for bad in bad_fn_tokens):
                continue
            fn_compact = fn.replace("_", "")
            if ab_nm in fn or ab_stem in fn or (len(ab_compact) >= 6 and ab_compact in fn_compact):
                score = 100.0
            elif all(t in fn for t in ab_tokens):
                score = 80.0
            elif (
                len(ab_tokens) >= 2
                and sum(1 for t in ab_tokens if t in fn) == len(ab_tokens) - 1
                and any(fn.endswith(sf) or sf in fn for sf in proj_hint_tokens)
            ):
                score = 60.0
            else:
                continue
            if not _is_tracking_proj_vpcf(
                vp, pak, codec, parse_resource_container, decode_kv3_plain, vpcf_tracking_cache
            ):
                continue
            if any(w in fn for w in ("_proj", "_projectile", "_prj", "_tracking")):
                score += 10.0
            score -= len(fn) * 0.1
            scored.append((score, vp[:-2]))
        if scored:
            scored.sort(key=lambda x: (-x[0], x[1]))
            out[ab_nm] = (scored[0][1], extract_proj_speed(ab_nm, h_npc))

    return dict(sorted(out.items()))


def compute_compat_and_proj_specs(ctx: CodegenContext) -> None:
    """Compute companion maps, ability compat masks, top-level damage set, and tracking projectile specs."""
    hero_slot_abs: set[str] = getattr(ctx, "hero_slot_abilities", set())
    ctx.omg_keep_hidden = filter_companion_map(ctx.omg_keep_hidden, ctx.all_ab_defs_for_compat, hero_slot_abs)
    ctx.parent_to_companions, ctx.companion_to_parent = _build_merged_companion_maps(
        ctx.omg_keep_hidden,
        ctx.omg_overrides_data.get("linkedCompanions", {}),
        ctx.omg_overrides_data.get("heroTwinFamilyAbilities", {}),
        ctx.all_ab_defs_for_compat,
        hero_slot_abs,
    )
    specials_compat_cache: dict[str, dict[str, dict[str, Any]]] = {}
    overhaul_aliases: dict[str, str] = {}
    for oh_row in ctx.overhaul_rows:
        tgt_ab = str(oh_row.get("target_ability") or "").strip()
        rt_ab = str(oh_row.get("runtime_ability") or tgt_ab).strip()
        if tgt_ab and rt_ab and rt_ab != tgt_ab:
            overhaul_aliases[tgt_ab] = rt_ab
            overhaul_aliases[rt_ab] = tgt_ab

    for b_ab_key, b_meta in ctx.birth_ability_meta.items():
        b_mask = _compute_ability_compat_mask(
            b_ab_key,
            ctx.all_ab_defs_for_compat,
            ctx.parent_to_companions,
            specials_compat_cache,
            overhaul_aliases,
        )
        # Selection and execution must agree, including for spells whose
        # radius is stored in a named ability special instead of GetAOERadius.
        radius_key = _pull_radius_key(specials_compat_cache[b_ab_key])
        if radius_key:
            b_meta["pullRadiusKey"] = radius_key
            b_mask |= _compat_bm("HAS_PULL_RADIUS", "HAS_AOE_ZONE")
        if b_meta["category"] == "INNATE":
            b_mask |= _compat_bm("INNATE")
        b_meta["compatMask"] = b_mask

    ctx.omg_compat_masks = {}
    for sp_entry in ctx.omg_abilities_data["specs"]:
        o_ab_key = str(sp_entry["abilityName"])
        o_mask = (
            int(ctx.birth_ability_meta[o_ab_key]["compatMask"])
            if o_ab_key in ctx.birth_ability_meta
            else _compute_ability_compat_mask(
                o_ab_key,
                ctx.all_ab_defs_for_compat,
                ctx.parent_to_companions,
                specials_compat_cache,
                overhaul_aliases,
            )
        )
        if sp_entry["category"] == "INNATE":
            o_mask |= _compat_bm("INNATE")
        ctx.omg_compat_masks[o_ab_key] = o_mask

    top_level_dmg_candidates: set[str] = (
        set(ctx.birth_ability_meta.keys())
        | set(ctx.omg_compat_masks.keys())
        | set(ctx.parent_to_companions.keys())
        | set(ctx.companion_to_parent.keys())
    )
    ctx.top_level_ab_dmg_list = _compute_top_level_ability_damage_set(
        top_level_dmg_candidates,
        ctx.all_ab_defs_for_compat,
        specials_compat_cache,
    )

    ctx.generated_ability_proj_specs = _build_generated_ability_proj_specs(
        ctx.pak,
        ctx.ab_to_hero_for_proj,
        ctx.hero_proj_speeds,
        ctx.all_ab_defs_for_compat,
        specials_compat_cache,
    )
