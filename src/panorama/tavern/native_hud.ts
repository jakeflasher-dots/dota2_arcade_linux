import {
    CUSTOM_ITEM_POTENCY_CFG_GEN,
    GENERATED_HERO_BIRTH_ABILITY_META,
    ITEM_UI_MAP,
    NON_SPELLICON_ABILITY_FALLBACK_URIS,
    OMG_ABILITY_MAP,
    formatItemPotencyUiNum,
} from "../shared/hud_catalog";
import { allowSelectedEffects, refreshSelectedEffectsLayout, syncEffectPortrait } from "./selected_effects";
// Layer 2: Native Dota #unitname Override, Mutated Ability Icons, Framed Mutator Tooltips & F4 Shop Sync (`tavern/native_hud.ts`)

import { cleanEngineFloat32, goldText } from "../shared/number_wire";
import { abilityAmount, birthDescription, resolveAbilitySpecialValue } from "../shared/ability_catalog";
import { installPriceHooks, syncShopPrices } from "./native_shop_prices";
import { MUTATOR_SAVANT_GLOW_INDICES } from "../../vscripts/shared/ability_mutator_pools_generated";
import { parseMutationVariantId, parseMutatorCode } from "../../vscripts/shared/omg_mutation_shared";
import { BALANCE_UI } from "../generated/balance_ui_generated";
import { BOSS_RELIC_BY_ITEM } from "../../vscripts/shared/boss_relics";
import { COMMANDER_UID_NAME_MAP } from "../generated/commanders_ui_generated";
import { itemTooltipValue, readCommanderPotencyFracsUi, renderItemTooltipText } from "../shared/item_tooltip_shared";
import {
    doesBoundAbilityMatchHovered,
    formatNativeMutatorProseHtml,
    normalizeMutatorProseForCompare,
    resolveCanonicalParentAb,
    resolveMutatorMeta,
    tryLocalizeAbilityToken,
} from "../shared/mutator_ui_shared";
import {
    formatAutoLevelCurve,
    getAutoLevelCurve,
    isAutoLevelScheduleMode,
    isSlotNonLearnableMode,
    resolveNextAutoLevelForSlot,
    resolveSlotLevelMode,
} from "../shared/omg_auto_level";
import {
    bindTooltipTitle,
    cls,
    escHtml,
    setNativeTooltipLabelHtml,
    show,
    unitHasBuff,
} from "../shared/ui_helpers";
import {
    COLLAPSED_HUD_PANEL_IDS,
    rootPanel,
    P,
    S,
    tSched,
    uiCfg,
    type CachedNativeAbilChild,
} from "./dom_and_state";
import {
    closeOtherTavernOverlays,
    findDotaHudRoot,
    getLocalCommanderEntIndex,
    getLocalCommanderLevel,
    isCombatActive,
    isCommanderPickerCoveringScreen,
    isWarRoomCoveringScreen,
    localizeHeroShort,
    notifyHeroExtraStatsSync,
} from "./predicates_and_coords";

function stripUnitPrefix(raw: string | undefined): string {
    return (raw || "")
        .replace(/^\[[^\]]+\]\s*/, "")
        .replace(/^(?:\u2605\s*主帅|\u25c8\s*时空|[IVX]+)\s*·\s*/, "")
        .trim();
}

function formatCommanderDisplayTitle(rawName: string | undefined): string {
    return stripUnitPrefix(rawName);
}

function resolveCommanderDisplayAndHero(heroNpcHint: string, cmdEnt: EntityIndex, cmdUidHint?: string): [string, string] {
    let heroNpc = (heroNpcHint || "").trim();
    if (!heroNpc && cmdEnt > 0 && Entities.IsValidEntity(cmdEnt)) {
        heroNpc = Entities.GetUnitName(cmdEnt) || "";
    }
    if (!heroNpc && !cmdUidHint) return ["", ""];
    const cm = (cmdUidHint ? COMMANDER_UID_NAME_MAP[cmdUidHint] : undefined) ?? COMMANDER_UID_NAME_MAP[heroNpc];
    if (cm) {
        return [formatCommanderDisplayTitle(cm.nameZh), cm.uid || heroNpc];
    }
    return [formatCommanderDisplayTitle(localizeHeroShort(heroNpc)), heroNpc];
}

function syncCommanderEntryInNameMap(cmdEntArg: EntityIndex): void {
    const stCmdEnt = (S.lastState?.commander_entindex ?? -1) as EntityIndex;
    const effCmdEnt = cmdEntArg > 0 ? cmdEntArg : stCmdEnt > 0 ? stCmdEnt : getLocalCommanderEntIndex();
    const stCmdHero = S.lastState?.commander_hero || S.lastState?.selected_commander_hero || "";
    const stCmdUid = S.lastState?.selected_commander_uid || "";
    const cacheHeroKey = stCmdUid || stCmdHero;
    if (effCmdEnt <= 0) return;
    if (
        (effCmdEnt as number) === S.lastMappedCmdEnt &&
        (cacheHeroKey === "" || cacheHeroKey === S.lastMappedCmdHero) &&
        S.commanderNameByEnt[effCmdEnt as number] !== undefined
    ) {
        return;
    }
    const [cmdDisplay, resolvedHero] = resolveCommanderDisplayAndHero(stCmdHero, effCmdEnt, stCmdUid);
    if (!cmdDisplay) return;
    let mapChanged = false;
    if (S.commanderNameByEnt[effCmdEnt as number] !== cmdDisplay) {
        S.commanderNameByEnt[effCmdEnt as number] = cmdDisplay;
        mapChanged = true;
    }
    if (stCmdEnt > 0 && S.commanderNameByEnt[stCmdEnt as number] !== cmdDisplay) {
        S.commanderNameByEnt[stCmdEnt as number] = cmdDisplay;
        mapChanged = true;
    }
    S.lastMappedCmdEnt = effCmdEnt as number;
    if (resolvedHero !== "") S.lastMappedCmdHero = resolvedHero;
    if (mapChanged) S.commanderNameRev += 1;
}

export function findFirstLabelChild(panel: Panel | null | undefined): LabelPanel | null {
    if (!panel || !panel.IsValid()) return null;
    const byId = panel.FindChildTraverse("UnitNameLabel") as LabelPanel | null;
    if (byId && byId.IsValid()) return byId;
    const cnt = panel.GetChildCount();
    for (let i = 0; i < cnt; i++) {
        const ch = panel.GetChild(i);
        if (ch && ch.IsValid()) {
            if (ch.paneltype === "Label") return ch as LabelPanel;
            const nested = findFirstLabelChild(ch);
            if (nested) return nested;
        }
    }
    return null;
}

function resolveCommanderEntryForUnit(ent: EntityIndex, unitName: string) {
    if (unitName === "npc_dota_hero_kez") {
        const st = S.lastState;
        const hintUid = Entities.IsEnemy(ent)
            ? (S.currentSubphase === "MIRAGE" || st?.mirage_potency?.entindex === ent
                ? st?.selected_commander_uid
                : st?.enemy_cm_uid)
            : st?.selected_commander_uid;
        if (hintUid === "CM022" || hintUid === "CM137") {
            return COMMANDER_UID_NAME_MAP[hintUid];
        }
    }
    return COMMANDER_UID_NAME_MAP[unitName];
}

