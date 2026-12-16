/**
 * Server-only CM-only (`Player Commander + Mirage`) item ambient particle manager.
 *
 * Event-driven (`0 Hz` polling):
 *  - Syncs from `syncUnitPakItemHooks` (equip/unequip/set swap/Mirage mirror/round deploy),
 *    `grantInnateZeroStatScepterAndShard`, `modifier_ot_tw_sabatons_unholy` toggle, and dresser hooks.
 *  - Shares suspend/restore/teardown lifecycle with `units/unit_dresser.ts` (`nodraw`, offscreen,
 *    transform, re-dress, death, Aegis/round respawn, entity teardown).
 */
import * as SoA from "../core/unit_state_soa";
import { setPfxControlEntAttachment } from "../modifiers/particle_bindings";
import { ACTIVE_ITEM_SLOTS } from "../shared/equipment_slots";
import * as Dresser from "../units/unit_dresser";
import * as Tw from "./ot_timewarped_common";

const IS_SRV = typeof IsServer === "function" && IsServer();

const enum AmbientChannel {
    SCEPTER_AURA = 0,
    SCEPTER_ORB = 1,
    ARMLET_PASSIVE = 2,
    ARMLET_ACTIVE = 3,
    DIFFUSAL = 4,
    MANTA_MAIN = 5,
    MANTA_OFF = 6,
    VANGUARD = 7,
    MOM = 8,
    COUNT = 9,
}

const enum SuspendBit {
    DRESSER = 1,
    DEAD = 2,
}

const REJECT_FLAGS =
    SoA.UnitFlag.OMG_PROXY |
    SoA.UnitFlag.COSMETIC_PROP;
const REJECT_FLAGS2 =
    SoA.UnitFlag2.SPIRIT_BEAR |
    SoA.UnitFlag2.STRONG_ILLUSION;

const VFX_SCEPTER_AURA =
    "particles/econ/events/seasonal_reward_line_fall_2025/scepter_aura_fallrewardline_2025.vpcf";
const VFX_SCEPTER_ORB =
    "particles/econ/items/brewmaster/brewmaster_weapon_ultiscepter/ultiscepter_passive_brewmaster_aghs.vpcf";
const VFX_ARMLET_PASSIVE =
    "particles/econ/items/chaos_knight/chaos_knight_armlet/chaos_knight_armlet_passive.vpcf";
const VFX_ARMLET_ACTIVE =
    "particles/econ/items/chaos_knight/chaos_knight_armlet/chaos_knight_armlet_active.vpcf";
const VFX_DIFFUSAL =
    "particles/econ/items/phantom_lancer/phantom_lancer_diffusal_lance/phantom_lancer_diffusal_lance_passive.vpcf";
const VFX_MANTA_MAIN =
    "particles/econ/items/antimage/antimage_weapon_manta/antimage_blade_primary_manta_passive.vpcf";
const VFX_MANTA_OFF =
    "particles/econ/items/antimage/antimage_weapon_manta/antimage_blade_offhand_manta_passive.vpcf";
const VFX_VANGUARD =
    "particles/econ/items/axe/axe_vanguard_armor/axe_vanguard_passive.vpcf";
const VFX_MOM =
    "particles/econ/items/drow/drow_head_mania/mask_of_madness_active_mania.vpcf";

interface AmbientVfxState {
    readonly desiredMask: Record<number, number | undefined>;
    readonly activeMask: Record<number, number | undefined>;
    readonly suspendMask: Record<number, number | undefined>;
    readonly handles: Record<number, Record<number, ParticleID | undefined> | undefined>;
    readonly scanScratch: Record<string, CDOTA_Item | undefined>;
}

function getOrInitState(): AmbientVfxState {
    const g = globalThis as unknown as { __otItemAmbientVfxState?: AmbientVfxState };
    if (g.__otItemAmbientVfxState === undefined) {
        g.__otItemAmbientVfxState = {
            desiredMask: {},
            activeMask: {},
            suspendMask: {},
            handles: {},
            scanScratch: {},
        };
    }
    return g.__otItemAmbientVfxState;
}

const ST = getOrInitState();

export function isCmAmbientCarrier(unit: CDOTA_BaseNPC | undefined, entIdx?: number): boolean {
    if (!IS_SRV || unit === undefined || unit.IsNull()) return false;
    const idx = entIdx ?? SoA.uEntIdx(unit);
    if (idx < 0) return false;
    const f1 = SoA.UnitStateSoA.flags[idx] ?? 0;
    const f2 = SoA.UnitStateSoA.flags2[idx] ?? 0;
    if ((f1 & REJECT_FLAGS) !== 0 || (f2 & REJECT_FLAGS2) !== 0) return false;
    if ((f1 & SoA.UnitFlag.IS_COMMANDER) === 0 && (f2 & SoA.UnitFlag2.MIRAGE_CLONE) === 0) return false;
    if (
        (typeof unit.IsIllusion === "function" && unit.IsIllusion()) ||
        (typeof unit.IsClone === "function" && unit.IsClone()) ||
        (typeof unit.IsTempestDouble === "function" && unit.IsTempestDouble())
    ) {
        return false;
    }
    return true;
}

