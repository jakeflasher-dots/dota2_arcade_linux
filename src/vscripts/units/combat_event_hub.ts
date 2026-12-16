import { HealCredit } from "../shared/health_credit";
import { getRuntimeHost } from "../core/combat_runtime_host";
import { getSafeBehaviorBits } from "../shared/ability_behavior";
import type { UnitAmountModifier } from "../shared/amount_modifier";
import { readAbilityDamage, readAbilityManaCost } from "../core/ability_amounts";
import {
    clearAllTempAttrSources,
    clearTempAttrSource,
    setTempAttrSource,
} from "../core/temp_attr_ledger";
import {
    UnitFlag,
    UnitFlag2,
    UnitStateSoA,
    hasEntFlag,
    hasUnitFlag,
    hasUnitFlag2,
    isHeroTargetEligible,
    isTrueLeaderOrBoss,
    safeRemoveManagedNpc,
    setEntFlag,
    uEntIdx,
} from "../core/unit_state_soa";
import * as Telegraph from "../shared/ground_telegraph";
import * as PerfTrace from "../core/perf_trace";
import { BALANCE } from "../data/balance_generated";
import { OmgHooks } from "../omg/omg_hooks_bridge";
import { findActiveSlotPakItem, hasHelmWraith } from "../items/ot_timewarped_common";
import "./abilities/unit_mod_hub_statuses";
import {
    type ActiveCreatureDuelPair,
    type mod_ot_u_dream_coil_creature,
    type mod_ot_u_glaives_int_buff,
    setHubStatusServerBridge,
} from "./abilities/unit_mod_hub_statuses";
import type * as IausCoreType from "./ai/iaus_core";
import * as VfxRules from "./data/unit_vfx_rules";
import type { UnitCpRule, UnitVfxSpecFlags } from "./data/unit_vfx_rules";
import type { UnitNpcWargameSpec } from "units/data/roster_specs";

export type { UnitCpRule, UnitVfxSpecFlags } from "./data/unit_vfx_rules";
export {
    UNIT_CP_RULE_BY_VPCF,
    UNIT_DIRECTIONAL_VPCFS,
    UNIT_LOOPING_TIMED_VPCFS,
} from "./data/unit_vfx_rules";
export {
    type ActiveCreatureDuelPair,
    type HubStatusServerBridge,
    decayStatusStacks,
    getHubStatusServerBridge,
    mod_ot_u_creature_duel,
    mod_ot_u_dream_coil_creature,
    mod_ot_u_enchant_slow,
    mod_ot_u_essence_shift_buff,
    mod_ot_u_essence_shift_debuff,
    mod_ot_u_glaives_int_buff,
    mod_ot_u_hit_damage_funnel,
    mod_ot_u_pounce_leash,
    mod_ot_u_spell_safety_funnel,
    mod_ot_u_static_link_debuff,
    mod_ot_u_status_fury,
    mod_ot_u_status_injury,
    mod_ot_u_status_shield,
    modifier_ot_slark_leader_passive,
    setHubStatusServerBridge,
} from "./abilities/unit_mod_hub_statuses";

const mathFloor = math.floor;
const HERO = BALANCE.combat.heroCombat;
const mathMin = math.min;
const mathMax = math.max;
const mathSqrt = math.sqrt;
const mathAbs = math.abs;

/**
 * Two-funnel combat event hub (`mod_ot_u_spell_safety_funnel` always-on + ref-counted `mod_ot_u_hit_damage_funnel`),
 * mutual-counter status engines, ground-zone registry, VFX control-point router, summon cap,
 * and creature stock-spell wrappers (`units/combat_event_hub.ts`).
 */

const enum K {
    MAX_FX_PER_WINDOW = 50,
    MAX_ACTIVE_ZONES = 96,
    MAX_TRANSIENT_FX_SLOTS = 128,
    DEFAULT_ARENA_HALF_EXTENT = 5184,
    DEFAULT_ARENA_HALF_EXTENT_Y = 3392,
    LIVE_UNIT_SAMPLE_RADIUS = 6600,
    PARKED_ANCHOR_X = 0,
    PARKED_ANCHOR_Y = -4864,
    PARKED_ANCHOR_Z = 128,
}

export type UnitCombatEventName = "ON_ATTACK_LANDED" | "ON_TAKEDAMAGE" | "ON_DEATH" | "ON_ABILITY_FULLY_CAST";

export interface UnitCastAtkRuntimeSpec {
    readonly act: string;
    readonly ambient_fx: string;
    readonly muzzle_att: string;
}

export interface UnitTurretRuntimeSpec {
    readonly is_tower?: boolean;
    readonly custom_idle?: boolean;
    readonly custom_atk?: boolean;
    readonly has_aim?: boolean;
    readonly const_layer?: boolean;
    readonly act_mod?: string;
    readonly idle_seq?: string;
    readonly atk_seq?: string;
    readonly muzzle_att?: string;
    readonly ambient_fx?: string;
    readonly antic_fx?: string;
    readonly atk_sound?: string;
}

export interface UnitServerRosterSpecsModule {
    readonly UNIT_NPC_WARGAME_SPECS: Readonly<Record<string, UnitNpcWargameSpec>>;
    readonly UNIT_CAST_ATK_SPECS?: Readonly<Record<string, UnitCastAtkRuntimeSpec>>;
    readonly UNIT_TURRET_SPECS?: Readonly<Record<string, UnitTurretRuntimeSpec>>;
}

let cachedServerRosterMod: UnitServerRosterSpecsModule | undefined;

export function getServerUnitRosterSpecsModule(): UnitServerRosterSpecsModule | undefined {
    if (!IsServer()) {
        return undefined;
    }
    if (cachedServerRosterMod === undefined) {
        const mod = require("units/data/roster_specs") as Partial<UnitServerRosterSpecsModule> | undefined;
        if (mod === undefined || mod.UNIT_NPC_WARGAME_SPECS === undefined) {
            error("[UNIT_EVENT_HUB] Missing UNIT_NPC_WARGAME_SPECS in units/data/roster_specs");
        }
        cachedServerRosterMod = mod as UnitServerRosterSpecsModule;
    }
    return cachedServerRosterMod;
}

export function getServerUnitWargameSpecs(): Readonly<Record<string, UnitNpcWargameSpec>> | undefined {
    return getServerUnitRosterSpecsModule()?.UNIT_NPC_WARGAME_SPECS;
}

export function resetServerUnitWargameSpecsCache(): void {
    cachedServerRosterMod = undefined;
}

export interface UnitRebindableIntrinsicModifier {
    rebindHubSubscriptions?: () => void;
    resetRoundCombatState?: () => void;
    hasReadyLethalSave?: () => boolean;
}

interface UnitEventSub {
    removed?: boolean;
    mod: CDOTA_Buff;
    fn: (this: any, params: any) => void;
    allowPrep?: boolean;
    allowLowDamage?: boolean;
    countedHitDmg?: boolean;
    countedLowDmg?: boolean;
}

interface CastEchoSub {
    removed?: boolean;
    unit: CDOTA_BaseNPC;
    mod: CDOTA_Buff;
    fn: (this: any, caster: CDOTA_BaseNPC, ability: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined) => void;
    matchEnemyTeam?: boolean;
}

interface AnyDeathSub {
    removed?: boolean;
    unit: CDOTA_BaseNPC;
    mod: CDOTA_Buff;
    fn: (this: any, deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined) => void;
}

interface GlobalSubBase {
    removed?: boolean;
    unit: CDOTA_BaseNPC;
    mod: CDOTA_Buff;
}

interface LethalInterceptorSub {
    removed?: boolean;
    mod: CDOTA_Buff;
    fn: (damage: number) => boolean;
    countedLethal?: boolean;
}

const enum GroundZoneKind {
    MARK_ONLY = 0,
    DELAYED_AOE = 1,
    DOT_POOL = 2,
}

export interface DelayedAoEZoneOpts {
    family: string;
    caster: CDOTA_BaseNPC;
    ability: CDOTABaseAbility;
    pos: Vector;
    radius: number;
    delay: number;
    damage: number;
    dmgType: DamageTypes;
    stunDur?: number;
    silenceDur?: number;
    manaBurn?: number;
    slowDur?: number;
    slowPct?: number;
    impactVfx?: string;
    impactForceTimed?: boolean;
    impactFxDur?: number;
    impactCp15?: readonly [number, number, number];
    followPoolDps?: number;
    followPoolDur?: number;
}

export interface GroundDotPoolOpts {
    poolFx: string;
    poolCpRule?: string;
    poolTint?: readonly [number, number, number];
    family: string;
    caster: CDOTA_BaseNPC;
    ability: CDOTABaseAbility;
    pos: Vector;
    radius: number;
    duration: number;
    dps: number;
    dmgType?: DamageTypes;
    firstTickDelay?: number;
    tickInterval?: number;
}

interface GroundZoneSlot {
    groundFx?: ParticleID;
    active: boolean;
    gen: number;
    kind: GroundZoneKind;
    family: string;
    team: DotaTeam;
    x: number;
    y: number;
    z: number;
    radius: number;
    expiresAt: number;
    caster?: CDOTA_BaseNPC;
    ability?: CDOTABaseAbility;
    detonateAt: number;
    detonateDmg: number;
    dmgType: DamageTypes;
    stunDur: number;
    silenceDur: number;
    manaBurn: number;
    slowDur: number;
    slowPct: number;
    impactVfx: string;
    impactForceTimed: boolean;
    impactFxDur: number;
    impactCp15?: readonly [number, number, number];
    dps: number;
    tickInterval: number;
    nextTickAt: number;
    ticksLeft: number;
    followPoolDur: number;
}

interface TransientFxSlot {
    active: boolean;
    pfx: ParticleID;
    expiresAt: number;
}

type KeyedUnitEventSubs = Record<number, Partial<Record<UnitCombatEventName, UnitEventSub[]>> | undefined>;

interface RecentSpellHitRecord {
    at: number;
    caster: CDOTA_BaseNPC;
    ab: CDOTABaseAbility;
}

interface MaledictTrackerEntry {
    caster: CDOTA_BaseNPC;
    victim: CDOTA_BaseNPC;
    ab: CDOTABaseAbility;
    dotDps: number;
    burstDamage: number;
    nextDotAt: number;
    nextBurstAt: number;
    burstsLeft: number;
    expiresAt: number;
}

interface SoulChainLinkEntry {
    caster: CDOTA_BaseNPC;
    ab: CDOTABaseAbility;
    unitA: CDOTA_BaseNPC;
    unitB: CDOTA_BaseNPC;
    latchRad: number;
    expiresAt: number;
    pfx?: ParticleID;
}

interface StaticLinkEntry {
    caster: CDOTA_BaseNPC;
    target: CDOTA_BaseNPC;
    ab: CDOTABaseAbility;
    casterIdx: number;
    targetIdx: number;
    nativeLink: boolean;
    drainLength: number;
    drainRate: number;
    breakRangeSq: number;
    linkExpireAt: number;
    elapsed: number;
    nextTickAt: number;
    pfx?: ParticleID;
    cancelled: boolean;
}

interface HeartstopperBridgeEntry {
    hero: CDOTA_BaseNPC;
    heroIdx: number;
    ab: CDOTABaseAbility;
}

interface VisageAssumptionEntry {
    hero: CDOTA_BaseNPC;
    heroIdx: number;
    ab: CDOTABaseAbility;
    radSq: number;
    thresh: number;
    maxChg: number;
    dur: number;
}

interface UnitHubPersistentState {
    srcSubs: KeyedUnitEventSubs;
    tgtSubs: KeyedUnitEventSubs;
    castSubs: CastEchoSub[];
    anyDeathSubs: AnyDeathSub[];
    lethalSubs: Record<number, LethalInterceptorSub[] | undefined>;
    hitDamageListenerCount: number;
    lowDamageListenerCount: number;
    lethalListenerCount: number;
    hitFunnelCombatActive: boolean;
    summonsByTeam: Record<number, CDOTA_BaseNPC[] | undefined>;
    arenaOriginX: number;
    arenaOriginY: number;
    arenaOriginZ: number;
    arenaHalfExtent: number;
    arenaHalfExtentY: number;
    liveUnitsSampleAt: number;
    cachedLiveUnits: number;
    burstFloorUnits: number;
    burstFloorUntil: number;
    fxWinTick: number;
    fxWinCount: number;
    dummyEnt: CDOTA_BaseNPC | undefined;
    abilityCastObserver: ((caster: CDOTA_BaseNPC, ability: CDOTABaseAbility) => void) | undefined;
    iausCore?: typeof IausCoreType;
    omgArbiter?: {
        onPersistentUnitDefeated?: (
            defeatedUnit: CDOTA_BaseNPC | undefined,
            attacker?: CDOTA_BaseNPC,
            inflictor?: CDOTABaseAbility,
        ) => void;
        onHubAbilityPhaseStart?: (
            caster: CDOTA_BaseNPC | undefined,
            castAb: CDOTABaseAbility | undefined,
        ) => void;
    };
    lastPersistentDefeatAt: Record<number, number | undefined>;
    lastHeroKillCreditedAt: Record<number, number | undefined>;
    assassinateHitByVictim: Record<number, RecentSpellHitRecord | undefined>;
    slarkVfxLastAtByAttacker: Record<number, number | undefined>;
    marsSpearNativeHitByVictim: Record<number, number | undefined>;
    hasTrackedSniperOrMars: boolean;
    jinguStateByAttacker: Record<number, {
        attacker: CDOTA_BaseNPC; ability: CDOTABaseAbility; target: CDOTA_BaseNPC; hits: number; expiresAt: number;
    } | undefined>;
    essenceShiftByAttacker: Record<number, CDOTABaseAbility | undefined>;
    ancientSealMrByVictim: Record<number, { expiresAt: number; resistDebuff: number } | undefined>;
    maledictEntries: MaledictTrackerEntry[];
    soulChainLinks: SoulChainLinkEntry[];
    staticLinkEntries: StaticLinkEntry[];
    visageEntries: VisageAssumptionEntry[];
    heartstopperEntries: HeartstopperBridgeEntry[];
    visageDmgAccum: Record<number, number | undefined>;
    activeNetherWards: CDOTA_BaseNPC[];
    netherWardOwnerByEnt: Record<number, number | undefined>;
    lastAuraBridgeTickAt: number;
    wrapperThinkSeq: number;
    inSoulChainMirror: boolean;
    zones: GroundZoneSlot[];
    activeZoneCount: number;
    activeExecZoneCount: number;
    spellSafetyRunning: boolean;
    spellSafetyThinkFast: boolean;
    fxSlots: TransientFxSlot[];
    activeFxCount: number;
    fxSlotByPfx: Record<number, number | undefined>;
    soundLastAt: Record<string, number | undefined>;
    soundTickTime: number;
    soundTickCount: number;
}

const globalRef = globalThis as unknown as {
    GameRules?: CDOTAGameRules;
    __otEventHubState?: UnitHubPersistentState;
    __otCombatActive?: boolean;
    __otInPostObjectiveRout?: boolean;
    __otHomeOriginX?: number;
    __otHomeOriginY?: number;
    __otPendingLethalAttacker?: CDOTA_BaseNPC;
    __otMarkNativeDuelCasterWindow?: (entIdx: number, untilTime: number) => void;
    __otEmitCombatSound?: (
        soundName: string,
        emitter: CDOTA_BaseNPC | undefined,
        minIntervalSec?: number,
        maxPerTick?: number,
    ) => boolean;
    __otTrySoloSolarGuardian?: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, pos: Vector) => boolean;
    __otLastSyntheticCastCtx?: { abIdx: number; x: number; y: number; dx: number; dy: number; at: number };
    __otDresserSoA?: {
        customEntryUid?: Record<number, string | undefined>;
        wargameKey?: Record<number, string | undefined>;
    };
};

const GZ = {
    // Keep one warning per slot. The slot removes it on detonation, cancellation
    // or reuse, independently of the cosmetic budget for the eventual impact.
    warn(opts: DelayedAoEZoneOpts, delay: number, hostile: boolean): ParticleID {
        const { pos, radius } = opts;
        if (string.sub(opts.family, 1, 7) === "mortar:") {
            return Telegraph.createMeteorWarning(pos, radius, delay, hostile ? Vector(255, 96, 45) : Vector(129, 244, 224));
        }
        if ((opts.silenceDur ?? 0) > 0) return Telegraph.createSilenceRite(pos, radius, hostile);
        if (!hostile) return Telegraph.createCrystalWarning(pos, radius, delay, Vector(129, 244, 224));
        if ((opts.manaBurn ?? 0) > 0) return Telegraph.createChargedPerimeter(pos, radius, delay);
        if ((opts.followPoolDur ?? 0) > 0) return Telegraph.createCrystalWarning(pos, radius, delay, Vector(238, 76, 182));
        return Telegraph.createMeteorWarning(pos, radius, delay, Vector(255, 138, 54));
    },

    makeEmptySlot(defaultTeam: DotaTeam): GroundZoneSlot {
        return {
            active: false,
            gen: 0,
            kind: GroundZoneKind.MARK_ONLY,
            family: "",
            team: defaultTeam,
            x: 0,
            y: 0,
            z: 128,
            radius: 0,
            expiresAt: 0,
            caster: undefined,
            ability: undefined,
            detonateAt: 0,
            detonateDmg: 0,
            dmgType: 2 as DamageTypes,
            stunDur: 0,
            silenceDur: 0,
            manaBurn: 0,
            slowDur: 0,
            slowPct: 0,
            impactVfx: "",
            impactForceTimed: false,
            impactFxDur: 0.85,
            impactCp15: undefined,
            dps: 0,
            tickInterval: 1.0,
            nextTickAt: 0,
            ticksLeft: 0,
            followPoolDur: 0,
        };
    },

    clearCue(z: GroundZoneSlot): void {
        if (z.groundFx === undefined) return;
        ParticleManager.DestroyParticle(z.groundFx, true);
        ParticleManager.ReleaseParticleIndex(z.groundFx);
        z.groundFx = undefined;
    },

    // Damaging ground belongs to the zone, outside the decorative burst budget.
    // Its position and radius come from the same slot as the damage query.
    showPool(z: GroundZoneSlot, path: string, tint?: readonly [number, number, number], rule?: string): void {
        const p = ParticleManager.CreateParticle(path, ParticleAttachment.WORLDORIGIN, undefined);
        ParticleManager.SetParticleControl(p, 0, Vector(z.x, z.y, z.z));
        H.setRadiusControlPoint(p, path, z.radius, undefined, rule);
        H.applyTint(p, path, tint);
        z.groundFx = p;
    },

    resetSlot(z: GroundZoneSlot): void {
        GZ.clearCue(z);
        z.active = false;
        const nextGen = (z.gen + 1) & 0x3fffffff;
        z.gen = nextGen !== 0 ? nextGen : 1;
        z.kind = GroundZoneKind.MARK_ONLY;
        z.family = "";
        z.expiresAt = 0;
        z.caster = undefined;
        z.ability = undefined;
        z.detonateAt = 0;
        z.detonateDmg = 0;
        z.stunDur = 0;
        z.silenceDur = 0;
        z.manaBurn = 0;
        z.slowDur = 0;
        z.slowPct = 0;
        z.impactVfx = "";
        z.impactForceTimed = false;
        z.impactFxDur = 0.85;
        z.impactCp15 = undefined;
        z.dps = 0;
        z.tickInterval = 1.0;
        z.nextTickAt = 0;
        z.ticksLeft = 0;
        z.followPoolDur = 0;
    },

    syncThinkInterval(forceFresh = false): void {
        if (!IsServer()) {
            return;
        }
        const inCombat = globalRef.__otCombatActive === true || state.hitFunnelCombatActive;
        const wantFast = state.activeExecZoneCount > 0;
        const wantRun =
            wantFast ||
            state.activeFxCount > 0 ||
            state.activeZoneCount > 0 ||
            state.maledictEntries.length > 0 ||
            state.soulChainLinks.length > 0 ||
            state.staticLinkEntries.length > 0 ||
            (state.heartstopperEntries.length > 0 && inCombat);
        if (!wantRun) {
            if (!forceFresh && !state.spellSafetyRunning) {
                return;
            }
            const d = state.dummyEnt;
            if (d !== undefined && !d.IsNull() && d.IsAlive()) {
                const fMod = d.FindModifierByName("mod_ot_u_spell_safety_funnel");
                if (fMod !== undefined && !fMod.IsNull()) {
                    fMod.StartIntervalThink(-1);
                }
            }
            state.spellSafetyRunning = false;
            state.spellSafetyThinkFast = false;
            return;
        }
        if (!forceFresh && state.spellSafetyRunning && wantFast === state.spellSafetyThinkFast) {
            return;
        }
        const d = state.dummyEnt;
        if (d === undefined || d.IsNull() || !d.IsAlive()) {
            return;
        }
        const fMod = d.FindModifierByName("mod_ot_u_spell_safety_funnel");
        if (fMod !== undefined && !fMod.IsNull()) {
            state.spellSafetyRunning = true;
            state.spellSafetyThinkFast = wantFast;
            fMod.StartIntervalThink(wantFast ? 0.10 : 0.25);
        }
    },

    findEnemies(caster: CDOTA_BaseNPC, x: number, y: number, z: number, radius: number): CDOTA_BaseNPC[] {
        const team = caster.GetTeamNumber();
        if ((team === DotaTeam.GOODGUYS || team === DotaTeam.BADGUYS) && globalRef.__otCombatActive === true) {
            const iaus = UnitEventHub.getIausCore();
            if (iaus !== undefined && typeof iaus.queryEnemiesInRadiusFromSpatialCache === "function") {
                const out: CDOTA_BaseNPC[] = [];
                if (iaus.queryEnemiesInRadiusFromSpatialCache(team, x, y, radius, out, false)) {
                    let w = 0;
                    const len = out.length;
                    for (let i = 0; i < len; i++) {
                        const u = out[i];
                        if (
                            u === undefined ||
                            u.IsNull() ||
                            u.IsBuilding() ||
                            u.IsMagicImmune() ||
                            hasEntFlag(
                                u,
                                UnitFlag.DEFEATED |
                                    UnitFlag.BANISHED |
                                    UnitFlag.COSMETIC_PROP |
                                    UnitFlag.OMG_PROXY,
                            ) ||
                            H.hasAlliedStandbyModifier(u)
                        ) {
                            continue;
                        }
                        out[w] = u;
                        w += 1;
                    }
                    out.length = w;
                    return out;
                }
            }
        }
        return findUnits(
            caster,
            Vector(x, y, z),
            radius,
            UnitTargetTeam.ENEMY,
            UnitTargetType.HERO + UnitTargetType.BASIC,
        );
    },

    deactivate(z: GroundZoneSlot): void {
        const wasExec = z.kind !== GroundZoneKind.MARK_ONLY;
        GZ.resetSlot(z);
        state.activeZoneCount = mathMax(0, state.activeZoneCount - 1);
        if (wasExec) {
            state.activeExecZoneCount = mathMax(0, state.activeExecZoneCount - 1);
        }
    },

    stepSlot(z: GroundZoneSlot, now: number): void {
        if (z.kind === GroundZoneKind.MARK_ONLY) {
            if (z.expiresAt <= now) {
                GZ.deactivate(z);
            }
            return;
        }

        const caster = z.caster;
        const ab = z.ability;
        if (
            caster === undefined ||
            caster.IsNull() ||
            ab === undefined ||
            ab.IsNull() ||
            !UnitEventHub.isUnitInActiveCombat(caster)
        ) {
            GZ.deactivate(z);
            return;
        }

        if (z.kind === GroundZoneKind.DELAYED_AOE) {
            if (now < z.detonateAt) {
                return;
            }
            // Snapshot detonation params & transition/deactivate slot BEFORE dealing damage so any
            // re-entrant death-rattle zone allocation or round-end cleanup cannot be clobbered.
            const zx = z.x;
            const zy = z.y;
            const zz = z.z;
            const rad = z.radius;
            const vfx = z.impactVfx;
            const cp15 = z.impactCp15;
            const fxDur = z.impactFxDur;
            const forceTimed = z.impactForceTimed;
            const manaBurn = z.manaBurn;
            const detDmg = z.detonateDmg;
            const dType = z.dmgType;
            const stunDur = z.stunDur;
            const silDur = z.silenceDur;
            const slowDur = z.slowDur;
            const slowPct = z.slowPct;
            const leavesPool = z.dps > 0 && z.followPoolDur > 0;
            if (leavesPool) {
                GZ.clearCue(z);
                z.kind = GroundZoneKind.DOT_POOL;
                z.dmgType = DamageTypes.MAGICAL;
                z.tickInterval = 1.0;
                z.ticksLeft = mathMax(1, mathFloor(z.followPoolDur));
                z.nextTickAt = now + 1.0;
                z.expiresAt = now + z.followPoolDur + 0.5;
                z.impactVfx = "";
                z.impactCp15 = undefined;
                if (vfx !== "") GZ.showPool(z, vfx, cp15);
            } else {
                GZ.deactivate(z);
            }
            if (vfx !== "" && !leavesPool) {
                UnitEventHub.playAutoFX(
                    vfx,
                    cp15 !== undefined ? { cp15 } : undefined,
                    ParticleAttachment.WORLDORIGIN,
                    undefined,
                    Vector(zx, zy, zz),
                    rad,
                    fxDur,
                    forceTimed,
                );
            }
            const enemies = GZ.findEnemies(caster, zx, zy, zz, rad);
            if (manaBurn > 0) {
                const weightedN = UnitEventHub.sumAoESaturationWeight(enemies);
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    if (e !== undefined && !e.IsNull() && e.IsAlive()) {
                        let bonusMb = 0;
                        if (e.GetMaxMana() > 0) {
                            bonusMb = mathMin(e.GetMana(), manaBurn);
                            e.Script_ReduceMana(bonusMb, ab);
                        }
                        const mult = UnitEventHub.computeTierAoEMultiplier(e, weightedN);
                        UnitEventHub.dealSafeDamage(caster, e, ab, (detDmg + bonusMb) * mult, dType);
                        if (caster.IsNull() || ab.IsNull() || !UnitEventHub.isUnitInActiveCombat(caster)) {
                            return;
                        }
                    }
                }
            } else if (detDmg > 0) {
                UnitEventHub.dealTierWeightedAoEDamage(caster, enemies, ab, detDmg, dType);
            }
            if (
                !caster.IsNull() &&
                !ab.IsNull() &&
                UnitEventHub.isUnitInActiveCombat(caster) &&
                (stunDur > 0 || silDur > 0 || (slowDur > 0 && slowPct > 0))
            ) {
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    if (e !== undefined && !e.IsNull() && e.IsAlive()) {
                        if (stunDur > 0) {
                            e.AddNewModifier(caster, ab, "modifier_stunned", { duration: stunDur });
                        }
                        if (silDur > 0) {
                            e.AddNewModifier(caster, ab, "modifier_silence", { duration: silDur });
                        }
                        if (slowDur > 0 && slowPct > 0) {
                            const sm = e.AddNewModifier(caster, ab, "mod_ot_u_generic_slow", { duration: slowDur });
                            if (sm !== undefined && !sm.IsNull()) {
                                (sm as UnitAmountModifier).setAmount(slowPct);
                            }
                        }
                    }
                }
            }
            return;
        }

        if (z.ticksLeft <= 0 || z.expiresAt <= now) {
            GZ.deactivate(z);
            return;
        }
        if (now >= z.nextTickAt) {
            const gen = z.gen;
            const dps = z.dps;
            const dType = z.dmgType;
            const willFinish = z.ticksLeft <= 1;
            const enemies = GZ.findEnemies(caster, z.x, z.y, z.z, z.radius);
            if (willFinish) {
                GZ.deactivate(z);
            } else {
                z.ticksLeft -= 1;
                z.nextTickAt = now + z.tickInterval;
            }
            for (let i = 0; i < enemies.length; i++) {
                UnitEventHub.dealSafeDamage(caster, enemies[i], ab, dps, dType);
                if (willFinish ? !UnitEventHub.isUnitInActiveCombat(caster) : !z.active || z.gen !== gen) {
                    return;
                }
            }
        }
    },

    allocSlot(now: number): GroundZoneSlot {
        const zones = state.zones;
        let freeIdx = -1;
        let oldestMarkIdx = -1;
        let oldestMarkExp = 1e18;
        let oldestAnyIdx = 0;
        let oldestAnyExp = zones[0].expiresAt;

        for (let i = 0; i < K.MAX_ACTIVE_ZONES; i++) {
            const z = zones[i];
            if (!z.active) {
                freeIdx = i;
                break;
            }
            if (z.kind === GroundZoneKind.MARK_ONLY && z.expiresAt <= now) {
                GZ.deactivate(z);
                freeIdx = i;
                break;
            }
            if (z.kind === GroundZoneKind.MARK_ONLY && z.expiresAt < oldestMarkExp) {
                oldestMarkExp = z.expiresAt;
                oldestMarkIdx = i;
            }
            if (z.expiresAt < oldestAnyExp) {
                oldestAnyExp = z.expiresAt;
                oldestAnyIdx = i;
            }
        }
        if (freeIdx >= 0) {
            return zones[freeIdx];
        }
        const evictIdx = oldestMarkIdx >= 0 ? oldestMarkIdx : oldestAnyIdx;
        const slot = zones[evictIdx];
        GZ.deactivate(slot);
        return slot;
    },
};

