// node tests/test_boss_rotation.cjs
// Test authored TypeScript and encounter data in memory. Engine calls and edict selection are stand-ins.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const root = path.resolve(__dirname, "../addons/outworld_tavern");
const data = file => fs.readFileSync(path.join(root, "data", file + ".jsonl"), "utf8").trim().split("\n").map(JSON.parse);
const mod = { "tstl-utils": { reloadable: c => c } };
function load(name) {
    const source = fs.readFileSync(path.join(root, "src/vscripts/core", name + ".ts"), "utf8");
    const js = ts.transpile(source, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true });
    const exports = {};
    new Function("require", "exports", js)(dep => mod[path.basename(dep)] ?? {}, exports);
    return exports;
}
const {bosses: entries, director, combat} = require("./encounter_fixture.cjs");
const rules = entries.find(r => r.kind === "SOVEREIGN_BOSS");
const units = Object.fromEntries(data("units/units_bosses").map(u => [u.uid, { pairUid: u.pair_uid, combatRole: u.combat_role }]));
const leaders = Object.keys(units).filter(id => units[id].combatRole === "TANK").sort();
const relics = require(path.join(root, "data/items/boss_relics.json")).relics;
mod.boss_relics = {
    BOSS_RELIC_BY_RELIC_UID: Object.fromEntries(relics.map(r => [r.relicUid, r])),
    BOSS_RELIC_BY_UID: Object.fromEntries(relics.map(r => [r.bossUid, { ...r, twinUid: units[r.bossUid].pairUid }])),
};
const rounds = Object.fromEntries(data("encounters/campaign_rounds").map(r => [r.round, {
    actTier: r.act_tier, commanderLevel: r.commander_level, roundHpScale: r.round_hp_scale, roundAtkScale: r.round_atk_scale,
}]));
mod.units_catalog_generated = { BOSS_BY_UID: units };
mod.encounters_generated = {
    BOSS_LEADERS_GEN: leaders, SOVEREIGN_ENCOUNTER_GEN: rules, CAMPAIGN_ROUNDS_GEN: rounds,
    BOSS_BASES_GEN: entries.find(r => r.kind === "BOSS_BASES"),
    ACT_SCALING_GEN: Object.fromEntries(entries.filter(r => r.kind === "ACT_SCALING").map(r => [r.act_tier, r])),
};
mod.balance_generated = { BALANCE: { combat, director } };
mod.catalog = { resolveActTierForRound: r => rounds[r].actTier, MAX_ROUNDS: 34,
    EDICT_SPECS: { A: {}, B: {} }, rollAndSanitizeDoorEdicts: (_tag, _tier, ids) => ids };
mod.seeded_rng = load("seeded_rng");
const rotation = load("boss_rotation");
const defeated = leaders.slice(0, 4);
const run = seed => ({ usedActBossUids: defeated.slice(), combatMountSeq: 1,
    DeriveRunSubSeed: salt => mod.seeded_rng.deriveSubSeed(seed, salt) });
