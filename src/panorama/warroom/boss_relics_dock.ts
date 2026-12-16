// Layer 2: Passive 3-Slot Boss Relics Dock & Static 17-Relic Picker (`warroom/boss_relics_dock.ts`)

import { BOSS_RELIC_BY_RELIC_UID, type BossRelic } from "../../vscripts/shared/boss_relics";
import {
    readCommanderPotencyFracsUi,
    renderItemTooltipText,
    setItemIconWithRelic,
} from "../shared/item_tooltip_shared";
import { tryLocalizeAbilityToken } from "../shared/mutator_ui_shared";
import {
    bindTooltipTitle,
    cls as fCls,
    refreshActiveHover,
    setText as fText,
    show as fShow,
    vals,
} from "../shared/ui_helpers";
import { FP, RELIC_SLOT_COUNT, S, relicOpts, relicSlots } from "./dom_and_state";

function readRelicArray(raw: unknown): string[] {
    if (!raw) return [];
    if (Array.isArray(raw)) return raw.map((v) => String(v ?? ""));
    return vals(raw as Record<string, string>).map((v) => String(v ?? ""));
}

function getActiveSlots(): [string, string, string] {
    const raw = readRelicArray(S.lastRelics?.slots);
    return [raw[0] || "", raw[1] || "", raw[2] || ""];
}

function getOwnedRelics(): BossRelic[] {
    const uids = readRelicArray(S.lastRelics?.owned);
    const out: BossRelic[] = [];
    const seen: Record<string, true> = {};
    for (let i = 0; i < uids.length; i++) {
        const uid = uids[i];
        if (!uid || seen[uid]) continue;
        const meta = BOSS_RELIC_BY_RELIC_UID[uid];
        if (!meta) continue;
        seen[uid] = true;
        out.push(meta);
    }
    return out;
}

function formatRelicTooltip(relic: BossRelic, extraHint: string): [string, string] {
    const [nonAttr, attr] = readCommanderPotencyFracsUi(S.lastBodyForgeData);
    const raw = tryLocalizeAbilityToken(relic.itemName, "Description");
    const body = renderItemTooltipText(raw, relic.itemName, nonAttr, attr, "dock") || relic.summaryZh;
    const footer = extraHint ? `<br><font color='#98AEBE'>${extraHint}</font>` : "";
    return [`${relic.nameZh} · ${relic.bossNameZh}`, `${body}${footer}`];
}

export function closeRelicPicker(): void {
    if (!S.relicPickerOpen) return;
    S.relicPickerOpen = false;
    fShow(FP.relicPickerPop, false);
    fText(FP.dockRelicPickBtnLbl, "配置");
    for (let i = 0; i < RELIC_SLOT_COUNT; i++) {
        fCls(relicSlots[i].btn, "Selected", false);
    }
}

export function renderBossRelicsDock(force = false): void {
    if (S.lootMode || (!force && !S.drawerOpen)) {
        closeRelicPicker();
        return;
    }
    const slots = getActiveSlots();
    const owned = getOwnedRelics();
    let equippedCount = 0;
    for (let i = 0; i < RELIC_SLOT_COUNT; i++) {
        if (slots[i] && BOSS_RELIC_BY_RELIC_UID[slots[i]]) equippedCount++;
    }
    fText(FP.dockRelicCount, `${equippedCount}/${RELIC_SLOT_COUNT}`);
    fText(FP.dockRelicOwnedLbl, `已拥有 ${owned.length}`);
    fText(FP.dockRelicPickBtnLbl, S.relicPickerOpen ? "收起" : "配置");

    const inCombat = S.curPhase === "COMBAT";
    fText(
        FP.dockRelicHint,
        inCombat ? "战斗中仅可查看已装备遗物" : "左键选槽装配 · 右键卸下 · 被动独立生效",
    );

    for (let i = 0; i < RELIC_SLOT_COUNT; i++) {
        const v = relicSlots[i];
        const uid = slots[i];
        const meta = uid ? BOSS_RELIC_BY_RELIC_UID[uid] : undefined;
        fCls(v.btn, "Occupied", !!meta);
        fCls(v.btn, "Selected", S.relicPickerOpen && S.selectedRelicSlot === i);
        if (meta) {
            setItemIconWithRelic(v.img, meta.itemName);
            fShow(v.img, true);
            fText(v.name, meta.nameZh);
        } else {
            setItemIconWithRelic(v.img, "");
            fShow(v.img, false);
            fText(v.name, "空槽");
        }
    }

    fShow(FP.relicPickerPop, S.relicPickerOpen && !S.lootMode && S.drawerOpen);
    if (!S.relicPickerOpen) return;

    fText(FP.relicPickerTitle, `装配首领遗物 · 遗物 ${S.selectedRelicSlot + 1}`);
    const slotHasRelic = !!slots[S.selectedRelicSlot] && !!BOSS_RELIC_BY_RELIC_UID[slots[S.selectedRelicSlot]];
    fShow(FP.relicPickerClearBtn, !inCombat && slotHasRelic);
    fShow(FP.relicPickerEmpty, owned.length === 0);

    for (let i = 0; i < relicOpts.length; i++) {
        const opt = relicOpts[i];
        const meta = owned[i];
        fShow(opt.btn, !!meta);
        if (!meta) continue;
        const equippedAt = slots.indexOf(meta.relicUid);
        setItemIconWithRelic(opt.img, meta.itemName);
        fText(opt.name, meta.nameZh);
        fText(opt.state, equippedAt >= 0 ? `槽位 ${equippedAt + 1}` : meta.bossNameZh);
        fCls(opt.btn, "EquippedHere", equippedAt === S.selectedRelicSlot);
        fCls(opt.btn, "EquippedOther", equippedAt >= 0 && equippedAt !== S.selectedRelicSlot);
        if (opt.btn) opt.btn.enabled = !inCombat;
    }
    refreshActiveHover();
}