function resolvePlainUnitDisplayName(ent: EntityIndex): string {
    if (!Entities.IsValidEntity(ent)) return "";
    const unitName = Entities.GetUnitName(ent) || "";
    if (!unitName) return "";
    const cm = resolveCommanderEntryForUnit(ent, unitName);
    if (cm) return cm.nameZh;
    const tok = unitName.indexOf("#") === 0 ? unitName : `#${unitName}`;
    const loc = $.Localize(tok);
    if (loc && loc !== tok && loc.indexOf("#") !== 0) {
        return loc;
    }
    if (unitName.indexOf("npc_dota_hero_") === 0) {
        return localizeHeroShort(unitName);
    }
    return (loc || unitName).replace(/^#+/, "") || unitName;
}

export function restoreNativeUnitNamePanel(
    panel: Panel | null,
    lblPanel: LabelPanel | null,
    ent?: EntityIndex,
): void {
    if (panel && panel.IsValid() && panel.paneltype === "Label") {
        (panel as LabelPanel).html = false;
    }
    const lblValid = !!lblPanel && lblPanel.IsValid();
    if (lblValid) {
        if (lblPanel!.html) lblPanel!.html = false;
        if (lblPanel!.style.letterSpacing !== null) lblPanel!.style.letterSpacing = null;
    }
    const plain = panel && panel.IsValid() && ent !== undefined && ent > 0 ? resolvePlainUnitDisplayName(ent) : "";
    if (plain) {
        panel!.SetDialogVariable("unit_name", plain);
        if (lblValid && lblPanel!.text !== plain) {
            lblPanel!.text = plain;
        }
    } else if (lblValid && lblPanel!.text !== "") {
        // Clear stale HTML/plain text without writing literal `{s:unit_name}` (which renders as `{S:UNIT_NAME}` when unbound).
        lblPanel!.text = "";
    }
}

function resolveDesiredUnitDisplayHtml(
    ent: EntityIndex,
    isCmd: boolean,
    mappedHtml: string | undefined,
): string {
    if (mappedHtml) return mappedHtml;
    if (!Entities.IsValidEntity(ent)) return "";
    const unitName = Entities.GetUnitName(ent) || "";
    if (!isCmd) {
        if (unitName !== "npc_dota_hero_kez") return "";
        const cm = resolveCommanderEntryForUnit(ent, unitName);
        return cm ? cm.nameZh : "";
    }
    const stUid = S.lastState?.selected_commander_uid || "";
    if (!unitName && !stUid) return "";
    const cm = (stUid ? COMMANDER_UID_NAME_MAP[stUid] : undefined) ?? COMMANDER_UID_NAME_MAP[unitName];
    if (cm) return formatCommanderDisplayTitle(cm.nameZh);
    return formatCommanderDisplayTitle(localizeHeroShort(unitName));
}

export function applyUnitNamePanelOverride(
    panel: Panel | null,
    lblPanel: LabelPanel | null,
    ent: EntityIndex,
    cmdEnt: EntityIndex,
    labelTouched: boolean,
    lastSyncedEnt: EntityIndex,
    lastSyncedMapRev: number,
    lastSyncedHtml: string,
    lastSyncedObserved: string,
): [boolean, EntityIndex, number, string, string] {
    if (!panel || !panel.IsValid()) {
        return [labelTouched, lastSyncedEnt, lastSyncedMapRev, lastSyncedHtml, lastSyncedObserved];
    }
    if (ent <= 0) {
        if (labelTouched) restoreNativeUnitNamePanel(panel, lblPanel);
        return [labelTouched, -1 as EntityIndex, lastSyncedMapRev, "", ""];
    }
    const fallbackCmdEnt = (S.lastState?.commander_entindex ?? -1) as EntityIndex;
    const isCmd = (cmdEnt > 0 && ent === cmdEnt) || (fallbackCmdEnt > 0 && ent === fallbackCmdEnt);
    let mappedHtml = isCmd ? S.commanderNameByEnt[ent as number] : undefined;
    if (isCmd && !mappedHtml && Entities.IsValidEntity(ent)) {
        const uName = Entities.GetUnitName(ent) || S.lastState?.commander_hero || "";
        const stUid = S.lastState?.selected_commander_uid || "";
        const cm = (stUid ? COMMANDER_UID_NAME_MAP[stUid] : undefined) ?? (uName ? COMMANDER_UID_NAME_MAP[uName] : undefined);
        if (cm) {
            mappedHtml = formatCommanderDisplayTitle(cm.nameZh);
            S.commanderNameByEnt[ent as number] = mappedHtml;
            S.commanderNameRev += 1;
        }
    }
    const curMapRev = S.commanderNameRev;
    const desiredHtml = resolveDesiredUnitDisplayHtml(ent, isCmd, mappedHtml);
    const lblValid = !!lblPanel && lblPanel.IsValid();
    if (!desiredHtml) {
        if (labelTouched) {
            const plain = resolvePlainUnitDisplayName(ent);
            if (
                plain !== "" &&
                ent === lastSyncedEnt &&
                curMapRev === lastSyncedMapRev &&
                lastSyncedHtml === plain &&
                lblValid &&
                lblPanel!.html === false &&
                lblPanel!.text === plain
            ) {
                return [true, ent, curMapRev, plain, plain];
            }
            restoreNativeUnitNamePanel(panel, lblPanel, ent);
            return [true, ent, curMapRev, plain, lblValid ? lblPanel!.text : plain];
        }
        return [false, ent, curMapRev, "", ""];
    }
    const isHtml = desiredHtml.indexOf("<") >= 0;
    if (!isHtml) {
        if (
            ent === lastSyncedEnt &&
            curMapRev === lastSyncedMapRev &&
            lastSyncedHtml === desiredHtml &&
            (!lblValid || (lblPanel!.html === false && lblPanel!.text === desiredHtml))
        ) {
            return [labelTouched, ent, curMapRev, desiredHtml, desiredHtml];
        }
        if (panel.paneltype === "Label") {
            (panel as LabelPanel).html = false;
        }
        if (lblValid) {
            lblPanel!.html = false;
            lblPanel!.style.letterSpacing = null;
        }
        panel.SetDialogVariable("unit_name", desiredHtml);
        if (labelTouched && lblValid && lblPanel!.text !== desiredHtml) {
            lblPanel!.text = desiredHtml;
        }
        return [labelTouched, ent, curMapRev, desiredHtml, lblValid ? lblPanel!.text : desiredHtml];
    }
    if (
        ent === lastSyncedEnt &&
        curMapRev === lastSyncedMapRev &&
        lastSyncedHtml === desiredHtml &&
        (!lblValid || (lblPanel!.html === true && lblPanel!.text === lastSyncedObserved && lastSyncedObserved !== ""))
    ) {
        return [true, ent, curMapRev, desiredHtml, lastSyncedObserved];
    }
    if (panel.paneltype === "Label") {
        (panel as LabelPanel).html = true;
    }
    if (lblValid) {
        lblPanel!.html = true;
        if (lblPanel!.style.letterSpacing !== "1px") {
            lblPanel!.style.letterSpacing = "1px";
        }
    }
    panel.SetDialogVariable("unit_name", desiredHtml);
    let nextObserved = desiredHtml;
    if (lblValid) {
        lblPanel!.text = desiredHtml;
        nextObserved = lblPanel!.text;
    }
    return [true, ent, curMapRev, desiredHtml, nextObserved];
}

export function syncNativeHudUnitName(hud: Panel | null, cmdEnt: EntityIndex): void {
    if (!hud) return;
    syncCommanderEntryInNameMap(cmdEnt);
    const stCmdEnt = (S.lastState?.commander_entindex ?? -1) as EntityIndex;
    const effCmdEnt = cmdEnt > 0 ? cmdEnt : stCmdEnt > 0 ? stCmdEnt : getLocalCommanderEntIndex();
    const localPid = Players.GetLocalPlayer();
    const portraitEnt = Players.GetLocalPlayerPortraitUnit();
    const queryEnt = Players.GetQueryUnit(localPid);
    const now = Game.Time();

    let domDirty = false;
    if (!S.cachedNativeUnitNamePanel || !S.cachedNativeUnitNamePanel.IsValid()) {
        const portraitGroup = hud.FindChildTraverse("PortraitGroup");
        S.cachedNativeUnitNamePanel =
            portraitGroup?.FindChildTraverse("unitname") ?? hud.FindChildTraverse("unitname") ?? null;
        S.cachedNativeUnitNameLbl = findFirstLabelChild(S.cachedNativeUnitNamePanel);
        S.unitNameLabelTouched = false;
        S.lastSyncedUnitNameEnt = -1 as EntityIndex;
        S.lastSyncedUnitNameMapRev = -1;
        S.lastSyncedUnitNameText = "";
        S.lastSyncedUnitNameObserved = "";
        domDirty = true;
    } else if (!S.cachedNativeUnitNameLbl || !S.cachedNativeUnitNameLbl.IsValid()) {
        S.cachedNativeUnitNameLbl = findFirstLabelChild(S.cachedNativeUnitNamePanel);
        S.unitNameLabelTouched = false;
        S.lastSyncedUnitNameEnt = -1 as EntityIndex;
        S.lastSyncedUnitNameMapRev = -1;
        S.lastSyncedUnitNameText = "";
        S.lastSyncedUnitNameObserved = "";
        domDirty = true;
    }

    if (queryEnt > 0 || S.queryUnitNameLabelTouched) {
        // QueryUnit may be created after the selection event or rebuilt under the same HUD.
        const newHud = S.queryUnitPanelScannedForHud !== hud;
        if (newHud || !S.cachedQueryUnitNamePanel || !S.cachedQueryUnitNamePanel.IsValid()) {
            if (newHud || S.cachedQueryUnitNamePanel || now >= S.queryUnitPanelRetryAt) {
                S.queryUnitPanelScannedForHud = hud;
                S.queryUnitPanelRetryAt = now + 0.2;
                S.queryUnitNameLabelTouched = false;
                const qRoot = hud.FindChildTraverse("QueryUnit");
                S.cachedQueryUnitNamePanel =
                    qRoot?.FindChildTraverse("unitname") ?? qRoot?.FindChildTraverse("UnitName") ?? null;
                S.cachedQueryUnitNameLbl = findFirstLabelChild(S.cachedQueryUnitNamePanel);
                S.lastSyncedQueryUnitNameEnt = -1 as EntityIndex;
                S.lastSyncedQueryUnitNameMapRev = -1;
                S.lastSyncedQueryUnitNameText = "";
                S.lastSyncedQueryUnitNameObserved = "";
                domDirty = true;
            }
        } else if (!S.cachedQueryUnitNameLbl || !S.cachedQueryUnitNameLbl.IsValid()) {
            S.cachedQueryUnitNameLbl = findFirstLabelChild(S.cachedQueryUnitNamePanel);
            S.queryUnitNameLabelTouched = false;
            S.lastSyncedQueryUnitNameEnt = -1 as EntityIndex;
            S.lastSyncedQueryUnitNameMapRev = -1;
            S.lastSyncedQueryUnitNameText = "";
            S.lastSyncedQueryUnitNameObserved = "";
            domDirty = true;
        }
    }

    const curMapRev = S.commanderNameRev;
    const tupleChanged =
        domDirty ||
        effCmdEnt !== S.lastObservedUnitNameCmdEnt ||
        portraitEnt !== S.lastObservedUnitNamePortraitEnt ||
        queryEnt !== S.lastObservedUnitNameQueryEnt ||
        curMapRev !== S.lastObservedUnitNameMapRev;
    if (tupleChanged) {
        S.lastObservedUnitNameCmdEnt = effCmdEnt;
        S.lastObservedUnitNamePortraitEnt = portraitEnt;
        S.lastObservedUnitNameQueryEnt = queryEnt;
        S.lastObservedUnitNameMapRev = curMapRev;
        S.unitNameVerifyUntilTime = now + 0.25;
    } else if (now > S.unitNameVerifyUntilTime) {
        return;
    }

    const [nextNativeTouched, nextNativeEnt, nextNativeMapRev, nextNativeText, nextNativeObs] = applyUnitNamePanelOverride(
        S.cachedNativeUnitNamePanel,
        S.cachedNativeUnitNameLbl,
        portraitEnt,
        effCmdEnt,
        S.unitNameLabelTouched,
        S.lastSyncedUnitNameEnt,
        S.lastSyncedUnitNameMapRev,
        S.lastSyncedUnitNameText,
        S.lastSyncedUnitNameObserved,
    );
    S.unitNameLabelTouched = nextNativeTouched;
    S.lastSyncedUnitNameEnt = nextNativeEnt;
    S.lastSyncedUnitNameMapRev = nextNativeMapRev;
    S.lastSyncedUnitNameText = nextNativeText;
    S.lastSyncedUnitNameObserved = nextNativeObs;
    S.lastObservedUnitNameMapRev = S.commanderNameRev;

    if (queryEnt > 0 || S.queryUnitNameLabelTouched) {
        const [nextQueryTouched, nextQueryEnt, nextQueryMapRev, nextQueryText, nextQueryObs] = applyUnitNamePanelOverride(
            S.cachedQueryUnitNamePanel,
            S.cachedQueryUnitNameLbl,
            queryEnt,
            effCmdEnt,
            S.queryUnitNameLabelTouched,
            S.lastSyncedQueryUnitNameEnt,
            S.lastSyncedQueryUnitNameMapRev,
            S.lastSyncedQueryUnitNameText,
            S.lastSyncedQueryUnitNameObserved,
        );
        S.queryUnitNameLabelTouched = nextQueryTouched;
        S.lastSyncedQueryUnitNameEnt = nextQueryEnt;
        S.lastSyncedQueryUnitNameMapRev = nextQueryMapRev;
        S.lastSyncedQueryUnitNameText = nextQueryText;
        S.lastSyncedQueryUnitNameObserved = nextQueryObs;
        S.lastObservedUnitNameMapRev = S.commanderNameRev;
    }
}

type SavantContainerPanel = Panel & { __otSavantLoaded?: boolean };
type SavantCachedAbilSlot = CachedNativeAbilChild & { __otSavantCont?: SavantContainerPanel | null };

let mutIconsDeferredPending = false;
let mutIconsDeferredDirty = false;
let savantBank: NetworkedData<OtSavantBank> | null = null;
let savantKit: typeof S.lastOmgTopData;
let savantOwner = -1;
let hadAnySavantGlow = true; // Clear any retained snippet on a Panorama reload.

export function onSavantBank(data: NetworkedData<OtSavantBank> | null | undefined): void {
    savantBank = data ?? null;
    syncNativeHudSavantGlow(findDotaHudRoot(), getLocalCommanderEntIndex(), Players.GetLocalPlayerPortraitUnit());
}

function syncNativeHudSavantGlow(hud: Panel | null, cmdEnt: EntityIndex, portraitEnt: EntityIndex): void {
    savantKit = S.lastOmgTopData;
    savantOwner = cmdEnt;
    const ready = savantBank?.owner === cmdEnt && portraitEnt === cmdEnt && cmdEnt > 0 &&
        Entities.IsValidEntity(cmdEnt) && Entities.IsAlive(cmdEnt) ? savantBank.ready : undefined;
    if (!ready && !hadAnySavantGlow) return;
    if (!S.cachedNativeAbilitiesBar?.IsValid()) {
        if (!hud?.IsValid()) return;
        S.cachedNativeAbilitiesBar = hud.FindChildTraverse("abilities");
        if (!S.cachedNativeAbilitiesBar) return;
    }
    const primed: Record<string, number> = {};
    if (ready && savantKit?.slots) {
        for (const sid in savantKit.slots) {
            const slot = savantKit.slots[sid];
            if (slot?.unlocked !== 1 || slot.is_mutated !== 1) continue;
            const mutIdx =
                parseMutatorCode(slot.mutator_id)?.idx ??
                parseMutationVariantId(slot.variant_id)?.mutatorIdx ??
                0;
            if (!MUTATOR_SAVANT_GLOW_INDICES[mutIdx]) continue;
            const ent = ready[slot.ability_name];
            if (ent > 0) primed[slot.ability_name] = ent;
        }
    }

    const count = S.cachedNativeAbilitiesBar.GetChildCount();
    let anyActiveNow = false;
    for (let i = 0; i < count; i++) {
        const slotPanel = S.cachedNativeAbilitiesBar.GetChild(i) as SavantCachedAbilSlot | null;
        if (!slotPanel || !slotPanel.IsValid()) continue;

        let savantCont = slotPanel.__otSavantCont;
        if (!savantCont?.IsValid()) {
            savantCont = (slotPanel.FindChildTraverse("PugnaOblivionSavantContainer") as SavantContainerPanel | null) ?? null;
            slotPanel.__otSavantCont = savantCont;
        }
        if (!savantCont) continue;

        let abilImg = slotPanel.__otAbilImg;
        if (!abilImg?.IsValid()) {
            abilImg = (slotPanel.FindChildTraverse("AbilityImage") as AbilityImage | null) ?? null;
            slotPanel.__otAbilImg = abilImg;
        }
        const abEnt = abilImg?.contextEntityIndex ?? -1;
        const abName = (abEnt > 0 ? Abilities.GetAbilityName(abEnt as AbilityEntityIndex) : "") || abilImg?.abilityname || "";
        const isSlotPrimed = primed[abName] > 0 && (abEnt <= 0 || abEnt === primed[abName]);

        if (isSlotPrimed) {
            if (!savantCont.__otSavantLoaded) {
                savantCont.BLoadLayoutSnippet("PugnaOblivionSavantContents");
                savantCont.__otSavantLoaded = true;
            }
            if (!savantCont.visible) {
                savantCont.visible = true;
            }
            if (savantCont.style.opacity !== "1.0") {
                savantCont.style.opacity = "1.0";
            }
            anyActiveNow = true;
        } else if (savantCont.__otSavantLoaded) {
            if (savantCont.style.opacity !== "0.0") {
                savantCont.style.opacity = "0.0";
            }
            if (savantCont.visible) {
                savantCont.visible = false;
            }
        }
    }
    hadAnySavantGlow = anyActiveNow;
}

let cachedQueryAbilitiesBar: Panel | null = null;
let hadAnyQueryMutOverride = false;
let hadAnyNativeLevelUpSuppress = false;
let hadAnyQueryLevelUpSuppress = false;

function buildCommanderAutoSuppressedLookup(): {
    exact: Record<string, boolean>;
    roots: Record<string, boolean>;
} {
    const exact: Record<string, boolean> = Object.create(null);
    const roots: Record<string, boolean> = Object.create(null);
    const slots = S.lastOmgTopData?.slots;
    if (!slots) return { exact, roots };
    for (const sid in slots) {
        const sl = slots[sid];
        if (!sl || sl.unlocked !== 1 || sl.slot_origin === "EMPTY" || !sl.ability_name) continue;
        const birthMeta =
            GENERATED_HERO_BIRTH_ABILITY_META[sl.ability_name] ??
            (sl.base_ability ? GENERATED_HERO_BIRTH_ABILITY_META[sl.base_ability] : undefined);
        const mode = resolveSlotLevelMode(sl, birthMeta?.scalesWithHeroLevel);
        if (!isSlotNonLearnableMode(mode)) continue;
        const ab = sl.ability_name.trim();
        if (ab) {
            exact[ab] = true;
            const root = resolveCanonicalParentAb(ab);
            if (root) roots[root] = true;
        }
        const base = (sl.base_ability || "").trim();
        if (base && base !== ab) {
            exact[base] = true;
            const baseRoot = resolveCanonicalParentAb(base);
            if (baseRoot) roots[baseRoot] = true;
        }
    }
    return { exact, roots };
}

function applyMutatedIconsToAbilitiesBar(
    bar: Panel | null,
    ownerEnt: EntityIndex = -1 as EntityIndex,
    isLocalCommander = false,
): { activeOverrides: boolean; activeSuppress: boolean } {
    if (!bar || !bar.IsValid()) return { activeOverrides: false, activeSuppress: false };
    const suppressed = isLocalCommander ? buildCommanderAutoSuppressedLookup() : null;
    const count = bar.GetChildCount();
    let activeOverrides = false;
    let activeSuppress = false;
    for (let i = 0; i < count; i++) {
        const slotPanel = bar.GetChild(i) as CachedNativeAbilChild | null;
        if (!slotPanel || !slotPanel.IsValid()) continue;
        let abilImg = slotPanel.__otAbilImg;
        if (abilImg === undefined || (abilImg !== null && !abilImg.IsValid())) {
            abilImg = (slotPanel.FindChildTraverse("AbilityImage") as AbilityImage | null) ?? null;
            slotPanel.__otAbilImg = abilImg;
        }
        if (!abilImg) continue;
        const abEnt = abilImg.contextEntityIndex;
        const abName = (abEnt > 0 ? Abilities.GetAbilityName(abEnt) : "") || abilImg.abilityname || "";
        const wantUri = abName !== "" ? (NON_SPELLICON_ABILITY_FALLBACK_URIS[abName] || "") : "";
        const effEnt = (abEnt > 0 ? abEnt : -1) as AbilityEntityIndex;
        if (wantUri !== "") {
            abilImg.SetImage(wantUri);
            abilImg.__otMutAppliedUri = wantUri;
            abilImg.__otMutAppliedEnt = effEnt;
            abilImg.__otMutAppliedOwner = ownerEnt;
            abilImg.__otMutAppliedAbName = abName;
            activeOverrides = true;
        } else if (abilImg.__otMutAppliedUri) {
            abilImg.__otMutAppliedUri = "";
            abilImg.__otMutAppliedEnt = effEnt;
            abilImg.__otMutAppliedOwner = ownerEnt;
            abilImg.__otMutAppliedAbName = abName;
            // Clearing BOTH m_hAbilityEntity (+0xe0) and m_nAbilityID (+0xe4)/m_strAbilityName (+0xd8)
            // forces CDOTA_UI_AbilityImage::UpdateImage() to reset m_strResolvedTextureName (+0xe8) = "",
            // so restoring abEnt / abName unconditionally invokes CImagePanel::SetImage with native/cosmetic icons:
            abilImg.contextEntityIndex = -1 as AbilityEntityIndex;
            abilImg.abilityname = "";
            if (abEnt > 0) {
                abilImg.contextEntityIndex = abEnt;
            } else if (abName !== "") {
                abilImg.abilityname = abName;
            }
        }

        let levelUpTab = slotPanel.__otLevelUpTab;
        if (levelUpTab === undefined || (levelUpTab !== null && !levelUpTab.IsValid())) {
            levelUpTab = slotPanel.FindChildTraverse("LevelUpTab") ?? null;
            slotPanel.__otLevelUpTab = levelUpTab;
        }
        let learnModeBtn = slotPanel.__otLearnModeBtn;
        if (learnModeBtn === undefined || (learnModeBtn !== null && !learnModeBtn.IsValid())) {
            learnModeBtn = slotPanel.FindChildTraverse("LearnModeButton") ?? null;
            slotPanel.__otLearnModeBtn = learnModeBtn;
        }
        let levelUpLight = slotPanel.__otLevelUpLight;
        if (levelUpLight === undefined || (levelUpLight !== null && !levelUpLight.IsValid())) {
            levelUpLight = slotPanel.FindChildTraverse("LevelUpLight") ?? null;
            slotPanel.__otLevelUpLight = levelUpLight;
        }
        let levelUpBurstFx = slotPanel.__otLevelUpBurstFx;
        if (levelUpBurstFx === undefined || (levelUpBurstFx !== null && !levelUpBurstFx.IsValid())) {
            levelUpBurstFx = slotPanel.FindChildTraverse("LevelUpBurstFXContainer") ?? null;
            slotPanel.__otLevelUpBurstFx = levelUpBurstFx;
        }
        const shouldSuppress =
            suppressed !== null &&
            abName !== "" &&
            (suppressed.exact[abName] === true || suppressed.roots[resolveCanonicalParentAb(abName)] === true);
        if (shouldSuppress) {
            if (levelUpTab && levelUpTab.style.visibility !== "collapse") {
                levelUpTab.style.visibility = "collapse";
            }
            if (learnModeBtn && learnModeBtn.style.visibility !== "collapse") {
                learnModeBtn.style.visibility = "collapse";
            }
            if (levelUpLight && levelUpLight.style.visibility !== "collapse") {
                levelUpLight.style.visibility = "collapse";
            }
            if (levelUpBurstFx && levelUpBurstFx.style.visibility !== "collapse") {
                levelUpBurstFx.style.visibility = "collapse";
            }
            activeSuppress = true;
        } else {
            if (levelUpTab && levelUpTab.style.visibility === "collapse") {
                levelUpTab.style.visibility = null;
            }
            if (learnModeBtn && learnModeBtn.style.visibility === "collapse") {
                learnModeBtn.style.visibility = null;
            }
            if (levelUpLight && levelUpLight.style.visibility === "collapse") {
                levelUpLight.style.visibility = null;
            }
            if (levelUpBurstFx && levelUpBurstFx.style.visibility === "collapse") {
                levelUpBurstFx.style.visibility = null;
            }
        }
    }
    return { activeOverrides, activeSuppress };
}

export function syncNativeHudMutatedIcons(hud: Panel | null, cmdEnt: EntityIndex, selectionEvent = false): void {
    const effCmdEnt = cmdEnt > 0 ? cmdEnt : getLocalCommanderEntIndex();
    const portraitEnt = Players.GetLocalPlayerPortraitUnit();
    if (selectionEvent || effCmdEnt !== savantOwner || portraitEnt !== S.lastMutIconPortraitEnt ||
        savantKit !== S.lastOmgTopData || !S.cachedNativeAbilitiesBar?.IsValid()) {
        syncNativeHudSavantGlow(hud, effCmdEnt, portraitEnt);
    }
    S.lastMutIconPortraitEnt = portraitEnt;
    S.lastMutIconSyncAt = Game.Time();

    if (
        S.hadAnyNativeMutOverride ||
        hadAnyNativeLevelUpSuppress ||
        (portraitEnt > 0 && Entities.IsValidEntity(portraitEnt))
    ) {
        if (!S.cachedNativeAbilitiesBar || !S.cachedNativeAbilitiesBar.IsValid()) {
            if (hud && hud.IsValid()) {
                S.cachedNativeAbilitiesBar = hud.FindChildTraverse("abilities");
            }
        }
        if (S.cachedNativeAbilitiesBar && S.cachedNativeAbilitiesBar.IsValid()) {
            const res = applyMutatedIconsToAbilitiesBar(
                S.cachedNativeAbilitiesBar,
                portraitEnt,
                effCmdEnt > 0 && portraitEnt === effCmdEnt,
            );
            S.hadAnyNativeMutOverride = res.activeOverrides;
            hadAnyNativeLevelUpSuppress = res.activeSuppress;
        } else {
            hadAnyNativeLevelUpSuppress = false;
        }
    }

    const queryEnt = Players.GetQueryUnit(Players.GetLocalPlayer());
    if (
        hadAnyQueryMutOverride ||
        hadAnyQueryLevelUpSuppress ||
        (queryEnt > 0 && Entities.IsValidEntity(queryEnt))
    ) {
        if (!cachedQueryAbilitiesBar || !cachedQueryAbilitiesBar.IsValid()) {
            if (hud && hud.IsValid()) {
                const qRoot = hud.FindChildTraverse("QueryUnit");
                cachedQueryAbilitiesBar = qRoot?.FindChildTraverse("abilities") ?? null;
            }
        }
        if (cachedQueryAbilitiesBar && cachedQueryAbilitiesBar.IsValid()) {
            const res = applyMutatedIconsToAbilitiesBar(
                cachedQueryAbilitiesBar,
                queryEnt,
                effCmdEnt > 0 && queryEnt === effCmdEnt,
            );
            hadAnyQueryMutOverride = res.activeOverrides;
            hadAnyQueryLevelUpSuppress = res.activeSuppress;
        } else {
            hadAnyQueryMutOverride = false;
            hadAnyQueryLevelUpSuppress = false;
        }
    }

    ensureInnateDisplayTooltipHooks(hud, queryEnt);
    refreshOpenAbilityTooltipIfActive();
}

export function refreshNativeSelection(): void {
    const hud = findDotaHudRoot();
    const cmdEnt = Players.GetPlayerHeroEntityIndex(Players.GetLocalPlayer());
    const portrait = Players.GetLocalPlayerPortraitUnit();
    syncEffectPortrait(portrait, portrait > 0 && Entities.IsValidEntity(portrait) && Entities.IsAlive(portrait));
    syncRootHudLayoutClasses(hud);
    syncNativeHudMutatedIcons(hud, cmdEnt, true);
    syncNativeHudUnitName(hud, cmdEnt);
    syncNativeGoldButtonDisplay();
}

function runMutatedIconsDeferredCycle(runImmediate: boolean): void {
    mutIconsDeferredPending = true;
    mutIconsDeferredDirty = false;
    if (runImmediate) {
        refreshNativeSelection();
    }
    tSched(0.02, refreshNativeSelection);
    tSched(0.06, () => {
        mutIconsDeferredPending = false;
        refreshNativeSelection();
        if (mutIconsDeferredDirty) {
            runMutatedIconsDeferredCycle(false);
        }
    });
}

export function syncNativeHudMutatedIconsDeferred(): void {
    S.unitNameVerifyUntilTime = Game.Time() + 0.25;
    if (mutIconsDeferredPending) {
        mutIconsDeferredDirty = true;
        return;
    }
    runMutatedIconsDeferredCycle(true);
}

// The engine recycles the same details panel for items, abilities, and Alt.
// Changing Label.text removes its dialog binding. Only write to our XML labels.
type TooltipRow = { label: LabelPanel | null; replaced?: Panel };
const prevTooltipCfg = uiCfg as OtCustomUIConfig & {
    __otAbilTtResetHook?: () => void;
    __otAbilTtHideHook?: () => void;
};
if (prevTooltipCfg.__otAbilTtResetHook) prevTooltipCfg.__otAbilTtResetHook();
else prevTooltipCfg.__otAbilTtHideHook?.();
const tooltipPool = rootPanel.FindChildTraverse("OtTooltipPool");
function tooltipRow(id: string): TooltipRow {
    return { label: (tooltipPool?.FindChild(id) as LabelPanel | null) ?? null };
}
const skillRow = tooltipRow("OtTooltipSkill");
const statsRow = tooltipRow("OtTooltipStats");
const extraRow = tooltipRow("OtTooltipExtra");
const itemGroup = tooltipPool?.FindChild("OtTooltipItemSection");
const itemBody = itemGroup?.FindChild("OtTooltipBody") as LabelPanel | null;
const itemCost = itemGroup?.FindChild("OtTooltipCosts") as LabelPanel | null;
const costWidth = tooltipPool?.FindChild("OtTooltipCostWidth");
const originalBody: TooltipRow = { label: null };
const refundRow = tooltipRow("OtTooltipRefund");
const originalTimer: TooltipRow = { label: null };
const itemCostRow: TooltipRow = { label: null };
const buyDeficit: TooltipRow = { label: null };
const parentDeficit: TooltipRow = { label: null };
const insufficientGold: TooltipRow = { label: null };
const abilityBody = tooltipRow("OtTooltipAbilityBody");
const abilityScepter = tooltipRow("OtTooltipAbilityScepter");
const abilityShard = tooltipRow("OtTooltipAbilityShard");
// A drafted spell can request a native upgrade that Dota cannot find on
// the current hero. Keep the two empty native strips separate from our text.
const missingScepter: TooltipRow = { label: null };
const missingShard: TooltipRow = { label: null };
const tooltipRows = [skillRow, statsRow, extraRow, originalBody, refundRow, originalTimer, missingScepter, missingShard,
    itemCostRow, buyDeficit, parentDeficit, insufficientGold,
    abilityBody, abilityScepter, abilityShard];

function unmountRow(row: TooltipRow): void {
    const { label, replaced } = row;
    // Only rows visible at the time of substitution are leased. Changing
    // style.visibility on Dota's shared container survives a hover change.
    if (replaced?.IsValid()) replaced.visible = true;
    row.replaced = undefined;
    if (label?.IsValid() && tooltipPool?.IsValid() && label.GetParent() !== tooltipPool) {
        label.visible = false;
        label.SetParent(tooltipPool);
    }
}

function hideForHover(row: TooltipRow, original: Panel | null | undefined): void {
    if (!original?.IsValid() || !original.visible) return;
    row.replaced = original;
    original.visible = false;
}

function mountRow(row: TooltipRow, before: Panel | null, html: string, replace: boolean, measured?: number): boolean {
    const label = row.label;
    if (!html || !label?.IsValid() || !before?.IsValid()) return false;
    const host = before.GetParent();
    if (!host?.IsValid()) return false;
    if (row.replaced && row.replaced !== before) unmountRow(row);
    setNativeTooltipLabelHtml(label, html);
    if (label.GetParent() !== host) label.SetParent(host);
    if (label.GetParent() !== host) return false;
    const column = measured ?? Math.floor(before.actuallayoutwidth / (before.actualuiscale_x || 1));
    label.style.width = column > 0 ? `${column}px` : "100%";
    label.style.whiteSpace = "normal";
    label.style.horizontalAlign = "left";
    label.style.marginBottom = "5px";
    label.style.color = "#b6c8d8";
    if (row === skillRow) {
        label.style.padding = "6px 10px 8px 10px";
        label.style.backgroundColor = "#1c1434ef";
        label.style.border = "1px solid #bc7eff9e";
    }
    host.MoveChildBefore(label, before);
    label.visible = true;
    if (replace && before.visible) {
        before.visible = false;
        row.replaced = before;
    }
    return true;
}

interface ResolvedTooltipMutator {
    headerDesc: string;
    headerName: string;
    bodyHtml: string;
}

interface TooltipSession {
    abilityName: string;
    ownerEnt: EntityIndex;
    abEntHint: AbilityEntityIndex;
    isEnemyItemPreview: boolean;
    isShopHover: boolean;
    isInnate?: boolean;
    isQueryInnate?: boolean;
    bossBase?: Readonly<Record<string, number>>;
    aggregate?: boolean;
    basePreview?: boolean;
    column?: number;
    details?: Panel;
    itemImg?: ItemImage | null;
    alt?: boolean;
    forge?: typeof S.lastBodyForgeData;
    balance?: number;
    maxMana?: number;
    mirror?: NetworkedData<OtStateNetTable>["mirage_potency"];
    ready?: boolean;
}

let tooltipSession: TooltipSession | undefined;
const relicIcon = tooltipPool?.FindChild("OtTooltipRelicImage") as ImagePanel | null;
let relicHeader: ItemImage | undefined;

function releaseTooltipRows(): void {
    if (relicHeader?.IsValid()) relicHeader.style.opacity = "1";
    relicHeader = undefined;
    for (const row of tooltipRows) unmountRow(row);
    for (const el of [itemGroup, costWidth, relicIcon]) {
        if (el?.IsValid() && tooltipPool?.IsValid() && el.GetParent() !== tooltipPool) {
            el.visible = false;
            el.SetParent(tooltipPool);
        }
    }
}

function endTooltipSession(): void {
    tooltipSession = undefined;
    releaseTooltipRows();
}

function endAbilityTooltipSession(): void {
    if (tooltipSession && !tooltipSession.isInnate) {
        endTooltipSession();
    }
}

function endInnateTooltipSession(): void {
    if (tooltipSession?.isInnate) {
        endTooltipSession();
    }
}

function buildMutatorTooltip(
    id: string,
    source: string,
    context = "",
): ResolvedTooltipMutator | null {
    const meta = resolveMutatorMeta(id);
    if (!meta) return null;
    const summary = normalizeMutatorProseForCompare(meta.summaryCn);
    const details = normalizeMutatorProseForCompare(meta.descCn);
    const lines: string[] = [];
    if (summary && !details.includes(summary)) lines.push(formatNativeMutatorProseHtml(meta.summaryCn));
    if (details) lines.push(formatNativeMutatorProseHtml(meta.descCn));
    if (context) lines.push(context);
    return {
        headerDesc: `${source} · ${id}`,
        headerName: meta.titleCn,
        bodyHtml: lines.join("<br>"),
    };
}

function resolveCommanderSlotForAbility(
    cleanAb: string,
    preferInnate = false,
): NetworkedData<OtOmgSlotPayload> | null {
    const slots = S.lastOmgTopData?.slots;
    if (!slots || !cleanAb) return null;
    const root = resolveCanonicalParentAb(cleanAb);
    if (preferInnate) {
        const innate = slots.INNATE_0;
        if (innate && innate.unlocked === 1 && innate.slot_origin !== "EMPTY" && innate.ability_name) {
            const base = (innate.base_ability || innate.birth_ability || innate.ability_name).trim();
            if (innate.ability_name === cleanAb || doesBoundAbilityMatchHovered(base, cleanAb, root)) {
                return innate;
            }
        }
    }
    for (const sid in slots) {
        const sl = slots[sid];
        if (!sl || sl.unlocked !== 1 || sl.slot_origin === "EMPTY" || !sl.ability_name) continue;
        const base = (sl.base_ability || sl.birth_ability || sl.ability_name).trim();
        if (sl.ability_name === cleanAb || doesBoundAbilityMatchHovered(base, cleanAb, root)) {
            return sl;
        }
    }
    return null;
}

function buildCommanderSlotModeHintHtml(
    slot: NetworkedData<OtOmgSlotPayload>,
    liveLevel: number,
    abMaxLevel: number,
): string {
    const birthMeta =
        GENERATED_HERO_BIRTH_ABILITY_META[slot.ability_name] ??
        (slot.base_ability ? GENERATED_HERO_BIRTH_ABILITY_META[slot.base_ability] : undefined);
    const mode = resolveSlotLevelMode(slot, birthMeta?.scalesWithHeroLevel);
    if (isAutoLevelScheduleMode(mode)) {
        const curve = getAutoLevelCurve(mode);
        const maxLv = Math.max(1, slot.max_level || abMaxLevel || curve.length);
        const curveStr = formatAutoLevelCurve(curve, maxLv);
        const cmdLv = Math.max(1, getLocalCommanderLevel());
        const nextLv = resolveNextAutoLevelForSlot(slot, cmdLv, curve, liveLevel);
        const status =
            liveLevel <= 0 && nextLv > 0
                ? `<font color='#FFD573'>${nextLv} 级自动解锁</font>`
                : nextLv > 0
                  ? `下级 <font color='#E5CE98'>Lv.${nextLv}</font>`
                  : "<font color='#6EE29A'>已满级</font>";
        return `<font color='#8ED8C4'><b>自动升级</b></font> · 主帅 ${curveStr} 级（${status}）`;
    }
    if (mode === "AUTO_INNATE") {
        return "<font color='#8ED8C4'><b>先天技能</b></font> · 随主帅升级（无需技能点）";
    }
    if (mode === "FIXED") {
        return "<font color='#8ED8C4'><b>先天技能</b></font> · 固定数值（无需技能点）";
    }
    return "";
}

function resolveLocalizedAghsText(name: string, kind: "scepter" | "shard"): string {
    const meta = GENERATED_HERO_BIRTH_ABILITY_META[name] ?? OMG_ABILITY_MAP[name];
    if (meta && !(kind === "scepter" ? meta.hasScepter : meta.hasShard)) return "";
    return tryLocalizeAbilityToken(name, kind + "_description");
}

// Consume a complete %key% before decoding the %% that may follow it.
// Ownerless previews must keep the original engine-provided upgrade text.
function interpolateSkillValues(rawLoc: string, abEnt: AbilityEntityIndex, untrained: boolean, freeCost = false): string {
    let complete = true;
    const name = Abilities.GetAbilityName(abEnt);
    const rank = untrained ? 0 : Abilities.GetLevel(abEnt) - 1;
    const rendered = rawLoc.replace(/\\n|\r?\n/g, "<br>")
        .replace(/%([a-zA-Z_]\w*)%|%%/g, (_m, key?: string) => {
            if (!key) return "%";
            const reported = untrained ? Abilities.GetLevelSpecialValueFor(abEnt, key, 0)
                : Abilities.GetSpecialValueFor(abEnt, key);
            const v = resolveAbilitySpecialValue(name, key, rank, reported, freeCost);
            if (!Number.isFinite(v)) {
                complete = false;
                return "";
            }
            return "<font color='#eee5c8'><b>" + abilityAmount(name, key, v) + "</b></font>";
        });
    return complete && !/\{[a-z]:[^}]+\}|%[a-zA-Z_]\w*%/.test(rendered) ? rendered : "";
}

