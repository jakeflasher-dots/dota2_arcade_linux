/**
 * Single-Commander Native Inventory Manager (`CommanderInventory`):
 *  - Owns the Commander's 11 physical slots (`0..8` ordinary, `15` TP Neutral, `16` Neutral)
 *    plus the 5 permanent consumed Blessings (`BLESSING_SPECS`).
 *  - Tracks per-item `uid`, exact paid gold basis across native Dota combines and charge stacks, combat-vetted sell tiers,
 *    round-resetting charges (`ROUND_CHARGE_KEYS`), non-permanent combat consumables, and hero-swap snapshots.
 *  - Zero War Chest, zero 10-set templates, zero Boss Relics (`BossRelicController`), zero Sanctuary ground drops, zero bookmarks.
 */

import { BALANCE } from "../data/balance_generated";
import type { ItemRoleTag } from "../data/items_server_generated";
import * as Items from "../data/items_server_generated";
import { scaledItemValue } from "../items/ot_timewarped_common";
import { reloadable } from "../lib/tstl-utils";
import { getSafeBehaviorBits } from "../shared/ability_behavior";
import * as BossRelics from "../shared/boss_relics";
import type { BossRelic } from "../shared/boss_relics";
import {
    ACTIVE_ITEM_SLOTS, CARRIER_INVENTORY_SLOTS, ITEM_ATTACH_ORDER, NEUTRAL_EQUIP_SLOT,
    NEUTRAL_SLOTS, TP_NEUTRAL_SLOT, fitsEquipmentSlot, isAegisItem, isExcludedArmoryItem,
    isTpOrNeutralEligibleItem,
} from "../shared/equipment_slots";
import { NEUTRAL_SLOT_BY_ITEM } from "../shared/neutral_slots_generated";
import { ITEM_BASE_VALUES } from "../shared/item_base_values_generated";
import { CONSUMED_ITEM_NAMES } from "../shared/item_traits_generated";
import { getRuntimeHost, isCombatActive } from "./combat_runtime_host";
import { safeRemoveEntity, safeRemoveItem } from "./entity_lifecycle";
import * as SoA from "./unit_state_soa";

export { CARRIER_INVENTORY_SLOTS, NEUTRAL_EQUIP_SLOT, TP_NEUTRAL_SLOT };
export const COMMANDER_OWNED_SLOTS: readonly number[] = ACTIVE_ITEM_SLOTS;

const STRAY_SWEEP_SLOTS: readonly number[] = [9, 10, 11, 12, 13, 14, 17];

const BLESSING_IDX_MOON: BlessingSpecIdx = 0;
const BLESSING_IDX_CHEESE: BlessingSpecIdx = 1;
const BLESSING_IDX_DEVILS_BARGAIN: BlessingSpecIdx = 2;
const BLESSING_IDX_INVESTOR: BlessingSpecIdx = 3;
const BLESSING_IDX_SEED: BlessingSpecIdx = 4;

const ITEM_FIXED_LEVEL_BY_NAME: Readonly<Record<string, number>> = {
    item_necronomicon_3: 3,
    item_travel_boots_2: 2,
};

const ROLE_BY_STANDARD_ITEM: Readonly<Record<string, ItemRoleTag>> = {
    item_overwhelming_blink: "TANK_AURA",
    item_blade_mail: "TANK_AURA",
    item_swift_blink: "PHYSICAL",
    item_desolator: "PHYSICAL",
    item_bfury: "PHYSICAL",
    item_mjollnir: "PHYSICAL",
    item_maelstrom: "PHYSICAL",
    item_yasha_and_kaya: "MAGICAL",
    item_sheepstick: "MAGICAL",
};

function slotRestriction(itemName: string): string {
    const assigned = NEUTRAL_SLOT_BY_ITEM[itemName];
    if (assigned === TP_NEUTRAL_SLOT) return "Place this passive in the TP Neutral slot.";
    if (assigned === NEUTRAL_EQUIP_SLOT) return "Place this active in the Neutral slot.";
    return "Place this item in a regular equipment slot.";
}

function uniqueItem(label: string): string {
    return `Only one ${label} can be equipped.`;
}

export type BlessingSpecIdx = 0 | 1 | 2 | 3 | 4;

export interface BlessingSpec {
    readonly idx: BlessingSpecIdx;
    readonly bit: number;
    readonly itemName: string;
    readonly mod: string;
    readonly gold: number;
    readonly label: string;
}

function buildBlessingSpec(idx: BlessingSpecIdx, mod: string): BlessingSpec {
    const itemName = CONSUMED_ITEM_NAMES[idx];
    return {
        idx,
        bit: 1 << idx,
        itemName,
        mod,
        gold: Items.ITEM_PROFILES[itemName].purchaseGold,
        label: Items.ITEM_PROFILES[itemName].name,
    };
}

export const BLESSING_SPECS: readonly BlessingSpec[] = [
    buildBlessingSpec(BLESSING_IDX_MOON, "modifier_ot_moon_shard_blessing"),
    buildBlessingSpec(BLESSING_IDX_CHEESE, "modifier_ot_tw_cheese_shield_blessing"),
    buildBlessingSpec(BLESSING_IDX_DEVILS_BARGAIN, "modifier_ot_tw_devils_bargain_blessing"),
    buildBlessingSpec(BLESSING_IDX_INVESTOR, "modifier_ot_tw_investor_blessing"),
    buildBlessingSpec(BLESSING_IDX_SEED, "modifier_ot_tw_seed_of_growth_blessing"),
];

const blessingIndexMap: Record<string, BlessingSpecIdx | undefined> = {};
for (const spec of BLESSING_SPECS) {
    blessingIndexMap[spec.itemName] = spec.idx;
}
export const BLESSING_SPEC_BY_ITEM: Readonly<Record<string, BlessingSpecIdx | undefined>> = blessingIndexMap;

const ROUND_CHARGE_KEYS: Readonly<Record<string, string | undefined>> = {
    item_ot_tw_aeon_disk: "max_charges",
    item_ot_tw_sphere: "max_charges",
    item_phoenix_ash: "round_charges",
    item_helm_of_the_undying: "round_charges",
    item_holy_locket: "round_charge_floor",
};

function roundChargeTarget(carrier: CDOTA_BaseNPC | undefined, name: string, saved: number): number {
    const key = ROUND_CHARGE_KEYS[name];
    if (key === undefined) return saved;
    const goal = scaledItemValue(carrier, name, key);
    if (name !== "item_holy_locket") return goal;
    return Math.min(scaledItemValue(carrier, name, "max_charges"), Math.max(saved, goal));
}

/** Refills round saves from the committed build when a snapshot predates a potency change. */
export function restoredPrepCharges(carrier: CDOTA_BaseNPC, item: CDOTA_Item, saved: number): number {
    const name = item.GetAbilityName();
    return ROUND_CHARGE_KEYS[name] === "round_charges" ? roundChargeTarget(carrier, name, saved) : saved;
}

function resetEquippedCharges(carrier: CDOTA_BaseNPC, it: CDOTA_Item, saved: number): number {
    const name = it.GetAbilityName();
    const lv = Math.max(0, it.GetLevel() - 1);
    if (typeof it.GetMaxAbilityCharges === "function" && it.GetMaxAbilityCharges(lv) > 0) {
        const cur = it.GetCurrentAbilityCharges();
        const target = roundChargeTarget(carrier, name, Math.max(cur, saved));
        if (cur !== target) it.SetCurrentAbilityCharges(target);
        return target;
    }
    const target = roundChargeTarget(carrier, name, Math.max(it.GetCurrentCharges(), saved));
    if (it.GetCurrentCharges() !== target) it.SetCurrentCharges(target);
    return target;
}

function isDedicatedNeutralSlot(slot: number): boolean {
    return slot === TP_NEUTRAL_SLOT || slot === NEUTRAL_EQUIP_SLOT;
}

function isValidCommanderSlot(slot: number): boolean {
    return slot === Math.floor(slot) && ((slot >= 0 && slot < CARRIER_INVENTORY_SLOTS) || isDedicatedNeutralSlot(slot));
}

export function isCommanderSlotEligibleItem(slot: number, itemName: string): boolean {
    return itemName !== "" && !BossRelics.isBossRelic(itemName) && !isExcludedArmoryItem(itemName)
        && fitsEquipmentSlot(slot, itemName);
}

export interface IncomeQuote {
    readonly principal: number;
    readonly dividend: number;
    readonly pct: number;
    readonly base: number;
    readonly cap: number;
    readonly total: number;
}

/** Quotes Investor's Blessing round dividend in whole vanilla gold (capped after Item Potency). */
export function quoteIncome(gold: number, investor: boolean, commander?: CDOTA_BaseNPC): IncomeQuote {
    const principal = Math.max(0, Math.floor(gold));
    if (!investor) {
        return { principal, dividend: 0, pct: 0, base: 0, cap: 0, total: principal };
    }
    const base = scaledItemValue(commander, "item_ot_tw_investor_blessing", "round_gold_base");
    const pct = scaledItemValue(commander, "item_ot_tw_investor_blessing", "round_gold_pct");
    const cap = BALANCE.economy.investorDividendCap;
    const raw = base + Math.floor((principal * pct) / 100);
    const dividend = cap > 0 ? Math.min(cap, Math.max(0, Math.floor(raw))) : 0;
    return { principal, dividend, pct, base, cap, total: principal + dividend };
}

export interface CommanderInventoryHooks {
    getCommander(): CDOTA_BaseNPC_Hero | undefined;
    getPhase(): string;
    getGold(): number;
    addGold(delta: number, reason?: string): void;
    onInventoryChanged(): void;
}

export interface OtInventoryItemSnap {
    uid: number;
    itemName: string;
    charges: number;
    secCharges: number;
    level: number;
    combineLocked: boolean;
    goldValue: number;
    cooldownRem?: number;
    cooldownExpiryAt?: number;
    prepCharges?: number;
    toggleState?: boolean;
}

interface PrePurchaseItemSnap {
    entIdx: number;
    entHandle: CDOTA_Item;
    uid: number;
    slot: number;
    itemName: string;
    charges: number;
    secCharges: number;
    level: number;
    toggleState?: boolean;
    wasCombineLocked: boolean;
}

