import { requireNativeStat } from "../../shared/native_stat";
import { UnitStateSoA } from "../../core/unit_state_soa";
import { UnitAmountModifier } from "../../shared/amount_modifier";
import { AbilityBarrier } from "./ability_barrier";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports, `0` `try-finally`, `0` monkey-patches)
 * Batch A Overhauls (5 surviving):
 *  - Timbersaw (`shredder_spiked_plating` [KF], `shredder_lifeline` [RD: Pure POINT Saw-Grapple])
 *  - Windranger (`windrunner_bladed_fletching` [KF: Solo self-dodge counter-arrows])
 *  - Venomancer (`venomancer_brood_urn` [KF: Combat-gated capped Ward Fusion])
 *  - Sven (`sven_frost_warcry` [RD: Vigil Warcry & Unbreakable Vanguard])
 */

import { setPfxControlEntAttachment } from "../../modifiers/particle_bindings";
import {
    BaseAbility,
    BaseModifier,
    BaseModifierMotionHorizontal,
    registerAbility,
    registerModifier,
} from "../../lib/dota_ts_adapter";
import * as Tw from "../../items/ot_timewarped_common";
import { ProcBit, type FireTrailSegment } from "./ot_overhaul_common";
import * as Oh from "./ot_overhaul_common";

const MOD_FILE = "units/abilities/ot_overhaul_batch_a.lua";

function fxOwner(caster: CDOTA_BaseNPC | undefined): CDOTA_BaseNPC | undefined {
    if (caster === undefined || caster.IsNull()) return undefined;
    return Oh.resolveIllusionOwnerHero(caster) ?? caster;
}

const BA = {
    windrunBuffFuncs: undefined as ModifierFunction[] | undefined,
    svenIntimidateFuncs: undefined as ModifierFunction[] | undefined,
    svenVanguardFuncs: undefined as ModifierFunction[] | undefined,
    svenVanguardStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    sawShieldFuncs: undefined as ModifierFunction[] | undefined,

    grantSawGuardAndReactiveStacks(
        this: void,
        caster: CDOTA_BaseNPC,
        chainAb: CDOTABaseAbility,
        enemy: CDOTA_BaseNPC,
    ): void {
        const barPerHit = Oh.getOverhaulVal(chainAb, "shredder_lifeline", "return_barrier_per_hit");
        const barCap = Oh.getOverhaulVal(chainAb, "shredder_lifeline", "max_shield");
        const barDur = Oh.getOverhaulVal(chainAb, "shredder_lifeline", "barrier_duration");
        if (barPerHit > 0 && barDur > 0) {
            const selfAnchor = Oh.resolveTangibleAllyAnchor(caster);
            if (!selfAnchor.IsNull() && selfAnchor.IsAlive()) {
                const mod = selfAnchor.AddNewModifier(caster, chainAb, "modifier_ot_overhaul_timber_saw_shield", {
                    duration: barDur,
                }) as modifier_ot_overhaul_timber_saw_shield | undefined;
                if (mod !== undefined && !mod.IsNull()) {
                    mod.addCappedShield(barPerHit, barCap);
                }
            }
        }

        const raAb = caster.FindAbilityByName("shredder_reactive_armor");
        if (raAb === undefined || raAb.IsNull() || raAb.GetLevel() <= 0 || caster.PassivesDisabled()) return;
        const addStacks = Oh.countsAsHeroForOverhaul(enemy, 1)
            ? Oh.getOverhaulVal(chainAb, "shredder_lifeline", "damage_boost_stacks")
            : Oh.getOverhaulVal(chainAb, "shredder_lifeline", "count");
        if (addStacks <= 0) return;

        const stackLimit = math.max(10, Oh.posOr(raAb.GetSpecialValueFor("stack_limit"), 20));
        const stackDur = math.max(8, Oh.posOr(raAb.GetSpecialValueFor("stack_duration"), 12));
        let raMod = caster.FindModifierByName("modifier_shredder_reactive_armor");
        if (raMod === undefined || raMod.IsNull()) {
            raMod = caster.AddNewModifier(caster, raAb, "modifier_shredder_reactive_armor", { duration: stackDur });
        }
        if (raMod !== undefined && !raMod.IsNull()) {
            raMod.SetStackCount(math.min(stackLimit, raMod.GetStackCount() + math.floor(addStacks)));
            raMod.SetDuration(math.max(raMod.GetRemainingTime(), stackDur), true);
            const hookMod = caster.FindModifierByName(
                "modifier_ot_overhaul_spiked_plating_hook",
            ) as modifier_ot_overhaul_spiked_plating_hook | undefined;
            if (hookMod !== undefined && !hookMod.IsNull()) {
                hookMod.syncOrbitNow();
            }
        }
    },

    triggerLifelineArrivalImpact(
        this: void,
        caster: CDOTA_BaseNPC,
        chainAb: CDOTABaseAbility,
        arrivalPos: Vector,
        baseDmg: number,
        latchedEnemy: CDOTA_BaseNPC | undefined,
    ): void {
        if (!Tw.IS_SRV) return;
        const ripBonusPct = Oh.getOverhaulVal(chainAb, "shredder_lifeline", "impact_damage_pct");
        const ripStunDur = Oh.getOverhaulVal(chainAb, "shredder_lifeline", "ministun_duration");
        Oh.burstFx({
            path: "particles/econ/items/shredder/timber_controlled_burn/timber_controlled_burn_tree_kill.vpcf",
            pos: arrivalPos,
            owner: caster,
            extraPosCps: [3],
        });
        Tw.getItemEventHub()?.emitCombatSound("Hero_Shredder.TimberChain.Impact", caster, 0.15, 2);

        if (
            latchedEnemy !== undefined &&
            !latchedEnemy.IsNull() &&
            latchedEnemy.IsAlive() &&
            !Oh.isUnitDefeatedOrDead(latchedEnemy) &&
            !latchedEnemy.IsInvulnerable() &&
            !latchedEnemy.IsMagicImmune()
        ) {
            const ripDmg = baseDmg * (ripBonusPct * 0.01);
            if (ripDmg > 0) {
                Oh.dealOverhaulSpellDamage(caster, latchedEnemy, chainAb, ripDmg, DamageTypes.PURE);
            }
            if (!latchedEnemy.IsNull() && latchedEnemy.IsAlive() && ripStunDur > 0) {
                latchedEnemy.AddNewModifier(caster, chainAb, "modifier_stunned", {
                    duration: Tw.scaleEnemyDebuffDur(caster, latchedEnemy, ripStunDur),
                });
            }
        }
    },

    executeSyntheticTimberChainRay(
        this: void,
        caster: CDOTA_BaseNPC,
        chainAb: CDOTABaseAbility,
        startPos: Vector,
        latchPos: Vector,
        maxRange: number,
        chainRad: number,
        effDmg: number,
        latchedEnemy: CDOTA_BaseNPC | undefined,
    ): void {
        const seg: FireTrailSegment = { x0: startPos.x, y0: startPos.y, x1: latchPos.x, y1: latchPos.y };
        const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), startPos, maxRange + chainRad, true);
        const rSq = chainRad * chainRad;
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
            const ep = e.GetAbsOrigin();
            const vx = seg.x1 - seg.x0;
            const vy = seg.y1 - seg.y0;
            const wx = ep.x - seg.x0;
            const wy = ep.y - seg.y0;
            const t = math.max(0, math.min(1, (wx * vx + wy * vy) / math.max(1, vx * vx + vy * vy)));
            const ex = ep.x - (seg.x0 + t * vx);
            const ey = ep.y - (seg.y0 + t * vy);
            if (ex * ex + ey * ey <= rSq) {
                Oh.dealOverhaulSpellDamage(caster, e, chainAb, effDmg, DamageTypes.PURE);
                BA.grantSawGuardAndReactiveStacks(caster, chainAb, e);
            }
        }
        BA.triggerLifelineArrivalImpact(caster, chainAb, latchPos, effDmg, latchedEnemy);
    },
};

