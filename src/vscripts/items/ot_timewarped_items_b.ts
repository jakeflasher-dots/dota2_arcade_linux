import { healFromEffect, releaseHealCredit, takeHealthCost } from "../shared/health_credit";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports) Custom `item_lua` Timewarped Relics (`#17..#24`):
 *  - Core Artifacts (Second Half, `8`): `item_ot_tw_satanic`, `item_ot_tw_radiance`, `item_ot_tw_shivas_guard`,
 *                     `item_ot_tw_dagon_5`, `item_ot_tw_heart`, `item_ot_tw_refresher`,
 *                     `item_ot_tw_sange_and_yasha`, `item_ot_tw_kaya_and_sange`
 */

import { setPfxControlEntHitloc } from "../modifiers/particle_bindings";
import { BaseItem, BaseModifier, registerAbility, registerModifier } from "../lib/dota_ts_adapter";
import { ITEM_BASE_VALUES } from "../shared/item_base_values_generated";
import * as Tw from "./ot_timewarped_common";
import { bindCarrierModifier, unbindCarrierModifier } from "../shared/client_carrier_modifiers";

const MOD_FILE = "items/ot_timewarped_items_b.lua";

/** Single consolidated module state (`1` LuaJIT upvalue across all items & modifiers in Part B). */
const M = {
    enemyScratch: [] as CDOTA_BaseNPC[],
    satanicPassFuncs: undefined as ModifierFunction[] | undefined,
    radiancePassFuncs: undefined as ModifierFunction[] | undefined,
    radianceBurnFuncs: undefined as ModifierFunction[] | undefined,
    radianceMods: Tw.IS_SRV
        ? ((
              globalThis as unknown as {
                  __otRadianceMods?: Set<modifier_ot_tw_radiance_passive>;
              }
          ).__otRadianceMods ??= new Set())
        : undefined,
    shivasPassFuncs: undefined as ModifierFunction[] | undefined,
    shivasAuraFuncs: undefined as ModifierFunction[] | undefined,
    shivasBlastFuncs: undefined as ModifierFunction[] | undefined,
    dagonPassFuncs: undefined as ModifierFunction[] | undefined,
    heartPassFuncs: undefined as ModifierFunction[] | undefined,
    exMachinaPassFuncs: undefined as ModifierFunction[] | undefined,
    snyPassFuncs: undefined as ModifierFunction[] | undefined,
    snyUndyingFuncs: undefined as ModifierFunction[] | undefined,
    snyUndyingStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    knsPassFuncs: undefined as ModifierFunction[] | undefined,
};

if (Tw.IS_SRV) {
    Tw.registerRoundBoundaryHook("ot_tw_radiance", () => {
        const mods = M.radianceMods;
        if (mods === undefined) return;
        let dead: modifier_ot_tw_radiance_passive[] | undefined;
        for (const mod of mods) {
            if (mod.IsNull()) {
                if (dead === undefined) dead = [];
                dead.push(mod);
            } else {
                mod.syncRadianceOwnerFx();
            }
        }
        if (dead !== undefined) {
            for (let i = 0; i < dead.length; i++) mods.delete(dead[i]);
        }
    });
}

// ============================================================================
// 17. `item_ot_tw_satanic` (Passive lifesteal, current-HP damage and a direct attack heal)
// ============================================================================

