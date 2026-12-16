import * as AbAmt from "../core/ability_amounts";
import * as ClientTune from "../shared/client_modifier_tuning_generated";
import * as NativeStat from "../shared/native_stat";
import { getSafeBehaviorBits } from "../shared/ability_behavior";
import * as Overhead from "../core/overhead_amount";
/**
 * Server-only `OmgArbiter` runtime (`src/vscripts/omg/omg_arbiter.ts`) for `outworld_tavern`'s
 *  - `O(1)` per-owner indexing (`driversByOwner[entIdx]` + `ownerHookMask[entIdx]`) + memoized inflictor matching (`0` `GetAbilityName()` FFI on hits).
 *  - Zero-allocation scalar `deferredRing[64]` + `TeamSpatialCache`-backed `findEnemiesInRadius` (`iaus_core`).
 *  - Team-symmetric `GOODGUYS` (Commander) & `BADGUYS` (`EB*` Universal Boss Mutators + `onPersistentUnitDefeated`).
 *  - Consolidated single-object `S` state (`< 90` chunk locals, `< 30` module upvalues, `< 50` per-function LuaJIT slots).
 */

import { getRuntimeHost, type CombatRuntimeHost } from "../core/combat_runtime_host";
import { safeRemoveEntity } from "../core/entity_lifecycle";
import * as NoDraw from "../core/nodraw_lease";
import { OverhaulHooks } from "../core/overhaul_hooks_bridge";
import { getTempAttrSpellAmpDeltaFrac } from "../core/temp_attr_ledger";
import type * as HeroBirthType from "../data/hero_birth_generated";
import * as SoA from "../core/unit_state_soa";
import * as OmgCat from "../data/omg_catalog";
import * as MutCat from "../data/omg_mutation_catalog";
import {
    modifier_ot_harpoon_echo_phantom,
    type OtMutatorStatusBase,
} from "../modifiers/ot_mutator_status_modifiers";
import * as OmgMod from "../modifiers/ot_omg_modifiers";
import * as IausCore from "../units/ai/iaus_core";
import * as HubMod from "../units/combat_event_hub";
import * as VfxRules from "../units/data/unit_vfx_rules";
import * as Dresser from "../units/unit_dresser";
import * as Common from "./omg_mutator_common";
import * as DamageMemory from "./mutator_damage_memory";
import * as MutReserve from "./mutator_reserve";
import {
    MUTATOR_HANDLERS,
    type CastSnapshot,
    type OmgDamageHookParams,
    type ProjectedCastOpts,
    type SlotDriverCtx,
    type SlotDriverMode,
} from "./omg_mutator_types";
import { OmgHooks } from "./omg_hooks_bridge";

declare global {
    type FilterTrackingProjectileEvent = TrackingProjectileFilterEvent;
}

export interface ExternalUnitDriverSpec {
    readonly ability: CDOTABaseAbility;
    readonly mutatorIdx: MutCat.OmgMutatorIndex;
    readonly slotId?: OmgSlotId;
}

interface PhantomPoolSlot {
    unit: CDOTA_BaseNPC | undefined;
    active: boolean;
    pinned: boolean;
    gen: number;
    leasedAt: number;
    expiresAt: number;
    clearNoInterpAt: number;
    gestureClearAt: number;
    castFaceUntil: number;
    castFaceX: number;
    castFaceY: number;
    scaleMult: number;
    ownerTeam: number;
    blurPfx: ParticleID | undefined;
    lastGesture: GameActivity | undefined;
    echoAnimParity?: boolean;
    mirroredTransformMdl: string;
    heroName: string;
    skinKey: string;
}

interface StandPoolSlot {
    unit: CDOTA_BaseNPC | undefined;
    active: boolean;
    gen: number;
    leasedAt: number;
    expiresAt: number;
    lingeringUntil: number;
    clearNoInterpAt: number;
    isChanneled: boolean;
    abilityName: string;
    potencyPct: number;
    phantomHandle: number;
    mountedNames: string[];
    baseAmpKey: string;
    baseAmpPct: number;
}

const DEF_FLAGS = { HAS_CURSOR: 1 << 0, HAS_VEC_END: 1 << 1, PRESERVE_ANGLES: 1 << 2 } as const;

interface DeferredCastSlot {
    active: boolean;
    epoch: number;
    dueAt: number;
    /** `0` = callback `fn`, `1` = zero-alloc scalar `executeProjectedCast`. */
    kind: number;
    fn: (() => void) | undefined;
    caster?: CDOTA_BaseNPC_Hero;
    ability?: CDOTABaseAbility;
    target?: CDOTA_BaseNPC;
    ox?: number;
    oy?: number;
    oz?: number;
    cx?: number;
    cy?: number;
    cz?: number;
    vx?: number;
    vy?: number;
    potencyPct?: number;
    ccDurScalePct?: number;
    flagsBits?: number;
}

interface DriverRuntimeMeta {
    lastThinkAt: number;
    thinkInterval: number;
    phaseOpen: boolean;
    phaseOpenedAt: number;
    lastOrbFullyCastAt: number;
    lastClaimedOrbStamp: number;
    lastClaimedOrbCdEnd: number;
    preOrderAbIdx: number;
    preOrderAt: number;
    unequipped: boolean;
}

interface ArbiterPersistentPool {
    phantomSchemaVer: number;
    attackEchoSchemaVer: number;
    standSchemaVer: number;
    phantoms: PhantomPoolSlot[];
    attackEchoPhantoms: PhantomPoolSlot[];
    stands: StandPoolSlot[];
    drivers: Common.SlotDriverRuntimeCtx[];
    driverMetas: DriverRuntimeMeta[];
    driversByOwner: Record<number, Common.SlotDriverRuntimeCtx[] | undefined>;
    ownerHookMask: Record<number, number | undefined>;
    ownerSubMod: Record<number, OmgMod.modifier_ot_mutator_slot_driver | undefined>;
    deferredRing: DeferredCastSlot[];
    deferredCursor: number;
    deferredCount: number;
    epochSeq: number;
    shieldPfxByEnt: Record<number, ParticleID | undefined>;
}

type RenderModeNpc = CDOTA_BaseNPC & {
    SetRenderMode?: (mode: number) => void;
    SetRenderAlpha?: (alpha: number) => void;
};

type LuaChannelAbility = CDOTA_Ability_Lua & {
    GetChannelAnimation?: () => GameActivity;
};

function buildLookupTables(): {
    transformKeep: Record<string, true | undefined>;
    compToParent: Record<string, string | undefined>;
    companionPassives: Readonly<Record<string, readonly string[] | undefined>>;
    bossSkipExact: Readonly<Record<string, 1 | undefined>>;
    standCrashBlacklist: Readonly<Record<string, 1 | undefined>>;
    bossSlotIds: readonly OmgSlotId[];
    actByKvName: Record<string, GameActivity | undefined>;
    castActBySlot: readonly GameActivity[];
    chanActBySlot: readonly GameActivity[];
    bypassPool: ApplyDamageOptions[];
} {
    const dynReq = require as unknown as (this: void, modName: string) => typeof HeroBirthType;
    const heroBirth = dynReq("data.hero_birth_generated");
    const companionPassives = heroBirth.COMPANION_PASSIVE_MAP;

    const transformKeep: Record<string, true | undefined> = {};
    for (let i = 0; i < VfxRules.TRANSFORM_WATCH_ABILITIES.length; i++) {
        transformKeep[VfxRules.TRANSFORM_WATCH_ABILITIES[i]] = true;
    }

    const compToParent: Record<string, string | undefined> = {};
    for (const [child, parent] of pairs(MutCat.GENERATED_COMPANION_TO_PARENT_MAP)) {
        compToParent[child] = parent;
    }
    for (const [parent, children] of pairs(OmgCat.LINKED_COMPANIONS)) {
        if (children !== undefined) {
            for (let i = 0; i < children.length; i++) {
                const ch = children[i];
                if (ch !== "" && compToParent[ch] === undefined) {
                    compToParent[ch] = parent;
                }
            }
        }
    }
    for (const [parent, passives] of pairs(companionPassives)) {
        if (passives !== undefined) {
            for (let i = 0; i < passives.length; i++) {
                const ch = passives[i];
                if (ch !== "" && compToParent[ch] === undefined) {
                    compToParent[ch] = parent;
                }
            }
        }
    }

    const bossSkipExact = heroBirth.OMG_BOSS_SKIP_EXACT;
    const standCrashBlacklist = heroBirth.OMG_STAND_CRASH_BLACKLIST;

    const bossSlotIds: readonly OmgSlotId[] = [
        "BASIC_0",
        "BASIC_1",
        "BASIC_2",
        "BASIC_3",
        "ULT_0",
        "ULT_1",
        "INNATE_0",
        "INNATE_1",
        "INNATE_2",
    ];

    const castActBySlot: readonly GameActivity[] = [
        GameActivity.DOTA_CAST_ABILITY_1,
        GameActivity.DOTA_CAST_ABILITY_2,
        GameActivity.DOTA_CAST_ABILITY_3,
        GameActivity.DOTA_CAST_ABILITY_4,
        GameActivity.DOTA_CAST_ABILITY_5,
        GameActivity.DOTA_CAST_ABILITY_6,
    ];
    const chanActBySlot: readonly GameActivity[] = [
        GameActivity.DOTA_CHANNEL_ABILITY_1,
        GameActivity.DOTA_CHANNEL_ABILITY_2,
        GameActivity.DOTA_CHANNEL_ABILITY_3,
        GameActivity.DOTA_CHANNEL_ABILITY_4,
        GameActivity.DOTA_CHANNEL_ABILITY_5,
        GameActivity.DOTA_CHANNEL_ABILITY_6,
    ];
    const actByKvName: Record<string, GameActivity | undefined> = {
        ACT_DOTA_CAST_ABILITY_1: GameActivity.DOTA_CAST_ABILITY_1,
        ACT_DOTA_CAST_ABILITY_2: GameActivity.DOTA_CAST_ABILITY_2,
        ACT_DOTA_CAST_ABILITY_3: GameActivity.DOTA_CAST_ABILITY_3,
        ACT_DOTA_CAST_ABILITY_4: GameActivity.DOTA_CAST_ABILITY_4,
        ACT_DOTA_CAST_ABILITY_5: GameActivity.DOTA_CAST_ABILITY_5,
        ACT_DOTA_CAST_ABILITY_6: GameActivity.DOTA_CAST_ABILITY_6,
        ACT_DOTA_CHANNEL_ABILITY_1: GameActivity.DOTA_CHANNEL_ABILITY_1,
        ACT_DOTA_CHANNEL_ABILITY_2: GameActivity.DOTA_CHANNEL_ABILITY_2,
        ACT_DOTA_CHANNEL_ABILITY_3: GameActivity.DOTA_CHANNEL_ABILITY_3,
        ACT_DOTA_CHANNEL_ABILITY_4: GameActivity.DOTA_CHANNEL_ABILITY_4,
        ACT_DOTA_CHANNEL_ABILITY_5: GameActivity.DOTA_CHANNEL_ABILITY_5,
        ACT_DOTA_CHANNEL_ABILITY_6: GameActivity.DOTA_CHANNEL_ABILITY_6,
        ACT_DOTA_ATTACK: GameActivity.DOTA_ATTACK,
    };

    const bypassPool: ApplyDamageOptions[] = [];
    for (let i = 0; i < 4; i++) {
        bypassPool.push({
            victim: undefined as unknown as CDOTA_BaseNPC,
            attacker: undefined as unknown as CDOTA_BaseNPC,
            ability: undefined,
            damage: 0,
            damage_type: DamageTypes.MAGICAL,
            damage_flags: DamageFlag.NO_SPELL_AMPLIFICATION,
        });
    }

    return {
        transformKeep,
        compToParent,
        companionPassives,
        bossSkipExact,
        standCrashBlacklist,
        bossSlotIds,
        actByKvName,
        castActBySlot,
        chanActBySlot,
        bypassPool,
    };
}

function getOrCreatePersistentPool(): ArbiterPersistentPool {
    const hydratePhantomPool = (pool: PhantomPoolSlot[], targetLen: number): void => {
        for (let i = 0; i < pool.length; i++) {
            const sl = pool[i];
            sl.pinned ??= false;
            sl.gestureClearAt ??= 0;
            sl.castFaceUntil ??= 0;
            sl.castFaceX ??= 0;
            sl.castFaceY ??= 0;
            sl.scaleMult ??= 1.0;
            sl.ownerTeam ??= DotaTeam.GOODGUYS;
            sl.mirroredTransformMdl ??= "";
            sl.heroName ??= "";
            sl.skinKey ??= "";
        }
        while (pool.length < targetLen) {
            pool.push({
                unit: undefined,
                active: false,
                pinned: false,
                gen: 1,
                leasedAt: 0,
                expiresAt: 0,
                clearNoInterpAt: 0,
                gestureClearAt: 0,
                castFaceUntil: 0,
                castFaceX: 0,
                castFaceY: 0,
                scaleMult: 1.0,
                ownerTeam: DotaTeam.GOODGUYS,
                blurPfx: undefined,
                lastGesture: undefined,
                mirroredTransformMdl: "",
                heroName: "",
                skinKey: "",
            });
        }
    };
    const g = globalThis as unknown as { __otOmgArbiterPool?: ArbiterPersistentPool };
    if (g.__otOmgArbiterPool !== undefined) {
        const p = g.__otOmgArbiterPool;
        p.phantomSchemaVer ??= 0;
        p.attackEchoSchemaVer ??= 0;
        p.standSchemaVer ??= 0;
        p.driversByOwner ??= {};
        p.ownerHookMask ??= {};
        p.attackEchoPhantoms ??= [];
        hydratePhantomPool(p.phantoms, 10);
        hydratePhantomPool(p.attackEchoPhantoms, 8);
        for (let i = 0; i < p.stands.length; i++) {
            p.stands[i].lingeringUntil ??= 0;
            p.stands[i].clearNoInterpAt ??= 0;
            p.stands[i].baseAmpKey ??= "";
            p.stands[i].baseAmpPct ??= 0;
        }
        for (let i = 0; i < p.drivers.length; i++) {
            const d = p.drivers[i];
            const legacyAccelIdx = (d as { accelIdx?: MutCat.OmgMutatorIndex }).accelIdx;
            if (d.mutatorIdx === undefined && legacyAccelIdx !== undefined) {
                d.mutatorIdx = legacyAccelIdx;
            }
            d.rtAbilityName ??= !d.runtimeAbility.IsNull() ? d.runtimeAbility.GetAbilityName() : d.baseAbilityName;
            d.hookMask ??= 0;
            d.matchedInflictorIds ??= {};
            d.triggeredCastIds ??= {};
        }
        for (let i = 0; i < p.driverMetas.length; i++) {
            const m = p.driverMetas[i];
            m.phaseOpen ??= false;
            m.phaseOpenedAt ??= -10;
            m.lastOrbFullyCastAt ??= -10;
            m.lastClaimedOrbStamp ??= -10;
            m.lastClaimedOrbCdEnd ??= -10;
            m.preOrderAbIdx ??= -1;
            m.preOrderAt ??= -10;
        }
        while (p.deferredRing.length < 64) {
            p.deferredRing.push({ active: false, epoch: 0, dueAt: 0, kind: 0, fn: undefined });
        }
        for (let i = 0; i < p.deferredRing.length; i++) {
            p.deferredRing[i].kind ??= 0;
        }
        return p;
    }
    const phantoms: PhantomPoolSlot[] = [];
    const attackEchoPhantoms: PhantomPoolSlot[] = [];
    hydratePhantomPool(phantoms, 10);
    hydratePhantomPool(attackEchoPhantoms, 8);
    const stands: StandPoolSlot[] = [];
    for (let i = 0; i < 2; i++) {
        stands.push({
            unit: undefined,
            active: false,
            gen: 1,
            leasedAt: 0,
            expiresAt: 0,
            lingeringUntil: 0,
            clearNoInterpAt: 0,
            isChanneled: false,
            abilityName: "",
            potencyPct: 100,
            phantomHandle: 0,
            mountedNames: [],
            baseAmpKey: "",
            baseAmpPct: 0,
        });
    }
    const deferredRing: DeferredCastSlot[] = [];
    for (let i = 0; i < 64; i++) {
        deferredRing.push({ active: false, epoch: 0, dueAt: 0, kind: 0, fn: undefined });
    }
    const created: ArbiterPersistentPool = {
        phantomSchemaVer: 3,
        attackEchoSchemaVer: 1,
        standSchemaVer: 2,
        phantoms,
        attackEchoPhantoms,
        stands,
        drivers: [],
        driverMetas: [],
        driversByOwner: {},
        ownerHookMask: {},
        ownerSubMod: {},
        deferredRing,
        deferredCursor: 0,
        deferredCount: 0,
        epochSeq: 1,
        shieldPfxByEnt: {},
    };
    g.__otOmgArbiterPool = created;
    return created;
}

function createModuleState() {
    const lkp = buildLookupTables();
    return {
        pool: getOrCreatePersistentPool(),
        MUTATOR_MODULES: [
            "omg.mutator_topology",
            "omg.mutator_kinematics_conduit",
            "omg.mutator_calculus_zones",
            "omg.mutator_apex_laws",
            "omg.mutator_olden_laws",
        ] as readonly string[],
        TRANSFORM_KEEP_SET: lkp.transformKeep,
        COMP_TO_PARENT: lkp.compToParent,
        COMPANION_PASSIVES: lkp.companionPassives,
        BOSS_SKIP_EXACT: lkp.bossSkipExact,
        STAND_CRASH_BLACKLIST: lkp.standCrashBlacklist,
        BOSS_SLOT_IDS: lkp.bossSlotIds,
        ACT_BY_KV_NAME: lkp.actByKvName,
        CAST_ACT_BY_SLOT: lkp.castActBySlot,
        CHAN_ACT_BY_SLOT: lkp.chanActBySlot,

        PARK_X: 0,
        PARK_Y: -4864,
        PARK_Z: 128,
        ATTACK_ECHO_OFFSETS_DEG: [0, 42, -42, 82, -82, 22, -22, 62] as readonly number[],
        ECHO_TINT_R: 185,
        ECHO_TINT_G: 228,
        ECHO_TINT_B: 255,
        ECHO_ALPHA: 215,
        PHANTOM_ALLY_R: 175,
        PHANTOM_ALLY_G: 220,
        PHANTOM_ALLY_B: 255,
        PHANTOM_FOE_R: 205,
        PHANTOM_FOE_G: 135,
        PHANTOM_FOE_B: 255,
        PHANTOM_ALPHA: 205,
        ECHO_DEFAULT_DUR: 0.95,
        ECHO_ATTACK_RATE: 1.12,
        ECHO_MIN_STANDOFF: 105,
        ECHO_HULL_PAD: 24,
        EF_NOINTERP: 8 as EntityEffects,
        MAX_META_DEPTH: 1,
        MAX_BYPASS_DEPTH: 4,
        GLOBAL_MAX_SYNTHETIC_CASTS_PER_TICK: 4,
        GLOBAL_MAX_PERFORM_ATTACKS_PER_0_15S: 6,
        GLOBAL_MAX_AOE_TARGETS: 16,
        BLUR_EMBERS_VPCF: "particles/units/heroes/hero_phantom_assassin/phantom_assassin_active_blur_embers.vpcf",
        BOSS_ECHO_VPCF: "particles/items_fx/abyssal_blink_end.vpcf",
        SHIELD_VPCF: "particles/units/heroes/hero_abaddon/abaddon_aphotic_shield.vpcf",
        EMPTY_KV: {} as Record<string, never>,
        slotBuffNames: {
            2: "modifier_ot_mutator_o02_savant",
            7: "modifier_ot_mutator_o07_link",
            23: "modifier_ot_mutator_o23_metronome",
            24: "modifier_ot_mutator_o24_spellcrit",
            31: "modifier_ot_mutator_o31_charge",
        } as Readonly<Record<number, string | undefined>>,
        debuffKvScratch: { duration: 1.0 },
        deferredExecScratch: {
            caster: undefined as unknown as CDOTA_BaseNPC_Hero,
            ability: undefined as unknown as CDOTABaseAbility,
            originX: 0,
            originY: 0,
            originZ: 0,
            target: undefined,
            cursorX: undefined,
            cursorY: undefined,
            cursorZ: undefined,
            hasCursor: false,
            vecEndX: undefined,
            vecEndY: undefined,
            hasVecEnd: false,
            potencyPct: 100,
            ccDurScalePct: undefined,
            preserveCasterAngles: undefined,
            pointBlankImpact: undefined,
        } as ProjectedCastOpts,
        standOrderScratch: {
            UnitIndex: 0 as EntityIndex,
            OrderType: UnitOrder.CAST_NO_TARGET,
            TargetIndex: undefined as EntityIndex | undefined,
            Position: undefined as Vector | undefined,
            AbilityIndex: 0 as EntityIndex,
            Queue: false,
        } as ExecuteOrderOptions,
        spatialQueryScratch: [] as CDOTA_BaseNPC[],
        findEnemiesOutPool: [[], [], [], [], [], [], [], []] as readonly CDOTA_BaseNPC[][],
        findEnemiesCursor: 0,
        prioDistScratch: [] as number[],
        othersScratch: [] as CDOTA_BaseNPC[],
        othersDistScratch: [] as number[],
        badCaptainsScratch: [] as CDOTA_BaseNPC[],

        thinkRunning: false,
        metaDepth: 0,
        synthTickTime: -1,
        synthTickCount: 0,

        atkWinStart: -10,
        atkWinCount: 0,
        inBudgetedAttack: false,
        budgetedAtkDmgPct: 100,
        budgetedAtkCritPct: 0,
        lastCritAlertAt: -10,

        bypassDepth: 0,
        bypassDmgPool: lkp.bypassPool,
        dmgHookScratch: {
            attacker: undefined as unknown as CDOTA_BaseNPC,
            victim: undefined as unknown as CDOTA_BaseNPC,
            victimEntIdx: -1,
            inflictor: undefined,
            damage: 0,
            damageType: DamageTypes.MAGICAL,
            damageFlags: DamageFlag.NONE,
            isBossOrHero: false,
            isFromMutatedAbility: false,
        } as OmgDamageHookParams,

        activeDriverCount: 0,
        modFilterDriverCount: 0,
        enemyCastDriverCount: 0,
        enemyKillDriverCount: 0,
        echoActiveUntil: 0,

        syncPotencyCaster: {} as Record<number, number | undefined>,
        syncPotencyPct: {} as Record<number, number | undefined>,
        syncCcScaleAbIdx: -1,
        syncCcScalePct: 100,
        echoPotencyCaster: {} as Record<number, number | undefined>,
        echoPotencyPct: {} as Record<number, number | undefined>,
        echoPotencyUntil: {} as Record<number, number | undefined>,
        periodicExemptByInfIdx: {} as Record<number, boolean | undefined>,
        standOwnerAmpUnit: {} as Record<number, CDOTA_BaseNPC | undefined>,
        standOwnerAmpRev: {} as Record<number, number | undefined>,
        standOwnerAmpPct: {} as Record<number, number | undefined>,

        ownerDeathNotified: {} as Record<number, boolean | undefined>,
        ownerDeathNotifiedAt: {} as Record<number, number | undefined>,
        enemyKillNotifiedAt: {} as Record<number, number | undefined>,

        castAnimCache: {} as Record<string, GameActivity | undefined>,
        chanAnimCache: {} as Record<string, GameActivity | undefined>,

        pendingVecX: 0,
        pendingVecY: 0,
        pendingVecAbIdx: -1,
        pendingVecAt: -10,
        lastPointOrderAbIdx: -1,
        lastPointOrderAt: -10,
        lastOrbOrderAbIdx: -1,
        lastOrbOrderTgtIdx: -1,
        lastOrbOrderAt: -10,
        lastEnemyCastKey: -1,
        lastEnemyCastAt: -10,
        vfxLastAt: {} as Record<string, number | undefined>,
    };
}

/** Single consolidated module state & constants (`< 25` LuaJIT module upvalues). */
const S = createModuleState();

export const ABILITY_COMPANION_PASSIVES: Readonly<Record<string, readonly string[] | undefined>> = S.COMPANION_PASSIVES;

/** Public fast-exit flags read directly by `GameMode.ts` filters BEFORE `EntIndexToHScript`. */
export let hasModifierFilterDrivers = false;
export let hasCloneDrivers = false;
export let inSyntheticCast = false;
export let commanderEntIdx = -1;

export function syncCommanderHero(hero: CDOTA_BaseNPC_Hero | undefined): void {
    if (hero !== undefined && !hero.IsNull()) {
        commanderEntIdx = SoA.uEntIdx(hero);
    }
}

export function hasActiveDrivers(): boolean {
    return S.activeDriverCount > 0;
}

export function isProxyEntityIndex(entIdx: number): boolean {
    return entIdx > 0 && SoA.hasUnitFlag(entIdx, SoA.UnitFlag.OMG_PROXY);
}

function clearRecordInPlace<T>(tbl: Record<number, T | undefined>): void {
    for (const k in tbl) {
        tbl[k] = undefined;
    }
}

export function ensureMutatorModulesLoaded(): void {
    if (!IsServer()) return;
    for (let i = 0; i < S.MUTATOR_MODULES.length; i++) {
        require(S.MUTATOR_MODULES[i]);
    }
}

