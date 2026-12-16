import {
    GENERATED_HERO_BIRTH_ABILITY_META,
    NON_SPELLICON_ABILITY_FALLBACK_URIS,
    OMG_ABILITY_MAP,
    OVERHAUL_UI_IDS_BY_ABILITY,
    OVERHAUL_UI_SPECS_BY_ID,
    resolveAbilityIconUri,
} from "../shared/hud_catalog";
import { cleanEngineFloat32, cleanFloat32, readTable } from "../shared/number_wire";
// Layer 0: War-Room Static DOM Pool, Shared Catalog Re-Exports, Boxed State & Hover Card (`warroom/dom_and_state.ts`)

import {
    type OmgMutationVariantSpec,
    resolveMutationVariantSpec,
} from "../../vscripts/shared/omg_mutation_shared";
import { abilityAmount, birthDescription, resolveAbilityMeta, resolveAbilitySpecialValue, resolveClientRuntimeAbilityName } from "../shared/ability_catalog";
import {
    computeExtraStatsSnapshot,
    type ExtraStatsSnapshot,
} from "../shared/extra_stats_shared";
import {
    formatConciseMutatorProseHtml,
    formatMutationDeltaHtml,
    normalizeMutatorProseForCompare,
    tryLocalizeAbilityToken,
} from "../shared/mutator_ui_shared";
import {
    bindReactiveHover,
    refreshActiveHover,
    cls as fCls,
    el as fEl,
    escHtml,
    fmtDec1,
    fmtInt,
    parseStatNumber,
    getPanelUiScale,
    hideAbilityAndTitleTooltips,
    initHudBootGen,
    lbl as fLbl,
    sched,
    setAbil,
    setImg as fImg,
    setStyleProp,
    setText as fText,
    show as fShow,
    unitHasBuff,
} from "../shared/ui_helpers";

export const WARROOM_HUD_ID = "omg_forge";
export const warroomBootGen = initHudBootGen(WARROOM_HUD_ID);
export { formatMutationDeltaHtml };

export function wSched(delaySec: number, fn: () => void): ScheduleID {
    return sched(WARROOM_HUD_ID, warroomBootGen, delaySec, fn);
}

const variantByIdCache: Record<string, OmgMutationVariantSpec | undefined> = {};

interface ClientOverhaulWireState {
    readonly liveVals: Record<string, Record<string, number> | undefined>;
}

let cachedOverhaulCsv = "\x00";
let cachedOverhaulWireState: ClientOverhaulWireState = { liveVals: {} };

function getClientOverhaulWireState(): ClientOverhaulWireState {
    let raw = S.lastUpgData?.overhaul_csv;
    if (raw === undefined && typeof CustomNetTables !== "undefined") {
        const tbl = readTable("ot_omg_upgrades", "commander") as
            | NetworkedData<OtOmgUpgradesNetTable>
            | undefined;
        raw = tbl?.overhaul_csv;
    }
    const csv = typeof raw === "string" ? raw : "";
    if (csv === cachedOverhaulCsv) return cachedOverhaulWireState;
    cachedOverhaulCsv = csv;
    for (const k in variantByIdCache) {
        delete variantByIdCache[k];
    }
    const liveVals: Record<string, Record<string, number> | undefined> = {};
    if (csv !== "") {
        const parts = csv.split("|");
        for (let i = 0; i < parts.length; i++) {
            const entry = parts[i];
            if (!entry) continue;
            const cols = entry.split(":");
            if (cols.length === 4 && cols[0] === "V") {
                const n = parseStatNumber(cols[3]);
                if (n !== undefined) {
                    (liveVals[cols[1]] ??= {})[cols[2]] = n;
                }
            }
        }
    }
    cachedOverhaulWireState = { liveVals };
    return cachedOverhaulWireState;
}

export function getMutationVariantById(variantId: string | undefined): OmgMutationVariantSpec | undefined {
    if (!variantId) return undefined;
    getClientOverhaulWireState();
    const hit = variantByIdCache[variantId];
    if (hit !== undefined) return hit;
    const colon = variantId.indexOf(":");
    if (colon <= 0) return undefined;
    const baseAbilityName = variantId.slice(0, colon);
    const meta = resolveAbilityMeta(baseAbilityName);
    const resolved = resolveMutationVariantSpec(
        baseAbilityName,
        meta.cnName,
        meta.compatMask,
        variantId,
    );
    if (resolved) {
        variantByIdCache[variantId] = resolved;
        variantByIdCache[resolved.variantId] = resolved;
    }
    return resolved;
}

export {
    GENERATED_HERO_BIRTH_ABILITY_META,
    NON_SPELLICON_ABILITY_FALLBACK_URIS,
    OMG_ABILITY_MAP,
    type OmgMutationVariantSpec,
    resolveAbilityIconUri,
};

export const SLOT_IDS: OmgSlotId[] = [
    "INNATE_0",
    "INNATE_1",
    "INNATE_2",
    "BASIC_0",
    "BASIC_1",
    "BASIC_2",
    "BASIC_3",
    "ULT_1",
    "ULT_0",
];
export const TW_CELL_COUNT = 9;
export const RELIC_SLOT_COUNT = 3;
export const RELIC_OPT_COUNT = 17;
export const WAR_EXTRA_STAT_COUNT = 16;

export const CAT_CN: Record<OmgSlotCategory, string> = { INNATE: "先天", BASIC: "基础", ULTIMATE: "终极" };

export const forgeRoot = $.GetContextPanel();
export const sharedUi = (typeof GameUI.CustomUIConfig === "function" ? GameUI.CustomUIConfig() : {}) as OtCustomUIConfig;

