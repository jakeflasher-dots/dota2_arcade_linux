// Layer 2: Skill Bazaar offers, prices and receipts (`warroom/timewarp_bazaar.ts`)

import { MUTATOR_PAIR_EFFECT_BY_IDX } from "../../vscripts/shared/ability_mutator_pools_generated";
import { pairedIndex, parseMutationVariantId } from "../../vscripts/shared/omg_mutation_shared";
import { resolveAbilityMeta } from "../shared/ability_catalog";
import { BALANCE_UI } from "../generated/balance_ui_generated";
import { startingCommanderLevel } from "../generated/campaign_ui_generated";
import {
    getAutoLevelCurve,
    isAutoLevelScheduleMode,
    resolveNextAutoLevelForSlot,
    resolveSlotLevelMode,
} from "../shared/omg_auto_level";
import {
    formatConciseMutatorProseHtml,
    resolveMutatorMeta,
} from "../shared/mutator_ui_shared";
import {
    bindStatLegendTooltip,
    bindTooltipTitle,
    canOpenWarRoomInPhase,
    cls as fCls,
    escHtml,
    fmtNum,
    hideAbilityAndTitleTooltips,
    isValidImgUri,
    refreshActiveHover,
    setAbil,
    setImg as fImg,
    setText as fText,
    show as fShow,
    showEntityOrAbilityTooltip,
} from "../shared/ui_helpers";
import {
    FP,
    S,
    SLOT_IDS,
    TW_CELL_COUNT,
    bindSkillHover,
    fAbilOrFallbackImg,
    getMutationVariantById,
    hideOmgHoverCard,
    populateAndShowOmgHoverCard,
    resolveAbilityDesc,
    resolveAbilityIconUri,
    resolveAbilityLabel,
    resolveBaseAbilityLabel,
    twCells,
} from "./dom_and_state";
import { highlightTargetDockSlot } from "./omg_sanctum";

const SHELF_LABEL: Readonly<Record<OtTimewarpMutOfferPayload["shelf_role"], string>> = {
    install: "新增", replace: "更换", synergy: "搭配", featured: "精选", mirage: "镜像奖励",
};

/** Compare live slots at hover time so a purchase or undo updates both gains and losses. */
function pairChangeHtml(offer: OtTimewarpMutOfferPayload): string {
    const slots = S.lastOmgData?.slots;
    if (!slots) return "";
    const before = parseMutationVariantId(slots[offer.target_slot_id]?.variant_id);
    const after = parseMutationVariantId(offer.variant_id);
    const lines: string[] = [];
    for (const key of SLOT_IDS) {
        const slot = slots[key];
        if (!slot || key === offer.target_slot_id || slot.unlocked !== 1) continue;
        const other = parseMutationVariantId(slot.variant_id);
        if (!other?.mutatorIdx) continue;
        const current = before ? pairedIndex(before.mutatorIdx, other.mutatorIdx) : 0;
        const next = after ? pairedIndex(after.mutatorIdx, other.mutatorIdx) : 0;
        const label = escHtml(slot.hotkey);
        const currentEffect = current ? MUTATOR_PAIR_EFFECT_BY_IDX[current] : undefined;
        const nextEffect = next ? MUTATOR_PAIR_EFFECT_BY_IDX[next] : undefined;
        if (current && current !== next && currentEffect) lines.push(`<font color='#F2B8A8'>失去 [${label}] 联动 · ${currentEffect}</font>`);
        if (next && nextEffect) lines.push(`<font color='#8ED8C4'>${current === next ? "保留" : "获得"} [${label}] 联动 · ${nextEffect}</font>`);
    }
    return lines.join("<br>");
}

// The shelf and the loadout are separate NetTables. Never display or activate
// a purchase against a slot whose previous skill has already been replaced.
function equippedOffer(index: number): NetworkedData<OtTimewarpMutOfferPayload> | undefined {
    const offer = S.lastTwData?.mut_grid?.[String(index)];
    if (!offer?.ability_name) return undefined;
    const slot = S.lastOmgData?.slots?.[offer.target_slot_id];
    if (!slot?.ability_name || slot.unlocked !== 1) return undefined;
    return (slot.base_ability || slot.ability_name) === offer.ability_name ? offer : undefined;
}

function currentScore(): number {
    return S.lastTwData?.score_balance ?? S.curPlayerScore;
}

