import { healFromEffect, releaseHealCredit } from "../shared/health_credit";
/** Timing, handoff, purge, cast protection and dash return. */
import { computeDampedSpellAmpMult } from "../core/attr_amp_damping_catalog";
import { getEffectiveAttrSpellAmpFrac } from "../core/temp_attr_ledger";
import { UnitFlag, UnitStateSoA as U, hasUnitFlag, uEntIdx } from "../core/unit_state_soa";
import { getAbilityCompatMask } from "../data/omg_mutation_catalog";
import { setMutatorStatusServerBridge, type modifier_ot_mutator_o32_carapace } from "../modifiers/ot_mutator_status_modifiers";
import { MUTATOR_PARAMS_GEN as P } from "../shared/client_modifier_tuning_generated";
import { advanceableDebuff, transferableCounter } from "../shared/mutator_sources";
import { OT_COMPAT_ACT_OFFENSIVE, OtCompatTag } from "../shared/omg_mutation_shared";
import { UnitEventHub } from "../units/combat_event_hub";
import * as Memory from "./mutator_damage_memory";
import { FENCE_HANDLER, castPoint } from "./mutator_lines";
import { isReserveTarget } from "./mutator_reserve";
import * as Common from "./omg_mutator_common";
import {
    type OmgArbiterApi, type OmgMutatorHandler, type SlotDriverCtx, registerMutatorHandler,
} from "./omg_mutator_types";

const CHARGE = "modifier_ot_mutator_o31_charge";
const SHELL = "modifier_ot_mutator_o32_carapace";
const MARK = "modifier_ot_mutator_o30_guillotine";
const PURGE_FX = "particles/econ/items/oracle/oracle_fortune_ti7/oracle_fortune_ti7_purge.vpcf";
const BURST_FX = "particles/units/heroes/hero_sandking/sandking_caustic_finale_explode.vpcf";

// M29. Read only the original script's live damage pool or timed tick
// parameters. Never estimate from an unrelated special, or replay a modifier
// callback. Expiring, already-cleared or unknown payloads are left alone.
interface TimedDamage {
    burnPool?: number;
    tickInt?: number;
    dps?: number;
    burnDps?: number;
    poisonDps?: number;
    flatDps?: number;
    maxHpDps?: number;
    amount?: number;
    lastTickAt?: number;
}

