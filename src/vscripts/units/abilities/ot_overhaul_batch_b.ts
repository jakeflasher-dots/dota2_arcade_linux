import { HealCredit } from "../../shared/health_credit";
import { UnitAmountModifier } from "../../shared/amount_modifier";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports, `0` `try-finally`, `0` monkey-patches)
 * Batch B Overhauls (8 surviving):
 *  - Snapfire (`snapfire_auto_cannon` [RD: Mortimer Siege Rampage])
 *  - Axe (`axe_executioners_whetstone` [RD: Guillotine Rampage], `axe_bloodstained_banner` [KF + Shard + Native Aura])
 *  - Troll Warlord (`troll_psychedelic_salts` [KF: Free Trance + UNSLOWABLE])
 *  - Legion Commander (`lc_cauterizing_brand` [RD: Ironclad Rally + Scepter/Shard])
 *  - Lina (`lina_smoldering_soul` [RD: Fiery Overdrive + Shard])
 *  - Ursa (`ursa_claw_shredder` [RD: DEC-1 Option 3 Rending Claw-Flurry], `ursa_rampaging_claws` [RD: Apex Maul Frenzy + Scepter])
 */

import {
    BaseAbility,
    BaseModifier,
    registerAbility,
    registerModifier,
} from "../../lib/dota_ts_adapter";
import * as Tw from "../../items/ot_timewarped_common";
import { URSA_CUB_ENRAGE } from "../../data/cosmetic_vfx_generated";
import * as Oh from "./ot_overhaul_common";

const MOD_FILE = "units/abilities/ot_overhaul_batch_b.lua";

interface MagmaPoolEntry {
    x: number;
    y: number;
    exp: number;
}

interface PressPrePurgeRec {
    target: CDOTA_BaseNPC | undefined;
    count: number;
    at: number;
}

const BB = {
    mortimerOrderFuncs: undefined as ModifierFunction[] | undefined,
    axeMarkFuncs: undefined as ModifierFunction[] | undefined,
    trollFreeTranceFuncs: undefined as ModifierFunction[] | undefined,
    trollFreeTranceStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    lcImmunityStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    lcHookFuncs: undefined as ModifierFunction[] | undefined,
    ursaRendFuncs: undefined as ModifierFunction[] | undefined,
    bannerTauntStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    tauntHelixAccumByEnt: {} as Record<number, number | undefined>,
    lcPrePurgeByEnt: {} as Record<number, PressPrePurgeRec | undefined>,
};

if (Tw.IS_SRV) {
    Oh.registerRoundCleanupCallback("batch_b", () => {
        BB.tauntHelixAccumByEnt = {};
        BB.lcPrePurgeByEnt = {};
    });
}

function fxOwner(caster: CDOTA_BaseNPC): CDOTA_BaseNPC {
    return Oh.resolveIllusionOwnerHero(caster) ?? caster;
}

function countActiveDebuffs(unit: CDOTA_BaseNPC | undefined): number {
    if (unit === undefined || unit.IsNull()) return 0;
    const mods = unit.FindAllModifiers();
    let count = 0;
    for (let i = 0; i < mods.length; i++) {
        const m = mods[i];
        if (m !== undefined && !m.IsNull() && m.IsDebuff()) {
            count += 1;
        }
    }
    return count;
}

function computeLineSegmentDistSq(
    px: number,
    py: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
): number {
    const vx = x1 - x0;
    const vy = y1 - y0;
    const wx = px - x0;
    const wy = py - y0;
    const c1 = wx * vx + wy * vy;
    if (c1 <= 0) return wx * wx + wy * wy;
    const c2 = vx * vx + vy * vy;
    if (c2 <= c1) {
        const dx = px - x1;
        const dy = py - y1;
        return dx * dx + dy * dy;
    }
    const t = c1 / c2;
    const ex = px - (x0 + t * vx);
    const ey = py - (y0 + t * vy);
    return ex * ex + ey * ey;
}

// ============================================================================
// 5.1 SNAPFIRE — Mortimer Siege Rampage (`snapfire_mortimer_kisses`, REDESIGN)
// ============================================================================

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_mortimer_rampage extends BaseModifier {
    private globCount = 0;
    private lastGlobAt = -99;
    private lastGeyserAt = -99;
    private inBonusDmg = false;
    private pools: MagmaPoolEntry[] = [];

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "snapfire_mortimer_kisses";
    }
    GetEffectName(): string {
        return "particles/econ/items/snapfire/snapfire_fall20_immortal/snapfire_fall20_immortal_lil_buff_exhaust.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        const _pb = Oh.getOverhaulVal(this.GetAbility(), "snapfire_auto_cannon", "point_blank_range");
        this.globCount = 0;
        this.lastGlobAt = -99;
        this.lastGeyserAt = -99;
        this.inBonusDmg = false;
        this.pools = [];
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull() && _pb >= 0) {
            Tw.getItemEventHub()?.subscribeSource(p, "ON_TAKEDAMAGE", this, this.onMortimerDamage, true);
        }
    }
    OnRefresh(): void {
        if (!Tw.IS_SRV) return;
        this.globCount = 0;
        this.lastGlobAt = -99;
        this.lastGeyserAt = -99;
        this.pools = [];
    }
    DeclareFunctions(): ModifierFunction[] {
        return (BB.mortimerOrderFuncs ??= [ModifierFunction.ON_ORDER]);
    }
    OnOrder(params: ModifierUnitEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.unit !== this.GetParent()) return;
        const ot = params.order_type;
        if (ot === UnitOrder.STOP || ot === UnitOrder.HOLD_POSITION) {
            this.Destroy();
        }
    }
    private onMortimerDamage(params: ModifierInstanceEvent): void {
        if (!Tw.IS_SRV || this.inBonusDmg || params === undefined) return;
        const p = this.GetParent();
        const ab = this.GetAbility();
        const victim = params.unit;
        if (
            p === undefined ||
            p.IsNull() ||
            !p.IsAlive() ||
            ab === undefined ||
            ab.IsNull() ||
            victim === undefined ||
            victim.IsNull()
        ) {
            return;
        }
        if (params.inflictor !== ab) return;
        if (((params.damage_flags ?? 0) & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0) return;
        if (!Oh.isActiveCombatOrFreePractice(p) || !Oh.isOverhaulActiveForUnit(p)) return;

        const now = GameRules.GetGameTime();
        const impactRef = Oh.posOr(ab.GetSpecialValueFor("damage_per_impact"), 180);
        const origDmg = params.original_damage ?? params.damage ?? 0;
        // Distinguish glob impact (180/250/320) from magma pool DoT ticks (30/40/50 per 0.5s).
        if (origDmg < impactRef * 0.65 || now - this.lastGlobAt < 0.18) return;

        this.lastGlobAt = now;
        this.globCount += 1;
        const hitPos = victim.GetAbsOrigin();
        const casterPos = p.GetAbsOrigin();

        const everyN = math.max(1, math.floor(Oh.getOverhaulVal(ab, "snapfire_auto_cannon", "nth_shot")));
        const pbRad = Oh.getOverhaulVal(ab, "snapfire_auto_cannon", "point_blank_range");
        const dx = hitPos.x - casterPos.x;
        const dy = hitPos.y - casterPos.y;
        const isPointBlank = dx * dx + dy * dy <= pbRad * pbRad;

        this.inBonusDmg = true;
        if (this.globCount % everyN === 0 || isPointBlank) {
            const swRad = Oh.getOverhaulVal(ab, "snapfire_auto_cannon", "shock_radius");
            const swDmg = Oh.getOverhaulVal(ab, "snapfire_auto_cannon", "shock_damage");
            const kbDist = Oh.getOverhaulVal(ab, "snapfire_auto_cannon", "knockback_dist");
            const kbDur = Oh.getOverhaulVal(ab, "snapfire_auto_cannon", "knockback_dur");

            Oh.burstFx({
                path: "particles/econ/items/snapfire/snapfire_fall20_immortal/snapfire_fall20_immortal_lil_projectile_muzzle_lrg.vpcf",
                pos: casterPos,
                owner: p,
                extraPosCps: [4],
            });
            Tw.getItemEventHub()?.emitCombatSound("Hero_Snapfire.MortimerBlob.Impact", p, 0.2, 2);

            const rushers = Oh.queryOverhaulEnemies(p.GetTeamNumber(), casterPos, swRad, true);
            for (let i = 0; i < rushers.length; i++) {
                const e = rushers[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsMagicImmune()) continue;
                Oh.dealOverhaulSpellDamage(p, e, ab, swDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive() && kbDist > 0 && !Oh.isDisplacementImmuneUnit(e)) {
                    e.AddNewModifier(p, ab, "modifier_knockback", {
                        center_x: casterPos.x,
                        center_y: casterPos.y,
                        center_z: casterPos.z,
                        duration: kbDur,
                        knockback_duration: kbDur,
                        knockback_distance: kbDist,
                        knockback_height: 45,
                        should_stun: 0,
                    });
                }
            }
        }

        // Overlapping magma pools detonate into a Molten Geyser.
        const overlapRad = Oh.getOverhaulVal(ab, "snapfire_auto_cannon", "pool_radius");
        const overlapSq = overlapRad * overlapRad;
        let overlapped = false;
        let write = 0;
        for (let i = 0; i < this.pools.length; i++) {
            const pl = this.pools[i];
            if (pl.exp > now) {
                const pdx = hitPos.x - pl.x;
                const pdy = hitPos.y - pl.y;
                if (pdx * pdx + pdy * pdy <= overlapSq) {
                    overlapped = true;
                }
                this.pools[write] = pl;
                write += 1;
            }
        }
        this.pools.length = write;

        const geyserIcd = Oh.getOverhaulVal(ab, "snapfire_auto_cannon", "icd");
        if (overlapped && now - this.lastGeyserAt >= geyserIcd) {
            this.lastGeyserAt = now;
            const gRad = Oh.getOverhaulVal(ab, "snapfire_auto_cannon", "explosion_radius");
            const gDmg = Oh.getOverhaulVal(ab, "snapfire_auto_cannon", "eruption_damage");
            const gSlow = Oh.getOverhaulVal(ab, "snapfire_auto_cannon", "slow_pct");
            const gSlowDur = Oh.getOverhaulVal(ab, "snapfire_auto_cannon", "slow_duration");
            Oh.burstFx({
                path: "particles/econ/items/snapfire/snapfire_fall20_immortal/snapfire_fall20_immortal_lil_projectile_muzzle_lrg.vpcf",
                pos: hitPos,
                owner: p,
                extraPosCps: [4],
            });
            const gEnemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), hitPos, gRad, true);
            for (let i = 0; i < gEnemies.length; i++) {
                const e = gEnemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsMagicImmune()) continue;
                Oh.dealOverhaulSpellDamage(p, e, ab, gDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    Oh.applyGenericMsSlow(e, p, ab, gSlow, gSlowDur);
                }
            }
        }
        this.inBonusDmg = false;

        const burnDur = math.max(2.0, Oh.posOr(ab.GetSpecialValueFor("burn_ground_duration"), 3.5));
        if (this.pools.length < 12) {
            this.pools.push({ x: hitPos.x, y: hitPos.y, exp: now + burnDur });
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        this.pools.length = 0;
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_auto_cannon_hook extends BaseModifier {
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
            hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onAbilityCast, true);
        }
    }
    private onAbilityCast(params: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
        if (params.ability.GetAbilityName() !== "snapfire_mortimer_kisses") return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || Tw.isWeakIllusion(p) || !Oh.isOverhaulActiveForUnit(p)) return;
        const mortMod = p.FindModifierByName("modifier_snapfire_mortimer_kisses");
        const dur =
            mortMod !== undefined && !mortMod.IsNull() && mortMod.GetRemainingTime() > 0
                ? mortMod.GetRemainingTime() + 1.5
                : math.max(5.5, Oh.posOr(params.ability.GetSpecialValueFor("duration_tooltip"), 5.5)) + 1.5;
        p.AddNewModifier(p, params.ability, "modifier_ot_overhaul_mortimer_rampage", { duration: dur });
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
}
Oh.registerIntrinsicOverhaulHook("snapfire_mortimer_kisses", "modifier_ot_overhaul_auto_cannon_hook");

