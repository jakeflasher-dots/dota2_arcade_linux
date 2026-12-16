/**
 * Flat small-grid CHC arena navigation, walkability queries, haste-accurate attack timing,
 * per-tick order/spell/dodge token buckets, and dodge-sidestep leases (`units/ai/small_grid_nav.ts`).
 *
 * Replaces `rts_flow_and_lanes.ts`, `rts_combat_steering.ts`, and `pair_tactical_director.ts`
 * with zero wide-map flow fields, zero RTS concave/PORCA steering, and zero whole-map flight graphs.
 */

import * as Round from "./round_slots";
import { getRuntimeHost } from "../../core/combat_runtime_host";
import { MAX_UNIT_SOA_SLOT, UnitFlag, hasEntFlag } from "../../core/unit_state_soa";
import { TP_NEUTRAL_SLOT } from "../../shared/equipment_slots";
import { NEUTRAL_SLOT_BY_ITEM } from "../../shared/neutral_slots_generated";
import type { TeamSpatialCache } from "./iaus_core";

const mathAbs = math.abs;
const mathMax = math.max;
const mathMin = math.min;
const mathSqrt = math.sqrt;

export type IssueAttackFn = (
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    tgt: CDOTA_BaseNPC,
    tgtEntIdx: EntityIndex,
) => boolean;

interface SmallGridState {
    originX: number;
    originY: number;
    originZ: number;
    halfX: number;
    halfY: number;
    dynamicBlockerUntil: number;
    scratchVec: Vector;
    activeTeamSlot: 0 | 1;
    activeIsPriority: boolean;
    carrotCap: [number, number];
    attackCap: [number, number];
    carrotUsed: [number, number];
    attackUsed: [number, number];
    spellCap: number;
    creepSpellCap: number;
    spellReserveCap: number;
    spellUsed: [number, number];
    spellReserveUsed: [number, number];
    reflexDodgeCap: number;
    reflexDodgeUsed: [number, number];
    lastGoodCache?: TeamSpatialCache;
    lastBadCache?: TeamSpatialCache;
    outCarrotX: number;
    outCarrotY: number;
    outCarrotZ: number;
    unitLocoLeaseUntil: number[];
    unitDodgeLeaseUntil: number[];
    unitResumeAtkEnt: number[];
    unitResumeAtkAt: number[];
    unitCornerSign: number[];
    unitCornerUntil: number[];
}

function createState(): SmallGridState {
    const isSrv = typeof IsServer === "function" && IsServer();
    const st: SmallGridState = {
        originX: 10880,
        originY: 0,
        originZ: 128,
        halfX: 1400,
        halfY: 1400,
        dynamicBlockerUntil: -10,
        scratchVec: (isSrv ? Vector(0, 0, 128) : undefined) as unknown as Vector,
        activeTeamSlot: 0,
        activeIsPriority: false,
        carrotCap: [8, 12],
        attackCap: [12, 24],
        carrotUsed: [0, 0],
        attackUsed: [0, 0],
        spellCap: 6,
        creepSpellCap: 4,
        spellReserveCap: 4,
        spellUsed: [0, 0],
        spellReserveUsed: [0, 0],
        reflexDodgeCap: 4,
        reflexDodgeUsed: [0, 0],
        outCarrotX: 0,
        outCarrotY: 0,
        outCarrotZ: 128,
        unitLocoLeaseUntil: [],
        unitDodgeLeaseUntil: [],
        unitResumeAtkEnt: [],
        unitResumeAtkAt: [],
        unitCornerSign: [],
        unitCornerUntil: [],
    };
    if (isSrv) {
        for (let i = 1; i <= MAX_UNIT_SOA_SLOT; i++) {
            st.unitLocoLeaseUntil[i] = 0;
            st.unitDodgeLeaseUntil[i] = 0;
            st.unitResumeAtkEnt[i] = -1;
            st.unitResumeAtkAt[i] = 0;
            st.unitCornerSign[i] = 1;
            st.unitCornerUntil[i] = 0;
        }
        st.unitLocoLeaseUntil[0] = 0;
        st.unitDodgeLeaseUntil[0] = 0;
        st.unitResumeAtkEnt[0] = -1;
        st.unitResumeAtkAt[0] = 0;
        st.unitCornerSign[0] = 1;
        st.unitCornerUntil[0] = 0;
    }
    return st;
}

