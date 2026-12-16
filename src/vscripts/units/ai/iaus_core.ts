/**
 * Spatial-Hash & Geometric IAUS Core (`iaus_core.ts`).
 *
 *   - `512`-unit per-team SoA `TeamSpatialCache` with `128u`-cell 2D spatial hash and `16384`-slot dense edict arrays.
 *   - `IsServer()`-guarded array pre-allocation (`0` Client Modifier VM heap/table cost).
 *   - Packed `const S` module state shared by combat and reset paths.
 *   - Dynamic arena bounds (`setUnitAiArenaBounds`, `clampUnitArenaX`, `clampUnitArenaY`) for flat small-grid CHC fights.
 */

import * as Round from "./round_slots";
import { readAbilityDamage } from "../../core/ability_amounts";
import { isEquipmentMuted, type EnemyPulse } from "../../items/ot_timewarped_common";
import { ACTIVE_ITEM_SLOTS } from "../../shared/equipment_slots";
import { getSafeBehaviorBits } from "../../shared/ability_behavior";
import {
    ENEMY_ROLE_ASSASSIN,
    UnitFlag,
    UnitFlag2,
    UnitStateSoA,
    hasUnitFlag,
    hasUnitFlag2,
    isHeroTargetEligible,
    isUnitOrderLocked as isUnitOrderLockedFast,
} from "../../core/unit_state_soa";
import { BALANCE } from "../../data/balance_generated";
import { AI_TACTICAL_TUNING_GEN, type DodgeHazardSpec } from "../../data/ai_cast_specs_generated";
import * as Nav from "./small_grid_nav";
import { syncCommanderSlot15TpOverride } from "./small_grid_nav";

export type FilterTrackingProjectileEvent = TrackingProjectileFilterEvent;

const perf = IsServer()
    ? (() => {
          const dynReq = require as unknown as (this: void, m: string) => unknown;
          return dynReq("core.perf_trace") as typeof import("../../core/perf_trace");
      })()
    : undefined;

const mathFloor = math.floor;
const mathMin = math.min;
const mathMax = math.max;
const mathSqrt = math.sqrt;
const mathAbs = math.abs;

const enum K {
    MAX_TEAM_CACHE = 512,
    MAX_TRAIT_SLOTS = 16382,
    MAX_LOCAL_ENEMIES = 24,
    AI_SCAN_RADIUS = 9500,
    AI_SCAN_RADIUS_SQ = 9500 * 9500,
    ALLY_CLUSTER_RADIUS = 520,
    ALLY_CLUSTER_RADIUS_SQ = 520 * 520,
    ATTACK_EDGE_BUFFER = 0,
    SPATIAL_HASH_OFFSET = 16384,
    SPATIAL_HASH_DIM = 256,
    SPATIAL_HASH_BUCKETS = 256 * 256,
    CLUSTER_GRID_DIM = 16,
    CLUSTER_GRID_BUCKETS = 16 * 16,
    NOK_SLOTS = 64,
    HAZARD_SLOTS = 32,
    ARENA_ZONE_SLOTS = 16,
    SPECIAL_ENT_SLOTS = 32,
    WAKE_ANCHOR_SLOTS = 16,
}

export const MAX_ENTITY_TRAIT_SLOTS = 16382;
export const TURRET_PLANT_AS = 500.0;

export const enum TargetDefenseFlag {
    MAGIC_IMMUNE = 1 << 0,
    LOTUS = 1 << 1,
    LINKENS = 1 << 2,
    BORROWED_TIME = 1 << 3,
    WINTERS_CURSE = 1 << 4,
    CHEAT_DEATH_1HP = 1 << 5,
    AEON_DISK = 1 << 6,
    BLADE_MAIL = 1 << 7,
    SPIKED_CARAPACE = 1 << 8,
    COUNTERSPELL = 1 << 9,
    ETHEREAL_GHOST = 1 << 10,
    ILLUSION = 1 << 11,
    WRAITH_GHOST = 1 << 12,
    SUPERNOVA_EGG = 1 << 13,
    PRIORITY_WARD = 1 << 14,
    MANA_SHIELD = 1 << 15,
    SOLAR_BARRIER = 1 << 16,
    MIRROR_SHIELD = 1 << 17,
}

export function readUnitDisplayAttackSpeed(u: CDOTA_BaseNPC): number {
    if (typeof u.GetDisplayAttackSpeed === "function") {
        const disp = u.GetDisplayAttackSpeed();
        if (disp > 0) return disp;
    }
    const asFrac = typeof u.GetAttackSpeed === "function" ? u.GetAttackSpeed(false) : 1.0;
    return asFrac > 0 ? asFrac * 100.0 : 100.0;
}

export function isUnitHighAsTurret(u: CDOTA_BaseNPC, _uKey: number, dispAs: number): boolean {
    return dispAs >= TURRET_PLANT_AS && !u.IsDisarmed();
}

export function hasHighValueWeakDispellableDebuff(u: CDOTA_BaseNPC): boolean {
    if (u === undefined || u.IsNull() || !u.IsAlive()) return false;
    return (
        u.HasModifier("modifier_ot_tw_shotgun_eblade_ethereal") ||
        u.HasModifier("modifier_item_ethereal_blade_ethereal") ||
        u.HasModifier("modifier_decrepify") ||
        u.HasModifier("modifier_pugna_decrepify") ||
        u.HasModifier("modifier_oracle_fates_edict") ||
        u.HasModifier("modifier_invoker_deafening_blast_disarm") ||
        u.HasModifier("modifier_spirit_vessel_damage") ||
        u.HasModifier("modifier_ot_tw_spirit_vessel_damage") ||
        u.HasModifier("modifier_ot_tw_solar_crest_enemy") ||
        u.HasModifier("modifier_ot_tw_starforge_burn")
    );
}

export function toSpatialGridCell(coord: number): number {
    const cell = mathFloor((coord + K.SPATIAL_HASH_OFFSET) * (1.0 / 128.0));
    if (cell < 0) return 0;
    if (cell >= K.SPATIAL_HASH_DIM) return K.SPATIAL_HASH_DIM - 1;
    return cell;
}

interface DresserScaleSoAPartial {
    readonly dressedBaseScale?: Record<number, number | undefined>;
    readonly currentTargetScale?: Record<number, number | undefined>;
}

type FriendlyTargetRole = "SAVE" | "HEAL" | "PURGE_SHIELD" | "COMBAT_BUFF" | "MANA_RESTORE";

export interface TeamSpatialCache {
    minCol: number;
    maxCol: number;
    minRow: number;
    maxRow: number;
    maxHull: number;
    count: number;
    nonOtherCount: number;
    hasAnyPowerCog: boolean;
    hasTransientInvulnPresence: boolean;
    markedCount: number;
    readonly markedCacheIdx: number[];
    specialCount: number;
    readonly specialCacheIdx: number[];
    lowestHpPct: number;
    lowestCacheIdx: number;
    lowestHeroHpPct: number;
    lowestHeroCacheIdx: number;
    hasHeroEligible: boolean;
    dispelNeedIdx: number;
    bestFrontlineIdx: number;
    readonly ent: (CDOTA_BaseNPC | undefined)[];
    readonly entIdx: number[];
    readonly isOther: boolean[];
    readonly x: number[];
    readonly y: number[];
    readonly z: number[];
    readonly hp: number[];
    readonly maxHp: number[];
    readonly hpPct: number[];
    readonly mana: number[];
    readonly maxMana: number[];
    readonly hull: number[];
    readonly padHull: number[];
    readonly bodyVisR: number[];
    readonly atkRange: number[];
    readonly tier: number[];
    readonly idealMs: number[];
    readonly actualSpeed: number[];
    readonly armor: number[];
    readonly mr: number[];
    readonly isRanged: boolean[];
    readonly isCommander: boolean[];
    readonly isHeroTargetEligible: boolean[];
    readonly isPriorityCaster: boolean[];
    readonly seenByOpponent: number[];
    readonly isStunned: boolean[];
    readonly isHexed: boolean[];
    readonly isSilenced: boolean[];
    readonly isRooted: boolean[];
    readonly isSlowed: boolean[];
    readonly isChanneling: boolean[];
    readonly isCasting: boolean[];
    readonly isMarked: boolean[];
    readonly isMoving: boolean[];
    readonly isAtkImmune: boolean[];
    readonly isAttacking: boolean[];
    readonly atkTgtEnt: number[];
    readonly velX: number[];
    readonly velY: number[];
    readonly disableRem: number[];
    readonly shieldStacks: number[];
    readonly allyCluster: number[];
    readonly avgAtkDmg: number[];
    readonly displayAs: number[];
    readonly estIncomingDmg: number[];
    readonly focusDps15s: number[];
    readonly lockAttackerCnt: number[];
    readonly atkTiming: number[];
    readonly defenseFlags: number[];
    readonly defenseStamp: number[];
    /** `0` = unchecked, `1` = false, `2` = true for `hasHighValueWeakDispellableDebuff` this tick. */
    readonly weakDispelState: number[];
    /** Dense `0..16383` edict-to-cache-slot lookup (`-1` when absent). */
    readonly idxByEnt: number[];
    readonly gridHead: number[];
    readonly gridNext: number[];
    readonly gridCol: number[];
    readonly gridRow: number[];
    readonly gridBucket: number[];
}

export interface CircleAoEResult {
    found: boolean;
    x: number;
    y: number;
    z: number;
    hits: number;
    unstunnedHits: number;
    score: number;
}

export interface LineAoEResult {
    found: boolean;
    aimX: number;
    aimY: number;
    aimZ: number;
    hits: number;
    outerHits: number;
    unstunnedHits: number;
    score: number;
    primaryCacheIdx: number;
}

/**
 * Packed module state struct (`1` LuaJIT upvalue across all IAUS functions).
 * Hot functions hoist local array aliases at entry for `0` inner-loop field-lookup cost.
 */
// Shared, build-normalized flat thresholds. Distances and ratios stay in native units.
export const TACTICAL = BALANCE.director.tactical;
export const COMBAT_DIVISOR = BALANCE.combat.numericScale.combatDivisor;
const S = {
    baseMr: BALANCE.combat.numericRules.baseMagicResistancePct * 0.01,
    drMultiplierFloor: mathMax(0.01, 1.0 - 0.01 * BALANCE.combat.damageReduction.combinedCapPct),
    chaseHysteresisSec: AI_TACTICAL_TUNING_GEN.chaseHysteresisSec,
    aiSpecsResolved: false,
    dodgeHazardSpecs: undefined as Readonly<Record<string, DodgeHazardSpec>> | undefined,
    disableByAbName: undefined as Readonly<Record<string, true>> | undefined,

    activeArenaOriginX: 0.0,
    activeArenaOriginY: 0.0,
    activeArenaClampHalfX: 5184.0,
    activeArenaClampHalfY: 3392.0,
    unitAiTickSeq: 0,
    lastTickNow: 0.0,
    goodCacheWarmTick: -1,
    badCacheWarmTick: -1,
    hazPrunedTickSeq: -1,
    incomingDmgSeededTickSeq: -1,
    summonSampleSeq: 0,
    teamSummonSampleSeq: [0, 0] as [number, number],
    nokGlobalStamp: 0,
    activeHazCountByTeam: [0, 0] as [number, number],
    totalAiOrdersIssued: 0,
    unitCacheOverflowCount: 0,

    // Pre-allocated `16383`-slot (`0..16382` -> Lua `1..16383`, exact `asize = 16384` `2^14` array part) dense entity arrays:
    cachedStaticHull: [] as number[],
    cachedStaticPadHull: [] as number[],
    cachedStaticBodyVisR: [] as number[],
    cachedStaticAtkRange: [] as number[],
    cachedStaticTier: [] as number[],
    cachedStaticIsRanged: [] as number[],
    cachedStaticIsCommander: [] as number[],
    cachedStaticBaseMs: [] as number[],
    cachedStaticSpecialKind: [] as number[], // 0=normal, 1=PRIORITY_WARD, 2=SUPERNOVA_EGG, 3=COG_CONSTRUCT
    cachedStaticManaShield: [] as number[],
    cachedStaticIllusion: [] as number[],
    cachedStaticHero: [] as number[],
    cachedStaticHeroEligible: [] as number[],
    cachedStaticHasInv: [] as number[],
    lastControllableWindWaker: false,
    cachedStaticIsOther: [] as number[],
    cachedStaticCanMove: [] as number[],
    nokAccStamp: [] as number[],
    nokAccDmg: [] as number[],
    nokAccMinImpactAt: [] as number[],
    nokAccFlags: [] as number[], // bit0=hasLive, bit1=hasDisjointWorthy, bit2=hasReflectable
    unitDefFlags: [] as number[],
    unitDefStamp: [] as number[],
    unitHasLiveNokAtkTick: [] as number[],
    cachedAbRefByEnt: [] as (CDOTABaseAbility | undefined)[],
    cachedAbNameByEnt: [] as (string | undefined)[],
    cachedUnitArmor: [] as number[],
    cachedUnitMr: [] as number[],
    cachedUnitAvgDmg: [] as number[],
    cachedUnitShield: [] as number[],
    cachedUnitCleaveAndMkb: [] as number[], // bit0=cleave, bit1=mkb, bit2=magicAtk
    cachedUnitArchetype: [] as number[], // 1=JUGG, 2=ARTILLERY, 3=SKIRM, 4=EXEC, 5=MAGE, 6=OVERLORD
    cachedHasBreakablePassive: [] as number[],
    cachedArchKitRev: [] as number[],
    cachedArchAbRev: [] as number[],
    cachedArchKitRef: [] as (CDOTA_BaseNPC | undefined)[],
    cachedArchMobReady: [] as number[],
    cachedArchHasSummonKit: [] as number[],
    cachedArchNukeCount: [] as number[],
    cachedArchSpellPowerProxy: [] as number[],
    cachedArchSpellAmpPct: [] as number[],
    unitAbilityRev: undefined as Record<number, number> | undefined,
    ownerLiveSummonCount: [] as number[],
    ownerSummonCountTick: [] as number[],
    unitForcedPikeTarget: [] as number[],
    unitForcedPikeUntil: [] as number[],
    cachedSecondaryTick: [] as number[],
    postBanishWakeAt: [] as number[],
    // 16-slot post-banish wake-anchor ring (`0 B/tick` GC):
    wakeAnchorCursor: 0,
    wakeAnchorActiveCount: 0,
    wakeAnchorEnt: [] as number[],
    wakeAnchorTeam: [] as number[],
    wakeAnchorX: [] as number[],
    wakeAnchorY: [] as number[],
    wakeAnchorZ: [] as number[],
    wakeAnchorAt: [] as number[],
    wakeAnchorArmAt: [] as number[],
    wakeAnchorRef: [] as (CDOTA_BaseNPC | undefined)[],
    outWakeAnchor: { status: 0 as 0 | 1 | 2, x: 0, y: 0, z: 0 },
    unitPrevX: [] as number[],
    unitPrevY: [] as number[],
    unitPrevSampleTime: [] as number[],
    unitEmaVx: [] as number[],
    unitEmaVy: [] as number[],
    unitMoveTicks: [] as number[],
    unitChaseTarget: [] as number[],
    unitNextMoveTime: [] as number[],
    unitLastGoalX: [] as number[],
    unitLastGoalY: [] as number[],
    unitStickyTarget: [] as number[],
    unitStickyUntil: [] as number[],

    // 64-slot NOK tracking projectile ring (`0 B/tick` GC):
    nokCursor: 0,
    nokSeqGen: 0,
    nokSeq: [] as number[],
    nokTargetEnt: [] as number[],
    nokSourceEnt: [] as number[],
    nokSpawnAt: [] as number[],
    nokImpactAt: [] as number[],
    nokDmg: [] as number[],
    nokIsSpell: [] as number[],
    nokDodgeable: [] as number[],
    nokReflectable: [] as number[],
    nokIsStunOrHeavy: [] as number[],

    // 32-slot Hazard SoA (`0=INACTIVE`, `1=WINDUP`, `2=ACTIVE_POST_CAST`; `kind`: `0=RAY, 1=CIRCLE, 2=CONE, 3=UNIT_WINDUP, 4=SAFE_EYE_DONUT`):
    hazCursor: 0,
    hazSeqGen: 0,
    hazSeq: [] as number[],
    hazState: [] as number[],
    hazKind: [] as number[],
    hazTeam: [] as DotaTeam[],
    hazCasterEnt: [] as number[],
    hazTargetEnt: [] as number[],
    hazCasterRef: [] as (CDOTA_BaseNPC | undefined)[],
    hazAbRef: [] as (CDOTABaseAbility | undefined)[],
    hazStartX: [] as number[],
    hazStartY: [] as number[],
    hazEndX: [] as number[],
    hazEndY: [] as number[],
    hazDirX: [] as number[],
    hazDirY: [] as number[],
    hazRadius: [] as number[],
    hazRange: [] as number[],
    hazSpeed: [] as number[],
    hazSpawnAt: [] as number[],
    hazCastCompleteAt: [] as number[],
    hazImpactAt: [] as number[],
    hazEstDmg: [] as number[],
    hazIsStunOrLethal: [] as number[],
    hazPiercesBkb: [] as number[],

    // 16-slot Arena Zone Denial & Magnetic Field ledger (`1=CHRONO, 2=BLACK_HOLE, 3=MK_RING, 4=MAGNETIC_FIELD, 5=SILENCE_CLOUD`):
    zoneCursor: 0,
    zoneKind: [] as number[],
    zoneTeam: [] as DotaTeam[],
    zoneCasterEnt: [] as number[],
    zoneCasterRef: [] as (CDOTA_BaseNPC | undefined)[],
    zoneX: [] as number[],
    zoneY: [] as number[],
    zoneRadius: [] as number[],
    zoneExpiresAt: [] as number[],

    // 16-slot event-discovered Supernova Egg & Priority Ward handles (ensures inclusion in `populateTeamCache` with `0` per-tick C++ scan):
    specialCursor: 0,
    specialEnts: [] as (CDOTA_BaseNPC | undefined)[],

    // Per-team (`0=GOODGUYS`, `1=BADGUYS`) power-spike, Supernova Egg & objective telemetry state:
    teamEnemySpikeActive: [0, 0] as [number, number],
    teamPunishUntil: [0, 0] as [number, number],
    teamEggAllIn: [false, false] as [boolean, boolean],
    teamEggActive: [false, false] as [boolean, boolean],
    teamEggX: [0, 0] as [number, number],
    teamEggY: [0, 0] as [number, number],
    teamMedianMaxHp: [TACTICAL.defaultTeamHp, TACTICAL.defaultTeamHp] as [number, number],
    teamMedianEhp: [TACTICAL.defaultTeamEhp, TACTICAL.defaultTeamEhp] as [number, number],
    archStickySec: [2.0, 2.2, 1.4, 1.2, 2.8, 1.5, 2.0] as readonly number[],
    summonEscX: 0.0,
    summonEscY: 0.0,
    breakablePassiveSet: {
        bristleback_bristleback: 1,
        spectre_dispersion: 1,
        phantom_assassin_blur: 1,
        ot_phantom_assassin_blur: 1,
        phantom_assassin_coup_de_grace: 1,
        huskar_berserkers_blood: 1,
        tidehunter_kraken_shell: 1,
        abaddon_borrowed_time: 1,
        enchantress_untouchable: 1,
        troll_warlord_fervor: 1,
        ursa_fury_swipes: 1,
        monkey_king_jingu_mastery: 1,
        mars_bulwark: 1,
        ot_mars_bulwark: 1,
        faceless_void_time_lock: 1,
        faceless_void_backtrack: 1,
        phantom_lancer_juxtapose: 1,
        ot_phantom_lancer_juxtapose: 1,
        axe_counter_helix: 1,
        viper_corrosive_skin: 1,
        viper_corrosive_skin_innate: 1,
        lina_fiery_soul: 1,
        templar_assassin_psi_blades: 1,
        antimage_counterspell: 1,
        centaur_return: 1,
        medusa_mana_shield: 1,
        tiny_craggy_exterior: 1,
        slardar_bash: 1,
        spirit_breaker_greater_bash: 1,
        sniper_headshot: 1,
        skeleton_king_mortal_strike: 1,
        necrolyte_heartstopper_aura: 1,
        shredder_reactive_armor: 1,
        kunkka_tidebringer: 1,
        razor_storm_surge: 1,
        elder_titan_natural_order: 1,
        chaos_knight_chaos_strike: 1,
        juggernaut_blade_dance: 1,
        lycan_feral_impulse: 1,
        night_stalker_hunter_in_the_night: 1,
        sven_great_cleave: 1,
        drow_ranger_marksmanship: 1,
        luna_moon_glaive: 1,
        muerta_gunslinger: 1,
        primal_beast_uproar: 1,
        dawnbreaker_luminosity: 1,
        pangolier_lucky_shot: 1,
        broodmother_incapacitating_bite: 1,
        weaver_geminate_attack: 1,
        ot_ringmaster_dark_carnival_souvenirs: 1,
        ot_oracle_prognosticate: 1,
        ot_innate_thaumaturgy_weave: 1,
        ot_innate_murmurwood_echo: 1,
        ot_innate_soul_eater_rite: 1,
        ot_innate_overheat_detonation: 1,
        ot_innate_battle_crescendo: 1,
        ot_innate_iron_retaliation: 1,
        ot_innate_spellblade_surge: 1,
        ot_innate_ricochet_barrage: 1,
        ot_innate_pack_resonance: 1,
        ot_innate_execution_mark: 1,
        ot_innate_vanguard_disruption: 1,
        ot_innate_solar_pulse: 1,
    } as Record<string, 1 | undefined>,
    mobilityAbilitySet: {
        antimage_blink: 1,
        queenofpain_blink: 1,
        faceless_void_time_walk: 1,
        morphling_waveform: 1,
        storm_spirit_ball_lightning: 1,
        ot_storm_spirit_ball_lightning: 1,
        ember_spirit_activate_fire_remnant: 1,
        ot_ember_spirit_fire_remnant: 1,
        void_spirit_astral_step: 1,
        slark_pounce: 1,
        pangolier_swashbuckle: 1,
        puck_illusory_orb: 1,
        ot_puck_illusory_orb: 1,
        puck_phase_shift: 1,
        ot_puck_phase_shift: 1,
        weaver_shukuchi: 1,
        windrunner_windrun: 1,
        ot_dark_seer_surge: 1,
        sandking_burrowstrike: 1,
        mirana_leap: 1,
        riki_blink_strike: 1,
        phantom_assassin_phantom_strike: 1,
        ot_phantom_lancer_phantom_edge: 1,
        ot_spectre_shadow_step: 1,
        ot_life_stealer_infest: 1,
        ot_furion_teleportation: 1,
        ot_tusk_snowball: 1,
        kez_grappling_claw: 1,
        kez_falcon_rush: 1,
        magnataur_skewer: 1,
        phoenix_icarus_dive: 1,
        earth_spirit_rolling_boulder: 1,
        spirit_breaker_charge_of_darkness: 1,
        ot_spirit_breaker_charge_of_darkness: 1,
        monkey_king_tree_dance: 1,
        ot_monkey_king_tree_dance: 1,
        shredder_timber_chain: 1,
        ot_shredder_timber_chain: 1,
        rattletrap_hookshot: 1,
        marci_grapple: 1,
        ot_marci_grapple: 1,
        marci_companion_run: 1,
        primal_beast_onslaught: 1,
        dawnbreaker_celestial_hammer: 1,
        spectre_spectral_dagger: 1,
        clinkz_skeleton_walk: 1,
        ot_clinkz_wind_walk: 1,
        bounty_hunter_wind_walk: 1,
        ot_bounty_hunter_wind_walk: 1,
        nyx_assassin_vendetta: 1,
        ot_nyx_assassin_vendetta: 1,
        templar_assassin_meld: 1,
    } as Record<string, 1 | undefined>,
    mobilityItemSet: {
        item_blink: 1,
        item_overwhelming_blink: 1,
        item_swift_blink: 1,
        item_arcane_blink: 1,
        item_ot_tw_overwhelming_blink: 1,
        item_ot_tw_swift_blink: 1,
        item_ot_tw_arcane_blink: 1,
        item_force_staff: 1,
        item_hurricane_pike: 1,
        item_ot_tw_hurricane_pike: 1,
        item_phase_boots: 1,
        item_ot_tw_phase_boots: 1,
        item_flicker: 1,
        item_force_boots: 1,
    } as Record<string, 1 | undefined>,
    summonKitAbilitySet: {
        lycan_summon_wolves: 1,
        broodmother_spawn_spiderlings: 1,
        ot_broodmother_spawn_spiderlings: 1,
        furion_force_of_nature: 1,
        beastmaster_call_of_the_wild_boar: 1,
        beastmaster_call_of_the_wild_hawk: 1,
        warlock_rain_of_chaos: 1,
        ot_centaur_stampede: 1,
        ot_hoodwink_scurry: 1,
        ot_arc_warden_magnetic_field: 1,
        skeleton_king_vampiric_spirit: 1,
        skeleton_king_bone_guard: 1,
        enigma_demonic_conversion: 1,
        ot_enigma_forge_spirit: 1,
        visage_summon_familiars: 1,
        brewmaster_primal_split: 1,
        ot_brewmaster_primal_split: 1,
        chen_holy_persuasion: 1,
        enchantress_enchant: 1,
        ot_enchantress_enchant: 1,
        undying_tombstone: 1,
        venomancer_plague_ward: 1,
        shadow_shaman_mass_serpent_ward: 1,
        ot_arc_warden_tempest_double: 1,
        ot_morphling_replicate: 1,
        ot_meepo_divided_we_stand: 1,
        ot_dazzle_nothl_projection: 1,
        ot_bex_howling_mass: 1,
        ot_spectre_haunt: 1,
        ot_monkey_king_wukongs_command: 1,
        ot_phantom_lancer_juxtapose: 1,
        ot_abyssal_underlord_dark_portal: 1,
        clinkz_burning_army: 1,
        ot_clinkz_wind_walk: 1,
        naga_siren_mirror_image: 1,
        terrorblade_conjure_image: 1,
        chaos_knight_phantasm: 1,
        phantom_lancer_doppelwalk: 1,
        item_helm_of_the_dominator: 1,
        item_helm_of_the_overlord: 1,
        item_ot_tw_helm_of_the_overlord: 1,
        item_book_of_the_dead: 1,
        item_demonicon: 1,
    } as Record<string, 1 | undefined>,

    // Ally-cluster coarse grid scratch:
    clusterCellHead: [] as number[],
    clusterCellNext: [] as number[],
    clusterCellCol: [] as number[],
    clusterCellRow: [] as number[],

    // Local enemy candidate & AoE solver scratch:
    localSeenStamp: [] as number[],
    localStampSeq: 1,
    circleResultSingleton: {
        found: false,
        x: 0,
        y: 0,
        z: 128,
        hits: 0,
        unstunnedHits: 0,
        score: 0,
    } as CircleAoEResult,
    lineResultSingleton: {
        found: false,
        aimX: 0,
        aimY: 0,
        aimZ: 128,
        hits: 0,
        outerHits: 0,
        unstunnedHits: 0,
        score: 0,
        primaryCacheIdx: -1,
    } as LineAoEResult,
    scratchLeadX: [] as number[],
    scratchLeadY: [] as number[],
    candHitEntIndices: [] as number[],
    aoeOtherWeight: 0.15,
    aoePiercesBkb: false,
    objFutilityDelta: 0,
    objSpecialBias: 0,
    bestCircleScore: -1,
    bestCircleHits: 0,
    bestCircleUnstunned: 0,
    bestCircleX: 0,
    bestCircleY: 0,
    bestCircleZ: 128,

    // Order scratch:
    orderScratch: {
        UnitIndex: 0 as EntityIndex,
        OrderType: UnitOrder.NONE,
        Queue: false,
    } as ExecuteOrderOptions,
    orderPosVec: (IsServer() ? Vector(0, 0, 128) : undefined) as unknown as Vector,

    // Chase candidate scoring scratch:
    unitSeenChaseStamp: [] as number[],
    chaseScanStampSeq: 1,
    chaseNearestIdx: -1,
    chaseNearestNavScore: 1e15,
    chaseInRangeIdx: -1,
    chaseInRangeScore: 1e15,
    chaseFocusIdx: -1,
    chaseFocusDistSq: 1e15,
};

export const unitNextMoveTime: number[] = S.unitNextMoveTime;
export const ZERO_VEC: Vector = (IsServer() ? Vector(0, 0, 0) : undefined) as unknown as Vector;

export function getScratchOrderVec(x: number, y: number, z: number): Vector {
    let v = S.orderPosVec;
    if (v === undefined) {
        v = Vector(x, y, z);
        S.orderPosVec = v;
        return v;
    }
    v.x = x;
    v.y = y;
    v.z = z;
    return v;
}

export let outFriendlyTargetScore = 0;
export const localCacheIdx: number[] = [];
export const localDistSq: number[] = [];
export let localEnemyCount = 0;
export const outAoEHitEntIndices: number[] = [];
export let outAoEHitCount = 0;

export function setUnitAiArenaBounds(
    originX: number,
    originY: number,
    clampHalfX = 5184,
    clampHalfY = 3392,
): void {
    S.activeArenaOriginX = originX;
    S.activeArenaOriginY = originY;
    S.activeArenaClampHalfX = clampHalfX > 128 ? clampHalfX : 5184;
    S.activeArenaClampHalfY = clampHalfY > 128 ? clampHalfY : 3392;
    Nav.setSmallGridArenaBounds(originX, originY, S.activeArenaClampHalfX, S.activeArenaClampHalfY);
}

export function getActiveArenaOriginX(): number { return S.activeArenaOriginX; }
export function getActiveArenaOriginY(): number { return S.activeArenaOriginY; }
export function getActiveArenaClampHalfX(): number { return S.activeArenaClampHalfX; }
export function getActiveArenaClampHalfY(): number { return S.activeArenaClampHalfY; }

export function clampUnitArenaX(x: number): number {
    const minX = S.activeArenaOriginX - S.activeArenaClampHalfX;
    if (x < minX) return minX;
    const maxX = S.activeArenaOriginX + S.activeArenaClampHalfX;
    if (x > maxX) return maxX;
    return x;
}

export function clampUnitArenaY(y: number): number {
    const minY = S.activeArenaOriginY - S.activeArenaClampHalfY;
    if (y < minY) return minY;
    const maxY = S.activeArenaOriginY + S.activeArenaClampHalfY;
    if (y > maxY) return maxY;
    return y;
}

function initTeamCacheArrays(cache: TeamSpatialCache): void {
    for (let m = 0; m < 8; m++) {
        cache.markedCacheIdx.push(-1);
    }
    for (let sp = 0; sp < 24; sp++) {
        cache.specialCacheIdx.push(-1);
    }
    for (let b = 0; b < K.SPATIAL_HASH_BUCKETS; b++) {
        cache.gridHead.push(-1);
    }
    for (let e = 0; e <= K.MAX_TRAIT_SLOTS; e++) {
        cache.idxByEnt[e] = -1;
    }
    for (let i = 0; i < K.MAX_TEAM_CACHE; i++) {
        cache.ent.push(undefined);
        cache.entIdx.push(-1);
        cache.isOther.push(false);
        cache.x.push(0);
        cache.y.push(0);
        cache.z.push(128);
        cache.hp.push(0);
        cache.maxHp.push(1);
        cache.hpPct.push(1.0);
        cache.mana.push(0);
        cache.maxMana.push(0);
        cache.hull.push(10);
        cache.padHull.push(12);
        cache.bodyVisR.push(18);
        cache.atkRange.push(128);
        cache.tier.push(1);
        cache.idealMs.push(300);
        cache.actualSpeed.push(300);
        cache.armor.push(0);
        cache.mr.push(S.baseMr);
        cache.isRanged.push(false);
        cache.isCommander.push(false);
        cache.isHeroTargetEligible.push(false);
        cache.isPriorityCaster.push(false);
        cache.seenByOpponent.push(1);
        cache.isStunned.push(false);
        cache.isHexed.push(false);
        cache.isSilenced.push(false);
        cache.isRooted.push(false);
        cache.isSlowed.push(false);
        cache.isChanneling.push(false);
        cache.isCasting.push(false);
        cache.isMarked.push(false);
        cache.isMoving.push(false);
        cache.isAtkImmune.push(false);
        cache.isAttacking.push(false);
        cache.atkTgtEnt.push(-1);
        cache.velX.push(0);
        cache.velY.push(0);
        cache.disableRem.push(0);
        cache.shieldStacks.push(0);
        cache.allyCluster.push(0);
        cache.avgAtkDmg.push(TACTICAL.standardAttack);
        cache.displayAs.push(100);
        cache.estIncomingDmg.push(0);
        cache.focusDps15s.push(0);
        cache.lockAttackerCnt.push(0);
        cache.atkTiming.push(0);
        cache.defenseFlags.push(0);
        cache.defenseStamp.push(-1);
        cache.weakDispelState.push(0);
        cache.gridNext.push(-1);
        cache.gridCol.push(0);
        cache.gridRow.push(0);
        cache.gridBucket.push(-1);
    }
}

function createTeamSpatialCache(): TeamSpatialCache {
    const cache: TeamSpatialCache = {
        minCol: K.SPATIAL_HASH_DIM,
        maxCol: -1,
        minRow: K.SPATIAL_HASH_DIM,
        maxRow: -1,
        maxHull: 0,
        count: 0,
        nonOtherCount: 0,
        hasAnyPowerCog: false,
        hasTransientInvulnPresence: false,
        markedCount: 0,
        markedCacheIdx: [],
        specialCount: 0,
        specialCacheIdx: [],
        lowestHpPct: 2.0,
        lowestCacheIdx: -1,
        lowestHeroHpPct: 2.0,
        lowestHeroCacheIdx: -1,
        hasHeroEligible: false,
        dispelNeedIdx: -1,
        bestFrontlineIdx: -1,
        ent: [],
        entIdx: [],
        isOther: [],
        x: [],
        y: [],
        z: [],
        hp: [],
        maxHp: [],
        hpPct: [],
        mana: [],
        maxMana: [],
        hull: [],
        padHull: [],
        bodyVisR: [],
        atkRange: [],
        tier: [],
        idealMs: [],
        actualSpeed: [],
        armor: [],
        mr: [],
        isRanged: [],
        isCommander: [],
        isHeroTargetEligible: [],
        isPriorityCaster: [],
        seenByOpponent: [],
        isStunned: [],
        isHexed: [],
        isSilenced: [],
        isRooted: [],
        isSlowed: [],
        isChanneling: [],
        isCasting: [],
        isMarked: [],
        isMoving: [],
        isAtkImmune: [],
        isAttacking: [],
        atkTgtEnt: [],
        velX: [],
        velY: [],
        disableRem: [],
        shieldStacks: [],
        allyCluster: [],
        avgAtkDmg: [],
        displayAs: [],
        estIncomingDmg: [],
        focusDps15s: [],
        lockAttackerCnt: [],
        atkTiming: [],
        defenseFlags: [],
        defenseStamp: [],
        weakDispelState: [],
        idxByEnt: [],
        gridHead: [],
        gridNext: [],
        gridCol: [],
        gridRow: [],
        gridBucket: [],
    };
    if (IsServer()) {
        initTeamCacheArrays(cache);
    }
    return cache;
}

export const goodTeamCache: TeamSpatialCache = createTeamSpatialCache();
export const badTeamCache: TeamSpatialCache = createTeamSpatialCache();

