import { readTable } from "./shared/number_wire";
// Four-Attribute Pregame Commander Selection (`hud_commander_select.ts`)

import {
    RPG_ATTRIBUTES_GEN,
    type RpgStatKey,
} from "../vscripts/shared/rpg_attributes_generated";
import {
    RPG_ALL_STAT_KEYS,
    RPG_POOL1_KEYS,
    RPG_POOL2_KEYS,
    adaptRpgAllocForHeroSwitch,
    adaptRpgPresetForHero,
    getDefaultRpgAlloc,
    getPool1Budget,
    getPool2Budget,
    isSameRpgPoints,
    isZeroManaHero,
    isZeroStrHero,
    sanitizeRpgAlloc,
    sumRpgPool1,
    sumRpgPool2,
    toRpgAllocWire,
    type RpgAllocRecord,
} from "../vscripts/shared/rpg_alloc_shared";
import { BALANCE_UI } from "./generated/balance_ui_generated";
import {
    HERO_SLOTS_PER_ATTR,
    startingCommanderLevel,
} from "./generated/campaign_ui_generated";
import {
    COMMANDERS,
    COMMANDER_BY_HERO,
    COMMANDER_BY_UID,
    type CommanderMeta,
} from "./generated/commanders_ui_generated";
import {
    NON_SPELLICON_ABILITY_FALLBACK_URIS,
    OVERHAUL_UI_RUNTIME_BY_TARGET,
} from "./shared/hud_catalog";
import {
    OT_STAT_ICONS,
    bindStatLegendTooltip,
    bindTooltipTitle,
    cls,
    el,
    fmtDec1,
    fmtDec2,
    fmtInt,
    hideAbilityAndTitleTooltips,
    initHudBootGen,
    lbl,
    refreshActiveHover,
    sched,
    setAbilWithFallback,
    setHero,
    setHeroMovie,
    setImg,
    setPanelEnum,
    setText,
    show,
    subGameEvent,
    subNetTable,
    unsubGameEvent,
    unsubNetTable,
} from "./shared/ui_helpers";

const HUD_ID = "commander_select";
const bootGen = initHudBootGen(HUD_ID);

const MAX_COMMANDER_LEVEL = BALANCE_UI.bodyForge.maxCommanderLevel;
const BIRTH_ABIL_SLOTS = 6;

type AttrCode = "STR" | "AGI" | "INT" | "ALL";
type AttrFilterCode = "ALL_FILTER" | AttrCode;
type RangeFilterCode = "ALL_RANGE" | "MELEE" | "RANGED";

const ATTR_ORDER: readonly AttrCode[] = ["STR", "AGI", "INT", "ALL"];
const ATTR_FULL_CN: Readonly<Record<AttrCode, string>> = { STR: "力量", AGI: "敏捷", INT: "智力", ALL: "全才" };
const ATTR_SHORT_CN: Readonly<Record<AttrCode, string>> = { STR: "力", AGI: "敏", INT: "智", ALL: "全" };
const ATTR_ICON_URI: Readonly<Record<AttrCode, string>> = {
    STR: "s2r://panorama/images/primary_attribute_icons/mini_primary_attribute_icon_strength_psd.vtex",
    AGI: "s2r://panorama/images/primary_attribute_icons/mini_primary_attribute_icon_agility_psd.vtex",
    INT: "s2r://panorama/images/primary_attribute_icons/mini_primary_attribute_icon_intelligence_psd.vtex",
    ALL: "s2r://panorama/images/primary_attribute_icons/mini_primary_attribute_icon_all_psd.vtex",
};
const ATTR_CODE_TO_IDX: Readonly<Record<AttrCode, 0 | 1 | 2 | 3>> = { STR: 0, AGI: 1, INT: 2, ALL: 3 };
const IDX_TO_ATTR_CODE: readonly AttrCode[] = ["STR", "AGI", "INT", "ALL"];
const PRIM_ATTR_NAMES_ZH: readonly string[] = ["力量", "敏捷", "智力", "全才"];
const RPG_PRESET_SLOTS = Math.min(6, RPG_ATTRIBUTES_GEN.presets.length);

const DERIVED_STATS = BALANCE_UI.combat.derivedStats;

const RPG_STAT_META: Readonly<Record<RpgStatKey, { name: string; desc: string }>> = {
    str: {
        name: "力量",
        desc: `每点力量提供 ${fmtDec1(DERIVED_STATS.hpPerStr)} 生命与 ${fmtDec2(DERIVED_STATS.hpRegenPerStr)}/秒 生命恢复，并为主力量英雄提供攻击力。`,
    },
    agi: {
        name: "敏捷",
        desc: `每点敏捷提供 ${fmtDec1(DERIVED_STATS.speedPerAgi)} 攻速与 ${fmtDec2(DERIVED_STATS.armorPerAgi)} 护甲，并为主敏捷英雄提供攻击力。`,
    },
    int: {
        name: "智力",
        desc: `每点智力提供 ${fmtDec1(DERIVED_STATS.manaPerInt)} 法力、${fmtDec2(DERIVED_STATS.manaRegenPerInt)}/秒 法力恢复与魔抗，并为主智力英雄提供攻击力。`,
    },
    atk: { name: "基础攻击", desc: "提高主帅初始最小与最大攻击力（不含属性加成）。" },
    armor: { name: "基础护甲", desc: "提高主帅初始护甲（不含敏捷加成）。" },
    ms: { name: "移动速度", desc: "提高主帅基础移动速度。" },
    bat: { name: "基础攻击间隔", desc: "缩短主帅基础攻击间隔，越低出手越快。" },
    hp: { name: "基础生命", desc: "提高主帅初始基础生命上限（不含力量加成）。" },
    hp_regen: { name: "生命恢复", desc: "提高主帅初始每秒生命恢复。" },
    mp_regen: { name: "法力恢复", desc: "提高主帅初始每秒法力恢复。" },
    str_g: { name: "力量成长", desc: `每升 1 级获得的力量，持续累积至 ${MAX_COMMANDER_LEVEL} 级。` },
    agi_g: { name: "敏捷成长", desc: `每升 1 级获得的敏捷，持续累积至 ${MAX_COMMANDER_LEVEL} 级。` },
    int_g: { name: "智力成长", desc: `每升 1 级获得的智力，持续累积至 ${MAX_COMMANDER_LEVEL} 级。` },
};

type OtPickerBridgeUIConfig = OtCustomUIConfig & {
    otOnCommanderPickerStateChanged?: (open: boolean) => void;
};

const csRoot = $.GetContextPanel();
const uiCfg = GameUI.CustomUIConfig() as OtPickerBridgeUIConfig;

