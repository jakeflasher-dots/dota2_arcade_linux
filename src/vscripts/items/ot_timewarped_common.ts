import { ITEM_ATTRIBUTE_BASIS_GEN as BASIS } from "../shared/client_modifier_tuning_generated";
import { UnitAmountModifier } from "../shared/amount_modifier";
import { getSafeBehaviorBits } from "../shared/ability_behavior";
import { packNumbers, unpackNumbers } from "../shared/number_wire";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports) Unified Item Runtime Framework:
 *  - Lazy `UnitEventHub`, `UnitStateSoA`, and `iaus_core` spatial-cache bridges (`0` Client VM heap/import cost)
 *  - `O(1)` `UnitStateSoA.equipItemPotencyFrac` single-source-of-truth item potency lookup (`0` stale entindex leak on recycle)
 *  - One shared thinker for all active Shiva's Guard waves
 *  - Canonical `@both` Archetype Base Classes:
 *      `OtItemPassiveBase`, `OtRegenBarrierModifierBase`, `OtItemAuraPassiveBase`,
 *      `OtKillStackPassiveBase`, `OtKillStackCounterBase`, `OtPakItemHookBase`
 */

import { readAbilityManaCost } from "../core/ability_amounts";
import { BaseModifier, registerModifier } from "../lib/dota_ts_adapter";
import { setPfxControlEntHitloc } from "../modifiers/particle_bindings";
import { OverhaulHooks } from "../core/overhaul_hooks_bridge";
import { ACTIVE_ITEM_SLOTS } from "../shared/equipment_slots";
import { clientCarrierModifier } from "../shared/client_carrier_modifiers";
import { ITEM_ATTR_POTENCY_SHARE, ITEM_BASE_VALUES } from "../shared/item_base_values_generated";
import {
    CUSTOM_ITEM_POTENCY_CFG_GEN,
    evalItemPotencyValue,
    hasAnyItemPotencySpecs,
    lookupItemPotencyKeySpec,
} from "../shared/item_potency_specials_shared";
import { ITEM_TRAIT_SPECS, type ItemTraitSpec } from "../shared/item_traits_generated";
export { ITEM_TRAIT_SPECS, type ItemTraitSpec };

/** Dota 7.42 unified health-restoration amp/reduction (`0x17f = 383`), replacing dead `0x36`/`0x37` lifesteal properties. */
export const MODIFIER_PROPERTY_RESTORATION_AMPLIFICATION = (
    (globalThis as unknown as Record<string, number>).MODIFIER_PROPERTY_RESTORATION_AMPLIFICATION ?? 383
) as ModifierFunction;

const MAX_SOA_SLOT = 16382;
const WAVE_STEP_SEC = 0.1;

export function getItemTraitSpec(abOrName: CDOTABaseAbility | string | undefined): ItemTraitSpec | undefined {
    if (abOrName === undefined) return undefined;
    if (typeof abOrName === "string") {
        return ITEM_TRAIT_SPECS[abOrName];
    }
    if (abOrName.IsNull()) return undefined;
    return ITEM_TRAIT_SPECS[abOrName.GetAbilityName()];
}

/** Compile-time inlined bitmask matching `UnitFlag` in `core/unit_state_soa.ts` (`0` runtime require on Client VM). */
export const enum TwUnitFlag {
    IS_COMMANDER = 1 << 0,
    IS_CAPTAIN = 1 << 1,
    PERSISTENT = 1 << 3,
    DEFEATED = 1 << 4,
    BANISHED = 1 << 6,
    COSMETIC_PROP = 1 << 10,
    ALLOW_ITEM_SYNC = 1 << 16,
    IS_HERO_CREEP = 1 << 17,
    COMMANDER_OWNED = 1 << 23,
    OMG_PROXY = 1 << 27,
    IS_ENEMY_LEADER = 1 << 28,
    STANDBY_OR_OUT_MASK = (1 << 6) | (1 << 4),
    HERO_THREAT_MASK = (1 << 0) | (1 << 1) | (1 << 17) | (1 << 28),
}

/** Compile-time inlined bitmask matching `UnitFlag2` in `core/unit_state_soa.ts` (`0` runtime require on Client VM). */
export const enum TwUnitFlag2 {
    STRONG_ILLUSION = 1 << 7,
    MIRAGE_CLONE = 1 << 12,
    MIRROR_BLOCK_READY = 1 << 21,
}

export const enum TwVfxSlot {
    DEFAULT = 0,
    ATTACK_LIFESTEAL = 1,
    SPELL_LIFESTEAL = 2,
    MANA_BURN = 3,
    DARK_ENERGY = 4,
    ABYSSAL_PURSUIT = 5,
}

export interface LazyItemEventHub {
    readonly damageEventThreshold: number;
    subscribeSource<M extends CDOTA_Buff>(
        unit: CDOTA_BaseNPC | undefined,
        evName: "ON_ATTACK_LANDED" | "ON_TAKEDAMAGE" | "ON_ABILITY_FULLY_CAST",
        mod: M,
        fn: (this: M, params: any) => void,
        allowPrep?: boolean,
        allowLowDamage?: boolean,
    ): void;
    subscribeTarget<M extends CDOTA_Buff>(
        unit: CDOTA_BaseNPC | undefined,
        evName: "ON_ATTACK_LANDED" | "ON_TAKEDAMAGE" | "ON_DEATH",
        mod: M,
        fn: (this: M, params: any) => void,
        allowLowDamage?: boolean,
    ): void;
    subscribeCastEcho<M extends CDOTA_Buff>(
        unit: CDOTA_BaseNPC | undefined,
        mod: M,
        fn: (this: M, caster: CDOTA_BaseNPC, ability: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined) => void,
        matchEnemyTeam?: boolean,
    ): void;
    subscribeAnyDeath<M extends CDOTA_Buff>(
        unit: CDOTA_BaseNPC | undefined,
        mod: M,
        fn: (this: M, deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined) => void,
    ): void;
    registerLethalInterceptor(unit: CDOTA_BaseNPC, mod: CDOTA_Buff, fn: (damage: number) => boolean): void;
    unsubscribeMod(unit: CDOTA_BaseNPC | undefined, mod: CDOTA_Buff | undefined): void;
    isUnitInActiveCombat(u: CDOTA_BaseNPC | undefined, allowDead?: boolean): boolean;
    isReflectOrHpLoss(flags: number | undefined): boolean;
    canSpawnFX(): boolean;
    scheduleTransientFXDestroy(p: ParticleID | undefined, ttlSeconds: number): void;
    dealSafeDamage(
        attacker: CDOTA_BaseNPC | undefined,
        victim: CDOTA_BaseNPC | undefined,
        ability: CDOTABaseAbility | undefined,
        amount: number,
        dmgType?: DamageTypes,
        extraFlags?: DamageFlag,
    ): number;
    executePersistentSafeLethalKill(
        victim: CDOTA_BaseNPC | undefined,
        attacker?: CDOTA_BaseNPC,
        ability?: CDOTABaseAbility,
    ): void;
    resolveAirSafeGroundPos(rawDest: Vector, unit: CDOTA_BaseNPC | undefined, fallbackOrigin?: Vector): Vector;
    displaceUnitAirSafe(unit: CDOTA_BaseNPC | undefined, rawDest: Vector, fallbackOrigin?: Vector): Vector;
    emitCombatSound(
        soundName: string,
        emitter: CDOTA_BaseNPC | undefined,
        minIntervalSec?: number,
        maxPerTick?: number,
    ): boolean;
}

export interface LazyCombatRuntimeHost {
    readonly runSeed: number;
    isCombatActive(): boolean;
    getPhase(): string;
    getCommander(): CDOTA_BaseNPC_Hero | undefined;
    getRound(): number;
    grantGold(amount: number, reason?: string): void;
    markNetDirty(mask: number): void;
    isMirageDuelActive(): boolean;
}

interface LazyCombatRuntimeHostMod {
    getRuntimeHost(): LazyCombatRuntimeHost | undefined;
}

interface LazyEntityLifecycleMod {
    safeRemoveItem(item: CDOTA_Item | undefined): void;
    safeRemoveEntity(ent: CBaseEntity | undefined): void;
}

interface LazyTempAttrLedgerMod {
    getDeploymentAttrBasis(unit: CDOTA_BaseNPC, attr: "str" | "agi" | "int"): number;
    setTempAttrSource(unit: CDOTA_BaseNPC, sourceKey: string, str: number, agi: number, int: number): boolean;
    clearTempAttrSource(unit: CDOTA_BaseNPC, sourceKey: string): boolean;
    getEffectiveAttrItemPotencyFrac(unit: CDOTA_BaseNPC): number;
}

interface ClientTempAttrScalingCarrier extends CDOTA_Buff {
    getClientPermAttrPotencyFrac(): number;
    getClientEffAttrPotencyFrac(): number;
}

interface LazyServerSoAPartial {
    readonly heartListeners: Record<number, HeartListener | undefined>;
    readonly relicBindings?: Record<number, import("../core/unit_state_soa").RelicBinding | undefined>;
    readonly flags: Record<number, number>;
    readonly flags2?: Record<number, number>;
    readonly cheeseShieldDeficit?: Record<number, number>;
    readonly cheeseShieldResumeAt?: Record<number, number>;
    readonly basherRecoveryHits?: Record<number, number>;
    readonly lifestealSources: Record<number, import("../core/unit_state_soa").LifestealGrant[] | undefined>;
    readonly attackLifestealPct?: Record<number, number>;
    readonly spellLifestealPct?: Record<number, number>;
    readonly summonOwnerEntIdx?: Record<number, number>;
    readonly attrItemPotencyFrac: Record<number, number>;
    readonly lastItemAttrFrac: Record<number, number>;
    readonly lastItemDirectFrac: Record<number, number>;
    readonly forgedItemPotencyFrac?: Record<number, number>;
    readonly equipItemPotencyFrac?: Record<number, number>;
    readonly tempStr?: Record<number, number>;
}

export type DamageThresholdSaveFn = (
    victim: CDOTA_BaseNPC,
    preHp: number,
    maxHp: number,
    dmg: number,
) => boolean;

export type RealityEscrowInterceptFn = (victim: CDOTA_BaseNPC, dmg: number) => boolean;
export type OverhealListenerFn = (unit: CDOTA_BaseNPC, overheal: number) => void;
export type RoundBoundaryHookFn = (this: void, isStarting: boolean) => void;
export type ItemAmbientSyncFn = (
    unit: CDOTA_BaseNPC,
    scan?: Readonly<Record<string, CDOTA_Item | undefined>>,
) => void;

type HeartListener = import("../core/unit_state_soa").HeartListener;

export interface RefreshableItemModifier extends CDOTA_Buff {
    resetRefreshablePassiveIcd?: () => void;
}

/** Caller-owned storage for an area pulse and its independent chase target. */
export interface EnemyPulse {
    targets: CDOTA_BaseNPC[];
    nearest?: CDOTA_BaseNPC;
}

interface LazyIausSpatialPartial {
    queryEnemyPulseFromSpatialCache?: (
        team: DotaTeam, cx: number, cy: number, damageRadius: number, chaseRadius: number, pulse: EnemyPulse,
    ) => boolean;
    queryEnemiesInRadiusFromSpatialCache?: (
        teamOfAttacker: DotaTeam,
        cx: number,
        cy: number,
        radius: number,
        out: CDOTA_BaseNPC[],
        heroEligibleOnly?: boolean,
        skipMagicImmune?: boolean,
    ) => boolean;
}

export interface PromoteableItemModifier extends CDOTA_Buff {
    GetName(): string;
    rebindHubSubscriptions?: (forcePrimary?: boolean) => void;
    syncPrimaryState?: (forcePrimary?: boolean) => void;
}

interface ActiveExpandingWave {
    caster: CDOTA_BaseNPC | undefined;
    ability: CDOTABaseAbility | undefined;
    team: DotaTeam;
    fx: ParticleID;
    prevX: number;
    prevY: number;
    maxRad: number;
    speed: number;
    dmg: number;
    slowDur: number;
    ampDur: number;
    startedAt: number;
    hitGen: number;
    hitStamp: Record<number, number | undefined>;
}

export const IS_SRV = typeof IsServer === "function" && IsServer();
export const EMPTY_MOD_FUNCS: ModifierFunction[] = [];
export const EMPTY_MOD_STATES: Partial<Record<ModifierState, boolean>> = {};

export interface PakItemHookSpec {
    readonly itemName: string;
    readonly modName: string;
}

export interface KillStackItemSpec {
    readonly itemName: string;
    readonly modName: string;
}

export const KILL_STACK_ITEM_SPECS: readonly KillStackItemSpec[] = [
    { itemName: "item_ot_tw_vladmir", modName: "modifier_ot_tw_vladmir_kill_stacks" },
    { itemName: "item_ot_tw_kaya_and_sange", modName: "modifier_ot_tw_kns_kill_stacks" },
    { itemName: "item_ot_tw_assault", modName: "modifier_ot_tw_assault_kill_stacks" },
    { itemName: "item_yasha_and_kaya", modName: "modifier_ot_tw_ynk_kill_stacks" },
    { itemName: "item_desolator", modName: "modifier_ot_tw_desolator_kill_stacks" },
];

const SKIP_REFRESH_ITEMS: Readonly<Record<string, true | undefined>> = {
    item_ot_tw_refresher: true,
    item_refresher: true,
    item_refresher_shard: true,
    item_ot_tw_ex_machina: true,
    item_ex_machina: true,
    item_phoenix_ash: true,
    item_helm_of_the_undying: true,
    item_aegis: true,
    item_cheese: true,
};

export function canRefreshItem(name: string): boolean {
    return SKIP_REFRESH_ITEMS[name] !== true;
}

/**
 * Zero-cost stance switches, form swaps, cancel/return sub-abilities, and reagent orbs
 * excluded from genuine-spell cast triggers across all curated & olden innates and overhauls.
 */
export const SKIP_CAST_ABS: Readonly<Record<string, true | undefined>> = {
    invoker_quas: true,
    invoker_wex: true,
    invoker_exort: true,
    invoker_invoke: true,
    troll_warlord_switch_stance: true,
    kez_switch_weapons: true,
    kez_shodo_sai_parry_cancel: true,
    monkey_king_mischief: true,
    monkey_king_untransform: true,
    morphling_morph_agi: true,
    morphling_morph_str: true,
    morphling_morph_replicate: true,
    brewmaster_drunken_brawler: true,
    rubick_telekinesis_land: true,
    rubick_telekinesis_land_self: true,
    wisp_spirits_in: true,
    wisp_spirits_out: true,
    wisp_spirits_movement: true,
    wisp_tether_break: true,
    kunkka_return: true,
    elder_titan_return_spirit: true,
    elder_titan_move_spirit: true,
    puck_ethereal_jaunt: true,
    phoenix_icarus_dive_stop: true,
    phoenix_sun_ray_stop: true,
    phoenix_sun_ray_toggle_move: true,
    dawnbreaker_converge: true,
    spectre_reality: true,
    hoodwink_sharpshooter_release: true,
    primal_beast_onslaught_release: true,
    nyx_assassin_unburrow: true,
    ringmaster_tame_the_beasts_crack: true,
    shredder_return_chakram: true,
    shredder_return_chakram_2: true,
    bane_nightmare_end: true,
    life_stealer_consume: true,
    ancient_apparition_ice_blast_release: true,
    tusk_launch_snowball: true,
    naga_siren_song_of_the_siren_cancel: true,
    pudge_eject: true,
    pangolier_gyroshell_stop: true,
    pangolier_rollup_stop: true,
    shadow_demon_shadow_poison_release: true,
};

export interface MantaIllusionRecord {
    caster: CDOTA_BaseNPC;
    illusions: CDOTA_BaseNPC[];
}

function createCommonState() {
    return {
        hub: undefined as LazyItemEventHub | undefined,
        hubChecked: false,
        soa: undefined as LazyServerSoAPartial | undefined,
        soaChecked: false,
        hostMod: undefined as LazyCombatRuntimeHostMod | undefined,
        hostModChecked: false,
        lifecycleMod: undefined as LazyEntityLifecycleMod | undefined,
        lifecycleModChecked: false,
        tempAttrLedger: undefined as LazyTempAttrLedgerMod | undefined,
        tempAttrLedgerChecked: false,
        iaus: undefined as LazyIausSpatialPartial | undefined,
        iausChecked: false,
        derivedStats: undefined as { primaryDamage: number; universalDamage: number; hpPerStr: number } | undefined,
        derivedChecked: false,
        killStackSpecByMod: {} as Record<string, KillStackItemSpec | undefined>,
        killStackIdxByItem: {} as Record<string, number | undefined>,
        killStackItemScratch: [] as (CDOTA_Item | undefined)[],
        killStackCountScratch: [] as number[],
        waves: {
            slots: [] as ActiveExpandingWave[],
            activeCount: 0,
            thinkerRunning: false,
            seq: 0,
        },
        vfxLastAt: {} as Record<number, number | undefined>,
        enemyScratch: [] as CDOTA_BaseNPC[],
        pakHookSpecs: [] as PakItemHookSpec[],
        pakDedicatedMap: {} as Record<string, true | undefined>,
        pakScanScratch: {} as Record<string, CDOTA_Item | undefined>,
        itemAmbientSync: undefined as ItemAmbientSyncFn | undefined,
        cheeseTooltipFuncs: undefined as ModifierFunction[] | undefined,
        symSpellBarrierFuncs: undefined as ModifierFunction[] | undefined,
        symPhysBarrierFuncs: undefined as ModifierFunction[] | undefined,
        traitFuncsCache: {} as Record<string, ModifierFunction[] | undefined>,
        traitStatesCache: {} as Record<string, Partial<Record<ModifierState, boolean>> | undefined>,
        aeonSaveByEnt: {} as Record<number, DamageThresholdSaveFn | undefined>,
        snySaveByEnt: {} as Record<number, DamageThresholdSaveFn | undefined>,
        realityEscrowByEnt: {} as Record<number, RealityEscrowInterceptFn | undefined>,
        realityEscrowAmountByEnt: {} as Record<number, number | undefined>,
        thresholdSaveCount: 0,
        realityEscrowCount: 0,
        overhealByEnt: {} as Record<number, OverhealListenerFn | undefined>,
        roundBoundaryByKey: {} as Record<string, RoundBoundaryHookFn | undefined>,
        permanentLotusMods: new Set<OtItemPassiveBase>(),
        roundEpoch: 0,
        roundStartedAt: 0,
        basherTargets: {} as Record<number, true | undefined>,
        mantaRegistry: undefined as Record<number, MantaIllusionRecord | undefined> | undefined,
        inPotencyRefresh: false,
        pendingForceRefreshEntIdx: -1,
        permanentPotencyDepth: 0,
        clientMantaBfFrame: -1,
        clientMantaForge: 0,
        clientMantaEquip: 0,
        clientMantaPAttr: 0,
        carrierItemStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
        mantaStrongIlluFuncs: undefined as ModifierFunction[] | undefined,
        swiftBlinkBuffFuncs: undefined as ModifierFunction[] | undefined,
        swiftBlinkBuffStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
        dmgScratch: {
            victim: undefined as unknown as CDOTA_BaseNPC,
            attacker: undefined as unknown as CDOTA_BaseNPC,
            ability: undefined as CDOTABaseAbility | undefined,
            damage: 0,
            damage_type: (IS_SRV ? DamageTypes.MAGICAL : 0) as DamageTypes,
            damage_flags: (IS_SRV ? DamageFlag.NONE : 0) as DamageFlag,
        } as ApplyDamageOptions,
    };
}

/**
 * Consolidated runtime state (`1` LuaJIT upvalue across all common item helpers).
 * Persisted on `globalThis.__otTwCommonState` on Server so C++ Modifier VM `dofile("items/ot_timewarped_common.lua")`
 * shares the exact same `pakHookSpecs`, threshold-save maps, and potency inputs as the main VScript VM.
 */
const gTw = globalThis as unknown as { __otTwCommonState?: ReturnType<typeof createCommonState> };
const C = IS_SRV ? (gTw.__otTwCommonState ??= createCommonState()) : createCommonState();
if (IS_SRV) {
    const specByMod: Record<string, KillStackItemSpec | undefined> = {};
    const idxByItem: Record<string, number | undefined> = {};
    for (let i = 0; i < KILL_STACK_ITEM_SPECS.length; i++) {
        const sp = KILL_STACK_ITEM_SPECS[i];
        specByMod[sp.modName] = sp;
        idxByItem[sp.itemName] = i;
    }
    C.killStackSpecByMod = specByMod;
    C.killStackIdxByItem = idxByItem;
    C.killStackItemScratch ??= [];
    C.killStackCountScratch ??= [];
    C.permanentLotusMods ??= new Set();
    C.roundEpoch ??= 0;
    C.roundStartedAt ??= 0;
    C.basherTargets ??= {};
    C.realityEscrowAmountByEnt ??= {};
    C.permanentPotencyDepth ??= 0;
    if (C.thresholdSaveCount === undefined) {
        let n = 0;
        for (const [_k, v] of pairs(C.aeonSaveByEnt)) {
            if (v !== undefined) n++;
        }
        for (const [_k, v] of pairs(C.snySaveByEnt)) {
            if (v !== undefined) n++;
        }
        C.thresholdSaveCount = n;
    }
    if (C.realityEscrowCount === undefined) {
        let n = 0;
        if (C.realityEscrowByEnt !== undefined) {
            for (const [_k, v] of pairs(C.realityEscrowByEnt)) {
                if (v !== undefined) n++;
            }
        }
        C.realityEscrowCount = n;
    }
}

function srvRequire<T>(mod: string): T {
    return require(mod) as T;
}

function getServerSoA(): LazyServerSoAPartial | undefined {
    if (!IS_SRV) return undefined;
    const g = globalThis as unknown as { __otUnitStateSoA?: LazyServerSoAPartial };
    if (g.__otUnitStateSoA !== undefined) {
        C.soa = g.__otUnitStateSoA;
        return C.soa;
    }
    if (!C.soaChecked) {
        C.soaChecked = true;
        C.soa = srvRequire<{ UnitStateSoA?: LazyServerSoAPartial }>("core.unit_state_soa").UnitStateSoA;
    }
    return C.soa;
}

export function getLazyRuntimeHost(): LazyCombatRuntimeHost | undefined {
    if (!IS_SRV) return undefined;
    if (!C.hostModChecked) {
        C.hostModChecked = true;
        C.hostMod = srvRequire<LazyCombatRuntimeHostMod>("core.combat_runtime_host");
    }
    return C.hostMod !== undefined ? C.hostMod.getRuntimeHost() : undefined;
}

function getServerLifecycle(): LazyEntityLifecycleMod | undefined {
    if (!IS_SRV) return undefined;
    if (!C.lifecycleModChecked) {
        C.lifecycleModChecked = true;
        C.lifecycleMod = srvRequire<LazyEntityLifecycleMod>("core.entity_lifecycle");
    }
    return C.lifecycleMod;
}

function getServerTempAttrLedger(): LazyTempAttrLedgerMod | undefined {
    if (!IS_SRV) return undefined;
    if (!C.tempAttrLedgerChecked) {
        C.tempAttrLedgerChecked = true;
        C.tempAttrLedger = srvRequire<LazyTempAttrLedgerMod>("core.temp_attr_ledger");
    }
    return C.tempAttrLedger;
}

export function getDeploymentAttrBasis(unit: CDOTA_BaseNPC | undefined, attr: "str" | "agi" | "int"): number {
    if (!IS_SRV || unit === undefined || unit.IsNull()) return 0;
    const ledger = getServerTempAttrLedger();
    return ledger !== undefined ? ledger.getDeploymentAttrBasis(unit, attr) : 0;
}

