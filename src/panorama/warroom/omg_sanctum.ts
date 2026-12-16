// Layer 2: [F7] 9-Slot Persistent Commander Loadout Dock (`warroom/omg_sanctum.ts`)

import { selectLootTarget } from "./ability_loot";
import { BALANCE_UI } from "../generated/balance_ui_generated";
import { startingCommanderLevel } from "../generated/campaign_ui_generated";
import {
    formatAutoLevelCurve,
    getAutoLevelCurve,
    isAutoLevelScheduleMode,
    resolveNextAutoLevelForSlot,
    resolveSlotLevelMode,
    type SlotLevelMode,
} from "../shared/omg_auto_level";
import {
    bindTooltipTitle,
    cls as fCls,
    hideAbilityAndTitleTooltips,
    refreshActiveHover,
    setHero,
    setImg as fImg,
    setPanelEnum,
    setText as fText,
    show as fShow,
    showEntityOrAbilityTooltip,
    showTitleTextTooltip,
    fmtTierZh,
} from "../shared/ui_helpers";
import {
    FP,
    GENERATED_HERO_BIRTH_ABILITY_META,
    S,
    SLOT_IDS,
    bindSkillHover,
    fAbilOrFallbackImg,
    getMutationVariantById,
    hideOmgHoverCard,
    loadoutCards,
    populateAndShowOmgHoverCard,
    resetSlotDragGhost,
    resolveAbilityIconUri,
    resolveAbilityLabel,
    resolveBaseAbilityLabel,
} from "./dom_and_state";

function isOmgSlotEmpty(s: NetworkedData<OtOmgSlotPayload> | undefined): boolean {
    return !s || !(s.ability_name || "").trim();
}

function resolveDockSlotMode(s: NetworkedData<OtOmgSlotPayload>): SlotLevelMode {
    const birthMeta =
        GENERATED_HERO_BIRTH_ABILITY_META[s.ability_name] ??
        (s.base_ability ? GENERATED_HERO_BIRTH_ABILITY_META[s.base_ability] : undefined);
    return resolveSlotLevelMode(s, birthMeta?.scalesWithHeroLevel);
}

export function highlightTargetDockSlot(targetSid: OmgSlotId | null): void {
    for (const sid of SLOT_IDS) {
        fCls(loadoutCards[sid].wrap, "CompatTarget", targetSid !== null && sid === targetSid);
    }
}

function canReorderPair(a: OmgSlotId, b: OmgSlotId): boolean {
    if (a === b || a === "INNATE_0" || b === "INNATE_0" || S.lootMode) return false;
    const sa = S.lastOmgData?.slots?.[a];
    const sb = S.lastOmgData?.slots?.[b];
    if (!sa || !sb || sa.unlocked !== 1 || sb.unlocked !== 1) return false;
    if (sa.slot_origin === "EMPTY" || sb.slot_origin === "EMPTY") return false;
    if (sa.category !== sb.category) return false;
    if (sa.category !== "INNATE" && (isOmgSlotEmpty(sa) || isOmgSlotEmpty(sb))) return false;
    if (isOmgSlotEmpty(sa) && isOmgSlotEmpty(sb)) return false;
    return true;
}

function markReorderTargets(source: OmgSlotId | null): void {
    for (const sid of SLOT_IDS) {
        fCls(loadoutCards[sid].wrap, "ReorderCandidate", source !== null && canReorderPair(source, sid));
    }
}

function hasUnlockedReorderPeer(sid: OmgSlotId): boolean {
    for (const other of SLOT_IDS) {
        if (other !== sid && canReorderPair(sid, other)) return true;
    }
    return false;
}

