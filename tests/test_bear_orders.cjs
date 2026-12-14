// node tests/test_bear_orders.cjs
// Test the authored filters and tactical routing without Dota or generated files.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const root = path.join(__dirname, "../addons/outworld_tavern");
const src = file => fs.readFileSync(path.join(root, "src/vscripts",file+".ts"),"utf8");
const js = code => ts.transpile(code,{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020});
const yes = () => true, no = () => false, noop = () => {};
const UnitOrder = new Proxy({}, {get:(_,key)=>key});
const DotaTeam = {GOODGUYS:2,BADGUYS:3};
const UnitFlag = {IS_COMMANDER:1,PERSISTENT:2,ALLOW_ITEM_SYNC:4,TRAINING_DUMMY:8,OMG_PROXY:16};
const UnitFlag2 = {SPIRIT_BEAR:1,WARGAME_TROOP:2,HEART_PATROL_ACTIVE:4};
const UnitStateSoA = new Proxy({}, {get(target,key){return target[key] ??= [];}});
const hasUnitFlag = (idx,mask)=>!!(UnitStateSoA.flags[idx]&mask);
const hasUnitFlag2 = (idx,mask)=>!!(UnitStateSoA.flags2[idx]&mask);
const removed = [];
const SoA = {UnitStateSoA,UnitFlag,UnitFlag2,hasUnitFlag,hasUnitFlag2,registerUnitOrderLockedPredicate:noop,
    hasEntFlag:(u,mask)=>hasUnitFlag(u.entindex(),mask),safeRemoveManagedItem:item=>removed.push(item)};
function body(idx,team=2) {
    return {entindex:()=>idx,GetTeamNumber:()=>team,IsNull:no,IsAlive:yes,IsBaseNPC:yes,IsOutOfGame:no,
        IsCommandRestricted:no,IsTaunted:no,IsHero:yes,IsClone:yes,IsOther:no,HasMovementCapability:yes,
        IsChanneling:no,HasInventory:no,IsSilenced:no,HasModifier:no,GetAbsOrigin:()=>({x:1,y:2,z:3})};
}
const cmd = {...body(1),IsClone:no,SetIdleAcquire:noop}, bear = body(2), enemy = body(3,3), buddy = {...body(4),IsHero:no};
const ability = {IsNull:no, IsHidden:no, IsPassive:no, IsActivated:yes,GetCaster:()=>bear,GetAbilityName:()=>"test_spell",
    IsItem:no,GetLevel:()=>4,GetCastPoint:()=>0.2,IsCooldownReady:yes,GetCooldownTimeRemaining:()=>0,entindex:()=>6,
    IsFullyCastable:yes,IsOwnersManaEnough:yes};
const item = {IsNull:no,IsItem:yes,GetAbilityName:()=>"item_overwhelming_blink"};
const entities = {1:cmd,2:bear,3:enemy,4:buddy,5:body(5,3),6:ability,7:item};
const EntIndexToHScript = idx=>entities[idx];
bear.GetOwnerEntity=()=>cmd;
bear.FindAbilityByName=name=>name===ability.GetAbilityName()?ability:undefined;
UnitStateSoA.flags[1]=UnitFlag.IS_COMMANDER|UnitFlag.PERSISTENT|UnitFlag.ALLOW_ITEM_SYNC;
UnitStateSoA.flags[2]=UnitFlag.ALLOW_ITEM_SYNC;
UnitStateSoA.flags[5]=UnitFlag.TRAINING_DUMMY;
UnitStateSoA.flags2[2]=UnitStateSoA.flags2[3]=UnitFlag2.SPIRIT_BEAR;
UnitStateSoA.spiritBears[1]={owner:cmd,body:bear};
UnitStateSoA.summonOwnerEntIdx[2]=1;
const mode = {SetExecuteOrderFilter(fn){this.order=fn;},SetItemAddedToInventoryFilter(fn){this.add=fn;}};
const GameRules = {GetGameModeEntity:()=>mode,GetGameTime:()=>5};
const vectorOrders = [];
const deps = {unit_state_soa:SoA, ai_cast_specs_generated:{HERO_ONLY_TARGET_ABILITIES:{}},perf_trace:{perfFlags:{}},
    boss_relics:{isBossRelic:no},equipment_slots:{isAegisItem:no},omg_hooks_bridge:{OmgHooks:{}},
    overhaul_hooks_bridge:{OverhaulHooks:{onVectorTargetOrder:(...x)=>vectorOrders.push(x)}}};
const filters = {};
const globals = {UnitOrder,GameRules,DotaTeam,EntIndexToHScript,Vector:(x,y,z)=>({x,y,z}),math:Math};
new Function("require","exports",...Object.keys(globals),js(src("core/inventory_lock")))(
    dep=>deps[path.basename(dep)] ?? {},filters,...Object.values(globals));
const ctx = {commanderHero:cmd,phase:"PREP",manualCommanderControl:true};
filters.installPureAutoBattlerAndItemFilters(ctx);
const event = (type,actor=2,target=0,id=6,pid=-1)=>({issuer_player_id_const:pid,order_type:type,
    units:{"0":actor},entindex_ability:id,entindex_target:target,position_x:9999,position_y:-9000});
