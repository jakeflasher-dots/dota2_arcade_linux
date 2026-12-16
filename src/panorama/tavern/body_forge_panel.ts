import { goldText } from "../shared/number_wire";
// Commander Body Forge and extra attributes.

import {
    ATTR_SCALING_WEIGHTS_GEN,
    computeAttrItemPotencyPct,
    computeAttrSpellAmpPct,
} from "../../vscripts/shared/attr_damage_scaling_shared";
import {
    BALANCE_UI,
    BODY_FORGE_LEGENDARY_MAP_UI,
    BODY_FORGE_LEGENDARY_SPECS_UI,
    BODY_FORGE_STAT_MAP_UI,
    BODY_FORGE_STAT_SPECS_UI,
    type BodyForgeLegendaryEffectUiSpec,
    type BodyForgeStatAffixUiSpec,
} from "../generated/balance_ui_generated";
import { startingCommanderLevel } from "../generated/campaign_ui_generated";
import { computeExtraStatsSnapshot } from "../shared/extra_stats_shared";
import {
    OT_STAT_ICONS,
    bindStatLegendTooltip,
    bindTooltipTitle,
    cls,
    fmtDec1,
    fmtDec2,
    fmtInt,
    refreshActiveHover,
    setPanelEnum,
    setScaleX,
    setText,
    show,
    statBadgeHtml,
    fmtTierZh,
    type OtStatIconKey,
} from "../shared/ui_helpers";
import {
    BF_CHOICE_CARDS,
    BF_STAT_CELLS,
    P,
    S,
    bfChoices,
    bfStats,
    tSched,
    uiCfg,
} from "./dom_and_state";
import {
    closeOtherTavernOverlays,
    dropPanelFocusIfValid,
    findDotaHudRoot,
    isBodyForgeAllowedPhase,
    isCombatActive,
    isCommanderPickerCoveringScreen,
    isHeroExtraStatsCardVisible,
    isWarRoomCoveringScreen,
    notifyTavernVisibilitySync,
} from "./predicates_and_coords";

type BfLedgerStatId =
    | OtBodyForgeStatId
    | "attack_range"
    | "cast_range"
    | "aoe_effect"
    | "bat_reduction"
    | "movespeed_max";

interface BfStatCellSpec {
    readonly id: BfLedgerStatId;
    readonly iconKey: OtStatIconKey;
    readonly labelZh: string;
    readonly defaultVal: string;
    readonly descZh: string;
    readonly isLegendary?: boolean;
}

let lastBodyForgeDraftRev = -1;

function formatBodyForgeStatDescZh(sp: BodyForgeStatAffixUiSpec): string {
    switch (sp.id) {
        case "str": case "agi": case "int":
            return `锻体获得的${sp.shortZh}参与技强和器威转化。初始属性、自然成长和临时加成不计入。`;
        case "all_stats":
            return "同时提高力量、敏捷与智力。锻体获得的属性参与技强和器威转化。";
        case "atk": return "提高主帅的普攻伤害。";
        case "atk_speed": return "提高攻击速度，基础攻击间隔不变。";
        case "armor": return "提高主帅的护甲。";
        case "evasion": return `锻体最多提供 ${fmtInt(sp.capA!)}% 闪避，达到上限后不再出现。与装备闪避分别计算。`;
        case "hp": return "提高主帅的最大生命。";
        case "mp": return "提高主帅的最大法力。";
        case "hp_regen": return "增加每秒生命恢复。";
        case "mana_regen": return "增加每秒法力恢复。";
        case "move_speed": return `锻体最多增加 ${fmtInt(sp.capA!)} 点移速，达到上限后不再出现。`;
        case "buff_duration": case "debuff_duration": {
            const effect = sp.id === "buff_duration" ? "增益" : "控制和其他减益";
            const cap = BALANCE_UI.bodyForge.durationCapPct;
            return `延长主帅施加的${effect}，锻体上限 ${fmtInt(cap)}%，达到上限后不再出现。`;
        }
        case "gold": return "选中后立即获得金币。累计值包括本局全部锻体金币。";
        case "xp": return "额外经验只补足满级所需的差额。固定经验足以升到满级时，不再出现此项。";
    }
}

function formatBodyForgeLegendaryDescZh(leg: BodyForgeLegendaryEffectUiSpec): string {
    const n = leg.id === "bat_reduction" ? fmtDec2(leg.val) : fmtDec1(leg.val);
    const cap = leg.cap === undefined ? "" : leg.id === "bat_reduction" ? fmtDec2(leg.cap) : fmtDec1(leg.cap);
    switch (leg.id) {
        case "free_reforge": return `返还 ${n} 枚锻体令，可继续锻体。`;
        case "attack_range": return `近战和远程主帅均可增加 ${n} 码攻击距离，最多增加 ${cap} 码。`;
        case "cast_range": return `施法距离增加 ${n} 码，最多增加 ${cap} 码。`;
        case "aoe_effect": return `作用范围增加 ${n} 码，最多增加 ${cap} 码。`;
        case "bat_reduction": return `基础攻击间隔缩短 ${n} 秒，最多缩短 ${cap} 秒。`;
        case "movespeed_max": return `移速上限提高 ${n} 点，最多提高 ${cap} 点。不会直接增加移速。`;
    }
}

// Exact 3x7 (`21`-cell) ledger order matching `OtBfStat0..20` in `hud_tavern.xml`.
const BF_LEDGER_BASE_ORDER: readonly OtBodyForgeStatId[] = [
    // Col 1 (0..6)
    "str", "agi", "int", "atk", "atk_speed", "armor", "evasion",
    // Col 2 (7..13)
    "hp", "mp", "hp_regen", "mana_regen", "move_speed", "buff_duration", "debuff_duration",
    // Col 3 top (14..15)
    "gold", "xp",
];

const BF_LEDGER_LEG_ORDER: readonly ("attack_range" | "cast_range" | "aoe_effect" | "bat_reduction" | "movespeed_max")[] = [
    // Col 3 bottom (16..20)
    "attack_range", "cast_range", "aoe_effect", "bat_reduction", "movespeed_max",
];

const BF_STAT_SPECS: readonly BfStatCellSpec[] = [
    ...BF_LEDGER_BASE_ORDER.map((id): BfStatCellSpec => {
        const sp = BODY_FORGE_STAT_MAP_UI[id];
        return {
            id: sp.id,
            iconKey: (sp.iconKey in OT_STAT_ICONS ? sp.iconKey : "forge_token") as OtStatIconKey,
            labelZh: sp.shortZh,
            defaultVal: sp.defaultVal,
            descZh: formatBodyForgeStatDescZh(sp),
        };
    }),
    ...BF_LEDGER_LEG_ORDER.map((id): BfStatCellSpec => {
        const leg = BODY_FORGE_LEGENDARY_MAP_UI[id];
        return {
            id,
            iconKey: (leg.iconKey in OT_STAT_ICONS ? leg.iconKey : "forge_token") as OtStatIconKey,
            labelZh: leg.shortZh,
            defaultVal: leg.defaultVal || "+0",
            descZh: formatBodyForgeLegendaryDescZh(leg),
            isLegendary: true,
        };
    }),
];

