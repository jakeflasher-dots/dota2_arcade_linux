import { requireNativeStat, validateProjectedHealth } from "../../shared/native_stat";
import { ABILITY_ATTR_AMP_SHARE } from "../../shared/attr_damage_scaling_generated";
import type { CombatRuntimeHost } from "../../core/combat_runtime_host";
import { OVERHAUL_NATIVE_PROJECTIONS } from "../../shared/ability_projections_generated";
import { numberText } from "../../shared/number_wire";
import { UnitAmountModifier } from "../../shared/amount_modifier";
import { AbilityBarrier } from "./ability_barrier";
export {
    hasOtherActiveTauntModifier,
    clearForceAttackTargetIfUntaunted,
    clearForceAttackTargetAllyIfUntaunted,
} from "./unit_mod_hub_statuses";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports, `0` `try-finally`, `0` monkey-patches)
 * Unified Shared Runtime & 5 Core Subsystems for the Hero Ability Overhaul System (`48` Specs):
 *   1. Single-Source Balance Provider + Live Hot-Reload (`getOverhaulVal`, `isOverhaulActiveForUnit`)
 *   2. Zero-Closure Recursion-Safe Cross-Ability Proc Bus (`ProcBit`, `fireGuardedAttack`, `getLinkedAbilitySpecial`)
 *   3. Pre-Allocated Spatial Ring Manager (`upsertDynamicOrbit`, `registerLinearFireTrailGroup`, LinearProj Router)
 *   4. Combat Event Router, Intrinsic Hook Injector, Vector Orders & Persistent Stacks
 *   5. Unit-Tier Predicates, Barrier (`modifier_ot_oh_all_barrier`), Generic Slow (`modifier_ot_oh_ms_slow`), Shared Timer Queue & Round Cleanup
 */

import {
    BaseAbility,
    BaseModifier,
    registerAbility,
    registerModifier,
} from "../../lib/dota_ts_adapter";
import * as Tw from "../../items/ot_timewarped_common";
import { setPfxControlEntHitloc } from "../../modifiers/particle_bindings";
import { OverhaulHooks } from "../../core/overhaul_hooks_bridge";
import type { HeroPrecacheQueue } from "../../core/hero_precache_queue";
import * as OhData from "../../data/overhauls_generated";
import {
    DIRECT_SPELL_PARTICLES, PROP_SEQUENCES, summonModel,
} from "../../data/cosmetic_vfx_generated";

export const hook = OhData.HERO_HOOK_VALUES;

export function getOverhaulRuntimeHost(): CombatRuntimeHost | undefined {
    if (!IsServer()) return undefined;
    return (globalThis as { __otCombatRuntimeHostBox?: { host?: CombatRuntimeHost } }).__otCombatRuntimeHostBox?.host;
}

const getRuntimeHost = getOverhaulRuntimeHost;

export const OH_MOD_FILE = "units/abilities/ot_overhaul_common.lua";

export const enum ProcBit {
    WINDRUN_COUNTER = 1 << 1,
}

export type OrbitStyle = "STANDARD" | "GROUND_DISC" | "FACING_CENTER";

export interface BurstFxOpts {
    readonly path: string;
    readonly pos?: Vector;
    readonly ent?: CBaseEntity;
    readonly owner: CBaseEntity | undefined;
    readonly hero?: string;
    readonly attach?: ParticleAttachment;
    readonly cp1Pos?: Vector;
    readonly cp1Hitloc?: CBaseEntity;
    readonly cp2Pos?: Vector;
    readonly cp3Hitloc?: CBaseEntity;
    readonly radiusCp?: number;
    readonly radius?: number;
    readonly extraPosCps?: readonly number[];
    readonly maxDurSec?: number;
}

export interface FireTrailSegment {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
}

export interface LinearProjSlot {
    active: boolean;
    gen: number;
    caster: CDOTA_BaseNPC | undefined;
    ability: CDOTABaseAbility | undefined;
    team: DotaTeam;
    dmg: number;
    dmgType: DamageTypes;
    auxA: number;
    auxB: number;
    auxC: number;
    stopOnHeroOrElite: boolean;
    ignoreEntIdx: number;
    expiresAt: number;
    snapMult?: number;
    onHit?: ((target: CDOTA_BaseNPC | undefined, loc: Vector, slot: LinearProjSlot, snapMult?: number) => boolean) | undefined;
}

export interface OverhaulHookHandler {
    readonly id: string;
    onDamageFilter?: (
        ev: DamageFilterEvent,
        attacker: CDOTA_BaseNPC | undefined,
        victim: CDOTA_BaseNPC,
        inflictor: CDOTABaseAbility | undefined,
        damageFlags: number,
    ) => boolean;
}

export interface LazyNoDrawLease {
    acquireNoDraw(ent: CBaseEntity | undefined, reason: string): void;
    releaseNoDraw(ent: CBaseEntity | undefined, reason: string): void;
}

export interface LazyRosterBridge {
    applyExactPaddedHull(unit: CDOTA_BaseNPC, padded: number, fallback: number): void;
    markEnemyGlobalHunterAwake(idx: number): void;
    mountBoggRoll(body: CDOTA_BaseNPC, radius: number, tumble: number, tilt: number): import("../../core/unit_state_soa").BoggRoll | undefined;
    resolveHeroFallbackRig(heroNpc: string): string;
    findDressedAttachment(unit: CDOTA_BaseNPC, name: string): CBaseAnimatingActivity | undefined;
    safeRemoveEntity(ent: CBaseEntity | undefined): void;
    safeRemoveEntitiesBatch?(ents: readonly (CBaseEntity | undefined)[]): void;
    dressSpawnedIllusionOrClone(
        unit: CDOTA_BaseNPC,
        sourceHero: CDOTA_BaseNPC,
        ownerHero?: CDOTA_BaseNPC_Hero,
    ): void;
}

interface OrbitWheelEntry {
    curAngle: number;
    wx: number;
    wy: number;
    pfx: ParticleID | undefined;
    hitStampByEnt: Record<number, number | undefined>;
    hitsDone: number;
    angleAccum: number;
}

interface OrbitSlot {
    active: boolean;
    overhaulId: string;
    owner: CDOTA_BaseNPC | undefined;
    caster: CDOTA_BaseNPC | undefined;
    ability: CDOTABaseAbility | undefined;
    team: DotaTeam;
    ox: number;
    oy: number;
    oz: number;
    radius: number;
    radPerSec: number;
    hitRadius: number;
    dmg: number;
    dmgType: DamageTypes;
    silenceDur: number;
    slowPct: number;
    slowDur: number;
    enemyIcd: number;
    maxHits: number;
    maxOrbitsRad: number;
    orbitStyle: OrbitStyle;
    lastAdvanceAt: number;
    expiresAt: number;
    nextHitCheckAt: number;
    snapMult?: number;
    wheels: OrbitWheelEntry[];
}

interface TrailGroupSlot {
    active: boolean;
    caster: CDOTA_BaseNPC | undefined;
    ability: CDOTABaseAbility | undefined;
    team: DotaTeam;
    cx: number;
    cy: number;
    boundRadius: number;
    widthSq: number;
    dmgPerTick: number;
    dmgType: DamageTypes;
    tickInterval: number;
    maxStacks: number;
    nextTickAt: number;
    expiresAt: number;
    snapMult?: number;
    segCount: number;
    segs: FireTrailSegment[];
    pfxs: ParticleID[];
}

interface VectorOrderRec {
    x: number;
    y: number;
    at: number;
}

interface ScheduledTimerEntry {
    dueAt: number;
    fn: () => number | undefined;
}

interface PendingProjAtkScale {
    pct: number;
    expiresAt: number;
    count: number;
}

interface ActiveIntrinsicModsRec {
    unit: CDOTA_BaseNPC;
    mods: Record<string, true | undefined>;
}

interface OverhaulSharedPublic {
    wardSkipDeathByEnt: Record<number, CDOTA_BaseNPC | undefined>;
}

interface OverhaulState {
    pub: OverhaulSharedPublic;
    liveVals: Record<string, Record<string, number | undefined> | undefined>;
    persistentStacks: Record<string, number | undefined>;
    elitePermKillCreditsThisRound: number;
    elitePermKillDecisionByVictim: Record<number, { at: number; allowed: boolean } | undefined>;
    procMaskByEnt: Record<number, number | undefined>;
    tempAtkScalePctByEnt: Record<number, number | undefined>;
    activeTempAtkScales: number;
    pendingProjAtkScaleByPair: Record<number, PendingProjAtkScale | undefined>;
    activeProjAtkScales: number;
    procDepth: number;
    intrinsicHooksByAb: Record<string, string[] | undefined>;
    intrinsicOverhaulIdByMod: Record<string, string | undefined>;
    activeIntrinsicModsByEnt: Record<number, ActiveIntrinsicModsRec | undefined>;
    damageFilterHooks: OverhaulHookHandler[];
    damageFilterHooksById: Record<string, OverhaulHookHandler | undefined>;
    damageFilterHookActiveById: Record<string, boolean | undefined>;
    vecTargetByAbIdx: Record<number, VectorOrderRec | undefined>;
    motionCancelByKey: Record<string, (() => void) | undefined>;
    roundCleanupCbs: Record<string, (() => void) | undefined>;
    persistentStackSyncCbs: Array<() => void>;
    persistentStackSyncByKey: Record<string, (() => void) | undefined>;
    timers: ScheduledTimerEntry[];
    timersRunning: boolean;
    timersNextWakeAt: number;
    orbits: OrbitSlot[];
    trails: TrailGroupSlot[];
    projs: LinearProjSlot[];
    projSeq: number;
    spatialRunning: boolean;
    broodSpiderSpawnedThisRound: boolean;
    transientEnts: CBaseEntity[];
    enemyScratch: CDOTA_BaseNPC[];
    spatialEnemyScratch: CDOTA_BaseNPC[];
    vecPos: Vector;
    vecFwd: Vector;
    linearProjOptsScratch: CreateLinearProjectileOptions;
    lazyBridge?: LazyRosterBridge;
    lazyNoDraw?: LazyNoDrawLease;
    lazyArbiter?: { readonly inSyntheticCast?: boolean };
    routerCarrierGood?: CDOTA_BaseNPC;
    routerAbGood?: CDOTABaseAbility;
    routerCarrierBad?: CDOTA_BaseNPC;
    routerAbBad?: CDOTABaseAbility;
    clientParsedRev: number;
    clientLastCheckFrame: number;
    clientLiveVals: Record<string, Record<string, number | undefined> | undefined>;
    idByRuntimeAb: Record<string, string | undefined>;
    barrierFuncs?: ModifierFunction[];
    msSlowFuncs?: ModifierFunction[];
    routerStates?: Partial<Record<ModifierState, boolean>>;
}

const FFI = {
    spawnProp(this: void, model: string, origin: Vector, idle: string): CBaseAnimatingActivity | undefined {
        return SpawnEntityFromTableSynchronous("prop_dynamic", {
            model, origin, DefaultAnim: idle, solid: 0,
        }) as CBaseAnimatingActivity | undefined;
    },
    performAttack(
        this: void,
        attacker: CDOTA_BaseNPC,
        target: CDOTA_BaseNPC,
        useCastAtkOrb: boolean,
        processProcs: boolean,
        useProjectile: boolean,
    ): void {
        attacker.PerformAttack(target, useCastAtkOrb, processProcs, true, true, useProjectile, false, false);
    },
    createUnit(
        this: void,
        unitName: string,
        pos: Vector,
        owner: CDOTA_BaseNPC,
        team: DotaTeam,
    ): CDOTA_BaseNPC | undefined {
        return CreateUnitByName(unitName, pos, true, owner, owner, team);
    },
    srvRequire<T>(this: void, modName: string): T {
        return require(modName) as T;
    },
    runTimerFn(this: void, fn: () => number | undefined): number | undefined {
        return fn();
    },
    runCleanupCb(this: void, cb: () => void): void {
        cb();
    },
    dealSpellDamageSafe(
        this: void,
        attacker: CDOTA_BaseNPC,
        victim: CDOTA_BaseNPC,
        ability: CDOTABaseAbility | undefined,
        amount: number,
        dmgType: DamageTypes,
        dmgFlags: DamageFlag,
    ): number {
        const hub = Tw.getItemEventHub();
        if (hub !== undefined) {
            return hub.dealSafeDamage(attacker, victim, ability, amount, dmgType, dmgFlags);
        }
        return ApplyDamage({
            attacker,
            victim,
            ability,
            damage: amount,
            damage_type: dmgType,
            damage_flags: dmgFlags,
        });
    },
};

