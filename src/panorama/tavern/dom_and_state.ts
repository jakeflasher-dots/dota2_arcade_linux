// Layer 0: Tavern Static DOM Pool, Constants & Boxed Mutable State (`tavern/dom_and_state.ts`)

import { BALANCE_UI } from "../generated/balance_ui_generated";
import { type ExtraStatsSnapshot } from "../shared/extra_stats_shared";
import { el, initHudBootGen, lbl, sched } from "../shared/ui_helpers";

export const TAVERN_HUD_ID = "tavern";
export const tavernBootGen = initHudBootGen(TAVERN_HUD_ID);
export function tSched(delaySec: number, fn: () => void): ScheduleID {
    return sched(TAVERN_HUD_ID, tavernBootGen, delaySec, fn);
}

export const DUI = DotaDefaultUIElement_t;
export const DPS_SUB_ROWS = 14;
export const BF_CHOICE_CARDS = 5;
export const BF_STAT_CELLS = 21;
export const HERO_EXTRA_STAT_COUNT = 16;
export const SE_MAX_ROWS = 6;
export const SE_MAX_CHIPS = 3;

export type CachedNativeAbilChild = Panel & {
    __otAbilImg?: (AbilityImage & {
        __otMutAppliedUri?: string;
        __otMutAppliedEnt?: AbilityEntityIndex;
        __otMutAppliedOwner?: EntityIndex;
        __otMutAppliedAbName?: string;
    }) | null;
    __otLevelUpTab?: Panel | null;
    __otLearnModeBtn?: Panel | null;
    __otLevelUpLight?: Panel | null;
    __otLevelUpBurstFx?: Panel | null;
};

export interface DpsSourceEntry {
    name: string;
    phys: number;
    mag: number;
    pure: number;
    total: number;
    hits: number;
    kind: "a" | "i" | "k";
}

export const PHASE_SHORT_LABEL: Record<string, string> = {
    PREP: "备战",
    COMBAT: "战斗",
    ABILITY_REWARD: "技能奖励",
    VICTORY: "通关",
    DEFEAT: "战败",
};

export const COLLAPSED_HUD_PANEL_IDS: readonly string[] = [
    "KillStreak",
    "KillCam",
    "combat_events",
    "FightRecap",
    "GuidesButton",
    "GuidesButtonV2",
    "GuideFlyout",
    "ItemCombines",
    "SelectCourierHotkey",
    "CourierDeliverHotkey",
    "DeliverItemsButton",
    "courier_controls",
    "AghsStatusContainer",
    "BuybackHeader",
];

export const rootPanel = $.GetContextPanel();
export const uiCfg = (typeof GameUI.CustomUIConfig === "function" ? GameUI.CustomUIConfig() : {}) as OtCustomUIConfig;

export interface SelectedEffectChipDom {
    root: Panel | null;
    icon: ImagePanel | null;
    val: LabelPanel | null;
}

export interface SelectedEffectRowDom {
    root: Panel | null;
    src: Panel | null;
    item: ItemImage | null;
    abil: AbilityImage | null;
    icon: ImagePanel | null;
    chips: SelectedEffectChipDom[];
}