function setInProxySpawnFlag(on: boolean): void {
    (globalThis as { __otInOmgProxySpawn?: boolean }).__otInOmgProxySpawn = on;
    const host = getRuntimeHost() as (CombatRuntimeHost & { spawningManagedExtraDepth?: number }) | undefined;
    if (host !== undefined && typeof host.spawningManagedExtraDepth === "number") {
        host.spawningManagedExtraDepth = Math.max(0, host.spawningManagedExtraDepth + (on ? 1 : -1));
    }
}

function makeEmptyCastSnapshot(): CastSnapshot {
    return {
        targetEntIdx: -1,
        wasPointCast: false,
        cursorX: 0,
        cursorY: 0,
        cursorZ: 128,
        hasCursor: false,
        vecEndX: 0,
        vecEndY: 0,
        hasVecEnd: false,
        casterX: 0,
        casterY: 0,
        casterZ: 128,
        fwdX: 1,
        fwdY: 0,
        castTime: -999,
    };
}

function classifySlotDriverMode(compatMask: number, ab: CDOTABaseAbility): SlotDriverMode {
    const T = MutCat.OtCompatTag;
    const beh = getSafeBehaviorBits(ab);
    if ((compatMask & T.TOGGLE) !== 0 || ab.IsToggle() || (beh & AbilityBehavior.TOGGLE) !== 0) {
        return "TOGGLE";
    }
    if (
        (compatMask & T.ATTACK_ORB) !== 0 &&
        ((beh & AbilityBehavior.AUTOCAST) !== 0 || (compatMask & MutCat.OT_COMPAT_ACT_ANY) === 0)
    ) {
        return "ATTACK_ORB";
    }
    if (
        ab.IsPassive() ||
        ((compatMask & (T.PASSIVE_PROC | T.PASSIVE_AURA_STAT)) !== 0 &&
            (compatMask & (MutCat.OT_COMPAT_ACT_ANY | T.CHANNELLED)) === 0)
    ) {
        return "PASSIVE";
    }
    return "ACTIVE";
}

function recomputeFastExitFlags(): void {
    const drivers = S.pool.drivers;
    const byOwner = S.pool.driversByOwner;
    const maskByOwner = S.pool.ownerHookMask;
    clearRecordInPlace(byOwner);
    clearRecordInPlace(maskByOwner);

    let total = 0;
    let modCnt = 0;
    let enemyCastCnt = 0;
    let enemyKillCnt = 0;
    let trackOverkill = false;
    let cloneAny = false;
    let cmdIdx = -1;
    const gmCmd = getRuntimeHost()?.getCommander();
    if (gmCmd !== undefined && !gmCmd.IsNull()) {
        cmdIdx = SoA.uEntIdx(gmCmd);
    }
    for (let i = drivers.length - 1; i >= 0; i--) {
        const c = drivers[i];
        if (c.mod === undefined || c.mod.IsNull() || c.owner === undefined || c.owner.IsNull()) {
            table.remove(S.pool.driverMetas, i + 1);
            table.remove(drivers, i + 1);
            continue;
        }
        total += 1;
        if (!c.runtimeAbility.IsNull()) {
            const curAbIdx = c.runtimeAbility.entindex() as number;
            if (curAbIdx !== c.abilityEntIdx || c.rtAbilityName === "") {
                c.abilityEntIdx = curAbIdx;
                c.rtAbilityName = c.runtimeAbility.GetAbilityName();
                clearRecordInPlace(c.matchedInflictorIds);
                clearRecordInPlace(c.triggeredCastIds);
            }
        }
        if (cmdIdx < 0 && SoA.hasUnitFlag(c.ownerEntIdx, SoA.UnitFlag.IS_COMMANDER)) {
            cmdIdx = c.ownerEntIdx;
        } else if (c.ownerEntIdx !== cmdIdx) {
            cloneAny = true;
        }
        const h = MUTATOR_HANDLERS[c.mutatorIdx];
        if (c.mutatorIdx === 24) trackOverkill = true;
        const hMask = Common.computeDriverHookMask(h);
        c.hookMask = hMask;

        const oIdx = c.ownerEntIdx;
        if (oIdx > 0) {
            let bucket = byOwner[oIdx];
            if (bucket === undefined) {
                bucket = [c];
                byOwner[oIdx] = bucket;
            } else {
                bucket.push(c);
            }
            maskByOwner[oIdx] = (maskByOwner[oIdx] ?? 0) | hMask;
        }

        if ((hMask & Common.DRV_HOOK_MOD_GAINED) !== 0) {
            modCnt += 1;
        }
        if ((hMask & Common.DRV_HOOK_ENEMY_CAST) !== 0) {
            enemyCastCnt += 1;
        }
        if ((hMask & Common.DRV_HOOK_ENEMY_KILLED) !== 0) {
            enemyKillCnt += 1;
        }
    }
    S.activeDriverCount = total;
    S.modFilterDriverCount = modCnt;
    S.enemyCastDriverCount = enemyCastCnt;
    S.enemyKillDriverCount = enemyKillCnt;
    hasModifierFilterDrivers = modCnt > 0;
    hasCloneDrivers = cloneAny;
    commanderEntIdx = cmdIdx;
    OmgHooks.trackOverkill = trackOverkill;
    OmgHooks.activeDriverCount = total;
    OmgHooks.hasCloneDrivers = cloneAny;
}

/** Strict active cast-trigger matcher with `O(1)` per-abilityEntIdx memoization (`0` repeat `GetAbilityName()` FFI). */
function doesAbilityTriggerDriverCast(ctx: Common.SlotDriverRuntimeCtx, cand: CDOTABaseAbility | undefined): boolean {
    if (cand === undefined || cand.IsNull() || cand.IsItem()) {
        return false;
    }
    if (cand === ctx.runtimeAbility) {
        return true;
    }
    const candIdx = cand.entindex() as number;
    const cached = ctx.triggeredCastIds[candIdx];
    if (cached !== undefined) {
        return cached;
    }
    const candName = cand.GetAbilityName();
    if (candName === "") {
        ctx.triggeredCastIds[candIdx] = false;
        return false;
    }
    const rtName = ctx.rtAbilityName;
    if (candName === ctx.baseAbilityName || (rtName !== "" && candName === rtName)) {
        ctx.triggeredCastIds[candIdx] = true;
        return true;
    }
    ctx.triggeredCastIds[candIdx] = false;
    return false;
}

/** Broad damage / modifier / KV-special matcher with `O(1)` `matchedInflictorIds` memoization (`0` repeat `GetAbilityName()` FFI). */
function doesAbilityMatchDriverDamageOrMod(
    ctx: Common.SlotDriverRuntimeCtx,
    cand: CDOTABaseAbility | undefined,
): boolean {
    if (cand === undefined || cand.IsNull() || cand.IsItem()) {
        return false;
    }
    if (cand === ctx.runtimeAbility) {
        return true;
    }
    const candIdx = cand.entindex() as number;
    const cached = ctx.matchedInflictorIds[candIdx];
    if (cached !== undefined) {
        return cached;
    }
    const candName = cand.GetAbilityName();
    if (candName === "") {
        ctx.matchedInflictorIds[candIdx] = false;
        return false;
    }
    const rtName = ctx.rtAbilityName;
    if (candName === ctx.baseAbilityName || (rtName !== "" && candName === rtName)) {
        ctx.matchedInflictorIds[candIdx] = true;
        return true;
    }
    const candParent = S.COMP_TO_PARENT[candName];
    if (candParent !== undefined && (candParent === ctx.baseAbilityName || candParent === rtName)) {
        ctx.matchedInflictorIds[candIdx] = true;
        return true;
    }
    const myParent = S.COMP_TO_PARENT[ctx.baseAbilityName] ?? (rtName !== "" ? S.COMP_TO_PARENT[rtName] : undefined);
    const matched =
        myParent !== undefined && (myParent === candName || (candParent !== undefined && myParent === candParent));
    ctx.matchedInflictorIds[candIdx] = matched;
    return matched;
}

function isPeriodicDotInflictor(inflictor: CDOTABaseAbility, infIdx: number): boolean {
    const cached = S.periodicExemptByInfIdx[infIdx];
    if (cached !== undefined) {
        return cached;
    }
    const isDot = (MutCat.getAbilityCompatMask(inflictor.GetAbilityName()) & MutCat.OtCompatTag.HAS_DOT_PERIODIC) !== 0;
    S.periodicExemptByInfIdx[infIdx] = isDot;
    return isDot;
}

function isOwnerEligibleForReactiveHook(ctx: SlotDriverCtx): boolean {
    const owner = ctx.owner;
    if (ctx.mod.IsNull() || owner === undefined || owner.IsNull() || !owner.IsAlive()) {
        return false;
    }
    if (
        SoA.hasUnitFlag(
            ctx.ownerEntIdx,
            SoA.UnitFlag.DEFEATED | SoA.UnitFlag.BANISHED,
        )
    ) {
        return false;
    }
    if (S.ownerDeathNotified[ctx.ownerEntIdx] === true) {
        S.ownerDeathNotified[ctx.ownerEntIdx] = undefined;
    }
    return HubMod.UnitEventHub.isUnitInActiveCombat(owner);
}

function findIdxByMod(mod: OmgMod.modifier_ot_mutator_slot_driver): number {
    const drivers = S.pool.drivers;
    for (let i = 0; i < drivers.length; i++) {
        if (drivers[i].mod === mod) {
            return i;
        }
    }
    return -1;
}

function findMetaByCtx(ctx: SlotDriverCtx): DriverRuntimeMeta | undefined {
    const drivers = S.pool.drivers;
    for (let i = 0; i < drivers.length; i++) {
        if (drivers[i] === ctx) {
            return S.pool.driverMetas[i];
        }
    }
    return undefined;
}

function resolveCastAbilityTarget(
    owner: CDOTA_BaseNPC,
    castAb: CDOTABaseAbility,
    targetHint?: CDOTA_BaseNPC,
): CDOTA_BaseNPC | undefined {
    const beh = getSafeBehaviorBits(castAb);
    if ((beh & AbilityBehavior.UNIT_TARGET) === 0) {
        return undefined;
    }
    if (targetHint !== undefined && !targetHint.IsNull()) {
        return targetHint;
    }
    const abIdx = castAb.entindex() as number;
    const isExplicitPointOrder =
        (beh & AbilityBehavior.POINT) !== 0 &&
        S.lastPointOrderAbIdx === abIdx &&
        GameRules.GetGameTime() - S.lastPointOrderAt <= 1.5;
    if (isExplicitPointOrder) {
        return undefined;
    }
    const abTgt = castAb.GetCursorTarget();
    if (abTgt !== undefined && !abTgt.IsNull()) {
        return abTgt;
    }
    if (!owner.IsNull()) {
        const ownTgt = owner.GetCursorCastTarget();
        if (ownTgt !== undefined && !ownTgt.IsNull()) {
            return ownTgt;
        }
    }
    return undefined;
}

export interface MutatorAiQuery {
    idx: number;
    o02Primed: boolean;
    o24Reserve: number;
    readyIcd: boolean;
}

export function hasAnyEquippedMutator(ownerEntIdx: number): boolean {
    if (S.activeDriverCount <= 0 || ownerEntIdx <= 0) {
        return false;
    }
    const list = S.pool.driversByOwner[ownerEntIdx];
    return list !== undefined && list.length > 0;
}

export function queryAbilityMutatorInto(
    ownerEntIdx: number,
    ab: CDOTABaseAbility,
    now: number,
    out: MutatorAiQuery,
): boolean {
    out.idx = 0;
    out.o02Primed = false;
    out.o24Reserve = 0;
    out.readyIcd = false;
    if (S.activeDriverCount <= 0 || ownerEntIdx <= 0 || ab === undefined || ab.IsNull()) {
        return false;
    }
    const ownerDrivers = S.pool.driversByOwner[ownerEntIdx];
    if (ownerDrivers === undefined) {
        return false;
    }
    for (let i = 0; i < ownerDrivers.length; i++) {
        const ctx = ownerDrivers[i];
        if (ctx.mod.IsNull()) continue;
        // A damaging cast in another slot can cash the first available M24
        // reserve. Its own M24 driver, if present, always takes precedence.
        if (out.o24Reserve === 0 && ctx.mutatorIdx === 24 && now >= ctx.f0) {
            out.o24Reserve = ctx.i1;
        }
        if (out.idx === 0 && doesAbilityTriggerDriverCast(ctx, ab)) {
            const mIdx = ctx.mutatorIdx as number;
            out.idx = mIdx;
            out.o02Primed = mIdx === 2 && ctx.b0;
            if (mIdx === 24) out.o24Reserve = ctx.i1;
            if (mIdx === 34) {
                out.readyIcd = now >= ctx.f4;
            } else if (mIdx === 31) {
                // Casting another spell can consume the charge before the purge is ready.
                out.readyIcd = now >= SoA.UnitStateSoA.mutPurgeReadyAt[ownerEntIdx];
            } else {
                out.readyIcd = now >= ctx.f0;
            }
        }
        if (out.idx === 24 || (out.idx !== 0 && out.o24Reserve > 0)) return true;
    }
    return out.idx !== 0;
}

export function hasArmedEnemySnare(unit: CDOTA_BaseNPC): boolean {
    if (unit === undefined || unit.IsNull() || unit.IsDebuffImmune()) {
        return false;
    }
    return unit.HasModifier("modifier_ot_mutator_o33_snare_root");
}

function snapshotCastFromAbility(
    ctx: SlotDriverCtx,
    castAb: CDOTABaseAbility,
    targetHint?: CDOTA_BaseNPC,
    consumePreOrder = true,
): void {
    const snap = ctx.lastCast;
    const owner = ctx.owner;
    const now = GameRules.GetGameTime();
    const beh = getSafeBehaviorBits(castAb);
    const abIdx = castAb.entindex() as number;
    const meta = findMetaByCtx(ctx);
    const hasFreshSnap =
        meta !== undefined &&
        meta.preOrderAbIdx === abIdx &&
        now - meta.preOrderAt >= 0 &&
        now - meta.preOrderAt <= 1.2;
    if (consumePreOrder && meta !== undefined) {
        meta.preOrderAbIdx = -1;
    }
    if (!owner.IsNull()) {
        const oPos = owner.GetAbsOrigin();
        const oFwd = owner.GetForwardVector();
        snap.casterX = oPos.x;
        snap.casterY = oPos.y;
        snap.casterZ = oPos.z;
        snap.fwdX = oFwd.x;
        snap.fwdY = oFwd.y;
    }
    snap.castTime = now;
    const curTgt = resolveCastAbilityTarget(owner, castAb, targetHint);
    const prevTgt =
        curTgt === undefined &&
        hasFreshSnap &&
        !snap.wasPointCast &&
        snap.targetEntIdx > 0 &&
        (beh & AbilityBehavior.UNIT_TARGET) !== 0 &&
        !(S.lastPointOrderAbIdx === abIdx && now - S.lastPointOrderAt <= 1.5)
            ? Common.resolveEntNpc(snap.targetEntIdx)
            : undefined;
    if (curTgt !== undefined) {
        snap.targetEntIdx = curTgt.entindex() as number;
        snap.wasPointCast = false;
        const tp = curTgt.GetAbsOrigin();
        snap.cursorX = tp.x;
        snap.cursorY = tp.y;
        snap.cursorZ = tp.z;
        snap.hasCursor = true;
    } else if (prevTgt !== undefined) {
        const tp = prevTgt.GetAbsOrigin();
        snap.cursorX = tp.x;
        snap.cursorY = tp.y;
        snap.cursorZ = tp.z;
        snap.hasCursor = true;
    } else if ((beh & AbilityBehavior.POINT) !== 0) {
        const cp = castAb.GetCursorPosition();
        const cpValid =
            cp !== undefined && (Math.abs(cp.x) > 1e-3 || Math.abs(cp.y) > 1e-3 || Math.abs(cp.z) > 1e-3);
        if (cpValid) {
            snap.targetEntIdx = -1;
            snap.wasPointCast = true;
            snap.cursorX = cp.x;
            snap.cursorY = cp.y;
            snap.cursorZ = cp.z;
            snap.hasCursor = true;
        } else if (!hasFreshSnap || !snap.hasCursor) {
            snap.targetEntIdx = -1;
            snap.wasPointCast = true;
            snap.hasCursor = false;
        } else {
            snap.targetEntIdx = -1;
        }
    } else if (!hasFreshSnap || !snap.hasCursor) {
        snap.targetEntIdx = -1;
        snap.wasPointCast = false;
        snap.hasCursor = false;
    } else {
        snap.targetEntIdx = -1;
    }
    if (S.pendingVecAbIdx === abIdx && now - S.pendingVecAt <= 2.5) {
        snap.vecEndX = S.pendingVecX;
        snap.vecEndY = S.pendingVecY;
        snap.hasVecEnd = true;
    } else if (!hasFreshSnap) {
        snap.hasVecEnd = false;
    }
}

function countsAsSpellAction(ab: CDOTABaseAbility): boolean {
    if (ab.IsToggle() || ab.IsPassive() || ab.GetLevel() < 1) return false;
    const name = ab.GetAbilityName();
    return !name.endsWith("_stop") && !name.endsWith("_cancel");
}

function onOverkillDamage(event: ModifierInstanceEvent): void {
    const attacker = event.attacker;
    const ab = event.inflictor;
    if (S.metaDepth > 0 || S.inBudgetedAttack || attacker === undefined || attacker.IsNull() ||
        ab === undefined || ab.IsNull() || attacker.GetTeamNumber() === event.unit.GetTeamNumber() ||
        SoA.hasEntFlag(attacker, SoA.UnitFlag.OMG_PROXY)) return;
    const idx = ab.entindex() as number;
    const now = GameRules.GetGameTime();
    if (S.echoPotencyCaster[idx] === SoA.uEntIdx(attacker) && (S.echoPotencyUntil[idx] ?? 0) > now) return;
    if (event.damage <= 0 || S.bypassDepth > 0 || ab.IsItem() ||
        (event.damage_flags & (DamageFlag.HPLOSS | DamageFlag.REFLECTION)) !== 0) return;
    DamageMemory.confirmHit(event);
}

function onHubAbilityFullyCast(this: OmgMod.modifier_ot_mutator_slot_driver, params: ModifierAbilityEvent): void {
    if (S.metaDepth > 0 || params === undefined) return;
    const caster = params.unit;
    const castAb = params.ability;
    if (caster === undefined || caster.IsNull() || castAb === undefined || castAb.IsNull()) {
        return;
    }
    if (castAb.IsItem()) return;
    const cIdx = SoA.uEntIdx(caster);
    const ownerDrivers = cIdx > 0 ? S.pool.driversByOwner[cIdx] : undefined;
    if (ownerDrivers === undefined) return;

    const now = GameRules.GetGameTime();
    const abIdx = castAb.entindex() as number;
    const genuine = (params as ModifierAbilityEvent & { otSynthetic?: boolean }).otSynthetic !== true &&
        !SoA.hasUnitFlag(cIdx, SoA.UnitFlag.OMG_PROXY);
    if (!genuine) return;
    S.echoPotencyUntil[abIdx] = 0;
    S.echoPotencyPct[abIdx] = undefined;

    for (let i = 0; i < ownerDrivers.length; i++) {
        const ctx = ownerDrivers[i];
        if (ctx.mod.IsNull() || ctx.runtimeAbility.IsNull()) continue;
        const isOwn = doesAbilityTriggerDriverCast(ctx, castAb);
        const h = MUTATOR_HANDLERS[ctx.mutatorIdx];
        if (h === undefined) continue;
        if (isOwn) {
            snapshotCastFromAbility(ctx, castAb, params.target);
            const meta = findMetaByCtx(ctx);
            if (meta !== undefined) {
                if (ctx.driverMode === "ATTACK_ORB") {
                    meta.lastOrbFullyCastAt = now;
                }
                const recentPhase =
                    meta.phaseOpen && (castAb.IsInAbilityPhase() || now - meta.phaseOpenedAt <= 0.15);
                meta.phaseOpen = false;
                if (!recentPhase && ctx.mutatorIdx !== 32) {
                    h.onAbilityPhaseStart?.(ctx, castAb, ARBITER_API);
                }
            }
        }
        h.onAbilityFullyCast?.(ctx, castAb, isOwn, ARBITER_API);
    }
    // Post-cast decisions run after all owner costs, regardless of slot registration order.
    if (!countsAsSpellAction(castAb) || !ARBITER_API.isInLiveOrDummyCombat(caster)) return;
    for (const ctx of ownerDrivers) {
        if (ctx.mod.IsNull() || ctx.runtimeAbility.IsNull()) continue;
        MUTATOR_HANDLERS[ctx.mutatorIdx]?.onRealCast?.(ctx, castAb, caster, params.target, ARBITER_API);
    }
}

function isOrbHitForDriver(
    ctx: SlotDriverCtx,
    meta: DriverRuntimeMeta | undefined,
    targetIdx: number,
    now: number,
    claimToken: boolean,
): boolean {
    if (ctx.driverMode !== "ATTACK_ORB") return false;
    const ab = ctx.runtimeAbility;
    if (ab.IsNull() || ab.GetLevel() <= 0) return false;
    const abIdx = ab.entindex() as number;
    if (S.lastOrbOrderAbIdx === abIdx && S.lastOrbOrderTgtIdx === targetIdx && now - S.lastOrbOrderAt <= 2.0) {
        if (claimToken) {
            const cStamp = meta?.lastOrbFullyCastAt ?? -10;
            if (meta !== undefined && now - cStamp <= 2.0) {
                meta.lastClaimedOrbStamp = cStamp;
            }
            const rem = ab.GetCooldownTimeRemaining();
            if (meta !== undefined && rem > 0) {
                meta.lastClaimedOrbCdEnd = now + rem;
            }
        }
        return true;
    }
    const castStamp = meta?.lastOrbFullyCastAt ?? -10;
    if (now - castStamp <= 1.4 && (meta === undefined || meta.lastClaimedOrbStamp !== castStamp)) {
        if (claimToken && meta !== undefined) {
            meta.lastClaimedOrbStamp = castStamp;
            const rem = ab.GetCooldownTimeRemaining();
            if (rem > 0) {
                meta.lastClaimedOrbCdEnd = now + rem;
            }
        }
        return true;
    }
    const beh = getSafeBehaviorBits(ab);
    const isAutoCastAb = (beh & AbilityBehavior.AUTOCAST) !== 0;
    const remCd = ab.GetCooldownTimeRemaining();
    if (remCd > 0) {
        if (isAutoCastAb ? ctx.owner.IsSilenced() || !ab.GetAutoCastState() : ctx.owner.PassivesDisabled()) {
            return false;
        }
        const effCd = ab.GetEffectiveCooldown(Math.max(0, ab.GetLevel() - 1));
        if (effCd > 0 && effCd - remCd <= 1.25) {
            const cdEnd = now + remCd;
            if (meta === undefined || Math.abs(cdEnd - meta.lastClaimedOrbCdEnd) > 0.15) {
                if (claimToken && meta !== undefined) {
                    meta.lastClaimedOrbCdEnd = cdEnd;
                }
                return true;
            }
        }
        return false;
    }
    if (isAutoCastAb) {
        const lv = Math.max(0, ab.GetLevel() - 1);
        const effCost = ab.GetEffectiveManaCost(-1);
        const exactBase = AbAmt.readAbilityManaCost(ab, lv);
        const reqCost = effCost === Math.floor(exactBase) ? exactBase : effCost;
        return !ctx.owner.IsSilenced() && ab.GetAutoCastState() && ctx.owner.GetMana() >= reqCost;
    }
    return !ctx.owner.PassivesDisabled();
}

function onHubAttackLanded(this: OmgMod.modifier_ot_mutator_slot_driver, params: ModifierAttackEvent): void {
    if (S.inBudgetedAttack || S.metaDepth > 0 || params === undefined) return;
    const att = params.attacker;
    const tgt = params.target;
    if (att === undefined || att.IsNull() || tgt === undefined || tgt.IsNull() || !tgt.IsAlive()) return;
    const attIdx = SoA.uEntIdx(att);
    const ownerDrivers = attIdx > 0 ? S.pool.driversByOwner[attIdx] : undefined;
    if (ownerDrivers === undefined) return;

    const tgtIdx = SoA.uEntIdx(tgt);
    const now = GameRules.GetGameTime();
    const atkDmg = params.damage ?? 0;

    for (let i = 0; i < ownerDrivers.length; i++) {
        const ctx = ownerDrivers[i];
        if (ctx.mod.IsNull() || ctx.runtimeAbility.IsNull()) continue;
        const h = MUTATOR_HANDLERS[ctx.mutatorIdx];
        if (h?.onAttackLanded === undefined) continue;
        // Only orb drivers spend attack tokens. A passive counting ordinary
        // hits does not need a global lookup of its cast metadata.
        const isOrb = ctx.driverMode === "ATTACK_ORB" &&
            isOrbHitForDriver(ctx, findMetaByCtx(ctx), tgtIdx, now, true);
        h.onAttackLanded(ctx, tgt, atkDmg, isOrb, ARBITER_API);
    }
}

