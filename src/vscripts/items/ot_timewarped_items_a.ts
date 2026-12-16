import { healFromEffect } from "../shared/health_credit";
import { UnitAmountModifier } from "../shared/amount_modifier";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports) Custom `item_lua` Timewarped Relics (`#1..#16`):
 *  - Guardian Relics (`1`): `item_ot_guardian_shell`
 *  - Utility & Burst (`6`): `item_ot_tw_ancient_nullifier`, `item_ot_tw_shotgun_eblade`, `item_ot_tw_crit_khanda`,
 *                         `item_ot_tw_revenants_rapier`, `item_ot_tw_berserker_mom`, `item_ot_tw_disperser`
 *  - Core Artifacts (`9`): `item_ot_tw_abyssal_blade`, `item_ot_tw_basher`, `item_ot_tw_arcane_blink`, `item_ot_tw_black_king_bar`,
 *                     `item_ot_tw_bloodthorn`, `item_ot_tw_solar_crest`, `item_ot_tw_gleipnir`,
 *                     `item_ot_tw_bloodstone`, `item_ot_tw_octarine_core`
 */

import { setPfxControlEntHitloc } from "../modifiers/particle_bindings";
import { BaseItem, BaseModifier, registerAbility, registerModifier } from "../lib/dota_ts_adapter";
import * as Tw from "./ot_timewarped_common";
import { RelicTimed } from "./ot_relic_core";
import { ACTIVE_ITEM_SLOTS } from "../shared/equipment_slots";

const MOD_FILE = "items/ot_timewarped_items_a.lua";

/** Single consolidated module state (`1` LuaJIT upvalue across all 16 items & modifiers in Part A). */
const M = {
    enemyScratch: [] as CDOTA_BaseNPC[],
    guardianShellFuncs: undefined as ModifierFunction[] | undefined,
    guardianShellStatesBoth: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    guardianShellStatesUnslow: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    guardianShellStatesRoot: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    guardianShellStatesNone: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    nullifierMuteStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    nullifierMuteFuncs: undefined as ModifierFunction[] | undefined,
    ebladeDebuffFuncs: undefined as ModifierFunction[] | undefined,
    ebladeDebuffStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    khandaPassFuncs: undefined as ModifierFunction[] | undefined,
    khandaSlowFuncs: undefined as ModifierFunction[] | undefined,
    revRapierPassFuncs: undefined as ModifierFunction[] | undefined,
    revRapierActStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    momStealFuncs: undefined as ModifierFunction[] | undefined,
    momDebuffFuncs: undefined as ModifierFunction[] | undefined,
    disperserAllyStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    disperserSlowFuncs: undefined as ModifierFunction[] | undefined,
    abyssalPassFuncs: undefined as ModifierFunction[] | undefined,
    abyssalPursuitFuncs: undefined as ModifierFunction[] | undefined,
    basherPassFuncs: undefined as ModifierFunction[] | undefined,
    abyssalStunStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    arcaneBlinkPassFuncs: undefined as ModifierFunction[] | undefined,
    bkbBuffFuncs: undefined as ModifierFunction[] | undefined,
    bkbBuffStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    bloodthornPassStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    bloodthornDebuffFuncs: undefined as ModifierFunction[] | undefined,
    bloodthornDebuffStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    solarPassFuncs: undefined as ModifierFunction[] | undefined,
    solarAllyFuncs: undefined as ModifierFunction[] | undefined,
    solarEnemyFuncs: undefined as ModifierFunction[] | undefined,
    gleipnirPassFuncs: undefined as ModifierFunction[] | undefined,
    gleipnirLinkFuncs: undefined as ModifierFunction[] | undefined,
    gleipnirMods: Tw.IS_SRV
        ? ((
              globalThis as unknown as {
                  __otGleipnirMods?: Set<CDOTA_Buff & { onRoundBoundary(isStarting: boolean): void }>;
              }
          ).__otGleipnirMods ??= new Set())
        : undefined,
    bloodstonePassFuncs: undefined as ModifierFunction[] | undefined,
    bloodstoneDebuffFuncs: undefined as ModifierFunction[] | undefined,
    octarinePassFuncs: undefined as ModifierFunction[] | undefined,
};

// ============================================================================
// Group A1 (`#1..#8`): Guardian & Burst Relics — keeps LuaJIT chunk locals < 50/200
// ============================================================================