export const FP = {
    drawer: fEl("OtOmgForgeDrawer"),
    phaseChip: fLbl("OtWarRoomPhaseChip"),
    extraStatsLegendHdr: fEl("OtWarExtraLegendHdr"),
    forgeMetaLbl: fLbl("OtForgeMetaLbl"),
    closeBtn: fEl("OtForgeCloseBtn"),
    title: fLbl("OtWarRoomTitle"),
    tabForgePanel: fEl("OtWarRoomTabForge"),
    lootHelp: fLbl("OtLootHelp"),
    lootPanel: fEl("OtLootPanel"),
    lootActions: fEl("OtLootActions"),
    lootCards: fEl("OtLootCards"),
    lootOdds: fLbl("OtLootOdds"),
    lootBank: fLbl("OtLootBank"),
    lootReroll: fEl("OtLootReroll"),
    lootRerollLbl: fLbl("OtLootRerollLbl"),
    lootSkip: fEl("OtLootSkip"),
    lootSkipLbl: fLbl("OtLootSkipLbl"),
    lootChange: fLbl("OtLootChange"),
    lootConsequence: fLbl("OtLootConsequence"),
    lootConfirm: fEl("OtLootConfirm"),
    lootConfirmLbl: fLbl("OtLootConfirmLbl"),
    twScoreBalLbl: fLbl("OtTwScoreBalLbl"),
    twQuotaHintLbl: fLbl("OtTwQuotaHintLbl"),
    twUndoBtn: fEl("OtTwUndoBtn"),
    twUndoLbl: fLbl("OtTwUndoLbl"),
    twRefreshBtn: fEl("OtTwRefreshBtn"),
    twRefreshLbl: fLbl("OtTwRefreshLbl"),
    twLegendPill: fEl("OtTwLegendPill"),
    dockHeroImg: fEl<HeroImage>("OtDockCmdHeroImg"),
    dockCmdTitleLbl: fLbl("OtDockCmdTitleLbl"),
    forgeSigHint: fLbl("OtForgeSigHint"),
    dockRelicCount: fLbl("OtDockRelicCount"),
    dockRelicOwnedLbl: fLbl("OtDockRelicOwnedLbl"),
    dockRelicPickBtn: fEl("OtDockRelicPickBtn"),
    dockRelicPickBtnLbl: fLbl("OtDockRelicPickBtnLbl"),
    dockRelicHint: fLbl("OtDockRelicHint"),
    relicPickerPop: fEl("OtRelicPickerPop"),
    relicPickerTitle: fLbl("OtRelicPickerTitle"),
    relicPickerClearBtn: fEl("OtRelicPickerClearBtn"),
    relicPickerCloseBtn: fEl("OtRelicPickerCloseBtn"),
    relicPickerEmpty: fLbl("OtRelicPickerEmpty"),
    hoverCard: fEl("OtOmgHoverCard"),
    hoverAbilImg: fEl<AbilityImage>("OtHoverAbilImg"),
    hoverImg: fEl<ImagePanel>("OtHoverImg"),
    hoverTitle: fLbl("OtHoverTitle"),
    hoverSubtitle: fLbl("OtHoverSubtitle"),
    hoverMutBanner: fEl("OtHoverMutBanner"),
    hoverMutTitle: fLbl("OtHoverMutTitle"),
    hoverMutDeltas: fLbl("OtHoverMutDeltas"),
    hoverBaseDesc: fLbl("OtHoverBaseDesc"),
    hoverStatsRow: fEl("OtHoverStatsRow"),
    hoverStatCdWrap: fEl("OtHoverStatCdWrap"),
    hoverStatCd: fLbl("OtHoverStatCd"),
    hoverStatManaWrap: fEl("OtHoverStatManaWrap"),
    hoverStatMana: fLbl("OtHoverStatMana"),
    hoverStatRangeWrap: fEl("OtHoverStatRangeWrap"),
    hoverStatRange: fLbl("OtHoverStatRange"),
    hoverSpecials: fLbl("OtHoverSpecials"),
    hoverQuote: fLbl("OtHoverQuote"),
    hoverAltHint: fLbl("OtHoverAltHint"),
    slotDragGhost: fEl<ImagePanel>("OtSlotDragGhost"),
    extraStatsCard: fEl("OtWarExtraStatsCard"),
    extraStatsSub: fLbl("OtWarExtraStatsSub"),
    extraStatsCells: Array.from({ length: WAR_EXTRA_STAT_COUNT }, (_, i) => fEl(`OtWarExtraCell${i}`)),
    extraStatsVals: Array.from({ length: WAR_EXTRA_STAT_COUNT }, (_, i) => fLbl(`OtWarExtraVal${i}`)),
};

export interface LoadoutSlotDom {
    wrap: Panel | null;
    btn: Panel | null;
    abil: AbilityImage | null;
    icon: ImagePanel | null;
    originBadge: LabelPanel | null;
    key: LabelPanel | null;
    lv: LabelPanel | null;
    name: LabelPanel | null;
    ceil: LabelPanel | null;
    sigBtn: Panel | null;
    sigLbl: LabelPanel | null;
}

export const loadoutCards: Record<OmgSlotId, LoadoutSlotDom> = {} as Record<OmgSlotId, LoadoutSlotDom>;
for (const sid of SLOT_IDS) {
    loadoutCards[sid] = {
        wrap: fEl(`OtOmgSlotWrap_${sid}`),
        btn: fEl(`OtOmgSlot_${sid}`),
        abil: fEl<AbilityImage>(`OtOmgAbil_${sid}`),
        icon: fEl<ImagePanel>(`OtOmgIcon_${sid}`),
        originBadge: fLbl(`OtOmgOrigin_${sid}`),
        key: fLbl(`OtOmgKey_${sid}`),
        lv: fLbl(`OtOmgLv_${sid}`),
        name: fLbl(`OtOmgName_${sid}`),
        ceil: fLbl(`OtOmgCeil_${sid}`),
        sigBtn: fEl(`OtOmgSigBtn_${sid}`),
        sigLbl: fLbl(`OtOmgSig_${sid}`),
    };
}