function resetEntityTraitSlot(s: number): void {
    S.cachedStaticHull[s] = -1;
    S.cachedStaticPadHull[s] = -1;
    S.cachedStaticBodyVisR[s] = 0;
    S.cachedStaticAtkRange[s] = 128;
    S.cachedStaticTier[s] = 1;
    S.cachedStaticIsRanged[s] = 0;
    S.cachedStaticIsCommander[s] = 0;
    S.cachedStaticBaseMs[s] = 300;
    S.cachedStaticSpecialKind[s] = 0;
    S.cachedStaticManaShield[s] = 0;
    S.cachedStaticIllusion[s] = 0;
    S.cachedStaticHero[s] = 0;
    S.cachedStaticHeroEligible[s] = 0;
    S.cachedStaticHasInv[s] = 0;
    S.cachedStaticIsOther[s] = 0;
    S.cachedStaticCanMove[s] = 1;
    S.nokAccStamp[s] = -1;
    S.nokAccDmg[s] = 0;
    S.nokAccMinImpactAt[s] = 1e12;
    S.nokAccFlags[s] = 0;
    S.unitDefFlags[s] = 0;
    S.unitDefStamp[s] = -999;
    S.unitHasLiveNokAtkTick[s] = -1;
    S.cachedUnitArmor[s] = 0;
    S.cachedUnitMr[s] = S.baseMr;
    S.cachedUnitAvgDmg[s] = TACTICAL.standardAttack;
    S.cachedUnitShield[s] = 0;
    S.cachedUnitCleaveAndMkb[s] = 0;
    S.cachedUnitArchetype[s] = 1;
    S.cachedHasBreakablePassive[s] = 0;
    S.cachedArchKitRev[s] = -1;
    S.cachedArchAbRev[s] = -1;
    S.cachedArchKitRef[s] = undefined;
    S.cachedArchMobReady[s] = 0;
    S.cachedArchHasSummonKit[s] = 0;
    S.cachedArchNukeCount[s] = 0;
    S.cachedArchSpellPowerProxy[s] = 0;
    S.cachedArchSpellAmpPct[s] = -9999;
    S.ownerLiveSummonCount[s] = 0;
    S.ownerSummonCountTick[s] = -1;
    S.unitForcedPikeTarget[s] = -1;
    S.unitForcedPikeUntil[s] = 0;
    S.cachedSecondaryTick[s] = -999;
    S.postBanishWakeAt[s] = 0;
    S.unitPrevX[s] = 0;
    S.unitPrevY[s] = 0;
    S.unitPrevSampleTime[s] = -1;
    S.unitEmaVx[s] = 0;
    S.unitEmaVy[s] = 0;
    S.unitMoveTicks[s] = 0;
    S.unitChaseTarget[s] = -1;
    S.unitNextMoveTime[s] = 0;
    S.unitLastGoalX[s] = -99999;
    S.unitLastGoalY[s] = -99999;
    S.unitStickyTarget[s] = -1;
    S.unitStickyUntil[s] = 0;
}

function initServerScratchArrays(): void {
    const gRev = globalThis as unknown as { __otUnitAbilityRev?: Record<number, number> };
    S.unitAbilityRev = (gRev.__otUnitAbilityRev ??= {});
    for (let s = 0; s <= K.MAX_TRAIT_SLOTS; s++) {
        resetEntityTraitSlot(s);
    }
    for (let b = 0; b < K.CLUSTER_GRID_BUCKETS; b++) {
        S.clusterCellHead[b] = -1;
    }
    for (let i = 0; i < K.MAX_TEAM_CACHE; i++) {
        S.clusterCellNext[i] = -1;
        S.clusterCellCol[i] = 0;
        S.clusterCellRow[i] = 0;
        S.localSeenStamp.push(0);
        S.unitSeenChaseStamp.push(0);
    }
    for (let i = 0; i < K.MAX_LOCAL_ENEMIES; i++) {
        localCacheIdx.push(0);
        localDistSq.push(0);
        S.scratchLeadX.push(0);
        S.scratchLeadY.push(0);
        S.candHitEntIndices.push(-1);
        outAoEHitEntIndices.push(-1);
    }
    for (let k = 0; k < K.NOK_SLOTS; k++) {
        S.nokSeq[k] = 0;
        S.nokTargetEnt[k] = -1;
        S.nokSourceEnt[k] = -1;
        S.nokSpawnAt[k] = 0;
        S.nokImpactAt[k] = 0;
        S.nokDmg[k] = 0;
        S.nokIsSpell[k] = 0;
        S.nokDodgeable[k] = 0;
        S.nokReflectable[k] = 0;
        S.nokIsStunOrHeavy[k] = 0;
    }
    for (let h = 0; h < K.HAZARD_SLOTS; h++) {
        S.hazSeq[h] = 0;
        S.hazState[h] = 0;
        S.hazKind[h] = 0;
        S.hazTeam[h] = DotaTeam.NOTEAM;
        S.hazCasterEnt[h] = -1;
        S.hazTargetEnt[h] = -1;
        S.hazCasterRef[h] = undefined;
        S.hazAbRef[h] = undefined;
        S.hazStartX[h] = 0;
        S.hazStartY[h] = 0;
        S.hazEndX[h] = 0;
        S.hazEndY[h] = 0;
        S.hazDirX[h] = 1;
        S.hazDirY[h] = 0;
        S.hazRadius[h] = 120;
        S.hazRange[h] = 900;
        S.hazSpeed[h] = 0;
        S.hazSpawnAt[h] = 0;
        S.hazCastCompleteAt[h] = 0;
        S.hazImpactAt[h] = 0;
        S.hazEstDmg[h] = 0;
        S.hazIsStunOrLethal[h] = 0;
        S.hazPiercesBkb[h] = 0;
    }
    for (let z = 0; z < K.ARENA_ZONE_SLOTS; z++) {
        S.zoneKind[z] = 0;
        S.zoneTeam[z] = DotaTeam.NOTEAM;
        S.zoneCasterEnt[z] = -1;
        S.zoneCasterRef[z] = undefined;
        S.zoneX[z] = 0;
        S.zoneY[z] = 0;
        S.zoneRadius[z] = 0;
        S.zoneExpiresAt[z] = 0;
    }
    for (let w = 0; w < K.SPECIAL_ENT_SLOTS; w++) {
        S.specialEnts[w] = undefined;
    }
    S.wakeAnchorCursor = 0;
    S.wakeAnchorActiveCount = 0;
    for (let w = 0; w < K.WAKE_ANCHOR_SLOTS; w++) {
        S.wakeAnchorEnt[w] = -1;
        S.wakeAnchorTeam[w] = DotaTeam.NOTEAM;
        S.wakeAnchorX[w] = 0;
        S.wakeAnchorY[w] = 0;
        S.wakeAnchorZ[w] = 0;
        S.wakeAnchorAt[w] = 0;
        S.wakeAnchorArmAt[w] = 0;
        S.wakeAnchorRef[w] = undefined;
    }
}

if (IsServer()) {
    initServerScratchArrays();
}

export function recordExternalAiOrder(): void {
    S.totalAiOrdersIssued += 1;
    if (perf?.perfFlags.enabled) {
        perf.recordOrderIssued();
    }
}

export function getTotalAiOrdersIssued(): number {
    return S.totalAiOrdersIssued;
}

export function consumeAiOrderCount(): number {
    const n = S.totalAiOrdersIssued;
    S.totalAiOrdersIssued = 0;
    return n;
}

export function resetAiOrderCount(): void {
    S.totalAiOrdersIssued = 0;
}

export function emitAiProbeTelemetry(tierChosen: number, checked: number, pruned: number): void {
    if (perf !== undefined) {
        perf.recordAiProbe(tierChosen, checked, pruned);
    }
}

export function advanceUnitAiTickSeq(): number {
    const nextSeq = (S.unitAiTickSeq + 1) % 1000000;
    S.unitAiTickSeq = nextSeq;
    return nextSeq;
}

export function getUnitAiTickSeq(): number {
    return S.unitAiTickSeq;
}

export function getTeamCache(team: DotaTeam): TeamSpatialCache {
    return team === DotaTeam.GOODGUYS ? goodTeamCache : badTeamCache;
}

/** Reuse the tactical sample for toggle decisions. A missing row, recycled
 * entity or unit whose mana isn't sampled must never look like an empty bar. */
export function getCachedVitalFraction(unit: CDOTA_BaseNPC, mana = false): number | undefined {
    if (!IsServer() || S.unitAiTickSeq <= 0 || unit.IsNull()) return;
    const team = unit.GetTeamNumber();
    if (team !== DotaTeam.GOODGUYS && team !== DotaTeam.BADGUYS) return;
    const warmTick = team === DotaTeam.GOODGUYS ? S.goodCacheWarmTick : S.badCacheWarmTick;
    if (warmTick !== S.unitAiTickSeq || GameRules.GetGameTime() - S.lastTickNow > 0.25) return;
    const cache = getTeamCache(team);
    const i = cache.idxByEnt[unit.entindex() as number];
    if (i === undefined || i < 0 || i >= cache.count || cache.ent[i] !== unit) return;
    if (!mana) return cache.hpPct[i];
    const maxMana = cache.maxMana[i];
    return maxMana > 0 ? cache.mana[i] / maxMana : undefined;
}

export function getEnemyTeamCache(myTeam: DotaTeam): TeamSpatialCache {
    return myTeam === DotaTeam.GOODGUYS ? badTeamCache : goodTeamCache;
}

/**
 * Queries alive non-`isOther` non-invulnerable enemies of `teamOfAttacker` within `radius` around `(cx, cy)`
 * using the `128u` 2D spatial hash on the opposing `TeamSpatialCache` (`0` C++ `FindUnitsInRadius`).
 * Returns `false` when the opposing cache is not warm for the current combat tick.
 */
export function queryEnemiesInRadiusFromSpatialCache(
    teamOfAttacker: DotaTeam,
    cx: number,
    cy: number,
    radius: number,
    out: CDOTA_BaseNPC[],
    heroEligibleOnly = false,
    skipMagicImmune = false,
    chaseRadius = 0,
    pulse?: EnemyPulse,
): boolean {
    if (!IsServer() || S.unitAiTickSeq <= 0) return false;
    if (teamOfAttacker !== DotaTeam.GOODGUYS && teamOfAttacker !== DotaTeam.BADGUYS) return false;
    const isGoodAttacker = teamOfAttacker === DotaTeam.GOODGUYS;
    const cache = isGoodAttacker ? badTeamCache : goodTeamCache;
    const warmTick = isGoodAttacker ? S.badCacheWarmTick : S.goodCacheWarmTick;
    if (warmTick !== S.unitAiTickSeq || GameRules.GetGameTime() - S.lastTickNow > 0.25) {
        return false;
    }
    out.length = 0;
    const scanRadius = pulse ? mathMax(radius, chaseRadius) : radius;
    if (cache.count <= 0 || scanRadius <= 0) return true;
    let nearestSq = 1e18;

    const ents = cache.ent;
    const ids = cache.entIdx;
    const isOth = cache.isOther;
    const xs = cache.x;
    const ys = cache.y;
    const hulls = cache.hull;
    const heads = cache.gridHead;
    const nexts = cache.gridNext;
    const padScan = scanRadius + cache.maxHull;
    const cMin = mathMax(cache.minCol, toSpatialGridCell(cx - padScan));
    const cMax = mathMin(cache.maxCol, toSpatialGridCell(cx + padScan));
    const rMin = mathMax(cache.minRow, toSpatialGridCell(cy - padScan));
    const rMax = mathMin(cache.maxRow, toSpatialGridCell(cy + padScan));

    for (let r = rMin; r <= rMax; r++) {
        const rowOff = r * K.SPATIAL_HASH_DIM;
        for (let c = cMin; c <= cMax; c++) {
            let j = heads[rowOff + c];
            while (j >= 0) {
                if (!isOth[j]) {
                    const dx = xs[j] - cx;
                    const dy = ys[j] - cy;
                    const hull = hulls[j];
                    const hitR = scanRadius + hull;
                    const d2 = dx * dx + dy * dy;
                    if (d2 <= hitR * hitR) {
                        const u = ents[j];
                        const eIdx = ids[j];
                        if (
                            u !== undefined &&
                            !u.IsNull() &&
                            u.IsAlive() &&
                            !u.IsInvulnerable() &&
                            !u.IsOutOfGame() &&
                            (!skipMagicImmune || !u.IsMagicImmune()) &&
                            (eIdx < 0 || !hasUnitFlag(eIdx, UnitFlag.DEFEATED | UnitFlag.BANISHED)) &&
                            (!heroEligibleOnly || isHeroTargetEligible(u, eIdx))
                        ) {
                            if (!pulse) {
                                out.push(u);
                            } else {
                                // Inclusion uses the grid sample and actual hull. Rank
                                // chase targets by live center distance, preserving
                                // the first grid entry on ties (pickClosestEnemy).
                                const chase = chaseRadius + hull;
                                if (chaseRadius > 0 && d2 <= chase * chase) {
                                    const pos = u.GetAbsOrigin();
                                    const lx = pos.x - cx;
                                    const ly = pos.y - cy;
                                    const liveSq = lx * lx + ly * ly;
                                    if (liveSq < nearestSq) {
                                        nearestSq = liveSq;
                                        pulse.nearest = u;
                                    }
                                }
                                const damage = radius + hull;
                                if (radius > 0 && d2 <= damage * damage && !u.IsMagicImmune()) out.push(u);
                            }
                        }
                    }
                }
                j = nexts[j];
            }
        }
    }
    return true;
}

/** Also expose a distinct entry point across script reload. An old cached
 * module must never silently discard the chase component of this query. */
export function queryEnemyPulseFromSpatialCache(
    team: DotaTeam, cx: number, cy: number, damageRadius: number, chaseRadius: number, pulse: EnemyPulse,
): boolean {
    pulse.nearest = undefined;
    if (chaseRadius <= 0) {
        return queryEnemiesInRadiusFromSpatialCache(team, cx, cy, damageRadius, pulse.targets, false, true);
    }
    return queryEnemiesInRadiusFromSpatialCache(team, cx, cy, damageRadius, pulse.targets, false, false, chaseRadius, pulse);
}

/**
 * Queries alive non-`isOther` allies of `teamOfCaster` within `radius` around `(cx, cy)`
 * using the `128u` 2D spatial hash on the team's `TeamSpatialCache` (`0` C++ `FindUnitsInRadius`).
 * Returns `false` when the team's cache is not warm for the current combat tick.
 */
export function queryAlliesInRadiusFromSpatialCache(
    teamOfCaster: DotaTeam,
    cx: number,
    cy: number,
    radius: number,
    out: CDOTA_BaseNPC[],
    includeInvulnerable = false,
): boolean {
    if (!IsServer() || S.unitAiTickSeq <= 0) return false;
    if (teamOfCaster !== DotaTeam.GOODGUYS && teamOfCaster !== DotaTeam.BADGUYS) return false;
    const isGood = teamOfCaster === DotaTeam.GOODGUYS;
    const cache = isGood ? goodTeamCache : badTeamCache;
    const warmTick = isGood ? S.goodCacheWarmTick : S.badCacheWarmTick;
    if (warmTick !== S.unitAiTickSeq || GameRules.GetGameTime() - S.lastTickNow > 0.25) {
        return false;
    }
    out.length = 0;
    if (cache.count <= 0 || radius <= 0) return true;

    const ents = cache.ent;
    const ids = cache.entIdx;
    const isOth = cache.isOther;
    const xs = cache.x;
    const ys = cache.y;
    const hulls = cache.hull;
    const heads = cache.gridHead;
    const nexts = cache.gridNext;
    const padScan = radius + cache.maxHull;
    const cMin = mathMax(cache.minCol, toSpatialGridCell(cx - padScan));
    const cMax = mathMin(cache.maxCol, toSpatialGridCell(cx + padScan));
    const rMin = mathMax(cache.minRow, toSpatialGridCell(cy - padScan));
    const rMax = mathMin(cache.maxRow, toSpatialGridCell(cy + padScan));

    for (let r = rMin; r <= rMax; r++) {
        const rowOff = r * K.SPATIAL_HASH_DIM;
        for (let c = cMin; c <= cMax; c++) {
            let j = heads[rowOff + c];
            while (j >= 0) {
                if (!isOth[j]) {
                    const dx = xs[j] - cx;
                    const dy = ys[j] - cy;
                    const hitR = radius + hulls[j];
                    if (dx * dx + dy * dy <= hitR * hitR) {
                        const u = ents[j];
                        const eIdx = ids[j];
                        if (
                            u !== undefined &&
                            !u.IsNull() &&
                            u.IsAlive() &&
                            (includeInvulnerable || !u.IsInvulnerable()) &&
                            !u.IsOutOfGame() &&
                            (eIdx < 0 || !hasUnitFlag(eIdx, UnitFlag.DEFEATED | UnitFlag.BANISHED))
                        ) {
                            out.push(u);
                        }
                    }
                }
                j = nexts[j];
            }
        }
    }
    return true;
}

/**
 * Zero-allocation spatial neighbor probe checking whether any live, non-`isOther`, non-building,
 * non-magic-immune, non-dormant enemy of `teamOfAttacker` (other than `excludeEntIdx`) lies within
 * `radius` of `(cx, cy)`. Returns `undefined` when the opposing `TeamSpatialCache` is not warm.
 */
export function hasOtherEnemyNearInSpatialCache(
    teamOfAttacker: DotaTeam,
    cx: number,
    cy: number,
    radius: number,
    excludeEntIdx: number,
): boolean | undefined {
    if (!IsServer() || S.unitAiTickSeq <= 0) return undefined;
    const isGoodAttacker = teamOfAttacker === DotaTeam.GOODGUYS;
    const cache = isGoodAttacker ? badTeamCache : goodTeamCache;
    const warmTick = isGoodAttacker ? S.badCacheWarmTick : S.goodCacheWarmTick;
    if (warmTick !== S.unitAiTickSeq || GameRules.GetGameTime() - S.lastTickNow > 0.25) {
        return undefined;
    }
    if (cache.count <= 0 || radius <= 0) return false;

    const ents = cache.ent;
    const ids = cache.entIdx;
    const isOth = cache.isOther;
    const xs = cache.x;
    const ys = cache.y;
    const hulls = cache.hull;
    const heads = cache.gridHead;
    const nexts = cache.gridNext;
    const padScan = radius + cache.maxHull;
    const cMin = mathMax(cache.minCol, toSpatialGridCell(cx - padScan));
    const cMax = mathMin(cache.maxCol, toSpatialGridCell(cx + padScan));
    const rMin = mathMax(cache.minRow, toSpatialGridCell(cy - padScan));
    const rMax = mathMin(cache.maxRow, toSpatialGridCell(cy + padScan));

    for (let r = rMin; r <= rMax; r++) {
        const rowOff = r * K.SPATIAL_HASH_DIM;
        for (let c = cMin; c <= cMax; c++) {
            let j = heads[rowOff + c];
            while (j >= 0) {
                if (!isOth[j]) {
                    const eIdx = ids[j];
                    if (eIdx !== excludeEntIdx) {
                        const dx = xs[j] - cx;
                        const dy = ys[j] - cy;
                        const hitR = radius + hulls[j];
                        if (dx * dx + dy * dy <= hitR * hitR) {
                            const u = ents[j];
                            if (
                                u !== undefined &&
                                !u.IsNull() &&
                                u.IsAlive() &&
                                !u.IsInvulnerable() &&
                                !u.IsOutOfGame() &&
                                !u.IsBuilding() &&
                                !u.IsMagicImmune() &&
                                (eIdx < 0 ||
                                    (!hasUnitFlag(
                                        eIdx,
                                        UnitFlag.DEFEATED |
                                            UnitFlag.BANISHED |
                                            UnitFlag.COSMETIC_PROP |
                                            UnitFlag.OMG_PROXY,
                                    ) &&
                                        (u.GetTeamNumber() === DotaTeam.BADGUYS ||
                                            (UnitStateSoA.peaceStandbyCount[eIdx] ?? 0) <= 0)))
                            ) {
                                return true;
                            }
                        }
                    }
                }
                j = nexts[j];
            }
        }
    }
    return false;
}

/** Returns total live non-`isOther` combat unit count when both team caches are warm on the current tick, else `-1`. */
export function getWarmLiveCombatUnitCount(): number {
    if (
        !IsServer() ||
        S.unitAiTickSeq <= 0 ||
        S.goodCacheWarmTick !== S.unitAiTickSeq ||
        S.badCacheWarmTick !== S.unitAiTickSeq ||
        GameRules.GetGameTime() - S.lastTickNow > 0.30
    ) {
        return -1;
    }
    return goodTeamCache.nonOtherCount + badTeamCache.nonOtherCount;
}

function isCombatUnitTargetable(u: CDOTA_BaseNPC | undefined): u is CDOTA_BaseNPC {
    if (u === undefined || u.IsNull() || !u.IsAlive()) return false;
    const eIdx = u.entindex() as number;
    if (hasUnitFlag(eIdx, UnitFlag.DEFEATED | UnitFlag.BANISHED)) return false;
    if (u.IsOutOfGame() || u.IsInvulnerable() || u.IsUnselectable()) return false;
    const ext = u as CDOTA_BaseNPC & { IsPhantom?: () => boolean };
    if (typeof ext.IsPhantom === "function" && ext.IsPhantom()) return false;
    return true;
}

function isTransientInvulnCombatUnit(u: CDOTA_BaseNPC | undefined): boolean {
    if (u === undefined || u.IsNull() || !u.IsAlive() || u.IsOther()) return false;
    if (!u.IsInvulnerable() && !u.IsOutOfGame()) return false;
    const eIdx = u.entindex() as number;
    if (
        hasUnitFlag(
            eIdx,
            UnitFlag.BANISHED |
                UnitFlag.COSMETIC_PROP |
                UnitFlag.OMG_PROXY |
                UnitFlag.DEFEATED,
        )
    ) {
        return false;
    }
    if (eIdx >= 0 && eIdx <= K.MAX_TRAIT_SLOTS && S.cachedStaticIsOther[eIdx] === 1) return false;
    const ext = u as CDOTA_BaseNPC & { IsPhantom?: () => boolean };
    if (typeof ext.IsPhantom === "function" && ext.IsPhantom()) return false;
    return true;
}

function isManualHoldActive(eIdx: number, now: number): boolean {
    if (eIdx < 0 || eIdx > K.MAX_TRAIT_SLOTS) return false;
    const holdUntil = UnitStateSoA.manualOrderHoldUntil[eIdx] ?? 0;
    if (now >= holdUntil) return false;
    if (hasUnitFlag(eIdx, UnitFlag.IS_COMMANDER) || holdUntil - now > 3.5) {
        UnitStateSoA.manualOrderHoldUntil[eIdx] = 0;
        return false;
    }
    return true;
}

export function isUnitInCastPhase(u: CDOTA_BaseNPC, eIdx: number, now: number): boolean {
    if (eIdx >= 0 && eIdx <= K.MAX_TRAIT_SLOTS) {
        const until = UnitStateSoA.castPhaseUntil[eIdx] ?? 0;
        if (until > now) {
            if (until - now > 2.5) {
                UnitStateSoA.castPhaseUntil[eIdx] = 0;
            } else {
                return true;
            }
        }
    }
    const curAb = u.GetCurrentActiveAbility();
    // A replay can still be turning or stepping into range before windup.
    return curAb !== undefined && !curAb.IsNull() &&
        (curAb.IsInAbilityPhase() || hasUnitFlag2(eIdx, UnitFlag2.SPIRIT_BEAR));
}

export function wasLastControllableWindWaker(): boolean {
    return S.lastControllableWindWaker;
}

export function isUnitControllableForAi(u: CDOTA_BaseNPC | undefined, now?: number): u is CDOTA_BaseNPC {
    S.lastControllableWindWaker = false;
    if (u === undefined || u.IsNull() || !u.IsAlive() || u.IsOutOfGame()) return false;
    const eIdx = u.entindex() as number;
    if (hasUnitFlag(eIdx, UnitFlag.DEFEATED | UnitFlag.BANISHED)) return false;
    if (u.IsInvulnerable() || u.IsUnselectable()) {
        if (u.HasModifier("modifier_wind_waker")) {
            S.lastControllableWindWaker = true;
        } else if (!u.HasModifier("modifier_dazzle_nothl_projection_soul_clone")) {
            return false;
        }
    }
    if (u.IsStunned() || u.IsHexed()) return false;
    const tNow = now ?? (S.lastTickNow > 0 ? S.lastTickNow : GameRules.GetGameTime());
    if (isManualHoldActive(eIdx, tNow)) {
        return false;
    }
    if (u.IsTaunted() || isUnitOrderLockedFast(u, eIdx, tNow)) return false;
    const ext = u as CDOTA_BaseNPC & {
        IsPhantom?: () => boolean;
        IsDominated?: () => boolean;
        IsFrozen?: () => boolean;
        IsNightmared?: () => boolean;
    };
    if (typeof ext.IsPhantom === "function" && ext.IsPhantom()) return false;
    if (typeof ext.IsDominated === "function" && ext.IsDominated()) return false;
    if (typeof ext.IsFrozen === "function" && ext.IsFrozen()) return false;
    if (typeof ext.IsNightmared === "function" && ext.IsNightmared()) return false;
    return true;
}

function readModifierRemainingSec(u: CDOTA_BaseNPC, modName: string): number {
    const m = u.FindModifierByName(modName);
    if (m === undefined || m.IsNull()) return 0;
    const rem = m.GetRemainingTime();
    return rem > 0 ? rem : 0;
}

function computeUnitHardDisableRemaining(
    u: CDOTA_BaseNPC,
    stunned: boolean,
    hexed: boolean,
    cmdRestricted: boolean,
): number {
    let rem = 0;
    if (stunned) {
        const s1 = readModifierRemainingSec(u, "modifier_stunned");
        const s2 = readModifierRemainingSec(u, "mod_ot_u_chrono_freeze");
        rem = mathMax(rem, mathMax(s1, s2));
        if (rem <= 0) {
            const s3 = readModifierRemainingSec(u, "modifier_faceless_void_chronosphere_freeze");
            const s4 = readModifierRemainingSec(u, "modifier_enigma_black_hole_pull");
            rem = mathMax(rem, mathMax(s3, s4));
        }
        if (rem <= 0) rem = 0.45;
    }
    if (hexed) {
        const h1 = readModifierRemainingSec(u, "modifier_lion_voodoo");
        const h2 = readModifierRemainingSec(u, "modifier_shadow_shaman_voodoo");
        const h3 = h1 > 0 || h2 > 0 ? 0 : readModifierRemainingSec(u, "modifier_sheepstick_debuff");
        const hMax = mathMax(h1, mathMax(h2, h3));
        rem = mathMax(rem, hMax > 0 ? hMax : 0.45);
    }
    if (cmdRestricted) {
        const t1 = readModifierRemainingSec(u, "mod_ot_u_taunt_debuff");
        const t2 = t1 > 0 ? 0 : readModifierRemainingSec(u, "modifier_axe_berserkers_call");
        const t3 = t1 > 0 || t2 > 0 ? 0 : readModifierRemainingSec(u, "modifier_winter_wyvern_winters_curse");
        const t4 = t1 > 0 || t2 > 0 || t3 > 0 ? 0 : readModifierRemainingSec(u, "mod_ot_u_creature_duel");
        const tMax = mathMax(mathMax(t1, t2), mathMax(t3, t4));
        rem = mathMax(rem, tMax > 0 ? tMax : 0.45);
    }
    return rem;
}

function getCachedAbilityName(ab: CDOTABaseAbility): string {
    const idx = ab.entindex() as number;
    if (idx >= 0 && idx <= K.MAX_TRAIT_SLOTS) {
        if (S.cachedAbRefByEnt[idx] === ab) {
            const cached = S.cachedAbNameByEnt[idx];
            if (cached !== undefined) return cached;
        }
        const nm = ab.GetAbilityName();
        Round.handle(idx);
        S.cachedAbRefByEnt[idx] = ab;
        S.cachedAbNameByEnt[idx] = nm;
        return nm;
    }
    return ab.GetAbilityName();
}

function readUnitShieldStacks(u: CDOTA_BaseNPC): number {
    const sh = u.FindModifierByName("mod_ot_u_status_shield");
    if (sh === undefined || sh.IsNull()) return 0;
    const s = (sh as CDOTA_Buff & { amount: number }).amount;
    return s > 0 ? s : 0;
}

export function invalidateCachedUnitHull(entIdx: number): void {
    const k = entIdx as number;
    if (k >= 0 && k <= K.MAX_TRAIT_SLOTS) {
        resetEntityTraitSlot(k);
        Nav.invalidateSmallGridTimingUnit(k);
    }
}

// Use the same bounds for normal units and the supplemental spatial entries.
// Clipping empty rows and columns preserves row-major target tie breaking.
function resetGridBounds(cache: TeamSpatialCache): void {
    cache.minCol = K.SPATIAL_HASH_DIM;
    cache.maxCol = -1;
    cache.minRow = K.SPATIAL_HASH_DIM;
    cache.maxRow = -1;
    cache.maxHull = 0;
}

function indexGridEntry(cache: TeamSpatialCache, n: number, x: number, y: number): void {
    const col = toSpatialGridCell(x);
    const row = toSpatialGridCell(y);
    const bucket = row * K.SPATIAL_HASH_DIM + col;
    cache.gridCol[n] = col;
    cache.gridRow[n] = row;
    cache.gridBucket[n] = bucket;
    cache.gridNext[n] = cache.gridHead[bucket];
    cache.gridHead[bucket] = n;
    if (col < cache.minCol) cache.minCol = col;
    if (col > cache.maxCol) cache.maxCol = col;
    if (row < cache.minRow) cache.minRow = row;
    if (row > cache.maxRow) cache.maxRow = row;
    if (cache.hull[n] > cache.maxHull) cache.maxHull = cache.hull[n];
}

export function clearTeamCache(cache: TeamSpatialCache): void {
    for (let i = 0; i < cache.count; i++) {
        const prevIdx = cache.entIdx[i];
        if (prevIdx >= 0 && prevIdx <= K.MAX_TRAIT_SLOTS) {
            cache.idxByEnt[prevIdx] = -1;
        }
        const b = cache.gridBucket[i];
        if (b >= 0) {
            cache.gridHead[b] = -1;
            cache.gridBucket[i] = -1;
        }
        cache.gridNext[i] = -1;
        cache.ent[i] = undefined;
        cache.entIdx[i] = -1;
        cache.isOther[i] = false;
    }
    cache.count = 0;
    resetGridBounds(cache);
    cache.nonOtherCount = 0;
    cache.hasAnyPowerCog = false;
    cache.hasTransientInvulnPresence = false;
    cache.markedCount = 0;
    cache.specialCount = 0;
    cache.lowestHpPct = 2.0;
    cache.lowestCacheIdx = -1;
    cache.lowestHeroHpPct = 2.0;
    cache.lowestHeroCacheIdx = -1;
    cache.hasHeroEligible = false;
    cache.dispelNeedIdx = -1;
    cache.bestFrontlineIdx = -1;
    if (cache === goodTeamCache) {
        S.goodCacheWarmTick = -1;
    } else if (cache === badTeamCache) {
        S.badCacheWarmTick = -1;
    }
}

function getUnitBaseAttackTime(u: CDOTA_BaseNPC, ignoreMods: boolean): number {
    return (u as unknown as { GetBaseAttackTime(ignoreMods: boolean): number }).GetBaseAttackTime(ignoreMods);
}

function isUnitActivelyAttackingTarget(unit: CDOTA_BaseNPC, uKey: number, target: CDOTA_BaseNPC, now: number): boolean {
    if (!unit.IsAttacking() || unit.GetAttackTarget() !== target) return false;
    const tAtk = mathMax(0.06, unit.GetSecondsPerAttack(false));
    const lastAtk = unit.GetLastAttackTime();
    return (
        (lastAtk > 0 && now - lastAtk <= tAtk + 0.35) ||
        (uKey >= 0 && uKey <= K.MAX_TRAIT_SLOTS && now < (S.unitNextMoveTime[uKey] ?? 0))
    );
}

function computeUnitCachedAtkTiming(
    u: CDOTA_BaseNPC,
    uKey: number,
    aTgt: CDOTA_BaseNPC | undefined,
    aTgtIdx: number,
    posX: number,
    posY: number,
    atkRng: number,
    hull: number,
    now: number,
): number {
    if (aTgt === undefined || aTgtIdx < 0) return 0;
    let tx: number;
    let ty: number;
    let tHull: number;
    let hasTgtSample = false;
    if (
        aTgtIdx >= 0 &&
        aTgtIdx <= K.MAX_TRAIT_SLOTS &&
        (S.unitPrevSampleTime[aTgtIdx] ?? -1) > 0 &&
        now - S.unitPrevSampleTime[aTgtIdx] <= 0.25
    ) {
        tx = S.unitPrevX[aTgtIdx];
        ty = S.unitPrevY[aTgtIdx];
        tHull = S.cachedStaticHull[aTgtIdx] >= 0 ? S.cachedStaticHull[aTgtIdx] : 16;
        hasTgtSample = true;
    } else {
        const tp = aTgt.GetAbsOrigin();
        tx = tp.x;
        ty = tp.y;
        tHull = mathMax(0, aTgt.GetHullRadius());
    }
    const maxReach = atkRng + hull + tHull + (hasTgtSample ? 104 : 72);
    const adx = tx - posX;
    const ady = ty - posY;
    if (adx * adx + ady * ady > maxReach * maxReach) return 0;

    const lastAtk = u.GetLastAttackTime();
    if (lastAtk <= 0) {
        return uKey >= 0 && uKey <= K.MAX_TRAIT_SLOTS && now < (S.unitNextMoveTime[uKey] ?? 0) + 0.55 ? 1 : 0;
    }
    const tAtk = mathMax(0.06, u.GetSecondsPerAttack(false));
    const frac = mathMin(0.65, mathMax(0.05, u.GetAttackAnimationPoint() / mathMax(0.06, getUnitBaseAttackTime(u, false))));
    const minBackswing = tAtk >= 0.30 ? 0.12 : 0.35 * tAtk;
    const tWindup = mathMin(tAtk * frac, mathMax(0.05, tAtk - minBackswing));
    const dtFired = now - lastAtk;
    if (dtFired > tAtk + 0.35) return 0;
    const slack = mathMax(0.0, tAtk - tWindup - minBackswing);
    const rawPre = tAtk <= 0.38 ? 0.02 : mathMin(0.10, 0.22 * tAtk);
    const rawPost = tAtk <= 0.38 ? 0.0 : mathMin(0.025, 0.08 * tAtk);
    const rawSum = rawPre + rawPost;
    const scale = rawSum > slack && rawSum > 1e-6 ? slack / rawSum : 1.0;
    const preNextMargin = rawPre * scale;
    const postHitFloor = rawPost * scale;
    if (dtFired < 0 || dtFired > tAtk - tWindup - preNextMargin) return 1;
    if (dtFired >= postHitFloor) return 2;
    return 1;
}