function applyOwnedHeroItemFlags(item: CDOTA_Item, purchaserHero: CDOTA_BaseNPC): void {
    const nm = item.GetAbilityName();
    const relic = BossRelics.isBossRelic(nm);
    const allowSellDrop = !relic && !isExcludedArmoryItem(nm);
    item.SetPurchaser(purchaserHero);
    item.SetShareability(relic ? ItemShareability.NOT_SHAREABLE : ItemShareability.FULLY_SHAREABLE);
    if (relic) item.SetCombineLocked(true);
    item.SetDroppable(allowSellDrop);
    item.SetSellable(allowSellDrop);
}

function recalcHeroStatsIfCapable(hero: CDOTA_BaseNPC | undefined): void {
    if (hero === undefined || hero.IsNull()) return;
    if (hero.IsHero() || typeof (hero as CDOTA_BaseNPC_Hero).CalculateStatBonus === "function") {
        (hero as CDOTA_BaseNPC_Hero).CalculateStatBonus(true);
    }
    const g = globalThis as { __otSyncPakItemHooks?: (u: CDOTA_BaseNPC) => void };
    if (g.__otSyncPakItemHooks !== undefined) {
        g.__otSyncPakItemHooks(hero);
    }
    hero.SetContextThink(
        "OtSyncPakHooksDeferred",
        () => {
            if (!hero.IsNull()) {
                const g2 = globalThis as { __otSyncPakItemHooks?: (u: CDOTA_BaseNPC) => void };
                if (g2.__otSyncPakItemHooks !== undefined) g2.__otSyncPakItemHooks(hero);
            }
            return undefined;
        },
        0.03,
    );
}

function safeInt(v: number, fallback = -99): number {
    if (typeof v !== "number" || v !== v || v === Infinity || v === -Infinity) return fallback;
    return Math.floor(v);
}

function sendHudErrorToast(message: string, sound = "General.InvalidTarget_Invulnerable"): void {
    const host = getRuntimeHost();
    if (host !== undefined) {
        host.sendToast(message, true);
        return;
    }
    CustomGameEventManager.Send_ServerToAllClients(
        "dota_hud_error_message" as never,
        { reason: 80, message } as never,
    );
    EmitGlobalSound(sound);
}

export function syncCommanderSlot15TpOverride(this: void, modeOverride?: CDOTABaseGameMode): void {
    const mode = modeOverride ?? GameRules.GetGameModeEntity();
    if (mode === undefined || mode.IsNull()) return;
    const cmd = getRuntimeHost()?.getCommander();
    const it15 = cmd !== undefined && !cmd.IsNull() ? cmd.GetItemInSlot(TP_NEUTRAL_SLOT) : undefined;
    const nm15 = it15 !== undefined && !it15.IsNull() ? it15.GetAbilityName() : "";
    mode.SetTPScrollSlotItemOverride(NEUTRAL_SLOT_BY_ITEM[nm15] === TP_NEUTRAL_SLOT ? nm15 : "item_tpscroll");
}

function withHeroItemSync<T>(hero: CDOTA_BaseNPC, fn: () => T): T {
    const prev = SoA.hasEntFlag(hero, SoA.UnitFlag.ALLOW_ITEM_SYNC);
    SoA.setEntFlag(hero, SoA.UnitFlag.ALLOW_ITEM_SYNC, true);
    try {
        return fn();
    } finally {
        SoA.setEntFlag(hero, SoA.UnitFlag.ALLOW_ITEM_SYNC, prev);
    }
}

function removeHeroItemSync(hero: CDOTA_BaseNPC, item: CDOTA_Item): void {
    withHeroItemSync(hero, () => {
        hero.TakeItem(item);
        safeRemoveItem(item);
    });
}

function takeHeroItemSync(hero: CDOTA_BaseNPC, item: CDOTA_Item): void {
    withHeroItemSync(hero, () => hero.TakeItem(item));
}

function swapHeroItemsSync(hero: CDOTA_BaseNPC, slotA: number, slotB: number): void {
    withHeroItemSync(hero, () => hero.SwapItems(slotA, slotB));
}

function catalogPrice(itemName: string): number | undefined {
    if (BossRelics.isBossRelic(itemName)) return 0;
    const profile = Items.ITEM_PROFILES[itemName];
    if (profile !== undefined) return profile.purchaseGold;
    const nativePrice = Items.ENGINE_ITEM_COSTS[itemName];
    return nativePrice !== undefined && nativePrice > 0 ? nativePrice : undefined;
}

function getItemGoldValue(itemName: string, liveItem?: CDOTA_Item): number {
    const genCost = catalogPrice(itemName);
    if (genCost !== undefined) return genCost;
    const lc = liveItem !== undefined && !liveItem.IsNull() ? liveItem.GetCost() : 0;
    if (lc > 0) return lc;
    const g = globalThis as { GetItemCost?: (this: void, name: string) => number };
    const c = typeof g.GetItemCost === "function" ? (g.GetItemCost(itemName) ?? 0) : 0;
    return c > 0 ? c : 0;
}

function getCombatValue(name: string): number {
    return BossRelics.BOSS_RELIC_BY_ITEM[name]?.combatValue ?? Items.ITEM_PROFILES[name]?.combatValue ?? 0;
}

function getItemRoleTag(itemName: string): ItemRoleTag {
    return Items.ITEM_PROFILES[itemName]?.roleTag ?? ROLE_BY_STANDARD_ITEM[itemName] ?? "UNIVERSAL";
}

function resolveDefaultInitialCharges(itemName: string, carrier: CDOTA_BaseNPC | undefined): number {
    if (ROUND_CHARGE_KEYS[itemName] !== undefined) return roundChargeTarget(carrier, itemName, 0);
    const configured = ITEM_BASE_VALUES[itemName]?.ItemInitialCharges;
    if (configured !== undefined) return Math.max(0, Math.floor(configured));
    const g = globalThis as { GetItemKeyValuesByName?: (this: void, name: string) => Record<string, unknown> | undefined };
    const kv = typeof g.GetItemKeyValuesByName === "function" ? g.GetItemKeyValuesByName(itemName) : undefined;
    if (kv !== undefined && kv.ItemInitialCharges !== undefined) {
        return Math.max(0, Math.floor(tonumber(tostring(kv.ItemInitialCharges)) ?? 0));
    }
    return 0;
}

function computeSnapCooldownRem(v: OtInventoryItemSnap, now: number): number {
    if (v.cooldownExpiryAt !== undefined) {
        const rem = v.cooldownExpiryAt - now;
        return rem > 0 ? rem : 0;
    }
    return v.cooldownRem !== undefined && v.cooldownRem > 0 ? v.cooldownRem : 0;
}

@reloadable
export class CommanderInventory {
    private hooks?: CommanderInventoryHooks;
    private nextItemUid = 1;
    private uidByEntIndex: Record<number, number | undefined> = {};
    private combatVettedByUid: Record<number, true | undefined> = {};
    private prepChargesByUid: Record<number, number | undefined> = {};
    private paidGoldByUid: Record<number, number | undefined> = {};
    private commanderBlessingMask = 0;

    private prePurchaseActive = false;
    private pendingPurchaseDebit = 0;
    private prePurchaseSnaps: PrePurchaseItemSnap[] = [];
    private parkedSlot8EntIdx = -1;
    private prepConsumables: Record<number, { itemName: string; uid: number; entIdx?: number } | undefined> = {};

    private reconciling = false;
    private mutationDepth = 0;

    constructor(hooks?: CommanderInventoryHooks) {
        if (hooks !== undefined) this.hooks = hooks;
    }

    public SetHooks(hooks: CommanderInventoryHooks): void {
        this.hooks = hooks;
    }

    private resolveCommander(): CDOTA_BaseNPC_Hero | undefined {
        const cmd = this.hooks !== undefined ? this.hooks.getCommander() : getRuntimeHost()?.getCommander();
        return cmd !== undefined && !cmd.IsNull() && cmd.HasInventory() ? cmd : undefined;
    }

    private isCombatPhase(): boolean {
        if (isCombatActive()) return true;
        const p = this.hooks !== undefined ? this.hooks.getPhase() : (getRuntimeHost()?.getPhase() ?? "PREP");
        return p === "COMBAT";
    }

    private getGold(): number {
        if (this.hooks !== undefined) return this.hooks.getGold();
        return getRuntimeHost()?.getGold() ?? 0;
    }

    private addGold(delta: number, reason?: string): void {
        if (delta === 0) return;
        if (this.hooks !== undefined) {
            this.hooks.addGold(delta, reason);
            return;
        }
        const host = getRuntimeHost();
        if (host === undefined) return;
        if (delta > 0) host.grantGold(delta, reason);
        else host.spendGold(-delta);
    }

    private notifyInventoryChanged(): void {
        if (this.hooks !== undefined) {
            this.hooks.onInventoryChanged();
        }
    }

    private allocUidForEnt(entIdx: number): number {
        const existing = this.uidByEntIndex[entIdx];
        if (existing !== undefined && existing > 0) return existing;
        const uid = this.nextItemUid;
        this.nextItemUid += 1;
        this.uidByEntIndex[entIdx] = uid;
        return uid;
    }

    private forgetSoldUidMeta(uid: number): void {
        if (uid <= 0) return;
        this.combatVettedByUid[uid] = undefined;
        this.prepChargesByUid[uid] = undefined;
        this.paidGoldByUid[uid] = undefined;
        if (this.prePurchaseActive && this.prePurchaseSnaps.length > 0) {
            let w = 0;
            for (let i = 0; i < this.prePurchaseSnaps.length; i++) {
                const snap = this.prePurchaseSnaps[i];
                if (snap.uid !== uid) {
                    this.prePurchaseSnaps[w] = snap;
                    w += 1;
                }
            }
            this.prePurchaseSnaps.length = w;
        }
    }