// ============================================================================
// 2.2 TIMBERSAW — Spiked Plating (`shredder_reactive_armor`, KEEP_FIX)
// ============================================================================

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_spiked_plating_hook extends BaseModifier {
    private lastAnchor: CDOTA_BaseNPC | undefined;
    private activeWheels = 0;
    private lastDmg = -1;
    private lastRadius = -1;
    private curInterval = -1;

    IsHidden(): boolean {
        return true;
    }
    IsPermanent(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    private clearOrbitOn(anchor: CDOTA_BaseNPC | undefined): void {
        if (anchor === undefined || anchor.IsNull()) return;
        Oh.upsertDynamicOrbit({
            owner: anchor,
            ability: this.GetAbility(),
            overhaulId: "shredder_spiked_plating",
            wheelCount: 0,
            radius: 240,
            angularDegPerSec: 180,
            hitRadius: 110,
            dmgPerHit: 0,
            dmgType: DamageTypes.PURE,
            perEnemyIcd: 0.5,
            wheelVpcf: "",
        });
    }
    private setThinkRate(rate: number): void {
        if (this.curInterval !== rate) {
            this.curInterval = rate;
            this.StartIntervalThink(rate);
        }
    }
    public rebindHubSubscriptions(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        const hub = Tw.getItemEventHub();
        if (p !== undefined && !p.IsNull() && hub !== undefined) {
            hub.subscribeTarget(p, "ON_ATTACK_LANDED", this, this.onHostAttacked, true);
            hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onHostAbilityCast, true);
            hub.subscribeTarget(p, "ON_DEATH", this, this.onHostDeath, true);
        }
    }
    public resetRoundCombatState(): void {
        if (!Tw.IS_SRV) return;
        if (this.activeWheels > 0) {
            this.clearOrbitOn(this.lastAnchor);
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                this.clearOrbitOn(Oh.resolveTangibleAllyAnchor(p));
            }
            this.activeWheels = 0;
            this.lastDmg = -1;
            this.lastRadius = -1;
        }
        this.setThinkRate(-1);
    }
    public syncOrbitNow(): void {
        if (!Tw.IS_SRV) return;
        this.syncOrbit();
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        this.curInterval = -1;
        this.activeWheels = 0;
        this.lastDmg = -1;
        this.lastRadius = -1;
        this.rebindHubSubscriptions();
        this.syncOrbit();
    }
    OnRefresh(): void {
        if (!Tw.IS_SRV) return;
        this.rebindHubSubscriptions();
        this.syncOrbit();
    }
    private onHostAttacked(): void {
        if (!Tw.IS_SRV) return;
        this.syncOrbit();
    }
    private onHostAbilityCast(params: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
        const nm = params.ability.GetAbilityName();
        if (nm === "shredder_reactive_armor" || nm === "ot_shredder_timber_chain" || nm === "shredder_timber_chain") {
            this.syncOrbit();
        }
    }
    private onHostDeath(): void {
        if (!Tw.IS_SRV) return;
        if (this.activeWheels > 0) {
            this.clearOrbitOn(this.lastAnchor);
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                this.clearOrbitOn(Oh.resolveTangibleAllyAnchor(p));
            }
            this.activeWheels = 0;
            this.lastDmg = -1;
            this.lastRadius = -1;
        }
        this.setThinkRate(-1);
    }
    OnIntervalThink(): void {
        if (!Tw.IS_SRV) return;
        this.syncOrbit();
    }
    private syncOrbit(): void {
        const p = this.GetParent();
        const ab = this.GetAbility();
        if (p === undefined || p.IsNull()) {
            this.setThinkRate(-1);
            return;
        }
        const anchor = Oh.resolveTangibleAllyAnchor(p);
        if (this.lastAnchor !== undefined && this.lastAnchor !== anchor) {
            this.clearOrbitOn(this.lastAnchor);
            this.activeWheels = 0;
            this.lastDmg = -1;
            this.lastRadius = -1;
        }
        this.lastAnchor = anchor;

        const disabled =
            !p.IsAlive() ||
            ab === undefined ||
            ab.IsNull() ||
            ab.GetLevel() <= 0 ||
            p.PassivesDisabled() ||
            !Oh.isOverhaulActiveForUnit(p) ||
            !Oh.isActiveCombatOrFreePractice(p);
        if (disabled) {
            if (this.activeWheels > 0) {
                this.clearOrbitOn(anchor);
                this.activeWheels = 0;
                this.lastDmg = -1;
                this.lastRadius = -1;
            }
            this.setThinkRate(-1);
            return;
        }

        const natStacks = p.FindModifierByName("modifier_shredder_reactive_armor")?.GetStackCount() ?? 0;
        const anchorNatStacks =
            anchor !== p ? (anchor.FindModifierByName("modifier_shredder_reactive_armor")?.GetStackCount() ?? 0) : 0;
        const totalStacks = math.max(natStacks, anchorNatStacks);
        const perWheel = math.max(1, Oh.getOverhaulVal(ab, "shredder_spiked_plating", "stacks_per_chakram"));
        const scepterBombActive =
            p.HasScepter() &&
            (p.HasModifier("modifier_shredder_reactive_armor_bomb") ||
                anchor.HasModifier("modifier_shredder_reactive_armor_bomb"));
        const scepterExtra = scepterBombActive
            ? math.max(0, math.floor(Oh.getOverhaulVal(ab, "shredder_spiked_plating", "orb_count")))
            : 0;
        const wheels = math.floor(totalStacks / perWheel) + scepterExtra;

        if (wheels <= 0) {
            if (this.activeWheels > 0) {
                this.clearOrbitOn(anchor);
                this.activeWheels = 0;
                this.lastDmg = -1;
                this.lastRadius = -1;
            }
            this.setThinkRate(-1);
            return;
        }

        // Only watch stack/scepter-bomb expiry while orbiting chakrams are active (0 Hz idle otherwise).
        this.setThinkRate(0.5);
        const hasChakram = Oh.hasLearnedAbilityOrOverhaul(p, "shredder_chakram");
        const passBase = hasChakram
            ? Oh.getLinkedAbilitySpecial(p, "shredder_chakram", "pass_damage", 1)
            : Oh.getOverhaulVal(ab, "shredder_spiked_plating", "unlearned_chakram_base_dmg");
        const dmg = passBase * (Oh.getOverhaulVal(ab, "shredder_spiked_plating", "chakram_pass_dmg_pct") * 0.01);
        const orbRad = Oh.getOverhaulVal(ab, "shredder_spiked_plating", "orbit_radius");
        if (wheels === this.activeWheels && math.abs(dmg - this.lastDmg) < 0.01 && orbRad === this.lastRadius) {
            return;
        }
        this.activeWheels = wheels;
        this.lastDmg = dmg;
        this.lastRadius = orbRad;
        Oh.upsertDynamicOrbit({
            owner: anchor,
            ability: ab,
            overhaulId: "shredder_spiked_plating",
            wheelCount: wheels,
            radius: orbRad,
            angularDegPerSec: Oh.getOverhaulVal(ab, "shredder_spiked_plating", "angular_speed_deg"),
            hitRadius: Oh.getOverhaulVal(ab, "shredder_spiked_plating", "wheel_hit_radius"),
            dmgPerHit: dmg,
            dmgType: DamageTypes.PURE,
            perEnemyIcd: Oh.getOverhaulVal(ab, "shredder_spiked_plating", "per_wheel_enemy_icd"),
            wheelVpcf: "particles/econ/items/shredder/hero_shredder_icefx/shredder_chakram_stay_ice.vpcf",
        });
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        this.setThinkRate(-1);
        const p = this.GetParent();
        Tw.getItemEventHub()?.unsubscribeMod(p, this);
        if (this.lastAnchor !== undefined) {
            this.clearOrbitOn(this.lastAnchor);
            this.lastAnchor = undefined;
        }
        if (p !== undefined && !p.IsNull()) {
            this.clearOrbitOn(Oh.resolveTangibleAllyAnchor(p));
        }
        this.activeWheels = 0;
        this.lastDmg = -1;
        this.lastRadius = -1;
    }
}
Oh.registerIntrinsicOverhaulHook("shredder_reactive_armor", "modifier_ot_overhaul_spiked_plating_hook");

