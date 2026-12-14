// node tests/test_savant_glow.cjs
// Exercise both sides of the M02 shard using mock modifiers and native UI.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
function section(file, first, last) {
    const source = fs.readFileSync("addons/outworld_tavern/src/" + file, "utf8");
    const start = source.indexOf(first);
    const end = source.indexOf(last, start);
    assert.ok(start >= 0 && end > start);
    return ts.transpile(source.slice(start, end).replace(/^export /gm, ""), {target:ts.ScriptTarget.ES2020});
}
const hud = section("panorama/tavern/native_hud.ts", "type SavantContainerPanel", "let cachedQueryAbilitiesBar");
const server = section("vscripts/modifiers/ot_mutator_status_modifiers.ts",
    "export class modifier_ot_mutator_o02_savant", "@registerModifier(MOD_FILE)");
const bank = {};
const game = {OutworldTavern:{}};
let latest;
let commander = 100;
let selected = commander;
let alive = true;
let scans = 0;
const names = {11:"fire",12:"ice",13:"fire"};
const buttons = [11,12].map(index => ({
    IsValid: () => true,
    __otSavantCont: {IsValid: () => true, visible: false, style:{}, loads:0, BLoadLayoutSnippet(){this.loads++}},
    __otAbilImg: {IsValid: () => true, contextEntityIndex:index},
}));
const ready = () => buttons.map(b => b.__otSavantCont.visible);
const S = {
    cachedNativeAbilitiesBar:{IsValid:()=>true, GetChildCount:()=>buttons.length, GetChild:i=>buttons[i]},
    lastOmgTopData:{slots:{Q:{ability_name:"fire", is_mutated:1, unlocked:1, mutator_id:"M02"},
        W:{ability_name:"ice", is_mutated:1, unlocked:1, variant_id:"ice:M02"}}},
};
function boot() {
    return new Function("S", "findDotaHudRoot", "getLocalCommanderEntIndex", "Players", "Entities", "Abilities",
        hud + "\nreturn {onSavantBank, syncNativeHudSavantGlow}")(
        S, ()=>null, ()=>commander, {GetLocalPlayerPortraitUnit:()=>selected},
        {IsAlive:()=>alive, IsValidEntity:()=>true}, {GetAbilityName:id=>names[id]});
}
let view = boot();
const owner = {entindex:()=>100, IsNull:()=>false, IsAlive:()=>alive, FindAllModifiersByName() {
    scans++;
    return Object.values(bank);
}};
game.OutworldTavern.commanderHero = owner;
const status = new Function("OtBoundMutatorStatus","IsServer","GameRules","CustomNetTables",
    server + "\nreturn modifier_ot_mutator_o02_savant;")(class { OnDestroy(){ this.released = true; } }, ()=>true, game, {
    SetTableValue(table,key,payload) {
        assert.equal(table, "ot_omg");
        assert.equal(key, "savant");
        latest = payload;
        view.onSavantBank(payload);
    },
});
function prime(key,id) {
    const mod = Object.assign(new status(), {
        GetParent:()=>owner, IsNull:()=>false, GetStackCount(){return this.stack}, stack:1,
        GetName:()=>"modifier_ot_mutator_o02_savant",
        GetAbility:()=>({IsNull:()=>false, GetAbilityName:()=>names[id], entindex:()=>id}),
    });
    bank[key] = mod;
    mod.OnStackCountChanged(0);
    return mod;
}
const a = prime("Q",11);
assert.deepEqual(ready(), [true,false]);
const b = prime("W",12);
assert.deepEqual(ready(), [true,true]);
a.stack=2;
a.OnStackCountChanged(1);
assert.deepEqual(ready(), [false,true]);
a.stack=4;
a.OnStackCountChanged(2);
assert.equal(scans,3);
buttons[0].__otAbilImg.contextEntityIndex = 13;
const replacement=prime("Q",13);
a.OnDestroy(); // old instance destroyed after its replacement was bound
assert.equal(a.released, true);
assert.deepEqual(ready(), [true,true]);
selected=101;
view.syncNativeHudSavantGlow(null,commander,selected);
assert.deepEqual(ready(), [false,false]);
selected=commander;
view=boot();
view.onSavantBank(latest);
assert.deepEqual(ready(), [true,true]);
b.OnDestroy();
assert.deepEqual(ready(), [true,false]);
alive=false;
replacement.OnDestroy();
assert.deepEqual(ready(), [false,false]);
assert.deepEqual(latest.ready,{});
assert.ok(buttons.every(b=>b.__otSavantCont.loads===1));
console.log("M02 glow passed stack, multiple bank, replacement, selection, reload and death cases.");
