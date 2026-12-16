/**
 * Zero-polling event-driven temporary-attribute ledger and lazy Spell Amp / Item Potency
 * curve delta evaluator (`src/vscripts/core/temp_attr_ledger.ts`).
 *
 * Keeps temporary combat attributes strictly separated from invested `scalingStr/Agi/Int`
 * and permanent `buildRevision`. Every top-level import is `@both`-safe and all runtime
 * entrypoints guard with `IsServer()`.
 */

import { modifier_ot_temp_attr_scaling } from "../modifiers/ot_core_stat_modifiers";
import {
    TEMP_ATTR_SCALING_GEN,
    computeHeroCurveInput,
    evalAttrItemPotencyPct,
    evalAttrSpellAmpPct,
} from "../shared/attr_damage_scaling_shared";
import {
    UnitFlag,
    UnitFlag2,
    UnitStateSoA as S,
    hasUnitFlag,
    hasUnitFlag2,
    uEntIdx,
} from "./unit_state_soa";

export type LiveSpellAmpInvalidator = (idx: number) => void;

const gInvalidator = globalThis as unknown as {
    __otInvalidateLiveSpellAmp?: LiveSpellAmpInvalidator;
};

export function registerLiveSpellAmpInvalidator(fn: LiveSpellAmpInvalidator | undefined): void {
    if (!IsServer()) return;
    gInvalidator.__otInvalidateLiveSpellAmp = fn;
}

function invalidateLiveSpellAmp(idx: number): void {
    const fn = gInvalidator.__otInvalidateLiveSpellAmp;
    if (fn !== undefined) {
        fn(idx);
    }
}

/**
 * Matches `attribute_bonus_ledger.ts` eligibility:
 * - `2`: GOODGUYS real non-illusion non-Spirit-Bear hero (Commander) -> Spell Amp + Item Potency
 * - `1`: Mirage clone (`UnitFlag2.MIRAGE_CLONE`) -> Item Potency only (`ampDelta = 0`)
 * - `0`: Spirit Bear, illusions, creeps, other BADGUYS -> `0` for both
 */
function resolveTempCurveEligibility(unit: CDOTA_BaseNPC, idx: number): 0 | 1 | 2 {
    if (hasUnitFlag2(idx, UnitFlag2.SPIRIT_BEAR) || hasUnitFlag(idx, UnitFlag.OMG_PROXY)) return 0;
    if (hasUnitFlag2(idx, UnitFlag2.MIRAGE_CLONE)) return 1;
    if (
        hasUnitFlag(idx, UnitFlag.IS_COMMANDER) &&
        unit.GetTeamNumber() === DotaTeam.GOODGUYS &&
        typeof unit.IsRealHero === "function" &&
        unit.IsRealHero() &&
        !unit.IsIllusion()
    ) {
        const hero = unit as CDOTA_BaseNPC_Hero & { IsClone?: () => boolean; IsTempestDouble?: () => boolean };
        if (
            (typeof hero.IsClone === "function" && hero.IsClone()) ||
            (typeof hero.IsTempestDouble === "function" && hero.IsTempestDouble())
        ) {
            return 0;
        }
        return 2;
    }
    return 0;
}

