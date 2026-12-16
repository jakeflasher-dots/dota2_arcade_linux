// Pure shared helpers for OMG 4+2 auto-level schedules and slot level modes (`src/panorama/shared/omg_auto_level.ts`)

import { BALANCE_UI } from "../generated/balance_ui_generated";

export type SlotLevelMode = "SP" | "AUTO_BASIC" | "AUTO_ULT" | "AUTO_PASSIVE" | "AUTO_INNATE" | "FIXED";
type AutoScheduleLevelMode = "AUTO_BASIC" | "AUTO_ULT" | "AUTO_PASSIVE";

export function resolveSlotLevelMode(
    slot: NetworkedData<OtOmgSlotPayload>,
    scalesWithHeroLevel?: boolean,
): SlotLevelMode {
    if (slot.level_mode) return slot.level_mode;
    if (slot.slot_id === "INNATE_0") return scalesWithHeroLevel ? "AUTO_INNATE" : "FIXED";
    if (slot.category === "INNATE") return "AUTO_PASSIVE";
    if (slot.slot_origin === "EXTRA") {
        return slot.category === "ULTIMATE" ? "AUTO_ULT" : "AUTO_BASIC";
    }
    return "SP";
}

export function isAutoLevelScheduleMode(mode: SlotLevelMode): mode is AutoScheduleLevelMode {
    return mode === "AUTO_BASIC" || mode === "AUTO_ULT" || mode === "AUTO_PASSIVE";
}

export function isSlotNonLearnableMode(mode: SlotLevelMode): boolean {
    return mode !== "SP";
}

export function getAutoLevelCurve(mode: AutoScheduleLevelMode): readonly number[] {
    if (mode === "AUTO_ULT") return BALANCE_UI.omg.autoLevelUltimateLevels;
    if (mode === "AUTO_PASSIVE") return BALANCE_UI.omg.autoLevelPassiveLevels;
    return BALANCE_UI.omg.autoLevelBasicLevels;
}

export function formatAutoLevelCurve(milestones: readonly number[], maxLv?: number): string {
    if (milestones.length === 0) return "";
    const cap =
        maxLv !== undefined && maxLv > 0
            ? Math.min(milestones.length, Math.max(1, Math.floor(maxLv)))
            : milestones.length;
    return milestones.slice(0, cap).join("/");
}

export function computeAutoLevelRank(heroLv: number, maxLv: number, milestones: readonly number[]): number {
    const cap = Math.min(milestones.length, Math.max(1, Math.floor(maxLv)));
    let rank = 0;
    for (let i = 0; i < cap; i++) {
        if (heroLv >= milestones[i]) rank = i + 1;
        else break;
    }
    return rank;
}

export function computeNextAutoLevel(
    heroLv: number,
    curRank: number,
    maxLv: number,
    milestones: readonly number[],
): number {
    const cap = Math.min(milestones.length, Math.max(1, Math.floor(maxLv)));
    const effectiveRank = Math.max(0, Math.min(cap, Math.floor(curRank)));
    if (effectiveRank >= cap) return 0;
    for (let i = effectiveRank; i < cap; i++) {
        if (milestones[i] > heroLv) return milestones[i];
    }
    return 0;
}

export function resolveNextAutoLevelForSlot(
    slot: NetworkedData<OtOmgSlotPayload>,
    heroLv: number,
    milestones: readonly number[],
    liveLevelOverride?: number,
): number {
    const curLv = liveLevelOverride !== undefined ? Math.max(0, liveLevelOverride) : slot.current_level;
    if (curLv === slot.current_level && typeof slot.next_auto_level === "number") {
        return slot.next_auto_level;
    }
    const maxLv = Math.max(1, slot.max_level || milestones.length);
    return computeNextAutoLevel(heroLv, curLv, maxLv, milestones);
}

export function formatExtraSlotsAutoRuleShort(): string {
    const basicCurve = formatAutoLevelCurve(BALANCE_UI.omg.autoLevelBasicLevels);
    const ultCurve = formatAutoLevelCurve(BALANCE_UI.omg.autoLevelUltimateLevels);
    const passiveCurve = formatAutoLevelCurve(BALANCE_UI.omg.autoLevelPassiveLevels);
    return basicCurve === passiveCurve
        ? `D/被动 ${basicCurve} 级、F ${ultCurve} 级自动升级（无需技能点）`
        : `D ${basicCurve} 级、被动 ${passiveCurve} 级、F ${ultCurve} 级自动升级（无需技能点）`;
}
