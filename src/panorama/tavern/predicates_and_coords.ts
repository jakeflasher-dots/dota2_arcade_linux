// Layer 1: Localization, Phase Predicates & Peer HUD Lease Helpers (`tavern/predicates_and_coords.ts`)

import { COMMANDER_UID_NAME_MAP } from "../generated/commanders_ui_generated";
import { GENERATED_HERO_BIRTH_ABILITY_META, ITEM_UI_MAP, OMG_ABILITY_MAP } from "../shared/hud_catalog";
import { tryLocalizeAbilityToken } from "../shared/mutator_ui_shared";
import {
    canOpenWarRoomInPhase,
    findDotaHudRoot as findSharedDotaHudRoot,
    isValidS2rUri,
    show,
} from "../shared/ui_helpers";
import { DUI, P, S, rootPanel, uiCfg } from "./dom_and_state";

export function shortUnitName(raw: string | undefined): string {
    if (!raw) return "";
    return raw.replace(/^\u2605+\s*/, "").split(" · ")[0].trim();
}

export function resolveImage(path: string | undefined, fallbackDir: string): string {
    const raw = path ? path.trim() : "";
    if (!raw) return "";
    if (raw.indexOf("s2r://") === 0) {
        const normalized = raw.endsWith(".vtex_c") ? raw.slice(0, -2) : raw;
        return isValidS2rUri(normalized) ? normalized : "";
    }
    if (raw.indexOf("file://{images}/") === 0) {
        const rel = raw.slice("file://{images}/".length);
        if (
            !rel ||
            rel.indexOf("/") === 0 ||
            rel.indexOf("{") >= 0 ||
            rel.indexOf("}") >= 0 ||
            rel.indexOf("..") >= 0 ||
            rel.indexOf("\\") >= 0 ||
            rel.indexOf(":") >= 0
        ) {
            return "";
        }
        if (rel.endsWith(".vtex_c") || rel.endsWith(".vtex")) {
            const cleanRel = rel.endsWith(".vtex_c") ? rel.slice(0, -2) : rel;
            const candidate = `s2r://panorama/images/${cleanRel}`;
            return isValidS2rUri(candidate) ? candidate : "";
        }
        const dot = rel.lastIndexOf(".");
        if (dot <= 0 || dot >= rel.length - 1) return "";
        const stem = rel.slice(0, dot);
        const ext = rel.slice(dot + 1).toLowerCase();
        if (ext !== "png" && ext !== "psd" && ext !== "jpg" && ext !== "tga") return "";
        const candidate = `s2r://panorama/images/${stem}_${ext}.vtex`;
        return isValidS2rUri(candidate) ? candidate : "";
    }
    if (
        raw.indexOf("file://") === 0 ||
        raw.indexOf("://") >= 0 ||
        raw.indexOf(":") >= 0 ||
        raw.indexOf("{") >= 0 ||
        raw.indexOf("}") >= 0 ||
        raw.indexOf("..") >= 0 ||
        raw.indexOf("\\") >= 0 ||
        raw.indexOf("/") === 0
    ) {
        return "";
    }
    let candidate = "";
    if (raw.endsWith(".png") || raw.endsWith(".psd") || raw.endsWith(".jpg") || raw.endsWith(".tga")) {
        const dot = raw.lastIndexOf(".");
        const stem = raw.slice(0, dot);
        const ext = raw.slice(dot + 1).toLowerCase();
        if (!stem) return "";
        candidate =
            stem.indexOf("/") >= 0
                ? `s2r://panorama/images/${stem}_${ext}.vtex`
                : `s2r://panorama/images/${fallbackDir}/${stem}_${ext}.vtex`;
    } else if (raw.endsWith(".vtex") || raw.endsWith(".vtex_c")) {
        const cleanVtex = raw.endsWith(".vtex_c") ? raw.slice(0, -2) : raw;
        candidate =
            cleanVtex.indexOf("/") >= 0
                ? `s2r://panorama/images/${cleanVtex}`
                : `s2r://panorama/images/${fallbackDir}/${cleanVtex}`;
    } else if (raw.indexOf(".") >= 0) {
        return "";
    } else {
        candidate =
            raw.indexOf("/") >= 0
                ? `s2r://panorama/images/${raw}_png.vtex`
                : `s2r://panorama/images/${fallbackDir}/${raw}_png.vtex`;
    }
    return isValidS2rUri(candidate) ? candidate : "";
}

