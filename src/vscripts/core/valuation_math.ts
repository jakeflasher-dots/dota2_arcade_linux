/**
 * Optional Commander Valuation Math for the Adaptive Encounter Director (`core/valuation_math.ts`).
 *
 * Gated behind `BALANCE.combat.optionalMechanics.amonDirectorEnabled` (`false` by default).
 */

import { BALANCE } from "../data/balance_generated";
import type { BossBuildValueResult } from "./boss_valuation";

/** Commander and equipment inputs to the director valuation. */
export interface OmgValuationContext {
    boss?: BossBuildValueResult;
    /** Combat value of the Commander's active equipment. */
    unassignedActiveItemsGold: number;
    /** Weighted contribution from stored items (optional). */
    warChestFlexGold?: number;
    /** Current Main Commander level (`1..30`). */
    commanderLevel: number;
    /** Total Commander Item Potency (器威) in percentage points. */
    totalItemPotencyPct?: number;
    /** Optional subset of active Commander item gold belonging to offensive/damage/shred items. */
    offensiveActiveItemsGold?: number;
    /** Equipped skill synergy and empirical adjustment from combat telemetry. */
    omgPriorBonus?: number;
    empiricalDelta?: number;
}

export interface ValuationResult {
    potencyInteraction: number;
    evaluatedV: number;
    leanV: number;
    projectionPressure: number;
    projectionBonusPct: number;
    projectionClones: number;
}

function clamp(v: number, lo: number, hi: number): number {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

export function computeCommanderValuation(round: number, ctx: OmgValuationContext): ValuationResult {
    const dir = BALANCE.director;
    if (BALANCE.combat.optionalMechanics.amonDirectorEnabled !== true) {
        return {
            potencyInteraction: 0,
            evaluatedV: dir.leanV,
            leanV: dir.leanV,
            projectionPressure: 0,
            projectionBonusPct: 0,
            projectionClones: 0,
        };
    }

    const maxCurveIdx = Math.max(1, dir.priorValuationCurve.length - 1);
    const rIdx = clamp(Math.floor(round), 1, maxCurveIdx);
    const wRef = (dir.priorValuationCurve[rIdx] ?? dir.priorValuationCurve[maxCurveIdx] ?? 600) + (ctx.boss?.statReference ?? 0);
    const itemPotencyFrac = clamp((ctx.totalItemPotencyPct ?? 0) * 0.01, 0, 3.0);
    const rawActiveGold = Math.max(0, ctx.unassignedActiveItemsGold);
    const offensiveGold =
        ctx.offensiveActiveItemsGold !== undefined
            ? clamp(ctx.offensiveActiveItemsGold, 0, rawActiveGold)
            : rawActiveGold;
    const nonOffensiveGold = Math.max(0, rawActiveGold - offensiveGold);
    const potencyScaledActiveGold =
        nonOffensiveGold + offensiveGold * (1.0 + dir.itemPotencyValuationWeight * itemPotencyFrac);
    const spentWealth = potencyScaledActiveGold + (ctx.boss?.statValue ?? Math.max(0, ctx.warChestFlexGold ?? 0));
    const baselineFloor = wRef * dir.wealthFloorRatio;
    const wEff =
        spentWealth >= baselineFloor
            ? spentWealth
            : baselineFloor + (spentWealth - baselineFloor) * dir.wealthUnderFloorSlope;

    const beta = wEff / Math.max(1, wRef);

    let rawV: number;
    if (beta <= 1.0) {
        rawV = 68 + 29 * Math.pow(Math.max(0, beta), 0.72);
    } else if (beta <= 1.30) {
        rawV = 97 + (7.0 * (beta - 1.0)) / 0.30;
    } else {
        rawV = 104 + 132 * Math.log(1.0 + 0.62 * (beta - 1.30));
    }

    const econV = Math.max(50, rawV);
    const evaluatedV = clamp(
        econV + (ctx.omgPriorBonus ?? 0) + (ctx.empiricalDelta ?? 0),
        50,
        420,
    );
    const leanV = dir.leanV;

    const excessU = Math.max(0, evaluatedV - leanV);
    const e = Math.exp((-2.0 * excessU) / Math.max(1, dir.amonTanhMax.hpScale));
    const projectionBonusPct = (dir.amonTanhMax.hpPct * (1.0 - e)) / (1.0 + e);
    const projectionPressure = projectionBonusPct / 100.0;

    let projectionClones = 0;
    if (evaluatedV >= 260) {
        projectionClones = 3;
    } else if (evaluatedV >= 182) {
        projectionClones = 2;
    } else if (evaluatedV >= 136) {
        projectionClones = 1;
    }

    return {
        potencyInteraction: potencyScaledActiveGold - rawActiveGold,
        evaluatedV,
        leanV,
        projectionPressure,
        projectionBonusPct,
        projectionClones,
    };
}
