import type { UnitAmountModifier } from "../shared/amount_modifier";
import type { modifier_ot_mutator_o20_tachyonic } from "../modifiers/ot_mutator_status_modifiers";
import { MUTATOR_PARAMS_GEN as P } from "../shared/client_modifier_tuning_generated";
import { PULL_RADIUS_KEY } from "../data/hero_birth_generated";
/** Native spell contact, timing and targeting rules for the two combat teams. */
import { UnitFlag, hasUnitFlag, uEntIdx } from "../core/unit_state_soa";
import { setMutatorStatusServerBridge, type modifier_ot_mutator_o17_blood_seal } from "../modifiers/ot_mutator_status_modifiers";
import { createGravityField } from "../shared/ground_telegraph";
import { transferableDebuff } from "../shared/mutator_sources";
import { OtCompatTag } from "../shared/omg_mutation_shared";
import { getSafeBehaviorBits } from "../shared/ability_behavior";
import { UnitEventHub } from "../units/combat_event_hub";
import * as Memory from "./mutator_damage_memory";
import { castPoint } from "./mutator_lines";
import * as Common from "./omg_mutator_common";
import {
    type OmgMutatorHandler, type OmgArbiterApi, type SlotDriverCtx, registerMutatorHandler,
} from "./omg_mutator_types";

const BARRIER = "modifier_ot_mutator_astral_shield";
const SEAL = "modifier_ot_mutator_o17_blood_seal";
const DEFERRED = "modifier_ot_mutator_o20_tachyonic";
let sealApi: OmgArbiterApi | undefined;

function validEnemy(ctx: SlotDriverCtx, unit: CDOTA_BaseNPC): boolean {
    const idx = uEntIdx(unit);
    return idx > 0 && Common.isAliveNpc(unit) && !unit.IsInvulnerable() && !unit.IsOutOfGame() && !unit.IsBuilding() &&
        unit.GetTeamNumber() !== ctx.owner.GetTeamNumber() &&
        !hasUnitFlag(idx, UnitFlag.DEFEATED | UnitFlag.BANISHED | UnitFlag.OMG_PROXY | UnitFlag.COSMETIC_PROP);
}

// M16. An owner has one shared shield. Only the slot that started this
// particular shield records deposits or spends its break, even on a boss
// with several copies of the rule. A purge or timeout never fires a nova.
function resetBarrier(ctx: SlotDriverCtx): void {
    const shield = ctx.jobs?.[0] as CDOTA_Buff | undefined;
    ctx.jobs = undefined;
    ctx.i0++;
    ctx.f0 = 0;
    ctx.f1 = 0;
    if (shield && !shield.IsNull()) shield.Destroy();
}