export function localizeHeroShort(heroNpc: string | undefined, fallback = ""): string {
    const raw = (heroNpc || "").trim();
    if (raw) {
        const cm = COMMANDER_UID_NAME_MAP[raw];
        if (cm?.nameZh) return cm.nameZh;
        const tok = raw.indexOf("#") === 0 ? raw : `#${raw}`;
        const loc = $.Localize(tok);
        if (loc && loc !== tok && loc !== raw && loc.indexOf("#") !== 0) {
            return loc;
        }
    }
    if (fallback) {
        const cleanFb = shortUnitName(fallback);
        if (cleanFb && cleanFb.indexOf("npc_dota_") < 0) return cleanFb;
    }
    return raw ? raw.replace(/^npc_dota_hero_/, "").replace(/_/g, " ") : fallback || "";
}

export function localizeItemName(itemName: string | undefined): string {
    const raw = (itemName || "").trim();
    if (!raw) return "";
    return ITEM_UI_MAP[raw]?.name || tryLocalizeAbilityToken(raw) || raw.replace(/^item_/, "").replace(/_/g, " ");
}

export function localizeCombatAbility(abName: string | undefined): string {
    const raw = (abName || "").trim();
    if (!raw) return "";
    return (
        tryLocalizeAbilityToken(raw) ||
        GENERATED_HERO_BIRTH_ABILITY_META[raw]?.cnName ||
        OMG_ABILITY_MAP[raw]?.label ||
        raw.replace(/_/g, " ")
    );
}

export function localizeCombatSourceName(rawName: string): string {
    if (rawName === "attack") return "普攻";
    if (rawName === "summon") return "召唤物与部队";
    if (rawName === "reflect") return "棱镜反伤";
    if (rawName === "spell") return "技能伤害";
    if (rawName.startsWith("item_")) return localizeItemName(rawName);
    return localizeCombatAbility(rawName);
}

export function findDotaHudRoot(): Panel | null {
    if (S.cachedHudRoot && S.cachedHudRoot.IsValid()) return S.cachedHudRoot;
    const hud = findSharedDotaHudRoot(rootPanel);
    if (hud && hud.id === "Hud") {
        S.cachedHudRoot = hud;
    }
    return hud;
}

export function isWarRoomAllowedPhase(): boolean {
    return canOpenWarRoomInPhase(S.currentPhase);
}

export function isWarRoomCoveringScreen(): boolean {
    if (S.currentPhase === "ABILITY_REWARD") return true;
    return isWarRoomAllowedPhase() && S.omgForgeDrawerOpen;
}

export function isCommanderPickerCoveringScreen(): boolean {
    return (
        Game.GetState() < DOTA_GameState.DOTA_GAMERULES_STATE_PRE_GAME &&
        typeof uiCfg.otIsCommanderPickerOpen === "function" &&
        uiCfg.otIsCommanderPickerOpen() === true
    );
}

export function isCombatActive(): boolean {
    return S.currentPhase === "COMBAT";
}

export function isManualCommanderControl(): boolean {
    return S.lastState?.manual_cm_ai === 1;
}

export function isHeroExtraStatsCardVisible(): boolean {
    return (
        S.heroExtraStatsOpen &&
        S.currentPhase !== "DEFEAT" &&
        S.currentPhase !== "VICTORY" &&
        !isWarRoomCoveringScreen() &&
        !isCommanderPickerCoveringScreen() &&
        !S.bodyForgeOpen
    );
}

export function isBodyForgeAllowedPhase(): boolean {
    return S.currentPhase === "PREP";
}

let onBottomHudRestoredHook: (() => void) | undefined;
let onHeroExtraStatsSyncHook: (() => void) | undefined;
let onTavernVisibilityHook: (() => void) | undefined;
let onPickerChangedTavernHook: ((open: boolean) => void) | undefined;

export function registerBottomHudRestoredHook(fn: () => void): void {
    onBottomHudRestoredHook = fn;
}

export function registerHeroExtraStatsSyncHook(fn: () => void): void {
    onHeroExtraStatsSyncHook = fn;
}

export function notifyHeroExtraStatsSync(): void {
    if (onHeroExtraStatsSyncHook) {
        onHeroExtraStatsSyncHook();
    } else {
        show(P.heroExtraStatsCard, isHeroExtraStatsCardVisible());
    }
}

export function registerTavernVisibilityHook(fn: () => void): void {
    onTavernVisibilityHook = fn;
}

export function notifyTavernVisibilitySync(): void {
    onTavernVisibilityHook?.();
}

