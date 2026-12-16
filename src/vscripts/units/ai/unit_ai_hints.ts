/**
 * Slim Tactical AI Metadata & Spec Reload Bridge (`unit_ai_hints.ts`).
 *
 *   - Re-exports `AI_CAST_SPECS`, `AI_CAST_SPEC_INDEX_BY_NAME`, `AiCastTier`, `BLOCKED_BOSS_TARGET_SPELLS`, `HERO_ONLY_TARGET_ABILITIES`, and `AiCastSpec`.
 *   - Bridges `UNIT_ABILITY_SPECS` hot-reloads from `unit_ability_runtime.ts` without hash-delete churn.
 */

import { UNIT_ABILITY_SPECS, type UnitAbilitySpec } from "units/data/ability_specs";
export {
    AI_CAST_SPECS,
    AI_CAST_SPEC_INDEX_BY_NAME,
    AiCastTier,
    BLOCKED_BOSS_TARGET_SPELLS_GEN as BLOCKED_BOSS_TARGET_SPELLS,
    HERO_ONLY_TARGET_ABILITIES,
    OMG_BLACKLISTED_ABILITIES,
    OMG_KEEP_HIDDEN_COMPANIONS,
} from "../../data/ai_cast_specs_generated";
export type { AiCastSpec } from "../../data/ai_cast_specs_generated";

let activeAiAbilitySpecs: Readonly<Record<string, UnitAbilitySpec>> = UNIT_ABILITY_SPECS;
let onSpecsReloadedCb: (() => void) | undefined;

export function registerAiSpecReloadHook(cb: () => void): void {
    onSpecsReloadedCb = cb;
}

export function setUnitAiSpecsMap(nextSpecs: Readonly<Record<string, UnitAbilitySpec>>): void {
    activeAiAbilitySpecs = nextSpecs;
    clearUnitAiHintCache();
}

export function getUnitAbilitySpec(abName: string): UnitAbilitySpec | undefined {
    return activeAiAbilitySpecs[abName];
}

export function clearUnitAiHintCache(): void {
    onSpecsReloadedCb?.();
}

/**
 * Exclude passive equipment and abilities managed directly by kit drivers.
 */
export const AI_BLACKLIST_NAMES: Readonly<Record<string, true>> = {
    item_tpscroll: true, item_travel_boots: true, item_travel_boots_2: true,
    item_ward_observer: true, item_ward_sentry: true, item_ward_dispenser: true, item_smoke_of_deceit: true,
    item_armlet: true, item_power_treads: true, item_vambrace: true, item_doubloon: true, item_moon_shard: true, item_hand_of_midas: true,
    skeleton_king_reincarnation: true, vengefulspirit_nether_swap: true, monkey_king_mischief: true, mars_bulwark: true,
    earth_spirit_stone_caller: true, tinker_keen_teleport: true, furion_teleportation: true,
    abyssal_underlord_dark_portal: true,
    crystal_maiden_freezing_field_stop: true,
    windrunner_focusfire_cancel: true, dazzle_nothl_projection_end: true, dazzle_through_the_realm: true,
    visage_stone_form_self_cast: true,
    kez_shodo_sai_parry_cancel: true, rubick_telekinesis_land_self: true, ringmaster_tame_the_beasts_crack: true,
    monkey_king_untransform: true, dawnbreaker_land: true, chaos_knight_armageddons_flank_end: true,
    largo_song_double_time: true, largo_song_fight_song: true, largo_song_good_vibrations: true,
    morphling_morph_agi: true, kez_switch_weapons: true, rubick_spell_steal: true, ot_rubick_spell_steal: true,
    nevermore_necromastery: true, meepo_divided_we_stand: true, generic_hidden: true, ability_capture: true,
    ot_omg_empty_basic: true, ot_omg_empty_ult: true,
    neutral_upgrade: true, neutral_gold_upgrade_ability: true,
};

/** Aura toggle items that must stay locked `ON` and never be toggled `OFF` by AI. */
export const AI_LOCKED_ON_TOGGLE_ITEMS: Readonly<Record<string, true>> = {
    item_radiance: true,
    item_ring_of_aquila: true,
};