// XML capacity. The server chooses how many cards appear in a draft.
export const lootCards = Array.from({ length: 5 }, (_, i) => ({
    root: fEl(`OtLootCard${i}`),
    abil: fEl<AbilityImage>(`OtLootAbil${i}`),
    icon: fEl<ImagePanel>(`OtLootIcon${i}`),
    tier: fLbl(`OtLootTier${i}`),
    category: fLbl(`OtLootCategory${i}`),
    name: fLbl(`OtLootName${i}`),
    hero: fEl<HeroImage>(`OtLootHero${i}`),
    role: fLbl(`OtLootRole${i}`),
    desc: fLbl(`OtLootDesc${i}`),
    slots: fLbl(`OtLootSlots${i}`),
    price: fLbl(`OtLootPrice${i}`),
}));

export const twCells = Array.from({ length: TW_CELL_COUNT }, (_, i) => ({
    root: fEl(`OtWarTwCell${i}`),
    abil: fEl<AbilityImage>(`OtWarTwAbil${i}`),
    icon: fEl<ImagePanel>(`OtWarTwIcon${i}`),
    tagA: fLbl(`OtWarTwTagA${i}`),
    tagB: fLbl(`OtWarTwTagB${i}`),
    name: fLbl(`OtWarTwName${i}`),
    desc: fLbl(`OtWarTwDesc${i}`),
    sub: fLbl(`OtWarTwSub${i}`),
    cost: fLbl(`OtWarTwCost${i}`),
}));

export const relicSlots = Array.from({ length: RELIC_SLOT_COUNT }, (_, i) => ({
    btn: fEl(`OtRelicSlot${i}`),
    img: fEl<ItemImage>(`OtRelicSlotImg${i}`),
    tag: fLbl(`OtRelicSlotTag${i}`),
    name: fLbl(`OtRelicSlotName${i}`),
}));

export const relicOpts = Array.from({ length: RELIC_OPT_COUNT }, (_, i) => ({
    btn: fEl(`OtRelicOpt${i}`),
    img: fEl<ItemImage>(`OtRelicOptImg${i}`),
    name: fLbl(`OtRelicOptName${i}`),
    state: fLbl(`OtRelicOptState${i}`),
}));

export const S = {
    drawerOpen: false,
    lastLoot: null as NetworkedData<OtAbilityLootNetTable> | null,
    renderedLootRev: -1,
    lootGuardUntilMs: 0,
    lootMode: false,
    lootIndex: -1,
    lootTarget: null as OmgSlotId | null,
    selectedSlotId: "BASIC_0" as OmgSlotId,
    userExplicitlySelectedSlot: false,
    reorderArmedSlotId: null as OmgSlotId | null,
    dragSourceSlotId: null as OmgSlotId | null,
    relicPickerOpen: false,
    selectedRelicSlot: 0 as 0 | 1 | 2,

    lastEscHandledMs: 0,

    lastStateRev: -1,
    lastOmgRev: -1,
    lastUpgRev: -1,
    lastTwRev: -1,
    lastBodyForgeRev: -1,
    lastRelicsRev: -1,

    prevPhase: "",
    curPhase: "PREP",
    curPlayerGold: 0,
    curPlayerScore: 0,

    lastStateData: null as NetworkedData<OtStateNetTable> | null,
    lastOmgData: null as NetworkedData<OtOmgNetTable> | null,
    lastUpgData: null as NetworkedData<OtOmgUpgradesNetTable> | null,
    lastTwData: null as NetworkedData<OtTimewarpNetTable> | null,
    lastBodyForgeData: null as NetworkedData<OtBodyForgeNetTable> | null,
    lastRelics: null as NetworkedData<OtRelicsPayload> | null,
    lastExtraStatsSnap: null as ExtraStatsSnapshot | null,
};

// ---- Shared Formatting & Multi-Level Hover Card Helpers ----

export function fAbilOrFallbackImg(
    abilPanel: AbilityImage | null,
    imgPanel: ImagePanel | null,
    abilityName: string,
    explicitUri?: string,
): void {
    const cleanAb = (abilityName || "").trim();
    if (!cleanAb) {
        setAbil(abilPanel, "");
        fShow(abilPanel, false);
        fImg(imgPanel, explicitUri || "");
        return;
    }
    const fbUri = NON_SPELLICON_ABILITY_FALLBACK_URIS[cleanAb];
    const specUri = OMG_ABILITY_MAP[cleanAb]?.iconUri || explicitUri || "";
    if (fbUri || (specUri.indexOf("/facets/") >= 0 && specUri.endsWith(".vtex"))) {
        setAbil(abilPanel, "");
        fShow(abilPanel, false);
        fImg(imgPanel, fbUri || specUri);
    } else {
        fImg(imgPanel, "");
        setAbil(abilPanel, cleanAb);
        fShow(abilPanel, true);
    }
}

export function resetSlotDragGhost(): void {
    S.dragSourceSlotId = null;
    for (const k of SLOT_IDS) fCls(loadoutCards[k].wrap, "DragHover", false);
    const ghost = FP.slotDragGhost;
    if (ghost && ghost.IsValid()) {
        fShow(ghost, false);
        ghost.SetParent(forgeRoot);
        ghost.style.position = "0px 0px 0px";
    }
}

// Alt changes the tooltip even when the pointer stays on one skill.
let skillHovered = false;
let watchingAlt = false;
let lastAlt = false;

function trackSkillAlt(): void {
    watchingAlt = skillHovered && S.drawerOpen;
    if (!watchingAlt) return;
    const alt = GameUI.IsAltDown();
    if (alt !== lastAlt) {
        lastAlt = alt;
        refreshActiveHover();
    }
    wSched(0.08, trackSkillAlt);
}

export function bindSkillHover(panel: Panel | null, enter: () => void, leave: () => void): void {
    bindReactiveHover(panel, () => {
        skillHovered = true;
        lastAlt = GameUI.IsAltDown();
        if (!watchingAlt) trackSkillAlt();
        enter();
    }, () => {
        skillHovered = false;
        leave();
    });
}

export function hideOmgHoverCard(): void {
    fShow(FP.hoverCard, false);
}