const CS = {
    shell: el("OtCsShell"),
    phaseLbl: lbl("OtCsPhaseLbl"),
    rosterBadge: el("OtCsRosterBadge"),
    rosterBadgeLbl: lbl("OtCsRosterBadgeLbl"),
    legendPill: el("OtCsLegendPill"),
    query: el<TextEntry>("OtCsQuery"),
    clear: el("OtCsClear"),
    matches: lbl("OtCsMatches"),
    plan: el("OtCsPlan"),
    pinnedHero: el<HeroImage>("OtCsPinnedHero"),
    pinnedName: lbl("OtCsPinnedName"),
    pinnedTag: lbl("OtCsPinnedTag"),
    pinnedSkill: lbl("OtCsPinnedSkill"),
    pinnedSpecBox: el("OtCsPinnedSpecBox"),
    pinnedSpecLbl: lbl("OtCsPinnedSpecLbl"),
    mode: lbl("OtInspMode"),
    modeHint: lbl("OtInspModeHint"),
    attrBtns: {
        ALL_FILTER: el("OtCsAttr_ALL"),
        STR: el("OtCsAttr_STR"),
        AGI: el("OtCsAttr_AGI"),
        INT: el("OtCsAttr_INT"),
        ALL: el("OtCsAttr_UNI"),
    } as Record<AttrFilterCode, Panel | null>,
    rangeBtns: {
        MELEE: el("OtCsRange_MELEE"),
        RANGED: el("OtCsRange_RANGED"),
    } as Record<"MELEE" | "RANGED", Panel | null>,
    attrSlabs: Array.from({ length: ATTR_ORDER.length }, (_, a) => ({
        box: el(`OtAttrSlab${a}`),
        head: el<Button>(`OtAttrHead${a}`),
        icon: el<ImagePanel>(`OtAttrIcon${a}`),
        name: lbl(`OtAttrName${a}`),
        sub: lbl(`OtAttrSub${a}`),
        count: lbl(`OtAttrCount${a}`),
        tiles: Array.from({ length: HERO_SLOTS_PER_ATTR }, (__, s) => ({
            btn: el<Button>(`OtHeroBtn_${a}_${s}`),
            img: el<HeroImage>(`OtHeroImg_${a}_${s}`),
            attrBar: el(`OtHeroAttrBar_${a}_${s}`),
            lock: lbl(`OtHeroLock_${a}_${s}`),
        })),
    })),
    inspector: el("OtCsInspector"),
    inspWatermark: el<ImagePanel>("OtInspWatermark"),
    inspHeroPortrait: el<HeroImage>("OtInspHeroPortrait"),
    inspHeroMovie: el<HeroMovie>("OtInspHeroMovie"),
    inspAttrChip: el("OtInspAttrChip"),
    inspAttrIcon: el<ImagePanel>("OtInspAttrIcon"),
    inspAttrTag: lbl("OtInspAttrTag"),
    inspRangeIcon: el<ImagePanel>("OtInspRangeIcon"),
    inspRangeTag: lbl("OtInspRangeTag"),
    inspHeroName: lbl("OtInspHeroName"),
    inspHeroTitle: lbl("OtInspHeroTitle"),
    inspSkinBadge: el("OtInspSkinBadge"),
    inspSkinLbl: lbl("OtInspSkinLbl"),
    inspSpecBox: el("OtInspSpecBox"),
    inspSpecLbl: lbl("OtInspSpecLbl"),
    inspAbilCount: lbl("OtInspAbilCount"),
    inspAbils: Array.from({ length: BIRTH_ABIL_SLOTS }, (_, i) => ({
        wrap: el(`OtInspAbilWrap${i}`),
        img: el<AbilityImage>(`OtInspAbil${i}`),
        fb: el<ImagePanel>(`OtInspAbilFb${i}`),
    })),
    inspKitBox: el("OtInspKitBox"),
    inspKitHeading: lbl("OtInspKitHeading"),
    inspKitMetaTag: lbl("OtInspKitMetaTag"),
    inspKitInnateRow: el("OtInspKitInnateRow"),
    inspKitInnateVal: lbl("OtInspKitInnateVal"),
    inspKitGrantRow: el("OtInspKitGrantRow"),
    inspKitGrantVal: lbl("OtInspKitGrantVal"),
    inspKitActiveRow: el("OtInspKitActiveRow"),
    inspKitActiveVal: lbl("OtInspKitActiveVal"),
    inspKitFallback: lbl("OtInspKitFallback"),
    rpgMidCol: el("OtRpgMidCol"),
    rpgRightCol: el("OtRpgRightCol"),
    rpgPrimWrap: el("OtRpgPrimWrap"),
    rpgPrimHint: lbl("OtRpgPrimHint"),
    rpgPrimBtns: Array.from({ length: 4 }, (_, i) => el<Button>(`OtRpgPrim${i}`)),
    rpgHeroNotice: el("OtRpgHeroNotice"),
    rpgHeroNoticeLbl: lbl("OtRpgHeroNoticeLbl"),
    rpgPool1Rem: lbl("OtRpgPool1Rem"),
    rpgPool2Rem: lbl("OtRpgPool2Rem"),
    rpgPreviewBox: el("OtRpgPreviewBox"),
    rpgPrevLv2: lbl("OtRpgPrevLv2"),
    rpgPrevLv30: lbl("OtRpgPrevLv30"),
    rpgPresets: Array.from({ length: RPG_PRESET_SLOTS }, (_, i) => ({
        btn: el<Button>(`OtRpgPreset${i}`),
        lbl: lbl(`OtRpgPresetLbl${i}`),
    })),
    rpgStats: {
        str: { row: el("OtRpgRow_str"), dec: el<Button>("OtRpgDec_str"), val: lbl("OtRpgVal_str"), inc: el<Button>("OtRpgInc_str") },
        agi: { row: el("OtRpgRow_agi"), dec: el<Button>("OtRpgDec_agi"), val: lbl("OtRpgVal_agi"), inc: el<Button>("OtRpgInc_agi") },
        int: { row: el("OtRpgRow_int"), dec: el<Button>("OtRpgDec_int"), val: lbl("OtRpgVal_int"), inc: el<Button>("OtRpgInc_int") },
        atk: { row: el("OtRpgRow_atk"), dec: el<Button>("OtRpgDec_atk"), val: lbl("OtRpgVal_atk"), inc: el<Button>("OtRpgInc_atk") },
        armor: { row: el("OtRpgRow_armor"), dec: el<Button>("OtRpgDec_armor"), val: lbl("OtRpgVal_armor"), inc: el<Button>("OtRpgInc_armor") },
        ms: { row: el("OtRpgRow_ms"), dec: el<Button>("OtRpgDec_ms"), val: lbl("OtRpgVal_ms"), inc: el<Button>("OtRpgInc_ms") },
        bat: { row: el("OtRpgRow_bat"), dec: el<Button>("OtRpgDec_bat"), val: lbl("OtRpgVal_bat"), inc: el<Button>("OtRpgInc_bat") },
        hp: { row: el("OtRpgRow_hp"), dec: el<Button>("OtRpgDec_hp"), val: lbl("OtRpgVal_hp"), inc: el<Button>("OtRpgInc_hp") },
        hp_regen: { row: el("OtRpgRow_hp_regen"), dec: el<Button>("OtRpgDec_hp_regen"), val: lbl("OtRpgVal_hp_regen"), inc: el<Button>("OtRpgInc_hp_regen") },
        mp_regen: { row: el("OtRpgRow_mp_regen"), dec: el<Button>("OtRpgDec_mp_regen"), val: lbl("OtRpgVal_mp_regen"), inc: el<Button>("OtRpgInc_mp_regen") },
        str_g: { row: el("OtRpgRow_str_g"), dec: el<Button>("OtRpgDec_str_g"), val: lbl("OtRpgVal_str_g"), inc: el<Button>("OtRpgInc_str_g") },
        agi_g: { row: el("OtRpgRow_agi_g"), dec: el<Button>("OtRpgDec_agi_g"), val: lbl("OtRpgVal_agi_g"), inc: el<Button>("OtRpgInc_agi_g") },
        int_g: { row: el("OtRpgRow_int_g"), dec: el<Button>("OtRpgDec_int_g"), val: lbl("OtRpgVal_int_g"), inc: el<Button>("OtRpgInc_int_g") },
    } as Record<RpgStatKey, { row: Panel | null; dec: Button | null; val: LabelPanel | null; inc: Button | null }>,
    hintLbl: lbl("OtCsHintLbl"),
    randomBtn: el("OtCsRandomBtn"),
    lockBtn: el("OtCsLockBtn"),
    lockBtnLbl: lbl("OtCsLockBtnLbl"),
};

let catalogBound = false;
const heroesByAttrIdx: CommanderMeta[][] = Array.from({ length: ATTR_ORDER.length }, () => []);
const attrMeleeCounts: number[] = [0, 0, 0, 0];
let totalMeleeCount = 0;
let totalRangedCount = 0;

let cachedHudRoot: Panel | null = null;
let cachedPreGamePanel: Panel | null = null;
let cachedMainContents: Panel | null = null;
let cachedBottomPanels: Panel | null = null;
let cachedPreGameHeader: Panel | null = null;

let lastNetState: NetworkedData<OtStateNetTable> | null = null;
let lastNetRev = -1;
let lockLocalHoldUntilMs = 0;
let rpgAllocLocalHoldUntilMs = 0;
let rpgAlloc: RpgAllocRecord = getDefaultRpgAlloc("");

let attrFilter: AttrFilterCode = "ALL_FILTER";
let rangeFilter: RangeFilterCode = "ALL_RANGE";
const searchIndex: Record<string, string> = {};
let query = "";
let matched: CommanderMeta[] = [];
let hoveredCmdUid = "";
let previewHeroNpc = "";
let previewCmdUid = "";
let localLockedHeroNpc = "";
let localLockedCmdUid = "";
let userPickedPreview = false;
let bootstrapPreviewSent = false;
let screenCurrentlyShown = false;
let activeHeroMovieName = "";
const inspAbilNames: string[] = Array.from({ length: BIRTH_ABIL_SLOTS }, () => "");
let lastLifecycleState: number = -1;

uiCfg.otIsCommanderPickerOpen = () => screenCurrentlyShown;

function formatCommanderUidName(cmd: CommanderMeta | undefined, fallback = "主帅"): string {
    if (!cmd) return fallback;
    return cmd.heroNameZh?.trim() || fallback;
}

function resolveRuntimeBirthAb(abName: string): string {
    const clean = (abName || "").trim();
    if (!clean) return "";
    return OVERHAUL_UI_RUNTIME_BY_TARGET[clean]?.runtimeAbility || clean;
}

function setAbilSlot(
    wrap: Panel | null,
    abilImg: AbilityImage | null,
    fbImg: ImagePanel | null,
    abName: string,
): void {
    const clean = resolveRuntimeBirthAb(abName);
    show(wrap, !!clean);
    setAbilWithFallback(abilImg, fbImg, clean, NON_SPELLICON_ABILITY_FALLBACK_URIS);
}

function setRangeChipVisual(img: ImagePanel | null, isMelee: boolean): void {
    if (!img) return;
    const spec = isMelee ? OT_STAT_ICONS.melee : OT_STAT_ICONS.ranged;
    setImg(img, spec.uri);
    setPanelEnum(img, "__otTint", isMelee ? "OtTintBrass" : "OtTintRange");
}

function formatSkinTooltipBody(skinsetZh: string | undefined): string {
    const raw = skinsetZh?.trim();
    if (!raw || raw === "默认外观") return "默认外观";
    const parts = raw.split(/\s*\+\s*/).filter(Boolean);
    if (parts.length <= 1) return raw;
    const seen: string[] = [];
    for (let i = 0; i < parts.length; i++) {
        const base = parts[i].replace(/\s*-\s*.*$/, "").trim() || parts[i].trim();
        if (base && seen.indexOf(base) < 0) seen.push(base);
    }
    return `${seen.slice(0, 4).join(" · ")}（共 ${parts.length} 件）`;
}

function formatSkinShortBadge(skinsetZh: string | undefined): string {
    const raw = skinsetZh?.trim();
    if (!raw || raw === "默认外观") return "默认外观";
    const count = raw.split(/\s*\+\s*/).filter(Boolean).length;
    return `外观 · ${count} 件`;
}

function getCommanderSpecialtyShort(cmd: CommanderMeta): string {
    return cmd.specialtyShortZh?.trim() || cmd.specialtyDescZh?.trim() || "";
}

function parseCommanderKitDetail(cmd: CommanderMeta): {
    innate: string;
    grants: string;
    active: string;
    fallback: string;
} {
    const shortRaw = (cmd.specialtyShortZh || "").trim();
    const descRaw = (cmd.specialtyDescZh || "").trim();
    const innateMatch = /先天「([^」]+)」/.exec(shortRaw) || /先天「([^」]+)」/.exec(descRaw);
    const innate = innateMatch ? innateMatch[1].trim() : "";
    const grantMatch = /额外被动「([^」]+)」/.exec(descRaw);
    const grants = grantMatch ? grantMatch[1].trim() : "";

    const activeParts: string[] = [];
    if (descRaw) {
        const segs = descRaw.split(" · ");
        for (let i = 0; i < segs.length; i++) {
            const seg = segs[i].trim();
            if (!seg) continue;
            if (/^(?:力量|敏捷|智力|全才)英雄$/.test(seg)) continue;
            if (seg.indexOf("额外被动「") === 0) continue;
            if (seg.indexOf("先天「") === 0) continue;
            activeParts.push(seg);
        }
    }
    const active = activeParts.join(" · ");
    const hasStructured = innate !== "" || grants !== "" || active !== "";
    return {
        innate,
        grants,
        active,
        fallback: hasStructured ? "" : (descRaw || shortRaw || cmd.specialtyNameZh || ""),
    };
}

