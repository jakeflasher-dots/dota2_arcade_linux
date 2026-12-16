import { pendingTransfers } from "../shared/health_credit";
import { bindAmountRelease } from "../shared/amount_modifier";
import { UnitStateSoA, UnitFlag2, hasUnitFlag2 } from "../core/unit_state_soa";
import type { SpiritBearAmounts } from "../core/spirit_bear_stats";
import { fmtServerDisp, goldText, publishTableRaw } from "../core/numeric_text";
import { packNumbersInPlace } from "../shared/number_wire";

// These modifier-owned fields are authoritative. Only read registered effects,
// never evaluate a live combat hook to build a presentation value.
type DisplayField = "amount" | "maximumAmount" | "v1" | "v2" | "slow" | "barrierCur" | "barrierMax" |
    "hpPct" | "hpFlat" | "atkPct" | "asBonus" | "armorBonus" | "mrBonus" | "statusRes" | "spellAmp" |
    "displayStaggerPct" | "attrItemPotencyFrac" | "cachedAs" | "cachedRange" |
    "healReduction" | "suppression" | "auraNegArmor" | "msSlowPct" | "baseRegenPct" | "penaltyPct" |
    "msSlow" | "asSlow" | "msPct" | "atkSpeed" | "healRed" | "vulnPct" | "burnSlow" | "slowPct" |
    "hpBonus" | "hpPctBonus" | "hpRegenFlatBonus" | "hpRegenPctBonus" | "mpBonus" | "manaRegenFlatBonus" |
    "atkBonus" | "dmgReducPct" | "spellAmpPct" | "allDmgPctBonus" | "strBonus" | "agiBonus" | "intBonus" |
    "atkRangeBonus" | "evasionBonus" | "physBlockBonus" | "msFlatBonus" | "msCapBonusVal" | "cdrPctBonus" |
    "manaRedPctBonus" | "aoeBonusVal" | "castRangeBonusVal" | "statusResPctBonus" | "batAdjust" | "attrSpellAmpPct" |
    "buffAmpPctBonus" | "debuffAmpPctBonus" | "bonusDmgPct" | "GetModifierExtraHealthPercentage" |
    "OnTooltip" | "OnTooltip2" | "GetModifierPropertyRestorationAmplification" | "GetModifierSpellAmplify_Percentage" | "GetBonusNightVision" |
    "GetModifierAttackSpeedBonus_Constant" | "GetModifierStatusResistanceStacking" | "GetModifierSlowResistance_Stacking" |
    "GetModifierPhysicalArmorBonus" | "GetModifierMagicalResistanceBonus" | "GetModifierMoveSpeedBonus_Percentage" | "GetModifierMiss_Percentage";
type Effect = CDOTA_Buff & Partial<Record<DisplayField, number | ((this: CDOTA_Buff) => number)>>;
// SignMode: "+" = always signed (+N / -N), "-" = debuff negative (-|N|), "b" = beneficial negative (~-|N|),
// "s" = signed (+N / -N), "x" = multiplier (×N), "" = magnitude or cur/max.
type SignMode = "+" | "-" | "b" | "s" | "x" | "";
type StatKey =
    | "str" | "agi" | "int" | "all" | "damage" | "attack_speed" | "attack_range" | "spell_amp" | "item_potency"
    | "cleave" | "armor_break" | "armor" | "magic_resist" | "status_resist" | "evasion"
    | "health" | "hp_regen" | "barrier" | "movespeed" | "mana" | "mana_regen" | "cooldown"
    | "cast_range" | "aoe" | "buff_duration" | "debuff_duration" | "gold" | "summon" | "dmg_pure"
    | "night_vision" | "slow" | "blind" | "heal_cut" | "vuln" | "stored";
type Line = readonly [icon: StatKey, value: DisplayField, sign?: SignMode, suffix?: string, max?: DisplayField];
type Entry = {
    name: string;
    serial: string;
    mod: CDOTA_Buff;
    lines: readonly Line[];
    text: string;
    dirty: boolean;
    seenGen: number;
    isShield: boolean;
    squadSnap?: number[];
    bearStats?: SpiritBearAmounts;
    bearPct?: number;
};