const BF_STAT_SPEC_BY_ID: Record<string, BfStatCellSpec | undefined> = {};
for (const spec of BF_STAT_SPECS) BF_STAT_SPEC_BY_ID[spec.id] = spec;
for (const sp of BODY_FORGE_STAT_SPECS_UI) {
    if (!BF_STAT_SPEC_BY_ID[sp.id]) {
        BF_STAT_SPEC_BY_ID[sp.id] = {
            id: sp.id,
            iconKey: (sp.iconKey in OT_STAT_ICONS ? sp.iconKey : "forge_token") as OtStatIconKey,
            labelZh: sp.shortZh,
            defaultVal: sp.defaultVal,
            descZh: formatBodyForgeStatDescZh(sp),
        };
    }
}
const BF_LEGENDARY_DESC_BY_ID: Record<string, string | undefined> = {};
for (const leg of BODY_FORGE_LEGENDARY_SPECS_UI) {
    BF_LEGENDARY_DESC_BY_ID[leg.id] = formatBodyForgeLegendaryDescZh(leg);
}

function buildCapRefRulesText(): string {
    const sm = BODY_FORGE_STAT_MAP_UI;
    const lm = BODY_FORGE_LEGENDARY_MAP_UI;
    const durCap = BALANCE_UI.bodyForge.durationCapPct;
    const durations = `${fmtInt(durCap)}% / ${fmtInt(durCap)}%`;
    return (
        `锻体上限    闪避 ${fmtInt(sm.evasion.capA!)}%   ·   移速 +${fmtInt(sm.move_speed.capA!)}   ·   ` +
        `增益/减益时长上限 ${durations}\n` +
        `传说上限    攻击距离 +${fmtInt(lm.attack_range.cap!)} 码  ·   施法距离 +${fmtInt(lm.cast_range.cap!)} 码  ·   ` +
        `作用范围 +${fmtInt(lm.aoe_effect.cap!)} 码  ·   基础攻击间隔 -${fmtDec2(lm.bat_reduction.cap!)} 秒\n` +
        `额外上限    移速上限 +${fmtInt(lm.movespeed_max.cap!)}`
    );
}

const BF_CAP_REF_RULES_TEXT = buildCapRefRulesText();

const forgeSettings = BALANCE_UI.bodyForge;
const MAX_COMMANDER_LEVEL = BALANCE_UI.bodyForge.maxCommanderLevel;
const masteryText = [
    ["右键保留 1 项", `只刷新其余 ${BF_CHOICE_CARDS - 1} 项`],
    [`每锻体 ${forgeSettings.defenseInterval} 次`, "多提供 1 项防御属性"],
    [`连续选 ${forgeSettings.temperStreak} 次普通或稀有`, "下次抽取时提升 1 项品质"],
    [`每选满 ${forgeSettings.diversityTarget} 种属性`, "返还 1 枚锻体令"],
    [`同一属性每选 ${forgeSettings.specialtyInterval} 次`, `本次加成提高 ${forgeSettings.specialtyBonusPct}%`],
];

function hydrateForgeFamilyButtons(): void {
    P.bfPrefs.forEach((button, idx) => {
        const family = forgeSettings.forgeFamilies[idx];
        show(button, !!family);
        if (!button || !family) return;
        const label = button.GetChild(0);
        if (label && label.paneltype === "Label") {
            setText(label as LabelPanel, family.name);
        }
    });
}

function sendForgeStyle(action: "preference" | "mastery" | "retain", index: number): void {
    const bf = S.lastBodyForgeData;
    if (!bf || !canOpenBodyForgeNow()) return;
    if (action === "mastery" && (bf.mastery_mask & (1 << index))) return;
    if (action === "retain" && (!bf.options_open || bf.mastery_pending === 1 || !(bf.mastery_mask & 1))) return;
    if (action === "preference" && (bf.reserved_focus > 0 || bf.preference === index)) return;
    GameEvents.SendCustomGameEventToServer("ot_body_forge_style", { action, index, rev: bf.rev });
}

const RARITY_UI: Readonly<Record<OtBodyForgeRarity, { cls: string; labelZh: string; idx: number }>> = {
    common: { cls: "RarityCommon", labelZh: "普通", idx: 0 },
    rare: { cls: "RarityRare", labelZh: "稀有", idx: 1 },
    epic: { cls: "RarityEpic", labelZh: "史诗", idx: 2 },
    legendary: { cls: "RarityLegendary", labelZh: "传说", idx: 3 },
};

/** Rolled numbers come from the server. Units and labels share the authored catalog. */
function forgeOfferLine(spec: BodyForgeStatAffixUiSpec | BodyForgeLegendaryEffectUiSpec, value: number): string {
    const icon = (spec.iconKey in OT_STAT_ICONS ? spec.iconKey : "forge_token") as OtStatIconKey;
    // The title already names the primary stat. Only the extra effect needs its own label.
    const legendary = "val" in spec;
    const label = legendary ? (spec.unit === "token" ? "锻体令" : spec.shortZh) + " "
        : spec.id === "all_stats" ? "力敏智 " : "";
    const distance = spec.id === "attack_range" || spec.id === "cast_range" || spec.id === "aoe_effect";
    const suffix = distance ? " 码" : spec.unit === "sec" ? " 秒" : spec.unit === "pct" ? "%" :
        spec.unit === "per_s" ? "/秒" : spec.unit === "token" ? " 枚" : "";
    const delta = (spec.id === "bat_reduction" ? "-" : "+") +
        (spec.unit === "gold" ? goldText(value) + " 金" : spec.id === "bat_reduction" ? fmtDec2(value) : fmtDec1(value)) + suffix;
    return statBadgeHtml(icon, delta, legendary ? "#FFE39B" : undefined, label);
}

function formatHeatOddsHtml(odds: readonly number[]): string {
    return [
        `<font color='#CFD8E6'>普通 <b>${odds[0]}%</b></font>`,
        `<font color='#7EB8FF'>稀有 <b>${odds[1]}%</b></font>`,
        `<font color='#D99BFF'>史诗 <b>${odds[2]}%</b></font>`,
        `<font color='#FFE39B'>传说 <b>${odds[3]}%</b></font>`,
    ].join(" <font color='#586778'>·</font> ");
}

export function canOpenBodyForgeNow(): boolean {
    return (
        !isCombatActive() &&
        !isWarRoomCoveringScreen() &&
        !isCommanderPickerCoveringScreen() &&
        isBodyForgeAllowedPhase()
    );
}

