/** Body Forge offers and bulk selection weights come from the balance catalogs.
 * Boss relics reuse the keystone records for their names and base values. */

import {
    BALANCE,
    BODY_FORGE_AWARDS,
    BODY_FORGE_KEYSTONE_SPECS,
    BODY_FORGE_LEGENDARY_SPECS,
    BODY_FORGE_STAT_SPECS,
    type BodyForgeArchetypeWeights,
    type BodyForgeLegendaryEffectSpec,
} from "../data/balance_generated";
import type { SeededRng } from "./seeded_rng";

export interface EffectiveBodyForgeStats {
    str: number;
    agi: number;
    int: number;
    atk: number;
    asFlat: number;
    hp: number;
    mp: number;
    hpRegen: number;
    manaRegen: number;
    armor: number;
    evasionPct: number;
    msFlat: number;
    buffDurPct: number;
    debuffDurPct: number;
    goldGained: number;
    xpGained: number;
    atkRange: number;
    castRange: number;
    aoeBonus: number;
    batReduction: number;
    msMaxBonus: number;
}

export interface CommanderArchetypeProfile {
    readonly primaryAttr: "str" | "agi" | "int" | "all";
    readonly casterLeaning: boolean;
    readonly rightClickLeaning: boolean;
}

export interface StatSpec {
    readonly id: OtBodyForgeStatId;
    readonly baseA: number;
    readonly isDefense?: boolean;
    readonly capA?: number;
    readonly bulkWarnA?: number;
    readonly headroomPenalty?: number;
    readonly archetypeWeights: BodyForgeArchetypeWeights;
}

export interface LegendarySpec {
    readonly id: OtBodyForgeLegendaryId;
    readonly val: number;
    readonly cap?: number;
    readonly unit: string;
    readonly isDefense?: boolean;
    readonly archetypeWeights: BodyForgeArchetypeWeights;
}

const builtStatSpecs: StatSpec[] = [];
export const STAT_SPEC_MAP: Record<OtBodyForgeStatId, StatSpec> = {} as Record<OtBodyForgeStatId, StatSpec>;
for (let i = 0; i < BODY_FORGE_STAT_SPECS.length; i++) {
    const raw = BODY_FORGE_STAT_SPECS[i];
    const spec: StatSpec = {
        id: raw.id,
        baseA: raw.baseA,
        isDefense: raw.isDefense ? true : undefined,
        capA: raw.capA,
        bulkWarnA: raw.bulkWarnA,
        headroomPenalty: raw.headroomPenalty,
        archetypeWeights: raw.archetypeWeights,
    };
    builtStatSpecs.push(spec);
    STAT_SPEC_MAP[spec.id] = spec;
}
export const STAT_SPECS: readonly StatSpec[] = builtStatSpecs;

const builtLegendarySpecs: LegendarySpec[] = [];
export const LEGENDARY_SPEC_MAP: Record<OtBodyForgeLegendaryId, LegendarySpec> = {} as Record<
    OtBodyForgeLegendaryId,
    LegendarySpec
>;
for (let i = 0; i < BODY_FORGE_LEGENDARY_SPECS.length; i++) {
    const raw: BodyForgeLegendaryEffectSpec = BODY_FORGE_LEGENDARY_SPECS[i];
    const spec: LegendarySpec = {
        id: raw.id,
        val: raw.val,
        cap: raw.cap,
        unit: raw.unit,
        isDefense: raw.isDefense ? true : undefined,
        archetypeWeights: raw.archetypeWeights,
    };
    builtLegendarySpecs.push(spec);
    LEGENDARY_SPEC_MAP[spec.id] = spec;
}
export const LEGENDARY_SPECS: readonly LegendarySpec[] = builtLegendarySpecs;

export const KEYSTONE_SPECS = BODY_FORGE_KEYSTONE_SPECS;

const BF_BAL = BALANCE.bodyForge;
export const SPECIALTY_MULTIPLIER = 1 + BF_BAL.specialtyBonusPct * 0.01;
const RARITY_INDEX: Record<OtBodyForgeRarity, number> = { common: 0, rare: 1, epic: 2, legendary: 3 };

export function nominalGrant(id: OtBodyForgeStatId, rarity: OtBodyForgeRarity, specialized: boolean): number {
    const index = RARITY_INDEX[rarity] + (specialized ? BF_BAL.raritySingleMult.length : 0);
    return BODY_FORGE_AWARDS[id][index];
}

export const RARITY_BULK_WEIGHT: Readonly<Record<OtBodyForgeRarity, number>> = {
    common: BF_BAL.rarityBulkWeight[0],
    rare: BF_BAL.rarityBulkWeight[1],
    epic: BF_BAL.rarityBulkWeight[2],
    legendary: BF_BAL.rarityBulkWeight[3],
};