export function setTempAttrSource(
    unit: CDOTA_BaseNPC | undefined,
    sourceKey: string,
    str: number,
    agi: number,
    int: number,
): boolean {
    if (!IS_SRV || unit === undefined || unit.IsNull()) return false;
    const ledger = getServerTempAttrLedger();
    return ledger !== undefined ? ledger.setTempAttrSource(unit, sourceKey, str, agi, int) : false;
}

export function clearTempAttrSource(unit: CDOTA_BaseNPC | undefined, sourceKey: string): boolean {
    if (!IS_SRV || unit === undefined || unit.IsNull()) return false;
    const ledger = getServerTempAttrLedger();
    return ledger !== undefined ? ledger.clearTempAttrSource(unit, sourceKey) : false;
}

export function getEffectiveAttrItemPotencyFrac(unit: CDOTA_BaseNPC | undefined): number {
    if (!IS_SRV || unit === undefined || unit.IsNull()) return 0;
    const ledger = getServerTempAttrLedger();
    if (ledger !== undefined) {
        return ledger.getEffectiveAttrItemPotencyFrac(unit);
    }
    const idx = uEntIdx(unit);
    return idx >= 0 ? (getServerSoA()?.attrItemPotencyFrac[idx] ?? 0) : 0;
}

export function getUnitTempStr(unit: CDOTA_BaseNPC | undefined): number {
    if (!IS_SRV || unit === undefined || unit.IsNull()) return 0;
    const idx = uEntIdx(unit);
    if (idx < 0) return 0;
    const soa = getServerSoA();
    return soa !== undefined && soa.tempStr !== undefined ? (soa.tempStr[idx] ?? 0) : 0;
}

function findClientTempAttrScalingMod(unit: CDOTA_BaseNPC | undefined): ClientTempAttrScalingCarrier | undefined {
    if (unit === undefined || unit.IsNull()) return undefined;
    return clientCarrierModifier(unit, "temp_attr") as ClientTempAttrScalingCarrier | undefined;
}

export function safeRemoveItem(item: CDOTA_Item | undefined): void {
    if (!IS_SRV || item === undefined || item.IsNull()) return;
    getServerLifecycle()?.safeRemoveItem(item);
}

export function safeRemoveEntity(ent: CBaseEntity | undefined): void {
    if (!IS_SRV || ent === undefined || ent.IsNull()) return;
    getServerLifecycle()?.safeRemoveEntity(ent);
}

export function uEntIdx(u: CBaseEntity | undefined): number {
    if (u === undefined || u.IsNull() || typeof u.entindex !== "function") {
        return -1;
    }
    const idx = u.entindex() as number;
    return idx >= 0 && idx <= MAX_SOA_SLOT ? idx : -1;
}

export function hasEntFlag(u: CBaseEntity | undefined, mask: number): boolean {
    if (!IS_SRV) return false;
    const idx = uEntIdx(u);
    if (idx < 0) return false;
    const soa = getServerSoA();
    if (soa === undefined) return false;
    const f = soa.flags[idx];
    return f !== undefined && (f & mask) !== 0;
}

export function setEntFlag(u: CBaseEntity | undefined, mask: number, on: boolean): void {
    if (!IS_SRV) return;
    const idx = uEntIdx(u);
    if (idx < 0) return;
    const soa = getServerSoA();
    if (soa === undefined) return;
    const prev = soa.flags[idx] ?? 0;
    soa.flags[idx] = on ? prev | mask : prev & ~mask;
}

export function hasEntFlag2(u: CBaseEntity | undefined, mask: number): boolean {
    if (!IS_SRV) return false;
    const idx = uEntIdx(u);
    if (idx < 0) return false;
    const soa = getServerSoA();
    if (soa === undefined || soa.flags2 === undefined) return false;
    const f = soa.flags2[idx];
    return f !== undefined && (f & mask) !== 0;
}

export function setEntFlag2(u: CBaseEntity | undefined, mask: number, on: boolean): void {
    if (!IS_SRV) return;
    const idx = uEntIdx(u);
    if (idx < 0) return;
    const soa = getServerSoA();
    if (soa === undefined || soa.flags2 === undefined) return;
    const prev = soa.flags2[idx] ?? 0;
    soa.flags2[idx] = on ? prev | mask : prev & ~mask;
}

/**
 * Returns `true` ONLY for standard weak illusions (`1.12` Manta Strong Illusions carry `UnitFlag2.STRONG_ILLUSION`
 * on Server and `modifier_ot_tw_manta_strong_illusion` on Client so they receive `100%` item potency).
 */
export function isWeakIllusion(u: CDOTA_BaseNPC | undefined): boolean {
    if (u === undefined || u.IsNull() || typeof u.IsIllusion !== "function" || !u.IsIllusion()) {
        return false;
    }
    if (!IS_SRV) return clientCarrierModifier(u, "manta") === undefined;
    if (hasEntFlag2(u, TwUnitFlag2.STRONG_ILLUSION)) return false;
    if (typeof u.HasModifier === "function" && u.HasModifier("modifier_ot_tw_manta_strong_illusion")) {
        return false;
    }
    return true;
}

/** Replace one physical modifier's contribution on rebind. Summing the
 * small list here avoids subtraction residue after upgrades and removals.
 * Combat reads only the two totals, and no new handles survive teardown. */
export function setUnitLifesteal(u: CDOTA_BaseNPC | undefined, source: CDOTA_Buff, attack: number, spell: number): void {
    if (!IS_SRV) return;
    const idx = uEntIdx(u);
    if (idx < 0) return;
    const soa = getServerSoA();
    if (!soa?.attackLifestealPct || !soa.spellLifestealPct) return;
    const prevAttack = soa.attackLifestealPct[idx] ?? 0;
    const prevSpell = soa.spellLifestealPct[idx] ?? 0;
    const remove = attack <= 0 && spell <= 0;
    let grants = soa.lifestealSources[idx];
    if (!grants) {
        if (remove) return;
        grants = soa.lifestealSources[idx] = [];
    }
    let i = 0;
    while (i < grants.length && grants[i].source !== source) i++;
    if (i === grants.length) {
        if (remove) return;
        grants.push({ source, attack, spell });
    } else if (remove) {
        grants.splice(i, 1);
    } else {
        const grant = grants[i];
        if (grant.attack === attack && grant.spell === spell) return;
        grant.attack = attack;
        grant.spell = spell;
    }
    let totalAttack = 0;
    let totalSpell = 0;
    for (const grant of grants) {
        totalAttack += grant.attack;
        totalSpell += grant.spell;
    }
    soa.attackLifestealPct[idx] = totalAttack;
    soa.spellLifestealPct[idx] = totalSpell;
    if (grants.length === 0) soa.lifestealSources[idx] = undefined;
    if (u !== undefined && !u.IsNull() && ((prevAttack > 0 && totalAttack <= 0) || (prevSpell > 0 && totalSpell <= 0))) {
        const sync = (globalThis as unknown as { __otSyncLifestealCredits?: (unit: CDOTA_BaseNPC) => void })
            .__otSyncLifestealCredits;
        if (sync !== undefined) sync(u);
    }
}