const BARRIER_HANDLER: OmgMutatorHandler = {
    onUnequip: resetBarrier, onQuiesce: resetBarrier, onOwnerDied: resetBarrier, onResetPrep: resetBarrier,
    onMutatedDamageDealt(ctx, p, api) {
        const owner = ctx.owner;
        if (p.damage <= 0 || !Common.isAliveNpc(owner) || !validEnemy(ctx, p.victim) || api.now() < ctx.f0) return;
        const old = owner.FindModifierByName(BARRIER);
        if (old && !old.IsNull() && ctx.jobs?.[0] !== old) return;
        const before = old && !old.IsNull() ? Math.max(0, (old as UnitAmountModifier).amount) : 0;
        const cap = owner.GetMaxHealth() * P.M16.barrierHealthCapPct / 100;
        const deposit = Math.min(cap - before, Math.min(p.damage, p.victim.GetHealth()) * P.M16.barrierGainPct / 100);
        if (deposit <= 0) return;
        api.grantOrAddAstralShield(owner, ctx, deposit, cap, P.M16.durationSec);
        const current = owner.FindModifierByName(BARRIER);
        if (!current || current.IsNull()) return;
        if (ctx.jobs?.[0] !== current) {
            ctx.jobs = [current];
            ctx.f1 = 0;
        }
        ctx.f1 = Math.min(cap, ctx.f1 + Math.max(0, (current as UnitAmountModifier).amount - before));
        api.startThink(ctx, current.GetRemainingTime());
    },
    onThink(ctx) {
        const shield = ctx.jobs?.[0] as CDOTA_Buff | undefined;
        if (shield && !shield.IsNull() && shield.GetRemainingTime() > 0) return shield.GetRemainingTime();
        ctx.jobs = undefined;
        ctx.f1 = 0;
        return -1;
    },
    onAstralShieldBroken(ctx, api) {
        if (!ctx.jobs || ctx.f1 <= 0 || !Common.isAliveNpc(ctx.owner)) return;
        const active = ctx.jobs[0] as CDOTA_Buff;
        if (!active.IsNull() && (active as UnitAmountModifier).amount > 0) return;
        const stored = ctx.f1;
        const gen = ctx.i0;
        ctx.jobs = undefined;
        ctx.f1 = 0;
        ctx.f0 = api.now() + P.M16.breakCooldownSec;
        // Leave the barrier callback before delivering damage. This avoids
        // nesting two shields and firing from an owner already defeated.
        api.enqueueDeferredCast(0.03, () => {
            if (gen !== ctx.i0 || ctx.mod.IsNull() || ctx.runtimeAbility.IsNull() ||
                !Common.isAliveNpc(ctx.owner) || !api.isInLiveOrDummyCombat(ctx.owner)) return;
            const pos = ctx.owner.GetAbsOrigin();
            const foes = api.findEnemiesInRadius(ctx.owner.GetTeamNumber(), pos.x, pos.y, P.M16.novaRadius, P.M16.novaMaxTargets, true,
                foe => validEnemy(ctx, foe));
            if (foes.length === 0) return;
            const each = stored / foes.length;
            api.playThrottledVfx("particles/units/heroes/hero_abaddon/abaddon_aphotic_shield_explosion.vpcf",
                ctx.owner, pos.x, pos.y, pos.z, "Hero_Abaddon.AphoticShield.Destroy", 0.15);
            for (const foe of foes) api.applyBypassSpellDamage(ctx.owner, foe, ctx.runtimeAbility, each, DamageTypes.MAGICAL);
        });
    },
};

// M17. Commit health only after a seal actually sticks. Stored energy
// expires harmlessly on dispel or natural expiration. A successful M31
// exchange consumes its one charge in place of the health cost.
function resetSeal(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    ctx.i0++;
    ctx.f0 = 0;
    const mark = ctx.jobs?.[0] as modifier_ot_mutator_o17_blood_seal | undefined;
    ctx.jobs = undefined;
    api.startThink(ctx, -1);
    if (mark && !mark.IsNull()) mark.Destroy();
}

function breakSeal(ctx: SlotDriverCtx, target: CDOTA_BaseNPC): boolean {
    const mark = ctx.jobs?.[0] as modifier_ot_mutator_o17_blood_seal | undefined;
    if (!mark || mark.IsNull() || mark.GetParent() !== target || mark.o17DriverCtx !== ctx ||
        mark.o17Gen !== ctx.i0 || mark.o17Detonated || !validEnemy(ctx, target) || target.IsDebuffImmune()) return false;
    mark.o17ForceDetonate = true;
    mark.Destroy();
    return true;
}

setMutatorStatusServerBridge({
    onO17BloodSealDestroy(mark, victim) {
        const ctx = mark.o17DriverCtx as SlotDriverCtx | undefined;
        const api = sealApi;
        if (!ctx || !api || ctx.mod.IsNull() || mark.o17Gen !== ctx.i0 || ctx.jobs?.[0] !== mark) return;
        ctx.jobs = undefined;
        api.startThink(ctx, -1);
        if (!mark.o17ForceDetonate || mark.o17Debt <= 0 || !Common.isAliveNpc(ctx.owner) ||
            !validEnemy(ctx, victim) || !api.isInLiveOrDummyCombat(ctx.owner) || ctx.runtimeAbility.IsNull()) return;
        if (!victim.IsDebuffImmune()) {
            const current = victim.GetCurrentActiveAbility();
            if (victim.IsChanneling() || (current && !current.IsNull() && current.IsInAbilityPhase())) victim.Interrupt();
            if (P.M17.silenceDurationSec > 0) {
                victim.AddNewModifier(ctx.owner, ctx.runtimeAbility, "modifier_silence", { duration: P.M17.silenceDurationSec });
            }
        }
        const pos = victim.GetAbsOrigin();
        api.playThrottledVfx("particles/items2_fx/orchid_pop.vpcf", victim, pos.x, pos.y, pos.z,
            "Hero_Pugna.NetherWard.Trigger", 0.12);
        api.applyBypassSpellDamage(ctx.owner, victim, ctx.runtimeAbility, mark.o17Debt, DamageTypes.MAGICAL);
    },
});

