/**
 * Server/client-safe lab SoA unit state, nested-safe scoped ApplyDamage context stack,
 * and cycle-free host runtime hook bridge.
 */

import type { UnitDefense } from "./defense_attributes";

export type SlStructure = "heart" | "tower";
export type SlCreepRole = "melee" | "flagbearer" | "ranged";
export type SlFieldSide = "ally" | "enemy";
export interface FieldActor {
    unit: CDOTA_BaseNPC;
    monster?: "wolf" | "bear" | "troll" | "centaur";
    wing?: SlWing;
    building?: SlStructure;
    creepRole?: SlCreepRole;
    creepSide?: SlFieldSide;
    retainUntilCleanup?: boolean;
    dead?: boolean;
    shots?: Record<number, true | undefined>;
    ambient?: ParticleID;
    record?: number;
    delta: number;
}

export interface SlUnitStateSoA {
    field: Record<number, FieldActor | undefined>;
    defenseByEnt: Record<number, UnitDefense | undefined>;
    noDrawMask: Record<number, number | undefined>;
    sideByEnt: Record<number, SlSide | undefined>;
    isDuelist: Record<number, boolean | undefined>;
    isParked: Record<number, boolean | undefined>;
    idleHold: Record<number, boolean | undefined>;
}

export interface SlDamageScope {
    origin: SlDamageOrigin;
    epoch: number;
    attackerEntIdx: number;
    victimEntIdx: number;
    inflictorName: string;
    rawDamage: number;
    damageFlags: number;
    serial: number;
    sourceScale: number;
}

export interface SlLabRuntimeHooks {
    onAttackRecord(attacker: CDOTA_BaseNPC, target: CDOTA_BaseNPC, record: number, noAttackCooldown: boolean): void;
    onAttackReleased(attacker: CDOTA_BaseNPC, record: number): void;
    onAttackRecordDestroy(attacker: CDOTA_BaseNPC, record: number): void;
    onDefenderIncomingDamagePct(
        defender: CDOTA_BaseNPC,
        attacker: CDOTA_BaseNPC,
        record: number,
        damageCategory: number,
        damage: number,
        originalDamage: number,
        damageFlags: number,
    ): number;
    onControlApplied(target: CDOTA_BaseNPC, kind: "hard" | "soft", sourceName: string): void;
    onControlEnded(target: CDOTA_BaseNPC, kind: "hard" | "soft"): void;
    onMomentumRemoved(unit: CDOTA_BaseNPC, dyingMod: CDOTA_Buff): void;
    onDeflectSlowRemoved(unit: CDOTA_BaseNPC, dyingMod: CDOTA_Buff): void;
    onStateChanged(target: CDOTA_BaseNPC): void;
    getUnitAttackSpeedDelta(entIdx: number): number;
    getUnitCalibrationArmor(entIdx: number): number;
    getUnitCalibrationMagicResPct(entIdx: number): number;
    getMomentumStatusResistPct(entIdx: number): number;
    isUnitIdleHold(entIdx: number): boolean;
    onFortressBoltHit(
        target: CDOTA_BaseNPC | undefined,
        location: Vector,
        extraData: Record<string, unknown> | undefined,
    ): void;
}

interface SlCoreGlobalStore {
    __slUnitStateSoA?: SlUnitStateSoA;
    __slDamageScopeStack?: SlDamageScope[];
    __slLabRuntimeHooks?: SlLabRuntimeHooks;
}

const g = globalThis as unknown as SlCoreGlobalStore;

if (g.__slUnitStateSoA === undefined) {
    g.__slUnitStateSoA = {
        field: {},
        defenseByEnt: {},
        noDrawMask: {},
        sideByEnt: {},
        isDuelist: {},
        isParked: {},
        idleHold: {},
    };
}

if (g.__slDamageScopeStack === undefined) {
    g.__slDamageScopeStack = [];
}

export const UnitStateSoA: SlUnitStateSoA = g.__slUnitStateSoA;
UnitStateSoA.defenseByEnt ??= {};
UnitStateSoA.field ??= {};

const damageScopeStack: SlDamageScope[] = g.__slDamageScopeStack;

export function uEntIdx(ent: CBaseEntity | undefined): number {
    if (ent === undefined || ent.IsNull()) {
        return -1;
    }
    return ent.entindex();
}

export function resetUnitSoA(entIdx: number): void {
    if (entIdx < 0) {
        return;
    }
    UnitStateSoA.field[entIdx] = undefined;
    UnitStateSoA.defenseByEnt[entIdx] = undefined;
    UnitStateSoA.noDrawMask[entIdx] = undefined;
    UnitStateSoA.sideByEnt[entIdx] = undefined;
    UnitStateSoA.isDuelist[entIdx] = undefined;
    UnitStateSoA.isParked[entIdx] = undefined;
    UnitStateSoA.idleHold[entIdx] = undefined;
}

function clearColumn<T>(col: Record<number, T | undefined>): void {
    for (const [k] of pairs(col)) {
        col[k] = undefined;
    }
}

export function clearAllUnitSoA(): void {
    clearColumn(UnitStateSoA.field);
    clearColumn(UnitStateSoA.defenseByEnt);
    clearColumn(UnitStateSoA.noDrawMask);
    clearColumn(UnitStateSoA.sideByEnt);
    clearColumn(UnitStateSoA.isDuelist);
    clearColumn(UnitStateSoA.isParked);
    clearColumn(UnitStateSoA.idleHold);
}

export function pushDamageScope(scope: SlDamageScope): void {
    damageScopeStack.push(scope);
}

export function popDamageScope(): SlDamageScope | undefined {
    return damageScopeStack.pop();
}

export function peekDamageScope(): SlDamageScope | undefined {
    const len = damageScopeStack.length;
    if (len <= 0) {
        return undefined;
    }
    return damageScopeStack[len - 1];
}

export function withDamageScope<T>(scope: SlDamageScope, fn: () => T): T {
    pushDamageScope(scope);
    try {
        return fn();
    } finally {
        popDamageScope();
    }
}

export function registerLabRuntimeHooks(hooks: SlLabRuntimeHooks): void {
    g.__slLabRuntimeHooks = hooks;
}

export function getLabRuntimeHooks(): SlLabRuntimeHooks | undefined {
    return g.__slLabRuntimeHooks;
}
