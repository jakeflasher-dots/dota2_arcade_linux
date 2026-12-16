import { HealCredit } from "../../shared/health_credit";
import type { CombatRuntimeHost } from "../../core/combat_runtime_host";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports)
 * 9 Curated O(1) Event-Driven Passive Commander Innates (`units/abilities/ot_curated_innates.lua`, `0 Hz` polling):
 *  1. `ot_innate_overheat_detonation` (`过热爆裂`) — Per-victim spell damage accumulator -> AoE magical detonation
 *  2. `ot_innate_battle_crescendo` (`连斩震击`) — Every Nth attack -> physical shockwave cleave + ministun
 *  3. `ot_innate_iron_retaliation` (`承伤震击`) — Damage taken threshold -> max-HP physical shockwave + MS/AS slow
 *  4. `ot_innate_spellblade_surge` (`魔刃溅射`) — Active spell cast primes next attack -> primary-stat magical splash + armor shred
 *  5. `ot_innate_ricochet_barrage` (`弹射齐射`) — Every Nth attack -> non-proc physical ricochet projectiles to nearby enemies
 *  6. `ot_innate_pack_resonance` (`群攻破甲`) — Shared owner + summon/illusion/clone per-target hit counter -> primary-stat physical burst + armor shred
 *  7. `ot_innate_execution_mark` (`残血处决`) — Low-HP attack applies +incoming-damage mark; kills shave basic ability cooldowns
 *  8. `ot_innate_vanguard_disruption` (`破阵内爆`) — Spell hits stack armor/MR shred; max stacks detonate in primary-stat magical implosion
 *  9. `ot_innate_solar_pulse` (`圣光脉冲`) — Active spell cast heals nearby allies & damages nearby enemies for % max HP
 */

import { BaseAbility, BaseModifier, registerAbility, registerModifier } from "../../lib/dota_ts_adapter";
import * as Tw from "../../items/ot_timewarped_common";
import { INNATE_VFX_THEMES, type InnateVfxTheme } from "../../shared/innate_vfx_generated";

const MOD_FILE = "units/abilities/ot_curated_innates.lua";

interface RoundResettableMod extends CDOTA_Buff {
    resetRoundCombatState(): void;
}

interface PackResonanceHost extends CDOTA_Buff {
    handlePackHit(target: CDOTA_BaseNPC | undefined): void;
}

interface LazyPrecacheQueue {
    EnqueueExtraPrecacheByKey(key: string, priority?: boolean): void;
}

interface CuratedInnatesServerState {
    activeMods: Record<number, RoundResettableMod | undefined>;
    packHosts: Record<number, PackResonanceHost | undefined>;
    nextRegId: number;
}

function createServerState(): CuratedInnatesServerState {
    return {
        activeMods: {},
        packHosts: {},
        nextRegId: 1,
    };
}

const gCur = globalThis as unknown as { __otCuratedInnatesState?: CuratedInnatesServerState };
const S: CuratedInnatesServerState = Tw.IS_SRV
    ? (gCur.__otCuratedInnatesState ??= createServerState())
    : createServerState();

function registerResettableMod(mod: RoundResettableMod): number {
    if (!Tw.IS_SRV) return 0;
    const id = S.nextRegId;
    S.nextRegId += 1;
    S.activeMods[id] = mod;
    return id;
}

function unregisterResettableMod(id: number): void {
    if (!Tw.IS_SRV || id <= 0) return;
    S.activeMods[id] = undefined;
    S.packHosts[id] = undefined;
}

function refreshInnateOnUpgrade(ab: CDOTABaseAbility, modName: string): void {
    if (!Tw.IS_SRV) return;
    const c = ab.GetCaster();
    if (c === undefined || c.IsNull()) return;
    const mod = c.FindModifierByName(modName);
    if (mod !== undefined && !mod.IsNull()) {
        mod.ForceRefresh();
    }
}

if (Tw.IS_SRV) {
    Tw.registerRoundBoundaryHook("ot_curated_innates", (_isStarting: boolean) => {
        M.enemyScratchDepth = 0;
        for (const [id, mod] of pairs(S.activeMods)) {
            if (mod === undefined || mod.IsNull()) {
                S.activeMods[id] = undefined;
                S.packHosts[id] = undefined;
            } else {
                mod.resetRoundCombatState();
            }
        }
    });
}

/** Consolidated module state (`1` LuaJIT upvalue across all 9 innates & modifiers). */
const M = {
    enemyScratchPool: [[], [], [], []] as CDOTA_BaseNPC[][],
    enemyScratchDepth: 0,
    ironSlowFuncs: undefined as ModifierFunction[] | undefined,
    armorRedFuncs: undefined as ModifierFunction[] | undefined,
    execMarkFuncs: undefined as ModifierFunction[] | undefined,
    vanguardDebuffFuncs: undefined as ModifierFunction[] | undefined,
    emptyTheme: {
        ambient: "",
        groundLoop: "",
        groundLoopCps: [],
        burst: "",
        burstTargetCps: [],
        splash: "",
        splashPosCps: [],
        splashRadiusCp: 0,
        allyBurst: "",
        allyBurstTargetCps: [],
        projectile: "",
        sound: "",
        texture: "",
    } as InnateVfxTheme,
};

function borrowEnemyScratch(): CDOTA_BaseNPC[] {
    const d = M.enemyScratchDepth;
    M.enemyScratchDepth = d + 1;
    if (d < M.enemyScratchPool.length) {
        return M.enemyScratchPool[d];
    }
    return [];
}

function releaseEnemyScratch(): void {
    if (M.enemyScratchDepth > 0) {
        M.enemyScratchDepth -= 1;
        if (M.enemyScratchDepth < M.enemyScratchPool.length) {
            M.enemyScratchPool[M.enemyScratchDepth].length = 0;
        }
    }
}

function genuineOwnerSpell(p: CDOTA_BaseNPC | undefined, event: ModifierAbilityEvent & { otSynthetic?: boolean }): boolean {
    if (
        event.otSynthetic ||
        p === undefined ||
        p.IsNull() ||
        !p.IsAlive() ||
        p.PassivesDisabled() ||
        event.unit !== p ||
        p.IsIllusion() ||
        Tw.hasEntFlag(p, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP)
    ) {
        return false;
    }
    const ab = event.ability;
    return (
        ab !== undefined &&
        !ab.IsNull() &&
        ab.GetCaster() === p &&
        ab.GetLevel() > 0 &&
        !ab.IsItem() &&
        !ab.IsPassive() &&
        !ab.IsToggle() &&
        Tw.SKIP_CAST_ABS[ab.GetAbilityName()] !== true
    );
}

function isPrimaryCarrier(p: CDOTA_BaseNPC | undefined): p is CDOTA_BaseNPC {
    return (
        p !== undefined &&
        !p.IsNull() &&
        p.IsAlive() &&
        !p.PassivesDisabled() &&
        !Tw.isWeakIllusion(p) &&
        !Tw.hasEntFlag(p, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP)
    );
}

function isNonCloneMainBody(p: CDOTA_BaseNPC | undefined): p is CDOTA_BaseNPC {
    if (
        p === undefined ||
        p.IsNull() ||
        p.IsIllusion() ||
        Tw.hasEntFlag(p, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP)
    ) {
        return false;
    }
    if (typeof p.IsClone === "function" && p.IsClone()) return false;
    if (typeof p.IsTempestDouble === "function" && p.IsTempestDouble()) return false;
    return true;
}

function isValidEnemyVictim(caster: CDOTA_BaseNPC, target: CDOTA_BaseNPC | undefined, requireAlive: boolean): target is CDOTA_BaseNPC {
    if (
        target === undefined ||
        target.IsNull() ||
        target.GetTeamNumber() === caster.GetTeamNumber() ||
        target.IsBuilding() ||
        target.IsOther() ||
        target.IsInvulnerable() ||
        target.IsOutOfGame() ||
        Tw.hasEntFlag(target, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP)
    ) {
        return false;
    }
    return !requireAlive || target.IsAlive();
}

/** `@both`: O(1) per-innate, per-unit VFX theme lookup from `innate_assignments.toml`. */
function resolveInnateVfx(innateId: string, unit: CDOTA_BaseNPC | undefined): InnateVfxTheme {
    const tbl = INNATE_VFX_THEMES[innateId];
    if (tbl === undefined) return M.emptyTheme;
    if (unit === undefined || unit.IsNull()) return tbl.default;
    return tbl.byUnit[unit.GetUnitName()] ?? tbl.default;
}

function enqueueInnatePrecache(unit: CDOTA_BaseNPC | undefined, innateId: string): void {
    if (!Tw.IS_SRV) return;
    const host = (globalThis as { __otCombatRuntimeHostBox?: { host?: CombatRuntimeHost } }).__otCombatRuntimeHostBox?.host;
    const pq = host?.getPrecacheQueue();
    if (pq === undefined) return;
    pq.EnqueueExtraPrecacheByKey(innateId, true);
    if (unit !== undefined && !unit.IsNull()) {
        const uName = unit.GetUnitName();
        if (uName.indexOf("npc_dota_hero_") === 0) {
            pq.EnqueueExtraPrecacheByKey(uName + "_innate", true);
        }
    }
}

