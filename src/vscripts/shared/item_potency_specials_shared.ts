/**
 * `@both` (Server LuaJIT + Client Modifier VM) & Panorama V8 declarative `item_potency` (`器威`)
 * special-value evaluation math (`src/vscripts/shared/item_potency_specials_shared.ts`).
 *
 * Uses ONLY `Math.abs`, `Math.floor`, `Math.max`, and `Math.min` (`0` server imports, `0` Lua `math.*` globals)
 * so Server gameplay, Client C++ `DOTAAbilityTooltip`, and Panorama unequipped tooltips match `1:1`.
 */

import {
    CUSTOM_ITEM_POTENCY_CFG_GEN,
    ITEM_POTENCY_SPECS_GEN,
    type ItemPotencyKeySpec,
    type ItemPotencyModeCode,
    type ItemPotencyRoundCode,
} from "./item_potency_specials_generated";

export {
    CUSTOM_ITEM_POTENCY_CFG_GEN,
    ITEM_POTENCY_SPECS_GEN,
    type ItemPotencyKeySpec,
    type ItemPotencyModeCode,
    type ItemPotencyRoundCode,
};

export const ITEM_POT_MODE_BOTH: ItemPotencyModeCode = 0;
export const ITEM_POT_MODE_OFFSET: ItemPotencyModeCode = 1;
export const ITEM_POT_MODE_CLIENT_ONLY: ItemPotencyModeCode = 2;
export const ITEM_POT_MODE_INVERSE: ItemPotencyModeCode = 3;

export const ITEM_POT_ROUND_INT: ItemPotencyRoundCode = 0;
export const ITEM_POT_ROUND_TENTHS: ItemPotencyRoundCode = 1;
export const ITEM_POT_ROUND_HUNDREDTHS: ItemPotencyRoundCode = 2;

export function roundItemPotencyValue(raw: number, spec: ItemPotencyKeySpec): number {
    if (raw === 0) {
        return 0;
    }
    const sign = raw < 0 ? -1 : 1;
    const mag = Math.abs(raw);
    if (spec.rnd === ITEM_POT_ROUND_HUNDREDTHS) {
        const rounded = Math.floor(mag * 100.0 + 0.5) / 100.0;
        return rounded === 0 ? 0 : sign * rounded;
    }
    if (spec.rnd === ITEM_POT_ROUND_TENTHS) {
        const rounded = Math.floor(mag * 10.0 + 0.5) / 10.0;
        return rounded === 0 ? 0 : sign * rounded;
    }
    const rounded = Math.floor(mag + 0.5);
    return rounded === 0 ? 0 : sign * rounded;
}

export function hasAnyItemPotencySpecs(itemName: string): boolean {
    return CUSTOM_ITEM_POTENCY_CFG_GEN.enabled && itemName !== "" && ITEM_POTENCY_SPECS_GEN[itemName] !== undefined;
}

export function lookupItemPotencyKeySpec(
    itemName: string,
    specialKey: string,
    isServerVm: boolean,
): ItemPotencyKeySpec | undefined {
    if (!CUSTOM_ITEM_POTENCY_CFG_GEN.enabled || itemName === "" || specialKey === "") {
        return undefined;
    }
    const byItem = ITEM_POTENCY_SPECS_GEN[itemName];
    if (byItem === undefined) {
        return undefined;
    }
    const spec = byItem[specialKey];
    if (spec === undefined || (isServerVm && spec.m === ITEM_POT_MODE_CLIENT_ONLY)) {
        return undefined;
    }
    return spec;
}

export function evalItemPotencyValue(
    base: number,
    pNonAttrFrac: number,
    pAttrFrac: number,
    spec: ItemPotencyKeySpec,
): number {
    if (base === 0) {
        return 0;
    }
    const nonAttr = pNonAttrFrac > 0 ? pNonAttrFrac : 0;
    const attr = pAttrFrac > 0 ? pAttrFrac : 0;
    const effFrac = nonAttr + spec.w * attr;
    if (effFrac <= 0) {
        return base;
    }

    let raw: number;
    if (spec.m === ITEM_POT_MODE_OFFSET) {
        const excess = base - spec.off;
        if (excess <= 0) {
            return base;
        }
        raw = spec.off + excess * (1.0 + effFrac);
    } else if (spec.m === ITEM_POT_MODE_INVERSE) {
        // Smaller magnitudes are better for delays, trigger counts and costs.
        // A per-key floor replaces the default. Never make a cheap item worse.
        const magnitude = Math.abs(base);
        const lower = spec.cap > 0 ? spec.cap : magnitude * CUSTOM_ITEM_POTENCY_CFG_GEN.inverseFloorRatio;
        const minValue = spec.rnd === ITEM_POT_ROUND_INT ? Math.max(1, lower) : lower;
        const value = Math.max(Math.min(magnitude, minValue), magnitude / (1 + effFrac));
        raw = base < 0 ? -value : value;
    } else {
        raw = base * (1.0 + effFrac);
    }

    let effCap: number | undefined;
    if (spec.m !== ITEM_POT_MODE_INVERSE && spec.cap > 0) {
        const absBase = Math.abs(base);
        effCap = absBase > spec.cap ? absBase : spec.cap;
        if (base > 0) {
            if (raw > effCap) {
                raw = effCap;
            }
        } else {
            if (raw < -effCap) {
                raw = -effCap;
            }
        }
    }

    let val = roundItemPotencyValue(raw, spec);
    if (effCap !== undefined && Math.abs(val) > effCap) {
        const mult = spec.rnd === ITEM_POT_ROUND_INT ? 1 : spec.rnd === ITEM_POT_ROUND_TENTHS ? 10 : 100;
        const clamped = Math.floor(effCap * mult + 1e-9) / mult;
        val = clamped === 0 ? 0 : val < 0 ? -clamped : clamped;
    }
    return val;
}

export function formatItemPotencyUiNum(val: number): string {
    const thousandths = Math.floor(Math.abs(val) * 1000 + 0.5);
    if (thousandths === 0) {
        return "0";
    }
    const signPrefix = val < 0 ? "-" : "";
    return `${signPrefix}${thousandths / 1000}`;
}