export function hideAllTooltips(): void {
    skillHovered = false;
    hideOmgHoverCard();
    hideAbilityAndTitleTooltips(forgeRoot);
    if (FP.extraStatsLegendHdr && FP.extraStatsLegendHdr.IsValid()) {
        $.DispatchEvent("UIHideCustomLayoutTooltip", FP.extraStatsLegendHdr, "OtStatLegendTooltip");
    }
    if (FP.twLegendPill && FP.twLegendPill.IsValid()) {
        $.DispatchEvent("UIHideCustomLayoutTooltip", FP.twLegendPill, "OtStatLegendTooltip");
    }
}

export function notifyPeerWarRoomState(): void {
    if (typeof sharedUi.otOnOmgForgeStateChanged === "function") {
        sharedUi.otOnOmgForgeStateChanged(S.drawerOpen);
    }
}

export function renderWarRoomExtraStats(force = false): void {
    if (S.lootMode || (!force && !S.drawerOpen)) {
        S.lastExtraStatsSnap = null;
        return;
    }
    const snap = computeExtraStatsSnapshot({
        forge: S.lastBodyForgeData,
        upg: S.lastUpgData,
        rpgAlloc: S.lastStateData?.selected_rpg_alloc,
        heroNpc: S.lastStateData?.commander_hero || S.lastStateData?.selected_commander_hero,
    });
    S.lastExtraStatsSnap = snap;

    fText(FP.extraStatsSub, snap.subtitle);
    for (let i = 0; i < snap.cells.length && i < FP.extraStatsVals.length; i++) {
        const c = snap.cells[i];
        fText(FP.extraStatsVals[i], c.valueText);
        fCls(FP.extraStatsCells[i], "Active", c.active);
        fCls(FP.extraStatsCells[i], "LongValue", c.valueText.length > 10);
    }
}

export function renderWarRoomHeader(force = false): void {
    if (!force && !S.drawerOpen) return;

    const r = S.lastStateData?.round ?? 1;
    if (S.curPhase === "COMBAT" && S.lastStateData?.combat_subphase === "MIRAGE") {
        fText(FP.phaseChip, `第 ${r} 轮 · 镜像挑战`);
    } else if (S.curPhase === "COMBAT") {
        fText(FP.phaseChip, `第 ${r} 轮 · 战斗中 · 购买后立即生效`);
    } else if (S.curPhase === "ABILITY_REWARD") {
        fText(FP.phaseChip, `第 ${r} 轮 · 战后奖励`);
    } else {
        fText(FP.phaseChip, `第 ${r} 轮 · 备战阶段`);
    }
}

// ---- Ability Localization, Multi-Level `AbilityValues` & Birth Skill Hover Descriptions ----

function normalizeBaseLookupAb(abName: string): string {
    return (abName || "").trim();
}

export function resolveAbilityLabel(
    abilityName: string | undefined,
    rawLabel: string | undefined,
    emptyFallback = "空槽",
    variantId?: string,
    baseAbilityName?: string,
): string {
    if (variantId) {
        const mv = getMutationVariantById(variantId);
        if (mv && mv.labelCn) return mv.labelCn;
    }
    const baseAb = normalizeBaseLookupAb(baseAbilityName || abilityName || "");
    const ab = (abilityName || baseAb).trim();
    const lbl = (rawLabel || "").trim();
    if (!ab && !baseAb) {
        return lbl && lbl.indexOf("_") < 0 ? lbl : emptyFallback;
    }
    if (lbl && lbl !== ab && lbl !== baseAb && lbl.indexOf("_") < 0 && lbl.indexOf("·") >= 0) {
        return lbl;
    }
    const liveName = resolveClientRuntimeAbilityName(baseAb);
    if (liveName !== baseAb && GENERATED_HERO_BIRTH_ABILITY_META[liveName]?.cnName) {
        return GENERATED_HERO_BIRTH_ABILITY_META[liveName].cnName;
    }
    const catSpec = OMG_ABILITY_MAP[baseAb] || OMG_ABILITY_MAP[ab];
    if (catSpec?.label) return catSpec.label;
    const birthMeta = GENERATED_HERO_BIRTH_ABILITY_META[baseAb] || GENERATED_HERO_BIRTH_ABILITY_META[ab];
    if (birthMeta?.cnName) return birthMeta.cnName;
    if (!lbl || lbl === ab || lbl === baseAb || lbl.indexOf("_") >= 0) {
        const lookupAb = baseAb || ab;
        const loc = tryLocalizeAbilityToken(lookupAb);
        if (loc) return loc;
        if (lbl && lbl !== ab && lbl !== baseAb && lbl.indexOf("_") < 0) return lbl;
        return lookupAb.replace(/_/g, " ");
    }
    return lbl;
}

function collectMultiLevelValues(abEnt: AbilityEntityIndex, key: string, maxLv: number): number[] {
    if (abEnt <= 0) return [];
    const ability = Abilities.GetAbilityName(abEnt);
    const caster = Abilities.GetCaster(abEnt);
    const freeCost = caster > 0 && unitHasBuff(caster, "modifier_ot_prep_free_practice");
    const valsOut: number[] = [];
    let anyNonZero = false;
    for (let lv = 0; lv < maxLv; lv++) {
        const reported = Abilities.GetLevelSpecialValueFor(abEnt, key, lv);
        const v = resolveAbilitySpecialValue(ability, key, lv, reported, freeCost);
        if (!Number.isFinite(v)) return [];
        if (v !== 0) anyNonZero = true;
        valsOut.push(v);
    }
    if (!anyNonZero) {
        const curRank = Math.max(0, Abilities.GetLevel(abEnt) - 1);
        const cur = resolveAbilitySpecialValue(ability, key, curRank, Abilities.GetSpecialValueFor(abEnt, key), freeCost);
        if (Number.isFinite(cur) && cur !== 0) return [cur];
        return [];
    }
    let allSame = true;
    for (let i = 1; i < valsOut.length; i++) {
        if (valsOut[i] !== valsOut[0]) {
            allSame = false;
            break;
        }
    }
    return allSame ? [valsOut[0]] : valsOut;
}