const orders = new Set();
for (let seed = 1; seed <= 25000; seed++) {
    const g = run(seed);
    assert.ok(rotation.reserve(g));
    const preview = rotation.formatDraw(g.finaleDraw);
    const order = g.finaleDraw.pairs.map(row => row.leader);
    assert.equal(new Set(order).size, 3);
    assert.ok(order.every(x => !defeated.includes(x)));
    assert.ok(!rotation.reserve(g, order.slice().reverse()));
    orders.add(order.join(","));
    rotation.seal(g, ["A", "B"]);
    const snapshot = rotation.formatDraw(g.finaleDraw);
    rotation.seal(g, ["B"]);
    assert.equal(rotation.formatDraw(g.finaleDraw), snapshot);
    const rows = g.finaleDraw.pairs;
    const signatures = rows.map(r => r.relics[0]);
    for (const [i, pair] of rows.entries()) {
        assert.equal(pair.stage, i ? 2 : 1);
        assert.equal(pair.twin, units[pair.leader].pairUid);
        assert.equal(rotation.powers(pair).length, 6);
        assert.ok(pair.relics.slice(1).every(r => !signatures.includes(r)));
    }
    assert.ok(rows[1].relics.every(r => !rows[2].relics.includes(r)));
    assert.equal(rotation.formatDraw(rotation.parseDraw(run(seed), snapshot)), snapshot);
    assert.equal(rotation.formatDraw(rotation.parseDraw(g, preview)), snapshot);
}
assert.equal(orders.size, 1716);
const g = run(888);
for (const bad of [leaders[0], leaders[5], units[leaders[6]].pairUid]) {
    assert.equal(rotation.reserve(g, [leaders[5], bad, leaders[7]]), false);
}
rotation.reserve(g);
rotation.seal(g, ["A"]);
const tag = "2|BR1=BR003;,,|G1=1#0" + rotation.bookmarkTag(g);
const saved = rotation.formatDraw(g.finaleDraw);
const pair = g.finaleDraw.pairs[1];
assert.equal(rotation.formatDraw(rotation.readBookmarkDraw(run(1), tag, "stale")), saved);
assert.equal(rotation.readBookmarkDraw(run(1), "0|0=0:item_foo", saved), undefined);
assert.equal(rotation.readBookmarkDraw(run(1), tag + "|BD1=;", ""), false);
assert.equal(rotation.readBookmarkDraw(run(1), tag.replace(defeated[0], pair.leader), ""), false);
assert.equal(rotation.parseDraw(run(1), saved.replace(pair.relics[1], pair.relics[0])), undefined);
const conflict = run(1);
conflict.usedActBossUids.push(pair.leader);
assert.equal(rotation.parseDraw(conflict, saved), undefined);
const attempt = g.bossAttempt = { sequence: 1, stage: 1, pairs: g.finaleDraw.pairs, bodies: [] };
const corpse = { IsNull: () => false, IsAlive: () => false, IsReincarnating: () => false };
for (const p of attempt.pairs) {
    attempt.stage = p.stage;
    for (const uid of [p.leader, p.twin]) {
        const body = { unit: corpse, uid, pair: p, defeated: false };
        attempt.bodies.push(body);
        assert.equal(rotation.complete(g), false);
        body.defeated = true;
        const complete = uid === p.twin && p !== attempt.pairs[1];
        assert.equal(rotation.complete(g), complete);
        body.unit = { ...corpse, IsReincarnating: () => true };
        assert.equal(rotation.complete(g), false);
        body.unit = corpse;
    }
}
attempt.failed = true;
assert.equal(rotation.complete(g), false);
attempt.failed = false;
g.combatMountSeq++;
assert.equal(rotation.complete(g), false);
console.log("PASS 25,000 draws, all 1,716 orders, stage handoff, retry and bookmark compatibility");

global.math = Math;
const baker = load("enemy_stat_baker");
for (const [r, tank, twin, armor] of [[6, 460, 345, 17], [13, 4820, 3615, 46], [20, 31200, 23400, 64],
    [27, 59600, 44700, 81], [34, 51200, 35000, 83]]) {
    for (const [role, hp] of [["TANK", tank], ["ASSASSIN", twin]]) {
        const level = rounds[r].commanderLevel;
        const stats = n => baker.bossTargets(r, role, n);
        assert.equal(stats(level).maxHp, hp);
        assert.equal(stats(level).armor, armor);
        assert.deepEqual(stats(level + 5), stats(level + 6));
        assert.deepEqual(stats(level - 5), stats(level - 6));
        for (let n = 2; n <= 30; n++) {
            const result = stats(n);
            assert.ok(result.dmgMin > 0 && result.dmgMax >= result.dmgMin);
            assert.ok(result.maxHp >= stats(n - 1).maxHp);
        }
    }
}
assert.equal(baker.bossTargets(13, "TANK", 17).maxHp, 5109.2);
console.log("PASS five rounds, both roles, level clamps and corrected HP floors");

mod.economy_ledger = { recordReceipt: g => g.receipts++ };
mod.expedition = { snapshot() {}, settle() {} };
global.GameRules = { SendCustomMessage() {} };
global.EmitGlobalSound = () => {};
const ledger = load("reward_settlement");
const earned = { usedActBossUids: [], receipts: 0, awards: 0, aegis: { gameOver: false, settle() {} },
    journal: { receipt: "" }, deployment: ledger.createDeploymentLedger(),
    armory: { AwardBossRelics(rows) { earned.awards += rows.length; return ""; } } };
