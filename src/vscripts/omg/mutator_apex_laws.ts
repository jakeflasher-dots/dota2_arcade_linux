/** Native cast sequences, redirected excess, movement tethers and frost. */
import { UnitFlag, hasUnitFlag, uEntIdx } from "../core/unit_state_soa";
import { MUTATOR_PARAMS_GEN as P } from "../shared/client_modifier_tuning_generated";
import { createCrystalWarning } from "../shared/ground_telegraph";
import { OtCompatTag } from "../shared/omg_mutation_shared";
import { getSafeBehaviorBits } from "../shared/ability_behavior";
import { UnitEventHub } from "../units/combat_event_hub";
import * as Memory from "./mutator_damage_memory";
import { castPoint } from "./mutator_lines";
import { isReserveTarget } from "./mutator_reserve";
import * as Common from "./omg_mutator_common";
import {
    type OmgArbiterApi, type OmgDamageHookParams, type OmgMutatorHandler, type SlotDriverCtx, registerMutatorHandler,
} from "./omg_mutator_types";

const COMBO = "modifier_ot_mutator_o23_metronome";
const LINK = "modifier_ot_mutator_o26_soulbind";
const RIME = "modifier_ot_mutator_o28_rime";
const FROZEN = "modifier_ot_mutator_o28_freeze";

function validHost(unit: CDOTA_BaseNPC): boolean {
    const idx = uEntIdx(unit);
    return idx > 0 && Common.isAliveNpc(unit) && !unit.IsOutOfGame() && !unit.IsBuilding() &&
        !unit.IsInvulnerable() && !unit.IsDebuffImmune() &&
        !hasUnitFlag(idx, UnitFlag.DEFEATED | UnitFlag.BANISHED | UnitFlag.OMG_PROXY | UnitFlag.COSMETIC_PROP);
}

// M23. Only a genuine owner action can start or finish a combo. After two
// actions the bound spell fires once more from aim one toward aim two.
function clearCombo(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    ctx.i0 = 0;
    ctx.i1 = 0;
    ctx.f0 = 0;
    ctx.jobs = undefined;
    api.startThink(ctx, -1);
    api.clearMutatorBuff(ctx.owner, COMBO, ctx);
}

function resetCombo(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    ctx.i3++;
    ctx.f8 = 0;
    clearCombo(ctx, api);
}

function primeCombo(
    ctx: SlotDriverCtx, aim: Vector, target: CDOTA_BaseNPC | undefined, api: OmgArbiterApi,
): void {
    const now = api.now();
    if (ctx.i0 === 0) {
        ctx.f1 = aim.x;
        ctx.f2 = aim.y;
        ctx.f3 = aim.z;
        ctx.f0 = now + P.M23.windowSec;
        api.startThink(ctx, P.M23.windowSec);
    } else {
        ctx.f4 = aim.x;
        ctx.f5 = aim.y;
        ctx.f6 = aim.z;
        ctx.jobs = Common.isAliveNpc(target) && target.GetTeamNumber() !== ctx.owner.GetTeamNumber() ? [target] : undefined;
    }
    ctx.i0++;
    ctx.i1 = GetFrameCount();
    api.syncMutatorBuff(ctx.owner, ctx, COMBO, ctx.i0, P.M23.setupCasts, 0, ctx.f0 - now);
}

