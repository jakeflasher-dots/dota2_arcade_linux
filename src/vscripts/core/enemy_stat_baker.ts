/**
 * Canonical Data-Driven Enemy Stat Baker (`src/vscripts/core/enemy_stat_baker.ts`).
 *
 * Centralizes enemy/boss/twin stat computation and C++ base-stat baking over
 * `ENEMY_STAT_PROFILES_GEN` and `ACT_SCALING_GEN`, preserving exact per-profile floor,
 * spread, multiplier, armor, mana, bounty, and optional Amon tuning rules.
 *
 * Purged: `NEUTRAL_GAUNTLET`, 4-echelon creep scaling, `ED` Mega / `EC` Dire Heart promotions,
 * `CAMPAIGN_ROUNDS_GEN`, and `LANE_CREEP_BASES` / `NEUTRAL_CREEP_BY_NPC`.
 */

import { requireNativeStat, validateNativeMana, validateProjectedAttack, validateProjectedHealth } from "../shared/native_stat";
export { requireNativeStat };
import { BALANCE } from "../data/balance_generated";
import { EDICT_PARAMS_GEN } from "../data/edict_params_generated";
import {
    ACT_SCALING_GEN,
    BOSS_BASES_GEN,
    ENEMY_STAT_PROFILES_GEN,
    type ActTierGen,
    type EnemyStatProfileIdGen,
    type EnemyStatProfileSpecGen,
} from "../data/encounters_generated";
import { UNIT_BY_UID, type UnitUidLookupSpec } from "../data/units_catalog_generated";
import { applyCreepCombatTuningModifier, modifier_ot_astral_projection } from "../modifiers/ot_modifiers";
import { isAmonDirectorEnabled, type AmonScalingPlan } from "./amon_director";
import { UnitStateSoA, type EnemyBaseStats, uEntIdx } from "./unit_state_soa";

export type { EnemyStatProfileIdGen, EnemyStatProfileSpecGen };

export interface EnemyStatBakeInput {
    readonly profileId: EnemyStatProfileIdGen;
    readonly rawHp: number;
    readonly rawDmgMin: number;
    readonly rawDmgMax: number;
    readonly rawArmor: number;
    readonly round?: number;
    readonly hpScale?: number;
    readonly atkScale?: number;
    readonly soloScale?: number;
    readonly armorFlat?: number;
    readonly armorDelta?: number;
    readonly hpFloorOverride?: number;
    readonly atkTargetOverride?: number;
    readonly zeroBounty?: boolean;
}

export interface EnemyBakedStatsResult {
    readonly maxHp: number;
    readonly applyDamage: boolean;
    readonly dmgMin: number;
    readonly dmgMax: number;
    readonly armor: number;
    readonly manaMin: number;
    readonly effHpScale: number;
    readonly effAtkScale: number;
}

export interface BossTargetBakeOptions {
    readonly roundHpScale?: number;
    readonly roundAtkScale?: number;
    readonly expectedLevel?: number;
}

export function resolveBaseHealthBarOffset(unit: CDOTA_BaseNPC): number {
    const kv = GetUnitKeyValuesByName(unit.GetUnitName()) as Record<string, unknown> | undefined;
    const kvHb = kv !== undefined ? (tonumber(tostring(kv.HealthBarOffset ?? "0")) ?? 0) : 0;
    return kvHb > 0 ? kvHb : 185;
}

const ACT_TIERS: readonly ActTierGen[] = ["ACT_1", "ACT_2", "ACT_3", "ACT_4", "ACT_5"];

/** Resolves `ActTierGen` (`ACT_1..ACT_5`) from an Act number `1..5` (default) or a round index. */
export function resolveActTier(actOrRound: number, isActNumber = true): ActTierGen {
    const act = isActNumber
        ? math.max(1, math.min(5, math.floor(actOrRound)))
        : math.max(1, math.min(5, math.ceil(math.max(1, math.floor(actOrRound)) / 7)));
    return ACT_TIERS[act - 1] ?? "ACT_1";
}

let creepSpecByNpcBuilt = false;
const CREEP_SPEC_BY_NPC: Record<string, UnitUidLookupSpec | undefined> = {};