const Int = {
    makeOrbitSlot(): OrbitSlot {
        return {
            active: false,
            overhaulId: "",
            owner: undefined,
            caster: undefined,
            ability: undefined,
            team: DotaTeam.GOODGUYS,
            ox: 0,
            oy: 0,
            oz: 128,
            radius: 200,
            radPerSec: 3.14,
            hitRadius: 110,
            dmg: 0,
            dmgType: DamageTypes.PURE,
            silenceDur: 0,
            slowPct: 0,
            slowDur: 0,
            enemyIcd: 0.5,
            maxHits: 0,
            maxOrbitsRad: 0,
            orbitStyle: "STANDARD",
            lastAdvanceAt: 0,
            expiresAt: 0,
            nextHitCheckAt: 0,
            snapMult: undefined,
            wheels: [],
        };
    },

    createOverhaulState(): OverhaulState {
        const orbits: OrbitSlot[] = [];
        const trails: TrailGroupSlot[] = [];
        const projs: LinearProjSlot[] = [];
        if (Tw.IS_SRV) {
            for (let i = 0; i < 36; i++) {
                orbits[i] = Int.makeOrbitSlot();
            }
            for (let i = 0; i < 24; i++) {
                trails[i] = {
                    active: false,
                    caster: undefined,
                    ability: undefined,
                    team: DotaTeam.GOODGUYS,
                    cx: 0,
                    cy: 0,
                    boundRadius: 1050,
                    widthSq: 19600,
                    dmgPerTick: 0,
                    dmgType: DamageTypes.MAGICAL,
                    tickInterval: 0.5,
                    maxStacks: 1,
                    nextTickAt: 0,
                    expiresAt: 0,
                    snapMult: undefined,
                    segCount: 0,
                    segs: [],
                    pfxs: [],
                };
            }
            for (let i = 0; i < 64; i++) {
                projs[i] = {
                    active: false,
                    gen: 1,
                    caster: undefined,
                    ability: undefined,
                    team: DotaTeam.GOODGUYS,
                    dmg: 0,
                    dmgType: DamageTypes.MAGICAL,
                    auxA: 0,
                    auxB: 0,
                    auxC: 0,
                    stopOnHeroOrElite: false,
                    ignoreEntIdx: -1,
                    expiresAt: 0,
                    snapMult: undefined,
                    onHit: undefined,
                };
            }
        }
        return {
            pub: { wardSkipDeathByEnt: {} },
            liveVals: {},
            persistentStacks: {},
            elitePermKillCreditsThisRound: 0,
            elitePermKillDecisionByVictim: {},
            procMaskByEnt: {},
            tempAtkScalePctByEnt: {},
            activeTempAtkScales: 0,
            pendingProjAtkScaleByPair: {},
            activeProjAtkScales: 0,
            procDepth: 0,
            intrinsicHooksByAb: {},
            intrinsicOverhaulIdByMod: {},
            activeIntrinsicModsByEnt: {},
            damageFilterHooks: [],
            damageFilterHooksById: {},
            damageFilterHookActiveById: {},
            vecTargetByAbIdx: {},
            motionCancelByKey: {},
            roundCleanupCbs: {},
            persistentStackSyncCbs: [],
            persistentStackSyncByKey: {},
            timers: [],
            timersRunning: false,
            timersNextWakeAt: 1e18,
            orbits,
            trails,
            projs,
            projSeq: 1,
            spatialRunning: false,
            broodSpiderSpawnedThisRound: false,
            transientEnts: [],
            enemyScratch: [],
            spatialEnemyScratch: [],
            vecPos: Vector(0, 0, 0),
            vecFwd: Vector(0, 0, 0),
            linearProjOptsScratch: {
                Ability: undefined as unknown as CDOTABaseAbility,
                EffectName: "",
                vSpawnOrigin: Vector(0, 0, 0),
                fDistance: 0,
                fStartRadius: 0,
                fEndRadius: 0,
                Source: undefined,
                bHasFrontalCone: false,
                iUnitTargetTeam: UnitTargetTeam.ENEMY,
                iUnitTargetFlags: UnitTargetFlags.NONE,
                iUnitTargetType: UnitTargetType.HERO + UnitTargetType.BASIC,
                fExpireTime: 0,
                vVelocity: Vector(0, 0, 0),
                bProvidesVision: false,
                ExtraData: undefined,
            },
            clientParsedRev: -1,
            clientLastCheckFrame: -1,
            clientLiveVals: {},
            idByRuntimeAb: {},
        };
    },

    rebuildActiveDamageFilterHooks(): void {
        const out = S.damageFilterHooks;
        out.length = 0;
        for (const [id, h] of pairs(S.damageFilterHooksById)) {
            if (h !== undefined && S.damageFilterHookActiveById[id] === true) {
                out.push(h);
            }
        }
        Int.recomputeHookActiveCount();
    },

    recomputeHookActiveCount(): void {
        if (!Tw.IS_SRV) return;
        OverhaulHooks.activeCount =
            S.damageFilterHooks.length +
            S.activeTempAtkScales +
            S.activeProjAtkScales;
    },

    safeAbilityCaster(ab: CDOTABaseAbility | undefined): CDOTA_BaseNPC | undefined {
        return ab !== undefined && !ab.IsNull() ? ab.GetCaster() : undefined;
    },

    resolveFxOwner(owner: CBaseEntity | undefined, fallback?: CBaseEntity): CBaseEntity | undefined {
        if (owner !== undefined && !owner.IsNull()) {
            if (typeof (owner as CDOTA_BaseNPC).IsHero === "function") {
                return resolveIllusionOwnerHero(owner as CDOTA_BaseNPC) ?? owner;
            }
            return owner;
        }
        return fallback !== undefined && !fallback.IsNull() ? fallback : undefined;
    },

    isUnitCombatActiveAndUndefeated(u: CDOTA_BaseNPC | undefined): boolean {
        if (u === undefined || u.IsNull() || !u.IsAlive() || u.IsOutOfGame()) return false;
        const idx = entIdxOf(u);
        const soa = (globalThis as unknown as { __otUnitStateSoA?: { flags: Record<number, number> } }).__otUnitStateSoA;
        if (idx >= 0 && soa !== undefined) {
            if (((soa.flags[idx] ?? 0) & (Tw.TwUnitFlag.DEFEATED | Tw.TwUnitFlag.BANISHED)) !== 0) {
                return false;
            }
        }
        return true;
    },

    syncClientWireOverridesIfNeeded(): void {
        if (Tw.IS_SRV || typeof CustomNetTables === "undefined") return;
        if (typeof GetFrameCount === "function") {
            const frame = GetFrameCount();
            if (frame === S.clientLastCheckFrame) return;
            S.clientLastCheckFrame = frame;
        }
        const tbl = CustomNetTables.GetTableValue("ot_omg_upgrades", "commander") as
            | (OtOmgUpgradesNetTable & { overhaul_csv?: string })
            | undefined;
        if (tbl === undefined) return;
        const rev = tbl.rev ?? 0;
        if (rev === S.clientParsedRev) return;
        S.clientParsedRev = rev;
        S.clientLiveVals = {};
        const raw = tbl.overhaul_csv ?? "";
        if (raw === "") return;
        const parts = raw.split("|");
        for (let i = 0; i < parts.length; i++) {
            const entry = parts[i];
            if (entry === "") continue;
            const cols = entry.split(":");
            if (cols.length === 4 && cols[0] === "V") {
                const v = tonumber(cols[3]);
                if (v !== undefined) {
                    (S.clientLiveVals[cols[1]] ??= {})[cols[2]] = v;
                }
            }
        }
    },

    ensureSpatialThinkerRunning(): void {
        if (!Tw.IS_SRV || S.spatialRunning) return;
        const mode = GameRules?.GetGameModeEntity();
        if (mode === undefined || mode.IsNull()) return;
        S.spatialRunning = true;
        mode.SetContextThink("OtOverhaulSpatialThink", () => Int.stepSpatialManagerTick(), 0.05);
    },

    releaseWheelParticles(slot: OrbitSlot): void {
        for (let i = 0; i < slot.wheels.length; i++) {
            const pfx = slot.wheels[i].pfx;
            if (pfx !== undefined) {
                ParticleManager.DestroyParticle(pfx, false);
                ParticleManager.ReleaseParticleIndex(pfx);
                slot.wheels[i].pfx = undefined;
            }
        }
        slot.wheels.length = 0;
    },

    releaseOrbitSlot(slot: OrbitSlot): void {
        slot.active = false;
        slot.owner = undefined;
        slot.caster = undefined;
        slot.ability = undefined;
        slot.snapMult = undefined;
        Int.releaseWheelParticles(slot);
    },

    releaseTrailParticles(slot: TrailGroupSlot): void {
        for (let i = 0; i < slot.pfxs.length; i++) {
            ParticleManager.DestroyParticle(slot.pfxs[i], false);
            ParticleManager.ReleaseParticleIndex(slot.pfxs[i]);
        }
        slot.pfxs.length = 0;
        slot.segCount = 0;
    },

    releaseTrailSlot(slot: TrailGroupSlot): void {
        slot.active = false;
        slot.caster = undefined;
        slot.ability = undefined;
        slot.snapMult = undefined;
        Int.releaseTrailParticles(slot);
    },

    clearProjSlot(slot: LinearProjSlot): void {
        slot.active = false;
        slot.caster = undefined;
        slot.ability = undefined;
        slot.snapMult = undefined;
        slot.onHit = undefined;
    },

    distSqPointToSegment(px: number, py: number, s: FireTrailSegment): number {
        const vx = s.x1 - s.x0;
        const vy = s.y1 - s.y0;
        const wx = px - s.x0;
        const wy = py - s.y0;
        const c1 = wx * vx + wy * vy;
        if (c1 <= 0) return wx * wx + wy * wy;
        const c2 = vx * vx + vy * vy;
        if (c2 <= c1) {
            const dx = px - s.x1;
            const dy = py - s.y1;
            return dx * dx + dy * dy;
        }
        const t = c1 / c2;
        const bx = s.x0 + t * vx;
        const by = s.y0 + t * vy;
        const dx = px - bx;
        const dy = py - by;
        return dx * dx + dy * dy;
    },

    stepOverhaulTimers(): number | undefined {
        const now = GameRules.GetGameTime();
        let nextDue = 1e18;
        let i = 0;
        while (i < S.timers.length) {
            const t = S.timers[i];
            if (now >= t.dueAt - 0.001) {
                const [ok, res] = pcall(FFI.runTimerFn, t.fn);
                if (S.timers[i] !== t) {
                    continue;
                }
                if (ok && typeof res === "number" && res > 0) {
                    t.dueAt = now + res;
                    if (t.dueAt < nextDue) nextDue = t.dueAt;
                    i += 1;
                } else {
                    const lastIdx = S.timers.length - 1;
                    if (i < lastIdx) S.timers[i] = S.timers[lastIdx];
                    S.timers.pop();
                }
            } else {
                if (t.dueAt < nextDue) nextDue = t.dueAt;
                i += 1;
            }
        }
        if (S.timers.length === 0) {
            S.timersRunning = false;
            S.timersNextWakeAt = 1e18;
            return undefined;
        }
        S.timersNextWakeAt = nextDue;
        return math.max(0.02, nextDue - now);
    },

    stepOrbits(now: number): boolean {
        let anyActive = false;
        const pos = S.vecPos;
        const fwd = S.vecFwd;
        for (let sIdx = 0; sIdx < S.orbits.length; sIdx++) {
            const slot = S.orbits[sIdx];
            if (!slot.active) continue;
            const owner = slot.owner;
            if (owner !== undefined) {
                if (owner.IsNull() || !owner.IsAlive()) {
                    Int.releaseOrbitSlot(slot);
                    continue;
                }
                const op = owner.GetAbsOrigin();
                slot.ox = op.x;
                slot.oy = op.y;
                slot.oz = op.z;
            } else {
                const cRef = Int.safeAbilityCaster(slot.ability) ?? slot.caster;
                if (cRef === undefined || cRef.IsNull()) {
                    Int.releaseOrbitSlot(slot);
                    continue;
                }
            }
            if ((slot.expiresAt > 0 && now >= slot.expiresAt) || slot.wheels.length === 0) {
                Int.releaseOrbitSlot(slot);
                continue;
            }
            anyActive = true;
            const nWheels = slot.wheels.length;
            const dt = now - slot.lastAdvanceAt;
            slot.lastAdvanceAt = now;
            const stepRad = slot.radPerSec * dt;
            const spacing = (2 * math.pi) / nWheels;
            const settle = nWheels > 1 ? 1 - 0.65 ** (dt / 0.05) : 0;
            const sign = slot.radPerSec >= 0 ? 1 : -1;

            for (let wIdx = 0; wIdx < nWheels; wIdx++) {
                const w = slot.wheels[wIdx];
                w.curAngle += stepRad;
                w.angleAccum += math.abs(stepRad);
                if (wIdx > 0) {
                    const err = slot.wheels[0].curAngle + spacing * wIdx - w.curAngle;
                    const turn = 2 * math.pi;
                    w.curAngle += (err - turn * math.floor(err / turn + 0.5)) * settle;
                }
                const ux = math.cos(w.curAngle);
                const uy = math.sin(w.curAngle);
                w.wx = slot.ox + ux * slot.radius;
                w.wy = slot.oy + uy * slot.radius;
                if (w.pfx !== undefined) {
                    pos.x = w.wx;
                    pos.y = w.wy;
                    if (slot.orbitStyle === "FACING_CENTER") {
                        pos.z = slot.oz + 48;
                        ParticleManager.SetParticleControl(w.pfx, 0, pos);
                    } else if (slot.orbitStyle === "GROUND_DISC") {
                        pos.z = slot.oz;
                        ParticleManager.SetParticleControl(w.pfx, 0, pos);
                        pos.z = slot.oz + 75;
                        ParticleManager.SetParticleControl(w.pfx, 3, pos);
                    } else {
                        pos.z = slot.oz + 48;
                        fwd.x = -uy * sign;
                        fwd.y = ux * sign;
                        fwd.z = 0;
                        ParticleManager.SetParticleControlTransformForward(w.pfx, 0, pos, fwd);
                    }
                }
            }

            if (now >= slot.nextHitCheckAt) {
                slot.nextHitCheckAt = now + 0.1;
                const casterEnt = Int.safeAbilityCaster(slot.ability) ?? owner ?? slot.caster;
                if (casterEnt === undefined || casterEnt.IsNull()) {
                    Int.releaseOrbitSlot(slot);
                    continue;
                }
                const liveAb = slot.ability !== undefined && !slot.ability.IsNull() ? slot.ability : undefined;
                pos.x = slot.ox;
                pos.y = slot.oy;
                pos.z = slot.oz;
                const enemies = queryOverhaulEnemies(
                    slot.team,
                    pos,
                    slot.radius + slot.hitRadius + 40,
                    slot.dmgType === DamageTypes.MAGICAL,
                    false,
                    S.spatialEnemyScratch,
                );
                const hitSq = slot.hitRadius * slot.hitRadius;
                for (let wIdx = slot.wheels.length - 1; wIdx >= 0; wIdx--) {
                    const w = slot.wheels[wIdx];
                    for (let eIdx = 0; eIdx < enemies.length; eIdx++) {
                        const e = enemies[eIdx];
                        if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable()) continue;
                        if (slot.dmgType === DamageTypes.MAGICAL && e.IsMagicImmune()) continue;
                        const entKey = entIdxOf(e);
                        if (entKey < 0) continue;
                        if (now - (w.hitStampByEnt[entKey] ?? -99) < slot.enemyIcd) continue;
                        const ep = e.GetAbsOrigin();
                        const dx = ep.x - w.wx;
                        const dy = ep.y - w.wy;
                        if (dx * dx + dy * dy <= hitSq) {
                            w.hitStampByEnt[entKey] = now;
                            w.hitsDone += 1;
                            if (slot.snapMult !== undefined) {
                                dealPreScaledOverhaulSpellDamage(
                                    {
                                        attacker: casterEnt,
                                        victim: e,
                                        ability: liveAb,
                                        damage: slot.dmg,
                                        damage_type: slot.dmgType,
                                    },
                                    slot.snapMult,
                                );
                            } else {
                                dealOverhaulSpellDamage(casterEnt, e, liveAb, slot.dmg, slot.dmgType);
                            }
                            if (slot.silenceDur > 0 && !e.IsNull() && e.IsAlive()) {
                                e.AddNewModifier(casterEnt, liveAb, "modifier_silence", {
                                    duration: Tw.scaleEnemyDebuffDur(casterEnt, e, slot.silenceDur),
                                });
                            }
                            if (slot.slowPct > 0 && slot.slowDur > 0 && !e.IsNull() && e.IsAlive()) {
                                applyGenericMsSlow(e, casterEnt, liveAb, slot.slowPct, slot.slowDur);
                            }
                            if (slot.maxHits > 0 && w.hitsDone >= slot.maxHits) break;
                        }
                    }
                    const hitCapped = slot.maxHits > 0 && w.hitsDone >= slot.maxHits;
                    const orbitCapped = slot.maxOrbitsRad > 0 && w.angleAccum >= slot.maxOrbitsRad;
                    if (hitCapped || orbitCapped) {
                        if (w.pfx !== undefined) {
                            ParticleManager.DestroyParticle(w.pfx, false);
                            ParticleManager.ReleaseParticleIndex(w.pfx);
                            w.pfx = undefined;
                        }
                        table.remove(slot.wheels, wIdx + 1);
                    }
                }
                if (slot.wheels.length === 0) Int.releaseOrbitSlot(slot);
            }
        }
        return anyActive;
    },

    stepTrails(now: number): boolean {
        let anyActive = false;
        const pos = S.vecPos;
        for (let tIdx = 0; tIdx < S.trails.length; tIdx++) {
            const tr = S.trails[tIdx];
            if (!tr.active) continue;
            if (now >= tr.expiresAt || tr.caster === undefined || tr.caster.IsNull()) {
                Int.releaseTrailSlot(tr);
                continue;
            }
            anyActive = true;
            if (now >= tr.nextTickAt) {
                tr.nextTickAt = now + tr.tickInterval;
                pos.x = tr.cx;
                pos.y = tr.cy;
                pos.z = 128;
                const liveAb = tr.ability !== undefined && !tr.ability.IsNull() ? tr.ability : undefined;
                const enemies = queryOverhaulEnemies(
                    tr.team,
                    pos,
                    tr.boundRadius,
                    tr.dmgType === DamageTypes.MAGICAL,
                    false,
                    S.spatialEnemyScratch,
                );
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable()) continue;
                    if (tr.dmgType === DamageTypes.MAGICAL && e.IsMagicImmune()) continue;
                    const ep = e.GetAbsOrigin();
                    let stacks = 0;
                    for (let s = 0; s < tr.segCount; s++) {
                        if (Int.distSqPointToSegment(ep.x, ep.y, tr.segs[s]) <= tr.widthSq) {
                            stacks += 1;
                            if (stacks >= tr.maxStacks) break;
                        }
                    }
                    if (stacks > 0) {
                        if (tr.snapMult !== undefined) {
                            dealPreScaledOverhaulSpellDamage(
                                {
                                    attacker: tr.caster,
                                    victim: e,
                                    ability: liveAb,
                                    damage: tr.dmgPerTick * stacks,
                                    damage_type: tr.dmgType,
                                },
                                tr.snapMult,
                            );
                        } else {
                            dealOverhaulSpellDamage(tr.caster, e, liveAb, tr.dmgPerTick * stacks, tr.dmgType);
                        }
                    }
                }
            }
        }
        return anyActive;
    },

    stepSpatialManagerTick(): number | undefined {
        const now = GameRules.GetGameTime();
        const hasOrbits = Int.stepOrbits(now);
        const hasTrails = Int.stepTrails(now);
        S.spatialEnemyScratch.length = 0;
        if (!hasOrbits && !hasTrails) {
            S.spatialRunning = false;
            return undefined;
        }
        return 0.05;
    },

    getRouterAbility(team: DotaTeam): CDOTABaseAbility | undefined {
        if (!Tw.IS_SRV) return undefined;
        const isBad = team === DotaTeam.BADGUYS;
        const cachedAb = isBad ? S.routerAbBad : S.routerAbGood;
        let carrier = isBad ? S.routerCarrierBad : S.routerCarrierGood;
        if (cachedAb !== undefined && !cachedAb.IsNull() && carrier !== undefined && !carrier.IsNull()) {
            return cachedAb;
        }

        const wantTeam = isBad ? DotaTeam.BADGUYS : DotaTeam.GOODGUYS;
        if (carrier === undefined || carrier.IsNull() || carrier.GetTeamNumber() !== wantTeam) {
            carrier = CreateUnitByName("npc_ot_omg_vfx_carrier", Vector(0, -4864, 128), false, undefined, undefined, wantTeam);
            if (carrier !== undefined && !carrier.IsNull()) {
                acquireNoDraw(carrier, "overhaul_router");
                carrier.AddNewModifier(carrier, undefined, modifier_ot_oh_router_state.name, {});
                const cIdx = entIdxOf(carrier);
                const soa = (globalThis as unknown as { __otUnitStateSoA?: { flags: Record<number, number> } })
                    .__otUnitStateSoA;
                if (cIdx >= 0 && soa !== undefined) {
                    soa.flags[cIdx] =
                        (soa.flags[cIdx] ?? 0) | Tw.TwUnitFlag.PERSISTENT | Tw.TwUnitFlag.OMG_PROXY | (1 << 10);
                }
            }
        }
        if (carrier === undefined || carrier.IsNull()) return undefined;
        if (isBad) S.routerCarrierBad = carrier;
        else S.routerCarrierGood = carrier;

        let rAb = carrier.FindAbilityByName("ot_overhaul_proj_router");
        if (rAb === undefined || rAb.IsNull()) rAb = carrier.AddAbility("ot_overhaul_proj_router");
        if (rAb !== undefined && !rAb.IsNull()) {
            if (rAb.GetLevel() < 1) rAb.SetLevel(1);
            if (isBad) S.routerAbBad = rAb;
            else S.routerAbGood = rAb;
        }
        return isBad ? S.routerAbBad : S.routerAbGood;
    },

    notifyCommanderOverhaulRefreshIfNeeded(unit: CDOTA_BaseNPC): void {
        if (!Tw.IS_SRV || unit.IsNull()) return;
        const host = getRuntimeHost();
        if (host !== undefined && host.getCommander() === unit) {
            host.onOmgLoadoutMutated?.();
            host.markNetDirty(64 | 128);
        }
    },

    isIntrinsicModOverhaulActive(unit: CDOTA_BaseNPC, _abNm: string, _modName: string): boolean {
        return isOverhaulActiveForUnit(unit);
    },

    isDeactivatedKezInnateEquipped(unit: CDOTA_BaseNPC, ab: CDOTABaseAbility): boolean {
        if (ab.GetLevel() <= 0) return false;
        const host = getRuntimeHost();
        if (
            host !== undefined &&
            (unit === host.getCommander() || (host.isMirageDuelActive() && unit === host.getActiveBoss()))
        ) {
            const kezAb = unit.FindAbilityByName("kez_switch_weapons");
            return kezAb !== undefined && !kezAb.IsNull() && kezAb.GetLevel() > 0;
        }
        return true;
    },

    summonFallbacks: [
        "npc_dota_furion_treant",
        "npc_dota_creep_goodguys_melee",
    ] as readonly string[],

    runPersistentStackSyncCallbacks(): void {
        if (!Tw.IS_SRV) return;
        for (let i = 0; i < S.persistentStackSyncCbs.length; i++) {
            pcall(FFI.runCleanupCb, S.persistentStackSyncCbs[i]);
        }
        for (const [_k, cb] of pairs(S.persistentStackSyncByKey)) {
            if (cb !== undefined) pcall(FFI.runCleanupCb, cb);
        }
    },
};

