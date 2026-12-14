// node tests/test_commander_relics.cjs
// Exercise the authored TypeScript with a synchronous in-memory inventory. No Dota client or generated files required.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const ts = require("typescript");
const root = path.resolve(__dirname, "../addons/outworld_tavern");
const cfg = require(path.join(root, "data/items/boss_relics.json"));
const profiles = new Proxy({}, { get: (_, name) => ({ name, purchaseGold: 40, rarity: name.startsWith("item_neutral") ? 1 : undefined }) });
const mocks = {
    "tstl-utils": { reloadable: c => c },
    boss_relics_generated: {
        BOSS_RELIC_ACTIVE_LIMIT: 3,
        BOSS_RELICS: cfg.relics.map(r => ({ ...r, itemName: "item_ot_boss_" + r.id })),
    },
    balance_generated: { BALANCE: { economy: { warchestBuyCap: 120, warchestPageSize: 30, sameRoundArmorySellRefundPct: 100, armorySellRefundPct: 75 } } },
    items_server_generated: { ITEM_PROFILES: profiles, ENGINE_ITEM_COSTS: {} },
    catalog: { isTpOrNeutralEligibleItem: n => n === "item_travel_boots_2" || n.startsWith("item_neutral") },
    item_base_values_generated: { ITEM_BASE_VALUES: {} },
    item_traits_generated: { CONSUMED_ITEM_NAMES: ["moon", "cheese", "devil", "investor", "seed"] },
    balance_ui_generated: { BALANCE_UI: { economy: { warchestBuyCap: 120 } } },
    ui_helpers: { TP_WIRE_SLOT: 15 }, hud_catalog: { ITEM_UI_MAP: {} },
    unit_state_soa: { UnitFlag: { ALLOW_ITEM_SYNC: 1 }, hasEntFlag: () => false, setEntFlag() {}, safeRemoveManagedItem() {} },
    ot_timewarped_common: {}, items_ui_generated: {}, item_potency_specials_shared: {},
};
function load(name) {
    const key = name.endsWith("/number_wire") ? name : path.basename(name);
    if (mocks[key]) return mocks[key];
    const file = path.resolve(root, "src", name);
    const js = ts.transpile(fs.readFileSync(file + ".ts", "utf8"), {
        module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true,
    });
    const mod = mocks[key] = {};
    new Function("require", "exports", js)(dep => load(path.resolve(path.dirname(file), dep)), mod);
    return mod;
}

const tables = {};
Object.assign(global, {
    math: Object.assign(Object.create(Math), { huge:Infinity }), pairs: Object.entries, tostring: String, tonumber: s => s !== undefined && String(s).trim() && isFinite(Number(s)) ? Number(s) : undefined,
    IsServer: () => true, print() {}, pcall: f => [true, f()], EmitGlobalSound() {}, CustomGameEventManager: { Send_ServerToAllClients() {} },
    GameRules: { GetGameTime: () => 123, GetGameModeEntity: () => ({ IsNull: () => false, SetTPScrollSlotItemOverride() {} }) },
    CustomNetTables: { GetTableValue: (_, k) => tables[k], SetTableValue: (_, k, v) => tables[k] = structuredClone(v) },
    ItemShareability: { FULLY_SHAREABLE: 0 }, AbilityBehavior: { TOGGLE: 2 },
});
const { BOSS_RELICS: [one, two, three, four] } = load("vscripts/shared/boss_relics");
const { CommanderRelics, parseRelicBookmark } = load("vscripts/core/commander_relics");
const { CommanderItemSets, normalizeSetWireSlot } = load("vscripts/core/commander_item_sets");
const { SquadArmoryManager } = load("vscripts/core/squad_armory_manager");
const { equipmentStamp } = load("panorama/shared/armory_ui_shared");

const raw = `3|3=9:${three.itemName}|1=9:${two.itemName};10:${one.itemName}|4=15:${four.itemName}` +
    `|5=9:${one.itemName};10:${one.itemName}|8=17:${one.itemName}`;