function formatMultiLevelPlain(ability: string, key: string, valsArr: readonly number[]): string {
    if (valsArr.length === 0) return "";
    return valsArr.map(x => abilityAmount(ability, key, x)).join("/");
}

function formatMultiLevelHtml(ability: string, key: string, valsArr: number[], curLv: number, suffix = ""): string {
    if (valsArr.length === 0) return "";
    if (valsArr.length === 1) {
        return `<font color='#FFE484'><b>${escHtml(abilityAmount(ability, key, valsArr[0]))}${escHtml(suffix)}</b></font>`;
    }
    const activeIdx = curLv > 0 ? Math.max(0, Math.min(valsArr.length - 1, curLv - 1)) : -1;
    return valsArr
        .map((x, idx) => {
            const s = `${escHtml(abilityAmount(ability, key, x))}${escHtml(suffix)}`;
            return idx === activeIdx ? `<font color='#FFE484'><b>${s}</b></font>` : `<font color='#9BA9BA'>${s}</font>`;
        })
        .join("<font color='#556577'> / </font>");
}

function getSignatureAbilityName(): string {
    let sig = S.lastUpgData?.sig_ability_name;
    if (sig === undefined && typeof CustomNetTables !== "undefined") {
        const tbl = readTable("ot_omg_upgrades", "commander") as
            | NetworkedData<OtOmgUpgradesNetTable>
            | undefined;
        sig = tbl?.sig_ability_name;
    }
    return typeof sig === "string" ? sig : "";
}

function scaleLiveOverhaulForSignature(
    abilityName: string,
    key: string,
    liveV: number,
    abEnt?: AbilityEntityIndex,
): number {
    if (liveV === 0 || abEnt === undefined || abEnt <= 0) return liveV;
    const entName = Abilities.GetAbilityName(abEnt);
    const sigAb = getSignatureAbilityName();
    if (!sigAb || entName !== sigAb) return liveV;
    const rtName = resolveClientRuntimeAbilityName(abilityName);
    if (entName !== abilityName && entName !== rtName) return liveV;
    const lv = Math.max(0, Abilities.GetLevel(abEnt) - 1);
    const reported = cleanEngineFloat32(Abilities.GetLevelSpecialValueFor(abEnt, key, lv));
    if (Number.isFinite(reported) && reported !== 0 && Math.abs(reported - liveV) > Math.abs(liveV) * 1e-5) {
        return reported;
    }
    return liveV;
}

function resolveLiveOverhaulSpecialValue(
    abilityName: string,
    key: string,
    abEnt?: AbilityEntityIndex,
): string | undefined {
    const ids = OVERHAUL_UI_IDS_BY_ABILITY[abilityName];
    if (!ids) return undefined;
    const wire = getClientOverhaulWireState();
    for (let i = 0; i < ids.length; i++) {
        const oid = ids[i];
        const oh = OVERHAUL_UI_SPECS_BY_ID[oid];
        if (!oh) continue;
        const liveV = wire.liveVals[oid]?.[key];
        if (liveV !== undefined) {
            return abilityAmount(abilityName, key, scaleLiveOverhaulForSignature(abilityName, key, liveV, abEnt));
        }
    }
    return undefined;
}

function resolveStaticOverhaulSpecialValue(abilityName: string, key: string): string | undefined {
    const ids = OVERHAUL_UI_IDS_BY_ABILITY[abilityName];
    if (!ids) return undefined;
    for (let i = 0; i < ids.length; i++) {
        const oid = ids[i];
        const oh = OVERHAUL_UI_SPECS_BY_ID[oid];
        if (!oh) continue;
        const raw = oh.vals[key];
        if (raw === undefined) continue;
        if (Array.isArray(raw)) {
            return formatMultiLevelPlain(abilityName, key, raw);
        }
        return abilityAmount(abilityName, key, raw as number);
    }
    return undefined;
}

function formatLiveOverhaulNotesZh(abilityName: string, abEnt?: AbilityEntityIndex): string {
    const ids = OVERHAUL_UI_IDS_BY_ABILITY[abilityName];
    if (!ids || ids.length === 0) return "";
    const wire = getClientOverhaulWireState();
    const parts: string[] = [];
    const runtime = resolveClientRuntimeAbilityName(abilityName);
    const title = GENERATED_HERO_BIRTH_ABILITY_META[runtime]?.cnName;
    for (let i = 0; i < ids.length; i++) {
        const oid = ids[i];
        const oh = OVERHAUL_UI_SPECS_BY_ID[oid];
        if (!oh) continue;
        const liveMap = wire.liveVals[oid];
        const text = oh.descZhTpl
            .replace(/%([a-zA-Z_][a-zA-Z0-9_]*)%/g, (m, k: string) => {
                if (liveMap && liveMap[k] !== undefined) {
                    return abilityAmount(abilityName, k, scaleLiveOverhaulForSignature(abilityName, k, liveMap[k], abEnt));
                }
                const raw = oh.vals[k];
                if (raw === undefined) return m;
                return Array.isArray(raw) ? formatMultiLevelPlain(abilityName, k, raw) : abilityAmount(abilityName, k, raw as number);
            })
            .replace(/%%/g, "%");
        // Preserve the name of a separate enhancement, but a direct replacement
        // is already named in the header.
        if (/%[a-zA-Z_]\w*%|\{[a-z]:[^}]+\}/.test(text)) continue;
        const prefix = oh.titleZh && oh.titleZh !== title && oh.titleZh !== OMG_ABILITY_MAP[runtime]?.label ? `[${oh.titleZh}] ` : "";
        parts.push(prefix + text);
    }
    return parts.join(" ");
}

