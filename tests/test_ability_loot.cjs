// node tests/test_ability_loot.cjs
// Run the actual dealer and placement methods with a small deterministic catalog and a synthetic ability bar.
const fs = require("node:fs");
const assert = require("node:assert/strict");
const ts = require("typescript");
const source = name => fs.readFileSync("addons/outworld_tavern/src/vscripts/core/" + name + ".ts", "utf8");
const options = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true };
const mocks = { "../lib/tstl-utils": { reloadable: ctor => ctor } };
function moduleFrom(text) {
    const out = {};
    new Function("require", "exports", ts.transpile(text, options))(dep => mocks[dep], out);
    return out;
}
const noop = () => {};
const specs = Array.from({ length: 14 }, (_, i) => ({
    abilityName: "donor_" + i, label: "ability " + i, heroNpc: "npc_dota_hero_" + i, roleTag: "PHYSICAL",
    category: i % 3 === 2 ? "ULTIMATE" : "BASIC", tier: i % 4 + 1, isPassive: i % 3 === 1,
    maxLevel: i % 3 === 2 ? 3 : 4,
}));
const map = Object.fromEntries(specs.map(s => [s.abilityName, s]));
const rules = {
    weights: { donor_12: 0 }, defaultWeight: 1, rangedOnly: ["donor_13"], meleeOnly: [], roleLabels: { PHYSICAL: "Physical" },
    featuredRounds: [6], featuredMinTier: 3, tierOdds: [[55, 30, 13, 2]], freeCards: 1, goldByTier: [25, 100, 200, 300],
    startingRerolls: 0, skipRerolls: 1, rerollCap: 3, rerollGold: [120, 240],
    categoryWeights: [[100,0,0],[25,70,5],[30,15,55],[155,85,60],[155,85,60]],
    fallbackCategoryWeights: [155,85,60], kitRoleMultipliers: [1.8,1,0.5,1,1], repeatRoleMultiplier: 0.35,
};
const GC = {
    PLAYER_ID: 0, NET_STATE: 1, NET_ABILITY_LOOT: 2,
    GD: { NetDoors: { FlushNetTables: noop }, ShopCourt: { SyncCommanderBazaar: noop },
        SanctuaryPrep: { RestoreCommanderPrepBaseline: noop, ApplyCommanderPrepPracticeState: noop, CaptureCommanderPrepBaseline: noop },
        CombatFlow: { RefreshCommanderModifiers: noop, BeginRound(gm, r) { gm.abilityLoot.LeaveReward(gm); gm.round = r; gm.phase = "PREP"; } } },
};
Object.assign(global, { math: Math, tostring: String, tonumber: v => v == null || v === "" || isNaN(v) ? undefined : Number(v),
    IsServer: () => true, EmitGlobalSound: noop, safeNow: () => 1, AbilityBehavior: { AUTOCAST: 4, HIDDEN: 1 },
    CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES: {}, OVERHAUL_TARGET_TO_RUNTIME_AB_GEN: {}, GENERATED_HERO_BIRTH_ABILITY_META: map,
    OmgCat: { OMG_ABILITY_MAP: map }, OverhaulHooks: {}, resolveRuntimeAbilityName: n => n, purgeCommanderSummons: noop,
    invalidateAbilityCaches: noop, SLOT_ORDER: ["INNATE_0","INNATE_1","BASIC_0","ULT_0"],
    BALANCE: { director: { milestoneRounds: [] }, omg: { abilityLoot: rules, lootPassiveLevels: [1,6,12,18,24] } } });
const engine = source("omg_engine");
function section(start, end) {
    const a = engine.indexOf(start), b = engine.indexOf(end, a);
    assert.ok(a >= 0 && b > a, start);
    return engine.slice(a, b);
}
const native = moduleFrom(section("export function isEligibleAbilityLootSpec", "function resolveBaseAbilitySpec") +
    "export class Native {" + section("private stageLootPlacement", "public EquipBookmarkSlot") +
    section("private computeDesiredInnateLevel", "private autoLevelInnates") +
    section("private finalizePlacedBarAbility", "private placeAbilityIntoBarIndex") + "}");
