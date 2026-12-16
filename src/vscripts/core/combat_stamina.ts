/**
 * Portable, event-driven Stamina pool, damage split, fractional HP carry,
 * Recovery opportunity, diminishing bar capacity, shield grant, drain and transfer engine.
 * Zero Dota entity dependencies.
 */

import { reloadable } from "../lib/tstl-utils";
import { SL_COMBAT } from "../shared/tuning_generated";

export interface StaminaFighterState {
    side: SlSide;
    enrolled: boolean;
    maxHpSnapshot: number;
    baseCapacityPct: number;
    baseCapacity: number;
    barIndex: number;
    barId: number;
    state: SlStaminaState;
    current: number;
    capacity: number;
    hasTakenDamageOrDrain: boolean;
    recoveryAttemptUsed: boolean;
    recoveryAttemptId: number;
    recoverySoftInterrupted: boolean;
    stateStartTime: number;
    stateDeadlineTime: number;
    hpCarry: number;
}

export interface StaminaSplitResult {
    rawDamage: number;
    blocked: number;
    extraErosion: number;
    spent: number;
    hpOwed: number;
    barBroken: boolean;
    recoveryOpened: boolean;
    barIdBefore: number;
    barIdAfter: number;
    staminaAfter: number;
}

export interface StaminaCarryResult {
    actualIntHp: number;
    suppressEngineDamage: boolean;
    carryAfter: number;
}

export interface StaminaCallbacks {
    scaleBreakDuration(side: SlSide, baseDurationSec: number, now: number): number;
    onBreak(side: SlSide, deadline: number, now: number): void;
    onRecoveryOpened(side: SlSide, barIndex: number, deadline: number, now: number): void;
    onRecoverySoft(side: SlSide, now: number): void;
    onRecoveryCancelled(side: SlSide, reason: "hard_cc" | "break" | "death" | "reset", now: number): void;
    onRecoveryResolved(side: SlSide, gained: number, wasSoft: boolean, now: number): void;
    onRefill(side: SlSide, newBarIndex: number, newCapacity: number, now: number): void;
    onStateDirty(side: SlSide, forceImmediate: boolean): void;
    scheduleDeadline(side: SlSide, epoch: number, deadlineSec: number): void;
    getExistingControlFlags(side: SlSide, now: number): { hard: boolean; soft: boolean };
}

interface ReductionResult {
    actualReduced: number;
    barBroken: boolean;
    recoveryOpened: boolean;
}

const EPS = SL_COMBAT.stamina.epsilon;
const ABSORB_SHARE = SL_COMBAT.stamina.absorbSharePct * 0.01;
const BAR_FACTORS = SL_COMBAT.stamina.barCapacityFactors;
const LAST_BAR_INDEX = SL_COMBAT.stamina.barCount - 1;
const THRESHOLD_FRAC = SL_COMBAT.recovery.thresholdPct * 0.01;
const RECOVERY_WINDOW_SEC = SL_COMBAT.recovery.windowSec;
const RECOVERY_GAIN_FRAC = SL_COMBAT.recovery.gainPct * 0.01;
const RECOVERY_SOFT_MULT = SL_COMBAT.recovery.softInterruptMult;
const BASE_EXPOSURE_SEC = SL_COMBAT.recovery.exposureDurationSec;
const EXTRA_EROSION_PER_STACK = SL_COMBAT.momentum.extraStaminaErosionPctPerStack * 0.01;
const MAX_MOMENTUM_STACKS = SL_COMBAT.momentum.maxStacks;

function isFinitePositiveOrZero(v: number): boolean {
    return v === v && v !== math.huge && v !== -math.huge && v >= 0;
}

function makeEmptyFighter(side: SlSide): StaminaFighterState {
    return {
        side,
        enrolled: false,
        maxHpSnapshot: 0,
        baseCapacityPct: SL_COMBAT.stamina.baseCapacityPct,
        baseCapacity: 0,
        barIndex: 0,
        barId: 0,
        state: "UNENROLLED",
        current: 0,
        capacity: 0,
        hasTakenDamageOrDrain: false,
        recoveryAttemptUsed: false,
        recoveryAttemptId: 0,
        recoverySoftInterrupted: false,
        stateStartTime: 0,
        stateDeadlineTime: 0,
        hpCarry: 0,
    };
}

