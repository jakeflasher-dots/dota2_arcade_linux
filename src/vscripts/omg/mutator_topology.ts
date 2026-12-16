/** Native cast timing, returning projectiles and anchored channels. */
import { getRuntimeHost } from "../core/combat_runtime_host";
import { uEntIdx } from "../core/unit_state_soa";
import { MUTATOR_PARAMS_GEN as P } from "../shared/client_modifier_tuning_generated";
import { createCrystalWarning } from "../shared/ground_telegraph";
import { UnitEventHub } from "../units/combat_event_hub";
import { LINK_HANDLER, returnContacts } from "./mutator_lines";
import * as Common from "./omg_mutator_common";
import {
    registerMutatorHandler,
    type OmgArbiterApi,
    type OmgDamageHookParams,
    type SlotDriverCtx,
} from "./omg_mutator_types";

function bound(ctx: SlotDriverCtx, ab: CDOTABaseAbility, api: OmgArbiterApi): boolean {
    return !ctx.mod.IsNull() && ctx.driverMode === "ACTIVE" && Common.isAliveNpc(ctx.owner) &&
        !ctx.runtimeAbility.IsNull() && !ab.IsNull() && ab.GetCaster() === ctx.owner && ab.GetLevel() > 0 &&
        api.doesAbilityMatchDriver(ctx, ab) && api.isInLiveOrDummyCombat(ctx.owner);
}

// 02. The extra use belongs to this binding, never to the engine's maximum
// charge count. Swapping the spell, resetting practice or deploying clears it.
const BANK = "modifier_ot_mutator_o02_savant";

function emptyBank(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    ctx.i0++;
    ctx.f0 = 0;
    ctx.b0 = false;
    api.clearMutatorBuff(ctx.owner, BANK, ctx);
    api.startThink(ctx, -1);
}

function nextBankDelay(ctx: SlotDriverCtx, now: number, api: OmgArbiterApi): number {
    const ab = ctx.runtimeAbility;
    if (!bound(ctx, ab, api)) {
        if (ctx.b0) api.clearMutatorBuff(ctx.owner, BANK, ctx);
        ctx.f0 = 0;
        ctx.b0 = false;
        return -1;
    }
    if (ab.IsHidden() || !ab.IsActivated()) {
        if (ctx.b0) api.clearMutatorBuff(ctx.owner, BANK, ctx);
        ctx.f0 = 0;
        ctx.b0 = false;
        return 0.25;
    }
    if (ctx.b0) return -1;
    const level = Math.max(0, ab.GetLevel() - 1);
    const charges = ab.GetMaxAbilityCharges(level);
    if (charges > 0) {
        if (ab.GetCurrentAbilityCharges() < charges) {
            ctx.f0 = 0;
            const rem = ab.GetCooldownTimeRemaining();
            const restore = ab.GetAbilityChargeRestoreTime(level);
            const wait = rem > 0 ? rem : restore > 0 ? Math.min(0.5, restore) : 0.25;
            return Math.min(1.0, Math.max(0.05, wait + 0.02));
        }
    } else {
        const remCd = ab.GetCooldownTimeRemaining();
        if (!ab.IsCooldownReady() || remCd > 0) {
            ctx.f0 = 0;
            return Math.min(1.0, Math.max(0.05, remCd > 0 ? remCd + 0.02 : 0.25));
        }
    }
    if (ctx.f0 <= 0) {
        const recovery = charges > 0 ? ab.GetAbilityChargeRestoreTime(level) : ab.GetEffectiveCooldown(level);
        if (recovery <= 0) return -1;
        ctx.f0 = now + recovery * P.M02.cooldownCycles;
    }
    if (now >= ctx.f0 - 0.015) {
        ctx.b0 = true;
        api.syncMutatorBuff(ctx.owner, ctx, BANK, P.M02.bankCharges, P.M02.bankCharges, 0, -1);
        return -1;
    }
    return Math.max(0.03, ctx.f0 - now);
}

function wakeBank(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    if (ctx.b0 || ctx.mod.IsNull()) return;
    // Defer 0.05s so deployment cooldown reset / respawn state settles before scheduling one-shot delay.
    api.startThink(ctx, 0.05);
}

function resetBank(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    emptyBank(ctx, api);
    // Stay asleep (-1) in Sanctuary Prep so idle time never polls or banks a cast.
    if (bound(ctx, ctx.runtimeAbility, api)) wakeBank(ctx, api);
}

function restoreUse(ab: CDOTABaseAbility): boolean {
    const level = Math.max(0, ab.GetLevel() - 1);
    const cap = ab.GetMaxAbilityCharges(level);
    if (cap > 0) {
        const current = ab.GetCurrentAbilityCharges();
        if (current >= cap) return false;
        ab.SetCurrentAbilityCharges(Math.min(cap, current + P.M02.bankCharges));
        return true;
    }
    if (ab.GetCooldownTimeRemaining() <= 0) return false;
    ab.EndCooldown();
    return true;
}