const gState = globalThis as unknown as { __otOverhaulStateV2?: OverhaulState };
const S: OverhaulState = (() => {
    if (!Tw.IS_SRV) return Int.createOverhaulState();
    const prev = gState.__otOverhaulStateV2;
    if (prev !== undefined) {
        prev.lazyBridge = undefined;
        // Live casts can survive a script reload from the fixed-step spatial manager.
        const now = GameRules.GetGameTime();
        for (const orbit of prev.orbits) {
            orbit.lastAdvanceAt ??= now;
            const legacyOrbit = orbit as OrbitSlot & { isChakram?: boolean };
            orbit.orbitStyle ??=
                legacyOrbit.isChakram === true || orbit.overhaulId === "shredder_spiked_plating"
                    ? "GROUND_DISC"
                    : "STANDARD";
        }
        prev.spatialRunning = false;
        prev.timersRunning = false;
        prev.timersNextWakeAt = 1e18;
        prev.timers ??= [];
        prev.timers.length = 0;
        prev.damageFilterHooksById ??= {};
        prev.damageFilterHookActiveById ??= {};
        if (prev.damageFilterHooks !== undefined) {
            for (let i = 0; i < prev.damageFilterHooks.length; i++) {
                const h = prev.damageFilterHooks[i];
                if (h !== undefined && prev.damageFilterHooksById[h.id] === undefined) {
                    prev.damageFilterHooksById[h.id] = h;
                }
            }
        }
        prev.activeTempAtkScales ??= 0;
        prev.pendingProjAtkScaleByPair ??= {};
        prev.activeProjAtkScales ??= 0;
        prev.vecTargetByAbIdx ??= {};
        prev.roundCleanupCbs ??= {};
        prev.persistentStackSyncCbs = [];
        prev.persistentStackSyncByKey = {};
        prev.idByRuntimeAb = {};
        prev.intrinsicOverhaulIdByMod ??= {};
        prev.activeIntrinsicModsByEnt ??= {};
        prev.elitePermKillCreditsThisRound ??= 0;
        prev.elitePermKillDecisionByVictim ??= {};
        while (prev.orbits.length < 36) {
            prev.orbits.push(Int.makeOrbitSlot());
        }
        prev.spatialEnemyScratch ??= [];
        prev.vecPos ??= Vector(0, 0, 0);
        prev.vecFwd ??= Vector(0, 0, 0);
        prev.clientLastCheckFrame ??= -1;
        prev.linearProjOptsScratch ??= Int.createOverhaulState().linearProjOptsScratch;
        return prev;
    }
    const created = Int.createOverhaulState();
    gState.__otOverhaulStateV2 = created;
    return created;
})();

export const OHS: OverhaulSharedPublic = S.pub;

export function entIdxOf(u: CBaseEntity | undefined): number {
    if (u === undefined || u.IsNull() || typeof u.entindex !== "function") return -1;
    return u.entindex() as number;
}
export const uEntIdx = entIdxOf;

let readVitalFraction: typeof import("../ai/iaus_core").getCachedVitalFraction | undefined;

/** The client VM never loads tactical AI. A cold cache leaves the toggle
 * decision pending until the next sample. */
export function getCachedVitalFraction(unit: CDOTA_BaseNPC, mana = false): number | undefined {
    if (!Tw.IS_SRV) return;
    readVitalFraction ??= FFI.srvRequire<typeof import("../ai/iaus_core")>("units.ai.iaus_core").getCachedVitalFraction;
    return readVitalFraction(unit, mana);
}

export function getRosterBridgeLazy(): LazyRosterBridge | undefined {
    if (!Tw.IS_SRV) return undefined;
    if (S.lazyBridge === undefined) {
        const [okD, drMod] = pcall(FFI.srvRequire, "units.unit_dresser");
        const [okL, lcMod] = pcall(FFI.srvRequire, "core.entity_lifecycle");
        const [okB, bgMod] = pcall(FFI.srvRequire, "core.bogg_roll");
        const dr = okD ? (drMod as Record<string, any>) : undefined;
        const lc = okL ? (lcMod as Record<string, any>) : undefined;
        const bg = okB ? (bgMod as Record<string, any>) : undefined;
        if (dr !== undefined || lc !== undefined) {
            S.lazyBridge = {
                applyExactPaddedHull(unit, padded, fallback) {
                    dr?.applyExactPaddedHull?.(unit, padded, fallback);
                },
                markEnemyGlobalHunterAwake(_idx) {
                    // Small-grid arena units engage immediately with no ambush wake state.
                },
                mountBoggRoll(body, radius, tumble, tilt) {
                    return bg?.mountBoggRoll?.(body, radius, tumble, tilt);
                },
                resolveHeroFallbackRig(heroNpc) {
                    return dr?.resolveHeroFallbackRig?.(heroNpc) ?? "";
                },
                findDressedAttachment(unit, name) {
                    return dr?.findDressedAttachment?.(unit, name);
                },
                safeRemoveEntity(ent) {
                    lc?.safeRemoveEntity?.(ent);
                },
                safeRemoveEntitiesBatch(ents) {
                    lc?.safeRemoveEntitiesBatch?.(ents);
                },
                dressSpawnedIllusionOrClone(unit, sourceHero, ownerHero) {
                    dr?.dressSpawnedIllusionOrClone?.(unit, sourceHero, ownerHero);
                },
            };
        }
    }
    return S.lazyBridge;
}

export function getNoDrawLeaseLazy(): LazyNoDrawLease | undefined {
    if (!Tw.IS_SRV) return undefined;
    if (S.lazyNoDraw === undefined) {
        const [ok, mod] = pcall(FFI.srvRequire, "core.nodraw_lease");
        if (ok && mod !== undefined) S.lazyNoDraw = mod as LazyNoDrawLease;
    }
    return S.lazyNoDraw;
}

export function acquireNoDraw(ent: CBaseEntity | undefined, reason: string): void {
    if (!Tw.IS_SRV || ent === undefined || ent.IsNull()) return;
    const nd = getNoDrawLeaseLazy();
    if (nd !== undefined) {
        nd.acquireNoDraw(ent, reason);
    }
}

export function releaseNoDraw(ent: CBaseEntity | undefined, reason: string): void {
    if (!Tw.IS_SRV || ent === undefined || ent.IsNull()) return;
    const nd = getNoDrawLeaseLazy();
    if (nd !== undefined) {
        nd.releaseNoDraw(ent, reason);
    }
}

export function getLiveMainCommander(): CDOTA_BaseNPC_Hero | undefined {
    if (!Tw.IS_SRV) return undefined;
    const cmd = getRuntimeHost()?.getCommander();
    return cmd !== undefined && !cmd.IsNull() ? cmd : undefined;
}

export function grantOverhaulAbilityGold(amount: number, _anchor?: CDOTA_BaseNPC): void {
    if (!Tw.IS_SRV || amount <= 0) return;
    getRuntimeHost()?.grantGold(amount, "ability");
}

export function unwrapProxyOnly(caster: CDOTA_BaseNPC): CDOTA_BaseNPC {
    if (!Tw.IS_SRV || caster.IsNull()) return caster;
    const idx = entIdxOf(caster);
    const soa = (globalThis as unknown as { __otUnitStateSoA?: { flags: Record<number, number> } }).__otUnitStateSoA;
    if (idx >= 0 && soa !== undefined && ((soa.flags[idx] ?? 0) & Tw.TwUnitFlag.OMG_PROXY) !== 0) {
        const owner = caster.GetOwnerEntity() as CDOTA_BaseNPC | undefined;
        if (owner !== undefined && !owner.IsNull()) {
            return owner;
        }
    }
    return caster;
}

export function isUnitDefeatedOrDead(u: CDOTA_BaseNPC | undefined): boolean {
    if (u === undefined || u.IsNull() || !u.IsAlive()) return true;
    const idx = entIdxOf(u);
    const soa = (globalThis as unknown as { __otUnitStateSoA?: { flags: Record<number, number> } }).__otUnitStateSoA;
    return (
        idx >= 0 &&
        soa !== undefined &&
        (((soa.flags[idx] ?? 0) & (Tw.TwUnitFlag.DEFEATED | Tw.TwUnitFlag.BANISHED)) !== 0)
    );
}

export function isActiveCombatOrFreePractice(u: CDOTA_BaseNPC | undefined, allowDead = false): boolean {
    if (!Tw.IS_SRV || u === undefined || u.IsNull()) return false;
    return Tw.getItemEventHub()?.isUnitInActiveCombat(u, allowDead) === true || Tw.isUnitInPrepFreePractice(u);
}

export function resolveTangibleAllyAnchor(caster: CDOTA_BaseNPC): CDOTA_BaseNPC {
    if (!Tw.IS_SRV || caster.IsNull()) return caster;
    const idx = entIdxOf(caster);
    const soa = (globalThis as unknown as { __otUnitStateSoA?: { flags: Record<number, number> } }).__otUnitStateSoA;
    if (idx >= 0 && soa !== undefined && ((soa.flags[idx] ?? 0) & Tw.TwUnitFlag.OMG_PROXY) !== 0) {
        const owner = caster.GetOwnerEntity() as CDOTA_BaseNPC | undefined;
        if (Int.isUnitCombatActiveAndUndefeated(owner)) {
            return owner!;
        }
        if (caster.GetTeamNumber() === DotaTeam.GOODGUYS) {
            const cmd = getLiveMainCommander();
            if (Int.isUnitCombatActiveAndUndefeated(cmd)) return cmd!;
        }
    }
    return caster;
}

export function isSyntheticOrProxyCast(caster: CDOTA_BaseNPC | undefined): boolean {
    if (!Tw.IS_SRV || caster === undefined || caster.IsNull()) return false;
    const idx = entIdxOf(caster);
    const soa = (globalThis as unknown as { __otUnitStateSoA?: { flags: Record<number, number> } }).__otUnitStateSoA;
    if (idx >= 0 && soa !== undefined && ((soa.flags[idx] ?? 0) & Tw.TwUnitFlag.OMG_PROXY) !== 0) {
        return true;
    }
    if (S.lazyArbiter === undefined) {
        const [ok, mod] = pcall(FFI.srvRequire, "omg.omg_arbiter");
        if (ok && mod !== undefined) S.lazyArbiter = mod as { readonly inSyntheticCast?: boolean };
    }
    return S.lazyArbiter?.inSyntheticCast === true;
}

export function resolveIllusionOwnerHero(caster: CDOTA_BaseNPC | undefined): CDOTA_BaseNPC_Hero | undefined {
    if (!Tw.IS_SRV || caster === undefined || caster.IsNull()) return undefined;
    let actor: CDOTA_BaseNPC = caster;
    const idx = entIdxOf(caster);
    const soa = (globalThis as unknown as { __otUnitStateSoA?: { flags: Record<number, number> } }).__otUnitStateSoA;
    if (idx >= 0 && soa !== undefined && ((soa.flags[idx] ?? 0) & Tw.TwUnitFlag.OMG_PROXY) !== 0) {
        const ow = caster.GetOwnerEntity() as CDOTA_BaseNPC | undefined;
        if (ow !== undefined && !ow.IsNull() && ow.GetTeamNumber() === caster.GetTeamNumber()) {
            actor = ow;
        }
    }
    if (actor.IsHero()) {
        return actor as CDOTA_BaseNPC_Hero;
    }
    const directOwner = caster.GetOwnerEntity() as CDOTA_BaseNPC | undefined;
    if (
        directOwner !== undefined &&
        !directOwner.IsNull() &&
        directOwner.GetTeamNumber() === caster.GetTeamNumber() &&
        typeof directOwner.IsHero === "function" &&
        directOwner.IsHero()
    ) {
        return directOwner as CDOTA_BaseNPC_Hero;
    }
    if (caster.GetTeamNumber() === DotaTeam.GOODGUYS) {
        return getLiveMainCommander();
    }
    return undefined;
}

export function isTrainingDummyUnit(u: CDOTA_BaseNPC | undefined): boolean {
    if (u === undefined || u.IsNull()) return false;
    return u.GetUnitName() === "npc_dota_hero_target_dummy";
}

export function isBossUnit(u: CDOTA_BaseNPC | undefined): boolean {
    if (u === undefined || u.IsNull()) return false;
    const activeBoss = getRuntimeHost()?.getActiveBoss();
    if (activeBoss !== undefined && u === activeBoss) {
        return true;
    }
    return typeof u.IsAncient === "function" && u.IsAncient() && !u.IsRealHero();
}

export function isDisplacementImmuneUnit(u: CDOTA_BaseNPC | undefined): boolean {
    if (u === undefined || u.IsNull()) return true;
    if (isBossUnit(u) || isTrainingDummyUnit(u)) return true;
    return u.IsBuilding() || (typeof u.IsOther === "function" && u.IsOther());
}

export function isCaptainOrEliteUnit(u: CDOTA_BaseNPC | undefined): boolean {
    if (u === undefined || u.IsNull() || isBossUnit(u)) return false;
    const idx = entIdxOf(u);
    const soa = (globalThis as unknown as { __otUnitStateSoA?: { flags: Record<number, number> } }).__otUnitStateSoA;
    if (idx >= 0 && soa !== undefined) {
        const mask =
            Tw.TwUnitFlag.IS_CAPTAIN |
            Tw.TwUnitFlag.IS_HERO_CREEP |
            Tw.TwUnitFlag.IS_ENEMY_LEADER |
            Tw.TwUnitFlag.IS_COMMANDER;
        if (((soa.flags[idx] ?? 0) & mask) !== 0) return true;
    }
    return (
        (typeof u.IsRealHero === "function" && u.IsRealHero()) ||
        (typeof u.IsCreepHero === "function" && u.IsCreepHero())
    );
}

export function countsAsHeroForOverhaul(u: CDOTA_BaseNPC | undefined, treatEliteBossAsHero = 1): boolean {
    if (u === undefined || u.IsNull()) return false;
    if (typeof u.IsRealHero === "function" && u.IsRealHero()) return true;
    return treatEliteBossAsHero === 1 && (isCaptainOrEliteUnit(u) || isBossUnit(u));
}

export function isExcludedOverhaulPermTarget(dead: CDOTA_BaseNPC | undefined): boolean {
    if (!Tw.IS_SRV || dead === undefined || dead.IsNull() || isTrainingDummyUnit(dead)) {
        return true;
    }
    const g = globalThis as unknown as {
        __otInPostObjectiveRout?: boolean;
        __otUnitStateSoA?: { flags: Record<number, number>; flags2?: Record<number, number> };
    };
    if (g.__otInPostObjectiveRout === true) {
        return true;
    }
    const idx = entIdxOf(dead);
    const soa = g.__otUnitStateSoA;
    if (idx >= 0 && soa !== undefined) {
        if (((soa.flags2?.[idx] ?? 0) & Tw.TwUnitFlag2.STRONG_ILLUSION) !== 0) {
            return true;
        }
    }
    return false;
}

export function canCreditPermanentHeroKillForOverhaul(dead: CDOTA_BaseNPC | undefined): boolean {
    if (isExcludedOverhaulPermTarget(dead) || dead === undefined) {
        return false;
    }
    const g = globalThis as unknown as {
        __otMaxPermHeroStacksFromElitesPerRound?: number;
        __otUnitStateSoA?: { flags: Record<number, number>; flags2?: Record<number, number> };
        __otEventHubState?: {
            elitePermKillCreditsThisRound?: number;
            elitePermKillDecisionByVictim?: Record<number, { at: number; allowed: boolean } | undefined>;
        };
    };
    const idx = entIdxOf(dead);
    const soa = g.__otUnitStateSoA;
    const flags = idx >= 0 && soa !== undefined ? (soa.flags[idx] ?? 0) : 0;
    const flags2 = idx >= 0 && soa !== undefined ? (soa.flags2?.[idx] ?? 0) : 0;
    if (
        (flags & (Tw.TwUnitFlag.IS_COMMANDER | Tw.TwUnitFlag.IS_ENEMY_LEADER)) !== 0 ||
        (flags2 & (1 << 9)) !== 0 ||
        (typeof dead.IsRealHero === "function" && dead.IsRealHero()) ||
        isBossUnit(dead)
    ) {
        return true;
    }
    if ((flags & Tw.TwUnitFlag.IS_HERO_CREEP) !== 0) {
        if (idx < 0) return false;
        const now = GameRules.GetGameTime();
        const hubSt = g.__otEventHubState;
        const decisions =
            hubSt !== undefined ? (hubSt.elitePermKillDecisionByVictim ??= {}) : S.elitePermKillDecisionByVictim;
        const cached = decisions[idx];
        if (cached !== undefined && now - cached.at < 0.5) {
            return cached.allowed;
        }
        const rawMax = g.__otMaxPermHeroStacksFromElitesPerRound;
        const maxElitePermStacks = rawMax !== undefined ? math.max(0, math.floor(rawMax)) : 2;
        const used =
            hubSt !== undefined ? (hubSt.elitePermKillCreditsThisRound ?? 0) : S.elitePermKillCreditsThisRound;
        const allowed = used < maxElitePermStacks;
        if (allowed) {
            if (hubSt !== undefined) {
                hubSt.elitePermKillCreditsThisRound = used + 1;
            }
            S.elitePermKillCreditsThisRound = used + 1;
        }
        decisions[idx] = { at: now, allowed };
        return allowed;
    }
    return countsAsHeroForOverhaul(dead, 1);
}

