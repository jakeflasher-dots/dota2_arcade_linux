/**
 * Engine-safe deferred entity and item teardown (`entity_lifecycle.ts`).
 * Prevents Valve C++ `server.dll` crashes caused by raw `UTIL_Remove` on items or casters
 * with live modifier references. Extracted cleanly from `unit_roster_bridge.ts` with zero
 * campaign/sanctuary/AI circular dependencies.
 */

import * as NoDrawLease from "./nodraw_lease";
import * as SoA from "./unit_state_soa";
import { UnitEventHub } from "../units/combat_event_hub";
import * as Dresser from "../units/unit_dresser";

interface DeferredRetryMeta {
    ent: CBaseEntity;
    nextTryAt: number;
    delaySec: number;
    attempts: number;
    firstQueuedAt: number;
}

type HullInvalidateFn = (this: void, entIdx: number) => void;

const ST = {
    deathWorld: undefined as CDOTA_BaseNPC[] | undefined,
    deathWorldFrame: -1,
    spawnRevision: 0,
    deferredRetryInitSec: 0.25,
    deferredRetryMaxSec: 2.0,
    deferredMaxAttempts: 12,
    deferredMaxAgeSec: 20.0,
    deferredMaxQueue: 128,
    deferredItemRemovals: [] as CDOTA_Item[],
    deferredItemOwnerByIdx: {} as Record<number, number | undefined>,
    deferredItemRetryByIdx: {} as Record<number, DeferredRetryMeta | undefined>,
    deferredNpcRemovals: [] as CDOTA_BaseNPC[],
    deferredNpcRetryByIdx: {} as Record<number, DeferredRetryMeta | undefined>,
    graveyardItemByOwnerIdx: {} as Record<number, CDOTA_Item | undefined>,
    removingEntGuard: {} as Record<number, true | undefined>,
    hullInvalidateHook: undefined as HullInvalidateFn | undefined,
    parkedZeroVec: (typeof IsServer === "function" && IsServer() ? Vector(0, 0, 0) : undefined) as unknown as Vector,
    parkedPoolVec: (typeof IsServer === "function" && IsServer() ? Vector(0, -6400, 128) : undefined) as unknown as Vector,
};

export function registerHullInvalidateHook(fn: HullInvalidateFn): void {
    ST.hullInvalidateHook = fn;
}

