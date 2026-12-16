// Layer 2: GPU scaleX() DPS/Taken/Heal Meter & Minimal Prep/Arena Testbar (`tavern/dps_meter.ts`)

import { EDICT_UI_LIST as ALL_EDICTS } from "../generated/campaign_ui_generated";
import { COMMANDER_UID_NAME_MAP } from "../generated/commanders_ui_generated";
import { NON_SPELLICON_ABILITY_FALLBACK_URIS } from "../shared/hud_catalog";
import { setItemIconWithRelic } from "../shared/item_tooltip_shared";
import { goldText, readTable } from "../shared/number_wire";
import {
    OT_STAT_ICONS,
    bindReactiveHover,
    bindStatLegendTooltip,
    bindTooltipTitle,
    cls,
    fmtDmgInt,
    fmtNum,
    fmtSecInt,
    fmtSharePct,
    hideAbilityAndTitleTooltips,
    hideTitleTextTooltip,
    setAbil,
    setAbilWithFallback,
    setHeroOrAbilArt,
    setImg,
    setPanelEnum,
    setScaleX,
    setText,
    show,
    showEntityOrAbilityTooltip,
    showTitleTextTooltip,
} from "../shared/ui_helpers";
import {
    DPS_SUB_ROWS,
    P,
    PHASE_SHORT_LABEL,
    S,
    dpsCommander,
    dpsSubRows,
    uiCfg,
    type DpsSourceEntry,
} from "./dom_and_state";
import {
    closeOtherTavernOverlays,
    focusCommanderUnit,
    getLocalCommanderEntIndex,
    isCombatActive,
    isManualCommanderControl,
    localizeCombatSourceName,
    localizeItemName,
    resolveImage,
    shortUnitName,
} from "./predicates_and_coords";

function formatDpsRowDisplayName(r: NetworkedData<OtCombatStatRowPayload>, includeRole = false): string {
    if (r.key === "commander") {
        const hNpc = r.hero_name || S.lastState?.commander_hero || "";
        const stUid = S.lastState?.selected_commander_uid || "";
        const cm = (stUid ? COMMANDER_UID_NAME_MAP[stUid] : undefined) ?? (hNpc ? COMMANDER_UID_NAME_MAP[hNpc] : undefined);
        if (cm) {
            return includeRole ? `主帅 · ${cm.nameZh}` : cm.nameZh;
        }
        return shortUnitName(r.label) || "主帅";
    }
    return shortUnitName(r.label || "");
}

const SYNTH_SOURCE_LABELS_ZH: Record<string, string> = {
    attack: "普攻",
    summon: "召唤物",
    reflect: "棱镜反伤",
    spell: "技能伤害",
    omnivamp: "全能吸血",
    lifesteal: "普攻吸血",
    spell_lifesteal: "技能吸血",
    vampiric: "生命汲取",
    heal_misc: "其他治疗",
    sovereign_ring: "湮灭新星",
    sovereign_eclipse: "神智之蚀",
};

const SYNTH_SOURCE_ICON_URIS: Record<string, string> = {
    attack: OT_STAT_ICONS.damage.uri,
    summon: OT_STAT_ICONS.summon.uri,
    reflect: OT_STAT_ICONS.barrier.uri,
    spell: OT_STAT_ICONS.spell_amp.uri,
    omnivamp: OT_STAT_ICONS.hp_regen.uri,
    lifesteal: OT_STAT_ICONS.hp_regen.uri,
    spell_lifesteal: OT_STAT_ICONS.hp_regen.uri,
    vampiric: OT_STAT_ICONS.hp_regen.uri,
    heal_misc: OT_STAT_ICONS.hp_regen.uri,
    sovereign_ring: "s2r://panorama/images/spellicons/pugna_nether_blast_png.vtex",
    sovereign_eclipse: "s2r://panorama/images/spellicons/obsidian_destroyer_sanity_eclipse_png.vtex",
};
for (const edict of ALL_EDICTS) {
    const key = "edict_" + edict.id.toLowerCase();
    SYNTH_SOURCE_LABELS_ZH[key] = edict.nameCn;
    const iconUri = resolveImage(edict.icon, "events/aghanim/interface");
    if (iconUri) SYNTH_SOURCE_ICON_URIS[key] = iconUri;
}