@reloadable
export class CombatStaminaEngine {
    private callbacks: StaminaCallbacks;
    private epoch = 0;
    private nextBarId = 0;
    private commander: StaminaFighterState = makeEmptyFighter("commander");
    private enemy: StaminaFighterState = makeEmptyFighter("enemy");

    constructor(callbacks: StaminaCallbacks) {
        this.callbacks = callbacks;
    }

    public getFighter(side: SlSide): StaminaFighterState {
        return side === "commander" ? this.commander : this.enemy;
    }

    public resetDuel(
        epoch: number,
        now: number,
        cmdConfig: { enrolled: boolean; maxHp: number; baseCapacityPct: number },
        enemyConfig: { enrolled: boolean; maxHp: number; baseCapacityPct: number },
    ): void {
        this.epoch = epoch;
        this.initFighter(this.commander, now, cmdConfig);
        this.initFighter(this.enemy, now, enemyConfig);
    }

    private initFighter(
        f: StaminaFighterState,
        now: number,
        cfg: { enrolled: boolean; maxHp: number; baseCapacityPct: number },
    ): void {
        const safeHp = isFinitePositiveOrZero(cfg.maxHp) ? cfg.maxHp : 0;
        const safePct = isFinitePositiveOrZero(cfg.baseCapacityPct) ? cfg.baseCapacityPct : 0;
        f.enrolled = cfg.enrolled;
        f.maxHpSnapshot = safeHp;
        f.baseCapacityPct = safePct;
        f.barIndex = 0;
        f.hasTakenDamageOrDrain = false;
        f.recoveryAttemptUsed = false;
        f.recoveryAttemptId = 0;
        f.recoverySoftInterrupted = false;
        f.stateStartTime = now;
        f.stateDeadlineTime = 0;
        f.hpCarry = 0;

        if (!cfg.enrolled) {
            f.baseCapacity = 0;
            f.barId = 0;
            f.state = "UNENROLLED";
            f.capacity = 0;
            f.current = 0;
            return;
        }

        f.baseCapacity = safeHp * safePct * 0.01;
        this.openBar(f, 0, now);
    }

    /** Each refill gets a new identity, even when the visible capacity stays the same.
     * Earlier chips and drains belong to their original bar. Preserve fractional HP
     * carry, cooldowns, stream state and the monotonic recovery attempt ID. */
    private openBar(f: StaminaFighterState, index: number, now: number): void {
        f.barIndex = index;
        f.barId = ++this.nextBarId;
        f.capacity = f.baseCapacity * BAR_FACTORS[index];
        f.current = f.capacity;
        f.state = "GUARDING";
        f.hasTakenDamageOrDrain = false;
        f.recoveryAttemptUsed = false;
        f.recoverySoftInterrupted = false;
        f.stateStartTime = now;
        f.stateDeadlineTime = 0;
    }