function syncOwnerHubSubscription(owner: CDOTA_BaseNPC_Hero, ownerIdx: number): void {
    const curSub = S.pool.ownerSubMod[ownerIdx];
    let replacement: OmgMod.modifier_ot_mutator_slot_driver | undefined;
    const drivers = S.pool.drivers;
    for (let i = 0; i < drivers.length; i++) {
        const c = drivers[i];
        if (c.ownerEntIdx === ownerIdx && !c.mod.IsNull()) {
            if (c.mod === curSub) {
                HubMod.UnitEventHub.subscribeSource(owner, "ON_ABILITY_FULLY_CAST", c.mod, onHubAbilityFullyCast, true);
                HubMod.UnitEventHub.subscribeSource(owner, "ON_ATTACK_LANDED", c.mod, onHubAttackLanded, true);
                return;
            }
            if (replacement === undefined) {
                replacement = c.mod;
            }
        }
    }
    if (curSub !== undefined) {
        HubMod.UnitEventHub.unsubscribeMod(owner, curSub);
        S.pool.ownerSubMod[ownerIdx] = undefined;
    }
    if (replacement !== undefined) {
        S.pool.ownerSubMod[ownerIdx] = replacement;
        HubMod.UnitEventHub.subscribeSource(owner, "ON_ABILITY_FULLY_CAST", replacement, onHubAbilityFullyCast, true);
        HubMod.UnitEventHub.subscribeSource(owner, "ON_ATTACK_LANDED", replacement, onHubAttackLanded, true);
    }
}

/** Static `this: void` pcall trampolines grouped in one object (`1` module slot). */
const FFI = {
    parkVisualPhantom(this: void, handle: number): void {
        if (handle <= 0) return;
        const slotIdx = handle & 0x0f;
        const gen = handle >>> 4;
        if (slotIdx < 0 || slotIdx >= S.pool.phantoms.length) return;
        const slot = S.pool.phantoms[slotIdx];
        if (slot.active && slot.gen === gen) {
            parkPhantomPoolSlot(S.pool.phantoms, slotIdx);
        }
    },
    createPhantomActor(this: void): CDOTA_BaseNPC | undefined {
        return CreateUnitByName(
            "npc_ot_omg_phantom_actor",
            Vector(S.PARK_X, S.PARK_Y, S.PARK_Z),
            false,
            undefined,
            undefined,
            DotaTeam.GOODGUYS,
        );
    },
    callGetCastAnim(this: void, luaAb: CDOTA_Ability_Lua): GameActivity {
        return luaAb.GetCastAnimation();
    },
    callGetChanAnim(this: void, luaAb: LuaChannelAbility): GameActivity {
        return luaAb.GetChannelAnimation!();
    },
    setStandZeroAlpha(this: void, stand: CDOTA_BaseNPC): void {
        const r = stand as RenderModeNpc;
        r.SetRenderMode?.(1);
        r.SetRenderAlpha?.(0);
    },
    createStandUnit(this: void, owner: CDOTA_BaseNPC_Hero): CDOTA_BaseNPC | undefined {
        return CreateUnitByName(
            "npc_ot_omg_vfx_carrier",
            Vector(S.PARK_X, S.PARK_Y, S.PARK_Z),
            false,
            owner,
            owner,
            owner.GetTeamNumber(),
        );
    },
    invokePhaseStart(this: void, ability: CDOTABaseAbility): boolean {
        return (ability as CDOTA_Ability_Lua).OnAbilityPhaseStart();
    },
    invokeSpellStart(this: void, ability: CDOTABaseAbility): void {
        (ability as CDOTA_Ability_Lua).OnSpellStart();
    },
    invokeNotifySyntheticCast(
        this: void,
        caster: CDOTA_BaseNPC_Hero,
        ability: CDOTABaseAbility,
        target: CDOTA_BaseNPC | undefined,
        skipMod: CDOTA_Buff | undefined,
    ): void {
        HubMod.UnitEventHub.notifySyntheticAbilityFullyCast(caster, ability, target, skipMod);
    },
    prepareProjectedCastVectorAndCtx(
        caster: CDOTA_BaseNPC_Hero,
        abIdx: number,
        beh: number,
        opts: ProjectedCastOpts,
        aimX: number,
        aimY: number,
        movedOrigin: boolean,
        origPos: Vector,
        now: number,
    ): void {
        const aimDx = aimX - opts.originX;
        const aimDy = aimY - opts.originY;
        const aimDistSq = aimDx * aimDx + aimDy * aimDy;
        let fwdX: number;
        let fwdY: number;
        if (!opts.preserveCasterAngles && aimDistSq > 4) {
            const invLen = 1.0 / Math.sqrt(aimDistSq);
            fwdX = aimDx * invLen;
            fwdY = aimDy * invLen;
        } else {
            const cFwd = caster.GetForwardVector();
            const fLen = Math.sqrt(cFwd.x * cFwd.x + cFwd.y * cFwd.y);
            fwdX = fLen > 1e-4 ? cFwd.x / fLen : 1;
            fwdY = fLen > 1e-4 ? cFwd.y / fLen : 0;
        }
        if ((beh & AbilityBehavior.VECTOR_TARGETING) !== 0) {
            let vx = opts.vecEndX;
            let vy = opts.vecEndY;
            if (opts.hasVecEnd !== true || vx === undefined || vy === undefined) {
                const dLen = Math.sqrt(aimDistSq);
                const ddx = dLen > 1 ? aimDx / dLen : fwdX;
                const ddy = dLen > 1 ? aimDy / dLen : fwdY;
                vx = aimX + ddx * 280;
                vy = aimY + ddy * 280;
            }
            OverhaulHooks.onVectorTargetOrder?.(abIdx, vx, vy);
        }
        (
            globalThis as unknown as {
                __otLastSyntheticCastCtx?: { abIdx: number; x: number; y: number; dx: number; dy: number; at: number };
            }
        ).__otLastSyntheticCastCtx = {
            abIdx,
            x: movedOrigin ? opts.originX : origPos.x,
            y: movedOrigin ? opts.originY : origPos.y,
            dx: fwdX,
            dy: fwdY,
            at: now,
        };
    },
    performAttack(
        this: void,
        attacker: CDOTA_BaseNPC,
        victim: CDOTA_BaseNPC,
        useCastOrb: boolean,
        trueStrike: boolean,
    ): void {
        attacker.PerformAttack(victim, useCastOrb, true, true, true, false, false, trueStrike);
    },
    applyDamage(this: void, opts: ApplyDamageOptions): number {
        return ApplyDamage(opts);
    },
    invokeVoidCb(this: void, cb: () => void): void {
        cb();
    },
    invokeDeferredProjectedCast(this: void, opts: ProjectedCastOpts): void {
        ARBITER_API.executeProjectedCast(opts);
    },
};

function isEligibleVisualPhantomOwner(owner: CDOTA_BaseNPC_Hero, ownerIdx: number): boolean {
    if (ownerIdx <= 0 || owner.IsNull()) return false;
    if (ownerIdx === commanderEntIdx || SoA.hasUnitFlag(ownerIdx, SoA.UnitFlag.IS_COMMANDER)) {
        return true;
    }
    if (typeof owner.IsRealHero === "function" && owner.IsRealHero()) {
        return true;
    }
    return Dresser.getDressedUnitCustomRig(owner) !== "";
}

function applyVisualPhantomTeamTint(
    u: CDOTA_BaseNPC,
    slot: PhantomPoolSlot,
    ownerTeam: number,
    force: boolean,
): void {
    if (!force && slot.ownerTeam === ownerTeam) {
        return;
    }
    slot.ownerTeam = ownerTeam;
    const isFoe = ownerTeam === DotaTeam.BADGUYS;
    Dresser.applyCustomPhantomRender(
        u,
        isFoe ? S.PHANTOM_FOE_R : S.PHANTOM_ALLY_R,
        isFoe ? S.PHANTOM_FOE_G : S.PHANTOM_ALLY_G,
        isFoe ? S.PHANTOM_FOE_B : S.PHANTOM_ALLY_B,
        S.PHANTOM_ALPHA,
    );
}

function ensurePhantomUnitAtSlot(slotIdx: number, owner: CDOTA_BaseNPC_Hero): CDOTA_BaseNPC | undefined {
    const ownerIdx = SoA.uEntIdx(owner);
    if (!isEligibleVisualPhantomOwner(owner, ownerIdx)) {
        return undefined;
    }
    if (S.pool.phantomSchemaVer !== 3) {
        destroyPhantomPool();
        S.pool.phantomSchemaVer = 3;
    }
    const slot = S.pool.phantoms[slotIdx];
    if (slot === undefined) {
        return undefined;
    }
    const heroName = owner.GetUnitName();
    const skinWaiting = NoDraw.hasNoDrawLease(owner, "skin_wait");
    const skinKey = skinWaiting ? "" : Dresser.getDressedUnitSkinKey(owner);
    const cmdHero = getRuntimeHost()?.getCommander();
    const ownerTeam = owner.GetTeamNumber();

    if (slot.unit !== undefined && !slot.unit.IsNull() && slot.unit.IsAlive()) {
        if (slot.unit.GetUnitName() === "npc_ot_omg_phantom_actor") {
            const existing = slot.unit;
            if (!existing.HasModifier(OmgMod.modifier_ot_mutator_phantom_visual.name)) {
                existing.AddNewModifier(existing, undefined, OmgMod.modifier_ot_mutator_phantom_visual.name, S.EMPTY_KV);
            }
            const sameHero = slot.heroName === heroName;
            const sameSkin = skinKey === "" || slot.skinKey === skinKey;
            if (sameHero && sameSkin) {
                applyVisualPhantomTeamTint(existing, slot, ownerTeam, false);
                return existing;
            }
            if (slot.lastGesture !== undefined) {
                existing.RemoveGesture(slot.lastGesture);
                slot.lastGesture = undefined;
            }
            if (slot.echoAnimParity === true) {
                existing.RemoveGesture(GameActivity.DOTA_IDLE);
                slot.echoAnimParity = false;
            }
            slot.mirroredTransformMdl = "";
            existing.AddEffects(S.EF_NOINTERP);
            NoDraw.acquireNoDraw(existing, "omg_pool");
            Dresser.cleanupUnitAttachments(existing, false);
            Dresser.dressSpawnedIllusionOrClone(existing, owner, cmdHero);
            applyVisualPhantomTeamTint(existing, slot, ownerTeam, true);
            slot.heroName = heroName;
            slot.skinKey = skinWaiting ? "" : Dresser.getDressedUnitSkinKey(owner);
            existing.SetAbsOrigin(Vector(S.PARK_X, S.PARK_Y, S.PARK_Z));
            return existing;
        }
    }
    if (slot.blurPfx !== undefined) {
        ParticleManager.DestroyParticle(slot.blurPfx, true);
        ParticleManager.ReleaseParticleIndex(slot.blurPfx);
        slot.blurPfx = undefined;
    }
    slot.lastGesture = undefined;
    slot.mirroredTransformMdl = "";
    slot.heroName = "";
    slot.skinKey = "";
    slot.active = false;
    slot.pinned = false;
    slot.expiresAt = 0;
    slot.clearNoInterpAt = 0;
    slot.gestureClearAt = 0;
    slot.castFaceUntil = 0;
    if (slot.unit !== undefined && !slot.unit.IsNull()) {
        safeRemoveEntity(slot.unit);
    }
    slot.unit = undefined;

    setInProxySpawnFlag(true);
    const [ok, created] = pcall(FFI.createPhantomActor);
    setInProxySpawnFlag(false);
    if (!ok || created === undefined || created.IsNull()) {
        return undefined;
    }

    const eIdx = SoA.uEntIdx(created);
    if (eIdx >= 0) {
        SoA.clearUnitFlag(eIdx, SoA.UnitFlag.PERSISTENT);
        SoA.setUnitFlag(eIdx, SoA.UnitFlag.OMG_PROXY | SoA.UnitFlag.COSMETIC_PROP);
    }
    created.AddEffects(S.EF_NOINTERP);
    NoDraw.acquireNoDraw(created, "omg_pool");
    created.AddNewModifier(created, undefined, OmgMod.modifier_ot_mutator_phantom_visual.name, S.EMPTY_KV);
    Dresser.dressSpawnedIllusionOrClone(created, owner, cmdHero);
    applyVisualPhantomTeamTint(created, slot, ownerTeam, true);
    slot.heroName = heroName;
    slot.skinKey = skinWaiting ? "" : Dresser.getDressedUnitSkinKey(owner);
    created.SetAbsOrigin(Vector(S.PARK_X, S.PARK_Y, S.PARK_Z));
    slot.unit = created;
    slot.active = false;
    slot.pinned = false;
    return created;
}

function parkPhantomPoolSlot(pool: PhantomPoolSlot[], slotIdx: number): void {
    const slot = pool[slotIdx];
    if (slot === undefined) return;
    const nextGen = (slot.gen + 1) & 0x7fffff;
    slot.gen = nextGen !== 0 ? nextGen : 1;
    slot.active = false;
    slot.pinned = false;
    slot.expiresAt = 0;
    slot.clearNoInterpAt = 0;
    slot.gestureClearAt = 0;
    slot.castFaceUntil = 0;
    if (slot.blurPfx !== undefined) {
        ParticleManager.DestroyParticle(slot.blurPfx, true);
        ParticleManager.ReleaseParticleIndex(slot.blurPfx);
        slot.blurPfx = undefined;
    }
    const u = slot.unit;
    if (u !== undefined && !u.IsNull()) {
        if (slot.lastGesture !== undefined) {
            u.RemoveGesture(slot.lastGesture);
            slot.lastGesture = undefined;
        }
        if (slot.echoAnimParity !== undefined) {
            u.RemoveGesture(GameActivity.DOTA_IDLE);
            slot.echoAnimParity = false;
        }
        u.AddEffects(S.EF_NOINTERP);
        u.Interrupt();
        NoDraw.acquireNoDraw(u, "omg_pool");
        u.SetAbsOrigin(Vector(S.PARK_X, S.PARK_Y, S.PARK_Z));
    }
}

function destroyPhantomSubPool(pool: PhantomPoolSlot[]): void {
    for (let i = 0; i < pool.length; i++) {
        parkPhantomPoolSlot(pool, i);
        const u = pool[i].unit;
        pool[i].unit = undefined;
        pool[i].heroName = "";
        pool[i].skinKey = "";
        if (u !== undefined && !u.IsNull()) {
            safeRemoveEntity(u);
        }
    }
}

export function destroyPhantomPool(): void {
    destroyPhantomSubPool(S.pool.phantoms);
    destroyPhantomSubPool(S.pool.attackEchoPhantoms);
}

function syncPhantomOwnerModelAndScale(
    u: CDOTA_BaseNPC,
    owner: CDOTA_BaseNPC,
    slot: PhantomPoolSlot,
    scaleMult: number,
): void {
    const ownerScale = owner.GetModelScale();
    const targetScale = ownerScale > 0 ? ownerScale * scaleMult : scaleMult;
    const ownerMdl = owner.GetModelName() ?? "";
    const baseRig = Dresser.getDressedUnitCustomRig(u);
    if (
        ownerMdl !== "" &&
        baseRig !== "" &&
        ownerMdl !== baseRig &&
        !Dresser.isPlaceholderHeroModelName(ownerMdl)
    ) {
        if (slot.mirroredTransformMdl !== ownerMdl || (u.GetModelName() ?? "") !== ownerMdl) {
            Dresser.syncOmgPhantomShapeshift(u, ownerMdl, true, targetScale);
            applyVisualPhantomTeamTint(u, slot, slot.ownerTeam, true);
            slot.mirroredTransformMdl = ownerMdl;
        } else if (targetScale > 0 && Math.abs(u.GetModelScale() - targetScale) > 0.005) {
            u.SetModelScale(targetScale);
        }
    } else {
        if (slot.mirroredTransformMdl !== "") {
            slot.mirroredTransformMdl = "";
            Dresser.syncOmgPhantomShapeshift(u, baseRig, false, targetScale);
            applyVisualPhantomTeamTint(u, slot, slot.ownerTeam, true);
        } else if (targetScale > 0 && Math.abs(u.GetModelScale() - targetScale) > 0.005) {
            u.SetModelScale(targetScale);
        }
    }
}

function resolveAttackEchoSkinKey(owner: CDOTA_BaseNPC): string {
    if (NoDraw.hasNoDrawLease(owner, "skin_wait")) {
        return "";
    }
    const dressedKey = Dresser.getDressedUnitSkinKey(owner);
    if (dressedKey !== "" && dressedKey !== "||1") {
        return dressedKey;
    }
    return owner.GetModelName() ?? "";
}

function ensureAttackEchoUnitAtSlot(slotIdx: number, owner: CDOTA_BaseNPC): CDOTA_BaseNPC | undefined {
    if (S.pool.attackEchoSchemaVer !== 1) {
        destroyPhantomSubPool(S.pool.attackEchoPhantoms);
        S.pool.attackEchoSchemaVer = 1;
    }
    const slot = S.pool.attackEchoPhantoms[slotIdx];
    if (slot === undefined) {
        return undefined;
    }
    const ownerName = owner.GetUnitName();
    const skinKey = resolveAttackEchoSkinKey(owner);
    const cmdHero = getRuntimeHost()?.getCommander();

    if (slot.unit !== undefined && !slot.unit.IsNull() && slot.unit.IsAlive()) {
        if (slot.unit.GetUnitName() === "npc_ot_omg_phantom_actor") {
            const existing = slot.unit;
            if (!existing.HasModifier(modifier_ot_harpoon_echo_phantom.name)) {
                existing.AddNewModifier(existing, undefined, modifier_ot_harpoon_echo_phantom.name, S.EMPTY_KV);
            }
            const sameHero = slot.heroName === ownerName;
            const sameSkin = skinKey === "" || slot.skinKey === skinKey;
            if (sameHero && sameSkin) {
                return existing;
            }
            if (slot.lastGesture !== undefined) {
                existing.RemoveGesture(slot.lastGesture);
                slot.lastGesture = undefined;
            }
            if (slot.echoAnimParity === true) {
                existing.RemoveGesture(GameActivity.DOTA_IDLE);
                slot.echoAnimParity = false;
            }
            slot.mirroredTransformMdl = "";
            existing.AddEffects(S.EF_NOINTERP);
            NoDraw.acquireNoDraw(existing, "omg_pool");
            Dresser.cleanupUnitAttachments(existing, false);
            Dresser.dressSpawnedIllusionOrClone(existing, owner, cmdHero);
            Dresser.applyCustomPhantomRender(existing, S.ECHO_TINT_R, S.ECHO_TINT_G, S.ECHO_TINT_B, S.ECHO_ALPHA);
            slot.heroName = ownerName;
            slot.skinKey = resolveAttackEchoSkinKey(owner);
            existing.SetAbsOrigin(Vector(S.PARK_X, S.PARK_Y, S.PARK_Z));
            return existing;
        }
    }

    slot.lastGesture = undefined;
    slot.mirroredTransformMdl = "";
    slot.heroName = "";
    slot.skinKey = "";
    slot.active = false;
    slot.expiresAt = 0;
    slot.clearNoInterpAt = 0;
    if (slot.unit !== undefined && !slot.unit.IsNull()) {
        safeRemoveEntity(slot.unit);
    }
    slot.unit = undefined;

    setInProxySpawnFlag(true);
    const [ok, created] = pcall(FFI.createPhantomActor);
    setInProxySpawnFlag(false);
    if (!ok || created === undefined || created.IsNull()) {
        return undefined;
    }

    const eIdx = SoA.uEntIdx(created);
    if (eIdx >= 0) {
        SoA.clearUnitFlag(eIdx, SoA.UnitFlag.PERSISTENT);
        SoA.setUnitFlag(eIdx, SoA.UnitFlag.OMG_PROXY | SoA.UnitFlag.COSMETIC_PROP);
    }
    created.AddEffects(S.EF_NOINTERP);
    NoDraw.acquireNoDraw(created, "omg_pool");
    created.AddNewModifier(created, undefined, modifier_ot_harpoon_echo_phantom.name, S.EMPTY_KV);
    Dresser.dressSpawnedIllusionOrClone(created, owner, cmdHero);
    Dresser.applyCustomPhantomRender(created, S.ECHO_TINT_R, S.ECHO_TINT_G, S.ECHO_TINT_B, S.ECHO_ALPHA);
    slot.heroName = ownerName;
    slot.skinKey = resolveAttackEchoSkinKey(owner);
    created.SetAbsOrigin(Vector(S.PARK_X, S.PARK_Y, S.PARK_Z));
    slot.unit = created;
    slot.active = false;
    return created;
}

/**
 * Spawns a crisp, zero-smoke attack echo phantom in the dedicated `8`-slot `attackEchoPhantoms` sub-pool
 * for `item_harpoon` chained backstab strikes, supporting Commander, Manta Strong Illusions, and enemy hero/boss units.
 */
export function spawnAttackEchoPhantom(
    owner: CDOTA_BaseNPC,
    target: CDOTA_BaseNPC,
    strikeIdx: number,
    durationSec = S.ECHO_DEFAULT_DUR,
): void {
    if (
        !IsServer() ||
        owner === undefined ||
        owner.IsNull() ||
        !owner.IsAlive() ||
        target === undefined ||
        target.IsNull() ||
        !target.IsAlive() ||
        SoA.hasEntFlag(
            owner,
            SoA.UnitFlag.DEFEATED | SoA.UnitFlag.BANISHED,
        )
    ) {
        return;
    }
    const now = GameRules.GetGameTime();
    const ownerName = owner.GetUnitName();
    const skinKey = resolveAttackEchoSkinKey(owner);
    const pool = S.pool.attackEchoPhantoms;
    const poolLen = pool.length;
    let exactParkedIdx = -1;
    let emptyParkedIdx = -1;
    let lruParkedIdx = -1;
    let lruParkedAt = 1e18;
    let exactExpiredIdx = -1;
    let lruExpiredIdx = -1;
    let lruExpiredAt = 1e18;
    let lruActiveIdx = 0;
    let lruActiveAt = 1e18;
    for (let i = 0; i < poolLen; i++) {
        const sl = pool[i];
        const unitAlive = sl.unit !== undefined && !sl.unit.IsNull() && sl.unit.IsAlive();
        const exactMatch =
            unitAlive && sl.heroName === ownerName && (skinKey === "" || sl.skinKey === skinKey);
        if (!sl.active) {
            if (exactMatch) {
                exactParkedIdx = i;
                break;
            }
            if (emptyParkedIdx < 0 && (sl.unit === undefined || sl.unit.IsNull())) {
                emptyParkedIdx = i;
            }
            if (sl.leasedAt < lruParkedAt) {
                lruParkedAt = sl.leasedAt;
                lruParkedIdx = i;
            }
        } else if (now >= sl.expiresAt) {
            if (exactExpiredIdx < 0 && exactMatch) {
                exactExpiredIdx = i;
            }
            if (sl.leasedAt < lruExpiredAt) {
                lruExpiredAt = sl.leasedAt;
                lruExpiredIdx = i;
            }
        } else if (sl.leasedAt < lruActiveAt) {
            lruActiveAt = sl.leasedAt;
            lruActiveIdx = i;
        }
    }
    const slotIdx =
        exactParkedIdx >= 0
            ? exactParkedIdx
            : emptyParkedIdx >= 0
              ? emptyParkedIdx
              : lruParkedIdx >= 0
                ? lruParkedIdx
                : exactExpiredIdx >= 0
                  ? exactExpiredIdx
                  : lruExpiredIdx >= 0
                    ? lruExpiredIdx
                    : lruActiveIdx;
    const wasActiveThisTick = pool[slotIdx].active;
    if (wasActiveThisTick) {
        parkPhantomPoolSlot(pool, slotIdx);
    }
    const u = ensureAttackEchoUnitAtSlot(slotIdx, owner);
    if (u === undefined || u.IsNull()) {
        return;
    }

    const slot = pool[slotIdx];
    const effDur = durationSec > 0 ? durationSec : S.ECHO_DEFAULT_DUR;
    const nextGen = (slot.gen + 1) & 0x7fffff;
    slot.gen = nextGen !== 0 ? nextGen : 1;
    slot.active = true;
    slot.leasedAt = now;
    slot.expiresAt = now + effDur;

    syncPhantomOwnerModelAndScale(u, owner, slot, 1.0);
    Dresser.applyCustomPhantomRender(u, S.ECHO_TINT_R, S.ECHO_TINT_G, S.ECHO_TINT_B, S.ECHO_ALPHA);

    const tgtPos = target.GetAbsOrigin();
    const tgtFwd = target.GetForwardVector();
    let rearX = -tgtFwd.x;
    let rearY = -tgtFwd.y;
    let rLen = Math.sqrt(rearX * rearX + rearY * rearY);
    if (rLen <= 0.01) {
        const oPos = owner.GetAbsOrigin();
        rearX = oPos.x - tgtPos.x;
        rearY = oPos.y - tgtPos.y;
        rLen = Math.sqrt(rearX * rearX + rearY * rearY);
    }
    const baseDirX = rLen > 0.01 ? rearX / rLen : -1;
    const baseDirY = rLen > 0.01 ? rearY / rLen : 0;

    const offsets = S.ATTACK_ECHO_OFFSETS_DEG;
    const idx = Math.max(0, Math.floor(strikeIdx)) % offsets.length;
    const rad = offsets[idx] * (Math.PI / 180);
    const cosA = Math.cos(rad);
    const sinA = Math.sin(rad);
    const dirX = baseDirX * cosA - baseDirY * sinA;
    const dirY = baseDirX * sinA + baseDirY * cosA;

    const standOff = Math.max(
        S.ECHO_MIN_STANDOFF,
        target.GetPaddedCollisionRadius() + owner.GetPaddedCollisionRadius() + S.ECHO_HULL_PAD,
    );
    const [echoX, echoY, echoZ] = ARBITER_API.clampToActiveArena(
        u,
        tgtPos.x + dirX * standOff,
        tgtPos.y + dirY * standOff,
    );
    const rawFaceDx = tgtPos.x - echoX;
    const rawFaceDy = tgtPos.y - echoY;
    const hasFaceSpan = rawFaceDx * rawFaceDx + rawFaceDy * rawFaceDy > 1;

    orientProxyUnit(
        u,
        echoX,
        echoY,
        echoZ,
        hasFaceSpan ? rawFaceDx : -dirX,
        hasFaceSpan ? rawFaceDy : -dirY,
        now,
        slot,
        undefined,
        owner,
    );
    NoDraw.releaseNoDraw(u, "omg_pool");

    if (slot.lastGesture !== undefined) {
        u.RemoveGesture(slot.lastGesture);
    }
    u.RemoveGesture(GameActivity.DOTA_IDLE);
    if (wasActiveThisTick) {
        const nextParity = !(slot.echoAnimParity === true);
        slot.echoAnimParity = nextParity;
        if (nextParity) {
            u.StartGesture(GameActivity.DOTA_IDLE);
        }
    } else {
        slot.echoAnimParity = false;
    }
    slot.lastGesture = GameActivity.DOTA_ATTACK;
    u.StartGestureWithPlaybackRate(GameActivity.DOTA_ATTACK, S.ECHO_ATTACK_RATE);
    ensureArbiterThinkRunning();
}