const inv = `-1:15:${one.itemName},-1:16:${two.itemName},-2:-1:${three.itemName},-1:16:${one.itemName},-1:15:item_ot_boss_unknown`;
const legacy = parseRelicBookmark(raw, inv);
assert.deepEqual(legacy.owned, [one.relicUid, two.relicUid, three.relicUid]);
assert.deepEqual(legacy.sets[3], [one.relicUid, two.relicUid, ""]);
assert.deepEqual(legacy.sets[1], [two.relicUid, one.relicUid, ""]);
assert.deepEqual(legacy.sets[4], ["", "", ""]); // references alone cannot grant ownership
assert.deepEqual(legacy.sets[5], [one.relicUid, "", ""]);
assert.deepEqual(legacy.sets[8], ["", "", ""]);
assert.equal(legacy.pruned, 6);
assert.deepEqual(parseRelicBookmark("0|BR1=;;;;;;;;;;", inv).owned, []);
let uid = 0;
const relics = new CommanderRelics();
relics.Restore(legacy, () => ++uid);
assert.equal(relics.Locate(3, 0), 2);
relics.Move(3, "rear", 3);
relics.Move(3, "right", 1);
assert.deepEqual(relics.Positions(3), { left: 2, right: 1, rear: 3 });
relics.Move(3, "left", 122);
assert.equal(relics.Positions(3).left, 2);
for (let s = 0; s < 10; s++) relics.Copy(3, s);
relics.Clear(8);
assert.equal(relics.Equipped(8).length, 0);
assert.equal(relics.Equipped(3).length, 3);
assert.equal(relics.Stored(8).length, 3);
for (let s = 0; s < 10; s++) assert.ok(relics.CanActivate(s));
const fresh = new CommanderRelics();
fresh.Restore(parseRelicBookmark("3" + relics.Serialize(), ""), () => ++uid);
assert.equal(fresh.Uid(one), 4);
assert.equal(fresh.Serialize(), relics.Serialize());
const stamp = { run_id: 42, active_set: 7, state_rev: 201 };
const wire = { ...fresh.Wire(stamp), gear_revs: { commander: 10, meta: 11, set_0: 21, war_chest_0: 8 } };
assert.equal(equipmentStamp(wire, k => k === "war_chest_0" ? 7 : 300).state_rev, -1);
assert.deepEqual(equipmentStamp(wire, k => wire.gear_revs[k]), stamp);
assert.deepEqual(equipmentStamp(wire, () => 500), stamp); // later cooldown updates
assert.equal(equipmentStamp(wire).state_rev, -1);
tables.commander = { rev: 12 };
tables.meta = { rev: 11 };
assert.deepEqual(equipmentStamp(wire), stamp);
assert.equal(normalizeSetWireSlot(9, true), 15);
assert.equal(normalizeSetWireSlot(10, true), 16);
assert.equal(normalizeSetWireSlot(10), -1);
assert.equal(normalizeSetWireSlot(1.5), -1);
const sets = new CommanderItemSets();
const cb = { isSlotEligible: () => true, isCustomRelic: () => false, getHeroSingletonLabel() {}, getBlessingSingletonConflictLabel() {} };
sets.MirrorFromSlots(0, [{ dotaSlot: 15, uid: 1, itemName: one.itemName }]);
assert.equal(sets.GetSet(0).slotUids[9], 0);
sets.ParseBookmarkString("0|1=9:item_neutral;10:item_neutral2;7:item_test", cb);
assert.equal(sets.GetSet(1).slotFallbackNames[9], "item_neutral");
const before = sets.ExportBookmarkString();
sets.ComputeSwitchHeadroom(1, { list: [], byUid: {} }, cb);
assert.equal(sets.ExportBookmarkString(), before);
sets.ParseBookmarkString("0|1=9:item_neutral;16:item_neutral2|BR1=", cb);
assert.equal(sets.GetSet(1).slotFallbackNames[9], "");
console.log("PASS migration, inactive references, ten sets, headroom preflight, F9/F7 shard ordering");