function advanceOne(
    ctx: SlotDriverCtx, victim: CDOTA_BaseNPC, mod: CDOTA_Buff, api: OmgArbiterApi,
): boolean {
    if (mod.IsNull() || mod.GetRemainingTime() <= 0.05 || !mod.IsDebuff()) return false;
    const spell = mod.GetAbility();
    const caster = mod.GetCaster();
    if (!spell || spell.IsNull() || !Common.isAliveNpc(caster) || caster.GetTeamNumber() !== ctx.owner.GetTeamNumber() ||
        hasUnitFlag(uEntIdx(caster), UnitFlag.OMG_PROXY) || api.doesAbilityMatchDriver(ctx, spell)) return false;
    const name = mod.GetName();
    if (advanceableDebuff(spell.GetAbilityName()) !== name) return false;
    const data = mod as unknown as TimedDamage;
    const remaining = mod.GetRemainingTime();
    const now = api.now();
    const interval = Math.max(P.M29.minTickIntervalSec, data.tickInt ?? (name === "modifier_ot_oh_ember_remnant_burn" ? 0.5 : 1));
    const elapsed = name === "modifier_ot_oh_phoenix_sunfire_burn"
        ? Math.max(0, now - mod.GetLastAppliedTime()) : Math.max(0, mod.GetElapsedTime());
    const ticks = Math.floor((remaining + elapsed % interval + 0.001) / interval);
    // Extremely long or custom payloads require their own explicit adapter.
    if (ticks > P.M29.maxTicks) return false;
    const vessel = name === "modifier_ot_tw_spirit_vessel_damage";
    let amount = 0;
    let maxHpDps = 0;
    if (name === "modifier_ot_tw_starforge_burn") {
        // Starforge also pays the elapsed fraction at natural expiry.
        amount = (data.burnDps ?? 0) * (remaining + Math.max(0, now - (data.lastTickAt ?? now)));
    } else if (vessel) {
        if (ticks < 1 || ticks > P.M29.maxVesselTicks) return false;
        amount = data.flatDps ?? 0;
        maxHpDps = data.maxHpDps ?? 0;
    } else {
        const dps =
            data.dps ??
            data.burnDps ??
            data.poisonDps ??
            (name === "modifier_ot_oh_ember_remnant_burn" ? data.amount : undefined) ??
            0;
        amount = dps * interval * ticks;
    }
    if (amount <= 0 && maxHpDps <= 0) return false;
    // Unlink first. Killing the parent below must never pay a future tick.
    mod.Destroy();
    const pos = victim.GetAbsOrigin();
    api.playThrottledVfx(BURST_FX, victim, pos.x, pos.y, pos.z, "Hero_Necrolyte.DeathPulse", 0.15);
    if (vessel) {
        // Keep the original item and packet order for barriers and hit callbacks.
        for (let i = 0; i < ticks && Common.isAliveNpc(victim) && !spell.IsNull(); i++) {
            if (amount > 0) {
                api.applyBypassSpellDamage(caster, victim, spell, amount, DamageTypes.MAGICAL);
                if (!Common.isAliveNpc(victim) || spell.IsNull()) break;
            }
            if (maxHpDps > 0) api.applyBypassSpellDamage(caster, victim, spell, maxHpDps, DamageTypes.MAGICAL);
        }
    } else {
        // Preserve the original source for attribution, including the item's
        // independent potency path. The bypass API suppresses engine amp.
        if (!spell.IsItem()) {
            amount *= computeDampedSpellAmpMult(caster, spell.GetAbilityName(), getEffectiveAttrSpellAmpFrac(caster));
        }
        api.applyBypassSpellDamage(caster, victim, spell, amount, DamageTypes.MAGICAL);
    }
    return true;
}

const ADVANCE_HANDLER: OmgMutatorHandler = {
    onMutatedDamageDealt(ctx, p, api) {
        const idx = p.victimEntIdx;
        const now = api.now();
        const foe = p.victim;
        if (idx <= 0 || p.damage <= 0 || !Common.isAliveNpc(foe) || foe.IsDebuffImmune() || foe.IsMagicImmune() ||
            foe.IsBuilding() || now < U.mutBurstReadyAt[idx]) return;
        Memory.track(idx);
        U.mutBurstReadyAt[idx] = now + P.M29.targetCooldownSec;
        if (api.signalPartner(ctx, 17, foe)) return;
        for (const effect of foe.FindAllModifiers()) {
            if (advanceOne(ctx, foe, effect, api)) return;
        }
        U.mutBurstReadyAt[idx] = 0;
    },
};

// M30. Hand off the source spell's own counter. The separate marker is
// informational and lets the owner's M24 identify the intended recipient.
function observeCounter(ctx: SlotDriverCtx, victim: CDOTA_BaseNPC, spell: CDOTABaseAbility, api: OmgArbiterApi): void {
    if (spell.IsNull()) return;
    const name = transferableCounter(spell.GetAbilityName());
    if (name && !isReserveTarget(victim, uEntIdx(victim))) Memory.observeEffect(ctx, victim, spell, name, api);
}

