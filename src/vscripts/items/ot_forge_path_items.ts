/** @both — Equipped F4 passives. The shared intrinsic base handles sibling promotion on item swaps. */
import { BaseItem, registerAbility, registerModifier } from "../lib/dota_ts_adapter";
import * as Tw from "./ot_timewarped_common";
import { grantItemGuard } from "./ot_relic_core";

const MOD_FILE = "items/ot_forge_path_items.lua";

@registerAbility("item_ot_vanguard_blade")
class item_ot_vanguard_blade extends BaseItem {
    GetIntrinsicModifierName(): string { return "modifier_ot_vanguard_blade"; }
}

@registerModifier(MOD_FILE, "modifier_ot_vanguard_blade")
class modifier_ot_vanguard_blade extends Tw.OtItemPassiveBase {
    private damage = 0;
    private speed = 0;

    protected cacheSpecials(): void {
        const ab = this.GetAbility();
        this.damage = Tw.ivAllowZero(ab, "bonus_damage");
        this.speed = Tw.ivAllowZero(ab, "bonus_attack_speed");
    }

    DeclareFunctions(): ModifierFunction[] {
        return [ModifierFunction.PREATTACK_BONUS_DAMAGE, ModifierFunction.ATTACKSPEED_BONUS_CONSTANT];
    }

    GetModifierPreAttack_BonusDamage(): number {
        return this.isPrimaryFast() ? this.damage : 0;
    }

    GetModifierAttackSpeedBonus_Constant(): number {
        return this.isPrimaryFast() ? this.speed : 0;
    }
}

@registerAbility("item_ot_ebb_focus")
class item_ot_ebb_focus extends BaseItem {
    GetIntrinsicModifierName(): string { return "modifier_ot_ebb_focus"; }
}

@registerModifier(MOD_FILE, "modifier_ot_ebb_focus")
class modifier_ot_ebb_focus extends Tw.OtItemPassiveBase {
    private amp = 0;
    private regen = 0;
    private poolShare = 0;
    private costShare = 0;
    private duration = 0;
    private window = 0;
    private lastSpell = "";
    private deposit = 0;
    private expires = 0;
    private epoch = -1;

    protected cacheSpecials(): void {
        const ab = this.GetAbility();
        this.amp = Tw.ivAllowZero(ab, "spell_amp");
        this.regen = Tw.ivAllowZero(ab, "mana_regen");
        this.poolShare = Tw.ivAllowZero(ab, "pool_pct") * 0.01;
        this.costShare = Tw.ivAllowZero(ab, "cost_pct") * 0.01;
        this.duration = Tw.ivAllowZero(ab, "guard_duration");
        this.window = Tw.ivAllowZero(ab, "pair_window");
    }

    protected bindPrimaryHubSubscriptions(p: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
        if (!Tw.isWeakIllusion(p)) hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onPaidCast);
    }

    protected onPrimaryStateChanged(_p: CDOTA_BaseNPC | undefined, active: boolean): void {
        if (!active) this.deposit = 0;
    }

    private onPaidCast(event: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || !this.isPrimaryFast()) return;
        const spell = event.ability;
        const p = this.GetParent();
        const item = this.GetAbility();
        if (event.unit !== p || !p.IsAlive() || p.PassivesDisabled() || p.IsMuted() ||
            !Tw.isEquippedItemActiveUnmuted(p, item) || !spell || spell.IsNull() || spell.IsItem() ||
            spell.IsToggle() || spell.IsPassive()) return;
        const cost = Tw.itemProcManaCost(spell);
        if (cost <= 0) return;
        const now = GameRules.GetGameTime();
        const name = spell.GetAbilityName();
        const epoch = Tw.itemRoundEpoch();
        if (this.deposit > 0 && this.epoch === epoch && now <= this.expires && this.lastSpell !== name) {
            const amount = (cost + this.deposit) * this.costShare + p.GetMaxMana() * this.poolShare;
            this.deposit = 0;
            grantItemGuard(p, item, amount, this.duration);
            return;
        }
        this.epoch = epoch;
        this.lastSpell = name;
        this.deposit = cost;
        this.expires = now + this.window;
    }

    DeclareFunctions(): ModifierFunction[] {
        return [ModifierFunction.SPELL_AMPLIFY_PERCENTAGE, ModifierFunction.MANA_REGEN_CONSTANT];
    }

    GetModifierSpellAmplify_Percentage(): number {
        return this.isPrimaryFast() ? this.amp : 0;
    }

    GetModifierConstantManaRegen(): number {
        return this.isPrimaryFast() ? this.regen : 0;
    }
}

@registerAbility("item_ot_last_watch")
class item_ot_last_watch extends BaseItem {
    GetIntrinsicModifierName(): string { return "modifier_ot_last_watch"; }
}

@registerModifier(MOD_FILE, "modifier_ot_last_watch")
class modifier_ot_last_watch extends Tw.OtItemPassiveBase {
    private blockChance = 0;
    private blockMelee = 0;
    private blockRanged = 0;
    private armor = 0;
    private extraArmor = 0;
    private regen = 0;
    private missingShare = 0;
    private blockLimit = 0;

