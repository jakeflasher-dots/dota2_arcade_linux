/**
 * Slim pure data-driven catalog facade (`src/vscripts/data/catalog.ts`).
 * Zero Dota C++ globals at import time for Precache/Server LuaJIT safety.
 *
 * Purged: `BIOME_SPECS`, `ARCHETYPE_SPECS`, `CAMPAIGN_ROUNDS`, `DoorSpec`, `MAX_ROUNDS`,
 * `SOVEREIGN_*`, `GAUNTLET_*`, `CREEP_WAVE_*`, `OVERTHROW_BIOME_MIN`.
 */

import * as CmdGen from "./commanders_generated";
import type { CommanderMeta } from "./commanders_generated";
import * as EncGen from "./encounters_generated";
import type {
    ActBossEncounterSpecGen,
    ActBossRecoverySpec,
    ActScalingSpecGen,
    ActTierGen,
    BossCombatRulesSpecGen,
    EdictIdGen,
    EdictSpecGen,
    EnemyCmArchetypeBuildSpecGen,
    EnemyCmArchetypeIdGen,
    EnemyStatProfileIdGen,
    EnemyStatProfileSpecGen,
    HeroEncounterTierNumber,
    HeroEncounterTierSpecGen,
    MirageRulesSpecGen,
} from "./encounters_generated";
import * as UnitCat from "./units_catalog_generated";
import type { BossEncounterSpec, EnemyCreepSpec } from "./units_catalog_generated";

export {
    SHOP_TIMEWARPED_ITEMS,
    TIMEWARPED_ITEMS,
    ITEM_PROFILES,
    isTpOrNeutralEligibleItem,
    type ItemRoleTag,
} from "./items_server_generated";

export const COMMANDERS = CmdGen.COMMANDERS;
export const COMMANDER_BY_HERO = CmdGen.COMMANDER_BY_HERO;
export const BOSS_BY_UID = UnitCat.BOSS_BY_UID;
export const ENEMY_CREEPS = UnitCat.ENEMY_CREEPS;
export const UNIT_BY_UID = UnitCat.UNIT_BY_UID;

export const EDICT_SPECS = EncGen.EDICT_SPECS_GEN;
export const ACT_SCALING = EncGen.ACT_SCALING_GEN;
export const HERO_ENCOUNTER_TIERS = EncGen.HERO_ENCOUNTER_TIERS_GEN;
export const BOSS_BASES = EncGen.BOSS_BASES_GEN;
export const BOSS_LEADERS = EncGen.BOSS_LEADERS_GEN;
export const ACT_BOSS_ENCOUNTERS = EncGen.ACT_BOSS_ENCOUNTERS_GEN;
export const MIRAGE_RULES = EncGen.MIRAGE_RULES_GEN;
export const BOSS_COMBAT_RULES = EncGen.BOSS_COMBAT_RULES_GEN;
export const ENEMY_STAT_PROFILES = EncGen.ENEMY_STAT_PROFILES_GEN;
export const ENEMY_CM_ARCHETYPE_BUILDS = EncGen.ENEMY_CM_ARCHETYPE_BUILDS_GEN;
export const ENEMY_CM_HERO_ARCHETYPE = EncGen.ENEMY_CM_HERO_ARCHETYPE_GEN;
export const CREEP_PROMOTION_RULES = EncGen.CREEP_PROMOTION_RULES_GEN;
export const ELITE_PROMOTION_RULES = EncGen.ELITE_PROMOTION_RULES_GEN;
export const EDICT_ROLL_RULES = EncGen.EDICT_ROLL_RULES_GEN;

export type EdictId = EdictIdGen;
export type EdictSpec = EdictSpecGen;

export {
    type ActBossEncounterSpecGen,
    type ActBossRecoverySpec,
    type ActScalingSpecGen,
    type ActTierGen,
    type BossCombatRulesSpecGen,
    type BossEncounterSpec,
    type CommanderMeta,
    type EdictIdGen,
    type EdictSpecGen,
    type EnemyCmArchetypeBuildSpecGen,
    type EnemyCmArchetypeIdGen,
    type EnemyCreepSpec,
    type EnemyStatProfileIdGen,
    type EnemyStatProfileSpecGen,
    type HeroEncounterTierNumber,
    type HeroEncounterTierSpecGen,
    type MirageRulesSpecGen,
};

export const COMMANDER_BY_UID: Record<string, CommanderMeta> = {};
for (let i = 0; i < CmdGen.COMMANDERS.length; i++) {
    const cm = CmdGen.COMMANDERS[i];
    if (cm.uid !== "") {
        COMMANDER_BY_UID[cm.uid] = cm;
        COMMANDER_BY_UID[cm.uid.toLowerCase()] = cm;
    }
    COMMANDER_BY_UID[cm.commanderId] = cm;
    COMMANDER_BY_UID[cm.heroNpc] = cm;
}

export const EDICT_IDS: readonly EdictId[] = (() => {
    const out: EdictId[] = [];
    for (const [id, spec] of pairs(EncGen.EDICT_SPECS_GEN)) {
        if (id !== "NONE" && spec !== undefined && spec.enabled !== false) {
            out.push(id as EdictId);
        }
    }
    out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return out;
})();

export function resolveHeroEncounterTierSpec(tier: number): HeroEncounterTierSpecGen {
    const clamped = math.max(1, math.min(6, math.floor(tier))) as HeroEncounterTierNumber;
    return EncGen.HERO_ENCOUNTER_TIERS_GEN[clamped];
}

export function getEnemyCmArchetypeBuild(cmUid: string): EnemyCmArchetypeBuildSpecGen | undefined {
    const archId = EncGen.ENEMY_CM_HERO_ARCHETYPE_GEN[cmUid];
    if (archId === undefined) return undefined;
    return EncGen.ENEMY_CM_ARCHETYPE_BUILDS_GEN[archId];
}

export function resolveActTierForAct(act: number): ActTierGen {
    const clamped = math.max(1, math.min(5, math.floor(act)));
    if (clamped === 1) return "ACT_1";
    if (clamped === 2) return "ACT_2";
    if (clamped === 3) return "ACT_3";
    if (clamped === 4) return "ACT_4";
    return "ACT_5";
}
