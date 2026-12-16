import { healFromEffect } from "../shared/health_credit";
import { UnitAmountModifier } from "../shared/amount_modifier";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports) Custom `item_lua` Timewarped Shop Aura Items (`#29..#35` + Cheese Blessing):
 *  - `item_ot_tw_guardian_greaves` (Mend with an instant low-HP payout and equipped defense)
 *  - `item_ot_tw_boots_of_bearing` (Equipped speed and a dispel with a follow-up strike)
 *  - `item_ot_tw_pipe` (Physical damage to magic shield + `0` nostack `INCOMING_SPELL_DAMAGE_CONSTANT` Abaddon `魔裔之刃` Aphotic Shield magic barrier)
 *  - `item_ot_tw_crimson_guard` (Spell damage to physical shield + `0` nostack `100%` `80 + 2.5%` max HP active block)
 *  - `item_ot_tw_vladmir` (Equipped lifesteal and cast healing per kill)
 *  - `item_ot_tw_assault` (Equipped attack speed and armor plus a `1200u` enemy armor debuff)
 *  - `item_ot_tw_crellas_crozier` (Enemy healing reduction, life drain and slow)
 *  - `item_ot_tw_cheese_shield` (`奶酪圣盾赐福`: Event-Sleeping Mana-Scaled All-Damage Cheese Barrier)
 */

import { setPfxControlEntHitloc } from "../modifiers/particle_bindings";
import { BaseItem, BaseModifier, registerAbility, registerModifier } from "../lib/dota_ts_adapter";
import * as Tw from "./ot_timewarped_common";

const MOD_FILE = "items/ot_timewarped_items_d.lua";

/** Single consolidated module state (`1` LuaJIT upvalue across all 7 aura items & Cheese Blessing in Part D). */
const M = {
    enemyScratch: [] as CDOTA_BaseNPC[],
    greavesPassFuncs: undefined as ModifierFunction[] | undefined,
    bearingPassFuncs: undefined as ModifierFunction[] | undefined,
    pipeBarrierFuncs: undefined as ModifierFunction[] | undefined,
    crimsonActFuncs: undefined as ModifierFunction[] | undefined,
    vladPassFuncs: undefined as ModifierFunction[] | undefined,
    vanguardFervorFuncs: undefined as ModifierFunction[] | undefined,
    assaultPassFuncs: undefined as ModifierFunction[] | undefined,
    assaultEnemyFuncs: undefined as ModifierFunction[] | undefined,
    assaultKillFuncs: undefined as ModifierFunction[] | undefined,
    crellasAuraFuncs: undefined as ModifierFunction[] | undefined,
    crellasActStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    crellasSlowFuncs: undefined as ModifierFunction[] | undefined,
};

function attachPipeAllianceShieldFx(mod: BaseModifier, p: CDOTA_BaseNPC): void {
    if (!Tw.IS_SRV || p.IsNull()) return;
    const hasHitloc =
        typeof p.ScriptLookupAttachment === "function" && p.ScriptLookupAttachment("attach_hitloc") > 0;
    const attachType = hasHitloc ? ParticleAttachment.POINT_FOLLOW : ParticleAttachment.ABSORIGIN_FOLLOW;
    const fx = ParticleManager.CreateParticle(
        "particles/econ/items/abaddon/abaddon_alliance/abaddon_aphotic_shield_alliance.vpcf",
        attachType,
        p,
    );
    ParticleManager.SetParticleControlEnt(
        fx,
        0,
        p,
        attachType,
        hasHitloc ? "attach_hitloc" : "",
        p.GetAbsOrigin(),
        true,
    );
    ParticleManager.SetParticleControl(fx, 1, Vector(p.GetModelRadius() * 1.15 + 65, 0, 0));
    mod.AddParticle(fx, true, false, -1, false, false);
}

// ============================================================================
// Group D1 (`#29..#32`): Guardian Greaves, Boots of Bearing, Pipe, Crimson Guard
// ============================================================================

