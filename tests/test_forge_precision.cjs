// node tests/test_forge_precision.cjs
// Exercise authored TypeScript in memory with small, explicit engine doubles.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const root = "addons/outworld_tavern/";
const source = path => fs.readFileSync(root + path, "utf8");
const script = name => source("src/vscripts/" + name + ".ts");
const slice = (code, a, b) => {
    const start = code.indexOf(a), end = code.indexOf(b, start);
    assert.ok(start >= 0 && end > start, a);
    return code.slice(start, end);
};
const math = Object.assign(Object.create(Math), {huge: Infinity});
const string = {
    find(input, pattern) {
        const re = new RegExp(pattern.replace(/%d/g, "\\d").replace(/%a/g, "a-zA-Z").replace(/%w/g, "a-zA-Z0-9")
            .replace(/%([+.])/g, "\\$1"));
        const idx = input.search(re);
        return idx === -1 ? [] : [idx+1];
    },
    sub: (s, i, j) => s.slice(i - 1, j),
    format(fmt, value) { assert.equal(fmt, "%.0f"); assert.ok(Number.isInteger(value)); return String(value); },
};
function evaluate(code, imports = {}, globals = {}) {
    const output = {};
    const stubs = {
        math, string, table: {sort: xs => xs.sort()}, tonumber: Number, tostring: String,
        $multi: (...xs) => xs, print: () => {}, ...globals,
    };
    const js = ts.transpile(code, {target:ts.ScriptTarget.ES2020, module:ts.ModuleKind.CommonJS});
    new Function("exports", "require", ...Object.keys(stubs), js)(output, name => {
        assert.ok(Object.hasOwn(imports, name), "unexpected dependency " + name);
        return imports[name];
    }, ...Object.values(stubs));
    return output;
}
const rows = source("data/balance/body_forge_specs.jsonl").trim().split("\n").map(line => JSON.parse(line));
const rowsOf = type => rows.filter(r => r.record_type === type);
const byId = rows => Object.fromEntries(rows.map(row => [row.id, row]));
const balance = {
    BALANCE: {
        combat: {numericScale:{combatDivisor:5,attributeDivisor:5,goldDivisor:50,goldSubunitsPerGold:1},
            derivedStats:{hpPerStr:20,manaPerInt:12,speedPerAgi:5,primaryDamage:1,universalDamage:0.45,trainingPerRank:0.4}},
        bodyForge:{forgeFamilies:Array(5), masteryNames:Array(5), masteryThresholds:[10,42], maxScoreTokenBuysPerAct:4,
            epicPityRolls:4, durationAsymptoticHalf:42, specialtyInterval:4},
        director:{milestoneRounds:[7,14,21,28]},
    },
    BODY_FORGE_STAT_SPECS: rowsOf("stat_affix"),
    BODY_FORGE_STAT_MAP: byId(rowsOf("stat_affix")),
    BODY_FORGE_LEGENDARY_SPECS: rowsOf("legendary_effect"),
    BODY_FORGE_KEYSTONE_MAP: byId(rowsOf("keystone")),
};
const numeric = evaluate(script("core/numeric_text"),{
    "../data/balance_generated":balance,"../shared/number_wire":{numberText:String}
});
const {decodeForgeBookmark, encodeForgeBookmark} = evaluate(script("core/body_forge_bookmark"), {
    "../data/balance_generated":balance, "../data/factions_generated":{FACTION_MAP:{HAVEN:{}}},
    "../shared/legacy_relics":{isRuneCast:name=>!name.startsWith("item_")},
    "../shared/native_stat":{NATIVE_HEALTH_FLOAT32_MAX:2147483520}, "./numeric_text":numeric,
});
const old = Array(40).fill("0");
Object.assign(old,{0:"v2",1:"50",2:"7",3:"2",4:"3",5:"4",6:"4",7:"4",8:"50",9:"40",10:"2",
    11:"1.4",12:"2.5",17:"100",18:"112",22:"0.05",25:"",26:"1",28:"",29:"",30:"sven_storm_bolt",
    31:"str=30,mana_regen=20",32:"1",33:"1",34:"17",37:"8",38:"2",39:"3"});