// Structured ASCII icon wire protocol per buff serial:
//   "[?]<srcType>:<srcId>|<statKey>:<val>[|<statKey>:<val>...]"
// Leading "?" marks hover-only multi-stat walls (Body Forge / Spirit Bear) so
// the ambient bottom-right icon strip stays 1-4 compact rows without Chinese text.
const fields: Record<string, readonly Line[] | undefined> = {
    modifier_ot_oh_spirit_link: [["hp_regen", "OnTooltip", "+", "%"]],
    modifier_ot_oh_spirit_bear: [["summon", "OnTooltip", "", "%"]],
    modifier_ot_tw_spirit_vessel_damage: [["heal_cut", "healReduction", "-", "%"]],
    modifier_ot_tw_butterfly_blade_form: [["damage", "OnTooltip", "+", "%"]],
    modifier_ot_tw_aeon_disk_buff: [
        ["barrier", "suppression", "+", "%"],
        ["damage", "suppression", "-", "%"],
    ],
    modifier_ot_tw_boots_of_bearing_active: [["damage", "OnTooltip", "+"]],
    modifier_ot_tw_assault_enemy_debuff: [["armor_break", "auraNegArmor", "-"]],
    modifier_ot_tw_crellas_aura_debuff: [["heal_cut", "healReduction", "-", "%"]],
    modifier_ot_tw_crellas_slow: [["slow", "msSlowPct", "-", "%"]],
    modifier_ot_tw_heart_passive: [
        ["hp_regen", "baseRegenPct", "+", "%/s"],
        ["hp_regen", "GetModifierPropertyRestorationAmplification", "+", "%"],
    ],
    modifier_ot_tw_devils_bargain_blessing: [["vuln", "penaltyPct", "+", "%"]],
    modifier_ot_tw_investor_blessing: [["gold", "OnTooltip", "+"], ["gold", "OnTooltip2", "+", "%"]],
    modifier_ot_tw_seed_of_growth_blessing: [["all", "OnTooltip2", "+", "/lv"], ["all", "OnTooltip", "+"]],
    modifier_ot_tw_mjollnir_burst_slow: [["slow", "msSlow", "-", "%"], ["attack_speed", "asSlow", "-"]],
    modifier_ot_tw_time_zone_effect: [["movespeed", "msPct", "s", "%"], ["attack_speed", "atkSpeed", "s"]],
    modifier_ot_tw_assault_kill_stacks: [["damage", "OnTooltip", "+"]],
    modifier_ot_tw_desolator_kill_stacks: [["armor", "OnTooltip", "s"]],
    modifier_ot_tw_vladmir_kill_stacks: [["hp_regen", "OnTooltip", "+", "%"]],
    modifier_ot_tw_ynk_kill_stacks: [["mana", "OnTooltip", "+", "%"]],
    modifier_ot_tw_kns_kill_stacks: [["mana", "OnTooltip", "+", "%"]],
    modifier_ot_tw_caster_rapier_passive: [["spell_amp", "GetModifierSpellAmplify_Percentage", "+", "%"]],
    modifier_ot_moon_shard_blessing: [
        ["attack_speed", "GetModifierAttackSpeedBonus_Constant", "+"],
        ["night_vision", "GetBonusNightVision", "+"],
    ],
    modifier_ot_tw_skadi_spell_frost: [
        ["attack_speed", "asSlow", "-"],
        ["slow", "msSlow", "-", "%"],
        ["heal_cut", "healRed", "-", "%"],
    ],
    modifier_ot_tw_silver_edge_vuln: [["vuln", "vulnPct", "+", "%"]],
    modifier_ot_skadi_ice_blast: [["heal_cut", "healReduction", "-", "%"]],
    modifier_ot_tw_mkb_mres_shred: [["magic_resist", "OnTooltip", "-", "%"]],
    modifier_ot_tw_starforge_burn: [["slow", "burnSlow", "-", "%"]],
    modifier_ot_vanguard_fervor: [["damage", "OnTooltip", "+", "%"]],
    modifier_ot_bfury_frenzy: [["damage", "OnTooltip", "+"]],
    modifier_ot_caduceus_empower_slow: [["slow", "slowPct", "-", "%"]],
    mod_ot_u_status_shield: [["barrier", "amount", "", "", "maximumAmount"]],
    mod_ot_u_status_injury: [["vuln", "amount", "+"]],
    mod_ot_u_volatile_shield: [["barrier", "amount", "", "", "maximumAmount"]],
    mod_ot_u_static_link_debuff: [["damage", "amount", "-"]],
    mod_ot_u_generic_slow: [["slow", "amount", "-", "%"]],
    mod_ot_u_primal_petrify_debuff: [["armor_break", "amount", "-"]],
    modifier_ot_squad_stats: [
        ["str", "strBonus", "+"], ["agi", "agiBonus", "+"], ["int", "intBonus", "+"],
        ["health", "hpBonus", "+"], ["health", "hpPctBonus", "+", "%"],
        ["hp_regen", "hpRegenFlatBonus", "+", "/s"], ["hp_regen", "hpRegenPctBonus", "+", "%/s"],
        ["mana", "mpBonus", "+"], ["mana_regen", "manaRegenFlatBonus", "+", "/s"],
        ["damage", "atkBonus", "+"], ["attack_speed", "asBonus", "+"],
        ["armor", "armorBonus", "+"], ["magic_resist", "mrBonus", "+", "%"],
        ["barrier", "dmgReducPct", "+", "%"], ["spell_amp", "spellAmpPct", "+", "%"],
        ["spell_amp", "attrSpellAmpPct", "+", "%"], ["damage", "allDmgPctBonus", "+", "%"],
        ["attack_range", "atkRangeBonus", "+"], ["evasion", "evasionBonus", "+", "%"],
        ["barrier", "physBlockBonus", "+"], ["movespeed", "msFlatBonus", "+"],
        ["movespeed", "msCapBonusVal", "+"], ["cooldown", "cdrPctBonus", "+", "%"],
        ["mana", "manaRedPctBonus", "b", "%"], ["aoe", "aoeBonusVal", "+"],
        ["cast_range", "castRangeBonusVal", "+"], ["status_resist", "statusResPctBonus", "+", "%"],
        ["attack_speed", "batAdjust", "b", "s"], ["buff_duration", "buffAmpPctBonus", "+", "%"],
        ["debuff_duration", "debuffAmpPctBonus", "+", "%"],
    ],
    modifier_ot_keystone_giant_tread: [["health", "GetModifierExtraHealthPercentage", "+", "%"]],
    modifier_ot_astral_projection: [
        ["health", "hpPct", "+", "%"], ["health", "hpFlat", "s"],
        ["damage", "atkPct", "+", "%"], ["attack_speed", "asBonus", "+"],
        ["armor", "armorBonus", "s"], ["magic_resist", "mrBonus", "+", "%"],
        ["status_resist", "statusRes", "+", "%"], ["spell_amp", "spellAmp", "+", "%"],
    ],
    modifier_ot_mirage_reflection_fx: [["item_potency", "attrItemPotencyFrac", "+", "%"]],
    modifier_ot_creep_combat_tuning: [["attack_speed", "cachedAs", "s"]],
    modifier_ot_creep_combat_tuning_range: [["attack_speed", "cachedAs", "s"], ["attack_range", "cachedRange", "s"]],
    modifier_ot_boss_menace_aura: [
        ["stored", "displayStaggerPct", "", "%"],
        ["status_resist", "GetModifierStatusResistanceStacking", "+", "%"],
    ],
    modifier_ot_bex_bogg_clone: [["barrier", "barrierCur", "", "", "barrierMax"]],
    modifier_ot_tw_crimson_guard_active: [["barrier", "amount", "+"]],
    modifier_ot_tw_desolator_corrupt_bonus: [["armor_break", "amount", "-"]],
    modifier_ot_tw_devastator_mres_bonus: [["magic_resist", "amount", "-", "%"]],
    modifier_ot_tw_mom_as_steal: [["attack_speed", "amount", "+"]],
    modifier_ot_tw_mom_as_debuff: [["attack_speed", "amount", "-"]],
    modifier_ot_tw_reality_hourglass_escrow: [["stored", "amount", ""]],
    modifier_ot_tw_reality_hourglass_settle: [["stored", "amount", "-"]],
    modifier_ot_tw_hand_of_midas_surge: [
        ["attack_speed", "asBonus", "+"],
        ["armor", "armorBonus", "+"],
        ["movespeed", "msPct", "+", "%"],
    ],
    modifier_ot_blood_debt_debuff: [["stored", "amount", "-"]],
    modifier_ot_gravity_sheared: [["armor_break", "amount", "-"]],
    modifier_ot_keystone_giant_tread_slow: [["attack_speed", "slow", "-"]],
    modifier_ot_keystone_armor_verdict_shred: [["armor_break", "amount", "-"]],
    modifier_ot_mutator_o24_spellcrit: [["stored", "v1", "", "", "v2"]],
    modifier_ot_mutator_o17_blood_seal: [["stored", "v1", ""]],
    modifier_ot_mutator_o20_tachyonic: [["stored", "v1", ""]],
    modifier_ot_mutator_o28_rime: [["slow", "v1", "-", "%"]],
    modifier_ot_relic_stat_speed: [["attack_speed", "amount", "s"]],
    modifier_ot_relic_stat_move: [["movespeed", "amount", "s", "%"]],
    modifier_ot_riptide_shell_slow: [["slow", "amount", "-", "%"]],
    modifier_ot_relic_stat_attack: [["damage", "amount", "s"]],
    modifier_ot_relic_stat_strike: [["damage", "amount", "+"]],
    modifier_ot_innate_iron_retaliation_slow: [
        ["slow", "GetModifierMoveSpeedBonus_Percentage", "-", "%"],
        ["attack_speed", "GetModifierAttackSpeedBonus_Constant", "-"],
    ],
    modifier_ot_innate_spellblade_surge_debuff: [["armor_break", "GetModifierPhysicalArmorBonus", "-"]],
    modifier_ot_innate_pack_resonance_debuff: [["armor_break", "GetModifierPhysicalArmorBonus", "-"]],
    modifier_ot_innate_execution_mark_debuff: [["vuln", "bonusDmgPct", "+", "%"]],
    modifier_ot_innate_vanguard_disruption_debuff: [
        ["armor_break", "GetModifierPhysicalArmorBonus", "-"],
        ["magic_resist", "GetModifierMagicalResistanceBonus", "-", "%"],
    ],
    modifier_ot_overhaul_sven_vigil_intimidate: [["damage", "OnTooltip", "-", "%"]],
    modifier_ot_overhaul_sven_vigil_vanguard: [["barrier", "amount", "+"]],
    modifier_ot_overhaul_axe_execution_mark: [["vuln", "OnTooltip", "+", "%"]],
    modifier_ot_overhaul_ursa_claw_rend: [["armor_break", "OnTooltip", "-"]],
    modifier_ot_oh_rubick_unravel_debuff: [["magic_resist", "OnTooltip", "-", "%"]],
    modifier_ot_oh_morph_mirror_debuff: [
        ["armor_break", "OnTooltip", "-"],
        ["damage", "OnTooltip2", "-", "%"],
        ["slow", "GetModifierMoveSpeedBonus_Percentage", "-", "%"],
    ],
    modifier_ot_oh_enchant_glade_debuff: [["slow", "OnTooltip", "-", "%"]],
    modifier_ot_oh_enchant_range_buff: [["attack_range", "OnTooltip", "+"]],
    modifier_ot_oh_kez_parry_guard: [["barrier", "OnTooltip", "+", "%"]],
    modifier_ot_oh_lc_gladiator_ward: [["barrier", "OnTooltip", "+", "%"]],
    modifier_ot_oh_mirana_solar_blind: [["blind", "OnTooltip", "", "%"]],
    modifier_ot_oh_oracle_rain_enemy: [["heal_cut", "amount", "-", "%"]],
    modifier_ot_oh_wyvern_diamondize: [["hp_regen", "OnTooltip", "+", "/s"]],
    modifier_ot_oh_wyvern_diamond_fury: [["damage", "OnTooltip", "+", "%"]],
    modifier_ot_oh_wyvern_rime_curse: [["attack_speed", "OnTooltip", "+"]],
    modifier_ot_oh_od_shard_surge: [["movespeed", "OnTooltip", "+", "%"]],
    modifier_ot_oh_sd_mr_shred: [["magic_resist", "OnTooltip", "-", "%"]],
    modifier_ot_oh_sd_fractured_root: [["vuln", "OnTooltip", "+", "%"]],
    modifier_ot_oh_pugna_nether_veil: [["magic_resist", "OnTooltip", "-", "%"], ["slow", "OnTooltip2", "-", "%"]],
    modifier_ot_oh_pugna_mobile_drain: [["hp_regen", "amount", "+", "/s"]],
    modifier_ot_oh_tb_soul_contract_debuff: [["hp_regen", "OnTooltip", "+", "%"], ["dmg_pure", "OnTooltip2", "", "%"]],
    modifier_ot_oh_razor_storm_conduit: [["damage", "OnTooltip", "-"], ["slow", "OnTooltip2", "-", "%"]],
    modifier_ot_oh_venge_rift_armor: [["vuln", "amount", "+", "%"]],
    modifier_ot_oh_phoenix_sunfire_burn: [["attack_speed", "amount", "-"]],
    modifier_ot_oh_ta_prism_slow: [["slow", "OnTooltip", "-", "%"]],
    modifier_ot_oh_brood_snare_debuff: [["slow", "amount", "-", "%"], ["vuln", "OnTooltip2", "+", "%"]],
    modifier_ot_oh_brood_spider_poison: [["slow", "amount", "-", "%"]],
    modifier_ot_oh_sb_nether_wake: [["status_resist", "OnTooltip", "+", "%"]],
    modifier_ot_oh_batrider_burning_whip: [["health", "amount", "-", "/s"]],
    modifier_ot_oh_arc_rift_blind: [["blind", "OnTooltip", "", "%"], ["slow", "GetModifierMoveSpeedBonus_Percentage", "-", "%"]],
    modifier_ot_oh_arc_flux_debuff: [["slow", "GetModifierMoveSpeedBonus_Percentage", "-", "%"], ["health", "OnTooltip", "-", "/s"]],
    modifier_ot_oh_arc_rune_surge: [["cooldown", "OnTooltip", "+", "%"]],
    modifier_ot_oh_et_scepter_bkb: [["magic_resist", "OnTooltip", "+", "%"]],
    modifier_ot_oh_dazzle_nothl_armor: [["armor_break", "OnTooltip", "-"]],
    modifier_ot_oh_dazzle_nothl_hex: [["slow", "OnTooltip", "-", "%"]],
    modifier_ot_oh_pl_phantom_mark: [["vuln", "OnTooltip", "+", "%"]],
    modifier_ot_oh_spectre_haunt_dread: [
        ["slow", "OnTooltip", "-", "%"],
        ["blind", "GetModifierMiss_Percentage", "", "%"],
        ["vuln", "vulnPct", "+", "%"],
    ],
    modifier_ot_oh_blood_mist_slow: [["slow", "amount", "-", "%"]],
    modifier_ot_bex_madness_tracker: [["vuln", "amount", "+"]],
    modifier_ot_oh_ms_slow: [["slow", "amount", "-", "%"]],
    modifier_ot_oh_omni_ward_volley: [
        ["stored", "OnTooltip", "", "", "OnTooltip2"],
        ["magic_resist", "GetModifierMagicalResistanceBonus", "+", "%"],
        ["status_resist", "GetModifierStatusResistanceStacking", "+", "%"],
    ],
    modifier_ot_oh_puck_orb_blind: [["blind", "OnTooltip", "", "%"], ["slow", "GetModifierMoveSpeedBonus_Percentage", "-", "%"]],
    modifier_ot_oh_puck_fae_phase: [["movespeed", "OnTooltip", "+", "%"]],
    modifier_ot_oh_hoodwink_deadeye_break: [["slow", "OnTooltip", "-", "%"]],
    modifier_ot_oh_aa_cold_vortex_debuff: [
        ["magic_resist", "OnTooltip", "-", "%"],
        ["slow", "GetModifierMoveSpeedBonus_Percentage", "-", "%"],
    ],
    modifier_ot_oh_naga_undertow_debuff: [
        ["slow", "GetModifierMoveSpeedBonus_Percentage", "-", "%"],
        ["blind", "GetModifierMiss_Percentage", "", "%"],
        ["stored", "OnTooltip", ""],
    ],
    modifier_ot_oh_nyx_vendetta_break: [["vuln", "OnTooltip", "+", "%"]],
    modifier_ot_oh_ns_blood_scent: [["slow", "OnTooltip", "-", "%"]],
    modifier_ot_oh_enigma_melting_strike_debuff: [["armor_break", "OnTooltip", "-"]],
    modifier_ot_oh_ns_night_prey: [["attack_speed", "OnTooltip", "-"]],
    modifier_ot_oh_tusk_chill_debuff: [["attack_speed", "OnTooltip", "-"]],
    modifier_ot_oh_ringmaster_tonic: [["status_resist", "OnTooltip", "+", "%"]],
    modifier_ot_oh_lion_vortex_slow: [["slow", "amount", "-", "%"]],
    modifier_ot_oh_jakiro_liquid_fire_debuff: [["attack_speed", "OnTooltip", "-"], ["slow", "OnTooltip2", "-", "%"]],
    modifier_ot_oh_troll_axe_slow: [["slow", "amount", "-", "%"]],
    modifier_ot_oh_troll_axe_blind: [["blind", "amount", "", "%"]],
    modifier_ot_oh_phoenix_sun_ray_slow: [["slow", "amount", "-", "%"]],
    modifier_ot_oh_hoodwink_canopy: [["barrier", "OnTooltip", "+", "%"]],
    modifier_ot_oh_hoodwink_mine_shred: [["magic_resist", "OnTooltip", "-", "%"], ["armor_break", "OnTooltip2", "-"]],
    modifier_ot_oh_slardar_shred: [["armor_break", "OnTooltip", "-"]],
    modifier_ot_oh_slardar_haze: [["armor_break", "OnTooltip", "-"]],
    modifier_ot_oh_slardar_soaked: [["slow", "OnTooltip", "-", "%"], ["attack_speed", "OnTooltip2", "-"]],
    modifier_ot_oh_undying_mire_shred: [["vuln", "OnTooltip", "+", "%"], ["heal_cut", "OnTooltip2", "-", "%"]],
    modifier_ot_oh_ds_shard_wake_debuff: [["slow", "OnTooltip", "-", "%"]],
    modifier_ot_oh_wisp_tether_target: [["slow", "OnTooltip", "-", "%"]],
    modifier_ot_oh_bs_blood_bond: [["vuln", "OnTooltip", "+", "%"]],
    modifier_ot_oh_sf_soul_blight: [["magic_resist", "OnTooltip", "-", "%"]],
    modifier_ot_oh_sf_shadowraze_debuff: [["slow", "GetModifierMoveSpeedBonus_Percentage", "-", "%"]],
    modifier_ot_oh_brew_wind_deflect: [["barrier", "OnTooltip", "+", "%"]],
    modifier_ot_oh_brew_void_debuff: [["magic_resist", "OnTooltip", "-", "%"], ["status_resist", "OnTooltip", "-", "%"]],
    modifier_ot_oh_innate_as_slow: [["attack_speed", "amount", "-"]],
    modifier_ot_oh_saltwater_loss: [["slow", "amount", "-", "%"], ["heal_cut", "amount", "-", "%"]],
};

