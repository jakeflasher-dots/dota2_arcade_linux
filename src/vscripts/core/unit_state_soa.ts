import { DAMAGE_REDUCTION_GEN, FORGE_DR_CAP } from "../shared/client_modifier_tuning_generated";
export { FORGE_DR_CAP };
import type { RecipientCredits } from "../shared/health_credit";
/**
 * Server-resident Structure-of-Arrays (`UnitStateSoA`) and bitmask flags (`UnitFlag`) indexed directly
 * by entity index `0..16382` (`asize = 16384, hmask = 0` on Server LuaJIT; `0` bytes allocated on Client VM).
 */

export const MAX_UNIT_SOA_SLOT = 16382;

export const enum UnitFlag {
    IS_COMMANDER = 1 << 0,
    IS_CAPTAIN = 1 << 1,
    PERSISTENT = 1 << 3,
    DEFEATED = 1 << 4,
    BANISHED = 1 << 6,
    COSMETIC_PROP = 1 << 10,
    CMD_COSMETICS_APPLIED = 1 << 11,
    SUPPRESS_NATIVE_WEARABLES = 1 << 12,
    FOREIGN_HIDDEN = 1 << 13,
    TRANSFORM_HIDDEN = 1 << 14,
    HIDDEN_ERROR_WEARABLE = 1 << 15,
    ALLOW_ITEM_SYNC = 1 << 16,
    IS_HERO_CREEP = 1 << 17,
    HAS_ACTIVE_SPELLS = 1 << 22,
    /** Live player summons and spell proxies inherit the Commander's item attribution. */
    COMMANDER_OWNED = 1 << 23,
    SHAPESHIFT_CAPABLE = 1 << 25,
    CUSTOM_RIG = 1 << 26,
    OMG_PROXY = 1 << 27,
    IS_ENEMY_LEADER = 1 << 28,
}

export const enum UnitFlag2 {
    HAS_SQUAD_STATS = 1 << 0,
    HAS_BOSS_BLOCKED_SPELL = 1 << 3,
    COMBAT_FREE_PATH_STAMPED = 1 << 5,
    STRONG_ILLUSION = 1 << 7,
    MOVE_WHILE_ATTACKING = 1 << 8,
    ENEMY_CM_HERO = 1 << 9,
    MIRAGE_CLONE = 1 << 12,
    MIRROR_BLOCK_READY = 1 << 21,
    SPIRIT_BEAR = 1 << 22,
}

export const ENEMY_ROLE_NONE = 0;
export const ENEMY_ROLE_TANK = 1;
export const ENEMY_ROLE_ASSASSIN = 2;

export const ASSASSIN_STATE_NONE = 0;
export const ASSASSIN_STATE_ARMED = 1;
export const ASSASSIN_STATE_QUEUED = 2;
export const ASSASSIN_STATE_SPAWNED = 3;

export const PAIR_STATE_ENGAGE = 0;
export const PAIR_STATE_RETREAT_REGEN = 1;
export const PAIR_STATE_COVER_PARTNER = 2;
export const PAIR_STATE_ANCHOR_BAIT = 3;
export const PAIR_STATE_PINCER_REENGAGE = 4;
export const PAIR_STATE_FLIGHT_STALL_BUFF = 5;
export const PAIR_STATE_FLIGHT_STALL_CD = 6;

export interface UnitStateSoAColumns {
    readonly flags: Record<number, number>;
    readonly flags2: Record<number, number>;
    readonly drBuffMask: Record<number, number>;
    readonly noDrawMask: Record<number, number>;
    readonly peaceStandbyCount: Record<number, number>;
    readonly prepFreePracticeCount: Record<number, number>;
    readonly bonusHp: Record<number, number>;
    readonly bonusHpPct: Record<number, number>;
    readonly bonusHpRegenPct: Record<number, number>;
    readonly bonusAtk: Record<number, number>;
    readonly bonusAs: Record<number, number>;
    readonly bonusArmor: Record<number, number>;
    readonly bonusMr: Record<number, number>;
    readonly damageReducPct: Record<number, number>;
    readonly bonusAllDmgPct: Record<number, number>;
    readonly bonusStr: Record<number, number>;
    readonly bonusAgi: Record<number, number>;
    readonly bonusInt: Record<number, number>;
    readonly bonusAtkRange: Record<number, number>;
    readonly bonusEvasion: Record<number, number>;
    readonly bonusPhysBlock: Record<number, number>;
    readonly forgedCleavePct: Record<number, number>;
    readonly manaRechargeAmp: Record<number, number>;
    readonly spellAmpPct: Record<number, number>;
    readonly attrSpellAmpFrac: Record<number, number>;
    readonly scalingStr: Record<number, number>;
    readonly scalingAgi: Record<number, number>;
    readonly scalingInt: Record<number, number>;
    readonly attrItemPotencyFrac: Record<number, number>;
    readonly lastItemDirectFrac: Record<number, number>;
    readonly lastItemAttrFrac: Record<number, number>;
    readonly buildRevision: Record<number, number>;
    readonly forgedItemPotencyFrac: Record<number, number>;
    readonly equipItemPotencyFrac: Record<number, number>;
    readonly focusMarkedUntil: Record<number, number>;
    readonly edictClaimUntil: Record<number, number>;
    readonly edictWatchedAbility: Record<number, number>;
    readonly edictWatchUntil: Record<number, number>;
    readonly mutPurgeReadyAt: Record<number, number>;
    readonly mutBurstReadyAt: Record<number, number>;
    readonly cullingResetCdUntil: Record<number, number>;
    readonly manualOrderHoldUntil: Record<number, number>;
    readonly castPhaseUntil: Record<number, number>;
    readonly companionMountSeq: Record<number, number>;
    readonly companionSpawnTime: Record<number, number>;
    readonly enemyCombatRole: Record<number, number>;
    readonly assassinReinforceState: Record<number, number>;
    readonly pairPartnerEntIdx: Record<number, number>;
    readonly pairTacticalState: Record<number, number>;
    readonly pairStateStartedAt: Record<number, number>;
    readonly pairStateUntil: Record<number, number>;
    readonly pairRetreatCooldownUntil: Record<number, number>;
    readonly escapeItemReserveUntil: Record<number, number>;
    readonly cheeseShieldDeficit: Record<number, number>;
    readonly cheeseShieldResumeAt: Record<number, number>;
    readonly basherRecoveryHits: Record<number, number>;
    readonly legacyRelicFlags: Record<number, number>;
    readonly bossRecoveryX: Record<number, number>;
    readonly bossRecoveryY: Record<number, number>;
    readonly pairCoverTargetEntIdx: Record<number, number>;
    readonly attackLifestealPct: Record<number, number>;
    readonly spellLifestealPct: Record<number, number>;
    readonly summonOwnerEntIdx: Record<number, number>;
    readonly lastDeathFrameTime: Record<number, number>;
    /** Exact C++ `CDOTA_Ability_Kez_SwitchWeapons::m_bSai` state (`0 = Katana` at entity spawn, `1 = Sai`). */
    readonly kezWeaponMode: Record<number, number>;
    /** Latest manual or AI move/attack goal XY for `GOODGUYS` real heroes (`B01 GLACIAL_DRIFT` glide thrust). */
    readonly heroOrderGoalX: Record<number, number>;
    readonly heroOrderGoalY: Record<number, number>;
    readonly heroOrderGoalUntil: Record<number, number>;
    /** Per-victim Option C fractional damage carry in `[0, 1)`. */
    readonly dmgCredit: Record<number, number>;
    /** Baked `modifier_ot_astral_projection` HP% bonus. */
    readonly astralHpPct: Record<number, number>;
    /** Monotonic entity generation bumped on every slot reset / fresh bind for stale-snapshot checks. */
    readonly entityGen: Record<number, number>;
    /** Running signed temporary STR/AGI/INT totals (event-driven exact deltas only; never touches `scalingStr/Agi/Int`). */
    readonly tempStr: Record<number, number>;
    readonly tempAgi: Record<number, number>;
    readonly tempInt: Record<number, number>;
    /** Monotonic counter bumped only when temporary attributes actually change (never touches `buildRevision`). */
    readonly combatRevision: Record<number, number>;
    /** Lazy evaluation cache revisions and cached curve deltas for temporary attributes. */
    readonly tempEvalBuildRev: Record<number, number>;
    readonly tempEvalCombatRev: Record<number, number>;
    readonly tempAttrSpellAmpDeltaFrac: Record<number, number>;
    readonly tempAttrItemPotencyDeltaFrac: Record<number, number>;
    /** Frozen deployment attribute basis for percentage temporary buffs (`deployBaseFrozen === 1`). */
    readonly deployBaseStr: Record<number, number>;
    readonly deployBaseAgi: Record<number, number>;
    readonly deployBaseInt: Record<number, number>;
    readonly deployBaseFrozen: Record<number, number>;
}

