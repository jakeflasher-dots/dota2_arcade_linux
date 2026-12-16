/** Preallocated F9 Armory war-chest page layout (locked to XML cells and 5 NetTable shards). */
export const WARCHEST_PAGE_SIZE = 30;
export const WARCHEST_MAX_PAGES = 5;

/** Physical equipment only. Slots 9-14 are storage, and slot 17 is outside the Armory. */
export const ACTIVE_ITEM_SLOTS: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 15, 16];

/** AddItem needs an ordinary landing slot before swapping into the two special slots. */
export const ITEM_ATTACH_ORDER: readonly number[] = [15, 16, 0, 1, 2, 3, 4, 5, 6, 7, 8];

/** Aegis lives belong to the run. Neither a retired shop item nor a native
 * Aegis from a legacy bookmark can supply another resurrection. */
export function isAegisItem(name: string): boolean {
    return name === "item_ot_tw_aegis" || name === "item_aegis";
}

export function isExcludedArmoryItem(name: string): boolean {
    return name === "item_tpscroll" || isAegisItem(name);
}