function stripUnresolvedPlaceholderClauses(rawText: string): string {
    const masked = rawText
        .replace(/\\n/g, "。")
        .replace(/<br\s*\/?>/gi, "。")
        .replace(/<[^>]+>/g, "")
        .replace(/%[a-zA-Z_]\w*%|\{[a-z]:[^}]+\}/g, "\x01UNRES\x02")
        .replace(/%%/g, "\x01PCT\x02");
    const clauses = masked.split(/[。！？；\n]+/);
    const cleanClauses: string[] = [];
    for (let i = 0; i < clauses.length; i++) {
        const c = clauses[i].replace(/\s+/g, " ").trim();
        if (!c) continue;
        if (c.indexOf("\x01UNRES\x02") >= 0) continue;
        cleanClauses.push(c.replace(/\x01PCT\x02/g, "%"));
    }
    return cleanClauses.length > 0 ? `${cleanClauses.join("。")}。` : "";
}

export function resolveLocalizedBaseAbilityDesc(baseAbRaw: string, abEnt: AbilityEntityIndex): string {
    const cleanAb = normalizeBaseLookupAb(baseAbRaw);
    if (!cleanAb) return "";
    const rtAb = resolveClientRuntimeAbilityName(cleanAb);
    const spec = OMG_ABILITY_MAP[cleanAb];
    const birthKey = GENERATED_HERO_BIRTH_ABILITY_META[rtAb] ? rtAb : cleanAb;
    const birthMeta = GENERATED_HERO_BIRTH_ABILITY_META[birthKey];
    const specDesc = spec?.desc?.trim() || "";
    const liveOhNotes = formatLiveOverhaulNotesZh(rtAb, abEnt) || (rtAb !== cleanAb ? formatLiveOverhaulNotesZh(cleanAb, abEnt) : "");
    // The full birth text includes the retained parts of the original spell.
    // An overhaul note alone only describes the added mechanic.
    const birthDesc = birthDescription(birthKey) || liveOhNotes;

    if (abEnt <= 0) {
        if (birthDesc) return birthDesc;
        if (specDesc) return specDesc;
    }

    const maxLv = Math.max(
        1,
        Math.min(7, (abEnt > 0 ? Abilities.GetMaxLevel(abEnt) : 0) || spec?.maxLevel || birthMeta?.maxLevel || 4),
    );
    const rawLoc =
        tryLocalizeAbilityToken(rtAb, "Description") ||
        (rtAb !== cleanAb ? tryLocalizeAbilityToken(cleanAb, "Description") : "");

    if (rawLoc) {
        if (abEnt > 0) {
            let hadUnresolved = false;
            const resolved = rawLoc
                .replace(/\\n/g, " ")
                .replace(/<br\s*\/?>/gi, " ")
                .replace(/<[^>]+>/g, "")
                .replace(/%([a-zA-Z_][a-zA-Z0-9_]*)%/g, (_m, key: string) => {
                    const liveOh =
                        resolveLiveOverhaulSpecialValue(rtAb, key, abEnt) ??
                        (rtAb !== cleanAb ? resolveLiveOverhaulSpecialValue(cleanAb, key, abEnt) : undefined);
                    if (liveOh !== undefined) return liveOh;
                    const ml = collectMultiLevelValues(abEnt, key, maxLv);
                    if (ml.length > 0) return formatMultiLevelPlain(rtAb, key, ml);
                    const staticOh =
                        resolveStaticOverhaulSpecialValue(rtAb, key) ??
                        (rtAb !== cleanAb ? resolveStaticOverhaulSpecialValue(cleanAb, key) : undefined);
                    if (staticOh !== undefined) return staticOh;
                    hadUnresolved = true;
                    return "\x01UNRES\x02";
                })
                .replace(/%%/g, "%");
            if (!hadUnresolved && !/\{[a-z]:[^}]+\}/.test(resolved)) {
                const fullClean = resolved.replace(/\s+/g, " ").trim();
                if (fullClean.length > 0) return fullClean;
            }
            if (birthDesc) return birthDesc;
            if (specDesc) return specDesc;
            const clauseClean = stripUnresolvedPlaceholderClauses(resolved);
            if (clauseClean.length >= 4) return clauseClean;
        } else {
            const clauseClean = stripUnresolvedPlaceholderClauses(rawLoc);
            if (clauseClean.length >= 4) return clauseClean;
        }
    }
    if (birthDesc) return birthDesc;
    if (specDesc) return specDesc;
    if (birthMeta?.cnName) {
        return `${CAT_CN[birthMeta.category]}技能 · ${birthMeta.isPassive ? "被动" : "主动"}`;
    }
    return "";
}

export function resolveAbilityDesc(
    abilityName: string | undefined,
    wireDesc: string | undefined,
    variantId?: string,
    baseAbilityName?: string,
): string {
    if (variantId) {
        const mv = getMutationVariantById(variantId);
        if (mv?.summaryCn) return mv.summaryCn;
        if (mv?.descCn) return mv.descCn;
    }
    if (wireDesc && wireDesc.trim().length > 0) return wireDesc.trim();
    const baseAb = normalizeBaseLookupAb(baseAbilityName || abilityName || "");
    const ab = (abilityName || baseAb).trim();
    if (!ab && !baseAb) return "";
    const rtAb = resolveClientRuntimeAbilityName(baseAb || ab);
    if (rtAb !== baseAb) {
        const liveOh = formatLiveOverhaulNotesZh(rtAb);
        if (liveOh) return liveOh;
        const rtDesc = birthDescription(rtAb);
        if (rtDesc) return rtDesc;
    }
    const spec = OMG_ABILITY_MAP[baseAb] || OMG_ABILITY_MAP[ab];
    if (spec?.desc) return spec.desc;
    const desc = birthDescription(baseAb) || (ab !== baseAb ? birthDescription(ab) : "");
    if (desc) return desc;
    return resolveLocalizedBaseAbilityDesc(baseAb || ab, -1 as AbilityEntityIndex);
}

export function resolveBaseAbilityLabel(
    abilityName: string | undefined,
    rawLabel: string | undefined,
    emptyFallback = "空槽",
    baseAbilityName?: string,
): string {
    const clean = resolveAbilityLabel(abilityName, rawLabel, emptyFallback, undefined, baseAbilityName);
    const dotIdx = clean.indexOf("·");
    return dotIdx > 0 ? clean.slice(0, dotIdx).trim() : clean;
}

