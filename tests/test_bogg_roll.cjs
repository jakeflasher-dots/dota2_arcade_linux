// node tests/test_bogg_roll.cjs
// Run the actual server visual against inert entities. No client, map or binary assets.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const path = "addons/outworld_tavern/";
const read = file => fs.readFileSync(path + file, "utf8");
const vals = JSON.parse(read("data/balance/ability_overhauls.json")).overhauls.find(r => r.id === "bex_bogg_clone_summon").vals;
const radius = vals.roll_radius;
const ratio = vals.roll_tumble_ratio;
const tilt = vals.roll_start_tilt;
const deg = a => a * 180 / Math.PI;
const rad = a => a * Math.PI / 180;
const near = (a,b) => assert.ok(Math.abs(a-b) < 1e-6, a + " != " + b);
const xyz = (x=0,y=0,z=128) => ({x,y,z});
const travel = (visual,p) => visual.move(p.x,p.y,p.z);
const state = {boggRoll:{},noDrawMask:{}};
const props = [], warnings = [], hidden = [];
let failure="", server=true;
const imports = {
    unit_state_soa:{UnitStateSoA:state, uEntIdx:u=>u.IsNull()?-1:u.idx},
    unit_dresser:{syncUnitVisibility:(u,hide)=>hidden.push([u.idx,hide])},
    ot_overhaul_common:{
        spawnVisualProp(name,model,origin,scale,clip) {
            assert.equal(name,"npc_ot_bex_bogg_shuggoth");
            assert.equal(model,"summon");
            assert.equal(clip,"idle_2D_new");
            if (failure==="missing") return;
            const prop={
                origin, scale, poses:[], angles:[], shifts:0, disposed:0,
                IsNull(){return this.lost||!!this.disposed;},
                SequenceDuration:seq=>seq===clip && failure!=="rig" ? 8 : 0,
                GetSequence(){return failure==="rig" ? "" : this.sequence;},
                ResetSequence(s){this.sequence=s;},
                SetAbsOrigin(pos){this.origin=pos;this.shifts++;},
                SetAbsAngles(...angles){if (failure==="angles") throw Error("angles");this.angles.push(angles);},
                SetPoseParameter(key,v){this.poses.push([key,v]);},
            };
            props.push(prop);
            return prop;
        },
        safeRemoveOverhaulUnit(prop){if(prop && !prop.lost) assert.equal(++prop.disposed,1);}
    }
};
function load(name) {
    const source=read("src/vscripts/core/"+name+".ts");
    const js=ts.transpile(source,{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS});
    const exports={};
    new Function("exports","require","IsServer","math","pcall","Vector","Warning","tostring",js)(
        exports,s=>imports[s.split("/").pop()],()=>server,Object.assign(Object.create(Math),{deg,rad,pi:Math.PI}),
        fn=>{try{return [true,fn()]}catch(e){return [false,e]}},xyz,m=>warnings.push(m),String);
    return exports;
}
imports.nodraw_lease=load("nodraw_lease");
const {mountBoggRoll:mount}=load("bogg_roll");
function unit(idx,yaw=0,scale=1) {
    return {
        idx,yaw,scale,alpha:255,reads:0,headReads:0,
        IsNull(){return !!this.dead;},IsAlive(){return !this.killed;},
        IsInvisible(){return !!this.invisible;},IsOutOfGame(){return !!this.out;},
        GetModelName(){return this.model ?? "summon";},
        GetAbsOrigin(){this.reads++;return xyz();},
        GetModelScale(){return this.scale;},
        GetForwardVector(){this.headReads++;return xyz(Math.cos(rad(this.yaw)),Math.sin(rad(this.yaw)),0);},
        GetRenderAlpha(){return this.alpha;},
        SetRenderMode(v){this.mode=v;},
        SetRenderAlpha(v){if(failure==="opacity"&&v===0) throw Error("opacity");this.alpha=v;},
    };
}
const stage=unit(4);
server=false;
assert.equal(mount(stage,radius,ratio,tilt),undefined);
server=true;
assert.equal(mount(stage,0,ratio,tilt),undefined);
assert.equal(props.length,0);
for(failure of ["rig","angles","missing","opacity"]){
    assert.equal(mount(stage,radius,ratio,tilt),undefined);
    assert.equal(state.boggRoll[4],undefined);
    assert.equal(stage.alpha,255);
}
assert.equal(warnings.length,1);
assert.ok(props.every(p=>p.disposed===1));
failure="";
// At either vertical pole, the same pose has many Euler descriptions.
// Check every emitted angle, including those just before and after the pole.
for (const yaw of [0,90,-90,180,43,-139]) {
    const u=unit(11,yaw);
    const r=mount(u,radius,ratio,0);
    assert.equal(u.alpha,0);
    const p=r.prop;
    assert.equal(p.sequence,"idle_2D_new");
    assert.deepEqual(p.origin,xyz(0,0,128+radius));
    for (let i=1;i<=360;i++) {
        const d=rad(i*5)*radius;
        const pos=xyz(d*Math.cos(rad(yaw)),d*Math.sin(rad(yaw)));
        travel(r,pos);
        const [pitch,heading,tumble]=p.angles.at(-1);
        near(pitch,i*5);near(heading,yaw);near(tumble,i*5*ratio);
        u.yaw+=43; // A mirrored spell can change facing while the sphere is still.
        travel(r,pos);
        assert.equal(p.shifts,i);
        assert.equal(p.angles.length,i+1);
    }
    assert.equal(u.headReads,1);
    assert.equal(u.reads,1);
    r.release();r.release();
    assert.equal(p.disposed,1);
    assert.equal(u.alpha,255);
}
// Traverse two pitches plus the original seam, then keep going. No
// host clip is needed to exercise the independently integrated rotation.
const calibrated=mount(unit(13),radius,ratio,tilt);
for(let f=1;f<=480;f++) {
    const turn=f*730/239;
    travel(calibrated,xyz(radius*rad(turn),0));
    const [pitch,yaw,tumble]=calibrated.prop.angles.at(-1);
    near(pitch,turn-tilt);near(yaw,0);near(tumble,turn*ratio);
}
calibrated.release();
const a=unit(5),b=unit(6,0,2);
state.noDrawMask[6]=1;
const first=mount(a,radius,0,0),second=mount(b,radius,ratio,0);
assert.deepEqual(hidden.at(-1),[6,true]);
travel(first,xyz(radius*Math.PI/2,0));
near(first.prop.angles.at(-1)[0],90);
near(first.prop.angles.at(-1)[2],0);
travel(second,xyz(radius*Math.PI/2,0));
near(second.prop.angles.at(-1)[0],45);
near(second.prop.origin.z,128+2*radius);
travel(first,xyz(radius*Math.PI/2,0,200));
assert.equal(first.prop.angles.length,2);
assert.equal(first.prop.origin.z,200+radius);
travel(first,xyz(10880,0));
assert.equal(first.prop.angles.length,2);
travel(first,xyz(10880-radius*Math.PI/2,0));
near(first.prop.angles.at(-1)[0],0);
first.bite(true);first.bite(true);first.shriek(true);first.bite(false);first.shriek(false);
assert.deepEqual(first.prop.poses.slice(2),[["biting",1],["shriek",1],["biting",0],["shriek",0]]);
assert.equal(second.prop.poses.length,2);
// A Hex shows the native replacement. A second hide lease outlives Hex.
b.model="hex";second.syncAppearance();
assert.equal(second.nativeAppearance,true);
assert.equal(b.alpha,255);
const before=second.prop.angles.length;
travel(second,xyz(0,100));
b.model="summon";second.syncAppearance();
assert.equal(second.nativeAppearance,false);
assert.equal(b.alpha,0);
assert.deepEqual(hidden.at(-1),[6,true]);
assert.equal(second.prop.angles.length,before);
assert.equal(second.prop.origin.y,100);
first.prop.lost=true;
travel(first,xyz());
assert.equal(a.alpha,255);
assert.equal(state.boggRoll[5],undefined);
assert.equal(b.alpha,0);
const third=mount(unit(6),radius,ratio,0);
second.release();
assert.equal(state.boggRoll[6],third);
assert.equal(b.alpha,255);
assert.equal(third.body.alpha,0);
// A turning path traversed backwards should undo every rotation in order.
let x=0,y=0;
const route=[xyz()];
for(let i=0;i<100;i++){
    const heading=rad(i*33+5);
    x+=Math.cos(heading)*42;y+=Math.sin(heading)*42;
    const pos=xyz(x,y);
    route.push(pos); travel(third,pos);
}
for (const p of route.reverse()) travel(third,p);
for (const angle of third.prop.angles.at(-1)) near(Math.cos(rad(angle)),1);
third.body.dead=true;
third.release();
assert.equal(state.boggRoll[6],undefined);
assert.equal(third.prop.disposed,1);
console.log("Bogg passed continuous multi-axis roll, poles, reversal, scale, idle aim, jumps, two summons, pose changes and safe visual fallback.");