function findDotaHudRoot(): Panel | null {
    if (cachedHudRoot && cachedHudRoot.IsValid()) return cachedHudRoot;
    let cur: Panel | null = csRoot;
    while (cur && cur.GetParent()) {
        cur = cur.GetParent();
        if (cur && (cur.id === "Hud" || cur.paneltype === "DOTAHud")) {
            cachedHudRoot = cur;
            return cur;
        }
    }
    return cur;
}

function findPreGamePanel(): Panel | null {
    if (cachedPreGamePanel && cachedPreGamePanel.IsValid()) return cachedPreGamePanel;
    const hud = findDotaHudRoot();
    if (!hud) return null;
    cachedPreGamePanel = hud.FindChildTraverse("PreGame");
    return cachedPreGamePanel;
}

/** Reparents the single HeroSelection VM directly onto #PreGame across pregame hero pick transitions. */
function ensureReparentedOntoPreGame(): void {
    const preGame = findPreGamePanel();
    if (preGame && preGame.IsValid() && csRoot.GetParent() !== preGame) {
        csRoot.SetParent(preGame);
    }
}

function collapsePreGamePanel(): void {
    const preGame = findPreGamePanel();
    if (preGame && preGame.IsValid()) {
        if (preGame.style.visibility !== "collapse") preGame.style.visibility = "collapse";
        if (preGame.style.opacity !== "0") preGame.style.opacity = "0";
        preGame.hittest = false;
    }
}

function suppressNativePreGameChildren(): void {
    ensureReparentedOntoPreGame();
    const preGame = findPreGamePanel();
    if (!preGame || !preGame.IsValid()) return;
    if (preGame.style.visibility === "collapse") preGame.style.visibility = "visible";
    if (preGame.style.opacity === "0") preGame.style.opacity = "1";
    preGame.hittest = true;
    if (!cachedMainContents || !cachedMainContents.IsValid()) {
        cachedMainContents = preGame.FindChildTraverse("MainContents");
    }
    if (!cachedBottomPanels || !cachedBottomPanels.IsValid()) {
        cachedBottomPanels = preGame.FindChildTraverse("BottomPanels");
    }
    if (!cachedPreGameHeader || !cachedPreGameHeader.IsValid()) {
        cachedPreGameHeader = preGame.FindChildTraverse("Header");
    }
    for (const p of [cachedMainContents, cachedBottomPanels, cachedPreGameHeader]) {
        if (p && p.IsValid()) {
            if (p.style.visibility !== "collapse") p.style.visibility = "collapse";
            if (p.style.opacity !== "0") p.style.opacity = "0";
            p.hittest = false;
        }
    }
}

function stopAndClearHeroMovie(): void {
    activeHeroMovieName = "";
    setHeroMovie(CS.inspHeroMovie, "");
    show(CS.inspHeroPortrait, false);
}

function setHeroShowcase(heroNpc: string): void {
    const clean = heroNpc && heroNpc.indexOf("npc_dota_hero_") === 0 ? heroNpc : "";
    if (!clean || !screenCurrentlyShown) {
        stopAndClearHeroMovie();
        return;
    }
    // A hover uses the already cached portrait. Only a pinned selection changes
    // the movie decoder. Leave its portrait underneath while the first frame loads.
    setHero(CS.inspHeroPortrait, clean);
    const inspecting = hoveredCmdUid !== "" && hoveredCmdUid !== previewCmdUid;
    if (!inspecting && activeHeroMovieName !== clean) {
        activeHeroMovieName = clean;
        setHeroMovie(CS.inspHeroMovie, clean);
    }
    show(CS.inspHeroMovie, !inspecting);
}

function applyAttrClassGroup(panel: Panel | null, activeAttr: AttrCode | null): void {
    setPanelEnum(panel, "__otAttr", activeAttr ? `Attr${activeAttr}` : "");
}

function resolveCommanderMeta(uidHint: string, heroHint: string): CommanderMeta | undefined {
    if (uidHint && COMMANDER_BY_UID[uidHint]) return COMMANDER_BY_UID[uidHint];
    if (heroHint && COMMANDER_BY_HERO[heroHint]) return COMMANDER_BY_HERO[heroHint];
    return undefined;
}

function resolveEffectiveAttrForPlan(cmd: CommanderMeta): AttrCode {
    if (RPG_ATTRIBUTES_GEN.enabled && rpgAlloc.primary_attr >= 0 && rpgAlloc.primary_attr <= 3) {
        return IDX_TO_ATTR_CODE[rpgAlloc.primary_attr];
    }
    return cmd.primaryAttr;
}

function adaptAllocForHeroSwitch(prevHeroNpc: string, nextHeroNpc: string): void {
    if (
        isZeroStrHero(prevHeroNpc) === isZeroStrHero(nextHeroNpc) &&
        isZeroManaHero(prevHeroNpc) === isZeroManaHero(nextHeroNpc)
    ) {
        return;
    }
    rpgAllocLocalHoldUntilMs = Date.now() + 300;
    rpgAlloc = adaptRpgAllocForHeroSwitch(rpgAlloc, prevHeroNpc, nextHeroNpc);
}

function formatRpgStatValue(key: RpgStatKey, pts: number, heroNpc: string): string {
    const zeroStr = isZeroStrHero(heroNpc);
    if (key === "str" && zeroStr) return "0";
    if (key === "str_g" && zeroStr) return "+0/级";
    if (key === "str_g" || key === "agi_g" || key === "int_g") {
        const sp = RPG_ATTRIBUTES_GEN.pool2[key];
        return `+${fmtDec2(sp.floor + pts * sp.step)}/级`;
    }
    const sp = RPG_ATTRIBUTES_GEN.pool1[key];
    const val = sp.floor + pts * sp.step;
    if (key === "atk") return `${fmtInt(val)}-${fmtInt(val + (sp.spread ?? 0))}`;
    if (key === "bat") return `${val.toFixed(2)} 秒`;
    if (key === "hp_regen" || key === "mp_regen") return `${fmtDec1(val)}/秒`;
    return fmtInt(val);
}

function computeRpgDerivedStats(alloc: RpgAllocRecord, cmd: CommanderMeta) {
    const p1 = RPG_ATTRIBUTES_GEN.pool1;
    const p2 = RPG_ATTRIBUTES_GEN.pool2;
    const zeroStr = isZeroStrHero(cmd.heroNpc);
    const zeroMana = isZeroManaHero(cmd.heroNpc);
    const baseStr = zeroStr ? 0 : p1.str.floor + alloc.str * p1.str.step;
    const baseAgi = p1.agi.floor + alloc.agi * p1.agi.step;
    const baseInt = p1.int.floor + alloc.int * p1.int.step;
    const strGain = zeroStr ? 0 : p2.str_g.floor + alloc.str_g * p2.str_g.step;
    const agiGain = p2.agi_g.floor + alloc.agi_g * p2.agi_g.step;
    const intGain = p2.int_g.floor + alloc.int_g * p2.int_g.step;
    const baseAtkMin = p1.atk.floor + alloc.atk * p1.atk.step;
    const baseAtkMax = baseAtkMin + (p1.atk.spread ?? 0);
    const baseArmor = p1.armor.floor + alloc.armor * p1.armor.step;
    const baseMs = p1.ms.floor + alloc.ms * p1.ms.step;
    const baseBat = p1.bat.floor + alloc.bat * p1.bat.step;
    const baseHp = p1.hp.floor + alloc.hp * p1.hp.step;
    const baseHpReg = p1.hp_regen.floor + alloc.hp_regen * p1.hp_regen.step;
    const baseMpReg = p1.mp_regen.floor + alloc.mp_regen * p1.mp_regen.step;
    const effPrim = alloc.primary_attr >= 0 ? alloc.primary_attr : ATTR_CODE_TO_IDX[cmd.primaryAttr];
    const ds = BALANCE_UI.combat.derivedStats;

    const atLevel = (lvl: number) => {
        const up = lvl - 1;
        const s = baseStr + up * strGain;
        const a = baseAgi + up * agiGain;
        const it = baseInt + up * intGain;
        const primBonus =
            effPrim === 0
                ? s * ds.primaryDamage
                : effPrim === 1
                  ? a * ds.primaryDamage
                  : effPrim === 2
                    ? it * ds.primaryDamage
                    : (s + a + it) * ds.universalDamage;
        return {
            str: s,
            agi: a,
            int: it,
            hp: Math.floor(baseHp + Math.floor(s + 0.015) * ds.hpPerStr + 0.5),
            mp: zeroMana ? 0 : Math.floor(ds.baseMana + Math.floor(it + 0.015) * ds.manaPerInt + 0.5),
            atkMin: Math.floor(baseAtkMin + primBonus),
            atkMax: Math.floor(baseAtkMax + primBonus),
            armor: baseArmor + a * ds.armorPerAgi,
            hpReg: baseHpReg + s * ds.hpRegenPerStr,
            mpReg: zeroMana ? 0 : baseMpReg + it * ds.manaRegenPerInt,
        };
    };

    return {
        effPrim,
        baseMs,
        baseBat,
        lvStart: atLevel(startingCommanderLevel),
        lvMax: atLevel(MAX_COMMANDER_LEVEL),
    };
}

function sendPickCommanderEvent(
    heroNpc: string,
    action: "preview" | "lock" | "repick" | "set_rpg_alloc",
    commanderUid?: string,
    includeRpgAlloc = true,
): void {
    const payload: CustomGameEventDeclarations["ot_pick_commander"] = {
        hero_npc: heroNpc,
        action,
    };
    if (commanderUid) payload.commander_uid = commanderUid;
    if (includeRpgAlloc && RPG_ATTRIBUTES_GEN.enabled) {
        payload.rpg_alloc = toRpgAllocWire(rpgAlloc);
    }
    GameEvents.SendCustomGameEventToServer("ot_pick_commander", payload);
}

function isRpgEditDisabled(): boolean {
    return !RPG_ATTRIBUTES_GEN.enabled ||
        Game.GetState() >= DOTA_GameState.DOTA_GAMERULES_STATE_PRE_GAME;
}

function resolveLockedCommanderHero(): string {
    if (localLockedHeroNpc && Date.now() < lockLocalHoldUntilMs) {
        return localLockedHeroNpc;
    }
    if (lastNetState?.commander_locked === 1) {
        const netHero = lastNetState.selected_commander_hero || lastNetState.commander_hero || "";
        if (netHero) return netHero;
    }
    if (
        Game.GetState() >= DOTA_GameState.DOTA_GAMERULES_STATE_PRE_GAME &&
        lastNetState?.commander_hero
    ) {
        return lastNetState.commander_hero;
    }
    return localLockedHeroNpc;
}