export function getUnitSummonOwner(u: CBaseEntity | undefined): CDOTA_BaseNPC | undefined {
    if (!IS_SRV || u === undefined || u.IsNull()) return undefined;
    const idx = uEntIdx(u);
    if (idx >= 0) {
        const soa = getServerSoA();
        const ownerIdx = soa?.summonOwnerEntIdx?.[idx] ?? 0;
        if (ownerIdx > 0) {
            const owner = EntIndexToHScript(ownerIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
            if (owner !== undefined && !owner.IsNull()) {
                return owner;
            }
        }
    }
    const rawOwner = (u as CDOTA_BaseNPC).GetOwnerEntity?.() as CDOTA_BaseNPC | undefined;
    return rawOwner !== undefined && !rawOwner.IsNull() ? rawOwner : undefined;
}

export function registerAeonThresholdSave(u: CBaseEntity | undefined, fn: DamageThresholdSaveFn): void {
    if (!IS_SRV) return;
    const idx = uEntIdx(u);
    if (idx >= 0) {
        if (C.aeonSaveByEnt[idx] === undefined) {
            C.thresholdSaveCount = (C.thresholdSaveCount ?? 0) + 1;
        }
        C.aeonSaveByEnt[idx] = fn;
    }
}

export function unregisterAeonThresholdSave(u: CBaseEntity | undefined, fn: DamageThresholdSaveFn): void {
    if (!IS_SRV) return;
    const idx = uEntIdx(u);
    if (idx >= 0) {
        if (C.aeonSaveByEnt[idx] === fn) {
            C.aeonSaveByEnt[idx] = undefined;
            C.thresholdSaveCount = math.max(0, (C.thresholdSaveCount ?? 1) - 1);
        }
        return;
    }
    for (const [k, v] of pairs(C.aeonSaveByEnt)) {
        if (v === fn) {
            C.aeonSaveByEnt[k] = undefined;
            C.thresholdSaveCount = math.max(0, (C.thresholdSaveCount ?? 1) - 1);
        }
    }
}

export function registerSnyThresholdSave(u: CBaseEntity | undefined, fn: DamageThresholdSaveFn): void {
    if (!IS_SRV) return;
    const idx = uEntIdx(u);
    if (idx >= 0) {
        if (C.snySaveByEnt[idx] === undefined) {
            C.thresholdSaveCount = (C.thresholdSaveCount ?? 0) + 1;
        }
        C.snySaveByEnt[idx] = fn;
    }
}

export function unregisterSnyThresholdSave(u: CBaseEntity | undefined, fn: DamageThresholdSaveFn): void {
    if (!IS_SRV) return;
    const idx = uEntIdx(u);
    if (idx >= 0) {
        if (C.snySaveByEnt[idx] === fn) {
            C.snySaveByEnt[idx] = undefined;
            C.thresholdSaveCount = math.max(0, (C.thresholdSaveCount ?? 1) - 1);
        }
        return;
    }
    for (const [k, v] of pairs(C.snySaveByEnt)) {
        if (v === fn) {
            C.snySaveByEnt[k] = undefined;
            C.thresholdSaveCount = math.max(0, (C.thresholdSaveCount ?? 1) - 1);
        }
    }
}

export function registerRealityEscrow(u: CBaseEntity | undefined, fn: RealityEscrowInterceptFn): void {
    if (!IS_SRV) return;
    const idx = uEntIdx(u);
    if (idx >= 0) {
        const map = (C.realityEscrowByEnt ??= {});
        if (map[idx] === undefined) {
            C.realityEscrowCount = (C.realityEscrowCount ?? 0) + 1;
        }
        map[idx] = fn;
        (C.realityEscrowAmountByEnt ??= {})[idx] = 0;
    }
}

export function unregisterRealityEscrow(u: CBaseEntity | undefined, fn: RealityEscrowInterceptFn): void {
    if (!IS_SRV || C.realityEscrowByEnt === undefined) return;
    const idx = uEntIdx(u);
    if (idx >= 0) {
        if (C.realityEscrowByEnt[idx] === fn) {
            C.realityEscrowByEnt[idx] = undefined;
            if (C.realityEscrowAmountByEnt !== undefined) {
                C.realityEscrowAmountByEnt[idx] = undefined;
            }
            C.realityEscrowCount = math.max(0, (C.realityEscrowCount ?? 1) - 1);
        }
        return;
    }
    for (const [k, v] of pairs(C.realityEscrowByEnt)) {
        if (v === fn) {
            C.realityEscrowByEnt[k] = undefined;
            if (C.realityEscrowAmountByEnt !== undefined) {
                C.realityEscrowAmountByEnt[k] = undefined;
            }
            C.realityEscrowCount = math.max(0, (C.realityEscrowCount ?? 1) - 1);
        }
    }
}

export function getRealityEscrowAmount(eIdx: number): number {
    if (!IS_SRV || (C.realityEscrowCount ?? 0) <= 0 || eIdx < 0 || C.realityEscrowAmountByEnt === undefined) {
        return 0;
    }
    return C.realityEscrowAmountByEnt[eIdx] ?? 0;
}

export function registerOverhealListener(u: CBaseEntity | undefined, fn: OverhealListenerFn): void {
    if (!IS_SRV) return;
    const idx = uEntIdx(u);
    if (idx >= 0) {
        (C.overhealByEnt ??= {})[idx] = fn;
    }
}

export function unregisterOverhealListener(u: CBaseEntity | undefined, fn: OverhealListenerFn): void {
    if (!IS_SRV) return;
    const idx = uEntIdx(u);
    if (idx >= 0 && C.overhealByEnt !== undefined && C.overhealByEnt[idx] === fn) {
        C.overhealByEnt[idx] = undefined;
    }
}

export function registerHeartListener(u: CDOTA_BaseNPC, listener: HeartListener): void {
    if (!IS_SRV) return;
    const idx = uEntIdx(u);
    const listeners = getServerSoA()?.heartListeners;
    if (listeners && idx >= 0) listeners[idx] = listener;
}

export function unregisterHeartListener(u: CDOTA_BaseNPC, listener: HeartListener): void {
    if (!IS_SRV) return;
    const idx = uEntIdx(u);
    const listeners = getServerSoA()?.heartListeners;
    if (listeners && idx >= 0 && listeners[idx] === listener) listeners[idx] = undefined;
}

export function registerRoundBoundaryHook(key: string, fn: RoundBoundaryHookFn): void {
    if (!IS_SRV || key === "") return;
    (C.roundBoundaryByKey ??= {})[key] = fn;
}

/** Changes at both deployment and settlement, including rounds with the same carrier. */
export function itemRoundEpoch(): number {
    return C.roundEpoch;
}

export function itemRoundStartedAt(): number {
    return C.roundStartedAt;
}

export interface HelmWraithState extends CDOTA_Buff {
    lethalAttacker?: CDOTA_BaseNPC;
    expiring?: boolean;
}

/** A modifier can still be found during its own OnDestroy callback. Its final
 * damage must pass through the normal lethal path without retaining the floor. */
export function hasHelmWraith(unit: CDOTA_BaseNPC): boolean {
    const form = unit.FindModifierByName("modifier_ot_helm_wraith") as HelmWraithState | undefined;
    return form !== undefined && !form.IsNull() && !form.expiring;
}

/** Recovery belongs to the victim so Manta copies and multiple attackers share it.
 * Only the touched indices need clearing when a persistent unit changes rounds. */
export function consumeBasherRecoveryHit(target: CDOTA_BaseNPC): boolean {
    const recovery = getServerSoA()?.basherRecoveryHits;
    if (recovery === undefined) return false;
    const idx = target.entindex();
    const hits = recovery[idx] ?? 0;
    if (hits <= 0) return false;
    if (!target.IsStunned()) recovery[idx] = hits - 1;
    return true;
}

export function beginBasherRecovery(target: CDOTA_BaseNPC, hits: number): void {
    const idx = uEntIdx(target);
    const recovery = getServerSoA()?.basherRecoveryHits;
    if (recovery === undefined || idx < 0) return;
    C.basherTargets[idx] = true;
    recovery[idx] = hits;
}

export function __otCheckItemDamageThresholdSaves(
    victim: CDOTA_BaseNPC,
    preHp: number,
    maxHp: number,
    dmg: number,
    victimIdx?: number,
): number | undefined {
    if (!IS_SRV || (C.thresholdSaveCount ?? 0) <= 0 || dmg <= 0) return undefined;
    const idx = victimIdx !== undefined ? victimIdx : uEntIdx(victim);
    if (idx < 0) return undefined;
    const aeonFn = C.aeonSaveByEnt[idx];
    const snyFn = C.snySaveByEnt[idx];
    if (aeonFn === undefined && snyFn === undefined) return undefined;
    const effMaxHp = maxHp > 0 ? maxHp : math.max(1, victim.GetMaxHealth());
    if (aeonFn !== undefined && aeonFn(victim, preHp, effMaxHp, dmg)) {
        return 1;
    }
    if (snyFn !== undefined && snyFn(victim, preHp, effMaxHp, dmg)) {
        return 2;
    }
    return undefined;
}

export function __otInterceptRealityEscrowDamage(
    victim: CDOTA_BaseNPC,
    dmg: number,
    victimIdx?: number,
): boolean {
    if (!IS_SRV || (C.realityEscrowCount ?? 0) <= 0 || dmg <= 0 || C.realityEscrowByEnt === undefined) {
        return false;
    }
    const idx = victimIdx !== undefined ? victimIdx : uEntIdx(victim);
    if (idx < 0) return false;
    const fn = C.realityEscrowByEnt[idx];
    if (fn !== undefined && fn(victim, dmg) === true) {
        const amtMap = (C.realityEscrowAmountByEnt ??= {});
        amtMap[idx] = (amtMap[idx] ?? 0) + dmg;
        return true;
    }
    return false;
}

if (IS_SRV) {
    const gHooks = globalThis as unknown as {
        __otCheckItemDamageThresholdSaves?: (
            victim: CDOTA_BaseNPC,
            preHp: number,
            maxHp: number,
            dmg: number,
            victimIdx?: number,
        ) => number | undefined;
        __otInterceptRealityEscrowDamage?: (victim: CDOTA_BaseNPC, dmg: number, victimIdx?: number) => boolean;
        __otNotifyOverheal?: (target: CDOTA_BaseNPC, targetIdx: number, overheal: number) => void;
        __otOnCombatRoundBoundary?: (isStarting: boolean) => void;
    };
    gHooks.__otCheckItemDamageThresholdSaves = __otCheckItemDamageThresholdSaves;
    gHooks.__otInterceptRealityEscrowDamage = __otInterceptRealityEscrowDamage;
    gHooks.__otNotifyOverheal = (target: CDOTA_BaseNPC, targetIdx: number, overheal: number): void => {
        if (targetIdx < 0 || overheal <= 0 || C.overhealByEnt === undefined) return;
        const fn = C.overhealByEnt[targetIdx];
        if (fn !== undefined) {
            fn(target, overheal);
        }
    };
    gHooks.__otOnCombatRoundBoundary = (isStarting: boolean): void => {
        C.roundEpoch++;
        if (isStarting) C.roundStartedAt = GameRules.GetGameTime();
        const soa = getServerSoA();
        const recovery = soa?.basherRecoveryHits;
        for (const [idx] of pairs(C.basherTargets)) {
            if (recovery !== undefined) recovery[idx] = 0;
            C.basherTargets[idx] = undefined;
        }
        if (soa) {
            for (const [idx, heart] of pairs(soa.heartListeners)) {
                if (!heart || heart.IsNull()) soa.heartListeners[idx] = undefined;
                else heart.onRecoveryRoundBoundary(isStarting);
            }
        }
        const map = C.roundBoundaryByKey;
        if (map === undefined) return;
        for (const [_k, cb] of pairs(map)) {
            if (cb !== undefined) {
                cb(isStarting);
            }
        }
    };
}

export function setUnitCheeseShieldSoA(u: CBaseEntity | undefined, deficit: number, resumeAt: number): void {
    if (!IS_SRV) return;
    const idx = uEntIdx(u);
    if (idx < 0) return;
    const soa = getServerSoA();
    if (soa === undefined) return;
    if (soa.cheeseShieldDeficit !== undefined) {
        soa.cheeseShieldDeficit[idx] = deficit > 0 ? deficit : 0;
    }
    if (soa.cheeseShieldResumeAt !== undefined) {
        soa.cheeseShieldResumeAt[idx] = resumeAt > 0 ? resumeAt : 0;
    }
}

export function scaleEnemyDebuffDur(
    caster: CDOTA_BaseNPC | undefined,
    target: CDOTA_BaseNPC,
    rawDur: number,
): number {
    if (rawDur <= 0) {
        return rawDur;
    }
    if (caster !== undefined && !caster.IsNull() && target.GetTeamNumber() === caster.GetTeamNumber()) {
        return rawDur;
    }
    const sr = typeof target.GetStatusResistance === "function" ? target.GetStatusResistance() : 0;
    return rawDur * math.max(0.1, 1.0 - sr);
}

/**
 * Shared cooldown & charge reset for `item_ot_tw_refresher` (`includeAbilities = true`) and
 * `item_ot_tw_ex_machina` (`includeAbilities = false`). Resets active/backpack/15..16 items
 * (skipping refresher-class items), restores full charges on `item_ot_tw_sphere`, and invokes
 * `resetRefreshablePassiveIcd()` on any active modifier supporting passive ICD reset.
 */
export function refreshCarrierItems(
    caster: CDOTA_BaseNPC,
    includeAbilities: boolean,
    sourceItem?: CDOTA_Item,
    requiredSpellSeconds = 0,
): void {
    if (!IS_SRV || caster === undefined || caster.IsNull()) return;
    let remaining = requiredSpellSeconds;
    if (includeAbilities) {
        const isBadguy = caster.GetTeamNumber() === DotaTeam.BADGUYS;
        const abCount = caster.GetAbilityCount();
        for (let i = 0; i < abCount; i++) {
            const ab = caster.GetAbilityByIndex(i);
            if (ab !== undefined && !ab.IsNull()) {
                if (isBadguy) {
                    const abName = ab.GetAbilityName();
                    if (abName === "undying_ceaseless_dirge") {
                        ab.StartCooldown(99999);
                        caster.RemoveModifierByName("modifier_undying_ceaseless_dirge");
                        continue;
                    }
                    if (abName === "bounty_hunter_cutpurse") continue;
                }
                // Count time actually reclaimed on visible learned spells, never passive timers.
                if (remaining > 0 && ab.GetLevel() > 0 && !ab.IsHidden() && !ab.IsPassive() && !ab.IsToggle()) {
                    remaining -= math.max(0, ab.GetCooldownTimeRemaining());
                }
                ab.EndCooldown();
            }
        }
    }
    if (caster.HasInventory()) {
        const srcName = sourceItem !== undefined && !sourceItem.IsNull() ? sourceItem.GetAbilityName() : "";
        const shareCd =
            sourceItem !== undefined && !sourceItem.IsNull()
                ? math.max(
                      sourceItem.GetCooldownTimeRemaining(),
                      sourceItem.GetCooldown(math.max(0, sourceItem.GetLevel() - 1)),
                  )
                : 0;
        for (const s of ACTIVE_ITEM_SLOTS) {
            const it = caster.GetItemInSlot(s);
            if (it === undefined || it.IsNull() || it === sourceItem) continue;
            const nm = it.GetAbilityName();
            if (
                srcName !== "" &&
                (nm === srcName || (srcName === "item_ot_tw_refresher" && nm === "item_refresher"))
            ) {
                if (shareCd > 0) {
                    it.StartCooldown(math.max(it.GetCooldownTimeRemaining(), shareCd));
                }
            } else if (remaining <= 0 && canRefreshItem(nm)) {
                it.EndCooldown();
                if (nm === "item_ot_tw_sphere") {
                    const maxCharges = math.max(0, math.floor(ivAllowZero(it, "max_charges")));
                    const lv = math.max(0, it.GetLevel() - 1);
                    if (typeof it.RefreshCharges === "function") {
                        it.RefreshCharges();
                    }
                    if (
                        typeof it.GetMaxAbilityCharges === "function" &&
                        typeof it.SetCurrentAbilityCharges === "function" &&
                        it.GetMaxAbilityCharges(lv) > 0
                    ) {
                        it.SetCurrentAbilityCharges(maxCharges);
                    } else if (typeof it.SetCurrentCharges === "function") {
                        it.SetCurrentCharges(maxCharges);
                    }
                }
            }
        }
    }
    // Copies of Refresher always share their cooldown, even on a spell-only reset.
    if (remaining > 0) return;
    const mods = caster.FindAllModifiers();
    for (let i = 0; i < mods.length; i++) {
        const m = mods[i] as RefreshableItemModifier | undefined;
        if (m !== undefined && !m.IsNull() && typeof m.resetRefreshablePassiveIcd === "function") {
            m.resetRefreshablePassiveIcd();
        }
    }
}

export function isUnitInPrepFreePractice(_u: CDOTA_BaseNPC | undefined): boolean {
    return false;
}

function resolveCasterManaCostMult(caster: CDOTA_BaseNPC | undefined): number {
    if (caster === undefined || caster.IsNull()) return 1.0;
    if (caster.HasModifier("modifier_ot_oh_spirit_bear") || caster.HasModifier("modifier_ot_mutator_stand_state")) {
        return 0;
    }
    let mult = 1.0;
    const squad = caster.FindModifierByName("modifier_ot_squad_stats") as
        | (CDOTA_Buff & { GetModifierPercentageManacostStacking?: () => number })
        | undefined;
    if (squad !== undefined && !squad.IsNull() && typeof squad.GetModifierPercentageManacostStacking === "function") {
        const pct = squad.GetModifierPercentageManacostStacking();
        if (pct !== 0) mult *= math.max(0, 1.0 - pct * 0.01);
    }
    const kns = caster.FindModifierByName("modifier_ot_tw_kns_passive") as
        | (CDOTA_Buff & { GetModifierPercentageManacostStacking?: () => number })
        | undefined;
    if (kns !== undefined && !kns.IsNull() && typeof kns.GetModifierPercentageManacostStacking === "function") {
        let pct = kns.GetModifierPercentageManacostStacking();
        if (pct === 0) {
            const allKns = caster.FindAllModifiersByName("modifier_ot_tw_kns_passive") as (CDOTA_Buff & {
                GetModifierPercentageManacostStacking?: () => number;
            })[];
            for (let i = 0; i < allKns.length; i++) {
                const m = allKns[i];
                if (m !== undefined && !m.IsNull() && typeof m.GetModifierPercentageManacostStacking === "function") {
                    const p = m.GetModifierPercentageManacostStacking();
                    if (p !== 0) {
                        pct = p;
                        break;
                    }
                }
            }
        }
        if (pct !== 0) mult *= math.max(0, 1.0 - pct * 0.01);
    }
    return mult;
}

/** Free practice waives payment. Item triggers still see the learned rank's
 * listed cost. In live combat, preserve exact fractional rank costs scaled by
 * active mana-cost modifiers instead of engine integer truncation. */
export function itemProcManaCost(spell: CDOTABaseAbility): number {
    if (!IS_SRV || spell === undefined || spell.IsNull()) return 0;
    const level = spell.GetLevel();
    if (level <= 0) return 0;
    const rank = level - 1;
    const rawCost = math.max(0, readAbilityManaCost(spell, rank));
    const caster = spell.GetCaster();
    const mult = resolveCasterManaCostMult(caster);
    if (mult <= 0) return 0;
    const expected = rawCost * mult;
    const effInt = math.max(0, spell.GetEffectiveManaCost(rank));
    if (effInt === math.floor(expected) || effInt === math.ceil(expected)) {
        return expected;
    }
    return effInt;
}

export function getItemEventHub(): LazyItemEventHub | undefined {
    if (!IS_SRV) return undefined;
    if (!C.hubChecked) {
        C.hubChecked = true;
        C.hub = srvRequire<{ UnitEventHub?: LazyItemEventHub }>("units.combat_event_hub").UnitEventHub;
    }
    return C.hub;
}

function spatialQueries(): LazyIausSpatialPartial | undefined {
    if (!C.iausChecked) {
        C.iausChecked = true;
        C.iaus = srvRequire<LazyIausSpatialPartial>("units.ai.iaus_core");
    }
    return C.iaus;
}

/** Keep the two original engine queries when the grid is cold or a retained
 * hot-reload module lacks support for combined spatial queries. */
export function queryEnemyPulseFromGrid(
    team: DotaTeam, center: Vector, damageRadius: number, chaseRadius: number, pulse: EnemyPulse,
): boolean {
    if (!IS_SRV) return false;
    const query = spatialQueries()?.queryEnemyPulseFromSpatialCache;
    return query !== undefined && query(team, center.x, center.y, damageRadius, chaseRadius, pulse);
}

export function queryEnemiesSpatialOrFind(
    team: DotaTeam,
    origin: Vector,
    radius: number,
    outScratch: CDOTA_BaseNPC[],
    findFlags: UnitTargetFlags = UnitTargetFlags.NONE,
    findOrder: FindOrder = FindOrder.ANY,
): readonly CDOTA_BaseNPC[] {
    outScratch.length = 0;
    if (!IS_SRV || radius <= 0) {
        return outScratch;
    }
    // Grid traversal is in cell order and has no observer vision information.
    // Leave ordered searches and all other flag combinations to the engine.
    if (findOrder === FindOrder.ANY &&
        (findFlags === UnitTargetFlags.NONE || findFlags === UnitTargetFlags.MAGIC_IMMUNE_ENEMIES)) {
        const qFn = spatialQueries()?.queryEnemiesInRadiusFromSpatialCache;
        if (typeof qFn === "function" &&
            qFn(team, origin.x, origin.y, radius, outScratch, false, findFlags === UnitTargetFlags.NONE)) {
            return outScratch;
        }
    }
    return FindUnitsInRadius(
        team,
        origin,
        undefined,
        radius,
        UnitTargetTeam.ENEMY,
        UnitTargetType.HERO + UnitTargetType.BASIC,
        findFlags,
        findOrder,
        false,
    );
}

/** Prefer committed catalog numbers to a narrowed engine read. Native
 * dynamic specials outside our item catalog still come from the engine. */
export function ivAllowZero(
    ab: CDOTABaseAbility | undefined,
    key: string,
    fallback = 0,
    permanentOnly = false,
): number {
    if (!ab || ab.IsNull()) return fallback;
    const name = ab.GetAbilityName();
    const base = ITEM_BASE_VALUES[name]?.[key];
    if (base === undefined) return ab.GetSpecialValueFor(key) ?? fallback;
    const spec = lookupItemPotencyKeySpec(name, key, IS_SRV);
    if (!spec || base === 0) return base;
    const carrier = ab.GetCaster();
    if (!carrier || carrier.IsNull() || isWeakIllusion(carrier)) return base;
    const [direct, fromStats] = resolveStrongIllusionPotencyFracs(carrier, carrier, spec.w !== 0, permanentOnly);
    return evalItemPotencyValue(base, direct, fromStats, spec);
}

export function ivBaseNoOverride(ab: CDOTABaseAbility | undefined, key: string, fallback: number): number {
    if (ab === undefined || ab.IsNull()) {
        return fallback;
    }
    const base = ITEM_BASE_VALUES[ab.GetAbilityName()]?.[key];
    if (base !== undefined) return base;
    if (typeof ab.GetLevelSpecialValueNoOverride === "function") {
        const lv = typeof ab.GetLevel === "function" ? math.max(0, ab.GetLevel() - 1) : 0;
        const v = ab.GetLevelSpecialValueNoOverride(key, lv);
        if (typeof v === "number") {
            return v;
        }
    }
    const v = ab.GetSpecialValueFor(key);
    return typeof v === "number" ? v : fallback;
}

/** Exact floating-point `%` roll with the full probability. */
export function rollPct(chancePct: number): boolean {
    if (chancePct <= 0) return false;
    if (chancePct >= 100) return true;
    return RandomFloat(0.0, 100.0) < chancePct;
}

/** Randomized-rounding fractional `%` roll into C++ `RollPseudoRandomPercentage` (exact expected probability + PRD streak protection). */
export function rollPrdPct(chancePct: number, prdId: PseudoRandom, unit: CDOTA_BaseNPC): boolean {
    if (chancePct <= 0) return false;
    if (chancePct >= 100) return true;
    const lo = math.floor(chancePct);
    const frac = chancePct - lo;
    const effInt = frac > 0 && RandomFloat(0.0, 1.0) < frac ? lo + 1 : lo;
    if (effInt <= 0) return false;
    if (effInt >= 100) return true;
    return RollPseudoRandomPercentage(effInt, prdId, unit);
}

/** Generated from the same merged specials as the engine KV and tooltip catalog. */
export function resolveItemKvValue(itemName: string, key: string, fallback = 0): number {
    return ITEM_BASE_VALUES[itemName]?.[key] ?? fallback;
}

/** Evaluate a value without a live ability. Also supports client-only fields
 * for native supplements which apply only the difference from an engine hit.
 * Regular item damage must pass the unscaled amount into the damage hub.
 */
export function scaledItemValue(
    carrier: CDOTA_BaseNPC | undefined,
    itemName: string,
    key: string,
    fallback = 0,
    permanentOnly = false,
): number {
    const base = resolveItemKvValue(itemName, key, fallback);
    const spec = lookupItemPotencyKeySpec(itemName, key, false);
    if (!spec || base === 0 || !carrier || carrier.IsNull() || isWeakIllusion(carrier)) return base;
    const [nonAttr, attr] = resolveStrongIllusionPotencyFracs(carrier, carrier, spec.w !== 0, permanentOnly);
    return evalItemPotencyValue(base, nonAttr, attr, spec);
}

export function itemDamageShare(itemName: string, key: string): number {
    return lookupItemPotencyKeySpec(itemName, key, false)?.w ?? ITEM_ATTR_POTENCY_SHARE[itemName] ?? 1;
}

export function resolveItemStemTex(_abilityName: string, stem: string): string {
    return "item_" + stem;
}

export function unsubscribeAndPromoteSibling(
    parent: CDOTA_BaseNPC | undefined,
    dyingMod: PromoteableItemModifier,
): PromoteableItemModifier | undefined {
    if (!IS_SRV) return undefined;
    getItemEventHub()?.unsubscribeMod(parent, dyingMod);
    if (parent === undefined || parent.IsNull()) return undefined;
    const siblings = parent.FindAllModifiersByName(dyingMod.GetName());
    for (let i = 0; i < siblings.length; i++) {
        const sib = siblings[i] as PromoteableItemModifier | undefined;
        if (sib !== undefined && sib !== dyingMod && !sib.IsNull()) {
            if (typeof sib.rebindHubSubscriptions === "function") {
                sib.rebindHubSubscriptions(true);
            } else if (typeof sib.syncPrimaryState === "function") {
                sib.syncPrimaryState(true);
            }
            return sib;
        }
    }
    return undefined;
}

export function isHeroOrSpiritBear(u: CDOTA_BaseNPC | undefined): u is CDOTA_BaseNPC_Hero {
    return (
        u !== undefined &&
        !u.IsNull() &&
        ((typeof u.IsHero === "function" ? u.IsHero() : typeof u.IsRealHero === "function" && u.IsRealHero()) ||
            typeof (u as CDOTA_BaseNPC_Hero).GetStrength === "function" ||
            u.GetUnitName().indexOf("npc_dota_lone_druid_bear") === 0)
    );
}

export function safeGetUnitAttr(u: CDOTA_BaseNPC | undefined, kind: "str" | "agi" | "int"): number {
    if (u === undefined || u.IsNull()) return 0;
    const h = u as CDOTA_BaseNPC_Hero;
    if (kind === "str") return typeof h.GetStrength === "function" ? math.max(0, h.GetStrength()) : 0;
    if (kind === "agi") return typeof h.GetAgility === "function" ? math.max(0, h.GetAgility()) : 0;
    return typeof h.GetIntellect === "function" ? math.max(0, h.GetIntellect(false)) : 0;
}

export function safeGetUnitBaseAttr(u: CDOTA_BaseNPC | undefined, kind: "str" | "agi" | "int"): number {
    if (u === undefined || u.IsNull()) return 0;
    const h = u as CDOTA_BaseNPC_Hero;
    if (kind === "str") return typeof h.GetBaseStrength === "function" ? math.max(0, h.GetBaseStrength()) : 0;
    if (kind === "agi") return typeof h.GetBaseAgility === "function" ? math.max(0, h.GetBaseAgility()) : 0;
    return typeof h.GetBaseIntellect === "function" ? math.max(0, h.GetBaseIntellect()) : 0;
}

export function safeGetUnitAllAttrSum(u: CDOTA_BaseNPC | undefined): number {
    return safeGetUnitAttr(u, "str") + safeGetUnitAttr(u, "agi") + safeGetUnitAttr(u, "int");
}

export function resolveCarrierAllAttrDamageBasis(u: CDOTA_BaseNPC | undefined): number {
    if (u === undefined || u.IsNull()) return 0;
    const atkFallback = math.max(BASIS.allMinimum, (u.GetBaseDamageMin() + u.GetBaseDamageMax()) * BASIS.allPerAttackSum);
    if (!isHeroOrSpiritBear(u)) {
        return atkFallback;
    }
    let sum = safeGetUnitAllAttrSum(u);
    if (!u.IsHero()) {
        const owner = getUnitSummonOwner(u);
        if (owner !== undefined && owner !== u && isHeroOrSpiritBear(owner)) {
            sum = math.max(sum, safeGetUnitAllAttrSum(owner));
        }
        sum = math.max(sum, atkFallback);
    }
    return sum;
}

export function isHeroOrLeaderThreat(u: CDOTA_BaseNPC | undefined): boolean {
    if (u === undefined || u.IsNull() || u.IsIllusion()) {
        return false;
    }
    if (isHeroOrSpiritBear(u) || u.IsConsideredHero()) {
        return true;
    }
    return hasEntFlag(u, TwUnitFlag.HERO_THREAT_MASK);
}

export function isKillCreditedToCarrier(
    carrier: CDOTA_BaseNPC | undefined,
    deadUnit: CDOTA_BaseNPC | undefined,
    killer: CDOTA_BaseNPC | undefined,
): boolean {
    if (
        carrier === undefined ||
        carrier.IsNull() ||
        carrier.IsIllusion() ||
        deadUnit === undefined ||
        deadUnit.IsNull() ||
        deadUnit === carrier ||
        deadUnit.IsIllusion() ||
        deadUnit.IsBuilding() ||
        deadUnit.IsOther() ||
        deadUnit.GetTeamNumber() === carrier.GetTeamNumber() ||
        hasEntFlag(deadUnit, TwUnitFlag.OMG_PROXY) ||
        hasEntFlag2(deadUnit, TwUnitFlag2.STRONG_ILLUSION)
    ) {
        return false;
    }
    if (killer === undefined || killer.IsNull()) {
        return false;
    }
    return killer === carrier || killer.GetOwnerEntity() === carrier;
}

export function isCarrierActiveForHubProc(carrier: CDOTA_BaseNPC | undefined, _target?: CDOTA_BaseNPC): boolean {
    if (!IS_SRV || carrier === undefined || carrier.IsNull()) {
        return false;
    }
    const hub = getItemEventHub();
    return hub === undefined || hub.isUnitInActiveCombat(carrier);
}

export function isEligibleCombatRecipient(
    u: CDOTA_BaseNPC | undefined,
    caster?: CDOTA_BaseNPC,
): u is CDOTA_BaseNPC {
    if (u === undefined || u.IsNull() || !u.IsAlive()) {
        return false;
    }
    if (u === caster) {
        return true;
    }
    return !hasEntFlag(u, TwUnitFlag.STANDBY_OR_OUT_MASK);
}

/** A completed cast may omit its target. Only recover it from the cursor
 * when the cast required a unit or the order explicitly selected one.
 * A point cast or a synthetic cast must never inherit an earlier target. */
export function resolveItemCastTarget(event: ModifierAbilityEvent, allowItems = false): CDOTA_BaseNPC | undefined {
    const ab = event.ability;
    if (!IS_SRV || !ab || ab.IsNull() || (!allowItems && ab.IsItem())) return undefined;
    const behavior = getSafeBehaviorBits(ab);
    if ((behavior & (AbilityBehavior.UNIT_TARGET | AbilityBehavior.OPTIONAL_UNIT_TARGET)) === 0 ||
        (behavior & (AbilityBehavior.PASSIVE | AbilityBehavior.TOGGLE)) !== 0) return undefined;
    const order = event.order_type;
    if (order === UnitOrder.CAST_POSITION || order === UnitOrder.CAST_NO_TARGET ||
        order === UnitOrder.CAST_TARGET_TREE) return undefined;
    let target = event.target;
    if (!target) {
        if ((event as ModifierAbilityEvent & { otSynthetic?: boolean }).otSynthetic) return undefined;
        const unitOnly = (behavior & AbilityBehavior.UNIT_TARGET) !== 0 &&
            (behavior & (AbilityBehavior.POINT | AbilityBehavior.OPTIONAL_POINT |
                         AbilityBehavior.NO_TARGET | AbilityBehavior.OPTIONAL_NO_TARGET)) === 0;
        if (!unitOnly && order !== UnitOrder.CAST_TARGET) return undefined;
        target = ab.GetCursorTarget() ?? event.unit.GetCursorCastTarget();
    }
    if (!target || target.IsNull() || !target.IsBaseNPC() || target.IsBuilding() || target.IsOther() ||
        !isEligibleCombatRecipient(target, event.unit)) return undefined;
    return target;
}

export function resolveCarrierPrimaryStat(caster: CDOTA_BaseNPC | undefined): number {
    if (caster === undefined || caster.IsNull()) {
        return 0;
    }
    const readOwnPrimary = (u: CDOTA_BaseNPC): number => {
        const h = u as CDOTA_BaseNPC_Hero;
        const pa = typeof h.GetPrimaryAttribute === "function" ? h.GetPrimaryAttribute() : undefined;
        if (pa === Attributes.STRENGTH) return safeGetUnitAttr(u, "str");
        if (pa === Attributes.AGILITY) return safeGetUnitAttr(u, "agi");
        if (pa === Attributes.INTELLECT) return safeGetUnitAttr(u, "int");
        const pVal = typeof h.GetPrimaryStatValue === "function" ? math.max(0, h.GetPrimaryStatValue()) : 0;
        return math.max(pVal, safeGetUnitAllAttrSum(u) * BASIS.universalShare);
    };
    const atkFallback = math.min(BASIS.primaryMaximum, math.max(BASIS.primaryMinimum,
        (caster.GetBaseDamageMin() + caster.GetBaseDamageMax()) * BASIS.primaryPerAttackSum));
    if (!isHeroOrSpiritBear(caster)) {
        return math.max(0, atkFallback);
    }
    let primStat = readOwnPrimary(caster);
    if (!caster.IsHero()) {
        const owner = getUnitSummonOwner(caster);
        if (owner !== undefined && owner !== caster && isHeroOrSpiritBear(owner)) {
            primStat = math.max(primStat, readOwnPrimary(owner));
        }
        primStat = math.max(primStat, atkFallback);
    }
    return math.max(0, primStat);
}

function getDerivedStats(): { primaryDamage: number; universalDamage: number; hpPerStr: number } | undefined {
    if (!IS_SRV) return undefined;
    if (!C.derivedChecked) {
        C.derivedChecked = true;
        C.derivedStats = srvRequire<{
            BALANCE?: { combat?: { derivedStats?: { primaryDamage: number; universalDamage: number; hpPerStr: number } } };
        }>("data.balance_generated").BALANCE?.combat?.derivedStats;
    }
    return C.derivedStats;
}

export function getDerivedHpPerStr(): number {
    if (!IS_SRV) error("getDerivedHpPerStr() is server-only");
    const derived = getDerivedStats();
    if (derived === undefined || typeof derived.hpPerStr !== "number") {
        error("Missing BALANCE.combat.derivedStats.hpPerStr");
    }
    return derived.hpPerStr;
}

export function resolveMainWhiteAttackDamage(u: CDOTA_BaseNPC | undefined): number {
    if (u === undefined || u.IsNull()) {
        return 0;
    }
    const minDmg = typeof u.GetBaseDamageMin === "function" ? u.GetBaseDamageMin() : 0;
    const maxDmg = typeof u.GetBaseDamageMax === "function" ? u.GetBaseDamageMax() : 0;
    const whiteDmg = (minDmg + maxDmg) * 0.5;
    // Engine GetBaseDamageMin/Max already include derived primary/universal attribute damage.
    if (whiteDmg > 0) {
        return whiteDmg;
    }
    if (isHeroOrSpiritBear(u)) {
        const derived = getDerivedStats();
        if (derived !== undefined) {
            const hero = u as CDOTA_BaseNPC_Hero;
            const pa = typeof hero.GetPrimaryAttribute === "function" ? hero.GetPrimaryAttribute() : undefined;
            if (pa === Attributes.STRENGTH) return math.max(0, safeGetUnitAttr(u, "str") * derived.primaryDamage);
            if (pa === Attributes.AGILITY) return math.max(0, safeGetUnitAttr(u, "agi") * derived.primaryDamage);
            if (pa === Attributes.INTELLECT) return math.max(0, safeGetUnitAttr(u, "int") * derived.primaryDamage);
            return math.max(0, safeGetUnitAllAttrSum(u) * derived.universalDamage);
        }
    }
    return 0;
}

export function isBossConstructTarget(target: CDOTA_BaseNPC | undefined): boolean {
    if (target === undefined || target.IsNull()) {
        return false;
    }
    return target.HasModifier("modifier_ot_edict_shatter_prop");
}

export function filterEnemyUnitTarget(
    caster: CDOTA_BaseNPC | undefined,
    target: CDOTA_BaseNPC,
    pierceBkb: boolean,
): UnitFilterResult {
    if (caster === undefined || caster.IsNull()) {
        return UnitFilterResult.FAIL_CUSTOM;
    }
    const targetFlags = pierceBkb ? UnitTargetFlags.MAGIC_IMMUNE_ENEMIES : UnitTargetFlags.NONE;
    return UnitFilter(
        target,
        UnitTargetTeam.ENEMY,
        UnitTargetType.HERO + UnitTargetType.BASIC,
        targetFlags,
        caster.GetTeamNumber(),
    );
}

export function filterDualTeamUnitTarget(
    caster: CDOTA_BaseNPC | undefined,
    target: CDOTA_BaseNPC,
): UnitFilterResult {
    if (caster === undefined || caster.IsNull()) {
        return UnitFilterResult.FAIL_CUSTOM;
    }
    return UnitFilter(
        target,
        UnitTargetTeam.BOTH,
        UnitTargetType.HERO + UnitTargetType.BASIC,
        UnitTargetFlags.NONE,
        caster.GetTeamNumber(),
    );
}

export function emitItemSound(snd: string, ent: CDOTA_BaseNPC | undefined): void {
    if (!IS_SRV || ent === undefined || ent.IsNull() || snd === "") {
        return;
    }
    const hub = getItemEventHub();
    if (hub !== undefined) {
        hub.emitCombatSound(snd, ent);
    } else {
        ent.EmitSound(snd);
    }
}

// Supplemental impacts share the combat budget. Keep casts and warnings independent.
export function allowImpactFx(index: number, cap = 3): boolean {
    return index < cap && getItemEventHub()?.canSpawnFX() !== false;
}

export function playOneShotFollowFx(
    vpcf: string,
    ent: CDOTA_BaseNPC | undefined,
    throttleSec = 0,
    vfxSlot: TwVfxSlot = TwVfxSlot.DEFAULT,
    hitlocCp?: number,
): void {
    if (!IS_SRV || ent === undefined || ent.IsNull()) {
        return;
    }
    if (throttleSec > 0) {
        const idx = uEntIdx(ent);
        const now = GameRules.GetGameTime();
        const key = idx * 8 + vfxSlot;
        if (idx >= 0 && now < (C.vfxLastAt[key] ?? -10)) {
            return;
        }
        if (!allowImpactFx(0)) return;
        if (idx >= 0) {
            C.vfxLastAt[key] = now + throttleSec;
        }
    }
    const pfx = ParticleManager.CreateParticle(vpcf, ParticleAttachment.ABSORIGIN_FOLLOW, ent);
    if (hitlocCp !== undefined) {
        setPfxControlEntHitloc(pfx, hitlocCp, ent);
    }
    ParticleManager.ReleaseParticleIndex(pfx);
}

export function destroyTimedParticle(pfx: ParticleID, ttlSec: number): void {
    if (!IS_SRV) return;
    const hub = getItemEventHub();
    if (hub !== undefined && typeof hub.scheduleTransientFXDestroy === "function") {
        hub.scheduleTransientFXDestroy(pfx, ttlSec);
        return;
    }
    GameRules.GetGameModeEntity().SetContextThink(
        DoUniqueString("ot_tw_fx_ttl"),
        () => {
            ParticleManager.DestroyParticle(pfx, false);
            ParticleManager.ReleaseParticleIndex(pfx);
            return undefined;
        },
        ttlSec,
    );
}

interface OtLuaPendingDmgBridge {
    __otLuaDmgFlagDepth?: number;
    __otLuaDmgFlags?: number;
    __otLuaDmgEchoPure?: boolean;
    __otLuaDmgPreScaled?: boolean;
    __otLuaDmgWOverride?: number;
    __otLuaDmgAttackerIdx?: number;
    __otLuaDmgVictimIdx?: number;
    __otLuaDmgItemIdx?: number;
    __otAwaitingItemFilter?: boolean;
    __otLuaDmgSynthKey?: string;
}

function notifyCommanderEquipPotencyDirty(soa: LazyServerSoAPartial, entIdx: number): void {
    if (((soa.flags[entIdx] ?? 0) & TwUnitFlag.IS_COMMANDER) !== 0) {
        const host = getLazyRuntimeHost();
        if (host !== undefined) {
            host.markNetDirty(8192);
        }
    }
}

export function getCarrierEquipPotencyFrac(entIdx: number): number {
    if (!IS_SRV || entIdx < 0 || entIdx > MAX_SOA_SLOT) return 0;
    const soa = getServerSoA();
    return soa !== undefined && soa.equipItemPotencyFrac !== undefined ? (soa.equipItemPotencyFrac[entIdx] ?? 0) : 0;
}

export function adjustCarrierEquipPotencyFrac(entIdx: number, deltaFrac: number, skipRefresh = false): void {
    if (!IS_SRV || entIdx < 0 || entIdx > MAX_SOA_SLOT || deltaFrac === 0) return;
    const soa = getServerSoA();
    if (soa === undefined || soa.equipItemPotencyFrac === undefined) return;
    const prevFrac = soa.equipItemPotencyFrac[entIdx] ?? 0;
    let nextFrac = prevFrac + deltaFrac;
    if (nextFrac < 0) {
        nextFrac = 0;
    }
    soa.equipItemPotencyFrac[entIdx] = nextFrac;
    if (prevFrac !== nextFrac) {
        notifyCommanderEquipPotencyDirty(soa, entIdx);
        if (!skipRefresh) {
            const ent = EntIndexToHScript(entIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
            if (ent !== undefined && !ent.IsNull()) {
                refreshCarrierCustomItemSpecials(ent, -1, true);
            }
        }
    }
}

export function computeCarrierTotalItemPotencyPct(unit: CDOTA_BaseNPC | undefined): number {
    if (!IS_SRV || unit === undefined || unit.IsNull() || isWeakIllusion(unit)) {
        return 0;
    }
    const idx = uEntIdx(unit);
    if (idx < 0) {
        return 0;
    }
    const [direct, fromStats] = resolveStrongIllusionPotencyFracs(unit, unit);
    return (direct + fromStats) * 100;
}

/** Reuse Manta's existing lifetime list so copies need no independent polling. */
export function registerMantaRegistry(registry: Record<number, MantaIllusionRecord | undefined>): void {
    if (IS_SRV) C.mantaRegistry = registry;
}

export function refreshPotencyFollowers(unit: CDOTA_BaseNPC): void {
    if (!IS_SRV || unit.IsNull()) return;
    const idx = uEntIdx(unit);
    const rec = idx >= 0 ? C.mantaRegistry?.[idx] : undefined;
    if (!rec || rec.caster !== unit) return;
    const team = unit.GetTeamNumber();
    const list = rec.illusions;
    for (let i = list.length - 1; i >= 0; i--) {
        const copy = list[i];
        if (!copy || copy.IsNull() || !copy.IsAlive()) {
            list.splice(i, 1);
            continue;
        }
        if (copy.IsIllusion() && hasEntFlag2(copy, TwUnitFlag2.STRONG_ILLUSION) && copy.GetTeamNumber() === team) {
            const mod = copy.FindModifierByName("modifier_ot_tw_manta_strong_illusion");
            if (mod && !mod.IsNull() && mod.GetCaster() === unit) {
                refreshCarrierCustomItemSpecials(copy);
            }
        }
    }
    if (list.length === 0 && C.mantaRegistry) {
        C.mantaRegistry[idx] = undefined;
    }
}

/** Equal totals can have different weights. Remember the two actual inputs, and
 * never drop a second commit in the same frame. Explicit inventory refreshes
 * still need to bind newly equipped items even when their potency is identical. */
export function refreshCarrierCustomItemSpecials(
    unit: CDOTA_BaseNPC | undefined,
    _totalPotencyPct = -1,
    force = false,
): void {
    if (
        !IS_SRV ||
        !CUSTOM_ITEM_POTENCY_CFG_GEN.enabled ||
        unit === undefined ||
        unit.IsNull() ||
        !unit.HasInventory() ||
        isWeakIllusion(unit)
    ) {
        return;
    }
    const idx = uEntIdx(unit);
    if (idx < 0) {
        return;
    }
    if (C.inPotencyRefresh) {
        if (force) {
            C.pendingForceRefreshEntIdx = idx;
        }
        return;
    }
    const soa = getServerSoA();
    if (!soa) return;
    const [direct, attr] = resolveStrongIllusionPotencyFracs(unit, unit, true, true);
    if (!force && soa.lastItemDirectFrac[idx] === direct && soa.lastItemAttrFrac[idx] === attr) return;
    soa.lastItemDirectFrac[idx] = direct;
    soa.lastItemAttrFrac[idx] = attr;
    C.inPotencyRefresh = true;
    C.permanentPotencyDepth = (C.permanentPotencyDepth ?? 0) + 1;
    let hasPakPotencyItem = false;
    for (const s of ACTIVE_ITEM_SLOTS) {
        const it = unit.GetItemInSlot(s);
        if (it === undefined || it.IsNull()) {
            continue;
        }
        // Refresh owned values even during mute. The use path enforces mute.
        const nm = it.GetAbilityName();
        if (!force && !hasAnyItemPotencySpecs(nm)) {
            continue;
        }
        if (typeof it.RefreshIntrinsicModifier === "function") {
            it.RefreshIntrinsicModifier();
        }
        if (string.sub(nm, 1, 8) !== "item_ot_") {
            hasPakPotencyItem = true;
        }
    }
    if (force || hasPakPotencyItem) {
        syncUnitPakItemHooks(unit);
    }
    refreshConsumedBlessings(unit);
    soa.relicBindings?.[idx]?.refresh(direct, attr);
    OverhaulHooks.onPermanentSourceChanged?.(unit);
    C.permanentPotencyDepth = math.max(0, (C.permanentPotencyDepth ?? 1) - 1);
    C.inPotencyRefresh = false;
    const pendIdx = C.pendingForceRefreshEntIdx;
    if (pendIdx >= 0) {
        C.pendingForceRefreshEntIdx = -1;
        const pendEnt = pendIdx === idx ? unit : (EntIndexToHScript(pendIdx as EntityIndex) as CDOTA_BaseNPC | undefined);
        if (pendEnt !== undefined && !pendEnt.IsNull()) {
            C.inPotencyRefresh = true;
            C.permanentPotencyDepth = (C.permanentPotencyDepth ?? 0) + 1;
            const [nextDirect, nextAttr] = resolveStrongIllusionPotencyFracs(pendEnt, pendEnt, true, true);
            soa.lastItemDirectFrac[pendIdx] = nextDirect;
            soa.lastItemAttrFrac[pendIdx] = nextAttr;
            for (const s of ACTIVE_ITEM_SLOTS) {
                const it = pendEnt.GetItemInSlot(s);
                if (it === undefined || it.IsNull()) continue;
                if (hasAnyItemPotencySpecs(it.GetAbilityName()) && typeof it.RefreshIntrinsicModifier === "function") {
                    it.RefreshIntrinsicModifier();
                }
            }
            syncUnitPakItemHooks(pendEnt);
            refreshConsumedBlessings(pendEnt);
            soa.relicBindings?.[pendIdx]?.refresh(nextDirect, nextAttr);
            OverhaulHooks.onPermanentSourceChanged?.(pendEnt);
            C.permanentPotencyDepth = math.max(0, (C.permanentPotencyDepth ?? 1) - 1);
            C.inPotencyRefresh = false;
            C.pendingForceRefreshEntIdx = -1;
        }
    }
}

function refreshConsumedBlessings(unit: CDOTA_BaseNPC): void {
    C.permanentPotencyDepth = (C.permanentPotencyDepth ?? 0) + 1;
    for (const spec of KILL_STACK_ITEM_SPECS) {
        unit.FindModifierByName(spec.modName)?.ForceRefresh();
    }
    // Commander and Mirage commit after their final native stat recalculation.
    if (!hasEntFlag(unit, TwUnitFlag.IS_COMMANDER) && !hasEntFlag2(unit, TwUnitFlag2.MIRAGE_CLONE)) {
        unit.FindModifierByName("modifier_ot_tw_cheese_shield_blessing")?.ForceRefresh();
    }
    unit.FindModifierByName("modifier_ot_tw_seed_of_growth_blessing")?.ForceRefresh();
    unit.FindModifierByName("modifier_ot_tw_devils_bargain_blessing")?.ForceRefresh();
    unit.FindModifierByName("modifier_ot_moon_shard_blessing")?.ForceRefresh();
    C.permanentPotencyDepth = math.max(0, (C.permanentPotencyDepth ?? 1) - 1);
}

export function resolveStrongIllusionPotencyFracs(
    caster: CDOTA_BaseNPC | undefined,
    parent: CDOTA_BaseNPC | undefined,
    useAttributes = true,
    permanentOnly = false,
): LuaMultiReturn<[number, number]> {
    const usePermanentOnly = permanentOnly || (C.permanentPotencyDepth ?? 0) > 0;
    if (IS_SRV) {
        const refUnit = caster !== undefined && !caster.IsNull() ? caster : parent;
        if (refUnit === undefined || refUnit.IsNull()) {
            return $multi(0, 0);
        }
        const owner = resolveItemPotencyOwner(refUnit) ?? refUnit;
        const oIdx = uEntIdx(owner);
        if (oIdx < 0) {
            return $multi(0, 0);
        }
        const soa = getServerSoA();
        const rIdx = uEntIdx(parent ?? refUnit);
        const pForged =
            soa !== undefined && soa.forgedItemPotencyFrac !== undefined
                ? math.max(0, soa.forgedItemPotencyFrac[oIdx] ?? 0)
                : 0;
        const pEqO =
            soa !== undefined && soa.equipItemPotencyFrac !== undefined
                ? math.max(0, soa.equipItemPotencyFrac[oIdx] ?? 0)
                : 0;
        const pEqR =
            rIdx >= 0 && soa !== undefined && soa.equipItemPotencyFrac !== undefined
                ? math.max(0, soa.equipItemPotencyFrac[rIdx] ?? 0)
                : 0;
        const pNonAttr = pForged + math.max(pEqO, pEqR);
        const isGoodOrMirage =
            owner.GetTeamNumber() === DotaTeam.GOODGUYS || hasEntFlag2(owner, TwUnitFlag2.MIRAGE_CLONE);
        if (!isGoodOrMirage || !useAttributes) {
            return $multi(pNonAttr, 0);
        }
        const pAttr = usePermanentOnly
            ? (soa?.attrItemPotencyFrac[oIdx] ?? 0)
            : getEffectiveAttrItemPotencyFrac(owner);
        return $multi(pNonAttr, pAttr);
    }

    let refCli = caster !== undefined && !caster.IsNull() ? caster : parent;
    if (refCli === undefined || refCli.IsNull()) {
        return $multi(0, 0);
    }
    if (refCli.GetTeamNumber() === DotaTeam.BADGUYS) {
        const source = clientCarrierModifier(refCli, "manta")?.GetCaster();
        if (source && !source.IsNull()) refCli = source;
        const hasDagon = clientCarrierModifier(refCli, "dagon") ||
            (parent && parent !== refCli && !parent.IsNull() && clientCarrierModifier(parent, "dagon"));
        const pEqMir = hasDagon ? CUSTOM_ITEM_POTENCY_CFG_GEN.dagonPotencyFrac : 0;
        let pAttrMir = 0;
        if (useAttributes) {
            const scalingMod = findClientTempAttrScalingMod(refCli);
            if (scalingMod !== undefined) {
                pAttrMir = math.max(
                    0,
                    usePermanentOnly
                        ? scalingMod.getClientPermAttrPotencyFrac()
                        : scalingMod.getClientEffAttrPotencyFrac(),
                );
            } else {
                const mirror = clientCarrierModifier(refCli, "mirage");
                pAttrMir = mirror?.attrItemPotencyFrac ?? 0;
            }
        }
        return $multi(pEqMir, pAttrMir);
    }
    const frame = GetFrameCount();
    if (frame !== C.clientMantaBfFrame) {
        C.clientMantaBfFrame = frame;
        const bf = CustomNetTables.GetTableValue("ot_body_forge", "commander");
        C.clientMantaForge = math.max(0, bf?.forged_item_potency_frac ?? 0);
        C.clientMantaEquip = math.max(0, bf?.equip_item_potency_frac ?? 0);
        C.clientMantaPAttr = math.max(0, bf?.attr_item_potency_frac ?? 0);
    }
    let pAttrCli = 0;
    if (useAttributes) {
        const mantaOwner = clientCarrierModifier(refCli, "manta")?.GetCaster();
        const scalingMod =
            findClientTempAttrScalingMod(refCli) ??
            (mantaOwner !== undefined && !mantaOwner.IsNull() ? findClientTempAttrScalingMod(mantaOwner) : undefined) ??
            (parent !== undefined && parent !== refCli ? findClientTempAttrScalingMod(parent) : undefined);
        if (scalingMod !== undefined) {
            pAttrCli = math.max(
                0,
                usePermanentOnly
                    ? scalingMod.getClientPermAttrPotencyFrac()
                    : scalingMod.getClientEffAttrPotencyFrac(),
            );
        } else {
            pAttrCli = C.clientMantaPAttr;
        }
    }
    const selfEquip = parent && !parent.IsNull() && clientCarrierModifier(parent, "dagon")
        ? CUSTOM_ITEM_POTENCY_CFG_GEN.dagonPotencyFrac : 0;
    return $multi(C.clientMantaForge + math.max(C.clientMantaEquip, selfEquip), pAttrCli);
}

export function getStrongIllusionOverrideFuncs(): ModifierFunction[] {
    return (C.mantaStrongIlluFuncs ??= [
        ModifierFunction.OVERRIDE_ABILITY_SPECIAL,
        ModifierFunction.OVERRIDE_ABILITY_SPECIAL_VALUE,
    ]);
}

export function hasStrongIllusionItemSpecialOverride(
    caster: CDOTA_BaseNPC | undefined,
    parent: CDOTA_BaseNPC | undefined,
    event: ModifierOverrideAbilitySpecialEvent | undefined,
): 0 | 1 {
    if (
        !event ||
        !event.ability ||
        event.ability.IsNull() ||
        !event.ability.IsItem() ||
        !event.ability_special_value
    ) {
        return 0;
    }
    const itemName = event.ability.GetAbilityName();
    const key = event.ability_special_value;
    const spec = lookupItemPotencyKeySpec(itemName, key, IS_SRV);
    if (spec === undefined) {
        return 0;
    }
    const [pNonAttr, pAttr] = resolveStrongIllusionPotencyFracs(caster, parent, spec.w !== 0);
    return pNonAttr + spec.w * pAttr > 0 ? 1 : 0;
}

export function evalStrongIllusionItemSpecialOverride(
    caster: CDOTA_BaseNPC | undefined,
    parent: CDOTA_BaseNPC | undefined,
    event: ModifierOverrideAbilitySpecialEvent | undefined,
): number {
    if (
        !event ||
        !event.ability ||
        event.ability.IsNull() ||
        !event.ability.IsItem() ||
        !event.ability_special_value ||
        event.ability_special_level === undefined
    ) {
        return 0;
    }
    const ab = event.ability;
    const key = event.ability_special_value;
    const name = ab.GetAbilityName();
    const base = ITEM_BASE_VALUES[name]?.[key] ?? ab.GetLevelSpecialValueNoOverride(key, event.ability_special_level);
    if (base === 0) {
        return 0;
    }
    const spec = lookupItemPotencyKeySpec(name, key, IS_SRV);
    if (spec !== undefined) {
        const [pNonAttr, pAttr] = resolveStrongIllusionPotencyFracs(caster, parent, spec.w !== 0);
        return evalItemPotencyValue(base, pNonAttr, pAttr, spec);
    }
    return base;
}

export function getCarrierPotencyMult(attacker: CDOTA_BaseNPC | undefined): number {
    if (!IS_SRV || attacker === undefined || attacker.IsNull()) {
        return 1.0;
    }
    const idx = uEntIdx(attacker);
    if (idx < 0) return 1.0;
    const soa = getServerSoA();
    const frac =
        soa !== undefined && soa.equipItemPotencyFrac !== undefined
            ? (soa.equipItemPotencyFrac[idx] ?? 0)
            : 0;
    return 1.0 + (frac > 0 ? frac : 0);
}

export function resolveItemPotencyOwner(attacker: CDOTA_BaseNPC | undefined): CDOTA_BaseNPC | undefined {
    if (!IS_SRV || attacker === undefined || attacker.IsNull()) {
        return undefined;
    }
    if (hasEntFlag(attacker, TwUnitFlag.IS_COMMANDER) || hasEntFlag2(attacker, TwUnitFlag2.MIRAGE_CLONE)) {
        return attacker;
    }
    const isStrongIllu =
        hasEntFlag2(attacker, TwUnitFlag2.STRONG_ILLUSION) ||
        (typeof attacker.HasModifier === "function" && attacker.HasModifier("modifier_ot_tw_manta_strong_illusion"));
    const isIllu = typeof attacker.IsIllusion === "function" && attacker.IsIllusion();
    if (attacker.GetTeamNumber() === DotaTeam.GOODGUYS) {
        const pid = typeof attacker.GetPlayerOwnerID === "function" ? attacker.GetPlayerOwnerID() : (-1 as PlayerID);
        if (isStrongIllu || (!isIllu && (hasEntFlag(attacker, TwUnitFlag.COMMANDER_OWNED) || pid === 0))) {
            const cmd = getLazyRuntimeHost()?.getCommander();
            if (cmd !== undefined && !cmd.IsNull()) {
                return cmd;
            }
            const sel = PlayerResource.GetSelectedHeroEntity(0 as PlayerID);
            if (sel !== undefined && !sel.IsNull()) {
                return sel;
            }
        }
        return attacker;
    }
    if (isStrongIllu) {
        const sm =
            typeof attacker.FindModifierByName === "function"
                ? attacker.FindModifierByName("modifier_ot_tw_manta_strong_illusion")
                : undefined;
        const mc = sm !== undefined && !sm.IsNull() ? sm.GetCaster() : undefined;
        if (mc !== undefined && !mc.IsNull() && !mc.IsIllusion()) {
            return mc;
        }
        const own = attacker.GetOwnerEntity() as CDOTA_BaseNPC | undefined;
        if (own !== undefined && !own.IsNull() && typeof own.FindModifierByName === "function" && !own.IsIllusion()) {
            return own;
        }
    }
    return attacker;
}

export function getCarrierFullItemPotencyMult(
    attacker: CDOTA_BaseNPC | undefined,
    itemName?: string,
    wOverride?: number,
    permanentOnly = false,
): number {
    if (!IS_SRV || !CUSTOM_ITEM_POTENCY_CFG_GEN.enabled || attacker === undefined || attacker.IsNull()) {
        return 1.0;
    }
    if (isWeakIllusion(attacker)) {
        return 1.0;
    }
    const owner = resolveItemPotencyOwner(attacker) ?? attacker;
    const isGood = owner.GetTeamNumber() === DotaTeam.GOODGUYS;
    const isMirage = hasEntFlag2(owner, TwUnitFlag2.MIRAGE_CLONE);
    if (!isGood && !isMirage) {
        return math.max(getCarrierPotencyMult(attacker), getCarrierPotencyMult(owner));
    }
    const aIdx = uEntIdx(attacker);
    const oIdx = uEntIdx(owner);
    const soa = getServerSoA();
    const pForged =
        oIdx >= 0 && soa !== undefined && soa.forgedItemPotencyFrac !== undefined
            ? math.max(0, soa.forgedItemPotencyFrac[oIdx] ?? 0)
            : 0;
    const pEquipA =
        aIdx >= 0 && soa !== undefined && soa.equipItemPotencyFrac !== undefined
            ? math.max(0, soa.equipItemPotencyFrac[aIdx] ?? 0)
            : 0;
    const pEquipO =
        oIdx >= 0 && soa !== undefined && soa.equipItemPotencyFrac !== undefined
            ? math.max(0, soa.equipItemPotencyFrac[oIdx] ?? 0)
            : 0;
    const pEquip = math.max(pEquipA, pEquipO);
    const usePermanentOnly = permanentOnly || (C.permanentPotencyDepth ?? 0) > 0;
    const pAttr =
        oIdx >= 0
            ? usePermanentOnly
                ? (soa?.attrItemPotencyFrac[oIdx] ?? 0)
                : getEffectiveAttrItemPotencyFrac(owner)
            : 0;
    const w =
        wOverride !== undefined
            ? wOverride
            : itemName !== undefined
              ? (ITEM_ATTR_POTENCY_SHARE[itemName] ?? 1.0)
              : 1.0;
    return 1.0 + pForged + pEquip + w * pAttr;
}

function resolveItemDamagePotencyMult(
    attacker: CDOTA_BaseNPC,
    ability: CDOTABaseAbility,
    wOverride: number | undefined,
    permanentOnly = false,
): number {
    if (!CUSTOM_ITEM_POTENCY_CFG_GEN.enabled) return 1.0;
    const aIdx = uEntIdx(attacker);
    const isMirage = aIdx > 0 && hasEntFlag2(attacker, TwUnitFlag2.MIRAGE_CLONE);
    const commanderSide = attacker.GetTeamNumber() === DotaTeam.GOODGUYS || isMirage;
    const soa = getServerSoA();
    const infName = ability.GetAbilityName();
    let potencyOwner: CDOTA_BaseNPC | undefined;
    if (!commanderSide) {
        if (!hasEntFlag2(attacker, TwUnitFlag2.STRONG_ILLUSION)) {
            const pEquip =
                aIdx >= 0 && soa?.equipItemPotencyFrac !== undefined
                    ? math.max(0, soa.equipItemPotencyFrac[aIdx] ?? 0)
                    : 0;
            return 1.0 + pEquip;
        }
        potencyOwner = resolveItemPotencyOwner(attacker);
    } else if (isMirage || hasEntFlag(attacker, TwUnitFlag.IS_COMMANDER)) {
        potencyOwner = attacker;
    } else if (
        hasEntFlag2(attacker, TwUnitFlag2.STRONG_ILLUSION) ||
        (hasEntFlag(attacker, TwUnitFlag.COMMANDER_OWNED) && !attacker.IsIllusion())
    ) {
        potencyOwner = getLazyRuntimeHost()?.getCommander();
        if (potencyOwner === undefined || potencyOwner.IsNull()) {
            potencyOwner = PlayerResource.GetSelectedHeroEntity(0 as PlayerID);
        }
    } else if (!attacker.IsIllusion()) {
        const infCaster =
            typeof ability.GetCaster === "function" ? (ability.GetCaster() as CDOTA_BaseNPC | undefined) : undefined;
        if (infCaster !== undefined && !infCaster.IsNull()) {
            if (hasEntFlag(infCaster, TwUnitFlag.IS_COMMANDER)) {
                potencyOwner = infCaster;
            } else if (hasEntFlag(infCaster, TwUnitFlag.COMMANDER_OWNED)) {
                potencyOwner = getLazyRuntimeHost()?.getCommander();
                if (potencyOwner === undefined || potencyOwner.IsNull()) {
                    potencyOwner = PlayerResource.GetSelectedHeroEntity(0 as PlayerID);
                }
            }
        }
    }
    if (potencyOwner === undefined || potencyOwner.IsNull()) {
        return 1.0;
    }
    const oIdx = uEntIdx(potencyOwner);
    const pForged =
        oIdx >= 0 && soa?.forgedItemPotencyFrac !== undefined ? (soa.forgedItemPotencyFrac[oIdx] ?? 0) : 0;
    const pEquipA =
        aIdx >= 0 && soa?.equipItemPotencyFrac !== undefined ? (soa.equipItemPotencyFrac[aIdx] ?? 0) : 0;
    const pEquipO =
        oIdx >= 0 && soa?.equipItemPotencyFrac !== undefined ? (soa.equipItemPotencyFrac[oIdx] ?? 0) : 0;
    const pEquip = math.max(pEquipA, pEquipO);
    const pAttr =
        oIdx >= 0
            ? permanentOnly
                ? (soa?.attrItemPotencyFrac[oIdx] ?? 0)
                : getEffectiveAttrItemPotencyFrac(potencyOwner)
            : 0;
    const wItem = wOverride !== undefined ? wOverride : (ITEM_ATTR_POTENCY_SHARE[infName] ?? 1.0);
    return 1.0 + pForged + pEquip + wItem * pAttr;
}

function applyItemDamageWithBridge(
    attacker: CDOTA_BaseNPC,
    victim: CDOTA_BaseNPC,
    ability: CDOTABaseAbility | undefined,
    damage: number,
    dmgType: DamageTypes,
    dmgFlags: DamageFlag,
    echoPure: boolean,
    wOverride: number | undefined,
    useSafeHub: boolean,
): number {
    const itemAb = ability !== undefined && typeof ability.IsItem === "function" && ability.IsItem() ? ability : undefined;
    const canPreScale =
        itemAb !== undefined &&
        !echoPure &&
        CUSTOM_ITEM_POTENCY_CFG_GEN.enabled &&
        (dmgFlags & DamageFlag.HPLOSS) === 0 &&
        attacker !== victim &&
        attacker.GetTeamNumber() !== victim.GetTeamNumber() &&
        !(itemAb.GetAbilityName() === "item_bfury" && dmgType === DamageTypes.PHYSICAL);
    const finalFlags = canPreScale ? dmgFlags | DamageFlag.NO_SPELL_AMPLIFICATION : dmgFlags;
    const finalDamage =
        canPreScale && itemAb !== undefined ? damage * resolveItemDamagePotencyMult(attacker, itemAb, wOverride) : damage;

    const g = globalThis as unknown as OtLuaPendingDmgBridge;
    const prevDepth = g.__otLuaDmgFlagDepth ?? 0;
    const prevFlags = g.__otLuaDmgFlags;
    const prevEcho = g.__otLuaDmgEchoPure;
    const prevPreScaled = g.__otLuaDmgPreScaled;
    const prevW = g.__otLuaDmgWOverride;
    const prevAttIdx = g.__otLuaDmgAttackerIdx;
    const prevVicIdx = g.__otLuaDmgVictimIdx;
    const prevItemIdx = g.__otLuaDmgItemIdx;
    const prevAwaiting = g.__otAwaitingItemFilter;
    const prevSynth = g.__otLuaDmgSynthKey;
    g.__otLuaDmgSynthKey = undefined;
    g.__otLuaDmgFlagDepth = prevDepth + 1;
    g.__otLuaDmgFlags = finalFlags;
    g.__otLuaDmgEchoPure = echoPure;
    g.__otLuaDmgPreScaled = canPreScale;
    g.__otLuaDmgWOverride = wOverride;
    g.__otLuaDmgAttackerIdx = uEntIdx(attacker);
    g.__otLuaDmgVictimIdx = uEntIdx(victim);
    g.__otLuaDmgItemIdx = itemAb !== undefined ? itemAb.entindex() : undefined;
    g.__otAwaitingItemFilter = echoPure && g.__otLuaDmgItemIdx !== undefined;

    let dealt = 0;
    const hub = useSafeHub ? getItemEventHub() : undefined;
    try {
        if (hub !== undefined) {
            dealt = hub.dealSafeDamage(attacker, victim, ability, finalDamage, dmgType, finalFlags);
        } else {
            C.dmgScratch.victim = victim;
            C.dmgScratch.attacker = attacker;
            C.dmgScratch.ability = ability;
            C.dmgScratch.damage = finalDamage;
            C.dmgScratch.damage_type = dmgType;
            C.dmgScratch.damage_flags = finalFlags;
            dealt = ApplyDamage(C.dmgScratch);
        }
    } finally {
        if (hub === undefined) {
            C.dmgScratch.victim = undefined as unknown as CDOTA_BaseNPC;
            C.dmgScratch.attacker = undefined as unknown as CDOTA_BaseNPC;
            C.dmgScratch.ability = undefined;
        }
        g.__otLuaDmgFlagDepth = prevDepth;
        g.__otLuaDmgFlags = prevFlags;
        g.__otLuaDmgEchoPure = prevEcho;
        g.__otLuaDmgPreScaled = prevPreScaled;
        g.__otLuaDmgWOverride = prevW;
        g.__otLuaDmgAttackerIdx = prevAttIdx;
        g.__otLuaDmgVictimIdx = prevVicIdx;
        g.__otLuaDmgItemIdx = prevItemIdx;
        g.__otAwaitingItemFilter = prevAwaiting;
        g.__otLuaDmgSynthKey = prevSynth;
    }
    return dealt;
}

/** Shared by legacy hero and item call sites. Let the engine amplify spells
 * only. The damage filter applies item potency to raw item damage once. */
export function dealSpellAmpItemDamage(
    attacker: CDOTA_BaseNPC | undefined,
    victim: CDOTA_BaseNPC | undefined,
    ability: CDOTABaseAbility | undefined,
    amount: number,
    dmgType?: DamageTypes,
    extraFlags?: DamageFlag,
    wOverride?: number,
): number {
    if (
        !IS_SRV ||
        attacker === undefined ||
        attacker.IsNull() ||
        victim === undefined ||
        victim.IsNull() ||
        !victim.IsAlive() ||
        amount <= 0
    ) {
        return 0;
    }
    const safeAb = ability !== undefined && !ability.IsNull() ? ability : undefined;
    const isItemAb = safeAb !== undefined && typeof safeAb.IsItem === "function" && safeAb.IsItem();
    const itemAmpFlag = isItemAb ? DamageFlag.NO_SPELL_AMPLIFICATION : DamageFlag.NONE;
    const dmgFlags = (extraFlags ?? DamageFlag.NONE) | itemAmpFlag;
    return applyItemDamageWithBridge(
        attacker,
        victim,
        safeAb,
        amount,
        dmgType ?? DamageTypes.MAGICAL,
        dmgFlags,
        false,
        wOverride,
        false,
    );
}

export function dealNoSpellAmpItemDamage(
    attacker: CDOTA_BaseNPC | undefined,
    victim: CDOTA_BaseNPC | undefined,
    ability: CDOTABaseAbility | undefined,
    amount: number,
    dmgType?: DamageTypes,
    wOverride?: number,
    extraFlags?: DamageFlag,
): number {
    if (
        !IS_SRV ||
        attacker === undefined ||
        attacker.IsNull() ||
        victim === undefined ||
        victim.IsNull() ||
        !victim.IsAlive() ||
        amount <= 0
    ) {
        return 0;
    }
    const safeAb = ability !== undefined && !ability.IsNull() ? ability : undefined;
    const dmgFlags = DamageFlag.NO_SPELL_AMPLIFICATION | (extraFlags ?? DamageFlag.NONE);
    return applyItemDamageWithBridge(
        attacker,
        victim,
        safeAb,
        amount,
        dmgType ?? DamageTypes.MAGICAL,
        dmgFlags,
        false,
        wOverride,
        true,
    );
}

export function dealEchoItemDamage(
    attacker: CDOTA_BaseNPC | undefined,
    victim: CDOTA_BaseNPC | undefined,
    ability: CDOTABaseAbility | undefined,
    amount: number,
    dmgType?: DamageTypes,
    extraFlags?: DamageFlag,
): number {
    if (
        !IS_SRV ||
        attacker === undefined ||
        attacker.IsNull() ||
        victim === undefined ||
        victim.IsNull() ||
        !victim.IsAlive() ||
        amount <= 0
    ) {
        return 0;
    }
    const safeAb = ability !== undefined && !ability.IsNull() ? ability : undefined;
    const dmgFlags = DamageFlag.NO_SPELL_AMPLIFICATION | (extraFlags ?? DamageFlag.NONE);
    return applyItemDamageWithBridge(
        attacker,
        victim,
        safeAb,
        amount,
        dmgType ?? DamageTypes.MAGICAL,
        dmgFlags,
        true,
        undefined,
        true,
    );
}

/** A backpack item can retain the engine's slot mute. Respect actual carrier
 * mutes everywhere. Normal items take a single IsMuted call with no slot lookup. */
export function isEquipmentMuted(item: CDOTA_Item, carrier?: CDOTA_BaseNPC, slotHint?: number): boolean {
    if (!item.IsMuted()) return false;
    const slot = slotHint ?? (typeof item.GetItemSlot === "function" ? item.GetItemSlot() : -1);
    if (slot < 6 || slot > 8) return true;
    const owner = carrier ?? item.GetCaster();
    return !owner || owner.IsNull() || owner.IsMuted();
}

export function isEquippedItemActiveUnmuted(
    unit: CDOTA_BaseNPC | undefined,
    item: CDOTABaseAbility | undefined,
    slotHint?: number,
): item is CDOTA_Item {
    if (unit === undefined || unit.IsNull() || item === undefined || item.IsNull()) return false;
    const it = item as CDOTA_Item;
    const slot =
        slotHint !== undefined
            ? slotHint
            : typeof it.GetItemSlot === "function"
              ? (it.GetItemSlot() as number)
              : -99;
    if (slot !== -99 && !((slot >= 0 && slot <= 8) || slot === 15 || slot === 16)) return false;
    return typeof it.IsMuted !== "function" || !isEquipmentMuted(it, unit, slot);
}

export interface RapierChargeCounter extends CDOTA_Buff {
    syncRapierCharges(count: number): void;
}

export function syncUnitKillStackModifiers(
    unit: CDOTA_BaseNPC | undefined,
    excludeItem?: CDOTA_Item,
): void {
    if (!IS_SRV || unit === undefined || unit.IsNull() || !unit.HasInventory()) {
        return;
    }
    const bestItem = C.killStackItemScratch;
    const bestStacks = C.killStackCountScratch;
    const idxByItem = C.killStackIdxByItem;
    const specCount = KILL_STACK_ITEM_SPECS.length;
    let rapierCharges = -1;
    for (let i = 0; i < specCount; i++) {
        bestItem[i] = undefined;
        bestStacks[i] = 0;
    }
    for (const s of ACTIVE_ITEM_SLOTS) {
        const it = unit.GetItemInSlot(s);
        // Mute blocks spending and earning. It never unequips a counter.
        if (it === undefined || it.IsNull() || it === excludeItem) continue;
        const name = it.GetAbilityName();
        if (name === "item_ot_tw_caster_rapier") {
            rapierCharges = math.max(rapierCharges, it.GetCurrentCharges(), it.GetSecondaryCharges());
            continue;
        }
        const specIdx = idxByItem[name];
        if (specIdx !== undefined) {
            const sc = math.max(0, it.GetSecondaryCharges());
            if (bestItem[specIdx] === undefined || sc > bestStacks[specIdx]) {
                bestItem[specIdx] = it;
                bestStacks[specIdx] = sc;
            }
        }
    }

    // The Armory restores charges after AddItem has already created the
    // intrinsic. Reconcile all copies here, including a switch to an empty one.
    if (rapierCharges >= 0) {
        const mod = unit.FindModifierByName("modifier_ot_tw_caster_rapier_passive") as RapierChargeCounter | undefined;
        if (mod && !mod.IsNull()) mod.syncRapierCharges(rapierCharges);
    }

    for (let i = 0; i < specCount; i++) {
        const sp = KILL_STACK_ITEM_SPECS[i];
        const eqItem = bestItem[i];
        // Preserve earned stacks across equipment changes.
        // OtKillStackCounterBase caps the current benefit using live specials.
        const wantStacks = eqItem !== undefined ? bestStacks[i] : 0;
        bestItem[i] = undefined;
        bestStacks[i] = 0;

        const existing = unit.FindModifierByName(sp.modName);
        if (eqItem !== undefined && wantStacks > 0) {
            if (existing === undefined || existing.IsNull()) {
                const created = unit.AddNewModifier(unit, eqItem, sp.modName, {});
                if (created !== undefined && !created.IsNull()) {
                    created.SetStackCount(wantStacks);
                }
            } else if (existing.GetAbility() !== eqItem) {
                existing.Destroy();
                const recreated = unit.AddNewModifier(unit, eqItem, sp.modName, {});
                if (recreated !== undefined && !recreated.IsNull()) {
                    recreated.SetStackCount(wantStacks);
                }
            } else if (existing.GetStackCount() !== wantStacks) {
                existing.SetStackCount(wantStacks);
            }
        } else if (existing !== undefined && !existing.IsNull()) {
            existing.Destroy();
        }
    }


}

export function awardKillStackModifier(
    carrier: CDOTA_BaseNPC | undefined,
    ability: CDOTABaseAbility | undefined,
    stackModName: string,
    perKill: number,
    capVal: number,
): void {
    if (
        !IS_SRV ||
        (globalThis as { __otCombatActive?: boolean }).__otCombatActive !== true ||
        carrier === undefined ||
        carrier.IsNull() ||
        carrier.IsMuted() ||
        perKill <= 0 ||
        capVal <= 0
    ) {
        return;
    }
    const hub = getItemEventHub();
    if (hub !== undefined && !hub.isUnitInActiveCombat(carrier)) {
        return;
    }
    const spec = C.killStackSpecByMod[stackModName];
    const maxStacks = math.max(1, math.ceil(capVal / perKill));
    if (spec !== undefined) {
        if (!carrier.HasInventory()) return;
        const effMax = maxStacks;
        let bestItem: CDOTA_Item | undefined;
        let bestCur = -1;
        for (const s of ACTIVE_ITEM_SLOTS) {
            const it = carrier.GetItemInSlot(s);
            if (
                it === undefined ||
                it.IsNull() ||
                it.GetAbilityName() !== spec.itemName ||
                isEquipmentMuted(it, carrier, s)
            ) {
                continue;
            }
            const cur = math.max(0, it.GetSecondaryCharges());
            if (cur < effMax && cur > bestCur) {
                bestCur = cur;
                bestItem = it;
            }
        }
        if (bestItem !== undefined) {
            bestItem.SetSecondaryCharges(math.min(effMax, bestCur + 1));
        }
        syncUnitKillStackModifiers(carrier);
        return;
    }
    const mod = carrier.AddNewModifier(carrier, ability, stackModName, {});
    if (mod !== undefined && !mod.IsNull() && mod.GetStackCount() < maxStacks) {
        mod.SetStackCount(math.min(maxStacks, mod.GetStackCount() + 1));
    }
}

export function resolveUnitEffectiveRadius(unit: CDOTA_BaseNPC | undefined, baseRadius: number): number {
    if (!IS_SRV || unit === undefined || unit.IsNull() || baseRadius <= 0) {
        return baseRadius;
    }
    const directFn = (unit as unknown as { GetAOEBonusConstant?: () => number }).GetAOEBonusConstant;
    if (typeof directFn === "function") {
        return math.max(0, baseRadius + directFn.call(unit));
    }
    if (typeof unit.FindAllModifiers !== "function") {
        return baseRadius;
    }
    let flatStacking = 0;
    let flatMax = 0;
    let pctMult = 1.0;
    const mods = unit.FindAllModifiers();
    for (let i = 0; i < mods.length; i++) {
        const m = mods[i] as
            | (CDOTA_Buff & {
                  GetModifierAoEBonusConstantStacking?: () => number;
                  GetModifierAoEBonusConstant?: () => number;
                  GetModifierAoEBonusPercentage?: () => number;
              })
            | undefined;
        if (m === undefined || m.IsNull()) continue;
        const mName = m.GetName();
        if (mName === "modifier_ot_squad_stats" || mName === "modifier_ot_mutator_slot_driver") continue;
        if (typeof m.GetModifierAoEBonusConstantStacking === "function") {
            const v = m.GetModifierAoEBonusConstantStacking();
            if (typeof v === "number" && v > 0) {
                flatStacking += v;
            }
        }
        if (typeof m.GetModifierAoEBonusConstant === "function") {
            const v = m.GetModifierAoEBonusConstant();
            if (typeof v === "number" && v > flatMax) {
                flatMax = v;
            }
        }
        if (typeof m.GetModifierAoEBonusPercentage === "function") {
            const v = m.GetModifierAoEBonusPercentage();
            if (typeof v === "number" && v > 0) {
                pctMult += v * 0.01;
            }
        } else if (mName === "modifier_item_dezun_bloodrite") {
            pctMult += ivAllowZero(m.GetAbility(), "aoe_pct") * 0.01;
        }
    }
    return math.max(0, (baseRadius + flatStacking + flatMax) * pctMult);
}

/** The permanent item-special override on each carrier supplies this native state
 * in both modifier VMs. It stays in force across swaps, mutes and death. */
export function carrierItemStates(): Partial<Record<ModifierState, boolean>> {
    return (C.carrierItemStates ??= { [ModifierState.CAN_USE_BACKPACK_ITEMS]: true });
}

export function hasEquippedPakItemInActiveSlot(unit: CDOTA_BaseNPC | undefined, itemName: string): boolean {
    if (!IS_SRV || unit === undefined || unit.IsNull() || !unit.HasInventory()) {
        return false;
    }
    for (const s of ACTIVE_ITEM_SLOTS) {
        const it = unit.GetItemInSlot(s);
        if (it !== undefined && !it.IsNull() && it.GetAbilityName() === itemName) {
            return true;
        }
    }
    return false;
}

export function findActiveSlotPakItem(unit: CDOTA_BaseNPC | undefined, itemName: string): CDOTA_Item | undefined {
    if (!IS_SRV || unit === undefined || unit.IsNull() || !unit.HasInventory()) {
        return undefined;
    }
    for (const s of ACTIVE_ITEM_SLOTS) {
        const it = unit.GetItemInSlot(s);
        if (
            it !== undefined &&
            !it.IsNull() &&
            it.GetAbilityName() === itemName &&
            !isEquipmentMuted(it, unit, s)
        ) {
            return it;
        }
    }
    return undefined;
}

export function registerPakItemHookSpecs(specs: readonly PakItemHookSpec[]): void {
    if (!IS_SRV) return;
    for (let i = 0; i < specs.length; i++) {
        const sp = specs[i];
        C.pakDedicatedMap[sp.itemName] = true;
        let exists = false;
        for (let j = 0; j < C.pakHookSpecs.length; j++) {
            if (C.pakHookSpecs[j].modName === sp.modName) {
                exists = true;
                break;
            }
        }
        if (!exists) {
            C.pakHookSpecs.push(sp);
        }
    }
}

export function syncUnitPakItemHooks(unit: CDOTA_BaseNPC | undefined): void {
    if (!IS_SRV || unit === undefined || unit.IsNull() || !unit.HasInventory()) return;
    const specs = C.pakHookSpecs;
    const scan = C.pakScanScratch;
    for (const s of ACTIVE_ITEM_SLOTS) {
        const it = unit.GetItemInSlot(s);
        // Attachment tracks ownership. Mute is transient and checked on use.
        if (it !== undefined && !it.IsNull()) {
            const nm = it.GetAbilityName();
            if (scan[nm] === undefined) {
                scan[nm] = it;
            }
        }
    }
    for (let i = 0; i < specs.length; i++) {
        const sp = specs[i];
        const eqItem = scan[sp.itemName];
        const existing = unit.FindModifierByName(sp.modName) as OtPakItemHookBase | undefined;
        if (eqItem !== undefined) {
            if (existing === undefined || existing.IsNull()) {
                const created = unit.AddNewModifier(unit, eqItem, sp.modName, {}) as OtPakItemHookBase | undefined;
                created?.setSyncedPakItem(eqItem);
            } else {
                existing.setSyncedPakItem(eqItem);
            }
        } else if (existing !== undefined && !existing.IsNull()) {
            existing.Destroy();
        }
    }
    // Sync parameterized `modifier_ot_pak_trait_driver` for `pak01` trait items without bespoke hooks (`1.25-1.27` etc.).
    const existingDrivers = unit.FindAllModifiersByName("modifier_ot_pak_trait_driver") as modifier_ot_pak_trait_driver[];
    const keptDriverByItem: Record<string, modifier_ot_pak_trait_driver | undefined> = {};
    for (let i = 0; i < existingDrivers.length; i++) {
        const drv = existingDrivers[i];
        if (drv === undefined || drv.IsNull()) continue;
        const ab = drv.GetAbility();
        const nm = ab !== undefined && !ab.IsNull() ? ab.GetAbilityName() : "";
        const eqItem = nm !== "" ? scan[nm] : undefined;
        if (
            eqItem !== undefined &&
            C.pakDedicatedMap[nm] !== true &&
            getItemTraitSpec(nm) !== undefined &&
            keptDriverByItem[nm] === undefined
        ) {
            keptDriverByItem[nm] = drv;
            drv.setSyncedPakItem(eqItem);
        } else {
            drv.Destroy();
        }
    }
    for (const [nm, eqItem] of pairs(scan)) {
        if (
            eqItem !== undefined &&
            string.sub(nm, 1, 8) !== "item_ot_" &&
            C.pakDedicatedMap[nm] !== true &&
            keptDriverByItem[nm] === undefined &&
            getItemTraitSpec(nm) !== undefined
        ) {
            const created = unit.AddNewModifier(unit, eqItem, "modifier_ot_pak_trait_driver", {}) as
                | modifier_ot_pak_trait_driver
                | undefined;
            created?.setSyncedPakItem(eqItem);
        }
    }
    const syncAmbient = C.itemAmbientSync;
    if (syncAmbient !== undefined) {
        syncAmbient(unit, scan);
    }
    for (const k in scan) {
        scan[k] = undefined;
    }
    syncUnitKillStackModifiers(unit);
}

export function registerItemAmbientVfxSync(fn: ItemAmbientSyncFn): void {
    if (IS_SRV) C.itemAmbientSync = fn;
}

export function notifyUnitItemAmbientVfx(
    unit: CDOTA_BaseNPC | undefined,
    scan?: Readonly<Record<string, CDOTA_Item | undefined>>,
): void {
    if (!IS_SRV || unit === undefined || unit.IsNull()) return;
    const syncAmbient = C.itemAmbientSync;
    if (syncAmbient !== undefined) syncAmbient(unit, scan);
}

if (IS_SRV) {
    (globalThis as unknown as { __otSyncPakItemHooks?: (unit: CDOTA_BaseNPC | undefined) => void })
        .__otSyncPakItemHooks = syncUnitPakItemHooks;
}

// ============================================================================
// Shiva's Guard. The active prefix grows with simultaneous casts. Retired slots
// retain their hit tables so a new wave only needs a new generation number.
// ============================================================================

function retireWave(index: number, interrupted: boolean): void {
    const waves = C.waves;
    const slot = waves.slots[index];
    if (interrupted) ParticleManager.DestroyParticle(slot.fx, false);
    ParticleManager.ReleaseParticleIndex(slot.fx);
    slot.caster = undefined;
    slot.ability = undefined;
    const last = --waves.activeCount;
    waves.slots[index] = waves.slots[last];
    waves.slots[last] = slot;
}

registerRoundBoundaryHook("shiva_waves", () => {
    while (C.waves.activeCount > 0) retireWave(C.waves.activeCount - 1, true);
    C.enemyScratch.length = 0;
    C.vfxLastAt = {};
});

registerRoundBoundaryHook("ot_permanent_lotus", () => {
    const mods = C.permanentLotusMods;
    if (mods === undefined) return;
    let dead: OtItemPassiveBase[] | undefined;
    for (const mod of mods) {
        if (mod.IsNull()) {
            if (dead === undefined) dead = [];
            dead.push(mod);
        } else {
            mod.refreshPermanentLotus();
        }
    }
    if (dead !== undefined) {
        for (let i = 0; i < dead.length; i++) mods.delete(dead[i]);
    }
});

function stepAllExpandingWaves(): number | undefined {
    const now = GameRules.GetGameTime();
    let index = 0;
    while (index < C.waves.activeCount) {
        const wave = C.waves.slots[index];
        const caster = wave.caster;
        const ab = wave.ability;
        if (!caster || caster.IsNull() || !ab || ab.IsNull() ||
            !caster.IsAlive() || hasEntFlag(caster, TwUnitFlag.STANDBY_OR_OUT_MASK)) {
            retireWave(index, true);
            continue;
        }
        const pos = caster.GetAbsOrigin();
        const dx = pos.x - wave.prevX;
        const dy = pos.y - wave.prevY;
        if (dx * dx + dy * dy > 1600 * 1600) {
            retireWave(index, true);
            continue;
        }
        wave.prevX = pos.x;
        wave.prevY = pos.y;
        // The particle expands in game time even if a server tick arrives late.
        const radius = math.min(wave.maxRad, (now - wave.startedAt) * wave.speed);
        AddFOWViewer(wave.team, pos, math.max(300, radius), 0.35, false);
        const enemies = queryEnemiesSpatialOrFind(wave.team, pos, radius, C.enemyScratch);
        const gen = wave.hitGen;
        let impactCount = 0;
        for (const e of enemies) {
            const idx = uEntIdx(e);
            if (idx < 0 || !e.IsAlive() || wave.hitStamp[idx] === gen) continue;
            wave.hitStamp[idx] = gen;
            if (e.IsMagicImmune() || e.IsDebuffImmune()) continue;
            // Keep the main ring readable even when the wave hits a whole pack.
            if (allowImpactFx(impactCount)) {
                impactCount++;
                playOneShotFollowFx("particles/econ/events/ti10/shivas_guard_ti10_impact.vpcf", e);
            }
            const slow = scaleEnemyDebuffDur(caster, e, wave.slowDur);
            const amp = scaleEnemyDebuffDur(caster, e, wave.ampDur);
            e.AddNewModifier(caster, ab, "modifier_ot_tw_shivas_blast_slow", {
                duration: math.max(slow, amp),
                slow_dur: slow,
            });
            dealSpellAmpItemDamage(caster, e, ab, wave.dmg, DamageTypes.MAGICAL);
        }
        if (radius >= wave.maxRad) retireWave(index, false);
        else index++;
    }
    C.waves.thinkerRunning = C.waves.activeCount > 0;
    return C.waves.thinkerRunning ? WAVE_STEP_SEC : undefined;
}

function ensureWaveThinkerRunning(): void {
    if (!IS_SRV || C.waves.thinkerRunning) return;
    C.waves.thinkerRunning = true;
    GameRules.GetGameModeEntity().SetContextThink("ot_tw_expanding_wave_ring", stepAllExpandingWaves, WAVE_STEP_SEC);
}

export function launchShivaExpandingWave(
    caster: CDOTA_BaseNPC,
    ability: CDOTABaseAbility,
    maxRad: number,
    speed: number,
    dmg: number,
    slowDur: number,
    ampDur: number,
): void {
    if (!IS_SRV) return;
    const origin = caster.GetAbsOrigin();
    const fx = ParticleManager.CreateParticle(
        "particles/econ/events/ti9/shivas_guard_ti9_active.vpcf",
        ParticleAttachment.ABSORIGIN_FOLLOW,
        caster,
    );
    ParticleManager.SetParticleControl(fx, 1, Vector(maxRad, maxRad / speed, speed));
    const waves = C.waves;
    const index = waves.activeCount++;
    const slot = waves.slots[index] ?? (waves.slots[index] = { hitStamp: {} } as ActiveExpandingWave);
    slot.caster = caster;
    slot.ability = ability;
    slot.team = caster.GetTeamNumber();
    slot.fx = fx;
    slot.prevX = origin.x;
    slot.prevY = origin.y;
    slot.maxRad = maxRad;
    slot.speed = speed;
    slot.dmg = dmg;
    slot.slowDur = slowDur;
    slot.ampDur = ampDur;
    slot.hitGen = ++waves.seq;
    slot.startedAt = GameRules.GetGameTime();
    ensureWaveThinkerRunning();
}

// ============================================================================
// Canonical `@both` Archetype Base Classes & Declarative Trait Runtime
// ============================================================================

/** Consolidated trait helper table (`1` LuaJIT local / `1` upvalue across all base classes & drivers). */
const TH = {
    mergeFuncs(
        cacheKey: string,
        own: readonly ModifierFunction[],
        spec: ItemTraitSpec | undefined,
        extraPureHooks = false,
    ): ModifierFunction[] {
        if (spec === undefined) {
            return own as ModifierFunction[];
        }
        const cached = C.traitFuncsCache[cacheKey];
        if (cached !== undefined) {
            return cached;
        }
        const out: ModifierFunction[] = [];
        const pushUnique = (fn: ModifierFunction): void => {
            for (let i = 0; i < out.length; i++) {
                if (out[i] === fn) return;
            }
            out.push(fn);
        };
        for (let i = 0; i < own.length; i++) {
            pushUnique(own[i]);
        }
        if (spec !== undefined) {
            if (spec.hpRegenAmpKey !== undefined) pushUnique(MODIFIER_PROPERTY_RESTORATION_AMPLIFICATION);
            if (spec.mpRegenAmpKey !== undefined) pushUnique(ModifierFunction.MP_REGEN_AMPLIFY_PERCENTAGE);
            if (spec.permanentLotus) pushUnique(ModifierFunction.ON_RESPAWN);
            if (extraPureHooks && spec.pureAtkHitsKey !== undefined) {
                pushUnique(ModifierFunction.CONVERT_ATTACK_PHYSICAL_TO_PURE);
                pushUnique(ModifierFunction.ON_ATTACK);
                pushUnique(ModifierFunction.ON_ATTACK_LANDED);
                pushUnique(ModifierFunction.ON_DAMAGE_CALCULATED);
                pushUnique(ModifierFunction.ON_ATTACK_RECORD_DESTROY);
            }
        }
        C.traitFuncsCache[cacheKey] = out;
        return out;
    },
    mergeStates(
        cacheKey: string,
        own: Partial<Record<ModifierState, boolean>>,
        spec: ItemTraitSpec | undefined,
    ): Partial<Record<ModifierState, boolean>> {
        if (spec === undefined || (!spec.cannotMiss && !spec.breakImmune)) {
            return own;
        }
        const cached = C.traitStatesCache[cacheKey];
        if (cached !== undefined) {
            return cached;
        }
        const out: Partial<Record<ModifierState, boolean>> = {};
        for (const [k, v] of pairs(own)) {
            out[k as ModifierState] = v;
        }
        if (spec.cannotMiss) out[ModifierState.CANNOT_MISS] = true;
        if (spec.breakImmune) out[ModifierState.PASSIVES_DISABLED] = false;
        C.traitStatesCache[cacheKey] = out;
        return out;
    },
};

/**
 * Base hidden intrinsic item modifier (`MULTIPLE | PERMANENT | IGNORE_INVULNERABLE`).
 * Caches `protected isPrimary` on Server and reads `(this.GetStackCount() & 6) === 0` on Client
 * so `isPrimaryFast()` is `O(1)` (`0` `FindModifierByName` inside `GetModifier*` / `GetAura*`).
 * Automatically executes declarative `ItemTraitSpec` behaviors (`ITEM_TRAIT_SPECS`).
 */
export class OtItemPassiveBase extends BaseModifier {
    protected isPrimary?: boolean;
    protected cachedParentEntIdx?: number;
    protected traitSpec?: ItemTraitSpec;
    private traitSpecResolved = false;
    private cachedCheckStates?: Partial<Record<ModifierState, boolean>>;
    private cachedPriority?: ModifierPriority;
    private traitHpRegenAmp = 0;
    private traitMpRegenAmp = 0;
    private traitAtkLs = 0;
    private traitSpellLs = 0;
    private appliedTraitLsEnt?: CDOTA_BaseNPC;
    private traitAttrMagicPct = 0;
    private traitSymPct = 0;
    private traitSymDur = 0;
    private traitConsecPct = 0;
    private traitConsecMax = 0;
    private traitConsecTargetIdx = -1;
    private traitConsecTargetHandle?: CDOTA_BaseNPC;
    private traitConsecStacks = 0;

    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    IsPermanent(): boolean {
        return true;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    GetAttributes(): ModifierAttribute {
        return (
            ModifierAttribute.MULTIPLE +
            ModifierAttribute.PERMANENT +
            ModifierAttribute.IGNORE_INVULNERABLE
        );
    }
    protected resolveTraitSpec(): ItemTraitSpec | undefined {
        if (!this.traitSpecResolved) {
            const ab = this.GetAbility();
            if (ab !== undefined && !ab.IsNull()) {
                this.traitSpec = getItemTraitSpec(ab);
                this.traitSpecResolved = true;
            }
        }
        return this.traitSpec;
    }
    protected cacheSpecials(): void {}
    private cacheTraitSpecials(): void {
        const ab = this.GetAbility();
        let spec: ItemTraitSpec | undefined;
        if (ab !== undefined && !ab.IsNull()) {
            this.traitSpecResolved = true;
            spec = getItemTraitSpec(ab);
            this.traitSpec = spec;
            this.cachedPriority = spec?.breakImmune ? ModifierPriority.SUPER_ULTRA : ModifierPriority.NORMAL;
            this.cachedCheckStates =
                spec !== undefined && (spec.cannotMiss || spec.breakImmune)
                    ? TH.mergeStates(`${ab.GetAbilityName()}|s`, EMPTY_MOD_STATES, spec)
                    : EMPTY_MOD_STATES;
        } else {
            spec = this.traitSpec;
        }
        this.traitHpRegenAmp =
            spec?.hpRegenAmpKey !== undefined ? ivAllowZero(ab, spec.hpRegenAmpKey) : 0;
        this.traitMpRegenAmp =
            spec?.mpRegenAmpKey !== undefined ? ivAllowZero(ab, spec.mpRegenAmpKey) : 0;
        this.traitAtkLs =
            spec?.attackLifestealKey !== undefined ? math.max(0, ivAllowZero(ab, spec.attackLifestealKey)) : 0;
        this.traitSpellLs =
            spec?.spellLifestealKey !== undefined ? math.max(0, ivAllowZero(ab, spec.spellLifestealKey)) : 0;
        this.traitAttrMagicPct =
            spec?.onHitAttrMagicPctKey !== undefined ? ivAllowZero(ab, spec.onHitAttrMagicPctKey) : 0;
        this.traitSymPct =
            spec?.symmetryPctKey !== undefined ? ivAllowZero(ab, spec.symmetryPctKey) : 0;
        this.traitSymDur =
            spec?.symmetryDurKey !== undefined ? ivAllowZero(ab, spec.symmetryDurKey) : 0;
        this.traitConsecPct =
            spec?.consecHitPctKey !== undefined ? ivAllowZero(ab, spec.consecHitPctKey) : 0;
        this.traitConsecMax =
            spec?.consecHitMaxKey !== undefined ? math.max(0, math.floor(ivAllowZero(ab, spec.consecHitMaxKey))) : 0;
    }
    protected syncPrimaryStackValue(isPrim: boolean): void {
        const want = isPrim ? 1 : 2;
        if (this.GetStackCount() !== want) {
            this.SetStackCount(want);
        }
    }
    private syncTraitLifestealSoA(p: CDOTA_BaseNPC | undefined, active: boolean): void {
        if (!IS_SRV) return;
        const wantAtk = active ? this.traitAtkLs : 0;
        const wantSpell = active ? this.traitSpellLs : 0;
        const target = p !== undefined && !p.IsNull() ? p : this.appliedTraitLsEnt;
        if (wantAtk > 0 || wantSpell > 0 || this.appliedTraitLsEnt) {
            setUnitLifesteal(target, this, wantAtk, wantSpell);
            this.appliedTraitLsEnt = wantAtk > 0 || wantSpell > 0 ? target : undefined;
        }
    }
    private bindTraitHubSubscriptions(p: CDOTA_BaseNPC, hub: LazyItemEventHub): void {
        const spec = this.resolveTraitSpec();
        if (spec === undefined || isWeakIllusion(p)) return;
        if (spec.onHitAttrMagicPctKey !== undefined && this.traitAttrMagicPct > 0) {
            hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onTraitAttrMagicAttack, true);
        }
        if (spec.consecHitPctKey !== undefined && this.traitConsecPct > 0 && this.traitConsecMax > 0) {
            hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onTraitConsecHitAttack, true);
        }
        if (spec.symmetryFrom !== undefined && this.traitSymPct > 0 && this.traitSymDur > 0) {
            hub.subscribeSource(p, "ON_TAKEDAMAGE", this, this.onTraitSymmetryDamage, true, true);
        }
    }
    private onTraitAttrMagicAttack(params: ModifierAttackEvent): void {
        if (!IS_SRV || params === undefined || !this.isPrimaryFast() || this.traitAttrMagicPct <= 0) return;
        const p = this.GetParent();
        const tgt = params.target;
        if (
            p === undefined ||
            p.IsNull() ||
            !p.IsAlive() ||
            isWeakIllusion(p) ||
            p.IsMuted() ||
            p.PassivesDisabled() ||
            params.attacker !== p ||
            tgt === undefined ||
            tgt.IsNull() ||
            !tgt.IsAlive() ||
            tgt.IsBuilding() ||
            tgt.IsOther() ||
            tgt.IsMagicImmune() ||
            tgt.GetTeamNumber() === p.GetTeamNumber()
        ) {
            return;
        }
        const allAttr = resolveCarrierAllAttrDamageBasis(p);
        const dmg = allAttr * (this.traitAttrMagicPct * 0.01);
        if (dmg > 0) {
            dealSpellAmpItemDamage(p, tgt, this.GetAbility(), dmg, DamageTypes.MAGICAL);
        }
    }
    private onTraitConsecHitAttack(params: ModifierAttackEvent): void {
        if (!IS_SRV || params === undefined || !this.isPrimaryFast() || this.traitConsecPct <= 0 || this.traitConsecMax <= 0) return;
        const p = this.GetParent();
        const tgt = params.target;
        if (
            p === undefined ||
            p.IsNull() ||
            !p.IsAlive() ||
            isWeakIllusion(p) ||
            p.IsMuted() ||
            p.PassivesDisabled() ||
            params.attacker !== p ||
            tgt === undefined ||
            tgt.IsNull() ||
            !tgt.IsAlive() ||
            tgt.IsBuilding() ||
            tgt.IsOther() ||
            tgt.GetTeamNumber() === p.GetTeamNumber()
        ) {
            return;
        }
        const tIdx = uEntIdx(tgt);
        if (tIdx < 0) return;
        if (
            this.traitConsecTargetIdx === tIdx &&
            this.traitConsecTargetHandle === tgt &&
            !tgt.IsNull() &&
            p.HasModifier("modifier_ot_vanguard_fervor")
        ) {
            const bonus = p.GetAverageTrueAttackDamage(tgt) * this.traitConsecStacks * this.traitConsecPct * 0.01;
            dealEchoItemDamage(p, tgt, this.GetAbility(), bonus, DamageTypes.PHYSICAL);
            this.traitConsecStacks = math.min(this.traitConsecMax, this.traitConsecStacks + 1);
        } else {
            this.traitConsecTargetIdx = tIdx;
            this.traitConsecTargetHandle = tgt;
            this.traitConsecStacks = 1;
        }
        const fervor = p.AddNewModifier(p, this.GetAbility(), "modifier_ot_vanguard_fervor", {
            duration: ivAllowZero(this.GetAbility(), "fervor_duration"),
        });
        if (fervor !== undefined && !fervor.IsNull()) {
            fervor.SetStackCount(this.traitConsecStacks);
        }
        playOneShotFollowFx("particles/econ/items/ursa/ursa_swift_claw/ursa_swift_fury_sweep_dim.vpcf", tgt, 0.14);
    }
    private onTraitSymmetryDamage(event: ModifierInstanceEvent): void {
        const spec = this.resolveTraitSpec();
        if (!IS_SRV || event === undefined || spec === undefined || !this.isPrimaryFast() || this.traitSymPct <= 0 || this.traitSymDur <= 0) {
            return;
        }
        let modName: string;
        if (spec.symmetryFrom === "PHYSICAL" && event.damage_type === DamageTypes.PHYSICAL) {
            modName = "modifier_ot_tw_pipe_symmetry_barrier";
        } else if (spec.symmetryFrom === "MAGICAL" && event.inflictor !== undefined && event.damage_type === DamageTypes.MAGICAL) {
            modName = "modifier_ot_tw_crimson_symmetry_barrier";
        } else {
            return;
        }
        const p = this.GetParent();
        const victim = event.unit;
        const dmg = event.damage ?? 0;
        if (
            p === undefined ||
            p.IsNull() ||
            !p.IsAlive() ||
            isWeakIllusion(p) ||
            p.IsMuted() ||
            p.PassivesDisabled() ||
            event.attacker !== p ||
            victim === undefined ||
            victim.IsNull() ||
            victim === p ||
            victim.IsBuilding() ||
            victim.IsOther() ||
            dmg <= 0 ||
            !isCarrierActiveForHubProc(p, victim)
        ) {
            return;
        }
        // The hub rejects reflection and health loss before dispatch.
        const gain = dmg * (this.traitSymPct * 0.01);
        const bar = p.AddNewModifier(p, this.GetAbility(), modName, {
            duration: this.traitSymDur,
        }) as OtSymmetryBarrierBase | undefined;
        if (bar && !bar.IsNull()) bar.addSymmetryBarrier(gain);
    }
    protected bindPrimaryHubSubscriptions(_parent: CDOTA_BaseNPC, _hub: LazyItemEventHub): void {}
    protected onPrimaryStateChanged(_parent: CDOTA_BaseNPC | undefined, _isPrim: boolean): void {}
    protected onAfterSiblingPromotion(_parent: CDOTA_BaseNPC | undefined, _promoted: PromoteableItemModifier | undefined): void {}
    protected isPrimaryFast(): boolean {
        if (IS_SRV && this.isPrimary !== undefined) {
            return this.isPrimary;
        }
        return (this.GetStackCount() & 6) === 0;
    }
    protected mergeTraitDeclaredFuncs(own: readonly ModifierFunction[]): ModifierFunction[] {
        const spec = this.resolveTraitSpec();
        const ab = this.GetAbility();
        const key = `${ab !== undefined && !ab.IsNull() ? ab.GetAbilityName() : this.GetName()}|${own.length}`;
        return TH.mergeFuncs(key, own, spec, false);
    }
    protected mergeTraitCheckStates(
        own: Partial<Record<ModifierState, boolean>>,
    ): Partial<Record<ModifierState, boolean>> {
        const spec = this.resolveTraitSpec();
        if (spec === undefined || (!spec.cannotMiss && !spec.breakImmune)) {
            return own;
        }
        const ab = this.GetAbility();
        const key = `${ab !== undefined && !ab.IsNull() ? ab.GetAbilityName() : this.GetName()}|s`;
        return TH.mergeStates(key, own, spec);
    }
    private syncPermanentLotusState(p: CDOTA_BaseNPC | undefined, activeNonWeak: boolean): void {
        if (!IS_SRV || p === undefined || p.IsNull()) return;
        const benchOrOut = hasEntFlag(
            p,
            TwUnitFlag.BANISHED | TwUnitFlag.DEFEATED,
        );
        const wantLotus = activeNonWeak && !benchOrOut && p.IsAlive();
        if (wantLotus) {
            if (!p.HasModifier("modifier_item_lotus_orb_active")) {
                p.AddNewModifier(p, this.GetAbility(), "modifier_item_lotus_orb_active", {});
            }
        } else if (p.HasModifier("modifier_item_lotus_orb_active")) {
            p.RemoveModifierByName("modifier_item_lotus_orb_active");
        }
    }
    private ownsPrimaryEffects(parent: CDOTA_BaseNPC): boolean {
        const name = this.GetName();
        const first = parent.FindModifierByName(name);
        if (first === this) return true;
        if (first && !first.IsNull()) return false;

        // OnCreated can run before the first intrinsic is visible by name.
        // Preserve an existing owner, otherwise elect only the first live copy.
        let candidate: OtItemPassiveBase | undefined;
        const siblings = parent.FindAllModifiersByName(name) as OtItemPassiveBase[];
        for (const sibling of siblings) {
            if (!sibling || sibling.IsNull()) continue;
            if (sibling.isPrimary) return sibling === this;
            candidate ??= sibling;
        }
        return candidate === undefined || candidate === this;
    }
    private cachePermanentSpecials(): void {
        C.permanentPotencyDepth = (C.permanentPotencyDepth ?? 0) + 1;
        this.cacheTraitSpecials();
        this.cacheSpecials();
        C.permanentPotencyDepth = math.max(0, (C.permanentPotencyDepth ?? 1) - 1);
    }
    public rebindHubSubscriptions(forcePrimary = false): void {
        this.cachePermanentSpecials();
        if (!IS_SRV) return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull()) {
            this.isPrimary = false;
            return;
        }
        this.cachedParentEntIdx = uEntIdx(p);
        const isPrim = forcePrimary || this.ownsPrimaryEffects(p);
        this.isPrimary = isPrim;
        this.syncPrimaryStackValue(isPrim);
        const activeNonWeak = isPrim && !isWeakIllusion(p);
        this.syncTraitLifestealSoA(p, activeNonWeak);
        const spec = this.resolveTraitSpec();
        if (spec?.permanentLotus) {
            if (activeNonWeak) C.permanentLotusMods.add(this);
            else C.permanentLotusMods.delete(this);
            this.syncPermanentLotusState(p, activeNonWeak);
            this.StartIntervalThink(-1);
        }
        const hub = getItemEventHub();
        if (!isPrim) {
            hub?.unsubscribeMod(p, this);
        } else if (hub !== undefined) {
            this.bindTraitHubSubscriptions(p, hub);
            this.bindPrimaryHubSubscriptions(p, hub);
        }
        this.onPrimaryStateChanged(p, isPrim);
    }
    public syncPrimaryState(forcePrimary = false): void {
        this.rebindHubSubscriptions(forcePrimary);
    }
    OnCreated(_params: object): void {
        if (IS_SRV) {
            this.rebindHubSubscriptions(false);
            const ab = this.GetAbility();
            if (ab === undefined || ab.IsNull() || C.killStackIdxByItem[ab.GetAbilityName()] !== undefined) {
                syncUnitKillStackModifiers(this.GetParent());
            }
        } else {
            this.cachePermanentSpecials();
        }
    }
    OnRefresh(_params: object): void {
        if (IS_SRV) {
            this.rebindHubSubscriptions(false);
            const ab = this.GetAbility();
            if (ab === undefined || ab.IsNull() || C.killStackIdxByItem[ab.GetAbilityName()] !== undefined) {
                syncUnitKillStackModifiers(this.GetParent());
            }
        } else {
            this.cachePermanentSpecials();
        }
    }
    public refreshPermanentLotus(): void {
        if (!IS_SRV) return;
        const p = this.GetParent();
        this.syncPermanentLotusState(
            p,
            this.isPrimaryFast() && p !== undefined && !p.IsNull() && !isWeakIllusion(p),
        );
    }
    OnRespawn(event: ModifierUnitEvent): void {
        if (!IS_SRV || event === undefined || event.unit !== this.GetParent()) return;
        if (this.resolveTraitSpec()?.permanentLotus) {
            this.refreshPermanentLotus();
        }
    }
    OnDestroy(): void {
        if (IS_SRV) {
            this.isPrimary = false;
            C.permanentLotusMods.delete(this);
            const p = this.GetParent();
            this.syncTraitLifestealSoA(p, false);
            const promoted = unsubscribeAndPromoteSibling(p, this);
            const spec = this.resolveTraitSpec();
            if (promoted === undefined && p !== undefined && !p.IsNull()) {
                if (spec?.permanentLotus) {
                    p.RemoveModifierByName("modifier_item_lotus_orb_active");
                }
                if (spec?.consecHitPctKey !== undefined) {
                    p.RemoveModifierByName("modifier_ot_vanguard_fervor");
                }
            }
            this.onAfterSiblingPromotion(p, promoted);
            const ab = this.GetAbility() as CDOTA_Item | undefined;
            if (ab === undefined || ab.IsNull()) {
                syncUnitKillStackModifiers(p);
            } else if (C.killStackIdxByItem[ab.GetAbilityName()] !== undefined) {
                syncUnitKillStackModifiers(p, ab);
            }
        }
    }
    GetPriority(): ModifierPriority {
        let prio = this.cachedPriority;
        if (prio === undefined) {
            prio = this.resolveTraitSpec()?.breakImmune ? ModifierPriority.SUPER_ULTRA : ModifierPriority.NORMAL;
            if (this.traitSpecResolved) {
                this.cachedPriority = prio;
            }
        }
        return prio;
    }
    DeclareFunctions(): ModifierFunction[] {
        return this.mergeTraitDeclaredFuncs(EMPTY_MOD_FUNCS);
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        let states = this.cachedCheckStates;
        if (states === undefined) {
            states = this.mergeTraitCheckStates(EMPTY_MOD_STATES);
            if (this.traitSpecResolved) {
                this.cachedCheckStates = states;
            }
        }
        return states;
    }
    GetModifierPropertyRestorationAmplification(): number {
        return this.isPrimaryFast() ? this.traitHpRegenAmp : 0;
    }
    GetModifierMPRegenAmplify_Percentage(): number {
        return this.isPrimaryFast() ? this.traitMpRegenAmp : 0;
    }
}

