// node tests/test_combat_snapshots.cjs
// Cast snapshots and post-fight HUD joins, using the authored TS with fake engine boundaries.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const ts=require("typescript");
function section(file,first,last,result,deps) {
    const source=fs.readFileSync("addons/outworld_tavern/src/"+file+".ts","utf8");
    const start=source.indexOf(first), end=source.indexOf(last,start);
    assert.ok(start>=0&&end>start,first);
    const js=ts.transpile(source.slice(start,end),{target:ts.ScriptTarget.ES2020,experimentalDecorators:true});
    return new Function(...Object.keys(deps),js+"\nreturn "+result)(...Object.values(deps));
}
const noop=()=>{};
let agi=100,reads=0,now=1,aim=[];
const caster={IsNull:()=>false,GetTeamNumber:()=>2,GetAbsOrigin:()=>({})};
const numbers={radius:650,duration:6,tick_interval:1,damage_per_tick:35,agi_scale:0.45,slow_pct:36,attack_slow:30,cdr_per_pulse:0.75};
const shave=[], hits=[];
const {Status,Spell}=section("vscripts/units/abilities/ot_overhaul_batch_e1","    interface DilationSnapshot",
    '    @registerModifier(MOD_FILE, "modifier_ot_oh_void_timezone_enemy")',
    "{Status:modifier_ot_oh_void_time_manip,Spell:ot_faceless_void_time_dilation}",{
    MOD_FILE:"",BaseAbility:class{},BaseModifier:class{},registerModifier:()=>noop,registerAbility:()=>noop,
    E1:{voidDilateLastCdrAt:{}},Tw:{IS_SRV:true,getItemEventHub:noop,scaleEnemyDebuffDur:(_,__,d)=>d},
    Oh:{getSafeHeroStats:()=>{reads++;return {agi};},isActiveCombatOrFreePractice:()=>true,createSpellParticle:noop,
        queryOverhaulEnemies:()=>aim,entIdxOf:()=>3,resolveTangibleAllyAnchor:u=>u,
        getOverhaulVal:(ab,_,k)=>ab.GetSpecialValueFor(k),
        dealOverhaulSpellDamage:(c,p,a,amt)=>hits.push([p.name,amt])},
    Int:{fxOwner:u=>u,shaveCooldowns:(_,seconds)=>shave.push(seconds)},GameRules:{GetGameTime:()=>now},
    ParticleManager:{SetParticleControl:noop,ReleaseParticleIndex:noop},Vector:noop,ParticleAttachment:{},DamageTypes:{},
});
let specials=0;
const spell=Object.assign(new Spell(),{IsNull:()=>false,GetCaster:()=>caster,GetSpecialValueFor:k=>{specials++;return numbers[k];}});
function enemy(name) {
    return {name,alive:true,timers:[],IsNull:()=>false,IsAlive(){return this.alive;},
        AddNewModifier(c,a,key,params) {
            assert.equal(key,"modifier_ot_oh_void_time_manip");
            if(this.mod) { this.mod.OnRefresh(params); return this.mod; }
            this.mod=Object.assign(new Status(),{
                IsNull:()=>false,GetParent:()=>this,GetAbility:()=>a,GetCaster:()=>c,SetHasCustomTransmitterData:noop,
                SendBuffRefreshToClients:noop,StartIntervalThink:dt=>this.timers.push(dt),Destroy:()=>this.mod=undefined
            });
            this.mod.OnCreated(params);
            return this.mod;
        }};
}
const l=enemy("L"), r=enemy("R");
spell.OnSpellStart();
assert.equal(reads,0);
aim=[l,r];spell.OnSpellStart();
assert.equal(reads,1);
const cached=specials;
agi=300;numbers.damage_per_tick=55;
for(now=1;now<=2;now++) {
    l.mod.OnIntervalThink();r.mod.OnIntervalThink();
}
assert.deepEqual(hits.splice(0),[["L",80],["R",80],["L",80],["R",80]]);
assert.deepEqual(shave,[0.75,0.75]);
assert.equal(reads,1);assert.equal(specials,cached);
aim=[l];spell.OnSpellStart();
l.mod.OnIntervalThink();r.mod.OnIntervalThink();
assert.equal(reads,2);
assert.deepEqual(hits.splice(0),[["L",190],["R",80]]);
assert.deepEqual(l.timers,[1]);assert.deepEqual(r.timers,[1]);
numbers.agi_scale=0;numbers.tick_interval=0.5;
spell.OnSpellStart();assert.equal(reads,2);assert.deepEqual(l.timers,[1,0.5]);
l.mod.OnIntervalThink();assert.deepEqual(hits.splice(0),[["L",55]]);
r.alive=false;r.mod.OnIntervalThink();assert.equal(r.mod,undefined);
console.log("Time Manipulation passed cast, recast, no-target, zero scaling, shared cooldown, independent target and interval checks.");

const report={
    round:27,boss_attempt:302,boss_loadouts:{1:{leader:"EB003",twin:"EB016",relics:{1:"BR003"}}},
    boss_gear:{EB003:{direct:5,attr:2},EB016:{direct:1,attr:0}},
};
const next={round:28,boss_attempt:304,boss_loadouts:{1:{leader:"EB004",twin:"EB017",relics:{1:"BR004"}}}};
const S={lastDpsRound:27,lastDpsBossAttempt:302,dpsMode:"taken",lastState:next,lastEncounterReport:report};
let active=false;
const {snapshot,changed,render}=section("panorama/tavern/native_hud","function dpsBossSnapshot(","function quoteChanged(",
    "{snapshot:dpsBossSnapshot,changed:dpsSnapshotChanged,render:aggregateRelicText}",{
        S,isCombatActive:()=>active,vals:v=>Object.values(v??{}),BOSS_RELIC_BY_ITEM:{stomp:{relicUid:"BR003",itemName:"stomp"}},
        renderItemTooltipText:(_,name,d,a)=>name+" @"+d+"/"+a});
const session={aggregate:true,bossBase:{},abilityName:"stomp"};
const sync=()=>Object.assign(session,{gear:snapshot()?.boss_gear,loadouts:snapshot()?.boss_loadouts});
assert.equal(snapshot(),report);
assert.ok(changed(session));sync();assert.ok(!changed(session));
assert.equal(render(session,""),"<b>EB003 首领</b><br>stomp @5/2<br><br><b>EB016 副首领</b><br>stomp @1/0");
active=true;assert.ok(changed(session));assert.equal(snapshot(),undefined);
S.lastState={...report,boss_attempt:303};assert.equal(snapshot(),undefined);
S.lastDpsBossAttempt=303;sync();assert.equal(render(session,"").includes("EB016"),true);
S.lastState.boss_loadouts=undefined;
assert.ok(changed(session));sync();assert.equal(render(session,""),"");
S.lastState.boss_loadouts=report.boss_loadouts;
S.lastState.boss_gear={EB003:report.boss_gear.EB003,EB016:report.boss_gear.EB003};
assert.ok(changed(session));sync();assert.equal(render(session,""),"<b>EB003 首领、EB016 副首领</b><br>stomp @5/2");
active=false;assert.equal(snapshot(),undefined);
S.lastDpsBossAttempt=302;S.dpsMode="dealt";assert.equal(snapshot(),undefined);
S.dpsMode="taken";S.lastDpsBossAttempt=0;assert.equal(snapshot(),undefined);
console.log("DPS relic tooltips passed settlement, late shards, same-round retry, next-round draw, practice, wearer grouping and mode changes.");