function lookupKvActivityEnum(kvActStr: string): GameActivity | undefined {
    if (kvActStr === "") return undefined;
    const hit = S.ACT_BY_KV_NAME[kvActStr];
    if (hit !== undefined) return hit;
    const gVal = (globalThis as Record<string, unknown>)[kvActStr];
    if (typeof gVal === "number" && gVal > 0) {
        S.ACT_BY_KV_NAME[kvActStr] = gVal as GameActivity;
        return gVal as GameActivity;
    }
    return undefined;
}

function resolveCastGesture(
    owner: CDOTA_BaseNPC_Hero | undefined,
    castAb: CDOTABaseAbility | undefined,
    wantChannel: boolean,
): GameActivity {
    if (castAb === undefined || castAb.IsNull()) {
        return wantChannel ? GameActivity.DOTA_CHANNEL_ABILITY_1 : GameActivity.DOTA_CAST_ABILITY_1;
    }
    const abName = castAb.GetAbilityName();
    const clsTbl = abName !== "" ? ((globalThis as Record<string, unknown>)[abName] as Record<string, unknown> | undefined) : undefined;
    const luaAb = castAb as LuaChannelAbility;
    if (
        wantChannel &&
        clsTbl !== undefined &&
        typeof rawget(clsTbl, "GetChannelAnimation") === "function"
    ) {
        const [okCh, chAct] = pcall(FFI.callGetChanAnim, luaAb);
        if (okCh && typeof chAct === "number" && chAct > 0) {
            return chAct;
        }
    }
    if (clsTbl !== undefined && typeof rawget(clsTbl, "GetCastAnimation") === "function") {
        const [ok, act] = pcall(FFI.callGetCastAnim, luaAb);
        if (ok && typeof act === "number" && act > 0) {
            if (wantChannel) {
                for (let i = 0; i < 6; i++) {
                    if (S.CAST_ACT_BY_SLOT[i] === act) return S.CHAN_ACT_BY_SLOT[i];
                }
            }
            return act;
        }
    }

    if (abName !== "") {
        const cache = wantChannel ? S.chanAnimCache : S.castAnimCache;
        const cached = cache[abName];
        if (cached !== undefined) {
            return cached;
        }
        const [okKv, rawKv] = pcall(GetAbilityKeyValuesByName, abName);
        if (okKv && typeof rawKv === "object" && rawKv !== null) {
            const kv = rawKv as Record<string, unknown>;
            const castStr = typeof kv.AbilityCastAnimation === "string" ? kv.AbilityCastAnimation : "";
            const chanStr = typeof kv.AbilityChannelAnimation === "string" ? kv.AbilityChannelAnimation : "";
            const castAct = lookupKvActivityEnum(castStr);
            let chanAct = lookupKvActivityEnum(chanStr);
            if (chanAct === undefined && castAct !== undefined) {
                for (let i = 0; i < 6; i++) {
                    if (S.CAST_ACT_BY_SLOT[i] === castAct) {
                        chanAct = S.CHAN_ACT_BY_SLOT[i];
                        break;
                    }
                }
            }
            if (castAct !== undefined) {
                S.castAnimCache[abName] = castAct;
            }
            if (chanAct !== undefined) {
                S.chanAnimCache[abName] = chanAct;
            }
            const resolved = wantChannel ? (chanAct ?? castAct) : castAct;
            if (resolved !== undefined) {
                return resolved;
            }
        }
    }

    const ownerAb = owner !== undefined && !owner.IsNull() && abName !== "" ? owner.FindAbilityByName(abName) : undefined;
    const refAb = ownerAb !== undefined && !ownerAb.IsNull() ? ownerAb : castAb;
    const rawSlot =
        refAb.GetAbilityType() === AbilityTypes.ULTIMATE
            ? 5
            : Math.max(0, Math.min(5, refAb.GetAbilityIndex()));
    const fallback = wantChannel ? S.CHAN_ACT_BY_SLOT[rawSlot] : S.CAST_ACT_BY_SLOT[rawSlot];
    if (abName !== "") {
        if (wantChannel) S.chanAnimCache[abName] = fallback;
        else S.castAnimCache[abName] = fallback;
    }
    return fallback;
}

function orientProxyUnit(
    u: CDOTA_BaseNPC,
    x: number,
    y: number,
    z: number,
    fwdX: number,
    fwdY: number,
    now: number,
    phantomSlot?: PhantomPoolSlot,
    standSlot?: StandPoolSlot,
    ownerFallback?: CDOTA_BaseNPC,
    smoothGlide?: boolean,
): void {
    const prev = u.GetAbsOrigin();
    const dx = x - prev.x;
    const dy = y - prev.y;
    const d2 = dx * dx + dy * dy;
    const suppressNoInterp = smoothGlide === true && d2 <= 6400;
    if (!suppressNoInterp && d2 > 16) {
        u.AddEffects(S.EF_NOINTERP);
        if (phantomSlot !== undefined) {
            phantomSlot.clearNoInterpAt = now + 0.06;
        }
        if (standSlot !== undefined) {
            standSlot.clearNoInterpAt = now + 0.06;
        }
    } else if (
        suppressNoInterp &&
        phantomSlot !== undefined &&
        phantomSlot.clearNoInterpAt > 0 &&
        now >= phantomSlot.clearNoInterpAt
    ) {
        phantomSlot.clearNoInterpAt = 0;
        u.RemoveEffects(S.EF_NOINTERP);
    }
    let rx = fwdX;
    let ry = fwdY;
    let fLen = Math.sqrt(rx * rx + ry * ry);
    if (fLen <= 0.01) {
        const fb =
            ownerFallback ??
            (u.GetOwnerEntity() as CDOTA_BaseNPC | undefined) ??
            (u.GetTeamNumber() === DotaTeam.GOODGUYS ? getRuntimeHost()?.getCommander() : undefined);
        if (fb !== undefined && !fb.IsNull()) {
            const oFwd = fb.GetForwardVector();
            rx = oFwd.x;
            ry = oFwd.y;
            fLen = Math.sqrt(rx * rx + ry * ry);
        }
    }
    const nx = fLen > 0.01 ? rx / fLen : 1;
    const ny = fLen > 0.01 ? ry / fLen : 0;
    u.SetAbsOrigin(Vector(x, y, z));
    u.FaceTowards(Vector(x + nx * 200, y + ny * 200, z));
    u.SetForwardVector(Vector(nx, ny, 0));
}

function syncStandOwnerUpgrades(stand: CDOTA_BaseNPC, owner: CDOTA_BaseNPC_Hero): void {
    const minDmg = NativeStat.validateProjectedAttack(Math.max(0, owner.GetBaseDamageMin()), "stand minimum damage");
    const maxDmg = NativeStat.validateProjectedAttack(Math.max(minDmg, owner.GetBaseDamageMax()), "stand maximum damage");
    stand.SetBaseDamageMin(minDmg);
    stand.SetBaseDamageMax(maxDmg);

    if (owner.HasModifier(OmgMod.modifier_ot_omg_spell_upgrade.name)) {
        if (!stand.HasModifier(OmgMod.modifier_ot_omg_spell_upgrade.name)) {
            stand.AddNewModifier(owner, undefined, OmgMod.modifier_ot_omg_spell_upgrade.name, {});
        }
        stand.RemoveModifierByName(OmgMod.modifier_ot_external_spell_overrides.name);
    } else {
        stand.RemoveModifierByName(OmgMod.modifier_ot_omg_spell_upgrade.name);
        const external = OmgMod.modifier_ot_external_spell_overrides.name;
        if (!owner.HasModifier(external)) stand.RemoveModifierByName(external);
        else if (!stand.HasModifier(external)) stand.AddNewModifier(owner, undefined, external, S.EMPTY_KV);
    }

    const hasScepter =
        (typeof owner.HasScepter === "function" && owner.HasScepter()) ||
        owner.HasModifier("modifier_item_ultimate_scepter_consumed") ||
        owner.HasModifier("modifier_item_ultimate_scepter");
    if (hasScepter) {
        if (!stand.HasModifier("modifier_item_ultimate_scepter_consumed")) {
            stand.AddNewModifier(owner, undefined, "modifier_item_ultimate_scepter_consumed", {
                bonus_all_stats: 0,
                bonus_health: 0,
                bonus_mana: 0,
            });
        }
    } else {
        stand.RemoveModifierByName("modifier_item_ultimate_scepter_consumed");
    }

    if (owner.HasModifier("modifier_item_aghanims_shard")) {
        if (!stand.HasModifier("modifier_item_aghanims_shard")) {
            stand.AddNewModifier(owner, undefined, "modifier_item_aghanims_shard", {});
        }
    } else {
        stand.RemoveModifierByName("modifier_item_aghanims_shard");
    }

    OverhaulHooks.syncUnitOverhauls?.(stand);
}

function standSpellAmp(
    slot: StandPoolSlot,
    stand: CDOTA_BaseNPC,
    owner: CDOTA_BaseNPC_Hero,
    abilityName: string,
    level: number,
): number {
    const standIdx = SoA.uEntIdx(stand);
    if (standIdx >= 0) {
        SoA.UnitStateSoA.attrSpellAmpFrac[standIdx] = Common.resolveCasterAttrSpellAmpFrac(owner);
        SoA.UnitStateSoA.buildRevision[standIdx] = (SoA.UnitStateSoA.buildRevision[standIdx] ?? 0) + 1;
    }
    const ownerIdx = SoA.uEntIdx(owner);
    const ownerBuild = ownerIdx >= 0 ? (SoA.UnitStateSoA.buildRevision[ownerIdx] ?? 0) : -1;
    let ownerBaseAmpPct: number;
    if (
        ownerIdx >= 0 &&
        S.standOwnerAmpUnit[ownerIdx] === owner &&
        S.standOwnerAmpRev[ownerIdx] === ownerBuild &&
        S.standOwnerAmpPct[ownerIdx] !== undefined
    ) {
        ownerBaseAmpPct = S.standOwnerAmpPct[ownerIdx]!;
    } else {
        ownerBaseAmpPct = (owner.GetSpellAmplification(false) - getTempAttrSpellAmpDeltaFrac(owner)) * 100;
        if (ownerIdx >= 0) {
            S.standOwnerAmpUnit[ownerIdx] = owner;
            S.standOwnerAmpRev[ownerIdx] = ownerBuild;
            S.standOwnerAmpPct[ownerIdx] = ownerBaseAmpPct;
        }
    }
    // The stand is locked while measuring its native contribution. Cache its
    // baseline amp per mounted ability/level so combat stand casts do 0 C++ queries.
    const standKey = `${abilityName}:${level}`;
    if (slot.baseAmpKey !== standKey) {
        slot.baseAmpPct = stand.GetSpellAmplification(false) * 100;
        slot.baseAmpKey = standKey;
    }
    return ownerBaseAmpPct - slot.baseAmpPct;
}

function stripStandTransientModifiersAndDeactivate(stand: CDOTA_BaseNPC, slot: StandPoolSlot, keepCap: number): void {
    if (stand.HasModifier("modifier_slark_dark_pact")) {
        const dpAb = stand.FindAbilityByName("slark_dark_pact");
        if (dpAb !== undefined && !dpAb.IsNull() && dpAb.GetLevel() <= 0) {
            dpAb.SetLevel(1);
        }
    }
    for (let pass = 0; pass < 2; pass++) {
        const mods = stand.FindAllModifiers();
        let destroyedAny = false;
        for (let i = 0; i < mods.length; i++) {
            const m = mods[i];
            if (m === undefined || m.IsNull()) continue;
            const mn = m.GetName();
            if (
                mn !== OmgMod.modifier_ot_mutator_stand_state.name &&
                mn !== OmgMod.modifier_ot_omg_spell_upgrade.name &&
                mn !== OmgMod.modifier_ot_external_spell_overrides.name &&
                mn !== "modifier_item_ultimate_scepter_consumed" &&
                mn !== "modifier_item_aghanims_shard" &&
                mn !== "mod_ot_u_spell_safety_funnel" &&
                mn !== "mod_ot_u_hit_damage_funnel"
            ) {
                m.Destroy();
                destroyedAny = true;
            }
        }
        if (!destroyedAny) break;
    }
    for (let i = 0; i < slot.mountedNames.length; i++) {
        const oldAb = stand.FindAbilityByName(slot.mountedNames[i]);
        if (oldAb !== undefined && !oldAb.IsNull()) {
            const intr = oldAb.GetIntrinsicModifierName();
            if (intr !== undefined && intr !== "") {
                stand.RemoveModifierByName(intr);
            }
            oldAb.SetActivated(false);
            if (oldAb.GetLevel() > 0 && oldAb.NumModifiersUsingAbility() === 0) {
                oldAb.SetLevel(0);
            }
        }
    }
    for (let i = slot.mountedNames.length - 1; i >= 0 && slot.mountedNames.length > keepCap; i--) {
        const oldAb = stand.FindAbilityByName(slot.mountedNames[i]);
        if (oldAb === undefined || oldAb.IsNull()) {
            table.remove(slot.mountedNames, i + 1);
            slot.baseAmpKey = "";
        } else if (oldAb.NumModifiersUsingAbility() === 0) {
            stand.RemoveAbilityByHandle(oldAb);
            table.remove(slot.mountedNames, i + 1);
            slot.baseAmpKey = "";
        }
    }
}

function retireStandCarrier(slotIdx: number): void {
    const slot = S.pool.stands[slotIdx];
    if (slot === undefined) return;
    const u = slot.unit;
    slot.unit = undefined;
    slot.mountedNames.length = 0;
    slot.active = false;
    slot.lingeringUntil = 0;
    slot.clearNoInterpAt = 0;
    slot.baseAmpKey = "";
    slot.baseAmpPct = 0;
    if (u !== undefined && !u.IsNull()) {
        safeRemoveEntity(u);
    }
}

function ensureStandUnitAtSlot(slotIdx: number, owner: CDOTA_BaseNPC_Hero): CDOTA_BaseNPC | undefined {
    if (S.pool.standSchemaVer !== 2) {
        S.pool.standSchemaVer = 2;
        retireStandCarrier(0);
        retireStandCarrier(1);
    }
    const slot = S.pool.stands[slotIdx];
    const commanderOwned = owner.GetTeamNumber() === DotaTeam.GOODGUYS;
    if (slot.unit !== undefined && !slot.unit.IsNull() && slot.unit.IsAlive()) {
        SoA.setEntFlag(slot.unit, SoA.UnitFlag.COMMANDER_OWNED, commanderOwned);
        slot.unit.SetTeam(owner.GetTeamNumber());
        slot.unit.SetOwner(owner);
        if (slot.unit.GetMaxMana() < ClientTune.MUTATION_COMBAT_GEN.standMana) {
            slot.unit.SetMaxMana(ClientTune.MUTATION_COMBAT_GEN.standMana);
        }
        slot.unit.SetMana(slot.unit.GetMaxMana());
        syncStandOwnerUpgrades(slot.unit, owner);
        return slot.unit;
    }
    retireStandCarrier(slotIdx);

    setInProxySpawnFlag(true);
    const [ok, stand] = pcall(FFI.createStandUnit, owner);
    setInProxySpawnFlag(false);
    if (!ok || stand === undefined || stand.IsNull()) {
        return undefined;
    }

    const eIdx = SoA.uEntIdx(stand);
    if (eIdx >= 0) {
        SoA.clearUnitFlag(eIdx, SoA.UnitFlag.PERSISTENT);
        SoA.setUnitFlag(eIdx, SoA.UnitFlag.OMG_PROXY | SoA.UnitFlag.COSMETIC_PROP);
        SoA.setEntFlag(stand, SoA.UnitFlag.COMMANDER_OWNED, commanderOwned);
    }
    pcall(FFI.setStandZeroAlpha, stand);
    stand.SetMaxMana(ClientTune.MUTATION_COMBAT_GEN.standMana);
    stand.SetMana(ClientTune.MUTATION_COMBAT_GEN.standMana);
    const sMod = stand.AddNewModifier(owner, undefined, OmgMod.modifier_ot_mutator_stand_state.name, {});
    if (sMod !== undefined && !sMod.IsNull()) {
        sMod.SetStackCount(0);
    }
    syncStandOwnerUpgrades(stand, owner);
    stand.SetAbsOrigin(Vector(S.PARK_X, S.PARK_Y, S.PARK_Z));
    NoDraw.acquireNoDraw(stand, "omg_pool");
    slot.unit = stand;
    slot.active = false;
    return stand;
}

function mountAbilityOnStand(
    slotIdx: number,
    owner: CDOTA_BaseNPC_Hero,
    abilityName: string,
    level: number,
): CDOTABaseAbility | undefined {
    if (S.STAND_CRASH_BLACKLIST[abilityName] === 1) return undefined;
    const slot = S.pool.stands[slotIdx];
    let stand = slot.unit;
    if (stand === undefined || stand.IsNull()) return undefined;

    let ab = stand.FindAbilityByName(abilityName);
    if (ab === undefined || ab.IsNull()) {
        stripStandTransientModifiersAndDeactivate(stand, slot, 2);
        if (stand.GetAbilityCount() >= 26) {
            retireStandCarrier(slotIdx);
            stand = ensureStandUnitAtSlot(slotIdx, owner);
            if (stand === undefined || stand.IsNull()) {
                return undefined;
            }
        }
        ab = stand.AddAbility(abilityName);
        if ((ab === undefined || ab.IsNull()) && stand.GetAbilityCount() >= 20) {
            retireStandCarrier(slotIdx);
            stand = ensureStandUnitAtSlot(slotIdx, owner);
            if (stand !== undefined && !stand.IsNull()) {
                ab = stand.AddAbility(abilityName);
            }
        }
        if (ab !== undefined && !ab.IsNull() && slot.mountedNames.indexOf(abilityName) < 0) {
            slot.mountedNames.push(abilityName);
        }
    }
    if (stand === undefined || stand.IsNull() || ab === undefined || ab.IsNull()) {
        return undefined;
    }
    ab.SetHidden(false);
    ab.SetActivated(true);
    ab.SetLevel(Math.max(1, Math.min(ab.GetMaxLevel(), level)));
    ab.EndCooldown();
    const compPassives = S.COMPANION_PASSIVES[abilityName];
    if (compPassives !== undefined) {
        for (let i = 0; i < compPassives.length; i++) {
            const compName = compPassives[i];
            if (S.STAND_CRASH_BLACKLIST[compName] === 1) continue;
            let compAb = stand.FindAbilityByName(compName);
            if (compAb === undefined || compAb.IsNull()) {
                compAb = stand.AddAbility(compName);
                if (compAb !== undefined && !compAb.IsNull() && slot.mountedNames.indexOf(compName) < 0) {
                    slot.mountedNames.push(compName);
                }
            }
            if (compAb !== undefined && !compAb.IsNull()) {
                const ownerComp = owner.FindAbilityByName(compName);
                const compLv =
                    ownerComp !== undefined && !ownerComp.IsNull() && ownerComp.GetLevel() > 0
                        ? ownerComp.GetLevel()
                        : level;
                compAb.SetHidden(true);
                compAb.SetActivated(true);
                compAb.SetLevel(Math.max(1, Math.min(compAb.GetMaxLevel(), compLv)));
            }
        }
    }
    OverhaulHooks.syncUnitOverhauls?.(stand);
    return ab;
}

function parkStandSlot(slotIdx: number): void {
    const slot = S.pool.stands[slotIdx];
    if (slot === undefined) return;
    const nextGen = (slot.gen + 1) & 0x7fffff;
    slot.gen = nextGen !== 0 ? nextGen : 1;
    slot.active = false;
    slot.expiresAt = 0;
    slot.lingeringUntil = 0;
    slot.clearNoInterpAt = 0;
    slot.isChanneled = false;
    slot.abilityName = "";
    slot.potencyPct = 100;
    if (slot.phantomHandle !== 0) {
        const ph = slot.phantomHandle;
        slot.phantomHandle = 0;
        FFI.parkVisualPhantom(ph);
    }
    const stand = slot.unit;
    if (stand !== undefined && !stand.IsNull()) {
        const sIdx = SoA.uEntIdx(stand);
        if (sIdx >= 0) {
            SoA.clearUnitFlag(sIdx, SoA.UnitFlag.COMMANDER_OWNED);
            SoA.UnitStateSoA.attrSpellAmpFrac[sIdx] = 0;
            SoA.UnitStateSoA.buildRevision[sIdx] = (SoA.UnitStateSoA.buildRevision[sIdx] ?? 0) + 1;
        }
        stand.AddEffects(S.EF_NOINTERP);
        stand.InterruptChannel();
        stand.Interrupt();
        stand.Stop();
        stripStandTransientModifiersAndDeactivate(stand, slot, 3);
        const sMod = stand.FindModifierByName(OmgMod.modifier_ot_mutator_stand_state.name);
        if (sMod !== undefined && !sMod.IsNull()) {
            sMod.SetStackCount(0);
            (sMod as OmgMod.modifier_ot_mutator_stand_state).setAmount(0);
        }
        NoDraw.acquireNoDraw(stand, "omg_pool");
        stand.SetAbsOrigin(Vector(S.PARK_X, S.PARK_Y, S.PARK_Z));
        stand.RemoveEffects(S.EF_NOINTERP);
    }
}

function stepPooledProxies(now: number): boolean {
    let anyActiveProxy = false;
    for (let pass = 0; pass < 2; pass++) {
        const pool = pass === 0 ? S.pool.phantoms : S.pool.attackEchoPhantoms;
        for (let i = 0; i < pool.length; i++) {
            const p = pool[i];
            if (!p.active) continue;
            if (p.unit === undefined || p.unit.IsNull() || now >= p.expiresAt) {
                parkPhantomPoolSlot(pool, i);
            } else {
                anyActiveProxy = true;
                if (p.clearNoInterpAt > 0 && now >= p.clearNoInterpAt) {
                    p.clearNoInterpAt = 0;
                    p.unit.RemoveEffects(S.EF_NOINTERP);
                }
                if (p.gestureClearAt > 0 && now >= p.gestureClearAt) {
                    p.gestureClearAt = 0;
                    if (p.lastGesture !== undefined) {
                        p.unit.RemoveGesture(p.lastGesture);
                        p.lastGesture = undefined;
                    }
                    if (p.echoAnimParity === true) {
                        p.unit.RemoveGesture(GameActivity.DOTA_IDLE);
                        p.echoAnimParity = false;
                    }
                    if (p.pinned) {
                        p.unit.StartGesture(GameActivity.DOTA_IDLE);
                        p.echoAnimParity = true;
                    }
                }
            }
        }
    }

    for (let i = 0; i < 2; i++) {
        const st = S.pool.stands[i];
        if (!st.active) continue;
        const u = st.unit;
        if (u === undefined || u.IsNull()) {
            parkStandSlot(i);
            continue;
        }
        if (st.clearNoInterpAt > 0 && now >= st.clearNoInterpAt) {
            st.clearNoInterpAt = 0;
            u.RemoveEffects(S.EF_NOINTERP);
        }
        if (st.lingeringUntil > 0) {
            if (now >= st.lingeringUntil) {
                parkStandSlot(i);
            } else {
                anyActiveProxy = true;
            }
            continue;
        }
        if (st.isChanneled && now - st.leasedAt >= 0.20) {
            const chanEnded = !u.IsChanneling();
            const timedOut = now >= st.expiresAt;
            if (chanEnded || timedOut) {
                if (timedOut && u.IsChanneling()) {
                    u.InterruptChannel();
                }
                if (st.phantomHandle !== 0) {
                    const ph = st.phantomHandle;
                    st.phantomHandle = 0;
                    FFI.parkVisualPhantom(ph);
                }
                st.lingeringUntil = now + 3.6;
                anyActiveProxy = true;
                continue;
            }
        } else if (!st.isChanneled && now >= st.expiresAt) {
            parkStandSlot(i);
            continue;
        }
        anyActiveProxy = true;
    }
    return anyActiveProxy;
}

