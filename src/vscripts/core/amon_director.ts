/**
 * Isolated Optional Adaptive Encounter Director (`core/amon_director.ts`).
 *
 * DISABLED BY DEFAULT (`BALANCE.combat.optionalMechanics.amonDirectorEnabled === false`):
 * when disabled, every public entrypoint returns immediately with zero work and a neutral
 * zero-bonus scaling plan. Preserved intact so future modes can opt in via TOML.
 */

import { BALANCE } from "../data/balance_generated";
import { HERO_ENCOUNTER_TIERS_GEN } from "../data/encounters_generated";
import {
    AMON_PRECACHE_HEROES,
    AMON_SKILL_POOL,
    type AmonSkillBucket,
    type AmonSkillSpec,
} from "../data/omg_pool_generated";
import { reloadable } from "../lib/tstl-utils";
import { SeededRng } from "./seeded_rng";

export { AMON_PRECACHE_HEROES, AMON_SKILL_POOL, type AmonSkillBucket, type AmonSkillSpec };

export type AmonTargetRank = "NORMAL" | "ELITE" | "TRIAL_ANOMALY" | "ACT_BOSS" | "SOVEREIGN";

export interface AmonSelectedSkill {
    slotKind: "P1" | "A1" | "P2" | "A2";
    injectPhase: 1 | 2 | 3;
    abilityName: string;
    cnLabel: string;
    isPassive: boolean;
    level: number;
    maxLevel: number;
}

export interface AmonScalingPlan {
    round: number;
    priorScore: number;
    empiricalDelta: number;
    threatScore: number;
    leanThreshold: number;
    excessThreat: number;
    tierIndex: 0 | 1 | 2 | 3 | 4;
    tierLabel: string;
    archetypeLabel: string;
    hpBonusPct: number;
    atkBonusPct: number;
    attackSpeedBonus: number;
    armorBonus: number;
    magicResistBonusPct: number;
    statusResistPct: number;
    /** Strictly 0 — generic flat DR scaling is permanently banned to prevent 100% reduction singularities. */
    flatDamageReductionPct: 0;
    defenseAllocatedBudget: number;
    spilledScore: number;
    voidEvolutionBudget: number;
    defenseCapped: boolean;
    projectionClones: number;
    spellAmpBonusPct: number;
    remainderSpellAmpPct: number;
    appendedSkills: AmonSelectedSkill[];
    skillsCsv: string;
}

export interface AmonEncounterObservation {
    round: number;
    roomTag: string;
    waveCount: number;
    encounterTier?: number;
    won: boolean;
    priorScoreAtStart: number;
    commanderEndHpPct: number;
    commanderMinHpPct: number;
    commanderManaSpentPct: number;
    commanderDamageTaken: number;
    commanderMaxHp: number;
    actualClearSec: number;
    timeTo75PctSec: number;
    peak4sDamage: number;
    initialWaveHpTotal: number;
    dealtPhys: number;
    dealtMag: number;
    dealtPure: number;
    commanderDealtTotal: number;
    commanderIsRanged: boolean;
}

export interface OmgPriorSlotSummary {
    unlocked: boolean;
    isBirth: boolean;
    abilityTier: number;
    synergyTag: string;
    roleTag: string;
}

const AMON_LEAN_THRESHOLD = BALANCE.director.leanV;
const skillTieRng = new SeededRng(1);

export function isAmonDirectorEnabled(): boolean {
    return BALANCE.combat.optionalMechanics.amonDirectorEnabled === true;
}

export function makeNeutralAmonScalingPlan(round = 1): AmonScalingPlan {
    return {
        round: math.max(1, math.floor(round)),
        priorScore: AMON_LEAN_THRESHOLD,
        empiricalDelta: 0,
        threatScore: AMON_LEAN_THRESHOLD,
        leanThreshold: AMON_LEAN_THRESHOLD,
        excessThreat: 0,
        tierIndex: 0,
        tierLabel: "",
        archetypeLabel: "Physical",
        hpBonusPct: 0,
        atkBonusPct: 0,
        attackSpeedBonus: 0,
        armorBonus: 0,
        magicResistBonusPct: 0,
        statusResistPct: 0,
        flatDamageReductionPct: 0,
        defenseAllocatedBudget: 0,
        spilledScore: 0,
        voidEvolutionBudget: 0,
        defenseCapped: false,
        projectionClones: 0,
        spellAmpBonusPct: 0,
        remainderSpellAmpPct: 0,
        appendedSkills: [],
        skillsCsv: "",
    };
}