const shields: Record<string, string> = {
    modifier_ot_phase_aegis: "k:barrier",
    modifier_ot_blood_debt_barrier: "k:barrier",
    modifier_ot_tw_solar_crest_ally: "i:item_ot_tw_solar_crest",
    modifier_ot_tw_pipe_barrier: "i:item_ot_tw_pipe",
    modifier_ot_tw_pipe_symmetry_barrier: "i:item_ot_tw_pipe",
    modifier_ot_tw_crimson_symmetry_barrier: "i:item_ot_tw_crimson_guard",
    modifier_ot_tw_cheese_shield_blessing: "i:item_ot_tw_cheese_shield",
    modifier_ot_tw_triumvirate_shield: "i:item_ot_tw_triumvirate_seal",
    modifier_ot_relic_polarity: "k:score", modifier_ot_relic_stat_guard: "k:score",
    modifier_ot_oh_all_barrier: "k:barrier", modifier_ot_oh_blood_mist_barrier: "k:barrier",
    modifier_ot_overhaul_timber_saw_shield: "k:barrier", modifier_ot_oh_phoenix_solar_corona: "k:barrier",
    modifier_ot_oh_oracle_deferred_ward: "k:barrier", modifier_ot_oh_marci_guard: "k:barrier",
    modifier_ot_mutator_astral_shield: "k:barrier",
    modifier_ot_universal_resonant_pulse_barrier: "k:barrier", modifier_ot_universal_shield_crash_barrier: "k:barrier",
};
fields.modifier_ot_boss_assassin_menace_aura = fields.modifier_ot_boss_menace_aura;
for (const [name] of pairs(shields)) fields[name] = [["barrier", "amount", "", "", "maximumAmount"]];

