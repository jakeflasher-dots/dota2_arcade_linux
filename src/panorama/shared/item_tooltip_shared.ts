// Lean Item Potency tooltip formatter and custom item/relic icon helper (`src/panorama/shared/item_tooltip_shared.ts`).
import {
    ITEM_UI_MAP,
    evalItemPotencyValue,
    formatItemPotencyUiNum,
    lookupItemPotencyKeySpec,
    roundItemPotencyValue,
} from "./hud_catalog";
import { goldText, readTable } from "./number_wire";
import { BOSS_RELIC_BY_ITEM } from "../../vscripts/shared/boss_relics";
import { isValidS2rUri, setItemImg } from "./ui_helpers";

type CustomUriItemImage = ItemImage & { __otCustomUri?: string; __otRelic?: string };

export function readCommanderPotencyFracsUi(snapshot: NetworkedData<OtBodyForgeNetTable> | null): [number, number] {
    const bf = snapshot ?? readTable("ot_body_forge", "commander");
    if (!bf) return [0, 0];
    const direct =
        (bf.forged_item_potency_frac ?? (bf.forged_item_potency_pct ?? 0) / 100) +
        (bf.equip_item_potency_frac ?? (bf.equip_item_potency_pct ?? 0) / 100);
    return [direct, bf.attr_item_potency_frac ?? (bf.attr_item_potency_pct ?? 0) / 100];
}

/** Use the same full player value and boss coefficient as the server. */
export function itemTooltipValue(
    name: string,
    key: string,
    direct: number,
    attr: number,
    bossBase?: Readonly<Record<string, number>>,
): number {
    const base = ITEM_UI_MAP[name]?.base[key];
    if (!Number.isFinite(base)) return NaN;
    const spec = lookupItemPotencyKeySpec(name, key, false);
    const scaled = spec ? evalItemPotencyValue(base, direct, attr, spec) : base;
    const override = bossBase?.[key];
    if (override === undefined) return scaled;
    if (base === 0 || scaled === base) return override;
    const val = (override * scaled) / base;
    return spec ? roundItemPotencyValue(val, spec) : val;
}

/** Localized template renderer for inspected items, boss relics, and hover previews. */
export function renderItemTooltipText(
    raw: string,
    itemName: string,
    pNonAttr: number,
    pAttr: number,
    style: "native" | "dock",
    bossBase?: Readonly<Record<string, number>>,
): string {
    const meta = ITEM_UI_MAP[itemName];
    if (!meta || !raw || /\{[a-z]:[^}]+\}/.test(raw)) return "";
    let complete = true;
    const rendered = raw
        .replace(/\\n|\r?\n/g, "<br>")
        .replace(/([+-]?)%([a-zA-Z_]\w*)%(%%)?/g, (_m, sign: string, key: string, dblPct?: string) => {
            const value = itemTooltipValue(itemName, key, pNonAttr, pAttr, bossBase);
            if (!Number.isFinite(value)) {
                complete = false;
                return "";
            }
            const money = (meta.goldKeys?.indexOf(key) ?? -1) >= 0;
            const eff = money ? Math.floor(value) : value;
            const amount = sign ? Math.abs(eff) : eff;
            const prefix = sign && eff < 0 ? "-" : sign;
            const text = prefix + (money ? goldText(amount) : formatItemPotencyUiNum(amount)) + (dblPct ? "%" : "");
            return style === "native"
                ? `<span class="GameplayValues"><span class="GameplayVariable">${text}</span></span>`
                : `<font color='#FFD978'>${text}</font>`;
        })
        .replace(/%%/g, "%")
        .replace(/<h1>/gi, "<font color='#eee5c8'><b>")
        .replace(/<\/h1>\s*(?:<br\s*\/?>)?/gi, "</b></font><br>");
    return complete ? rendered : "";
}

function resolveToggleAwareItemIconUri(clean: string, baseUri: string, toggleState?: number): string {
    if (!baseUri) return "";
    if (clean === "item_ot_tw_berserkers_sabatons" && toggleState === 1) {
        return baseUri.replace("/berserkers_sabatons_png.vtex", "/berserkers_sabatons_active_png.vtex");
    }
    return baseUri;
}

/** Binds a standard item, custom icon item, or standalone Boss Relic texture onto a `DOTAItemImage`. */
export function setItemIconWithRelic(
    img: ItemImage | null,
    itemName: string,
    contextEntityIndex: ItemEntityIndex | number = -1 as ItemEntityIndex,
    toggleState?: number,
): void {
    if (!img) return;
    const ci = img as CustomUriItemImage;
    const clean = itemName || "";
    const relic = BOSS_RELIC_BY_ITEM[clean];
    if (relic) {
        if (ci.__otRelic === clean) return;
        setItemImg(img, "");
        img.SetImage("");
        ci.__otCustomUri = "";
        ci.__otRelic = clean;
        img.style.backgroundImage = `url("${relic.texture}")`;
        img.style.backgroundSize = "100% 100%";
        img.style.backgroundPosition = "center center";
        img.style.backgroundRepeat = "no-repeat";
        return;
    }
    if (ci.__otRelic) {
        ci.__otRelic = "";
        img.style.backgroundImage = "none";
    }
    if (!clean) {
        if (ci.__otCustomUri) {
            ci.__otCustomUri = "";
            img.SetImage("");
        }
        setItemImg(img, "");
        return;
    }
    const liveEnt =
        typeof contextEntityIndex === "number" &&
        contextEntityIndex > 0 &&
        Entities.IsValidEntity(contextEntityIndex as EntityIndex)
            ? contextEntityIndex
            : -1;
    const isLiveToggleTex =
        liveEnt > 0 && toggleState === undefined && clean === "item_ot_tw_berserkers_sabatons";
    const meta = ITEM_UI_MAP[clean];
    const resolvedUri =
        !isLiveToggleTex && meta?.iconUri ? resolveToggleAwareItemIconUri(clean, meta.iconUri, toggleState) : "";
    const customUri = resolvedUri && isValidS2rUri(resolvedUri) ? resolvedUri : "";
    if (ci.__otCustomUri && ci.__otCustomUri !== customUri) {
        ci.__otCustomUri = "";
        img.SetImage("");
        img.itemname = "";
    }
    setItemImg(img, clean, contextEntityIndex, toggleState);
    if (customUri && ci.__otCustomUri !== customUri) {
        ci.__otCustomUri = customUri;
        img.SetImage(customUri);
    }
}