const IS_SERVER_VM = typeof IsServer === "function" && IsServer();

/**
 * Inserts `1..16382` before `0` so LuaJIT grows `t->array` monotonically to `asize = 16384`
 * with `hmask = 0` (`0` hash allocations, `0` `LJ_TRERR_NYITMIX`, `0` `+1` indexing offset).
 */
function createUnitColumn(defaultVal: number): Record<number, number> {
    const col: Record<number, number> = {};
    if (IS_SERVER_VM) {
        for (let i = 1; i <= MAX_UNIT_SOA_SLOT; i++) {
            col[i] = defaultVal;
        }
        col[0] = defaultVal;
    }
    return col;
}

const SOA_COLUMN_DEFAULTS: Readonly<Record<keyof UnitStateSoAColumns, number>> = {
    flags: 0,
    flags2: 0,
    drBuffMask: 0,
    noDrawMask: 0,
    peaceStandbyCount: 0,
    prepFreePracticeCount: 0,
    bonusHp: 0,
    bonusHpPct: 0,
    bonusHpRegenPct: 0,
    bonusAtk: 0,
    bonusAs: 0,
    bonusArmor: 0,
    bonusMr: 0,
    damageReducPct: 0,
    bonusAllDmgPct: 0,
    bonusStr: 0,
    bonusAgi: 0,
    bonusInt: 0,
    bonusAtkRange: 0,
    bonusEvasion: 0,
    bonusPhysBlock: 0,
    forgedCleavePct: 0,
    manaRechargeAmp: 0,
    spellAmpPct: 0,
    attrSpellAmpFrac: 0,
    scalingStr: 0,
    scalingAgi: 0,
    scalingInt: 0,
    attrItemPotencyFrac: 0,
    lastItemDirectFrac: -1,
    lastItemAttrFrac: -1,
    buildRevision: 0,
    forgedItemPotencyFrac: 0,
    equipItemPotencyFrac: 0,
    focusMarkedUntil: 0,
    edictClaimUntil: 0,
    edictWatchedAbility: 0,
    edictWatchUntil: 0,
    mutPurgeReadyAt: 0,
    mutBurstReadyAt: 0,
    cullingResetCdUntil: 0,
    manualOrderHoldUntil: 0,
    castPhaseUntil: 0,
    companionMountSeq: -1,
    companionSpawnTime: 0,
    enemyCombatRole: 0,
    assassinReinforceState: 0,
    pairPartnerEntIdx: -1,
    pairTacticalState: 0,
    pairStateStartedAt: 0,
    pairStateUntil: 0,
    pairRetreatCooldownUntil: 0,
    escapeItemReserveUntil: 0,
    cheeseShieldDeficit: 0,
    cheeseShieldResumeAt: 0,
    basherRecoveryHits: 0,
    legacyRelicFlags: 0,
    bossRecoveryX: 0,
    bossRecoveryY: 0,
    pairCoverTargetEntIdx: -1,
    attackLifestealPct: 0,
    spellLifestealPct: 0,
    summonOwnerEntIdx: 0,
    lastDeathFrameTime: -99,
    kezWeaponMode: 0,
    heroOrderGoalX: 0,
    heroOrderGoalY: 0,
    heroOrderGoalUntil: 0,
    dmgCredit: 0,
    astralHpPct: 0,
    entityGen: 0,
    tempStr: 0,
    tempAgi: 0,
    tempInt: 0,
    combatRevision: 0,
    tempEvalBuildRev: -1,
    tempEvalCombatRev: -1,
    tempAttrSpellAmpDeltaFrac: 0,
    tempAttrItemPotencyDeltaFrac: 0,
    deployBaseStr: 0,
    deployBaseAgi: 0,
    deployBaseInt: 0,
    deployBaseFrozen: 0,
};