function resolveLockedCommanderUid(): string {
    if (localLockedCmdUid && Date.now() < lockLocalHoldUntilMs) {
        return localLockedCmdUid;
    }
    if (lastNetState?.commander_locked === 1) {
        if (lastNetState.selected_commander_uid && COMMANDER_BY_UID[lastNetState.selected_commander_uid]) {
            return lastNetState.selected_commander_uid;
        }
        const netHero = lastNetState.selected_commander_hero || lastNetState.commander_hero || "";
        if (netHero && COMMANDER_BY_HERO[netHero]) return COMMANDER_BY_HERO[netHero].uid;
    }
    if (
        Game.GetState() >= DOTA_GameState.DOTA_GAMERULES_STATE_PRE_GAME &&
        lastNetState?.commander_hero
    ) {
        return lastNetState.selected_commander_uid || COMMANDER_BY_HERO[lastNetState.commander_hero]?.uid || "";
    }
    return localLockedCmdUid || (localLockedHeroNpc ? (COMMANDER_BY_HERO[localLockedHeroNpc]?.uid || "") : "");
}

function isCommanderLockedNow(): boolean {
    if (lastNetState?.commander_locked === 1) return true;
    if (
        Game.GetState() >= DOTA_GameState.DOTA_GAMERULES_STATE_PRE_GAME &&
        !!lastNetState?.commander_hero
    ) {
        return true;
    }
    return !!localLockedHeroNpc || !!localLockedCmdUid;
}

/** Commander bound to `#OtCsPlan`: locked commander while locked, otherwise the active preview. */
function resolvePlanCommanderMeta(): CommanderMeta | undefined {
    if (isCommanderLockedNow()) {
        const lockedMeta = resolveCommanderMeta(resolveLockedCommanderUid(), resolveLockedCommanderHero());
        if (lockedMeta) return lockedMeta;
    }
    return resolveCommanderMeta(previewCmdUid, previewHeroNpc) || COMMANDERS[0];
}

function previewHoveredHeroInInspector(cmd: CommanderMeta): void {
    hoveredCmdUid = cmd.uid;
    renderInspector(cmd);
}

function restorePinnedHeroInInspector(): void {
    if (!hoveredCmdUid) return;
    hoveredCmdUid = "";
    renderInspector();
}

function ensureStaticCatalogBound(): void {
    if (catalogBound) return;
    if (COMMANDERS.length === 0) return;
    catalogBound = true;

    for (let a = 0; a < ATTR_ORDER.length; a++) {
        heroesByAttrIdx[a] = [];
        attrMeleeCounts[a] = 0;
    }
    totalMeleeCount = 0;
    totalRangedCount = 0;

    for (let i = 0; i < COMMANDERS.length; i++) {
        const cmd = COMMANDERS[i];
        const aIdx = ATTR_CODE_TO_IDX[cmd.primaryAttr] ?? 3;
        heroesByAttrIdx[aIdx].push(cmd);
        if (cmd.isMelee) {
            attrMeleeCounts[aIdx] += 1;
            totalMeleeCount += 1;
        } else {
            totalRangedCount += 1;
        }
    }

    setText(CS.rosterBadgeLbl, `${COMMANDERS.length} 位主帅`);

    for (let a = 0; a < ATTR_ORDER.length; a++) {
        const attrCode = ATTR_ORDER[a];
        const slab = CS.attrSlabs[a];
        const list = heroesByAttrIdx[a];
        list.sort((x, y) => {
            if (x.heroNpc !== y.heroNpc) return x.heroNpc < y.heroNpc ? -1 : 1;
            return x.uid < y.uid ? -1 : x.uid > y.uid ? 1 : 0;
        });
        if (list.length > HERO_SLOTS_PER_ATTR) {
            list.length = HERO_SLOTS_PER_ATTR;
        }

        const meleeCnt = attrMeleeCounts[a];
        const rangedCnt = Math.max(0, list.length - meleeCnt);
        setImg(slab.icon, ATTR_ICON_URI[attrCode]);
        setText(slab.name, ATTR_FULL_CN[attrCode]);
        setText(slab.sub, `近战 ${meleeCnt} · 远程 ${rangedCnt}`);
        setText(slab.count, String(list.length));

        slab.head?.SetPanelEvent("onactivate", () => {
            attrFilter = attrFilter === attrCode ? "ALL_FILTER" : attrCode;
            Game.EmitSound("ui_generic_button_click");
            syncGridHighlights();
        });
        bindTooltipTitle(slab.head, () => [
            `${ATTR_FULL_CN[attrCode]}主帅 · ${list.length} 位英雄`,
            `近战 ${meleeCnt} 位 · 远程 ${rangedCnt} 位。<br>点击面板标题可快速筛选或取消筛选${ATTR_FULL_CN[attrCode]}主帅。`,
        ]);

        for (let s = 0; s < HERO_SLOTS_PER_ATTR; s++) {
            const tile = slab.tiles[s];
            const cmd = list[s];
            if (!cmd) {
                show(tile.btn, false);
                continue;
            }
            searchIndex[cmd.uid] = [
                cmd.heroNameZh,
                cmd.heroNpc.slice(14).replace(/_/g, " "),
                ATTR_FULL_CN[cmd.primaryAttr],
                ATTR_SHORT_CN[cmd.primaryAttr],
                cmd.primaryAttr,
                cmd.specialtyNameZh,
                cmd.specialtyShortZh,
                cmd.specialtyDescZh,
                cmd.isMelee ? "近战 melee" : "远程 ranged",
                cmd.uid,
            ].join(" ").toLowerCase();
            show(tile.btn, true);
            setHero(tile.img, cmd.heroNpc);
            show(tile.img, true);
            applyAttrClassGroup(tile.attrBar, cmd.primaryAttr);
            show(tile.attrBar, false);

            tile.btn?.SetPanelEvent("onactivate", () => onSelectHeroTile(cmd.uid, true));
            tile.btn?.SetPanelEvent("onmouseover", () => previewHoveredHeroInInspector(cmd));
            tile.btn?.SetPanelEvent("onmouseout", restorePinnedHeroInInspector);
        }
    }

    if (!previewHeroNpc && COMMANDERS.length > 0) {
        const netUid = lastNetState?.selected_commander_uid || "";
        const netHero = lastNetState?.selected_commander_hero || lastNetState?.commander_hero || "";
        const initialCmd =
            (netUid && COMMANDER_BY_UID[netUid]) ||
            (netHero && COMMANDER_BY_HERO[netHero]) ||
            heroesByAttrIdx[0][0] ||
            COMMANDERS[0];
        previewCmdUid = initialCmd.uid;
        previewHeroNpc = initialCmd.heroNpc;
        rpgAlloc = lastNetState?.selected_rpg_alloc
            ? sanitizeRpgAlloc(lastNetState.selected_rpg_alloc, initialCmd.heroNpc)
            : getDefaultRpgAlloc(initialCmd.heroNpc);
        if (lastNetState) {
            bootstrapPreviewSent = true;
            if (!lastNetState.selected_commander_hero && !lastNetState.commander_hero) {
                sendPickCommanderEvent(initialCmd.heroNpc, "preview", initialCmd.uid, false);
            }
        }
    }
}

function syncGridHighlights(): void {
    const lockedUid = resolveLockedCommanderUid();
    const previewMeta = resolveCommanderMeta(previewCmdUid, previewHeroNpc);
    const filterOn = attrFilter !== "ALL_FILTER" || rangeFilter !== "ALL_RANGE" || query !== "";
    matched = [];

    for (let a = 0; a < ATTR_ORDER.length; a++) {
        const attrCode = ATTR_ORDER[a];
        const slab = CS.attrSlabs[a];
        const list = heroesByAttrIdx[a];
        const before = matched.length;

        const slabFilteredOut = attrFilter !== "ALL_FILTER" && attrFilter !== attrCode;
        const slabFilteredActive = attrFilter === attrCode;
        cls(slab.box, "AttrFilteredOut", slabFilteredOut);
        cls(slab.box, "AttrFilteredActive", slabFilteredActive);

        for (let s = 0; s < list.length; s++) {
            const cmd = list[s];
            const tile = slab.tiles[s];
            const isSel = previewMeta ? cmd.uid === previewMeta.uid : cmd.heroNpc === previewHeroNpc;
            const isLocked = !!lockedUid && cmd.uid === lockedUid;
            const matchesAttr = attrFilter === "ALL_FILTER" || cmd.primaryAttr === attrFilter;
            const matchesRange =
                rangeFilter === "ALL_RANGE" || (rangeFilter === "MELEE" ? cmd.isMelee : !cmd.isMelee);
            const matchesQuery = !query || searchIndex[cmd.uid].includes(query);
            const matchesFilter = matchesAttr && matchesRange && matchesQuery;
            if (matchesFilter) matched.push(cmd);
            const dimmed = filterOn && !matchesFilter;

            cls(tile.btn, "PreviewSelected", isSel);
            cls(tile.btn, "LockedHero", isLocked);
            cls(tile.btn, "DimmedAttr", dimmed && !isSel && !isLocked);
            show(tile.attrBar, filterOn && matchesFilter && !isLocked);
            show(tile.lock, isLocked);
        }
        const slabMatched = matched.length - before;
        setText(slab.count, filterOn ? `${slabMatched}/${list.length}` : String(list.length));
    }

    const noMatches = matched.length === 0;
    setText(CS.matches, noMatches ? "无匹配" : `${matched.length} 位`);
    cls(CS.matches, "Empty", noMatches);
    cls(CS.randomBtn, "Disabled", noMatches);
    show(CS.clear, filterOn);

    const planMeta = resolvePlanCommanderMeta();
    if (planMeta) renderPlan(planMeta, isCommanderLockedNow() && lockedUid === planMeta.uid);

    cls(CS.attrBtns.ALL_FILTER, "Active", attrFilter === "ALL_FILTER" && rangeFilter === "ALL_RANGE");
    for (let i = 0; i < ATTR_ORDER.length; i++) {
        const ak = ATTR_ORDER[i];
        cls(CS.attrBtns[ak], "Active", attrFilter === ak);
    }
    cls(CS.rangeBtns.MELEE, "Active", rangeFilter === "MELEE");
    cls(CS.rangeBtns.RANGED, "Active", rangeFilter === "RANGED");
}