// Fixed source badges for permanent blessings & system modifiers whose GetAbility() is absent or generic.
const sourceOverride: Readonly<Record<string, string>> = {
    modifier_ot_moon_shard_blessing: "i:item_moon_shard",
    modifier_ot_tw_cheese_shield_blessing: "i:item_ot_tw_cheese_shield",
    modifier_ot_tw_devils_bargain_blessing: "i:item_ot_tw_devils_bargain_blessing",
    modifier_ot_tw_investor_blessing: "i:item_ot_tw_investor_blessing",
    modifier_ot_tw_seed_of_growth_blessing: "i:item_ot_tw_seed_of_growth_blessing",
    modifier_ot_squad_stats: "k:forge_token",
    modifier_ot_astral_projection: "k:vuln",
    modifier_ot_boss_menace_aura: "k:vuln",
    modifier_ot_boss_assassin_menace_aura: "k:vuln",
    modifier_ot_mirage_reflection_fx: "k:mirage",
    modifier_ot_creep_combat_tuning: "k:creep",
    modifier_ot_creep_combat_tuning_range: "k:creep",
};

// Fallback source badges when a timed modifier outlives its item/ability handle.
const sourceFallback: Readonly<Record<string, string>> = {
    modifier_ot_tw_spirit_vessel_damage: "i:item_ot_tw_spirit_vessel",
    modifier_ot_tw_butterfly_blade_form: "i:item_ot_tw_butterfly",
    modifier_ot_tw_aeon_disk_buff: "i:item_ot_tw_aeon_disk",
    modifier_ot_tw_boots_of_bearing_active: "i:item_ot_tw_boots_of_bearing",
    modifier_ot_tw_assault_enemy_debuff: "i:item_ot_tw_assault",
    modifier_ot_tw_assault_kill_stacks: "i:item_ot_tw_assault",
    modifier_ot_tw_crellas_aura_debuff: "i:item_ot_tw_crellas_crozier",
    modifier_ot_tw_crellas_slow: "i:item_ot_tw_crellas_crozier",
    modifier_ot_tw_heart_passive: "i:item_ot_tw_heart",
    modifier_ot_tw_mjollnir_burst_slow: "i:item_mjollnir",
    modifier_ot_tw_time_zone_effect: "i:item_ot_tw_dark_terror",
    modifier_ot_tw_desolator_kill_stacks: "i:item_desolator",
    modifier_ot_tw_desolator_corrupt_bonus: "i:item_desolator",
    modifier_ot_tw_vladmir_kill_stacks: "i:item_ot_tw_vladmir",
    modifier_ot_tw_ynk_kill_stacks: "i:item_yasha_and_kaya",
    modifier_ot_tw_kns_kill_stacks: "i:item_ot_tw_kaya_and_sange",
    modifier_ot_tw_caster_rapier_passive: "i:item_ot_tw_caster_rapier",
    modifier_ot_tw_skadi_spell_frost: "i:item_skadi",
    modifier_ot_skadi_ice_blast: "i:item_skadi",
    modifier_ot_tw_silver_edge_vuln: "i:item_silver_edge",
    modifier_ot_tw_mkb_mres_shred: "i:item_ot_tw_monkey_king_bar",
    modifier_ot_tw_starforge_burn: "i:item_ot_tw_starforge",
    modifier_ot_vanguard_fervor: "i:item_ot_vanguard_blade",
    modifier_ot_bfury_frenzy: "i:item_bfury",
    modifier_ot_caduceus_empower_slow: "i:item_caduceus",
    modifier_ot_tw_crimson_guard_active: "i:item_ot_tw_crimson_guard",
    modifier_ot_tw_devastator_mres_bonus: "i:item_devastator",
    modifier_ot_tw_mom_as_steal: "i:item_ot_tw_berserker_mom",
    modifier_ot_tw_mom_as_debuff: "i:item_ot_tw_berserker_mom",
    modifier_ot_tw_reality_hourglass_escrow: "i:item_ot_tw_reality_hourglass",
    modifier_ot_tw_reality_hourglass_settle: "i:item_ot_tw_reality_hourglass",
    modifier_ot_tw_hand_of_midas_surge: "i:item_ot_tw_hand_of_midas",
    modifier_ot_keystone_giant_tread: "i:item_ot_boss_giant_tread",
    modifier_ot_keystone_giant_tread_slow: "i:item_ot_boss_giant_tread",
    modifier_ot_keystone_armor_verdict_shred: "i:item_ot_boss_armor_verdict",
    modifier_ot_relic_stat_speed: "k:score",
    modifier_ot_relic_stat_move: "k:score",
    modifier_ot_relic_stat_attack: "k:score",
    modifier_ot_relic_stat_strike: "k:score",
    modifier_ot_riptide_shell_slow: "i:item_ot_boss_riptide_shell",
    modifier_ot_blood_debt_debuff: "k:stored",
    modifier_ot_gravity_sheared: "k:armor_break",
    modifier_ot_mutator_o24_spellcrit: "k:stored",
    modifier_ot_mutator_o17_blood_seal: "k:stored",
    modifier_ot_mutator_o20_tachyonic: "k:stored",
    modifier_ot_mutator_o28_rime: "k:slow",
    modifier_ot_oh_spirit_bear: "a:lone_druid_spirit_bear",
    modifier_ot_oh_spirit_link: "a:lone_druid_spirit_link",
};