function evalArchetypeWeights(
    aw: BodyForgeArchetypeWeights,
    isDefense: boolean | undefined,
    profile: CommanderArchetypeProfile,
    needSurvival: boolean,
): number {
    let w = 1.0;
    if (profile.primaryAttr === "str" && aw.primaryStr !== undefined) {
        w *= aw.primaryStr;
    } else if (profile.primaryAttr === "agi" && aw.primaryAgi !== undefined) {
        w *= aw.primaryAgi;
    } else if (profile.primaryAttr === "int" && aw.primaryInt !== undefined) {
        w *= aw.primaryInt;
    } else if (profile.primaryAttr === "all" && aw.primaryAll !== undefined) {
        w *= aw.primaryAll;
    }
    if (profile.casterLeaning && aw.caster !== undefined) {
        w *= aw.caster;
    }
    if (profile.rightClickLeaning && aw.rightClick !== undefined) {
        w *= aw.rightClick;
    }
    if (needSurvival && isDefense) {
        w *= BF_BAL.needSurvivalDefWeightMult;
    }
    return w;
}

export function computeStatArchetypeWeight(
    statId: OtBodyForgeStatId,
    profile: CommanderArchetypeProfile,
    needSurvival: boolean,
): number {
    const spec = STAT_SPEC_MAP[statId];
    if (spec === undefined) return 1.0;
    return evalArchetypeWeights(spec.archetypeWeights, spec.isDefense, profile, needSurvival);
}

export function computeLegendaryArchetypeWeight(
    legId: OtBodyForgeLegendaryId,
    profile: CommanderArchetypeProfile,
    needSurvival: boolean,
): number {
    const spec = LEGENDARY_SPEC_MAP[legId];
    if (spec === undefined) return 1.0;
    return evalArchetypeWeights(spec.archetypeWeights, spec.isDefense, profile, needSurvival);
}

export function pickWeightedStatSpec(
    rng: SeededRng,
    pool: readonly StatSpec[],
    profile: CommanderArchetypeProfile,
    needSurvival: boolean,
): StatSpec | undefined {
    if (pool.length === 0) return undefined;
    if (pool.length === 1) return pool[0];
    let totalW = 0;
    for (let i = 0; i < pool.length; i++) {
        totalW += computeStatArchetypeWeight(pool[i].id, profile, needSurvival);
    }
    if (totalW <= 0) return rng.pick(pool);
    let roll = rng.nextFloat() * totalW;
    for (let i = 0; i < pool.length; i++) {
        roll -= computeStatArchetypeWeight(pool[i].id, profile, needSurvival);
        if (roll <= 0) return pool[i];
    }
    return pool[pool.length - 1];
}

export function pickWeightedLegendarySpec(
    rng: SeededRng,
    pool: readonly LegendarySpec[],
    profile: CommanderArchetypeProfile,
    needSurvival: boolean,
): LegendarySpec | undefined {
    if (pool.length === 0) return undefined;
    if (pool.length === 1) return pool[0];
    let totalW = 0;
    for (let i = 0; i < pool.length; i++) {
        totalW += computeLegendaryArchetypeWeight(pool[i].id, profile, needSurvival);
    }
    if (totalW <= 0) return rng.pick(pool);
    let roll = rng.nextFloat() * totalW;
    for (let i = 0; i < pool.length; i++) {
        roll -= computeLegendaryArchetypeWeight(pool[i].id, profile, needSurvival);
        if (roll <= 0) return pool[i];
    }
    return pool[pool.length - 1];
}

