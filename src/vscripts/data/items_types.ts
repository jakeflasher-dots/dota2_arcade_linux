// Static server Timewarped shop & Bazaar item TypeScript interfaces (`src/vscripts/data/items_types.ts`)

export type ItemRoleTag = "PHYSICAL" | "MAGICAL" | "TANK_AURA" | "UNIVERSAL";

/** Both seeded pools and the ID index share these records. Only historical items have a rarity. */
export interface ItemProfile {
    readonly itemName: string;
    readonly name: string;
    readonly roleTag: ItemRoleTag;
    readonly shopTab: string;
    readonly purchaseGold: number;
    readonly combatValue: number;
    readonly enemyAvailabilityTier: number;
    readonly rarity?: 1 | 2 | 3 | 4;
}

export interface HistoricalItemProfile extends ItemProfile {
    readonly rarity: 1 | 2 | 3 | 4;
}

export type ItemSymmetryFrom = "PHYSICAL" | "MAGICAL";

export interface ItemTraitSpec {
    readonly cannotMiss?: boolean;
    readonly breakImmune?: boolean;
    readonly permanentLotus?: boolean;
    readonly hpRegenAmpKey?: string;
    readonly mpRegenAmpKey?: string;
    readonly bonusStrPctKey?: string;
    readonly bonusAgiPctKey?: string;
    readonly consecHitPctKey?: string;
    readonly consecHitMaxKey?: string;
    readonly onHitAttrMagicPctKey?: string;
    readonly pureAtkHitsKey?: string;
    readonly symmetryFrom?: ItemSymmetryFrom;
    readonly symmetryPctKey?: string;
    readonly symmetryDurKey?: string;
    readonly attackLifestealKey?: string;
    readonly spellLifestealKey?: string;
}