export const STOCK_AUTOCAST_ORBS: Readonly<Record<string, "HP" | "MANA" | "FREE">> = {
    huskar_burning_spear: "HP", drow_ranger_frost_arrows: "MANA", viper_poison_attack: "MANA", clinkz_searing_arrows: "MANA",
    clinkz_tar_bomb: "MANA", enchantress_impetus: "MANA", silencer_glaives_of_wisdom: "MANA", obsidian_destroyer_arcane_orb: "MANA",
    ancient_apparition_chilling_touch: "MANA", jakiro_liquid_fire: "FREE", ot_jakiro_liquid_fire: "FREE", kunkka_tidebringer: "FREE",
    bounty_hunter_jinada: "FREE", doom_bringer_infernal_blade: "FREE", omniknight_hammer_of_purity: "FREE",
    ot_slark_saltwater_shiv: "MANA", treant_leech_seed: "FREE", tusk_walrus_punch: "FREE",
};

export const STOCK_PAIRED_SUB_ABILITIES: Readonly<Record<string, true>> = {
    ancient_apparition_ice_blast_release: true,
    bane_nightmare_end: true,
    dawnbreaker_converge: true,
    hoodwink_sharpshooter_release: true,
    keeper_of_the_light_illuminate_end: true,
    keeper_of_the_light_spirit_form_illuminate_end: true,
    kunkka_return: true,
    life_stealer_consume: true,
    naga_siren_song_of_the_siren_cancel: true,
    pangolier_gyroshell_stop: true,
    phoenix_icarus_dive_stop: true,
    phoenix_launch_fire_spirit: true,
    primal_beast_onslaught_release: true,
    rubick_telekinesis_land: true,
    shredder_return_chakram: true,
    shredder_return_chakram_2: true,
    tusk_launch_snowball: true,
    wisp_tether_break: true,
    ot_marci_grapple_throw: true,
};

export const CANT_SELF_TARGET_SPELLS: Readonly<Record<string, true>> = {
    abaddon_death_coil: true, marci_companion_run: true,
    wisp_tether: true, rubick_telekinesis: true, earth_spirit_boulder_smash: true,
    item_sphere: true, item_ot_tw_sphere: true,
};

export const STOCK_VECTOR_TARGET_MAP: Readonly<Record<string, true>> = {
    pangolier_swashbuckle: true, dark_seer_wall_of_replica: true, void_spirit_aether_remnant: true,
    muerta_dead_shot: true, marci_companion_run: true, clinkz_burning_army: true,
};

export const STOCK_GROUND_ZONE_MAP: Readonly<Record<string, { readonly family: string; readonly dur: number; readonly radius: number }>> = {
    faceless_void_chronosphere: { family: "chrono_cube", dur: 4.2, radius: 425 },
    enigma_midnight_pulse: { family: "midnight_pulse", dur: 9.0, radius: 550 },
    jakiro_macropyre: { family: "macropyre", dur: 10.0, radius: 325 },
    abyssal_underlord_firestorm: { family: "underlord_firestorm", dur: 6.0, radius: 425 },
    abyssal_underlord_pit_of_malice: { family: "pit_of_malice", dur: 9.0, radius: 400 },
    viper_nethertoxin: { family: "nethertoxin", dur: 6.5, radius: 400 },
    disruptor_static_storm: { family: "static_storm", dur: 5.5, radius: 500 },
    riki_smoke_screen: { family: "smoke_screen", dur: 6.0, radius: 375 },
    ancient_apparition_ice_vortex: { family: "ice_vortex", dur: 8.0, radius: 300 },
    bloodseeker_blood_bath: { family: "blood_rite", dur: 3.5, radius: 600 },
    sniper_shrapnel: { family: "sniper_shrapnel", dur: 10.0, radius: 400 },
    ot_legion_commander_duel: { family: "ot_lc_arena", dur: 5.5, radius: 450 },
    ot_abyssal_underlord_dark_portal: { family: "ot_underlord_rift", dur: 6.0, radius: 425 },
    ot_broodmother_spin_web: { family: "ot_brood_web", dur: 8.0, radius: 500 },
    ot_furion_teleportation: { family: "ot_furion_grove", dur: 6.0, radius: 375 },
    ot_pugna_decrepify: { family: "ot_pugna_veil", dur: 7.0, radius: 360 },
    ot_arc_warden_magnetic_field: { family: "ot_arc_pylon", dur: 6.5, radius: 350 },
    ot_monkey_king_wukongs_command: { family: "ot_mk_ring", dur: 8.0, radius: 550 },
    ot_dark_willow_terrorize: { family: "ot_dw_vortex", dur: 4.5, radius: 425 },
    ot_shredder_chakram: { family: "ot_shredder_chakram", dur: 4.5, radius: 300 },
};

