// Tavern Arena HUD entrypoint: Testbar, Body Forge, DPS Meter, Selected Stats/Effects & Native HUD Sync (`hud_tavern.ts`)

import { readTable } from "./shared/number_wire";
import { show, subGameEvent, subNetTable } from "./shared/ui_helpers";
import {
    initBodyForgeEvents,
    renderBodyForge,
    renderHeroExtraStatsCard,
    setBodyForgeOpen,
    syncBodyForgeEntryBadges,
} from "./tavern/body_forge_panel";
import { DUI, P, S, TAVERN_HUD_ID, tSched, tavernBootGen } from "./tavern/dom_and_state";
import { initDpsAndTestbarEvents, renderDps, renderTestbar } from "./tavern/dps_meter";
import {
    ensureShopSyncLoop,
    initNativeAbilityTooltipHooks,
    onSavantBank,
    refreshNativeSelection,
    syncNativeGoldButtonDisplay,
    syncNativeHudMutatedIconsDeferred,
    syncNativeHudUnitName,
    syncRootHudLayoutClasses,
} from "./tavern/native_hud";
import {
    findDotaHudRoot,
    getLocalCommanderEntIndex,
    isCombatActive,
    isCommanderPickerCoveringScreen,
    isWarRoomCoveringScreen,
    registerBottomHudRestoredHook,
    registerHeroExtraStatsSyncHook,
    registerTavernVisibilityHook,
    syncNativeBottomHudLease,
} from "./tavern/predicates_and_coords";
import {
    allowSelectedEffects,
    markEffectsChanged,
    onSelectedEffects,
    syncEffectPhase,
} from "./tavern/selected_effects";
import { renderSelectionStats } from "./tavern/selected_stats";

for (const e of [
    DUI.DOTA_DEFAULT_UI_TOP_TIMEOFDAY,
    DUI.DOTA_DEFAULT_UI_TOP_BAR_BACKGROUND,
    DUI.DOTA_DEFAULT_UI_TOP_HEROES,
    DUI.DOTA_DEFAULT_UI_INVENTORY_QUICKBUY,
    DUI.DOTA_DEFAULT_UI_INVENTORY_COURIER,
    DUI.DOTA_DEFAULT_UI_INVENTORY_PROTECT,
    DUI.DOTA_DEFAULT_UI_SHOP_SUGGESTEDITEMS,
    DUI.DOTA_DEFAULT_UI_FLYOUT_SCOREBOARD,
    DUI.DOTA_DEFAULT_UI_QUICK_STATS,
    DUI.DOTA_DEFAULT_UI_KILLCAM,
    DUI.DOTA_DEFAULT_UI_AGHANIMS_STATUS,
]) {
    GameUI.SetDefaultUIEnabled(e, false);
}
for (const e of [
    DUI.DOTA_DEFAULT_UI_ACTION_MINIMAP,
    DUI.DOTA_DEFAULT_UI_ACTION_PANEL,
    DUI.DOTA_DEFAULT_UI_INVENTORY_PANEL,
    DUI.DOTA_DEFAULT_UI_INVENTORY_ITEMS,
    DUI.DOTA_DEFAULT_UI_INVENTORY_SHOP,
    DUI.DOTA_DEFAULT_UI_INVENTORY_GOLD,
]) {
    GameUI.SetDefaultUIEnabled(e, true);
}

function syncTavernVisibility(): void {
    const pickerOpen = isCommanderPickerCoveringScreen();
    const warRoomOpen = isWarRoomCoveringScreen();
    const endPhase = S.currentPhase === "DEFEAT" || S.currentPhase === "VICTORY";
    const baseChrome = !pickerOpen && !warRoomOpen;
    show(P.roundPill, baseChrome);
    show(P.rightCol, baseChrome && !endPhase);
    show(P.bodyForgeModal, baseChrome && S.bodyForgeOpen);
    renderHeroExtraStatsCard(false);
    allowSelectedEffects(baseChrome && !endPhase && !S.bodyForgeOpen);
    syncNativeBottomHudLease();
}

function onStateUpdated(st: NetworkedData<OtStateNetTable> | null | undefined): void {
    if (!st) return;
    if (st.rev !== undefined && st.rev > 0 && st.rev <= S.lastStateRev) return;
    if (st.rev !== undefined) S.lastStateRev = st.rev;

    S.lastState = st;
    S.currentPhase = st.phase || "PREP";
    S.currentSubphase = st.combat_subphase || "";

    if (S.bodyForgeOpen && S.currentPhase !== "PREP") {
        setBodyForgeOpen(false);
    }

    renderTestbar(st);
    syncBodyForgeEntryBadges();
    syncTavernVisibility();
    syncEffectPhase();
    renderSelectionStats(st);
    if (S.bodyForgeOpen) renderBodyForge(S.lastBodyForgeData, true);
    renderHeroExtraStatsCard(false);
    syncNativeGoldButtonDisplay();
    syncNativeHudUnitName(findDotaHudRoot(), getLocalCommanderEntIndex());
}

function onCombatTickChanged(data: NetworkedData<OtCombatTickPayload> | null | undefined): void {
    if (!data) return;
    if (data.rev > 0 && data.rev <= S.lastCombatTickRev) return;
    S.lastCombatTickRev = data.rev;
    S.lastCombatTick = data;
    if (isCombatActive()) {
        renderSelectionStats(data);
    }
    syncNativeHudUnitName(findDotaHudRoot(), getLocalCommanderEntIndex());
}