/**
 * Shared `@both` Symmetry Barrier base for `1.31` Pipe (`PHYSICAL -> SPELL`) & Crimson Guard (`MAGICAL -> PHYSICAL`).
 * Supports client `report_max` overhead shield bars with `0` extra polling timers.
 */
export abstract class OtSymmetryBarrierBase extends UnitAmountModifier {

    protected abstract isSpellBarrier(): boolean;
    protected abstract attachSymmetryParticle(parent: CDOTA_BaseNPC): void;

    IsHidden(): boolean {
        return this.amount <= 0;
    }
    IsDebuff(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return true;
    }
    public addSymmetryBarrier(gain: number): void {
        if (!IS_SRV || gain <= 0) return;
        const next = this.amount + gain;
        this.setAmount(next, math.max(this.maximumAmount, next));
    }
    OnCreated(_params: object): void {
        super.OnCreated();
        if (!IS_SRV) return;
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull()) {
            this.attachSymmetryParticle(p);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return this.isSpellBarrier()
            ? (C.symSpellBarrierFuncs ??= [ModifierFunction.INCOMING_SPELL_DAMAGE_CONSTANT])
            : (C.symPhysBarrierFuncs ??= [ModifierFunction.INCOMING_PHYSICAL_DAMAGE_CONSTANT]);
    }
    private handleBarrierAbsorb(event: ModifierAttackEvent | undefined, damageType: DamageTypes): number {
        if (!IS_SRV) return event?.report_max ? this.maximumAmount : this.amount;
        if (!event || event.damage_type !== damageType || ((event.damage_flags ?? 0) & DamageFlag.HPLOSS) !== 0) return 0;
        const cur = this.amount;
        const dmg = event.damage ?? 0;
        if (cur <= 0 || dmg <= 0) return 0;
        const absorbed = math.min(cur, dmg);
        this.setAmount(cur - absorbed);
        if (cur <= absorbed) this.Destroy();
        return -absorbed;
    }
    GetModifierIncomingSpellDamageConstant(event: ModifierAttackEvent): number {
        return this.isSpellBarrier() ? this.handleBarrierAbsorb(event, DamageTypes.MAGICAL) : 0;
    }
    GetModifierIncomingPhysicalDamageConstant(event: ModifierAttackEvent): number {
        return this.isSpellBarrier() ? 0 : this.handleBarrierAbsorb(event, DamageTypes.PHYSICAL);
    }
}

