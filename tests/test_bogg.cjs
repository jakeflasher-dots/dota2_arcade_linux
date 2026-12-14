// node tests/test_bogg.cjs [prior-iaus-core.ts]
// Isolate the source methods with synthetic spatial caches, cast orders and a fake clock.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const read = path => fs.readFileSync("addons/outworld_tavern/src/vscripts/" + path + ".ts", "utf8");
const ai = read("units/ai/iaus_core");
const items = read("items/ot_timewarped_common");
const common = read("units/abilities/ot_overhaul_common");
const bex = read("units/abilities/ot_overhaul_bex");
function slice(source, first, last) {
    const start = source.indexOf(first);
    const end = source.indexOf(last, start);
    assert.ok(start >= 0 && end > start, first);
    return source.slice(start, end).replace(/^export /gm, "");
}
function load(source, value, deps) {
    const js = ts.transpile(source, {target:ts.ScriptTarget.ES2020});
    return new Function(...Object.keys(deps), js + "\nreturn " + value)(...Object.values(deps));
}
const Vector = (x,y,z=128) => ({x,y,z});
const center = Vector(0,0);
let now = 100;
const GameRules = {GetGameTime:()=>now};
const DotaTeam = {GOODGUYS:2,BADGUYS:3};
const flags = {}, UnitFlag = {DEFEATED:1,BANISHED:2};
const S = {unitAiTickSeq:5, goodCacheWarmTick:5, badCacheWarmTick:5, lastTickNow:now};
const cell = x => Math.max(0, Math.min(255, Math.floor((x + 16384) / 128)));
const units = [];
const cache = {gridHead:[],gridNext:[],ent:units,entIdx:[],isOther:[],hull:[],x:[],y:[]};
function reset() {
    cache.gridHead=[];
    units.length=0;
    Object.assign(cache,{count:0,maxHull:0,minRow:256,minCol:256,maxRow:0,maxCol:0});
}
function insert(x,y,hull=0, bits=0, live=Vector(x,y)) {
    const i=units.length, id=i+1;
    const c=cell(x),r=cell(y),key=r*256+c;
    cache.minRow=Math.min(r,cache.minRow);cache.minCol=Math.min(c,cache.minCol);
    cache.maxRow=Math.max(r,cache.maxRow);cache.maxCol=Math.max(c,cache.maxCol);
    cache.gridNext[i]=cache.gridHead[key]??-1;cache.gridHead[key]=i;
    cache.entIdx[i]=id;cache.isOther[i]=!!(bits&4);cache.maxHull=Math.max(hull,cache.maxHull);
    cache.hull[i]=hull;cache.x[i]=x;cache.y[i]=y;flags[id]=bits;
    const unit={id,entindex:()=>id,IsNull:()=>!!(bits&8),IsAlive:()=>!(bits&16),
        IsInvulnerable:()=>!!(bits&32),IsOutOfGame:()=>!!(bits&64),IsMagicImmune:()=>!!(bits&128),
        GetAbsOrigin:()=>live};
    units.push(unit);cache.count=units.length;
    return unit;
}
const gridDeps={S,goodTeamCache:cache,badTeamCache:cache,UnitFlag,DotaTeam,K:{SPATIAL_HASH_DIM:256},GameRules,
    IsServer:()=>true,toSpatialGridCell:cell,mathMin:Math.min,mathMax:Math.max,hasUnitFlag:(id,mask)=>!!(flags[id]&mask)};
const grid = source => slice(source,"export function queryEnemiesInRadiusFromSpatialCache(", "/**\n * Queries alive non-`isOther` allies");
const old = load(grid(process.argv[2] ? fs.readFileSync(process.argv[2],"utf8") : ai),
    "queryEnemiesInRadiusFromSpatialCache",gridDeps);