function getOrCreateState(): UnitHubPersistentState {
    if (globalRef.__otEventHubState === undefined) {
        const defaultTeam = 4 as unknown as DotaTeam;
        const zones: GroundZoneSlot[] = [];
        for (let i = 0; i < K.MAX_ACTIVE_ZONES; i++) {
            zones.push(GZ.makeEmptySlot(defaultTeam));
        }
        const fxSlots: TransientFxSlot[] = [];
        for (let i = 0; i < K.MAX_TRANSIENT_FX_SLOTS; i++) {
            fxSlots.push({
                active: false,
                pfx: -1 as ParticleID,
                expiresAt: 0,
            });
        }
        globalRef.__otEventHubState = {
            srcSubs: {},
            tgtSubs: {},
            castSubs: [],
            anyDeathSubs: [],
            lethalSubs: {},
            hitDamageListenerCount: 0,
            lowDamageListenerCount: 0,
            lethalListenerCount: 0,
            hitFunnelCombatActive: false,
            summonsByTeam: {},
            arenaOriginX: 0,
            arenaOriginY: 0,
            arenaOriginZ: 128,
            arenaHalfExtent: K.DEFAULT_ARENA_HALF_EXTENT,
            arenaHalfExtentY: K.DEFAULT_ARENA_HALF_EXTENT_Y,
            liveUnitsSampleAt: -10,
            cachedLiveUnits: 0,
            burstFloorUnits: 0,
            burstFloorUntil: -10,
            fxWinTick: 0,
            fxWinCount: 0,
            dummyEnt: undefined,
            abilityCastObserver: undefined,
            lastPersistentDefeatAt: {},
            lastHeroKillCreditedAt: {},
            assassinateHitByVictim: {},
            slarkVfxLastAtByAttacker: {},
            marsSpearNativeHitByVictim: {},
            hasTrackedSniperOrMars: false,
            jinguStateByAttacker: {},
            essenceShiftByAttacker: {},
            ancientSealMrByVictim: {},
            maledictEntries: [],
            soulChainLinks: [],
            staticLinkEntries: [],
            visageEntries: [],
            heartstopperEntries: [],
            visageDmgAccum: {},
            activeNetherWards: [],
            netherWardOwnerByEnt: {},
            lastAuraBridgeTickAt: -10,
            wrapperThinkSeq: 0,
            inSoulChainMirror: false,
            zones,
            activeZoneCount: 0,
            activeExecZoneCount: 0,
            spellSafetyRunning: false,
            spellSafetyThinkFast: false,
            fxSlots,
            activeFxCount: 0,
            fxSlotByPfx: {},
            soundLastAt: {},
            soundTickTime: -1,
            soundTickCount: 0,
        };
    } else {
        const st = globalRef.__otEventHubState;
        st.hitDamageListenerCount ??= 0;
        st.lowDamageListenerCount ??= 0;
        st.lethalListenerCount ??= 0;
        st.hitFunnelCombatActive ??= false;
        st.burstFloorUnits ??= 0;
        st.burstFloorUntil ??= -10;
        st.lastPersistentDefeatAt ??= {};
        st.lastHeroKillCreditedAt ??= {};
        st.assassinateHitByVictim ??= {};
        st.slarkVfxLastAtByAttacker ??= {};
        st.marsSpearNativeHitByVictim ??= {};
        st.hasTrackedSniperOrMars ??= false;
        st.jinguStateByAttacker ??= {};
        st.essenceShiftByAttacker ??= {};
        st.ancientSealMrByVictim ??= {};
        st.maledictEntries ??= [];
        st.soulChainLinks ??= [];
        st.staticLinkEntries ??= [];
        st.visageEntries ??= [];
        st.heartstopperEntries ??= [];
        st.visageDmgAccum ??= {};
        st.activeNetherWards ??= [];
        st.netherWardOwnerByEnt ??= {};
        st.lastAuraBridgeTickAt ??= -10;
        st.wrapperThinkSeq ??= 0;
        st.inSoulChainMirror ??= false;
        st.activeExecZoneCount ??= 0;
        st.spellSafetyRunning ??= false;
        st.spellSafetyThinkFast ??= false;
        // A hot reload may inherit a sparse ring or duplicate deadlines for one particle.
        const live: TransientFxSlot[] = [];
        st.fxSlotByPfx = {};
        for (const slot of st.fxSlots) {
            if (!slot.active) continue;
            const prev = st.fxSlotByPfx[slot.pfx];
            if (prev !== undefined) {
                live[prev].expiresAt = mathMax(live[prev].expiresAt, slot.expiresAt);
            } else if (live.length < K.MAX_TRANSIENT_FX_SLOTS) {
                st.fxSlotByPfx[slot.pfx] = live.length;
                live.push(slot);
            } else if (typeof IsServer === "function" && IsServer()) {
                ParticleManager.DestroyParticle(slot.pfx, false);
                ParticleManager.ReleaseParticleIndex(slot.pfx);
            }
        }
        st.activeFxCount = live.length;
        while (live.length < K.MAX_TRANSIENT_FX_SLOTS) {
            live.push({ active: false, pfx: -1 as ParticleID, expiresAt: 0 });
        }
        st.fxSlots = live;
        let liveZones = 0;
        let liveExecZones = 0;
        for (let i = 0; i < K.MAX_ACTIVE_ZONES; i++) {
            const z = st.zones[i];
            if (z !== undefined) {
                z.gen ??= 0;
                z.kind ??= GroundZoneKind.MARK_ONLY;
                z.z ??= 128;
                if (z.active) {
                    liveZones += 1;
                    if (z.kind !== GroundZoneKind.MARK_ONLY) {
                        liveExecZones += 1;
                    }
                }
            }
        }
        st.activeZoneCount = liveZones;
        st.activeExecZoneCount = liveExecZones;
    }
    return globalRef.__otEventHubState;
}

const state = getOrCreateState();
const IS_SRV = typeof IsServer === "function" && IsServer();

// A hit can cause a nested kill and remove multiple earlier listeners. Keep the
// indices stable through the outermost dispatch. Lua tables hold these two fields
// alongside the dense sequence without a copy or a new allocation per event.
interface DispatchState { depth?: number; dirty?: boolean; }

/** Consolidated module helpers (`1` LuaJIT top-level local & upvalue across event/FX/sub plumbing). */
const H = {
    damageScratch: {
        victim: undefined as unknown as CDOTA_BaseNPC,
        attacker: undefined as unknown as CDOTA_BaseNPC,
        ability: undefined as CDOTABaseAbility | undefined,
        damage: 0,
        damage_type: (IS_SRV ? DamageTypes.MAGICAL : 0) as DamageTypes,
        damage_flags: (IS_SRV ? DamageFlag.NO_SPELL_AMPLIFICATION : 0) as DamageFlag,
    } as ApplyDamageOptions,
    soulChainMirrorBlocked: {
        grimstroke_soul_chain: true,
        legion_commander_duel: true,
        huskar_life_break: true,
        vengefulspirit_nether_swap: true,
        spirit_breaker_charge_of_darkness: true,
        ot_spirit_breaker_charge_of_darkness: true,
        kez_grappling_claw: true,
        ot_marci_grapple: true,
        tusk_snowball: true,
        storm_spirit_ball_lightning: true,
        ot_storm_spirit_ball_lightning: true,
        life_stealer_infest: true,
        ot_life_stealer_infest: true,
        doom_bringer_devour: true,
        clinkz_death_pact: true,
        night_stalker_hunter_in_the_night: true,
        night_stalker_midnight_feast: true,
        enigma_demonic_conversion: true,
        enchantress_enchant: true,
        life_stealer_control: true,
        phantom_assassin_phantom_strike: true,
        riki_blink_strike: true,
        morphling_replicate: true,
    } as Readonly<Record<string, true>>,
    releaseSubCounters(sub: UnitEventSub): void {
        if (sub.countedHitDmg) {
            sub.countedHitDmg = false;
            state.hitDamageListenerCount = mathMax(0, state.hitDamageListenerCount - 1);
        }
        if (sub.countedLowDmg) {
            sub.countedLowDmg = false;
            state.lowDamageListenerCount = mathMax(0, state.lowDamageListenerCount - 1);
        }
    },
    releaseLethalSubCounters(sub: LethalInterceptorSub): void {
        if (sub.countedLethal) {
            sub.countedLethal = false;
            state.lethalListenerCount = mathMax(0, state.lethalListenerCount - 1);
            state.hitDamageListenerCount = mathMax(0, state.hitDamageListenerCount - 1);
        }
    },
    shouldAttachHitDamageFunnel(): boolean {
        if (state.hitFunnelCombatActive) {
            return true;
        }
        if (state.hitDamageListenerCount <= 0) {
            return false;
        }
        return globalRef.__otCombatActive === true;
    },
    syncHitDamageFunnelAttachment(): void {
        if (!IsServer()) {
            return;
        }
        const wantAttach = H.shouldAttachHitDamageFunnel();
        const d = state.dummyEnt;
        if (d === undefined || d.IsNull() || !d.IsAlive()) {
            if (wantAttach) {
                UnitEventHub.ensureInstalled();
            }
            return;
        }
        if (wantAttach) {
            if (!d.HasModifier("mod_ot_u_hit_damage_funnel")) {
                d.AddNewModifier(d, undefined, "mod_ot_u_hit_damage_funnel", {});
            }
        } else if (d.HasModifier("mod_ot_u_hit_damage_funnel")) {
            d.RemoveModifierByName("mod_ot_u_hit_damage_funnel");
        }
    },
    hasAlliedStandbyModifierFast(u: CDOTA_BaseNPC, eIdx: number): boolean {
        if (eIdx < 0) {
            return false;
        }
        if (hasUnitFlag(eIdx, UnitFlag.BANISHED)) {
            return true;
        }
        if ((UnitStateSoA.peaceStandbyCount[eIdx] ?? 0) <= 0) {
            return false;
        }
        return u.GetTeamNumber() !== DotaTeam.BADGUYS;
    },
    hasAlliedStandbyModifier(u: CDOTA_BaseNPC): boolean {
        return H.hasAlliedStandbyModifierFast(u, uEntIdx(u));
    },
    // Keep live slots packed so expiry work scales with visible effects. Slot indices
    // are internal. Callers hold particle IDs, whose reverse lookup follows swaps.
    retireTransientFX(idx: number, immediate: boolean): void {
        const slots = state.fxSlots;
        const slot = slots[idx];
        const p = slot.pfx;
        state.fxSlotByPfx[p] = undefined;
        const last = state.activeFxCount - 1;
        state.activeFxCount = last;
        if (last !== idx) {
            slots[idx] = slots[last];
            slots[last] = slot;
            state.fxSlotByPfx[slots[idx].pfx] = idx;
        }
        slot.active = false;
        slot.expiresAt = 0;
        ParticleManager.DestroyParticle(p, immediate);
        ParticleManager.ReleaseParticleIndex(p);
    },
    scheduleTransientFXDestroy(p: ParticleID | undefined, ttlSeconds: number): void {
        if (p === undefined || !IS_SRV) return;
        const slots = state.fxSlots;
        const expiresAt = GameRules.GetGameTime() + mathMax(0.1, ttlSeconds);
        const prev = state.fxSlotByPfx[p];
        if (prev !== undefined) {
            slots[prev].expiresAt = expiresAt;
            return;
        }
        // Direct callers can bypass canSpawnFX. Preserve longer telegraphs at capacity.
        if (state.activeFxCount >= K.MAX_TRANSIENT_FX_SLOTS) {
            let earliest = 0;
            for (let i = 1; i < state.activeFxCount; i++) {
                if (slots[i].expiresAt < slots[earliest].expiresAt) earliest = i;
            }
            H.retireTransientFX(earliest, false);
        }
        const idx = state.activeFxCount;
        const slot = slots[idx];
        slot.active = true;
        slot.pfx = p;
        slot.expiresAt = expiresAt;
        state.fxSlotByPfx[p] = idx;
        state.activeFxCount = idx + 1;
        if (!state.spellSafetyRunning) {
            if (state.dummyEnt === undefined || state.dummyEnt.IsNull() || !state.dummyEnt.IsAlive()) {
                UnitEventHub.ensureInstalled();
            } else {
                GZ.syncThinkInterval();
            }
        }
    },
    sweepExpiredTransientFX(): void {
        const now = GameRules.GetGameTime();
        for (let i = state.activeFxCount - 1; i >= 0; i--) {
            if (state.fxSlots[i].expiresAt <= now) H.retireTransientFX(i, false);
        }
        if (state.activeZoneCount > 0) {
            const zones = state.zones;
            for (let i = 0; i < K.MAX_ACTIVE_ZONES; i++) {
                const z = zones[i];
                if (z.active) {
                    GZ.stepSlot(z, now);
                }
            }
        }
        HK.stepPeriodicBridges(now);
        GZ.syncThinkInterval();
    },
    setRadiusControlPoint(
        p: ParticleID,
        fxPath: string,
        radius?: number,
        width?: number,
        cpRuleOverride?: string,
        originPos?: Vector,
    ): void {
        if (fxPath === "particles/units/heroes/hero_abaddon/abaddon_aphotic_shield.vpcf") {
            const shR = mathMin(105, mathMax(75, radius !== undefined && radius > 0 && radius <= 130 ? radius : 88));
            ParticleManager.SetParticleControl(p, 1, Vector(shR, 0, shR));
            ParticleManager.SetParticleControl(p, 2, Vector(shR, 0, shR));
            ParticleManager.SetParticleControl(p, 4, Vector(shR, 0, shR));
            ParticleManager.SetParticleControl(p, 5, Vector(shR, 0, 0));
            return;
        }
        const rule = (
            cpRuleOverride !== undefined && cpRuleOverride !== ""
                ? cpRuleOverride
                : VfxRules.UNIT_CP_RULE_BY_VPCF[fxPath]
        ) as UnitCpRule | undefined;
        if (rule === "CP1_ZERO") {
            ParticleManager.SetParticleControl(p, 1, Vector(0, 0, 0));
            return;
        }
        if (radius === undefined || radius <= 0) {
            return;
        }
        const r = radius;
        const w = width ?? radius;
        if (rule === "CP1_R_R_R") {
            ParticleManager.SetParticleControl(p, 1, Vector(r, r, r));
        } else if (rule === "CP1_CP2_ECLIPSE") {
            // CP1.z is an orbit speed multiplier. CP2 is the three-axis beam extent.
            ParticleManager.SetParticleControl(p, 1, Vector(r, r, 1));
            ParticleManager.SetParticleControl(p, 2, Vector(r, r, r));
        } else if (rule === "CP1_ECHOSLAM_INTENSITY") {
            // The crack and dust remaps saturate at 30-60. A 320-unit area gets intensity 10.
            ParticleManager.SetParticleControl(p, 1, Vector(r / 32, 0, 0));
        } else if (rule === "CP1_R_1_R") {
            ParticleManager.SetParticleControl(p, 1, Vector(r, 1, r));
        } else if (rule === "CP1_R_W_W") {
            ParticleManager.SetParticleControl(p, 1, Vector(r, w, w));
        } else if (rule === "CP2_R_R_R") {
            ParticleManager.SetParticleControl(p, 2, Vector(r, r, r));
        } else if (rule === "CP2_R_1_1") {
            ParticleManager.SetParticleControl(p, 2, Vector(r, 1, 1));
        } else if (rule === "CP1_POS_CP2_R_1_1") {
            if (originPos !== undefined) {
                ParticleManager.SetParticleControl(p, 1, originPos);
            }
            ParticleManager.SetParticleControl(p, 2, Vector(r, 1, 1));
        } else if (rule === "CP5_R_1_1") {
            ParticleManager.SetParticleControl(p, 5, Vector(r, 1, 1));
        } else if (rule === "CP1_TO_5_RAVAGE") {
            ParticleManager.SetParticleControl(p, 1, Vector(r * 0.25, 1, 1));
            ParticleManager.SetParticleControl(p, 2, Vector(r * 0.45, 1, 1));
            ParticleManager.SetParticleControl(p, 3, Vector(r * 0.65, 1, 1));
            ParticleManager.SetParticleControl(p, 4, Vector(r * 0.85, 1, 1));
            ParticleManager.SetParticleControl(p, 5, Vector(r, 1, 1));
        } else {
            ParticleManager.SetParticleControl(p, 1, Vector(r, 1, 1));
        }
    },
    applyTint(p: ParticleID, fxPath: string, tint?: readonly [number, number, number]): void {
        if (tint !== undefined) {
            const cp = VfxRules.UNIT_TINT_CP_BY_VPCF[fxPath] ?? 15;
            ParticleManager.SetParticleControl(p, cp, Vector(tint[0], tint[1], tint[2]));
            ParticleManager.SetParticleControl(p, cp + 1, cp === 60 ? Vector(1, 0, 0) : Vector(1, 1, 1));
        }
    },
    createTintedFX(
        fxPath: string | undefined,
        attachType?: ParticleAttachment,
        ent?: CDOTA_BaseNPC,
        pos?: Vector,
        cp15?: readonly [number, number, number],
        radius?: number,
        width?: number,
        cpRuleOverride?: string,
    ): ParticleID | undefined {
        if (fxPath === undefined || fxPath === "" || !UnitEventHub.canSpawnFX()) {
            return undefined;
        }
        const p = ParticleManager.CreateParticle(fxPath, attachType ?? ParticleAttachment.WORLDORIGIN, ent);
        const originPos = pos !== undefined ? pos : ent !== undefined && !ent.IsNull() ? ent.GetAbsOrigin() : undefined;
        if (originPos !== undefined) {
            ParticleManager.SetParticleControl(p, 0, originPos);
        }
        H.setRadiusControlPoint(p, fxPath, radius, width, cpRuleOverride, originPos);
        H.applyTint(p, fxPath, cp15);
        return p;
    },
    svPos(ab: CDOTABaseAbility, key: string, fallback: number): number {
        const v = ab.GetSpecialValueFor(key);
        return v > 0 ? v : fallback;
    },
    svNz(ab: CDOTABaseAbility, key: string, fallback: number): number {
        const v = ab.GetSpecialValueFor(key);
        return v !== 0 ? v : fallback;
    },
    subscribeUnitEvent<M extends CDOTA_Buff>(
        tbl: KeyedUnitEventSubs,
        unit: CDOTA_BaseNPC | undefined,
        evName: UnitCombatEventName,
        mod: M,
        fn: (this: M, params: any) => void,
        allowPrep = false,
        allowLowDamage = false,
    ): void {
        if (!IsServer() || unit === undefined || unit.IsNull()) {
            return;
        }
        UnitEventHub.ensureInstalled();
        const idx = uEntIdx(unit);
        if (idx < 0) {
            return;
        }
        const isHitDmg = evName === "ON_ATTACK_LANDED" || evName === "ON_TAKEDAMAGE";
        const wantLowDmg = evName === "ON_TAKEDAMAGE" && allowLowDamage;
        const byEv = (tbl[idx] ??= {});
        const arr = (byEv[evName] ??= []);
        for (let i = 0; i < arr.length; i++) {
            const existing = arr[i];
            if (existing.mod === mod && !existing.removed) {
                existing.fn = fn;
                existing.allowPrep = allowPrep;
                existing.allowLowDamage = allowLowDamage;
                if (wantLowDmg && !existing.countedLowDmg) {
                    existing.countedLowDmg = true;
                    state.lowDamageListenerCount += 1;
                } else if (!wantLowDmg && existing.countedLowDmg) {
                    existing.countedLowDmg = false;
                    state.lowDamageListenerCount = mathMax(0, state.lowDamageListenerCount - 1);
                }
                if (isHitDmg) {
                    H.syncHitDamageFunnelAttachment();
                }
                return;
            }
        }
        const sub: UnitEventSub = {
            mod,
            fn,
            allowPrep,
            allowLowDamage,
            countedHitDmg: isHitDmg,
            countedLowDmg: wantLowDmg,
        };
        if (isHitDmg) {
            state.hitDamageListenerCount += 1;
        }
        if (wantLowDmg) {
            state.lowDamageListenerCount += 1;
        }
        arr.push(sub);
        if (isHitDmg) {
            H.syncHitDamageFunnelAttachment();
        }
    },
    subscribeGlobalUnitList<F>(
        arr: Array<{ removed?: boolean; unit: CDOTA_BaseNPC; mod: CDOTA_Buff; fn: F }>,
        unit: CDOTA_BaseNPC | undefined,
        mod: CDOTA_Buff,
        fn: F,
    ): void {
        if (!IsServer() || unit === undefined || unit.IsNull()) {
            return;
        }
        UnitEventHub.ensureInstalled();
        for (let i = 0; i < arr.length; i++) {
            const it = arr[i];
            if (!it.removed && it.unit === unit && it.mod === mod) {
                it.fn = fn;
                return;
            }
        }
        arr.push({ unit, mod, fn });
    },
    detachGlobalSub(arr: GlobalSubBase[], index: number): void {
        const sub = arr[index];
        if (sub === undefined || sub.removed) return;
        const running = arr as unknown as DispatchState;
        if ((running.depth ?? 0) > 0) {
            sub.removed = true;
            running.dirty = true;
        } else {
            table.remove(arr, index + 1);
        }
    },
    finishGlobalDispatch(arr: GlobalSubBase[], prevDepth: number): void {
        const running = arr as unknown as DispatchState;
        running.depth = prevDepth;
        if (prevDepth === 0 && running.dirty) {
            running.dirty = false;
            let keep = 0;
            for (let i = 0; i < arr.length; i++) {
                const sub = arr[i];
                if (!sub.removed) arr[keep++] = sub;
            }
            arr.length = keep;
        }
    },
    callKeyedSub(this: void, sub: UnitEventSub, params: any): void {
        sub.fn.call(sub.mod, params);
    },
    callDeathSub(this: void, sub: AnyDeathSub, u: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined): void {
        sub.fn.call(sub.mod, u, killer);
    },
    callCastSub(
        this: void,
        sub: CastEchoSub,
        effCaster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility,
        target: CDOTA_BaseNPC | undefined,
    ): void {
        sub.fn.call(sub.mod, effCaster, ab, target);
    },
    callLethalSub(this: void, sub: LethalInterceptorSub, damage: number): boolean {
        return sub.fn(damage) === true;
    },
    detachLethalSub(arr: LethalInterceptorSub[], index: number): void {
        const sub = arr[index];
        if (sub === undefined || sub.removed) return;
        H.releaseLethalSubCounters(sub);
        const running = arr as unknown as DispatchState;
        if ((running.depth ?? 0) > 0) {
            sub.removed = true;
            running.dirty = true;
        } else {
            table.remove(arr, index + 1);
        }
    },
    dispatchAnyDeathSubs(u: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined): void {
        const arr = state.anyDeathSubs;
        if (arr.length <= 0) return;
        const running = arr as unknown as DispatchState;
        const prevDepth = running.depth ?? 0;
        running.depth = prevDepth + 1;
        for (let i = arr.length - 1; i >= 0; i--) {
            const sub = arr[i];
            if (sub.removed) continue;
            if (
                sub.mod === undefined ||
                sub.mod.IsNull() ||
                sub.unit === undefined ||
                sub.unit.IsNull() ||
                (!sub.unit.IsAlive() && !sub.unit.IsReincarnating() && !hasEntFlag(sub.unit, UnitFlag.PERSISTENT))
            ) {
                H.detachGlobalSub(arr, i);
            } else if (sub.unit.IsAlive() && sub.unit !== u && UnitEventHub.isUnitInActiveCombat(sub.unit)) {
                const [ok, err] = pcall(H.callDeathSub, sub, u, killer);
                if (!ok) {
                    print(`[UnitEventHub] anyDeath sub error: ${tostring(err)}`);
                }
            }
        }
        H.finishGlobalDispatch(arr, prevDepth);
    },
    removeModFromUnitList(
        arr: GlobalSubBase[],
        unit: CDOTA_BaseNPC | undefined,
        mod: CDOTA_Buff,
    ): void {
        for (let i = arr.length - 1; i >= 0; i--) {
            const it = arr[i];
            if (!it.removed && it.mod === mod && (unit === undefined || unit.IsNull() || it.unit === unit)) {
                H.detachGlobalSub(arr, i);
            }
        }
    },
    removeUnitFromGlobalList(arr: GlobalSubBase[], unit: CDOTA_BaseNPC): void {
        for (let i = arr.length - 1; i >= 0; i--) {
            const sub = arr[i];
            if (!sub.removed && (sub.unit === undefined || sub.unit.IsNull() || sub.unit === unit)) {
                H.detachGlobalSub(arr, i);
            }
        }
    },
    pruneDeadUnitSubs(unit: CDOTA_BaseNPC | undefined, resetDrMask = true): void {
        if (!IsServer() || unit === undefined || unit.IsNull()) {
            return;
        }
        const idx = uEntIdx(unit);
        if (idx >= 0) {
            const pruneKeyed = (tbl: KeyedUnitEventSubs) => {
                const byEv = tbl[idx];
                if (byEv === undefined) {
                    return;
                }
                for (const evKey in byEv) {
                    const evName = evKey as UnitCombatEventName;
                    const arr = byEv[evName];
                    if (arr !== undefined) {
                        for (let i = arr.length - 1; i >= 0; i--) {
                            const it = arr[i];
                            if (it.mod === undefined || it.mod.IsNull()) {
                                H.detachKeyedSub(arr, i);
                            }
                        }
                        if (arr.length === 0) {
                            byEv[evName] = undefined;
                        }
                    }
                }
                if (next(byEv)[0] === undefined) {
                    tbl[idx] = undefined;
                }
            };
            pruneKeyed(state.srcSubs);
            pruneKeyed(state.tgtSubs);

            const lArr = state.lethalSubs[idx];
            if (lArr !== undefined) {
                for (let i = lArr.length - 1; i >= 0; i--) {
                    const it = lArr[i];
                    if (!it.removed && (it.mod === undefined || it.mod.IsNull())) {
                        H.detachLethalSub(lArr, i);
                    }
                }
                if (lArr.length === 0) {
                    state.lethalSubs[idx] = undefined;
                }
            }
            if (resetDrMask) {
                UnitStateSoA.drBuffMask[idx] = 0;
            }
        }
        const pruneGlobal = (arr: GlobalSubBase[]) => {
            for (let i = arr.length - 1; i >= 0; i--) {
                const sub = arr[i];
                if (
                    !sub.removed &&
                    (sub.unit === undefined ||
                        sub.unit.IsNull() ||
                        sub.mod === undefined ||
                        sub.mod.IsNull())
                ) {
                    H.detachGlobalSub(arr, i);
                }
            }
        };
        pruneGlobal(state.castSubs);
        pruneGlobal(state.anyDeathSubs);
        if (resetDrMask) {
            unit.RemoveModifierByName("mod_ot_u_essence_shift_buff");
            unit.RemoveModifierByName("mod_ot_u_glaives_int_buff");
            unit.RemoveModifierByName("modifier_ot_oh_scion_shield");
            clearAllTempAttrSources(unit);
        }
        H.syncHitDamageFunnelAttachment();
    },
    detachKeyedSub(arr: UnitEventSub[], index: number): void {
        const sub = arr[index];
        if (sub.removed) return;
        H.releaseSubCounters(sub);
        const running = arr as unknown as DispatchState;
        if ((running.depth ?? 0) > 0) {
            sub.removed = true;
            running.dirty = true;
        } else table.remove(arr, index + 1);
    },
    dispatchSubscribedArray(
        arr: UnitEventSub[], params: any, requireAllowPrep = false, lowDamage = false, skip?: CDOTA_Buff,
    ): void {
        const running = arr as unknown as DispatchState;
        const depth = running.depth ?? 0;
        running.depth = depth + 1;
        for (let i = arr.length - 1; i >= 0; i--) {
            const it = arr[i];
            if (it.removed) continue;
            if (it.mod === undefined || it.mod.IsNull()) {
                H.detachKeyedSub(arr, i);
            } else if (it.mod !== skip && (!requireAllowPrep || it.allowPrep === true) &&
                (!lowDamage || it.allowLowDamage === true)) {
                const [ok, err] = pcall(H.callKeyedSub, it, params);
                if (!ok) {
                    print(`[UnitEventHub] keyed sub error: ${tostring(err)}`);
                }
            }
        }
        running.depth = depth;
        if (depth === 0 && running.dirty) {
            running.dirty = false;
            let keep = 0;
            for (const sub of arr) if (!sub.removed) arr[keep++] = sub;
            arr.length = keep;
            H.syncHitDamageFunnelAttachment();
        }
    },
    dispatchList(tbl: KeyedUnitEventSubs, idx: number, evName: UnitCombatEventName, params: any): void {
        const arr = tbl[idx]?.[evName];
        if (arr !== undefined && arr.length > 0) {
            H.dispatchSubscribedArray(arr, params);
        }
    },
    applyMutualCounterStatus(
        caster: CDOTA_BaseNPC | undefined,
        unit: CDOTA_BaseNPC | undefined,
        stacksIn: number,
        ability: CDOTABaseAbility | undefined,
        applyModName: string,
        counterModName: string,
        duration: number,
        maxStacks: number,
    ): void {
        if (!IsServer() || unit === undefined || unit.IsNull() || !unit.IsAlive() || stacksIn <= 0) {
            return;
        }
        if (H.hasAlliedStandbyModifier(unit)) {
            return;
        }
        // Fury uses whole stacks. Shield and Injury oppose one another
        // in the same combat unit and must retain the smaller side's last fraction.
        const counted = applyModName === "mod_ot_u_status_fury";
        let incoming = counted ? mathFloor(stacksIn + 0.5) : stacksIn;
        const opp = counterModName !== "" ? unit.FindModifierByName(counterModName) : undefined;
        if (opp !== undefined && !opp.IsNull()) {
            const cur = counted ? opp.GetStackCount() : (opp as UnitAmountModifier).amount;
            if (cur > incoming) {
                if (counted) opp.SetStackCount(cur - incoming);
                else (opp as UnitAmountModifier).setAmount(cur - incoming);
                return;
            }
            incoming -= cur;
            opp.Destroy();
        }
        if (incoming > 0) {
            const m = unit.AddNewModifier(caster ?? unit, ability, applyModName, { duration });
            if (m !== undefined && !m.IsNull()) {
                if (counted) m.SetStackCount(mathMin(maxStacks, m.GetStackCount() + incoming));
                else {
                    const exact = m as UnitAmountModifier;
                    const next = mathMin(maxStacks, exact.amount + incoming);
                    exact.setAmount(next, applyModName === "mod_ot_u_status_shield" ? mathMax(exact.maximumAmount, next) : 0);
                }
            }
        }
    },
    srvRequire<T>(modName: string): T {
        return require(modName) as T;
    },
    getOmgArbiterBridge() {
        if (state.omgArbiter === undefined) {
            state.omgArbiter = H.srvRequire<UnitHubPersistentState["omgArbiter"]>("omg.omg_arbiter");
        }
        return state.omgArbiter;
    },
    sampleTotalLiveCombatUnits(): number {
        const now = GameRules.GetGameTime();
        const iaus = UnitEventHub.getIausCore();
        const warm = iaus !== undefined && typeof iaus.getWarmLiveCombatUnitCount === "function"
            ? iaus.getWarmLiveCombatUnitCount()
            : -1;
        if (warm >= 0) {
            const floorVal = now < state.burstFloorUntil ? state.burstFloorUnits : 0;
            const eff = mathMax(warm, floorVal);
            state.cachedLiveUnits = eff;
            state.liveUnitsSampleAt = now;
            return eff;
        }
        const burstFloor = now < state.burstFloorUntil ? state.burstFloorUnits : 0;
        if (globalRef.__otCombatActive !== true && !state.hitFunnelCombatActive) {
            return burstFloor;
        }
        if (now - state.liveUnitsSampleAt < 0.5) {
            return mathMax(state.cachedLiveUnits, burstFloor);
        }
        state.liveUnitsSampleAt = now;
        const all = FindUnitsInRadius(
            DotaTeam.GOODGUYS,
            Vector(state.arenaOriginX, state.arenaOriginY, state.arenaOriginZ),
            undefined,
            K.LIVE_UNIT_SAMPLE_RADIUS,
            UnitTargetTeam.BOTH,
            UnitTargetType.HERO + UnitTargetType.BASIC,
            UnitTargetFlags.NONE,
            FindOrder.ANY,
            false,
        );
        state.cachedLiveUnits = all.length;
        return mathMax(state.cachedLiveUnits, burstFloor);
    },
};

