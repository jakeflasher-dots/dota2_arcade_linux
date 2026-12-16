import { readTable } from "./shared/number_wire";
// Layer 3: Commander round loot, Skill Bazaar and Passive Boss Relics (`hud_omg_forge.ts`)

import { BALANCE_UI } from "./generated/balance_ui_generated";
import { formatExtraSlotsAutoRuleShort } from "./shared/omg_auto_level";
import {
    bindSharedFunctionKey,
    bindStatLegendTooltip,
    bindTooltipTitle,
    canOpenWarRoomInPhase,
    cls as fCls,
    dismissAllTavernTooltips,
    refreshActiveHover,
    setText as fText,
    show as fShow,
    subGameEvent,
    subNetTable,
} from "./shared/ui_helpers";
import {
    FP,
    S,
    WARROOM_HUD_ID,
    forgeRoot,
    hideAllTooltips,
    notifyPeerWarRoomState,
    renderWarRoomExtraStats,
    renderWarRoomHeader,
    resetSlotDragGhost,
    sharedUi,
    warroomBootGen,
} from "./warroom/dom_and_state";
import { hasRoundLoot, initAbilityLootEvents, renderAbilityLoot } from "./warroom/ability_loot";
import {
    closeRelicPicker,
    initBossRelicsDockEvents,
    renderBossRelicsDock,
} from "./warroom/boss_relics_dock";
import { initOmgSanctumEvents, renderForgeMarketAndLoadout } from "./warroom/omg_sanctum";
import { initBazaarEvents, renderTimewarpedShelf } from "./warroom/timewarp_bazaar";

function isForgeTabAllowedNow(
    phaseOverride?: string,
    stateOverride?: NetworkedData<OtStateNetTable> | null,
): boolean {
    if (Game.GetState() < DOTA_GameState.DOTA_GAMERULES_STATE_PRE_GAME) return false;
    const st = stateOverride !== undefined ? stateOverride : S.lastStateData;
    if (!st) return false;
    const ph = phaseOverride ?? st.phase;
    // Passing a reward remains possible during a respawn, even without a live hero.
    if (ph === "ABILITY_REWARD") return true;
    if (sharedUi.otIsCommanderPickerOpen?.() === true) return false;
    if (st.commander_locked !== 1 && (st.commander_entindex ?? -1) <= 0) return false;
    return canOpenWarRoomInPhase(ph);
}

function syncWarRoomShellVisibility(): void {
    const forgeAllowed = isForgeTabAllowedNow();
    const showFullShell = S.drawerOpen && forgeAllowed;

    fShow(FP.drawer, showFullShell);
    if (!showFullShell || S.lootMode) closeRelicPicker();

    fCls(FP.drawer, "Drafting", S.lootMode);
    fText(FP.title, S.lootMode ? "技能战利品" : "技能集市 F7");
    fShow(FP.closeBtn, !S.lootMode);
    fText(FP.forgeMetaLbl, S.lootMode ? "选择规则" : "购买规则");
    fShow(FP.tabForgePanel, forgeAllowed && !S.lootMode);
    fShow(FP.lootPanel, S.lootMode);
    fShow(FP.lootActions, S.lootMode);
    fShow(FP.extraStatsCard, !S.lootMode);
}

function renderAllOpenViews(force: boolean): void {
    renderWarRoomHeader(force);
    renderWarRoomExtraStats(force);
    renderForgeMarketAndLoadout(force);
    if (S.lootMode) renderAbilityLoot(true);
    else renderTimewarpedShelf(force);
    renderBossRelicsDock(force);
}