export function syncBodyForgeEntryBadges(): void {
    const bf = S.lastBodyForgeData;
    const freeTokens = Math.max(0, bf?.free_tokens ?? 0);
    const optionsOpen = bf?.options_open === 1 || bf?.mastery_pending === 1;
    const hasPending = optionsOpen || freeTokens > 0;
    const topTxt = optionsOpen ? "锻体待选" : freeTokens > 0 ? `锻体 N (×${freeTokens})` : "锻体 N";
    const extraTxt = S.bodyForgeOpen
        ? "收起锻体"
        : optionsOpen
          ? "锻体待选"
          : freeTokens > 0
            ? `锻体 ×${freeTokens}`
            : "锻体 N";
    setText(P.openForgeLbl, topTxt);
    cls(P.openForgeBtn, "Active", S.bodyForgeOpen);
    cls(P.openForgeBtn, "HasTokens", hasPending && !S.bodyForgeOpen);
    cls(P.openForgeBtn, "Disabled", !S.bodyForgeOpen && !canOpenBodyForgeNow());
    show(P.heroExtraForgeBtn, S.bodyForgeOpen || canOpenBodyForgeNow());
    setText(P.heroExtraForgeLbl, extraTxt);
    cls(P.heroExtraForgeBtn, "Active", S.bodyForgeOpen);
    cls(P.heroExtraForgeBtn, "HasTokens", hasPending && !S.bodyForgeOpen);
}

export function setBodyForgeOpen(next?: boolean): boolean {
    const desired = typeof next === "boolean" ? next : !S.bodyForgeOpen;
    const nextState = desired && canOpenBodyForgeNow();
    S.bfBulkConfirmPending = false;

    if (nextState) {
        closeOtherTavernOverlays("bodyForge", { closeNativeShop: true });
    }

    const changed = S.bodyForgeOpen !== nextState;
    S.bodyForgeOpen = nextState;
    if (changed) {
        Game.EmitSound(nextState ? "Shop.PanelUp" : "Shop.PanelDown");
    }

    notifyTavernVisibilitySync();
    syncBodyForgeEntryBadges();
    if (nextState) {
        GameEvents.SendCustomGameEventToServer("ot_body_forge_open", {});
        renderBodyForge(S.lastBodyForgeData, true);
        if (P.bodyForgeModal && P.bodyForgeModal.IsValid()) {
            P.bodyForgeModal.SetFocus();
        }
    } else if (changed) {
        dropPanelFocusIfValid(P.bodyForgeModal);
        renderHeroExtraStatsCard(false);
    }
    return S.bodyForgeOpen;
}

export function renderHeroExtraStatsCard(_force = false): void {
    const cardVisible = isHeroExtraStatsCardVisible();
    cls(P.heroStatsToggleBtn, "Active", cardVisible);
    show(P.heroExtraStatsCard, cardVisible);
    if (!cardVisible) {
        S.lastHeroExtraSnap = null;
        return;
    }

    const snap = computeExtraStatsSnapshot({
        forge: S.lastBodyForgeData,
        upg: S.lastOmgUpgradesData,
        rpgAlloc: S.lastState?.selected_rpg_alloc,
        heroNpc: S.lastState?.commander_hero || S.lastState?.selected_commander_hero,
    });
    S.lastHeroExtraSnap = snap;

    cls(P.heroExtraStatsCard, "CommanderTarget", true);
    setText(P.heroExtraTitle, snap.title);
    setText(P.heroExtraSub, snap.subtitle.length > 18 ? snap.subtitle : `${snap.subtitle} · 悬停查看明细`);
    syncBodyForgeEntryBadges();

    for (let i = 0; i < snap.cells.length && i < P.heroExtraVals.length; i++) {
        const c = snap.cells[i];
        setText(P.heroExtraVals[i], c.valueText);
        cls(P.heroExtraCells[i], "Active", c.active);
        cls(P.heroExtraCells[i], "LongValue", c.valueText.length > 7);
    }
    refreshActiveHover();
}

export function setHeroExtraStatsOpen(next?: boolean): void {
    const currentlyVisible = isHeroExtraStatsCardVisible();
    const desired =
        typeof next === "boolean"
            ? next
            : S.heroExtraStatsOpen && !currentlyVisible
              ? true
              : !S.heroExtraStatsOpen;
    if (desired) {
        if (
            S.currentPhase === "DEFEAT" ||
            S.currentPhase === "VICTORY" ||
            isWarRoomCoveringScreen() ||
            isCommanderPickerCoveringScreen()
        ) {
            return;
        }
        if (S.bodyForgeOpen) {
            closeOtherTavernOverlays("none", {
                closeBodyForge: true,
                closeWarRoom: false,
                closeNativeShop: false,
            });
            notifyTavernVisibilitySync();
        }
    }
    const willBeVisible = desired;
    if (S.heroExtraStatsOpen !== desired || (!currentlyVisible && willBeVisible)) {
        S.heroExtraStatsOpen = desired;
        Game.EmitSound(desired ? "Shop.PanelUp" : "Shop.PanelDown");
    }
    renderHeroExtraStatsCard(true);
}

const heatThresholds = BALANCE_UI.bodyForge.heatThresholds;
const maxHeat = heatThresholds[heatThresholds.length - 1];
const forgeMultipliers = BALANCE_UI.bodyForge.raritySingleMult;