function renderSkillTooltip(tt: Panel, ad: Panel, session: TooltipSession): boolean {
    const { ownerEnt, abilityName: name, abEntHint } = session;
    const bodyAnchor =
        ad.FindChildTraverse("AbilityDescriptionContainer") ??
        ad.FindChildTraverse("SimpleDescription") ??
        ad.FindChildTraverse("AbilityDescription");
    if (ownerEnt <= 0) {
        const base = birthDescription(name) || OMG_ABILITY_MAP[name]?.desc || "";
        if (base && bodyAnchor?.visible && !/%[a-zA-Z_]\w*%|\{[a-z]:[^}]+\}/.test(base)) {
            return mountRow(abilityBody, bodyAnchor, escHtml(base).replace(/\\n|\r?\n/g, "<br>"), true);
        }
        return true;
    }
    if (!Entities.IsValidEntity(ownerEnt)) return false;
    const commander = ownerEnt === getLocalCommanderEntIndex();
    const abEnt = abEntHint > 0 && Abilities.GetCaster(abEntHint) === ownerEnt &&
        Abilities.GetAbilityName(abEntHint) === name ? abEntHint : Entities.GetAbilityByName(ownerEnt, name);
    if (abEnt <= 0) return !commander && !!session.isInnate;
    const level = Abilities.GetLevel(abEnt);
    const untrained = level < 1;
    const freePractice = unitHasBuff(ownerEnt, "modifier_ot_prep_free_practice");
    const raw = tryLocalizeAbilityToken(name, "Description");
    if (bodyAnchor?.visible && /%[a-zA-Z_]\w*%/.test(raw)) {
        const text = interpolateSkillValues(raw, abEnt, untrained, freePractice);
        if (text) mountRow(abilityBody, bodyAnchor, text, true);
    }
    const slot = commander ? resolveCommanderSlotForAbility(name, !!session.isInnate) : null;
    const contents: string[] = [];
    if (slot) {
        const modeHint = buildCommanderSlotModeHintHtml(slot, level, Abilities.GetMaxLevel(abEnt));
        if (modeHint) contents.push(modeHint);
        const signature = slot.is_signature === 1;
        const mutId =
            slot.is_mutated === 1
                ? slot.mutator_id || parseMutationVariantId(slot.variant_id)?.mutatorId || ""
                : "";
        const mut = mutId
            ? buildMutatorTooltip(
                  mutId,
                  "技能改造",
                  signature ? `<font color='#FFD573'>招牌技能</font> +${BALANCE_UI.omg.signatureAmpPct}%` : "",
              )
            : null;
        if (mut) {
            contents.push(
                "<font color='#D7A6FF'><b>" + escHtml(mut.headerDesc + " · " + mut.headerName)
                    + "</b></font><br>" + mut.bodyHtml,
            );
        } else if (signature) {
            contents.push(`<font color='#FFD573'><b>招牌技能</b></font> +${BALANCE_UI.omg.signatureAmpPct}%`);
        }
    } else if (commander && (name === "ot_omg_empty_basic" || name === "ot_omg_empty_ult")) {
        const isUlt = name === "ot_omg_empty_ult";
        const curveStr = formatAutoLevelCurve(
            isUlt ? BALANCE_UI.omg.autoLevelUltimateLevels : BALANCE_UI.omg.autoLevelBasicLevels,
        );
        contents.push(
            `<font color='#8ED8C4'><b>${isUlt ? "待装入终极技能" : "待装入基础技能"}</b></font> · 主帅 ${curveStr} 级自动升级（无需技能点）`,
        );
    }
    for (const kind of ["scepter", "shard"] as const) {
        const scepter = kind === "scepter";
        const id = scepter ? "ScepterUpgradeDescription" : "ShardUpgradeDescription";
        const container = ad.FindChildTraverse(id) ?? tt.FindChildTraverse(id);
        if (!container?.IsValid()) continue;
        if (container.visible && !container.BHasClass("Hidden")) {
            if (!container.BHasClass("NoUpgrade") && container.GetChildCount() > 0) {
                const loc = resolveLocalizedAghsText(name, kind);
                const rawBody = container.FindChildrenWithClassTraverse("AghsBodyLabel")[0] ??
                    container.FindChildrenWithClassTraverse("AghsDescription")[0];
                if (rawBody?.visible && /%[a-zA-Z_]\w*%/.test(loc)) {
                    const text = interpolateSkillValues(loc, abEnt, untrained, freePractice);
                    if (text) mountRow(scepter ? abilityScepter : abilityShard, rawBody, text, true);
                }
                continue;
            }
            if (!commander) continue;
            // Hide only the failed lookup for this hover. Do not clear the
            // native class, which also controls real upgrades on the next spell.
            if (container.BHasClass("NoUpgrade")) {
                (scepter ? missingScepter : missingShard).replaced = container;
                container.visible = false;
            }
        }
        // A linked sub-ability must not inherit the parent's upgrade or its specials.
        const loc = resolveLocalizedAghsText(name, kind);
        if (!loc) continue;
        if (!commander) continue;
        const body = interpolateSkillValues(loc, abEnt, untrained, freePractice);
        if (!body) continue;
        const title = scepter ? "阿哈利姆神杖升级" : "阿哈利姆魔晶升级";
        const status = untrained ? "<font color='#E5CE98'>[1 级预览]</font>" : "<font color='#6EE29A'>[已激活]</font>";
        contents.push("<font color='#8FCAFF'><b>" + title + "</b></font> " + status + "<br>" + body);
    }
    if (!contents.length) {
        unmountRow(skillRow);
        return true;
    }
    const anchor =
        ad.FindChildTraverse("AbilityDescriptionOuterContainer") ??
        ad.FindChildTraverse("SimpleDescription") ??
        ad.FindChildTraverse("AbilityDescriptionContainer") ??
        ad.FindChildTraverse("AbilityDescription") ??
        ad.FindChildTraverse("AbilityCoreDetails");
    return mountRow(skillRow, anchor, contents.join("<br><br>"), false);
}