function destroyChannelFx(entIdx: number, ch: number, immediate: boolean): void {
    const slot = ST.handles[entIdx];
    if (slot === undefined) return;
    const fx = slot[ch];
    if (fx !== undefined) {
        ParticleManager.DestroyParticle(fx, immediate);
        ParticleManager.ReleaseParticleIndex(fx);
        slot[ch] = undefined;
    }
    const prev = ST.activeMask[entIdx] ?? 0;
    const next = prev & ~(1 << ch);
    ST.activeMask[entIdx] = next !== 0 ? next : undefined;
}

function destroyAllChannelFx(entIdx: number, immediate: boolean): void {
    const slot = ST.handles[entIdx];
    if (slot !== undefined) {
        for (let ch = 0; ch < AmbientChannel.COUNT; ch++) {
            const fx = slot[ch];
            if (fx !== undefined) {
                ParticleManager.DestroyParticle(fx, immediate);
                ParticleManager.ReleaseParticleIndex(fx);
                slot[ch] = undefined;
            }
        }
    }
    ST.activeMask[entIdx] = undefined;
}

function createChannelFx(unit: CDOTA_BaseNPC, ch: number, pos: Vector): ParticleID {
    if (ch === AmbientChannel.SCEPTER_AURA) {
        return ParticleManager.CreateParticle(VFX_SCEPTER_AURA, ParticleAttachment.ABSORIGIN_FOLLOW, unit);
    }
    if (ch === AmbientChannel.SCEPTER_ORB) {
        const fx = ParticleManager.CreateParticle(VFX_SCEPTER_ORB, ParticleAttachment.ABSORIGIN_FOLLOW, unit);
        setPfxControlEntAttachment(fx, 0, unit, "attach_attack1", pos);
        return fx;
    }
    if (ch === AmbientChannel.ARMLET_PASSIVE || ch === AmbientChannel.ARMLET_ACTIVE) {
        const path = ch === AmbientChannel.ARMLET_ACTIVE ? VFX_ARMLET_ACTIVE : VFX_ARMLET_PASSIVE;
        const fx = ParticleManager.CreateParticle(path, ParticleAttachment.ABSORIGIN_FOLLOW, unit);
        // Compiled `chaos_knight_armlet_{passive,active}` dispatches CP0..CP4 via `SetParentControlPointsToChildCP`.
        setPfxControlEntAttachment(fx, 0, unit, "attach_attack1", pos);
        setPfxControlEntAttachment(fx, 1, unit, "attach_attack2", pos);
        setPfxControlEntAttachment(fx, 2, unit, "attach_hand_l", pos);
        setPfxControlEntAttachment(fx, 3, unit, "attach_hand_r", pos);
        setPfxControlEntAttachment(fx, 4, unit, "attach_hitloc", pos);
        return fx;
    }
    if (ch === AmbientChannel.DIFFUSAL) {
        const fx = ParticleManager.CreateParticle(VFX_DIFFUSAL, ParticleAttachment.ABSORIGIN_FOLLOW, unit);
        setPfxControlEntAttachment(fx, 0, unit, "attach_attack1", pos);
        return fx;
    }
    if (ch === AmbientChannel.MANTA_MAIN || ch === AmbientChannel.MANTA_OFF) {
        const isMain = ch === AmbientChannel.MANTA_MAIN;
        const fx = ParticleManager.CreateParticle(
            isMain ? VFX_MANTA_MAIN : VFX_MANTA_OFF,
            ParticleAttachment.ABSORIGIN_FOLLOW,
            unit,
        );
        const att = isMain ? "attach_attack1" : "attach_attack2";
        setPfxControlEntAttachment(fx, 0, unit, att, pos);
        setPfxControlEntAttachment(fx, 4, unit, att, pos);
        ParticleManager.SetParticleControl(fx, 3, Vector(1, 1, 1));
        ParticleManager.SetParticleControl(fx, 15, Vector(255, 255, 255));
        ParticleManager.SetParticleControl(fx, 16, Vector(1, 1, 1));
        return fx;
    }
    if (ch === AmbientChannel.VANGUARD) {
        const fx = ParticleManager.CreateParticle(VFX_VANGUARD, ParticleAttachment.ABSORIGIN_FOLLOW, unit);
        setPfxControlEntAttachment(fx, 0, unit, "attach_eye_l", pos);
        setPfxControlEntAttachment(fx, 1, unit, "attach_eye_r", pos);
        return fx;
    }
    const fx = ParticleManager.CreateParticle(VFX_MOM, ParticleAttachment.ABSORIGIN_FOLLOW, unit);
    setPfxControlEntAttachment(fx, 0, unit, "attach_eye_l", pos);
    setPfxControlEntAttachment(fx, 1, unit, "attach_eye_r", pos);
    return fx;
}