const gNav = globalThis as unknown as { __otSmallGridNavState?: SmallGridState };
const S: SmallGridState =
    typeof IsServer === "function" && IsServer()
        ? (gNav.__otSmallGridNavState ??= createState())
        : createState();

function initSlot(e: number): void {
    S.unitLocoLeaseUntil[e] = 0;
    S.unitDodgeLeaseUntil[e] = 0;
    S.unitResumeAtkEnt[e] = -1;
    S.unitResumeAtkAt[e] = 0;
    S.unitCornerSign[e] = 1;
    S.unitCornerUntil[e] = 0;
}

function toTeamSlot(team?: DotaTeam): 0 | 1 {
    return team === undefined ? S.activeTeamSlot : team === DotaTeam.BADGUYS ? 1 : 0;
}

function setScratch(x: number, y: number, z = S.originZ): Vector {
    const v = S.scratchVec;
    v.x = x;
    v.y = y;
    v.z = z;
    return v;
}

function isInsideArenaRect(x: number, y: number): boolean {
    return mathAbs(x - S.originX) <= S.halfX && mathAbs(y - S.originY) <= S.halfY;
}

function isPointGridWalkable(x: number, y: number): boolean {
    if (!IsServer() || !isInsideArenaRect(x, y)) return false;
    const v = setScratch(x, y, S.originZ);
    return GridNav.IsTraversable(v) && !GridNav.IsBlocked(v);
}

// ============================================================================
// 1. Arena Bounds & Flat Small-Grid Walkability Queries
// ============================================================================

export function setSmallGridArenaBounds(
    originX: number,
    originY: number,
    halfX: number,
    halfY: number,
    originZ = 128,
): void {
    S.originX = originX;
    S.originY = originY;
    S.originZ = originZ;
    S.halfX = mathMax(256, halfX);
    S.halfY = mathMax(256, halfY);
    S.dynamicBlockerUntil = -10;
}

export function getSmallGridArenaBounds(): {
    originX: number;
    originY: number;
    originZ: number;
    halfX: number;
    halfY: number;
} {
    return {
        originX: S.originX,
        originY: S.originY,
        originZ: S.originZ,
        halfX: S.halfX,
        halfY: S.halfY,
    };
}

export function getArenaCellZ(x: number, y: number): number {
    if (!IsServer()) return S.originZ;
    return GetGroundHeight(setScratch(x, y, S.originZ), undefined);
}

export function getArenaCellWalkFlag(x: number, y: number): number {
    return isPointGridWalkable(x, y) ? 1 : 0;
}

export function queryArenaCellWalkableAndZ(
    x: number,
    y: number,
    refZ?: number,
    maxDz?: number,
): boolean {
    if (!isPointGridWalkable(x, y)) return false;
    if (refZ !== undefined && maxDz !== undefined) {
        const z = GetGroundHeight(setScratch(x, y, refZ), undefined);
        if (mathAbs(z - refZ) > maxDz) return false;
    }
    return true;
}

export function getArenaCellClearance(x: number, y: number): number {
    if (!isPointGridWalkable(x, y)) return 0;
    const edgeMargin = mathMin(S.halfX - mathAbs(x - S.originX), S.halfY - mathAbs(y - S.originY));
    if (edgeMargin < 96) return 1;
    if (
        !isPointGridWalkable(x + 96, y) ||
        !isPointGridWalkable(x - 96, y) ||
        !isPointGridWalkable(x, y + 96) ||
        !isPointGridWalkable(x, y - 96)
    ) {
        return 1;
    }
    return 2;
}

