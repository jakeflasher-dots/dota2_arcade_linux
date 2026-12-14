// node tests/test_encounter_precision.cjs
// Run authored code against integer-projecting engine stand-ins, in memory.
const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const root = path.join(__dirname, "../addons/outworld_tavern");
const {combat, profiles, director, edicts} = require("./encounter_fixture.cjs");
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-10, x + " != " + y);
const no = () => false, yes = () => true, noop = () => {};
const UnitStateSoA = new Proxy({}, {get(target, key) {return target[key] ??= [];}});
const items = JSON.parse(execFileSync("python3", ["-B", "-c", `
import json,sys
from pathlib import Path
from types import SimpleNamespace
sys.path.insert(0,"scripts")
from codegen_common import load_jsonl
from tavern.item_catalog import item_definitions
from tavern.item_units import normalize_item
from tavern.balance_config import load_balance_section
from tavern.enemy_and_hazards import _build_stock_item_primary_stats
data = Path("data")
prices = {r["itemName"]:r for r in load_jsonl(data / "items/item_balance_profiles.jsonl")}
categories = load_balance_section(data, "combat")[0]["customItemPotencyConfig"]["categories"]
slots = ["item_overwhelming_blink", "item_ot_tw_heart"]
neutrals = ["item_mirror_shield", "item_vambrace"]
rows = []
for item in item_definitions(data/"items"):
    if item.itemName in slots + neutrals:
        row = item.compile(prices[item.itemName], categories)
        normalize_item(row, categories)
        rows.append(row)
params = {row["itemName"]:row["values"].copy() for row in rows}
# Inherited aliases may coexist with an explicit local attribute. Custom
# Lua items must never leak an inherited native value into this table.
params["item_mirror_shield"]["bonus_all_stats"] = 42
params["item_ot_tw_heart"]["bonus_strength"] = 42
ctx = SimpleNamespace(historical_items_list=rows, shop_timewarped_list=[], item_param_maps=params,
                      enemy_loadout_rows=[dict(items=slots, neutralItems=neutrals)])
print(json.dumps(_build_stock_item_primary_stats(ctx)))
`], {cwd: root, encoding:"utf8"}));
assert.deepEqual(items, {
    item_overwhelming_blink:{str:5, agi:0, int:0},
    item_mirror_shield:{str:3.2, agi:3.2, int:3.2},
    item_vambrace:{str:1.2, agi:1.2, int:1.2},
});
assert.equal(edicts.VOID_RUPTURE.baseDamage, 44);
assert.equal(edicts.VOID_RUPTURE.corePips, 2);
assert.equal(edicts.PHASE_AEGIS.barrierFloor, 20);
assert.equal(edicts.BLOOD_LEDGER.barrierFloor, 10);
assert.equal(edicts.BLOOD_LEDGER.burstPurgeMaxHpPct, 8);