const LC = {
    syncPersistentQueues(): void {
        const g = globalThis as Record<string, unknown>;
        ST.deferredItemRemovals = (g.__otBridgeDeferredItems ??= ST.deferredItemRemovals) as CDOTA_Item[];
        ST.deferredItemOwnerByIdx = (g.__otBridgeDeferredItemOwners ??= ST.deferredItemOwnerByIdx) as Record<
            number,
            number | undefined
        >;
        ST.deferredItemRetryByIdx = (g.__otBridgeDeferredItemRetry ??= ST.deferredItemRetryByIdx) as Record<
            number,
            DeferredRetryMeta | undefined
        >;
        ST.deferredNpcRemovals = (g.__otBridgeDeferredNpcs ??= ST.deferredNpcRemovals) as CDOTA_BaseNPC[];
        ST.deferredNpcRetryByIdx = (g.__otBridgeDeferredNpcRetry ??= ST.deferredNpcRetryByIdx) as Record<
            number,
            DeferredRetryMeta | undefined
        >;
        ST.graveyardItemByOwnerIdx = (g.__otBridgeGraveyardItemsByOwner ??= ST.graveyardItemByOwnerIdx) as Record<
            number,
            CDOTA_Item | undefined
        >;
    },

    removeCleanDeferredItem(it: CDOTA_Item, itIdx: number): void {
        ST.deferredItemOwnerByIdx[itIdx] = undefined;
        ST.deferredItemRetryByIdx[itIdx] = undefined;
        const cont = it.GetContainer();
        if (cont !== undefined && !cont.IsNull()) {
            SoA.resetUnitSlot(cont.entindex() as number);
            UTIL_Remove(cont);
        }
        SoA.resetUnitSlot(itIdx);
        if (!it.IsNull()) {
            UTIL_Remove(it);
        }
    },

    findAllWorldNpcsForTeardown(): CDOTA_BaseNPC[] {
        return FindUnitsInRadius(
            DotaTeam.NOTEAM,
            ST.parkedZeroVec,
            undefined,
            FIND_UNITS_EVERYWHERE,
            UnitTargetTeam.BOTH,
            UnitTargetType.ALL,
            UnitTargetFlags.INVULNERABLE |
                UnitTargetFlags.OUT_OF_WORLD |
                UnitTargetFlags.MAGIC_IMMUNE_ENEMIES |
                UnitTargetFlags.DEAD,
            FindOrder.ANY,
            false,
        );
    },

    ensureSafeDarkPactLevelBeforeModDestroy(npc: CDOTA_BaseNPC): void {
        if (typeof npc.HasModifier !== "function" || !npc.HasModifier("modifier_slark_dark_pact")) {
            return;
        }
        const mod = npc.FindModifierByName("modifier_slark_dark_pact");
        const modAb = mod !== undefined && !mod.IsNull() ? mod.GetAbility() : undefined;
        const dpAb =
            modAb !== undefined && !modAb.IsNull()
                ? modAb
                : typeof npc.FindAbilityByName === "function"
                  ? npc.FindAbilityByName("slark_dark_pact")
                  : undefined;
        if (dpAb !== undefined && !dpAb.IsNull() && dpAb.GetLevel() <= 0) {
            dpAb.SetLevel(1);
        }
    },

    destroyModifiersReferencingAbility(ab: CDOTABaseAbility): void {
        const isDarkPact = !ab.IsNull() && ab.GetAbilityName() === "slark_dark_pact";
        if (isDarkPact && ab.GetLevel() <= 0) {
            ab.SetLevel(1);
        }
        const units = LC.findAllWorldNpcsForTeardown();
        for (let i = 0; i < units.length; i++) {
            const u = units[i];
            if (u === undefined || u.IsNull() || typeof u.FindAllModifiers !== "function") continue;
            let interrupted = false;
            for (let pass = 0; pass < 2; pass++) {
                if (u.IsNull()) break;
                const mods: CDOTA_Buff[] = u.FindAllModifiers();
                let destroyedAny = false;
                for (let m = 0; m < mods.length; m++) {
                    if (u.IsNull()) break;
                    const mod: CDOTA_Buff | undefined = mods[m];
                    if (mod !== undefined && !mod.IsNull() && mod.GetAbility() === ab) {
                        if (!interrupted && typeof u.InterruptMotionControllers === "function") {
                            interrupted = true;
                            u.InterruptMotionControllers(true);
                        }
                        const modName = mod.GetName();
                        mod.Destroy();
                        destroyedAny = true;
                        if (!mod.IsNull() && modName !== "" && typeof u.RemoveModifierByName === "function") {
                            u.RemoveModifierByName(modName);
                        }
                    }
                }
                if (!destroyedAny) break;
            }
        }
        const thinkers = Entities.FindAllByClassname("npc_dota_thinker") as CDOTA_BaseNPC[];
        for (let i = 0; i < thinkers.length; i++) {
            const th = thinkers[i];
            if (th === undefined || th.IsNull() || typeof th.FindAllModifiers !== "function") continue;
            for (let pass = 0; pass < 2; pass++) {
                const mods: CDOTA_Buff[] = th.FindAllModifiers();
                let destroyedAny = false;
                for (let m = 0; m < mods.length; m++) {
                    const mod: CDOTA_Buff | undefined = mods[m];
                    if (mod !== undefined && !mod.IsNull() && mod.GetAbility() === ab) {
                        mod.Destroy();
                        destroyedAny = true;
                    }
                }
                if (!destroyedAny) break;
            }
        }
    },

    interruptAndDestroyNpcSelfModifiers(npc: CDOTA_BaseNPC): void {
        if (typeof npc.Interrupt === "function") npc.Interrupt();
        if (typeof npc.InterruptChannel === "function") npc.InterruptChannel();
        if (typeof npc.InterruptMotionControllers === "function") npc.InterruptMotionControllers(false);
        if (typeof npc.GetAbilityCount === "function") {
            const abCnt = math.min(32, npc.GetAbilityCount());
            for (let i = 0; i < abCnt; i++) {
                const ab = npc.GetAbilityByIndex(i);
                if (ab === undefined || ab.IsNull()) continue;
                if (typeof ab.IsChanneling === "function" && ab.IsChanneling()) {
                    ab.EndChannel(true);
                }
            }
        }
        LC.ensureSafeDarkPactLevelBeforeModDestroy(npc);
        if (typeof npc.FindAllModifiers === "function") {
            for (let pass = 0; pass < 2; pass++) {
                if (typeof npc.IsNull === "function" && npc.IsNull()) break;
                const selfMods: CDOTA_Buff[] = npc.FindAllModifiers();
                let destroyedAny = false;
                for (let m = 0; m < selfMods.length; m++) {
                    if (typeof npc.IsNull === "function" && npc.IsNull()) break;
                    const mod: CDOTA_Buff | undefined = selfMods[m];
                    if (mod !== undefined && !mod.IsNull() && mod.GetName() !== "modifier_ot_banished") {
                        mod.Destroy();
                        destroyedAny = true;
                    }
                }
                if (!destroyedAny) break;
            }
        }
    },

    zeroNpcAbilitiesAfterModifierPurge(npc: CDOTA_BaseNPC): void {
        if (typeof npc.IsNull === "function" && npc.IsNull()) return;
        LC.ensureSafeDarkPactLevelBeforeModDestroy(npc);
        if (typeof npc.FindAllModifiers === "function" && !(typeof npc.IsNull === "function" && npc.IsNull())) {
            const remMods: CDOTA_Buff[] = npc.FindAllModifiers();
            for (let m = 0; m < remMods.length; m++) {
                if (typeof npc.IsNull === "function" && npc.IsNull()) break;
                const mod: CDOTA_Buff | undefined = remMods[m];
                if (mod !== undefined && !mod.IsNull() && mod.GetName() !== "modifier_ot_banished") {
                    mod.Destroy();
                }
            }
        }
        if (typeof npc.IsNull === "function" && npc.IsNull()) return;
        if (typeof npc.GetAbilityCount === "function") {
            const abCnt = math.min(32, npc.GetAbilityCount());
            for (let i = 0; i < abCnt; i++) {
                const ab = npc.GetAbilityByIndex(i);
                if (ab === undefined || ab.IsNull()) continue;
                const intr = ab.GetIntrinsicModifierName();
                if (intr !== undefined && intr !== "" && typeof npc.RemoveModifierByName === "function") {
                    npc.RemoveModifierByName(intr);
                }
                ab.SetActivated(false);
                if (ab.GetLevel() > 0 && ab.NumModifiersUsingAbility() === 0) {
                    ab.SetLevel(0);
                }
            }
        }
    },

    destroyModifiersReferencingCaster(caster: CDOTA_BaseNPC): void {
        const units = LC.findAllWorldNpcsForTeardown();
        for (let i = 0; i < units.length; i++) {
            const u = units[i];
            if (u === undefined || u.IsNull() || typeof u.FindAllModifiers !== "function") continue;
            LC.ensureSafeDarkPactLevelBeforeModDestroy(u);
            let interrupted = false;
            for (let pass = 0; pass < 2; pass++) {
                if (u.IsNull()) break;
                const mods: CDOTA_Buff[] = u.FindAllModifiers();
                let destroyedAny = false;
                for (let m = 0; m < mods.length; m++) {
                    if (u.IsNull()) break;
                    const mod: CDOTA_Buff | undefined = mods[m];
                    if (mod === undefined || mod.IsNull()) continue;
                    if (u === caster && mod.GetName() === "modifier_ot_banished") continue;
                    const modAb = mod.GetAbility();
                    const matchesCaster =
                        mod.GetCaster() === caster ||
                        (modAb !== undefined && !modAb.IsNull() && modAb.GetCaster() === caster);
                    if (matchesCaster) {
                        if (!interrupted && u !== caster && typeof u.InterruptMotionControllers === "function") {
                            interrupted = true;
                            u.InterruptMotionControllers(true);
                        }
                        mod.Destroy();
                        destroyedAny = true;
                    }
                }
                if (!destroyedAny) break;
            }
        }
        const thinkers = Entities.FindAllByClassname("npc_dota_thinker") as CDOTA_BaseNPC[];
        for (let i = 0; i < thinkers.length; i++) {
            const th = thinkers[i];
            if (th === undefined || th.IsNull() || SoA.hasEntFlag(th, SoA.UnitFlag.OMG_PROXY)) continue;
            const ownedByCaster = th.GetOwnerEntity() === caster;
            if (typeof th.FindAllModifiers === "function") {
                const mods: CDOTA_Buff[] = th.FindAllModifiers();
                for (let m = 0; m < mods.length; m++) {
                    const mod: CDOTA_Buff | undefined = mods[m];
                    if (mod === undefined || mod.IsNull()) continue;
                    const modAb = mod.GetAbility();
                    if (
                        ownedByCaster ||
                        mod.GetCaster() === caster ||
                        (modAb !== undefined && !modAb.IsNull() && modAb.GetCaster() === caster)
                    ) {
                        mod.Destroy();
                    }
                }
            }
            if (ownedByCaster && !th.IsNull()) {
                SoA.resetUnitSlot(th.entindex() as number);
                UTIL_Remove(th);
            }
        }
    },

    detachItemForRemoval(item: CDOTA_Item, explicitOwnerIdx = -1): boolean {
        const itIdx = item.entindex() as number;
        SoA.setEntFlag(item, SoA.UnitFlag.BANISHED, true);
        item.SetPurchaser(undefined as unknown as CDOTA_BaseNPC);
        const caster = item.GetCaster() as CDOTA_BaseNPC | undefined;
        const parent = item.GetParent() as CDOTA_BaseNPC | undefined;
        const ownerIdx =
            explicitOwnerIdx > 0
                ? explicitOwnerIdx
                : caster !== undefined && !caster.IsNull()
                  ? (caster.entindex() as number)
                  : parent !== undefined && !parent.IsNull()
                    ? (parent.entindex() as number)
                    : -1;
        if (ownerIdx > 0) {
            ST.deferredItemOwnerByIdx[itIdx] = ownerIdx;
        }
        if (caster !== undefined && !caster.IsNull() && typeof caster.TakeItem === "function") {
            caster.TakeItem(item);
        }
        if (!item.IsNull()) {
            const curParent = item.GetParent() as CDOTA_BaseNPC | undefined;
            if (
                curParent !== undefined &&
                curParent !== caster &&
                !curParent.IsNull() &&
                typeof curParent.TakeItem === "function"
            ) {
                curParent.TakeItem(item);
            }
        }
        if (item.IsNull()) {
            ST.deferredItemOwnerByIdx[itIdx] = undefined;
            SoA.resetUnitSlot(itIdx);
            return false;
        }
        return true;
    },

    finalizeDetachedItem(item: CDOTA_Item): void {
        if (item.IsNull()) return;
        const itIdx = item.entindex() as number;
        const cont = item.GetContainer();
        if (item.NumModifiersUsingAbility() === 0) {
            ST.deferredItemOwnerByIdx[itIdx] = undefined;
            if (cont !== undefined && !cont.IsNull()) {
                SoA.resetUnitSlot(cont.entindex() as number);
                UTIL_Remove(cont);
            }
            SoA.resetUnitSlot(itIdx);
            if (!item.IsNull()) {
                UTIL_Remove(item);
            }
            return;
        }
        if (cont !== undefined && !cont.IsNull()) {
            SoA.setEntFlag(cont, SoA.UnitFlag.BANISHED, true);
            (cont as CBaseEntity & { AddEffects?: (fx: number) => void }).AddEffects?.(32);
            cont.SetAbsOrigin(ST.parkedPoolVec);
        }
        item.SetActivated(false);
        item.SetAbsOrigin(ST.parkedZeroVec);
        for (let i = 0; i < ST.deferredItemRemovals.length; i++) {
            if (ST.deferredItemRemovals[i] === item) return;
        }
        if (ST.deferredItemRemovals.length >= ST.deferredMaxQueue) {
            const ownerIdx = ST.deferredItemOwnerByIdx[itIdx];
            if (ownerIdx !== undefined && ownerIdx > 0) {
                ST.graveyardItemByOwnerIdx[ownerIdx] = item;
            }
            ST.deferredItemOwnerByIdx[itIdx] = undefined;
            ST.deferredItemRetryByIdx[itIdx] = undefined;
            return;
        }
        const now = GameRules.GetGameTime();
        ST.deferredItemRetryByIdx[itIdx] = {
            ent: item,
            nextTryAt: now + ST.deferredRetryInitSec,
            delaySec: ST.deferredRetryInitSec,
            attempts: 0,
            firstQueuedAt: now,
        };
        ST.deferredItemRemovals.push(item);
    },

    hasNpcAbilityOrItemModRefs(npc: CDOTA_BaseNPC): boolean {
        if (typeof npc.GetAbilityCount === "function") {
            const abCnt = math.min(32, npc.GetAbilityCount());
            for (let i = 0; i < abCnt; i++) {
                const ab = npc.GetAbilityByIndex(i);
                if (ab !== undefined && !ab.IsNull() && ab.NumModifiersUsingAbility() > 0) {
                    return true;
                }
            }
        }
        if (typeof npc.HasInventory === "function" && npc.HasInventory()) {
            for (let s = 0; s <= 17; s++) {
                const it = npc.GetItemInSlot(s);
                if (it !== undefined && !it.IsNull() && it.NumModifiersUsingAbility() > 0) {
                    return true;
                }
            }
        }
        const npcIdx = npc.entindex() as number;
        for (let i = 0; i < ST.deferredItemRemovals.length; i++) {
            const dit = ST.deferredItemRemovals[i];
            if (
                dit !== undefined &&
                !dit.IsNull() &&
                ST.deferredItemOwnerByIdx[dit.entindex() as number] === npcIdx &&
                dit.NumModifiersUsingAbility() > 0
            ) {
                return true;
            }
        }
        return false;
    },

    deferNpcRemoval(npc: CDOTA_BaseNPC, eIdx: number): void {
        SoA.setEntFlag(npc, SoA.UnitFlag.BANISHED, true);
        const isHero = typeof npc.IsHero === "function" && npc.IsHero();
        if (isHero) {
            const hero = npc as CDOTA_BaseNPC_Hero;
            if (
                !hero.IsAlive() &&
                typeof hero.IsReincarnating === "function" &&
                hero.IsReincarnating() &&
                typeof hero.RespawnHero === "function"
            ) {
                hero.SetRespawnsDisabled(false);
                hero.RespawnHero(false, false);
                SoA.clearUnitDamageCarry(eIdx);
            }
            hero.SetRespawnsDisabled(true);
            hero.SetTimeUntilRespawn(9999.0);
        }
        SoA.clearUnitDamageCarry(eIdx);
        NoDrawLease.clearAllNoDraw(npc);
        Dresser.cleanupUnitAttachments(npc);
        if (typeof npc.FindAllModifiers === "function") {
            if (npc.HasModifier("modifier_ot_enemy_assassin_ti2022_emblem")) {
                npc.RemoveModifierByName("modifier_ot_enemy_assassin_ti2022_emblem");
            }
            UnitEventHub.clearUnit(npc);
        }
        npc.Stop();
        npc.SetAttackCapability(UnitAttackCapability.NO_ATTACK);
        npc.SetMoveCapability(UnitMoveCapability.NONE);
        npc.SetDayTimeVisionRange(0);
        npc.SetNightTimeVisionRange(0);
        if (npc.IsAlive() && !npc.HasModifier("modifier_ot_banished")) {
            npc.AddNewModifier(npc, undefined, "modifier_ot_banished", {});
        }
        NoDrawLease.acquireNoDraw(npc, "deferred_remove");
        if (!isHero && typeof npc.SetUnitCanRespawn === "function") {
            npc.SetUnitCanRespawn(true);
        }
        const px = ST.parkedPoolVec.x + ((eIdx % 17) - 8) * 160;
        const py = ST.parkedPoolVec.y + (((eIdx >> 4) % 9) - 4) * 160;
        npc.SetAbsOrigin(Vector(px, py, ST.parkedPoolVec.z));
        for (let i = 0; i < ST.deferredNpcRemovals.length; i++) {
            if (ST.deferredNpcRemovals[i] === npc) return;
        }
        if (ST.deferredNpcRemovals.length >= ST.deferredMaxQueue) {
            ST.deferredNpcRetryByIdx[eIdx] = undefined;
            return;
        }
        const now = GameRules.GetGameTime();
        ST.deferredNpcRetryByIdx[eIdx] = {
            ent: npc,
            nextTryAt: now + ST.deferredRetryInitSec,
            delaySec: ST.deferredRetryInitSec,
            attempts: 0,
            firstQueuedAt: now,
        };
        ST.deferredNpcRemovals.push(npc);
    },

    finalizeEntityDestroy(ent: CBaseEntity, eIdx: number): void {
        if (ent.IsNull()) return;
        ST.deferredNpcRetryByIdx[eIdx] = undefined;
        ST.graveyardItemByOwnerIdx[eIdx] = undefined;
        NoDrawLease.clearAllNoDraw(ent);
        Dresser.cleanupUnitAttachments(ent);
        const maybeNpc = ent as CDOTA_BaseNPC;
        if (typeof maybeNpc.FindAllModifiers === "function") {
            UnitEventHub.clearUnit(maybeNpc);
        }
        if (ST.hullInvalidateHook !== undefined) {
            ST.hullInvalidateHook(eIdx);
        }
        SoA.resetUnitSlot(eIdx);
        UTIL_Remove(ent);
    },

    collectBatchOwnedSummons(
        worldUnits: readonly CDOTA_BaseNPC[],
        targets: CDOTA_BaseNPC[],
        targetIdxs: number[],
        targetByIdx: Record<number, CDOTA_BaseNPC | undefined>,
    ): void {
        const protectMask = SoA.UnitFlag.PERSISTENT | SoA.UnitFlag.IS_COMMANDER | SoA.UnitFlag.OMG_PROXY;
        let added = true;
        while (added) {
            added = false;
            for (let i = 0; i < worldUnits.length; i++) {
                const u = worldUnits[i];
                if (u === undefined || u.IsNull()) continue;
                const uIdx = u.entindex() as number;
                if (targetByIdx[uIdx] !== undefined || ST.removingEntGuard[uIdx] === true) continue;
                const owner = u.GetOwnerEntity();
                let owned = owner !== undefined && !owner.IsNull() && targetByIdx[owner.entindex() as number] === owner;
                if (!owned && u.GetUnitName() === "npc_dota_tinker_turret" && typeof u.FindAllModifiers === "function") {
                    const mods: CDOTA_Buff[] = u.FindAllModifiers();
                    for (let m = 0; m < mods.length; m++) {
                        const mod: CDOTA_Buff | undefined = mods[m];
                        const mc = mod !== undefined && !mod.IsNull() ? mod.GetCaster() : undefined;
                        if (mc !== undefined && !mc.IsNull() && targetByIdx[mc.entindex() as number] === mc) {
                            owned = true;
                            break;
                        }
                    }
                }
                if (
                    !owned ||
                    SoA.hasUnitFlag(uIdx, protectMask) ||
                    SoA.isEngineManagedHelperUnit(u, true) ||
                    u.IsRealHero()
                ) {
                    continue;
                }
                ST.removingEntGuard[uIdx] = true;
                targetByIdx[uIdx] = u;
                targets.push(u);
                targetIdxs.push(uIdx);
                added = true;
                if (u.IsAlive()) {
                    NoDrawLease.acquireNoDraw(u, "dead_corpse");
                    u.ForceKill(false);
                }
            }
        }
    },

    stripBatchCrossUnitModifiers(
        worldUnits: readonly CDOTA_BaseNPC[],
        targetByIdx: Record<number, CDOTA_BaseNPC | undefined>,
        pendingItemByIdx: Record<number, true | undefined>,
        hasPendingItems: boolean,
    ): void {
        for (let i = 0; i < worldUnits.length; i++) {
            const u = worldUnits[i];
            if (u === undefined || u.IsNull() || typeof u.FindAllModifiers !== "function") continue;
            const uIsTarget = targetByIdx[u.entindex() as number] !== undefined;
            LC.ensureSafeDarkPactLevelBeforeModDestroy(u);
            let interrupted = false;
            for (let pass = 0; pass < 2; pass++) {
                if (u.IsNull()) break;
                const mods: CDOTA_Buff[] = u.FindAllModifiers();
                let destroyedAny = false;
                for (let m = 0; m < mods.length; m++) {
                    if (u.IsNull()) break;
                    const mod: CDOTA_Buff | undefined = mods[m];
                    if (mod === undefined || mod.IsNull()) continue;
                    if (uIsTarget && mod.GetName() === "modifier_ot_banished") continue;
                    const modCaster = mod.GetCaster();
                    const modAb = mod.GetAbility();
                    const abCaster = modAb !== undefined && !modAb.IsNull() ? modAb.GetCaster() : undefined;
                    const matchesItem =
                        hasPendingItems &&
                        modAb !== undefined &&
                        !modAb.IsNull() &&
                        pendingItemByIdx[modAb.entindex() as number] === true;
                    const matchesCaster =
                        (modCaster !== undefined &&
                            !modCaster.IsNull() &&
                            targetByIdx[modCaster.entindex() as number] !== undefined) ||
                        (abCaster !== undefined &&
                            !abCaster.IsNull() &&
                            targetByIdx[abCaster.entindex() as number] !== undefined);
                    if (matchesItem || matchesCaster) {
                        if (!interrupted && !uIsTarget && typeof u.InterruptMotionControllers === "function") {
                            interrupted = true;
                            u.InterruptMotionControllers(true);
                        }
                        const modName = matchesItem ? mod.GetName() : "";
                        mod.Destroy();
                        destroyedAny = true;
                        if (matchesItem && !mod.IsNull() && modName !== "" && typeof u.RemoveModifierByName === "function") {
                            u.RemoveModifierByName(modName);
                        }
                    }
                }
                if (!destroyedAny) break;
            }
        }
    },

    stripBatchThinkers(
        targetByIdx: Record<number, CDOTA_BaseNPC | undefined>,
        pendingItemByIdx: Record<number, true | undefined>,
        hasPendingItems: boolean,
        liveThinkerOwnerSet: Record<number, true | undefined>,
    ): void {
        const thinkers = Entities.FindAllByClassname("npc_dota_thinker") as CDOTA_BaseNPC[];
        for (let i = 0; i < thinkers.length; i++) {
            const th = thinkers[i];
            if (th === undefined || th.IsNull() || SoA.hasEntFlag(th, SoA.UnitFlag.OMG_PROXY)) continue;
            const thOwner = th.GetOwnerEntity();
            const thOwnerIdx = thOwner !== undefined && !thOwner.IsNull() ? (thOwner.entindex() as number) : -1;
            const ownedByTarget = thOwnerIdx >= 0 && targetByIdx[thOwnerIdx] !== undefined;
            if (typeof th.FindAllModifiers === "function") {
                for (let pass = 0; pass < 2; pass++) {
                    if (th.IsNull()) break;
                    const mods: CDOTA_Buff[] = th.FindAllModifiers();
                    let destroyedAny = false;
                    for (let m = 0; m < mods.length; m++) {
                        if (th.IsNull()) break;
                        const mod: CDOTA_Buff | undefined = mods[m];
                        if (mod === undefined || mod.IsNull()) continue;
                        const modCaster = mod.GetCaster();
                        const modAb = mod.GetAbility();
                        const abCaster = modAb !== undefined && !modAb.IsNull() ? modAb.GetCaster() : undefined;
                        if (
                            ownedByTarget ||
                            (modCaster !== undefined &&
                                !modCaster.IsNull() &&
                                targetByIdx[modCaster.entindex() as number] !== undefined) ||
                            (abCaster !== undefined &&
                                !abCaster.IsNull() &&
                                targetByIdx[abCaster.entindex() as number] !== undefined) ||
                            (hasPendingItems &&
                                modAb !== undefined &&
                                !modAb.IsNull() &&
                                pendingItemByIdx[modAb.entindex() as number] === true)
                        ) {
                            mod.Destroy();
                            destroyedAny = true;
                        }
                    }
                    if (!destroyedAny) break;
                }
            }
            if (ownedByTarget && !th.IsNull()) {
                const thIdx = th.entindex() as number;
                UTIL_Remove(th);
                if (!th.IsNull()) {
                    liveThinkerOwnerSet[thOwnerIdx] = true;
                } else {
                    SoA.resetUnitSlot(thIdx);
                }
            }
        }
    },
};