function renderPlan(cmd: CommanderMeta, locked: boolean): void {
    const editDisabled = isRpgEditDisabled();
    const effAttr = resolveEffectiveAttrForPlan(cmd);
    applyAttrClassGroup(CS.plan, effAttr);
    cls(CS.plan, "RpgLocked", editDisabled);
    setHero(CS.pinnedHero, cmd.heroNpc);
    setText(
        CS.pinnedTag,
        `${locked ? "已锁定" : "已选主帅"} · ${ATTR_FULL_CN[effAttr]} · ${cmd.isMelee ? "近战" : "远程"}`,
    );
    setText(CS.pinnedName, formatCommanderUidName(cmd));
    setText(CS.pinnedSkill, cmd.specialtyNameZh || `${ATTR_FULL_CN[cmd.primaryAttr]}主帅`);

    const pinnedSpec = getCommanderSpecialtyShort(cmd);
    show(CS.pinnedSpecBox, pinnedSpec.length > 0);
    setText(CS.pinnedSpecLbl, pinnedSpec);

    const enabled = RPG_ATTRIBUTES_GEN.enabled;
    show(CS.rpgMidCol, enabled);
    show(CS.rpgRightCol, enabled);
    show(CS.rpgPrimWrap, enabled);
    if (!enabled) {
        show(CS.rpgHeroNotice, false);
        return;
    }

    const zeroStr = isZeroStrHero(cmd.heroNpc);
    const zeroMana = isZeroManaHero(cmd.heroNpc);
    show(CS.rpgHeroNotice, zeroStr || zeroMana);
    cls(CS.rpgHeroNotice, "WarnZeroMana", zeroMana && !zeroStr);
    if (zeroStr) {
        setText(CS.rpgHeroNoticeLbl, `零力量 · +${RPG_ATTRIBUTES_GEN.medusaPool1BonusPts} 基础点`);
    } else if (zeroMana) {
        setText(CS.rpgHeroNoticeLbl, "血之狂暴 · 固定 0 法力");
    }

    const nativePrimIdx = ATTR_CODE_TO_IDX[cmd.primaryAttr];
    const effPrimIdx = rpgAlloc.primary_attr >= 0 ? rpgAlloc.primary_attr : nativePrimIdx;
    setText(
        CS.rpgPrimHint,
        editDisabled
            ? "已锁定"
            : rpgAlloc.primary_attr >= 0 && rpgAlloc.primary_attr !== nativePrimIdx
              ? "已改主属性"
              : "0 点自由切换",
    );
    for (let i = 0; i < 4; i++) {
        const btn = CS.rpgPrimBtns[i];
        const primBlocked = zeroStr && i === 0;
        cls(btn, "Active", effPrimIdx === i);
        cls(btn, "Disabled", editDisabled || primBlocked);
        if (btn) btn.enabled = !editDisabled && !primBlocked;
    }

    const p1Max = getPool1Budget(cmd.heroNpc);
    const p1Rem = Math.max(0, p1Max - sumRpgPool1(rpgAlloc));
    setText(CS.rpgPool1Rem, `基础点 剩余 ${p1Rem} / ${p1Max}`);
    cls(CS.rpgPool1Rem, "HasRem", p1Rem > 0);

    const p2Max = getPool2Budget();
    const p2Rem = Math.max(0, p2Max - sumRpgPool2(rpgAlloc));
    setText(CS.rpgPool2Rem, `成长点 剩余 ${p2Rem} / ${p2Max}`);
    cls(CS.rpgPool2Rem, "HasRem", p2Rem > 0);

    for (let i = 0; i < RPG_POOL1_KEYS.length; i++) {
        const key = RPG_POOL1_KEYS[i];
        const ui = CS.rpgStats[key];
        const spec = RPG_ATTRIBUTES_GEN.pool1[key];
        const pts = rpgAlloc[key];
        const rowZeroLocked = (key === "str" && zeroStr) || (key === "mp_regen" && zeroMana);
        const canDec = !editDisabled && !rowZeroLocked && pts > 0;
        const canInc = !editDisabled && !rowZeroLocked && pts < spec.maxPoints && p1Rem > 0;
        setText(ui.val, formatRpgStatValue(key, pts, cmd.heroNpc));
        cls(ui.row, "ZeroLocked", rowZeroLocked);
        cls(ui.row, "Invested", !rowZeroLocked && pts > 0);
        cls(ui.row, "AtCap", !rowZeroLocked && pts >= spec.maxPoints);
        cls(ui.dec, "Disabled", !canDec);
        cls(ui.inc, "Disabled", !canInc);
        if (ui.dec) ui.dec.enabled = canDec;
        if (ui.inc) ui.inc.enabled = canInc;
    }

    for (let i = 0; i < RPG_POOL2_KEYS.length; i++) {
        const key = RPG_POOL2_KEYS[i];
        const ui = CS.rpgStats[key];
        const spec = RPG_ATTRIBUTES_GEN.pool2[key];
        const pts = rpgAlloc[key];
        const rowZeroLocked = key === "str_g" && zeroStr;
        const canDec = !editDisabled && !rowZeroLocked && pts > 0;
        const canInc = !editDisabled && !rowZeroLocked && pts < spec.maxPoints && p2Rem > 0;
        setText(ui.val, formatRpgStatValue(key, pts, cmd.heroNpc));
        cls(ui.row, "ZeroLocked", rowZeroLocked);
        cls(ui.row, "Invested", !rowZeroLocked && pts > 0);
        cls(ui.row, "AtCap", !rowZeroLocked && pts >= spec.maxPoints);
        cls(ui.dec, "Disabled", !canDec);
        cls(ui.inc, "Disabled", !canInc);
        if (ui.dec) ui.dec.enabled = canDec;
        if (ui.inc) ui.inc.enabled = canInc;
    }

    const derived = computeRpgDerivedStats(rpgAlloc, cmd);
    setText(
        CS.rpgPrevLv2,
        `${startingCommanderLevel} 级 · 生命 ${derived.lvStart.hp} · 法力 ${derived.lvStart.mp} · 攻击 ${derived.lvStart.atkMin}-${derived.lvStart.atkMax} · 护甲 ${fmtDec1(derived.lvStart.armor)}`,
    );
    setText(
        CS.rpgPrevLv30,
        `${MAX_COMMANDER_LEVEL} 级 · 力 ${fmtDec2(derived.lvMax.str)} · 敏 ${fmtDec2(derived.lvMax.agi)} · 智 ${fmtDec2(derived.lvMax.int)}`,
    );

    const presets = RPG_ATTRIBUTES_GEN.presets;
    for (let i = 0; i < RPG_PRESET_SLOTS; i++) {
        const slot = CS.rpgPresets[i];
        const preset = presets[i];
        show(slot.btn, !!preset);
        if (!preset || !slot.btn) continue;
        setText(slot.lbl, preset.name);
        const adapted = adaptRpgPresetForHero(preset, cmd.heroNpc);
        const effPresetPrim = adapted.primary_attr >= 0 ? adapted.primary_attr : nativePrimIdx;
        const matchesPreset = preset.id !== "reset" &&
            effPresetPrim === effPrimIdx &&
            isSameRpgPoints(rpgAlloc, adapted);
        cls(slot.btn, "Active", matchesPreset);
        cls(slot.btn, "Disabled", editDisabled);
        slot.btn.enabled = !editDisabled;
    }
}

function renderInspector(overrideCmd?: CommanderMeta): void {
    const cmd: CommanderMeta | undefined =
        overrideCmd ||
        (hoveredCmdUid ? COMMANDER_BY_UID[hoveredCmdUid] : undefined) ||
        resolveCommanderMeta(previewCmdUid, previewHeroNpc) ||
        COMMANDERS[0];
    if (!cmd) return;

    const planCmd = resolvePlanCommanderMeta();
    const isPlanHero = !!planCmd && cmd.uid === planCmd.uid;
    const effInspAttr: AttrCode =
        isPlanHero && RPG_ATTRIBUTES_GEN.enabled && rpgAlloc.primary_attr >= 0 && rpgAlloc.primary_attr <= 3
            ? IDX_TO_ATTR_CODE[rpgAlloc.primary_attr]
            : cmd.primaryAttr;

    applyAttrClassGroup(CS.inspector, effInspAttr);
    const inspecting = cmd.uid !== previewCmdUid;
    setText(CS.mode, inspecting ? "悬停预览" : "当前选择");
    setText(CS.modeHint, inspecting ? "点击头像更换主帅" : "悬停技能查看详情");
    cls(CS.inspector, "Browsing", inspecting);
    setHeroShowcase(cmd.heroNpc);
    setImg(CS.inspWatermark, ATTR_ICON_URI[effInspAttr]);

    setImg(CS.inspAttrIcon, ATTR_ICON_URI[effInspAttr]);
    setText(CS.inspAttrTag, ATTR_FULL_CN[effInspAttr]);
    applyAttrClassGroup(CS.inspAttrChip, effInspAttr);
    setRangeChipVisual(CS.inspRangeIcon, cmd.isMelee);
    setText(CS.inspRangeTag, cmd.isMelee ? "近战" : "远程");

    setText(CS.inspHeroName, formatCommanderUidName(cmd));
    setText(
        CS.inspHeroTitle,
        cmd.specialtyNameZh ? cmd.specialtyNameZh : `${ATTR_FULL_CN[cmd.primaryAttr]}主帅`,
    );
    setText(CS.inspSkinLbl, formatSkinShortBadge(cmd.skinsetZh));

    const shortSpec = getCommanderSpecialtyShort(cmd);
    show(CS.inspSpecBox, shortSpec.length > 0);
    setText(CS.inspSpecLbl, shortSpec);

    let birthCount = 0;
    for (let i = 0; i < BIRTH_ABIL_SLOTS; i++) {
        const slot = CS.inspAbils[i];
        const abName = resolveRuntimeBirthAb(cmd.birthAbilities[i] || "");
        inspAbilNames[i] = abName;
        if (abName) birthCount += 1;
        setAbilSlot(slot.wrap, slot.img, slot.fb, abName);
    }
    setText(CS.inspAbilCount, birthCount > 0 ? `${birthCount} 项` : "");

    const kit = parseCommanderKitDetail(cmd);
    setText(CS.inspKitHeading, "初始配置与特长");
    setText(CS.inspKitMetaTag, `${ATTR_FULL_CN[effInspAttr]} · ${cmd.isMelee ? "近战" : "远程"}`);
    show(CS.inspKitInnateRow, kit.innate !== "");
    setText(CS.inspKitInnateVal, kit.innate);
    show(CS.inspKitGrantRow, kit.grants !== "");
    setText(CS.inspKitGrantVal, kit.grants);
    show(CS.inspKitActiveRow, kit.active !== "");
    setText(CS.inspKitActiveVal, kit.active);
    show(CS.inspKitFallback, kit.fallback !== "");
    setText(CS.inspKitFallback, kit.fallback);

    syncActionFooter();
}