function parseCombatSourcesCsv(csv: string | undefined): DpsSourceEntry[] {
    if (!csv) return [];
    const out: DpsSourceEntry[] = [];
    const tokens = csv.split(",");
    for (let i = 0; i < tokens.length; i++) {
        const raw = tokens[i];
        if (!raw) continue;
        const segs = raw.split(":");
        const name = segs[0] || "spell";
        if (segs.length >= 6) {
            if (!segs[1] || !segs[2] || !segs[3] || !segs[4]) continue;
            const phys = Number(segs[1]);
            const mag = Number(segs[2]);
            const pure = Number(segs[3]);
            const hits = Number(segs[4]);
            if (
                !Number.isFinite(phys) ||
                !Number.isFinite(mag) ||
                !Number.isFinite(pure) ||
                !Number.isSafeInteger(hits) ||
                hits < 0
            ) {
                continue;
            }
            const total = phys + mag + pure;
            if (total === 0 || !Number.isFinite(total)) continue;
            const rawKind = segs[5];
            const kind: "a" | "i" | "k" = rawKind === "i" || rawKind === "k" ? rawKind : "a";
            out.push({ name, phys, mag, pure, total, hits, kind });
        }
    }
    return out;
}

function getRowCsvForMode(r: NetworkedData<OtCombatStatRowPayload>, mode: "dealt" | "taken" | "heal"): string {
    if (mode === "taken") return r.taken_csv || "";
    if (mode === "heal") return r.heal_csv || "";
    return r.sources_csv || "";
}

function resolveDpsSourceLabel(rawName: string, kind: "a" | "i" | "k"): string {
    if (kind === "i" || rawName.indexOf("item_") === 0) {
        return localizeItemName(rawName);
    }
    const syn = SYNTH_SOURCE_LABELS_ZH[rawName];
    if (syn) return syn;
    return localizeCombatSourceName(rawName);
}

function renderDpsSubIcon(sub: (typeof dpsSubRows)[number], entry: DpsSourceEntry): void {
    const isItem = entry.kind === "i" || entry.name.indexOf("item_") === 0;
    if (isItem) {
        setItemIconWithRelic(sub.item, entry.name);
        show(sub.item, true);
        setAbil(sub.abil, "");
        show(sub.abil, false);
        setImg(sub.img, "");
        return;
    }
    setItemIconWithRelic(sub.item, "");
    show(sub.item, false);
    const synthUri = SYNTH_SOURCE_ICON_URIS[entry.name];
    if (synthUri) {
        setAbil(sub.abil, "");
        show(sub.abil, false);
        setImg(sub.img, synthUri);
        return;
    }
    setAbilWithFallback(sub.abil, sub.img, entry.name, NON_SPELLICON_ABILITY_FALLBACK_URIS);
}

// The three fills overlap in reverse order. Their right edges are cumulative shares.
function paintShares(bars: (Panel | null)[], first: number, second: number, total: number, denominator: number): void {
    const scale = denominator > 0 ? 1 / denominator : 0;
    setScaleX(bars[0], first * scale);
    setScaleX(bars[1], (first + second) * scale);
    setScaleX(bars[2], total * scale);
}

function shareLabel(value: number, denominator: number): string {
    return denominator > 0 ? fmtSharePct((value / denominator) * 100) : "—";
}

const lastSubRowName: string[] = Array.from({ length: DPS_SUB_ROWS }, () => "");
const lastSubRowKind: string[] = Array.from({ length: DPS_SUB_ROWS }, () => "");

function renderDpsSubBreakdown(
    entries: DpsSourceEntry[],
    denomTotal: number,
    headerTitle: string,
    elapSec: number,
): void {
    S.dpsSubView = entries;
    S.dpsSubDenom = denomTotal;

    show(P.dpsSubWrap, true);
    setText(P.dpsSubTitle, headerTitle);
    const metaRate = elapSec > 0 && S.dpsMode === "dealt" ? ` · ${fmtDmgInt(denomTotal / elapSec)}/秒` : "";
    setText(P.dpsSubMeta, entries.length > 0 ? `${entries.length} 项${metaRate}` : "");
    show(P.dpsSubEmpty, entries.length === 0);

    for (let i = 0; i < DPS_SUB_ROWS; i++) {
        const sub = dpsSubRows[i];
        const e = entries[i];
        const on = !!e && e.total !== 0;
        show(sub.root, on);
        if (!on || !e) continue;
        if (lastSubRowName[i] !== e.name || lastSubRowKind[i] !== e.kind) {
            lastSubRowName[i] = e.name;
            lastSubRowKind[i] = e.kind;
            const isItem = e.kind === "i" || e.name.indexOf("item_") === 0;
            const isSynth = e.kind === "k" || !!SYNTH_SOURCE_LABELS_ZH[e.name];
            cls(sub.root, "ItemKind", isItem);
            cls(sub.root, "SynthKind", !isItem && isSynth);
            renderDpsSubIcon(sub, e);
            setText(sub.name, resolveDpsSourceLabel(e.name, e.kind));
        }
        setText(sub.hits, `×${e.hits}`);
        setText(sub.val, `${fmtDmgInt(e.total)}  ${shareLabel(e.total, S.dpsSubDenom)}`);
        if (S.dpsMode === "heal") paintShares(sub.bar, e.total, 0, e.total, S.dpsSubDenom);
        else paintShares(sub.bar, e.phys, e.mag, e.total, S.dpsSubDenom);
    }
}