// ============================================================================
// 6.2 WINDRANGER — Bladed Fletching (`windrunner_windrun`, KEEP_FIX)
// ============================================================================

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_windrun_ally_buff extends BaseModifier {
    private lastCounterByAtk: Record<number, number | undefined> = {};
    private lastFlourishAt = -99;

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return true;
    }
    GetTexture(): string {
        return "windrunner_windrun";
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        this.lastCounterByAtk = {};
        this.lastFlourishAt = -99;
    }
    DeclareFunctions(): ModifierFunction[] {
        return (BA.windrunBuffFuncs ??= [ModifierFunction.ON_ATTACK_FAIL]);
    }
    OnAttackFail(event: ModifierAttackEvent): void {
        if (!Tw.IS_SRV || event === undefined || event.target !== this.GetParent()) return;
        if (event.fail_type !== AttackRecord.FAIL_TARGET_EVADED) return;
        const wr = this.GetParent();
        const atk = event.attacker;
        const ab = this.GetAbility();
        if (wr === undefined || wr.IsNull() || !wr.IsAlive()) {
            this.Destroy();
            return;
        }
        if (!wr.HasModifier("modifier_windrunner_windrun")) {
            this.Destroy();
            return;
        }
        if (
            atk === undefined ||
            atk.IsNull() ||
            Oh.isUnitDefeatedOrDead(atk) ||
            atk.IsInvulnerable() ||
            atk.IsAttackImmune() ||
            atk.IsBuilding() ||
            atk.IsOther() ||
            atk.GetTeamNumber() === wr.GetTeamNumber() ||
            !Oh.isActiveCombatOrFreePractice(wr)
        ) {
            return;
        }
        const maxCfgRange = Oh.getOverhaulVal(ab, "windrunner_bladed_fletching", "max_range");
        const effMaxRange = math.max(maxCfgRange, wr.Script_GetAttackRange() + 250);
        const wp = wr.GetAbsOrigin();
        const ap = atk.GetAbsOrigin();
        const dx = ap.x - wp.x;
        const dy = ap.y - wp.y;
        if (dx * dx + dy * dy > effMaxRange * effMaxRange) return;

        const atkIdx = Oh.entIdxOf(atk);
        const now = GameRules.GetGameTime();
        const icd = Oh.getOverhaulVal(ab, "windrunner_bladed_fletching", "per_attacker_icd");
        if (now - (this.lastCounterByAtk[atkIdx] ?? -99) < icd) return;
        this.lastCounterByAtk[atkIdx] = now;

        const dmgPct = Oh.getOverhaulVal(ab, "windrunner_bladed_fletching", "counter_atk_dmg_pct");
        const useMods = Oh.getOverhaulVal(ab, "windrunner_bladed_fletching", "proc_attack_modifiers") >= 1;
        if (Oh.fireGuardedAttack(wr, atk, ProcBit.WINDRUN_COUNTER, useMods, dmgPct, false)) {
            const _projRange = Oh.getOverhaulVal(ab, "windrunner_bladed_fletching", "max_range");
            ProjectileManager.CreateTrackingProjectile({
                Target: atk,
                Source: wr,
                Ability: undefined,
                EffectName: "particles/econ/items/windrunner/windranger_arcana/windranger_arcana_base_attack_v2.vpcf",
                iMoveSpeed: _projRange >= 0 ? 1800 : 1800,
                bDodgeable: false,
                bProvidesVision: false,
            });
            if (now - this.lastFlourishAt >= 0.2) {
                this.lastFlourishAt = now;
                const _flIcd = Oh.getOverhaulVal(ab, "windrunner_bladed_fletching", "per_attacker_icd");
                if (_flIcd >= 0) {
                    Oh.burstFx({
                        path: "particles/econ/items/windrunner/windranger_arcana/windranger_arcana_anim_gesture_v2_butterfly.vpcf",
                        ent: wr,
                        pos: wp,
                        owner: wr,
                        extraPosCps: [3],
                    });
                }
            }
        }
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_bladed_fletching_hook extends BaseModifier {
    IsHidden(): boolean {
        return true;
    }
    IsPermanent(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        const hub = Tw.getItemEventHub();
        if (p !== undefined && !p.IsNull() && hub !== undefined) {
            hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onCast, true);
        }
    }
    private onCast(params: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || params.ability.GetAbilityName() !== "windrunner_windrun") return;
        if (params.ability.GetLevel() <= 0 || !Oh.isOverhaulActiveForUnit(p)) return;
        const wrMod = p.FindModifierByName("modifier_windrunner_windrun");
        const fbDur = Oh.getOverhaulVal(params.ability, "windrunner_bladed_fletching", "fallback_duration");
        const wrDur =
            wrMod !== undefined && !wrMod.IsNull() && wrMod.GetRemainingTime() > 0
                ? wrMod.GetRemainingTime()
                : math.max(fbDur, params.ability.GetDuration());
        const recipient = Oh.resolveTangibleAllyAnchor(p);
        if (!recipient.IsNull() && recipient.IsAlive()) {
            recipient.AddNewModifier(p, params.ability, "modifier_ot_overhaul_windrun_ally_buff", { duration: wrDur });
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
}
Oh.registerIntrinsicOverhaulHook("windrunner_windrun", "modifier_ot_overhaul_bladed_fletching_hook");

// ============================================================================
// 11.2 VENOMANCER — Brood Urn (`venomancer_plague_ward`, KEEP_FIX)
// ============================================================================

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_brood_urn_mega_ward extends BaseModifier {
    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "venomancer_plague_ward";
    }
    OnCreated(params?: { merges?: number }): void {
        if (!Tw.IS_SRV) return;
        const merges = math.max(1, math.floor(params?.merges ?? 1));
        this.SetStackCount(merges);
        const p = this.GetParent();
        const ab = this.GetAbility();
        const _cap = Oh.getOverhaulVal(ab, "venomancer_brood_urn", "max_stacks");
        if (p !== undefined && !p.IsNull() && _cap >= 0) {
            const org = p.GetAbsOrigin();
            const drip = Oh.createSpellParticle(
                "particles/econ/items/venomancer/toxicant/venomancer_toxicant_venom_drip.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                fxOwner(this.GetCaster() ?? p),
            );
            ParticleManager.SetParticleControlEnt(drip, 0, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", org, true);
            ParticleManager.SetParticleControlEnt(drip, 3, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", org, true);
            ParticleManager.SetParticleControlEnt(drip, 4, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", org, true);
            this.AddParticle(drip, false, false, -1, false, false);
        }
    }
    OnRefresh(params?: { merges?: number }): void {
        if (!Tw.IS_SRV) return;
        if (params?.merges !== undefined && params.merges > 0) {
            this.SetStackCount(math.floor(params.merges));
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull()) {
            const idx = Oh.entIdxOf(p);
            if (idx >= 0 && UnitStateSoA.wardMerged[idx]?.unit === p) {
                UnitStateSoA.wardMerged[idx] = undefined;
            }
        }
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_brood_urn_hook extends BaseModifier {
    IsHidden(): boolean {
        return true;
    }
    IsPermanent(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        const hub = Tw.getItemEventHub();
        if (p !== undefined && !p.IsNull() && hub !== undefined) {
            hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onCast, true);
        }
    }
    private onCast(params: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
        if (params.ability.GetAbilityName() !== "venomancer_plague_ward" || params.ability.GetLevel() <= 0) return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || !Oh.isOverhaulActiveForUnit(p) || !Oh.isActiveCombatOrFreePractice(p)) {
            return;
        }
        const wardAb = params.ability;
        const castPos = wardAb.GetCursorPosition();
        const mergeRad = Oh.getOverhaulVal(wardAb, "venomancer_brood_urn", "merge_radius");
        const hpPct = Oh.getOverhaulVal(wardAb, "venomancer_brood_urn", "hp_retain_pct") * 0.01;
        const atkPct = Oh.getOverhaulVal(wardAb, "venomancer_brood_urn", "atk_retain_pct") * 0.01;
        const scaleStep = Oh.getOverhaulVal(wardAb, "venomancer_brood_urn", "scale_per_merge");
        const maxScale = Oh.getOverhaulVal(wardAb, "venomancer_brood_urn", "max_model_scale");
        const maxMerges = math.max(1, math.floor(Oh.getOverhaulVal(wardAb, "venomancer_brood_urn", "max_stacks")));
        const wardDur = Oh.posOr(wardAb.GetSpecialValueFor("duration"), 40.0);
        const castHp = wardAb.GetSpecialValueFor("ward_max_health");
        const castAttack = wardAb.GetSpecialValueFor("ward_base_damage");

        Oh.scheduleOverhaulTimer(0.06, () => {
            if (p.IsNull() || !Oh.isActiveCombatOrFreePractice(p)) return undefined;
            const allies = FindUnitsInRadius(
                p.GetTeamNumber(),
                castPos,
                undefined,
                mergeRad + 40,
                UnitTargetTeam.FRIENDLY,
                UnitTargetType.OTHER + UnitTargetType.BASIC,
                UnitTargetFlags.NONE,
                FindOrder.CLOSEST,
                false,
            );
            const anchor = Oh.resolveTangibleAllyAnchor(p);
            const wards: CDOTA_BaseNPC[] = [];
            for (let i = 0; i < allies.length; i++) {
                const u = allies[i];
                if (
                    u !== undefined &&
                    !u.IsNull() &&
                    u.IsAlive() &&
                    string.find(u.GetUnitName(), "plague_ward", 1, true)[0] !== undefined
                ) {
                    const ow = u.GetOwnerEntity();
                    if (ow === p || ow === anchor) {
                        wards.push(u);
                    }
                }
            }
            if (wards.length === 0) return undefined;
            let newest = wards[0];
            let newestTime = newest.GetCreationTime();
            for (let i = 1; i < wards.length; i++) {
                if (wards[i].GetCreationTime() >= newestTime) {
                    newest = wards[i];
                    newestTime = wards[i].GetCreationTime();
                }
            }
            const newestIdx = Oh.entIdxOf(newest);
            const records = UnitStateSoA.wardMerged;
            const previous = records[newestIdx];
            const snapshot = previous?.unit === newest ? previous : undefined;
            const newestPrevM = snapshot?.count ?? 0;
            const hp = snapshot?.hp ?? (castHp > 0 ? castHp : newest.GetMaxHealth());
            const attack =
                snapshot?.attack ??
                (castAttack > 0 ? castAttack : (newest.GetBaseDamageMin() + newest.GetBaseDamageMax()) * 0.5);
            if (wards.length === 1 || newestPrevM >= maxMerges) {
                if (!snapshot) records[newestIdx] = { unit: newest, count: 0, hp, attack };
                return undefined;
            }
            const newestHpScale = newestPrevM > 0 ? 1.0 : hpPct;
            const newestAtkScale = newestPrevM > 0 ? 1.0 : atkPct;
            let sumMaxHp = hp * newestHpScale;
            let sumCurHp = math.min(hp, newest.GetHealth()) * newestHpScale;
            let sumAtk = attack * newestAtkScale;
            let totalMerges = newestPrevM;
            let mergedAny = false;
            const br = Oh.getRosterBridgeLazy();

            for (let i = 0; i < wards.length; i++) {
                const w = wards[i];
                if (w === newest) continue;
                const wIdx = Oh.entIdxOf(w);
                const entry = records[wIdx];
                const prior = entry?.unit === w ? entry : undefined;
                const prevM = prior?.count ?? 0;
                const wMerges = prevM + 1;
                if (totalMerges + wMerges > maxMerges) continue;
                const wHpScale = prevM > 0 ? 1.0 : hpPct;
                const wAtkScale = prevM > 0 ? 1.0 : atkPct;
                const wMaxHp = prior?.hp ?? w.GetMaxHealth();
                const wCurHp = math.max(1, math.min(wMaxHp, w.GetHealth()));
                totalMerges += wMerges;
                sumMaxHp += wMaxHp * wHpScale;
                sumCurHp += wCurHp * wHpScale;
                sumAtk += (prior?.attack ?? (w.GetBaseDamageMin() + w.GetBaseDamageMax()) * 0.5) * wAtkScale;
                mergedAny = true;
                records[wIdx] = undefined;
                Oh.OHS.wardSkipDeathByEnt[wIdx] = w;
                Oh.acquireNoDraw(w, "overhaul_remove");
                br?.safeRemoveEntity(w);
                Oh.OHS.wardSkipDeathByEnt[wIdx] = undefined;
            }
            if (mergedAny && totalMerges > 0 && !newest.IsNull() && newest.IsAlive()) {
                const finalHp = requireNativeStat(math.max(Oh.hook.wardMinHealth, sumMaxHp), "merged ward health");
                const finalAtk = requireNativeStat(math.max(Oh.hook.wardMinAttack, sumAtk), "merged ward attack");
                const preservedCurHp = math.max(1, math.min(finalHp, math.floor(sumCurHp + 0.5)));
                records[newestIdx] = { unit: newest, count: totalMerges, hp: finalHp, attack: finalAtk };
                newest.SetBaseMaxHealth(finalHp);
                newest.SetMaxHealth(finalHp);
                newest.SetHealth(preservedCurHp);
                newest.SetBaseDamageMin(finalAtk);
                newest.SetBaseDamageMax(finalAtk);
                newest.SetModelScale(math.min(maxScale, 1.0 + totalMerges * scaleStep));
                newest.FindModifierByName("modifier_kill")?.SetDuration(wardDur, true);
                newest.AddNewModifier(p, wardAb, "modifier_ot_overhaul_brood_urn_mega_ward", {
                    duration: wardDur,
                    merges: totalMerges,
                });
                const _rad = Oh.getOverhaulVal(wardAb, "venomancer_brood_urn", "merge_radius");
                if (_rad >= 0) {
                    Oh.burstFx({
                        path: "particles/econ/items/venomancer/mechamancer/mechamancer_gale_impact.vpcf",
                        pos: newest.GetAbsOrigin(),
                        owner: p,
                        extraPosCps: [3],
                    });
                }
                Tw.getItemEventHub()?.emitCombatSound("Hero_Venomancer.VenomousGaleImpact", newest, 0.2, 2);
            }
            return undefined;
        });
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
}
Oh.registerIntrinsicOverhaulHook("venomancer_plague_ward", "modifier_ot_overhaul_brood_urn_hook");

// ============================================================================
// 26.1 SVEN — Vigil Warcry & Unbreakable Vanguard (`sven_warcry`, REDESIGN)
// ============================================================================

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_sven_vigil_intimidate extends UnitAmountModifier {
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
        return "sven_warcry";
    }
    OnCreated(params?: { reduc?: number }): void {
        super.OnCreated(params);
        if (!Tw.IS_SRV) return;
        const pct = math.max(0, math.abs(params?.reduc ?? Oh.getOverhaulVal(this.GetAbility(), "sven_frost_warcry", "damage_reduction_pct")));
        this.setAmount(pct);
    }
    OnRefresh(params?: { reduc?: number }): void {
        if (!Tw.IS_SRV) return;
        const pct = math.max(0, math.abs(params?.reduc ?? Oh.getOverhaulVal(this.GetAbility(), "sven_frost_warcry", "damage_reduction_pct")));
        this.setAmount(math.max(this.amount, pct));
    }
    DeclareFunctions(): ModifierFunction[] {
        return (BA.svenIntimidateFuncs ??= [
            ModifierFunction.TOTALDAMAGEOUTGOING_PERCENTAGE,
            ModifierFunction.TOOLTIP,
        ]);
    }
    GetModifierTotalDamageOutgoing_Percentage(): number {
        return -this.amount;
    }
    OnTooltip(): number {
        return this.amount;
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_sven_vigil_vanguard extends UnitAmountModifier {
    private maxWards = 8;
    private hasShard = false;
    private shardReinforcePct = 15;
    private shardBarrierCap = 525;
    private lastBlockFxAt = -99;

    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        if (this.hasShard) return false;
        const p = this.GetParent();
        return !(p !== undefined && !p.IsNull() && p.HasModifier("modifier_item_aghanims_shard"));
    }
    GetTexture(): string {
        return "sven_warcry";
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return (BA.svenVanguardStates ??= {
            [ModifierState.NO_UNIT_COLLISION]: true,
        });
    }
    DeclareFunctions(): ModifierFunction[] {
        return (BA.svenVanguardFuncs ??= [
            ModifierFunction.INCOMING_DAMAGE_CONSTANT,
            ModifierFunction.TOOLTIP,
        ]);
    }
    private readVanguardParams(params?: { wards?: number; shard?: number }): void {
        const ab = this.GetAbility();
        const block = Oh.getOverhaulVal(ab, "sven_frost_warcry", "damage_block");
        this.maxWards = math.max(1, math.floor(Oh.getOverhaulVal(ab, "sven_frost_warcry", "max_stacks")));
        const minW = math.max(1, math.floor(Oh.getOverhaulVal(ab, "sven_frost_warcry", "count")));
        const wantWards = math.max(minW, math.min(this.maxWards, math.floor(params?.wards ?? minW)));
        this.setAmount(block);
        this.SetStackCount(math.max(this.GetStackCount(), wantWards));
        const p = this.GetParent();
        this.hasShard = (params?.shard ?? 0) >= 1 || (p !== undefined && !p.IsNull() && p.HasModifier("modifier_item_aghanims_shard"));
        this.shardReinforcePct = Oh.getOverhaulVal(ab, "sven_frost_warcry", "shield_per_damage_pct");
        const baseBar = Oh.getOverhaulVal(ab, "sven_frost_warcry", "self_barrier");
        const maxBar = Oh.getOverhaulVal(ab, "sven_frost_warcry", "max_shield");
        this.shardBarrierCap = math.max(baseBar, maxBar);
    }
    OnCreated(params?: { wards?: number; shard?: number }): void {
        super.OnCreated(params);
        if (!Tw.IS_SRV) return;
        this.lastBlockFxAt = -99;
        this.readVanguardParams(params);
        const p = this.GetParent();
        const _vanDur = Oh.getOverhaulVal(this.GetAbility(), "sven_frost_warcry", "buff_duration");
        if (p !== undefined && !p.IsNull() && _vanDur >= 0) {
            const org = p.GetAbsOrigin();
            const shieldFx = Oh.createSpellParticle(
                "particles/econ/events/fall_2022/mjollnir/mjollnir_shield_fall2022.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                fxOwner(p),
            );
            ParticleManager.SetParticleControlEnt(shieldFx, 0, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", org, true);
            ParticleManager.SetParticleControl(shieldFx, 1, org);
            ParticleManager.SetParticleControl(shieldFx, 5, org);
            this.AddParticle(shieldFx, false, false, -1, false, false);

            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.subscribeAnyDeath(p, this, this.onAnyDeath);
                hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onMeleeAttackLanded, true);
            }
        }
    }
    OnRefresh(params?: { wards?: number; shard?: number }): void {
        if (!Tw.IS_SRV) return;
        this.readVanguardParams(params);
    }
    GetModifierIncomingDamageConstant(event: ModifierAttackEvent): number {
        if (!Tw.IS_SRV) return 0;
        const stacks = this.GetStackCount();
        if (stacks <= 0 || this.amount <= 0 || event === undefined) return 0;
        if (((event.damage_flags ?? 0) & DamageFlag.HPLOSS) !== 0) return 0;
        const dmg = event.damage ?? 0;
        if (dmg <= 0) return 0;

        this.SetStackCount(stacks - 1);
        const p = this.GetParent();
        const now = GameRules.GetGameTime();
        if (p !== undefined && !p.IsNull() && now - this.lastBlockFxAt >= 0.25) {
            this.lastBlockFxAt = now;
            const rad = Oh.getOverhaulVal(this.GetAbility(), "sven_frost_warcry", "radius");
            const org = p.GetAbsOrigin();
            Oh.burstFx({
                path: "particles/econ/items/sven/dark_carnival/sven_carnival_storm_bolt_projectile_explosion.vpcf",
                pos: org,
                owner: p,
                cp1Pos: Vector(math.min(280, rad * 0.5), 0, 0),
                extraPosCps: [3],
            });
        }
        return -math.min(this.amount, dmg);
    }
    OnTooltip(): number {
        return this.amount;
    }
    private onAnyDeath(deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined): void {
        if (!Tw.IS_SRV || deadUnit === undefined || deadUnit.IsNull()) return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || !p.IsAlive()) return;
        if (deadUnit.GetTeamNumber() === p.GetTeamNumber() || deadUnit.IsOther()) return;
        if (killer === p || (killer !== undefined && !killer.IsNull() && killer.GetOwnerEntity() === p)) {
            const cur = this.GetStackCount();
            if (cur < this.maxWards) {
                this.SetStackCount(cur + 1);
            }
        }
    }
    private onMeleeAttackLanded(params: ModifierAttackEvent): void {
        if (!Tw.IS_SRV || !this.hasShard || this.shardReinforcePct <= 0 || params === undefined) return;
        const p = this.GetParent();
        const tgt = params.target;
        if (
            p === undefined ||
            p.IsNull() ||
            !p.IsAlive() ||
            p.IsRangedAttacker() ||
            tgt === undefined ||
            tgt.IsNull() ||
            tgt.IsBuilding() ||
            tgt.IsOther() ||
            tgt.GetTeamNumber() === p.GetTeamNumber()
        ) {
            return;
        }
        const dmg = params.damage ?? 0;
        if (dmg <= 0) return;
        const addBar = dmg * (this.shardReinforcePct * 0.01);
        const rem = math.max(1.0, this.GetRemainingTime());
        Oh.applyOverhaulAllBarrier(p, p, this.GetAbility(), addBar, rem, this.shardBarrierCap);
    }
    OnDestroy(): void {
        super.OnDestroy();
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_sven_warcry_hook extends BaseModifier {
    IsHidden(): boolean {
        return true;
    }
    IsPermanent(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        const hub = Tw.getItemEventHub();
        if (p !== undefined && !p.IsNull() && hub !== undefined) {
            hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onCast, true);
        }
    }
    private onCast(params: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
        const warcryAb = params.ability;
        if (warcryAb.GetAbilityName() !== "sven_warcry" || warcryAb.GetLevel() <= 0) return;
        const caster = this.GetParent();
        if (
            caster === undefined ||
            caster.IsNull() ||
            !caster.IsAlive() ||
            Tw.isWeakIllusion(caster) ||
            !Oh.isOverhaulActiveForUnit(caster) ||
            !Oh.isActiveCombatOrFreePractice(caster)
        ) {
            return;
        }

        const rawRad = Oh.getOverhaulVal(warcryAb, "sven_frost_warcry", "radius");
        const effRad = Tw.resolveUnitEffectiveRadius(caster, rawRad);
        const intimDur = Oh.getOverhaulVal(warcryAb, "sven_frost_warcry", "debuff_duration");
        const intimPct = Oh.getOverhaulVal(warcryAb, "sven_frost_warcry", "damage_reduction_pct");
        const vanDur = Oh.getOverhaulVal(warcryAb, "sven_frost_warcry", "buff_duration");
        const minWards = Oh.getOverhaulVal(warcryAb, "sven_frost_warcry", "count");
        const maxWards = Oh.getOverhaulVal(warcryAb, "sven_frost_warcry", "max_stacks");
        const org = caster.GetAbsOrigin();

        Oh.burstFx({
            path: "particles/econ/items/sven/sven_cyclopean_marauder/sven_cyclopean_warcry.vpcf",
            pos: org,
            owner: caster,
            cp1Pos: org,
            extraPosCps: [2, 3, 4],
        });
        const _mouthRad = Oh.getOverhaulVal(warcryAb, "sven_frost_warcry", "radius");
        if (_mouthRad >= 0) {
            Oh.burstFx({
                path: "particles/econ/items/sven/dark_carnival/sven_carnival_spell_warcry_mouth.vpcf",
                pos: org,
                owner: caster,
                extraPosCps: [2, 3, 4],
            });
        }

        const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), org, effRad, true);
        let hitCount = 0;
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsBuilding() || e.IsOther() || e.IsMagicImmune()) {
                continue;
            }
            hitCount += 1;
            e.AddNewModifier(caster, warcryAb, "modifier_ot_overhaul_sven_vigil_intimidate", {
                duration: Tw.scaleEnemyDebuffDur(caster, e, intimDur),
                reduc: intimPct,
            });
        }

        const hasShard = caster.HasModifier("modifier_item_aghanims_shard");
        const wards = math.max(minWards, math.min(maxWards, hitCount));
        const warcryMod = caster.FindModifierByName("modifier_sven_warcry");
        const modRem = warcryMod !== undefined && !warcryMod.IsNull() ? warcryMod.GetRemainingTime() : 0;
        const effDur = math.max(modRem, vanDur);
        caster.AddNewModifier(caster, warcryAb, "modifier_ot_overhaul_sven_vigil_vanguard", {
            duration: effDur,
            wards,
            shard: hasShard ? 1 : 0,
        });

        if (hasShard) {
            const baseBar = Oh.getOverhaulVal(warcryAb, "sven_frost_warcry", "self_barrier");
            const maxBar = Oh.getOverhaulVal(warcryAb, "sven_frost_warcry", "max_shield");
            if (baseBar > 0) {
                Oh.applyOverhaulAllBarrier(caster, caster, warcryAb, baseBar, effDur, math.max(baseBar, maxBar));
            }
            Oh.burstFx({
                path: "particles/econ/items/sven/dark_carnival/sven_carnival_warcry_cast_arc_lightning_e_flash.vpcf",
                ent: caster,
                owner: caster,
            });
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
}
Oh.registerIntrinsicOverhaulHook("sven_warcry", "modifier_ot_overhaul_sven_warcry_hook");

// ============================================================================
// 2.1 TIMBERSAW — Saw-Grapple (`ot_shredder_timber_chain`, REDESIGN)
// ============================================================================

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_timber_saw_shield extends AbilityBarrier {
    IsBuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return true;
    }
    GetTexture(): string {
        return "shredder_timber_chain";
    }
    GetEffectName(): string {
        return "particles/econ/events/fall_2022/radiance/radiance_owner_rings_proj_fall2022.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    public addCappedShield(amount: number, maxCap: number): void {
        if (!Tw.IS_SRV || amount <= 0) return;
        const cap = maxCap > 0 ? maxCap : Oh.getOverhaulVal(this.GetAbility(), "shredder_lifeline", "max_shield");
        const nextAmt = cap > 0 ? math.min(cap, this.amount + amount) : this.amount + amount;
        if (nextAmt > this.amount) {
            this.setBarrier(nextAmt);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (BA.sawShieldFuncs ??= [ModifierFunction.INCOMING_DAMAGE_CONSTANT]);
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_timber_chain_dash extends BaseModifierMotionHorizontal {
    private destX = 0;
    private destY = 0;
    private speed = 2400;
    private hitRad = 225;
    private dmg = 0;
    private latchEnt: CDOTA_BaseNPC | undefined;
    private hitMap: Record<number, true | undefined> = {};
    private cancelKey = "";
    private motionApplied = false;

    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    private applyDashParams(params?: {
        tx?: number;
        ty?: number;
        spd?: number;
        rad?: number;
        dmg?: number;
        latch_idx?: number;
    }): void {
        this.destX = params?.tx ?? 0;
        this.destY = params?.ty ?? 0;
        this.speed = math.max(1200, params?.spd ?? 2400);
        this.hitRad = params?.rad ?? 225;
        this.dmg = params?.dmg ?? 0;
        this.latchEnt =
            params?.latch_idx !== undefined && params.latch_idx >= 0
                ? (EntIndexToHScript(params.latch_idx as EntityIndex) as CDOTA_BaseNPC | undefined)
                : undefined;
        this.hitMap = {};
    }
    OnCreated(params?: {
        tx?: number;
        ty?: number;
        spd?: number;
        rad?: number;
        dmg?: number;
        latch_idx?: number;
    }): void {
        if (!Tw.IS_SRV) return;
        this.applyDashParams(params);
        this.motionApplied = false;
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || !this.ApplyHorizontalMotionController()) {
            this.Destroy();
            return;
        }
        this.motionApplied = true;
        this.cancelKey = `timber_chain_${Oh.entIdxOf(p)}`;
        Oh.registerMotionCancelHook(this.cancelKey, () => {
            if (!this.IsNull()) this.Destroy();
        });
    }
    OnRefresh(params?: {
        tx?: number;
        ty?: number;
        spd?: number;
        rad?: number;
        dmg?: number;
        latch_idx?: number;
    }): void {
        if (!Tw.IS_SRV || params === undefined) return;
        this.applyDashParams(params);
    }
    UpdateHorizontalMotion(me: CDOTA_BaseNPC, dt: number): void {
        if (
            !Tw.IS_SRV ||
            me.IsNull() ||
            !me.IsAlive() ||
            me.IsStunned() ||
            me.IsHexed() ||
            me.IsRooted() ||
            me.IsOutOfGame()
        ) {
            this.Destroy();
            return;
        }
        if (this.latchEnt !== undefined && !this.latchEnt.IsNull() && this.latchEnt.IsAlive()) {
            const lp = this.latchEnt.GetAbsOrigin();
            this.destX = lp.x;
            this.destY = lp.y;
        }
        const cur = me.GetAbsOrigin();
        const dx = this.destX - cur.x;
        const dy = this.destY - cur.y;
        const dist = math.sqrt(dx * dx + dy * dy);
        const step = this.speed * dt;
        const ab = this.GetAbility();
        const arrived = dist <= step + 32;
        const nx = arrived ? this.destX : cur.x + (dx / dist) * step;
        const ny = arrived ? this.destY : cur.y + (dy / dist) * step;
        const nextPt = Vector(nx, ny, cur.z + 128);
        const nextPos = Vector(nx, ny, GetGroundHeight(nextPt, me));
        me.SetAbsOrigin(nextPos);

        const enemies = Oh.queryOverhaulEnemies(me.GetTeamNumber(), nextPos, this.hitRad, true);
        for (let i = 0; i < enemies.length; i++) {
            if (this.IsNull() || me.IsNull() || !me.IsAlive()) return;
            const e = enemies[i];
            if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
            const eIdx = Oh.entIdxOf(e);
            if (eIdx >= 0 && this.hitMap[eIdx] !== true) {
                this.hitMap[eIdx] = true;
                Oh.dealOverhaulSpellDamage(me, e, ab, this.dmg, DamageTypes.PURE);
                if (this.IsNull() || me.IsNull() || !me.IsAlive()) return;
                if (ab !== undefined && !ab.IsNull()) {
                    BA.grantSawGuardAndReactiveStacks(me, ab, e);
                }
            }
        }
        if (arrived) {
            if (!this.IsNull() && !me.IsNull() && me.IsAlive() && ab !== undefined && !ab.IsNull()) {
                BA.triggerLifelineArrivalImpact(me, ab, nextPos, this.dmg, this.latchEnt);
            }
            if (!this.IsNull()) {
                this.Destroy();
            }
        }
    }
    OnHorizontalMotionInterrupted(): void {
        this.Destroy();
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        if (this.cancelKey !== "") {
            Oh.registerMotionCancelHook(this.cancelKey, undefined);
        }
        const p = this.GetParent();
        if (this.motionApplied && p !== undefined && !p.IsNull()) {
            this.motionApplied = false;
            p.RemoveHorizontalMotionController(this);
            Tw.getItemEventHub()?.displaceUnitAirSafe(p, p.GetAbsOrigin());
        }
    }
}

@registerAbility()
export class ot_shredder_timber_chain extends BaseAbility {
    GetAOERadius(): number {
        return Oh.getOverhaulVal(this, "shredder_lifeline", "radius");
    }
    OnSpellStart(): void {
        if (!Tw.IS_SRV) return;
        const caster = this.GetCaster();
        if (caster === undefined || caster.IsNull()) return;
        const startPos = caster.GetAbsOrigin();
        const maxRange = math.max(300, this.GetCastRange(startPos, undefined) + caster.GetCastRangeBonus());
        const chainDmg = Oh.getOverhaulVal(this, "shredder_lifeline", "damage");
        const chainRad = Oh.getOverhaulVal(this, "shredder_lifeline", "radius");
        const chainSpd = math.max(1200, Oh.getOverhaulVal(this, "shredder_lifeline", "speed"));
        const latchWidth = math.max(60, Oh.getOverhaulVal(this, "shredder_lifeline", "chain_radius"));
        const distMaxBonusPct = Oh.getOverhaulVal(this, "shredder_lifeline", "distance_damage_pct");

        const cursorPos = this.GetCursorPosition();
        const dx = cursorPos.x - startPos.x;
        const dy = cursorPos.y - startPos.y;
        const rawD = math.sqrt(dx * dx + dy * dy);
        const ux = rawD > 1 ? dx / rawD : caster.GetForwardVector().x;
        const uy = rawD > 1 ? dy / rawD : caster.GetForwardVector().y;
        const clampD = math.min(maxRange, math.max(160, rawD));

        // 1. Latch onto farthest enemy Hero/Boss/Captain along the corridor up to maxRange.
        const corridorEnemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), startPos, maxRange + latchWidth, true);
        let latchedEnemy: CDOTA_BaseNPC | undefined;
        let bestProj = -1;
        const widthSq = latchWidth * latchWidth;
        for (let i = 0; i < corridorEnemies.length; i++) {
            const e = corridorEnemies[i];
            if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsMagicImmune() || e.IsInvulnerable()) continue;
            if (!Oh.countsAsHeroForOverhaul(e, 1)) continue;
            const ep = e.GetAbsOrigin();
            const ex = ep.x - startPos.x;
            const ey = ep.y - startPos.y;
            const proj = ex * ux + ey * uy;
            if (proj < 100 || proj > maxRange) continue;
            const perpX = ex - ux * proj;
            const perpY = ey - uy * proj;
            const effW = latchWidth + e.GetPaddedCollisionRadius();
            if (perpX * perpX + perpY * perpY <= math.max(widthSq, effW * effW) && proj > bestProj) {
                bestProj = proj;
                latchedEnemy = e;
            }
        }

        let latchPos: Vector | undefined;
        if (latchedEnemy !== undefined) {
            latchPos = GetGroundPosition(latchedEnemy.GetAbsOrigin(), caster);
        } else {
            // 2. Binary-search (<= 6 steps) for the farthest traversable ground anchor along [120, clampD].
            const farCand = GetGroundPosition(
                Vector(startPos.x + ux * clampD, startPos.y + uy * clampD, startPos.z),
                caster,
            );
            if (GridNav.IsTraversable(farCand)) {
                latchPos = farCand;
            } else {
                const nearCand = GetGroundPosition(
                    Vector(startPos.x + ux * 120, startPos.y + uy * 120, startPos.z),
                    caster,
                );
                if (GridNav.IsTraversable(nearCand)) {
                    let lo = 120;
                    let hi = clampD;
                    let bestPt = nearCand;
                    for (let step = 0; step < 6; step++) {
                        const mid = (lo + hi) * 0.5;
                        const pt = GetGroundPosition(
                            Vector(startPos.x + ux * mid, startPos.y + uy * mid, startPos.z),
                            caster,
                        );
                        if (GridNav.IsTraversable(pt)) {
                            bestPt = pt;
                            lo = mid;
                        } else {
                            hi = mid;
                        }
                    }
                    latchPos = bestPt;
                }
            }
        }

        if (latchPos === undefined) {
            this.EndCooldown();
            const mc = this.GetManaCost(math.max(0, this.GetLevel() - 1));
            if (mc > 0) caster.GiveMana(mc);
            return;
        }

        const ldx = latchPos.x - startPos.x;
        const ldy = latchPos.y - startPos.y;
        const latchDist = math.sqrt(ldx * ldx + ldy * ldy);
        const chainDur = math.max(0.12, math.min(1.2, latchDist / chainSpd + 0.08));
        const distMult = 1.0 + (distMaxBonusPct * 0.01) * math.min(1.0, latchDist / maxRange);
        const effDmg = chainDmg * distMult;

        Tw.getItemEventHub()?.emitCombatSound("Hero_Shredder.TimberChain.Cast", caster);
        const latchAir = Vector(latchPos.x, latchPos.y, latchPos.z + 64);
        const chainFx = Oh.createSpellParticle(
            "particles/econ/items/shredder/timber_controlled_burn/timber_controlled_burn_timberchain.vpcf",
            ParticleAttachment.CUSTOMORIGIN,
            fxOwner(caster),
        );
        setPfxControlEntAttachment(chainFx, 0, caster, "attach_attack1", startPos);
        ParticleManager.SetParticleControl(chainFx, 1, latchAir);
        ParticleManager.SetParticleControl(chainFx, 2, Vector(chainSpd, 0, 0));
        ParticleManager.SetParticleControl(chainFx, 3, Vector(chainDur, 0, 0));
        ParticleManager.SetParticleControl(chainFx, 4, latchAir);
        Tw.destroyTimedParticle(chainFx, chainDur + 0.1);

        if (Oh.isSyntheticOrProxyCast(caster)) {
            BA.executeSyntheticTimberChainRay(
                caster,
                this,
                startPos,
                latchPos,
                maxRange,
                chainRad,
                effDmg,
                latchedEnemy,
            );
            return;
        }

        caster.AddNewModifier(caster, this, "modifier_ot_overhaul_timber_chain_dash", {
            duration: chainDur + 0.25,
            tx: latchPos.x,
            ty: latchPos.y,
            spd: chainSpd,
            rad: chainRad,
            dmg: effDmg,
            latch_idx: latchedEnemy !== undefined ? latchedEnemy.entindex() : -1,
        });
    }
}
