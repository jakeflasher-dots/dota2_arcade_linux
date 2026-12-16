/**
 * Portable Guard / Perfect Deflect roll engine, independent defender RNG streams,
 * cooldown reservation, Momentum timers, and synchronous 1-slot Clash detection.
 * Zero Dota entity dependencies.
 */

import { reloadable } from "../lib/tstl-utils";
import { SL_COMBAT, SL_UNIT_DISPLAY_NAMES } from "../shared/tuning_generated";
import { rollDefense, UnitDefense } from "./defense_attributes";

export interface DefenseRollResult {
    outcome: SlDefenseOutcome;
    modifierDeltaPct: number;
    forced: boolean;
    naturalRollUsed: boolean;
    guardChipAllowed: boolean;
    deflectDrainAllowed: boolean;
    clashMatched: boolean;
    clashTrace: SlClashTrace | null;
}

export interface MomentumState {
    stacks: number;
    deadlineTime: number;
}

interface PreviousDefenseSlot {
    epoch: number;
    defender: SlSide;
    attacker: SlSide;
    time: number;
    serial: number;
}

const EPS = SL_COMBAT.stamina.epsilon;
const GUARD_MOD_DELTA = SL_COMBAT.defense.guardModifierDeltaPct;
const DEFLECT_MOD_DELTA = SL_COMBAT.defense.deflectModifierDeltaPct;
const GUARD_CHIP_CD = SL_COMBAT.defense.guardChipCooldownSec;
const DEFLECT_DRAIN_CD = SL_COMBAT.defense.deflectDrainCooldownSec;
const MOMENTUM_DUR = SL_COMBAT.momentum.durationSec;
const MOMENTUM_MAX = SL_COMBAT.momentum.maxStacks;
const MOMENTUM_SR_PER_STACK = SL_COMBAT.momentum.statusResistPctPerStack;
const CLASH_WINDOW = SL_COMBAT.clash.windowSec;

function sideLabel(side: SlSide): string {
    return side === "commander" ? SL_UNIT_DISPLAY_NAMES.commander : SL_UNIT_DISPLAY_NAMES.enemy;
}

@reloadable
export class CombatGuardEngine {
    private momentum: Record<SlSide, MomentumState> = {
        commander: { stacks: 0, deadlineTime: 0 },
        enemy: { stacks: 0, deadlineTime: 0 },
    };

    private lastDefense: PreviousDefenseSlot | undefined = undefined;
    private lastClashTrace: SlClashTrace | null = null;

    public resetDuel(): void {
        this.momentum.commander.stacks = 0;
        this.momentum.commander.deadlineTime = 0;
        this.momentum.enemy.stacks = 0;
        this.momentum.enemy.deadlineTime = 0;

        this.lastDefense = undefined;
        this.lastClashTrace = null;
    }

    public resolveDefenseRoll(params: {
        epoch: number;
        serial: number;
        defender: SlSide;
        attacker: SlSide;
        now: number;
        canRoll: boolean;
        attributes: UnitDefense;
        attackerId: number;
        calibrationOutcome: SlForcedDefenseMode;
    }): DefenseRollResult {
        if (!params.canRoll) {
            return {
                outcome: "normal",
                modifierDeltaPct: 0,
                forced: false,
                naturalRollUsed: false,
                guardChipAllowed: false,
                deflectDrainAllowed: false,
                clashMatched: false,
                clashTrace: null,
            };
        }

        const unit = params.attributes;
        const forced = params.calibrationOutcome !== "";
        const naturalRollUsed = !forced && unit.totalPct > 0;
        const outcome: SlDefenseOutcome = params.calibrationOutcome === ""
            ? rollDefense(unit) : params.calibrationOutcome;

        let guardChipAllowed = false;
        let deflectDrainAllowed = false;
        // Chip and drain have separate per-opponent cooldowns.
        const pKey = params.attackerId;

        if (outcome === "deflect") {
            const readyAt = unit.deflectDrainReadyAt[pKey];
            if (readyAt === undefined || params.now >= readyAt - EPS) {
                deflectDrainAllowed = true;
                unit.deflectDrainReadyAt[pKey] = params.now + DEFLECT_DRAIN_CD;
            }
        } else if (outcome === "guard") {
            const readyAt = unit.guardChipReadyAt[pKey];
            if (readyAt === undefined || params.now >= readyAt - EPS) {
                guardChipAllowed = true;
                unit.guardChipReadyAt[pKey] = params.now + GUARD_CHIP_CD;
            }
        }

        let modifierDeltaPct = 0;
        if (outcome === "guard") {
            modifierDeltaPct = GUARD_MOD_DELTA;
        } else if (outcome === "deflect") {
            modifierDeltaPct = DEFLECT_MOD_DELTA;
        }

        if (outcome === "normal") {
            return {
                outcome,
                modifierDeltaPct,
                forced,
                naturalRollUsed,
                guardChipAllowed,
                deflectDrainAllowed,
                clashMatched: false,
                clashTrace: null,
            };
        }

        // Synchronous 1-slot Clash comparison on real defenses only (normal leaves slot untouched).
        const clash = this.evaluateClash(params.epoch, params.serial, params.defender, params.attacker, params.now);
        return {
            outcome,
            modifierDeltaPct,
            forced,
            naturalRollUsed,
            guardChipAllowed,
            deflectDrainAllowed,
            clashMatched: clash.matched === 1,
            clashTrace: clash,
        };
    }