const HERO_TARGET_ELIGIBLE_MASK =
    Tw.TwUnitFlag.IS_COMMANDER |
    Tw.TwUnitFlag.IS_CAPTAIN |
    Tw.TwUnitFlag.IS_HERO_CREEP |
    Tw.TwUnitFlag.IS_ENEMY_LEADER;

export function isHeroTargetEligible(u: CDOTA_BaseNPC | undefined): boolean {
    if (u === undefined || u.IsNull()) return false;
    if (
        (typeof u.IsHero === "function" && u.IsHero()) ||
        (typeof u.IsCreepHero === "function" && u.IsCreepHero())
    ) {
        return true;
    }
    if (!Tw.IS_SRV) return false;
    const idx = entIdxOf(u);
    const soa = (globalThis as unknown as { __otUnitStateSoA?: { flags: Record<number, number> } }).__otUnitStateSoA;
    return idx >= 0 && soa !== undefined && ((soa.flags[idx] ?? 0) & HERO_TARGET_ELIGIBLE_MASK) !== 0;
}

export function hasOverhaulValKey(overhaulId: string, key: string): boolean {
    if (Tw.IS_SRV) {
        if (S.liveVals[overhaulId]?.[key] !== undefined) return true;
    } else {
        Int.syncClientWireOverridesIfNeeded();
        if (S.clientLiveVals[overhaulId]?.[key] !== undefined) return true;
    }
    return OhData.OVERHAUL_BY_ID_GEN[overhaulId]?.vals[key] !== undefined;
}

export function getOverhaulVal(
    ab: CDOTABaseAbility | undefined,
    overhaulId: string,
    key: string,
    lvlOverride?: number,
): number {
    const hasLiveAb = ab !== undefined && !ab.IsNull();
    const abLv = hasLiveAb ? ab.GetLevel() : 0;
    const lvl = lvlOverride !== undefined ? math.max(1, lvlOverride) : math.max(1, abLv);
    const spec = OhData.OVERHAUL_BY_ID_GEN[overhaulId];
    let liveOv: number | undefined;
    if (Tw.IS_SRV) {
        liveOv = S.liveVals[overhaulId]?.[key];
    } else {
        Int.syncClientWireOverridesIfNeeded();
        liveOv = S.clientLiveVals[overhaulId]?.[key];
    }
    const matchesRuntimeAb =
        hasLiveAb &&
        abLv > 0 &&
        spec !== undefined &&
        (ab.GetAbilityName() === spec.runtimeAbility ||
            (ab.GetAbilityName() === "ot_marci_grapple_throw" && overhaulId === "marci_porters_gauntlets"));
    if (liveOv !== undefined) {
        if (matchesRuntimeAb) {
            const staticBaseVal = ab.GetLevelSpecialValueNoOverride(key, lvl - 1);
            if (typeof staticBaseVal === "number" && staticBaseVal !== 0) {
                OverhaulHooks.bypassDepth += 1;
                const scaledStatic =
                    lvlOverride !== undefined ? ab.GetLevelSpecialValueFor(key, lvl - 1) : ab.GetSpecialValueFor(key);
                OverhaulHooks.bypassDepth = math.max(0, OverhaulHooks.bypassDepth - 1);
                if (typeof scaledStatic === "number" && scaledStatic !== staticBaseVal) {
                    const ratio = scaledStatic / staticBaseVal;
                    if (ratio >= 0) {
                        return liveOv * ratio;
                    }
                }
            }
        }
        return liveOv;
    }
    const genVal = spec?.vals[key];
    const baseNum =
        genVal !== undefined
            ? typeof genVal === "number"
                ? genVal
                : (genVal[math.min(lvl, genVal.length) - 1] ?? 0)
            : undefined;
    if (matchesRuntimeAb) {
        const kvVal = lvlOverride !== undefined ? ab.GetLevelSpecialValueFor(key, lvl - 1) : ab.GetSpecialValueFor(key);
        if (typeof kvVal === "number") {
            if (kvVal !== 0 || baseNum === 0 || baseNum === undefined) {
                // Only restore an exact generated rank when the engine reports
                // its own float projection. Other changes belong to the live spell.
                if (baseNum !== undefined && kvVal !== baseNum && OVERHAUL_NATIVE_PROJECTIONS[baseNum] === kvVal) {
                    return baseNum;
                }
                return kvVal;
            }
            // Distinguish a genuine live 0 override on a present native KV field
            // from an overhaul-only key absent from the native ability KV.
            const staticBaseVal = ab.GetLevelSpecialValueNoOverride(key, lvl - 1);
            if (typeof staticBaseVal === "number" && staticBaseVal !== 0) {
                return 0;
            }
        }
    }
    if (baseNum !== undefined) {
        return baseNum;
    }
    if (hasLiveAb) {
        return lvlOverride !== undefined ? ab.GetLevelSpecialValueFor(key, lvl - 1) : ab.GetSpecialValueFor(key);
    }
    return 0;
}

for (const [id, spec] of pairs(OhData.OVERHAUL_BY_ID_GEN)) {
    if (spec !== undefined && spec.runtimeAbility !== "") {
        S.idByRuntimeAb[spec.runtimeAbility] = id;
    }
}

/** A zero-valued authored grant stays disabled. Rank reads honor exact
 * generated doubles alongside native shard/talent and Tavern overrides. */
export function special(ability: CDOTABaseAbility | undefined, key: string): number {
    if (ability === undefined || ability.IsNull()) return 0;
    if (ability.GetLevel() > 0) {
        const id = S.idByRuntimeAb[ability.GetAbilityName()];
        if (id !== undefined && OhData.OVERHAUL_BY_ID_GEN[id]?.vals[key] !== undefined) {
            return getOverhaulVal(ability, id, key);
        }
    }
    return ability.GetSpecialValueFor(key);
}

/** Read an overhaul or native ability special while preserving explicit live `0` overrides. */
export function readOverhaulOrAbilityVal(
    ability: CDOTABaseAbility | undefined,
    key: string,
    fallback: number,
): number {
    if (ability === undefined || ability.IsNull()) return fallback;
    const id = S.idByRuntimeAb[ability.GetAbilityName()];
    if (id !== undefined && hasOverhaulValKey(id, key)) {
        return getOverhaulVal(ability, id, key);
    }
    const v = ability.GetSpecialValueFor(key);
    if (typeof v === "number") {
        if (v !== 0) return v;
        const lv = math.max(0, ability.GetLevel() - 1);
        const base = ability.GetLevelSpecialValueNoOverride(key, lv);
        if (typeof base === "number" && base !== 0) return 0;
    }
    return fallback;
}

export const ENEMY_CM_HERO_FLAG2 = 1 << 9; // UnitFlag2.ENEMY_CM_HERO (stamped on Enemy CM* & Mirage Boss/Twins)

export function isOverhaulActiveForUnit(unit: CDOTA_BaseNPC | undefined): boolean {
    if (unit === undefined || unit.IsNull()) return false;
    if (Tw.IS_SRV && unit.GetTeamNumber() === DotaTeam.BADGUYS) {
        return Tw.hasEntFlag2(unit, ENEMY_CM_HERO_FLAG2);
    }
    return true;
}

export function inheritOverhaulEnemyFlag(
    child: CDOTA_BaseNPC | undefined,
    caster: CDOTA_BaseNPC | undefined,
): void {
    if (!Tw.IS_SRV || child === undefined || child.IsNull() || caster === undefined || caster.IsNull()) return;
    if (caster.GetTeamNumber() === DotaTeam.BADGUYS && Tw.hasEntFlag2(caster, ENEMY_CM_HERO_FLAG2)) {
        Tw.setEntFlag2(child, ENEMY_CM_HERO_FLAG2, true);
    }
}

export function isSpellProxy(u: CDOTA_BaseNPC | undefined): boolean {
    return Tw.IS_SRV && Tw.hasEntFlag(u, Tw.TwUnitFlag.OMG_PROXY);
}

export function safeRemoveOverhaulUnit(ent: CBaseEntity | undefined): void {
    if (!Tw.IS_SRV || ent === undefined || ent.IsNull()) return;
    getRosterBridgeLazy()?.safeRemoveEntity(ent);
}

// Scripted casts select the equipped root directly. This also handles parents
// that include the original particle as a child and cannot replace it on disk.
export function spellParticle(path: string, hero?: string): string {
    if (hero !== undefined && hero !== "") {
        const scoped = DIRECT_SPELL_PARTICLES[hero + "|" + path];
        if (scoped !== undefined) return scoped;
    }
    return DIRECT_SPELL_PARTICLES[path] ?? path;
}

export function optionalSpellParticle(placeholder: string): string | undefined {
    return DIRECT_SPELL_PARTICLES[placeholder];
}

export function createSpellParticle(
    path: string,
    attachment: ParticleAttachment,
    owner: CBaseEntity | undefined,
    hero?: string,
): ParticleID {
    return ParticleManager.CreateParticle(spellParticle(path, hero), attachment, owner);
}

/** Unified one-shot/timed spell burst VFX emitter supporting both positional args and structured `BurstFxOpts`. */
export function burstFx(opts: BurstFxOpts): void;
export function burstFx(
    path: string,
    posOrEnt: Vector | CBaseEntity,
    owner: CBaseEntity | undefined,
    cp1?: Vector,
    maxDurSec?: number,
    hero?: string,
): void;
export function burstFx(
    pathOrOpts: string | BurstFxOpts,
    posOrEnt?: Vector | CBaseEntity,
    owner?: CBaseEntity | undefined,
    cp1?: Vector,
    maxDurSec?: number,
    hero?: string,
): void {
    if (!Tw.IS_SRV) return;
    if (typeof pathOrOpts === "string") {
        if (pathOrOpts === "" || posOrEnt === undefined) return;
        const isEnt = typeof (posOrEnt as CBaseEntity).IsNull === "function";
        if (isEnt) {
            const ent = posOrEnt as CBaseEntity;
            if (ent.IsNull()) return;
            const pfx = createSpellParticle(pathOrOpts, ParticleAttachment.ABSORIGIN_FOLLOW, ent, hero);
            if (cp1 !== undefined) ParticleManager.SetParticleControl(pfx, 1, cp1);
            if (maxDurSec !== undefined && maxDurSec > 0) Tw.destroyTimedParticle(pfx, maxDurSec);
            else ParticleManager.ReleaseParticleIndex(pfx);
            return;
        }
        const pfx = createSpellParticle(
            pathOrOpts,
            ParticleAttachment.WORLDORIGIN,
            Int.resolveFxOwner(owner),
            hero,
        );
        ParticleManager.SetParticleControl(pfx, 0, posOrEnt as Vector);
        if (cp1 !== undefined) ParticleManager.SetParticleControl(pfx, 1, cp1);
        if (maxDurSec !== undefined && maxDurSec > 0) Tw.destroyTimedParticle(pfx, maxDurSec);
        else ParticleManager.ReleaseParticleIndex(pfx);
        return;
    }
    const opts = pathOrOpts;
    if (opts.path === "") return;
    const ent = opts.ent !== undefined && !opts.ent.IsNull() ? opts.ent : undefined;
    const pos = opts.pos ?? (ent !== undefined ? ent.GetAbsOrigin() : undefined);
    if (ent === undefined && pos === undefined) return;
    const attach =
        opts.attach ??
        (ent !== undefined && opts.pos === undefined
            ? ParticleAttachment.ABSORIGIN_FOLLOW
            : ParticleAttachment.WORLDORIGIN);
    const worldAttach = attach === ParticleAttachment.WORLDORIGIN || attach === ParticleAttachment.CUSTOMORIGIN;
    const attachTarget = worldAttach ? Int.resolveFxOwner(opts.owner, ent) : (ent ?? Int.resolveFxOwner(opts.owner));
    const pfx = createSpellParticle(opts.path, attach, attachTarget, opts.hero);
    if (worldAttach) {
        if (opts.pos !== undefined) {
            ParticleManager.SetParticleControl(pfx, 0, opts.pos);
        } else if (ent !== undefined && typeof (ent as CBaseAnimatingActivity).ScriptLookupAttachment === "function") {
            setPfxControlEntHitloc(pfx, 0, ent as CBaseAnimatingActivity);
        } else if (pos !== undefined) {
            ParticleManager.SetParticleControl(pfx, 0, pos);
        }
    }
    if (
        opts.cp1Hitloc !== undefined &&
        !opts.cp1Hitloc.IsNull() &&
        typeof (opts.cp1Hitloc as CBaseAnimatingActivity).ScriptLookupAttachment === "function"
    ) {
        setPfxControlEntHitloc(pfx, 1, opts.cp1Hitloc as CBaseAnimatingActivity);
    } else if (opts.cp1Pos !== undefined) {
        ParticleManager.SetParticleControl(pfx, 1, opts.cp1Pos);
    }
    if (opts.cp2Pos !== undefined) {
        ParticleManager.SetParticleControl(pfx, 2, opts.cp2Pos);
    }
    if (
        opts.cp3Hitloc !== undefined &&
        !opts.cp3Hitloc.IsNull() &&
        typeof (opts.cp3Hitloc as CBaseAnimatingActivity).ScriptLookupAttachment === "function"
    ) {
        setPfxControlEntHitloc(pfx, 3, opts.cp3Hitloc as CBaseAnimatingActivity);
    }
    if (opts.radiusCp !== undefined && opts.radius !== undefined) {
        ParticleManager.SetParticleControl(pfx, opts.radiusCp, Vector(opts.radius, 1, 1));
    }
    if (opts.extraPosCps !== undefined && pos !== undefined) {
        for (let i = 0; i < opts.extraPosCps.length; i++) {
            ParticleManager.SetParticleControl(pfx, opts.extraPosCps[i], pos);
        }
    }
    if (opts.maxDurSec !== undefined && opts.maxDurSec > 0) {
        Tw.destroyTimedParticle(pfx, opts.maxDurSec);
    } else {
        ParticleManager.ReleaseParticleIndex(pfx);
    }
}

/** Give an invisible thinker a non-blocking representation without creating a combat unit. */
export function spawnVisualProp(
    unitName: string, fallback: string, pos: Vector, scale = 1, animation = "idle",
): CBaseAnimatingActivity | undefined {
    if (!Tw.IS_SRV) return undefined;
    const model = summonModel(unitName, fallback);
    const clips = PROP_SEQUENCES[model];
    const idle = animation === "run" ? (clips?.run ?? clips?.idle ?? "idle")
        : animation === "idle" ? (clips?.idle ?? animation) : animation;
    const [ok, prop] = pcall(FFI.spawnProp, model, pos, idle);
    if (!ok || prop === undefined || prop.IsNull()) return undefined;
    // New props have no prior registration. Avoid a linear search for each cog or soldier.
    S.transientEnts.push(prop);
    Tw.setEntFlag(prop, Tw.TwUnitFlag.COSMETIC_PROP, true);
    if (scale !== 1) prop.SetModelScale(scale);
    if (clips?.spawn !== undefined && (animation === "idle" || animation === "run")) {
        prop.ResetSequence(clips.spawn);
        prop.SetContextThink("OtSpellPropIdle", () => {
            if (!prop.IsNull()) prop.ResetSequence(idle);
            return undefined;
        }, math.max(0.03, prop.ActiveSequenceDuration()));
    }
    return prop;
}

export function getSafeHeroStats(
    unit: CDOTA_BaseNPC | undefined,
): { str: number; agi: number; int: number; primary: number } {
    if (!Tw.IS_SRV || unit === undefined || unit.IsNull()) {
        return { str: 0, agi: 0, int: 0, primary: 0 };
    }
    let h: CDOTA_BaseNPC = unwrapProxyOnly(unit);
    if (typeof (h as CDOTA_BaseNPC_Hero).GetStrength !== "function") {
        const anchor = resolveTangibleAllyAnchor(h);
        if (anchor !== undefined && !anchor.IsNull() && typeof (anchor as CDOTA_BaseNPC_Hero).GetStrength === "function") {
            h = anchor;
        } else {
            const ownerHero = resolveIllusionOwnerHero(h);
            if (ownerHero !== undefined && !ownerHero.IsNull() && typeof ownerHero.GetStrength === "function") {
                h = ownerHero;
            }
        }
    }
    const heroH = h as CDOTA_BaseNPC_Hero;
    if (typeof heroH.GetStrength === "function") {
        const str = math.max(0, heroH.GetStrength());
        const agi = math.max(0, typeof heroH.GetAgility === "function" ? heroH.GetAgility() : str);
        const int = math.max(0, typeof heroH.GetIntellect === "function" ? heroH.GetIntellect(false) : str);
        let primary = math.max(str, agi, int);
        if (typeof heroH.GetPrimaryAttribute === "function") {
            const attr = heroH.GetPrimaryAttribute();
            if (attr === Attributes.STRENGTH) primary = str;
            else if (attr === Attributes.AGILITY) primary = agi;
            else if (attr === Attributes.INTELLECT) primary = int;
        }
        return { str, agi, int, primary };
    }
    const lv = typeof unit.GetLevel === "function" ? math.max(1, unit.GetLevel()) : 1;
    const fb = hook.nonHeroAttribute + lv * hook.nonHeroGain;
    return { str: fb, agi: fb, int: fb, primary: fb };
}