export function setHitDamageFunnelCombatActive(active: boolean): void {
    state.hitFunnelCombatActive = active;
    if (active) {
        HK.refreshHeroBridgeBearers();
    }
    H.syncHitDamageFunnelAttachment();
    GZ.syncThinkInterval();
}

function findUnits(
    caster: CDOTA_BaseNPC,
    center: Vector,
    radius: number,
    team: UnitTargetTeam,
    type: UnitTargetType = UnitTargetType.BASIC,
    order: FindOrder = FindOrder.ANY,
): CDOTA_BaseNPC[] {
    const raw = FindUnitsInRadius(
        caster.GetTeamNumber(),
        center,
        undefined,
        radius,
        team,
        type,
        UnitTargetFlags.NONE,
        order,
        false,
    );
    let w = 0;
    const len = raw.length;
    for (let i = 0; i < len; i++) {
        const u = raw[i];
        if (u === undefined || u.IsNull() || hasEntFlag(u, UnitFlag.DEFEATED) || H.hasAlliedStandbyModifier(u)) {
            continue;
        }
        raw[w] = u;
        w += 1;
    }
    raw.length = w;
    return raw;
}

const HK = {
    resetRoundBridgeState(): void {
        state.lastHeroKillCreditedAt = {};
        state.assassinateHitByVictim = {};
        state.slarkVfxLastAtByAttacker = {};
        state.marsSpearNativeHitByVictim = {};
        state.hasTrackedSniperOrMars = false;
        state.jinguStateByAttacker = {};
        state.essenceShiftByAttacker = {};
        UnitStateSoA.attackBridge = {};
        state.ancientSealMrByVictim = {};
        state.maledictEntries.length = 0;
        for (let i = 0; i < state.soulChainLinks.length; i++) {
            const pfx = state.soulChainLinks[i].pfx;
            if (pfx !== undefined) {
                UnitEventHub.destroyFX(pfx, false);
                state.soulChainLinks[i].pfx = undefined;
            }
        }
        state.soulChainLinks.length = 0;
        for (let i = 0; i < state.staticLinkEntries.length; i++) {
            CW.cleanupStaticLinkEntry(state.staticLinkEntries[i]);
        }
        state.staticLinkEntries.length = 0;
        state.visageEntries.length = 0;
        state.heartstopperEntries.length = 0;
        state.visageDmgAccum = {};
        for (let i = state.activeNetherWards.length - 1; i >= 0; i--) {
            const w = state.activeNetherWards[i];
            if (w !== undefined && !w.IsNull() && w.IsAlive() && w.GetTeamNumber() === DotaTeam.BADGUYS) {
                safeRemoveManagedNpc(w);
            }
        }
        state.activeNetherWards.length = 0;
        state.netherWardOwnerByEnt = {};
        state.lastAuraBridgeTickAt = -10;
        state.inSoulChainMirror = false;
    },

    isHeroCloneUnit(u: CDOTA_BaseNPC): boolean {
        if (typeof u.IsHero !== "function" || !u.IsHero()) {
            return false;
        }
        return (
            (typeof u.IsClone === "function" && u.IsClone()) ||
            (typeof u.IsTempestDouble === "function" && u.IsTempestDouble()) ||
            u.HasModifier("modifier_dazzle_nothl_projection_soul_clone")
        );
    },

    cleanupCreatureDuelRing(pair: ActiveCreatureDuelPair): void {
        if (pair.ringPfx !== undefined) {
            ParticleManager.DestroyParticle(pair.ringPfx, false);
            ParticleManager.ReleaseParticleIndex(pair.ringPfx);
            pair.ringPfx = undefined;
        }
    },

    playCullingBladeKillFx(caster: CDOTA_BaseNPC, target: CDOTA_BaseNPC): void {
        if (UnitEventHub.canSpawnFX()) {
            const pfx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_axe/axe_culling_blade_kill.vpcf",
                ParticleAttachment.CUSTOMORIGIN,
                caster,
            );
            ParticleManager.SetParticleControlEnt(
                pfx,
                3,
                caster,
                ParticleAttachment.ABSORIGIN_FOLLOW,
                "",
                caster.GetAbsOrigin(),
                true,
            );
            const tHasHitloc =
                typeof target.ScriptLookupAttachment === "function" &&
                target.ScriptLookupAttachment("attach_hitloc") > 0;
            ParticleManager.SetParticleControlEnt(
                pfx,
                4,
                target,
                tHasHitloc ? ParticleAttachment.POINT_FOLLOW : ParticleAttachment.ABSORIGIN_FOLLOW,
                tHasHitloc ? "attach_hitloc" : "",
                target.GetAbsOrigin(),
                true,
            );
            H.scheduleTransientFXDestroy(pfx, 1.8);
        }
        UnitEventHub.emitCombatSound("Hero_Axe.Culling_Blade_Success", caster);
    },

    isUnitDefeatedOrBanished(target: CDOTA_BaseNPC): boolean {
        if (!target.IsAlive()) {
            return true;
        }
        return hasEntFlag(target, UnitFlag.DEFEATED | UnitFlag.BANISHED);
    },

    stripNonReincarnationFloorSavesForCulling(target: CDOTA_BaseNPC): void {
        target.RemoveModifierByName("modifier_dazzle_shallow_grave");
        target.RemoveModifierByName("modifier_oracle_false_promise_timer");
        target.RemoveModifierByName("modifier_troll_warlord_battle_trance");
        target.RemoveModifierByName("modifier_ot_overhaul_troll_free_trance");
    },

    preInterceptCullingBladeOnPersistent(
        caster: CDOTA_BaseNPC | undefined,
        ab: CDOTABaseAbility,
        target: CDOTA_BaseNPC | undefined,
    ): void {
        if (
            caster === undefined ||
            caster.IsNull() ||
            target === undefined ||
            target.IsNull() ||
            !target.IsAlive() ||
            !UnitEventHub.isUnitInActiveCombat(caster)
        ) {
            return;
        }
        if (
            !hasEntFlag(target, UnitFlag.PERSISTENT | UnitFlag.IS_COMMANDER) ||
            !isHeroTargetEligible(target)
        ) {
            return;
        }
        const lv = mathMax(1, ab.GetLevel());
        const rawThresh = ab.GetSpecialValueFor("kill_threshold");
        const killThresh = rawThresh > 0 ? rawThresh : HERO.cullingBase + HERO.cullingPerRank * lv;
        if (target.GetHealth() > killThresh) {
            return;
        }
        HK.stripNonReincarnationFloorSavesForCulling(target);
        const hadLethalSaveBefore = UnitEventHub.hasLethalProtection(target);
        HK.playCullingBladeKillFx(caster, target);
        UnitEventHub.dealSafeDamage(caster, target, ab, killThresh + HERO.cullingSurplus, DamageTypes.PURE);
        if (target.IsAlive() && !hadLethalSaveBefore && !UnitEventHub.hasLethalProtection(target)) {
            UnitEventHub.executePersistentSafeLethalKill(target, caster, ab);
        }
        if (target.IsAlive() && !target.IsInvulnerable()) {
            target.AddNewModifier(caster, ab, "modifier_invulnerable", { duration: 0.04 });
        }
        if (HK.isUnitDefeatedOrBanished(target) || (hasEntFlag(target, UnitFlag.IS_COMMANDER) && target.GetHealth() <= 1)) {
            const cIdx = uEntIdx(caster);
            if (cIdx >= 0) {
                UnitStateSoA.cullingResetCdUntil[cIdx] = GameRules.GetGameTime() + 0.5;
            }
            ab.EndCooldown();
        }
    },

    preInterceptProtectedCreepInstaKill(
        caster: CDOTA_BaseNPC | undefined,
        ab: CDOTABaseAbility,
        target: CDOTA_BaseNPC | undefined,
    ): void {
        CW.handleProtectedCreepInstaKill(caster, ab, target);
    },

    revertEncounterMindControl(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility,
        target: CDOTA_BaseNPC | undefined,
    ): void {
        if (target === undefined || target.IsNull() || !target.IsAlive()) {
            return;
        }
        const hadConversion =
            target.HasModifier("modifier_enchantress_enchant") ||
            target.HasModifier("modifier_dominated") ||
            target.HasModifier("modifier_helm_of_the_dominator") ||
            target.HasModifier("modifier_helm_of_the_dominator_2") ||
            target.HasModifier("modifier_helm_of_the_overlord") ||
            target.HasModifier("modifier_life_stealer_control");

        target.RemoveModifierByName("modifier_enchantress_enchant");
        target.RemoveModifierByName("modifier_dominated");
        target.RemoveModifierByName("modifier_helm_of_the_dominator");
        target.RemoveModifierByName("modifier_helm_of_the_dominator_2");
        target.RemoveModifierByName("modifier_helm_of_the_overlord");
        target.RemoveModifierByName("modifier_life_stealer_control");

        const lv = mathMax(1, ab.GetLevel());
        if (hasEntFlag(target, UnitFlag.PERSISTENT | UnitFlag.IS_COMMANDER)) {
            if (target.GetTeamNumber() !== DotaTeam.GOODGUYS) {
                target.SetTeam(DotaTeam.GOODGUYS);
            }
            if (caster.GetTeamNumber() !== DotaTeam.GOODGUYS) {
                target.AddNewModifier(caster, ab, "mod_ot_u_enchant_slow", { duration: 4.0 });
                UnitEventHub.dealSafeDamage(caster, target, ab, HERO.enchantDamage + HERO.enchantPerRank * lv, DamageTypes.MAGICAL);
            }
            return;
        }

        if (!hadConversion && target.GetTeamNumber() === caster.GetTeamNumber()) {
            return;
        }

        const rightfulTeam = caster.GetTeamNumber() === DotaTeam.GOODGUYS ? DotaTeam.BADGUYS : DotaTeam.GOODGUYS;
        if (target.GetTeamNumber() !== rightfulTeam) {
            target.SetTeam(rightfulTeam);
            target.SetControllableByPlayer(0, false);
            target.Stop();
        }
        target.Purge(true, false, false, false, false);
        target.AddNewModifier(caster, ab, "mod_ot_u_enchant_slow", { duration: 4.0 });
        UnitEventHub.dealSafeDamage(caster, target, ab, HERO.enchantDamage + HERO.enchantPerRank * lv, DamageTypes.MAGICAL);
    },

    creditAbilityGold(beneficiary: CDOTA_BaseNPC | undefined, rawGold: number, _popupEnt?: CDOTA_BaseNPC): void {
        if (rawGold <= 0 || beneficiary === undefined || beneficiary.IsNull()) {
            return;
        }
        if (beneficiary.GetTeamNumber() !== DotaTeam.GOODGUYS) {
            return;
        }
        getRuntimeHost()?.grantGold(rawGold, "ability");
    },

    resolveAttributedKillerHero(killer: CDOTA_BaseNPC | undefined): CDOTA_BaseNPC | undefined {
        if (killer === undefined || killer.IsNull()) {
            return undefined;
        }
        const kIdx = uEntIdx(killer);
        if (kIdx >= 0 && hasUnitFlag(kIdx, UnitFlag.IS_COMMANDER)) {
            return killer;
        }
        const cmd = getRuntimeHost()?.getCommander();
        if (kIdx >= 0 && hasUnitFlag(kIdx, UnitFlag.OMG_PROXY) && cmd && !cmd.IsNull() &&
            killer.GetTeamNumber() === DotaTeam.GOODGUYS) return cmd;
        const owner = (killer.GetOwnerEntity() ?? killer.GetOwner()) as CDOTA_BaseNPC | undefined;
        if (owner !== undefined && !owner.IsNull() && owner !== killer) {
            const oIdx = uEntIdx(owner);
            if ((oIdx >= 0 && hasUnitFlag(oIdx, UnitFlag.IS_COMMANDER)) || owner.IsRealHero()) {
                return owner;
            }
        }
        if (
            killer.GetTeamNumber() === DotaTeam.GOODGUYS &&
            !killer.IsRealHero() &&
            cmd !== undefined &&
            !cmd.IsNull()
        ) {
            return cmd;
        }
        return killer;
    },

    resolveCastEchoCaster(caster: CDOTA_BaseNPC, cIdx: number): CDOTA_BaseNPC {
        if (cIdx >= 0 && hasUnitFlag(cIdx, UnitFlag.OMG_PROXY)) {
            const ownerIdx = UnitStateSoA.summonOwnerEntIdx[cIdx] ?? 0;
            if (ownerIdx > 0) {
                const ownerEnt = EntIndexToHScript(ownerIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
                if (ownerEnt !== undefined && !ownerEnt.IsNull() && ownerEnt !== caster) {
                    return ownerEnt;
                }
            }
            const owner = caster.GetOwnerEntity() as CDOTA_BaseNPC | undefined;
            if (owner !== undefined && !owner.IsNull() && owner !== caster) {
                return owner;
            }
            const cmd = getRuntimeHost()?.getCommander();
            if (cmd !== undefined && !cmd.IsNull()) {
                return cmd;
            }
        }
        return caster;
    },

    dispatchCastEchoSubs(
        rawCaster: CDOTA_BaseNPC,
        cIdx: number,
        ab: CDOTABaseAbility,
        target: CDOTA_BaseNPC | undefined,
    ): void {
        const arr = state.castSubs;
        if (arr.length <= 0) {
            return;
        }
        const effCaster = HK.resolveCastEchoCaster(rawCaster, cIdx);
        const cTeam = effCaster.GetTeamNumber();
        const running = arr as unknown as DispatchState;
        const prevDepth = running.depth ?? 0;
        running.depth = prevDepth + 1;
        for (let i = arr.length - 1; i >= 0; i--) {
            const sub = arr[i];
            if (sub.removed) continue;
            if (
                sub.mod === undefined ||
                sub.mod.IsNull() ||
                sub.unit === undefined ||
                sub.unit.IsNull() ||
                (!sub.unit.IsAlive() && !sub.unit.IsReincarnating() && !hasEntFlag(sub.unit, UnitFlag.PERSISTENT))
            ) {
                H.detachGlobalSub(arr, i);
            } else if (
                sub.unit.IsAlive() &&
                sub.unit !== effCaster &&
                (sub.matchEnemyTeam === true
                    ? sub.unit.GetTeamNumber() !== cTeam
                    : sub.unit.GetTeamNumber() === cTeam) &&
                UnitEventHub.isUnitInActiveCombat(sub.unit)
            ) {
                const [ok, err] = pcall(H.callCastSub, sub, effCaster, ab, target);
                if (!ok) {
                    print(`[UnitEventHub] castEcho sub error: ${tostring(err)}`);
                }
            }
        }
        H.finishGlobalDispatch(arr, prevDepth);
    },

    runStockHeroAttackLandedBridges(
        att: CDOTA_BaseNPC,
        attIdx: number,
        tgt: CDOTA_BaseNPC,
        tgtIdx: number,
    ): void {
        // Resolve even absent abilities once per committed kit. Stolen or
        // copied spells can change without a kit commit, so keep the live
        // lookup for those carriers. Ranks, cooldowns and Break stay live.
        let kit = UnitStateSoA.attackBridge[attIdx];
        let esAb = state.essenceShiftByAttacker[attIdx];
        const revision = UnitStateSoA.buildRevision[attIdx];
        let freshlyCreated = false;
        if (!kit || kit.body !== att || kit.revision !== revision) {
            freshlyCreated = true;
            esAb = undefined;
            state.essenceShiftByAttacker[attIdx] = undefined;
            kit = UnitStateSoA.attackBridge[attIdx] = {
                body: att, revision,
                dynamic: hasUnitFlag(attIdx, UnitFlag.OMG_PROXY) || hasUnitFlag2(attIdx, UnitFlag2.SPIRIT_BEAR) ||
                    att.HasAbility("rubick_spell_steal") || att.HasAbility("ot_rubick_spell_steal") ||
                    att.HasAbility("morphling_replicate") || att.HasAbility("ot_morphling_replicate") ||
                    att.HasModifier("modifier_ot_bex_bogg_clone"),
            };
        } else if (!kit.dynamic && !kit.jingu && !kit.jinada && !esAb) {
            return;
        }
        if (
            freshlyCreated ||
            kit.dynamic ||
            kit.jingu?.IsNull() ||
            kit.jinada?.IsNull() ||
            esAb?.IsNull()
        ) {
            kit.jingu = att.FindAbilityByName("monkey_king_jingu_mastery");
            kit.jinada = att.FindAbilityByName("bounty_hunter_jinada");
            esAb = att.FindAbilityByName("slark_essence_shift");
            state.essenceShiftByAttacker[attIdx] = esAb;
            if (!kit.jingu && !kit.jinada && !esAb) return;
        }
        if (!att.IsAlive() || att.IsIllusion() || att.PassivesDisabled()) return;

        // 1. Monkey King `monkey_king_jingu_mastery` hit counter vs `!IsRealHero() && isHeroTargetEligible`:
        const jinguAb = kit.jingu;
        if (
            jinguAb !== undefined &&
            !jinguAb.IsNull() &&
            jinguAb.GetLevel() > 0 &&
            jinguAb.IsActivated() &&
            !att.HasModifier("modifier_monkey_king_quadruple_tap_bonuses")
        ) {
            const now = GameRules.GetGameTime();
            const reqHits = mathMax(1, mathFloor(jinguAb.GetSpecialValueFor("required_hits")));
            const counterDur = jinguAb.GetSpecialValueFor("counter_duration");
            const prev = state.jinguStateByAttacker[attIdx];
            const nextHits = prev && prev.attacker === att && prev.ability === jinguAb && prev.target === tgt &&
                now <= prev.expiresAt ? prev.hits + 1 : 1;
            if (nextHits >= reqHits) {
                state.jinguStateByAttacker[attIdx] = undefined;
                tgt.RemoveModifierByName("modifier_monkey_king_quadruple_tap_counter");
                // Resolve mastery on the triggering strike without a timed attack buff.
                const damage = jinguAb.GetSpecialValueFor("bonus_damage");
                if (damage > 0) UnitEventHub.dealSafeDamage(att, tgt, jinguAb, damage, DamageTypes.PHYSICAL);
                UnitEventHub.emitCombatSound("Hero_MonkeyKing.IronCudgel", att);
            } else {
                state.jinguStateByAttacker[attIdx] = {
                    attacker: att, ability: jinguAb, target: tgt, hits: nextHits, expiresAt: now + counterDur,
                };
                const cntMod = tgt.AddNewModifier(att, jinguAb, "modifier_monkey_king_quadruple_tap_counter", {
                    duration: counterDur,
                });
                if (cntMod !== undefined && !cntMod.IsNull()) {
                    cntMod.SetStackCount(nextHits);
                }
            }
        }

        // 2. Bounty Hunter `bounty_hunter_jinada` gold steal + bonus damage vs `!IsRealHero() && isHeroTargetEligible`:
        const jinadaAb = kit.jinada;
        if (
            jinadaAb !== undefined &&
            !jinadaAb.IsNull() && !tgt.IsNull() && tgt.IsAlive() &&
            jinadaAb.GetLevel() > 0 &&
            jinadaAb.IsCooldownReady() &&
            jinadaAb.IsActivated()
        ) {
            const bonusDmg = jinadaAb.GetSpecialValueFor("bonus_damage");
            const goldSteal = jinadaAb.GetSpecialValueFor("gold_steal");
            UnitEventHub.dealSafeDamage(att, tgt, jinadaAb, bonusDmg, DamageTypes.PHYSICAL);
            HK.creditAbilityGold(att, goldSteal, att);
            jinadaAb.UseResources(false, false, false, true);
            UnitEventHub.emitCombatSound("Hero_BountyHunter.Jinada", att);
        }

        // 3. Slark `slark_essence_shift` PvE bridge vs `!IsRealHero() && isHeroTargetEligible`:
        // Real-hero pairs are handled natively in C++; `EB*` creatures use `modifier_ot_slark_leader_passive`.
        if (
            esAb !== undefined &&
            !esAb.IsNull() &&
            !tgt.IsNull() &&
            tgt.IsAlive() &&
            esAb.GetLevel() > 0 &&
            esAb.IsActivated() &&
            !att.HasModifier("modifier_ot_slark_leader_passive")
        ) {
            UnitEventHub.applyUniversalEssenceShiftHit(att, tgt, esAb, 15.0);
        }
    },

    handleGlaivesPveDamageBridge(
        att: CDOTA_BaseNPC | undefined,
        victim: CDOTA_BaseNPC,
        ab: CDOTABaseAbility,
    ): void {
        if (
            att === undefined ||
            att.IsNull() ||
            !att.IsAlive() ||
            !att.IsRealHero() ||
            att.IsIllusion() ||
            victim.GetTeamNumber() === att.GetTeamNumber() ||
            victim.IsBuilding() ||
            victim.IsOther() ||
            ab.GetLevel() <= 0 ||
            !ab.IsActivated()
        ) {
            return;
        }
        const intSteal = ab.GetSpecialValueFor("int_steal");
        const dur = ab.GetSpecialValueFor("int_steal_duration");
        if (intSteal <= 0 || dur <= 0) {
            return;
        }
        let mod = att.FindModifierByName("mod_ot_u_glaives_int_buff") as mod_ot_u_glaives_int_buff | undefined;
        if (mod === undefined || mod.IsNull()) {
            mod = att.AddNewModifier(att, ab, "mod_ot_u_glaives_int_buff", { duration: dur }) as
                | mod_ot_u_glaives_int_buff
                | undefined;
        }
        if (mod !== undefined && !mod.IsNull()) {
            mod.addStealStack(intSteal, dur);
        }
    },

    runStockHeroTakeDamageBridges(
        victim: CDOTA_BaseNPC,
        vIdx: number,
        attacker: CDOTA_BaseNPC | undefined,
        inflictor: CDOTABaseAbility | undefined,
        dmg: number,
    ): void {
        if (
            state.hasTrackedSniperOrMars &&
            inflictor !== undefined &&
            !inflictor.IsNull() &&
            attacker !== undefined &&
            !attacker.IsNull()
        ) {
            const infName = inflictor.GetAbilityName();
            if (infName === "sniper_assassinate") {
                state.assassinateHitByVictim[vIdx] = { at: GameRules.GetGameTime(), caster: attacker, ab: inflictor };
            } else if (infName === "mars_spear") {
                state.marsSpearNativeHitByVictim[vIdx] = GameRules.GetGameTime();
            }
        }

        // Visage `visage_soul_assumption` charge accumulation from damage on `!IsRealHero() && isHeroTargetEligible`:
        if (
            state.visageEntries.length > 0 &&
            dmg > 0 &&
            !victim.IsRealHero() &&
            isHeroTargetEligible(victim, vIdx)
        ) {
            const vPos = victim.GetAbsOrigin();
            for (let i = state.visageEntries.length - 1; i >= 0; i--) {
                const ve = state.visageEntries[i];
                const vh = ve.hero;
                if (vh.IsNull() || ve.ab.IsNull()) {
                    table.remove(state.visageEntries, i + 1);
                    continue;
                }
                if (
                    !vh.IsAlive() ||
                    ve.ab.GetLevel() <= 0 ||
                    !UnitEventHub.isUnitInActiveCombatFast(vh, ve.heroIdx, false)
                ) {
                    continue;
                }
                const hp = vh.GetAbsOrigin();
                const dx = hp.x - vPos.x;
                const dy = hp.y - vPos.y;
                if (dx * dx + dy * dy > ve.radSq) {
                    continue;
                }
                const acc = (state.visageDmgAccum[ve.heroIdx] ?? 0) + dmg;
                const gained = mathFloor(acc / ve.thresh);
                state.visageDmgAccum[ve.heroIdx] = acc - gained * ve.thresh;
                if (gained > 0) {
                    const sm = vh.AddNewModifier(vh, ve.ab, "modifier_visage_soul_assumption", { duration: ve.dur });
                    if (sm !== undefined && !sm.IsNull()) {
                        sm.SetStackCount(mathMin(ve.maxChg, sm.GetStackCount() + gained));
                    }
                }
            }
        }
    },

    tryTriggerNetherWardZap(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility): void {
        if (state.activeNetherWards.length <= 0) {
            return;
        }
        const cTeam = caster.GetTeamNumber();
        const cPos = caster.GetAbsOrigin();
        const effMana = readAbilityManaCost(ab);
        if (effMana <= 0) {
            return;
        }
        for (let i = state.activeNetherWards.length - 1; i >= 0; i--) {
            const w = state.activeNetherWards[i];
            if (w === undefined || w.IsNull() || !w.IsAlive()) {
                table.remove(state.activeNetherWards, i + 1);
                continue;
            }
            if (w.GetTeamNumber() === cTeam) {
                continue;
            }
            let owner = w.GetOwnerEntity() as CDOTA_BaseNPC | undefined;
            if (owner === undefined || owner.IsNull()) {
                const wIdx = uEntIdx(w);
                const recOwnerIdx = wIdx >= 0 ? state.netherWardOwnerByEnt[wIdx] : undefined;
                if (recOwnerIdx !== undefined && recOwnerIdx > 0) {
                    owner = EntIndexToHScript(recOwnerIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
                }
            }
            if (owner === undefined || owner.IsNull()) {
                owner = w;
            }
            const wAb = owner.FindAbilityByName("pugna_nether_ward");
            const rad = wAb !== undefined && !wAb.IsNull() ? H.svPos(wAb, "radius", 1600) : 1600;
            const wp = w.GetAbsOrigin();
            const dx = wp.x - cPos.x;
            const dy = wp.y - cPos.y;
            if (dx * dx + dy * dy > rad * rad) {
                continue;
            }
            const baseDmg = wAb !== undefined && !wAb.IsNull() ? wAb.GetSpecialValueFor("base_damage") : HERO.unownedWardBase;
            const mult = wAb !== undefined && !wAb.IsNull() ? wAb.GetSpecialValueFor("mana_multiplier") : BALANCE.combat.bossAbilityValues.pugna_nether_ward.mana_multiplier[0];
            UnitEventHub.dealSafeDamage(owner, caster, wAb, baseDmg + effMana * mult, DamageTypes.MAGICAL);
            if (UnitEventHub.canSpawnFX()) {
                const pfx = ParticleManager.CreateParticle(
                    "particles/units/heroes/hero_pugna/pugna_ward_attack.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    w,
                );
                ParticleManager.SetParticleControlEnt(
                    pfx,
                    1,
                    caster,
                    ParticleAttachment.POINT_FOLLOW,
                    "attach_hitloc",
                    cPos,
                    true,
                );
                H.scheduleTransientFXDestroy(pfx, 0.65);
            }
            UnitEventHub.emitCombatSound("Hero_Pugna.NetherWard.Attack", w);
        }
    },

    trackHeroPeriodicBridges(h: CDOTA_BaseNPC | undefined): void {
        if (!IsServer() || h === undefined || h.IsNull()) {
            return;
        }
        const hIdx = uEntIdx(h);
        if (hIdx < 0) {
            return;
        }
        const eligibleHero = typeof h.IsHero === "function" && h.IsHero() && !h.IsIllusion();
        const saAb = eligibleHero ? h.FindAbilityByName("visage_soul_assumption") : undefined;
        let visPos = -1;
        for (let i = state.visageEntries.length - 1; i >= 0; i--) {
            if (state.visageEntries[i].heroIdx === hIdx) {
                visPos = i;
                break;
            }
        }
        if (saAb !== undefined && !saAb.IsNull() && saAb.GetLevel() > 0) {
            const rad = H.svPos(saAb, "radius", 1800);
            const thresh = mathMax(HERO.assumptionMinimum, saAb.GetSpecialValueFor("damage_limit"));
            if (thresh > 0) {
                const maxChg = mathMax(3, mathFloor(H.svPos(saAb, "stack_limit", 2 + saAb.GetLevel())));
                const dur = H.svPos(saAb, "stack_duration", 6.0);
                const entry: VisageAssumptionEntry = { hero: h, heroIdx: hIdx, ab: saAb, radSq: rad * rad, thresh, maxChg, dur };
                if (visPos >= 0) {
                    state.visageEntries[visPos] = entry;
                } else {
                    state.visageEntries.push(entry);
                }
            } else if (visPos >= 0) {
                table.remove(state.visageEntries, visPos + 1);
            }
        } else if (visPos >= 0) {
            table.remove(state.visageEntries, visPos + 1);
        }

        const hsAb = eligibleHero ? h.FindAbilityByName("necrolyte_heartstopper_aura") : undefined;
        let hsPos = -1;
        for (let i = state.heartstopperEntries.length - 1; i >= 0; i--) {
            if (state.heartstopperEntries[i].heroIdx === hIdx) {
                hsPos = i;
                break;
            }
        }
        if (hsAb !== undefined && !hsAb.IsNull() && hsAb.GetLevel() > 0) {
            const entry: HeartstopperBridgeEntry = { hero: h, heroIdx: hIdx, ab: hsAb };
            if (hsPos >= 0) {
                state.heartstopperEntries[hsPos] = entry;
            } else {
                state.heartstopperEntries.push(entry);
            }
            GZ.syncThinkInterval();
        } else if (hsPos >= 0) {
            table.remove(state.heartstopperEntries, hsPos + 1);
            GZ.syncThinkInterval();
        }
    },

    removeHeroPeriodicBridgesByIdx(hIdx: number): void {
        if (hIdx < 0) return;
        for (let i = state.visageEntries.length - 1; i >= 0; i--) {
            if (state.visageEntries[i].heroIdx === hIdx) {
                table.remove(state.visageEntries, i + 1);
            }
        }
        let hsRemoved = false;
        for (let i = state.heartstopperEntries.length - 1; i >= 0; i--) {
            if (state.heartstopperEntries[i].heroIdx === hIdx) {
                table.remove(state.heartstopperEntries, i + 1);
                hsRemoved = true;
            }
        }
        if (hsRemoved) {
            GZ.syncThinkInterval();
        }
    },

    refreshHeroBridgeBearers(): void {
        if (!IsServer()) {
            return;
        }
        const heroes = HeroList.GetAllHeroes();
        for (let i = 0; i < heroes.length; i++) {
            const h = heroes[i];
            if (h !== undefined && !h.IsNull() && !h.IsIllusion()) {
                HK.trackHeroPeriodicBridges(h);
            }
        }
        const cmd = getRuntimeHost()?.getCommander();
        if (cmd !== undefined && !cmd.IsNull()) {
            HK.trackHeroPeriodicBridges(cmd);
        }
    },

    stepPeriodicBridges(now: number): void {
        if (state.maledictEntries.length > 0) {
            CW.stepMaledictTrackers(now);
        }
        if (state.soulChainLinks.length > 0) {
            CW.stepSoulChainLinks(now);
        }
        if (state.staticLinkEntries.length > 0) {
            CW.stepStaticLinks(now);
        }
        if (state.heartstopperEntries.length <= 0) {
            return;
        }
        const inCombat = globalRef.__otCombatActive === true || state.hitFunnelCombatActive;
        if (!inCombat) {
            return;
        }
        if (now - state.lastAuraBridgeTickAt < 1.0) {
            return;
        }
        state.lastAuraBridgeTickAt = now;
        for (let i = state.heartstopperEntries.length - 1; i >= 0; i--) {
            const entry = state.heartstopperEntries[i];
            const h = entry.hero;
            const hsAb = entry.ab;
            if (h === undefined || h.IsNull() || hsAb === undefined || hsAb.IsNull()) {
                table.remove(state.heartstopperEntries, i + 1);
                continue;
            }
            if (
                !h.IsAlive() ||
                h.IsIllusion() ||
                h.PassivesDisabled() ||
                !UnitEventHub.isUnitInActiveCombatFast(h, entry.heroIdx, false)
            ) {
                continue;
            }
            const lv = hsAb.GetLevel();
            if (lv <= 0) {
                continue;
            }
            // Necrophos `necrolyte_heartstopper_aura` periodic 1.0s HP-removal tick on Ancient `EB*` Bosses:
            const rad = H.svPos(hsAb, "aura_radius", 800);
            const pct = H.svPos(hsAb, "aura_damage", 0.6 + 0.6 * lv);
            const near = findUnits(h, h.GetAbsOrigin(), rad, UnitTargetTeam.ENEMY, UnitTargetType.BASIC);
            for (let k = 0; k < near.length; k++) {
                const e = near[k];
                if (e.IsAlive() && !e.IsRealHero() && e.IsAncient() && isHeroTargetEligible(e)) {
                    UnitEventHub.dealSafeDamage(
                        h,
                        e,
                        hsAb,
                        e.GetMaxHealth() * (pct * 0.01),
                        DamageTypes.PURE,
                        (DamageFlag.HPLOSS | DamageFlag.NO_SPELL_LIFESTEAL | DamageFlag.NO_SPELL_AMPLIFICATION) as DamageFlag,
                    );
                }
            }
        }
    },

    creditKillerHeroMechanics(
        victim: CDOTA_BaseNPC,
        vIdx: number,
        cands: readonly CDOTA_BaseNPC[],
        now: number,
    ): void {
        // 1. `phantom_assassin_blur` / `ot_phantom_assassin_blur` basic cooldown refresh on kill:
        for (let i = 0; i < cands.length; i++) {
            const k = cands[i];
            if (k.PassivesDisabled()) continue;
            const blurAb = k.FindAbilityByName("phantom_assassin_blur") ?? k.FindAbilityByName("ot_phantom_assassin_blur");
            if (
                blurAb !== undefined &&
                !blurAb.IsNull() &&
                blurAb.GetLevel() > 0 &&
                k.HasModifier("modifier_phantom_assassin_blur_active")
            ) {
                const cnt = mathMin(24, k.GetAbilityCount());
                for (let s = 0; s < cnt; s++) {
                    const ab = k.GetAbilityByIndex(s);
                    if (
                        ab !== undefined &&
                        !ab.IsNull() &&
                        !ab.IsItem() &&
                        !ab.IsPassive() &&
                        ab.GetLevel() > 0 &&
                        ab.GetAbilityType() !== AbilityTypes.ULTIMATE
                    ) {
                        ab.EndCooldown();
                    }
                }
            }
        }

        // 2. `sniper_assassinate` cooldown reset on Assassinate kill:
        const assMod = victim.FindModifierByName("modifier_sniper_assassinate");
        const assRec = vIdx >= 0 ? state.assassinateHitByVictim[vIdx] : undefined;
        if (
            (assMod !== undefined && !assMod.IsNull()) ||
            (assRec !== undefined && now - assRec.at <= 3.5)
        ) {
            const snipers: CDOTA_BaseNPC[] = [];
            const rawCaster =
                assMod !== undefined && !assMod.IsNull()
                    ? (assMod.GetCaster() as CDOTA_BaseNPC | undefined)
                    : assRec?.caster;
            if (rawCaster !== undefined && !rawCaster.IsNull()) {
                snipers.push(rawCaster);
                const attr = HK.resolveAttributedKillerHero(rawCaster);
                if (attr !== undefined && attr !== rawCaster) snipers.push(attr);
            }
            for (let i = 0; i < cands.length; i++) {
                if (snipers.indexOf(cands[i]) < 0) snipers.push(cands[i]);
            }
            for (let i = 0; i < snipers.length; i++) {
                const ab = snipers[i].FindAbilityByName("sniper_assassinate");
                if (ab !== undefined && !ab.IsNull() && ab.GetLevel() > 0) {
                    ab.EndCooldown();
                }
            }
        }

        // Bone Guard charges pay for summons, without adding hero stats.
        for (let i = 0; i < cands.length; i++) {
            const k = cands[i];
            if (k.PassivesDisabled()) continue;
            const wkAb = k.FindAbilityByName("skeleton_king_bone_guard");
            if (wkAb !== undefined && !wkAb.IsNull() && wkAb.GetLevel() > 0) {
                const maxChg = H.svPos(wkAb, "max_skeleton_charges", 8);
                const bg =
                    k.FindModifierByName("modifier_skeleton_king_bone_guard") ??
                    k.FindModifierByName("modifier_skeleton_king_mortal_strike");
                if (bg !== undefined && !bg.IsNull()) {
                    bg.SetStackCount(mathMin(maxChg, bg.GetStackCount() + 3));
                }
            }
        }
    },

    onHeroEligibleUnitDefeated(
        victim: CDOTA_BaseNPC | undefined,
        killer: CDOTA_BaseNPC | undefined,
        fromPersistentBanish: boolean,
    ): void {
        if (!IsServer() || victim === undefined || victim.IsNull() || globalRef.__otInPostObjectiveRout === true) {
            return;
        }
        if (!isHeroTargetEligible(victim)) {
            return;
        }
        if (!fromPersistentBanish && victim.IsRealHero()) {
            return;
        }
        const vIdx = uEntIdx(victim);
        const now = GameRules.GetGameTime();
        if (vIdx >= 0 && state.lastHeroKillCreditedAt[vIdx] === now) {
            return;
        }
        if (vIdx >= 0) {
            state.lastHeroKillCreditedAt[vIdx] = now;
        }

        // Bounty Hunter `bounty_hunter_track` bonus gold on `!IsRealHero()` hero-eligible death:
        const trackMod = victim.FindModifierByName("modifier_bounty_hunter_track");
        if (trackMod !== undefined && !trackMod.IsNull()) {
            const tCaster = trackMod.GetCaster() as CDOTA_BaseNPC | undefined;
            const tAb = trackMod.GetAbility();
            const goldSelf = tAb !== undefined && !tAb.IsNull() ? tAb.GetSpecialValueFor("bonus_gold_self") : 0;
            HK.creditAbilityGold(tCaster, goldSelf, victim);
            UnitEventHub.emitCombatSound("General.Coins", victim);
        }

        const vTeam = victim.GetTeamNumber();
        const cands: CDOTA_BaseNPC[] = [];
        if (
            killer !== undefined &&
            !killer.IsNull() &&
            killer.IsAlive() &&
            killer.GetTeamNumber() !== vTeam
        ) {
            cands.push(killer);
        }
        const attr = HK.resolveAttributedKillerHero(killer);
        if (
            attr !== undefined &&
            !attr.IsNull() &&
            attr.IsAlive() &&
            attr.GetTeamNumber() !== vTeam &&
            cands.indexOf(attr) < 0
        ) {
            cands.push(attr);
        }

        HK.creditKillerHeroMechanics(victim, vIdx, cands, now);

        if (vIdx >= 0) {
            state.assassinateHitByVictim[vIdx] = undefined;
            state.ancientSealMrByVictim[vIdx] = undefined;
        }
    },
};

const CW = {
    nextThinkTag(prefix: string): string {
        state.wrapperThinkSeq += 1;
        return `${prefix}_${state.wrapperThinkSeq}`;
    },

    isNearMarsArenaWall(pos: Vector, team: DotaTeam): boolean {
        const thinkers = Entities.FindAllByClassnameWithin("npc_dota_thinker", pos, 680) as unknown as CDOTA_BaseNPC[];
        for (let i = 0; i < thinkers.length; i++) {
            const th = thinkers[i];
            if (th === undefined || th.IsNull() || th.GetTeamNumber() !== team) continue;
            const arenaMod = th.FindModifierByName("modifier_mars_arena_of_blood_thinker");
            if (arenaMod === undefined || arenaMod.IsNull()) continue;
            const ab = arenaMod.GetAbility();
            const rad = ab !== undefined && !ab.IsNull() ? H.svPos(ab, "radius", 550) : 550;
            const tp = th.GetAbsOrigin();
            const dx = pos.x - tp.x;
            const dy = pos.y - tp.y;
            const d = mathSqrt(dx * dx + dy * dy);
            if (d >= rad - 110 && d <= rad + 85) {
                return true;
            }
        }
        return false;
    },

    isSpearPinObstacle(curPos: Vector, nextPos: Vector, unit: CDOTA_BaseNPC, casterTeam: DotaTeam): boolean {
        const halfY = state.arenaHalfExtentY ?? K.DEFAULT_ARENA_HALF_EXTENT_Y;
        if (
            mathAbs(nextPos.x - state.arenaOriginX) >= state.arenaHalfExtent - 40 ||
            mathAbs(nextPos.y - state.arenaOriginY) >= halfY - 40
        ) {
            return true;
        }
        if (typeof GridNav !== "undefined" && GridNav !== undefined) {
            if (!GridNav.IsTraversable(nextPos) || GridNav.IsBlocked(nextPos)) {
                return true;
            }
            if (GridNav.IsNearbyTree(nextPos, 75, true)) {
                return true;
            }
        }
        if (mathAbs(GetGroundHeight(nextPos, unit) - GetGroundHeight(curPos, unit)) >= 96) {
            return true;
        }
        return CW.isNearMarsArenaWall(nextPos, casterTeam);
    },

    handleMarsSpear(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void {
        const now = GameRules.GetGameTime();
        const synCtx = globalRef.__otLastSyntheticCastCtx;
        const useSyn = synCtx !== undefined && synCtx.abIdx === (ab.entindex() as number) && now - synCtx.at <= 0.08;
        const cpos = useSyn ? Vector(synCtx.x, synCtx.y, caster.GetAbsOrigin().z) : caster.GetAbsOrigin();
        let dir: Vector;
        if (useSyn) {
            dir = Vector(synCtx.dx, synCtx.dy, 0);
        } else {
            const dest = target !== undefined && !target.IsNull() ? target.GetAbsOrigin() : ab.GetCursorPosition();
            dir = Vector(dest.x - cpos.x, dest.y - cpos.y, 0);
        }
        if (dir.Length2D() < 1e-3) {
            dir = caster.GetForwardVector();
            dir.z = 0;
        }
        dir = dir.Length2D() < 1e-3 ? Vector(1, 0, 0) : dir.Normalized();

        const lv = mathMax(1, ab.GetLevel());
        const speed = mathMax(800, H.svPos(ab, "spear_speed", 1400));
        const range = mathMax(700, H.svPos(ab, "spear_range", 800 + 100 * lv));
        const width = mathMax(90, H.svPos(ab, "spear_width", 125));
        const dmg = ab.GetSpecialValueFor("damage");
        const stunDur = mathMax(1.0, H.svPos(ab, "stun_duration", 1.2 + 0.4 * lv));
        const casterTeam = caster.GetTeamNumber();

        let traveled = 40;
        let impaled: CDOTA_BaseNPC | undefined;
        let impaledIdx = -1;
        const thinkName = CW.nextThinkTag("OtMarsSpear");

        caster.SetContextThink(
            thinkName,
            () => {
                if (caster.IsNull() || ab.IsNull() || !UnitEventHub.isUnitInActiveCombat(caster, true)) {
                    if (impaled !== undefined && !impaled.IsNull() && impaled.IsAlive()) {
                        UnitEventHub.displaceUnitAirSafe(impaled, impaled.GetAbsOrigin());
                    }
                    return undefined;
                }
                traveled += speed * 0.03;
                const tip = Vector(cpos.x + dir.x * traveled, cpos.y + dir.y * traveled, cpos.z);

                if (impaled === undefined) {
                    const near = findUnits(
                        caster,
                        tip,
                        width + 60,
                        UnitTargetTeam.ENEMY,
                        UnitTargetType.HERO + UnitTargetType.BASIC,
                        FindOrder.CLOSEST,
                    );
                    for (let i = 0; i < near.length; i++) {
                        const e = near[i];
                        if (!e.IsAlive() || e.IsMagicImmune() || e.IsInvulnerable()) continue;
                        if (e.IsRealHero()) {
                            return undefined;
                        }
                        if (isHeroTargetEligible(e)) {
                            impaled = e;
                            impaledIdx = uEntIdx(e);
                            e.AddNewModifier(caster, ab, "modifier_stunned", { duration: 0.15 });
                            break;
                        }
                    }
                } else {
                    if (impaled.IsNull() || !impaled.IsAlive() || hasEntFlag(impaled, UnitFlag.DEFEATED | UnitFlag.BANISHED)) {
                        return undefined;
                    }
                    const nextProbe = Vector(tip.x + dir.x * 52, tip.y + dir.y * 52, tip.z);
                    if (CW.isSpearPinObstacle(tip, nextProbe, impaled, casterTeam)) {
                        UnitEventHub.displaceUnitAirSafe(impaled, tip, impaled.GetAbsOrigin());
                        impaled.AddNewModifier(caster, ab, "modifier_stunned", { duration: stunDur });
                        const lastNative = impaledIdx >= 0 ? state.marsSpearNativeHitByVictim[impaledIdx] : undefined;
                        if (lastNative === undefined || GameRules.GetGameTime() - lastNative > 0.6) {
                            UnitEventHub.dealSafeDamage(caster, impaled, ab, dmg, DamageTypes.MAGICAL);
                        }
                        UnitEventHub.playTintedFX(
                            "particles/units/heroes/hero_mars/mars_spear_impact.vpcf",
                            ParticleAttachment.ABSORIGIN_FOLLOW,
                            impaled,
                            tip,
                        );
                        UnitEventHub.emitCombatSound("Hero_Mars.Spear.Root", impaled);
                        return undefined;
                    }
                    impaled.SetAbsOrigin(GetGroundPosition(tip, impaled));
                    impaled.AddNewModifier(caster, ab, "modifier_stunned", { duration: 0.12 });
                }

                if (traveled >= range) {
                    if (impaled !== undefined && !impaled.IsNull() && impaled.IsAlive()) {
                        UnitEventHub.displaceUnitAirSafe(impaled, tip, impaled.GetAbsOrigin());
                        const lastNative = impaledIdx >= 0 ? state.marsSpearNativeHitByVictim[impaledIdx] : undefined;
                        if (lastNative === undefined || GameRules.GetGameTime() - lastNative > 0.6) {
                            UnitEventHub.dealSafeDamage(caster, impaled, ab, dmg, DamageTypes.MAGICAL);
                        }
                    }
                    return undefined;
                }
                return 0.03;
            },
            0.03,
        );
    },

    handleMagnusSkewer(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility): void {
        const lv = mathMax(1, ab.GetLevel());
        const rad = mathMax(125, H.svPos(ab, "skewer_radius", 145));
        const dmg = ab.GetSpecialValueFor("skewer_damage");
        const slowDur = mathMax(2.0, H.svPos(ab, "slow_duration", 3.25));
        const slowPct = mathMax(15, mathAbs(H.svNz(ab, "slow_pct", 15 + 10 * lv)));
        const dragged: CDOTA_BaseNPC[] = [];
        const draggedSet: Record<number, true | undefined> = {};
        let elapsed = 0;

        caster.SetContextThink(
            CW.nextThinkTag("OtMagnusSkewer"),
            () => {
                elapsed += 0.03;
                const aliveRush =
                    !caster.IsNull() &&
                    caster.IsAlive() &&
                    UnitEventHub.isUnitInActiveCombat(caster) &&
                    elapsed < 2.4 &&
                    (elapsed <= 0.09 || caster.HasModifier("modifier_magnataur_skewer_movement"));
                if (!aliveRush) {
                    const fallbackOrg = !caster.IsNull() ? caster.GetAbsOrigin() : undefined;
                    for (let i = 0; i < dragged.length; i++) {
                        const d = dragged[i];
                        if (d === undefined || d.IsNull() || !d.IsAlive()) continue;
                        UnitEventHub.displaceUnitAirSafe(d, d.GetAbsOrigin(), fallbackOrg);
                        if (!caster.IsNull() && !ab.IsNull()) {
                            UnitEventHub.dealSafeDamage(caster, d, ab, dmg, DamageTypes.MAGICAL);
                            const sm = d.AddNewModifier(caster, ab, "mod_ot_u_generic_slow", { duration: slowDur });
                            if (sm !== undefined && !sm.IsNull()) {
                                (sm as UnitAmountModifier).setAmount(slowPct);
                            }
                        }
                    }
                    if (dragged.length > 0 && !caster.IsNull()) {
                        UnitEventHub.emitCombatSound("Hero_Magnataur.Skewer.Target", caster);
                    }
                    return undefined;
                }

                const cpos = caster.GetAbsOrigin();
                let fwd = caster.GetForwardVector();
                fwd.z = 0;
                fwd = fwd.Length2D() < 1e-3 ? Vector(1, 0, 0) : fwd.Normalized();
                if (dragged.length < 6) {
                    const near = findUnits(caster, cpos, rad + 45, UnitTargetTeam.ENEMY, UnitTargetType.BASIC);
                    for (let i = 0; i < near.length && dragged.length < 6; i++) {
                        const e = near[i];
                        if (
                            !e.IsAlive() ||
                            e.IsRealHero() ||
                            e.IsMagicImmune() ||
                            e.IsInvulnerable() ||
                            !isHeroTargetEligible(e)
                        ) {
                            continue;
                        }
                        const eIdx = uEntIdx(e);
                        if (eIdx >= 0 && !draggedSet[eIdx]) {
                            draggedSet[eIdx] = true;
                            dragged.push(e);
                        }
                    }
                }
                const carryPos = Vector(cpos.x + fwd.x * 85, cpos.y + fwd.y * 85, cpos.z);
                for (let i = 0; i < dragged.length; i++) {
                    const d = dragged[i];
                    if (d !== undefined && !d.IsNull() && d.IsAlive() && !hasEntFlag(d, UnitFlag.DEFEATED | UnitFlag.BANISHED)) {
                        d.SetAbsOrigin(GetGroundPosition(carryPos, d));
                        d.AddNewModifier(caster, ab, "modifier_stunned", { duration: 0.12 });
                    }
                }
                return 0.03;
            },
            0.03,
        );
    },

    handleSlarkPounce(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility): void {
        const lv = mathMax(1, ab.GetLevel());
        const pounceRad = mathMax(85, H.svPos(ab, "pounce_radius", 95));
        const pounceRadSq = pounceRad * pounceRad;
        const leashDur = mathMax(2.25, H.svPos(ab, "leash_duration", 2.25 + 0.25 * lv));
        const rawDmg = ab.GetSpecialValueFor("pounce_damage");
        const pounceDmg = mathMax(0, rawDmg);
        const essStacks = mathMax(1, mathFloor(H.svPos(ab, "essence_stacks", 2)));
        let elapsed = 0;

        caster.SetContextThink(
            CW.nextThinkTag("OtSlarkPounce"),
            () => {
                elapsed += 0.03;
                if (
                    caster.IsNull() ||
                    !caster.IsAlive() ||
                    ab.IsNull() ||
                    !UnitEventHub.isUnitInActiveCombat(caster) ||
                    elapsed > 1.2
                ) {
                    return undefined;
                }
                if (elapsed > 0.09 && !caster.HasModifier("modifier_slark_pounce")) {
                    return undefined;
                }
                const cpos = caster.GetAbsOrigin();
                const near = findUnits(
                    caster,
                    cpos,
                    pounceRad + 65,
                    UnitTargetTeam.ENEMY,
                    UnitTargetType.HERO + UnitTargetType.BASIC,
                    FindOrder.CLOSEST,
                );
                let bestHeroLike: CDOTA_BaseNPC | undefined;
                for (let i = 0; i < near.length; i++) {
                    const e = near[i];
                    if (!e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
                    if (e.IsRealHero()) {
                        const epos = e.GetAbsOrigin();
                        const dx = epos.x - cpos.x;
                        const dy = epos.y - cpos.y;
                        if (dx * dx + dy * dy <= pounceRadSq) {
                            return undefined;
                        }
                        continue;
                    }
                    if (isHeroTargetEligible(e)) {
                        bestHeroLike = e;
                        break;
                    }
                }
                if (bestHeroLike === undefined) {
                    return 0.03;
                }
                caster.RemoveModifierByName("modifier_slark_pounce");
                caster.InterruptMotionControllers(true);
                FindClearSpaceForUnit(caster, UnitEventHub.resolveAirSafeGroundPos(cpos, caster), true);
                if (pounceDmg > 0) {
                    UnitEventHub.dealSafeDamage(caster, bestHeroLike, ab, pounceDmg, DamageTypes.MAGICAL);
                }
                bestHeroLike.AddNewModifier(caster, ab, "mod_ot_u_pounce_leash", { duration: leashDur });

                const esAb = caster.FindAbilityByName("slark_essence_shift");
                if (esAb !== undefined && !esAb.IsNull()) {
                    UnitEventHub.applyUniversalEssenceShiftHit(caster, bestHeroLike, esAb, 15.0, essStacks);
                }
                const splashPos = bestHeroLike.GetAbsOrigin();
                const splashFx = UnitEventHub.playTintedFX(
                    "particles/units/heroes/hero_slark/slark_pounce_splash.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    bestHeroLike,
                    splashPos,
                );
                if (splashFx !== undefined) {
                    ParticleManager.SetParticleControl(splashFx, 3, splashPos);
                }
                UnitEventHub.emitCombatSound("Hero_Slark.Pounce.Impact", bestHeroLike);
                return undefined;
            },
            0.03,
        );
    },

    handleSpectreHaunt(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void {
        const lv = mathMax(1, ab.GetLevel());
        const abNm = ab.GetAbilityName();
        const isSingle = abNm === "spectre_haunt_single" || abNm === "spectre_shadow_step";
        const dur = mathMax(3.0, H.svPos(ab, "duration", 4.0 + 1.0 * lv));
        let outgoing: number;
        if (abNm === "spectre_shadow_step") {
            const rawOut = ab.GetSpecialValueFor("illusion_outgoing_damage");
            outgoing = rawOut > 0 ? rawOut - 100 : -65;
        } else {
            outgoing = H.svNz(ab, "illusion_damage_outgoing", -20);
        }
        const incoming = H.svPos(ab, "illusion_damage_incoming", 100);
        const targets: CDOTA_BaseNPC[] = [];

        if (isSingle && target !== undefined && !target.IsNull() && target.IsAlive() && !target.IsRealHero() && isHeroTargetEligible(target)) {
            targets.push(target);
        } else {
            const foes = findUnits(
                caster,
                Vector(state.arenaOriginX, state.arenaOriginY, state.arenaOriginZ),
                K.LIVE_UNIT_SAMPLE_RADIUS,
                UnitTargetTeam.ENEMY,
                UnitTargetType.BASIC,
                FindOrder.CLOSEST,
            );
            const cap = isSingle ? 1 : 5;
            for (let i = 0; i < foes.length && targets.length < cap; i++) {
                const e = foes[i];
                if (!e.IsRealHero() && e.IsAlive() && isHeroTargetEligible(e)) {
                    targets.push(e);
                }
            }
        }
        const team = caster.GetTeamNumber();
        for (let i = 0; i < targets.length; i++) {
            const e = targets[i];
            if (caster.IsHero() && UnitEventHub.canSpawnCombatSummon(team, 18)) {
                const ills = CreateIllusions(
                    caster,
                    caster as CDOTA_BaseNPC_Hero,
                    { outgoing_damage: outgoing, incoming_damage: incoming, duration: dur } as CreateIllusionsModifierKeys,
                    1,
                    72,
                    false,
                    true,
                );
                if (ills !== undefined && ills.length > 0) {
                    const il = ills[0];
                    if (il !== undefined && !il.IsNull()) {
                        const dressFn = (
                            globalThis as unknown as {
                                __otDressSpawnedIllusionOrClone?: (
                                    npc: CDOTA_BaseNPC | undefined,
                                    sourceUnit?: CDOTA_BaseNPC,
                                ) => void;
                            }
                        ).__otDressSpawnedIllusionOrClone;
                        if (dressFn !== undefined) {
                            dressFn(il, caster);
                        }
                        if (!il.HasModifier("modifier_kill")) {
                            il.AddNewModifier(caster, ab, "modifier_kill", { duration: dur });
                        }
                        const ep = e.GetAbsOrigin();
                        FindClearSpaceForUnit(
                            il,
                            UnitEventHub.resolveAirSafeGroundPos(
                                Vector(ep.x + RandomFloat(-85, 85), ep.y + RandomFloat(-85, 85), ep.z),
                                il,
                            ),
                            true,
                        );
                        il.SetForceAttackTarget(e);
                        il.MoveToTargetToAttack(e);
                        UnitEventHub.trackCombatSummon(il, team);
                        continue;
                    }
                }
            }
            UnitEventHub.dealSafeDamage(caster, e, ab, HERO.hauntDamage + HERO.hauntPerRank * lv, DamageTypes.PURE);
            const sm = e.AddNewModifier(caster, ab, "mod_ot_u_generic_slow", { duration: 2.5 });
            if (sm !== undefined && !sm.IsNull()) (sm as UnitAmountModifier).setAmount(BALANCE.director.unitStatus.slowPct);
        }
    },

    handleTerrorbladeReflection(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility): void {
        const rad = mathMax(325, H.svPos(ab, "range", 475));
        const dur = mathMax(2.5, H.svPos(ab, "illusion_duration", 5.0));
        const slowPct = mathMax(15, mathMin(50, mathAbs(H.svNz(ab, "move_slow", 25))));
        const rawTip = ab.GetSpecialValueFor("illusion_outgoing_tooltip");
        const dmgPct = rawTip > 0 ? rawTip : mathMax(30, 100 + ab.GetSpecialValueFor("illusion_outgoing_damage"));
        const rawPt = ab.GetCursorPosition();
        const center = rawPt.Length2D() > 1 ? rawPt : caster.GetAbsOrigin();
        const foes = findUnits(caster, center, rad, UnitTargetTeam.ENEMY, UnitTargetType.BASIC);
        let hits = 0;

        for (let i = 0; i < foes.length && hits < 5; i++) {
            const e = foes[i];
            if (!e.IsAlive() || e.IsRealHero() || e.IsMagicImmune() || !isHeroTargetEligible(e)) continue;
            hits += 1;
            const sm = e.AddNewModifier(caster, ab, "mod_ot_u_generic_slow", { duration: dur });
            if (sm !== undefined && !sm.IsNull()) {
                (sm as UnitAmountModifier).setAmount(slowPct);
            }
            UnitEventHub.playTimedFX(
                "particles/units/heroes/hero_terrorblade/terrorblade_reflection_slow.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                e,
                e.GetAbsOrigin(),
                undefined,
                undefined,
                dur,
            );
            let ticksLeft = mathMax(2, mathFloor(dur / 0.85));
            const reflectionDamage = mathMax(HERO.reflectionMinimum, e.GetAverageTrueAttackDamage(e)) * dmgPct * 0.01;
            e.SetContextThink(
                CW.nextThinkTag("OtTbRefl"),
                () => {
                    if (
                        ticksLeft <= 0 ||
                        e.IsNull() ||
                        !e.IsAlive() ||
                        caster.IsNull() ||
                        ab.IsNull() ||
                        !UnitEventHub.isUnitInActiveCombat(caster) ||
                        !UnitEventHub.isValidCombatTarget(e)
                    ) {
                        return undefined;
                    }
                    ticksLeft -= 1;
                    UnitEventHub.dealSafeDamage(caster, e, ab, reflectionDamage, DamageTypes.PHYSICAL);
                    return ticksLeft > 0 ? 0.85 : undefined;
                },
                0.55,
            );
        }
    },

    handleSanityEclipse(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void {
        const lv = mathMax(1, ab.GetLevel());
        const rad = mathMax(350, H.svPos(ab, "radius", 300 + 100 * lv));
        const baseDmg = ab.GetSpecialValueFor("base_damage");
        const eclipse = BALANCE.combat.eclipse;
        const dmgMult = ab.GetSpecialValueFor("damage_multiplier");
        const rawPt = target !== undefined && !target.IsNull() ? target.GetAbsOrigin() : ab.GetCursorPosition();
        const center = rawPt.Length2D() > 1 ? rawPt : caster.GetAbsOrigin();
        const casterInt = caster.IsHero()
            ? (caster as CDOTA_BaseNPC_Hero).GetIntellect(false)
            : caster.GetMaxMana() / eclipse.casterManaPerInt;
        const casterMana = caster.GetMaxMana();
        const foes = findUnits(caster, center, rad, UnitTargetTeam.ENEMY, UnitTargetType.BASIC);

        for (let i = 0; i < foes.length; i++) {
            const e = foes[i];
            if (!e.IsAlive() || e.IsRealHero() || e.IsMagicImmune() || !isHeroTargetEligible(e)) continue;
            const targetInt = mathMin(casterInt * eclipse.targetIntLimit, e.GetMaxMana() / eclipse.targetManaPerInt);
            const intDiff = mathMax(0, casterInt - targetInt);
            const scaledBonus =
                dmgMult >= eclipse.statMultiplierThreshold
                    ? intDiff * dmgMult * eclipse.damagePerAttributeScale
                    : mathMax(intDiff * dmgMult * eclipse.casterManaPerInt, mathMax(0, casterMana - e.GetMaxMana()) * dmgMult);
            UnitEventHub.dealSafeDamage(caster, e, ab, baseDmg + scaledBonus, DamageTypes.MAGICAL);
            UnitEventHub.playTintedFX(
                "particles/units/heroes/hero_obsidian_destroyer/obsidian_destroyer_sanity_eclipse_damage.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                e,
                e.GetAbsOrigin(),
            );
        }
    },

    handleMaledict(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void {
        const lv = mathMax(1, ab.GetLevel());
        const rad = mathMax(180, H.svPos(ab, "radius", 200));
        const ticks = mathMax(1, mathFloor(H.svPos(ab, "ticks", 3)));
        const ranks = BALANCE.combat.creatureMaledictBurstPct;
        const burstPct = ranks[mathMin(lv, ranks.length) - 1] / ticks;
        const rawDot = readAbilityDamage(ab);
        const dotDps = rawDot > 0 ? rawDot : HERO.maledictBase + HERO.maledictPerRank * lv;
        const rawPt = target !== undefined && !target.IsNull() ? target.GetAbsOrigin() : ab.GetCursorPosition();
        const center = rawPt.Length2D() > 1 ? rawPt : caster.GetAbsOrigin();
        const now = GameRules.GetGameTime();
        const foes = findUnits(caster, center, rad, UnitTargetTeam.ENEMY, UnitTargetType.BASIC);

        for (let i = 0; i < foes.length; i++) {
            const e = foes[i];
            if (!e.IsAlive() || e.IsRealHero() || e.IsMagicImmune() || !isHeroTargetEligible(e)) continue;
            let exists = false;
            for (let m = 0; m < state.maledictEntries.length; m++) {
                if (state.maledictEntries[m].victim === e && state.maledictEntries[m].caster === caster) {
                    exists = true;
                    break;
                }
            }
            if (exists) continue;
            state.maledictEntries.push({
                caster,
                victim: e,
                ab,
                dotDps,
                burstDamage: burstPct > 0 ? e.GetMaxHealth() * burstPct * 0.01 : 0,
                nextDotAt: now + 1.0,
                nextBurstAt: now + 4.0,
                burstsLeft: ticks,
                expiresAt: now + ticks * 4.0 + 0.15,
            });
            GZ.syncThinkInterval();
            UnitEventHub.playTimedFX(
                "particles/units/heroes/hero_witchdoctor/witchdoctor_maledict.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                e,
                e.GetAbsOrigin(),
                undefined,
                undefined,
                ticks * 4.0,
            );
        }
    },

    stepMaledictTrackers(now: number): void {
        for (let i = state.maledictEntries.length - 1; i >= 0; i--) {
            const m = state.maledictEntries[i];
            if (
                m.victim.IsNull() ||
                !m.victim.IsAlive() ||
                m.caster.IsNull() ||
                m.ab.IsNull() ||
                !UnitEventHub.isValidCombatTarget(m.victim) ||
                !UnitEventHub.isUnitInActiveCombat(m.caster, true) ||
                m.burstsLeft <= 0 ||
                now > m.expiresAt
            ) {
                table.remove(state.maledictEntries, i + 1);
                continue;
            }
            if (now >= m.nextDotAt) {
                m.nextDotAt += 1.0;
                UnitEventHub.dealSafeDamage(m.caster, m.victim, m.ab, m.dotDps, DamageTypes.MAGICAL);
            }
            if (now >= m.nextBurstAt && !m.victim.IsNull() && m.victim.IsAlive()) {
                m.nextBurstAt += 4.0;
                m.burstsLeft -= 1;
                if (m.burstDamage > 0) {
                    UnitEventHub.dealSafeDamage(
                        m.caster,
                        m.victim,
                        m.ab,
                        m.burstDamage,
                        DamageTypes.MAGICAL,
                    );
                    UnitEventHub.emitCombatSound("Hero_WitchDoctor.Maledict_Tick", m.victim);
                }
                if (m.burstsLeft <= 0) {
                    table.remove(state.maledictEntries, i + 1);
                }
            }
        }
    },

    handleGrimstrokeSoulChain(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void {
        if (target === undefined || target.IsNull() || !target.IsAlive() || !isHeroTargetEligible(target)) {
            return;
        }
        const lv = mathMax(1, ab.GetLevel());
        const dur = mathMax(4.0, H.svPos(ab, "chain_duration", 4.0 + 2.0 * lv));
        const latchRad = mathMax(400, H.svPos(ab, "chain_latch_radius", 550));
        if (!target.IsRealHero() && !target.HasModifier("modifier_grimstroke_soul_chain")) {
            target.AddNewModifier(caster, ab, "modifier_grimstroke_soul_chain", { duration: dur });
        }
        const near = findUnits(
            caster,
            target.GetAbsOrigin(),
            latchRad,
            UnitTargetTeam.ENEMY,
            UnitTargetType.HERO + UnitTargetType.BASIC,
            FindOrder.CLOSEST,
        );
        let partner: CDOTA_BaseNPC | undefined;
        for (let i = 0; i < near.length; i++) {
            const e = near[i];
            if (
                e !== target &&
                e.IsAlive() &&
                !e.IsInvulnerable() &&
                isHeroTargetEligible(e) &&
                (!target.IsRealHero() || !e.IsRealHero())
            ) {
                partner = e;
                break;
            }
        }
        if (partner === undefined) {
            return;
        }
        if (!partner.IsRealHero() && !partner.HasModifier("modifier_grimstroke_soul_chain")) {
            partner.AddNewModifier(caster, ab, "modifier_grimstroke_soul_chain", { duration: dur });
        }
        let pfx: ParticleID | undefined;
        if (UnitEventHub.canSpawnFX()) {
            pfx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_grimstroke/grimstroke_soulchain.vpcf",
                ParticleAttachment.POINT_FOLLOW,
                target,
            );
            ParticleManager.SetParticleControlEnt(
                pfx,
                0,
                target,
                ParticleAttachment.POINT_FOLLOW,
                "attach_hitloc",
                target.GetAbsOrigin(),
                true,
            );
            ParticleManager.SetParticleControlEnt(
                pfx,
                1,
                partner,
                ParticleAttachment.POINT_FOLLOW,
                "attach_hitloc",
                partner.GetAbsOrigin(),
                true,
            );
        }
        state.soulChainLinks.push({
            caster,
            ab,
            unitA: target,
            unitB: partner,
            latchRad,
            expiresAt: GameRules.GetGameTime() + dur,
            pfx,
        });
        GZ.syncThinkInterval();
    },

    stepSoulChainLinks(now: number): void {
        for (let i = state.soulChainLinks.length - 1; i >= 0; i--) {
            const l = state.soulChainLinks[i];
            if (
                now > l.expiresAt ||
                l.unitA.IsNull() ||
                l.unitB.IsNull() ||
                !l.unitA.IsAlive() ||
                !l.unitB.IsAlive() ||
                !UnitEventHub.isValidCombatTarget(l.unitA) ||
                !UnitEventHub.isValidCombatTarget(l.unitB)
            ) {
                if (l.pfx !== undefined) {
                    UnitEventHub.destroyFX(l.pfx, false);
                    l.pfx = undefined;
                }
                table.remove(state.soulChainLinks, i + 1);
                continue;
            }
            const pa = l.unitA.GetAbsOrigin();
            const pb = l.unitB.GetAbsOrigin();
            const dx = pb.x - pa.x;
            const dy = pb.y - pa.y;
            const dist = mathSqrt(dx * dx + dy * dy);
            if (dist > l.latchRad && dist > 1) {
                const pull = (dist - l.latchRad) * 0.5;
                const nx = dx / dist;
                const ny = dy / dist;
                UnitEventHub.displaceUnitAirSafe(l.unitA, Vector(pa.x + nx * pull, pa.y + ny * pull, pa.z));
                UnitEventHub.displaceUnitAirSafe(l.unitB, Vector(pb.x - nx * pull, pb.y - ny * pull, pb.z));
            }
        }
    },

    tryMirrorSoulChainCast(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC): void {
        if (target.IsNull()) return;
        const abName = ab.GetAbilityName();
        if (H.soulChainMirrorBlocked[abName]) return;
        const beh = getSafeBehaviorBits(ab);
        if ((beh & AbilityBehavior.UNIT_TARGET) === 0 || (beh & AbilityBehavior.CHANNELLED) !== 0) {
            return;
        }
        const cTeam = caster.GetTeamNumber();
        for (let i = 0; i < state.soulChainLinks.length; i++) {
            const l = state.soulChainLinks[i];
            if (l.caster.IsNull() || l.caster.GetTeamNumber() !== cTeam) continue;
            const other = target === l.unitA ? l.unitB : target === l.unitB ? l.unitA : undefined;
            if (other === undefined || other.IsNull() || !other.IsAlive() || other.IsInvulnerable()) continue;
            if (other.GetTeamNumber() === cTeam) continue;
            state.inSoulChainMirror = true;
            const prevTgt = caster.GetCursorCastTarget();
            const prevPos = caster.GetCursorPosition();
            caster.SetCursorCastTarget(other);
            caster.SetCursorPosition(other.GetAbsOrigin());
            pcall(() => ab.OnSpellStart());
            if (prevTgt !== undefined && !prevTgt.IsNull()) {
                caster.SetCursorCastTarget(prevTgt);
            }
            caster.SetCursorPosition(prevPos);
            state.inSoulChainMirror = false;
            return;
        }
    },

    handleRazorStaticLink(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void {
        if (
            target === undefined ||
            target.IsNull() ||
            !target.IsAlive() ||
            target.IsInvulnerable() ||
            target.GetTeamNumber() === caster.GetTeamNumber()
        ) {
            return;
        }
        // Overhaul-active casters own Storm Conduit (`modifier_ot_oh_razor_storm_conduit`) directly;
        // skip legacy 4 Hz static link attack drain & duplicate tether beam to avoid conflicting debuffs.
        if (caster.HasModifier("modifier_ot_oh_razor_static_lifedrain_hook")) {
            return;
        }
        const lv = mathMax(1, ab.GetLevel());
        const drainLength = mathMax(1.0, H.svPos(ab, "drain_length", 10.0));
        const tuning = H.srvRequire<typeof import("./abilities/ot_overhaul_common")>("units.abilities.ot_overhaul_common");
        // Zero native drain prevents the caster gaining attack. Keep the target-only
        // reduction on non-overhaul units (real heroes and creature fallback).
        if (!target.IsRealHero() && !isHeroTargetEligible(target)) return;
        const nativeLink = target.HasModifier("modifier_razor_static_link_debuff");
        const casterIdx = uEntIdx(caster);
        const targetIdx = uEntIdx(target);
        for (let i = state.staticLinkEntries.length - 1; i >= 0; i--) {
            const prev = state.staticLinkEntries[i];
            if (prev.casterIdx === casterIdx && prev.targetIdx === targetIdx) {
                prev.cancelled = true;
                if (prev.pfx !== undefined) {
                    UnitEventHub.destroyFX(prev.pfx, false);
                    prev.pfx = undefined;
                }
                table.remove(state.staticLinkEntries, i + 1);
            }
        }
        const prevDeb = target.FindModifierByName("mod_ot_u_static_link_debuff");
        if (prevDeb !== undefined && !prevDeb.IsNull()) {
            const prevCaster = prevDeb.GetCaster();
            if (prevCaster === undefined || prevCaster.IsNull() || uEntIdx(prevCaster) === casterIdx) {
                prevDeb.Destroy();
            }
        }

        const drainRate = tuning.getOverhaulVal(ab, "razor_static_lifedrain", "drain_attack", lv);
        const drainDur = mathMax(drainLength, H.svPos(ab, "drain_duration", 10 + 2 * lv));
        const rawCastRange = ab.GetCastRange(target.GetAbsOrigin(), target);
        const castRange = rawCastRange > 0 ? rawCastRange : 550;
        const rangeBuffer = H.svPos(ab, "drain_range_buffer", 250);
        const breakRangeSq = (castRange + rangeBuffer) * (castRange + rangeBuffer);

        let pfx: ParticleID | undefined;
        if (!nativeLink && UnitEventHub.canSpawnFX()) {
            pfx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_razor/razor_static_link.vpcf",
                ParticleAttachment.POINT_FOLLOW,
                caster,
            );
            const cHasStatic =
                typeof caster.ScriptLookupAttachment === "function" && caster.ScriptLookupAttachment("attach_static") > 0;
            const cHasAtk =
                !cHasStatic &&
                typeof caster.ScriptLookupAttachment === "function" &&
                caster.ScriptLookupAttachment("attach_attack1") > 0;
            const tHasHitloc =
                typeof target.ScriptLookupAttachment === "function" && target.ScriptLookupAttachment("attach_hitloc") > 0;
            ParticleManager.SetParticleControlEnt(
                pfx,
                0,
                caster,
                cHasStatic || cHasAtk ? ParticleAttachment.POINT_FOLLOW : ParticleAttachment.ABSORIGIN_FOLLOW,
                cHasStatic ? "attach_static" : cHasAtk ? "attach_attack1" : "",
                caster.GetAbsOrigin(),
                true,
            );
            ParticleManager.SetParticleControlEnt(
                pfx,
                1,
                target,
                tHasHitloc ? ParticleAttachment.POINT_FOLLOW : ParticleAttachment.ABSORIGIN_FOLLOW,
                tHasHitloc ? "attach_hitloc" : "",
                target.GetAbsOrigin(),
                true,
            );
        }

        const now = GameRules.GetGameTime();
        const dt = 0.25;
        const linkEntry: StaticLinkEntry = {
            caster,
            target,
            ab,
            casterIdx,
            targetIdx,
            nativeLink,
            drainLength,
            drainRate,
            breakRangeSq,
            linkExpireAt: now + drainDur,
            elapsed: 0,
            nextTickAt: now + dt,
            pfx,
            cancelled: false,
        };
        state.staticLinkEntries.push(linkEntry);
        GZ.syncThinkInterval();
    },

    cleanupStaticLinkEntry(linkEntry: StaticLinkEntry): void {
        linkEntry.cancelled = true;
        if (linkEntry.pfx !== undefined) {
            UnitEventHub.destroyFX(linkEntry.pfx, false);
            linkEntry.pfx = undefined;
        }
    },

    cleanupStaticLinksForUnitIdx(idx: number): void {
        if (idx < 0 || state.staticLinkEntries.length <= 0) {
            return;
        }
        for (let i = state.staticLinkEntries.length - 1; i >= 0; i--) {
            const sl = state.staticLinkEntries[i];
            if (sl.casterIdx === idx || sl.targetIdx === idx) {
                CW.cleanupStaticLinkEntry(sl);
                table.remove(state.staticLinkEntries, i + 1);
            }
        }
    },

    stepStaticLinks(now: number): void {
        const dt = 0.25;
        for (let i = state.staticLinkEntries.length - 1; i >= 0; i--) {
            const sl = state.staticLinkEntries[i];
            const caster = sl.caster;
            const target = sl.target;
            const ab = sl.ab;
            if (
                sl.cancelled ||
                caster === undefined ||
                caster.IsNull() ||
                !caster.IsAlive() ||
                target === undefined ||
                target.IsNull() ||
                !target.IsAlive() ||
                (sl.nativeLink && !target.HasModifier("modifier_razor_static_link_debuff")) ||
                ab === undefined ||
                ab.IsNull() ||
                !UnitEventHub.isUnitInActiveCombat(caster) ||
                !UnitEventHub.isValidCombatTarget(target) ||
                target.IsInvulnerable() ||
                target.IsOutOfGame()
            ) {
                CW.cleanupStaticLinkEntry(sl);
                table.remove(state.staticLinkEntries, i + 1);
                continue;
            }
            const cp = caster.GetAbsOrigin();
            const tp = target.GetAbsOrigin();
            const dx = tp.x - cp.x;
            const dy = tp.y - cp.y;
            if (dx * dx + dy * dy > sl.breakRangeSq) {
                CW.cleanupStaticLinkEntry(sl);
                table.remove(state.staticLinkEntries, i + 1);
                continue;
            }
            if (now < sl.nextTickAt) {
                continue;
            }
            sl.nextTickAt = now + dt;
            const before = sl.elapsed;
            sl.elapsed = mathMin(sl.drainLength, sl.elapsed + dt);
            const step = sl.drainRate * sl.elapsed - sl.drainRate * before;
            if (step > 0) {
                const remDur = mathMax(0.5, sl.linkExpireAt - now);
                let deb = target.FindModifierByName("mod_ot_u_static_link_debuff");
                if (deb === undefined || deb.IsNull()) {
                    deb = target.AddNewModifier(caster, ab, "mod_ot_u_static_link_debuff", {
                        duration: remDur,
                    });
                }
                if (deb !== undefined && !deb.IsNull()) {
                    const balance = deb as UnitAmountModifier;
                    balance.setAmount(balance.amount + step);
                }
            }
            if (sl.elapsed >= sl.drainLength) {
                CW.cleanupStaticLinkEntry(sl);
                table.remove(state.staticLinkEntries, i + 1);
            }
        }
    },

    handleSkywrathAncientSeal(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void {
        if (
            target === undefined ||
            target.IsNull() ||
            !target.IsAlive() ||
            target.IsRealHero() ||
            target.IsMagicImmune() ||
            !isHeroTargetEligible(target)
        ) {
            return;
        }
        const lv = mathMax(1, ab.GetLevel());
        const dur = mathMax(2.0, H.svPos(ab, "seal_duration", 2.5 + 0.5 * lv));
        const resistDebuff = mathMax(15, mathAbs(H.svNz(ab, "resist_debuff", 20 + 10 * lv)));
        const hadNativeSeal = target.HasModifier("modifier_skywrath_mage_ancient_seal");
        const mrReader = target as unknown as { Script_GetMagicalArmorValue(inflictor?: object): number };
        const mrBefore = mrReader.Script_GetMagicalArmorValue(ab) ?? BALANCE.combat.numericRules.baseMagicResistancePct / 100;
        if (!hadNativeSeal) {
            target.AddNewModifier(caster, ab, "modifier_skywrath_mage_ancient_seal", { duration: dur });
        }
        if (!target.HasModifier("modifier_skywrath_mage_ancient_seal")) {
            target.AddNewModifier(caster, ab, "modifier_silence", { duration: dur });
        }
        const mrAfter = mrReader.Script_GetMagicalArmorValue(ab) ?? BALANCE.combat.numericRules.baseMagicResistancePct / 100;
        const baseMr = (target.GetBaseMagicalResistanceValue?.() ?? BALANCE.combat.numericRules.baseMagicResistancePct) * 0.01;
        const needsSupplementalMr = hadNativeSeal
            ? mrAfter >= baseMr - 0.05
            : mrBefore - mrAfter < resistDebuff * 0.005;
        if (needsSupplementalMr) {
            const tIdx = uEntIdx(target);
            if (tIdx >= 0) {
                state.ancientSealMrByVictim[tIdx] = {
                    expiresAt: GameRules.GetGameTime() + dur,
                    resistDebuff,
                };
            }
        }
    },

    trackSpawnedNetherWard(caster: CDOTA_BaseNPC): void {
        const casterIdx = uEntIdx(caster);
        caster.SetContextThink(
            CW.nextThinkTag("OtTrackNetherWard"),
            () => {
                if (caster.IsNull()) return undefined;
                const wards = FindUnitsInRadius(
                    caster.GetTeamNumber(),
                    caster.GetAbsOrigin(),
                    undefined,
                    1400,
                    UnitTargetTeam.FRIENDLY,
                    UnitTargetType.OTHER + UnitTargetType.BASIC,
                    UnitTargetFlags.INVULNERABLE,
                    FindOrder.CLOSEST,
                    false,
                );
                const rtHost = getRuntimeHost() as
                    | (ReturnType<typeof getRuntimeHost> & { pushSpawnedEnemyUnique?: (u: CDOTA_BaseNPC) => void })
                    | undefined;
                for (let i = 0; i < wards.length; i++) {
                    const w = wards[i];
                    if (
                        w !== undefined &&
                        !w.IsNull() &&
                        w.IsAlive() &&
                        w.GetUnitName().indexOf("nether_ward") >= 0 &&
                        state.activeNetherWards.indexOf(w) < 0
                    ) {
                        state.activeNetherWards.push(w);
                        const wIdx = uEntIdx(w);
                        if (wIdx >= 0 && casterIdx > 0) {
                            state.netherWardOwnerByEnt[wIdx] = casterIdx;
                        }
                        if (w.GetTeamNumber() === DotaTeam.BADGUYS && rtHost?.pushSpawnedEnemyUnique !== undefined) {
                            rtHost.pushSpawnedEnemyUnique(w);
                        }
                    }
                }
                return undefined;
            },
            0.06,
        );
    },

    cleanupBadguysNetherWardsOnDeath(deadUnit: CDOTA_BaseNPC): void {
        if (state.activeNetherWards.length <= 0 || deadUnit.GetTeamNumber() !== DotaTeam.BADGUYS) {
            return;
        }
        const deadIdx = uEntIdx(deadUnit);
        let allBossLeadersDead = false;
        if (
            isTrueLeaderOrBoss(deadUnit) ||
            hasEntFlag(deadUnit, UnitFlag.IS_ENEMY_LEADER | UnitFlag.IS_CAPTAIN)
        ) {
            const list = getRuntimeHost()?.getSpawnedEnemies();
            if (list !== undefined) {
                let anyLeaderAlive = false;
                for (let i = 0; i < list.length; i++) {
                    const e = list[i];
                    if (
                        e !== undefined &&
                        !e.IsNull() &&
                        e !== deadUnit &&
                        e.IsAlive() &&
                        e.GetTeamNumber() === DotaTeam.BADGUYS &&
                        !hasEntFlag(e, UnitFlag.BANISHED) &&
                        (isTrueLeaderOrBoss(e) ||
                            hasEntFlag(e, UnitFlag.IS_ENEMY_LEADER | UnitFlag.IS_CAPTAIN))
                    ) {
                        anyLeaderAlive = true;
                        break;
                    }
                }
                allBossLeadersDead = !anyLeaderAlive;
            }
        }
        for (let i = state.activeNetherWards.length - 1; i >= 0; i--) {
            const w = state.activeNetherWards[i];
            if (w === undefined || w.IsNull() || !w.IsAlive()) {
                table.remove(state.activeNetherWards, i + 1);
                continue;
            }
            if (w.GetTeamNumber() !== DotaTeam.BADGUYS) {
                continue;
            }
            const wIdx = uEntIdx(w);
            const recOwnerIdx = wIdx >= 0 ? state.netherWardOwnerByEnt[wIdx] : undefined;
            const entOwner = w.GetOwnerEntity() as CDOTA_BaseNPC | undefined;
            const ownerMatches =
                allBossLeadersDead ||
                (recOwnerIdx !== undefined && recOwnerIdx === deadIdx) ||
                entOwner === deadUnit ||
                (entOwner !== undefined && !entOwner.IsNull() && !entOwner.IsAlive());
            if (ownerMatches) {
                table.remove(state.activeNetherWards, i + 1);
                if (wIdx >= 0) {
                    state.netherWardOwnerByEnt[wIdx] = undefined;
                }
                safeRemoveManagedNpc(w);
            }
        }
    },

    handleProtectedCreepInstaKill(
        caster: CDOTA_BaseNPC | undefined,
        ab: CDOTABaseAbility,
        target: CDOTA_BaseNPC | undefined,
    ): void {
        if (caster === undefined || caster.IsNull() || target === undefined || target.IsNull() || !target.IsAlive()) {
            return;
        }
        const isProtected =
            hasEntFlag(
                target,
                UnitFlag.IS_CAPTAIN |
                    UnitFlag.IS_ENEMY_LEADER |
                    UnitFlag.PERSISTENT |
                    UnitFlag.IS_COMMANDER,
            ) ||
            (typeof target.IsAncient === "function" && target.IsAncient()) ||
            isHeroTargetEligible(target);
        if (!isProtected) {
            return;
        }

        caster.Interrupt();
        const lv = mathMax(1, ab.GetLevel());
        const abName = ab.GetAbilityName();
        const mc = readAbilityManaCost(ab);
        if (mc > 0 && caster.GetMana() >= mc) {
            caster.SpendMana(mc, ab);
        }
        const rawCd = ab.GetCooldown(-1);
        const effCd = ab.GetEffectiveCooldown(mathMax(0, lv - 1));
        ab.StartCooldown(mathMax(8.0, effCd > 0 ? effCd : rawCd));

        if (abName === "doom_bringer_devour") {
            const bonusGold = ab.GetSpecialValueFor("bonus_gold");
            HK.creditAbilityGold(caster, bonusGold, caster);
            UnitEventHub.playTintedFX(
                "particles/units/heroes/hero_doom_bringer/doom_bringer_devour.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                caster,
                caster.GetAbsOrigin(),
            );
            UnitEventHub.emitCombatSound("Hero_DoomBringer.Devour", caster);
        } else if (abName === "clinkz_death_pact") {
            const hpGain = HERO.protectedPactBase + HERO.protectedPactPerRank * lv;
            caster.Heal(hpGain, ab);
            const team = caster.GetTeamNumber();
            if (UnitEventHub.canSpawnCombatSummon(team)) {
                const sp = UnitEventHub.resolveAirSafeGroundPos(
                    (caster.GetAbsOrigin() + Vector(RandomFloat(-95, 95), RandomFloat(-95, 95), 0)) as Vector,
                    caster,
                );
                const skel = CreateUnitByName("npc_dota_clinkz_skeleton_archer", sp, true, caster, caster, team);
                if (skel !== undefined && !skel.IsNull()) {
                    skel.SetControllableByPlayer(caster.GetPlayerOwnerID(), false);
                    skel.AddNewModifier(caster, ab, "modifier_kill", { duration: 25.0 });
                    UnitEventHub.trackCombatSummon(skel, team);
                }
            }
            UnitEventHub.playTintedFX(
                "particles/units/heroes/hero_clinkz/clinkz_death_pact.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                caster,
                caster.GetAbsOrigin(),
            );
            UnitEventHub.emitCombatSound("Hero_Clinkz.DeathPact", caster);
        } else if (
            UnitEventHub.isUnitInActiveCombat(caster) &&
            target.GetTeamNumber() !== caster.GetTeamNumber()
        ) {
            UnitEventHub.dealSafeDamage(caster, target, ab, HERO.protectedCreepBase + HERO.protectedCreepPerRank * lv, DamageTypes.PURE);
        }
    },

    tryExecuteSoloSolarGuardian(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, rawPos: Vector): boolean {
        if (
            !IsServer() ||
            caster.IsNull() ||
            !caster.IsAlive() ||
            caster.IsStunned() ||
            caster.IsSilenced() ||
            caster.IsHexed() ||
            ab.IsNull() ||
            ab.GetLevel() <= 0 ||
            !ab.IsCooldownReady() ||
            !ab.IsFullyCastable()
        ) {
            return false;
        }
        if (!UnitEventHub.isUnitInActiveCombat(caster)) {
            return false;
        }
        const team = caster.GetTeamNumber();
        const allies = FindUnitsInRadius(
            team,
            caster.GetAbsOrigin(),
            undefined,
            FIND_UNITS_EVERYWHERE,
            UnitTargetTeam.FRIENDLY,
            UnitTargetType.HERO,
            UnitTargetFlags.NONE,
            FindOrder.ANY,
            false,
        );
        for (let i = 0; i < allies.length; i++) {
            const a = allies[i];
            if (
                a !== undefined &&
                !a.IsNull() &&
                a !== caster &&
                a.IsAlive() &&
                !a.IsIllusion() &&
                !hasEntFlag(
                    a,
                    UnitFlag.DEFEATED |
                        UnitFlag.BANISHED |
                        UnitFlag.OMG_PROXY,
                ) &&
                !H.hasAlliedStandbyModifier(a)
            ) {
                return false;
            }
        }

        const lv = mathMax(1, ab.GetLevel());
        const mc = readAbilityManaCost(ab);
        if (mc > 0 && caster.GetMana() >= mc) {
            caster.SpendMana(mc, ab);
        }
        const effCd = ab.GetEffectiveCooldown(mathMax(0, lv - 1));
        ab.StartCooldown(mathMax(10.0, effCd > 0 ? effCd : ab.GetCooldown(-1)));

        const landPos = UnitEventHub.resolveAirSafeGroundPos(rawPos, caster);
        const rad = mathMax(350, H.svPos(ab, "radius", 500));
        const pulseDmg = ab.GetSpecialValueFor("base_damage");
        const pulseHeal = ab.GetSpecialValueFor("base_heal");
        const landDmg = ab.GetSpecialValueFor("land_damage");
        const stunDur = mathMax(1.2, H.svPos(ab, "land_stun_duration", 1.5 + 0.25 * lv));

        if (UnitEventHub.canSpawnFX()) H.scheduleTransientFXDestroy(Telegraph.createSolarShelter(landPos, rad), 1.75);
        UnitEventHub.emitCombatSound("Hero_Dawnbreaker.Solar_Guardian.Channel", caster);
        UnitEventHub.notifySyntheticAbilityFullyCast(caster, ab, undefined);

        const pulseCredit = new HealCredit();
        let pulsesDone = 0;
        caster.SetContextThink(
            CW.nextThinkTag("OtSoloSolarGuardian"),
            () => {
                if (
                    caster.IsNull() ||
                    !caster.IsAlive() ||
                    ab.IsNull() ||
                    !UnitEventHub.isUnitInActiveCombat(caster)
                ) {
                    return undefined;
                }
                pulsesDone += 1;
                if (pulsesDone <= 3) {
                    const foes = findUnits(
                        caster,
                        landPos,
                        rad,
                        UnitTargetTeam.ENEMY,
                        UnitTargetType.HERO + UnitTargetType.BASIC,
                    );
                    for (let i = 0; i < foes.length; i++) {
                        UnitEventHub.dealSafeDamage(caster, foes[i], ab, pulseDmg, DamageTypes.MAGICAL);
                    }
                    pulseCredit.heal(caster, pulseHeal, ab);
                    return pulsesDone < 3 ? 0.5 : 0.2;
                }
                UnitEventHub.displaceUnitAirSafe(caster, landPos);
                const foes = findUnits(
                    caster,
                    landPos,
                    rad,
                    UnitTargetTeam.ENEMY,
                    UnitTargetType.HERO + UnitTargetType.BASIC,
                );
                for (let i = 0; i < foes.length; i++) {
                    const e = foes[i];
                    if (e.IsAlive() && !e.IsMagicImmune()) {
                        UnitEventHub.dealSafeDamage(caster, e, ab, landDmg, DamageTypes.MAGICAL);
                        e.AddNewModifier(caster, ab, "modifier_stunned", { duration: stunDur });
                    }
                }
                UnitEventHub.playTintedFX(
                    "particles/units/heroes/hero_dawnbreaker/dawnbreaker_solar_guardian_landing.vpcf",
                    ParticleAttachment.WORLDORIGIN,
                    undefined,
                    landPos,
                    undefined,
                    rad,
                );
                UnitEventHub.emitCombatSound("Hero_Dawnbreaker.Solar_Guardian.Impact", caster);
                return undefined;
            },
            0.5,
        );
        return true;
    },
};

const FN = {
    creatureWrapperDispatch: {
        legion_commander_duel: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void => {
            if (hasEntFlag(caster, UnitFlag.OMG_PROXY) || hasEntFlag(target, UnitFlag.OMG_PROXY)) {
                if (caster.HasModifier("modifier_legion_commander_duel")) {
                    caster.RemoveModifierByName("modifier_legion_commander_duel");
                }
                if (target !== undefined && !target.IsNull() && target.HasModifier("modifier_legion_commander_duel")) {
                    target.RemoveModifierByName("modifier_legion_commander_duel");
                }
                return;
            }
            if (caster.HasModifier("modifier_legion_commander_duel")) {
                globalRef.__otMarkNativeDuelCasterWindow?.(uEntIdx(caster), GameRules.GetGameTime() + 12.0);
            }
            if (
                caster.HasModifier("modifier_ot_omg_casting_core") ||
                target === undefined ||
                target.IsNull() ||
                !target.IsAlive() ||
                !isHeroTargetEligible(target) ||
                !UnitEventHub.isValidCombatTarget(target, false) ||
                (caster.IsRealHero() && target.IsRealHero()) ||
                target.HasModifier("modifier_legion_commander_duel") ||
                target.HasModifier("mod_ot_u_creature_duel")
            ) {
                return;
            }
            const lv = mathMax(1, ab.GetLevel());
            UnitEventHub.startUniversalDuel(caster, target, ab, "mod_ot_u_creature_duel", 3.25 + 0.75 * lv, HERO.duelRestorePerRank * lv);
        },
        necrolyte_reapers_scythe: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void => {
            if (caster.HasModifier("modifier_ot_omg_casting_core")) {
                return;
            }
            if (
                target === undefined ||
                target.IsNull() ||
                !target.IsAlive() ||
                target.IsRealHero() ||
                !isHeroTargetEligible(target) ||
                target.HasModifier("modifier_necrolyte_reapers_scythe") ||
                target.HasModifier("modifier_ot_universal_reapers_scythe")
            ) {
                return;
            }
            const lv = mathMax(1, ab.GetLevel());
            UnitEventHub.applyUniversalReapersScythe(caster, target, ab, 0.45 + 0.15 * lv, true);
        },
        axe_culling_blade: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void => {
            if (target === undefined || target.IsNull() || !isHeroTargetEligible(target)) {
                return;
            }
            const tgtIsPersistent = hasEntFlag(target, UnitFlag.PERSISTENT | UnitFlag.IS_COMMANDER);
            if ((caster.HasModifier("modifier_ot_omg_casting_core") && !tgtIsPersistent) || (target.IsRealHero() && !tgtIsPersistent)) {
                return;
            }
            UnitEventHub.executeUniversalCullingBlade(caster, target, ab);
        },
        zuus_thundergods_wrath: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility): void => {
            const rawDmg = ab.GetSpecialValueFor("damage");
            const dmg = rawDmg > 0 ? rawDmg : readAbilityDamage(ab);
            const enemies = findUnits(
                caster,
                caster.GetAbsOrigin(),
                6500,
                UnitTargetTeam.ENEMY,
                UnitTargetType.BASIC,
                FindOrder.CLOSEST,
            );
            let hits = 0;
            for (let i = 0; i < enemies.length && hits < 16; i++) {
                const e = enemies[i];
                if (!e.IsRealHero() && e.IsAlive() && isHeroTargetEligible(e)) {
                    hits += 1;
                    const org = e.GetAbsOrigin();
                    UnitEventHub.dealSafeDamage(caster, e, ab, dmg, DamageTypes.MAGICAL);
                    if (UnitEventHub.canSpawnFX()) {
                        const pfx = ParticleManager.CreateParticle(
                            "particles/units/heroes/hero_zuus/zuus_thundergods_wrath_impact.vpcf",
                            ParticleAttachment.ABSORIGIN_FOLLOW,
                            e,
                        );
                        ParticleManager.SetParticleControl(pfx, 0, org);
                        ParticleManager.SetParticleControl(pfx, 1, Vector(org.x, org.y, org.z + 900));
                        H.scheduleTransientFXDestroy(pfx, 1.6);
                    }
                }
            }
        },
        silencer_global_silence: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility): void => {
            const lv = mathMax(1, ab.GetLevel());
            const rawDur = ab.GetDuration();
            const dur = rawDur > 0 ? rawDur : H.svPos(ab, "AbilityDuration", 3.0 + 1.0 * lv);
            const enemies = findUnits(caster, caster.GetAbsOrigin(), 3500, UnitTargetTeam.ENEMY);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (!e.IsRealHero() && !e.HasModifier("modifier_silencer_global_silence")) {
                    e.AddNewModifier(caster, ab, "modifier_silence", { duration: dur });
                }
            }
        },
        puck_dream_coil: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility): void => {
            const lv = mathMax(1, ab.GetLevel());
            const pt = GetGroundPosition(ab.GetCursorPosition(), caster);
            const rad = mathMax(375, H.svPos(ab, "coil_radius", 375));
            const dur = mathMax(4.5, H.svPos(ab, "coil_duration", 5.0));
            const initDmg = mathMax(HERO.coilInitialMinimum, ab.GetSpecialValueFor("coil_initial_damage"));
            const brkDmg = mathMax(HERO.coilBreakMinimum, ab.GetSpecialValueFor("coil_break_damage"));
            const brkStun = mathMax(1.2, H.svPos(ab, "coil_stun_duration", 1.2 + 0.3 * lv));
            const enemies = findUnits(caster, pt, rad, UnitTargetTeam.ENEMY);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (!e.IsRealHero() && e.IsAlive()) {
                    UnitEventHub.dealSafeDamage(caster, e, ab, initDmg, DamageTypes.MAGICAL);
                    e.AddNewModifier(caster, ab, "modifier_stunned", { duration: 0.5 });
                    const cm = e.AddNewModifier(caster, ab, "mod_ot_u_dream_coil_creature", {
                        duration: dur,
                    }) as mod_ot_u_dream_coil_creature | undefined;
                    if (cm !== undefined && !cm.IsNull()) {
                        cm.configureCoil(pt, rad + 225, brkDmg, brkStun);
                    }
                }
            }
        },
        slark_pounce: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility): void => {
            CW.handleSlarkPounce(caster, ab);
        },
        mars_spear: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void => {
            state.hasTrackedSniperOrMars = true;
            CW.handleMarsSpear(caster, ab, target);
        },
        magnataur_skewer: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility): void => {
            CW.handleMagnusSkewer(caster, ab);
        },
        spectre_haunt: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void => {
            CW.handleSpectreHaunt(caster, ab, target);
        },
        spectre_haunt_single: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void => {
            CW.handleSpectreHaunt(caster, ab, target);
        },
        spectre_shadow_step: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void => {
            CW.handleSpectreHaunt(caster, ab, target);
        },
        terrorblade_reflection: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility): void => {
            CW.handleTerrorbladeReflection(caster, ab);
        },
        obsidian_destroyer_sanity_eclipse: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void => {
            CW.handleSanityEclipse(caster, ab, target);
        },
        witch_doctor_maledict: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void => {
            CW.handleMaledict(caster, ab, target);
        },
        grimstroke_soul_chain: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void => {
            CW.handleGrimstrokeSoulChain(caster, ab, target);
        },
        skywrath_mage_ancient_seal: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void => {
            CW.handleSkywrathAncientSeal(caster, ab, target);
        },
        razor_static_link: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void => {
            CW.handleRazorStaticLink(caster, ab, target);
        },
        pugna_nether_ward: (caster: CDOTA_BaseNPC): void => {
            CW.trackSpawnedNetherWard(caster);
        },
        sniper_assassinate: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void => {
            state.hasTrackedSniperOrMars = true;
            const tIdx = uEntIdx(target);
            if (tIdx >= 0) {
                state.assassinateHitByVictim[tIdx] = { at: GameRules.GetGameTime(), caster, ab };
            }
        },
        enchantress_enchant: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void => {
            HK.revertEncounterMindControl(caster, ab, target);
        },
        life_stealer_control: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined): void => {
            HK.revertEncounterMindControl(caster, ab, target);
        },
    } as Record<
        string,
        ((caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined) => void) | undefined
    >,

    executeStockHeroCreatureWrapper(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility,
        target: CDOTA_BaseNPC | undefined,
    ): void {
        const handler = FN.creatureWrapperDispatch[ab.GetAbilityName()];
        if (handler !== undefined) {
            handler(caster, ab, target);
        }
    },

    emitCombatSoundImpl(
        soundName: string,
        emitter: CDOTA_BaseNPC | undefined,
        minIntervalSec = 0.08,
        maxPerTick = 4,
    ): boolean {
        if (!IsServer() || emitter === undefined || emitter.IsNull() || soundName === "") {
            return false;
        }
        const now = GameRules.GetGameTime();
        if (now !== state.soundTickTime) {
            state.soundTickTime = now;
            state.soundTickCount = 0;
        }
        const lastAt = state.soundLastAt[soundName] ?? -10;
        if (state.soundTickCount >= maxPerTick || now - lastAt < minIntervalSec) {
            if (PerfTrace.perfFlags.enabled) {
                PerfTrace.recordSoundSuppressed();
            }
            return false;
        }
        state.soundTickCount += 1;
        state.soundLastAt[soundName] = now;
        EmitSoundOn(soundName, emitter);
        return true;
    },

    handleFunnelAbilityExecuted(params: ModifierAbilityEvent): void {
        const t0 = PerfTrace.perfFlags.enabled ? PerfTrace.perfNowMs() : 0;
        const ab = params.ability;
        if (ab !== undefined && !ab.IsNull()) {
            const abName = ab.GetAbilityName();
            if (abName === "axe_culling_blade") {
                HK.preInterceptCullingBladeOnPersistent(params.unit, ab, params.target);
            } else if (
                abName === "clinkz_death_pact" ||
                abName === "doom_bringer_devour" ||
                abName === "enigma_demonic_conversion" ||
                abName === "night_stalker_hunter_in_the_night" ||
                abName === "night_stalker_midnight_feast" ||
                abName === "item_hand_of_midas"
            ) {
                HK.preInterceptProtectedCreepInstaKill(params.unit, ab, params.target);
            }
        }
        if (PerfTrace.perfFlags.enabled) {
            PerfTrace.recordEventHub(PerfTrace.perfNowMs() - t0);
        }
    },

    handleAttackLandedInner(params: ModifierAttackEvent): void {
        const att = params.attacker;
        if (att === undefined || att.IsNull()) {
            return;
        }
        const attIdx = uEntIdx(att);
        if (attIdx < 0) {
            return;
        }
        const tgt = params.target;
        const tgtIdx = tgt !== undefined && !tgt.IsNull() ? uEntIdx(tgt) : -1;
        const arr = state.srcSubs[attIdx]?.ON_ATTACK_LANDED;
        const tgtArr = tgtIdx >= 0 ? state.tgtSubs[tgtIdx]?.ON_ATTACK_LANDED : undefined;
        const hasSrcSubs = arr !== undefined && arr.length > 0;
        const hasTgtSubs = tgtArr !== undefined && tgtArr.length > 0;

        const kit = UnitStateSoA.attackBridge[attIdx];
        const needsAttackBridge =
            kit === undefined ||
            kit.body !== att ||
            kit.revision !== UnitStateSoA.buildRevision[attIdx] ||
            kit.dynamic ||
            kit.jingu !== undefined ||
            kit.jinada !== undefined ||
            state.essenceShiftByAttacker[attIdx] !== undefined;
        if (!needsAttackBridge && !hasSrcSubs && !hasTgtSubs) {
            return;
        }

        const attInCombat = UnitEventHub.isUnitInActiveCombatFast(att, attIdx, false);
        if (
            needsAttackBridge &&
            attInCombat &&
            tgt !== undefined &&
            tgtIdx >= 0 &&
            tgt.IsAlive() &&
            att.GetTeamNumber() !== tgt.GetTeamNumber() &&
            !tgt.IsRealHero() &&
            isHeroTargetEligible(tgt, tgtIdx)
        ) {
            HK.runStockHeroAttackLandedBridges(att, attIdx, tgt, tgtIdx);
        }
        const tgtLive = tgt !== undefined && tgtIdx >= 0 && !tgt.IsNull();
        const deliverSource = hasSrcSubs && attInCombat;
        const deliverTarget =
            hasTgtSubs &&
            tgtLive &&
            UnitEventHub.isUnitInActiveCombatFast(tgt!, tgtIdx, false);
        if (!deliverSource && !deliverTarget) {
            return;
        }
        if (tgtLive && !UnitEventHub.isValidCombatTargetFast(tgt!, tgtIdx, false)) {
            return;
        }
        if (deliverSource) {
            H.dispatchSubscribedArray(arr!, params, false);
        }
        if (deliverTarget) {
            H.dispatchSubscribedArray(tgtArr!, params);
        }
    },

    handleFunnelAttackLanded(params: ModifierAttackEvent): void {
        if (!PerfTrace.perfFlags.enabled) {
            FN.handleAttackLandedInner(params);
            return;
        }
        const t0 = PerfTrace.perfNowMs();
        FN.handleAttackLandedInner(params);
        PerfTrace.recordEventHub(PerfTrace.perfNowMs() - t0);
    },

    handleTakeDamageInner(params: ModifierInstanceEvent): void {
        const dmg = params.damage ?? 0;
        if (dmg <= 0) {
            const inf = params.inflictor;
            if (
                inf !== undefined &&
                (params.original_damage ?? dmg) > 0 &&
                OmgHooks.bypassDepth === 0 &&
                (globalRef.__otCombatActive === true || state.hitFunnelCombatActive) &&
                !UnitEventHub.isReflectOrHpLoss(params.damage_flags) &&
                !inf.IsNull() &&
                inf.GetAbilityName() === "silencer_glaives_of_wisdom"
            ) {
                const u = params.unit;
                const att = params.attacker;
                if (
                    u !== undefined &&
                    !u.IsNull() &&
                    att !== undefined &&
                    !att.IsNull() &&
                    !u.IsRealHero() &&
                    inf.GetCaster() === att
                ) {
                    const uIdx = uEntIdx(u);
                    if (uIdx >= 0 && isHeroTargetEligible(u, uIdx)) {
                        HK.handleGlaivesPveDamageBridge(att, u, inf);
                    }
                }
            }
            return;
        }
        if (UnitEventHub.isReflectOrHpLoss(params.damage_flags)) {
            return;
        }
        const u = params.unit;
        if (u === undefined || u.IsNull()) {
            return;
        }
        const idx = uEntIdx(u);
        if (idx < 0) {
            return;
        }
        const att = params.attacker;
        const attIdx = att !== undefined && !att.IsNull() ? uEntIdx(att) : -1;
        const active = globalRef.__otCombatActive === true || state.hitFunnelCombatActive;
        if (active) {
            if (OmgHooks.trackOverkill && OmgHooks.bypassDepth === 0 && params.inflictor !== undefined) {
                OmgHooks.onOverkillDamage?.(params);
            }
            if (
                OmgHooks.bypassDepth === 0 &&
                params.inflictor !== undefined &&
                !params.inflictor.IsNull() &&
                att !== undefined &&
                !att.IsNull() &&
                !u.IsRealHero() &&
                params.inflictor.GetCaster() === att &&
                params.inflictor.GetAbilityName() === "silencer_glaives_of_wisdom" &&
                isHeroTargetEligible(u, idx)
            ) {
                HK.handleGlaivesPveDamageBridge(att, u, params.inflictor);
            }
            if (state.hasTrackedSniperOrMars || state.visageEntries.length > 0) {
                HK.runStockHeroTakeDamageBridges(u, idx, att, params.inflictor, dmg);
            }
        }
        const lowDamage = dmg < UnitEventHub.damageEventThreshold;
        if (lowDamage && state.lowDamageListenerCount <= 0) {
            return;
        }
        const arr = state.tgtSubs[idx]?.ON_TAKEDAMAGE;
        const srcArr = attIdx >= 0 ? state.srcSubs[attIdx]?.ON_TAKEDAMAGE : undefined;
        const hasDmgSubs = arr !== undefined && arr.length > 0;
        const hasSrcSubs = srcArr !== undefined && srcArr.length > 0;
        if (!hasDmgSubs && !hasSrcSubs) {
            return;
        }
        if (lowDamage) {
            let anyLow = false;
            if (hasDmgSubs) {
                for (let i = 0; i < arr!.length; i++) {
                    if (arr![i].allowLowDamage === true) {
                        anyLow = true;
                        break;
                    }
                }
            }
            if (!anyLow && hasSrcSubs) {
                for (let i = 0; i < srcArr!.length; i++) {
                    if (srcArr![i].allowLowDamage === true) {
                        anyLow = true;
                        break;
                    }
                }
            }
            if (!anyLow) {
                return;
            }
        }
        const uAliveInCombat = UnitEventHub.isUnitInActiveCombatFast(u, idx, false);
        if (!uAliveInCombat && !(hasSrcSubs && UnitEventHub.isUnitInActiveCombatFast(u, idx, true))) {
            return;
        }
        if (hasDmgSubs && uAliveInCombat) {
            H.dispatchSubscribedArray(arr!, params, false, lowDamage);
        }
        if (hasSrcSubs && att !== undefined && attIdx >= 0 && !att.IsNull()) {
            const attInCombat = UnitEventHub.isUnitInActiveCombatFast(att, attIdx, false);
            if (attInCombat) {
                H.dispatchSubscribedArray(srcArr!, params, false, lowDamage);
            }
        }
    },

    handleFunnelTakeDamage(params: ModifierInstanceEvent): void {
        if (!PerfTrace.perfFlags.enabled) {
            FN.handleTakeDamageInner(params);
            return;
        }
        const t0 = PerfTrace.perfNowMs();
        FN.handleTakeDamageInner(params);
        PerfTrace.recordEventHub(PerfTrace.perfNowMs() - t0);
    },

    handleDeathInner(params: ModifierInstanceEvent): void {
        const u = params.unit;
        if (u === undefined || u.IsNull()) {
            return;
        }
        if (!u.IsAlive()) {
            const dIdx = uEntIdx(u);
            if (dIdx >= 0) {
                UnitStateSoA.lastDeathFrameTime[dIdx] = GameRules.GetGameTime();
            }
        }
        if (!UnitEventHub.isUnitInActiveCombat(u, true)) {
            if (!u.IsReincarnating()) {
                if (hasEntFlag(u, UnitFlag.PERSISTENT) && !hasEntFlag(u, UnitFlag.COSMETIC_PROP)) {
                    H.pruneDeadUnitSubs(u, true);
                } else {
                    UnitEventHub.clearUnit(u);
                }
            }
            return;
        }
        const idx = uEntIdx(u);
        if (idx >= 0) {
            H.dispatchList(state.tgtSubs, idx, "ON_DEATH", params);
        }

        H.dispatchAnyDeathSubs(u, params.attacker);

        HK.onHeroEligibleUnitDefeated(u, params.attacker, false);
        CW.cleanupBadguysNetherWardsOnDeath(u);
        if (idx >= 0) {
            CW.cleanupStaticLinksForUnitIdx(idx);
        }

        if (!u.IsReincarnating()) {
            if (hasEntFlag(u, UnitFlag.PERSISTENT) && !hasEntFlag(u, UnitFlag.COSMETIC_PROP)) {
                H.pruneDeadUnitSubs(u, true);
            } else {
                UnitEventHub.clearUnit(u);
            }
        }
    },

    handleFunnelDeath(params: ModifierInstanceEvent): void {
        if (!PerfTrace.perfFlags.enabled) {
            FN.handleDeathInner(params);
            return;
        }
        const t0 = PerfTrace.perfNowMs();
        FN.handleDeathInner(params);
        PerfTrace.recordEventHub(PerfTrace.perfNowMs() - t0);
    },

    handleAbilityFullyCastInner(params: ModifierAbilityEvent): void {
        const caster = params.unit;
        const ab = params.ability;
        if (caster === undefined || caster.IsNull() || ab === undefined || ab.IsNull() || ab.IsPassive()) {
            return;
        }
        const cIdx = uEntIdx(caster);
        if (cIdx >= 0 && (UnitStateSoA.cullingResetCdUntil[cIdx] ?? 0) > 0) {
            const resetUntil = UnitStateSoA.cullingResetCdUntil[cIdx]!;
            UnitStateSoA.cullingResetCdUntil[cIdx] = 0;
            if (GameRules.GetGameTime() <= resetUntil && ab.GetAbilityName() === "axe_culling_blade") {
                ab.EndCooldown();
            }
        }

        const casterInCombat = UnitEventHub.isUnitInActiveCombat(caster);
        if (cIdx >= 0) {
            const selfCastSubs = state.srcSubs[cIdx]?.ON_ABILITY_FULLY_CAST;
            if (selfCastSubs !== undefined && selfCastSubs.length > 0) {
                H.dispatchSubscribedArray(selfCastSubs, params, !casterInCombat);
            }
        }

        if (casterInCombat && state.hitFunnelCombatActive) {
            UnitEventHub.getIausCore()?.onAbilityFullyCastHazardObserved(caster, ab);
        }

        const castAbName = ab.GetAbilityName();
        if (
            castAbName === "lion_voodoo" ||
            castAbName === "shadow_shaman_voodoo" ||
            castAbName === "item_sheepstick"
        ) {
            const wakeHexTarget = (u: CDOTA_BaseNPC | undefined) => {
                if (u === undefined || u.IsNull()) return;
                const syncMod = u.FindModifierByName("modifier_ot_transform_cosmetic_sync") as
                    | (CDOTA_Buff & { wakeForTransform?: (graceSec?: number) => void })
                    | undefined;
                if (syncMod !== undefined && !syncMod.IsNull() && typeof syncMod.wakeForTransform === "function") {
                    syncMod.wakeForTransform(0.60);
                }
            };
            wakeHexTarget(params.target);
            if (castAbName === "lion_voodoo") {
                wakeHexTarget(getRuntimeHost()?.getCommander());
            }
        }

        if (ab.IsItem()) {
            if (
                (castAbName === "item_helm_of_the_dominator" ||
                    castAbName === "item_helm_of_the_dominator_2" ||
                    castAbName === "item_helm_of_the_overlord") &&
                casterInCombat
            ) {
                HK.revertEncounterMindControl(caster, ab, params.target);
            }
            return;
        }
        if (!casterInCombat) {
            return;
        }
        if (
            castAbName === "rubick_spell_steal" ||
            castAbName === "ot_rubick_spell_steal" ||
            castAbName === "morphling_replicate" ||
            castAbName === "ot_morphling_replicate" ||
            castAbName === "visage_soul_assumption"
        ) {
            HK.trackHeroPeriodicBridges(caster);
        }
        if (state.abilityCastObserver !== undefined) {
            state.abilityCastObserver(caster, ab);
        }
        FN.executeStockHeroCreatureWrapper(caster, ab, params.target);
        if (!caster.IsRealHero() && isHeroTargetEligible(caster, cIdx)) {
            HK.tryTriggerNetherWardZap(caster, ab);
        }
        if (state.soulChainLinks.length > 0 && params.target !== undefined && !state.inSoulChainMirror) {
            CW.tryMirrorSoulChainCast(caster, ab, params.target);
        }
        if (state.castSubs.length > 0) {
            HK.dispatchCastEchoSubs(caster, cIdx, ab, params.target);
        }
    },

    handleFunnelAbilityFullyCast(params: ModifierAbilityEvent): void {
        if (!PerfTrace.perfFlags.enabled) {
            FN.handleAbilityFullyCastInner(params);
            return;
        }
        const t0 = PerfTrace.perfNowMs();
        FN.handleAbilityFullyCastInner(params);
        PerfTrace.recordEventHub(PerfTrace.perfNowMs() - t0);
    },
};