// Feed the real movement and state callbacks directly. Position and aim
// reads on the NPC must stay at the one initial sample even in practice.
const bex=read("src/vscripts/units/abilities/ot_overhaul_bex.ts");
const start=bex.indexOf("        OnUnitMoved(event: ModifierUnitEvent)");
const end=bex.indexOf("        GetModifierIncomingDamageConstant(",start);
assert.ok(start>0&&end>start);
const js=ts.transpile("class Status{"+bex.slice(start,end)+"}",{target:ts.ScriptTarget.ES2020});
const functions={ON_UNIT_MOVED:"move",ON_STATE_CHANGED:"state"};
const getClass=isServer=>new Function("BEX","Tw","ModifierFunction",js+"\nreturn Status")({},{IS_SRV:isServer},functions);
const Server=getClass(true), Client=getClass(false);
assert.ok(!new Client().DeclareFunctions().includes("move"));
function status(id) {
    const actor=unit(id);
    return Object.assign(new Server(),{trackedClone:actor,roll:mount(actor,radius,ratio,tilt)});
}
const good=status(103),bad=status(207);
assert.ok(good.DeclareFunctions().includes("move"));
assert.ok(good.DeclareFunctions().includes("state"));
const dispatch=(u,v)=>[good,bad].forEach(m=>m.OnUnitMoved({unit:u,new_pos:v}));
for(let i=1;i<=9;i++) {
    dispatch(good.trackedClone,xyz(14*i,0));
    dispatch(bad.trackedClone,xyz(0,-14*i));
}
assert.equal(good.roll.prop.origin.x,126);
assert.equal(bad.roll.prop.origin.y,-126);
dispatch(unit(103),xyz(500,500));
dispatch(bad.trackedClone,undefined);
for(const m of [good,bad]) {
    const u=m.trackedClone;
    assert.equal(m.roll.prop.shifts,9);
    assert.equal(u.reads,1);assert.equal(u.headReads,1);
    for(const key of ["invisible","out"]) {
        u[key]=true;m.OnStateChanged({unit:u});
        assert.equal(u.alpha,255);assert.ok(m.roll.nativeAppearance);
        u[key]=false;m.OnStateChanged({unit:u});
        assert.equal(u.alpha,0);assert.ok(!m.roll.nativeAppearance);
    }
    u.alpha=255;m.OnStateChanged({unit:u});
    assert.equal(u.alpha,0);
    u.killed=true;
    m.roll.release();
    assert.equal(u.alpha,0); // No visible stock corpse after the rolling model is gone.
    m.OnUnitMoved({unit:u,new_pos:xyz()});
    assert.equal(m.roll.prop.disposed,1);
}
console.log("Bogg motion events passed both teams, ability aim, stale handles, hidden forms and death without position polling.");