function onOmgUpdated(data: NetworkedData<OtOmgNetTable> | null | undefined): void {
    if (!data) return;
    if (data.rev > 0 && data.rev <= S.lastOmgTopRev) return;
    S.lastOmgTopRev = data.rev;
    S.lastOmgTopData = data;
    syncNativeHudMutatedIconsDeferred();
}

function onOmgUpgradesUpdated(
    data: NetworkedData<OtOmgUpgradesNetTable> | null | undefined,
    force = false,
): void {
    if (!data) return;
    if (!force && typeof data.rev === "number" && data.rev > 0 && data.rev <= S.lastOmgUpgradesRev) return;
    if (typeof data.rev === "number" && data.rev > 0) S.lastOmgUpgradesRev = data.rev;
    S.lastOmgUpgradesData = data;
    renderHeroExtraStatsCard(false);
}

registerTavernVisibilityHook(syncTavernVisibility);
registerHeroExtraStatsSyncHook(() => renderHeroExtraStatsCard(false));
registerBottomHudRestoredHook(() => {
    S.lastSyncedNativeGold = -1;
    tSched(0.05, () => {
        if (!S.lastBottomHudHidden) syncNativeGoldButtonDisplay(true);
    });
});

initBodyForgeEvents();
initDpsAndTestbarEvents();
initNativeAbilityTooltipHooks();

subNetTable(TAVERN_HUD_ID, tavernBootGen, "ot_state", (_t, key, data) => {
    if (key === "status") {
        onStateUpdated(data as NetworkedData<OtStateNetTable>);
    } else if (key === "combat_tick") {
        onCombatTickChanged(data as NetworkedData<OtCombatTickPayload>);
    } else if (key === "selected_effects") {
        onSelectedEffects(data as NetworkedData<OtSelectedEffects>);
    }
});
subNetTable(TAVERN_HUD_ID, tavernBootGen, "ot_omg", (_t, key, data) => {
    if (key === "current") onOmgUpdated(data as NetworkedData<OtOmgNetTable>);
    else if (key === "savant") onSavantBank(data as NetworkedData<OtSavantBank>);
});
subNetTable(TAVERN_HUD_ID, tavernBootGen, "ot_omg_upgrades", (_t, key, data) => {
    if (key === "commander") onOmgUpgradesUpdated(data);
});
subNetTable(TAVERN_HUD_ID, tavernBootGen, "ot_combat_stats", (_t, key, data) => {
    if (key === "live") renderDps(data);
});
subNetTable(TAVERN_HUD_ID, tavernBootGen, "ot_body_forge", (_t, key, data) => {
    if (key !== "commander") return;
    renderBodyForge(data);
    renderSelectionStats();
});

subGameEvent(TAVERN_HUD_ID, tavernBootGen, "dota_player_update_selected_unit", () => {
    refreshNativeSelection();
    renderHeroExtraStatsCard(false);
    syncNativeHudMutatedIconsDeferred();
});
subGameEvent(TAVERN_HUD_ID, tavernBootGen, "dota_player_update_query_unit", () => {
    refreshNativeSelection();
    renderHeroExtraStatsCard(false);
    syncNativeHudMutatedIconsDeferred();
});
subGameEvent(TAVERN_HUD_ID, tavernBootGen, "dota_force_portrait_update", refreshNativeSelection);
subGameEvent(TAVERN_HUD_ID, tavernBootGen, "dota_portrait_unit_modifiers_changed", () => {
    markEffectsChanged();
    refreshNativeSelection();
});
subGameEvent(TAVERN_HUD_ID, tavernBootGen, "dota_ability_changed", syncNativeHudMutatedIconsDeferred);
subGameEvent(TAVERN_HUD_ID, tavernBootGen, "dota_hero_ability_points_changed", syncNativeHudMutatedIconsDeferred);
subGameEvent(TAVERN_HUD_ID, tavernBootGen, "game_rules_state_change", () => {
    if (Game.GameStateIsAfter(DOTA_GameState.DOTA_GAMERULES_STATE_HERO_SELECTION)) {
        syncTavernVisibility();
        syncNativeGoldButtonDisplay(true);
        tSched(0.1, () => syncNativeGoldButtonDisplay(true));
    }
});

function syncInitialHud(): void {
    const st = readTable("ot_state", "status");
    if (st) onStateUpdated(st);
    else {
        renderTestbar(null);
        syncTavernVisibility();
    }
    syncRootHudLayoutClasses(findDotaHudRoot(), true);
    syncEffectPhase(true);
    onSelectedEffects(readTable("ot_state", "selected_effects"));
    renderSelectionStats(st ?? undefined);
    const tick = readTable("ot_state", "combat_tick");
    if (tick && isCombatActive()) onCombatTickChanged(tick);
    onOmgUpdated(readTable("ot_omg", "current"));
    onSavantBank(readTable("ot_omg", "savant"));
    onOmgUpgradesUpdated(readTable("ot_omg_upgrades", "commander"), true);
    renderBodyForge(readTable("ot_body_forge", "commander"), S.bodyForgeOpen);
    renderSelectionStats();
    renderHeroExtraStatsCard(false);
    renderDps(readTable("ot_combat_stats", "live"));
    ensureShopSyncLoop();
}

syncInitialHud();
tSched(1.0, syncInitialHud);