function getOrCreateUnitStateSoA(): UnitStateSoAColumns {
    const g = globalThis as unknown as { __otUnitStateSoA?: UnitStateSoAColumns };
    if (IS_SERVER_VM && g.__otUnitStateSoA !== undefined) {
        const live = g.__otUnitStateSoA as unknown as Record<
            keyof UnitStateSoAColumns,
            Record<number, number> | undefined
        >;
        for (const [k, defVal] of pairs(SOA_COLUMN_DEFAULTS)) {
            live[k] ??= createUnitColumn(defVal);
        }
        return g.__otUnitStateSoA;
    }
    const created = {} as Record<keyof UnitStateSoAColumns, Record<number, number>>;
    for (const [k, defVal] of pairs(SOA_COLUMN_DEFAULTS)) {
        created[k] = createUnitColumn(defVal);
    }
    const soa = created as unknown as UnitStateSoAColumns;
    if (IS_SERVER_VM) {
        g.__otUnitStateSoA = soa;
    }
    return soa;
}

// Only actual carriers allocate a record. Retain the sparse table through script reload.
export interface RelicPower {
    values: Record<string, number>;
    source?: CDOTA_Item;
    modifier?: CDOTA_Buff;
    dodgeMisses?: number;
    stompDamage?: number;
    pulseShield?: number;
    attached?: boolean;
}
export interface RelicBinding {
    wearer: CDOTA_BaseNPC;
    powers: Record<string, RelicPower | undefined>;
    pulseMaxHp?: number;
    stompStrength?: number;
    direct: number;
    attr: number;
    refresh(this: RelicBinding, direct: number, attr: number): void;
    release(this: RelicBinding, idx: number): void;
}
export interface BoggInheritance {
    owner: CDOTA_BaseNPC;
    amp: number;
    attr: number;
    area: number;
    madness?: CDOTABaseAbility;
    upgrade: string;
    queued?: boolean;
}

/** Separate from the shared owner record. Each summon rolls along its own path. */
export interface BoggRoll {
    body: CDOTA_BaseNPC;
    prop: CBaseAnimatingActivity;
    nativeAppearance: boolean;
    syncAppearance(): void;
    move(x: number, y: number, z: number): void;
    bite(active: boolean): void;
    shriek(active: boolean): void;
    release(): void;
}

export interface ArmorWatch {
    carrier: CDOTA_BaseNPC;
    carapace?: CDOTA_Buff & { queueArmorCheck(): void };
    bulwark?: CDOTA_Buff & { queueArmorCheck(): void };
}

type InnateAmpModifier = CDOTA_Buff & {
    refreshValues(): void;
    grantOpeningBarrier(): void;
};

export interface InnateAmpSources {
    carrier: CDOTA_BaseNPC;
    tarot?: InnateAmpModifier;
    /** Survives an intrinsic recreation or respawn on this wearer. */
    barrierRound?: number;
}

/** Only the primary, item-backed Heart earns recovery credit. */
export interface HeartListener extends CDOTA_Buff {
    creditHealing(unit: CDOTA_BaseNPC, amount: number): void;
    onRecoveryRoundBoundary(starting: boolean): void;
}

/** Exact deployment bases for creep promotions, item corrections and Amon.
 * Native HP/damage setters can narrow their arguments. Retain the source. */
export interface EnemyBaseStats {
    body: CDOTA_BaseNPC;
    /** Unmodified contribution of the body after promotions, before the first
     * stock loadout. Reassignments replace the previous projection from here. */
    beforeGear?: { hp: number; dmgMin: number; dmgMax: number; armor: number; mana: number; attackSpeed: number };
    hp: number;
    dmgMin: number;
    dmgMax: number;
    armor: number;
    mana: number;
}
export interface LifestealGrant {
    source: CDOTA_Buff;
    attack: number;
    spell: number;
}

export interface BatAdjustGrant {
    source: CDOTA_Buff;
    /** Positive reduces BAT (faster attacks); negative increases BAT (slower attacks). */
    amount: number;
    /** True for item and boss-relic sources that are suppressed while the carrier is Muted. */
    mutable: boolean;
}

export interface TempAttrSourceEntry {
    str: number;
    agi: number;
    int: number;
}

export interface AttackBridge {
    body: CDOTA_BaseNPC;
    revision: number;
    jingu?: CDOTABaseAbility;
    jinada?: CDOTABaseAbility;
    shiv?: CDOTABaseAbility;
    dynamic: boolean;
}

export interface SpiritBearBinding {
    owner: CDOTA_BaseNPC;
    body: CDOTA_BaseNPC_Hero;
    release(): void;
}