export function renderBodyForge(
    data?: NetworkedData<OtBodyForgeNetTable> | null,
    force = false,
): void {
    if (data) {
        if (!force && typeof data.rev === "number" && data.rev > 0 && data.rev <= S.lastBodyForgeRev) {
            return;
        }
        if (typeof data.rev === "number") {
            S.lastBodyForgeRev = data.rev;
        }
        const nextDraftRev = typeof data.draft_rev === "number" ? data.draft_rev : 0;
        if (nextDraftRev !== lastBodyForgeDraftRev) {
            if (lastBodyForgeDraftRev >= 0 && S.bfBulkConfirmPending) {
                S.bfBulkConfirmPending = false;
            }
            lastBodyForgeDraftRev = nextDraftRev;
        }
        S.lastBodyForgeData = data;
    }

    syncBodyForgeEntryBadges();

    if (!S.bodyForgeOpen && !force) {
        renderHeroExtraStatsCard(false);
        refreshActiveHover();
        return;
    }

    const bf = S.lastBodyForgeData;
    const furnaceTier = Math.max(1, Math.min(heatThresholds.length, bf?.furnace_tier ?? 1));
    const furnaceLabel = fmtTierZh(furnaceTier);
    const freeTokens = Math.max(0, bf?.free_tokens ?? 0);
    const optionsOpen = bf?.options_open === 1;

    const pending = bf?.mastery_pending === 1;
    const mask = bf?.mastery_mask ?? 0;
    const focus = bf?.reserved_focus ?? 0;
    const masters = forgeSettings.masteryNames.filter((_, i) => !!(mask & (1 << i)));
    const target = forgeSettings.masteryThresholds[masters.length];
    setText(P.bfMasteryBadge, pending ? "专长待选" : target
        ? `${masters[0] ?? "专长"} · ${target} 次解锁` : masters.join(" · "));
    hydrateForgeFamilyButtons();
    P.bfPrefs.forEach((button, i) => {
        cls(button, "Active", (bf?.preference ?? 0) === i);
        if (button) button.enabled = focus === 0 && !!forgeSettings.forgeFamilies[i];
    });

    const totalForges = Math.max(0, bf?.total_forges ?? 0);
    const fixedXp = Math.max(0, Math.round(bf?.fixed_xp_per_forge ?? BALANCE_UI.bodyForge.fixedXpPerForge));
    const cmdLv = Math.max(1, Math.min(MAX_COMMANDER_LEVEL, Math.floor(bf?.cmd_level ?? startingCommanderLevel)));
    const cmdCurXp = Math.max(0, Math.floor(bf?.cmd_cur_xp ?? 0));
    const cmdLvStartXp = Math.max(0, Math.floor(bf?.cmd_level_start_xp ?? 0));
    const cmdNextLvXp = Math.max(cmdLvStartXp, Math.floor(bf?.cmd_next_level_xp ?? cmdLvStartXp));
    const curInLv = Math.max(0, cmdCurXp - cmdLvStartXp);
    const reqInLv = Math.max(1, cmdNextLvXp - cmdLvStartXp);
    const xpText = cmdLv >= MAX_COMMANDER_LEVEL ? "主帅已满级" : `每次 +${fixedXp} 经验` +
        (cmdNextLvXp > cmdLvStartXp ? ` · 本级 ${curInLv}/${reqInLv}` : "");
    setText(P.bfRealmBadge, `锻体 ${totalForges} 次 · 主帅 ${cmdLv} 级`);

    const heatVal = bf?.furnace_heat ?? totalForges;
    const nextReq = bf?.next_heat_req ?? heatThresholds[furnaceTier] ?? maxHeat;
    setPanelEnum(P.bfHeatTierLbl, "__otBfHeat", `Heat${furnaceTier}`);
    setText(P.bfHeatTierLbl, `锻体 ${furnaceLabel}`);
    const progress = furnaceTier >= heatThresholds.length ? "已满阶" : `${totalForges}/${nextReq} 次`;
    setText(P.bfHeatValLbl, `${progress} · ${xpText}`);
    setText(P.bfLedgerHdr, "主帅锻体加成");
    setScaleX(P.bfHeatFill, heatVal / maxHeat);
    setText(P.bfHeatOddsLbl, formatHeatOddsHtml(bf?.odds_csv ? bf.odds_csv.split(",").map(Number) : forgeSettings.furnaceOdds[furnaceTier - 1]));

    cls(P.bfChoicesRow?.GetParent() ?? null, "DraftOpen", optionsOpen || pending);
    show(P.bfChoicesRow, optionsOpen || pending);
    show(P.bfEmptyBox, !optionsOpen && !pending);

    setText(P.bfFootHint, pending ? "选择 1 项专长，本局生效，不消耗锻体令" :
        focus > 0 && forgeSettings.forgeFamilies[focus]
            ? `已定向 · 下次至少出现 ${BALANCE_UI.bodyForge.reservedFocusGuaranteedCount} 项 [${forgeSettings.forgeFamilies[focus].name}] 属性` :
        optionsOpen ? (mask & 1 ? "左键选择 · 右键保留 1 项，再次右键取消" : "选 1 项强化，悬停查看效果") :
        "上方的偏好会影响后续抽取和批量锻体");
    if (pending) {
        bfChoices.forEach((dom, idx) => {
            const owned = !!(mask & (1 << idx));
            show(dom.root, true);
            setPanelEnum(dom.root, "__otBfRarity", owned ? "RarityCommon" : "RarityEpic");
            cls(dom.root, "TwoEffects", true);
            show(dom.row1, true);
            setText(dom.rarity, owned ? "已解锁" : "锻体专长");
            setText(dom.title, forgeSettings.masteryNames[idx]);
            setText(dom.row0, masteryText[idx][0]);
            setText(dom.row1, masteryText[idx][1]);
            setText(dom.foot, owned ? "不可重复选择" : "点击解锁");
        });
        cls(P.bfChoicesRow?.GetParent() ?? null, "ExpandedChoices", true);
    } else if (optionsOpen) {
        let expanded = false;
        for (let i = 0; i < BF_CHOICE_CARDS; i++) {
            const dom = bfChoices[i];
            const opt = bf?.options?.[String(i)];
            show(dom.root, !!opt);
            if (!opt || !dom.root) continue;

            const rar = RARITY_UI[opt.rarity] ?? RARITY_UI.common;
            setPanelEnum(dom.root, "__otBfRarity", rar.cls);
            const role = opt.offer_role ? `${opt.offer_role} · ` : "";
            setText(dom.rarity, `${role}${rar.labelZh} ×${forgeMultipliers[rar.idx]}${opt.specialized ? " · 专精" : ""}`);
            const stat = BODY_FORGE_STAT_MAP_UI[opt.stat_a];
            const leg = opt.leg_id && BODY_FORGE_LEGENDARY_MAP_UI[opt.leg_id];
            setText(dom.title, stat.zhName);
            setText(dom.row0, forgeOfferLine(stat, opt.val_a));
            cls(dom.root, "TwoEffects", !!leg);
            show(dom.row1, !!leg);
            if (leg) setText(dom.row1, forgeOfferLine(leg, opt.leg_val ?? leg.val));
            expanded = expanded || !!leg;
            const current = bf?.ledger?.[stat.id] ||
                (stat.id === "all_stats"
                    ? `${bf?.ledger?.str || "+0"} / ${bf?.ledger?.agi || "+0"} / ${bf?.ledger?.int || "+0"}`
                    : stat.defaultVal);
            const prefix = stat.id === "xp" || stat.id === "gold" ? "累计获得" : "当前加成";
            setText(dom.foot, bf?.retained_option === i ? "已保留 · 右键取消" : `${prefix}  ${current}`);
        }
        cls(P.bfChoicesRow?.GetParent() ?? null, "ExpandedChoices", expanded);
    } else {
        setText(
            P.bfEmptyLbl,
            freeTokens > 0
                ? `消耗 1 枚锻体令，从 ${BF_CHOICE_CARDS} 项强化中选 1 项。`
                : "暂无锻体令。可领取关卡奖励或用积分兑换。",
        );
    }

    setText(P.bfTokenCountLbl, `锻体令 ×${freeTokens}`);
    cls(P.bfTokenPill, "HasTokens", freeTokens > 0);

    const showFreeBtn = !optionsOpen && !pending;
    const canRollNow = freeTokens > 0;
    show(P.bfFreeRollBtn, showFreeBtn);
    if (showFreeBtn) {
        setText(
            P.bfFreeRollLbl,
            freeTokens > 0 ? `消耗 1 枚锻体令` : "暂无可用锻体令",
        );
        cls(P.bfFreeRollBtn, "Disabled", !canRollNow);
        if (P.bfFreeRollBtn) P.bfFreeRollBtn.enabled = canRollNow;
    }

    const rerollGoldCost = Math.max(0, bf?.reroll_gold_cost ?? BALANCE_UI.bodyForge.optionRerollGoldCost);
    const curGold = Math.max(0, S.lastState?.gold ?? 0);
    const lackRerollGold = curGold < rerollGoldCost;
    show(P.bfRerollGoldBtn, optionsOpen && !pending);
    if (optionsOpen && !pending) {
        setText(P.bfRerollGoldLbl, `刷新 ${BF_CHOICE_CARDS - ((bf?.retained_option ?? -1) >= 0 ? 1 : 0)} 项 · ${goldText(rerollGoldCost)} 金`);
        cls(P.bfRerollGoldBtn, "LackGold", lackRerollGold);
    }

    const scoreTokenCost = Math.max(1, bf?.score_token_cost ?? BALANCE_UI.bodyForge.scorePerForgeToken);
    const buysMax = Math.max(0, bf?.score_token_buys_max ?? BALANCE_UI.bodyForge.maxScoreTokenBuysPerAct);
    const buysLeft =
        typeof bf?.score_token_buys_left === "number" ? Math.max(0, bf.score_token_buys_left) : buysMax;
    const capExhausted = buysMax > 0 && buysLeft <= 0;
    const curScore = Math.max(0, bf?.score_balance ?? S.lastState?.timewarp_score ?? 0);
    const showBuyScoreBtn = !isCombatActive();
    const lackScore = curScore < scoreTokenCost || capExhausted;
    show(P.bfBuyScoreBtn, showBuyScoreBtn);
    if (showBuyScoreBtn) {
        const capTag = buysMax > 0 ? ` · 余 ${buysLeft}/${buysMax}` : "";
        setText(
            P.bfBuyScoreLbl,
            capExhausted ? `本幕已兑完` : `兑换 · ${scoreTokenCost} 分${capTag}`,
        );
        cls(P.bfBuyScoreBtn, "LackScore", lackScore);
        if (P.bfBuyScoreBtn) P.bfBuyScoreBtn.enabled = !capExhausted;
    }

    const canBulkAny = !pending && !focus && (optionsOpen || freeTokens > 0);
    if (!canBulkAny && S.bfBulkConfirmPending) {
        S.bfBulkConfirmPending = false;
    }
    cls(P.bfBulkBtn, "Confirming", S.bfBulkConfirmPending);
    cls(P.bfBulkBtn, "Disabled", !canBulkAny);
    if (P.bfBulkBtn) P.bfBulkBtn.enabled = canBulkAny;
    setText(P.bfBulkLbl, S.bfBulkConfirmPending ? "确认批量锻体" : "批量锻体");
    show(P.bfBulkCancelBtn, S.bfBulkConfirmPending);

    const ledger = bf?.ledger as Record<string, string | undefined> | undefined;
    for (let i = 0; i < BF_STAT_CELLS; i++) {
        const spec = BF_STAT_SPECS[i];
        const cell = bfStats[i];
        if (!spec || !cell.root) continue;
        let rawVal = ledger?.[spec.id];
        if (!rawVal) {
            if (spec.id === "buff_duration" && typeof bf?.eff_buff_dur_pct === "number") {
                rawVal = `+${fmtDec1(bf.eff_buff_dur_pct)}%`;
            } else if (spec.id === "debuff_duration" && typeof bf?.eff_debuff_dur_pct === "number") {
                rawVal = `+${fmtDec1(bf.eff_debuff_dur_pct)}%`;
            } else {
                rawVal = spec.defaultVal;
            }
        }
        const hasVal = /[1-9]/.test(rawVal);
        setText(cell.val, rawVal);
        cls(cell.root, "HasValue", hasVal);
    }

    renderHeroExtraStatsCard(false);
    refreshActiveHover();
}