function finishCombo(ctx: SlotDriverCtx, ab: CDOTABaseAbility, api: OmgArbiterApi): void {
    const owner = ctx.owner;
    const generation = ctx.i3;
    const [ox, oy, oz] = api.clampToActiveArena(owner, ctx.f1, ctx.f2);
    const [x, y, z] = api.clampToActiveArena(owner, ctx.f4, ctx.f5);
    const remembered = ctx.jobs?.[0] as CDOTA_BaseNPC | undefined;
    clearCombo(ctx, api);
    ctx.f8 = api.now() + P.M23.cooldownSec;
    api.enqueueDeferredCast(P.M23.delaySec, () => {
        if (ctx.mod.IsNull() || ctx.i3 !== generation || !Common.isAliveNpc(owner) || ab.IsNull() ||
            !api.isInLiveOrDummyCombat(owner) || !api.canRunSyntheticCast()) return;
        const beh = getSafeBehaviorBits(ab);
        const unitCast = (beh & AbilityBehavior.UNIT_TARGET) !== 0 &&
            (beh & AbilityBehavior.POINT) === 0;
        let target: CDOTA_BaseNPC | undefined;
        if (unitCast) {
            target = Common.isAliveNpc(remembered) && !remembered.IsInvulnerable() && !remembered.IsOutOfGame() &&
                remembered.GetTeamNumber() !== owner.GetTeamNumber() ? remembered :
                api.findEnemiesInRadius(owner.GetTeamNumber(), x, y, P.M23.fallbackTargetRadius, 1, true)[0];
            if (!Common.isAliveNpc(target)) return;
        }
        const aim = target !== undefined ? target.GetAbsOrigin() : Vector(x, y, z);
        const [dx, dy] = Common.norm2D(aim.x - ox, aim.y - oy, 1, 0);
        api.spawnVisualPhantomAt(owner, ox, oy, oz, dx, dy, 0.50, ab, 1.4);
        Common.dispatchSecondaryCast(ctx, ab, api, {
            originX: ox, originY: oy, originZ: oz, target,
            cursorX: aim.x, cursorY: aim.y, cursorZ: aim.z, hasCursor: true,
            potencyPct: P.M23.damagePct, ccDurScalePct: P.M23.ccDurationPct, preserveManaAndCd: true, preserveCasterAngles: true,
        });
    });
}

const COMBO_HANDLER: OmgMutatorHandler = {
    onUnequip: resetCombo, onResetPrep: resetCombo, onQuiesce: resetCombo, onOwnerDied: resetCombo,
    onThink(ctx, now, _dt, api) {
        if (ctx.i0 > 0 && now < ctx.f0) return ctx.f0 - now;
        clearCombo(ctx, api);
        return -1;
    },
    onRealCast(ctx, ab, caster, target, api) {
        const now = api.now();
        if (now < ctx.f8 || ctx.runtimeAbility.IsNull() || ctx.runtimeAbility.GetLevel() <= 0 ||
            !api.isInLiveOrDummyCombat(ctx.owner) || !Common.isAliveNpc(caster) || ab.IsNull() ||
            ab.IsPassive() || ab.IsToggle() || ab.IsItem() || ab.GetCaster() !== caster) return;
        if (ctx.i0 > 0 && now >= ctx.f0) clearCombo(ctx, api);
        if (ctx.i0 > 0 && ctx.i1 === GetFrameCount()) return;
        if (caster !== ctx.owner) return;
        if (ctx.i0 < P.M23.setupCasts) {
            primeCombo(ctx, castPoint(caster, ab, target), target, api);
        } else if (api.doesAbilityMatchDriver(ctx, ab) && ctx.driverMode === "ACTIVE" &&
            (ctx.compatMask & (OtCompatTag.BAN_REPLAY_CLONE | OtCompatTag.MOBILITY_DASH |
                OtCompatTag.SUMMON_UNIT | OtCompatTag.CHANNELLED | OtCompatTag.ACT_VECTOR)) === 0) {
            finishCombo(ctx, ab, api);
        }
    },
    onPartner(ctx, source, api, target) {
        if (source !== 7 || ctx.i0 !== P.M23.setupCasts - 1 || ctx.f0 <= api.now() || ctx.i1 === GetFrameCount()) return false;
        const pos = Common.isAliveNpc(target) ? target.GetAbsOrigin() : ctx.owner.GetAbsOrigin();
        primeCombo(ctx, pos, target, api);
        return true;
    },
};