    private purgeLiveHeroItem(hero: CDOTA_BaseNPC, item: CDOTA_Item, clearUidMeta = false): void {
        const eIdx = item.entindex() as number;
        const uid = this.uidByEntIndex[eIdx];
        removeHeroItemSync(hero, item);
        this.uidByEntIndex[eIdx] = undefined;
        if (clearUidMeta && uid !== undefined) {
            this.forgetSoldUidMeta(uid);
        }
    }

    public ResetForNewRun(commanderOverride?: CDOTA_BaseNPC_Hero): void {
        const drops = Entities.FindAllByClassname("dota_item_drop") as CDOTA_Item_Physical[];
        for (let i = 0; i < drops.length; i++) {
            const phys = drops[i];
            if (phys === undefined || phys.IsNull()) continue;
            const contained = phys.GetContainedItem();
            if (contained !== undefined && !contained.IsNull()) safeRemoveItem(contained);
            safeRemoveEntity(phys);
        }

        const cmd = commanderOverride ?? this.resolveCommander();
        if (cmd !== undefined && !cmd.IsNull()) {
            for (let b = 0; b < BLESSING_SPECS.length; b++) {
                const modName = BLESSING_SPECS[b].mod;
                if (cmd.HasModifier(modName)) cmd.RemoveModifierByName(modName);
            }
            if (cmd.HasInventory()) {
                for (let s = 0; s <= 17; s++) {
                    const it = cmd.GetItemInSlot(s);
                    if (it !== undefined && !it.IsNull()) removeHeroItemSync(cmd, it);
                }
            }
            recalcHeroStatsIfCapable(cmd);
        }

        this.nextItemUid = 1;
        this.uidByEntIndex = {};
        this.combatVettedByUid = {};
        this.prepChargesByUid = {};
        this.paidGoldByUid = {};
        this.commanderBlessingMask = 0;
        this.prePurchaseActive = false;
        this.pendingPurchaseDebit = 0;
        this.prePurchaseSnaps = [];
        this.parkedSlot8EntIdx = -1;
        this.prepConsumables = {};
        this.reconciling = false;
        this.mutationDepth = 0;
        syncCommanderSlot15TpOverride();
    }

    public HasBlessing(specIdx: BlessingSpecIdx): boolean {
        const spec = BLESSING_SPECS[specIdx];
        if ((this.commanderBlessingMask & spec.bit) !== 0) return true;
        const cmd = this.resolveCommander();
        return cmd !== undefined && !cmd.IsNull() && cmd.HasModifier(spec.mod);
    }

    public GetBlessingMask(): number {
        return this.commanderBlessingMask;
    }

    public HasRosterDevilsBargain(): boolean {
        return this.HasBlessing(BLESSING_IDX_DEVILS_BARGAIN);
    }

    public HasInvestorBlessing(): boolean {
        return this.HasBlessing(BLESSING_IDX_INVESTOR);
    }

    public HasSeedOfGrowthBlessing(): boolean {
        return this.HasBlessing(BLESSING_IDX_SEED);
    }

    private tryApplyCommanderBlessing(specIdx: BlessingSpecIdx, toastIfAlreadyBlessed = false): boolean {
        const spec = BLESSING_SPECS[specIdx];
        const hero = this.resolveCommander();
        if (hero === undefined) return false;
        if (this.HasBlessing(specIdx)) {
            if (toastIfAlreadyBlessed) sendHudErrorToast(`You already have ${spec.label}.`);
            return false;
        }
        const mod = hero.AddNewModifier(hero, undefined, spec.mod, {});
        if ((mod === undefined || mod.IsNull()) && !hero.HasModifier(spec.mod)) return false;
        if (specIdx === BLESSING_IDX_CHEESE && !hero.IsNull()) {
            const cPos = hero.GetAbsOrigin();
            const shFx = ParticleManager.CreateParticle(
                "particles/items2_fx/pavise_friend.vpcf",
                ParticleAttachment.POINT_FOLLOW,
                hero,
            );
            ParticleManager.SetParticleControlEnt(shFx, 0, hero, ParticleAttachment.POINT_FOLLOW, "attach_hitloc", cPos, true);
            ParticleManager.SetParticleControl(shFx, 1, Vector(110, 0, 0));
            ParticleManager.SetParticleControlEnt(shFx, 3, hero, ParticleAttachment.POINT_FOLLOW, "attach_hitloc", cPos, true);
            ParticleManager.SetParticleControlEnt(shFx, 5, hero, ParticleAttachment.POINT_FOLLOW, "attach_hitloc", cPos, true);
            GameRules.GetGameModeEntity().SetContextThink(
                DoUniqueString("ot_cheese_bless_fx"),
                () => {
                    ParticleManager.DestroyParticle(shFx, false);
                    ParticleManager.ReleaseParticleIndex(shFx);
                    return undefined;
                },
                0.85,
            );
        }
        this.commanderBlessingMask |= spec.bit;
        recalcHeroStatsIfCapable(hero);
        this.notifyInventoryChanged();
        return true;
    }

    public SyncConsumedModifiers(unit?: CDOTA_BaseNPC): void {
        const cmd = unit ?? this.resolveCommander();
        if (cmd === undefined || cmd.IsNull()) return;
        for (let i = 0; i < BLESSING_SPECS.length; i++) {
            const spec = BLESSING_SPECS[i];
            if ((this.commanderBlessingMask & spec.bit) !== 0) {
                if (!cmd.HasModifier(spec.mod)) cmd.AddNewModifier(cmd, undefined, spec.mod, {});
            } else if (cmd.HasModifier(spec.mod)) {
                this.commanderBlessingMask |= spec.bit;
            }
        }
    }

    private hasHeroSpoonsStash(hero: CDOTA_BaseNPC | undefined, ignoreSlotA = -1, ignoreSlotB = -1): boolean {
        if (hero === undefined || hero.IsNull() || !hero.HasInventory()) return false;
        for (let i = 0; i < ACTIVE_ITEM_SLOTS.length; i++) {
            const s = ACTIVE_ITEM_SLOTS[i];
            if (s === ignoreSlotA || s === ignoreSlotB) continue;
            const it = hero.GetItemInSlot(s);
            if (it !== undefined && !it.IsNull() && it.GetAbilityName() === "item_ot_spoons_stash") {
                return true;
            }
        }
        return false;
    }

    private findFirstFreeCommanderSlot(hero: CDOTA_BaseNPC, limit = CARRIER_INVENTORY_SLOTS): number {
        for (let s = 0; s < limit; s++) {
            const it = hero.GetItemInSlot(s);
            if (it === undefined || it.IsNull()) return s;
        }
        return -1;
    }

    private findPreferredCommanderSlotForItem(hero: CDOTA_BaseNPC, itemName: string, ignoreSlot = -1): number {
        if (BossRelics.isBossRelic(itemName) || isExcludedArmoryItem(itemName)) return -1;
        if (itemName === "item_ot_spoons_stash" && this.hasHeroSpoonsStash(hero, ignoreSlot)) return -1;
        const assigned = NEUTRAL_SLOT_BY_ITEM[itemName];
        if (assigned === undefined) return this.findFirstFreeCommanderSlot(hero);
        const held = hero.GetItemInSlot(assigned);
        return !held || held.IsNull() || isExcludedArmoryItem(held.GetAbilityName()) ? assigned : -1;
    }

    private buildSnapFromLiveItem(item: CDOTA_Item): OtInventoryItemSnap {
        const nm = item.GetAbilityName();
        const isToggle = (getSafeBehaviorBits(item) & AbilityBehavior.TOGGLE) !== 0;
        const uid = this.allocUidForEnt(item.entindex() as number);
        const remCd = Math.max(0, item.GetCooldownTimeRemaining());
        const now = GameRules.GetGameTime();
        const curCharges = item.GetCurrentCharges();
        const prepCh = !this.isCombatPhase() ? curCharges : (this.prepChargesByUid[uid] ?? curCharges);
        this.prepChargesByUid[uid] = prepCh;
        return {
            uid,
            itemName: nm,
            charges: curCharges,
            secCharges: item.GetSecondaryCharges(),
            level: Math.max(1, ITEM_FIXED_LEVEL_BY_NAME[nm] ?? item.GetLevel()),
            combineLocked: item.IsCombineLocked(),
            goldValue: this.paidGoldByUid[uid] !== undefined ? this.paidGoldByUid[uid]! : getItemGoldValue(nm, item),
            cooldownRem: remCd > 0 ? remCd : 0,
            cooldownExpiryAt: remCd > 0 ? now + remCd : undefined,
            prepCharges: prepCh,
            toggleState: isToggle ? item.GetToggleState() : undefined,
        };
    }

    private detachHeroItemToSnap(hero: CDOTA_BaseNPC, item: CDOTA_Item, recalcStats = true): OtInventoryItemSnap {
        const snap = this.buildSnapFromLiveItem(item);
        this.purgeLiveHeroItem(hero, item, false);
        if (recalcStats) recalcHeroStatsIfCapable(hero);
        return snap;
    }