const SEAL_HANDLER: OmgMutatorHandler = {
    onUnequip: resetSeal, onResetPrep: resetSeal, onQuiesce: resetSeal, onOwnerDied: resetSeal,
    onPartner(ctx, source, _api, target) {
        return source === 29 && target !== undefined && breakSeal(ctx, target);
    },
    onMutatedDamageDealt(ctx, p, api) {
        const victim = p.victim;
        const owner = ctx.owner;
        if (p.damage <= 0 || !Common.isAliveNpc(owner) || !validEnemy(ctx, victim) || victim.IsDebuffImmune()) return;
        const debt = Math.min(P.M17.sealDamageCap, P.M17.sealGainPct * Math.min(victim.GetHealth(), p.damage) / 100);
        const active = ctx.jobs?.[0] as modifier_ot_mutator_o17_blood_seal | undefined;
        if (active && !active.IsNull()) {
            if (active.GetParent() === victim) {
                active.o17Debt = Math.min(P.M17.sealDamageCap, active.o17Debt + debt);
                active.syncStatus(1, active.o17Debt, 0, "");
            }
            return;
        }
        const practice = api.isPrepDummyPractice(owner);
        if (api.now() < ctx.f0 || victim.HasModifier(SEAL) || (!practice && (owner.IsInvulnerable() || owner.GetHealth() <= 1))) return;
        sealApi = api;
        api.applyMutatorDebuff(owner, ctx.runtimeAbility, victim, SEAL, 1, debt, 0, P.M17.durationSec);
        const mark = victim.FindModifierByName(SEAL) as modifier_ot_mutator_o17_blood_seal | undefined;
        if (!mark || mark.IsNull() || mark.GetCaster() !== owner) return;
        ctx.jobs = [mark];
        ctx.f0 = api.now() + P.M17.cooldownSec;
        mark.o17DriverCtx = ctx;
        mark.o17Gen = ctx.i0;
        mark.o17Debt = debt;
        mark.o17ForceDetonate = false;
        mark.o17Detonated = false;
        api.startThink(ctx, 0.08);
        if (!practice && !api.signalPartner(ctx, 31)) {
            const cost = Math.max(0, Math.min(owner.GetHealth() - 1, owner.GetHealth() * P.M17.sealHealthCostPct / 100));
            api.applyBypassSpellDamage(owner, owner, ctx.runtimeAbility, cost, DamageTypes.PURE,
                DamageFlag.HPLOSS | DamageFlag.NON_LETHAL | DamageFlag.NO_SPELL_LIFESTEAL);
        }
    },
    onEnemySpellCastNearby(ctx, caster, enemyAb) {
        if (!enemyAb.IsItem() && !enemyAb.IsToggle() && !enemyAb.IsPassive()) breakSeal(ctx, caster);
    },
    onThink(ctx) {
        const mark = ctx.jobs?.[0] as modifier_ot_mutator_o17_blood_seal | undefined;
        if (!mark || mark.IsNull()) {
            ctx.jobs = undefined;
            return -1;
        }
        const victim = mark.GetParent();
        if (!Common.isAliveNpc(victim)) return -1;
        const casting = victim.GetCurrentActiveAbility();
        if (casting && !casting.IsNull() && !casting.IsItem() && !casting.IsToggle() && !casting.IsPassive() &&
            (casting.IsInAbilityPhase() || victim.IsChanneling()) && breakSeal(ctx, victim)) return -1;
        return 0.08;
    },
};

// M18. Use the native aim and radius. Pulling is the entire payload.
function vacuum(
    ctx: SlotDriverCtx, center: Vector, radius: number, api: OmgArbiterApi,
): void {
    const foes = api.findEnemiesInRadius(ctx.owner.GetTeamNumber(), center.x, center.y, radius, P.M18.maxTargets, true,
        foe => validEnemy(ctx, foe) && !Common.isTrueBoss(foe, uEntIdx(foe)) && !foe.IsDebuffImmune() &&
            !foe.IsRooted() && !foe.IsCurrentlyHorizontalMotionControlled() && !foe.IsCurrentlyVerticalMotionControlled());
    for (const foe of foes) {
        const pos = foe.GetAbsOrigin();
        const [dx, dy, dist] = Common.norm2D(center.x - pos.x, center.y - pos.y, 0, 0);
        const step = Math.min(P.M18.maxPullDist, dist - P.M18.minCenterDist);
        if (step <= 1) continue;
        const [x, y, z] = api.clampToActiveArena(foe, pos.x + dx * step, pos.y + dy * step);
        UnitEventHub.displaceUnitAirSafe(foe, Vector(x, y, z), pos);
        api.signalPartner(ctx, 33, foe);
    }
}