const decode = fields=>decodeForgeBookmark(fields.join("|"), 12);
const saved = decode(old);
assert.equal(saved.error, undefined);
const rec = saved.record;
assert.deepEqual([rec.raw.str,rec.raw.agi,rec.raw.int,rec.raw.atk,rec.raw.atk_speed,rec.raw.hp,rec.raw.mp,rec.raw.hp_regen,rec.raw.mana_regen],
    [0.4,0.6,0.8,0.8,4,10,8,0.4,0.28]);
assert.deepEqual([rec.raw.armor,rec.raw.bat_reduction,rec.raw.gold_gained,rec.raw.xp_gained],[2.5,0.05,2,112]);
assert.deepEqual([rec.freeTokens,rec.preference,rec.masteryMask,rec.scoreTokenBuysUsedInAct],[7,1,17,3]);
for (const n of [30,31,32,38,40]) assert.ok(decode(old.slice(0,n)).record, "valid v2 length " + n);
for (const n of [29,33,37,39,41]) assert.ok(decode(old.concat("0").slice(0,n)).error, "invalid length " + n);
for (const [index, raw] of [[0,"v5"],[1,"1.2"],[2,"-1"],[3,"1.42junk"],[4,"Infinity"],[5,"0x1"],[6,"1e9999"],
    [8,"1e30"],[11,"1e-500"],[18,"32.5"],[26,"13"],[28,"bogus"],[30,"foo,foo"],[31,"str=-2"],
    [31,"str=1,str=2"],[31,"stat_unknown=2"],[31,"str=51"],[32,"9"],[34,"32"],[36,"65536"],[37,"128"],
    [38,"-2"],[39,"5"]]) {
    const copy=old.slice(); copy[index]=raw;
    assert.ok(decode(copy).error, "invalid field " + index + " value " + raw);
}
const legacy=old.slice();legacy[25]="2";legacy[28]="aegis_body";legacy[29]="HAVEN";legacy[37]="128";
const legacySaved=encodeForgeBookmark(decode(legacy).record).split("|");
assert.deepEqual([legacySaved[25],legacySaved[28],legacySaved[29],legacySaved[37]],["2","aegis_body","HAVEN","128"]);
const current=encodeForgeBookmark(rec);
assert.ok(current.startsWith("v4|"));
assert.deepEqual(decodeForgeBookmark(current,12).record,rec);
assert.ok(decodeForgeBookmark(current.slice(0,current.lastIndexOf("|")),12).error);
rec.raw.mana_regen=0.225;
rec.raw.str=1.2345678901234567;
rec.raw.hp_regen=0.00000012;
assert.deepEqual(decodeForgeBookmark(encodeForgeBookmark(rec),12).record,rec);

const engine = script("core/body_forge_engine");
const {Forge} = evaluate(slice(engine,"function makeZeroRawAccum","function makeZeroPickCounts")
    +slice(engine,"function computeAsymptoticCapPct","function computeCommanderTotalSpellAmpPct")
    +"export class Forge { raw=makeZeroRawAccum();cachedEff={};pickCounts={};defensivePickCount=0;\n"
    +slice(engine,"    public RecomputeEffectiveStats()","    public GetCommanderEffectiveStats()")
    +slice(engine,"    private applyStatGrantToRaw(","    private applyLegendaryGrantToRaw(")+"}",
    {},{...numeric,...balance,getCfg:()=>balance.BALANCE.bodyForge, ForgeCat:{STAT_SPEC_MAP:balance.BODY_FORGE_STAT_MAP,
        LEGENDARY_SPEC_MAP:byId(balance.BODY_FORGE_LEGENDARY_SPECS)}});
