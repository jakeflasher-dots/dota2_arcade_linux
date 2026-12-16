import { queueAmountRefresh, releaseAmount } from "../shared/amount_modifier";
import * as Wire from "../shared/number_wire";
import { BaseModifier, registerModifier } from "../lib/dota_ts_adapter";
import * as Soa from "../core/unit_state_soa";
import type { BossCombatRulesSpecGen } from "../data/encounter_types";
import * as Tune from "../shared/client_modifier_tuning_generated";
import * as Carrier from "../shared/client_carrier_modifiers";
import {
    OtHiddenModifier,
    destroyAndClearParticle,
    lazyConst,
} from "./ot_client_modifiers";
import type { EdictEventHubBridge } from "./ot_encounter_edicts_a";

/**
 * `@both` Portable Encounter Unit Modifiers (`modifiers/ot_encounter_unit_modifiers.ts`):
 * - `modifier_ot_astral_projection`, `modifier_ot_astral_neg_hp`, `modifier_ot_enemy_bounty_no_steal`
 * - `modifier_ot_boss_menace_aura`, `modifier_ot_boss_assassin_menace_aura`, `modifier_ot_boss_poise_stagger`
 * - `modifier_ot_enemy_assassin_ti2022_emblem`
 * - `modifier_ot_mirage_reflection_fx` (disabled-by-default Mirage Duel)
 *
 * ZERO top-level imports of server-only modules; all server runtime bridges are lazy-required
 * strictly under `IsServer()`.
 */

const MOD_FILE = "modifiers/ot_encounter_unit_modifiers.lua";

type SrvHub = Pick<EdictEventHubBridge, "subscribeTarget" | "unsubscribeMod"> & {
    emitCombatSound: (soundName: string, emitter: CDOTA_BaseNPC | undefined) => boolean;
};

const srv: {
    bossCombatRules?: BossCombatRulesSpecGen;
    hub?: SrvHub;
    req<T>(mod: string): T;
    getBossCombatRules(): BossCombatRulesSpecGen | undefined;
    getEventHub(): SrvHub | undefined;
    emitSound(soundName: string, emitter: CDOTA_BaseNPC | undefined): void;
} = {
    bossCombatRules: undefined,
    hub: undefined,
    req<T>(mod: string): T {
        const dynReq = require as unknown as (this: void, m: string) => unknown;
        return dynReq(mod) as T;
    },
    getBossCombatRules(): BossCombatRulesSpecGen | undefined {
        if (!IsServer()) return undefined;
        if (srv.bossCombatRules === undefined) {
            srv.bossCombatRules = srv.req<{ BOSS_COMBAT_RULES_GEN?: BossCombatRulesSpecGen }>(
                "data.encounters_generated",
            ).BOSS_COMBAT_RULES_GEN;
        }
        return srv.bossCombatRules;
    },
    getEventHub(): SrvHub | undefined {
        if (!IsServer()) return undefined;
        if (srv.hub === undefined) {
            srv.hub = srv.req<{ UnitEventHub?: SrvHub }>("units.combat_event_hub").UnitEventHub;
        }
        return srv.hub;
    },
    emitSound(soundName: string, emitter: CDOTA_BaseNPC | undefined): void {
        srv.getEventHub()?.emitCombatSound(soundName, emitter);
    },
};

