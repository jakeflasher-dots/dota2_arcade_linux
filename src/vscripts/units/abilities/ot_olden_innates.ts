/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports)
 * 3 Retained Custom Passive Commander Innates (`units/abilities/ot_olden_innates.lua`, `0 Hz` polling):
 *  1. `ot_innate_thaumaturgy_weave` (`交替施法`, Tier 3 MAGICAL) — Alternating-slot mana refund and cooldown reduction
 *  2. `ot_innate_murmurwood_echo` (`连施刷新`, Tier 3 MAGICAL) — Every Nth active spell weak-dispels self + resets longest basic CD / shaves Ult
 *  3. `ot_innate_soul_eater_rite` (`收魂追击`, Tier 2 UNIVERSAL) — 16-slot 0-edict Soul Ring + event-driven Wight bolts (`0 Hz`)
 */

import { readAbilityManaCost } from "../../core/ability_amounts";
import type { CombatRuntimeHost } from "../../core/combat_runtime_host";
import { BaseAbility, BaseModifier, registerAbility, registerModifier } from "../../lib/dota_ts_adapter";
import * as Tw from "../../items/ot_timewarped_common";
import { INNATE_VFX_THEMES, type InnateVfxTheme } from "../../shared/innate_vfx_generated";

const MOD_FILE = "units/abilities/ot_olden_innates.lua";
const SOUL_RING_CAP = 16;

interface RoundResettableMod extends CDOTA_Buff {
    resetRoundCombatState(): void;
}

interface OldenInnatesServerState {
    activeMods: Record<number, RoundResettableMod | undefined>;
    nextRegId: number;
}

function createServerState(): OldenInnatesServerState {
    return {
        activeMods: {},
        nextRegId: 1,
    };
}

const gInn = globalThis as unknown as { __otOldenInnatesState?: OldenInnatesServerState };
const S: OldenInnatesServerState = Tw.IS_SRV
    ? (gInn.__otOldenInnatesState ??= createServerState())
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
    Tw.registerRoundBoundaryHook("ot_olden_innates", (_isStarting: boolean) => {
        for (const [id, mod] of pairs(S.activeMods)) {
            if (mod === undefined || mod.IsNull()) {
                S.activeMods[id] = undefined;
            } else {
                mod.resetRoundCombatState();
            }
        }
    });
}