const fresh = load(grid(ai),"{queryEnemyPulseFromSpatialCache,queryEnemiesInRadiusFromSpatialCache}",gridDeps);
let queries=0;
const C={iausChecked:true,iaus:{queryEnemiesInRadiusFromSpatialCache:old,queryEnemyPulseFromSpatialCache(...args) {
    queries++;
    return fresh.queryEnemyPulseFromSpatialCache(...args);
}}};
const engineCalls=[];
const Tw=load(slice(items,"function spatialQueries(", "export function ivAllowZero("),
    "{queryEnemyPulseFromGrid,queryEnemiesSpatialOrFind}",{C,IS_SRV:true,UnitTargetFlags:{NONE:0,MAGIC_IMMUNE_ENEMIES:1},
    FindOrder:{ANY:0},UnitTargetTeam:{ENEMY:2},UnitTargetType:{HERO:1,BASIC:2},
    FindUnitsInRadius(team,pos,caster,radius,targets,type,flags) {
        engineCalls.push([radius,flags]);
        return units.filter(u=>Math.abs(u.GetAbsOrigin().x)<=radius && (flags||!u.IsMagicImmune())).reverse();
    }});
Object.assign(Tw,{IS_SRV:true,TwUnitFlag:UnitFlag,itemRoundEpoch:()=>epoch,allowImpactFx:()=>false,getItemEventHub:()=>undefined});
const vectors={};
const Oh=load(slice(common,"export function consumeVectorTargetPosition(", "@registerModifier(OH_MOD_FILE)"),
    "{queryOverhaulEnemyPulse,queryOverhaulEnemies,pickClosestEnemy,consumeVectorTargetPosition,recordVectorTargetPosition}",
    {Tw,Vector,UnitTargetFlags:{NONE:0,MAGIC_IMMUNE_ENEMIES:1},FindOrder:{ANY:0},S:{enemyScratch:[],vecTargetByAbIdx:vectors},globalThis:{__otUnitStateSoA:{flags}},entIdxOf:u=>u.entindex(),GameRules});
const scratch={targets:[]};
function compare(pos,damage,chase,team=2) {
    const broad=Oh.queryOverhaulEnemies(team,pos,chase,false);
    const nearest=Oh.pickClosestEnemy(broad,pos.x,pos.y);
    const targets=Oh.queryOverhaulEnemies(team,pos,damage,true);
    const reference=engineCalls.splice(0);
    Oh.queryOverhaulEnemyPulse(team,pos,damage,chase,scratch);
    assert.equal(scratch.nearest,nearest);
    assert.deepEqual(scratch.targets.map(u=>u.id),targets.map(u=>u.id));
    assert.deepEqual(engineCalls.splice(0),reference);
}
reset();
const immune=insert(250,0,0,128,Vector(1,0));
const edge=insert(300,0,50);
insert(300.01,0,50);
insert(0,0,0,UnitFlag.DEFEATED);
insert(0,0,0,UnitFlag.BANISHED);
compare(center,250,1600);
assert.equal(scratch.nearest,immune);
assert.deepEqual(scratch.targets,[edge]);
compare(center,250,0);
assert.equal(scratch.nearest,undefined);
compare(center,500,100);
reset();
insert(1,0);
const tied=insert(1,0);
compare(center,250,1600);
assert.equal(scratch.nearest,tied);
S.badCacheWarmTick=2;
compare(center,250,1600);
compare(center,250,0);
S.badCacheWarmTick=5;
now+=1;
compare(center,250,1600);
S.lastTickNow=now;
compare(center,250,1600,4);
const current=C.iaus.queryEnemyPulseFromSpatialCache;
delete C.iaus.queryEnemyPulseFromSpatialCache;
compare(center,250,1600);
C.iaus.queryEnemyPulseFromSpatialCache=current;
let seed=0x4072;
const rand=n=>{ seed=(1664525*seed+1013904223)>>>0;return seed%n; };
for (let run=0;run<3000;run++) {
    reset();
    const pos=Vector(rand(32768)-16384,rand(32768)-16384);
    const n=rand(90);
    for(let i=0;i<n;++i) {
        const x=pos.x+rand(4000)-2000,y=pos.y+rand(4000)-2000;
        insert(x,y,rand(100),rand(4)?(rand(2)?128:0):rand(256),Vector(x+rand(400)-200,y+rand(400)-200));
    }
    const before=queries;
    compare(pos,rand(1800)+1,rand(2)?rand(2000):0,run%2+2);
    assert.equal(queries,before+1);
}
console.log("Bogg grid matched both original queries across 3,000 randomized cases plus hull, tie, immunity and cold-cache edges.");

