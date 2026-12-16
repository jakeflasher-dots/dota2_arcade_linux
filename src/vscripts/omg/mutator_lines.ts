/** Shared segment geometry. Neither mutator issues a replay order or creates a thinker unit. */
import { uEntIdx } from "../core/unit_state_soa";
import { getSafeBehaviorBits } from "../shared/ability_behavior";
import { MUTATOR_PARAMS_GEN as P } from "../shared/client_modifier_tuning_generated";
import { createCrystalWarning, createLinearCorridorPfx } from "../shared/ground_telegraph";
import { UnitEventHub } from "../units/combat_event_hub";
import * as Common from "./omg_mutator_common";
import type { OmgArbiterApi, OmgMutatorHandler, SlotDriverCtx } from "./omg_mutator_types";

const LINK_BUFF = "modifier_ot_mutator_o07_link";
const FLASH = "particles/units/heroes/hero_void_spirit/astral_step/void_spirit_astral_step_dmg.vpcf";

export function castPoint(caster: CDOTA_BaseNPC, ability: CDOTABaseAbility, target?: CDOTA_BaseNPC): Vector {
    if (target !== undefined && !target.IsNull()) return target.GetAbsOrigin();
    if ((getSafeBehaviorBits(ability) & AbilityBehavior.POINT) !== 0) {
        const pos = ability.GetCursorPosition();
        if (pos !== undefined && (pos.x !== 0 || pos.y !== 0)) return pos;
    }
    return caster.GetAbsOrigin();
}

interface Segment {
    a: Vector;
    b: Vector;
    dx: number;
    dy: number;
    length: number;
    width: number;
}

function segment(from: Vector, to: Vector, width: number, maxLength: number): Segment {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const len = Math.sqrt(dx * dx + dy * dy);
    const scale = len > maxLength ? maxLength / len : 1;
    const a = scale < 1 ? Vector(to.x - dx * scale, to.y - dy * scale, to.z) : from;
    return { a, b: to, dx: dx * scale, dy: dy * scale, length: len * scale, width };
}

function covers(s: Segment, p: Vector): boolean {
    const x = p.x - s.a.x;
    const y = p.y - s.a.y;
    const u = Math.max(0, Math.min(1, (x * s.dx + y * s.dy) / Math.max(1, s.length * s.length)));
    const rx = x - s.dx * u;
    const ry = y - s.dy * u;
    return rx * rx + ry * ry <= s.width * s.width;
}

// Sample the entire distance travelled since the last update, including both
// end caps. A short frame hitch must not leave a gap between projectile hits.
export function returnContacts(ctx: SlotDriverCtx, from: Vector, to: Vector, seen: Record<number, boolean | undefined>,
    api: OmgArbiterApi): CDOTA_BaseNPC[] {
    const s = segment(from, to, P.M03.width / 2, P.M03.maxRange);
    return nearby(ctx, s, api, 0, P.M03.maxTargets, (unit, point) => !seen[uEntIdx(unit)] && covers(s, point));
}

// Only eligible contacts count against the AoE budget. Nearby creeps off the line cannot crowd out its ends.
function nearby(ctx: SlotDriverCtx, s: Segment, api: OmgArbiterApi, padding: number, maxTargets: number,
    accept: (this: void, unit: CDOTA_BaseNPC, pos: Vector) => boolean): CDOTA_BaseNPC[] {
    return api.findEnemiesInRadius(ctx.owner.GetTeamNumber(), (s.a.x + s.b.x) / 2, (s.a.y + s.b.y) / 2,
        s.length / 2 + s.width + padding, maxTargets, true, accept);
}

function showLine(ctx: SlotDriverCtx, s: Segment): ParticleID | undefined {
    if (!UnitEventHub.canSpawnFX()) return undefined;
    const color = ctx.owner.GetTeamNumber() === DotaTeam.GOODGUYS ? Vector(80, 212, 255) : Vector(255, 92, 48);
    return createLinearCorridorPfx(s.a, s.b, s.width, color);
}

function resetLink(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    UnitEventHub.releaseTransientFX(ctx.jobs?.[0] as ParticleID | undefined, true);
    ctx.jobs = undefined;
    ctx.f0 = 0;
    ctx.f4 = 0;
    ctx.i0 = 0;
    api.startThink(ctx, -1);
    api.clearMutatorBuff(ctx.owner, LINK_BUFF, ctx);
}