export function isRayWalkableToGoal(
    sx: number,
    sy: number,
    sz: number,
    gx: number,
    gy: number,
    stepDist = 48.0,
): boolean {
    if (!IsServer()) return true;
    const dx = gx - sx;
    const dy = gy - sy;
    const len = mathSqrt(dx * dx + dy * dy);
    if (len <= 1.0) return queryArenaCellWalkableAndZ(gx, gy, sz, 96.0);
    const step = mathMax(24.0, stepDist);
    const n = mathMax(1, mathMin(16, math.ceil(len / step)));
    const inv = 1.0 / n;
    for (let i = 1; i <= n; i++) {
        const t = i * inv;
        if (!queryArenaCellWalkableAndZ(sx + dx * t, sy + dy * t, sz, 96.0)) {
            return false;
        }
    }
    return true;
}

export function notifyDynamicTerrainBlocker(durationSec: number): void {
    if (!IsServer() || durationSec <= 0) return;
    const until = GameRules.GetGameTime() + durationSec;
    if (until > S.dynamicBlockerUntil) {
        S.dynamicBlockerUntil = until;
    }
}

export function isDynamicTerrainBlockerActive(): boolean {
    return IsServer() && GameRules.GetGameTime() < S.dynamicBlockerUntil;
}

export function resetSmallGridNavState(): void {
    S.dynamicBlockerUntil = -10;
}

// ============================================================================
// 2. Attack Timing, Per-Tick Budgets, Dodge Leases & Corner Escape
// ============================================================================

export function beginSmallGridTimingTick(
    goodCache: TeamSpatialCache,
    badCache: TeamSpatialCache,
    _now: number,
): void {
    S.lastGoodCache = goodCache;
    S.lastBadCache = badCache;
    S.carrotUsed[0] = 0;
    S.carrotUsed[1] = 0;
    S.attackUsed[0] = 0;
    S.attackUsed[1] = 0;
    S.spellUsed[0] = 0;
    S.spellUsed[1] = 0;
    S.spellReserveUsed[0] = 0;
    S.spellReserveUsed[1] = 0;
    S.reflexDodgeUsed[0] = 0;
    S.reflexDodgeUsed[1] = 0;
}

export function resetSmallGridTimingState(): void {
    if (!IsServer()) return;
    S.carrotUsed[0] = 0;
    S.carrotUsed[1] = 0;
    S.attackUsed[0] = 0;
    S.attackUsed[1] = 0;
    S.spellUsed[0] = 0;
    S.spellUsed[1] = 0;
    S.spellReserveUsed[0] = 0;
    S.spellReserveUsed[1] = 0;
    S.reflexDodgeUsed[0] = 0;
    S.reflexDodgeUsed[1] = 0;
    S.lastGoodCache = undefined;
    S.lastBadCache = undefined;
    const units = Round.actors;
    for (let i = 0; i < units.count; i++) initSlot(units.ids[i]);
}

export function invalidateSmallGridTimingUnit(e: number): void {
    if (!IsServer() || e < 0 || e > MAX_UNIT_SOA_SLOT) return;
    initSlot(e);
}

export function canSpendOrderBudget(isCarrot: boolean, team?: DotaTeam): boolean {
    const t = toTeamSlot(team);
    return isCarrot ? S.carrotUsed[t] < S.carrotCap[t] : S.attackUsed[t] < S.attackCap[t];
}

export function consumeOrderBudget(isCarrot: boolean, team?: DotaTeam): void {
    const t = toTeamSlot(team);
    if (isCarrot) S.carrotUsed[t] += 1;
    else S.attackUsed[t] += 1;
}

export function canSpendSpellBudget(team?: DotaTeam, isReserve?: boolean): boolean {
    const t = toTeamSlot(team);
    if (isReserve === false) return S.spellUsed[t] < S.creepSpellCap;
    const prio = isReserve === true || S.activeIsPriority;
    if (prio) {
        return S.spellReserveUsed[t] < S.spellReserveCap || S.spellUsed[t] < S.spellCap + 2;
    }
    return S.spellUsed[t] < S.spellCap;
}

export function consumeSpellBudget(team?: DotaTeam, isReserve?: boolean): void {
    const t = toTeamSlot(team);
    const prio = isReserve === true || (isReserve === undefined && S.activeIsPriority);
    if (prio) {
        if (S.spellReserveUsed[t] < S.spellReserveCap) S.spellReserveUsed[t] += 1;
        else S.spellUsed[t] += 1;
    } else {
        S.spellUsed[t] += 1;
    }
}