function isPanelObject(val: unknown): val is Panel {
    return typeof val === "object" && val !== null && typeof (val as Panel).IsValid === "function";
}

function findHoveredAbilityImage(panel: Panel): (AbilityImage | ItemImage) | null {
    if (!panel.IsValid()) return null;
    if (panel.paneltype === "DOTAAbilityImage" || panel.paneltype === "DOTAItemImage") {
        return panel as AbilityImage | ItemImage;
    }
    const childImg = (panel.FindChildTraverse("AbilityImage") ??
        panel.FindChildTraverse("ItemImage")) as (AbilityImage | ItemImage) | null;
    if (childImg && childImg.IsValid()) return childImg;

    let cur = panel.GetParent();
    for (let depth = 0; depth < 3 && cur && cur.IsValid(); depth++) {
        if (
            cur.paneltype === "DOTAAbilityPanel" ||
            cur.paneltype === "DOTAInventoryItem" ||
            cur.id === "ButtonSize" ||
            cur.id === "ButtonAndLevel" ||
            cur.id === "AbilityButton"
        ) {
            const sibImg = (cur.FindChildTraverse("AbilityImage") ??
                cur.FindChildTraverse("ItemImage")) as (AbilityImage | ItemImage) | null;
            if (sibImg && sibImg.IsValid()) return sibImg;
            cur = cur.GetParent();
            continue;
        }
        break;
    }
    return null;
}

function isInsideNativeInventoryItem(panel: Panel): boolean {
    let cur: Panel | null = panel;
    for (let depth = 0; depth < 5 && cur && cur.IsValid(); depth++) {
        if (cur.paneltype === "DOTAInventoryItem") return true;
        if (cur.paneltype === "DOTAShopItem") return false;
        cur = cur.GetParent();
    }
    return false;
}

function isPanelInsideQueryUnit(panel: Panel): boolean {
    let cur: Panel | null = panel;
    for (let depth = 0; depth < 12 && cur && cur.IsValid(); depth++) {
        if (cur.id === "QueryUnit") return true;
        cur = cur.GetParent();
    }
    return false;
}

type AbilityTooltipEventKind = "plain" | "ent" | "shop" | "live_item" | "live_inv";

function isEnemyItemTooltipSource(panel: Panel): boolean {
    let cur: Panel | null = panel;
    for (let depth = 0; depth < 10 && cur && cur.IsValid(); depth++) {
        const pid = cur.id;
        if (pid && (pid === "OtDpsPanel" || pid.indexOf("OtDps") === 0)) {
            return S.dpsMode === "taken";
        }
        cur = cur.GetParent();
    }
    return false;
}

function isNonMirageEnemyUnit(ent: EntityIndex): boolean {
    if (ent <= 0 || !Entities.IsValidEntity(ent)) return false;
    const localTeam = Players.GetTeam(Players.GetLocalPlayer());
    if (localTeam <= 0 || Entities.GetTeamNumber(ent) === localTeam) return false;
    return !unitHasBuff(ent, "modifier_ot_mirage_reflection_fx");
}

function isInsideShopPanel(panel: Panel | null): boolean {
    let cur = panel;
    for (let depth = 0; depth < 12 && cur && cur.IsValid(); depth++) {
        if (cur.paneltype === "DOTAShopItem" || cur.id === "shop" || cur.id === "QuickBuyRows") return true;
        cur = cur.GetParent();
    }
    return false;
}