function registerTimewarpedItemsGroupA1(): void {
    // 1. `item_ot_guardian_shell` (守护贝壳: 100% Slow & Root Immunity)
    @registerAbility("item_ot_guardian_shell")
    class item_ot_guardian_shell extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_item_guardian_shell";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_item_guardian_shell")
    class modifier_ot_item_guardian_shell extends Tw.OtItemPassiveBase {
        private slowRes = 0;
        private rootImmune = false;
        private armor = 0;
        private regen = 0;
        private travelSq = 0;
        private returnShare = 0;
        private epoch = -1;
        private origin?: Vector;
        private wound = 0;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.slowRes = Tw.ivAllowZero(ab, "slow_resistance");
            this.rootImmune = Tw.ivAllowZero(ab, "root_immune") > 0;
            this.armor = Tw.ivAllowZero(ab, "aura_armor");
            this.regen = Tw.ivAllowZero(ab, "aura_health_regen");
            const distance = Tw.ivAllowZero(ab, "escape_distance");
            this.travelSq = distance * distance;
            this.returnShare = Tw.ivAllowZero(ab, "escape_heal_pct") * 0.01;
        }
        protected bindPrimaryHubSubscriptions(p: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            if (Tw.isWeakIllusion(p)) return;
            hub.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.storeWound, true);
            hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onMoveAttack);
            hub.subscribeTarget(p, "ON_DEATH", this, this.clearWound);
        }
        private clearWound(): void { this.origin = undefined; this.wound = 0; }
        private storeWound(e: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || !this.isPrimaryFast() || e.damage <= 0 ||
                Tw.getItemEventHub()?.isReflectOrHpLoss(e.damage_flags)) return;
            const p = this.GetParent();
            if (e.unit !== p || p.IsMuted() || p.PassivesDisabled() || !Tw.isEligibleCombatRecipient(e.attacker) ||
                e.attacker.GetTeamNumber() === p.GetTeamNumber() || !Tw.isCarrierActiveForHubProc(p)) return;
            const epoch = Tw.itemRoundEpoch();
            if (!this.origin || this.epoch !== epoch) {
                this.epoch = epoch;
                this.origin = p.GetAbsOrigin();
                this.wound = 0;
            }
            this.wound = math.max(this.wound, e.damage);
        }
        private onMoveAttack(e: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || !this.origin || this.epoch !== Tw.itemRoundEpoch() || !this.isPrimaryFast()) return;
            const p = this.GetParent();
            if (e.attacker !== p || !p.IsAlive() || p.IsMuted() || p.PassivesDisabled() ||
                !Tw.isEligibleCombatRecipient(e.target) || e.target.GetTeamNumber() === p.GetTeamNumber() ||
                e.target.IsBuilding() || e.target.IsOther()) return;
            const here = p.GetAbsOrigin();
            const dx = here.x - this.origin.x;
            const dy = here.y - this.origin.y;
            if (dx * dx + dy * dy < this.travelSq) return;
            const heal = this.wound * this.returnShare;
            this.clearWound();
            healFromEffect(this, p, heal, this.GetAbility());
        }
        GetModifierPhysicalArmorBonus(): number { return this.isPrimaryFast() ? this.armor : 0; }
        GetModifierConstantHealthRegen(): number { return this.isPrimaryFast() ? this.regen : 0; }
        GetPriority(): ModifierPriority {
            return ModifierPriority.SUPER_ULTRA;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.guardianShellFuncs ??= [
                ModifierFunction.SLOW_RESISTANCE_STACKING,
                ModifierFunction.PHYSICAL_ARMOR_BONUS,
                ModifierFunction.HEALTH_REGEN_CONSTANT,
            ]);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            if (!this.isPrimaryFast()) return (M.guardianShellStatesNone ??= {});
            const unslow = this.slowRes >= 100;
            if (unslow && this.rootImmune) {
                return (M.guardianShellStatesBoth ??= {
                    [ModifierState.UNSLOWABLE]: true,
                    [ModifierState.ROOTED]: false,
                });
            }
            if (unslow) {
                return (M.guardianShellStatesUnslow ??= {
                    [ModifierState.UNSLOWABLE]: true,
                });
            }
            if (this.rootImmune) {
                return (M.guardianShellStatesRoot ??= {
                    [ModifierState.ROOTED]: false,
                });
            }
            return (M.guardianShellStatesNone ??= {});
        }
        GetModifierSlowResistance_Stacking(): number {
            return this.isPrimaryFast() ? this.slowRes : 0;
        }
    }

    // 3. Ancient Nullifier. Allied hits and the muted enemy's spells build a single verdict.
    @registerAbility("item_ot_tw_ancient_nullifier")
    class item_ot_tw_ancient_nullifier extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_ancient_nullifier_passive";
        }
        CastFilterResultTarget(target: CDOTA_BaseNPC): UnitFilterResult {
            return Tw.filterEnemyUnitTarget(this.GetCaster(), target, true);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            const target = this.GetCursorTarget();
            if (caster === undefined || caster.IsNull() || target === undefined || target.IsNull()) return;
            Tw.emitItemSound("DOTA_Item.Nullifier.Cast", caster);
            ProjectileManager.CreateTrackingProjectile({
                Target: target,
                Source: caster,
                Ability: this,
                EffectName: "particles/items4_fx/nullifier_proj.vpcf",
                iMoveSpeed: Tw.ivAllowZero(this, "projectile_speed"),
                bDodgeable: false,
                bProvidesVision: false,
            });
        }
        OnProjectileHit(target: CDOTA_BaseNPC | undefined): boolean | void {
            if (!Tw.IS_SRV || target === undefined || target.IsNull() || !target.IsAlive()) return true;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return true;
            if (target.GetTeamNumber() !== caster.GetTeamNumber() && target.TriggerSpellAbsorb(this)) {
                return true;
            }
            Tw.emitItemSound("DOTA_Item.Nullifier.Target", target);
            target.Purge(true, false, false, false, false);
            const mute = Tw.ivAllowZero(this, "mute_duration");
            if (mute > 0) {
                target.AddNewModifier(caster, this, "modifier_ot_tw_ancient_nullifier_mute", {
                    duration: Tw.scaleEnemyDebuffDur(caster, target, mute),
                });
            }
            return true;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_ancient_nullifier_passive")
    class modifier_ot_tw_ancient_nullifier_passive extends Tw.OtItemPassiveBase {}

    @registerModifier(MOD_FILE, "modifier_ot_tw_ancient_nullifier_mute")
    class modifier_ot_tw_ancient_nullifier_mute extends BaseModifier {
        private slowPct = 0;
        private limit = 0;
        private chargesPerSpell = 0;
        private damagePerCharge = 0;
        private round = -1;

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
            return Tw.resolveItemStemTex("item_ot_tw_ancient_nullifier", "nullifier");
        }
        GetEffectName(): string {
            return "particles/items4_fx/nullifier_mute_debuff.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.OVERHEAD_FOLLOW;
        }
        OnCreated(): void {
            if (Tw.IS_SRV) {
                this.round = -1;
                this.SetStackCount(0);
            }
            this.OnRefresh();
        }
        OnRefresh(): void {
            const ab = this.GetAbility();
            this.slowPct = math.abs(Tw.ivAllowZero(ab, "slow_pct"));
            if (!Tw.IS_SRV) return;
            const purgeIv = Tw.ivAllowZero(ab, "purge_interval");
            this.StartIntervalThink(purgeIv > 0 ? math.max(FrameTime(), purgeIv) : -1);
            const p = this.GetParent();
            const caster = this.GetCaster();
            const epoch = Tw.itemRoundEpoch();
            const sameRound = this.round === epoch;
            this.limit = 0;
            if (!sameRound) {
                this.SetStackCount(0);
            }
            if (!caster || caster.IsNull() || !Tw.isEligibleCombatRecipient(p) ||
                Tw.isWeakIllusion(caster) || !Tw.isCarrierActiveForHubProc(caster, p)) return;
            this.round = epoch;
            this.limit = math.floor(Tw.ivAllowZero(ab, "verdict_limit"));
            this.chargesPerSpell = math.floor(Tw.ivAllowZero(ab, "verdict_spell_charges"));
            // Snapshot both weapons on projectile impact. The existing purge tick has no stat work.
            this.damagePerCharge = math.min(
                p.GetAverageTrueAttackDamage(caster) * Tw.ivAllowZero(ab, "verdict_enemy_attack_pct"),
                caster.GetAverageTrueAttackDamage(p) * Tw.ivAllowZero(ab, "verdict_caster_cap_pct"),
            ) * 0.01;
            const hub = Tw.getItemEventHub();
            // Practice dummies may have no attack damage. Earn and spend the
            // visible charges even when the resulting damage is zero.
            if (hub !== undefined && this.limit > 0) {
                hub.subscribeTarget(p, "ON_ATTACK_LANDED", this, this.onAlliedHit);
                hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onEnemyCast);
            }
            if (this.limit > 0 && this.GetStackCount() >= this.limit) {
                this.releaseVerdict(this.limit);
            }
        }
        private onAlliedHit(event: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || this.limit <= 0) return;
            const attacker = event.attacker;
            const caster = this.GetCaster();
            if (!attacker || attacker.IsNull() || !caster || caster.IsNull() ||
                attacker.GetTeamNumber() !== caster.GetTeamNumber()) return;
            this.charge(1);
        }
        private onEnemyCast(event: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || this.limit <= 0) return;
            const cast = event.ability;
            if (!cast || cast.IsNull() || cast.IsItem() || cast.IsToggle() || cast.IsPassive()) return;
            this.charge(this.chargesPerSpell);
        }
        private charge(gain: number): void {
            const next = this.GetStackCount() + gain;
            if (next < this.limit) this.SetStackCount(next);
            else this.releaseVerdict(this.limit);
        }
        private releaseVerdict(charges: number): void {
            if (this.limit <= 0 || charges <= 0 || this.round !== Tw.itemRoundEpoch()) return;
            this.limit = 0;
            this.SetStackCount(0);
            if (this.damagePerCharge <= 0) return;
            const p = this.GetParent();
            const caster = this.GetCaster();
            const ab = this.GetAbility();
            if (!Tw.isEligibleCombatRecipient(p) || p.IsInvulnerable() || p.IsOutOfGame() ||
                !caster || caster.IsNull() || !ab || ab.IsNull() || p.GetTeamNumber() === caster.GetTeamNumber() ||
                !Tw.isCarrierActiveForHubProc(caster, p)) return;
            Tw.dealEchoItemDamage(caster, p, ab, this.damagePerCharge * charges, DamageTypes.PHYSICAL);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
            if (this.limit > 0 && this.GetRemainingTime() <= 0) this.releaseVerdict(this.GetStackCount());
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !p.IsAlive()) return;
            p.Purge(true, false, false, false, false);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.nullifierMuteFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.slowPct;
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (M.nullifierMuteStates ??= {
                [ModifierState.MUTED]: true,
            });
        }
    }

    // 4. `item_ot_tw_shotgun_eblade` (6.84 Eaglehorn Shotgun Ethereal Blade)
    @registerAbility("item_ot_tw_shotgun_eblade")
    class item_ot_tw_shotgun_eblade extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_shotgun_eblade_passive";
        }
        CastFilterResultTarget(target: CDOTA_BaseNPC): UnitFilterResult {
            return Tw.filterEnemyUnitTarget(this.GetCaster(), target, false);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            const target = this.GetCursorTarget();
            if (caster === undefined || caster.IsNull() || target === undefined || target.IsNull()) return;
            Tw.emitItemSound("DOTA_Item.EtherealBlade.Activate", caster);
            ProjectileManager.CreateTrackingProjectile({
                Target: target,
                Source: caster,
                Ability: this,
                EffectName: "particles/items_fx/ethereal_blade.vpcf",
                iMoveSpeed: Tw.ivAllowZero(this, "projectile_speed"),
                bDodgeable: true,
                bProvidesVision: false,
            });
        }
        OnProjectileHit(target: CDOTA_BaseNPC | undefined): boolean | void {
            if (!Tw.IS_SRV || target === undefined || target.IsNull() || !target.IsAlive()) return true;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return true;
            if (target.GetTeamNumber() !== caster.GetTeamNumber() && target.TriggerSpellAbsorb(this)) {
                return true;
            }
            if (target.IsMagicImmune() || target.IsDebuffImmune()) {
                return true;
            }
            Tw.emitItemSound("DOTA_Item.EtherealBlade.Target", target);
            const primStat = Tw.resolveCarrierPrimaryStat(caster);
            target.AddNewModifier(caster, this, "modifier_ot_tw_shotgun_eblade_ethereal", {
                duration: Tw.scaleEnemyDebuffDur(caster, target, Tw.ivAllowZero(this, "duration")),
            });
            const mult = Tw.ivAllowZero(this, "blast_stat_multiplier");
            const baseDmg = Tw.ivAllowZero(this, "blast_damage_base");
            Tw.dealSpellAmpItemDamage(caster, target, this, primStat * mult + baseDmg, DamageTypes.MAGICAL);
            return true;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_shotgun_eblade_passive")
    class modifier_ot_tw_shotgun_eblade_passive extends Tw.OtItemPassiveBase {}

    @registerModifier(MOD_FILE, "modifier_ot_tw_shotgun_eblade_ethereal")
    class modifier_ot_tw_shotgun_eblade_ethereal extends BaseModifier {
        private ethMr = 0;
        private moveSlow = 0;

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
            return Tw.resolveItemStemTex("item_ot_tw_shotgun_eblade", "ethereal_blade");
        }
        GetEffectName(): string {
            return "particles/items_fx/ghost.vpcf";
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
        private cacheEblade(): void {
            const ab = this.GetAbility();
            this.ethMr = math.abs(Tw.ivAllowZero(ab, "ethereal_magic_resist"));
            this.moveSlow = math.abs(Tw.ivAllowZero(ab, "blast_movement_slow"));
        }
        OnCreated(): void {
            this.cacheEblade();
        }
        OnRefresh(): void {
            this.cacheEblade();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.ebladeDebuffFuncs ??= [
                ModifierFunction.MAGICAL_RESISTANCE_BONUS,
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.ABSOLUTE_NO_DAMAGE_PHYSICAL,
            ]);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (M.ebladeDebuffStates ??= {
                [ModifierState.ATTACK_IMMUNE]: true,
                [ModifierState.DISARMED]: true,
            });
        }
        GetModifierMagicalResistanceBonus(): number {
            return -this.ethMr;
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.moveSlow;
        }
        GetAbsoluteNoDamagePhysical(): 0 | 1 {
            return 1;
        }
    }

    // 5. `item_ot_tw_crit_khanda` (7.35 Attack-Crit Khanda: 30% 160% Crit + 150 + 85% AD Empower Spell)
    @registerAbility("item_ot_tw_crit_khanda")
    class item_ot_tw_crit_khanda extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_crit_khanda_passive";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_crit_khanda_passive")
    class modifier_ot_tw_crit_khanda_passive extends Tw.OtItemPassiveBase {
        private critChance = 0;
        private critMult = 0;
        private empBaseDmg = 0;
        private empAtkPct = 0;
        private empSlowDur = 0;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.critChance = Tw.ivAllowZero(ab, "crit_chance");
            this.critMult = Tw.ivAllowZero(ab, "crit_multiplier");
            this.empBaseDmg = Tw.ivAllowZero(ab, "empower_base_damage");
            this.empAtkPct = Tw.ivAllowZero(ab, "empower_attack_pct");
            this.empSlowDur = Tw.ivAllowZero(ab, "empower_slow_duration");
        }
        protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            if (!Tw.isWeakIllusion(parent)) {
                hub.subscribeSource(parent, "ON_ABILITY_FULLY_CAST", this, this.onKhandaAbilityCast, true);
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.khandaPassFuncs ??= [ModifierFunction.PREATTACK_CRITICALSTRIKE]);
        }
        GetModifierPreAttack_CriticalStrike(): number {
            if (!Tw.IS_SRV) return 0;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || p.PassivesDisabled()) return 0;
            return Tw.rollPct(this.critChance) ? this.critMult : 0;
        }
        private onKhandaAbilityCast(event: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || event === undefined || !this.isPrimaryFast()) return;
            const parent = this.GetParent();
            if (
                parent === undefined ||
                parent.IsNull() ||
                !parent.IsAlive() ||
                Tw.isWeakIllusion(parent) ||
                event.unit !== parent ||
                parent.IsMuted() ||
                parent.PassivesDisabled()
            ) {
                return;
            }
            const myItem = this.GetAbility();
            if (!Tw.isEquippedItemActiveUnmuted(parent, myItem) || !myItem.IsCooldownReady()) return;
            const tgt = Tw.resolveItemCastTarget(event);
            if (
                tgt === undefined ||
                tgt.IsInvulnerable() ||
                tgt.IsMagicImmune() ||
                tgt.GetTeamNumber() === parent.GetTeamNumber() ||
                !Tw.isCarrierActiveForHubProc(parent, tgt)
            ) {
                return;
            }
            myItem.UseResources(false, false, false, true);
            Tw.emitItemSound("Item.Phylactery.Target", tgt);
            // Untouched vanilla Phylactery beam + Khanda cross-burst (Skywrath Arcana v2 beam belongs to Caduceus).
            const beam = ParticleManager.CreateParticle(
                "particles/items2_fx/ot_vanilla_phylactery.vpcf",
                ParticleAttachment.POINT_FOLLOW,
                parent,
            );
            setPfxControlEntHitloc(beam, 0, parent);
            setPfxControlEntHitloc(beam, 1, tgt);
            ParticleManager.ReleaseParticleIndex(beam);
            const khandaHit = ParticleManager.CreateParticle(
                "particles/items2_fx/khanda_break_projectileshot_impact.vpcf",
                ParticleAttachment.CUSTOMORIGIN,
                tgt,
            );
            setPfxControlEntHitloc(khandaHit, 1, tgt);
            setPfxControlEntHitloc(khandaHit, 3, tgt);
            ParticleManager.ReleaseParticleIndex(khandaHit);

            const burstDmg = this.empBaseDmg + parent.GetAverageTrueAttackDamage(tgt) * (this.empAtkPct * 0.01);
            Tw.dealSpellAmpItemDamage(parent, tgt, myItem, burstDmg, DamageTypes.MAGICAL);
            if (!tgt.IsNull() && tgt.IsAlive() && !tgt.IsMagicImmune() && !tgt.IsDebuffImmune()) {
                tgt.AddNewModifier(parent, myItem, "modifier_ot_tw_crit_khanda_slow", {
                    duration: Tw.scaleEnemyDebuffDur(parent, tgt, this.empSlowDur),
                });
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_crit_khanda_slow")
    class modifier_ot_tw_crit_khanda_slow extends BaseModifier {
        private slowPct = 0;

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
            return Tw.resolveItemStemTex("item_ot_tw_crit_khanda", "angels_demise");
        }
        OnCreated(): void {
            this.slowPct = math.abs(Tw.ivAllowZero(this.GetAbility(), "empower_slow"));
        }
        OnRefresh(): void {
            this.slowPct = math.abs(Tw.ivAllowZero(this.GetAbility(), "empower_slow"));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.khandaSlowFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.slowPct;
        }
    }

    // 6. `item_ot_tw_revenants_rapier` (Magical attacks with Intelligence and attack damage on-hit effects)
    @registerAbility("item_ot_tw_revenants_rapier")
    class item_ot_tw_revenants_rapier extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_revenants_rapier_active";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_revenants_rapier_active")
    class modifier_ot_tw_revenants_rapier_active extends Tw.OtItemPassiveBase {
        private inPhantomHit = false;
        private intMagicPct = 0;
        private creatureAtkAsIntRatio = 0;
        private attackRatio = 0;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.intMagicPct = Tw.ivAllowZero(ab, "bonus_int_magic_pct");
            this.creatureAtkAsIntRatio = Tw.ivAllowZero(ab, "creature_attack_as_int_pct") * 0.01;
            this.attackRatio = Tw.ivAllowZero(ab, "dynamo_damage_pct") * 0.01;
        }
        protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            if (!Tw.isWeakIllusion(parent)) {
                hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onRapierAttackLanded, true);
            }
        }
        private onRapierAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || this.inPhantomHit || !this.isPrimaryFast()) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                ab === undefined ||
                ab.IsNull() ||
                !Tw.isEquippedItemActiveUnmuted(p, ab) ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                tgt.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return;
            }
            let intVal: number;
            if (Tw.isHeroOrSpiritBear(p)) {
                intVal = typeof p.GetIntellect === "function" ? math.max(0, p.GetIntellect(false)) : 0;
                const owner = Tw.getUnitSummonOwner(p);
                if (owner !== undefined && owner !== p && Tw.isHeroOrSpiritBear(owner) && typeof owner.GetIntellect === "function") {
                    intVal = math.max(intVal, owner.GetIntellect(false));
                }
            } else {
                intVal = math.max(0, p.GetAverageTrueAttackDamage(tgt) * this.creatureAtkAsIntRatio);
            }
            const magicDmg = intVal * (this.intMagicPct * 0.01);
            const strike = p.GetAverageTrueAttackDamage(tgt) * this.attackRatio;
            if ((magicDmg > 0 || strike > 0) && !tgt.IsMagicImmune()) {
                // Revenant's Brooch spectral impact (CP3); OD TI8 Sanity Eclipse belongs to Sovereign Eclipse.
                Tw.playOneShotFollowFx(
                    "particles/items_fx/revenant_brooch_projectile_explosion.vpcf",
                    tgt,
                    0.25,
                    Tw.TwVfxSlot.DEFAULT,
                    3,
                );
                this.inPhantomHit = true;
                try {
                    Tw.dealNoSpellAmpItemDamage(p, tgt, ab, magicDmg, DamageTypes.MAGICAL);
                    Tw.dealEchoItemDamage(p, tgt, ab, strike, DamageTypes.MAGICAL);
                } finally {
                    this.inPhantomHit = false;
                }
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return this.mergeTraitDeclaredFuncs(
                (M.revRapierPassFuncs ??= [
                    ModifierFunction.CAN_ATTACK_TREES,
                    ModifierFunction.OVERRIDE_ATTACK_MAGICAL,
                    ModifierFunction.ALWAYS_ETHEREAL_ATTACK,
                    ModifierFunction.PROCATTACK_CONVERT_PHYSICAL_TO_MAGICAL,
                ]),
            );
        }
        GetModifierCanAttackTrees(): 0 | 1 {
            return 1;
        }
        GetOverrideAttackMagical(): 0 | 1 {
            if (!this.isPrimaryFast()) return 0;
            const p = this.GetParent();
            const ab = this.GetAbility();
            return p !== undefined &&
                !p.IsNull() &&
                !p.PassivesDisabled() &&
                ab !== undefined &&
                !ab.IsNull() &&
                Tw.isEquippedItemActiveUnmuted(p, ab)
                ? 1
                : 0;
        }
        GetAllowEtherealAttack(): 0 | 1 {
            return this.GetOverrideAttackMagical();
        }
        GetModifierProcAttack_ConvertPhysicalToMagical(): 0 | 1 {
            if (!Tw.IS_SRV || !this.isPrimaryFast()) return 0;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || p.PassivesDisabled()) return 0;
            return this.GetOverrideAttackMagical();
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return this.GetOverrideAttackMagical() === 1
                ? (M.revRapierActStates ??= {
                      [ModifierState.CANNOT_MISS]: true,
                  })
                : Tw.EMPTY_MOD_STATES;
        }
    }

    // 7. `item_ot_tw_berserker_mom` (Attack speed steal and attack lifesteal)
    @registerAbility("item_ot_tw_berserker_mom")
    class item_ot_tw_berserker_mom extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_berserker_mom_passive";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_berserker_mom_passive")
    class modifier_ot_tw_berserker_mom_passive extends Tw.OtItemPassiveBase {
        private asPerHit = 0;
        private asMax = 0;
        private asDur = 0;
        private switchLossPct = 0;
        private victim?: CDOTA_BaseNPC;
        private haste?: UnitAmountModifier;
        private slow?: UnitAmountModifier;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.asPerHit = Tw.ivAllowZero(ab, "as_absorb_per_hit");
            this.asMax = Tw.ivAllowZero(ab, "as_absorb_max");
            this.asDur = Tw.ivAllowZero(ab, "as_absorb_duration");
            this.switchLossPct = math.min(100, Tw.ivAllowZero(ab, "target_switch_loss_pct"));
        }
        protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            if (!Tw.isWeakIllusion(parent)) {
                hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onMomAttackLanded, true);
                hub.subscribeTarget(parent, "ON_DEATH", this, this.clearDrain);
            }
        }
        private clearDrain(): void {
            if (this.haste && !this.haste.IsNull()) this.haste.Destroy();
            if (this.slow && !this.slow.IsNull()) this.slow.Destroy();
            this.haste = this.slow = undefined;
            this.victim = undefined;
        }
        protected onPrimaryStateChanged(_p: CDOTA_BaseNPC | undefined, active: boolean): void {
            if (!active || this.asMax <= 0) {
                this.clearDrain();
                return;
            }
            // A potency refresh can lower the cap before the next hit.
            // Keep earned speed up to that cap without extending either timer.
            if (this.haste && !this.haste.IsNull() && this.haste.amount > this.asMax) {
                this.haste.setAmount(this.asMax);
            }
            if (this.slow && !this.slow.IsNull() && this.slow.amount > this.asMax) {
                this.slow.setAmount(this.asMax);
            }
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) this.clearDrain();
            super.OnDestroy();
        }
        private onMomAttackLanded(event: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || !this.isPrimaryFast() || this.asDur <= 0 || this.asMax <= 0 || this.asPerHit <= 0) return;
            const p = this.GetParent();
            const t = event.target;
            const ab = this.GetAbility();
            if (event.attacker !== p || !p.IsAlive() || p.PassivesDisabled() || p.IsMuted() ||
                !Tw.isEligibleCombatRecipient(t) || t.IsBuilding() || t.IsOther() ||
                t.GetTeamNumber() === p.GetTeamNumber() || !Tw.isEquippedItemActiveUnmuted(p, ab)) return;

            // The modifiers own the amounts and expiry. A dispelled slow starts at one hit
            // and removing an extra Mask cannot take away another copy's active effect.
            if (!this.haste || this.haste.IsNull()) this.clearDrain();
            let speed = this.haste?.amount ?? 0;
            if (this.victim !== t) {
                if (Tw.isEligibleCombatRecipient(this.victim) && !this.victim.IsOutOfGame()) {
                    if (event.no_attack_cooldown) return;
                    speed = speed * (1 - this.switchLossPct * 0.01);
                }
                if (this.slow && !this.slow.IsNull()) this.slow.Destroy();
                this.slow = undefined;
                this.victim = t;
            }
            if (!this.haste) {
                this.haste = p.AddNewModifier(p, ab, "modifier_ot_tw_mom_as_steal", { duration: this.asDur }) as UnitAmountModifier | undefined;
            } else {
                this.haste.SetDuration(this.asDur, true);
            }
            if (!this.haste || this.haste.IsNull()) return;
            const gained = math.min(this.asMax, speed + this.asPerHit);
            if (this.haste.amount !== gained) this.haste.setAmount(gained);
            if (t.IsDebuffImmune()) return;
            if (!this.slow || this.slow.IsNull()) {
                this.slow = t.AddNewModifier(p, ab, "modifier_ot_tw_mom_as_debuff", { duration: this.asDur }) as UnitAmountModifier | undefined;
            } else {
                this.slow.SetDuration(this.asDur, true);
            }
            if (this.slow && !this.slow.IsNull()) {
                const previous = this.slow.amount;
                const slow = math.min(this.asMax, previous + this.asPerHit);
                if (previous !== slow) this.slow.setAmount(slow);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_mom_as_steal")
    class modifier_ot_tw_mom_as_steal extends RelicTimed {
        IsHidden(): boolean {
            return this.amount <= 0;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_berserker_mom", "mask_of_madness");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.momStealFuncs ??= [ModifierFunction.ATTACKSPEED_BONUS_CONSTANT]);
        }
        GetModifierAttackSpeedBonus_Constant(): number {
            return math.max(0, this.amount);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_mom_as_debuff")
    class modifier_ot_tw_mom_as_debuff extends RelicTimed {
        IsHidden(): boolean {
            return this.amount <= 0;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_berserker_mom", "mask_of_madness");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.momDebuffFuncs ??= [ModifierFunction.ATTACKSPEED_BONUS_CONSTANT]);
        }
        GetModifierAttackSpeedBonus_Constant(): number {
            return -math.max(0, this.amount);
        }
    }

    // 8. `item_ot_tw_disperser` (Mana burn, enemy slow, friendly phase and mana return)
    @registerAbility("item_ot_tw_disperser")
    class item_ot_tw_disperser extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_disperser_passive";
        }
        GetAOERadius(): number {
            return Tw.ivAllowZero(this, "active_radius");
        }
        CastFilterResultTarget(target: CDOTA_BaseNPC): UnitFilterResult {
            return Tw.filterDualTeamUnitTarget(this.GetCaster(), target);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            const target = this.GetCursorTarget();
            if (caster === undefined || caster.IsNull() || target === undefined || target.IsNull() || !target.IsAlive()) {
                return;
            }
            const center = target.GetAbsOrigin();
            const rad = math.max(0, Tw.ivAllowZero(this, "active_radius"));
            Tw.emitItemSound("Item.Disperser.Cast", caster);

            if (target.GetTeamNumber() === caster.GetTeamNumber()) {
                Tw.emitItemSound("Item.Disperser.Target.Ally", target);
                Tw.playOneShotFollowFx(
                    "particles/items_fx/generic_item_spell_caster_core_disperser_target_blast.vpcf",
                    target,
                );
                const allyDur = Tw.ivAllowZero(this, "ally_effect_duration");
                const allies = rad <= 0 ? [target] : FindUnitsInRadius(
                    caster.GetTeamNumber(),
                    center,
                    undefined,
                    rad,
                    UnitTargetTeam.FRIENDLY,
                    UnitTargetType.HERO + UnitTargetType.BASIC,
                    UnitTargetFlags.NONE,
                    FindOrder.ANY,
                    false,
                );
                let sawPrimaryAlly = false;
                for (let i = 0; i < allies.length; i++) {
                    const a = allies[i];
                    if (a === undefined || a.IsNull() || !a.IsAlive()) continue;
                    if (a === target) sawPrimaryAlly = true;
                    a.Purge(false, true, false, false, false);
                    if (allyDur > 0) a.AddNewModifier(caster, this, "modifier_ot_tw_disperser_ally", { duration: allyDur });
                }
                if (!sawPrimaryAlly && target.IsAlive()) {
                    target.Purge(false, true, false, false, false);
                    if (allyDur > 0) target.AddNewModifier(caster, this, "modifier_ot_tw_disperser_ally", { duration: allyDur });
                }
                return;
            }

            if (target.TriggerSpellAbsorb(this)) {
                return;
            }
            Tw.emitItemSound("Item.Disperser.Target.Enemy", target);
            Tw.playOneShotFollowFx(
                "particles/items_fx/generic_item_spell_caster_core_disperser_target_blast.vpcf",
                target,
            );
            const enemyDur = Tw.ivAllowZero(this, "enemy_effect_duration");
            const canExecuteSummon = Tw.ivAllowZero(this, "summon_instant_kill") > 0;
            const enemies = rad <= 0 ? [target] : FindUnitsInRadius(
                caster.GetTeamNumber(),
                center,
                undefined,
                rad,
                UnitTargetTeam.ENEMY,
                UnitTargetType.HERO + UnitTargetType.BASIC,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
                false,
            );
            const applyEnemySuppress = (e: CDOTA_BaseNPC): void => {
                if (e.IsNull() || !e.IsAlive() || e.IsMagicImmune() || e.IsDebuffImmune()) return;
                e.Purge(true, false, false, false, false);
                if (enemyDur > 0) e.AddNewModifier(caster, this, "modifier_ot_tw_disperser_purge", {
                    duration: Tw.scaleEnemyDebuffDur(caster, e, enemyDur),
                });
                if (!canExecuteSummon || (!Tw.isWeakIllusion(e) && !e.IsSummoned())) return;
                const uName = e.GetUnitName();
                const isProtectedEncounter =
                    e.IsRealHero() ||
                    e.IsConsideredHero() ||
                    e.IsAncient() ||
                    Tw.hasEntFlag(
                        e,
                        Tw.TwUnitFlag.PERSISTENT |
                            Tw.TwUnitFlag.IS_COMMANDER |
                            Tw.TwUnitFlag.IS_CAPTAIN |
                            Tw.TwUnitFlag.IS_HERO_CREEP |
                            Tw.TwUnitFlag.IS_ENEMY_LEADER,
                    ) ||
                    Tw.hasEntFlag2(e, 1 << 9) ||
                    string.find(uName, "npc_ot_u_eb", 1, true)[0] !== undefined;
                if (!isProtectedEncounter) {
                    const hub = Tw.getItemEventHub();
                    if (hub !== undefined) {
                        hub.executePersistentSafeLethalKill(e, caster, this);
                    } else {
                        e.Kill(this, caster);
                    }
                }
            };
            let sawPrimaryEnemy = false;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined) continue;
                if (e === target) sawPrimaryEnemy = true;
                applyEnemySuppress(e);
            }
            if (!sawPrimaryEnemy) {
                applyEnemySuppress(target);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_disperser_passive")
    class modifier_ot_tw_disperser_passive extends Tw.OtItemPassiveBase {
        private manaBurn = 0;
        private illuBurnMult = 0;
        private dmgPerBurn = 0;
        private emptyShare = 0;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.manaBurn = Tw.ivAllowZero(ab, "feedback_mana_burn");
            this.illuBurnMult = math.max(0, Tw.ivAllowZero(ab, "illusion_mana_burn_pct")) * 0.01;
            this.dmgPerBurn = Tw.ivAllowZero(ab, "damage_per_burn");
            this.emptyShare = Tw.ivAllowZero(ab, "empty_attack_pct") * 0.01;
        }
        protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onDisperserAttackLanded, true);
        }
        private onDisperserAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || !this.isPrimaryFast()) return;
            const p = this.GetParent();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                p.PassivesDisabled() ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                tgt.IsMagicImmune() ||
                tgt.GetTeamNumber() === p.GetTeamNumber() ||
                tgt.GetMaxMana() <= 0
            ) {
                return;
            }
            const isWeakIllu = Tw.isWeakIllusion(p);
            const effBurn = isWeakIllu ? this.manaBurn * this.illuBurnMult : this.manaBurn;
            if (effBurn <= 0 || p.IsMuted() || params.attacker !== p) return;
            const burned = math.min(tgt.GetMana(), effBurn);
            const ab = this.GetAbility();
            const safeAb = ab !== undefined && !ab.IsNull() ? ab : undefined;
            if (burned > 0) tgt.Script_ReduceMana(burned, safeAb ?? p);
            if (burned > 0) Tw.playOneShotFollowFx(
                "particles/generic_gameplay/generic_manaburn.vpcf",
                tgt,
                0.2,
                Tw.TwVfxSlot.MANA_BURN,
            );
            const shortage = !isWeakIllu && burned < effBurn
                ? (1 - burned / effBurn) * p.GetAverageTrueAttackDamage(tgt) * this.emptyShare : 0;
            const dmg = burned * this.dmgPerBurn + shortage;
            if (dmg > 0) {
                Tw.dealEchoItemDamage(
                    p,
                    tgt,
                    safeAb,
                    dmg,
                    DamageTypes.PHYSICAL,
                    DamageFlag.NO_SPELL_LIFESTEAL,
                );
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_disperser_ally")
    class modifier_ot_tw_disperser_ally extends BaseModifier {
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
            return Tw.resolveItemStemTex("item_ot_tw_disperser", "disperser");
        }
        GetEffectName(): string {
            return "particles/items_fx/disperser_buff.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        OnCreated(): void {
            this.OnRefresh();
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            const amount = (p.GetMaxMana() - p.GetMana()) * Tw.ivAllowZero(ab, "restore_missing_mana_pct") * 0.01;
            if (amount > 0) p.GiveMana(amount);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (M.disperserAllyStates ??= { [ModifierState.NO_UNIT_COLLISION]: true });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_disperser_purge")
    class modifier_ot_tw_disperser_purge extends BaseModifier {
        private maxSlow = 0;
        private minSlow = 0;
        OnCreated(): void {
            this.OnRefresh();
        }
        OnRefresh(): void {
            const ab = this.GetAbility();
            this.maxSlow = Tw.ivAllowZero(ab, "enemy_slow_pct");
            this.minSlow = math.min(this.maxSlow, Tw.ivAllowZero(ab, "enemy_slow_floor_pct"));
        }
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
            return Tw.resolveItemStemTex("item_ot_tw_disperser", "disperser");
        }
        GetEffectName(): string {
            return "particles/items_fx/diffusal_slow.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.disperserSlowFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            const dur = math.max(0.1, this.GetDuration());
            const rem = math.max(0, this.GetRemainingTime());
            return -math.max(this.minSlow, this.maxSlow * (rem / dur));
        }
    }
}
registerTimewarpedItemsGroupA1();