type UnitRuntime = UnitStateSoAColumns & {
    spiritBears: Record<number, SpiritBearBinding | undefined>;
    spiritBearBuilds: Record<number, import("./spirit_bear_stats").SpiritBearBuild | undefined>;
    spiritBearBuildDirty: Record<number, boolean | undefined>;
    logicalMaxHp: Record<number, number | undefined>;
    attackBridge: Record<number, AttackBridge | undefined>;
    lifestealSources: Record<number, LifestealGrant[] | undefined>;
    batAdjustSources: Record<number, BatAdjustGrant[] | undefined>;
    tempAttrSources: Record<number, Record<string, TempAttrSourceEntry | undefined> | undefined>;
    watchedEffectIndex?: number;
    watchedCreditDirty?: boolean;
    healCredits: Record<number, RecipientCredits | undefined>;
    wardMerged: Record<number, { unit: CDOTA_BaseNPC; count: number; hp: number; attack: number } | undefined>;
    enemyBase: Record<number, EnemyBaseStats | undefined>;
    heartListeners: Record<number, HeartListener | undefined>;
    innateAmps: Record<number, InnateAmpSources | undefined>;
    armorWatches: Record<number, ArmorWatch | undefined>;
    relicBindings: Record<number, RelicBinding | undefined>;
    boggInheritance: Record<number, BoggInheritance | undefined>;
    boggRoll: Record<number, BoggRoll | undefined>;
    dmgCreditBody: Record<number, CDOTA_BaseNPC | undefined>;
    slotEntity: Record<number, CBaseEntity | undefined>;
};
export const UnitStateSoA = getOrCreateUnitStateSoA() as UnitRuntime;
if (IS_SERVER_VM) {
    UnitStateSoA.spiritBears ??= {};
    UnitStateSoA.spiritBearBuilds ??= {};
    UnitStateSoA.spiritBearBuildDirty ??= {};
    UnitStateSoA.logicalMaxHp ??= {};
    UnitStateSoA.attackBridge ??= {};
    UnitStateSoA.lifestealSources ??= {};
    UnitStateSoA.batAdjustSources ??= {};
    UnitStateSoA.tempAttrSources ??= {};
    UnitStateSoA.enemyBase ??= {};
    UnitStateSoA.healCredits ??= {};
    UnitStateSoA.wardMerged ??= {};
    UnitStateSoA.heartListeners ??= {};
    UnitStateSoA.innateAmps ??= {};
    UnitStateSoA.armorWatches ??= {};
    UnitStateSoA.relicBindings ??= {};
    UnitStateSoA.boggInheritance ??= {};
    UnitStateSoA.boggRoll ??= {};
    UnitStateSoA.dmgCreditBody ??= {};
    UnitStateSoA.slotEntity ??= {};
}

export function uEntIdx(u: CBaseEntity | undefined): number {
    if (u === undefined || u.IsNull() || typeof u.entindex !== "function") {
        return -1;
    }
    const idx = u.entindex() as number;
    return idx >= 0 && idx <= MAX_UNIT_SOA_SLOT ? idx : -1;
}

export function hasUnitFlag(eIdx: number, mask: number): boolean {
    if (eIdx < 0 || eIdx > MAX_UNIT_SOA_SLOT) {
        return false;
    }
    const f = UnitStateSoA.flags[eIdx];
    return f !== undefined && (f & mask) !== 0;
}

export function hasEntFlag(u: CBaseEntity | undefined, mask: number): boolean {
    return hasUnitFlag(uEntIdx(u), mask);
}

/** `GC.NET_BODY_FORGE` (8192). `game_constants` imports this module, so the bit is mirrored here. */
const NET_BODY_FORGE_BIT = 8192;

/**
 * Event-driven HUD hook for `setUnitBatAdjust`: when the Commander's `batAdjustSources` grant list changes,
 * mark the Body Forge NetTable shard dirty so the stats card republishes BAT once (no polling).
 */
export function markCommanderBatAdjustDirty(eIdx: number): void {
    if (!hasUnitFlag(eIdx, UnitFlag.IS_COMMANDER)) return;
    const host = (
        globalThis as unknown as {
            __otCombatRuntimeHostBox?: { host?: { markNetDirty?: (mask: number) => void } };
        }
    ).__otCombatRuntimeHostBox?.host;
    if (host !== undefined && typeof host.markNetDirty === "function") {
        host.markNetDirty(NET_BODY_FORGE_BIT);
    }
}

const HERO_TARGET_ELIGIBLE_FLAGS =
    UnitFlag.IS_COMMANDER |
    UnitFlag.IS_CAPTAIN |
    UnitFlag.IS_ENEMY_LEADER |
    UnitFlag.IS_HERO_CREEP;
const HERO_TARGET_ELIGIBLE_FLAGS2 =
    UnitFlag2.ENEMY_CM_HERO |
    UnitFlag2.MIRAGE_CLONE |
    UnitFlag2.SPIRIT_BEAR |
    UnitFlag2.STRONG_ILLUSION;

export function isHeroTargetEligible(u: CDOTA_BaseNPC | undefined, eIdx?: number): boolean {
    if (!u || u.IsNull()) {
        return false;
    }
    const idx = eIdx ?? (u.entindex() as number);
    if (idx >= 0 && idx <= MAX_UNIT_SOA_SLOT) {
        const f = UnitStateSoA.flags[idx];
        if (f !== undefined && (f & HERO_TARGET_ELIGIBLE_FLAGS) !== 0) {
            return true;
        }
        const f2 = UnitStateSoA.flags2[idx];
        if (f2 !== undefined && (f2 & HERO_TARGET_ELIGIBLE_FLAGS2) !== 0) {
            return true;
        }
    }
    return (
        (typeof u.IsHero === "function" && u.IsHero()) ||
        (typeof u.IsCreepHero === "function" && u.IsCreepHero())
    );
}

export function isTrueLeaderOrBoss(u: CDOTA_BaseNPC | undefined, eIdx?: number): boolean {
    if (!u || u.IsNull()) {
        return false;
    }
    const idx = eIdx ?? (u.entindex() as number);
    return (
        (typeof u.IsHero === "function" && u.IsHero()) ||
        hasUnitFlag(idx, UnitFlag.IS_COMMANDER | UnitFlag.IS_ENEMY_LEADER) ||
        hasUnitFlag2(idx, UnitFlag2.ENEMY_CM_HERO)
    );
}

export function setUnitFlag(eIdx: number, mask: number): void {
    if (!IS_SERVER_VM || eIdx < 0 || eIdx > MAX_UNIT_SOA_SLOT) {
        return;
    }
    UnitStateSoA.flags[eIdx] = (UnitStateSoA.flags[eIdx] ?? 0) | mask;
}

export function clearUnitFlag(eIdx: number, mask: number): void {
    if (!IS_SERVER_VM || eIdx < 0 || eIdx > MAX_UNIT_SOA_SLOT) {
        return;
    }
    UnitStateSoA.flags[eIdx] = (UnitStateSoA.flags[eIdx] ?? 0) & ~mask;
}

export function setEntFlag(u: CBaseEntity | undefined, mask: number, on: boolean): void {
    const eIdx = uEntIdx(u);
    if (eIdx < 0) {
        return;
    }
    if (on) {
        setUnitFlag(eIdx, mask);
    } else {
        clearUnitFlag(eIdx, mask);
    }
}

export function hasUnitFlag2(eIdx: number, mask: number): boolean {
    if (eIdx < 0 || eIdx > MAX_UNIT_SOA_SLOT) {
        return false;
    }
    const f = UnitStateSoA.flags2[eIdx];
    return f !== undefined && (f & mask) !== 0;
}

