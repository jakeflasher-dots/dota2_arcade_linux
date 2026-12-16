import { MUTATOR_PARAMS_GEN as P } from "../shared/client_modifier_tuning_generated";
/** Join three engine events for a single M24 hit. A pre-filter prediction,
 * a prevented death, or a kill credited to a different attacker cannot pay. */
import { UnitFlag, UnitStateSoA as U, hasUnitFlag, uEntIdx } from "../core/unit_state_soa";
import type { OmgArbiterApi, OmgDamageHookParams, SlotDriverCtx } from "./omg_mutator_types";

const touched: Record<number, boolean | undefined> = {};
const RESERVE = "modifier_ot_mutator_o24_spellcrit";

interface Receipt {
    frame: number;
    victim: CDOTA_BaseNPC;
    spell: CDOTABaseAbility;
    ctx: SlotDriverCtx;
    generation: number;
    before: number;
    damage: number;
    defeated: boolean;
    api: OmgArbiterApi;
}

const pending: Record<number, Receipt | undefined> = {};

export function track(index: number): void {
    touched[index] = true;
}

export function syncReserve(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    if (ctx.i1 <= 0) api.clearMutatorBuff(ctx.owner, RESERVE, ctx);
    else api.syncMutatorBuff(ctx.owner, ctx, RESERVE, 0, ctx.i1, P.M24.reserveDamageCap);
}

function settle(index: number, r: Receipt): void {
    if (!r.defeated || r.damage <= 0) return;
    pending[index] = undefined;
    const ctx = r.ctx;
    if (ctx.mod.IsNull() || ctx.i0 !== r.generation || ctx.runtimeAbility.IsNull() ||
        ctx.owner.IsNull() || !ctx.owner.IsAlive() || !r.api.isInLiveOrDummyCombat(ctx.owner)) return;
    const overflow = r.damage - r.before;
    if (overflow <= 0) return;
    ctx.i1 = Math.min(P.M24.reserveDamageCap, ctx.i1 + overflow);
    // The rest of the same AoE cannot immediately spend this deposit.
    ctx.f0 = r.api.now() + P.M24.releaseDelaySec;
    syncReserve(ctx, r.api);
}

export function watchHit(ctx: SlotDriverCtx, hit: OmgDamageHookParams, api: OmgArbiterApi): void {
    const index = hit.victimEntIdx;
    if (index <= 0 || hit.inflictor === undefined || hit.inflictor.IsNull() ||
        hit.inflictor.IsItem() || hit.inflictor.GetCaster() !== ctx.owner ||
        (hit.damageFlags & (DamageFlag.HPLOSS | DamageFlag.REFLECTION | DamageFlag.NON_LETHAL)) !== 0 ||
        hasUnitFlag(index, UnitFlag.PERSISTENT | UnitFlag.IS_ENEMY_LEADER |
            UnitFlag.IS_COMMANDER | UnitFlag.OMG_PROXY | UnitFlag.COSMETIC_PROP) ||
        hit.victim.IsBuilding()) return;
    const before = hit.victim.GetHealth();
    if (before < 1 || hit.damage <= before || ctx.i1 >= P.M24.reserveDamageCap) return;
    const current = GetFrameCount();
    track(index);
    pending[index] = {
        frame: current, victim: hit.victim, spell: hit.inflictor, ctx, generation: ctx.i0,
        before, damage: 0, defeated: false, api,
    };
}

/** ON_TAKEDAMAGE is the post-mitigation amount. Never use original_damage. */
export function confirmHit(event: ModifierInstanceEvent): void {
    const index = uEntIdx(event.unit);
    const r = pending[index];
    if (r === undefined) return;
    if (r.frame !== GetFrameCount() || r.victim !== event.unit) {
        pending[index] = undefined;
        return;
    }
    if (event.attacker !== r.ctx.owner || event.inflictor !== r.spell) return;
    if (event.damage <= r.before) {
        pending[index] = undefined;
        return;
    }
    r.damage = event.damage;
    settle(index, r);
}

export function confirmDeath(
    ctx: SlotDriverCtx, victim: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined, ab: CDOTABaseAbility | undefined,
): void {
    const index = uEntIdx(victim);
    const r = pending[index];
    if (r === undefined || r.ctx !== ctx) return;
    if (r.frame !== GetFrameCount() || r.victim !== victim || killer !== ctx.owner ||
        (ab !== undefined && ab !== r.spell)) {
        pending[index] = undefined;
        return;
    }
    r.defeated = true;
    settle(index, r);
}

export function clear(): void {
    for (const [index] of pairs(touched)) {
        pending[index] = undefined;
        U.mutBurstReadyAt[index] = 0;
        touched[index] = undefined;
    }
}