export function canSpendReflexDodgeBudget(team: DotaTeam): boolean {
    return S.reflexDodgeUsed[toTeamSlot(team)] < S.reflexDodgeCap;
}

export function consumeReflexDodgeBudget(team: DotaTeam): void {
    S.reflexDodgeUsed[toTeamSlot(team)] += 1;
}

export function hasActiveLocoLease(uKey: number, now: number): boolean {
    return uKey >= 0 && uKey <= MAX_UNIT_SOA_SLOT && now < (S.unitLocoLeaseUntil[uKey] ?? 0);
}

export function setUnitLocoLease(uKey: number, untilTime: number): void;
export function setUnitLocoLease(uKey: number, goalX: number, goalY: number, untilTime: number): void;
export function setUnitLocoLease(uKey: number, a: number, b?: number, c?: number): void {
    if (uKey < 0 || uKey > MAX_UNIT_SOA_SLOT) return;
    if (!Round.actors.seen[uKey]) Round.actor(uKey);
    S.unitLocoLeaseUntil[uKey] = b !== undefined && c !== undefined ? c : a;
}

export function leaseDodgeSidestep(
    uKey: number,
    resumeTargetEnt: number,
    leaseUntil: number,
    now: number,
): void {
    if (uKey < 0 || uKey > MAX_UNIT_SOA_SLOT) return;
    Round.actor(uKey);
    const clampedUntil = mathMax(now + 0.18, mathMin(now + 0.55, leaseUntil));
    if (clampedUntil > (S.unitDodgeLeaseUntil[uKey] ?? 0)) {
        S.unitDodgeLeaseUntil[uKey] = clampedUntil;
    }
    if (clampedUntil > (S.unitLocoLeaseUntil[uKey] ?? 0)) {
        S.unitLocoLeaseUntil[uKey] = clampedUntil;
    }
    if (resumeTargetEnt >= 0) {
        S.unitResumeAtkEnt[uKey] = resumeTargetEnt;
        S.unitResumeAtkAt[uKey] = clampedUntil;
    }
}

export function hasActiveDodgeLease(uKey: number, now: number): boolean {
    return uKey >= 0 && uKey <= MAX_UNIT_SOA_SLOT && now < (S.unitDodgeLeaseUntil[uKey] ?? 0);
}

export function getOutCarrotX(): number { return S.outCarrotX; }
export function getOutCarrotY(): number { return S.outCarrotY; }
export function getOutCarrotZ(): number { return S.outCarrotZ; }

function getUnitBaseAttackTime(u: CDOTA_BaseNPC, ignoreMods: boolean): number {
    return (u as unknown as { GetBaseAttackTime(ignoreMods: boolean): number }).GetBaseAttackTime(ignoreMods);
}

function isPriorityCaster(u: CDOTA_BaseNPC, isCmd: boolean): boolean {
    return (
        isCmd ||
        u.IsHero() ||
        hasEntFlag(u, UnitFlag.IS_COMMANDER | UnitFlag.IS_CAPTAIN | UnitFlag.IS_ENEMY_LEADER)
    );
}

/**
 * Haste-accurate Source 2 attack timing gate:
 *   `0` = not attacking, `1` = active pre-hit windup (UNINTERRUPTIBLE), `2` = safe post-launch backswing window.
 */