export function stripSummonNativeAbilities(unit: CDOTA_BaseNPC, allowNativeAb?: string): void {
    if (!Tw.IS_SRV || unit === undefined || unit.IsNull()) return;
    const unitNm = unit.GetUnitName();
    const abCnt = math.min(10, unit.GetAbilityCount());
    for (let i = 0; i < abCnt; i++) {
        const a = unit.GetAbilityByIndex(i);
        if (a === undefined || a.IsNull()) continue;
        const aName = a.GetAbilityName();
        if (allowNativeAb !== undefined && allowNativeAb !== "" && aName === allowNativeAb) continue;
        if (
            unitNm === "npc_dota_broodmother_spiderling" &&
            (aName === "broodmother_poison_sting" || aName === "broodmother_spawn_spiderite")
        ) {
            S.broodSpiderSpawnedThisRound = true;
            continue;
        }
        const intr = a.GetIntrinsicModifierName();
        a.SetLevel(0);
        if (intr !== undefined && intr !== "") {
            unit.RemoveModifierByName(intr);
        }
    }
    unit.RemoveModifierByName("modifier_creep_irresolute");
    unit.RemoveModifierByName("modifier_creep_piercing");
    unit.RemoveModifierByName("modifier_kobold_tunneler_prospecting");
    unit.RemoveModifierByName("modifier_necronomicon_warrior_mana_burn");
    unit.RemoveModifierByName("modifier_necronomicon_warrior_last_will");
}

export function spawnRoundBoundSummon(
    caster: CDOTA_BaseNPC,
    unitName: string,
    pos: Vector,
    duration: number,
    hp: number,
    atkMin: number,
    atkMax: number,
    armor: number,
    phasedCollision?: boolean,
    allowNativeAb?: string,
): CDOTA_BaseNPC | undefined {
    if (!Tw.IS_SRV || caster === undefined || caster.IsNull()) return undefined;
    const team = caster.GetTeamNumber();
    const rawOwner = resolveTangibleAllyAnchor(caster);
    const owner = rawOwner !== undefined && !rawOwner.IsNull() ? rawOwner : caster;
    const spawnPos = GetGroundPosition(pos, caster);
    let u: CDOTA_BaseNPC | undefined;
    if (unitName !== "") {
        const [ok, spawned] = pcall(FFI.createUnit, unitName, spawnPos, owner, team);
        if (ok && spawned !== undefined && !spawned.IsNull()) {
            u = spawned;
            if (unitName === "npc_dota_broodmother_spiderling") {
                S.broodSpiderSpawnedThisRound = true;
            }
        }
    }
    if (u === undefined) {
        for (let i = 0; i < Int.summonFallbacks.length; i++) {
            const fbName = Int.summonFallbacks[i];
            if (fbName === unitName) continue;
            const [ok, spawned] = pcall(FFI.createUnit, fbName, spawnPos, owner, team);
            if (ok && spawned !== undefined && !spawned.IsNull()) {
                u = spawned;
                // OnNPCSpawned only sees the fallback unit's name.
                const requestedModel = summonModel(unitName, "");
                if (requestedModel !== "") {
                    u.SetOriginalModel(requestedModel);
                    u.SetModel(requestedModel);
                }
                break;
            }
        }
    }
    if (u === undefined || u.IsNull()) return undefined;
    stripSummonNativeAbilities(u, allowNativeAb);
    let pid = owner.GetPlayerOwnerID();
    if (pid < 0) pid = caster.GetPlayerOwnerID();
    if (pid >= 0) {
        u.SetControllableByPlayer(pid, false);
    }
    const effHp = validateProjectedHealth(math.max(hook.summonMinHealth, hp), "summon health");
    const effMin = requireNativeStat(math.max(hook.summonMinAttack, atkMin), "summon minimum attack");
    const effMax = requireNativeStat(math.max(effMin, atkMax), "summon maximum attack");
    const effDur = math.max(0.5, duration);
    u.SetBaseMaxHealth(effHp);
    u.SetMaxHealth(effHp);
    u.SetHealth(effHp);
    u.SetBaseDamageMin(effMin);
    u.SetBaseDamageMax(effMax);
    u.SetPhysicalArmorBaseValue(armor);
    u.SetBaseAttackTime(1.5);
    u.SetIdleAcquire(true);
    u.SetAcquisitionRange(9999);
    u.AddNewModifier(caster, undefined, "modifier_kill", { duration: effDur });
    if (phasedCollision !== false) {
        u.AddNewModifier(caster, undefined, "modifier_phased", { duration: effDur });
    }
    registerTransientOverhaulEntity(u);
    return u;
}

export function findAbilityOrOverhaul(
    caster: CDOTA_BaseNPC | undefined,
    baseAbName: string,
): CDOTABaseAbility | undefined {
    if (caster === undefined || caster.IsNull() || baseAbName === "") return undefined;
    const rtName = OhData.OVERHAUL_TARGET_TO_RUNTIME_AB_GEN[baseAbName];
    if (rtName !== undefined) {
        const rtAb = caster.FindAbilityByName(rtName);
        if (rtAb !== undefined && !rtAb.IsNull() && rtAb.GetLevel() > 0) return rtAb;
    }
    const baseAb = caster.FindAbilityByName(baseAbName);
    if (baseAb !== undefined && !baseAb.IsNull()) return baseAb;
    if (rtName !== undefined) {
        const unlearnedRt = caster.FindAbilityByName(rtName);
        if (unlearnedRt !== undefined && !unlearnedRt.IsNull()) return unlearnedRt;
    }
    return undefined;
}

export function hasLearnedAbilityOrOverhaul(caster: CDOTA_BaseNPC | undefined, baseAbName: string): boolean {
    const ab = findAbilityOrOverhaul(caster, baseAbName);
    return ab !== undefined && !ab.IsNull() && ab.GetLevel() > 0;
}

export function posOr(v: number, fb: number): number {
    return v > 0 ? v : fb;
}

export function nzOr(v: number, fb: number): number {
    return v !== 0 ? v : fb;
}

export function getLinkedAbilitySpecial(
    caster: CDOTA_BaseNPC | undefined,
    linkedBaseAb: string,
    key: string,
    fallbackLvl = 1,
): number {
    const ab = findAbilityOrOverhaul(caster, linkedBaseAb);
    const learnedLv = ab !== undefined && !ab.IsNull() ? ab.GetLevel() : 0;
    const effLv = learnedLv > 0 ? learnedLv : math.max(1, fallbackLvl);
    const fbEntry = OhData.OVERHAUL_LINKED_FALLBACK_VALS_GEN[linkedBaseAb]?.[key];
    const base = fbEntry === undefined ? 0 : typeof fbEntry === "number" ? fbEntry :
        (fbEntry[math.min(effLv, fbEntry.length) - 1] ?? 0);
    if (ab !== undefined && !ab.IsNull()) {
        const v = learnedLv > 0 ? ab.GetSpecialValueFor(key) : ab.GetLevelSpecialValueFor(key, effLv - 1);
        if (typeof v === "number") {
            if (v !== 0) {
                if (v !== base && OVERHAUL_NATIVE_PROJECTIONS[base] !== v) return v;
                return base;
            }
            if (base === 0) return 0;
            if (learnedLv > 0) {
                const rawBase = ab.GetLevelSpecialValueNoOverride(key, effLv - 1);
                if (typeof rawBase === "number" && rawBase !== 0) return 0;
            }
        }
    }
    return base;
}

export function hasProcBit(unit: CBaseEntity | undefined, bit: ProcBit): boolean {
    const idx = entIdxOf(unit);
    return idx >= 0 && ((S.procMaskByEnt[idx] ?? 0) & bit) !== 0;
}

export function setProcBit(unit: CBaseEntity | undefined, bit: ProcBit, active: boolean): void {
    const idx = entIdxOf(unit);
    if (idx < 0) return;
    const cur = S.procMaskByEnt[idx] ?? 0;
    S.procMaskByEnt[idx] = active ? cur | bit : cur & ~bit;
}

export function fireGuardedAttack(
    attacker: CDOTA_BaseNPC | undefined,
    target: CDOTA_BaseNPC | undefined,
    bit: ProcBit,
    procAttackMods: boolean,
    dmgPct = 100,
    useProjectile = false,
): boolean {
    if (
        !Tw.IS_SRV ||
        attacker === undefined ||
        attacker.IsNull() ||
        !attacker.IsAlive() ||
        attacker.IsDisarmed() ||
        target === undefined ||
        target.IsNull() ||
        !target.IsAlive() ||
        target.IsInvulnerable() ||
        target.IsAttackImmune() ||
        S.procDepth >= 2 ||
        hasProcBit(attacker, bit)
    ) {
        return false;
    }
    const aIdx = entIdxOf(attacker);
    const tIdx = entIdxOf(target);
    setProcBit(attacker, bit, true);
    S.procDepth += 1;
    let prevScale: number | undefined;
    const addedSyncScale = !useProjectile && dmgPct !== 100 && aIdx >= 0;
    const addedProjScale = useProjectile && dmgPct !== 100 && aIdx >= 0 && tIdx >= 0;
    let projPairKey = -1;
    let pushedProjRec: PendingProjAtkScale | undefined;
    if (addedSyncScale) {
        prevScale = S.tempAtkScalePctByEnt[aIdx];
        S.tempAtkScalePctByEnt[aIdx] = dmgPct;
        if (prevScale === undefined) {
            S.activeTempAtkScales += 1;
            Int.recomputeHookActiveCount();
        }
    } else if (addedProjScale) {
        projPairKey = aIdx * 16384 + tIdx;
        const now = GameRules.GetGameTime();
        const existing = S.pendingProjAtkScaleByPair[projPairKey];
        if (existing !== undefined && now <= existing.expiresAt) {
            existing.pct = dmgPct;
            existing.expiresAt = now + 3.0;
            existing.count += 1;
            pushedProjRec = existing;
        } else {
            if (existing === undefined) {
                S.activeProjAtkScales += 1;
            }
            pushedProjRec = { pct: dmgPct, expiresAt: now + 3.0, count: 1 };
            S.pendingProjAtkScaleByPair[projPairKey] = pushedProjRec;
        }
        Int.recomputeHookActiveCount();
    }
    const [ok] = pcall(FFI.performAttack, attacker, target, procAttackMods, procAttackMods, useProjectile);
    if (addedSyncScale) {
        S.tempAtkScalePctByEnt[aIdx] = prevScale;
        if (prevScale === undefined) {
            S.activeTempAtkScales = math.max(0, S.activeTempAtkScales - 1);
            Int.recomputeHookActiveCount();
        }
    } else if (!ok && addedProjScale && projPairKey >= 0 && pushedProjRec !== undefined) {
        const cur = S.pendingProjAtkScaleByPair[projPairKey];
        if (cur === pushedProjRec) {
            cur.count -= 1;
            if (cur.count <= 0) {
                S.pendingProjAtkScaleByPair[projPairKey] = undefined;
                S.activeProjAtkScales = math.max(0, S.activeProjAtkScales - 1);
                Int.recomputeHookActiveCount();
            }
        }
    }
    S.procDepth = math.max(0, S.procDepth - 1);
    setProcBit(attacker, bit, false);
    return ok;
}

export function consumeVectorTargetPosition(ab: CDOTABaseAbility | undefined): Vector | undefined {
    if (!Tw.IS_SRV || ab === undefined || ab.IsNull()) return undefined;
    const rec = S.vecTargetByAbIdx[entIdxOf(ab)];
    if (rec === undefined) return undefined;
    if (GameRules.GetGameTime() - rec.at <= 3.0) {
        return Vector(rec.x, rec.y, 128);
    }
    return undefined;
}

export function recordVectorTargetPosition(ab: CDOTABaseAbility | undefined, x: number, y: number): void {
    if (!Tw.IS_SRV || ab === undefined || ab.IsNull()) return;
    const abIdx = entIdxOf(ab);
    if (abIdx > 0) {
        S.vecTargetByAbIdx[abIdx] = { x, y, at: GameRules.GetGameTime() };
    }
}

export function queryOverhaulEnemies(
    team: DotaTeam,
    center: Vector,
    radius: number,
    skipMagicImmune = false,
    skipAttackImmune = false,
    out: CDOTA_BaseNPC[] = [],
): CDOTA_BaseNPC[] {
    out.length = 0;
    if (!Tw.IS_SRV || radius <= 0) return out;
    const flags = skipMagicImmune ? UnitTargetFlags.NONE : UnitTargetFlags.MAGIC_IMMUNE_ENEMIES;
    const raw = Tw.queryEnemiesSpatialOrFind(team, center, radius, S.enemyScratch, flags, FindOrder.ANY);
    const soa = (globalThis as unknown as { __otUnitStateSoA?: { flags: Record<number, number> } }).__otUnitStateSoA;
    const defMask = Tw.TwUnitFlag.DEFEATED | Tw.TwUnitFlag.BANISHED;
    for (let i = 0; i < raw.length; i++) {
        const e = raw[i];
        if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable()) continue;
        if (soa !== undefined) {
            const eIdx = entIdxOf(e);
            if (eIdx >= 0 && ((soa.flags[eIdx] ?? 0) & defMask) !== 0) continue;
        }
        if (skipMagicImmune && e.IsMagicImmune()) continue;
        if (skipAttackImmune && e.IsAttackImmune()) continue;
        out.push(e);
    }
    return out;
}

export function queryOverhaulEnemyPulse(
    team: DotaTeam, center: Vector, damageRadius: number, chaseRadius: number, pulse: Tw.EnemyPulse,
): void {
    if (Tw.queryEnemyPulseFromGrid(team, center, damageRadius, chaseRadius, pulse)) return;
    // The engine owns its inclusion tests and ordering. Never infer one
    // radius from the other using a fresh position or an estimated hull.
    pulse.nearest = undefined;
    if (chaseRadius > 0) {
        queryOverhaulEnemies(team, center, chaseRadius, false, false, pulse.targets);
        pulse.nearest = pickClosestEnemy(pulse.targets, center.x, center.y);
    }
    queryOverhaulEnemies(team, center, damageRadius, true, false, pulse.targets);
}

export function pickClosestEnemy(
    list: readonly CDOTA_BaseNPC[],
    ox: number,
    oy: number,
    exclude?: CDOTA_BaseNPC,
): CDOTA_BaseNPC | undefined {
    let best: CDOTA_BaseNPC | undefined;
    let bestDsq = 1e18;
    for (let i = 0; i < list.length; i++) {
        const e = list[i];
        if (e === undefined || e === exclude || e.IsNull() || !e.IsAlive()) continue;
        const ep = e.GetAbsOrigin();
        const dx = ep.x - ox;
        const dy = ep.y - oy;
        const dsq = dx * dx + dy * dy;
        if (dsq < bestDsq) {
            bestDsq = dsq;
            best = e;
        }
    }
    return best;
}

@registerModifier(OH_MOD_FILE)
export class modifier_ot_oh_ms_slow extends UnitAmountModifier {
    private entries: Array<{ pct: number; exp: number }> = [];

    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return true;
    }
    GetTexture(): string {
        const ab = this.GetAbility();
        if (ab !== undefined && !ab.IsNull()) {
            const nm = ab.GetAbilityName();
            if (
                nm === "ot_ringmaster_dark_carnival_souvenirs" ||
                nm === "ot_oracle_prognosticate"
            ) {
                return nm;
            }
            if (nm.indexOf("ot_") === 0) {
                const stem = nm.slice(3);
                return stem.slice(-3) === "_ad" ? stem.slice(0, -3) : stem;
            }
            if (nm !== "" && nm.indexOf("/") < 0) {
                return nm.slice(-3) === "_ad" ? nm.slice(0, -3) : nm;
            }
        }
        return "venomancer_venomous_gale";
    }
    private pushAndRecompute(params: { slow?: number; dur?: number } | undefined): void {
        const now = GameRules.GetGameTime();
        const pct = math.abs(params?.slow ?? 0);
        const dur = params?.dur !== undefined && params.dur > 0 ? params.dur : math.max(0.05, this.GetRemainingTime());
        const exp = now + dur;
        if (pct > 0) {
            let merged = false;
            for (let i = 0; i < this.entries.length; i++) {
                if (this.entries[i].pct === pct) {
                    if (exp > this.entries[i].exp) this.entries[i].exp = exp;
                    merged = true;
                    break;
                }
            }
            if (!merged) {
                this.entries.push({ pct, exp });
            }
        }
        this.recomputeSlow(now);
    }
    private recomputeSlow(now: number): void {
        let w = 0;
        let maxPct = 0;
        let maxPctLatestExp = 0;
        for (let i = 0; i < this.entries.length; i++) {
            const e = this.entries[i];
            if (e.exp > now + 0.01) {
                this.entries[w] = e;
                w += 1;
                if (e.pct > maxPct) {
                    maxPct = e.pct;
                    maxPctLatestExp = e.exp;
                } else if (e.pct === maxPct && e.exp > maxPctLatestExp) {
                    maxPctLatestExp = e.exp;
                }
            }
        }
        this.entries.length = w;
        this.setAmount(maxPct);
        if (w <= 1) {
            this.StartIntervalThink(-1);
        } else {
            this.StartIntervalThink(math.max(0.05, maxPctLatestExp - now));
        }
    }
    OnCreated(params: { slow?: number; dur?: number }): void {
        super.OnCreated();
        if (!Tw.IS_SRV) return;
        this.entries = [];
        this.pushAndRecompute(params);
    }
    OnRefresh(params: { slow?: number; dur?: number }): void {
        if (!Tw.IS_SRV) return;
        this.pushAndRecompute(params);
    }
    OnIntervalThink(): void {
        if (!Tw.IS_SRV) return;
        this.recomputeSlow(GameRules.GetGameTime());
    }
    DeclareFunctions(): ModifierFunction[] {
        return (S.msSlowFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE, ModifierFunction.TOOLTIP]);
    }
    GetModifierMoveSpeedBonus_Percentage(): number {
        return -this.amount;
    }
    OnTooltip(): number {
        return this.amount;
    }
}