export const UnitEventHub = {
    /** Additional short-lived, shared event listeners reuse the existing hub unit. */
    getEventHost(): CDOTA_BaseNPC | undefined {
        if (!IsServer()) return undefined;
        if (!state.dummyEnt || state.dummyEnt.IsNull() || !state.dummyEnt.IsAlive()) UnitEventHub.ensureInstalled();
        return state.dummyEnt;
    },
    damageEventThreshold: BALANCE.combat.damageEventThreshold,
    MAX_FX_PER_WINDOW: K.MAX_FX_PER_WINDOW,
    MAX_ACTIVE_ZONES: K.MAX_ACTIVE_ZONES,
    UNIT_CP_RULE_BY_VPCF: VfxRules.UNIT_CP_RULE_BY_VPCF,
    UNIT_LOOPING_TIMED_VPCFS: VfxRules.UNIT_LOOPING_TIMED_VPCFS,
    UNIT_DIRECTIONAL_VPCFS: VfxRules.UNIT_DIRECTIONAL_VPCFS,
    emitCombatSound: FN.emitCombatSoundImpl,
    setHitDamageFunnelCombatActive,
    scheduleTransientFXDestroy: H.scheduleTransientFXDestroy,

    notifySyntheticAbilityFullyCast(
        caster: CDOTA_BaseNPC | undefined,
        ability: CDOTABaseAbility | undefined,
        target?: CDOTA_BaseNPC,
        skipMod?: CDOTA_Buff,
    ): void {
        if (
            !IsServer() ||
            caster === undefined ||
            caster.IsNull() ||
            ability === undefined ||
            ability.IsNull() ||
            ability.IsItem()
        ) {
            return;
        }
        const cIdx = uEntIdx(caster);
        if (cIdx < 0) {
            return;
        }
        const casterInCombat = UnitEventHub.isUnitInActiveCombat(caster);
        const selfCastSubs = state.srcSubs[cIdx]?.ON_ABILITY_FULLY_CAST;
        if (selfCastSubs !== undefined && selfCastSubs.length > 0) {
            const evPayload = { unit: caster, ability, target, otSynthetic: true };
            H.dispatchSubscribedArray(selfCastSubs, evPayload, !casterInCombat, false, skipMod);
        }
        if (casterInCombat) {
            FN.executeStockHeroCreatureWrapper(caster, ability, target);
        }
        if (casterInCombat && state.castSubs.length > 0) {
            HK.dispatchCastEchoSubs(caster, cIdx, ability, target);
        }
    },

    getActiveTransientFXCount(): number {
        return state.activeFxCount;
    },

    releaseTransientFX(p: ParticleID | undefined, immediate = false): void {
        if (!IsServer() || p === undefined) {
            return;
        }
        const idx = state.fxSlotByPfx[p];
        if (idx !== undefined) H.retireTransientFX(idx, immediate);
    },

    setActiveArenaBounds(
        origin: Vector,
        halfExtentX = K.DEFAULT_ARENA_HALF_EXTENT,
        halfExtentY = K.DEFAULT_ARENA_HALF_EXTENT_Y,
    ): void {
        state.arenaOriginX = origin.x;
        state.arenaOriginY = origin.y;
        state.arenaOriginZ = origin.z;
        state.arenaHalfExtent = halfExtentX > 0 ? halfExtentX : K.DEFAULT_ARENA_HALF_EXTENT;
        state.arenaHalfExtentY = halfExtentY > 0 ? halfExtentY : K.DEFAULT_ARENA_HALF_EXTENT_Y;
        state.liveUnitsSampleAt = -10;
        state.burstFloorUnits = 0;
        state.burstFloorUntil = -10;
    },

    getActiveArenaBounds(): { x: number; y: number; z: number; halfExtent: number; halfExtentX: number; halfExtentY: number } {
        const hy = state.arenaHalfExtentY ?? K.DEFAULT_ARENA_HALF_EXTENT_Y;
        return {
            x: state.arenaOriginX,
            y: state.arenaOriginY,
            z: state.arenaOriginZ,
            halfExtent: state.arenaHalfExtent,
            halfExtentX: state.arenaHalfExtent,
            halfExtentY: hy,
        };
    },

    isUnitInActiveCombatFast(u: CDOTA_BaseNPC, eIdx: number, allowDead = false): boolean {
        if (eIdx < 0) {
            return false;
        }
        if (!allowDead && (hasUnitFlag(eIdx, UnitFlag.DEFEATED) || !u.IsAlive())) {
            return false;
        }
        if (hasUnitFlag(eIdx, UnitFlag.OMG_PROXY)) {
            const owner =
                (u.GetOwnerEntity() as CDOTA_BaseNPC | undefined) ??
                getRuntimeHost()?.getCommander();
            if (owner !== undefined && !owner.IsNull() && owner !== u) {
                return UnitEventHub.isUnitInActiveCombat(owner, allowDead);
            }
        }
        if (globalRef.__otCombatActive !== true && !state.hitFunnelCombatActive) {
            return false;
        }
        return !H.hasAlliedStandbyModifierFast(u, eIdx);
    },

    isUnitInActiveCombat(u: CDOTA_BaseNPC | undefined, allowDead = false): boolean {
        if (!IS_SRV || u === undefined || u.IsNull()) {
            return false;
        }
        return UnitEventHub.isUnitInActiveCombatFast(u, uEntIdx(u), allowDead);
    },

    isValidCombatTargetFast(u: CDOTA_BaseNPC, eIdx: number, _allowDummy = true): boolean {
        if (eIdx < 0 || !u.IsAlive() || hasUnitFlag(eIdx, UnitFlag.DEFEATED | UnitFlag.BANISHED)) {
            return false;
        }
        if (globalRef.__otCombatActive !== true && !state.hitFunnelCombatActive) {
            return false;
        }
        return !H.hasAlliedStandbyModifierFast(u, eIdx);
    },

    isValidCombatTarget(u: CDOTA_BaseNPC | undefined, allowDummy = true): boolean {
        if (!IS_SRV || u === undefined || u.IsNull()) {
            return false;
        }
        return UnitEventHub.isValidCombatTargetFast(u, uEntIdx(u), allowDummy);
    },

    isLoopingFX(fxPath: string | undefined, spec?: UnitVfxSpecFlags): boolean {
        if (spec !== undefined && spec.fxLoop === true) {
            return true;
        }
        return fxPath !== undefined && VfxRules.UNIT_LOOPING_TIMED_VPCFS[fxPath] === true;
    },

    isDirectionalFX(fxPath: string | undefined, spec?: UnitVfxSpecFlags): boolean {
        if (spec !== undefined && spec.fxDir === true) {
            return true;
        }
        return fxPath !== undefined && VfxRules.UNIT_DIRECTIONAL_VPCFS[fxPath] === true;
    },

    canSpawnFX(): boolean {
        if (!IsServer()) {
            return false;
        }
        const liveUnits = H.sampleTotalLiveCombatUnits();
        const maxActiveFx = liveUnits >= 140 ? 24 : 112;
        if (state.activeFxCount >= maxActiveFx) {
            return false;
        }
        const bucket = mathFloor(GameRules.GetGameTime() * 6.0);
        if (bucket !== state.fxWinTick) {
            state.fxWinTick = bucket;
            state.fxWinCount = 0;
        }
        const winCap = liveUnits >= 140 ? 4 : state.activeFxCount >= 48 ? 10 : K.MAX_FX_PER_WINDOW;
        if (state.fxWinCount >= winCap) {
            return false;
        }
        state.fxWinCount += 1;
        return true;
    },

    playTintedFX(
        fxPath: string | undefined,
        attachType?: ParticleAttachment,
        ent?: CDOTA_BaseNPC,
        pos?: Vector,
        cp15?: readonly [number, number, number],
        radius?: number,
        cpRuleOverride?: string,
    ): ParticleID | undefined {
        const p = H.createTintedFX(fxPath, attachType, ent, pos, cp15, radius, undefined, cpRuleOverride);
        if (p !== undefined) {
            H.scheduleTransientFXDestroy(p, UnitEventHub.isLoopingFX(fxPath) ? 0.85 : 2.15);
        }
        return p;
    },

    attachTintedFX(
        fxPath: string | undefined,
        attachType?: ParticleAttachment,
        ent?: CDOTA_BaseNPC,
        pos?: Vector,
        cp15?: readonly [number, number, number],
        radius?: number,
        width?: number,
        cpRuleOverride?: string,
    ): ParticleID | undefined {
        return H.createTintedFX(fxPath, attachType, ent, pos, cp15, radius, width, cpRuleOverride);
    },

    destroyFX(p: ParticleID | undefined, immediate = false): void {
        if (p === undefined) {
            return;
        }
        if (state.fxSlotByPfx[p as number] !== undefined) {
            UnitEventHub.releaseTransientFX(p, immediate);
            return;
        }
        ParticleManager.DestroyParticle(p, immediate === true);
        ParticleManager.ReleaseParticleIndex(p);
    },

    playTimedFX(
        fxPath: string | undefined,
        attachType?: ParticleAttachment,
        ent?: CDOTA_BaseNPC,
        pos?: Vector,
        cp15?: readonly [number, number, number],
        radius?: number,
        duration = 0.05,
        cpRuleOverride?: string,
    ): ParticleID | undefined {
        const p = H.createTintedFX(fxPath, attachType, ent, pos, cp15, radius, undefined, cpRuleOverride);
        if (p === undefined) {
            return undefined;
        }
        H.scheduleTransientFXDestroy(p, mathMin(18.0, mathMax(0.1, duration)));
        return p;
    },

    playAutoFX(
        fxPath: string | undefined,
        spec: UnitVfxSpecFlags | undefined,
        attachType: ParticleAttachment,
        ent: CDOTA_BaseNPC | undefined,
        pos: Vector,
        radius: number | undefined,
        loopDuration: number,
        forceTimed = false,
    ): ParticleID | undefined {
        if (forceTimed || UnitEventHub.isLoopingFX(fxPath, spec)) {
            return UnitEventHub.playTimedFX(fxPath, attachType, ent, pos, spec?.cp15, radius, loopDuration, spec?.cpRule);
        }
        return UnitEventHub.playTintedFX(fxPath, attachType, ent, pos, spec?.cp15, radius, spec?.cpRule);
    },

    playDirectionalFX(
        fxPath: string | undefined,
        caster: CDOTA_BaseNPC | undefined,
        targetPos: Vector | undefined,
        cp15?: readonly [number, number, number],
        reach?: number,
        width?: number,
        cpRuleOverride?: string,
    ): ParticleID | undefined {
        if (caster === undefined || caster.IsNull()) {
            return undefined;
        }
        const origin = caster.GetAbsOrigin();
        let dir = targetPos !== undefined ? ((targetPos - origin) as Vector) : caster.GetForwardVector();
        dir.z = 0;
        if (dir.Length2D() < 1e-3) {
            dir = caster.GetForwardVector();
            dir.z = 0;
            dir = dir.Length2D() < 1e-3 ? Vector(1, 0, 0) : dir.Normalized();
        } else {
            dir = dir.Normalized();
        }
        const p = H.createTintedFX(
            fxPath,
            ParticleAttachment.ABSORIGIN_FOLLOW,
            caster,
            origin,
            cp15,
            reach,
            width,
            cpRuleOverride,
        );
        if (p !== undefined) {
            ParticleManager.SetParticleControlTransformForward(p, 0, origin, dir);
            H.scheduleTransientFXDestroy(p, UnitEventHub.isLoopingFX(fxPath) ? 0.85 : 2.15);
        }
        return p;
    },

    playAutoDirectionalFX(
        fxPath: string | undefined,
        spec: UnitVfxSpecFlags | undefined,
        caster: CDOTA_BaseNPC,
        dirTargetPos: Vector,
        reach: number,
        width: number,
        fallbackEnt: CDOTA_BaseNPC | undefined,
        fallbackPos: Vector,
        fallbackRadius?: number,
    ): ParticleID | undefined {
        if (fxPath !== undefined && fxPath !== "" && UnitEventHub.isDirectionalFX(fxPath, spec)) {
            return UnitEventHub.playDirectionalFX(fxPath, caster, dirTargetPos, spec?.cp15, reach, width, spec?.cpRule);
        }
        return UnitEventHub.playTintedFX(
            fxPath,
            ParticleAttachment.ABSORIGIN_FOLLOW,
            fallbackEnt,
            fallbackPos,
            spec?.cp15,
            fallbackRadius,
            spec?.cpRule,
        );
    },

    playPsiSpillFX(
        fxPath: string | undefined,
        primaryTarget: CDOTA_BaseNPC | undefined,
        spillVictim: CDOTA_BaseNPC | undefined,
        cp15?: readonly [number, number, number],
    ): ParticleID | undefined {
        if (
            state.activeFxCount >= 96 ||
            primaryTarget === undefined ||
            primaryTarget.IsNull() ||
            spillVictim === undefined ||
            spillVictim.IsNull() ||
            !UnitEventHub.canSpawnFX()
        ) {
            return undefined;
        }
        const effPath =
            fxPath !== undefined && fxPath !== ""
                ? fxPath
                : "particles/units/heroes/hero_templar_assassin/templar_assassin_psi_blade.vpcf";
        const p0HasHitloc = typeof primaryTarget.ScriptLookupAttachment === "function" && primaryTarget.ScriptLookupAttachment("attach_hitloc") > 0;
        const p1HasHitloc = typeof spillVictim.ScriptLookupAttachment === "function" && spillVictim.ScriptLookupAttachment("attach_hitloc") > 0;
        const p = ParticleManager.CreateParticle(
            effPath,
            p0HasHitloc ? ParticleAttachment.POINT_FOLLOW : ParticleAttachment.ABSORIGIN_FOLLOW,
            primaryTarget,
        );
        const p0Fallback = (primaryTarget.GetAbsOrigin() + Vector(0, 0, 64)) as Vector;
        const p1Fallback = (spillVictim.GetAbsOrigin() + Vector(0, 0, 64)) as Vector;
        ParticleManager.SetParticleControlEnt(
            p,
            0,
            primaryTarget,
            p0HasHitloc ? ParticleAttachment.POINT_FOLLOW : ParticleAttachment.ABSORIGIN_FOLLOW,
            p0HasHitloc ? "attach_hitloc" : "",
            p0Fallback,
            true,
        );
        ParticleManager.SetParticleControlEnt(
            p,
            1,
            spillVictim,
            p1HasHitloc ? ParticleAttachment.POINT_FOLLOW : ParticleAttachment.ABSORIGIN_FOLLOW,
            p1HasHitloc ? "attach_hitloc" : "",
            p1Fallback,
            true,
        );
        if (cp15 !== undefined) {
            ParticleManager.SetParticleControl(p, 15, Vector(cp15[0], cp15[1], cp15[2]));
            ParticleManager.SetParticleControl(p, 16, Vector(1, 1, 1));
        }
        H.scheduleTransientFXDestroy(p, 0.75);
        return p;
    },

    clearAllTransientFX(): void {
        if (!IsServer()) {
            return;
        }
        while (state.activeFxCount > 0) H.retireTransientFX(state.activeFxCount - 1, false);
        state.fxWinTick = -1;
        state.fxWinCount = 0;
        state.soundLastAt = {};
        state.soundTickTime = -1;
        state.soundTickCount = 0;
        GZ.syncThinkInterval();
    },

    canSpawnCombatSummon(
        team: DotaTeam,
        cap: number = BALANCE.combat.summonLimits.maxCombatSummonsDefault,
    ): boolean {
        if (!IsServer() || cap <= 0) {
            return false;
        }
        if (H.sampleTotalLiveCombatUnits() > BALANCE.combat.summonLimits.liveUnitSummonCutoff) {
            return false;
        }
        const arr = state.summonsByTeam[team];
        if (arr === undefined) {
            return true;
        }
        for (let i = arr.length - 1; i >= 0; i--) {
            const su = arr[i];
            if (su === undefined || su.IsNull() || !su.IsAlive()) {
                table.remove(arr, i + 1);
            }
        }
        return arr.length < cap;
    },

    trackCombatSummon(unit: CDOTA_BaseNPC | undefined, team?: DotaTeam): void {
        if (!IsServer() || unit === undefined || unit.IsNull()) {
            return;
        }
        const effTeam = team ?? unit.GetTeamNumber();
        const arr = (state.summonsByTeam[effTeam] ??= []);
        arr.push(unit);
        const now = GameRules.GetGameTime();
        const baseLive =
            now < state.burstFloorUntil
                ? mathMax(state.cachedLiveUnits, state.burstFloorUnits)
                : state.cachedLiveUnits;
        state.burstFloorUnits = baseLive + 1;
        state.burstFloorUntil = now + 0.25;
        state.cachedLiveUnits = state.burstFloorUnits;
    },

    clearCombatSummons(): void {
        if (!IsServer()) {
            return;
        }
        const byTeam = state.summonsByTeam;
        state.summonsByTeam = {};
        state.liveUnitsSampleAt = -10;
        state.burstFloorUnits = 0;
        state.burstFloorUntil = -10;
        state.lastPersistentDefeatAt = {};
        for (const k in byTeam) {
            const arr = byTeam[tonumber(k) ?? 0];
            if (arr !== undefined) {
                for (let i = 0; i < arr.length; i++) {
                    const su = arr[i];
                    if (su !== undefined && !su.IsNull()) {
                        safeRemoveManagedNpc(su);
                    }
                }
            }
        }
    },

    getSampledLiveCombatUnits(): number {
        if (!IsServer()) {
            return 0;
        }
        return H.sampleTotalLiveCombatUnits();
    },

    resolveDamageType(dmgStr: string | undefined): DamageTypes {
        if (dmgStr === "PHYSICAL") {
            return DamageTypes.PHYSICAL;
        }
        if (dmgStr === "PURE") {
            return DamageTypes.PURE;
        }
        return DamageTypes.MAGICAL;
    },

    dealSafeDamage(
        attacker: CDOTA_BaseNPC | undefined,
        victim: CDOTA_BaseNPC | undefined,
        ability: CDOTABaseAbility | undefined,
        amount: number,
        dmgType?: DamageTypes,
        extraFlags?: DamageFlag,
    ): number {
        if (
            !IsServer() ||
            attacker === undefined ||
            attacker.IsNull() ||
            victim === undefined ||
            victim.IsNull() ||
            !victim.IsAlive() ||
            amount <= 0
        ) {
            return 0;
        }
        const ds = H.damageScratch;
        ds.victim = victim;
        ds.attacker = attacker;
        ds.ability = ability;
        ds.damage = amount;
        ds.damage_type = dmgType ?? DamageTypes.MAGICAL;
        ds.damage_flags = (extraFlags ?? DamageFlag.NONE) as DamageFlag;
        const dealt = ApplyDamage(ds);
        ds.victim = undefined as unknown as CDOTA_BaseNPC;
        ds.attacker = undefined as unknown as CDOTA_BaseNPC;
        ds.ability = undefined;
        return dealt;
    },

    executePersistentSafeLethalKill(
        victim: CDOTA_BaseNPC | undefined,
        attacker?: CDOTA_BaseNPC,
        ability?: CDOTABaseAbility,
    ): void {
        if (!IsServer() || victim === undefined || victim.IsNull() || !victim.IsAlive()) {
            return;
        }
        const vIdx = uEntIdx(victim);
        if (vIdx < 0 || hasUnitFlag(vIdx, UnitFlag.DEFEATED | UnitFlag.BANISHED)) {
            return;
        }
        const effAttacker = attacker !== undefined && !attacker.IsNull() ? attacker : victim;
        const effAb = ability !== undefined && !ability.IsNull() ? ability : undefined;
        const lethalDmg = mathMax(victim.GetMaxHealth(), victim.GetHealth()) * 4 + BALANCE.combat.combatAmounts.lethalDamageBuffer;
        const hadLethalSaveBefore = UnitEventHub.hasLethalProtection(victim);
        ApplyDamage({
            victim,
            attacker: effAttacker,
            ability: effAb,
            damage: lethalDmg,
            damage_type: DamageTypes.PURE,
            damage_flags: (DamageFlag.BYPASSES_INVULNERABILITY |
                DamageFlag.BYPASSES_PHYSICAL_BLOCK |
                DamageFlag.NO_SPELL_AMPLIFICATION |
                DamageFlag.NO_SPELL_LIFESTEAL) as DamageFlag,
        });
        if (
            !victim.IsNull() &&
            victim.IsAlive() &&
            !hasUnitFlag(vIdx, UnitFlag.PERSISTENT | UnitFlag.IS_COMMANDER) &&
            !hadLethalSaveBefore &&
            !UnitEventHub.hasLethalProtection(victim)
        ) {
            victim.Kill(effAb, effAttacker);
        }
    },

    getUnitAoESaturationWeight(u: CDOTA_BaseNPC | undefined): number {
        if (u === undefined || u.IsNull() || !u.IsAlive()) {
            return 0.0;
        }
        return 1.0;
    },

    sumAoESaturationWeight(victims: readonly CDOTA_BaseNPC[], excludeUnit?: CDOTA_BaseNPC): number {
        let weightedN = 0.0;
        const len = victims.length;
        for (let i = 0; i < len; i++) {
            const v = victims[i];
            if (v !== excludeUnit && v !== undefined && !v.IsNull() && v.IsAlive()) {
                weightedN += 1.0;
            }
        }
        return weightedN;
    },

    computeTierAoEMultiplier(
        _victim: CDOTA_BaseNPC | undefined,
        _weightedN: number,
        _fullKnee = 0,
        _minMult = 1.0,
    ): number {
        return 1.0;
    },

    dealTierWeightedAoEDamage(
        attacker: CDOTA_BaseNPC | undefined,
        victims: readonly CDOTA_BaseNPC[],
        ability: CDOTABaseAbility | undefined,
        baseAmount: number,
        dmgType?: DamageTypes,
        _fullKnee = 0,
        _minMult = 1.0,
        excludeUnit?: CDOTA_BaseNPC,
        extraFlags?: DamageFlag,
    ): number {
        if (!IsServer() || attacker === undefined || attacker.IsNull() || baseAmount <= 0) {
            return 0;
        }
        let totalDealt = 0;
        const len = victims.length;
        for (let i = 0; i < len; i++) {
            const v = victims[i];
            if (v !== excludeUnit && v !== undefined && !v.IsNull() && v.IsAlive()) {
                totalDealt += UnitEventHub.dealSafeDamage(
                    attacker,
                    v,
                    ability,
                    baseAmount,
                    dmgType,
                    extraFlags,
                );
            }
        }
        return totalDealt;
    },

    dealSpatialSplash(
        attacker: CDOTA_BaseNPC | undefined,
        center: Vector,
        radius: number,
        ability: CDOTABaseAbility | undefined,
        dmg: number,
        dmgType: DamageTypes,
        excludeUnit?: CDOTA_BaseNPC,
        fullKnee = 0,
        minMult = 1.0,
    ): number {
        if (!IsServer() || attacker === undefined || attacker.IsNull() || radius <= 0 || dmg <= 0) {
            return 0;
        }
        const enemies = GZ.findEnemies(attacker, center.x, center.y, center.z, radius);
        if (enemies.length <= 0) {
            return 0;
        }
        return UnitEventHub.dealTierWeightedAoEDamage(
            attacker,
            enemies,
            ability,
            dmg,
            dmgType,
            fullKnee,
            minMult,
            excludeUnit,
        );
    },

    resolveAirSafeGroundPos(rawDest: Vector, unit: CDOTA_BaseNPC | undefined, fallbackOrigin?: Vector): Vector {
        const ref = fallbackOrigin ?? (unit !== undefined && !unit.IsNull() ? unit.GetAbsOrigin() : rawDest);
        const halfY = state.arenaHalfExtentY ?? K.DEFAULT_ARENA_HALF_EXTENT_Y;
        const minX = state.arenaOriginX - state.arenaHalfExtent;
        const maxX = state.arenaOriginX + state.arenaHalfExtent;
        const minY = state.arenaOriginY - halfY;
        const maxY = state.arenaOriginY + halfY;
        const cx = mathMax(minX, mathMin(maxX, rawDest.x));
        const cy = mathMax(minY, mathMin(maxY, rawDest.y));
        const candidate = Vector(cx, cy, rawDest.z);

        if (typeof GridNav !== "undefined" && GridNav !== undefined) {
            if (GridNav.IsTraversable(candidate) && !GridNav.IsBlocked(candidate)) {
                return GetGroundPosition(candidate, unit);
            }
            const rx = mathMax(minX, mathMin(maxX, ref.x));
            const ry = mathMax(minY, mathMin(maxY, ref.y));
            for (let step = 4; step >= 0; step--) {
                const t = step * 0.20;
                const probe = Vector(rx + (cx - rx) * t, ry + (cy - ry) * t, ref.z);
                if (GridNav.IsTraversable(probe) && !GridNav.IsBlocked(probe)) {
                    return GetGroundPosition(probe, unit);
                }
            }
        }
        return GetGroundPosition(candidate, unit);
    },

    displaceUnitAirSafe(
        unit: CDOTA_BaseNPC | undefined,
        rawDest: Vector,
        fallbackOrigin?: Vector,
    ): Vector {
        const safeGroundPos = UnitEventHub.resolveAirSafeGroundPos(rawDest, unit, fallbackOrigin);
        if (IsServer() && unit !== undefined && !unit.IsNull()) {
            FindClearSpaceForUnit(unit, safeGroundPos, true);
        }
        return safeGroundPos;
    },

    isReflectOrHpLoss(flags: number | undefined): boolean {
        if (flags === undefined || flags === 0) {
            return false;
        }
        return (flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0;
    },

    subscribeSource<M extends CDOTA_Buff>(
        unit: CDOTA_BaseNPC | undefined,
        evName: UnitCombatEventName,
        mod: M,
        fn: (this: M, params: any) => void,
        allowPrep = false,
        allowLowDamage = false,
    ): void {
        H.subscribeUnitEvent(state.srcSubs, unit, evName, mod, fn, allowPrep, allowLowDamage);
    },

    subscribeTarget<M extends CDOTA_Buff>(
        unit: CDOTA_BaseNPC | undefined,
        evName: UnitCombatEventName,
        mod: M,
        fn: (this: M, params: any) => void,
        allowLowDamage = false,
    ): void {
        H.subscribeUnitEvent(state.tgtSubs, unit, evName, mod, fn, false, allowLowDamage);
    },

    subscribeCastEcho<M extends CDOTA_Buff>(
        unit: CDOTA_BaseNPC | undefined,
        mod: M,
        fn: (this: M, caster: CDOTA_BaseNPC, ability: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined) => void,
        matchEnemyTeam = false,
    ): void {
        if (!IsServer() || unit === undefined || unit.IsNull()) {
            return;
        }
        UnitEventHub.ensureInstalled();
        const arr = state.castSubs;
        for (let i = 0; i < arr.length; i++) {
            const it = arr[i];
            if (!it.removed && it.unit === unit && it.mod === mod) {
                it.fn = fn;
                it.matchEnemyTeam = matchEnemyTeam;
                return;
            }
        }
        arr.push({ unit, mod, fn, matchEnemyTeam });
    },

    subscribeAnyDeath<M extends CDOTA_Buff>(
        unit: CDOTA_BaseNPC | undefined,
        mod: M,
        fn: (this: M, deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined) => void,
    ): void {
        H.subscribeGlobalUnitList(state.anyDeathSubs, unit, mod, fn);
    },

    registerLethalInterceptor(unit: CDOTA_BaseNPC, mod: CDOTA_Buff, fn: (damage: number) => boolean): void {
        if (!IsServer() || unit === undefined || unit.IsNull() || mod === undefined || mod.IsNull()) {
            return;
        }
        UnitEventHub.ensureInstalled();
        const idx = uEntIdx(unit);
        if (idx < 0) {
            return;
        }
        const arr = (state.lethalSubs[idx] ??= []);
        for (let i = 0; i < arr.length; i++) {
            if (!arr[i].removed && arr[i].mod === mod) {
                arr[i].fn = fn;
                H.syncHitDamageFunnelAttachment();
                return;
            }
        }
        arr.push({ mod, fn, countedLethal: true });
        state.lethalListenerCount += 1;
        state.hitDamageListenerCount += 1;
        H.syncHitDamageFunnelAttachment();
    },

    hasLethalProtection(u: CDOTA_BaseNPC | undefined): boolean {
        if (!IsServer() || u === undefined || u.IsNull() || !u.IsAlive()) {
            return false;
        }
        // A forced lethal follow-up must not spend two equipment saves on one hit.
        if (hasHelmWraith(u) || u.HasModifier("modifier_ot_commander_rebirth")) return true;
        if (u.IsRealHero() && !u.IsIllusion() &&
            (findActiveSlotPakItem(u, "item_phoenix_ash")?.GetCurrentCharges() ?? 0) > 0) return true;
        if (u.PassivesDisabled()) {
            return false;
        }
        const eIdx = uEntIdx(u);
        const lArr = eIdx >= 0 ? state.lethalSubs[eIdx] : undefined;
        if (lArr !== undefined) {
            for (let i = 0; i < lArr.length; i++) {
                if (lArr[i].removed) continue;
                const m = lArr[i].mod as (CDOTA_Buff & UnitRebindableIntrinsicModifier) | undefined;
                if (m !== undefined && !m.IsNull() && typeof m.hasReadyLethalSave === "function" && m.hasReadyLethalSave()) {
                    return true;
                }
            }
        }
        return false;
    },

    checkLethalProtection(victim: CDOTA_BaseNPC, damage: number): boolean {
        if (!IsServer() || victim === undefined || victim.IsNull() || !victim.IsAlive()) {
            return false;
        }
        const eIdx = uEntIdx(victim);
        if (eIdx < 0) {
            return false;
        }
        const arr = state.lethalSubs[eIdx];
        if (arr === undefined || arr.length <= 0) {
            return false;
        }
        const running = arr as unknown as DispatchState;
        const prevDepth = running.depth ?? 0;
        running.depth = prevDepth + 1;
        let saved = false;
        let prunedAny = false;
        for (let i = arr.length - 1; i >= 0; i--) {
            const it = arr[i];
            if (it.removed) continue;
            if (it.mod === undefined || it.mod.IsNull()) {
                H.detachLethalSub(arr, i);
                prunedAny = true;
            } else if (!saved) {
                const [ok, res] = pcall(H.callLethalSub, it, damage);
                if (!ok) {
                    print(`[UnitEventHub] lethal sub error: ${tostring(res)}`);
                } else if (res === true) {
                    saved = true;
                }
            }
        }
        running.depth = prevDepth;
        if (prevDepth === 0 && running.dirty) {
            running.dirty = false;
            let keep = 0;
            for (let i = 0; i < arr.length; i++) {
                const sub = arr[i];
                if (!sub.removed) arr[keep++] = sub;
            }
            arr.length = keep;
            prunedAny = true;
        }
        if (prevDepth === 0 && arr.length === 0 && state.lethalSubs[eIdx] === arr) {
            state.lethalSubs[eIdx] = undefined;
        }
        if (prunedAny) {
            H.syncHitDamageFunnelAttachment();
        }
        return saved;
    },

    onPersistentUnitBanished(u: CDOTA_BaseNPC | undefined, attacker?: CDOTA_BaseNPC): void {
        if (!IsServer() || u === undefined || u.IsNull()) {
            return;
        }
        const idx = uEntIdx(u);
        const now = GameRules.GetGameTime();
        if (idx >= 0 && state.lastPersistentDefeatAt[idx] === now) {
            return;
        }
        if (idx >= 0) {
            state.lastPersistentDefeatAt[idx] = now;
        }
        const effAttacker = attacker ?? globalRef.__otPendingLethalAttacker;
        H.getOmgArbiterBridge()?.onPersistentUnitDefeated?.(u, effAttacker);
        if (idx >= 0) {
            H.dispatchList(state.tgtSubs, idx, "ON_DEATH", { unit: u, attacker: effAttacker });
        }

        H.dispatchAnyDeathSubs(u, effAttacker);

        HK.onHeroEligibleUnitDefeated(u, effAttacker, true);
        CW.cleanupBadguysNetherWardsOnDeath(u);
        if (idx >= 0) {
            CW.cleanupStaticLinksForUnitIdx(idx);
        }
        if (hasEntFlag(u, UnitFlag.PERSISTENT) && !hasEntFlag(u, UnitFlag.COSMETIC_PROP)) {
            H.pruneDeadUnitSubs(u, true);
        } else {
            UnitEventHub.clearUnit(u);
        }
    },

    getSupplementalMagicAmpMult(victim: CDOTA_BaseNPC | undefined, victimIdx: number): number {
        if (victim === undefined || victimIdx < 0) {
            return 1.0;
        }
        const rec = state.ancientSealMrByVictim[victimIdx];
        if (rec === undefined) {
            return 1.0;
        }
        if (
            GameRules.GetGameTime() > rec.expiresAt ||
            !victim.HasModifier("modifier_skywrath_mage_ancient_seal")
        ) {
            state.ancientSealMrByVictim[victimIdx] = undefined;
            return 1.0;
        }
        return 1.0 + rec.resistDebuff * 0.01;
    },

    purgeTransientUnitModifiers(u: CDOTA_BaseNPC | undefined): void {
        if (!IsServer() || u === undefined || u.IsNull()) {
            return;
        }
        const mods = u.FindAllModifiers();
        for (let i = 0; i < mods.length; i++) {
            const m = mods[i];
            if (m === undefined || m.IsNull()) {
                continue;
            }
            const nm = m.GetName();
            if (string.sub(nm, 1, 9) !== "mod_ot_u_") {
                if (nm === "modifier_ot_transform_cosmetic_sync" || nm === "modifier_ot_cmd_ns_night") {
                    const intrinsic = m as CDOTA_Buff & UnitRebindableIntrinsicModifier;
                    if (typeof intrinsic.rebindHubSubscriptions === "function") {
                        intrinsic.rebindHubSubscriptions();
                    }
                }
                continue;
            }
            if (VfxRules.INTRINSIC_UNIT_MODIFIERS[nm] === true) {
                const intrinsic = m as CDOTA_Buff & UnitRebindableIntrinsicModifier;
                if (typeof intrinsic.resetRoundCombatState === "function") {
                    intrinsic.resetRoundCombatState();
                }
                continue;
            }
            (m as CDOTA_Buff & { suppressDestroyBurst?: boolean; expiring?: boolean }).suppressDestroyBurst = true;
            m.Destroy();
        }
    },

    endCombatRoundCleanup(): void {
        if (!IsServer()) {
            return;
        }
        state.hitFunnelCombatActive = false;
        HK.resetRoundBridgeState();
        UnitEventHub.clearGroundZones();
        UnitEventHub.clearCombatSummons();
        UnitEventHub.clearAllTransientFX();
        H.syncHitDamageFunnelAttachment();
        GZ.syncThinkInterval();
    },

    unsubscribeMod(unit: CDOTA_BaseNPC | undefined, mod: CDOTA_Buff | undefined): void {
        if (!IsServer() || mod === undefined) {
            return;
        }
        const idx = uEntIdx(unit);
        if (idx >= 0) {
            const removeFrom = (tbl: KeyedUnitEventSubs) => {
                const byEv = tbl[idx];
                if (byEv === undefined) {
                    return;
                }
                for (const evKey in byEv) {
                    const evName = evKey as UnitCombatEventName;
                    const arr = byEv[evName];
                    if (arr !== undefined) {
                        for (let i = arr.length - 1; i >= 0; i--) {
                            if (arr[i].mod === mod) {
                                H.detachKeyedSub(arr, i);
                            }
                        }
                        if (arr.length === 0) {
                            byEv[evName] = undefined;
                        }
                    }
                }
                if (next(byEv)[0] === undefined) {
                    tbl[idx] = undefined;
                }
            };
            removeFrom(state.srcSubs);
            removeFrom(state.tgtSubs);

            const lArr = state.lethalSubs[idx];
            if (lArr !== undefined) {
                for (let i = lArr.length - 1; i >= 0; i--) {
                    if (!lArr[i].removed && lArr[i].mod === mod) {
                        H.detachLethalSub(lArr, i);
                    }
                }
                if (lArr.length === 0) {
                    state.lethalSubs[idx] = undefined;
                }
            }
        }

        H.removeModFromUnitList(state.castSubs, unit, mod);
        H.removeModFromUnitList(state.anyDeathSubs, unit, mod);
        H.syncHitDamageFunnelAttachment();
    },

    clearUnit(unit: CDOTA_BaseNPC | undefined): void {
        if (!IsServer() || unit === undefined || unit.IsNull()) {
            return;
        }
        const idx = uEntIdx(unit);
        if (idx >= 0) {
            const releaseKeyed = (byEv: Partial<Record<UnitCombatEventName, UnitEventSub[]>> | undefined) => {
                if (byEv === undefined) return;
                for (const evKey in byEv) {
                    const arr = byEv[evKey as UnitCombatEventName];
                    if (arr !== undefined) {
                        for (let i = 0; i < arr.length; i++) {
                            arr[i].removed = true;
                            H.releaseSubCounters(arr[i]);
                        }
                    }
                }
            };
            releaseKeyed(state.srcSubs[idx]);
            releaseKeyed(state.tgtSubs[idx]);
            state.srcSubs[idx] = undefined;
            state.tgtSubs[idx] = undefined;
            UnitStateSoA.attackBridge[idx] = undefined;
            state.jinguStateByAttacker[idx] = undefined;
            state.essenceShiftByAttacker[idx] = undefined;

            const lArr = state.lethalSubs[idx];
            if (lArr !== undefined) {
                for (let i = 0; i < lArr.length; i++) {
                    lArr[i].removed = true;
                    H.releaseLethalSubCounters(lArr[i]);
                }
                state.lethalSubs[idx] = undefined;
            }
            UnitStateSoA.drBuffMask[idx] = 0;
            CW.cleanupStaticLinksForUnitIdx(idx);
            HK.removeHeroPeriodicBridgesByIdx(idx);
        }
        unit.RemoveModifierByName("mod_ot_u_essence_shift_buff");
        unit.RemoveModifierByName("mod_ot_u_glaives_int_buff");
        unit.RemoveModifierByName("modifier_ot_oh_scion_shield");
        clearAllTempAttrSources(unit);
        H.removeUnitFromGlobalList(state.castSubs, unit);
        H.removeUnitFromGlobalList(state.anyDeathSubs, unit);
        H.syncHitDamageFunnelAttachment();
    },

    rebindUnitPassives(u: CDOTA_BaseNPC | undefined): void {
        if (!IsServer() || u === undefined || u.IsNull()) {
            return;
        }
        UnitEventHub.ensureInstalled();
        H.pruneDeadUnitSubs(u, false);
        HK.trackHeroPeriodicBridges(u);
        if (
            !u.IsRealHero() &&
            !u.IsIllusion() &&
            !u.HasModifier("modifier_ot_omg_casting_core") &&
            u.HasAbility("slark_essence_shift") &&
            !u.HasModifier("modifier_ot_slark_leader_passive")
        ) {
            u.AddNewModifier(u, u.FindAbilityByName("slark_essence_shift"), "modifier_ot_slark_leader_passive", {});
        }
        const uInCombat = UnitEventHub.isUnitInActiveCombat(u);
        const mods = u.FindAllModifiers();
        for (let i = 0; i < mods.length; i++) {
            const m = mods[i];
            if (m === undefined || m.IsNull()) {
                continue;
            }
            const intrinsic = m as CDOTA_Buff & UnitRebindableIntrinsicModifier;
            if (typeof intrinsic.rebindHubSubscriptions === "function") {
                intrinsic.rebindHubSubscriptions();
            }
            if (!uInCombat && typeof intrinsic.resetRoundCombatState === "function") {
                intrinsic.resetRoundCombatState();
            }
        }
    },

    getIausCore(): typeof IausCoreType | undefined {
        if (state.iausCore === undefined) {
            state.iausCore = H.srvRequire<typeof IausCoreType>("units.ai.iaus_core");
        }
        return state.iausCore;
    },

    onAbilityStart(params: ModifierAbilityEvent): void {
        const caster = params.unit;
        const ab = params.ability;
        if (
            caster === undefined ||
            caster.IsNull() ||
            ab === undefined ||
            ab.IsNull() ||
            ab.IsPassive()
        ) {
            return;
        }
        if (OmgHooks.activeDriverCount > 0 && !ab.IsItem()) {
            H.getOmgArbiterBridge()?.onHubAbilityPhaseStart?.(caster, ab);
        }
        if (!state.hitFunnelCombatActive || !UnitEventHub.isUnitInActiveCombat(caster)) {
            return;
        }
        UnitEventHub.getIausCore()?.onAbilityPhaseWindupObserved(caster, ab);
    },

    startUniversalDuel(
        caster: CDOTA_BaseNPC,
        target: CDOTA_BaseNPC,
        ab: CDOTABaseAbility,
        duelModName: string,
        defaultDur: number,
        defaultReward: number,
    ): boolean {
        if (
            !IsServer() ||
            caster.IsNull() ||
            target.IsNull() ||
            !target.IsAlive() ||
            ab.IsNull()
        ) {
            return false;
        }
        const rawDur = ab.GetSpecialValueFor("duration");
        const dur = rawDur > 0 ? rawDur : defaultDur;
        const rawReward = ab.GetSpecialValueFor("reward_damage");
        const rewardHeal = rawReward > 0 ? rawReward : defaultReward;

        let ringPfx: ParticleID | undefined;
        if (UnitEventHub.canSpawnFX()) {
            const caPos = caster.GetAbsOrigin();
            const tgPos = target.GetAbsOrigin();
            const midPos = Vector((caPos.x + tgPos.x) * 0.5, (caPos.y + tgPos.y) * 0.5, (caPos.z + tgPos.z) * 0.5);
            ringPfx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_legion_commander/legion_duel_ring.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(ringPfx, 0, midPos);
        }
        UnitEventHub.emitCombatSound("Hero_LegionCommander.Duel", caster);

        const pair: ActiveCreatureDuelPair = {
            caster,
            target,
            ability: ab,
            rewardHeal,
            resolved: false,
            ringPfx,
        };
        const duelKv = { duration: dur };
        const modC = caster.AddNewModifier(caster, ab, duelModName, duelKv) as
            | (CDOTA_Buff & { bindDuelPair?: (p: ActiveCreatureDuelPair, partner: CDOTA_BaseNPC) => void })
            | undefined;
        const modT = target.AddNewModifier(caster, ab, duelModName, duelKv) as
            | (CDOTA_Buff & { bindDuelPair?: (p: ActiveCreatureDuelPair, partner: CDOTA_BaseNPC) => void })
            | undefined;
        const hasC = modC !== undefined && !modC.IsNull();
        const hasT = modT !== undefined && !modT.IsNull();
        if (!hasC || !hasT) {
            pair.resolved = true;
            if (hasC) modC.Destroy();
            if (hasT) modT.Destroy();
            HK.cleanupCreatureDuelRing(pair);
            return false;
        }
        if (typeof modC.bindDuelPair === "function") {
            modC.bindDuelPair(pair, target);
        }
        if (typeof modT.bindDuelPair === "function") {
            modT.bindDuelPair(pair, caster);
        }
        return true;
    },

    executeUniversalCullingBlade(
        caster: CDOTA_BaseNPC,
        target: CDOTA_BaseNPC,
        ab: CDOTABaseAbility,
    ): boolean {
        if (
            !IsServer() ||
            caster === undefined ||
            caster.IsNull() ||
            target === undefined ||
            target.IsNull() ||
            ab === undefined ||
            ab.IsNull()
        ) {
            return false;
        }
        if (HK.isUnitDefeatedOrBanished(target)) {
            ab.EndCooldown();
            return true;
        }
        const lv = mathMax(1, ab.GetLevel());
        const rawThresh = ab.GetSpecialValueFor("kill_threshold");
        const rawDmg = ab.GetSpecialValueFor("damage");
        const killThresh = rawThresh > 0 ? rawThresh : mathMax(HERO.cullingBase + HERO.cullingPerRank * lv, rawDmg);
        if (target.GetHealth() > killThresh) {
            return false;
        }
        HK.stripNonReincarnationFloorSavesForCulling(target);
        const hadLethalSaveBefore = UnitEventHub.hasLethalProtection(target);
        HK.playCullingBladeKillFx(caster, target);
        UnitEventHub.dealSafeDamage(caster, target, ab, killThresh + HERO.cullingSurplus, DamageTypes.PURE);
        if (!target.IsNull() && target.IsAlive() && !hadLethalSaveBefore && !UnitEventHub.hasLethalProtection(target)) {
            UnitEventHub.executePersistentSafeLethalKill(target, caster, ab);
        }
        if (
            target.IsNull() ||
            HK.isUnitDefeatedOrBanished(target) ||
            (hasEntFlag(target, UnitFlag.IS_COMMANDER) && target.GetHealth() <= 1)
        ) {
            ab.EndCooldown();
            return true;
        }
        return false;
    },

    applyUniversalReapersScythe(
        caster: CDOTA_BaseNPC,
        target: CDOTA_BaseNPC,
        ab: CDOTABaseAbility,
        defaultDph: number,
        noSpellAmp: boolean,
    ): boolean {
        if (!IsServer() || caster.IsNull() || target.IsNull() || !target.IsAlive() || ab.IsNull()) {
            return false;
        }
        const rawStun = ab.GetSpecialValueFor("stun_duration");
        const stunDur = rawStun > 0 ? rawStun : 1.5;
        const rawDph = ab.GetSpecialValueFor("damage_per_health");
        const dmgPerHp = rawDph > 0 ? rawDph : defaultDph;

        UnitEventHub.emitCombatSound("Hero_Necrolyte.ReapersScythe.Target", target);
        let scythePfx: ParticleID | undefined;
        if (UnitEventHub.canSpawnFX()) {
            scythePfx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_necrolyte/necrolyte_scythe_start.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                target,
            );
            const tHasHitloc =
                typeof target.ScriptLookupAttachment === "function" && target.ScriptLookupAttachment("attach_hitloc") > 0;
            ParticleManager.SetParticleControlEnt(
                scythePfx,
                1,
                target,
                ParticleAttachment.ABSORIGIN_FOLLOW,
                tHasHitloc ? "attach_hitloc" : "",
                target.GetAbsOrigin(),
                true,
            );
        }
        const scMod = target.AddNewModifier(caster, ab, "modifier_ot_universal_reapers_scythe", {
            duration: stunDur,
        }) as (CDOTA_Buff & { configureScythe?: (dph: number, pfx?: ParticleID, noAmp?: boolean) => void }) | undefined;
        if (scMod !== undefined && !scMod.IsNull()) {
            scMod.configureScythe?.(dmgPerHp, scythePfx, noSpellAmp);
            return true;
        }
        if (scythePfx !== undefined) {
            ParticleManager.DestroyParticle(scythePfx, false);
            ParticleManager.ReleaseParticleIndex(scythePfx);
        }
        return false;
    },

    applyUniversalEssenceShiftHit(
        attacker: CDOTA_BaseNPC,
        target: CDOTA_BaseNPC | undefined,
        esAb: CDOTABaseAbility | undefined,
        defaultDur: number,
        stacksToAdd = 1,
    ): boolean {
        if (
            !IsServer() ||
            attacker === undefined ||
            attacker.IsNull() ||
            !attacker.IsAlive() ||
            attacker.IsIllusion() ||
            attacker.PassivesDisabled() ||
            target === undefined ||
            target.IsNull() ||
            !target.IsAlive() ||
            target.GetTeamNumber() === attacker.GetTeamNumber() ||
            target.IsBuilding() ||
            target.IsOther() ||
            (attacker.IsRealHero() && target.IsRealHero()) ||
            !isHeroTargetEligible(target) ||
            esAb === undefined ||
            esAb.IsNull() ||
            esAb.GetLevel() <= 0 ||
            !esAb.IsActivated()
        ) {
            return false;
        }
        const addCount = mathMax(1, mathFloor(stacksToAdd));
        const rawDur = esAb.GetSpecialValueFor("duration");
        const fallbackDur = attacker.IsHero() ? 10 + 2.5 * mathMax(0, attacker.GetLevel() - 1) : defaultDur;
        const dur = rawDur > 0 ? rawDur : mathMax(4.0, fallbackDur);
        attacker.AddNewModifier(attacker, esAb, "mod_ot_u_essence_shift_buff", {
            duration: dur,
            add_stacks: addCount,
        });
        // The native hero effect still handles the victim. Creatures use the explicit debuff below.
        if (!target.IsRealHero()) {
            const deb = target.AddNewModifier(attacker, esAb, "mod_ot_u_essence_shift_debuff", {
                duration: dur,
            });
            if (deb !== undefined && !deb.IsNull()) {
                const curDeb = deb.GetStackCount();
                const debCap = BALANCE.director.unitStatus.essenceStackCap;
                if (curDeb < debCap) {
                    deb.SetStackCount(mathMin(debCap, curDeb + addCount));
                }
            }
        }
        const now = GameRules.GetGameTime();
        const aIdx = uEntIdx(attacker);
        if (
            aIdx >= 0 &&
            now - (state.slarkVfxLastAtByAttacker[aIdx] ?? -10) >= 0.12 &&
            UnitEventHub.canSpawnFX()
        ) {
            state.slarkVfxLastAtByAttacker[aIdx] = now;
            const tHasHitloc =
                typeof target.ScriptLookupAttachment === "function" &&
                target.ScriptLookupAttachment("attach_hitloc") > 0;
            const aHasHitloc =
                typeof attacker.ScriptLookupAttachment === "function" &&
                attacker.ScriptLookupAttachment("attach_hitloc") > 0;
            const pfx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_slark/slark_essence_shift.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                target,
            );
            ParticleManager.SetParticleControlEnt(
                pfx,
                0,
                target,
                tHasHitloc ? ParticleAttachment.POINT_FOLLOW : ParticleAttachment.ABSORIGIN_FOLLOW,
                tHasHitloc ? "attach_hitloc" : "",
                target.GetAbsOrigin(),
                true,
            );
            ParticleManager.SetParticleControlEnt(
                pfx,
                1,
                attacker,
                aHasHitloc ? ParticleAttachment.POINT_FOLLOW : ParticleAttachment.ABSORIGIN_FOLLOW,
                aHasHitloc ? "attach_hitloc" : "",
                attacker.GetAbsOrigin(),
                true,
            );
            H.scheduleTransientFXDestroy(pfx, 0.75);
        }
        return true;
    },

    onSlarkEssenceAttack(attacker: CDOTA_BaseNPC, target: CDOTA_BaseNPC | undefined): void {
        if (!IsServer() || attacker === undefined || attacker.IsNull()) {
            return;
        }
        const esAb = attacker.FindAbilityByName("slark_essence_shift");
        UnitEventHub.applyUniversalEssenceShiftHit(attacker, target, esAb, 15.0);
    },

    setAbilityFullyCastObserver(fn: ((caster: CDOTA_BaseNPC, ability: CDOTABaseAbility) => void) | undefined): void {
        state.abilityCastObserver = fn;
    },

    registerDelayedAoEZone(opts: DelayedAoEZoneOpts): void {
        if (!IsServer() || opts.radius <= 0 || opts.caster.IsNull() || opts.ability.IsNull()) {
            return;
        }
        UnitEventHub.ensureInstalled();
        const now = GameRules.GetGameTime();
        const slot = GZ.allocSlot(now);
        const delay = mathMax(0.05, opts.delay);
        const followDur = opts.followPoolDur ?? 0;
        slot.active = true;
        slot.kind = GroundZoneKind.DELAYED_AOE;
        slot.family = opts.family;
        slot.team = opts.caster.GetTeamNumber();
        slot.x = opts.pos.x;
        slot.y = opts.pos.y;
        slot.z = opts.pos.z;
        slot.radius = opts.radius;
        slot.caster = opts.caster;
        slot.ability = opts.ability;
        slot.detonateAt = now + delay;
        slot.groundFx = GZ.warn(opts, delay, slot.team !== DotaTeam.GOODGUYS);
        slot.expiresAt = now + delay + mathMax(0.5, followDur + 0.5);
        slot.detonateDmg = opts.damage;
        slot.dmgType = opts.dmgType;
        slot.stunDur = opts.stunDur ?? 0;
        slot.silenceDur = opts.silenceDur ?? 0;
        slot.manaBurn = opts.manaBurn ?? 0;
        slot.slowDur = opts.slowDur ?? 0;
        slot.slowPct = opts.slowPct ?? 0;
        slot.impactVfx = opts.impactVfx ?? "";
        slot.impactForceTimed = opts.impactForceTimed === true;
        slot.impactFxDur = opts.impactFxDur ?? 0.85;
        slot.impactCp15 = opts.impactCp15;
        slot.dps = opts.followPoolDps ?? 0;
        slot.followPoolDur = followDur;
        slot.tickInterval = 1.0;
        slot.nextTickAt = 0;
        slot.ticksLeft = 0;
        state.activeZoneCount += 1;
        state.activeExecZoneCount += 1;
        GZ.syncThinkInterval();
    },

    registerGroundDotPool(opts: GroundDotPoolOpts): void {
        if (!IsServer() || opts.radius <= 0 || opts.duration <= 0 || opts.dps <= 0 || opts.caster.IsNull() || opts.ability.IsNull()) {
            return;
        }
        UnitEventHub.ensureInstalled();
        const now = GameRules.GetGameTime();
        const slot = GZ.allocSlot(now);
        const interval = mathMax(0.1, opts.tickInterval ?? 1.0);
        const firstDelay = mathMax(0.05, opts.firstTickDelay ?? interval);
        slot.active = true;
        slot.kind = GroundZoneKind.DOT_POOL;
        slot.family = opts.family;
        slot.team = opts.caster.GetTeamNumber();
        slot.x = opts.pos.x;
        slot.y = opts.pos.y;
        slot.z = opts.pos.z;
        slot.radius = opts.radius;
        slot.caster = opts.caster;
        slot.ability = opts.ability;
        slot.dps = opts.dps;
        slot.dmgType = opts.dmgType ?? DamageTypes.MAGICAL;
        slot.tickInterval = interval;
        slot.ticksLeft = mathMax(1, mathFloor(opts.duration / interval + 0.5));
        slot.nextTickAt = now + firstDelay;
        slot.expiresAt = now + firstDelay + slot.ticksLeft * interval + 0.5;
        GZ.showPool(slot, opts.poolFx, opts.poolTint, opts.poolCpRule);
        state.activeZoneCount += 1;
        state.activeExecZoneCount += 1;
        GZ.syncThinkInterval();
    },

    registerGroundZone(family: string, team: DotaTeam, x: number, y: number, radius: number, duration: number): void {
        if (!IsServer() || duration <= 0 || radius <= 0) {
            return;
        }
        const now = GameRules.GetGameTime();
        const expiresAt = now + duration;
        const zones = state.zones;

        for (let i = 0; i < K.MAX_ACTIVE_ZONES; i++) {
            const z = zones[i];
            if (z.active && z.kind === GroundZoneKind.MARK_ONLY && z.expiresAt > now && z.team === team && z.family === family) {
                const dx = x - z.x;
                const dy = y - z.y;
                if (dx * dx + dy * dy <= 64 * 64) {
                    z.x = x;
                    z.y = y;
                    z.radius = mathMax(z.radius, radius);
                    z.expiresAt = mathMax(z.expiresAt, expiresAt);
                    return;
                }
            }
        }

        const slot = GZ.allocSlot(now);
        slot.active = true;
        slot.kind = GroundZoneKind.MARK_ONLY;
        slot.family = family;
        slot.team = team;
        slot.x = x;
        slot.y = y;
        slot.z = state.arenaOriginZ;
        slot.radius = radius;
        slot.expiresAt = expiresAt;
        state.activeZoneCount += 1;
        UnitEventHub.ensureInstalled();
        GZ.syncThinkInterval();
    },

    hasOverlappingGroundZone(
        family: string,
        team: DotaTeam,
        x: number,
        y: number,
        radius: number,
        overlapRatio?: number,
    ): boolean {
        if (!IsServer() || state.activeZoneCount <= 0) {
            return false;
        }
        const now = GameRules.GetGameTime();
        const ratio = overlapRatio ?? 0.55;
        const zones = state.zones;

        for (let i = 0; i < K.MAX_ACTIVE_ZONES; i++) {
            const z = zones[i];
            if (!z.active) {
                continue;
            }
            if (z.kind === GroundZoneKind.MARK_ONLY && z.expiresAt <= now) {
                GZ.deactivate(z);
                continue;
            }
            if (z.team !== team || z.family !== family) {
                continue;
            }
            const dx = x - z.x;
            const dy = y - z.y;
            const thresh = (radius + z.radius) * ratio;
            if (dx * dx + dy * dy < thresh * thresh) {
                return true;
            }
        }
        return false;
    },

    clearGroundZones(): void {
        if (state.activeZoneCount > 0 || state.activeExecZoneCount > 0) {
            const zones = state.zones;
            for (let i = 0; i < K.MAX_ACTIVE_ZONES; i++) {
                GZ.resetSlot(zones[i]);
            }
            state.activeZoneCount = 0;
            state.activeExecZoneCount = 0;
            GZ.syncThinkInterval();
        }
    },

    addShield(unit: CDOTA_BaseNPC | undefined, stacksIn: number, ability?: CDOTABaseAbility): void {
        H.applyMutualCounterStatus(
            unit,
            unit,
            stacksIn,
            ability,
            "mod_ot_u_status_shield",
            "mod_ot_u_status_injury",
            BALANCE.director.unitStatus.shieldDuration,
            BALANCE.director.unitCombat.shieldCapacity,
        );
    },

    addInjury(
        caster: CDOTA_BaseNPC | undefined,
        victim: CDOTA_BaseNPC | undefined,
        stacksIn: number,
        ability?: CDOTABaseAbility,
    ): void {
        H.applyMutualCounterStatus(
            caster,
            victim,
            stacksIn,
            ability,
            "mod_ot_u_status_injury",
            "mod_ot_u_status_shield",
            BALANCE.director.unitStatus.injuryDuration,
            BALANCE.director.unitCombat.injuryCapacity,
        );
    },

    addFury(unit: CDOTA_BaseNPC | undefined, stacksIn: number, ability?: CDOTABaseAbility): void {
        H.applyMutualCounterStatus(
            unit,
            unit,
            stacksIn,
            ability,
            "mod_ot_u_status_fury",
            "",
            BALANCE.director.unitStatus.furyDuration,
            BALANCE.director.unitStatus.furyStackCap,
        );
    },

    ensureInstalled(): void {
        if (!IsServer()) {
            return;
        }
        if (state.dummyEnt !== undefined && !state.dummyEnt.IsNull() && state.dummyEnt.IsAlive()) {
            let fMod = state.dummyEnt.FindModifierByName("mod_ot_u_spell_safety_funnel");
            let freshAdded = false;
            if (fMod === undefined || fMod.IsNull()) {
                fMod = state.dummyEnt.AddNewModifier(state.dummyEnt, undefined, "mod_ot_u_spell_safety_funnel", {});
                freshAdded = true;
            }
            if (!state.dummyEnt.HasModifier("modifier_ot_temp_attr_watcher")) {
                state.dummyEnt.AddNewModifier(state.dummyEnt, undefined, "modifier_ot_temp_attr_watcher", {});
            }
            if (fMod !== undefined && !fMod.IsNull()) {
                GZ.syncThinkInterval(freshAdded);
            }
            H.syncHitDamageFunnelAttachment();
            return;
        }
        const parkedPos = Vector(K.PARKED_ANCHOR_X, K.PARKED_ANCHOR_Y, K.PARKED_ANCHOR_Z);
        let d = CreateUnitByName(
            "npc_ot_u_cam_anchor",
            parkedPos,
            false,
            undefined,
            undefined,
            DotaTeam.NOTEAM,
        );
        if (d === undefined || d.IsNull()) {
            d = CreateModifierThinker(
                undefined,
                undefined,
                "mod_ot_u_spell_safety_funnel",
                {},
                parkedPos,
                DotaTeam.NOTEAM,
                false,
            );
            if (d !== undefined && !d.IsNull()) {
                setEntFlag(d, UnitFlag.PERSISTENT | UnitFlag.COSMETIC_PROP, true);
                d.AddNoDraw();
                d.AddEffects(32);
                d.AddNewModifier(d, undefined, "modifier_ot_temp_attr_watcher", {});
            }
            state.dummyEnt = d;
            state.spellSafetyRunning = false;
            state.spellSafetyThinkFast = false;
            GZ.syncThinkInterval(true);
            H.syncHitDamageFunnelAttachment();
            return;
        }
        setEntFlag(d, UnitFlag.PERSISTENT | UnitFlag.COSMETIC_PROP, true);
        d.AddNoDraw();
        d.AddEffects(32);
        d.AddNewModifier(d, undefined, "mod_ot_u_spell_safety_funnel", {});
        d.AddNewModifier(d, undefined, "modifier_ot_temp_attr_watcher", {});
        state.dummyEnt = d;
        state.spellSafetyRunning = false;
        state.spellSafetyThinkFast = false;
        GZ.syncThinkInterval(true);
        H.syncHitDamageFunnelAttachment();
    },

    onScriptReload(): void {
        if (!IsServer()) {
            return;
        }
        // The hub stays resident when the generated balance module is reloaded.
        const fresh = H.srvRequire<{ BALANCE: typeof BALANCE }>("data.balance_generated");
        UnitEventHub.damageEventThreshold = fresh.BALANCE.combat.damageEventThreshold;
        if (state.dummyEnt === undefined || state.dummyEnt.IsNull() || !state.dummyEnt.IsAlive()) {
            state.dummyEnt = undefined;
        }
        UnitEventHub.ensureInstalled();
        GZ.syncThinkInterval(true);
    },
};

