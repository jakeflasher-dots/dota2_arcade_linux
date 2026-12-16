import { UNIT_BY_UID } from "../../data/units_catalog_generated";
import { deploymentBase } from "../../core/enemy_stat_baker";
import { validateNativeMana, validateProjectedAttack, validateProjectedHealth } from "../../shared/native_stat";
/**
 * Server-only 6+2 Boss (`EB001..034`) & creature item loadout dispenser
 * (`src/vscripts/units/ai/enemy_item_dispenser.ts`) with combine-lock isolation, charge/level seeding,
 * and collision-free stock C++ primary-stat creature parity (`0` `UnitStateSoA.bonusHp` touch, `0` `item_ot_*` double-count).
 */

import { getRuntimeHost } from "../../core/combat_runtime_host";
import { safeRemoveItem } from "../../core/entity_lifecycle";
import { syncCommanderSlot15TpOverride } from "./small_grid_nav";
import {
    UnitFlag,
    UnitStateSoA,
    clearUnitFlag,
    hasUnitFlag,
    setUnitFlag,
    uEntIdx,
} from "../../core/unit_state_soa";
import {
    ENEMY_ITEM_LOADOUTS,
    STOCK_ITEM_PRIMARY_STATS,
    type EnemyItemLoadoutRow,
} from "../../data/ai_cast_specs_generated";
import { BALANCE } from "../../data/balance_generated";
import { ITEM_PROFILES } from "../../data/catalog";
import { BOSS_RELIC_BY_UID, isBossRelic } from "../../shared/boss_relics";
import { isAegisItem } from "../../shared/equipment_slots";
import * as OtMod from "../../modifiers/ot_modifiers";

export type EnemyLoadoutMode = "FULL_6" | "ROUND_SCALED" | "PROGRESSIVE" | "OFF";

interface PersistentEnemyLoadoutState {
    mode?: EnemyLoadoutMode;
}

const SEEDED_CHARGE_ITEMS: Readonly<Record<string, number>> = {
    item_magic_wand: 8,
    item_magic_stick: 8,
    item_spirit_vessel: 4,
    item_urn_of_shadows: 4,
    item_holy_locket: 4,
    item_ancient_janggo: 4,
    item_boots_of_bearing: 4,
    item_ot_tw_aeon_disk: 2,
};

const EXPLICIT_ITEM_LEVELS: Readonly<Record<string, number>> = {
    item_dagon_2: 2,
    item_dagon_3: 3,
    item_dagon_4: 4,
    item_dagon_5: 5,
    item_necronomicon_2: 2,
    item_necronomicon_3: 3,
};

const gRef = globalThis as unknown as {
    __otEnemyLoadoutState?: PersistentEnemyLoadoutState;
    __otDresserSoA?: {
        customEntryUid?: Record<number, string | undefined>;
    };
};

function normalizeLoadoutMode(raw: string | undefined): EnemyLoadoutMode {
    if (raw === "PROGRESSIVE" || raw === "ROUND_SCALED" || raw === "OFF" || raw === "FULL_6") {
        return raw;
    }
    return BALANCE.combat.enemyLoadoutMode;
}

function getPersistentState(): PersistentEnemyLoadoutState {
    if (gRef.__otEnemyLoadoutState === undefined) {
        gRef.__otEnemyLoadoutState = {
            mode: normalizeLoadoutMode(BALANCE.combat.enemyLoadoutMode),
        };
    }
    return gRef.__otEnemyLoadoutState;
}

export function getEnemyLoadoutMode(): EnemyLoadoutMode {
    const st = getPersistentState();
    if (st.mode === undefined) {
        st.mode = normalizeLoadoutMode(BALANCE.combat.enemyLoadoutMode);
    }
    return st.mode;
}

export function setEnemyLoadoutMode(mode: EnemyLoadoutMode): void {
    getPersistentState().mode = normalizeLoadoutMode(mode);
}

function resolveUnlockedSlotCount(mode: EnemyLoadoutMode, round: number, boss: boolean): number {
    if (mode === "OFF") {
        return 0;
    }
    if (mode === "FULL_6") {
        return 6;
    }
    const unlockRounds: readonly number[] = boss
        ? BALANCE.combat.enemyBossSlotUnlockRounds : BALANCE.combat.enemySlotUnlockRounds;
    let unlocked = 0;
    while (unlocked < unlockRounds.length && round >= unlockRounds[unlocked]) unlocked++;
    return unlocked;
}