const HUNT_HANDLER: OmgMutatorHandler = {
    onUnequip: Memory.forgetEffects, onQuiesce: Memory.forgetEffects, onOwnerDied: Memory.forgetEffects,
    onResetPrep: Memory.forgetEffects, onThink: Memory.updateEffects,
    onModifierGained(ctx, victim, name, _duration, api, spell) {
        if (spell && !spell.IsNull() && name === transferableCounter(spell.GetAbilityName())) {
            observeCounter(ctx, victim, spell, api);
        }
    },
    onAttackLanded(ctx, victim, _damage, isOrb, api) {
        if ((ctx.driverMode === "PASSIVE" && !ctx.owner.PassivesDisabled()) || isOrb) {
            observeCounter(ctx, victim, ctx.runtimeAbility, api);
        }
    },
    onMutatedDamageDealt(ctx, p, api) {
        if (p.damage > 0) observeCounter(ctx, p.victim, Common.resolveExecAb(ctx, p.inflictor), api);
    },
    onEnemyKilled(ctx, victim, _ability, api, killer) {
        const now = api.now();
        const entry = Memory.takeEffect(ctx, victim, now);
        if (!entry || entry.stacks < 1 || now < ctx.f0 || !Common.isAliveNpc(ctx.owner) ||
            !api.isInLiveOrDummyCombat(ctx.owner) || !killer || killer.IsNull() ||
            killer !== ctx.owner) return;
        const pos = victim.GetAbsOrigin();
        const foes = api.findEnemiesInRadius(ctx.owner.GetTeamNumber(), pos.x, pos.y, P.M30.radius, P.M30.scanLimit, true,
            foe => foe !== victim && isReserveTarget(foe, uEntIdx(foe)) && !foe.IsDebuffImmune() &&
                !foe.HasModifier(entry.name) && !foe.HasModifier(MARK));
        const count = Math.min(P.M30.maxStacks, entry.stacks);
        const duration = Math.min(P.M30.maxDurationSec, entry.expires - now);
        for (const foe of foes) {
            if (!Memory.moveEffect(ctx, entry, foe, duration, count)) continue;
            api.applyMutatorDebuff(ctx.owner, entry.spell, foe, MARK, count, count, 0, duration);
            ctx.f0 = now + P.M30.cooldownSec;
            api.signalPartner(ctx, 24, foe);
            return;
        }
    },
};

// M31. The engine is authoritative about dispel eligibility. Hidden
// permanent encounter bookkeeping does not count as a charge, apart from
// the expressly dispellable Enrage preparation.
function dispelAt(foe: CDOTA_BaseNPC): boolean {
    if (!Common.isAliveNpc(foe) || foe.IsDebuffImmune() || foe.IsOutOfGame() || foe.IsBuilding()) return false;
    const candidates: CDOTA_Buff[] = [];
    for (const mod of foe.FindAllModifiers()) {
        if (mod.IsNull() || mod.IsDebuff()) continue;
        const name = mod.GetName();
        if (name === "modifier_ot_enrage_purge_canary") {
            candidates.push(mod);
            continue;
        }
        if (mod.GetRemainingTime() <= 0.05 || mod.GetDuration() <= 0 || name.startsWith("modifier_ot_mutator_") ||
            name.startsWith("modifier_ot_omg_")) continue;
        const visible = mod as CDOTA_Buff & { IsHidden?: () => boolean; IsPurgable?: () => boolean };
        if (typeof visible.IsHidden === "function" && visible.IsHidden()) continue;
        if (typeof visible.IsPurgable === "function" && !visible.IsPurgable()) continue;
        candidates.push(mod);
    }
    if (candidates.length === 0) return false;
    foe.Purge(true, false, false, false, false);
    for (const mod of candidates) if (mod.IsNull()) return true;
    return false;
}

function clearCharge(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    ctx.f0 = 0;
    ctx.f1 = 0;
    api.startThink(ctx, -1);
    api.clearMutatorBuff(ctx.owner, CHARGE, ctx);
}

function resetCharge(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    clearCharge(ctx, api);
    U.mutPurgeReadyAt[ctx.ownerEntIdx] = 0;
}

function claimCharge(ctx: SlotDriverCtx, api: OmgArbiterApi): boolean {
    if (ctx.f0 <= api.now() || ctx.f1 === GetFrameCount() || !ctx.slotStatus || ctx.slotStatus.IsNull()) return false;
    clearCharge(ctx, api);
    return true;
}

