import { goldText } from "../shared/number_wire";
import { differenceText } from "../shared/shop_amounts";
// Layer 2: the Commander skill reward shares the Bazaar loadout dock.
import { BALANCE_UI } from "../generated/balance_ui_generated";
import { startingCommanderLevel } from "../generated/campaign_ui_generated";
import { resolveMutatorMeta } from "../shared/mutator_ui_shared";
import { resolveClientRuntimeAbilityName } from "../shared/ability_catalog";
import {
    computeAutoLevelRank,
    computeNextAutoLevel,
    formatAutoLevelCurve,
    formatExtraSlotsAutoRuleShort,
    getAutoLevelCurve,
    isAutoLevelScheduleMode,
    resolveSlotLevelMode,
} from "../shared/omg_auto_level";
import {
    bindTooltipTitle,
    MODAL_CLICK_GUARD_MS,
    cls,
    escHtml,
    hideAbilityAndTitleTooltips,
    refreshActiveHover,
    setAbilWithFallback,
    setHero,
    setPanelEnum,
    setText,
    show,
    showEntityOrAbilityTooltip,
    fmtTierZh,
} from "../shared/ui_helpers";
import {
    FP,
    OMG_ABILITY_MAP,
    S,
    SLOT_IDS,
    bindSkillHover,
    hideOmgHoverCard,
    loadoutCards,
    lootCards,
    populateAndShowOmgHoverCard,
    resolveAbilityDesc,
    resolveBaseAbilityLabel,
} from "./dom_and_state";

type Card = NetworkedData<OtAbilityLootCard>;

export function hasRoundLoot(): boolean {
    const loot = S.lastLoot;
    const st = S.lastStateData;
    return st?.phase === "ABILITY_REWARD" &&
        loot?.pending === 1 && st.round === loot.round && loot.rev > 0 && st.ability_reward_rev === loot.rev &&
        (S.lastOmgData?.rev ?? 0) >= (loot.loadout_rev ?? 0);
}

function canSubmit(): boolean {
    return S.lootMode && S.renderedLootRev === S.lastLoot?.rev && hasRoundLoot() &&
        Date.now() >= S.lootGuardUntilMs;
}

function nextStep(loot: NetworkedData<OtAbilityLootNetTable>): string {
    if (loot.next_phase === "VICTORY") return "查看通关结算";
    return `进入第 ${loot.round + 1} 轮`;
}

function replacementLoss(slot: NetworkedData<OtOmgSlotPayload>): string {
    const mut = slot.is_mutated === 1 ? resolveMutatorMeta(slot.mutator_id ?? "")?.titleCn : "";
    return slot.is_mutated === 1 ? (mut ? `改造 [${mut}]` : "原改造") : "";
}

function cardAt(index: number): Card | undefined {
    return S.lastLoot?.cards?.[String(index)];
}

function eligible(card: Card | undefined, id: OmgSlotId): boolean {
    return id !== "INNATE_0" && card?.targets?.[id] === 1 && S.lastOmgData?.slots?.[id]?.unlocked === 1;
}

function category(card: Card): string {
    if (card.category === "ULTIMATE") return card.passive ? "终极被动" : "终极技能";
    return card.passive ? "基础被动" : "基础技能";
}

function price(gold: number): string {
    return gold > 0 ? `${goldText(gold)} 金` : "免费";
}

function summary(card: Card): string {
    return OMG_ABILITY_MAP[card.ability_name]?.desc || resolveAbilityDesc(card.ability_name, undefined);
}