export function renderForgeMarketAndLoadout(force: boolean): void {
    const omg = S.lastOmgData;
    if (!omg) return;
    if (!force && !S.drawerOpen) return;

    const cmdHero = omg.commander_hero || S.lastStateData?.commander_hero || "";
    const cmdLv = S.lastStateData?.commander_level ?? startingCommanderLevel;
    setHero(FP.dockHeroImg, cmdHero);
    fText(FP.dockCmdTitleLbl, `主帅 · ${cmdLv} 级`);

    markReorderTargets(S.dragSourceSlotId ?? S.reorderArmedSlotId);

    if (S.lootMode) {
        fText(FP.forgeSigHint, "金框标出选中的槽位。");
    } else if (S.reorderArmedSlotId) {
        const armHk = omg.slots?.[S.reorderArmedSlotId]?.hotkey || S.reorderArmedSlotId;
        fText(FP.forgeSigHint, `已选 [${armHk}]，点亮起的槽位交换，再点原位取消。`);
    } else {
        fText(FP.forgeSigHint, `拖动同类技能换位，右键设为招牌。`);
    }

    for (const sid of SLOT_IDS) {
        const v = loadoutCards[sid];
        const s = omg.slots ? omg.slots[sid] : undefined;
        fCls(v.wrap, "Selected", !S.lootMode && S.userExplicitlySelectedSlot && sid === S.selectedSlotId);
        fCls(v.wrap, "ReorderArmed", sid === S.reorderArmedSlotId);
        if (!s) continue;

        const unlocked = s.unlocked === 1;
        const isEmptyOrigin = s.slot_origin === "EMPTY";
        const isBirth = s.is_birth === 1;
        const isExtra = s.slot_origin === "EXTRA";

        fCls(v.wrap, "NormalLockedSlot", !unlocked);
        fShow(v.sigBtn, unlocked && !isEmptyOrigin && !!s.ability_name && (!S.lootMode || s.is_signature === 1));
        if (v.sigBtn) v.sigBtn.hittest = !S.lootMode;
        const isSig = unlocked && s.is_signature === 1;
        fCls(v.sigBtn, "IsSignature", isSig);
        fText(v.sigLbl, "招");
        fText(v.key, s.hotkey || sid);

        fCls(v.wrap, "IsExtraFreeformSlot", isExtra);
        fCls(v.wrap, "EmptyBirthSlot", unlocked && isEmptyOrigin);
        fCls(v.wrap, "EmptyDockSocket", !unlocked || isEmptyOrigin || isOmgSlotEmpty(s));
        fCls(v.wrap, "IsPassiveSkill", unlocked && !isEmptyOrigin && (s.is_passive === 1 || s.category === "INNATE"));

        if (!unlocked || isEmptyOrigin || !s.ability_name) {
            fAbilOrFallbackImg(v.abil, v.icon, "", "");
            fCls(v.originBadge, "FullMutBadge", false);
            fShow(v.originBadge, false);
            fShow(v.ceil, true);
            fCls(v.wrap, "IsMutated", false);
            const emptyName = isEmptyOrigin
                ? "无先天技能"
                : s.category === "BASIC"
                  ? "基础技能"
                  : s.category === "ULTIMATE"
                    ? "终极技能"
                    : "被动槽";
            const emptyCeil = isEmptyOrigin
                ? "固定"
                : s.category === "BASIC"
                  ? "待装入 [D]"
                  : s.category === "ULTIMATE"
                    ? "待装入 [F]"
                    : "战利品装入";
            fText(v.name, emptyName);
            fText(v.lv, isEmptyOrigin ? "—" : "");
            fText(v.ceil, emptyCeil);
            continue;
        }

        const baseAb = (s.base_ability || s.ability_name || "").trim();
        const iconAb = baseAb || s.ability_name;
        const isMut = s.is_mutated === 1 && !!s.ability_name;
        const slotVar = isMut ? getMutationVariantById(s.variant_id) : undefined;

        fCls(v.wrap, "IsMutated", isMut);

        const mode = resolveDockSlotMode(s);
        fAbilOrFallbackImg(v.abil, v.icon, iconAb, s.icon_uri || resolveAbilityIconUri(iconAb));
        fText(v.name, resolveBaseAbilityLabel(s.ability_name, s.label, "空槽", baseAb));
        fText(
            v.lv,
            !s.ability_name
                ? ""
                : sid === "INNATE_0"
                  ? mode === "AUTO_INNATE"
                      ? "随级"
                      : "固定"
                  : `${s.current_level}/${s.max_level}`,
        );

        setPanelEnum(v.originBadge, "__otOriginCls", isMut ? "OriginMut" : isBirth ? "OriginUnmutated" : "OriginCross");
        fCls(v.originBadge, "FullMutBadge", isMut);
        fText(v.originBadge, isMut ? slotVar?.familyCn ?? "改造" : "未改造");
        fShow(v.originBadge, true);
        fText(v.ceil, sid === "INNATE_0" ? "先天" : isBirth ? "初始" : fmtTierZh(s.current_tier));
        fShow(v.ceil, !isMut);
    }

    if (force) refreshActiveHover();
}

