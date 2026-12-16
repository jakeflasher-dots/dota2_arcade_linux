/** Shared spell transformations. The server and HUD use the same identifiers and text. */
import { canTransferDebuff, canTransferMarks } from "./mutator_sources";
import { GENERATED_COMPANION_TO_PARENT_MAP } from "./ability_amounts_generated";
import {
    ENEMY_HERO_MUTATOR_IDXS_GEN, BOSS_MUTATOR_IDXS_GEN, COMMANDER_MUTATOR_IDXS_GEN,
    ENEMY_CHAMPION_MUTATOR_IDXS_GEN, MUTATOR_PAIR_EFFECT_BY_IDX, MUTATOR_PARTNER_BY_IDX,
    MUTATOR_POOL_BY_IDX_GEN, MUTATOR_POOL_CONFIG_GEN, MUTATOR_SAVANT_GLOW_INDICES,
    type MutatorPoolConfigGen, type MutatorPoolEntryGen,
} from "./ability_mutator_pools_generated";

export {
    ENEMY_HERO_MUTATOR_IDXS_GEN, BOSS_MUTATOR_IDXS_GEN, COMMANDER_MUTATOR_IDXS_GEN,
    ENEMY_CHAMPION_MUTATOR_IDXS_GEN, MUTATOR_PAIR_EFFECT_BY_IDX, MUTATOR_PARTNER_BY_IDX,
    MUTATOR_POOL_BY_IDX_GEN, MUTATOR_POOL_CONFIG_GEN, MUTATOR_SAVANT_GLOW_INDICES,
    type MutatorPoolConfigGen, type MutatorPoolEntryGen,
};
export type OmgMutatorPoolTarget = "COMMANDER" | "ENEMY_HERO" | "ENEMY_CHAMPION" | "BOSS";
export const ALL_MUTATOR_INDICES = [
    2, 3, 4, 7, 13, 14, 15, 16, 17, 18, 20, 21, 22, 23, 24, 26, 28, 29, 30, 31, 32, 33, 34, 35, 36,
] as const;
export type OmgMutatorIndex = typeof ALL_MUTATOR_INDICES[number];
export type OmgMutatorId = "" | "M02" | "M03" | "M04" | "M07" | `M${Exclude<OmgMutatorIndex, 2 | 3 | 4 | 7>}`;

export const OtCompatTag = {
    ACT_UNIT_ENEMY: 1 << 0,
    ACT_UNIT_ALLY: 1 << 1,
    ACT_POINT_AOE: 1 << 2,
    ACT_VECTOR: 1 << 3,
    ACT_NOTGT_OFF: 1 << 4,
    ACT_NOTGT_BUFF: 1 << 5,
    CHANNELLED: 1 << 6,
    TOGGLE: 1 << 7,
    ATTACK_ORB: 1 << 8,
    PASSIVE_PROC: 1 << 9,
    PASSIVE_AURA_STAT: 1 << 10,
    SUMMON_UNIT: 1 << 11,
    MOBILITY_DASH: 1 << 12,
    HAS_COOLDOWN_2S: 1 << 13,
    HAS_CHARGES: 1 << 14,
    HAS_DAMAGE: 1 << 15,
    HAS_DEBUFF_CC: 1 << 16,
    HAS_DOT_PERIODIC: 1 << 17,
    HAS_HEAL_SHIELD: 1 << 18,
    HAS_PROJ_SPEED: 1 << 19,
    HAS_RNG_CHANCE: 1 << 20,
    HAS_AOE_ZONE: 1 << 21,
    HAS_MANA_COST: 1 << 22,
    BAN_REPLAY_CLONE: 1 << 23,
    HAS_CAST_POINT: 1 << 24,
    HAS_PULL_RADIUS: 1 << 25,
    INNATE: 1 << 26,
} as const;
export type OtCompatTag = number;

export const OT_COMPAT_ACT_ANY =
    OtCompatTag.ACT_UNIT_ENEMY |
    OtCompatTag.ACT_UNIT_ALLY |
    OtCompatTag.ACT_POINT_AOE |
    OtCompatTag.ACT_VECTOR |
    OtCompatTag.ACT_NOTGT_OFF |
    OtCompatTag.ACT_NOTGT_BUFF;

export const OT_COMPAT_ACT_OFFENSIVE =
    OtCompatTag.ACT_UNIT_ENEMY |
    OtCompatTag.ACT_POINT_AOE |
    OtCompatTag.ACT_VECTOR |
    OtCompatTag.ACT_NOTGT_OFF;

export const MUTATION_SLOT_DRIVER_MODIFIER = "modifier_ot_mutator_slot_driver";
/** Each pair requires two different spells belonging to the same caster. */
export const MUTATOR_PARTNER: Readonly<Record<number, OmgMutatorIndex | undefined>> =
    MUTATOR_PARTNER_BY_IDX as Readonly<Record<number, OmgMutatorIndex | undefined>>;