function previewIncomingRankText(
    card: Card,
    slot: NetworkedData<OtOmgSlotPayload>,
    verboseSpZero: boolean,
): string {
    const mode = resolveSlotLevelMode(slot);
    if (isAutoLevelScheduleMode(mode)) {
        const curve = getAutoLevelCurve(mode);
        const cmdLv = S.lastStateData?.commander_level ?? startingCommanderLevel;
        const fallbackMax =
            card.category === "ULTIMATE"
                ? BALANCE_UI.omg.autoLevelUltimateLevels.length
                : BALANCE_UI.omg.autoLevelBasicLevels.length;
        const cardMaxLv = Math.max(1, OMG_ABILITY_MAP[card.ability_name]?.maxLevel || fallbackMax);
        const cap = Math.min(curve.length, cardMaxLv);
        const inRank = computeAutoLevelRank(cmdLv, cardMaxLv, curve);
        const curveStr = formatAutoLevelCurve(curve, cardMaxLv);
        if (inRank > 0) {
            return `装入即 ${inRank}/${cap} 级 · ${curveStr} 级自动升级`;
        }
        const unlockLv = computeNextAutoLevel(cmdLv, 0, cardMaxLv, curve) || curve[0] || 1;
        return `${unlockLv} 级自动解锁 · ${curveStr} 级`;
    }
    if (mode === "AUTO_INNATE") return "随主帅升级";
    if (mode === "FIXED") return "固定数值";
    if (slot.current_level > 0) return `原技能 ${slot.current_level} 级`;
    return verboseSpZero ? "尚未学习，需加点" : "需加点";
}

function showLootHover(index: number): void {
    const card = cardAt(index);
    const anchor = lootCards[index].root;
    if (!S.lootMode || !card || !anchor || !hasRoundLoot() || S.lastLoot?.loading_index !== undefined) {
        hideOmgHoverCard();
        hideAbilityAndTitleTooltips(anchor);
        return;
    }
    if (GameUI.IsAltDown()) {
        hideOmgHoverCard();
        showEntityOrAbilityTooltip(anchor, resolveClientRuntimeAbilityName(card.ability_name), -1);
        return;
    }
    hideAbilityAndTitleTooltips(anchor);
    const lines: string[] = [];
    for (const id of SLOT_IDS) {
        const slot = S.lastOmgData?.slots[id];
        if (!slot || !eligible(card, id)) continue;
        const isEmpty = !slot.ability_name || card.empty_targets?.[id] === 1;
        const old = isEmpty ? "空槽（新装入）" : resolveBaseAbilityLabel(slot.ability_name, slot.label, "空槽", slot.base_ability);
        const rank = previewIncomingRankText(card, slot, false);
        const lost = replacementLoss(slot);
        const loss = lost ? ` · <font color='#FF978A'>失去${escHtml(lost)}</font>` : "";
        lines.push(`<font color='#B5F5DB'>[${escHtml(slot.hotkey)}]</font> ${escHtml(old)} · ${rank}${loss}`);
    }
    populateAndShowOmgHoverCard({
        anchor,
        isDockSlot: false,
        abilityName: card.ability_name,
        baseAbilityName: card.ability_name,
        abEntOverride: -1 as AbilityEntityIndex,
        explicitIconUri: card.icon_uri,
        title: card.label,
        subtitle: `${fmtTierZh(card.tier)} · ${category(card)} · ${card.role}`,
        isMutated: false,
        isPassive: card.passive === 1,
        variant: undefined,
        slotDeltaHtml: lines.join("<br>"),
        cardSummaryCn: summary(card),
        quoteText: `${price(card.gold)} · 确认后本轮选择结束`,
        altHintText: "按住 Alt 查看原技能",
    });
}

