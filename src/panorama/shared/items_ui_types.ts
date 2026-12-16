// Only fields read by armory cells and the native or consumed item tooltips.
export interface ItemUiSpec extends ItemPotencyUiMeta {
    readonly name: string;
    readonly purchaseGold: number;
    readonly iconUri: string;
    readonly historical?: true;
}

/** `[specialKey, signPrefix ("+" | "-"), localizedLabelZh, isPercent (0 | 1)]` for `#AbilityAttributes`. */
type ItemPotencyStatRowUi = readonly [string, string, string, 0 | 1];

/** `[specialKey, localizedPrefixZh, isPercent (0 | 1)]` for `#AbilityExtraAttributes`. */
type ItemPotencyExtraStatRowUi = readonly [string, string, 0 | 1];

export interface ItemPotencyUiMeta {
    readonly base: Readonly<Record<string, number>>;
    readonly goldKeys?: readonly string[];
    readonly stats?: readonly ItemPotencyStatRowUi[];
    readonly extraStats?: readonly ItemPotencyExtraStatRowUi[];
}