const forge = new Forge();
for(let i=0;i<10;i++) forge.applyStatGrantToRaw({}, "mana_regen", 0.225, false);
forge.applyStatGrantToRaw({}, "hp_regen", 0.2, false);
forge.applyStatGrantToRaw({}, "str", 0.4, false);
forge.applyStatGrantToRaw({}, "buff_duration", 42, false);
const eff=forge.RecomputeEffectiveStats();
assert.equal(eff.manaRegen,2.25);assert.equal(eff.hpRegen,0.2);assert.equal(eff.str,0.4);
assert.ok(Math.abs(eff.buffDurPct - 32.5)<1e-12);
assert.equal(numeric.goldText(14),"14");

const curves = evaluate(script("shared/attr_damage_scaling_shared"),{"./attr_damage_scaling_generated":{
    ATTR_DIVISOR_GEN:5, ATTR_SCALING_WEIGHTS_GEN:{prim:1,off:0.35,univ:0.62},
    ATTR_SPELL_AMP_CURVE_GEN:{beta:85,k1:112,alpha:62,gamma:1.48,k2:1420,delta:0.52},
    ATTR_ITEM_POTENCY_CURVE_GEN:{beta:75,k1:99,alpha:40.75,gamma:1.14,k2:1350,delta:0.52},
}});
assert.equal(curves.computeHeroCurveInput(0,1,0.6,0.6),7.1);
const S = Object.fromEntries(["scalingStr","scalingAgi","scalingInt","attrSpellAmpFrac","attrItemPotencyFrac","buildRevision"].map(k=>[k,{}]));
const {commitAttributeBonuses}=evaluate(script("core/attribute_bonus_ledger"),{
    "./ability_amounts":{}, "../data/balance_generated":balance, "./numeric_text":numeric, "../items/ot_timewarped_common":{},
    "../shared/equipment_slots":{ACTIVE_ITEM_SLOTS:[0,1,2,3,4,5,6,7,8,15,16]},
    "../shared/attr_damage_scaling_shared":curves, "../shared/item_base_values_generated":{ITEM_BASE_VALUES:{ring:{bonus_all_stats:0.6}}},
    "./unit_state_soa":{UnitStateSoA:S,uEntIdx:()=>1},
},{IsServer:()=>true});
const hero={IsNull:()=>false,GetPrimaryAttribute:()=>0,HasModifier:()=>false,FindAbilityByName:()=>null,
    GetAbilityCount:()=>0,GetItemInSlot:i=>i===16?{IsNull:()=>false,GetAbilityName:()=>"ring"}:null};
for(let i=0;i<2;++i) commitAttributeBonuses(hero,0.4,0,0);
assert.deepEqual([S.scalingStr[1],S.scalingAgi[1],S.scalingInt[1]],[1,0.6,0.6]);
assert.equal(S.attrSpellAmpFrac[1],curves.evalAttrSpellAmpPct(7.1)/100);
assert.notEqual(S.attrSpellAmpFrac[1]*100,Math.round(S.attrSpellAmpFrac[1]*100));
const potency=S.attrItemPotencyFrac[1];
commitAttributeBonuses(hero,0.4,0,0,true);
assert.equal(S.attrSpellAmpFrac[1],0);assert.equal(S.attrItemPotencyFrac[1],potency);
hero.GetItemInSlot=()=>null;
commitAttributeBonuses(hero,0,0,0);
assert.equal(S.attrItemPotencyFrac[1],0);
console.log("Forge awards, strict v2/v3 import, ledger replacement and F5 precision passed.");

// A missing, stale or damaged record must never enter the armory transaction.
const playtest = script("game/playtest_and_bench");
const {migrateDruidKit,sanitizeBookmarkSlot,validBookmarkDraft,validBookmarkStacks,validBookmarkCounters}=evaluate("export "+
    slice(playtest,"function migrateDruidKit(", "/** Reorder the original bar")+"export "+
    slice(playtest,"function sanitizeBookmarkSlot(", "function restoreSignatureSlot(")+"export "+
    slice(playtest,"function validBookmarkDraft(", "function validBookmarkStacks(")+"export "+
    slice(playtest,"function validBookmarkStacks(", "/** Missing fields")+"export "+
    slice(playtest,"function validBookmarkCounters(", "export function SaveBuildBookmark("),{},
    {BALANCE:{omg:{abilityLoot:{rerollCap:3,rerollGold:[1,2]}},bodyForge:{customHeroXpTable:Array(30)},
        director:{milestoneRounds:[7,14,21,28]}},Catalog:{MAX_ROUNDS:34},
        OVERHAUL_BY_ID_GEN:{axe:{},axe_whetstone:{vals:{max_stacks:100}}}});
