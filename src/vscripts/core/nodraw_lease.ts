/**
 * Reason-keyed `EF_NODRAW` bitmask lease manager backed by `UnitStateSoA.noDrawMask[eIdx]`
 * (`0` per-entity Lua hash tables; prevents premature `RemoveNoDraw()` across overlapping systems).
 */

import { UnitStateSoA, uEntIdx } from "./unit_state_soa";
import { syncUnitVisibility } from "../units/unit_dresser";

const EF_NODRAW = 32 as EntityEffects;

export const NODRAW_BIT_BANISHED = 1 << 0;
export const NODRAW_BIT_SKIN_WAIT = 1 << 1;
export const NODRAW_BIT_POST_SPAWN_HERO = 1 << 2;
export const NODRAW_BIT_FUR_ARMY = 1 << 3;

/**
 * The rotating visual shares normal visibility leases through syncUnitVisibility.
 * Change only the opacity of the original creature mesh and keep its hitboxes,
 * hull and status bar.
 */
export function setBoggBodyOpacity(body: CDOTA_BaseNPC, alpha: number): void {
    if (!IsServer() || body.IsNull()) return;
    body.SetRenderMode(alpha === 255 ? 0 : 1);
    body.SetRenderAlpha(alpha);
    const idx = uEntIdx(body);
    if (UnitStateSoA.boggRoll[idx]?.body === body) syncUnitVisibility(body, (UnitStateSoA.noDrawMask[idx] ?? 0) !== 0);
}

interface NoDrawCapableEntity extends CBaseEntity {
    AddNoDraw?: () => void;
    RemoveNoDraw?: () => void;
}

interface NoDrawReasonInternState {
    bitsByReason: Record<string, number | undefined>;
    nextBitIndex: number;
}

function getOrCreateNoDrawIntern(): NoDrawReasonInternState {
    const g = globalThis as unknown as { __otNoDrawReasonIntern?: NoDrawReasonInternState };
    if (g.__otNoDrawReasonIntern === undefined) {
        g.__otNoDrawReasonIntern = {
            bitsByReason: {
                banished: NODRAW_BIT_BANISHED,
                skin_wait: NODRAW_BIT_SKIN_WAIT,
                post_spawn_hero: NODRAW_BIT_POST_SPAWN_HERO,
                fur_army_hidden: NODRAW_BIT_FUR_ARMY,
            },
            nextBitIndex: 4,
        };
    }
    return g.__otNoDrawReasonIntern;
}

function lookupReasonBit(reason: string): number {
    if (reason === "banished") return NODRAW_BIT_BANISHED;
    if (reason === "skin_wait") return NODRAW_BIT_SKIN_WAIT;
    if (reason === "post_spawn_hero") return NODRAW_BIT_POST_SPAWN_HERO;
    if (reason === "fur_army_hidden") return NODRAW_BIT_FUR_ARMY;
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
        syncUnitVisibility(ent, true);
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
        syncUnitVisibility(ent, false);
    }
}

export function hasNoDrawLease(ent: CBaseEntity | undefined, reason: string): boolean {
    if (!IsServer() || reason === "") {
        return false;
    }
    const eIdx = uEntIdx(ent);
    if (eIdx < 0) {
        return false;
    }
    const bit = lookupReasonBit(reason);
    if (bit === 0) {
        return false;
    }
    return ((UnitStateSoA.noDrawMask[eIdx] ?? 0) & bit) !== 0;
}

export function clearAllNoDraw(ent: CBaseEntity | undefined): void {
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
    syncUnitVisibility(ent, false);
}