const HOVER_SPECIAL_FALLBACK_LABELS: Record<string, string> = {
    AbilityDamage: "技能伤害",
    damage: "基础伤害",
    abilitydamage: "技能伤害",
    damage_amount: "伤害量",
    base_damage: "基础伤害",
    bonus_damage: "额外伤害",
    attack_damage: "攻击加成",
    bonus_attack_speed: "攻速加成",
    movement_speed: "移速修正",
    duration: "持续时间",
    stun_duration: "眩晕时间",
    slow_duration: "减速时间",
    radius: "作用范围",
    area_of_effect: "作用范围",
    heal: "治疗量",
    barrier: "护盾值",
    bonus_armor: "护甲修正",
    magic_resistance: "魔抗修正",
};

const HOVER_SPECIAL_CANDIDATE_KEYS: readonly string[] = Object.keys(HOVER_SPECIAL_FALLBACK_LABELS);

function buildMultiLevelAbilityValuesHtml(cleanAb: string, abEnt: AbilityEntityIndex): string {
    const rtAb = resolveClientRuntimeAbilityName(cleanAb);
    const spec = OMG_ABILITY_MAP[cleanAb];
    const birthMeta = GENERATED_HERO_BIRTH_ABILITY_META[rtAb] ?? GENERATED_HERO_BIRTH_ABILITY_META[cleanAb];
    const maxLv = Math.max(1, Math.min(7, (abEnt > 0 ? Abilities.GetMaxLevel(abEnt) : 0) || spec?.maxLevel || birthMeta?.maxLevel || 4));
    const curLv = abEnt > 0 ? Abilities.GetLevel(abEnt) : 0;

    const lines: string[] = [];
    if (abEnt > 0) {
        const dmgType = Abilities.GetAbilityDamageType(abEnt);
        if (dmgType === 1 || dmgType === 2 || dmgType === 4) {
            const dtText = dmgType === 4 ? "<font color='#FFE39B'>纯粹</font>" : dmgType === 2 ? "<font color='#7AD4FF'>魔法</font>" : "<font color='#FF8A7A'>物理</font>";
            lines.push(`<font color='#8FA1B5'>伤害类型：</font><b>${dtText}</b>`);
        }

        const keyOrder: string[] = [];
        const rawDesc =
            tryLocalizeAbilityToken(rtAb, "Description") ||
            (rtAb !== cleanAb ? tryLocalizeAbilityToken(cleanAb, "Description") : "");
        if (rawDesc) {
            rawDesc.replace(/%([a-zA-Z0-9_]+)%/g, (_m, k: string) => {
                if (k && keyOrder.indexOf(k) < 0) keyOrder.push(k);
                return "";
            });
        }
        for (let i = 0; i < HOVER_SPECIAL_CANDIDATE_KEYS.length; i++) {
            const k = HOVER_SPECIAL_CANDIDATE_KEYS[i];
            if (keyOrder.indexOf(k) < 0) keyOrder.push(k);
        }

        for (let i = 0; i < keyOrder.length && lines.length < 5; i++) {
            const key = keyOrder[i];
            if (key === "AbilityCooldown" || key === "AbilityManaCost" || key === "AbilityCastRange") continue;
            const ml = collectMultiLevelValues(abEnt, key, maxLv);
            if (ml.length === 0) continue;
            let keyLoc = tryLocalizeAbilityToken(rtAb, key);
            let suffix = "";
            if (keyLoc.indexOf("%") === 0) {
                suffix = "%";
                keyLoc = keyLoc.slice(1).trim();
            } else if (key.indexOf("duration") >= 0) {
                suffix = " 秒";
            } else if (key === "radius" || key === "area_of_effect") {
                suffix = " 码";
            }
            const cleanLbl = (keyLoc || HOVER_SPECIAL_FALLBACK_LABELS[key] || "").replace(/[:：]\s*$/, "").trim();
            if (!cleanLbl) continue;
            lines.push(`<font color='#8FA1B5'>${escHtml(cleanLbl)}：</font>${formatMultiLevelHtml(rtAb, key, ml, curLv, suffix)}`);
        }
    }

    return lines.join("<br>");
}

// Keep the tooltip beside its source. CSS centers it over the offers regardless
// of prose length so a reroll never blanks it for a layout-measurement frame.
function positionOmgHoverCard(anchor: Panel): void {
    const scale = forgeRoot.actualuiscale_x || getPanelUiScale(forgeRoot);
    const left = anchor.GetPositionWithinWindow().x / scale;
    const right = left + anchor.actuallayoutwidth / scale;
    const width = forgeRoot.actuallayoutwidth / scale;
    const cardWidth = 420;
    const x = width - right >= left ? right + 8 : left - cardWidth - 8;
    setStyleProp(FP.hoverCard, "position", `${Math.round(Math.max(8, Math.min(width - cardWidth - 8, x)))}px 0px 0px`);
}