// A Spirit Bear's internal squad modifier is a correction for native hero
// growth. Show the final inherited targets instead of those signed deltas.
const bearFields: readonly [keyof SpiritBearAmounts, StatKey, string?][] = [
    ["str", "str"], ["agi", "agi"], ["int", "int"], ["hp", "health"], ["mana", "mana"],
    ["hpRegen", "hp_regen", "/s"], ["manaRegen", "mana_regen", "/s"], ["attack", "damage"],
    ["range", "attack_range"], ["speed", "attack_speed"], ["movement", "movespeed"],
    ["armor", "armor"], ["mr", "magic_resist", "%"], ["block", "barrier"],
    ["dr", "barrier", "%"], ["evasion", "evasion", "%"], ["status", "status_resist", "%"],
    ["damage", "damage", "%"], ["spell", "spell_amp", "%"],
    ["attackLs", "hp_regen", "%"], ["spellLs", "hp_regen", "%"],
    ["cdr", "cooldown", "%"], ["area", "aoe"], ["castRange", "cast_range"],
    ["buff", "buff_duration", "%"], ["debuff", "debuff_duration", "%"],
];

const RES_FLUSH_INTERVAL_SEC = 0.5;
const view = {
    phase: "", round: 0, index: -1, pending: UnitStateSoA.watchedEffectIndex ?? -1, unitName: "", unit: undefined as CDOTA_BaseNPC | undefined,
    armor: undefined as number | undefined, mr: undefined as number | undefined,
    entries: new Map<CDOTA_Buff, Entry>(), dirty: false, resDirty: false, rowsDirty: true, forceReformat: false,
    collectGen: 0, lastResFlushTime: -10, publishedCount: 0, last: undefined as OtSelectedEffects | undefined,
};
const wireScratch: OtSelectedEffects = {
    entindex: -1, unit: "", phase: "", round: 0, rows: {},
};