assert.equal(sanitizeBookmarkSlot("slot_1"),"slot_1");
assert.equal(sanitizeBookmarkSlot("bad slot!"),undefined);
assert.ok(validBookmarkStacks("") && validBookmarkStacks("axe=3") && validBookmarkStacks("axe_whetstone=100"));
for(const bad of ["unknown=1","axe=3.1","axe=2e3","axe=-1","axe=0","axe=2147483648","axe=2,axe=3","axe=3,","axe_whetstone=101"])
    assert.ok(!validBookmarkStacks(bad));
for(const draft of ["reward,0,0,0,0,0","reward,2,2147483646,1,1,0,lina_dragon_slave,retired_skill"])
    assert.ok(validBookmarkDraft(draft));
for(const draft of ["", "reward,1,1,1,1", "reward,35,0,0,0,0", "reward,2,3e4,0,1,0", "reward,1,1,1,4,0",
    "reward,1,2,3,2,3", "reward,1,1,1,1,0,foo,foo", "reward,1,1,1,1,0,foo,"])
    assert.ok(!validBookmarkDraft(draft));
const oldDruid=(displaced=false,swapped=false)=>[
    {sid:swapped?"INNATE_2":"INNATE_0",ab:"lone_druid_spirit_bear",varId:"lone_druid_spirit_bear:M07"},
    {sid:swapped?"INNATE_0":"INNATE_2",ab:"other_passive",varId:""},
    {sid:"BASIC_2",ab:displaced?"draft":"lone_druid_spirit_link",varId:displaced?"draft:M14":"lone_druid_spirit_link:M14"},
    {sid:"BASIC_1",ab:"lone_druid_savage_roar",varId:""},
    {sid:"BASIC_0",ab:"lone_druid_entangle",varId:""},
];
let druid=oldDruid();
assert.equal(migrateDruidKit(druid,"INNATE_0"),"BASIC_2");
assert.deepEqual(druid.map(e=>e.sid),["BASIC_2","INNATE_2","INNATE_0","BASIC_1","BASIC_0"]);
assert.equal(druid[0].varId,"lone_druid_spirit_bear:M07");
assert.equal(druid[2].varId,"lone_druid_spirit_link:M14");
assert.equal(migrateDruidKit(oldDruid(),"BASIC_2"),"INNATE_0");
assert.equal(migrateDruidKit(oldDruid(false,true),"INNATE_0"),"INNATE_2");
const converted=JSON.stringify(druid);
assert.equal(migrateDruidKit(druid,"BASIC_2"),"BASIC_2");
assert.equal(JSON.stringify(druid),converted);
druid=oldDruid(true);
assert.equal(migrateDruidKit(druid,"INNATE_0"),"");
assert.deepEqual(druid[0],{sid:"INNATE_0",ab:"lone_druid_spirit_link",varId:""});
assert.deepEqual(druid[2],{sid:"BASIC_2",ab:"draft",varId:"draft:M14"});
assert.equal(migrateDruidKit(oldDruid(true),"BASIC_2"),"BASIC_2");
console.log("Draft preflight and legacy Druid kit, mutation and signature migration passed.");
let pending;
let attempts = 0;
const legacyForge = old.join("|");
const table = {"1_round":1,"1_forge":legacyForge};
const gm = {
    isSandboxMode:true,aegis:{},phase:"PREP",round:1,bookmarkLoadSeq:0,runSeed:1,usedActBossUids:[],
    abilityLoot:{HasPendingInstall:()=>false,ReadyRevision:()=>0},
    bodyForge:{DecodeBookmark:text=>decodeForgeBookmark(text,12),BookmarkStamp:()=>"0"},
    armory:{IsImportingBookmark:()=>false,GetPracticeLoanName:()=>"",Stamp:()=>({}),Matches:()=>true,
        BeginBookmarkImport:()=>{attempts++;return false;}},
    IsCommanderReady:()=>false,precacheQueue:{EnsureUnitsReady:(_,done)=>{pending=done;}}
};
const loadDeps = {
    Store:{snapshot:()=>table},sanitizeBookmarkSlot,fmt:s=>s,hasValidAbilityKv:()=>true,hasValidItemKv:()=>true,
    isExcludedArmoryItem:()=>false,BLESSING_SPEC_BY_ITEM:{},BossRelics:{isBossRelic:()=>false},
    validBookmarkCounters,validBookmarkStacks,validBookmarkDraft,splitNonEmpty:()=>[],
    parseRelicBookmark:()=>({pruned:0}), BALANCE:{...balance.BALANCE,bodyForge:{customHeroXpTable:Array(30)},
        omg:{abilityLoot:{rerollCap:3,rerollGold:[1,2]}}},
    Catalog:{MAX_ROUNDS:34,COMMANDER_BY_UID:{},normalizeEdictId:id=>id},
    Rotation:{readBookmarkDraw:()=>undefined},Bridge:{isRegisteredCommander:()=>true,normalizeCommanderHeroNpc:v=>v},
    string:{...string,lower:s=>s.toLowerCase()}
};
const {LoadBuildBookmark}=evaluate(
    slice(playtest,"const BUILD_FIELDS", "export function SaveBuildBookmark")+
    slice(playtest,"export function LoadBuildBookmark","export function ListBuildBookmarks"),{},loadDeps);