export function hasEntFlag2(u: CBaseEntity | undefined, mask: number): boolean {
    return hasUnitFlag2(uEntIdx(u), mask);
}

export function setUnitFlag2(eIdx: number, mask: number): void {
    if (!IS_SERVER_VM || eIdx < 0 || eIdx > MAX_UNIT_SOA_SLOT) {
        return;
    }
    UnitStateSoA.flags2[eIdx] = (UnitStateSoA.flags2[eIdx] ?? 0) | mask;
}

export function clearUnitFlag2(eIdx: number, mask: number): void {
    if (!IS_SERVER_VM || eIdx < 0 || eIdx > MAX_UNIT_SOA_SLOT) {
        return;
    }
    UnitStateSoA.flags2[eIdx] = (UnitStateSoA.flags2[eIdx] ?? 0) & ~mask;
}

export function setEntFlag2(u: CBaseEntity | undefined, mask: number, on: boolean): void {
    const eIdx = uEntIdx(u);
    if (eIdx < 0) {
        return;
    }
    if (on) {
        setUnitFlag2(eIdx, mask);
    } else {
        clearUnitFlag2(eIdx, mask);
    }
}

export const UNIT_DR_BIT_GLACIAL_FROST = 1 << 1;
export const UNIT_DR_BIT_KEEP_OUT = 1 << 4;
export const UNIT_DR_BIT_EDICT_AURAS = UNIT_DR_BIT_KEEP_OUT;
export const UNIT_DR_BIT_ARCANE_DAMPEN = 1 << 5;
export const UNIT_DR_BIT_DIR_BULWARK = 1 << 11;
export const UNIT_DR_BIT_OBSIDIAN_DISDAIN = 1 << 12;

export const MAX_COMBINED_DAG_DR_PCT = DAMAGE_REDUCTION_GEN.combinedCapPct;

const DR_DAG_MAX_RAW = DAMAGE_REDUCTION_GEN.priorityRawPct;
const DR_DAG_MAX_SELF = DAMAGE_REDUCTION_GEN.prioritySelfPct;
const DR_DAG_BIT_COUNT = DR_DAG_MAX_RAW.length;
const DR_DAG_VALID_MASK = DR_DAG_BIT_COUNT >= 31 ? 0x7fffffff : (1 << DR_DAG_BIT_COUNT) - 1;
const BIT_TO_DR_SLOT: Record<number, number | undefined> = {};
if (IS_SERVER_VM) {
    for (let j = 0; j < DR_DAG_BIT_COUNT; j++) {
        BIT_TO_DR_SLOT[1 << j] = j;
    }
}

export function setUnitDrBuffBitByIdx(eIdx: number, bit: number, active: boolean): void {
    if (!IS_SERVER_VM || eIdx < 0 || eIdx > MAX_UNIT_SOA_SLOT) {
        return;
    }
    const prev = UnitStateSoA.drBuffMask[eIdx] ?? 0;
    UnitStateSoA.drBuffMask[eIdx] = active ? prev | bit : prev & ~bit;
}

export function setUnitDrBuffBit(u: CBaseEntity | undefined, bit: number, active: boolean): void {
    if (!IS_SERVER_VM) {
        return;
    }
    setUnitDrBuffBitByIdx(uEntIdx(u), bit, active);
}

/**
 * Order-independent O(1) iterative-bitwalk DAG reserve across all active DR layers with priority `< myBit`.
 * By telescoping sum, the sum of all active modifiers' negative `INCOMING_DAMAGE_PERCENTAGE` contributions
 * is guaranteed `>= -maxCombinedDrPct` (`<= 82%` total reduction) regardless of C++ modifier iteration order.
 */
export function getPriorDrBeforeBit(
    eIdx: number,
    myBit: number,
    isMagicalDmg: boolean,
    maxCombinedDrPct = MAX_COMBINED_DAG_DR_PCT,
    unit?: CDOTA_BaseNPC,
    damageType?: number,
    inflictor?: CDOTABaseAbility,
    attacker?: CDOTA_BaseNPC,
): number {
    if (!IS_SERVER_VM || eIdx < 0 || eIdx > MAX_UNIT_SOA_SLOT) {
        return 0;
    }
    let prior = math.max(0, math.min(FORGE_DR_CAP, UnitStateSoA.damageReducPct[eIdx] ?? 0));
    if (myBit <= 1) {
        return math.min(maxCombinedDrPct, prior);
    }
    let rem = (UnitStateSoA.drBuffMask[eIdx] ?? 0) & (myBit - 1) & DR_DAG_VALID_MASK;
    if (rem === 0) {
        return math.min(maxCombinedDrPct, prior);
    }
    const hasUnit = unit !== undefined && !unit.IsNull();
    while (rem !== 0) {
        const b = rem & -rem;
        rem -= b;
        if (b >= myBit) {
            break;
        }
        const j = BIT_TO_DR_SLOT[b];
        if (j === undefined) {
            continue;
        }
        let rawLayerDr = DR_DAG_MAX_RAW[j];
        if (b === UNIT_DR_BIT_KEEP_OUT && hasUnit) {
            const keepOut = unit.FindModifierByName("modifier_ot_keep_out") as
                | (CDOTA_Buff & {
                      getRawKeepOutDrPct?: (attacker?: CDOTA_BaseNPC) => number;
                  })
                | undefined;
            if (keepOut === undefined || keepOut.IsNull()) {
                continue;
            }
            rawLayerDr =
                typeof keepOut.getRawKeepOutDrPct === "function"
                    ? keepOut.getRawKeepOutDrPct(attacker)
                    : DR_DAG_MAX_RAW[j];
            if (rawLayerDr <= 0) {
                continue;
            }
        }
        if (b === UNIT_DR_BIT_ARCANE_DAMPEN && !isMagicalDmg) {
            continue;
        }
        const headroom = maxCombinedDrPct - prior;
        if (headroom <= 0) {
            return maxCombinedDrPct;
        }
        const remFrac = math.max(0, 1.0 - prior * 0.01);
        const scaled = rawLayerDr * remFrac;
        const eff = math.min(DR_DAG_MAX_SELF[j], math.min(headroom, scaled));
        if (eff > 0) {
            prior += eff;
        }
    }
    return math.min(maxCombinedDrPct, prior);
}

