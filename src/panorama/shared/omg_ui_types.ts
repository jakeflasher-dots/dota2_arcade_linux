// Static Panorama OMG ability pool & hero birth metadata UI interfaces (`src/panorama/shared/omg_ui_types.ts`)

export type OmgRoleTag = "PHYSICAL" | "MAGICAL" | "TANK_AURA" | "SUMMON_CONTROL" | "UNIVERSAL";

export interface OmgAbilitySpec {
    abilityName: string;
    label: string;
    category: OmgSlotCategory;
    tier: 1 | 2 | 3 | 4;
    heroNpc: string;
    iconUri: string;
    maxLevel: number;
    isPassive: boolean;
    isActiveInnate?: boolean;
    linkedCompanions?: string[];
    purgeModifiers?: string[];
    hasScepter: boolean;
    hasShard: boolean;
    roleTag: OmgRoleTag;
    synergyTag: string;
    compatMask?: number;
    desc: string;
}

export interface HeroBirthAbilityMetaSpec {
    cnName: string;
    category: "INNATE" | "BASIC" | "ULTIMATE";
    maxLevel: number;
    isPassive: boolean;
    isActiveInnate?: boolean;
    scalesWithHeroLevel?: boolean;
    hasScepter: boolean;
    hasShard: boolean;
    roleTag: OmgRoleTag;
    compatMask: number;
}