function parseTooltipHoverSource(
    args: unknown[],
    evKind: AbilityTooltipEventKind,
): {
    abilityName: string;
    ownerEnt: EntityIndex;
    abEntHint: AbilityEntityIndex;
    isEnemyItemPreview: boolean;
    isShopHover: boolean;
} {
    let panel: Panel | null = null;
    let abilityName = "";
    let entArg = -1;

    if (evKind === "live_inv") {
        const source = args[0];
        const hasPanel0 = isPanelObject(source);
        panel = hasPanel0 && source.IsValid() ? source : null;
        const rawOwner = Number(hasPanel0 ? args[1] : args[0]);
        const rawSlot = Number(hasPanel0 ? args[2] : args[1]);
        const invOwner = (Number.isFinite(rawOwner) && rawOwner > 0 ? rawOwner : -1) as EntityIndex;
        const invSlot = Number.isFinite(rawSlot) && rawSlot >= 0 ? rawSlot : -1;
        let itemEnt = -1 as AbilityEntityIndex;
        if (invOwner > 0 && invSlot >= 0 && Entities.IsValidEntity(invOwner)) {
            itemEnt = Entities.GetItemInSlot(invOwner, invSlot);
        }
        const hoveredImg = itemEnt <= 0 && panel ? findHoveredAbilityImage(panel) : null;
        if (itemEnt <= 0 && hoveredImg && hoveredImg.IsValid() && hoveredImg.contextEntityIndex > 0) {
            itemEnt = hoveredImg.contextEntityIndex as AbilityEntityIndex;
        }
        let itemName = itemEnt > 0 ? (Abilities.GetAbilityName(itemEnt) || "").trim() : "";
        if (!itemName && hoveredImg && hoveredImg.paneltype === "DOTAItemImage") {
            itemName = ((hoveredImg as ItemImage).itemname || "").trim();
        }
        const isEnemy =
            (panel ? isEnemyItemTooltipSource(panel) : false) || isNonMirageEnemyUnit(invOwner);
        return {
            abilityName: itemName || "item_",
            ownerEnt: invOwner,
            abEntHint: itemEnt,
            isEnemyItemPreview: isEnemy,
            isShopHover: false,
        };
    }

    if (evKind === "live_item") {
        const source = args[0];
        const hasPanel0 = isPanelObject(source);
        panel = hasPanel0 && source.IsValid() ? source : null;
        const rawAbEnt = Number(hasPanel0 ? args[1] : args[0]);
        const abEnt = (Number.isFinite(rawAbEnt) && rawAbEnt > 0 ? rawAbEnt : -1) as AbilityEntityIndex;
        const caster = abEnt > 0 ? Abilities.GetCaster(abEnt) : (-1 as EntityIndex);
        if (abEnt > 0 && Abilities.IsItem(abEnt)) {
            const isEnemy =
                (panel ? isEnemyItemTooltipSource(panel) : false) || isNonMirageEnemyUnit(caster);
            return {
                abilityName: (Abilities.GetAbilityName(abEnt) || "").trim() || "item_",
                ownerEnt: caster,
                abEntHint: abEnt,
                isEnemyItemPreview: isEnemy,
                isShopHover: false,
            };
        }
        const validCaster = caster > 0 && Entities.IsValidEntity(caster) ? caster : (-1 as EntityIndex);
        return {
            abilityName: abEnt > 0 ? (Abilities.GetAbilityName(abEnt) || "").trim() : "",
            ownerEnt: validCaster,
            abEntHint: validCaster > 0 ? abEnt : (-1 as AbilityEntityIndex),
            isEnemyItemPreview: false,
            isShopHover: false,
        };
    }

    const hasEntArg = evKind === "ent";
    if (isPanelObject(args[0])) {
        panel = args[0].IsValid() ? args[0] : null;
        abilityName = typeof args[1] === "string" ? args[1] : "";
        if (hasEntArg) {
            entArg = Number(args[2]) || -1;
        }
    } else {
        abilityName =
            typeof args[0] === "string" ? args[0] : typeof args[1] === "string" ? args[1] : "";
        if (hasEntArg) {
            const rawEnt = typeof args[0] === "string" ? args[1] : args[2];
            entArg = Number(rawEnt) || -1;
        }
    }

    const cleanName = abilityName.trim();
    const isItemName = cleanName.indexOf("item_") === 0;
    let ownerEnt = -1 as EntityIndex;
    let abEntHint = -1 as AbilityEntityIndex;
    let isEnemyItemPreview = false;

    if (isItemName) {
        isEnemyItemPreview = !!panel && isEnemyItemTooltipSource(panel);
        const isShopHover = !isEnemyItemPreview && (evKind === "shop" || isInsideShopPanel(panel));
        if (!isEnemyItemPreview && evKind !== "shop") {
            if (entArg > 0) ownerEnt = entArg as EntityIndex;
            else if (panel && isPanelInsideQueryUnit(panel)) ownerEnt = Players.GetQueryUnit(Players.GetLocalPlayer());
            else if (panel && isInsideNativeInventoryItem(panel)) ownerEnt = Players.GetLocalPlayerPortraitUnit();
            if (ownerEnt > 0 && panel) {
                const image = findHoveredAbilityImage(panel);
                const ent = (image?.contextEntityIndex ?? -1) as AbilityEntityIndex;
                if (ent > 0 && Abilities.GetAbilityName(ent) === cleanName && Abilities.GetCaster(ent) === ownerEnt) {
                    abEntHint = ent;
                }
            }
            isEnemyItemPreview = isNonMirageEnemyUnit(ownerEnt);
        }
        return { abilityName: cleanName, ownerEnt, abEntHint, isEnemyItemPreview, isShopHover: isShopHover && !isEnemyItemPreview };
    }

    // An explicit unit takes precedence over an image retained by a reused panel.
    // Plain draft / hero-selection previews do not belong to the portrait hero.
    if (entArg > 0) ownerEnt = entArg as EntityIndex;
    if (panel?.IsValid()) {
        const image = findHoveredAbilityImage(panel);
        if (image?.IsValid() && image.contextEntityIndex > 0) {
            const ab = image.contextEntityIndex as AbilityEntityIndex;
            if (Abilities.GetAbilityName(ab) === cleanName) {
                const caster = Abilities.GetCaster(ab);
                if (caster > 0 && (ownerEnt <= 0 || caster === ownerEnt)) {
                    ownerEnt = caster;
                    abEntHint = ab;
                }
            }
        }
        if (ownerEnt <= 0 && isPanelInsideQueryUnit(panel)) ownerEnt = Players.GetQueryUnit(Players.GetLocalPlayer());
        if (ownerEnt <= 0 && (panel.paneltype === "DOTAAbilityPanel" || panel.FindAncestor("abilities"))) {
            ownerEnt = Players.GetLocalPlayerPortraitUnit();
        }
    }

    return { abilityName: cleanName, ownerEnt, abEntHint, isEnemyItemPreview, isShopHover: false };
}

function itemPotency(session: TooltipSession): [number, number] {
    const ent = session.ownerEnt;
    if (session.aggregate || session.basePreview) return [0, 0];
    if (ent <= 0 || ent === getLocalCommanderEntIndex()) {
        const forge = S.lastBodyForgeData;
        if (forge && ent > 0 && forge.cmd_entindex !== undefined && forge.cmd_entindex !== ent) return [0, 0];
        return readCommanderPotencyFracsUi(forge);
    }
    // Read the mirror's own committed fractions. Strong Manta illusions inherit
    // their source's investment; weak illusions never receive Item Potency.
    const mirror = S.lastState?.mirage_potency;
    if (mirror?.entindex === ent) return [mirror.direct, mirror.attr];
    const isIllusion = Entities.IsIllusion(ent);
    const count = Entities.GetNumBuffs(ent);
    let hasStrongManta = false;
    let mantaCaster = -1 as EntityIndex;
    let hasDagon = false;
    for (let i = 0; i < count; ++i) {
        const buff = Entities.GetBuff(ent, i);
        const name = Buffs.GetName(ent, buff);
        if (name === "modifier_ot_tw_dagon_5_passive") hasDagon = true;
        else if (name === "modifier_ot_tw_manta_strong_illusion") {
            hasStrongManta = true;
            mantaCaster = Buffs.GetCaster(ent, buff);
        }
    }
    if (isIllusion && !hasStrongManta) return [0, 0];
    const enemy = Entities.GetTeamNumber(ent) !== Players.GetTeam(Players.GetLocalPlayer());
    let direct = 0;
    let attr = 0;
    if (hasStrongManta && mirror && mantaCaster === mirror.entindex) {
        direct = mirror.direct;
        attr = mirror.attr;
    } else if (!enemy) {
        [direct, attr] = readCommanderPotencyFracsUi(S.lastBodyForgeData);
    }
    if (hasDagon) direct = Math.max(direct, CUSTOM_ITEM_POTENCY_CFG_GEN.dagonPotencyFrac);
    return [direct, attr];
}

function renderItemPrices(ad: Panel, session: TooltipSession): void {
    const name = session.abilityName;
    const relic = BOSS_RELIC_BY_ITEM[name];
    session.balance = S.lastState?.gold;
    session.mirror = S.lastState?.mirage_potency;
    // Valve's native #BuyCostLabel + #BuyCostDeficit display exact integer gold next to the shop icon.
    // Hide the cost container on relics & enemy previews, and suppress deficit lines outside the shop.
    const hidePrice = !!relic || session.isEnemyItemPreview || !!session.aggregate;
    if (hidePrice) {
        const buyLbl = ad.FindChildTraverse("BuyCostLabel");
        const buyParent = buyLbl?.GetParent() ?? null;
        const costBox = ad.FindChildTraverse("ItemCost") ??
            (buyParent && buyParent.id !== "AbilityHeader" && buyParent.id !== "Header" && buyParent.id !== "AbilityDetails"
                ? buyParent : buyLbl);
        hideForHover(itemCostRow, costBox);
        hideForHover(buyDeficit, ad.FindChildTraverse("BuyCostDeficit"));
        hideForHover(parentDeficit, ad.FindChildTraverse("ParentBuyCostDeficit"));
        hideForHover(insufficientGold, ad.FindChildTraverse("NotEnoughGoldLabel"));
    } else if (!session.isShopHover) {
        hideForHover(buyDeficit, ad.FindChildTraverse("BuyCostDeficit"));
        hideForHover(parentDeficit, ad.FindChildTraverse("ParentBuyCostDeficit"));
        hideForHover(insufficientGold, ad.FindChildTraverse("NotEnoughGoldLabel"));
    }
    const sale = ad.FindChildTraverse("SellPriceLabel");
    const timer = ad.FindChildTraverse("SellPriceTimeLabel");
    const footer = relic ? `${relic.relicUid} · 首领遗物 · 不可出售` : "";
    if (footer && sale) mountRow(refundRow, sale, footer, true, session.column);
    else if (relic) hideForHover(refundRow, sale);
    if (relic) hideForHover(originalTimer, timer);
}

const itemCosts = [
    ["AbilityCastRange", "施法距离", " 码", "HasCastRange"],
    ["AbilityCooldown", "冷却", " 秒", "HasCooldown"],
    ["AbilityManaCost", "法力", "", "HasManaCost"],
    ["AbilityHealthCost", "生命", "", "HasHealthCost"],
] as const;

function renderItemTooltip(ad: Panel, session: TooltipSession): boolean {
    const { abilityName: name, bossBase } = session;
    const meta = ITEM_UI_MAP[name];
    if (!meta || ad.id !== "AbilityDetails" || ad.BHasClass("IsRecipe") || ad.BHasClass("ShowScepterOnly")) return true;
    const core = ad.FindChildTraverse("AbilityCoreDetails");
    const outer = core?.FindChild("AbilityDescriptionOuterContainer");
    const inner = outer?.FindChild("AbilityDescriptionContainer");
    const costs = outer?.FindChild("CurrentItemCosts");
    const components = core?.FindChild("ComponentListContainer");
    if (components?.visible && components.GetChildCount() && components.actuallayoutheight > 0) return true;
    if (!core?.IsValid() || !outer?.IsValid() || !inner?.IsValid() || !costs?.IsValid() ||
        !outer.visible || !inner.visible || !itemGroup?.IsValid() || !costWidth?.IsValid() ||
        !itemBody?.IsValid() || !itemCost?.IsValid()) return false;
    const measured = Math.floor(inner.actuallayoutwidth / (inner.actualuiscale_x || 1));
    if (measured > 0) session.column = measured;
    const width = session.column;
    if (!width || core.actuallayoutwidth <= 0) return false;
    const [direct, attr] = itemPotency(session);
    const raw = tryLocalizeAbilityToken(name, "Description");
    const description = renderItemTooltipText(raw, name, direct, attr, "dock", bossBase);
    const read = (key: string) => itemTooltipValue(name, key, direct, attr, bossBase);
    const changed = (key: string) => read(key) !== meta.base[key] || !Number.isInteger(meta.base[key]);
    const value = (key: string, pct: number, signed: boolean) => {
        const n = read(key);
        const isGold = (meta.goldKeys?.indexOf(key) ?? -1) >= 0;
        const eff = isGold ? Math.floor(n) : n;
        const amount = signed ? eff : Math.abs(eff);
        const text = isGold ? goldText(amount) : formatItemPotencyUiNum(amount);
        return "<font color='#e5dcad'><b>" + text +
            (pct ? "%" : "") + "</b></font>";
    };
    const stats = meta.stats?.some(([k]) => changed(k)) ? meta.stats : undefined;
    const extras = meta.extraStats?.some(([k]) => changed(k)) ? meta.extraStats : undefined;
    const top = core.FindChild("AbilityAttributes");
    const extra = core.FindChild("AbilityExtraAttributes");
    if ((stats && (!top?.IsValid() || !stats.every(([k]) => Number.isFinite(read(k))))) ||
        (extras && (!extra?.IsValid() || !extras.every(([k]) => Number.isFinite(read(k)))))) return true;
    const topHtml = stats?.map(([k, sign, text, pct]) => sign + " " + value(k, pct, false) + " " + escHtml(text)).join("<br>");
    const extraHtml = extras?.map(([k, text, pct]) => escHtml(text) + " " + value(k, pct, true)).join("<br>");
    const relic = BOSS_RELIC_BY_ITEM[name];
    const live = session.abEntHint > 0;
    const dynamic = meta.base.mana_cost_max_pct !== undefined;
    let complete = true;
    let replaceCosts = dynamic && !live;
    const badges: string[] = [];
    for (const [key, label, unit, flag] of itemCosts) {
        if (key === "AbilityManaCost" && dynamic) {
            const rate = read("mana_cost_max_pct");
            const maxMana = live && session.ownerEnt > 0 ? resolveTooltipMaxMana(session.ownerEnt) : 0;
            session.maxMana = live && session.ownerEnt > 0 ? maxMana : undefined;
            const amount = live ? Math.floor(maxMana * rate * 0.01 + 0.5) : 0;
            replaceCosts = true;
            badges.push(live ? `法力 ${amount}` : `最大法力 ${formatItemPotencyUiNum(rate)}%`);
        } else if (meta.base[key] > 0) {
            if (changed(key)) replaceCosts = true;
            badges.push(label + " " + formatItemPotencyUiNum(read(key)) + unit);
        } else if (ad.BHasClass(flag)) complete = false;
    }
    // Keep an incomplete native cost group together. Never imply that an
    // unresolved field is free. Sale and purchase quotes are independent.
    if (replaceCosts && !complete) return true;
    const keepCosts = !replaceCosts && costs.visible && costs.actuallayoutheight > 0;
    if (!replaceCosts && !keepCosts && badges.length) return false;
    const legend = session.aggregate
        ? "伤害合计 · " + (bossBase ? "首领基础数值" : "物品基础数值")
        : session.basePreview
          ? bossBase
              ? "首领基础数值"
              : "物品基础数值"
          : "";
    const needText = !!description && (!!relic || !!legend || !!bossBase || replaceCosts ||
        keepCosts || /%[a-zA-Z_]\w*%/.test(raw));
    if (!needText && !topHtml && !extraHtml) return true;

    if (relic) {
        const header = ad.FindChildTraverse("ItemImage") as ItemImage | null;
        if (header?.IsValid() && relicIcon?.IsValid() && header.GetParent()?.IsValid() &&
            header.actuallayoutwidth > 0 && header.actuallayoutheight > 0) {
            const parent = header.GetParent()!;
            const ix = Math.round(header.actuallayoutwidth / (header.actualuiscale_x || 1));
            const iy = Math.round(header.actuallayoutheight / (header.actualuiscale_y || 1));
            relicIcon.style.width = `${ix}px`;
            relicIcon.style.marginRight = `-${ix}px`;
            relicIcon.style.height = `${iy}px`;
            relicIcon.style.verticalAlign = "center";
            relicIcon.SetImage(relic.texture);
            relicIcon.SetParent(parent);
            if (relicIcon.GetParent() === parent) {
                parent.MoveChildBefore(relicIcon, header);
                relicIcon.visible = true;
                // Keep native identity and measurement intact for reuse checks.
                relicHeader = header;
                header.style.opacity = "0";
            }
        }
    }

    // Nothing engine-owned is reparented. The only hidden
    // panels are leased by this exact hover. Roll back any failed mount.
    if (needText) {
        itemGroup.style.flowChildren = "down";
        itemGroup.style.width = `${width}px`;
        for (const line of [itemCost, itemBody]) {
            line.style.width = "100%";
            line.style.whiteSpace = "normal";
            line.style.marginBottom = "5px";
            line.style.color = "#b6c8d8";
        }
        let costHtml = "";
        if (replaceCosts) {
            for (let i = 0; i < badges.length; i += 2) {
                if (i) costHtml += "<br>";
                costHtml += badges.slice(i, i + 2).join(" · ");
            }
        }
        itemCost.visible = !!costHtml;
        if (costHtml) setNativeTooltipLabelHtml(itemCost, "<font color='#99ceff'>" + costHtml + "</font>");
        setNativeTooltipLabelHtml(itemBody, (legend ? "<b>" + legend + "</b><br>" : "") + description);
        itemGroup.SetParent(core);
        if (itemGroup.GetParent() !== core) return false;
        if (keepCosts) {
            // The overlay sizes to its text. Retain the measured column
            // while its native badges occupy their own row above the body.
            costWidth.style.width = `${width}px`;
            costWidth.style.height = "0px";
            costWidth.SetParent(outer);
            if (costWidth.GetParent() !== outer) return false;
            costWidth.visible = true;
            core.MoveChildAfter(itemGroup, outer);
            originalBody.replaced = inner;
        } else {
            core.MoveChildBefore(itemGroup, outer);
            originalBody.replaced = outer;
        }
        originalBody.replaced.visible = false;
        itemGroup.visible = true;
    }
    if (topHtml && !mountRow(statsRow, top, topHtml, true, width)) return false;
    if (extraHtml && !mountRow(extraRow, extra, extraHtml, true, width)) return false;
    return true;
}