function releaseLink(ctx: SlotDriverCtx, to: Vector, target: CDOTA_BaseNPC | undefined, api: OmgArbiterApi): void {
    const origin = Vector(ctx.f1, ctx.f2, ctx.f3);
    resetLink(ctx, api);
    if (!Common.isAliveNpc(ctx.owner) || !api.isInLiveOrDummyCombat(ctx.owner)) return;
    ctx.f4 = api.now() + P.M07.cooldownSec;
    const s = segment(origin, to, P.M07.width / 2, P.M07.maxLength);
    const damage = Common.estimateDampedSpellDamage(ctx.owner, ctx.runtimeAbility) * P.M07.damagePct / 100;
    api.signalPartner(ctx, 23, target);
    if (s.length > 1) {
        const fx = showLine(ctx, s);
        if (fx !== undefined) UnitEventHub.scheduleTransientFXDestroy(fx, 0.45);
    }
    api.playThrottledVfx(FLASH, undefined, to.x, to.y, to.z, "Hero_VoidSpirit.AstralStep.End", 0.20);
    const foes = nearby(ctx, s, api, 0, P.M07.maxTargets, (_unit, p) => covers(s, p));
    for (const foe of foes) {
        if (Common.isAliveNpc(foe) && covers(s, foe.GetAbsOrigin())) {
            api.applyBypassSpellDamage(ctx.owner, foe, ctx.runtimeAbility, damage, DamageTypes.MAGICAL);
        }
    }
}

function joinLink(ctx: SlotDriverCtx, own: boolean, aim: Vector, target: CDOTA_BaseNPC | undefined, api: OmgArbiterApi): void {
    const now = api.now();
    if (now < ctx.f4 || !api.isInLiveOrDummyCombat(ctx.owner)) return;
    if (ctx.i0 !== 0 && now >= ctx.f0) resetLink(ctx, api);
    const role = own ? 1 : 2;
    if (ctx.i0 === role) return;
    if (ctx.i0 !== 0) {
        releaseLink(ctx, aim, target, api);
        return;
    }
    ctx.i0 = role;
    ctx.f0 = now + P.M07.windowSec;
    ctx.f1 = aim.x;
    ctx.f2 = aim.y;
    ctx.f3 = aim.z;
    if (UnitEventHub.canSpawnFX()) {
        const color = ctx.owner.GetTeamNumber() === DotaTeam.GOODGUYS ? Vector(80, 212, 255) : Vector(255, 92, 48);
        const ring = createCrystalWarning(aim, P.M07.width / 2, P.M07.windowSec, color);
        ctx.jobs = [ring];
        UnitEventHub.scheduleTransientFXDestroy(ring, P.M07.windowSec + 0.25);
    }
    api.syncMutatorBuff(ctx.owner, ctx, LINK_BUFF, 1, role, 0, P.M07.windowSec);
    api.startThink(ctx, P.M07.windowSec);
}

export const LINK_HANDLER: OmgMutatorHandler = {
    onResetPrep: resetLink,
    onUnequip: resetLink,
    onQuiesce: resetLink,
    onOwnerDied: resetLink,
    onRealCast(ctx, ab, caster, target, api) {
        if (caster !== ctx.owner) return;
        const own = api.doesAbilityMatchDriver(ctx, ab);
        if (own && ctx.driverMode !== "ACTIVE") return;
        joinLink(ctx, own, castPoint(caster, ab, target), target, api);
    },
    onThink(ctx, now, _dt, api) {
        if (ctx.i0 === 0) return -1;
        if (now < ctx.f0) return ctx.f0 - now;
        resetLink(ctx, api);
        return -1;
    },
};

interface Contact {
    unit: CDOTA_BaseNPC;
    previous: Vector;
    hit: boolean;
}

interface Fence {
    line: Segment;
    fx?: ParticleID;
    expires: number;
    contacts: Record<number, Contact | undefined>;
    hits: number;
}

function currentFence(ctx: SlotDriverCtx): Fence | undefined {
    return ctx.jobs?.[0] as Fence | undefined;
}

function resetFence(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    const fence = currentFence(ctx);
    if (fence?.fx !== undefined) {
        UnitEventHub.releaseTransientFX(fence.fx, true);
    }
    ctx.jobs = undefined;
    ctx.f0 = 0;
    api.startThink(ctx, -1);
}

function crossedCenter(s: Segment, p: Vector, q: Vector): boolean {
    const sideP = (p.x - s.a.x) * s.dy - (p.y - s.a.y) * s.dx;
    const sideQ = (q.x - s.a.x) * s.dy - (q.y - s.a.y) * s.dx;
    if (sideP === 0 || sideP * sideQ > 0) return false;
    const t = sideP / (sideP - sideQ);
    return covers(s, Vector(p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t, q.z));
}