export function populateTeamCache(
    cache: TeamSpatialCache,
    units: readonly CDOTA_BaseNPC[],
    opponentObserver?: CDOTA_BaseNPC,
): void {
    const prevCount = cache.count;
    for (let k = 0; k < prevCount; k++) {
        const prevIdx = cache.entIdx[k];
        if (prevIdx >= 0 && prevIdx <= K.MAX_TRAIT_SLOTS) {
            cache.idxByEnt[prevIdx] = -1;
        }
        const prevBucket = cache.gridBucket[k];
        if (prevBucket >= 0) {
            cache.gridHead[prevBucket] = -1;
            cache.gridBucket[k] = -1;
        }
    }

    resetGridBounds(cache);
    cache.nonOtherCount = 0;
    cache.hasAnyPowerCog = false;
    cache.hasTransientInvulnPresence = false;
    let n = 0;
    let markedCnt = 0;
    let specialCnt = 0;
    let lowPct = 2.0;
    let lowIdx = -1;
    let lowHeroPct = 2.0;
    let lowHeroIdx = -1;
    let dispelIdx = -1;
    let dispelBestScore = -1;
    let frontIdx = -1;
    let frontBestScore = -99;
    const len = units.length;
    const tickSeq = S.unitAiTickSeq;
    const now = GameRules.GetGameTime();
    S.lastTickNow = now;
    const hasOppObs = opponentObserver !== undefined && !opponentObserver.IsNull();

    for (let i = 0; i < len; i++) {
        const u = units[i];
        if (!isCombatUnitTargetable(u)) {
            if (!cache.hasTransientInvulnPresence && isTransientInvulnCombatUnit(u)) {
                cache.hasTransientInvulnPresence = true;
            }
            continue;
        }
        if (n >= K.MAX_TEAM_CACHE) {
            S.unitCacheOverflowCount += 1;
            continue;
        }

        const pos = u.GetAbsOrigin();
        const curHp = u.GetHealth();
        const mHp = mathMax(1, u.GetMaxHealth());
        const pct = mathMax(0.0, mathMin(1.0, curHp / mHp));
        const eIdx = u.entindex() as number;
        const inBounds = eIdx >= 0 && eIdx <= K.MAX_TRAIT_SLOTS;

        let hull: number;
        let atkRng: number;
        let isRanged: boolean;
        let isCmd: boolean;
        let baseMs: number;
        let isWardOrEgg: boolean;

        if (inBounds) {
            const cHull = S.cachedStaticHull[eIdx];
            if (cHull === undefined || cHull < 0) {
                H.resolveUnitStaticTraits(u, eIdx);
                hull = S.cachedStaticHull[eIdx];
            } else if (
                S.cachedStaticHero[eIdx] === 1 &&
                ((tickSeq + eIdx) & 3) === 0
            ) {
                const liveHull = mathMax(0, u.GetHullRadius());
                if (mathAbs(liveHull - cHull) > 0.05) {
                    hull = liveHull;
                    S.cachedStaticHull[eIdx] = liveHull;
                    S.cachedStaticPadHull[eIdx] = mathMax(liveHull, u.GetPaddedCollisionRadius());
                } else {
                    hull = cHull;
                }
            } else {
                hull = cHull;
            }
            const padH = S.cachedStaticPadHull[eIdx] ?? hull;
            cache.padHull[n] = padH;
            cache.bodyVisR[n] = S.cachedStaticBodyVisR[eIdx] > 0 ? S.cachedStaticBodyVisR[eIdx] : padH * 1.45;
            atkRng = S.cachedStaticAtkRange[eIdx] ?? 128;
            cache.tier[n] = S.cachedStaticTier[eIdx] ?? 1;
            isRanged = S.cachedStaticIsRanged[eIdx] === 1;
            isCmd = hasUnitFlag(eIdx, UnitFlag.IS_COMMANDER) || S.cachedStaticIsCommander[eIdx] === 1;
            baseMs = S.cachedStaticBaseMs[eIdx] ?? 300;
            isWardOrEgg = S.cachedStaticIsOther[eIdx] === 1;
        } else {
            hull = mathMax(0, u.GetHullRadius());
            const padH = mathMax(hull, u.GetPaddedCollisionRadius());
            cache.padHull[n] = padH;
            cache.bodyVisR[n] = padH * 1.45;
            atkRng = mathMax(64, u.Script_GetAttackRange());
            cache.tier[n] = padH >= 44 ? 6 : padH >= 20 ? 2 : 1;
            isRanged = u.IsRangedAttacker();
            isCmd = hasUnitFlag(eIdx, UnitFlag.IS_COMMANDER);
            baseMs = mathMax(1, u.GetBaseMoveSpeed());
            isWardOrEgg = u.IsOther();
        }

        const isHeroElig =
            !isWardOrEgg && (isCmd || (inBounds ? S.cachedStaticHeroEligible[eIdx] === 1 : isHeroTargetEligible(u, eIdx)));
        const isPriority =
            isCmd ||
            (inBounds
                ? S.cachedStaticHero[eIdx] === 1 ||
                  S.cachedStaticHasInv[eIdx] === 1 ||
                  hasUnitFlag(
                      eIdx,
                      UnitFlag.IS_CAPTAIN |
                          UnitFlag.HAS_ACTIVE_SPELLS |
                          UnitFlag.IS_ENEMY_LEADER,
                  )
                : u.IsHero() || u.HasInventory());

        let stunned = false;
        let hexed = false;
        let silenced = false;
        let rooted = false;
        let cmdRestricted = false;
        let channeling = false;
        let moving = false;
        let atkImm = false;
        let attacking = false;
        let aTgt: CDOTA_BaseNPC | undefined;
        let atkTgtEnt = -1;
        let idealMs = baseMs;
        let slowed = false;
        if (isPriority) {
            stunned = u.IsStunned();
            hexed = u.IsHexed();
            silenced = u.IsSilenced();
            rooted = u.IsRooted();
            cmdRestricted = isUnitOrderLockedFast(u, eIdx, now);
            channeling = u.IsChanneling();
            moving = !stunned && !hexed && !rooted && u.IsMoving();
            atkImm = u.IsAttackImmune();
            attacking = !stunned && !hexed && u.IsAttacking();
            if (attacking) {
                const rawATgt = u.GetAttackTarget();
                if (rawATgt !== undefined && !rawATgt.IsNull() && rawATgt.IsAlive()) {
                    aTgt = rawATgt;
                    atkTgtEnt = rawATgt.entindex() as number;
                }
            }
            idealMs = u.GetIdealSpeed();
            slowed = idealMs < baseMs * 0.9;
        }

        // EMA velocity filter (0.55 raw + 0.45 prev) removes 30Hz->10Hz aliasing:
        let actSpd = idealMs;
        let vx = 0;
        let vy = 0;
        if (inBounds) {
            const prevT = S.unitPrevSampleTime[eIdx] ?? -1;
            const dt = now - prevT;
            let rawVx = 0;
            let rawVy = 0;
            if (prevT > 0 && dt >= 0.03 && dt <= 0.65) {
                const mdx = pos.x - (S.unitPrevX[eIdx] ?? pos.x);
                const mdy = pos.y - (S.unitPrevY[eIdx] ?? pos.y);
                const stepDist = mathSqrt(mdx * mdx + mdy * mdy);
                actSpd = stepDist / dt;
                if (actSpd > 4.0) {
                    rawVx = mdx / dt;
                    rawVy = mdy / dt;
                }
            }
            if (moving && idealMs > 10 && rawVx === 0 && rawVy === 0) {
                const fwd = u.GetForwardVector();
                rawVx = fwd.x * idealMs;
                rawVy = fwd.y * idealMs;
            }
            if (prevT > 0 && dt <= 0.65) {
                vx = 0.55 * rawVx + 0.45 * (S.unitEmaVx[eIdx] ?? 0);
                vy = 0.55 * rawVy + 0.45 * (S.unitEmaVy[eIdx] ?? 0);
            } else {
                vx = rawVx;
                vy = rawVy;
            }
            if (!moving && vx * vx + vy * vy < 25.0) {
                vx = 0;
                vy = 0;
            }
            S.unitPrevX[eIdx] = pos.x;
            S.unitPrevY[eIdx] = pos.y;
            S.unitPrevSampleTime[eIdx] = now;
            S.unitEmaVx[eIdx] = vx;
            S.unitEmaVy[eIdx] = vy;
            S.unitMoveTicks[eIdx] = moving ? (S.unitMoveTicks[eIdx] ?? 0) + 1 : 0;
        } else if (moving && idealMs > 10) {
            const fwd = u.GetForwardVector();
            vx = fwd.x * idealMs;
            vy = fwd.y * idealMs;
        }

        cache.maxMana[n] = isPriority ? u.GetMaxMana() : 0;
        cache.displayAs[n] = isPriority ? readUnitDisplayAttackSpeed(u) : 100.0;
        const unitMarked = inBounds && (UnitStateSoA.focusMarkedUntil[eIdx] ?? 0) > now;
        if (inBounds) {
            const prevSecTick = S.cachedSecondaryTick[eIdx] ?? -999;
            if (prevSecTick < 0 || (isPriority && (tickSeq - prevSecTick >= 4 || tickSeq < prevSecTick))) {
                S.cachedSecondaryTick[eIdx] = prevSecTick < 0 ? tickSeq - (eIdx % 4) : tickSeq;
                S.cachedUnitArmor[eIdx] = u.GetPhysicalArmorValue(false);
                S.cachedUnitMr[eIdx] =
                    (
                        u as unknown as { Script_GetMagicalArmorValue(inflictor?: object): number }
                    ).Script_GetMagicalArmorValue(undefined as unknown as object) ?? S.baseMr;
                S.cachedUnitAvgDmg[eIdx] = mathMax(0, u.GetAverageTrueAttackDamage(undefined));
                S.cachedUnitShield[eIdx] = isPriority ? readUnitShieldStacks(u) : 0;
                const liveRange = mathMax(64, u.Script_GetAttackRange());
                S.cachedStaticAtkRange[eIdx] = liveRange;
                atkRng = liveRange;
                const liveIsRanged = u.IsRangedAttacker();
                S.cachedStaticIsRanged[eIdx] = liveIsRanged ? 1 : 0;
                isRanged = liveIsRanged;
                let cmMask = 0;
                if (isPriority) {
                    if (
                        !isRanged &&
                        (u.HasAbility("sven_great_cleave") ||
                            u.HasAbility("kunkka_tidebringer") ||
                            u.HasModifier("modifier_magnataur_empower") ||
                            u.HasModifier("mod_ot_u_tiny_tree_grab") ||
                            u.HasModifier("modifier_item_bfury"))
                    ) {
                        cmMask |= 1;
                    }
                    if (u.HasModifier("modifier_muerta_pierce_the_veil_buff")) {
                        cmMask |= 2 | 4;
                    } else {
                        if (u.IsUnableToMiss() || u.HasModifier("modifier_item_monkey_king_bar") ||
                            u.HasModifier("modifier_ot_tw_mkb_passive")) cmMask |= 2;
                        if (u.HasModifier("modifier_ot_tw_revenants_rapier_active")) cmMask |= 4;
                    }
                }
                S.cachedUnitCleaveAndMkb[eIdx] = cmMask;
                // A timed bear has no independent spell rotation or passive
                // kit. Its owner's cast drives any repeated spell.
                refreshSecondaryArchetypeAndBreakable(
                    u,
                    eIdx,
                    isRanged,
                    isPriority && !hasUnitFlag2(eIdx, UnitFlag2.SPIRIT_BEAR),
                    curHp,
                    mHp,
                    idealMs,
                    atkRng,
                    cache.displayAs[n],
                    cache.maxMana[n],
                    cache === badTeamCache ? 1 : 0,
                );
            }
            cache.armor[n] = S.cachedUnitArmor[eIdx] ?? 0;
            cache.mr[n] = S.cachedUnitMr[eIdx] ?? S.baseMr;
            cache.avgAtkDmg[n] = S.cachedUnitAvgDmg[eIdx] ?? TACTICAL.standardAttack;
            cache.shieldStacks[n] = S.cachedUnitShield[eIdx] ?? 0;
        } else {
            cache.armor[n] = u.GetPhysicalArmorValue(false);
            cache.mr[n] =
                (
                    u as unknown as { Script_GetMagicalArmorValue(inflictor?: object): number }
                ).Script_GetMagicalArmorValue(undefined as unknown as object) ?? S.baseMr;
            cache.avgAtkDmg[n] = mathMax(0, u.GetAverageTrueAttackDamage(undefined));
            cache.shieldStacks[n] = readUnitShieldStacks(u);
        }

        // Precompute `atkTiming` (`0 | 1 | 2`) ONCE per unit/tick (`0 B` GC, replaces repeated `Nav.getAttackTimingState`):
        cache.atkTiming[n] =
            isPriority && !moving && !channeling && aTgt !== undefined
                ? computeUnitCachedAtkTiming(u, eIdx, aTgt, atkTgtEnt, pos.x, pos.y, atkRng, hull, now)
                : 0;
        cache.seenByOpponent[n] =
            hasOppObs && opponentObserver!.CanEntityBeSeenByMyTeam(u)
                ? 1
                : !u.IsInvisible()
                  ? 1
                  : 0;

        cache.ent[n] = u;
        cache.entIdx[n] = eIdx;
        if (inBounds) {
            cache.idxByEnt[eIdx] = n;
        }
        cache.x[n] = pos.x;
        cache.y[n] = pos.y;
        cache.z[n] = pos.z;
        cache.hp[n] = curHp;
        cache.maxHp[n] = mHp;
        cache.hpPct[n] = pct;
        cache.mana[n] = isPriority ? u.GetMana() : 0;
        cache.hull[n] = hull;
        cache.atkRange[n] = atkRng;
        cache.idealMs[n] = idealMs;
        cache.actualSpeed[n] = actSpd;
        cache.isRanged[n] = isRanged;
        cache.isCommander[n] = isCmd;
        cache.isHeroTargetEligible[n] = isHeroElig;
        cache.isPriorityCaster[n] = isPriority;
        cache.isStunned[n] = stunned;
        cache.isHexed[n] = hexed;
        cache.isSilenced[n] = silenced;
        cache.isRooted[n] = rooted;
        cache.isSlowed[n] = slowed;
        cache.isChanneling[n] = channeling;
        cache.isCasting[n] =
            channeling ||
            (isPriority && isUnitInCastPhase(u, eIdx, now)) ||
            (inBounds && isManualHoldActive(eIdx, now));
        cache.isMarked[n] = unitMarked;
        cache.isMoving[n] = moving;
        cache.isAtkImmune[n] = atkImm;
        cache.isAttacking[n] = attacking;
        cache.atkTgtEnt[n] = atkTgtEnt;
        cache.velX[n] = vx;
        cache.velY[n] = vy;
        cache.disableRem[n] =
            stunned || hexed || cmdRestricted
                ? computeUnitHardDisableRemaining(u, stunned, hexed, cmdRestricted)
                : 0;
        cache.allyCluster[n] = 0;
        cache.estIncomingDmg[n] = 0;
        cache.focusDps15s[n] = 0;
        cache.lockAttackerCnt[n] = 0;
        cache.defenseFlags[n] = 0;
        cache.defenseStamp[n] = -1;
        cache.weakDispelState[n] = 0;

        indexGridEntry(cache, n, pos.x, pos.y);

        cache.isOther[n] = isWardOrEgg;
        if (inBounds && S.cachedStaticSpecialKind[eIdx] === 3) {
            cache.hasAnyPowerCog = true;
        }
        if (isWardOrEgg) {
            if (specialCnt < 24) {
                cache.specialCacheIdx[specialCnt] = n;
                specialCnt += 1;
            }
        } else {
            cache.nonOtherCount += 1;
            if (inBounds && specialCnt < 24 && H.isSpecialPriorityObjectiveEnt(u, eIdx)) {
                cache.specialCacheIdx[specialCnt] = n;
                specialCnt += 1;
            }
            if (unitMarked && markedCnt < 8) {
                cache.markedCacheIdx[markedCnt] = n;
                markedCnt += 1;
            }
            if (pct < lowPct) {
                lowPct = pct;
                lowIdx = n;
            }
            if (isHeroElig && pct < lowHeroPct) {
                lowHeroPct = pct;
                lowHeroIdx = n;
            }
            let needDispel = stunned || hexed || silenced || rooted;
            if (!needDispel && isPriority) {
                const wd = hasHighValueWeakDispellableDebuff(u);
                cache.weakDispelState[n] = wd ? 2 : 1;
                needDispel = wd;
            }
            if (needDispel) {
                const dScore =
                    (stunned || hexed ? 2.0 : silenced || rooted ? 1.1 : 1.0) +
                    (isCmd ? 2.5 : isHeroElig ? 1.8 : 0.0) +
                    mathMin(1.0, mHp / TACTICAL.teamWeightHealth) +
                    (1.0 - pct) * 0.6;
                if (dScore > dispelBestScore) {
                    dispelBestScore = dScore;
                    dispelIdx = n;
                }
            }
            if (pct > 0.2) {
                const fScore = (!isRanged ? 0.55 : 0.0) + mathMin(1.5, mHp / TACTICAL.frontlineHealth) + (1.0 - pct) * 0.25;
                if (fScore > frontBestScore) {
                    frontBestScore = fScore;
                    frontIdx = n;
                }
            }
        }
        n += 1;
    }

    const cacheTeam = cache === goodTeamCache ? DotaTeam.GOODGUYS : DotaTeam.BADGUYS;
    for (let sp = 0; sp < K.SPECIAL_ENT_SLOTS && n < K.MAX_TEAM_CACHE; sp++) {
        const su = S.specialEnts[sp];
        if (su === undefined || su.IsNull() || !su.IsAlive() || su.IsOutOfGame() || su.IsInvulnerable() || su.IsUnselectable()) {
            if (su !== undefined && (su.IsNull() || !su.IsAlive())) S.specialEnts[sp] = undefined;
            continue;
        }
        if (su.GetTeamNumber() !== cacheTeam) continue;
        const seIdx = su.entindex() as number;
        if (seIdx < 0 || seIdx > K.MAX_TRAIT_SLOTS || cache.idxByEnt[seIdx] >= 0) continue;
        if ((S.cachedStaticHull[seIdx] ?? -1) < 0) H.resolveUnitStaticTraits(su, seIdx);
        const spos = su.GetAbsOrigin();
        const sHp = su.GetHealth();
        const sMaxHp = mathMax(1, su.GetMaxHealth());
        cache.ent[n] = su;
        cache.entIdx[n] = seIdx;
        cache.isOther[n] = true;
        if (specialCnt < 24) {
            cache.specialCacheIdx[specialCnt] = n;
            specialCnt += 1;
        }
        if (S.cachedStaticSpecialKind[seIdx] === 3) {
            cache.hasAnyPowerCog = true;
        }
        cache.idxByEnt[seIdx] = n;
        cache.x[n] = spos.x;
        cache.y[n] = spos.y;
        cache.z[n] = spos.z;
        cache.hp[n] = sHp;
        cache.maxHp[n] = sMaxHp;
        cache.hpPct[n] = mathMax(0.0, mathMin(1.0, sHp / sMaxHp));
        cache.mana[n] = su.GetMana();
        cache.maxMana[n] = su.GetMaxMana();
        cache.hull[n] = S.cachedStaticHull[seIdx] ?? 16;
        cache.padHull[n] = S.cachedStaticPadHull[seIdx] ?? 20;
        cache.bodyVisR[n] = S.cachedStaticBodyVisR[seIdx] ?? 28;
        cache.atkRange[n] = S.cachedStaticAtkRange[seIdx] ?? 128;
        cache.tier[n] = 2;
        const sIdealMs = su.GetIdealSpeed();
        let sActSpd = sIdealMs;
        const sPrevT = S.unitPrevSampleTime[seIdx] ?? -1;
        const sDt = now - sPrevT;
        if (sPrevT > 0 && sDt >= 0.03 && sDt <= 0.65) {
            const smdx = spos.x - (S.unitPrevX[seIdx] ?? spos.x);
            const smdy = spos.y - (S.unitPrevY[seIdx] ?? spos.y);
            sActSpd = mathSqrt(smdx * smdx + smdy * smdy) / sDt;
        }
        S.unitPrevX[seIdx] = spos.x;
        S.unitPrevY[seIdx] = spos.y;
        S.unitPrevSampleTime[seIdx] = now;
        cache.idealMs[n] = sIdealMs;
        cache.actualSpeed[n] = sActSpd;
        cache.armor[n] = su.GetPhysicalArmorValue(false);
        cache.mr[n] = S.baseMr;
        cache.isRanged[n] = S.cachedStaticIsRanged[seIdx] === 1;
        cache.isCommander[n] = false;
        cache.isHeroTargetEligible[n] = false;
        cache.isPriorityCaster[n] = false;
        cache.seenByOpponent[n] =
            (hasOppObs && opponentObserver!.CanEntityBeSeenByMyTeam(su)) || !su.IsInvisible()
                ? 1
                : 0;
        cache.isStunned[n] = false;
        cache.isHexed[n] = false;
        cache.isSilenced[n] = false;
        cache.isRooted[n] = false;
        cache.isSlowed[n] = false;
        cache.isChanneling[n] = false;
        cache.isCasting[n] = false;
        cache.isMarked[n] = false;
        cache.isMoving[n] = false;
        cache.isAtkImmune[n] = su.IsAttackImmune();
        cache.isAttacking[n] = false;
        cache.atkTgtEnt[n] = -1;
        cache.velX[n] = 0;
        cache.velY[n] = 0;
        cache.disableRem[n] = 0;
        cache.shieldStacks[n] = 0;
        cache.allyCluster[n] = 0;
        cache.avgAtkDmg[n] = S.cachedUnitAvgDmg[seIdx] ?? 0;
        cache.displayAs[n] = 100.0;
        cache.estIncomingDmg[n] = 0;
        cache.focusDps15s[n] = 0;
        cache.lockAttackerCnt[n] = 0;
        cache.atkTiming[n] = 0;
        cache.defenseFlags[n] = 0;
        cache.defenseStamp[n] = -1;
        cache.weakDispelState[n] = 0;
        indexGridEntry(cache, n, spos.x, spos.y);
        n += 1;
    }

    for (let k = n; k < prevCount; k++) {
        cache.ent[k] = undefined;
        cache.entIdx[k] = -1;
        cache.isOther[k] = false;
        cache.isHeroTargetEligible[k] = false;
        cache.gridNext[k] = -1;
    }

    cache.count = n;
    cache.markedCount = markedCnt;
    cache.specialCount = specialCnt;
    cache.lowestHpPct = lowPct;
    cache.lowestCacheIdx = lowIdx;
    cache.hasHeroEligible = lowHeroIdx >= 0;
    cache.lowestHeroHpPct = lowHeroIdx >= 0 ? lowHeroPct : lowPct;
    cache.lowestHeroCacheIdx = lowHeroIdx >= 0 ? lowHeroIdx : lowIdx;
    cache.dispelNeedIdx = dispelIdx;
    cache.bestFrontlineIdx = frontIdx;
    if (cache === goodTeamCache) {
        S.goodCacheWarmTick = tickSeq;
    } else if (cache === badTeamCache) {
        S.badCacheWarmTick = tickSeq;
    }

    H.computeTeamAllyClusters(cache);
    tallyTeamSummonsAndMedians(cache, cacheTeam === DotaTeam.BADGUYS ? 1 : 0);
}

export function hasHighValueBreakablePassive(eIdx: number): boolean {
    return eIdx > 0 && eIdx <= K.MAX_TRAIT_SLOTS && (S.cachedHasBreakablePassive[eIdx] ?? 0) === 1;
}

export function setUnitStickyFocusTarget(uKey: number, tgtEntIdx: number, untilTime: number): void {
    if (uKey <= 0 || uKey > K.MAX_TRAIT_SLOTS) return;
    Round.actor(uKey);
    S.unitStickyTarget[uKey] = tgtEntIdx;
    S.unitStickyUntil[uKey] = untilTime;
    S.unitChaseTarget[uKey] = tgtEntIdx;
}

export function setForcedPikeTarget(uKey: number, tgtEntIdx: number, untilTime: number): void {
    if (uKey <= 0 || uKey > K.MAX_TRAIT_SLOTS) return;
    Round.actor(uKey);
    S.unitForcedPikeTarget[uKey] = tgtEntIdx;
    S.unitForcedPikeUntil[uKey] = untilTime;
}

export function countCachedUnitsNearPoint(
    cache: TeamSpatialCache,
    px: number,
    py: number,
    radius: number,
    excludeEntIdx = -1,
    includeOther = false,
): number {
    if (cache.count <= 0 || radius <= 0) return 0;
    const rSq = radius * radius;
    const xs = cache.x;
    const ys = cache.y;
    const ids = cache.entIdx;
    const isOth = cache.isOther;
    const heads = cache.gridHead;
    const nexts = cache.gridNext;

    const cMin = mathMax(cache.minCol, toSpatialGridCell(px - radius));
    const cMax = mathMin(cache.maxCol, toSpatialGridCell(px + radius));
    const rMin = mathMax(cache.minRow, toSpatialGridCell(py - radius));
    const rMax = mathMin(cache.maxRow, toSpatialGridCell(py + radius));

    let cnt = 0;
    for (let r = rMin; r <= rMax; r++) {
        const rowOff = r * K.SPATIAL_HASH_DIM;
        for (let c = cMin; c <= cMax; c++) {
            let j = heads[rowOff + c];
            while (j >= 0) {
                if (ids[j] !== excludeEntIdx && (includeOther || !isOth[j])) {
                    const dx = xs[j] - px;
                    const dy = ys[j] - py;
                    if (dx * dx + dy * dy <= rSq) cnt += 1;
                }
                j = nexts[j];
            }
        }
    }
    return cnt;
}

export function getLowestAllyHpPctNearPoint(
    cache: TeamSpatialCache,
    px: number,
    py: number,
    radius: number,
    excludeEntIdx = -1,
): number {
    if (cache.count <= 0 || radius <= 0) return 2.0;
    const rSq = radius * radius;
    const xs = cache.x;
    const ys = cache.y;
    const pcts = cache.hpPct;
    const ids = cache.entIdx;
    const isOth = cache.isOther;
    const heads = cache.gridHead;
    const nexts = cache.gridNext;

    const cMin = mathMax(cache.minCol, toSpatialGridCell(px - radius));
    const cMax = mathMin(cache.maxCol, toSpatialGridCell(px + radius));
    const rMin = mathMax(cache.minRow, toSpatialGridCell(py - radius));
    const rMax = mathMin(cache.maxRow, toSpatialGridCell(py + radius));

    let lowest = 2.0;
    for (let r = rMin; r <= rMax; r++) {
        const rowOff = r * K.SPATIAL_HASH_DIM;
        for (let c = cMin; c <= cMax; c++) {
            let j = heads[rowOff + c];
            while (j >= 0) {
                if (ids[j] !== excludeEntIdx && !isOth[j] && pcts[j] < lowest) {
                    const dx = xs[j] - px;
                    const dy = ys[j] - py;
                    if (dx * dx + dy * dy <= rSq) lowest = pcts[j];
                }
                j = nexts[j];
            }
        }
    }
    return lowest;
}

export function getLowestHeroAllyHpPctNearPoint(
    cache: TeamSpatialCache,
    px: number,
    py: number,
    radius: number,
    excludeEntIdx = -1,
): number {
    if (cache.count <= 0 || radius <= 0) return 2.0;
    if (!cache.hasHeroEligible) {
        return getLowestAllyHpPctNearPoint(cache, px, py, radius, excludeEntIdx);
    }
    if (radius >= 6000 && excludeEntIdx < 0) {
        return cache.lowestHeroHpPct;
    }
    const rSq = radius * radius;
    const xs = cache.x;
    const ys = cache.y;
    const pcts = cache.hpPct;
    const ids = cache.entIdx;
    const isOth = cache.isOther;
    const isCmd = cache.isCommander;
    const isHero = cache.isHeroTargetEligible;
    const heads = cache.gridHead;
    const nexts = cache.gridNext;

    const cMin = mathMax(cache.minCol, toSpatialGridCell(px - radius));
    const cMax = mathMin(cache.maxCol, toSpatialGridCell(px + radius));
    const rMin = mathMax(cache.minRow, toSpatialGridCell(py - radius));
    const rMax = mathMin(cache.maxRow, toSpatialGridCell(py + radius));

    let lowest = 2.0;
    for (let r = rMin; r <= rMax; r++) {
        const rowOff = r * K.SPATIAL_HASH_DIM;
        for (let c = cMin; c <= cMax; c++) {
            let j = heads[rowOff + c];
            while (j >= 0) {
                if (ids[j] !== excludeEntIdx && !isOth[j] && (isCmd[j] || isHero[j]) && pcts[j] < lowest) {
                    const dx = xs[j] - px;
                    const dy = ys[j] - py;
                    if (dx * dx + dy * dy <= rSq) lowest = pcts[j];
                }
                j = nexts[j];
            }
        }
    }
    return lowest;
}

function recordHeroOrderGoalIfGoodHero(
    unit: CDOTA_BaseNPC,
    eIdx: number,
    gx: number,
    gy: number,
    now: number,
): void {
    if (
        eIdx >= 0 &&
        eIdx <= K.MAX_TRAIT_SLOTS &&
        unit.GetTeamNumber() === DotaTeam.GOODGUYS &&
        unit.IsRealHero()
    ) {
        UnitStateSoA.heroOrderGoalX[eIdx] = gx;
        UnitStateSoA.heroOrderGoalY[eIdx] = gy;
        UnitStateSoA.heroOrderGoalUntil[eIdx] = now + 0.65;
    }
}

function issueDirectMovePos(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    gx: number,
    gy: number,
    gz: number,
): boolean {
    if (unit.IsNull() || !unit.IsAlive() || unit.IsOutOfGame()) return false;
    if (gx !== gx || gy !== gy || gz !== gz || math.abs(gx) > 32768 || math.abs(gy) > 32768) return false;
    const eIdx = uEntIdx as number;
    const now = S.lastTickNow;
    if (isManualHoldActive(eIdx, now)) return false;
    if (unit.IsChanneling() || isUnitInCastPhase(unit, eIdx, now)) return false;
    const scratch = S.orderScratch;
    scratch.UnitIndex = uEntIdx;
    scratch.OrderType = UnitOrder.MOVE_TO_POSITION;
    scratch.TargetIndex = undefined;
    scratch.AbilityIndex = undefined;
    scratch.Position = getScratchOrderVec(gx, gy, gz);
    scratch.Queue = false;
    recordHeroOrderGoalIfGoodHero(unit, eIdx, gx, gy, now);
    recordExternalAiOrder();
    ExecuteOrderFromTable(scratch);
    return true;
}

export function issueDirectAttackTarget(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    tgt: CDOTA_BaseNPC,
    tEntIdx: EntityIndex,
): boolean {
    if (unit.IsNull() || !unit.IsAlive() || unit.IsOutOfGame()) return false;
    const eIdx = uEntIdx as number;
    const now = S.lastTickNow;
    if (isManualHoldActive(eIdx, now)) return false;
    if (unit.IsChanneling() || isUnitInCastPhase(unit, eIdx, now)) return false;
    if (tgt.IsNull() || !tgt.IsAlive() || tgt.IsOutOfGame() || tgt.IsUnselectable()) return false;
    if (tgt.IsAttackImmune() && (eIdx < 0 || eIdx > K.MAX_TRAIT_SLOTS || (S.cachedUnitCleaveAndMkb[eIdx] & 4) === 0 || tgt.IsOther())) {
        return false;
    }
    const scratch = S.orderScratch;
    scratch.UnitIndex = uEntIdx;
    scratch.OrderType = UnitOrder.ATTACK_TARGET;
    scratch.TargetIndex = tEntIdx;
    scratch.AbilityIndex = undefined;
    scratch.Position = undefined;
    scratch.Queue = false;
    const tp = tgt.GetAbsOrigin();
    recordHeroOrderGoalIfGoodHero(unit, eIdx, tp.x, tp.y, now);
    recordExternalAiOrder();
    ExecuteOrderFromTable(scratch);
    return true;
}

export function recordCommittedDamage(enemyCache: TeamSpatialCache, ci: number, dmg: number): void {
    if (ci >= 0 && ci < enemyCache.count && dmg > 0) {
        enemyCache.estIncomingDmg[ci] += dmg;
    }
}

export function seedCommittedIncomingDamageTick(): void {
    const tickSeq = S.unitAiTickSeq;
    if (tickSeq > 0 && S.incomingDmgSeededTickSeq === tickSeq) return;
    S.incomingDmgSeededTickSeq = tickSeq;
    H.seedTeamCommittedIncomingDamage(goodTeamCache, badTeamCache);
    H.seedTeamCommittedIncomingDamage(badTeamCache, goodTeamCache);
}

export function getInternalHazardAndNokView() {
    return S;
}

export function clearNokProjectilesOnEnt(entIdx: number, disjointOnly = true): void {
    if (entIdx <= 0 || entIdx > K.MAX_TRAIT_SLOTS) return;
    let changed = false;
    for (let k = 0; k < K.NOK_SLOTS; k++) {
        if (S.nokTargetEnt[k] === entIdx && (!disjointOnly || S.nokDodgeable[k] === 1)) {
            S.nokTargetEnt[k] = -1;
            S.nokImpactAt[k] = 0;
            changed = true;
        }
    }
    if (changed && S.nokGlobalStamp > 0) {
        recomputeNokAccForEnt(entIdx, S.lastTickNow > 0 ? S.lastTickNow : GameRules.GetGameTime());
    }
}

export function onTrackingProjectileObserved(ev: FilterTrackingProjectileEvent): void {
    if (!IsServer()) return;
    const srcIdx = (ev.entindex_source_const ?? -1) as number;
    const tgtIdx = (ev.entindex_target_const ?? -1) as number;
    if (srcIdx <= 0 || tgtIdx <= 0 || tgtIdx > K.MAX_TRAIT_SLOTS) return;

    let srcCache: TeamSpatialCache | undefined;
    let srcCi = srcIdx <= K.MAX_TRAIT_SLOTS ? goodTeamCache.idxByEnt[srcIdx] : -1;
    if (srcCi >= 0) {
        srcCache = goodTeamCache;
    } else if (srcIdx <= K.MAX_TRAIT_SLOTS) {
        srcCi = badTeamCache.idxByEnt[srcIdx];
        if (srcCi >= 0) srcCache = badTeamCache;
    }

    let tgtCache: TeamSpatialCache | undefined;
    let tgtCi = goodTeamCache.idxByEnt[tgtIdx];
    if (tgtCi >= 0) {
        tgtCache = goodTeamCache;
    } else {
        tgtCi = badTeamCache.idxByEnt[tgtIdx];
        if (tgtCi >= 0) tgtCache = badTeamCache;
    }

    const srcEnt = srcCache !== undefined ? srcCache.ent[srcCi] : (EntIndexToHScript(ev.entindex_source_const) as CDOTA_BaseNPC | undefined);
    const tgtEnt = tgtCache !== undefined ? tgtCache.ent[tgtCi] : (EntIndexToHScript(ev.entindex_target_const) as CDOTA_BaseNPC | undefined);
    if (srcEnt === undefined || srcEnt.IsNull() || tgtEnt === undefined || tgtEnt.IsNull()) return;

    const isAtk = ev.is_attack === 1 || (ev.is_attack as unknown) === true;
    const abIdx = !isAtk ? ((ev.entindex_ability_const ?? -1) as number) : -1;
    const ab = abIdx > 0 ? (EntIndexToHScript(ev.entindex_ability_const) as CDOTABaseAbility | undefined) : undefined;
    const abCaster = ab !== undefined && !ab.IsNull() ? ab.GetCaster() : undefined;
    const casterTeam = abCaster !== undefined && !abCaster.IsNull() ? abCaster.GetTeamNumber() : srcEnt.GetTeamNumber();
    if (casterTeam === tgtEnt.GetTeamNumber()) return;
    if (!srcCache) Round.actor(srcIdx);
    if (!tgtCache) Round.actor(tgtIdx);

    let sx: number;
    let sy: number;
    if (srcCache !== undefined) {
        sx = srcCache.x[srcCi];
        sy = srcCache.y[srcCi];
    } else {
        const sp = srcEnt.GetAbsOrigin();
        sx = sp.x;
        sy = sp.y;
    }
    let tx: number;
    let ty: number;
    if (tgtCache !== undefined) {
        tx = tgtCache.x[tgtCi];
        ty = tgtCache.y[tgtCi];
    } else {
        const tp = tgtEnt.GetAbsOrigin();
        tx = tp.x;
        ty = tp.y;
    }
    const dist = mathSqrt((tx - sx) * (tx - sx) + (ty - sy) * (ty - sy));
    const rawSpd = ev.move_speed ?? 0;
    const spd = rawSpd > 1 ? mathMax(250.0, rawSpd) : 900.0;
    const now = GameRules.GetGameTime();
    const eta = now + mathMin(4.0, mathMax(0.05, dist / spd));

    const tgtArmor = tgtCache !== undefined ? tgtCache.armor[tgtCi] : tgtEnt.GetPhysicalArmorValue(false);
    const tgtMr = tgtCache !== undefined ? tgtCache.mr[tgtCi] : S.baseMr;
    const dodgeable = ev.dodgeable === 1 || (ev.dodgeable as unknown) === true ? 1 : 0;

    let dmg = 0;
    let isSpell = 0;
    let reflectable = 0;
    let isStunHeavy = 0;

    if (isAtk) {
        const rawAtk = srcCache !== undefined ? srcCache.avgAtkDmg[srcCi] : mathMax(0, srcEnt.GetAverageTrueAttackDamage(undefined));
        dmg = estimateMitigatedDamage(rawAtk, "PHYSICAL", tgtArmor, tgtMr);
        if (srcIdx <= K.MAX_TRAIT_SLOTS) {
            S.unitHasLiveNokAtkTick[srcIdx] = S.unitAiTickSeq;
        }
    } else {
        isSpell = 1;
        H.ensureAiSpecsBootstrapped();
        let rawSpell = TACTICAL.projectileDamage;
        if (ab !== undefined && !ab.IsNull()) {
            const abName = getCachedAbilityName(ab);
            const abDmg = readAbilityDamage(ab, abName);
            if (abDmg > 0) {
                rawSpell = abDmg;
            } else {
                const spDmg = ab.GetSpecialValueFor("damage");
                if (spDmg > 0) {
                    rawSpell = spDmg;
                } else {
                    const tDmg = ab.GetSpecialValueFor("target_damage");
                    if (tDmg > 0) rawSpell = tDmg;
                }
            }
            const beh = getSafeBehaviorBits(ab);
            if ((beh & AbilityBehavior.UNIT_TARGET) !== 0) reflectable = 1;
            if ((S.disableByAbName !== undefined && S.disableByAbName[abName] === true) || rawSpell >= TACTICAL.heavyProjectileDamage) {
                isStunHeavy = 1;
            }
        } else {
            reflectable = 1;
        }
        dmg = estimateMitigatedDamage(rawSpell, "MAGICAL", tgtArmor, tgtMr);
    }

    const slot = S.nokCursor;
    S.nokCursor = (slot + 1) & (K.NOK_SLOTS - 1);
    const prevTgt = S.nokTargetEnt[slot];
    const nextSeq = S.nokSeqGen + 1;
    S.nokSeqGen = nextSeq;
    S.nokSeq[slot] = nextSeq;
    S.nokTargetEnt[slot] = tgtIdx;
    S.nokSourceEnt[slot] = srcIdx;
    S.nokSpawnAt[slot] = now;
    S.nokImpactAt[slot] = eta;
    S.nokDmg[slot] = dmg;
    S.nokIsSpell[slot] = isSpell;
    S.nokDodgeable[slot] = dodgeable;
    S.nokReflectable[slot] = reflectable;
    S.nokIsStunOrHeavy[slot] = isStunHeavy;

    if (S.nokGlobalStamp > 0) {
        if (prevTgt > 0 && prevTgt <= K.MAX_TRAIT_SLOTS && prevTgt !== tgtIdx) {
            recomputeNokAccForEnt(prevTgt, now);
        }
        recomputeNokAccForEnt(tgtIdx, now);
    }
}