    /** Strictly settles due deadlines (`now >= deadline - eps`): payout/refill wins over newly arrived CC/hits at equality. */
    public settleDue(side: SlSide, now: number): boolean {
        const f = this.getFighter(side);
        if (!f.enrolled) {
            return false;
        }
        if (f.state === "RECOVERING") {
            if (f.stateDeadlineTime > 0 && now >= f.stateDeadlineTime - EPS) {
                const wasSoft = f.recoverySoftInterrupted;
                const frac = wasSoft ? RECOVERY_GAIN_FRAC * RECOVERY_SOFT_MULT : RECOVERY_GAIN_FRAC;
                const rawGain = f.capacity * frac;
                const headroom = math.max(0, f.capacity - f.current);
                let gained = math.min(rawGain, headroom);
                let nextVal = f.current + gained;
                if (f.capacity - nextVal <= EPS) {
                    nextVal = f.capacity;
                    gained = math.max(0, nextVal - f.current);
                }
                if (gained <= EPS) {
                    gained = 0;
                }
                f.current = nextVal;
                f.state = "GUARDING";
                f.stateStartTime = now;
                f.stateDeadlineTime = 0;
                f.recoverySoftInterrupted = false;

                this.callbacks.onRecoveryResolved(side, gained, wasSoft, now);
                this.callbacks.onStateDirty(side, true);
                return true;
            }
            return false;
        }

        if (f.state === "EXPOSED") {
            if (f.stateDeadlineTime > 0 && now >= f.stateDeadlineTime - EPS) {
                // The last capacity is a floor. A fresh bar still earns its own recovery attempt.
                this.openBar(f, math.min(f.barIndex + 1, LAST_BAR_INDEX), now);
                this.callbacks.onRefill(side, f.barIndex, f.capacity, now);
                this.callbacks.onStateDirty(side, true);
                return true;
            }
            return false;
        }

        return false;
    }

    public settleAllDue(now: number): void {
        this.settleDue("commander", now);
        this.settleDue("enemy", now);
    }

    /** Single authoritative reduction transition: clamps to zero, commits state before callbacks, evaluates break before recovery. */
    private applyReduction(f: StaminaFighterState, amount: number, now: number): ReductionResult {
        if (
            !f.enrolled ||
            (f.state !== "GUARDING" && f.state !== "RECOVERING") ||
            f.current <= EPS ||
            !isFinitePositiveOrZero(amount) ||
            amount <= EPS
        ) {
            return { actualReduced: 0, barBroken: false, recoveryOpened: false };
        }

        const prev = f.current;
        let actualReduced = math.min(prev, amount);
        let nextVal = prev - actualReduced;
        const half = f.capacity * THRESHOLD_FRAC;

        if (nextVal <= EPS) {
            nextVal = 0;
            actualReduced = prev;
        } else if (math.abs(nextVal - half) <= EPS) {
            nextVal = half;
            actualReduced = math.max(0, prev - nextVal);
        }

        f.current = nextVal;
        f.hasTakenDamageOrDrain = true;

        // Evaluate break before recovery; zero-crossing skips recovery completely.
        if (f.current <= EPS) {
            f.current = 0;
            const wasRecovering = f.state === "RECOVERING";
            // Snapshot the carrier's resistance once. Later buffs cannot move this deadline.
            const deadline = now + this.callbacks.scaleBreakDuration(f.side, BASE_EXPOSURE_SEC, now);
            // Retire the broken bar before notifications. Only expiry starts a fresh bar.
            f.barId = 0;
            f.recoverySoftInterrupted = false;
            f.state = "EXPOSED";
            f.stateStartTime = now;
            f.stateDeadlineTime = deadline;
            if (wasRecovering) this.callbacks.onRecoveryCancelled(f.side, "break", now);
            this.callbacks.onBreak(f.side, deadline, now);
            this.callbacks.scheduleDeadline(f.side, this.epoch, deadline);
            this.callbacks.onStateDirty(f.side, true);
            return { actualReduced, barBroken: true, recoveryOpened: false };
        }

        // Check first strictly-below-half crossing on a guarding bar.
        if (
            f.state === "GUARDING" &&
            !f.recoveryAttemptUsed &&
            RECOVERY_GAIN_FRAC > EPS &&
            prev >= half - EPS &&
            f.current < half - EPS
        ) {
            f.recoveryAttemptUsed = true;
            f.recoveryAttemptId += 1;
            const existingCc = this.callbacks.getExistingControlFlags(f.side, now);
            const deadline = now + RECOVERY_WINDOW_SEC;

            if (existingCc.hard) {
                f.state = "GUARDING";
                f.stateStartTime = now;
                f.stateDeadlineTime = 0;
                f.recoverySoftInterrupted = false;
                this.callbacks.onRecoveryOpened(f.side, f.barIndex, deadline, now);
                this.callbacks.onRecoveryCancelled(f.side, "hard_cc", now);
                this.callbacks.onStateDirty(f.side, true);
                return { actualReduced, barBroken: false, recoveryOpened: true };
            }

            f.state = "RECOVERING";
            f.stateStartTime = now;
            f.stateDeadlineTime = deadline;
            f.recoverySoftInterrupted = existingCc.soft;

            this.callbacks.onRecoveryOpened(f.side, f.barIndex, deadline, now);
            if (existingCc.soft) {
                this.callbacks.onRecoverySoft(f.side, now);
            }
            this.callbacks.scheduleDeadline(f.side, this.epoch, deadline);
            this.callbacks.onStateDirty(f.side, false);
            return { actualReduced, barBroken: false, recoveryOpened: true };
        }

        this.callbacks.onStateDirty(f.side, false);
        return { actualReduced, barBroken: false, recoveryOpened: false };
    }