if (IS_SRV) {
    globalRef.__otEmitCombatSound = FN.emitCombatSoundImpl;
    globalRef.__otTrySoloSolarGuardian = CW.tryExecuteSoloSolarGuardian;
    setHubStatusServerBridge({
        subscribeSource: UnitEventHub.subscribeSource,
        subscribeTarget: UnitEventHub.subscribeTarget,
        unsubscribeMod: UnitEventHub.unsubscribeMod,
        isUnitInActiveCombat: UnitEventHub.isUnitInActiveCombat,
        dealSafeDamage: UnitEventHub.dealSafeDamage,
        emitCombatSound: UnitEventHub.emitCombatSound,
        onSpellSafetyThink: H.sweepExpiredTransientFX,
        onAbilityStart: UnitEventHub.onAbilityStart,
        onAbilityExecuted: FN.handleFunnelAbilityExecuted,
        onAbilityFullyCast: FN.handleFunnelAbilityFullyCast,
        onDeath: FN.handleFunnelDeath,
        onModelChanged: (params: ModifierUnitEvent) => {
            const u = params.unit;
            if (u === undefined || u.IsNull()) {
                return;
            }
            const roll = UnitStateSoA.boggRoll[uEntIdx(u)];
            if (roll?.body === u) roll.syncAppearance();
            const syncMod = u.FindModifierByName("modifier_ot_transform_cosmetic_sync") as
                | (CDOTA_Buff & { wakeForTransform?: (graceSec?: number) => void })
                | undefined;
            if (syncMod !== undefined && !syncMod.IsNull() && typeof syncMod.wakeForTransform === "function") {
                syncMod.wakeForTransform(0.60);
            }
        },
        onAttackLanded: FN.handleFunnelAttackLanded,
        onTakeDamage: FN.handleFunnelTakeDamage,
        onSlarkEssenceAttack: UnitEventHub.onSlarkEssenceAttack,
        setTempAttrSource,
        clearTempAttrSource,
    });
}
