/** Leave the central Dota HUD intact and fit Lotus into the space to its left. */
const root = $.GetContextPanel();
const card = root.FindChildTraverse("UnitPreview")!;
let center: Panel | null = null;
let pending = false;
let lastWidth = 0;

function fitPreview(): void {
    pending = false;
    if (!root.IsValid()) return;
    if (!center?.IsValid()) {
        let hud = root;
        while (hud.GetParent() && hud.id !== "Hud" && hud.paneltype !== "DOTAHud") hud = hud.GetParent()!;
        center = hud.FindChildTraverse("center_block");
    }
    const scale = root.actualuiscale_x || Game.GetScreenHeight() / 1080;
    // The block includes both flares, portrait, abilities and inventory. Before
    // Dota lays it out, reserve the width of a six-ability bar with an innate.
    const left = center && center.actuallayoutwidth > 0 ? center.GetPositionWithinWindow().x / scale : 0;
    const edge = left > 0 ? left : Game.GetScreenWidth() / (2 * scale) - 520;
    // Leave the card's 26px left margin and 24px for its shadow and HUD trim.
    const width = Math.min(544, Math.floor(edge - 26 - 24));
    if (width === lastWidth) return;
    lastWidth = width;
    card.SetHasClass("Compact", width < 470);
    card.SetHasClass("Narrow", width < 380);
    card.style.maxWidth = Math.max(332, width) + "px";
    // Below the encounter card's natural width, scale its whole layout so
    // all four value columns and the complete equipment row still fit.
    card.style.uiScale = Math.min(100, Math.max(1, Math.floor(100 * width / 332))) + "%";
}

export function requestHudFit(): void {
    if (pending) return;
    pending = true;
    $.Schedule(0, fitPreview);
}

export function overHeroHud(x: number, y: number): boolean {
    if (!center?.IsValid()) return false;
    const pos = center.GetPositionWithinWindow();
    // The top 200px of center_block are empty layout padding in hud_reborn.
    return x >= pos.x && x < pos.x + center.actuallayoutwidth &&
        y >= pos.y + 200 * center.actualuiscale_y && y < pos.y + center.actuallayoutheight;
}

export function enableHeroHud(): void {
    const ui = DotaDefaultUIElement_t;
    for (const part of [
        ui.DOTA_DEFAULT_UI_ACTION_PANEL, ui.DOTA_DEFAULT_UI_AGHANIMS_STATUS,
        ui.DOTA_DEFAULT_UI_INVENTORY_PANEL, ui.DOTA_DEFAULT_UI_INVENTORY_ITEMS,
    ]) {
        if (typeof part === "number") GameUI.SetDefaultUIEnabled(part, true);
    }
    for (const part of [
        ui.DOTA_DEFAULT_UI_TOP_TIMEOFDAY, ui.DOTA_DEFAULT_UI_TOP_HEROES, ui.DOTA_DEFAULT_UI_TOP_BAR_BACKGROUND,
        ui.DOTA_DEFAULT_UI_TOP_BAR_RADIANT_TEAM, ui.DOTA_DEFAULT_UI_TOP_BAR_DIRE_TEAM, ui.DOTA_DEFAULT_UI_TOP_BAR_SCORE,
        ui.DOTA_DEFAULT_UI_ACTION_MINIMAP, ui.DOTA_DEFAULT_UI_INVENTORY_SHOP, ui.DOTA_DEFAULT_UI_INVENTORY_QUICKBUY,
        ui.DOTA_DEFAULT_UI_INVENTORY_COURIER, ui.DOTA_DEFAULT_UI_INVENTORY_PROTECT, ui.DOTA_DEFAULT_UI_INVENTORY_GOLD,
        ui.DOTA_DEFAULT_UI_SHOP_SUGGESTEDITEMS, ui.DOTA_DEFAULT_UI_FLYOUT_SCOREBOARD, ui.DOTA_DEFAULT_UI_QUICK_STATS,
    ]) {
        if (typeof part === "number") GameUI.SetDefaultUIEnabled(part, false);
    }

    // Coalesce changes to the native bar. No repeating timer or per-frame layout reads.
    for (const event of [
        "game_rules_state_change", "dota_player_update_selected_unit", "dota_player_update_query_unit",
        "dota_ability_changed", "dota_hud_skin_changed", "hud_flip_changed", "gameui_hidden",
    ] as const) GameEvents.Subscribe(event, requestHudFit);
    requestHudFit();
}