    public splitDamage(
        side: SlSide,
        survivingDamage: number,
        attackerMomentumStacks: number,
        now: number,
    ): StaminaSplitResult {
        this.settleDue(side, now);
        const f = this.getFighter(side);
        const barIdBefore = f.barId;

        if (!isFinitePositiveOrZero(survivingDamage) || survivingDamage <= EPS) {
            return {
                rawDamage: 0,
                blocked: 0,
                extraErosion: 0,
                spent: 0,
                hpOwed: 0,
                barBroken: false,
                recoveryOpened: false,
                barIdBefore,
                barIdAfter: f.barId,
                staminaAfter: f.current,
            };
        }

        // Snap Dota float32 mitigation quantization noise (e.g., 100 * (1 - 0.2f) = 79.99999237 -> 80)
        // while preserving genuine fractional damage (e.g., 62.5 from armor).
        const nearestInt = math.floor(survivingDamage + 0.5);
        if (math.abs(survivingDamage - nearestInt) <= EPS) {
            survivingDamage = nearestInt;
        }

        if (!f.enrolled || (f.state !== "GUARDING" && f.state !== "RECOVERING") || f.current <= EPS) {
            return {
                rawDamage: survivingDamage,
                blocked: 0,
                extraErosion: 0,
                spent: 0,
                hpOwed: survivingDamage,
                barBroken: false,
                recoveryOpened: false,
                barIdBefore,
                barIdAfter: f.barId,
                staminaAfter: f.current,
            };
        }

        const stacks = attackerMomentumStacks > 0 ? math.min(MAX_MOMENTUM_STACKS, math.floor(attackerMomentumStacks)) : 0;
        const available = f.current;
        const blocked = math.min(available, survivingDamage * ABSORB_SHARE);
        const remainingAfterBlocked = math.max(0, available - blocked);
        const extraErosion = math.min(remainingAfterBlocked, blocked * EXTRA_EROSION_PER_STACK * stacks);
        const totalSpend = blocked + extraErosion;
        const rawHpOwed = survivingDamage - blocked;
        const hpOwed = rawHpOwed <= EPS ? 0 : rawHpOwed;

        const res = this.applyReduction(f, totalSpend, now);
        return {
            rawDamage: survivingDamage,
            blocked,
            extraErosion,
            spent: res.actualReduced,
            hpOwed,
            barBroken: res.barBroken,
            recoveryOpened: res.recoveryOpened,
            barIdBefore,
            barIdAfter: f.barId,
            staminaAfter: f.current,
        };
    }

    public applyHpCarry(side: SlSide, hpOwed: number, infiniteHp: boolean): StaminaCarryResult {
        const f = this.getFighter(side);
        if (infiniteHp) {
            f.hpCarry = 0;
            return { actualIntHp: 0, suppressEngineDamage: true, carryAfter: 0 };
        }
        if (!isFinitePositiveOrZero(hpOwed) || hpOwed <= EPS) {
            return { actualIntHp: 0, suppressEngineDamage: true, carryAfter: f.hpCarry };
        }

        const total = f.hpCarry + hpOwed;
        let whole = math.floor(total);
        let rem = total - whole;
        if (1.0 - rem <= EPS) {
            whole += 1;
            rem = 0;
        } else if (rem <= EPS) {
            rem = 0;
        }
        f.hpCarry = rem;

        if (whole <= 0) {
            return { actualIntHp: 0, suppressEngineDamage: true, carryAfter: rem };
        }
        return { actualIntHp: whole, suppressEngineDamage: false, carryAfter: rem };
    }