function clearDeferredSlot(d: DeferredCastSlot): void {
    d.active = false;
    d.kind = 0;
    d.fn = undefined;
    d.caster = undefined;
    d.ability = undefined;
    d.target = undefined;
}

function onArbiterThink(): number | undefined {
    const now = GameRules.GetGameTime();

    // 1. Drain due entries from the 64-slot deferred synthetic cast ring:
    if (S.pool.deferredCount > 0) {
        const curEpoch = S.pool.epochSeq;
        for (let i = 0; i < 64; i++) {
            const d = S.pool.deferredRing[i];
            if (!d.active) continue;
            if (d.epoch !== curEpoch) {
                clearDeferredSlot(d);
                S.pool.deferredCount = Math.max(0, S.pool.deferredCount - 1);
            } else if (now >= d.dueAt) {
                const kind = d.kind;
                const fn = d.fn;
                S.pool.deferredCount = Math.max(0, S.pool.deferredCount - 1);
                if (kind === 1) {
                    const sc = S.deferredExecScratch;
                    const fb = d.flagsBits ?? 0;
                    sc.caster = d.caster!;
                    sc.ability = d.ability!;
                    sc.target = d.target;
                    sc.originX = d.ox ?? 0;
                    sc.originY = d.oy ?? 0;
                    sc.originZ = d.oz ?? 128;
                    sc.cursorX = d.cx;
                    sc.cursorY = d.cy;
                    sc.cursorZ = d.cz;
                    sc.hasCursor = (fb & DEF_FLAGS.HAS_CURSOR) !== 0;
                    sc.vecEndX = d.vx;
                    sc.vecEndY = d.vy;
                    sc.hasVecEnd = (fb & DEF_FLAGS.HAS_VEC_END) !== 0;
                    sc.potencyPct = d.potencyPct ?? 100;
                    sc.ccDurScalePct = d.ccDurScalePct;
                    sc.preserveCasterAngles = (fb & DEF_FLAGS.PRESERVE_ANGLES) !== 0;
                    sc.pointBlankImpact = false;
                    clearDeferredSlot(d);
                    pcall(FFI.invokeDeferredProjectedCast, sc);
                    sc.caster = undefined as unknown as CDOTA_BaseNPC_Hero;
                    sc.ability = undefined as unknown as CDOTABaseAbility;
                    sc.target = undefined;
                } else {
                    clearDeferredSlot(d);
                    if (fn !== undefined) {
                        pcall(FFI.invokeVoidCb, fn);
                    }
                }
            }
        }
    }

    // 2. Step pooled Phantoms & Autonomous Stands:
    const anyActiveProxy = stepPooledProxies(now);

    if (anyActiveProxy || S.pool.deferredCount > 0) {
        return 0.035;
    }
    S.thinkRunning = false;
    return undefined;
}

function ensureArbiterThinkRunning(): void {
    if (S.thinkRunning || !IsServer()) return;
    const mode = GameRules?.GetGameModeEntity();
    if (mode === undefined || mode.IsNull()) return;
    S.thinkRunning = true;
    mode.SetContextThink("OtOmgArbiterThink", onArbiterThink, 0.035);
}

function sweepMutatorStatusModifiers(unit: CDOTA_BaseNPC | undefined): void {
    if (unit === undefined || unit.IsNull()) return;
    const mods = unit.FindAllModifiers();
    for (let i = 0; i < mods.length; i++) {
        const m = mods[i];
        if (m === undefined || m.IsNull()) continue;
        if (string.find(m.GetName(), "modifier_ot_mutator_o", 1, true)[0] === 1) {
            m.Destroy();
        }
    }
}

function claimNextDeferredRingSlot(dueAt: number): DeferredCastSlot {
    const ring = S.pool.deferredRing;
    let pickIdx = -1;
    let oldestIdx = 0;
    let oldestDue = ring[0].dueAt;
    for (let i = 0; i < 64; i++) {
        const idx = (S.pool.deferredCursor + i) & 63;
        const slot = ring[idx];
        if (!slot.active || slot.epoch !== S.pool.epochSeq) {
            pickIdx = idx;
            break;
        }
        if (slot.dueAt < oldestDue) {
            oldestDue = slot.dueAt;
            oldestIdx = idx;
        }
    }
    const slotIdx = pickIdx >= 0 ? pickIdx : oldestIdx;
    S.pool.deferredCursor = (slotIdx + 1) & 63;
    const slot = ring[slotIdx];
    if (!slot.active) {
        S.pool.deferredCount += 1;
    }
    clearDeferredSlot(slot);
    slot.active = true;
    slot.epoch = S.pool.epochSeq;
    slot.dueAt = dueAt;
    return slot;
}

function insertRankedByDist(
    units: CDOTA_BaseNPC[],
    dists: number[],
    cap: number,
    u: CDOTA_BaseNPC,
    dSq: number,
): void {
    let len = units.length;
    if (len >= cap && dSq >= dists[len - 1]) {
        return;
    }
    if (len < cap) {
        units.push(u);
        dists.push(dSq);
        len += 1;
    } else {
        units[len - 1] = u;
        dists[len - 1] = dSq;
    }
    let k = len - 1;
    while (k > 0 && dists[k] < dists[k - 1]) {
        const tu = units[k - 1];
        const td = dists[k - 1];
        units[k - 1] = units[k];
        dists[k - 1] = dists[k];
        units[k] = tu;
        dists[k] = td;
        k -= 1;
    }
}

export function enqueueProjectedCast(delaySec: number, opts: ProjectedCastOpts): void {
    const now = GameRules.GetGameTime();
    const slot = claimNextDeferredRingSlot(now + Math.max(0.03, delaySec));
    slot.kind = 1;
    slot.caster = opts.caster;
    slot.ability = opts.ability;
    slot.target = opts.target;
    slot.ox = opts.originX;
    slot.oy = opts.originY;
    slot.oz = opts.originZ;
    slot.cx = opts.cursorX;
    slot.cy = opts.cursorY;
    slot.cz = opts.cursorZ;
    slot.vx = opts.vecEndX;
    slot.vy = opts.vecEndY;
    slot.potencyPct = opts.potencyPct;
    slot.ccDurScalePct = opts.ccDurScalePct;
    let fb = 0;
    if (opts.hasCursor === true) fb |= DEF_FLAGS.HAS_CURSOR;
    if (opts.hasVecEnd === true) fb |= DEF_FLAGS.HAS_VEC_END;
    if (opts.preserveCasterAngles === true) fb |= DEF_FLAGS.PRESERVE_ANGLES;
    slot.flagsBits = fb;
    ensureArbiterThinkRunning();
}

