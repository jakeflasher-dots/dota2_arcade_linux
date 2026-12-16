/**
 * Optional Boss-only Commander Valuation Prior (`core/boss_valuation.ts`).
 *
 * Gated behind `BALANCE.combat.optionalMechanics.amonDirectorEnabled` (`false` by default).
 * Decoupled from `GameModeHost` and `CAMPAIGN_ROUNDS_GEN`.
 */

import { BALANCE } from "../data/balance_generated";
import { HERO_NATURAL_ATTRIBUTES } from "../data/hero_birth_generated";
import type { HeroAbilityEffect } from "../data/overhauls_generated";
import { RPG_ATTRIBUTES_GEN } from "../shared/rpg_attributes_generated";
import { getActiveCommanderRpgAlloc, resolveRpgComputedStats } from "./commander_rpg_stats";

type Stat = keyof typeof BALANCE.director.bossStats.weight;
type Passive = CDOTA_Buff & { permanentBonuses(): Readonly<HeroAbilityEffect> | undefined };

export interface BossBuildValueInput {
    readonly hero: CDOTA_BaseNPC_Hero;
    readonly level: number;
    readonly round: number;
    readonly heroNpc?: string;
    readonly rpgAlloc?: OtRpgAllocWire;
    readonly effectiveForgeStats: Readonly<Record<string, number>>;
    readonly learnedForgeStats: { readonly str: number; readonly agi: number; readonly int: number };
    readonly assets: { readonly gear: number; readonly blessings: number; readonly relics: number };
    readonly expectedCommanderLevel?: number;
}

export interface BossBuildValueResult {
    readonly gear: number;
    readonly blessings: number;
    readonly relics: number;
    readonly heroStats: number;
    readonly forge: number;
    readonly abilities: number;
    readonly progression: number;
    readonly levelGap: number;
    readonly statValue: number;
    readonly statReference: number;
}

function resolveClosestBossReference(refMap: Readonly<Record<string, number>>, round: number): number {
    const exact = refMap["R" + round];
    if (exact !== undefined) return exact;
    let bestKeyDist = 999999;
    let bestVal = 0;
    for (const [k, v] of pairs(refMap)) {
        const parsed = tonumber(string.sub(tostring(k), 2));
        if (parsed !== undefined) {
            const dist = math.abs(parsed - round);
            if (dist < bestKeyDist) {
                bestKeyDist = dist;
                bestVal = v;
            }
        }
    }
    return bestVal;
}

export function bossBuildValue(input: BossBuildValueInput): BossBuildValueResult {
    if (BALANCE.combat.optionalMechanics.amonDirectorEnabled !== true) {
        return {
            gear: input.assets.gear,
            blessings: input.assets.blessings,
            relics: input.assets.relics,
            heroStats: 0,
            forge: 0,
            abilities: 0,
            progression: 0,
            levelGap: 0,
            statValue: 0,
            statReference: 0,
        };
    }

    const dir = BALANCE.director;
    const cfg = dir.bossStats;
    const hero = input.hero;
    const level = input.level;
    const heroNpc = input.heroNpc !== undefined && input.heroNpc !== "" ? input.heroNpc : hero.GetUnitName();
    const rpgAlloc = input.rpgAlloc ?? getActiveCommanderRpgAlloc();
    const rpgStats = RPG_ATTRIBUTES_GEN.enabled ? resolveRpgComputedStats(heroNpc, rpgAlloc) : undefined;
    const natural =
        rpgStats === undefined ? (HERO_NATURAL_ATTRIBUTES[heroNpc] ?? HERO_NATURAL_ATTRIBUTES[hero.GetUnitName()]) : undefined;

    const price = (key: Stat, amount: number): number => (amount / cfg.normalizer[key]) * cfg.weight[key];
    const attributes = (key: "str" | "agi" | "int", index: number): number => {
        let delta = 0;
        if (rpgStats !== undefined) {
            const baseVal = key === "str" ? rpgStats.baseStr : key === "agi" ? rpgStats.baseAgi : rpgStats.baseInt;
            const growthVal =
                key === "str" ? rpgStats.strGrowth : key === "agi" ? rpgStats.agiGrowth : rpgStats.intGrowth;
            delta = baseVal - cfg.base[key] + (level - 1) * (growthVal - cfg.growth[key]);
        } else if (natural !== undefined) {
            delta = natural[index] - cfg.base[key] + (level - 1) * (natural[index + 3] - cfg.growth[key]);
        }
        return price(key, delta + input.learnedForgeStats[key]);
    };

    const heroStats = attributes("str", 0) + attributes("agi", 1) + attributes("int", 2);
    let forge = 0;
    for (const [field, amount] of pairs(input.effectiveForgeStats)) {
        if (field !== "xpGained" && field !== "goldGained" && cfg.normalizer[field as Stat] !== undefined) {
            forge += price(field as Stat, amount);
        }
    }

    const passive = hero.FindModifierByName("modifier_ot_oh_hero_ability_effects") as Passive | undefined;
    const fx = passive?.permanentBonuses();
    const abilities =
        price("atk", fx?.attack ?? 0) +
        price("asFlat", fx?.speed ?? 0) +
        price("msFlat", fx?.move ?? 0) +
        price("armor", fx?.armor ?? 0) +
        price("hpRegen", fx?.regen ?? 0) +
        price("evasionPct", fx?.evade ?? 0) +
        price("status", fx?.status ?? 0) +
        price("aoeBonus", fx?.area ?? 0);

    const souvenirs =
        (hero.FindAbilityByName("ot_ringmaster_dark_carnival_souvenirs")?.GetLevel() ?? 0) > 0
            ? (hero.FindModifierByName("modifier_ot_oh_ringmaster_barker")?.GetStackCount() ?? 0)
            : 0;
    const progression = price("souvenirs", souvenirs);

    const maxCurveIdx = math.max(1, dir.priorValuationCurve.length - 1);
    const roundIdx = math.max(1, math.min(maxCurveIdx, math.floor(input.round)));
    const cap = (dir.priorValuationCurve[roundIdx] ?? dir.priorValuationCurve[maxCurveIdx] ?? 0) * cfg.capRatio;
    const reference = resolveClosestBossReference(cfg.reference as Readonly<Record<string, number>>, roundIdx);
    const expectedLevel = input.expectedCommanderLevel ?? math.min(30, 1 + roundIdx);

    return {
        gear: input.assets.gear,
        blessings: input.assets.blessings,
        relics: input.assets.relics,
        heroStats,
        forge,
        abilities,
        progression,
        levelGap: level - expectedLevel,
        statValue: math.min(cap, math.max(-cap, heroStats + forge + abilities + progression)),
        statReference: math.min(cap, reference),
    };
}
