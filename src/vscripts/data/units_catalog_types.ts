// Static unit catalog TypeScript interfaces (`src/vscripts/data/units_catalog_types.ts`)

export interface BossEncounterSpec {
    readonly uid: string;
    readonly bossId: string;
    readonly entryId: string;
    readonly bossNpc: string;
    readonly combatRole: "TANK" | "ASSASSIN";
    readonly pairUid: string;
    readonly archetypeUid: string;
    readonly sourceHeroNpc: string;
    readonly portrait: string;
    readonly titleZh: string;
    readonly isRanged: boolean;
    readonly scale: number;
    readonly hull: number;
    readonly unitAbilities: readonly string[];
    readonly allPrecacheNpcs: readonly string[];
    readonly fixedMutatorIdx: number;
}

export interface UnitUidLookupSpec {
    readonly uid: string;
    readonly npc: string;
    readonly entryId: string;
    readonly kind: string;
    readonly titleZh: string;
    readonly isRanged: boolean;
    readonly baseHp: number;
    readonly baseAtk: number;
    readonly baseAtkMax: number;
    readonly baseMana: number;
    readonly baseHpRegen: number;
    readonly baseManaRegen: number;
    readonly baseArmor: number;
    readonly hull: number;
    readonly bodyVisR: number;
    readonly unitTier?: number;
    readonly pairUid: string;
}