    private attachItemToHeroSlot(
        item: CDOTA_Item,
        targetHero: CDOTA_BaseNPC,
        dstSlot: number,
        prevHero?: CDOTA_BaseNPC,
        preserveCooldown = false,
        recalcStats = true,
    ): boolean {
        if (item.IsNull() || targetHero.IsNull() || !targetHero.HasInventory()) return false;
        const itemName = item.GetAbilityName();
        if (!isCommanderSlotEligibleItem(dstSlot, itemName)) return false;
        const isDst15 = dstSlot === TP_NEUTRAL_SLOT;
        const isDst16 = dstSlot === NEUTRAL_EQUIP_SLOT;
        const targetSlot = dstSlot;

        this.mutationDepth += 1;
        try {
            if (isDst15 || isDst16) {
                const existing = targetHero.GetItemInSlot(targetSlot);
                if (existing !== undefined && !existing.IsNull()) {
                    if (existing === item) {
                        applyOwnedHeroItemFlags(item, targetHero);
                        if (!this.isCombatPhase() && !preserveCooldown) item.EndCooldown();
                        if (isDst15) syncCommanderSlot15TpOverride();
                        return true;
                    }
                    if (isExcludedArmoryItem(existing.GetAbilityName())) {
                        this.purgeLiveHeroItem(targetHero, existing, true);
                    } else {
                        return false;
                    }
                }
            }

            if (prevHero !== undefined && !prevHero.IsNull()) {
                takeHeroItemSync(prevHero, item);
            } else {
                const curParent = item.GetParent() as CDOTA_BaseNPC | undefined;
                if (curParent !== undefined && !curParent.IsNull()) {
                    takeHeroItemSync(curParent, item);
                }
            }

            applyOwnedHeroItemFlags(item, targetHero);
            const mode = isDst15 ? GameRules.GetGameModeEntity() : undefined;
            let actualSlot = -1;
            const added = withHeroItemSync(targetHero, () => {
                const parked =
                    (isDst15 || isDst16) &&
                    this.findFirstFreeCommanderSlot(targetHero) < 0 &&
                    targetHero.GetItemInSlot(14) === undefined
                        ? targetHero.GetItemInSlot(8)
                        : undefined;
                if (parked !== undefined) targetHero.SwapItems(8, 14);
                try {
                    if (isDst15 && mode !== undefined && !mode.IsNull()) mode.SetTPScrollSlotItemOverride(itemName);
                    const res = targetHero.AddItem(item);
                    if (res !== undefined && !res.IsNull() && !item.IsNull()) {
                        for (let s = 0; s <= 17; s++) {
                            if (targetHero.GetItemInSlot(s) === item) {
                                actualSlot = s;
                                break;
                            }
                        }
                        if (actualSlot >= 0 && actualSlot !== targetSlot) {
                            targetHero.SwapItems(actualSlot, targetSlot);
                        }
                    }
                    return res;
                } finally {
                    if (parked !== undefined && targetHero.GetItemInSlot(14) === parked) targetHero.SwapItems(8, 14);
                    if (isDst15) syncCommanderSlot15TpOverride(mode);
                }
            });

            if (added === undefined || added.IsNull() || item.IsNull() || targetHero.GetItemInSlot(targetSlot) !== item) {
                if (isDst15) syncCommanderSlot15TpOverride(mode);
                return false;
            }
            if (isDst15) syncCommanderSlot15TpOverride(mode);

            const entIdx = item.entindex() as number;
            const uid = !isExcludedArmoryItem(itemName) ? this.allocUidForEnt(entIdx) : 0;
            const fixedLv = ITEM_FIXED_LEVEL_BY_NAME[itemName];
            if (fixedLv !== undefined && item.GetLevel() !== fixedLv) item.SetLevel(fixedLv);
            if (!this.isCombatPhase() && !preserveCooldown) item.EndCooldown();
            if (!this.isCombatPhase() && uid > 0) this.prepChargesByUid[uid] = item.GetCurrentCharges();
            if (recalcStats) recalcHeroStatsIfCapable(targetHero);
            return true;
        } finally {
            this.mutationDepth = Math.max(0, this.mutationDepth - 1);
        }
    }

    private createAndAttachItem(
        itemName: string,
        targetHero: CDOTA_BaseNPC,
        dstSlot: number,
        existingUid?: number,
        charges?: number,
        secCharges?: number,
        level?: number,
        combineLocked?: boolean,
        cooldownRem?: number,
        toggleState?: boolean,
        prepCharges?: number,
        recalcStats = true,
    ): CDOTA_Item | undefined {
        if (targetHero.IsNull() || !targetHero.HasInventory() || !isCommanderSlotEligibleItem(dstSlot, itemName)) {
            return undefined;
        }
        const created = CreateItem(itemName, undefined, targetHero as CDOTA_BaseNPC_Hero);
        if (created === undefined || created.IsNull()) return undefined;

        const entIdx = created.entindex() as number;
        let resolvedUid = 0;
        if (!isExcludedArmoryItem(itemName)) {
            if (existingUid !== undefined && existingUid > 0) {
                this.uidByEntIndex[entIdx] = existingUid;
                resolvedUid = existingUid;
            } else {
                resolvedUid = this.allocUidForEnt(entIdx);
            }
        }
        if (combineLocked !== undefined) created.SetCombineLocked(combineLocked);

        const preserveCd = cooldownRem !== undefined && cooldownRem > 0;
        if (!this.attachItemToHeroSlot(created, targetHero, dstSlot, undefined, preserveCd, false) || created.IsNull()) {
            if (!created.IsNull()) safeRemoveItem(created);
            this.uidByEntIndex[entIdx] = undefined;
            return undefined;
        }

        const targetLv = ITEM_FIXED_LEVEL_BY_NAME[itemName] ?? (level !== undefined && level > 1 ? level : 1);
        if (targetLv > 1 && created.GetLevel() !== targetLv) created.SetLevel(targetLv);
        if (!this.isCombatPhase() && ROUND_CHARGE_KEYS[itemName] !== undefined) {
            prepCharges = resetEquippedCharges(targetHero, created, charges ?? 0);
        } else if (
            charges !== undefined &&
            charges >= 0 &&
            (created.RequiresCharges() || charges > 0 || ROUND_CHARGE_KEYS[itemName] === "round_charges")
        ) {
            created.SetCurrentCharges(charges);
        }
        if (secCharges !== undefined && secCharges > 0) created.SetSecondaryCharges(secCharges);
        if (toggleState !== undefined && (getSafeBehaviorBits(created) & AbilityBehavior.TOGGLE) !== 0) {
            const toggleItem = created as CDOTA_Item & { __otBroochInit?: boolean; __otRadInit?: boolean };
            toggleItem.__otBroochInit = true;
            toggleItem.__otRadInit = true;
            if (created.GetToggleState() !== toggleState) created.ToggleAbility();
        }
        if (preserveCd) created.StartCooldown(cooldownRem!);
        if (resolvedUid > 0) {
            if (prepCharges !== undefined) this.prepChargesByUid[resolvedUid] = prepCharges;
            else if (!this.isCombatPhase()) this.prepChargesByUid[resolvedUid] = created.GetCurrentCharges();
        }
        if (recalcStats) recalcHeroStatsIfCapable(targetHero);
        return created;
    }

    private createAndAttachSnap(
        v: OtInventoryItemSnap,
        targetHero: CDOTA_BaseNPC,
        dstSlot: number,
        forceCombineLocked?: boolean,
        recalcStats = true,
    ): CDOTA_Item | undefined {
        const effCdRem = computeSnapCooldownRem(v, GameRules.GetGameTime());
        return this.createAndAttachItem(
            v.itemName,
            targetHero,
            dstSlot,
            v.uid,
            v.charges,
            v.secCharges,
            v.level,
            forceCombineLocked !== undefined ? forceCombineLocked : v.combineLocked,
            effCdRem,
            v.toggleState,
            v.prepCharges,
            recalcStats,
        );
    }

    private refundFullPaidAndPurge(hero: CDOTA_BaseNPC, item: CDOTA_Item, reason: string, toastMsg?: string): void {
        const nm = item.GetAbilityName();
        const uid = this.uidByEntIndex[item.entindex() as number] ?? 0;
        const paid = uid > 0 ? this.paidGoldByUid[uid] : undefined;
        const refund = Math.max(0, Math.floor(paid !== undefined ? paid : getItemGoldValue(nm, item)));
        this.purgeLiveHeroItem(hero, item, true);
        if (refund > 0) this.addGold(refund, reason);
        if (toastMsg !== undefined && toastMsg !== "") sendHudErrorToast(toastMsg);
    }

    private refundQuote(uid: number, name: string, gold: number, devilsBargain = this.HasRosterDevilsBargain()): number {
        const paid = this.paidGoldByUid[uid];
        const basis = Math.floor(paid !== undefined ? paid : catalogPrice(name) ?? (gold > 0 ? gold : getItemGoldValue(name)));
        const pct = devilsBargain
            ? ITEM_BASE_VALUES.item_ot_tw_devils_bargain_blessing.sell_back_pct
            : this.combatVettedByUid[uid]
              ? BALANCE.economy.sellRefundPct
              : BALANCE.economy.sameRoundSellRefundPct;
        return pct >= 100 ? basis : Math.floor((basis * pct) / 100);
    }

    /** Repair an engine placement without substituting a different neutral family. */
    private relocateItem(
        hero: CDOTA_BaseNPC,
        fromSlot: number,
        item: CDOTA_Item,
        inCombat: boolean,
    ): void {
        const nm = item.GetAbilityName();
        if (isExcludedArmoryItem(nm)) {
            this.purgeLiveHeroItem(hero, item, true);
            if (fromSlot === TP_NEUTRAL_SLOT) syncCommanderSlot15TpOverride();
            return;
        }
        const dstSlot = this.findPreferredCommanderSlotForItem(hero, nm, fromSlot);
        if (dstSlot >= 0 && dstSlot !== fromSlot) {
            const itemEntIdx = item.entindex() as number;
            applyOwnedHeroItemFlags(item, hero);
            this.swapSameHeroSlotsInPlace(hero, fromSlot, dstSlot, dstSlot === TP_NEUTRAL_SLOT ? nm : "");
            if (!item.IsNull()) {
                if (hero.GetItemInSlot(dstSlot) !== item) {
                    const snap = this.detachHeroItemToSnap(hero, item, false);
                    if (this.createAndAttachSnap(snap, hero, dstSlot) === undefined) {
                        const refund = this.refundQuote(snap.uid, snap.itemName, snap.goldValue);
                        this.forgetSoldUidMeta(snap.uid);
                        if (refund > 0) this.addGold(refund, "inventory_demote_refund");
                    }
                } else if (!inCombat) {
                    item.EndCooldown();
                }
            } else {
                this.uidByEntIndex[itemEntIdx] = undefined;
            }
        } else {
            this.refundFullPaidAndPurge(hero, item, "inventory_slot_overflow_refund");
        }
        if (fromSlot === TP_NEUTRAL_SLOT) syncCommanderSlot15TpOverride();
    }

