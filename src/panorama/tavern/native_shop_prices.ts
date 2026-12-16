/** Native F4 shop renders exact catalog integer prices directly. Only search/filter rows
 * tagged `.NeutralItem` (historical items using a neutral KV template) hide `#ItemCost`. */
import { goldText } from "../shared/number_wire";
import { purchasePrice } from "../shared/shop_amounts";
import { setText } from "../shared/ui_helpers";
import { S, tSched, uiCfg } from "./dom_and_state";

const SEARCH_ROOTS = ["SearchResults", "ShopFilterResults"] as const;

type NeutralCostLabel = LabelPanel & { __otNeutralCost?: boolean };

export function syncShopPrices(open: boolean): void {
    const root = S.cachedShopRoot;
    if (!open || !root?.IsValid()) return;
    for (let j = 0; j < SEARCH_ROOTS.length; j++) {
        const list = root.FindChildTraverse(SEARCH_ROOTS[j])?.FindChild("SearchResultsContents");
        if (!list?.IsValid()) continue;
        const count = list.GetChildCount();
        for (let i = 0; i < count; i++) {
            const row = list.GetChild(i);
            if (!row?.IsValid()) continue;
            const isNeutral = row.BHasClass("NeutralItem");
            const label = row.FindChild("ItemCost") as NeutralCostLabel | null;
            if (!label?.IsValid()) continue;
            if (!isNeutral && !label.__otNeutralCost) continue;
            const image = (row.FindChild("ItemImage") ?? row.FindChildTraverse("ItemImage")) as ItemImage | null;
            const price = image?.IsValid() ? purchasePrice(image.itemname) : undefined;
            if (isNeutral) {
                if (price !== undefined && price > 0) {
                    label.__otNeutralCost = true;
                    label.style.visibility = "visible";
                    setText(label, `${goldText(price)} 金`);
                } else {
                    label.style.visibility = null;
                    if (label.__otNeutralCost) setText(label, "");
                }
            } else {
                label.style.visibility = null;
                setText(label, price !== undefined && price > 0 ? goldText(price) : "");
            }
        }
    }
}

export function installPriceHooks(): void {
    const cfg = uiCfg as typeof uiCfg & {
        __otReleasePrices?: () => void;
        __otRefreshNeutralSearch?: () => void;
        __otNeutralSearchHooked?: boolean;
    };
    cfg.__otReleasePrices?.();
    cfg.__otReleasePrices = undefined;
    cfg.__otRefreshNeutralSearch = () => tSched(0, () => syncShopPrices(Game.IsShopOpen()));
    if (cfg.__otNeutralSearchHooked) return;
    cfg.__otNeutralSearchHooked = true;
    $.RegisterForUnhandledEvent("DOTAShopToggleShopFilter", () => cfg.__otRefreshNeutralSearch?.());
    $.RegisterForUnhandledEvent("TextEntryChanged", (input: Panel) => {
        if (input?.id === "SearchTextEntry") cfg.__otRefreshNeutralSearch?.();
    });
}