export const STOCK_SELF_BUFF_VETO_MOD: Readonly<Record<string, string>> = {
    broodmother_insatiable_hunger: "modifier_broodmother_insatiable_hunger",
    sven_gods_strength: "modifier_sven_gods_strength", ot_sven_gods_strength: "modifier_ot_oh_sven_crusade", sven_warcry: "modifier_sven_warcry",
    dragon_knight_elder_dragon_form: "modifier_dragon_knight_dragon_form", lycan_shapeshift: "modifier_lycan_shapeshift",
    terrorblade_metamorphosis: "modifier_terrorblade_metamorphosis", undying_flesh_golem: "modifier_undying_flesh_golem",
    lone_druid_true_form: "modifier_lone_druid_true_form", marci_unleash: "modifier_marci_unleash",
    muerta_pierce_the_veil: "modifier_muerta_pierce_the_veil_buff", ursa_overpower: "modifier_ursa_overpower",
    ursa_enrage: "modifier_ursa_enrage", troll_warlord_battle_trance: "modifier_troll_warlord_battle_trance",
    ot_axe_berserkers_call: "modifier_ot_overhaul_banner_aura",
    life_stealer_rage: "modifier_life_stealer_rage", juggernaut_blade_fury: "modifier_juggernaut_blade_fury",
    windrunner_windrun: "modifier_windrunner_windrun",
    spirit_breaker_bulldoze: "modifier_spirit_breaker_bulldoze", doom_bringer_scorched_earth: "modifier_doom_bringer_scorched_earth_effect",
    batrider_firefly: "modifier_batrider_firefly", ember_spirit_flame_guard: "modifier_ember_spirit_flame_guard",
    gyrocopter_flak_cannon: "modifier_gyrocopter_flak_cannon", templar_assassin_refraction: "modifier_templar_assassin_refraction_absorb",
    clinkz_strafe: "modifier_clinkz_strafe", ot_clinkz_strafe: "modifier_ot_oh_clinkz_volley",
    night_stalker_crippling_fear: "modifier_night_stalker_crippling_fear_aura",
    death_prophet_exorcism: "modifier_death_prophet_exorcism", razor_eye_of_the_storm: "modifier_razor_eye_of_the_storm",
    leshrac_diabolic_edict: "modifier_leshrac_diabolic_edict", rattletrap_battery_assault: "modifier_rattletrap_battery_assault",
    dark_willow_shadow_realm: "modifier_dark_willow_shadow_realm_buff",
    winter_wyvern_arctic_burn: "modifier_winter_wyvern_arctic_burn_flight", keeper_of_the_light_spirit_form: "modifier_keeper_of_the_light_spirit_form",
    bloodseeker_bloodrage: "modifier_bloodseeker_bloodrage", ot_bloodseeker_bloodrage: "modifier_ot_oh_bs_blood_boil",
    snapfire_lil_shredder: "modifier_snapfire_lil_shredder_buff",
    ot_phoenix_supernova: "modifier_ot_oh_phoenix_solar_corona",
    ot_phoenix_sun_ray: "modifier_ot_oh_phoenix_sun_ray",
    ot_wisp_tether: "modifier_ot_oh_wisp_bond_buff",
    ot_brewmaster_primal_split: "modifier_ot_oh_brew_triad_stance",
    ot_naga_siren_song_of_the_siren: "modifier_ot_oh_naga_undertow",
    ot_dark_willow_shadow_realm: "modifier_ot_oh_dw_pixie_twilight",
    ot_slark_shadow_dance: "modifier_ot_oh_slark_shroud",
    ot_bex_shriek: "modifier_ot_bex_shriek_radial",
    ot_abyssal_underlord_dark_portal: "modifier_ot_oh_underlord_gate_window",
    ot_wisp_relocate: "modifier_ot_oh_wisp_relocate_foray",
    ot_puck_illusory_orb: "modifier_ot_oh_puck_orb_flight",
    ot_dazzle_nothl_projection: "modifier_ot_oh_dazzle_nothl_ascendance",
    ot_bounty_hunter_wind_walk: "modifier_ot_oh_bh_shadow_cloak",
    ot_phantom_assassin_blur: "modifier_ot_oh_pa_phantom_blur",
    ot_kunkka_x_marks_the_spot: "modifier_ot_oh_kunkka_sea_legs",
    ot_night_stalker_darkness: "modifier_ot_oh_ns_eclipse_dome",
    ot_marci_bodyguard: "modifier_ot_oh_marci_guard",
    ot_nevermore_frenzy: "modifier_ot_oh_sf_overdrive",
    ot_brewmaster_drunken_brawler: "modifier_ot_oh_brew_kata",
    ot_sniper_take_aim: "modifier_ot_oh_sniper_deadeye",
    kez_falcon_rush: "modifier_kez_falcon_rush",
    kez_shodo_sai: "modifier_kez_shodo_sai_parry",
    item_black_king_bar: "modifier_black_king_bar_immune",
    item_minotaur_horn: "modifier_black_king_bar_immune",
    item_ot_tw_black_king_bar: "modifier_ot_tw_bkb_avatar",
    item_satanic: "modifier_item_satanic_unholy",
    item_ot_tw_satanic: "modifier_ot_tw_satanic_unholy",
    item_bloodstone: "modifier_item_bloodstone_active",
    item_ot_tw_bloodstone: "modifier_ot_tw_bloodstone_pact",
    item_hood_of_defiance: "modifier_item_hood_of_defiance_barrier",
    item_crimson_guard: "modifier_item_crimson_guard_nostack",
    item_ot_tw_crimson_guard: "modifier_ot_tw_crimson_guard_active",
    item_pipe: "modifier_item_pipe_barrier",
    item_ot_tw_pipe: "modifier_ot_tw_pipe_barrier",
    item_boots_of_bearing: "modifier_item_boots_of_bearing_active",
    item_ot_tw_boots_of_bearing: "modifier_ot_tw_boots_of_bearing_active",
    item_ghost: "modifier_ghost_state",
    item_ot_tw_crellas_crozier: "modifier_ot_tw_crellas_active",
    item_martyrs_plate: "modifier_item_martyrs_plate",
    item_gale_guard: "modifier_item_gale_guard",
    item_flayers_bota: "modifier_item_flayers_bota_active",
    item_phase_boots: "modifier_item_phase_boots_active",
    item_ot_tw_greater_crit: "modifier_ot_tw_daedalus_whirlwind",
    item_blade_mail: "modifier_item_blade_mail_reflect",
    item_sphere: "modifier_item_sphere_target",
    item_ot_tw_sphere: "modifier_item_sphere_target",
    item_spider_legs: "modifier_item_spider_legs_active",
    item_woodland_striders: "modifier_item_woodland_striders_active",
    item_ot_tw_reality_hourglass: "modifier_ot_tw_reality_hourglass_escrow",
};

export const ALLY_BUFF_VETO_MOD: Readonly<Record<string, string>> = {
    ogre_magi_bloodlust: "modifier_ogre_magi_bloodlust",
    magnataur_empower: "modifier_magnataur_empower",
    lich_frost_shield: "modifier_lich_frost_shield",
    abaddon_aphotic_shield: "modifier_abaddon_aphotic_shield",
    legion_commander_press_the_attack: "modifier_legion_commander_press_the_attack",
    dark_seer_ion_shell: "modifier_dark_seer_ion_shell",
    grimstroke_spirit_walk: "modifier_grimstroke_spirit_walk_buff",
    omniknight_repel: "modifier_omniknight_repel",
    item_glimmer_cape: "modifier_item_glimmer_cape_fade",
    item_lotus_orb: "modifier_item_lotus_orb_active",
    item_solar_crest: "modifier_item_solar_crest_armor_addition",
    item_pavise: "modifier_item_pavise_shield",
    ot_winter_wyvern_cold_embrace: "modifier_ot_oh_wyvern_diamondize",
};
