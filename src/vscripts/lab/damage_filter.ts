/**
 * Server SetDamageFilter handler for Stamina Lab (§2.1, §2.3, §2.4, §6.2).
 * Single authoritative writer of the 65/35 Stamina/HP split, fractional HP carry,
 * and infinite-HP suppression.
 */

import { CombatGuardEngine } from "../core/combat_guard";
import { CombatStaminaEngine } from "../core/combat_stamina";
import { peekDamageScope, UnitStateSoA } from "../core/unit_state_soa";
import { SL_COMBAT } from "../shared/tuning_generated";

export interface PendingOrdinaryImpactTrace {
    record: number;
    attackerSide: SlSide;
    defenderSide: SlSide;
    serial: number;
    outcome: SlDefenseOutcome;
    forced: 0 | 1;
    rawDamage: number;
}

export interface SlDamageFilterHost {
    readonly stamina: CombatStaminaEngine;
    readonly guard: CombatGuardEngine;
    getEpoch(): number;
    getPhase(): SlPhase;
    isInfiniteHp(): boolean;
    getActiveUnit(side: SlSide): CDOTA_BaseNPC | undefined;
    settleDueDeadlines(now: number): void;
    consumePendingOrdinaryTrace(
        attackerSide: SlSide,
        defenderSide: SlSide,
    ): PendingOrdinaryImpactTrace | undefined;
    nextImpactSerial(): number;
    recordUnknownSource(
        attackerSide: SlSide | undefined,
        victimSide: SlSide | undefined,
        damage: number,
        inflictorIdx: EntityIndex | undefined,
        now: number,
    ): void;
    recordFilterTotalsAndTrace(
        victimSide: SlSide,
        hpLost: number,
        hpOwed: number,
        blocked: number,
        extraErosion: number,
        trace: SlLastImpactTrace,
    ): void;
}

function verifyScopeInflictor(
    expectedName: string,
    inflictorIdx: EntityIndex | undefined,
): boolean {
    if (expectedName === "") {
        return true;
    }
    if (inflictorIdx === undefined) {
        return false;
    }
    const ent = EntIndexToHScript(inflictorIdx) as CDOTABaseAbility | undefined;
    if (ent === undefined || ent.IsNull()) {
        return false;
    }
    return ent.GetAbilityName() === expectedName;
}

function handleHpLossBypass(
    host: SlDamageFilterHost,
    event: DamageFilterEvent,
    attackerSide: SlSide,
    victimSide: SlSide,
    origin: SlDamageOrigin,
    serial: number,
    rawDamage: number,
    postDefenseDamage: number,
    now: number,
): boolean {
    const inputDamage = math.max(0, event.damage);
    const carry = host.stamina.applyHpCarry(victimSide, inputDamage, host.isInfiniteHp());
    const fState = host.stamina.getFighter(victimSide);
    const trace: SlLastImpactTrace = {
        serial,
        gameTime: now,
        attackerSide,
        defenderSide: victimSide,
        origin,
        outcome: "normal",
        forced: 0,
        rawDamage,
        postDefenseDamage,
        filterInputDamage: inputDamage,
        staminaBlocked: 0,
        staminaExtraErosion: 0,
        staminaSpent: 0,
        hpOwed: inputDamage,
        actualHpLost: carry.actualIntHp,
        hpCarryAfter: carry.carryAfter,
        staminaAfter: fState.current,
        barBroken: 0,
        recoveryOpened: 0,
        note: "hploss_bypass",
    };
    host.recordFilterTotalsAndTrace(victimSide, carry.actualIntHp, inputDamage, 0, 0, trace);
    if (carry.suppressEngineDamage) {
        return false;
    }
    event.damage = carry.actualIntHp;
    return true;
}