function evaluateTempDeltasIfNeeded(unit: CDOTA_BaseNPC, idx: number): void {
    const bRev = S.buildRevision[idx] ?? 0;
    const cRev = S.combatRevision[idx] ?? 0;
    if (S.tempEvalBuildRev[idx] === bRev && S.tempEvalCombatRev[idx] === cRev) {
        return;
    }
    S.tempEvalBuildRev[idx] = bRev;
    S.tempEvalCombatRev[idx] = cRev;

    const elig = resolveTempCurveEligibility(unit, idx);
    if (elig === 0) {
        S.tempAttrSpellAmpDeltaFrac[idx] = 0;
        S.tempAttrItemPotencyDeltaFrac[idx] = 0;
        return;
    }

    const rawTS = S.tempStr[idx] ?? 0;
    const rawTA = S.tempAgi[idx] ?? 0;
    const rawTI = S.tempInt[idx] ?? 0;
    const cfg = TEMP_ATTR_SCALING_GEN;
    const tS = cfg.clampNegativeToZero ? math.max(0, rawTS) : rawTS;
    const tA = cfg.clampNegativeToZero ? math.max(0, rawTA) : rawTA;
    const tI = cfg.clampNegativeToZero ? math.max(0, rawTI) : rawTI;

    if (tS === 0 && tA === 0 && tI === 0) {
        S.tempAttrSpellAmpDeltaFrac[idx] = 0;
        S.tempAttrItemPotencyDeltaFrac[idx] = 0;
        return;
    }

    const hero = unit as CDOTA_BaseNPC_Hero;
    const primary = typeof hero.GetPrimaryAttribute === "function" ? (hero.GetPrimaryAttribute() as number) : -1;
    if (primary < 0 || primary > 3) {
        S.tempAttrSpellAmpDeltaFrac[idx] = 0;
        S.tempAttrItemPotencyDeltaFrac[idx] = 0;
        return;
    }

    const pS = S.scalingStr[idx] ?? 0;
    const pA = S.scalingAgi[idx] ?? 0;
    const pI = S.scalingInt[idx] ?? 0;

    let ampDelta = 0;
    const wAmp = cfg.spellAmpWeight;
    if (elig === 2 && wAmp !== 0) {
        const combAmpInput = computeHeroCurveInput(
            primary,
            math.max(0, pS + wAmp * tS),
            math.max(0, pA + wAmp * tA),
            math.max(0, pI + wAmp * tI),
        );
        const ampPct = math.floor(evalAttrSpellAmpPct(combAmpInput) * 10 + 0.5) / 10;
        const permAmpFrac = S.attrSpellAmpFrac[idx] ?? 0;
        ampDelta = ampPct / 100 - permAmpFrac;
        if (math.abs(ampDelta) < 1e-6) ampDelta = 0;
    }

    let potDelta = 0;
    const wPot = cfg.itemPotencyWeight;
    if (wPot !== 0) {
        const combPotInput = computeHeroCurveInput(
            primary,
            math.max(0, pS + wPot * tS),
            math.max(0, pA + wPot * tA),
            math.max(0, pI + wPot * tI),
        );
        const potPct = math.floor(evalAttrItemPotencyPct(combPotInput) * 10 + 0.5) / 10;
        const permPotFrac = S.attrItemPotencyFrac[idx] ?? 0;
        potDelta = potPct / 100 - permPotFrac;
        if (math.abs(potDelta) < 1e-6) potDelta = 0;
    }

    S.tempAttrSpellAmpDeltaFrac[idx] = ampDelta;
    S.tempAttrItemPotencyDeltaFrac[idx] = potDelta;
}

/** Snapshot permanent deployment STR/AGI/INT once per deployment for percentage temp buffs. */
export function freezeDeploymentAttrBasis(unit: CDOTA_BaseNPC): void {
    if (!IsServer() || unit === undefined || unit.IsNull()) return;
    if (typeof unit.IsRealHero !== "function" || !unit.IsRealHero()) return;
    const idx = uEntIdx(unit);
    if (idx < 0) return;
    const hero = unit as CDOTA_BaseNPC_Hero;
    S.deployBaseStr[idx] = math.max(0, hero.GetStrength() - (S.tempStr[idx] ?? 0));
    S.deployBaseAgi[idx] = math.max(0, hero.GetAgility() - (S.tempAgi[idx] ?? 0));
    S.deployBaseInt[idx] = math.max(0, hero.GetIntellect(false) - (S.tempInt[idx] ?? 0));
    S.deployBaseFrozen[idx] = 1;
}