export function computeDagAdditiveDrPct(
    unit: CDOTA_BaseNPC | undefined,
    myBit: number,
    rawDrPct: number,
    maxSelfContribution = DAMAGE_REDUCTION_GEN.defaultSelfCapPct,
    isMagicalDmg = false,
    maxCombinedDrPct = MAX_COMBINED_DAG_DR_PCT,
    damageType?: number,
    inflictor?: CDOTABaseAbility,
    attacker?: CDOTA_BaseNPC,
): number {
    if (!IS_SERVER_VM || rawDrPct <= 0 || unit === undefined || unit.IsNull()) {
        return 0;
    }
    const eIdx = uEntIdx(unit);
    if (eIdx < 0) {
        return 0;
    }
    const priorDr = getPriorDrBeforeBit(eIdx, myBit, isMagicalDmg, maxCombinedDrPct, unit, damageType, inflictor, attacker);
    const headroom = math.max(0, maxCombinedDrPct - priorDr);
    if (headroom <= 0) {
        return 0;
    }
    const remFrac = math.max(0, 1.0 - priorDr * 0.01);
    const eff = math.min(maxSelfContribution, math.min(headroom, rawDrPct * remFrac));
    return -math.max(0, eff);
}

export function resetUnitSlot(eIdx: number): void {
    if (!IS_SERVER_VM || eIdx < 0 || eIdx > MAX_UNIT_SOA_SLOT) {
        return;
    }
    const heart = UnitStateSoA.heartListeners[eIdx];
    if (heart && !heart.IsNull()) heart.onRecoveryRoundBoundary(false);
    if (UnitStateSoA.watchedEffectIndex === eIdx) UnitStateSoA.watchedEffectIndex = undefined;
    UnitStateSoA.spiritBears[eIdx]?.release();
    UnitStateSoA.spiritBearBuilds[eIdx] = undefined;
    UnitStateSoA.spiritBearBuildDirty[eIdx] = undefined;
    UnitStateSoA.logicalMaxHp[eIdx] = undefined;
    UnitStateSoA.attackBridge[eIdx] = undefined;
    UnitStateSoA.lifestealSources[eIdx] = undefined;
    UnitStateSoA.batAdjustSources[eIdx] = undefined;
    UnitStateSoA.tempAttrSources[eIdx] = undefined;
    UnitStateSoA.enemyBase[eIdx] = undefined;
    UnitStateSoA.healCredits[eIdx] = undefined;
    UnitStateSoA.wardMerged[eIdx] = undefined;
    UnitStateSoA.heartListeners[eIdx] = undefined;
    UnitStateSoA.innateAmps[eIdx] = undefined;
    UnitStateSoA.armorWatches[eIdx] = undefined;
    UnitStateSoA.boggInheritance[eIdx] = undefined;
    UnitStateSoA.boggRoll[eIdx]?.release();
    UnitStateSoA.relicBindings[eIdx]?.release(eIdx);
    UnitStateSoA.flags[eIdx] = 0;
    UnitStateSoA.flags2[eIdx] = 0;
    UnitStateSoA.drBuffMask[eIdx] = 0;
    UnitStateSoA.noDrawMask[eIdx] = 0;
    UnitStateSoA.peaceStandbyCount[eIdx] = 0;
    UnitStateSoA.prepFreePracticeCount[eIdx] = 0;
    UnitStateSoA.bonusHp[eIdx] = 0;
    UnitStateSoA.bonusHpPct[eIdx] = 0;
    UnitStateSoA.bonusHpRegenPct[eIdx] = 0;
    UnitStateSoA.bonusAtk[eIdx] = 0;
    UnitStateSoA.bonusAs[eIdx] = 0;
    UnitStateSoA.bonusArmor[eIdx] = 0;
    UnitStateSoA.bonusMr[eIdx] = 0;
    UnitStateSoA.damageReducPct[eIdx] = 0;
    UnitStateSoA.bonusAllDmgPct[eIdx] = 0;
    UnitStateSoA.bonusStr[eIdx] = 0;
    UnitStateSoA.bonusAgi[eIdx] = 0;
    UnitStateSoA.bonusInt[eIdx] = 0;
    UnitStateSoA.bonusAtkRange[eIdx] = 0;
    UnitStateSoA.bonusEvasion[eIdx] = 0;
    UnitStateSoA.bonusPhysBlock[eIdx] = 0;
    UnitStateSoA.forgedCleavePct[eIdx] = 0;
    UnitStateSoA.manaRechargeAmp[eIdx] = 0;
    UnitStateSoA.spellAmpPct[eIdx] = 0;
    UnitStateSoA.attrSpellAmpFrac[eIdx] = 0;
    UnitStateSoA.scalingStr[eIdx] = 0;
    UnitStateSoA.scalingAgi[eIdx] = 0;
    UnitStateSoA.scalingInt[eIdx] = 0;
    UnitStateSoA.attrItemPotencyFrac[eIdx] = 0;
    UnitStateSoA.lastItemDirectFrac[eIdx] = -1;
    UnitStateSoA.lastItemAttrFrac[eIdx] = -1;
    UnitStateSoA.buildRevision[eIdx] = 0;
    UnitStateSoA.forgedItemPotencyFrac[eIdx] = 0;
    UnitStateSoA.equipItemPotencyFrac[eIdx] = 0;
    UnitStateSoA.focusMarkedUntil[eIdx] = 0;
    UnitStateSoA.edictClaimUntil[eIdx] = 0;
    UnitStateSoA.edictWatchedAbility[eIdx] = 0;
    UnitStateSoA.edictWatchUntil[eIdx] = 0;
    UnitStateSoA.mutPurgeReadyAt[eIdx] = 0;
    UnitStateSoA.mutBurstReadyAt[eIdx] = 0;
    UnitStateSoA.cullingResetCdUntil[eIdx] = 0;
    UnitStateSoA.manualOrderHoldUntil[eIdx] = 0;
    UnitStateSoA.castPhaseUntil[eIdx] = 0;
    UnitStateSoA.companionMountSeq[eIdx] = -1;
    UnitStateSoA.companionSpawnTime[eIdx] = 0;
    UnitStateSoA.enemyCombatRole[eIdx] = 0;
    UnitStateSoA.assassinReinforceState[eIdx] = 0;
    const prevPartner = UnitStateSoA.pairPartnerEntIdx[eIdx] ?? -1;
    if (prevPartner >= 0 && prevPartner <= MAX_UNIT_SOA_SLOT && UnitStateSoA.pairPartnerEntIdx[prevPartner] === eIdx) {
        UnitStateSoA.pairPartnerEntIdx[prevPartner] = -1;
        UnitStateSoA.pairCoverTargetEntIdx[prevPartner] = -1;
        const pSt = UnitStateSoA.pairTacticalState[prevPartner] ?? 0;
        if (pSt === PAIR_STATE_COVER_PARTNER || pSt === PAIR_STATE_ANCHOR_BAIT) {
            UnitStateSoA.pairTacticalState[prevPartner] = PAIR_STATE_ENGAGE;
            UnitStateSoA.pairStateUntil[prevPartner] = 0;
        }
    }
    UnitStateSoA.pairPartnerEntIdx[eIdx] = -1;
    UnitStateSoA.pairTacticalState[eIdx] = 0;
    UnitStateSoA.pairStateStartedAt[eIdx] = 0;
    UnitStateSoA.pairStateUntil[eIdx] = 0;
    UnitStateSoA.pairRetreatCooldownUntil[eIdx] = 0;
    UnitStateSoA.escapeItemReserveUntil[eIdx] = 0;
    UnitStateSoA.cheeseShieldDeficit[eIdx] = 0;
    UnitStateSoA.cheeseShieldResumeAt[eIdx] = 0;
    UnitStateSoA.basherRecoveryHits[eIdx] = 0;
    UnitStateSoA.legacyRelicFlags[eIdx] = 0;
    UnitStateSoA.bossRecoveryX[eIdx] = 0;
    UnitStateSoA.bossRecoveryY[eIdx] = 0;
    UnitStateSoA.pairCoverTargetEntIdx[eIdx] = -1;
    UnitStateSoA.attackLifestealPct[eIdx] = 0;
    UnitStateSoA.spellLifestealPct[eIdx] = 0;
    UnitStateSoA.summonOwnerEntIdx[eIdx] = 0;
    UnitStateSoA.lastDeathFrameTime[eIdx] = -99;
    UnitStateSoA.kezWeaponMode[eIdx] = 0;
    UnitStateSoA.heroOrderGoalX[eIdx] = 0;
    UnitStateSoA.heroOrderGoalY[eIdx] = 0;
    UnitStateSoA.heroOrderGoalUntil[eIdx] = 0;
    UnitStateSoA.dmgCredit[eIdx] = 0;
    UnitStateSoA.astralHpPct[eIdx] = 0;
    UnitStateSoA.entityGen[eIdx] = (UnitStateSoA.entityGen[eIdx] ?? 0) + 1;
    UnitStateSoA.tempStr[eIdx] = 0;
    UnitStateSoA.tempAgi[eIdx] = 0;
    UnitStateSoA.tempInt[eIdx] = 0;
    UnitStateSoA.combatRevision[eIdx] = 0;
    UnitStateSoA.tempEvalBuildRev[eIdx] = -1;
    UnitStateSoA.tempEvalCombatRev[eIdx] = -1;
    UnitStateSoA.tempAttrSpellAmpDeltaFrac[eIdx] = 0;
    UnitStateSoA.tempAttrItemPotencyDeltaFrac[eIdx] = 0;
    UnitStateSoA.deployBaseStr[eIdx] = 0;
    UnitStateSoA.deployBaseAgi[eIdx] = 0;
    UnitStateSoA.deployBaseInt[eIdx] = 0;
    UnitStateSoA.deployBaseFrozen[eIdx] = 0;
    UnitStateSoA.dmgCreditBody[eIdx] = undefined;
    UnitStateSoA.slotEntity[eIdx] = undefined;
}