function resolveTooltipMaxMana(ownerEnt: EntityIndex): number {
    if (ownerEnt <= 0) return 0;
    if (ownerEnt === S.lastState?.commander_entindex) {
        const inCombat = S.currentPhase === "COMBAT";
        const cmdMaxMana = inCombat
            ? (S.lastCombatTick?.commander_max_mana ?? S.lastState.commander_max_mana)
            : S.lastState.commander_max_mana;
        if (cmdMaxMana !== undefined) return cmdMaxMana;
    }
    const sel = S.lastSelectedEffects;
    if (
        sel &&
        sel.entindex === ownerEnt &&
        sel.phase === S.lastState?.phase &&
        sel.round === S.lastState?.round &&
        sel.max_mana !== undefined
    ) {
        return sel.max_mana;
    }
    return Entities.IsValidEntity(ownerEnt) ? cleanEngineFloat32(Entities.GetMaxMana(ownerEnt)) : 0;
}

function getCachedAbilityTooltipPanel(): Panel | null {
    if (S.cachedAbilityTooltip?.IsValid()) return S.cachedAbilityTooltip;
    const hud = findDotaHudRoot();
    if (!hud?.IsValid()) return null;
    S.cachedAbilityTooltip = hud.FindChildTraverse("DOTAAbilityTooltip");
    return S.cachedAbilityTooltip?.IsValid() ? S.cachedAbilityTooltip : null;
}

function getCachedInnateTooltipPanel(): Panel | null {
    if (S.cachedInnateTooltip?.IsValid() && S.cachedInnateTooltip.id === "DOTAHUDInnateStatusTooltip") {
        return S.cachedInnateTooltip;
    }
    const hud = findDotaHudRoot();
    if (!hud?.IsValid()) return null;
    const tooltips = hud.FindChildTraverse("Tooltips");
    const statusTt =
        tooltips?.FindChildTraverse("DOTAHUDInnateStatusTooltip") ??
        hud.FindChildTraverse("DOTAHUDInnateStatusTooltip");
    if (statusTt?.IsValid()) {
        S.cachedInnateTooltip = statusTt;
        return statusTt;
    }
    if (S.cachedInnateTooltip?.IsValid()) return S.cachedInnateTooltip;
    const fallbackTt =
        tooltips?.FindChildTraverse("DOTAHUDInnateTooltip") ??
        hud.FindChildTraverse("DOTAHUDInnateTooltip");
    if (fallbackTt?.IsValid()) {
        S.cachedInnateTooltip = fallbackTt;
        return fallbackTt;
    }
    return null;
}

function getTooltipPanelForSession(session: TooltipSession): Panel | null {
    return session.isInnate ? getCachedInnateTooltipPanel() : getCachedAbilityTooltipPanel();
}

function visibleDetails(tt: Panel, isInnate = false): Panel | null {
    if (isInnate) {
        const innateAd = tt.FindChildTraverse("InnateAbilityDetails");
        if (innateAd?.IsValid() && innateAd.visible && !innateAd.BHasClass("Hidden")) return innateAd;
    }
    const ad = tt.FindChildTraverse("AbilityDetails");
    if (ad?.IsValid() && ad.visible && !ad.BHasClass("Hidden")) return ad;
    const v2 = tt.FindChildTraverse("AbilityDetailsV2");
    return v2?.IsValid() && v2.visible && !v2.BHasClass("Hidden") ? v2 : null;
}

function displayedItemName(img: ItemImage | null | undefined): string {
    if (!img?.IsValid() || !img.visible || img.BHasClass("Hidden")) return "";
    const name = (img.itemname || "").trim();
    return name.startsWith("item_") && name !== "item_" ? name : "";
}

function applyTooltipSession(session: TooltipSession, allowPriceOnly = false): boolean {
    const tt = getTooltipPanelForSession(session);
    if (!tt?.visible) return false;
    if (session.isInnate && tt.BHasClass("NoInnate")) {
        endTooltipSession();
        return true;
    }
    const ad = visibleDetails(tt, !!session.isInnate);
    if (!ad) return false;
    if (session.isInnate && !session.abilityName) {
        if (session.ownerEnt <= 0 || !Entities.IsValidEntity(session.ownerEnt)) return false;
        const candidates = [
            tt.FindChildTraverse("InnateImage") as AbilityImage | null,
            ad.FindChildTraverse("AbilityImage") as AbilityImage | null,
        ];
        for (let i = 0; i < candidates.length; i++) {
            const img = candidates[i];
            if (!img?.IsValid()) continue;
            const ent = (img.contextEntityIndex ?? -1) as AbilityEntityIndex;
            const entValidForOwner = ent > 0 && Abilities.GetCaster(ent) === session.ownerEnt;
            if (ent > 0 && !entValidForOwner) continue;
            const nm = (
                (entValidForOwner ? Abilities.GetAbilityName(ent) : "") ||
                img.abilityname ||
                ""
            ).trim();
            if (!nm) continue;
            const ownerAbEnt = entValidForOwner ? ent : Entities.GetAbilityByName(session.ownerEnt, nm);
            if (entValidForOwner || ownerAbEnt > 0) {
                session.abilityName = nm;
                if (ownerAbEnt > 0) {
                    session.abEntHint = ownerAbEnt;
                }
                break;
            }
        }
        if (!session.abilityName) return false;
    }
    const item = session.abilityName.startsWith("item_");
    if (item) {
        if (ad.id !== "AbilityDetails") return false;
        const img = session.details === ad && session.itemImg?.IsValid()
            ? session.itemImg
            : (ad.FindChildTraverse("ItemImage") as ItemImage | null);
        session.itemImg = img;
        const visibleName = displayedItemName(img);
        if (!visibleName || visibleName !== session.abilityName) return false;
        if (session.ownerEnt > 0 && !Entities.IsValidEntity(session.ownerEnt)) return false;
        if (session.abEntHint > 0 && (Abilities.GetAbilityName(session.abEntHint) !== visibleName ||
            Abilities.GetCaster(session.abEntHint) !== session.ownerEnt)) return false;
    }
    releaseTooltipRows();
    session.details = ad;
    session.alt = GameUI.IsAltDown();
    session.forge = S.lastBodyForgeData;
    session.maxMana = undefined;
    const ok = item ? renderItemTooltip(ad, session) : renderSkillTooltip(tt, ad, session);
    if (!ok) releaseTooltipRows();
    // Keep quotes independent of the description. A missing localization
    // or a native-only component section cannot change the currency unit.
    if (item) renderItemPrices(ad, session);
    return ok || (allowPriceOnly && item && !!(itemCostRow.replaced || buyDeficit.replaced || refundRow.replaced));
}

function refreshOpenAbilityTooltipIfActive(): void {
    const session = tooltipSession;
    if (!session?.ready || session.abilityName.startsWith("item_")) return;
    if (session.isInnate) {
        const curUnit = session.isQueryInnate
            ? Players.GetQueryUnit(Players.GetLocalPlayer())
            : Players.GetLocalPlayerPortraitUnit();
        if (curUnit !== session.ownerEnt) {
            endTooltipSession();
            return;
        }
    }
    applyTooltipSession(session);
}

// A scheduled callback belongs to one hover. A delayed item callback must
// never restore a row or cancel the newer ability hover on the shared panel.
function watchTooltip(session: TooltipSession): void {
    if (tooltipSession !== session) return;
    const tt = getTooltipPanelForSession(session);
    if (!tt?.visible || (session.isInnate && tt.BHasClass("NoInnate"))) {
        endTooltipSession();
        return;
    }
    if (session.isInnate) {
        const curUnit = session.isQueryInnate
            ? Players.GetQueryUnit(Players.GetLocalPlayer())
            : Players.GetLocalPlayerPortraitUnit();
        if (curUnit !== session.ownerEnt || !Entities.IsValidEntity(session.ownerEnt)) {
            endTooltipSession();
            return;
        }
    }
    // Only observe layout and cached snapshots. Unit stats are not polled.
    const item = session.abilityName.startsWith("item_");
    if (item && session.details?.IsValid()) {
        if (!session.itemImg?.IsValid()) {
            session.itemImg = session.details.FindChildTraverse("ItemImage") as ItemImage | null;
        }
        if (displayedItemName(session.itemImg) !== session.abilityName ||
            (session.ownerEnt > 0 && !Entities.IsValidEntity(session.ownerEnt)) ||
            (session.abEntHint > 0 && Abilities.GetCaster(session.abEntHint) !== session.ownerEnt)) {
            endTooltipSession();
            return;
        }
    }
    if (session.alt !== GameUI.IsAltDown() || !session.details?.IsValid() ||
        !session.details.visible || session.details.BHasClass("Hidden") ||
        (item && (session.forge !== S.lastBodyForgeData || session.balance !== S.lastState?.gold ||
            session.mirror !== S.lastState?.mirage_potency ||
            (session.maxMana !== undefined && resolveTooltipMaxMana(session.ownerEnt) !== session.maxMana)))) {
        if (!applyTooltipSession(session, true)) {
            endTooltipSession();
            return;
        }
        if (tooltipSession !== session) return;
    }
    tSched(0.1, () => watchTooltip(session));
}

function startTooltipSession(session: TooltipSession): void {
    tooltipSession = session;
    const attach = (attempt: number): void => {
        if (tooltipSession !== session) return;
        if (!applyTooltipSession(session, attempt >= 4)) {
            if (attempt < 4) tSched(0.02, () => attach(attempt + 1));
            else endTooltipSession();
            return;
        }
        if (tooltipSession !== session) return;
        session.ready = true;
        if (tooltipRows.some(row => row.replaced || (row.label?.IsValid() && row.label.GetParent() !== tooltipPool))) {
            tSched(0.1, () => watchTooltip(session));
        }
    };
    tSched(0.01, () => attach(0));
}

type TooltipGuardConfig = OtCustomUIConfig & {
    __otAghsAbilHook?: (abName: string, entIdx: number) => void;
    __otAbilTtV2Hooked?: boolean;
    __otAbilTtV3Hooked?: boolean;
    __otInnateTtHooked?: boolean;
    __otAbilTtShowHook?: (args: unknown[], evKind: AbilityTooltipEventKind) => void;
    __otInnateTtShowHook?: (args: unknown[], fallbackSource?: Panel | null) => void;
    __otAbilTtResetHook?: () => void;
    __otAbilTtHideHook?: () => void;
    __otInnateTtHideHook?: () => void;
    __otShopEventHooked?: boolean;
    __otShopEventSync?: (delaySec: number) => void;
};

type InnateBoundPanel = Panel & { __otInnateTtBound?: boolean };

let cachedMainInnateTargets: InnateBoundPanel[] = [];
let cachedQueryInnateTargets: InnateBoundPanel[] = [];
let lastQueryInnateScanEnt = -1 as EntityIndex;
let queryInnateScanRetryAt = -10;
let lastInnateShowFrameTime = -1;

function getTooltipGuardCfg(): TooltipGuardConfig {
    return uiCfg as TooltipGuardConfig;
}

function areInnateTargetsBoundValid(targets: InnateBoundPanel[]): boolean {
    if (targets.length === 0) return false;
    for (let i = 0; i < targets.length; i++) {
        const p = targets[i];
        if (!p?.IsValid() || !p.__otInnateTtBound) return false;
    }
    return true;
}

function collectInnateDisplayTargets(container: Panel | null): InnateBoundPanel[] {
    if (!container?.IsValid()) return [];
    const targets: InnateBoundPanel[] = [];
    const add = (p: Panel | null | undefined): void => {
        if (p?.IsValid() && targets.indexOf(p as InnateBoundPanel) < 0) {
            targets.push(p as InnateBoundPanel);
        }
    };
    const innateIcon = container.FindChildTraverse("InnateIcon");
    let innateDisplay: Panel | null = null;
    let iconContents: Panel | null = null;
    for (
        let cur = innateIcon?.GetParent() ?? null, depth = 0;
        cur?.IsValid() && cur !== container && depth < 6;
        depth++
    ) {
        if (!iconContents && cur.id === "ContentsContainer") {
            iconContents = cur;
        }
        if (cur.paneltype === "DOTAHudInnateDisplay" || cur.BHasClass("RootInnateDisplay")) {
            innateDisplay = cur;
            break;
        }
        cur = cur.GetParent();
    }
    if (!innateDisplay) {
        const byClass = container.FindChildrenWithClassTraverse("RootInnateDisplay");
        if (byClass && byClass.length > 0 && byClass[0]?.IsValid()) {
            innateDisplay = byClass[0];
        }
    }
    let contents: Panel | null = innateDisplay
        ? innateDisplay.FindChildTraverse("ContentsContainer")
        : iconContents;
    if (!innateDisplay) {
        const fallbackContents = container.FindChildTraverse("ContentsContainer");
        if (fallbackContents?.IsValid()) {
            const parent = fallbackContents.GetParent();
            if (
                parent?.IsValid() &&
                parent !== container &&
                (parent.paneltype === "DOTAHudInnateDisplay" || parent.BHasClass("RootInnateDisplay"))
            ) {
                innateDisplay = parent;
                contents = fallbackContents;
            }
        }
    }
    add(innateIcon);
    if (innateDisplay !== null || innateIcon !== null) {
        add(contents);
    }
    add(innateDisplay);
    return targets;
}