let entity = 120;
const slots = {};
const hero = {
    IsNull: () => false, HasInventory: () => true, GetItemInSlot: i => slots[i], entindex: () => 11,
    GetUnitName: () => "npc_dota_hero_sven", HasModifier: () => false, IsHero: () => true,
    CalculateStatBonus() {}, SetContextThink() {}, RemoveModifierByName() {},
    TakeItem(it) { for (const k in slots) if (slots[k] === it) delete slots[k]; },
    AddItem(it) { for (let i = 0; i < 9; i++) if (!slots[i]) return slots[i] = it; },
    SwapItems(x, y) { [slots[x], slots[y]] = [slots[y], slots[x]]; },
};
global.CreateItem = name => {
    const id = ++entity;
    return {
        name, entindex: () => id, IsNull: () => false, GetCurrentCharges: () => 0, GetSecondaryCharges: () => 0,
        GetLevel: () => 1, GetCooldownTimeRemaining: () => 0, GetToggleState: () => false, IsCombineLocked: () => false,
        GetAbilityName: () => name, GetBehaviorInt: () => 0, GetParent() {}, SetLevel() {}, SetCombineLocked() {},
        SetPurchaser() {}, SetShareability() {}, SetDroppable() {}, SetSellable() {}, EndCooldown() {},
        RequiresCharges: () => false, GetPurchaser: () => hero, GetShareability: () => 0, IsDroppable: () => true,
        IsSellable: () => true, IsPermanent: () => true,
    };
};
let bindCount = 0, commitCount = 0, allowBind = true;
const manager = new SquadArmoryManager({
    getCommander: () => hero, getPhase: () => "PREP", onPillarsChanged() {}, onArmoryChanged() { commitCount++; },
    releaseRelics() {}, bindRelics() { bindCount++; return allowBind; }, addGold() { assert.fail("unexpected refund"); },
});
manager.FlushDirtyNetTables(true, true);
const firstStamp = manager.Stamp();
manager.AwardBossRelics([one, two, three, four]);
assert.equal(manager.GetEquippedRelics().length, 3);
assert.equal(tables.meta.chest_relic_count, 1);
assert.equal(manager.Matches(firstStamp), false);
const o = tables.relics.owned;
const ev = { ...manager.Stamp(), position: "left", expected_uid: o[one.relicUid], owned_uid: o[two.relicUid], relic_uid: two.relicUid };
const prev = bindCount, prevCommit = commitCount;
assert.equal(manager.EditRelic(ev, false), "placement");
assert.equal(bindCount, prev);
assert.equal(commitCount, prevCommit);
assert.equal(manager.EditRelic(ev, false), "invalid");
assert.ok(manager.SnapshotCurrentIntoSet(4));
assert.ok(manager.ClearItemSet(4));
assert.equal(tables.relics.sets["4"].left, 0);
assert.equal(manager.TryLogicalSetSwitch(4, manager.Stamp().state_rev), "powers");
assert.equal(manager.GetEquippedRelics().length, 0);
assert.equal(tables.meta.chest_relic_count, 4);
allowBind = false;
const preFailed = manager.Stamp();
assert.equal(manager.TryLogicalSetSwitch(0, preFailed.state_rev), "invalid");
assert.deepEqual(manager.Stamp(), preFailed);
allowBind = true;
assert.equal(manager.TryLogicalSetSwitch(0, preFailed.state_rev), "powers");
const physical = ["item_neutral_a", "item_neutral_b", "item_travel_boots_2", "item_neutral_a", "item_manta", "item_manta"];
const targets = [0, 16, 15, 7, 8, -1];
const gear = physical.map((itemName, ordinal) => ({
    itemName, ordinal, rawSlot: targets[ordinal], grantTarget: targets[ordinal] >= 0 ? -1 : -2,
}));
assert.ok(manager.BeginBookmarkImport("2|4=0:item_manta|G1=4,0,5", gear));
assert.ok(manager.FinishBookmarkImport(legacy));
manager.FlushDirtyNetTables(true);
for (const row of gear) if (row.grantTarget === -1) assert.equal(slots[row.rawSlot].name, row.itemName);
assert.equal(manager.warChest.length, 1);
assert.equal(manager.itemSets.GetSet(4).slotUids[0], manager.warChest[0].uid);
const out = [];
const setString = manager.ExportBookmarkSetsString(out);
assert.equal(out.length, 6);
assert.equal(manager.BeginBookmarkImport("2", gear.concat(gear)), false);
const saved = out.map((line, ordinal) => {
    const [carrier, slot, itemName] = line.split(":");
    return { grantTarget: Number(carrier), rawSlot: Number(slot), itemName, ordinal };
});
assert.ok(manager.BeginBookmarkImport(setString, saved));
assert.ok(manager.FinishBookmarkImport(legacy));
manager.FlushDirtyNetTables(true);
assert.equal(manager.warChest.length, 1);
assert.equal(manager.itemSets.GetSet(4).slotUids[0], manager.warChest[0].uid);
const full = saved.slice();
for (let i = 0; i < 120; i++) full.push({ itemName: "item_x", ordinal: 100 + i, rawSlot: -1, grantTarget: -2 });
assert.equal(manager.BeginBookmarkImport("0", full), false);
const beforeFailure = manager.GetAllOwnedItemNames().slice().sort();
assert.ok(manager.BeginBookmarkImport("1", gear));
allowBind = false;
assert.equal(manager.FinishBookmarkImport(legacy), false);
allowBind = true;
assert.deepEqual(manager.GetAllOwnedItemNames().slice().sort(), beforeFailure);
console.log("PASS grant, stale commands, swap without rebind, relic-only sets, exact slots, duplicate gear reuse, failed load rollback");