export function ensureFreshUnitSlot(ent: CBaseEntity | undefined): void {
    if (!IS_SERVER_VM) {
        return;
    }
    const eIdx = uEntIdx(ent);
    if (eIdx < 0) {
        return;
    }
    const prev = UnitStateSoA.slotEntity[eIdx];
    if (prev !== undefined && (prev.IsNull() || prev !== ent)) {
        resetUnitSlot(eIdx);
    } else if (prev === undefined) {
        UnitStateSoA.entityGen[eIdx] = (UnitStateSoA.entityGen[eIdx] ?? 0) + 1;
    }
    UnitStateSoA.slotEntity[eIdx] = ent;
}

export function clearUnitDamageCarry(eIdx: number): void {
    if (!IS_SERVER_VM || eIdx < 0 || eIdx > MAX_UNIT_SOA_SLOT) {
        return;
    }
    UnitStateSoA.dmgCredit[eIdx] = 0;
    UnitStateSoA.dmgCreditBody[eIdx] = undefined;
}

export function incUnitPeaceStandby(u: CDOTA_BaseNPC | undefined): boolean {
    if (!IS_SERVER_VM) {
        return false;
    }
    const eIdx = uEntIdx(u);
    if (eIdx < 0) {
        return false;
    }
    UnitStateSoA.peaceStandbyCount[eIdx] = (UnitStateSoA.peaceStandbyCount[eIdx] ?? 0) + 1;
    return true;
}

export function decUnitPeaceStandby(u: CDOTA_BaseNPC | undefined): void {
    if (!IS_SERVER_VM) {
        return;
    }
    const eIdx = uEntIdx(u);
    if (eIdx < 0) {
        return;
    }
    const nextVal = (UnitStateSoA.peaceStandbyCount[eIdx] ?? 1) - 1;
    UnitStateSoA.peaceStandbyCount[eIdx] = nextVal > 0 ? nextVal : 0;
}

export type UnitOrderLockedPred = (unit: CDOTA_BaseNPC, entIdx?: number, now?: number) => boolean;

const gOrderLock = globalThis as unknown as { __otOrderLockedPred?: UnitOrderLockedPred };