/** Server-only O(1) themed innate impact: verified finite 1SHOT target burst, positional splash, and throttled sound. */
function playInnateImpactVfx(
    theme: InnateVfxTheme,
    target: CDOTA_BaseNPC | undefined,
    pos: Vector,
    radius: number,
    soundTarget: CDOTA_BaseNPC | undefined,
    soundIcd = 0.25,
): void {
    if (!Tw.IS_SRV) return;
    if (Tw.allowImpactFx(0)) {
        if (theme.burst !== "" && target !== undefined && !target.IsNull()) {
            const fx = ParticleManager.CreateParticle(theme.burst, ParticleAttachment.ABSORIGIN_FOLLOW, target);
            const cps = theme.burstTargetCps;
            for (let i = 0; i < cps.length; i++) {
                ParticleManager.SetParticleControlEnt(
                    fx,
                    cps[i],
                    target,
                    ParticleAttachment.POINT_FOLLOW,
                    "attach_hitloc",
                    pos,
                    true,
                );
            }
            ParticleManager.ReleaseParticleIndex(fx);
        }
        if (theme.splash !== "") {
            const fx = ParticleManager.CreateParticle(theme.splash, ParticleAttachment.WORLDORIGIN, undefined);
            ParticleManager.SetParticleControl(fx, 0, pos);
            const cps = theme.splashPosCps;
            for (let i = 0; i < cps.length; i++) {
                ParticleManager.SetParticleControl(fx, cps[i], pos);
            }
            if (theme.splashRadiusCp > 0) {
                ParticleManager.SetParticleControl(fx, theme.splashRadiusCp, Vector(radius, radius, radius));
            }
            ParticleManager.ReleaseParticleIndex(fx);
        }
    }
    if (theme.sound !== "" && soundTarget !== undefined && !soundTarget.IsNull()) {
        const hub = Tw.getItemEventHub();
        if (hub !== undefined) {
            hub.emitCombatSound(theme.sound, soundTarget, soundIcd, 2);
        }
    }
}

/** Server-only O(1) themed secondary ally burst (e.g. Solar Pulse ally heal). */
function playInnateAllyBurstFx(theme: InnateVfxTheme, ally: CDOTA_BaseNPC): void {
    if (!Tw.IS_SRV || theme.allyBurst === "" || ally.IsNull()) return;
    const fx = ParticleManager.CreateParticle(theme.allyBurst, ParticleAttachment.ABSORIGIN_FOLLOW, ally);
    const cps = theme.allyBurstTargetCps;
    if (cps.length > 0) {
        const pos = ally.GetAbsOrigin();
        for (let i = 0; i < cps.length; i++) {
            ParticleManager.SetParticleControlEnt(
                fx,
                cps[i],
                ally,
                ParticleAttachment.POINT_FOLLOW,
                "attach_hitloc",
                pos,
                true,
            );
        }
    }
    ParticleManager.ReleaseParticleIndex(fx);
}

function isOwnedPackMember(owner: CDOTA_BaseNPC, unit: CDOTA_BaseNPC): boolean {
    if (
        unit === owner ||
        unit.IsNull() ||
        !unit.IsAlive() ||
        unit.GetTeamNumber() !== owner.GetTeamNumber() ||
        unit.IsBuilding() ||
        unit.IsOther() ||
        Tw.hasEntFlag(
            unit,
            Tw.TwUnitFlag.OMG_PROXY |
                Tw.TwUnitFlag.COSMETIC_PROP |
                Tw.TwUnitFlag.STANDBY_OR_OUT_MASK,
        )
    ) {
        return false;
    }
    const sumOwner = Tw.getUnitSummonOwner(unit);
    if (sumOwner === owner) {
        return true;
    }
    if (sumOwner !== undefined && typeof sumOwner.IsBaseNPC === "function" && sumOwner.IsBaseNPC()) {
        return false;
    }
    const isClone =
        (typeof unit.IsClone === "function" && unit.IsClone()) ||
        (typeof unit.IsTempestDouble === "function" && unit.IsTempestDouble());
    const ownerPid = owner.GetPlayerOwnerID();
    if (isClone || unit.IsIllusion()) {
        if (ownerPid >= 0 && unit.GetPlayerOwnerID() === ownerPid) return true;
        return ownerPid < 0 && unit.GetUnitName() === owner.GetUnitName();
    }
    if (!unit.IsRealHero()) {
        return ownerPid >= 0 && unit.GetPlayerOwnerID() === ownerPid;
    }
    return false;
}

function isExecutionMarkAttacker(caster: CDOTA_BaseNPC, att: CDOTA_BaseNPC): boolean {
    if (att === caster) return true;
    if (att.GetTeamNumber() !== caster.GetTeamNumber()) return false;
    const sumOwner = Tw.getUnitSummonOwner(att);
    if (sumOwner === caster) return true;
    if (sumOwner !== undefined && typeof sumOwner.IsBaseNPC === "function" && sumOwner.IsBaseNPC()) {
        return false;
    }
    if (att.GetOwner() === caster) return true;
    const isClone =
        (typeof att.IsClone === "function" && att.IsClone()) ||
        (typeof att.IsTempestDouble === "function" && att.IsTempestDouble());
    const ownerPid = caster.GetPlayerOwnerID();
    if (isClone || att.IsIllusion() || Tw.hasEntFlag(att, Tw.TwUnitFlag.OMG_PROXY)) {
        if (ownerPid >= 0 && att.GetPlayerOwnerID() === ownerPid) return true;
        return ownerPid < 0 && att.GetUnitName() === caster.GetUnitName();
    }
    if (!att.IsRealHero()) {
        return ownerPid >= 0 && att.GetPlayerOwnerID() === ownerPid;
    }
    return false;
}

function findPackHostForMember(member: CDOTA_BaseNPC): PackResonanceHost | undefined {
    for (const [id, host] of pairs(S.packHosts)) {
        if (host === undefined || host.IsNull()) {
            S.packHosts[id] = undefined;
            continue;
        }
        const owner = host.GetParent();
        if (owner !== undefined && !owner.IsNull() && isOwnedPackMember(owner, member)) {
            return host;
        }
    }
    return undefined;
}

// ============================================================================
// Group A: Overheat Detonation, Battle Crescendo, Iron Retaliation (< 45 locals)
// ============================================================================