const ARBITER_API: Common.OmgArbiterRuntimeApi & {
    enqueueProjectedCast(delaySec: number, opts: ProjectedCastOpts): void;
} = {
    lastDispatchedStandHandle: 0,

    signalPartner(ctx, to, target) {
        const drivers = S.pool.driversByOwner[ctx.ownerEntIdx];
        if (drivers === undefined || ctx.mod.IsNull()) return false;
        for (const other of drivers) {
            if (other.mutatorIdx !== to || other === ctx || other.mod.IsNull() || other.runtimeAbility.IsNull()) continue;
            const h = MUTATOR_HANDLERS[to];
            if (h?.onPartner !== undefined && h.onPartner(other, ctx.mutatorIdx, ARBITER_API, target) === true) return true;
        }
        return false;
    },

    now(): number {
        return GameRules.GetGameTime();
    },

    isInLiveOrDummyCombat(unit: CDOTA_BaseNPC | undefined): boolean {
        return HubMod.UnitEventHub.isUnitInActiveCombat(unit);
    },

    isPrepDummyPractice(_unit: CDOTA_BaseNPC | undefined): boolean {
        return false;
    },

    startThink(ctx: SlotDriverCtx, intervalSec: number): void {
        if (ctx.mod === undefined || ctx.mod.IsNull()) return;
        const meta = findMetaByCtx(ctx);
        const eff = intervalSec <= 0 ? -1 : Math.max(0.03, intervalSec);
        if (meta !== undefined) {
            meta.lastThinkAt = GameRules.GetGameTime();
            meta.thinkInterval = eff;
        }
        ctx.mod.StartIntervalThink(eff);
    },

    doesAbilityMatchDriver(ctx: SlotDriverCtx, cand: CDOTABaseAbility | undefined): boolean {
        return doesAbilityMatchDriverDamageOrMod(ctx as Common.SlotDriverRuntimeCtx, cand);
    },

    canRunSyntheticCast(): boolean {
        const now = GameRules.GetGameTime();
        if (now !== S.synthTickTime) {
            S.synthTickTime = now;
            S.synthTickCount = 0;
        }
        return S.metaDepth < S.MAX_META_DEPTH && S.synthTickCount < S.GLOBAL_MAX_SYNTHETIC_CASTS_PER_TICK;
    },

    enqueueDeferredCast(delaySec: number, fn: () => void): void {
        const now = GameRules.GetGameTime();
        const slot = claimNextDeferredRingSlot(now + Math.max(0.03, delaySec));
        slot.kind = 0;
        slot.fn = fn;
        ensureArbiterThinkRunning();
    },

    enqueueProjectedCast(delaySec: number, opts: ProjectedCastOpts): void {
        enqueueProjectedCast(delaySec, opts);
    },

    dispatchSecondaryCast(
        ctx: SlotDriverCtx,
        ab: CDOTABaseAbility | undefined,
        opts: Common.SecondaryCastDispatchOpts,
    ): boolean {
        return Common.dispatchSecondaryCast(ctx, ab, ARBITER_API, opts);
    },

    executeProjectedCast(opts: ProjectedCastOpts): boolean {
        const caster = opts.caster;
        const ab = opts.ability;
        if (
            caster === undefined ||
            caster.IsNull() ||
            !caster.IsAlive() ||
            ab === undefined ||
            ab.IsNull() ||
            ab.GetLevel() <= 0
        ) {
            return false;
        }
        if (S.metaDepth >= S.MAX_META_DEPTH) {
            return false;
        }
        const beh = getSafeBehaviorBits(ab);
        const tgt = opts.target;
        const validTgt =
            tgt !== undefined &&
            !tgt.IsNull() &&
            tgt.IsAlive() &&
            !tgt.IsOutOfGame() &&
            (tgt === caster || !tgt.IsInvulnerable())
                ? tgt
                : undefined;
        if (
            validTgt === undefined &&
            (beh & AbilityBehavior.UNIT_TARGET) !== 0 &&
            (beh & (AbilityBehavior.POINT | AbilityBehavior.NO_TARGET)) === 0
        ) {
            return false;
        }
        const now = GameRules.GetGameTime();
        if (now !== S.synthTickTime) {
            S.synthTickTime = now;
            S.synthTickCount = 0;
        }
        if (S.synthTickCount >= S.GLOBAL_MAX_SYNTHETIC_CASTS_PER_TICK) {
            enqueueProjectedCast(0.06, {
                caster,
                ability: ab,
                target: validTgt,
                originX: opts.originX,
                originY: opts.originY,
                originZ: opts.originZ,
                cursorX: opts.cursorX,
                cursorY: opts.cursorY,
                cursorZ: opts.cursorZ,
                hasCursor: opts.hasCursor,
                vecEndX: opts.vecEndX,
                vecEndY: opts.vecEndY,
                hasVecEnd: opts.hasVecEnd,
                potencyPct: opts.potencyPct,
                ccDurScalePct: opts.ccDurScalePct,
                preserveCasterAngles: opts.preserveCasterAngles,
            });
            return true;
        }

        if ((beh & AbilityBehavior.VECTOR_TARGETING) !== 0 && validTgt === undefined && (beh & AbilityBehavior.UNIT_TARGET) === 0) {
            const cAimX = opts.cursorX ?? opts.originX;
            const cAimY = opts.cursorY ?? opts.originY;
            const cAimZ = opts.cursorZ ?? opts.originZ;
            let vx = opts.vecEndX;
            let vy = opts.vecEndY;
            if (opts.hasVecEnd !== true || vx === undefined || vy === undefined) {
                let ddx = cAimX - opts.originX;
                let ddy = cAimY - opts.originY;
                const dLen = Math.sqrt(ddx * ddx + ddy * ddy);
                if (dLen > 1) {
                    ddx /= dLen;
                    ddy /= dLen;
                } else {
                    const fwd = caster.GetForwardVector();
                    ddx = fwd.x;
                    ddy = fwd.y;
                }
                vx = cAimX + ddx * 280;
                vy = cAimY + ddy * 280;
            }
            const sh = ARBITER_API.castViaAutonomousStand(
                caster,
                ab.GetAbilityName(),
                Math.max(1, ab.GetLevel()),
                opts.originX,
                opts.originY,
                opts.originZ,
                undefined,
                cAimX,
                cAimY,
                cAimZ,
                opts.potencyPct,
                1.2,
                false,
                vx,
                vy,
            );
            return sh > 0;
        }

        S.synthTickCount += 1;
        S.metaDepth += 1;
        inSyntheticCast = S.metaDepth > 0;

        const origPos = caster.GetAbsOrigin();
        const origAngles = caster.GetAnglesAsVector();
        const origNothing = caster.GetCursorTargetingNothing();
        const origTarget = caster.GetCursorCastTarget();
        const origCursor = caster.GetCursorPosition();

        const odx = opts.originX - origPos.x;
        const ody = opts.originY - origPos.y;
        const movedOrigin = odx * odx + ody * ody > 64;
        if (movedOrigin) {
            caster.SetAbsOrigin(Vector(opts.originX, opts.originY, opts.originZ));
        }

        let aimX = opts.cursorX ?? opts.originX;
        let aimY = opts.cursorY ?? opts.originY;
        const aimZ = opts.cursorZ ?? opts.originZ;
        if (validTgt !== undefined) {
            const tp = validTgt.GetAbsOrigin();
            aimX = tp.x;
            aimY = tp.y;
            caster.SetCursorTargetingNothing(false);
            caster.SetCursorCastTarget(validTgt);
            caster.SetCursorPosition(tp);
        } else if (opts.hasCursor === true || opts.cursorX !== undefined) {
            caster.SetCursorTargetingNothing(false);
            caster.SetCursorCastTarget(undefined);
            caster.SetCursorPosition(Vector(aimX, aimY, aimZ));
        } else {
            caster.SetCursorCastTarget(undefined);
            caster.SetCursorTargetingNothing(true);
        }

        if (!opts.preserveCasterAngles) {
            const dx = aimX - opts.originX;
            const dy = aimY - opts.originY;
            if (dx * dx + dy * dy > 4) {
                const yaw = Math.atan2(dy, dx) * (180.0 / Math.PI);
                caster.SetAngles(origAngles.x, yaw, origAngles.z);
            }
        }

        const casterIdx = caster.entindex() as number;
        const abIdx = ab.entindex() as number;
        S.syncPotencyCaster[abIdx] = casterIdx;
        S.syncPotencyPct[abIdx] = opts.potencyPct;
        S.syncCcScaleAbIdx = abIdx;
        S.syncCcScalePct = opts.ccDurScalePct ?? 100;
        if (opts.potencyPct !== 100) {
            S.echoPotencyCaster[abIdx] = casterIdx;
            S.echoPotencyPct[abIdx] = opts.potencyPct;
            S.echoPotencyUntil[abIdx] = now + 2.8;
            S.echoActiveUntil = Math.max(S.echoActiveUntil, now + 2.8);
        } else {
            S.echoPotencyUntil[abIdx] = 0;
            S.echoPotencyPct[abIdx] = undefined;
        }

        FFI.prepareProjectedCastVectorAndCtx(caster, abIdx, beh, opts, aimX, aimY, movedOrigin, origPos, now);
        pcall(FFI.invokePhaseStart, ab);
        const [ok] = pcall(FFI.invokeSpellStart, ab);

        if (ok && !caster.IsNull() && !ab.IsNull()) {
            const skipMod = caster.FindModifierByName(OmgMod.modifier_ot_omg_casting_core.name);
            pcall(FFI.invokeNotifySyntheticCast, caster, ab, validTgt, skipMod);
            const castAbName = ab.GetAbilityName();
            if (!caster.IsNull() && !ab.IsNull() && (castAbName === "night_stalker_darkness" || castAbName === "ot_night_stalker_darkness")) {
                const nsMod = caster.FindModifierByName("modifier_ot_cmd_ns_night") as
                    | (CDOTA_Buff & { wakeForNight?: (graceSec?: number) => void })
                    | undefined;
                if (nsMod !== undefined && !nsMod.IsNull() && typeof nsMod.wakeForNight === "function") {
                    nsMod.wakeForNight(0.60);
                }
            }
        }

        S.syncPotencyPct[abIdx] = undefined;
        S.syncCcScaleAbIdx = -1;
        S.syncCcScalePct = 100;
        S.metaDepth = Math.max(0, S.metaDepth - 1);
        inSyntheticCast = S.metaDepth > 0;
        if (!caster.IsNull()) {
            const curPos = caster.GetAbsOrigin();
            const driftDx = curPos.x - origPos.x;
            const driftDy = curPos.y - origPos.y;
            if (movedOrigin || driftDx * driftDx + driftDy * driftDy > 16) {
                caster.SetAbsOrigin(origPos);
            }
            if (!opts.preserveCasterAngles) {
                caster.SetAngles(origAngles.x, origAngles.y, origAngles.z);
            }
            caster.SetCursorTargetingNothing(origNothing);
            caster.SetCursorCastTarget(origTarget);
            caster.SetCursorPosition(origCursor);
        }
        return ok;
    },

    executePointBlankImpactCast(opts: ProjectedCastOpts): boolean {
        return ARBITER_API.executeProjectedCast(opts);
    },

    spawnVisualPhantomAt(
        owner: CDOTA_BaseNPC_Hero,
        x: number,
        y: number,
        z: number,
        fwdX: number,
        fwdY: number,
        durationSec: number,
        castAb?: CDOTABaseAbility,
        playbackRate?: number,
        scale?: number,
        pinned?: boolean,
        skipSpawnGesture?: boolean,
    ): number {
        if (owner === undefined || owner.IsNull()) return 0;
        const ownerIdx = SoA.uEntIdx(owner);
        if (!isEligibleVisualPhantomOwner(owner, ownerIdx)) {
            if (!(pinned === true && skipSpawnGesture === true) && HubMod.UnitEventHub.canSpawnFX()) {
                const vpcf = owner.GetTeamNumber() === DotaTeam.BADGUYS ? S.BOSS_ECHO_VPCF : S.BLUR_EMBERS_VPCF;
                const fx = ParticleManager.CreateParticle(vpcf, ParticleAttachment.WORLDORIGIN, undefined);
                ParticleManager.SetParticleControl(fx, 0, Vector(x, y, z + 36));
                HubMod.UnitEventHub.scheduleTransientFXDestroy(
                    fx,
                    Math.max(0.35, Math.min(1.5, durationSec > 0 ? durationSec : 0.65)),
                );
            }
            return 0;
        }
        const now = GameRules.GetGameTime();
        const heroName = owner.GetUnitName();
        const skinKey = NoDraw.hasNoDrawLease(owner, "skin_wait") ? "" : Dresser.getDressedUnitSkinKey(owner);
        const ownerTeam = owner.GetTeamNumber();
        const poolLen = S.pool.phantoms.length;
        let exactIdleIdx = -1;
        let emptyIdleIdx = -1;
        let lruIdleIdx = -1;
        let lruIdleAt = 1e18;
        let lruUnpinnedIdx = -1;
        let lruUnpinnedAt = 1e18;
        let lruPinnedIdx = 0;
        let lruPinnedAt = 1e18;
        for (let i = 0; i < poolLen; i++) {
            const sl = S.pool.phantoms[i];
            if (!sl.active || now >= sl.expiresAt) {
                if (
                    exactIdleIdx < 0 &&
                    sl.unit !== undefined &&
                    !sl.unit.IsNull() &&
                    sl.unit.IsAlive() &&
                    sl.heroName === heroName &&
                    (skinKey === "" || sl.skinKey === skinKey)
                ) {
                    exactIdleIdx = i;
                    break;
                }
                if (emptyIdleIdx < 0 && (sl.unit === undefined || sl.unit.IsNull())) {
                    emptyIdleIdx = i;
                }
                if (sl.leasedAt < lruIdleAt) {
                    lruIdleAt = sl.leasedAt;
                    lruIdleIdx = i;
                }
            } else if (!sl.pinned) {
                if (sl.leasedAt < lruUnpinnedAt) {
                    lruUnpinnedAt = sl.leasedAt;
                    lruUnpinnedIdx = i;
                }
            } else if (sl.leasedAt < lruPinnedAt) {
                lruPinnedAt = sl.leasedAt;
                lruPinnedIdx = i;
            }
        }
        const slotIdx =
            exactIdleIdx >= 0
                ? exactIdleIdx
                : emptyIdleIdx >= 0
                  ? emptyIdleIdx
                  : lruIdleIdx >= 0
                    ? lruIdleIdx
                    : lruUnpinnedIdx >= 0
                      ? lruUnpinnedIdx
                      : lruPinnedIdx;
        if (S.pool.phantoms[slotIdx].active) {
            parkPhantomPoolSlot(S.pool.phantoms, slotIdx);
        }
        const u = ensurePhantomUnitAtSlot(slotIdx, owner);
        if (u === undefined || u.IsNull()) return 0;

        const slot = S.pool.phantoms[slotIdx];
        const effDur = durationSec > 0 ? durationSec : 0.65;
        const effScale = scale !== undefined && scale > 0 ? scale : 1.0;
        const nextGen = (slot.gen + 1) & 0x7fffff;
        slot.gen = nextGen !== 0 ? nextGen : 1;
        slot.active = true;
        slot.pinned = pinned === true;
        slot.scaleMult = effScale;
        slot.leasedAt = now;
        slot.expiresAt = now + effDur;
        slot.gestureClearAt = 0;
        slot.castFaceUntil = 0;

        syncPhantomOwnerModelAndScale(u, owner, slot, effScale);
        applyVisualPhantomTeamTint(u, slot, ownerTeam, false);

        orientProxyUnit(u, x, y, z, fwdX, fwdY, now, slot, undefined, owner, false);
        NoDraw.releaseNoDraw(u, "omg_pool");

        if (slot.blurPfx === undefined && HubMod.UnitEventHub.canSpawnFX()) {
            slot.blurPfx = ParticleManager.CreateParticle(
                S.BLUR_EMBERS_VPCF,
                ParticleAttachment.ABSORIGIN_FOLLOW,
                u,
            );
        }
        if (skipSpawnGesture !== true) {
            const wantChan =
                effDur >= 1.0 &&
                castAb !== undefined &&
                !castAb.IsNull() &&
                ((getSafeBehaviorBits(castAb) & AbilityBehavior.CHANNELLED) !== 0 || castAb.GetChannelTime() > 0);
            const gest = resolveCastGesture(owner, castAb, wantChan);
            slot.lastGesture = gest;
            slot.gestureClearAt = wantChan || !slot.pinned ? 0 : now + 0.85;
            u.StartGestureWithPlaybackRate(gest, playbackRate ?? (wantChan ? 1.0 : 1.35));
        } else {
            u.RemoveGesture(GameActivity.DOTA_IDLE);
            u.StartGesture(GameActivity.DOTA_IDLE);
            slot.echoAnimParity = true;
        }
        ensureArbiterThinkRunning();
        return (slot.gen << 4) | slotIdx;
    },

    castViaAutonomousStand(
        owner: CDOTA_BaseNPC_Hero,
        abilityName: string,
        level: number,
        originX: number,
        originY: number,
        originZ: number,
        target: CDOTA_BaseNPC | undefined,
        cursorX: number,
        cursorY: number,
        cursorZ: number,
        potencyPct: number,
        maxChannelSec?: number,
        withPhantomVisual?: boolean,
        vecEndX?: number,
        vecEndY?: number,
    ): number {
        if (
            owner === undefined ||
            owner.IsNull() ||
            abilityName === "" ||
            S.STAND_CRASH_BLACKLIST[abilityName] === 1
        ) {
            return 0;
        }
        const resolvedTgt = target;
        const validTgt =
            resolvedTgt !== undefined &&
            !resolvedTgt.IsNull() &&
            resolvedTgt.IsAlive() &&
            !resolvedTgt.IsOutOfGame() &&
            (resolvedTgt === owner || !resolvedTgt.IsInvulnerable())
                ? resolvedTgt
                : undefined;
        if (validTgt === undefined) {
            const ownerAb = owner.FindAbilityByName(abilityName);
            if (ownerAb !== undefined && !ownerAb.IsNull()) {
                const oBeh = getSafeBehaviorBits(ownerAb);
                if (
                    (oBeh & AbilityBehavior.UNIT_TARGET) !== 0 &&
                    (oBeh & (AbilityBehavior.POINT | AbilityBehavior.NO_TARGET)) === 0
                ) {
                    return 0;
                }
            }
        }
        const now = GameRules.GetGameTime();
        let pickIdx = -1;
        for (let i = 0; i < 2; i++) {
            if (!S.pool.stands[i].active) {
                pickIdx = i;
                break;
            }
        }
        if (pickIdx < 0) {
            for (let i = 0; i < 2; i++) {
                if (S.pool.stands[i].lingeringUntil > 0 || now >= S.pool.stands[i].expiresAt) {
                    pickIdx = i;
                    break;
                }
            }
        }
        const slotIdx = pickIdx >= 0 ? pickIdx : S.pool.stands[0].leasedAt <= S.pool.stands[1].leasedAt ? 0 : 1;
        if (S.pool.stands[slotIdx].active) {
            parkStandSlot(slotIdx);
        }
        let stand = ensureStandUnitAtSlot(slotIdx, owner);
        if (stand === undefined || stand.IsNull()) return 0;

        const standAb = mountAbilityOnStand(slotIdx, owner, abilityName, level);
        stand = S.pool.stands[slotIdx].unit;
        if (standAb === undefined || standAb.IsNull() || stand === undefined || stand.IsNull()) return 0;

        const beh = getSafeBehaviorBits(standAb);
        if (
            validTgt === undefined &&
            (beh & AbilityBehavior.UNIT_TARGET) !== 0 &&
            (beh & (AbilityBehavior.POINT | AbilityBehavior.NO_TARGET)) === 0
        ) {
            return 0;
        }

        const tp = validTgt !== undefined ? validTgt.GetAbsOrigin() : undefined;
        const aimX = tp !== undefined ? tp.x : cursorX;
        const aimY = tp !== undefined ? tp.y : cursorY;
        const aimZ = tp !== undefined ? tp.z : cursorZ;
        let fDx = aimX - originX;
        let fDy = aimY - originY;
        if (fDx * fDx + fDy * fDy <= 0.0001) {
            const oFwd = owner.GetForwardVector();
            fDx = oFwd.x;
            fDy = oFwd.y;
        }

        const slot = S.pool.stands[slotIdx];
        syncStandOwnerUpgrades(stand, owner);
        orientProxyUnit(stand, originX, originY, originZ, fDx, fDy, now, undefined, slot, owner);
        NoDraw.releaseNoDraw(stand, "omg_pool");
        pcall(FFI.setStandZeroAlpha, stand);
        if (stand.GetMaxMana() < ClientTune.MUTATION_COMBAT_GEN.standMana) {
            stand.SetMaxMana(ClientTune.MUTATION_COMBAT_GEN.standMana);
        }
        stand.SetMana(stand.GetMaxMana());

        const sMod = stand.FindModifierByName(OmgMod.modifier_ot_mutator_stand_state.name);
        if (sMod !== undefined && !sMod.IsNull()) {
            sMod.SetStackCount(0);
            (sMod as OmgMod.modifier_ot_mutator_stand_state).setAmount(
                standSpellAmp(slot, stand, owner, abilityName, standAb.GetLevel()),
            );
            sMod.SetStackCount(1);
        }

        const chTime = standAb.GetChannelTime?.() ?? 0;
        const isChan = (beh & AbilityBehavior.CHANNELLED) !== 0 || chTime > 0;
        const durSec = isChan
            ? Math.max(maxChannelSec ?? 5.0, chTime + 0.5)
            : Math.max(1.0, maxChannelSec ?? 1.0);

        const nextGen = (slot.gen + 1) & 0x7fffff;
        slot.gen = nextGen !== 0 ? nextGen : 1;
        slot.active = true;
        slot.leasedAt = now;
        slot.expiresAt = now + durSec;
        slot.lingeringUntil = 0;
        slot.isChanneled = isChan;
        slot.abilityName = abilityName;
        slot.potencyPct = potencyPct;
        slot.phantomHandle =
            withPhantomVisual === true
                ? ARBITER_API.spawnVisualPhantomAt(owner, originX, originY, originZ, fDx, fDy, durSec, standAb, 1.0)
                : 0;

        const ord = S.standOrderScratch;
        ord.UnitIndex = stand.entindex();
        ord.AbilityIndex = standAb.entindex();
        ord.Queue = false;
        if ((beh & AbilityBehavior.VECTOR_TARGETING) !== 0) {
            const fLen = Math.sqrt(fDx * fDx + fDy * fDy);
            const nDx = fLen > 1e-4 ? fDx / fLen : 1;
            const nDy = fLen > 1e-4 ? fDy / fLen : 0;
            const vx = vecEndX ?? aimX + nDx * 280;
            const vy = vecEndY ?? aimY + nDy * 280;
            OverhaulHooks.onVectorTargetOrder?.(standAb.entindex() as number, vx, vy);
            if (validTgt === undefined || (beh & AbilityBehavior.UNIT_TARGET) === 0) {
                ord.OrderType = UnitOrder.VECTOR_TARGET_POSITION;
                ord.TargetIndex = undefined;
                ord.Position = Vector(vx, vy, aimZ);
                ExecuteOrderFromTable(ord);
            }
        }
        if (validTgt !== undefined && (beh & AbilityBehavior.UNIT_TARGET) !== 0) {
            stand.SetCursorTargetingNothing(false);
            stand.SetCursorCastTarget(validTgt);
            stand.SetCursorPosition(tp!);
            ord.OrderType = UnitOrder.CAST_TARGET;
            ord.TargetIndex = validTgt.entindex();
            ord.Position = undefined;
        } else if ((beh & (AbilityBehavior.POINT | AbilityBehavior.VECTOR_TARGETING)) !== 0) {
            const cVec = Vector(aimX, aimY, aimZ);
            stand.SetCursorTargetingNothing(false);
            stand.SetCursorCastTarget(undefined);
            stand.SetCursorPosition(cVec);
            ord.OrderType = UnitOrder.CAST_POSITION;
            ord.TargetIndex = undefined;
            ord.Position = cVec;
        } else {
            stand.SetCursorCastTarget(undefined);
            stand.SetCursorTargetingNothing(true);
            ord.OrderType = UnitOrder.CAST_NO_TARGET;
            ord.TargetIndex = undefined;
            ord.Position = undefined;
        }
        ExecuteOrderFromTable(ord);
        ord.Position = undefined;
        ensureArbiterThinkRunning();
        return (slot.gen << 4) | slotIdx;
    },

    tryPerformBudgetedAttack(
        attacker: CDOTA_BaseNPC,
        victim: CDOTA_BaseNPC,
        dmgPct: number,
        trueStrike: boolean,
        forceCritPct?: number,
        useCastOrb?: boolean,
    ): boolean {
        if (
            S.inBudgetedAttack ||
            attacker === undefined ||
            attacker.IsNull() ||
            !attacker.IsAlive() ||
            victim === undefined ||
            victim.IsNull() ||
            !victim.IsAlive()
        ) {
            return false;
        }
        const now = GameRules.GetGameTime();
        if (now - S.atkWinStart >= 0.15) {
            S.atkWinStart = now;
            S.atkWinCount = 0;
        }
        if (S.atkWinCount >= S.GLOBAL_MAX_PERFORM_ATTACKS_PER_0_15S) {
            return false;
        }
        S.atkWinCount += 1;
        let toggledOrbAb: CDOTABaseAbility | undefined;
        if (useCastOrb === true) {
            const aIdx = SoA.uEntIdx(attacker);
            const ownerDrivers = aIdx > 0 ? S.pool.driversByOwner[aIdx] : undefined;
            if (ownerDrivers !== undefined) {
                for (let i = 0; i < ownerDrivers.length; i++) {
                    const d = ownerDrivers[i];
                    if (d.driverMode === "ATTACK_ORB" && !d.runtimeAbility.IsNull()) {
                        const ab = d.runtimeAbility;
                        if (
                            (getSafeBehaviorBits(ab) & AbilityBehavior.AUTOCAST) !== 0 &&
                            !ab.GetAutoCastState() &&
                            !attacker.IsNull() &&
                            attacker.IsAlive()
                        ) {
                            ab.ToggleAutoCast();
                            toggledOrbAb = ab;
                            break;
                        }
                    }
                }
            }
        }
        S.inBudgetedAttack = true;
        S.budgetedAtkDmgPct = dmgPct;
        S.budgetedAtkCritPct = forceCritPct ?? 0;
        const [ok] = pcall(FFI.performAttack, attacker, victim, useCastOrb === true, trueStrike);
        S.inBudgetedAttack = false;
        S.budgetedAtkDmgPct = 100;
        S.budgetedAtkCritPct = 0;
        if (
            toggledOrbAb !== undefined &&
            !toggledOrbAb.IsNull() &&
            toggledOrbAb.GetAutoCastState() &&
            !attacker.IsNull() &&
            attacker.IsAlive()
        ) {
            toggledOrbAb.ToggleAutoCast();
        }
        return ok;
    },

    applyBypassSpellDamage(
        attacker: CDOTA_BaseNPC,
        victim: CDOTA_BaseNPC,
        ability: CDOTABaseAbility | undefined,
        damage: number,
        damageType: DamageTypes,
        extraFlags?: DamageFlag,
    ): number {
        if (
            S.bypassDepth >= S.MAX_BYPASS_DEPTH ||
            damage <= 0 ||
            attacker === undefined ||
            attacker.IsNull() ||
            victim === undefined ||
            victim.IsNull() ||
            !victim.IsAlive()
        ) {
            return 0;
        }
        const depth = S.bypassDepth;
        const opts = S.bypassDmgPool[depth];
        opts.attacker = attacker;
        opts.victim = victim;
        opts.ability = ability;
        opts.damage = damage;
        opts.damage_type = damageType;
        opts.damage_flags = (extraFlags ?? DamageFlag.NONE) | DamageFlag.NO_SPELL_AMPLIFICATION;
        S.bypassDepth = depth + 1;
        OmgHooks.bypassDepth = depth + 1;
        const [ok, dealt] = pcall(FFI.applyDamage, opts);
        S.bypassDepth = depth;
        OmgHooks.bypassDepth = depth;
        opts.attacker = undefined as unknown as CDOTA_BaseNPC;
        opts.victim = undefined as unknown as CDOTA_BaseNPC;
        opts.ability = undefined;
        return ok && typeof dealt === "number" ? dealt : 0;
    },

    findEnemiesInRadius(
        team: DotaTeam,
        x: number,
        y: number,
        radius: number,
        maxCount?: number,
        prioritizeBoss?: boolean,
        accept?: (this: void, unit: CDOTA_BaseNPC, point: Vector) => boolean,
    ): CDOTA_BaseNPC[] {
        const cap = Math.min(
            S.GLOBAL_MAX_AOE_TARGETS,
            maxCount !== undefined && maxCount > 0 ? maxCount : S.GLOBAL_MAX_AOE_TARGETS,
        );
        const inCombat = (globalThis as { __otCombatActive?: boolean }).__otCombatActive === true;
        const prio = prioritizeBoss !== false;
        const skipMask =
            SoA.UnitFlag.DEFEATED |
            SoA.UnitFlag.BANISHED |
            SoA.UnitFlag.OMG_PROXY |
            SoA.UnitFlag.COSMETIC_PROP;
        const bossMask =
            SoA.UnitFlag.IS_CAPTAIN |
            SoA.UnitFlag.IS_HERO_CREEP |
            SoA.UnitFlag.IS_COMMANDER |
            SoA.UnitFlag.IS_ENEMY_LEADER;

        // Fast path: query warm `TeamSpatialCache` (`0` C++ `FindUnitsInRadius` sweeps & `0` array allocations in live combat!):
        if (inCombat && IausCore.queryEnemiesInRadiusFromSpatialCache(team, x, y, radius, S.spatialQueryScratch, false)) {
            const slotIdx = S.findEnemiesCursor;
            S.findEnemiesCursor = (slotIdx + 1) & 7;
            const out = S.findEnemiesOutPool[slotIdx];
            out.length = 0;
            const prioDists = S.prioDistScratch;
            const others = S.othersScratch;
            const otherDists = S.othersDistScratch;
            prioDists.length = 0;
            others.length = 0;
            otherDists.length = 0;

            const src = S.spatialQueryScratch;
            for (let i = 0; i < src.length; i++) {
                const u = src[i];
                if (u === undefined || u.IsNull() || !u.IsAlive()) continue;
                const eIdx = SoA.uEntIdx(u);
                if (eIdx < 0 || SoA.hasUnitFlag(eIdx, skipMask)) continue;
                const up = u.GetAbsOrigin();
                if (accept !== undefined && !accept(u, up)) continue;
                const dx = up.x - x;
                const dy = up.y - y;
                const dSq = dx * dx + dy * dy;
                const isPriority = !prio || SoA.hasUnitFlag(eIdx, bossMask) || u.IsRealHero() || u.IsAncient();
                if (isPriority) {
                    insertRankedByDist(out, prioDists, cap, u, dSq);
                } else if (out.length < cap) {
                    insertRankedByDist(others, otherDists, cap, u, dSq);
                }
            }
            src.length = 0;
            for (let i = 0; i < others.length && out.length < cap; i++) {
                out.push(others[i]);
            }
            prioDists.length = 0;
            others.length = 0;
            otherDists.length = 0;
            return out;
        }

        if (!inCombat) {
            const slotIdx = S.findEnemiesCursor;
            S.findEnemiesCursor = (slotIdx + 1) & 7;
            const out = S.findEnemiesOutPool[slotIdx];
            out.length = 0;
            return out;
        }

        const raw = FindUnitsInRadius(
            team,
            Vector(x, y, 128),
            undefined,
            radius,
            UnitTargetTeam.ENEMY,
            UnitTargetType.HERO + UnitTargetType.BASIC,
            UnitTargetFlags.MAGIC_IMMUNE_ENEMIES,
            FindOrder.CLOSEST,
            false,
        );
        const others = S.othersScratch;
        others.length = 0;
        let w = 0;
        for (let i = 0; i < raw.length; i++) {
            const u = raw[i];
            if (u === undefined || u.IsNull() || !u.IsAlive()) continue;
            const eIdx = SoA.uEntIdx(u);
            if (eIdx < 0 || SoA.hasUnitFlag(eIdx, skipMask)) {
                continue;
            }
            if (accept !== undefined && !accept(u, u.GetAbsOrigin())) continue;
            const isPriority = !prio || SoA.hasUnitFlag(eIdx, bossMask) || u.IsRealHero() || u.IsAncient();
            if (isPriority) {
                raw[w] = u;
                w += 1;
                if (w >= cap) break;
            } else if (w + others.length < cap) {
                others.push(u);
            }
        }
        for (let i = 0; i < others.length && w < cap; i++) {
            raw[w] = others[i];
            w += 1;
        }
        others.length = 0;
        while (raw.length > w) {
            raw.pop();
        }
        return raw;
    },

    findBossAllies(owner: CDOTA_BaseNPC_Hero, maxCount?: number): CDOTA_BaseNPC[] {
        if (owner !== undefined && !owner.IsNull() && owner.GetTeamNumber() === DotaTeam.BADGUYS) {
            const out = S.badCaptainsScratch;
            out.length = 0;
            const cap = maxCount !== undefined && maxCount > 0 ? maxCount : 6;
            const oPos = owner.GetAbsOrigin();
            const skipMask =
                SoA.UnitFlag.DEFEATED |
                SoA.UnitFlag.BANISHED |
                SoA.UnitFlag.OMG_PROXY |
                SoA.UnitFlag.COSMETIC_PROP;
            const leaderMask =
                SoA.UnitFlag.IS_CAPTAIN |
                SoA.UnitFlag.IS_HERO_CREEP |
                SoA.UnitFlag.IS_ENEMY_LEADER;

            const warm = IausCore.queryEnemiesInRadiusFromSpatialCache(
                DotaTeam.GOODGUYS,
                oPos.x,
                oPos.y,
                9000,
                S.spatialQueryScratch,
                false,
            );
            const candidates = warm
                ? S.spatialQueryScratch
                : FindUnitsInRadius(
                      DotaTeam.BADGUYS,
                      oPos,
                      undefined,
                      9000,
                      UnitTargetTeam.FRIENDLY,
                      UnitTargetType.HERO + UnitTargetType.BASIC,
                      UnitTargetFlags.MAGIC_IMMUNE_ENEMIES,
                      FindOrder.CLOSEST,
                      false,
                  );
            const escorts = S.othersScratch;
            escorts.length = 0;
            for (let i = 0; i < candidates.length; i++) {
                const u = candidates[i];
                if (u === undefined || u === owner || u.IsNull() || !u.IsAlive()) continue;
                const eIdx = SoA.uEntIdx(u);
                if (eIdx < 0 || SoA.hasUnitFlag(eIdx, skipMask)) continue;
                if (SoA.hasUnitFlag(eIdx, leaderMask)) {
                    out.push(u);
                    if (out.length >= cap) break;
                } else if (out.length + escorts.length < cap) {
                    escorts.push(u);
                }
            }
            if (warm) {
                S.spatialQueryScratch.length = 0;
            }
            for (let i = 0; i < escorts.length && out.length < cap; i++) {
                out.push(escorts[i]);
            }
            escorts.length = 0;
            return out;
        }

        S.badCaptainsScratch.length = 0;
        return S.badCaptainsScratch;
    },

    clampToActiveArena(unit: CDOTA_BaseNPC, x: number, y: number): LuaMultiReturn<[number, number, number]> {
        const bounds = HubMod.UnitEventHub.getActiveArenaBounds();
        const cx = Math.max(bounds.x - bounds.halfExtentX, Math.min(bounds.x + bounds.halfExtentX, x));
        const cy = Math.max(bounds.y - bounds.halfExtentY, Math.min(bounds.y + bounds.halfExtentY, y));
        const gz = GetGroundHeight(Vector(cx, cy, bounds.z + 384), unit);
        return $multi(cx, cy, gz > -1024 ? gz : bounds.z);
    },

    grantOrAddAstralShield(
        owner: CDOTA_BaseNPC_Hero,
        ctx: SlotDriverCtx,
        addAmount: number,
        capAmount: number,
        durationSec: number,
    ): void {
        if (owner === undefined || owner.IsNull() || !owner.IsAlive() || addAmount <= 0 || capAmount <= 0) {
            return;
        }
        const targetHost = owner;
        let mod = targetHost.FindModifierByName(OmgMod.modifier_ot_mutator_astral_shield.name);
        if (mod === undefined || mod.IsNull()) {
            S.debuffKvScratch.duration = durationSec;
            const caster = ctx.owner !== undefined && !ctx.owner.IsNull() ? ctx.owner : targetHost;
            mod = targetHost.AddNewModifier(
                caster,
                ctx.runtimeAbility,
                OmgMod.modifier_ot_mutator_astral_shield.name,
                S.debuffKvScratch,
            );
        }
        if (mod === undefined || mod.IsNull()) return;
        const shield = mod as OmgMod.modifier_ot_mutator_astral_shield;
        const current = Math.max(0, shield.amount);
        const next = Math.min(Math.max(current, capAmount), current + addAmount);
        shield.setAmount(next, Math.max(shield.maximumAmount, next));
        if (durationSec > mod.GetRemainingTime()) {
            mod.SetDuration(durationSec, true);
        }

        const eIdx = SoA.uEntIdx(targetHost);
        if (eIdx >= 0 && S.pool.shieldPfxByEnt[eIdx] === undefined && HubMod.UnitEventHub.canSpawnFX()) {
            const pfx = ParticleManager.CreateParticle(S.SHIELD_VPCF, ParticleAttachment.ABSORIGIN_FOLLOW, targetHost);
            ParticleManager.SetParticleControl(pfx, 1, Vector(88, 0, 88));
            ParticleManager.SetParticleControl(pfx, 2, Vector(88, 0, 88));
            ParticleManager.SetParticleControl(pfx, 4, Vector(88, 0, 88));
            ParticleManager.SetParticleControl(pfx, 5, Vector(88, 0, 0));
            S.pool.shieldPfxByEnt[eIdx] = pfx;
        }
    },

    syncMutatorBuff(
        unit: CDOTA_BaseNPC,
        ctx: SlotDriverCtx,
        modName: string,
        stacks: number,
        v1: number,
        v2?: number,
        durationSec?: number,
        customTex?: string,
    ): void {
        if (unit === undefined || unit.IsNull() || !unit.IsAlive() || modName === "") {
            return;
        }
        const bound = unit === ctx.owner && S.slotBuffNames[ctx.mutatorIdx] === modName;
        let mod = bound ? ctx.slotStatus : unit.FindModifierByName(modName) as OtMutatorStatusBase | undefined;
        if (mod === undefined || mod.IsNull()) {
            const caster = ctx.owner !== undefined && !ctx.owner.IsNull() ? ctx.owner : unit;
            const ab = ctx.runtimeAbility !== undefined && !ctx.runtimeAbility.IsNull() ? ctx.runtimeAbility : undefined;
            if (durationSec !== undefined && durationSec > 0) {
                S.debuffKvScratch.duration = durationSec;
                mod = unit.AddNewModifier(caster, ab, modName, S.debuffKvScratch) as OtMutatorStatusBase | undefined;
            } else {
                mod = unit.AddNewModifier(caster, ab, modName, S.EMPTY_KV) as OtMutatorStatusBase | undefined;
            }
        } else if (durationSec !== undefined && durationSec > 0) {
            if (Math.abs(mod.GetRemainingTime() - durationSec) > 0.08) {
                mod.SetDuration(durationSec, true);
            }
        }
        if (mod === undefined || mod.IsNull()) return;
        if (bound) {
            ctx.slotStatus = mod;
            ctx.slotStatusTexture ??= GetAbilityTextureNameForAbility(ctx.baseAbilityName) || "";
        }
        mod.syncStatus?.(stacks, v1, v2 ?? 0, customTex ?? (bound ? ctx.slotStatusTexture ?? "" : ""));
    },

    clearMutatorBuff(unit: CDOTA_BaseNPC, modName: string, slot?: SlotDriverCtx): void {
        if (slot !== undefined) {
            if (unit !== slot.owner || S.slotBuffNames[slot.mutatorIdx] !== modName) return;
            const mod = slot.slotStatus;
            slot.slotStatus = undefined;
            if (mod !== undefined && !mod.IsNull()) mod.Destroy();
            return;
        }
        if (unit === undefined || unit.IsNull() || modName === "") {
            return;
        }
        if (unit.HasModifier(modName)) {
            unit.RemoveModifierByName(modName);
        }
    },

    applyMutatorDebuff(
        caster: CDOTA_BaseNPC,
        ability: CDOTABaseAbility | undefined,
        victim: CDOTA_BaseNPC,
        modName: string,
        stacks: number,
        v1: number,
        v2: number,
        durationSec: number,
        customTex?: string,
    ): void {
        if (
            caster === undefined ||
            caster.IsNull() ||
            victim === undefined ||
            victim.IsNull() ||
            !victim.IsAlive() ||
            modName === "" ||
            durationSec <= 0
        ) {
            return;
        }
        let mod = victim.FindModifierByName(modName) as OtMutatorStatusBase | undefined;
        if (mod === undefined || mod.IsNull()) {
            S.debuffKvScratch.duration = durationSec;
            mod = victim.AddNewModifier(caster, ability, modName, S.debuffKvScratch) as OtMutatorStatusBase | undefined;
        } else if (Math.abs(mod.GetRemainingTime() - durationSec) > 0.08) {
            mod.SetDuration(durationSec, true);
        }
        if (mod === undefined || mod.IsNull()) return;
        mod.syncStatus?.(stacks, v1, v2, customTex ?? "");
    },

    playThrottledVfx(
        vfxPath: string,
        attachEnt: CDOTA_BaseNPC | undefined,
        x: number,
        y: number,
        z: number,
        soundName?: string,
        throttleSec?: number,
    ): void {
        const now = GameRules.GetGameTime();
        const minDt = throttleSec ?? 0.08;
        if (vfxPath !== "") {
            const prev = S.vfxLastAt[vfxPath] ?? -10;
            if (now - prev >= minDt) {
                S.vfxLastAt[vfxPath] = now;
                const validEnt = attachEnt !== undefined && !attachEnt.IsNull() ? attachEnt : undefined;
                HubMod.UnitEventHub.playTimedFX(
                    vfxPath,
                    validEnt !== undefined ? ParticleAttachment.ABSORIGIN_FOLLOW : ParticleAttachment.WORLDORIGIN,
                    validEnt,
                    Vector(x, y, z),
                    undefined,
                    undefined,
                    0.85,
                );
            }
        }
        if (soundName !== undefined && soundName !== "") {
            const sndEmit =
                attachEnt !== undefined && !attachEnt.IsNull()
                    ? attachEnt
                    : getRuntimeHost()?.getCommander();
            HubMod.UnitEventHub.emitCombatSound(soundName, sndEmit, minDt);
        }
    },
};

function detachDriverAt(idx: number, fireUnequip: boolean): void {
    const ctx = S.pool.drivers[idx];
    const meta = S.pool.driverMetas[idx];
    if (ctx === undefined) return;
    if (fireUnequip && (meta === undefined || !meta.unequipped)) {
        if (meta !== undefined) {
            meta.unequipped = true;
        }
        MUTATOR_HANDLERS[ctx.mutatorIdx]?.onUnequip?.(ctx, ARBITER_API);
    }
    table.remove(S.pool.driverMetas, idx + 1);
    table.remove(S.pool.drivers, idx + 1);
    if (!ctx.owner.IsNull()) {
        syncOwnerHubSubscription(ctx.owner, ctx.ownerEntIdx);
    } else {
        S.pool.ownerSubMod[ctx.ownerEntIdx] = undefined;
    }
    recomputeFastExitFlags();
}

