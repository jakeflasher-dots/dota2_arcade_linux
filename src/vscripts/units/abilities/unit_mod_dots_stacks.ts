import { healFromSource } from "../../shared/health_credit";
import { UNIT_COMBAT } from "../../shared/client_modifier_tuning_generated";
import { UnitAmountModifier } from "../../shared/amount_modifier";
import { BaseModifier, registerModifier } from "../../lib/dota_ts_adapter";
import { uEntIdx } from "../../core/unit_state_soa";
import type { UnitEventHub as UnitEventHubType, UnitRebindableIntrinsicModifier } from "../combat_event_hub";
import {
    EMPTY_MODIFIER_STATE,
    UnitHiddenPassiveModifier,
    findUnitEnemies,
    getUnitAbilitySpec,
    isValidAttackProc,
    resolveModAbName,
    sv,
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

/**
 * Tier-1 debuffs, delayed soulburn/disseminate marks, and Boss entangle/decay helpers (`units/abilities/unit_mod_dots_stacks.ts`).
 */

const MOD_FILE = "units/abilities/unit_mod_dots_stacks.lua";

let slowFuncs: ModifierFunction[] | undefined;
let armorShredFuncs: ModifierFunction[] | undefined;
let orchidStates: Partial<Record<ModifierState, boolean>> | undefined;
let entangleRootStates: Partial<Record<ModifierState, boolean>> | undefined;
let entangleRootFuncs: ModifierFunction[] | undefined;
let zombieBiteFuncs: ModifierFunction[] | undefined;
const entangleIcdByVictim: Record<number, number | undefined> = {};
let plagueSapFuncs: ModifierFunction[] | undefined;

@registerModifier(MOD_FILE, "mod_ot_u_generic_slow")
export class mod_ot_u_generic_slow extends UnitAmountModifier {
    abName?: string;
    IsDebuff(): boolean {
        return true;
    }
    DeclareFunctions(): ModifierFunction[] {
        return (slowFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE]);
    }
    GetModifierMoveSpeedBonus_Percentage(): number {
        return -math.abs(this.amount);
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_armor_shred")
export class mod_ot_u_armor_shred extends BaseModifier {
    abName?: string;
    IsDebuff(): boolean {
        return true;
    }
    OnCreated(): void {
        if (IsServer()) {
            resolveModAbName(this);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (armorShredFuncs ??= [
            ModifierFunction.PHYSICAL_ARMOR_BONUS,
            ModifierFunction.BASEDAMAGEOUTGOING_PERCENTAGE,
        ]);
    }
    GetModifierPhysicalArmorBonus(): number {
        return -svMod(this, "armor_shred", 0);
    }
    GetModifierBaseDamageOutgoing_Percentage(): number {
        const red = svMod(this, "atk_red_pct", 0);
        return -(red !== 0 ? red : svMod(this, "atk_dmg_reduction_pct", 0));
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_orchid_soulburn")
export class mod_ot_u_orchid_soulburn extends BaseModifier {
    abName?: string;
    acc = 0;
    suppressDestroyBurst = false;
    IsDebuff(): boolean {
        return true;
    }
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        resolveModAbName(this);
        this.acc = 0;
        this.suppressDestroyBurst = false;
        UnitEventHub.subscribeTarget(this.GetParent(), "ON_TAKEDAMAGE", this, this.onHurt, true);
    }
    onHurt(params: ModifierInstanceEvent): void {
        if (params !== undefined) {
            this.acc += params.damage ?? 0;
        }
    }
    OnDestroy(): void {
        if (!IsServer()) {
            return;
        }
        UnitEventHub.unsubscribeMod(this.GetParent(), this);
        if (this.suppressDestroyBurst) {
            return;
        }
        const c = this.GetCaster();
        const p = this.GetParent();
        const ab = this.GetAbility();
        if (
            this.acc > 0 &&
            c !== undefined &&
            !c.IsNull() &&
            p !== undefined &&
            !p.IsNull() &&
            p.IsAlive() &&
            ab !== undefined &&
            !ab.IsNull() &&
            UnitEventHub.isUnitInActiveCombat(c) &&
            UnitEventHub.isValidCombatTarget(p)
        ) {
            const pop = this.acc * svMod(this, "echo_pct", 35) * 0.01;
            UnitEventHub.dealSafeDamage(
                c,
                p,
                ab,
                pop,
                DamageTypes.MAGICAL,
                (DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL) as DamageFlag,
            );
            const m = getUnitAbilitySpec(resolveModAbName(this));
            if (m !== undefined) {
                UnitEventHub.playTintedFX(m.fx, ParticleAttachment.ABSORIGIN_FOLLOW, p, p.GetAbsOrigin(), m.cp15);
            }
        }
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        if (!IsServer()) {
            return EMPTY_MODIFIER_STATE;
        }
        return (orchidStates ??= { [ModifierState.SILENCED]: true });
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_disseminate_debuff")
export class mod_ot_u_disseminate_debuff extends BaseModifier {
    abName?: string;
    IsDebuff(): boolean {
        return true;
    }
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        resolveModAbName(this);
        UnitEventHub.subscribeTarget(this.GetParent(), "ON_TAKEDAMAGE", this, this.onMirrorHurt);
    }
    OnDestroy(): void {
        if (IsServer()) {
            UnitEventHub.unsubscribeMod(this.GetParent(), this);
        }
    }
    onMirrorHurt(params: ModifierInstanceEvent): void {
        if (params === undefined) {
            return;
        }
        const c = this.GetCaster();
        const p = this.GetParent();
        const ab = this.GetAbility();
        const dmg = params.damage ?? 0;
        if (
            dmg <= 0 ||
            c === undefined ||
            c.IsNull() ||
            !UnitEventHub.isUnitInActiveCombat(c) ||
            p === undefined ||
            p.IsNull() ||
            ab === undefined ||
            ab.IsNull()
        ) {
            return;
        }
        const echo = dmg * svMod(this, "mirror_pct", 32) * 0.01;
        const rad = svMod(this, "pull_radius", 380);
        const enemies = findUnitEnemies(c, p.GetAbsOrigin(), rad);
        UnitEventHub.dealTierWeightedAoEDamage(
            c,
            enemies,
            ab,
            echo,
            DamageTypes.MAGICAL,
            6,
            0.30,
            p,
            (DamageFlag.REFLECTION | DamageFlag.NO_SPELL_AMPLIFICATION) as DamageFlag,
        );
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_primal_entangle_claws")
export class mod_ot_u_primal_entangle_claws extends UnitHiddenPassiveModifier implements UnitRebindableIntrinsicModifier {
    hits = 0;
    nextProcAt = 0;
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        resolveModAbName(this);
        this.resetRoundCombatState();
    }
    resetRoundCombatState(): void {
        this.hits = 0;
        this.nextProcAt = 0;
        this.rebindHubSubscriptions();
    }
    rebindHubSubscriptions(): void {
        if (IsServer()) {
            UnitEventHub.subscribeSource(this.GetParent(), "ON_ATTACK_LANDED", this, this.onClawHit);
        }
    }
    onClawHit(params: ModifierAttackEvent): void {
        const u = this.GetParent();
        const ab = this.GetAbility();
        const tgt = params !== undefined ? params.target : undefined;
        if (!isValidAttackProc(u, tgt, ab, true, true)) {
            return;
        }
        const now = GameRules.GetGameTime();
        this.hits += 1;
        const nth = math.max(2, svMod(this, "guaranteed_nth_hit", 5));
        const chance = svMod(this, "proc_chance_pct", 22);
        const entangleIcd = svMod(this, "entangle_icd", 5.0);
        if (now >= this.nextProcAt && (this.hits >= nth || RandomInt(1, 100) <= chance)) {
            this.hits = 0;
            this.nextProcAt = now + 2.5;
            const vIdx = uEntIdx(tgt);
            if (vIdx < 0 || now >= (entangleIcdByVictim[vIdx] ?? 0)) {
                if (vIdx >= 0) {
                    entangleIcdByVictim[vIdx] = now + entangleIcd;
                }
                tgt.AddNewModifier(u, ab, "mod_ot_u_entangle_root_debuff", { duration: svMod(this, "root_dur", 1.6) });
            }
        }
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_entangle_root_debuff")
export class mod_ot_u_entangle_root_debuff extends BaseModifier {
    abName?: string;
    fxIdx?: ParticleID;
    IsDebuff(): boolean {
        return true;
    }
    GetTexture(): string {
        return "lone_druid_spirit_bear_entangle";
    }
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        const nm = resolveModAbName(this);
        const p = this.GetParent();
        const m = getUnitAbilitySpec(nm);
        if (p !== undefined && !p.IsNull()) {
            const rootFx =
                string.find(nm, "treant", 1, true)[0] !== undefined || string.find(nm, "overgrowth", 1, true)[0] !== undefined
                    ? "particles/units/heroes/hero_treant/treant_overgrowth_vines.vpcf"
                    : "particles/units/heroes/hero_lone_druid/lone_druid_bear_entangle.vpcf";
            this.fxIdx = UnitEventHub.attachTintedFX(
                rootFx,
                ParticleAttachment.ABSORIGIN_FOLLOW,
                p,
                p.GetAbsOrigin(),
                m?.cp15,
            );
        }
        if (svMod(this, "root_dps") > 0) {
            this.StartIntervalThink(0.5);
        }
    }
    OnIntervalThink(): void {
        if (!IsServer()) {
            return;
        }
        const c = this.GetCaster();
        const p = this.GetParent();
        const ab = this.GetAbility();
        if (
            c !== undefined &&
            !c.IsNull() &&
            p !== undefined &&
            !p.IsNull() &&
            UnitEventHub.isUnitInActiveCombat(c) &&
            UnitEventHub.isValidCombatTarget(p)
        ) {
            UnitEventHub.dealSafeDamage(c, p, ab, svMod(this, "root_dps") * 0.5, DamageTypes.MAGICAL);
        }
    }
    OnDestroy(): void {
        if (IsServer() && this.fxIdx !== undefined) {
            UnitEventHub.destroyFX(this.fxIdx, false);
            this.fxIdx = undefined;
        }
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        if (!IsServer()) {
            return EMPTY_MODIFIER_STATE;
        }
        return (entangleRootStates ??= { [ModifierState.ROOTED]: true });
    }
    DeclareFunctions(): ModifierFunction[] {
        return (entangleRootFuncs ??= [ModifierFunction.BASEDAMAGEOUTGOING_PERCENTAGE]);
    }
    GetModifierBaseDamageOutgoing_Percentage(): number {
        return -svMod(this, "enemy_atk_red_pct", 0);
    }
}

export function triggerUndyingDecaySplash(caster: CDOTA_BaseNPC, center: Vector, ab: CDOTABaseAbility, passive = false): void {
    if (!IsServer() || caster.IsNull() || !caster.IsAlive() || ab.IsNull()) {
        return;
    }
    const meta = getUnitAbilitySpec(ab.GetAbilityName());
    const dRad = sv(ab, "decay_radius", sv(ab, "radius", 300));
    const stealPct = sv(ab, "max_hp_steal_pct", 8);
    const stealCap = sv(ab, "max_hp_steal_cap");
    const stealDur = sv(ab, "steal_dur", 8.0);

    let totalStolen = 0;
    const enemies = findUnitEnemies(caster, center, dRad);
    const weightedN = UnitEventHub.sumAoESaturationWeight(enemies);
    for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (e !== undefined && !e.IsNull() && e.IsAlive()) {
            const rawSap = math.min(stealCap, math.max(UNIT_COMBAT.decayMinimumSap, e.GetMaxHealth() * stealPct * 0.01));
            const effSap = rawSap * UnitEventHub.computeTierAoEMultiplier(e, weightedN, 6, 0.30);
            totalStolen += effSap;
            UnitEventHub.dealSafeDamage(
                caster,
                e,
                ab,
                effSap,
                DamageTypes.MAGICAL,
                DamageFlag.NO_SPELL_AMPLIFICATION,
            );
            if (!e.IsNull() && e.IsAlive()) {
                e.AddNewModifier(caster, ab, "mod_ot_u_plague_sap_debuff", { duration: stealDur });
            }
        }
    }
    if (totalStolen > 0) {
        if (passive) healFromSource(ab, caster, totalStolen);
        else caster.Heal(totalStolen, ab);
    }
    UnitEventHub.playTintedFX(
        meta !== undefined && meta.fx !== "" ? meta.fx : "particles/units/heroes/hero_undying/undying_decay.vpcf",
        ParticleAttachment.WORLDORIGIN,
        undefined,
        center,
        meta?.cp15,
        dRad,
    );
}

@registerModifier(MOD_FILE, "mod_ot_u_flesh_golem_zombie_bite")
export class mod_ot_u_flesh_golem_zombie_bite
    extends UnitHiddenPassiveModifier
    implements UnitRebindableIntrinsicModifier
{
    ambFx?: ParticleID;
    hits = 0;

    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        const nm = resolveModAbName(this);
        const p = this.GetParent();
        const m = getUnitAbilitySpec(nm);
        if (p !== undefined && !p.IsNull()) {
            this.ambFx = UnitEventHub.attachTintedFX(
                "particles/units/heroes/hero_undying/undying_fg_aura.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                p,
                p.GetAbsOrigin(),
                m?.cp15,
            );
        }
        this.resetRoundCombatState();
    }
    resetRoundCombatState(): void {
        this.hits = 0;
        this.rebindHubSubscriptions();
    }
    rebindHubSubscriptions(): void {
        if (IsServer()) {
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                UnitEventHub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onZombieBite);
            }
        }
    }
    OnDestroy(): void {
        if (!IsServer()) {
            return;
        }
        if (this.ambFx !== undefined) {
            UnitEventHub.destroyFX(this.ambFx, false);
            this.ambFx = undefined;
        }
        UnitEventHub.unsubscribeMod(this.GetParent(), this);
    }
    onZombieBite(params: ModifierAttackEvent): void {
        const u = this.GetParent();
        const ab = this.GetAbility();
        const tgt = params !== undefined ? params.target : undefined;
        if (!isValidAttackProc(u, tgt, ab)) {
            return;
        }
        this.hits += 1;
        if (this.hits >= math.max(2, svMod(this, "nth_bite", 3))) {
            this.hits = 0;
            triggerUndyingDecaySplash(u, tgt.GetAbsOrigin(), ab!, true);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (zombieBiteFuncs ??= [ModifierFunction.TRANSLATE_ACTIVITY_MODIFIERS]);
    }
    GetActivityTranslationModifiers(): string {
        return "zombie_bite";
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_plague_sap_debuff")
export class mod_ot_u_plague_sap_debuff extends BaseModifier {
    abName?: string;
    IsDebuff(): boolean {
        return true;
    }
    GetTexture(): string {
        return "undying_flesh_golem";
    }
    OnCreated(): void {
        if (IsServer()) {
            resolveModAbName(this);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (plagueSapFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE]);
    }
    GetModifierIncomingDamage_Percentage(): number {
        return svMod(this, "plague_amp_pct", 16);
    }
}