export function syncLifecycleQueues(): void {
    if (!IsServer()) return;
    LC.syncPersistentQueues();
    SoA.registerSafeNpcRemoveHook(safeRemoveEntity);
    SoA.registerSafeItemRemoveHook(safeRemoveItem);
}

export function safeRemoveItem(item: CDOTA_Item | undefined): void {
    if (!IsServer() || item === undefined || item.IsNull()) return;
    if (!LC.detachItemForRemoval(item)) return;
    if (item.NumModifiersUsingAbility() > 0) {
        LC.destroyModifiersReferencingAbility(item);
    }
    LC.finalizeDetachedItem(item);
}

export function hasActiveEngineReferences(npc: CDOTA_BaseNPC | undefined): boolean {
    if (!IsServer() || npc === undefined || npc.IsNull()) return false;
    if (LC.hasNpcAbilityOrItemModRefs(npc)) return true;
    const thinkers = Entities.FindAllByClassname("npc_dota_thinker") as CBaseEntity[];
    for (let i = 0; i < thinkers.length; i++) {
        const th = thinkers[i];
        if (th !== undefined && !th.IsNull() && !SoA.hasEntFlag(th, SoA.UnitFlag.OMG_PROXY) && th.GetOwnerEntity() === npc) {
            return true;
        }
    }
    return false;
}