// A hidden modifier can expire without a visible portrait buff being removed.
bindAmountRelease((modifier) => {
    if (view.entries.delete(modifier)) {
        view.rowsDirty = true;
        view.dirty = true;
    }
});

export function requestEffects(index: number): void {
    view.pending = index > 0 && index < 16384 && index === math.floor(index) ? index : -1;
}

export function forgetEffects(index: number): void {
    if (view.pending === index || (view.pending === 0 && view.index === index)) requestEffects(-1);
}

export function dirtyEffect(mod: CDOTA_Modifier_Lua): void {
    if (!view.unit || view.pending !== 0) return;
    const entry = view.entries.get(mod);
    if (entry) {
        entry.dirty = true;
        view.rowsDirty = true;
        view.dirty = true;
    } else if (!mod.IsNull() && mod.GetParent() === view.unit) {
        // A newly attached amount may arrive before the portrait-list event.
        const name = mod.GetName();
        if (name === "modifier_ot_squad_stats" && hasUnitFlag2(view.index, UnitFlag2.SPIRIT_BEAR)) return;
        const lines = fields[name];
        if (lines) {
            view.entries.set(mod, {
                name, serial: tostring(mod.GetSerialNumber()), mod, lines, dirty: true, text: "",
                seenGen: view.collectGen, isShield: shields[name] !== undefined,
            });
            view.rowsDirty = true;
            view.dirty = true;
        }
    }
}

export function invalidateSelectedUnit(unitOrIdx?: CDOTA_BaseNPC | number): void {
    if (view.index <= 0) return;
    if (unitOrIdx !== undefined) {
        const idx = typeof unitOrIdx === "number" ? unitOrIdx : (unitOrIdx.IsNull() ? -1 : (unitOrIdx.entindex() as number));
        if (idx !== view.index) return;
    }
    view.pending = view.index;
    view.forceReformat = true;
    view.rowsDirty = true;
    view.dirty = true;
}

export function notifySelectedUnitResourceChanged(entIdx: number): void {
    if (view.index > 0 && view.index === entIdx) view.resDirty = true;
}

(globalThis as unknown as { __otNotifySelectedRes?: (entIdx: number) => void }).__otNotifySelectedRes =
    notifySelectedUnitResourceChanged;

function squadStatsChanged(entry: Entry): boolean {
    const snap = entry.squadSnap;
    if (!snap) return true;
    const mod = entry.mod as Effect;
    const lines = entry.lines;
    for (let i = 0; i < lines.length; i++) {
        const raw = mod[lines[i][1]];
        if ((typeof raw === "number" ? raw : 0) !== snap[i]) return true;
    }
    return false;
}

function clearSelectionView(): void {
    view.entries.clear();
    view.index = -1;
    view.unit = undefined;
    view.unitName = "";
    view.armor = undefined;
    view.mr = undefined;
    view.forceReformat = false;
    UnitStateSoA.watchedEffectIndex = undefined;
    view.rowsDirty = true;
    view.dirty = true;
}

