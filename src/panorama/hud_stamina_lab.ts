// Stamina Lab Panorama HUD entrypoint (`src/panorama/hud_stamina_lab.ts`)
// Single top-level bundle coordinating static DOM, NetTable state, C->S controls, and event-driven rendering.

import { bindAllActions, sendHandshake } from "./lab/actions";
import { panCameraTo } from "./lab/camera";
import { resolveDom } from "./lab/dom";
import { initStaticLabels, refocusStage, renderDirty } from "./lab/renderers";
import {
    initState,
    isBootGenCurrent,
    scheduleGuarded,
    setActiveTab,
    setDrawerOpen,
    state,
    trackEventListener,
} from "./lab/state";

function configureDefaultDotaUi(): void {
    if (typeof DotaDefaultUIElement_t === "undefined") return;
    const ui = DotaDefaultUIElement_t;
    // Re-enable the stock lower HUD explicitly. Panorama can retain prior flags across a reload.
    // The selected fighter supplies the portrait, vitals, status icons and passive tooltips.
    for (const part of [
        ui.DOTA_DEFAULT_UI_ACTION_PANEL,
        ui.DOTA_DEFAULT_UI_ACTION_MINIMAP,
        ui.DOTA_DEFAULT_UI_INVENTORY_PANEL,
        ui.DOTA_DEFAULT_UI_INVENTORY_SHOP,
        ui.DOTA_DEFAULT_UI_INVENTORY_ITEMS,
        ui.DOTA_DEFAULT_UI_INVENTORY_QUICKBUY,
        ui.DOTA_DEFAULT_UI_INVENTORY_COURIER,
        ui.DOTA_DEFAULT_UI_INVENTORY_PROTECT,
        ui.DOTA_DEFAULT_UI_INVENTORY_GOLD,
        ui.DOTA_DEFAULT_UI_SHOP_SUGGESTEDITEMS,
        ui.DOTA_DEFAULT_UI_QUICK_STATS,
        ui.DOTA_DEFAULT_UI_AGHANIMS_STATUS,
    ]) {
        if (typeof part === "number") GameUI.SetDefaultUIEnabled(part, true);
    }
    for (const part of [
        ui.DOTA_DEFAULT_UI_TOP_TIMEOFDAY,
        ui.DOTA_DEFAULT_UI_TOP_HEROES,
        ui.DOTA_DEFAULT_UI_TOP_BAR_BACKGROUND,
        ui.DOTA_DEFAULT_UI_TOP_BAR_RADIANT_TEAM,
        ui.DOTA_DEFAULT_UI_TOP_BAR_DIRE_TEAM,
        ui.DOTA_DEFAULT_UI_TOP_BAR_SCORE,
        ui.DOTA_DEFAULT_UI_FLYOUT_SCOREBOARD,
        ui.DOTA_DEFAULT_UI_KILLCAM,
    ]) {
        if (typeof part === "number") GameUI.SetDefaultUIEnabled(part, false);
    }
}

let bootStage = "resolve";
function boot(): void {
    const dom = resolveDom();
    bootStage = "labels";
    initStaticLabels(dom);
    bootStage = "input";
    bindAllActions(dom);
    bootStage = "subscriptions";
    let first = true;
    initState((dirty) => {
        if (first) {
            first = false;
            try {
                renderDirty(dom, dirty);
                dom.root.RemoveClass("SlWaiting");
            } catch (error) {
                $.Msg("[SL_HUD] first render ", String(error), (error as Error).stack);
                throw error;
            }
            return;
        }
        renderDirty(dom, dirty);
    });

    // Keep the existing read-only VConsole inspection hook.
    const uiInspectEvId = GameEvents.Subscribe("sl_ui_inspect" as never, (raw: unknown) => {
        if (!isBootGenCurrent() || !raw || typeof raw !== "object") return;
        const payload = raw as { open?: unknown; tab?: unknown };
        if (payload.open === 0 || payload.open === 1) {
            setDrawerOpen(payload.open === 1);
        }
        if (payload.tab === "match" || payload.tab === "defense" || payload.tab === "diag" || payload.tab === "report") {
            setActiveTab(payload.tab);
        }
    });
    trackEventListener(uiInspectEvId);

    // The server can refocus the active stage or pan directly onto a demolished Fortress Heart.
    const cameraFrameEvId = GameEvents.Subscribe("sl_camera_frame" as never, (raw: unknown) => {
        if (!isBootGenCurrent()) return;
        if (raw && typeof raw === "object") {
            const payload = raw as SlCameraFramePayload;
            if (
                typeof payload.x === "number" &&
                typeof payload.y === "number" &&
                typeof payload.z === "number"
            ) {
                panCameraTo(
                    payload.x,
                    payload.y,
                    payload.z,
                    typeof payload.duration === "number" ? payload.duration : 0.5,
                );
                return;
            }
        }
        refocusStage();
    });
    trackEventListener(cameraFrameEvId);

    // Recover server epoch & lastAcceptedRequestId on boot or HUD reload.
    sendHandshake();
    // Guarded one-shot retries only if NetTable snapshot has not yet arrived during initial map boot.
    scheduleGuarded(0.6, () => {
        if (!state.settings) sendHandshake();
    });
    scheduleGuarded(1.8, () => {
        if (!state.settings) sendHandshake();
    });
    bootStage = "native HUD";
    configureDefaultDotaUi();
}

// Direct launches can deliver the script before the XML tree has finished parenting its controls.
$.Schedule(0, () => {
    try {
        boot();
    } catch (error) {
        $.Msg("[SL_HUD] ", bootStage, " ", String(error), (error as Error).stack);
        throw error;
    }
});