function resetPull(ctx: SlotDriverCtx): void {
    ctx.i0++;
    ctx.f0 = 0;
}

const PULL_HANDLER: OmgMutatorHandler = {
    onUnequip: resetPull, onQuiesce: resetPull, onOwnerDied: resetPull, onResetPrep: resetPull,
    onRealCast(ctx, ab, caster, target, api) {
        if (caster !== ctx.owner || api.now() < ctx.f0 || !api.doesAbilityMatchDriver(ctx, ab) ||
            !api.isInLiveOrDummyCombat(caster)) return;
        const native = ab.GetAOERadius();
        const key = PULL_RADIUS_KEY[ab.GetAbilityName()] ?? PULL_RADIUS_KEY[ctx.baseAbilityName];
        const raw = native > 0 ? native : key !== undefined ? ab.GetSpecialValueFor(key) : 0;
        if (raw <= 0) return;
        const radius = Math.min(P.M18.maxRadius, raw + P.M18.radiusBonus);
        const center = castPoint(caster, ab, target);
        const generation = ++ctx.i0;
        ctx.f0 = api.now() + P.M18.cooldownSec;
        if (UnitEventHub.canSpawnFX()) {
            const fx = createGravityField("gravityPull", center, radius);
            UnitEventHub.scheduleTransientFXDestroy(fx, 0.35);
        }
        vacuum(ctx, center, radius, api);
        if (P.M18.secondPullDelaySec > 0 && (ctx.compatMask & (OtCompatTag.CHANNELLED | OtCompatTag.HAS_DOT_PERIODIC)) !== 0) {
            api.enqueueDeferredCast(P.M18.secondPullDelaySec, () => {
                if (ctx.i0 !== generation || ctx.mod.IsNull() || !Common.isAliveNpc(caster) || ab.IsNull() ||
                    !api.isInLiveOrDummyCombat(caster) || (ab.GetChannelTime() > 0 && !caster.IsChanneling())) return;
                vacuum(ctx, center, radius, api);
            });
        }
    },
};

// M20. Withhold half of the first two periodic packets, then return exactly
// that balance in the third packet. An interrupted series has a short expiry
// payout. A given enemy/ability can have at most one outstanding balance.
interface DelayedHit {
    unit: CDOTA_BaseNPC;
    spell: CDOTABaseAbility;
    marker: CDOTA_Buff;
    hits: number;
    held: number;
    deadline: number;
    last: number;
}

function endDelay(entry: DelayedHit): void {
    if (!entry.marker.IsNull()) entry.marker.Destroy();
}

function resetDelays(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    const jobs = ctx.jobs as DelayedHit[] | undefined;
    ctx.jobs = undefined;
    api.startThink(ctx, -1);
    if (jobs) for (const entry of jobs) endDelay(entry);
}