const DISPEL_HANDLER: OmgMutatorHandler = {
    onUnequip: clearCharge, onResetPrep: resetCharge, onQuiesce: resetCharge, onOwnerDied: clearCharge,
    onThink(ctx, now, _dt, api) {
        if (now < ctx.f0) return ctx.f0 - now;
        clearCharge(ctx, api);
        return -1;
    },
    onPartner(ctx, source, api) { return source === 17 && claimCharge(ctx, api); },
    onRealCast(ctx, ab, caster, target, api) {
        if (caster !== ctx.owner || !Common.isAliveNpc(caster) || !api.isInLiveOrDummyCombat(caster)) return;
        const friendly = Common.isAliveNpc(target) && target.GetTeamNumber() === caster.GetTeamNumber();
        const mask = getAbilityCompatMask(ab.GetAbilityName());
        const support = friendly || ((mask & (OtCompatTag.ACT_NOTGT_BUFF | OtCompatTag.HAS_HEAL_SHIELD)) !== 0 &&
            (mask & OT_COMPAT_ACT_OFFENSIVE) === 0);
        if (support && claimCharge(ctx, api)) {
            const recipient = friendly && target !== undefined ? target : caster;
            if (Common.isAliveNpc(recipient)) {
                recipient.Purge(false, true, false, false, false);
                const to = recipient.GetAbsOrigin();
                api.playThrottledVfx(PURGE_FX, recipient, to.x, to.y, to.z, "Hero_Oracle.FortunesEnd.Target", 0.12);
            }
        }
        const now = api.now();
        if (!api.doesAbilityMatchDriver(ctx, ab) || now < U.mutPurgeReadyAt[ctx.ownerEntIdx] || ctx.f0 > now) return;
        U.mutPurgeReadyAt[ctx.ownerEntIdx] = now + P.M31.cooldownSec;
        const aim = castPoint(caster, ab, target);
        const foes = api.findEnemiesInRadius(caster.GetTeamNumber(), aim.x, aim.y, P.M31.radius, P.M31.scanLimit, true);
        for (const foe of foes) {
            if (!dispelAt(foe)) continue;
            ctx.f0 = now + P.M31.chargeDurationSec;
            ctx.f1 = GetFrameCount();
            api.startThink(ctx, P.M31.chargeDurationSec);
            api.syncMutatorBuff(caster, ctx, CHARGE, P.M31.charges, P.M31.charges, 0, P.M31.chargeDurationSec);
            const pos = foe.GetAbsOrigin();
            api.playThrottledVfx(PURGE_FX, foe, pos.x, pos.y, pos.z, "Hero_Oracle.FortunesEnd.Target", 0.15);
            return;
        }
    },
};

// M32. The charge exists only while winding up or channeling. The damage
// callback consumes it before notifying the counterspell slot.
let shellApi: OmgArbiterApi | undefined;

function endCastGuard(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    ctx.jobs = undefined;
    api.startThink(ctx, -1);
    const mod = ctx.owner.FindModifierByName(SHELL) as modifier_ot_mutator_o32_carapace | undefined;
    if (mod && !mod.IsNull() && mod.o32DriverCtx === ctx && mod.GetStackCount() > 0) mod.Destroy();
}

function resetCastGuard(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    ctx.i0++;
    ctx.f0 = 0;
    endCastGuard(ctx, api);
}

function armGuard(ctx: SlotDriverCtx, spell: CDOTABaseAbility, api: OmgArbiterApi): void {
    const owner = ctx.owner;
    if (api.now() < ctx.f0 || !Common.isAliveNpc(owner) || owner.HasModifier(SHELL) ||
        !api.isInLiveOrDummyCombat(owner) || spell.IsNull()) return;
    if (!spell.IsInAbilityPhase() && !(owner.IsChanneling() && owner.GetCurrentActiveAbility() === spell)) return;
    const duration = Math.min(P.M32.maxDurationSec, Math.max(0, spell.GetCastPoint()) + Math.max(0, spell.GetChannelTime()) + 0.06);
    shellApi = api;
    api.syncMutatorBuff(owner, ctx, SHELL, P.M32.charges, P.M32.minTriggerMaxHpPct, 0, duration);
    const guard = owner.FindModifierByName(SHELL) as modifier_ot_mutator_o32_carapace | undefined;
    if (!guard || guard.IsNull()) return;
    ctx.i0++;
    ctx.f0 = api.now() + P.M32.cooldownSec;
    ctx.jobs = [spell, guard];
    guard.o32Gen = ctx.i0;
    guard.o32NegatedRec = -1;
    guard.o32DriverCtx = ctx;
    api.startThink(ctx, 0.03);
}