export function getAttackTimingState(unit: CDOTA_BaseNPC, now: number): number {
    const eIdx = unit.entindex() as number;
    if (eIdx >= 0 && eIdx <= MAX_UNIT_SOA_SLOT) {
        const gCache = S.lastGoodCache;
        if (gCache !== undefined) {
            const gCi = gCache.idxByEnt[eIdx];
            if (gCi >= 0 && gCache.ent[gCi] === unit) {
                S.activeTeamSlot = 0;
                S.activeIsPriority = isPriorityCaster(unit, gCache.isCommander[gCi]);
                return gCache.atkTiming[gCi] ?? 0;
            }
        }
        const bCache = S.lastBadCache;
        if (bCache !== undefined) {
            const bCi = bCache.idxByEnt[eIdx];
            if (bCi >= 0 && bCache.ent[bCi] === unit) {
                S.activeTeamSlot = 1;
                S.activeIsPriority = isPriorityCaster(unit, bCache.isCommander[bCi]);
                return bCache.atkTiming[bCi] ?? 0;
            }
        }
    }

    S.activeTeamSlot = unit.GetTeamNumber() === DotaTeam.BADGUYS ? 1 : 0;
    S.activeIsPriority = isPriorityCaster(unit, false);

    if (!unit.IsAttacking() || unit.IsMoving()) return 0;
    const tgt = unit.GetAttackTarget();
    if (tgt === undefined || tgt.IsNull() || !tgt.IsAlive()) return 0;
    const up = unit.GetAbsOrigin();
    const tp = tgt.GetAbsOrigin();
    const dx = tp.x - up.x;
    const dy = tp.y - up.y;
    const maxReach = mathMax(64, unit.Script_GetAttackRange()) + unit.GetHullRadius() + tgt.GetHullRadius() + 72;
    if (dx * dx + dy * dy > maxReach * maxReach) return 0;

    const lastAtk = unit.GetLastAttackTime();
    if (lastAtk <= 0) return unit.IsDisarmed() ? 0 : 1;
    const tAtk = mathMax(0.06, unit.GetSecondsPerAttack(false));
    const frac = mathMin(
        0.65,
        mathMax(0.05, unit.GetAttackAnimationPoint() / mathMax(0.20, getUnitBaseAttackTime(unit, false))),
    );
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

export function checkResumeAttackAfterLease(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    enemyCache: TeamSpatialCache,
    now: number,
    issueAttackFn: IssueAttackFn,
): boolean {
    if (uKey < 0 || uKey > MAX_UNIT_SOA_SLOT) return false;
    const resEnt = S.unitResumeAtkEnt[uKey];
    if (resEnt < 0 || now < S.unitResumeAtkAt[uKey]) return false;
    S.unitResumeAtkEnt[uKey] = -1;
    S.unitResumeAtkAt[uKey] = 0;

    if (resEnt > MAX_UNIT_SOA_SLOT) return false;
    const tIdx = enemyCache.idxByEnt[resEnt];
    if (tIdx < 0) return false;
    const tgt = enemyCache.ent[tIdx];
    if (
        tgt === undefined ||
        tgt.IsNull() ||
        !tgt.IsAlive() ||
        tgt.IsAttackImmune() ||
        tgt.IsInvulnerable() ||
        tgt.IsUnselectable() ||
        unit.IsDisarmed() ||
        !unit.CanEntityBeSeenByMyTeam(tgt)
    ) {
        return false;
    }
    const team = unit.GetTeamNumber();
    if (!canSpendOrderBudget(false, team)) return false;
    if (issueAttackFn(unit, uEntIdx, tgt, tgt.entindex())) {
        consumeOrderBudget(false, team);
        return true;
    }
    return false;
}

function tryCarrotAlongDir(
    ux: number,
    uy: number,
    uz: number,
    dx: number,
    dy: number,
    dist: number,
    clampX: (x: number) => number,
    clampY: (y: number) => number,
): boolean {
    const gx = clampX(ux + dx * dist);
    const gy = clampY(uy + dy * dist);
    if ((gx - ux) * (gx - ux) + (gy - uy) * (gy - uy) < 28.0 * 28.0) return false;
    if (!isRayWalkableToGoal(ux, uy, uz, gx, gy, 48.0)) return false;
    S.outCarrotX = gx;
    S.outCarrotY = gy;
    S.outCarrotZ = getArenaCellZ(gx, gy);
    return true;
}

export function computeCornerEscapePoint(
    uKey: number,
    ux: number,
    uy: number,
    uz: number,
    threatX: number,
    threatY: number,
    rawGx: number,
    rawGy: number,
    origX: number,
    origY: number,
    clampHalfX: number,
    clampHalfY: number,
    now: number,
    clampX: (x: number) => number,
    clampY: (y: number) => number,
): boolean {
    const cx = clampX(rawGx);
    const cy = clampY(rawGy);
    const nearEdge =
        mathAbs(ux - origX) >= clampHalfX - 180.0 ||
        mathAbs(uy - origY) >= clampHalfY - 180.0 ||
        mathAbs(cx - rawGx) > 24.0 ||
        mathAbs(cy - rawGy) > 24.0;
    if (!nearEdge && isRayWalkableToGoal(ux, uy, uz, cx, cy, 48.0)) {
        if ((cx - ux) * (cx - ux) + (cy - uy) * (cy - uy) < 24.0 * 24.0) return false;
        S.outCarrotX = cx;
        S.outCarrotY = cy;
        S.outCarrotZ = getArenaCellZ(cx, cy);
        return true;
    }

    const rdx = ux - threatX;
    const rdy = uy - threatY;
    const rLen = mathSqrt(rdx * rdx + rdy * rdy);
    const qx = rLen > 1.0 ? rdx / rLen : 1.0;
    const qy = rLen > 1.0 ? rdy / rLen : 0.0;
    const toCenX = origX - ux;
    const toCenY = origY - uy;

    const c74 = 0.2756;
    const s74 = 0.9613;
    const dPosX = qx * c74 - qy * s74;
    const dPosY = qx * s74 + qy * c74;
    const dNegX = qx * c74 + qy * s74;
    const dNegY = -qx * s74 + qy * c74;

    let prefSign: number;
    if (uKey >= 0 && uKey <= MAX_UNIT_SOA_SLOT && now < (S.unitCornerUntil[uKey] ?? 0)) {
        prefSign = S.unitCornerSign[uKey] >= 0 ? 1 : -1;
    } else {
        const dotPos = dPosX * toCenX + dPosY * toCenY;
        const dotNeg = dNegX * toCenX + dNegY * toCenY;
        prefSign = mathAbs(dotPos - dotNeg) > 8.0 ? (dotPos >= dotNeg ? 1 : -1) : (uKey & 1) === 0 ? 1 : -1;
    }

    const firstX = prefSign > 0 ? dPosX : dNegX;
    const firstY = prefSign > 0 ? dPosY : dNegY;
    if (tryCarrotAlongDir(ux, uy, uz, firstX, firstY, 185.0, clampX, clampY)) {
        if (uKey >= 0 && uKey <= MAX_UNIT_SOA_SLOT) {
            Round.actor(uKey);
            S.unitCornerSign[uKey] = prefSign;
            S.unitCornerUntil[uKey] = now + 0.55;
        }
        return true;
    }

    const flipSign = -prefSign;
    const secX = flipSign > 0 ? dPosX : dNegX;
    const secY = flipSign > 0 ? dPosY : dNegY;
    if (tryCarrotAlongDir(ux, uy, uz, secX, secY, 185.0, clampX, clampY)) {
        if (uKey >= 0 && uKey <= MAX_UNIT_SOA_SLOT) {
            Round.actor(uKey);
            S.unitCornerSign[uKey] = flipSign;
            S.unitCornerUntil[uKey] = now + 0.55;
        }
        return true;
    }

    if (isRayWalkableToGoal(ux, uy, uz, cx, cy, 48.0) && (cx - ux) * (cx - ux) + (cy - uy) * (cy - uy) >= 24.0 * 24.0) {
        S.outCarrotX = cx;
        S.outCarrotY = cy;
        S.outCarrotZ = getArenaCellZ(cx, cy);
        return true;
    }
    return false;
}

// ============================================================================
// 3. Slot-15 TP Override Sync (Decoupled from Armory Manager)
// ============================================================================

export function syncCommanderSlot15TpOverride(this: void, modeOverride?: CDOTABaseGameMode): void {
    const mode = modeOverride ?? GameRules.GetGameModeEntity();
    if (mode === undefined || mode.IsNull()) return;
    const cmd = getRuntimeHost()?.getCommander();
    const it15 = cmd !== undefined && !cmd.IsNull() ? cmd.GetItemInSlot(TP_NEUTRAL_SLOT) : undefined;
    const nm15 = it15 !== undefined && !it15.IsNull() ? it15.GetAbilityName() : "";
    mode.SetTPScrollSlotItemOverride(NEUTRAL_SLOT_BY_ITEM[nm15] === TP_NEUTRAL_SLOT ? nm15 : "item_tpscroll");
}
