// node tests/test_relic_pillars.cjs
// Test placement and click geometry with synthetic bounds only.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
function section(file, first, last) {
    const source = fs.readFileSync("addons/outworld_tavern/src/" + file, "utf8");
    const start = source.indexOf(first);
    const end = source.indexOf(last, start);
    assert.ok(start >= 0 && end > start);
    return source.slice(start, end);
}
const code = section("vscripts/core/arena_props.ts", "public SyncRelicPillars(", "public GetCommanderStandbyPos(");
const models = {};
const owned = {BR001:1, BR002:2, BR003:3};
for (const uid in owned) models[uid] = {model:uid, scale:1, yaw:-90, height:0, skin:0, materialGroup:"", animation:""};
const live = new Set();
const removed = [];
const warnings = [];
const Arena = new Function("RELIC_MODELS","math","Vector","tostring","pcall","Warning","safeRemoveEntity",
    ts.transpile("class Arena { " + code + " }", {target:ts.ScriptTarget.ES2020}) + "\nreturn Arena;")(
    models,Math,(x,y,z)=>({x,y,z}),String,
    f=>{try { return [true,f()]; } catch(e) { return [false,e]; }},
    message=>warnings.push(message), prop=>{ live.delete(prop); removed.push(prop); });
const arena = new Arena();
const anchors = [[0,-60,144],[-285,-430,144],[285,-430,144]];
arena.GetPillarPos = i => ({x:anchors[i][0],y:anchors[i][1],z:272});
arena.spawnPropNonSolid = model => {
    const prop = {model, IsNull:()=>false, GetBoundingMins:()=>({x:-90,y:-90,z:-10}),
        GetBoundingMaxs:()=>({x:90,y:90,z:100}), SetAbsOrigin(v){this.origin=v;},
        SetModelScale(x){this.scale=x;}, SetMaterialGroup(name){if (name==="fail") throw Error("missing group");}};
    live.add(prop);
    return prop;
};
const row = {left:1,right:2,rear:3};
const sync = () => arena.SyncRelicPillars(row,owned);
sync();
assert.equal(live.size,3);
const first = arena.displays.BR001.prop;
assert.equal(first.origin.x,-285);
assert.ok(first.scale*Math.sqrt(90**2+90**2)<=113+1e-10);
assert.equal(first.origin.z - first.scale*10,272);
row.left=2;
row.right=1;
sync();
assert.equal(arena.displays.BR001.prop,first);
assert.equal(first.origin.x,285);
assert.equal(removed.length,0);
models.BR003.materialGroup="fail";
assert.equal(Object.keys(sync()).length,2);
assert.equal(warnings.length,1);
assert.equal(live.size,2);
row.rear=0;
row.left=0;
models.BR001.height=175;
const bounds=sync();
assert.equal(bounds[2].bottom,175);
assert.equal(live.size,1);
row.right=0;
sync();
assert.equal(live.size,0);

const click = section("panorama/tavern/court_spatial.ts", "function clickPillar(", "export function worldOverlayActive(");
let selected = -1;
const state = {arenaOriginX:0,arenaOriginY:0,arenaOriginZ:128,relics:{bounds:{0:{radius:10,bottom:175,top:200}}}};
const hit = new Function("PILLAR_LOCAL_XYZ","worldOverlayActive","S","Game","isCursorOverHudChrome",
    "isPrepLike","P","isPointInsideVisiblePanel","GameUI","inspectPillar",
    ts.transpile(click, {target:ts.ScriptTarget.ES2020})+"\nreturn clickPillar;")(
    [anchors[0]], ()=>true, state, {IsShopOpen:()=>false}, ()=>false, ()=>true, {}, ()=>false,
    { GetCameraPosition:()=>[0,-2060,1272], GetScreenWorldPosition:c=>[0,c[0]-2060,272] },
    i=>{selected=i;return true;});
assert.ok(hit([2000,0]));
assert.equal(selected,0);
assert.ok(!hit([2200,0])); // passes the pillar axis in the gap below the floating model
assert.ok(hit([2450,0]));
state.armoryVaultOpen=true;
assert.ok(!hit([2000,0]));
console.log("Pillar fit, swap reuse, isolated failure, teardown, floating gap and HUD guard passed.");