export function populateAndShowOmgHoverCard(opts: {
    anchor: Panel;
    isDockSlot: boolean;
    abilityName: string;
    baseAbilityName: string;
    abEntOverride?: AbilityEntityIndex;
    explicitIconUri?: string;
    title: string;
    subtitle: string;
    isMutated: boolean;
    isPassive: boolean;
    variant: OmgMutationVariantSpec | undefined;
    fallbackMutBadge?: string;
    fallbackMutDesc?: string;
    slotDeltaHtml?: string;
    cardSummaryCn?: string;
    quoteText: string;
    altHintText: string;
}): void {
    const card = FP.hoverCard;
    if (!card) return;

    fCls(card, "IsMutated", opts.isMutated);

    const iconAb = normalizeBaseLookupAb(opts.baseAbilityName || opts.abilityName);
    fAbilOrFallbackImg(
        FP.hoverAbilImg,
        FP.hoverImg,
        iconAb,
        opts.explicitIconUri || (iconAb ? resolveAbilityIconUri(iconAb) : "s2r://panorama/images/hud/facets/innate_icon_large_png.vtex"),
    );
    fText(FP.hoverTitle, opts.title);
    fText(FP.hoverSubtitle, opts.subtitle);

    if (opts.isDockSlot) {
        const showMut = opts.isMutated && (!!opts.variant || !!opts.fallbackMutDesc);
        fShow(FP.hoverMutBanner, showMut);
        if (showMut) {
            if (opts.variant) {
                fText(FP.hoverMutTitle, opts.variant.familyCn);
                fText(FP.hoverMutDeltas, formatMutationDeltaHtml(opts.variant));
            } else if (opts.fallbackMutDesc) {
                fText(FP.hoverMutTitle, `${opts.fallbackMutBadge || "技能改造"} · 详情`);
                fText(FP.hoverMutDeltas, escHtml(opts.fallbackMutDesc));
            }
        }
    } else {
        // The card already shows the main effect. Hover explains limits and changes.
        const bannerParts: string[] = [];
        if (opts.slotDeltaHtml) {
            bannerParts.push(opts.slotDeltaHtml);
        }
        if (opts.variant) {
            const cleanDesc = opts.variant.descCn.trim();
            const cardCmp = normalizeMutatorProseForCompare(opts.cardSummaryCn || opts.variant.summaryCn || "");
            const descCmp = normalizeMutatorProseForCompare(cleanDesc);
            if (cleanDesc && descCmp && descCmp !== cardCmp) {
                bannerParts.push(formatConciseMutatorProseHtml(cleanDesc, opts.variant.mutatorId));
            }
        }
        const showMut = bannerParts.length > 0;
        fShow(FP.hoverMutBanner, showMut);
        if (showMut) {
            const bannerHdr = opts.isMutated ? "改造详情" : "替换预览";
            fText(FP.hoverMutTitle, bannerHdr);
            fText(FP.hoverMutDeltas, bannerParts.join("<br>"));
        }
    }

    const cmdEnt = (S.lastStateData?.commander_entindex ?? -1) as EntityIndex;
    let abEnt = -1 as AbilityEntityIndex;
    if (opts.abEntOverride !== undefined) {
        abEnt = opts.abEntOverride;
    } else if (cmdEnt > 0 && Entities.IsValidEntity(cmdEnt)) {
        const tryPrimary = opts.abilityName
            ? Entities.GetAbilityByName(cmdEnt, opts.abilityName)
            : (-1 as AbilityEntityIndex);
        if (tryPrimary > 0) {
            abEnt = tryPrimary;
        } else {
            const rtAb = iconAb ? resolveClientRuntimeAbilityName(iconAb) : "";
            const tryRt = rtAb && rtAb !== opts.abilityName ? Entities.GetAbilityByName(cmdEnt, rtAb) : (-1 as AbilityEntityIndex);
            if (tryRt > 0) {
                abEnt = tryRt;
            } else if (iconAb && iconAb !== opts.abilityName) {
                const tryBase = Entities.GetAbilityByName(cmdEnt, iconAb);
                if (tryBase > 0) abEnt = tryBase;
            }
        }
    }

    const baseDescText = iconAb ? resolveLocalizedBaseAbilityDesc(iconAb, abEnt) : "";
    const showBase = !!baseDescText && (opts.isDockSlot ||
        normalizeMutatorProseForCompare(baseDescText) !== normalizeMutatorProseForCompare(opts.cardSummaryCn || ""));
    fShow(FP.hoverBaseDesc, showBase);
    if (showBase) {
        fText(FP.hoverBaseDesc, opts.isDockSlot ? baseDescText : `原技能：${baseDescText}`);
    }

    let hasStatChip = false;
    if (abEnt > 0) {
        const caster = Abilities.GetCaster(abEnt);
        const freeCost = caster > 0 && unitHasBuff(caster, "modifier_ot_prep_free_practice");
        const untrained = Abilities.GetLevel(abEnt) < 1;
        const cd = cleanEngineFloat32(
            Abilities.GetCooldown(abEnt) || Abilities.GetLevelSpecialValueFor(abEnt, "AbilityCooldown", 0),
        );
        const rawMana =
            Abilities.GetManaCost(abEnt) ||
            (untrained
                ? Abilities.GetLevelSpecialValueFor(abEnt, "AbilityManaCost", 0) ||
                  Abilities.GetLevelSpecialValueFor(abEnt, "AbilityManacost", 0)
                : 0);
        const mana = freeCost ? 0 : cleanFloat32(rawMana);
        const rawRng =
            Abilities.GetCastRange(abEnt) ||
            (untrained ? Abilities.GetLevelSpecialValueFor(abEnt, "AbilityCastRange", 0) : 0);
        const rng = cleanEngineFloat32(rawRng);
        const showCd = typeof cd === "number" && cd > 0;
        const showMana = typeof mana === "number" && mana > 0;
        const showRng = typeof rng === "number" && rng > 0;
        fShow(FP.hoverStatCdWrap, showCd);
        if (showCd) fText(FP.hoverStatCd, `${fmtDec1(cd)} 秒`);
        fShow(FP.hoverStatManaWrap, showMana);
        if (showMana) fText(FP.hoverStatMana, `${fmtInt(mana)} 法力`);
        fShow(FP.hoverStatRangeWrap, showRng);
        if (showRng) fText(FP.hoverStatRange, `${fmtInt(rng)} 码`);
        hasStatChip = showCd || showMana || showRng;
    } else {
        fShow(FP.hoverStatCdWrap, false);
        fShow(FP.hoverStatManaWrap, false);
        fShow(FP.hoverStatRangeWrap, false);
    }
    fShow(FP.hoverStatsRow, hasStatChip);

    const specialsHtml = iconAb ? buildMultiLevelAbilityValuesHtml(iconAb, abEnt) : "";
    fShow(FP.hoverSpecials, specialsHtml !== "");
    if (specialsHtml !== "") fText(FP.hoverSpecials, specialsHtml);

    fText(FP.hoverQuote, opts.quoteText);
    fText(FP.hoverAltHint, opts.altHintText);
    fShow(card, true);
    positionOmgHoverCard(opts.anchor);
}
