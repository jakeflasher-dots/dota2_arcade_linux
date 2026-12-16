/**
 * Canonical Data-Driven Enemy Stat Baker (`src/vscripts/core/enemy_stat_baker.ts`).
 *
 * Centralizes enemy/boss/twin stat computation and C++ base-stat baking over
 * `ACT_SCALING_GEN` and `BOSS_BASES_GEN`.
 *
 * Purged: `NEUTRAL_GAUNTLET`, 4-echelon creep scaling, `ED` Mega / `EC` Dire Heart promotions,
 * `ENEMY_STAT_PROFILES_GEN`, `CAMPAIGN_ROUNDS_GEN`, and `LANE_CREEP_BASES` / `NEUTRAL_CREEP_BY_NPC`.
 */

import { requireNativeStat, validateNativeMana, validateProjectedAttack, validateProjectedHealth } from "../shared/native_stat";
export { requireNativeStat };
import {
    ACT_SCALING_GEN,
    BOSS_BASES_GEN,
    type ActTierGen,
} from "../data/encounters_generated";
import { UnitStateSoA, type EnemyBaseStats, uEntIdx } from "./unit_state_soa";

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
    const stats: EnemyBaseStats = {
        body: unit,
        hp: unit.GetBaseMaxHealth(),
        dmgMin: unit.GetBaseDamageMin(),
        dmgMax: unit.GetBaseDamageMax(),
        armor: unit.GetPhysicalArmorBaseValue(),
        mana: unit.GetMaxMana(),
    };
    if (idx >= 0) UnitStateSoA.enemyBase[idx] = stats;
    return stats;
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
