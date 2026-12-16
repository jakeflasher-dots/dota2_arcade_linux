import { EQUIPMENT, type GuideItem } from "../generated/equipment";
import { evalItemPotencyValue, formatItemPotencyUiNum, lookupItemPotencyKeySpec }
    from "../../vscripts/shared/item_potency_specials_shared";
import { triadReductionPct } from "../../vscripts/shared/relic_math";

// A single read-only view. No economy calls, timers or hidden item entities.
const root = $.GetContextPanel();
const find = <T extends Panel = Panel>(id: string) => root.FindChildTraverse(id) as T;
const view = find("Guide");
const title = find<LabelPanel>("GearName");
const stats = find<LabelPanel>("GearStats");
const cast = find<LabelPanel>("GearCast");
const desc = find<LabelPanel>("GearText");
const art = find<ItemImage>("GearArt");
const relic = find("GearRelic");
const subtitle = find<LabelPanel>("GearRole");
const pageNumber = find<LabelPanel>("PageNumber");
const prev = find("PrevItems");
const next = find("NextItems");
const tabs = ["TP", "Neutral", "Gear", "Relics"] as const;
const details = ["Slot 15   ·   Passive", "Slot 16   ·   Active", "Slots 0–8   ·   Gear", "Boss relics"];
const cards = Array.from({ length: 12 }, (_, i) => ({
    button: find("Ref" + i), art: find<ItemImage>("RefIcon" + i),
    relic: find("RefRelic" + i), text: find<LabelPanel>("RefTitle" + i),
}));
let tab = 0;
let page = 0;
let marked = 0;
let displayed = -1;
const tabsUI = tabs.map(group => find("Tab" + group));
let direct = 0;
let attributes = 0;

// Evaluate the visible card only. A preview never equips the item or gives
// itself extra scaling from the stats the player would gain by equipping it.
function value(row: GuideItem, key: string): number {
    if (key === "effectiveDrPct") {
        return Math.round(10 * triadReductionPct(value(row, "baseDrPct"), value(row, "cycleDrPct"))) / 10;
    }
    const base = row.base[key];
    const rule = lookupItemPotencyKeySpec(row.item, key, false);
    const amount = rule ? evalItemPotencyValue(base, direct, attributes, rule) : base;
    return row.gold.includes(key) ? Math.floor(amount) : amount;
}

function format(row: GuideItem, template: string): string {
    return template.replace(/([+-]?)%([a-zA-Z_]\w*)%(%%)?/g, (_, sign: string, key: string, pct?: string) => {
        const n = value(row, key);
        const prefix = sign && n < 0 ? "-" : sign;
        const amount = formatItemPotencyUiNum(sign ? Math.abs(n) : n);
        const baseVal = key === "effectiveDrPct"
            ? Math.round(10 * triadReductionPct(row.base.baseDrPct, row.base.cycleDrPct)) / 10
            : row.base[key];
        const color = baseVal !== undefined && n !== baseVal ? "#77E9C0" : "#FFD479";
        return "<font color='" + color + "'>" + prefix + amount + (pct ? "%" : "") + "</font>";
    }).replace(/%%/g, "%");
}

export function updateGuidePotency(gear: number, invested: number): void {
    if (direct === gear && attributes === invested) return;
    direct = gear;
    attributes = invested;
    if (view.BHasClass("Shown")) inspect(displayed);
}

function inspect(index: number): void {
    const row = EQUIPMENT[tabs[tab]][page * cards.length + index];
    if (!row) return;
    displayed = index;
    const rank = row.tier ? "   ·   Tier " + row.tier : "";
    const potency = 100 * (direct + attributes);
    const basis = potency > 0 ? Math.round(potency * 10) / 10 + "% potency" : "Base values";
    subtitle.text = (row.blessing ? "Permanent blessing" : details[tab]) + rank + "   ·   " + basis;
    title.text = row.title;
    if (row.icon) relic.SwitchClass("art", row.icon);
    else art.itemname = row.item;
    stats.text = format(row, row.stats);
    stats.visible = !!row.stats;
    cast.text = format(row, row.cast);
    cast.visible = !!row.cast;
    desc.text = format(row, row.text);
}

function mark(index: number): void {
    cards[marked].button.RemoveClass("Marked");
    marked = index;
    cards[marked].button.AddClass("Marked");
    inspect(index);
}

function showPage(group: number, number: number): void {
    tab = group;
    page = number;
    const entries = EQUIPMENT[tabs[tab]];
    view.SetHasClass("RelicPage", tabs[tab] === "Relics");
    const count = Math.ceil(entries.length / cards.length);
    tabsUI.forEach((button, i) => button.SetHasClass("Marked", i === tab));
    cards.forEach((card, i) => {
        const row = entries[page * cards.length + i];
        card.button.visible = !!row;
        if (!row) return;
        if (row.icon) card.relic.SwitchClass("art", row.icon);
        else card.art.itemname = row.item;
        card.text.text = row.title;
    });
    prev.enabled = page > 0;
    next.enabled = page + 1 < count;
    pageNumber.text = (page + 1) + " / " + count;
    mark(0);
}

export function showEquipment(): void {
    showPage(tab, page);
}
tabsUI.forEach((button, i) => button.SetPanelEvent("onactivate", () => showPage(i, 0)));
cards.forEach((card, i) => {
    card.button.SetPanelEvent("onactivate", () => mark(i));
    card.button.SetPanelEvent("onmouseover", () => inspect(i));
    card.button.SetPanelEvent("onmouseout", () => inspect(marked));
});
prev.SetPanelEvent("onactivate", () => showPage(tab, page - 1));
next.SetPanelEvent("onactivate", () => showPage(tab, page + 1));
