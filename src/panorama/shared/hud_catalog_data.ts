// Only immutable catalog data and pure calculations belong here. No
// references to a HUD root, entity, player, language or active run.
export { ITEM_UI_MAP } from "../generated/items_ui_generated";
export { BASE_DAMAGE } from "../../vscripts/shared/ability_amounts_generated";
export {
    ABILITY_GOLD_FIELDS, GENERATED_COMPANION_TO_PARENT_MAP, GENERATED_HERO_BIRTH_ABILITY_META,
    GENERATED_PARENT_TO_COMPANIONS_MAP, HERO_TWIN_FAMILY_ABILITIES, LINKED_COMPANIONS,
    NON_SPELLICON_ABILITY_FALLBACK_URIS, OMG_ABILITY_MAP, OVERHAUL_UI_IDS_BY_ABILITY,
    OVERHAUL_UI_RUNTIME_BY_TARGET, OVERHAUL_UI_SPECS_BY_ID, resolveAbilityIconUri,
} from "../generated/omg_ui_generated";
export {
    CUSTOM_ITEM_POTENCY_CFG_GEN, evalItemPotencyValue, formatItemPotencyUiNum, lookupItemPotencyKeySpec,
    roundItemPotencyValue,
} from "../../vscripts/shared/item_potency_specials_shared";
