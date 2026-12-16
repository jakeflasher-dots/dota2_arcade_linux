import { ITEM_UI_MAP } from "./hud_catalog";
import { goldText } from "./number_wire";

export function purchasePrice(name: string): number | undefined {
    return ITEM_UI_MAP[name]?.purchaseGold;
}

export function differenceText(a: number, b: number): string {
    return goldText(Math.floor(a) - Math.floor(b));
}
