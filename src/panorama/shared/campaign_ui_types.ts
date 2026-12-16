// Static Panorama encounter & edict UI interfaces (`src/panorama/shared/campaign_ui_types.ts`)

export interface HeroEncounterTierUiMeta {
    readonly tier: 1 | 2 | 3 | 4 | 5 | 6;
    readonly labelZh: string;
}

export interface MirageRulesUiMeta {
    readonly durationSec: number;
    readonly winScoreSssMult: number;
    readonly winBonusGoldPct: number;
    readonly winExtraForgeTokens: number;
    readonly fallbackBonusScore: number;
}

export interface BossCombatRulesUiMeta {
    readonly assassinAmbushHpPct: number;
}

export interface EdictClientMeta {
    readonly id: string;
    readonly nameCn: string;
    readonly summaryCn: string;
    readonly descCn: string;
    readonly icon: string;
}