for (const phase of ["PREP","DOORS","MILESTONE_PREP","COMBAT","MILESTONE_COMBAT"]) {
    ctx.phase=phase;
    filters.setServerAiOrdersAllowed(phase.endsWith("COMBAT"));
    for (const type of ["PURCHASE_ITEM","PICKUP_ITEM","MOVE_ITEM","DROP_ITEM","SELL_ITEM","TRAIN_ABILITY",
        "CAST_NO_TARGET","CAST_TARGET","VECTOR_TARGET_POSITION","STOP","ATTACK_MOVE"]) {
        assert.equal(mode.order(event(type,2,1,7,0)),false);
    }
    for (const pid of [0,-1]) {
        assert.equal(mode.order(event("GIVE_ITEM",1,2,7,pid)),false);
        assert.equal(mode.order(event("GIVE_ITEM",2,1,7,pid)),false);
    }
    for (const parent of [1,2,3]) {
        assert.equal(mode.add({item_entindex_const:7,inventory_parent_entindex_const:parent}),parent===1);
    }
}
assert.equal(removed.length,0);
assert.equal(vectorOrders.length,0);
for (const ids of [[2,1,4],[1,2,4]]) {
    const mixed=event("ATTACK_MOVE",1,0,0,0);
    mixed.units={...ids};
    assert.equal(mode.order(mixed),true);
    assert.deepEqual(Object.values(mixed.units).filter(x=>x!==undefined),[1,4]);
    assert.equal(UnitStateSoA.manualOrderHoldUntil[2],undefined);
    assert.equal(UnitStateSoA.manualOrderHoldUntil[4],7.5);
}
for (const manual of [true,false]) {
    ctx.manualCommanderControl=manual;
    for (const type of ["CAST_NO_TARGET","CAST_POSITION","CAST_TARGET","VECTOR_TARGET_POSITION"]) {
        assert.equal(mode.order(event(type,2,5)),true);
        assert.equal(mode.order(event(type,2,5,6,0)),false);
    }
    assert.equal(mode.order(event("ATTACK_MOVE")),true);
}
filters.setServerAiOrdersAllowed(false);
ctx.phase="PREP";
assert.equal(mode.order(event("CAST_NO_TARGET")),false);
UnitStateSoA.prepFreePracticeCount[1]=1;
assert.equal(mode.order(event("CAST_NO_TARGET")),true);
assert.equal(mode.order(event("CAST_NO_TARGET",4)),false);
assert.equal(mode.order(event("CAST_NO_TARGET",2,0,7)),false);
assert.equal(mode.order(event("CAST_TARGET",2,5)),true);
assert.equal(mode.order(event("CAST_TARGET",2,1)),true);
assert.equal(mode.order(event("TRAIN_ABILITY",1,0,6,0)),false);
ability.GetAbilityName=()=>"enigma_demonic_conversion";
assert.equal(mode.order(event("CAST_TARGET",2,1)),false);
ability.GetAbilityName=()=>"test_spell";
for (const [field,bad] of Object.entries({IsHidden:yes,IsActivated:no,GetLevel:()=>0,GetCaster:()=>cmd,
        IsItem:yes,IsPassive:yes,GetAbilityName:()=>"legion_commander_duel"})) {
    const original=ability[field];
    ability[field]=bad;
    assert.equal(mode.order(event("CAST_TARGET",2,5)),false);
    ability[field]=original;
}
const vector = event("VECTOR_TARGET_POSITION");
assert.equal(mode.order(vector),true);
assert.deepEqual(vectorOrders.at(-1),[6,1512,-645]);
const binding=UnitStateSoA.spiritBears[1];
UnitStateSoA.spiritBears[1]={owner:cmd,body:buddy};
assert.equal(mode.order(event("CAST_NO_TARGET")),false);
UnitStateSoA.spiritBears[1]=binding;
ctx.phase="ABILITY_REWARD";
assert.equal(mode.order(event("CAST_NO_TARGET")),false);
console.log("PASS inventory isolation, mixed control, combat and validated home-practice repeat orders");

function methods(file,names,extra) {
    const tree=ts.createSourceFile(file,src(file),ts.ScriptTarget.Latest,true);
    const code=tree.statements.filter(s=>ts.isFunctionDeclaration(s) && names.includes(s.name.text))
        .map(s=>s.getText().replace(/^export /,"")).join("\n");
    const values={...globals,...SoA,...extra};
    return new Function(...Object.keys(values),js(code)+"\nreturn {"+names.join(",")+"};")(...Object.values(values));
}
let seq=0,windup=false,lease=false;
const actions=[];
const cache=idx=>({idxByEnt:{[idx]:0},atkTiming:[0],x:[10],y:[20],z:[30],hull:[0],entIdx:[idx],
    isOther:[false],disableRem:[0],isChanneling:[false]});