function resolveLoadoutRow(unit: CDOTA_BaseNPC, uidOrNpc: string, eIdx: number): EnemyItemLoadoutRow | undefined {
    if (uidOrNpc !== "") {
        const direct =
            ENEMY_ITEM_LOADOUTS[uidOrNpc] ??
            ENEMY_ITEM_LOADOUTS[string.upper(uidOrNpc)] ??
            ENEMY_ITEM_LOADOUTS[string.lower(uidOrNpc)];
        if (direct !== undefined) {
            return direct;
        }
    }
    const dresserUid = eIdx >= 0 ? gRef.__otDresserSoA?.customEntryUid?.[eIdx] : undefined;
    if (dresserUid !== undefined && dresserUid !== "") {
        const byDresser =
            ENEMY_ITEM_LOADOUTS[dresserUid] ??
            ENEMY_ITEM_LOADOUTS[string.upper(dresserUid)] ??
            ENEMY_ITEM_LOADOUTS[string.lower(dresserUid)];
        if (byDresser !== undefined) {
            return byDresser;
        }
    }
    const uName = unit.GetUnitName();
    if (uName !== "") {
        const byName = ENEMY_ITEM_LOADOUTS[uName] ?? ENEMY_ITEM_LOADOUTS[string.lower(uName)];
        if (byName !== undefined) {
            return byName;
        }
    }
    return undefined;
}

function resolveTargetItemLevel(it: CDOTA_Item, itemName: string): number {
    const explicit = EXPLICIT_ITEM_LEVELS[itemName];
    if (explicit !== undefined) {
        return math.min(explicit, math.max(1, it.GetMaxLevel()));
    }
    const maxLv = it.GetMaxLevel();
    if (maxLv > 1) {
        const tail2 = string.sub(itemName, -2);
        if (tail2 === "_2") return math.min(2, maxLv);
        if (tail2 === "_3") return math.min(3, maxLv);
        if (tail2 === "_4") return math.min(4, maxLv);
        if (tail2 === "_5") return math.min(5, maxLv);
    }
    return 1;
}

function clearPreExistingInventoryItems(unit: CDOTA_BaseNPC): void {
    for (let s = 0; s <= 16; s++) {
        if (s > 8 && s !== 15 && s !== 16) continue;
        const cur = unit.GetItemInSlot(s);
        if (cur !== undefined && !cur.IsNull()) {
            safeRemoveItem(cur);
        }
    }
}

export function addLockedNeutralOrTpSlotItem(unit: CDOTA_BaseNPC, itemName: string, targetSlot: 15 | 16): CDOTA_Item | undefined {
    if (isBossRelic(itemName) || isAegisItem(itemName)) return undefined;
    const heroOwner = unit.IsHero() ? (unit as CDOTA_BaseNPC_Hero) : undefined;
    const it = CreateItem(itemName, undefined, heroOwner) ?? CreateItem(itemName, undefined, undefined);
    if (it === undefined || it.IsNull()) {
        return undefined;
    }
    it.SetAbsOrigin(unit.GetAbsOrigin());
    it.SetPurchaser(unit as CDOTA_BaseNPC_Hero);
    it.SetShareability(ItemShareability.FULLY_SHAREABLE);
    it.SetCombineLocked(true);
    it.SetPurchaseTime(0);
    it.SetSellable(false);
    it.SetDroppable(false);
    it.SetActivated(true);

    const mode = targetSlot === 15 ? GameRules.GetGameModeEntity() : undefined;
    if (targetSlot === 15 && mode !== undefined && !mode.IsNull()) {
        mode.SetTPScrollSlotItemOverride(itemName);
    }
    unit.AddItem(it);
    if (!it.IsNull() && unit.GetItemInSlot(targetSlot) !== it) {
        for (let s = 0; s <= 17; s++) {
            if (unit.GetItemInSlot(s) === it) {
                unit.SwapItems(s, targetSlot);
                break;
            }
        }
    }
    if (targetSlot === 15) {
        syncCommanderSlot15TpOverride(mode);
    }

    if (it.IsNull() || unit.GetItemInSlot(targetSlot) !== it) {
        if (!it.IsNull()) {
            safeRemoveItem(it);
        }
        return undefined;
    }

    const wantLv = resolveTargetItemLevel(it, itemName);
    if (wantLv > 1 && it.GetLevel() !== wantLv) {
        it.SetLevel(wantLv);
    }
    const seedCharges = SEEDED_CHARGE_ITEMS[itemName];
    if (seedCharges !== undefined) {
        it.SetCurrentCharges(seedCharges);
    }
    it.EndCooldown();
    return it;
}