export function onAbilityPhaseWindupObserved(caster: CDOTA_BaseNPC, ability: CDOTABaseAbility): void {
    if (!IsServer() || caster === undefined || caster.IsNull() || ability === undefined || ability.IsNull()) return;
    H.ensureAiSpecsBootstrapped();
    const abName = getCachedAbilityName(ability);
    const spec = S.dodgeHazardSpecs !== undefined ? S.dodgeHazardSpecs[abName] : undefined;
    if (spec === undefined) return;

    const now = GameRules.GetGameTime();
    const cEnt = caster.entindex() as number;
    let targetSlot = -1;
    let sameWindup = false;
    for (let h = 0; h < K.HAZARD_SLOTS; h++) {
        if (S.hazState[h] === 1 && S.hazCasterEnt[h] === cEnt && S.hazAbRef[h] === ability) {
            targetSlot = h;
            sameWindup = true;
            break;
        }
        if (targetSlot < 0 && (S.hazState[h] === 0 || S.hazImpactAt[h] <= now)) {
            targetSlot = h;
        }
    }
    if (targetSlot < 0) {
        targetSlot = S.hazCursor;
        S.hazCursor = (targetSlot + 1) & (K.HAZARD_SLOTS - 1);
    }
    H.writeHazardSlot(targetSlot, 1, abName, spec, caster, ability, now, sameWindup);
    H.recomputeActiveHazCountByTeam(now);
}

export function onAbilityFullyCastHazardObserved(caster: CDOTA_BaseNPC, ability: CDOTABaseAbility): void {
    if (!IsServer() || caster === undefined || caster.IsNull() || ability === undefined || ability.IsNull()) return;
    H.ensureAiSpecsBootstrapped();
    const now = GameRules.GetGameTime();
    const abName = getCachedAbilityName(ability);
    const cEnt = caster.entindex() as number;
    const cTeam = caster.GetTeamNumber();

    // Clear post-cast phase & move throttle immediately upon completion of non-channeled spells (incl. SUMMON_UNIT casts):
    if (
        cEnt >= 0 &&
        cEnt <= K.MAX_TRAIT_SLOTS &&
        !caster.IsChanneling() &&
        ability.GetChannelTime() <= 0 &&
        (getSafeBehaviorBits(ability) & AbilityBehavior.CHANNELLED) === 0
    ) {
        UnitStateSoA.castPhaseUntil[cEnt] = 0;
        if ((S.unitNextMoveTime[cEnt] ?? 0) > now) {
            S.unitNextMoveTime[cEnt] = now;
        }
    }

    // Dynamic spell-steal / morph refreshes cached archetype kit immediately:
    if (
        cEnt > 0 &&
        cEnt <= K.MAX_TRAIT_SLOTS &&
        (abName === "rubick_spell_steal" ||
            abName === "ot_rubick_spell_steal" ||
            abName === "morphling_replicate" ||
            abName === "ot_morphling_replicate" ||
            abName === "morphling_morph_replicate")
    ) {
        S.cachedArchKitRev[cEnt] = -1;
        S.cachedArchSpellAmpPct[cEnt] = -9999;
        S.cachedSecondaryTick[cEnt] = -999;
    }

    // 1. Dynamic terrain blockers, Arena Denial & Magnetic Field zones, and Dynamic Ward/Supernova handles:
    if (abName === "earthshaker_fissure") {
        Nav.notifyDynamicTerrainBlocker(8.2);
    } else if (abName === "tusk_ice_shards") {
        Nav.notifyDynamicTerrainBlocker(7.2);
    } else if (abName === "furion_sprout") {
        Nav.notifyDynamicTerrainBlocker(5.2);
    } else if (abName === "rattletrap_power_cogs" || abName === "ot_rattletrap_power_cogs") {
        if (abName === "rattletrap_power_cogs") {
            Nav.notifyDynamicTerrainBlocker(8.2);
        }
        H.captureSpawnedSpecialUnitsNear(caster);
    } else if (abName === "mars_arena_of_blood") {
        Nav.notifyDynamicTerrainBlocker(7.2);
    } else if (abName === "faceless_void_chronosphere") {
        const pt = ability.GetCursorPosition();
        H.registerArenaTacticalZone(1, cTeam, cEnt, caster, pt.x, pt.y, 450, 4.5, now);
    } else if (abName === "enigma_black_hole") {
        const pt = ability.GetCursorPosition();
        H.registerArenaTacticalZone(2, cTeam, cEnt, caster, pt.x, pt.y, 420, 4.0, now);
    } else if (abName === "monkey_king_wukongs_command" || abName === "ot_monkey_king_wukongs_command") {
        const pt = ability.GetCursorPosition();
        const cPos = caster.GetAbsOrigin();
        const usePt = (pt.x !== 0 || pt.y !== 0) && (pt.x - cPos.x) * (pt.x - cPos.x) + (pt.y - cPos.y) * (pt.y - cPos.y) <= 900 * 900;
        const isOtMk = abName === "ot_monkey_king_wukongs_command";
        H.registerArenaTacticalZone(isOtMk ? 5 : 3, cTeam, cEnt, caster, usePt ? pt.x : cPos.x, usePt ? pt.y : cPos.y, isOtMk ? 550 : 780, isOtMk ? 9.0 : 13.0, now);
    } else if (abName === "arc_warden_magnetic_field") {
        const pt = ability.GetCursorPosition();
        const cPos = caster.GetAbsOrigin();
        const usePt = (pt.x !== 0 || pt.y !== 0) && (pt.x - cPos.x) * (pt.x - cPos.x) + (pt.y - cPos.y) * (pt.y - cPos.y) <= 1300 * 1300;
        const mfRad = ability.GetSpecialValueFor("radius");
        H.registerArenaTacticalZone(4, cTeam, cEnt, caster, usePt ? pt.x : cPos.x, usePt ? pt.y : cPos.y, mfRad > 0 ? mfRad : 300, 6.5, now);
    } else if (abName === "ot_arc_warden_magnetic_field") {
        const tgt = ability.GetCursorTarget();
        if (tgt === undefined || tgt.IsNull() || tgt.GetTeamNumber() !== cTeam) {
            const pt = tgt !== undefined && !tgt.IsNull() ? tgt.GetAbsOrigin() : ability.GetCursorPosition();
            const cPos = caster.GetAbsOrigin();
            const usePt = (pt.x !== 0 || pt.y !== 0) && (pt.x - cPos.x) * (pt.x - cPos.x) + (pt.y - cPos.y) * (pt.y - cPos.y) <= 1300 * 1300;
            const pylonRad = ability.GetSpecialValueFor("shock_radius");
            H.registerArenaTacticalZone(5, cTeam, cEnt, caster, usePt ? pt.x : cPos.x, usePt ? pt.y : cPos.y, pylonRad > 0 ? pylonRad : 425, 9.0, now);
        }
    } else if (
        abName === "disruptor_static_storm" ||
        abName === "riki_smoke_screen" ||
        abName === "ot_legion_commander_duel" ||
        abName === "ot_abyssal_underlord_dark_portal" ||
        abName === "ot_broodmother_spin_web" ||
        abName === "ot_furion_teleportation" ||
        abName === "ot_pugna_decrepify" ||
        abName === "ot_lion_mana_drain" ||
        abName === "ot_undying_decay" ||
        abName === "ot_night_stalker_darkness" ||
        abName === "ot_wisp_overcharge" ||
        abName === "ot_dazzle_nothl_projection" ||
        abName === "ot_dark_willow_terrorize" ||
        abName === "ot_shredder_chakram" ||
        abName === "ot_ancient_apparition_ice_blast"
    ) {
        const pt = ability.GetCursorPosition();
        const zRad =
            abName === "ot_night_stalker_darkness"
                ? 550
                : abName === "ot_lion_mana_drain"
                  ? 500
                  : abName === "ot_shredder_chakram"
                    ? 300
                    : 440;
        const zDur =
            abName === "ot_night_stalker_darkness" ||
            abName === "ot_broodmother_spin_web" ||
            abName === "ot_dazzle_nothl_projection"
                ? 8.0
                : 5.5;
        H.registerArenaTacticalZone(5, cTeam, cEnt, caster, pt.x, pt.y, zRad, zDur, now);
    } else if (
        abName === "phoenix_supernova" ||
        abName === "juggernaut_healing_ward" ||
        abName === "pugna_nether_ward" ||
        abName === "undying_tombstone" ||
        abName === "shadow_shaman_mass_serpent_ward" ||
        abName === "venomancer_plague_ward" ||
        abName === "ot_centaur_stampede" ||
        abName === "ot_hoodwink_scurry" ||
        abName === "ot_brewmaster_primal_split" ||
        abName === "ot_arc_warden_tempest_double" ||
        abName === "ot_bex_howling_mass" ||
        abName === "lich_sinister_gaze" ||
        abName === "item_wraith_pact" ||
        abName === "weaver_the_swarm" ||
        abName === "grimstroke_ink_creature"
    ) {
        H.captureSpawnedSpecialUnitsNear(caster);
    }

    // 2. Upgrade matching `WINDUP` hazard to `TRAVELING_RAY` / `DELAYED_CIRCLE` (or spawn if `0` cast-point):
    const spec = S.dodgeHazardSpecs !== undefined ? S.dodgeHazardSpecs[abName] : undefined;
    let windupSlot = -1;
    for (let h = 0; h < K.HAZARD_SLOTS; h++) {
        if (S.hazState[h] === 1 && S.hazCasterEnt[h] === cEnt && S.hazAbRef[h] === ability) {
            windupSlot = h;
            break;
        }
    }
    if (spec === undefined) {
        if (windupSlot >= 0) {
            S.hazState[windupSlot] = 0;
            H.recomputeActiveHazCountByTeam(now);
        }
        return;
    }

    const hasTravelOrDelay =
        spec.speed > 0 ||
        spec.delay > 0 ||
        abName === "lina_laguna_blade" ||
        abName === "lion_finger_of_death" ||
        abName === "crystal_maiden_crystal_nova";
    if (!hasTravelOrDelay) {
        if (windupSlot >= 0) {
            S.hazState[windupSlot] = 0;
            H.recomputeActiveHazCountByTeam(now);
        }
        return;
    }

    const hadMatchingWindup = windupSlot >= 0;
    if (!hadMatchingWindup) {
        for (let h = 0; h < K.HAZARD_SLOTS; h++) {
            if (S.hazState[h] === 0 || S.hazImpactAt[h] <= now) {
                windupSlot = h;
                S.hazSpawnAt[h] = now;
                break;
            }
        }
        if (windupSlot < 0) {
            windupSlot = S.hazCursor;
            S.hazCursor = (windupSlot + 1) & (K.HAZARD_SLOTS - 1);
            S.hazSpawnAt[windupSlot] = now;
        }
    }
    H.writeHazardSlot(windupSlot, 2, abName, spec, caster, ability, now, hadMatchingWindup);
    if (
        (abName === "lina_laguna_blade" ||
            abName === "lion_finger_of_death" ||
            abName === "crystal_maiden_crystal_nova") &&
        spec.delay <= 0
    ) {
        S.hazImpactAt[windupSlot] = now + 0.25;
    }
    H.recomputeActiveHazCountByTeam(now);
}

export function registerCustomTelegraphHazard(
    sourceEnt: CDOTA_BaseNPC,
    team: DotaTeam,
    kind: number,
    cx: number,
    cy: number,
    radius: number,
    outerRange: number,
    impactAt: number,
    estDamage: number,
    appliesDisable: boolean,
    piercesBkb: boolean,
): void {
    if (!IsServer() || sourceEnt === undefined || sourceEnt.IsNull()) return;
    const now = GameRules.GetGameTime();
    let slot = -1;
    for (let h = 0; h < K.HAZARD_SLOTS; h++) {
        if (S.hazState[h] === 0 || S.hazImpactAt[h] <= now) {
            slot = h;
            break;
        }
    }
    if (slot < 0) {
        slot = S.hazCursor;
        S.hazCursor = (slot + 1) & (K.HAZARD_SLOTS - 1);
    }
    const nextHSeq = S.hazSeqGen + 1;
    S.hazSeqGen = nextHSeq;
    S.hazSeq[slot] = nextHSeq;
    S.hazState[slot] = 2;
    S.hazKind[slot] = kind;
    S.hazTeam[slot] = team;
    S.hazCasterEnt[slot] = sourceEnt.entindex() as number;
    S.hazTargetEnt[slot] = -1;
    S.hazCasterRef[slot] = sourceEnt;
    S.hazAbRef[slot] = undefined;
    S.hazStartX[slot] = cx;
    S.hazStartY[slot] = cy;
    S.hazEndX[slot] = cx;
    S.hazEndY[slot] = cy;
    S.hazDirX[slot] = 1.0;
    S.hazDirY[slot] = 0.0;
    S.hazRadius[slot] = radius;
    S.hazRange[slot] = outerRange;
    S.hazSpeed[slot] = 0.0;
    S.hazSpawnAt[slot] = now;
    S.hazCastCompleteAt[slot] = now;
    S.hazImpactAt[slot] = impactAt;
    S.hazEstDmg[slot] = estDamage;
    S.hazIsStunOrLethal[slot] = appliesDisable ? 1 : 0;
    S.hazPiercesBkb[slot] = piercesBkb ? 1 : 0;
    H.recomputeActiveHazCountByTeam(now);
}

export function getInFlightDamageOnEnt(entIdx: number, now: number): number {
    if (entIdx <= 0 || entIdx > K.MAX_TRAIT_SLOTS) return 0;
    if (S.nokGlobalStamp > 0) {
        if (S.nokAccStamp[entIdx] !== S.nokGlobalStamp) return 0;
        return S.nokAccMinImpactAt[entIdx] > now ? S.nokAccDmg[entIdx] : 0;
    }
    let sum = 0.0;
    const tgts = S.nokTargetEnt;
    const imps = S.nokImpactAt;
    const dmgs = S.nokDmg;
    for (let k = 0; k < K.NOK_SLOTS; k++) {
        if (tgts[k] === entIdx && imps[k] > now) {
            sum += dmgs[k];
        }
    }
    return sum;
}

export function getIncomingSpellAndProjBurstOnEnt(entIdx: number, now: number): number {
    if (entIdx <= 0 || entIdx > K.MAX_TRAIT_SLOTS) return 0;
    let sum = getInFlightDamageOnEnt(entIdx, now);

    let cache = goodTeamCache;
    let ci = cache.idxByEnt[entIdx];
    if (ci < 0) {
        cache = badTeamCache;
        ci = cache.idxByEnt[entIdx];
    }
    const myTeam = cache === goodTeamCache ? DotaTeam.GOODGUYS : DotaTeam.BADGUYS;
    const enemyHazSlot = myTeam === DotaTeam.GOODGUYS ? 1 : 0;
    if (S.nokGlobalStamp > 0 && S.activeHazCountByTeam[enemyHazSlot] <= 0) {
        return sum;
    }
    const ux = ci >= 0 ? cache.x[ci] : 0;
    const uy = ci >= 0 ? cache.y[ci] : 0;
    const pad = ci >= 0 ? cache.padHull[ci] : 24;

    for (let h = 0; h < K.HAZARD_SLOTS; h++) {
        if (S.hazState[h] === 0 || S.hazTeam[h] === myTeam || S.hazImpactAt[h] <= now || S.hazImpactAt[h] - now > 1.6) {
            continue;
        }
        const kind = S.hazKind[h];
        if (kind === 3) {
            if (S.hazTargetEnt[h] === entIdx) sum += S.hazEstDmg[h] * 0.78;
        } else if (ci >= 0) {
            if (kind === 0) {
                const rx = ux - S.hazStartX[h];
                const ry = uy - S.hazStartY[h];
                const proj = rx * S.hazDirX[h] + ry * S.hazDirY[h];
                const perp = mathAbs(rx * S.hazDirY[h] - ry * S.hazDirX[h]);
                if (proj >= -pad && proj <= S.hazRange[h] + pad && perp <= S.hazRadius[h] + pad + 20.0) {
                    sum += S.hazEstDmg[h] * 0.78;
                }
            } else {
                const cx = kind === 1 ? S.hazEndX[h] : S.hazStartX[h];
                const cy = kind === 1 ? S.hazEndY[h] : S.hazStartY[h];
                const dSq = (ux - cx) * (ux - cx) + (uy - cy) * (uy - cy);
                const hitR = S.hazRadius[h] + pad + 20.0;
                if (dSq <= hitR * hitR) {
                    if (kind === 2 && S.hazState[h] === 2 && S.hazSpeed[h] > 0) {
                        const waveFront = (now - S.hazCastCompleteAt[h]) * S.hazSpeed[h];
                        if (waveFront > mathSqrt(dSq) + pad + 36.0) continue;
                    }
                    sum += S.hazEstDmg[h] * 0.78;
                }
            }
        }
    }
    return sum;
}

export function getIncomingBurstOnEnt(entIdx: number, now: number): number {
    if (entIdx <= 0 || entIdx > K.MAX_TRAIT_SLOTS) return 0;
    let sum = getIncomingSpellAndProjBurstOnEnt(entIdx, now);
    let cache = goodTeamCache;
    let ci = cache.idxByEnt[entIdx];
    if (ci < 0) {
        cache = badTeamCache;
        ci = cache.idxByEnt[entIdx];
    }
    if (ci >= 0) sum += cache.estIncomingDmg[ci] * 0.5;
    return sum;
}

export function hasImminentStunOnUnit(uKey: number, now: number): boolean {
    if (uKey <= 0 || uKey > K.MAX_TRAIT_SLOTS) return false;
    const needNokScan =
        S.nokGlobalStamp <= 0 || (S.nokAccStamp[uKey] === S.nokGlobalStamp && (S.nokAccFlags[uKey] & 8) !== 0);
    if (needNokScan) {
        for (let k = 0; k < K.NOK_SLOTS; k++) {
            if (S.nokTargetEnt[k] === uKey && S.nokIsStunOrHeavy[k] === 1) {
                const dt = S.nokImpactAt[k] - now;
                if (dt > 0.0 && dt <= 0.55) return true;
            }
        }
    }

    let cache = goodTeamCache;
    let ci = cache.idxByEnt[uKey];
    if (ci < 0) {
        cache = badTeamCache;
        ci = cache.idxByEnt[uKey];
    }
    const myTeam = cache === goodTeamCache ? DotaTeam.GOODGUYS : DotaTeam.BADGUYS;
    const enemyHazSlot = myTeam === DotaTeam.GOODGUYS ? 1 : 0;
    if (S.nokGlobalStamp > 0 && S.activeHazCountByTeam[enemyHazSlot] <= 0) return false;

    const ux = ci >= 0 ? cache.x[ci] : 0;
    const uy = ci >= 0 ? cache.y[ci] : 0;
    const pad = ci >= 0 ? cache.padHull[ci] : 24;
    for (let h = 0; h < K.HAZARD_SLOTS; h++) {
        if (S.hazState[h] === 0 || S.hazTeam[h] === myTeam || S.hazIsStunOrLethal[h] !== 1 || S.hazImpactAt[h] <= now) {
            continue;
        }
        const kind = S.hazKind[h];
        if (kind === 3) {
            if (S.hazTargetEnt[h] === uKey && S.hazImpactAt[h] - now <= 0.55) return true;
        } else if (ci >= 0) {
            if (kind === 0) {
                const rx = ux - S.hazStartX[h];
                const ry = uy - S.hazStartY[h];
                const proj = rx * S.hazDirX[h] + ry * S.hazDirY[h];
                const perp = mathAbs(rx * S.hazDirY[h] - ry * S.hazDirX[h]);
                if (proj >= -pad && proj <= S.hazRange[h] + pad && perp <= S.hazRadius[h] + pad + 20.0) {
                    const spd = S.hazSpeed[h];
                    const dt =
                        S.hazState[h] === 1
                            ? mathMax(0.01, S.hazCastCompleteAt[h] - now) + (spd > 0 ? mathMax(0, proj) / spd : 0)
                            : spd > 0
                              ? mathMax(0.01, (proj - mathMax(0, (now - S.hazCastCompleteAt[h]) * spd)) / spd)
                              : S.hazImpactAt[h] - now;
                    if (dt > 0.0 && dt <= 0.55) return true;
                }
            } else {
                const cx = kind === 1 ? S.hazEndX[h] : S.hazStartX[h];
                const cy = kind === 1 ? S.hazEndY[h] : S.hazStartY[h];
                const dSq = (ux - cx) * (ux - cx) + (uy - cy) * (uy - cy);
                const hitR = S.hazRadius[h] + pad + 20.0;
                if (dSq <= hitR * hitR) {
                    const spd = S.hazSpeed[h];
                    let dt = S.hazImpactAt[h] - now;
                    if (kind === 2 && spd > 0) {
                        const dist = mathSqrt(dSq);
                        if (S.hazState[h] === 2) {
                            const waveFront = mathMax(0, (now - S.hazCastCompleteAt[h]) * spd);
                            if (waveFront > dist + pad + 36.0) continue;
                            dt = mathMax(0.01, (dist - waveFront) / spd);
                        } else {
                            dt = mathMax(0.01, S.hazCastCompleteAt[h] - now) + dist / spd;
                        }
                    }
                    if (dt > 0.0 && dt <= 0.55) return true;
                }
            }
        }
    }
    return false;
}

export function computeProjected12sSpikeOnUnit(
    uKey: number,
    myCache: TeamSpatialCache,
    myCi: number,
    now: number,
): number {
    if (uKey <= 0 || uKey > K.MAX_TRAIT_SLOTS) return 0.0;
    const burst = getIncomingSpellAndProjBurstOnEnt(uKey, now);
    const dps15 = myCi >= 0 && myCi < myCache.count ? (myCache.focusDps15s[myCi] ?? 0.0) : 0.0;
    const stunMult = hasImminentStunOnUnit(uKey, now) ? 1.35 : 1.0;
    return burst + 0.80 * dps15 * stunMult;
}

function isPointInsideEnemyDeniedZone(px: number, py: number, myTeam: DotaTeam, now: number): boolean {
    for (let z = 0; z < K.ARENA_ZONE_SLOTS; z++) {
        const zk = S.zoneKind[z];
        if ((zk === 1 || zk === 2 || zk === 3 || zk === 5) && S.zoneTeam[z] !== myTeam && S.zoneExpiresAt[z] > now) {
            const dx = px - S.zoneX[z];
            const dy = py - S.zoneY[z];
            const checkR = S.zoneRadius[z] + 24.0;
            if (dx * dx + dy * dy <= checkR * checkR) return true;
        }
    }
    const enemyHazSlot = myTeam === DotaTeam.GOODGUYS ? 1 : 0;
    if (S.nokGlobalStamp <= 0 || S.activeHazCountByTeam[enemyHazSlot] > 0) {
        for (let h = 0; h < K.HAZARD_SLOTS; h++) {
            if (S.hazState[h] === 0 || S.hazKind[h] !== 1 || S.hazTeam[h] === myTeam || S.hazImpactAt[h] <= now) {
                continue;
            }
            const dx = px - S.hazEndX[h];
            const dy = py - S.hazEndY[h];
            const checkR = S.hazRadius[h] + 24.0;
            if (dx * dx + dy * dy <= checkR * checkR) return true;
        }
    }
    return false;
}

export function trySampleSummonAoeEscape(
    ux: number,
    uy: number,
    uIdx: number,
    myTeam: DotaTeam,
    now: number,
): boolean {
    let hit = false;
    let cx = 0.0;
    let cy = 0.0;
    let rad = 0.0;

    for (let z = 0; z < K.ARENA_ZONE_SLOTS; z++) {
        const zk = S.zoneKind[z];
        if ((zk === 1 || zk === 2 || zk === 5) && S.zoneTeam[z] !== myTeam && S.zoneExpiresAt[z] > now) {
            const zx = S.zoneX[z];
            const zy = S.zoneY[z];
            const zr = S.zoneRadius[z];
            const checkR = zr + 24.0;
            if ((ux - zx) * (ux - zx) + (uy - zy) * (uy - zy) <= checkR * checkR) {
                hit = true;
                cx = zx;
                cy = zy;
                rad = zr;
                break;
            }
        }
    }
    if (!hit) {
        const enemyHazSlot = myTeam === DotaTeam.GOODGUYS ? 1 : 0;
        if (S.nokGlobalStamp <= 0 || S.activeHazCountByTeam[enemyHazSlot] > 0) {
            for (let h = 0; h < K.HAZARD_SLOTS; h++) {
                if (S.hazState[h] === 0 || S.hazKind[h] !== 1 || S.hazTeam[h] === myTeam || S.hazImpactAt[h] <= now) {
                    continue;
                }
                const hx = S.hazEndX[h];
                const hy = S.hazEndY[h];
                const hr = S.hazRadius[h];
                const checkR = hr + 24.0;
                if ((ux - hx) * (ux - hx) + (uy - hy) * (uy - hy) <= checkR * checkR) {
                    hit = true;
                    cx = hx;
                    cy = hy;
                    rad = hr;
                    break;
                }
            }
        }
    }
    if (!hit) return false;

    const baseAng = mathAbs(ux - cx) + mathAbs(uy - cy) > 4.0 ? math.atan2(uy - cy, ux - cx) : (uIdx % 12) * 0.5236;
    const fanAng = baseAng + 0.35 * ((uIdx % 5) - 2);
    const escR = rad + 70.0;
    for (let attempt = 0; attempt < 3; attempt++) {
        const ang = attempt === 0 ? fanAng : attempt === 1 ? fanAng + 0.65 : fanAng - 0.65;
        const ex = clampUnitArenaX(cx + math.cos(ang) * escR);
        const ey = clampUnitArenaY(cy + math.sin(ang) * escR);
        if (Nav.getArenaCellWalkFlag(ex, ey) === 1) {
            S.summonEscX = ex;
            S.summonEscY = ey;
            return true;
        }
    }
    S.summonEscX = clampUnitArenaX(cx + math.cos(fanAng) * escR);
    S.summonEscY = clampUnitArenaY(cy + math.sin(fanAng) * escR);
    return true;
}

export function getSummonEscapeX(): number {
    return S.summonEscX;
}

export function getSummonEscapeY(): number {
    return S.summonEscY;
}

export function getIncomingImpactEtaOnEnt(entIdx: number, now: number): number {
    if (entIdx <= 0 || entIdx > K.MAX_TRAIT_SLOTS) return 999.0;
    let bestEta = 999.0;
    if (S.nokGlobalStamp > 0) {
        if (S.nokAccStamp[entIdx] === S.nokGlobalStamp && (S.nokAccFlags[entIdx] & 1) !== 0) {
            const dt = S.nokAccMinImpactAt[entIdx] - now;
            if (dt > 0 && dt < bestEta) bestEta = dt;
        }
    } else {
        for (let k = 0; k < K.NOK_SLOTS; k++) {
            if (S.nokTargetEnt[k] === entIdx && S.nokImpactAt[k] > now) {
                const dt = S.nokImpactAt[k] - now;
                if (dt < bestEta) bestEta = dt;
            }
        }
    }
    let cache = goodTeamCache;
    let ci = cache.idxByEnt[entIdx];
    if (ci < 0) {
        cache = badTeamCache;
        ci = cache.idxByEnt[entIdx];
    }
    const myTeam = cache === goodTeamCache ? DotaTeam.GOODGUYS : DotaTeam.BADGUYS;
    const enemyHazSlot = myTeam === DotaTeam.GOODGUYS ? 1 : 0;
    if (S.nokGlobalStamp > 0 && S.activeHazCountByTeam[enemyHazSlot] <= 0) {
        return bestEta < 999.0 ? mathMax(0.01, bestEta) : 999.0;
    }
    for (let h = 0; h < K.HAZARD_SLOTS; h++) {
        if (S.hazState[h] === 0 || S.hazTeam[h] === myTeam || S.hazImpactAt[h] <= now) continue;
        const kind = S.hazKind[h];
        if (kind === 3 && S.hazTargetEnt[h] === entIdx) {
            const dt = S.hazImpactAt[h] - now;
            if (dt < bestEta) bestEta = dt;
        } else if (ci >= 0 && kind !== 3) {
            const ux = cache.x[ci];
            const uy = cache.y[ci];
            const pad = cache.padHull[ci];
            if (kind === 0) {
                const rx = ux - S.hazStartX[h];
                const ry = uy - S.hazStartY[h];
                const proj = rx * S.hazDirX[h] + ry * S.hazDirY[h];
                const perp = mathAbs(rx * S.hazDirY[h] - ry * S.hazDirX[h]);
                if (proj >= -pad && proj <= S.hazRange[h] + pad && perp <= S.hazRadius[h] + pad + 20.0) {
                    const spd = S.hazSpeed[h];
                    const dt = S.hazState[h] === 1
                        ? mathMax(0.01, S.hazCastCompleteAt[h] - now) + (spd > 0 ? mathMax(0, proj) / spd : 0)
                        : spd > 0
                          ? mathMax(0.01, (proj - mathMax(0, (now - S.hazCastCompleteAt[h]) * spd)) / spd)
                          : S.hazImpactAt[h] - now;
                    if (dt > 0 && dt < bestEta) bestEta = dt;
                }
            } else {
                const cx = kind === 1 ? S.hazEndX[h] : S.hazStartX[h];
                const cy = kind === 1 ? S.hazEndY[h] : S.hazStartY[h];
                const dSq = (ux - cx) * (ux - cx) + (uy - cy) * (uy - cy);
                const hitR = S.hazRadius[h] + pad + 20.0;
                if (dSq <= hitR * hitR) {
                    const spd = S.hazSpeed[h];
                    let dt: number;
                    if (kind === 2 && spd > 0) {
                        const dist = mathSqrt(dSq);
                        if (S.hazState[h] === 2) {
                            const waveFront = mathMax(0, (now - S.hazCastCompleteAt[h]) * spd);
                            if (waveFront > dist + pad + 36.0) continue;
                            dt = mathMax(0.01, (dist - waveFront) / spd);
                        } else {
                            dt = mathMax(0.01, S.hazCastCompleteAt[h] - now) + dist / spd;
                        }
                    } else {
                        dt = S.hazImpactAt[h] - now;
                    }
                    if (dt < bestEta) bestEta = dt;
                }
            }
        }
    }
    return bestEta < 999.0 ? mathMax(0.01, bestEta) : 999.0;
}

export function getPostBanishWakeTimeOnEnt(entIdx: number, now: number): number {
    if (entIdx <= 0 || entIdx > K.MAX_TRAIT_SLOTS) return 0;
    const w = S.postBanishWakeAt[entIdx] ?? 0;
    if (w <= now) {
        if (w > 0) S.postBanishWakeAt[entIdx] = 0;
        return 0;
    }
    return w;
}

export function setPostBanishWakeTimeOnEnt(
    entIdx: number,
    wakeAt: number,
    team?: DotaTeam,
    x?: number,
    y?: number,
    z?: number,
    armAt?: number,
    ent?: CDOTA_BaseNPC,
): void {
    if (!IsServer() || entIdx <= 0 || entIdx > K.MAX_TRAIT_SLOTS) return;
    Round.actor(entIdx);
    S.postBanishWakeAt[entIdx] = wakeAt;
    if (team === undefined || x === undefined || y === undefined || z === undefined) return;
    const now = S.lastTickNow > 0 ? S.lastTickNow : GameRules.GetGameTime();
    let slot = -1;
    let wasOccupied = false;
    for (let w = 0; w < K.WAKE_ANCHOR_SLOTS; w++) {
        const curEnt = S.wakeAnchorEnt[w];
        if (curEnt === entIdx) {
            slot = w;
            wasOccupied = true;
            break;
        }
        if (slot < 0 && (curEnt <= 0 || S.wakeAnchorAt[w] <= now)) {
            slot = w;
            wasOccupied = curEnt > 0;
        }
    }
    if (slot < 0) {
        slot = S.wakeAnchorCursor;
        S.wakeAnchorCursor = (slot + 1) & (K.WAKE_ANCHOR_SLOTS - 1);
        wasOccupied = S.wakeAnchorEnt[slot] > 0;
    }
    S.wakeAnchorEnt[slot] = entIdx;
    S.wakeAnchorTeam[slot] = team;
    S.wakeAnchorX[slot] = x;
    S.wakeAnchorY[slot] = y;
    S.wakeAnchorZ[slot] = z;
    S.wakeAnchorAt[slot] = wakeAt;
    S.wakeAnchorArmAt[slot] = armAt ?? now;
    S.wakeAnchorRef[slot] = ent;
    if (!wasOccupied) {
        S.wakeAnchorActiveCount += 1;
    }
}

export function hasActiveEnemyPostBanishWake(casterTeam: DotaTeam, now: number): boolean {
    if (S.wakeAnchorActiveCount <= 0) {
        return false;
    }
    for (let w = 0; w < K.WAKE_ANCHOR_SLOTS; w++) {
        const eIdx = S.wakeAnchorEnt[w];
        if (eIdx <= 0) continue;
        const wakeAt = S.wakeAnchorAt[w];
        const ent = S.wakeAnchorRef[w];
        const expired =
            wakeAt <= now ||
            (ent !== undefined &&
                (ent.IsNull() ||
                    !ent.IsAlive() ||
                    (now >= S.wakeAnchorArmAt[w] && !ent.IsOutOfGame() && !ent.IsInvulnerable() && !ent.IsUnselectable())));
        if (expired) {
            S.wakeAnchorEnt[w] = -1;
            S.wakeAnchorAt[w] = 0;
            S.wakeAnchorArmAt[w] = 0;
            S.wakeAnchorRef[w] = undefined;
            S.wakeAnchorActiveCount = mathMax(0, S.wakeAnchorActiveCount - 1);
            if (eIdx <= K.MAX_TRAIT_SLOTS && S.postBanishWakeAt[eIdx] === wakeAt) {
                S.postBanishWakeAt[eIdx] = 0;
            }
            continue;
        }
        if (S.wakeAnchorTeam[w] !== casterTeam) {
            return true;
        }
    }
    return false;
}

export function queryEnemyPostBanishWakeSync(
    casterTeam: DotaTeam,
    ux: number,
    uy: number,
    maxRange: number,
    delay: number,
    now: number,
): { readonly status: 0 | 1 | 2; readonly x: number; readonly y: number; readonly z: number } {
    const out = S.outWakeAnchor;
    out.status = 0;
    if (S.wakeAnchorActiveCount <= 0) {
        return out;
    }
    const maxRSq = maxRange * maxRange;
    let hasPending = false;
    for (let w = 0; w < K.WAKE_ANCHOR_SLOTS; w++) {
        const eIdx = S.wakeAnchorEnt[w];
        if (eIdx <= 0) continue;
        const wakeAt = S.wakeAnchorAt[w];
        const ent = S.wakeAnchorRef[w];
        const expired =
            wakeAt <= now ||
            (ent !== undefined &&
                (ent.IsNull() ||
                    !ent.IsAlive() ||
                    (now >= S.wakeAnchorArmAt[w] && !ent.IsOutOfGame() && !ent.IsInvulnerable() && !ent.IsUnselectable())));
        if (expired) {
            S.wakeAnchorEnt[w] = -1;
            S.wakeAnchorAt[w] = 0;
            S.wakeAnchorArmAt[w] = 0;
            S.wakeAnchorRef[w] = undefined;
            S.wakeAnchorActiveCount = mathMax(0, S.wakeAnchorActiveCount - 1);
            if (eIdx <= K.MAX_TRAIT_SLOTS && S.postBanishWakeAt[eIdx] === wakeAt) {
                S.postBanishWakeAt[eIdx] = 0;
            }
            continue;
        }
        if (S.wakeAnchorTeam[w] === casterTeam) continue;
        const ax = S.wakeAnchorX[w];
        const ay = S.wakeAnchorY[w];
        const dx = ax - ux;
        const dy = ay - uy;
        if (dx * dx + dy * dy > maxRSq) continue;
        hasPending = true;
        if (mathAbs(wakeAt - now - delay) <= 0.16) {
            out.status = 2;
            out.x = ax;
            out.y = ay;
            out.z = S.wakeAnchorZ[w];
            return out;
        }
    }
    if (hasPending) {
        out.status = 1;
    }
    return out;
}

export function getTeamPowerSpikeMode(myTeam: DotaTeam): 0 | 1 | 2 {
    const tSlot: 0 | 1 = myTeam === DotaTeam.BADGUYS ? 1 : 0;
    if (S.teamEnemySpikeActive[tSlot] === 1) return 1;
    if (S.lastTickNow > 0 && S.lastTickNow < S.teamPunishUntil[tSlot]) return 2;
    return 0;
}

export function getEffManaCost(ab: CDOTABaseAbility): number {
    return mathMax(0, ab.GetEffectiveManaCost(-1));
}