    public ReconcileCommanderHero(heroOverride?: CDOTA_BaseNPC): boolean {
        const hero = heroOverride ?? this.resolveCommander();
        if (hero === undefined || hero.IsNull() || !hero.HasInventory()) return false;
        if (this.reconciling || this.mutationDepth > 0) return false;
        this.reconciling = true;
        try {
            return this.reconcileCommanderHeroInternal(hero);
        } finally {
            this.reconciling = false;
        }
    }

    private reconcileCommanderHeroInternal(hero: CDOTA_BaseNPC): boolean {
        if (this.prePurchaseActive) return false;
        let changed = false;
        let needsStatRecalc = false;
        const inCombat = this.isCombatPhase();

        let seenSpoonsStash = false;
        const tp = hero.GetItemInSlot(TP_NEUTRAL_SLOT);
        const neutral = hero.GetItemInSlot(NEUTRAL_EQUIP_SLOT);
        if (tp && !tp.IsNull() && neutral && !neutral.IsNull()
            && NEUTRAL_SLOT_BY_ITEM[tp.GetAbilityName()] === NEUTRAL_EQUIP_SLOT
            && NEUTRAL_SLOT_BY_ITEM[neutral.GetAbilityName()] === TP_NEUTRAL_SLOT) {
            changed = this.swapSameHeroSlotsInPlace(hero, TP_NEUTRAL_SLOT, NEUTRAL_EQUIP_SLOT, neutral.GetAbilityName());
        }
        for (const dedSlot of NEUTRAL_SLOTS) {
            const slotIt = hero.GetItemInSlot(dedSlot);
            if (slotIt === undefined || slotIt.IsNull()) continue;
            const nmDed = slotIt.GetAbilityName();
            if (BossRelics.isBossRelic(nmDed) || isExcludedArmoryItem(nmDed)) {
                this.purgeLiveHeroItem(hero, slotIt, true);
                if (dedSlot === TP_NEUTRAL_SLOT) syncCommanderSlot15TpOverride();
                changed = true;
                needsStatRecalc = true;
            } else if (isCommanderSlotEligibleItem(dedSlot, nmDed)) {
                if (nmDed === "item_ot_spoons_stash") seenSpoonsStash = true;
                const uidDed = this.allocUidForEnt(slotIt.entindex() as number);
                if (slotIt.GetPurchaser() !== hero) {
                    applyOwnedHeroItemFlags(slotIt, hero);
                    changed = true;
                    needsStatRecalc = true;
                } else {
                    if (slotIt.GetShareability() !== ItemShareability.FULLY_SHAREABLE) {
                        slotIt.SetShareability(ItemShareability.FULLY_SHAREABLE);
                    }
                    if (!slotIt.IsDroppable()) slotIt.SetDroppable(true);
                    if (!slotIt.IsSellable()) slotIt.SetSellable(true);
                }
                if (!inCombat) this.prepChargesByUid[uidDed] = slotIt.GetCurrentCharges();
            } else {
                this.relocateItem(hero, dedSlot, slotIt, inCombat);
                changed = true;
                needsStatRecalc = true;
            }
        }

        if (!inCombat) {
            for (let i = 0; i < STRAY_SWEEP_SLOTS.length; i++) {
                const stSlot = STRAY_SWEEP_SLOTS[i];
                const stItem = hero.GetItemInSlot(stSlot);
                if (stItem === undefined || stItem.IsNull()) continue;
                const nm = stItem.GetAbilityName();
                if (isExcludedArmoryItem(nm) || BossRelics.isBossRelic(nm)) {
                    this.purgeLiveHeroItem(hero, stItem, true);
                    changed = true;
                    continue;
                }
                const prefSlot = this.findPreferredCommanderSlotForItem(hero, nm);
                if (isDedicatedNeutralSlot(prefSlot)) {
                    if (!this.attachItemToHeroSlot(stItem, hero, prefSlot, hero, false, false)) {
                        this.refundFullPaidAndPurge(hero, stItem, "inventory_full_refund", "Inventory full. Purchase refunded.");
                    }
                } else if (prefSlot >= 0) {
                    const stEntIdx = stItem.entindex() as number;
                    applyOwnedHeroItemFlags(stItem, hero);
                    swapHeroItemsSync(hero, stSlot, prefSlot);
                    if (!stItem.IsNull()) stItem.EndCooldown();
                    else this.uidByEntIndex[stEntIdx] = undefined;
                } else {
                    this.refundFullPaidAndPurge(hero, stItem, "inventory_full_refund", "Inventory full. Purchase refunded.");
                }
                changed = true;
                needsStatRecalc = true;
            }
        }

        syncCommanderSlot15TpOverride();
        if (changed) needsStatRecalc = true;

        for (let s = 0; s < CARRIER_INVENTORY_SLOTS; s++) {
            const it = hero.GetItemInSlot(s);
            if (it === undefined || it.IsNull()) continue;
            const itName = it.GetAbilityName();
            if (isExcludedArmoryItem(itName) || BossRelics.isBossRelic(itName)) {
                this.purgeLiveHeroItem(hero, it, true);
                changed = true;
                needsStatRecalc = true;
                continue;
            }
            if (isTpOrNeutralEligibleItem(itName)) {
                this.relocateItem(hero, s, it, inCombat);
                changed = true;
                needsStatRecalc = true;
                continue;
            }
            const bIdx = BLESSING_SPEC_BY_ITEM[itName];
            if (bIdx !== undefined) {
                const itUid = this.uidByEntIndex[it.entindex() as number] ?? 0;
                const paidBlessGold = itUid > 0 ? this.paidGoldByUid[itUid] : undefined;
                this.purgeLiveHeroItem(hero, it, true);
                if (this.tryApplyCommanderBlessing(bIdx, false)) {
                    EmitGlobalSound(
                        bIdx === BLESSING_IDX_MOON
                            ? "Item.MoonShard.Consume"
                            : bIdx === BLESSING_IDX_CHEESE
                              ? "DOTA_Item.Cheese.Activate"
                              : "General.Buy",
                    );
                } else {
                    this.addGold(
                        paidBlessGold !== undefined ? paidBlessGold : BLESSING_SPECS[bIdx].gold,
                        `duplicate_${itName}_refund`,
                    );
                }
                changed = true;
                needsStatRecalc = true;
                continue;
            }
            if (itName === "item_ot_spoons_stash") {
                if (seenSpoonsStash) {
                    this.refundFullPaidAndPurge(
                        hero,
                        it,
                        "duplicate_spoons_stash_refund",
                        uniqueItem(Items.ITEM_PROFILES.item_ot_spoons_stash.name),
                    );
                    changed = true;
                    needsStatRecalc = true;
                    continue;
                }
                seenSpoonsStash = true;
            }
            const uid = this.allocUidForEnt(it.entindex() as number);
            const allowSellDrop = !isExcludedArmoryItem(itName);
            if (it.GetPurchaser() !== hero) {
                applyOwnedHeroItemFlags(it, hero);
                changed = true;
                needsStatRecalc = true;
            } else {
                if (it.GetShareability() !== ItemShareability.FULLY_SHAREABLE) {
                    it.SetShareability(ItemShareability.FULLY_SHAREABLE);
                }
                if (it.IsDroppable() !== allowSellDrop) it.SetDroppable(allowSellDrop);
                if (it.IsSellable() !== allowSellDrop) it.SetSellable(allowSellDrop);
            }
            if (!inCombat) this.prepChargesByUid[uid] = it.GetCurrentCharges();
        }

        this.SyncConsumedModifiers(hero);
        const g = globalThis as { __otSyncPakItemHooks?: (u: CDOTA_BaseNPC) => void };
        if (g.__otSyncPakItemHooks !== undefined) g.__otSyncPakItemHooks(hero);

        if (!inCombat) {
            for (let i = 0; i < ACTIVE_ITEM_SLOTS.length; i++) {
                const s = ACTIVE_ITEM_SLOTS[i];
                const curIt = hero.GetItemInSlot(s);
                if (curIt !== undefined && !curIt.IsNull()) {
                    const curNm = curIt.GetAbilityName();
                    if ((isTpOrNeutralEligibleItem(curNm) || ROUND_CHARGE_KEYS[curNm] !== undefined) && !curIt.IsPermanent()) {
                        const curEntIdx = curIt.entindex() as number;
                        this.prepConsumables[s] = {
                            itemName: curNm,
                            uid: this.allocUidForEnt(curEntIdx),
                            entIdx: curEntIdx,
                        };
                        continue;
                    }
                }
                this.prepConsumables[s] = undefined;
            }
        }
        if (needsStatRecalc) recalcHeroStatsIfCapable(hero);
        return changed;
    }

    public CanAcceptShopPurchase(shopItemName: string): boolean {
        if (this.isCombatPhase() || BossRelics.isBossRelic(shopItemName) || isExcludedArmoryItem(shopItemName)) return false;
        if (this.prePurchaseActive) this.OnPostShopPurchase();

        const buyBlessIdx = BLESSING_SPEC_BY_ITEM[shopItemName];
        if (buyBlessIdx !== undefined) {
            if (this.HasBlessing(buyBlessIdx)) {
                sendHudErrorToast(`You already have ${BLESSING_SPECS[buyBlessIdx].label}.`);
                return false;
            }
            return true;
        }

        const cmd = this.resolveCommander();
        if (cmd === undefined) return false;
        if (shopItemName === "item_ot_spoons_stash" && this.hasHeroSpoonsStash(cmd)) {
            sendHudErrorToast(uniqueItem(Items.ITEM_PROFILES.item_ot_spoons_stash.name));
            return false;
        }
        if (this.findPreferredCommanderSlotForItem(cmd, shopItemName) >= 0) return true;
        if (isTpOrNeutralEligibleItem(shopItemName)) {
            sendHudErrorToast(NEUTRAL_SLOT_BY_ITEM[shopItemName] === TP_NEUTRAL_SLOT
                ? "The TP Neutral slot is occupied." : "The Neutral slot is occupied.");
            return false;
        }
        // Allow buying a component/recipe when 0..8 are full if stash has a free slot for auto-combine;
        // OnPostShopPurchase refunds any uncombined overflow at 100% paid basis.
        for (let st = 9; st <= 14; st++) {
            const it = cmd.GetItemInSlot(st);
            if (it === undefined || it.IsNull()) return true;
        }
        sendHudErrorToast("Inventory full.");
        return false;
    }