export function addLockedActiveSlotItem(unit: CDOTA_BaseNPC, itemName: string, wantSlot: number): CDOTA_Item | undefined {
    if (wantSlot < 0 || wantSlot > 8 || isBossRelic(itemName) || isAegisItem(itemName)) return undefined;
    const heroOwner = unit.IsHero() ? (unit as CDOTA_BaseNPC_Hero) : undefined;
    let it = CreateItem(itemName, undefined, heroOwner) ?? CreateItem(itemName, undefined, undefined);
    if (it !== undefined && !it.IsNull()) {
        it.SetAbsOrigin(unit.GetAbsOrigin());
        it.SetPurchaser(unit as CDOTA_BaseNPC_Hero);
        it.SetShareability(ItemShareability.FULLY_SHAREABLE);
        it.SetCombineLocked(true);
        it.SetPurchaseTime(0);
        it.SetSellable(false);
        it.SetDroppable(false);
        it.SetActivated(true);
        unit.AddItem(it);
    } else {
        it = unit.AddItemByName(itemName);
    }
    if (it === undefined || it.IsNull()) {
        return undefined;
    }

    it.SetPurchaser(unit as CDOTA_BaseNPC_Hero);
    it.SetShareability(ItemShareability.FULLY_SHAREABLE);
    it.SetCombineLocked(true);
    it.SetPurchaseTime(0);
    it.SetSellable(false);
    it.SetDroppable(false);
    it.SetActivated(true);

    if (unit.GetItemInSlot(wantSlot) !== it) {
        // The engine can land a passive neutral in 17 before we move it to the mirrored slot.
        let curSlot = -1;
        for (let s = 0; s <= 17; s++) {
            if (unit.GetItemInSlot(s) === it) {
                curSlot = s;
                break;
            }
        }
        // A sparse Mirage must keep the original item in the requested slot.
        if (curSlot >= 0 && unit.GetItemInSlot(wantSlot) === undefined) {
            unit.SwapItems(curSlot, wantSlot);
        }
        if (unit.GetItemInSlot(wantSlot) !== it) {
            safeRemoveItem(it);
            return undefined;
        }
    }

    const wantLv = resolveTargetItemLevel(it, itemName);
    if (wantLv > 1 && it.GetLevel() !== wantLv) {
        it.SetLevel(wantLv);
    }
    const seedCharges = SEEDED_CHARGE_ITEMS[itemName];
    if (seedCharges !== undefined) {
        it.SetCurrentCharges(seedCharges);
    }
    it.EndCooldown();
    return it;
}

