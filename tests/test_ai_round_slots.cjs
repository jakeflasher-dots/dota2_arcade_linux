// node tests/test_ai_round_slots.cjs
// Exercise the authored AI reset paths without loading generated game files.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const root = path.join(__dirname, "../addons/outworld_tavern/src/vscripts/units/ai");
const read = name => fs.readFileSync(path.join(root, name + ".ts"), "utf8");
const options = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 };
const last = 16382;
const isServer = () => true;
function registry(scope = {}) {
    const out = {};
    new Function("exports", "require", "IsServer", "globalThis", ts.transpile(read("round_slots"), options))(
        out, () => ({ MAX_UNIT_SOA_SLOT: last }), isServer, scope);
    return out;
}
// Only a reload from a pre-tracking build needs a full initial sweep.
const legacy = {__otRtsFlowState: {}};
const first = registry(legacy);
assert.equal(first.actors.count, last + 1);
assert.equal(first.handles.count, last + 1);
first.finishReset();
first.actor(last);
const restored = registry(legacy);
assert.equal(restored.actors.count, 1);
assert.equal(restored.actors.ids[0], last);
const Round = registry();
assert.equal(Round.actors.count, 0);
Round.actor(-1);
Round.actor(last + 1);
assert.equal(Round.actors.count, 0);

const columns = () => new Proxy({}, {get(target, key) {return target[key] ??= [];}});
const S = columns(), IM = columns(), AM = columns(), FL = columns(), RS = columns(), PD = columns(), T = columns();
const UnitStateSoA = columns();
const K = {MAX_TRAIT_SLOTS:last, NOK_SLOTS:2, HAZARD_SLOTS:2, ARENA_ZONE_SLOTS:2, SPECIAL_ENT_SLOTS:2};
const globals = {Round, UnitStateSoA, K, S, IM, AM, FL, RS, PD, T, IsServer:isServer,
    TACTICAL: require("./encounter_fixture.cjs").director.tactical, MAX_UNIT_SOA_SLOT:last,
    mathMin:Math.min, mathMax:Math.max, math:Math, DotaTeam:{GOODGUYS:2,BADGUYS:3},
    GameRules:{GetGameTime:()=>123}, SK:K, FK:{...K, MAX_CAMPS:0}, UnitFlag:{},UnitFlag2:{},
    Hints:{ AI_LOCKED_ON_TOGGLE_ITEMS:{} }, CachedItemEntKind:{UNCACHED:0,GENERIC:1},
    clearUnitFlag(){},clearUnitFlag2(){},hasUnitFlag2:()=>false,initHeartSquadArrays(){}};
function methods(name, names, overrides={}) {
    const src = ts.createSourceFile(name, read(name), ts.ScriptTarget.Latest, true);
    const code = src.statements.filter(s=>ts.isFunctionDeclaration(s) && s.body && names.includes(s.name.text))
        .map(s=>s.getText().replace(/^export /,"")).join("\n");
    const bindings = {...globals,...overrides};
    return new Function(...Object.keys(bindings),ts.transpile(code,options)+"\nreturn {"+names.join(",")+"};")(...Object.values(bindings));
}
const Steer = methods("rts_combat_steering",["initSteerUnitSlot","resetPerTickTeamBudgets","resetCombatSteeringState",
    "clearSteeringWakeThrottles","setUnitLocoLease","leaseDodgeSidestep"],{});
const Core = {...methods("iaus_core",["resetEntityTraitSlot","resetIausChaseState","wakeAllUnitsForGlobalHunt",
    "setPostBanishWakeTimeOnEnt","setForcedPikeTarget","recomputeNokAccForEnt"],
    {Steer:{...Steer,setTeamCataclysmSepRadius(){}}}), MAX_ENTITY_TRAIT_SLOTS:last, clearTeamCache(){}};
const Flow = methods("rts_flow_and_lanes",["unlinkCampMember","markEnemyGlobalHunterAwake","resetFlowAndAmbushState","resetHeartPatrolRoundState"]);
const PairDirector = methods("pair_tactical_director", ["resetPairDirectorState"]);
const ItemMicro = methods("unit_item_micro",["reserveDisarmWindow","reserveSilenceWindow","recordEbladeInFlight",
    "getCachedItemName","classifyAndStoreItemMeta","clearItemOwner","clearItemHandle","resetAllItemMicroState"],{Core});