LoadBuildBookmark(gm); assert.equal(typeof pending,"function");
gm.runSeed++; pending(); assert.equal(attempts,0);
LoadBuildBookmark(gm); gm.revOmgUpgrades=2; pending(); assert.equal(attempts,0);
LoadBuildBookmark(gm); gm.abilityLoot.HasPendingInstall=()=>true; pending(); assert.equal(attempts,0);
gm.abilityLoot.HasPendingInstall=()=>false;
LoadBuildBookmark(gm); pending(); assert.equal(attempts,1);
pending=undefined;
// Strict v3 forge without omg kit or malformed forge must be rejected (SAVE-04).
table["1_forge"]=current; LoadBuildBookmark(gm); assert.equal(pending,undefined);
table["1_forge"]="v3|bad"; LoadBuildBookmark(gm); assert.equal(pending,undefined);
table["1_forge"]="";table["1_record_version"]="v3"; LoadBuildBookmark(gm); assert.equal(pending,undefined);
delete table["1_record_version"];delete table["1_forge"];
// Bare round with zero gear/hero/omg must be rejected (P1-06).
LoadBuildBookmark(gm); assert.equal(pending,undefined);
// Valid equipment-only legacy record still imports.
table["1_armory"]="-1:0:item_boots";
LoadBuildBookmark(gm); assert.equal(typeof pending,"function"); pending(); assert.equal(attempts,2); // equipment-only compatibility