export function syncNativeBottomHudLease(): void {
    const hideBottom = isWarRoomCoveringScreen() || isCommanderPickerCoveringScreen();
    const restoredBottom = S.lastBottomHudHidden && !hideBottom;
    S.lastBottomHudHidden = hideBottom;
    if (hideBottom && Game.IsShopOpen()) {
        $.DispatchEvent("DOTAHUDToggleShop");
    }
    for (const dEl of [
        DUI.DOTA_DEFAULT_UI_ACTION_MINIMAP,
        DUI.DOTA_DEFAULT_UI_ACTION_PANEL,
        DUI.DOTA_DEFAULT_UI_INVENTORY_PANEL,
        DUI.DOTA_DEFAULT_UI_INVENTORY_ITEMS,
        DUI.DOTA_DEFAULT_UI_INVENTORY_SHOP,
        DUI.DOTA_DEFAULT_UI_INVENTORY_GOLD,
    ]) {
        GameUI.SetDefaultUIEnabled(dEl, !hideBottom);
    }
    if (restoredBottom) {
        onBottomHudRestoredHook?.();
    }
}

export function registerTavernPickerStateHook(fn: (open: boolean) => void): void {
    onPickerChangedTavernHook = fn;
}

uiCfg.otOnCommanderPickerStateChanged = (open: boolean) => {
    syncNativeBottomHudLease();
    onPickerChangedTavernHook?.(open);
    notifyTavernVisibilitySync();
};

uiCfg.otOnOmgForgeStateChanged = (open: boolean) => {
    S.omgForgeDrawerOpen = open;
    syncNativeBottomHudLease();
    notifyTavernVisibilitySync();
};

export function closeOmgForgeIfOpen(): void {
    if (S.omgForgeDrawerOpen && typeof uiCfg.otSetOmgForgeOpen === "function") {
        uiCfg.otSetOmgForgeOpen(false);
    } else {
        S.omgForgeDrawerOpen = false;
    }
    syncNativeBottomHudLease();
}

export function dropPanelFocusIfValid(p: Panel | null | undefined): void {
    if (p && p.IsValid()) {
        $.DispatchEvent("DropInputFocus", p);
    }
}

export type TavernOverlayId = "none" | "bodyForge" | "warRoom";

export interface CloseTavernOverlaysOpts {
    closeBodyForge?: boolean;
    closeWarRoom?: boolean;
    closeNativeShop?: boolean;
}

export function closeOtherTavernOverlays(
    keep: TavernOverlayId = "none",
    opts?: CloseTavernOverlaysOpts,
): void {
    if (keep !== "bodyForge" && (opts?.closeBodyForge ?? true) && S.bodyForgeOpen) {
        S.bodyForgeOpen = false;
        S.bfBulkConfirmPending = false;
        show(P.bodyForgeModal, false);
        dropPanelFocusIfValid(P.bodyForgeModal);
    }
    if (keep !== "warRoom" && (opts?.closeWarRoom ?? true) && S.omgForgeDrawerOpen) {
        closeOmgForgeIfOpen();
    }
    if (opts?.closeNativeShop && Game.IsShopOpen()) {
        $.DispatchEvent("DOTAHUDToggleShop");
    }
}

export function getLocalCommanderEntIndex(): EntityIndex {
    const localPid = Players.GetLocalPlayer();
    const fallbackEnt = (S.lastState?.commander_entindex ?? -1) as EntityIndex;
    const pidEnt = Players.GetPlayerHeroEntityIndex(localPid);
    return pidEnt > 0 ? pidEnt : fallbackEnt;
}

export function getLocalCommanderLevel(): number {
    const cmdEnt = getLocalCommanderEntIndex();
    const entLv = cmdEnt > 0 && Entities.IsValidEntity(cmdEnt) ? Entities.GetLevel(cmdEnt) : 0;
    return Math.max(entLv, S.lastState?.commander_level ?? 0);
}

export function focusCommanderUnit(emitSound = true): void {
    const cmdEnt = getLocalCommanderEntIndex();
    if (emitSound) Game.EmitSound("ui_generic_button_click");
    if (cmdEnt > 0 && Entities.IsValidEntity(cmdEnt)) {
        GameUI.SelectUnit(cmdEnt, false);
        const org = Entities.GetAbsOrigin(cmdEnt);
        if (org) {
            GameUI.SetCameraTargetPosition(org, 0.18);
        }
    }
}