export function registerUnitOrderLockedPredicate(fn: UnitOrderLockedPred): void {
    gOrderLock.__otOrderLockedPred = fn;
}

export function isUnitOrderLocked(unit: CDOTA_BaseNPC, entIdx?: number, now?: number): boolean {
    const pred = gOrderLock.__otOrderLockedPred;
    if (pred !== undefined) {
        return pred(unit, entIdx, now);
    }
    return unit.IsCommandRestricted() || unit.IsTaunted();
}

export type SafeNpcRemoveHook = (ent: CBaseEntity | undefined, allowFurArmySoldier?: boolean) => void;
export type SafeItemRemoveHook = (item: CDOTA_Item | undefined) => void;

const gSafeNpcRemove = globalThis as unknown as {
    __otSafeNpcRemoveHook?: SafeNpcRemoveHook;
    __otSafeItemRemoveHook?: SafeItemRemoveHook;
};

export function registerSafeNpcRemoveHook(fn: SafeNpcRemoveHook): void {
    gSafeNpcRemove.__otSafeNpcRemoveHook = fn;
}

export function registerSafeItemRemoveHook(fn: SafeItemRemoveHook): void {
    gSafeNpcRemove.__otSafeItemRemoveHook = fn;
}

export function safeRemoveManagedItem(item: CDOTA_Item | undefined): void {
    if (!IS_SERVER_VM || item === undefined || item.IsNull()) {
        return;
    }
    const hook = gSafeNpcRemove.__otSafeItemRemoveHook;
    if (hook !== undefined) {
        hook(item);
        return;
    }
    const caster = item.GetCaster() as CDOTA_BaseNPC | undefined;
    if (caster !== undefined && !caster.IsNull() && typeof caster.TakeItem === "function") {
        caster.TakeItem(item);
    }
    if (!item.IsNull()) {
        const parent = item.GetParent() as CDOTA_BaseNPC | undefined;
        if (parent !== undefined && parent !== caster && !parent.IsNull() && typeof parent.TakeItem === "function") {
            parent.TakeItem(item);
        }
    }
    if (!item.IsNull() && item.NumModifiersUsingAbility() === 0 && typeof UTIL_Remove === "function") {
        const cont = item.GetContainer();
        if (cont !== undefined && !cont.IsNull()) {
            resetUnitSlot(uEntIdx(cont));
            UTIL_Remove(cont);
        }
        resetUnitSlot(uEntIdx(item));
        if (!item.IsNull()) {
            UTIL_Remove(item);
        }
    }
}

export function safeRemoveManagedNpc(ent: CBaseEntity | undefined, allowFurArmySoldier = false): void {
    if (
        !IS_SERVER_VM ||
        ent === undefined ||
        ent.IsNull() ||
        isEngineManagedHelperUnit(ent as CDOTA_BaseNPC, !allowFurArmySoldier)
    ) {
        return;
    }
    const hook = gSafeNpcRemove.__otSafeNpcRemoveHook;
    if (hook !== undefined) {
        hook(ent, allowFurArmySoldier);
        return;
    }
    resetUnitSlot(uEntIdx(ent));
    if (typeof UTIL_Remove === "function") {
        UTIL_Remove(ent);
    }
}

/**
 * Identifies C++ engine-owned pooled or raw-pointer-bound ability/modifier helper entities
 * (`server.dll` `CDOTA_Ability_Wisp_Spirits::m_vecSpirits`, `CDOTA_Ability_Elder_Titan_AncestralSpirit`,
 * `CDOTA_Ability_MonkeyKing_FurArmy`, `CDOTA_Modifier_Muerta_TheCalling_Thinker::m_vecRevenants`,
 * `DarkWillow` Jex, `Largo` froglings, `Slark` shadow visual, `KotL` ignis fatuus, axe/boomerang/chakram
 * projectile units, etc.). Calling VScript `UTIL_Remove` on these leaves dangling raw `CDOTA_BaseNPC*`
 * pointers inside C++ abilities/modifiers (causing UAF / double-free crashes on next cast or `UpdateOnRemove`).
 */
export function isEngineManagedHelperUnit(u: CDOTA_BaseNPC | undefined, includeFurArmy = true): boolean {
    if (u === undefined || u.IsNull() || typeof u.HasModifier !== "function" || typeof u.GetUnitName !== "function") {
        return false;
    }
    if (
        includeFurArmy &&
        (u.HasModifier("modifier_monkey_king_fur_army_soldier") ||
            u.HasModifier("modifier_monkey_king_fur_army_soldier_hidden") ||
            u.HasModifier("modifier_monkey_king_fur_army_soldier_inactive") ||
            u.HasModifier("modifier_monkey_king_fur_army_soldier_in_position"))
    ) {
        return true;
    }
    if (
        u.HasModifier("modifier_wisp_spirit_invulnerable") ||
        u.HasModifier("modifier_elder_titan_ancestral_spirit_hidden") ||
        u.HasModifier("modifier_elder_titan_ancestral_spirit_invincibility") ||
        u.HasModifier("modifier_muerta_the_calling_invulnerable") ||
        u.HasModifier("modifier_slark_shadow_dance_visual") ||
        u.HasModifier("modifier_megameepo_frame_invulnerable") ||
        u.HasModifier("modifier_largo_frogling")
    ) {
        return true;
    }
    const uName = u.GetUnitName();
    return (
        uName === "npc_dota_wisp_spirit" ||
        uName === "npc_dota_elder_titan_ancestral_spirit" ||
        uName === "npc_dota_dark_willow_creature" ||
        uName === "npc_dota_largo_frogling" ||
        uName === "npc_dota_companion" ||
        uName === "npc_dota_muerta_revenant" ||
        uName === "npc_dota_slark_visual" ||
        uName === "npc_dota_ignis_fatuus" ||
        uName === "npc_dota_beastmaster_axe" ||
        uName === "npc_dota_troll_warlord_axe" ||
        uName === "npc_dota_meepo_megameepo_frame" ||
        uName === "npc_dota_unit_tidehunter_anchor" ||
        uName === "npc_dota_invisible_vision_source" ||
        uName === "npc_dota_plasma_field" ||
        uName === "npc_dota_aether_remnant" ||
        uName === "npc_dota_metamorphosis_fear"
    );
}
