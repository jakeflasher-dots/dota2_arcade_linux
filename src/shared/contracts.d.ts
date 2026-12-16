/** Shared TypeScript contracts across Server VScript (TypeScriptToLua LuaJIT) and Client Panorama UI (Panorama JS). */

/** Owner of a flat BAT grant in `UnitStateSoA.batAdjustSources` (Body Forge HUD breakdown). */
type OtBatSourceKey = "forge" | "butterfly" | "fury_body" | "other";
type OmgSlotCategory = "INNATE" | "BASIC" | "ULTIMATE";
type OmgSlotOriginWire = "BIRTH" | "EMPTY" | "EXTRA";
type OtOmgSlotLevelMode = "SP" | "AUTO_BASIC" | "AUTO_ULT" | "AUTO_PASSIVE" | "AUTO_INNATE" | "FIXED";
type OmgSlotId =
    | "INNATE_0"
    | "INNATE_1"
    | "INNATE_2"
    | "BASIC_0"
    | "BASIC_1"
    | "BASIC_2"
    | "BASIC_3"
    | "ULT_0"
    | "ULT_1";

type OtPhase = "PREP" | "COMBAT" | "ABILITY_REWARD" | "VICTORY" | "DEFEAT";
type OtArenaFightKind = "CREEP" | "HERO" | "BOSS" | "MIRAGE";
type OtCombatSubphase = "" | OtArenaFightKind;

/** Encounter room tag retained for optional disabled-by-default Amon Director & encounter helpers. */
type OtRoomTag = "NORMAL" | "ELITE" | "ACT_BOSS" | "MIRAGE";

/** Frozen at deployment. Values are fractions for use with shared potency policies. */
interface OtBossBodyGear {
    items: string[];
    direct: number;
    attr: number;
}

interface OtBossLoadout {
    leader: string;
    twin: string;
    stage: number;
    relics: string[];
}

/** Commander pre-game RPG base-stat & per-level growth allocation (points spent per stat + optional primary attr override). */
interface OtRpgAllocWire {
    primary_attr?: number;
    str?: number;
    agi?: number;
    int?: number;
    atk?: number;
    armor?: number;
    ms?: number;
    bat?: number;
    hp?: number;
    hp_regen?: number;
    mp_regen?: number;
    str_g?: number;
    agi_g?: number;
    int_g?: number;
}

interface OtStateNetTable {
    rev?: number;
    round: number;
    phase: OtPhase | (string & {});
    /** Match `ot_omg.loot` on both round and revision. */
    ability_reward_rev?: number;
    combat_subphase?: OtCombatSubphase | (string & {});
    /** 1 when player has disabled ally `CM*` Commander auto-combat AI to manually control their Commander in Combat. */
    manual_cm_ai?: 0 | 1;
    phase_timer_sec?: number;
    /** Unified wallet in whole vanilla gold. */
    gold: number;
    mirage_potency?: { entindex: number; direct: number; attr: number };
    /** Banked + earned Skill Bazaar Score. */
    timewarp_score: number;
    /** Zero remaining respawns is playable until the next unsaved death. */
    aegis_charges?: number;
    aegis_game_over?: 0 | 1;
    commander_hero: string;
    commander_entindex?: number;
    commander_level: number;
    commander_hp_pct?: number;
    commander_hp?: number;
    commander_max_hp?: number;
    commander_mana?: number;
    commander_max_mana?: number;
    commander_mana_pct?: number;
    commander_unspent_sp?: number;
    /** Main Commander's true Combat Cooldown Reduction % (`0..85`). */
    cmd_cdr_pct?: number;
    /** Active enemy Commander UID (`CM002..138`, `""` when inactive). */
    enemy_cm_uid?: string;
    boss_uid?: string;
    /** Comma-separated active curated encounter modifier IDs (e.g. `"GLACIAL_DRIFT,BLOOD_LEDGER"`). */
    active_edicts_csv?: string;
    /** Pre-game selected or previewed Commander hero (`npc_dota_hero_*`). */
    selected_commander_hero?: string;
    /** Disambiguates multi-kit Commanders sharing a base `hero_npc` (e.g. Kez `CM022` / `CM137`). */
    selected_commander_uid?: string;
    commander_locked?: 0 | 1;
    /** Pre-game Commander RPG base-stat & per-level growth allocation. */
    selected_rpg_alloc?: OtRpgAllocWire;
    arena_origin_x?: number;
    arena_origin_y?: number;
}