// Exercise the actual preflight-to-kit callback with a fresh Druid. Stop
// the fake transaction just before ownership and progression would commit.
const heroName="npc_dota_hero_lone_druid";
const strictRecord=Object.fromEntries(Object.entries({
    record_version:"v3",hero:heroName,cmd_uid:"CM023",oh_stacks:"",ability_loot:"reward,0,0,0,0,0",
    sig:"INNATE_0",armory:"",sets:"",forge:current,round:"1",aegis_charges:"1",aegis_last_settled:"0",
    aegis_last_spend:"0",last_edict_round:"0",last_edicts:"",carried_edict:"",finale:"",lv:"2",forge_round:"1",
}).map(([key,v])=>["1_"+key,v]));
let restored,rollbacks=0;
const parseVariant=id=>id?{baseAbilityName:id.split(":")[0],mutatorIdx:Number(id.split(":M")[1])}:undefined;
const {LoadBuildBookmark:loadDruid}=evaluate(
    slice(playtest,"const BOOKMARK_OMG_SLOTS", "function sanitizeBookmarkSlot")+
    slice(playtest,"function restoreSignatureSlot", "function hasValidAbilityKv")+
    slice(playtest,"const BUILD_FIELDS", "export function SaveBuildBookmark")+
    slice(playtest,"export function LoadBuildBookmark","export function ListBuildBookmarks"),{},{
        Store:{snapshot:()=>strictRecord},sanitizeBookmarkSlot,hasValidAbilityKv:()=>true,hasValidItemKv:()=>true,
        isExcludedArmoryItem:()=>false,BLESSING_SPEC_BY_ITEM:{},BossRelics:{isBossRelic:()=>false},
        OVERHAUL_BY_ID_GEN:{axe_whetstone:{vals:{max_stacks:100}}},
        parseRelicBookmark:()=>({pruned:0}), BALANCE:{...balance.BALANCE,bodyForge:{customHeroXpTable:Array(30)},
            omg:{abilityLoot:{rerollCap:3,rerollGold:[1,2]}}},
        Catalog:{MAX_ROUNDS:34,COMMANDER_BY_UID:{CM023:{heroNpc:heroName}},normalizeEdictId:id=>id,EDICT_SPECS:{}},
        Rotation:{readBookmarkDraw:()=>undefined},Bridge:{isRegisteredCommander:name=>name===heroName,normalizeCommanderHeroNpc:v=>v},
        MutCat:{migrateMutationVariantId:v=>v,parseMutationVariantId:parseVariant,
            getMutationVariantById:id=>id.endsWith(":M02")?undefined:parseVariant(id),isMutatorAllowedInPool:()=>true},
        collectOfferBuild:()=>({}),OMG_ABILITY_MAP:{},OverhaulHooks:{},string:{...string,lower:s=>s.toLowerCase()},
        recoverCommander:()=>{rollbacks++;},GC:{GD:{SanctuaryPrep:{CaptureCommanderPrepBaselineItemsOnly(){}},
            CmdLife:{SelectCommanderHero(host,id,done,guard){
                assert.equal(id,"CM023");assert.ok(guard());
                host.commanderHero={GetUnitName:()=>heroName,GetLevel:()=>2};
                host.IsCommanderReady=()=>true;
                done();
            }}}},
    });