export const P = {
    roundPill: el("OtRoundPill"),
    roundChip: el("OtRoundChip"),
    statusRound: lbl("OtRoundLabel"),
    goldPill: el("OtGoldPill"),
    statusGold: lbl("OtGoldLabel"),
    scorePill: el("OtScorePill"),
    statusScore: lbl("OtScoreLabel"),
    heroStatsToggleBtn: el("OtHeroStatsToggleBtn"),
    openForgeBtn: el("OtOpenForgeBtn"),
    openForgeLbl: lbl("OtOpenForgeLbl"),
    openBazaarBtn: el("OtOpenBazaarBtn"),
    statLegendBtn: el("OtStatLegendBtn"),
    manualCmBtn: el("OtManualCmBtn"),
    manualCmLbl: lbl("OtManualCmLbl"),
    prepFightWrap: el("OtPrepFightWrap"),
    fightCreepBtn: el("OtFightCreepBtn"),
    fightHeroBtn: el("OtFightHeroBtn"),
    fightBossBtn: el("OtFightBossBtn"),

    selectedEffects: el("OtSelectedEffects"),
    selectedEffectRows: Array.from({ length: SE_MAX_ROWS }, (_, r): SelectedEffectRowDom => ({
        root: el(`OtSeRow${r}`),
        src: el(`OtSeSrc${r}`),
        item: el<ItemImage>(`OtSeItem${r}`),
        abil: el<AbilityImage>(`OtSeAbil${r}`),
        icon: el<ImagePanel>(`OtSeIcon${r}`),
        chips: Array.from({ length: SE_MAX_CHIPS }, (_, c): SelectedEffectChipDom => ({
            root: el(`OtSeChip_${r}_${c}`),
            icon: el<ImagePanel>(`OtSeChipIcon_${r}_${c}`),
            val: lbl(`OtSeChipVal_${r}_${c}`),
        })),
    })),

    heroExtraStatsCard: el("OtHeroExtraStatsCard"),
    heroExtraTitle: lbl("OtHeroExtraTitle"),
    heroExtraSub: lbl("OtHeroExtraSub"),
    heroExtraForgeBtn: el("OtHeroExtraForgeBtn"),
    heroExtraForgeLbl: lbl("OtHeroExtraForgeLbl"),
    heroExtraCloseBtn: el("OtHeroExtraCloseBtn"),
    heroExtraGrid: el("OtHeroExtraGrid"),
    heroExtraCells: Array.from({ length: HERO_EXTRA_STAT_COUNT }, (_, i) => el(`OtHeroExtraCell${i}`)),
    heroExtraVals: Array.from({ length: HERO_EXTRA_STAT_COUNT }, (_, i) => lbl(`OtHeroExtraVal${i}`)),

    rightCol: el("OtRightCol"),
    commanderSection: lbl("OtCommanderSection"),
    dpsMeter: el("OtDpsMeter"),
    dpsTabDealt: el("OtDpsTabDealt"),
    dpsTabTaken: el("OtDpsTabTaken"),
    dpsTabHeal: el("OtDpsTabHeal"),
    dpsLegendRow: el("OtDpsLegendRow"),
    dpsKeyDealt: el("OtDpsKeyDealt"),
    dpsKeyTaken: el("OtDpsKeyTaken"),
    dpsKeyHeal: el("OtDpsKeyHeal"),
    dpsSubWrap: el("OtDpsSubWrap"),
    dpsSubTitle: lbl("OtDpsSubTitle"),
    dpsSubMeta: lbl("OtDpsSubMeta"),
    dpsSubEmpty: lbl("OtDpsSubEmpty"),
    dpsRound: lbl("OtDpsRound"),

    bodyForgeModal: el("OtBodyForgeModal"),
    bfRealmBadge: lbl("OtBfRealmBadge"),
    bfMasteryBadge: lbl("OtBfMasteryBadge"),
    bfPrefs: Array.from({ length: 5 }, (_, i) => el(`OtBfPref${i}`)),
    bfCloseBtn: el("OtBfCloseBtn"),
    bfHeatBar: el("OtBfHeatBar"),
    bfHeatTierLbl: lbl("OtBfHeatTierLbl"),
    bfHeatValLbl: lbl("OtBfHeatValLbl"),
    bfHeatFill: el("OtBfHeatFill"),
    bfHeatTicks: Array.from(
        { length: Math.min(4, Math.max(0, BALANCE_UI.bodyForge.heatThresholds.length - 2)) },
        (_, i) => el(`OtBfHeatTick${i + 1}`),
    ),
    bfHeatOddsLbl: lbl("OtBfHeatOddsLbl"),
    bfChoicesRow: el("OtBfChoicesRow"),
    bfEmptyBox: el("OtBfEmptyBox"),
    bfEmptyLbl: lbl("OtBfEmptyLbl"),
    bfTokenPill: el("OtBfTokenPill"),
    bfTokenCountLbl: lbl("OtBfTokenCountLbl"),
    bfFreeRollBtn: el("OtBfFreeRollBtn"),
    bfFreeRollLbl: lbl("OtBfFreeRollLbl"),
    bfRerollGoldBtn: el("OtBfRerollGoldBtn"),
    bfRerollGoldLbl: lbl("OtBfRerollGoldLbl"),
    bfBuyScoreBtn: el("OtBfBuyScoreBtn"),
    bfBuyScoreLbl: lbl("OtBfBuyScoreLbl"),
    bfBulkBtn: el("OtBfBulkBtn"),
    bfBulkLbl: lbl("OtBfBulkLbl"),
    bfBulkCancelBtn: el("OtBfBulkCancelBtn"),
    bfLedgerHdr: lbl("OtBfLedgerHdr"),
    bfLegendPill: el("OtBfLegendPill"),
    bfCapRefStrip: el("OtBfCapRefStrip"),
    bfCapRules: lbl("OtBfCapRules"),
    bfFootHint: lbl("OtBfFootHint"),
};

export const dpsCommander = {
    root: el("OtDps0"),
    hero: el<HeroImage>("OtDps0Hero"),
    abil: el<AbilityImage>("OtDps0Abil"),
    name: lbl("OtDps0Name"),
    bar: [el("OtDps0B0"), el("OtDps0B1"), el("OtDps0B2")],
    val: lbl("OtDps0Val"),
};

export const dpsSubRows = Array.from({ length: DPS_SUB_ROWS }, (_, i) => ({
    root: el(`OtDpsSub${i}`),
    item: el<ItemImage>(`OtDpsSub${i}Item`),
    abil: el<AbilityImage>(`OtDpsSub${i}Abil`),
    img: el<ImagePanel>(`OtDpsSub${i}Img`),
    name: lbl(`OtDpsSub${i}Name`),
    hits: lbl(`OtDpsSub${i}Hits`),
    val: lbl(`OtDpsSub${i}Val`),
    bar: [el(`OtDpsSub${i}B0`), el(`OtDpsSub${i}B1`), el(`OtDpsSub${i}B2`)],
}));