function applyCreatureStockPrimaryStats(
    unit: CDOTA_BaseNPC,
    eIdx: number,
    uid: string,
    totalStr: number,
    totalAgi: number,
    totalInt: number,
    manaFloor: number,
): void {
    if (unit.IsHero()) {
        (unit as CDOTA_BaseNPC_Hero).CalculateStatBonus(true);
        return;
    }
    if (eIdx < 0) return;
    const base = deploymentBase(unit);
    if (!base.beforeGear && totalStr === 0 && totalAgi === 0 && totalInt === 0 && base.mana >= manaFloor) return;

    // Slot ownership changes only at assignment. Preserve all prior deployment
    // and promotion bonuses and replace this loadout's contribution once.
    const source = base.beforeGear ??= {
        hp: base.hp, mana: base.mana, dmgMin: base.dmgMin, dmgMax: base.dmgMax,
        armor: base.armor, attackSpeed: UnitStateSoA.bonusAs[eIdx] ?? 0,
    };
    const stats = BALANCE.combat.derivedStats;
    const role = UNIT_BY_UID[uid];
    const hp = validateProjectedHealth(source.hp + totalStr * stats.hpPerStr, "equipped creature HP");
    const mana = validateNativeMana(math.max(source.mana, manaFloor) + totalInt * stats.manaPerInt, "equipped creature mana");
    const attack = (totalStr + totalAgi + totalInt) * stats.universalDamage;
    const min = validateProjectedAttack(source.dmgMin + attack, "equipped creature minimum damage");
    const max = validateProjectedAttack(source.dmgMax + attack, "equipped creature maximum damage");
    const armor = source.armor + totalAgi * stats.armorPerAgi;
    const speed = source.attackSpeed + totalAgi * stats.speedPerAgi;

    if (base.hp !== hp) {
        unit.SetBaseMaxHealth(hp);
        base.hp = hp;
    }
    if (base.mana !== mana) {
        unit.SetMaxMana(mana);
        base.mana = mana;
    }
    // NPCs have no GetBaseManaRegen, and a projected total may include
    // unrelated Heart or item effects. Both rates come from the role record.
    if (role !== undefined) {
        unit.SetBaseHealthRegen(role.baseHpRegen + totalStr * stats.hpRegenPerStr);
        unit.SetBaseManaRegen(role.baseManaRegen + totalInt * stats.manaRegenPerInt);
    }
    if (base.dmgMin !== min || base.dmgMax !== max) {
        unit.SetBaseDamageMin(min);
        unit.SetBaseDamageMax(max);
        base.dmgMin = min;
        base.dmgMax = max;
    }
    if (base.armor !== armor) {
        unit.SetPhysicalArmorBaseValue(armor);
        base.armor = armor;
    }
    if (UnitStateSoA.bonusAs[eIdx] !== speed) {
        UnitStateSoA.bonusAs[eIdx] = speed;
        OtMod.applyCreepCombatTuningModifier(unit, speed, UnitStateSoA.bonusAtkRange[eIdx] ?? 0);
    }
}

function isActBossUnit(unit: CDOTA_BaseNPC, uidOrNpc: string, eIdx: number): boolean {
    if (uidOrNpc !== "" && string.sub(string.upper(uidOrNpc), 1, 2) === "EB") {
        return true;
    }
    const dresserUid = eIdx >= 0 ? gRef.__otDresserSoA?.customEntryUid?.[eIdx] : undefined;
    if (dresserUid !== undefined && string.sub(string.upper(dresserUid), 1, 2) === "EB") {
        return true;
    }
    const uName = string.lower(unit.GetUnitName());
    return string.sub(uName, 1, 11) === "npc_ot_u_eb";
}