function setOmgForgeOpen(desired: boolean, forceFullClose = false): boolean {
    const canOpen = isForgeTabAllowedNow();
    const lootMode = S.curPhase === "ABILITY_REWARD";
    // Peer HUD close requests must not strand the run between two rewards.
    if (lootMode && !forceFullClose && (!desired || !hasRoundLoot())) return S.drawerOpen;
    if (desired && canOpen) {
        const changed = !S.drawerOpen;
        if (lootMode !== S.lootMode) {
            dismissAllTavernTooltips(forgeRoot);
            hideAllTooltips();
            closeRelicPicker();
            S.reorderArmedSlotId = null;
            if (S.dragSourceSlotId) resetSlotDragGhost();
            S.lootMode = lootMode;
        }
        S.drawerOpen = true;
        sharedUi.otSetBodyForgeOpen?.(false);
        if (Game.IsShopOpen()) $.DispatchEvent("DOTAHUDToggleShop");
        if (changed) Game.EmitSound("Shop.PanelUp");
        syncWarRoomShellVisibility();
        notifyPeerWarRoomState();
        FP.drawer?.SetFocus();
        renderAllOpenViews(true);
        return true;
    }

    if (S.drawerOpen) {
        S.drawerOpen = false;
        S.lootMode = false;
        closeRelicPicker();
        dismissAllTavernTooltips(forgeRoot);
        S.reorderArmedSlotId = null;
        resetSlotDragGhost();
        hideAllTooltips();
        Game.EmitSound("Shop.PanelDown");
    }
    syncWarRoomShellVisibility();
    notifyPeerWarRoomState();
    return false;
}

// Status and cards must describe the same hand, including rerolls.
function syncAbilityLoot(refresh = false): void {
    if (S.curPhase !== "ABILITY_REWARD") return;
    if (!hasRoundLoot() || !isForgeTabAllowedNow()) {
        if (S.drawerOpen && !S.lootMode) setOmgForgeOpen(false, true);
        return;
    }
    if (!S.lootMode || !S.drawerOpen) {
        setOmgForgeOpen(true);
    } else if (refresh || S.renderedLootRev !== S.lastLoot?.rev) {
        renderAbilityLoot();
    }
}

function onLootUpdate(loot: NetworkedData<OtAbilityLootNetTable> | null | undefined): void {
    if (!loot || (S.lastLoot && loot.rev <= S.lastLoot.rev)) return;
    S.lastLoot = loot;
    S.lootIndex = loot.loading_index ?? -1;
    S.lootTarget = loot.loading_slot ?? null;
    syncAbilityLoot();
}

function openOmgWarRoomTab(): boolean {
    if (!S.lastStateData) {
        const status = readTable("ot_state", "status");
        if (status) onStateUpdate(status);
    }
    return setOmgForgeOpen(true);
}

function handleWarRoomEscape(): boolean {
    if (!S.drawerOpen) return false;
    if (S.relicPickerOpen) {
        closeRelicPicker();
        Game.EmitSound("Shop.PanelDown");
        return true;
    }
    if (S.lootMode) {
        dismissAllTavernTooltips(forgeRoot);
        return true;
    }
    const now = Date.now();
    if (now - S.lastEscHandledMs < 80) return true;
    S.lastEscHandledMs = now;
    setOmgForgeOpen(false);
    return true;
}