export function renderDps(stats: NetworkedData<OtCombatStatsNetTable> | null | undefined): void {
    const rev = stats?.rev;
    const elapRaw = stats?.elapsed_sec ?? 0;
    const revKey = `${stats?.round ?? 0}|${S.dpsMode}|${elapRaw}|${isCombatActive() ? 1 : 0}`;
    if (rev !== undefined && rev > 0 && (rev < S.lastDpsRev || (rev <= S.lastDpsRev && revKey === S.lastDpsKey))) return;
    if (rev !== undefined) S.lastDpsRev = Math.max(S.lastDpsRev, rev);
    S.lastDpsKey = revKey;
    S.lastDpsRound = stats?.round ?? 0;

    const commander = stats?.rows?.commander;
    S.dpsCommander = commander ?? null;
    S.lastDpsElapsedSec = elapRaw;
    show(P.dpsMeter, true);
    setPanelEnum(P.dpsMeter, "__otDpsMode", S.dpsMode === "taken" ? "TakenMode" : S.dpsMode === "heal" ? "HealMode" : "");
    cls(P.dpsTabDealt, "Active", S.dpsMode === "dealt");
    cls(P.dpsTabTaken, "Active", S.dpsMode === "taken");
    cls(P.dpsTabHeal, "Active", S.dpsMode === "heal");
    show(P.dpsKeyDealt, S.dpsMode === "dealt");
    show(P.dpsKeyTaken, S.dpsMode === "taken");
    show(P.dpsKeyHeal, S.dpsMode === "heal");
    const elapsed = elapRaw > 0 ? `  ${fmtSecInt(elapRaw)} 秒` : "";
    setText(P.dpsRound, stats && stats.round > 0 ? `第 ${stats.round} 轮${elapsed}` : "");
    const v = dpsCommander;
    show(v.root, !!commander);
    const modeTitle = S.dpsMode === "taken" ? "承伤明细" : S.dpsMode === "heal" ? "治疗明细" : "输出明细";
    if (!commander) {
        renderDpsSubBreakdown([], 0, modeTitle, elapRaw);
        return;
    }
    const name = formatDpsRowDisplayName(commander);
    setHeroOrAbilArt(v.hero, v.abil, commander.hero_name, commander.icon_name);
    setText(v.name, name);
    const heal = S.dpsMode === "heal";
    const taken = S.dpsMode === "taken";
    const primary = heal ? (commander.healed_total ?? 0) : taken ? commander.taken_total : commander.dealt_total;
    const total = primary + (heal ? (commander.heal_cut_blocked ?? 0) : 0);
    const second = heal ? (commander.heal_cut_blocked ?? 0) : taken ? (commander.taken_reflect ?? 0) : commander.dealt_mag;
    const first = heal || taken ? Math.max(0, total - second) : commander.dealt_phys;
    paintShares(v.bar, first, second, total, total);
    setText(v.val, heal && second > 0 ? `${fmtDmgInt(primary)} + ${fmtDmgInt(second)}` : fmtDmgInt(total));
    const entries = parseCombatSourcesCsv(getRowCsvForMode(commander, S.dpsMode)).slice(0, DPS_SUB_ROWS);
    renderDpsSubBreakdown(entries, primary, modeTitle, elapRaw);
}

export function setDpsMode(mode: "dealt" | "taken" | "heal"): void {
    S.dpsMode = mode;
    S.lastDpsKey = "";
    renderDps(readTable("ot_combat_stats", "live"));
}

