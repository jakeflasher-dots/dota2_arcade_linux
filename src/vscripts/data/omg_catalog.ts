/** Thin helper & barrel module over `omg_pool_generated.ts` (`0` Dota C++ globals, `0` `try/finally`). */

import {
    HERO_BIRTH_NORMALIZATION_OVERRIDES,
    HERO_NATIVE_SUB_ABILITIES,
    HERO_TWIN_FAMILY_ABILITIES,
    LINKED_COMPANIONS,
    NON_SPELLICON_ABILITY_FALLBACK_URIS,
    OMG_ABILITY_MAP,
    OMG_ABILITY_SPECS,
    PERMANENT_PURGE_MODIFIERS,
    type OmgAbilitySpec,
    type OmgRoleTag,
} from "./omg_pool_generated";

export {
    HERO_BIRTH_NORMALIZATION_OVERRIDES,
    HERO_NATIVE_SUB_ABILITIES,
    HERO_TWIN_FAMILY_ABILITIES,
    LINKED_COMPANIONS,
    NON_SPELLICON_ABILITY_FALLBACK_URIS,
    OMG_ABILITY_MAP,
    OMG_ABILITY_SPECS,
    PERMANENT_PURGE_MODIFIERS,
    type OmgAbilitySpec,
    type OmgRoleTag,
};

export function resolveAbilityIconUri(abilityName: string): string {
    if (abilityName === "") {
        return "s2r://panorama/images/hud/facets/innate_icon_large_png.vtex";
    }
    const spec = OMG_ABILITY_MAP[abilityName];
    if (spec !== undefined) {
        return spec.iconUri;
    }
    const fallback = NON_SPELLICON_ABILITY_FALLBACK_URIS[abilityName];
    if (fallback !== undefined) {
        return fallback;
    }
    return "s2r://panorama/images/spellicons/" + abilityName + "_png.vtex";
}

export function resolveFallbackBirthTier(
    category: OmgSlotCategory,
    slotIndexInCat: number,
    abilityName: string,
): 1 | 2 | 3 | 4 {
    const spec = OMG_ABILITY_MAP[abilityName];
    if (spec !== undefined) {
        return spec.tier;
    }
    if (category === "INNATE") {
        return 2;
    }
    if (category === "ULTIMATE") {
        return 2;
    }
    if (slotIndexInCat <= 0) {
        return 1;
    }
    if (slotIndexInCat === 1) {
        return 2;
    }
    return 3;
}