function initWarRoomShellEvents(): void {
    sharedUi.otSetOmgForgeOpen = (open: boolean) => {
        setOmgForgeOpen(open, false);
    };
    sharedUi.otOpenOmgWarRoomTab = () => {
        openOmgWarRoomTab();
    };

    $.RegisterKeyBind(forgeRoot, "key_escape", () => {
        handleWarRoomEscape();
    });
    if (FP.drawer) {
        $.RegisterKeyBind(FP.drawer, "key_escape", () => {
            handleWarRoomEscape();
        });
    }
    $.RegisterEventHandler("Cancelled", forgeRoot, () => handleWarRoomEscape());

    FP.closeBtn?.SetPanelEvent("onactivate", () => setOmgForgeOpen(false));
    bindTooltipTitle(FP.closeBtn, () => ["关闭集市 [F7]", "再次按 F7 可打开。"]);

    bindStatLegendTooltip(FP.extraStatsLegendHdr);

    bindTooltipTitle(FP.extraStatsCard, () => {
        if (!S.lastExtraStatsSnap) renderWarRoomExtraStats(false);
        const snap = S.lastExtraStatsSnap;
        return snap ? [snap.tooltipTitle, snap.tooltipBodyHtml] : null;
    });

    bindTooltipTitle(FP.forgeMetaLbl, () =>
        S.lootMode
            ? [
                  "战后技能选择",
                  `基础技能入 Q/W/E/D，终极技能入 R/F，基础被动可入被动槽 (1/2)，先天技能固定且无需加点。<br>${formatExtraSlotsAutoRuleShort()}；初始槽位替换保留可学等级并退回多余技能点，原改造不保留。跳过免费。`,
              ]
            : [
                  "技能集市",
                  `每个技能限装 1 个改造，更换 ${BALANCE_UI.omg.bazaarCmdMutSwapScore} 分，未学技能加点或达自动解锁等级后生效。<br>镜像挑战禁购，战中购买不可撤销；其余时段可退回上次购买。`,
              ],
    );

    bindSharedFunctionKey(
        sharedUi,
        "F7",
        () => {
            if (S.curPhase === "ABILITY_REWARD") {
                syncAbilityLoot();
                if (S.lootMode) FP.drawer?.SetFocus();
                return;
            }
            if (S.drawerOpen) {
                setOmgForgeOpen(false);
                return;
            }
            openOmgWarRoomTab();
        },
        () => {
            const liveSt = S.lastStateData ?? readTable("ot_state", "status") ?? null;
            const livePhase = liveSt?.phase ?? S.curPhase;
            return isForgeTabAllowedNow(livePhase, liveSt);
        },
    );
}

initWarRoomShellEvents();
initOmgSanctumEvents();
initAbilityLootEvents();
initBazaarEvents();
initBossRelicsDockEvents();

function onStateUpdate(st: NetworkedData<OtStateNetTable> | null | undefined): void {
    if (!st || (st.rev !== undefined && st.rev > 0 && st.rev <= S.lastStateRev)) return;
    if (st.rev !== undefined) S.lastStateRev = st.rev;

    S.prevPhase = S.curPhase;
    S.lastStateData = st;
    S.curPhase = st.phase;
    const prevGold = S.curPlayerGold;
    S.curPlayerGold = st.gold ?? 0;
    S.curPlayerScore = st.timewarp_score ?? 0;

    if (S.curPhase !== S.prevPhase) {
        dismissAllTavernTooltips(forgeRoot);
        hideAllTooltips();
    }

    if (S.curPhase === "ABILITY_REWARD") {
        syncAbilityLoot(prevGold !== S.curPlayerGold);
    } else if (!isForgeTabAllowedNow(S.curPhase, st)) {
        if (S.drawerOpen || (FP.drawer && !FP.drawer.BHasClass("Hidden"))) {
            setOmgForgeOpen(false, true);
        }
    } else if (S.lootMode) {
        setOmgForgeOpen(false, true);
    } else if (S.drawerOpen) {
        syncWarRoomShellVisibility();
    }

    renderWarRoomHeader(false);
    renderForgeMarketAndLoadout(false);
    renderWarRoomExtraStats(false);
    if (S.curPhase !== S.prevPhase) {
        renderBossRelicsDock(false);
        renderTimewarpedShelf(false);
    }
}

function onOmgUpdate(omg: NetworkedData<OtOmgNetTable> | null | undefined): void {
    if (!omg || (omg.rev > 0 && omg.rev <= S.lastOmgRev)) return;
    S.lastOmgRev = omg.rev;
    S.lastOmgData = omg;
    syncAbilityLoot(true);
    renderForgeMarketAndLoadout(false);
    renderTimewarpedShelf(false);
}