const AbilityBehavior={UNIT_TARGET:1,POINT:2,VECTOR_TARGETING:4,NO_TARGET:8,IMMEDIATE:16,PASSIVE:32,TOGGLE:64,AURA:128};
const UnitOrder={VECTOR_TARGET_POSITION:1,CAST_TARGET:2,CAST_POSITION:3,CAST_NO_TARGET:4};
const BEX_STATE={boggOwnerByCloneIdx:{}};
const orders=[], timers=[];
let epoch=3;
const BEX=load(slice(bex,"const BEX =","interface MadnessTrackerMod"),"BEX",{});
const owner={entindex:()=>11,IsNull:()=>false,IsAlive:()=>true,GetTeamNumber:()=>2,GetAbsOrigin:()=>center,
    FindAbilityByName:name=>owner.source?.GetAbilityName()===name?owner.source:undefined};
Object.assign(Oh,{isActiveCombatOrFreePractice:()=>true,entIdxOf:u=>u.entindex(),isUnitDefeatedOrDead:()=>false,
    resolveTangibleAllyAnchor:()=>owner,scheduleOverhaulTimer:(delay,f)=>timers.push({delay,f})});
const Int=load("const Int={"+slice(bex,"    provisionCloneAbility(","\n};\n\nif (Tw.IS_SRV)")+"};","Int",
    {Tw,Oh,BEX_STATE,UnitStateSoA:S,AbilityBehavior,UnitOrder,UnitTargetTeam:{FRIENDLY:1,ENEMY:2},Vector,math:Math,
        GetGroundPosition:p=>p,ExecuteOrderFromTable:o=>orders.push(o),
        readAbilityManaCost:()=>assert.fail("Bear provision must not change mana")});
const provision=Int.provisionCloneAbility;
Int.provisionCloneAbility=(clone,...args)=>args[2]?provision(clone,...args):clone.copy;
Int.fxOwner=()=>owner;
const component=bex.slice(bex.indexOf("function registerBexHowlingMass()"));
const {CastMirror,SpiritBearMirror}=load(slice(bex,"class CastMirror {","function registerBexHowlingMass()"),
    "{CastMirror,SpiritBearMirror}",{Tw,Oh,BEX,BEX_STATE,Int,AbilityBehavior,AbilityTypes:{ULTIMATE:1},GameRules,Vector,
        boggValue:k=>k==="mirror_duplicate_window"?0.05:0.6});
const listeners=[];
Tw.getItemEventHub=()=>({
    emitCombatSound(){},
    subscribeSource(unit,name,host,fn,practice){
        assert.equal(name,"ON_ABILITY_FULLY_CAST");
        assert.equal(practice,true);
        listeners.push({unit,host,fn});
    },
    unsubscribeMod(unit,host) {
        for(let i=listeners.length-1;i>=0;i--) if(listeners[i].unit===unit&&listeners[i].host===host) listeners.splice(i,1);
    }
});
function emit(unit,event,only) {
    for (const sub of listeners) if(sub.unit===unit && (!only || only===sub.host)) sub.fn.call(sub.host,{unit,...event});
}
const cls=load("class Status{"+slice(component,"        OnIntervalThink(): void {","        OnDestroy(): void {")+"}","Status",
    {Tw,Oh,BEX,BEX_STATE,Int,AbilityBehavior,AbilityTypes:{ULTIMATE:1},GameRules,Vector,DamageTypes:{MAGICAL:1},
        boggValue:k=>k==="mirror_duplicate_window"?0.05:0.6});
