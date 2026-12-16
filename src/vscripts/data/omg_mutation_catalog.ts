/**
 * Thin server wrapper over `shared/omg_mutation_shared.ts` binding server `OMG_ABILITY_MAP`
 * and `GENERATED_HERO_BIRTH_ABILITY_META` metadata (`0` C++ globals).
 */

import { UNIT_ABILITY_SPECS, UNIT_LOADOUTS } from "units/data/ability_specs";
import {
    GENERATED_ABILITY_PROJ_SPECS,
    GENERATED_COMPANION_TO_PARENT_MAP,
    GENERATED_HERO_BIRTH_ABILITY_META,
    GENERATED_PARENT_TO_COMPANIONS_MAP,
    GENERATED_TOP_LEVEL_ABILITY_DAMAGE_SET,
    type GeneratedAbilityProjSpec,
    type HeroBirthAbilityMetaSpec,
} from "./hero_birth_generated";
import { OMG_ABILITY_MAP } from "./omg_catalog";
import { OVERHAUL_TARGET_TO_RUNTIME_AB_GEN } from "./overhauls_generated";
import {
    ABILITY_MUTATOR_SPECS,
    ALL_MUTATOR_INDICES,
    ENEMY_HERO_MUTATOR_IDXS_GEN,
    BOSS_MUTATOR_IDXS_GEN,
    COMMANDER_MUTATOR_IDXS_GEN,
    ENEMY_CHAMPION_MUTATOR_IDXS_GEN,
    MUTATION_SLOT_DRIVER_MODIFIER,
    MUTATOR_POOL_BY_IDX_GEN,
    MUTATOR_POOL_CONFIG_GEN,
    OT_ABILITY_MUTATOR_BY_ID,
    OT_ABILITY_MUTATOR_BY_IDX,
    OT_ABILITY_MUTATOR_SPECS,
    OT_COMPAT_ACT_ANY,
    OT_COMPAT_ACT_OFFENSIVE,
    OtCompatTag,
    formatMutatorCode,
    getAbilityMutatorSpecById,
    getAbilityMutatorSpecByIndex,
    getBossPoolMutatorSpecs,
    getCompatibleMutatorSpecs,
    getMutatorRollWeight,
    isAbilityCompatibleWithMutator,
    isMutatorAllowedInPool,
    isMutatorCompatible,
    parseMutationVariantId,
    parseMutatorCode,
    resolveAbilityMutatorSpec,
    resolveMutationVariantSpec,
    type MutatorPoolConfigGen,
    type MutatorPoolEntryGen,
    type OmgAbilityMutatorSpec,
    type OmgMutationVariantSpec,
    type OmgMutatorId,
    type OmgMutatorIndex,
    type OmgMutatorPoolTarget,
    type OmgMutatorSpec,
    type OtAbilityMutatorSpec,
    type ParsedMutationVariantId,
} from "../shared/omg_mutation_shared";

export {
    ABILITY_MUTATOR_SPECS,
    ALL_MUTATOR_INDICES,
    ENEMY_HERO_MUTATOR_IDXS_GEN,
    BOSS_MUTATOR_IDXS_GEN,
    COMMANDER_MUTATOR_IDXS_GEN,
    ENEMY_CHAMPION_MUTATOR_IDXS_GEN,
    GENERATED_ABILITY_PROJ_SPECS,
    GENERATED_COMPANION_TO_PARENT_MAP,
    GENERATED_PARENT_TO_COMPANIONS_MAP,
    GENERATED_TOP_LEVEL_ABILITY_DAMAGE_SET,
    MUTATION_SLOT_DRIVER_MODIFIER,
    MUTATOR_POOL_BY_IDX_GEN,
    MUTATOR_POOL_CONFIG_GEN,
    OT_ABILITY_MUTATOR_BY_ID,
    OT_ABILITY_MUTATOR_BY_IDX,
    OT_ABILITY_MUTATOR_SPECS,
    OT_COMPAT_ACT_ANY,
    OT_COMPAT_ACT_OFFENSIVE,
    OtCompatTag,
    formatMutatorCode,
    getAbilityMutatorSpecById,
    getAbilityMutatorSpecByIndex,
    getBossPoolMutatorSpecs,
    getCompatibleMutatorSpecs,
    getMutatorRollWeight,
    isAbilityCompatibleWithMutator,
    isMutatorAllowedInPool,
    isMutatorCompatible,
    parseMutationVariantId,
    parseMutatorCode,
    resolveAbilityMutatorSpec,
    resolveMutationVariantSpec,
    type GeneratedAbilityProjSpec,
    type MutatorPoolConfigGen,
    type MutatorPoolEntryGen,
    type OmgAbilityMutatorSpec,
    type OmgMutationVariantSpec,
    type OmgMutatorId,
    type OmgMutatorIndex,
    type OmgMutatorPoolTarget,
    type OmgMutatorSpec,
    type OtAbilityMutatorSpec,
    type ParsedMutationVariantId,
};