function bindInnateTargets(targets: InnateBoundPanel[]): void {
    const guardCfg = getTooltipGuardCfg();
    for (let i = 0; i < targets.length; i++) {
        const target = targets[i];
        if (!target?.IsValid() || target.__otInnateTtBound) continue;
        target.__otInnateTtBound = true;
        $.RegisterEventHandler("DOTAShowInnateDisplayTooltip", target, (...args: unknown[]) => {
            guardCfg.__otInnateTtShowHook?.(args, target);
        });
        $.RegisterEventHandler("DOTAHideInnateDisplayTooltip", target, () => {
            guardCfg.__otInnateTtHideHook?.();
        });
    }
}

function ensureInnateDisplayTooltipHooks(hud: Panel | null, queryEnt: EntityIndex = -1 as EntityIndex): void {
    if (!hud?.IsValid()) return;
    if (!areInnateTargetsBoundValid(cachedMainInnateTargets)) {
        const mainContainer =
            hud.FindChildTraverse("center_block")?.FindChildTraverse("AbilitiesAndStatBranch") ??
            hud.FindChildTraverse("AbilitiesAndStatBranch");
        cachedMainInnateTargets = collectInnateDisplayTargets(mainContainer);
        bindInnateTargets(cachedMainInnateTargets);
    }
    if (!areInnateTargetsBoundValid(cachedQueryInnateTargets)) {
        const now = Game.Time();
        const newQuery = queryEnt > 0 && queryEnt !== lastQueryInnateScanEnt;
        if (newQuery || now >= queryInnateScanRetryAt) {
            if (queryEnt > 0) lastQueryInnateScanEnt = queryEnt;
            const qRoot = hud.FindChildTraverse("QueryUnit");
            cachedQueryInnateTargets = collectInnateDisplayTargets(qRoot);
            bindInnateTargets(cachedQueryInnateTargets);
            queryInnateScanRetryAt = cachedQueryInnateTargets.length > 0 ? -10 : now + (newQuery ? 0.05 : 1.0);
        }
    }
}

function handleShowInnateTooltipEvent(args: unknown[], fallbackSource?: Panel | null): void {
    const source =
        isPanelObject(args[0]) && args[0].IsValid()
            ? args[0]
            : fallbackSource?.IsValid()
              ? fallbackSource
              : null;
    const isQueryInnate = !!source && isPanelInsideQueryUnit(source);
    const ownerEnt = isQueryInnate
        ? Players.GetQueryUnit(Players.GetLocalPlayer())
        : Players.GetLocalPlayerPortraitUnit();
    const nowFrame = $.FrameTime();
    if (
        tooltipSession?.isInnate &&
        tooltipSession.isQueryInnate === isQueryInnate &&
        tooltipSession.ownerEnt === ownerEnt &&
        lastInnateShowFrameTime === nowFrame
    ) {
        return;
    }
    endTooltipSession();
    if (ownerEnt <= 0 || !Entities.IsValidEntity(ownerEnt)) return;
    lastInnateShowFrameTime = nowFrame;

    let abilityName = "";
    let abEntHint = -1 as AbilityEntityIndex;
    if (ownerEnt === getLocalCommanderEntIndex()) {
        const innateSlot = S.lastOmgTopData?.slots?.INNATE_0;
        if (innateSlot && innateSlot.unlocked === 1 && innateSlot.slot_origin !== "EMPTY" && innateSlot.ability_name) {
            abilityName = innateSlot.ability_name.trim();
            if (abilityName) {
                abEntHint = Entities.GetAbilityByName(ownerEnt, abilityName);
            }
            if (abEntHint <= 0 && innateSlot.base_ability) {
                const baseName = innateSlot.base_ability.trim();
                const baseEnt = baseName ? Entities.GetAbilityByName(ownerEnt, baseName) : (-1 as AbilityEntityIndex);
                if (baseEnt > 0) {
                    abilityName = baseName;
                    abEntHint = baseEnt;
                }
            }
        }
    }

    startTooltipSession({
        abilityName,
        ownerEnt,
        abEntHint,
        isEnemyItemPreview: false,
        isShopHover: false,
        isInnate: true,
        isQueryInnate,
    });
}

function handleShowAbilityTooltipEvent(args: unknown[], evKind: AbilityTooltipEventKind): void {
    endTooltipSession();
    const session: TooltipSession = parseTooltipHoverSource(args, evKind);
    const { abilityName: name, ownerEnt } = session;
    if (!name) return;
    if (name.startsWith("item_")) {
        if (!ITEM_UI_MAP[name] || name.startsWith("item_recipe_")) return;
        const source = isPanelObject(args[0]) && args[0].IsValid() ? args[0] : null;
        session.aggregate = !!source?.FindAncestor("OtDpsMeter");
        session.basePreview = ownerEnt <= 0 && session.isEnemyItemPreview;
        if (session.isEnemyItemPreview && (ownerEnt <= 0 ||
            (Entities.IsValidEntity(ownerEnt) && Entities.GetUnitName(ownerEnt).startsWith("npc_ot_u_eb")))) {
            session.bossBase = BOSS_RELIC_BY_ITEM[name]?.bossOverrides;
        }
    } else if (ownerEnt <= 0 && !GENERATED_HERO_BIRTH_ABILITY_META[name] && !OMG_ABILITY_MAP[name]) {
        return;
    }
    startTooltipSession(session);
}

export function initNativeAbilityTooltipHooks(): void {
    installPriceHooks();
    const guardCfg = getTooltipGuardCfg();
    guardCfg.__otAghsAbilHook = undefined;
    guardCfg.__otAbilTtShowHook = handleShowAbilityTooltipEvent;
    guardCfg.__otInnateTtShowHook = handleShowInnateTooltipEvent;
    guardCfg.__otAbilTtResetHook = endTooltipSession;
    guardCfg.__otAbilTtHideHook = endAbilityTooltipSession;
    guardCfg.__otInnateTtHideHook = endInnateTooltipSession;
    guardCfg.__otShopEventSync = (delaySec: number) => {
        if (delaySec > 0) tSched(delaySec, ensureShopSyncLoop);
        else ensureShopSyncLoop();
    };
    if (!guardCfg.__otShopEventHooked) {
        guardCfg.__otShopEventHooked = true;
        $.RegisterForUnhandledEvent("DOTAHUDShopOpened", () => guardCfg.__otShopEventSync?.(0));
        $.RegisterForUnhandledEvent("DOTAHUDShopClosed", () => guardCfg.__otShopEventSync?.(0));
        $.RegisterForUnhandledEvent("DOTAHUDToggleShop", () => guardCfg.__otShopEventSync?.(0.02));
        $.RegisterForUnhandledEvent("DOTAShopToggleShopFilter", () => guardCfg.__otShopEventSync?.(0));
    }

    if (!guardCfg.__otAbilTtV2Hooked) {
        guardCfg.__otAbilTtV2Hooked = true;

        $.RegisterForUnhandledEvent("DOTAShowAbilityTooltip", (...args: unknown[]) => {
            guardCfg.__otAbilTtShowHook?.(args, "plain");
        });
        $.RegisterForUnhandledEvent("DOTAShowAbilityTooltipForEntityIndex", (...args: unknown[]) => {
            guardCfg.__otAbilTtShowHook?.(args, "ent");
        });
        $.RegisterForUnhandledEvent("DOTAShowAbilityTooltipForHero", (...args: unknown[]) => {
            guardCfg.__otAbilTtShowHook?.(args, "plain");
        });
        $.RegisterForUnhandledEvent("DOTAShowAbilityTooltipForLevel", (...args: unknown[]) => {
            guardCfg.__otAbilTtShowHook?.(args, "plain");
        });
        $.RegisterForUnhandledEvent("DOTAShowAbilityTooltipForGuide", (...args: unknown[]) => {
            guardCfg.__otAbilTtShowHook?.(args, "plain");
        });
        $.RegisterForUnhandledEvent("DOTAHideAbilityTooltip", () => {
            guardCfg.__otAbilTtHideHook?.();
        });
    }

    if (!guardCfg.__otAbilTtV3Hooked) {
        guardCfg.__otAbilTtV3Hooked = true;

        $.RegisterForUnhandledEvent("DOTAShowAbilityShopItemTooltip", (...args: unknown[]) => {
            guardCfg.__otAbilTtShowHook?.(args, "shop");
        });
        $.RegisterForUnhandledEvent("DOTAShowAbilityTooltipWithComponents", (...args: unknown[]) => {
            const name = args.find(arg => typeof arg === "string" && arg.startsWith("item_"));
            if (name) guardCfg.__otAbilTtShowHook?.([args[0], name], "shop");
            else guardCfg.__otAbilTtHideHook?.();
        });
        $.RegisterForUnhandledEvent("DOTAShowAbilityTooltipForAbilityEntityIndex", (...args: unknown[]) => {
            guardCfg.__otAbilTtShowHook?.(args, "live_item");
        });
        $.RegisterForUnhandledEvent("DOTAShowAbilityInventoryItemTooltip", (...args: unknown[]) => {
            guardCfg.__otAbilTtShowHook?.(args, "live_inv");
        });
    }

    if (!guardCfg.__otInnateTtHooked) {
        guardCfg.__otInnateTtHooked = true;

        $.RegisterForUnhandledEvent("DOTAShowInnateDisplayTooltip", (...args: unknown[]) => {
            guardCfg.__otInnateTtShowHook?.(args);
        });
        $.RegisterForUnhandledEvent("DOTAHideInnateDisplayTooltip", () => {
            guardCfg.__otInnateTtHideHook?.();
        });
    }

    ensureInnateDisplayTooltipHooks(findDotaHudRoot());
}

// ---- Native Shop / Gold / Collapsed HUD Poll (Paused at 0 Hz in Combat When Shop Closed) ----

let shopContextHintsScanned = false;
let lastLogicalWidth = -1;
let lastLogicalWidthAt = -10;
let lastHudLayoutClassesSynced = false;
let boundWalletTooltipBtn: Panel | null = null;

export function syncRootHudLayoutClasses(hud?: Panel | null, force = false): void {
    const now = Game.Time();
    const effHud = hud && hud.IsValid() ? hud : findDotaHudRoot();
    const needHudClasses = !lastHudLayoutClassesSynced && effHud !== null;
    if (!force && !needHudClasses && lastLogicalWidth >= 0 && now >= lastLogicalWidthAt && now - lastLogicalWidthAt < 2.0) {
        return;
    }
    lastLogicalWidthAt = now;
    const logicalWidth = Game.GetScreenWidth() / (rootPanel?.actualuiscale_x || 1);
    if (logicalWidth !== lastLogicalWidth) {
        lastLogicalWidth = logicalWidth;
        const prevNarrow = rootPanel?.BHasClass("NarrowHud") ?? false;
        const narrow = logicalWidth < 1640;
        cls(rootPanel, "NarrowHud", narrow);
        cls(rootPanel, "CompactHud", logicalWidth < 1850);
        if (narrow !== prevNarrow) {
            refreshSelectedEffectsLayout();
        }
    }
    if (effHud) {
        lastHudLayoutClassesSynced = true;
        const isXxl = effHud.BHasClass("MinimapExtraExtraLarge");
        const isXlCustom = !isXxl && effHud.BHasClass("MinimapExtraLarge") && effHud.BHasClass("CustomHUDSkin");
        cls(rootPanel, "MinimapXXL", isXxl);
        cls(rootPanel, "MinimapXLCustom", isXlCustom);
        cls(rootPanel, "HudFlipped", effHud.BHasClass("HUDFlipped"));
    }
}

function findQuickBuyOwner(shopBtn: Panel | null): Panel | null {
    let cur: Panel | null = shopBtn;
    for (let depth = 0; cur && cur.IsValid() && depth < 8; depth++) {
        if (cur.paneltype === "DOTAQuickBuy" || cur.id === "quickbuy" || cur.id === "QuickBuy") {
            return cur;
        }
        cur = cur.GetParent();
    }
    return shopBtn;
}

function ensureShopButtonRefs(hud: Panel | null): void {
    if (hud && (!S.cachedShopBtn?.IsValid() || !S.cachedQuickBuy?.IsValid() || !S.cachedNativeGoldLbl?.IsValid())) {
        S.lastSyncedNativeGold = -1;
        S.cachedShopBtn =
            hud.FindChildTraverse("ShopButton") ??
            hud.FindChildTraverse("shop_launcher_block") ??
            null;
        S.cachedQuickBuy = findQuickBuyOwner(S.cachedShopBtn);
        // Scope GoldLabel strictly to ShopButton/QuickBuy so QueryUnit's GoldLabel is never hijacked.
        S.cachedNativeGoldLbl = (S.cachedShopBtn?.FindChildTraverse("GoldLabel") ??
            S.cachedQuickBuy?.FindChildTraverse("GoldLabel") ??
            null) as LabelPanel | null;
    }
    if (S.cachedNativeGoldLbl?.IsValid() && S.cachedNativeGoldLbl.style.visibility === "collapse") {
        S.cachedNativeGoldLbl.style.visibility = null;
    }
    if (S.cachedShopBtn?.IsValid() && S.cachedShopBtn !== boundWalletTooltipBtn) {
        boundWalletTooltipBtn = S.cachedShopBtn;
        bindTooltipTitle(S.cachedShopBtn, () => {
            const st = S.lastState;
            if (!st) return null;
            return [`金币 · ${goldText(st.gold)}`, "按 F4 打开商店。未花完的金币留至下轮。"];
        });
    }
}

