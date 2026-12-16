import { NEUTRAL_SLOT_BY_ITEM } from "./neutral_slots_generated";

/** The native backpack is active on every Commander. Stash slots never contribute. */
export const CARRIER_INVENTORY_SLOTS = 9;
export const TP_NEUTRAL_SLOT = 15;
export const NEUTRAL_EQUIP_SLOT = 16;
export const NEUTRAL_SLOTS: readonly (15 | 16)[] = [TP_NEUTRAL_SLOT, NEUTRAL_EQUIP_SLOT];
export const ACTIVE_ITEM_SLOTS: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, TP_NEUTRAL_SLOT, NEUTRAL_EQUIP_SLOT];

/** AddItem needs an ordinary landing slot before swapping into the two special slots. */
export const ITEM_ATTACH_ORDER: readonly number[] = [TP_NEUTRAL_SLOT, NEUTRAL_EQUIP_SLOT, 0, 1, 2, 3, 4, 5, 6, 7, 8];

export function isTpOrNeutralEligibleItem(itemName: string): boolean {
    return NEUTRAL_SLOT_BY_ITEM[itemName] !== undefined;
}

/** Passive TP Neutrals use 15, active Neutrals use 16. Ordinary gear uses 0–8. */
export function fitsEquipmentSlot(slot: number, itemName: string): boolean {
    const assigned = NEUTRAL_SLOT_BY_ITEM[itemName];
    return assigned !== undefined
        ? slot === assigned
        : slot >= 0 && slot < CARRIER_INVENTORY_SLOTS && slot === Math.floor(slot);
}

/** Aegis lives belong to the run. Neither a retired shop item nor a native
 * Aegis from a legacy bookmark can supply another resurrection. */
export function isAegisItem(name: string): boolean {
    return name === "item_ot_tw_aegis" || name === "item_aegis";
}

export function isExcludedArmoryItem(name: string): boolean {
    return name === "item_tpscroll" || isAegisItem(name);
}