const variantByIdCache: Record<string, OmgMutationVariantSpec | undefined> = {};
const compatMutatorsByAbCache: Record<string, readonly OtAbilityMutatorSpec[] | undefined> = {};
const unitAbilityCompatMaskCache: Record<string, number | undefined> = {};

export function resolveBaseAbilityMeta(baseAbilityName: string): {
    cnName: string;
    category: OmgSlotCategory;
    isPassive: boolean;
    compatMask: number;
} {
    const rtName = OVERHAUL_TARGET_TO_RUNTIME_AB_GEN[baseAbilityName] ?? baseAbilityName;
    const rtMeta: HeroBirthAbilityMetaSpec | undefined =
        rtName !== baseAbilityName ? GENERATED_HERO_BIRTH_ABILITY_META[rtName] : undefined;
    const omgSpec = OMG_ABILITY_MAP[baseAbilityName];
    const birthMeta: HeroBirthAbilityMetaSpec | undefined = GENERATED_HERO_BIRTH_ABILITY_META[baseAbilityName];
    if (omgSpec !== undefined) {
        return {
            cnName: rtMeta?.cnName ?? omgSpec.label,
            category: rtMeta?.category ?? omgSpec.category,
            isPassive: rtMeta !== undefined ? (rtMeta.isPassive && rtMeta.isActiveInnate !== true) : (omgSpec.isPassive && omgSpec.isActiveInnate !== true),
            compatMask: rtMeta?.compatMask ?? omgSpec.compatMask ?? birthMeta?.compatMask ?? 0,
        };
    }
    if (birthMeta !== undefined) {
        return {
            cnName: rtMeta?.cnName ?? birthMeta.cnName,
            category: rtMeta?.category ?? birthMeta.category,
            isPassive: rtMeta !== undefined ? (rtMeta.isPassive && rtMeta.isActiveInnate !== true) : (birthMeta.isPassive && birthMeta.isActiveInnate !== true),
            compatMask: rtMeta?.compatMask ?? birthMeta.compatMask,
        };
    }
    if (rtMeta !== undefined) {
        return {
            cnName: rtMeta.cnName,
            category: rtMeta.category,
            isPassive: rtMeta.isPassive && rtMeta.isActiveInnate !== true,
            compatMask: rtMeta.compatMask,
        };
    }
    return {
        cnName: baseAbilityName,
        category: "BASIC",
        isPassive: false,
        compatMask: 0,
    };
}

export function getAbilityCompatMask(baseAbilityName: string): number {
    const cached = unitAbilityCompatMaskCache[baseAbilityName];
    if (cached !== undefined) return cached;
    const spell = UNIT_ABILITY_SPECS[baseAbilityName];
    if (spell === undefined) return resolveBaseAbilityMeta(baseAbilityName).compatMask;
    const t = OtCompatTag;
    let mask = spell.cast === "UNIT_TARGET" ? t.ACT_UNIT_ENEMY
        : spell.cast === "POINT" ? t.ACT_POINT_AOE : spell.cast === "NO_TARGET" ? t.ACT_NOTGT_OFF : 0;
    if (mask !== 0) {
        if (spell.dmg !== "NONE") mask |= t.HAS_DAMAGE;
        const v = spell.vals;
        if ((v.radius ?? 0) > 0) mask |= t.HAS_AOE_ZONE;
        if (
            (v.dps ?? 0) > 0 ||
            (v.damage_per_second ?? 0) > 0 ||
            (v.ground_dps ?? 0) > 0 ||
            (v.dot_dps ?? 0) > 0 ||
            (v.pool_dps ?? 0) > 0 ||
            (v.root_dps ?? 0) > 0 ||
            (v.siphon_dps ?? 0) > 0 ||
            (v.pulse_dps ?? 0) > 0
        ) {
            mask |= t.HAS_DOT_PERIODIC;
        }
        if (
            spell.cast === "POINT" ||
            spell.cast === "UNIT_TARGET" ||
            (spell.cast === "NO_TARGET" &&
                spell.tpl !== "active_brawl_empower_transform" &&
                spell.tpl !== "custom_blood_mana_pact" &&
                spell.tpl !== "custom_wraith_soul_ascension")
        ) {
            mask |= t.HAS_CAST_POINT;
        }
        if ((v.channel_time ?? 0) > 0 || (v.channel_dur ?? 0) > 0 || (v.channel_sec ?? 0) > 0) {
            mask |= t.CHANNELLED;
        }
        if (
            (spell.tpl === "active_dash_hook_ambush" && (v.mode ?? 1) === 1) ||
            spell.tpl === "custom_olden_fae_silence_bubble" ||
            spell.tpl === "custom_olden_abyssal_swap" ||
            (v.blink_range ?? 0) > 0
        ) {
            mask |= t.MOBILITY_DASH;
        }
    }
    unitAbilityCompatMaskCache[baseAbilityName] = mask;
    return mask;
}