/**
 * Event-sleeping singleton all-damage barrier base for `modifier_ot_tw_cheese_shield_blessing` (`items_d.ts`),
 * sleeping via `StartIntervalThink(-1)` whenever `curStack >= maxShield` and waking automatically when damaged.
 */
export abstract class OtRegenBarrierModifierBase extends UnitAmountModifier {
    protected regenResumeAt = 0;
    protected maxShieldCached = 0;
    protected barrierThinking = false;

    protected shouldIgnoreHpLossFlags(): boolean {
        return false;
    }
    IsHidden(): boolean {
        return false;
    }
    IsBuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    IsPermanent(): boolean {
        return true;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
    }
    protected regenPerSecCached = 0;
    protected abstract snapshotBarrier(parent: CDOTA_BaseNPC): void;

    protected abstract getDamageDelaySec(
        attacker: CDOTA_BaseNPC | undefined,
        parent: CDOTA_BaseNPC,
        damageFlags: number,
    ): number;

    protected syncCheeseSoA(
        p: CDOTA_BaseNPC | undefined,
        curStack: number,
        maxShield: number,
        resumeAt: number,
    ): void {
        if (!IS_SRV || p === undefined || p.IsNull()) return;
        const deficit = math.max(0, maxShield - curStack);
        setUnitCheeseShieldSoA(p, deficit, deficit > 0 ? resumeAt : 0);
    }
    protected wakeBarrierThink(): void {
        if (IS_SRV && !this.barrierThinking && this.regenPerSecCached > 0) {
            this.barrierThinking = true;
            // Stop waking for every quarter-second of the damage lockout.
            const wait = this.regenResumeAt - GameRules.GetGameTime();
            this.StartIntervalThink(math.max(1, math.ceil(wait / 0.25)) * 0.25);
        }
    }
    protected sleepBarrierThink(): void {
        if (IS_SRV && this.barrierThinking) {
            this.barrierThinking = false;
            this.StartIntervalThink(-1);
        }
    }
    // Called at acquisition and after the committed build has settled.
    public commitBarrier(_preservePracticeDeficit = false): void {
        if (!IS_SRV) return;
        const p = this.GetParent();
        if (!p || p.IsNull() || isWeakIllusion(p)) return;
        C.permanentPotencyDepth = (C.permanentPotencyDepth ?? 0) + 1;
        this.snapshotBarrier(p);
        C.permanentPotencyDepth = math.max(0, (C.permanentPotencyDepth ?? 1) - 1);
        this.regenResumeAt = 0;
        this.setAmount(this.maxShieldCached, this.maxShieldCached);
        this.sleepBarrierThink();
        setUnitCheeseShieldSoA(p, 0, 0);
    }
    public rebindHubSubscriptions(_forcePrimary = false): void {
        if (!IS_SRV) return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || isWeakIllusion(p)) {
            this.setAmount(0, 0);
            this.sleepBarrierThink();
            setUnitCheeseShieldSoA(p, 0, 0);
            return;
        }
        const hub = getItemEventHub();
        hub?.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onBarrierCarrierDamaged, true);
        const maxS = this.maxShieldCached;
        if (this.amount > maxS) this.setAmount(maxS);
        const inCombat = p.IsAlive() && hub !== undefined && hub.isUnitInActiveCombat(p);
        if (!inCombat) {
            this.regenResumeAt = 0;
            if (this.amount !== maxS) {
                this.setAmount(maxS);
            }
            this.sleepBarrierThink();
            setUnitCheeseShieldSoA(p, 0, 0);
        } else if (this.amount < maxS) {
            this.wakeBarrierThink();
            this.syncCheeseSoA(p, this.amount, maxS, this.regenResumeAt ?? 0);
        } else {
            this.sleepBarrierThink();
            setUnitCheeseShieldSoA(p, 0, 0);
        }
    }
    OnCreated(_params: object): void {
        if (!IS_SRV) return;
        super.OnCreated();
        this.commitBarrier(false);
        this.rebindHubSubscriptions();
    }
    OnRefresh(_params: object): void {
        if (!IS_SRV) return;
        if ((globalThis as { __otCombatActive?: boolean }).__otCombatActive !== true) {
            this.commitBarrier(false);
        }
        this.rebindHubSubscriptions();
    }
    OnDestroy(): void {
        super.OnDestroy();
        if (!IS_SRV) return;
        this.sleepBarrierThink();
        const p = this.GetParent();
        setUnitCheeseShieldSoA(p, 0, 0);
        getItemEventHub()?.unsubscribeMod(p, this);
    }
    private onBarrierCarrierDamaged(params: ModifierInstanceEvent): void {
        if (!IS_SRV || params === undefined) return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || (params.damage ?? 0) <= 0) return;
        const delay = this.getDamageDelaySec(params.attacker, p, params.damage_flags ?? 0);
        if (delay > 0) {
            this.regenResumeAt = GameRules.GetGameTime() + delay;
        }
        const maxS = this.maxShieldCached;
        const cur = this.amount;
        this.syncCheeseSoA(p, cur, maxS, this.regenResumeAt ?? 0);
        if (cur < maxS) {
            this.wakeBarrierThink();
        }
    }
    OnIntervalThink(): void {
        if (!IS_SRV) return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || !p.IsAlive() || isWeakIllusion(p)) {
            this.sleepBarrierThink();
            setUnitCheeseShieldSoA(p, 0, 0);
            return;
        }
        const maxS = this.maxShieldCached;
        const cur = this.amount;
        const hub = getItemEventHub();
        if (hub !== undefined && !hub.isUnitInActiveCombat(p)) {
            if (cur !== maxS) {
                this.setAmount(maxS);
            }
            this.sleepBarrierThink();
            setUnitCheeseShieldSoA(p, 0, 0);
            return;
        }
        if (cur >= maxS) {
            if (cur > maxS) {
                this.setAmount(maxS);
            }
            this.sleepBarrierThink();
            setUnitCheeseShieldSoA(p, 0, 0);
            return;
        }
        const remaining = this.regenResumeAt - GameRules.GetGameTime();
        if (remaining > 0) {
            this.StartIntervalThink(math.ceil(remaining / 0.25) * 0.25);
            return;
        }
        const step = this.regenPerSecCached * 0.25;
        const next = math.min(maxS, cur + step);
        this.setAmount(next);
        if (next >= maxS) this.sleepBarrierThink();
        else this.StartIntervalThink(0.25);
        this.syncCheeseSoA(p, next, maxS, this.regenResumeAt);
    }
    DeclareFunctions(): ModifierFunction[] {
        return (C.cheeseTooltipFuncs ??= [
            ModifierFunction.INCOMING_DAMAGE_CONSTANT,
            ModifierFunction.TOOLTIP,
            ModifierFunction.TOOLTIP2,
        ]);
    }
    OnTooltip(): number {
        return math.max(0, this.amount);
    }
    OnTooltip2(): number {
        return this.maximumAmount;
    }
    GetModifierIncomingDamageConstant(event: ModifierAttackEvent): number {
        const cur = math.max(0, this.amount);
        if (!IS_SRV) {
            if (cur <= 0) return 0;
            const ev = event as (ModifierAttackEvent & { report_max?: boolean | number }) | undefined;
            if (ev !== undefined && ev.report_max) {
                return math.max(cur, this.maximumAmount);
            }
            return cur;
        }
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || isWeakIllusion(p)) return 0;
        const dmg = event !== undefined ? (event.damage ?? 0) : 0;
        const flags = event !== undefined ? (event.damage_flags ?? 0) : 0;
        if (cur <= 0 || dmg <= 0 || (this.shouldIgnoreHpLossFlags() && (flags & DamageFlag.HPLOSS) !== 0)) {
            return 0;
        }
        const delay = this.getDamageDelaySec(event !== undefined ? event.attacker : undefined, p, flags);
        if (delay > 0) {
            this.regenResumeAt = GameRules.GetGameTime() + delay;
        }
        const absorbed = math.min(cur, dmg);
        const nextStack = cur - absorbed;
        this.setAmount(nextStack);
        const maxS = this.maxShieldCached;
        this.syncCheeseSoA(p, nextStack, maxS, this.regenResumeAt ?? 0);
        if (nextStack < maxS) {
            this.wakeBarrierThink();
        }
        return -absorbed;
    }
}