const AbilityMicro = methods("unit_ability_micro",["tryReleasePairedSubAbility","resetAllAbilityMicroState",
    "clearCaster","resetSubAbility"],{Core});
const tactical = methods("unit_tactical_ai",["resetUnitTacticalAiState","notifyUnitAbilitiesChanged","reserveDisableWindow"],
    {Core,Flow,Steer,PairDirector,ItemMicro,AbilityMicro,KitDrivers:{resetKitDriverState(){},invalidateKitCapabilityMask(){}}});

// Exercise a pre-tick registration, target-only writes, an absent caster,
// sparse high handles, re-used numeric IDs and repeated registrations.
Flow.markEnemyGlobalHunterAwake(0, 0);
Flow.markEnemyGlobalHunterAwake(last, 2);
Flow.markEnemyGlobalHunterAwake(last, 2);
tactical.notifyUnitAbilitiesChanged(32);
tactical.reserveDisableWindow(9000, 8);
UnitStateSoA.patrolSquadId[last] = 4;
let removed = 0;
FL.unitPatrolEnt[last] = {IsNull:()=>false,IsAlive:()=>true,RemoveModifierByName(){removed++;}};
Steer.leaseDodgeSidestep(8000, 200, 30, 20);
Steer.setUnitLocoLease(7000, 400, 500, 60);
Core.setPostBanishWakeTimeOnEnt(6000, 120);
Core.setForcedPikeTarget(5000, 100, 40);
ItemMicro.reserveSilenceWindow(4000, 18);
ItemMicro.reserveDisarmWindow(3000, 22);
ItemMicro.recordEbladeInFlight(2000, 50);
const item = name => ({entindex:()=>16002,GetAbilityName:()=>name});
assert.equal(ItemMicro.getCachedItemName(item("first")), "first");
assert.equal(ItemMicro.getCachedItemName(item("second")), "second");
const sub = () => ({entindex:()=>16003,GetLevel:()=>0});
const ctx = {curUnit:{entindex:()=>32},uKey:32,now:6};
AbilityMicro.tryReleasePairedSubAbility(ctx,sub(),false);
AM.subAbNextFireByAbEnt[16003] = 100;
AbilityMicro.tryReleasePairedSubAbility(ctx,sub(),false);
assert.equal(AM.subAbNextFireByAbEnt[16003],0);
assert.equal(AM.subAbSinceByAbEnt[16003],6);
T.abToggleNextAt[16003] = 50;
assert.equal(Round.handles.count,2);
assert.equal(Round.actors.count,11);
S.unitNextMoveTime[last]=44;
PD.unitRetreatPeakHp[last]=70;
Core.wakeAllUnitsForGlobalHunt();
assert.equal(RS.unitDodgeLeaseUntil[8000],0);
assert.equal(RS.unitLocoLeaseUntil[7000],0);
assert.equal(S.unitNextMoveTime[last],0);
assert.equal(PD.unitRetreatPeakHp[last],70);
Flow.resetHeartPatrolRoundState();
assert.equal(removed,1);
assert.equal(UnitStateSoA.patrolSquadId[last],-1);
assert.equal(Round.actors.count,11);
S.nokGlobalStamp=4;
S.nokTargetEnt[0]=5555;
S.nokImpactAt[0]=150;
S.nokDodgeable[0]=1;
S.nokDmg[0]=21.9;
Core.recomputeNokAccForEnt(5555,120);
assert.equal(S.nokAccFlags[5555]&2,0);
S.nokDmg[0]=22;
Core.recomputeNokAccForEnt(5555,120);
assert.equal(S.nokAccFlags[5555]&2,2);
tactical.resetUnitTacticalAiState();
assert.equal(Round.handles.count,0);
assert.equal(Round.actors.count,0);
assert.equal(PD.unitRetreatPeakHp[last],0);
assert.equal(S.nokAccStamp[5555],-1);
assert.equal(FL.unitAwake[last],0);
assert.equal(FL.unitAwake[0],0);
assert.equal(UnitStateSoA.laneId[last],-1);
assert.equal(S.unitForcedPikeTarget[5000],-1);
assert.equal(S.postBanishWakeAt[6000],0);
assert.equal(T.unitActiveAbilityState[32],-1);
assert.equal(T.reservedDisableUntil[9000],0);
assert.equal(T.abToggleNextAt[16003],0);
assert.equal(IM.itemEntRef[16002],undefined);
assert.equal(IM.reservedSilenceUntil[4000],0);
assert.equal(IM.reservedDisarmUntil[3000],0);
assert.equal(IM.ebladeImpactAt[2000],0);
assert.equal(AM.subAbRef[16003],undefined);
assert.equal(AM.subAbSinceByAbEnt[16003],0);
assert.equal(removed,1);
assert.equal(S.cachedStaticHull[4123],undefined,"untouched columns must not be rewritten");
Core.wakeAllUnitsForGlobalHunt();
assert.equal(S.unitNextMoveTime[4123],undefined,"empty wake must not sweep the entire index range");
Flow.markEnemyGlobalHunterAwake(last, 2);
assert.equal(Round.actors.count,1);
tactical.resetUnitTacticalAiState();
assert.equal(FL.unitAwake[last],0);
console.log("PASS sparse, pre-tick, recycled and legacy AI slot resets, ability/item IDs, partial resets and projectile thresholds");