export function noteWorldSpawn(): void {
    ST.spawnRevision++;
    ST.deathWorld = undefined;
}

export function purgeOwnedTransientSummons(owner: CDOTA_BaseNPC | undefined): void {
    if (!IsServer() || owner === undefined || owner.IsNull()) return;
    if (ST.removingEntGuard[owner.entindex() as number]) return;
    removeEntityBatch([], false, owner, true);
}

export function cleanupDeadCorpseVisuals(npc: CDOTA_BaseNPC | undefined): void {
    if (!IsServer() || npc === undefined || npc.IsNull()) return;
    if (npc.HasModifier("modifier_ot_enemy_assassin_ti2022_emblem")) {
        npc.RemoveModifierByName("modifier_ot_enemy_assassin_ti2022_emblem");
    }
    if (npc.HasModifier("modifier_ot_ec_elite_visual")) {
        npc.RemoveModifierByName("modifier_ot_ec_elite_visual");
    }
    NoDrawLease.acquireNoDraw(npc, "dead_corpse");
    Dresser.cleanupUnitAttachments(npc, false);
}

export function drainDeferredRemovals(): void {
    if (!IsServer()) return;
    ST.deathWorld = undefined;
    if (ST.deferredItemRemovals.length === 0 && ST.deferredNpcRemovals.length === 0) {
        return;
    }
    const now = GameRules.GetGameTime();
    const dueItemByIdx: Record<number, true | undefined> = {};
    const dueNpcByIdx: Record<number, CDOTA_BaseNPC | undefined> = {};
    const dueNpcs: CDOTA_BaseNPC[] = [];
    let hasDueItems = false;

    if (ST.deferredItemRemovals.length > 0) {
        let w = 0;
        for (let i = 0; i < ST.deferredItemRemovals.length; i++) {
            const it = ST.deferredItemRemovals[i];
            if (it === undefined || it.IsNull()) continue;
            const itIdx = it.entindex() as number;
            if (it.NumModifiersUsingAbility() === 0) {
                LC.removeCleanDeferredItem(it, itIdx);
                continue;
            }
            let meta = ST.deferredItemRetryByIdx[itIdx];
            if (meta === undefined || meta.ent !== it) {
                meta = {
                    ent: it,
                    nextTryAt: now,
                    delaySec: ST.deferredRetryInitSec,
                    attempts: 0,
                    firstQueuedAt: now,
                };
                ST.deferredItemRetryByIdx[itIdx] = meta;
            }
            if (now >= meta.nextTryAt) {
                if (meta.attempts >= ST.deferredMaxAttempts || now - meta.firstQueuedAt >= ST.deferredMaxAgeSec) {
                    const ownerIdx = ST.deferredItemOwnerByIdx[itIdx];
                    if (ownerIdx !== undefined && ownerIdx > 0) {
                        ST.graveyardItemByOwnerIdx[ownerIdx] = it;
                    }
                    ST.deferredItemOwnerByIdx[itIdx] = undefined;
                    ST.deferredItemRetryByIdx[itIdx] = undefined;
                    continue;
                }
                dueItemByIdx[itIdx] = true;
                hasDueItems = true;
            }
            ST.deferredItemRemovals[w] = it;
            w += 1;
        }
        ST.deferredItemRemovals.length = w;
        if (w === 0) {
            for (const k in ST.deferredItemOwnerByIdx) {
                ST.deferredItemOwnerByIdx[k] = undefined;
            }
            for (const k in ST.deferredItemRetryByIdx) {
                ST.deferredItemRetryByIdx[k] = undefined;
            }
        }
    }

    if (ST.deferredNpcRemovals.length > 0) {
        let w = 0;
        for (let i = 0; i < ST.deferredNpcRemovals.length; i++) {
            const u = ST.deferredNpcRemovals[i];
            if (u === undefined || u.IsNull()) continue;
            const uIdx = u.entindex() as number;
            let meta = ST.deferredNpcRetryByIdx[uIdx];
            if (meta === undefined || meta.ent !== u) {
                meta = {
                    ent: u,
                    nextTryAt: now,
                    delaySec: ST.deferredRetryInitSec,
                    attempts: 0,
                    firstQueuedAt: now,
                };
                ST.deferredNpcRetryByIdx[uIdx] = meta;
            }
            if (now >= meta.nextTryAt) {
                if (meta.attempts >= ST.deferredMaxAttempts || now - meta.firstQueuedAt >= ST.deferredMaxAgeSec) {
                    SoA.setEntFlag(u, SoA.UnitFlag.BANISHED, true);
                    if (u.IsAlive() && !u.HasModifier("modifier_ot_banished")) {
                        u.AddNewModifier(u, undefined, "modifier_ot_banished", {});
                    }
                    NoDrawLease.acquireNoDraw(u, "deferred_remove");
                    ST.deferredNpcRetryByIdx[uIdx] = undefined;
                    continue;
                }
                dueNpcByIdx[uIdx] = u;
                dueNpcs.push(u);
            }
            ST.deferredNpcRemovals[w] = u;
            w += 1;
        }
        ST.deferredNpcRemovals.length = w;
        if (w === 0) {
            for (const k in ST.deferredNpcRetryByIdx) {
                ST.deferredNpcRetryByIdx[k] = undefined;
            }
        }
    }

    if (!hasDueItems && dueNpcs.length === 0) {
        return;
    }

    for (let i = 0; i < dueNpcs.length; i++) {
        const u = dueNpcs[i];
        if (!u.IsNull()) {
            LC.interruptAndDestroyNpcSelfModifiers(u);
        }
    }

    const worldUnits = LC.findAllWorldNpcsForTeardown();
    const liveThinkerOwnerSet: Record<number, true | undefined> = {};
    LC.stripBatchThinkers(dueNpcByIdx, dueItemByIdx, hasDueItems, liveThinkerOwnerSet);
    LC.stripBatchCrossUnitModifiers(worldUnits, dueNpcByIdx, dueItemByIdx, hasDueItems);

    if (hasDueItems && ST.deferredItemRemovals.length > 0) {
        let w = 0;
        for (let i = 0; i < ST.deferredItemRemovals.length; i++) {
            const it = ST.deferredItemRemovals[i];
            if (it === undefined || it.IsNull()) continue;
            const itIdx = it.entindex() as number;
            if (dueItemByIdx[itIdx] === true) {
                if (it.NumModifiersUsingAbility() === 0) {
                    LC.removeCleanDeferredItem(it, itIdx);
                    continue;
                }
                const meta = ST.deferredItemRetryByIdx[itIdx];
                if (meta !== undefined && meta.ent === it) {
                    meta.attempts += 1;
                    meta.delaySec = math.min(ST.deferredRetryMaxSec, meta.delaySec * 2.0);
                    meta.nextTryAt = now + meta.delaySec;
                }
            }
            if (!it.IsNull()) {
                ST.deferredItemRemovals[w] = it;
                w += 1;
            }
        }
        ST.deferredItemRemovals.length = w;
        if (w === 0) {
            for (const k in ST.deferredItemOwnerByIdx) {
                ST.deferredItemOwnerByIdx[k] = undefined;
            }
            for (const k in ST.deferredItemRetryByIdx) {
                ST.deferredItemRetryByIdx[k] = undefined;
            }
        }
    }

    if (dueNpcs.length > 0 && ST.deferredNpcRemovals.length > 0) {
        let w = 0;
        for (let i = 0; i < ST.deferredNpcRemovals.length; i++) {
            const u = ST.deferredNpcRemovals[i];
            if (u === undefined || u.IsNull()) continue;
            const uIdx = u.entindex() as number;
            if (dueNpcByIdx[uIdx] === u) {
                LC.zeroNpcAbilitiesAfterModifierPurge(u);
                if (u.IsNull()) continue;
                const stuckIt = ST.graveyardItemByOwnerIdx[uIdx];
                if (stuckIt !== undefined && (stuckIt.IsNull() || stuckIt.NumModifiersUsingAbility() === 0)) {
                    ST.graveyardItemByOwnerIdx[uIdx] = undefined;
                }
                const hasRefs =
                    liveThinkerOwnerSet[uIdx] === true ||
                    ST.graveyardItemByOwnerIdx[uIdx] !== undefined ||
                    LC.hasNpcAbilityOrItemModRefs(u);
                if (!u.IsNull() && !hasRefs) {
                    ST.deferredNpcRetryByIdx[uIdx] = undefined;
                    NoDrawLease.clearAllNoDraw(u);
                    if (ST.hullInvalidateHook !== undefined) {
                        ST.hullInvalidateHook(uIdx);
                    }
                    SoA.resetUnitSlot(uIdx);
                    UTIL_Remove(u);
                    continue;
                }
                if (!u.IsNull()) {
                    SoA.setEntFlag(u, SoA.UnitFlag.BANISHED, true);
                    if (u.IsAlive() && !u.HasModifier("modifier_ot_banished")) {
                        u.AddNewModifier(u, undefined, "modifier_ot_banished", {});
                    }
                    NoDrawLease.acquireNoDraw(u, "deferred_remove");
                    const meta = ST.deferredNpcRetryByIdx[uIdx];
                    if (meta !== undefined && meta.ent === u) {
                        meta.attempts += 1;
                        meta.delaySec = math.min(ST.deferredRetryMaxSec, meta.delaySec * 2.0);
                        meta.nextTryAt = now + meta.delaySec;
                    }
                }
            }
            if (!u.IsNull()) {
                ST.deferredNpcRemovals[w] = u;
                w += 1;
            }
        }
        ST.deferredNpcRemovals.length = w;
        if (w === 0) {
            for (const k in ST.deferredNpcRetryByIdx) {
                ST.deferredNpcRetryByIdx[k] = undefined;
            }
        }
    }
}

