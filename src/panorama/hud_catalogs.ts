import { HUD_CATALOG_REVISION } from "./generated/catalog_revision_generated";
import type { CatalogConfig } from "./shared/hud_catalog";

// esbuild resolves this literal import into a lazy initializer in the
// standalone IIFE. Both HUD layouts include the IIFE before their entrypoint.
declare function require(path: "./shared/hud_catalog_data"): typeof import("./shared/hud_catalog_data");
const config = GameUI.CustomUIConfig() as CatalogConfig;
if (config.__otCatalog?.revision !== HUD_CATALOG_REVISION) {
    config.__otCatalog = {
        revision: HUD_CATALOG_REVISION,
        values: require("./shared/hud_catalog_data"),
    };
}