function triggerChooseOption(idx: number): void {
    if (!canOpenBodyForgeNow()) return;
    const bf = S.lastBodyForgeData;
    if (!bf || bf.options_open !== 1) return;
    const opt = bf.options?.[String(idx)];
    if (!opt) return;
    S.bfBulkConfirmPending = false;
    Game.EmitSound(opt.rarity === "legendary" ? "General.Combine" : "ui_select_blue");
    GameEvents.SendCustomGameEventToServer("ot_body_forge_choose", {
        option_index: idx,
        rev: bf.rev,
    });
}

function triggerFreeRoll(): void {
    if (!canOpenBodyForgeNow()) return;
    const bf = S.lastBodyForgeData;
    const canRoll = bf?.mastery_pending !== 1 && (bf?.free_tokens ?? 0) > 0;
    if (!canRoll || bf?.options_open === 1) return;
    S.bfBulkConfirmPending = false;
    Game.EmitSound("Shop.PanelUp");
    GameEvents.SendCustomGameEventToServer("ot_body_forge_roll_free", {});
}

function triggerRerollOptionsGold(): void {
    if (!canOpenBodyForgeNow()) return;
    const bf = S.lastBodyForgeData;
    if (!bf || bf.options_open !== 1 || bf.mastery_pending === 1) return;
    const cost = Math.max(0, bf.reroll_gold_cost ?? BALANCE_UI.bodyForge.optionRerollGoldCost);
    if ((S.lastState?.gold ?? 0) < cost) {
        Game.EmitSound("General.NoGold");
        return;
    }
    S.bfBulkConfirmPending = false;
    Game.EmitSound("General.ButtonClick");
    GameEvents.SendCustomGameEventToServer("ot_body_forge_reroll_options", {
        expected_rev: bf.rev,
    });
}

function triggerBuyTokenScore(): void {
    if (!canOpenBodyForgeNow()) return;
    const bf = S.lastBodyForgeData;
    const cost = Math.max(1, bf?.score_token_cost ?? BALANCE_UI.bodyForge.scorePerForgeToken);
    const buysMax = Math.max(0, bf?.score_token_buys_max ?? BALANCE_UI.bodyForge.maxScoreTokenBuysPerAct);
    const buysLeft =
        typeof bf?.score_token_buys_left === "number" ? Math.max(0, bf.score_token_buys_left) : buysMax;
    const curScore = Math.max(0, bf?.score_balance ?? S.lastState?.timewarp_score ?? 0);
    if (curScore < cost || (buysMax > 0 && buysLeft <= 0)) {
        Game.EmitSound("General.NoGold");
        return;
    }
    S.bfBulkConfirmPending = false;
    Game.EmitSound("General.Buy");
    GameEvents.SendCustomGameEventToServer("ot_body_forge_buy_token_score", {});
}