// M24. A stored amount can be spent exactly once. Deposits from a packet
// that used the bank are forbidden, including a lethal hit with excess.
function resetReserve(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    ctx.i0++;
    ctx.i1 = 0;
    ctx.f0 = 0;
    ctx.jobs = undefined;
    Memory.syncReserve(ctx, api);
}

function releaseReserve(ctx: SlotDriverCtx, p: OmgDamageHookParams, api: OmgArbiterApi): boolean {
    if (ctx.i1 <= 0 || p.damage <= 0 || api.now() < ctx.f0 || !Common.isAliveNpc(p.victim) ||
        !isReserveTarget(p.victim, p.victimEntIdx, p.isBossOrHero, ctx.owner)) return false;
    const preferred = ctx.jobs?.[0] as CDOTA_BaseNPC | undefined;
    if (Common.isAliveNpc(preferred)) {
        const mark = preferred.FindModifierByName("modifier_ot_mutator_o30_guillotine");
        if (mark !== undefined && !mark.IsNull() && mark.GetCaster() === ctx.owner && preferred !== p.victim) return false;
    }
    const amount = ctx.i1;
    ctx.i1 = 0;
    ctx.jobs = undefined;
    Memory.syncReserve(ctx, api);
    p.damage += amount;
    return true;
}

const RESERVE_HANDLER: OmgMutatorHandler = {
    onUnequip: resetReserve, onResetPrep: resetReserve, onQuiesce: resetReserve, onOwnerDied: resetReserve,
    onMutatedDamageDealt(ctx, p, api) {
        if (!releaseReserve(ctx, p, api)) Memory.watchHit(ctx, p, api);
    },
    onOtherSpellDamage(ctx, p, api) { releaseReserve(ctx, p, api); },
    onEnemyKilled(ctx, victim, inflictor, _api, killer) { Memory.confirmDeath(ctx, victim, killer, inflictor); },
    onPartner(ctx, source, _api, target) {
        if (source !== 30 || !Common.isAliveNpc(target)) return false;
        ctx.jobs = [target];
        return true;
    },
};

// M26. The tether is local to one impact. Escaping the telegraph trips a
// root, staying inside it or dispelling the marker disarms it.
interface Tether {
    host: CDOTA_BaseNPC;
    mark: CDOTA_Buff;
    at: Vector;
    ring?: ParticleID;
}

function endTether(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    const job = ctx.jobs?.[0] as Tether | undefined;
    ctx.jobs = undefined;
    api.startThink(ctx, -1);
    if (!job) return;
    if (!job.mark.IsNull()) job.mark.Destroy();
    UnitEventHub.releaseTransientFX(job.ring, true);
}

function resetTether(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    endTether(ctx, api);
    ctx.f0 = 0;
}

function latch(ctx: SlotDriverCtx, foe: CDOTA_BaseNPC, api: OmgArbiterApi): void {
    if (ctx.jobs !== undefined || api.now() < ctx.f0 || !validHost(foe) || foe.HasModifier(LINK)) return;
    const origin = foe.GetAbsOrigin();
    api.applyMutatorDebuff(ctx.owner, ctx.runtimeAbility, foe, LINK, 1, P.M26.radius, 0, P.M26.durationSec);
    const mark = foe.FindModifierByName(LINK);
    if (!mark || mark.IsNull() || mark.GetCaster() !== ctx.owner) return;
    const duration = Math.max(0.05, mark.GetRemainingTime());
    const job: Tether = { host: foe, mark, at: origin };
    if (UnitEventHub.canSpawnFX()) {
        job.ring = createCrystalWarning(origin, P.M26.radius, duration, Vector(233, 89, 190));
        UnitEventHub.scheduleTransientFXDestroy(job.ring, duration + 0.25);
    }
    ctx.jobs = [job];
    ctx.f0 = api.now() + P.M26.cooldownSec;
    api.startThink(ctx, 0.10);
}