function collect(index: number): void {
    view.pending = 0;
    if (index <= 0) {
        if (view.index !== -1 || view.unit !== undefined) clearSelectionView();
        else view.dirty = true;
        return;
    }
    const entity = EntIndexToHScript(index as EntityIndex);
    if (!entity || entity.IsNull() || typeof entity.IsBaseNPC !== "function" || !entity.IsBaseNPC()) {
        clearSelectionView();
        return;
    }
    const unit = entity as CDOTA_BaseNPC;
    if (!unit.IsAlive()) {
        clearSelectionView();
        return;
    }
    // Defense belongs to this selection / modifier change. Never resample
    // it on ordinary shield, damage or poise updates.
    const nextArmor = unit.GetPhysicalArmorValue(false);
    const nextMr = (unit as unknown as {
        Script_GetMagicalArmorValue(inflictor: object): number;
    }).Script_GetMagicalArmorValue(undefined as unknown as object) * 100;
    const isBear = hasUnitFlag2(index, UnitFlag2.SPIRIT_BEAR);
    let hasSkadiSlow: boolean | undefined;

    if (index === view.index && unit === view.unit) {
        if (nextArmor !== view.armor || nextMr !== view.mr) {
            view.armor = nextArmor;
            view.mr = nextMr;
            view.dirty = true;
        }
        const gen = ++view.collectGen;
        const forceAll = view.forceReformat;
        view.forceReformat = false;
        for (const mod of unit.FindAllModifiers()) {
            if (!mod || mod.IsNull()) continue;
            const existing = view.entries.get(mod);
            if (existing !== undefined) {
                if (existing.name === "modifier_ot_tw_skadi_spell_frost") {
                    if (hasSkadiSlow === undefined) hasSkadiSlow = unit.HasModifier("modifier_item_skadi_slow");
                    if (hasSkadiSlow) continue;
                }
                existing.seenGen = gen;
                if (forceAll) {
                    existing.dirty = true;
                } else if (existing.name === "modifier_ot_squad_stats") {
                    if (squadStatsChanged(existing)) existing.dirty = true;
                } else if (existing.name === "modifier_ot_oh_spirit_bear") {
                    const stats = (mod as CDOTA_Buff & { inherited?: SpiritBearAmounts }).inherited;
                    if (stats !== existing.bearStats || readField(mod, "OnTooltip") !== existing.bearPct) {
                        existing.dirty = true;
                    }
                } else if (!existing.isShield) {
                    existing.dirty = true;
                }
                if (existing.dirty) {
                    view.rowsDirty = true;
                    view.dirty = true;
                }
                continue;
            }
            const name = mod.GetName();
            if (name === "modifier_ot_squad_stats" && isBear) continue;
            const lines = fields[name];
            if (!lines) continue;
            if (name === "modifier_ot_tw_skadi_spell_frost") {
                if (hasSkadiSlow === undefined) hasSkadiSlow = unit.HasModifier("modifier_item_skadi_slow");
                if (hasSkadiSlow) continue;
            }
            view.entries.set(mod, {
                name, serial: tostring(mod.GetSerialNumber()), mod, lines, dirty: true, text: "",
                seenGen: gen, isShield: shields[name] !== undefined,
            });
            view.rowsDirty = true;
            view.dirty = true;
        }
        let stale: CDOTA_Buff[] | undefined;
        for (const [mod, entry] of view.entries) {
            if (entry.seenGen !== gen) {
                if (stale === undefined) stale = [];
                stale.push(mod);
            }
        }
        if (stale !== undefined) {
            for (let i = 0; i < stale.length; i++) view.entries.delete(stale[i]);
            view.rowsDirty = true;
            view.dirty = true;
        }
        return;
    }

    view.entries.clear();
    view.unit = unit;
    view.index = index;
    view.unitName = unit.GetUnitName();
    view.armor = nextArmor;
    view.mr = nextMr;
    view.forceReformat = false;
    view.rowsDirty = true;
    view.dirty = true;
    UnitStateSoA.watchedEffectIndex = index;
    const gen = ++view.collectGen;
    for (const mod of unit.FindAllModifiers()) {
        if (!mod || mod.IsNull()) continue;
        const name = mod.GetName();
        if (name === "modifier_ot_squad_stats" && isBear) continue;
        const lines = fields[name];
        if (!lines) continue;
        if (name === "modifier_ot_tw_skadi_spell_frost") {
            if (hasSkadiSlow === undefined) hasSkadiSlow = unit.HasModifier("modifier_item_skadi_slow");
            if (hasSkadiSlow) continue;
        }
        view.entries.set(mod, {
            name, serial: tostring(mod.GetSerialNumber()), mod, lines, dirty: true, text: "",
            seenGen: gen, isShield: shields[name] !== undefined,
        });
    }
}

function readField(mod: CDOTA_Buff, key: DisplayField): number {
    const member = (mod as Effect)[key];
    const value = typeof member === "function" ? member.call(mod) : member;
    return typeof value === "number" ? value : 0;
}

function resolveModSource(entry: Entry): string {
    const fixed = sourceOverride[entry.name];
    if (fixed !== undefined) return fixed;
    const ab = entry.mod.GetAbility();
    if (ab && !ab.IsNull()) {
        const abName = ab.GetAbilityName();
        if (abName !== "") {
            return (string.sub(abName, 1, 5) === "item_" ? "i:" : "a:") + abName;
        }
    }
    return shields[entry.name] ?? sourceFallback[entry.name] ?? (entry.isShield ? "k:barrier" : "k:debuff_duration");
}

function fmtChipNum(modName: string, key: DisplayField, v: number, dec: number): string {
    return modName === "modifier_ot_tw_investor_blessing" && key === "OnTooltip"
        ? goldText(v)
        : fmtServerDisp(v, dec);
}

function formatChipValue(
    modName: string,
    key: DisplayField,
    scaled: number,
    sign: SignMode,
    suffix: string,
    max: number,
): string {
    const dec = key === "batAdjust" ? 2 : 1;
    const absVal = math.abs(scaled);
    if (max > 0) {
        return fmtChipNum(modName, key, scaled, dec) + suffix + "/" + fmtServerDisp(max, 1);
    }
    const magStr = fmtChipNum(modName, key, absVal, dec);
    if (magStr === "" || magStr === "0" || magStr === "-0") return "";
    if (sign === "-") {
        return "-" + magStr + suffix;
    }
    if (sign === "b") {
        return "~-" + magStr + suffix;
    }
    if (sign === "+") {
        return (scaled >= 0 ? "+" : "-") + magStr + suffix;
    }
    if (sign === "s") {
        return (scaled > 0 ? "+" : scaled < 0 ? "-" : "") + magStr + suffix;
    }
    if (sign === "x") {
        return "×" + magStr + suffix;
    }
    return (scaled < 0 ? "-" : "") + magStr + suffix;
}