/** Compact combat tick shard written to `ot_state.combat_tick` without full state re-serialization. */
interface OtCombatTickPayload {
    rev: number;
    phase_timer_sec: number;
    commander_hp_pct: number;
    commander_hp?: number;
    commander_max_hp?: number;
    commander_mana?: number;
    commander_max_mana?: number;
    commander_mana_pct: number;
}

/** Passive 3-slot Boss Relic state written to `ot_relics.commander`. */
interface OtRelicsPayload {
    rev: number;
    /** Owned `BossRelic.relicUid` strings (e.g. `"BR001"`). */
    owned: string[];
    /** 3 active passive slots (`""` when empty). */
    slots: [string, string, string];
}

interface OtTimewarpMutOfferPayload {
    cell_index: number;
    sold: 0 | 1;
    offer_kind: "mutation";
    target_slot_id: OmgSlotId;
    target_hotkey: string;
    ability_name: string;
    variant_id: string;
    skill_tier: 1 | 2 | 3 | 4;
    mutator_id: string;
    shelf_role: "install" | "replace" | "synergy" | "featured" | "mirage";
    purchased?: 1;
    name: string;
    badge_zh: string;
    icon_uri: string;
    score_cost: number;
    desc: string;
}

interface OtTimewarpNetTable {
    rev?: number;
    /** Changes with purchasable offers, their targets or prices, independent of score ticks. */
    offer_rev: number;
    active: 0 | 1;
    round: number;
    score_balance: number;
    /** Score-only Commander mutations for the equipped loadout ("0".."8"). */
    mut_free_refreshes?: number;
    mut_refreshes_left: number;
    mut_refresh_cost?: number;
    mut_grid?: Record<string, OtTimewarpMutOfferPayload>;
    /** 1 when the most recent mutation can be reverted for a 100% Score refund. */
    can_undo_mut?: 0 | 1;
    undo_mut_label?: string;
}

interface OtCombatStatRowPayload {
    key: string;
    label: string;
    hero_name: string;
    icon_name: string;
    is_hero: 0 | 1;
    dealt_phys: number;
    dealt_mag: number;
    dealt_pure: number;
    dealt_total: number;
    taken_total: number;
    /** Full totals, including sources outside the top-14 breakdown. */
    taken_phys?: number;
    taken_mag?: number;
    taken_pure?: number;
    taken_reflect: number;
    healed_total?: number;
    heal_cut_blocked?: number;
    /** Comma-separated top 14 dealt sources: "name:phys:mag:pure:hits:kind" (`kind`: "a"=ability/attack/summon, "i"=item, "k"=synthetic). */
    sources_csv?: string;
    /** Comma-separated top 14 taken sources: "name:phys:mag:pure:hits:kind". */
    taken_csv?: string;
    /** Comma-separated top 14 heal sources: "name:phys:mag:pure:hits:kind". */
    heal_csv?: string;
}

interface OtCombatStatsNetTable {
    rev?: number;
    round: number;
    active: 0 | 1;
    elapsed_sec?: number;
    rows: Record<string, OtCombatStatRowPayload>;
}

/** Canonical 9-Slot Commander OMG Loadout Slot (`INNATE_0..2`, `BASIC_0..3`, `ULT_0..1`). */
interface OtOmgSlotPayload {
    slot_id: OmgSlotId;
    category: OmgSlotCategory;
    /** Display badge: "先天" | "被动 1" | "被动 2" | "Q" | "W" | "E" | "D" | "R 终极" | "F 终极" */
    hotkey: string;
    unlocked: 0 | 1;
    ability_name: string;
    label?: string;
    /** Verified s2r://panorama/images/..._png.vtex URI. */
    icon_uri?: string;
    /** Tier shown on the loadout dock. */
    current_tier: number;
    current_level: number;
    max_level: number;
    is_birth: 0 | 1;
    is_signature: 0 | 1;
    is_passive: 0 | 1;
    desc?: string;
    /** Birth skill and equipped transformation. */
    slot_origin: OmgSlotOriginWire;
    birth_ability: string;
    base_ability: string;
    variant_id: string;
    is_mutated: 0 | 1;
    mutator_id?: string;
    /** Slot progression mode: SP-trained (`Q/W/E/R`), hero-level auto-leveled (`D`/`F`/`被动 1`/`被动 2`), scaling innate, or fixed rank-1 innate. */
    level_mode?: OtOmgSlotLevelMode;
    /** Next Commander level that auto-levels this slot (`0` when SP-trained, fixed, or already at max auto-level rank). */
    next_auto_level?: number;
}