    public clearHpCarry(side: SlSide): void {
        this.getFighter(side).hpCarry = 0;
    }

    public clearAllHpCarry(): void {
        this.commander.hpCarry = 0;
        this.enemy.hpCarry = 0;
    }

    public drain(
        side: SlSide,
        points: number,
        now: number,
        expectedBarId?: number,
    ): {
        actualDrained: number;
        barBroken: boolean;
        recoveryOpened: boolean;
        discardedStaleBar: boolean;
    } {
        this.settleDue(side, now);
        const f = this.getFighter(side);

        if (expectedBarId !== undefined && f.barId !== expectedBarId) {
            return {
                actualDrained: 0,
                barBroken: false,
                recoveryOpened: false,
                discardedStaleBar: true,
            };
        }

        if (!isFinitePositiveOrZero(points) || points <= EPS) {
            return {
                actualDrained: 0,
                barBroken: false,
                recoveryOpened: false,
                discardedStaleBar: false,
            };
        }

        const res = this.applyReduction(f, points, now);
        return {
            actualDrained: res.actualReduced,
            barBroken: res.barBroken,
            recoveryOpened: res.recoveryOpened,
            discardedStaleBar: false,
        };
    }

    public grant(
        side: SlSide,
        points: number,
        shieldType: SlShieldType,
        now: number,
    ): { accepted: boolean; actualGranted: number; rejectCode?: string } {
        if (!isFinitePositiveOrZero(points) || points <= EPS) {
            return { accepted: false, actualGranted: 0, rejectCode: "sl_rej_invalid_amount" };
        }
        if (shieldType !== "universal" && shieldType !== "physical" && shieldType !== "magical") {
            return { accepted: false, actualGranted: 0, rejectCode: "sl_rej_invalid_shield_type" };
        }

        this.settleDue(side, now);
        const f = this.getFighter(side);

        if (!f.enrolled) {
            return { accepted: false, actualGranted: 0, rejectCode: "sl_rej_unenrolled" };
        }
        if (f.state !== "GUARDING" && f.state !== "RECOVERING") {
            return { accepted: false, actualGranted: 0, rejectCode: "sl_rej_exposed" };
        }

        const headroom = math.max(0, f.capacity - f.current);
        let granted = math.min(points, headroom);
        let nextVal = f.current + granted;
        if (f.capacity - nextVal <= EPS) {
            nextVal = f.capacity;
            granted = math.max(0, nextVal - f.current);
        }
        if (granted <= EPS) {
            granted = 0;
        }
        f.current = nextVal;

        if (granted > 0) {
            this.callbacks.onStateDirty(side, false);
        }
        return { accepted: true, actualGranted: granted };
    }

