/**
 * Reason-keyed `EF_NODRAW` (32) bitmask lease manager backed by `UnitStateSoA.noDrawMask[eIdx]`.
 * Zero per-entity Lua tables; prevents overlapping park/reset visibility releases.
 */

import { UnitStateSoA, uEntIdx } from "./unit_state_soa";

const EF_NODRAW = 32 as EntityEffects;

export const NODRAW_BIT_PARKED = 1 << 0;
export const NODRAW_BIT_RESET = 1 << 1;

interface NoDrawCapableEntity extends CBaseEntity {
    AddNoDraw?: () => void;
    RemoveNoDraw?: () => void;
}

interface NoDrawReasonInternState {
    bitsByReason: Record<string, number | undefined>;
    nextBitIndex: number;
}

function getOrCreateNoDrawIntern(): NoDrawReasonInternState {
    const g = globalThis as unknown as { __slNoDrawReasonIntern?: NoDrawReasonInternState };
    if (g.__slNoDrawReasonIntern === undefined) {
        g.__slNoDrawReasonIntern = {
            bitsByReason: {
                parked: NODRAW_BIT_PARKED,
                reset: NODRAW_BIT_RESET,
            },
            nextBitIndex: 2,
        };
    }
    return g.__slNoDrawReasonIntern;
}

function lookupReasonBit(reason: string): number {
    if (reason === "parked") return NODRAW_BIT_PARKED;
    if (reason === "reset") return NODRAW_BIT_RESET;
    return getOrCreateNoDrawIntern().bitsByReason[reason] ?? 0;
}

function internReasonBit(reason: string): number {
    const fast = lookupReasonBit(reason);
    if (fast !== 0) {
        return fast;
    }
    const st = getOrCreateNoDrawIntern();
    const bitIdx = st.nextBitIndex <= 28 ? st.nextBitIndex : 28;
    if (st.nextBitIndex <= 28) {
        st.nextBitIndex = bitIdx + 1;
    }
    const bit = 1 << bitIdx;
    st.bitsByReason[reason] = bit;
    return bit;
}

export function acquireNoDraw(ent: CBaseEntity | undefined, reason: string): void {
    if (!IsServer() || reason === "") {
        return;
    }
    const eIdx = uEntIdx(ent);
    if (eIdx < 0 || ent === undefined) {
        return;
    }
    const bit = internReasonBit(reason);
    const prevMask = UnitStateSoA.noDrawMask[eIdx] ?? 0;
    if ((prevMask & bit) !== 0) {
        return;
    }
    UnitStateSoA.noDrawMask[eIdx] = prevMask | bit;
    if (prevMask === 0) {
        const cap = ent as NoDrawCapableEntity;
        if (cap.AddNoDraw !== undefined) {
            cap.AddNoDraw();
        } else {
            ent.AddEffects(EF_NODRAW);
        }
    }
}

export function releaseNoDraw(ent: CBaseEntity | undefined, reason: string): void {
    if (!IsServer() || reason === "") {
        return;
    }
    const eIdx = uEntIdx(ent);
    if (eIdx < 0 || ent === undefined) {
        return;
    }
    const bit = lookupReasonBit(reason);
    if (bit === 0) {
        return;
    }
    const prevMask = UnitStateSoA.noDrawMask[eIdx] ?? 0;
    if ((prevMask & bit) === 0) {
        return;
    }
    const nextMask = prevMask & ~bit;
    UnitStateSoA.noDrawMask[eIdx] = nextMask;
    if (nextMask === 0) {
        const cap = ent as NoDrawCapableEntity;
        if (cap.RemoveNoDraw !== undefined) {
            cap.RemoveNoDraw();
        } else {
            ent.RemoveEffects(EF_NODRAW);
        }
    }
}

export function releaseAllNoDraw(ent: CBaseEntity | undefined): void {
    if (!IsServer() || ent === undefined || ent.IsNull()) {
        return;
    }
    const eIdx = uEntIdx(ent);
    if (eIdx >= 0) {
        UnitStateSoA.noDrawMask[eIdx] = 0;
    }
    const cap = ent as NoDrawCapableEntity;
    if (cap.RemoveNoDraw !== undefined) {
        cap.RemoveNoDraw();
    } else {
        ent.RemoveEffects(EF_NODRAW);
    }
}

export function hasNoDraw(ent: CBaseEntity | undefined): boolean {
    if (!IsServer()) {
        return false;
    }
    const eIdx = uEntIdx(ent);
    if (eIdx < 0) {
        return false;
    }
    return (UnitStateSoA.noDrawMask[eIdx] ?? 0) !== 0;
}