    protected cacheSpecials(): void {
        const ab = this.GetAbility();
        this.blockChance = Tw.ivAllowZero(ab, "block_chance");
        this.blockMelee = Tw.ivAllowZero(ab, "block_damage_melee");
        this.blockRanged = Tw.ivAllowZero(ab, "block_damage_ranged");
        this.armor = Tw.ivAllowZero(ab, "bonus_armor");
        this.extraArmor = Tw.ivAllowZero(ab, "low_health_armor");
        this.regen = Tw.ivAllowZero(ab, "low_health_regen");
        this.missingShare = Tw.ivAllowZero(ab, "missing_pct") * 0.01;
        this.blockLimit = Tw.ivAllowZero(ab, "hit_limit_pct") * 0.01;
    }

    DeclareFunctions(): ModifierFunction[] {
        return [ModifierFunction.PHYSICAL_ARMOR_BONUS, ModifierFunction.HEALTH_REGEN_CONSTANT, ModifierFunction.PHYSICAL_CONSTANT_BLOCK];
    }

    GetModifierPhysical_ConstantBlock(event: ModifierAttackEvent): number {
        if (!Tw.IS_SRV || !this.isPrimaryFast() || this.blockChance <= 0) return 0;
        const parent = this.GetParent();
        if (parent === undefined || parent.IsNull() || Tw.isWeakIllusion(parent)) {
            return 0;
        }
        if (!Tw.rollPrdPct(this.blockChance, PseudoRandom.CUSTOM_GAME_2, parent)) {
            return 0;
        }
        const flat = parent.IsRangedAttacker() ? this.blockRanged : this.blockMelee;
        const missing = math.max(0, parent.GetMaxHealth() - parent.GetHealth());
        return flat + math.min(missing * this.missingShare, math.max(0, event?.damage ?? 0) * this.blockLimit);
    }

    GetModifierPhysicalArmorBonus(): number {
        if (!this.isPrimaryFast()) return 0;
        return this.armor + this.extraArmor;
    }

    GetModifierConstantHealthRegen(): number {
        return this.isPrimaryFast() ? this.regen : 0;
    }
}

@registerAbility("item_ot_windstep")
class item_ot_windstep extends BaseItem {
    GetIntrinsicModifierName(): string { return "modifier_ot_windstep"; }
}

@registerModifier(MOD_FILE, "modifier_ot_windstep")
class modifier_ot_windstep extends Tw.OtItemAuraPassiveBase {
    protected getAuraRadiusKey(): string { return "truesight_radius"; }
    protected getDefaultAuraRadius(): number { return 0; }
    protected suppressAuraOnIllusions(): boolean { return true; }
    GetAuraSearchTeam(): UnitTargetTeam { return UnitTargetTeam.ENEMY; }
    GetAuraSearchType(): UnitTargetType { return UnitTargetType.HERO + UnitTargetType.BASIC + UnitTargetType.OTHER; }
    GetAuraSearchFlags(): UnitTargetFlags { return UnitTargetFlags.MAGIC_IMMUNE_ENEMIES + UnitTargetFlags.INVULNERABLE; }
    GetModifierAura(): string { return "modifier_truesight"; }

    private speed = 0;
    private evasion = 0;
    private strideSq = 0;
    private attackShare = 0;
    private anchorX = 0;
    private anchorY = 0;
    private epoch = -1;

    protected cacheSpecials(): void {
        const ab = this.GetAbility();
        super.cacheSpecials();
        this.speed = Tw.ivAllowZero(ab, "move_speed_pct");
        this.evasion = Tw.ivAllowZero(ab, "bonus_evasion");
        const stride = Tw.ivAllowZero(ab, "stride");
        this.strideSq = stride * stride;
        this.attackShare = Tw.ivAllowZero(ab, "stride_attack_pct") * 0.01;
    }

    protected bindPrimaryHubSubscriptions(p: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
        if (!Tw.isWeakIllusion(p)) hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onStride);
    }

    protected onPrimaryStateChanged(_p: CDOTA_BaseNPC | undefined, active: boolean): void {
        if (!active) this.epoch = -1;
    }

    private onStride(event: ModifierAttackEvent): void {
        if (!Tw.IS_SRV || !this.isPrimaryFast()) return;
        const p = this.GetParent();
        const t = event.target;
        if (event.attacker !== p || !p.IsAlive() || p.IsMuted() || p.PassivesDisabled() ||
            !Tw.isEligibleCombatRecipient(t) || t.GetTeamNumber() === p.GetTeamNumber() ||
            t.IsBuilding() || t.IsOther() || t.IsInvulnerable() || t.IsOutOfGame() || Tw.isBossConstructTarget(t)) return;
        const epoch = Tw.itemRoundEpoch();
        const pos = p.GetAbsOrigin();
        const first = this.epoch !== epoch;
        const dx = pos.x - this.anchorX;
        const dy = pos.y - this.anchorY;
        if (!first && dx * dx + dy * dy < this.strideSq) return;
        this.epoch = epoch;
        this.anchorX = pos.x;
        this.anchorY = pos.y;
        if (!first) {
            Tw.dealNoSpellAmpItemDamage(p, t, this.GetAbility(),
                p.GetAverageTrueAttackDamage(t) * this.attackShare, DamageTypes.PHYSICAL);
        }
    }

    DeclareFunctions(): ModifierFunction[] {
        return [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE, ModifierFunction.EVASION_CONSTANT];
    }

    GetModifierMoveSpeedBonus_Percentage(): number {
        return this.isPrimaryFast() ? this.speed : 0;
    }

    GetModifierEvasion_Constant(): number {
        return this.isPrimaryFast() ? this.evasion : 0;
    }
}