export function shouldAllInSupernovaEgg(myTeam: DotaTeam): boolean {
    const tSlot: 0 | 1 = myTeam === DotaTeam.BADGUYS ? 1 : 0;
    return S.teamEggAllIn[tSlot];
}

export function getAllInEggDistSq(myTeam: DotaTeam, x: number, y: number): number {
    const tSlot: 0 | 1 = myTeam === DotaTeam.BADGUYS ? 1 : 0;
    if (!S.teamEggAllIn[tSlot]) return 1e15;
    const dx = x - S.teamEggX[tSlot];
    const dy = y - S.teamEggY[tSlot];
    return dx * dx + dy * dy;
}

export function pruneHazardsAndZonesTick(now: number): void {
    const tickSeq = S.unitAiTickSeq;
    if (tickSeq > 0 && S.hazPrunedTickSeq === tickSeq) return;
    S.hazPrunedTickSeq = tickSeq;
    const gStamp = tickSeq > 0 ? tickSeq : 1;
    S.nokGlobalStamp = gStamp;

    // 0. Prune expired, disjointed, banished, invisible, or futile `NOK` tracking projectiles & build `O(1)` `nokAcc*`:
    for (let k = 0; k < K.NOK_SLOTS; k++) {
        const tEnt = S.nokTargetEnt[k];
        if (tEnt <= 0) continue;
        if (S.nokImpactAt[k] <= now || tEnt > K.MAX_TRAIT_SLOTS) {
            S.nokTargetEnt[k] = -1;
            continue;
        }
        let tCache = goodTeamCache;
        let tCi = tCache.idxByEnt[tEnt];
        if (tCi < 0) {
            tCache = badTeamCache;
            tCi = tCache.idxByEnt[tEnt];
        }
        if (tCi < 0) {
            // Target died, banished (`Astral`/`Disruption`/`Phase Shift`/`Sleight`/`Cyclone`), or went `Invulnerable`:
            S.nokTargetEnt[k] = -1;
            continue;
        }
        const tObj = tCache.ent[tCi];
        if (tObj === undefined || tObj.IsNull()) {
            S.nokTargetEnt[k] = -1;
            continue;
        }
        if (S.nokDodgeable[k] === 1 && tObj.IsInvisible()) {
            S.nokTargetEnt[k] = -1;
            continue;
        }
        const dFlags = getTargetDefenseFlags(tCache, tCi);
        const futileMask =
            TargetDefenseFlag.BORROWED_TIME | TargetDefenseFlag.AEON_DISK | TargetDefenseFlag.WRAITH_GHOST;
        if ((dFlags & futileMask) !== 0) {
            S.nokTargetEnt[k] = -1;
            continue;
        }
        if (S.nokIsSpell[k] === 0) {
            if ((dFlags & TargetDefenseFlag.ETHEREAL_GHOST) !== 0) {
                S.nokTargetEnt[k] = -1;
                continue;
            }
            const sEnt = S.nokSourceEnt[k];
            if (sEnt > 0 && sEnt <= K.MAX_TRAIT_SLOTS) {
                S.unitHasLiveNokAtkTick[sEnt] = tickSeq;
            }
        } else if ((dFlags & TargetDefenseFlag.MAGIC_IMMUNE) !== 0) {
            S.nokTargetEnt[k] = -1;
            continue;
        }

        const kDmg = S.nokDmg[k];
        const kImp = S.nokImpactAt[k];
        let flags = 1;
        if (S.nokDodgeable[k] === 1 && (S.nokIsSpell[k] === 1 || kDmg >= TACTICAL.dodgeDamage)) flags |= 2;
        if (S.nokReflectable[k] === 1) flags |= 4;
        if (S.nokIsStunOrHeavy[k] === 1) flags |= 8;
        if (S.nokAccStamp[tEnt] !== gStamp) {
            S.nokAccStamp[tEnt] = gStamp;
            S.nokAccDmg[tEnt] = kDmg;
            S.nokAccMinImpactAt[tEnt] = kImp;
            S.nokAccFlags[tEnt] = flags;
        } else {
            S.nokAccDmg[tEnt] += kDmg;
            if (kImp < S.nokAccMinImpactAt[tEnt]) S.nokAccMinImpactAt[tEnt] = kImp;
            S.nokAccFlags[tEnt] |= flags;
        }
    }

    // 1. Validate `WINDUP` hazards via `ab.IsInAbilityPhase()` for instant fake-cast abort & count active team hazards:
    let hazGood = 0;
    let hazBad = 0;
    for (let h = 0; h < K.HAZARD_SLOTS; h++) {
        const st = S.hazState[h];
        if (st === 0) continue;
        const hKind = S.hazKind[h];
        const isCustomThinkerHaz = st === 2 && hKind === 1 && S.hazAbRef[h] === undefined;
        const expirePad = isCustomThinkerHaz ? 0.10 : 0.06;
        if (now > S.hazImpactAt[h] + expirePad) {
            S.hazState[h] = 0;
            S.hazCasterRef[h] = undefined;
            S.hazAbRef[h] = undefined;
            continue;
        }
        if (isCustomThinkerHaz) {
            const c = S.hazCasterRef[h];
            if (c === undefined || c.IsNull()) {
                S.hazState[h] = 0;
                S.hazCasterRef[h] = undefined;
                S.hazAbRef[h] = undefined;
                continue;
            }
        }
        if (st === 1) {
            const c = S.hazCasterRef[h];
            const ab = S.hazAbRef[h];
            if (
                c === undefined ||
                c.IsNull() ||
                !c.IsAlive() ||
                c.IsStunned() ||
                c.IsHexed() ||
                c.IsSilenced() ||
                ab === undefined ||
                ab.IsNull() ||
                !ab.IsInAbilityPhase()
            ) {
                S.hazState[h] = 0;
                S.hazCasterRef[h] = undefined;
                S.hazAbRef[h] = undefined;
                continue;
            }
            if (S.hazKind[h] === 3 && S.hazTargetEnt[h] > 0 && S.hazTargetEnt[h] <= K.MAX_TRAIT_SLOTS) {
                const tIdxG = goodTeamCache.idxByEnt[S.hazTargetEnt[h]];
                if (tIdxG >= 0) {
                    S.hazEndX[h] = goodTeamCache.x[tIdxG];
                    S.hazEndY[h] = goodTeamCache.y[tIdxG];
                } else {
                    const tIdxB = badTeamCache.idxByEnt[S.hazTargetEnt[h]];
                    if (tIdxB >= 0) {
                        S.hazEndX[h] = badTeamCache.x[tIdxB];
                        S.hazEndY[h] = badTeamCache.y[tIdxB];
                    }
                }
            }
        }
        const hTeam = S.hazTeam[h];
        if (hTeam === DotaTeam.GOODGUYS) hazGood += 1;
        else if (hTeam === DotaTeam.BADGUYS) hazBad += 1;
    }
    S.activeHazCountByTeam[0] = hazGood;
    S.activeHazCountByTeam[1] = hazBad;

    // 2. Expire Arena Zones early if `Black Hole` channel canceled or `Monkey King` left `780u` ring:
    for (let z = 0; z < K.ARENA_ZONE_SLOTS; z++) {
        const zk = S.zoneKind[z];
        if (zk === 0) continue;
        if (now >= S.zoneExpiresAt[z]) {
            S.zoneKind[z] = 0;
            S.zoneCasterRef[z] = undefined;
            continue;
        }
        const c = S.zoneCasterRef[z];
        if (zk === 2) {
            if (c === undefined || c.IsNull() || !c.IsAlive() || !c.IsChanneling()) {
                S.zoneKind[z] = 0;
                S.zoneCasterRef[z] = undefined;
            }
        } else if (zk === 3) {
            if (c === undefined || c.IsNull() || !c.IsAlive()) {
                S.zoneKind[z] = 0;
                S.zoneCasterRef[z] = undefined;
            } else {
                const cEnt = S.zoneCasterEnt[z];
                let cx = 0;
                let cy = 0;
                const gCi = cEnt >= 0 && cEnt <= K.MAX_TRAIT_SLOTS ? goodTeamCache.idxByEnt[cEnt] : -1;
                if (gCi >= 0) {
                    cx = goodTeamCache.x[gCi];
                    cy = goodTeamCache.y[gCi];
                } else {
                    const bCi = cEnt >= 0 && cEnt <= K.MAX_TRAIT_SLOTS ? badTeamCache.idxByEnt[cEnt] : -1;
                    if (bCi >= 0) {
                        cx = badTeamCache.x[bCi];
                        cy = badTeamCache.y[bCi];
                    } else {
                        const cp = c.GetAbsOrigin();
                        cx = cp.x;
                        cy = cp.y;
                    }
                }
                const dx = cx - S.zoneX[z];
                const dy = cy - S.zoneY[z];
                const exitR = S.zoneRadius[z] + 40.0;
                if (dx * dx + dy * dy > exitR * exitR) {
                    S.zoneKind[z] = 0;
                    S.zoneCasterRef[z] = undefined;
                }
            }
        }
    }
}

function hasPlainCreepMod(ent: CDOTA_BaseNPC): boolean {
    return (
        ent.HasModifier("modifier_ot_creep_combat_tuning") ||
        ent.HasModifier("modifier_ot_creep_combat_tuning_range") ||
        ent.HasModifier("modifier_ot_neutral_overdrive") ||
        ent.HasModifier("modifier_ot_neutral_overdrive_ranged")
    );
}

export function getTargetDefenseFlags(cache: TeamSpatialCache, ci: number): number {
    if (ci < 0 || ci >= cache.count) return 0;
    const tickSeq = S.unitAiTickSeq;
    if (cache.defenseStamp[ci] === tickSeq) {
        return cache.defenseFlags[ci];
    }
    const u = cache.ent[ci];
    const eIdx = cache.entIdx[ci];
    const inBounds = eIdx >= 0 && eIdx <= K.MAX_TRAIT_SLOTS;
    const isPriority = cache.isPriorityCaster[ci];
    const hasInv =
        inBounds && (S.cachedStaticHull[eIdx] ?? -1) >= 0
            ? S.cachedStaticHasInv[eIdx] === 1
            : u !== undefined && !u.IsNull() && u.HasInventory();

    // Throttle non-priority, inventory-less creep `defenseFlags` refresh to every `2` ticks (`0.20s`),
    // while keeping live `IsCooldownReady()` every tick for `hasInv` units!
    if (!isPriority && !hasInv && inBounds) {
        const prevStamp = S.unitDefStamp[eIdx] ?? -999;
        if (prevStamp >= 0 && tickSeq >= prevStamp && tickSeq - prevStamp < 2) {
            const cachedFlags = S.unitDefFlags[eIdx] ?? 0;
            cache.defenseFlags[ci] = cachedFlags;
            cache.defenseStamp[ci] = tickSeq;
            return cachedFlags;
        }
    }

    let flags = 0;
    if (u !== undefined && !u.IsNull()) {
        const specKind = inBounds ? (S.cachedStaticSpecialKind[eIdx] ?? 0) : 0;
        if (specKind === 2) {
            flags |= TargetDefenseFlag.SUPERNOVA_EGG;
        } else if (specKind === 1 || specKind === 3) {
            flags |= TargetDefenseFlag.PRIORITY_WARD;
        }
        if (inBounds ? S.cachedStaticIllusion[eIdx] === 1 : u.IsIllusion()) {
            flags |= TargetDefenseFlag.ILLUSION;
        }
        if (inBounds && S.cachedStaticManaShield[eIdx] === 1) {
            flags |= TargetDefenseFlag.MANA_SHIELD;
        }

        const isDebuffOrMagImmune = u.IsDebuffImmune() || u.IsMagicImmune();
        const isAtkImmune = cache.isAtkImmune[ci];
        if (isDebuffOrMagImmune) {
            flags |= TargetDefenseFlag.MAGIC_IMMUNE;
        }
        if (isAtkImmune) {
            flags |= TargetDefenseFlag.ETHEREAL_GHOST;
        }

        // Exact pigeonhole fast-path for plain enemy creeps & Boss retinues: skip `20+` C++ `HasModifier` probes!
        const modCnt = !isPriority && !hasInv && !isDebuffOrMagImmune && !isAtkImmune ? u.GetModifierCount() : 99;
        const skipModProbes =
            modCnt === 0 ||
            (modCnt === 1 && hasPlainCreepMod(u)) ||
            (modCnt === 2 &&
                hasPlainCreepMod(u) &&
                (u.HasModifier("modifier_phased") || u.HasModifier("modifier_ot_ambush_shroud")));

        if (!skipModProbes) {
            if (u.HasModifier("modifier_item_lotus_orb_active")) {
                flags |= TargetDefenseFlag.LOTUS;
            }
            if (u.HasModifier("modifier_item_sphere_target")) {
                flags |= TargetDefenseFlag.LINKENS;
            }
            if (u.HasModifier("modifier_winter_wyvern_winters_curse_aura") || u.HasModifier("modifier_winter_wyvern_winters_curse")) {
                flags |= TargetDefenseFlag.WINTERS_CURSE;
            }
            if (
                u.HasModifier("modifier_dazzle_shallow_grave") ||
                u.HasModifier("modifier_oracle_false_promise_timer")
            ) {
                flags |= TargetDefenseFlag.CHEAT_DEATH_1HP;
            }
            if (u.HasModifier("modifier_ot_prismatic_carapace")) {
                flags |= TargetDefenseFlag.SPIKED_CARAPACE;
            }
            if (u.HasModifier("mod_ot_u_wraith_soul_form")) {
                flags |= TargetDefenseFlag.WRAITH_GHOST;
            }
            if (
                u.HasModifier("modifier_ot_tw_solar_crest_ally") ||
                u.HasModifier("modifier_ot_tw_solar_ally") ||
                u.HasModifier("modifier_item_solar_crest_armor_addition") ||
                u.HasModifier("modifier_ot_tw_crimson_guard_active") ||
                u.HasModifier("modifier_item_crimson_guard_extra") ||
                u.HasModifier("modifier_ot_tw_pipe_barrier") ||
                u.HasModifier("modifier_item_pipe_barrier")
            ) {
                flags |= TargetDefenseFlag.SOLAR_BARRIER;
            }
            if (isPriority || hasInv) {
                if (
                    !isDebuffOrMagImmune &&
                    (u.HasModifier("modifier_ot_tw_bkb_avatar") || u.HasModifier("mod_ot_u_bkb_empower"))
                ) {
                    flags |= TargetDefenseFlag.MAGIC_IMMUNE;
                }
                if (hasInv) {
                    // Mirror Shield publishes readiness only when the earned charge changes.
                    if (hasUnitFlag2(eIdx, UnitFlag2.MIRROR_BLOCK_READY) && !u.IsMuted() && !u.PassivesDisabled()) {
                        flags |= TargetDefenseFlag.LINKENS | TargetDefenseFlag.LOTUS | TargetDefenseFlag.MIRROR_SHIELD;
                    } else if (u.HasModifier("modifier_ot_tw_sphere_passive") || u.HasModifier("modifier_item_sphere")) {
                        for (let s = 0; s < ACTIVE_ITEM_SLOTS.length; s++) {
                            const it = u.GetItemInSlot(ACTIVE_ITEM_SLOTS[s]);
                            if (!it || it.IsNull()) continue;
                            const name = getCachedAbilityName(it);
                            if ((name !== "item_ot_tw_sphere" && name !== "item_sphere") || isEquipmentMuted(it, u, ACTIVE_ITEM_SLOTS[s])) continue;
                            const ready = name === "item_ot_tw_sphere"
                                ? (typeof it.GetMaxAbilityCharges === "function" && it.GetMaxAbilityCharges(0) > 0
                                    ? it.GetCurrentAbilityCharges() > 0
                                    : it.GetCurrentCharges() > 0)
                                : it.IsCooldownReady() || it.GetCurrentCharges() > 1;
                            if (ready) {
                                flags |= TargetDefenseFlag.LINKENS;
                                break;
                            }
                        }
                    }
                }
                if (u.HasModifier("modifier_abaddon_borrowed_time")) {
                    flags |= TargetDefenseFlag.BORROWED_TIME;
                }
                if (
                    (flags & TargetDefenseFlag.CHEAT_DEATH_1HP) === 0 &&
                    (u.HasModifier("modifier_troll_warlord_battle_trance") ||
                        u.HasModifier("modifier_ot_overhaul_troll_free_trance") ||
                        u.HasModifier("modifier_ot_tw_sny_undying"))
                ) {
                    flags |= TargetDefenseFlag.CHEAT_DEATH_1HP;
                }
                if (
                    u.HasModifier("modifier_item_aeon_disk_buff") ||
                    u.HasModifier("modifier_ot_tw_aeon_disk_buff") ||
                    u.HasModifier("modifier_ot_tw_aeon") ||
                    u.HasModifier("modifier_ot_commander_rebirth") ||
                    u.HasModifier("modifier_ot_tw_reality_hourglass_escrow")
                ) {
                    flags |= TargetDefenseFlag.AEON_DISK;
                }
                if (u.HasModifier("modifier_item_blade_mail_reflect") || u.HasModifier("modifier_item_pyrrhic_cloak")) {
                    flags |= TargetDefenseFlag.BLADE_MAIL;
                }
                if (
                    (flags & TargetDefenseFlag.SPIKED_CARAPACE) === 0 &&
                    (u.HasModifier("modifier_nyx_assassin_spiked_carapace") ||
                        u.HasModifier("mod_ot_u_volatile_shield"))
                ) {
                    flags |= TargetDefenseFlag.SPIKED_CARAPACE;
                }
                if (u.HasModifier("modifier_antimage_counterspell")) {
                    flags |= TargetDefenseFlag.COUNTERSPELL;
                }
                // All stock/custom ethereal states set C++ `MODIFIER_STATE_ATTACK_IMMUNE` (`isAtkImmune`);
                // also probe `modifier_muerta_pierce_the_veil_buff` & `modifier_ot_tw_crellas_active` cleanly.
                if (
                    !isAtkImmune &&
                    (u.HasModifier("modifier_muerta_pierce_the_veil_buff") || u.HasModifier("modifier_ot_tw_crellas_active"))
                ) {
                    flags |= TargetDefenseFlag.ETHEREAL_GHOST;
                }
                if (
                    (flags & TargetDefenseFlag.WRAITH_GHOST) === 0 &&
                    (u.HasModifier("modifier_ot_helm_wraith") ||
                        u.HasModifier("modifier_skeleton_king_reincarnation_scepter_active"))
                ) {
                    flags |= TargetDefenseFlag.WRAITH_GHOST;
                }
                if ((flags & TargetDefenseFlag.MANA_SHIELD) === 0 && u.HasModifier("modifier_medusa_mana_shield")) {
                    flags |= TargetDefenseFlag.MANA_SHIELD;
                }
            }
        }
    }
    if (inBounds) {
        S.unitDefFlags[eIdx] = flags;
        S.unitDefStamp[eIdx] = tickSeq;
    }
    cache.defenseFlags[ci] = flags;
    cache.defenseStamp[ci] = tickSeq;
    return flags;
}

export function beginCoreSteeringTick(now: number): void {
    S.lastTickNow = now;
    H.ensureAiSpecsBootstrapped();
    pruneHazardsAndZonesTick(now);
    H.updateTeamSpikeAndEggState(goodTeamCache, badTeamCache, 0, now);
    H.updateTeamSpikeAndEggState(badTeamCache, goodTeamCache, 1, now);
    seedCommittedIncomingDamageTick();
    Nav.beginSmallGridTimingTick(goodTeamCache, badTeamCache, now);
}

export function findBestFriendlyTargetInRange(
    casterX: number,
    casterY: number,
    casterHull: number,
    casterEntIdx: number,
    allyCache: TeamSpatialCache,
    enemyCache: TeamSpatialCache,
    castRange: number,
    role: FriendlyTargetRole,
    hpGatePct: number,
    allowSelf: boolean,
    vetoModName?: string,
    requireHeroOnly = false,
): number {
    outFriendlyTargetScore = 0;
    const n = allyCache.count;
    if (n <= 0) return -1;

    const xs = allyCache.x;
    const ys = allyCache.y;
    const hulls = allyCache.hull;
    const pcts = allyCache.hpPct;
    const maxHps = allyCache.maxHp;
    const ids = allyCache.entIdx;
    const isCmdArr = allyCache.isCommander;
    const isHeroArr = allyCache.isHeroTargetEligible;

    let bestIdx = -1;
    let bestScore = -1;

    const teamHasHero = allyCache.hasHeroEligible;
    const heroOnlyForRole =
        requireHeroOnly ||
        (teamHasHero && (role === "SAVE" || role === "HEAL" || role === "PURGE_SHIELD"));

    if (role === "SAVE" || role === "HEAL") {
        const minTeamPct = heroOnlyForRole ? allyCache.lowestHeroHpPct : allyCache.lowestHpPct;
        if (minTeamPct > hpGatePct) {
            return -1;
        }
    }

    const tSlot: 0 | 1 = allyCache === badTeamCache ? 1 : 0;
    const allInEgg = S.teamEggAllIn[tSlot];
    const eggX = S.teamEggX[tSlot];
    const eggY = S.teamEggY[tSlot];

    const step = n > 128 ? 2 : 1;
    const startOff = step > 1 ? S.unitAiTickSeq & 1 : 0;

    for (let pass = 0; pass < 2; pass++) {
        const limit = pass === 0 ? 3 : n;
        for (let iter = pass === 0 ? 0 : startOff; iter < limit; iter += pass === 0 ? 1 : step) {
            const i =
                pass === 0
                    ? iter === 0
                        ? allyCache.lowestHeroCacheIdx
                        : iter === 1
                          ? allyCache.dispelNeedIdx
                          : allyCache.bestFrontlineIdx
                    : iter;
            if (i < 0 || i >= n || allyCache.isOther[i]) continue;
            if (!allowSelf && ids[i] === casterEntIdx) continue;

            const isCmd = isCmdArr[i];
            const isHero = isCmd || isHeroArr[i];
            if (heroOnlyForRole && !isHero) continue;

            const pct = pcts[i];
            if ((role === "SAVE" || role === "HEAL") && pct > hpGatePct) continue;

            const dx = xs[i] - casterX;
            const dy = ys[i] - casterY;
            const reach = castRange + casterHull + hulls[i] + 35;
            if (dx * dx + dy * dy > reach * reach) continue;

            const cand = allyCache.ent[i];
            if (cand === undefined) continue;

            let score = -1;
            const capWeight = mathMin(0.24, maxHps[i] / TACTICAL.supportWeightHealth);

            if (role === "SAVE") {
                score = mathMin(1.0, 0.72 + (hpGatePct - pct) * 1.1 + capWeight);
            } else if (role === "HEAL") {
                score = mathMin(1.0, 0.54 + (1.0 - pct) * 0.62 + capWeight);
            } else if (role === "PURGE_SHIELD") {
                const hardLocked = allyCache.isStunned[i] || allyCache.isHexed[i];
                const softLocked = allyCache.isSilenced[i] || allyCache.isRooted[i];
                if (hardLocked) {
                    score = mathMin(1.0, 0.94 + capWeight);
                } else if (softLocked) {
                    score = mathMin(1.0, 0.84 + capWeight);
                } else if (pct <= hpGatePct) {
                    score = mathMin(1.0, 0.62 + (1.0 - pct) * 0.45 + capWeight);
                } else if ((!allyCache.isRanged[i] || allInEgg) && enemyCache.count > 0) {
                    let nearEnemy = allyCache.isRanged[i] ? 0 : countCachedUnitsNearPoint(enemyCache, xs[i], ys[i], 420);
                    if (allInEgg && nearEnemy <= 0) {
                        const eLim = allyCache.isRanged[i] ? 820 : 480;
                        const edx = xs[i] - eggX;
                        const edy = ys[i] - eggY;
                        if (edx * edx + edy * edy <= eLim * eLim) nearEnemy = 1;
                    }
                    if (nearEnemy > 0) score = mathMin(0.86, 0.58 + 0.08 * nearEnemy + capWeight);
                }
            } else if (role === "COMBAT_BUFF") {
                if (pct < 0.12) continue;
                let nearEnemy = countCachedUnitsNearPoint(
                    enemyCache,
                    xs[i],
                    ys[i],
                    allyCache.isRanged[i] ? 780 : 480,
                );
                if (allInEgg && nearEnemy <= 0) {
                    const eLim = allyCache.isRanged[i] ? 820 : 480;
                    const edx = xs[i] - eggX;
                    const edy = ys[i] - eggY;
                    if (edx * edx + edy * edy <= eLim * eLim) nearEnemy = 1;
                }
                if (nearEnemy <= 0 && pct > 0.85) continue;
                score = mathMin(
                    1.0,
                    0.56 + (!allyCache.isRanged[i] ? 0.14 : 0.06) + mathMin(0.18, nearEnemy * 0.06) + capWeight,
                );
            } else if (role === "MANA_RESTORE") {
                const mMax = allyCache.maxMana[i];
                if (mMax < 10) continue;
                const mRatio = allyCache.mana[i] / mMax;
                if (mRatio > hpGatePct) continue;
                score = mathMin(1.0, 0.58 + (1.0 - mRatio) * 0.55 + capWeight);
            }

            if (score <= 0) continue;
            if (isCmd) {
                score += role === "COMBAT_BUFF" || role === "MANA_RESTORE" ? 0.55 : 0.45;
            } else if (isHero) {
                score += 0.35;
            }
            if (score <= bestScore) continue;
            if (vetoModName !== undefined && cand.HasModifier(vetoModName)) continue;

            bestScore = score;
            bestIdx = i;
        }
        if (pass === 0 && bestIdx >= 0 && bestScore >= 0.92 && (!teamHasHero || isCmdArr[bestIdx])) {
            break;
        }
    }

    outFriendlyTargetScore = bestScore > 0 ? mathMin(1.0, bestScore) : 0;
    return bestIdx;
}

function insertLocalEnemyCandidate(
    i: number,
    dSq: number,
    highPrio: boolean,
    isOth: readonly boolean[],
    mks: readonly boolean[],
    chs: readonly boolean[],
    currentCount: number,
    lCacheIdx: number[],
    lDistSq: number[],
): number {
    let slot = -1;
    let count = currentCount;
    const incomingIsOther = isOth[i];
    if (count < K.MAX_LOCAL_ENEMIES) {
        slot = count;
        count += 1;
    } else {
        let worstOtherSlot = -1;
        let worstOtherDistSq = -1;
        let worstRealSlot = -1;
        let worstRealDistSq = -1;
        for (let k = 0; k < K.MAX_LOCAL_ENEMIES; k++) {
            const cIdx = lCacheIdx[k];
            if (isOth[cIdx]) {
                if (lDistSq[k] > worstOtherDistSq) {
                    worstOtherDistSq = lDistSq[k];
                    worstOtherSlot = k;
                }
            } else if (!mks[cIdx] && !chs[cIdx] && lDistSq[k] > worstRealDistSq) {
                worstRealDistSq = lDistSq[k];
                worstRealSlot = k;
            }
        }
        if (!incomingIsOther && worstOtherSlot >= 0) {
            slot = worstOtherSlot;
        } else if (incomingIsOther) {
            if (worstOtherSlot >= 0 && dSq < worstOtherDistSq) slot = worstOtherSlot;
        } else if (worstRealSlot >= 0 && (highPrio || dSq < worstRealDistSq)) {
            slot = worstRealSlot;
        }
    }
    if (slot >= 0) {
        lCacheIdx[slot] = i;
        lDistSq[slot] = dSq;
    }
    return count;
}

export function populateLocalEnemyScratch(
    cx: number,
    cy: number,
    enemyCache: TeamSpatialCache,
    maxScanRadiusSq: number = K.AI_SCAN_RADIUS_SQ,
    _myTeam: DotaTeam = DotaTeam.GOODGUYS,
    _myEntIdx = -1,
): number {
    const n = enemyCache.count;
    if (n <= 0) {
        localEnemyCount = 0;
        return 0;
    }

    const stamp = (S.localStampSeq % 1000000) + 1;
    S.localStampSeq = stamp;
    const seenStamp = S.localSeenStamp;
    const lCacheIdx = localCacheIdx;
    const lDistSq = localDistSq;
    const xs = enemyCache.x;
    const ys = enemyCache.y;
    const isOth = enemyCache.isOther;
    const mks = enemyCache.isMarked;
    const chs = enemyCache.isChanneling;
    const shs = enemyCache.shieldStacks;
    const heads = enemyCache.gridHead;
    const nexts = enemyCache.gridNext;

    let count = 0;
    let realAdded = 0;
    const localRad = 640.0;
    const localRadSq = mathMin(maxScanRadiusSq, localRad * localRad);
    const cMin = mathMax(enemyCache.minCol, toSpatialGridCell(cx - localRad));
    const cMax = mathMin(enemyCache.maxCol, toSpatialGridCell(cx + localRad));
    const rMin = mathMax(enemyCache.minRow, toSpatialGridCell(cy - localRad));
    const rMax = mathMin(enemyCache.maxRow, toSpatialGridCell(cy + localRad));

    for (let r = rMin; r <= rMax; r++) {
        const rowOff = r * K.SPATIAL_HASH_DIM;
        for (let c = cMin; c <= cMax; c++) {
            let i = heads[rowOff + c];
            while (i >= 0) {
                const dx = xs[i] - cx;
                const dy = ys[i] - cy;
                const dSq = dx * dx + dy * dy;
                if (dSq <= localRadSq) {
                    seenStamp[i] = stamp;
                    if (!isOth[i]) realAdded += 1;
                    const highPrio = !isOth[i] && (mks[i] || chs[i] || shs[i] >= 6);
                    count = insertLocalEnemyCandidate(i, dSq, highPrio, isOth, mks, chs, count, lCacheIdx, lDistSq);
                }
                i = nexts[i];
            }
        }
    }

    if (maxScanRadiusSq > localRadSq && realAdded < K.MAX_LOCAL_ENEMIES) {
        const step = n > 160 ? 2 : 1;
        const startOff = step > 1 ? S.unitAiTickSeq & 1 : 0;
        for (let i = startOff; i < n; i += step) {
            if (seenStamp[i] === stamp) continue;
            const dx = xs[i] - cx;
            const dy = ys[i] - cy;
            const dSq = dx * dx + dy * dy;
            if (dSq > maxScanRadiusSq) continue;
            if (!isOth[i]) realAdded += 1;
            const highPrio = !isOth[i] && (mks[i] || chs[i] || shs[i] >= 6);
            count = insertLocalEnemyCandidate(i, dSq, highPrio, isOth, mks, chs, count, lCacheIdx, lDistSq);
        }
        if (count === 0 && step > 1) {
            for (let i = 1 - startOff; i < n; i += step) {
                if (seenStamp[i] === stamp) continue;
                const dx = xs[i] - cx;
                const dy = ys[i] - cy;
                const dSq = dx * dx + dy * dy;
                if (dSq <= maxScanRadiusSq) {
                    lCacheIdx[count] = i;
                    lDistSq[count] = dSq;
                    count += 1;
                    if (count >= K.MAX_LOCAL_ENEMIES) break;
                }
            }
        }
    }

    // Ensure slot `0` prefers the closest non-`isOther` real enemy whenever at least one exists in `lCacheIdx`:
    if (count > 1) {
        let bestRealK = -1;
        let bestRealDSq = 1e15;
        for (let k = 0; k < count; k++) {
            if (!isOth[lCacheIdx[k]] && lDistSq[k] < bestRealDSq) {
                bestRealDSq = lDistSq[k];
                bestRealK = k;
            }
        }
        if (bestRealK > 0) {
            const tmpIdx = lCacheIdx[0];
            const tmpDSq = lDistSq[0];
            lCacheIdx[0] = lCacheIdx[bestRealK];
            lDistSq[0] = lDistSq[bestRealK];
            lCacheIdx[bestRealK] = tmpIdx;
            lDistSq[bestRealK] = tmpDSq;
        }
    }

    localEnemyCount = count;
    return count;
}

function evalAoEHitImmunityStatus(
    enemyCache: TeamSpatialCache,
    ck: number,
    isHardDisable: boolean,
    piercesBkb: boolean,
): number {
    const dFlags = getTargetDefenseFlags(enemyCache, ck);
    if ((dFlags & TargetDefenseFlag.BORROWED_TIME) !== 0) {
        return -1;
    }
    if (
        (dFlags &
            (TargetDefenseFlag.WRAITH_GHOST | TargetDefenseFlag.WINTERS_CURSE | TargetDefenseFlag.AEON_DISK)) !==
        0
    ) {
        return 0;
    }
    if (!piercesBkb && (dFlags & TargetDefenseFlag.MAGIC_IMMUNE) !== 0) {
        return 0;
    }
    if (!isHardDisable && (dFlags & TargetDefenseFlag.CHEAT_DEATH_1HP) !== 0 && enemyCache.hpPct[ck] <= 0.05) {
        return 0;
    }
    return 1;
}

function evalCircleAoECandidate(
    candX: number,
    candY: number,
    candZ: number,
    casterX: number,
    casterY: number,
    rangeSq: number,
    rSq: number,
    n: number,
    enemyCache: TeamSpatialCache,
    isHardDisable: boolean,
    arrivalDelay: number,
    now: number,
    reservedDisableUntil: readonly number[] | undefined,
    leadSec: number,
    vetoPointFn: ((cx: number, cy: number) => boolean) | undefined,
): void {
    const cdx = candX - casterX;
    const cdy = candY - casterY;
    if (cdx * cdx + cdy * cdy > rangeSq) return;
    if (vetoPointFn !== undefined && vetoPointFn(candX, candY)) return;

    const leadX = S.scratchLeadX;
    const leadY = S.scratchLeadY;
    const candHits = S.candHitEntIndices;
    const lCacheIdx = localCacheIdx;
    const isOth = enemyCache.isOther;
    const othWeight = S.aoeOtherWeight;

    let hits = 0;
    let unstunned = 0;
    let score = 0;

    for (let k = 0; k < n; k++) {
        const ddx = leadX[k] - candX;
        const ddy = leadY[k] - candY;
        if (ddx * ddx + ddy * ddy <= rSq) {
            const ck = lCacheIdx[k];
            if (isOth[ck]) {
                if (othWeight > 0) score += othWeight; // <= 0.15 filler tie-breaker only, 0 stationary bonus, 0 minEnemiesNear!
                continue;
            }
            const immStat = evalAoEHitImmunityStatus(enemyCache, ck, isHardDisable, S.aoePiercesBkb);
            if (immStat <= 0) {
                if (immStat < 0) score -= 0.75;
                continue;
            }
            const eIdx = enemyCache.entIdx[ck];
            candHits[hits] = eIdx;
            hits += 1;

            const resUntil =
                reservedDisableUntil !== undefined && eIdx >= 0 && eIdx <= K.MAX_TRAIT_SLOTS
                    ? (reservedDisableUntil[eIdx] ?? 0)
                    : 0;
            const effRem = mathMax(enemyCache.disableRem[ck], resUntil - now);
            const isUnlocked = effRem <= arrivalDelay + 0.15;

            let w = 1.0;
            if (isHardDisable) {
                if (isUnlocked) {
                    unstunned += 1;
                    w = 1.0;
                    if (enemyCache.isChanneling[ck]) w += 0.65;
                    else if (enemyCache.isCasting[ck]) w += 0.25;
                } else {
                    w = 0.18;
                }
            } else if (
                leadSec > 0 &&
                (!enemyCache.isMoving[ck] || enemyCache.isSlowed[ck] || enemyCache.disableRem[ck] > 0.3)
            ) {
                w += 0.28;
            }
            if (enemyCache.isMarked[ck]) w += 0.4;
            score += w;
        }
    }

    if (hits <= 0) return;
    if (isHardDisable && unstunned <= 0) return;

    if (score > S.bestCircleScore) {
        S.bestCircleScore = score;
        S.bestCircleHits = hits;
        S.bestCircleUnstunned = unstunned;
        S.bestCircleX = candX;
        S.bestCircleY = candY;
        S.bestCircleZ = candZ;
        outAoEHitCount = hits;
        const outHits = outAoEHitEntIndices;
        for (let m = 0; m < hits; m++) {
            outHits[m] = candHits[m];
        }
    }
}