const TETHER_HANDLER: OmgMutatorHandler = {
    onUnequip: resetTether, onResetPrep: resetTether, onQuiesce: resetTether, onOwnerDied: resetTether,
    onMutatedDamageDealt(ctx, p, api) { if (p.damage > 0) latch(ctx, p.victim, api); },
    onModifierGained(ctx, victim, name, duration, api) {
        if (duration > 0 && !Common.isSkipDurExtendMod(name)) latch(ctx, victim, api);
    },
    onThink(ctx, _now, _dt, api) {
        const job = ctx.jobs?.[0] as Tether | undefined;
        if (!job || job.mark.IsNull() || !validHost(job.host) || !api.isInLiveOrDummyCombat(ctx.owner)) {
            endTether(ctx, api);
            return -1;
        }
        const pos = job.host.GetAbsOrigin();
        if (Common.dist2D(pos.x - job.at.x, pos.y - job.at.y) <= P.M26.radius) return 0.10;
        endTether(ctx, api);
        job.host.AddNewModifier(ctx.owner, ctx.runtimeAbility, "modifier_rooted", { duration: P.M26.rootDurationSec });
        api.playThrottledVfx("particles/items3_fx/gleipnir_root.vpcf", job.host, pos.x, pos.y, pos.z,
            "Hero_Grimstroke.SoulChain.Cast", 0.20);
        return -1;
    },
};

// M28. Native hits build frost. Breaking an existing freeze releases one
// stack to each nearby enemy. Propagated frost cannot itself freeze or shatter.
function applyRime(ctx: SlotDriverCtx, target: CDOTA_BaseNPC, api: OmgArbiterApi, direct: boolean): void {
    if (!validHost(target)) return;
    const idx = uEntIdx(target);
    const frozen = target.FindModifierByName(FROZEN);
    if (frozen && !frozen.IsNull()) {
        if (!direct || frozen.GetElapsedTime() < P.M28.shatterGraceSec || frozen.GetCaster() !== ctx.owner) return;
        frozen.Destroy();
        const pos = target.GetAbsOrigin();
        api.playThrottledVfx("particles/units/heroes/hero_tusk/tusk_ice_shards.vpcf", target,
            pos.x, pos.y, pos.z, "Hero_Tusk.IceShards", 0.15);
        const others = api.findEnemiesInRadius(ctx.owner.GetTeamNumber(), pos.x, pos.y, P.M28.shatterRadius, P.M28.shatterMaxTargets, true,
            foe => foe !== target && validHost(foe));
        for (const foe of others) applyRime(ctx, foe, api, false);
        return;
    }
    const rime = target.FindModifierByName(RIME);
    const prev = rime && !rime.IsNull() ? rime.GetStackCount() : 0;
    if (rime && !rime.IsNull() && rime.GetDuration() - rime.GetRemainingTime() < P.M28.stackIcdSec) return;
    Memory.track(idx);
    if (prev >= P.M28.stacksToFreeze - 1 && direct) {
        if (rime && !rime.IsNull()) rime.Destroy();
        api.applyMutatorDebuff(ctx.owner, ctx.runtimeAbility, target, FROZEN, 1, 0, 0,
            Common.isTrueBossOrCommander(target, idx) ? P.M28.bossFreezeDurationSec : P.M28.freezeDurationSec);
    } else {
        const stacks = Math.min(P.M28.stacksToFreeze - 1, prev + 1);
        api.applyMutatorDebuff(ctx.owner, ctx.runtimeAbility, target, RIME, stacks, P.M28.slowPctPerStack * stacks, P.M28.stacksToFreeze, P.M28.rimeDurationSec);
    }
}

registerMutatorHandler(23, COMBO_HANDLER);
registerMutatorHandler(24, RESERVE_HANDLER);
registerMutatorHandler(26, TETHER_HANDLER);
registerMutatorHandler(28, {
    onMutatedDamageDealt(ctx, p, api) { if (p.damage > 0) applyRime(ctx, p.victim, api, true); },
});
