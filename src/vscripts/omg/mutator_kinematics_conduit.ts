/** Attack and response spells issue real orders. Only the spell-to-attack effect uses PerformAttack. */
import { UnitStateSoA } from "../core/unit_state_soa";
import { getSafeBehaviorBits } from "../shared/ability_behavior";
import { MUTATOR_PARAMS_GEN as P } from "../shared/client_modifier_tuning_generated";
import { UnitEventHub } from "../units/combat_event_hub";
import * as Common from "./omg_mutator_common";
import {
    registerMutatorHandler,
    type OmgArbiterApi,
    type SlotDriverCtx,
} from "./omg_mutator_types";

function clearPending(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    ctx.i0++;
    ctx.f0 = 0;
    ctx.f1 = -1;
    ctx.jobs = undefined;
    api.startThink(ctx, -1);
}

function available(ctx: SlotDriverCtx, target: CDOTA_BaseNPC, api: OmgArbiterApi): boolean {
    const owner = ctx.owner;
    return !ctx.mod.IsNull() && Common.isAliveNpc(owner) && !owner.IsOutOfGame() &&
        !ctx.runtimeAbility.IsNull() && ctx.runtimeAbility.GetCaster() === owner &&
        ctx.runtimeAbility.GetLevel() > 0 && ctx.driverMode === "ACTIVE" &&
        Common.isAliveNpc(target) && !target.IsOutOfGame() && !target.IsInvulnerable() &&
        target.GetTeamNumber() !== owner.GetTeamNumber() &&
        api.isInLiveOrDummyCombat(owner) && api.isInLiveOrDummyCombat(target);
}

// Check range before issuing the order. A reaction must never turn into a chase
// or interrupt another spell that has already started winding up.
function responseOrder(ctx: SlotDriverCtx, target: CDOTA_BaseNPC, api: OmgArbiterApi): UnitOrder | undefined {
    if (!available(ctx, target, api)) return undefined;
    const owner = ctx.owner;
    const ab = ctx.runtimeAbility;
    if (owner.IsChanneling() || owner.IsStunned() || owner.IsHexed() || owner.IsCommandRestricted() ||
        owner.IsSilenced() || owner.IsTaunted() || ab.IsHidden() || !ab.IsActivated() ||
        !ab.IsFullyCastable() || !ab.IsOwnersManaEnough() || !owner.CanEntityBeSeenByMyTeam(target)) return undefined;
    const ai = UnitEventHub.getIausCore();
    if (ai === undefined || ai.isUnitInCastPhase(owner, ctx.ownerEntIdx, api.now())) return undefined;
    const behavior = getSafeBehaviorBits(ab);
    const pos = owner.GetAbsOrigin();
    const dest = target.GetAbsOrigin();
    const distance = Common.dist2D(dest.x - pos.x, dest.y - pos.y);
    const reach = ab.GetEffectiveCastRange(pos, target);
    if ((behavior & AbilityBehavior.UNIT_TARGET) !== 0 && !target.IsUnselectable()) {
        const team = ab.GetAbilityTargetTeam();
        const kind = ab.GetAbilityTargetType();
        if ((reach <= 0 || distance <= reach + owner.GetHullRadius() + target.GetHullRadius()) &&
            (team === UnitTargetTeam.NONE || team === UnitTargetTeam.CUSTOM || kind === UnitTargetType.NONE ||
            UnitFilter(target, team, kind, ab.GetAbilityTargetFlags(), owner.GetTeamNumber()) === UnitFilterResult.SUCCESS)) {
            return UnitOrder.CAST_TARGET;
        }
    }
    if ((behavior & AbilityBehavior.POINT) !== 0 && (reach <= 0 || distance <= reach)) {
        return UnitOrder.CAST_POSITION;
    }
    return undefined;
}

function respond(ctx: SlotDriverCtx, source: CDOTA_BaseNPC | undefined, icdSec: number, api: OmgArbiterApi): boolean {
    const now = api.now();
    if (now < ctx.f0 || !Common.isAliveNpc(source) || responseOrder(ctx, source, api) === undefined) return false;
    const generation = ctx.i0;
    ctx.f0 = now + icdSec;
    // Leave the originating attack / damage filter before issuing another
    // order. The engine performs its own target checks and charges the cast.
    api.enqueueDeferredCast(0.03, () => {
        if (ctx.i0 !== generation) return;
        const order = responseOrder(ctx, source, api);
        if (order === undefined) return;
        const owner = ctx.owner;
        const ab = ctx.runtimeAbility;
        const ai = UnitEventHub.getIausCore();
        if (ai === undefined) return;
        if (api.isPrepDummyPractice(owner)) {
            // Server AI orders are blocked in the sanctuary. Use the same
            // player-owned spell order as the commander's practice controls.
            if (order === UnitOrder.CAST_TARGET) owner.CastAbilityOnTarget(source, ab, owner.GetPlayerOwnerID());
            else owner.CastAbilityOnPosition(source.GetAbsOrigin(), ab, owner.GetPlayerOwnerID());
            return;
        }
        const targeted = order === UnitOrder.CAST_TARGET;
        if (!ai.issueValidatedOrder(owner.entindex(), order, targeted ? source.entindex() : undefined,
            ab.entindex(), targeted ? undefined : source.GetAbsOrigin())) return;
        const at = api.now();
        const windup = Math.min(1.8, Math.max(0, ab.GetCastPoint()));
        UnitStateSoA.castPhaseUntil[ctx.ownerEntIdx] = at + windup + 0.08;
        ai.unitNextMoveTime[ctx.ownerEntIdx] = at + Math.max(0.22, windup + 0.12);
    });
    return true;
}