@registerAbility("item_ot_tw_satanic")
export class item_ot_tw_satanic extends BaseItem {
    GetIntrinsicModifierName(): string {
        return "modifier_ot_tw_satanic_passive";
    }
    OnSpellStart(): void {
        if (!Tw.IS_SRV) return;
        const caster = this.GetCaster();
        if (caster === undefined || caster.IsNull() || !caster.IsAlive()) return;
        caster.Purge(false, true, false, false, false);
        Tw.emitItemSound("DOTA_Item.Satanic.Activate", caster);
        caster.AddNewModifier(caster, this, "modifier_ot_tw_satanic_unholy", {
            duration: Tw.ivAllowZero(this, "unholy_duration"),
        });
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_satanic_passive")
export class modifier_ot_tw_satanic_passive extends Tw.OtItemPassiveBase {
    private statusRes = 0;
    private curHpDmgPct = 0;

    protected cacheSpecials(): void {
        const ab = this.GetAbility();
        this.statusRes = Tw.ivAllowZero(ab, "status_resistance");
        this.curHpDmgPct = Tw.ivAllowZero(ab, "attack_cur_hp_dmg_pct");
    }
    protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
        if (!Tw.isWeakIllusion(parent)) {
            hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onSatanicAttackLanded, true);
        }
    }
    private onSatanicAttackLanded(params: ModifierAttackEvent): void {
        if (!Tw.IS_SRV || params === undefined || !this.isPrimaryFast() || this.curHpDmgPct <= 0) return;
        const p = this.GetParent();
        const tgt = params.target;
        if (
            p === undefined ||
            p.IsNull() ||
            !p.IsAlive() ||
            Tw.isWeakIllusion(p) ||
            p.PassivesDisabled() ||
            p.IsMuted() ||
            !Tw.isEquippedItemActiveUnmuted(p, this.GetAbility()) ||
            params.attacker !== p ||
            tgt === undefined ||
            tgt.IsNull() ||
            !tgt.IsAlive() ||
            tgt.IsBuilding() ||
            tgt.IsOther() ||
            tgt.GetTeamNumber() === p.GetTeamNumber() ||
            !Tw.isCarrierActiveForHubProc(p, tgt)
        ) {
            return;
        }
        const bonusPhys = p.GetHealth() * (this.curHpDmgPct * 0.01);
        if (bonusPhys <= 0) {
            return;
        }
        Tw.playOneShotFollowFx(
            "particles/econ/items/lifestealer/ls_ti9_immortal/ls_ti9_open_wounds_impact.vpcf",
            tgt,
            0.25,
        );
        Tw.dealNoSpellAmpItemDamage(
            p,
            tgt,
            this.GetAbility(),
            bonusPhys,
            DamageTypes.PHYSICAL,
            Tw.itemDamageShare("item_ot_tw_satanic", "attack_cur_hp_dmg_pct"),
            DamageFlag.NO_SPELL_LIFESTEAL,
        );
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.satanicPassFuncs ??= [ModifierFunction.STATUS_RESISTANCE_STACKING]);
    }
    GetModifierStatusResistanceStacking(): number {
        return this.isPrimaryFast() ? this.statusRes : 0;
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_satanic_unholy")
export class modifier_ot_tw_satanic_unholy extends BaseModifier {
    private healPct = 0;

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
        return Tw.resolveItemStemTex("item_ot_tw_satanic", "satanic");
    }
    GetEffectName(): string {
        return "particles/econ/items/lifestealer/lifestealer_immortal_backbone_gold/lifestealer_immortal_backbone_gold_rage.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    GetStatusEffectName(): string {
        return "particles/econ/items/lifestealer/lifestealer_immortal_backbone_gold/status_effect_life_stealer_immortal_rage_gold.vpcf";
    }
    StatusEffectPriority(): ModifierPriority {
        return 18 as ModifierPriority;
    }
    OnCreated(): void {
        this.OnRefresh();
        if (Tw.IS_SRV) Tw.getItemEventHub()?.subscribeSource(this.GetParent(), "ON_TAKEDAMAGE", this, this.onStrike, true, true);
    }
    OnRefresh(): void {
        this.healPct = Tw.ivAllowZero(this.GetAbility(), "unholy_lifesteal_percent");
    }
    OnDestroy(): void {
        if (Tw.IS_SRV) Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
    private onStrike(event: ModifierInstanceEvent): void {
        const p = this.GetParent();
        const victim = event.unit;
        if (!p.IsAlive() || event.attacker !== p || event.damage_category !== DamageCategory.ATTACK ||
            Tw.isWeakIllusion(p) || event.damage <= 0 || Tw.getItemEventHub()?.isReflectOrHpLoss(event.damage_flags) ||
            victim === undefined || victim.IsNull() || victim.IsBuilding() || victim.IsOther() ||
            victim.GetTeamNumber() === p.GetTeamNumber()) return;
        healFromEffect(this, p, event.damage * this.healPct * 0.01, this.GetAbility());
    }
}

// ============================================================================
// 18. `item_ot_tw_radiance` (7.42 +25% Self Evasion + 6.84 700u 75 DPS + 17% Blind Aura)
// ============================================================================

@registerAbility("item_ot_tw_radiance")
export class item_ot_tw_radiance extends BaseItem {
    GetIntrinsicModifierName(): string {
        return "modifier_ot_tw_radiance_passive";
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_radiance_passive")
export class modifier_ot_tw_radiance_passive extends Tw.OtItemAuraPassiveBase {
    private ownerFx?: ParticleID;
    private bonusEvasion = 0;

    protected getDefaultAuraRadius(): number {
        return 0;
    }
    protected cacheSpecials(): void {
        super.cacheSpecials();
        const ab = this.GetAbility();
        this.bonusEvasion = Tw.ivAllowZero(ab, "bonus_evasion");
    }
    private destroyOwnerFx(): void {
        if (this.ownerFx !== undefined) {
            ParticleManager.DestroyParticle(this.ownerFx, false);
            ParticleManager.ReleaseParticleIndex(this.ownerFx);
            this.ownerFx = undefined;
        }
    }
    public syncRadianceOwnerFx(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        const wantFx =
            this.isPrimaryFast() &&
            p !== undefined &&
            !p.IsNull() &&
            p.IsAlive() &&
            !Tw.hasEntFlag(p, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK);

        if (wantFx && this.ownerFx === undefined) {
            const pPos = p!.GetAbsOrigin();
            this.ownerFx = ParticleManager.CreateParticle(
                "particles/econ/events/fall_2022/radiance/radiance_owner_fall2022.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                p!,
            );
            setPfxControlEntHitloc(this.ownerFx, 1, p!, pPos);
        } else if (!wantFx && this.ownerFx !== undefined) {
            this.destroyOwnerFx();
        }
    }
    protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
        hub.subscribeTarget(parent, "ON_DEATH", this, this.onOwnerDeath);
    }
    private onOwnerDeath(): void {
        if (Tw.IS_SRV) this.destroyOwnerFx();
    }
    OnCreated(params: object): void {
        if (Tw.IS_SRV) M.radianceMods?.add(this);
        super.OnCreated(params);
    }
    OnRespawn(event: ModifierUnitEvent): void {
        super.OnRespawn(event);
        if (Tw.IS_SRV && event !== undefined && event.unit === this.GetParent()) {
            this.syncRadianceOwnerFx();
        }
    }
    protected onPrimaryStateChanged(_parent: CDOTA_BaseNPC | undefined, _isPrim: boolean): void {
        if (!Tw.IS_SRV) return;
        this.syncRadianceOwnerFx();
    }
    OnDestroy(): void {
        if (Tw.IS_SRV) {
            M.radianceMods?.delete(this);
            this.destroyOwnerFx();
        }
        super.OnDestroy();
    }
    GetAuraSearchTeam(): UnitTargetTeam {
        return UnitTargetTeam.ENEMY;
    }
    GetModifierAura(): string {
        return "modifier_ot_tw_radiance_burn";
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.radiancePassFuncs ??= [
            ModifierFunction.EVASION_CONSTANT,
            ModifierFunction.ON_RESPAWN,
        ]);
    }
    GetModifierEvasion_Constant(): number {
        return this.isPrimaryFast() ? this.bonusEvasion : 0;
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_radiance_burn")
export class modifier_ot_tw_radiance_burn extends BaseModifier {
    private burnFx?: ParticleID;
    private weakScale = 0;
    private auraDmg = 0;
    private closeRadSq = 0;
    private regenToDpsFrac = 0;
    private blindPct = 0;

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
        return Tw.resolveItemStemTex("item_ot_tw_radiance", "radiance");
    }
    private cacheBurnSpecials(): void {
        const ab = this.GetAbility();
        this.blindPct = Tw.ivAllowZero(ab, "blind_pct");
        if (!Tw.IS_SRV) return;
        this.auraDmg = Tw.ivAllowZero(ab, "aura_damage");
        this.weakScale = Tw.ivAllowZero(ab, "weak_illusion_damage_pct") * 0.01;
        const radius = math.max(0, Tw.ivAllowZero(ab, "close_burn_radius"));
        this.closeRadSq = radius * radius;
        const pct = Tw.ivAllowZero(ab, "regen_to_dps_pct");
        this.regenToDpsFrac = radius > 0 && pct > 0 ? pct * 0.01 : 0;
    }
    private syncBurnSourceAndCp(): void {
        const p = this.GetParent();
        const c = this.GetCaster();
        if (this.burnFx !== undefined && p !== undefined && !p.IsNull()) {
            const anchor = c !== undefined && !c.IsNull() ? c : p;
            setPfxControlEntHitloc(this.burnFx, 1, anchor);
        }
    }
    OnCreated(): void {
        this.cacheBurnSpecials();
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        const c = this.GetCaster();
        if (p !== undefined && !p.IsNull()) {
            const anchor = c !== undefined && !c.IsNull() ? c : p;
            const fx = ParticleManager.CreateParticle(
                "particles/econ/events/seasonal_reward_line_winter_2025/radiance_target_winterrewardline_2025.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                p,
            );
            setPfxControlEntHitloc(fx, 0, p);
            setPfxControlEntHitloc(fx, 1, anchor);
            this.burnFx = fx;
            this.AddParticle(fx, false, false, -1, false, false);
        }
        this.StartIntervalThink(1.0);
    }
    OnRefresh(): void {
        this.cacheBurnSpecials();
        if (Tw.IS_SRV) {
            this.syncBurnSourceAndCp();
        }
    }
    OnDestroy(): void {
        this.burnFx = undefined;
    }
    OnIntervalThink(): void {
        if (!Tw.IS_SRV) return;
        const victim = this.GetParent();
        const caster = this.GetCaster();
        const ab = this.GetAbility();
        if (
            victim === undefined ||
            victim.IsNull() ||
            !victim.IsAlive() ||
            victim.IsMagicImmune() ||
            ab === undefined ||
            ab.IsNull() ||
            caster === undefined ||
            caster.IsNull() ||
            !caster.IsAlive() ||
            Tw.hasEntFlag(caster, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK)
        ) {
            return;
        }
        const hub = Tw.getItemEventHub();
        const inCombat = hub !== undefined ? hub.isUnitInActiveCombat(caster) : true;
        if (!inCombat) {
            return;
        }
        const scale = Tw.isWeakIllusion(caster) ? this.weakScale : 1;
        if (scale <= 0) return;
        if (this.auraDmg > 0) {
            Tw.dealSpellAmpItemDamage(caster, victim, ab, this.auraDmg * scale, DamageTypes.MAGICAL);
        }
        if (this.regenToDpsFrac > 0 && !victim.IsNull() && victim.IsAlive() && !caster.IsNull()) {
            const vPos = victim.GetAbsOrigin();
            const cPos = caster.GetAbsOrigin();
            const dx = vPos.x - cPos.x;
            const dy = vPos.y - cPos.y;
            if (dx * dx + dy * dy <= this.closeRadSq) {
                const regenDps = math.max(0, caster.GetHealthRegen()) * this.regenToDpsFrac;
                if (regenDps > 0) {
                    Tw.dealNoSpellAmpItemDamage(caster, victim, ab, regenDps * scale,
                        DamageTypes.MAGICAL, Tw.itemDamageShare("item_ot_tw_radiance", "regen_to_dps_pct"));
                }
            }
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.radianceBurnFuncs ??= [ModifierFunction.MISS_PERCENTAGE]);
    }
    GetModifierMiss_Percentage(): number {
        return this.blindPct;
    }
}

// ============================================================================
// 19. `item_ot_tw_shivas_guard` (Expanding wave, proximity slow, anti-heal and blast debuff)
// ============================================================================

@registerAbility("item_ot_tw_shivas_guard")
export class item_ot_tw_shivas_guard extends BaseItem {
    GetIntrinsicModifierName(): string {
        return "modifier_ot_tw_shivas_passive";
    }
    OnSpellStart(): void {
        if (!Tw.IS_SRV) return;
        const caster = this.GetCaster();
        if (caster === undefined || caster.IsNull() || !caster.IsAlive()) return;
        const maxRad = Tw.ivAllowZero(this, "blast_radius");
        const speed = Tw.ivAllowZero(this, "blast_speed");
        const dmg = Tw.ivAllowZero(this, "blast_damage");
        const slowDur = Tw.ivAllowZero(this, "blast_slow_duration");
        const ampDur = Tw.ivAllowZero(this, "blast_amp_duration");
        Tw.emitItemSound("DOTA_Item.ShivasGuard.Activate", caster);
        Tw.launchShivaExpandingWave(caster, this, maxRad, speed, dmg, slowDur, ampDur);
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_shivas_passive")
export class modifier_ot_tw_shivas_passive extends Tw.OtItemAuraPassiveBase {
    private bonusAoe = 0;
    private proxRad = 0;
    private proxMaxRed = 0;
    private fullReductionRad = 0;

    protected cacheSpecials(): void {
        super.cacheSpecials();
        const ab = this.GetAbility();
        this.bonusAoe = Tw.ivAllowZero(ab, "bonus_aoe");
        this.proxRad = Tw.ivAllowZero(ab, "aura_radius");
        this.proxMaxRed = math.abs(Tw.ivAllowZero(ab, "prox_max_dmg_reduc_pct"));
        this.fullReductionRad = math.min(this.proxRad, Tw.ivAllowZero(ab, "prox_full_reduction_radius"));
    }
    GetAuraSearchTeam(): UnitTargetTeam {
        return UnitTargetTeam.ENEMY;
    }
    GetAuraSearchFlags(): UnitTargetFlags {
        return UnitTargetFlags.MAGIC_IMMUNE_ENEMIES;
    }
    GetModifierAura(): string {
        return "modifier_ot_tw_shivas_aura";
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.shivasPassFuncs ??= [
            ModifierFunction.AOE_BONUS_CONSTANT_STACKING,
            ModifierFunction.INCOMING_DAMAGE_PERCENTAGE,
        ]);
    }
    GetModifierAoEBonusConstantStacking(): number {
        return this.isPrimaryFast() ? this.bonusAoe : 0;
    }
    GetModifierIncomingDamage_Percentage(event: ModifierAttackEvent): number {
        if (!Tw.IS_SRV || event === undefined || !this.isPrimaryFast() || this.proxRad <= 0 || this.proxMaxRed <= 0) {
            return 0;
        }
        const p = this.GetParent();
        const att = event.attacker;
        if (p === undefined || p.IsNull() || att === undefined || att.IsNull() || att === p || att.GetTeamNumber() === p.GetTeamNumber()) {
            return 0;
        }
        const pPos = p.GetAbsOrigin();
        const aPos = att.GetAbsOrigin();
        const dx = aPos.x - pPos.x;
        const dy = aPos.y - pPos.y;
        const dSq = dx * dx + dy * dy;
        if (dSq >= this.proxRad * this.proxRad) return 0;
        const dist = math.sqrt(dSq);
        const ratio = dist <= this.fullReductionRad ? 1.0 : (this.proxRad - dist) / math.max(1, this.proxRad - this.fullReductionRad);
        return -(this.proxMaxRed * ratio);
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_shivas_aura")
export class modifier_ot_tw_shivas_aura extends BaseModifier {
    private auraAsSlow = 0;
    private proxRad = 0;
    private fullReductionRad = 0;
    private proxMaxSlowFlat = 0;
    private proxMaxSlowPct = 0;
    private proxMinHealRed = 0;
    private proxMaxHealRed = 0;
    private proxCacheFrame = -1;
    private proxCacheRatio = 0;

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
        return Tw.resolveItemStemTex("item_ot_tw_shivas_guard", "shivas_guard");
    }
    private cacheShivasAuraSpecials(): void {
        const ab = this.GetAbility();
        this.auraAsSlow = math.abs(Tw.ivAllowZero(ab, "aura_attack_speed"));
        this.proxRad = Tw.ivAllowZero(ab, "aura_radius");
        this.fullReductionRad = math.max(0, math.min(this.proxRad, Tw.ivAllowZero(ab, "prox_full_reduction_radius")));
        this.proxMaxSlowFlat = math.abs(Tw.ivAllowZero(ab, "prox_max_slow_flat"));
        this.proxMaxSlowPct = math.abs(Tw.ivAllowZero(ab, "prox_max_slow_pct"));
        this.proxMinHealRed = math.abs(
            Tw.ivAllowZero(ab, "prox_min_heal_reduc_pct"),
        );
        this.proxMaxHealRed = math.abs(Tw.ivAllowZero(ab, "prox_max_heal_reduc_pct"));
        this.proxCacheFrame = -1;
    }
    private computeProximityRatio(): number {
        if (this.proxRad <= 0) return 0;
        const frame = GetFrameCount();
        if (frame === this.proxCacheFrame) return this.proxCacheRatio;
        this.proxCacheFrame = frame;
        const victim = this.GetParent();
        const caster = this.GetCaster();
        if (victim === undefined || victim.IsNull() || caster === undefined || caster.IsNull()) {
            this.proxCacheRatio = 0;
            return 0;
        }
        const vPos = victim.GetAbsOrigin();
        const cPos = caster.GetAbsOrigin();
        const dx = vPos.x - cPos.x;
        const dy = vPos.y - cPos.y;
        const dSq = dx * dx + dy * dy;
        if (dSq >= this.proxRad * this.proxRad) {
            this.proxCacheRatio = 0;
            return 0;
        }
        const dist = math.sqrt(dSq);
        const ratio =
            dist <= this.fullReductionRad
                ? 1.0
                : math.max(0, math.min(1, (this.proxRad - dist) / math.max(1, this.proxRad - this.fullReductionRad)));
        this.proxCacheRatio = ratio;
        return ratio;
    }
    private computeHealReduction(): number {
        const ratio = this.computeProximityRatio();
        return -(this.proxMinHealRed + (this.proxMaxHealRed - this.proxMinHealRed) * ratio);
    }
    OnCreated(): void {
        this.cacheShivasAuraSpecials();
    }
    OnRefresh(): void {
        this.cacheShivasAuraSpecials();
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.shivasAuraFuncs ??= [
            ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
            Tw.MODIFIER_PROPERTY_RESTORATION_AMPLIFICATION,
            ModifierFunction.MOVESPEED_BONUS_CONSTANT,
            ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
        ]);
    }
    GetModifierMoveSpeedBonus_Constant(): number {
        const ratio = this.computeProximityRatio();
        return ratio > 0 ? -this.proxMaxSlowFlat * ratio : 0;
    }
    GetModifierMoveSpeedBonus_Percentage(): number {
        const ratio = this.computeProximityRatio();
        return ratio > 0 ? -this.proxMaxSlowPct * ratio : 0;
    }
    GetModifierAttackSpeedBonus_Constant(): number {
        return -this.auraAsSlow;
    }
    GetModifierPropertyRestorationAmplification(): number {
        return this.computeHealReduction();
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_shivas_blast_slow")
export class modifier_ot_tw_shivas_blast_slow extends BaseModifier {
    private blastSlow = 0;
    private spellAmp = 0;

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
        return Tw.resolveItemStemTex("item_ot_tw_shivas_guard", "shivas_guard");
    }
    private cacheBlastParams(params?: { slow_dur?: number }): void {
        const ab = this.GetAbility();
        this.blastSlow = math.abs(Tw.ivAllowZero(ab, "blast_movement_speed"));
        this.spellAmp = Tw.ivAllowZero(ab, "blast_spell_amp");
        if (Tw.IS_SRV) {
            const slowDur = params?.slow_dur ?? Tw.ivAllowZero(ab, "blast_slow_duration");
            this.SetStackCount(slowDur > 0.05 ? 1 : 0);
            if (slowDur > 0.05 && slowDur < this.GetDuration() - 0.05) {
                this.StartIntervalThink(slowDur);
            } else {
                this.StartIntervalThink(-1);
            }
        }
    }
    OnCreated(params: { slow_dur?: number }): void {
        this.cacheBlastParams(params);
    }
    OnRefresh(params: { slow_dur?: number }): void {
        this.cacheBlastParams(params);
    }
    OnIntervalThink(): void {
        if (Tw.IS_SRV) {
            this.SetStackCount(0);
            this.StartIntervalThink(-1);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.shivasBlastFuncs ??= [
            ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
            ModifierFunction.INCOMING_DAMAGE_PERCENTAGE,
        ]);
    }
    GetModifierMoveSpeedBonus_Percentage(): number {
        return this.GetStackCount() > 0 ? -this.blastSlow : 0;
    }
    GetModifierIncomingDamage_Percentage(event: ModifierAttackEvent): number {
        if (!Tw.IS_SRV) {
            return this.spellAmp;
        }
        return event !== undefined && event.inflictor !== undefined ? this.spellAmp : 0;
    }
}

// ============================================================================
// 20. `item_ot_tw_dagon_5` (TI7 Dagon + Skywrath Arcana Heal + SoA Spell Lifesteal)
// ============================================================================

@registerAbility("item_ot_tw_dagon_5")
export class item_ot_tw_dagon_5 extends BaseItem {
    // Only the largest paid cast since the last discharge counts. The AI reads the same bank.
    public peakCost = 0;
    public peakEpoch = -1;
    GetIntrinsicModifierName(): string {
        return "modifier_ot_tw_dagon_5_passive";
    }
    CastFilterResultTarget(target: CDOTA_BaseNPC): UnitFilterResult {
        return Tw.filterEnemyUnitTarget(this.GetCaster(), target, Tw.isBossConstructTarget(target));
    }
    OnSpellStart(): void {
        if (!Tw.IS_SRV) return;
        const caster = this.GetCaster();
        const target = this.GetCursorTarget();
        if (caster === undefined || caster.IsNull() || target === undefined || target.IsNull() || !target.IsAlive()) {
            return;
        }
        const cost = this.peakEpoch === Tw.itemRoundEpoch() ? this.peakCost : 0;
        const burst = Tw.ivAllowZero(this, "damage") + cost * Tw.ivAllowZero(this, "charge_pct") * 0.01;
        const healPct = Tw.ivAllowZero(this, "dagon_heal_pct") * 0.01;

        const beam = ParticleManager.CreateParticle(
            "particles/econ/events/ti7/dagon_ti7.vpcf",
            ParticleAttachment.POINT_FOLLOW,
            caster,
        );
        ParticleManager.SetParticleControlEnt(
            beam,
            0,
            caster,
            ParticleAttachment.POINT_FOLLOW,
            "attach_attack1",
            caster.GetAbsOrigin(),
            true,
        );
        setPfxControlEntHitloc(beam, 1, target);
        ParticleManager.SetParticleControl(beam, 2, Vector(burst, 0, 0));
        ParticleManager.ReleaseParticleIndex(beam);
        Tw.emitItemSound("DOTA_Item.Dagon.Activate", caster);

        if (target.TriggerSpellAbsorb(this)) {
            return;
        }
        this.peakCost = 0;
        Tw.emitItemSound("DOTA_Item.Dagon5.Target", target);

        if (Tw.isWeakIllusion(target) && !Tw.hasEntFlag(target, Tw.TwUnitFlag.PERSISTENT | Tw.TwUnitFlag.IS_COMMANDER)) {
            const illuHeal =
                math.min(burst * Tw.getCarrierFullItemPotencyMult(caster, "item_ot_tw_dagon_5", Tw.itemDamageShare("item_ot_tw_dagon_5", "damage")), target.GetHealth()) *
                healPct;
            if (illuHeal > 0 && caster.IsAlive()) {
                caster.Heal(illuHeal, this);
                Tw.playOneShotFollowFx(
                    "particles/econ/items/skywrath_mage/skywrath_arcana/skywrath_arcana_spell_lifesteal_v2.vpcf",
                    caster,
                );
            }
            target.Kill(this, caster);
            return;
        }

        const dealt = Tw.dealSpellAmpItemDamage(
            caster,
            target,
            this,
            burst,
            DamageTypes.MAGICAL,
            DamageFlag.NO_SPELL_LIFESTEAL,
        );
        const healAmt = dealt * healPct;
        if (healAmt > 0 && caster.IsAlive()) {
            caster.Heal(healAmt, this);
            Tw.playOneShotFollowFx(
                "particles/econ/items/skywrath_mage/skywrath_arcana/skywrath_arcana_spell_lifesteal_v2.vpcf",
                caster,
            );
        }
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_dagon_5_passive")
export class modifier_ot_tw_dagon_5_passive extends Tw.OtItemPassiveBase {
    private castRangeBonus = 0;
    private attackCost = 0;
    private bonusPotency = 0;
    private appliedPotFrac = 0;
    private appliedPotEntIdx = -1;

    protected cacheSpecials(): void {
        if (!Tw.IS_SRV) bindCarrierModifier(this, "dagon");
        const ab = this.GetAbility();
        this.castRangeBonus = Tw.ivAllowZero(ab, "cast_range_bonus");
        this.bonusPotency = Tw.ivAllowZero(ab, "bonus_potency");
        this.attackCost = Tw.ivAllowZero(ab, "attack_cost_pct");
    }
    protected bindPrimaryHubSubscriptions(p: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
        if (!p.IsIllusion()) hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.storeCost);
    }
    private storeCost(event: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || !this.isPrimaryFast()) return;
        const p = this.GetParent();
        const spell = event.ability;
        const item = this.GetAbility() as item_ot_tw_dagon_5 | undefined;
        if (event.unit !== p || !p.IsAlive() || p.PassivesDisabled() || p.IsMuted() ||
            !Tw.isEquippedItemActiveUnmuted(p, item) || !spell || spell.IsNull() || spell.IsItem() ||
            spell.IsToggle() || spell.IsPassive()) return;
        const cost = Tw.itemProcManaCost(spell);
        if (cost <= 0) return;
        const epoch = Tw.itemRoundEpoch();
        item.peakCost = item.peakEpoch === epoch ? math.max(item.peakCost, cost) : cost;
        item.peakEpoch = epoch;
    }
    private syncDagonPotency(parent: CDOTA_BaseNPC | undefined, active: boolean): void {
        if (!Tw.IS_SRV) return;
        const nextIdx =
            parent !== undefined && !parent.IsNull() ? Tw.uEntIdx(parent) : (this.cachedParentEntIdx ?? -1);
        const wantFrac =
            active &&
            parent !== undefined &&
            !parent.IsNull() &&
            !Tw.isWeakIllusion(parent) &&
            this.bonusPotency > 0
                ? this.bonusPotency * 0.01
                : 0;
        if (this.appliedPotEntIdx >= 0 && this.appliedPotEntIdx !== nextIdx && this.appliedPotFrac !== 0) {
            const prevEntIdx = this.appliedPotEntIdx;
            const prevFrac = this.appliedPotFrac;
            this.appliedPotFrac = 0;
            this.appliedPotEntIdx = -1;
            Tw.adjustCarrierEquipPotencyFrac(prevEntIdx, -prevFrac);
        }
        if (nextIdx >= 0) {
            const delta = wantFrac - this.appliedPotFrac;
            this.appliedPotFrac = wantFrac;
            this.appliedPotEntIdx = wantFrac > 0 ? nextIdx : -1;
            if (delta !== 0) {
                Tw.adjustCarrierEquipPotencyFrac(nextIdx, delta);
            }
        }
    }
    protected onPrimaryStateChanged(parent: CDOTA_BaseNPC | undefined, isPrim: boolean): void {
        this.syncDagonPotency(parent, isPrim);
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) {
            unbindCarrierModifier(this, "dagon");
            super.OnDestroy();
            return;
        }
        const p = this.GetParent();
        const prevEntIdx = this.appliedPotEntIdx;
        const snapBefore = prevEntIdx >= 0 ? Tw.getCarrierEquipPotencyFrac(prevEntIdx) : 0;
        if (prevEntIdx >= 0 && this.appliedPotFrac !== 0) {
            const prevFrac = this.appliedPotFrac;
            this.appliedPotFrac = 0;
            this.appliedPotEntIdx = -1;
            Tw.adjustCarrierEquipPotencyFrac(prevEntIdx, -prevFrac, true);
        }
        super.OnDestroy();
        if (
            prevEntIdx >= 0 &&
            Tw.getCarrierEquipPotencyFrac(prevEntIdx) !== snapBefore &&
            p !== undefined &&
            !p.IsNull()
        ) {
            Tw.refreshCarrierCustomItemSpecials(p, -1, true);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.dagonPassFuncs ??= [ModifierFunction.CAST_RANGE_BONUS_STACKING, ModifierFunction.BASEDAMAGEOUTGOING_PERCENTAGE]);
    }
    GetModifierBaseDamageOutgoing_Percentage(): number {
        return this.isPrimaryFast() ? -this.attackCost : 0;
    }
    GetModifierCastRangeBonusStacking(): number {
        return this.isPrimaryFast() ? this.castRangeBonus : 0;
    }
}

// ============================================================================
// 21. `item_ot_tw_heart` (Steady recovery and healing amplification with Ventricular Shock)
// ============================================================================

@registerAbility("item_ot_tw_heart")
export class item_ot_tw_heart extends BaseItem {
    GetIntrinsicModifierName(): string {
        return "modifier_ot_tw_heart_passive";
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_heart_passive")
export class modifier_ot_tw_heart_passive extends Tw.OtItemPassiveBase {
    private carrier?: CDOTA_BaseNPC;
    private activationFrame = -1;
    private shockReadyAt = 0;
    private stepSec = 0;
    private settledAt = 0;
    private pendingSteps = 0;
    private accumHpRestored = 0;
    private accumMpRestored = 0;
    private hpReq = 0;
    private mpReq = 0;
    private hpPerStep = 0;
    private mpPerStep = 0;
    private shockCost = 0;
    private shockDamage = 0;
    private overflowFraction = 0;
    private shockRad = 0;
    private shockCd = 0;
    private baseRegenPct = ITEM_BASE_VALUES.item_ot_tw_heart.base_regen_pct;
    private equippedHealAmpPct = ITEM_BASE_VALUES.item_ot_tw_heart.heal_amp_pct;

    IsHidden(): boolean {
        const ab = this.GetAbility();
        return ab !== undefined && !ab.IsNull();
    }
    GetTexture(): string {
        return Tw.resolveItemStemTex("item_ot_tw_heart", "heart");
    }
    protected cacheSpecials(): void {
        const ab = this.GetAbility();
        const base = ITEM_BASE_VALUES.item_ot_tw_heart;
        this.baseRegenPct = Tw.ivAllowZero(ab, "base_regen_pct", base.base_regen_pct);
        this.equippedHealAmpPct = Tw.ivAllowZero(ab, "heal_amp_pct", base.heal_amp_pct);
    }
    // Called after the carrier's build settles. Never change recovery credit here.
    public commitPulseStats(): void {
        if (!Tw.IS_SRV || !this.isPrimaryFast()) return;
        // A rebind later in combat must not lock in a temporary stat change
        // or apply a new recovery rate retroactively to a sleeping counter.
        if (this.activationFrame >= 0 && this.activationFrame !== GetFrameCount()) return;
        const p = this.carrier;
        const ab = this.GetAbility();
        if (!p || p.IsNull() || !ab || ab.IsNull()) return;
        const maxHp = math.max(1, p.GetMaxHealth());
        const maxMp = math.max(0, p.GetMaxMana());
        this.stepSec = Tw.ivAllowZero(ab, "shock_interval_sec");
        this.hpReq = maxHp * Tw.ivAllowZero(ab, "shock_hp_restore_req_pct") * 0.01;
        this.mpReq = maxMp * Tw.ivAllowZero(ab, "shock_mp_restore_req_pct") * 0.01;
        this.hpPerStep = this.hpReq > 0 ? math.max(0, p.GetHealthRegen()) * this.stepSec : 0;
        this.mpPerStep = this.mpReq > 0 ? math.max(0, p.GetManaRegen()) * this.stepSec : 0;
        let basis = maxHp;
        if (p.GetTeamNumber() === DotaTeam.BADGUYS) {
            const level = math.max(0, math.min(Tw.ivAllowZero(ab, "shock_enemy_level_cap"), p.GetLevel()));
            const cap = Tw.ivAllowZero(ab, "shock_enemy_hp_basis") + level * Tw.ivAllowZero(ab, "shock_enemy_hp_per_level");
            basis = math.min(maxHp, cap);
        }
        this.shockCost = math.max(0, basis * Tw.ivAllowZero(ab, "shock_hp_cost_pct") * 0.01);
        this.shockDamage = basis * Tw.ivAllowZero(ab, "shock_dmg_mult_pct") * 0.01;
        this.overflowFraction = math.max(0, Tw.ivAllowZero(ab, "shock_overflow_cap_pct")) * 0.01;
        this.shockRad = Tw.ivAllowZero(ab, "shock_radius");
        this.shockCd = math.max(0, Tw.ivAllowZero(ab, "shock_cooldown"));
    }
    protected syncPrimaryStackValue(isPrim: boolean): void {
        const wantStack = isPrim ? 0 : 4;
        if (this.GetStackCount() !== wantStack) {
            this.SetStackCount(wantStack);
        }
    }
    protected onPrimaryStateChanged(parent: CDOTA_BaseNPC | undefined, isPrim: boolean): void {
        if (!Tw.IS_SRV) return;
        const ab = this.GetAbility();
        // The free enemy regeneration modifier has no backing item or shock.
        if (!isPrim || !ab || ab.IsNull() || !parent || parent.IsNull() || Tw.isWeakIllusion(parent)) {
            if (this.carrier) {
                Tw.unregisterHeartListener(this.carrier, this);
                releaseHealCredit(this, this.carrier);
                this.carrier = undefined;
                this.resetRecovery(false);
            }
            return;
        }
        Tw.getItemEventHub()?.subscribeTarget(parent, "ON_DEATH", this, this.onCarrierDeath);
        const fresh = this.carrier !== parent;
        if (fresh && this.carrier) Tw.unregisterHeartListener(this.carrier, this);
        this.carrier = parent;
        Tw.registerHeartListener(parent, this);
        if (fresh) {
            this.stepSec = 0;
            this.onRecoveryRoundBoundary((globalThis as { __otCombatActive?: boolean }).__otCombatActive === true);
        } else if (this.activationFrame >= 0 && !Tw.hasEntFlag(parent, Tw.TwUnitFlag.IS_COMMANDER)) {
            // A new enemy can receive its final stats after equipping the item.
            this.commitPulseStats();
        }
    }
    OnDestroy(): void {
        if (Tw.IS_SRV && this.carrier) Tw.unregisterHeartListener(this.carrier, this);
        super.OnDestroy();
    }
    public onRecoveryRoundBoundary(starting: boolean): void {
        if (!Tw.IS_SRV) return;
        this.activationFrame = starting ? GetFrameCount() : -1;
        // The Commander already committed after native stat recalculation.
        if (starting && (this.stepSec <= 0 || !Tw.hasEntFlag(this.carrier, Tw.TwUnitFlag.IS_COMMANDER))) {
            this.commitPulseStats();
        }
        this.resetRecovery(starting);
    }
    private onCarrierDeath(): void {
        if (this.pendingSteps > 0) this.resetRecovery(true);
    }
    private resetRecovery(active: boolean): void {
        if (this.carrier) releaseHealCredit(this, this.carrier);
        this.accumHpRestored = 0;
        this.accumMpRestored = 0;
        this.shockReadyAt = 0;
        const enabled = active && this.stepSec > 0 && this.shockRad > 0 && (this.hpReq > 0 || this.mpReq > 0);
        this.pendingSteps = enabled ? 1 : 0;
        this.settledAt = enabled ? GameRules.GetGameTime() : 0;
        this.StartIntervalThink(enabled ? this.stepSec : -1);
    }
    private stepsNeeded(required: number, earned: number, perStep: number): number {
        if (required <= 0) return math.huge;
        if (earned >= required) return 1;
        return perStep > 0 ? math.ceil((required - earned) / perStep) : math.huge;
    }
    private waitSteps(steps: number, now: number): void {
        this.pendingSteps = steps;
        this.StartIntervalThink(steps === math.huge ? -1 : math.max(FrameTime(), this.settledAt + steps * this.stepSec - now));
    }
    private waitForRecovery(now: number): void {
        this.waitSteps(math.min(
            this.stepsNeeded(this.hpReq, this.accumHpRestored, this.hpPerStep),
            this.stepsNeeded(this.mpReq, this.accumMpRestored, this.mpPerStep),
        ), now);
    }
    private capCredit(): void {
        if (this.hpReq > 0) this.accumHpRestored = math.min(this.accumHpRestored, this.hpReq);
        if (this.mpReq > 0) this.accumMpRestored = math.min(this.accumMpRestored, this.mpReq);
    }
    public creditHealing(p: CDOTA_BaseNPC, amount: number): void {
        if (!Tw.IS_SRV || this.pendingSteps === 0 || this.hpReq <= 0 || amount <= 0 || p !== this.carrier ||
            !p.IsAlive() || p.IsMuted() || p.PassivesDisabled() ||
            Tw.hasEntFlag(p, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK) ||
            !Tw.getItemEventHub()?.isUnitInActiveCombat(p)) return;
        this.accumHpRestored += amount;
        if (this.pendingSteps <= 1) return;
        // Healing can bring the next payment forward, never into a past step.
        const steps = this.stepsNeeded(this.hpReq, this.accumHpRestored, this.hpPerStep);
        if (steps >= this.pendingSteps) return;
        const now = GameRules.GetGameTime();
        const next = math.max(steps, math.floor((now - this.settledAt) / this.stepSec) + 1);
        if (next < this.pendingSteps) this.waitSteps(next, now);
    }
    OnIntervalThink(): void {
        if (!Tw.IS_SRV || this.pendingSteps === 0 || this.pendingSteps === math.huge) return;
        const now = GameRules.GetGameTime();
        const p = this.carrier;
        const ab = this.GetAbility();
        if (!p || p.IsNull() || !ab || ab.IsNull() || !this.isPrimaryFast() || Tw.isWeakIllusion(p)) {
            this.resetRecovery(false);
            return;
        }
        if (Tw.hasEntFlag(p, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK) ||
            !Tw.getItemEventHub()?.isUnitInActiveCombat(p)) {
            this.resetRecovery(true);
            return;
        }
        this.settledAt = now;
        this.accumHpRestored += this.hpPerStep * this.pendingSteps;
        this.accumMpRestored += this.mpPerStep * this.pendingSteps;
        const hpTriggered = this.hpReq > 0 && this.accumHpRestored >= this.hpReq;
        const mpTriggered = this.mpReq > 0 && this.accumMpRestored >= this.mpReq;
        if (!hpTriggered && !mpTriggered) {
            this.waitForRecovery(now);
            return;
        }
        if (now < this.shockReadyAt) {
            this.capCredit();
            // Cap credit once more on the last blocked step. Only the next
            // step's recovery can count as overflow when the cooldown ends.
            this.waitSteps(math.max(1, math.ceil((this.shockReadyAt - now) / this.stepSec) - 1), now);
            return;
        }
        if (!p.IsAlive() || p.IsMuted() || p.PassivesDisabled() || !Tw.isEquippedItemActiveUnmuted(p, ab)) {
            this.capCredit();
            this.waitSteps(1, now);
            return;
        }
        const shockOrigin = p.GetAbsOrigin();
        const enemies = Tw.queryEnemiesSpatialOrFind(
            p.GetTeamNumber(),
            shockOrigin,
            this.shockRad,
            M.enemyScratch,
        );
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            if (e !== undefined && !e.IsNull() && e.IsAlive() && !e.IsMagicImmune()) {
                this.releaseShock(p, ab, now, shockOrigin, enemies, hpTriggered, mpTriggered);
                return;
            }
        }
        this.capCredit();
        this.waitSteps(1, now);
    }
    private releaseShock(
        p: CDOTA_BaseNPC, ab: CDOTABaseAbility, now: number, shockOrigin: Vector,
        enemies: readonly CDOTA_BaseNPC[], hpTriggered: boolean, mpTriggered: boolean,
    ): void {
        const cdrMult =
            typeof p.GetCooldownReduction === "function"
                ? math.max(0, p.GetCooldownReduction())
                : 1.0;
        const effShockCd = this.shockCd * cdrMult;
        this.shockReadyAt = now + effShockCd;
        ab.StartCooldown(effShockCd);
        if (hpTriggered) {
            this.accumHpRestored = math.min(this.hpReq * this.overflowFraction, this.accumHpRestored - this.hpReq);
        }
        if (mpTriggered) {
            this.accumMpRestored = math.min(this.mpReq * this.overflowFraction, this.accumMpRestored - this.mpReq);
        }
        this.waitForRecovery(now);
        // The actual payment is nonlethal. Its clamp never scales the damage.
        const shockDmg = this.shockDamage;
        if (this.shockCost > 0) {
            const hp = p.GetHealth();
            const payment = takeHealthCost(this, p, this.shockCost, hp - 1, "Shock");
            if (payment > 0) p.ModifyHealth(hp - payment, ab, false, 0);
        }
        Tw.emitItemSound("Hero_LifeStealer.Consume", p);
        Tw.emitItemSound("Hero_LifeStealer.Consume.Layer", p);
        const emergeFx = ParticleManager.CreateParticle(
            "particles/items2_fx/ot_vanilla_life_stealer_infest_emerge_bloody.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            p,
        );
        ParticleManager.SetParticleControl(emergeFx, 0, shockOrigin);
        Tw.destroyTimedParticle(emergeFx, 1.5);
        if (shockDmg > 0) {
            const safeAb = !ab.IsNull() ? ab : undefined;
            const damageShare = Tw.itemDamageShare("item_ot_tw_heart", "shock_dmg_mult_pct");
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e !== undefined && !e.IsNull() && e.IsAlive() && !e.IsMagicImmune() && !p.IsNull()) {
                    Tw.dealNoSpellAmpItemDamage(
                        p,
                        e,
                        safeAb,
                        shockDmg,
                        DamageTypes.MAGICAL,
                        damageShare,
                        DamageFlag.NO_SPELL_LIFESTEAL,
                    );
                }
            }
        }
    }
    // Fix the former missing-health curve at its midpoint while equipped (cached in `cacheSpecials()`).
    DeclareFunctions(): ModifierFunction[] {
        return (M.heartPassFuncs ??= [
            ModifierFunction.HEALTH_REGEN_PERCENTAGE,
            Tw.MODIFIER_PROPERTY_RESTORATION_AMPLIFICATION,
        ]);
    }
    GetModifierHealthRegenPercentage(): number {
        return this.baseRegenPct;
    }
    GetModifierPropertyRestorationAmplification(): number {
        return this.equippedHealAmpPct;
    }
}

// ============================================================================
// 22. `item_ot_tw_refresher` & `item_ot_tw_ex_machina` (Shared `Tw.refreshCarrierItems`)
// ============================================================================

@registerAbility("item_ot_tw_refresher")
export class item_ot_tw_refresher extends BaseItem {
    OnSpellStart(): void {
        if (!Tw.IS_SRV) return;
        const caster = this.GetCaster();
        if (caster === undefined || caster.IsNull() || !caster.IsAlive()) return;
        Tw.emitItemSound("DOTA_Item.Refresher.Activate", caster);
        Tw.playOneShotFollowFx("particles/items2_fx/refresher.vpcf", caster);
        Tw.refreshCarrierItems(caster, true, this, Tw.ivAllowZero(this, "equipment_threshold"));
    }
}

@registerAbility("item_ot_tw_ex_machina")
export class item_ot_tw_ex_machina extends BaseItem {
    GetIntrinsicModifierName(): string {
        return "modifier_ot_tw_ex_machina_passive";
    }
    OnSpellStart(): void {
        if (!Tw.IS_SRV) return;
        const caster = this.GetCaster();
        if (caster === undefined || caster.IsNull() || !caster.IsAlive()) return;
        Tw.emitItemSound("DOTA_Item.Refresher.Activate", caster);
        Tw.playOneShotFollowFx("particles/items2_fx/refresher.vpcf", caster);
        Tw.refreshCarrierItems(caster, false, this);
        caster.Heal(caster.GetAverageTrueAttackDamage(undefined) * Tw.ivAllowZero(this, "attack_heal_pct") * 0.01, this);
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_ex_machina_passive")
export class modifier_ot_tw_ex_machina_passive extends Tw.OtItemPassiveBase {
    private bonusArmor = 0;

    protected cacheSpecials(): void {
        this.bonusArmor = Tw.ivAllowZero(this.GetAbility(), "bonus_armor");
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.exMachinaPassFuncs ??= [ModifierFunction.PHYSICAL_ARMOR_BONUS]);
    }
    GetModifierPhysicalArmorBonus(): number {
        return this.bonusArmor;
    }
}

// ============================================================================
// 23. `item_ot_tw_sange_and_yasha` (`1.9` <25% HP -> 15s CD Strong Dispel + 7.5s Debuff-Immune 1 HP Undying)
// ============================================================================

@registerAbility("item_ot_tw_sange_and_yasha")
export class item_ot_tw_sange_and_yasha extends BaseItem {
    GetIntrinsicModifierName(): string {
        return "modifier_ot_tw_sny_passive";
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_sny_passive")
export class modifier_ot_tw_sny_passive extends Tw.OtItemPassiveBase {
    private msBonusPct = 0;
    private statusRes = 0;
    private slowRes = 0;
    private hpRegenAmp = 0;
    private undyingHpPct = 0;
    private undyingDur = 0;
    private undyingCd = 0;
    private thresholdSaveCb?: Tw.DamageThresholdSaveFn;

    protected cacheSpecials(): void {
        const ab = this.GetAbility();
        this.msBonusPct = Tw.ivAllowZero(ab, "movement_speed_percent_bonus");
        this.statusRes = Tw.ivAllowZero(ab, "status_resistance");
        this.slowRes = Tw.ivAllowZero(ab, "slow_resistance");
        this.hpRegenAmp = Tw.ivAllowZero(ab, "hp_regen_amp");
        this.undyingHpPct = Tw.ivAllowZero(ab, "undying_hp_pct");
        this.undyingDur = Tw.ivAllowZero(ab, "undying_duration");
        this.undyingCd = Tw.ivAllowZero(ab, "undying_cooldown");
    }
    private tryTriggerSnyUndying(p: CDOTA_BaseNPC, checkPostHp: number, maxHp: number): boolean {
        if (
            !Tw.IS_SRV ||
            !this.isPrimaryFast() ||
            p.IsNull() ||
            !p.IsAlive() ||
            p.IsMuted() ||
            Tw.isWeakIllusion(p) ||
            Tw.hasEntFlag(p, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK) ||
            p.HasModifier("modifier_ot_tw_sny_undying") ||
            p.HasModifier("modifier_ot_tw_aeon_disk_buff")
        ) {
            return false;
        }
        const ab = this.GetAbility();
        if (ab === undefined || ab.IsNull() || !ab.IsCooldownReady() || !Tw.isEquippedItemActiveUnmuted(p, ab)) {
            return false;
        }
        if (this.undyingDur <= 0 || checkPostHp * 100 >= math.max(1, maxHp) * this.undyingHpPct) {
            return false;
        }
        ab.UseResources(false, false, false, true);
        if (ab.IsCooldownReady()) {
            ab.StartCooldown(this.undyingCd);
        }
        p.Purge(false, true, false, true, true);
        const purgeFx = ParticleManager.CreateParticle(
            "particles/econ/items/oracle/oracle_fortune_ti7/oracle_fortune_ti7_purge.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            p,
        );
        Tw.destroyTimedParticle(purgeFx, 1.0);
        Tw.emitItemSound("Hero_Dazzle.Shallow_Grave", p);
        p.AddNewModifier(p, ab, "modifier_ot_tw_sny_undying", { duration: this.undyingDur });
        return true;
    }
    public resetRefreshablePassiveIcd(): void {
        if (!Tw.IS_SRV) return;
        const ab = this.GetAbility();
        if (ab !== undefined && !ab.IsNull()) {
            ab.EndCooldown();
        }
    }
    protected onPrimaryStateChanged(parent: CDOTA_BaseNPC | undefined, isPrim: boolean): void {
        if (!Tw.IS_SRV) return;
        if (this.thresholdSaveCb === undefined) {
            this.thresholdSaveCb = (victim, preHp, maxHp, dmg) =>
                this.tryTriggerSnyUndying(victim, preHp - dmg, maxHp);
        }
        if (isPrim && parent !== undefined && !parent.IsNull() && !Tw.isWeakIllusion(parent)) {
            Tw.registerSnyThresholdSave(parent, this.thresholdSaveCb);
        } else if (parent !== undefined && !parent.IsNull()) {
            Tw.unregisterSnyThresholdSave(parent, this.thresholdSaveCb);
        }
    }
    OnDestroy(): void {
        if (Tw.IS_SRV && this.thresholdSaveCb !== undefined) {
            Tw.unregisterSnyThresholdSave(this.GetParent(), this.thresholdSaveCb);
        }
        super.OnDestroy();
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.snyPassFuncs ??= [
            ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
            ModifierFunction.STATUS_RESISTANCE_STACKING,
            ModifierFunction.SLOW_RESISTANCE_STACKING,
            Tw.MODIFIER_PROPERTY_RESTORATION_AMPLIFICATION,
        ]);
    }
    GetModifierMoveSpeedBonus_Percentage(): number {
        return this.isPrimaryFast() ? this.msBonusPct : 0;
    }
    GetModifierStatusResistanceStacking(): number {
        return this.isPrimaryFast() ? this.statusRes : 0;
    }
    GetModifierSlowResistance_Stacking(): number {
        return this.isPrimaryFast() ? this.slowRes : 0;
    }
    GetModifierPropertyRestorationAmplification(): number {
        return this.isPrimaryFast() ? this.hpRegenAmp : 0;
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_sny_undying")
export class modifier_ot_tw_sny_undying extends BaseModifier {
    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    IsPurgeException(): boolean {
        return false;
    }
    GetTexture(): string {
        return Tw.resolveItemStemTex("item_ot_tw_sange_and_yasha", "sange_and_yasha");
    }
    GetEffectName(): string {
        return "particles/econ/items/dazzle/dazzle_ti6_gold/dazzle_ti6_shallow_grave_gold.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    GetStatusEffectName(): string {
        return "particles/status_fx/status_effect_dawnbreaker_fire_wreath_magic_immunity.vpcf";
    }
    StatusEffectPriority(): ModifierPriority {
        return 21 as ModifierPriority;
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return (M.snyUndyingStates ??= {
            [ModifierState.DEBUFF_IMMUNE]: true,
        });
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.snyUndyingFuncs ??= [ModifierFunction.MIN_HEALTH]);
    }
    GetMinHealth(): number {
        return 1;
    }
}

// ============================================================================
// 24. `item_ot_tw_kaya_and_sange` (7.20 +24% Status Resist + 7.07 -16% Mana Cost + +14% Spell Amp)
// ============================================================================

@registerAbility("item_ot_tw_kaya_and_sange")
export class item_ot_tw_kaya_and_sange extends BaseItem {
    GetIntrinsicModifierName(): string {
        return "modifier_ot_tw_kns_passive";
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_kns_passive")
export class modifier_ot_tw_kns_passive extends Tw.OtKillStackPassiveBase {
    private spellAmp = 0;
    private statusRes = 0;
    private manaCostRed = 0;
    private hpRegenAmp = 0;

    protected getKillStackModName(): string {
        return "modifier_ot_tw_kns_kill_stacks";
    }
    protected cacheSpecials(): void {
        const ab = this.GetAbility();
        this.spellAmp = Tw.ivAllowZero(ab, "spell_amp");
        this.statusRes = Tw.ivAllowZero(ab, "status_resistance");
        this.manaCostRed = Tw.ivAllowZero(ab, "manacost_reduction");
        this.hpRegenAmp = Tw.ivAllowZero(ab, "hp_regen_amp");
        this.perKillVal = Tw.ivAllowZero(ab, "kill_mana_regen_amp_pct");
        this.capKillVal = Tw.ivAllowZero(ab, "kill_mana_regen_amp_cap_pct");
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.knsPassFuncs ??= [
            ModifierFunction.SPELL_AMPLIFY_PERCENTAGE,
            ModifierFunction.STATUS_RESISTANCE_STACKING,
            ModifierFunction.MANACOST_PERCENTAGE_STACKING,
            Tw.MODIFIER_PROPERTY_RESTORATION_AMPLIFICATION,
        ]);
    }
    GetModifierSpellAmplify_Percentage(): number {
        return this.isPrimaryFast() ? this.spellAmp : 0;
    }
    GetModifierStatusResistanceStacking(): number {
        return this.isPrimaryFast() ? this.statusRes : 0;
    }
    GetModifierPercentageManacostStacking(): number {
        return this.isPrimaryFast() ? this.manaCostRed : 0;
    }
    GetModifierPropertyRestorationAmplification(): number {
        return this.isPrimaryFast() ? this.hpRegenAmp : 0;
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_kns_kill_stacks")
export class modifier_ot_tw_kns_kill_stacks extends Tw.OtKillStackCastCounter {
    protected getPerStackKey(): string {
        return "kill_mana_regen_amp_pct";
    }
    protected getCapKey(): string {
        return "kill_mana_regen_amp_cap_pct";
    }
    GetTexture(): string {
        return Tw.resolveItemStemTex("item_ot_tw_kaya_and_sange", "kaya_and_sange");
    }
    protected onChargedCast(p: CDOTA_BaseNPC, cast: CDOTABaseAbility, pct: number): void {
        const cost = Tw.itemProcManaCost(cast);
        if (cost > 0) p.GiveMana(cost * pct * 0.01);
    }
}