function renderSelection(): void {
    const loot = S.lastLoot;
    if (!loot) return;
    const loading = loot.loading_index !== undefined;
    const card = cardAt(S.lootIndex);
    const id = S.lootTarget;
    const slot = id && eligible(card, id) ? S.lastOmgData?.slots[id] : undefined;
    for (let i = 0; i < lootCards.length; i++) cls(lootCards[i].root, "Chosen", i === S.lootIndex);
    for (const sid of SLOT_IDS) {
        const v = loadoutCards[sid];
        cls(v.wrap, "Eligible", !loading && eligible(card, sid));
        cls(v.wrap, "EmptyTarget", !loading && card?.empty_targets?.[sid] === 1);
        cls(v.wrap, "Destination", slot?.slot_id === sid);
    }

    const shortfall = (card?.gold ?? 0) - S.curPlayerGold;
    const poor = shortfall > 0;
    const missing = poor ? differenceText(card?.gold ?? 0, S.curPlayerGold) : "";
    if (FP.lootConfirm) FP.lootConfirm.enabled = !loading && !!card && !!slot && !poor;
    setText(FP.lootConfirmLbl, loading ? "正在加载技能..." : poor ? `还差 ${missing} 金`
        : slot && card ? `${slot.ability_name ? "确认替换" : "确认装入"} · ${price(card.gold)}` : "确认选择");
    const lost = slot ? replacementLoss(slot) : "";
    cls(FP.lootConsequence, "Warning", !!lost);
    if (loading) {
        setText(FP.lootChange, `正在加载 [${card?.label || "技能"}]，完成后自动装入${slot ? " [" + slot.hotkey + "]" : ""}`);
        setText(FP.lootConsequence, lost ? `替换将失去${lost}。跳过可取消装配。` : "跳过将取消装配，保留现有技能。");
        return;
    }
    if (!card || !slot) {
        setText(FP.lootChange, card ? `已选 [${card.label}] · 请点选亮起的槽位` : "悬停比较技能，按住 Alt 查看原技能");
        setText(
            FP.lootConsequence,
            `${formatExtraSlotsAutoRuleShort()}；初始槽位保留可学等级并退回多余技能点；替换不保留原改造。`,
        );
        return;
    }
    const before = resolveBaseAbilityLabel(slot.ability_name, slot.label, "空槽", slot.base_ability);
    const rank = previewIncomingRankText(card, slot, true);
    const balance = poor ? `还差 ${missing} 金` : `余 ${differenceText(S.curPlayerGold, card.gold)} 金`;
    setText(FP.lootChange, `[${slot.hotkey}] ${before} -> ${card.label} · ${rank} · ${balance}`);
    const warning = lost ? `替换将失去${lost}，无法撤销。` : "";
    setText(FP.lootConsequence, warning || (poor ? "金币不足，可改选或跳过。" : `确认后${nextStep(loot)}。`));
}

export function selectLootTarget(id: OmgSlotId): void {
    if (!hasRoundLoot() || S.lastLoot?.loading_index !== undefined || !eligible(cardAt(S.lootIndex), id)) return;
    S.lootTarget = id;
    Game.EmitSound("ui_select_arrow");
    renderSelection();
}

/** Only update card text and images when the server supplies a matching reward. */
export function renderAbilityLoot(force = false): void {
    const loot = S.lastLoot;
    if (!S.lootMode || !S.drawerOpen || !loot || !hasRoundLoot()) return;
    const newHand = loot.rev !== S.renderedLootRev;
    const loading = loot.loading_index !== undefined;
    if (newHand) {
        S.renderedLootRev = loot.rev;
        S.lootGuardUntilMs = loading ? 0 : Date.now() + MODAL_CLICK_GUARD_MS;
    }
    const cue = loot.next_phase === "VICTORY" ? "本局战斗已结束。" : "先选技能，再点选高亮的槽位。";
    setText(FP.lootHelp, `${cue}确认或跳过后${nextStep(loot)}。`);
    let count = 0;
    for (let i = 0; i < lootCards.length; i++) {
        const v = lootCards[i];
        const card = cardAt(i);
        show(v.root, !!card);
        if (!card) continue;
        count++;
        if (newHand || force) {
            if (v.root) v.root.enabled = !loading;
            setPanelEnum(v.root, "__otLootTier", `Tier${card.tier}`);
            setAbilWithFallback(v.abil, v.icon, card.ability_name, undefined, card.icon_uri);
            setText(v.tier, `${card.featured ? "精选 · " : ""}${fmtTierZh(card.tier)}`);
            setText(v.category, category(card));
            setText(v.name, card.label);
            const hero = OMG_ABILITY_MAP[card.ability_name]?.heroNpc || "";
            setHero(v.hero, hero);
            const source = hero && $.Localize("#" + hero);
            setText(v.role, source && source !== hero && !source.startsWith("#") ? `${source} · ${card.role}` : card.role);
            setText(v.desc, summary(card));
            setText(v.price, price(card.gold));
            cls(v.price, "Free", !card.gold);
        }
        cls(v.price, "Poor", card.gold > S.curPlayerGold);
        const targets = SLOT_IDS.filter(id => eligible(card, id)).map(id => {
            const hk = S.lastOmgData?.slots[id]?.hotkey || id;
            return card.empty_targets?.[id] === 1 ? `${hk}(空)` : hk;
        });
        setText(v.slots, targets.join(" / "));
    }
    setPanelEnum(FP.lootCards, "__otLootCount", `Count${count}`);
    show(FP.lootBank, loot.free_cap > 0);
    setText(FP.lootBank, `免费重抽  ${loot.free_rerolls}/${loot.free_cap}`);
    const free = loot.free_rerolls > 0;
    const available = !loading && (free || (loot.paid_left > 0 && S.curPlayerGold >= loot.reroll_gold));
    if (FP.lootReroll) FP.lootReroll.enabled = available;
    setText(FP.lootRerollLbl, free ? "免费重抽" : loot.paid_left > 0
        ? `重抽 · ${price(loot.reroll_gold)}（余 ${loot.paid_left} 次）` : "重抽已用完");
    const gain = loot.skip_gain;
    const pass = loading ? "取消并跳过" : "跳过";
    setText(FP.lootSkipLbl, gain > 0 ? `${pass} · 免费重抽 +${gain}` : pass);
    renderSelection();
    refreshActiveHover();
}