export function safeRemoveEntity(ent: CBaseEntity | undefined, allowFurArmySoldier = false): void {
    if (!IsServer() || ent === undefined || ent.IsNull()) return;
    const maybeNpc = ent as CDOTA_BaseNPC;
    const isNpc = typeof maybeNpc.IsBaseNPC === "function" && maybeNpc.IsBaseNPC();
    if (isNpc && SoA.isEngineManagedHelperUnit(maybeNpc, !allowFurArmySoldier)) {
        return;
    }
    const eIdx = ent.entindex() as number;
    if (ST.removingEntGuard[eIdx] === true) return;
    ST.removingEntGuard[eIdx] = true;
    if (isNpc) {
        removeEntityBatch([], false, maybeNpc);
        if (typeof maybeNpc.HasInventory === "function" && maybeNpc.HasInventory()) {
            for (let s = 0; s <= 17; s++) {
                const it = maybeNpc.GetItemInSlot(s);
                if (it !== undefined && !it.IsNull()) {
                    if (LC.detachItemForRemoval(it, eIdx)) {
                        if (it.NumModifiersUsingAbility() > 0) {
                            LC.destroyModifiersReferencingAbility(it);
                        }
                        LC.finalizeDetachedItem(it);
                    }
                }
            }
        }
        LC.interruptAndDestroyNpcSelfModifiers(maybeNpc);
        LC.destroyModifiersReferencingCaster(maybeNpc);
        LC.zeroNpcAbilitiesAfterModifierPurge(maybeNpc);
        if (!ent.IsNull() && hasActiveEngineReferences(maybeNpc)) {
            LC.deferNpcRemoval(maybeNpc, eIdx);
            ST.removingEntGuard[eIdx] = undefined;
            return;
        }
    }
    LC.finalizeEntityDestroy(ent, eIdx);
    ST.removingEntGuard[eIdx] = undefined;
}

