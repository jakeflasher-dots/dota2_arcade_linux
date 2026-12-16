/**
 * Order and inventory filters for the Commander across preparation and combat.
 * Enforces manual-control gating, Commander-only equipment rules, Neutral walk-to-cast,
 * and blocked boss-target spell guards without Sanctuary practice-rect coupling.
 */

import * as AiSpecs from "../data/ai_cast_specs_generated";
import { isEquipmentMuted } from "../items/ot_timewarped_common";
import { OmgHooks } from "../omg/omg_hooks_bridge";
import { getSafeBehaviorBits } from "../shared/ability_behavior";
import { isBossRelic } from "../shared/boss_relics";
import { ACTIVE_ITEM_SLOTS, NEUTRAL_EQUIP_SLOT, isAegisItem, isTpOrNeutralEligibleItem } from "../shared/equipment_slots";
import { NEUTRAL_SLOT_BY_ITEM } from "../shared/neutral_slots_generated";
import { cleanupUnitAttachments, dressCommanderHero } from "../units/unit_dresser";
import { getRuntimeHost } from "./combat_runtime_host";
import { BLESSING_SPEC_BY_ITEM, isCommanderSlotEligibleItem, type CommanderInventory } from "./commander_inventory";
import { safeRemoveItem } from "./entity_lifecycle";
import { OverhaulHooks } from "./overhaul_hooks_bridge";
import { perfFlags, recordOrderBlocked } from "./perf_trace";
import {
    UnitFlag,
    UnitFlag2,
    UnitStateSoA,
    hasEntFlag,
    hasUnitFlag,
    hasUnitFlag2,
    isHeroTargetEligible,
    registerUnitOrderLockedPredicate,
    setEntFlag,
    setUnitFlag2,
} from "./unit_state_soa";

const SINGLE_PLAYER_ID: PlayerID = 0;
const LOCAL_FLAG2_BOSS_SPELL_AUDITED = 1 << 29;
const MOD_DAZZLE_NOTHL_SOUL_CLONE = "modifier_dazzle_nothl_projection_soul_clone";

const BLOCKED_BOSS_TARGET_FLAGS =
    UnitFlag.PERSISTENT |
    UnitFlag.IS_COMMANDER |
    UnitFlag.IS_CAPTAIN |
    UnitFlag.IS_HERO_CREEP |
    UnitFlag.IS_ENEMY_LEADER;

function recordManualHeroOrderGoal(
    cmd: CDOTA_BaseNPC_Hero | undefined,
    event: ExecuteOrderFilterEvent,
    order: UnitOrder,
    tgtIdx: number,
): void {
    if (cmd === undefined || cmd.IsNull()) return;
    const cIdx = cmd.entindex() as number;
    if (cIdx <= 0 || cIdx > 16382) return;
    if (order === UnitOrder.STOP || order === UnitOrder.HOLD_POSITION) {
        UnitStateSoA.heroOrderGoalUntil[cIdx] = 0;
        return;
    }
    if (
        order === UnitOrder.MOVE_TO_POSITION ||
        order === UnitOrder.ATTACK_MOVE ||
        order === UnitOrder.MOVE_TO_DIRECTION
    ) {
        UnitStateSoA.heroOrderGoalX[cIdx] = event.position_x ?? 0;
        UnitStateSoA.heroOrderGoalY[cIdx] = event.position_y ?? 0;
        UnitStateSoA.heroOrderGoalUntil[cIdx] = GameRules.GetGameTime() + 0.65;
        return;
    }
    if ((order === UnitOrder.MOVE_TO_TARGET || order === UnitOrder.ATTACK_TARGET) && tgtIdx > 0) {
        const tgt = EntIndexToHScript(tgtIdx as EntityIndex);
        if (tgt !== undefined && !tgt.IsNull()) {
            const p = tgt.GetAbsOrigin();
            UnitStateSoA.heroOrderGoalX[cIdx] = p.x;
            UnitStateSoA.heroOrderGoalY[cIdx] = p.y;
            UnitStateSoA.heroOrderGoalUntil[cIdx] = GameRules.GetGameTime() + 0.65;
        }
    }
}

function isValidMoveSlot(slot: number): boolean {
    return (slot >= 0 && slot <= 8) || slot === 15 || slot === 16;
}

export interface OtOrderFilterHooks {
    getCommander: () => CDOTA_BaseNPC_Hero | undefined;
    canTrainCommanderAbility: (name: string) => boolean;
    getPhase: () => string;
    getArenaOrigin: () => Vector;
    getBattlegroundOrderClamp?: () => { halfX: number; halfY: number };
    isManualCommanderCombat?: () => boolean;
    inventory?: CommanderInventory;
    onCommanderInventoryEvent?: () => void;
    withBatchBuildSync?: <T>(fn: () => T) => T;
}