const DELAY_HANDLER: OmgMutatorHandler = {
    onUnequip: resetDelays, onResetPrep: resetDelays, onQuiesce: resetDelays, onOwnerDied: resetDelays,
    onMutatedDamageDealt(ctx, p, api) {
        const spell = p.inflictor;
        if (!spell || spell.IsNull() || spell.IsItem() || spell.GetCaster() !== ctx.owner || p.damage <= 0 ||
            !validEnemy(ctx, p.victim) || p.victim.IsDebuffImmune() ||
            (p.damageFlags & (DamageFlag.HPLOSS | DamageFlag.REFLECTION | DamageFlag.NON_LETHAL)) !== 0 ||
            ((p.damageFlags & (2097152 | DamageFlag.PROPERTY_FIRE)) === 0 &&
                (ctx.compatMask & OtCompatTag.HAS_DOT_PERIODIC) === 0)) return;
        const now = api.now();
        const jobs = (ctx.jobs ??= []) as DelayedHit[];
        let entry: DelayedHit | undefined;
        for (let i = jobs.length - 1; i >= 0; i--) {
            const job = jobs[i];
            if (job.unit !== p.victim) continue;
            if (job.marker.IsNull() || job.spell !== spell || now - job.last < P.M20.hitIcdSec) return;
            if (job.hits >= P.M20.storedHits || now >= job.deadline) {
                jobs.splice(i, 1);
                endDelay(job);
                p.damage += job.held;
                const pos = job.unit.GetAbsOrigin();
                api.playThrottledVfx("particles/units/heroes/hero_obsidian_destroyer/obsidian_destroyer_prison_end_dmg.vpcf",
                    job.unit, pos.x, pos.y, pos.z, "Hero_ObsidianDestroyer.AstralImprisonment.End", 0.16);
                return;
            }
            entry = job;
            break;
        }
        if (!entry) {
            if (jobs.length >= P.M20.maxTargets || p.victim.HasModifier(DEFERRED)) return;
            api.applyMutatorDebuff(ctx.owner, spell, p.victim, DEFERRED, 0, 0, 0, P.M20.expirySec + 0.10);
            const marker = p.victim.FindModifierByName(DEFERRED);
            if (!marker || marker.IsNull() || marker.GetCaster() !== ctx.owner) return;
            entry = { unit: p.victim, spell, marker, hits: 0, held: 0,
                deadline: now + Math.min(P.M20.expirySec, marker.GetRemainingTime()), last: now };
            jobs.push(entry);
            if (jobs.length === 1) api.startThink(ctx, 0.10);
        }
        const held = Math.min(P.M20.delayDamageCap - entry.held, p.damage * P.M20.delayGainPct / 100);
        p.damage -= held;
        entry.held += held;
        entry.hits++;
        entry.last = now;
        (entry.marker as modifier_ot_mutator_o20_tachyonic).syncStatus(0, entry.held, 0, "");
    },
    onThink(ctx, now, _dt, api) {
        const jobs = ctx.jobs as DelayedHit[] | undefined;
        if (!jobs) return -1;
        for (let i = jobs.length - 1; i >= 0; i--) {
            const job = jobs[i];
            const active = !job.spell.IsNull() && validEnemy(ctx, job.unit);
            if (active && !job.marker.IsNull() && now < job.deadline) continue;
            jobs.splice(i, 1);
            endDelay(job);
            // A dispel also ends the delay. The original packets have
            // already passed damage scaling, so do not amplify them again.
            if (active && job.held > 0 && Common.isAliveNpc(ctx.owner) && api.isInLiveOrDummyCombat(ctx.owner)) {
                api.applyBypassSpellDamage(ctx.owner, job.unit, job.spell, job.held, DamageTypes.PURE);
            }
        }
        return jobs.length > 0 ? 0.10 : -1;
    },
};

// M21. A safe native effect follows one defeated enemy to a fresh target.
// Only an observed, owned modifier can transfer. A second owner is never
// allowed to take credit for, refresh, or replace a competing copy.
const TRANSFER_HANDLER: OmgMutatorHandler = {
    onUnequip: Memory.forgetEffects, onQuiesce: Memory.forgetEffects, onOwnerDied: Memory.forgetEffects,
    onResetPrep: Memory.forgetEffects, onThink: Memory.updateEffects,
    onModifierGained(ctx, victim, name, duration, api, spell) {
        if (duration <= 0.05 || !spell || spell.IsNull() || name !== transferableDebuff(spell.GetAbilityName())) return;
        Memory.observeEffect(ctx, victim, spell, name, api);
    },
    onEnemyKilled(ctx, victim, _ab, api) {
        const now = api.now();
        const effect = Memory.takeEffect(ctx, victim, now);
        if (!effect || now < ctx.f0 || !Common.isAliveNpc(ctx.owner) || !api.isInLiveOrDummyCombat(ctx.owner)) return;
        const pos = victim.GetAbsOrigin();
        const next = api.findEnemiesInRadius(ctx.owner.GetTeamNumber(), pos.x, pos.y, P.M21.radius, P.M21.scanLimit, true,
            foe => foe !== victim && validEnemy(ctx, foe) && !foe.IsDebuffImmune() && !foe.HasModifier(effect.name));
        for (const foe of next) {
            if (!Memory.moveEffect(
                ctx,
                effect,
                foe,
                Math.min(P.M21.maxDurationSec, effect.expires - now),
                effect.stacks > 0 ? effect.stacks : undefined,
            )) continue;
            ctx.f0 = now + P.M21.cooldownSec;
            const to = foe.GetAbsOrigin();
            api.playThrottledVfx("particles/econ/items/sand_king/sandking_ti7_arms/sandking_ti7_caustic_finale_explode.vpcf",
                foe, to.x, to.y, to.z, "Hero_Necrolyte.DeathPulse", 0.15);
            return;
        }
    },
};