export function solveBestCircleAoE(
    casterX: number,
    casterY: number,
    casterZ: number,
    enemyCache: TeamSpatialCache,
    radius: number,
    castRange: number,
    isHardDisable = false,
    arrivalDelay = 0.25,
    now = 0,
    reservedDisableUntil?: readonly number[],
    leadSec = 0,
    vetoPointFn?: (cx: number, cy: number) => boolean,
    otherWeight = 0.15,
    piercesBkb = false,
): CircleAoEResult {
    const n = localEnemyCount;
    const res = S.circleResultSingleton;
    res.found = false;
    res.hits = 0;
    res.unstunnedHits = 0;
    res.score = 0;
    outAoEHitCount = 0;
    if (n <= 0) return res;

    S.aoeOtherWeight = otherWeight;
    S.aoePiercesBkb = piercesBkb;
    const rSq = radius * radius;
    const pairMaxSq = 4.0 * rSq;
    const rangeSq = castRange * castRange;
    const leadX = S.scratchLeadX;
    const leadY = S.scratchLeadY;
    const lCacheIdx = localCacheIdx;
    const isOth = enemyCache.isOther;

    for (let i = 0; i < n; i++) {
        const ci = lCacheIdx[i];
        let px = enemyCache.x[ci];
        let py = enemyCache.y[ci];
        if (leadSec > 0 && enemyCache.isMoving[ci]) {
            px += enemyCache.velX[ci] * leadSec;
            py += enemyCache.velY[ci] * leadSec;
        }
        leadX[i] = px;
        leadY[i] = py;
    }

    S.bestCircleScore = 0;
    S.bestCircleHits = 0;
    S.bestCircleUnstunned = 0;
    S.bestCircleX = casterX;
    S.bestCircleY = casterY;
    S.bestCircleZ = casterZ;

    for (let i = 0; i < n; i++) {
        const ci = lCacheIdx[i];
        if (isOth[ci] && otherWeight <= 0) continue;
        const pix = leadX[i];
        const piy = leadY[i];
        const piz = enemyCache.z[ci];

        evalCircleAoECandidate(
            pix,
            piy,
            piz,
            casterX,
            casterY,
            rangeSq,
            rSq,
            n,
            enemyCache,
            isHardDisable,
            arrivalDelay,
            now,
            reservedDisableUntil,
            leadSec,
            vetoPointFn,
        );

        for (let j = i + 1; j < n; j++) {
            if (isOth[lCacheIdx[j]] && otherWeight <= 0) continue;
            const pjx = leadX[j];
            const pjy = leadY[j];
            const dx = pjx - pix;
            const dy = pjy - piy;
            if (dx * dx + dy * dy > pairMaxSq) continue;
            evalCircleAoECandidate(
                0.5 * (pix + pjx),
                0.5 * (piy + pjy),
                piz,
                casterX,
                casterY,
                rangeSq,
                rSq,
                n,
                enemyCache,
                isHardDisable,
                arrivalDelay,
                now,
                reservedDisableUntil,
                leadSec,
                vetoPointFn,
            );
        }
    }

    if (S.bestCircleHits > 0) {
        res.found = true;
        res.x = S.bestCircleX;
        res.y = S.bestCircleY;
        res.z = S.bestCircleZ;
        res.hits = S.bestCircleHits;
        res.unstunnedHits = S.bestCircleUnstunned;
        res.score = S.bestCircleScore;
    }
    return res;
}

export function solveBestLineAoE(
    casterX: number,
    casterY: number,
    casterZ: number,
    enemyCache: TeamSpatialCache,
    halfWidth: number,
    lineLength: number,
    castRange: number,
    isHardDisable = false,
    projSpeed = 0,
    castPoint = 0.25,
    now = 0,
    reservedDisableUntil?: readonly number[],
    outerHalfWidth = 0,
    otherWeight = 0.15,
    piercesBkb = false,
): LineAoEResult {
    const n = localEnemyCount;
    const res = S.lineResultSingleton;
    res.found = false;
    res.hits = 0;
    res.outerHits = 0;
    res.unstunnedHits = 0;
    res.score = 0;
    res.primaryCacheIdx = -1;
    outAoEHitCount = 0;
    if (n <= 0) return res;

    const candHits = S.candHitEntIndices;
    const lCacheIdx = localCacheIdx;
    const lDistSq = localDistSq;
    const outHits = outAoEHitEntIndices;
    const isOth = enemyCache.isOther;

    const rangeSq = castRange * castRange;
    let bestScore = 0;
    let bestHits = 0;
    let bestOuter = 0;
    let bestUnstunned = 0;
    let bestPrimary = -1;
    let bx = casterX;
    let by = casterY;
    let bz = casterZ;

    for (let i = 0; i < n; i++) {
        const ci = lCacheIdx[i];
        if (isOth[ci] && otherWeight <= 0) continue;
        const dSq = lDistSq[i];
        if (dSq < 4.0 || dSq > rangeSq) continue;

        const pix = enemyCache.x[ci];
        const piy = enemyCache.y[ci];
        const dist = mathSqrt(dSq);
        const ux = (pix - casterX) / dist;
        const uy = (piy - casterY) / dist;

        let hits = 0;
        let outerHits = 0;
        let unstunned = 0;
        let score = 0;

        for (let k = 0; k < n; k++) {
            const ck = lCacheIdx[k];
            const wx = enemyCache.x[ck] - casterX;
            const wy = enemyCache.y[ck] - casterY;
            const proj = wx * ux + wy * uy;
            const hullK = enemyCache.hull[ck];
            if (proj < -25 || proj > lineLength + hullK) continue;

            const perp = mathAbs(wx * uy - wy * ux);
            const inCenter = perp <= halfWidth + hullK * 0.65;
            const inOuter = !inCenter && outerHalfWidth > halfWidth && perp <= outerHalfWidth + hullK * 0.65;
            if (!inCenter && !inOuter) continue;

            if (isOth[ck]) {
                if (otherWeight > 0) score += inCenter ? otherWeight : otherWeight * 0.5;
                continue;
            }
            const immStat = evalAoEHitImmunityStatus(enemyCache, ck, isHardDisable, piercesBkb);
            if (immStat <= 0) {
                if (immStat < 0) score -= 0.75;
                continue;
            }

            if (inCenter) {
                const eIdx = enemyCache.entIdx[ck];
                candHits[hits] = eIdx;
                hits += 1;

                const arrK = castPoint + (projSpeed > 0 ? mathMax(0, proj) / projSpeed : 0);
                const resUntil =
                    reservedDisableUntil !== undefined && eIdx >= 0 && eIdx <= K.MAX_TRAIT_SLOTS
                        ? (reservedDisableUntil[eIdx] ?? 0)
                        : 0;
                const effRem = mathMax(enemyCache.disableRem[ck], resUntil - now);
                const isUnlocked = effRem <= arrK + 0.15;

                let w = 1.0;
                if (isHardDisable) {
                    if (isUnlocked) {
                        unstunned += 1;
                        if (enemyCache.isChanneling[ck]) w += 0.65;
                        else if (enemyCache.isCasting[ck]) w += 0.25;
                    } else {
                        w = 0.18;
                    }
                }
                if (enemyCache.isMarked[ck]) w += 0.4;
                score += w;
            } else {
                outerHits += 1;
                score += 0.55;
            }
        }

        if (hits <= 0 && outerHits <= 0) continue;
        if (isHardDisable && unstunned <= 0) continue;

        if (score > bestScore) {
            bestScore = score;
            bestHits = hits;
            bestOuter = outerHits;
            bestUnstunned = unstunned;
            bestPrimary = ci;
            const aimDist = mathMin(castRange, mathMax(140, dist));
            bx = casterX + ux * aimDist;
            by = casterY + uy * aimDist;
            bz = enemyCache.z[ci];
            outAoEHitCount = hits;
            for (let m = 0; m < hits; m++) {
                outHits[m] = candHits[m];
            }
        }
    }

    if (bestScore > 0) {
        res.found = true;
        res.aimX = bx;
        res.aimY = by;
        res.aimZ = bz;
        res.hits = bestHits;
        res.outerHits = bestOuter;
        res.unstunnedHits = bestUnstunned;
        res.score = bestScore;
        res.primaryCacheIdx = bestPrimary;
    }
    return res;
}

export function iausCompensate(prod: number, axes: number): number {
    if (prod <= 0) return 0;
    if (prod >= 1 || axes <= 1) return mathMin(1, prod);
    const modFactor = 1.0 - 1.0 / axes;
    return prod + prod * (1.0 - prod) * modFactor;
}

function armorPhysMultiplier(armor: number): number {
    const f = (0.06 * armor) / (1.0 + 0.06 * mathAbs(armor));
    return 1.0 - f;
}

export function estimateMitigatedDamage(
    rawDmg: number,
    dmgType: "PHYSICAL" | "MAGICAL" | "PURE" | "NONE",
    armor: number,
    mr: number,
): number {
    if (rawDmg <= 0 || dmgType === "NONE") return 0;
    if (dmgType === "PURE") return rawDmg;
    if (dmgType === "PHYSICAL") return rawDmg * armorPhysMultiplier(armor);
    return rawDmg * mathMax(0.08, 1.0 - mr);
}

export function resetIausChaseState(): void {
    if (IsServer()) {
        const units = Round.actors;
        for (let i = 0; i < units.count; i++) resetEntityTraitSlot(units.ids[i]);
        const handles = Round.handles;
        for (let i = 0; i < handles.count; i++) {
            const h = handles.ids[i];
            S.cachedAbRefByEnt[h] = undefined;
            S.cachedAbNameByEnt[h] = undefined;
        }
        for (let k = 0; k < K.NOK_SLOTS; k++) {
            S.nokTargetEnt[k] = -1;
            S.nokImpactAt[k] = 0;
        }
        for (let h = 0; h < K.HAZARD_SLOTS; h++) {
            S.hazState[h] = 0;
            S.hazCasterRef[h] = undefined;
            S.hazAbRef[h] = undefined;
        }
        for (let z = 0; z < K.ARENA_ZONE_SLOTS; z++) {
            S.zoneKind[z] = 0;
            S.zoneCasterRef[z] = undefined;
        }
        for (let w = 0; w < K.SPECIAL_ENT_SLOTS; w++) {
            S.specialEnts[w] = undefined;
        }
        S.wakeAnchorCursor = 0;
        S.wakeAnchorActiveCount = 0;
        for (let w = 0; w < K.WAKE_ANCHOR_SLOTS; w++) {
            S.wakeAnchorEnt[w] = -1;
            S.wakeAnchorTeam[w] = DotaTeam.NOTEAM;
            S.wakeAnchorAt[w] = 0;
            S.wakeAnchorArmAt[w] = 0;
            S.wakeAnchorRef[w] = undefined;
        }
    }
    S.teamEnemySpikeActive[0] = 0;
    S.teamEnemySpikeActive[1] = 0;
    S.teamPunishUntil[0] = 0;
    S.teamPunishUntil[1] = 0;
    S.teamEggActive[0] = false;
    S.teamEggActive[1] = false;
    S.teamEggAllIn[0] = false;
    S.teamEggAllIn[1] = false;
    S.teamMedianMaxHp[0] = TACTICAL.defaultTeamHp;
    S.teamMedianMaxHp[1] = TACTICAL.defaultTeamHp;
    S.teamMedianEhp[0] = TACTICAL.defaultTeamEhp;
    S.teamMedianEhp[1] = TACTICAL.defaultTeamEhp;
    S.activeHazCountByTeam[0] = 0;
    S.activeHazCountByTeam[1] = 0;
    S.goodCacheWarmTick = -1;
    S.badCacheWarmTick = -1;
    S.hazPrunedTickSeq = -1;
    S.incomingDmgSeededTickSeq = -1;
    S.teamSummonSampleSeq[0] = 0;
    S.teamSummonSampleSeq[1] = 0;
    S.nokGlobalStamp = 0;
    S.lastTickNow = 0;
    S.unitCacheOverflowCount = 0;
}

export function issueValidatedOrder(
    unitIdx: EntityIndex,
    orderType: UnitOrder,
    targetIdx?: EntityIndex,
    abilityIdx?: EntityIndex,
    pos?: Vector,
    queue = false,
): boolean {
    const uNum = unitIdx as number;
    if (uNum <= 0 || uNum > K.MAX_TRAIT_SLOTS) {
        return false;
    }
    const u = EntIndexToHScript(unitIdx) as CDOTA_BaseNPC | undefined;
    if (
        u === undefined ||
        u.IsNull() ||
        typeof u.IsBaseNPC !== "function" ||
        !u.IsBaseNPC() ||
        !u.IsAlive() ||
        u.IsOutOfGame()
    ) {
        return false;
    }
    const isCastOrder =
        orderType === UnitOrder.CAST_NO_TARGET ||
        orderType === UnitOrder.CAST_POSITION ||
        orderType === UnitOrder.CAST_TARGET ||
        orderType === UnitOrder.CAST_TARGET_TREE ||
        orderType === UnitOrder.CAST_TOGGLE ||
        orderType === UnitOrder.VECTOR_TARGET_POSITION;
    if (isCastOrder) {
        // Only the owner's cast event can drive borrowed Spirit Bear spells.
        if (hasUnitFlag2(uNum, UnitFlag2.SPIRIT_BEAR)) return false;
    } else {
        const now = S.lastTickNow;
        if (isManualHoldActive(uNum, now)) {
            return false;
        }
        if (u.IsChanneling() || isUnitInCastPhase(u, uNum, now)) {
            return false;
        }
    }
    const needsTarget =
        orderType === UnitOrder.ATTACK_TARGET ||
        orderType === UnitOrder.MOVE_TO_TARGET ||
        orderType === UnitOrder.CAST_TARGET ||
        orderType === UnitOrder.CAST_TARGET_TREE;
    if (needsTarget && (targetIdx === undefined || (targetIdx as number) <= 0 || (targetIdx as number) >= 16384)) {
        return false;
    }
    let validTarget: CDOTA_BaseNPC | undefined;
    if (targetIdx !== undefined && orderType !== UnitOrder.CAST_TARGET_TREE) {
        const tNum = targetIdx as number;
        if (tNum <= 0 || tNum >= 16384) {
            return false;
        }
        const tgt = EntIndexToHScript(targetIdx) as CDOTA_BaseNPC | undefined;
        if (
            tgt === undefined ||
            tgt.IsNull() ||
            typeof tgt.IsBaseNPC !== "function" ||
            !tgt.IsBaseNPC() ||
            !tgt.IsAlive() ||
            tgt.IsOutOfGame() ||
            tgt.IsUnselectable()
        ) {
            return false;
        }
        validTarget = tgt;
    }
    if (
        pos !== undefined &&
        (pos.x !== pos.x || pos.y !== pos.y || pos.z !== pos.z || math.abs(pos.x) > 32768 || math.abs(pos.y) > 32768)
    ) {
        return false;
    }
    if (abilityIdx !== undefined) {
        const aNum = abilityIdx as number;
        if (aNum <= 0) {
            return false;
        }
        const abEnt = EntIndexToHScript(abilityIdx);
        if (abEnt === undefined || abEnt.IsNull()) {
            return false;
        }
        if (u.HasInventory()) {
            const isSlot15 = u.GetItemInSlot(15) === abEnt;
            const isSlot16 = !isSlot15 && u.GetItemInSlot(16) === abEnt;
            if (isSlot15 || isSlot16) {
                const castItem = abEnt as CDOTA_Item;
                if (!castItem.IsCooldownReady() || castItem.IsMuted()) {
                    return false;
                }
                if (orderType === UnitOrder.CAST_TOGGLE) {
                    const mode = isSlot15 ? GameRules.GetGameModeEntity() : undefined;
                    if (isSlot15 && mode !== undefined && !mode.IsNull()) {
                        mode.SetTPScrollSlotItemOverride(castItem.GetAbilityName());
                    }
                    castItem.ToggleAbility();
                    if (isSlot15) syncCommanderSlot15TpOverride(mode);
                    recordExternalAiOrder();
                    return true;
                }
                if (!castItem.IsFullyCastable()) {
                    return false;
                }
                if (orderType === UnitOrder.CAST_NO_TARGET) {
                    const mode = isSlot15 ? GameRules.GetGameModeEntity() : undefined;
                    if (isSlot15 && mode !== undefined && !mode.IsNull()) {
                        mode.SetTPScrollSlotItemOverride(castItem.GetAbilityName());
                    }
                    u.SetCursorTargetingNothing(true);
                    const ok = castItem.CastAbility() === true;
                    if (isSlot15) syncCommanderSlot15TpOverride(mode);
                    if (ok) recordExternalAiOrder();
                    return ok;
                }
                if (orderType === UnitOrder.CAST_TARGET && validTarget !== undefined) {
                    const tp = validTarget.GetAbsOrigin();
                    const baseR = castItem.GetCastRange(tp, validTarget);
                    if (baseR > 0) {
                        const up = u.GetAbsOrigin();
                        const maxR =
                            baseR +
                            mathMax(0, u.GetCastRangeBonus()) +
                            mathMax(0, u.GetHullRadius()) +
                            mathMax(0, validTarget.GetHullRadius()) +
                            24.0;
                        if ((tp.x - up.x) * (tp.x - up.x) + (tp.y - up.y) * (tp.y - up.y) > maxR * maxR) {
                            if (uNum >= 0 && uNum <= K.MAX_TRAIT_SLOTS) unitNextMoveTime[uNum] = S.lastTickNow + 0.25;
                            const mScratch = S.orderScratch;
                            mScratch.UnitIndex = unitIdx;
                            mScratch.OrderType = UnitOrder.MOVE_TO_POSITION;
                            mScratch.TargetIndex = undefined;
                            mScratch.AbilityIndex = undefined;
                            mScratch.Position = tp;
                            mScratch.Queue = queue;
                            recordHeroOrderGoalIfGoodHero(u, uNum, tp.x, tp.y, S.lastTickNow);
                            recordExternalAiOrder();
                            ExecuteOrderFromTable(mScratch);
                            return true;
                        }
                    }
                    const mode = isSlot15 ? GameRules.GetGameModeEntity() : undefined;
                    if (isSlot15 && mode !== undefined && !mode.IsNull()) {
                        mode.SetTPScrollSlotItemOverride(castItem.GetAbilityName());
                    }
                    u.SetCursorCastTarget(validTarget);
                    const ok = castItem.CastAbility() === true;
                    if (isSlot15) syncCommanderSlot15TpOverride(mode);
                    if (ok) recordExternalAiOrder();
                    return ok;
                }
                if (orderType === UnitOrder.CAST_POSITION && pos !== undefined) {
                    const baseR =
                        (getSafeBehaviorBits(castItem) & AbilityBehavior.DIRECTIONAL) === 0
                            ? castItem.GetCastRange(pos, undefined)
                            : 0;
                    if (baseR > 0) {
                        const up = u.GetAbsOrigin();
                        const maxR = baseR + mathMax(0, u.GetCastRangeBonus()) + mathMax(0, u.GetHullRadius()) + 24.0;
                        if ((pos.x - up.x) * (pos.x - up.x) + (pos.y - up.y) * (pos.y - up.y) > maxR * maxR) {
                            if (uNum >= 0 && uNum <= K.MAX_TRAIT_SLOTS) unitNextMoveTime[uNum] = S.lastTickNow + 0.25;
                            const mScratch = S.orderScratch;
                            mScratch.UnitIndex = unitIdx;
                            mScratch.OrderType = UnitOrder.MOVE_TO_POSITION;
                            mScratch.TargetIndex = undefined;
                            mScratch.AbilityIndex = undefined;
                            mScratch.Position = pos;
                            mScratch.Queue = queue;
                            recordHeroOrderGoalIfGoodHero(u, uNum, pos.x, pos.y, S.lastTickNow);
                            recordExternalAiOrder();
                            ExecuteOrderFromTable(mScratch);
                            return true;
                        }
                    }
                    const mode = isSlot15 ? GameRules.GetGameModeEntity() : undefined;
                    if (isSlot15 && mode !== undefined && !mode.IsNull()) {
                        mode.SetTPScrollSlotItemOverride(castItem.GetAbilityName());
                    }
                    u.SetCursorPosition(pos);
                    const ok = castItem.CastAbility() === true;
                    if (isSlot15) syncCommanderSlot15TpOverride(mode);
                    if (ok) recordExternalAiOrder();
                    return ok;
                }
            }
        }
    }
    const scratch = S.orderScratch;
    scratch.UnitIndex = unitIdx;
    scratch.OrderType = orderType;
    scratch.TargetIndex = targetIdx;
    scratch.AbilityIndex = abilityIdx;
    scratch.Position = pos;
    scratch.Queue = queue;
    if ((orderType === UnitOrder.MOVE_TO_POSITION || orderType === UnitOrder.ATTACK_MOVE) && pos !== undefined) {
        recordHeroOrderGoalIfGoodHero(u, uNum, pos.x, pos.y, S.lastTickNow);
    } else if (
        (orderType === UnitOrder.MOVE_TO_TARGET || orderType === UnitOrder.ATTACK_TARGET) &&
        validTarget !== undefined
    ) {
        const tp = validTarget.GetAbsOrigin();
        recordHeroOrderGoalIfGoodHero(u, uNum, tp.x, tp.y, S.lastTickNow);
    }
    recordExternalAiOrder();
    ExecuteOrderFromTable(scratch);
    return true;
}

function isBreakableCustomPassive(abName: string): boolean {
    if (abName.indexOf("ot_u_") !== 0) return false;
    return (
        abName.indexOf("passive_") >= 0 ||
        abName.indexOf("thorn") >= 0 ||
        abName.indexOf("evas") >= 0 ||
        abName.indexOf("berserk") >= 0 ||
        abName.indexOf("reflect") >= 0 ||
        abName.indexOf("shell") >= 0 ||
        abName.indexOf("veil") >= 0 ||
        abName.indexOf("sustain") >= 0
    );
}

function refreshSecondaryArchetypeAndBreakable(
    u: CDOTA_BaseNPC,
    eIdx: number,
    isRanged: boolean,
    isPriority: boolean,
    curHp: number,
    maxHp: number,
    idealMs: number,
    atkRng: number,
    displayAs: number,
    maxMana: number,
    teamSlot: 0 | 1,
): void {
    if (!isPriority) {
        S.cachedHasBreakablePassive[eIdx] = 0;
        S.cachedUnitArchetype[eIdx] = isRanged ? 2 : 1;
        return;
    }
    const brkSet = S.breakablePassiveSet;
    const mobSet = S.mobilityAbilitySet;
    const sumSet = S.summonKitAbilitySet;
    const sumTick = S.ownerSummonCountTick;
    const sampleSeq = S.teamSummonSampleSeq;
    const liveSummons =
        sumTick !== undefined && sampleSeq !== undefined
            ? (sumTick[eIdx] === sampleSeq[teamSlot] ? (S.ownerLiveSummonCount[eIdx] ?? 0) : 0)
            : (S.ownerLiveSummonCount[eIdx] ?? 0);
    const assassin = (UnitStateSoA.enemyCombatRole[eIdx] ?? 0) === ENEMY_ROLE_ASSASSIN;
    // Keep archetype precedence. Even an assassin can be a summoner.
    let summoner = liveSummons >= 3;
    const longRange = isRanged && atkRng >= 575.0;
    const buildRevArr = UnitStateSoA.buildRevision;
    const kitRevArr = S.cachedArchKitRev;
    const canCache = buildRevArr !== undefined && kitRevArr !== undefined;
    let hasBreakable = false;
    let mobReady = false;
    let nukeCount = 0;
    let spellPowerProxy = 0.0;

    if (canCache) {
        // Static kit scan cached per `(buildRevision, unitAbilityRev)`; dynamic Rubick/Morphling steals invalidate it.
        const curBuildRev = buildRevArr[eIdx] ?? 0;
        const curAbRev = S.unitAbilityRev !== undefined ? (S.unitAbilityRev[eIdx] ?? 0) : 0;
        let hasSummonKit = false;
        if (
            kitRevArr[eIdx] === curBuildRev &&
            S.cachedArchAbRev[eIdx] === curAbRev &&
            S.cachedArchKitRef[eIdx] === u
        ) {
            hasBreakable = (S.cachedHasBreakablePassive[eIdx] ?? 0) === 1;
            hasSummonKit = (S.cachedArchHasSummonKit[eIdx] ?? 0) === 1;
            mobReady = (S.cachedArchMobReady[eIdx] ?? 0) === 1;
            nukeCount = S.cachedArchNukeCount[eIdx] ?? 0;
            spellPowerProxy = S.cachedArchSpellPowerProxy[eIdx] ?? 0.0;
        } else {
            const abCnt = mathMin(24, u.GetAbilityCount());
            for (let i = 0; i < abCnt; i++) {
                const ab = u.GetAbilityByIndex(i);
                if (ab === undefined || ab.IsNull() || ab.GetLevel() <= 0) continue;
                const hidden = ab.IsHidden();
                if (hidden && (hasBreakable || !ab.IsActivated())) continue;
                const abName = getCachedAbilityName(ab);
                const passive = ab.IsPassive();
                if (
                    !hasBreakable &&
                    ab.IsActivated() &&
                    (brkSet[abName] === 1 || (passive && isBreakableCustomPassive(abName)))
                ) {
                    hasBreakable = true;
                }
                if (hidden) continue;
                if (!hasSummonKit && sumSet[abName] === 1) hasSummonKit = true;
                if (!mobReady && mobSet[abName] === 1) mobReady = true;
                if (passive || ab.IsToggle()) continue;
                const damage = readAbilityDamage(ab, abName);
                const cd = ab.GetCooldown(-1);
                if (damage > 0 || (cd >= 3.0 && cd <= 24.0 && ab.GetEffectiveManaCost(-1) >= TACTICAL.nukeMana)) {
                    nukeCount++;
                    spellPowerProxy += mathMax(TACTICAL.spellPowerMinimum, damage) / mathMax(3.5, cd);
                }
            }
            if ((!hasSummonKit || !mobReady) && u.HasInventory()) {
                for (const slot of ACTIVE_ITEM_SLOTS) {
                    const it = u.GetItemInSlot(slot);
                    if (it === undefined || it.IsNull()) continue;
                    const name = getCachedAbilityName(it);
                    if (!hasSummonKit && sumSet[name] === 1) hasSummonKit = true;
                    if (!mobReady && S.mobilityItemSet[name] === 1) mobReady = true;
                    if (hasSummonKit && mobReady) break;
                }
            }
            S.cachedArchHasSummonKit[eIdx] = hasSummonKit ? 1 : 0;
            S.cachedArchMobReady[eIdx] = mobReady ? 1 : 0;
            S.cachedArchNukeCount[eIdx] = nukeCount;
            S.cachedArchSpellPowerProxy[eIdx] = spellPowerProxy;
            S.cachedArchSpellAmpPct[eIdx] = -9999;
            kitRevArr[eIdx] = curBuildRev;
            S.cachedArchAbRev[eIdx] = curAbRev;
            S.cachedArchKitRef[eIdx] = u;
        }
        if (!summoner && liveSummons > 0 && hasSummonKit) {
            summoner = true;
        }
    } else {
        let checkSummons = !summoner && liveSummons > 0;
        const checkDamage = !summoner && !assassin;
        const abCnt = mathMin(24, u.GetAbilityCount());
        for (let i = 0; i < abCnt; i++) {
            const ab = u.GetAbilityByIndex(i);
            if (ab === undefined || ab.IsNull() || ab.GetLevel() <= 0) continue;
            const hidden = ab.IsHidden();
            if (hidden && (hasBreakable || !ab.IsActivated())) continue;
            const abName = getCachedAbilityName(ab);
            const passive = ab.IsPassive();
            if (
                !hasBreakable &&
                ab.IsActivated() &&
                (brkSet[abName] === 1 || (passive && isBreakableCustomPassive(abName)))
            ) {
                hasBreakable = true;
            }
            if (hidden) {
                if (hasBreakable && !checkSummons && !checkDamage) break;
                continue;
            }
            if (checkSummons && sumSet[abName] === 1) {
                summoner = true;
                checkSummons = false;
            }
            if (!checkDamage || summoner) {
                if (hasBreakable && !checkSummons) break;
                continue;
            }
            if (!mobReady && mobSet[abName] === 1) mobReady = true;
            // Only long-range attackers compare total spell power. Other roles
            // need only the two-spell threshold.
            if (passive || (!longRange && nukeCount >= 2) || ab.IsToggle()) continue;
            const damage = readAbilityDamage(ab, abName);
            const cd = ab.GetCooldown(-1);
            if (damage > 0 || (cd >= 3.0 && cd <= 24.0 && ab.GetEffectiveManaCost(-1) >= TACTICAL.nukeMana)) {
                nukeCount++;
                if (longRange) spellPowerProxy += mathMax(TACTICAL.spellPowerMinimum, damage) / mathMax(3.5, cd);
            }
        }

        if ((checkSummons || (checkDamage && !summoner && !mobReady)) && u.HasInventory()) {
            for (const slot of ACTIVE_ITEM_SLOTS) {
                const it = u.GetItemInSlot(slot);
                if (it === undefined || it.IsNull()) continue;
                const name = getCachedAbilityName(it);
                if (checkSummons && sumSet[name] === 1) {
                    summoner = true;
                    break;
                }
                if (!mobReady && S.mobilityItemSet[name] === 1) mobReady = true;
                if (mobReady && !checkSummons) break;
            }
        }
    }

    S.cachedHasBreakablePassive[eIdx] = hasBreakable ? 1 : 0;
    if (summoner || assassin) {
        S.cachedUnitArchetype[eIdx] = summoner ? 6 : 4;
        return;
    }
    const physDps = (S.cachedUnitAvgDmg[eIdx] ?? TACTICAL.standardAttack) * (displayAs / 170.0);
    const armorVal = S.cachedUnitArmor[eIdx] ?? 0;
    const drPct = UnitStateSoA.damageReducPct[eIdx] ?? 0;
    const ehp = (mathMax(1.0, curHp) * (1.0 + 0.06 * mathMax(0.0, armorVal))) / mathMax(S.drMultiplierFloor, 1.0 - 0.01 * drPct);
    if (!isRanged && mobReady && physDps / mathMax(1.0, ehp) >= 0.085 && maxHp < 0.82 * S.teamMedianMaxHp[teamSlot]) {
        S.cachedUnitArchetype[eIdx] = 4;
        return;
    }

    // Amplification cannot lower this comparison's spell-power floor.
    // Sample once per `buildRevision` (lazy, 0 Hz in combat) when its answer can still change a decision.
    let amp = mathMax(0.0, UnitStateSoA.spellAmpPct[eIdx] ?? 0);
    const artillery = longRange && physDps >= 1.15 * (spellPowerProxy * (1.0 + 0.01 * amp));
    const mage = maxMana >= TACTICAL.mageMana && nukeCount >= 2;
    const lowDps = physDps < 0.045 * maxHp;
    if (((artillery && spellPowerProxy > 0) || (mage && !lowDps && amp < 18.0)) &&
        typeof u.GetSpellAmplification === "function") {
        if (canCache) {
            let sampledAmp = S.cachedArchSpellAmpPct[eIdx] ?? -9999;
            if (sampledAmp <= -9990) {
                sampledAmp = u.GetSpellAmplification(false) * 100.0;
                S.cachedArchSpellAmpPct[eIdx] = sampledAmp;
            }
            amp = mathMax(amp, sampledAmp);
        } else {
            amp = mathMax(amp, u.GetSpellAmplification(false) * 100.0);
        }
    }
    let arch: number;
    if (artillery && physDps >= 1.15 * (spellPowerProxy * (1.0 + 0.01 * amp))) {
        arch = 2;
    } else if (mage && (amp >= 18.0 || lowDps)) {
        arch = 5;
    } else if (mobReady && (idealMs >= 365.0 || (isRanged && atkRng < 575.0) || nukeCount >= 2)) {
        arch = 3;
    } else {
        arch = !isRanged || ehp >= 1.35 * S.teamMedianEhp[teamSlot] ? 1 : 2;
    }
    S.cachedUnitArchetype[eIdx] = arch;
}

function tallyTeamSummonsAndMedians(cache: TeamSpatialCache, teamSlot: 0 | 1): void {
    const sampleSeq = S.summonSampleSeq + 1;
    S.summonSampleSeq = sampleSeq;
    S.teamSummonSampleSeq[teamSlot] = sampleSeq;
    const n = cache.count;
    const ents = cache.entIdx;
    const sumCnt = S.ownerLiveSummonCount;
    const sumTick = S.ownerSummonCountTick;
    let sumMaxHp = 0.0;
    let sumEhp = 0.0;
    let prioCnt = 0;
    const owners = UnitStateSoA.summonOwnerEntIdx;
    const drPcts = UnitStateSoA.damageReducPct;
    const drFloor = S.drMultiplierFloor;
    for (let i = 0; i < n; i++) {
        const eIdx = ents[i];
        if (eIdx > 0 && eIdx <= K.MAX_TRAIT_SLOTS) {
            const oIdx = owners[eIdx] ?? 0;
            if (oIdx > 0 && oIdx <= K.MAX_TRAIT_SLOTS && oIdx !== eIdx) {
                if (!Round.actors.seen[oIdx]) Round.actor(oIdx);
                if (sumTick[oIdx] !== sampleSeq) {
                    sumTick[oIdx] = sampleSeq;
                    sumCnt[oIdx] = 1;
                } else {
                    sumCnt[oIdx] += 1;
                }
            }
        }
        if (cache.isPriorityCaster[i] && !cache.isOther[i]) {
            const mHp = cache.maxHp[i];
            const arm = cache.armor[i];
            const dr = eIdx > 0 && eIdx <= K.MAX_TRAIT_SLOTS ? (drPcts[eIdx] ?? 0) : 0;
            sumMaxHp += mHp;
            sumEhp += (mHp * (1.0 + 0.06 * mathMax(0.0, arm))) / mathMax(drFloor, 1.0 - 0.01 * dr);
            prioCnt += 1;
        }
    }
    if (prioCnt > 0) {
        const inv = 1.0 / prioCnt;
        S.teamMedianMaxHp[teamSlot] = sumMaxHp * inv;
        S.teamMedianEhp[teamSlot] = sumEhp * inv;
    }
}

function recomputeNokAccForEnt(entIdx: number, now: number): void {
    if (entIdx <= 0 || entIdx > K.MAX_TRAIT_SLOTS) return;
    const gStamp = S.nokGlobalStamp;
    if (gStamp <= 0) return;
    let dmg = 0.0;
    let minImp = 1e12;
    let flags = 0;
    for (let k = 0; k < K.NOK_SLOTS; k++) {
        if (S.nokTargetEnt[k] === entIdx && S.nokImpactAt[k] > now) {
            flags |= 1;
            const d = S.nokDmg[k];
            dmg += d;
            if (S.nokImpactAt[k] < minImp) minImp = S.nokImpactAt[k];
            if (S.nokDodgeable[k] === 1 && (S.nokIsSpell[k] === 1 || d >= TACTICAL.dodgeDamage)) {
                flags |= 2;
            }
            if (S.nokReflectable[k] === 1) {
                flags |= 4;
            }
            if (S.nokIsStunOrHeavy[k] === 1) {
                flags |= 8;
            }
        }
    }
    if (!Round.actors.seen[entIdx]) Round.actor(entIdx);
    S.nokAccStamp[entIdx] = gStamp;
    S.nokAccDmg[entIdx] = dmg;
    S.nokAccMinImpactAt[entIdx] = minImp;
    S.nokAccFlags[entIdx] = flags;
}

