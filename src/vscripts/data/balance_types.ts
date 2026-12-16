// Static balance & body-forge TypeScript interfaces (`src/vscripts/data/balance_types.ts`)

export interface OptionalMechanicsConfig {
    readonly twinBossesEnabled: boolean;
    readonly amonDirectorEnabled: boolean;
    readonly mirageDuelEnabled: boolean;
}

export interface AmonTanhMaxConfig {
    readonly hpPct: number;
    readonly hpScale: number;
    readonly atkPct: number;
    readonly atkScale: number;
    readonly asFlat: number;
    readonly asScale: number;
    readonly spellAmpPct: number;
    readonly spellAmpScale: number;
}

export interface BodyForgeArchetypeWeights {
    readonly primaryStr?: number;
    readonly primaryAgi?: number;
    readonly primaryInt?: number;
    readonly primaryAll?: number;
    readonly caster?: number;
    readonly rightClick?: number;
    readonly meleeCleave?: number;
    readonly rangedCleave?: number;
}

export interface BodyForgeStatAffixSpec {
    readonly id: OtBodyForgeStatId;
    readonly ord: number;
    readonly zhName: string;
    readonly shortZh: string;
    readonly defaultVal: string;
    readonly iconKey: string;
    readonly unit: string;
    readonly baseA: number;
    readonly isDefense: boolean;
    readonly capA?: number;
    readonly capA2?: number;
    readonly bulkWarnA?: number;
    readonly headroomPenalty?: number;
    readonly overflowTarget?: string;
    readonly overflowPerUnit?: number;
    readonly archetypeWeights: BodyForgeArchetypeWeights;
}

export interface BodyForgeLegendaryEffectSpec {
    readonly id: OtBodyForgeLegendaryId;
    readonly ord: number;
    readonly zhName: string;
    readonly shortZh: string;
    readonly iconKey: string;
    readonly unit: string;
    readonly val: number;
    readonly cap?: number;
    readonly defaultVal: string;
    readonly isDefense: boolean;
    readonly archetypeWeights: BodyForgeArchetypeWeights;
}

export interface BodyForgeKeystoneParams {
    readonly pulseIntervalSec?: number;
    readonly firstPulseDelaySec?: number;
    readonly shieldMaxHpPct?: number;
    readonly shieldFlat?: number;
    readonly evasionBonusPct?: number;
    readonly evasionCapPct?: number;
    readonly spellDodgeSharePct?: number;
    readonly spellDodgeCapPct?: number;
    readonly allDodgeFromSpellPct?: number;
    readonly allDodgeCapPct?: number;
    readonly modelScalePct?: number;
    readonly maxHpPct?: number;
    readonly pulseRadius?: number;
    readonly strDmgPct?: number;
    readonly maxHpDmgPct?: number;
    readonly asSlow?: number;
    readonly asSlowDurationSec?: number;
    readonly manaAbsorbPct?: number;
    readonly killManaRestorePct?: number;
    readonly killManaRestoreMin?: number;
    readonly martialSpellAmpPct?: number;
    readonly arcaneAsBonus?: number;
    readonly bothMsPct?: number;
    readonly bothAllDmgPct?: number;
    readonly attackMagicDmgPct?: number;
    readonly armorPureDmgPct?: number;
    readonly armorShredPerStack?: number;
    readonly armorShredMaxStacks?: number;
    readonly armorShredDurationSec?: number;
    readonly furyGainPerPulse?: number;
    readonly enrageBaseAtkPct?: number;
    readonly enrageBatAdjust?: number;
    readonly baseDrPct?: number;
    readonly cycleDrPct?: number;
    readonly maxRunes?: number;
    readonly spellAmpPerRunePct?: number;
    readonly cdrPerRunePct?: number;
}

export interface BodyForgeKeystoneSpec {
    readonly id: OtBodyForgeKeystoneId;
    readonly bitIndex: number;
    readonly zhName: string;
    readonly iconKey: string;
    readonly params: BodyForgeKeystoneParams;
}