interface OtAbilityLootCard {
    ability_name: string;
    label: string;
    icon_uri: string;
    role: string;
    tier: number;
    category: "BASIC" | "ULTIMATE";
    passive: 0 | 1;
    targets: Partial<Record<OmgSlotId, 1>>;
    /** Subset of `targets` that are currently empty extra slots (`D`, `F`, `被动 1`, `被动 2`). */
    empty_targets?: Partial<Record<OmgSlotId, 1>>;
    gold: number;
    featured: 0 | 1;
}

interface OtAbilityLootNetTable {
    /** Earliest matching skill dock snapshot for this hand. */
    loadout_rev?: number;
    rev: number;
    round: number;
    pending: 0 | 1;
    next_phase: "NEXT_ROUND" | "VICTORY";
    loading_index?: number;
    loading_slot?: OmgSlotId;
    tier_odds_csv: string;
    featured_min_tier: number;
    free_rerolls: number;
    free_cap: number;
    skip_gain: number;
    paid_left: number;
    reroll_gold: number;
    cards: Record<string, OtAbilityLootCard>;
}

/** Ready M02 spells by runtime name and ability entity. Empty after the last bank is spent. */
interface OtSavantBank {
    owner: number;
    ready: Record<string, number>;
}

interface OtOmgNetTable {
    rev: number;
    commander_hero: string;
    /** Keyed by OmgSlotId: "INNATE_0".."INNATE_2", "BASIC_0".."BASIC_3", "ULT_0".."ULT_1". */
    slots: Record<string, OtOmgSlotPayload>;
}

/** Compact `@both` NetTable read by `modifier_ot_omg_spell_upgrade` on Server & Client VMs. */
interface OtOmgUpgradesNetTable {
    rev: number;
    sig_ability_name: string;
    /** Equipped boss relic combat flags and the live 奥术刻印 rune count. */
    ks_flags_mask?: number;
    rubick_runes?: number;
    /** Live `@both` Hero Ability Overhaul mode & value overrides CSV (`M:<id>:<0|1>|V:<id>:<key>:<val>`). */
    overhaul_csv?: string;
}

type OtBodyForgeRarity = "common" | "rare" | "epic" | "legendary";

type OtBodyForgeStatId =
    | "str"
    | "agi"
    | "int"
    | "all_stats"
    | "atk"
    | "atk_speed"
    | "hp"
    | "mp"
    | "hp_regen"
    | "mana_regen"
    | "armor"
    | "evasion"
    | "move_speed"
    | "buff_duration"
    | "debuff_duration"
    | "gold"
    | "xp";

type OtBodyForgeLegendaryId =
    | "free_reforge"
    | "attack_range"
    | "cast_range"
    | "aoe_effect"
    | "bat_reduction"
    | "movespeed_max";

type OtBodyForgeKeystoneId =
    | "fury_body"
    | "aegis_body"
    | "triad_immunity"
    | "rubick_legacy"
    | "mana_ward"
    | "giant_tread"
    | "interlaced"
    | "armor_verdict"
    | "arcane_strike"
    | "featherward";

interface OtBodyForgeOptionPayload {
    option_index: 0 | 1 | 2 | 3 | 4;
    rarity: OtBodyForgeRarity;
    stat_a: OtBodyForgeStatId;
    val_a: number;
    offer_role?: string;
    specialized?: 1;
    leg_id?: OtBodyForgeLegendaryId;
    /** Actual grant after any remaining category headroom. */
    leg_val?: number;
}