const MF = {
    roarSeq: 0,
    getStaggerStates: lazyConst<Partial<Record<ModifierState, boolean>>>(() => ({
        [ModifierState.STUNNED]: true,
    })),
    getProjectionFuncs: lazyConst<ModifierFunction[]>(() => [
        ModifierFunction.BASEDAMAGEOUTGOING_PERCENTAGE,
        ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
        ModifierFunction.STATUS_RESISTANCE_STACKING,
        ModifierFunction.SPELL_AMPLIFY_PERCENTAGE,
    ]),
    getAstralNegHpFuncs: lazyConst<ModifierFunction[]>(() => [ModifierFunction.HEALTH_BONUS]),
    getBountyNoStealFuncs: lazyConst<ModifierFunction[]>(() => [
        ModifierFunction.OVERRIDE_ABILITY_SPECIAL,
        ModifierFunction.OVERRIDE_ABILITY_SPECIAL_VALUE,
    ]),
    menaceFuncs: lazyConst<ModifierFunction[]>(() => [
        ModifierFunction.SLOW_RESISTANCE_STACKING,
        ModifierFunction.STATUS_RESISTANCE_STACKING,
    ]),
    isEnemyBountyGoldSteal(
        parent: CDOTA_BaseNPC | undefined,
        event: ModifierOverrideAbilitySpecialEvent | undefined,
    ): boolean {
        if (
            !event ||
            !event.ability ||
            event.ability.IsNull() ||
            event.ability.IsItem() ||
            event.ability_special_value !== "gold_steal"
        ) {
            return false;
        }
        const abName = event.ability.GetAbilityName();
        if (abName !== "bounty_hunter_jinada" && abName !== "bounty_hunter_cutpurse") {
            return false;
        }
        return parent !== undefined && !parent.IsNull() && parent.GetTeamNumber() === DotaTeam.BADGUYS;
    },
    emitDarkCarnivalBossRoar(
        boss: CDOTA_BaseNPC,
        r: number,
        g: number,
        b: number,
        withGroundCracks: boolean,
    ): void {
        if (!IsServer() || boss.IsNull()) return;
        const pos = boss.GetAbsOrigin();
        const roarPfx = ParticleManager.CreateParticle(
            "particles/enemies/elite_roar.vpcf",
            ParticleAttachment.WORLDORIGIN,
            undefined,
        );
        ParticleManager.SetParticleControl(roarPfx, 0, pos);
        ParticleManager.SetParticleControl(roarPfx, 1, Vector(560, 0.65, 1));
        ParticleManager.SetParticleControl(roarPfx, 15, Vector(r, g, b));
        ParticleManager.ReleaseParticleIndex(roarPfx);

        if (withGroundCracks) {
            const crackPfx = ParticleManager.CreateParticle(
                "particles/enemies/elite_cracks.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(crackPfx, 0, pos);
            ParticleManager.SetParticleControl(crackPfx, 1, Vector(1150, 0.65, 1));
            ParticleManager.SetParticleControl(crackPfx, 2, pos);
            ParticleManager.SetParticleControl(crackPfx, 3, Vector(740, 37, 0));

            const emberPfx = ParticleManager.CreateParticle(
                "particles/enemies/elite_front_embers.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(emberPfx, 0, pos);
            ParticleManager.SetParticleControl(emberPfx, 1, Vector(1150, 0.65, 1));
            ParticleManager.SetParticleControl(emberPfx, 2, pos);
            ParticleManager.SetParticleControl(emberPfx, 3, Vector(740, 37, 0));

            MF.roarSeq = (MF.roarSeq + 1) % 100000;
            const gmEnt = GameRules !== undefined ? GameRules.GetGameModeEntity() : undefined;
            if (gmEnt !== undefined && !gmEnt.IsNull()) {
                gmEnt.SetContextThink(
                    `OtDcBossCracks_${boss.entindex()}_${MF.roarSeq}`,
                    () => {
                        ParticleManager.DestroyParticle(crackPfx, false);
                        ParticleManager.ReleaseParticleIndex(crackPfx);
                        ParticleManager.DestroyParticle(emberPfx, false);
                        ParticleManager.ReleaseParticleIndex(emberPfx);
                        return undefined;
                    },
                    0.65,
                );
            } else {
                ParticleManager.ReleaseParticleIndex(crackPfx);
                ParticleManager.ReleaseParticleIndex(emberPfx);
            }
        }
    },
    findBossMenaceMod(boss: CDOTA_BaseNPC | undefined): modifier_ot_boss_menace_aura | undefined {
        if (boss === undefined || boss.IsNull()) return undefined;
        const m1 = boss.FindModifierByName(modifier_ot_boss_menace_aura.name) as
            | modifier_ot_boss_menace_aura
            | undefined;
        if (m1 !== undefined && !m1.IsNull()) return m1;
        const m2 = boss.FindModifierByName(modifier_ot_boss_assassin_menace_aura.name) as
            | modifier_ot_boss_menace_aura
            | undefined;
        if (m2 !== undefined && !m2.IsNull()) return m2;
        return undefined;
    },
};

export interface AstralProjectionParams {
    hp_pct?: number;
    hp_flat?: number;
    atk_pct?: number;
    as_bonus?: number;
    armor_bonus?: number;
    mr_bonus?: number;
    status_res?: number;
    spell_amp?: number;
}

/** Rare negative-HP overflow child for real enemy heroes whose STR HP exceeds target HP even at `BaseMaxHealth = 1`. */
@registerModifier(MOD_FILE)
export class modifier_ot_astral_neg_hp extends OtHiddenModifier {
    override IsPermanent(): boolean {
        return true;
    }
    override RemoveOnDeath(): boolean {
        return false;
    }
    DeclareFunctions(): ModifierFunction[] {
        return MF.getAstralNegHpFuncs();
    }
    GetModifierHealthBonus(): number {
        return -this.GetStackCount();
    }
}

/**
 * Capped multi-defense & stat projection.
 * Static `hp_pct`, `hp_flat`, `armor_bonus`, and `mr_bonus` are baked directly into C++ base stats
 * (`SetBaseMaxHealth` / `SetPhysicalArmorBaseValue` / `SetBaseMagicalResistanceValue`), leaving only
 * 4 live callbacks (`BASEDAMAGEOUTGOING_PERCENTAGE`, `ATTACKSPEED_BONUS_CONSTANT`, `STATUS_RESISTANCE_STACKING`, `SPELL_AMPLIFY_PERCENTAGE`).
 */
@registerModifier(MOD_FILE)
export class modifier_ot_astral_projection extends BaseModifier {
    private hpPct = 0;
    private hpFlat = 0;
    private atkPct = 0;
    private asBonus = 0;
    private armorBonus = 0;
    private mrBonus = 0;
    private statusRes = 0;
    private spellAmp = 0;
    private trackedEntIdx = -1;
    private bakedBaseHpDelta = 0;
    private bakedNegHpStacks = 0;
    private bakedArmorDelta = 0;
    private bakedMrApplied = false;
    private preBakeBaseMr = 0;
    private readonly txData = {
        hp: 0,
        hf: 0,
        atk: 0,
        as: 0,
        arm: 0,
        mr: 0,
        sr: 0,
        sp: 0,
    };

    IsHidden(): boolean {
        return (
            (this.hpPct ?? 0) <= 0 &&
            (this.atkPct ?? 0) <= 0 &&
            (this.asBonus ?? 0) <= 0 &&
            (this.armorBonus ?? 0) <= 0 &&
            (this.mrBonus ?? 0) <= 0 &&
            (this.statusRes ?? 0) <= 0 &&
            (this.spellAmp ?? 0) <= 0
        );
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    GetTexture(): string {
        return "arc_warden_tempest_double";
    }

    OnCreated(): void {
        if (IsServer()) this.SetHasCustomTransmitterData(true);
    }

    private bakeStaticStats(parent: CDOTA_BaseNPC, eIdx: number): void {
        const armorDelta = this.armorBonus - this.bakedArmorDelta;
        if (armorDelta !== 0) {
            this.bakedArmorDelta = this.armorBonus;
            parent.SetPhysicalArmorBaseValue(parent.GetPhysicalArmorBaseValue() + armorDelta);
            if (eIdx >= 0) {
                const eb = Soa.UnitStateSoA.enemyBase[eIdx];
                if (eb !== undefined && eb.body === parent) {
                    eb.armor += armorDelta;
                    if (eb.beforeGear !== undefined) eb.beforeGear.armor += armorDelta;
                }
            }
        }

        if (!this.bakedMrApplied) {
            this.preBakeBaseMr = parent.GetBaseMagicalResistanceValue();
            this.bakedMrApplied = true;
        }
        const baseMr = math.max(0, math.min(95, this.preBakeBaseMr));
        const addMr = math.max(0, math.min(95, this.mrBonus));
        const bakedMr =
            addMr > 0
                ? math.max(0, math.min(95, (1.0 - (1.0 - baseMr * 0.01) * (1.0 - addMr * 0.01)) * 100))
                : this.preBakeBaseMr;
        parent.SetBaseMagicalResistanceValue(bakedMr);

        if (parent.IsHero()) {
            const hero = parent as CDOTA_BaseNPC_Hero;
            hero.CalculateStatBonus(true);
            const prevMaxHp = hero.GetMaxHealth();
            const prevHp = hero.GetHealth();
            const prevAppliedHpTotal = this.bakedBaseHpDelta - this.bakedNegHpStacks;
            const preTotalHp = math.max(1, prevMaxHp - prevAppliedHpTotal);
            const desiredTotalHp = math.max(1, (preTotalHp + this.hpFlat) * (1 + this.hpPct * 0.01));
            const neededDelta = desiredTotalHp - preTotalHp;
            const unbakedBaseHp = math.max(1, hero.GetBaseMaxHealth() - this.bakedBaseHpDelta);
            const rawNextBaseHp = unbakedBaseHp + neededDelta;
            const nextBaseHp = math.max(1, rawNextBaseHp);
            const nextBakedBaseDelta = nextBaseHp - unbakedBaseHp;
            const nextNegStacks = rawNextBaseHp < 1 ? math.max(0, math.floor(1 - rawNextBaseHp + 0.5)) : 0;
            let hpChanged = false;
            if (nextBakedBaseDelta !== this.bakedBaseHpDelta) {
                this.bakedBaseHpDelta = nextBakedBaseDelta;
                hero.SetBaseMaxHealth(nextBaseHp);
                hpChanged = true;
            }
            if (nextNegStacks !== this.bakedNegHpStacks) {
                this.bakedNegHpStacks = nextNegStacks;
                if (nextNegStacks > 0) {
                    const existing = hero.FindModifierByName(modifier_ot_astral_neg_hp.name);
                    const negMod =
                        existing !== undefined && !existing.IsNull()
                            ? existing
                            : modifier_ot_astral_neg_hp.apply(hero, hero, undefined, {});
                    if (negMod !== undefined && !negMod.IsNull()) {
                        negMod.SetStackCount(nextNegStacks);
                    }
                } else {
                    hero.RemoveModifierByName(modifier_ot_astral_neg_hp.name);
                }
                hpChanged = true;
            }
            if (hpChanged) {
                hero.CalculateStatBonus(true);
                const nextMaxHp = hero.GetMaxHealth();
                if (hero.IsAlive() && nextMaxHp > 0) {
                    if (prevMaxHp <= 0 || prevHp >= prevMaxHp - 1) {
                        hero.SetHealth(nextMaxHp);
                    } else {
                        hero.SetHealth(math.max(1, math.min(nextMaxHp, prevHp * (nextMaxHp / prevMaxHp))));
                    }
                }
            }
            return;
        }

        const prevMaxHp = parent.GetMaxHealth();
        const prevHp = parent.GetHealth();
        const rawEb = eIdx >= 0 ? Soa.UnitStateSoA.enemyBase[eIdx] : undefined;
        const eb = rawEb !== undefined && rawEb.body === parent ? rawEb : undefined;
        const curBaseHp = eb !== undefined ? eb.hp : parent.GetBaseMaxHealth();
        const unbakedBaseHp = math.max(1, curBaseHp - this.bakedBaseHpDelta);
        const desiredBaseHp = math.max(1, (unbakedBaseHp + this.hpFlat) * (1 + this.hpPct * 0.01));
        const nextBakedBaseDelta = desiredBaseHp - unbakedBaseHp;
        const hpStepDelta = nextBakedBaseDelta - this.bakedBaseHpDelta;
        if (hpStepDelta !== 0) {
            this.bakedBaseHpDelta = nextBakedBaseDelta;
            const nextBaseHp = math.max(1, curBaseHp + hpStepDelta);
            if (eb !== undefined) {
                eb.hp = nextBaseHp;
                if (eb.beforeGear !== undefined) eb.beforeGear.hp = math.max(1, eb.beforeGear.hp + hpStepDelta);
            }
            if (eIdx >= 0) {
                Soa.UnitStateSoA.logicalMaxHp[eIdx] = nextBaseHp;
            }
            parent.SetBaseMaxHealth(nextBaseHp);
            parent.SetMaxHealth(nextBaseHp);
            const nextMaxHp = parent.GetMaxHealth();
            if (parent.IsAlive() && nextMaxHp > 0) {
                if (prevMaxHp <= 0 || prevHp >= prevMaxHp - 1) {
                    parent.SetHealth(nextMaxHp);
                } else {
                    parent.SetHealth(math.max(1, math.min(nextMaxHp, prevHp * (nextMaxHp / prevMaxHp))));
                }
            }
        }
    }

    OnDestroy(): void {
        if (!IsServer()) return;
        const eIdx = this.trackedEntIdx;
        if (eIdx >= 0) {
            Soa.UnitStateSoA.astralHpPct[eIdx] = 0;
            this.trackedEntIdx = -1;
        }
        const parent = this.GetParent();
        if (parent === undefined || parent.IsNull()) return;
        if (this.bakedNegHpStacks > 0) {
            this.bakedNegHpStacks = 0;
            parent.RemoveModifierByName(modifier_ot_astral_neg_hp.name);
        }
        if (!parent.IsAlive()) return;
        if (this.bakedArmorDelta !== 0) {
            const delta = this.bakedArmorDelta;
            this.bakedArmorDelta = 0;
            parent.SetPhysicalArmorBaseValue(parent.GetPhysicalArmorBaseValue() - delta);
            if (eIdx >= 0) {
                const eb = Soa.UnitStateSoA.enemyBase[eIdx];
                if (eb !== undefined && eb.body === parent) {
                    eb.armor -= delta;
                    if (eb.beforeGear !== undefined) eb.beforeGear.armor -= delta;
                }
            }
        }
        if (this.bakedMrApplied) {
            this.bakedMrApplied = false;
            parent.SetBaseMagicalResistanceValue(this.preBakeBaseMr);
        }
        if (this.bakedBaseHpDelta !== 0) {
            const delta = this.bakedBaseHpDelta;
            this.bakedBaseHpDelta = 0;
            if (parent.IsHero()) {
                const hero = parent as CDOTA_BaseNPC_Hero;
                hero.SetBaseMaxHealth(math.max(1, hero.GetBaseMaxHealth() - delta));
                hero.CalculateStatBonus(true);
            } else {
                const rawEb = eIdx >= 0 ? Soa.UnitStateSoA.enemyBase[eIdx] : undefined;
                const eb = rawEb !== undefined && rawEb.body === parent ? rawEb : undefined;
                const nextBaseHp = math.max(1, (eb !== undefined ? eb.hp : parent.GetBaseMaxHealth()) - delta);
                if (eb !== undefined) {
                    eb.hp = nextBaseHp;
                    if (eb.beforeGear !== undefined) eb.beforeGear.hp = math.max(1, eb.beforeGear.hp - delta);
                }
                if (eIdx >= 0) Soa.UnitStateSoA.logicalMaxHp[eIdx] = nextBaseHp;
                parent.SetBaseMaxHealth(nextBaseHp);
                parent.SetMaxHealth(nextBaseHp);
            }
            if (parent.GetHealth() > parent.GetMaxHealth()) {
                parent.SetHealth(parent.GetMaxHealth());
            }
        }
    }

    /** Receive the authoritative Lua values directly, outside modifier KV transport. */
    commit(params: AstralProjectionParams): void {
        this.hpPct = math.max(0, params.hp_pct ?? 0);
        this.hpFlat = params.hp_flat ?? 0;
        this.atkPct = math.max(0, params.atk_pct ?? 0);
        this.asBonus = math.max(0, params.as_bonus ?? 0);
        this.armorBonus = math.max(0, params.armor_bonus ?? 0);
        this.mrBonus = math.max(0, params.mr_bonus ?? 0);
        this.statusRes = math.max(0, params.status_res ?? 0);
        this.spellAmp = math.max(0, params.spell_amp ?? 0);
        const parent = this.GetParent();
        if (parent !== undefined && !parent.IsNull()) {
            const eIdx = Soa.uEntIdx(parent);
            if (eIdx >= 0) {
                this.trackedEntIdx = eIdx;
                Soa.UnitStateSoA.astralHpPct[eIdx] = this.hpPct;
            }
            this.bakeStaticStats(parent, eIdx);
            if (
                parent.GetTeamNumber() === DotaTeam.BADGUYS &&
                (parent.HasAbility("bounty_hunter_jinada") || parent.HasAbility("bounty_hunter_cutpurse")) &&
                !parent.HasModifier("modifier_ot_external_spell_overrides") &&
                !parent.HasModifier(modifier_ot_enemy_bounty_no_steal.name)
            ) {
                modifier_ot_enemy_bounty_no_steal.apply(parent, parent, undefined, {});
            }
        }
        this.SendBuffRefreshToClients();
    }

    AddCustomTransmitterData(): {
        hp: number;
        hf: number;
        atk: number;
        as: number;
        arm: number;
        mr: number;
        sr: number;
        sp: number;
    } {
        this.txData.hp = this.hpPct;
        this.txData.hf = this.hpFlat;
        this.txData.atk = this.atkPct;
        this.txData.as = this.asBonus;
        this.txData.arm = this.armorBonus;
        this.txData.mr = this.mrBonus;
        this.txData.sr = this.statusRes;
        this.txData.sp = this.spellAmp;
        return Wire.packTransmitterNumbers(this.txData);
    }

    HandleCustomTransmitterData(data: {
        hp: number;
        hf: number;
        atk: number;
        as: number;
        arm: number;
        mr: number;
        sr: number;
        sp: number;
    }): void {
        data = Wire.unpackNumbers(data);
        this.hpPct = data.hp;
        this.hpFlat = data.hf;
        this.atkPct = data.atk;
        this.asBonus = data.as;
        this.armorBonus = data.arm;
        this.mrBonus = data.mr;
        this.statusRes = data.sr;
        this.spellAmp = data.sp;
    }

    DeclareFunctions(): ModifierFunction[] {
        return MF.getProjectionFuncs();
    }

    GetModifierBaseDamageOutgoing_Percentage(): number {
        return this.atkPct ?? 0;
    }
    GetModifierAttackSpeedBonus_Constant(): number {
        return this.asBonus ?? 0;
    }
    GetModifierStatusResistanceStacking(): number {
        return this.statusRes ?? 0;
    }
    GetModifierSpellAmplify_Percentage(): number {
        return this.spellAmp ?? 0;
    }
}

/** Conditional `@both` zero-steal guard attached ONLY to `BADGUYS` units owning Jinada/Cutpurse without `modifier_ot_external_spell_overrides`. */
@registerModifier(MOD_FILE)
export class modifier_ot_enemy_bounty_no_steal extends OtHiddenModifier {
    override IsPermanent(): boolean {
        return true;
    }
    override RemoveOnDeath(): boolean {
        return false;
    }
    DeclareFunctions(): ModifierFunction[] {
        return MF.getBountyNoStealFuncs();
    }
    GetModifierOverrideAbilitySpecial(event: ModifierOverrideAbilitySpecialEvent): 0 | 1 {
        return MF.isEnemyBountyGoldSteal(this.GetParent(), event) ? 1 : 0;
    }
    GetModifierOverrideAbilitySpecialValue(event: ModifierOverrideAbilitySpecialEvent): number {
        if (MF.isEnemyBountyGoldSteal(this.GetParent(), event)) {
            return 0;
        }
        if (event && event.ability && !event.ability.IsNull() && event.ability_special_value) {
            return event.ability.GetLevelSpecialValueNoOverride(
                event.ability_special_value,
                event.ability_special_level ?? 0,
            );
        }
        return 0;
    }
}

export function applyAstralProjection(unit: CDOTA_BaseNPC, params: AstralProjectionParams): void {
    if (!IsServer()) return;
    const mod = modifier_ot_astral_projection.apply(unit, unit, undefined, {}) as
        | modifier_ot_astral_projection
        | undefined;
    if (mod && !mod.IsNull()) mod.commit(params);
}

/** `@both` Astral violet mirror-reflection shader for the Mirage Commander (disabled-by-default Mirage Duel). */
@registerModifier(MOD_FILE)
export class modifier_ot_mirage_reflection_fx extends BaseModifier {
    public attrItemPotencyFrac = 0;
    commitPotency(value: number): void {
        if (value === this.attrItemPotencyFrac) return;
        this.attrItemPotencyFrac = value;
        this.SendBuffRefreshToClients();
    }
    AddCustomTransmitterData(): { potency: number } {
        return Wire.packTransmitterNumbers({ potency: this.attrItemPotencyFrac });
    }
    HandleCustomTransmitterData(data: { potency: number }): void {
        this.attrItemPotencyFrac = Wire.unpackNumbers(data).potency;
    }
    OnCreated(): void {
        if (IsServer()) {
            this.SetHasCustomTransmitterData(true);
            const p = this.GetParent();
            if (
                p !== undefined &&
                !p.IsNull() &&
                p.GetTeamNumber() === DotaTeam.BADGUYS &&
                (p.HasAbility("bounty_hunter_jinada") || p.HasAbility("bounty_hunter_cutpurse")) &&
                !p.HasModifier("modifier_ot_external_spell_overrides") &&
                !p.HasModifier(modifier_ot_enemy_bounty_no_steal.name)
            ) {
                modifier_ot_enemy_bounty_no_steal.apply(p, p, undefined, {});
            }
        } else {
            Carrier.bindCarrierModifier(this, "mirage");
        }
    }
    OnDestroy(): void {
        if (!IsServer()) Carrier.unbindCarrierModifier(this, "mirage");
    }
    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    GetTexture(): string {
        return "terrorblade_reflection";
    }
    GetStatusEffectName(): string {
        return "particles/econ/items/vengeful/vengeful_arcana/status_effect_vengeful_arcana_illusion_v2.vpcf";
    }
    StatusEffectPriority(): ModifierPriority {
        return 20 as ModifierPriority;
    }
}

// ============================================================================
// Boss menace aura, awakening roar and stagger meter
// ============================================================================

/** Brief stagger/stun applied to a Boss when its poise meter reaches 100%. */
@registerModifier(MOD_FILE)
export class modifier_ot_boss_poise_stagger extends BaseModifier {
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
        return "sven_storm_bolt";
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return MF.getStaggerStates();
    }
}

export function triggerDarkCarnivalBossRoar(boss: CDOTA_BaseNPC | undefined, isAssassinTwin = false): void {
    if (!IsServer() || boss === undefined || boss.IsNull() || !boss.IsAlive()) return;
    if (isAssassinTwin) {
        MF.emitDarkCarnivalBossRoar(boss, 215, 55, 195, true);
    } else {
        MF.emitDarkCarnivalBossRoar(boss, 235, 65, 45, true);
    }
}

/**
 * `@both` Boss menace aura for Act Bosses and optional assassin twins.
 * Stack bits carry the role flags. Poise is a separate continuous value.
 */
@registerModifier(MOD_FILE)
export class modifier_ot_boss_menace_aura extends BaseModifier {
    private isAssassin = false;
    private phase2Latched = false;
    private awakenRoarPlayed = false;
    private poiseAccum = 0;
    private displayStaggerPct = 0;
    private enragePending = false;
    private pendingDamage = 0;
    private poisePerDamage = 0;
    private rules?: BossCombatRulesSpecGen;
    private lastDisabledAt = 0;
    private poiseBreakCdUntil = 0;
    private staggerBannerUntil = 0;
    private spotlightPfx?: ParticleID;
    private twinMadnessPfx?: ParticleID;
    private enragePfx?: ParticleID;

    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return true;
    }
    GetTexture(): string {
        const st = this.GetStackCount();
        return (st & 1) !== 0 ? "phantom_assassin_coup_de_grace" : "axe_berserkers_call";
    }
    DeclareFunctions(): ModifierFunction[] {
        return MF.menaceFuncs();
    }
    GetModifierSlowResistance_Stacking(): number {
        return Tune.BOSS_MENACE_TUNING_GEN.slowResistPct;
    }
    GetModifierStatusResistanceStacking(): number {
        return (this.GetStackCount() & 1) !== 0
            ? Tune.BOSS_MENACE_TUNING_GEN.twinStatusResistPct
            : Tune.BOSS_MENACE_TUNING_GEN.tankStatusResistPct;
    }

    OnCreated(params: { is_assassin?: number }): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (parent.IsNull()) return;
        this.SetHasCustomTransmitterData(true);
        this.isAssassin = (params.is_assassin ?? 0) !== 0;
        this.phase2Latched = this.isAssassin;

        if (!this.isAssassin) {
            this.spotlightPfx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_ringmaster/ringmaster_spotlight_lightshaft.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                parent,
            );
            ParticleManager.SetParticleControl(this.spotlightPfx, 1, Vector(185, 185, 185));
        } else {
            this.awakenRoarPlayed = true;
            this.twinMadnessPfx = ParticleManager.CreateParticle(
                "particles/items2_fx/mask_of_madness.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                parent,
            );
            MF.emitDarkCarnivalBossRoar(parent, 215, 55, 195, true);
        }

        this.SyncMenaceStack(0);
        srv.getEventHub()?.subscribeTarget(parent, "ON_DEATH", this, this.onOwnerDeath);
    }

    rebindHubSubscriptions(): void {
        if (!IsServer()) return;
        const boss = this.GetParent();
        if (boss.IsNull()) return;
        if (!this.rules) {
            this.rules = srv.getBossCombatRules();
            if (!this.rules) return;
            this.poisePerDamage = (this.rules.poiseGainPerHpPct * 100) / math.max(1, boss.GetMaxHealth());
            this.StartIntervalThink(0.25);
        }
        const hub = srv.getEventHub();
        if (hub !== undefined) {
            hub.subscribeTarget(boss, "ON_TAKEDAMAGE", this, this.onDamage, true);
            hub.subscribeTarget(boss, "ON_DEATH", this, this.onOwnerDeath);
        }
    }

    private onDamage(event: ModifierInstanceEvent): void {
        if (!IsServer() || event.unit !== this.GetParent()) return;
        this.pendingDamage += event.damage;
        if (this.phase2Latched || this.enragePending) return;
        const hpPct = (event.unit.GetHealth() * 100) / math.max(1, event.unit.GetMaxHealth());
        if (hpPct <= Tune.BOSS_MENACE_TUNING_GEN.enrageHpPct) this.enragePending = true;
    }

    private SyncMenaceStack(displayStaggerPct: number): void {
        const current = math.max(0, math.min(100, displayStaggerPct));
        if (this.displayStaggerPct !== current) {
            this.displayStaggerPct = current;
            queueAmountRefresh(this);
        }
        const packed = (this.phase2Latched ? 2 : 0) | (this.isAssassin ? 1 : 0);
        if (this.GetStackCount() !== packed) {
            this.SetStackCount(packed);
        }
    }

    private TriggerPoiseBreak(parent: CDOTA_BaseNPC, now: number, rules: BossCombatRulesSpecGen): void {
        const stunSec = rules.staggerStunSec;
        const cdSec = rules.staggerCooldownSec;
        this.poiseAccum = 0;
        this.poiseBreakCdUntil = now + cdSec;
        this.staggerBannerUntil = now + stunSec;
        modifier_ot_boss_poise_stagger.apply(parent, parent, undefined, { duration: stunSec });
        MF.emitDarkCarnivalBossRoar(parent, 255, 185, 50, true);
        srv.emitSound("Item.LotusOrb.Destroy", parent);
        this.SyncMenaceStack(100);
    }

    AddCustomTransmitterData(): { poise: number } {
        return Wire.packTransmitterNumbers({ poise: this.displayStaggerPct });
    }
    HandleCustomTransmitterData(data: { poise: number }): void {
        this.displayStaggerPct = Wire.unpackNumbers(data).poise;
    }
    public GetDisplayStaggerPct(): number {
        return this.displayStaggerPct;
    }

    public IsPhase2Enraged(): boolean {
        return (this.GetStackCount() & 2) !== 0;
    }

    public GetCastBannerLabel(): string {
        if (!IsServer()) return "";
        if (this.staggerBannerUntil > 0 && GameRules.GetGameTime() < this.staggerBannerUntil) {
            return "Staggered";
        }
        return "";
    }

    OnIntervalThink(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (parent.IsNull() || !parent.IsAlive()) {
            this.CleanupMenacePfx();
            this.StartIntervalThink(-1);
            return;
        }
        const damage = this.pendingDamage;
        this.pendingDamage = 0;

        const now = GameRules.GetGameTime();
        if (!this.awakenRoarPlayed) {
            this.awakenRoarPlayed = true;
            MF.emitDarkCarnivalBossRoar(parent, 235, 65, 45, true);
        }

        if (this.enragePending) {
            this.enragePending = false;
            this.phase2Latched = true;
            if (this.enragePfx === undefined) {
                this.enragePfx = ParticleManager.CreateParticle(
                    "particles/items2_fx/satanic_buff.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    parent,
                );
            }
            MF.emitDarkCarnivalBossRoar(parent, 255, 55, 40, true);
            if (typeof ScreenShake === "function") {
                ScreenShake(parent.GetAbsOrigin(), 10.0, 110.0, 0.55, 3600.0, 0, true);
            }
            srv.emitSound("Hero_Axe.Berserkers_Call", parent);
        }

        if (parent.HasModifier(modifier_ot_boss_poise_stagger.name)) {
            this.SyncMenaceStack(100);
            return;
        }

        const rules = this.rules;
        if (rules && now >= this.poiseBreakCdUntil) {
            const hardDisabled =
                parent.IsStunned() || parent.IsHexed() || parent.IsRooted() || parent.IsNightmared();
            if (hardDisabled) {
                this.lastDisabledAt = now;
                this.poiseAccum = math.min(100, this.poiseAccum + rules.poiseGainPerCcTick);
            } else if (damage > 0) {
                this.lastDisabledAt = now;
                this.poiseAccum = math.min(100, this.poiseAccum + damage * this.poisePerDamage);
            } else if (this.poiseAccum > 0 && now - this.lastDisabledAt > rules.poiseDecayDelaySec) {
                this.poiseAccum = math.max(0, this.poiseAccum - rules.poiseDecayPerTick);
            }

            if (this.poiseAccum >= 100) {
                this.TriggerPoiseBreak(parent, now, rules);
                return;
            }
        }

        this.SyncMenaceStack(this.poiseAccum);
    }

    private CleanupMenacePfx(): void {
        this.spotlightPfx = destroyAndClearParticle(this.spotlightPfx);
        this.twinMadnessPfx = destroyAndClearParticle(this.twinMadnessPfx);
        this.enragePfx = destroyAndClearParticle(this.enragePfx);
    }

    private onOwnerDeath(event: ModifierInstanceEvent): void {
        if (IsServer() && event.unit === this.GetParent()) {
            this.CleanupMenacePfx();
        }
    }

    OnDestroy(): void {
        if (IsServer()) {
            this.StartIntervalThink(-1);
            releaseAmount(this);
            srv.getEventHub()?.unsubscribeMod(this.GetParent(), this);
            this.CleanupMenacePfx();
        }
    }
}