    public HandleInterceptedShopConsumable(shopItemName: string): boolean {
        if (this.isCombatPhase()) return false;
        if (this.prePurchaseActive) this.OnPostShopPurchase();
        const specIdx = BLESSING_SPEC_BY_ITEM[shopItemName];
        if (specIdx === undefined) return false;
        const spec = BLESSING_SPECS[specIdx];
        const cmd = this.resolveCommander();
        if (cmd === undefined) return false;
        if (this.HasBlessing(specIdx)) {
            sendHudErrorToast(`You already have ${spec.label}.`);
            return false;
        }
        const effectiveCost = spec.gold;
        if (this.getGold() < effectiveCost) {
            EmitGlobalSound("General.NoGold");
            return false;
        }
        if (effectiveCost > 0) this.addGold(-effectiveCost, `purchase_${shopItemName}`);
        if (!this.tryApplyCommanderBlessing(specIdx, false)) {
            if (effectiveCost > 0) this.addGold(effectiveCost, `refund_failed_${shopItemName}`);
            return false;
        }
        EmitGlobalSound(
            specIdx === BLESSING_IDX_MOON
                ? "Item.MoonShard.Consume"
                : specIdx === BLESSING_IDX_CHEESE
                  ? "DOTA_Item.Cheese.Activate"
                  : "General.Buy",
        );
        return true;
    }

    public TryConsumeMoonShardItem(item: CDOTA_Item, targetEntIndex?: EntityIndex): boolean {
        if (item.IsNull() || this.isCombatPhase()) return false;
        if (item.GetAbilityName() !== "item_moon_shard" || targetEntIndex === undefined || (targetEntIndex as number) <= 0) {
            return false;
        }
        const cmd = this.resolveCommander();
        if (cmd === undefined || targetEntIndex !== cmd.entindex()) {
            sendHudErrorToast("Only the Commander can consume Moon Shard.");
            return false;
        }
        if (!this.tryApplyCommanderBlessing(BLESSING_IDX_MOON, true)) return false;

        const entIdx = item.entindex() as number;
        const ownerHero = item.GetParent() as CDOTA_BaseNPC | undefined;
        if (ownerHero !== undefined && !ownerHero.IsNull() && typeof ownerHero.RemoveItem === "function") {
            this.purgeLiveHeroItem(ownerHero, item, true);
            recalcHeroStatsIfCapable(ownerHero);
        } else {
            const uid = this.uidByEntIndex[entIdx];
            safeRemoveItem(item);
            this.uidByEntIndex[entIdx] = undefined;
            if (uid !== undefined) this.forgetSoldUidMeta(uid);
        }
        EmitGlobalSound("Item.MoonShard.Consume");
        return true;
    }

    public HasPendingShopPurchase(): boolean {
        return this.prePurchaseActive;
    }

    public RecordPendingPurchaseDebit(amount: number): void {
        if (this.prePurchaseActive && amount > 0) {
            this.pendingPurchaseDebit += math.floor(amount);
        }
    }

    public PrepareCommanderStashBeforePurchase(): void {
        if (this.isCombatPhase()) return;
        const cmd = this.resolveCommander();
        if (cmd === undefined) return;
        if (this.prePurchaseActive) this.OnPostShopPurchase();
        this.ReconcileCommanderHero(cmd);

        this.pendingPurchaseDebit = 0;
        this.prePurchaseSnaps.length = 0;
        this.parkedSlot8EntIdx = -1;
        for (let s = 0; s <= 16; s++) {
            const it = cmd.GetItemInSlot(s);
            if (it === undefined || it.IsNull()) continue;
            const nm = it.GetAbilityName();
            const eIdx = it.entindex() as number;
            this.prePurchaseSnaps.push({
                entIdx: eIdx,
                entHandle: it,
                uid: !isExcludedArmoryItem(nm) ? this.allocUidForEnt(eIdx) : 0,
                slot: s,
                itemName: nm,
                charges: it.GetCurrentCharges(),
                secCharges: it.GetSecondaryCharges(),
                level: Math.max(1, ITEM_FIXED_LEVEL_BY_NAME[nm] ?? it.GetLevel()),
                toggleState: (getSafeBehaviorBits(it) & AbilityBehavior.TOGGLE) !== 0 ? it.GetToggleState() : undefined,
                wasCombineLocked: it.IsCombineLocked(),
            });
        }
        this.prePurchaseActive = true;
    }

    private restoreParkedSlot8IfNeeded(cmd: CDOTA_BaseNPC): void {
        if (this.parkedSlot8EntIdx <= 0) return;
        let parkedCurSlot = -1;
        for (let s = 9; s <= 15; s++) {
            const cand = cmd.GetItemInSlot(s);
            if (cand !== undefined && !cand.IsNull() && (cand.entindex() as number) === this.parkedSlot8EntIdx) {
                parkedCurSlot = s;
                break;
            }
        }
        if (parkedCurSlot >= 9) {
            const slot8Now = cmd.GetItemInSlot(8);
            if (slot8Now === undefined || slot8Now.IsNull()) {
                swapHeroItemsSync(cmd, parkedCurSlot, 8);
            } else {
                const freeCmd = this.findFirstFreeCommanderSlot(cmd);
                if (freeCmd >= 0) swapHeroItemsSync(cmd, parkedCurSlot, freeCmd);
            }
        }
        this.parkedSlot8EntIdx = -1;
    }

    public OnPostShopPurchase(): void {
        const cmd = this.resolveCommander();
        if (cmd === undefined) {
            if (this.prePurchaseActive) this.getGold();
            this.prePurchaseActive = false;
            this.prePurchaseSnaps.length = 0;
            this.parkedSlot8EntIdx = -1;
            this.pendingPurchaseDebit = 0;
            return;
        }

        const wasPrepped = this.prePurchaseActive;
        if (wasPrepped) this.getGold();
        this.prePurchaseActive = false;

        const newItems: CDOTA_Item[] = [];
        const consumedSnaps: PrePurchaseItemSnap[] = [];
        const chargeSnaps: Array<{ item: CDOTA_Item; snap: PrePurchaseItemSnap }> = [];
        if (wasPrepped) {
            const presentNow: Record<number, CDOTA_Item | undefined> = {};
            for (let s = 0; s <= 17; s++) {
                const it = cmd.GetItemInSlot(s);
                if (it === undefined || it.IsNull()) continue;
                const nm = it.GetAbilityName();
                if (isExcludedArmoryItem(nm)) continue;
                const eIdx = it.entindex() as number;
                presentNow[eIdx] = it;
                if (isDedicatedNeutralSlot(s) && isCommanderSlotEligibleItem(s, nm) && this.uidByEntIndex[eIdx] !== undefined) {
                    continue;
                }
                let existed = false;
                for (let k = 0; k < this.prePurchaseSnaps.length; k++) {
                    if (this.prePurchaseSnaps[k].entIdx === eIdx && this.prePurchaseSnaps[k].entHandle === it) {
                        existed = true;
                        break;
                    }
                }
                if (!existed) newItems.push(it);
            }
            for (let k = 0; k < this.prePurchaseSnaps.length; k++) {
                const snap = this.prePurchaseSnaps[k];
                const candidateNow = presentNow[snap.entIdx];
                const liveNow =
                    candidateNow !== undefined && !candidateNow.IsNull() && candidateNow === snap.entHandle
                        ? candidateNow
                        : undefined;
                if (liveNow === undefined && snap.uid > 0 && !isExcludedArmoryItem(snap.itemName)) {
                    consumedSnaps.push(snap);
                } else if (liveNow !== undefined && !isExcludedArmoryItem(snap.itemName) && liveNow.GetCurrentCharges() > snap.charges) {
                    chargeSnaps.push({ item: liveNow, snap });
                }
            }
        }

        const cPlusSpent = wasPrepped ? math.max(0, math.floor(this.pendingPurchaseDebit)) : 0;
        this.pendingPurchaseDebit = 0;

        let consumedBaseOrPaidTotal = 0;
        let anyConsumedVetted = false;
        for (let c = 0; c < consumedSnaps.length; c++) {
            const snap = consumedSnaps[c];
            const oldUid = snap.uid;
            if (this.combatVettedByUid[oldUid] === true) anyConsumedVetted = true;
            const oldPaid = this.paidGoldByUid[oldUid];
            consumedBaseOrPaidTotal += oldPaid !== undefined ? oldPaid : getItemGoldValue(snap.itemName);
            this.uidByEntIndex[snap.entIdx] = undefined;
            this.forgetSoldUidMeta(oldUid);
        }

        const totalBasis = math.floor(consumedBaseOrPaidTotal + cPlusSpent);
        if (wasPrepped && (newItems.length > 0 || (chargeSnaps.length > 0 && (cPlusSpent > 0 || consumedSnaps.length > 0)))) {
            const validNew: { uid: number; refVal: number }[] = [];
            for (let n = 0; n < newItems.length; n++) {
                const newIt = newItems[n];
                if (newIt.IsNull()) continue;
                const newUid = this.allocUidForEnt(newIt.entindex() as number);
                if (newUid <= 0) continue;
                if (anyConsumedVetted) this.combatVettedByUid[newUid] = true;
                validNew.push({ uid: newUid, refVal: getItemGoldValue(newIt.GetAbilityName(), newIt) });
            }
            const validCharges: { uid: number; basePaid: number; refVal: number }[] = [];
            for (let k = 0; k < chargeSnaps.length; k++) {
                const cs = chargeSnaps[k];
                const uid = cs.snap.uid > 0 ? cs.snap.uid : this.allocUidForEnt(cs.item.entindex() as number);
                if (uid <= 0) continue;
                if (anyConsumedVetted) this.combatVettedByUid[uid] = true;
                const basePaid = this.paidGoldByUid[uid] ?? getItemGoldValue(cs.snap.itemName, cs.item);
                validCharges.push({ uid, basePaid, refVal: getItemGoldValue(cs.snap.itemName, cs.item) });
            }
            const outCount = validNew.length + validCharges.length;
            if (outCount === 1) {
                if (validNew.length === 1) {
                    if (totalBasis > 0 || consumedSnaps.length > 0) this.paidGoldByUid[validNew[0].uid] = totalBasis;
                } else if (validCharges.length === 1 && totalBasis > 0) {
                    this.paidGoldByUid[validCharges[0].uid] = validCharges[0].basePaid + totalBasis;
                }
            } else if (outCount > 1 && (totalBasis > 0 || consumedSnaps.length > 0)) {
                let remaining = totalBasis;
                for (let i = 0; i < validNew.length; i++) {
                    const isLast = i === validNew.length - 1 && validCharges.length === 0;
                    const share = isLast ? remaining : math.min(remaining, math.floor(validNew[i].refVal));
                    this.paidGoldByUid[validNew[i].uid] = share;
                    if (share > 0) remaining = math.max(0, remaining - share);
                }
                for (let i = 0; i < validCharges.length; i++) {
                    const isLast = i === validCharges.length - 1;
                    const share = isLast ? remaining : math.min(remaining, math.floor(validCharges[i].refVal));
                    if (share > 0) {
                        this.paidGoldByUid[validCharges[i].uid] = validCharges[i].basePaid + share;
                        remaining = math.max(0, remaining - share);
                    }
                }
            }
        }

        for (let n = 0; n < newItems.length; n++) {
            const newItem = newItems[n];
            if (newItem.IsNull()) continue;
            const newNm = newItem.GetAbilityName();
            if (newNm === "item_ot_spoons_stash") {
                let curSlot = -1;
                for (let s = 0; s <= 17; s++) {
                    if (cmd.GetItemInSlot(s) === newItem) {
                        curSlot = s;
                        break;
                    }
                }
                if (this.hasHeroSpoonsStash(cmd, curSlot)) {
                    this.refundFullPaidAndPurge(
                        cmd,
                        newItem,
                        "duplicate_spoons_stash_refund",
                        uniqueItem(Items.ITEM_PROFILES.item_ot_spoons_stash.name),
                    );
                    continue;
                }
            }
            // Reconciliation below routes new neutrals once the native combine has settled.
        }

        this.restoreParkedSlot8IfNeeded(cmd);
        this.prePurchaseSnaps.length = 0;
        this.ReconcileCommanderHero(cmd);
        this.notifyInventoryChanged();
    }