export function safeRemoveEntitiesBatch(
    npcs: readonly (CDOTA_BaseNPC | undefined)[],
    allowFurArmySoldier = false,
): void {
    if (!IsServer() || npcs.length === 0) return;
    removeEntityBatch(npcs, allowFurArmySoldier);
}

function removeEntityBatch(
    npcs: readonly (CDOTA_BaseNPC | undefined)[],
    allowFurArmySoldier: boolean,
    summonsOf?: CDOTA_BaseNPC,
    death = false,
): void {
    const targets: CDOTA_BaseNPC[] = [];
    const targetIdxs: number[] = [];
    const targetByIdx: Record<number, CDOTA_BaseNPC | undefined> = {};

    for (let i = 0; i < npcs.length; i++) {
        const ent = npcs[i];
        if (ent === undefined || ent.IsNull()) continue;
        const isNpc = typeof ent.IsBaseNPC === "function" && ent.IsBaseNPC();
        if (isNpc && SoA.isEngineManagedHelperUnit(ent, !allowFurArmySoldier)) continue;
        const eIdx = ent.entindex() as number;
        if (ST.removingEntGuard[eIdx] === true || targetByIdx[eIdx] !== undefined) continue;
        ST.removingEntGuard[eIdx] = true;
        targetByIdx[eIdx] = ent;
        targets.push(ent);
        targetIdxs.push(eIdx);
    }
    const ownerIdx = summonsOf !== undefined ? (summonsOf.entindex() as number) : -1;
    if (ownerIdx >= 0) targetByIdx[ownerIdx] = summonsOf;
    else if (targets.length === 0) return;
    const frame = death ? GetFrameCount() : -1;
    let worldUnits = death && ST.deathWorldFrame === frame ? ST.deathWorld : undefined;
    let revision: number;
    do {
        revision = ST.spawnRevision;
        if (!worldUnits) {
            worldUnits = LC.findAllWorldNpcsForTeardown();
            if (death) {
                ST.deathWorld = worldUnits;
                ST.deathWorldFrame = frame;
            }
        }
        LC.collectBatchOwnedSummons(worldUnits, targets, targetIdxs, targetByIdx);
        if (revision !== ST.spawnRevision) worldUnits = undefined;
    } while (!worldUnits);
    if (targets.length === 0) return;
    if (ownerIdx >= 0) delete targetByIdx[ownerIdx];

    const pendingItems: CDOTA_Item[] = [];
    const pendingItemByIdx: Record<number, true | undefined> = {};
    let hasPendingItems = false;

    for (let i = 0; i < targets.length; i++) {
        const npc = targets[i];
        if (npc.IsNull()) continue;
        const isNpc = typeof npc.IsBaseNPC === "function" && npc.IsBaseNPC();
        if (!isNpc) continue;
        if (typeof npc.HasInventory === "function" && npc.HasInventory()) {
            for (let s = 0; s <= 17; s++) {
                const it = npc.GetItemInSlot(s);
                if (it === undefined || it.IsNull()) continue;
                if (!LC.detachItemForRemoval(it, targetIdxs[i])) continue;
                if (it.NumModifiersUsingAbility() === 0) {
                    LC.finalizeDetachedItem(it);
                } else {
                    const itIdx = it.entindex() as number;
                    if (pendingItemByIdx[itIdx] !== true) {
                        pendingItemByIdx[itIdx] = true;
                        pendingItems.push(it);
                        hasPendingItems = true;
                    }
                }
            }
        }
        LC.interruptAndDestroyNpcSelfModifiers(npc);
    }

    const liveThinkerOwnerSet: Record<number, true | undefined> = {};
    LC.stripBatchThinkers(targetByIdx, pendingItemByIdx, hasPendingItems, liveThinkerOwnerSet);
    LC.stripBatchCrossUnitModifiers(worldUnits, targetByIdx, pendingItemByIdx, hasPendingItems);

    for (let i = 0; i < targets.length; i++) {
        const npc = targets[i];
        if (!npc.IsNull() && typeof npc.IsBaseNPC === "function" && npc.IsBaseNPC()) {
            LC.zeroNpcAbilitiesAfterModifierPurge(npc);
        }
    }

    for (let i = 0; i < pendingItems.length; i++) {
        LC.finalizeDetachedItem(pendingItems[i]);
    }

    for (let i = 0; i < targets.length; i++) {
        const ent = targets[i];
        const eIdx = targetIdxs[i];
        if (ent.IsNull()) continue;
        const isNpc = typeof ent.IsBaseNPC === "function" && ent.IsBaseNPC();
        if (isNpc && (LC.hasNpcAbilityOrItemModRefs(ent) || liveThinkerOwnerSet[eIdx] === true)) {
            LC.deferNpcRemoval(ent, eIdx);
        } else {
            LC.finalizeEntityDestroy(ent, eIdx);
        }
    }
    for (let i = 0; i < targetIdxs.length; i++) {
        ST.removingEntGuard[targetIdxs[i]] = undefined;
    }
}