registerMutatorHandler(13, {
    onUnequip: clearPending,
    onResetPrep: clearPending,
    onQuiesce: clearPending,
    onOwnerDied: clearPending,
    onAttackLanded(ctx, target, _damage, _orb, api) {
        respond(ctx, target, P.M13.responseIcdSec, api);
    },
});

function eligibleStrike(ctx: SlotDriverCtx, target: CDOTA_BaseNPC, api: OmgArbiterApi): boolean {
    return available(ctx, target, api) && !target.IsAttackImmune() && !target.IsUnselectable() &&
        !ctx.owner.IsDisarmed() && !ctx.owner.IsStunned() && !ctx.owner.IsHexed();
}

function strike(ctx: SlotDriverCtx, target: CDOTA_BaseNPC, api: OmgArbiterApi): void {
    const generation = ctx.i0;
    ctx.i2 = GetFrameCount();
    ctx.f0 = 0;
    ctx.f1 = -1;
    ctx.jobs = undefined;
    // One proc-enabled attack. The arbiter suppresses attack-cast recursion
    // for the entire PerformAttack call, including immediate item hits.
    api.enqueueDeferredCast(0.03, () => {
        if (generation !== ctx.i0 || !eligibleStrike(ctx, target, api)) return;
        for (let i = 0; i < P.M14.attackCount; i++) {
            if (i > 0 && !eligibleStrike(ctx, target, api)) break;
            api.tryPerformBudgetedAttack(ctx.owner, target, P.M14.attackDamagePct, P.M14.trueStrike);
        }
    });
}

registerMutatorHandler(14, {
    onUnequip: clearPending,
    onResetPrep: clearPending,
    onQuiesce: clearPending,
    onOwnerDied: clearPending,
    onRealCast(ctx, ab, caster, _target, api) {
        if (caster !== ctx.owner || ctx.driverMode !== "ACTIVE" || !api.doesAbilityMatchDriver(ctx, ab)) return;
        // An older cast can still be waiting after a miss. If the new
        // instant impact already claimed an attack, do not arm it again.
        if (ctx.i2 === GetFrameCount()) return;
        const now = api.now();
        // Instant spells can run their damage filter before ABILITY_FULLY_CAST.
        const first = ctx.jobs?.[0] as CDOTA_BaseNPC | undefined;
        if (first !== undefined && ctx.f1 === now) {
            strike(ctx, first, api);
            return;
        }
        ctx.jobs = undefined;
        ctx.f1 = -1;
        ctx.f0 = now + P.M14.windowSec;
    },
    onMutatedDamageDealt(ctx, p, api) {
        if (p.damage <= 0 || ctx.i2 === GetFrameCount() || !eligibleStrike(ctx, p.victim, api)) return;
        const now = api.now();
        if (ctx.f0 > now) {
            strike(ctx, p.victim, api);
        } else if (ctx.f1 !== now || ctx.jobs === undefined) {
            ctx.f1 = now;
            ctx.jobs = [p.victim];
        }
    },
});

registerMutatorHandler(15, {
    onUnequip: clearPending,
    onResetPrep: clearPending,
    onQuiesce: clearPending,
    onOwnerDied: clearPending,
    onPartner(ctx, source, api, target) {
        if (source !== 32 || !Common.isAliveNpc(target) || !available(ctx, target, api) ||
            !ctx.runtimeAbility.IsCooldownReady()) return false;
        // The shell breaks during another spell. Keep its attacker until the
        // protected cast finishes instead of interrupting it or losing the reply.
        ctx.jobs = [target];
        ctx.f1 = api.now() + P.M15.shellHoldSec;
        api.startThink(ctx, 0.05);
        return true;
    },
    onThink(ctx, now, _dt, api) {
        const target = ctx.jobs?.[0] as CDOTA_BaseNPC | undefined;
        if (now < ctx.f1 && Common.isAliveNpc(target) && available(ctx, target, api)) {
            const ai = UnitEventHub.getIausCore();
            if (ctx.owner.IsChanneling() || (ai !== undefined &&
                ai.isUnitInCastPhase(ctx.owner, ctx.ownerEntIdx, now))) return 0.05;
            respond(ctx, target, P.M15.responseIcdSec, api);
        }
        ctx.jobs = undefined;
        return -1;
    },
    onOwnerDamagedOrEvaded(ctx, attacker, damage, evaded, api) {
        if (!ctx.jobs && (evaded || (Common.isAliveNpc(ctx.owner) && damage >= ctx.owner.GetMaxHealth() * P.M15.heavyHitMaxHpPct / 100))) {
            respond(ctx, attacker, P.M15.responseIcdSec, api);
        }
    },
    onEnemySpellCastNearby(ctx, caster, ab, distance, api) {
        if (!ctx.jobs && distance <= P.M15.enemyCastRadius && !ab.IsNull() && !ab.IsItem() && !ab.IsPassive() && !ab.IsToggle()) {
            respond(ctx, caster, P.M15.responseIcdSec, api);
        }
    },
});