// M22. One allied origin, one projected delivery at the original aim.
// No fabricated escorts when a boss is isolated.
function resetChorus(ctx: SlotDriverCtx): void {
    ctx.i0++;
    ctx.f0 = 0;
}

const CHORUS_HANDLER: OmgMutatorHandler = {
    onUnequip: resetChorus, onQuiesce: resetChorus, onOwnerDied: resetChorus, onResetPrep: resetChorus,
    onRealCast(ctx, ab, caster, target, api) {
        if (caster !== ctx.owner || api.now() < ctx.f0 || !api.doesAbilityMatchDriver(ctx, ab) ||
            !api.isInLiveOrDummyCombat(caster) || !api.canRunSyntheticCast() || ctx.driverMode !== "ACTIVE" ||
            (ctx.compatMask & (OtCompatTag.MOBILITY_DASH | OtCompatTag.BAN_REPLAY_CLONE | OtCompatTag.SUMMON_UNIT |
                OtCompatTag.CHANNELLED | OtCompatTag.ACT_VECTOR)) !== 0) return;
        const aim = castPoint(caster, ab, target);
        const ownerPos = caster.GetAbsOrigin();
        let best: CDOTA_BaseNPC | undefined;
        let bestDist: number = P.M22.maxAllyToAimDist;
        for (const ally of api.findBossAllies(ctx.owner, P.M22.allyScanLimit)) {
            const idx = uEntIdx(ally);
            if (ally === caster || !Common.isAliveNpc(ally) || ally.GetTeamNumber() !== caster.GetTeamNumber() ||
                ally.IsInvulnerable() || ally.IsOutOfGame() || ally.IsBuilding() || idx <= 0) continue;
            const pos = ally.GetAbsOrigin();
            if (Common.dist2D(pos.x - ownerPos.x, pos.y - ownerPos.y) < P.M22.minAllyFromOwnerDist) continue;
            const dist = Common.dist2D(pos.x - aim.x, pos.y - aim.y);
            if (dist < bestDist) {
                best = ally;
                bestDist = dist;
            }
        }
        if (!best) return;
        const ally = best;
        const generation = ctx.i0;
        ctx.f0 = api.now() + P.M22.cooldownSec;
        api.enqueueDeferredCast(P.M22.delaySec, () => {
            if (generation !== ctx.i0 || ctx.mod.IsNull() || !Common.isAliveNpc(caster) || !Common.isAliveNpc(ally) ||
                ally.GetTeamNumber() !== caster.GetTeamNumber() || ally.IsOutOfGame() || ally.IsInvulnerable() ||
                ab.IsNull() || !api.isInLiveOrDummyCombat(caster) || !api.canRunSyntheticCast()) return;
            const pos = ally.GetAbsOrigin();
            const beh = getSafeBehaviorBits(ab);
            const unitCast = (beh & AbilityBehavior.UNIT_TARGET) !== 0 &&
                (beh & AbilityBehavior.POINT) === 0;
            if (unitCast && (!Common.isAliveNpc(target) || !validEnemy(ctx, target))) return;
            api.playThrottledVfx("particles/items2_fx/refresher.vpcf", ally, pos.x, pos.y, pos.z, "", 0.15);
            Common.dispatchSecondaryCast(ctx, ab, api, {
                originX: pos.x, originY: pos.y, originZ: pos.z, target: unitCast ? target : undefined,
                cursorX: aim.x, cursorY: aim.y, cursorZ: aim.z, hasCursor: true,
                potencyPct: P.M22.damagePct, ccDurScalePct: P.M22.ccDurationPct, preserveManaAndCd: true, preserveCasterAngles: true,
            });
        });
    },
};

registerMutatorHandler(16, BARRIER_HANDLER);
registerMutatorHandler(17, SEAL_HANDLER);
registerMutatorHandler(18, PULL_HANDLER);
registerMutatorHandler(20, DELAY_HANDLER);
registerMutatorHandler(21, TRANSFER_HANDLER);
registerMutatorHandler(22, CHORUS_HANDLER);