setMutatorStatusServerBridge({
    onO32CarapaceAbsorb(mod, parent, _rem, attacker) {
        const ctx = mod.o32DriverCtx as SlotDriverCtx | undefined;
        const api = shellApi;
        if (!ctx || !api || ctx.mod.IsNull() || ctx.owner !== parent || mod.o32Gen !== ctx.i0) return;
        const generation = ctx.i0;
        const pos = parent.GetAbsOrigin();
        api.playThrottledVfx("particles/units/heroes/hero_nyx_assassin/nyx_assassin_spiked_carapace_hit.vpcf",
            parent, pos.x, pos.y, pos.z, "Hero_NyxAssassin.SpikedCarapace.Stun", 0.08);
        api.enqueueDeferredCast(0.03, () => {
            if (ctx.i0 !== generation || ctx.mod.IsNull() || !Common.isAliveNpc(parent) ||
                !Common.isAliveNpc(attacker) || !api.isInLiveOrDummyCombat(parent)) return;
            api.signalPartner(ctx, 15, attacker);
        });
    },
});

const CAST_GUARD_HANDLER: OmgMutatorHandler = {
    onUnequip: resetCastGuard, onQuiesce: resetCastGuard, onOwnerDied: resetCastGuard, onResetPrep: resetCastGuard,
    onAbilityPhaseStart(ctx, spell, api) {
        armGuard(ctx, spell, api);
    },
    onAbilityFullyCast(ctx, spell, own, api) {
        if (!own) return;
        if (!ctx.owner.IsChanneling()) endCastGuard(ctx, api);
        else armGuard(ctx, spell, api);
    },
    onThink(ctx, _now, _dt, api) {
        const spell = ctx.jobs?.[0] as CDOTABaseAbility | undefined;
        const guard = ctx.jobs?.[1] as modifier_ot_mutator_o32_carapace | undefined;
        if (!spell || spell.IsNull() || !guard || guard.IsNull() || guard.GetStackCount() <= 0 ||
            (!spell.IsInAbilityPhase() && !(ctx.owner.IsChanneling() && ctx.owner.GetCurrentActiveAbility() === spell))) {
            endCastGuard(ctx, api);
            return -1;
        }
        return 0.03;
    },
};

// M34. A zero-cast-point blink can already have moved before the cast
// event. Only use a recent order for the same ability to recover its origin.
function resetReturn(ctx: SlotDriverCtx): void {
    ctx.i0++;
    ctx.i1 = 0;
    ctx.f3 = -10;
    ctx.f4 = 0;
    ctx.f9 = -10;
}

function rememberOrigin(ctx: SlotDriverCtx, spell: CDOTABaseAbility, now: number): void {
    if (!Common.isAliveNpc(ctx.owner)) return;
    const origin = ctx.owner.GetAbsOrigin();
    const recover = now - ctx.f9 <= 0.65 && ctx.i1 === spell.entindex() &&
        Common.dist2D(origin.x - ctx.f6, origin.y - ctx.f7) >= P.M34.minDist;
    ctx.f0 = recover ? ctx.f6 : origin.x;
    ctx.f1 = recover ? ctx.f7 : origin.y;
    ctx.f3 = now;
}

