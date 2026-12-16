import {
    clearArray,
    isCombatActive,
    isHeroReincarnating,
    isUnitInWraithDelay,
    setCombatActiveRaw,
    stripWraithDelayModifiers,
} from "../core/combat_runtime_host";
import { setServerAiOrdersAllowed } from "../core/inventory_lock";
import * as Catalog from "../data/catalog";
import type { EdictId, EdictSpec } from "../data/catalog";
import * as UnitAi from "../units/ai/unit_tactical_ai";
import { setHitDamageFunnelCombatActive } from "../units/combat_event_hub";
import type * as CmdLifeType from "./commander_lifecycle";
import type * as CombatFlowType from "./combat_round_flow";
import type * as NetDoorsType from "./nettable_and_doors";
import type * as ShopCourtType from "./tavern_shop_and_court";

export { clearArray, isCombatActive, isHeroReincarnating, isUnitInWraithDelay, stripWraithDelayModifiers };

export interface GameDomainRegistry {
    CmdLife: typeof CmdLifeType;
    CombatFlow: typeof CombatFlowType;
    NetDoors: typeof NetDoorsType;
    ShopCourt: typeof ShopCourtType;
}

export const GD: GameDomainRegistry = ((globalThis as { __otGameDomains?: GameDomainRegistry }).__otGameDomains ??=
    {} as GameDomainRegistry);

export const PLAYER_ID: PlayerID = 0;

export const FX = {
    FORGE_LEVEL: "particles/econ/events/ti10/hero_levelup_ti10.vpcf",
    FORGE_RAYS: "particles/econ/events/ti10/hero_levelup_ti10_godray.vpcf",
    TELEPORT_DEPART: "particles/items_fx/blink_dagger_start.vpcf",
    PORTAL_EMERGE_BURST: "particles/creatures/aghanim/aghanim_portal_emit.vpcf",
    BOSS_STOMP: "particles/creatures/aghanim/aghanim_stomp.vpcf",
    BOSS_DARKRIFT: "particles/units/heroes/heroes_underlord/abbysal_underlord_darkrift_ambient.vpcf",
} as const;

export const STATS_PUSH_INTERVAL = 0.50;

export const COMBAT_END_STRIP_MODIFIERS: readonly string[] = [
    "modifier_slark_essence_shift",
    "modifier_slark_essence_shift_buff",
    "modifier_slark_essence_shift_debuff",
    "modifier_legion_commander_duel",
    "modifier_legion_commander_duel_damage_boost",
    "mod_ot_u_creature_duel",
    "modifier_pudge_flesh_heap",
    "modifier_silencer_int_steal",
    "modifier_silencer_brain_drain",
    "modifier_lion_finger_of_death_kill_counter",
    "modifier_necrolyte_reapers_scythe_respawn_time",
    "modifier_muerta_pierce_the_veil_buff",
    "modifier_axe_culling_blade_boost",
    "modifier_undying_decay_buff",
    "modifier_nevermore_necromastery",
    "modifier_alchemist_greevil_greed",
    "modifier_doom_bringer_devour",
    "modifier_razor_eye_of_the_storm_armor",
    "modifier_razor_static_link_buff",
    "mod_ot_u_static_link_debuff",
    "modifier_ursa_fury_swipes_damage_increase",
    "modifier_monkey_king_jingu_mastery",
    "modifier_monkey_king_jingu_mastery_buff",
    "modifier_lina_fiery_soul",
    "modifier_bristleback_warpath",
    "modifier_bristleback_warpath_active",
    "modifier_troll_warlord_fervor",
    "modifier_abaddon_borrowed_time",
    "modifier_sven_gods_strength",
    "modifier_dragon_knight_dragon_form",
    "modifier_terrorblade_metamorphosis",
    "modifier_terrorblade_metamorphosis_transform",
    "modifier_terrorblade_metamorphosis_transform_aura",
    "modifier_lycan_shapeshift",
    "modifier_lycan_shapeshift_transform",
    "modifier_lone_druid_true_form",
    "modifier_lone_druid_true_form_transform",
    "modifier_undying_flesh_golem",
    "modifier_night_stalker_darkness",
    "modifier_alchemist_chemical_rage",
    "modifier_alchemist_chemical_rage_transform",
    "modifier_life_stealer_rage",
    "modifier_black_king_bar_immune",
    "modifier_skeleton_king_reincarnation_scepter_active",
    "modifier_ot_helm_wraith",
    "mod_ot_u_wraith_soul_form",
    "modifier_phoenix_supernova_hiding",
    "modifier_wisp_spirits",
    "modifier_wisp_relocate_return",
    "modifier_teleporting",
    "modifier_muerta_the_calling",
    "modifier_slark_shadow_dance",
    "modifier_slark_depth_shroud",
    "modifier_pangolier_gyroshell",
    "modifier_elder_titan_ancestral_spirit_buff",
    "modifier_elder_titan_echo_stomp_magic_immune",
    "modifier_ot_universal_shield_crash_barrier",
    "modifier_ot_universal_resonant_pulse_barrier",
    "modifier_kez_shodo_sai_parry",
    "modifier_marci_unleash",
    "modifier_abyssal_underlord_atrophy_aura_dmg_buff_counter",
    "modifier_abyssal_underlord_atrophy_aura_dmg_buff",
    "modifier_skeleton_king_bone_guard",
    "modifier_skeleton_king_mortal_strike",
];

// Dirty-Bit NetTable Bitmask Flags matching the 7 surviving NetTables (`contracts.d.ts`):
export const NET_STATE = 1;
export const NET_RELICS = 2;
export const NET_TIMEWARP = 8;
export const NET_STATS = 16;
export const NET_OMG = 32;
export const NET_OMG_UPGRADES = 64;
export const NET_ABILITY_LOOT = 128;
export const NET_COMBAT_TICK = 256;
export const NET_BODY_FORGE = 8192;
export const NET_ALL =
    NET_STATE |
    NET_RELICS |
    NET_TIMEWARP |
    NET_OMG |
    NET_OMG_UPGRADES |
    NET_ABILITY_LOOT |
    NET_BODY_FORGE;

export function edictSpec(id: EdictId): EdictSpec | undefined {
    return Catalog.EDICT_SPECS[id];
}

export function setCombatActiveFlag(active: boolean): void {
    setCombatActiveRaw(active);
    setServerAiOrdersAllowed(active);
    setHitDamageFunnelCombatActive(active);
    UnitAi.resetUnitTacticalAiState();
}