    private evaluateClash(
        epoch: number,
        serial: number,
        defender: SlSide,
        attacker: SlSide,
        now: number,
    ): SlClashTrace {
        const prev = this.lastDefense;
        let matched = false;
        let reason = "seed";
        let deltaSec = 0;
        let prevSerial = 0;
        let direction = sideLabel(defender);

        if (prev !== undefined) {
            prevSerial = prev.serial;
            direction = sideLabel(prev.defender) + "->" + sideLabel(defender);
            deltaSec = now - prev.time;

            if (prev.epoch !== epoch) {
                reason = "epoch_mismatch";
            } else if (prev.defender !== attacker || prev.attacker !== defender) {
                reason = "same_side";
            } else if (prev.serial === serial) {
                reason = "same_serial";
            } else if (deltaSec < -EPS) {
                reason = "negative_delta";
            } else if (deltaSec > CLASH_WINDOW + EPS) {
                reason = "window_expired";
            } else {
                matched = true;
                reason = "matched";
            }
        }

        // Always replace the 1-slot history with the current real defense.
        this.lastDefense = {
            epoch,
            defender,
            attacker,
            time: now,
            serial,
        };

        const trace: SlClashTrace = {
            prevSerial,
            currSerial: serial,
            direction,
            deltaSec: deltaSec > 0 ? deltaSec : 0,
            matched: matched ? 1 : 0,
            visualRendered: 0,
            audioPlayed: 0,
            reason,
        };
        this.lastClashTrace = trace;
        return trace;
    }

    public clearClashHistory(): void {
        this.lastDefense = undefined;
    }

    public getLastClashTrace(): SlClashTrace | null {
        return this.lastClashTrace;
    }

    public getMomentumStacks(side: SlSide, now: number): number {
        const m = this.momentum[side];
        if (m.stacks > 0 && now >= m.deadlineTime - EPS) {
            m.stacks = 0;
            m.deadlineTime = 0;
        }
        return m.stacks;
    }

    public addMomentumStack(side: SlSide, now: number): { stacks: number; deadlineTime: number } {
        this.getMomentumStacks(side, now);
        const m = this.momentum[side];
        if (m.stacks < MOMENTUM_MAX) {
            m.stacks += 1;
        }
        m.deadlineTime = now + MOMENTUM_DUR;
        return { stacks: m.stacks, deadlineTime: m.deadlineTime };
    }

    public getMomentumDeadline(side: SlSide, now: number): number {
        if (this.getMomentumStacks(side, now) <= 0) {
            return 0;
        }
        return this.momentum[side].deadlineTime;
    }

    public getStatusResistPct(side: SlSide, now: number): number {
        return this.getMomentumStacks(side, now) * MOMENTUM_SR_PER_STACK;
    }

    public clearMomentum(side: SlSide): void {
        const m = this.momentum[side];
        m.stacks = 0;
        m.deadlineTime = 0;
    }

    public scaleControlDuration(targetSide: SlSide, baseDurationSec: number, now: number): number {
        if (baseDurationSec <= 0) {
            return 0;
        }
        const srPct = this.getStatusResistPct(targetSide, now);
        const factor = math.max(0, 1.0 - srPct * 0.01);
        return baseDurationSec * factor;
    }
}