/** Consolidated single module state (`1` LuaJIT upvalue across all 3 innates & modifiers). */
const M = {
    enemyScratch: [] as CDOTA_BaseNPC[],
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

function playInnateBurstAndSplashFx(
    theme: InnateVfxTheme,
    target: CDOTA_BaseNPC,
    pos: Vector,
    radius: number,
    soundTarget: CDOTA_BaseNPC,
): void {
    if (!Tw.IS_SRV) return;
    if (Tw.allowImpactFx(0)) {
        if (theme.burst !== "" && !target.IsNull()) {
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
    if (theme.sound !== "" && !soundTarget.IsNull()) {
        const hub = Tw.getItemEventHub();
        if (hub !== undefined) {
            hub.emitCombatSound(theme.sound, soundTarget, 0.25, 2);
        }
    }
}

function isEligibleThaumaturgyAbility(
    p: CDOTA_BaseNPC,
    ab: CDOTABaseAbility | undefined,
): ab is CDOTABaseAbility {
    if (
        ab === undefined ||
        ab.IsNull() ||
        ab.GetCaster() !== p ||
        ab.GetLevel() <= 0 ||
        ab.IsItem() ||
        ab.IsPassive() ||
        ab.IsToggle()
    ) {
        return false;
    }
    const idx = ab.GetAbilityIndex();
    if (idx < 0 || idx > 5) {
        return false;
    }
    if (Tw.SKIP_CAST_ABS[ab.GetAbilityName()] === true) {
        return false;
    }
    const lv = math.max(0, ab.GetLevel() - 1);
    return readAbilityManaCost(ab, lv) > 0 || ab.GetCooldown(lv) > 0.5;
}

function genuineOwnerSpell(
    p: CDOTA_BaseNPC | undefined,
    event: ModifierAbilityEvent & { otSynthetic?: boolean },
): p is CDOTA_BaseNPC {
    if (
        event.otSynthetic ||
        p === undefined ||
        p.IsNull() ||
        !p.IsAlive() ||
        p.PassivesDisabled() ||
        event.unit !== p ||
        p.IsIllusion() ||
        Tw.hasEntFlag(p, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP) ||
        !Tw.isCarrierActiveForHubProc(p)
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

function findNearestEnemyInRadius(
    caster: CDOTA_BaseNPC,
    origin: Vector,
    radius: number,
): CDOTA_BaseNPC | undefined {
    const enemies = Tw.queryEnemiesSpatialOrFind(
        caster.GetTeamNumber(),
        origin,
        radius,
        M.enemyScratch,
        UnitTargetFlags.NONE,
        FindOrder.CLOSEST,
    );
    let best: CDOTA_BaseNPC | undefined;
    let bestDistSq = radius * radius + 1;
    for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (
            e === undefined ||
            e.IsNull() ||
            !e.IsAlive() ||
            e.IsMagicImmune() ||
            e.IsInvulnerable() ||
            e.IsOutOfGame() ||
            e.IsBuilding() ||
            e.IsOther() ||
            Tw.hasEntFlag(e, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP)
        ) {
            continue;
        }
        const ePos = e.GetAbsOrigin();
        const dx = ePos.x - origin.x;
        const dy = ePos.y - origin.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDistSq) {
            bestDistSq = d2;
            best = e;
        }
    }
    return best;
}

interface SoulRingSlot {
    active: boolean;
    x: number;
    y: number;
    z: number;
    expireAt: number;
    pfx: ParticleID;
}

// ============================================================================
// Group A: Thaumaturgy Weave, Phantom Vampirism (< 45 locals)
// ============================================================================

function registerOldenInnatesGroupA(): void {
    // 1. `ot_innate_thaumaturgy_weave` (`交替施法`, Tier 3 MAGICAL)
    @registerAbility("ot_innate_thaumaturgy_weave")
    class ot_innate_thaumaturgy_weave extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_innate_thaumaturgy_weave";
        }
        OnUpgrade(): void {
            refreshInnateOnUpgrade(this, this.GetIntrinsicModifierName());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_thaumaturgy_weave")
    class modifier_ot_innate_thaumaturgy_weave extends BaseModifier {
        private weaveDur = 0;
        private cdShave = 0;
        private manaRefundPct = 0;
        private primedAb: CDOTABaseAbility | undefined;
        private primedUntil = 0;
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
            this.vfx = resolveInnateVfx("ot_innate_thaumaturgy_weave", this.GetParent());
            this.weaveDur = Tw.ivAllowZero(ab, "weave_duration");
            this.cdShave = Tw.ivAllowZero(ab, "cd_shave_sec");
            this.manaRefundPct = Tw.ivAllowZero(ab, "mana_refund_pct");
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
            enqueueInnatePrecache(p, "ot_innate_thaumaturgy_weave");
            Tw.getItemEventHub()?.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onOwnerFullyCast, true);
        }
        public resetRoundCombatState(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.primedAb = undefined;
            this.primedUntil = 0;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                p.RemoveModifierByName("modifier_ot_innate_thaumaturgy_primed");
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
            Tw.getItemEventHub()?.unsubscribeMod(p, this);
            if (p !== undefined && !p.IsNull()) {
                p.RemoveModifierByName("modifier_ot_innate_thaumaturgy_primed");
            }
        }
        private onOwnerFullyCast(event: ModifierAbilityEvent & { otSynthetic?: boolean }): void {
            if (!Tw.IS_SRV || event === undefined || event.otSynthetic) return;
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                p.PassivesDisabled() ||
                event.unit !== p ||
                Tw.isWeakIllusion(p) ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP) ||
                !Tw.isCarrierActiveForHubProc(p)
            ) {
                return;
            }
            const castAb = event.ability;
            if (!isEligibleThaumaturgyAbility(p, castAb)) return;
            const now = GameRules.GetGameTime();
            const prevAb = this.primedAb;
            if (prevAb !== undefined && !prevAb.IsNull() && now <= this.primedUntil && castAb !== prevAb) {
                this.primedAb = undefined;
                this.primedUntil = 0;
                p.RemoveModifierByName("modifier_ot_innate_thaumaturgy_primed");
                const lv = math.max(0, castAb.GetLevel() - 1);
                const manaCost = readAbilityManaCost(castAb, lv);
                if (manaCost > 0 && p.GetMaxMana() > 0) {
                    p.GiveMana(manaCost * (this.manaRefundPct * 0.01));
                }
                const prevLv = math.max(0, prevAb.GetLevel() - 1);
                const prevIsCharged =
                    typeof prevAb.GetMaxAbilityCharges === "function" && prevAb.GetMaxAbilityCharges(prevLv) > 0;
                if (!prevIsCharged) {
                    const remCd = prevAb.GetCooldownTimeRemaining();
                    if (remCd > 0.05) {
                        prevAb.EndCooldown();
                        if (remCd > this.cdShave) {
                            prevAb.StartCooldown(remCd - this.cdShave);
                        }
                    }
                }
                const theme = this.vfx ?? resolveInnateVfx("ot_innate_thaumaturgy_weave", p);
                playInnateBurstAndSplashFx(theme, p, p.GetAbsOrigin(), 0, p);
                return;
            }
            // Fresh prime or same-ability repeat cast (Q->Q->W): refresh prime window cleanly.
            this.primedAb = castAb;
            this.primedUntil = now + this.weaveDur;
            p.AddNewModifier(p, this.GetAbility(), "modifier_ot_innate_thaumaturgy_primed", {
                duration: this.weaveDur,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_thaumaturgy_primed")
    class modifier_ot_innate_thaumaturgy_primed extends BaseModifier {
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
            const raw = resolveInnateVfx("ot_innate_thaumaturgy_weave", p).texture;
            const res = raw !== "" ? raw : "item_octarine_core";
            if (p !== undefined && !p.IsNull()) {
                this.tex = res;
            }
            return res;
        }
    }
}

// ============================================================================
// Group B: Murmurwood Echo, Soul Eater Rite (< 45 locals)
// ============================================================================

function registerOldenInnatesGroupB(): void {
    // 3. `ot_innate_murmurwood_echo` (`连施刷新`, Tier 3 MAGICAL)
    @registerAbility("ot_innate_murmurwood_echo")
    class ot_innate_murmurwood_echo extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_innate_murmurwood_echo";
        }
        OnUpgrade(): void {
            refreshInnateOnUpgrade(this, this.GetIntrinsicModifierName());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_murmurwood_echo")
    class modifier_ot_innate_murmurwood_echo extends BaseModifier {
        private castsReq = 0;
        private ultShavePct = 0;
        private castCounter = 0;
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
            const raw = resolveInnateVfx("ot_innate_murmurwood_echo", p).texture;
            const res = raw !== "" ? raw : "item_refresher";
            if (p !== undefined && !p.IsNull()) {
                this.tex = res;
            }
            return res;
        }
        private cacheVals(): void {
            const ab = this.GetAbility();
            this.vfx = resolveInnateVfx("ot_innate_murmurwood_echo", this.GetParent());
            this.castsReq = math.max(1, math.floor(Tw.ivAllowZero(ab, "casts_required")));
            this.ultShavePct = Tw.ivAllowZero(ab, "ult_cd_shave_pct");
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
            enqueueInnatePrecache(p, "ot_innate_murmurwood_echo");
            Tw.getItemEventHub()?.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onOwnerCast, true);
        }
        public resetRoundCombatState(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.castCounter = 0;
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
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        private onOwnerCast(event: ModifierAbilityEvent): void {
            const p = this.GetParent();
            if (!Tw.IS_SRV || !genuineOwnerSpell(p, event)) return;
            this.castCounter += 1;
            if (this.castCounter < this.castsReq) {
                this.SetStackCount(this.castCounter);
                return;
            }
            this.castCounter = 0;
            this.SetStackCount(0);
            p.Purge(false, true, false, false, false);
            let longestBasic: CDOTABaseAbility | undefined;
            let longestBasicCd = 0.05;
            let ultAb: CDOTABaseAbility | undefined;
            let ultCd = 0.05;
            const cnt = math.min(6, p.GetAbilityCount());
            for (let i = 0; i < cnt; i++) {
                const slotAb = p.GetAbilityByIndex(i);
                if (
                    slotAb === undefined ||
                    slotAb.IsNull() ||
                    slotAb.IsItem() ||
                    slotAb.IsPassive() ||
                    slotAb.IsHidden() ||
                    slotAb.GetLevel() <= 0
                ) {
                    continue;
                }
                const slotLv = math.max(0, slotAb.GetLevel() - 1);
                if (typeof slotAb.GetMaxAbilityCharges === "function" && slotAb.GetMaxAbilityCharges(slotLv) > 0) {
                    continue;
                }
                const rem = slotAb.GetCooldownTimeRemaining();
                if (rem <= 0.05) continue;
                if (slotAb.GetAbilityType() === AbilityTypes.ULTIMATE) {
                    if (rem > ultCd) {
                        ultCd = rem;
                        ultAb = slotAb;
                    }
                } else if (rem > longestBasicCd) {
                    longestBasicCd = rem;
                    longestBasic = slotAb;
                }
            }
            if (longestBasic !== undefined) {
                longestBasic.EndCooldown();
            } else if (ultAb !== undefined) {
                const shaved = ultCd * math.max(0, 1.0 - this.ultShavePct * 0.01);
                ultAb.EndCooldown();
                if (shaved > 0.05) {
                    ultAb.StartCooldown(shaved);
                }
            }
            const theme = this.vfx ?? resolveInnateVfx("ot_innate_murmurwood_echo", p);
            playInnateBurstAndSplashFx(theme, p, p.GetAbsOrigin(), 0, p);
        }
    }

    // 4. `ot_innate_soul_eater_rite` (`收魂追击`, Tier 2 UNIVERSAL — 0 Hz event-driven per DEC-2A)
    @registerAbility("ot_innate_soul_eater_rite")
    class ot_innate_soul_eater_rite extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_innate_soul_eater_rite";
        }
        OnUpgrade(): void {
            refreshInnateOnUpgrade(this, this.GetIntrinsicModifierName());
        }
        OnProjectileHit(target: CDOTA_BaseNPC | undefined): boolean {
            if (
                !Tw.IS_SRV ||
                target === undefined ||
                target.IsNull() ||
                !target.IsAlive() ||
                target.IsMagicImmune() ||
                target.IsInvulnerable() ||
                target.IsOutOfGame()
            ) {
                return true;
            }
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return true;
            if (!Tw.isCarrierActiveForHubProc(caster, target)) return true;
            const dmgPct = Tw.ivAllowZero(this, "wight_stat_dmg_pct");
            const dmg = Tw.resolveCarrierPrimaryStat(caster) * (dmgPct * 0.01);
            if (dmg > 0) {
                Tw.dealSpellAmpItemDamage(caster, target, this, dmg, DamageTypes.MAGICAL);
            }
            return true;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_innate_soul_eater_rite")
    class modifier_ot_innate_soul_eater_rite extends BaseModifier {
        private soulDur = 0;
        private castHarvestRad = 0;
        private moveHarvestRad = 0;
        private wightRadius = 0;
        private souls: SoulRingSlot[] = [];
        private activeSouls = 0;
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
            this.vfx = resolveInnateVfx("ot_innate_soul_eater_rite", this.GetParent());
            this.soulDur = Tw.ivAllowZero(ab, "soul_duration");
            this.castHarvestRad = Tw.ivAllowZero(ab, "cast_harvest_radius");
            this.moveHarvestRad = Tw.ivAllowZero(ab, "move_harvest_radius");
            this.wightRadius = Tw.ivAllowZero(ab, "wight_radius");
        }
        private initSoulRing(): void {
            if (this.souls.length >= SOUL_RING_CAP) return;
            for (let i = 0; i < SOUL_RING_CAP; i++) {
                this.souls.push({
                    active: false,
                    x: 0,
                    y: 0,
                    z: 0,
                    expireAt: 0,
                    pfx: -1 as ParticleID,
                });
            }
        }
        private clearSlot(slot: SoulRingSlot): void {
            if (!slot.active) return;
            if ((slot.pfx as number) >= 0) {
                ParticleManager.DestroyParticle(slot.pfx, false);
                ParticleManager.ReleaseParticleIndex(slot.pfx);
                slot.pfx = -1 as ParticleID;
            }
            slot.active = false;
            slot.expireAt = 0;
            this.activeSouls = math.max(0, this.activeSouls - 1);
        }
        private clearAllSouls(): void {
            for (let i = 0; i < this.souls.length; i++) {
                this.clearSlot(this.souls[i]);
            }
            this.activeSouls = 0;
        }
        private sweepExpiredSouls(now: number): void {
            if (this.activeSouls <= 0) return;
            for (let i = 0; i < this.souls.length; i++) {
                const s = this.souls[i];
                if (s.active && now >= s.expireAt) {
                    this.clearSlot(s);
                }
            }
        }
        public rebindHubSubscriptions(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.initSoulRing();
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                Tw.isWeakIllusion(p) ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP)
            ) {
                return;
            }
            enqueueInnatePrecache(p, "ot_innate_soul_eater_rite");
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.subscribeAnyDeath(p, this, this.onAnyUnitDeath);
                hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onOwnerAttackLanded, true);
                hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onOwnerCast, true);
            }
        }
        public resetRoundCombatState(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.clearAllSouls();
        }
        OnCreated(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.initSoulRing();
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
            this.clearAllSouls();
            const p = this.GetParent();
            Tw.getItemEventHub()?.unsubscribeMod(p, this);
        }
        private onAnyUnitDeath(deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined): void {
            if (!Tw.IS_SRV || deadUnit === undefined || deadUnit.IsNull()) return;
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                p.PassivesDisabled() ||
                p.IsIllusion() ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP) ||
                deadUnit.IsIllusion() ||
                deadUnit.IsBuilding() ||
                deadUnit.IsOther() ||
                deadUnit.GetTeamNumber() === p.GetTeamNumber() ||
                Tw.hasEntFlag(
                    deadUnit,
                    Tw.TwUnitFlag.OMG_PROXY |
                        Tw.TwUnitFlag.COSMETIC_PROP |
                        Tw.TwUnitFlag.STANDBY_OR_OUT_MASK,
                ) ||
                Tw.hasEntFlag2(deadUnit, Tw.TwUnitFlag2.STRONG_ILLUSION)
            ) {
                return;
            }
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && !hub.isUnitInActiveCombat(p)) return;
            this.initSoulRing();
            const now = GameRules.GetGameTime();
            this.sweepExpiredSouls(now);

            let chosenIdx = -1;
            let oldestIdx = 0;
            let oldestExp = this.souls[0].expireAt;
            for (let i = 0; i < SOUL_RING_CAP; i++) {
                const s = this.souls[i];
                if (!s.active) {
                    chosenIdx = i;
                    break;
                }
                if (s.expireAt < oldestExp) {
                    oldestExp = s.expireAt;
                    oldestIdx = i;
                }
            }
            if (chosenIdx < 0) {
                chosenIdx = oldestIdx;
                this.clearSlot(this.souls[chosenIdx]);
            }
            const pos = deadUnit.GetAbsOrigin();
            const theme = this.vfx ?? resolveInnateVfx("ot_innate_soul_eater_rite", p);
            let pfx = -1 as ParticleID;
            if (theme.groundLoop !== "") {
                const orbPos = Vector(pos.x, pos.y, pos.z + 32);
                pfx = ParticleManager.CreateParticle(theme.groundLoop, ParticleAttachment.WORLDORIGIN, undefined);
                ParticleManager.SetParticleControl(pfx, 0, orbPos);
                const loopCps = theme.groundLoopCps;
                for (let i = 0; i < loopCps.length; i++) {
                    ParticleManager.SetParticleControl(pfx, loopCps[i], orbPos);
                }
            }
            const slot = this.souls[chosenIdx];
            slot.active = true;
            slot.x = pos.x;
            slot.y = pos.y;
            slot.z = pos.z;
            slot.expireAt = now + this.soulDur;
            slot.pfx = pfx;
            this.activeSouls += 1;

            // DEC-2A (c): enemy kill immediately harvests nearby souls when a valid target exists.
            if (Tw.isKillCreditedToCarrier(p, deadUnit, killer)) {
                this.harvestWithinRadius(p, this.moveHarvestRad, now);
            }
        }
        private harvestWithinRadius(p: CDOTA_BaseNPC, radius: number, now: number): void {
            if (this.activeSouls <= 0 || radius <= 0 || p.PassivesDisabled()) return;
            const ab = this.GetAbility();
            if (ab === undefined || ab.IsNull()) return;
            const pPos = p.GetAbsOrigin();
            const radSq = radius * radius;
            let hasInRange = false;
            for (let i = 0; i < SOUL_RING_CAP; i++) {
                const s = this.souls[i];
                if (!s.active) continue;
                if (now >= s.expireAt) {
                    this.clearSlot(s);
                    continue;
                }
                const dx = s.x - pPos.x;
                const dy = s.y - pPos.y;
                if (dx * dx + dy * dy <= radSq) {
                    hasInRange = true;
                }
            }
            if (!hasInRange) return;

            // Leave souls on the ground if no enemy is in range to receive bolts.
            const tgt = findNearestEnemyInRadius(p, pPos, this.wightRadius);
            if (tgt === undefined) return;

            // Consume at most 4 in-radius souls so excess (>4) souls remain intact on the ground.
            let harvested = 0;
            for (let i = 0; i < SOUL_RING_CAP && harvested < 4; i++) {
                const s = this.souls[i];
                if (!s.active) continue;
                const dx = s.x - pPos.x;
                const dy = s.y - pPos.y;
                if (dx * dx + dy * dy <= radSq) {
                    this.clearSlot(s);
                    harvested += 1;
                }
            }
            if (harvested <= 0) return;

            const theme = this.vfx ?? resolveInnateVfx("ot_innate_soul_eater_rite", p);
            for (let b = 0; b < harvested; b++) {
                ProjectileManager.CreateTrackingProjectile({
                    Target: tgt,
                    Source: p,
                    Ability: ab,
                    EffectName: theme.projectile,
                    iMoveSpeed: 1150,
                    bDodgeable: true,
                    bProvidesVision: false,
                    iSourceAttachment: ProjectileAttachment.ATTACK_1,
                });
            }
            playInnateBurstAndSplashFx(theme, p, pPos, 0, p);
        }
        // DEC-2A (b): hero attack land harvests nearby souls within move_harvest_radius.
        private onOwnerAttackLanded(event: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || event === undefined || this.activeSouls <= 0) return;
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                p.PassivesDisabled() ||
                event.attacker !== p ||
                p.IsIllusion() ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP) ||
                !Tw.isCarrierActiveForHubProc(p, event.target)
            ) {
                return;
            }
            this.harvestWithinRadius(p, this.moveHarvestRad, GameRules.GetGameTime());
        }
        // DEC-2A (a): genuine active spell cast (blocks Pudge Rot toggle & SKIP_CAST_ABS) harvests cast_harvest_radius.
        private onOwnerCast(event: ModifierAbilityEvent & { otSynthetic?: boolean }): void {
            if (!Tw.IS_SRV || event === undefined || this.activeSouls <= 0) return;
            const p = this.GetParent();
            if (!genuineOwnerSpell(p, event)) return;
            this.harvestWithinRadius(p, this.castHarvestRad, GameRules.GetGameTime());
        }
    }
}

registerOldenInnatesGroupA();
registerOldenInnatesGroupB();