export function handleLabDamageFilter(
    host: SlDamageFilterHost,
    event: DamageFilterEvent,
): boolean {
    if (host.getPhase() !== "LIVE" || !(event.damage > 0) || event.damage >= math.huge) {
        return false;
    }

    const victimIdx = event.entindex_victim_const;
    const attackerIdx = event.entindex_attacker_const;
    const inflictorIdx = event.entindex_inflictor_const;

    const victimSide = UnitStateSoA.sideByEnt[victimIdx];
    const attackerSide = UnitStateSoA.sideByEnt[attackerIdx];
    if (
        victimSide === undefined ||
        attackerSide === undefined ||
        victimSide === attackerSide ||
        UnitStateSoA.isParked[victimIdx] === true ||
        UnitStateSoA.isParked[attackerIdx] === true ||
        UnitStateSoA.isDuelist[victimIdx] !== true ||
        UnitStateSoA.isDuelist[attackerIdx] !== true
    ) {
        return false;
    }

    const victimUnit = host.getActiveUnit(victimSide);
    const attackerUnit = host.getActiveUnit(attackerSide);
    if (
        victimUnit === undefined ||
        attackerUnit === undefined ||
        victimUnit.entindex() !== victimIdx ||
        attackerUnit.entindex() !== attackerIdx ||
        !victimUnit.IsAlive()
    ) {
        return false;
    }

    const now = GameRules.GetGameTime();
    host.settleDueDeadlines(now);
    if (host.getPhase() !== "LIVE" || !victimUnit.IsAlive()) {
        return false;
    }

    const scope = peekDamageScope();
    let origin: SlDamageOrigin = "ordinary_attack";
    let outcome: SlDefenseOutcome = "normal";
    let forced: 0 | 1 = 0;
    let serial = 0;
    let rawDamage = event.damage;
    const postDefenseDamage = event.damage;
    let note = "";

    if (scope !== undefined) {
        if (
            scope.epoch !== host.getEpoch() ||
            scope.victimEntIdx !== victimIdx ||
            scope.attackerEntIdx !== attackerIdx ||
            !verifyScopeInflictor(scope.inflictorName, inflictorIdx)
        ) {
            host.recordUnknownSource(attackerSide, victimSide, event.damage, inflictorIdx, now);
            return false;
        }
        origin = scope.origin;
        serial = scope.serial;
        rawDamage = scope.rawDamage;
        if (scope.sourceScale !== 1.0) {
            event.damage = event.damage * scope.sourceScale;
            note = "scaled";
        }
        if ((scope.damageFlags & DamageFlag.HPLOSS) !== 0) {
            return handleHpLossBypass(
                host,
                event,
                attackerSide,
                victimSide,
                origin,
                serial,
                rawDamage,
                postDefenseDamage,
                now,
            );
        }
    } else {
        // Closed lab: the ONLY valid untagged traffic is native physical attack damage with no inflictor.
        if ((inflictorIdx ?? -1) > 0 || event.damagetype_const !== DamageTypes.PHYSICAL) {
            host.recordUnknownSource(attackerSide, victimSide, event.damage, inflictorIdx, now);
            return false;
        }
        if (event.damage <= SL_COMBAT.stamina.epsilon) {
            return false;
        }
        const pending = host.consumePendingOrdinaryTrace(attackerSide, victimSide);
        if (pending !== undefined) {
            serial = pending.serial;
            outcome = pending.outcome;
            forced = pending.forced;
            rawDamage = pending.rawDamage;
        } else {
            serial = host.nextImpactSerial();
            note = "ordinary_unannotated";
        }
    }

    // Exposure only affects subsequent hits, so read the settled state before the split.
    if (host.stamina.getFighter(victimSide).state === "EXPOSED" &&
        SL_COMBAT.recovery.exposureBonusPct > 0) {
        event.damage *= SL_COMBAT.recovery.exposureDamageMultiplier;
        note = "exposure_bonus";
    }
    const filterInputDamage = math.max(0, event.damage);
    if (filterInputDamage <= SL_COMBAT.stamina.epsilon) {
        return false;
    }

    const attackerMomentumStacks = host.guard.getMomentumStacks(attackerSide, now);
    const split = host.stamina.splitDamage(victimSide, filterInputDamage, attackerMomentumStacks, now);

    const carry = host.stamina.applyHpCarry(victimSide, split.hpOwed, host.isInfiniteHp());
    // Cap the HP ledger at the real pre-hit remainder. Still let Dota deliver the lethal hit.
    const lost = carry.suppressEngineDamage ? 0 : math.min(carry.actualIntHp, victimUnit.GetHealth());

    const trace: SlLastImpactTrace = {
        serial,
        gameTime: now,
        attackerSide,
        defenderSide: victimSide,
        origin,
        outcome,
        forced,
        rawDamage,
        postDefenseDamage,
        filterInputDamage: split.rawDamage,
        staminaBlocked: split.blocked,
        staminaExtraErosion: split.extraErosion,
        staminaSpent: split.spent,
        hpOwed: split.hpOwed,
        actualHpLost: lost,
        hpCarryAfter: carry.carryAfter,
        staminaAfter: split.staminaAfter,
        barBroken: split.barBroken ? 1 : 0,
        recoveryOpened: split.recoveryOpened ? 1 : 0,
        note,
    };

    host.recordFilterTotalsAndTrace(
        victimSide,
        lost,
        split.hpOwed,
        split.blocked,
        split.extraErosion,
        trace,
    );

    if (carry.suppressEngineDamage) {
        return false;
    }
    event.damage = carry.actualIntHp;
    return true;
}