registerMutatorHandler(2, {
    onEquip: resetBank,
    onResetPrep: resetBank,
    onQuiesce: emptyBank,
    onOwnerDied: emptyBank,
    onUnequip: emptyBank,
    onCombatWake: wakeBank,
    onThink(ctx, now, _dt, api) {
        return nextBankDelay(ctx, now, api);
    },
    onRealCast(ctx, ab, caster, _target, api) {
        if (caster !== ctx.owner || !bound(ctx, ab, api)) return;
        const ready = ctx.b0 || (ctx.f0 > 0 && api.now() >= ctx.f0);
        const generation = ++ctx.i0;
        ctx.f0 = 0;
        ctx.b0 = false;
        if (ready) {
            api.clearMutatorBuff(ctx.owner, BANK, ctx);
            if (!restoreUse(ab)) {
                // A few native abilities spend the charge just after FULLY_CAST.
                api.enqueueDeferredCast(0.03, () => {
                    if (generation === ctx.i0 && bound(ctx, ab, api)) {
                        restoreUse(ab);
                        wakeBank(ctx, api);
                    }
                });
                return;
            }
        }
        wakeBank(ctx, api);
    },
});

// 03. The real projectile's post-mitigation damage event supplies the point of
// impact and amount; deliver return damage as PURE so armor/MR apply once.
interface ReturnShot {
    ability: CDOTABaseAbility;
    target?: CDOTA_BaseNPC;
    pendingFrame?: number;
    deadline: number;
    origin?: Vector;
    at: number;
    damage: number;
    remaining: number;
    seen: Record<number, boolean | undefined>;
    hits: number;
    fx?: ParticleID;
}

function stopShot(shot: ReturnShot): void {
    UnitEventHub.destroyFX(shot.fx, true);
    shot.fx = undefined;
}

function clearReturns(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    const shots = ctx.jobs as ReturnShot[] | undefined;
    if (shots !== undefined) for (const shot of shots) stopShot(shot);
    ctx.jobs = undefined;
    api.startThink(ctx, -1);
}

function addShot(ctx: SlotDriverCtx, ab: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined,
    confirmed: boolean, api: OmgArbiterApi): ReturnShot | undefined {
    const shots = (ctx.jobs ??= []) as ReturnShot[];
    if (shots.length >= P.M03.maxConcurrentShots) return undefined;
    const shot: ReturnShot = {
        ability: ab, target, pendingFrame: confirmed ? undefined : GetFrameCount(), deadline: api.now() + (confirmed ? P.M03.armWindowSec : 0.08),
        at: 0, damage: 0, remaining: P.M03.maxRange, seen: {}, hits: 0,
    };
    shots.push(shot);
    if (shots.length === 1) api.startThink(ctx, 0.05);
    return shot;
}

function rememberImpact(ctx: SlotDriverCtx, p: OmgDamageHookParams, api: OmgArbiterApi): void {
    const ab = p.inflictor;
    if (p.damage <= 0 || ab === undefined || !bound(ctx, ab, api) || !Common.isAliveNpc(p.victim) ||
        p.victim.GetTeamNumber() === ctx.owner.GetTeamNumber()) return;
    const now = api.now();
    const shots = ctx.jobs as ReturnShot[] | undefined;
    let pending: ReturnShot | undefined;
    let active: ReturnShot | undefined;
    if (shots !== undefined) {
        for (const shot of shots) {
            if (shot.ability !== ab || now >= shot.deadline) continue;
            if (shot.origin !== undefined) active = shot;
            else if (shot.target === p.victim) {
                pending = shot;
                break;
            } else if (pending === undefined) pending = shot;
        }
    }
    // Splash can report a secondary victim before the targeted unit. Keep
    // the whole outward impact under the same cast, regardless of report order.
    if (active && (!pending || (now < active.at && pending.target !== p.victim))) {
        active.seen[p.victimEntIdx] = true;
        return;
    }
    // A point-blank impact can precede FULLY_CAST in the same frame. It must
    // still receive a genuine cast confirmation before it can move or hit.
    if (pending === undefined) pending = addShot(ctx, ab, p.victim, false, api);
    if (pending === undefined) return;
    pending.origin = p.victim.GetAbsOrigin();
    pending.seen[p.victimEntIdx] = true;
    pending.damage = p.damage * P.M03.damagePct / 100;
    pending.at = now + P.M03.returnDelaySec;
    if (pending.pendingFrame === undefined) pending.deadline = now + P.M03.maxFlightSec;
}