export function initAbilityLootEvents(): void {
    lootCards.forEach((v, index) => {
        v.root?.SetPanelEvent("onactivate", () => {
            const card = cardAt(index);
            if (!S.lootMode || !card || !hasRoundLoot() || S.lastLoot?.loading_index !== undefined) return;
            S.lootIndex = index;
            const targets = SLOT_IDS.filter(id => eligible(card, id));
            S.lootTarget = targets.length === 1 ? targets[0] : null;
            Game.EmitSound("ui_generic_button_click");
            renderSelection();
        });
        bindSkillHover(v.root, () => showLootHover(index), () => {
            hideOmgHoverCard();
            hideAbilityAndTitleTooltips(v.root);
        });
    });
    FP.lootConfirm?.SetPanelEvent("onactivate", () => {
        const loot = S.lastLoot;
        const card = cardAt(S.lootIndex);
        const id = S.lootTarget;
        if (!loot || !canSubmit() || loot.loading_index !== undefined || !card || !id ||
            !eligible(card, id) || card.gold > S.curPlayerGold) return;
        GameEvents.SendCustomGameEventToServer("ot_ability_loot", {
            action: "pick", rev: loot.rev, index: S.lootIndex, slot_id: id,
        });
    });
    FP.lootSkip?.SetPanelEvent("onactivate", () => {
        if (!S.lastLoot || !canSubmit()) return;
        GameEvents.SendCustomGameEventToServer("ot_ability_loot", { action: "skip", rev: S.lastLoot.rev });
    });
    FP.lootReroll?.SetPanelEvent("onactivate", () => {
        if (!S.lastLoot || !canSubmit() || S.lastLoot.loading_index !== undefined || !FP.lootReroll?.enabled) return;
        Game.EmitSound("ui_select_arrow");
        GameEvents.SendCustomGameEventToServer("ot_ability_loot", { action: "reroll", rev: S.lastLoot.rev });
    });
    bindTooltipTitle(FP.lootSkip, () => {
        const loot = S.lastLoot;
        if (!loot) return null;
        const bank = loot.next_phase !== "VICTORY" && loot.free_cap > 0
            ? `免费重抽可跨轮保留，上限 ${loot.free_cap} 次。` : "";
        return ["保留现有技能", `不消耗金币，直接${nextStep(loot)}。${bank}`];
    });
    bindTooltipTitle(FP.lootReroll, () => {
        const loot = S.lastLoot;
        if (!loot) return null;
        const cost = loot.paid_left > 0
            ? `本轮还可用金币重抽 ${loot.paid_left} 次，下次需 ${goldText(loot.reroll_gold)} 金。`
            : "本轮付费次数已用完。";
        return ["重抽整组技能", `优先使用免费次数。${cost}`];
    });
    bindTooltipTitle(FP.lootOdds, () => {
        const loot = S.lastLoot;
        if (!loot) return null;
        const odds = loot.tier_odds_csv.split(",").map((n, i) => `${fmtTierZh(i + 1)} ${n}%`).join(" · ");
        const floor = loot.featured_min_tier > 0 && cardAt(0)?.featured
            ? `<br>首张精选保底 ${fmtTierZh(loot.featured_min_tier)}。` : "";
        return ["本幕品阶概率", `${odds}${floor}<br>先抽技能类型再抽品阶，空阶概率按比例分摊。`];
    });
}