export function pairedIndex(a: number, b: number): number {
    return MUTATOR_PARTNER[a] === b ? a : MUTATOR_PARTNER[b] === a ? b : 0;
}

export interface OtAbilityMutatorSpec {
    readonly idx: OmgMutatorIndex;
    readonly id: OmgMutatorId;
    readonly titleCn: string;
    readonly badgeCn: string;
    readonly familyCn: string;
    readonly summaryCn: string;
    readonly descCn: string;
    readonly reqAll: number;
    readonly reqAny: number;
    readonly forbid: number;
    readonly affinityMask: number;
    readonly affinityWeightMult: number;
}

export type OmgAbilityMutatorSpec = OtAbilityMutatorSpec;
export type OmgMutatorSpec = OtAbilityMutatorSpec;
export interface ParsedMutationVariantId {
    baseAbilityName: string;
    mutatorId: OmgMutatorId;
    mutatorIdx: OmgMutatorIndex;
}
export interface OmgMutationVariantSpec extends ParsedMutationVariantId {
    variantId: string;
    familyCn: string;
    badgeCn: string;
    labelCn: string;
    summaryCn: string;
    descCn: string;
    customModifierName: string;
}

export const OT_ABILITY_MUTATOR_SPECS: OtAbilityMutatorSpec[] = [];
export const ABILITY_MUTATOR_SPECS: readonly OtAbilityMutatorSpec[] = OT_ABILITY_MUTATOR_SPECS;
export const OT_ABILITY_MUTATOR_BY_IDX: Record<number, OtAbilityMutatorSpec | undefined> = {};
export const OT_ABILITY_MUTATOR_BY_ID: Record<string, OtAbilityMutatorSpec | undefined> = {};

type MutatorPoolEntryWithText = MutatorPoolEntryGen & {
    readonly titleCn?: string;
    readonly badgeCn?: string;
    readonly summaryCn?: string;
    readonly descCn?: string;
};

function register(
    idx: OmgMutatorIndex,
    reqAll: number, reqAny: number, forbid: number, affinityMask: number,
): void {
    const pool = MUTATOR_POOL_BY_IDX_GEN[idx]! as MutatorPoolEntryWithText;
    const titleCn = pool.titleCn ?? pool.code;
    const badgeCn = pool.badgeCn ?? pool.code;
    const summaryCn = pool.summaryCn ?? "";
    const descCn = pool.descCn ?? "";
    const spec: OtAbilityMutatorSpec = {
        idx, id: pool.code as OmgMutatorId, titleCn, badgeCn, familyCn: titleCn, summaryCn, descCn,
        reqAll, reqAny, forbid, affinityMask, affinityWeightMult: pool.affinityWeightMult,
    };
    OT_ABILITY_MUTATOR_SPECS.push(spec);
    OT_ABILITY_MUTATOR_BY_IDX[idx] = spec;
    OT_ABILITY_MUTATOR_BY_ID[spec.id] = spec;
}

const T = OtCompatTag;
const ACTIVE = OT_COMPAT_ACT_ANY;
const AIM = T.ACT_UNIT_ENEMY | T.ACT_POINT_AOE | T.ACT_VECTOR;
const PASSIVE = T.PASSIVE_AURA_STAT | T.PASSIVE_PROC;
const CAST = PASSIVE | T.TOGGLE | T.ATTACK_ORB;
const REPLAY = CAST | T.BAN_REPLAY_CLONE | T.SUMMON_UNIT | T.MOBILITY_DASH;
const HIT = T.HAS_DAMAGE;
const CONTROL = T.HAS_DEBUFF_CC;
const AREA = T.HAS_AOE_ZONE;
const DOT = T.HAS_DOT_PERIODIC;