/** `@both` Assassin twin aura with matching status shaders on both VMs. */
@registerModifier(MOD_FILE)
export class modifier_ot_boss_assassin_menace_aura extends modifier_ot_boss_menace_aura {
    GetStatusEffectName(): string {
        return "particles/status_fx/status_effect_grimstroke_ink_swell.vpcf";
    }
    StatusEffectPriority(): ModifierPriority {
        return 18 as ModifierPriority;
    }
}

export function applyBossMenaceAura(boss: CDOTA_BaseNPC, isAssassin: boolean, _isSovereign = false): void {
    if (!IsServer() || boss.IsNull()) return;
    if (isAssassin) {
        modifier_ot_boss_assassin_menace_aura.apply(boss, boss, undefined, { is_assassin: 1 });
    } else {
        modifier_ot_boss_menace_aura.apply(boss, boss, undefined, { is_assassin: 0 });
    }
}

export function getBossPoiseStaggerPct(boss: CDOTA_BaseNPC | undefined): number {
    if (boss === undefined || boss.IsNull() || !boss.IsAlive()) return 0;
    if (boss.HasModifier(modifier_ot_boss_poise_stagger.name)) return 100;
    return MF.findBossMenaceMod(boss)?.GetDisplayStaggerPct() ?? 0;
}