function displayScore(cost?: number): void {
    const balance = currentScore();
    const extra = cost === undefined ? "" : cost > balance
        ? `   还差 ${fmtNum(cost - balance)} 分`
        : `   购买后 ${fmtNum(balance - cost)} 分`;
    fText(FP.twScoreBalLbl, `可用积分  ${fmtNum(balance)}${extra}`);
    fCls(FP.twScoreBalLbl, "Insufficient", cost !== undefined && cost > balance);
}

function isCombatPhaseNow(): boolean {
    return S.curPhase === "COMBAT";
}

function isMirageDuel(): boolean {
    return S.curPhase === "COMBAT" && S.lastStateData?.combat_subphase === "MIRAGE";
}

function resolveAutoUnlockLevelForZeroSlot(slot: NetworkedData<OtOmgSlotPayload> | undefined): number {
    if (!slot || slot.current_level !== 0) return 0;
    const mode = resolveSlotLevelMode(slot);
    if (!isAutoLevelScheduleMode(mode)) return 0;
    const curve = getAutoLevelCurve(mode);
    const cmdLv = S.lastStateData?.commander_level ?? startingCommanderLevel;
    return resolveNextAutoLevelForSlot(slot, cmdLv, curve) || curve[0] || 0;
}

function getMutRefreshState(tw: NetworkedData<OtTimewarpNetTable> | null): { free: number; cost: number } {
    return {
        free: tw?.mut_free_refreshes ?? 0,
        cost: tw?.mut_refresh_cost ?? BALANCE_UI.omg.bazaarTabs.mut.refreshCost,
    };
}

export function renderTimewarpedShelf(force: boolean): void {
    const tw = S.lastTwData;
    if (S.lootMode || (!force && !S.drawerOpen)) return;

    const bal = currentScore();
    displayScore();
    const priceList = BALANCE_UI.omg.bazaarCmdMutScore;
    const locked = isMirageDuel();
    fText(FP.twQuotaHintLbl, locked ? "镜像挑战中不可购买或更换改造" :
        `每个技能限 1 个改造 · 先天/被动槽 ${priceList.INNATE} 分 · 基础 (Q/W/E/D) ${priceList.BASIC} 分 · 终极 (R/F) ${priceList.ULTIMATE} 分 · 更换 ${BALANCE_UI.omg.bazaarCmdMutSwapScore} 分`);

    const { free, cost } = getMutRefreshState(tw);
    const exhausted = tw?.mut_refreshes_left === 0;
    const canRefresh = !locked && !exhausted && (free > 0 || bal >= cost);
    fText(FP.twRefreshLbl, locked ? "挑战中锁定" : exhausted ? "刷新已用完" : free > 0 ? `免费刷新 · 余 ${free} 次` : `刷新 · ${cost} 分`);
    if (FP.twRefreshBtn) FP.twRefreshBtn.enabled = canRefresh;

    const inCombat = isCombatPhaseNow();
    const canUndo = !inCombat && tw?.can_undo_mut === 1;
    fText(FP.twUndoLbl, inCombat ? "战斗中不可撤销" : "撤销购买");
    if (FP.twUndoBtn) FP.twUndoBtn.enabled = canUndo;

    for (let c = 0; c < TW_CELL_COUNT; c++) {
        const vc = twCells[c];
        if (!vc.root) continue;
        const m = equippedOffer(c);
        fShow(vc.root, true);
        fCls(vc.root, "EmptyCell", !m);
        if (!m) {
            vc.root.enabled = false;
            vc.root.hittest = false;
            fCls(vc.root, "MirageChoice", false);
            fCls(vc.root, "Sold", false);
            setAbil(vc.abil, "");
            fShow(vc.abil, false);
            fImg(vc.icon, "");
            fText(vc.tagA, "");
            fText(vc.tagB, "");
            fText(vc.name, "暂无匹配改造");
            fText(vc.desc, "");
            fText(vc.sub, "");
            fText(vc.cost, "");
            fCls(vc.cost, "Poor", false);
            continue;
        }
        vc.root.enabled = !locked && m.sold !== 1;
        vc.root.hittest = true;

        const isMirage = m.shelf_role === "mirage";
        fCls(vc.root, "MirageChoice", m.sold !== 1 && isMirage);
        fCls(vc.root, "Sold", m.sold === 1);
        const shortfall = m.score_cost - bal;
        const poor = m.sold !== 1 && shortfall > 0;
        const price = m.sold === 1 ? (m.purchased ? "已购买" : "不可用") : m.score_cost === 0 ? "免费" : `${fmtNum(m.score_cost)} 分`;
        fText(vc.cost, price);
        fCls(vc.cost, "Poor", poor);

        if (isValidImgUri(m.icon_uri)) {
            setAbil(vc.abil, "");
            fShow(vc.abil, false);
            fImg(vc.icon, m.icon_uri);
        } else {
            fAbilOrFallbackImg(
                vc.abil,
                vc.icon,
                m.ability_name,
                resolveAbilityIconUri(m.ability_name),
            );
        }

        const meta = resolveMutatorMeta(m.mutator_id);
        fText(vc.tagA, m.target_hotkey);
        fText(vc.tagB, SHELF_LABEL[m.shelf_role]);
        const title = m.name || resolveAbilityLabel(m.ability_name, undefined, "技能改造", m.variant_id, m.ability_name);
        fText(vc.name, `${title} · ${resolveBaseAbilityLabel(m.ability_name, undefined)}`);
        const description = meta?.summaryCn || m.desc || resolveAbilityDesc(m.ability_name, undefined, undefined, m.ability_name);
        fText(vc.desc, formatConciseMutatorProseHtml(description, m.mutator_id));
        const slot = S.lastOmgData?.slots?.[m.target_slot_id];
        const special = m.shelf_role !== "install" && m.shelf_role !== "replace";
        const autoUnlockLv = resolveAutoUnlockLevelForZeroSlot(slot);
        const action = locked
            ? "暂不可用"
            : slot?.current_level === 0
              ? autoUnlockLv > 0
                  ? `${autoUnlockLv}级生效`
                  : "加点生效"
              : special
                ? slot?.is_mutated === 1
                    ? "更换"
                    : "新增"
                : "";
        fText(vc.sub, m.sold === 1 ? "" : poor ? `差 ${fmtNum(shortfall)} 分` : action);
        fCls(vc.sub, "Poor", poor);
    }

    refreshActiveHover();
}