function clampVal(v: number, lo: number, hi: number): number {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

function safeTanhPos(x: number): number {
    if (x <= 0) return 0;
    if (x >= 10) return 1.0;
    const e = Math.exp(-2.0 * x);
    return (1.0 - e) / (1.0 + e);
}

/** Baseline encounter timetable `T_base(round, roomTag, waveCount, encounterTier)` in seconds. */
export function computeBaselineTimetableSec(
    round: number,
    roomTag: string,
    waveCount = 3,
    encounterTier?: number,
): number {
    const clearCurve = BALANCE.director.baseClearSecCurve;
    const maxCurveIdx = Math.max(1, clearCurve.length - 1);
    const r = clampVal(Math.floor(round), 1, maxCurveIdx);
    let kappa = 1.0;
    if (roomTag === "ELITE") {
        kappa = 1.28;
    } else if (roomTag === "TRIAL") {
        kappa = 1.52;
    } else if (roomTag === "ANOMALY") {
        kappa = 1.58;
    } else if (roomTag === "ACT_BOSS") {
        kappa = 1.75;
    } else if (roomTag === "BOSS") {
        kappa = 2.15;
    }
    const waveAdj = 1.0 + clampVal((waveCount - 3) * 0.05, -0.10, 0.25);
    let tierAdj = 1.0;
    if (
        encounterTier !== undefined &&
        encounterTier > 0 &&
        roomTag !== "ACT_BOSS" &&
        roomTag !== "BOSS" &&
        roomTag !== "MIRAGE"
    ) {
        const chosenTier = clampVal(Math.floor(encounterTier), 1, 6);
        const baseTierHpMult = HERO_ENCOUNTER_TIERS_GEN[1]?.hpMult ?? 1.0;
        const chosenTierHpMult = HERO_ENCOUNTER_TIERS_GEN[chosenTier]?.hpMult ?? baseTierHpMult;
        if (baseTierHpMult > 0 && chosenTierHpMult > 0) {
            tierAdj = clampVal(Math.pow(chosenTierHpMult / baseTierHpMult, 0.45), 0.85, 1.25);
        }
    }
    const baseCurveSec = clearCurve[r] ?? clearCurve[maxCurveIdx] ?? 24.0;
    return kappa * baseCurveSec * waveAdj * tierAdj;
}

export function computeOmgKitSynergyPriorBonus(slots: OmgPriorSlotSummary[]): number {
    if (!isAmonDirectorEnabled()) return 0;

    let nonBirthSwappedTiers = 0;
    let castSpamCount = 0;
    let castProcCount = 0;
    let rightClickAmpCount = 0;
    let attackSpeedOrCleaveCount = 0;
    let tankSustainCount = 0;

    for (let i = 0; i < slots.length; i++) {
        const s = slots[i];
        if (!s.unlocked) continue;
        if (!s.isBirth && s.abilityTier >= 2) {
            nonBirthSwappedTiers += (s.abilityTier - 1) * 0.45;
        }
        const tag = s.synergyTag;
        if (tag === "HASTE" || tag === "LOW_CD" || tag === "REARM" || tag === "MULTICAST") {
            castSpamCount += 1;
        }
        if (tag === "PROC_CAST" || tag === "NUKE" || tag === "AOE_BURST" || s.roleTag === "MAGICAL") {
            castProcCount += 1;
        }
        if (tag === "CRIT" || tag === "ATK_MOD" || tag === "ARMOR_SHRED" || s.roleTag === "PHYSICAL") {
            rightClickAmpCount += 1;
        }
        if (tag === "ATK_SPEED" || tag === "CLEAVE" || tag === "MULTISHOT") {
            attackSpeedOrCleaveCount += 1;
        }
        if (s.roleTag === "TANK_AURA") {
            tankSustainCount += 1;
        }
    }

    let phiSyn = 0;
    if (castSpamCount >= 1 && castProcCount >= 2) {
        phiSyn += 0.85 + 0.35 * Math.min(3, castProcCount - 1);
    }
    if (rightClickAmpCount >= 2 && attackSpeedOrCleaveCount >= 1) {
        phiSyn += 0.80 + 0.30 * Math.min(3, rightClickAmpCount - 1);
    }
    if (tankSustainCount >= 2 && (rightClickAmpCount >= 1 || castProcCount >= 1)) {
        phiSyn += 0.55;
    }
    phiSyn = clampVal(phiSyn + Math.max(0, nonBirthSwappedTiers - 1.2) * 0.35, 0, 3.6);

    return 8.5 * Math.max(0, phiSyn - 0.45);
}

/** Solves `M = 3` KKT box-constrained water-filling in `<= 3` `O(1)` passes. */
function solveWaterFilling3(
    targetBudget: number,
    w0: number,
    w1: number,
    w2: number,
    c0: number,
    c1: number,
    c2: number,
    out: [number, number, number],
): number {
    const capSum = c0 + c1 + c2;
    const B = clampVal(targetBudget, 0, capSum);
    if (B <= 0) {
        out[0] = 0;
        out[1] = 0;
        out[2] = 0;
        return 0;
    }
    if (B >= capSum) {
        out[0] = c0;
        out[1] = c1;
        out[2] = c2;
        return capSum;
    }

    const w: [number, number, number] = [w0, w1, w2];
    const c: [number, number, number] = [c0, c1, c2];
    const fixed: [boolean, boolean, boolean] = [false, false, false];
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;

    let remB = B;
    for (let pass = 0; pass < 3; pass++) {
        let remW = 0;
        for (let i = 0; i < 3; i++) {
            if (!fixed[i]) remW += w[i];
        }
        if (remW <= 0) break;

        let anyClamped = false;
        for (let i = 0; i < 3; i++) {
            if (fixed[i]) continue;
            const share = (remB * w[i]) / remW;
            if (share >= c[i]) {
                out[i] = c[i];
                fixed[i] = true;
                remB = Math.max(0, remB - c[i]);
                anyClamped = true;
            } else {
                out[i] = share;
            }
        }
        if (!anyClamped) break;
    }

    return out[0] + out[1] + out[2];
}

function selectAmonAdaptiveSkills(
    maxSlots: number,
    voidEvolutionBudget: number,
    isSov: boolean,
    unitIsRanged: boolean,
    sigmaSolo: number,
    piPhys: number,
    piMag: number,
    piPure: number,
    deltaKite: number,
    deterministicSeed: number,
): { appendedSkills: AmonSelectedSkill[]; remainderSpellAmpPct: number; skillsCsv: string } {
    const appendedSkills: AmonSelectedSkill[] = [];
    let remBudget = voidEvolutionBudget;

    if (maxSlots > 0 && remBudget >= 16) {
        const slotOrder: Array<{
            kind: "P1" | "A1" | "P2" | "A2";
            wantPassive: boolean;
            cost: number;
            phase: 1 | 2 | 3;
            minTier: number;
            maxTier: number;
        }> =
            maxSlots === 4
                ? [
                      { kind: "P1", wantPassive: true, cost: 16, phase: 1, minTier: 1, maxTier: 3 },
                      { kind: "A1", wantPassive: false, cost: 22, phase: 1, minTier: 1, maxTier: 3 },
                      { kind: "P2", wantPassive: true, cost: 20, phase: 2, minTier: 2, maxTier: 4 },
                      { kind: "A2", wantPassive: false, cost: 26, phase: 3, minTier: 3, maxTier: 4 },
                  ]
                : maxSlots === 1
                  ? [{ kind: "P1", wantPassive: true, cost: 16, phase: 1, minTier: 1, maxTier: 3 }]
                  : [
                        { kind: "P1", wantPassive: true, cost: 16, phase: 1, minTier: 1, maxTier: 3 },
                        { kind: "A1", wantPassive: false, cost: 22, phase: 1, minTier: 1, maxTier: 4 },
                    ];

        const pickedSet: Record<string, true | undefined> = {};
        let bucketAntiSoloPicked = 0;
        let bucketAntiArmyPicked = 0;

        for (let sIdx = 0; sIdx < slotOrder.length; sIdx++) {
            const slotDef = slotOrder[sIdx];
            if (remBudget < slotDef.cost) break;

            skillTieRng.reseed(deterministicSeed * 131 + sIdx * 977 + 1);
            let bestSpec: AmonSkillSpec | undefined;
            let bestScore = -999;

            for (let kIdx = 0; kIdx < AMON_SKILL_POOL.length; kIdx++) {
                const cand = AMON_SKILL_POOL[kIdx];
                const jitter = (skillTieRng.nextFloat() - 0.5) * 0.144;
                if (cand.isPassive !== slotDef.wantPassive) continue;
                if (pickedSet[cand.abilityName] === true) continue;
                if (cand.tier < slotDef.minTier || cand.tier > slotDef.maxTier) continue;
                if (cand.chassisGate === "MELEE_ONLY" && unitIsRanged) continue;
                if (cand.chassisGate === "RANGED_ONLY" && !unitIsRanged) continue;
                if (cand.hardLockout && sigmaSolo > 0.58) continue;

                const a = cand.affinity;
                let util =
                    a[0] * sigmaSolo +
                    a[1] * (1.0 - sigmaSolo) +
                    a[2] * piPhys +
                    a[3] * piMag +
                    a[4] * piPure +
                    a[5] * deltaKite;

                if (cand.bucket === "ANTI_SOLO" && bucketAntiSoloPicked >= 2) util -= 0.35;
                if (cand.bucket === "ANTI_ARMY" && bucketAntiArmyPicked >= 2) util -= 0.35;
                if (slotDef.kind === "A2" && cand.tier === 4) util += 0.28;

                const finalScore = util + jitter;
                if (finalScore > bestScore) {
                    bestScore = finalScore;
                    bestSpec = cand;
                }
            }

            if (bestSpec !== undefined) {
                remBudget -= slotDef.cost;
                pickedSet[bestSpec.abilityName] = true;
                if (bestSpec.bucket === "ANTI_SOLO") bucketAntiSoloPicked += 1;
                if (bestSpec.bucket === "ANTI_ARMY") bucketAntiArmyPicked += 1;
                appendedSkills.push({
                    slotKind: slotDef.kind,
                    injectPhase: isSov ? slotDef.phase : 1,
                    abilityName: bestSpec.abilityName,
                    cnLabel: bestSpec.cnLabel,
                    isPassive: bestSpec.isPassive,
                    level: 1,
                    maxLevel: bestSpec.maxLevel,
                });
            }
        }

        const LEVEL_STEP_COST = Math.max(1, BALANCE.director.levelStepValuationCost);
        let progressed = true;
        while (remBudget >= LEVEL_STEP_COST && progressed) {
            progressed = false;
            for (let i = 0; i < appendedSkills.length; i++) {
                const sk = appendedSkills[i];
                if (sk.level < sk.maxLevel && remBudget >= LEVEL_STEP_COST) {
                    sk.level += 1;
                    remBudget -= LEVEL_STEP_COST;
                    progressed = true;
                }
            }
        }
    }

    const remainderSpellAmpPct =
        maxSlots > 0 && voidEvolutionBudget > 0 ? Math.min(20, remBudget * 1.5) : 0;

    const csvParts: string[] = [];
    for (let i = 0; i < appendedSkills.length; i++) {
        const sk = appendedSkills[i];
        csvParts.push(`${sk.abilityName}:${sk.level}:${sk.cnLabel}:${sk.isPassive ? 1 : 0}:P${sk.injectPhase}`);
    }
    return {
        appendedSkills,
        remainderSpellAmpPct,
        skillsCsv: csvParts.join(","),
    };
}

interface AmonDefenseAndBudget {
    isSov: boolean;
    hpBonusPct: number;
    atkBonusPct: number;
    attackSpeedBonus: number;
    spellAmpBonusPct: number;
    armorBonus: number;
    magicResistBonusPct: number;
    statusResistPct: number;
    defenseAllocatedBudget: number;
    spilledScore: number;
    voidEvolutionBudget: number;
    defenseCapped: boolean;
    projectionClones: number;
}

function computeAmonDefenseAndBudget(
    targetRank: AmonTargetRank,
    u: number,
    threatScore: number,
    sigmaSolo: number,
    piPhys: number,
    piMag: number,
    piPure: number,
    hasArcaneDampen: boolean,
    wfScratch: [number, number, number],
): AmonDefenseAndBudget {
    const isSov = targetRank === "SOVEREIGN";
    const isActBoss = targetRank === "ACT_BOSS";
    const isNormal = targetRank === "NORMAL";

    const baseCapPhys = isSov ? 42 : 30;
    const baseCapMag = isSov ? 42 : 30;
    const baseCapStat = isSov ? 26 : 18;

    const cPhysEff = baseCapPhys * (0.45 + 0.55 * Math.min(1.0, 1.65 * piPhys));
    const cMagEff = baseCapMag * (0.45 + 0.55 * Math.min(1.0, 1.65 * piMag));
    const cStatEff = baseCapStat;

    const wRaw0 = 0.20 + 0.62 * piPhys;
    const wRaw1 = 0.20 + 0.62 * piMag;
    const wRaw2 = 0.18 + 0.30 * (sigmaSolo + piPure);
    const wSum = wRaw0 + wRaw1 + wRaw2;

    const defShare = 0.62 * (1.0 - 0.42 * piPure);
    const allocatedDef = solveWaterFilling3(
        u * defShare,
        wRaw0 / wSum,
        wRaw1 / wSum,
        wRaw2 / wSum,
        cPhysEff,
        cMagEff,
        cStatEff,
        wfScratch,
    );
    const bPhys = wfScratch[0];
    const bMag = wfScratch[1];
    const bStat = wfScratch[2];

    const dirCaps = BALANCE.director;
    const maxBonusArmor = isSov
        ? dirCaps.amonArmorCapByRank.SOVEREIGN
        : isNormal
          ? dirCaps.amonArmorCapByRank.NORMAL
          : dirCaps.amonArmorCapByRank.ELITE;
    const armorRatio = clampVal((bPhys / baseCapPhys) * ((baseCapPhys + 18) / (bPhys + 18)), 0, 1.0);
    const armorBonus = Math.min(maxBonusArmor, maxBonusArmor * armorRatio);

    const maxBonusMrMod = isSov
        ? dirCaps.amonMrCapByRank.SOVEREIGN
        : hasArcaneDampen
          ? dirCaps.amonMrCapByRank.ARCANE_DAMPEN
          : isNormal
            ? dirCaps.amonMrCapByRank.NORMAL
            : dirCaps.amonMrCapByRank.ELITE;
    const mrRatio = clampVal((bMag / baseCapMag) * ((baseCapMag + 20) / (bMag + 20)), 0, 1.0);
    const magicResistBonusPct = Math.min(maxBonusMrMod, maxBonusMrMod * mrRatio);

    const baseStatusRes = isSov
        ? dirCaps.amonStatusResByRank.SOVEREIGN_BASE
        : isActBoss
          ? dirCaps.amonStatusResByRank.ACT_BOSS_BASE
          : 0;
    const maxStatusRes = isSov
        ? dirCaps.amonStatusResByRank.SOVEREIGN_MAX
        : isNormal
          ? dirCaps.amonStatusResByRank.NORMAL_MAX
          : dirCaps.amonStatusResByRank.ELITE_MAX;
    const statRatio = clampVal((bStat / baseCapStat) * ((baseCapStat + 14) / (bStat + 14)), 0, 1.0);
    const statusResistPct =
        maxStatusRes <= 0
            ? 0
            : Math.min(maxStatusRes, baseStatusRes + (maxStatusRes - baseStatusRes) * statRatio);

    const tanhMax = dirCaps.amonTanhMax;
    const hpBonusPct = u <= 0 ? 0 : tanhMax.hpPct * safeTanhPos(u / Math.max(1, tanhMax.hpScale));
    const atkBonusPct = u <= 0 ? 0 : tanhMax.atkPct * safeTanhPos(u / Math.max(1, tanhMax.atkScale));
    const attackSpeedBonus = u <= 0 ? 0 : tanhMax.asFlat * safeTanhPos(u / Math.max(1, tanhMax.asScale));
    const spellAmpBonusPct =
        u <= 0 ? 0 : tanhMax.spellAmpPct * safeTanhPos(u / Math.max(1, tanhMax.spellAmpScale));

    const spilledScore = Math.max(0, u - allocatedDef);
    const capTotalEff = cPhysEff + cMagEff + cStatEff;
    const defenseCapped =
        u > 0 &&
        (allocatedDef >= capTotalEff - 0.5 ||
            armorBonus >= maxBonusArmor ||
            magicResistBonusPct >= maxBonusMrMod);

    const rankMult =
        targetRank === "SOVEREIGN"
            ? 1.05
            : targetRank === "ACT_BOSS"
              ? 0.82
              : targetRank === "TRIAL_ANOMALY"
                ? 0.72
                : targetRank === "ELITE"
                  ? 0.54
                  : 0.0;
    const voidEvolutionBudget = spilledScore * rankMult;

    let projectionClones = 0;
    if (threatScore >= 260) {
        projectionClones = 3;
    } else if (threatScore >= 182) {
        projectionClones = 2;
    } else if (threatScore >= 136) {
        projectionClones = 1;
    }

    return {
        isSov,
        hpBonusPct,
        atkBonusPct,
        attackSpeedBonus,
        spellAmpBonusPct,
        armorBonus,
        magicResistBonusPct,
        statusResistPct,
        defenseAllocatedBudget: allocatedDef,
        spilledScore,
        voidEvolutionBudget,
        defenseCapped,
        projectionClones,
    };
}

@reloadable
export class AmonDirectorEngine {
    private kalmanMu = 0;
    private kalmanP = 360;
    private roundsObserved = 0;
    private observedLosses: Record<number, boolean> = {};

    private lastClearSec = 0;
    private lastBaseSec = 0;
    private lastSpeedZ = 0;
    private lastResEffPct = 100;
    private lastObsScore = 100;

    private emaPhys = BALANCE.director.encounters.initialPhysicalDamage;
    private emaMag = BALANCE.director.encounters.initialMagicalDamage;
    private emaPure = BALANCE.director.encounters.initialPureDamage;
    private emaCmdShare = 0.5;
    private emaKite = 0.35;

    private readonly wfScratch: [number, number, number] = [0, 0, 0];

    public Reset(): void {
        this.kalmanMu = 0;
        this.kalmanP = 360;
        this.roundsObserved = 0;
        this.observedLosses = {};
        this.lastClearSec = 0;
        this.lastBaseSec = 0;
        this.lastSpeedZ = 0;
        this.lastResEffPct = 100;
        this.lastObsScore = 100;
        this.emaPhys = BALANCE.director.encounters.initialPhysicalDamage;
        this.emaMag = BALANCE.director.encounters.initialMagicalDamage;
        this.emaPure = BALANCE.director.encounters.initialPureDamage;
        this.emaCmdShare = 0.5;
        this.emaKite = 0.35;
    }

    public OnOmgLoadoutMutated(swapsCount = 1): void {
        if (!isAmonDirectorEnabled()) return;
        this.kalmanP = Math.min(625, this.kalmanP + 36 * Math.max(1, swapsCount));
    }

    public GetEmpiricalDelta(): number {
        if (!isAmonDirectorEnabled()) return 0;
        return this.kalmanMu;
    }

    public GetLastTelemetrySummary(): {
        roundsObserved: number;
        lastClearSec: number;
        lastBaseSec: number;
        lastSpeedZ: number;
        lastResEffPct: number;
        lastObsScore: number;
        kalmanMu: number;
        kalmanP: number;
    } {
        return {
            roundsObserved: this.roundsObserved,
            lastClearSec: this.lastClearSec,
            lastBaseSec: this.lastBaseSec,
            lastSpeedZ: this.lastSpeedZ,
            lastResEffPct: this.lastResEffPct,
            lastObsScore: this.lastObsScore,
            kalmanMu: this.GetEmpiricalDelta(),
            kalmanP: this.kalmanP,
        };
    }

    private updateCombatProfileEma(obs: AmonEncounterObservation): void {
        const totalDealt = obs.dealtPhys + obs.dealtMag + obs.dealtPure;
        if (totalDealt > BALANCE.director.encounters.profileDamageGate) {
            const alpha = 0.62;
            this.emaPhys = (1 - alpha) * this.emaPhys + alpha * obs.dealtPhys;
            this.emaMag = (1 - alpha) * this.emaMag + alpha * obs.dealtMag;
            this.emaPure = (1 - alpha) * this.emaPure + alpha * obs.dealtPure;
            const cmdShare = clampVal(obs.commanderDealtTotal / totalDealt, 0, 1);
            this.emaCmdShare = (1 - alpha) * this.emaCmdShare + alpha * cmdShare;
        }
        const obsKite = obs.commanderIsRanged ? 0.88 : 0.20;
        this.emaKite = 0.45 * this.emaKite + 0.55 * obsKite;
    }

    /** Updates scalar Kalman posterior `(mu_r, P_r)` and 5D player combat profile EMA after an encounter. */
    public RecordEncounterTelemetry(obs: AmonEncounterObservation): void {
        if (!isAmonDirectorEnabled()) return;
        if (!obs.won) {
            if (this.observedLosses[obs.round]) return;
            this.observedLosses[obs.round] = true;
        }
        const baseSec = computeBaselineTimetableSec(obs.round, obs.roomTag, obs.waveCount, obs.encounterTier);
        const actualSec = Math.max(1.5, obs.actualClearSec);

        const extrap75 = obs.timeTo75PctSec > 0 ? (4.0 / 3.0) * Math.max(0.5, obs.timeTo75PctSec) : actualSec;
        const extrapPeak =
            obs.peak4sDamage > BALANCE.director.encounters.peakDamageGate &&
            obs.initialWaveHpTotal > BALANCE.director.encounters.initialHpGate
                ? 1.35 * ((4.0 * obs.initialWaveHpTotal) / obs.peak4sDamage)
                : actualSec;
        const effClearSec = obs.won
            ? Math.min(actualSec, Math.max(extrap75, extrapPeak))
            : actualSec * 1.45;

        const zSpd = clampVal(Math.log(baseSec / Math.max(2.0, effClearSec)), -1.10, 1.75);

        const hEnd = clampVal(obs.commanderEndHpPct / 100.0, 0, 1);
        const hMin = clampVal(obs.commanderMinHpPct / 100.0, 0, hEnd);
        const mSpent = clampVal(obs.commanderManaSpentPct / 100.0, 0, 1);
        const hpChurn = clampVal(
            obs.commanderDamageTaken / Math.max(BALANCE.director.encounters.churnHpFloor, 1.5 * obs.commanderMaxHp),
            0,
            1,
        );
        const etaCmd = clampVal(0.42 * hEnd + 0.58 * hMin - 0.12 * mSpent - 0.16 * hpChurn, 0, 1);
        const etaRes = obs.won ? etaCmd : etaCmd * 0.18;

        const zPos = Math.max(0, zSpd);
        const ePos = Math.max(0, etaRes - 0.68);
        const sObs = clampVal(100 + 68 * zSpd + 56 * (etaRes - 0.62) + 46 * zPos * ePos, 52, 360);
        const innovation = sObs - obs.priorScoreAtStart;

        const muPred = 0.90 * this.kalmanMu;
        const pPred = 0.81 * this.kalmanP + 64;
        const rNoise =
            obs.roomTag === "ELITE" ||
            obs.roomTag === "TRIAL" ||
            obs.roomTag === "ANOMALY" ||
            obs.roomTag === "ACT_BOSS"
                ? 196
                : 289;
        const kalmanGain = pPred / (pPred + rNoise);
        this.kalmanMu = clampVal(muPred + kalmanGain * (innovation - muPred), -52, 185);
        this.kalmanP = Math.max(45, (1.0 - kalmanGain) * pPred);
        this.roundsObserved += 1;

        this.lastClearSec = effClearSec;
        this.lastBaseSec = baseSec;
        this.lastSpeedZ = zSpd;
        this.lastResEffPct = etaRes * 100;
        this.lastObsScore = sObs;

        this.updateCombatProfileEma(obs);
    }

    /** Computes threat score, KKT-capped multi-defense curves, `100%` spillover `E_void` budget, and adaptive counter-skills. */
    public EvaluateThreatAndScaling(
        econEvaluatedV: number,
        omgPriorBonus: number,
        commanderIsRanged: boolean,
        targetRank: AmonTargetRank,
        hasArcaneDampen: boolean,
        unitIsRanged: boolean,
        deterministicSeed: number,
        round = 1,
    ): AmonScalingPlan {
        if (!isAmonDirectorEnabled()) {
            return makeNeutralAmonScalingPlan(round);
        }

        const priorScore = clampVal(econEvaluatedV + omgPriorBonus, 50, 380);
        const empDelta = this.GetEmpiricalDelta();
        const raw = clampVal(priorScore + empDelta, 50, 420);
        const rules = BALANCE.director;
        const share = rules.adaptiveExcessPct / 100;
        const u = Math.min(rules.adaptiveExcessCap, Math.max(0, raw - AMON_LEAN_THRESHOLD) * share);
        const threatScore = Math.min(raw, AMON_LEAN_THRESHOLD) + u;

        const sigmaSolo = this.roundsObserved > 0 ? clampVal(0.60 + 0.40 * this.emaCmdShare, 0.60, 1.0) : 1.0;

        const prior = BALANCE.director.encounters.damagePrior;
        const denomDmg = this.emaPhys + this.emaMag + this.emaPure + 3 * prior;
        const piPhys = (this.emaPhys + prior) / denomDmg;
        const piMag = (this.emaMag + prior) / denomDmg;
        const piPure = (this.emaPure + prior) / denomDmg;
        const deltaKite =
            this.roundsObserved > 0 ? this.emaKite : commanderIsRanged ? 0.85 : 0.25;

        const archetypeLabel = piMag > piPhys + 0.12 ? "Magic" : piPure > 0.36 ? "Pure" : "Physical";

        const tierIndex: 0 | 1 | 2 | 3 | 4 =
            u <= 0 ? 0 : u < 48 ? 1 : u < 110 ? 2 : u < 185 ? 3 : 4;
        const tierLabel =
            tierIndex === 0
                ? ""
                : tierIndex === 1
                  ? "Threat 1"
                  : tierIndex === 2
                    ? "Threat 2"
                    : tierIndex === 3
                      ? "Threat 3"
                      : "Threat 4";

        const defPlan = computeAmonDefenseAndBudget(
            targetRank,
            u,
            threatScore,
            sigmaSolo,
            piPhys,
            piMag,
            piPure,
            hasArcaneDampen,
            this.wfScratch,
        );

        const maxSlots =
            targetRank === "SOVEREIGN"
                ? 4
                : targetRank === "ACT_BOSS"
                  ? round <= 6
                      ? 1
                      : 2
                  : targetRank === "NORMAL"
                    ? 0
                    : 2;
        const skillSel = selectAmonAdaptiveSkills(
            maxSlots,
            defPlan.voidEvolutionBudget,
            defPlan.isSov,
            unitIsRanged,
            sigmaSolo,
            piPhys,
            piMag,
            piPure,
            deltaKite,
            deterministicSeed,
        );

        return {
            round: Math.max(1, Math.floor(round)),
            priorScore,
            empiricalDelta: empDelta,
            threatScore,
            leanThreshold: AMON_LEAN_THRESHOLD,
            excessThreat: u,
            tierIndex,
            tierLabel,
            archetypeLabel,
            hpBonusPct: defPlan.hpBonusPct,
            atkBonusPct: defPlan.atkBonusPct,
            attackSpeedBonus: defPlan.attackSpeedBonus,
            armorBonus: defPlan.armorBonus,
            magicResistBonusPct: defPlan.magicResistBonusPct,
            statusResistPct: defPlan.statusResistPct,
            flatDamageReductionPct: 0,
            defenseAllocatedBudget: defPlan.defenseAllocatedBudget,
            spilledScore: defPlan.spilledScore,
            voidEvolutionBudget: defPlan.voidEvolutionBudget,
            defenseCapped: defPlan.defenseCapped,
            projectionClones: defPlan.projectionClones,
            spellAmpBonusPct: defPlan.spellAmpBonusPct + skillSel.remainderSpellAmpPct,
            remainderSpellAmpPct: skillSel.remainderSpellAmpPct,
            appendedSkills: skillSel.appendedSkills,
            skillsCsv: skillSel.skillsCsv,
        };
    }
}