/** Return frozen deployment attribute basis if set, else `(live - tempLedger)` once without polling. */
export function getDeploymentAttrBasis(unit: CDOTA_BaseNPC, attr: "str" | "agi" | "int"): number {
    if (!IsServer() || unit === undefined || unit.IsNull()) return 0;
    const idx = uEntIdx(unit);
    if (idx < 0) return 0;
    if ((S.deployBaseFrozen[idx] ?? 0) !== 0) {
        if (attr === "str") return S.deployBaseStr[idx] ?? 0;
        if (attr === "agi") return S.deployBaseAgi[idx] ?? 0;
        return S.deployBaseInt[idx] ?? 0;
    }
    const hero = unit as CDOTA_BaseNPC_Hero;
    if (attr === "str") {
        if (typeof hero.GetStrength !== "function") return 0;
        return math.max(0, hero.GetStrength() - (S.tempStr[idx] ?? 0));
    }
    if (attr === "agi") {
        if (typeof hero.GetAgility !== "function") return 0;
        return math.max(0, hero.GetAgility() - (S.tempAgi[idx] ?? 0));
    }
    if (typeof hero.GetIntellect !== "function") return 0;
    return math.max(0, hero.GetIntellect(false) - (S.tempInt[idx] ?? 0));
}

/**
 * Return frozen deployment attribute basis if set, else de-scale an active native `%` attribute buff
 * (`live / (1 + max(0, nativePct) * 0.01) - otherTemp`) so unfrozen calls never 2× over-count or
 * zero out on refresh.
 */
export function getUnfrozenDeploymentAttrBasis(
    unit: CDOTA_BaseNPC,
    attr: "str" | "agi" | "int",
    nativePct: number,
    excludeSourceKey?: string,
): number {
    if (!IsServer() || unit === undefined || unit.IsNull()) return 0;
    const idx = uEntIdx(unit);
    if (idx < 0) return 0;
    if ((S.deployBaseFrozen[idx] ?? 0) !== 0) {
        if (attr === "str") return S.deployBaseStr[idx] ?? 0;
        if (attr === "agi") return S.deployBaseAgi[idx] ?? 0;
        return S.deployBaseInt[idx] ?? 0;
    }
    const hero = unit as CDOTA_BaseNPC_Hero;
    let live = 0;
    let totalTemp = 0;
    if (attr === "str") {
        if (typeof hero.GetStrength !== "function") return 0;
        live = hero.GetStrength();
        totalTemp = S.tempStr[idx] ?? 0;
    } else if (attr === "agi") {
        if (typeof hero.GetAgility !== "function") return 0;
        live = hero.GetAgility();
        totalTemp = S.tempAgi[idx] ?? 0;
    } else {
        if (typeof hero.GetIntellect !== "function") return 0;
        live = hero.GetIntellect(false);
        totalTemp = S.tempInt[idx] ?? 0;
    }
    let ownTemp = 0;
    if (excludeSourceKey !== undefined && excludeSourceKey !== "") {
        const src = S.tempAttrSources[idx]?.[excludeSourceKey];
        if (src !== undefined) {
            ownTemp = attr === "str" ? src.str : attr === "agi" ? src.agi : src.int;
        }
    }
    const otherTemp = totalTemp - ownTemp;
    const pct = nativePct === nativePct && math.abs(nativePct) !== math.huge ? math.max(0, nativePct) : 0;
    return math.max(0, live / (1 + pct * 0.01) - otherTemp);
}

/**
 * Attach, update, or remove conditional `modifier_ot_temp_attr_scaling` on eligible carriers
 * so both Server Spell Amp delta and Client VM permanent + temporary Item Potency stay exact.
 */
export function syncTempAttrClientCarrier(unit: CDOTA_BaseNPC): void {
    if (!IsServer() || unit === undefined || unit.IsNull()) return;
    const idx = uEntIdx(unit);
    if (idx < 0) return;
    const elig = resolveTempCurveEligibility(unit, idx);
    if (elig === 0) {
        if ((S.tempEvalCombatRev[idx] ?? -1) < 0) return;
        S.tempEvalCombatRev[idx] = -1;
        const stale = unit.FindModifierByName(modifier_ot_temp_attr_scaling.name);
        if (stale !== undefined && !stale.IsNull()) stale.Destroy();
        return;
    }
    evaluateTempDeltasIfNeeded(unit, idx);
    const permPot = S.attrItemPotencyFrac[idx] ?? 0;
    const tempPot = S.tempAttrItemPotencyDeltaFrac[idx] ?? 0;
    const tempAmp = S.tempAttrSpellAmpDeltaFrac[idx] ?? 0;
    if (permPot === 0 && tempPot === 0 && tempAmp === 0) {
        const stale = unit.FindModifierByName(modifier_ot_temp_attr_scaling.name);
        if (stale !== undefined && !stale.IsNull()) stale.Destroy();
        return;
    }
    const existing = unit.FindModifierByName(modifier_ot_temp_attr_scaling.name) as
        | modifier_ot_temp_attr_scaling
        | undefined;
    const mod =
        existing !== undefined && !existing.IsNull()
            ? existing
            : modifier_ot_temp_attr_scaling.apply(unit, unit, undefined, {});
    if (mod !== undefined && !mod.IsNull()) {
        mod.commit(permPot, tempPot, tempAmp);
    }
}