export function syncNativeGoldButtonDisplay(force = false): void {
    const st = S.lastState;
    if (!st || typeof st.gold !== "number") return;
    ensureShopButtonRefs(findDotaHudRoot());
    const nativeLimit = BALANCE_UI.economy.nativeGoldLimit;
    const dispGold = Math.max(0, Math.floor(st.gold));
    const capped = Math.min(nativeLimit, dispGold);
    const goldStr = goldText(st.gold);
    const needsLiteralText = dispGold > nativeLimit;
    const lblStale = S.cachedNativeGoldLbl?.IsValid() === true && S.cachedNativeGoldLbl.text !== goldStr;
    if (!force && capped === S.lastSyncedNativeGold && !lblStale && needsLiteralText === S.nativeGoldTextOverridden) {
        return;
    }
    if (needsLiteralText) {
        if (S.cachedNativeGoldLbl?.IsValid()) {
            S.cachedNativeGoldLbl.text = goldStr;
            S.nativeGoldTextOverridden = true;
            S.lastSyncedNativeGold = capped;
        }
        return;
    }
    if (S.nativeGoldTextOverridden && S.cachedNativeGoldLbl?.IsValid()) {
        S.cachedNativeGoldLbl.text = "{u:gold}";
        S.nativeGoldTextOverridden = false;
    }
    if (S.cachedQuickBuy?.IsValid()) {
        S.lastSyncedNativeGold = capped;
        S.cachedQuickBuy.SetDialogVariableInt("gold", capped);
    }
}

export function syncNativeShopSelectionAndGold(): void {
    const localPid = Players.GetLocalPlayer();
    const cmdEnt = Players.GetPlayerHeroEntityIndex(localPid);
    const combatActive = isCombatActive();
    let shopOpen = Game.IsShopOpen();
    if ((combatActive || S.currentPhase === "ABILITY_REWARD") && shopOpen) {
        $.DispatchEvent("DOTAHUDToggleShop");
        shopOpen = Game.IsShopOpen();
    }
    const shopChanged = shopOpen !== S.lastShopOpenSeen;
    S.lastShopOpenSeen = shopOpen;

    let curPortraitEnt = Players.GetLocalPlayerPortraitUnit();
    let didSelectCmd = false;
    if (
        cmdEnt > 0 &&
        Entities.IsValidEntity(cmdEnt) &&
        (curPortraitEnt <= 0 || (shopOpen && !combatActive && curPortraitEnt !== cmdEnt))
    ) {
        GameUI.SelectUnit(cmdEnt, false);
        didSelectCmd = true;
        curPortraitEnt = Players.GetLocalPlayerPortraitUnit();
    }

    const now = Game.Time();
    if (shopChanged || didSelectCmd) {
        S.unitNameVerifyUntilTime = now + 0.25;
    }

    const hud = findDotaHudRoot();
    if (hud) {
        const shopBtnInvalid = !S.cachedShopBtn || !S.cachedShopBtn.IsValid();
        if (shopBtnInvalid || hud !== S.lastCollapsedHudRoot) {
            S.lastCollapsedHudRoot = hud;
            S.hudPanelsAllCollapsed = false;
            S.shopScrollPatched = false;
            S.cachedShopRoot = null;
            S.cachedShopMainPanel = null;
            S.lastShopMainWidthKey = "";
            S.hudMissingIdScanCount = 0;
            S.cachedShopContextHintPanels = null;
            shopContextHintsScanned = false;
        }
        if (shopChanged && shopOpen) {
            shopContextHintsScanned = false;
        }
        const SHOP_MAIN_W = 440;
        if (
            (!S.shopScrollPatched && (shopOpen || shopChanged || S.cachedShopRoot === null)) ||
            (shopOpen && (!S.cachedShopRoot || !S.cachedShopRoot.IsValid()))
        ) {
            if (!S.cachedShopRoot || !S.cachedShopRoot.IsValid()) {
                S.cachedShopRoot = hud.FindChildTraverse("shop");
                S.cachedShopMainPanel = null;
                S.lastShopMainWidthKey = "";
            }
            const shopRoot = S.cachedShopRoot;
            if (shopRoot && shopRoot.IsValid()) {
                const heightLim = shopRoot.FindChildTraverse("HeightLimiter");
                if (heightLim && heightLim.IsValid()) heightLim.style.height = "730px";
                const verCont = shopRoot.FindChildTraverse("MainShopContentsVersionContainer");
                if (verCont && verCont.IsValid()) verCont.style.height = "630px";
                const mainV1 = shopRoot.FindChildTraverse("GridMainShopContents");
                if (mainV1 && mainV1.IsValid()) mainV1.style.height = "100%";
                const mainV2 = shopRoot.FindChildTraverse("GridMainShopContentsV2");
                if (mainV2 && mainV2.IsValid()) mainV2.style.height = "630px";

                const fitIds = [
                    "GridBasicItems",
                    "GridUpgradeItems",
                    "GridBasicItemsV2",
                    "GridUpgradeItemsV2",
                    "GridSecretShopItems",
                    "GridSideShopItems",
                ];
                for (let fi = 0; fi < fitIds.length; fi++) {
                    const fp = shopRoot.FindChildTraverse(fitIds[fi]);
                    if (fp && fp.IsValid()) fp.style.height = "fit-children";
                }

                const scrollIds = [
                    "GridBasicItemsCategory",
                    "GridUpgradesCategory",
                    "GridBasicItemsContainerV2",
                    "GridUpgradeItemsContainerV2",
                ];
                for (let siIdx = 0; siIdx < scrollIds.length; siIdx++) {
                    const sp = shopRoot.FindChildTraverse(scrollIds[siIdx]);
                    if (sp && sp.IsValid()) {
                        sp.style.height = "100%";
                        sp.style.overflow = "squish scroll";
                        sp.style.paddingBottom = "28px";
                        sp.style.paddingRight = "6px";
                    }
                }

                const secIds = ["GridSecretShop", "GridSideShop"];
                for (let scIdx = 0; scIdx < secIds.length; scIdx++) {
                    const sec = shopRoot.FindChildTraverse(secIds[scIdx]);
                    if (sec && sec.IsValid()) {
                        sec.style.height = "630px";
                        sec.style.overflow = "squish scroll";
                        sec.style.paddingBottom = "28px";
                        sec.style.paddingRight = "6px";
                    }
                }

                const catIds = ["GridBasicItemsCategory", "GridUpgradesCategory", "GridNeutralsCategory"];
                for (let ci = 0; ci < catIds.length; ci++) {
                    const cat = shopRoot.FindChildTraverse(catIds[ci]);
                    if (cat && cat.IsValid()) {
                        cat.style.maxWidth = `${SHOP_MAIN_W}px`;
                    }
                }
                const wideGridIds = ["GridBasicItems", "GridUpgradeItems"];
                let shopRowCount = 0;
                for (let gi = 0; gi < wideGridIds.length; gi++) {
                    const grid = shopRoot.FindChildTraverse(wideGridIds[gi]);
                    if (!grid || !grid.IsValid()) continue;
                    grid.style.width = "100%";
                    grid.style.flowChildren = "down";
                    grid.style.horizontalAlign = "left";
                    const rows = grid.FindChildrenWithClassTraverse("ShopItemRowContainer");
                    if (!rows) continue;
                    shopRowCount += rows.length;
                    for (let ri = 0; ri < rows.length; ri++) {
                        const row = rows[ri];
                        if (!row || !row.IsValid()) continue;
                        row.style.width = "100%";
                        row.style.paddingLeft = "0px";
                        row.style.paddingRight = "0px";
                        const items = row.FindChildTraverse("ShopItemsContainer");
                        if (items && items.IsValid()) {
                            items.style.width = "100%";
                            items.style.flowChildren = "right-wrap";
                            items.style.horizontalAlign = "left";
                        }
                    }
                }
                if ((verCont || mainV2) && (shopRowCount > 0 || !mainV1)) {
                    S.shopScrollPatched = true;
                }
            }
        }
        if (shopOpen || shopChanged || S.lastShopMainWidthKey === "") {
            if (!S.cachedShopRoot || !S.cachedShopRoot.IsValid()) {
                S.cachedShopRoot = hud.FindChildTraverse("shop");
                S.cachedShopMainPanel = null;
                S.lastShopMainWidthKey = "";
            }
            const shopRoot = S.cachedShopRoot;
            if (shopRoot && shopRoot.IsValid()) {
                if (!S.cachedShopMainPanel || !S.cachedShopMainPanel.IsValid()) {
                    S.cachedShopMainPanel = shopRoot.FindChildTraverse("Main");
                    S.lastShopMainWidthKey = "";
                }
                const mainPanel = S.cachedShopMainPanel;
                if (mainPanel && mainPanel.IsValid()) {
                    const desiredWidth: string | null = shopRoot.BHasClass("ShopV2")
                        ? null
                        : `${shopRoot.BHasClass("ShowFilters") ? SHOP_MAIN_W + 112 : SHOP_MAIN_W}px`;
                    const desiredKey = desiredWidth ?? "__native__";
                    if (S.lastShopMainWidthKey !== desiredKey) {
                        mainPanel.style.width = desiredWidth;
                        S.lastShopMainWidthKey = desiredKey;
                    }
                }
            }
        }
        if (shopOpen) {
            if (!shopContextHintsScanned) {
                shopContextHintsScanned = true;
                if (
                    S.cachedShopContextHintPanels === null ||
                    S.cachedShopContextHintPanels.length === 0 ||
                    !S.cachedShopContextHintPanels[0] ||
                    !S.cachedShopContextHintPanels[0].IsValid()
                ) {
                    const mainShop =
                        S.cachedShopRoot?.FindChildTraverse("GridMainShopContents") ??
                        S.cachedShopRoot?.FindChildTraverse("GridMainShop") ??
                        hud.FindChildTraverse("GridMainShopContents") ??
                        hud.FindChildTraverse("GridMainShop") ??
                        hud;
                    const foundHints = mainShop.FindChildrenWithClassTraverse("ItemContextMenuInstructionsContainer");
                    S.cachedShopContextHintPanels = foundHints && foundHints.length > 0 ? foundHints : null;
                }
            }
            if (S.cachedShopContextHintPanels) {
                for (let hi = 0; hi < S.cachedShopContextHintPanels.length; hi++) {
                    const hp = S.cachedShopContextHintPanels[hi];
                    if (hp && hp.IsValid() && hp.style.visibility !== "collapse") {
                        hp.style.visibility = "collapse";
                        hp.style.opacity = "0";
                        hp.hittest = false;
                        hp.hittestchildren = false;
                    }
                }
            }
        }
        ensureShopButtonRefs(hud);
        if (!S.hudPanelsAllCollapsed) {
            const allowRescan = S.hudMissingIdScanCount < 2 && now - S.lastHudPanelScanAt >= 2.0;
            let didRescan = false;
            let allResolved = true;
            for (let i = 0; i < COLLAPSED_HUD_PANEL_IDS.length; i++) {
                const pid = COLLAPSED_HUD_PANEL_IDS[i];
                let p = S.cachedCollapsedHudPanels[pid] ?? null;
                if (!p || !p.IsValid()) {
                    if (allowRescan) {
                        didRescan = true;
                        p =
                            (i >= 4 ? S.cachedShopBtn?.FindChildTraverse(pid) : undefined) ??
                            hud.FindChildTraverse(pid) ??
                            null;
                        S.cachedCollapsedHudPanels[pid] = p;
                    }
                    if (!p || !p.IsValid()) {
                        allResolved = false;
                    }
                }
                if (p && p.IsValid() && p.style.visibility !== "collapse") {
                    p.style.visibility = "collapse";
                    p.style.opacity = "0";
                }
            }
            if (didRescan || allowRescan) {
                S.lastHudPanelScanAt = now;
                if (didRescan && Game.GameStateIsAfter(DOTA_GameState.DOTA_GAMERULES_STATE_PRE_GAME)) {
                    S.hudMissingIdScanCount++;
                }
            }
            if (allResolved || (S.hudMissingIdScanCount >= 2 && S.cachedShopBtn !== null && S.cachedShopBtn.IsValid())) {
                S.hudPanelsAllCollapsed = true;
            }
        }
    }

    const shopOpenNonCombat = !combatActive && shopOpen;
    cls(P.rightCol, "NativeShopOpen", shopOpenNonCombat);
    cls(rootPanel, "NativeShopOpen", shopOpenNonCombat);
    syncRootHudLayoutClasses(hud, shopChanged);
    notifyHeroExtraStatsSync();
    if (shopOpenNonCombat && (S.omgForgeDrawerOpen || S.bodyForgeOpen)) {
        closeOtherTavernOverlays("none");
        const endPhase = S.currentPhase === "DEFEAT" || S.currentPhase === "VICTORY";
        allowSelectedEffects(
            !endPhase &&
                !isWarRoomCoveringScreen() &&
                !isCommanderPickerCoveringScreen() &&
                !S.bodyForgeOpen,
        );
    }
    syncNativeGoldButtonDisplay(shopChanged);
    syncShopPrices(shopOpenNonCombat);
    if (curPortraitEnt !== S.lastMutIconPortraitEnt || now - S.lastMutIconSyncAt >= 1.0) {
        syncNativeHudMutatedIcons(hud, cmdEnt);
    }
    if (hud) {
        syncCommanderEntryInNameMap(cmdEnt);
        const stCmdEnt = (S.lastState?.commander_entindex ?? -1) as EntityIndex;
        const effCmdEnt = cmdEnt > 0 ? cmdEnt : stCmdEnt > 0 ? stCmdEnt : getLocalCommanderEntIndex();
        const curQueryEnt = Players.GetQueryUnit(localPid);
        if (
            effCmdEnt !== S.lastObservedUnitNameCmdEnt ||
            curPortraitEnt !== S.lastObservedUnitNamePortraitEnt ||
            curQueryEnt !== S.lastObservedUnitNameQueryEnt ||
            (curQueryEnt > 0 && (S.queryUnitPanelScannedForHud !== hud ||
                (S.cachedQueryUnitNamePanel ? !S.cachedQueryUnitNamePanel.IsValid() : now >= S.queryUnitPanelRetryAt))) ||
            S.commanderNameRev !== S.lastObservedUnitNameMapRev ||
            now <= S.unitNameVerifyUntilTime ||
            !S.cachedNativeUnitNamePanel ||
            !S.cachedNativeUnitNamePanel.IsValid()
        ) {
            syncNativeHudUnitName(hud, effCmdEnt);
        }
    }
}

export function ensureShopSyncLoop(): void {
    syncNativeShopSelectionAndGold();
    const keepPolling = Game.IsShopOpen() || !S.hudPanelsAllCollapsed;
    if (!keepPolling || S.shopSyncScheduled) return;
    S.shopSyncScheduled = true;
    const step = (): void => {
        syncNativeShopSelectionAndGold();
        if (!Game.IsShopOpen() && S.hudPanelsAllCollapsed) {
            S.shopSyncScheduled = false;
            return;
        }
        tSched(Game.IsShopOpen() ? 0.25 : 0.5, step);
    };
    tSched(Game.IsShopOpen() ? 0.25 : 0.5, step);
}