function unitHasBossBlockedSpellCached(uIdx: number): boolean {
    if (uIdx <= 0 || uIdx > 16382) return true;
    const f2 = UnitStateSoA.flags2[uIdx];
    // The bear acquires borrowed spells on demand. A negative scan would
    // become stale as soon as the owner used another ability.
    if ((f2 & (UnitFlag2.HAS_BOSS_BLOCKED_SPELL | UnitFlag2.SPIRIT_BEAR)) !== 0) {
        return true;
    }
    if ((f2 & LOCAL_FLAG2_BOSS_SPELL_AUDITED) !== 0) {
        return false;
    }
    const u = EntIndexToHScript(uIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
    if (u === undefined || u.IsNull()) {
        return false;
    }
    let hasBlocked = false;
    const abCap = typeof u.GetAbilityCount === "function" ? u.GetAbilityCount() : 0;
    for (let i = 0; i < abCap; i++) {
        const ab = u.GetAbilityByIndex(i);
        if (ab !== undefined && !ab.IsNull() && AiSpecs.BLOCKED_BOSS_TARGET_SPELLS_GEN[ab.GetAbilityName()]) {
            hasBlocked = true;
            break;
        }
    }
    if (!hasBlocked && typeof u.HasInventory === "function" && u.HasInventory()) {
        for (const s of ACTIVE_ITEM_SLOTS) {
            const it = u.GetItemInSlot(s);
            if (it !== undefined && !it.IsNull() && AiSpecs.BLOCKED_BOSS_TARGET_SPELLS_GEN[it.GetAbilityName()]) {
                hasBlocked = true;
                break;
            }
        }
    }
    UnitStateSoA.flags2[uIdx] |=
        LOCAL_FLAG2_BOSS_SPELL_AUDITED | (hasBlocked ? UnitFlag2.HAS_BOSS_BLOCKED_SPELL : 0);
    return hasBlocked;
}

interface PendingNeutralCastState {
    unitEntIdx: number;
    itemEntIdx: number;
    order: UnitOrder;
    targetEntIdx: number;
    posX: number;
    posY: number;
    posZ: number;
    lastMoveX: number;
    lastMoveY: number;
    expiresAt: number;
    originPhase: string;
    originManualCombat: boolean;
}

interface OtInventoryLockState {
    serverAiOrdersAllowed: boolean;
    inItemAddedFilter: boolean;
    filtersInstalled: boolean;
    nativeDuelCasterVerifyUntil: Record<number, number | undefined>;
    pendingNeutralCast?: PendingNeutralCastState;
}

function getOrCreateInventoryLockState(): OtInventoryLockState {
    const g = globalThis as unknown as { __otInventoryLockState?: OtInventoryLockState };
    if (g.__otInventoryLockState === undefined) {
        g.__otInventoryLockState = {
            serverAiOrdersAllowed: false,
            inItemAddedFilter: false,
            filtersInstalled: false,
            nativeDuelCasterVerifyUntil: {},
        };
    } else {
        const s = g.__otInventoryLockState;
        s.serverAiOrdersAllowed ??= false;
        s.inItemAddedFilter ??= false;
        s.filtersInstalled ??= false;
        s.nativeDuelCasterVerifyUntil ??= {};
    }
    return g.__otInventoryLockState;
}

const lockState = getOrCreateInventoryLockState();

export function markNativeDuelCasterWindow(entIdx: number, untilTime: number): void {
    if (entIdx > 0) {
        const prev = lockState.nativeDuelCasterVerifyUntil[entIdx] ?? 0;
        if (untilTime > prev) {
            lockState.nativeDuelCasterVerifyUntil[entIdx] = untilTime;
        }
    }
}

(
    globalThis as unknown as {
        __otMarkNativeDuelCasterWindow?: (entIdx: number, untilTime: number) => void;
    }
).__otMarkNativeDuelCasterWindow = markNativeDuelCasterWindow;

/**
 * Zero-scan C++ bitfield check (`IsCommandRestricted()` / `IsTaunted()`) plus `O(1)`
 * window verification for the caster of native `modifier_legion_commander_duel`.
 */
export function isUnitOrderLockedFast(u: CDOTA_BaseNPC, entIdx?: number, now?: number): boolean {
    if (u.IsCommandRestricted() || u.IsTaunted()) {
        return true;
    }
    const idx = entIdx ?? (u.entindex() as number);
    const until = lockState.nativeDuelCasterVerifyUntil[idx];
    if (until !== undefined && until > 0) {
        const tNow = now ?? GameRules.GetGameTime();
        if (until > tNow && u.HasModifier("modifier_legion_commander_duel")) {
            return true;
        }
        lockState.nativeDuelCasterVerifyUntil[idx] = 0;
    }
    return false;
}

registerUnitOrderLockedPredicate(isUnitOrderLockedFast);

export function setServerAiOrdersAllowed(allow: boolean): void {
    lockState.serverAiOrdersAllowed = allow;
    if (!allow) {
        lockState.nativeDuelCasterVerifyUntil = {};
    }
}

export function setUnitAllowItemSync(unit: CDOTA_BaseNPC, allow: boolean): void {
    setEntFlag(unit, UnitFlag.ALLOW_ITEM_SYNC, allow);
}

export function cleanupCommanderCosmetics(commander: CDOTA_BaseNPC_Hero | undefined): void {
    if (commander === undefined || commander.IsNull()) return;
    cleanupUnitAttachments(commander, false);
    setEntFlag(commander, UnitFlag.CMD_COSMETICS_APPLIED, false);
}

/** Applies curated Commander custom skinset via `dressCommanderHero` while protecting foreign-hidden wearables. */
export function applyMainCommanderCosmeticSet(commander: CDOTA_BaseNPC_Hero): void {
    dressCommanderHero(commander);
    setEntFlag(commander, UnitFlag.CMD_COSMETICS_APPLIED, true);
}

function findCommanderItemAndSlot(
    cmd: CDOTA_BaseNPC_Hero | undefined,
    itemEntIdx: EntityIndex | undefined,
): { slot: number; item: CDOTA_Item } | undefined {
    if (cmd === undefined || cmd.IsNull() || itemEntIdx === undefined || (itemEntIdx as number) <= 0) return undefined;
    const item = EntIndexToHScript(itemEntIdx) as CDOTA_Item | undefined;
    if (item === undefined || item.IsNull() || typeof item.IsItem !== "function" || !item.IsItem()) {
        return undefined;
    }
    for (let s = 0; s <= 16; s++) {
        if (cmd.GetItemInSlot(s) === item) {
            return { slot: s, item };
        }
    }
    return undefined;
}

function isInventoryOrder(order: UnitOrder): boolean {
    return (
        order === UnitOrder.PURCHASE_ITEM ||
        order === UnitOrder.PICKUP_ITEM ||
        order === UnitOrder.SELL_ITEM ||
        order === UnitOrder.SET_ITEM_MARK_FOR_SELL ||
        order === UnitOrder.DISASSEMBLE_ITEM ||
        order === UnitOrder.MOVE_ITEM ||
        order === UnitOrder.SET_ITEM_COMBINE_LOCK ||
        order === UnitOrder.DROP_ITEM ||
        order === UnitOrder.DROP_ITEM_AT_FOUNTAIN ||
        order === UnitOrder.EJECT_ITEM_FROM_STASH ||
        order === UnitOrder.GIVE_ITEM
    );
}

function handleNonCombatItemOrder(
    event: ExecuteOrderFilterEvent,
    order: UnitOrder,
    cmd: CDOTA_BaseNPC_Hero | undefined,
    inventory: CommanderInventory | undefined,
    tgtIdx: number,
    runBatched: <T>(fn: () => T) => T,
    notifyCmdInventory: () => void,
    schedulePostOrderReconcile: () => void,
): boolean | undefined {
    if (!isInventoryOrder(order)) return undefined;
    if (
        order === UnitOrder.PICKUP_ITEM ||
        order === UnitOrder.GIVE_ITEM ||
        order === UnitOrder.DROP_ITEM ||
        order === UnitOrder.DROP_ITEM_AT_FOUNTAIN ||
        order === UnitOrder.SET_ITEM_MARK_FOR_SELL ||
        order === UnitOrder.DISASSEMBLE_ITEM ||
        order === UnitOrder.SET_ITEM_COMBINE_LOCK ||
        order === UnitOrder.EJECT_ITEM_FROM_STASH
    ) {
        return false;
    }

    const loc = findCommanderItemAndSlot(cmd, event.entindex_ability);
    if (loc === undefined || !isValidMoveSlot(loc.slot)) return false;
    const locItemName = loc.item.GetAbilityName();
    if (!isCommanderSlotEligibleItem(loc.slot, locItemName)) return false;

    if (inventory !== undefined) {
        if (order === UnitOrder.SELL_ITEM) {
            runBatched(() => {
                inventory.SellSlot(loc.slot);
                notifyCmdInventory();
            });
            return false;
        }
        if (order === UnitOrder.MOVE_ITEM && isValidMoveSlot(tgtIdx) && tgtIdx !== loc.slot) {
            runBatched(() => {
                inventory.MoveSlot(loc.slot, tgtIdx);
                notifyCmdInventory();
            });
        }
        return false;
    }

    if (order === UnitOrder.MOVE_ITEM && cmd !== undefined && isCommanderSlotEligibleItem(tgtIdx, locItemName)) {
        const other = cmd.GetItemInSlot(tgtIdx);
        if (other && !other.IsNull() && !isCommanderSlotEligibleItem(loc.slot, other.GetAbilityName())) return false;
        event.units = { "0": cmd.entindex() };
        schedulePostOrderReconcile();
        return true;
    }
    return false;
}

function isItemHeldByCommander(cmd: CDOTA_BaseNPC_Hero, itemEntIdx: EntityIndex | undefined): boolean {
    if (itemEntIdx === undefined || (itemEntIdx as number) <= 0) return false;
    const item = EntIndexToHScript(itemEntIdx) as CDOTA_Item | undefined;
    if (item === undefined || item.IsNull()) return false;
    for (let slot = 0; slot <= 16; slot++) {
        if (cmd.GetItemInSlot(slot) === item) return true;
    }
    return false;
}

const keptScratch: EntityIndex[] = [];
const UNIT_KEY_STRINGS: readonly string[] = [
    "0", "1", "2", "3", "4", "5", "6", "7",
    "8", "9", "10", "11", "12", "13", "14", "15",
    "16", "17", "18", "19", "20", "21", "22", "23",
    "24", "25", "26", "27", "28", "29", "30", "31",
];

function isHeroCloneUnit(u: CDOTA_BaseNPC | undefined): u is CDOTA_BaseNPC_Hero {
    if (u === undefined || u.IsNull() || !u.IsHero() || hasUnitFlag2(u.entindex() as number, UnitFlag2.SPIRIT_BEAR)) {
        return false;
    }
    return (
        (typeof u.IsClone === "function" && u.IsClone()) ||
        (typeof u.IsTempestDouble === "function" && u.IsTempestDouble()) ||
        u.HasModifier(MOD_DAZZLE_NOTHL_SOUL_CLONE)
    );
}

function isDazzleNothlSoulInventoryTarget(parent: CDOTA_BaseNPC, itemName: string): boolean {
    if (parent.HasModifier(MOD_DAZZLE_NOTHL_SOUL_CLONE)) {
        return itemName !== "item_tpscroll";
    }
    return (
        itemName !== "item_tpscroll" &&
        parent.GetUnitName() === "npc_dota_hero_dazzle" &&
        typeof parent.IsHero === "function" &&
        parent.IsHero() &&
        !parent.IsIllusion() &&
        parent.GetTeamNumber() === DotaTeam.GOODGUYS &&
        !hasEntFlag(parent, UnitFlag.PERSISTENT | UnitFlag.OMG_PROXY)
    );
}

function tryInterceptSoloSolarGuardianOrder(
    event: ExecuteOrderFilterEvent,
    order: UnitOrder,
    u0Idx: EntityIndex | undefined,
): boolean {
    if (order !== UnitOrder.CAST_POSITION && order !== UnitOrder.CAST_TARGET) return false;
    const abIdx = (event.entindex_ability ?? 0) as number;
    if (abIdx <= 0 || u0Idx === undefined || (u0Idx as number) <= 0) return false;
    const ab = EntIndexToHScript(abIdx as EntityIndex) as CDOTABaseAbility | undefined;
    if (ab === undefined || ab.IsNull() || ab.GetAbilityName() !== "dawnbreaker_solar_guardian") return false;
    const caster = EntIndexToHScript(u0Idx) as CDOTA_BaseNPC | undefined;
    if (caster === undefined || caster.IsNull() || !caster.IsAlive()) return false;
    let pos = Vector(event.position_x ?? 0, event.position_y ?? 0, event.position_z ?? 128);
    if (order === UnitOrder.CAST_TARGET) {
        const tgtIdx = (event.entindex_target ?? 0) as number;
        if (tgtIdx > 0) {
            const tgt = EntIndexToHScript(tgtIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
            if (tgt !== undefined && !tgt.IsNull()) pos = tgt.GetAbsOrigin();
        }
    }
    const handler = (
        globalThis as {
            __otTrySoloSolarGuardian?: (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, pos: Vector) => boolean;
        }
    ).__otTrySoloSolarGuardian;
    return handler !== undefined && handler(caster, ab, pos) === true;
}

function forwardOrderToArbiter(event: ExecuteOrderFilterEvent, cmd: CDOTA_BaseNPC_Hero | undefined): boolean {
    if (!(OmgHooks.activeDriverCount > 0)) return true;
    const onExecOrder = OmgHooks.onCommanderExecuteOrder;
    if (onExecOrder === undefined) return true;
    const units = event.units as Record<string, EntityIndex | undefined> | undefined;
    const u0 = units?.["0"];
    const cmdIdx = cmd !== undefined && !cmd.IsNull() ? cmd.entindex() : (-1 as EntityIndex);
    if (u0 === cmdIdx && units?.["1"] === undefined) {
        return onExecOrder(cmd, event);
    }
    if (u0 === undefined || (u0 as number) <= 0) {
        return cmd !== undefined ? onExecOrder(cmd, event) : true;
    }
    if (units?.["1"] === undefined) {
        if (!OmgHooks.hasCloneDrivers) return true;
        const ent0 = EntIndexToHScript(u0) as CDOTA_BaseNPC | undefined;
        if (
            isHeroCloneUnit(ent0) &&
            ent0.GetTeamNumber() === DotaTeam.GOODGUYS &&
            !hasEntFlag(ent0, UnitFlag.PERSISTENT | UnitFlag.OMG_PROXY)
        ) {
            return onExecOrder(ent0, event);
        }
        return true;
    }
    for (const k in units) {
        const idx = units[k];
        if (idx === undefined || (idx as number) <= 0) continue;
        if (idx === cmdIdx) {
            if (!onExecOrder(cmd, event)) return false;
        } else if (OmgHooks.hasCloneDrivers) {
            const ent = EntIndexToHScript(idx) as CDOTA_BaseNPC | undefined;
            if (
                isHeroCloneUnit(ent) &&
                ent.GetTeamNumber() === DotaTeam.GOODGUYS &&
                !hasEntFlag(ent, UnitFlag.PERSISTENT | UnitFlag.OMG_PROXY) &&
                !onExecOrder(ent, event)
            ) {
                return false;
            }
        }
    }
    return true;
}

/** Filters `event.units` in-place to Commander and non-persistent GOODGUYS companions while stamping `2.5s` manual hold on summons. */
function isolateCommanderInOrderUnits(
    event: ExecuteOrderFilterEvent,
    cmd: CDOTA_BaseNPC_Hero | undefined,
    stampSummonHold: boolean,
): boolean {
    if (cmd === undefined || cmd.IsNull()) return false;
    const cmdIdx = cmd.entindex();
    const units = event.units as Record<string, EntityIndex | undefined> | undefined;
    if (units === undefined || units["0"] === undefined) {
        if (event.order_type === UnitOrder.MOVE_ITEM && isItemHeldByCommander(cmd, event.entindex_ability)) {
            event.units = { "0": cmdIdx };
            return true;
        }
        return false;
    }

    if (units["0"] === cmdIdx && units["1"] === undefined) {
        if (isUnitOrderLockedFast(cmd, cmdIdx as number)) return false;
        if (
            event.order_type === UnitOrder.MOVE_ITEM &&
            event.entindex_ability !== undefined &&
            (event.entindex_ability as number) > 0 &&
            !isItemHeldByCommander(cmd, event.entindex_ability)
        ) {
            return false;
        }
        return true;
    }

    const kept = keptScratch;
    kept.length = 0;
    let droppedAny = false;
    let totalKeys = 0;
    const holdUntil = stampSummonHold ? GameRules.GetGameTime() + 2.5 : 0;

    for (const k in units) {
        totalKeys += 1;
        const entIdx = units[k];
        if (entIdx === undefined || (entIdx as number) <= 0) {
            droppedAny = true;
            continue;
        }
        const eNum = entIdx as number;
        if (entIdx === cmdIdx) {
            if (isUnitOrderLockedFast(cmd, cmdIdx as number)) {
                droppedAny = true;
                continue;
            }
            kept.push(entIdx);
            continue;
        }
        if (hasUnitFlag2(eNum, UnitFlag2.SPIRIT_BEAR)) {
            droppedAny = true;
            continue;
        }
        const u = EntIndexToHScript(entIdx) as CDOTA_BaseNPC | undefined;
        if (
            u !== undefined &&
            !u.IsNull() &&
            u.GetTeamNumber !== undefined &&
            u.GetTeamNumber() === DotaTeam.GOODGUYS
        ) {
            const isSystemUnit = hasUnitFlag(eNum, UnitFlag.PERSISTENT | UnitFlag.OMG_PROXY) && u !== cmd;
            if (!isSystemUnit && u.IsAlive() && !isUnitOrderLockedFast(u, eNum)) {
                if (holdUntil > 0 && !isHeroCloneUnit(u)) {
                    UnitStateSoA.manualOrderHoldUntil[eNum] = holdUntil;
                }
                kept.push(entIdx);
                continue;
            }
        }
        droppedAny = true;
    }

    if (kept.length === 0) return false;
    if (
        event.order_type === UnitOrder.MOVE_ITEM &&
        event.entindex_ability !== undefined &&
        (event.entindex_ability as number) > 0 &&
        kept.indexOf(cmdIdx) >= 0 &&
        !isItemHeldByCommander(cmd, event.entindex_ability)
    ) {
        kept.length = 0;
        return false;
    }

    if (droppedAny || totalKeys !== kept.length || units["0"] !== kept[0]) {
        for (const k in units) units[k] = undefined;
        for (let i = 0; i < kept.length; i++) {
            units[UNIT_KEY_STRINGS[i] ?? tostring(i)] = kept[i];
        }
    }
    kept.length = 0;
    return true;
}

function isPositionClampedOrder(order: UnitOrder): boolean {
    return (
        order === UnitOrder.MOVE_TO_POSITION ||
        order === UnitOrder.MOVE_TO_DIRECTION ||
        order === UnitOrder.ATTACK_MOVE ||
        order === UnitOrder.PATROL ||
        order === UnitOrder.CAST_POSITION ||
        order === UnitOrder.VECTOR_TARGET_POSITION
    );
}

function isFriendlyPersistentTarget(tgtIdx: number, selfEnt: CDOTA_BaseNPC | undefined): boolean {
    if (tgtIdx <= 0 || !hasUnitFlag(tgtIdx, UnitFlag.PERSISTENT)) return false;
    const tgt = EntIndexToHScript(tgtIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
    return tgt !== undefined && !tgt.IsNull() && tgt !== selfEnt && tgt.GetTeamNumber() === DotaTeam.GOODGUYS;
}

function clampEventPositionToRect(
    event: ExecuteOrderFilterEvent,
    origin: Vector,
    minDx: number,
    maxDx: number,
    minDy: number,
    maxDy: number,
): void {
    const dx = event.position_x - origin.x;
    const dy = event.position_y - origin.y;
    if (dx < minDx) event.position_x = origin.x + minDx;
    else if (dx > maxDx) event.position_x = origin.x + maxDx;
    if (dy < minDy) event.position_y = origin.y + minDy;
    else if (dy > maxDy) event.position_y = origin.y + maxDy;
}

function isGlobalOrBlinkPointNeutralItem(itemName: string): boolean {
    return itemName === "item_ot_tw_arcane_blink" || itemName === "item_fallen_sky" || itemName.indexOf("_blink") >= 0;
}

function findEquippedNeutralItem(unit: CDOTA_BaseNPC, abIdxRaw: EntityIndex): CDOTA_Item | undefined {
    const it = unit.GetItemInSlot(NEUTRAL_EQUIP_SLOT);
    if (!it || it.IsNull() || it.entindex() !== abIdxRaw) return undefined;
    return NEUTRAL_SLOT_BY_ITEM[it.GetAbilityName()] === NEUTRAL_EQUIP_SLOT ? it : undefined;
}

function resolveEffectiveItemCastRange(
    caster: CDOTA_BaseNPC,
    castItem: CDOTA_Item,
    pos: Vector,
    tgt: CDOTA_BaseNPC | undefined,
): number {
    const baseRange = castItem.GetCastRange(pos, tgt);
    if (baseRange <= 0) return 0;
    const effRange =
        typeof castItem.GetEffectiveCastRange === "function"
            ? castItem.GetEffectiveCastRange(caster.GetAbsOrigin(), tgt as unknown as CBaseEntity)
            : 0;
    return Math.max(baseRange, effRange > 0 ? effRange : baseRange + caster.GetCastRangeBonus());
}

function isValidNeutralUnitTarget(
    caster: CDOTA_BaseNPC,
    castItem: CDOTA_Item,
    tgt: CDOTA_BaseNPC | undefined,
): tgt is CDOTA_BaseNPC {
    if (
        tgt === undefined ||
        tgt.IsNull() ||
        !tgt.IsAlive() ||
        tgt.IsInvulnerable() ||
        tgt.IsOutOfGame() ||
        tgt.IsUnselectable()
    ) {
        return false;
    }
    const teamFilter = castItem.GetAbilityTargetTeam();
    const sameTeam = tgt.GetTeamNumber() === caster.GetTeamNumber();
    if (teamFilter !== UnitTargetTeam.NONE) {
        if (sameTeam && (teamFilter & UnitTargetTeam.FRIENDLY) === 0) return false;
        if (!sameTeam && (teamFilter & UnitTargetTeam.ENEMY) === 0) return false;
    }
    if (!sameTeam) {
        const flagFilter = castItem.GetAbilityTargetFlags();
        if ((flagFilter & UnitTargetFlags.MAGIC_IMMUNE_ENEMIES) === 0 && tgt.IsMagicImmune()) return false;
    }
    const itemName = castItem.GetAbilityName();
    if (
        AiSpecs.BLOCKED_BOSS_TARGET_SPELLS_GEN[itemName] &&
        (tgt.IsHero() ||
            hasEntFlag(tgt, BLOCKED_BOSS_TARGET_FLAGS) ||
            (typeof tgt.IsAncient === "function" && tgt.IsAncient()))
    ) {
        return false;
    }
    if (AiSpecs.HERO_ONLY_TARGET_ABILITIES[itemName] && !isHeroTargetEligible(tgt)) return false;
    return true;
}

const bypassMoveOptsScratch: ExecuteOrderOptions = {
    UnitIndex: 0 as EntityIndex,
    OrderType: UnitOrder.MOVE_TO_POSITION,
    Position: undefined,
    Queue: false,
};

function execBypassMoveOrderSafe(this: void, opts: ExecuteOrderOptions): void {
    ExecuteOrderFromTable(opts);
}

function issueBypassMoveOrder(unit: CDOTA_BaseNPC, pos: Vector): void {
    const prevAllow = lockState.serverAiOrdersAllowed;
    lockState.serverAiOrdersAllowed = true;
    bypassMoveOptsScratch.UnitIndex = unit.entindex();
    bypassMoveOptsScratch.Position = pos;
    pcall(execBypassMoveOrderSafe, bypassMoveOptsScratch);
    bypassMoveOptsScratch.Position = undefined;
    lockState.serverAiOrdersAllowed = prevAllow;
}

function isUnitPresentInOrderUnits(event: ExecuteOrderFilterEvent, unitIdx: EntityIndex): boolean {
    const units = event.units as Record<string, EntityIndex | undefined> | undefined;
    if (units === undefined) return false;
    if (units["0"] === unitIdx) return true;
    for (const k in units) {
        if (units[k] === unitIdx) return true;
    }
    return false;
}

function isUnitAbleToCastNeutralItem(unit: CDOTA_BaseNPC, uIdx: number, now?: number): boolean {
    return (
        !unit.IsNull() &&
        unit.IsAlive() &&
        unit.HasInventory() &&
        !hasEntFlag(unit, UnitFlag.DEFEATED) &&
        !isUnitOrderLockedFast(unit, uIdx, now) &&
        !unit.IsMuted() &&
        !unit.IsStunned() &&
        !unit.IsHexed() &&
        !unit.IsNightmared() &&
        !unit.IsOutOfGame() &&
        !unit.IsChanneling()
    );
}

function startPendingWalkToNeutralCast(
    unit: CDOTA_BaseNPC,
    castItem: CDOTA_Item,
    order: UnitOrder,
    targetEntIdx: number,
    goalPos: Vector,
    getPhase: () => string,
    isManualCombat: () => boolean,
    onStateMutated?: () => void,
): void {
    const uIdx = unit.entindex() as number;
    if (!isUnitAbleToCastNeutralItem(unit, uIdx)) return;
    const iIdx = castItem.entindex() as number;
    const pending: PendingNeutralCastState = {
        unitEntIdx: uIdx,
        itemEntIdx: iIdx,
        order,
        targetEntIdx,
        posX: goalPos.x,
        posY: goalPos.y,
        posZ: goalPos.z,
        lastMoveX: goalPos.x,
        lastMoveY: goalPos.y,
        expiresAt: GameRules.GetGameTime() + 6.0,
        originPhase: getPhase(),
        originManualCombat: isManualCombat(),
    };
    lockState.pendingNeutralCast = pending;
    issueBypassMoveOrder(unit, goalPos);

    unit.SetContextThink(
        "OtPendingNeutralCast",
        () => {
            if (lockState.pendingNeutralCast !== pending) return undefined;
            const curPhase = getPhase();
            if (
                curPhase !== pending.originPhase ||
                (pending.originManualCombat && !isManualCombat()) ||
                (curPhase === "COMBAT" && !isManualCombat())
            ) {
                lockState.pendingNeutralCast = undefined;
                return undefined;
            }
            const now = GameRules.GetGameTime();
            if (now > pending.expiresAt || !isUnitAbleToCastNeutralItem(unit, uIdx, now)) {
                lockState.pendingNeutralCast = undefined;
                return undefined;
            }
            const liveItem = findEquippedNeutralItem(unit, iIdx as EntityIndex);
            if (
                liveItem === undefined ||
                !liveItem.IsCooldownReady() ||
                isEquipmentMuted(liveItem, unit) ||
                !liveItem.IsFullyCastable() ||
                ((getSafeBehaviorBits(liveItem) & AbilityBehavior.ROOT_DISABLES) !== 0 && unit.IsRooted())
            ) {
                lockState.pendingNeutralCast = undefined;
                return undefined;
            }
            const orig = unit.GetAbsOrigin();
            if (pending.order === UnitOrder.CAST_TARGET) {
                const tgt =
                    pending.targetEntIdx > 0
                        ? (EntIndexToHScript(pending.targetEntIdx as EntityIndex) as CDOTA_BaseNPC | undefined)
                        : undefined;
                if (!isValidNeutralUnitTarget(unit, liveItem, tgt)) {
                    lockState.pendingNeutralCast = undefined;
                    return undefined;
                }
                const tp = tgt.GetAbsOrigin();
                const effRange = resolveEffectiveItemCastRange(unit, liveItem, tp, tgt);
                const maxReach =
                    effRange > 0 ? effRange + unit.GetPaddedCollisionRadius() + tgt.GetPaddedCollisionRadius() + 36 : 99999;
                const dx = tp.x - orig.x;
                const dy = tp.y - orig.y;
                const dist2D = Math.sqrt(dx * dx + dy * dy);
                if (dist2D <= maxReach) {
                    lockState.pendingNeutralCast = undefined;
                    if (dist2D > 4) unit.FaceTowards(tp);
                    unit.SetCursorCastTarget(tgt);
                    liveItem.CastAbility();
                    if (onStateMutated !== undefined) onStateMutated();
                    return undefined;
                }
                const mdx = tp.x - pending.lastMoveX;
                const mdy = tp.y - pending.lastMoveY;
                if (mdx * mdx + mdy * mdy > 9216) {
                    pending.lastMoveX = tp.x;
                    pending.lastMoveY = tp.y;
                    issueBypassMoveOrder(unit, tp);
                }
                return 0.05;
            }
            const pos = Vector(pending.posX, pending.posY, pending.posZ);
            const effRange = resolveEffectiveItemCastRange(unit, liveItem, pos, undefined);
            const maxReach = effRange > 0 ? effRange + unit.GetPaddedCollisionRadius() + 36 : 99999;
            const dx = pos.x - orig.x;
            const dy = pos.y - orig.y;
            const dist2D = Math.sqrt(dx * dx + dy * dy);
            if (dist2D <= maxReach) {
                lockState.pendingNeutralCast = undefined;
                if (dist2D > 4) unit.FaceTowards(pos);
                unit.SetCursorPosition(pos);
                liveItem.CastAbility();
                if (onStateMutated !== undefined) onStateMutated();
                return undefined;
            }
            return 0.05;
        },
        0.05,
    );
}

function tryInterceptNeutralCast(
    unit: CDOTA_BaseNPC | undefined,
    event: ExecuteOrderFilterEvent,
    getPhase: () => string,
    isManualCombat: () => boolean,
    allowWalkIntoRange = true,
    onStateMutated?: () => void,
): boolean {
    const order = event.order_type;
    if (
        order !== UnitOrder.CAST_NO_TARGET &&
        order !== UnitOrder.CAST_POSITION &&
        order !== UnitOrder.CAST_TARGET &&
        order !== UnitOrder.CAST_TOGGLE
    ) {
        return false;
    }
    const abIdxRaw = event.entindex_ability;
    if (
        unit === undefined ||
        unit.IsNull() ||
        !unit.IsAlive() ||
        !unit.HasInventory() ||
        abIdxRaw === undefined ||
        (abIdxRaw as number) <= 0 ||
        !isUnitPresentInOrderUnits(event, unit.entindex())
    ) {
        return false;
    }
    const castItem = findEquippedNeutralItem(unit, abIdxRaw);
    if (castItem === undefined) return false;
    const uIdx = unit.entindex() as number;
    if (
        !isUnitAbleToCastNeutralItem(unit, uIdx) ||
        !castItem.IsCooldownReady() ||
        isEquipmentMuted(castItem, unit) ||
        !castItem.IsFullyCastable()
    ) {
        return true;
    }
    const beh = getSafeBehaviorBits(castItem);
    if ((beh & AbilityBehavior.ROOT_DISABLES) !== 0 && unit.IsRooted()) return true;

    if (order === UnitOrder.CAST_NO_TARGET) {
        unit.SetCursorTargetingNothing(true);
        castItem.CastAbility();
        if (onStateMutated !== undefined) onStateMutated();
    } else if (order === UnitOrder.CAST_POSITION) {
        const pos = Vector(event.position_x ?? 0, event.position_y ?? 0, event.position_z ?? 128);
        const orig = unit.GetAbsOrigin();
        const dx = pos.x - orig.x;
        const dy = pos.y - orig.y;
        const dist2D = Math.sqrt(dx * dx + dy * dy);
        if (!isGlobalOrBlinkPointNeutralItem(castItem.GetAbilityName())) {
            const effRange = resolveEffectiveItemCastRange(unit, castItem, pos, undefined);
            const maxReach = effRange > 0 ? effRange + unit.GetPaddedCollisionRadius() + 36 : 99999;
            if (dist2D > maxReach) {
                if (allowWalkIntoRange) {
                    startPendingWalkToNeutralCast(
                        unit,
                        castItem,
                        UnitOrder.CAST_POSITION,
                        0,
                        pos,
                        getPhase,
                        isManualCombat,
                        onStateMutated,
                    );
                }
                return true;
            }
        }
        if (dist2D > 4) unit.FaceTowards(pos);
        unit.SetCursorPosition(pos);
        castItem.CastAbility();
        if (onStateMutated !== undefined) onStateMutated();
    } else if (order === UnitOrder.CAST_TARGET) {
        const tgtIdx = (event.entindex_target ?? 0) as number;
        const tgt = tgtIdx > 0 ? (EntIndexToHScript(tgtIdx as EntityIndex) as CDOTA_BaseNPC | undefined) : undefined;
        if (!isValidNeutralUnitTarget(unit, castItem, tgt)) return true;
        if (tgt === unit) {
            unit.SetCursorCastTarget(tgt);
            castItem.CastAbility();
            if (onStateMutated !== undefined) onStateMutated();
            return true;
        }
        const orig = unit.GetAbsOrigin();
        const tp = tgt.GetAbsOrigin();
        const dx = tp.x - orig.x;
        const dy = tp.y - orig.y;
        const dist2D = Math.sqrt(dx * dx + dy * dy);
        const effRange = resolveEffectiveItemCastRange(unit, castItem, tp, tgt);
        const maxReach =
            effRange > 0 ? effRange + unit.GetPaddedCollisionRadius() + tgt.GetPaddedCollisionRadius() + 36 : 99999;
        if (dist2D > maxReach) {
            if (allowWalkIntoRange) {
                startPendingWalkToNeutralCast(
                    unit,
                    castItem,
                    UnitOrder.CAST_TARGET,
                    tgtIdx,
                    tp,
                    getPhase,
                    isManualCombat,
                    onStateMutated,
                );
            }
            return true;
        }
        if (dist2D > 4) unit.FaceTowards(tp);
        unit.SetCursorCastTarget(tgt);
        castItem.CastAbility();
        if (onStateMutated !== undefined) onStateMutated();
    } else {
        castItem.ToggleAbility();
        if (onStateMutated !== undefined) onStateMutated();
    }
    return true;
}

export function installPureAutoBattlerAndItemFilters(context: {}, hooks?: OtOrderFilterHooks): void {
    const mode = GameRules.GetGameModeEntity();
    let pendingRouteInventory: CommanderInventory | undefined;

    const getCmd = (): CDOTA_BaseNPC_Hero | undefined => {
        if (hooks !== undefined) return hooks.getCommander();
        return getRuntimeHost()?.getCommander();
    };
    const getPhase = (): string => {
        if (hooks !== undefined) return hooks.getPhase();
        return getRuntimeHost()?.getPhase() ?? "PREP";
    };
    const isManualCombat = (): boolean => {
        if (hooks?.isManualCommanderCombat !== undefined) return hooks.isManualCommanderCombat();
        return getRuntimeHost()?.isManualControl() === true;
    };
    const getOrigin = (): Vector => {
        if (hooks !== undefined) return hooks.getArenaOrigin();
        const host = getRuntimeHost();
        if (host !== undefined) {
            return getPhase() === "COMBAT" ? host.getArenaCenter() : host.getHomeOrigin();
        }
        return Vector(0, 0, 128);
    };
    const getInventory = (): CommanderInventory | undefined => hooks?.inventory;
    const notifyCmdInventory = (): void => {
        if (hooks?.onCommanderInventoryEvent !== undefined) hooks.onCommanderInventoryEvent();
    };
    const runBatched = <T>(fn: () => T): T =>
        hooks?.withBatchBuildSync !== undefined ? hooks.withBatchBuildSync(fn) : fn();

    const postPurchaseRouteThink = (): undefined => {
        runBatched(() => {
            if (pendingRouteInventory !== undefined) pendingRouteInventory.OnPostShopPurchase();
            notifyCmdInventory();
        });
        return undefined;
    };
    const schedulePostPurchaseRouting = (inv: CommanderInventory | undefined): void => {
        const gmEnt = GameRules.GetGameModeEntity();
        if (gmEnt !== undefined && !gmEnt.IsNull()) {
            pendingRouteInventory = inv;
            gmEnt.SetContextThink("OtPostShopPurchaseRoute", postPurchaseRouteThink, 0.02);
        }
    };

    mode.SetExecuteOrderFilter((event) => {
        const order = event.order_type;
        const issuerPid = event.issuer_player_id_const;
        if (issuerPid >= 0) {
            const first = event.units?.["0"];
            if (
                first !== undefined &&
                hasUnitFlag2(first as number, UnitFlag2.SPIRIT_BEAR) &&
                (event.units?.["1"] === undefined || order === UnitOrder.TRAIN_ABILITY || isInventoryOrder(order))
            ) {
                return false;
            }
        }
        if (issuerPid < 0) {
            if (order === UnitOrder.PICKUP_ITEM || order === UnitOrder.DROP_ITEM) return false;
            const u0Srv = (event.units as Record<string, EntityIndex | undefined> | undefined)?.["0"];
            if (
                order === UnitOrder.GIVE_ITEM &&
                (hasUnitFlag2((u0Srv ?? 0) as number, UnitFlag2.SPIRIT_BEAR) ||
                    hasUnitFlag2((event.entindex_target ?? 0) as number, UnitFlag2.SPIRIT_BEAR))
            ) {
                return false;
            }
            if (order === UnitOrder.CAST_TARGET) {
                const tgtIdxSrv = (event.entindex_target ?? 0) as number;
                if (tgtIdxSrv > 0 && hasUnitFlag(tgtIdxSrv, BLOCKED_BOSS_TARGET_FLAGS)) {
                    const casterIdxSrv = (u0Srv ?? 0) as number;
                    const needAbilityCheck = lockState.serverAiOrdersAllowed
                        ? unitHasBossBlockedSpellCached(casterIdxSrv)
                        : hasUnitFlag2(casterIdxSrv, UnitFlag2.HAS_BOSS_BLOCKED_SPELL) ||
                          unitHasBossBlockedSpellCached(casterIdxSrv);
                    if (needAbilityCheck) {
                        const abIdxSrv = (event.entindex_ability ?? 0) as number;
                        if (abIdxSrv > 0) {
                            const srvAb = EntIndexToHScript(abIdxSrv as EntityIndex) as CDOTABaseAbility | undefined;
                            if (
                                srvAb !== undefined &&
                                !srvAb.IsNull() &&
                                AiSpecs.BLOCKED_BOSS_TARGET_SPELLS_GEN[srvAb.GetAbilityName()]
                            ) {
                                if (perfFlags.enabled) recordOrderBlocked();
                                return false;
                            }
                        }
                    }
                }
            }
            if (lockState.serverAiOrdersAllowed) {
                if (tryInterceptSoloSolarGuardianOrder(event, order, u0Srv)) return false;
                const allowAi = u0Srv === undefined || forwardOrderToArbiter(event, getCmd());
                if (allowAi && order === UnitOrder.VECTOR_TARGET_POSITION && (event.entindex_ability ?? 0) > 0) {
                    if (OverhaulHooks.onVectorTargetOrder !== undefined) {
                        OverhaulHooks.onVectorTargetOrder(
                            event.entindex_ability as number,
                            event.position_x ?? 0,
                            event.position_y ?? 0,
                        );
                    }
                }
                return allowAi;
            }
            if (u0Srv !== undefined && hasUnitFlag(u0Srv as number, UnitFlag.OMG_PROXY)) {
                if (order === UnitOrder.VECTOR_TARGET_POSITION && (event.entindex_ability ?? 0) > 0) {
                    if (OverhaulHooks.onVectorTargetOrder !== undefined) {
                        OverhaulHooks.onVectorTargetOrder(
                            event.entindex_ability as number,
                            event.position_x ?? 0,
                            event.position_y ?? 0,
                        );
                    }
                }
                return true;
            }
            if (getPhase() !== "COMBAT") {
                const allowOutside = order === UnitOrder.STOP || order === UnitOrder.HOLD_POSITION;
                if (!allowOutside && perfFlags.enabled) recordOrderBlocked();
                return allowOutside;
            }
            if (tryInterceptSoloSolarGuardianOrder(event, order, u0Srv)) return false;
            const allowSrv = u0Srv === undefined || forwardOrderToArbiter(event, getCmd());
            if (
                allowSrv &&
                order === UnitOrder.VECTOR_TARGET_POSITION &&
                (event.entindex_ability ?? 0) > 0 &&
                !hasUnitFlag2((u0Srv ?? 0) as number, UnitFlag2.SPIRIT_BEAR)
            ) {
                if (OverhaulHooks.onVectorTargetOrder !== undefined) {
                    OverhaulHooks.onVectorTargetOrder(
                        event.entindex_ability as number,
                        event.position_x ?? 0,
                        event.position_y ?? 0,
                    );
                }
            }
            return allowSrv;
        }
        if (issuerPid !== SINGLE_PLAYER_ID) return false;
        const phase = getPhase();
        if (phase === "ABILITY_REWARD") return order === UnitOrder.PING_ABILITY;

        const tgtIdx = (event.entindex_target ?? 0) as number;
        if (order !== UnitOrder.MOVE_ITEM && order !== UnitOrder.PICKUP_ITEM && tgtIdx > 0) {
            const tgtEnt = EntIndexToHScript(tgtIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
            if (tgtEnt !== undefined && !tgtEnt.IsNull()) {
                if (typeof tgtEnt.IsAlive === "function" && !tgtEnt.IsAlive()) {
                    if (perfFlags.enabled) recordOrderBlocked();
                    return false;
                }
                if (order === UnitOrder.CAST_TARGET) {
                    const abIdxCast = (event.entindex_ability ?? 0) as number;
                    if (abIdxCast > 0) {
                        const castAb = EntIndexToHScript(abIdxCast as EntityIndex) as CDOTABaseAbility | undefined;
                        if (castAb !== undefined && !castAb.IsNull()) {
                            const castAbName = castAb.GetAbilityName();
                            if (
                                AiSpecs.BLOCKED_BOSS_TARGET_SPELLS_GEN[castAbName] &&
                                (hasUnitFlag(tgtIdx, BLOCKED_BOSS_TARGET_FLAGS) ||
                                    (typeof tgtEnt.IsAncient === "function" && tgtEnt.IsAncient()))
                            ) {
                                CustomGameEventManager.Send_ServerToAllClients(
                                    "dota_hud_error_message" as never,
                                    { reason: 80, message: "该技能无法指定首领或精英" } as never,
                                );
                                EmitGlobalSound("General.CastFail_InvalidTarget_Hero");
                                if (perfFlags.enabled) recordOrderBlocked();
                                return false;
                            }
                            if (AiSpecs.HERO_ONLY_TARGET_ABILITIES[castAbName] && !isHeroTargetEligible(tgtEnt, tgtIdx)) {
                                CustomGameEventManager.Send_ServerToAllClients(
                                    "dota_hud_error_message" as never,
                                    { reason: 80, message: "#dota_hud_error_cant_cast_on_creep" } as never,
                                );
                                EmitGlobalSound("General.CastFail_InvalidTarget_Creep");
                                if (perfFlags.enabled) recordOrderBlocked();
                                return false;
                            }
                        }
                    }
                }
            }
        }

        if (order !== UnitOrder.TRAIN_ABILITY && order !== UnitOrder.PING_ABILITY && !isInventoryOrder(order)) {
            const unitsMap = event.units as Record<string, EntityIndex | undefined> | undefined;
            const u0Idx = unitsMap?.["0"];
            if (u0Idx !== undefined && (u0Idx as number) > 0 && unitsMap?.["1"] === undefined) {
                const issuer = EntIndexToHScript(u0Idx) as CDOTA_BaseNPC | undefined;
                if (
                    issuer !== undefined &&
                    !issuer.IsNull() &&
                    ((typeof issuer.IsAlive === "function" && !issuer.IsAlive()) ||
                        isUnitOrderLockedFast(issuer, u0Idx as number))
                ) {
                    if (perfFlags.enabled) recordOrderBlocked();
                    return false;
                }
            }
        }

        if (order === UnitOrder.TRAIN_ABILITY) {
            if (phase === "COMBAT") {
                CustomGameEventManager.Send_ServerToAllClients(
                    "dota_hud_error_message" as never,
                    { reason: 80, message: "战斗中无法升级技能" } as never,
                );
                EmitGlobalSound("General.CastFail_InvalidTarget_Hero");
                if (perfFlags.enabled) recordOrderBlocked();
                return false;
            }
            const abIdxTrain = (event.entindex_ability ?? 0) as number;
            if (abIdxTrain > 0) {
                const trainAb = EntIndexToHScript(abIdxTrain as EntityIndex) as CDOTABaseAbility | undefined;
                if (trainAb !== undefined && !trainAb.IsNull()) {
                    const trainNm = trainAb.GetAbilityName();
                    const caster = trainAb.GetCaster();
                    if (caster !== undefined && !caster.IsNull() && hasUnitFlag2(caster.entindex() as number, UnitFlag2.SPIRIT_BEAR)) {
                        return false;
                    }
                    if (hooks !== undefined && caster === getCmd() && !hooks.canTrainCommanderAbility(trainNm)) {
                        if (trainNm !== "ot_omg_empty_basic" && trainNm !== "ot_omg_empty_ult") {
                            const trainAbExt = trainAb as CDOTABaseAbility & { IsInnateAbility?: () => boolean };
                            const isInnate =
                                (typeof trainAbExt.IsInnateAbility === "function" && trainAbExt.IsInnateAbility() === true) ||
                                trainNm.indexOf("ot_innate_") === 0 ||
                                trainAb.GetAbilityIndex() === 6;
                            CustomGameEventManager.Send_ServerToAllClients(
                                "dota_hud_error_message" as never,
                                {
                                    reason: 80,
                                    message: isInnate ? "先天技能不可加点" : "该技能随主帅等级自动升级，无需技能点",
                                } as never,
                            );
                            EmitGlobalSound("General.CastFail_InvalidTarget_Hero");
                        }
                        if (perfFlags.enabled) recordOrderBlocked();
                        return false;
                    }
                    if (trainNm === "ot_meepo_divided_we_stand" || trainNm === "ot_life_stealer_infest") return true;
                    if (trainNm === "meepo_divided_we_stand") {
                        const cmdCur = getCmd();
                        const u0Train = (event.units as Record<string, EntityIndex | undefined> | undefined)?.["0"];
                        const u0Ent = u0Train !== undefined ? EntIndexToHScript(u0Train) : undefined;
                        if (u0Ent === undefined || u0Ent !== cmdCur) return false;
                    }
                }
            }
            return true;
        }
        if (order === UnitOrder.PING_ABILITY) return true;
        if (order === UnitOrder.EJECT_ITEM_FROM_STASH) return false;

        const cmd = getCmd();
        const inventory = getInventory();

        if (phase === "PREP") {
            const rawU0 = event.units?.["0"];
            if (order === UnitOrder.PURCHASE_ITEM) {
                if (cmd === undefined || cmd.IsNull()) return false;
                const shopItem = event.shop_item_name ?? "";
                if (isAegisItem(shopItem) || isBossRelic(shopItem)) return false;
                if (inventory !== undefined) {
                    if (BLESSING_SPEC_BY_ITEM[shopItem] !== undefined) {
                        inventory.HandleInterceptedShopConsumable(shopItem);
                        notifyCmdInventory();
                        return false;
                    }
                    if (!inventory.CanAcceptShopPurchase(shopItem)) return false;
                    inventory.PrepareCommanderStashBeforePurchase();
                    event.units = { "0": cmd.entindex() };
                    schedulePostPurchaseRouting(inventory);
                    return true;
                }
                event.units = { "0": cmd.entindex() };
                notifyCmdInventory();
                return true;
            }

            const itemOrderHandled = handleNonCombatItemOrder(
                event,
                order,
                cmd,
                inventory,
                tgtIdx,
                runBatched,
                notifyCmdInventory,
                notifyCmdInventory,
            );
            if (itemOrderHandled !== undefined) return itemOrderHandled;

            const cmdIdx = cmd !== undefined && !cmd.IsNull() ? cmd.entindex() : (-1 as EntityIndex);
            if (rawU0 !== undefined && rawU0 !== cmdIdx && hasUnitFlag(rawU0 as number, UnitFlag.PERSISTENT)) {
                return false;
            }
            if (!isolateCommanderInOrderUnits(event, cmd, false)) return false;
            if (
                lockState.pendingNeutralCast !== undefined &&
                cmd !== undefined &&
                lockState.pendingNeutralCast.unitEntIdx === (cmd.entindex() as number)
            ) {
                lockState.pendingNeutralCast = undefined;
            }

            const abIdx = (event.entindex_ability ?? 0) as number;
            if (abIdx > 0) {
                const ab = EntIndexToHScript(abIdx as EntityIndex) as CDOTABaseAbility | undefined;
                if (ab !== undefined && !ab.IsNull()) {
                    const abName = ab.GetAbilityName();
                    if (abName === "life_stealer_infest") return false;
                    if (ab.IsItem()) {
                        const item = ab as CDOTA_Item;
                        if (abName === "item_moon_shard") {
                            if (order === UnitOrder.CAST_TARGET && inventory !== undefined) {
                                runBatched(() => {
                                    inventory.TryConsumeMoonShardItem(item, event.entindex_target);
                                    notifyCmdInventory();
                                });
                            }
                            return false;
                        }
                        if (!item.IsPermanent() && !isTpOrNeutralEligibleItem(abName)) return false;
                    }
                }
            }

            if (order === UnitOrder.CAST_TARGET && isFriendlyPersistentTarget(tgtIdx, cmd)) return false;
            if (tryInterceptNeutralCast(cmd, event, getPhase, isManualCombat, true, notifyCmdInventory)) {
                return false;
            }
            if (tryInterceptSoloSolarGuardianOrder(event, order, event.units?.["0"])) return false;
            if (!forwardOrderToArbiter(event, cmd)) return false;
            if (order === UnitOrder.VECTOR_TARGET_POSITION && (event.entindex_ability ?? 0) > 0) {
                if (OverhaulHooks.onVectorTargetOrder !== undefined) {
                    OverhaulHooks.onVectorTargetOrder(
                        event.entindex_ability as number,
                        event.position_x ?? 0,
                        event.position_y ?? 0,
                    );
                }
            }
            recordManualHeroOrderGoal(cmd, event, order, tgtIdx);
            return true;
        }

        if (phase === "COMBAT" && isManualCombat()) {
            if (isInventoryOrder(order)) return false;
            if (!isolateCommanderInOrderUnits(event, cmd, true)) return false;
            if (
                lockState.pendingNeutralCast !== undefined &&
                cmd !== undefined &&
                lockState.pendingNeutralCast.unitEntIdx === (cmd.entindex() as number)
            ) {
                lockState.pendingNeutralCast = undefined;
            }
            const abIdxCombat = (event.entindex_ability ?? 0) as number;
            if (abIdxCombat > 0) {
                const abCombat = EntIndexToHScript(abIdxCombat as EntityIndex) as CDOTABaseAbility | undefined;
                if (abCombat !== undefined && !abCombat.IsNull()) {
                    const abName = abCombat.GetAbilityName();
                    if (abName === "life_stealer_infest" || abName === "item_moon_shard") return false;
                    if (abCombat.IsItem()) {
                        const item = abCombat as CDOTA_Item;
                        if (!item.IsPermanent() && !isTpOrNeutralEligibleItem(abName)) return false;
                    }
                }
            }
            if (order === UnitOrder.CAST_TARGET && isFriendlyPersistentTarget(tgtIdx, cmd)) return false;
            if (isPositionClampedOrder(order)) {
                const bgClamp = hooks?.getBattlegroundOrderClamp !== undefined ? hooks.getBattlegroundOrderClamp() : undefined;
                const halfX = bgClamp !== undefined && bgClamp.halfX > 0 ? bgClamp.halfX : 5300;
                const halfY = bgClamp !== undefined && bgClamp.halfY > 0 ? bgClamp.halfY : 3500;
                clampEventPositionToRect(event, getOrigin(), -halfX, halfX, -halfY, halfY);
            }
            if (tryInterceptNeutralCast(cmd, event, getPhase, isManualCombat, true)) return false;
            if (tryInterceptSoloSolarGuardianOrder(event, order, event.units?.["0"])) return false;
            if (!forwardOrderToArbiter(event, cmd)) return false;
            if (order === UnitOrder.VECTOR_TARGET_POSITION && (event.entindex_ability ?? 0) > 0) {
                if (OverhaulHooks.onVectorTargetOrder !== undefined) {
                    OverhaulHooks.onVectorTargetOrder(
                        event.entindex_ability as number,
                        event.position_x ?? 0,
                        event.position_y ?? 0,
                    );
                }
            }
            recordManualHeroOrderGoal(cmd, event, order, tgtIdx);
            return true;
        }

        return false;
    }, context);

    mode.SetItemAddedToInventoryFilter((event) => {
        const item = EntIndexToHScript(event.item_entindex_const) as CDOTA_Item | undefined;
        if (item === undefined || item.IsNull()) return false;
        const parentIdx = event.inventory_parent_entindex_const as number;
        if (
            (globalThis as { __otInOmgProxySpawn?: boolean }).__otInOmgProxySpawn === true ||
            (parentIdx >= 0 && hasUnitFlag(parentIdx, UnitFlag.OMG_PROXY))
        ) {
            safeRemoveItem(item);
            return false;
        }
        const itemName = item.GetAbilityName();
        if (hasUnitFlag2(parentIdx, UnitFlag2.SPIRIT_BEAR)) {
            if (itemName === "item_tpscroll") safeRemoveItem(item);
            return false;
        }
        if (isAegisItem(itemName) || isBossRelic(itemName)) return false;
        if (parentIdx >= 0 && parentIdx <= 16382 && AiSpecs.BLOCKED_BOSS_TARGET_SPELLS_GEN[itemName]) {
            setUnitFlag2(parentIdx, UnitFlag2.HAS_BOSS_BLOCKED_SPELL);
        }
        if (hasUnitFlag(parentIdx, UnitFlag.ALLOW_ITEM_SYNC)) return true;

        const parent = EntIndexToHScript(event.inventory_parent_entindex_const) as CDOTA_BaseNPC | undefined;
        if (parent === undefined || parent.IsNull()) return false;
        if (hasEntFlag(parent, UnitFlag.OMG_PROXY)) {
            safeRemoveItem(item);
            return false;
        }
        const isEnemyInventoryLeader =
            parent.GetTeamNumber !== undefined &&
            parent.GetTeamNumber() === DotaTeam.BADGUYS &&
            typeof parent.HasInventory === "function" &&
            parent.HasInventory();
        if (isEnemyInventoryLeader && itemName === "item_tpscroll") {
            safeRemoveItem(item);
            return false;
        }

        const cmd = getCmd();
        const isCmd = cmd !== undefined && !cmd.IsNull() && parent === cmd;
        if (!isCmd && hasEntFlag(parent, UnitFlag.PERSISTENT)) {
            safeRemoveItem(item);
            return false;
        }
        const isAllowedUnit =
            isCmd ||
            (parent.IsClone !== undefined && (parent.IsClone() || parent.IsTempestDouble())) ||
            isDazzleNothlSoulInventoryTarget(parent, itemName) ||
            isEnemyInventoryLeader;
        if (!isAllowedUnit) {
            if (
                parent.GetTeamNumber !== undefined &&
                parent.GetTeamNumber() === DotaTeam.GOODGUYS &&
                itemName === "item_tpscroll"
            ) {
                safeRemoveItem(item);
            }
            return false;
        }

        if (lockState.inItemAddedFilter) return true;
        lockState.inItemAddedFilter = true;
        if (isCmd) notifyCmdInventory();
        lockState.inItemAddedFilter = false;
        return true;
    }, context);

    lockState.filtersInstalled = true;
}