function sendEquipRelic(relicUid: string, slotIndex: 0 | 1 | 2): void {
    if (S.curPhase === "COMBAT") {
        Game.EmitSound("General.CastFail_InvalidTarget_Hero");
        return;
    }
    Game.EmitSound(relicUid ? "General.Buy" : "ui_generic_button_click");
    GameEvents.SendCustomGameEventToServer("ot_cmd_equip_boss_relic", {
        relic_uid: relicUid,
        slot_index: slotIndex,
    });
}

export function initBossRelicsDockEvents(): void {
    FP.dockRelicPickBtn?.SetPanelEvent("onactivate", () => {
        if (S.lootMode) return;
        S.relicPickerOpen = !S.relicPickerOpen;
        Game.EmitSound(S.relicPickerOpen ? "Shop.PanelUp" : "Shop.PanelDown");
        renderBossRelicsDock(true);
    });

    FP.relicPickerCloseBtn?.SetPanelEvent("onactivate", () => {
        closeRelicPicker();
        Game.EmitSound("Shop.PanelDown");
    });

    FP.relicPickerClearBtn?.SetPanelEvent("onactivate", () => {
        sendEquipRelic("", S.selectedRelicSlot);
    });

    relicSlots.forEach((v, idx) => {
        const slotIdx = idx as 0 | 1 | 2;
        v.btn?.SetPanelEvent("onactivate", () => {
            if (S.lootMode) return;
            if (S.relicPickerOpen && S.selectedRelicSlot === slotIdx) {
                closeRelicPicker();
                Game.EmitSound("Shop.PanelDown");
                return;
            }
            S.selectedRelicSlot = slotIdx;
            S.relicPickerOpen = true;
            Game.EmitSound("ui_select_arrow");
            renderBossRelicsDock(true);
        });
        v.btn?.SetPanelEvent("oncontextmenu", () => {
            if (S.lootMode || S.curPhase === "COMBAT") return;
            const slots = getActiveSlots();
            if (!slots[slotIdx]) return;
            sendEquipRelic("", slotIdx);
        });
        bindTooltipTitle(v.btn, () => {
            const uid = getActiveSlots()[slotIdx];
            const meta = uid ? BOSS_RELIC_BY_RELIC_UID[uid] : undefined;
            if (!meta) {
                return [`遗物槽 ${slotIdx + 1}（空）`, "点击打开已拥有首领遗物列表进行装配。"];
            }
            return formatRelicTooltip(meta, "左键更换遗物 · 右键卸下");
        });
    });

    relicOpts.forEach((opt, idx) => {
        opt.btn?.SetPanelEvent("onactivate", () => {
            if (S.curPhase === "COMBAT") return;
            const meta = getOwnedRelics()[idx];
            if (!meta) return;
            const slots = getActiveSlots();
            if (slots[S.selectedRelicSlot] === meta.relicUid) {
                sendEquipRelic("", S.selectedRelicSlot);
            } else {
                sendEquipRelic(meta.relicUid, S.selectedRelicSlot);
            }
        });
        bindTooltipTitle(opt.btn, () => {
            const meta = getOwnedRelics()[idx];
            if (!meta) return null;
            const equippedAt = getActiveSlots().indexOf(meta.relicUid);
            const hint =
                equippedAt === S.selectedRelicSlot
                    ? "当前已装备在此槽位，点击卸下。"
                    : equippedAt >= 0
                      ? `当前在槽位 ${equippedAt + 1}，点击移至槽位 ${S.selectedRelicSlot + 1}。`
                      : `点击装配至遗物槽 ${S.selectedRelicSlot + 1}。`;
            return formatRelicTooltip(meta, hint);
        });
    });
}