export function applyGenericMsSlow(
    target: CDOTA_BaseNPC,
    caster: CDOTA_BaseNPC,
    ability: CDOTABaseAbility | undefined,
    slowPct: number,
    duration: number,
): void {
    if (!Tw.IS_SRV || target === undefined || target.IsNull() || !target.IsAlive() || duration <= 0) return;
    const pct = math.abs(slowPct);
    if (pct <= 0) return;
    const scaledDur = Tw.scaleEnemyDebuffDur(caster, target, duration);
    const existing = target.FindModifierByName(modifier_ot_oh_ms_slow.name);
    const effDur =
        existing !== undefined && !existing.IsNull() ? math.max(existing.GetRemainingTime(), scaledDur) : scaledDur;
    target.AddNewModifier(caster, ability, modifier_ot_oh_ms_slow.name, {
        duration: effDur,
        slow: pct,
        dur: scaledDur,
    });
}

export function scheduleOverhaulTimer(delaySec: number, fn: () => number | undefined): void {
    if (!Tw.IS_SRV) return;
    const mode = GameRules?.GetGameModeEntity();
    if (mode === undefined || mode.IsNull()) return;
    const effDelay = math.max(0.01, delaySec);
    const due = GameRules.GetGameTime() + effDelay;
    S.timers.push({ dueAt: due, fn });
    if (!S.timersRunning || due < S.timersNextWakeAt) {
        S.timersRunning = true;
        S.timersNextWakeAt = due;
        mode.SetContextThink("OtOverhaulTimers", () => Int.stepOverhaulTimers(), effDelay);
    }
}

export function registerRoundCleanupCallback(key: string, cb: () => void): void {
    if (Tw.IS_SRV) {
        S.roundCleanupCbs[key] = cb;
    }
}

export function dealOverhaulSpellDamage(
    attacker: CDOTA_BaseNPC | undefined,
    victim: CDOTA_BaseNPC | undefined,
    ability: CDOTABaseAbility | undefined,
    amount: number,
    dmgType: DamageTypes = DamageTypes.MAGICAL,
    extraFlags: DamageFlag = DamageFlag.NONE,
): number {
    if (
        !Tw.IS_SRV ||
        amount <= 0 ||
        attacker === undefined ||
        attacker.IsNull() ||
        victim === undefined ||
        victim.IsNull() ||
        !victim.IsAlive()
    ) {
        return 0;
    }
    const hub = Tw.getItemEventHub();
    if (hub !== undefined) {
        return hub.dealSafeDamage(attacker, victim, ability, amount, dmgType, extraFlags);
    }
    return ApplyDamage({
        attacker,
        victim,
        ability,
        damage: amount,
        damage_type: dmgType,
        damage_flags: extraFlags,
    });
}

export interface OutgoingSpellAmpSnapshot {
    readonly sTotal: number;
    readonly sAttr: number;
    readonly mult: number;
}

export interface PreScaledOverhaulSpellDamageOpts {
    readonly attacker: CDOTA_BaseNPC | undefined;
    readonly victim: CDOTA_BaseNPC | undefined;
    readonly ability?: CDOTABaseAbility | undefined;
    readonly damage: number;
    readonly damage_type?: DamageTypes;
    readonly damage_flags?: DamageFlag;
}

interface OtLuaPendingDmgBridgeRef {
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

const spellAmpEvScratch: { inflictor?: CDOTABaseAbility } = { inflictor: undefined };
let readEffAttrSpellAmpFrac: ((unit: CDOTA_BaseNPC) => number) | undefined;

/**
 * Snapshot cast-time damped outgoing Spell Amp (`(1 + sCpp - (1 - w) * sAttr) * (1 + nonSquadAmp)`)
 * once at cast/launch/apply time so in-flight projectiles, zones, and DoTs survive temporary buff expiry.
 */
export function captureOutgoingSpellAmp(
    caster: CDOTA_BaseNPC | undefined,
    abilityName?: string,
    ability?: CDOTABaseAbility,
): OutgoingSpellAmpSnapshot {
    if (!Tw.IS_SRV || caster === undefined || caster.IsNull()) {
        return { sTotal: 0, sAttr: 0, mult: 1 };
    }
    let resolvedAb = ability !== undefined && !ability.IsNull() ? ability : undefined;
    if (resolvedAb === undefined && abilityName !== undefined && abilityName !== "") {
        const found = caster.FindAbilityByName(abilityName);
        if (found !== undefined && !found.IsNull()) {
            resolvedAb = found;
        }
    }
    const sRaw = typeof caster.GetSpellAmplification === "function" ? caster.GetSpellAmplification(false) : 0;
    let boundAmp = 0;
    if (resolvedAb !== undefined && (typeof resolvedAb.IsItem !== "function" || !resolvedAb.IsItem())) {
        const upgMod = caster.FindModifierByName("modifier_ot_omg_spell_upgrade") as unknown as
            | {
                  IsNull?: () => boolean;
                  GetModifierSpellAmplify_Percentage?: (e?: { inflictor?: CDOTABaseAbility }) => number;
              }
            | undefined;
        if (
            upgMod !== undefined &&
            (typeof upgMod.IsNull !== "function" || !upgMod.IsNull()) &&
            typeof upgMod.GetModifierSpellAmplify_Percentage === "function"
        ) {
            spellAmpEvScratch.inflictor = resolvedAb;
            const delta =
                upgMod.GetModifierSpellAmplify_Percentage(spellAmpEvScratch) -
                upgMod.GetModifierSpellAmplify_Percentage(undefined);
            spellAmpEvScratch.inflictor = undefined;
            if (delta !== 0) {
                boundAmp = delta * 0.01;
            }
        }
    }
    let nonSquadAmp = 0;
    const cIdx = entIdxOf(caster);
    if (cIdx >= 0) {
        const soa = (
            globalThis as unknown as {
                __otUnitStateSoA?: {
                    flags2?: Record<number, number>;
                    spellAmpPct?: Record<number, number>;
                };
            }
        ).__otUnitStateSoA;
        if (soa !== undefined && ((soa.flags2?.[cIdx] ?? 0) & 1) === 0) {
            nonSquadAmp = (soa.spellAmpPct?.[cIdx] ?? 0) * 0.01;
        }
    }
    const sCpp = sRaw + boundAmp;
    let sAttr = 0;
    if (caster.GetTeamNumber() === DotaTeam.GOODGUYS || Tw.hasEntFlag2(caster, Tw.TwUnitFlag2.MIRAGE_CLONE)) {
        readEffAttrSpellAmpFrac ??= FFI.srvRequire<typeof import("../../core/temp_attr_ledger")>(
            "core.temp_attr_ledger",
        ).getEffectiveAttrSpellAmpFrac;
        sAttr = readEffAttrSpellAmpFrac(caster);
    }
    const abName =
        abilityName !== undefined && abilityName !== ""
            ? abilityName
            : resolvedAb !== undefined
              ? resolvedAb.GetAbilityName()
              : "";
    const w = abName !== "" ? (ABILITY_ATTR_AMP_SHARE[abName] ?? 1.0) : 1.0;
    const damp = sAttr > 0 && w < 1.0 ? (1.0 - w) * sAttr : 0;
    const mult = math.max(0, (1.0 + sCpp - damp) * (1.0 + nonSquadAmp));
    const sTotal = (1.0 + sCpp) * (1.0 + nonSquadAmp) - 1.0;
    return { sTotal, sAttr, mult };
}

/**
 * Emit pre-scaled spell damage using a cast-time `snapMult`, bypassing C++ Spell Amp and
 * `CombatDamageHub` re-damping via `DOTA_DAMAGE_FLAG_NO_SPELL_AMPLIFICATION` + `__otLuaDmgPreScaled`.
 */
export function dealPreScaledOverhaulSpellDamage(
    opts: PreScaledOverhaulSpellDamageOpts,
    snapMult = 1,
): number {
    if (!Tw.IS_SRV || opts === undefined) return 0;
    const attacker = opts.attacker;
    const victim = opts.victim;
    if (
        attacker === undefined ||
        attacker.IsNull() ||
        victim === undefined ||
        victim.IsNull() ||
        !victim.IsAlive()
    ) {
        return 0;
    }
    const scaledAmt = opts.damage * snapMult;
    if (!(scaledAmt > 0) || scaledAmt >= math.huge) return 0;
    const ability = opts.ability !== undefined && !opts.ability.IsNull() ? opts.ability : undefined;
    const dmgType = opts.damage_type ?? DamageTypes.MAGICAL;
    const finalFlags = (opts.damage_flags ?? DamageFlag.NONE) | DamageFlag.NO_SPELL_AMPLIFICATION;

    const g = globalThis as unknown as OtLuaPendingDmgBridgeRef;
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

    g.__otLuaDmgFlagDepth = prevDepth + 1;
    g.__otLuaDmgFlags = finalFlags;
    g.__otLuaDmgEchoPure = false;
    g.__otLuaDmgPreScaled = true;
    g.__otLuaDmgWOverride = undefined;
    g.__otLuaDmgAttackerIdx = entIdxOf(attacker);
    g.__otLuaDmgVictimIdx = entIdxOf(victim);
    g.__otLuaDmgItemIdx = ability !== undefined ? ability.entindex() : -1;
    g.__otAwaitingItemFilter = false;
    g.__otLuaDmgSynthKey = undefined;

    const [ok, dealt] = pcall(FFI.dealSpellDamageSafe, attacker, victim, ability, scaledAmt, dmgType, finalFlags);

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

    return ok && typeof dealt === "number" ? dealt : 0;
}

export function fireTazerShockNearestEnemy(
    caster: CDOTA_BaseNPC,
    origin: Vector,
    ability: CDOTABaseAbility | undefined,
    radius: number,
    dmg: number,
    disarmDur: number,
): boolean {
    if (!Tw.IS_SRV || caster.IsNull()) return false;
    const enemies = queryOverhaulEnemies(caster.GetTeamNumber(), origin, radius, true);
    const best = pickClosestEnemy(enemies, origin.x, origin.y);
    if (best === undefined) return false;
    const pfxOwner = resolveIllusionOwnerHero(caster) ?? caster;
    burstFx(
        "particles/econ/events/fall_2021/blink_dagger_fall_2021_end_sparks.vpcf",
        Vector(origin.x, origin.y, origin.z + 72),
        pfxOwner,
    );

    best.Purge(true, false, false, false, false);
    dealOverhaulSpellDamage(caster, best, ability, dmg, DamageTypes.MAGICAL);
    if (!best.IsNull() && best.IsAlive() && disarmDur > 0) {
        const hadDisarm = best.HasModifier("modifier_disarmed");
        const duration = Tw.scaleEnemyDebuffDur(caster, best, disarmDur);
        const debuff = best.AddNewModifier(caster, ability, "modifier_disarmed", { duration });
        if (!hadDisarm && debuff !== undefined && !debuff.IsNull()) {
            const disarm = createSpellParticle(
                "particles/econ/events/fall_2022/cyclone/cyclone_darken_ground_fall2022.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                best,
            );
            debuff.AddParticle(disarm, false, false, -1, false, false);
        }
    }
    Tw.getItemEventHub()?.emitCombatSound("Hero_Techies.ReactiveTazer.Detonate", best, 0.25, 2);
    return true;
}

// ============================================================================
// Spatial Ring Manager (Orbits, Fire Trails, Clones, Projs)
// ============================================================================

@registerModifier(OH_MOD_FILE)
export class modifier_ot_oh_router_state extends BaseModifier {
    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return (S.routerStates ??= {
            [ModifierState.INVULNERABLE]: true,
            [ModifierState.OUT_OF_GAME]: true,
            [ModifierState.UNSELECTABLE]: true,
            [ModifierState.NO_HEALTH_BAR]: true,
            [ModifierState.NOT_ON_MINIMAP]: true,
            [ModifierState.NO_UNIT_COLLISION]: true,
        });
    }
}

export function upsertDynamicOrbit(opts: {
    owner?: CDOTA_BaseNPC;
    anchorPos?: Vector;
    ability?: CDOTABaseAbility;
    overhaulId: string;
    wheelCount: number;
    radius: number;
    angularDegPerSec: number;
    hitRadius: number;
    dmgPerHit: number;
    dmgType: DamageTypes;
    perEnemyIcd: number;
    wheelVpcf: string;
    orbitStyle?: OrbitStyle;
    duration?: number;
    silenceDur?: number;
    slowPct?: number;
    slowDur?: number;
    maxOrbits?: number;
    maxHitsPerWheel?: number;
    allowMultipleGroups?: boolean;
    snapMult?: number;
}): void {
    if (!Tw.IS_SRV) return;
    if (opts.owner !== undefined && opts.owner.IsNull()) return;
    if (opts.owner === undefined && opts.anchorPos === undefined) return;
    const teamSrc = Int.safeAbilityCaster(opts.ability) ?? opts.owner;
    if (teamSrc === undefined || teamSrc.IsNull()) return;

    const multiGroup = opts.allowMultipleGroups === true || opts.owner === undefined;
    let slot: OrbitSlot | undefined;
    if (!multiGroup) {
        for (let i = 0; i < S.orbits.length; i++) {
            const s = S.orbits[i];
            if (s.active && s.owner === opts.owner && s.overhaulId === opts.overhaulId) {
                slot = s;
                break;
            }
        }
    }
    if (opts.wheelCount <= 0) {
        if (slot !== undefined) {
            Int.releaseOrbitSlot(slot);
        }
        return;
    }
    const now = GameRules.GetGameTime();
    if (slot === undefined) {
        let evictIdx = 0;
        let bestEvictRank = 1e18;
        for (let i = 0; i < S.orbits.length; i++) {
            const cand = S.orbits[i];
            if (!cand.active) {
                slot = cand;
                break;
            }
            const rank = cand.expiresAt > 0 ? cand.expiresAt : cand.lastAdvanceAt + 1e9;
            if (rank < bestEvictRank) {
                bestEvictRank = rank;
                evictIdx = i;
            }
        }
        if (slot === undefined) {
            slot = S.orbits[evictIdx];
            Int.releaseOrbitSlot(slot);
        } else {
            Int.releaseWheelParticles(slot);
        }
        slot.active = true;
        slot.overhaulId = opts.overhaulId;
        slot.owner = opts.owner;
        slot.nextHitCheckAt = 0;
        slot.lastAdvanceAt = now;
    }
    const op = opts.anchorPos ?? opts.owner!.GetAbsOrigin();
    const rawVpcf =
        opts.wheelVpcf !== ""
            ? opts.wheelVpcf
            : "particles/econ/events/fall_2022/cyclone/cyclone_bubbles_base_swirl_fall2022.vpcf";
    const resolvedVpcf = spellParticle(rawVpcf);
    const orbitStyle: OrbitStyle =
        opts.orbitStyle !== undefined
            ? opts.orbitStyle
            : string.find(resolvedVpcf, "chakram", 1, true)[0] !== undefined
              ? "GROUND_DISC"
              : "STANDARD";
    slot.caster = teamSrc;
    slot.ability = opts.ability;
    slot.team = teamSrc.GetTeamNumber();
    slot.ox = op.x;
    slot.oy = op.y;
    slot.oz = op.z;
    slot.radius = opts.radius;
    slot.radPerSec = (opts.angularDegPerSec * math.pi) / 180.0;
    slot.hitRadius = opts.hitRadius;
    slot.dmg = opts.dmgPerHit;
    slot.dmgType = opts.dmgType;
    slot.enemyIcd = opts.perEnemyIcd;
    slot.silenceDur = opts.silenceDur ?? 0;
    slot.slowPct = opts.slowPct ?? 0;
    slot.slowDur = opts.slowDur ?? 0;
    slot.maxHits = opts.maxHitsPerWheel ?? 0;
    slot.maxOrbitsRad = (opts.maxOrbits ?? 0) * 2.0 * math.pi;
    slot.orbitStyle = orbitStyle;
    slot.snapMult = opts.snapMult;
    slot.expiresAt = opts.duration !== undefined && opts.duration > 0 ? now + opts.duration : 0;

    const wheelTarget = math.max(0, math.floor(opts.wheelCount));
    while (slot.wheels.length > wheelTarget) {
        const popped = slot.wheels.pop();
        if (popped?.pfx !== undefined) {
            ParticleManager.DestroyParticle(popped.pfx, false);
            ParticleManager.ReleaseParticleIndex(popped.pfx);
        }
    }
    const sign = slot.radPerSec >= 0 ? 1 : -1;
    if (orbitStyle === "GROUND_DISC") {
        for (let i = 0; i < slot.wheels.length; i++) {
            const p = slot.wheels[i].pfx;
            if (p !== undefined) {
                ParticleManager.SetParticleControl(p, 1, Vector(opts.hitRadius, 1, 1));
            }
        }
    }
    const baseAngle = slot.wheels.length > 0 ? slot.wheels[0].curAngle : 0;
    const pfxOwner = resolveIllusionOwnerHero(teamSrc) ?? teamSrc;
    while (slot.wheels.length < wheelTarget) {
        const idx = slot.wheels.length;
        const initAng = baseAngle + (2.0 * math.pi * idx) / wheelTarget;
        const ux = math.cos(initAng);
        const uy = math.sin(initAng);
        const wx = op.x + ux * opts.radius;
        const wy = op.y + uy * opts.radius;
        const pfx = ParticleManager.CreateParticle(resolvedVpcf, ParticleAttachment.WORLDORIGIN, pfxOwner);
        if (orbitStyle === "FACING_CENTER") {
            // CP0 travels around the ring. The card derives its facing from the center at CP1.
            ParticleManager.SetParticleControl(pfx, 0, Vector(wx, wy, op.z + 48));
            if (opts.owner) setPfxControlEntHitloc(pfx, 1, opts.owner, op);
            else ParticleManager.SetParticleControl(pfx, 1, op);
        } else if (orbitStyle === "GROUND_DISC") {
            ParticleManager.SetParticleControl(pfx, 0, Vector(wx, wy, op.z));
            ParticleManager.SetParticleControl(pfx, 1, Vector(opts.hitRadius, 1, 1));
            // Initialize CP3 at disc height (+75z) so frame-0 child emitters do not flash at world origin.
            ParticleManager.SetParticleControl(pfx, 3, Vector(wx, wy, op.z + 75));
        } else {
            ParticleManager.SetParticleControlTransformForward(
                pfx, 0, Vector(wx, wy, op.z + 48), Vector(-uy * sign, ux * sign, 0),
            );
        }
        slot.wheels.push({
            curAngle: initAng,
            wx,
            wy,
            pfx,
            hitStampByEnt: {},
            hitsDone: 0,
            angleAccum: 0,
        });
    }
    Int.ensureSpatialThinkerRunning();
}