// ============================================================================
// 7.3 AXE — Guillotine Rampage (`axe_culling_blade`, REDESIGN)
// ============================================================================

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_axe_execution_mark extends UnitAmountModifier {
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
        return "axe_culling_blade";
    }
    OnCreated(params?: { bonus_pct?: number }): void {
        super.OnCreated(params);
        if (!Tw.IS_SRV) return;
        const pct = params?.bonus_pct ?? Oh.getOverhaulVal(this.GetAbility(), "axe_executioners_whetstone", "threshold_pct");
        this.setAmount(math.max(0, pct));
    }
    OnRefresh(params?: { bonus_pct?: number }): void {
        if (!Tw.IS_SRV) return;
        const pct = params?.bonus_pct ?? Oh.getOverhaulVal(this.GetAbility(), "axe_executioners_whetstone", "threshold_pct");
        this.setAmount(math.max(this.amount, pct));
    }
    DeclareFunctions(): ModifierFunction[] {
        return (BB.axeMarkFuncs ??= [ModifierFunction.TOOLTIP]);
    }
    OnTooltip(): number {
        return this.amount;
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_culling_whetstone_hook extends BaseModifier {
    private lastCullHitTargetIdx = -1;
    private lastCullHitAt = -99;

    IsHidden(): boolean {
        return true;
    }
    IsPermanent(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        const hub = Tw.getItemEventHub();
        if (p !== undefined && !p.IsNull() && hub !== undefined) {
            hub.subscribeSource(p, "ON_TAKEDAMAGE", this, this.onDamageDealt, true);
            hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onAbilityCast, true);
        }
    }
    private onDamageDealt(ev: ModifierInstanceEvent): void {
        if (!Tw.IS_SRV || ev === undefined || ev.inflictor === undefined || ev.inflictor.IsNull()) return;
        if (ev.inflictor.GetAbilityName() !== "axe_culling_blade") return;
        if (ev.unit !== undefined && !ev.unit.IsNull()) {
            this.lastCullHitTargetIdx = Oh.entIdxOf(ev.unit);
            this.lastCullHitAt = GameRules.GetGameTime();
        }
    }
    private onAbilityCast(params: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
        if (params.ability.GetAbilityName() !== "axe_culling_blade") return;
        const p = this.GetParent();
        const cullAb = params.ability;
        const target =
            params.target !== undefined && !params.target.IsNull()
                ? params.target
                : cullAb.GetCursorTarget();
        if (
            p === undefined ||
            p.IsNull() ||
            Tw.isWeakIllusion(p) ||
            target === undefined ||
            target.IsNull() ||
            !Oh.isOverhaulActiveForUnit(p) ||
            !Oh.isActiveCombatOrFreePractice(p)
        ) {
            return;
        }

        const targetPos = target.GetAbsOrigin();
        const casterPos = p.GetAbsOrigin();
        const preExecuted = target.IsNull() || !target.IsAlive() || Oh.isUnitDefeatedOrDead(target);
        const hitConfirmed =
            preExecuted ||
            (Oh.entIdxOf(target) === this.lastCullHitTargetIdx && GameRules.GetGameTime() - this.lastCullHitAt <= 0.15);
        if (!hitConfirmed) return;

        const baseThresh = math.max(
            Oh.getOverhaulVal(cullAb, "axe_executioners_whetstone", "kill_threshold"),
            Oh.posOr(cullAb.GetSpecialValueFor("damage"), 0),
        );
        const existingMark = target.FindModifierByName(
            "modifier_ot_overhaul_axe_execution_mark",
        ) as modifier_ot_overhaul_axe_execution_mark | undefined;

        // If target survived native Culling Blade while Marked for Execution, apply raised execute bonus.
        if (!target.IsNull() && target.IsAlive() && existingMark !== undefined && !existingMark.IsNull()) {
            const bonusPct = existingMark.amount;
            const bonusPure = baseThresh * (bonusPct * 0.01);
            existingMark.Destroy();
            if (bonusPure > 0 && target.GetHealth() <= bonusPure) {
                Oh.dealOverhaulSpellDamage(
                    p,
                    target,
                    cullAb,
                    bonusPure,
                    DamageTypes.PURE,
                    DamageFlag.NO_SPELL_AMPLIFICATION,
                );
            }
        }

        const wasExecuted = target.IsNull() || !target.IsAlive() || Oh.isUnitDefeatedOrDead(target);
        if (wasExecuted) {
            const isHeroTarget = Oh.countsAsHeroForOverhaul(target, 1);
            const refundPct = isHeroTarget
                ? Oh.getOverhaulVal(cullAb, "axe_executioners_whetstone", "kill_cdr_pct")
                : Oh.getOverhaulVal(cullAb, "axe_executioners_whetstone", "cdr_refund_pct");
            if (refundPct >= 100) {
                cullAb.EndCooldown();
            } else if (refundPct > 0) {
                const remCd = cullAb.GetCooldownTimeRemaining();
                if (remCd > 0) {
                    cullAb.EndCooldown();
                    cullAb.StartCooldown(remCd * math.max(0, 1.0 - refundPct * 0.01));
                }
            }

            const cleaveRad = Oh.getOverhaulVal(cullAb, "axe_executioners_whetstone", "cleave_radius");
            const cleavePct = Oh.getOverhaulVal(cullAb, "axe_executioners_whetstone", "cleave_pct");
            const cleaveDmg = baseThresh * (cleavePct * 0.01);
            Oh.burstFx({
                path: "particles/econ/items/axe/axe_carnival/axe_carnival_culling_blade_gears.vpcf",
                pos: targetPos,
                owner: p,
            });
            const _cleaveCheck = Oh.getOverhaulVal(cullAb, "axe_executioners_whetstone", "cleave_radius");
            if (_cleaveCheck >= 0) {
                Oh.burstFx({
                    path: "particles/econ/items/axe/ti9_jungle_axe/ti9_axe_attack_smash_blur_parent.vpcf",
                    pos: casterPos,
                    cp1Pos: targetPos,
                    owner: p,
                });
            }
            if (cleaveDmg > 0) {
                const near = Oh.queryOverhaulEnemies(p.GetTeamNumber(), targetPos, cleaveRad, false);
                for (let i = 0; i < near.length; i++) {
                    const e = near[i];
                    if (e === undefined || e === target || e.IsNull() || !e.IsAlive()) continue;
                    Oh.dealOverhaulSpellDamage(
                        p,
                        e,
                        cullAb,
                        cleaveDmg,
                        DamageTypes.PURE,
                        DamageFlag.NO_SPELL_AMPLIFICATION,
                    );
                }
            }
            return;
        }

        // Survived above threshold: carve Marked for Execution on Elite/Boss/Hero targets and refund partial CD.
        if (Oh.countsAsHeroForOverhaul(target, 1)) {
            const markDur = Oh.getOverhaulVal(cullAb, "axe_executioners_whetstone", "mark_duration");
            const markBonusPct = Oh.getOverhaulVal(cullAb, "axe_executioners_whetstone", "threshold_pct");
            const markRefund = Oh.getOverhaulVal(cullAb, "axe_executioners_whetstone", "cooldown_refund");
            target.AddNewModifier(p, cullAb, "modifier_ot_overhaul_axe_execution_mark", {
                duration: Tw.scaleEnemyDebuffDur(p, target, markDur),
                bonus_pct: markBonusPct,
            });
            if (markRefund > 0) {
                const remCd = cullAb.GetCooldownTimeRemaining();
                if (remCd > 0) {
                    cullAb.EndCooldown();
                    cullAb.StartCooldown(remCd * math.max(0, 1.0 - markRefund * 0.01));
                }
            }
            const _markCheck = Oh.getOverhaulVal(cullAb, "axe_executioners_whetstone", "mark_duration");
            if (_markCheck >= 0) {
                Oh.burstFx({
                    path: "particles/econ/items/axe/ti9_jungle_axe/ti9_axe_attack_smash_blur_parent.vpcf",
                    pos: casterPos,
                    cp1Pos: targetPos,
                    owner: p,
                });
            }
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
}
Oh.registerIntrinsicOverhaulHook("axe_culling_blade", "modifier_ot_overhaul_culling_whetstone_hook");

// ============================================================================
// 12.1 TROLL WARLORD — Psychedelic Salts (`troll_warlord_battle_trance`, KEEP_FIX)
// ============================================================================

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_troll_free_trance extends BaseModifier {
    private readonly attackCredit = new HealCredit(this);
    private lsPct = 40;

    IsHidden(): boolean {
        return false;
    }
    IsBuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    IsPurgeException(): boolean {
        return false;
    }
    GetTexture(): string {
        return "troll_warlord_battle_trance";
    }
    GetEffectName(): string {
        return "particles/econ/events/fall_2022/radiance/radiance_owner_proj_fall2022.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    private readLifesteal(params?: { ls?: number }): void {
        const ab = this.GetAbility();
        this.lsPct = params?.ls ?? Oh.getOverhaulVal(ab, "troll_psychedelic_salts", "lifesteal");
    }
    OnCreated(params?: { ls?: number }): void {
        if (!Tw.IS_SRV) return;
        this.readLifesteal(params);
        const p = this.GetParent();
        const hub = Tw.getItemEventHub();
        if (p !== undefined && !p.IsNull() && hub !== undefined) {
            hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
        }
    }
    OnRefresh(params?: { ls?: number }): void {
        if (!Tw.IS_SRV) return;
        this.readLifesteal(params);
    }
    private onAttackLanded(params: ModifierAttackEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
        const dmg = params.damage ?? 0;
        if (dmg <= 0 || this.lsPct <= 0) return;
        const p = this.GetParent();
        if (
            p === undefined ||
            p.IsNull() ||
            !p.IsAlive() ||
            params.target.IsBuilding() ||
            params.target.IsOther() ||
            params.target.GetTeamNumber() === p.GetTeamNumber()
        ) {
            return;
        }
        const heal = dmg * (this.lsPct * 0.01);
        if (heal > 0) {
            this.attackCredit.heal(p, heal, this.GetAbility());
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return (BB.trollFreeTranceStates ??= {
            [ModifierState.UNSLOWABLE]: true,
        });
    }
    DeclareFunctions(): ModifierFunction[] {
        return (BB.trollFreeTranceFuncs ??= [ModifierFunction.MIN_HEALTH]);
    }
    GetMinHealth(): number {
        return 1;
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_psychedelic_salts_hook extends BaseModifier {
    private lastTranceCreation = -1;
    private totalExt = 0;
    private lastCreepBurstAt = -99;

    IsHidden(): boolean {
        return true;
    }
    IsPermanent(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        this.lastCreepBurstAt = -99;
        const p = this.GetParent();
        const hub = Tw.getItemEventHub();
        if (p !== undefined && !p.IsNull() && hub !== undefined) {
            hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onAbilityCast, true);
            hub.subscribeAnyDeath(p, this, this.onAnyDeath);
        }
    }
    private onAbilityCast(params: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
        if (params.ability.GetAbilityName() !== "troll_warlord_battle_trance") return;
        const p = this.GetParent();
        const ab = params.ability;
        if (p === undefined || p.IsNull() || !p.IsAlive() || !Oh.isOverhaulActiveForUnit(p)) return;
        if (Oh.getOverhaulVal(ab, "troll_psychedelic_salts", "retain_control_freedom") < 1) return;

        p.Purge(false, true, false, false, false);
        p.RemoveModifierByName("modifier_troll_warlord_battle_trance");
        if (p.IsNull() || !p.IsAlive()) return;

        const dur = Oh.posOr(
            Oh.posOr(Oh.getOverhaulVal(ab, "troll_psychedelic_salts", "trance_duration"), ab.GetSpecialValueFor("trance_duration")),
            6.5,
        );
        p.AddNewModifier(p, ab, "modifier_ot_overhaul_troll_free_trance", {
            duration: dur,
            ls: Oh.getOverhaulVal(ab, "troll_psychedelic_salts", "lifesteal"),
        });
    }
    private onAnyDeath(deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined): void {
        if (!Tw.IS_SRV || deadUnit === undefined || deadUnit.IsNull()) return;
        const p = this.GetParent();
        const ab = this.GetAbility();
        if (p === undefined || p.IsNull() || ab === undefined || ab.IsNull()) return;
        if (deadUnit.GetTeamNumber() === p.GetTeamNumber() || deadUnit.IsOther()) return;
        if (!Oh.isOverhaulActiveForUnit(p)) return;

        const anchor = Oh.resolveTangibleAllyAnchor(p);
        let tranceMod =
            p.FindModifierByName("modifier_ot_overhaul_troll_free_trance") ??
            p.FindModifierByName("modifier_troll_warlord_battle_trance");
        if ((tranceMod === undefined || tranceMod.IsNull()) && anchor !== p && !anchor.IsNull()) {
            tranceMod =
                anchor.FindModifierByName("modifier_ot_overhaul_troll_free_trance") ??
                anchor.FindModifierByName("modifier_troll_warlord_battle_trance");
        }
        if (tranceMod === undefined || tranceMod.IsNull()) return;

        const ct = tranceMod.GetCreationTime();
        if (math.abs(ct - this.lastTranceCreation) > 0.05) {
            this.lastTranceCreation = ct;
            this.totalExt = 0;
        }

        const isDirectKill =
            killer === p ||
            killer === anchor ||
            (killer !== undefined &&
                !killer.IsNull() &&
                (killer.GetOwnerEntity() === p || killer.GetOwnerEntity() === anchor));
        const assistMult = Oh.getOverhaulVal(ab, "troll_psychedelic_salts", "assist_ext_mult");
        if (!isDirectKill && assistMult <= 0) return;

        const isEliteOrBoss = Oh.countsAsHeroForOverhaul(deadUnit, 1);
        const baseExt = isEliteOrBoss
            ? Oh.getOverhaulVal(ab, "troll_psychedelic_salts", "elite_boss_kill_ext")
            : Oh.getOverhaulVal(ab, "troll_psychedelic_salts", "creep_kill_ext");
        const rawExt = isDirectKill ? baseExt : baseExt * assistMult;
        if (rawExt <= 0) return;

        const maxCap = Oh.getOverhaulVal(ab, "troll_psychedelic_salts", "max_total_duration_cap");
        const baseDur = Oh.posOr(Oh.getOverhaulVal(ab, "troll_psychedelic_salts", "trance_duration"), tranceMod.GetDuration());
        const allow = math.max(0, math.min(rawExt, math.max(0, maxCap - baseDur) - this.totalExt));
        if (allow > 0) {
            this.totalExt += allow;
            tranceMod.SetDuration(math.min(maxCap, tranceMod.GetRemainingTime() + allow), true);
            const now = GameRules.GetGameTime();
            const pos = p.GetAbsOrigin();
            if (isEliteOrBoss) {
                const _ebExt = Oh.getOverhaulVal(ab, "troll_psychedelic_salts", "elite_boss_kill_ext");
                if (_ebExt >= 0) {
                    Oh.burstFx({
                        path: "particles/econ/items/troll_warlord/troll_warlord_ti7_axe/troll_ti7_axe_bash_explosion.vpcf",
                        ent: p,
                        pos,
                        owner: p,
                        extraPosCps: [1, 3],
                    });
                }
            } else if (now - this.lastCreepBurstAt >= 0.25) {
                this.lastCreepBurstAt = now;
                const _crExt = Oh.getOverhaulVal(ab, "troll_psychedelic_salts", "creep_kill_ext");
                if (_crExt >= 0) {
                    Oh.burstFx({
                        path: "particles/econ/items/troll_warlord/troll_warlord_ti7_axe/troll_ti7_axe_bash_explosion_c.vpcf",
                        ent: p,
                        pos,
                        owner: p,
                        extraPosCps: [3],
                    });
                }
            }
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
}
Oh.registerIntrinsicOverhaulHook("troll_warlord_battle_trance", "modifier_ot_overhaul_psychedelic_salts_hook");

// ============================================================================
// 13.1 LEGION COMMANDER — Ironclad Rally (`legion_commander_press_the_attack`, REDESIGN)
// ============================================================================

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_lc_ironclad_immunity extends BaseModifier {
    IsHidden(): boolean {
        return false;
    }
    IsBuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "legion_commander_press_the_attack";
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return (BB.lcImmunityStates ??= {
            [ModifierState.DEBUFF_IMMUNE]: true,
        });
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_lc_cauterizing_brand_buff extends BaseModifier {
    private readonly counterCredit = new HealCredit(this);
    private lastRiposteAt = -99;
    private lastSearFxAt = -99;

    IsHidden(): boolean {
        return false;
    }
    IsBuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return true;
    }
    GetTexture(): string {
        return "legion_commander_press_the_attack";
    }
    GetEffectName(): string {
        return "particles/econ/items/legion/legion_fallen/legion_fallen_press_ribbon_glow.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        this.lastRiposteAt = -99;
        this.lastSearFxAt = -99;
        const _icd = Oh.getOverhaulVal(this.GetAbility(), "lc_cauterizing_brand", "icd");
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull() && _icd >= 0) {
            Tw.getItemEventHub()?.subscribeTarget(p, "ON_ATTACK_LANDED", this, this.onHitReceived, true);
        }
    }
    private onHitReceived(params: ModifierAttackEvent): void {
        if (!Tw.IS_SRV || params === undefined) return;
        const p = this.GetParent();
        const atk = params.attacker;
        const ab = this.GetAbility();
        if (
            p === undefined ||
            p.IsNull() ||
            !p.IsAlive() ||
            ab === undefined ||
            ab.IsNull() ||
            atk === undefined ||
            atk.IsNull() ||
            !atk.IsAlive() ||
            atk.IsBuilding() ||
            atk.IsOther() ||
            atk.IsInvulnerable() ||
            atk.GetTeamNumber() === p.GetTeamNumber()
        ) {
            return;
        }
        if (!Oh.isActiveCombatOrFreePractice(p) || !Oh.isOverhaulActiveForUnit(p)) return;

        const now = GameRules.GetGameTime();
        const icd = Oh.getOverhaulVal(ab, "lc_cauterizing_brand", "icd");
        if (now - this.lastRiposteAt < icd) return;

        const maxR = Oh.getOverhaulVal(ab, "lc_cauterizing_brand", "max_range");
        const pp = p.GetAbsOrigin();
        const ap = atk.GetAbsOrigin();
        const dx = ap.x - pp.x;
        const dy = ap.y - pp.y;
        if (dx * dx + dy * dy > maxR * maxR) return;
        this.lastRiposteAt = now;

        const mocAb = p.FindAbilityByName("legion_commander_moment_of_courage");
        const hasMoc = mocAb !== undefined && !mocAb.IsNull() && mocAb.GetLevel() > 0;
        const baseAtk = p.GetAverageTrueAttackDamage(atk);

        if (hasMoc) {
            const flatDmg = Oh.getOverhaulVal(ab, "lc_cauterizing_brand", "counter_damage");
            const atkPct = Oh.getOverhaulVal(ab, "lc_cauterizing_brand", "counter_atk_dmg_pct");
            const strikeDmg = flatDmg + baseAtk * (atkPct * 0.01);
            Oh.dealOverhaulSpellDamage(p, atk, ab, strikeDmg, DamageTypes.PHYSICAL, DamageFlag.NO_SPELL_AMPLIFICATION);
            const shave = Oh.getOverhaulVal(ab, "lc_cauterizing_brand", "cd_shave_sec");
            const remCd = mocAb.GetCooldownTimeRemaining();
            if (shave > 0 && remCd > 0) {
                mocAb.EndCooldown();
                if (remCd > shave) mocAb.StartCooldown(remCd - shave);
            }
            const mocHook = p.FindModifierByName("modifier_ot_oh_lc_moc_self_hook") as
                | (CDOTA_Buff & { shaveIcdAndAdvance?: (s: number) => void })
                | undefined;
            if (mocHook !== undefined && !mocHook.IsNull() && typeof mocHook.shaveIcdAndAdvance === "function") {
                mocHook.shaveIcdAndAdvance(shave);
            }
        } else {
            // OMG standalone without Moment of Courage: Martial Counter-Strike with lifesteal.
            const omgPct = Oh.getOverhaulVal(ab, "lc_cauterizing_brand", "atk_dmg_pct");
            const lsPct = Oh.getOverhaulVal(ab, "lc_cauterizing_brand", "lifesteal_pct");
            const dealt = Oh.dealOverhaulSpellDamage(
                p,
                atk,
                ab,
                baseAtk * (omgPct * 0.01),
                DamageTypes.PHYSICAL,
                DamageFlag.NO_SPELL_AMPLIFICATION,
            );
            if (dealt > 0 && lsPct > 0 && !p.IsNull() && p.IsAlive()) {
                this.counterCredit.heal(p, dealt * (lsPct * 0.01), ab);
            }
        }

        if (now - this.lastSearFxAt >= 0.2) {
            this.lastSearFxAt = now;
            const _rRange = Oh.getOverhaulVal(ab, "lc_cauterizing_brand", "max_range");
            if (_rRange >= 0) {
                Oh.burstFx({
                    path: "particles/econ/items/legion/dragons_soul/odds/dragons_soul_odds_target.vpcf",
                    pos: pp,
                    cp1Hitloc: atk,
                    owner: p,
                    extraPosCps: [3, 6, 7, 8],
                });
            }
            Tw.getItemEventHub()?.emitCombatSound("Hero_LegionCommander.Courage", p, 0.2, 2);
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_lc_press_hook extends BaseModifier {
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
            hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onAbilityCast, true);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (BB.lcHookFuncs ??= [ModifierFunction.ON_ABILITY_START]);
    }
    OnAbilityStart(params: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
        const lc = this.GetParent();
        if (lc === undefined || lc.IsNull() || params.unit !== lc) return;
        if (params.ability.GetAbilityName() !== "legion_commander_press_the_attack") return;
        const tgt = params.target !== undefined && !params.target.IsNull() ? params.target : lc;
        const lcIdx = Oh.entIdxOf(lc);
        if (lcIdx >= 0) {
            BB.lcPrePurgeByEnt[lcIdx] = {
                target: tgt,
                count: countActiveDebuffs(tgt),
                at: GameRules.GetGameTime(),
            };
        }
    }
    private applyIroncladRallyTo(
        lc: CDOTA_BaseNPC,
        ptaAb: CDOTABaseAbility,
        ally: CDOTA_BaseNPC,
        purgedCount: number,
        hasShard: boolean,
    ): void {
        if (ally.IsNull() || !ally.IsAlive()) return;
        const baseBar = Oh.getOverhaulVal(ptaAb, "lc_cauterizing_brand", "base_barrier_amount");
        const bonusPct = Oh.getOverhaulVal(ptaAb, "lc_cauterizing_brand", "barrier_pct");
        const maxPurges = math.max(0, math.floor(Oh.getOverhaulVal(ptaAb, "lc_cauterizing_brand", "max_stacks")));
        const effPurges = math.min(maxPurges, math.max(0, purgedCount));
        const baseDur = Oh.getOverhaulVal(ptaAb, "lc_cauterizing_brand", "buff_duration");
        const extPer = Oh.getOverhaulVal(ptaAb, "lc_cauterizing_brand", "dur");
        const effDur = baseDur + effPurges * extPer;
        const barAmt = baseBar * (1.0 + effPurges * (bonusPct * 0.01));

        if (barAmt > 0) {
            Oh.applyOverhaulAllBarrier(ally, lc, ptaAb, barAmt, effDur, baseBar * 3.0);
        }
        ally.AddNewModifier(lc, ptaAb, "modifier_ot_overhaul_lc_cauterizing_brand_buff", { duration: effDur });
        if (hasShard) {
            const bkbDur = Oh.getOverhaulVal(ptaAb, "lc_cauterizing_brand", "immune_dur");
            if (bkbDur > 0) {
                ally.AddNewModifier(lc, ptaAb, "modifier_ot_overhaul_lc_ironclad_immunity", { duration: bkbDur });
            }
        }
        const _rallyBar = Oh.getOverhaulVal(ptaAb, "lc_cauterizing_brand", "base_barrier_amount");
        if (_rallyBar >= 0) {
            Oh.burstFx({
                path: "particles/econ/items/legion/legion_dark_carnival/legion_duel_carnival_start_text_burst.vpcf",
                pos: ally.GetAbsOrigin(),
                owner: lc,
            });
        }
    }
    private onAbilityCast(params: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
        if (params.ability.GetAbilityName() !== "legion_commander_press_the_attack") return;
        const lc = this.GetParent();
        const ptaAb = params.ability;
        if (lc === undefined || lc.IsNull() || Tw.isWeakIllusion(lc) || !Oh.isOverhaulActiveForUnit(lc)) return;

        const target =
            params.target !== undefined && !params.target.IsNull() && params.target.IsAlive()
                ? params.target
                : lc;
        const lcIdx = Oh.entIdxOf(lc);
        const rec = lcIdx >= 0 ? BB.lcPrePurgeByEnt[lcIdx] : undefined;
        let purged = 0;
        if (rec !== undefined && GameRules.GetGameTime() - rec.at <= 1.0 && rec.target === target) {
            purged = math.max(0, rec.count - countActiveDebuffs(target));
        }
        if (lcIdx >= 0) BB.lcPrePurgeByEnt[lcIdx] = undefined;

        const hasShard = lc.HasModifier("modifier_item_aghanims_shard");
        const hasScepter = lc.HasScepter();
        this.applyIroncladRallyTo(lc, ptaAb, target, purged, hasShard);
        if (target !== lc) {
            this.applyIroncladRallyTo(lc, ptaAb, lc, 0, hasShard);
        }

        if (hasScepter) {
            const aoeRad = Oh.getOverhaulVal(ptaAb, "lc_cauterizing_brand", "aoe_radius");
            const center = target.GetAbsOrigin();
            const allies = FindUnitsInRadius(
                lc.GetTeamNumber(),
                center,
                undefined,
                aoeRad,
                UnitTargetTeam.FRIENDLY,
                UnitTargetType.HERO + UnitTargetType.BASIC,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
                false,
            );
            for (let i = 0; i < allies.length; i++) {
                const a = allies[i];
                if (a !== undefined && !a.IsNull() && a.IsAlive() && a !== target && a !== lc) {
                    this.applyIroncladRallyTo(lc, ptaAb, a, 0, hasShard);
                }
            }
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
}
Oh.registerIntrinsicOverhaulHook("legion_commander_press_the_attack", "modifier_ot_overhaul_lc_press_hook");

// ============================================================================
// 17.1 LINA — Fiery Overdrive (`lina_fiery_soul`, REDESIGN)
// ============================================================================

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_lina_overdrive_max extends BaseModifier {
    IsHidden(): boolean {
        return false;
    }
    IsBuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "lina_fiery_soul";
    }
    GetEffectName(): string {
        return "particles/econ/items/lina/lina_scarlet_flare/lina_scarlet_flare_foot_flame.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    OnCreated(params?: { stacks?: number }): void {
        if (!Tw.IS_SRV) return;
        const _cd = Oh.getOverhaulVal(this.GetAbility(), "lina_smoldering_soul", "cdr_refund_pct");
        if (_cd >= 0) this.SetStackCount(math.max(1, math.floor(params?.stacks ?? 7)));
    }
    OnRefresh(params?: { stacks?: number }): void {
        if (!Tw.IS_SRV) return;
        if (params?.stacks !== undefined) this.SetStackCount(math.max(1, math.floor(params.stacks)));
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_lina_fiery_soul_hook extends BaseModifier {
    private atkCounter = 0;
    private extraShardStacks = 0;
    private extraShardExpiresAt = 0;
    private lastFlashpointAt = -99;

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
        this.atkCounter = 0;
        this.extraShardStacks = 0;
        this.extraShardExpiresAt = 0;
        this.lastFlashpointAt = -99;
        const p = this.GetParent();
        const hub = Tw.getItemEventHub();
        if (p !== undefined && !p.IsNull() && hub !== undefined) {
            hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
            hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onSpellCast, true);
        }
    }
    private readEffectiveStacks(p: CDOTA_BaseNPC, fsAb: CDOTABaseAbility): { cur: number; max: number; hasShard: boolean } {
        const now = GameRules.GetGameTime();
        const natStacks = p.FindModifierByName("modifier_lina_fiery_soul")?.GetStackCount() ?? 0;
        const baseMax = math.max(1, math.floor(Oh.posOr(fsAb.GetSpecialValueFor("fiery_soul_max_stacks"), 7)));
        const hasShard = p.HasModifier("modifier_item_aghanims_shard");
        if (!hasShard || natStacks <= 0 || now >= this.extraShardExpiresAt) {
            this.extraShardStacks = 0;
        }
        const shardExtra = hasShard
            ? math.max(0, math.floor(Oh.getOverhaulVal(fsAb, "lina_smoldering_soul", "shard_count")))
            : 0;
        return {
            cur: math.min(baseMax + shardExtra, natStacks + this.extraShardStacks),
            max: baseMax + shardExtra,
            hasShard,
        };
    }
    private onSpellCast(params: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
        const p = this.GetParent();
        const fsAb = this.GetAbility();
        const castAb = params.ability;
        if (
            p === undefined ||
            p.IsNull() ||
            fsAb === undefined ||
            fsAb.IsNull() ||
            p.IsIllusion() ||
            p.PassivesDisabled() ||
            castAb.IsItem() ||
            castAb.IsToggle() ||
            !Oh.isOverhaulActiveForUnit(p) ||
            !Oh.isActiveCombatOrFreePractice(p)
        ) {
            return;
        }

        const now = GameRules.GetGameTime();
        const stackDur = math.max(6.0, Oh.posOr(fsAb.GetSpecialValueFor("fiery_soul_stack_duration"), 16.0));
        const natStacks = p.FindModifierByName("modifier_lina_fiery_soul")?.GetStackCount() ?? 0;
        const baseMax = math.max(1, math.floor(Oh.posOr(fsAb.GetSpecialValueFor("fiery_soul_max_stacks"), 7)));
        const hasShard = p.HasModifier("modifier_item_aghanims_shard");
        const shardMaxExtra = hasShard
            ? math.max(0, math.floor(Oh.getOverhaulVal(fsAb, "lina_smoldering_soul", "shard_count")))
            : 0;

        if (hasShard && natStacks >= baseMax && shardMaxExtra > 0) {
            this.extraShardStacks = math.min(shardMaxExtra, this.extraShardStacks + 1);
            this.extraShardExpiresAt = now + stackDur;
        }

        const st = this.readEffectiveStacks(p, fsAb);
        if (st.cur >= st.max) {
            p.AddNewModifier(p, fsAb, "modifier_ot_overhaul_lina_overdrive_max", {
                duration: stackDur,
                stacks: st.cur,
            });
            const fpIcd = Oh.getOverhaulVal(fsAb, "lina_smoldering_soul", "icd");
            if (now - this.lastFlashpointAt >= fpIcd) {
                this.lastFlashpointAt = now;
                const baseRefund = Oh.getOverhaulVal(fsAb, "lina_smoldering_soul", "cdr_refund_pct");
                const shardRefund = hasShard
                    ? Oh.getOverhaulVal(fsAb, "lina_smoldering_soul", "bonus_cdr_pct")
                    : 0;
                const refundFrac = math.min(0.65, (baseRefund + shardRefund) * 0.01);
                const isChargeOrNonCooldown =
                    castAb.IsPassive() ||
                    castAb.IsHidden() ||
                    castAb.IsToggle() ||
                    (typeof castAb.GetMaxAbilityCharges === "function" &&
                        castAb.GetMaxAbilityCharges(math.max(0, castAb.GetLevel() - 1)) > 0);
                if (refundFrac > 0 && !isChargeOrNonCooldown) {
                    const rem = castAb.GetCooldownTimeRemaining();
                    if (rem > 0) {
                        castAb.EndCooldown();
                        castAb.StartCooldown(rem * (1.0 - refundFrac));
                    } else {
                        Oh.scheduleOverhaulTimer(0.03, () => {
                            if (castAb.IsNull()) return undefined;
                            const nextRem = castAb.GetCooldownTimeRemaining();
                            if (nextRem > 0) {
                                castAb.EndCooldown();
                                castAb.StartCooldown(nextRem * (1.0 - refundFrac));
                            }
                            return undefined;
                        });
                    }
                }
            }
        }
    }
    private fireFlameLashBeam(
        p: CDOTA_BaseNPC,
        fsAb: CDOTABaseAbility,
        startPos: Vector,
        dirX: number,
        dirY: number,
        lashLen: number,
        lashWidth: number,
        dmg: number,
        hitSet: Record<number, true | undefined>,
    ): Vector {
        const endPos = Vector(startPos.x + dirX * lashLen, startPos.y + dirY * lashLen, startPos.z);
        const midPos = Vector(startPos.x + dirX * (lashLen * 0.5), startPos.y + dirY * (lashLen * 0.5), startPos.z);
        const _lashW = Oh.getOverhaulVal(fsAb, "lina_smoldering_soul", "width");
        if (_lashW >= 0) {
            Oh.burstFx({
                path: "particles/econ/items/lina/lina_ti7/light_strike_array_pre_ti7_d.vpcf",
                pos: midPos,
                radiusCp: 1,
                radius: math.max(120, _lashW),
                owner: p,
            });
        }
        const candidates = Oh.queryOverhaulEnemies(p.GetTeamNumber(), midPos, lashLen * 0.5 + lashWidth + 60, true);
        const wSq = lashWidth * lashWidth;
        for (let i = 0; i < candidates.length; i++) {
            const e = candidates[i];
            if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsMagicImmune() || e.IsInvulnerable()) continue;
            const eIdx = Oh.entIdxOf(e);
            if (eIdx >= 0 && hitSet[eIdx] === true) continue;
            const ep = e.GetAbsOrigin();
            const dSq = computeLineSegmentDistSq(ep.x, ep.y, startPos.x, startPos.y, endPos.x, endPos.y);
            const effW = lashWidth + e.GetPaddedCollisionRadius();
            if (dSq <= math.max(wSq, effW * effW)) {
                if (eIdx >= 0) hitSet[eIdx] = true;
                Oh.dealOverhaulSpellDamage(p, e, fsAb, dmg, DamageTypes.MAGICAL);
            }
        }
        return endPos;
    }
    private onAttackLanded(params: ModifierAttackEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
        const p = this.GetParent();
        const fsAb = this.GetAbility();
        const tgt = params.target;
        if (
            p === undefined ||
            p.IsNull() ||
            fsAb === undefined ||
            fsAb.IsNull() ||
            p.IsIllusion() ||
            p.PassivesDisabled() ||
            tgt.IsBuilding() ||
            tgt.IsOther() ||
            tgt.IsInvulnerable() ||
            params.attacker !== p
        ) {
            return;
        }
        if (!Oh.isOverhaulActiveForUnit(p) || !Oh.isActiveCombatOrFreePractice(p)) return;

        const st = this.readEffectiveStacks(p, fsAb);
        if (st.cur <= 0) {
            p.RemoveModifierByName("modifier_ot_overhaul_lina_overdrive_max");
            return;
        }
        if (st.cur < st.max) {
            p.RemoveModifierByName("modifier_ot_overhaul_lina_overdrive_max");
        }

        const lowN = math.max(2, math.floor(Oh.getOverhaulVal(fsAb, "lina_smoldering_soul", "attacks_per_proc")));
        const midN = math.max(2, math.floor(Oh.getOverhaulVal(fsAb, "lina_smoldering_soul", "attacks_per_weave")));
        const highN = math.max(1, math.floor(Oh.getOverhaulVal(fsAb, "lina_smoldering_soul", "attacks_per_nova")));
        const needAttacks = st.cur >= 6 ? highN : st.cur >= 3 ? midN : lowN;
        this.atkCounter += 1;
        if (this.atkCounter < needAttacks) return;
        this.atkCounter = 0;

        const atkDmg = math.max(0, params.original_damage ?? params.damage ?? p.GetAverageTrueAttackDamage(tgt));
        const atkPct = Oh.getOverhaulVal(fsAb, "lina_smoldering_soul", "atk_dmg_pct");
        const perStack = Oh.getOverhaulVal(fsAb, "lina_smoldering_soul", "dmg_per_stack");
        const lashLen = Oh.getOverhaulVal(fsAb, "lina_smoldering_soul", "beam_length");
        const lashWidth = Oh.getOverhaulVal(fsAb, "lina_smoldering_soul", "width");
        const lashDmg = atkDmg * (atkPct * 0.01) + st.cur * perStack;
        if (lashDmg <= 0) return;

        const pp = p.GetAbsOrigin();
        const tp = tgt.GetAbsOrigin();
        const dx = tp.x - pp.x;
        const dy = tp.y - pp.y;
        const d = math.sqrt(dx * dx + dy * dy);
        const ux = d > 1 ? dx / d : p.GetForwardVector().x;
        const uy = d > 1 ? dy / d : p.GetForwardVector().y;

        const hitSet: Record<number, true | undefined> = {};
        const endPos = this.fireFlameLashBeam(p, fsAb, tp, ux, uy, lashLen, lashWidth, lashDmg, hitSet);
        Tw.getItemEventHub()?.emitCombatSound("Hero_Lina.DragonSlave", p, 0.2, 2);

        // Aghanim's Shard: Flame-Lash bounces once to the nearest unhit enemy near the lash endpoint.
        if (st.hasShard) {
            const bounceRad = Oh.getOverhaulVal(fsAb, "lina_smoldering_soul", "bounce_radius");
            const near = Oh.queryOverhaulEnemies(p.GetTeamNumber(), endPos, bounceRad, true);
            let bounceTarget: CDOTA_BaseNPC | undefined;
            let bestDsq = 1e18;
            for (let i = 0; i < near.length; i++) {
                const e = near[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsMagicImmune()) continue;
                const eIdx = Oh.entIdxOf(e);
                if (eIdx >= 0 && hitSet[eIdx] === true) continue;
                const ep = e.GetAbsOrigin();
                const bx = ep.x - endPos.x;
                const by = ep.y - endPos.y;
                const dsq = bx * bx + by * by;
                if (dsq < bestDsq) {
                    bestDsq = dsq;
                    bounceTarget = e;
                }
            }
            if (bounceTarget !== undefined) {
                const bp = bounceTarget.GetAbsOrigin();
                const bdx = bp.x - endPos.x;
                const bdy = bp.y - endPos.y;
                const bd = math.sqrt(bdx * bdx + bdy * bdy);
                const bux = bd > 1 ? bdx / bd : ux;
                const buy = bd > 1 ? bdy / bd : uy;
                this.fireFlameLashBeam(p, fsAb, endPos, bux, buy, lashLen, lashWidth, lashDmg, hitSet);
            }
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
}
Oh.registerIntrinsicOverhaulHook("lina_fiery_soul", "modifier_ot_overhaul_lina_fiery_soul_hook");

// ============================================================================
// 26.2 URSA — Claw Shredder (`ursa_overpower`, REDESIGN DEC-1 Option 3)
// ============================================================================

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_ursa_claw_shredder_aura extends BaseModifier {
    IsHidden(): boolean {
        return false;
    }
    IsBuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return true;
    }
    GetTexture(): string {
        return "ursa_overpower";
    }
    GetEffectName(): string {
        return "particles/econ/items/ursa/ursa_razorwyrm/ursa_razorwyrm_ambient_v2_eye_fire.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        const _dmg = Oh.getOverhaulVal(this.GetAbility(), "ursa_claw_shredder", "empowered_hit_damage");
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull() && _dmg >= 0) {
            const opMod = p.FindModifierByName("modifier_ursa_overpower");
            this.SetStackCount(opMod !== undefined && !opMod.IsNull() ? opMod.GetStackCount() : 1);
        }
    }
    OnRefresh(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull()) {
            const opMod = p.FindModifierByName("modifier_ursa_overpower");
            if (opMod !== undefined && !opMod.IsNull()) {
                this.SetStackCount(opMod.GetStackCount());
            }
        }
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_ursa_claw_rend extends UnitAmountModifier {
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
        return "ursa_overpower";
    }
    private addRendStack(params?: { shred?: number; cap?: number }): void {
        const ab = this.GetAbility();
        const perHit = params?.shred ?? Oh.getOverhaulVal(ab, "ursa_claw_shredder", "armor_shred_per_hit");
        const maxS = math.max(1, math.floor(params?.cap ?? Oh.getOverhaulVal(ab, "ursa_claw_shredder", "max_stacks")));
        const nextS = math.min(maxS, this.GetStackCount() + 1);
        this.SetStackCount(nextS);
        this.setAmount(nextS * perHit);
    }
    OnCreated(params?: { shred?: number; cap?: number }): void {
        super.OnCreated(params);
        if (!Tw.IS_SRV) return;
        this.SetStackCount(0);
        this.addRendStack(params);
    }
    OnRefresh(params?: { shred?: number; cap?: number }): void {
        if (!Tw.IS_SRV) return;
        this.addRendStack(params);
    }
    DeclareFunctions(): ModifierFunction[] {
        return (BB.ursaRendFuncs ??= [ModifierFunction.PHYSICAL_ARMOR_BONUS, ModifierFunction.TOOLTIP]);
    }
    GetModifierPhysicalArmorBonus(): number {
        return -this.amount;
    }
    OnTooltip(): number {
        return this.amount;
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_ursa_overpower_hook extends BaseModifier {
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
            hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onOverpowerCast, true);
            hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onEmpoweredHit, true);
            hub.subscribeAnyDeath(p, this, this.onAnyDeath);
        }
    }
    private syncAuraMod(p: CDOTA_BaseNPC, opAb: CDOTABaseAbility): void {
        const opMod = p.FindModifierByName("modifier_ursa_overpower");
        if (opMod !== undefined && !opMod.IsNull() && opMod.GetStackCount() > 0) {
            const rem = opMod.GetRemainingTime() > 0 ? opMod.GetRemainingTime() : 20.0;
            p.AddNewModifier(p, opAb, "modifier_ot_overhaul_ursa_claw_shredder_aura", { duration: rem });
        } else {
            p.RemoveModifierByName("modifier_ot_overhaul_ursa_claw_shredder_aura");
        }
    }
    private onOverpowerCast(params: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
        if (params.ability.GetAbilityName() !== "ursa_overpower") return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || Tw.isWeakIllusion(p) || !Oh.isOverhaulActiveForUnit(p)) return;
        this.syncAuraMod(p, params.ability);
    }
    private onEmpoweredHit(event: ModifierAttackEvent): void {
        if (!Tw.IS_SRV || event === undefined) return;
        const owner = this.GetParent();
        const ab = this.GetAbility();
        const target = event.target;
        if (
            owner === undefined ||
            owner.IsNull() ||
            Tw.isWeakIllusion(owner) ||
            ab === undefined ||
            ab.IsNull() ||
            target === undefined ||
            target.IsNull() ||
            !target.IsAlive() ||
            target.IsBuilding() ||
            target.IsOther() ||
            target.GetTeamNumber() === owner.GetTeamNumber()
        ) {
            return;
        }
        if (!Oh.isOverhaulActiveForUnit(owner) || !Oh.isActiveCombatOrFreePractice(owner)) return;
        const opMod = owner.FindModifierByName("modifier_ursa_overpower");
        const auraCheck = owner.FindModifierByName("modifier_ot_overhaul_ursa_claw_shredder_aura");
        const opAlive = opMod !== undefined && !opMod.IsNull();
        const auraStacks = auraCheck !== undefined && !auraCheck.IsNull() ? auraCheck.GetStackCount() : 0;
        if (!opAlive && auraStacks <= 0) {
            return;
        }

        const flatDmg = Oh.getOverhaulVal(ab, "ursa_claw_shredder", "empowered_hit_damage");
        const atkPct = Oh.getOverhaulVal(ab, "ursa_claw_shredder", "atk_dmg_pct");
        const rawAtk = math.max(0, event.original_damage ?? event.damage ?? owner.GetAverageTrueAttackDamage(target));
        const rendBurst = flatDmg + rawAtk * (atkPct * 0.01);

        if (rendBurst > 0) {
            Oh.dealOverhaulSpellDamage(
                owner,
                target,
                ab,
                rendBurst,
                DamageTypes.PHYSICAL,
                DamageFlag.NO_SPELL_AMPLIFICATION,
            );
        }
        if (!target.IsNull() && target.IsAlive()) {
            const shred = Oh.getOverhaulVal(ab, "ursa_claw_shredder", "armor_shred_per_hit");
            const cap = Oh.getOverhaulVal(ab, "ursa_claw_shredder", "max_stacks");
            const slowPct = Oh.getOverhaulVal(ab, "ursa_claw_shredder", "slow_pct");
            const rendDur = Oh.getOverhaulVal(ab, "ursa_claw_shredder", "debuff_duration");
            target.AddNewModifier(owner, ab, "modifier_ot_overhaul_ursa_claw_rend", {
                duration: Tw.scaleEnemyDebuffDur(owner, target, rendDur),
                shred,
                cap,
            });
            if (!target.IsMagicImmune() && slowPct > 0) {
                Oh.applyGenericMsSlow(target, owner, ab, slowPct, rendDur);
            }
            const _rHit = Oh.getOverhaulVal(ab, "ursa_claw_shredder", "empowered_hit_damage");
            if (_rHit >= 0) {
                Oh.burstFx({
                    path: "particles/econ/items/ursa/ursa_ti10/ursa_ti10_earthshock_aoe_rings.vpcf",
                    ent: target,
                    owner,
                });
            }
        }

        // Sync or clear visual aura once last Overpower stack is spent.
        const auraMod = owner.FindModifierByName("modifier_ot_overhaul_ursa_claw_shredder_aura");
        if (auraMod !== undefined && !auraMod.IsNull()) {
            if (!opAlive) {
                const nextStacks = auraStacks - 1;
                if (nextStacks <= 0) {
                    auraMod.Destroy();
                } else {
                    auraMod.SetStackCount(nextStacks);
                }
            } else {
                const remStacks = opMod.GetStackCount();
                if (remStacks <= 0) {
                    auraMod.Destroy();
                } else {
                    auraMod.SetStackCount(remStacks);
                }
            }
        }
    }
    private onAnyDeath(deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined): void {
        if (!Tw.IS_SRV || deadUnit === undefined || deadUnit.IsNull()) return;
        const p = this.GetParent();
        const opAb = this.GetAbility();
        if (p === undefined || p.IsNull() || Tw.isWeakIllusion(p) || opAb === undefined || opAb.IsNull()) return;
        if (deadUnit.GetTeamNumber() === p.GetTeamNumber() || deadUnit.IsOther()) return;
        if (!Oh.isOverhaulActiveForUnit(p) || !Oh.isActiveCombatOrFreePractice(p)) return;

        const anchor = Oh.resolveTangibleAllyAnchor(p);
        const isOurKill =
            killer === p ||
            killer === anchor ||
            (killer !== undefined &&
                !killer.IsNull() &&
                (killer.GetOwnerEntity() === p || killer.GetOwnerEntity() === anchor));
        if (!isOurKill) return;

        let opMod = p.FindModifierByName("modifier_ursa_overpower");
        if ((opMod === undefined || opMod.IsNull()) && anchor !== p && !anchor.IsNull()) {
            opMod = anchor.FindModifierByName("modifier_ursa_overpower");
        }
        if (opMod === undefined || opMod.IsNull()) return;

        if (Oh.getOverhaulVal(opAb, "ursa_claw_shredder", "refresh_duration_on_kill") >= 1) {
            const fullDur = math.max(opMod.GetRemainingTime(), opAb.GetDuration() > 0 ? opAb.GetDuration() : 20.0);
            opMod.SetDuration(fullDur, true);
        }
        const addS = Oh.getOverhaulVal(opAb, "ursa_claw_shredder", "bonus_stacks_per_kill");
        const capS = Oh.getOverhaulVal(opAb, "ursa_claw_shredder", "max_stack_cap");
        if (addS > 0) {
            opMod.SetStackCount(math.min(capS, opMod.GetStackCount() + addS));
        }
        this.syncAuraMod(p, opAb);
        const _capCheck = Oh.getOverhaulVal(opAb, "ursa_claw_shredder", "max_stack_cap");
        if (_capCheck >= 0) {
            Oh.burstFx({
                path: "particles/econ/items/ursa/ursa_ti10/ursa_ti10_earthshock_impact_ray.vpcf",
                ent: p,
                owner: p,
            });
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
}
Oh.registerIntrinsicOverhaulHook("ursa_overpower", "modifier_ot_overhaul_ursa_overpower_hook");

// ============================================================================
// 26.3 URSA — Apex Maul Frenzy (`ursa_enrage`, REDESIGN)
// ============================================================================

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_ursa_apex_maul extends BaseModifier {
    private lastSweepFxAt = -99;
    private hasCubFx = false;

    IsHidden(): boolean {
        return false;
    }
    IsBuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "ursa_enrage";
    }
    private ensureCubOverlay(p: CDOTA_BaseNPC): void {
        if (this.hasCubFx || !URSA_CUB_ENRAGE) return;
        const _dur = Oh.getOverhaulVal(this.GetAbility(), "ursa_rampaging_claws", "duration");
        const cub = _dur >= 0 ? Oh.getRosterBridgeLazy()?.findDressedAttachment(p, "attach_cub_head_fx") : undefined;
        if (cub !== undefined && !cub.IsNull()) {
            const smoke = Oh.createSpellParticle(
                "particles/econ/items/ursa/ursa_ti10/ursa_ti10_enrage_head_smoke.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                cub,
            );
            ParticleManager.SetParticleControlEnt(
                smoke,
                3,
                cub,
                ParticleAttachment.POINT_FOLLOW,
                "attach_cub_head_fx",
                p.GetAbsOrigin(),
                true,
            );
            this.AddParticle(smoke, false, false, -1, false, false);
            this.hasCubFx = true;
        }
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        this.lastSweepFxAt = -99;
        this.hasCubFx = false;
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull()) {
            this.ensureCubOverlay(p);
            Tw.getItemEventHub()?.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onMaulAttackLanded, true);
        }
    }
    OnRefresh(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull()) {
            this.ensureCubOverlay(p);
        }
    }
    private onMaulAttackLanded(params: ModifierAttackEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
        const p = this.GetParent();
        const ab = this.GetAbility();
        const tgt = params.target;
        if (
            p === undefined ||
            p.IsNull() ||
            !p.IsAlive() ||
            ab === undefined ||
            ab.IsNull() ||
            tgt.IsBuilding() ||
            tgt.IsOther() ||
            tgt.GetTeamNumber() === p.GetTeamNumber()
        ) {
            return;
        }
        if (!Oh.isActiveCombatOrFreePractice(p) || !Oh.isOverhaulActiveForUnit(p)) return;

        const primaryDmg = math.max(0, params.damage ?? 0);
        const rawAtk = math.max(primaryDmg, params.original_damage ?? 0);
        const cleaveRad = Oh.getOverhaulVal(ab, "ursa_rampaging_claws", "cleave_radius");
        const cleavePct = Oh.getOverhaulVal(ab, "ursa_rampaging_claws", "cleave_pct");
        const barPct = Oh.getOverhaulVal(ab, "ursa_rampaging_claws", "shield_per_damage_pct");
        const barMaxHpPct = Oh.getOverhaulVal(ab, "ursa_rampaging_claws", "barrier_max_hp_pct");
        const barDur = Oh.getOverhaulVal(ab, "ursa_rampaging_claws", "barrier_duration");

        const pp = p.GetAbsOrigin();
        const tp = tgt.GetAbsOrigin();
        const fdx = tp.x - pp.x;
        const fdy = tp.y - pp.y;
        const fd = math.sqrt(fdx * fdx + fdy * fdy);
        const ux = fd > 1 ? fdx / fd : p.GetForwardVector().x;
        const uy = fd > 1 ? fdy / fd : p.GetForwardVector().y;

        // 260-degree frontal savage claw cleave (half-angle = 130 deg, cos(130 deg) ~= -0.6428).
        let totalDealt = primaryDmg;
        const cleaveAmt = rawAtk * (cleavePct * 0.01);
        if (cleaveAmt > 0) {
            const near = Oh.queryOverhaulEnemies(p.GetTeamNumber(), pp, cleaveRad, false);
            for (let i = 0; i < near.length; i++) {
                const e = near[i];
                if (e === undefined || e === tgt || e.IsNull() || !e.IsAlive() || e.IsInvulnerable()) continue;
                const ep = e.GetAbsOrigin();
                const ex = ep.x - pp.x;
                const ey = ep.y - pp.y;
                const ed = math.sqrt(ex * ex + ey * ey);
                if (ed <= 90 || (ed > 0 && (ex * ux + ey * uy) / ed >= -0.6428)) {
                    totalDealt += Oh.dealOverhaulSpellDamage(
                        p,
                        e,
                        ab,
                        cleaveAmt,
                        DamageTypes.PHYSICAL,
                        DamageFlag.NO_SPELL_AMPLIFICATION,
                    );
                }
            }
        }

        // Offense-driven feral HP Barrier equal to % of attack + cleave damage dealt.
        const barAdd = totalDealt * (barPct * 0.01);
        if (barAdd > 0 && !p.IsNull() && p.IsAlive()) {
            const scepterMult = p.HasScepter() ? 1.5 : 1.0;
            const barCap = p.GetMaxHealth() * (barMaxHpPct * 0.01) * scepterMult;
            Oh.applyOverhaulAllBarrier(p, p, ab, barAdd, barDur, barCap);
        }

        const now = GameRules.GetGameTime();
        if (now - this.lastSweepFxAt >= 0.2) {
            this.lastSweepFxAt = now;
            const _cRad = Oh.getOverhaulVal(ab, "ursa_rampaging_claws", "cleave_radius");
            if (_cRad >= 0) {
                Oh.burstFx({
                    path: "particles/econ/items/ursa/ursa_swift_claw/ursa_swift_fury_sweep_dim_b_blue.vpcf",
                    pos: pp,
                    owner: p,
                });
            }
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_rampaging_claws_hook extends BaseModifier {
    IsHidden(): boolean {
        return true;
    }
    IsPermanent(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull()) {
            Tw.getItemEventHub()?.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onAbilityCast, true);
        }
    }
    private onAbilityCast(params: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
        if (params.ability.GetAbilityName() !== "ursa_enrage") return;
        const p = this.GetParent();
        const enrageAb = params.ability;
        if (p === undefined || p.IsNull() || Tw.isWeakIllusion(p) || !Oh.isOverhaulActiveForUnit(p)) return;

        const enrage = p.FindModifierByName("modifier_ursa_enrage");
        const cfgDur = Oh.getOverhaulVal(enrageAb, "ursa_rampaging_claws", "duration");
        const dur =
            enrage !== undefined && !enrage.IsNull() && enrage.GetRemainingTime() > 0
                ? enrage.GetRemainingTime()
                : math.max(3.5, cfgDur);
        p.AddNewModifier(p, enrageAb, "modifier_ot_overhaul_ursa_apex_maul", { duration: dur });

        if (p.HasScepter()) {
            const scepBar = Oh.getOverhaulVal(enrageAb, "ursa_rampaging_claws", "self_barrier");
            const barDur = Oh.getOverhaulVal(enrageAb, "ursa_rampaging_claws", "barrier_duration");
            const barMaxHpPct = Oh.getOverhaulVal(enrageAb, "ursa_rampaging_claws", "barrier_max_hp_pct");
            if (scepBar > 0) {
                Oh.applyOverhaulAllBarrier(p, p, enrageAb, scepBar, barDur, p.GetMaxHealth() * (barMaxHpPct * 0.01) * 1.5);
            }
        }
        const _enDur = Oh.getOverhaulVal(enrageAb, "ursa_rampaging_claws", "duration");
        if (_enDur >= 0) {
            Oh.burstFx({
                path: "particles/econ/items/ursa/ursa_ti10/ursa_ti10_earthshock_arc_children.vpcf",
                pos: p.GetAbsOrigin(),
                owner: p,
                extraPosCps: [9],
            });
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
}
Oh.registerIntrinsicOverhaulHook("ursa_enrage", "modifier_ot_overhaul_rampaging_claws_hook");

// ============================================================================
// 7.2 AXE — Bloodstained Banner (`ot_axe_berserkers_call`, KEEP_FIX + Shard + Native Aura)
// ============================================================================

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_banner_battle_hunger extends BaseModifier {
    private dps = 45;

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
        return "axe_battle_hunger";
    }
    OnCreated(params?: { dps?: number }): void {
        if (!Tw.IS_SRV) return;
        this.dps = math.max(0, params?.dps ?? Oh.getOverhaulVal(this.GetAbility(), "axe_bloodstained_banner", "shard_dps"));
        this.StartIntervalThink(1.0);
    }
    OnRefresh(params?: { dps?: number }): void {
        if (!Tw.IS_SRV) return;
        this.dps = math.max(this.dps, params?.dps ?? Oh.getOverhaulVal(this.GetAbility(), "axe_bloodstained_banner", "shard_dps"));
    }
    OnIntervalThink(): void {
        if (!Tw.IS_SRV) return;
        const victim = this.GetParent();
        const caster = this.GetCaster();
        if (victim === undefined || victim.IsNull() || !victim.IsAlive() || caster === undefined || caster.IsNull()) {
            this.Destroy();
            return;
        }
        if (!Oh.isActiveCombatOrFreePractice(victim) || this.dps <= 0) return;
        Oh.dealOverhaulSpellDamage(caster, victim, this.GetAbility(), this.dps, DamageTypes.PHYSICAL);
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_banner_taunt_debuff extends BaseModifier {
    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "axe_berserkers_call";
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return (BB.bannerTauntStates ??= {
            [ModifierState.TAUNTED]: true,
        });
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        const enemy = this.GetParent();
        const axe = this.GetCaster();
        const ab = this.GetAbility();
        if (enemy === undefined || enemy.IsNull() || axe === undefined || axe.IsNull() || !axe.IsAlive()) return;
        enemy.SetForceAttackTarget(axe);

        const bannerMod = axe.FindModifierByName(
            "modifier_ot_overhaul_banner_aura",
        ) as modifier_ot_overhaul_banner_aura | undefined;
        if (bannerMod !== undefined && !bannerMod.IsNull()) {
            bannerMod.onNewEnemyTaunted(enemy, this);
        }
        if (axe.HasModifier("modifier_item_aghanims_shard") && ab !== undefined && !ab.IsNull() && !enemy.IsMagicImmune()) {
            const hDur = Oh.getOverhaulVal(ab, "axe_bloodstained_banner", "debuff_duration");
            const hDps = Oh.getOverhaulVal(ab, "axe_bloodstained_banner", "shard_dps");
            const hSlow = Oh.getOverhaulVal(ab, "axe_bloodstained_banner", "shard_move_slow_pct");
            const scaledDur = Tw.scaleEnemyDebuffDur(axe, enemy, hDur);
            enemy.AddNewModifier(axe, ab, "modifier_ot_overhaul_banner_battle_hunger", {
                duration: scaledDur,
                dps: hDps,
            });
            if (hSlow > 0) {
                Oh.applyGenericMsSlow(enemy, axe, ab, hSlow, hDur);
            }
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Oh.clearForceAttackTargetIfUntaunted(this.GetParent(), "modifier_ot_overhaul_banner_taunt_debuff");
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_banner_aura extends BaseModifier {
    private seenEnemies: Record<number, true | undefined> = {};
    private activeTaunts: CDOTA_Buff[] = [];
    private totalGrantedExt = 0;
    private auraRadius = 315;
    private lastBonusHelixAt = -99;

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "axe_berserkers_call";
    }
    GetEffectName(): string {
        return "particles/econ/items/axe/axe_helm_shoutmask/axe_beserkers_call_buff_shout_mask.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    private readBannerRadius(): number {
        return Oh.posOr(Oh.getOverhaulVal(this.GetAbility(), "axe_bloodstained_banner", "radius"), 315);
    }
    IsAura(): boolean {
        return true;
    }
    GetModifierAura(): string {
        return "modifier_ot_overhaul_banner_taunt_debuff";
    }
    GetAuraRadius(): number {
        return this.auraRadius;
    }
    GetAuraSearchTeam(): UnitTargetTeam {
        return UnitTargetTeam.ENEMY;
    }
    GetAuraSearchType(): UnitTargetType {
        return UnitTargetType.HERO + UnitTargetType.BASIC;
    }
    GetAuraSearchFlags(): UnitTargetFlags {
        return UnitTargetFlags.MAGIC_IMMUNE_ENEMIES;
    }
    GetAuraDuration(): number {
        return 0.1;
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        const ab = this.GetAbility();
        this.seenEnemies = {};
        this.activeTaunts = [];
        this.totalGrantedExt = 0;
        this.lastBonusHelixAt = -99;
        const p = this.GetParent();
        this.auraRadius = Oh.posOr(Oh.getOverhaulVal(ab, "axe_bloodstained_banner", "radius"), 315);
        if (p !== undefined && !p.IsNull()) {
            const mouthFx = Oh.createSpellParticle(
                "particles/econ/items/axe/axe_helm_shoutmask/axe_beserkers_call_buff_shout_mask_mouth.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                fxOwner(p),
            );
            ParticleManager.SetParticleControlEnt(mouthFx, 0, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", p.GetAbsOrigin(), true);
            this.AddParticle(mouthFx, false, false, -1, false, false);
            Tw.getItemEventHub()?.subscribeTarget(p, "ON_ATTACK_LANDED", this, this.onTauntedHitAxe, true);
        }
    }
    OnRefresh(params?: { duration?: number }): void {
        if (!Tw.IS_SRV) return;
        const ab = this.GetAbility();
        this.auraRadius = this.readBannerRadius();
        const maxDurCap = Oh.getOverhaulVal(ab, "axe_bloodstained_banner", "max_duration_cap");
        const reqDur = params?.duration ?? this.GetRemainingTime();
        const cappedDur = math.min(maxDurCap, math.max(this.GetRemainingTime(), reqDur));
        this.SetDuration(cappedDur, true);
    }
    public onNewEnemyTaunted(enemy: CDOTA_BaseNPC, tauntMod: CDOTA_Buff): void {
        if (!Tw.IS_SRV) return;
        this.activeTaunts.push(tauntMod);
        const eIdx = Oh.entIdxOf(enemy);
        if (eIdx < 0 || this.seenEnemies[eIdx] === true) return;
        this.seenEnemies[eIdx] = true;

        const ab = this.GetAbility();
        if (ab === undefined || ab.IsNull()) return;
        const extPer = Oh.getOverhaulVal(ab, "axe_bloodstained_banner", "dur_ext_per_new_enemy");
        const maxDurCap = Oh.getOverhaulVal(ab, "axe_bloodstained_banner", "max_duration_cap");
        const baseDur = Oh.getOverhaulVal(ab, "axe_bloodstained_banner", "aura_base_duration");
        const maxExtra = math.max(0, maxDurCap - baseDur);
        const allowExt = math.max(0, math.min(extPer, maxExtra - this.totalGrantedExt));
        if (allowExt > 0) {
            this.totalGrantedExt += allowExt;
            const nextRem = math.min(maxDurCap, this.GetRemainingTime() + allowExt);
            this.SetDuration(nextRem, true);
        }
    }
    private onTauntedHitAxe(params: ModifierAttackEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.attacker === undefined || params.attacker.IsNull()) return;
        if (params.attacker.IsBuilding() || params.attacker.IsOther()) return;
        const axe = this.GetParent();
        const caster = this.GetCaster() ?? axe;
        const bannerAb = this.GetAbility();
        if (axe === undefined || axe.IsNull() || !axe.IsAlive() || axe.PassivesDisabled()) return;
        if (!params.attacker.HasModifier("modifier_ot_overhaul_banner_taunt_debuff")) return;

        let helixAb = axe.FindAbilityByName("axe_counter_helix");
        if ((helixAb === undefined || helixAb.IsNull() || helixAb.GetLevel() <= 0) && caster !== axe && !caster.IsNull()) {
            helixAb = caster.FindAbilityByName("axe_counter_helix");
        }
        if (helixAb === undefined || helixAb.IsNull() || helixAb.GetLevel() <= 0) return;

        const mult = math.max(1, Oh.getOverhaulVal(bannerAb, "axe_bloodstained_banner", "taunted_helix_hit_mult"));
        const bonusCount = mult - 1;
        if (bonusCount <= 0) return;

        const aIdx = Oh.entIdxOf(axe);
        const rawNeed = helixAb.GetSpecialValueFor("trigger_attacks");
        const needHits = rawNeed > 0 ? rawNeed : 6;
        const bonusIcd = Oh.getOverhaulVal(bannerAb, "axe_bloodstained_banner", "proc_icd");
        const now = GameRules.GetGameTime();
        const nextAcc = (BB.tauntHelixAccumByEnt[aIdx] ?? 0) + bonusCount;
        if (nextAcc >= needHits && now - this.lastBonusHelixAt >= bonusIcd) {
            this.lastBonusHelixAt = now;
            BB.tauntHelixAccumByEnt[aIdx] = nextAcc - needHits;
            const hRad = Oh.posOr(helixAb.GetSpecialValueFor("radius"), 275);
            const hDmg = helixAb.GetSpecialValueFor("damage");

            axe.StartGesture(GameActivity.DOTA_CAST_ABILITY_3);
            const _hIcd = Oh.getOverhaulVal(bannerAb, "axe_bloodstained_banner", "proc_icd");
            if (_hIcd >= 0) {
                Oh.burstFx({
                    path: "particles/econ/items/axe/axe_weapon_bloodchaser/axe_attack_blur_counterhelix_bloodchaser.vpcf",
                    pos: axe.GetAbsOrigin(),
                    owner: axe,
                });
            }
            Tw.getItemEventHub()?.emitCombatSound("Hero_Axe.CounterHelix", axe, 0.15, 2);

            const near = Oh.queryOverhaulEnemies(axe.GetTeamNumber(), axe.GetAbsOrigin(), hRad, false);
            for (let i = 0; i < near.length; i++) {
                Oh.dealOverhaulSpellDamage(axe, near[i], helixAb, hDmg, DamageTypes.PURE);
            }
        } else {
            BB.tauntHelixAccumByEnt[aIdx] = math.min(nextAcc, needHits * 2);
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        for (let i = 0; i < this.activeTaunts.length; i++) {
            const tm = this.activeTaunts[i];
            if (tm !== undefined && !tm.IsNull()) {
                tm.Destroy();
            }
        }
        this.activeTaunts.length = 0;
    }
}

@registerAbility()
export class ot_axe_berserkers_call extends BaseAbility {
    GetAOERadius(): number {
        return Oh.getOverhaulVal(this, "axe_bloodstained_banner", "radius");
    }
    OnSpellStart(): void {
        if (!Tw.IS_SRV) return;
        const caster = this.GetCaster();
        if (caster === undefined || caster.IsNull()) return;
        const anchor = Oh.resolveTangibleAllyAnchor(caster);
        const dur = Oh.getOverhaulVal(this, "axe_bloodstained_banner", "aura_base_duration");
        const _hasShard = caster.HasModifier("modifier_item_aghanims_shard");
        anchor.AddNewModifier(caster, this, "modifier_ot_overhaul_banner_aura", {
            duration: dur,
            shard: _hasShard ? 1 : 0,
        });
        Oh.burstFx({
            path: "particles/econ/items/axe/axe_ti9_immortal/axe_ti9_beserkers_call_owner_aoe_ground_ray_vertical.vpcf",
            pos: anchor.GetAbsOrigin(),
            owner: anchor,
        });
        Tw.getItemEventHub()?.emitCombatSound("Hero_Axe.Berserkers_Call", anchor);
    }
}