interface PulseModifier extends CDOTA_Buff {
    commitPulseStats(): void;
}

/** Recommit after native recalculation even for a build with identical potency.
 * The bottle supplies mana regeneration used by Heart's recovery counter. */
export function commitBuildEffects(unit: CDOTA_BaseNPC, refillCheese = true): void {
    if (!IS_SRV || unit.IsNull()) return;
    C.permanentPotencyDepth = (C.permanentPotencyDepth ?? 0) + 1;
    const bottle = unit.FindModifierByName("modifier_ot_tw_magic_bottle_passive") as PulseModifier | undefined;
    if (bottle && !bottle.IsNull()) bottle.commitPulseStats();
    const heart = unit.FindModifierByName("modifier_ot_tw_heart_passive") as PulseModifier | undefined;
    if (heart && !heart.IsNull()) heart.commitPulseStats();
    const boots = unit.FindModifierByName("modifier_ot_tw_sabatons_passive") as PulseModifier | undefined;
    if (boots && !boots.IsNull()) boots.commitPulseStats();
    unit.FindModifierByName("modifier_ot_tw_seed_of_growth_blessing")?.ForceRefresh();
    if (refillCheese) {
        const mod = unit.FindModifierByName("modifier_ot_tw_cheese_shield_blessing") as OtRegenBarrierModifierBase | undefined;
        if (mod && !mod.IsNull()) mod.commitBarrier(false);
    }
    C.permanentPotencyDepth = math.max(0, (C.permanentPotencyDepth ?? 1) - 1);
}