function destroyShieldVfxForEnt(eIdx: number): void {
    const pfx = S.pool.shieldPfxByEnt[eIdx];
    if (pfx !== undefined) {
        S.pool.shieldPfxByEnt[eIdx] = undefined;
        ParticleManager.DestroyParticle(pfx, false);
        ParticleManager.ReleaseParticleIndex(pfx);
    }
}

const SERVER_BRIDGE: OmgMod.OtOmgArbiterServerBridge = {
    onDriverEquipped(
        mod: OmgMod.modifier_ot_mutator_slot_driver,
        slotId: OmgSlotId,
        runtimeAbility: CDOTABaseAbility,
        variantId?: string,
    ): void {
        if (mod === undefined || mod.IsNull() || runtimeAbility === undefined || runtimeAbility.IsNull()) {
            return;
        }
        const owner = mod.GetParent() as CDOTA_BaseNPC_Hero | undefined;
        if (owner === undefined || owner.IsNull()) return;

        const effVariantId = variantId ?? mod.boundVariantId ?? "";
        const existingIdx = findIdxByMod(mod);
        if (existingIdx >= 0) {
            const existing = S.pool.drivers[existingIdx];
            // Hotkey reorders move the same live driver. Reinstalling it
            // would clear charges, internal cooldowns and queued actions.
            if (existing.owner === owner && existing.runtimeAbility === runtimeAbility &&
                existing.variantId === effVariantId) {
                existing.slotId = slotId;
                return;
            }
            detachDriverAt(existingIdx, true);
        }

        const parsed = MutCat.parseMutationVariantId(effVariantId);
        if (parsed === undefined) {
            return;
        }
        const rtName = runtimeAbility.GetAbilityName();
        const baseAbName = parsed.baseAbilityName !== "" ? parsed.baseAbilityName : rtName;
        const compatMask = Common.resolveEffectiveCompatMask(runtimeAbility, MutCat.getAbilityCompatMask(baseAbName));
        const ownerIdx = SoA.uEntIdx(owner);
        const h = MUTATOR_HANDLERS[parsed.mutatorIdx];
        const ctx: Common.SlotDriverRuntimeCtx = {
            mod,
            owner,
            ownerEntIdx: ownerIdx,
            slotId,
            variantId: effVariantId,
            baseAbilityName: baseAbName,
            rtAbilityName: rtName,
            runtimeAbility,
            abilityEntIdx: runtimeAbility.entindex() as number,
            mutatorIdx: parsed.mutatorIdx,
            compatMask,
            hookMask: Common.computeDriverHookMask(h),
            matchedInflictorIds: {},
            triggeredCastIds: {},
            driverMode: classifySlotDriverMode(compatMask, runtimeAbility),
            lastCast: makeEmptyCastSnapshot(),
            f0: 0,
            f1: 0,
            f2: 0,
            f3: 0,
            f4: 0,
            f5: 0,
            f6: 0,
            f7: 0,
            f8: 0,
            f9: 0,
            i0: 0,
            i1: 0,
            i2: 0,
            i3: 0,
            i4: 0,
            i5: 0,
            i6: 0,
            i7: 0,
            b0: false,
            b1: false,
            b2: false,
            b3: false,
        };
        S.pool.drivers.push(ctx);
        S.pool.driverMetas.push({
            lastThinkAt: GameRules.GetGameTime(),
            thinkInterval: -1,
            phaseOpen: false,
            phaseOpenedAt: -10,
            lastOrbFullyCastAt: -10,
            lastClaimedOrbStamp: -10,
            lastClaimedOrbCdEnd: -10,
            preOrderAbIdx: -1,
            preOrderAt: -10,
            unequipped: false,
        });
        S.ownerDeathNotified[ownerIdx] = undefined;
        syncOwnerHubSubscription(owner, ownerIdx);
        recomputeFastExitFlags();
        h?.onEquip?.(ctx, ARBITER_API);
        ensureArbiterThinkRunning();
    },

    onDriverUnequipped(mod: OmgMod.modifier_ot_mutator_slot_driver): void {
        const idx = findIdxByMod(mod);
        if (idx >= 0) {
            detachDriverAt(idx, true);
        }
    },

    onDriverResetPrepState(mod: OmgMod.modifier_ot_mutator_slot_driver): void {
        const idx = findIdxByMod(mod);
        if (idx < 0) return;
        const ctx = S.pool.drivers[idx];
        const meta = S.pool.driverMetas[idx];
        if (meta !== undefined) {
            meta.phaseOpen = false;
            meta.phaseOpenedAt = -10;
            meta.lastOrbFullyCastAt = -10;
            meta.lastClaimedOrbStamp = -10;
            meta.lastClaimedOrbCdEnd = -10;
            meta.preOrderAbIdx = -1;
            meta.preOrderAt = -10;
        }
        S.ownerDeathNotified[ctx.ownerEntIdx] = undefined;
        S.ownerDeathNotifiedAt[ctx.ownerEntIdx] = undefined;
        MUTATOR_HANDLERS[ctx.mutatorIdx]?.onResetPrep?.(ctx, ARBITER_API);
    },

    onDriverRebindHub(mod: OmgMod.modifier_ot_mutator_slot_driver): void {
        if (mod === undefined || mod.IsNull()) return;
        const owner = mod.GetParent() as CDOTA_BaseNPC_Hero | undefined;
        if (owner === undefined || owner.IsNull()) return;
        const ownerIdx = SoA.uEntIdx(owner);
        if (ownerIdx > 0) {
            S.ownerDeathNotified[ownerIdx] = undefined;
            syncOwnerHubSubscription(owner, ownerIdx);
        }
        recomputeFastExitFlags();
        ensureArbiterThinkRunning();
    },

    onDriverOwnerRespawned(mod: OmgMod.modifier_ot_mutator_slot_driver): void {
        const idx = findIdxByMod(mod);
        if (idx < 0) return;
        const ctx = S.pool.drivers[idx];
        if (ctx === undefined || ctx.mod.IsNull() || ctx.owner.IsNull()) return;
        S.ownerDeathNotified[ctx.ownerEntIdx] = undefined;
        MUTATOR_HANDLERS[ctx.mutatorIdx]?.onCombatWake?.(ctx, ARBITER_API);
    },

    onCombatRoundBoundary(isStarting: boolean): void {
        clearRecordInPlace(S.standOwnerAmpUnit);
        clearRecordInPlace(S.standOwnerAmpRev);
        clearRecordInPlace(S.standOwnerAmpPct);
        if (!isStarting) return;
        const drivers = S.pool.drivers;
        for (let i = 0; i < drivers.length; i++) {
            const ctx = drivers[i];
            if (ctx.mod.IsNull() || ctx.owner.IsNull()) continue;
            const oIdx = ctx.ownerEntIdx;
            if (oIdx > 0 && S.standOwnerAmpUnit[oIdx] !== ctx.owner) {
                S.standOwnerAmpUnit[oIdx] = ctx.owner;
                S.standOwnerAmpRev[oIdx] = SoA.UnitStateSoA.buildRevision[oIdx] ?? 0;
                S.standOwnerAmpPct[oIdx] =
                    (ctx.owner.GetSpellAmplification(false) - getTempAttrSpellAmpDeltaFrac(ctx.owner)) * 100;
            }
            MUTATOR_HANDLERS[ctx.mutatorIdx]?.onCombatWake?.(ctx, ARBITER_API);
        }
    },

    onDriverThink(mod: OmgMod.modifier_ot_mutator_slot_driver): void {
        const idx = findIdxByMod(mod);
        if (idx < 0) {
            mod.StartIntervalThink(-1);
            return;
        }
        const ctx = S.pool.drivers[idx];
        if (ctx === undefined || ctx.owner.IsNull() || ctx.runtimeAbility.IsNull()) {
            mod.StartIntervalThink(-1);
            return;
        }
        const h = MUTATOR_HANDLERS[ctx.mutatorIdx];
        if (h?.onThink === undefined) {
            mod.StartIntervalThink(-1);
            return;
        }
        const now = GameRules.GetGameTime();
        const meta = S.pool.driverMetas[idx];
        const dt = meta !== undefined ? Math.min(0.5, Math.max(0.01, now - meta.lastThinkAt)) : 0.1;
        if (meta !== undefined) {
            meta.lastThinkAt = now;
        }
        const nextInterval = h.onThink(ctx, now, dt, ARBITER_API);
        if (mod.IsNull()) return;
        if (nextInterval <= 0) {
            if (meta !== undefined) meta.thinkInterval = -1;
            mod.StartIntervalThink(-1);
        } else {
            const clamped = Math.max(0.03, nextInterval);
            if (meta === undefined || Math.abs(meta.thinkInterval - clamped) > 0.005) {
                if (meta !== undefined) meta.thinkInterval = clamped;
                mod.StartIntervalThink(clamped);
            }
        }
    },

    onDriverDestroyed(mod: OmgMod.modifier_ot_mutator_slot_driver): void {
        const idx = findIdxByMod(mod);
        if (idx >= 0) {
            detachDriverAt(idx, true);
        }
    },

    absorbAstralShieldDamage(
        victim: CDOTA_BaseNPC,
        event: ModifierAttackEvent,
        shieldMod: OmgMod.modifier_ot_mutator_astral_shield,
    ): number {
        const flags = (event as (ModifierAttackEvent & { damage_flags?: number }) | undefined)?.damage_flags ?? 0;
        if ((flags & DamageFlag.HPLOSS) !== 0) {
            return 0;
        }
        const cur = shieldMod.amount;
        const dmg = event !== undefined ? (event.damage ?? 0) : 0;
        if (cur <= 0 || dmg <= 0) return 0;
        const blocked = Math.min(cur, dmg);
        const rem = cur - blocked;
        if (rem <= 0) {
            const vIdx = SoA.uEntIdx(victim);
            const source = shieldMod.GetAbility();
            shieldMod.setAmount(0);
            shieldMod.Destroy();
            if (vIdx > 0 && ((S.pool.ownerHookMask[vIdx] ?? 0) & Common.DRV_HOOK_SHIELD_BROKEN) !== 0) {
                const ownerDrivers = S.pool.driversByOwner[vIdx];
                if (ownerDrivers !== undefined) {
                    for (let i = 0; i < ownerDrivers.length; i++) {
                        const ctx = ownerDrivers[i];
                        if (!ctx.mod.IsNull() && source === ctx.runtimeAbility) {
                            MUTATOR_HANDLERS[ctx.mutatorIdx]?.onAstralShieldBroken?.(ctx, ARBITER_API);
                        }
                    }
                }
            }
        } else {
            shieldMod.setAmount(rem);
        }
        return -blocked;
    },

    onAstralShieldDestroyed(victim: CDOTA_BaseNPC | undefined): void {
        const vIdx = SoA.uEntIdx(victim);
        if (vIdx >= 0) {
            destroyShieldVfxForEnt(vIdx);
        }
    },
};

/** Mounts `modifier_ot_mutator_slot_driver` entries onto an external unit (e.g. `EB*` Boss or non-Commander hero). */
export function registerExternalUnitDrivers(
    unit: CDOTA_BaseNPC,
    entries: ReadonlyArray<ExternalUnitDriverSpec>,
): void {
    if (!IsServer() || unit === undefined || unit.IsNull()) return;
    ensureMutatorModulesLoaded();

    const existingMods = unit.FindAllModifiersByName(MutCat.MUTATION_SLOT_DRIVER_MODIFIER);
    for (let i = 0; i < existingMods.length; i++) {
        const drv = existingMods[i] as OmgMod.modifier_ot_mutator_slot_driver | undefined;
        if (drv !== undefined && !drv.IsNull()) {
            drv.OnMutationUnequipped?.(drv.boundSlotId ?? "BASIC_0");
            drv.Destroy();
        }
    }

    for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        const ab = e.ability;
        if (ab === undefined || ab.IsNull()) continue;
        const abName = ab.GetAbilityName();
        if (abName === "") continue;
        const slotId = e.slotId ?? S.BOSS_SLOT_IDS[i % S.BOSS_SLOT_IDS.length];
        const code = MutCat.formatMutatorCode(e.mutatorIdx);
        const variantId = `${abName}:${code}`;
        const added = unit.AddNewModifier(unit, ab, MutCat.MUTATION_SLOT_DRIVER_MODIFIER, {
            ability_name: abName,
            mutator_idx: e.mutatorIdx,
        }) as OmgMod.modifier_ot_mutator_slot_driver | undefined;
        if (added !== undefined && !added.IsNull()) {
            added.boundSlotId = slotId;
            added.boundVariantId = variantId;
            added.OnMutationEquipped?.(slotId, ab, variantId);
        }
    }
}

/** Only a genuine match may take the encounter family. Other spells keep a
 * compatible boss rule or their native behavior. Equipment remains independent. */
export function equipUniversalBossMutator(boss: CDOTA_BaseNPC, mutatorIdx: MutCat.OmgMutatorIndex): void {
    if (!IsServer() || boss === undefined || boss.IsNull()) return;
    ensureMutatorModulesLoaded();

    const bossEntIdx = SoA.uEntIdx(boss);
    const driverSpecs: ExternalUnitDriverSpec[] = [];
    const maxSlot = Math.min(31, boss.GetAbilityCount() - 1);
    for (let i = 0; i <= maxSlot; i++) {
        const ab = boss.GetAbilityByIndex(i);
        if (ab === undefined || ab.IsNull() || ab.IsItem() || ab.IsHidden()) continue;
        const abName = ab.GetAbilityName();
        if (
            abName === "" ||
            S.BOSS_SKIP_EXACT[abName] === 1 ||
            string.sub(abName, 1, 18) === "ot_u_intrinsic_air" ||
            string.sub(abName, 1, 14) === "special_bonus_" ||
            string.sub(abName, 1, 5) === "item_"
        ) {
            continue;
        }
        const mask = Common.resolveEffectiveCompatMask(ab);
        const rules = MutCat.getCompatibleMutatorSpecs(mask, "BOSS", abName);
        if (rules.length === 0) continue;
        let selected = rules[0];
        for (const rule of rules) {
            if (rule.idx === mutatorIdx) { selected = rule; break; }
            if (rule.idx === 20 || (rule.idx === 26 && selected.idx !== 20)) selected = rule;
        }
        driverSpecs.push({
            ability: ab, mutatorIdx: selected.idx,
            slotId: S.BOSS_SLOT_IDS[driverSpecs.length % S.BOSS_SLOT_IDS.length],
        });
    }
    if (bossEntIdx > 0 && !boss.HasModifier(OmgMod.modifier_ot_external_spell_overrides.name)) {
        boss.AddNewModifier(boss, undefined, OmgMod.modifier_ot_external_spell_overrides.name, S.EMPTY_KV);
    }

    registerExternalUnitDrivers(boss, driverSpecs);

    for (let i = 0; i < driverSpecs.length; i++) {
        const ab = driverSpecs[i].ability;
        if (!ab.IsNull() && ab.GetLevel() > 0) {
            ab.RefreshIntrinsicModifier();
            const intr = ab.GetIntrinsicModifierName();
            if (intr !== undefined && intr !== "") {
                boss.FindModifierByName(intr)?.ForceRefresh();
            }
        }
    }
}

/** Cancels deferred synthetic casts, notifies `onQuiesce` on all active drivers, and parks all pooled Phantoms & Stands. */
export function quiesceAndParkAll(): void {
    if (!IsServer()) return;
    S.pool.epochSeq += 1;
    clearRecordInPlace(S.syncPotencyCaster);
    clearRecordInPlace(S.syncPotencyPct);
    clearRecordInPlace(S.echoPotencyCaster);
    clearRecordInPlace(S.echoPotencyPct);
    clearRecordInPlace(S.echoPotencyUntil);
    clearRecordInPlace(S.periodicExemptByInfIdx);
    clearRecordInPlace(S.standOwnerAmpUnit);
    clearRecordInPlace(S.standOwnerAmpRev);
    clearRecordInPlace(S.standOwnerAmpPct);
    DamageMemory.clear();
    clearRecordInPlace(S.ownerDeathNotified);
    clearRecordInPlace(S.ownerDeathNotifiedAt);
    clearRecordInPlace(S.enemyKillNotifiedAt);
    S.syncCcScaleAbIdx = -1;
    S.syncCcScalePct = 100;
    S.echoActiveUntil = 0;
    S.metaDepth = 0;
    inSyntheticCast = false;
    S.bypassDepth = 0;
    OmgHooks.bypassDepth = 0;

    for (let i = 0; i < 64; i++) {
        clearDeferredSlot(S.pool.deferredRing[i]);
    }
    S.pool.deferredCount = 0;

    for (let i = 0; i < 2; i++) {
        parkStandSlot(i);
        const st = S.pool.stands[i];
        if (st.unit !== undefined && !st.unit.IsNull()) {
            stripStandTransientModifiersAndDeactivate(st.unit, st, 0);
            if (st.unit.GetAbilityCount() >= 8) {
                retireStandCarrier(i);
            }
        }
    }
    for (let pass = 0; pass < 2; pass++) {
        const pool = pass === 0 ? S.pool.phantoms : S.pool.attackEchoPhantoms;
        for (let i = 0; i < pool.length; i++) {
            parkPhantomPoolSlot(pool, i);
        }
    }

    const drivers = S.pool.drivers;
    for (let i = 0; i < drivers.length; i++) {
        const ctx = drivers[i];
        const meta = S.pool.driverMetas[i];
        if (meta !== undefined) {
            meta.phaseOpen = false;
            meta.phaseOpenedAt = -10;
            meta.lastOrbFullyCastAt = -10;
            meta.lastClaimedOrbStamp = -10;
            meta.lastClaimedOrbCdEnd = -10;
            meta.preOrderAbIdx = -1;
            meta.preOrderAt = -10;
        }
        if (!ctx.mod.IsNull() && !ctx.owner.IsNull()) {
            MUTATOR_HANDLERS[ctx.mutatorIdx]?.onQuiesce?.(ctx, ARBITER_API);
            sweepMutatorStatusModifiers(ctx.owner);
        }
    }
    recomputeFastExitFlags();

    for (const [k, pfx] of pairs(S.pool.shieldPfxByEnt)) {
        if (pfx !== undefined) {
            ParticleManager.DestroyParticle(pfx, false);
            ParticleManager.ReleaseParticleIndex(pfx);
            S.pool.shieldPfxByEnt[k] = undefined;
        }
        const ent = k > 0 ? (EntIndexToHScript(k as EntityIndex) as CDOTA_BaseNPC | undefined) : undefined;
        if (ent !== undefined && !ent.IsNull()) {
            ent.RemoveModifierByName(OmgMod.modifier_ot_mutator_astral_shield.name);
        }
    }

    const cmd = getRuntimeHost()?.getCommander();
    if (cmd !== undefined && !cmd.IsNull()) {
        cmd.RemoveModifierByName(OmgMod.modifier_ot_mutator_astral_shield.name);
        sweepMutatorStatusModifiers(cmd);
        const cmdName = cmd.GetUnitName();
        const curSkin = Dresser.getDressedUnitSkinKey(cmd);
        if (curSkin !== "") {
            for (let i = 0; i < S.pool.phantoms.length; i++) {
                const sl = S.pool.phantoms[i];
                if (sl.heroName === cmdName && sl.skinKey !== "" && sl.skinKey !== curSkin) {
                    sl.skinKey = "";
                }
            }
        }
    }
    if (S.activeDriverCount > 0) {
        ensureArbiterThinkRunning();
    }
}

/** Dispatches `onOwnerDied` idempotently per death to all slot drivers belonging to `owner` (Commander `1-HP` defeat or Hero death). */
export function onOwnerDied(owner: CDOTA_BaseNPC | undefined): void {
    if (S.activeDriverCount <= 0 || owner === undefined || owner.IsNull()) return;
    const oIdx = SoA.uEntIdx(owner);
    if (oIdx <= 0) return;
    const ownerDrivers = S.pool.driversByOwner[oIdx];
    const hasShieldMod = owner.HasModifier(OmgMod.modifier_ot_mutator_astral_shield.name);
    if (ownerDrivers === undefined && S.pool.shieldPfxByEnt[oIdx] === undefined && !hasShieldMod) return;

    const now = GameRules.GetGameTime();
    if (S.ownerDeathNotified[oIdx] === true || now - (S.ownerDeathNotifiedAt[oIdx] ?? -10) < 0.25) {
        return;
    }
    S.ownerDeathNotified[oIdx] = true;
    S.ownerDeathNotifiedAt[oIdx] = now;
    destroyShieldVfxForEnt(oIdx);
    owner.RemoveModifierByName(OmgMod.modifier_ot_mutator_astral_shield.name);
    if (ownerDrivers !== undefined) {
        for (let i = 0; i < ownerDrivers.length; i++) {
            const ctx = ownerDrivers[i];
            if (!ctx.mod.IsNull()) {
                const meta = findMetaByCtx(ctx);
                if (meta !== undefined) {
                    meta.phaseOpen = false;
                    meta.phaseOpenedAt = -10;
                    meta.preOrderAbIdx = -1;
                    meta.preOrderAt = -10;
                }
                MUTATOR_HANDLERS[ctx.mutatorIdx]?.onOwnerDied?.(ctx, ARBITER_API);
            }
        }
    }
}

function dispatchEnemyKilledToOpposingDrivers(
    victim: CDOTA_BaseNPC,
    vIdx: number,
    inflictor: CDOTABaseAbility | undefined,
    killer?: CDOTA_BaseNPC,
): void {
    if (S.enemyKillDriverCount <= 0 || vIdx < 0) return;
    const g = globalThis as unknown as {
        __otSuppressVoidRuptureOnRout?: boolean;
    };
    if (g.__otSuppressVoidRuptureOnRout === true) {
        return;
    }
    if (SoA.hasUnitFlag(vIdx, SoA.UnitFlag.OMG_PROXY | SoA.UnitFlag.COSMETIC_PROP)) {
        return;
    }
    const now = GameRules.GetGameTime();
    if (now - (S.enemyKillNotifiedAt[vIdx] ?? -10) < 0.20) {
        return;
    }
    S.enemyKillNotifiedAt[vIdx] = now;

    const vTeam = victim.GetTeamNumber();
    const drivers = S.pool.drivers;
    for (let i = 0; i < drivers.length; i++) {
        const ctx = drivers[i];
        if ((ctx.hookMask & Common.DRV_HOOK_ENEMY_KILLED) === 0) continue;
        if (!isOwnerEligibleForReactiveHook(ctx) || ctx.owner.GetTeamNumber() === vTeam) continue;
        MUTATOR_HANDLERS[ctx.mutatorIdx]?.onEnemyKilled?.(ctx, victim, inflictor, ARBITER_API, killer);
    }
}

/**
 * Invoked BEFORE `UnitEventHub.clearUnit` purges debuffs when a persistent `GOODGUYS` Hero/Commander
 * hits the `1 HP` defeat clamp: runs `onOwnerDied(defeatedUnit)` AND notifies opposing `BADGUYS` Boss
 * `onEnemyKilled` drivers for effects that settle or transfer on death.
 */
export function onPersistentUnitDefeated(
    defeatedUnit: CDOTA_BaseNPC | undefined,
    _attacker?: CDOTA_BaseNPC,
    inflictor?: CDOTABaseAbility,
): void {
    if (S.activeDriverCount <= 0 || defeatedUnit === undefined || defeatedUnit.IsNull()) return;
    onOwnerDied(defeatedUnit);
    dispatchEnemyKilledToOpposingDrivers(defeatedUnit, SoA.uEntIdx(defeatedUnit), inflictor, _attacker);
}