const teams={2:cache(2),3:cache(3)};
const Core={MAX_ENTITY_TRAIT_SLOTS:16382,getUnitAiTickSeq:()=>seq,getTeamCache:t=>teams[t],getEnemyTeamCache:t=>teams[5-t],
    isUnitControllableForAi:yes,isUnitInCastPhase:()=>windup,stepUnitAttackAndChase(u){actions.push(u);return true;},
    getEffManaCost:()=>20,localEnemyCount:1,localCacheIdx:[0],localDistSq:[100],getTargetDefenseFlags:()=>0,
    shouldAllInSupernovaEgg:no,iausCompensate:x=>x};
const T={unitLastStepTick:{2:-1,3:-1},casterHpPct:1,myCacheIdx:-1,curBonusUtility:0,utility:0,
    reservedDisableUntil:[],manaAxis:1,now:1};
const Steer={hasActiveLocoLease:()=>lease,getAttackTimingState:()=>0};
const canCastSpiritBear = (owner) => {
    const active = UnitStateSoA.spiritBears[owner.entindex()];
    return !active || active.owner !== owner || active.body.IsNull() || !active.body.IsAlive();
};
const tactical=methods("units/ai/unit_tactical_ai",["stepUnitTacticalAi","isCastableAndAffordable",
    "evalNoTargetCandidate","commitWinner"],{Core,T,Steer,canCastSpiritBear,Round:{actor:noop},Hints:{STOCK_SELF_BUFF_VETO_MOD:{}},
    AbilityBehavior:{NO_TARGET:4},W2_MAPS:{classifyDisableChannel:()=>0},PairDirector:{isUnitInPairRetreatRegen:no},
    AiCastTier:{SURVIVAL:1,SAVE_PURGE:2}});
const pair=methods("units/ai/pair_tactical_director",["isFlightDirectorLeader"],{clearUnitPairFlightState:noop});
assert.equal(pair.isFlightDirectorLeader(bear,2,{isCommander:[false],isOther:[false]},0,false),false);
const router=methods("core/unit_roster_bridge",["stepUnifiedCombatAiTick"],{SoA,IausCore:Core,Steer,BR:{},
    Dresser:{applyUnitCombatFreePath:noop},RtsFlow:{isEnemyUnitAwakeForAi:yes},
    UnitAi:{...tactical,beginUnitAiCombatTick(){seq++;}}});
const tick=()=>router.stepUnifiedCombatAiTick({manualCommanderControl:true,commanderHero:cmd,liveAllies:[cmd,bear],
    liveEnemies:[enemy],spawnedCombatExtras:[bear],now:seq/10});
tick();
tick();
assert.deepEqual(actions,[bear,enemy,bear,enemy]);
assert.equal(tactical.stepUnitTacticalAi(bear,0.2),false);
windup=true;tick();windup=false;
lease=true;tick();lease=false;
bear.IsChanneling=yes;teams[3].atkTiming[0]=1;tick();
assert.equal(actions.length,4);
const ai=methods("units/ai/iaus_core",["issueValidatedOrder","isUnitInCastPhase"],{K:{MAX_TRAIT_SLOTS:16382}});
assert.equal(ai.issueValidatedOrder(2,UnitOrder.CAST_NO_TARGET,undefined,6),false);
const turning={GetCurrentActiveAbility:()=>({IsNull:no,IsInAbilityPhase:no})};
assert.equal(ai.isUnitInCastPhase(turning,2,1),true);
assert.equal(ai.isUnitInCastPhase(turning,1,1),false);
const specs=fs.readFileSync(path.join(root,"data/ai/ability_cast_specs.jsonl"),"utf8").trim().split("\n").map(JSON.parse);
const [spec]=specs.filter(row=>row.id==="ot_lone_druid_spirit_bear");
assert.equal(spec.targetTeam,"SELF");
assert.equal(spec.behavior,"NO_TARGET");
assert.ok(!specs.some(row=>row.id==="lone_druid_spirit_link"));
const eligible=owner=>tactical.isCastableAndAffordable(owner,ability,spec,4,50,false,1);
assert.equal(eligible(cmd),false);
assert.equal(eligible(enemy),true);
UnitStateSoA.spiritBears[1]={owner:enemy,body:bear};
assert.equal(eligible(cmd),true);
UnitStateSoA.spiritBears[1]={owner:cmd,body:{IsNull:yes}};
assert.equal(eligible(cmd),true);
UnitStateSoA.spiritBears[1]={owner:cmd,body:{IsNull:no,IsAlive:no}};
assert.equal(eligible(cmd),true);
for (const owner of [cmd,enemy]) {
    Object.assign(T,{curUnit:owner,uKey:owner.entindex(),utility:0,enemyCache:teams[5-owner.GetTeamNumber()],order:undefined});
    tactical.evalNoTargetCandidate(ability,spec,4,0);
    assert.equal(T.order,UnitOrder.CAST_NO_TARGET);
    assert.ok(T.utility>0);
}
console.log("PASS owner summon readiness, both armies, manual Commander, one tactical step per tick, no autonomous casts");