register(2, T.HAS_COOLDOWN_2S, ACTIVE, CAST | T.BAN_REPLAY_CLONE | T.CHANNELLED, AIM);
register(3, HIT, AIM, REPLAY | T.CHANNELLED | DOT | T.ACT_VECTOR, T.HAS_PROJ_SPEED);
register(4, T.CHANNELLED, AIM, REPLAY | T.ACT_VECTOR, T.ACT_POINT_AOE);
register(7, 0, AIM, CAST | T.CHANNELLED | T.MOBILITY_DASH, T.ACT_POINT_AOE);
register(13, T.HAS_COOLDOWN_2S, AIM, REPLAY | T.CHANNELLED | T.ACT_VECTOR, T.ACT_UNIT_ENEMY);
register(14, HIT, ACTIVE, CAST | T.SUMMON_UNIT, AREA);
register(15, T.HAS_COOLDOWN_2S, AIM, REPLAY | T.CHANNELLED | T.ACT_VECTOR, CONTROL);
register(16, HIT, ACTIVE, CAST | T.SUMMON_UNIT, AREA);
register(17, HIT, ACTIVE, CAST | T.SUMMON_UNIT, DOT);
register(18, T.HAS_PULL_RADIUS, T.ACT_POINT_AOE | T.ACT_NOTGT_OFF, CAST | T.SUMMON_UNIT, AREA);
register(20, DOT | HIT, ACTIVE | T.TOGGLE, PASSIVE | T.SUMMON_UNIT, DOT);
register(21, 0, CONTROL | DOT, CAST | T.SUMMON_UNIT, CONTROL);
register(22, 0, AIM, REPLAY | T.CHANNELLED | T.ACT_VECTOR, T.ACT_POINT_AOE);
register(23, 0, AIM | T.ACT_NOTGT_OFF, REPLAY | T.CHANNELLED | T.ACT_VECTOR, T.ACT_POINT_AOE);
register(24, HIT, ACTIVE, CAST | T.SUMMON_UNIT, AREA);
register(26, HIT, ACTIVE, CAST | T.SUMMON_UNIT, CONTROL);
register(28, HIT, ACTIVE | T.ATTACK_ORB | T.TOGGLE, PASSIVE | T.SUMMON_UNIT, DOT);
register(29, HIT, ACTIVE | T.ATTACK_ORB, PASSIVE | T.SUMMON_UNIT, T.ACT_UNIT_ENEMY);
register(30, HIT, ACTIVE | T.ATTACK_ORB | T.TOGGLE, PASSIVE | T.SUMMON_UNIT, DOT);
register(31, 0, ACTIVE, CAST, T.ACT_UNIT_ALLY | T.ACT_NOTGT_BUFF);
register(32, 0, ACTIVE, CAST, T.CHANNELLED);
register(33, 0, AIM, CAST, CONTROL | T.ACT_POINT_AOE);
register(34, T.MOBILITY_DASH, ACTIVE, CAST | T.CHANNELLED, T.MOBILITY_DASH);

// These listeners use the owner's events. A passive has no cast event of its own.
register(35, 0, T.INNATE | PASSIVE | T.ATTACK_ORB | T.TOGGLE, 0, T.PASSIVE_PROC | T.ATTACK_ORB);
register(36, 0, T.INNATE | PASSIVE | T.ATTACK_ORB | T.TOGGLE, 0, T.PASSIVE_AURA_STAT);

export function getAbilityMutatorSpecByIndex(idx: number): OtAbilityMutatorSpec | undefined {
    return OT_ABILITY_MUTATOR_BY_IDX[idx];
}

export function getAbilityMutatorSpecById(code: string | undefined): OtAbilityMutatorSpec | undefined {
    return code && code.length === 3 && code.charAt(0) === "M" ? OT_ABILITY_MUTATOR_BY_ID[code] : undefined;
}
export const resolveAbilityMutatorSpec = getAbilityMutatorSpecById;

export function formatMutatorCode(idx: number): OmgMutatorId {
    return OT_ABILITY_MUTATOR_BY_IDX[idx]?.id ?? "";
}
export function parseMutatorCode(code: string | undefined): { idx: OmgMutatorIndex; mutatorId: OmgMutatorId } | undefined {
    const spec = getAbilityMutatorSpecById(code);
    return spec === undefined ? undefined : { idx: spec.idx, mutatorId: spec.id };
}

export function parseMutationVariantId(variantId: string | undefined): ParsedMutationVariantId | undefined {
    if (!variantId) return undefined;
    const colon = variantId.indexOf(":");
    if (colon <= 0) return undefined;
    const spec = getAbilityMutatorSpecById(variantId.slice(colon + 1));
    if (spec === undefined) return undefined;
    return { baseAbilityName: variantId.slice(0, colon), mutatorId: spec.id, mutatorIdx: spec.idx };
}

export function isMutatorAllowedInPool(idx: number, poolTarget: OmgMutatorPoolTarget): boolean {
    const entry = MUTATOR_POOL_BY_IDX_GEN[idx];
    if (entry === undefined) {
        return false;
    }
    if (poolTarget === "COMMANDER") {
        return entry.allowCommander === true;
    }
    if (poolTarget === "BOSS") {
        return entry.allowBoss === true;
    }
    if (poolTarget === "ENEMY_CHAMPION") {
        return entry.allowEnemyChampion === true;
    }
    return entry.allowEnemyHero === true;
}

let cachedBossPoolSpecs: readonly OtAbilityMutatorSpec[] | undefined;

export function getBossPoolMutatorSpecs(): readonly OmgAbilityMutatorSpec[] {
    if (cachedBossPoolSpecs !== undefined) {
        return cachedBossPoolSpecs;
    }
    const out: OtAbilityMutatorSpec[] = [];
    for (let i = 0; i < OT_ABILITY_MUTATOR_SPECS.length; i++) {
        const sp = OT_ABILITY_MUTATOR_SPECS[i];
        if (sp !== undefined && MUTATOR_POOL_BY_IDX_GEN[sp.idx]?.allowBoss === true) {
            out.push(sp);
        }
    }
    cachedBossPoolSpecs = out;
    return out;
}