    public transfer(
        fromSide: SlSide,
        toSide: SlSide,
        points: number,
        now: number,
    ): { accepted: boolean; moved: number; donorBroken: boolean; rejectCode?: string } {
        if (fromSide === toSide) {
            return { accepted: false, moved: 0, donorBroken: false, rejectCode: "sl_rej_same_side" };
        }
        if (!isFinitePositiveOrZero(points) || points <= EPS) {
            return { accepted: false, moved: 0, donorBroken: false, rejectCode: "sl_rej_invalid_amount" };
        }

        this.settleDue(fromSide, now);
        this.settleDue(toSide, now);

        const donor = this.getFighter(fromSide);
        const receiver = this.getFighter(toSide);

        if (!donor.enrolled || (donor.state !== "GUARDING" && donor.state !== "RECOVERING") || donor.current <= EPS) {
            return { accepted: false, moved: 0, donorBroken: false, rejectCode: "sl_rej_donor_ineligible" };
        }
        if (!receiver.enrolled || (receiver.state !== "GUARDING" && receiver.state !== "RECOVERING")) {
            return { accepted: false, moved: 0, donorBroken: false, rejectCode: "sl_rej_receiver_ineligible" };
        }

        const headroom = math.max(0, receiver.capacity - receiver.current);
        if (headroom <= EPS) {
            return { accepted: false, moved: 0, donorBroken: false, rejectCode: "sl_rej_receiver_full" };
        }

        const moved = math.min(points, math.min(donor.current, headroom));
        if (moved <= EPS) {
            return { accepted: false, moved: 0, donorBroken: false, rejectCode: "sl_rej_no_transfer" };
        }

        // Commit receiver balance BEFORE firing any donor transition callbacks.
        let nextReceiver = receiver.current + moved;
        if (receiver.capacity - nextReceiver <= EPS) {
            nextReceiver = receiver.capacity;
        }
        receiver.current = nextReceiver;

        const donorRes = this.applyReduction(donor, moved, now);
        this.callbacks.onStateDirty(toSide, false);

        return {
            accepted: true,
            moved: donorRes.actualReduced,
            donorBroken: donorRes.barBroken,
        };
    }

    /** Permitted ONLY on a fresh, guarded bar before its first damage/drain; places balance directly without crossing/rearming. */
    public setCalibrationBalance(side: SlSide, targetAmount: number, now: number): { ok: boolean; rejectCode?: string } {
        if (!isFinitePositiveOrZero(targetAmount) || targetAmount <= EPS) {
            return { ok: false, rejectCode: "sl_rej_invalid_amount" };
        }
        this.settleDue(side, now);
        const f = this.getFighter(side);
        if (!f.enrolled) {
            return { ok: false, rejectCode: "sl_rej_unenrolled" };
        }
        if (f.state !== "GUARDING" || f.hasTakenDamageOrDrain || f.recoveryAttemptUsed) {
            return { ok: false, rejectCode: "sl_rej_not_fresh_bar" };
        }
        if (targetAmount > f.capacity + EPS) {
            return { ok: false, rejectCode: "sl_rej_exceeds_capacity" };
        }

        f.current = math.min(f.capacity, targetAmount);
        this.callbacks.onStateDirty(side, true);
        return { ok: true };
    }

    /** Settles due deadlines first, then cancels recovery on hard CC or latches soft interruption once per attempt. */
    public observeControl(side: SlSide, kind: "hard" | "soft", now: number): boolean {
        this.settleDue(side, now);
        const f = this.getFighter(side);
        if (!f.enrolled || f.state !== "RECOVERING" || f.recoveryAttemptId <= 0) {
            return false;
        }
        if (kind === "hard") {
            f.state = "GUARDING";
            f.stateStartTime = now;
            f.stateDeadlineTime = 0;
            f.recoverySoftInterrupted = false;
            this.callbacks.onRecoveryCancelled(side, "hard_cc", now);
            this.callbacks.onStateDirty(side, true);
            return true;
        }
        if (f.recoverySoftInterrupted) {
            return false;
        }
        f.recoverySoftInterrupted = true;
        this.callbacks.onRecoverySoft(side, now);
        this.callbacks.onStateDirty(side, true);
        return true;
    }

    public onFighterDeath(side: SlSide, now: number): void {
        const f = this.getFighter(side);
        f.hpCarry = 0;
        if (!f.enrolled) {
            return;
        }
        if (f.state === "RECOVERING") {
            f.state = "GUARDING";
            f.stateStartTime = now;
            f.stateDeadlineTime = 0;
            f.recoverySoftInterrupted = false;
            this.callbacks.onRecoveryCancelled(side, "death", now);
            this.callbacks.onStateDirty(side, true);
            return;
        }
        if (f.state === "EXPOSED") {
            f.stateDeadlineTime = 0;
        }
    }

    public canRollDefense(side: SlSide, now: number): boolean {
        this.settleDue(side, now);
        const f = this.getFighter(side);
        if (!f.enrolled) {
            return true;
        }
        return (f.state === "GUARDING" || f.state === "RECOVERING") && f.current > EPS;
    }
}