/**
 * Record exact temporary STR/AGI/INT contribution for `(unit, sourceKey)`.
 * Returns `false` with zero SoA writes / revision bumps when the delta is zero.
 */
export function setTempAttrSource(
    unit: CDOTA_BaseNPC,
    sourceKey: string,
    str: number,
    agi: number,
    int: number,
): boolean {
    if (!IsServer() || unit === undefined || unit.IsNull() || sourceKey === "") return false;
    const idx = uEntIdx(unit);
    if (idx < 0) return false;
    const nS = str === str && math.abs(str) !== math.huge ? str : 0;
    const nA = agi === agi && math.abs(agi) !== math.huge ? agi : 0;
    const nI = int === int && math.abs(int) !== math.huge ? int : 0;
    let map = S.tempAttrSources[idx];
    const prev = map !== undefined ? map[sourceKey] : undefined;
    const prevS = prev !== undefined ? prev.str : 0;
    const prevA = prev !== undefined ? prev.agi : 0;
    const prevI = prev !== undefined ? prev.int : 0;
    const dS = nS - prevS;
    const dA = nA - prevA;
    const dI = nI - prevI;
    if (dS === 0 && dA === 0 && dI === 0) {
        if (nS === 0 && nA === 0 && nI === 0 && prev !== undefined && map !== undefined) {
            map[sourceKey] = undefined;
            if (next(map)[0] === undefined) {
                S.tempAttrSources[idx] = undefined;
            }
        }
        return false;
    }
    if (nS === 0 && nA === 0 && nI === 0) {
        if (map !== undefined) {
            map[sourceKey] = undefined;
            if (next(map)[0] === undefined) {
                S.tempAttrSources[idx] = undefined;
            }
        }
    } else {
        if (map === undefined) {
            map = {};
            S.tempAttrSources[idx] = map;
        }
        if (prev !== undefined) {
            prev.str = nS;
            prev.agi = nA;
            prev.int = nI;
        } else {
            map[sourceKey] = { str: nS, agi: nA, int: nI };
        }
    }
    if (S.tempAttrSources[idx] === undefined) {
        S.tempStr[idx] = 0;
        S.tempAgi[idx] = 0;
        S.tempInt[idx] = 0;
    } else {
        const nextTS = (S.tempStr[idx] ?? 0) + dS;
        const nextTA = (S.tempAgi[idx] ?? 0) + dA;
        const nextTI = (S.tempInt[idx] ?? 0) + dI;
        S.tempStr[idx] = math.abs(nextTS) < 1e-6 ? 0 : nextTS;
        S.tempAgi[idx] = math.abs(nextTA) < 1e-6 ? 0 : nextTA;
        S.tempInt[idx] = math.abs(nextTI) < 1e-6 ? 0 : nextTI;
    }
    S.combatRevision[idx] = (S.combatRevision[idx] ?? 0) + 1;

    const prevAmpDelta = S.tempAttrSpellAmpDeltaFrac[idx] ?? 0;
    syncTempAttrClientCarrier(unit);
    if ((S.tempAttrSpellAmpDeltaFrac[idx] ?? 0) !== prevAmpDelta) {
        invalidateLiveSpellAmp(idx);
    }
    return true;
}

export function clearTempAttrSource(unit: CDOTA_BaseNPC, sourceKey: string): boolean {
    return setTempAttrSource(unit, sourceKey, 0, 0, 0);
}