Object.assign(mocks, {
    "./numeric_text": { goldText: n => String(Math.floor(n)) },
    "./seeded_rng": moduleFrom(source("seeded_rng")), "./omg_engine": native, "./unit_roster_bridge": { reassertDressedHeroVisuals: noop },
    "../data/omg_catalog": { OMG_ABILITY_MAP: map, OMG_ABILITY_SPECS: specs },
    "../data/balance_generated": { BALANCE }, "../data/factions_generated": { COMMANDER_BY_UID: { owner: { isMelee: true } } },
    "../data/hero_birth_generated": { GENERATED_HERO_BIRTH_ABILITY_META: map }, "../game/game_constants": GC,
});
const { AbilityLoot } = moduleFrom(source("ability_loot"));
const equipped = (abilityName, slotOrigin = "BIRTH") => ({ abilityName, baseAbility: abilityName, slotOrigin, variantId: "old" });
const slot = (slotId, category, i, name, origin) => ({ slotId, category, unlocked: true, barIndex: i, equipped: equipped(name, origin) });
function fixture(next = "NEXT_ROUND", disabled = 12) {
    const bar = [];
    let ent = 1;
    const add = (name, index, level) => {
        const id = ent++;
        const ab = { name, level, entindex: () => id, GetAbilityIndex: () => bar.indexOf(ab), IsNull: () => false,
            IsActivated: () => true, IsHidden: () => false, GetAbilityName: () => name, GetLevel: () => ab.level,
            SetLevel(n) { ab.level = n; }, GetMaxLevel: () => map[name]?.maxLevel || 4, GetBehaviorInt: () => 0,
            SetAbilityIndex(i) { bar[bar.indexOf(ab)] = undefined; bar[i] = ab; }, SetHidden: noop, SetActivated: noop };
        return bar[index] = ab;
    };
    add("innate", 4, 1); add("q", 0, 3); add("r", 5, 3);
    const hero = { level: 12, points: 0, IsAlive: () => true, IsNull: () => false, GetLevel: () => hero.level,
        GetAbilityPoints: () => hero.points, SetAbilityPoints: n => hero.points = n, GetAbilityByIndex: i => bar[i],
        FindAbilityByName: name => bar.find(ab => ab?.name === name),
        AddAbility(name) { if (name !== "unavailable") return add(name, bar[3] ? 7 : 3, 0); },
        SwapAbilities(a, b) { if (this.refuseSwap) return;
            const x = bar.findIndex(ab => ab?.name === a), y = bar.findIndex(ab => ab?.name === b);
            [bar[x], bar[y]] = [bar[y], bar[x]]; } };
    const omg = Object.assign(new native.Native(), {
        commander: hero, signatureSlotId: "", slots: { INNATE_0: slot("INNATE_0","INNATE",4,"innate"),
            INNATE_1: slot("INNATE_1","INNATE",6,"","EXTRA"), BASIC_0: slot("BASIC_0","BASIC",0,"q"), ULT_0: slot("ULT_0","ULTIMATE",5,"r") },
        GetCommanderExcludedCrossAbilities: () => Object.fromEntries(specs.slice(disabled).map(s => [s.abilityName, true])),
        GetCommanderBazaarSlotStates() { return Object.values(this.slots).map(s => ({ ...s, ...s.equipped })); },
        isBarIndexReservedByOtherSlot: () => false, StepDeferredAbilityGC: noop, refreshLiveSlotLevels: noop,
        resolveCompanionsForAbility: () => [], helperNames: () => [], detachSlotDriverModifier: noop,
        deactivateAndQueueGC(_, ab) { bar[ab.GetAbilityIndex()] = undefined; }, purgeReplacedAbilityState: noop,
        acquireCompanions: () => true, releaseCompanions: noop, syncEquippedCompanions: noop, autoLevelInnates: noop,
        attachSlotDriverModifier: () => true, refreshLiveIntrinsicAfterMutUpdate: noop,
    });
    const loot = new AbilityLoot();
    const gm = { phase: "REWARD", round: 6, selectedCommanderHero: "self", selectedCommanderUid: "owner", revOmg: 2,
        commanderLocked: true, IsCommanderReady: () => true, commanderHero: hero, omg, abilityLoot: loot,
        deployment: { pendingAbilityRound: 6 }, aegis: {}, armory: { IsImportingBookmark: () => false },
        DeriveRunSubSeed: () => 12345, MarkNetDirty: noop, PullEngineGoldDelta: noop, SendHudErrorToast: noop, gold: 1000,
        neutralTrial: { ClearBazaarUndoMeta: noop, PreviewMirageSupport: noop, GetUnclaimedMirageSlot: noop },
        amonDirector: { OnOmgLoadoutMutated: noop }, TrySpendUnifiedGold(n) { if (n > this.gold) return false; this.gold -= n; return true; },
        AddUnifiedGold(n) { this.gold += n; }, precacheQueue: { ready: true, EnqueuePriority: noop, IsHeroReady() { return this.ready; },
            EnsureHeroReady(_, cb) { this.done = cb; } } };
    const opened = loot.OpenReward(gm, next);
    const state = () => loot.BuildNetTable(gm);
    const act = (action, index, slot_id, rev = state().rev) => loot.OnAction(gm, { action, index, slot_id, rev });
    const names = () => Object.values(state().cards).map(c => c.ability_name);
    return { gm, loot, opened, state, names, act, hero, omg, bar };
}
const x = fixture();
assert.equal(new Set(x.names()).size, 5);
assert.equal(x.state().cards[0].gold, 0);
assert.equal(x.state().cards[0].featured, 1);
assert.ok(!x.names().includes("donor_12") && !x.names().includes("donor_13"));
assert.equal(x.loot.OpenReward(x.gm, "NEXT_ROUND"), false);
const old = "reward,6,23456,2,1,1,donor_8,donor_1,donor_5";
x.loot.RestoreBookmark(x.gm, old);
const saved = x.names();
assert.deepEqual(saved.slice(0,3),["donor_8","donor_1","donor_5"]);
assert.equal(new Set(saved).size, 5);
assert.equal(x.state().cards[1].targets.INNATE_1, 1);
assert.equal(x.state().cards[1].targets.INNATE_0, undefined);
assert.deepEqual(x.state().cards[2].targets, { ULT_0: 1 });
x.loot.OnReload(x.gm);
assert.deepEqual(x.names(), saved);
x.loot.RestoreBookmark(x.gm, old.slice("reward,".length));
assert.deepEqual(x.names(), saved);
x.loot.OnAction(x.gm, { PlayerID: 1, rev: x.state().rev, action: "skip" });
assert.equal(x.state().pending, 1);
x.loot.RestoreBookmark(x.gm, old.replace("donor_1", "retired"));
assert.equal(x.names()[0], saved[0]); assert.equal(x.names()[2], saved[2]);
const previous = x.names();
x.act("reroll"); assert.equal(x.gm.gold,1000); assert.equal(x.state().free_rerolls,0);
assert.ok(x.names().every(n => !previous.includes(n)));
x.act("reroll"); assert.equal(x.gm.gold,760);
x.act("reroll"); assert.equal(x.gm.gold,760);
const short = fixture("NEXT_ROUND", 3);
const shortHand = short.loot.SerializeBookmark();
short.act("reroll"); assert.equal(short.gm.gold,1000); assert.equal(short.loot.SerializeBookmark(),shortHand);
assert.equal(fixture("NEXT_ROUND", 0).opened,false);
const cancel = fixture("MILESTONE_SHOP");
cancel.gm.precacheQueue.ready = false;
cancel.act("pick",4,Object.keys(cancel.state().cards[4].targets)[0]);
assert.equal(cancel.state().loading_index,4);
cancel.act("skip"); cancel.gm.precacheQueue.ready = true; cancel.gm.precacheQueue.done();
assert.equal(cancel.gm.phase,"MILESTONE_SHOP"); assert.equal(cancel.gm.gold,1000);
assert.equal(cancel.state().free_rerolls,1);
cancel.loot.RestoreBookmark(cancel.gm,old); assert.equal(cancel.state().pending,0);
const stale = fixture();
stale.gm.precacheQueue.ready = false;
stale.act("pick",2,Object.keys(stale.state().cards[2].targets)[0]);
stale.omg.slots.INNATE_1.equipped.variantId = "changed";
stale.gm.precacheQueue.ready = true; stale.gm.precacheQueue.done();
assert.equal(stale.gm.gold,1000); assert.equal(stale.state().pending,1);
const replaced = fixture();
replaced.gm.precacheQueue.ready = false;
replaced.act("pick",2,Object.keys(replaced.state().cards[2].targets)[0]);
replaced.gm.commanderHero = {...replaced.hero};
replaced.gm.precacheQueue.ready = true;
replaced.gm.precacheQueue.done();
assert.equal(replaced.state().pending,1); assert.equal(replaced.gm.gold,1000);
const loading = fixture();
loading.gm.precacheQueue.ready = false;
loading.act("pick",3,Object.keys(loading.state().cards[3].targets)[0]);
loading.loot.OnReload(loading.gm);
loading.gm.precacheQueue.ready = true;
loading.gm.precacheQueue.done();
assert.equal(loading.state().pending,1); assert.equal(loading.gm.gold,1000);
const importing = fixture();
importing.gm.precacheQueue.ready = false;
importing.act("pick",2,Object.keys(importing.state().cards[2].targets)[0]);
importing.gm.armory.IsImportingBookmark = () => true;
importing.gm.precacheQueue.ready = true;
importing.gm.precacheQueue.done();
assert.equal(importing.state().pending,1); assert.equal(importing.gm.gold,1000);
const poor = fixture();
poor.gm.gold = 0;
poor.act("pick",1,Object.keys(poor.state().cards[1].targets)[0]);
assert.equal(poor.state().pending,1);
poor.act("reroll"); assert.equal(poor.gm.gold,0); assert.equal(poor.state().paid_left,2);
const victory = fixture("VICTORY"); victory.act("skip");
assert.equal(victory.gm.phase, "VICTORY"); assert.equal(victory.state().free_rerolls,0);
console.log("PASS five-card draft, pinned migration, short and empty pools, paid and banked redraws, cancel and stale kit");
const swap = fixture();
swap.loot.RestoreBookmark(swap.gm,old);
swap.hero.refuseSwap = true;
swap.act("pick",2,"ULT_0");
assert.equal(swap.gm.gold,1000); assert.equal(swap.bar[5].name,"r"); assert.equal(swap.omg.slots.ULT_0.equipped.variantId,"old");
swap.hero.refuseSwap = false;
swap.omg.helperNames = () => ["unavailable"];
swap.act("pick",2,"ULT_0"); assert.equal(swap.gm.gold,1000);
swap.omg.helperNames = () => [];
swap.act("pick",2,"ULT_0");
assert.equal(swap.gm.gold,900); assert.equal(swap.gm.round,7);
assert.equal(swap.bar[5].name,"donor_5"); assert.equal(swap.bar[5].level,2); assert.equal(swap.hero.points,1);
assert.equal(swap.omg.slots.ULT_0.equipped.variantId,"");
const early = fixture();
early.hero.level = 5;
early.bar[5].level = 0;
early.loot.RestoreBookmark(early.gm,old);
early.act("pick",2,"ULT_0");
assert.equal(early.bar[5].level,0); assert.equal(early.hero.points,0);
const passive = fixture();
passive.loot.RestoreBookmark(passive.gm,old);
passive.act("pick",1,"INNATE_1");
assert.equal(passive.bar[6].level,3); assert.equal(passive.bar[6].name,"donor_1"); assert.equal(passive.hero.points,0);
const gone = fixture();
gone.omg.GetCommanderExcludedCrossAbilities = () => Object.fromEntries(specs.map(s => [s.abilityName, true]));
gone.gm.armory.IsImportingBookmark = () => true;
gone.loot.OnCommanderBound(gone.gm);
assert.equal(gone.state().pending,1);
gone.gm.armory.IsImportingBookmark = () => false;
gone.loot.RestoreBookmark(gone.gm,old);
assert.equal(gone.gm.phase,"PREP"); assert.equal(gone.gm.round,7);
rules.categoryWeights = [[0,0,1]];
rules.tierOdds = [[100,0,0,0]];
rules.freeCards = 0;
const fallback = fixture("NEXT_ROUND", 2);
assert.deepEqual(fallback.names(),["donor_0"]);
assert.equal(fallback.state().cards[0].gold,25);
assert.equal(fallback.state().cards[0].featured,0);
console.log("PASS native swap refund, missing helper rollback, legal R rank, extra passive position, one-card category fallback");