// Specialized dispatch keeps global wake checks and directional precedence
// independent of both native and replacement IDs.
const source = read("unit_ability_micro");
const table = source.slice(source.indexOf("type MicroSolver ="));
const action = source.slice(source.indexOf("export function tryEvalAbilityMicroAndGates("),
    source.indexOf("function isAllyHasActiveOffensiveUlt(")).replace("export ","");
const helpers = Object.fromEntries([...new Set((table + action).match(/\beval\w+Micro\b|\bevalOtMorphlingMorphAgiGate\b/g))]
    .map(name => [name, (...args) => {calls.push([name,...args]); return "HANDLED";}]));
const calls = [];
let wake = 0, cpCalls = 0;
const dispatchDeps = {
    ...helpers, math:Math, AM:{otHybridZones:{hybrid:{},overlap:{}},otUnitTargetAoes:{circle:{},overlap:{}},otLineCones:{line:{},overlap:{}}},
    WAKE_SYNC_DELAY_SEC:{timed:0.35}, UnitOrder: {CAST_POSITION: 3},
    Core:{localEnemyCount:1,getPostBanishWakeTimeOnEnt:()=>wake},
};
const dispatch = new Function(...Object.keys(dispatchDeps),ts.transpile(table + "\n" + action,options) +
    "\nreturn {MICRO, tryEvalAbilityMicroAndGates};")(...Object.values(dispatchDeps));
const actor={uKey:1,curUnit:{},ux:0,uy:0,now:10,casterHpPct:1,nearestCi:-1,
    enemyCache:{count:1,entIdx:[2],x:[160],y:[240],z:[128]},commitWinner:()=>true};
const ability={GetCastPoint(){cpCalls++;return 0.15;}};
const solve = (id, aheadCircleOffset)=>dispatch.tryEvalAbilityMicroAndGates(actor,ability,{id,aheadCircleOffset,weight:1},0,600);
assert.equal(solve("ordinary_skill"),"PASS");
assert.equal(cpCalls,0);
assert.equal(solve("timed"),"PASS");
wake=10.5;
assert.equal(solve("timed"),"HANDLED");
assert.deepEqual([actor.x,actor.y,actor.z],[160,240,128]);
for (const [id, expected, offset] of [
    ["overlap","evalOtHybridGroundZoneMicro"], ["circle","evalOtUnitTargetAoeMicro"], ["line","evalOtLineConeMicro"],
    ["ot_night_stalker_midnight_feast","evalOtFeastExecuteMicro"],
    ["ot_storm_spirit_ball_lightning","evalStormBallLightningMicro",180],
    ["slark_pounce","evalAheadCircleShadowrazeMicro",180],
    ["slark_pounce","evalSlarkPounceMicro"],
    ["ot_sniper_headshot","evalSniperSawedOffMicro"],
]) {
    assert.equal(solve(id,offset),"HANDLED");
    const result = calls.pop();
    assert.equal(result[0],expected);
    assert.equal(result.at(-1),0.15);
}
assert.equal(dispatch.MICRO.ot_muerta_dead_shot,dispatch.MICRO.muerta_dead_shot);
assert.equal(dispatch.MICRO.keeper_of_the_light_blinding_light,dispatch.MICRO.batrider_flamebreak);
assert.equal(dispatch.MICRO.ot_windrunner_shackleshot,dispatch.MICRO.windrunner_shackleshot);
console.log("PASS direct specialist dispatch, alias binding, no-op cast-point elision, wake and facing priority");