export function getCompatibleMutatorsForAbility(
    abilityName: string,
    poolTarget: OmgMutatorPoolTarget = "ENEMY_HERO",
): readonly OmgAbilityMutatorSpec[] {
    const cacheKey = poolTarget === "ENEMY_HERO" ? abilityName : `${poolTarget}:${abilityName}`;
    const cached = compatMutatorsByAbCache[cacheKey];
    if (cached !== undefined) {
        return cached;
    }
    const mask = getAbilityCompatMask(abilityName);
    const list = getCompatibleMutatorSpecs(mask, poolTarget, abilityName);
    compatMutatorsByAbCache[cacheKey] = list;
    return list;
}

/** The preview and the live spawn share the roster's visible kit and a seed.
 * A family must have a home on at least one of the leader's own spells. */
export function rollBossEncounterMutator(
    rngNextFloat: () => number,
    fixedIdx?: number,
    bossNpc?: string,
): OmgMutatorIndex | 0 {
    const spells = bossNpc ? UNIT_LOADOUTS[bossNpc] : undefined;
    const available = getBossPoolMutatorSpecs();
    const pool = spells && spells.length > 0
        ? available.filter(rule => spells.some(name => isMutatorCompatible(getAbilityCompatMask(name), rule, name)))
        : available;
    if (pool.length === 0) return 0;
    if (fixedIdx !== undefined && fixedIdx > 0) {
        const fixed = pool.find(rule => rule.idx === fixedIdx);
        if (fixed) return fixed.idx;
    }
    let totalW = 0;
    for (let i = 0; i < pool.length; i++) {
        const w = MUTATOR_POOL_BY_IDX_GEN[pool[i].idx]?.weightMult ?? 1.0;
        if (w > 0) {
            totalW += w;
        }
    }
    if (totalW <= 0) {
        return pool[0].idx;
    }
    let roll = rngNextFloat() * totalW;
    for (let i = 0; i < pool.length; i++) {
        const sp = pool[i];
        const w = MUTATOR_POOL_BY_IDX_GEN[sp.idx]?.weightMult ?? 1.0;
        if (w > 0) {
            roll -= w;
            if (roll <= 0) {
                return sp.idx;
            }
        }
    }
    return pool[pool.length - 1].idx;
}

export function resolveMutationVariantById(variantId: string | undefined): OmgMutationVariantSpec | undefined {
    if (!variantId) return undefined;
    const hit = variantByIdCache[variantId];
    if (hit !== undefined) return hit;

    const colon = variantId.indexOf(":");
    if (colon <= 0) return undefined;
    const baseAbilityName = variantId.slice(0, colon);

    const meta = resolveBaseAbilityMeta(baseAbilityName);
    const resolved = resolveMutationVariantSpec(
        baseAbilityName,
        meta.cnName,
        meta.compatMask,
        variantId,
    );
    if (resolved !== undefined) {
        variantByIdCache[variantId] = resolved;
        variantByIdCache[resolved.variantId] = resolved;
    }
    return resolved;
}

export function getMutationVariantById(variantId: string | undefined): OmgMutationVariantSpec | undefined {
    return resolveMutationVariantById(variantId);
}