export function registerLinearFireTrailGroup(opts: {
    caster: CDOTA_BaseNPC;
    ability?: CDOTABaseAbility;
    segments: readonly FireTrailSegment[];
    width: number;
    duration: number;
    tickInterval: number;
    tickDmg: number;
    dmgType: DamageTypes;
    maxStacks: number;
    vpcf?: string;
    snapMult?: number;
}): void {
    if (!Tw.IS_SRV || opts.caster.IsNull() || opts.segments.length === 0) return;
    let slot: TrailGroupSlot | undefined;
    let oldestIdx = 0;
    let oldestExp = 1e18;
    for (let i = 0; i < S.trails.length; i++) {
        const cand = S.trails[i];
        if (!cand.active) {
            slot = cand;
            break;
        }
        if (cand.expiresAt < oldestExp) {
            oldestExp = cand.expiresAt;
            oldestIdx = i;
        }
    }
    if (slot === undefined) {
        slot = S.trails[oldestIdx];
    }
    Int.releaseTrailSlot(slot);
    const now = GameRules.GetGameTime();
    const org = opts.caster.GetAbsOrigin();
    const cap = math.min(12, opts.segments.length);

    let minX = 1e18;
    let maxX = -1e18;
    let minY = 1e18;
    let maxY = -1e18;
    for (let i = 0; i < cap; i++) {
        const seg = opts.segments[i];
        if (seg.x0 < minX) minX = seg.x0;
        if (seg.x0 > maxX) maxX = seg.x0;
        if (seg.x1 < minX) minX = seg.x1;
        if (seg.x1 > maxX) maxX = seg.x1;
        if (seg.y0 < minY) minY = seg.y0;
        if (seg.y0 > maxY) maxY = seg.y0;
        if (seg.y1 < minY) minY = seg.y1;
        if (seg.y1 > maxY) maxY = seg.y1;
    }
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const halfW = opts.width * 0.5 + 24;

    slot.active = true;
    slot.caster = opts.caster;
    slot.ability = opts.ability;
    slot.team = opts.caster.GetTeamNumber();
    slot.cx = cx;
    slot.cy = cy;
    slot.widthSq = halfW * halfW;
    slot.dmgPerTick = opts.tickDmg;
    slot.dmgType = opts.dmgType;
    slot.tickInterval = math.max(0.2, opts.tickInterval);
    slot.maxStacks = math.max(1, opts.maxStacks);
    slot.nextTickAt = now + 0.15;
    slot.expiresAt = now + opts.duration;
    slot.snapMult = opts.snapMult;
    slot.segCount = 0;

    let maxDist = 200;
    const useDefaultTrailFx = opts.vpcf === undefined;
    const rawFxPath = useDefaultTrailFx
        ? "particles/econ/events/fall_2022/cyclone/fall_2022_cyclone_crack_spawner.vpcf"
        : opts.vpcf!;
    const resolvedFxPath = rawFxPath !== "" ? spellParticle(rawFxPath) : "";
    const pfxOwner = resolveIllusionOwnerHero(opts.caster) ?? opts.caster;
    for (let i = 0; i < cap; i++) {
        const seg = opts.segments[i];
        slot.segs[slot.segCount] = { x0: seg.x0, y0: seg.y0, x1: seg.x1, y1: seg.y1 };
        slot.segCount += 1;
        const dx0 = seg.x0 - cx;
        const dy0 = seg.y0 - cy;
        const d0 = math.sqrt(dx0 * dx0 + dy0 * dy0);
        if (d0 > maxDist) maxDist = d0;
        const dx1 = seg.x1 - cx;
        const dy1 = seg.y1 - cy;
        const d1 = math.sqrt(dx1 * dx1 + dy1 * dy1);
        if (d1 > maxDist) maxDist = d1;

        if (resolvedFxPath !== "") {
            const p0 = GetGroundPosition(Vector(seg.x0, seg.y0, org.z), opts.caster);
            const p1 = GetGroundPosition(Vector(seg.x1, seg.y1, org.z), opts.caster);
            const pfx = ParticleManager.CreateParticle(resolvedFxPath, ParticleAttachment.WORLDORIGIN, pfxOwner);
            ParticleManager.SetParticleControl(pfx, 0, p0);
            ParticleManager.SetParticleControl(pfx, 1, p1);
            ParticleManager.SetParticleControl(pfx, 2, Vector(opts.duration, 0, 0));
            if (useDefaultTrailFx) {
                ParticleManager.SetParticleControl(pfx, 6, Vector(1, 0, 0));
            }
            slot.pfxs.push(pfx);
        }
    }
    slot.boundRadius = maxDist + halfW + 120;
    Int.ensureSpatialThinkerRunning();
}

export function launchOverhaulLinearProj(opts: {
    caster: CDOTA_BaseNPC;
    ability?: CDOTABaseAbility;
    effectName: string;
    origin: Vector;
    dirX: number;
    dirY: number;
    distance: number;
    speed: number;
    startWidth: number;
    endWidth?: number;
    dmg: number;
    dmgType?: DamageTypes;
    auxA?: number;
    auxB?: number;
    auxC?: number;
    stopOnHeroOrElite?: boolean;
    ignoreEntIdx?: number;
    snapMult?: number;
    onHit?: (target: CDOTA_BaseNPC | undefined, loc: Vector, slot: LinearProjSlot, snapMult?: number) => boolean;
}): void {
    if (!Tw.IS_SRV || opts.caster.IsNull()) return;
    const routerAb = Int.getRouterAbility(opts.caster.GetTeamNumber());
    if (routerAb === undefined || routerAb.IsNull()) return;

    const len = math.sqrt(opts.dirX * opts.dirX + opts.dirY * opts.dirY);
    const ux = len > 0.01 ? opts.dirX / len : 1.0;
    const uy = len > 0.01 ? opts.dirY / len : 0.0;

    const now = GameRules.GetGameTime();
    let slotIdx = -1;
    let oldestIdx = 0;
    let oldestExp = 1e18;
    for (let i = 0; i < S.projs.length; i++) {
        const p = S.projs[i];
        if (!p.active) {
            if (slotIdx < 0) slotIdx = i;
        } else if (now >= p.expiresAt) {
            Int.clearProjSlot(p);
            if (slotIdx < 0) slotIdx = i;
        } else if (p.expiresAt < oldestExp) {
            oldestExp = p.expiresAt;
            oldestIdx = i;
        }
    }
    if (slotIdx < 0) {
        slotIdx = oldestIdx;
        Int.clearProjSlot(S.projs[slotIdx]);
    }
    S.projSeq += 1;

    const slot = S.projs[slotIdx];
    const nextGen = (slot.gen + 1) & 0x7fffff;
    const gen = nextGen !== 0 ? nextGen : 1;
    const spd = math.max(200, opts.speed);
    const travelSec = opts.distance / spd + 0.5;
    const dmgType = opts.dmgType ?? DamageTypes.MAGICAL;

    slot.active = true;
    slot.gen = gen;
    slot.caster = opts.caster;
    slot.ability = opts.ability;
    slot.team = opts.caster.GetTeamNumber();
    slot.dmg = opts.dmg;
    slot.dmgType = dmgType;
    slot.auxA = opts.auxA ?? 0;
    slot.auxB = opts.auxB ?? 0;
    slot.auxC = opts.auxC ?? 0;
    slot.stopOnHeroOrElite = opts.stopOnHeroOrElite === true;
    slot.ignoreEntIdx = opts.ignoreEntIdx ?? -1;
    slot.expiresAt = now + travelSec;
    slot.snapMult = opts.snapMult;
    slot.onHit = opts.onHit;

    const pOpts = S.linearProjOptsScratch;
    pOpts.Ability = routerAb;
    pOpts.EffectName = spellParticle(opts.effectName);
    pOpts.vSpawnOrigin = opts.origin;
    pOpts.fDistance = opts.distance;
    pOpts.fStartRadius = opts.startWidth;
    pOpts.fEndRadius = opts.endWidth ?? opts.startWidth;
    pOpts.Source = opts.caster;
    pOpts.bHasFrontalCone = false;
    pOpts.iUnitTargetTeam = UnitTargetTeam.ENEMY;
    pOpts.iUnitTargetFlags =
        dmgType === DamageTypes.MAGICAL ? UnitTargetFlags.NONE : UnitTargetFlags.MAGIC_IMMUNE_ENEMIES;
    pOpts.iUnitTargetType = UnitTargetType.HERO + UnitTargetType.BASIC;
    pOpts.fExpireTime = now + travelSec;
    pOpts.vVelocity = Vector(ux * spd, uy * spd, 0);
    pOpts.bProvidesVision = false;
    pOpts.ExtraData = { s: slotIdx, g: gen };
    ProjectileManager.CreateLinearProjectile(pOpts);
    pOpts.Ability = undefined as unknown as CDOTABaseAbility;
    pOpts.Source = undefined;
    pOpts.ExtraData = undefined;
}

@registerAbility("ot_overhaul_proj_router")
export class ot_overhaul_proj_router extends BaseAbility {
    OnProjectileHit_ExtraData(
        target: CDOTA_BaseNPC | undefined,
        location: Vector,
        extraData: { s?: number; g?: number },
    ): boolean {
        if (!Tw.IS_SRV || extraData === undefined) return false;
        const sIdx = extraData.s ?? -1;
        if (sIdx < 0 || sIdx >= S.projs.length) return false;
        const slot = S.projs[sIdx];
        if (!slot.active || slot.gen !== extraData.g) return false;
        if (target === undefined) {
            Int.clearProjSlot(slot);
            return true;
        }
        if (target.GetTeamNumber() === slot.team) return false;
        if (target.IsInvulnerable() || (slot.dmgType === DamageTypes.MAGICAL && target.IsMagicImmune())) {
            return false;
        }
        if (slot.ignoreEntIdx > 0 && entIdxOf(target) === slot.ignoreEntIdx) return false;
        const snapMult = slot.snapMult;
        const fn = slot.onHit;
        if (fn !== undefined) {
            const stop = fn(target, location, slot, snapMult);
            if (stop) Int.clearProjSlot(slot);
            return stop;
        }
        if (slot.dmg > 0 && slot.caster !== undefined && !slot.caster.IsNull()) {
            const liveAb = slot.ability !== undefined && !slot.ability.IsNull() ? slot.ability : undefined;
            if (snapMult !== undefined) {
                dealPreScaledOverhaulSpellDamage(
                    {
                        attacker: slot.caster,
                        victim: target,
                        ability: liveAb,
                        damage: slot.dmg,
                        damage_type: slot.dmgType,
                    },
                    snapMult,
                );
            } else {
                dealOverhaulSpellDamage(slot.caster, target, liveAb, slot.dmg, slot.dmgType);
            }
            if (slot.stopOnHeroOrElite && isHeroTargetEligible(target)) {
                Int.clearProjSlot(slot);
                return true;
            }
        }
        return false;
    }
}

// ============================================================================
// Intrinsic Hook Injector, Barrier & Persistent Stacks
// ============================================================================

export function registerIntrinsicOverhaulHook(
    targetAbilityName: string,
    modifierName: string,
    overhaulId?: string,
): void {
    const list = (S.intrinsicHooksByAb[targetAbilityName] ??= []);
    if (list.indexOf(modifierName) < 0) {
        list.push(modifierName);
    }
    if (overhaulId !== undefined && overhaulId !== "") {
        S.intrinsicOverhaulIdByMod[modifierName] = overhaulId;
    }
}

export function registerOverhaulHook(handler: OverhaulHookHandler): void {
    if (handler.onDamageFilter !== undefined) {
        S.damageFilterHooksById[handler.id] = handler;
        if (S.damageFilterHookActiveById[handler.id] === undefined) {
            S.damageFilterHookActiveById[handler.id] = false;
        }
        Int.rebuildActiveDamageFilterHooks();
    } else {
        Int.recomputeHookActiveCount();
    }
}

export function setOverhaulDamageHookActive(id: string, active: boolean): void {
    if (!Tw.IS_SRV) return;
    const next = active === true;
    if (S.damageFilterHookActiveById[id] === next) return;
    S.damageFilterHookActiveById[id] = next;
    Int.rebuildActiveDamageFilterHooks();
}

export function registerOverhaulDamageFilterHook(handler: OverhaulHookHandler): void;
export function registerOverhaulDamageFilterHook(
    id: string,
    onDamageFilter: NonNullable<OverhaulHookHandler["onDamageFilter"]>,
): void;
export function registerOverhaulDamageFilterHook(
    idOrHandler: string | OverhaulHookHandler,
    onDamageFilter?: NonNullable<OverhaulHookHandler["onDamageFilter"]>,
): void {
    if (typeof idOrHandler === "string") {
        if (onDamageFilter !== undefined) {
            registerOverhaulHook({ id: idOrHandler, onDamageFilter });
        }
    } else if (idOrHandler !== undefined) {
        registerOverhaulHook(idOrHandler);
    }
}

export function getPersistentStacks(overhaulId: string): number {
    return S.persistentStacks[overhaulId] ?? 0;
}

export function setPersistentStacks(overhaulId: string, stacks: number, maxCap = 100): number {
    const prev = S.persistentStacks[overhaulId] ?? 0;
    const clamped = math.max(0, math.min(maxCap, math.floor(stacks)));
    if (clamped > prev && (globalThis as { __otCombatActive?: boolean }).__otCombatActive !== true) {
        return prev;
    }
    S.persistentStacks[overhaulId] = clamped;
    return clamped;
}

export function registerPersistentStackSyncCallback(fn: () => void): void;
export function registerPersistentStackSyncCallback(key: string, fn: () => void): void;
export function registerPersistentStackSyncCallback(
    keyOrFn: string | (() => void),
    fn?: () => void,
): void {
    if (!Tw.IS_SRV) return;
    if (typeof keyOrFn === "string") {
        if (fn !== undefined) {
            S.persistentStackSyncByKey[keyOrFn] = fn;
        }
    } else if (typeof keyOrFn === "function") {
        if (S.persistentStackSyncCbs.indexOf(keyOrFn) < 0) {
            S.persistentStackSyncCbs.push(keyOrFn);
        }
    }
}

export function registerMotionCancelHook(key: string, cb: (() => void) | undefined): void {
    if (Tw.IS_SRV) {
        S.motionCancelByKey[key] = cb;
    }
}

export function registerTransientOverhaulEntity(ent: CBaseEntity | undefined): void {
    if (!Tw.IS_SRV || ent === undefined || ent.IsNull()) return;
    if (S.transientEnts.indexOf(ent) < 0) {
        S.transientEnts.push(ent);
    }
}

@registerModifier(OH_MOD_FILE)
export class modifier_ot_oh_all_barrier extends AbilityBarrier {

    IsBuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return true;
    }
    GetTexture(): string {
        return "shredder_reactive_armor";
    }
    public addBarrierAmount(amount: number): void {
        if (!Tw.IS_SRV || amount <= 0) return;
        this.setBarrier(this.amount + amount);
    }
    OnCreated(params: { shield?: number }): void {
        super.OnCreated();
        if (Tw.IS_SRV && params?.shield !== undefined && params.shield > 0) {
            this.addBarrierAmount(params.shield);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (S.barrierFuncs ??= [ModifierFunction.INCOMING_DAMAGE_CONSTANT]);
    }
}