export function activateTimewarpedCell(cellIdx: number): void {
    if (!canOpenWarRoomInPhase(S.curPhase) || S.lootMode || isMirageDuel()) return;
    const tw = S.lastTwData;
    const m = equippedOffer(cellIdx);
    if (!m || m.sold === 1) return;
    const bal = currentScore();
    if (bal < m.score_cost) {
        Game.EmitSound("General.NoGold");
        return;
    }
    Game.EmitSound("General.Buy");
    GameEvents.SendCustomGameEventToServer("ot_buy_tw_mut", { cell_index: m.cell_index ?? cellIdx, rev: tw?.offer_rev ?? -1 });
}

export function hoverBazaarCellByIndex(idx: number): void {
    const vc = twCells[idx];
    const m = equippedOffer(idx);
    if (!vc?.root || !m || m.sold === 1) {
        displayScore();
        highlightTargetDockSlot(null);
        hideOmgHoverCard();
        hideAbilityAndTitleTooltips(vc?.root ?? null);
        return;
    }
    highlightTargetDockSlot(m.target_slot_id);
    displayScore(m.score_cost);

    const baseAb = (m.ability_name || "").trim();
    const curSlot = S.lastOmgData?.slots?.[m.target_slot_id];
    const equipped = curSlot?.ability_name || baseAb;
    if (GameUI.IsAltDown() && baseAb) {
        hideOmgHoverCard();
        showEntityOrAbilityTooltip(vc.root, equipped, S.lastStateData?.commander_entindex ?? -1);
        return;
    }
    hideAbilityAndTitleTooltips(vc.root);

    const bal = currentScore();
    const mutVar = m.variant_id ? getMutationVariantById(m.variant_id) : undefined;
    const abMeta = resolveAbilityMeta(baseAb);
    const meta = resolveMutatorMeta(m.mutator_id);
    const offerName = m.name || resolveAbilityLabel(baseAb, undefined, "技能改造", m.variant_id, baseAb);

    const previous = resolveMutatorMeta(curSlot?.mutator_id ?? "")?.titleCn;
    const changes: string[] = [];
    if (previous) changes.push(`更换后移除 <font color='#F2B8A8'>[${escHtml(previous)}]</font>。`);
    if (curSlot?.current_level === 0) {
        const autoUnlockLv = resolveAutoUnlockLevelForZeroSlot(curSlot);
        changes.push(
            autoUnlockLv > 0
                ? `主帅 ${autoUnlockLv} 级自动解锁后改造生效。`
                : "学会此技能后改造生效。",
        );
    }
    const pairs = pairChangeHtml(m);
    if (pairs) changes.push(pairs);
    const role = SHELF_LABEL[m.shelf_role];
    const quoteText = isMirageDuel() ? "镜像挑战中不可购买" : bal < m.score_cost
        ? `积分不足，还差 ${fmtNum(m.score_cost - bal)} 分`
        : m.score_cost === 0 ? "点击免费领取" : `点击购买 · ${fmtNum(m.score_cost)} 分`;

    populateAndShowOmgHoverCard({
        anchor: vc.root,
        isDockSlot: false,
        abilityName: equipped,
        baseAbilityName: baseAb,
        explicitIconUri: m.icon_uri,
        title: offerName,
        subtitle: `${role} · [${m.target_hotkey}] ${abMeta.cnName}`,
        isMutated: true,
        isPassive: abMeta.isPassive ?? false,
        variant: mutVar,
        fallbackMutBadge: m.badge_zh || "技能改造",
        fallbackMutDesc: m.desc,
        slotDeltaHtml: changes.join("<br>"),
        cardSummaryCn: meta?.summaryCn || m.desc || "",
        quoteText,
        altHintText: "按住 Alt 查看原技能",
    });
}

