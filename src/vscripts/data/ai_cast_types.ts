// Static AI cast, dodge hazard & enemy loadout TypeScript interfaces (`src/vscripts/data/ai_cast_types.ts`)
import type { AiCastTier } from "./ai_cast_specs_generated";

export interface AiCastSpec {
    readonly id: string;
    readonly isItem: boolean;
    readonly tier: AiCastTier;
    readonly weight: number;
    readonly behavior: "NO_TARGET" | "UNIT_TARGET" | "POINT" | "TOGGLE" | "TREE";
    readonly targetTeam: "ENEMY" | "FRIENDLY" | "SELF";
    readonly dualTeam?: boolean;
    readonly reqDisabled?: boolean;
    readonly inAttackRange?: boolean;
    readonly selfHpBelow?: number;
    readonly minSelfHpPct?: number;
    readonly allyHpBelow?: number;
    readonly targetHpBelow?: number;
    readonly targetHpAbove?: number;
    readonly minEnemiesNear?: number;
    readonly aoeRadius?: number;
    readonly aheadCircleOffset?: number;
    readonly cooldownSumGte?: number;
    readonly minCombatSec?: number;
    readonly noReadySpells?: boolean;
    readonly fleeing?: boolean;
    readonly nonHeroCreepOnly?: boolean;
    readonly meleeOrTankOnly?: boolean;
    readonly checkLotus?: boolean;
    readonly checkLinken?: boolean;
    readonly piercesBkb?: boolean;
    readonly targetPosOverride?: boolean;
    readonly stopChannel?: boolean;
    readonly dontCancelChannel?: boolean;
    readonly isDisable?: boolean;
    readonly disableDur?: number;
}

export interface DodgeHazardSpec {
    readonly kind: "RAY" | "CIRCLE" | "CONE" | "UNIT_WINDUP";
    readonly radius: number;
    readonly range: number;
    readonly speed: number;
    readonly delay: number;
    readonly castPoint: number;
    readonly isStunOrLethal: boolean;
    readonly piercesBkb: boolean;
}

export interface StockItemPrimaryStats {
    readonly str: number;
    readonly agi: number;
    readonly int: number;
}

export interface EnemyItemLoadoutRow {
    readonly uid: string;
    readonly role: string;
    readonly items: readonly [string, string, string, string, string, string];
    readonly neutralItems: readonly [string, string];
}

export interface TacticalFlightRulesSpec {
    readonly enterFlightHpPct: number;
    readonly burstFlightHpPct: number;
    readonly burstFlightMaxTtdSec: number;
    readonly burstFlightEnemyTtdRatio: number;
    readonly stallToRegenHpPct: number;
    readonly escapeReserveHpPct: number;
    readonly fullReengageHpPct: number;
    readonly turnaroundReengageHpPct: number;
    readonly minDwellSec: number;
    readonly turnaroundMinDwellSec: number;
    readonly baseFlightLeaseSec: number;
    readonly maxFlightLeaseSec: number;
    readonly heroRegenLeaseSec: number;
    readonly commitCooldownSec: number;
    readonly tieBreakCooldownSec: number;
    readonly pincerReengageSec: number;
    readonly regenMinFracPerSec: number;
    readonly clockCutoffGoodSec: number;
    readonly clockCutoffBadSec: number;
}

export interface AiTacticalTuningRulesSpec {
    readonly chaseHysteresisSec: number;
    readonly minCastUtility: number;
    readonly zoneOverlapRatio: number;
    readonly saveTtdSec: number;
    readonly battleStartPhasePulseSec: number;
}