interface OtBodyForgeNetTable {
    cmd_entindex?: number;
    preference: number;
    reserved_focus: number;
    mastery_mask: number;
    mastery_pending: 0 | 1;
    retained_option: number;
    streak_common: number;
    distinct_stats: number;
    rev: number;
    draft_rev?: number;
    free_tokens: number;
    reroll_gold_cost?: number;
    score_token_cost?: number;
    score_balance?: number;
    score_token_buys_left?: number;
    score_token_buys_max?: number;
    total_forges: number;
    furnace_tier: 1 | 2 | 3 | 4 | 5 | 6;
    furnace_heat: number;
    next_heat_req: number;
    odds_csv: string;
    options_open: 0 | 1;
    eff_buff_dur_pct?: number;
    raw_buff_dur_pct?: number;
    eff_debuff_dur_pct?: number;
    raw_debuff_dur_pct?: number;
    owned_keystones_csv: string;
    legacy_relic_values?: Record<string, number>;
    rubick_runes: number;
    fixed_xp_per_forge?: number;
    cmd_level?: number;
    cmd_cur_xp?: number;
    cmd_level_start_xp?: number;
    cmd_next_level_xp?: number;
    free_reforges_proc?: number;
    cmd_primary_attr?: number;
    cmd_total_str?: number;
    cmd_total_agi?: number;
    cmd_total_int?: number;
    /** Eligible permanent bonuses used by both conversion curves. */
    cmd_scaling_str?: number;
    cmd_scaling_agi?: number;
    cmd_scaling_int?: number;
    cmd_bonus_str?: number;
    cmd_bonus_agi?: number;
    cmd_bonus_int?: number;
    cmd_bonus_hp?: number;
    cmd_bonus_mp?: number;
    cmd_bonus_atk?: number;
    cmd_bonus_as?: number;
    /** Armor excluding the base contribution, followed by full current armor. */
    cmd_bonus_armor?: number;
    cmd_total_armor?: number;
    cmd_mr_pct?: number;
    cmd_dr_pct?: number;
    cmd_status_res_pct?: number;
    cmd_evasion_pct?: number;
    cmd_attack_lifesteal_pct?: number;
    cmd_spell_lifesteal_pct?: number;
    cmd_bonus_ms?: number;
    cmd_hp_regen?: number;
    cmd_mana_regen?: number;
    cmd_atk_range_bonus?: number;
    cmd_cast_range_bonus?: number;
    /** Forge-only BAT reduction (seconds, positive = shorter). */
    cmd_bat_adjust?: number;
    /** All committed flat BAT grants (Forge + Butterfly + 怒火战躯), seconds, positive = shorter BAT. */
    cmd_bat_total_adjust?: number;
    /** Item/relic part of `cmd_bat_total_adjust` that Muted suppresses. */
    cmd_bat_mutable_adjust?: number;
    /** Per-source committed BAT grants in seconds, keyed by `OtBatSourceKey`. */
    cmd_bat_sources?: Partial<Record<OtBatSourceKey, number>>;
    /** Hero base attack time without modifiers, then after the committed flat adjustment (engine floor 0.25 s). */
    cmd_bat_base?: number;
    cmd_bat_effective?: number;
    /** Seconds per attack (BAT and attack speed, excluding temporary attack speed) at publish time. */
    cmd_attack_interval?: number;
    cmd_ms_cap_bonus?: number;
    cmd_total_spell_amp_pct?: number;
    cmd_total_cdr_pct?: number;
    cmd_total_aoe?: number;
    /** Full committed fractions for special-value previews. */
    attr_spell_amp_frac?: number;
    attr_item_potency_frac?: number;
    forged_item_potency_frac?: number;
    equip_item_potency_frac?: number;
    attr_spell_amp_pct?: number;
    attr_item_potency_pct?: number;
    forged_item_potency_pct?: number;
    equip_item_potency_pct?: number;
    total_item_potency_pct?: number;
    options: Record<string, OtBodyForgeOptionPayload>;
    /** Effective Commander totals with display units, keyed by stat or legendary effect ID. */
    ledger: Record<string, string>;
    /** Equipped boss relics that use OtBodyForgeKeystoneId. */
    keystones: Record<string, 0 | 1>;
}

/** At most one portrait body has a live modifier readout. */
interface OtSelectedEffects {
    entindex: number;
    unit: string;
    phase: string;
    round: number;
    /** Modifier serial (or `p0..` pending debit) to ASCII icon wire `"[?]<srcType>:<srcId>|<statKey>:<val>[|...]"`. */
    rows: Record<string, string>;
    armor?: number;
    mr_pct?: number;
    hp?: number;
    max_hp?: number;
    mana?: number;
    max_mana?: number;
    hp_regen?: number;
    mana_regen?: number;
    str?: number;
    agi?: number;
    int?: number;
}