function isUnitEffectivelySuspended(entIdx: number, unit: CDOTA_BaseNPC): boolean {
    if ((ST.suspendMask[entIdx] ?? 0) !== 0) return true;
    if (Dresser.isUnitParticleSuspended(entIdx)) return true;
    if (!unit.IsAlive()) return true;
    return false;
}

function reconcileActiveChannels(entIdx: number, unit: CDOTA_BaseNPC, immediateDestroy: boolean): void {
    const desired = ST.desiredMask[entIdx] ?? 0;
    const active = ST.activeMask[entIdx] ?? 0;
    if (desired === 0 || isUnitEffectivelySuspended(entIdx, unit)) {
        if (active !== 0) destroyAllChannelFx(entIdx, immediateDestroy);
        return;
    }
    if (desired === active) return;

    const toRemove = active & ~desired;
    const toAdd = desired & ~active;
    if (toRemove !== 0) {
        for (let ch = 0; ch < AmbientChannel.COUNT; ch++) {
            if ((toRemove & (1 << ch)) !== 0) {
                destroyChannelFx(entIdx, ch, immediateDestroy);
            }
        }
    }
    if (toAdd !== 0) {
        let slot = ST.handles[entIdx];
        if (slot === undefined) {
            slot = {};
            ST.handles[entIdx] = slot;
        }
        const pos = unit.GetAbsOrigin();
        let nextActive = ST.activeMask[entIdx] ?? 0;
        for (let ch = 0; ch < AmbientChannel.COUNT; ch++) {
            const bit = 1 << ch;
            if ((toAdd & bit) !== 0) {
                slot[ch] = createChannelFx(unit, ch, pos);
                nextActive |= bit;
            }
        }
        ST.activeMask[entIdx] = nextActive !== 0 ? nextActive : undefined;
    }
}

function computeDesiredMask(
    unit: CDOTA_BaseNPC,
    scan: Readonly<Record<string, CDOTA_Item | undefined>>,
): number {
    let mask = 0;
    const hasScepter =
        (typeof unit.HasScepter === "function" && unit.HasScepter()) ||
        unit.HasModifier("modifier_item_ultimate_scepter_consumed") ||
        unit.HasModifier("modifier_item_ultimate_scepter") ||
        scan["item_ultimate_scepter"] !== undefined ||
        scan["item_ultimate_scepter_2"] !== undefined;
    if (hasScepter) {
        mask |= (1 << AmbientChannel.SCEPTER_AURA) | (1 << AmbientChannel.SCEPTER_ORB);
    }

    if (scan["item_ot_tw_berserkers_sabatons"] !== undefined || scan["item_armlet"] !== undefined) {
        const unholy = unit.FindModifierByName("modifier_ot_tw_sabatons_unholy") as (CDOTA_Buff & { expiring?: boolean }) | undefined;
        const armletOn =
            (unholy !== undefined && !unholy.IsNull() && !unholy.expiring) ||
            unit.HasModifier("modifier_item_armlet_unholy_strength");
        mask |= armletOn ? 1 << AmbientChannel.ARMLET_ACTIVE : 1 << AmbientChannel.ARMLET_PASSIVE;
    }

    if (
        scan["item_ot_tw_disperser"] !== undefined ||
        scan["item_diffusal_blade"] !== undefined ||
        scan["item_disperser"] !== undefined
    ) {
        mask |= 1 << AmbientChannel.DIFFUSAL;
    }

    if (scan["item_ot_tw_manta"] !== undefined || scan["item_manta"] !== undefined) {
        mask |= (1 << AmbientChannel.MANTA_MAIN) | (1 << AmbientChannel.MANTA_OFF);
    }

    if (
        scan["item_ot_tw_crimson_guard"] !== undefined ||
        scan["item_ot_last_watch"] !== undefined ||
        scan["item_vanguard"] !== undefined ||
        scan["item_crimson_guard"] !== undefined
    ) {
        mask |= 1 << AmbientChannel.VANGUARD;
    }

    if (scan["item_ot_tw_berserker_mom"] !== undefined || scan["item_mask_of_madness"] !== undefined) {
        mask |= 1 << AmbientChannel.MOM;
    }

    return mask;
}