function onUpgradesUpdate(up: NetworkedData<OtOmgUpgradesNetTable> | null | undefined): void {
    if (!up || (up.rev > 0 && up.rev <= S.lastUpgRev)) return;
    S.lastUpgRev = up.rev;
    S.lastUpgData = up;
    renderWarRoomExtraStats(false);
    refreshActiveHover();
}

function onBodyForgeUpdate(bf: NetworkedData<OtBodyForgeNetTable> | null | undefined): void {
    if (!bf || (bf.rev > 0 && bf.rev <= S.lastBodyForgeRev)) return;
    S.lastBodyForgeRev = bf.rev;
    S.lastBodyForgeData = bf;
    renderWarRoomExtraStats(false);
    renderTimewarpedShelf(false);
    renderBossRelicsDock(false);
    refreshActiveHover();
}

function onTimewarpUpdate(tw: NetworkedData<OtTimewarpNetTable> | null | undefined): void {
    if (!tw || (tw.rev !== undefined && tw.rev > 0 && tw.rev <= S.lastTwRev)) return;
    if (tw.rev !== undefined) S.lastTwRev = tw.rev;
    S.lastTwData = tw;
    if (S.drawerOpen) {
        if (!isForgeTabAllowedNow()) setOmgForgeOpen(false, true);
        else syncWarRoomShellVisibility();
    }
    renderWarRoomHeader(false);
    renderTimewarpedShelf(false);
}

function onRelicsUpdate(relics: NetworkedData<OtRelicsPayload> | null | undefined): void {
    if (!relics || (relics.rev > 0 && relics.rev <= S.lastRelicsRev)) return;
    S.lastRelicsRev = relics.rev;
    S.lastRelics = relics;
    renderBossRelicsDock(false);
}

subNetTable(WARROOM_HUD_ID, warroomBootGen, "ot_state", (_t, k, d) => {
    if (k === "status") onStateUpdate(d as NetworkedData<OtStateNetTable>);
}, ["status"]);
subNetTable(WARROOM_HUD_ID, warroomBootGen, "ot_omg", (_t, k, d) => {
    if (k === "current") onOmgUpdate(d as NetworkedData<OtOmgNetTable>);
    else if (k === "loot") onLootUpdate(d as NetworkedData<OtAbilityLootNetTable>);
}, ["current", "loot"]);
subNetTable(WARROOM_HUD_ID, warroomBootGen, "ot_omg_upgrades", (_t, _k, d) => {
    onUpgradesUpdate(d);
}, ["commander"]);
subNetTable(WARROOM_HUD_ID, warroomBootGen, "ot_body_forge", (_t, _k, d) => {
    onBodyForgeUpdate(d as NetworkedData<OtBodyForgeNetTable>);
}, ["commander"]);
subNetTable(WARROOM_HUD_ID, warroomBootGen, "ot_timewarp", (_t, _k, d) => {
    onTimewarpUpdate(d);
}, ["current"]);
subNetTable(WARROOM_HUD_ID, warroomBootGen, "ot_relics", (_t, _k, d) => {
    onRelicsUpdate(d as NetworkedData<OtRelicsPayload>);
}, ["commander"]);

subGameEvent(WARROOM_HUD_ID, warroomBootGen, "game_rules_state_change", () => syncAbilityLoot());

function syncForgeBoot(): void {
    onTimewarpUpdate(readTable("ot_timewarp", "current"));
    onOmgUpdate(readTable("ot_omg", "current"));
    onUpgradesUpdate(readTable("ot_omg_upgrades", "commander"));
    onBodyForgeUpdate(readTable("ot_body_forge", "commander"));
    onRelicsUpdate(readTable("ot_relics", "commander"));
    onLootUpdate(readTable("ot_omg", "loot"));
    onStateUpdate(readTable("ot_state", "status"));
    renderWarRoomExtraStats(false);
    renderBossRelicsDock(false);
}

syncForgeBoot();