declare interface CustomNetTableDeclarations {
    ot_state: {
        status: OtStateNetTable;
        combat_tick: OtCombatTickPayload;
        selected_effects: OtSelectedEffects;
    };
    ot_timewarp: {
        current: OtTimewarpNetTable;
    };
    ot_combat_stats: {
        live: OtCombatStatsNetTable;
    };
    ot_omg: {
        current: OtOmgNetTable;
        loot: OtAbilityLootNetTable;
        savant: OtSavantBank;
    };
    ot_omg_upgrades: {
        commander: OtOmgUpgradesNetTable;
    };
    ot_body_forge: {
        commander: OtBodyForgeNetTable;
    };
    ot_relics: {
        commander: OtRelicsPayload;
    };
}

/** Directional Client -> Server custom game event contracts (`Record<string, never>` on empty payloads). */
interface OtClientToServerEvents {
    ot_watch_effects: { entindex: number };
    ot_start_arena_fight: { kind: OtArenaFightKind };
    ot_toggle_manual_cm: { manual?: 0 | 1 };
    ot_cmd_equip_boss_relic: { relic_uid: string; slot_index: 0 | 1 | 2 };
    ot_ability_loot: { rev: number; action: "pick" | "skip" | "reroll"; index?: number; slot_id?: OmgSlotId };
    ot_omg_set_signature: { slot_id: string };
    ot_omg_reorder_slots: { slot_a: string; slot_b: string };
    ot_buy_tw_mut: { cell_index: number; rev: number };
    ot_revert_tw_mut: { rev: number };
    ot_refresh_tw_muts: { rev: number };
    /** Body Forge (`锻体 [N]`) C->S Events */
    ot_body_forge_open: Record<string, never>;
    ot_body_forge_style: { action: "preference" | "mastery" | "retain"; index: number; rev: number };
    ot_body_forge_roll_free: Record<string, never>;
    ot_body_forge_reroll_options: { expected_rev?: number };
    ot_body_forge_buy_token_score: Record<string, never>;
    ot_body_forge_choose: { option_index: number; rev?: number };
    ot_body_forge_bulk: { expected_rev?: number };
    /** Hero Selection Commander Picker (`preview | lock | repick | set_rpg_alloc`). */
    ot_pick_commander: {
        hero_npc: string;
        commander_uid?: string;
        action: "preview" | "lock" | "repick" | "set_rpg_alloc";
        rpg_alloc?: OtRpgAllocWire;
    };
}

/** Directional Server -> Client custom game event contracts. */
interface OtServerToClientEvents {}

declare interface ServerToClientEvents extends OtServerToClientEvents {}

/**
 * Preserves strict empty-object checking (`{}` valid, `{ extra: 1 }` rejected) on Panorama C->S calls
 * while keeping `{ PlayerID: PlayerID }` intersection valid inside `@moddota/dota-lua-types` `RegisterListener`.
 */
type OtWireCompatEvent<T> = string extends keyof T ? { readonly __otEmpty?: never } : T;

type OtClientToServerWireEvents = {
    [K in keyof OtClientToServerEvents]: OtWireCompatEvent<OtClientToServerEvents[K]>;
};

declare interface CustomGameEventDeclarations extends OtClientToServerWireEvents, OtServerToClientEvents {}

/** Shared Panorama `GameUI.CustomUIConfig()` cross-HUD bridge contract (`hud_commander_select`, `hud_tavern`, `hud_omg_forge`). */
interface OtCustomUIConfig {
    otSetOmgForgeOpen?: (open: boolean) => void;
    otOpenOmgWarRoomTab?: (tab?: "forge") => void;
    otOnOmgForgeStateChanged?: (open: boolean) => void;
    otSetBodyForgeOpen?: (open: boolean) => void;
    otIsCommanderPickerOpen?: () => boolean;
    otOnCommanderPickerStateChanged?: (open: boolean) => void;
    [key: string]: unknown;
}

declare interface CustomUIConfig extends OtCustomUIConfig {}