function status(id) {
    const clone={entindex:()=>id,IsNull:()=>false,IsAlive:()=>true,IsStunned:()=>false,IsSilenced:()=>false,
        IsHexed:()=>false,IsRooted:()=>false,IsChanneling:()=>false,GetCurrentActiveAbility:()=>clone.active,
        GetAbsOrigin:()=>Vector(id,0),GetTeamNumber:()=>2,MoveToPosition:p=>clone.order=p,SetCursorTargetingNothing(){},
        SetCursorCastTarget(){},SetCursorPosition(){},FindAbilityByName:()=>clone.copy};
    BEX_STATE.boggOwnerByCloneIdx[id]=owner;
    const host=Object.assign(new cls(),{GetParent:()=>clone,trackedClone:clone,watchedOwner:owner,epoch,IsNull:()=>false,
        GetAbility:()=>owner.source,dps:100,tickRate:0.25,madPerSec:0,dmgRad:250,chaseDistance:1600,returnDistanceSq:220**2});
    host.mirror=new CastMirror(owner,clone,host,false);
    host.mirror.start();
    host.onOwnerCast=event=>emit(owner,event,host);
    host.onCloneCast=event=>emit(clone,event,host);
    return host;
}
const left=status(20),right=status(21);
function learn(name,behavior,team=2) {
    now+=1;
    const spell={GetAbilityName:()=>name,GetBehaviorInt:()=>behavior,GetAbilityType:()=>0,GetLevel:()=>2,
        IsItem:()=>false,IsPassive:()=>false,IsToggle:()=>false,IsNull:()=>false,GetCursorTarget:()=>undefined,
        GetCursorPosition:()=>Vector(200,150),GetAbilityTargetTeam:()=>team,GetEffectiveCastRange:()=>1200};
    owner.source={...spell,entindex:()=>88};
    for(const clone of [left.trackedClone,right.trackedClone]) clone.copy={...spell,entindex:()=>clone.entindex()+100};
    return owner.source;
}
let source=learn("vector_point",AbilityBehavior.POINT|AbilityBehavior.VECTOR_TARGETING);
Oh.recordVectorTargetPosition(source,200,500);
for(const mod of [left,right]) {
    mod.onOwnerCast({ability:source});
    mod.onOwnerCast({ability:source}); // duplicate within the configured window
}
assert.deepEqual(orders.map(o=>[o.UnitIndex,o.OrderType,o.Position.x,o.Position.y]),
    [[20,1,200,410],[20,3,200,150],[21,1,200,410],[21,3,200,150]]);
orders.length=0;
source=learn("bex_eldritch_grasp",AbilityBehavior.UNIT_TARGET,1);
for(const mod of [left,right]) mod.onOwnerCast({ability:source,target:owner});
assert.deepEqual(orders.map(o=>[o.UnitIndex,o.TargetIndex]),[[20,20],[21,21]]);
orders.length=0;
source=learn("target_vector",AbilityBehavior.UNIT_TARGET|AbilityBehavior.VECTOR_TARGETING);
let spot=Vector(100,50);
const target={entindex:()=>1000,IsAlive:()=>true,IsNull:()=>false,GetAbsOrigin:()=>spot,GetTeamNumber:()=>3,
    IsInvulnerable:()=>false};
Oh.recordVectorTargetPosition(source,100,150);
left.trackedClone.active=left.trackedClone.copy;
for(const mod of [left,right]) mod.onOwnerCast({ability:source,target});
assert.deepEqual(orders.map(o=>o.OrderType),[1,2]);
assert.deepEqual(orders[0].Position,Vector(100,310));
assert.equal(orders[1].TargetIndex,1000);
spot=Vector(160,220);
Oh.recordVectorTargetPosition(source,300,30);
left.onCloneCast({ability:right.trackedClone.copy}); // same name, unrelated handle
assert.equal(timers.length,1);
left.onCloneCast({ability:left.trackedClone.copy});
left.trackedClone.active=undefined;
for(const event of timers.splice(0).sort((a,b)=>a.delay-b.delay)) event.f();
assert.deepEqual(orders.map(o=>o.OrderType),[1,2,1,2]);
assert.deepEqual(orders[2].Position,Vector(160,480));
assert.equal(left.mirror.pending.length,0);
orders.length=0;
now+=1;
left.trackedClone.active=left.trackedClone.copy;
left.onOwnerCast({ability:source,target});
left.trackedClone.active=undefined;
epoch++;
for(const event of timers.splice(0)) event.f();
assert.equal(orders.length,0);
epoch--;
reset();
S.lastTickNow=now;
insert(1,1);
insert(2,2);
const hits=[];
Oh.dealOverhaulSpellDamage=(credit,enemy,ab,amount)=>{
    assert.equal(credit,owner);
    assert.equal(amount,25);
    hits.push(enemy.id);
    if(hits.length===1) {
        left.trackedClone.IsRooted=()=>true;
        left.OnIntervalThink();
        right.OnIntervalThink();
    }
};
left.OnIntervalThink();
assert.deepEqual(hits,[2,2,1,2,1,1]);
assert.notEqual(left.pulseScratch,right.pulseScratch);
assert.equal(left.pulseScratch.targets.length,0);
assert.equal(right.pulseScratch.targets.length,0);
console.log("Two Boggs passed vector point/target, queued echo, duplicate, self-cast, epoch and re-entrant pulse checks.");