function advanceShot(ctx: SlotDriverCtx, shot: ReturnShot, now: number, dt: number, api: OmgArbiterApi): boolean {
    if (now >= shot.deadline || shot.ability.IsNull()) return false;
    const from = shot.origin;
    if (shot.pendingFrame !== undefined || from === undefined || now < shot.at) return true;
    const caster = ctx.owner.GetAbsOrigin();
    const dx = caster.x - from.x;
    const dy = caster.y - from.y;
    const distance = Common.dist2D(dx, dy);
    if (distance < 1) return false;
    const step = Math.min(distance, shot.remaining, P.M03.speed * dt);
    const to = Vector(from.x + dx * step / distance, from.y + dy * step / distance,
        from.z + (caster.z - from.z) * step / distance);
    if (shot.fx === undefined && UnitEventHub.canSpawnFX()) {
        shot.fx = ParticleManager.CreateParticle(
            "particles/units/heroes/hero_puck/puck_illusory_orb.vpcf", ParticleAttachment.WORLDORIGIN, undefined,
        );
    }
    if (shot.fx !== undefined) ParticleManager.SetParticleControl(shot.fx, 0, Vector(to.x, to.y, to.z + 88));
    shot.origin = to;
    shot.remaining -= step;
    const foes = returnContacts(ctx, from, to, shot.seen, api);
    for (const foe of foes) {
        if (!Common.isAliveNpc(foe)) continue;
        const idx = uEntIdx(foe);
        if (idx <= 0 || shot.seen[idx]) continue;
        shot.seen[idx] = true;
        shot.hits++;
        // p.damage was recorded post-mitigation in DamageFilter; deliver as PURE like M20 so armor/MR never double-mitigate.
        api.applyBypassSpellDamage(ctx.owner, foe, shot.ability, shot.damage, DamageTypes.PURE);
        if (shot.hits >= P.M03.maxTargets || ctx.jobs === undefined || !Common.isAliveNpc(ctx.owner)) return false;
    }
    return step < distance && shot.remaining > 0;
}

registerMutatorHandler(3, {
    onResetPrep: clearReturns,
    onQuiesce: clearReturns,
    onOwnerDied: clearReturns,
    onUnequip: clearReturns,
    onRealCast(ctx, ab, caster, target, api) {
        if (caster !== ctx.owner || !bound(ctx, ab, api)) return;
        const now = api.now();
        const shots = ctx.jobs as ReturnShot[] | undefined;
        if (shots !== undefined) {
            for (const shot of shots) {
                if (shot.ability === ab && shot.pendingFrame === GetFrameCount()) {
                    shot.pendingFrame = undefined;
                    shot.deadline = now + P.M03.maxFlightSec;
                    return;
                }
            }
        }
        const primary = Common.isAliveNpc(target) && target.GetTeamNumber() !== caster.GetTeamNumber() ? target : undefined;
        addShot(ctx, ab, primary, true, api);
    },
    onMutatedDamageDealt: rememberImpact,
    onThink(ctx, now, dt, api) {
        const shots = ctx.jobs as ReturnShot[] | undefined;
        if (shots === undefined || !bound(ctx, ctx.runtimeAbility, api)) {
            clearReturns(ctx, api);
            return -1;
        }
        for (let i = shots.length - 1; i >= 0; i--) {
            const shot = shots[i];
            if (advanceShot(ctx, shot, now, dt, api)) continue;
            if (ctx.jobs !== shots) return -1;
            stopShot(shot);
            shots.splice(i, 1);
        }
        if (shots.length > 0) return 0.05;
        ctx.jobs = undefined;
        return -1;
    },
});

// 04. Keep the engine's point or target channel intact. A move order steers
// the caster inside the anchor instead of canceling and starting a second spell.
interface Anchor {
    ability: CDOTABaseAbility;
    origin?: Vector;
    goal?: Vector;
    ring?: ParticleID;
    startBy: number;
    nextDodge: number;
}

function anchorOf(ctx: SlotDriverCtx): Anchor | undefined {
    return ctx.jobs?.[0] as Anchor | undefined;
}

function dropAnchor(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    UnitEventHub.releaseTransientFX(anchorOf(ctx)?.ring, true);
    ctx.jobs = undefined;
    api.startThink(ctx, -1);
}

function watchChannel(ctx: SlotDriverCtx, ab: CDOTABaseAbility, api: OmgArbiterApi): void {
    if (!bound(ctx, ab, api) || ab.GetChannelTime() <= 0 || anchorOf(ctx)?.ability === ab) return;
    dropAnchor(ctx, api);
    const anchor: Anchor = {
        ability: ab, startBy: api.now() + Math.max(0, ab.GetCastPoint()) + 0.5, nextDodge: 0,
    };
    ctx.jobs = [anchor];
    api.startThink(ctx, 0.05);
}