// ============================================================================
// Group A2 (`#9..#16`): Core Artifacts (First Half, `8`) — keeps LuaJIT chunk locals < 50/200
// ============================================================================

// Vanilla Abyssal emblem sprite (1 particle + arcs, 1.25 s, self-sets CP3); the detonation plays the full abyssal_blade.vpcf.
const ABYSSAL_STACK_FX = "particles/items_fx/abyssal_blade_impact_pnt.vpcf";

function registerTimewarpedItemsGroupA2(): void {
    // 9. Abyssal builds 4 pursuit stacks per target on damage and detonates on the next hit.
    @registerAbility("item_ot_tw_abyssal_blade")
    class item_ot_tw_abyssal_blade extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_abyssal_blade_passive";
        }
        PiercesDebuffImmunity(): boolean { return true; }
        CastFilterResultTarget(target: CDOTA_BaseNPC): UnitFilterResult {
            return Tw.filterEnemyUnitTarget(this.GetCaster(), target, true);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            const target = this.GetCursorTarget();
            if (caster === undefined || caster.IsNull() || target === undefined || target.IsNull() || !target.IsAlive()) {
                return;
            }
            if (target.TriggerSpellAbsorb(this)) return;
            const startPos = caster.GetAbsOrigin();
            const tgtPos = target.GetAbsOrigin();
            const distX = tgtPos.x - startPos.x;
            const distY = tgtPos.y - startPos.y;
            const blinkThresh = caster.Script_GetAttackRange() + Tw.ivAllowZero(this, "blink_margin");
            if (
                !caster.IsRooted() &&
                !caster.IsRangedAttacker() &&
                distX * distX + distY * distY > blinkThresh * blinkThresh
            ) {
                // Vanilla Abyssal blink pair (CP0 only); the fall-2025 Blink set belongs to Arcane Blink.
                const startFx = ParticleManager.CreateParticle(
                    "particles/items_fx/abyssal_blink_start.vpcf",
                    ParticleAttachment.WORLDORIGIN,
                    undefined,
                );
                ParticleManager.SetParticleControl(startFx, 0, startPos);
                ParticleManager.ReleaseParticleIndex(startFx);

                ProjectileManager.ProjectileDodge(caster);
                const fwd = target.GetForwardVector();
                const len = math.sqrt(fwd.x * fwd.x + fwd.y * fwd.y);
                const dx = len > 0.01 ? fwd.x / len : 1;
                const dy = len > 0.01 ? fwd.y / len : 0;
                const offset = Tw.ivAllowZero(this, "blink_offset");
                const rawBehind = Vector(tgtPos.x - dx * offset, tgtPos.y - dy * offset, tgtPos.z);
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.displaceUnitAirSafe(caster, rawBehind, startPos);
                } else {
                    FindClearSpaceForUnit(caster, rawBehind, true);
                }
                caster.FaceTowards(tgtPos);

                const endFx = ParticleManager.CreateParticle(
                    "particles/items_fx/abyssal_blink_end.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    caster,
                );
                ParticleManager.ReleaseParticleIndex(endFx);
            }

            Tw.emitItemSound("DOTA_Item.AbyssalBlade.Activate", target);
            Tw.playOneShotFollowFx("particles/items_fx/abyssal_blade_crimson_jugger.vpcf", target);
            const stun = Tw.scaleEnemyDebuffDur(caster, target, Tw.ivAllowZero(this, "stun_duration"));
            if (stun > 0) target.AddNewModifier(caster, this, "modifier_ot_tw_abyssal_stun", { duration: stun });
            const passive = caster.FindModifierByName(this.GetIntrinsicModifierName()) as
                | modifier_ot_tw_abyssal_blade_passive
                | undefined;
            if (passive !== undefined && !passive.IsNull()) {
                // Overwhelm counts as exactly 1 pursuit hit: adds 1 stack if < maxStacks, or detonates if already full.
                passive.applyPursuitHit(target, GameRules.GetGameTime(), this);
                passive.inOverwhelmCast = true;
            }
            try {
                if (!target.IsNull() && target.IsAlive()) {
                    Tw.dealNoSpellAmpItemDamage(
                        caster, target, this, Tw.ivBaseNoOverride(this, "overwhelm_damage", 0), DamageTypes.PHYSICAL,
                        Tw.itemDamageShare("item_ot_tw_abyssal_blade", "overwhelm_damage"),
                    );
                }
            } finally {
                if (passive !== undefined && !passive.IsNull()) passive.inOverwhelmCast = false;
            }
            if (!target.IsNull() && target.IsAlive() && !caster.IsNull() && caster.IsAlive()) {
                caster.MoveToTargetToAttack(target);
            }
        }
    }

    // Per-target MULTIPLE pursuit mark so AoE/cleave never wipes boss stacks and carriers never overwrite each other.
    // No persistent marker: each stack gain flashes Abyssal's own emblem (see ABYSSAL_STACK_FX).
    @registerModifier(MOD_FILE, "modifier_ot_tw_abyssal_pursuit")
    class modifier_ot_tw_abyssal_pursuit extends RelicTimed {
        public lastStackAt = -1;
        public usedBlade?: CDOTA_Item;

        GetAttributes(): ModifierAttribute { return ModifierAttribute.MULTIPLE; }
        IsPurgable(): boolean { return false; }
        PiercesDebuffImmunity(): boolean { return true; }
        GetTexture(): string { return "item_abyssal_blade"; }
        DeclareFunctions(): ModifierFunction[] {
            return (M.abyssalPursuitFuncs ??= [ModifierFunction.TOOLTIP]);
        }
        OnTooltip(): number {
            return this.GetStackCount();
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_abyssal_blade_passive")
    class modifier_ot_tw_abyssal_blade_passive extends Tw.OtItemPassiveBase {
        private meleeRangeBonus = 0;
        private window = 0;
        private attackShare = 0;
        private recoveryShare = 0;
        private recoveryCapFrac = 0;
        private maxStacks = 0;
        private stackIcd = 0;
        public inOverwhelmCast = false;
        private inPursuitDetonate = false;
        private lastTarget?: CDOTA_BaseNPC;
        private lastMod?: modifier_ot_tw_abyssal_pursuit;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.meleeRangeBonus = Tw.ivAllowZero(ab, "base_attack_range_melee");
            this.window = Tw.ivAllowZero(ab, "pursuit_window");
            this.attackShare = Tw.ivAllowZero(ab, "pursuit_attack_pct") * 0.01;
            this.recoveryShare = Tw.ivAllowZero(ab, "pursuit_recovery_pct") * 0.01;
            this.recoveryCapFrac = math.max(0, math.min(1, Tw.ivAllowZero(ab, "pursuit_recovery_cap_pct") * 0.01));
            this.maxStacks = math.max(0, math.floor(Tw.ivAllowZero(ab, "pursuit_max_stacks")));
            this.stackIcd = math.max(0, Tw.ivAllowZero(ab, "pursuit_icd"));
        }
        protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            if (Tw.isWeakIllusion(parent)) return;
            hub.subscribeSource(parent, "ON_TAKEDAMAGE", this, this.onPursuitDamage, true, false);
            hub.subscribeTarget(parent, "ON_DEATH", this, this.clearCache);
        }
        protected onPrimaryStateChanged(_parent: CDOTA_BaseNPC | undefined, active: boolean): void {
            if (!active) this.clearCache();
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) this.clearCache();
            super.OnDestroy();
        }
        private clearCache(): void {
            this.lastTarget = undefined;
            this.lastMod = undefined;
        }
        private findOwnMark(
            p: CDOTA_BaseNPC,
            ab: CDOTABaseAbility,
            target: CDOTA_BaseNPC,
        ): modifier_ot_tw_abyssal_pursuit | undefined {
            if (this.lastTarget === target) {
                const cached = this.lastMod;
                if (
                    cached !== undefined &&
                    !cached.IsNull() &&
                    cached.GetParent() === target &&
                    cached.GetCaster() === p &&
                    cached.GetAbility() === ab &&
                    cached.GetRemainingTime() > 0
                ) {
                    return cached;
                }
                this.clearCache();
            }
            const mods = target.FindAllModifiersByName("modifier_ot_tw_abyssal_pursuit");
            for (let i = 0; i < mods.length; i++) {
                const m = mods[i] as modifier_ot_tw_abyssal_pursuit;
                if (
                    m !== undefined &&
                    !m.IsNull() &&
                    m.GetCaster() === p &&
                    m.GetAbility() === ab &&
                    m.GetRemainingTime() > 0
                ) {
                    this.lastTarget = target;
                    this.lastMod = m;
                    return m;
                }
            }
            return undefined;
        }
        private onPursuitDamage(ev: ModifierInstanceEvent): void {
            if (
                !Tw.IS_SRV ||
                ev === undefined ||
                this.inPursuitDetonate ||
                this.inOverwhelmCast ||
                !this.isPrimaryFast()
            ) {
                return;
            }
            if ((ev.damage ?? 0) <= 0) return;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && hub.isReflectOrHpLoss(ev.damage_flags)) return;
            const p = this.GetParent();
            const target = ev.unit;
            if (ev.attacker !== p || target === undefined || target.IsNull() || target === p) return;
            this.applyPursuitHit(target, GameRules.GetGameTime());
        }
        public applyPursuitHit(target: CDOTA_BaseNPC, now: number, usedBlade?: CDOTA_Item): void {
            if (
                !Tw.IS_SRV ||
                !this.isPrimaryFast() ||
                this.inPursuitDetonate ||
                this.window <= 0 ||
                this.maxStacks <= 0
            ) {
                return;
            }
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                p.IsMuted() ||
                ab === undefined ||
                ab.IsNull() ||
                !Tw.isEquippedItemActiveUnmuted(p, ab) ||
                !Tw.isCarrierActiveForHubProc(p, target) ||
                !Tw.isEligibleCombatRecipient(target) ||
                target.GetTeamNumber() === p.GetTeamNumber() ||
                target.IsBuilding() ||
                target.IsOther()
            ) {
                return;
            }
            const mod = this.findOwnMark(p, ab, target);
            if (mod === undefined) {
                const created = target.AddNewModifier(p, ab, "modifier_ot_tw_abyssal_pursuit", {
                    duration: this.window,
                }) as modifier_ot_tw_abyssal_pursuit | undefined;
                if (created === undefined || created.IsNull()) return;
                created.SetStackCount(1);
                created.lastStackAt = now;
                if (usedBlade !== undefined) created.usedBlade = usedBlade;
                this.lastTarget = target;
                this.lastMod = created;
                Tw.playOneShotFollowFx(ABYSSAL_STACK_FX, target, 0.1, Tw.TwVfxSlot.ABYSSAL_PURSUIT);
                return;
            }
            if (this.stackIcd > 0 && now - mod.lastStackAt < this.stackIcd) {
                return;
            }
            if (usedBlade !== undefined) mod.usedBlade = usedBlade;
            const curStacks = mod.GetStackCount();
            if (curStacks < this.maxStacks) {
                const nextStacks = math.min(this.maxStacks, curStacks + 1);
                mod.SetStackCount(nextStacks);
                mod.SetDuration(this.window, true);
                mod.lastStackAt = now;
                Tw.playOneShotFollowFx(ABYSSAL_STACK_FX, target, 0.1, Tw.TwVfxSlot.ABYSSAL_PURSUIT);
                return;
            }
            const count = curStacks;
            const used = usedBlade ?? mod.usedBlade;
            const blade =
                used !== undefined &&
                !used.IsNull() &&
                used !== ab &&
                Tw.isEquippedItemActiveUnmuted(p, used) &&
                used.GetCaster() === p
                    ? used
                    : ab;
            this.inPursuitDetonate = true;
            try {
                // Consume before dealing damage so nested triggers cannot double-detonate the same mark.
                if (this.lastMod === mod) this.clearCache();
                if (!mod.IsNull()) mod.Destroy();
                const left = blade.GetCooldownTimeRemaining();
                if (left > 0 && this.recoveryShare > 0 && this.recoveryCapFrac > 0) {
                    const cutFrac = math.min(this.recoveryCapFrac, count * this.recoveryShare);
                    const next = left * (1 - cutFrac);
                    blade.EndCooldown();
                    if (next > 0) blade.StartCooldown(next);
                }
                if (usedBlade === undefined) {
                    Tw.emitItemSound("DOTA_Item.AbyssalBlade.Activate", target);
                }
                // Untouched vanilla purple Abyssal detonation, distinct from Overwhelm's crimson active strike.
                Tw.playOneShotFollowFx("particles/items2_fx/ot_vanilla_abyssal_blade.vpcf", target, 0.15);
                if (this.attackShare > 0 && count > 0) {
                    Tw.dealEchoItemDamage(
                        p,
                        target,
                        blade,
                        p.GetAverageTrueAttackDamage(target) * this.attackShare * count,
                        DamageTypes.PHYSICAL,
                    );
                }
            } finally {
                this.inPursuitDetonate = false;
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.abyssalPassFuncs ??= [ModifierFunction.ATTACK_RANGE_BONUS]);
        }
        GetModifierAttackRangeBonus(): number {
            const p = this.GetParent();
            return p !== undefined && !p.IsNull() && !p.IsRangedAttacker() ? this.meleeRangeBonus : 0;
        }
    }

    @registerAbility("item_ot_tw_basher")
    class item_ot_tw_basher extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_basher_passive";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_basher_passive")
    class modifier_ot_tw_basher_passive extends Tw.OtItemPassiveBase {
        private bonusDamage = 0;
        private bashChanceMelee = 0;
        private bashChanceRanged = 0;
        private bashRecovery = 0;
        private bashDur = 0;
        private bashDmg = 0;
        private followupShare = 0;
        private stunnedAmpPct = 0;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.bonusDamage = Tw.ivAllowZero(ab, "bonus_damage");
            this.bashChanceMelee = Tw.ivAllowZero(ab, "bash_chance_melee");
            this.bashChanceRanged = Tw.ivAllowZero(ab, "bash_chance_ranged");
            this.bashRecovery = Tw.ivAllowZero(ab, "bash_recovery_hits");
            this.bashDur = Tw.ivAllowZero(ab, "bash_duration");
            this.bashDmg = Tw.ivAllowZero(ab, "bash_damage");
            this.followupShare = Tw.ivAllowZero(ab, "bash_followup_attack_pct") * 0.01;
            this.stunnedAmpPct = Tw.ivAllowZero(ab, "stunned_outgoing_amp_pct");
        }
        protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            if (!Tw.isWeakIllusion(parent)) {
                hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onBasherAttackLanded, true);
            }
        }
        private onBasherAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || !this.isPrimaryFast()) return;
            const p = this.GetParent();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                params.attacker !== p ||
                p.PassivesDisabled() ||
                p.IsMuted() ||
                Tw.isWeakIllusion(p) ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                tgt.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return;
            }
            const bashPct = p.IsRangedAttacker() ? this.bashChanceRanged : this.bashChanceMelee;
            const ab = this.GetAbility();
            if (!Tw.isEquippedItemActiveUnmuted(p, ab)) return;
            const recovering = Tw.consumeBasherRecoveryHit(tgt);
            if (!Tw.rollPrdPct(bashPct, PseudoRandom.ITEM_BASHER, p)) return;
            Tw.emitItemSound("DOTA_Item.SkullBasher", tgt);
            let stunned = false;
            if (!recovering && !tgt.IsStunned() && this.bashDur > 0) {
                const duration = Tw.scaleEnemyDebuffDur(p, tgt, this.bashDur);
                const bash = tgt.AddNewModifier(p, ab, "modifier_bashed", { duration });
                if (bash !== undefined && !bash.IsNull()) {
                    Tw.beginBasherRecovery(tgt, this.bashRecovery);
                    stunned = true;
                }
            }
            // Both components are already potency-scaled. Pay once, even during recovery.
            const extra = stunned ? 0 : p.GetAverageTrueAttackDamage(tgt) * this.followupShare;
            Tw.dealEchoItemDamage(p, tgt, ab, this.bashDmg + extra, DamageTypes.PHYSICAL);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.basherPassFuncs ??= [
                ModifierFunction.PREATTACK_BONUS_DAMAGE,
                ModifierFunction.TOTALDAMAGEOUTGOING_PERCENTAGE,
            ]);
        }
        GetModifierPreAttack_BonusDamage(): number {
            return this.bonusDamage;
        }
        GetModifierTotalDamageOutgoing_Percentage(event: ModifierAttackEvent): number {
            if (!Tw.IS_SRV || !this.isPrimaryFast() || this.stunnedAmpPct <= 0 || event === undefined) {
                return 0;
            }
            const tgt = event.target;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull() && !Tw.isWeakIllusion(p) &&
                tgt !== undefined && !tgt.IsNull() && tgt.GetTeamNumber() !== p.GetTeamNumber() && tgt.IsStunned()) {
                return this.stunnedAmpPct;
            }
            return 0;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_abyssal_stun")
    class modifier_ot_tw_abyssal_stun extends BaseModifier {
        PiercesDebuffImmunity(): boolean { return true; }
        IgnoreTenacity(): boolean { return true; }
        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsStunDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        IsPurgeException(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_abyssal_blade", "abyssal_blade");
        }
        GetEffectName(): string {
            return "particles/generic_gameplay/generic_stunned.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.OVERHEAD_FOLLOW;
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (M.abyssalStunStates ??= {
                [ModifierState.STUNNED]: true,
            });
        }
    }

    // 10. `item_ot_tw_arcane_blink` (Blink restoration and per-cast mana and cooldown refunds)
    @registerAbility("item_ot_tw_arcane_blink")
    class item_ot_tw_arcane_blink extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_arcane_blink_passive";
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || !caster.IsAlive()) return;
            const origin = caster.GetAbsOrigin();
            const cursor = this.GetCursorPosition();
            const maxRange = Tw.ivAllowZero(this, "blink_range") + caster.GetCastRangeBonus();
            const dx = cursor.x - origin.x;
            const dy = cursor.y - origin.y;
            const dist = math.sqrt(dx * dx + dy * dy);
            const destRaw =
                dist > maxRange && dist > 1
                    ? Vector(origin.x + (dx / dist) * maxRange, origin.y + (dy / dist) * maxRange, cursor.z)
                    : cursor;

            const startFx = ParticleManager.CreateParticle(
                "particles/econ/events/seasonal_reward_line_fall_2025/blink_dagger_start_fallrewardline_2025.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(startFx, 0, origin);
            Tw.destroyTimedParticle(startFx, 1.2);

            ProjectileManager.ProjectileDodge(caster);
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.displaceUnitAirSafe(caster, destRaw, origin);
            } else {
                FindClearSpaceForUnit(caster, destRaw, true);
            }
            Tw.emitItemSound("DOTA_Item.Arcane_Blink.Activate", caster);
            Tw.playOneShotFollowFx(
                "particles/econ/events/seasonal_reward_line_fall_2025/blink_dagger_end_fallrewardline_2025.vpcf",
                caster,
            );

            caster.Heal(Tw.ivAllowZero(this, "heal_amount"), this);
            if (caster.GetMaxMana() > 0) {
                caster.GiveMana(Tw.ivAllowZero(this, "mana_amount") + Tw.safeGetUnitAttr(caster, "int") * Tw.ivAllowZero(this, "bonus_int_pct") * 0.01);
            }
            caster.AddNewModifier(caster, this, "modifier_ot_tw_arcane_blink_buff", {
                duration: Tw.ivAllowZero(this, "buff_duration"),
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_arcane_blink_passive")
    class modifier_ot_tw_arcane_blink_passive extends Tw.OtItemPassiveBase {
        private dmgCooldown = 0;
        private flatInt = 0;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.dmgCooldown = Tw.ivAllowZero(ab, "blink_damage_cooldown");
            this.flatInt = Tw.ivAllowZero(ab, "bonus_intellect");
        }
        DeclareFunctions(): ModifierFunction[] {
            return this.mergeTraitDeclaredFuncs(
                (M.arcaneBlinkPassFuncs ??= [ModifierFunction.STATS_INTELLECT_BONUS]),
            );
        }
        GetModifierBonusStats_Intellect(): number {
            return this.isPrimaryFast() ? this.flatInt : 0;
        }
        protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            if (!Tw.isWeakIllusion(parent)) {
                hub.subscribeTarget(parent, "ON_TAKEDAMAGE", this, this.onBlinkCarrierDamaged, true);
            }
        }
        private onBlinkCarrierDamaged(params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || params === undefined || (params.damage ?? 0) <= 0) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && hub.isReflectOrHpLoss(params.damage_flags)) return;
            const att = params.attacker;
            if (
                att !== undefined &&
                !att.IsNull() &&
                att !== p &&
                att.GetTeamNumber() !== p.GetTeamNumber() &&
                Tw.isHeroOrLeaderThreat(att)
            ) {
                const ab = this.GetAbility();
                if (ab !== undefined && !ab.IsNull() && ab.GetCooldownTimeRemaining() < this.dmgCooldown) {
                    ab.StartCooldown(this.dmgCooldown);
                }
                if (p.HasInventory()) {
                    for (const s of ACTIVE_ITEM_SLOTS) {
                        const it = p.GetItemInSlot(s);
                        if (
                            it !== undefined &&
                            !it.IsNull() &&
                            it !== ab &&
                            it.GetAbilityName() === "item_ot_tw_arcane_blink" &&
                            it.GetCooldownTimeRemaining() < this.dmgCooldown
                        ) {
                            it.StartCooldown(this.dmgCooldown);
                        }
                    }
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_arcane_blink_buff")
    class modifier_ot_tw_arcane_blink_buff extends BaseModifier {
        private castPct = 0;
        private cdrPct = 0;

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
            return Tw.resolveItemStemTex("item_ot_tw_arcane_blink", "arcane_blink");
        }
        OnCreated(): void {
            this.OnRefresh();
            if (Tw.IS_SRV) Tw.getItemEventHub()?.subscribeSource(this.GetParent(), "ON_ABILITY_FULLY_CAST", this, this.onSpell, true);
        }
        OnRefresh(): void {
            const ab = this.GetAbility();
            this.castPct = Tw.ivAllowZero(ab, "mana_refund_pct");
            this.cdrPct = Tw.ivAllowZero(ab, "cdr_pct");
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        private onSpell(event: ModifierAbilityEvent): void {
            const p = this.GetParent();
            const cast = event.ability;
            if (event.unit !== p || !p.IsAlive() || cast === undefined || cast.IsNull() ||
                cast.IsItem() || cast.IsToggle() || cast.IsPassive()) return;
            const cost = Tw.itemProcManaCost(cast);
            if (cost > 0) p.GiveMana(cost * this.castPct * 0.01);
            const lv = math.max(0, cast.GetLevel() - 1);
            const hasCharges = typeof cast.GetMaxAbilityCharges === "function" && cast.GetMaxAbilityCharges(lv) > 0;
            const left = cast.GetCooldownTimeRemaining();
            if (!hasCharges && left > 0 && this.cdrPct > 0) {
                cast.EndCooldown();
                if (this.cdrPct < 100) cast.StartCooldown(left * (1 - this.cdrPct * 0.01));
            }
        }
    }

    // 11. `item_ot_tw_black_king_bar` (7.42 + 6.84 True 100% Spell Immunity BKB)
    @registerAbility("item_ot_tw_black_king_bar")
    class item_ot_tw_black_king_bar extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_bkb_passive";
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || !caster.IsAlive()) return;
            caster.Purge(false, true, false, false, false);
            Tw.emitItemSound("DOTA_Item.BlackKingBar.Activate", caster);
            caster.AddNewModifier(caster, this, "modifier_ot_tw_bkb_avatar", {
                duration: Tw.ivAllowZero(this, "duration"),
            });
            if (caster.HasInventory()) {
                const shareCd = math.max(
                    this.GetCooldownTimeRemaining(),
                    this.GetCooldown(math.max(0, this.GetLevel() - 1)),
                );
                for (let s = 0; s <= 16; s++) {
                    if (s > 8 && s !== 15 && s !== 16) continue;
                    const it = caster.GetItemInSlot(s);
                    if (it !== undefined && !it.IsNull() && it !== this) {
                        const nm = it.GetAbilityName();
                        if (nm === "item_black_king_bar" || nm === "item_ot_tw_black_king_bar") {
                            it.StartCooldown(math.max(it.GetCooldownTimeRemaining(), shareCd));
                        }
                    }
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_bkb_passive")
    class modifier_ot_tw_bkb_passive extends Tw.OtItemPassiveBase {
        protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            if (!Tw.isWeakIllusion(parent)) {
                hub.subscribeSource(parent, "ON_ABILITY_FULLY_CAST", this, this.onSiblingBkbCast, true);
            }
        }
        private onSiblingBkbCast(params: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV) return;
            const castAb = params.ability;
            const myAb = this.GetAbility();
            if (castAb === undefined || castAb.IsNull() || myAb === undefined || myAb.IsNull() || castAb === myAb) return;
            if (castAb.GetAbilityName() === "item_black_king_bar") {
                const shareCd = math.max(castAb.GetCooldownTimeRemaining(), castAb.GetCooldown(math.max(0, castAb.GetLevel() - 1)));
                const p = this.GetParent();
                if (p !== undefined && !p.IsNull() && p.HasInventory()) {
                    for (let s = 0; s <= 16; s++) {
                        if (s > 8 && s !== 15 && s !== 16) continue;
                        const it = p.GetItemInSlot(s);
                        if (it !== undefined && !it.IsNull() && it.GetAbilityName() === "item_ot_tw_black_king_bar") {
                            it.StartCooldown(math.max(it.GetCooldownTimeRemaining(), shareCd));
                        }
                    }
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_bkb_avatar")
    class modifier_ot_tw_bkb_avatar extends BaseModifier {
        private modelScale = 0;
        private avatarMr = 0;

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
            return Tw.resolveItemStemTex("item_ot_tw_black_king_bar", "black_king_bar");
        }
        GetEffectName(): string {
            return "particles/items_fx/black_king_bar_avatar.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        GetStatusEffectName(): string {
            return "particles/status_fx/status_effect_dawnbreaker_fire_wreath_magic_immunity.vpcf";
        }
        StatusEffectPriority(): ModifierPriority {
            return 20 as ModifierPriority;
        }
        private cacheBkbAvatar(): void {
            const ab = this.GetAbility();
            this.modelScale = Tw.ivAllowZero(ab, "model_scale");
            this.avatarMr = Tw.ivAllowZero(ab, "avatar_magic_resist");
        }
        OnCreated(): void {
            this.cacheBkbAvatar();
        }
        OnRefresh(): void {
            this.cacheBkbAvatar();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.bkbBuffFuncs ??= [
                ModifierFunction.MODEL_SCALE,
                ModifierFunction.ABSOLUTE_NO_DAMAGE_MAGICAL,
                ModifierFunction.MAGICAL_RESISTANCE_BONUS,
            ]);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (M.bkbBuffStates ??= {
                [ModifierState.DEBUFF_IMMUNE]: true,
                [ModifierState.MAGIC_IMMUNE]: true,
            });
        }
        GetModifierModelScale(): number {
            return this.modelScale;
        }
        GetAbsoluteNoDamageMagical(): 0 | 1 {
            return this.avatarMr >= 100 ? 1 : 0;
        }
        GetModifierMagicalResistanceBonus(): number {
            return this.avatarMr > 0 && this.avatarMr < 100 ? this.avatarMr : 0;
        }
    }

    // 12. `item_ot_tw_bloodthorn` (Team-Wide 140% Guaranteed Crit + +50 Magic Hit + 60% Pop, `0` True Strike)
    @registerAbility("item_ot_tw_bloodthorn")
    class item_ot_tw_bloodthorn extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_bloodthorn_passive";
        }
        CastFilterResultTarget(target: CDOTA_BaseNPC): UnitFilterResult {
            return Tw.filterEnemyUnitTarget(this.GetCaster(), target, false);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            const target = this.GetCursorTarget();
            if (caster === undefined || caster.IsNull() || target === undefined || target.IsNull() || !target.IsAlive()) {
                return;
            }
            if (target.TriggerSpellAbsorb(this)) {
                return;
            }
            Tw.emitItemSound("DOTA_Item.Bloodthorn.Activate", target);
            target.AddNewModifier(caster, this, "modifier_ot_tw_bloodthorn_debuff", {
                duration: Tw.scaleEnemyDebuffDur(caster, target, Tw.ivAllowZero(this, "silence_duration")),
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_bloodthorn_passive")
    class modifier_ot_tw_bloodthorn_passive extends Tw.OtItemPassiveBase {
        private unsilenceable = false;

        protected cacheSpecials(): void {
            this.unsilenceable = Tw.ivAllowZero(this.GetAbility(), "unsilenceable") > 0;
        }
        GetPriority(): ModifierPriority {
            return ModifierPriority.SUPER_ULTRA;
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return this.isPrimaryFast() && this.unsilenceable
                ? (M.bloodthornPassStates ??= {
                      [ModifierState.SILENCED]: false,
                  })
                : Tw.EMPTY_MOD_STATES;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_bloodthorn_debuff")
    class modifier_ot_tw_bloodthorn_debuff extends BaseModifier {
        private accumDamage = 0;
        private procMagicDmg = 0;
        private popDmgPct = 0;
        private targetCritMult = 0;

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
            return Tw.resolveItemStemTex("item_ot_tw_bloodthorn", "bloodthorn");
        }
        GetEffectName(): string {
            return "particles/econ/items/storm_spirit/storm_spirit_orchid_hat/storm_spirit_orchid.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.OVERHEAD_FOLLOW;
        }
        private cacheBloodthorn(): void {
            const ab = this.GetAbility();
            this.procMagicDmg = Tw.ivAllowZero(ab, "proc_magic_damage");
            this.popDmgPct = Tw.ivAllowZero(ab, "silence_damage_percent");
            this.targetCritMult = Tw.ivAllowZero(ab, "target_crit_multiplier");
        }
        rebindHubSubscriptions(): void {
            this.cacheBloodthorn();
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && p !== undefined && !p.IsNull()) {
                hub.subscribeTarget(p, "ON_ATTACK_LANDED", this, this.onSilencedHit);
                hub.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onSilencedDamaged, true);
            }
        }
        OnCreated(): void {
            this.accumDamage = 0;
            this.rebindHubSubscriptions();
        }
        OnRefresh(): void {
            this.rebindHubSubscriptions();
        }
        private onSilencedHit(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const att = params.attacker;
            if (p === undefined || p.IsNull() || !p.IsAlive() || att === undefined || att.IsNull()) return;
            const ab = this.GetAbility();
            if (ab === undefined || ab.IsNull()) return;
            const caster = this.GetCaster();
            if (!caster || caster.IsNull() || caster.GetTeamNumber() !== att.GetTeamNumber() ||
                att.GetTeamNumber() === p.GetTeamNumber()) return;
            Tw.dealSpellAmpItemDamage(caster, p, ab, this.procMagicDmg, DamageTypes.MAGICAL);
        }
        private onSilencedDamaged(params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            const dmg = params.damage ?? 0;
            if (dmg > 0 && !Tw.getItemEventHub()?.isReflectOrHpLoss(params.damage_flags)) {
                this.accumDamage += dmg;
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            Tw.getItemEventHub()?.unsubscribeMod(p, this);
            const caster = this.GetCaster();
            const ab = this.GetAbility();
            const safeAb = ab !== undefined && !ab.IsNull() ? ab : undefined;
            if (
                this.accumDamage > 0 &&
                this.GetRemainingTime() <= 0.08 &&
                p !== undefined &&
                !p.IsNull() &&
                p.IsAlive() &&
                !p.IsMagicImmune() &&
                caster !== undefined &&
                !caster.IsNull()
            ) {
                const popDmg = this.accumDamage * (this.popDmgPct * 0.01);
                const popFx = ParticleManager.CreateParticle(
                    "particles/items2_fx/orchid_pop.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(popFx, 1, Vector(popDmg, 0, 0));
                ParticleManager.ReleaseParticleIndex(popFx);
                Tw.dealEchoItemDamage(caster, p, safeAb, popDmg, DamageTypes.MAGICAL);
            }
            this.accumDamage = 0;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.bloodthornDebuffFuncs ??= [ModifierFunction.PREATTACK_TARGET_CRITICALSTRIKE]);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (M.bloodthornDebuffStates ??= {
                [ModifierState.SILENCED]: true,
            });
        }
        GetModifierPreAttack_Target_CriticalStrike(): number {
            return this.targetCritMult;
        }
    }

    // 13. Solar Crest converts caster armor into a physical barrier or an impact after armor shred.
    @registerAbility("item_ot_tw_solar_crest")
    class item_ot_tw_solar_crest extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_solar_crest_passive";
        }
        CastFilterResultTarget(target: CDOTA_BaseNPC): UnitFilterResult {
            return Tw.filterDualTeamUnitTarget(this.GetCaster(), target);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            const target = this.GetCursorTarget();
            if (caster === undefined || caster.IsNull() || target === undefined || target.IsNull() || !target.IsAlive()) {
                return;
            }
            const dur = Tw.ivAllowZero(this, "duration");
            if (target.GetTeamNumber() === caster.GetTeamNumber()) {
                Tw.emitItemSound("Item.StarEmblem.Friendly", target);
                target.AddNewModifier(caster, this, "modifier_ot_tw_solar_crest_ally", { duration: dur });
            } else {
                if (target.TriggerSpellAbsorb(this)) return;
                Tw.emitItemSound("Item.StarEmblem.Enemy", target);
                target.AddNewModifier(caster, this, "modifier_ot_tw_solar_crest_enemy", {
                    duration: Tw.scaleEnemyDebuffDur(caster, target, dur),
                });
                const armor = math.max(0, caster.GetPhysicalArmorValue(false));
                Tw.dealEchoItemDamage(caster, target, this,
                    armor * Tw.ivAllowZero(this, "damage_per_armor"), DamageTypes.PHYSICAL);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_solar_crest_passive")
    class modifier_ot_tw_solar_crest_passive extends Tw.OtItemPassiveBase {
        private bonusEvasion = 0;

        protected cacheSpecials(): void {
            this.bonusEvasion = math.max(0, Tw.ivAllowZero(this.GetAbility(), "bonus_evasion"));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.solarPassFuncs ??= [ModifierFunction.EVASION_CONSTANT]);
        }
        GetModifierEvasion_Constant(): number {
            return this.bonusEvasion;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_solar_crest_ally")
    class modifier_ot_tw_solar_crest_ally extends UnitAmountModifier {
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
            return Tw.resolveItemStemTex("item_ot_tw_solar_crest", "solar_crest");
        }
        OnCreated(): void {
            if (Tw.IS_SRV) {
                super.OnCreated();
                this.OnRefresh();
                const p = this.GetParent();
                if (p !== undefined && !p.IsNull()) {
                    const fx = ParticleManager.CreateParticle(
                        "particles/items2_fx/medallion_of_courage_friend.vpcf",
                        ParticleAttachment.OVERHEAD_FOLLOW,
                        p,
                    );
                    setPfxControlEntHitloc(fx, 1, p);
                    this.AddParticle(fx, false, false, -1, false, true);
                }
            }
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            const ab = this.GetAbility();
            const armor = caster && !caster.IsNull() ? math.max(0, caster.GetPhysicalArmorValue(false)) : 0;
            const cap = Tw.ivAllowZero(ab, "ally_barrier") + armor * Tw.ivAllowZero(ab, "barrier_per_armor");
            this.setAmount(cap, cap);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.solarAllyFuncs ??= [ModifierFunction.INCOMING_PHYSICAL_DAMAGE_CONSTANT]);
        }
        GetModifierIncomingPhysicalDamageConstant(event: ModifierAttackEvent): number {
            const cur = math.max(0, this.amount);
            if (!Tw.IS_SRV) {
                if (cur <= 0) return 0;
                const ev = event as (ModifierAttackEvent & { report_max?: boolean | number }) | undefined;
                if (ev !== undefined && ev.report_max) {
                    return math.max(cur, this.maximumAmount);
                }
                return cur;
            }
            if (((event?.damage_flags ?? 0) & DamageFlag.HPLOSS) !== 0) return 0;
            const dmg = event !== undefined ? (event.damage ?? 0) : 0;
            if (cur <= 0 || dmg <= 0) return 0;
            const absorbed = math.min(cur, dmg);
            const nextRem = cur - absorbed;
            this.setAmount(nextRem);
            if (nextRem <= 0) {
                this.Destroy();
            }
            return -absorbed;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_solar_crest_enemy")
    class modifier_ot_tw_solar_crest_enemy extends BaseModifier {
        private armorRed = 0;
        private asRed = 0;
        private msSlow = 0;
        private blindPct = 0;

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
            return Tw.resolveItemStemTex("item_ot_tw_solar_crest", "solar_crest");
        }
        private cacheSolarEnemy(): void {
            const ab = this.GetAbility();
            this.armorRed = math.abs(Tw.ivAllowZero(ab, "enemy_armor_reduction"));
            this.asRed = math.abs(Tw.ivAllowZero(ab, "enemy_attack_speed_reduction"));
            this.msSlow = math.abs(Tw.ivAllowZero(ab, "enemy_move_slow_pct"));
            this.blindPct = Tw.ivAllowZero(ab, "enemy_blind_pct");
        }
        OnCreated(): void {
            this.cacheSolarEnemy();
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const fx = ParticleManager.CreateParticle(
                    "particles/items2_fx/medallion_of_courage.vpcf",
                    ParticleAttachment.OVERHEAD_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(fx, 1, p);
                this.AddParticle(fx, false, false, -1, false, true);
            }
        }
        OnRefresh(): void {
            this.cacheSolarEnemy();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.solarEnemyFuncs ??= [
                ModifierFunction.PHYSICAL_ARMOR_BONUS,
                ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.MISS_PERCENTAGE,
            ]);
        }
        GetModifierPhysicalArmorBonus(): number {
            return -this.armorRed;
        }
        GetModifierAttackSpeedBonus_Constant(): number {
            return -this.asRed;
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.msSlow;
        }
        GetModifierMiss_Percentage(): number {
            return this.blindPct;
        }
    }

    // 14. `item_ot_tw_gleipnir` (`1.22` Passive-Only Storm Cloud + 10-Target Lightning Link + 20% Dead Max-HP Burst + Chain Lightning)
    @registerAbility("item_ot_tw_gleipnir")
    class item_ot_tw_gleipnir extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_gleipnir_passive";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_gleipnir_passive")
    class modifier_ot_tw_gleipnir_passive extends Tw.OtItemPassiveBase {
        private soloShare = 0;
        private bonusAoe = 0;
        private chainChance = 0;
        private chainDmg = 0;
        private maxBounces = 0;
        private bounceRad = 0;
        private cloudInterval = 0;
        private cloudRad = 0;
        private cloudMaxTargets = 0;
        private linkDur = 0;
        private linkDeathHpPct = 0;
        private cloudFx?: ParticleID;
        private nextPulseAt = 0;
        private linkedUnits: CDOTA_BaseNPC[] = [];
        private pendingBoltDmgs: number[] = [];
        private inLinkDetonate = false;
        private lastBoltFxAt = -10;
        private boltFxCountAt = 0;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.bonusAoe = Tw.ivAllowZero(ab, "bonus_aoe");
            this.chainChance = Tw.ivAllowZero(ab, "chain_chance");
            this.chainDmg = Tw.ivAllowZero(ab, "chain_damage");
            this.soloShare = Tw.ivAllowZero(ab, "solo_pool_pct") * 0.01;
            this.maxBounces = math.max(0, math.floor(Tw.ivAllowZero(ab, "chain_strikes")));
            this.bounceRad = Tw.ivAllowZero(ab, "chain_radius");
            this.cloudInterval = Tw.ivAllowZero(ab, "cloud_interval");
            this.cloudRad = Tw.ivAllowZero(ab, "cloud_radius");
            this.cloudMaxTargets = math.max(0, math.floor(Tw.ivAllowZero(ab, "cloud_max_targets")));
            this.linkDur = Tw.ivAllowZero(ab, "link_duration");
            this.linkDeathHpPct = Tw.ivAllowZero(ab, "link_death_max_hp_dmg_pct");
        }
        private isCloudEnabled(): boolean {
            return this.cloudInterval > 0 && this.cloudMaxTargets > 0 && this.linkDur > 0 && this.cloudRad > 0;
        }
        private destroyCloudFx(): void {
            if (this.cloudFx !== undefined) {
                ParticleManager.DestroyParticle(this.cloudFx, false);
                ParticleManager.ReleaseParticleIndex(this.cloudFx);
                this.cloudFx = undefined;
            }
        }
        private syncCloudFx(p: CDOTA_BaseNPC | undefined): void {
            if (!Tw.IS_SRV) return;
            const wantFx =
                this.isPrimaryFast() && this.isCloudEnabled() &&
                p !== undefined &&
                !p.IsNull() &&
                p.IsAlive() &&
                !Tw.isWeakIllusion(p) &&
                !Tw.hasEntFlag(p, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK);
            if (wantFx && this.cloudFx === undefined) {
                this.cloudFx = ParticleManager.CreateParticle(
                    "particles/econ/events/ti10/mjollnir_shield_ti10.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p!,
                );
            } else if (!wantFx && this.cloudFx !== undefined) {
                this.destroyCloudFx();
            }
        }
        protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            if (!Tw.isWeakIllusion(parent)) {
                hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onGleipnirAttackLanded, true);
            }
        }
        protected onPrimaryStateChanged(parent: CDOTA_BaseNPC | undefined, isPrim: boolean): void {
            if (!Tw.IS_SRV) return;
            this.syncCloudFx(parent);
            const hub = Tw.getItemEventHub();
            const inCombat =
                (globalThis as { __otCombatActive?: boolean }).__otCombatActive === true ||
                (parent !== undefined && !parent.IsNull() && hub !== undefined && hub.isUnitInActiveCombat(parent));
            if (!isPrim || !inCombat || parent === undefined || parent.IsNull() || Tw.isWeakIllusion(parent) ||
                !this.isCloudEnabled()) {
                this.nextPulseAt = 0;
                this.StartIntervalThink(-1);
                this.clearLinks();
                return;
            }
            // Potency refreshes can happen several times per second. Preserve the current pulse deadline.
            const now = GameRules.GetGameTime();
            if (this.nextPulseAt <= 0) this.nextPulseAt = now + this.cloudInterval;
            this.nextPulseAt = math.min(this.nextPulseAt, now + this.cloudInterval);
            this.StartIntervalThink(math.max(FrameTime(), this.nextPulseAt - now));
        }
        public onRoundBoundary(isStarting: boolean): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            this.syncCloudFx(p);
            if (!isStarting) {
                this.nextPulseAt = 0;
                this.StartIntervalThink(-1);
                this.clearLinks();
                return;
            }
            if (
                !this.isPrimaryFast() ||
                p === undefined ||
                p.IsNull() ||
                Tw.isWeakIllusion(p) ||
                !this.isCloudEnabled()
            ) {
                this.nextPulseAt = 0;
                this.StartIntervalThink(-1);
                return;
            }
            const now = GameRules.GetGameTime();
            this.nextPulseAt = now + this.cloudInterval;
            this.StartIntervalThink(math.max(FrameTime(), this.cloudInterval));
        }
        OnCreated(params: object): void {
            this.linkedUnits = [];
            this.pendingBoltDmgs = [];
            this.nextPulseAt = 0;
            this.inLinkDetonate = false;
            if (Tw.IS_SRV) M.gleipnirMods?.add(this);
            super.OnCreated(params);
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) {
                M.gleipnirMods?.delete(this);
                this.destroyCloudFx();
                this.clearLinks();
                this.pendingBoltDmgs.length = 0;
            }
            super.OnDestroy();
        }
        private linkOn(unit: CDOTA_BaseNPC): CDOTA_Buff | undefined {
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || unit.IsNull()) return undefined;
            const mod = unit.FindModifierByNameAndCaster("modifier_ot_tw_gleipnir_link", p);
            return mod !== undefined && !mod.IsNull() && mod.GetAbility() === this.GetAbility() ? mod : undefined;
        }
        private clearLinks(): void {
            while (this.linkedUnits.length > 0) {
                const unit = this.linkedUnits.pop()!;
                this.linkOn(unit)?.Destroy();
            }
        }
        public onLinkedUnitRemoved(unit: CDOTA_BaseNPC): void {
            if (!Tw.IS_SRV || this.linkedUnits.length === 0) return;
            const uIdx = Tw.uEntIdx(unit);
            for (let i = this.linkedUnits.length - 1; i >= 0; i--) {
                const u = this.linkedUnits[i];
                if (u === unit || u === undefined || u.IsNull() || (uIdx >= 0 && Tw.uEntIdx(u) === uIdx)) {
                    const last = this.linkedUnits.length - 1;
                    this.linkedUnits[i] = this.linkedUnits[last];
                    this.linkedUnits.pop();
                    if (u === unit || (uIdx >= 0 && Tw.uEntIdx(u) === uIdx)) break;
                }
            }
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV || !this.isPrimaryFast() || !this.isCloudEnabled()) {
                this.nextPulseAt = 0;
                this.StartIntervalThink(-1);
                this.clearLinks();
                return;
            }
            const p = this.GetParent();
            this.syncCloudFx(p);
            const hub = Tw.getItemEventHub();
            const inCombat =
                (globalThis as { __otCombatActive?: boolean }).__otCombatActive === true ||
                (p !== undefined && !p.IsNull() && hub !== undefined && hub.isUnitInActiveCombat(p));
            if (!inCombat) {
                this.nextPulseAt = 0;
                this.StartIntervalThink(-1);
                this.clearLinks();
                return;
            }
            this.nextPulseAt = GameRules.GetGameTime() + this.cloudInterval;
            this.StartIntervalThink(math.max(FrameTime(), this.cloudInterval));
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                p.IsMuted() ||
                !Tw.isEquippedItemActiveUnmuted(p, this.GetAbility()) ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK)
            ) {
                this.clearLinks();
                return;
            }
            // Links persist for their full duration, even when a faster pulse arrives.
            let live = 0;
            let excess: CDOTA_Buff[] | undefined;
            for (let i = 0; i < this.linkedUnits.length; i++) {
                const e = this.linkedUnits[i];
                if (e === undefined || e.IsNull() || !e.IsAlive()) continue;
                const link = this.linkOn(e);
                if (link === undefined) continue;
                if (live >= this.cloudMaxTargets) {
                    if (excess === undefined) excess = [];
                    excess.push(link);
                    continue;
                }
                this.linkedUnits[live++] = e;
            }
            this.linkedUnits.length = live;
            if (excess !== undefined) {
                for (let i = 0; i < excess.length; i++) excess[i].Destroy();
            }
            const effRad = Tw.resolveUnitEffectiveRadius(p, this.cloudRad);
            const enemies = Tw.queryEnemiesSpatialOrFind(
                p.GetTeamNumber(),
                p.GetAbsOrigin(),
                effRad,
                M.enemyScratch,
                UnitTargetFlags.FOW_VISIBLE + UnitTargetFlags.NO_INVIS,
                FindOrder.CLOSEST,
            );
            const ab = this.GetAbility();
            let linked = 0;
            for (let i = 0; i < enemies.length && linked < this.cloudMaxTargets; i++) {
                const e = enemies[i];
                if (
                    e === undefined ||
                    e.IsNull() ||
                    !e.IsAlive() ||
                    e.IsBuilding() ||
                    e.IsOther() ||
                    e.IsInvulnerable() ||
                    e.IsOutOfGame() ||
                    e.IsInvisible()
                ) {
                    continue;
                }
                const existing = this.linkOn(e);
                if (existing !== undefined) {
                    existing.SetDuration(this.linkDur, true);
                    linked++;
                } else if (this.linkedUnits.length < this.cloudMaxTargets) {
                    const mod = e.AddNewModifier(p, ab, "modifier_ot_tw_gleipnir_link", { duration: this.linkDur });
                    if (mod !== undefined && !mod.IsNull()) {
                        this.linkedUnits.push(e);
                        linked++;
                    }
                }
            }
            if (linked > 0) {
                Tw.emitItemSound("Item.Gleipnir.Cast", p);
            }
        }
        public onLinkedUnitDeath(deadUnit: CDOTA_BaseNPC): void {
            if (!Tw.IS_SRV || !this.isPrimaryFast() || this.linkedUnits.length === 0) return;
            const now = GameRules.GetGameTime();
            const deadIdx = Tw.uEntIdx(deadUnit);
            let foundAt = -1;
            for (let i = 0; i < this.linkedUnits.length; i++) {
                const u = this.linkedUnits[i];
                if (u === deadUnit || (deadIdx >= 0 && Tw.uEntIdx(u) === deadIdx)) {
                    foundAt = i;
                    break;
                }
            }
            if (foundAt < 0) return;
            // Remove the dead unit from the active link group immediately to guarantee zero double-detonation.
            const last = this.linkedUnits.length - 1;
            this.linkedUnits[foundAt] = this.linkedUnits[last];
            this.linkedUnits.pop();

            const p = this.GetParent();
            const ab = this.GetAbility();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                p.IsMuted() ||
                !Tw.isEquippedItemActiveUnmuted(p, ab)
            ) {
                return;
            }
            const boltDmg = math.max(1, deadUnit.GetMaxHealth()) * (this.linkDeathHpPct * 0.01);
            if (boltDmg <= 0 || this.linkedUnits.length === 0) return;

            this.pendingBoltDmgs.push(boltDmg);
            if (this.inLinkDetonate) return;

            this.inLinkDetonate = true;
            try {
                if (now > this.lastBoltFxAt + 0.01) {
                    this.lastBoltFxAt = now;
                    this.boltFxCountAt = 0;
                }
                const waveTargets: CDOTA_BaseNPC[] = [];
                let safety = 0;
                while (this.pendingBoltDmgs.length > 0 && safety < this.cloudMaxTargets) {
                    if (this.IsNull() || p.IsNull() || !p.IsAlive()) {
                        break;
                    }
                    safety += 1;
                    const dmg = this.pendingBoltDmgs.pop()!;
                    let write = 0;
                    waveTargets.length = 0;
                    for (let i = 0; i < this.linkedUnits.length; i++) {
                        const target = this.linkedUnits[i];
                        if (
                            target !== undefined &&
                            !target.IsNull() &&
                            target.IsAlive() &&
                            this.linkOn(target) !== undefined
                        ) {
                            this.linkedUnits[write] = target;
                            waveTargets[write] = target;
                            write += 1;
                        }
                    }
                    this.linkedUnits.length = write;
                    for (let i = write - 1; i >= 0; i--) {
                        if (this.IsNull() || p.IsNull() || !p.IsAlive()) {
                            break;
                        }
                        const target = waveTargets[i];
                        if (target === undefined || target.IsNull() || !target.IsAlive()) continue;
                        if (this.boltFxCountAt === 0 || Tw.allowImpactFx(this.boltFxCountAt)) {
                            const tPos = target.GetAbsOrigin();
                            const wFx = ParticleManager.CreateParticle(
                                "particles/items3_fx/gleipnir_fizzle_endcap.vpcf",
                                ParticleAttachment.WORLDORIGIN,
                                undefined,
                            );
                            ParticleManager.SetParticleControl(wFx, 0, tPos);
                            ParticleManager.SetParticleControl(wFx, 1, tPos);
                            ParticleManager.ReleaseParticleIndex(wFx);
                            if (this.boltFxCountAt === 0) {
                                Tw.emitItemSound("Item.Stormcrafter.Lightning", target);
                            }
                            this.boltFxCountAt += 1;
                        }
                        if (!target.IsMagicImmune()) {
                            const safeAb = ab !== undefined && !ab.IsNull() ? ab : undefined;
                            Tw.dealNoSpellAmpItemDamage(p, target, safeAb, dmg, DamageTypes.MAGICAL, Tw.itemDamageShare("item_ot_tw_gleipnir", "link_death_max_hp_dmg_pct"));
                        }
                    }
                }
            } finally {
                this.pendingBoltDmgs.length = 0;
                this.inLinkDetonate = false;
            }
        }
        private onGleipnirAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const firstTgt = params.target;
            const ab = this.GetAbility();
            if (
                p === undefined ||
                p.IsNull() ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                p.IsMuted() ||
                !Tw.isEquippedItemActiveUnmuted(p, ab) ||
                firstTgt === undefined ||
                firstTgt.IsNull() ||
                !firstTgt.IsAlive() ||
                firstTgt.IsBuilding() ||
                firstTgt.IsOther() ||
                firstTgt.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return;
            }
            if (!this.isPrimaryFast() || !Tw.isCarrierActiveForHubProc(p, firstTgt)) return;
            if (this.nextPulseAt <= 0 && this.isCloudEnabled()) {
                this.nextPulseAt = GameRules.GetGameTime();
                this.StartIntervalThink(FrameTime());
            }
            if (this.maxBounces <= 0 || this.linkOn(firstTgt) === undefined || !Tw.rollPct(this.chainChance)) return;
            let liveCount = 0;
            for (let i = 0; i < this.linkedUnits.length; i++) {
                const u = this.linkedUnits[i];
                if (u !== undefined && !u.IsNull() && u.IsAlive() && this.linkOn(u) !== undefined) {
                    this.linkedUnits[liveCount++] = u;
                }
            }
            this.linkedUnits.length = liveCount;
            Tw.emitItemSound("Item.Maelstrom.Chain_Lightning", firstTgt);
            if (liveCount === 1) {
                if (!firstTgt.IsMagicImmune()) {
                    Tw.dealNoSpellAmpItemDamage(p, firstTgt, ab, this.chainDmg + p.GetMaxMana() * this.soloShare);
                }
                return;
            }
            const visited: Record<number, true | undefined> = {};
            let prevEnt: CDOTA_BaseNPC = p;
            let curTgt: CDOTA_BaseNPC | undefined = firstTgt;

            for (let b = 0; b < this.maxBounces && curTgt !== undefined; b++) {
                const cIdx = Tw.uEntIdx(curTgt);
                if (cIdx >= 0) visited[cIdx] = true;
                if (b === 0 || Tw.allowImpactFx(b, this.maxBounces)) {
                    const arc = ParticleManager.CreateParticle(
                        "particles/econ/events/ti10/maelstrom_ti10.vpcf",
                        ParticleAttachment.CUSTOMORIGIN,
                        prevEnt,
                    );
                    setPfxControlEntHitloc(arc, 0, prevEnt);
                    setPfxControlEntHitloc(arc, 1, curTgt);
                    ParticleManager.ReleaseParticleIndex(arc);
                }
                if (!curTgt.IsMagicImmune()) {
                    Tw.dealNoSpellAmpItemDamage(p, curTgt, ab, this.chainDmg, DamageTypes.MAGICAL);
                }
                prevEnt = curTgt;
                curTgt = undefined;
                if (b + 1 < this.maxBounces) {
                    const prevOrig = prevEnt.GetAbsOrigin();
                    // Only this item's live, unpurged links are valid jump targets.
                    let bestDistSq = this.bounceRad * this.bounceRad;
                    for (let n = 0; n < this.linkedUnits.length; n++) {
                        const cand = this.linkedUnits[n];
                        const nIdx = Tw.uEntIdx(cand);
                        if (
                            cand !== undefined &&
                            !cand.IsNull() &&
                            cand.IsAlive() &&
                            !cand.IsInvisible() &&
                            nIdx >= 0 &&
                            !visited[nIdx] &&
                            !cand.IsInvulnerable() &&
                            !cand.IsOutOfGame() &&
                            this.linkOn(cand) !== undefined &&
                            p.CanEntityBeSeenByMyTeam(cand)
                        ) {
                            const cPos = cand.GetAbsOrigin();
                            const dx = cPos.x - prevOrig.x;
                            const dy = cPos.y - prevOrig.y;
                            const dSq = dx * dx + dy * dy;
                            if (dSq < bestDistSq) {
                                bestDistSq = dSq;
                                curTgt = cand;
                            }
                        }
                    }
                }
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.gleipnirPassFuncs ??= [ModifierFunction.AOE_BONUS_CONSTANT_STACKING]);
        }
        GetModifierAoEBonusConstantStacking(): number {
            return this.isPrimaryFast() ? this.bonusAoe : 0;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_gleipnir_link")
    class modifier_ot_tw_gleipnir_link extends BaseModifier {
        private firedDeath = false;

        GetAttributes(): ModifierAttribute {
            return ModifierAttribute.MULTIPLE;
        }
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
            return Tw.resolveItemStemTex("item_ot_tw_gleipnir", "gungir");
        }
        OnCreated(): void {
            this.firedDeath = false;
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p === undefined || p.IsNull() || c === undefined || c.IsNull()) return;
            const linkFx = ParticleManager.CreateParticle(
                "particles/neutral_fx/miniboss_minion_deflecting_shield_tether.vpcf",
                ParticleAttachment.POINT_FOLLOW,
                c,
            );
            setPfxControlEntHitloc(linkFx, 0, c);
            setPfxControlEntHitloc(linkFx, 1, p);
            this.AddParticle(linkFx, false, false, -1, false, false);
        }
        OnRefresh(): void {
            this.firedDeath = false;
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV || this.firedDeath) return;
            const p = this.GetParent();
            const caster = this.GetCaster();
            if (p === undefined || p.IsNull() || caster === undefined || caster.IsNull()) return;
            for (const mod of caster.FindAllModifiersByName("modifier_ot_tw_gleipnir_passive")) {
                if (!mod.IsNull() && mod.GetAbility() === this.GetAbility()) {
                    (mod as modifier_ot_tw_gleipnir_passive).onLinkedUnitRemoved(p);
                    break;
                }
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.gleipnirLinkFuncs ??= [ModifierFunction.ON_DEATH]);
        }
        OnDeath(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || this.firedDeath || event === undefined) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || event.unit !== p) return;
            this.firedDeath = true;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            for (const mod of caster.FindAllModifiersByName("modifier_ot_tw_gleipnir_passive")) {
                if (!mod.IsNull() && mod.GetAbility() === this.GetAbility()) {
                    (mod as modifier_ot_tw_gleipnir_passive).onLinkedUnitDeath(p);
                    break;
                }
            }
        }
    }

    // 15. `item_ot_tw_bloodstone` (Blood Pact and spell vulnerability aura)
    @registerAbility("item_ot_tw_bloodstone")
    class item_ot_tw_bloodstone extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_bloodstone_passive";
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || !caster.IsAlive()) return;
            Tw.emitItemSound("DOTA_Item.Bloodstone.Cast", caster);
            caster.AddNewModifier(caster, this, "modifier_ot_tw_bloodstone_pact", {
                duration: Tw.ivAllowZero(this, "buff_duration"),
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_bloodstone_passive")
    class modifier_ot_tw_bloodstone_passive extends Tw.OtItemAuraPassiveBase {
        private bonusAoe = 0;
        protected suppressAuraOnIllusions(): boolean {
            return true;
        }
        protected cacheSpecials(): void {
            super.cacheSpecials();
            const ab = this.GetAbility();
            this.bonusAoe = Tw.ivAllowZero(ab, "bonus_aoe");
        }
        GetAuraSearchTeam(): UnitTargetTeam {
            return UnitTargetTeam.ENEMY;
        }
        GetModifierAura(): string {
            return "modifier_ot_tw_bloodstone_aura_debuff";
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.bloodstonePassFuncs ??= [ModifierFunction.AOE_BONUS_CONSTANT_STACKING]);
        }
        GetModifierAoEBonusConstantStacking(): number {
            return this.isPrimaryFast() ? this.bonusAoe : 0;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_bloodstone_pact")
    class modifier_ot_tw_bloodstone_pact extends BaseModifier {
        private healPct = 0;
        private activeLs = 0;
        private activeManaPct = 0;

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
            return Tw.resolveItemStemTex("item_ot_tw_bloodstone", "bloodstone_active");
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.OnRefresh();
            Tw.getItemEventHub()?.subscribeSource(this.GetParent(), "ON_TAKEDAMAGE", this, this.onPactSpellManaRestore, true, true);
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pPos = p.GetAbsOrigin();
                const fx = ParticleManager.CreateParticle(
                    "particles/items_fx/bloodstone_heal.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(fx, 1, p, pPos);
                ParticleManager.SetParticleControlEnt(
                    fx,
                    2,
                    p,
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    "",
                    pPos,
                    true,
                );
                this.AddParticle(fx, false, false, -1, false, false);
            }
        }
        OnRefresh(): void {
            const ab = this.GetAbility();
            this.activeLs = Tw.ivAllowZero(ab, "active_spell_lifesteal");
            this.healPct = math.max(0, this.activeLs - Tw.ivAllowZero(ab, "spell_lifesteal"));
            this.activeManaPct = Tw.ivAllowZero(ab, "active_mana_restore_pct");
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        private onPactSpellManaRestore(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || event === undefined) return;
            const p = this.GetParent();
            const victim = event.unit;
            const dmg = event.damage ?? 0;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                Tw.isWeakIllusion(p) ||
                event.attacker !== p ||
                victim === undefined ||
                victim.IsNull() ||
                victim === p ||
                victim.IsBuilding() ||
                victim.IsOther() ||
                event.inflictor === undefined ||
                dmg <= 0 ||
                !Tw.isCarrierActiveForHubProc(p, victim)
            ) {
                return;
            }
            const flags = event.damage_flags ?? 0;
            if ((flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS | DamageFlag.NO_SPELL_LIFESTEAL)) !== 0) {
                return;
            }
            if (victim.GetTeamNumber() === p.GetTeamNumber()) return;
            if (this.healPct > 0) healFromEffect(this, p, dmg * this.healPct * 0.01, this.GetAbility());
            const manaGain = dmg * (this.activeLs * 0.01) * (this.activeManaPct * 0.01);
            if (manaGain > 0) {
                p.GiveMana(manaGain);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_bloodstone_aura_debuff")
    class modifier_ot_tw_bloodstone_aura_debuff extends BaseModifier {
        private spellVuln = 0;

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
            return Tw.resolveItemStemTex("item_ot_tw_bloodstone", "bloodstone");
        }
        OnCreated(): void {
            this.spellVuln = Tw.ivAllowZero(this.GetAbility(), "aura_spell_vulnerability");
        }
        OnRefresh(): void {
            this.spellVuln = Tw.ivAllowZero(this.GetAbility(), "aura_spell_vulnerability");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.bloodstoneDebuffFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE]);
        }
        GetModifierIncomingDamage_Percentage(event: ModifierAttackEvent): number {
            if (!Tw.IS_SRV) {
                return this.spellVuln;
            }
            if (
                event !== undefined &&
                (event.inflictor !== undefined || event.damage_type === DamageTypes.MAGICAL)
            ) {
                return this.spellVuln;
            }
            return 0;
        }
    }

    // 16. `item_ot_tw_octarine_core` (6.84 + 7.28 Trinity: 25% CDR + 25% Spell Lifesteal via SoA + +225 Cast Range)
    @registerAbility("item_ot_tw_octarine_core")
    class item_ot_tw_octarine_core extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_octarine_core_passive";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_octarine_core_passive")
    class modifier_ot_tw_octarine_core_passive extends Tw.OtItemPassiveBase {
        private bonusCd = 0;
        private castRangeBonus = 0;
        private debuffDurAmpPct = 0;
        private clientCdFrame = -1;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.bonusCd = Tw.ivAllowZero(ab, "bonus_cooldown");
            this.castRangeBonus = Tw.ivAllowZero(ab, "cast_range_bonus");
            this.debuffDurAmpPct = Tw.ivAllowZero(ab, "debuff_duration_amp_pct");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.octarinePassFuncs ??= [
                ModifierFunction.COOLDOWN_PERCENTAGE,
                ModifierFunction.CAST_RANGE_BONUS_STACKING,
                ModifierFunction.STATUS_RESISTANCE_CASTER,
            ]);
        }
        GetModifierPercentageCooldown(): number {
            if (!this.isPrimaryFast()) return 0;
            if (!Tw.IS_SRV) {
                const f = GetFrameCount();
                if (f !== this.clientCdFrame) {
                    this.clientCdFrame = f;
                    this.bonusCd = Tw.ivAllowZero(this.GetAbility(), "bonus_cooldown");
                }
            }
            return this.bonusCd;
        }
        GetModifierCastRangeBonusStacking(): number {
            return this.isPrimaryFast() ? this.castRangeBonus : 0;
        }
        GetModifierStatusResistanceCaster(): number {
            return this.isPrimaryFast() ? -this.debuffDurAmpPct : 0;
        }
    }
}
registerTimewarpedItemsGroupA2();

if (Tw.IS_SRV) {
    Tw.registerRoundBoundaryHook("ot_tw_gleipnir", (isStarting: boolean) => {
        const mods = M.gleipnirMods;
        if (mods === undefined) return;
        let dead: (CDOTA_Buff & { onRoundBoundary(isStarting: boolean): void })[] | undefined;
        for (const mod of mods) {
            if (mod.IsNull()) {
                if (dead === undefined) dead = [];
                dead.push(mod);
            } else {
                mod.onRoundBoundary(isStarting);
            }
        }
        if (dead !== undefined) {
            for (let i = 0; i < dead.length; i++) mods.delete(dead[i]);
        }
    });
}