const row = {uid:"EB001", items:["item_overwhelming_blink", "item_ot_tw_heart"], neutralItems:["item_mirror_shield"]};
const controls = new Set();
const deps = {
    balance_generated:{BALANCE:{combat,director}},
    encounters_generated:{ENEMY_STAT_PROFILES_GEN: JSON.parse(JSON.stringify(profiles)
        .replace(/_([a-z])/g, (_,c)=>c.toUpperCase()))},
    catalog:{EDICT_SPECS:{BONUS:{params:{damageBonusPct:2.5}}}, ITEM_PROFILES:{},
        getRoundAsBonus:()=>0.25, getRoundSpellAmpPct:()=>0.125},
    unit_state_soa:{UnitStateSoA, uEntIdx:u=>u.idx, UnitFlag:{ALLOW_ITEM_SYNC:1}, UnitFlag2:{},
        hasUnitFlag2:no, hasEntFlag2:no, setUnitFlag2:noop,
        setUnitFlag:i=>controls.add(i), clearUnitFlag:i=>controls.delete(i),
        hasUnitFlag:(i,flag)=>flag===1 && controls.has(i),
        safeRemoveManagedItem(it){it.owner.slots[it.owner.slots.indexOf(it)] = undefined;}},
    units_catalog_generated:{UNIT_BY_UID:{EB001:{baseHpRegen:1.1, baseManaRegen:1.25}}},
    boss_relics:{BOSS_RELIC_BY_UID:{}, isBossRelic:no}, equipment_slots:{isAegisItem:no},
    ot_modifiers:{modifier_ot_astral_projection:{},applyCreepCombatTuningModifier(u,as,range){u.as=as;u.range=range;}},
    ai_cast_specs_generated:{ENEMY_ITEM_LOADOUTS:{EB001:row},STOCK_ITEM_PRIMARY_STATS:items},
    squad_armory_manager:{syncCommanderSlot15TpOverride:noop},
    "tstl-utils":{reloadable:c=>c},seeded_rng:{SeededRng:class{}},
};
const globals = {math:Math, IsServer:yes, ItemShareability:{}, GameRules:{GetGameModeEntity:noop},
    string:{upper:s=>s.toUpperCase(),lower:s=>s.toLowerCase(),sub:(s,i,j)=>s.slice(i-1,j)},
    CreateItem:name=>({name,IsNull:no,SetAbsOrigin:noop,SetPurchaser:noop,SetShareability:noop,SetCombineLocked:noop,
        SetPurchaseTime:noop,SetSellable:noop,SetDroppable:noop,SetActivated:noop,GetMaxLevel:()=>1,EndCooldown:noop})};
function load(file, expose="") {
    const source = fs.readFileSync(path.join(root, "src/vscripts", file+".ts"), "utf8");
    const js = ts.transpile(source+"\n"+expose,{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,experimentalDecorators:true});
    const out = {};
    new Function("exports","require",...Object.keys(globals),js)(out, dep=>deps[path.basename(dep)] ?? {}, ...Object.values(globals));
    return out;
}
function unit(idx, hero=false) {
    return {idx, slots:Array(18).fill(undefined), IsHero:()=>hero, IsNull:no, IsAlive:yes, HasInventory:yes, GetAbsOrigin:noop,
        HasModifier:yes, RemoveModifierByName:noop, CalculateStatBonus(){this.refreshed=true;},
        SetBaseMaxHealth(x){this.hp=Math.trunc(x);}, SetMaxHealth(x){this.hp=Math.trunc(x);}, GetMaxHealth(){return this.hp;},
        SetMaxMana(x){this.mana=Math.trunc(x);}, GetMaxMana(){return this.mana;}, SetMana:noop, SetHealth:noop,
        SetBaseDamageMin(x){this.min=Math.trunc(x);}, SetBaseDamageMax(x){this.max=Math.trunc(x);},
        SetBaseMagicalResistanceValue(x){this.mr=x;},GetBaseMagicalResistanceValue(){return this.mr;},
        SetPhysicalArmorBaseValue(x){this.armor=x;},SetBaseHealthRegen(x){this.regen=x;},SetBaseManaRegen(x){this.mpRegen=x;},
        GetItemInSlot(i){return this.slots[i];}, SwapItems(i,j){[this.slots[i],this.slots[j]]=[this.slots[j],this.slots[i]];},
        AddItem(it){assert.ok(controls.has(idx));it.owner=this;this.slots[this.slots.indexOf(undefined)]=it;}};
}
const {requireNativeStat} = deps.native_stat = load("shared/native_stat");
assert.throws(()=>requireNativeStat(2**31,"attack"),/Unrepresentable/);
assert.throws(()=>requireNativeStat(NaN,"health"),/Unrepresentable/);
const baker = deps.enemy_stat_baker = load("core/enemy_stat_baker");
const gear = load("units/ai/enemy_item_dispenser");
const amon = load("core/amon_director","export {solveWaterFilling3,computeAmonDefenseAndBudget};");
const scratch = [0,0,0];
near(amon.solveWaterFilling3(0.0001,1,1,2,1,1,1,scratch),0.0001);
near(scratch[2],0.00005);
near(amon.solveWaterFilling3(3.125,8,2,1,0.25,0.75,4,scratch),3.125);
near(scratch[2],2.125);
const plan = amon.computeAmonDefenseAndBudget("ACT_BOSS",200,200,0.4,0.4,0.4,0.2,false,scratch);
near(plan.hpBonusPct,180*Math.tanh(200/145));
near(plan.atkBonusPct,135*Math.tanh(200/160));
near(plan.defenseAllocatedBudget+plan.spilledScore,200);
near(plan.voidEvolutionBudget,plan.spilledScore*0.82);
const base = baker.computeEnemyBakedStats({profileId:"NEUTRAL_GAUNTLET",rawHp:172.5,rawDmgMin:3.1,rawDmgMax:6.1,
    rawArmor:17.125,hpScale:1.125,atkScale:1.0125});