/** Refresh enemy aura effects after a potency change without touching another
 * carrier's modifiers or reapplying a dispelled effect. */
function refreshAuraChildren(source: OtItemAuraPassiveBase): void {
    const p = source.GetParent();
    const ab = source.GetAbility();
    const auraModName = source.GetModifierAura();
    if (p === undefined || p.IsNull() || ab === undefined || ab.IsNull() || auraModName === "") return;
    const rad = source.GetAuraRadius() + 128;
    const units = FindUnitsInRadius(
        p.GetTeamNumber(),
        p.GetAbsOrigin(),
        undefined,
        rad,
        source.GetAuraSearchTeam(),
        source.GetAuraSearchType(),
        UnitTargetFlags.INVULNERABLE + UnitTargetFlags.MAGIC_IMMUNE_ENEMIES,
        FindOrder.ANY,
        false,
    );
    for (let i = 0; i < units.length; i++) {
        const u = units[i];
        if (u === undefined || u.IsNull()) continue;
        const child = u.FindModifierByName(auraModName);
        if (
            child !== undefined &&
            !child.IsNull() &&
            child.GetAbility() === ab &&
            typeof child.ForceRefresh === "function"
        ) {
            child.ForceRefresh();
        }
    }
}

/** Equipped items use spatial auras only for effects applied to enemies. */
export abstract class OtItemAuraPassiveBase extends OtItemPassiveBase {
    protected auraRadius?: number;

    protected getDefaultAuraRadius(): number {
        return 0;
    }
    protected getAuraRadiusKey(): string {
        return "aura_radius";
    }
    protected suppressAuraOnIllusions(): boolean {
        return false;
    }
    protected cacheSpecials(): void {
        this.auraRadius = math.max(
            0,
            ivAllowZero(this.GetAbility(), this.getAuraRadiusKey(), this.getDefaultAuraRadius(), true),
        );
    }
    protected isExtraAuraSuppressed(_parent: CDOTA_BaseNPC): boolean {
        return false;
    }
    protected isAuraSuppressed(): boolean {
        if (!this.isPrimaryFast()) return true;
        const p = this.GetParent();
        if (p === undefined || p.IsNull()) return true;
        if (typeof p.IsAlive === "function" && !p.IsAlive()) return true;
        if (this.suppressAuraOnIllusions() && isWeakIllusion(p)) return true;
        if (this.isExtraAuraSuppressed(p)) return true;
        if (IS_SRV && hasEntFlag(p, TwUnitFlag.STANDBY_OR_OUT_MASK)) return true;
        return false;
    }
    override OnRefresh(params: object): void {
        super.OnRefresh(params);
        if (!IS_SRV || this.isAuraSuppressed()) return;
        refreshAuraChildren(this);
    }
    IsAura(): boolean {
        return true;
    }
    GetAuraRadius(): number {
        if (this.isAuraSuppressed()) return 0;
        if (this.auraRadius === undefined) {
            this.cacheSpecials();
        }
        return this.auraRadius ?? this.getDefaultAuraRadius();
    }
    GetAuraEntityReject(_entity: CDOTA_BaseNPC): boolean {
        return IS_SRV ? this.isAuraSuppressed() : false;
    }
    GetAuraSearchTeam(): UnitTargetTeam {
        return UnitTargetTeam.ENEMY;
    }
    GetAuraSearchType(): UnitTargetType {
        return UnitTargetType.HERO + UnitTargetType.BASIC;
    }
    abstract GetModifierAura(): string;
}

/** Primary-gated `subscribeAnyDeath` passive base for permanent kill-stacking items. */
export abstract class OtKillStackPassiveBase extends OtItemPassiveBase {
    protected perKillVal = 0;
    protected capKillVal = 0;

    protected abstract getKillStackModName(): string;

    protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: LazyItemEventHub): void {
        if (!parent.IsIllusion()) {
            hub.subscribeAnyDeath(parent, this, this.onCarrierAnyDeath);
        }
    }
    protected isExtraKillEligible(_carrier: CDOTA_BaseNPC, _deadUnit: CDOTA_BaseNPC): boolean {
        return true;
    }
    private onCarrierAnyDeath(deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined): void {
        if (!IS_SRV || !this.isPrimary) return;
        const p = this.GetParent();
        if (
            p === undefined ||
            !isKillCreditedToCarrier(p, deadUnit, killer) ||
            !this.isExtraKillEligible(p, deadUnit)
        ) {
            return;
        }
        awardKillStackModifier(p, this.GetAbility(), this.getKillStackModName(), this.perKillVal, this.capKillVal);
    }
}

/** Visible permanent kill-stack counter buff (`K&S`, `Vladmir`/`Ristul`, `Assault`, `Desolator`, `Y&K`). */
export abstract class OtKillStackCounterBase extends BaseModifier {
    protected perStackCached?: number;
    protected capCached?: number;

    protected abstract getPerStackKey(): string;
    protected abstract getCapKey(): string;

    IsHidden(): boolean {
        return this.GetStackCount() <= 0;
    }
    IsDebuff(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    IsPermanent(): boolean {
        return true;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
    }
    protected cacheCounterSpecials(): void {
        const ab = this.GetAbility();
        this.perStackCached = ivAllowZero(ab, this.getPerStackKey(), 0, true);
        this.capCached = ivAllowZero(ab, this.getCapKey(), 0, true);
    }
    OnCreated(_params: object): void {
        this.cacheCounterSpecials();
    }
    OnRefresh(_params: object): void {
        this.cacheCounterSpecials();
    }
    protected computeKillStackBonus(): number {
        if (this.perStackCached === undefined || this.capCached === undefined) {
            this.cacheCounterSpecials();
        }
        return math.min(
            this.capCached ?? 0,
            this.GetStackCount() * (this.perStackCached ?? 0),
        );
    }
    OnTooltip(): number {
        if (!IS_SRV) {
            this.cacheCounterSpecials();
        }
        return this.computeKillStackBonus();
    }
}

/** Permanent charges affect an action, never a live health, mana or armor property. */
export abstract class OtKillStackCastCounter extends OtKillStackCounterBase {
    protected abstract onChargedCast(p: CDOTA_BaseNPC, cast: CDOTABaseAbility, pct: number): void;
    OnCreated(params: object): void {
        super.OnCreated(params);
        if (IS_SRV) getItemEventHub()?.subscribeSource(this.GetParent(), "ON_ABILITY_FULLY_CAST", this, this.onCast, true);
    }
    OnDestroy(): void {
        if (IS_SRV) getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
    private onCast(event: ModifierAbilityEvent): void {
        const p = this.GetParent();
        const cast = event.ability;
        if (event.unit !== p || !p.IsAlive() || p.IsMuted() || p.PassivesDisabled() || isWeakIllusion(p) ||
            cast === undefined || cast.IsNull() || cast.IsItem() || cast.IsToggle() || cast.IsPassive() ||
            !isEquippedItemActiveUnmuted(p, this.GetAbility())) return;
        this.onChargedCast(p, cast, this.computeKillStackBonus());
    }
    DeclareFunctions(): ModifierFunction[] { return [ModifierFunction.TOOLTIP]; }
}

/**
 * Companion hook modifier base for `pak01` C++ items (`Desolator`, `Y&K`, `Battle Fury`, `Harpoon`, `Hydra's Breath`, etc.).
 * Caches `this.cachedItem` when synced via `__otSyncPakItemHooks` to avoid inventory scans on hits.
 */
export abstract class OtPakItemHookBase extends BaseModifier {
    protected cachedItem?: CDOTA_Item;

    protected abstract getPakItemName(): string;

    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    IsPermanent(): boolean {
        return true;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
    }
    protected cachePakItemSpecials(_item: CDOTA_Item): void {}
    protected bindPakHubSubscriptions(_parent: CDOTA_BaseNPC, _hub: LazyItemEventHub): void {}