function applyDruid(replaced=false) {
    let sig="ULT_0";
    const saved=[...oldDruid(replaced),{sid:"ULT_0",ab:"lone_druid_true_form",varId:""}];
    if(replaced) saved[0].varId="lone_druid_spirit_bear:M02"; // no longer compatible
    strictRecord["1_omg"]=saved.map(entry=>[entry.sid,entry.ab,entry.varId].join(":")).join(",");
    const initial={INNATE_0:"lone_druid_spirit_link",BASIC_0:"lone_druid_entangle",BASIC_1:"lone_druid_spirit_bear",
        BASIC_2:"lone_druid_savage_roar",ULT_0:"lone_druid_true_form"};
    const slots={};
    const host={...gm,precacheQueue:{EnsureUnitsReady:(_,done)=>done()},withBatchBuildSync:f=>f(),
        armory:{...gm.armory,BeginBookmarkImport:()=>true,FinishBookmarkImport:(_,install)=>{
            assert.ok(install());restored={slots,sig};return false;
        }},
        omg:{ResetForNewRun(){},BindCommanderHero(){},SyncCommanderProgression(){},VerifyNativeBarIntegrity:()=>true,
            GetCommanderBazaarSlotStates:()=>Object.keys({...initial,...slots}).map(slotId=>({slotId,unlocked:true,
                birthAbility:initial[slotId],baseAbility:slots[slotId]?.ab??initial[slotId],variantId:slots[slotId]?.id??""})),
            EquipBookmarkSlot(slot,ab,id){slots[slot]={ab,id};return true;},
            GetSignatureSlotId:()=>sig,SetSignatureSlot:id=>sig=sig===id?"":id}};
    loadDruid(host);
}
// Verify generated Spirit Bear compatibility mask excludes unusable M02 and M23 (P3-02).
const omgMut = evaluate(script("shared/omg_mutation_shared"), {
    "./client_modifier_tuning_generated": evaluate(script("shared/client_modifier_tuning_generated")),
    "./mutator_sources": evaluate(script("shared/mutator_sources")),
    "./ability_mutator_pools_generated": evaluate(script("shared/ability_mutator_pools_generated")),
});
const birthGen = source("src/vscripts/data/hero_birth_generated.ts");
const bearMaskMatch = birthGen.match(/"lone_druid_spirit_bear":\s*\{[^}]*compatMask:\s*(\d+)/);
assert.ok(bearMaskMatch, "generated lone_druid_spirit_bear compatMask present");
const bearMask = Number(bearMaskMatch[1]);
assert.notEqual(bearMask & omgMut.OtCompatTag.BAN_REPLAY_CLONE, 0, "BAN_REPLAY_CLONE (1 << 23) must be set on lone_druid_spirit_bear");
assert.notEqual(bearMask & omgMut.OtCompatTag.SUMMON_UNIT, 0, "SUMMON_UNIT (1 << 11) must be set on lone_druid_spirit_bear");
assert.equal(omgMut.isMutatorCompatible(bearMask, omgMut.OT_ABILITY_MUTATOR_BY_ID.M02, "lone_druid_spirit_bear"), false, "M02 must be excluded from lone_druid_spirit_bear");
assert.equal(omgMut.isMutatorCompatible(bearMask, omgMut.OT_ABILITY_MUTATOR_BY_ID.M23, "lone_druid_spirit_bear"), false, "M23 must be excluded from lone_druid_spirit_bear");
applyDruid();
assert.equal(rollbacks,1);assert.equal(restored.sig,"BASIC_2");
assert.deepEqual(restored.slots.BASIC_2,{ab:"lone_druid_spirit_bear",id:"lone_druid_spirit_bear:M07"});
assert.deepEqual(restored.slots.INNATE_0,{ab:"lone_druid_spirit_link",id:"lone_druid_spirit_link:M14"});
applyDruid(true);
assert.equal(rollbacks,2);assert.equal(restored.sig,"");
assert.deepEqual(restored.slots.BASIC_2,{ab:"draft",id:"draft:M14"});
assert.deepEqual(restored.slots.INNATE_0,{ab:"lone_druid_spirit_link",id:undefined});
for(const [field,bad] of [["last_edicts","missing"],["carried_edict","missing"],["ability_loot","reward,0,0,0,,0"]]) {
    const key="1_"+field;
    const old=strictRecord[key];strictRecord[key]=bad;
    applyDruid();assert.equal(rollbacks,2);
    strictRecord[key]=old;
}

const {Batch}=evaluate("export class Batch {"+
    slice(script("GameMode"),"    public withBatchBuildSync<","    private syncCombatDiscreteTransitions")+"}",
    {},{CombatFlow:{RefreshCommanderModifiers:()=>assert.fail("partial build publication")},
        NetDoors:{FlushNetTables:()=>assert.fail("partial armory publication")}});
const batch=Object.assign(new Batch(),{batchBuildSyncDepth:0,batchBuildSyncPending:false,batchArmoryFlushPending:false});
const fail=()=>{batch.batchArmoryFlushPending=batch.batchBuildSyncPending=true;return false;};
assert.equal(batch.withBatchBuildSync(fail,success=>success),false);
assert.throws(()=>batch.withBatchBuildSync(()=>{fail();throw Error("broken native operation");}));
assert.deepEqual([batch.batchBuildSyncDepth,batch.batchBuildSyncPending,batch.batchArmoryFlushPending],[0,false,false]);

