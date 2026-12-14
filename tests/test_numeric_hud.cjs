// node tests/test_numeric_hud.cjs after compiling Outworld Tavern.
// Run the bundled catalog bootstrap in separate JS contexts sharing only the
// game config. Exercise the actual HUD readers with those catalog objects.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const assert = require("node:assert/strict");
const addon = path.resolve(__dirname, "../addons/outworld_tavern");
const read = file => fs.readFileSync(path.join(addon, file), "utf8");
const panel = "content/panorama/";
const scripts = panel + "scripts/custom_game/";
const src = file => read("src/panorama/" + file + ".ts");
const panels = ["hud_omg_forge", "hud_tavern"];
const catalog = new vm.Script(read(scripts + "hud_catalogs.js"));
const modules = {};
function load(name, deps = {}) {
    const out = {};
    new Function("require", "exports", ts.transpile(src(name), {
        module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
    }))(k => deps[path.basename(k)] ?? modules[path.basename(k)], out);
    return out;
}
modules.catalog_revision_generated = load("generated/catalog_revision_generated");
for (const order of [panels, panels.slice().reverse()]) {
    const config = {__otCatalog:{revision:"previous",values:{}}};
    const GameUI = global.GameUI = {CustomUIConfig:()=>config};
    let prior;
    for (const name of order) {
        const layout = read(panel + "layout/custom_game/" + name + ".xml");
        const includes = [...layout.matchAll(/scripts\/custom_game\/(\w+)\.js/g)].map(m=>m[1]);
        assert.deepEqual(includes, ["hud_catalogs",name]);
        catalog.runInNewContext({GameUI});
        const data = load("shared/hud_catalog");
        assert.equal(data.ITEM_UI_MAP.item_ot_tw_dagon_5.base.damage, 150);
        assert.equal(data.ITEM_UI_MAP.item_ot_tw_dagon_5.base.charge_pct, 180);
        assert.equal(config.__otCatalog.revision, modules.catalog_revision_generated.HUD_CATALOG_REVISION);
        if (prior) assert.equal(data.ITEM_UI_MAP,prior.ITEM_UI_MAP);
        prior = data;
        modules.hud_catalog = data;
    }
}
const data = modules.hud_catalog;
const bytes = name => Buffer.byteLength(read(scripts + name + ".js"));
const active = bytes("hud_catalogs") + bytes(panels[0]) + bytes(panels[1]);
const total = active + bytes("hud_faction_select") + bytes("tooltip_ot_title_text");
assert(total < 1500000);
console.log("PASS HUD catalog sharing in both load orders and stale-data replacement,",active,"active bytes,",total,"total");
modules.balance_ui_generated = load("generated/balance_ui_generated");
const wire = modules.number_wire = load("shared/number_wire");
const shop = load("shared/shop_amounts");
const prices = Object.keys(data.ITEM_UI_MAP).map(k=>shop.purchasePrice(k)).filter(x=>x>0).sort((a,b)=>a-b);
assert.equal(prices.length,152);
assert.equal(wire.goldText(prices[0]),"2");
assert.equal(wire.goldText((prices[75]+prices[76])/2),"11");
assert.equal(wire.goldText(prices.at(-1)),"72");
assert.equal(wire.goldText(shop.purchasePrice("item_ot_tw_dagon_5")),"14");
assert.equal(shop.differenceText(12,11),"1");
assert.equal(shop.differenceText(14,12),"2");
const key = data.lookupItemPotencyKeySpec("item_ot_tw_dagon_5","damage",false);
assert.equal(data.evalItemPotencyValue(150,0.15,0,key),172.5);
assert.equal(data.lookupItemPotencyKeySpec("item_ot_tw_dagon_5","damage",true),undefined);
const raw = {id: 4, name:"~#~#123", nested:["~#0.225","~#-6.4","~#1e+14","~#2147483648","~#1e-14"]};
assert.deepEqual(wire.readNumbers(raw),{id:4,name:"~#123",nested:[0.225,-6.4,1e14,2147483648,1e-14]});
assert.equal(raw.nested[0],"~#0.225");
assert.equal(wire.parseStatNumber("0e-500"),0);
for (const bad of [""," 1","1 ","0xA",".","1e","1e+999","1e-999","NaN","Inf","0.225oops"]) {
    assert.equal(wire.parseStatNumber(bad),undefined);
    assert.throws(()=>wire.readNumbers("~#"+bad));
}
const source = src("tavern/dps_and_sandbox");
const parse = new Function("parseStatNumber",ts.transpile(source.slice(source.indexOf("function parseCombatSourcesCsv("),
    source.indexOf("function getRowCsvForMode(")),{target:ts.ScriptTarget.ES2020})+"\nreturn parseCombatSourcesCsv;")(wire.parseStatNumber);
assert.deepEqual(parse("small:0.024:0:0:1:a,big:0:1e+14:0:1e+14:i,bad:12x:2:0:1:a"),[
    {name:"small",phys:0.024,mag:0,pure:0,total:0.024,hits:1,kind:"a"},
    {name:"big",phys:0,mag:1e14,pure:0,total:1e14,hits:1e14,kind:"i"},
]);
assert.equal(wire.cleanFloat32(Math.fround(4.04)), 4.04);
assert.equal(wire.cleanFloat32(Math.fround(0.012)), 0.012);
assert.equal(wire.cleanFloat32(Math.fround(8.9999999)), 9);
assert.equal(wire.cleanFloat32(65536.0625), 65536.0625);
assert.equal(wire.cleanFloat32(1.000001), 1.000001);
assert.equal(wire.cleanFloat32(0.024), 0.024);
assert.equal(wire.cleanFloat32(0.225), 0.225);
assert.equal(wire.cleanFloat32(8.695652173913045), 8.695652173913045);
assert.equal(wire.cleanFloat32(16777217), 16777217);
assert.equal(wire.cleanEngineFloat32(2.8799998760223389), 2.88);
assert.equal(wire.cleanEngineFloat32(0.003600001335144043 * 100), 0.36);
assert.equal(wire.cleanEngineFloat32(Math.fround(21.120005)), 21.12);
assert.equal(wire.cleanEngineFloat32(Math.fround(0.62200004)), 0.622);
assert.equal(wire.cleanEngineFloat32(Math.fround(1.5550017)), 1.555);
assert.equal(wire.cleanEngineFloat32(65536.0625), 65536.0625);
console.log("PASS shop catalog, Dagon, exact gold, cleanFloat32/cleanEngineFloat32 and signed fractional, large and invalid combat text");