export function isProtectedUnitWearableChild(child: CBaseEntity | undefined): boolean {
    if (child === undefined || child.IsNull()) return false;
    return SoA.hasEntFlag(
        child,
        SoA.UnitFlag.COSMETIC_PROP |
            SoA.UnitFlag.FOREIGN_HIDDEN |
            SoA.UnitFlag.TRANSFORM_HIDDEN |
            SoA.UnitFlag.HIDDEN_ERROR_WEARABLE,
    );
}

export function reassertTinyRigIfNeeded(hero: CDOTA_BaseNPC | undefined): void {
    if (hero === undefined || hero.IsNull()) return;
    Dresser.reassertTinyCustomRig(hero);
}

export function notifyPersistentUnitBanished(u: CDOTA_BaseNPC | undefined, attacker?: CDOTA_BaseNPC): void {
    UnitEventHub.onPersistentUnitBanished(u, attacker);
}

export function rebindPersistentUnitHubPassives(u: CDOTA_BaseNPC | undefined): void {
    UnitEventHub.rebindUnitPassives(u);
}

export interface IllusionCloneSourceLookupHost {
    commanderHero?: CDOTA_BaseNPC_Hero;
    playerID: PlayerID;
    spawnedEnemies: readonly CDOTA_BaseNPC[];
    IsCommanderReady(): boolean;
}