export function initBazaarEvents(): void {
    FP.twUndoBtn?.SetPanelEvent("onactivate", () => {
        if (!canOpenWarRoomInPhase(S.curPhase)) return;
        if (isCombatPhaseNow() || S.lastTwData?.can_undo_mut !== 1) {
            Game.EmitSound("General.CastFail_InvalidTarget_Hero");
            return;
        }
        Game.EmitSound("ui_generic_button_click");
        GameEvents.SendCustomGameEventToServer("ot_revert_tw_mut", { rev: S.lastTwData.offer_rev ?? -1 });
    });
    bindTooltipTitle(FP.twUndoBtn, () => {
        if (isCombatPhaseNow()) {
            return [
                "撤销购买",
                "战斗中购买的改造无法撤销。",
            ];
        }
        const tw = S.lastTwData;
        const canUndo = tw?.can_undo_mut === 1;
        const lbl = (tw?.undo_mut_label || "").trim();
        return canUndo
            ? [
                  lbl || "撤销上次购买的改造",
                  "恢复原改造，全额退还积分。",
              ]
            : [
                  "撤销购买",
                  "暂无可撤销的改造。",
              ];
    });
    FP.twRefreshBtn?.SetPanelEvent("onactivate", () => {
        if (!canOpenWarRoomInPhase(S.curPhase) || isMirageDuel()) return;
        const tw = S.lastTwData;
        const bal = currentScore();
        const { free, cost } = getMutRefreshState(tw);
        if (free <= 0 && bal < cost) {
            Game.EmitSound("General.NoGold");
            return;
        }
        Game.EmitSound("ui_select_arrow");
        GameEvents.SendCustomGameEventToServer("ot_refresh_tw_muts", { rev: tw?.offer_rev ?? -1 });
    });

    bindTooltipTitle(FP.twRefreshBtn, () => {
        if (isMirageDuel()) {
            return [
                "镜像挑战中不可刷新",
                "镜像挑战结束后即可刷新改造。",
            ];
        }
        const tw = S.lastTwData;
        const { free, cost } = getMutRefreshState(tw);
        const freeGrants = BALANCE_UI.omg.bazaarTabs.mut.freeRefreshes;
        const base = BALANCE_UI.omg.bazaarTabs.mut.refreshCost;
        const mults = BALANCE_UI.omg.bazaarRefreshMultipliers;
        const ladder = mults.map((m) => `${Math.floor(base * m)} 分`).join(" → ");
        return [
            free > 0 ? `免费刷新 · 余 ${free} 次` : `刷新 · ${cost} 分`,
            `挑战后送 ${freeGrants} 次免费刷新，之后依次消耗 ${ladder}。<br>` +
                "优先提供适配不同技能与现有联动的改造。",
        ];
    });

    bindTooltipTitle(FP.twScoreBalLbl, () => [
        "积分结算",
        `结算与挑战可获得积分，结余积分享受 ${BALANCE_UI.omg.bazaarInterestPct}% 利息加成。`,
    ]);
    bindStatLegendTooltip(FP.twLegendPill);

    twCells.forEach((vc, idx) => {
        vc.root?.SetPanelEvent("onactivate", () => activateTimewarpedCell(idx));
        bindSkillHover(
            vc.root,
            () => hoverBazaarCellByIndex(idx),
            () => {
                highlightTargetDockSlot(null);
                displayScore();
                hideOmgHoverCard();
                hideAbilityAndTitleTooltips(vc.root);
            },
        );
    });
}
