import { HealCredit } from "../../shared/health_credit";
import { BaseModifier, registerModifier } from "../../lib/dota_ts_adapter";
import { uEntIdx } from "../../core/unit_state_soa";
import type { UnitEventHub as UnitEventHubType } from "../combat_event_hub";
import {
    EMPTY_MODIFIER_STATE,
    UnitAuraEmitterModifier,
    UnitHiddenPassiveModifier,
    findUnitAllies,
    findUnitEnemies,
    getUnitAbilitySpec,
    isPeaceOrStandbyUnit,
    isValidAttackProc,
    resolveModAbName,
    svMod,
} from "./unit_mod_common";

function srvRequire<T>(modName: string): T {
    return require(modName) as T;
}

const UnitEventHub = (
    typeof IsServer === "function" && IsServer()
        ? srvRequire<{ UnitEventHub: typeof UnitEventHubType }>("units.combat_event_hub").UnitEventHub
        : undefined
) as typeof UnitEventHubType;

/** Positive passives belong to the caster. Hostile auras and shield pulses still use range. */
const MOD_FILE = "units/abilities/unit_mod_auras.lua";
const RESTORATION_AMP_PROP = (
    (globalThis as unknown as Record<string, number>).MODIFIER_PROPERTY_RESTORATION_AMPLIFICATION ?? 383
) as ModifierFunction;

let auraOffenseFuncs: ModifierFunction[] | undefined;
let auraDefenseFuncs: ModifierFunction[] | undefined;
let auraBlightFuncs: ModifierFunction[] | undefined;
let swordArrayFuncs: ModifierFunction[] | undefined;
let chronoFreezeStates: Partial<Record<ModifierState, boolean>> | undefined;

const lifestealVfxLastAt: Record<number, number | undefined> = {};

/** Returns `true` for the `30` pure-stat unit auras handled via combat-only KV `mod_{aid}_aura`. */
export function isKvPureStatUnitAura(abName: string | undefined): boolean {
    if (abName === undefined || abName === "") {
        return false;
    }
    return (
        string.find(abName, "_war_banner_aura", 1, true)[0] !== undefined ||
        string.find(abName, "_conduit_haste_aura", 1, true)[0] !== undefined ||
        string.find(abName, "_bastion_ward_aura", 1, true)[0] !== undefined
    );
}

@registerModifier(MOD_FILE, "mod_ot_u_aura_ally_offense")
export class mod_ot_u_aura_ally_offense extends UnitHiddenPassiveModifier {
    private cached = false;
    private bonusDmgPct = 0;
    private bonusAs = 0;
    private bonusMsPct = 0;
    private spellAmpPct = 0;
    private mpRegen = 0;

    private syncCache(): void {
        const nm = resolveModAbName(this);
        this.bonusDmgPct = svMod(this, "bonus_dmg_pct", 0);
        this.bonusAs = svMod(this, "bonus_as", 0);
        this.bonusMsPct = svMod(this, "bonus_ms_pct", 0);
        this.spellAmpPct = svMod(this, "spell_amp_pct", 0);
        this.mpRegen = svMod(this, "mp_regen");
        this.cached = nm !== "";
    }