    public GrantItem(itemName: string): boolean {
        if (typeof itemName !== "string" || itemName === "" || BossRelics.isBossRelic(itemName) || isAegisItem(itemName)) {
            return false;
        }
        const bIdx = BLESSING_SPEC_BY_ITEM[itemName];
        if (bIdx !== undefined) {
            if (!this.tryApplyCommanderBlessing(bIdx, true)) return false;
            if (bIdx === BLESSING_IDX_MOON) EmitGlobalSound("Item.MoonShard.Consume");
            else if (bIdx === BLESSING_IDX_CHEESE) EmitGlobalSound("DOTA_Item.Cheese.Activate");
            return true;
        }
        const cmd = this.resolveCommander();
        if (cmd === undefined) return false;
        const dstSlot = this.findPreferredCommanderSlotForItem(cmd, itemName);
        if (dstSlot < 0) return false;
        if (this.createAndAttachItem(itemName, cmd, dstSlot) === undefined) return false;
        this.notifyInventoryChanged();
        return true;
    }

    private swapSameHeroSlotsInPlace(hero: CDOTA_BaseNPC, slotA: number, slotB: number, itemGoingInto15: string): boolean {
        const expectedInB = hero.GetItemInSlot(slotA);
        const touches15 = slotA === TP_NEUTRAL_SLOT || slotB === TP_NEUTRAL_SLOT;
        const mode = touches15 ? GameRules.GetGameModeEntity() : undefined;
        withHeroItemSync(hero, () => {
            if (touches15 && mode !== undefined && !mode.IsNull()) {
                mode.SetTPScrollSlotItemOverride(itemGoingInto15 !== "" ? itemGoingInto15 : "item_tpscroll");
            }
            hero.SwapItems(slotA, slotB);
            if (touches15) syncCommanderSlot15TpOverride(mode);
        });
        if (touches15) syncCommanderSlot15TpOverride(mode);
        return expectedInB !== undefined && !expectedInB.IsNull() && hero.GetItemInSlot(slotB) === expectedInB;
    }

    public MoveSlot(srcSlotRaw: number, dstSlotRaw: number): boolean {
        const srcSlot = safeInt(srcSlotRaw, -99);
        const dstSlot = safeInt(dstSlotRaw, -99);
        if (srcSlot === dstSlot || !isValidCommanderSlot(srcSlot) || !isValidCommanderSlot(dstSlot)) return false;
        const cmd = this.resolveCommander();
        if (cmd === undefined) return false;
        const srcIt = cmd.GetItemInSlot(srcSlot);
        if (srcIt === undefined || srcIt.IsNull()) return false;
        const srcName = srcIt.GetAbilityName();
        if (isExcludedArmoryItem(srcName) || BossRelics.isBossRelic(srcName)) return false;
        if (!isCommanderSlotEligibleItem(dstSlot, srcName)) {
            sendHudErrorToast(slotRestriction(srcName));
            return false;
        }
        const dstIt = cmd.GetItemInSlot(dstSlot);
        const dstName = dstIt !== undefined && !dstIt.IsNull() ? dstIt.GetAbilityName() : "";
        if (dstName !== "" && !isCommanderSlotEligibleItem(srcSlot, dstName)) {
            sendHudErrorToast(slotRestriction(dstName));
            return false;
        }

        const itemInto15 = dstSlot === TP_NEUTRAL_SLOT ? srcName : srcSlot === TP_NEUTRAL_SLOT ? dstName : "";
        if (!this.swapSameHeroSlotsInPlace(cmd, srcSlot, dstSlot, itemInto15)) return false;

        const tmpSnap = this.prepConsumables[srcSlot];
        this.prepConsumables[srcSlot] = this.prepConsumables[dstSlot];
        this.prepConsumables[dstSlot] = tmpSnap;

        if (!this.isCombatPhase()) {
            const aNow = cmd.GetItemInSlot(dstSlot);
            const bNow = cmd.GetItemInSlot(srcSlot);
            if (aNow !== undefined && !aNow.IsNull()) aNow.EndCooldown();
            if (bNow !== undefined && !bNow.IsNull()) bNow.EndCooldown();
        }
        recalcHeroStatsIfCapable(cmd);
        this.notifyInventoryChanged();
        return true;
    }

    public SellSlot(slotRaw: number): boolean {
        if (this.isCombatPhase()) return false;
        const slot = safeInt(slotRaw, -99);
        if (!isValidCommanderSlot(slot)) return false;
        const cmd = this.resolveCommander();
        if (cmd === undefined) return false;
        const it = cmd.GetItemInSlot(slot);
        if (it === undefined || it.IsNull()) return false;
        const itemName = it.GetAbilityName();
        if (!isCommanderSlotEligibleItem(slot, itemName)) return false;

        const detached = this.detachHeroItemToSnap(cmd, it, true);
        this.prepConsumables[slot] = undefined;
        if (slot === TP_NEUTRAL_SLOT) syncCommanderSlot15TpOverride();
        const refundGold = this.refundQuote(detached.uid, itemName, detached.goldValue);
        this.forgetSoldUidMeta(detached.uid);
        if (refundGold > 0) this.addGold(refundGold, "inventory_sell");
        EmitGlobalSound("General.Sell");
        this.notifyInventoryChanged();
        return true;
    }

    public MarkAllOwnedItemsCombatVetted(): void {
        const cmd = this.resolveCommander();
        if (cmd === undefined) return;
        for (let i = 0; i < ACTIVE_ITEM_SLOTS.length; i++) {
            const it = cmd.GetItemInSlot(ACTIVE_ITEM_SLOTS[i]);
            if (it === undefined || it.IsNull()) continue;
            const nm = it.GetAbilityName();
            if (isExcludedArmoryItem(nm)) continue;
            const uid = this.allocUidForEnt(it.entindex() as number);
            this.combatVettedByUid[uid] = true;
        }
    }

    private pruneStaleUidEntIndices(cmd?: CDOTA_BaseNPC): void {
        const liveEnts: Record<number, true | undefined> = {};
        if (cmd !== undefined && !cmd.IsNull() && cmd.HasInventory()) {
            for (let s = 0; s <= 17; s++) {
                const it = cmd.GetItemInSlot(s);
                if (it !== undefined && !it.IsNull()) liveEnts[it.entindex() as number] = true;
            }
        }
        for (const [eIdx] of pairs(this.uidByEntIndex)) {
            if (liveEnts[eIdx] !== true) this.uidByEntIndex[eIdx] = undefined;
        }
    }

    private hasLiveOwnedUid(cmd: CDOTA_BaseNPC, uid: number): boolean {
        if (uid <= 0) return false;
        for (let i = 0; i < ACTIVE_ITEM_SLOTS.length; i++) {
            const it = cmd.GetItemInSlot(ACTIVE_ITEM_SLOTS[i]);
            if (it !== undefined && !it.IsNull() && this.uidByEntIndex[it.entindex() as number] === uid) return true;
        }
        return false;
    }