export function applyOverhaulAllBarrier(
    target: CDOTA_BaseNPC | undefined,
    caster: CDOTA_BaseNPC | undefined,
    ability: CDOTABaseAbility | undefined,
    amount: number,
    duration: number,
    maxCap?: number,
): void {
    if (!Tw.IS_SRV || target === undefined || target.IsNull() || !target.IsAlive() || amount <= 0) return;
    const rawCur = target.FindModifierByName(modifier_ot_oh_all_barrier.name) as modifier_ot_oh_all_barrier | undefined;
    const curMod = rawCur !== undefined && !rawCur.IsNull() ? rawCur : undefined;
    const effDur = curMod !== undefined ? math.max(curMod.GetRemainingTime(), duration) : duration;
    let effAmt = amount;
    if (maxCap !== undefined && maxCap > 0) {
        const cur = curMod !== undefined ? curMod.amount : 0;
        effAmt = math.min(amount, math.max(0, maxCap - cur));
        if (effAmt <= 0) {
            if (curMod !== undefined && cur > 0) {
                curMod.SetDuration(effDur, true);
            }
            return;
        }
    }
    const mod = target.AddNewModifier(caster, ability, modifier_ot_oh_all_barrier.name, {
        duration: effDur,
    }) as modifier_ot_oh_all_barrier | undefined;
    mod?.addBarrierAmount(effAmt);
}
export const applyAllDamageBarrier = applyOverhaulAllBarrier;

export function syncUnitOverhaulsNow(unit: CDOTA_BaseNPC | undefined): void {
    if (!Tw.IS_SRV || unit === undefined || unit.IsNull() || !unit.IsAlive()) return;
    const uIdx = entIdxOf(unit);
    let prevRec = uIdx >= 0 ? S.activeIntrinsicModsByEnt[uIdx] : undefined;
    if (prevRec !== undefined && prevRec.unit !== unit) {
        prevRec = undefined;
        S.activeIntrinsicModsByEnt[uIdx] = undefined;
    }
    const ohActive = isOverhaulActiveForUnit(unit);
    const isHero = unit.IsHero();
    if (!ohActive) {
        if (prevRec !== undefined) {
            for (const [mName] of pairs(prevRec.mods)) {
                const curMod = unit.FindModifierByName(mName);
                if (curMod !== undefined && !curMod.IsNull()) {
                    curMod.Destroy();
                }
            }
            if (uIdx >= 0) S.activeIntrinsicModsByEnt[uIdx] = undefined;
        }
        if (!isHero) return;
        OverhaulHooks.refreshInnateAmps?.(unit);
        OverhaulHooks.onPermanentSourceChanged?.(unit);
        return;
    }

    const pq = getRuntimeHost()?.getPrecacheQueue();
    if (isHero && pq !== undefined) {
        const uName = unit.GetUnitName();
        if (uName.indexOf("npc_dota_hero_") === 0) {
            pq.EnqueueHeroExtraPrecache(uName, true);
        }
    }

    const desiredMods: Record<string, CDOTABaseAbility | undefined> = {};
    let hasDesired = false;
    const abCnt = math.min(32, unit.GetAbilityCount());
    for (let i = 0; i < abCnt; i++) {
        const ab = unit.GetAbilityByIndex(i);
        if (ab === undefined || ab.IsNull()) continue;
        const abNm = ab.GetAbilityName();
        if (pq !== undefined && abNm !== "") {
            pq.EnqueueExtraPrecacheByKey(abNm, true);
        }
        if (abNm === "kez_switch_weapons") {
            if (!Int.isDeactivatedKezInnateEquipped(unit, ab)) {
                continue;
            }
        } else if (!ab.IsActivated()) {
            continue;
        }
        if (ab.GetLevel() <= 0) continue;
        const modNames = S.intrinsicHooksByAb[abNm];
        if (modNames !== undefined) {
            for (let k = 0; k < modNames.length; k++) {
                const mName = modNames[k];
                if (Int.isIntrinsicModOverhaulActive(unit, abNm, mName)) {
                    desiredMods[mName] ??= ab;
                    hasDesired = true;
                }
            }
        }
    }

    if (hasDesired || prevRec !== undefined) {
        let nextMods: Record<string, true | undefined> | undefined;
        for (const [mName, wantAb] of pairs(desiredMods)) {
            if (wantAb === undefined) continue;
            const curMod = unit.FindModifierByName(mName);
            if (curMod === undefined || curMod.IsNull()) {
                unit.AddNewModifier(unit, wantAb, mName, {});
            } else if (curMod.GetAbility() !== wantAb) {
                curMod.Destroy();
                unit.AddNewModifier(unit, wantAb, mName, {});
            } else if (mName === "modifier_ot_oh_innate_carrier" || mName === "modifier_ot_oh_hero_ability_effects") {
                curMod.ForceRefresh();
            }
            (nextMods ??= {})[mName] = true;
        }
        if (prevRec !== undefined) {
            for (const [mName] of pairs(prevRec.mods)) {
                if (desiredMods[mName] === undefined) {
                    const curMod = unit.FindModifierByName(mName);
                    if (curMod !== undefined && !curMod.IsNull()) {
                        curMod.Destroy();
                    }
                }
            }
        }
        if (uIdx >= 0) {
            S.activeIntrinsicModsByEnt[uIdx] = nextMods !== undefined ? { unit, mods: nextMods } : undefined;
        }
    }

    OverhaulHooks.refreshInnateAmps?.(unit);
    OverhaulHooks.onPermanentSourceChanged?.(unit);
    if (!isHero && !isSpellProxy(unit)) return;
    const otMorphAgi = unit.FindAbilityByName("ot_morphling_morph_agi");
    if (otMorphAgi !== undefined && !otMorphAgi.IsNull()) {
        const morphStr = unit.FindAbilityByName("morphling_morph_str");
        if (morphStr !== undefined && !morphStr.IsNull()) {
            morphStr.SetHidden(true);
            morphStr.SetActivated(false);
        }
    }
}

if (Tw.IS_SRV) {
    Int.recomputeHookActiveCount();

    OverhaulHooks.onVectorTargetOrder = (abEntIdx: number, x: number, y: number): void => {
        if (abEntIdx > 0) {
            S.vecTargetByAbIdx[abEntIdx] = { x, y, at: GameRules.GetGameTime() };
        }
    };

    OverhaulHooks.resolveRuntimeAbility = (hero: CDOTA_BaseNPC | undefined, baseAb: string): string => {
        return isOverhaulActiveForUnit(hero) ? (OhData.OVERHAUL_TARGET_TO_RUNTIME_AB_GEN[baseAb] ?? baseAb) : baseAb;
    };

    OverhaulHooks.resolveBaseAbility = (abName: string): string => {
        return OhData.OVERHAUL_RUNTIME_TO_TARGET_AB_GEN[abName] ?? abName;
    };

    OverhaulHooks.isLevelOneUltAbility = (abName: string): boolean => {
        const ids = OhData.OVERHAUL_IDS_BY_RUNTIME_AB_GEN[abName] ?? OhData.OVERHAUL_IDS_BY_TARGET_AB_GEN[abName];
        if (ids === undefined) return false;
        for (let i = 0; i < ids.length; i++) {
            const sp = OhData.OVERHAUL_BY_ID_GEN[ids[i]];
            if (sp !== undefined && sp.unlockLevel === 1) return true;
        }
        return false;
    };

    OverhaulHooks.syncUnitOverhauls = syncUnitOverhaulsNow;

    OverhaulHooks.onDamageFilter = (ev, attacker, victim, inflictor, damageFlags, sourced): boolean => {
        const isAtkDmg =
            !sourced &&
            inflictor === undefined &&
            (ev.damagetype_const === DamageTypes.PHYSICAL || ev.damagetype_const === DamageTypes.MAGICAL);
        const checkSyncScale = S.activeTempAtkScales > 0 && isAtkDmg;
        const checkProjScale = S.activeProjAtkScales > 0 && isAtkDmg;
        if ((checkSyncScale || checkProjScale) && attacker !== undefined && !attacker.IsNull()) {
            const aIdx = entIdxOf(attacker);
            if (aIdx >= 0) {
                let appliedSync = false;
                if (checkSyncScale) {
                    const scalePct = S.tempAtkScalePctByEnt[aIdx];
                    if (scalePct !== undefined && scalePct !== 100) {
                        ev.damage = ev.damage * (scalePct * 0.01);
                        appliedSync = true;
                    }
                }
                if (checkProjScale && !appliedSync) {
                    const vIdx = entIdxOf(victim);
                    if (vIdx >= 0) {
                        const pairKey = aIdx * 16384 + vIdx;
                        const rec = S.pendingProjAtkScaleByPair[pairKey];
                        if (rec !== undefined) {
                            const now = GameRules.GetGameTime();
                            if (now <= rec.expiresAt) {
                                if (rec.pct !== 100) {
                                    ev.damage = ev.damage * (rec.pct * 0.01);
                                }
                                rec.count -= 1;
                                if (rec.count <= 0) {
                                    S.pendingProjAtkScaleByPair[pairKey] = undefined;
                                    S.activeProjAtkScales = math.max(0, S.activeProjAtkScales - 1);
                                    Int.recomputeHookActiveCount();
                                }
                            } else {
                                S.pendingProjAtkScaleByPair[pairKey] = undefined;
                                S.activeProjAtkScales = math.max(0, S.activeProjAtkScales - 1);
                                Int.recomputeHookActiveCount();
                            }
                        }
                    }
                }
            }
        }

        for (let i = 0; i < S.damageFilterHooks.length; i++) {
            const h = S.damageFilterHooks[i];
            if (h.onDamageFilter !== undefined && h.onDamageFilter(ev, attacker, victim, inflictor, damageFlags) === false) {
                return false;
            }
        }
        return true;
    };

    OverhaulHooks.getWireOverridesCsv = (): string => {
        const parts: string[] = [];
        for (const [oid, kmap] of pairs(S.liveVals)) {
            if (kmap !== undefined) {
                for (const [k, v] of pairs(kmap)) {
                    if (v !== undefined) parts.push(`V:${oid}:${k}:${numberText(v)}`);
                }
            }
        }
        return parts.join("|");
    };

    OverhaulHooks.setLiveBalanceValue = (overhaulId: string, key: string, val: number): boolean => {
        if (OhData.OVERHAUL_BY_ID_GEN[overhaulId]?.vals[key] === undefined || val !== val || math.abs(val) === math.huge) return false;
        if (overhaulId === "bex_bogg_clone_summon") {
            if (val < 0 || val !== val || val === math.huge ||
                OhData.OVERHAUL_BY_ID_GEN[overhaulId].vals[key] === undefined) return false;
            if (key === "clone_cap" && val !== 1 && val !== 2) return false;
            if (key === "roll_tumble_ratio" && val > 1) return false;
            if (key === "roll_start_tilt" && val >= 90) return false;
            if (key === "roll_radius" || key === "move_speed" || key === "damage_tick_rate") {
                const radius = key === "roll_radius" ? val : getOverhaulVal(undefined, overhaulId, "roll_radius");
                const speed = key === "move_speed" ? val : getOverhaulVal(undefined, overhaulId, "move_speed");
                const tick = key === "damage_tick_rate" ? val : getOverhaulVal(undefined, overhaulId, "damage_tick_rate");
                if (radius > 0 && math.pi * radius <= speed * tick) return false;
            }
            if (key === "shard_horror_cap" && val !== math.floor(val)) return false;
            if (val === 0 && (key === "damage_tick_rate" || key === "duration" || key === "mirror_pending_duration" ||
                key === "shard_horror_threshold" || key === "shard_horror_duration" || key === "damage_radius" ||
                key === "minimum_hp" || key === "move_speed")) return false;
            if (key === "resistance_cap" && (val > 100 || val < getOverhaulVal(undefined, overhaulId, "resistance_floor"))) return false;
            if (key === "resistance_floor" && val > getOverhaulVal(undefined, overhaulId, "resistance_cap")) return false;
        }
        if (overhaulId === "oracle_diviners_deck") {
            if (val < 0 || val !== val || val === math.huge ||
                OhData.OVERHAUL_BY_ID_GEN[overhaulId].vals[key] === undefined ||
                (key === "round_barrier_seconds" && val <= 0)) return false;
        }
        (S.liveVals[overhaulId] ??= {})[key] = val;
        OverhaulHooks.refreshInnateAmps?.(undefined, overhaulId);
        const cmd = getLiveMainCommander();
        if (cmd !== undefined) {
            Int.notifyCommanderOverhaulRefreshIfNeeded(cmd);
            OverhaulHooks.onPermanentSourceChanged?.(cmd);
        }
        return true;
    };

    OverhaulHooks.resetLiveBalanceOverrides = (): void => {
        S.liveVals = {};
        OverhaulHooks.refreshInnateAmps?.();
        const cmd = getLiveMainCommander();
        if (cmd !== undefined) {
            syncUnitOverhaulsNow(cmd);
            Int.notifyCommanderOverhaulRefreshIfNeeded(cmd);
        }
    };

    (OverhaulHooks as typeof OverhaulHooks & { clearPersistentStacks?: () => void }).clearPersistentStacks = (): void => {
        S.persistentStacks = {};
        Int.runPersistentStackSyncCallbacks();
    };

    OverhaulHooks.exportPersistentStacksCsv = (): string => {
        const out: string[] = [];
        for (const [k, v] of pairs(S.persistentStacks)) {
            if (v !== undefined && v > 0) out.push(`${k}=${v}`);
        }
        return out.join(",");
    };

    OverhaulHooks.importPersistentStacksCsv = (csv: string): void => {
        S.persistentStacks = {};
        if (csv !== "") {
            const entries = csv.split(",");
            for (let i = 0; i < entries.length; i++) {
                const kv = entries[i].split("=");
                if (kv.length === 2) {
                    const n = tonumber(kv[1]);
                    if (n !== undefined && n > 0) S.persistentStacks[kv[0]] = math.floor(n);
                }
            }
        }
        Int.runPersistentStackSyncCallbacks();
    };

    Tw.registerRoundBoundaryHook("ot_overhaul_cleanup", (isStarting: boolean) => {
        S.elitePermKillCreditsThisRound = 0;
        S.elitePermKillDecisionByVictim = {};
        if (isStarting) {
            const hubSt = (
                globalThis as unknown as {
                    __otEventHubState?: {
                        elitePermKillCreditsThisRound?: number;
                        elitePermKillDecisionByVictim?: Record<number, { at: number; allowed: boolean } | undefined>;
                    };
                }
            ).__otEventHubState;
            if (hubSt !== undefined) {
                hubSt.elitePermKillCreditsThisRound = 0;
                hubSt.elitePermKillDecisionByVictim = {};
            }
        }
        S.pub.wardSkipDeathByEnt = {};
        S.procMaskByEnt = {};
        S.procDepth = 0;
        S.tempAtkScalePctByEnt = {};
        S.activeTempAtkScales = 0;
        S.pendingProjAtkScaleByPair = {};
        S.activeProjAtkScales = 0;
        S.spatialEnemyScratch.length = 0;
        S.vecTargetByAbIdx = {};
        S.timers.length = 0;
        S.timersRunning = false;
        S.timersNextWakeAt = 1e18;
        for (const [eKey, rec] of pairs(S.activeIntrinsicModsByEnt)) {
            if (rec === undefined || rec.unit.IsNull() || !rec.unit.IsAlive()) {
                S.activeIntrinsicModsByEnt[eKey] = undefined;
            }
        }
        Int.recomputeHookActiveCount();

        for (const [k, cb] of pairs(S.motionCancelByKey)) {
            S.motionCancelByKey[k] = undefined;
            if (cb !== undefined) pcall(FFI.runCleanupCb, cb);
        }
        for (const [_k, cb] of pairs(S.roundCleanupCbs)) {
            if (cb !== undefined) pcall(FFI.runCleanupCb, cb);
        }
        for (let i = 0; i < S.orbits.length; i++) {
            if (S.orbits[i].active) {
                Int.releaseOrbitSlot(S.orbits[i]);
            }
        }
        for (let i = 0; i < S.trails.length; i++) {
            if (S.trails[i].active) {
                Int.releaseTrailSlot(S.trails[i]);
            }
        }
        for (let i = 0; i < S.projs.length; i++) {
            Int.clearProjSlot(S.projs[i]);
        }
        const togAbs = [
            "ot_mars_bulwark",
        ];
        const owner = getLiveMainCommander();
        if (owner) {
            for (const name of togAbs) {
                const tab = owner.FindAbilityByName(name);
                if (tab && !tab.IsNull() && tab.GetToggleState()) tab.ToggleAbility();
            }
        }
        if (S.broodSpiderSpawnedThisRound) {
            S.broodSpiderSpawnedThisRound = false;
            const strayUnits = FindUnitsInRadius(
                DotaTeam.GOODGUYS,
                Vector(0, 0, 0),
                undefined,
                FIND_UNITS_EVERYWHERE,
                UnitTargetTeam.BOTH,
                UnitTargetType.BASIC + UnitTargetType.OTHER,
                UnitTargetFlags.INVULNERABLE + UnitTargetFlags.OUT_OF_WORLD,
                FindOrder.ANY,
                false,
            );
            for (let i = 0; i < strayUnits.length; i++) {
                const sp = strayUnits[i];
                if (sp !== undefined && !sp.IsNull() && sp.GetUnitName() === "npc_dota_broodmother_spiderite") {
                    if (S.transientEnts.indexOf(sp) < 0) S.transientEnts.push(sp);
                }
            }
        }
        if (S.transientEnts.length > 0) {
            const br = getRosterBridgeLazy();
            if (br?.safeRemoveEntitiesBatch !== undefined) {
                br.safeRemoveEntitiesBatch(S.transientEnts);
            } else {
                for (let i = 0; i < S.transientEnts.length; i++) {
                    const e = S.transientEnts[i];
                    if (e !== undefined && !e.IsNull() && br !== undefined) {
                        br.safeRemoveEntity(e);
                    }
                }
            }
            S.transientEnts.length = 0;
        }
    });
}