function triggerBulkStep(): void {
    if (!canOpenBodyForgeNow()) return;
    const bf = S.lastBodyForgeData;
    const freeTokens = bf?.free_tokens ?? 0;
    const optionsOpen = bf?.options_open === 1;
    if (bf?.mastery_pending === 1 || bf?.reserved_focus || (!optionsOpen && freeTokens <= 0)) {
        Game.EmitSound("General.NoGold");
        return;
    }
    if (!S.bfBulkConfirmPending) {
        S.bfBulkConfirmPending = true;
        const seq = ++S.bfBulkConfirmSeq;
        Game.EmitSound("ui_generic_button_click");
        renderBodyForge(S.lastBodyForgeData, true);
        tSched(5.0, () => {
            if (S.bfBulkConfirmPending && S.bfBulkConfirmSeq === seq) {
                S.bfBulkConfirmPending = false;
                renderBodyForge(S.lastBodyForgeData, true);
            }
        });
        return;
    }
    S.bfBulkConfirmPending = false;
    Game.EmitSound("General.Buy");
    GameEvents.SendCustomGameEventToServer("ot_body_forge_bulk", {
        expected_rev: bf?.rev ?? 0,
    });
    renderBodyForge(S.lastBodyForgeData, true);
}

export function initBodyForgeEvents(): void {
    P.bfHeatTicks.forEach((tick, i) => {
        if (tick) tick.style.marginLeft = `${(heatThresholds[i + 1] / maxHeat * 100).toFixed(2)}%`;
    });
    uiCfg.otSetBodyForgeOpen = (open: boolean) => {
        setBodyForgeOpen(open);
    };

    P.bfCloseBtn?.SetPanelEvent("onactivate", () => setBodyForgeOpen(false));
    P.openForgeBtn?.SetPanelEvent("onactivate", () => setBodyForgeOpen());
    P.heroExtraForgeBtn?.SetPanelEvent("onactivate", () => setBodyForgeOpen());
    P.heroStatsToggleBtn?.SetPanelEvent("onactivate", () => setHeroExtraStatsOpen());
    P.heroStatsToggleBtn?.SetPanelEvent("oncontextmenu", () => {
        if (S.bodyForgeOpen) {
            setBodyForgeOpen(false);
        } else if (canOpenBodyForgeNow()) {
            setBodyForgeOpen(true);
        }
    });
    P.heroExtraCloseBtn?.SetPanelEvent("onactivate", () => setHeroExtraStatsOpen(false));
    bindTooltipTitle(P.heroStatsToggleBtn, () => [
        "额外属性",
        "左键查看主帅属性，右键打开锻体 [N]。",
    ]);
    bindTooltipTitle(P.openForgeBtn, () => [
        `锻体 [N] · 锻体令 ×${Math.max(0, S.lastBodyForgeData?.free_tokens ?? 0)}`,
        "消耗锻体令强化主帅。锻体是主帅获得经验的唯一途径。",
    ]);
    bindTooltipTitle(P.heroExtraForgeBtn, () => [
        `锻体 [N] · 锻体令 ×${Math.max(0, S.lastBodyForgeData?.free_tokens ?? 0)}`,
        "点击打开或收起锻体 [N]。",
    ]);

    const hasFocusedTextEntry = (): boolean => {
        const hud = findDotaHudRoot();
        const chat = hud?.FindChildTraverse("HudChat");
        return !!(chat && chat.IsValid() && (chat.BHasClass("Active") || chat.BHasKeyFocus()));
    };
    const nHandlers = (uiCfg.__otHotkeyHandlers ??= {}) as Record<string, (() => void) | undefined>;
    const nBound = (uiCfg.__otHotkeyBound ??= {}) as Record<string, boolean>;
    nHandlers["N"] = () => {
        if (hasFocusedTextEntry()) return;
        if (S.bodyForgeOpen) {
            setBodyForgeOpen(false);
            return;
        }
        if (canOpenBodyForgeNow()) {
            setBodyForgeOpen(true);
        }
    };
    const nCmd = ((uiCfg as Record<string, unknown>).__otKeyCmdN as string | undefined) || "OtKey_N";
    (uiCfg as Record<string, unknown>).__otKeyCmdN = nCmd;
    Game.CreateCustomKeyBind("N", `+${nCmd}`);
    if (!nBound["N"]) {
        nBound["N"] = true;
        Game.AddCommand(
            `+${nCmd}`,
            () => {
                const fn = (uiCfg.__otHotkeyHandlers as Record<string, (() => void) | undefined> | undefined)?.["N"];
                if (typeof fn === "function") fn();
            },
            "",
            0,
        );
        Game.AddCommand(`-${nCmd}`, () => {}, "", 0);
    }
    const heroExtraBreakdownTip = (): [string, string] | null => {
        if (!S.lastHeroExtraSnap) renderHeroExtraStatsCard(false);
        const snap = S.lastHeroExtraSnap;
        return snap ? [snap.tooltipTitle, snap.tooltipBodyHtml] : null;
    };
    bindTooltipTitle(P.heroExtraGrid, heroExtraBreakdownTip);
    bindTooltipTitle(P.heroExtraSub, heroExtraBreakdownTip);

    P.bfFreeRollBtn?.SetPanelEvent("onactivate", triggerFreeRoll);
    P.bfRerollGoldBtn?.SetPanelEvent("onactivate", triggerRerollOptionsGold);
    P.bfBuyScoreBtn?.SetPanelEvent("onactivate", triggerBuyTokenScore);
    P.bfBulkBtn?.SetPanelEvent("onactivate", triggerBulkStep);
    P.bfBulkCancelBtn?.SetPanelEvent("onactivate", () => {
        S.bfBulkConfirmPending = false;
        Game.EmitSound("ui_generic_button_click");
        renderBodyForge(S.lastBodyForgeData, true);
    });
    setText(P.bfCapRules, BF_CAP_REF_RULES_TEXT);

    bindTooltipTitle(P.bfRerollGoldBtn, () => {
        const bf = S.lastBodyForgeData;
        const cost = Math.max(0, bf?.reroll_gold_cost ?? BALANCE_UI.bodyForge.optionRerollGoldCost);
        return [
            `刷新属性 · ${goldText(cost)} 金`,
            "只重抽未保留的属性，不消耗锻体令，刷新后需重新标记保留。",
        ];
    });
    bindTooltipTitle(P.bfBuyScoreBtn, () => {
        const bf = S.lastBodyForgeData;
        const cost = Math.max(1, bf?.score_token_cost ?? BALANCE_UI.bodyForge.scorePerForgeToken);
        const buysMax = Math.max(0, bf?.score_token_buys_max ?? BALANCE_UI.bodyForge.maxScoreTokenBuysPerAct);
        const buysLeft =
            typeof bf?.score_token_buys_left === "number" ? Math.max(0, bf.score_token_buys_left) : buysMax;
        const bal = Math.max(0, bf?.score_balance ?? S.lastState?.timewarp_score ?? 0);
        const capLine = buysMax > 0 ? `<br>本幕还可兑换 <b>${buysLeft}/${buysMax}</b> 枚` : "";
        return [
            `兑换锻体令 · 可用 ${bal} 分`,
            `每枚锻体令需 ${cost} 分。${capLine}`,
        ];
    });
    bindTooltipTitle(P.bfCapRefStrip, () => {
        const bf = S.lastBodyForgeData;
        const freeProc = Math.max(0, Math.floor(bf?.free_reforges_proc ?? 0));
        return ["传说奖励", `本局额外返还锻体令已触发 ${freeProc} 次。`];
    });

    hydrateForgeFamilyButtons();
    P.bfPrefs.forEach((button, idx) => {
        button?.SetPanelEvent("onactivate", () => sendForgeStyle("preference", idx));
        bindTooltipTitle(button, () => {
            const family = forgeSettings.forgeFamilies[idx];
            if (!family) return null;
            const names = family.stats.map(id => BF_STAT_SPEC_BY_ID[id as OtBodyForgeStatId]?.labelZh).join("、");
            return [`锻体偏好 · ${family.name}`, idx === 0 ? "按主属性和生存需求推荐，不另加偏好。" :
                `有 ${forgeSettings.focusOfferChance}% 的概率优先从${names}中抽取 1 项，跳过重复或已达上限的属性。<br>偏好也影响批量锻体，切换时不刷新当前选项。`];
        });
    });
    bindTooltipTitle(P.bfMasteryBadge, () => {
        const bf = S.lastBodyForgeData;
        const lines = forgeSettings.masteryNames.map((name, i) => {
            const active = ((bf?.mastery_mask ?? 0) & (1 << i)) !== 0;
            const progress = !active ? "" : i === 2 ? `（已连续 ${bf?.streak_common ?? 0} 次）` :
                i === 3 ? `（已选 ${bf?.distinct_stats ?? 0} 种）` : "";
            return `${active ? "已选 · " : ""}<b>${name}</b>  ${masteryText[i].join("，")}${progress}`;
        });
        return [`锻体 ${forgeSettings.masteryThresholds.join("、")} 次各选 1 项专长`, lines.join("<br>")];
    });
    bfChoices.forEach((dom, idx) => {
        dom.root?.SetPanelEvent("onactivate", () => {
            if (S.lastBodyForgeData?.mastery_pending) sendForgeStyle("mastery", idx);
            else triggerChooseOption(idx);
        });
        dom.root?.SetPanelEvent("oncontextmenu", () => {
            if (S.lastBodyForgeData?.mastery_pending === 1) return;
            sendForgeStyle("retain", idx);
        });
        bindTooltipTitle(dom.root, () => {
            const bf = S.lastBodyForgeData;
            if (bf?.mastery_pending) return [forgeSettings.masteryNames[idx], masteryText[idx].join("，")];
            const opt = bf?.options?.[String(idx)];
            if (!opt) return null;
            const rar = RARITY_UI[opt.rarity] ?? RARITY_UI.common;
            const multVal = forgeMultipliers[rar.idx];
            const fixedXp = Math.max(
                0,
                Math.round(bf?.fixed_xp_per_forge ?? BALANCE_UI.bodyForge.fixedXpPerForge),
            );
            const lines: string[] = [];
            const stat = BODY_FORGE_STAT_MAP_UI[opt.stat_a];
            const statDesc = BF_STAT_SPEC_BY_ID[opt.stat_a]?.descZh;
            if (statDesc) lines.push(statDesc);
            if (opt.specialized) lines.push(`本次数值已含专精加成 ${forgeSettings.specialtyBonusPct}%。`);
            const leg = opt.leg_id ? BODY_FORGE_LEGENDARY_MAP_UI[opt.leg_id] : undefined;
            const legDesc = leg && opt.leg_val !== undefined && opt.leg_val !== leg.val
                ? formatBodyForgeLegendaryDescZh({ ...leg, val: opt.leg_val })
                : opt.leg_id ? BF_LEGENDARY_DESC_BY_ID[opt.leg_id] : undefined;
            if (legDesc) lines.push(`<font color='#FFE39B'>${legDesc}</font>`);
            if ((bf?.cmd_level ?? 0) < MAX_COMMANDER_LEVEL) lines.push(`另得 ${fixedXp} 点主帅经验，满级后停止获取。`);
            if (bf && (bf.mastery_mask & 1)) lines.push(bf.retained_option === idx ?
                "右键取消保留。" : "右键保留此项，下一次刷新时不重抽。");
            return [`${stat.zhName} · ${rar.labelZh} ×${multVal}`, lines.join("<br>")];
        });
    });

    bindStatLegendTooltip(P.bfLegendPill);

    bindTooltipTitle(P.bfRealmBadge, () => {
        const bf = S.lastBodyForgeData;
        const forges = Math.max(0, bf?.total_forges ?? 0);
        const cmdLv = Math.max(1, Math.min(MAX_COMMANDER_LEVEL, Math.floor(bf?.cmd_level ?? startingCommanderLevel)));
        const fixedXp = Math.max(
            0,
            Math.round(bf?.fixed_xp_per_forge ?? BALANCE_UI.bodyForge.fixedXpPerForge),
        );
        return [
            `主帅 ${cmdLv} 级 · 已锻体 ${forges} 次`,
            cmdLv >= MAX_COMMANDER_LEVEL ? "主帅已满级。继续锻体仍能获得强化。" :
                `锻体是主帅获得经验的唯一途径。每次最多获得 ${fixedXp} 点固定经验，额外经验只补足满级所需的差额。`,
        ];
    });

    bindTooltipTitle(P.bfHeatBar, () => {
        const fTier = S.lastBodyForgeData?.furnace_tier ?? 1;
        const ladder = heatThresholds.map((v, i) => `${fmtTierZh(i + 1)} ${v} 次`).join(" · ");
        const [m0, m1, m2, m3] = forgeMultipliers;
        return [
            `锻体 ${fmtTierZh(fTier)} · 累计次数升阶`,
            `${ladder}<br>倍率：普通 ×${m0} · 稀有 ×${m1} · 史诗 ×${m2} · 传说 ×${m3}（传说附 1 项特效）。每 ${forgeSettings.epicPityRolls} 抽保底史诗或传说（含刷新）。`,
        ];
    });

    bindTooltipTitle(P.bfTokenPill, () => [
        `锻体令 ×${S.lastBodyForgeData?.free_tokens ?? 0}`,
        "每次锻体消耗 1 枚。可领取关卡奖励或用积分兑换。",
    ]);

    bindTooltipTitle(P.bfBulkBtn, () => [
        "批量锻体 · 再次点击确认",
        "按主属性、定位和偏好自动选择强化，跳过多余经验。遇到专长选择或定向锻体时暂停。",
    ]);

    const resolveAttrConversionPreview = (
        bfExt: NetworkedData<OtBodyForgeNetTable> | null | undefined,
    ): {
        hasStats: boolean;
        primIdx: number;
        primLabelZh: string;
        strVal: number;
        agiVal: number;
        intVal: number;
        attrSpellAmpPct: number;
        attrItemPotencyPct: number;
    } => {
        const primIdx = Math.max(0, Math.min(3, Math.floor(bfExt?.cmd_primary_attr ?? 0)));
        const primNames = ["力量", "敏捷", "智力", "全才"];
        const hasStats = typeof bfExt?.cmd_scaling_str === "number";
        const strVal = bfExt?.cmd_scaling_str ?? 0;
        const agiVal = bfExt?.cmd_scaling_agi ?? 0;
        const intVal = bfExt?.cmd_scaling_int ?? 0;
        const attrSpellAmpPct = bfExt?.attr_spell_amp_pct ??
            (hasStats ? computeAttrSpellAmpPct(primIdx, strVal, agiVal, intVal) : 0);
        const attrItemPotencyPct = bfExt?.attr_item_potency_pct ??
            (hasStats ? computeAttrItemPotencyPct(primIdx, strVal, agiVal, intVal) : 0);
        return {
            hasStats,
            primIdx,
            primLabelZh: primNames[primIdx] || "力量",
            strVal,
            agiVal,
            intVal,
            attrSpellAmpPct,
            attrItemPotencyPct,
        };
    };

    bfStats.forEach((cell, idx) => {
        const spec = BF_STAT_SPECS[idx];
        if (!spec) return;
        setText(cell.name, spec.labelZh);
        bindTooltipTitle(cell.root, () => {
            const bfExt = S.lastBodyForgeData;
            const ledger = bfExt?.ledger as Record<string, string | undefined> | undefined;
            const val =
                ledger?.[spec.id] ||
                (spec.id === "buff_duration" && typeof bfExt?.eff_buff_dur_pct === "number"
                    ? `+${fmtDec1(bfExt.eff_buff_dur_pct)}%`
                    : spec.id === "debuff_duration" && typeof bfExt?.eff_debuff_dur_pct === "number"
                      ? `+${fmtDec1(bfExt.eff_debuff_dur_pct)}%`
                      : spec.defaultVal);
            const extraLines: string[] = [spec.descZh];
            if (spec.id === "str" || spec.id === "agi" || spec.id === "int") {
                const p = resolveAttrConversionPreview(bfExt);
                const statAttrIdx = spec.id === "str" ? 0 : spec.id === "agi" ? 1 : 2;
                const weights = ATTR_SCALING_WEIGHTS_GEN;
                const weight = p.primIdx === 3 ? weights.univ : p.primIdx === statAttrIdx ? weights.prim : weights.off;
                const weightNote = `${p.primLabelZh}主帅 · ${spec.labelZh}按 ${fmtInt(weight * 100)}% 计入转化`;
                if (p.hasStats) {
                    extraLines.push(
                        `投入属性（力量 ${fmtDec1(p.strVal)}、敏捷 ${fmtDec1(p.agiVal)}、智力 ${fmtDec1(p.intVal)}）：技强 <font color='#96C6EE'><b>+${fmtDec1(p.attrSpellAmpPct)}%</b></font> · 器威 <font color='#ECCE86'><b>+${fmtDec1(p.attrItemPotencyPct)}%</b></font>`,
                    );
                } else {
                    extraLines.push(
                        `额外属性转化：技强 <font color='#96C6EE'><b>+${fmtDec1(p.attrSpellAmpPct)}%</b></font> · 器威 <font color='#ECCE86'><b>+${fmtDec1(p.attrItemPotencyPct)}%</b></font>`,
                    );
                }
                extraLines.push(`<font color='#C4B08B'>${weightNote}</font>`);
            } else if (spec.id === "xp") {
                const cmdLv = Math.max(1, Math.min(MAX_COMMANDER_LEVEL, Math.floor(bfExt?.cmd_level ?? startingCommanderLevel)));
                const fixedXp = Math.max(
                    0,
                    Math.round(bfExt?.fixed_xp_per_forge ?? BALANCE_UI.bodyForge.fixedXpPerForge),
                );
                const curXp = Math.max(0, Math.floor(bfExt?.cmd_cur_xp ?? 0));
                const lvStart = Math.max(0, Math.floor(bfExt?.cmd_level_start_xp ?? 0));
                const nextLv = Math.max(lvStart, Math.floor(bfExt?.cmd_next_level_xp ?? lvStart));
                if (cmdLv >= MAX_COMMANDER_LEVEL) {
                    extraLines.push(`主帅已满 <b>${MAX_COMMANDER_LEVEL} 级</b>，不再获得经验。`);
                } else if (nextLv > lvStart) {
                    extraLines.push(
                        `主帅 <b>${cmdLv} 级</b>（本级进度 ${Math.max(0, curXp - lvStart)}/${nextLv - lvStart}）· 每次锻体固定 +${fixedXp} 经验`,
                    );
                } else {
                    extraLines.push(`主帅 <b>${cmdLv} 级</b> · 每次锻体固定 +${fixedXp} 经验`);
                }
            } else if (spec.id === "buff_duration") {
                const rawB = bfExt?.raw_buff_dur_pct ?? 0;
                const effB = bfExt?.eff_buff_dur_pct ?? 0;
                if (rawB > 0) extraLines.push(`累计 +${fmtDec1(rawB)}% → 生效 +${fmtDec1(effB)}%（上限 ${fmtInt(BALANCE_UI.bodyForge.durationCapPct)}%）`);
            } else if (spec.id === "debuff_duration") {
                const rawD = bfExt?.raw_debuff_dur_pct ?? 0;
                const effD = bfExt?.eff_debuff_dur_pct ?? 0;
                if (rawD > 0) extraLines.push(`累计 +${fmtDec1(rawD)}% → 生效 +${fmtDec1(effD)}%（上限 ${fmtInt(BALANCE_UI.bodyForge.durationCapPct)}%）`);
            }
            return [`${spec.labelZh} · ${val}`, extraLines.join("<br>")];
        });
    });

    if (P.bodyForgeModal) {
        const closeOnEsc = (): void => {
            if (!S.bodyForgeOpen) return;
            setBodyForgeOpen(false);
        };
        $.RegisterKeyBind(P.bodyForgeModal, "key_escape", closeOnEsc);
        P.bodyForgeModal.SetPanelEvent("oncancel", closeOnEsc);
    }
}