/** Exclude transformations that duplicate the attached spell's own authored behavior. */
const NATIVE_CONFLICT: Readonly<Record<string, number | undefined>> = {
    dark_seer_vacuum: 18, magnataur_reverse_polarity: 18, enigma_black_hole: 18,
    lina_laguna_blade: 3, mars_gods_rebuke: 14, ember_spirit_sleight_of_fist: 14,
    monkey_king_boundless_strike: 14, templar_assassin_refraction: 32, oracle_fortunes_end: 31,
};

export function isMutatorCompatible(mask: number, spec: OtAbilityMutatorSpec, base = ""): boolean {
    const name = base.startsWith("ot_") ? base.slice(3) : base;
    if (mask === 0 || NATIVE_CONFLICT[name] === spec.idx) return false;
    if (spec.idx === 21) return canTransferDebuff(base);
    if (spec.idx === 30) return canTransferMarks(base);
    if (spec.idx === 32 && (mask & (T.CHANNELLED | T.HAS_CAST_POINT)) === 0) return false;
    if (spec.idx === 3 && (mask & T.HAS_PROJ_SPEED) === 0 && name !== "lina_dragon_slave") return false;
    if ((spec.idx === 13 || spec.idx === 15) && (mask & (HIT | CONTROL)) === 0) return false;
    return (mask & spec.reqAll) === spec.reqAll &&
        (spec.reqAny === 0 || (mask & spec.reqAny) !== 0) && (mask & spec.forbid) === 0;
}
export const isAbilityCompatibleWithMutator = isMutatorCompatible;

export function getCompatibleMutatorSpecs(
    compatMask: number, poolTarget: OmgMutatorPoolTarget = "ENEMY_HERO", base = "",
): readonly OmgAbilityMutatorSpec[] {
    const out: OtAbilityMutatorSpec[] = [];
    for (const spec of OT_ABILITY_MUTATOR_SPECS) {
        if (isMutatorAllowedInPool(spec.idx, poolTarget) && isMutatorCompatible(compatMask, spec, base)) out.push(spec);
    }
    return out;
}

export function getMutatorRollWeight(mask: number, spec: OtAbilityMutatorSpec): number {
    const weight = MUTATOR_POOL_BY_IDX_GEN[spec.idx]?.weightMult ?? 1;
    return (mask & spec.affinityMask) !== 0 ? weight * spec.affinityWeightMult : weight;
}

export function resolveMutationVariantSpec(
    baseAbilityName: string, cnName: string, compatMask: number, variantId: string,
): OmgMutationVariantSpec | undefined {
    const parsed = parseMutationVariantId(variantId);
    if (!parsed || parsed.baseAbilityName !== baseAbilityName) return undefined;
    const spec = OT_ABILITY_MUTATOR_BY_IDX[parsed.mutatorIdx];
    if (!spec || !isMutatorCompatible(compatMask, spec, baseAbilityName)) return undefined;
    return {
        ...parsed, variantId, familyCn: spec.titleCn, badgeCn: spec.badgeCn,
        labelCn: `${cnName} · ${spec.titleCn}`, summaryCn: spec.summaryCn, descCn: spec.descCn,
        customModifierName: MUTATION_SLOT_DRIVER_MODIFIER,
    };
}

export function resolveSharedCanonicalAbilityRoot(abilityName: string): string {
    if (abilityName === "") return "";
    let norm = abilityName;
    if (
        norm.indexOf("ot_") === 0 &&
        norm.indexOf("ot_innate_") !== 0 &&
        norm.indexOf("ot_u_") !== 0 &&
        norm.indexOf("ot_talent_") !== 0 &&
        norm.indexOf("ot_keystone_") !== 0
    ) {
        const mapped = GENERATED_COMPANION_TO_PARENT_MAP[norm];
        if (mapped !== undefined) {
            norm = mapped;
        } else {
            norm = norm.slice(3);
        }
    }
    if (norm.length > 3 && norm.slice(-3) === "_ad") {
        norm = norm.slice(0, -3);
    }
    return GENERATED_COMPANION_TO_PARENT_MAP[norm] ?? norm;
}

export function doesSharedAbilityMatchBound(boundAbilityName: string, candidateAbilityName: string): boolean {
    if (boundAbilityName === "" || candidateAbilityName === "") return false;
    if (boundAbilityName === candidateAbilityName) return true;
    return resolveSharedCanonicalAbilityRoot(boundAbilityName) === resolveSharedCanonicalAbilityRoot(candidateAbilityName);
}