const H = {
    resolveSpecialUnitKindByName(uName: string): number {
        if (uName === "npc_dota_phoenix_sun" || uName.indexOf("phoenix_sun") >= 0) {
            return 2;
        }
        if (uName.indexOf("rattletrap_cog") >= 0) {
            return 3;
        }
        if (uName.indexOf("healing_totem") >= 0) {
            return 4;
        }
        if (
            uName === "ot_prop_blood_chalice" ||
            uName === "ot_prop_chrono_dial" ||
            uName === "ot_prop_flux_pylon"
        ) {
            return 8;
        }
        if (
            uName.indexOf("tombstone") >= 0 ||
            uName.indexOf("shadow_shaman_ward") >= 0 ||
            uName.indexOf("serpent_ward") >= 0 ||
            uName.indexOf("plague_ward") >= 0 ||
            uName.indexOf("death_ward") >= 0 ||
            uName.indexOf("juggernaut_healing_ward") >= 0 ||
            uName.indexOf("healing_ward") >= 0 ||
            uName.indexOf("pugna_nether_ward") >= 0 ||
            uName.indexOf("nether_ward") >= 0 ||
            uName.indexOf("wraith_pact") >= 0 ||
            uName.indexOf("weaver_swarm") >= 0 ||
            uName.indexOf("ink_creature") >= 0 ||
            uName.indexOf("ignis_fatuus") >= 0 ||
            uName.indexOf("lich_ice_spire") >= 0 ||
            uName.indexOf("zeus_cloud") >= 0 ||
            uName.indexOf("zuus_cloud") >= 0
        ) {
            return 1;
        }
        return 0;
    },

    isSpecialPriorityObjectiveEnt(u: CDOTA_BaseNPC, eIdx: number): boolean {
        if (eIdx < 0 || eIdx > K.MAX_TRAIT_SLOTS) return false;
        const sk = S.cachedStaticSpecialKind[eIdx] ?? 0;
        if (sk === 4) return true;
        if ((UnitStateSoA.enemyCombatRole[eIdx] ?? 0) === ENEMY_ROLE_ASSASSIN) return true;
        return u.HasModifier("modifier_ot_mirror_tether");
    },

    resolveUnitStaticTraits(u: CDOTA_BaseNPC, eIdx: number): void {
        if (eIdx < 0 || eIdx > K.MAX_TRAIT_SLOTS) return;
        Round.actor(eIdx);
        const rawHull = mathMax(0, u.GetHullRadius());
        const rawPadHull = mathMax(rawHull, u.GetPaddedCollisionRadius());
        const isCommander = hasUnitFlag(eIdx, UnitFlag.IS_COMMANDER);
        const dresserSoa = (globalThis as unknown as { __otDresserSoA?: DresserScaleSoAPartial }).__otDresserSoA;
        const baseDressedScale = dresserSoa?.dressedBaseScale?.[eIdx];
        const curDressedScale = dresserSoa?.currentTargetScale?.[eIdx];
        const bodyScaleRatio =
            baseDressedScale !== undefined &&
            baseDressedScale > 0 &&
            curDressedScale !== undefined &&
            curDressedScale > 0
                ? curDressedScale / baseDressedScale
                : 1.0;

        let tierVal = 1;
        if (isCommander) {
            tierVal = 5;
        } else if (u.IsAncient() || hasUnitFlag(eIdx, UnitFlag.IS_ENEMY_LEADER)) {
            tierVal = 6;
        } else if (u.IsHero()) {
            tierVal = 4;
        } else if (rawPadHull >= 20) {
            tierVal = 2;
        } else {
            tierVal = rawPadHull <= 9 ? 0 : 1;
        }

        S.cachedStaticHull[eIdx] = rawHull;
        S.cachedStaticPadHull[eIdx] = rawPadHull;
        S.cachedStaticBodyVisR[eIdx] = rawPadHull * 1.45 * bodyScaleRatio;
        S.cachedStaticAtkRange[eIdx] = mathMax(64, u.Script_GetAttackRange());
        S.cachedStaticTier[eIdx] = tierVal;
        S.cachedStaticIsRanged[eIdx] = u.IsRangedAttacker() ? 1 : 0;
        S.cachedStaticIsCommander[eIdx] = isCommander ? 1 : 0;
        S.cachedStaticBaseMs[eIdx] = mathMax(1, u.GetBaseMoveSpeed());

        const uName = u.GetUnitName();
        const specKind = this.resolveSpecialUnitKindByName(uName);
        S.cachedStaticSpecialKind[eIdx] = specKind;
        S.cachedStaticManaShield[eIdx] = u.HasAbility("medusa_mana_shield") ? 1 : 0;
        S.cachedStaticIllusion[eIdx] = u.IsIllusion() ? 1 : 0;
        S.cachedStaticHero[eIdx] = u.IsHero() ? 1 : 0;
        S.cachedStaticHeroEligible[eIdx] = isHeroTargetEligible(u, eIdx) ? 1 : 0;
        S.cachedStaticHasInv[eIdx] = u.HasInventory() ? 1 : 0;
        S.cachedStaticIsOther[eIdx] = (specKind >= 1 && specKind <= 3) || u.IsOther() ? 1 : 0;
        S.cachedStaticCanMove[eIdx] = u.HasMovementCapability() ? 1 : 0;
    },

    computeTeamAllyClusters(cache: TeamSpatialCache): void {
        const n = cache.count;
        if (n <= 0) return;
        const clHead = S.clusterCellHead;
        const clNext = S.clusterCellNext;
        const clCol = S.clusterCellCol;
        const clRow = S.clusterCellRow;
        const xs = cache.x;
        const ys = cache.y;
        const cl = cache.allyCluster;
        const isOth = cache.isOther;
        const origX = S.activeArenaOriginX;
        const origY = S.activeArenaOriginY;

        for (let i = 0; i < n; i++) {
            if (isOth[i]) continue;
            let gx = mathFloor((xs[i] - origX + 4160.0) / K.ALLY_CLUSTER_RADIUS);
            let gy = mathFloor((ys[i] - origY + 4160.0) / K.ALLY_CLUSTER_RADIUS);
            if (gx < 0) gx = 0;
            else if (gx >= K.CLUSTER_GRID_DIM) gx = K.CLUSTER_GRID_DIM - 1;
            if (gy < 0) gy = 0;
            else if (gy >= K.CLUSTER_GRID_DIM) gy = K.CLUSTER_GRID_DIM - 1;
            clCol[i] = gx;
            clRow[i] = gy;
            const b = gy * K.CLUSTER_GRID_DIM + gx;
            clNext[i] = clHead[b];
            clHead[b] = i;
        }

        for (let i = 0; i < n; i++) {
            if (isOth[i]) continue;
            const xi = xs[i];
            const yi = ys[i];
            const gx = clCol[i];
            const gy = clRow[i];
            const rMin = gy > 0 ? gy - 1 : 0;
            const rMax = gy + 1 < K.CLUSTER_GRID_DIM ? gy + 1 : K.CLUSTER_GRID_DIM - 1;
            const cMin = gx > 0 ? gx - 1 : 0;
            const cMax = gx + 1 < K.CLUSTER_GRID_DIM ? gx + 1 : K.CLUSTER_GRID_DIM - 1;
            for (let r = rMin; r <= rMax; r++) {
                const rowOff = r * K.CLUSTER_GRID_DIM;
                for (let c = cMin; c <= cMax; c++) {
                    let j = clHead[rowOff + c];
                    while (j >= 0) {
                        if (j > i) {
                            const dx = xs[j] - xi;
                            const dy = ys[j] - yi;
                            if (dx * dx + dy * dy <= K.ALLY_CLUSTER_RADIUS_SQ) {
                                cl[i] += 1;
                                cl[j] += 1;
                            }
                        }
                        j = clNext[j];
                    }
                }
            }
        }

        for (let i = 0; i < n; i++) {
            if (isOth[i]) continue;
            clHead[clRow[i] * K.CLUSTER_GRID_DIM + clCol[i]] = -1;
        }
    },

    seedTeamCommittedIncomingDamage(myCache: TeamSpatialCache, enemyCache: TeamSpatialCache): void {
        const mN = myCache.count;
        const eN = enemyCache.count;
        const estInc = enemyCache.estIncomingDmg;
        const focDps = enemyCache.focusDps15s;
        const lockCnt = enemyCache.lockAttackerCnt;
        for (let j = 0; j < eN; j++) {
            estInc[j] = 0;
            focDps[j] = 0;
            lockCnt[j] = 0;
        }
        if (mN <= 0 || eN <= 0) return;
        const ids = myCache.entIdx;
        const isAtk = myCache.isAttacking;
        const atkTgt = myCache.atkTgtEnt;
        const chaseTgt = S.unitChaseTarget;
        const idxByEnt = enemyCache.idxByEnt;
        const tickSeq = S.unitAiTickSeq;
        const liveNokAtk = S.unitHasLiveNokAtkTick;
        for (let i = 0; i < mN; i++) {
            const uKey = ids[i];
            if (uKey < 0 || uKey > K.MAX_TRAIT_SLOTS) continue;
            if (myCache.isOther[i] && myCache.avgAtkDmg[i] <= TACTICAL.otherAttack) continue;
            const tEnt = chaseTgt[uKey] ?? -1;
            let tIdx = tEnt >= 0 && tEnt <= K.MAX_TRAIT_SLOTS ? idxByEnt[tEnt] : -1;
            if (tIdx < 0) {
                const lNum = atkTgt[i];
                if (lNum >= 0 && lNum <= K.MAX_TRAIT_SLOTS) {
                    tIdx = idxByEnt[lNum];
                }
            }
            if (tIdx < 0) continue;
            const eff = estimateMitigatedDamage(myCache.avgAtkDmg[i], "PHYSICAL", enemyCache.armor[tIdx], enemyCache.mr[tIdx]);
            // Avoid `1.85x` double-count when ranged attacker already has an in-flight `NOK` attack projectile:
            if (isAtk[i] && !(myCache.isRanged[i] && liveNokAtk[uKey] === tickSeq)) {
                estInc[tIdx] += eff * 0.85;
            }
            const dx = enemyCache.x[tIdx] - myCache.x[i];
            const dy = enemyCache.y[tIdx] - myCache.y[i];
            const reachGate = myCache.atkRange[i] + myCache.hull[i] + enemyCache.hull[tIdx] + 220.0;
            if (isAtk[i] || dx * dx + dy * dy <= reachGate * reachGate) {
                const batApprox = mathMax(0.06, 170.0 / mathMax(80.0, myCache.displayAs[i]));
                lockCnt[tIdx] += 1;
                focDps[tIdx] += eff * (1.5 / batApprox);
            }
        }
    },

    ensureAiSpecsBootstrapped(): void {
        if (!IsServer() || S.aiSpecsResolved) return;
        S.aiSpecsResolved = true;
        const dynReq = require as unknown as (this: void, m: string) => unknown;
        const gen = dynReq("data.ai_cast_specs_generated") as {
            DODGE_HAZARD_SPECS?: Readonly<Record<string, DodgeHazardSpec>>;
            AI_CAST_SPECS?: readonly { id: string; isDisable?: boolean }[];
        };
        S.dodgeHazardSpecs = gen.DODGE_HAZARD_SPECS;
        if (gen.AI_CAST_SPECS !== undefined) {
            const disMap: Record<string, true> = {};
            for (let i = 0; i < gen.AI_CAST_SPECS.length; i++) {
                const sp = gen.AI_CAST_SPECS[i];
                if (sp.isDisable) disMap[sp.id] = true;
            }
            S.disableByAbName = disMap;
        }
    },

    registerArenaTacticalZone(
        kind: number,
        team: DotaTeam,
        casterEnt: number,
        caster: CDOTA_BaseNPC,
        x: number,
        y: number,
        radius: number,
        duration: number,
        now: number,
    ): void {
        const slot = S.zoneCursor;
        S.zoneCursor = (slot + 1) & (K.ARENA_ZONE_SLOTS - 1);
        S.zoneKind[slot] = kind;
        S.zoneTeam[slot] = team;
        S.zoneCasterEnt[slot] = casterEnt;
        S.zoneCasterRef[slot] = caster;
        S.zoneX[slot] = x;
        S.zoneY[slot] = y;
        S.zoneRadius[slot] = radius;
        S.zoneExpiresAt[slot] = now + duration;
    },

    rebucketGridEntry(cache: TeamSpatialCache, n: number, x: number, y: number): void {
        const newCol = toSpatialGridCell(x);
        const newRow = toSpatialGridCell(y);
        const newBucket = newRow * K.SPATIAL_HASH_DIM + newCol;
        const oldBucket = cache.gridBucket[n];
        if (oldBucket === newBucket) return;
        if (oldBucket >= 0) {
            let prev = -1;
            let cur = cache.gridHead[oldBucket];
            while (cur >= 0) {
                if (cur === n) {
                    const nxt = cache.gridNext[cur];
                    if (prev >= 0) cache.gridNext[prev] = nxt;
                    else cache.gridHead[oldBucket] = nxt;
                    break;
                }
                prev = cur;
                cur = cache.gridNext[cur];
            }
        }
        cache.gridCol[n] = newCol;
        cache.gridRow[n] = newRow;
        cache.gridBucket[n] = newBucket;
        cache.gridNext[n] = cache.gridHead[newBucket];
        cache.gridHead[newBucket] = n;
        if (newCol < cache.minCol) cache.minCol = newCol;
        if (newCol > cache.maxCol) cache.maxCol = newCol;
        if (newRow < cache.minRow) cache.minRow = newRow;
        if (newRow > cache.maxRow) cache.maxRow = newRow;
    },

    captureSpawnedSpecialUnitsNear(caster: CDOTA_BaseNPC): void {
        const found = FindUnitsInRadius(
            caster.GetTeamNumber(),
            caster.GetAbsOrigin(),
            undefined,
            1250,
            UnitTargetTeam.FRIENDLY,
            UnitTargetType.ALL,
            UnitTargetFlags.MAGIC_IMMUNE_ENEMIES | UnitTargetFlags.INVULNERABLE,
            FindOrder.CLOSEST,
            false,
        );
        for (let i = 0; i < found.length; i++) {
            const u = found[i];
            if (u === undefined || u.IsNull() || u === caster || !u.IsAlive()) continue;
            const nm = u.GetUnitName();
            if (this.resolveSpecialUnitKindByName(nm) > 0) {
                let exists = false;
                for (let s = 0; s < K.SPECIAL_ENT_SLOTS; s++) {
                    if (S.specialEnts[s] === u) {
                        exists = true;
                        break;
                    }
                }
                if (!exists) {
                    const idx = S.specialCursor;
                    S.specialCursor = (idx + 1) & (K.SPECIAL_ENT_SLOTS - 1);
                    S.specialEnts[idx] = u;
                }
            }
        }
    },

    recomputeActiveHazCountByTeam(now: number): void {
        let cGood = 0;
        let cBad = 0;
        for (let h = 0; h < K.HAZARD_SLOTS; h++) {
            if (S.hazState[h] !== 0 && S.hazImpactAt[h] + 0.10 >= now) {
                const tm = S.hazTeam[h];
                if (tm === DotaTeam.GOODGUYS) cGood += 1;
                else if (tm === DotaTeam.BADGUYS) cBad += 1;
            }
        }
        S.activeHazCountByTeam[0] = cGood;
        S.activeHazCountByTeam[1] = cBad;
    },

    writeHazardSlot(
        slot: number,
        stateVal: number,
        abName: string,
        spec: DodgeHazardSpec,
        caster: CDOTA_BaseNPC,
        ability: CDOTABaseAbility,
        now: number,
        preserveSeq: boolean,
    ): void {
        const cPos = caster.GetAbsOrigin();
        const curTgt = ability.GetCursorTarget();
        const hasUnitTgt = curTgt !== undefined && !curTgt.IsNull();
        const beh = getSafeBehaviorBits(ability);
        const curPos = !hasUnitTgt && (beh & AbilityBehavior.NO_TARGET) === 0 ? ability.GetCursorPosition() : ZERO_VEC;
        const isNoTgtOrZero = !hasUnitTgt && ((beh & AbilityBehavior.NO_TARGET) !== 0 || (curPos.x === 0 && curPos.y === 0));

        let endX: number;
        let endY: number;
        let dx: number;
        let dy: number;
        let dLen: number;

        if (isNoTgtOrZero) {
            const fwd = caster.GetForwardVector();
            dx = fwd.x;
            dy = fwd.y;
            endX = cPos.x;
            endY = cPos.y;
            dLen = 0.0;
        } else {
            if (hasUnitTgt) {
                const tp = curTgt!.GetAbsOrigin();
                endX = tp.x;
                endY = tp.y;
            } else {
                endX = curPos.x;
                endY = curPos.y;
            }
            dx = endX - cPos.x;
            dy = endY - cPos.y;
            dLen = mathSqrt(dx * dx + dy * dy);
            if (dLen > 8.0) {
                dx /= dLen;
                dy /= dLen;
            } else {
                const fwd = caster.GetForwardVector();
                dx = fwd.x;
                dy = fwd.y;
            }
        }

        let kindCode = spec.kind === "RAY" ? 0 : spec.kind === "CIRCLE" ? 1 : spec.kind === "CONE" ? 2 : 3;
        if (abName === "ot_nevermore_shadowraze") {
            // Triple Shadowraze fires along cursor direction (`200/450/700u`, `250u` radius -> `950u` ray),
            // already resolved into `(dx, dy)` above (with `GetForwardVector()` fallback when cursor is <= 8u):
            const razeLen = spec.range > 0 ? spec.range : 950.0;
            kindCode = 0;
            endX = cPos.x + dx * razeLen;
            endY = cPos.y + dy * razeLen;
            dLen = razeLen;
        }

        const cp = mathMax(0.0, ability.GetCastPoint());
        const spd = spec.speed;
        const starforge = abName === "item_ot_tw_starforge";
        const rng = starforge ? ability.GetCastRange(ZERO_VEC, curTgt)
            : spec.range > 0 ? spec.range : mathMax(450, ability.GetCastRange(ZERO_VEC, curTgt));
        const castDoneAt = stateVal === 1 ? now + cp : now;
        const postDur = starforge ? ability.GetSpecialValueFor("land_time") :
            kindCode === 0 && spd > 0
                ? rng / spd
                : kindCode === 1 && spd > 0
                  ? dLen / spd + mathMax(0.0, spec.delay)
                  : kindCode === 2 && spd > 0
                    ? mathMax(spec.delay, rng / spd)
                    : spec.delay > 0
                      ? spec.delay
                      : 0.14;

        let rawDmg = readAbilityDamage(ability, abName);
        if (rawDmg <= 0) {
            const sv = ability.GetSpecialValueFor("damage");
            rawDmg = sv > 0 ? sv : spec.isStunOrLethal ? TACTICAL.lethalHazardDamage : TACTICAL.hazardDamage;
        }

        const isExpandingWave =
            abName === "tidehunter_ravage" ||
            abName === "nevermore_requiem" ||
            abName === "queenofpain_scream_of_pain";
        const rad = starforge ? ability.GetAOERadius() : isExpandingWave
            ? mathMax(spec.radius, rng)
            : spec.radius > 0
              ? spec.radius
              : mathMax(125, ability.GetAOERadius());

        if (!preserveSeq || (S.hazSeq[slot] ?? 0) <= 0) {
            const nextHSeq = S.hazSeqGen + 1;
            S.hazSeqGen = nextHSeq;
            S.hazSeq[slot] = nextHSeq;
        }
        S.hazState[slot] = stateVal;
        S.hazKind[slot] = kindCode;
        S.hazTeam[slot] = caster.GetTeamNumber();
        S.hazCasterEnt[slot] = caster.entindex() as number;
        S.hazTargetEnt[slot] = hasUnitTgt ? (curTgt!.entindex() as number) : -1;
        S.hazCasterRef[slot] = caster;
        S.hazAbRef[slot] = ability;
        S.hazStartX[slot] = cPos.x;
        S.hazStartY[slot] = cPos.y;
        S.hazEndX[slot] = kindCode === 1 && dLen <= 8.0 ? cPos.x : endX;
        S.hazEndY[slot] = kindCode === 1 && dLen <= 8.0 ? cPos.y : endY;
        S.hazDirX[slot] = dx;
        S.hazDirY[slot] = dy;
        S.hazRadius[slot] = rad;
        S.hazRange[slot] = rng;
        S.hazSpeed[slot] = spd;
        if (stateVal === 1) S.hazSpawnAt[slot] = now;
        else if (S.hazSpawnAt[slot] <= 0) S.hazSpawnAt[slot] = now;
        S.hazCastCompleteAt[slot] = castDoneAt;
        S.hazImpactAt[slot] = castDoneAt + postDur;
        S.hazEstDmg[slot] = rawDmg;
        S.hazIsStunOrLethal[slot] = spec.isStunOrLethal ? 1 : 0;
        S.hazPiercesBkb[slot] = spec.piercesBkb ? 1 : 0;
    },

    updateTeamSpikeAndEggState(
        myCache: TeamSpatialCache,
        enemyCache: TeamSpatialCache,
        tSlot: 0 | 1,
        now: number,
    ): void {
        let spikeNow = 0;
        let eggIdx = -1;
        const eN = enemyCache.count;

        for (let i = 0; i < eN; i++) {
            const u = enemyCache.ent[i];
            if (u === undefined || u.IsNull()) continue;
            const eIdx = enemyCache.entIdx[i];
            if (eIdx >= 0 && eIdx <= K.MAX_TRAIT_SLOTS && S.cachedStaticSpecialKind[eIdx] === 2) {
                eggIdx = i;
            }
            if (spikeNow === 0 && enemyCache.isPriorityCaster[i] && enemyCache.hpPct[i] > 0.14) {
                if (
                    u.HasModifier("modifier_sven_gods_strength") ||
                    u.HasModifier("modifier_ot_oh_sven_crusade") ||
                    u.HasModifier("modifier_terrorblade_metamorphosis") ||
                    u.HasModifier("modifier_abaddon_borrowed_time") ||
                    u.HasModifier("modifier_ursa_enrage") ||
                    u.HasModifier("modifier_troll_warlord_battle_trance") ||
                    u.HasModifier("modifier_ot_overhaul_troll_free_trance") ||
                    u.HasModifier("modifier_muerta_pierce_the_veil_buff") ||
                    u.HasModifier("modifier_juggernaut_blade_fury") ||
                    u.HasModifier("modifier_life_stealer_rage") ||
                    u.HasModifier("modifier_black_king_bar_immune") ||
                    u.HasModifier("modifier_ot_tw_bkb_avatar") ||
                    u.HasModifier("modifier_item_satanic_unholy") ||
                    u.HasModifier("modifier_ot_tw_satanic_unholy")
                ) {
                    spikeNow = 1;
                }
            }
        }

        if (S.teamEnemySpikeActive[tSlot] === 1 && spikeNow === 0) {
            S.teamPunishUntil[tSlot] = now + 4.5;
        }
        S.teamEnemySpikeActive[tSlot] = spikeNow;

        if (eggIdx < 0) {
            S.teamEggActive[tSlot] = false;
            S.teamEggAllIn[tSlot] = false;
            return;
        }

        const eggEnt = enemyCache.ent[eggIdx]!;
        const ex = enemyCache.x[eggIdx];
        const ey = enemyCache.y[eggIdx];
        const eHull = enemyCache.hull[eggIdx];
        S.teamEggActive[tSlot] = true;
        S.teamEggX[tSlot] = ex;
        S.teamEggY[tSlot] = ey;

        const sunMod = eggEnt.FindModifierByName("modifier_phoenix_sun");
        const tRem = sunMod !== undefined && !sunMod.IsNull() && sunMod.GetRemainingTime() > 0 ? sunMod.GetRemainingTime() : 4.5;
        const sunAb = sunMod !== undefined && !sunMod.IsNull() ? sunMod.GetAbility() : undefined;
        const maxHitsKv = sunAb !== undefined && !sunAb.IsNull() ? sunAb.GetSpecialValueFor("max_hero_attacks") : 0;
        const eggMaxHp = enemyCache.maxHp[eggIdx];
        const hRem =
            eggMaxHp <= 24
                ? mathMax(1.0, enemyCache.hp[eggIdx])
                : mathMax(1.0, math.ceil(enemyCache.hpPct[eggIdx] * (maxHitsKv > 0 ? maxHitsKv : 8.0)));

        let estAllyHits = 0.0;
        const mN = myCache.count;
        for (let j = 0; j < mN; j++) {
            const mu = myCache.ent[j];
            if (mu === undefined || myCache.isStunned[j] || myCache.isHexed[j] || mu.IsDisarmed()) continue;
            // Vanilla Supernova counts RealHero attacks (and on BADGUYS allow priority leaders if creature-wrapped):
            if (!mu.IsRealHero() && !(tSlot === 1 && myCache.isPriorityCaster[j])) continue;
            const dx = ex - myCache.x[j];
            const dy = ey - myCache.y[j];
            const d = mathSqrt(dx * dx + dy * dy);
            if (d > 1550.0) continue;
            const reach = myCache.atkRange[j] + myCache.hull[j] + eHull;
            const tClose = d <= reach ? 0.0 : (d - reach) / mathMax(120.0, myCache.idealMs[j]);
            const tFight = tRem - tClose - 0.12;
            if (tFight > 0.05) {
                const secPerAtk = mathMax(0.06, mu.GetSecondsPerAttack(false));
                estAllyHits += 1.0 + mathFloor(tFight / secPerAtk);
            }
        }

        S.teamEggAllIn[tSlot] = estAllyHits >= 1.15 * hRem;
    },

    computeObjectiveAndFutilityBias(
        candEnt: CDOTA_BaseNPC,
        enemyCache: TeamSpatialCache,
        i: number,
        eEntIdx: number,
        dFlags: number,
        dSq: number,
    ): void {
        let fut = 0;
        let bias = 0;
        const inB = eEntIdx >= 0 && eEntIdx <= K.MAX_TRAIT_SLOTS;

        if ((dFlags & TargetDefenseFlag.ILLUSION) !== 0 && enemyCache.hp[i] > TACTICAL.illusionHp) {
            fut += inB && hasUnitFlag2(eEntIdx, UnitFlag2.STRONG_ILLUSION) ? 120000 : 3200000;
        }

        const specKind = inB ? (S.cachedStaticSpecialKind[eEntIdx] ?? 0) : 0;
        if (specKind === 4 || candEnt.HasModifier("modifier_ot_mirror_tether")) {
            bias = -1800000;
        } else if (
            inB &&
            fut === 0 &&
            (UnitStateSoA.enemyCombatRole[eEntIdx] ?? 0) === ENEMY_ROLE_ASSASSIN &&
            dSq <= 950.0 * 950.0
        ) {
            bias = -620000;
        } else if (
            inB &&
            (specKind === 8 || candEnt.HasModifier("modifier_ot_edict_shatter_prop")) &&
            dSq <= 550.0 * 550.0
        ) {
            bias = -260000;
        }

        S.objFutilityDelta = fut;
        S.objSpecialBias = bias;
    },

    computeFocusSyncBonus(
        uKey: number,
        myTeam: DotaTeam,
        enemyCache: TeamSpatialCache,
        i: number,
        inFlightDmg: number,
        rawPool: number,
        futilityPen: number,
        overkillPen: number,
    ): number {
        if (futilityPen !== 0 || overkillPen !== 0) return 0;
        const lockCnt = enemyCache.lockAttackerCnt[i] ?? 0;
        if (lockCnt < 1) return 0;
        const myCache = getTeamCache(myTeam);
        const mCi = uKey >= 0 && uKey <= K.MAX_TRAIT_SLOTS ? myCache.idxByEnt[uKey] : -1;
        const targetEnt = enemyCache.entIdx[i];
        const myAtkTgt = mCi >= 0 ? myCache.atkTgtEnt[mCi] : -1;
        const alreadyCommitted =
            (uKey >= 0 && uKey <= K.MAX_TRAIT_SLOTS && (S.unitChaseTarget[uKey] ?? -1) === targetEnt) ||
            myAtkTgt === targetEnt;
        let selfDps15 = 0;
        if (!alreadyCommitted) {
            const myAvg = mCi >= 0 ? myCache.avgAtkDmg[mCi] : uKey >= 0 && uKey <= K.MAX_TRAIT_SLOTS ? (S.cachedUnitAvgDmg[uKey] ?? TACTICAL.standardAttack) : TACTICAL.standardAttack;
            const myAs = mCi >= 0 ? myCache.displayAs[mCi] : 100.0;
            const selfEff = estimateMitigatedDamage(myAvg, "PHYSICAL", enemyCache.armor[i], enemyCache.mr[i]);
            selfDps15 = selfEff * (1.5 / mathMax(0.06, 170.0 / mathMax(80.0, myAs)));
        }
        const d15 = inFlightDmg + (enemyCache.focusDps15s[i] ?? 0.0) + selfDps15;
        const rho = d15 / mathMax(1.0, rawPool);
        return -mathMin(
            420000.0,
            260000.0 * mathMin(1.25, rho) + 55000.0 * mathMin(3, lockCnt) + (rho >= 0.90 ? 95000.0 : 0.0),
        );
    },

    computeArchetypeTargetBias(
        uKey: number,
        enemyCache: TeamSpatialCache,
        i: number,
        dSq: number,
        effRange: number,
        trueEhp: number,
        futilityPen: number,
        overkillPen: number,
    ): number {
        if (futilityPen !== 0 || overkillPen !== 0 || enemyCache.isOther[i] || uKey < 0 || uKey > K.MAX_TRAIT_SLOTS) {
            return 0;
        }
        const arch = S.cachedUnitArchetype[uKey] ?? 1;
        const isRoleAssassin = UnitStateSoA.enemyCombatRole[uKey] === ENEMY_ROLE_ASSASSIN;
        if (arch === 4 || isRoleAssassin) {
            if (dSq > (effRange + 820.0) * (effRange + 820.0)) return 0;
            return (
                (1.0 - enemyCache.hpPct[i]) * 260000 +
                (enemyCache.isRanged[i] || enemyCache.isChanneling[i] ? 155000 : 0) +
                mathMax(0.0, 1.0 - trueEhp / TACTICAL.assassinEhp) * 145000 +
                (enemyCache.isPriorityCaster[i] ? 80000 : 0)
            );
        }
        if (arch === 3) {
            if (dSq > (effRange + 600.0) * (effRange + 600.0)) return 0;
            return (enemyCache.isRanged[i] || enemyCache.isPriorityCaster[i] ? 90000 : 0) + (1.0 - enemyCache.hpPct[i]) * 70000;
        }
        if (arch === 5) {
            if (dSq > (effRange + 650.0) * (effRange + 650.0)) return 0;
            return mathMax(0.0, 1.0 - enemyCache.mr[i]) * 100000 + (enemyCache.isPriorityCaster[i] ? 40000 : 0);
        }
        if (arch === 6) {
            return enemyCache.isMarked[i] ? 120000 : 0;
        }
        if (arch === 2) {
            return dSq <= effRange * effRange ? 40000 : 0;
        }
        return 0;
    },

    scoreChaseEnemyCandidate(
        i: number,
        myTeam: DotaTeam,
        uKey: number,
        ux: number,
        uy: number,
        baseAtkRange: number,
        isRanged: boolean,
        enemyCache: TeamSpatialCache,
        now: number,
    ): void {
        const candEnt = enemyCache.ent[i];
        if (candEnt === undefined || candEnt.IsNull() || candEnt.IsUnselectable()) return;
        const uCleaveMkb = uKey >= 0 && uKey <= K.MAX_TRAIT_SLOTS ? S.cachedUnitCleaveAndMkb[uKey] : 0;
        const hasMagicAtk = (uCleaveMkb & 4) !== 0;
        if (enemyCache.isAtkImmune[i] && (!hasMagicAtk || enemyCache.isOther[i])) return;

        const dSq = (enemyCache.x[i] - ux) * (enemyCache.x[i] - ux) + (enemyCache.y[i] - uy) * (enemyCache.y[i] - uy);
        const effRange = baseAtkRange + enemyCache.hull[i];
        const effRangeSq = effRange * effRange;

        // 1. Target Futility Vetoes & Special Priority (`TargetDefenseFlag` v2):
        const dFlags = getTargetDefenseFlags(enemyCache, i);
        const eEntIdx = enemyCache.entIdx[i];

        let futilityPen = 0;
        if ((dFlags & TargetDefenseFlag.BORROWED_TIME) !== 0) {
            futilityPen += 25000000; // Damage heals Abaddon!
        } else if ((dFlags & TargetDefenseFlag.WRAITH_GHOST) !== 0) {
            futilityPen += 22000000;
        } else if ((dFlags & TargetDefenseFlag.WINTERS_CURSE) !== 0) {
            futilityPen += 20000000;
        } else if ((dFlags & TargetDefenseFlag.AEON_DISK) !== 0) {
            futilityPen += 18000000;
        } else if ((dFlags & TargetDefenseFlag.ETHEREAL_GHOST) !== 0 && !hasMagicAtk) {
            futilityPen += 25000000; // Immune to physical right-clicks!
        } else if ((dFlags & TargetDefenseFlag.CHEAT_DEATH_1HP) !== 0 && enemyCache.hpPct[i] <= 0.12) {
            futilityPen += 14000000; // Clamped at 1 HP!
        }
        this.computeObjectiveAndFutilityBias(candEnt, enemyCache, i, eEntIdx, dFlags, dSq);
        futilityPen += S.objFutilityDelta;

        if ((dFlags & (TargetDefenseFlag.BLADE_MAIL | TargetDefenseFlag.SPIKED_CARAPACE)) !== 0) {
            const myCache = getTeamCache(myTeam);
            const mCi = uKey >= 0 && uKey <= K.MAX_TRAIT_SLOTS ? myCache.idxByEnt[uKey] : -1;
            if (mCi >= 0) {
                const myHpPct = myCache.hpPct[mCi];
                if (myHpPct < 0.32) {
                    const me = myCache.ent[mCi];
                    if (
                        me !== undefined &&
                        !me.IsDebuffImmune() &&
                        !me.IsMagicImmune() &&
                        !me.HasModifier("modifier_ot_tw_satanic_unholy") &&
                        !me.HasModifier("modifier_item_satanic_unholy")
                    ) {
                        futilityPen += 1800000;
                    } else {
                        futilityPen += 650000;
                    }
                } else if (myHpPct < 0.45) {
                    futilityPen += 650000;
                }
            }
        }

        // 2. `Supernova` Egg Hit-Race, Critical Objectives, Assassin & `PRIORITY_WARD` Priority:
        let specialBias = S.objSpecialBias;
        if ((dFlags & TargetDefenseFlag.SUPERNOVA_EGG) !== 0) {
            if (shouldAllInSupernovaEgg(myTeam)) {
                specialBias = -950000;
            } else {
                futilityPen += 19000000;
            }
        } else if (specialBias === 0 && (dFlags & TargetDefenseFlag.PRIORITY_WARD) !== 0) {
            const specKind = eEntIdx >= 0 && eEntIdx <= K.MAX_TRAIT_SLOTS ? (S.cachedStaticSpecialKind[eEntIdx] ?? 1) : 1;
            if (specKind === 3) {
                if (!isRanged && dSq <= 210.0 * 210.0) {
                    specialBias = -380000;
                }
            } else if (isRanged) {
                specialBias = dSq <= (effRange + 320.0) * (effRange + 320.0) ? -720000 : -240000;
            } else if (dSq <= 280.0 * 280.0) {
                specialBias = -340000;
            }
        }

        // 3. True EHP (`Medusa Mana Shield`: `hp + mana * 2.4` + Solar Barrier from cached `dFlags`) & `NOK` `0.70x` Buffered Anti-Overkill:
        const inFlightDmg = getInFlightDamageOnEnt(eEntIdx, now) * 0.70;
        const rawPool =
            enemyCache.hp[i] +
            ((dFlags & TargetDefenseFlag.MANA_SHIELD) !== 0 ? enemyCache.mana[i] * 2.4 : 0.0) +
            ((dFlags & TargetDefenseFlag.SOLAR_BARRIER) !== 0 ? TACTICAL.solarBarrier : 0.0);
        const remHp = rawPool - inFlightDmg - enemyCache.estIncomingDmg[i];
        const overkillPen =
            inFlightDmg + enemyCache.estIncomingDmg[i] >= 1.25 * rawPool + TACTICAL.overkillBuffer &&
            enemyCache.tier[i] < 6 &&
            !enemyCache.isCommander[i] &&
            enemyCache.count > 1
                ? 1350000
                : 0;

        // Keep a started claim in reach, without chasing or overriding dangerous targets.
        if (myTeam === DotaTeam.GOODGUYS && futilityPen === 0 && overkillPen === 0 &&
            dSq <= (effRange + 100) * (effRange + 100) && now < (UnitStateSoA.edictClaimUntil[eEntIdx] ?? 0) &&
            hasUnitFlag(uKey, UnitFlag.IS_COMMANDER)) {
            specialBias = mathMin(specialBias, -225000);
        }

        // 4. Taylor (1974) Lanchester Optimal Focus-Fire Index `c * mu = ThreatDPS / EHP`:
        const trueEhp = mathMax(
            TACTICAL.minimumTargetEhp,
            mathMax(1.0, rawPool - inFlightDmg) / mathMax(0.12, armorPhysMultiplier(enemyCache.armor[i])),
        );
        const cMu =
            (mathMax(TACTICAL.minimumThreat, enemyCache.avgAtkDmg[i]) *
                (enemyCache.isRanged[i] ? 1.35 : 1.0) *
                (enemyCache.isPriorityCaster[i] ? 1.65 : 1.0) *
                (enemyCache.isChanneling[i] ? 1.85 : 1.0)) /
            trueEhp;
        const focusSyncBonus = this.computeFocusSyncBonus(
            uKey,
            myTeam,
            enemyCache,
            i,
            inFlightDmg,
            rawPool,
            futilityPen,
            overkillPen,
        );

        // 5. Dynamic Archetype & Executioner Target Bias (`1..6`, symmetric across teams):
        const archBias = this.computeArchetypeTargetBias(
            uKey,
            enemyCache,
            i,
            dSq,
            effRange,
            trueEhp,
            futilityPen,
            overkillPen,
        );

        const navScore =
            dSq +
            overkillPen +
            futilityPen +
            specialBias +
            (futilityPen === 0 && overkillPen === 0 ? -mathMin(180000, cMu * 135000) : 0) +
            (dSq <= (effRange + 450.0) * (effRange + 450.0) ? focusSyncBonus * 0.5 : 0) -
            archBias;
        if (navScore < S.chaseNearestNavScore) {
            S.chaseNearestNavScore = navScore;
            S.chaseNearestIdx = i;
        }
        const marked = enemyCache.isMarked[i] && futilityPen < 5000000;
        if (marked && dSq < S.chaseFocusDistSq) {
            S.chaseFocusDistSq = dSq;
            S.chaseFocusIdx = i;
        }
        if (dSq <= effRangeSq && futilityPen < 15000000) {
            const effRemPct = remHp > 0 ? remHp / mathMax(1.0, enemyCache.maxHp[i]) : enemyCache.hpPct[i];
            const s =
                dSq +
                (overkillPen === 0 && effRemPct <= 0.2 ? -35000 : 0) +
                (marked ? -500000 : 0) +
                specialBias +
                (overkillPen === 0 ? -mathMin(420000, cMu * 310000) : 0) +
                focusSyncBonus -
                archBias * 1.25 +
                futilityPen +
                (overkillPen > 0 ? 950000 : 0);
            if (s < S.chaseInRangeScore) {
                S.chaseInRangeScore = s;
                S.chaseInRangeIdx = i;
            }
        }
    },

    tryStepArenaZonePeelAndFieldMicro(
        unit: CDOTA_BaseNPC,
        myTeam: DotaTeam,
        uEntIdx: EntityIndex,
        uKey: number,
        myCache: TeamSpatialCache,
        enemyCache: TeamSpatialCache,
        myCacheIdx: number,
        ux: number,
        uy: number,
        uz: number,
        atkReach: number,
        chosenIdx: number,
        atkTiming: number,
        allowBackswingStep: boolean,
        now: number,
    ): boolean {
        if (!Nav.canSpendOrderBudget(true, myTeam)) return false;
        const myPadHull = myCacheIdx >= 0 ? myCache.padHull[myCacheIdx] : 20.0;
        const tx = enemyCache.x[chosenIdx];
        const ty = enemyCache.y[chosenIdx];
        const dSq = (tx - ux) * (tx - ux) + (ty - uy) * (ty - uy);
        const chosenEnt = enemyCache.ent[chosenIdx]!;
        const chosenEntNum = enemyCache.entIdx[chosenIdx];
        const origX = S.activeArenaOriginX;
        const origY = S.activeArenaOriginY;
        const clampHalfX = S.activeArenaClampHalfX;
        const clampHalfY = S.activeArenaClampHalfY;

        // 1. Hard Arena Zone Denial (`Chronosphere`, `Black Hole`, `Wukong 780+120=900u` ring break, losing `Supernova 1200u`):
        const tSlot: 0 | 1 = myTeam === DotaTeam.BADGUYS ? 1 : 0;
        if (S.teamEggActive[tSlot] && !S.teamEggAllIn[tSlot]) {
            const ex = S.teamEggX[tSlot];
            const ey = S.teamEggY[tSlot];
            const edx = ux - ex;
            const edy = uy - ey;
            const edSq = edx * edx + edy * edy;
            if (edSq < 1210.0 * 1210.0) {
                const ed = mathMax(1.0, mathSqrt(edSq));
                const rawGx = ex + (edx / ed) * 1260.0;
                const rawGy = ey + (edy / ed) * 1260.0;
                if (now >= (S.unitNextMoveTime[uKey] ?? 0) && Nav.computeCornerEscapePoint(uKey, ux, uy, uz, ex, ey, rawGx, rawGy, origX, origY, clampHalfX, clampHalfY, now, clampUnitArenaX, clampUnitArenaY)) {
                    const gx = Nav.getOutCarrotX();
                    const gy = Nav.getOutCarrotY();
                    const gz = Nav.getOutCarrotZ();
                    S.unitNextMoveTime[uKey] = now + 0.30;
                    S.unitLastGoalX[uKey] = gx;
                    S.unitLastGoalY[uKey] = gy;
                    if (issueDirectMovePos(unit, uEntIdx, gx, gy, gz)) {
                        Nav.consumeOrderBudget(true, myTeam);
                        return true;
                    }
                }
            }
        }

        for (let z = 0; z < K.ARENA_ZONE_SLOTS; z++) {
            const zk = S.zoneKind[z];
            if (zk === 0 || now >= S.zoneExpiresAt[z]) continue;
            if (zk === 4) continue; // Magnetic Field handled below
            if (zk !== 1 && S.zoneTeam[z] === myTeam) continue;
            if (
                zk === 1 &&
                (S.zoneCasterEnt[z] === uKey || unit.HasModifier("modifier_faceless_void_chronosphere_speed"))
            ) {
                continue;
            }
            const zx = S.zoneX[z];
            const zy = S.zoneY[z];
            const zr = S.zoneRadius[z];
            // For enemy `Monkey King Wukong's Command` (`zk === 3`, `zr = 780`), pull `120u` outside (`900u`) to break/deny it!
            const denyR = zk === 3 ? zr + 120.0 : zr + myPadHull + 55.0;
            const zdx = ux - zx;
            const zdy = uy - zy;
            const zdSq = zdx * zdx + zdy * zdy;
            if (zdSq < denyR * denyR) {
                if (zk === 5 && !allowBackswingStep) continue;
                const zd = mathSqrt(zdSq);
                const dirX = zd > 4.0 ? zdx / zd : (uKey & 1) === 0 ? 1.0 : -1.0;
                const dirY = zd > 4.0 ? zdy / zd : 0.0;
                const targetOutR = zk === 3 ? zr + 135.0 : denyR + 55.0;
                const rawGx = zx + dirX * targetOutR;
                const rawGy = zy + dirY * targetOutR;
                if (
                    now >= (S.unitNextMoveTime[uKey] ?? 0) &&
                    Nav.computeCornerEscapePoint(uKey, ux, uy, uz, zx, zy, rawGx, rawGy, origX, origY, clampHalfX, clampHalfY, now, clampUnitArenaX, clampUnitArenaY)
                ) {
                    const gx = Nav.getOutCarrotX();
                    const gy = Nav.getOutCarrotY();
                    const gz = Nav.getOutCarrotZ();
                    S.unitNextMoveTime[uKey] = now + 0.28;
                    S.unitLastGoalX[uKey] = gx;
                    S.unitLastGoalY[uKey] = gy;
                    Nav.setUnitLocoLease(uKey, now + 0.26);
                    if (issueDirectMovePos(unit, uEntIdx, gx, gy, gz)) {
                        Nav.consumeOrderBudget(true, myTeam);
                        return true;
                    }
                }
            }
        }

        if (atkTiming !== 0 && !allowBackswingStep) return false;

        // 2. Step inside allied/enemy `Arc Warden Magnetic Field` (`<= 270u`) when lacking `MKB`:
        const lacksMkb = (S.cachedUnitCleaveAndMkb[uKey] & 2) === 0;
        if (lacksMkb && now >= (S.unitNextMoveTime[uKey] ?? 0)) {
            for (let z = 0; z < K.ARENA_ZONE_SLOTS; z++) {
                if (S.zoneKind[z] !== 4 || now >= S.zoneExpiresAt[z]) continue;
                const bx = S.zoneX[z];
                const by = S.zoneY[z];
                const zr = S.zoneRadius[z];
                const maxReach = zr + 270.0;
                const bdx = bx - ux;
                const bdy = by - uy;
                const bdSq = bdx * bdx + bdy * bdy;
                const isAlliedField = S.zoneTeam[z] === myTeam;
                if (isAlliedField) {
                    // Step inside nearby allied Magnetic Field (`<= 270u` from bubble edge) if target stays in range:
                    const innerR = mathMax(64.0, zr - 55.0);
                    if (bdSq > innerR * innerR && bdSq <= maxReach * maxReach) {
                        const bd = mathSqrt(bdSq);
                        const stepR = mathMax(64.0, zr - 80.0);
                        const stepX = clampUnitArenaX(bx - (bdx / bd) * stepR);
                        const stepY = clampUnitArenaY(by - (bdy / bd) * stepR);
                        const keepRange = (tx - stepX) * (tx - stepX) + (ty - stepY) * (ty - stepY) <= (atkReach + 24.0) * (atkReach + 24.0);
                        if (keepRange && Nav.queryArenaCellWalkableAndZ(stepX, stepY, uz, 44.0)) {
                            const stepZ = Nav.getArenaCellZ(stepX, stepY);
                            S.unitNextMoveTime[uKey] = now + 0.30;
                            S.unitLastGoalX[uKey] = stepX;
                            S.unitLastGoalY[uKey] = stepY;
                            Nav.leaseDodgeSidestep(uKey, chosenEntNum, now + 0.24, now);
                            if (issueDirectMovePos(unit, uEntIdx, stepX, stepY, stepZ)) {
                                Nav.consumeOrderBudget(true, myTeam);
                                return true;
                            }
                        }
                    }
                } else {
                    // Enemy Magnetic Field: if `chosenIdx` is inside bubble and we are outside (within `270u` of bubble edge), step inside!
                    const fieldInR = zr + 10.0;
                    const tInField = (tx - bx) * (tx - bx) + (ty - by) * (ty - by) <= fieldInR * fieldInR;
                    const outerR = mathMax(64.0, zr - 45.0);
                    if (tInField && bdSq > outerR * outerR && bdSq <= maxReach * maxReach) {
                        const bd = mathSqrt(bdSq);
                        const stepR = mathMax(64.0, zr - 70.0);
                        const stepX = clampUnitArenaX(bx - (bdx / bd) * stepR);
                        const stepY = clampUnitArenaY(by - (bdy / bd) * stepR);
                        if (Nav.queryArenaCellWalkableAndZ(stepX, stepY, uz, 44.0)) {
                            const stepZ = Nav.getArenaCellZ(stepX, stepY);
                            S.unitNextMoveTime[uKey] = now + 0.30;
                            S.unitLastGoalX[uKey] = stepX;
                            S.unitLastGoalY[uKey] = stepY;
                            Nav.leaseDodgeSidestep(uKey, chosenEntNum, now + 0.24, now);
                            if (issueDirectMovePos(unit, uEntIdx, stepX, stepY, stepZ)) {
                                Nav.consumeOrderBudget(true, myTeam);
                                return true;
                            }
                        }
                    }
                }
            }
            // Fallback if Magnetic Field was already active before observer or on unit modifier directly:
            if (dSq > 260.0 * 260.0 && dSq <= 540.0 * 540.0 && chosenEnt.HasModifier("modifier_arc_warden_magnetic_field_evasion")) {
                const dist = mathSqrt(dSq);
                const stepX = clampUnitArenaX(tx - ((tx - ux) / dist) * 225.0);
                const stepY = clampUnitArenaY(ty - ((ty - uy) / dist) * 225.0);
                if (Nav.queryArenaCellWalkableAndZ(stepX, stepY, uz, 44.0)) {
                    const stepZ = Nav.getArenaCellZ(stepX, stepY);
                    S.unitNextMoveTime[uKey] = now + 0.30;
                    S.unitLastGoalX[uKey] = stepX;
                    S.unitLastGoalY[uKey] = stepY;
                    Nav.leaseDodgeSidestep(uKey, chosenEntNum, now + 0.24, now);
                    if (issueDirectMovePos(unit, uEntIdx, stepX, stepY, stepZ)) {
                        Nav.consumeOrderBudget(true, myTeam);
                        return true;
                    }
                }
            }
        }

        return false;
    },

    tryScoreExtraChaseCandidate(
        idx: number,
        scanStamp: number,
        myTeam: DotaTeam,
        uKey: number,
        ux: number,
        uy: number,
        baseAtkRange: number,
        isRanged: boolean,
        enemyCache: TeamSpatialCache,
        now: number,
    ): void {
        if (idx < 0 || idx >= enemyCache.count || S.unitSeenChaseStamp[idx] === scanStamp) return;
        S.unitSeenChaseStamp[idx] = scanStamp;
        this.scoreChaseEnemyCandidate(idx, myTeam, uKey, ux, uy, baseAtkRange, isRanged, enemyCache, now);
    },

    scanChaseCandidatesForUnit(
        myTeam: DotaTeam,
        uKey: number,
        ux: number,
        uy: number,
        baseAtkRange: number,
        isRanged: boolean,
        enemyCache: TeamSpatialCache,
        now: number,
    ): void {
        const n = enemyCache.count;
        const scanStamp = (S.chaseScanStampSeq % 1000000) + 1;
        S.chaseScanStampSeq = scanStamp;
        S.chaseNearestIdx = -1;
        S.chaseNearestNavScore = 1e15;
        S.chaseInRangeIdx = -1;
        S.chaseInRangeScore = 1e15;
        S.chaseFocusIdx = -1;
        S.chaseFocusDistSq = 1e15;

        const isEnemyAssassin =
            uKey >= 0 &&
            uKey <= K.MAX_TRAIT_SLOTS &&
            UnitStateSoA.enemyCombatRole[uKey] === ENEMY_ROLE_ASSASSIN;
        const localBand = isEnemyAssassin
            ? mathMin(1280.0, baseAtkRange + 880.0)
            : mathMax(640.0, baseAtkRange + 160.0);
        const cMin = mathMax(enemyCache.minCol, toSpatialGridCell(ux - localBand));
        const cMax = mathMin(enemyCache.maxCol, toSpatialGridCell(ux + localBand));
        const rMin = mathMax(enemyCache.minRow, toSpatialGridCell(uy - localBand));
        const rMax = mathMin(enemyCache.maxRow, toSpatialGridCell(uy + localBand));

        for (let r = rMin; r <= rMax; r++) {
            const rowOff = r * K.SPATIAL_HASH_DIM;
            for (let c = cMin; c <= cMax; c++) {
                let i = enemyCache.gridHead[rowOff + c];
                while (i >= 0) {
                    S.unitSeenChaseStamp[i] = scanStamp;
                    this.scoreChaseEnemyCandidate(i, myTeam, uKey, ux, uy, baseAtkRange, isRanged, enemyCache, now);
                    i = enemyCache.gridNext[i];
                }
            }
        }

        const mkCnt = enemyCache.markedCount;
        for (let m = 0; m < mkCnt; m++) {
            this.tryScoreExtraChaseCandidate(
                enemyCache.markedCacheIdx[m],
                scanStamp, myTeam, uKey, ux, uy, baseAtkRange, isRanged, enemyCache, now,
            );
        }
        const spCnt = enemyCache.specialCount;
        for (let s = 0; s < spCnt; s++) {
            this.tryScoreExtraChaseCandidate(
                enemyCache.specialCacheIdx[s],
                scanStamp, myTeam, uKey, ux, uy, baseAtkRange, isRanged, enemyCache, now,
            );
        }

        // Fallback full scan if local band + priority slots did not find a clean target:
        if (S.chaseNearestIdx < 0 || S.chaseNearestNavScore >= 800000) {
            const nearestIsFutile = S.chaseNearestIdx < 0 || S.chaseNearestNavScore >= 15000000;
            const step = nearestIsFutile ? 1 : n > 120 ? 2 : 1;
            const startOff = step > 1 ? (S.unitAiTickSeq + uKey) & 1 : 0;
            for (let i = startOff; i < n; i += step) {
                if (S.unitSeenChaseStamp[i] === scanStamp) continue;
                this.scoreChaseEnemyCandidate(i, myTeam, uKey, ux, uy, baseAtkRange, isRanged, enemyCache, now);
            }
        }
    },

    selectChaseTargetWithHysteresis(
        unit: CDOTA_BaseNPC,
        uKey: number,
        inBounds: boolean,
        ux: number,
        uy: number,
        baseAtkRange: number,
        isRanged: boolean,
        nearestIdx: number,
        inRangeIdx: number,
        focusIdx: number,
        focusDistSq: number,
        enemyCache: TeamSpatialCache,
        now: number,
    ): number {
        const hasMagicAtk = inBounds && (S.cachedUnitCleaveAndMkb[uKey] & 4) !== 0;
        const futileStickyMask =
            TargetDefenseFlag.BORROWED_TIME |
            TargetDefenseFlag.WINTERS_CURSE |
            TargetDefenseFlag.AEON_DISK |
            TargetDefenseFlag.WRAITH_GHOST;

        let stickyCacheIdx = -1;
        const prevStickyNum = inBounds ? (S.unitStickyTarget[uKey] ?? -1) : -1;
        if (
            inBounds &&
            prevStickyNum >= 0 &&
            prevStickyNum <= K.MAX_TRAIT_SLOTS &&
            (S.unitStickyUntil[uKey] ?? 0) > now
        ) {
            const idx = enemyCache.idxByEnt[prevStickyNum];
            const sEnt = idx >= 0 ? enemyCache.ent[idx] : undefined;
            if (idx >= 0 && sEnt !== undefined && !sEnt.IsNull()) {
                const sdx = enemyCache.x[idx] - ux;
                const sdy = enemyCache.y[idx] - uy;
                const sdSq = sdx * sdx + sdy * sdy;
                const sReach = baseAtkRange + enemyCache.hull[idx];
                const sDef = getTargetDefenseFlags(enemyCache, idx);
                const sFutile =
                    sEnt.IsUnselectable() ||
                    (enemyCache.isAtkImmune[idx] && (!hasMagicAtk || enemyCache.isOther[idx])) ||
                    (sDef & futileStickyMask) !== 0 ||
                    ((sDef & TargetDefenseFlag.ETHEREAL_GHOST) !== 0 && !hasMagicAtk) ||
                    ((sDef & TargetDefenseFlag.CHEAT_DEATH_1HP) !== 0 && enemyCache.hpPct[idx] <= 0.12);
                if (sFutile) {
                    S.unitStickyTarget[uKey] = -1;
                    S.unitStickyUntil[uKey] = 0;
                } else if (sdSq <= (sReach + 185.0) * (sReach + 185.0)) {
                    stickyCacheIdx = idx;
                }
            }
        }

        let chaseCacheIdx = -1;
        const prevChaseNum = !isRanged && inBounds ? (S.unitChaseTarget[uKey] ?? -1) : -1;
        if (prevChaseNum >= 0 && prevChaseNum <= K.MAX_TRAIT_SLOTS) {
            const cIdx = enemyCache.idxByEnt[prevChaseNum];
            const cEnt = cIdx >= 0 ? enemyCache.ent[cIdx] : undefined;
            if (cIdx >= 0 && cEnt !== undefined) {
                const cdx = enemyCache.x[cIdx] - ux;
                const cdy = enemyCache.y[cIdx] - uy;
                const cdSq = cdx * cdx + cdy * cdy;
                const cAtkReach = baseAtkRange + enemyCache.hull[cIdx];
                const cDef = getTargetDefenseFlags(enemyCache, cIdx);
                const cFutile =
                    (cDef & futileStickyMask) !== 0 ||
                    ((cDef & TargetDefenseFlag.ETHEREAL_GHOST) !== 0 && !hasMagicAtk) ||
                    ((cDef & TargetDefenseFlag.CHEAT_DEATH_1HP) !== 0 && enemyCache.hpPct[cIdx] <= 0.12);
                if (cFutile) {
                    S.unitChaseTarget[uKey] = -1;
                } else if (
                    !enemyCache.isAtkImmune[cIdx] &&
                    !cEnt.IsUnselectable() &&
                    (enemyCache.seenByOpponent[cIdx] === 1 || unit.CanEntityBeSeenByMyTeam(cEnt))
                ) {
                    const cReach = cAtkReach + 320.0;
                    if (cdSq <= cReach * cReach) {
                        chaseCacheIdx = cIdx;
                    }
                }
            }
        }

        if (focusIdx >= 0 && (!isRanged || focusDistSq <= (baseAtkRange + 220) * (baseAtkRange + 220))) {
            return focusIdx;
        }
        if (inRangeIdx >= 0 && (isRanged || stickyCacheIdx < 0)) {
            return inRangeIdx;
        }
        if (stickyCacheIdx >= 0) {
            return stickyCacheIdx;
        }
        if (chaseCacheIdx >= 0) {
            return chaseCacheIdx;
        }
        return nearestIdx;
    },

    /**
     * Reflect right-click suicide guard (`0` backward kite moves: holds right-click against lethal Blade Mail / Carapace in `FIGHT`).
     */
    tryGuardReflectAttackSuicide(
        unit: CDOTA_BaseNPC,
        myTeam: DotaTeam,
        uEntIdx: EntityIndex,
        _uKey: number,
        myCache: TeamSpatialCache,
        myCacheIdx: number,
        chosenEnt: CDOTA_BaseNPC,
        chosenDef: number,
        ux: number,
        uy: number,
        uz: number,
    ): number {
        if ((chosenDef & (TargetDefenseFlag.BLADE_MAIL | TargetDefenseFlag.SPIKED_CARAPACE)) === 0) return 0;
        const myHpPct = myCacheIdx >= 0 ? myCache.hpPct[myCacheIdx] : unit.GetHealth() / mathMax(1, unit.GetMaxHealth());
        if (myHpPct >= 0.26) return 0;
        if (
            unit.IsDebuffImmune() ||
            unit.IsMagicImmune() ||
            unit.HasModifier("modifier_ot_tw_satanic_unholy") ||
            unit.HasModifier("modifier_item_satanic_unholy") ||
            unit.HasModifier("modifier_abaddon_borrowed_time") ||
            unit.HasModifier("modifier_dazzle_shallow_grave") ||
            unit.HasModifier("modifier_ot_tw_sny_undying")
        ) {
            return 0;
        }
        if (unit.IsAttacking() && unit.GetAttackTarget() === chosenEnt && Nav.canSpendOrderBudget(false, myTeam)) {
            if (issueValidatedOrder(uEntIdx, UnitOrder.HOLD_POSITION, undefined, undefined, getScratchOrderVec(ux, uy, uz))) {
                Nav.consumeOrderBudget(false, myTeam);
                return 2;
            }
        }
        return 1;
    },


    tryStepForcedPikeAttack(
        unit: CDOTA_BaseNPC,
        myTeam: DotaTeam,
        uEntIdx: EntityIndex,
        uKey: number,
        inBounds: boolean,
        enemyCache: TeamSpatialCache,
        now: number,
    ): number {
        // Returns 0 = inactive, 1 = handled (locked/budget), 2 = attack order issued
        if (!inBounds) return 0;
        const forcedEnt = S.unitForcedPikeTarget[uKey] ?? -1;
        if (forcedEnt <= 0) return 0;
        const active = now < (S.unitForcedPikeUntil[uKey] ?? 0) || unit.HasModifier("modifier_item_hurricane_pike_range");
        if (!active) {
            S.unitForcedPikeTarget[uKey] = -1;
            S.unitForcedPikeUntil[uKey] = 0;
            return 0;
        }
        const tCi = forcedEnt <= K.MAX_TRAIT_SLOTS ? enemyCache.idxByEnt[forcedEnt] : -1;
        if (tCi < 0) {
            S.unitForcedPikeTarget[uKey] = -1;
            S.unitForcedPikeUntil[uKey] = 0;
            return 0;
        }
        const tgt = enemyCache.ent[tCi];
        if (
            tgt === undefined ||
            tgt.IsNull() ||
            !tgt.IsAlive() ||
            tgt.IsUnselectable() ||
            tgt.IsInvulnerable() ||
            enemyCache.isAtkImmune[tCi]
        ) {
            S.unitForcedPikeTarget[uKey] = -1;
            S.unitForcedPikeUntil[uKey] = 0;
            return 0;
        }
        const canSee = enemyCache.seenByOpponent[tCi] === 1 || unit.CanEntityBeSeenByMyTeam(tgt);
        if (!canSee) return 0;
        const dFlags = getTargetDefenseFlags(enemyCache, tCi);
        if (
            (dFlags &
                (TargetDefenseFlag.BORROWED_TIME |
                    TargetDefenseFlag.WINTERS_CURSE |
                    TargetDefenseFlag.AEON_DISK |
                    TargetDefenseFlag.WRAITH_GHOST)) !==
            0
        ) {
            S.unitForcedPikeTarget[uKey] = -1;
            S.unitForcedPikeUntil[uKey] = 0;
            return 0;
        }
        if (isUnitActivelyAttackingTarget(unit, uKey, tgt, now)) return 1;
        if (!Nav.canSpendOrderBudget(false, myTeam)) return 1;
        S.unitChaseTarget[uKey] = forcedEnt;
        if (issueDirectAttackTarget(unit, uEntIdx, tgt, tgt.entindex())) {
            if (uKey >= 0 && uKey <= K.MAX_TRAIT_SLOTS) {
                S.unitNextMoveTime[uKey] =
                    now + mathMax(S.chaseHysteresisSec, mathMin(0.85, unit.GetSecondsPerAttack(false) * 0.65 + 0.20));
            }
            Nav.consumeOrderBudget(false, myTeam);
            const eff = estimateMitigatedDamage(
                S.cachedUnitAvgDmg[uKey] ?? TACTICAL.standardAttack,
                "PHYSICAL",
                enemyCache.armor[tCi],
                enemyCache.mr[tCi],
            );
            recordCommittedDamage(enemyCache, tCi, eff * 0.85);
            return 2;
        }
        return 1;
    },

    stepUnitInRangeOrMageStandoff(
        unit: CDOTA_BaseNPC,
        myTeam: DotaTeam,
        uEntIdx: EntityIndex,
        uKey: number,
        inBounds: boolean,
        myCache: TeamSpatialCache,
        enemyCache: TeamSpatialCache,
        myCacheIdx: number,
        ux: number,
        uy: number,
        uz: number,
        chosenIdx: number,
        chosenEnt: CDOTA_BaseNPC,
        chosenEntIdx: EntityIndex,
        chosenEntNum: number,
        chosenDef: number,
        tx: number,
        ty: number,
        dSq: number,
        atkReach: number,
        canSee: boolean,
        myAvgDmg: number,
        now: number,
    ): number {
        // Returns 0 = not handled (proceed to chase), 1 = handled (no new order), 2 = handled (order issued)
        if (canSee && dSq <= atkReach * atkReach) {
            if ((chosenDef & (TargetDefenseFlag.BORROWED_TIME | TargetDefenseFlag.WINTERS_CURSE)) !== 0) {
                if (unit.IsAttacking() && unit.GetAttackTarget() === chosenEnt && Nav.canSpendOrderBudget(false, myTeam)) {
                    if (issueValidatedOrder(uEntIdx, UnitOrder.HOLD_POSITION, undefined, undefined, getScratchOrderVec(ux, uy, uz))) {
                        Nav.consumeOrderBudget(false, myTeam);
                        return 2;
                    }
                }
                return 1;
            }

            const reflectRes = this.tryGuardReflectAttackSuicide(
                unit,
                myTeam,
                uEntIdx,
                uKey,
                myCache,
                myCacheIdx,
                chosenEnt,
                chosenDef,
                ux,
                uy,
                uz,
            );
            if (reflectRes > 0) return reflectRes;

            if (isUnitActivelyAttackingTarget(unit, uKey, chosenEnt, now)) return 1;
            if (
                inBounds &&
                (unit.IsAttacking() || unit.IsMoving()) &&
                S.unitChaseTarget[uKey] === chosenEntNum &&
                now < (S.unitNextMoveTime[uKey] ?? 0)
            ) {
                return 1;
            }
            if (!Nav.canSpendOrderBudget(false, myTeam)) return 1;

            if (inBounds) {
                S.unitChaseTarget[uKey] = chosenEntNum;
                S.unitLastGoalX[uKey] = tx;
                S.unitLastGoalY[uKey] = ty;
            }
            if (issueDirectAttackTarget(unit, uEntIdx, chosenEnt, chosenEntIdx)) {
                if (inBounds) {
                    S.unitNextMoveTime[uKey] =
                        now + mathMax(S.chaseHysteresisSec, mathMin(0.85, unit.GetSecondsPerAttack(false) * 0.65 + 0.20));
                }
                Nav.consumeOrderBudget(false, myTeam);
                const eff = estimateMitigatedDamage(myAvgDmg, "PHYSICAL", enemyCache.armor[chosenIdx], enemyCache.mr[chosenIdx]);
                recordCommittedDamage(enemyCache, chosenIdx, eff * 0.85);
                return 2;
            }
            return 1;
        }

        return 0;
    },
};