export function syncUnitItemAmbientVfx(
    unit: CDOTA_BaseNPC | undefined,
    providedScan?: Readonly<Record<string, CDOTA_Item | undefined>>,
): void {
    if (!IS_SRV || unit === undefined || unit.IsNull()) return;
    const entIdx = SoA.uEntIdx(unit);
    if (entIdx < 0) return;

    if (!isCmAmbientCarrier(unit, entIdx)) {
        if ((ST.activeMask[entIdx] ?? 0) !== 0 || (ST.desiredMask[entIdx] ?? 0) !== 0) {
            clearUnitItemAmbientVfx(entIdx, true);
        }
        return;
    }

    if (unit.IsAlive()) {
        const prevSusp = ST.suspendMask[entIdx] ?? 0;
        if ((prevSusp & SuspendBit.DEAD) !== 0) {
            const nextSusp = prevSusp & ~SuspendBit.DEAD;
            ST.suspendMask[entIdx] = nextSusp !== 0 ? nextSusp : undefined;
        }
    }

    let scan: Readonly<Record<string, CDOTA_Item | undefined>>;
    let usedScratch = false;
    if (providedScan !== undefined) {
        scan = providedScan;
    } else {
        const scratch = ST.scanScratch;
        if (typeof unit.HasInventory === "function" && unit.HasInventory()) {
            for (const s of ACTIVE_ITEM_SLOTS) {
                const it = unit.GetItemInSlot(s);
                if (it !== undefined && !it.IsNull()) {
                    const nm = it.GetAbilityName();
                    if (scratch[nm] === undefined) scratch[nm] = it;
                }
            }
        }
        scan = scratch;
        usedScratch = true;
    }

    const desired = computeDesiredMask(unit, scan);
    if (usedScratch) {
        const scratch = ST.scanScratch;
        for (const k in scratch) scratch[k] = undefined;
    }

    ST.desiredMask[entIdx] = desired !== 0 ? desired : undefined;
    reconcileActiveChannels(entIdx, unit, false);
}

function setSuspendBit(
    entIdx: number,
    unit: CBaseEntity | undefined,
    bit: SuspendBit,
    active: boolean,
    immediateDestroy: boolean,
): void {
    if (!IS_SRV || entIdx < 0) return;
    const prev = ST.suspendMask[entIdx] ?? 0;
    const next = active ? prev | bit : prev & ~bit;
    ST.suspendMask[entIdx] = next !== 0 ? next : undefined;

    if (next !== 0) {
        if ((ST.activeMask[entIdx] ?? 0) !== 0) {
            destroyAllChannelFx(entIdx, immediateDestroy);
        }
        return;
    }
    if (
        (ST.desiredMask[entIdx] ?? 0) !== 0 &&
        unit !== undefined &&
        !unit.IsNull() &&
        typeof (unit as CDOTA_BaseNPC).GetAbsOrigin === "function"
    ) {
        const npc = unit as CDOTA_BaseNPC;
        if (isCmAmbientCarrier(npc, entIdx)) {
            reconcileActiveChannels(entIdx, npc, false);
        }
    }
}

export function suspendUnitItemAmbientVfxOnDeath(
    entIdx: number,
    unit: CDOTA_BaseNPC | undefined,
    dead: boolean,
    immediateDestroy = true,
): void {
    if (!IS_SRV || entIdx < 0) return;
    if (dead) {
        if ((ST.activeMask[entIdx] ?? 0) === 0 && (ST.desiredMask[entIdx] ?? 0) === 0) return;
        setSuspendBit(entIdx, unit, SuspendBit.DEAD, true, immediateDestroy);
    } else {
        setSuspendBit(entIdx, unit, SuspendBit.DEAD, false, false);
    }
}

export function clearUnitItemAmbientVfx(entIdx: number, clearDesired: boolean): void {
    if (!IS_SRV || entIdx < 0) return;
    if ((ST.activeMask[entIdx] ?? 0) !== 0) {
        destroyAllChannelFx(entIdx, true);
    }
    if (clearDesired) {
        ST.desiredMask[entIdx] = undefined;
        ST.suspendMask[entIdx] = undefined;
        ST.handles[entIdx] = undefined;
    }
}

if (IS_SRV) {
    Tw.registerItemAmbientVfxSync(syncUnitItemAmbientVfx);
    Dresser.registerItemAmbientVfxBridge({
        onSuspendChanged(entIdx, unit, suspended, immediate) {
            if ((ST.activeMask[entIdx] ?? 0) === 0 && (ST.desiredMask[entIdx] ?? 0) === 0) {
                return;
            }
            setSuspendBit(entIdx, unit, SuspendBit.DRESSER, suspended, immediate);
        },
        onRedressed(entIdx, unit) {
            if (!isCmAmbientCarrier(unit, entIdx)) return;
            syncUnitItemAmbientVfx(unit);
        },
        onDestroyed(entIdx, clearDesired) {
            clearUnitItemAmbientVfx(entIdx, clearDesired);
        },
    });
}