function contact(ctx: SlotDriverCtx, fence: Fence, foe: CDOTA_BaseNPC, api: OmgArbiterApi,
    pulled: boolean): boolean {
    if (fence.hits >= P.M33.maxTargets || !Common.isAliveNpc(foe)) return false;
    const index = uEntIdx(foe);
    const pos = foe.GetAbsOrigin();
    let hit = fence.contacts[index];
    const inside = covers(fence.line, pos);
    const entering = hit === undefined || hit.unit !== foe || !covers(fence.line, hit.previous);
    if (hit === undefined || hit.unit !== foe) {
        hit = { unit: foe, previous: pos, hit: false };
        fence.contacts[index] = hit;
    }
    if (hit.hit) return false;
    const crossed = (inside && (entering || pulled)) || crossedCenter(fence.line, hit.previous, pos);
    hit.previous = pos;
    if (!crossed || foe.IsDebuffImmune() || foe.IsBuilding()) return false;
    hit.hit = true;
    fence.hits++;
    api.applyMutatorDebuff(ctx.owner, ctx.runtimeAbility, foe, "modifier_ot_mutator_o33_snare_root", 0, 0, 0, P.M33.rootDurationSec);
    api.playThrottledVfx(FLASH, foe, pos.x, pos.y, pos.z, "", 0.15);
    return true;
}

function sampleFence(ctx: SlotDriverCtx, fence: Fence, api: OmgArbiterApi, first: boolean): void {
    const foes = nearby(ctx, fence.line, api, 260, P.M33.maxTargets, (unit, pos) => {
        const index = uEntIdx(unit);
        const hit = fence.contacts[index];
        if (hit === undefined || hit.unit !== unit) {
            if (!first && covers(fence.line, pos)) return true;
            fence.contacts[index] = { unit, previous: pos, hit: false };
            return false;
        }
        if (hit.hit) return false;
        if ((!covers(fence.line, hit.previous) && covers(fence.line, pos)) ||
            crossedCenter(fence.line, hit.previous, pos)) return true;
        hit.previous = pos;
        return false;
    });
    for (const foe of foes) {
        if (fence.hits >= P.M33.maxTargets) break;
        contact(ctx, fence, foe, api, false);
    }
}

function createFence(ctx: SlotDriverCtx, aim: Vector, api: OmgArbiterApi): void {
    if (!api.isInLiveOrDummyCombat(ctx.owner)) return;
    const now = api.now();
    const owner = ctx.owner;
    const from = ctx.f0 > now ? Vector(ctx.f1, ctx.f2, ctx.f3) : owner.GetAbsOrigin();
    if (currentFence(ctx) !== undefined) resetFence(ctx, api);
    let line = segment(from, aim, P.M33.width / 2, P.M33.maxLength);
    if (line.length < P.M33.minSegmentLength) {
        const dir = owner.GetForwardVector();
        const half = P.M33.fallbackHalfLength;
        line = segment(Vector(aim.x - half * dir.x, aim.y - half * dir.y, aim.z),
            Vector(aim.x + half * dir.x, aim.y + half * dir.y, aim.z), P.M33.width / 2, P.M33.maxLength);
    }
    ctx.f0 = now + P.M33.chainWindowSec;
    ctx.f1 = aim.x;
    ctx.f2 = aim.y;
    ctx.f3 = aim.z;
    const fence: Fence = {
        line, fx: showLine(ctx, line), hits: 0, expires: now + P.M33.durationSec, contacts: {},
    };
    UnitEventHub.scheduleTransientFXDestroy(fence.fx, P.M33.durationSec + 0.25);
    ctx.jobs = [fence];
    sampleFence(ctx, fence, api, true);
    api.startThink(ctx, 0.2);
}

export const FENCE_HANDLER: OmgMutatorHandler = {
    onResetPrep: resetFence,
    onUnequip: resetFence,
    onQuiesce: resetFence,
    onOwnerDied: resetFence,
    onRealCast(ctx, ab, caster, target, api) {
        if (caster === ctx.owner && ctx.driverMode === "ACTIVE" && api.doesAbilityMatchDriver(ctx, ab)) {
            createFence(ctx, castPoint(caster, ab, target), api);
        }
    },
    onPartner(ctx, source, api, target) {
        if (source !== 18 || !Common.isAliveNpc(target)) return false;
        const fence = currentFence(ctx);
        return fence !== undefined && api.now() < fence.expires &&
            contact(ctx, fence, target, api, true);
    },
    onThink(ctx, now, _dt, api) {
        const fence = currentFence(ctx);
        if (fence === undefined) return -1;
        const live = Common.isAliveNpc(ctx.owner) && api.isInLiveOrDummyCombat(ctx.owner);
        const final = now >= fence.expires;
        if (live) sampleFence(ctx, fence, api, false);
        if (live && !final && fence.hits < P.M33.maxTargets) return 0.2;
        const until = ctx.f0;
        resetFence(ctx, api);
        if (live) ctx.f0 = until;
        return -1;
    },
};