function registerAuraItemsGroupD1(): void {
    // 1. `item_ot_tw_guardian_greaves`
    @registerAbility("item_ot_tw_guardian_greaves")
    class item_ot_tw_guardian_greaves extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_guardian_greaves_passive";
        }
        GetAOERadius(): number {
            return math.max(0, Tw.ivAllowZero(this, "replenish_radius"));
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || !caster.IsAlive()) return;

            caster.Purge(false, true, false, false, false);
            Tw.emitItemSound("Item.GuardianGreaves.Activate", caster);
            Tw.playOneShotFollowFx(
                "particles/econ/events/seasonal_reward_line_summer_2026/mekanism_summerrewardline_2026.vpcf",
                caster,
            );

            const rad = math.max(0, Tw.ivAllowZero(this, "replenish_radius"));
            const flatHp = Tw.ivAllowZero(this, "replenish_health");
            const flatMp = Tw.ivAllowZero(this, "replenish_mana");
            const pctHp = Tw.ivAllowZero(this, "max_health_pct_heal");
            const hpPerMana = Tw.ivAllowZero(this, "missing_mana_to_health_pct") * 0.01;
            const manaPerHp = Tw.ivAllowZero(this, "missing_health_to_mana_pct") * 0.01;
            const lowThreshold = Tw.ivAllowZero(this, "aura_bonus_threshold");
            const lowBonusHp = Tw.ivAllowZero(this, "aura_health_regen_bonus");
            const lowBonusMp = Tw.ivAllowZero(this, "aura_mana_regen_bonus");
            const srcPlr = typeof caster.GetPlayerOwner === "function" ? caster.GetPlayerOwner() : undefined;

            if (rad <= 0) return;
            const allies = FindUnitsInRadius(
                caster.GetTeamNumber(),
                caster.GetAbsOrigin(),
                undefined,
                rad,
                UnitTargetTeam.FRIENDLY,
                UnitTargetType.HERO + UnitTargetType.BASIC,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
                false,
            );
            for (let i = 0; i < allies.length; i++) {
                const ally = allies[i];
                if (!Tw.isEligibleCombatRecipient(ally, caster)) continue;
                const showRecipient = ally.IsRealHero() || Tw.allowImpactFx(i);
                // Both conversions use the deficits before this cast restores either resource.
                const before = ally.GetHealth();
                const maxHp = ally.GetMaxHealth();
                const lowHp = before * 100 <= maxHp * lowThreshold;
                const missingMana = math.max(0, ally.GetMaxMana() - ally.GetMana());
                const healAmt = flatHp + maxHp * (pctHp * 0.01) + missingMana * hpPerMana + (lowHp ? lowBonusHp : 0);
                const manaAmt = flatMp + math.max(0, maxHp - before) * manaPerHp + (lowHp ? lowBonusMp : 0);
                if (healAmt > 0) {
                    ally.Heal(healAmt, this);
                    const restored = ally.GetHealth() - before;
                    if (showRecipient && restored > 0) {
                        SendOverheadEventMessage(undefined, OverheadAlert.HEAL, ally, restored, srcPlr);
                    }
                }
                if (manaAmt > 0) ally.GiveMana(manaAmt);
                if (showRecipient && ally !== caster) {
                    Tw.playOneShotFollowFx(
                        "particles/econ/events/fall_2022/mekanism/mekanism_recipient_fall2022.vpcf",
                        ally,
                    );
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_guardian_greaves_passive")
    class modifier_ot_tw_guardian_greaves_passive extends Tw.OtItemPassiveBase {
        private bonusMs = 0;
        private hpRegen = 0;
        private mpRegen = 0;
        private armor = 0;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.bonusMs = Tw.ivAllowZero(ab, "bonus_movement");
            this.hpRegen = Tw.ivAllowZero(ab, "aura_health_regen");
            this.mpRegen = Tw.ivAllowZero(ab, "aura_mana_regen");
            this.armor = Tw.ivAllowZero(ab, "aura_armor");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.greavesPassFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_UNIQUE,
                ModifierFunction.HEALTH_REGEN_CONSTANT,
                ModifierFunction.MANA_REGEN_CONSTANT,
                ModifierFunction.PHYSICAL_ARMOR_BONUS,
            ]);
        }
        GetModifierMoveSpeedBonus_Special_Boots(): number { return this.bonusMs; }
        GetModifierConstantHealthRegen(): number { return this.isPrimaryFast() ? this.hpRegen : 0; }
        GetModifierConstantManaRegen(): number { return this.isPrimaryFast() ? this.mpRegen : 0; }
        GetModifierPhysicalArmorBonus(): number { return this.isPrimaryFast() ? this.armor : 0; }
    }

    @registerAbility("item_ot_tw_boots_of_bearing")
    class item_ot_tw_boots_of_bearing extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_boots_of_bearing_passive";
        }
        GetAOERadius(): number {
            return math.max(0, Tw.ivAllowZero(this, "radius"));
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || !caster.IsAlive()) return;

            Tw.emitItemSound("DOTA_Item.DoE.Activate", caster);
            const rad = math.max(0, Tw.ivAllowZero(this, "radius"));
            const dur = Tw.ivAllowZero(this, "duration");
            if (rad <= 0 || dur <= 0) return;

            const allies = FindUnitsInRadius(
                caster.GetTeamNumber(),
                caster.GetAbsOrigin(),
                undefined,
                rad,
                UnitTargetTeam.FRIENDLY,
                UnitTargetType.HERO + UnitTargetType.BASIC,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
                false,
            );
            for (let i = 0; i < allies.length; i++) {
                const ally = allies[i];
                if (!Tw.isEligibleCombatRecipient(ally, caster)) continue;
                if (dur > 0) {
                    ally.AddNewModifier(caster, this, "modifier_ot_tw_boots_of_bearing_active", {
                        duration: dur,
                    });
                }
                ally.Purge(false, true, false, false, false);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_boots_of_bearing_passive")
    class modifier_ot_tw_boots_of_bearing_passive extends Tw.OtItemPassiveBase {
        private bonusMs = 0;
        private move = 0;
        private attackSpeed = 0;
        private regen = 0;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.bonusMs = Tw.ivAllowZero(ab, "bonus_movement_speed");
            this.move = Tw.ivAllowZero(ab, "aura_movement_speed");
            this.attackSpeed = Tw.ivAllowZero(ab, "aura_attack_speed");
            this.regen = Tw.ivAllowZero(ab, "aura_health_regen");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.bearingPassFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_UNIQUE,
                ModifierFunction.MOVESPEED_BONUS_CONSTANT,
                ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
                ModifierFunction.HEALTH_REGEN_CONSTANT,
            ]);
        }
        GetModifierMoveSpeedBonus_Special_Boots(): number { return this.bonusMs; }
        GetModifierMoveSpeedBonus_Constant(): number { return this.isPrimaryFast() ? this.move : 0; }
        GetModifierAttackSpeedBonus_Constant(): number { return this.isPrimaryFast() ? this.attackSpeed : 0; }
        GetModifierConstantHealthRegen(): number { return this.isPrimaryFast() ? this.regen : 0; }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_boots_of_bearing_active")
    class modifier_ot_tw_boots_of_bearing_active extends Tw.OtItemHitWindow {
        private origin?: Vector;
        private distance = 0;
        private attackShare = 0;

        protected strikeKey(): string { return "active_hit_damage"; }
        OnRefresh(): void {
            super.OnRefresh();
            if (!Tw.IS_SRV) return;
            this.origin = this.GetParent().GetAbsOrigin();
            const ab = this.GetAbility();
            this.distance = math.max(1, Tw.ivAllowZero(ab, "stride_distance"));
            this.attackShare = Tw.ivAllowZero(ab, "stride_attack_pct") * 0.01;
        }
        protected bonusStrike(attacker: CDOTA_BaseNPC, target: CDOTA_BaseNPC): number {
            if (!Tw.IS_SRV || !this.origin) return 0;
            const pos = attacker.GetAbsOrigin();
            const dx = pos.x - this.origin.x;
            const dy = pos.y - this.origin.y;
            const distanceSq = dx * dx + dy * dy;
            if (distanceSq <= 0) return 0;
            const scale = distanceSq >= this.distance * this.distance ? 1 : math.sqrt(distanceSq) / this.distance;
            return attacker.GetAverageTrueAttackDamage(target) * this.attackShare * scale;
        }
        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_boots_of_bearing", "boots_of_bearing");
        }
        GetEffectName(): string {
            return "particles/items_fx/drum_of_endurance_buff.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
    }

    // 3. `item_ot_tw_pipe`
    @registerAbility("item_ot_tw_pipe")
    class item_ot_tw_pipe extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_pipe_passive";
        }
        GetAOERadius(): number {
            return math.max(0, Tw.ivAllowZero(this, "barrier_radius"));
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || !caster.IsAlive()) return;

            Tw.emitItemSound("DOTA_Item.Pipe.Activate", caster);
            const rad = math.max(0, Tw.ivAllowZero(this, "barrier_radius"));
            const dur = Tw.ivAllowZero(this, "barrier_duration");
            const block = Tw.ivAllowZero(this, "barrier_block");
            if (rad <= 0 || dur <= 0 || block <= 0) return;

            const allies = FindUnitsInRadius(
                caster.GetTeamNumber(),
                caster.GetAbsOrigin(),
                undefined,
                rad,
                UnitTargetTeam.FRIENDLY,
                UnitTargetType.HERO + UnitTargetType.BASIC,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
                false,
            );
            for (let i = 0; i < allies.length; i++) {
                const ally = allies[i];
                if (!Tw.isEligibleCombatRecipient(ally, caster)) continue;
                ally.AddNewModifier(caster, this, "modifier_ot_tw_pipe_barrier", {
                    duration: dur,
                });
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_pipe_passive")
    class modifier_ot_tw_pipe_passive extends Tw.OtItemPassiveBase {
        protected onAfterSiblingPromotion(
            parent: CDOTA_BaseNPC | undefined,
            promoted: Tw.PromoteableItemModifier | undefined,
        ): void {
            super.onAfterSiblingPromotion(parent, promoted);
            if (Tw.IS_SRV && promoted === undefined && parent !== undefined && !parent.IsNull()) {
                parent.RemoveModifierByName("modifier_ot_tw_pipe_symmetry_barrier");
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_pipe_barrier")
    class modifier_ot_tw_pipe_barrier extends UnitAmountModifier {

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_pipe", "pipe");
        }
        OnCreated(): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.OnRefresh();
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                attachPipeAllianceShieldFx(this, p);
            }
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            const cap = math.max(0, Tw.ivAllowZero(this.GetAbility(), "barrier_block"));
            this.setAmount(cap, cap);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.pipeBarrierFuncs ??= [ModifierFunction.INCOMING_SPELL_DAMAGE_CONSTANT]);
        }
        GetModifierIncomingSpellDamageConstant(event: ModifierAttackEvent): number {
            if (!Tw.IS_SRV) {
                const cur = math.max(0, this.amount);
                if (cur <= 0) return 0;
                const ev = event as (ModifierAttackEvent & { report_max?: boolean | number }) | undefined;
                if (ev !== undefined && ev.report_max) {
                    return math.max(cur, this.maximumAmount);
                }
                return cur;
            }
            if (((event?.damage_flags ?? 0) & DamageFlag.HPLOSS) !== 0) return 0;
            const rem = this.amount;
            const dmg = event !== undefined ? (event.damage ?? 0) : 0;
            if (rem <= 0 || dmg <= 0) return 0;
            const absorbed = math.min(rem, dmg);
            const nextRem = rem - absorbed;
            this.setAmount(nextRem);
            if (nextRem <= 0) {
                this.Destroy();
            }
            return -absorbed;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_pipe_symmetry_barrier")
    class modifier_ot_tw_pipe_symmetry_barrier extends Tw.OtSymmetryBarrierBase {
        protected isSpellBarrier(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_pipe", "pipe");
        }
        protected attachSymmetryParticle(p: CDOTA_BaseNPC): void {
            attachPipeAllianceShieldFx(this, p);
        }
    }

    // 4. `item_ot_tw_crimson_guard`
    @registerAbility("item_ot_tw_crimson_guard")
    class item_ot_tw_crimson_guard extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_crimson_guard_passive";
        }
        GetAOERadius(): number {
            return math.max(0, Tw.ivAllowZero(this, "radius"));
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || !caster.IsAlive()) return;

            Tw.emitItemSound("Item.CrimsonGuard.Cast", caster);
            const rad = math.max(0, Tw.ivAllowZero(this, "radius"));
            const dur = Tw.ivAllowZero(this, "duration");
            const baseBlk = Tw.ivAllowZero(this, "block_damage_active");
            const hpPct = Tw.ivAllowZero(this, "max_hp_pct");
            const totalBlock = math.max(0, baseBlk + caster.GetMaxHealth() * (hpPct * 0.01));
            if (rad <= 0 || dur <= 0) return;

            const allies = FindUnitsInRadius(
                caster.GetTeamNumber(),
                caster.GetAbsOrigin(),
                undefined,
                rad,
                UnitTargetTeam.FRIENDLY,
                UnitTargetType.HERO + UnitTargetType.BASIC,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
                false,
            );
            for (let i = 0; i < allies.length; i++) {
                const ally = allies[i];
                if (!Tw.isEligibleCombatRecipient(ally, caster)) continue;
                const buff = ally.AddNewModifier(caster, this, "modifier_ot_tw_crimson_guard_active", {
                    duration: dur,
                });
                if (buff !== undefined && !buff.IsNull()) {
                    (buff as UnitAmountModifier).setAmount(totalBlock);
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_crimson_guard_passive")
    class modifier_ot_tw_crimson_guard_passive extends Tw.OtItemPassiveBase {
        protected onAfterSiblingPromotion(
            parent: CDOTA_BaseNPC | undefined,
            promoted: Tw.PromoteableItemModifier | undefined,
        ): void {
            super.onAfterSiblingPromotion(parent, promoted);
            if (Tw.IS_SRV && promoted === undefined && parent !== undefined && !parent.IsNull()) {
                parent.RemoveModifierByName("modifier_ot_tw_crimson_symmetry_barrier");
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_crimson_symmetry_barrier")
    class modifier_ot_tw_crimson_symmetry_barrier extends Tw.OtSymmetryBarrierBase {
        protected isSpellBarrier(): boolean {
            return false;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_crimson_guard", "crimson_guard");
        }
        protected attachSymmetryParticle(p: CDOTA_BaseNPC): void {
            const origin = p.GetAbsOrigin();
            const fx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_void_spirit/pulse/void_spirit_pulse_shield.vpcf",
                ParticleAttachment.POINT_FOLLOW,
                p,
            );
            setPfxControlEntHitloc(fx, 0, p, origin);
            ParticleManager.SetParticleControl(fx, 1, Vector(p.GetModelRadius() * 1.15 + 65, 0, 0));
            this.AddParticle(fx, false, false, -1, false, false);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_crimson_guard_active")
    class modifier_ot_tw_crimson_guard_active extends UnitAmountModifier {
        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_crimson_guard", "crimson_guard");
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const origin = p.GetAbsOrigin();
                const fx = ParticleManager.CreateParticle(
                    "particles/items2_fx/vanguard_active.vpcf",
                    ParticleAttachment.OVERHEAD_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControlEnt(
                    fx,
                    0,
                    p,
                    ParticleAttachment.OVERHEAD_FOLLOW,
                    "",
                    origin,
                    true,
                );
                ParticleManager.SetParticleControlEnt(
                    fx,
                    1,
                    p,
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    "",
                    origin,
                    true,
                );
                ParticleManager.SetParticleControl(fx, 2, Vector(60, 0, 0));
                this.AddParticle(fx, false, false, -1, false, false);
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.crimsonActFuncs ??= [ModifierFunction.PHYSICAL_CONSTANT_BLOCK]);
        }
        GetModifierPhysical_ConstantBlock(): number {
            return this.amount;
        }
    }
}

// ============================================================================
// Group D2 (`#33..#35` + Cheese Blessing): Vladmir's, Assault, Crella's, Cheese Shield
// ============================================================================

function registerAuraItemsGroupD2(): void {
    // 5. `item_ot_tw_vladmir`
    @registerAbility("item_ot_tw_vladmir")
    class item_ot_tw_vladmir extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_vladmir_passive";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_vladmir_passive")
    class modifier_ot_tw_vladmir_passive extends Tw.OtKillStackPassiveBase {
        private damagePct = 0;
        private armor = 0;
        private manaRegen = 0;

        protected getKillStackModName(): string { return "modifier_ot_tw_vladmir_kill_stacks"; }
        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.perKillVal = Tw.ivAllowZero(ab, "kill_max_hp_pct");
            this.capKillVal = Tw.ivAllowZero(ab, "kill_max_hp_cap_pct");
            this.damagePct = Tw.ivAllowZero(ab, "damage_aura");
            this.armor = Tw.ivAllowZero(ab, "armor_aura");
            this.manaRegen = Tw.ivAllowZero(ab, "mana_regen_aura");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.vladPassFuncs ??= [
                ModifierFunction.BASEDAMAGEOUTGOING_PERCENTAGE,
                ModifierFunction.PHYSICAL_ARMOR_BONUS,
                ModifierFunction.MANA_REGEN_CONSTANT,
            ]);
        }
        GetModifierBaseDamageOutgoing_Percentage(): number { return this.isPrimaryFast() ? this.damagePct : 0; }
        GetModifierPhysicalArmorBonus(): number { return this.isPrimaryFast() ? this.armor : 0; }
        GetModifierConstantManaRegen(): number { return this.isPrimaryFast() ? this.manaRegen : 0; }
    }

    @registerModifier(MOD_FILE, "modifier_ot_vanguard_fervor")
    class modifier_ot_vanguard_fervor extends BaseModifier {
        private perStackPct = 0;

        IsHidden(): boolean {
            return this.GetStackCount() <= 0;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_vanguard_blade", "lesser_crit");
        }
        OnCreated(): void {
            this.perStackPct = Tw.ivAllowZero(this.GetAbility(), "fervor_dmg_pct");
        }
        OnRefresh(): void {
            this.perStackPct = Tw.ivAllowZero(this.GetAbility(), "fervor_dmg_pct");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.vanguardFervorFuncs ??= [ModifierFunction.TOOLTIP]);
        }
        OnTooltip(): number {
            return math.max(0, this.GetStackCount()) * this.perStackPct;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_vladmir_kill_stacks")
    class modifier_ot_tw_vladmir_kill_stacks extends Tw.OtKillStackCastCounter {
        protected getPerStackKey(): string {
            return "kill_max_hp_pct";
        }
        protected getCapKey(): string {
            return "kill_max_hp_cap_pct";
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_vladmir", "vladmir");
        }
        protected onChargedCast(p: CDOTA_BaseNPC, _cast: CDOTABaseAbility, pct: number): void {
            const missing = math.max(0, p.GetMaxHealth() - p.GetHealth());
            if (missing > 0) healFromEffect(this, p, missing * pct * 0.01, this.GetAbility());
        }
    }

    // 6. `item_ot_tw_assault`
    @registerAbility("item_ot_tw_assault")
    class item_ot_tw_assault extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_assault_passive";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_assault_passive")
    class modifier_ot_tw_assault_passive extends Tw.OtItemAuraPassiveBase {
        private perKill = 0;
        private capArmor = 0;

        private speed = 0;
        private armor = 0;
        DeclareFunctions(): ModifierFunction[] {
            return (M.assaultPassFuncs ??= [
                ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
                ModifierFunction.PHYSICAL_ARMOR_BONUS,
            ]);
        }
        GetModifierAttackSpeedBonus_Constant(): number { return this.isPrimaryFast() ? this.speed : 0; }
        GetModifierPhysicalArmorBonus(): number { return this.isPrimaryFast() ? this.armor : 0; }
        protected cacheSpecials(): void {
            super.cacheSpecials();
            const ab = this.GetAbility();
            this.speed = Tw.ivAllowZero(ab, "aura_attack_speed");
            this.armor = Tw.ivAllowZero(ab, "aura_positive_armor");
            this.perKill = Tw.ivAllowZero(ab, "kill_armor_per_stack");
            this.capArmor = Tw.ivAllowZero(ab, "kill_armor_max");
        }
        protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            if (!parent.IsIllusion()) {
                hub.subscribeAnyDeath(parent, this, this.onAssaultAnyDeath);
            }
        }
        private onAssaultAnyDeath(deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined): void {
            if (!Tw.IS_SRV || !this.isPrimaryFast()) return;
            const p = this.GetParent();
            if (p === undefined || !Tw.isKillCreditedToCarrier(p, deadUnit, killer)) {
                return;
            }
            const auraRad = this.auraRadius ?? 0;
            let underAura = deadUnit.HasModifier("modifier_ot_tw_assault_enemy_debuff");
            if (!underAura && auraRad > 0) {
                const dPos = deadUnit.GetAbsOrigin();
                const pPos = p.GetAbsOrigin();
                const dx = dPos.x - pPos.x;
                const dy = dPos.y - pPos.y;
                const reach = auraRad + 64;
                underAura = dx * dx + dy * dy <= reach * reach;
            }
            if (!underAura) return;
            Tw.awardKillStackModifier(
                p,
                this.GetAbility(),
                "modifier_ot_tw_assault_kill_stacks",
                this.perKill,
                this.capArmor,
            );
        }
        GetAuraSearchType(): UnitTargetType {
            return UnitTargetType.HERO + UnitTargetType.BASIC + UnitTargetType.BUILDING;
        }
        GetAuraSearchTeam(): UnitTargetTeam { return UnitTargetTeam.ENEMY; }
        GetAuraSearchFlags(): UnitTargetFlags {
            return UnitTargetFlags.MAGIC_IMMUNE_ENEMIES + UnitTargetFlags.INVULNERABLE;
        }
        GetModifierAura(): string { return "modifier_ot_tw_assault_enemy_debuff"; }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_assault_kill_stacks")
    class modifier_ot_tw_assault_kill_stacks extends Tw.OtKillStackCounterBase {
        protected getPerStackKey(): string {
            return "kill_armor_per_stack";
        }
        protected getCapKey(): string {
            return "kill_armor_max";
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_assault", "assault");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.assaultKillFuncs ??= [ModifierFunction.TOOLTIP]);
        }
        OnCreated(params: object): void {
            super.OnCreated(params);
            if (Tw.IS_SRV) Tw.getItemEventHub()?.subscribeSource(this.GetParent(), "ON_ATTACK_LANDED", this, this.onStrike, true);
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        private onStrike(event: ModifierAttackEvent): void {
            const p = this.GetParent();
            const target = event.target;
            if (event.attacker !== p || !p.IsAlive() || p.IsMuted() || p.PassivesDisabled() || Tw.isWeakIllusion(p) ||
                !Tw.isEquippedItemActiveUnmuted(p, this.GetAbility()) || !Tw.isEligibleCombatRecipient(target) ||
                target.IsBuilding() || target.IsOther() || target.GetTeamNumber() === p.GetTeamNumber()) return;
            Tw.dealEchoItemDamage(p, target, this.GetAbility(), this.computeKillStackBonus(), DamageTypes.PHYSICAL);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_assault_enemy_debuff")
    class modifier_ot_tw_assault_enemy_debuff extends BaseModifier {
        private auraNegArmor = 0;

        PiercesDebuffImmunity(): boolean { return true; }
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
            return Tw.resolveItemStemTex("item_ot_tw_assault", "assault");
        }
        private cacheAssaultEnemy(): void {
            this.auraNegArmor = math.abs(Tw.ivAllowZero(this.GetAbility(), "aura_negative_armor"));
        }
        OnCreated(): void {
            this.cacheAssaultEnemy();
        }
        OnRefresh(): void {
            this.cacheAssaultEnemy();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.assaultEnemyFuncs ??= [ModifierFunction.PHYSICAL_ARMOR_BONUS]);
        }
        GetModifierPhysicalArmorBonus(): number {
            return -this.auraNegArmor;
        }
    }

    // 7. `item_ot_tw_crellas_crozier`
    @registerAbility("item_ot_tw_crellas_crozier")
    class item_ot_tw_crellas_crozier extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_crellas_passive";
        }
        GetAOERadius(): number {
            return math.max(0, Tw.ivAllowZero(this, "active_radius"));
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || !caster.IsAlive()) return;
            Tw.emitItemSound("DOTA_Item.GhostScepter.Activate", caster);
            Tw.playOneShotFollowFx("particles/items8_fx/crellas_crozier_pulses.vpcf", caster);
            const dur = Tw.ivAllowZero(this, "ghost_duration");
            if (dur > 0) {
                caster.AddNewModifier(caster, this, "modifier_ot_tw_crellas_active", {
                    duration: dur,
                });
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_crellas_passive")
    class modifier_ot_tw_crellas_passive extends Tw.OtItemAuraPassiveBase {
        protected getDefaultAuraRadius(): number {
            return 0;
        }
        GetAuraSearchTeam(): UnitTargetTeam {
            return UnitTargetTeam.ENEMY;
        }
        GetModifierAura(): string {
            return "modifier_ot_tw_crellas_aura_debuff";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_crellas_aura_debuff")
    class modifier_ot_tw_crellas_aura_debuff extends BaseModifier {
        private healReduction = 0;
        private drainDps = 0;
        private weakScale = 0;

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
            return Tw.resolveItemStemTex("item_ot_tw_crellas_crozier", "crellas_crozier");
        }
        private cacheCrellasAura(): void {
            const ab = this.GetAbility();
            this.healReduction = math.abs(Tw.ivAllowZero(ab, "aura_heal_reduction"));
            this.drainDps = Tw.ivAllowZero(ab, "aura_hp_drain_dps");
            if (Tw.IS_SRV) {
                this.weakScale = Tw.ivAllowZero(ab, "weak_illusion_damage_pct") * 0.01;
            }
        }
        OnCreated(): void {
            this.cacheCrellasAura();
            if (Tw.IS_SRV) {
                this.StartIntervalThink(1.0);
            }
        }
        OnRefresh(): void {
            this.cacheCrellasAura();
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV || this.drainDps <= 0) return;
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
            const dps = this.drainDps * (Tw.isWeakIllusion(caster) ? this.weakScale : 1.0);
            if (dps <= 0) return;
            const dealt = Tw.dealSpellAmpItemDamage(
                caster,
                victim,
                ab,
                dps,
                DamageTypes.MAGICAL,
                DamageFlag.NO_SPELL_LIFESTEAL,
            );
            if (dealt > 0 && caster.IsAlive() && !Tw.isWeakIllusion(caster)) {
                healFromEffect(this, caster, dealt, ab);
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.crellasAuraFuncs ??= [Tw.MODIFIER_PROPERTY_RESTORATION_AMPLIFICATION]);
        }
        GetModifierPropertyRestorationAmplification(): number {
            return -this.healReduction;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_crellas_active")
    class modifier_ot_tw_crellas_active extends BaseModifier {
        private activeRadius = 0;
        private activeStealDps = 0;
        private sharedDps = 0;
        private msStealPct = 0;
        private slowDuration = 0;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_crellas_crozier", "crellas_crozier");
        }
        GetEffectName(): string {
            return "particles/items8_fx/crellas_crozier_buff.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        GetStatusEffectName(): string {
            return "particles/status_fx/status_effect_ghost.vpcf";
        }
        StatusEffectPriority(): ModifierPriority {
            return 15 as ModifierPriority;
        }
        private cacheCrellasAct(): void {
            const ab = this.GetAbility();
            this.activeRadius = math.max(0, Tw.ivAllowZero(ab, "active_radius"));
            this.activeStealDps = Tw.ivAllowZero(ab, "active_hp_steal_dps");
            if (Tw.IS_SRV) {
                const p = this.GetParent();
                this.sharedDps = p.GetMaxHealth() * Tw.ivAllowZero(ab, "activation_max_hp_pct") * 0.01;
            }
            this.msStealPct = Tw.ivAllowZero(ab, "movespeed_steal_pct");
            this.slowDuration = Tw.ivAllowZero(ab, "slow_duration");
        }
        OnCreated(): void {
            this.cacheCrellasAct();
            if (Tw.IS_SRV) {
                this.StartIntervalThink(0.5);
            }
        }
        OnRefresh(): void {
            this.cacheCrellasAct();
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV || this.activeRadius <= 0) return;
            const parent = this.GetParent();
            if (
                parent === undefined ||
                parent.IsNull() ||
                !parent.IsAlive() ||
                Tw.hasEntFlag(parent, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK)
            ) {
                return;
            }
            const caster = this.GetCaster() ?? parent;
            const ab = this.GetAbility();
            if (ab === undefined || ab.IsNull()) return;
            const enemies = Tw.queryEnemiesSpatialOrFind(
                parent.GetTeamNumber(),
                parent.GetAbsOrigin(),
                this.activeRadius,
                M.enemyScratch,
            );
            if (enemies.length === 0) return;
            let validCount = 0;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (Tw.isEligibleCombatRecipient(e) && !e.IsMagicImmune()) {
                    validCount += 1;
                }
            }
            if (validCount === 0) return;
            const tickDmg = (this.activeStealDps + this.sharedDps / validCount) * 0.5;
            let totalDealt = 0;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (!Tw.isEligibleCombatRecipient(e) || e.IsMagicImmune()) continue;
                if (tickDmg > 0) {
                    totalDealt += Tw.dealSpellAmpItemDamage(
                        caster,
                        e,
                        ab,
                        tickDmg,
                        DamageTypes.MAGICAL,
                        DamageFlag.NO_SPELL_LIFESTEAL,
                    );
                }
                if (this.IsNull() || caster.IsNull() || !caster.IsAlive() || ab.IsNull()) {
                    break;
                }
                if (!e.IsNull() && e.IsAlive() && !e.IsDebuffImmune() && this.msStealPct > 0) {
                    e.AddNewModifier(caster, ab, "modifier_ot_tw_crellas_slow", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, this.slowDuration),
                    });
                }
            }
            if (
                totalDealt > 0 &&
                !this.IsNull() &&
                !caster.IsNull() &&
                caster.IsAlive() &&
                !ab.IsNull() &&
                !Tw.isWeakIllusion(caster)
            ) {
                healFromEffect(this, caster, totalDealt, ab);
                Tw.playOneShotFollowFx(
                    "particles/econ/items/skywrath_mage/skywrath_arcana/skywrath_arcana_spell_lifesteal_v2.vpcf",
                    caster,
                    0.45,
                    Tw.TwVfxSlot.SPELL_LIFESTEAL,
                );
            }
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (M.crellasActStates ??= {
                [ModifierState.ATTACK_IMMUNE]: true,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_crellas_slow")
    class modifier_ot_tw_crellas_slow extends BaseModifier {
        private msSlowPct = 0;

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
            return Tw.resolveItemStemTex("item_ot_tw_crellas_crozier", "crellas_crozier");
        }
        private cacheCrellasSlow(): void {
            this.msSlowPct = math.abs(Tw.ivAllowZero(this.GetAbility(), "movespeed_steal_pct"));
        }
        OnCreated(): void {
            this.cacheCrellasSlow();
        }
        OnRefresh(): void {
            this.cacheCrellasSlow();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.crellasSlowFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.msSlowPct;
        }
    }

    // 8. `item_ot_tw_cheese_shield` (`奶酪圣盾赐福`: Event-Sleeping Mana-Scaled Permanent All-Damage Cheese Barrier)
    @registerAbility("item_ot_tw_cheese_shield")
    class item_ot_tw_cheese_shield extends BaseItem {}

    @registerModifier(MOD_FILE, "modifier_ot_tw_cheese_shield_blessing")
    class modifier_ot_tw_cheese_shield_blessing extends Tw.OtRegenBarrierModifierBase {
        private idleDelay = 0;

        protected snapshotBarrier(parent: CDOTA_BaseNPC): void {
            const name = "item_ot_tw_cheese_shield";
            const mana = math.max(0, parent.GetMaxMana());
            const base = Tw.scaledItemValue(parent, name, "shield_base");
            const pct = Tw.scaledItemValue(parent, name, "shield_max_mana_pct");
            this.maxShieldCached = math.max(0, base + mana * pct * 0.01);
            this.regenPerSecCached = math.max(0, Tw.scaledItemValue(parent, name, "shield_regen") +
                mana * Tw.scaledItemValue(parent, name, "shield_regen_max_mana_pct") * 0.01);
            this.idleDelay = Tw.scaledItemValue(parent, name, "idle_delay");
        }
        protected shouldIgnoreHpLossFlags(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_cheese_shield", "cheese");
        }
        protected getDamageDelaySec(
            attacker: CDOTA_BaseNPC | undefined,
            parent: CDOTA_BaseNPC,
            damageFlags: number,
        ): number {
            if (attacker !== parent && (damageFlags & DamageFlag.HPLOSS) === 0) {
                return this.idleDelay;
            }
            return 0;
        }
    }
}

registerAuraItemsGroupD1();
registerAuraItemsGroupD2();