export function hoverDockSlotById(sid: OmgSlotId): void {
    const v = loadoutCards[sid];
    const s = S.lastOmgData?.slots?.[sid];
    if (!s || !v?.btn) return;
    if (s.unlocked === 1 && s.slot_origin === "EMPTY") {
        hideOmgHoverCard();
        showTitleTextTooltip(
            v.btn,
            `无先天技能`,
            "此槽位固定。其他被动槽仍可使用。",
        );
        return;
    }
    if (s.unlocked === 1 && s.ability_name) {
        const baseAb = (s.base_ability || s.ability_name || "").trim();
        const isMut = s.is_mutated === 1;
        const slotVar = isMut ? getMutationVariantById(s.variant_id) : undefined;

        if (GameUI.IsAltDown()) {
            hideOmgHoverCard();
            showEntityOrAbilityTooltip(v.btn, s.ability_name, S.lastStateData?.commander_entindex ?? -1);
            return;
        }

        hideAbilityAndTitleTooltips(v.btn);
        const slotTitle = resolveAbilityLabel(
            s.ability_name,
            s.label,
            "空槽",
            isMut ? s.variant_id : undefined,
            baseAb,
        );
        const mode = resolveDockSlotMode(s);
        const cmdLv = S.lastStateData?.commander_level ?? startingCommanderLevel;
        const sigAmp = BALANCE_UI.omg.signatureAmpPct;
        const sigNote = s.is_signature === 1 ? ` · 招牌 +${sigAmp}%` : "";
        let subtitle: string;
        if (sid === "INNATE_0") {
            const innateKind = mode === "AUTO_INNATE" ? "先天技能 · 随主帅升级" : "先天技能 · 固定数值";
            subtitle = `[${s.hotkey}] ${innateKind}${sigNote}`;
        } else if (isAutoLevelScheduleMode(mode)) {
            const curve = getAutoLevelCurve(mode);
            const curveStr = formatAutoLevelCurve(curve, s.max_level);
            const nextLv = resolveNextAutoLevelForSlot(s, cmdLv, curve);
            const autoNote =
                s.current_level === 0 && nextLv > 0
                    ? `自动升级 ${curveStr} 级（${nextLv} 级解锁）`
                    : `自动升级 ${curveStr} 级`;
            const origin = `${s.category === "INNATE" ? "被动槽" : "技能战利品"} · ${fmtTierZh(s.current_tier)}`;
            subtitle = `[${s.hotkey}] ${s.current_level}/${s.max_level} 级 · ${origin} · ${autoNote}${sigNote}`;
        } else {
            const originSummary =
                s.is_birth === 1 ? "初始技能" : `技能战利品 · ${fmtTierZh(s.current_tier)}`;
            subtitle = `[${s.hotkey}] ${s.current_level}/${s.max_level} 级 · ${originSummary}${sigNote}`;
        }
        populateAndShowOmgHoverCard({
            anchor: v.btn,
            isDockSlot: true,
            abilityName: s.ability_name,
            baseAbilityName: baseAb,
            explicitIconUri: s.icon_uri,
            title: slotTitle,
            subtitle,
            isMutated: isMut,
            isPassive: s.is_passive === 1,
            variant: slotVar,
            quoteText: S.lootMode
                ? sid === "INNATE_0" ? "先天技能只能在集市添加或更换改造" : "点击亮起的槽位预览替换结果"
                : s.is_signature ? "右键取消招牌" : `右键设为招牌技能 (+${sigAmp}%)`,
            altHintText: "按住 Alt 查看原技能",
        });
    } else {
        hideOmgHoverCard();
        const title = s.category === "BASIC"
            ? `基础技能槽 [${s.hotkey}]`
            : s.category === "ULTIMATE"
              ? `终极技能槽 [${s.hotkey}]`
              : `被动槽 [${s.hotkey}]`;
        const basicCurve = formatAutoLevelCurve(BALANCE_UI.omg.autoLevelBasicLevels);
        const ultCurve = formatAutoLevelCurve(BALANCE_UI.omg.autoLevelUltimateLevels);
        const passiveCurve = formatAutoLevelCurve(BALANCE_UI.omg.autoLevelPassiveLevels);
        const desc = s.category === "BASIC"
            ? `战后可装入任意基础技能，无需技能点，主帅 ${basicCurve} 级自动升级。`
            : s.category === "ULTIMATE"
              ? `战后可装入任意终极技能，无需技能点，主帅 ${ultCurve} 级自动升级。`
              : `战后可装入基础被动，无需技能点，主帅 ${passiveCurve} 级自动升级。`;
        showTitleTextTooltip(v.btn, title, desc);
    }
}