function holding(ctx: SlotDriverCtx, a: Anchor): boolean {
    return ctx.owner.IsChanneling() && ctx.owner.GetCurrentActiveAbility() === a.ability;
}

function moveWithinAnchor(ctx: SlotDriverCtx, a: Anchor, origin: Vector, now: number, dt: number,
    api: OmgArbiterApi): void {
    const owner = ctx.owner;
    if (owner.IsRooted() || owner.IsStunned() || owner.IsHexed() || owner.IsOutOfGame() ||
        owner.IsCurrentlyHorizontalMotionControlled() || owner.IsCurrentlyVerticalMotionControlled()) return;
    const pos = owner.GetAbsOrigin();
    const host = getRuntimeHost();
    const manual = api.isPrepDummyPractice(owner) || (host?.getCommander() === owner && host.isManualControl());
    if (!manual && now >= a.nextDodge) {
        a.nextDodge = now + 0.25;
        const threat = api.findEnemiesInRadius(owner.GetTeamNumber(), pos.x, pos.y, P.M04.aiDodgeRadius, 1, false)[0];
        if (Common.isAliveNpc(threat)) {
            const enemy = threat.GetAbsOrigin();
            const [dx, dy] = Common.norm2D(pos.x - enemy.x, pos.y - enemy.y, 1, 0);
            a.goal = Vector(pos.x + dx * P.M04.aiDodgeStep, pos.y + dy * P.M04.aiDodgeStep, pos.z);
        } else {
            a.goal = undefined;
        }
    }
    if (a.goal === undefined) return;
    const gx = a.goal.x - origin.x;
    const gy = a.goal.y - origin.y;
    const leashScale = Math.min(1, P.M04.leashRadius / Math.max(1, Common.dist2D(gx, gy)));
    const dx = origin.x + gx * leashScale - pos.x;
    const dy = origin.y + gy * leashScale - pos.y;
    const dist = Common.dist2D(dx, dy);
    if (dist < 8) {
        a.goal = undefined;
        return;
    }
    const step = Math.min(1, Math.max(0, owner.GetIdealSpeed()) * Math.min(dt, 0.1) / dist);
    const to = Vector(pos.x + dx * step, pos.y + dy * step, pos.z);
    if (GridNav.IsTraversable(to) && !GridNav.IsBlocked(to)) {
        UnitEventHub.displaceUnitAirSafe(owner, to, pos);
    }
}

registerMutatorHandler(4, {
    onResetPrep: dropAnchor,
    onQuiesce: dropAnchor,
    onOwnerDied: dropAnchor,
    onUnequip: dropAnchor,
    onAbilityPhaseStart: watchChannel,
    onRealCast(ctx, ab, caster, _target, api) {
        if (caster === ctx.owner && ctx.owner.IsChanneling()) watchChannel(ctx, ab, api);
    },
    onPreOrder(ctx, order, target, x, y, z, _ab, api) {
        if (order !== UnitOrder.MOVE_TO_POSITION && order !== UnitOrder.MOVE_TO_TARGET) return;
        const a = anchorOf(ctx);
        if (a === undefined || !bound(ctx, a.ability, api) || !holding(ctx, a)) return;
        a.goal = order === UnitOrder.MOVE_TO_TARGET && Common.isAliveNpc(target)
            ? target.GetAbsOrigin() : Vector(x, y, z);
        return false;
    },
    onThink(ctx, now, dt, api) {
        const a = anchorOf(ctx);
        if (a !== undefined && bound(ctx, a.ability, api)) {
            if (holding(ctx, a)) {
                if (a.origin === undefined) {
                    a.origin = ctx.owner.GetAbsOrigin();
                    if (UnitEventHub.canSpawnFX()) {
                        const duration = Math.max(0.1, a.ability.GetChannelTime());
                        a.ring = createCrystalWarning(a.origin, P.M04.leashRadius, duration, Vector(80, 212, 255));
                        UnitEventHub.scheduleTransientFXDestroy(a.ring, duration + 0.2);
                    }
                }
                // Steering stops at the rim. A forced displacement beyond the
                // anchor breaks the native channel instead of snapping back.
                const pos = ctx.owner.GetAbsOrigin();
                if (Common.dist2D(pos.x - a.origin.x, pos.y - a.origin.y) > P.M04.leashRadius + 1) {
                    ctx.owner.InterruptChannel();
                    dropAnchor(ctx, api);
                    return -1;
                }
                moveWithinAnchor(ctx, a, a.origin, now, dt, api);
                return 0.05;
            }
            if (a.origin === undefined && now < a.startBy) return 0.05;
        }
        dropAnchor(ctx, api);
        return -1;
    },
});

registerMutatorHandler(7, LINK_HANDLER);