export function clearAllTempAttrSources(unit: CDOTA_BaseNPC): void {
    if (!IsServer() || unit === undefined || unit.IsNull()) return;
    const idx = uEntIdx(unit);
    if (idx < 0) return;
    const hadAny =
        S.tempAttrSources[idx] !== undefined ||
        (S.tempStr[idx] ?? 0) !== 0 ||
        (S.tempAgi[idx] ?? 0) !== 0 ||
        (S.tempInt[idx] ?? 0) !== 0 ||
        (S.tempAttrSpellAmpDeltaFrac[idx] ?? 0) !== 0 ||
        (S.tempAttrItemPotencyDeltaFrac[idx] ?? 0) !== 0;
    S.tempAttrSources[idx] = undefined;
    S.tempStr[idx] = 0;
    S.tempAgi[idx] = 0;
    S.tempInt[idx] = 0;
    S.deployBaseStr[idx] = 0;
    S.deployBaseAgi[idx] = 0;
    S.deployBaseInt[idx] = 0;
    S.deployBaseFrozen[idx] = 0;
    if (!hadAny) return;
    const prevAmpDelta = S.tempAttrSpellAmpDeltaFrac[idx] ?? 0;
    S.combatRevision[idx] = (S.combatRevision[idx] ?? 0) + 1;
    syncTempAttrClientCarrier(unit);
    if ((S.tempAttrSpellAmpDeltaFrac[idx] ?? 0) !== prevAmpDelta) {
        invalidateLiveSpellAmp(idx);
    }
}

export function getTempAttrSpellAmpDeltaFrac(unit: CDOTA_BaseNPC): number {
    if (!IsServer() || unit === undefined || unit.IsNull()) return 0;
    const idx = uEntIdx(unit);
    if (idx < 0) return 0;
    if ((S.tempStr[idx] ?? 0) === 0 && (S.tempAgi[idx] ?? 0) === 0 && (S.tempInt[idx] ?? 0) === 0) {
        return 0;
    }
    evaluateTempDeltasIfNeeded(unit, idx);
    return S.tempAttrSpellAmpDeltaFrac[idx] ?? 0;
}

export function getTempAttrItemPotencyDeltaFrac(unit: CDOTA_BaseNPC): number {
    if (!IsServer() || unit === undefined || unit.IsNull()) return 0;
    const idx = uEntIdx(unit);
    if (idx < 0) return 0;
    if ((S.tempStr[idx] ?? 0) === 0 && (S.tempAgi[idx] ?? 0) === 0 && (S.tempInt[idx] ?? 0) === 0) {
        return 0;
    }
    evaluateTempDeltasIfNeeded(unit, idx);
    return S.tempAttrItemPotencyDeltaFrac[idx] ?? 0;
}

export function getEffectiveAttrSpellAmpFrac(unit: CDOTA_BaseNPC): number {
    if (!IsServer() || unit === undefined || unit.IsNull()) return 0;
    const idx = uEntIdx(unit);
    if (idx < 0) return 0;
    const perm = S.attrSpellAmpFrac[idx] ?? 0;
    if ((S.tempStr[idx] ?? 0) === 0 && (S.tempAgi[idx] ?? 0) === 0 && (S.tempInt[idx] ?? 0) === 0) {
        return perm;
    }
    evaluateTempDeltasIfNeeded(unit, idx);
    return math.max(0, perm + (S.tempAttrSpellAmpDeltaFrac[idx] ?? 0));
}

export function getEffectiveAttrItemPotencyFrac(unit: CDOTA_BaseNPC): number {
    if (!IsServer() || unit === undefined || unit.IsNull()) return 0;
    const idx = uEntIdx(unit);
    if (idx < 0) return 0;
    const perm = S.attrItemPotencyFrac[idx] ?? 0;
    if ((S.tempStr[idx] ?? 0) === 0 && (S.tempAgi[idx] ?? 0) === 0 && (S.tempInt[idx] ?? 0) === 0) {
        return perm;
    }
    evaluateTempDeltasIfNeeded(unit, idx);
    return math.max(0, perm + (S.tempAttrItemPotencyDeltaFrac[idx] ?? 0));
}
