// Static portable encounter, edict, boss & mirage TypeScript interfaces (`src/vscripts/data/encounter_types.ts`)
import type {
    ActTierGen,
    EdictIdGen,
    EnemyStatProfileIdGen,
} from "./encounters_generated";

export interface EdictSpecGen {
    readonly id: EdictIdGen;
    readonly enabled: boolean;
    readonly weight: number;
    readonly name: string;
    readonly desc: string;
    readonly icon: string;
    readonly counters: string[];
}

interface BossTarget {
    readonly hpFloor: number;
    readonly attackFloor: number;
    readonly attackSpread: number;
    readonly hpMult: number;
    readonly attackMult: number;
}

export interface ActScalingSpecGen {
    readonly actTier: ActTierGen;
    readonly rounds: number[];
    readonly TANK: BossTarget;
    readonly ASSASSIN: BossTarget;
    readonly armor: number;
    readonly abilityRank: number;
    readonly goldDrop: number;
    readonly lesson: string;
}

export type HeroEncounterTierNumber = 1 | 2 | 3 | 4 | 5 | 6;

export type EnemyCmArchetypeIdGen =
    | "VANGUARD_TANK_INITIATOR"
    | "FRONTLINE_SPELL_BRUISER"
    | "MELEE_HYPER_CARRY"
    | "RANGED_ARTILLERY_CARRY"
    | "ILLUSION_SKIRMISH_CARRY"
    | "SPELL_BLADE_HYBRID"
    | "BURST_CONTROL_CASTER"
    | "SUMMON_AURA_OVERLORD";

export interface EnemyCmArchetypeBuildSpecGen {
    readonly archetype: EnemyCmArchetypeIdGen;
    readonly mainSlots: readonly (readonly string[])[];
    readonly twinSlots: readonly (readonly string[])[];
    readonly mainNeutrals: Readonly<Record<string, readonly string[]>>;
    readonly twinNeutrals: Readonly<Record<string, readonly string[]>>;
}

export interface HeroEncounterTierSpecGen {
    readonly tier: HeroEncounterTierNumber;
    readonly labelZh: string;
    readonly hpMult: number;
    readonly atkMult: number;
    readonly armorBonus: number;
    readonly mrBonusPct: number;
    readonly statusResPct: number;
    readonly asBonus?: number;
    readonly spellAmpPct?: number;
    readonly levelOffset?: number;
    readonly activeItemsByAct: readonly [number, number, number, number, number];
    readonly neutralSlots: number;
    readonly neutralRarityByAct: readonly [number, number, number, number, number];
    readonly mutCount: number;
    readonly twinMutCount: number;
    readonly useChampionMutPool?: boolean;
    readonly hasAssassinTwin: boolean;
    readonly assassinHpMult: number;
    readonly assassinAtkMult: number;
    readonly goldMult: number;
    readonly goldBonus: number;
    readonly forgeTokenChancePct: number;
}

export interface ActBossRecoverySpec {
    readonly intervalSec: number;
    readonly delaySec: number;
    /** Positive for a fixed growth zone, zero for interruptible self-repair. */
    readonly radius: number;
    readonly healPct: number;
    readonly uses: number;
}

export interface ActBossEncounterSpecGen {
    readonly recovery?: ActBossRecoverySpec;
    readonly uid: string;
    readonly assassinUid: string;
    readonly refreshCharges: string;
}

export interface EnemyStatProfileSpecGen {
    readonly id: EnemyStatProfileIdGen;
    readonly hpFloor: number;
    readonly atkFloor: number;
    readonly atkSpread: number;
    readonly hpScaleMult: number;
    readonly atkScaleMult: number;
    readonly armorFloor: number;
    readonly manaMin: number;
}

export interface MirageRulesSpecGen {
    readonly durationSec: number;
    readonly bossHpMultByAct: readonly number[];
    readonly bossHpFloorByAct: readonly number[];
    readonly winScoreSssMult: number;
    readonly winBonusGoldPct: number;
    readonly winExtraForgeTokens: number;
    readonly fallbackBonusScore: number;
    readonly consolationBaseFrac: number;
    readonly consolationHpFrac: number;
}

export interface BossCombatRulesSpecGen {
    readonly assassinAmbushHpPct: number;
    readonly soloCommanderWaveAtkMult: number;
    readonly actBossEscortHpMult: number;
    readonly actBossEscortAtkMult: number;
    readonly actBossEscortArmorMult: number;
    readonly actBossEscortArmorCap: number;
    readonly poiseGainPerCcTick: number;
    readonly poiseGainPerHpPct: number;
    readonly poiseDecayDelaySec: number;
    readonly poiseDecayPerTick: number;
    readonly staggerStunSec: number;
    readonly staggerCooldownSec: number;
}