function syncActionFooter(): void {
    const state = Game.GetState();
    const isHeroSel = state === DOTA_GameState.DOTA_GAMERULES_STATE_HERO_SELECTION;
    const lockedHero = resolveLockedCommanderHero();
    const lockedUid = resolveLockedCommanderUid();
    const isLocked = isCommanderLockedNow();
    const previewMeta = resolveCommanderMeta(previewCmdUid, previewHeroNpc);
    const lockedMeta = resolveCommanderMeta(lockedUid, lockedHero);
    const previewName = formatCommanderUidName(previewMeta, "主帅");

    if (isHeroSel && isLocked) {
        const wantRepick =
            !!previewMeta && (lockedUid ? previewMeta.uid !== lockedUid : previewMeta.heroNpc !== lockedHero);
        const lockedName = formatCommanderUidName(lockedMeta, "主帅");
        setText(CS.lockBtnLbl, wantRepick ? `改选：${previewName}` : `已锁定 ${lockedName}`);
        cls(CS.lockBtn, "RepickReady", wantRepick);
        cls(CS.lockBtn, "Disabled", !wantRepick);
        setText(
            CS.hintLbl,
            wantRepick ? `已锁定 [${lockedName}] · 可点击改选` : `已锁定 [${lockedName}] · 正在进入对局`,
        );
        return;
    }

    setText(CS.lockBtnLbl, `${previewName} 出战`);
    cls(CS.lockBtn, "RepickReady", false);
    cls(CS.lockBtn, "Disabled", !previewHeroNpc);
    const planCmd = resolvePlanCommanderMeta();
    const unspentP1 = RPG_ATTRIBUTES_GEN.enabled && planCmd ? Math.max(0, getPool1Budget(planCmd.heroNpc) - sumRpgPool1(rpgAlloc)) : 0;
    const unspentP2 = RPG_ATTRIBUTES_GEN.enabled && planCmd ? Math.max(0, getPool2Budget() - sumRpgPool2(rpgAlloc)) : 0;
    setText(
        CS.hintLbl,
        !RPG_ATTRIBUTES_GEN.enabled
            ? "确认主帅后即可出战"
            : unspentP1 > 0 || unspentP2 > 0
              ? `尚有未分配点数（基础 ${unspentP1} · 成长 ${unspentP2}），确认出战后锁定`
              : "下方可自由分配主帅初始属性与成长，确认出战后生效",
    );
}

function renderAll(): void {
    ensureStaticCatalogBound();
    syncGridHighlights();
    renderInspector();
}

function commitRpgAllocEdit(): void {
    const cmd = resolvePlanCommanderMeta();
    if (!cmd) return;
    rpgAllocLocalHoldUntilMs = Date.now() + 300;
    Game.EmitSound("ui_generic_button_click");
    sendPickCommanderEvent(cmd.heroNpc, "set_rpg_alloc", cmd.uid);
    renderPlan(cmd, isCommanderLockedNow() && resolveLockedCommanderUid() === cmd.uid);
    syncActionFooter();
    refreshActiveHover();
}

function adjustRpgStat(key: RpgStatKey, delta: -1 | 1): void {
    if (isRpgEditDisabled()) return;
    const cmd = resolvePlanCommanderMeta();
    if (!cmd) return;
    const zeroStr = isZeroStrHero(cmd.heroNpc);
    const zeroMana = isZeroManaHero(cmd.heroNpc);
    if ((zeroStr && (key === "str" || key === "str_g")) || (zeroMana && key === "mp_regen")) return;
    const isPool2 = key === "str_g" || key === "agi_g" || key === "int_g";
    const spec = isPool2 ? RPG_ATTRIBUTES_GEN.pool2[key] : RPG_ATTRIBUTES_GEN.pool1[key];
    const cur = rpgAlloc[key];
    const next = cur + delta;
    if (next < 0 || next > spec.maxPoints) {
        Game.EmitSound("ui_rollover_micro");
        return;
    }
    if (delta > 0) {
        const rem = isPool2
            ? getPool2Budget() - sumRpgPool2(rpgAlloc)
            : getPool1Budget(cmd.heroNpc) - sumRpgPool1(rpgAlloc);
        if (rem <= 0) {
            Game.EmitSound("ui_rollover_micro");
            return;
        }
    }
    rpgAlloc[key] = next;
    commitRpgAllocEdit();
}

function selectRpgPrimaryAttr(idx: 0 | 1 | 2 | 3): void {
    if (isRpgEditDisabled()) return;
    const cmd = resolvePlanCommanderMeta();
    if (!cmd) return;
    if (isZeroStrHero(cmd.heroNpc) && idx === 0) {
        Game.EmitSound("ui_rollover_micro");
        return;
    }
    const nativeIdx = ATTR_CODE_TO_IDX[cmd.primaryAttr];
    const nextVal: -1 | 0 | 1 | 2 | 3 = idx === nativeIdx ? -1 : idx;
    if (rpgAlloc.primary_attr === nextVal) return;
    rpgAlloc.primary_attr = nextVal;
    commitRpgAllocEdit();
    renderInspector();
}

function applyRpgPreset(presetIdx: number): void {
    if (isRpgEditDisabled()) return;
    const preset = RPG_ATTRIBUTES_GEN.presets[presetIdx];
    const cmd = resolvePlanCommanderMeta();
    if (!preset || !cmd) return;
    rpgAlloc = adaptRpgPresetForHero(preset, cmd.heroNpc);
    commitRpgAllocEdit();
    renderInspector();
}

function onSelectHeroTile(cmdKey: string, fromUserClick: boolean): void {
    const meta = COMMANDER_BY_UID[cmdKey] || COMMANDER_BY_HERO[cmdKey];
    if (!meta) return;
    const prevHero = previewHeroNpc;
    const locked = isCommanderLockedNow();
    userPickedPreview = true;
    if (fromUserClick) {
        Game.EmitSound("ui_generic_button_click");
    }
    hoveredCmdUid = "";
    previewCmdUid = meta.uid;
    previewHeroNpc = meta.heroNpc;
    if (!locked) {
        adaptAllocForHeroSwitch(prevHero, meta.heroNpc);
    }
    sendPickCommanderEvent(meta.heroNpc, "preview", meta.uid, !locked);
    syncGridHighlights();
    renderInspector();
}

function triggerRandomCommander(): void {
    ensureStaticCatalogBound();
    if (COMMANDERS.length === 0) return;
    if (matched.length === 0) return;
    const pool = matched;
    let picked = pool[Math.floor(Math.random() * pool.length)];
    if (pool.length > 1 && picked.uid === previewCmdUid) {
        const altPool = pool.filter((c) => c.uid !== previewCmdUid);
        if (altPool.length > 0) {
            picked = altPool[Math.floor(Math.random() * altPool.length)];
        }
    }
    const altPreview = GameUI.IsAltDown();
    const state = Game.GetState();
    if (!altPreview && state >= DOTA_GameState.DOTA_GAMERULES_STATE_PRE_GAME) return;

    const locked = isCommanderLockedNow();
    const prevPlanHero = locked ? resolveLockedCommanderHero() : previewHeroNpc;
    userPickedPreview = true;
    hoveredCmdUid = "";
    previewCmdUid = picked.uid;
    previewHeroNpc = picked.heroNpc;

    if (altPreview) {
        if (!locked) {
            adaptAllocForHeroSwitch(prevPlanHero, picked.heroNpc);
        }
        Game.EmitSound("ui_select_arrow");
        sendPickCommanderEvent(picked.heroNpc, "preview", picked.uid, !locked);
    } else {
        const act: "lock" | "repick" =
            state === DOTA_GameState.DOTA_GAMERULES_STATE_HERO_SELECTION && !locked
                ? "lock"
                : "repick";
        adaptAllocForHeroSwitch(prevPlanHero, picked.heroNpc);
        localLockedCmdUid = picked.uid;
        localLockedHeroNpc = picked.heroNpc;
        lockLocalHoldUntilMs = Date.now() + 300;
        Game.EmitSound("HeroPicker.Selected");
        sendPickCommanderEvent(picked.heroNpc, act, picked.uid);
    }
    syncGridHighlights();
    renderInspector();
}

function triggerLockOrRepick(): void {
    ensureStaticCatalogBound();
    const previewMeta = resolveCommanderMeta(previewCmdUid, previewHeroNpc);
    if (!previewMeta) return;
    const state = Game.GetState();
    if (state >= DOTA_GameState.DOTA_GAMERULES_STATE_PRE_GAME) return;
    const isHeroSel = state === DOTA_GameState.DOTA_GAMERULES_STATE_HERO_SELECTION;
    const lockedHero = resolveLockedCommanderHero();
    const lockedUid = resolveLockedCommanderUid();
    const alreadyLocked = isCommanderLockedNow();

    if (isHeroSel && !alreadyLocked) {
        localLockedCmdUid = previewMeta.uid;
        localLockedHeroNpc = previewMeta.heroNpc;
        lockLocalHoldUntilMs = Date.now() + 300;
        Game.EmitSound("HeroPicker.Selected");
        sendPickCommanderEvent(previewMeta.heroNpc, "lock", previewMeta.uid);
        syncGridHighlights();
        syncActionFooter();
        return;
    }

    if (lockedUid ? previewMeta.uid === lockedUid : previewMeta.heroNpc === lockedHero) {
        Game.EmitSound("ui_rollover_micro");
        return;
    }

    adaptAllocForHeroSwitch(lockedHero, previewMeta.heroNpc);
    localLockedCmdUid = previewMeta.uid;
    localLockedHeroNpc = previewMeta.heroNpc;
    lockLocalHoldUntilMs = Date.now() + 300;
    Game.EmitSound("HeroPicker.Selected");
    sendPickCommanderEvent(previewMeta.heroNpc, "repick", previewMeta.uid);

    syncGridHighlights();
    syncActionFooter();
}