const RETURN_HANDLER: OmgMutatorHandler = {
    onEquip: resetReturn, onUnequip: resetReturn, onQuiesce: resetReturn,
    onOwnerDied: resetReturn, onResetPrep: resetReturn,
    onPreOrder(ctx, order, _target, _x, _y, _z, ab, api) {
        if (order !== UnitOrder.CAST_NO_TARGET && order !== UnitOrder.CAST_POSITION && order !== UnitOrder.CAST_TARGET) return;
        if (!ab || ab.IsNull() || !api.doesAbilityMatchDriver(ctx, ab) || !Common.isAliveNpc(ctx.owner)) return;
        const pos = ctx.owner.GetAbsOrigin();
        ctx.i1 = ab.entindex();
        ctx.f6 = pos.x;
        ctx.f7 = pos.y;
        ctx.f9 = api.now();
    },
    onAbilityPhaseStart(ctx, ab, api) {
        rememberOrigin(ctx, ab, api.now());
    },
    onAbilityFullyCast(ctx, ab, own, api) {
        const owner = ctx.owner;
        const now = api.now();
        if (!own || now < ctx.f4 || (ctx.compatMask & OtCompatTag.MOBILITY_DASH) === 0 ||
            !Common.isAliveNpc(owner) || !api.isInLiveOrDummyCombat(owner)) return;
        if (now - ctx.f3 > 2.5) rememberOrigin(ctx, ab, now);
        const x = ctx.f0;
        const y = ctx.f1;
        ctx.f4 = now + P.M34.cooldownSec;
        ctx.f9 = -10;
        const generation = ++ctx.i0;
        api.enqueueDeferredCast(P.M34.delaySec, () => {
            if (ctx.i0 !== generation || ctx.mod.IsNull() || ab.IsNull() || !Common.isAliveNpc(owner) ||
                !api.isInLiveOrDummyCombat(owner) || owner.IsOutOfGame() || owner.IsChanneling() ||
                owner.IsStunned() || owner.IsRooted() || owner.IsCurrentlyHorizontalMotionControlled() ||
                owner.IsCurrentlyVerticalMotionControlled() ||
                hasUnitFlag(ctx.ownerEntIdx, UnitFlag.DEFEATED | UnitFlag.BANISHED)) return;
            const from = owner.GetAbsOrigin();
            const distance = Common.dist2D(from.x - x, from.y - y);
            if (distance < P.M34.minDist || distance > P.M34.maxDist) return;
            const [rx, ry, rz] = api.clampToActiveArena(owner, x, y);
            UnitEventHub.displaceUnitAirSafe(owner, Vector(rx, ry, rz), from);
            api.playThrottledVfx("particles/items3_fx/blink_arcane_end.vpcf", owner, rx, ry, rz, "", 0.12);
        });
    },
};

registerMutatorHandler(29, ADVANCE_HANDLER);
registerMutatorHandler(30, HUNT_HANDLER);
registerMutatorHandler(31, DISPEL_HANDLER);
registerMutatorHandler(32, CAST_GUARD_HANDLER);
registerMutatorHandler(33, FENCE_HANDLER);
registerMutatorHandler(34, RETURN_HANDLER);

// Each passive owns one counter in its slot driver. The existing hub filters
// synthetic casts and budgeted attacks. Practice can never preload a proc.
function clearPassiveCount(ctx: SlotDriverCtx): void {
    releaseHealCredit(ctx, ctx.owner);
    ctx.i0 = 0;
}

function passiveReady(ctx: SlotDriverCtx, threshold: number): boolean {
    if (!IsServer() || (globalThis as { __otCombatActive?: boolean }).__otCombatActive !== true ||
        hasUnitFlag(ctx.ownerEntIdx, UnitFlag.DEFEATED | UnitFlag.BANISHED) ||
        !Common.isAliveNpc(ctx.owner) || ctx.runtimeAbility.GetLevel() <= 0 || ctx.owner.PassivesDisabled()) return false;
    if (++ctx.i0 < threshold) return false;
    ctx.i0 = 0;
    return true;
}

registerMutatorHandler(35, {
    onResetPrep: clearPassiveCount, onQuiesce: clearPassiveCount, onOwnerDied: clearPassiveCount, onUnequip: clearPassiveCount,
    onAttackLanded(ctx, victim) {
        if (ctx.owner.GetTeamNumber() === victim.GetTeamNumber() || !passiveReady(ctx, P.M35.passiveMutationAttacks)) return;
        healFromEffect(ctx, ctx.owner, P.M35.passiveMutationHealth, ctx.runtimeAbility);
    },
});

registerMutatorHandler(36, {
    onResetPrep: clearPassiveCount, onQuiesce: clearPassiveCount, onOwnerDied: clearPassiveCount, onUnequip: clearPassiveCount,
    onRealCast(ctx, _ab, caster) {
        if (caster !== ctx.owner || !passiveReady(ctx, P.M36.passiveMutationCasts)) return;
        caster.GiveMana(P.M36.passiveMutationMana);
    },
});