    public PostCombatResetAll(): void {
        const gSweep = globalThis as { __otSweepDroppedCombatRapiers?: () => CDOTA_Item[] };
        const droppedRapiers =
            gSweep.__otSweepDroppedCombatRapiers !== undefined ? gSweep.__otSweepDroppedCombatRapiers() : [];
        const recoveredRapiers: OtInventoryItemSnap[] = [];
        for (let r = 0; r < droppedRapiers.length; r++) {
            const dr = droppedRapiers[r];
            if (dr === undefined || dr.IsNull()) continue;
            const drEntIdx = dr.entindex() as number;
            const nm = dr.GetAbilityName();
            const ch = Math.max(dr.GetCurrentCharges(), dr.GetSecondaryCharges());
            const uid = this.allocUidForEnt(drEntIdx);
            this.prepChargesByUid[uid] = ch;
            recoveredRapiers.push({
                uid,
                itemName: nm,
                charges: ch,
                secCharges: ch,
                level: Math.max(1, dr.GetLevel()),
                combineLocked: dr.IsCombineLocked(),
                goldValue: this.paidGoldByUid[uid] !== undefined ? this.paidGoldByUid[uid]! : getItemGoldValue(nm, dr),
                prepCharges: ch,
            });
            this.uidByEntIndex[drEntIdx] = undefined;
            safeRemoveItem(dr);
        }

        // Remove any stray combat item drops cleanly.
        const strayDrops = Entities.FindAllByClassname("dota_item_drop") as CDOTA_Item_Physical[];
        for (let i = 0; i < strayDrops.length; i++) {
            const phys = strayDrops[i];
            if (phys === undefined || phys.IsNull()) continue;
            const contained = phys.GetContainedItem();
            if (contained !== undefined && !contained.IsNull()) safeRemoveItem(contained);
            safeRemoveEntity(phys);
        }

        this.MarkAllOwnedItemsCombatVetted();
        const cmd = this.resolveCommander();
        this.pruneStaleUidEntIndices(cmd);

        if (cmd !== undefined) {
            for (let i = 0; i < ACTIVE_ITEM_SLOTS.length; i++) {
                const s = ACTIVE_ITEM_SLOTS[i];
                const snap = this.prepConsumables[s];
                if (snap === undefined) continue;
                if (this.hasLiveOwnedUid(cmd, snap.uid)) continue;
                if (snap.entIdx !== undefined && this.uidByEntIndex[snap.entIdx] === snap.uid) {
                    this.uidByEntIndex[snap.entIdx] = undefined;
                }
                this.combatVettedByUid[snap.uid] = true;
                const initCh = Math.max(1, resolveDefaultInitialCharges(snap.itemName, cmd));
                const cur = cmd.GetItemInSlot(s);
                let restored: CDOTA_Item | undefined;
                if (
                    isCommanderSlotEligibleItem(s, snap.itemName) &&
                    (cur === undefined || cur.IsNull() || (isDedicatedNeutralSlot(s) && isExcludedArmoryItem(cur.GetAbilityName())))
                ) {
                    restored = this.createAndAttachItem(snap.itemName, cmd, s, snap.uid, initCh, 0, 1, false);
                }
                if (restored === undefined) {
                    const fbSlot = this.findPreferredCommanderSlotForItem(cmd, snap.itemName);
                    if (fbSlot >= 0) {
                        this.createAndAttachItem(snap.itemName, cmd, fbSlot, snap.uid, initCh, 0, 1, false);
                    }
                }
            }

            for (let r = 0; r < recoveredRapiers.length; r++) {
                const freeSlot = this.findFirstFreeCommanderSlot(cmd);
                if (freeSlot < 0) break;
                this.createAndAttachSnap(recoveredRapiers[r], cmd, freeSlot);
            }

            this.ReconcileCommanderHero(cmd);
            for (let i = 0; i < ACTIVE_ITEM_SLOTS.length; i++) {
                const s = ACTIVE_ITEM_SLOTS[i];
                const it = cmd.GetItemInSlot(s);
                if (it === undefined || it.IsNull()) continue;
                it.EndCooldown();
                const nm = it.GetAbilityName();
                const uid = this.allocUidForEnt(it.entindex() as number);
                if (ROUND_CHARGE_KEYS[nm] !== undefined) {
                    this.prepChargesByUid[uid] = resetEquippedCharges(cmd, it, this.prepChargesByUid[uid] ?? 0);
                } else if (it.RequiresCharges() && it.IsPermanent()) {
                    const snapCh = this.prepChargesByUid[uid] ?? 0;
                    if (snapCh > it.GetCurrentCharges()) it.SetCurrentCharges(snapCh);
                    this.prepChargesByUid[uid] = it.GetCurrentCharges();
                }
            }
            recalcHeroStatsIfCapable(cmd);
        }
        this.notifyInventoryChanged();
    }

    public DetachCommanderItemsForSwap(oldHeroOverride?: CDOTA_BaseNPC): { slot: number; item: OtInventoryItemSnap }[] {
        const snap: { slot: number; item: OtInventoryItemSnap }[] = [];
        const hero = oldHeroOverride ?? this.resolveCommander();
        if (hero === undefined || hero.IsNull() || !hero.HasInventory()) return snap;
        let removedAny = false;
        for (let i = 0; i < ACTIVE_ITEM_SLOTS.length; i++) {
            const s = ACTIVE_ITEM_SLOTS[i];
            const it = hero.GetItemInSlot(s);
            if (it === undefined || it.IsNull()) continue;
            const nm = it.GetAbilityName();
            if (isExcludedArmoryItem(nm)) {
                this.purgeLiveHeroItem(hero, it, true);
                removedAny = true;
                continue;
            }
            snap.push({ slot: s, item: this.detachHeroItemToSnap(hero, it, false) });
            removedAny = true;
        }
        if (removedAny) {
            syncCommanderSlot15TpOverride();
            recalcHeroStatsIfCapable(hero);
        }
        return snap;
    }

    public ReattachCommanderItemsAfterSwap(
        nextHero: CDOTA_BaseNPC | undefined,
        snap: readonly { slot: number; item: OtInventoryItemSnap }[],
    ): void {
        if (nextHero === undefined || nextHero.IsNull() || !nextHero.HasInventory()) return;
        const strayTp15 = nextHero.GetItemInSlot(TP_NEUTRAL_SLOT);
        if (strayTp15 !== undefined && !strayTp15.IsNull() && isExcludedArmoryItem(strayTp15.GetAbilityName())) {
            this.purgeLiveHeroItem(nextHero, strayTp15, true);
        }

        const usedSnap: Record<number, true | undefined> = {};
        const ordered: Array<{ slot: number; item: OtInventoryItemSnap }> = [];
        for (let i = 0; i < ITEM_ATTACH_ORDER.length; i++) {
            const s = ITEM_ATTACH_ORDER[i];
            for (let j = 0; j < snap.length; j++) {
                if (usedSnap[j] !== true && snap[j].slot === s) {
                    usedSnap[j] = true;
                    ordered.push(snap[j]);
                    break;
                }
            }
        }
        for (let j = 0; j < snap.length; j++) {
            if (usedSnap[j] !== true) ordered.push(snap[j]);
        }

        const attachedRecords: Array<{ item: CDOTA_Item; origCombineLocked: boolean }> = [];
        this.mutationDepth += 1;
        for (let i = 0; i < ordered.length; i++) {
            const entry = ordered[i];
            const v = entry.item;
            let attached = this.createAndAttachSnap(v, nextHero, entry.slot, true, false);
            if (attached === undefined) {
                const fbSlot = this.findPreferredCommanderSlotForItem(nextHero, v.itemName);
                if (fbSlot >= 0 && fbSlot !== entry.slot) {
                    attached = this.createAndAttachSnap(v, nextHero, fbSlot, true, false);
                }
            }
            if (attached !== undefined) {
                attachedRecords.push({ item: attached, origCombineLocked: v.combineLocked });
            }
        }
        for (let i = 0; i < attachedRecords.length; i++) {
            const rec = attachedRecords[i];
            if (!rec.item.IsNull() && !rec.origCombineLocked) rec.item.SetCombineLocked(false);
        }
        this.mutationDepth = Math.max(0, this.mutationDepth - 1);

        syncCommanderSlot15TpOverride();
        if (!this.isCombatPhase()) this.ReconcileCommanderHero(nextHero);
        else recalcHeroStatsIfCapable(nextHero);
        this.notifyInventoryChanged();
    }

    public GetActiveValueBreakdown(equippedRelics?: readonly BossRelic[]): {
        gear: number;
        offensiveGear: number;
        blessings: number;
        relics: number;
    } {
        const out = { gear: 0, offensiveGear: 0, blessings: 0, relics: 0 };
        const cmd = this.resolveCommander();
        if (cmd === undefined) return out;
        for (const slot of ACTIVE_ITEM_SLOTS) {
            const it = cmd.GetItemInSlot(slot);
            if (it === undefined || it.IsNull()) continue;
            const name = it.GetAbilityName();
            if (isExcludedArmoryItem(name) || BossRelics.isBossRelic(name)) continue;
            const value = getCombatValue(name);
            out.gear += value;
            const role = getItemRoleTag(name);
            if (role === "PHYSICAL" || role === "MAGICAL") out.offensiveGear += value;
        }
        for (const spec of BLESSING_SPECS) {
            if (this.HasBlessing(spec.idx)) out.blessings += Items.ITEM_PROFILES[spec.itemName]?.combatValue ?? 0;
        }
        if (equippedRelics !== undefined) {
            for (const r of equippedRelics) out.relics += r.combatValue;
        }
        return out;
    }

    public ComputeCommanderActiveItemsGold(equippedRelics?: readonly BossRelic[]): number {
        const v = this.GetActiveValueBreakdown(equippedRelics);
        return v.gear + v.blessings + v.relics;
    }

    public ComputeCommanderOffensiveActiveItemsGold(): number {
        const cmd = this.resolveCommander();
        if (cmd === undefined) return 0;
        let sum = 0;
        for (const slot of ACTIVE_ITEM_SLOTS) {
            const it = cmd.GetItemInSlot(slot);
            if (it === undefined || it.IsNull()) continue;
            const name = it.GetAbilityName();
            if (isExcludedArmoryItem(name) || BossRelics.isBossRelic(name)) continue;
            const role = getItemRoleTag(name);
            if (role === "PHYSICAL" || role === "MAGICAL") sum += getCombatValue(name);
        }
        return sum;
    }

    public GetEquippedItemNames(): string[] {
        const out: string[] = [];
        const cmd = this.resolveCommander();
        if (cmd === undefined) return out;
        for (const slot of ACTIVE_ITEM_SLOTS) {
            const it = cmd.GetItemInSlot(slot);
            if (it === undefined || it.IsNull()) continue;
            const nm = it.GetAbilityName();
            if (isExcludedArmoryItem(nm)) continue;
            out.push(nm);
        }
        return out;
    }
}