function setScreenActive(active: boolean): void {
    if (screenCurrentlyShown === active) return;
    screenCurrentlyShown = active;
    uiCfg.otOnCommanderPickerStateChanged?.(active);

    show(csRoot, active);
    show(CS.shell, active);
    csRoot.hittest = false;
    if (CS.shell) {
        CS.shell.hittest = active;
    }

    if (!active) {
        hoveredCmdUid = "";
        hideAbilityAndTitleTooltips(csRoot);
        stopAndClearHeroMovie();
    } else {
        renderAll();
        if (CS.shell) CS.shell.SetFocus();
    }
}

bindStatLegendTooltip(CS.legendPill);

bindTooltipTitle(CS.rosterBadge, () => [
    `幽冥酒馆 · ${COMMANDERS.length} 位主帅`,
    `力量 ${heroesByAttrIdx[0].length} · 敏捷 ${heroesByAttrIdx[1].length} · 智力 ${heroesByAttrIdx[2].length} · 全才 ${heroesByAttrIdx[3].length}<br>近战 ${totalMeleeCount} 位 · 远程 ${totalRangedCount} 位，支持按属性、攻距或关键词快速筛选。`,
]);

for (const fk of ["ALL_FILTER", "STR", "AGI", "INT", "ALL"] as AttrFilterCode[]) {
    const btn = CS.attrBtns[fk];
    btn?.SetPanelEvent("onactivate", () => {
        if (fk === "ALL_FILTER") {
            attrFilter = "ALL_FILTER";
            rangeFilter = "ALL_RANGE";
        } else {
            attrFilter = attrFilter === fk ? "ALL_FILTER" : fk;
        }
        Game.EmitSound("ui_generic_button_click");
        syncGridHighlights();
    });
    bindTooltipTitle(btn, () => {
        if (fk === "ALL_FILTER") {
            return ["全部主帅", `显示全部 ${COMMANDERS.length} 位主帅（清除属性与攻距筛选）。`];
        }
        const cnt = heroesByAttrIdx[ATTR_CODE_TO_IDX[fk]].length;
        return [`${ATTR_FULL_CN[fk]}筛选`, `只高亮${ATTR_FULL_CN[fk]}主帅（${cnt} 位），再次点击取消筛选。`];
    });
}

for (const rk of ["MELEE", "RANGED"] as const) {
    const btn = CS.rangeBtns[rk];
    btn?.SetPanelEvent("onactivate", () => {
        rangeFilter = rangeFilter === rk ? "ALL_RANGE" : rk;
        Game.EmitSound("ui_generic_button_click");
        syncGridHighlights();
    });
    bindTooltipTitle(btn, () =>
        rk === "MELEE"
            ? ["近战筛选", `只高亮近战主帅（${totalMeleeCount} 位），可与属性筛选组合使用，并限定随机出战范围。`]
            : ["远程筛选", `只高亮远程主帅（${totalRangedCount} 位），可与属性筛选组合使用，并限定随机出战范围。`],
    );
}

CS.query?.SetPanelEvent("ontextentrychange", () => {
    query = (CS.query?.text ?? "").trim().toLowerCase();
    syncGridHighlights();
});
CS.query?.SetPanelEvent("ontextentrysubmit", () => {
    if (matched.length === 1) onSelectHeroTile(matched[0].uid, true);
    CS.shell?.SetFocus();
});
CS.clear?.SetPanelEvent("onactivate", () => {
    attrFilter = "ALL_FILTER";
    rangeFilter = "ALL_RANGE";
    query = "";
    if (CS.query) CS.query.text = "";
    syncGridHighlights();
    CS.shell?.SetFocus();
});

CS.randomBtn?.SetPanelEvent("onactivate", triggerRandomCommander);
CS.lockBtn?.SetPanelEvent("onactivate", triggerLockOrRepick);

bindTooltipTitle(CS.randomBtn, () => [
    "随机选帅",
    `从当前匹配的 ${matched.length} 位主帅中随机锁定一位出战。按住 Alt 点击仅预览。`,
]);

for (let i = 0; i < 4; i++) {
    const idx = i as 0 | 1 | 2 | 3;
    const btn = CS.rpgPrimBtns[idx];
    btn?.SetPanelEvent("onactivate", () => selectRpgPrimaryAttr(idx));
    bindTooltipTitle(btn, () => {
        const cmd = resolvePlanCommanderMeta();
        const isNative = cmd ? ATTR_CODE_TO_IDX[cmd.primaryAttr] === idx : false;
        const atkNote = idx === 3
            ? `全才主帅每点力量、敏捷、智力各提供 ${fmtDec2(DERIVED_STATS.universalDamage)} 攻击力，且三属性均衡参与技强/器威转化。`
            : `${PRIM_ATTR_NAMES_ZH[idx]}主帅每点${PRIM_ATTR_NAMES_ZH[idx]}提供 ${fmtDec2(DERIVED_STATS.primaryDamage)} 攻击力，并按主属性权重参与技强/器威转化。`;
        return [
            `主属性 · ${PRIM_ATTR_NAMES_ZH[idx]}${isNative ? "（英雄原生）" : ""}`,
            `0 点自由切换，不消耗属性点。<br>${atkNote}`,
        ];
    });
}

bindTooltipTitle(CS.rpgHeroNotice, () => {
    const cmd = resolvePlanCommanderMeta();
    if (!cmd) return null;
    if (isZeroStrHero(cmd.heroNpc)) {
        return [
            "美杜莎 · 零力量机制",
            `初始力量与力量成长固定为 0，额外返还 ${RPG_ATTRIBUTES_GEN.medusaPool1BonusPts} 点基础分配点（共 ${getPool1Budget(cmd.heroNpc)} 点）。`,
        ];
    }
    if (isZeroManaHero(cmd.heroNpc)) {
        return [
            "哈斯卡 · 血之狂暴（零法力）",
            "法力上限固定为 0，法力恢复不产生法力收益；智力仍提供魔抗与技强/器威转化。",
        ];
    }
    return null;
});

for (let i = 0; i < RPG_ALL_STAT_KEYS.length; i++) {
    const key = RPG_ALL_STAT_KEYS[i];
    const ui = CS.rpgStats[key];
    ui.dec?.SetPanelEvent("onactivate", () => adjustRpgStat(key, -1));
    ui.inc?.SetPanelEvent("onactivate", () => adjustRpgStat(key, 1));
    bindTooltipTitle(ui.row, () => {
        const cmd = resolvePlanCommanderMeta();
        if (!cmd) return null;
        const meta = RPG_STAT_META[key];
        const zeroStr = isZeroStrHero(cmd.heroNpc);
        const isPool2 = key === "str_g" || key === "agi_g" || key === "int_g";
        const spec = isPool2 ? RPG_ATTRIBUTES_GEN.pool2[key] : RPG_ATTRIBUTES_GEN.pool1[key];
        const pts = rpgAlloc[key];
        if (zeroStr && (key === "str" || key === "str_g")) {
            return [
                `${meta.name} · 固定为 0`,
                `美杜莎无法分配力量与力量成长，对应点数已返还至基础点池（+${RPG_ATTRIBUTES_GEN.medusaPool1BonusPts} 点）。`,
            ];
        }
        if (isZeroManaHero(cmd.heroNpc) && key === "mp_regen") {
            return [
                `${meta.name} · 固定为 0`,
                "哈斯卡无法力，无法分配基础法力恢复，点数可自由分配至其他基础属性。",
            ];
        }
        const stepTxt = key === "bat"
            ? `${spec.step.toFixed(2)} 秒/点`
            : isPool2
              ? `+${fmtDec2(spec.step)}/级/点`
              : key === "hp_regen" || key === "mp_regen"
                ? `+${fmtDec1(spec.step)}/秒/点`
                : `+${fmtInt(spec.step)}/点`;
        const minTxt = formatRpgStatValue(key, 0, cmd.heroNpc);
        const maxTxt = formatRpgStatValue(key, spec.maxPoints, cmd.heroNpc);
        return [
            `${meta.name} · 当前 ${formatRpgStatValue(key, pts, cmd.heroNpc)}（${pts}/${spec.maxPoints} 点）`,
            `${meta.desc}<br>每点 ${stepTxt} · 范围 ${minTxt} → ${maxTxt}`,
        ];
    });
}

bindTooltipTitle(CS.rpgPreviewBox, () => {
    const cmd = resolvePlanCommanderMeta();
    if (!cmd) return null;
    const d = computeRpgDerivedStats(rpgAlloc, cmd);
    const primName = PRIM_ATTR_NAMES_ZH[d.effPrim] || "全才";
    return [
        `${formatCommanderUidName(cmd)} · ${primName}主帅属性预览`,
        `${startingCommanderLevel} 级入场：生命 ${d.lvStart.hp} · 法力 ${d.lvStart.mp} · 攻击 ${d.lvStart.atkMin}-${d.lvStart.atkMax} · 护甲 ${fmtDec1(d.lvStart.armor)} · 移速 ${fmtInt(d.baseMs)} · 基础攻击间隔 ${d.baseBat.toFixed(2)} 秒<br>` +
            `生命恢复 ${fmtDec1(d.lvStart.hpReg)}/秒 · 法力恢复 ${fmtDec1(d.lvStart.mpReg)}/秒<br>` +
            `${MAX_COMMANDER_LEVEL} 级满级：力 ${fmtDec2(d.lvMax.str)} / 敏 ${fmtDec2(d.lvMax.agi)} / 智 ${fmtDec2(d.lvMax.int)} · 生命 ${d.lvMax.hp} · 法力 ${d.lvMax.mp} · 攻击 ${d.lvMax.atkMin}-${d.lvMax.atkMax} · 护甲 ${fmtDec1(d.lvMax.armor)}`,
    ];
});