near(base.maxHp,172.5*1.125);
near(base.dmgMin,3.1*1.0125);
near(base.dmgMax,6.1*1.0125);
const troop = unit(1);
troop.mr = 0;
baker.commitEnemyBase(troop,base.maxHp,base.dmgMin,base.dmgMax,base.armor,34.125);
assert.equal(troop.hp,194);
baker.bakeRegularEnemyCreepAmonStats(troop,{...plan,round:1},["BONUS"]);
const source = baker.deploymentBase(troop);
near(source.hp,base.maxHp*(1+plan.hpBonusPct/100));
near(source.dmgMin,base.dmgMin*(1+(plan.atkBonusPct+2.5)/100));
near(source.dmgMax,base.dmgMax*(1+(plan.atkBonusPct+2.5)/100));
near(troop.mr,plan.magicResistBonusPct);
near(troop.as,plan.attackSpeedBonus+0.25);
near(UnitStateSoA.spellAmpPct[1],plan.spellAmpBonusPct+0.125);
console.log("PASS encounter inputs, fractional Amon allocation and successive native projections");

const before = {...source,as:troop.as};
UnitStateSoA.bonusAtkRange[1]=7;
gear.setEnemyLoadoutMode("FULL_6");
for (let pass=0;pass<2;pass++) {
    assert.equal(gear.equipEnemyLeaderOrBossLoadout(troop,row.uid,1),3);
    assert.equal(controls.has(1),false);
    assert.equal(troop.slots[15].name,"item_mirror_shield");
    near(source.hp,before.hp+164);
    near(source.mana,130+3.2*12);
    near(source.dmgMin,before.dmgMin+(5+3*3.2)*0.45);
    near(source.dmgMax,before.dmgMax+(5+3*3.2)*0.45);
    near(source.armor,before.armor+3.2*5/6);
    near(troop.as,before.as+16);
    assert.equal(troop.range,7);
    near(troop.regen,1.1+8.2*0.1);
    near(troop.mpRegen,1.25+3.2*0.05);
}
const hero = unit(2,true);
assert.equal(gear.equipEnemyLeaderOrBossLoadout(hero,row.uid,1),3);
assert.equal(hero.refreshed,true);
assert.equal(UnitStateSoA.enemyBase[2],undefined);
row.neutralItems.length=0;
assert.equal(gear.equipEnemyLeaderOrBossLoadout(troop,row.uid,1),2);
near(source.hp,before.hp+100);
near(source.mana,130);
near(troop.as,before.as);
gear.setEnemyLoadoutMode("OFF");
assert.equal(gear.equipEnemyLeaderOrBossLoadout(troop,row.uid,1),0);
for (const key of ["hp","mana","dmgMin","dmgMax","armor"]) near(source[key],before[key]);
near(troop.regen,1.1);
near(troop.mpRegen,1.25);
const replacement = unit(1);
baker.commitEnemyBase(replacement,50.5,0.25,0.75,0,0);
assert.equal(baker.deploymentBase(replacement).beforeGear,undefined);
assert.equal(baker.deploymentBase(replacement).body,replacement);
console.log("PASS normalized stock item grants, active/neutral slots, rebind, hero exclusion, removal and entity reuse");