export function stepUnitAttackAndChase(
    unit: CDOTA_BaseNPC,
    ux: number,
    uy: number,
    uz: number,
    enemyCache: TeamSpatialCache,
    now: number,
    allyCacheOverride?: TeamSpatialCache,
): boolean {
    const myTeam = unit.GetTeamNumber();
    const myCache = allyCacheOverride ?? getTeamCache(myTeam);
    const uEntIdx = unit.entindex();
    const uKey = uEntIdx as number;
    const inBounds = uKey >= 0 && uKey <= K.MAX_TRAIT_SLOTS;
    const myCacheIdx = inBounds ? myCache.idxByEnt[uKey] : -1;
    if (inBounds && myCacheIdx < 0) Round.actor(uKey);

    if (inBounds && Nav.hasActiveDodgeLease(uKey, now)) return false;
    if (myCacheIdx >= 0 ? myCache.isCasting[myCacheIdx] : unit.IsChanneling() || isUnitInCastPhase(unit, uKey, now)) {
        return false;
    }

    if (enemyCache.count <= 0) return false;
    if (!unit.HasAttackCapability() || unit.IsDisarmed()) return false;

    const atkTiming = myCacheIdx >= 0 ? myCache.atkTiming[myCacheIdx] : Nav.getAttackTimingState(unit, now);
    if (atkTiming === 1) return false; // Active pre-hit windup is 100% uninterruptible!

    // Hurricane Pike unlimited-range 4-attack pin (`setForcedPikeTarget`):
    const forcedPikeRes = H.tryStepForcedPikeAttack(unit, myTeam, uEntIdx, uKey, inBounds, enemyCache, now);
    if (forcedPikeRes > 0) return forcedPikeRes === 2;

    let myHull: number;
    let myRawAtkRange: number;
    let myAvgDmg: number;
    if (myCacheIdx >= 0) {
        myHull = myCache.hull[myCacheIdx];
        myRawAtkRange = myCache.atkRange[myCacheIdx];
        myAvgDmg = myCache.avgAtkDmg[myCacheIdx];
    } else {
        myHull = mathMax(0, unit.GetHullRadius());
        myRawAtkRange = mathMax(64, unit.Script_GetAttackRange());
        myAvgDmg = inBounds ? (S.cachedUnitAvgDmg[uKey] ?? TACTICAL.standardAttack) : TACTICAL.standardAttack;
    }

    const baseAtkRange = myRawAtkRange + myHull + K.ATTACK_EDGE_BUFFER;
    const isRanged = myCacheIdx >= 0 ? myCache.isRanged[myCacheIdx] : unit.IsRangedAttacker();
    const canMove =
        inBounds && (S.cachedStaticHull[uKey] ?? -1) >= 0
            ? S.cachedStaticCanMove[uKey] === 1
            : unit.HasMovementCapability();

    H.scanChaseCandidatesForUnit(myTeam, uKey, ux, uy, baseAtkRange, isRanged, enemyCache, now);

    const nearestIdx = S.chaseNearestIdx;
    const inRangeIdx = S.chaseInRangeIdx;
    const focusIdx = S.chaseFocusIdx;
    const focusDistSq = S.chaseFocusDistSq;
    if (nearestIdx < 0) return false;

    if (!canMove) {
        if (inRangeIdx < 0) return false;
        const tgt = enemyCache.ent[inRangeIdx];
        if (tgt === undefined || !unit.CanEntityBeSeenByMyTeam(tgt)) return false;
        if (isUnitActivelyAttackingTarget(unit, uKey, tgt, now)) return false;
        if (!Nav.canSpendOrderBudget(false, myTeam)) return false;
        if (issueDirectAttackTarget(unit, uEntIdx, tgt, tgt.entindex())) {
            if (inBounds) {
                S.unitNextMoveTime[uKey] =
                    now + mathMax(S.chaseHysteresisSec, mathMin(0.85, unit.GetSecondsPerAttack(false) * 0.65 + 0.20));
            }
            Nav.consumeOrderBudget(false, myTeam);
            const eff = estimateMitigatedDamage(myAvgDmg, "PHYSICAL", enemyCache.armor[inRangeIdx], enemyCache.mr[inRangeIdx]);
            recordCommittedDamage(enemyCache, inRangeIdx, eff * 0.85);
            return true;
        }
        return false;
    }

    const chosenIdx = H.selectChaseTargetWithHysteresis(
        unit,
        uKey,
        inBounds,
        ux,
        uy,
        baseAtkRange,
        isRanged,
        nearestIdx,
        inRangeIdx,
        focusIdx,
        focusDistSq,
        enemyCache,
        now,
    );

    const chosenEnt = enemyCache.ent[chosenIdx];
    if (chosenEnt === undefined) return false;
    const chosenEntIdx = chosenEnt.entindex();
    const chosenEntNum = chosenEntIdx as number;
    const tx = enemyCache.x[chosenIdx];
    const ty = enemyCache.y[chosenIdx];
    const tz = enemyCache.z[chosenIdx];
    const dSq = (tx - ux) * (tx - ux) + (ty - uy) * (ty - uy);

    const atkReach = baseAtkRange + enemyCache.hull[chosenIdx];
    const canSee = enemyCache.seenByOpponent[chosenIdx] === 1 || unit.CanEntityBeSeenByMyTeam(chosenEnt);

    const chosenDefFlags = getTargetDefenseFlags(enemyCache, chosenIdx);
    const chosenIsFutileSticky =
        (chosenDefFlags &
            (TargetDefenseFlag.BORROWED_TIME |
                TargetDefenseFlag.WINTERS_CURSE |
                TargetDefenseFlag.AEON_DISK |
                TargetDefenseFlag.WRAITH_GHOST)) !==
        0;

    if (inBounds && !chosenIsFutileSticky) {
        const stickyGate = atkReach + 24.0;
        if (
            dSq <= stickyGate * stickyGate &&
            (chosenEntNum !== (S.unitStickyTarget[uKey] ?? -1) || (S.unitStickyUntil[uKey] ?? 0) <= now + 0.25)
        ) {
            S.unitStickyTarget[uKey] = chosenEntNum;
            S.unitStickyUntil[uKey] = now + (S.archStickySec[S.cachedUnitArchetype[uKey] ?? 1] ?? 2.0);
        }
    }

    const highAsTurret = isUnitHighAsTurret(
        unit,
        uKey,
        myCacheIdx >= 0 ? myCache.displayAs[myCacheIdx] : readUnitDisplayAttackSpeed(unit),
    );
    const allowBackswing = !highAsTurret;

    // Arena Zone Denial (`Chrono`/`Black Hole`/`MK 780+120u`/`Supernova 1200u`) & `Magnetic Field` Step-In:
    if (
        inBounds &&
        H.tryStepArenaZonePeelAndFieldMicro(
            unit,
            myTeam,
            uEntIdx,
            uKey,
            myCache,
            enemyCache,
            myCacheIdx,
            ux,
            uy,
            uz,
            atkReach,
            chosenIdx,
            atkTiming,
            allowBackswing,
            now,
        )
    ) {
        return true;
    }

    // In attack range (futility/reflect guard, attack commit):
    const inRangeRes = H.stepUnitInRangeOrMageStandoff(
        unit,
        myTeam,
        uEntIdx,
        uKey,
        inBounds,
        myCache,
        enemyCache,
        myCacheIdx,
        ux,
        uy,
        uz,
        chosenIdx,
        chosenEnt,
        chosenEntIdx,
        chosenEntNum,
        chosenDefFlags,
        tx,
        ty,
        dSq,
        atkReach,
        canSee,
        myAvgDmg,
        now,
    );
    if (inRangeRes > 0) return inRangeRes === 2;

    if (inBounds) {
        const prevChaseNum = S.unitChaseTarget[uKey] ?? -1;
        if (prevChaseNum === chosenEntNum && unit.IsMoving()) {
            return false;
        }
        if (now < (S.unitNextMoveTime[uKey] ?? 0) && unit.IsMoving()) {
            const gdx = tx - (S.unitLastGoalX[uKey] ?? -99999);
            const gdy = ty - (S.unitLastGoalY[uKey] ?? -99999);
            if (gdx * gdx + gdy * gdy <= 220 * 220) return false;
        }
    }

    const isMoveOrder = !canSee;
    if (!Nav.canSpendOrderBudget(isMoveOrder, myTeam)) return false;

    if (inBounds) {
        S.unitChaseTarget[uKey] = chosenEntNum;
        S.unitNextMoveTime[uKey] = now + S.chaseHysteresisSec;
        S.unitLastGoalX[uKey] = tx;
        S.unitLastGoalY[uKey] = ty;
    }

    if ((chosenDefFlags & (TargetDefenseFlag.BORROWED_TIME | TargetDefenseFlag.WINTERS_CURSE)) !== 0) {
        return false;
    }

    if (canSee) {
        if (issueDirectAttackTarget(unit, uEntIdx, chosenEnt, chosenEntIdx)) {
            Nav.consumeOrderBudget(false, myTeam);
            const eff = estimateMitigatedDamage(myAvgDmg, "PHYSICAL", enemyCache.armor[chosenIdx], enemyCache.mr[chosenIdx]);
            recordCommittedDamage(enemyCache, chosenIdx, eff * 0.85);
            return true;
        }
        return false;
    }
    if (issueValidatedOrder(uEntIdx, UnitOrder.ATTACK_MOVE, undefined, undefined, getScratchOrderVec(tx, ty, tz))) {
        Nav.consumeOrderBudget(true, myTeam);
        return true;
    }
    return false;
}