// Exercise Mirage's real copy loop with a failing native attach and a pre-seeded stack.
const source = fs.readFileSync(path.join(root, "src/vscripts/core/mirage_duel_spawner.ts"), "utf8");
const start = source.indexOf("function mirrorCommanderItemsAndBlessings(");
const end = source.indexOf("function applyMirageBodyForgeStats(", start);
assert.ok(start >= 0 && end > start);
const script = ts.transpile(source.slice(start, end), { target: ts.ScriptTarget.ES2020 });
let syncing = false;
let failAt = -1;
const cloneSlots = {};
const copy = (_, name, slot) => {
    assert.ok(syncing);
    if (slot === failAt) return;
    const target = { ...CreateItem(name), charges: 8, GetCurrentCharges() { return this.charges; },
        SetCurrentCharges(n) { this.charges = n; } };
    return cloneSlots[slot] = target;
};
const soa = { uEntIdx: () => 1, hasUnitFlag: () => syncing, setUnitFlag() { syncing = true; }, clearUnitFlag() { syncing = false; } };
const mirror = new Function("SoA", "UnitFlag", "ITEM_ATTACH_ORDER", "EnemyDispenser", "isExcludedArmoryItem",
    "isBossRelic", "BLESSING_SPECS", "grantInnateZeroStatScepterAndShard", "Warning",
    script + "\nreturn mirrorCommanderItemsAndBlessings;")(
    soa, {}, mocks.equipment_slots.ITEM_ATTACH_ORDER, { addLockedNeutralOrTpSlotItem: copy, addLockedActiveSlotItem: copy },
    mocks.equipment_slots.isExcludedArmoryItem, mocks.boss_relics.isBossRelic, [], () => {}, () => {});
const reflection = { HasInventory: () => true, GetItemInSlot: n => cloneSlots[n] };
slots[2] = CreateItem("item_tpscroll");
slots[3] = CreateItem(one.itemName);
failAt = 15;
assert.equal(mirror(reflection, hero), false);
assert.equal(syncing, false);
failAt = -1;
assert.equal(mirror(reflection, hero), true);
assert.equal(syncing, false);
for (const row of gear) if (row.grantTarget === -1) {
    assert.equal(cloneSlots[row.rawSlot].name, row.itemName);
    assert.equal(cloneSlots[row.rawSlot].charges, 0);
}
assert.equal(cloneSlots[2], undefined);
assert.equal(cloneSlots[3], undefined);
console.log("PASS Mirage physical copy, exact backpack and special slots, zero charges, cleanup on rejected attach");