function registerCuratedInnatesGroupA(): void {
    // 1. `ot_innate_overheat_detonation` (`过热爆裂`)
    @registerAbility("ot_innate_overheat_detonation")
    class ot_innate_overheat_detonation extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_innate_overheat_detonation";
        }
        OnUpgrade(): void {
            refreshInnateOnUpgrade(this, this.GetIntrinsicModifierName());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_overheat_detonation")
    class modifier_ot_innate_overheat_detonation extends BaseModifier {
        private dmgThresh = 0;
        private aoeRadius = 0;
        private detDmg = 0;
        private regId = 0;
        private firing = false;
        private victimAccum: Record<number, number | undefined> = {};
        private victimRef: Record<number, CDOTA_BaseNPC | undefined> = {};
        private vfx?: InnateVfxTheme;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        IsPermanent(): boolean {
            return true;
        }
        RemoveOnDeath(): boolean {
            return false;
        }
        GetAttributes(): ModifierAttribute {
            return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
        }
        private cacheVals(): void {
            const ab = this.GetAbility();
            this.vfx = resolveInnateVfx("ot_innate_overheat_detonation", this.GetParent());
            this.dmgThresh = Tw.ivAllowZero(ab, "damage_threshold");
            this.aoeRadius = Tw.ivAllowZero(ab, "aoe_radius");
            this.detDmg = Tw.ivAllowZero(ab, "detonation_damage");
        }
        public rebindHubSubscriptions(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                Tw.isWeakIllusion(p) ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP)
            ) {
                return;
            }
            enqueueInnatePrecache(p, "ot_innate_overheat_detonation");
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.subscribeSource(p, "ON_TAKEDAMAGE", this, this.onDealDamage, true, true);
            }
        }
        public resetRoundCombatState(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.victimAccum = {};
            this.victimRef = {};
            this.firing = false;
        }
        OnCreated(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.regId = registerResettableMod(this);
            this.rebindHubSubscriptions();
        }
        OnRefresh(): void {
            this.rebindHubSubscriptions();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            unregisterResettableMod(this.regId);
            this.regId = 0;
            this.victimAccum = {};
            this.victimRef = {};
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.unsubscribeMod(this.GetParent(), this);
            }
        }
        private onDealDamage(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || this.firing || event === undefined || (event.damage ?? 0) <= 0) return;
            if (this.dmgThresh <= 0 || this.detDmg <= 0 || this.aoeRadius <= 0) return;
            const p = this.GetParent();
            if (!isPrimaryCarrier(p) || event.attacker !== p) return;
            const ab = this.GetAbility();
            if (ab === undefined || ab.IsNull()) return;
            const inf = event.inflictor;
            if (
                inf === undefined ||
                inf.IsNull() ||
                inf === ab ||
                inf.IsItem() ||
                event.damage_category === DamageCategory.ATTACK
            ) {
                return;
            }
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && hub.isReflectOrHpLoss(event.damage_flags)) return;
            const victim = event.unit;
            if (!isValidEnemyVictim(p, victim, false)) return;
            if (!Tw.isCarrierActiveForHubProc(p, victim)) return;

            const vIdx = Tw.uEntIdx(victim);
            if (vIdx < 0) return;
            const prevAcc = this.victimRef[vIdx] === victim ? (this.victimAccum[vIdx] ?? 0) : 0;
            this.victimRef[vIdx] = victim;
            const acc = prevAcc + (event.damage ?? 0);
            if (acc < this.dmgThresh) {
                this.victimAccum[vIdx] = acc;
                return;
            }
            const procs = math.min(4, math.floor(acc / this.dmgThresh));
            const rem = acc - procs * this.dmgThresh;
            this.victimAccum[vIdx] = rem < this.dmgThresh ? rem : 0;

            const pos = victim.GetAbsOrigin();
            const totalDmg = this.detDmg * procs;
            playInnateImpactVfx(
                this.vfx ?? resolveInnateVfx("ot_innate_overheat_detonation", p),
                victim,
                pos,
                this.aoeRadius,
                victim,
                0.25,
            );
            const scratch = borrowEnemyScratch();
            const enemies = Tw.queryEnemiesSpatialOrFind(
                p.GetTeamNumber(),
                pos,
                this.aoeRadius,
                scratch,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
            );
            this.firing = true;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (!isValidEnemyVictim(p, e, true) || e.IsMagicImmune()) continue;
                Tw.dealSpellAmpItemDamage(p, e, ab, totalDmg, DamageTypes.MAGICAL);
            }
            this.firing = false;
            releaseEnemyScratch();
        }
    }

    // 2. `ot_innate_battle_crescendo` (`连斩震击`)
    @registerAbility("ot_innate_battle_crescendo")
    class ot_innate_battle_crescendo extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_innate_battle_crescendo";
        }
        OnUpgrade(): void {
            refreshInnateOnUpgrade(this, this.GetIntrinsicModifierName());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_battle_crescendo")
    class modifier_ot_innate_battle_crescendo extends BaseModifier {
        private hitsReq = 1;
        private cleaveRad = 0;
        private atkDmgPct = 0;
        private ministunDur = 0;
        private icd = 0;
        private hitCount = 0;
        private nextProcAt = 0;
        private regId = 0;
        private vfx?: InnateVfxTheme;
        private tex?: string;

        IsHidden(): boolean {
            return this.GetStackCount() <= 0;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return false;
        }
        IsPermanent(): boolean {
            return true;
        }
        RemoveOnDeath(): boolean {
            return false;
        }
        GetAttributes(): ModifierAttribute {
            return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
        }
        GetTexture(): string {
            if (this.tex !== undefined) return this.tex;
            const p = this.GetParent();
            const raw = resolveInnateVfx("ot_innate_battle_crescendo", p).texture;
            const res = raw !== "" ? raw : "item_bfury";
            if (p !== undefined && !p.IsNull()) {
                this.tex = res;
            }
            return res;
        }
        private cacheVals(): void {
            const ab = this.GetAbility();
            this.vfx = resolveInnateVfx("ot_innate_battle_crescendo", this.GetParent());
            this.hitsReq = math.max(1, math.floor(Tw.ivAllowZero(ab, "hits_required")));
            this.cleaveRad = Tw.ivAllowZero(ab, "cleave_radius");
            this.atkDmgPct = Tw.ivAllowZero(ab, "attack_dmg_pct");
            this.ministunDur = Tw.ivAllowZero(ab, "ministun_duration");
            this.icd = Tw.ivAllowZero(ab, "icd");
        }
        public rebindHubSubscriptions(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                Tw.isWeakIllusion(p) ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP)
            ) {
                return;
            }
            enqueueInnatePrecache(p, "ot_innate_battle_crescendo");
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
            }
        }
        public resetRoundCombatState(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.hitCount = 0;
            this.nextProcAt = 0;
            this.SetStackCount(0);
        }
        OnCreated(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.regId = registerResettableMod(this);
            this.rebindHubSubscriptions();
        }
        OnRefresh(): void {
            this.rebindHubSubscriptions();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            unregisterResettableMod(this.regId);
            this.regId = 0;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.unsubscribeMod(this.GetParent(), this);
            }
        }
        private onAttackLanded(event: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || event === undefined) return;
            const p = this.GetParent();
            if (!isPrimaryCarrier(p) || event.attacker !== p) return;
            const target = event.target;
            if (!isValidEnemyVictim(p, target, false)) return;
            if (!Tw.isCarrierActiveForHubProc(p, target)) return;

            this.hitCount += 1;
            if (this.hitCount < this.hitsReq) {
                this.SetStackCount(this.hitCount);
                return;
            }
            const now = GameRules.GetGameTime();
            if (now < this.nextProcAt) {
                this.hitCount = math.max(0, this.hitsReq - 1);
                this.SetStackCount(this.hitCount);
                return;
            }
            this.hitCount = 0;
            this.SetStackCount(0);
            this.nextProcAt = now + this.icd;

            const ab = this.GetAbility();
            if (ab === undefined || ab.IsNull() || this.cleaveRad <= 0) return;
            const dmg = math.max(0, p.GetAverageTrueAttackDamage(target)) * (this.atkDmgPct * 0.01);
            const pos = target.GetAbsOrigin();
            playInnateImpactVfx(
                this.vfx ?? resolveInnateVfx("ot_innate_battle_crescendo", p),
                target,
                pos,
                this.cleaveRad,
                target,
                0.2,
            );
            const scratch = borrowEnemyScratch();
            const enemies = Tw.queryEnemiesSpatialOrFind(
                p.GetTeamNumber(),
                pos,
                this.cleaveRad,
                scratch,
                UnitTargetFlags.MAGIC_IMMUNE_ENEMIES,
                FindOrder.ANY,
            );
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (!isValidEnemyVictim(p, e, true)) continue;
                if (dmg > 0) {
                    Tw.dealNoSpellAmpItemDamage(p, e, ab, dmg, DamageTypes.PHYSICAL);
                }
                if (this.ministunDur > 0 && !e.IsNull() && e.IsAlive() && !e.IsMagicImmune()) {
                    const stunDur = Tw.scaleEnemyDebuffDur(p, e, this.ministunDur);
                    if (stunDur > 0.01) {
                        e.AddNewModifier(p, ab, "modifier_stunned", { duration: stunDur });
                    }
                }
            }
            releaseEnemyScratch();
        }
    }

    // 3. `ot_innate_iron_retaliation` (`承伤震击`)
    @registerAbility("ot_innate_iron_retaliation")
    class ot_innate_iron_retaliation extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_innate_iron_retaliation";
        }
        OnUpgrade(): void {
            refreshInnateOnUpgrade(this, this.GetIntrinsicModifierName());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_iron_retaliation")
    class modifier_ot_innate_iron_retaliation extends BaseModifier {
        private hpThreshPct = 0;
        private shockRad = 0;
        private maxHpDmgPct = 0;
        private slowDur = 0;
        private icd = 0;
        private dmgAccum = 0;
        private nextProcAt = 0;
        private regId = 0;
        private vfx?: InnateVfxTheme;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        IsPermanent(): boolean {
            return true;
        }
        RemoveOnDeath(): boolean {
            return false;
        }
        GetAttributes(): ModifierAttribute {
            return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
        }
        private cacheVals(): void {
            const ab = this.GetAbility();
            this.vfx = resolveInnateVfx("ot_innate_iron_retaliation", this.GetParent());
            this.hpThreshPct = Tw.ivAllowZero(ab, "hp_threshold_pct");
            this.shockRad = Tw.ivAllowZero(ab, "shock_radius");
            this.maxHpDmgPct = Tw.ivAllowZero(ab, "max_hp_dmg_pct");
            this.slowDur = Tw.ivAllowZero(ab, "slow_duration");
            this.icd = Tw.ivAllowZero(ab, "icd");
        }
        public rebindHubSubscriptions(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                Tw.isWeakIllusion(p) ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP)
            ) {
                return;
            }
            enqueueInnatePrecache(p, "ot_innate_iron_retaliation");
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onOwnerDamaged, true);
            }
        }
        public resetRoundCombatState(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.dmgAccum = 0;
            this.nextProcAt = 0;
        }
        OnCreated(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.regId = registerResettableMod(this);
            this.rebindHubSubscriptions();
        }
        OnRefresh(): void {
            this.rebindHubSubscriptions();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            unregisterResettableMod(this.regId);
            this.regId = 0;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.unsubscribeMod(this.GetParent(), this);
            }
        }
        private onOwnerDamaged(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || event === undefined || (event.damage ?? 0) <= 0) return;
            if (this.hpThreshPct <= 0 || this.shockRad <= 0) return;
            const p = this.GetParent();
            if (!isPrimaryCarrier(p) || event.unit !== p) return;
            // Require hostile attacker so self-damage (e.g. Centaur Double Edge) never feeds retaliation.
            const att = event.attacker;
            if (att === undefined || att.IsNull() || att.GetTeamNumber() === p.GetTeamNumber()) return;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && (hub.isReflectOrHpLoss(event.damage_flags) || !hub.isUnitInActiveCombat(p))) {
                return;
            }
            const maxHp = math.max(1, p.GetMaxHealth());
            const thresh = maxHp * (this.hpThreshPct * 0.01);
            if (thresh <= 0) return;
            this.dmgAccum += event.damage ?? 0;
            if (this.dmgAccum < thresh) return;

            const now = GameRules.GetGameTime();
            if (now < this.nextProcAt) {
                this.dmgAccum = math.min(this.dmgAccum, thresh);
                return;
            }
            this.dmgAccum = math.min(thresh * 0.5, math.max(0, this.dmgAccum - thresh));
            this.nextProcAt = now + this.icd;

            const ab = this.GetAbility();
            if (ab === undefined || ab.IsNull()) return;
            const dmg = maxHp * (this.maxHpDmgPct * 0.01);
            const pos = p.GetAbsOrigin();
            playInnateImpactVfx(
                this.vfx ?? resolveInnateVfx("ot_innate_iron_retaliation", p),
                p,
                pos,
                this.shockRad,
                p,
                0.25,
            );
            const scratch = borrowEnemyScratch();
            const enemies = Tw.queryEnemiesSpatialOrFind(
                p.GetTeamNumber(),
                pos,
                this.shockRad,
                scratch,
                UnitTargetFlags.MAGIC_IMMUNE_ENEMIES,
                FindOrder.ANY,
            );
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (!isValidEnemyVictim(p, e, true)) continue;
                if (dmg > 0) {
                    Tw.dealNoSpellAmpItemDamage(p, e, ab, dmg, DamageTypes.PHYSICAL);
                }
                if (this.slowDur > 0 && !e.IsNull() && e.IsAlive() && !e.IsMagicImmune()) {
                    const dur = Tw.scaleEnemyDebuffDur(p, e, this.slowDur);
                    if (dur > 0.05) {
                        e.AddNewModifier(p, ab, "modifier_ot_innate_iron_retaliation_slow", { duration: dur });
                    }
                }
            }
            releaseEnemyScratch();
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_iron_retaliation_slow")
    class modifier_ot_innate_iron_retaliation_slow extends BaseModifier {
        private msSlow = 0;
        private asSlow = 0;
        private tex?: string;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            if (this.tex !== undefined) return this.tex;
            const c = this.GetCaster();
            const raw = resolveInnateVfx("ot_innate_iron_retaliation", c).texture;
            const res = raw !== "" ? raw : "item_blade_mail";
            if (c !== undefined && !c.IsNull()) {
                this.tex = res;
            }
            return res;
        }
        private cacheVals(): void {
            const ab = this.GetAbility();
            this.msSlow = math.abs(Tw.ivAllowZero(ab, "slow_move_pct"));
            this.asSlow = math.abs(Tw.ivAllowZero(ab, "slow_attack"));
        }
        OnCreated(): void {
            this.cacheVals();
        }
        OnRefresh(): void {
            this.cacheVals();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.ironSlowFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
            ]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.msSlow;
        }
        GetModifierAttackSpeedBonus_Constant(): number {
            return -this.asSlow;
        }
    }
}