function formatDpsRowTooltipLines(): [string, string] | null {
    const r = S.dpsCommander;
    if (!r) return null;
    const elap = S.lastDpsElapsedSec;
    const mode = S.dpsMode;
    const total = (mode === "dealt" ? r.dealt_total : mode === "taken" ? r.taken_total : r.healed_total) ?? 0;
    const rate = elap > 0 ? ` · 每秒 ${fmtDmgInt(total / elap)}` : "";
    const lines: string[] = [];
    if (mode === "heal") {
        lines.push(`实际治疗 ${fmtDmgInt(total)}${rate} · 减疗损失 ${fmtDmgInt(r.heal_cut_blocked || 0)}`);
    } else if (mode === "taken") {
        lines.push(`承伤 ${fmtDmgInt(total)}${rate} · 其中反伤 ${fmtDmgInt(r.taken_reflect || 0)}`);
    } else {
        lines.push(
            `输出 ${fmtDmgInt(total)}${rate}`,
            `物理 ${shareLabel(r.dealt_phys, total)} · 魔法 ${shareLabel(r.dealt_mag, total)} · 纯粹 ${shareLabel(r.dealt_pure, total)}`,
        );
    }
    const parsed = parseCombatSourcesCsv(getRowCsvForMode(r, mode));
    for (let i = 0; i < Math.min(8, parsed.length); i++) {
        const it = parsed[i];
        const type =
            mode === "heal"
                ? ""
                : it.pure >= it.phys && it.pure >= it.mag
                  ? "[纯] "
                  : it.mag >= it.phys
                    ? "[魔] "
                    : "[物] ";
        lines.push(
            `  ${type}${resolveDpsSourceLabel(it.name, it.kind)}  ${fmtDmgInt(it.total)}（${shareLabel(it.total, total)} · ${it.hits} 次）`,
        );
    }
    lines.push("包含召唤物的贡献。点击将镜头移至主帅。");

    return [
        `${formatDpsRowDisplayName(r, true)} · 战报${elap > 0 ? ` · 耗时 ${fmtSecInt(elap)} 秒` : ""}`,
        lines.join("\n"),
    ];
}

function formatDpsSubTooltipFallback(entry: DpsSourceEntry): [string, string] {
    const title = resolveDpsSourceLabel(entry.name, entry.kind);
    const share = shareLabel(entry.total, S.dpsSubDenom);
    const elap = S.lastDpsElapsedSec > 0 ? S.lastDpsElapsedSec : 0;
    const rateTxt = elap > 0 ? ` · ${fmtDmgInt(entry.total / elap)}/秒` : "";
    const kindLbl = S.dpsMode === "taken" ? "承伤" : S.dpsMode === "heal" ? "治疗" : "输出";
    const lines: string[] = [`${kindLbl}总计：${fmtDmgInt(entry.total)}（占 ${share}，共 ${entry.hits} 次）${rateTxt}`];
    if (S.dpsMode !== "heal") {
        const d = entry.total;
        const parts: string[] = [];
        if (entry.phys > 0) parts.push(`物理 ${fmtDmgInt(entry.phys)} (${shareLabel(entry.phys, d)})`);
        if (entry.mag > 0) parts.push(`魔法 ${fmtDmgInt(entry.mag)} (${shareLabel(entry.mag, d)})`);
        if (entry.pure > 0) parts.push(`纯粹 ${fmtDmgInt(entry.pure)} (${shareLabel(entry.pure, d)})`);
        if (parts.length > 0) lines.push(`伤害构成：${parts.join(" · ")}`);
    }
    return [title, lines.join("\n")];
}

export function renderTestbar(st: NetworkedData<OtStateNetTable> | null | undefined): void {
    const phase = st?.phase || "PREP";
    const round = st?.round ?? 1;
    const subphase = st?.combat_subphase || "";
    const phaseCn =
        phase === "COMBAT" && subphase === "BOSS"
            ? "首领战"
            : phase === "COMBAT" && subphase === "HERO"
              ? "英雄战"
              : phase === "COMBAT" && subphase === "CREEP"
                ? "小怪战"
                : phase === "COMBAT" && subphase === "MIRAGE"
                  ? "镜像战"
                  : PHASE_SHORT_LABEL[phase] || phase;
    setText(P.statusRound, `第 ${round} 轮 · ${phaseCn}`);
    setText(P.statusGold, goldText(st?.gold ?? 0));
    setText(P.statusScore, fmtNum(st?.timewarp_score ?? 0));

    const manualOn = isManualCommanderControl();
    cls(P.manualCmBtn, "ManualOn", manualOn);
    setText(P.manualCmLbl, manualOn ? "手动控制" : "自动战斗");

    show(P.prepFightWrap, phase === "PREP");
    cls(P.rightCol, "CombatPhase", phase === "COMBAT");
}

function triggerArenaFight(kind: OtArenaFightKind): void {
    if (S.currentPhase !== "PREP") return;
    closeOtherTavernOverlays("none", { closeNativeShop: true });
    Game.EmitSound("ui_select_blue");
    GameEvents.SendCustomGameEventToServer("ot_start_arena_fight", { kind });
}

