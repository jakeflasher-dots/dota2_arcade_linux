import { HUD_CATALOG_REVISION } from "../generated/catalog_revision_generated";
export type { ItemUiSpec } from "../generated/items_ui_generated";

export type CatalogConfig = OtCustomUIConfig & {
    __otCatalog?: { revision: string; values: typeof import("./hud_catalog_data") };
};

const catalog = (GameUI.CustomUIConfig() as CatalogConfig).__otCatalog;
if (!catalog || catalog.revision !== HUD_CATALOG_REVISION) {
    throw new Error("Missing or stale Tavern HUD catalogs");
}
export const {
    ITEM_UI_MAP, BASE_DAMAGE, ABILITY_GOLD_FIELDS,
    GENERATED_COMPANION_TO_PARENT_MAP, GENERATED_HERO_BIRTH_ABILITY_META,
    GENERATED_PARENT_TO_COMPANIONS_MAP, HERO_TWIN_FAMILY_ABILITIES, LINKED_COMPANIONS,
    NON_SPELLICON_ABILITY_FALLBACK_URIS, OMG_ABILITY_MAP, OVERHAUL_UI_IDS_BY_ABILITY,
    OVERHAUL_UI_RUNTIME_BY_TARGET, OVERHAUL_UI_SPECS_BY_ID, resolveAbilityIconUri,
    CUSTOM_ITEM_POTENCY_CFG_GEN, evalItemPotencyValue, formatItemPotencyUiNum, lookupItemPotencyKeySpec,
    roundItemPotencyValue,
} = catalog.values;