export function isBossMenacePhase2(boss: CDOTA_BaseNPC | undefined): boolean {
    if (boss === undefined || boss.IsNull() || !boss.IsAlive()) return false;
    return (
        MF.findBossMenaceMod(boss)?.IsPhase2Enraged() ??
        boss.GetHealth() * 100 <= boss.GetMaxHealth() * Tune.BOSS_MENACE_TUNING_GEN.enrageHpPct
    );
}

export function getBossMenaceCastLabel(boss: CDOTA_BaseNPC | undefined): string {
    if (!IsServer() || boss === undefined || boss.IsNull() || !boss.IsAlive()) return "";
    return MF.findBossMenaceMod(boss)?.GetCastBannerLabel() ?? "";
}

/**
 * `@both` TI2022 Crimson Emblem ground-ring aura placed on optional Assassin Twins.
 */
@registerModifier(MOD_FILE)
export class modifier_ot_enemy_assassin_ti2022_emblem extends BaseModifier {
    private basePfx?: ParticleID;

    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.IGNORE_INVULNERABLE;
    }

    OnCreated(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (parent === undefined || parent.IsNull()) return;
        this.basePfx = ParticleManager.CreateParticle(
            "particles/econ/events/fall_2022/player/fall_2022_emblem_effect_player_base.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            parent,
        );
    }

    OnDestroy(): void {
        if (!IsServer()) return;
        this.basePfx = destroyAndClearParticle(this.basePfx);
    }
}