// ============================================================================
// Group B: Spellblade Surge, Ricochet Barrage, Pack Resonance (< 50 locals)
// ============================================================================

function registerCuratedInnatesGroupB(): void {
    // 4. `ot_innate_spellblade_surge` (`魔刃溅射`)
    @registerAbility("ot_innate_spellblade_surge")
    class ot_innate_spellblade_surge extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_innate_spellblade_surge";
        }
        OnUpgrade(): void {
            refreshInnateOnUpgrade(this, this.GetIntrinsicModifierName());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_spellblade_surge")
    class modifier_ot_innate_spellblade_surge extends BaseModifier {
        private buffDur = 0;
        private splashRad = 0;
        private statDmgPct = 0;
        private debuffDur = 0;
        private icd = 0;
        private nextProcAt = 0;
        private regId = 0;
        private vfx?: InnateVfxTheme;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        IsPermanent(): boolean {
            return true;
        }
        RemoveOnDeath(): boolean {
            return false;
        }
        GetAttributes(): ModifierAttribute {
            return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
        }
        private cacheVals(): void {
            const ab = this.GetAbility();
            this.vfx = resolveInnateVfx("ot_innate_spellblade_surge", this.GetParent());
            this.buffDur = Tw.ivAllowZero(ab, "buff_duration");
            this.splashRad = Tw.ivAllowZero(ab, "splash_radius");
            this.statDmgPct = Tw.ivAllowZero(ab, "stat_dmg_pct");
            this.debuffDur = Tw.ivAllowZero(ab, "debuff_duration");
            this.icd = Tw.ivAllowZero(ab, "icd");
        }
        public rebindHubSubscriptions(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                Tw.isWeakIllusion(p) ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP)
            ) {
                return;
            }
            enqueueInnatePrecache(p, "ot_innate_spellblade_surge");
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onOwnerCast, true);
                hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onOwnerAttack, true);
            }
        }
        public resetRoundCombatState(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.nextProcAt = 0;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                p.RemoveModifierByName("modifier_ot_innate_spellblade_surge_buff");
            }
        }
        OnCreated(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.regId = registerResettableMod(this);
            this.rebindHubSubscriptions();
        }
        OnRefresh(): void {
            this.rebindHubSubscriptions();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            unregisterResettableMod(this.regId);
            this.regId = 0;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.unsubscribeMod(p, this);
            }
            if (p !== undefined && !p.IsNull()) {
                p.RemoveModifierByName("modifier_ot_innate_spellblade_surge_buff");
            }
        }
        private onOwnerCast(event: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || event === undefined || this.buffDur <= 0) return;
            const p = this.GetParent();
            if (!genuineOwnerSpell(p, event)) return;
            if (!Tw.isCarrierActiveForHubProc(p)) return;
            if (GameRules.GetGameTime() < this.nextProcAt) return;
            const ab = this.GetAbility();
            if (ab === undefined || ab.IsNull()) return;
            p.AddNewModifier(p, ab, "modifier_ot_innate_spellblade_surge_buff", { duration: this.buffDur });
        }
        private onOwnerAttack(event: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || event === undefined) return;
            const p = this.GetParent();
            if (!isPrimaryCarrier(p) || event.attacker !== p) return;
            const target = event.target;
            if (!isValidEnemyVictim(p, target, false)) return;
            if (!Tw.isCarrierActiveForHubProc(p, target)) return;
            const buff = p.FindModifierByName("modifier_ot_innate_spellblade_surge_buff");
            if (buff === undefined || buff.IsNull()) return;
            buff.Destroy();
            this.nextProcAt = GameRules.GetGameTime() + this.icd;

            const ab = this.GetAbility();
            if (ab === undefined || ab.IsNull() || this.splashRad <= 0) return;
            const dmg = Tw.resolveCarrierPrimaryStat(p) * (this.statDmgPct * 0.01);
            const pos = target.GetAbsOrigin();
            playInnateImpactVfx(
                this.vfx ?? resolveInnateVfx("ot_innate_spellblade_surge", p),
                target,
                pos,
                this.splashRad,
                target,
                0.2,
            );
            const scratch = borrowEnemyScratch();
            const enemies = Tw.queryEnemiesSpatialOrFind(
                p.GetTeamNumber(),
                pos,
                this.splashRad,
                scratch,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
            );
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (!isValidEnemyVictim(p, e, true) || e.IsMagicImmune()) continue;
                if (dmg > 0) {
                    Tw.dealSpellAmpItemDamage(p, e, ab, dmg, DamageTypes.MAGICAL);
                }
                if (this.debuffDur > 0 && !e.IsNull() && e.IsAlive() && !e.IsMagicImmune()) {
                    const dur = Tw.scaleEnemyDebuffDur(p, e, this.debuffDur);
                    if (dur > 0.05) {
                        e.AddNewModifier(p, ab, "modifier_ot_innate_spellblade_surge_debuff", { duration: dur });
                    }
                }
            }
            releaseEnemyScratch();
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_spellblade_surge_buff")
    class modifier_ot_innate_spellblade_surge_buff extends BaseModifier {
        private ambientFx?: string;
        private tex?: string;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            if (this.tex !== undefined) return this.tex;
            const p = this.GetParent();
            const raw = resolveInnateVfx("ot_innate_spellblade_surge", p).texture;
            const res = raw !== "" ? raw : "item_witch_blade";
            if (p !== undefined && !p.IsNull()) {
                this.tex = res;
            }
            return res;
        }
        GetEffectName(): string {
            // `@both`: only memoize once GetParent() is valid so an early null Client VM probe never locks default.
            if (this.ambientFx !== undefined) return this.ambientFx;
            const p = this.GetParent();
            const fx = resolveInnateVfx("ot_innate_spellblade_surge", p).ambient;
            if (p !== undefined && !p.IsNull()) {
                this.ambientFx = fx;
            }
            return fx;
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_spellblade_surge_debuff")
    class modifier_ot_innate_spellblade_surge_debuff extends BaseModifier {
        private armorRed = 0;
        private tex?: string;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            if (this.tex !== undefined) return this.tex;
            const c = this.GetCaster();
            const raw = resolveInnateVfx("ot_innate_spellblade_surge", c).texture;
            const res = raw !== "" ? raw : "item_witch_blade";
            if (c !== undefined && !c.IsNull()) {
                this.tex = res;
            }
            return res;
        }
        private cacheVals(): void {
            this.armorRed = math.abs(Tw.ivAllowZero(this.GetAbility(), "armor_reduction"));
        }
        OnCreated(): void {
            this.cacheVals();
        }
        OnRefresh(): void {
            this.cacheVals();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.armorRedFuncs ??= [ModifierFunction.PHYSICAL_ARMOR_BONUS]);
        }
        GetModifierPhysicalArmorBonus(): number {
            return -this.armorRed;
        }
    }

    // 5. `ot_innate_ricochet_barrage` (`弹射齐射`)
    @registerAbility("ot_innate_ricochet_barrage")
    class ot_innate_ricochet_barrage extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_innate_ricochet_barrage";
        }
        OnUpgrade(): void {
            refreshInnateOnUpgrade(this, this.GetIntrinsicModifierName());
        }
        OnProjectileHit_ExtraData(
            target: CDOTA_BaseNPC | undefined,
            _location: Vector,
            extraData: { dmg?: number | string } | undefined,
        ): boolean {
            if (!Tw.IS_SRV || target === undefined || target.IsNull() || !target.IsAlive()) {
                return true;
            }
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return true;
            if (!Tw.isCarrierActiveForHubProc(caster, target)) return true;
            const rawDmg = extraData !== undefined ? extraData.dmg : undefined;
            const dmg = typeof rawDmg === "number" ? rawDmg : typeof rawDmg === "string" ? (tonumber(rawDmg) ?? 0) : 0;
            if (dmg > 0) {
                Tw.dealNoSpellAmpItemDamage(caster, target, this, dmg, DamageTypes.PHYSICAL);
            }
            return true;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_ricochet_barrage")
    class modifier_ot_innate_ricochet_barrage extends BaseModifier {
        private hitsReq = 1;
        private bounceRad = 0;
        private maxTargets = 0;
        private bounceDmgPct = 0;
        private hitCount = 0;
        private regId = 0;
        private vfx?: InnateVfxTheme;
        private tex?: string;

        IsHidden(): boolean {
            return this.GetStackCount() <= 0;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return false;
        }
        IsPermanent(): boolean {
            return true;
        }
        RemoveOnDeath(): boolean {
            return false;
        }
        GetAttributes(): ModifierAttribute {
            return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
        }
        GetTexture(): string {
            if (this.tex !== undefined) return this.tex;
            const p = this.GetParent();
            const raw = resolveInnateVfx("ot_innate_ricochet_barrage", p).texture;
            const res = raw !== "" ? raw : "item_hurricane_pike";
            if (p !== undefined && !p.IsNull()) {
                this.tex = res;
            }
            return res;
        }
        private cacheVals(): void {
            const ab = this.GetAbility();
            this.vfx = resolveInnateVfx("ot_innate_ricochet_barrage", this.GetParent());
            this.hitsReq = math.max(1, math.floor(Tw.ivAllowZero(ab, "hits_required")));
            this.bounceRad = Tw.ivAllowZero(ab, "bounce_radius");
            this.maxTargets = math.max(0, math.floor(Tw.ivAllowZero(ab, "max_targets")));
            this.bounceDmgPct = Tw.ivAllowZero(ab, "bounce_dmg_pct");
        }
        public rebindHubSubscriptions(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                Tw.isWeakIllusion(p) ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP)
            ) {
                return;
            }
            enqueueInnatePrecache(p, "ot_innate_ricochet_barrage");
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
            }
        }
        public resetRoundCombatState(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.hitCount = 0;
            this.SetStackCount(0);
        }
        OnCreated(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.regId = registerResettableMod(this);
            this.rebindHubSubscriptions();
        }
        OnRefresh(): void {
            this.rebindHubSubscriptions();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            unregisterResettableMod(this.regId);
            this.regId = 0;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.unsubscribeMod(this.GetParent(), this);
            }
        }
        private onAttackLanded(event: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || event === undefined) return;
            const p = this.GetParent();
            if (!isPrimaryCarrier(p) || event.attacker !== p) return;
            const target = event.target;
            if (!isValidEnemyVictim(p, target, false)) return;
            if (!Tw.isCarrierActiveForHubProc(p, target)) return;

            this.hitCount += 1;
            if (this.hitCount < this.hitsReq) {
                this.SetStackCount(this.hitCount);
                return;
            }

            const ab = this.GetAbility();
            if (ab === undefined || ab.IsNull() || this.bounceRad <= 0 || this.maxTargets <= 0 || this.bounceDmgPct <= 0) {
                this.hitCount = 0;
                this.SetStackCount(0);
                return;
            }
            const rawAtk =
                (event.original_damage ?? 0) > 0
                    ? event.original_damage
                    : (event.damage ?? 0) > 0
                      ? event.damage
                      : p.GetAverageTrueAttackDamage(target);
            const bounceDmg = math.max(0, rawAtk) * (this.bounceDmgPct * 0.01);
            if (bounceDmg <= 0) {
                this.hitCount = 0;
                this.SetStackCount(0);
                return;
            }

            const theme = this.vfx ?? resolveInnateVfx("ot_innate_ricochet_barrage", p);
            let projFx = theme.projectile;
            if (projFx === "__hero_ranged__") {
                const nativeProj = typeof p.GetRangedProjectileName === "function" ? p.GetRangedProjectileName() : "";
                projFx =
                    nativeProj !== ""
                        ? nativeProj
                        : (INNATE_VFX_THEMES["ot_innate_ricochet_barrage"]?.default.projectile ?? "");
            }

            const srcPos = target.GetAbsOrigin();
            const srcLoc = Vector(srcPos.x, srcPos.y, srcPos.z + 48);
            const scratch = borrowEnemyScratch();
            const enemies = Tw.queryEnemiesSpatialOrFind(
                p.GetTeamNumber(),
                srcPos,
                this.bounceRad,
                scratch,
                UnitTargetFlags.MAGIC_IMMUNE_ENEMIES,
                FindOrder.CLOSEST,
            );
            let sent = 0;
            for (let i = 0; i < enemies.length && sent < this.maxTargets; i++) {
                const e = enemies[i];
                if (e === target || !isValidEnemyVictim(p, e, true)) continue;
                ProjectileManager.CreateTrackingProjectile({
                    Target: e,
                    Source: target,
                    vSourceLoc: srcLoc,
                    Ability: ab,
                    EffectName: projFx,
                    iMoveSpeed: 1500,
                    bDodgeable: false,
                    bProvidesVision: false,
                    ExtraData: { dmg: bounceDmg },
                });
                sent += 1;
            }
            releaseEnemyScratch();

            if (sent > 0) {
                this.hitCount = 0;
                this.SetStackCount(0);
                if (theme.sound !== "") {
                    const hub = Tw.getItemEventHub();
                    if (hub !== undefined) {
                        hub.emitCombatSound(theme.sound, target, 0.15, 2);
                    }
                }
            } else {
                // Hold charge at hitsReq - 1 on solo targets so the next multi-target hit fires immediately.
                this.hitCount = math.max(0, this.hitsReq - 1);
                this.SetStackCount(this.hitCount);
            }
        }
    }

    // 6. `ot_innate_pack_resonance` (`群攻破甲`)
    @registerAbility("ot_innate_pack_resonance")
    class ot_innate_pack_resonance extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_innate_pack_resonance";
        }
        OnUpgrade(): void {
            refreshInnateOnUpgrade(this, this.GetIntrinsicModifierName());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_pack_resonance")
    class modifier_ot_innate_pack_resonance extends BaseModifier {
        private hitsReq = 1;
        private burstRad = 0;
        private statDmgPct = 0;
        private debuffDur = 0;
        private targetIcd = 0;
        private isPrimary = false;
        private regId = 0;
        private targetHits: Record<number, number | undefined> = {};
        private targetIcdUntil: Record<number, number | undefined> = {};
        private targetRef: Record<number, CDOTA_BaseNPC | undefined> = {};
        private cachedHost: PackResonanceHost | undefined;
        private vfx?: InnateVfxTheme;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        IsPermanent(): boolean {
            return true;
        }
        RemoveOnDeath(): boolean {
            return false;
        }
        GetAttributes(): ModifierAttribute {
            return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
        }
        IsAura(): boolean {
            return Tw.IS_SRV ? this.isPrimary : false;
        }
        GetModifierAura(): string {
            return "modifier_ot_innate_pack_resonance_ally";
        }
        GetAuraRadius(): number {
            return this.isPrimary ? 6500 : 0;
        }
        GetAuraDuration(): number {
            return 0.1;
        }
        GetAuraSearchTeam(): UnitTargetTeam {
            return UnitTargetTeam.FRIENDLY;
        }
        GetAuraSearchType(): UnitTargetType {
            return UnitTargetType.HERO + UnitTargetType.BASIC;
        }
        GetAuraEntityReject(target: CDOTA_BaseNPC): boolean {
            if (!Tw.IS_SRV || !this.isPrimary) return true;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !p.IsAlive() || p.PassivesDisabled()) return true;
            if (target === undefined || target.IsNull() || target === p || !target.IsAlive()) return true;
            if (target.HasModifier("modifier_ot_innate_pack_resonance")) return true;
            return !isOwnedPackMember(p, target);
        }
        private cacheVals(): void {
            const ab = this.GetAbility();
            this.vfx = resolveInnateVfx("ot_innate_pack_resonance", this.GetParent());
            this.hitsReq = math.max(1, math.floor(Tw.ivAllowZero(ab, "hits_required")));
            this.burstRad = Tw.ivAllowZero(ab, "burst_radius");
            this.statDmgPct = Tw.ivAllowZero(ab, "stat_dmg_pct");
            this.debuffDur = Tw.ivAllowZero(ab, "debuff_duration");
            this.targetIcd = Tw.ivAllowZero(ab, "target_icd");
        }
        public rebindHubSubscriptions(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.cachedHost = undefined;
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP)
            ) {
                this.isPrimary = false;
                if (this.regId > 0) S.packHosts[this.regId] = undefined;
                return;
            }
            this.isPrimary = isNonCloneMainBody(p);
            if (this.regId > 0) {
                S.packHosts[this.regId] = this.isPrimary ? this : undefined;
            }
            if (this.isPrimary) {
                enqueueInnatePrecache(p, "ot_innate_pack_resonance");
            }
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                if (this.isPrimary) {
                    hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onOwnerAttack, true);
                } else {
                    this.cachedHost = findPackHostForMember(p);
                    hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onCloneOrIllusionAttack, true);
                }
            }
        }
        public resetRoundCombatState(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.targetHits = {};
            this.targetIcdUntil = {};
            this.targetRef = {};
            this.cachedHost = undefined;
        }
        OnCreated(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.regId = registerResettableMod(this);
            this.rebindHubSubscriptions();
        }
        OnRefresh(): void {
            this.rebindHubSubscriptions();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            unregisterResettableMod(this.regId);
            this.regId = 0;
            this.targetHits = {};
            this.targetIcdUntil = {};
            this.targetRef = {};
            this.cachedHost = undefined;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.unsubscribeMod(this.GetParent(), this);
            }
        }
        private onOwnerAttack(event: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || event === undefined) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || event.attacker !== p) return;
            this.handlePackHit(event.target);
        }
        private onCloneOrIllusionAttack(event: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || event === undefined) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !p.IsAlive() || event.attacker !== p) return;
            let host = this.cachedHost;
            if (host === undefined || host.IsNull()) {
                host = findPackHostForMember(p);
                this.cachedHost = host;
            }
            if (host !== undefined && !host.IsNull()) {
                host.handlePackHit(event.target);
            }
        }
        public handlePackHit(target: CDOTA_BaseNPC | undefined): void {
            if (!Tw.IS_SRV || !this.isPrimary) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !p.IsAlive() || p.PassivesDisabled()) return;
            if (!isValidEnemyVictim(p, target, false)) return;
            if (!Tw.isCarrierActiveForHubProc(p, target)) return;

            const tIdx = Tw.uEntIdx(target);
            if (tIdx < 0) return;
            if (this.targetRef[tIdx] !== target) {
                this.targetRef[tIdx] = target;
                this.targetHits[tIdx] = 0;
                this.targetIcdUntil[tIdx] = -10;
            }
            const now = GameRules.GetGameTime();
            if (now < (this.targetIcdUntil[tIdx] ?? -10)) return;

            const next = (this.targetHits[tIdx] ?? 0) + 1;
            if (next < this.hitsReq) {
                this.targetHits[tIdx] = next;
                return;
            }
            this.targetHits[tIdx] = 0;
            this.targetIcdUntil[tIdx] = now + this.targetIcd;

            const ab = this.GetAbility();
            if (ab === undefined || ab.IsNull() || this.burstRad <= 0) return;
            const dmg = Tw.resolveCarrierPrimaryStat(p) * (this.statDmgPct * 0.01);
            const pos = target.GetAbsOrigin();
            playInnateImpactVfx(
                this.vfx ?? resolveInnateVfx("ot_innate_pack_resonance", p),
                target,
                pos,
                this.burstRad,
                target,
                0.2,
            );
            const scratch = borrowEnemyScratch();
            const enemies = Tw.queryEnemiesSpatialOrFind(
                p.GetTeamNumber(),
                pos,
                this.burstRad,
                scratch,
                UnitTargetFlags.MAGIC_IMMUNE_ENEMIES,
                FindOrder.ANY,
            );
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (!isValidEnemyVictim(p, e, true)) continue;
                if (dmg > 0) {
                    Tw.dealNoSpellAmpItemDamage(p, e, ab, dmg, DamageTypes.PHYSICAL);
                }
                if (this.debuffDur > 0 && !e.IsNull() && e.IsAlive() && !e.IsMagicImmune()) {
                    const dur = Tw.scaleEnemyDebuffDur(p, e, this.debuffDur);
                    if (dur > 0.05) {
                        e.AddNewModifier(p, ab, "modifier_ot_innate_pack_resonance_debuff", { duration: dur });
                    }
                }
            }
            releaseEnemyScratch();
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_pack_resonance_ally")
    class modifier_ot_innate_pack_resonance_ally extends BaseModifier {
        private ownerMod: PackResonanceHost | undefined;

        IsHidden(): boolean {
            return true;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return false;
        }
        private bindOwner(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            this.ownerMod =
                caster !== undefined && !caster.IsNull()
                    ? (caster.FindModifierByName("modifier_ot_innate_pack_resonance") as PackResonanceHost | undefined)
                    : undefined;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAllyAttack, true);
            }
        }
        OnCreated(): void {
            this.bindOwner();
        }
        OnRefresh(): void {
            this.bindOwner();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            this.ownerMod = undefined;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.unsubscribeMod(this.GetParent(), this);
            }
        }
        private onAllyAttack(event: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || event === undefined) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || event.attacker !== p) return;
            const host = this.ownerMod;
            if (host !== undefined && !host.IsNull()) {
                host.handlePackHit(event.target);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_pack_resonance_debuff")
    class modifier_ot_innate_pack_resonance_debuff extends BaseModifier {
        private armorRed = 0;
        private tex?: string;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            if (this.tex !== undefined) return this.tex;
            const c = this.GetCaster();
            const raw = resolveInnateVfx("ot_innate_pack_resonance", c).texture;
            const res = raw !== "" ? raw : "item_desolator";
            if (c !== undefined && !c.IsNull()) {
                this.tex = res;
            }
            return res;
        }
        private cacheVals(): void {
            this.armorRed = math.abs(Tw.ivAllowZero(this.GetAbility(), "armor_reduction"));
        }
        OnCreated(): void {
            this.cacheVals();
        }
        OnRefresh(): void {
            this.cacheVals();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.armorRedFuncs ??= [ModifierFunction.PHYSICAL_ARMOR_BONUS]);
        }
        GetModifierPhysicalArmorBonus(): number {
            return -this.armorRed;
        }
    }
}