class Relics {Restore(){} Equipped(){return [];}}
const {Armory}=evaluate("export class Armory {"+
    slice(script("core/squad_armory_manager"),"    public FinishBookmarkImport(","    private syncCommanderNetTableIfDirty(")+"}",
    {},{
        BLESSING_SPECS:[{mod:"old",bit:1},{mod:"new",bit:2}],SET_ATTACH_ORDER_SLOTS:[0],
        CmdRelics:{CommanderRelics:Relics},CommanderRelics:Relics,syncCommanderSlot15TpOverride:()=>{},recalcHeroStatsIfCapable:()=>{},
    });
for (const mode of ["success","binding failed","skill failed","native exception"]) {
    const mods=new Set(["old"]);
    const item={IsNull:()=>false,entindex:()=>3,SetCombineLocked:()=>{}};
    const hero={HasModifier:id=>mods.has(id),RemoveModifierByName:id=>mods.delete(id),
        AddNewModifier:(_,__,id)=>{mods.add(id);return item;},GetItemInSlot:()=>item};
    const oldSets={GetActiveSetIndex:()=>0,ReconcileAllInactiveSets:()=>{}},newSets={...oldSets};
    const oldChest=[],newChest=[{}],previous=new Relics();
    let rolledBack=0;
    const armory=Object.assign(new Armory(), {
        bookmarkStage:{sets:newSets,original:[],equipped:{0:{uid:27}},chest:newChest,blessings:1,incomingBlessings:2},
        itemSets:oldSets,relics:previous,warChest:oldChest,
        importing:true,mutationDepth:0,commanderBlessingMask:1,suppressCombinePropagation:false,
        resolveCommander:()=>hero,createAndAttachVaultItem:()=>item,uidByEntIndex:{3:27},bindRelicSelection:()=>mode!=="binding failed",
        DetachCommanderItemsForSwap:()=>{},SyncCarrierConsumedModifiers:()=>mods.add("old"),
        ReattachCommanderItemsAfterSwap:()=>rolledBack++, reconcileCommanderHero:()=>{},mirrorCommanderIntoActiveSet:()=>{},
        buildOwnedItemPool:()=>({}),MarkAllCarriersDirty:()=>{}
    });
    const result=armory.FinishBookmarkImport({},()=>{
        assert.equal(armory.itemSets,oldSets);
        assert.equal(armory.warChest,oldChest);
        if(mode==="native exception")throw Error("native exception");
        return mode!=="skill failed";
    });
    assert.equal(result,mode==="success");assert.equal(rolledBack,result?0:1);
    assert.deepEqual([armory.importing,armory.mutationDepth,armory.suppressCombinePropagation],[false,0,false]);
    assert.deepEqual([...mods],[result?"new":"old"]);
    assert.equal(armory.commanderBlessingMask,result?2:1);
    assert.equal(armory.itemSets,result?newSets:oldSets);
    assert.equal(armory.warChest,result?newChest:oldChest);
    if(!result)assert.equal(armory.relics,previous);
}

const extra = source("src/panorama/shared/extra_stats_shared.ts");
const {computeExtraStatsSnapshot}=evaluate(extra,{
    "./hud_catalog":{ITEM_UI_MAP:{}}, "../../vscripts/shared/attr_damage_scaling_shared":curves,
    "./ui_helpers":{cleanEngineFloat32:v=>v,escHtml:v=>v,fmtNum:String,parseStatNumber:Number}
});
const stats=computeExtraStatsSnapshot({forge:{cmd_bonus_armor:-0.125,cmd_total_armor:4.875,cmd_mr_pct:-1.25,
    cmd_attack_lifesteal_pct:0.125,cmd_spell_lifesteal_pct:6.4}});
assert.equal(stats.cells[4].valueText,"-0.125");assert.equal(stats.cells[5].valueText,"-1.25%");
assert.ok(stats.cells[14].valueText.includes("0.125%")&&stats.cells[14].valueText.includes("6.4%"));
assert.ok(stats.tooltipBodyHtml.includes("4.875"));
console.log("Stale import, failed native attachment, exact armor and both lifesteal displays passed.");