/** Intercepts or records manual Commander / Clone orders in `ExecuteOrderFilter` (`return false` cancels the order). */
export function onCommanderExecuteOrder(
    cmd: CDOTA_BaseNPC_Hero | undefined,
    event: ExecuteOrderFilterEvent,
): boolean {
    if (S.activeDriverCount <= 0 || S.metaDepth > 0 || cmd === undefined || cmd.IsNull()) {
        return true;
    }
    const cIdx = SoA.uEntIdx(cmd);
    const ownerDrivers = cIdx > 0 ? S.pool.driversByOwner[cIdx] : undefined;
    if (ownerDrivers === undefined) {
        return true;
    }
    if (S.ownerDeathNotified[cIdx] === true && cmd.IsAlive() && !SoA.hasUnitFlag(cIdx, SoA.UnitFlag.DEFEATED)) {
        S.ownerDeathNotified[cIdx] = undefined;
    }
    const order = event.order_type;
    const posX = event.position_x ?? 0;
    const posY = event.position_y ?? 0;
    const posZ = event.position_z ?? 128;
    const abRaw = (event.entindex_ability ?? 0) as number;
    const tgtRaw = (event.entindex_target ?? 0) as number;
    const now = GameRules.GetGameTime();

    if (order === UnitOrder.VECTOR_TARGET_POSITION && abRaw > 0) {
        S.pendingVecX = posX;
        S.pendingVecY = posY;
        S.pendingVecAbIdx = abRaw;
        S.pendingVecAt = now;
        return true;
    }

    const orderAb = abRaw > 0 ? (EntIndexToHScript(abRaw as EntityIndex) as CDOTABaseAbility | undefined) : undefined;
    const target = tgtRaw > 0 ? (EntIndexToHScript(tgtRaw as EntityIndex) as CDOTA_BaseNPC | undefined) : undefined;

    if (order === UnitOrder.CAST_TARGET && abRaw > 0 && tgtRaw > 0) {
        S.lastOrbOrderAbIdx = abRaw;
        S.lastOrbOrderTgtIdx = tgtRaw;
        S.lastOrbOrderAt = now;
        if (S.lastPointOrderAbIdx === abRaw) {
            S.lastPointOrderAbIdx = -1;
        }
    } else if (order === UnitOrder.CAST_POSITION && abRaw > 0) {
        S.lastPointOrderAbIdx = abRaw;
        S.lastPointOrderAt = now;
    }

    const isCastOrder =
        order === UnitOrder.CAST_NO_TARGET ||
        order === UnitOrder.CAST_POSITION ||
        order === UnitOrder.CAST_TARGET;
    const isCancelOrder = order === UnitOrder.STOP || order === UnitOrder.HOLD_POSITION;

    for (let i = 0; i < ownerDrivers.length; i++) {
        const ctx = ownerDrivers[i];
        if (ctx.mod.IsNull() || ctx.runtimeAbility.IsNull()) continue;
        const meta = findMetaByCtx(ctx);
        if (
            meta !== undefined &&
            meta.phaseOpen &&
            (isCancelOrder || (!ctx.runtimeAbility.IsInAbilityPhase() && now - meta.phaseOpenedAt > 0.15))
        ) {
            meta.phaseOpen = false;
        }
        if (meta !== undefined && isCancelOrder) {
            meta.preOrderAbIdx = -1;
            meta.preOrderAt = -10;
        }
        const triggersOwn =
            isCastOrder && orderAb !== undefined && !orderAb.IsNull() && !orderAb.IsItem() && doesAbilityTriggerDriverCast(ctx, orderAb);
        if (triggersOwn && orderAb !== undefined) {
            if (meta !== undefined) {
                meta.preOrderAbIdx = abRaw;
                meta.preOrderAt = now;
            }
            const snap = ctx.lastCast;
            const oPos = cmd.GetAbsOrigin();
            const oFwd = cmd.GetForwardVector();
            snap.casterX = oPos.x;
            snap.casterY = oPos.y;
            snap.casterZ = oPos.z;
            snap.fwdX = oFwd.x;
            snap.fwdY = oFwd.y;
            snap.castTime = now;
            if (order === UnitOrder.CAST_TARGET && target !== undefined && !target.IsNull()) {
                const tp = target.GetAbsOrigin();
                snap.targetEntIdx = tgtRaw;
                snap.wasPointCast = false;
                snap.cursorX = tp.x;
                snap.cursorY = tp.y;
                snap.cursorZ = tp.z;
                snap.hasCursor = true;
            } else if (order === UnitOrder.CAST_POSITION) {
                snap.targetEntIdx = -1;
                snap.wasPointCast = true;
                snap.cursorX = posX;
                snap.cursorY = posY;
                snap.cursorZ = posZ;
                snap.hasCursor = true;
            } else {
                snap.targetEntIdx = -1;
                snap.wasPointCast = false;
                snap.hasCursor = false;
            }
            if (S.pendingVecAbIdx === abRaw && now - S.pendingVecAt <= 2.5) {
                snap.vecEndX = S.pendingVecX;
                snap.vecEndY = S.pendingVecY;
                snap.hasVecEnd = true;
            } else {
                snap.hasVecEnd = false;
            }
        }
        const h = MUTATOR_HANDLERS[ctx.mutatorIdx];
        if (h?.onPreOrder !== undefined) {
            const res = h.onPreOrder(ctx, order, target, posX, posY, posZ, orderAb, ARBITER_API);
            if (res === false) {
                return false;
            }
        }
        if (
            triggersOwn &&
            orderAb !== undefined &&
            h?.onAbilityPhaseStart !== undefined &&
            orderAb.GetCastPoint() <= 0.01 &&
            orderAb.IsFullyCastable() &&
            !cmd.IsSilenced() &&
            !cmd.IsStunned() &&
            (meta === undefined || !meta.phaseOpen)
        ) {
            let inImmediateRange = order === UnitOrder.CAST_NO_TARGET;
            if (!inImmediateRange) {
                const oPos = cmd.GetAbsOrigin();
                const effRange = orderAb.GetEffectiveCastRange(oPos, target as unknown as object);
                if (effRange <= 0) {
                    inImmediateRange = true;
                } else {
                    const ax =
                        order === UnitOrder.CAST_TARGET && target !== undefined && !target.IsNull()
                            ? target.GetAbsOrigin().x
                            : posX;
                    const ay =
                        order === UnitOrder.CAST_TARGET && target !== undefined && !target.IsNull()
                            ? target.GetAbsOrigin().y
                            : posY;
                    const dx = ax - oPos.x;
                    const dy = ay - oPos.y;
                    const reach = effRange + cmd.GetHullRadius() + 96;
                    inImmediateRange = dx * dx + dy * dy <= reach * reach;
                }
            }
            if (inImmediateRange) {
                if (meta !== undefined) {
                    meta.phaseOpen = true;
                    meta.phaseOpenedAt = now;
                }
                h.onAbilityPhaseStart(ctx, orderAb, ARBITER_API);
            }
        }
    }
    return true;
}

export function onHubAbilityPhaseStart(
    caster: CDOTA_BaseNPC | undefined,
    castAb: CDOTABaseAbility | undefined,
): void {
    if (
        S.activeDriverCount <= 0 ||
        S.metaDepth > 0 ||
        caster === undefined ||
        caster.IsNull() ||
        castAb === undefined ||
        castAb.IsNull() ||
        castAb.IsItem()
    ) {
        return;
    }
    const cIdx = SoA.uEntIdx(caster);
    if (cIdx <= 0) return;
    const ownerDrivers = S.pool.driversByOwner[cIdx];
    if (ownerDrivers === undefined) return;

    const now = GameRules.GetGameTime();
    for (let i = 0; i < ownerDrivers.length; i++) {
        const ctx = ownerDrivers[i];
        if (ctx.mod.IsNull() || !doesAbilityTriggerDriverCast(ctx, castAb)) continue;
        const meta = findMetaByCtx(ctx);
        if (meta !== undefined) {
            if (meta.phaseOpen && now - meta.phaseOpenedAt < 0.08) {
                continue;
            }
            meta.phaseOpen = true;
            meta.phaseOpenedAt = now;
        }
        snapshotCastFromAbility(ctx, castAb, undefined, false);
        MUTATOR_HANDLERS[ctx.mutatorIdx]?.onAbilityPhaseStart?.(ctx, castAb, ARBITER_API);
    }
}

export function onPlayerBeginCast(ev: DotaPlayerBeginCastEvent): void {
    if (S.activeDriverCount <= 0 || S.metaDepth > 0 || ev === undefined) return;
    const cIdx = (ev.caster_entindex ?? -1) as number;
    if (cIdx <= 0 || S.pool.driversByOwner[cIdx] === undefined) return;

    const abName = ev.abilityname ?? "";
    if (abName === "") return;
    const caster = EntIndexToHScript(ev.caster_entindex) as CDOTA_BaseNPC | undefined;
    if (caster === undefined || caster.IsNull()) return;
    onHubAbilityPhaseStart(caster, caster.FindAbilityByName(abName));
}

export function onOwnerEvaded(victim: CDOTA_BaseNPC | undefined, attacker: CDOTA_BaseNPC | undefined): void {
    if (S.activeDriverCount <= 0 || victim === undefined || victim.IsNull()) return;
    const vIdx = SoA.uEntIdx(victim);
    if (vIdx <= 0 || ((S.pool.ownerHookMask[vIdx] ?? 0) & Common.DRV_HOOK_OWNER_DAMAGED) === 0) return;
    const vDrivers = S.pool.driversByOwner[vIdx];
    if (vDrivers === undefined) return;
    for (let i = 0; i < vDrivers.length; i++) {
        const ctx = vDrivers[i];
        if ((ctx.hookMask & Common.DRV_HOOK_OWNER_DAMAGED) !== 0 && isOwnerEligibleForReactiveHook(ctx)) {
            MUTATOR_HANDLERS[ctx.mutatorIdx]?.onOwnerDamagedOrEvaded?.(ctx, attacker, 0, true, ARBITER_API);
        }
    }
}

function findStandSlotForAttacker(attackerIdx: number): StandPoolSlot | undefined {
    for (let i = 0; i < 2; i++) {
        const st = S.pool.stands[i];
        if (st.active && st.unit !== undefined && !st.unit.IsNull() && (st.unit.entindex() as number) === attackerIdx) {
            return st;
        }
    }
    return undefined;
}

/** Central `CombatDamageHub` hook (`O(1)` 2-array-read fast exit on non-driver hits, `0` `GetAbilityName()` FFI). */
export function onDamageFilter(
    ev: DamageFilterEvent,
    attacker: CDOTA_BaseNPC | undefined,
    victim: CDOTA_BaseNPC,
    inflictor: CDOTABaseAbility | undefined,
    damageFlags = 0,
    knownVictimIdx?: number,
    knownAttackerIdx?: number,
    knownNow?: number,
): boolean {
    if (ev.damage <= 0) return true;

    // 1. Budgeted synthetic attack scaling for secondary attacks:
    if (S.inBudgetedAttack) {
        const multPct = S.budgetedAtkCritPct > 100 ? S.budgetedAtkCritPct : S.budgetedAtkDmgPct;
        if (multPct !== 100) {
            ev.damage = ev.damage * (multPct * 0.01);
        }
        if (S.budgetedAtkCritPct > 100) {
            const now = knownNow !== undefined ? knownNow : GameRules.GetGameTime();
            if (now - S.lastCritAlertAt >= 0.08) {
                S.lastCritAlertAt = now;
                Overhead.showAmount(victim, "crit", ev.damage);
            }
        }
        return ev.damage > 0;
    }

    const vIdx = knownVictimIdx !== undefined && knownVictimIdx >= 0 ? knownVictimIdx : SoA.uEntIdx(victim);
    const aIdx = knownAttackerIdx !== undefined ? knownAttackerIdx : SoA.uEntIdx(attacker);
    const vMask = vIdx > 0 ? (S.pool.ownerHookMask[vIdx] ?? 0) : 0;
    const aMask = aIdx > 0 ? (S.pool.ownerHookMask[aIdx] ?? 0) : 0;

    // 2. Owner damaged notification (`M15`, `O(1)` gated on `DRV_HOOK_OWNER_DAMAGED`):
    if (
        S.bypassDepth === 0 &&
        (damageFlags & (DamageFlag.HPLOSS | DamageFlag.REFLECTION)) === 0 &&
        (vMask & Common.DRV_HOOK_OWNER_DAMAGED) !== 0 &&
        attacker !== victim
    ) {
        const vDrivers = S.pool.driversByOwner[vIdx];
        if (vDrivers !== undefined) {
            for (let i = 0; i < vDrivers.length; i++) {
                const ctx = vDrivers[i];
                if ((ctx.hookMask & Common.DRV_HOOK_OWNER_DAMAGED) !== 0 && isOwnerEligibleForReactiveHook(ctx)) {
                    MUTATOR_HANDLERS[ctx.mutatorIdx]?.onOwnerDamagedOrEvaded?.(ctx, attacker, ev.damage, false, ARBITER_API);
                }
            }
        }
    }

    if (attacker === undefined || aIdx <= 0 || attacker === victim) {
        return true;
    }

    const isProxyAttacker = SoA.hasUnitFlag(aIdx, SoA.UnitFlag.OMG_PROXY);
    if (
        !isProxyAttacker &&
        aMask === 0 &&
        S.metaDepth === 0 &&
        S.echoActiveUntil <= 0 &&
        S.pool.driversByOwner[aIdx] === undefined
    ) {
        return true;
    }

    const now = knownNow !== undefined ? knownNow : GameRules.GetGameTime();
    if (S.echoActiveUntil > 0 && now >= S.echoActiveUntil) {
        S.echoActiveUntil = 0;
    }

    // 3. Synthetic projected-cast & Autonomous Stand potency scaling:
    let synthetic = S.metaDepth > 0 || isProxyAttacker;
    if (isProxyAttacker) {
        const standSlot = findStandSlotForAttacker(aIdx);
        if (standSlot !== undefined && standSlot.potencyPct !== 100) {
            ev.damage = ev.damage * (standSlot.potencyPct * 0.01);
        }
    } else if (inflictor !== undefined && !inflictor.IsNull()) {
        const infIdx = inflictor.entindex() as number;
        const syncPct =
            S.metaDepth > 0 && S.syncPotencyCaster[infIdx] === aIdx ? S.syncPotencyPct[infIdx] : undefined;
        if (syncPct !== undefined) {
            if (syncPct !== 100) {
                ev.damage = ev.damage * (syncPct * 0.01);
            }
        } else if (
            S.echoPotencyCaster[infIdx] === aIdx &&
            (S.echoPotencyUntil[infIdx] ?? 0) > now &&
            S.echoPotencyPct[infIdx] !== undefined
        ) {
            synthetic = true;
            const isPeriodicExempt =
                (damageFlags & (2097152 | DamageFlag.PROPERTY_FIRE)) !== 0 ||
                isPeriodicDotInflictor(inflictor, infIdx);
            if (!isPeriodicExempt) {
                ev.damage = ev.damage * (S.echoPotencyPct[infIdx]! * 0.01);
            }
        }
    }

    if (
        S.bypassDepth > 0 ||
        synthetic ||
        S.inBudgetedAttack ||
        (damageFlags & (DamageFlag.HPLOSS | DamageFlag.REFLECTION)) !== 0 ||
        (aMask & Common.DRV_HOOK_DAMAGE_DEALT) === 0 ||
        attacker.GetTeamNumber() === victim.GetTeamNumber()
    ) {
        return ev.damage > 0;
    }

    // 4. Mutated ability damage hooks (`O(1)` gated on `ownerHookMask[aIdx] & DRV_HOOK_DAMAGE_DEALT`):
    const hasInf = inflictor !== undefined && !inflictor.IsNull() && !inflictor.IsItem();
    if (inflictor !== undefined && !hasInf) {
        return ev.damage > 0;
    }

    const ownerDrivers = S.pool.driversByOwner[aIdx];
    if (ownerDrivers === undefined) {
        return ev.damage > 0;
    }

    const isBossOrHero =
        SoA.hasUnitFlag(
            vIdx,
            SoA.UnitFlag.IS_CAPTAIN |
                SoA.UnitFlag.IS_HERO_CREEP |
                SoA.UnitFlag.IS_COMMANDER |
                SoA.UnitFlag.IS_ENEMY_LEADER,
        ) ||
        victim.IsRealHero() ||
        victim.IsAncient();

    let firedMutatorLo = 0;
    let firedMutatorHi = 0;
    // Apply cross-slot M24 last so other skill multipliers never scale a
    // release. A direct M24 hit consumes its bit first and cancels this pass.
    let reserve: Common.SlotDriverRuntimeCtx | undefined;
    const count = ownerDrivers.length;
    for (let i = 0; i <= count; i++) {
        const release = i === count;
        const ctx: Common.SlotDriverRuntimeCtx | undefined = release ? reserve : ownerDrivers[i];
        if (ctx === undefined) break;
        if ((ctx.hookMask & Common.DRV_HOOK_DAMAGE_DEALT) === 0 || ctx.mod.IsNull()) continue;
        const isHiBit = ctx.mutatorIdx >= 31;
        const mutatorBit = 1 << (isHiBit ? ctx.mutatorIdx - 31 : ctx.mutatorIdx);
        if (((isHiBit ? firedMutatorHi : firedMutatorLo) & mutatorBit) !== 0) continue;
        const h = MUTATOR_HANDLERS[ctx.mutatorIdx];
        if (h?.onMutatedDamageDealt === undefined) continue;
        const matches = !release && (hasInf
            ? doesAbilityMatchDriverDamageOrMod(ctx, inflictor)
            : isOrbHitForDriver(ctx, findMetaByCtx(ctx), vIdx, now, false));
        if (!matches && !release) {
            if (ctx.mutatorIdx !== 24 || reserve !== undefined || !hasInf ||
                ctx.i1 <= 0 || now < ctx.f0 || !MutReserve.isReserveTarget(victim, vIdx, isBossOrHero, attacker) ||
                inflictor.IsPassive() || inflictor.GetLevel() < 1 || inflictor.GetCaster() !== attacker) continue;
            reserve = ctx;
            continue;
        }
        if (isHiBit) {
            firedMutatorHi |= mutatorBit;
        } else {
            firedMutatorLo |= mutatorBit;
        }

        const p = S.dmgHookScratch;
        p.attacker = attacker;
        p.victim = victim;
        p.victimEntIdx = vIdx;
        p.inflictor = inflictor;
        p.damage = ev.damage;
        p.damageType = ev.damagetype_const;
        p.damageFlags = damageFlags as DamageFlag;
        p.isBossOrHero = isBossOrHero;
        p.isFromMutatedAbility = matches;
        if (matches) h.onMutatedDamageDealt(ctx, p, ARBITER_API);
        else h.onOtherSpellDamage?.(ctx, p, ARBITER_API);
        ev.damage = p.damage;
        if (p.damageType !== ev.damagetype_const) {
            ev.damagetype_const = p.damageType;
        }
        if (ev.damage <= 0) {
            return false;
        }
    }
    return ev.damage > 0;
}

export function onModifierGainedFilter(ev: ModifierGainedFilterEvent): boolean {
    const hasCcScale = S.metaDepth > 0 && S.syncCcScalePct !== 100;
    if (S.modFilterDriverCount <= 0 && !hasCcScale) {
        return true;
    }
    const dur = ev.duration;
    if (dur <= 0.25) return true;
    const modName = ev.name_const ?? "";
    if (string.find(modName, "modifier_ot_mutator_", 1, true)[0] === 1) {
        return true;
    }
    const abIdx = (ev.entindex_ability_const ?? -1) as number;
    if (abIdx <= 0) return true;
    const casterIdx = (ev.entindex_caster_const ?? -1) as number;
    const parentIdx = (ev.entindex_parent_const ?? -1) as number;
    if (casterIdx <= 0 || parentIdx <= 0 || casterIdx === parentIdx) {
        return true;
    }
    if (hasCcScale && S.syncCcScaleAbIdx === abIdx) {
        ev.duration = Math.max(0.15, dur * (S.syncCcScalePct * 0.01));
    }
    if (S.modFilterDriverCount <= 0) {
        return true;
    }
    if (S.metaDepth > 0 || S.bypassDepth > 0 || SoA.hasUnitFlag(casterIdx, SoA.UnitFlag.OMG_PROXY)) return true;
    const effOwnerIdx = casterIdx;
    if (effOwnerIdx <= 0 || ((S.pool.ownerHookMask[effOwnerIdx] ?? 0) & Common.DRV_HOOK_MOD_GAINED) === 0) {
        return true;
    }
    const ownerDrivers = S.pool.driversByOwner[effOwnerIdx];
    if (ownerDrivers === undefined) {
        return true;
    }

    const ab = EntIndexToHScript(ev.entindex_ability_const) as CDOTABaseAbility | undefined;
    if (ab === undefined || ab.IsNull()) {
        return true;
    }
    const victim = EntIndexToHScript(ev.entindex_parent_const) as CDOTA_BaseNPC | undefined;
    const caster = EntIndexToHScript(ev.entindex_caster_const) as CDOTA_BaseNPC | undefined;
    if (
        victim === undefined ||
        victim.IsNull() ||
        caster === undefined ||
        caster.IsNull() ||
        victim.GetTeamNumber() === caster.GetTeamNumber()
    ) {
        return true;
    }

    let firedMutatorLo = 0;
    let firedMutatorHi = 0;
    for (let i = 0; i < ownerDrivers.length; i++) {
        const ctx = ownerDrivers[i];
        if ((ctx.hookMask & Common.DRV_HOOK_MOD_GAINED) === 0 || ctx.mod.IsNull()) continue;
        const isHiBit = ctx.mutatorIdx >= 31;
        const mutatorBit = 1 << (isHiBit ? ctx.mutatorIdx - 31 : ctx.mutatorIdx);
        if (((isHiBit ? firedMutatorHi : firedMutatorLo) & mutatorBit) !== 0) continue;
        if (!doesAbilityMatchDriverDamageOrMod(ctx, ab)) continue;
        if (isHiBit) {
            firedMutatorHi |= mutatorBit;
        } else {
            firedMutatorLo |= mutatorBit;
        }

        const h = MUTATOR_HANDLERS[ctx.mutatorIdx];
        if (h?.onModifierGained !== undefined) {
            const nextDur = h.onModifierGained(ctx, victim, modName, ev.duration, ARBITER_API, ab);
            if (typeof nextDur === "number" && nextDur > 0) {
                ev.duration = nextDur;
            }
        }
    }
    return true;
}

export function onEntityKilled(ev: EntityKilledEvent, killed: CDOTA_BaseNPC): void {
    if (S.activeDriverCount <= 0 || killed.IsNull()) return;
    const g = globalThis as unknown as {
        __otSuppressVoidRuptureOnRout?: boolean;
    };
    if (g.__otSuppressVoidRuptureOnRout === true) {
        return;
    }
    const kTeam = killed.GetTeamNumber();
    if (kTeam === DotaTeam.GOODGUYS || kTeam === DotaTeam.BADGUYS) {
        onOwnerDied(killed);
    }
    if (kTeam !== DotaTeam.GOODGUYS && kTeam !== DotaTeam.BADGUYS) return;

    const infRaw = (ev.entindex_inflictor ?? -1) as number;
    const inflictor = infRaw > 0 ? (EntIndexToHScript(ev.entindex_inflictor) as CDOTABaseAbility | undefined) : undefined;
    const killerIndex = (ev.entindex_attacker ?? -1) as number;
    const killer = killerIndex > 0 ? EntIndexToHScript(ev.entindex_attacker) as CDOTA_BaseNPC | undefined : undefined;
    dispatchEnemyKilledToOpposingDrivers(killed, SoA.uEntIdx(killed), inflictor, killer);
}

export function notifyEnemyAbilityCast(caster: CDOTA_BaseNPC | undefined, enemyAb: CDOTABaseAbility | undefined): void {
    if (
        S.enemyCastDriverCount <= 0 ||
        caster === undefined ||
        caster.IsNull() ||
        !caster.IsAlive() ||
        enemyAb === undefined ||
        enemyAb.IsNull() ||
        enemyAb.IsItem() ||
        enemyAb.IsPassive()
    ) {
        return;
    }
    const cTeam = caster.GetTeamNumber();
    if (cTeam !== DotaTeam.GOODGUYS && cTeam !== DotaTeam.BADGUYS) return;
    const cIdx = SoA.uEntIdx(caster);
    const abIdx = enemyAb.entindex() as number;
    const now = GameRules.GetGameTime();
    const dedupKey = cIdx * 16384 + abIdx;
    if (dedupKey === S.lastEnemyCastKey && now - S.lastEnemyCastAt < 0.05) {
        return;
    }
    S.lastEnemyCastKey = dedupKey;
    S.lastEnemyCastAt = now;

    const ePos = caster.GetAbsOrigin();
    const drivers = S.pool.drivers;
    for (let i = 0; i < drivers.length; i++) {
        const ctx = drivers[i];
        if ((ctx.hookMask & Common.DRV_HOOK_ENEMY_CAST) === 0 || !isOwnerEligibleForReactiveHook(ctx)) continue;
        if (ctx.owner.GetTeamNumber() === cTeam) continue;
        const oPos = ctx.owner.GetAbsOrigin();
        const dx = ePos.x - oPos.x;
        const dy = ePos.y - oPos.y;
        const distSq = dx * dx + dy * dy;
        const maxRadius: number = ctx.mutatorIdx === 15 ? ClientTune.MUTATOR_PARAMS_GEN.M15.enemyCastRadius : 0;
        if (maxRadius <= 0 || distSq <= maxRadius * maxRadius) {
            MUTATOR_HANDLERS[ctx.mutatorIdx]?.onEnemySpellCastNearby?.(
                ctx,
                caster,
                enemyAb,
                Math.sqrt(distSq),
                ARBITER_API,
            );
        }
    }
}

export function bindServerHooksAndReload(): void {
    if (!IsServer()) return;
    ensureMutatorModulesLoaded();
    OmgMod.setOmgArbiterServerBridge(SERVER_BRIDGE);
    HubMod.UnitEventHub.setAbilityFullyCastObserver(notifyEnemyAbilityCast);
    OmgHooks.bypassDepth = S.bypassDepth;
    OmgHooks.onOverkillDamage = onOverkillDamage;
    OmgHooks.onDamageFilter = onDamageFilter;
    OmgHooks.onOwnerEvaded = onOwnerEvaded;
    OmgHooks.onOwnerDied = onOwnerDied;
    OmgHooks.onCommanderExecuteOrder = onCommanderExecuteOrder;
    (
        globalThis as unknown as {
            __otSpawnAttackEchoPhantom?: (
                owner: CDOTA_BaseNPC,
                target: CDOTA_BaseNPC,
                strikeIdx: number,
                durationSec?: number,
            ) => void;
        }
    ).__otSpawnAttackEchoPhantom = spawnAttackEchoPhantom;
    recomputeFastExitFlags();
    const drivers = S.pool.drivers;
    for (let i = 0; i < drivers.length; i++) {
        const c = drivers[i];
        if (!c.owner.IsNull()) {
            syncOwnerHubSubscription(c.owner, c.ownerEntIdx);
        }
    }
    ensureArbiterThinkRunning();
}

if (IsServer()) {
    bindServerHooksAndReload();
}