export function resolveIllusionOrCloneSourceUnit(
    gm: IllusionCloneSourceLookupHost,
    npc: CDOTA_BaseNPC | undefined,
): CDOTA_BaseNPC | undefined {
    if (npc === undefined || npc.IsNull()) return undefined;
    const maybeRep = npc as CDOTA_BaseNPC & {
        GetReplicatingOtherHeroModel?: (this: CDOTA_BaseNPC) => CDOTA_BaseNPC | undefined;
    };
    if (typeof maybeRep.GetReplicatingOtherHeroModel === "function") {
        const [ok, rep] = pcall(maybeRep.GetReplicatingOtherHeroModel, maybeRep);
        if (ok && rep !== undefined && !rep.IsNull() && rep !== npc) {
            return rep;
        }
    }
    const ownerEnt = npc.GetOwnerEntity() as CDOTA_BaseNPC | undefined;
    if (
        ownerEnt !== undefined &&
        !ownerEnt.IsNull() &&
        ownerEnt !== npc &&
        typeof ownerEnt.GetUnitName === "function" &&
        ownerEnt.GetUnitName() === npc.GetUnitName()
    ) {
        return ownerEnt;
    }
    const uName = npc.GetUnitName();
    const npcOrg = npc.GetAbsOrigin();
    const pickClosest = (cands: CDOTA_BaseNPC[]): CDOTA_BaseNPC | undefined => {
        if (cands.length === 0) return undefined;
        if (cands.length === 1) return cands[0];
        let best = cands[0];
        let bestD2 = 1e18;
        for (let k = 0; k < cands.length; k++) {
            const c = cands[k];
            const o = c.GetAbsOrigin();
            const dx = o.x - npcOrg.x;
            const dy = o.y - npcOrg.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) {
                bestD2 = d2;
                best = c;
            }
        }
        return best;
    };
    const commander =
        gm.IsCommanderReady() && gm.commanderHero !== npc && gm.commanderHero!.GetUnitName() === uName
            ? gm.commanderHero
            : undefined;
    if (npc.GetTeamNumber() === DotaTeam.GOODGUYS || npc.GetPlayerOwnerID() === gm.playerID) return commander;
    const badCands: CDOTA_BaseNPC[] = [];
    for (let i = 0; i < gm.spawnedEnemies.length; i++) {
        const e = gm.spawnedEnemies[i];
        if (e !== undefined && !e.IsNull() && e !== npc && e.GetUnitName() === uName) {
            badCands.push(e);
        }
    }
    return pickClosest(badCands) ?? commander;
}

if (typeof IsServer === "function" && IsServer()) {
    syncLifecycleQueues();
}