// A transfer needs the source effect's actual remaining time and stack count.
// Death can destroy the modifier before entity_killed. Keep a short-lived
// snapshot for that event only, dropping live victims as soon as dispelled.
interface Effect {
    unit: CDOTA_BaseNPC;
    spell: CDOTABaseAbility;
    name: string;
    mod?: CDOTA_Buff;
    stacks: number;
    expires: number;
    seen: number;
}

function readEffect(ctx: SlotDriverCtx, entry: Effect, now: number): boolean {
    const unit = entry.unit;
    if (unit.IsNull() || entry.spell.IsNull()) return false;
    const mod = unit.FindModifierByName(entry.name);
    if (!mod || mod.IsNull() || mod.GetCaster() !== ctx.owner || mod.GetAbility() !== entry.spell ||
        mod.GetRemainingTime() <= 0.05 || mod.GetDuration() <= 0) return false;
    entry.mod = mod;
    entry.expires = now + mod.GetRemainingTime();
    entry.stacks = Math.max(0, mod.GetStackCount());
    entry.seen = now;
    return true;
}

export function observeEffect(
    ctx: SlotDriverCtx, victim: CDOTA_BaseNPC, spell: CDOTABaseAbility, name: string, api: OmgArbiterApi,
): void {
    if (ctx.b1 || victim.IsNull() || spell.IsNull() || spell.GetCaster() !== ctx.owner ||
        victim.IsBuilding() || !victim.IsAlive() || victim.GetTeamNumber() === ctx.owner.GetTeamNumber()) return;
    const now = api.now();
    const entries = (ctx.jobs ??= []) as Effect[];
    for (const entry of entries) {
        if (entry.unit !== victim) continue;
        entry.spell = spell;
        entry.name = name;
        if (!readEffect(ctx, entry, now) && !ctx.b2) {
            ctx.b2 = true;
            api.startThink(ctx, 0.03);
        }
        return;
    }
    if (entries.length >= 16) return;
    const entry: Effect = { unit: victim, spell, name, stacks: 0, expires: 0, seen: -1 };
    entries.push(entry);
    // The modifier filter runs before installation. Shorten the pending observe
    // think to the next server tick when an un-seen entry arrives, even while
    // earlier entries are polling at 0.10s, so fast kills (0.04-0.10s) stick.
    if (!readEffect(ctx, entry, now)) {
        if (!ctx.b2) {
            ctx.b2 = true;
            api.startThink(ctx, 0.03);
        }
    } else if (entries.length === 1) {
        ctx.b2 = false;
        api.startThink(ctx, 0.10);
    }
}

export function updateEffects(ctx: SlotDriverCtx, now: number): number {
    ctx.b2 = false;
    const entries = ctx.jobs as Effect[] | undefined;
    if (!entries) return -1;
    for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        if (!readEffect(ctx, entry, now)) entries.splice(i, 1);
    }
    return entries.length > 0 ? 0.10 : -1;
}

export function forgetEffects(ctx: SlotDriverCtx, api: OmgArbiterApi): void {
    ctx.jobs = undefined;
    ctx.b1 = false;
    ctx.b2 = false;
    ctx.f0 = 0;
    api.startThink(ctx, -1);
}

export function takeEffect(ctx: SlotDriverCtx, victim: CDOTA_BaseNPC, now: number): Effect | undefined {
    const entries = ctx.jobs as Effect[] | undefined;
    if (!entries) return undefined;
    for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        if (entry.unit !== victim) continue;
        entries.splice(i, 1);
        const live = readEffect(ctx, entry, now);
        if (!live && (entry.seen < 0 || now - entry.seen > 0.15 || victim.IsAlive())) return undefined;
        if (entry.expires <= now + 0.05 || entry.spell.IsNull()) return undefined;
        return entry;
    }
    return undefined;
}

/** A transfer is one hop. Never overwrite another source or promote a stack
 * into an immediate detonation. The recipient still applies resistance. */
export function moveEffect(
    ctx: SlotDriverCtx, source: Effect, dest: CDOTA_BaseNPC, duration: number, stacks?: number,
): boolean {
    if (duration <= 0.05 || source.spell.IsNull() || dest.IsNull() || !dest.IsAlive() || dest.IsDebuffImmune() ||
        dest.IsOutOfGame() || dest.IsInvulnerable() || dest.IsBuilding() || dest.HasModifier(source.name)) return false;
    ctx.b1 = true;
    const applied = dest.AddNewModifier(ctx.owner, source.spell, source.name, { duration });
    ctx.b1 = false;
    if (!applied || applied.IsNull() || applied.GetCaster() !== ctx.owner) return false;
    if (stacks !== undefined) applied.SetStackCount(stacks);
    return true;
}