// A playerless hero can report 32 slots while just a few have handles.
// The birth abilities are disabled and their ranks are zero until mirrored.
const bar=Array(32);
let adds=0;
const bear={
    ...left.trackedClone,entindex:()=>32,GetAbsOrigin:()=>Vector(15,0),
    GetCurrentActiveAbility:()=>bear.active,
    GetAbilityCount:()=>bar.length, GetAbilityByIndex:i=>bar[i],
    FindAbilityByName:name=>bar.find(entry=>entry?.GetAbilityName()===name),
    AddAbility(name) {
        adds++;
        const index=bar.findIndex(x=>!x);
        assert.ok(index>=0);
        return bar[index]=borrow(owner.source,index);
    },
    RemoveAbility:()=>assert.fail("no native slot may be evicted"),
    SetMana:()=>assert.fail("no mana refill"),SetMaxMana:()=>assert.fail("no maximum mana change"),
};
function borrow(spell,i){
    let rank=0;
    return {...spell,entindex:()=>199+i,GetMaxLevel:()=>4,GetLevel:()=>rank,SetLevel:v=>{rank=v;},
        SetHidden(flag){this.hidden=flag;},SetActivated(flag){this.active=flag;},EndCooldown(){this.ready=true;},
        RefreshCharges(){this.charged=true;}};
}
const host={GetParent:()=>bear,IsNull:()=>false};
S.spiritBears={11:{owner,body:bear}};
const mirror=new SpiritBearMirror(owner,bear,host);
mirror.start();mirror.start();
assert.equal(listeners.length,6);
assert.equal(BEX_STATE.boggOwnerByCloneIdx[32],undefined);
for(const name of ["lone_druid_spirit_bear","ot_lone_druid_spirit_bear","bex_howling_mass","ot_bex_howling_mass",
    "puck_ethereal_jaunt","troll_warlord_switch_stance","item_never_mirror"]) {
    source=learn(name,AbilityBehavior.NO_TARGET);
    emit(owner,{ability:source});
}
for(const props of [{IsItem:()=>true},{IsPassive:()=>true},{IsToggle:()=>true},{GetAbilityType:()=>1},
    {GetBehaviorInt:()=>AbilityBehavior.AURA}]) {
    source=Object.assign(learn("blocked",AbilityBehavior.NO_TARGET),props);
    emit(owner,{ability:source});
}
assert.equal(orders.length,0);
assert.equal(adds,0);
source=learn("native_friendly",AbilityBehavior.UNIT_TARGET,1);
const birth=bar[8]=borrow(source,8);
S.spiritBears[11].body=left.trackedClone;
emit(owner,{ability:source,target:owner},host);
assert.equal(orders.length,0);
S.spiritBears[11].body=bear;
now++;
emit(owner,{ability:source,target:owner});
emit(owner,{ability:source,target:owner});
assert.deepEqual(orders.map(o=>[o.UnitIndex,o.TargetIndex]),[[20,20],[21,21],[32,32]]);
assert.equal(birth.GetLevel(),2);
assert.equal(birth.active,true);assert.equal(birth.hidden,false);assert.equal(birth.ready,true);assert.equal(birth.charged,true);
assert.equal(adds,0);
assert.equal(orders[2].AbilityIndex,birth.entindex());
orders.length=0;
source=learn("borrowed_vector",AbilityBehavior.POINT|AbilityBehavior.VECTOR_TARGETING);
Oh.recordVectorTargetPosition(source,200,500);
emit(owner,{ability:source},host);
assert.equal(adds,1);
assert.deepEqual(orders.map(o=>[o.OrderType,o.Position.x,o.Position.y]),[[1,200,410],[3,200,150]]);
orders.length=0;
const borrowed=bear.FindAbilityByName("borrowed_vector");
now++;
bear.active=borrowed;
emit(owner,{ability:source},host);
assert.equal(orders.length,0);
emit(bear,{ability:borrowed});
bear.active=undefined;
for(const t of timers.splice(0).sort((a,b)=>a.delay-b.delay)) t.f();
assert.deepEqual(orders.map(o=>o.OrderType),[1,3]);
orders.length=0;
now++;
bear.active=borrowed;
emit(owner,{ability:source},host);
emit(bear,{ability:borrowed});
bear.active=undefined;
owner.source={...source}; // same name, original caster handle was replaced
for(const t of timers.splice(0))t.f();
assert.equal(orders.length,0);
source=learn("no_room",AbilityBehavior.NO_TARGET);
for(let i=0;i<28;i++) if(!bar[i]) bar[i]={GetAbilityName:()=>"reserved_"+i,IsNull:()=>false};
emit(owner,{ability:source},host);
assert.equal(adds,1);assert.equal(orders.length,0);
source=learn("borrowed_vector",AbilityBehavior.POINT|AbilityBehavior.VECTOR_TARGETING);
bear.active=borrowed;
emit(owner,{ability:source},host);
emit(bear,{ability:borrowed});
bear.active=undefined;
mirror.stop();mirror.stop();
assert.equal(listeners.length,4);
for(const t of timers.splice(0))t.f();
assert.equal(orders.length,0);
emit(owner,{ability:source});
assert.deepEqual(orders.map(o=>o.UnitIndex),[20,20,21,21]);
left.mirror.stop();right.mirror.stop();
assert.equal(listeners.length,0);
console.log("Spirit Bear passed independent subscriptions, recursive/invalid casts, playerless slots, free casts, pending guards and cleanup.");