function getCreepSpecByNpc(unitName: string): UnitUidLookupSpec | undefined {
    if (!creepSpecByNpcBuilt) {
        creepSpecByNpcBuilt = true;
        for (const uid in UNIT_BY_UID) {
            const spec = UNIT_BY_UID[uid];
            if (
                spec !== undefined &&
                (spec.kind === "ENEMY_CREEP" || spec.kind === "BASE_CREEP") &&
                spec.npc !== ""
            ) {
                CREEP_SPEC_BY_NPC[spec.npc] = spec;
            }
        }
    }
    return CREEP_SPEC_BY_NPC[unitName];
}

function clampMr(v: number, lo: number, hi: number): number {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

/**
 * Native health and attack writers can project onto whole points. Retain the
 * precise source in the entity slot until removal, including successive buffs.
 */
export function commitEnemyBase(
    unit: CDOTA_BaseNPC,
    hp: number,
    dmgMin: number,
    dmgMax: number,
    armor: number,
    mana: number,
): void {
    validateProjectedHealth(hp, "health");
    validateProjectedAttack(dmgMin, "minimum damage");
    validateProjectedAttack(dmgMax, "maximum damage");
    validateNativeMana(mana, "mana");
    const idx = uEntIdx(unit);
    const current = UnitStateSoA.enemyBase[idx];
    if (current && current.body === unit) {
        current.beforeGear = undefined;
        current.hp = hp;
        current.dmgMin = dmgMin;
        current.dmgMax = dmgMax;
        current.armor = armor;
        current.mana = mana;
    } else if (idx >= 0) {
        UnitStateSoA.enemyBase[idx] = { body: unit, hp, dmgMin, dmgMax, armor, mana };
    }
    if (idx >= 0) UnitStateSoA.logicalMaxHp[idx] = hp;
    unit.SetBaseMaxHealth(hp);
    unit.SetMaxHealth(hp);
    unit.SetHealth(hp);
    unit.SetBaseDamageMin(dmgMin);
    unit.SetBaseDamageMax(dmgMax);
    unit.SetPhysicalArmorBaseValue(armor);
}

export function deploymentBase(unit: CDOTA_BaseNPC): EnemyBaseStats {
    const idx = uEntIdx(unit);
    const prev = UnitStateSoA.enemyBase[idx];
    if (prev && prev.body === unit) return prev;
    const roster = getCreepSpecByNpc(unit.GetUnitName());
    const stats: EnemyBaseStats = {
        body: unit,
        hp: roster?.baseHp ?? unit.GetBaseMaxHealth(),
        dmgMin: roster?.baseAtk ?? unit.GetBaseDamageMin(),
        dmgMax: roster?.baseAtkMax ?? unit.GetBaseDamageMax(),
        armor: roster?.baseArmor ?? unit.GetPhysicalArmorBaseValue(),
        mana: math.max(roster?.baseMana ?? 0, unit.GetMaxMana()),
    };
    if (idx >= 0) UnitStateSoA.enemyBase[idx] = stats;
    return stats;
}

function applyBaseMultipliers(unit: CDOTA_BaseNPC, hp: number, atk: number, armor: number): void {
    const base = deploymentBase(unit);
    if (hp !== 1) {
        base.hp = validateProjectedHealth(base.hp * hp, "health");
        const idx = uEntIdx(unit);
        if (idx >= 0) UnitStateSoA.logicalMaxHp[idx] = base.hp;
        unit.SetBaseMaxHealth(base.hp);
        unit.SetMaxHealth(base.hp);
        unit.SetHealth(base.hp);
    }
    if (atk !== 1) {
        base.dmgMin = validateProjectedAttack(base.dmgMin * atk, "minimum damage");
        base.dmgMax = validateProjectedAttack(base.dmgMax * atk, "maximum damage");
        unit.SetBaseDamageMin(base.dmgMin);
        unit.SetBaseDamageMax(base.dmgMax);
    }
    if (armor !== 0) {
        base.armor += armor;
        unit.SetPhysicalArmorBaseValue(base.armor);
    }
}

export function getEnemyStatProfileSpec(profileId: EnemyStatProfileIdGen): EnemyStatProfileSpecGen {
    return ENEMY_STAT_PROFILES_GEN[profileId];
}

/** Computes Act Boss base stat targets directly from `ACT_SCALING_GEN` + `BOSS_BASES_GEN`. */
export function bossTargets(
    act: number,
    role: "TANK" | "ASSASSIN",
    actualLevel: number,
    opts?: BossTargetBakeOptions,
): { maxHp: number; dmgMin: number; dmgMax: number; armor: number } {
    const clampedAct = math.max(1, math.min(5, math.floor(act)));
    const actSpec = ACT_SCALING_GEN[resolveActTier(clampedAct, true)];
    const base = BOSS_BASES_GEN.roles[role];
    const target = actSpec[role];
    const cfg = BOSS_BASES_GEN.levelCorrection;
    const expectedLevel = opts?.expectedLevel ?? math.min(30, clampedAct * 5);
    const gap = math.min(cfg.maxLevelGap, math.max(-cfg.maxLevelGap, actualLevel - expectedLevel));
    const roundHpScale = opts?.roundHpScale ?? 1.0;
    const roundAtkScale = opts?.roundAtkScale ?? 1.0;
    const hp = math.max(target.hpFloor, base.hp * roundHpScale * target.hpMult);
    const attackScale = roundAtkScale * target.attackMult;
    const min = math.max(target.attackFloor, base.atk_min * attackScale);
    const max = math.max(target.attackFloor + target.attackSpread, base.atk_max * attackScale);
    const attackCorrection = 1 + gap * cfg.attackPctPerLevel * 0.01;
    const dmgMin = min * attackCorrection;
    return {
        maxHp: hp * (1 + gap * cfg.hpPctPerLevel * 0.01),
        dmgMin,
        dmgMax: math.max(dmgMin, max * attackCorrection),
        armor: actSpec.armor,
    };
}

/** Overwrites native creature growth once for an Act Boss / optional Twin, before items, projection, and edicts. */
export function bakeBoss(
    unit: CDOTA_BaseNPC,
    act: number,
    role: "TANK" | "ASSASSIN",
    actualLevel: number,
    opts?: BossTargetBakeOptions,
): void {
    const base = BOSS_BASES_GEN.roles[role];
    const target = bossTargets(act, role, actualLevel, opts);
    commitEnemyBase(unit, target.maxHp, target.dmgMin, target.dmgMax, target.armor, base.mana);
    unit.SetBaseMagicalResistanceValue(base.mr);
    unit.SetBaseHealthRegen(base.hp_regen);
    unit.SetMaxMana(base.mana);
    unit.SetBaseManaRegen(base.mana_regen);
    unit.SetBaseAttackTime(base.bat);
}

export function computeEnemyBakedStats(input: EnemyStatBakeInput): EnemyBakedStatsResult {
    const prof = getEnemyStatProfileSpec(input.profileId);
    const inHpScale = input.hpScale ?? 1.0;
    const inAtkScale = input.atkScale ?? 1.0;
    const hpFloor = input.hpFloorOverride ?? prof.hpFloor;
    const atkFloor = input.atkTargetOverride ?? prof.atkFloor;
    const minSpread = prof.atkSpread;
    const effHpScale = inHpScale * prof.hpScaleMult;
    const effAtkScale = inAtkScale * prof.atkScaleMult;
    const maxHp = math.max(hpFloor, input.rawHp * effHpScale);
    const dmgMin = math.max(atkFloor, input.rawDmgMin * effAtkScale);
    const dmgMax = math.max(dmgMin + minSpread, input.rawDmgMax * effAtkScale);
    const armor =
        input.armorFlat !== undefined && input.armorFlat > -900
            ? input.armorFlat
            : math.max(prof.armorFloor, input.rawArmor + (input.armorDelta ?? 0));
    return {
        maxHp,
        applyDamage: true,
        dmgMin,
        dmgMax,
        armor,
        manaMin: prof.manaMin,
        effHpScale,
        effAtkScale,
    };
}

/**
 * Applies `computeEnemyBakedStats` directly onto a live `CDOTA_BaseNPC` C++ entity
 * and returns the resolved `EnemyBakedStatsResult`.
 */
export function bakeEnemyStats(
    unit: CDOTA_BaseNPC,
    opts: Omit<EnemyStatBakeInput, "rawHp" | "rawDmgMin" | "rawDmgMax" | "rawArmor">,
): EnemyBakedStatsResult {
    const source = deploymentBase(unit);
    const res = computeEnemyBakedStats({
        ...opts,
        rawHp: source.hp,
        rawDmgMin: source.dmgMin,
        rawDmgMax: source.dmgMax,
        rawArmor: source.armor,
    });
    const raiseMana = res.manaMin > source.mana;
    commitEnemyBase(unit, res.maxHp, res.dmgMin, res.dmgMax, res.armor, math.max(source.mana, res.manaMin));
    unit.SetBaseMagicalResistanceValue(BALANCE.combat.numericRules.baseMagicResistancePct);
    if (raiseMana) {
        unit.SetMaxMana(res.manaMin);
    }
    if (opts.zeroBounty) {
        unit.SetMinimumGoldBounty(0);
        unit.SetMaximumGoldBounty(0);
        unit.SetDeathXP(0);
    }
    return res;
}

function computeStaticEdictDamageBonusPct(edicts: readonly string[]): number {
    let pct = 0;
    for (let i = 0; i < edicts.length; i++) {
        const bonus = EDICT_PARAMS_GEN[edicts[i]]?.damageBonusPct;
        if (bonus !== undefined) {
            pct += bonus;
        }
    }
    return pct;
}

/**
 * Bakes static edict damage bonus and (when `amonDirectorEnabled === true`) optional Amon Director scaling
 * directly into C++ base stats on regular non-captain enemy creeps.
 */
export function bakeRegularEnemyCreepAmonStats(
    unit: CDOTA_BaseNPC,
    plan: AmonScalingPlan | undefined,
    edicts: readonly string[],
    extraAsBonus = 0,
    extraSpellAmpPct = 0,
): void {
    unit.RemoveModifierByName(modifier_ot_astral_projection.name);

    const useAmon = isAmonDirectorEnabled() && plan !== undefined;
    const hpBonusPct = useAmon ? math.max(0, plan.hpBonusPct) : 0;
    const atkBonusPct = (useAmon ? plan.atkBonusPct : 0) + computeStaticEdictDamageBonusPct(edicts);
    const armorBonus = useAmon ? plan.armorBonus : 0;
    const mrBonusPct = useAmon ? plan.magicResistBonusPct : 0;
    const totalAs = math.max(0, extraAsBonus + (useAmon ? plan.attackSpeedBonus : 0));
    const totalSpellAmp = math.max(0, extraSpellAmpPct + (useAmon ? plan.spellAmpBonusPct : 0));

    if (hpBonusPct !== 0 || atkBonusPct !== 0 || armorBonus !== 0) {
        applyBaseMultipliers(
            unit,
            1 + hpBonusPct * 0.01,
            math.max(0.1, 1 + atkBonusPct * 0.01),
            armorBonus,
        );
    }

    if (mrBonusPct > 0) {
        let remMagic = 1.0 - clampMr(unit.GetBaseMagicalResistanceValue(), 0, 95) * 0.01;
        remMagic *= 1.0 - clampMr(mrBonusPct, 0, 95) * 0.01;
        const bakedMr = clampMr((1.0 - remMagic) * 100, 0, 95);
        unit.SetBaseMagicalResistanceValue(bakedMr);
    }

    const eIdx = uEntIdx(unit);
    if (eIdx >= 0) {
        UnitStateSoA.bonusHp[eIdx] = 0;
        UnitStateSoA.bonusAs[eIdx] = totalAs;
        UnitStateSoA.bonusAtkRange[eIdx] = 0;
        UnitStateSoA.damageReducPct[eIdx] = 0;
        UnitStateSoA.spellAmpPct[eIdx] = totalSpellAmp;
    }
    syncCreepCombatTuningMod(unit, totalAs, 0);
}

/** Syncs creep Attack Speed + Attack Range tuning modifier via cached values (`0` modifier churn when unchanged). */
export function syncCreepCombatTuningMod(
    unit: CDOTA_BaseNPC,
    asBonus: number,
    atkRangeBonus: number,
): void {
    const eIdx = uEntIdx(unit);
    if (eIdx >= 0) {
        UnitStateSoA.bonusAs[eIdx] = asBonus;
        UnitStateSoA.bonusAtkRange[eIdx] = atkRangeBonus;
    }
    applyCreepCombatTuningModifier(unit, asBonus, atkRangeBonus);
}