export function equipEnemyLeaderOrBossLoadout(
    unit: CDOTA_BaseNPC,
    uidOrNpc: string,
    round: number,
): number {
    if (
        !IsServer() ||
        unit === undefined ||
        unit.IsNull() ||
        !unit.IsAlive() ||
        typeof unit.HasInventory !== "function" ||
        !unit.HasInventory()
    ) {
        return 0;
    }

    const effRound = math.max(1, math.floor(round));
    const eIdx = uEntIdx(unit);
    const isBoss = isActBossUnit(unit, uidOrNpc, eIdx);
    const mode = getEnemyLoadoutMode();
    const row = resolveLoadoutRow(unit, uidOrNpc, eIdx);
    const relic = BOSS_RELIC_BY_UID[row?.uid ?? string.upper(uidOrNpc)];
    const slotCap = resolveUnlockedSlotCount(mode, effRound, relic !== undefined || isBoss);
    const previousGear = UnitStateSoA.enemyBase[eIdx]?.beforeGear;
    if (!previousGear && relic === undefined && (slotCap <= 0 || row === undefined)) {
        ensureEnemyInnateHeartPassive(unit, effRound, isBoss);
        return 0;
    }

    const prevAllowSync = eIdx >= 0 && hasUnitFlag(eIdx, UnitFlag.ALLOW_ITEM_SYNC);
    if (eIdx >= 0) {
        setUnitFlag(eIdx, UnitFlag.ALLOW_ITEM_SYNC);
    }

    let equippedCount = 0;
    let totalStr = 0;
    let totalAgi = 0;
    let totalInt = 0;

    clearPreExistingInventoryItems(unit);
    const manaFloor = slotCap > 0 ? BALANCE.director.encounters.equipmentManaMinimum : 0;

    const itemList = row?.items ?? [];
    const count = math.min(slotCap, itemList.length, 6);
    let activeEquipped = 0;
    for (let s = 0; s < count; s++) {
        const itemName = itemList[s];
        if (itemName === undefined || itemName === "") {
            continue;
        }
        const added = addLockedActiveSlotItem(unit, itemName, activeEquipped);
        if (added !== undefined && !added.IsNull()) {
            activeEquipped += 1;
            equippedCount += 1;
            const st = STOCK_ITEM_PRIMARY_STATS[itemName];
            if (st !== undefined) {
                totalStr += st.str;
                totalAgi += st.agi;
                totalInt += st.int;
            }
        }
    }

    const neutralList = row?.neutralItems ?? [];
    const neutralCount = slotCap === 0 ? 0 : 2;
    for (let nIdx = 0; nIdx < neutralCount; nIdx++) {
        if (mode !== "FULL_6") {
            const minRound = BALANCE.combat.enemyNeutralUnlockRounds[nIdx];
            if (minRound === undefined || effRound < minRound) break;
        }
        const nName = neutralList[nIdx];
        if (nName === undefined || nName === "" || isBossRelic(nName)) {
            continue;
        }
        const profile = ITEM_PROFILES[nName];
        const isShopMovedItem = profile !== undefined && profile.rarity === undefined;
        let addedNeutral: CDOTA_Item | undefined;
        if (!isShopMovedItem) {
            const dstSlot: 15 | 16 = nIdx === 0 ? 15 : 16;
            addedNeutral = addLockedNeutralOrTpSlotItem(unit, nName, dstSlot);
        }
        if ((addedNeutral === undefined || addedNeutral.IsNull()) && activeEquipped < slotCap && activeEquipped < 6) {
            addedNeutral = addLockedActiveSlotItem(unit, nName, activeEquipped);
            if (addedNeutral !== undefined && !addedNeutral.IsNull()) {
                activeEquipped += 1;
            }
        }
        if ((addedNeutral === undefined || addedNeutral.IsNull()) && unit.GetItemInSlot(15) === undefined) {
            addedNeutral = addLockedNeutralOrTpSlotItem(unit, nName, 15);
        }
        if (addedNeutral !== undefined && !addedNeutral.IsNull()) {
            equippedCount += 1;
            const nSt = STOCK_ITEM_PRIMARY_STATS[nName];
            if (nSt !== undefined) {
                totalStr += nSt.str;
                totalAgi += nSt.agi;
                totalInt += nSt.int;
            }
        }
    }

    if (eIdx >= 0 && !prevAllowSync) {
        clearUnitFlag(eIdx, UnitFlag.ALLOW_ITEM_SYNC);
    }

    if (equippedCount > 0 || previousGear || (slotCap > 0 && !unit.IsHero())) {
        applyCreatureStockPrimaryStats(unit, eIdx, row?.uid ?? uidOrNpc, totalStr, totalAgi, totalInt, manaFloor);
        (globalThis as { __otSyncPakItemHooks?: (u: CDOTA_BaseNPC) => void }).__otSyncPakItemHooks?.(unit);
        unit.SetHealth(unit.GetMaxHealth());
        if (unit.GetMaxMana() > 0) {
            unit.SetMana(unit.GetMaxMana());
        }
    }

    ensureEnemyInnateHeartPassive(unit, effRound, isBoss || relic !== undefined);

    return equippedCount;
}

let heartModLinkedOnServer = false;
const EMPTY_HEART_KV = {};

export function ensureEnemyInnateHeartPassive(unit: CDOTA_BaseNPC, round?: number, isBoss = false): void {
    if (!IsServer() || unit.IsNull() || !unit.IsAlive()) return;
    const effRound =
        round !== undefined
            ? math.max(1, math.floor(round))
            : math.max(1, math.floor(getRuntimeHost()?.getRound() ?? 1));
    const bossUnit = isBoss || isActBossUnit(unit, "", uEntIdx(unit));
    const from = bossUnit ? BALANCE.combat.enemyBossHeartFromRound : BALANCE.combat.enemyCmHeartFromRound;
    if (from === 0 || effRound < from) return;
    if (!heartModLinkedOnServer) {
        heartModLinkedOnServer = true;
        const heartMod = "items.ot_timewarped_items_b";
        require(heartMod);
    }
    if (!unit.HasModifier("modifier_ot_tw_heart_passive")) {
        unit.AddNewModifier(unit, undefined, "modifier_ot_tw_heart_passive", EMPTY_HEART_KV);
    }
}