export function initDpsAndTestbarEvents(): void {
    const openBazaar = (): void => {
        if (typeof uiCfg.otOpenOmgWarRoomTab === "function") {
            closeOtherTavernOverlays("warRoom", { closeNativeShop: true });
            uiCfg.otOpenOmgWarRoomTab("forge");
        }
    };

    P.scorePill?.SetPanelEvent("onactivate", openBazaar);
    P.openBazaarBtn?.SetPanelEvent("onactivate", openBazaar);
    bindTooltipTitle(P.scorePill, () => ["技能集市积分", "点击打开技能集市 [F7]，购买技能改造或配置首领遗物。"]);
    bindTooltipTitle(P.openBazaarBtn, () => ["技能集市 [F7]", "管理主帅 9 槽位技能改造与 3 槽位首领遗物。"]);
    bindTooltipTitle(P.goldPill, () => ["当前金币", "可用于原版商店 [F4]、锻体刷新与技能战利品。"]);
    bindStatLegendTooltip(P.statLegendBtn);

    P.manualCmBtn?.SetPanelEvent("onactivate", () => {
        Game.EmitSound("ui_generic_button_click");
        GameEvents.SendCustomGameEventToServer("ot_toggle_manual_cm", {
            manual: isManualCommanderControl() ? 0 : 1,
        });
    });
    bindTooltipTitle(P.manualCmBtn, () => [
        isManualCommanderControl() ? "主帅手动控制" : "主帅自动战斗",
        "点击切换战斗中主帅 AI 控制权（自动施法作战或完全手动操作）。",
    ]);

    P.fightCreepBtn?.SetPanelEvent("onactivate", () => triggerArenaFight("CREEP"));
    P.fightHeroBtn?.SetPanelEvent("onactivate", () => triggerArenaFight("HERO"));
    P.fightBossBtn?.SetPanelEvent("onactivate", () => triggerArenaFight("BOSS"));
    bindTooltipTitle(P.fightCreepBtn, () => ["小怪战", "立即在竞技场开启一场小怪波次测试战。"]);
    bindTooltipTitle(P.fightHeroBtn, () => ["英雄战", "立即在竞技场开启一场敌方主帅对决测试战。"]);
    bindTooltipTitle(P.fightBossBtn, () => ["首领战", "立即在竞技场开启一场章节首领对决测试战。"]);

    P.dpsTabDealt?.SetPanelEvent("onactivate", () => {
        Game.EmitSound("ui_generic_button_click");
        setDpsMode("dealt");
    });
    P.dpsTabTaken?.SetPanelEvent("onactivate", () => {
        Game.EmitSound("ui_generic_button_click");
        setDpsMode("taken");
    });
    P.dpsTabHeal?.SetPanelEvent("onactivate", () => {
        Game.EmitSound("ui_generic_button_click");
        setDpsMode("heal");
    });

    bindTooltipTitle(P.dpsLegendRow, () => [
        "战报图例",
        "输出：物理（红）/ 魔法（蓝）/ 纯粹（金）。\n承伤：直接伤害（红）/ 反伤（金）。\n治疗：实际治疗（绿）/ 减疗拦截（紫）。",
    ]);

    dpsCommander.root?.SetPanelEvent("onactivate", () => focusCommanderUnit(true));
    bindTooltipTitle(dpsCommander.root, formatDpsRowTooltipLines);

    dpsSubRows.forEach((sub, idx) => {
        bindReactiveHover(
            sub.root,
            () => {
                const e = S.dpsSubView[idx];
                if (!e || !sub.root) return;
                const isItem = e.kind === "i" || e.name.indexOf("item_") === 0;
                const isSynth = e.kind === "k" || !!SYNTH_SOURCE_LABELS_ZH[e.name];
                if (isItem) {
                    hideTitleTextTooltip(sub.root);
                    $.DispatchEvent("DOTAShowAbilityTooltip", sub.root, e.name);
                    return;
                }
                if (!isSynth) {
                    const cmdEnt = getLocalCommanderEntIndex();
                    hideTitleTextTooltip(sub.root);
                    showEntityOrAbilityTooltip(sub.root, e.name, cmdEnt);
                    return;
                }
                hideAbilityAndTitleTooltips(sub.root);
                const [ttTitle, ttBody] = formatDpsSubTooltipFallback(e);
                showTitleTextTooltip(sub.root, ttTitle, ttBody);
            },
            () => {
                hideAbilityAndTitleTooltips(sub.root);
                hideTitleTextTooltip(sub.root);
            },
        );
    });
}