export function scoreSingleStatForBulk(
    statId: OtBodyForgeStatId,
    val1: number,
    eff: EffectiveBodyForgeStats,
    picks: number,
    profile: CommanderArchetypeProfile,
    needSurvival: boolean,
    cmdLevel: number,
    xpToMaxLevel: number,
): number {
    const arch = computeStatArchetypeWeight(statId, profile, needSurvival);
    const spec = STAT_SPEC_MAP[statId];
    const weights = BF_BAL.bulkScore;
    const threshold = val1 * weights.nearCapRatio;
    const pen = spec.headroomPenalty!;
    let headroomPenalty = 1.0;

    if (statId === "evasion" && spec.capA! - eff.evasionPct < threshold) {
        headroomPenalty = pen;
    } else if (statId === "move_speed" && spec.capA! - eff.msFlat < threshold) {
        headroomPenalty = pen;
    } else if (statId === "buff_duration") {
        const cap = math.min(spec.capA!, BF_BAL.durationCapPct);
        if (eff.buffDurPct >= spec.bulkWarnA! || cap - eff.buffDurPct < threshold) headroomPenalty = pen;
    } else if (statId === "debuff_duration") {
        const cap = math.min(spec.capA!, BF_BAL.durationCapPct);
        if (eff.debuffDurPct >= spec.bulkWarnA! || cap - eff.debuffDurPct < threshold) headroomPenalty = pen;
    } else if (statId === "xp") {
        if (cmdLevel >= BF_BAL.customHeroXpTable.length || xpToMaxLevel <= 0) {
            headroomPenalty = weights.xpRetired;
        } else if (xpToMaxLevel < threshold) {
            headroomPenalty = pen;
        } else if (cmdLevel >= weights.xpNearMaxLevel && xpToMaxLevel < val1) {
            headroomPenalty = weights.xpNearMaxWeight;
        }
    }

    const dimPerPick = BF_BAL.bulkPickDiminishPerPick;
    const diminish = headroomPenalty / (1.0 + dimPerPick * picks);
    return arch * diminish;
}

function scoreLegendaryBonusForBulk(
    legId: OtBodyForgeLegendaryId | undefined,
    eff: EffectiveBodyForgeStats,
    profile: CommanderArchetypeProfile,
    needSurvival: boolean,
): number {
    if (legId === undefined) return 0;
    const arch = computeLegendaryArchetypeWeight(legId, profile, needSurvival);
    const weights = BF_BAL.bulkScore;
    if (legId === "free_reforge") {
        return weights.freeReforge * arch;
    }
    if (legId === "bat_reduction") {
        return eff.batReduction >= LEGENDARY_SPEC_MAP.bat_reduction.cap! ? weights.cappedLegendary : weights.batReduction * arch;
    }
    const spec = LEGENDARY_SPEC_MAP[legId];
    const cap = spec?.cap;
    let cur = 0;
    if (legId === "attack_range") cur = eff.atkRange;
    else if (legId === "cast_range") cur = eff.castRange;
    else if (legId === "aoe_effect") cur = eff.aoeBonus;
    else if (legId === "movespeed_max") cur = eff.msMaxBonus;
    if (cap !== undefined && cur >= cap) return weights.cappedLegendary;
    return weights.otherLegendary * arch;
}

export function pickBestBulkOptionIndex(
    options: readonly OtBodyForgeOptionPayload[],
    eff: EffectiveBodyForgeStats,
    pickCounts: Readonly<Record<OtBodyForgeStatId, number>>,
    totalForges: number,
    defensivePickCount: number,
    profile: CommanderArchetypeProfile,
    cmdLevel: number,
    xpToMaxLevel: number,
    preference = 0,
): number {
    const bf = BALANCE.bodyForge;
    const needSurvival =
        totalForges >= bf.needSurvivalMinForges &&
        defensivePickCount < totalForges * bf.needSurvivalDefRatio;
    let bestIdx = 0;
    let bestScore = -1e9;

    for (let i = 0; i < options.length; i++) {
        const opt = options[i];
        const wRar = RARITY_BULK_WEIGHT[opt.rarity];
        const nominal = nominalGrant(opt.stat_a, opt.rarity, opt.specialized === 1);
        // Score the opportunity cost of a partially capped offer, while the
        // HUD and commit both use the actual amount that can still fit.
        const comparison =
            opt.stat_a === "evasion" ||
            opt.stat_a === "move_speed" ||
            opt.stat_a === "buff_duration" ||
            opt.stat_a === "debuff_duration"
                ? nominal
                : opt.val_a;
        const sA = scoreSingleStatForBulk(
            opt.stat_a, comparison, eff, pickCounts[opt.stat_a] ?? 0, profile, needSurvival, cmdLevel, xpToMaxLevel,
        );
        const legBonus =
            opt.rarity === "legendary" && opt.leg_id !== undefined
                ? scoreLegendaryBonusForBulk(opt.leg_id, eff, profile, needSurvival)
                : 0;
        const focus = preference > 0 && bf.forgeFamilies[preference].stats.indexOf(opt.stat_a) >= 0;
        const specialty = opt.specialized === 1 ? SPECIALTY_MULTIPLIER : 1;
        const xpWeight = opt.stat_a === "xp" ? math.min(1, opt.val_a / nominal) : 1;
        const score = wRar * sA * specialty * xpWeight * (focus ? bf.focusBulkWeight : 1) + legBonus;
        if (score > bestScore) {
            bestScore = score;
            bestIdx = i;
        }
    }
    return bestIdx;
}