// ============================================================================
// Group C: Execution Mark, Vanguard Disruption, Solar Pulse (< 45 locals)
// ============================================================================

function registerCuratedInnatesGroupC(): void {
    // 7. `ot_innate_execution_mark` (`残血处决`)
    @registerAbility("ot_innate_execution_mark")
    class ot_innate_execution_mark extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_innate_execution_mark";
        }
        OnUpgrade(): void {
            refreshInnateOnUpgrade(this, this.GetIntrinsicModifierName());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_execution_mark")
    class modifier_ot_innate_execution_mark extends BaseModifier {
        private hpThreshPct = 0;
        private markDur = 0;
        private killCdShave = 0;
        private killIcd = 0;
        private nextKillShaveAt = 0;
        private regId = 0;
        private vfx?: InnateVfxTheme;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        IsPermanent(): boolean {
            return true;
        }
        RemoveOnDeath(): boolean {
            return false;
        }
        GetAttributes(): ModifierAttribute {
            return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
        }
        private cacheVals(): void {
            const ab = this.GetAbility();
            this.vfx = resolveInnateVfx("ot_innate_execution_mark", this.GetParent());
            this.hpThreshPct = Tw.ivAllowZero(ab, "hp_threshold_pct");
            this.markDur = Tw.ivAllowZero(ab, "mark_duration");
            this.killCdShave = Tw.ivAllowZero(ab, "kill_cd_shave");
            this.killIcd = Tw.ivAllowZero(ab, "kill_icd");
        }
        public rebindHubSubscriptions(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                Tw.isWeakIllusion(p) ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP)
            ) {
                return;
            }
            enqueueInnatePrecache(p, "ot_innate_execution_mark");
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onOwnerAttack, true);
                hub.subscribeAnyDeath(p, this, this.onAnyDeath);
            }
        }
        public resetRoundCombatState(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.nextKillShaveAt = 0;
        }
        OnCreated(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.regId = registerResettableMod(this);
            this.rebindHubSubscriptions();
        }
        OnRefresh(): void {
            this.rebindHubSubscriptions();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            unregisterResettableMod(this.regId);
            this.regId = 0;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.unsubscribeMod(this.GetParent(), this);
            }
        }
        private onOwnerAttack(event: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || event === undefined || this.markDur <= 0 || this.hpThreshPct <= 0) return;
            const p = this.GetParent();
            if (!isPrimaryCarrier(p) || event.attacker !== p) return;
            const target = event.target;
            if (!isValidEnemyVictim(p, target, true) || target.IsMagicImmune()) return;
            if (!Tw.isCarrierActiveForHubProc(p, target)) return;
            // Exact <= threshold check without GetHealthPercent() integer truncation.
            if (target.GetHealth() * 100 > target.GetMaxHealth() * this.hpThreshPct) return;
            const ab = this.GetAbility();
            if (ab === undefined || ab.IsNull()) return;
            const dur = Tw.scaleEnemyDebuffDur(p, target, this.markDur);
            if (dur > 0.05) {
                target.AddNewModifier(p, ab, "modifier_ot_innate_execution_mark_debuff", { duration: dur });
            }
        }
        private onAnyDeath(deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined): void {
            if (!Tw.IS_SRV || this.killCdShave <= 0) return;
            const p = this.GetParent();
            if (!isPrimaryCarrier(p) || p.IsIllusion()) return;
            if (!Tw.isKillCreditedToCarrier(p, deadUnit, killer)) return;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && !hub.isUnitInActiveCombat(p)) return;
            const now = GameRules.GetGameTime();
            if (now < this.nextKillShaveAt) return;

            const selfAb = this.GetAbility();
            let shavedAny = false;
            const cnt = math.min(6, p.GetAbilityCount());
            for (let i = 0; i < cnt; i++) {
                const slotAb = p.GetAbilityByIndex(i);
                if (
                    slotAb === undefined ||
                    slotAb.IsNull() ||
                    slotAb === selfAb ||
                    slotAb.IsItem() ||
                    slotAb.IsPassive() ||
                    slotAb.IsHidden() ||
                    slotAb.GetLevel() <= 0 ||
                    slotAb.GetAbilityType() === AbilityTypes.ULTIMATE
                ) {
                    continue;
                }
                const slotLv = math.max(0, slotAb.GetLevel() - 1);
                if (typeof slotAb.GetMaxAbilityCharges === "function" && slotAb.GetMaxAbilityCharges(slotLv) > 0) {
                    continue;
                }
                const rem = slotAb.GetCooldownTimeRemaining();
                if (rem <= 0.05) continue;
                slotAb.EndCooldown();
                if (rem > this.killCdShave) {
                    slotAb.StartCooldown(rem - this.killCdShave);
                }
                shavedAny = true;
            }
            if (shavedAny) {
                // Stamp kill_icd only when at least one basic ability cooldown was actually shaved.
                this.nextKillShaveAt = now + this.killIcd;
                playInnateImpactVfx(
                    this.vfx ?? resolveInnateVfx("ot_innate_execution_mark", p),
                    p,
                    p.GetAbsOrigin(),
                    0,
                    p,
                    0.25,
                );
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_execution_mark_debuff")
    class modifier_ot_innate_execution_mark_debuff extends BaseModifier {
        private bonusDmgPct = 0;
        private ambientFx?: string;
        private tex?: string;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            if (this.tex !== undefined) return this.tex;
            const c = this.GetCaster();
            const raw = resolveInnateVfx("ot_innate_execution_mark", c).texture;
            const res = raw !== "" ? raw : "item_bloodthorn";
            if (c !== undefined && !c.IsNull()) {
                this.tex = res;
            }
            return res;
        }
        GetEffectName(): string {
            if (this.ambientFx !== undefined) return this.ambientFx;
            const c = this.GetCaster();
            const fx = resolveInnateVfx("ot_innate_execution_mark", c).ambient;
            if (c !== undefined && !c.IsNull()) {
                this.ambientFx = fx;
            }
            return fx;
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        private cacheVals(): void {
            this.bonusDmgPct = Tw.ivAllowZero(this.GetAbility(), "bonus_dmg_pct");
        }
        OnCreated(): void {
            this.cacheVals();
        }
        OnRefresh(): void {
            this.cacheVals();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.execMarkFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE]);
        }
        GetModifierIncomingDamage_Percentage(event?: ModifierAttackEvent): number {
            if (!Tw.IS_SRV || event === undefined || this.bonusDmgPct <= 0) return 0;
            const caster = this.GetCaster();
            const att = event.attacker;
            if (caster === undefined || caster.IsNull() || att === undefined || att.IsNull()) return 0;
            if (!isExecutionMarkAttacker(caster, att)) return 0;
            const flags = event.damage_flags;
            if (flags !== undefined && (flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0) return 0;
            return this.bonusDmgPct;
        }
    }

    // 8. `ot_innate_vanguard_disruption` (`破阵内爆`)
    @registerAbility("ot_innate_vanguard_disruption")
    class ot_innate_vanguard_disruption extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_innate_vanguard_disruption";
        }
        OnUpgrade(): void {
            refreshInnateOnUpgrade(this, this.GetIntrinsicModifierName());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_vanguard_disruption")
    class modifier_ot_innate_vanguard_disruption extends BaseModifier {
        private stackDur = 0;
        private maxStacks = 1;
        private stackIcd = 0;
        private burstRad = 0;
        private statDmgPct = 0;
        private firing = false;
        private regId = 0;
        private targetStackIcd: Record<number, number | undefined> = {};
        private targetRef: Record<number, CDOTA_BaseNPC | undefined> = {};
        private vfx?: InnateVfxTheme;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        IsPermanent(): boolean {
            return true;
        }
        RemoveOnDeath(): boolean {
            return false;
        }
        GetAttributes(): ModifierAttribute {
            return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
        }
        private cacheVals(): void {
            const ab = this.GetAbility();
            this.vfx = resolveInnateVfx("ot_innate_vanguard_disruption", this.GetParent());
            this.stackDur = Tw.ivAllowZero(ab, "stack_duration");
            this.maxStacks = math.max(1, math.floor(Tw.ivAllowZero(ab, "max_stacks")));
            this.stackIcd = Tw.ivAllowZero(ab, "stack_icd");
            this.burstRad = Tw.ivAllowZero(ab, "burst_radius");
            this.statDmgPct = Tw.ivAllowZero(ab, "stat_dmg_pct");
        }
        public rebindHubSubscriptions(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                Tw.isWeakIllusion(p) ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP)
            ) {
                return;
            }
            enqueueInnatePrecache(p, "ot_innate_vanguard_disruption");
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.subscribeSource(p, "ON_TAKEDAMAGE", this, this.onDealDamage, true, true);
            }
        }
        public resetRoundCombatState(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.targetStackIcd = {};
            this.targetRef = {};
            this.firing = false;
        }
        OnCreated(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.regId = registerResettableMod(this);
            this.rebindHubSubscriptions();
        }
        OnRefresh(): void {
            this.rebindHubSubscriptions();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            unregisterResettableMod(this.regId);
            this.regId = 0;
            this.targetStackIcd = {};
            this.targetRef = {};
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.unsubscribeMod(this.GetParent(), this);
            }
        }
        private onDealDamage(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || this.firing || event === undefined || (event.damage ?? 0) <= 0) return;
            if (this.stackDur <= 0) return;
            const p = this.GetParent();
            if (!isPrimaryCarrier(p) || event.attacker !== p) return;
            const ab = this.GetAbility();
            if (ab === undefined || ab.IsNull()) return;
            const inf = event.inflictor;
            if (
                inf === undefined ||
                inf.IsNull() ||
                inf === ab ||
                inf.IsItem() ||
                event.damage_category === DamageCategory.ATTACK
            ) {
                return;
            }
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && hub.isReflectOrHpLoss(event.damage_flags)) return;
            const victim = event.unit;
            if (!isValidEnemyVictim(p, victim, true) || victim.IsMagicImmune()) return;
            if (!Tw.isCarrierActiveForHubProc(p, victim)) return;

            const vIdx = Tw.uEntIdx(victim);
            if (vIdx < 0) return;
            if (this.targetRef[vIdx] !== victim) {
                this.targetRef[vIdx] = victim;
                this.targetStackIcd[vIdx] = -10;
            }
            const now = GameRules.GetGameTime();
            if (now < (this.targetStackIcd[vIdx] ?? -10)) return;
            this.targetStackIcd[vIdx] = now + this.stackIcd;

            const dur = Tw.scaleEnemyDebuffDur(p, victim, this.stackDur);
            if (dur <= 0.05) return;
            const debuff = victim.AddNewModifier(p, ab, "modifier_ot_innate_vanguard_disruption_debuff", {
                duration: dur,
            });
            if (debuff === undefined || debuff.IsNull()) return;

            const nextStacks = debuff.GetStackCount() + 1;
            if (nextStacks < this.maxStacks) {
                debuff.SetStackCount(nextStacks);
                return;
            }
            if (this.burstRad <= 0 || this.statDmgPct <= 0) {
                debuff.Destroy();
                return;
            }

            // Apply max-stack MR/armor shred BEFORE dealing implosion damage, then consume the debuff.
            debuff.SetStackCount(this.maxStacks);
            const pos = victim.GetAbsOrigin();
            const dmg = Tw.resolveCarrierPrimaryStat(p) * (this.statDmgPct * 0.01);
            playInnateImpactVfx(
                this.vfx ?? resolveInnateVfx("ot_innate_vanguard_disruption", p),
                victim,
                pos,
                this.burstRad,
                victim,
                0.2,
            );
            const scratch = borrowEnemyScratch();
            const enemies = Tw.queryEnemiesSpatialOrFind(
                p.GetTeamNumber(),
                pos,
                this.burstRad,
                scratch,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
            );
            this.firing = true;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (!isValidEnemyVictim(p, e, true) || e.IsMagicImmune()) continue;
                if (dmg > 0) {
                    Tw.dealSpellAmpItemDamage(p, e, ab, dmg, DamageTypes.MAGICAL);
                }
            }
            if (!debuff.IsNull()) {
                debuff.Destroy();
            }
            this.firing = false;
            releaseEnemyScratch();
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_vanguard_disruption_debuff")
    class modifier_ot_innate_vanguard_disruption_debuff extends BaseModifier {
        private armorPerStack = 0;
        private mrPerStack = 0;
        private tex?: string;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            if (this.tex !== undefined) return this.tex;
            const c = this.GetCaster();
            const raw = resolveInnateVfx("ot_innate_vanguard_disruption", c).texture;
            const res = raw !== "" ? raw : "item_veil_of_discord";
            if (c !== undefined && !c.IsNull()) {
                this.tex = res;
            }
            return res;
        }
        private cacheVals(): void {
            const ab = this.GetAbility();
            this.armorPerStack = math.abs(Tw.ivAllowZero(ab, "armor_per_stack"));
            this.mrPerStack = math.abs(Tw.ivAllowZero(ab, "mr_per_stack_pct"));
        }
        OnCreated(): void {
            this.cacheVals();
        }
        OnRefresh(): void {
            this.cacheVals();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.vanguardDebuffFuncs ??= [
                ModifierFunction.PHYSICAL_ARMOR_BONUS,
                ModifierFunction.MAGICAL_RESISTANCE_BONUS,
            ]);
        }
        GetModifierPhysicalArmorBonus(): number {
            return -this.armorPerStack * this.GetStackCount();
        }
        GetModifierMagicalResistanceBonus(): number {
            return -this.mrPerStack * this.GetStackCount();
        }
    }

    // 9. `ot_innate_solar_pulse` (`圣光脉冲`)
    @registerAbility("ot_innate_solar_pulse")
    class ot_innate_solar_pulse extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_innate_solar_pulse";
        }
        OnUpgrade(): void {
            refreshInnateOnUpgrade(this, this.GetIntrinsicModifierName());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_solar_pulse")
    class modifier_ot_innate_solar_pulse extends BaseModifier {
        private readonly pulseCredit = new HealCredit(this);
        private pulseRad = 0;
        private maxHpPct = 0;
        private icd = 0;
        private nextProcAt = 0;
        private regId = 0;
        private vfx?: InnateVfxTheme;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        IsPermanent(): boolean {
            return true;
        }
        RemoveOnDeath(): boolean {
            return false;
        }
        GetAttributes(): ModifierAttribute {
            return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
        }
        private cacheVals(): void {
            const ab = this.GetAbility();
            this.vfx = resolveInnateVfx("ot_innate_solar_pulse", this.GetParent());
            this.pulseRad = Tw.ivAllowZero(ab, "pulse_radius");
            this.maxHpPct = Tw.ivAllowZero(ab, "max_hp_pct");
            this.icd = Tw.ivAllowZero(ab, "icd");
        }
        public rebindHubSubscriptions(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                Tw.isWeakIllusion(p) ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP)
            ) {
                return;
            }
            enqueueInnatePrecache(p, "ot_innate_solar_pulse");
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onOwnerCast, false);
            }
        }
        public resetRoundCombatState(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.nextProcAt = 0;
        }
        OnCreated(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.regId = registerResettableMod(this);
            this.rebindHubSubscriptions();
        }
        OnRefresh(): void {
            this.rebindHubSubscriptions();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            unregisterResettableMod(this.regId);
            this.regId = 0;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.unsubscribeMod(this.GetParent(), this);
            }
        }
        private onOwnerCast(event: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || event === undefined || this.pulseRad <= 0 || this.maxHpPct <= 0) return;
            const p = this.GetParent();
            if (!genuineOwnerSpell(p, event)) return;
            if (!Tw.isCarrierActiveForHubProc(p)) return;
            const now = GameRules.GetGameTime();
            if (now < this.nextProcAt) return;
            const ab = this.GetAbility();
            if (ab === undefined || ab.IsNull()) return;
            const amt = p.GetMaxHealth() * (this.maxHpPct * 0.01);
            if (amt <= 0) return;
            this.nextProcAt = now + this.icd;

            const pos = p.GetAbsOrigin();
            const team = p.GetTeamNumber();
            const theme = this.vfx ?? resolveInnateVfx("ot_innate_solar_pulse", p);
            playInnateImpactVfx(theme, p, pos, this.pulseRad, p, 0.25);

            this.pulseCredit.heal(p, amt, ab);
            const allies = FindUnitsInRadius(
                team,
                pos,
                undefined,
                this.pulseRad,
                UnitTargetTeam.FRIENDLY,
                UnitTargetType.HERO + UnitTargetType.BASIC,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
                false,
            );
            let allyFxCount = 0;
            for (let i = 0; i < allies.length; i++) {
                const u = allies[i];
                if (
                    u === undefined ||
                    u === p ||
                    u.IsNull() ||
                    !u.IsAlive() ||
                    u.IsBuilding() ||
                    u.IsOther() ||
                    Tw.hasEntFlag(
                        u,
                        Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP | Tw.TwUnitFlag.STANDBY_OR_OUT_MASK,
                    )
                ) {
                    continue;
                }
                this.pulseCredit.heal(u, amt, ab);
                if (Tw.allowImpactFx(allyFxCount, 4)) {
                    playInnateAllyBurstFx(theme, u);
                    allyFxCount += 1;
                }
            }

            const scratch = borrowEnemyScratch();
            const enemies = Tw.queryEnemiesSpatialOrFind(
                team,
                pos,
                this.pulseRad,
                scratch,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
            );
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (!isValidEnemyVictim(p, e, true) || e.IsMagicImmune()) continue;
                Tw.dealSpellAmpItemDamage(p, e, ab, amt, DamageTypes.MAGICAL);
            }
            releaseEnemyScratch();
        }
    }
}

registerCuratedInnatesGroupA();
registerCuratedInnatesGroupB();
registerCuratedInnatesGroupC();