export const bfChoices = Array.from({ length: BF_CHOICE_CARDS }, (_, i) => ({
    root: el(`OtBfChoice${i}`),
    rarity: lbl(`OtBfChoice${i}Rarity`),
    title: lbl(`OtBfChoice${i}Title`),
    row0: lbl(`OtBfChoice${i}Row0`),
    row1: lbl(`OtBfChoice${i}Row1`),
    foot: lbl(`OtBfChoice${i}Foot`),
}));

export const bfStats = Array.from({ length: BF_STAT_CELLS }, (_, i) => ({
    root: el(`OtBfStat${i}`),
    icon: el<ImagePanel>(`OtBfStat${i}Icon`),
    name: lbl(`OtBfStat${i}Name`),
    val: lbl(`OtBfStat${i}Val`),
}));

export const S = {
    dpsCommander: null as NetworkedData<OtCombatStatRowPayload> | null,
    lastDpsElapsedSec: 0,
    lastDpsRound: 0,
    dpsMode: "dealt" as "dealt" | "taken" | "heal",
    dpsSubView: [] as DpsSourceEntry[],
    dpsSubDenom: 1,
    lastDpsRev: -1,
    lastDpsKey: "",

    currentPhase: "PREP",
    currentSubphase: "",
    bodyForgeOpen: false,
    heroExtraStatsOpen: false,
    lastHeroExtraSnap: null as ExtraStatsSnapshot | null,
    bfBulkConfirmPending: false,
    bfBulkConfirmSeq: 0,
    lastBodyForgeRev: -1,
    lastBodyForgeData: null as NetworkedData<OtBodyForgeNetTable> | null,
    lastOmgUpgradesRev: -1,
    lastOmgUpgradesData: null as NetworkedData<OtOmgUpgradesNetTable> | null,
    omgForgeDrawerOpen: false,

    lastOmgTopRev: -1,
    lastOmgTopData: null as NetworkedData<OtOmgNetTable> | null,

    shopSyncScheduled: false,
    lastStateRev: -1,
    lastCombatTickRev: -1,
    lastCombatTick: null as NetworkedData<OtCombatTickPayload> | null,
    lastState: null as NetworkedData<OtStateNetTable> | null,
    lastSelectedEffects: undefined as NetworkedData<OtSelectedEffects> | undefined,

    cachedNativeCenterHud: null as Panel | null,
    cachedNativeShopLauncher: null as Panel | null,
    cachedNativeMinimap: null as Panel | null,
    cachedAbilityTooltip: null as Panel | null,
    cachedInnateTooltip: null as Panel | null,

    commanderNameByEnt: {} as Record<number, string>,
    commanderNameRev: 0,
    lastMappedCmdEnt: -1,
    lastMappedCmdHero: "",
    cachedNativeUnitNamePanel: null as Panel | null,
    cachedNativeUnitNameLbl: null as LabelPanel | null,
    cachedQueryUnitNamePanel: null as Panel | null,
    cachedQueryUnitNameLbl: null as LabelPanel | null,
    unitNameLabelTouched: false,
    lastSyncedUnitNameEnt: -1 as EntityIndex,
    lastSyncedUnitNameMapRev: -1,
    lastSyncedUnitNameText: "",
    lastSyncedUnitNameObserved: "",
    queryUnitNameLabelTouched: false,
    lastSyncedQueryUnitNameEnt: -1 as EntityIndex,
    lastSyncedQueryUnitNameMapRev: -1,
    lastSyncedQueryUnitNameText: "",
    lastSyncedQueryUnitNameObserved: "",
    queryUnitPanelScannedForHud: null as Panel | null,
    queryUnitPanelRetryAt: 0,
    lastObservedUnitNameCmdEnt: -2 as EntityIndex,
    lastObservedUnitNamePortraitEnt: -2 as EntityIndex,
    lastObservedUnitNameQueryEnt: -2 as EntityIndex,
    lastObservedUnitNameMapRev: -1,
    unitNameVerifyUntilTime: -1,

    cachedHudRoot: null as Panel | null,
    cachedShopBtn: null as Panel | null,
    cachedQuickBuy: null as Panel | null,
    cachedShopRoot: null as Panel | null,
    cachedShopMainPanel: null as Panel | null,
    cachedShopContextHintPanels: null as Panel[] | null,
    cachedNativeGoldLbl: null as LabelPanel | null,
    nativeGoldTextOverridden: false,
    cachedCollapsedHudPanels: {} as Record<string, Panel | null | undefined>,
    lastCollapsedHudRoot: null as Panel | null,
    hudPanelsAllCollapsed: false,
    shopScrollPatched: false,
    lastShopMainWidthKey: "",
    lastHudPanelScanAt: -10,
    hudMissingIdScanCount: 0,
    lastSyncedNativeGold: -1,
    lastBottomHudHidden: false,
    lastShopOpenSeen: undefined as boolean | undefined,
    cachedNativeAbilitiesBar: null as Panel | null,
    hadAnyNativeMutOverride: false,
    lastMutIconSyncAt: -10,
    lastMutIconPortraitEnt: -1 as EntityIndex,
};