function formatEffect(entry: Entry): string {
    if (entry.mod.IsNull()) return "";
    const isSquadStats = entry.name === "modifier_ot_squad_stats";
    const isSpiritBear = entry.name === "modifier_ot_oh_spirit_bear";
    const isHoverOnlyWall = isSquadStats || isSpiritBear || entry.name === "modifier_ot_astral_projection";
    const squadSnap = isSquadStats ? (entry.squadSnap ??= []) : undefined;
    let chips = "";
    for (let i = 0; i < entry.lines.length; i++) {
        const [rawIcon, key, signOpt, suffixOpt, maxKey] = entry.lines[i];
        let value = readField(entry.mod, key);
        if (squadSnap !== undefined) squadSnap[i] = value;
        if (math.abs(value) < 1e-9) value = 0;
        const max = maxKey ? readField(entry.mod, maxKey) : 0;
        if (value === 0 && max === 0) continue;
        const scaled = key === "attrItemPotencyFrac" ? value * 100 : value;
        const sign: SignMode = signOpt ?? "";
        const suffix = suffixOpt ?? "";
        let icon: StatKey = rawIcon;
        if (sign === "s" && scaled < 0) {
            if (icon === "armor") icon = "armor_break";
            else if (icon === "movespeed") icon = "slow";
        }
        const valStr = formatChipValue(entry.name, key, scaled, sign, suffix, max);
        if (valStr === "") continue;
        chips += "|" + icon + ":" + valStr;
    }
    if (isSpiritBear) {
        const stats = (entry.mod as CDOTA_Buff & { inherited?: SpiritBearAmounts }).inherited;
        const pct = readField(entry.mod, "OnTooltip");
        entry.bearStats = stats;
        entry.bearPct = pct;
        if (stats) {
            for (let i = 0; i < bearFields.length; i++) {
                const [bKey, bIcon, bSuf] = bearFields[i];
                const bVal = stats[bKey];
                if (math.abs(bVal) < 1e-9) continue;
                const bStr = fmtServerDisp(bVal, 1);
                if (bStr === "" || bStr === "0" || bStr === "-0") continue;
                chips += "|" + bIcon + ":" + bStr + (bSuf ?? "");
            }
        }
    }
    if (chips === "") return "";
    const prefix = isHoverOnlyWall ? "?" : "";
    return prefix + resolveModSource(entry) + chips;
}

/** One selected body, inspected on portrait change only. Combat writes wake
 * the existing flush. No stat polling, native HUD traversal or per-hit strings. */
export function flushSelectedEffects(phase: string, round: number): void {
    if (phase !== view.phase || round !== view.round) {
        view.phase = phase;
        view.round = round;
        if (view.pending === 0) view.pending = -1;
    }
    if (view.index > 0 && UnitStateSoA.watchedEffectIndex !== view.index && view.pending === 0) view.pending = -1;
    if (view.pending !== 0) collect(view.pending);
    if (UnitStateSoA.watchedCreditDirty) {
        UnitStateSoA.watchedCreditDirty = false;
        view.rowsDirty = true;
        view.dirty = true;
    }
    const now = GameRules.GetGameTime();
    const resDue = view.resDirty && (now - view.lastResFlushTime >= RES_FLUSH_INTERVAL_SEC || view.lastResFlushTime > now);
    if (!view.dirty && !resDue) return;
    view.dirty = false;
    if (view.resDirty) {
        view.resDirty = false;
        view.lastResFlushTime = now;
    }
    const previous = view.last;
    let rows: Record<string, string>;
    let changed = false;
    let count = view.publishedCount;
    if (view.rowsDirty || !previous) {
        view.rowsDirty = false;
        rows = {};
        count = 0;
        if (view.index > 0) {
            const pendings = pendingTransfers(view.index, (v) => fmtServerDisp(v, 1));
            for (let i = 0; i < pendings.length; i++) {
                const pk = "p" + i;
                const pv = pendings[i];
                rows[pk] = pv;
                if (previous?.rows[pk] !== pv) changed = true;
                count++;
            }
        }
        for (const [mod, entry] of view.entries) {
            if (mod.IsNull()) continue;
            if (entry.dirty) {
                entry.text = formatEffect(entry);
                entry.dirty = false;
            }
            if (entry.text !== "") {
                rows[entry.serial] = entry.text;
                if (previous?.rows[entry.serial] !== entry.text) changed = true;
                count++;
            }
        }
        if (!changed && previous && view.publishedCount === count) {
            rows = previous.rows;
        }
    } else {
        rows = previous.rows;
    }
    const u = view.unit;
    const alive = u !== undefined && !u.IsNull() && u.IsAlive();
    const hp = alive ? u.GetHealth() : undefined;
    const maxHp = alive ? u.GetMaxHealth() : undefined;
    const mana = alive ? u.GetMana() : undefined;
    const maxMana = alive ? u.GetMaxMana() : undefined;
    const hpRegen = alive ? u.GetHealthRegen() : undefined;
    const manaRegen = alive ? u.GetManaRegen() : undefined;
    const isHero = alive && u.IsHero();
    const hero = isHero ? (u as CDOTA_BaseNPC_Hero) : undefined;
    const str = hero ? hero.GetStrength() : undefined;
    const agi = hero ? hero.GetAgility() : undefined;
    const intVal = hero ? hero.GetIntellect(false) : undefined;
    if (!changed && previous && view.publishedCount === count && previous.entindex === view.index &&
        previous.phase === phase && previous.round === round && previous.unit === view.unitName &&
        previous.armor === view.armor && previous.mr_pct === view.mr &&
        previous.hp === hp && previous.max_hp === maxHp &&
        previous.mana === mana && previous.max_mana === maxMana &&
        previous.hp_regen === hpRegen && previous.mana_regen === manaRegen &&
        previous.str === str && previous.agi === agi && previous.int === intVal) return;
    view.publishedCount = count;
    view.lastResFlushTime = now;
    view.last = {
        entindex: view.index, unit: view.unitName, phase, round, rows,
        armor: view.armor, mr_pct: view.mr,
        hp, max_hp: maxHp, mana, max_mana: maxMana,
        hp_regen: hpRegen, mana_regen: manaRegen,
        str, agi, int: intVal,
    };
    // Pack only scalar stats in place and attach cached icon-token rows untouched (never `~#`).
    wireScratch.entindex = view.index;
    wireScratch.unit = view.unitName;
    wireScratch.phase = phase;
    wireScratch.round = round;
    wireScratch.rows = undefined as unknown as Record<string, string>;
    wireScratch.armor = view.armor;
    wireScratch.mr_pct = view.mr;
    wireScratch.hp = hp;
    wireScratch.max_hp = maxHp;
    wireScratch.mana = mana;
    wireScratch.max_mana = maxMana;
    wireScratch.hp_regen = hpRegen;
    wireScratch.mana_regen = manaRegen;
    wireScratch.str = str;
    wireScratch.agi = agi;
    wireScratch.int = intVal;
    packNumbersInPlace(wireScratch);
    wireScratch.rows = rows;
    publishTableRaw("ot_state", "selected_effects", wireScratch);
}