for (let i = 0; i < RPG_PRESET_SLOTS; i++) {
    const idx = i;
    const slot = CS.rpgPresets[idx];
    slot.btn?.SetPanelEvent("onactivate", () => applyRpgPreset(idx));
    bindTooltipTitle(slot.btn, () => {
        const preset = RPG_ATTRIBUTES_GEN.presets[idx];
        const cmd = resolvePlanCommanderMeta();
        if (!preset || !cmd) return null;
        const adapted = adaptRpgPresetForHero(preset, cmd.heroNpc);
        const primLabel = adapted.primary_attr >= 0
            ? PRIM_ATTR_NAMES_ZH[adapted.primary_attr]
            : `${PRIM_ATTR_NAMES_ZH[ATTR_CODE_TO_IDX[cmd.primaryAttr]]}（原生）`;
        return [
            `一键预设 · ${preset.name}`,
            `主属性 ${primLabel} · 基础 力${formatRpgStatValue("str", adapted.str, cmd.heroNpc)} / 敏${formatRpgStatValue("agi", adapted.agi, cmd.heroNpc)} / 智${formatRpgStatValue("int", adapted.int, cmd.heroNpc)} · 移速 ${formatRpgStatValue("ms", adapted.ms, cmd.heroNpc)} · 间隔 ${formatRpgStatValue("bat", adapted.bat, cmd.heroNpc)}<br>` +
                `每级成长：力 ${formatRpgStatValue("str_g", adapted.str_g, cmd.heroNpc)} · 敏 ${formatRpgStatValue("agi_g", adapted.agi_g, cmd.heroNpc)} · 智 ${formatRpgStatValue("int_g", adapted.int_g, cmd.heroNpc)}`,
        ];
    });
}

const buildSpecialtyTooltip = (): [string, string] | null => {
    const cmd = resolveCommanderMeta(previewCmdUid, previewHeroNpc);
    if (!cmd) return null;
    const details = cmd.specialtyDescZh?.trim() || getCommanderSpecialtyShort(cmd);
    if (!details) return null;
    return [`${formatCommanderUidName(cmd)} · ${cmd.specialtyNameZh || "初始配置"}`, details];
};
bindTooltipTitle(CS.inspSpecBox, buildSpecialtyTooltip);
bindTooltipTitle(CS.inspKitBox, buildSpecialtyTooltip);

bindTooltipTitle(CS.inspSkinBadge, () => {
    const cmd = resolveCommanderMeta(previewCmdUid, previewHeroNpc);
    if (!cmd) return null;
    return [
        `外观配置 · ${formatCommanderUidName(cmd)}`,
        formatSkinTooltipBody(cmd.skinsetZh),
    ];
});

CS.inspAbils.forEach((slot, idx) => {
    slot.wrap?.SetPanelEvent("onmouseover", () => {
        const ab = resolveRuntimeBirthAb(inspAbilNames[idx] || "");
        if (ab && slot.wrap) $.DispatchEvent("DOTAShowAbilityTooltip", slot.wrap, ab);
    });
    slot.wrap?.SetPanelEvent("onmouseout", () => {
        if (slot.wrap) $.DispatchEvent("DOTAHideAbilityTooltip", slot.wrap);
    });
});

let stateNetListenerId: NetTableListenerID | undefined;
let gameStateEvListenerId: GameEventListenerID | undefined;

function retireCommanderSelectListeners(): void {
    if (stateNetListenerId !== undefined) {
        unsubNetTable(HUD_ID, stateNetListenerId);
        stateNetListenerId = undefined;
    }
    if (gameStateEvListenerId !== undefined) {
        unsubGameEvent(HUD_ID, gameStateEvListenerId);
        gameStateEvListenerId = undefined;
    }
}

function onOtStateUpdated(st: NetworkedData<OtStateNetTable> | null | undefined): void {
    if (!st) return;
    const inGamePhase = Game.GetState() >= DOTA_GameState.DOTA_GAMERULES_STATE_PRE_GAME;
    if (inGamePhase) retireCommanderSelectListeners();
    if (!screenCurrentlyShown && inGamePhase) return;
    if (st.rev !== undefined && st.rev > 0 && st.rev <= lastNetRev) return;
    if (st.rev !== undefined) lastNetRev = st.rev;
    lastNetState = st;

    const srvSelected = st.selected_commander_hero || st.commander_hero || "";
    const srvUid = st.selected_commander_uid || "";
    const srvMeta = resolveCommanderMeta(srvUid, srvSelected);
    if (st.commander_locked === 1 && srvSelected) {
        const srvMatchesLocalLock =
            localLockedCmdUid && srvMeta
                ? srvMeta.uid === localLockedCmdUid
                : srvSelected === localLockedHeroNpc;
        if (Date.now() >= lockLocalHoldUntilMs || srvMatchesLocalLock) {
            localLockedHeroNpc = srvSelected;
            if (srvMeta) localLockedCmdUid = srvMeta.uid;
        }
    } else if (st.commander_locked === 0 && Date.now() >= lockLocalHoldUntilMs) {
        localLockedHeroNpc = "";
        localLockedCmdUid = "";
    }
    if (srvMeta) {
        bootstrapPreviewSent = true;
        if (!userPickedPreview || !previewHeroNpc) {
            previewHeroNpc = srvMeta.heroNpc;
            previewCmdUid = srvMeta.uid;
        }
    } else if (!inGamePhase && !bootstrapPreviewSent && !userPickedPreview && previewHeroNpc) {
        bootstrapPreviewSent = true;
        sendPickCommanderEvent(previewHeroNpc, "preview", previewCmdUid, false);
    }
    if (st.selected_rpg_alloc && Date.now() >= rpgAllocLocalHoldUntilMs) {
        const lockedHero = isCommanderLockedNow() ? resolveLockedCommanderHero() : "";
        const targetHero = lockedHero || previewHeroNpc || srvMeta?.heroNpc || COMMANDERS[0]?.heroNpc || "";
        rpgAlloc = sanitizeRpgAlloc(st.selected_rpg_alloc, targetHero);
    }

    if (inGamePhase) {
        collapsePreGamePanel();
        if (screenCurrentlyShown) {
            hoveredCmdUid = "";
            setScreenActive(false);
            stopAndClearHeroMovie();
            show(csRoot, false);
            show(CS.shell, false);
        }
        return;
    }

    if (screenCurrentlyShown) {
        renderAll();
    }
}

if (Game.GetState() < DOTA_GameState.DOTA_GAMERULES_STATE_PRE_GAME) {
    stateNetListenerId = subNetTable(
        HUD_ID,
        bootGen,
        "ot_state",
        (_t, _key, data) => {
            onOtStateUpdated(data as NetworkedData<OtStateNetTable>);
        },
        ["status"],
    );

    gameStateEvListenerId = subGameEvent(HUD_ID, bootGen, "game_rules_state_change", () => {
        const st = Game.GetState();
        if (st >= DOTA_GameState.DOTA_GAMERULES_STATE_STRATEGY_TIME) {
            if (st === DOTA_GameState.DOTA_GAMERULES_STATE_STRATEGY_TIME) {
                const preGame = findPreGamePanel();
                if (preGame && preGame.IsValid()) {
                    $.DispatchEvent("DOTASkipIntoGame", preGame);
                }
            }
            collapsePreGamePanel();
            if (screenCurrentlyShown) {
                hoveredCmdUid = "";
                setScreenActive(false);
            } else if (activeHeroMovieName !== "") {
                stopAndClearHeroMovie();
            }
            show(csRoot, false);
            show(CS.shell, false);
            if (st >= DOTA_GameState.DOTA_GAMERULES_STATE_PRE_GAME) {
                retireCommanderSelectListeners();
            }
        }
    });
}

function pollGameStateLoop(): void {
    const state = Game.GetState();
    const stateChanged = state !== lastLifecycleState;
    lastLifecycleState = state;

    if (state >= DOTA_GameState.DOTA_GAMERULES_STATE_PRE_GAME) {
        retireCommanderSelectListeners();
        collapsePreGamePanel();
        hoveredCmdUid = "";
        setScreenActive(false);
        stopAndClearHeroMovie();
        show(csRoot, false);
        show(CS.shell, false);
        return;
    }

    if (state >= DOTA_GameState.DOTA_GAMERULES_STATE_STRATEGY_TIME) {
        if (state === DOTA_GameState.DOTA_GAMERULES_STATE_STRATEGY_TIME) {
            const preGame = findPreGamePanel();
            if (preGame && preGame.IsValid()) {
                $.DispatchEvent("DOTASkipIntoGame", preGame);
            }
        }
        collapsePreGamePanel();
        if (screenCurrentlyShown) {
            hoveredCmdUid = "";
            setScreenActive(false);
        } else if (activeHeroMovieName !== "") {
            stopAndClearHeroMovie();
        }
        show(csRoot, false);
        show(CS.shell, false);
        sched(HUD_ID, bootGen, 0.25, pollGameStateLoop);
        return;
    }

    ensureReparentedOntoPreGame();

    const activeNow = state === DOTA_GameState.DOTA_GAMERULES_STATE_HERO_SELECTION;

    if (activeNow) {
        suppressNativePreGameChildren();
        const ratio = Game.GetScreenWidth() / Game.GetScreenHeight();
        cls(CS.shell, "Narrow", ratio < 1.53);
        cls(CS.shell, "Medium", ratio >= 1.53 && ratio < 1.76);
        cls(CS.shell, "Wide", ratio >= 1.76);
        const wasShown = screenCurrentlyShown;
        setScreenActive(true);
        cls(CS.shell, "StrategyPhase", false);
        setText(CS.phaseLbl, "选择主帅");
        if (wasShown && stateChanged) {
            syncActionFooter();
        }
        sched(HUD_ID, bootGen, 0.15, pollGameStateLoop);
        return;
    }

    if (screenCurrentlyShown) {
        setScreenActive(false);
    } else if (activeHeroMovieName !== "") {
        stopAndClearHeroMovie();
    }

    sched(HUD_ID, bootGen, 0.2, pollGameStateLoop);
}

if (CS.inspHeroName) {
    CS.inspHeroName.style.width = "100%";
    CS.inspHeroName.style.textOverflow = "shrink";
}
show(csRoot, false);
show(CS.shell, false);
csRoot.hittest = false;
if (CS.shell) {
    CS.shell.hittest = false;
}
ensureReparentedOntoPreGame();
onOtStateUpdated(readTable("ot_state", "status"));
ensureStaticCatalogBound();
pollGameStateLoop();
