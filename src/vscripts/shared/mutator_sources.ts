/** Source contracts used by the offer pools and their runtime handlers. Only
 * effects that can be reapplied without a motion controller, thinker, linked
 * unit, stolen ability or custom setup payload are eligible for transfer. */
const TRANSFER: Readonly<Record<string, string | undefined>> = {
    lion_voodoo: "modifier_lion_voodoo",
    dazzle_poison_touch: "modifier_dazzle_poison_touch",
    slardar_amplify_damage: "modifier_ot_oh_slardar_haze",
    slardar_sprint: "modifier_ot_oh_slardar_shred",
    slardar_slithereen_crush: "modifier_ot_oh_slardar_soaked",
    venomancer_venomous_gale: "modifier_venomancer_venomous_gale",
    viper_viper_strike: "modifier_viper_viper_strike_slow",
    phoenix_fire_spirits: "modifier_ot_oh_phoenix_sunfire_burn",
    broodmother_spawn_spiderlings: "modifier_ot_oh_brood_spider_poison",
    muerta_the_calling: "modifier_muerta_the_calling_silence",
    hoodwink_scurry: "modifier_ot_oh_hoodwink_mine_shred",
    undying_decay: "modifier_ot_oh_undying_mire_shred",
    nevermore_frenzy: "modifier_ot_oh_sf_soul_blight",
    vengefulspirit_nether_swap: "modifier_ot_oh_venge_rift_armor",
};

const COUNTERS: Readonly<Record<string, string | undefined>> = {
    ursa_fury_swipes: "modifier_ursa_fury_swipes_damage_increase",
    monkey_king_jingu_mastery: "modifier_monkey_king_quadruple_tap_counter",
    nevermore_shadowraze1: "modifier_ot_oh_sf_shadowraze_debuff",
    ot_nevermore_shadowraze: "modifier_ot_oh_sf_shadowraze_debuff",
    shadow_demon_shadow_poison: "modifier_shadow_demon_shadow_poison",
    ot_shadow_demon_shadow_poison: "modifier_ot_oh_sd_auto_poison",
};

/** Source identifiers, not a generic inference from a DoT-looking KV key.
 * M29 consumes only a live modifier from this list, or its owner's M17 seal. */
const ADVANCE: Readonly<Record<string, string | undefined>> = {
    phoenix_fire_spirits: "modifier_ot_oh_phoenix_sunfire_burn",
    broodmother_spawn_spiderlings: "modifier_ot_oh_brood_spider_poison",
    ember_spirit_fire_remnant: "modifier_ot_oh_ember_remnant_burn",
    item_ot_tw_spirit_vessel: "modifier_ot_tw_spirit_vessel_damage",
    item_ot_tw_starforge: "modifier_ot_tw_starforge_burn",
};

function baseName(abilityName: string): string {
    return abilityName.startsWith("ot_") ? abilityName.slice(3) : abilityName;
}

export function transferableDebuff(abilityName: string): string | undefined {
    return TRANSFER[baseName(abilityName)];
}

export function canTransferDebuff(abilityName: string): boolean {
    return transferableDebuff(abilityName) !== undefined;
}

export function transferableCounter(abilityName: string): string | undefined {
    return COUNTERS[abilityName] ?? COUNTERS[baseName(abilityName)];
}

export function canTransferMarks(abilityName: string): boolean {
    return transferableCounter(abilityName) !== undefined;
}

export function advanceableDebuff(abilityName: string): string | undefined {
    return ADVANCE[baseName(abilityName)];
}

export function canAdvanceDamage(abilityName: string): boolean {
    return advanceableDebuff(abilityName) !== undefined;
}
