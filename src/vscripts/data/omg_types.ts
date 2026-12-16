// Static server OMG ability pool & Amon skill TypeScript interfaces (`src/vscripts/data/omg_types.ts`)

export type OmgRoleTag = "PHYSICAL" | "MAGICAL" | "TANK_AURA" | "SUMMON_CONTROL" | "UNIVERSAL";
export type AmonSkillBucket = "ANTI_SOLO" | "ANTI_ARMY" | "UNIVERSAL";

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

export interface AmonSkillSpec {
    abilityName: string;
    cnLabel: string;
    isPassive: boolean;
    maxLevel: 3 | 4;
    tier: 1 | 2 | 3 | 4;
    bucket: AmonSkillBucket;
    chassisGate: "ANY" | "MELEE_ONLY" | "RANGED_ONLY";
    hardLockout: boolean;
    affinity: [number, number, number, number, number, number];
}