    private cachePermanentPakSpecials(item: CDOTA_Item): void {
        C.permanentPotencyDepth = (C.permanentPotencyDepth ?? 0) + 1;
        this.cachePakItemSpecials(item);
        C.permanentPotencyDepth = math.max(0, (C.permanentPotencyDepth ?? 1) - 1);
    }
    public setSyncedPakItem(item: CDOTA_Item | undefined): void {
        this.cachedItem = item;
        if (item !== undefined && !item.IsNull()) {
            this.cachePermanentPakSpecials(item);
        }
    }
    protected resolveActivePakItem(parent: CDOTA_BaseNPC | undefined): CDOTA_Item | undefined {
        if (!IS_SRV || parent === undefined || parent.IsNull()) return undefined;
        const cached = this.cachedItem;
        if (cached !== undefined && !cached.IsNull() && cached.GetCaster() === parent) {
            const slot = typeof cached.GetItemSlot === "function" ? (cached.GetItemSlot() as number) : 0;
            const slotOk = (slot >= 0 && slot <= 8) || slot === 15 || slot === 16;
            if (slotOk && !isEquipmentMuted(cached, parent, slot)) {
                return cached;
            }
        }
        const found = findActiveSlotPakItem(parent, this.getPakItemName());
        this.setSyncedPakItem(found);
        return found;
    }
    protected isStillEquippedInActiveSlot(parent: CDOTA_BaseNPC | undefined): boolean {
        return hasEquippedPakItemInActiveSlot(parent, this.getPakItemName());
    }
    public rebindHubSubscriptions(): void {
        if (!IS_SRV) return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull()) return;
        const ab = this.GetAbility() as CDOTA_Item | undefined;
        if (ab !== undefined && !ab.IsNull()) {
            this.setSyncedPakItem(ab);
        } else {
            this.resolveActivePakItem(p);
        }
        const hub = getItemEventHub();
        if (hub !== undefined && !isWeakIllusion(p)) {
            this.bindPakHubSubscriptions(p, hub);
        }
    }
    OnCreated(_params: object): void {
        const ab = this.GetAbility() as CDOTA_Item | undefined;
        if (ab !== undefined && !ab.IsNull()) {
            this.cachePermanentPakSpecials(ab);
        }
        if (IS_SRV) {
            this.rebindHubSubscriptions();
        }
    }
    OnRefresh(_params: object): void {
        const ab = this.GetAbility() as CDOTA_Item | undefined;
        if (ab !== undefined && !ab.IsNull()) {
            this.cachePermanentPakSpecials(ab);
        }
        if (IS_SRV) {
            this.rebindHubSubscriptions();
        }
    }
    OnDestroy(): void {
        this.cachedItem = undefined;
        if (IS_SRV) {
            getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }
}

/** An active or proc can arm one additional physical strike, consumed on a valid hit. */
export abstract class OtItemHitWindow extends BaseModifier {
    private damage?: number;
    protected abstract strikeKey(): string;
    protected bonusStrike?(_attacker: CDOTA_BaseNPC, _target: CDOTA_BaseNPC): number;
    OnCreated(): void {
        this.OnRefresh();
        if (IS_SRV) getItemEventHub()?.subscribeSource(this.GetParent(), "ON_ATTACK_LANDED", this, this.onHit, true);
    }
    OnRefresh(): void {
        this.damage = ivAllowZero(this.GetAbility(), this.strikeKey());
    }
    OnDestroy(): void {
        if (IS_SRV) getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
    private onHit(event: ModifierAttackEvent): void {
        const p = this.GetParent();
        const target = event.target;
        if (event.attacker !== p || !p.IsAlive() || isWeakIllusion(p) || !isEligibleCombatRecipient(target) ||
            target.IsBuilding() || target.IsOther() || target.GetTeamNumber() === p.GetTeamNumber()) return;
        const base = this.damage;
        if (base === undefined) return;
        this.damage = undefined;
        const amount = base + (this.bonusStrike !== undefined ? this.bonusStrike(p, target) : 0);
        dealEchoItemDamage(p, target, this.GetAbility(), amount, DamageTypes.PHYSICAL);
        this.Destroy();
    }
    DeclareFunctions(): ModifierFunction[] { return [ModifierFunction.TOOLTIP]; }
    OnTooltip(): number { return this.damage ?? 0; }
}

function registerSwiftBlinkModifiers(): void {
    interface SwiftBlinkBuffParams {
        agi?: number;
        ms?: number;
    }

    interface SwiftBlinkBuffTx {
        agi: number;
        ms: number;
    }

    @registerModifier("items/ot_timewarped_common.lua", "modifier_ot_swift_blink_buff")
    class modifier_ot_swift_blink_buff extends BaseModifier {
        private appliedAgi = 0;
        private bonusMs = 0;
        private txSynced = false;
        private readonly txScratch: SwiftBlinkBuffTx = { agi: 0, ms: 0 };

        IsHidden(): boolean {
            return false;
        }
        IsBuff(): boolean {
            return true;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return true;
        }
        RemoveOnDeath(): boolean {
            return true;
        }
        GetTexture(): string {
            return "item_swift_blink";
        }
        GetEffectName(): string {
            return "particles/items3_fx/blink_swift_buff.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        private applySwiftBlinkState(params: SwiftBlinkBuffParams | undefined, isCreate: boolean): void {
            if (!IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            const rawAgi =
                params !== undefined && typeof params.agi === "number"
                    ? math.max(0, params.agi)
                    : math.max(0, scaledItemValue(p, "item_swift_blink", "swift_bonus_agi", 45));
            const nextMs =
                params !== undefined && typeof params.ms === "number"
                    ? math.max(0, params.ms)
                    : math.max(0, scaledItemValue(p, "item_swift_blink", "swift_bonus_movement", 40));
            const heroOrBear = isHeroOrSpiritBear(p);
            const nextAgi = heroOrBear ? rawAgi : 0;
            const agiChanged = nextAgi !== this.appliedAgi;
            const msChanged = nextMs !== this.bonusMs;
            this.appliedAgi = nextAgi;
            this.bonusMs = nextMs;
            let ledgerChanged = false;
            if (heroOrBear) {
                ledgerChanged = setTempAttrSource(p, "item_swift_blink_agi", 0, nextAgi, 0);
            }
            if (isCreate || !this.txSynced || agiChanged || msChanged) {
                this.txSynced = true;
                this.SendBuffRefreshToClients();
            }
            if (heroOrBear && (agiChanged || ledgerChanged) && p.IsAlive() && typeof p.CalculateStatBonus === "function") {
                p.CalculateStatBonus(true);
            }
        }
        OnCreated(params: SwiftBlinkBuffParams): void {
            if (IS_SRV) {
                this.SetHasCustomTransmitterData(true);
                this.applySwiftBlinkState(params, true);
            }
        }
        OnRefresh(params: SwiftBlinkBuffParams): void {
            if (IS_SRV) {
                this.applySwiftBlinkState(params, false);
            }
        }
        OnDestroy(): void {
            if (!IS_SRV) return;
            const p = this.GetParent();
            const hadAgi = this.appliedAgi !== 0;
            this.appliedAgi = 0;
            this.bonusMs = 0;
            if (p === undefined || p.IsNull()) return;
            const cleared = clearTempAttrSource(p, "item_swift_blink_agi");
            if ((hadAgi || cleared) && isHeroOrSpiritBear(p) && p.IsAlive() && typeof p.CalculateStatBonus === "function") {
                p.CalculateStatBonus(true);
            }
        }
        AddCustomTransmitterData(): SwiftBlinkBuffTx {
            this.txScratch.agi = this.appliedAgi;
            this.txScratch.ms = this.bonusMs;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data: Partial<SwiftBlinkBuffTx> | undefined): void {
            if (data !== undefined) {
                const u = unpackNumbers(data);
                this.appliedAgi = u.agi ?? 0;
                this.bonusMs = u.ms ?? 0;
            }
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (C.swiftBlinkBuffStates ??= {
                [ModifierState.NO_UNIT_COLLISION]: true,
            });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (C.swiftBlinkBuffFuncs ??= [
                ModifierFunction.STATS_AGILITY_BONUS,
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierBonusStats_Agility(): number {
            return this.appliedAgi;
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return this.bonusMs;
        }
        OnTooltip(): number {
            return this.appliedAgi;
        }
    }

    @registerModifier("items/ot_timewarped_common.lua", "modifier_ot_pak_swift_blink_hook")
    class modifier_ot_pak_swift_blink_hook extends OtPakItemHookBase {
        protected getPakItemName(): string {
            return "item_swift_blink";
        }
        protected cachePakItemSpecials(_item: CDOTA_Item): void {}
        protected bindPakHubSubscriptions(parent: CDOTA_BaseNPC, hub: LazyItemEventHub): void {
            hub.subscribeSource(parent, "ON_ABILITY_FULLY_CAST", this, this.onSwiftBlinkCast, true);
        }
        private onSwiftBlinkCast(event: ModifierAbilityEvent): void {
            if (!IS_SRV || event === undefined) return;
            const p = this.GetParent();
            const ab = event.ability;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                ab === undefined ||
                ab.IsNull() ||
                event.unit !== p ||
                ab.GetAbilityName() !== "item_swift_blink"
            ) {
                return;
            }
            p.RemoveModifierByName("modifier_item_swift_blink_buff");
            // Clear prior Swift Blink temp Agility before pricing so Refresher/Ex Machina recasts never self-amplify duration.
            clearTempAttrSource(p, "item_swift_blink_agi");
            const dur = scaledItemValue(p, "item_swift_blink", "duration", 6);
            const bonusAgi = math.max(0, scaledItemValue(p, "item_swift_blink", "swift_bonus_agi", 45));
            const bonusMs = math.max(0, scaledItemValue(p, "item_swift_blink", "swift_bonus_movement", 40));
            if (dur <= 0) return;
            p.AddNewModifier(p, ab, "modifier_ot_swift_blink_buff", {
                duration: dur,
                agi: bonusAgi,
                ms: bonusMs,
            });
        }
    }

    if (IS_SRV) {
        registerPakItemHookSpecs([{ itemName: "item_swift_blink", modName: "modifier_ot_pak_swift_blink_hook" }]);
    }
}
registerSwiftBlinkModifiers();

/**
 * Parameterized `@both` trait driver for `pak01` items without bespoke hooks
 * (`1.25` Hurricane Pike, `1.26` Overwhelming Blink, etc.).
 */
@registerModifier("items/ot_timewarped_common.lua", "modifier_ot_pak_trait_driver")
export class modifier_ot_pak_trait_driver extends BaseModifier {
    private cachedItem?: CDOTA_Item;
    private itemName = "";
    private traitSpec?: ItemTraitSpec;
    private traitSpecResolved = false;
    private cachedPriority?: ModifierPriority;
    private cachedCheckStates?: Partial<Record<ModifierState, boolean>>;
    private hpRegenAmp = 0;
    private mpRegenAmp = 0;
    private pureAtkHits = 0;
    private pureHitCount = 0;
    private pureRecordRing?: number[];
    private pureRecordCursor = 0;
    private landingRecStack?: number[];
    private landingDepth = 0;
    private lastPureFxRecord = -1;
    private appliedLsEnt?: CDOTA_BaseNPC;

    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    IsPermanent(): boolean {
        return true;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    GetAttributes(): ModifierAttribute {
        return (
            ModifierAttribute.MULTIPLE +
            ModifierAttribute.PERMANENT +
            ModifierAttribute.IGNORE_INVULNERABLE
        );
    }
    private resetPureRecords(): void {
        this.pureHitCount = 0;
        this.pureRecordCursor = 0;
        this.landingDepth = 0;
        this.lastPureFxRecord = -1;
        const ring = this.pureRecordRing;
        if (ring !== undefined) {
            for (let i = 0; i < 16; i++) {
                ring[i] = -1;
            }
        }
        const stk = this.landingRecStack;
        if (stk !== undefined) {
            for (let i = 0; i < 16; i++) {
                stk[i] = -1;
            }
        }
    }
    private tagPureRecord(rec: number): void {
        let ring = this.pureRecordRing;
        if (ring === undefined) {
            ring = [-1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1];
            this.pureRecordRing = ring;
        }
        ring[this.pureRecordCursor] = rec;
        this.pureRecordCursor = (this.pureRecordCursor + 1) % 16;
    }
    private hasPureRecord(rec: number): boolean {
        const ring = this.pureRecordRing;
        if (ring === undefined) return false;
        for (let i = 0; i < 16; i++) {
            if (ring[i] === rec) return true;
        }
        return false;
    }
    private clearPureRecord(rec: number): void {
        const ring = this.pureRecordRing;
        if (ring === undefined) return;
        for (let i = 0; i < 16; i++) {
            if (ring[i] === rec) {
                ring[i] = -1;
            }
        }
    }
    private pushLandingRecord(rec: number): void {
        let stk = this.landingRecStack;
        if (stk === undefined) {
            stk = [-1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1];
            this.landingRecStack = stk;
        }
        if (this.landingDepth >= 16) {
            for (let i = 0; i < 15; i++) {
                stk[i] = stk[i + 1];
            }
            this.landingDepth = 15;
        }
        stk[this.landingDepth] = rec;
        this.landingDepth += 1;
    }
    private popLandingRecord(rec: number): void {
        const stk = this.landingRecStack;
        const depth = this.landingDepth;
        if (stk === undefined || depth <= 0) return;
        for (let i = depth - 1; i >= 0; i--) {
            if (stk[i] === rec) {
                for (let j = i; j < depth - 1; j++) {
                    stk[j] = stk[j + 1];
                }
                stk[depth - 1] = -1;
                this.landingDepth = depth - 1;
                return;
            }
        }
    }
    private resolveActiveDriverItem(parent: CDOTA_BaseNPC): CDOTA_Item | undefined {
        const cached = this.cachedItem;
        if (cached !== undefined && !cached.IsNull() && cached.GetCaster() === parent) {
            const slot = typeof cached.GetItemSlot === "function" ? (cached.GetItemSlot() as number) : 0;
            const slotOk = (slot >= 0 && slot <= 8) || slot === 15 || slot === 16;
            if (slotOk && !isEquipmentMuted(cached, parent, slot)) {
                return cached;
            }
        }
        if (this.itemName === "") return undefined;
        const found = findActiveSlotPakItem(parent, this.itemName);
        this.cachedItem = found;
        return found;
    }
    private resolveDriverSpec(): ItemTraitSpec | undefined {
        if (!this.traitSpecResolved) {
            const ab = this.GetAbility();
            if (ab !== undefined && !ab.IsNull()) {
                this.itemName = ab.GetAbilityName();
                this.traitSpec = getItemTraitSpec(this.itemName);
                this.traitSpecResolved = true;
            }
        }
        return this.traitSpec;
    }
    private cacheDriverSpecials(item: CDOTA_Item | undefined): void {
        if (item !== undefined && !item.IsNull()) {
            this.itemName = item.GetAbilityName();
            this.traitSpec = getItemTraitSpec(this.itemName);
            this.traitSpecResolved = true;
        }
        const spec = this.resolveDriverSpec();
        this.cachedPriority = spec?.breakImmune
            ? ModifierPriority.SUPER_ULTRA
            : spec?.pureAtkHitsKey !== undefined
              ? ModifierPriority.HIGH
              : ModifierPriority.NORMAL;
        this.cachedCheckStates =
            spec !== undefined && (spec.cannotMiss || spec.breakImmune)
                ? TH.mergeStates(`pakdrv|${this.itemName}|s`, EMPTY_MOD_STATES, spec)
                : EMPTY_MOD_STATES;
        this.hpRegenAmp = spec?.hpRegenAmpKey !== undefined ? ivAllowZero(item, spec.hpRegenAmpKey, 0, true) : 0;
        this.mpRegenAmp = spec?.mpRegenAmpKey !== undefined ? ivAllowZero(item, spec.mpRegenAmpKey, 0, true) : 0;
        this.pureAtkHits =
            spec?.pureAtkHitsKey !== undefined ? math.floor(ivAllowZero(item, spec.pureAtkHitsKey, 0, true)) : 0;
    }
    public setSyncedPakItem(item: CDOTA_Item | undefined): void {
        this.cachedItem = item;
        this.cacheDriverSpecials(item);
        if (IS_SRV) {
            this.rebindHubSubscriptions();
        }
    }
    public rebindHubSubscriptions(): void {
        if (!IS_SRV) return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull()) return;
        const item = this.cachedItem ?? (this.GetAbility() as CDOTA_Item | undefined);
        this.cacheDriverSpecials(item);
        const spec = this.resolveDriverSpec();
        const active = !isWeakIllusion(p);

        const wantAtkLs = active && spec?.attackLifestealKey !== undefined ? math.max(0, ivAllowZero(item, spec.attackLifestealKey, 0, true)) : 0;
        const wantSpellLs = active && spec?.spellLifestealKey !== undefined ? math.max(0, ivAllowZero(item, spec.spellLifestealKey, 0, true)) : 0;
        if (wantAtkLs > 0 || wantSpellLs > 0 || this.appliedLsEnt) {
            setUnitLifesteal(p, this, wantAtkLs, wantSpellLs);
            this.appliedLsEnt = wantAtkLs > 0 || wantSpellLs > 0 ? p : undefined;
        }

        const hub = getItemEventHub();
        hub?.unsubscribeMod(p, this);
        if (active && hub !== undefined) {
            if (this.itemName === "item_overwhelming_blink") {
                hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onPakDriverAbilityCast, true);
            }
        }
    }
    OnCreated(_params: object): void {
        this.resetPureRecords();
        const ab = this.GetAbility() as CDOTA_Item | undefined;
        this.cacheDriverSpecials(ab);
        if (IS_SRV) {
            this.rebindHubSubscriptions();
        }
    }
    OnRefresh(_params: object): void {
        const ab = this.GetAbility() as CDOTA_Item | undefined;
        this.cacheDriverSpecials(ab);
        if (IS_SRV) {
            this.rebindHubSubscriptions();
        }
    }
    OnDestroy(): void {
        if (!IS_SRV) return;
        const p = this.GetParent();
        const target = p !== undefined && !p.IsNull() ? p : this.appliedLsEnt;
        if (this.appliedLsEnt) setUnitLifesteal(target, this, 0, 0);
        this.appliedLsEnt = undefined;
        this.resetPureRecords();
        getItemEventHub()?.unsubscribeMod(p, this);
        this.cachedItem = undefined;
    }
    private onPakDriverAbilityCast(event: ModifierAbilityEvent): void {
        if (!IS_SRV || event === undefined) return;
        const p = this.GetParent();
        const ab = event.ability;
        if (p === undefined || p.IsNull() || ab === undefined || ab.IsNull()) return;
        const nm = ab.GetAbilityName();
        if (event.unit !== p || !p.IsAlive()) return;
        if (nm === "item_overwhelming_blink" && this.itemName === "item_overwhelming_blink") {
            p.Heal(safeGetUnitAttr(p, "str") * ivAllowZero(ab, "bonus_str_pct") * 0.01, ab);
        }
    }
    OnAttack(event: ModifierAttackEvent): void {
        if (!IS_SRV || this.pureAtkHits <= 0 || event === undefined) return;
        const rec = event.record;
        if (rec === undefined) return;
        const p = this.GetParent();
        if (
            p === undefined ||
            p.IsNull() ||
            event.attacker !== p ||
            isWeakIllusion(p) ||
            p.PassivesDisabled()
        ) {
            return;
        }
        const tgt = event.target;
        if (
            tgt === undefined ||
            tgt.IsNull() ||
            !tgt.IsAlive() ||
            tgt.IsBuilding() ||
            tgt.IsOther() ||
            tgt.GetTeamNumber() === p.GetTeamNumber()
        ) {
            return;
        }
        if (this.resolveActiveDriverItem(p) === undefined) {
            if (!p.IsMuted() && (this.itemName === "" || !hasEquippedPakItemInActiveSlot(p, this.itemName))) {
                this.Destroy();
            }
            return;
        }
        this.pureHitCount += 1;
        if (this.pureHitCount >= this.pureAtkHits) {
            this.pureHitCount = 0;
            this.tagPureRecord(rec);
        }
    }
    OnAttackLanded(event: ModifierAttackEvent): void {
        if (!IS_SRV || this.pureAtkHits <= 0 || event === undefined) return;
        const rec = event.record;
        if (rec === undefined) return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || event.attacker !== p) return;
        this.pushLandingRecord(rec);
        if (rec === this.lastPureFxRecord || !this.hasPureRecord(rec)) {
            return;
        }
        if (isWeakIllusion(p) || p.PassivesDisabled() || this.resolveActiveDriverItem(p) === undefined) {
            return;
        }
        const tgt = event.target;
        if (
            tgt === undefined ||
            tgt.IsNull() ||
            tgt.IsBuilding() ||
            tgt.IsOther() ||
            tgt.GetTeamNumber() === p.GetTeamNumber()
        ) {
            return;
        }
        this.lastPureFxRecord = rec;
        emitItemSound("Hero_Enchantress.ImpetusDamage", tgt);
        if (!allowImpactFx(0)) return;
        const pfx = ParticleManager.CreateParticle(
            "particles/econ/items/enchantress/enchantress_virgas/ench_impetus_virgas.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            tgt,
        );
        destroyTimedParticle(pfx, 0.45);
    }
    OnDamageCalculated(event: ModifierAttackEvent): void {
        if (!IS_SRV || this.pureAtkHits <= 0 || event === undefined || event.record === undefined) return;
        if (event.attacker !== undefined && event.attacker !== this.GetParent()) return;
        this.popLandingRecord(event.record);
    }
    OnAttackRecordDestroy(event: ModifierAttackEvent): void {
        if (!IS_SRV || this.pureAtkHits <= 0 || event === undefined || event.record === undefined) return;
        if (event.attacker !== undefined && event.attacker !== this.GetParent()) return;
        this.popLandingRecord(event.record);
        this.clearPureRecord(event.record);
    }
    GetPriority(): ModifierPriority {
        let prio = this.cachedPriority;
        if (prio === undefined) {
            const spec = this.resolveDriverSpec();
            prio = spec?.breakImmune
                ? ModifierPriority.SUPER_ULTRA
                : spec?.pureAtkHitsKey !== undefined
                  ? ModifierPriority.HIGH
                  : ModifierPriority.NORMAL;
            if (this.traitSpecResolved) {
                this.cachedPriority = prio;
            }
        }
        return prio;
    }
    DeclareFunctions(): ModifierFunction[] {
        const spec = this.resolveDriverSpec();
        const key = `pakdrv|${this.itemName}`;
        return TH.mergeFuncs(key, EMPTY_MOD_FUNCS, spec, true);
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        let states = this.cachedCheckStates;
        if (states === undefined) {
            const spec = this.resolveDriverSpec();
            states =
                spec !== undefined && (spec.cannotMiss || spec.breakImmune)
                    ? TH.mergeStates(`pakdrv|${this.itemName}|s`, EMPTY_MOD_STATES, spec)
                    : EMPTY_MOD_STATES;
            if (this.traitSpecResolved) {
                this.cachedCheckStates = states;
            }
        }
        return states;
    }
    private ensureClientDriverCached(): void {
        if (!IS_SRV && !this.traitSpecResolved) {
            const ab = this.GetAbility() as CDOTA_Item | undefined;
            if (ab !== undefined && !ab.IsNull()) {
                this.cacheDriverSpecials(ab);
            }
        }
    }
    GetModifierPropertyRestorationAmplification(): number {
        this.ensureClientDriverCached();
        return this.hpRegenAmp;
    }
    GetModifierMPRegenAmplify_Percentage(): number {
        this.ensureClientDriverCached();
        return this.mpRegenAmp;
    }
    GetConvertAttackPhysicalToPure(): 0 | 1 {
        if (!IS_SRV || this.pureAtkHits <= 0 || this.landingDepth <= 0) {
            return 0;
        }
        const stk = this.landingRecStack;
        if (stk === undefined) return 0;
        const p = this.GetParent();
        if (
            p === undefined ||
            p.IsNull() ||
            isWeakIllusion(p) ||
            p.PassivesDisabled() ||
            this.resolveActiveDriverItem(p) === undefined
        ) {
            return 0;
        }
        const topRec = stk[this.landingDepth - 1];
        return topRec >= 0 && this.hasPureRecord(topRec) ? 1 : 0;
    }
}