for (const [i, round] of [6, 13, 20, 27].entries()) {
    earned.round = round;
    earned.selectedDoor = { roomTag: "ACT_BOSS", bossUid: leaders[i] };
    ledger.recordDeployment(earned);
    earned.selectedDoor.bossUid = leaders[i + 1];
    ledger.settleDeployment(earned, true);
    ledger.recordDeployment(earned);
    ledger.settleDeployment(earned, true);
    assert.equal(earned.deployment.pendingAbilityRound, 0);
    assert.equal(earned.awards, i + 1);
    assert.equal(earned.receipts, i + 1);
    assert.equal(earned.usedActBossUids[i], leaders[i]);
}
earned.round = 34;
earned.selectedDoor = undefined;
ledger.recordDeployment(earned);
ledger.settleDeployment(earned, true, 0, true);
assert.equal(earned.awards, 4);
assert.equal(earned.receipts, 5);
assert.equal(earned.deployment.pendingAbilityRound, 34);
console.log("PASS Act owner snapshot, exactly-once grants, replay and final hand without a fifth relic");

// Exercise Amon's actual valuation and freeze boundary against authored weights.
const cfg=director.bossStats;
const {base,growth}=cfg;
mod.hero_birth_generated={HERO_NATURAL_ATTRIBUTES:{
    low:[base.str-1,base.agi,base.int,growth.str,growth.agi,growth.int],
}};
global.pairs=Object.entries;
const {bossBuildValue}=load("boss_valuation");
const {computeCommanderValuation}=load("valuation_math");
const flow=fs.readFileSync(path.join(root,"src/vscripts/game/combat_round_flow.ts"),"utf8");
const ctxFn=flow.slice(flow.indexOf("export function BuildOmgValuationContext("),flow.indexOf("export function ResetCombatTelemetryWindow("));
const buildContext=new Function("Catalog","BALANCE","AmonDir","bossBuildValue",
    ts.transpile(ctxFn.replace("export ",""),{target:ts.ScriptTarget.ES2020})+"\nreturn BuildOmgValuationContext")(
    {isActBossRound:r=>[6,13,20,27].includes(r),MAX_ROUNDS:34},mod.balance_generated.BALANCE,
    {computeOmgKitSynergyPriorBonus:()=>0},bossBuildValue);
let valuations=0,reserveChecks=0;
const forge={str:0,hp:0,goldGained:600,xpGained:1000};
const hero={FindModifierByName:()=>undefined,FindAbilityByName:()=>undefined,
    GetMaxHealth:()=>assert.fail("live HP"),GetStrength:()=>assert.fail("live STR"),GetAgility:()=>assert.fail("live AGI")};
const game={round:34,bossAttempt:{level:28},IsCommanderReady:()=>true,commanderHero:hero,selectedCommanderHero:"low",
    armory:{GetActiveValueBreakdown:()=>{valuations++;return {gear:22000,offensiveGear:10000,blessings:1200,relics:1860}},
        ComputeTopWarChestItemsGold:()=>{reserveChecks++;return 60000;}},
    bodyForge:{learnedStats:{str:0,agi:0,int:0},GetCommanderEffectiveStats:()=>forge,GetCommanderTotalItemPotencyPct:()=>25},
    omg:{PopulateOmgPriorSlotSummaries:()=>[]},amonDirector:{GetEmpiricalDelta:()=>4}};
const original=buildContext(game,true);
const first=computeCommanderValuation(34,original);
assert.equal(original.unassignedActiveItemsGold,25060);
assert.equal(original.boss.levelGap,28-rounds[34].commanderLevel);
assert.equal(original.boss.statValue,-cfg.weight.str/cfg.normalizer.str);
assert.equal(original.boss.forge,0);
assert.equal(original.warChestFlexGold,0);
assert.equal(first.potencyInteraction,director.itemPotencyValuationWeight*10000*0.25);
assert.equal(reserveChecks,0);
forge.hp=cfg.normalizer.hp;
game.bodyForge.learnedStats.agi=1;
assert.equal(buildContext(game,true),original);
assert.equal(buildContext(game,false).boss,undefined);
assert.equal(buildContext(game,false).warChestFlexGold,60000*director.warChestFlexWeight);
assert.equal(reserveChecks,1);assert.equal(valuations,1);
game.bossAttempt={level:30};
const revised=buildContext(game,true);
assert.equal(revised.boss.statValue-original.boss.statValue,cfg.weight.hp+cfg.weight.agi/cfg.normalizer.agi);
assert.equal(revised.boss.levelGap,0);
forge.hp=1e6;
game.bossAttempt={level:30};
const capped=buildContext(game,true);
assert.equal(capped.boss.statValue,director.priorValuationCurve[34]*cfg.capRatio);
assert.ok(computeCommanderValuation(34,capped).evaluatedV>first.evaluatedV);
assert.equal(reserveChecks,1);
console.log("PASS permanent stats, effective Forge rolls, equipped assets, negative baseline, reserve isolation, Amon freeze and cap");