    IsDebuff(): boolean {
        return false;
    }
    OnCreated(): void {
        this.syncCache();
    }
    OnRefresh(): void {
        if (!this.cached) this.syncCache();
    }
    DeclareFunctions(): ModifierFunction[] {
        return (auraOffenseFuncs ??= [
            ModifierFunction.BASEDAMAGEOUTGOING_PERCENTAGE,
            ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
            ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
            ModifierFunction.SPELL_AMPLIFY_PERCENTAGE,
            ModifierFunction.MANA_REGEN_CONSTANT,
        ]);
    }
    GetModifierBaseDamageOutgoing_Percentage(): number {
        if (!this.cached) this.syncCache();
        return this.bonusDmgPct;
    }
    GetModifierAttackSpeedBonus_Constant(): number {
        if (!this.cached) this.syncCache();
        return this.bonusAs;
    }
    GetModifierMoveSpeedBonus_Percentage(): number {
        if (!this.cached) this.syncCache();
        return this.bonusMsPct;
    }
    GetModifierSpellAmplify_Percentage(): number {
        if (!this.cached) this.syncCache();
        return this.spellAmpPct;
    }
    GetModifierConstantManaRegen(): number {
        if (!this.cached) this.syncCache();
        return this.mpRegen;
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_aura_ally_defense")
export class mod_ot_u_aura_ally_defense extends UnitHiddenPassiveModifier {
    private lifesteal?: HealCredit;
    private cached = false;
    private bonusArmor = 0;
    private bonusMrPct = 0;
    private hpRegen = 0;
    private evasionPct = 0;
    private statusResistPct = 0;
    private lifestealPct = 0;
    private cachedCp15?: readonly [number, number, number];
    private lastSelfVfxAt = -10;

    private syncCache(): void {
        const nm = resolveModAbName(this);
        this.bonusArmor = svMod(this, "bonus_armor", 0);
        this.bonusMrPct = svMod(this, "bonus_mr_pct", 0);
        this.hpRegen = svMod(this, "hp_regen");
        this.evasionPct = svMod(this, "evasion_pct", 0);
        this.statusResistPct = svMod(this, "status_resist_pct", 0);
        this.lifestealPct = svMod(this, "lifesteal_pct", 0);
        this.cachedCp15 = getUnitAbilitySpec(nm)?.cp15;
        this.cached = nm !== "";
    }

    IsDebuff(): boolean {
        return false;
    }
    OnCreated(): void {
        this.syncCache();
        if (IsServer()) {
            this.rebindHubSubscriptions();
        }
    }
    OnRefresh(): void {
        if (!this.cached) {
            this.syncCache();
            if (IsServer()) {
                this.rebindHubSubscriptions();
            }
        }
    }
    rebindHubSubscriptions(): void {
        if (!this.cached) this.syncCache();
        if (IsServer() && this.lifestealPct > 0) {
            UnitEventHub.subscribeSource(this.GetParent(), "ON_ATTACK_LANDED", this, this.onHitLifesteal);
        }
    }
    onHitLifesteal(params: ModifierAttackEvent): void {
        const ls = this.lifestealPct;
        const dmg = params !== undefined ? (params.damage ?? 0) : 0;
        if (ls <= 0 || dmg <= 0) {
            return;
        }
        const u = this.GetParent();
        if (u !== undefined && !u.IsNull() && UnitEventHub.isUnitInActiveCombat(u)) {
            (this.lifesteal ??= new HealCredit()).heal(u, dmg * ls * 0.01, this.GetAbility());
            const now = GameRules.GetGameTime();
            const eIdx = uEntIdx(u);
            const lastUnitVfx = eIdx >= 0 ? (lifestealVfxLastAt[eIdx] ?? -10) : this.lastSelfVfxAt;
            if (now - lastUnitVfx >= 0.25) {
                this.lastSelfVfxAt = now;
                if (eIdx >= 0) {
                    lifestealVfxLastAt[eIdx] = now;
                }
                UnitEventHub.playTintedFX(
                    "particles/generic_gameplay/generic_lifesteal.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    u,
                    u.GetAbsOrigin(),
                    this.cachedCp15,
                );
            }
        }
    }
    OnDestroy(): void {
        if (IsServer()) {
            const p = this.GetParent();
            const eIdx = uEntIdx(p);
            if (eIdx >= 0) {
                lifestealVfxLastAt[eIdx] = undefined;
            }
            UnitEventHub.unsubscribeMod(p, this);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (auraDefenseFuncs ??= [
            ModifierFunction.PHYSICAL_ARMOR_BONUS,
            ModifierFunction.MAGICAL_RESISTANCE_BONUS,
            ModifierFunction.HEALTH_REGEN_CONSTANT,
            ModifierFunction.EVASION_CONSTANT,
            ModifierFunction.STATUS_RESISTANCE_STACKING,
        ]);
    }
    GetModifierPhysicalArmorBonus(): number {
        if (!this.cached) this.syncCache();
        return this.bonusArmor;
    }
    GetModifierMagicalResistanceBonus(): number {
        if (!this.cached) this.syncCache();
        return this.bonusMrPct;
    }
    GetModifierConstantHealthRegen(): number {
        if (!this.cached) this.syncCache();
        return this.hpRegen;
    }
    GetModifierEvasion_Constant(): number {
        if (!this.cached) this.syncCache();
        return this.evasionPct;
    }
    GetModifierStatusResistanceStacking(): number {
        if (!this.cached) this.syncCache();
        return this.statusResistPct;
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_aura_enemy_blight")
export class mod_ot_u_aura_enemy_blight extends UnitAuraEmitterModifier {
    private cachedRadius = 700;
    private cachedAuraName = "mod_ot_u_aura_enemy_blight_debuff";
    private cached = false;

    private syncCache(): void {
        const nm = resolveModAbName(this);
        this.cachedRadius = svMod(this, "radius", 700);
        this.cachedAuraName =
            nm !== "" && nm.indexOf("immolation_chill_aura") >= 0
                ? "mod_ot_u_aura_enemy_chill_debuff"
                : "mod_ot_u_aura_enemy_blight_debuff";
        this.cached = nm !== "";
    }

    OnCreated(): void {
        this.syncCache();
    }
    OnRefresh(): void {
        if (!this.cached) this.syncCache();
    }
    GetModifierAura(): string {
        if (!this.cached) this.syncCache();
        return this.cachedAuraName;
    }
    GetAuraRadius(): number {
        if (!this.cached) this.syncCache();
        return this.cachedRadius;
    }
    GetAuraSearchTeam(): UnitTargetTeam {
        return UnitTargetTeam.ENEMY;
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_aura_enemy_blight_debuff")
export class mod_ot_u_aura_enemy_blight_debuff extends BaseModifier {
    abName?: string;
    private cached = false;
    private minusArmor = 0;
    private minusAs = 0;
    private slowPct = 0;
    private dmgTakenPct = 0;
    private healCutPct = 0;
    private dps = 0;

    private syncCache(): void {
        const nm = resolveModAbName(this);
        this.minusArmor = svMod(this, "minus_armor", 0);
        this.minusAs = svMod(this, "minus_as", 0);
        this.slowPct = svMod(this, "slow_pct", 0);
        this.dmgTakenPct = svMod(this, "dmg_taken_pct", 0);
        this.healCutPct = svMod(this, "heal_cut_pct", 0);
        this.dps = svMod(this, "dps");
        this.cached = nm !== "";
    }

    IsDebuff(): boolean {
        return true;
    }
    OnCreated(): void {
        this.syncCache();
        if (IsServer() && this.dps > 0) {
            this.StartIntervalThink(1.0);
        }
    }
    OnRefresh(): void {
        if (!this.cached) {
            this.syncCache();
            if (IsServer()) {
                this.StartIntervalThink(this.dps > 0 ? 1.0 : -1);
            }
        }
    }
    OnIntervalThink(): void {
        if (!IsServer()) {
            return;
        }
        const dps = this.dps;
        if (dps <= 0) {
            return;
        }
        const ab = this.GetAbility();
        const c = this.GetCaster();
        const p = this.GetParent();
        if (
            c !== undefined &&
            !c.IsNull() &&
            p !== undefined &&
            !p.IsNull() &&
            UnitEventHub.isUnitInActiveCombat(c) &&
            UnitEventHub.isValidCombatTarget(p)
        ) {
            UnitEventHub.dealSafeDamage(c, p, ab, dps, DamageTypes.MAGICAL);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (auraBlightFuncs ??= [
            ModifierFunction.PHYSICAL_ARMOR_BONUS,
            ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
            ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
            ModifierFunction.INCOMING_DAMAGE_PERCENTAGE,
            RESTORATION_AMP_PROP,
        ]);
    }
    GetModifierPhysicalArmorBonus(): number {
        if (!this.cached) this.syncCache();
        return -this.minusArmor;
    }
    GetModifierAttackSpeedBonus_Constant(): number {
        if (!this.cached) this.syncCache();
        return -this.minusAs;
    }
    GetModifierMoveSpeedBonus_Percentage(): number {
        if (!this.cached) this.syncCache();
        return -this.slowPct;
    }
    GetModifierIncomingDamage_Percentage(): number {
        if (!this.cached) this.syncCache();
        return this.dmgTakenPct;
    }
    GetModifierPropertyRestorationAmplification(): number {
        if (!this.cached) this.syncCache();
        return -this.healCutPct;
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_aura_enemy_chill_debuff")
export class mod_ot_u_aura_enemy_chill_debuff extends mod_ot_u_aura_enemy_blight_debuff {}

@registerModifier(MOD_FILE, "mod_ot_u_guardian_bubble_aura")
export class mod_ot_u_guardian_bubble_aura extends UnitHiddenPassiveModifier {
    private cachedRadius = 750;
    private barrierHp = 0;
    private pulseSec = 5.0;
    private cached = false;

    private syncCache(): void {
        const nm = resolveModAbName(this);
        this.cachedRadius = svMod(this, "radius", 750);
        this.barrierHp = svMod(this, "barrier_hp");
        this.pulseSec = math.max(2.0, svMod(this, "pulse_sec", 5.0));
        this.cached = nm !== "";
    }

    OnCreated(): void {
        this.syncCache();
        if (IsServer()) {
            this.StartIntervalThink(this.pulseSec);
        }
    }
    OnRefresh(): void {
        this.syncCache();
        if (IsServer()) {
            this.StartIntervalThink(this.pulseSec);
        }
    }
    OnIntervalThink(): void {
        if (!IsServer()) {
            return;
        }
        const u = this.GetParent();
        const ab = this.GetAbility();
        if (u === undefined || u.IsNull() || !UnitEventHub.isUnitInActiveCombat(u) || ab === undefined || ab.IsNull()) {
            return;
        }
        const lv = !u.IsRealHero() ? u.GetLevel() : 1;
        const lvScale = lv > 1 ? 1.0 + 0.08 * (lv - 1) : 1.0;
        const scaledBarrier = this.barrierHp * lvScale;
        const allies = findUnitAllies(u, u.GetAbsOrigin(), this.cachedRadius);
        for (let i = 0; i < allies.length; i++) {
            const ally = allies[i];
            if (ally !== u && !isPeaceOrStandbyUnit(ally)) {
                UnitEventHub.addShield(ally, scaledBarrier, ab);
            }
        }
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_glaive_swap_aura")
export class mod_ot_u_glaive_swap_aura extends UnitHiddenPassiveModifier {
    nextIcd = 0;
    private procChance = 35;
    private icdSec = 4.5;
    private bonusDmg = 0;
    private silenceDur = 1.2;
    private projFx = "particles/units/heroes/hero_silencer/silencer_glaives_of_wisdom.vpcf";

    private syncCache(): void {
        const nm = resolveModAbName(this);
        this.procChance = svMod(this, "proc_chance", 35);
        this.icdSec = svMod(this, "icd", 4.5);
        this.bonusDmg = svMod(this, "bonus_dmg");
        this.silenceDur = svMod(this, "silence_dur", 1.2);
        const m = getUnitAbilitySpec(nm);
        this.projFx =
            m !== undefined && m.proj !== ""
                ? m.proj
                : "particles/units/heroes/hero_silencer/silencer_glaives_of_wisdom.vpcf";
    }

    IsDebuff(): boolean {
        return false;
    }
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        this.syncCache();
        this.nextIcd = 0;
        this.rebindHubSubscriptions();
    }
    OnRefresh(): void {
        if (IsServer()) {
            this.syncCache();
            this.rebindHubSubscriptions();
        }
    }
    rebindHubSubscriptions(): void {
        if (IsServer()) {
            UnitEventHub.subscribeSource(this.GetParent(), "ON_ATTACK_LANDED", this, this.onGlaiveHit);
        }
    }
    OnDestroy(): void {
        if (IsServer()) {
            UnitEventHub.unsubscribeMod(this.GetParent(), this);
        }
    }
    onGlaiveHit(params: ModifierAttackEvent): void {
        const ab = this.GetAbility();
        const u = this.GetParent();
        const tgt = params !== undefined ? params.target : undefined;
        if (!isValidAttackProc(u, tgt, ab, false, true, true, false)) {
            return;
        }
        const now = GameRules.GetGameTime();
        if (now < this.nextIcd) {
            return;
        }
        if (RandomInt(1, 100) <= this.procChance) {
            this.nextIcd = now + this.icdSec;
            ProjectileManager.CreateTrackingProjectile({
                Target: tgt,
                Source: u,
                Ability: ab,
                EffectName: this.projFx,
                iMoveSpeed: 950,
                bDodgeable: true,
                ExtraData: {
                    kind: "glaive_silence",
                    dmg: this.bonusDmg,
                    sil: this.silenceDur,
                },
            });
        }
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_tempest_spin")
export class mod_ot_u_tempest_spin extends BaseModifier {
    abName?: string;
    fxIdx?: ParticleID;
    private cached = false;
    private radius = 320;
    private tickDmg = 0;

    private syncCache(): void {
        const nm = resolveModAbName(this);
        this.radius = svMod(this, "radius", 320);
        this.tickDmg = svMod(this, "dps") * 0.5;
        this.cached = nm !== "";
    }

    IsDebuff(): boolean {
        return false;
    }
    OnCreated(): void {
        this.syncCache();
        if (!IsServer()) {
            return;
        }
        this.StartIntervalThink(0.5);
        this.fxIdx = undefined;
        const m = getUnitAbilitySpec(this.abName);
        if (m !== undefined) {
            const p = this.GetParent();
            this.fxIdx = UnitEventHub.attachTintedFX(
                m.fx,
                ParticleAttachment.ABSORIGIN_FOLLOW,
                p,
                p.GetAbsOrigin(),
                m.cp15,
                this.radius,
            );
        }
    }
    OnRefresh(): void {
        if (!this.cached) this.syncCache();
    }
    OnDestroy(): void {
        if (IsServer() && this.fxIdx !== undefined) {
            UnitEventHub.destroyFX(this.fxIdx, false);
            this.fxIdx = undefined;
        }
    }
    OnIntervalThink(): void {
        if (!IsServer()) {
            return;
        }
        const u = this.GetParent();
        const ab = this.GetAbility();
        if (u === undefined || u.IsNull() || !UnitEventHub.isUnitInActiveCombat(u) || ab === undefined || ab.IsNull()) {
            return;
        }
        const enemies = findUnitEnemies(u, u.GetAbsOrigin(), this.radius);
        for (let i = 0; i < enemies.length; i++) {
            UnitEventHub.dealSafeDamage(u, enemies[i], ab, this.tickDmg, DamageTypes.MAGICAL);
        }
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_chrono_freeze")
export class mod_ot_u_chrono_freeze extends BaseModifier {
    IsDebuff(): boolean {
        return true;
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        if (!IsServer()) {
            return EMPTY_MODIFIER_STATE;
        }
        return (chronoFreezeStates ??= {
            [ModifierState.STUNNED]: true,
            [ModifierState.FROZEN]: true,
        });
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_sword_array_buff")
export class mod_ot_u_sword_array_buff extends BaseModifier {
    abName?: string;
    private cached = false;
    private radius = 360;
    private tickDmg = 0;
    private injuryPerTick = 0;
    private drPct = 0;
    private cachedFx?: string;
    private cachedCp15?: readonly [number, number, number];

    private syncCache(): void {
        const nm = resolveModAbName(this);
        this.radius = svMod(this, "radius", 360);
        this.tickDmg = svMod(this, "tick_dmg");
        this.injuryPerTick = svMod(this, "injury_per_tick");
        this.drPct = svMod(this, "dr_pct", 0);
        const m = getUnitAbilitySpec(nm);
        this.cachedFx = m?.fx;
        this.cachedCp15 = m?.cp15;
        this.cached = nm !== "";
    }

    IsDebuff(): boolean {
        return false;
    }
    OnCreated(): void {
        this.syncCache();
        if (IsServer()) {
            this.StartIntervalThink(0.5);
        }
    }
    OnRefresh(): void {
        if (!this.cached) this.syncCache();
    }
    DeclareFunctions(): ModifierFunction[] {
        return (swordArrayFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE]);
    }
    GetModifierIncomingDamage_Percentage(): number {
        if (!this.cached) this.syncCache();
        return -math.max(0, this.drPct);
    }
    OnIntervalThink(): void {
        if (!IsServer()) {
            return;
        }
        const u = this.GetParent();
        const ab = this.GetAbility();
        if (u === undefined || u.IsNull() || !UnitEventHub.isUnitInActiveCombat(u) || ab === undefined || ab.IsNull()) {
            return;
        }
        const rad = this.radius;
        const tdmg = this.tickDmg;
        const inj = this.injuryPerTick;
        const enemies = findUnitEnemies(u, u.GetAbsOrigin(), rad);
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            UnitEventHub.dealSafeDamage(u, e, ab, tdmg, DamageTypes.MAGICAL);
            UnitEventHub.addInjury(u, e, inj, ab);
        }
        if (this.cachedFx !== undefined) {
            UnitEventHub.playTintedFX(
                this.cachedFx,
                ParticleAttachment.ABSORIGIN_FOLLOW,
                u,
                u.GetAbsOrigin(),
                this.cachedCp15,
                rad,
            );
        }
    }
}