export function initOmgSanctumEvents(): void {
    for (const sid of SLOT_IDS) {
        const v = loadoutCards[sid];
        if (v.btn) {
            v.btn.SetDraggable(true);

            $.RegisterEventHandler("DragStart", v.btn, (_panel, settings) => {
                const s = S.lastOmgData?.slots?.[sid];
                const ghost = FP.slotDragGhost;
                if (
                    !s ||
                    s.unlocked !== 1 ||
                    s.slot_origin === "EMPTY" ||
                    !hasUnlockedReorderPeer(sid) ||
                    !ghost ||
                    !ghost.IsValid()
                ) {
                    return false;
                }
                hideOmgHoverCard();
                S.dragSourceSlotId = sid;
                markReorderTargets(sid);
                const iconAb = (s.base_ability || s.ability_name || "").trim();
                const imgUri =
                    s.icon_uri ||
                    resolveAbilityIconUri(iconAb) ||
                    (iconAb ? `s2r://panorama/images/spellicons/${iconAb}_png.vtex` : "") ||
                    "s2r://panorama/images/hud/facets/innate_icon_large_png.vtex";
                fImg(ghost, imgUri);
                fShow(ghost, true);
                settings.displayPanel = ghost;
                settings.offsetX = 28;
                settings.offsetY = 28;
                settings.removePositionBeforeDrop = false;
                return true;
            });

            $.RegisterEventHandler("DragEnter", v.btn, () => {
                if (S.dragSourceSlotId && canReorderPair(S.dragSourceSlotId, sid)) fCls(v.wrap, "DragHover", true);
                return true;
            });

            $.RegisterEventHandler("DragLeave", v.btn, () => {
                fCls(v.wrap, "DragHover", false);
                return true;
            });

            $.RegisterEventHandler("DragDrop", v.btn, () => {
                fCls(v.wrap, "DragHover", false);
                const src = S.dragSourceSlotId;
                S.dragSourceSlotId = null;
                if (src && canReorderPair(src, sid)) {
                    S.reorderArmedSlotId = null;
                    S.selectedSlotId = sid;
                    Game.EmitSound("ui_select_arrow");
                    GameEvents.SendCustomGameEventToServer("ot_omg_reorder_slots", { slot_a: src, slot_b: sid });
                    renderForgeMarketAndLoadout(true);
                }
                return true;
            });

            $.RegisterEventHandler("DragEnd", v.btn, () => {
                resetSlotDragGhost();
                markReorderTargets(S.reorderArmedSlotId);
                return true;
            });
        }

        v.btn?.SetPanelEvent("onactivate", () => {
            const s = S.lastOmgData?.slots?.[sid];
            if (!s || s.unlocked !== 1) return;
            if (S.lootMode) {
                selectLootTarget(sid);
                return;
            }

            if (GameUI.IsAltDown() && s.ability_name) {
                S.reorderArmedSlotId = null;
                Game.EmitSound("ui_select_blue");
                GameEvents.SendCustomGameEventToServer("ot_omg_set_signature", { slot_id: sid });
                return;
            }

            const src = S.reorderArmedSlotId ?? (GameUI.IsShiftDown() ? S.selectedSlotId : null);
            if (src && src !== sid && canReorderPair(src, sid)) {
                S.reorderArmedSlotId = null;
                S.selectedSlotId = sid;
                Game.EmitSound("ui_select_arrow");
                GameEvents.SendCustomGameEventToServer("ot_omg_reorder_slots", { slot_a: src, slot_b: sid });
                renderForgeMarketAndLoadout(true);
                return;
            }

            if (s.slot_origin === "EMPTY") return;
            S.reorderArmedSlotId = S.reorderArmedSlotId !== sid && hasUnlockedReorderPeer(sid) ? sid : null;
            S.selectedSlotId = sid;
            S.userExplicitlySelectedSlot = true;
            Game.EmitSound("ui_generic_button_click");
            renderForgeMarketAndLoadout(true);
        });

        v.btn?.SetPanelEvent("oncontextmenu", () => {
            const s = S.lastOmgData?.slots?.[sid];
            if (S.lootMode || !s || s.unlocked !== 1 || !s.ability_name) return;
            S.reorderArmedSlotId = null;
            Game.EmitSound("ui_select_blue");
            GameEvents.SendCustomGameEventToServer("ot_omg_set_signature", { slot_id: sid });
        });

        v.sigBtn?.SetPanelEvent("onactivate", () => {
            const s = S.lastOmgData?.slots?.[sid];
            if (S.lootMode || !s || s.unlocked !== 1 || !s.ability_name) return;
            Game.EmitSound("ui_select_blue");
            GameEvents.SendCustomGameEventToServer("ot_omg_set_signature", { slot_id: sid });
        });
        bindTooltipTitle(v.sigBtn, () => {
            const s = S.lastOmgData?.slots?.[sid];
            if (!s || s.unlocked !== 1 || !s.ability_name) return null;
            const action = s.is_signature === 1 ? "点击取消" : "点击设为招牌，可免费切换";
            return [s.is_signature === 1 ? "当前招牌技能" : "设为招牌技能",
                `伤害、治疗、护盾等可强化数值提高 <font color='#FFD978'>${BALANCE_UI.omg.signatureAmpPct}%</font>。${action}。`];
        });

        bindSkillHover(
            v.btn,
            () => hoverDockSlotById(sid),
            () => {
                hideOmgHoverCard();
                hideAbilityAndTitleTooltips(v.btn);
            },
        );
    }
}