// A burst can cross more than one Shard threshold on shield and HP
// events. Taking a fresh position below threshold is unnecessary.
const DamageFlag={HPLOSS:1,REFLECTION:2};
const DmgStatus=load("class Status{"+slice(component,"        private ownerHasShard(","        OnIntervalThink(): void {")+
    slice(bex,"        GetModifierIncomingDamageConstant(event: ModifierAttackEvent): number {","        GetModifierSpellAmplify_Percentage(")+"}","Status",
    {Tw,Oh,Int,Vector,DamageFlag,math:Math,queueAmountRefresh:()=>{}});
const spawns=[], samples=[];
let where=Vector(-10880,200),positionReads=0,withShard=true;
owner.HasModifier=()=>withShard;
Tw.getItemEventHub=()=>({isReflectOrHpLoss:f=>!!(f&3)});
Int.spawnShardCosmicHorror=(clone,caster,ab,i,pos)=>spawns.push([i,pos]);
const moving={IsNull:()=>false,GetAbsOrigin:()=>{positionReads++;return where;}};
const dmgStatus=Object.assign(new DmgStatus(),{GetParent:()=>moving,GetAbility:()=>source,
    SetStackCount(){},watchedOwner:owner,epoch,shardThresh:300,shardCap:5,shardDmgAccum:0,
    shardSpawnsDone:0,barrierCur:900,barrierMax:900,roll:{move:(x,y,z)=>samples.push([x,y,z])}});
assert.equal(dmgStatus.GetModifierIncomingDamageConstant({damage:200}),-200);
assert.equal(positionReads,0);
dmgStatus.onCloneTakeDamage({damage:400,damage_flags:DamageFlag.HPLOSS});
dmgStatus.onCloneTakeDamage({damage:400,damage_flags:DamageFlag.REFLECTION});
assert.equal(dmgStatus.shardDmgAccum,200);
assert.equal(dmgStatus.GetModifierIncomingDamageConstant({damage:850}),-700);
assert.equal(positionReads,1);
assert.deepEqual(samples,[[where.x,where.y,where.z]]);
const startSpot={...where};
where=Vector(10880,-200);
for(const event of timers.splice(0))event.f();
assert.deepEqual(spawns,[[1,startSpot],[2,startSpot],[3,startSpot]]);
dmgStatus.onCloneTakeDamage({damage:150});
assert.equal(positionReads,1);
dmgStatus.onCloneTakeDamage({damage:160});
assert.deepEqual(spawns[3],[4,where]);
assert.equal(dmgStatus.shardDmgAccum,10);
withShard=false;dmgStatus.onCloneTakeDamage({damage:1000});withShard=true;
assert.equal(dmgStatus.shardDmgAccum,10);
dmgStatus.advanceShardDamage(moving,owner,900,true);
assert.equal(dmgStatus.shardSpawnsDone,5);
epoch++;
for(const event of timers.splice(0))event.f();
assert.equal(spawns.length,4);
console.log("Bogg Shard passed shield/HP carry, flags, position reuse, delayed location, cap and epoch cleanup.");
