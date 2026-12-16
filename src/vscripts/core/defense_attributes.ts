/**
 * Per-unit defense snapshot. No team, hero, Stamina or input dependency.
 * The owner supplies a deterministic stream key stable across replays, independent of entity allocation.
 */
import { deriveSubSeed, SeededRng } from "./seeded_rng";

export interface DefenseChances {
    guardPct: number;
    deflectPct: number;
}

export interface UnitDefense extends DefenseChances {
    totalPct: number;
    rng: SeededRng;
    guardChipReadyAt: Record<number, number | undefined>;
    deflectDrainReadyAt: Record<number, number | undefined>;
}

/** Update only on a source change. Neither a chance edit nor a bar refill resets cooldowns or RNG. */
export function commitDefenseChances(unit: UnitDefense, chances: DefenseChances): void {
    const { guardPct, deflectPct } = chances;
    const totalPct = deflectPct + guardPct;
    if (!(deflectPct >= 0 && guardPct >= 0 && totalPct <= 100)) {
        error("Defense shares must be nonnegative and total at most 100%");
    }
    unit.guardPct = guardPct;
    unit.deflectPct = deflectPct;
    unit.totalPct = totalPct;
}

export function createUnitDefense(chances: DefenseChances, seed: number, streamKey: number): UnitDefense {
    const unit: UnitDefense = {
        guardPct: 0, deflectPct: 0, totalPct: 0,
        rng: new SeededRng(deriveSubSeed(seed, streamKey)),
        guardChipReadyAt: {}, deflectDrainReadyAt: {},
    };
    commitDefenseChances(unit, chances);
    return unit;
}

/** One draw for a connected, eligible attack. Never roll separately for each tier. */
export function rollDefense(unit: UnitDefense): SlDefenseOutcome {
    if (unit.totalPct === 0) return "normal";
    const draw = unit.rng.nextFloat() * 100;
    if (draw < unit.deflectPct) return "deflect";
    return draw < unit.totalPct ? "guard" : "normal";
}
