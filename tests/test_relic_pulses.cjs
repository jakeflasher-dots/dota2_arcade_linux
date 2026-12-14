// node tests/test_relic_pulses.cjs
// Exercise the real relic binding, deployment, pulse and retirement code with synthetic Dota bodies.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const root = path.resolve(__dirname, "../addons/outworld_tavern");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const source = name => read("src/vscripts/" + name + ".ts");
function section(file, first, last) {
    const text = source(file);
    const start = text.indexOf(first);
    const end = text.indexOf(last, start);
    assert.ok(start >= 0 && end > start, first);
    return text.slice(start, end);
}
function load(text, deps = {}) {
    const js = ts.transpile(text, {
        target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, experimentalDecorators: true,
    });
    const exports = {};
    new Function("exports", "require", ...Object.keys(deps), js)(
        exports, key => imports[path.basename(key)] ?? {}, ...Object.values(deps));
    return exports;
}

const noop = () => {};
const hooks = {}, frames = [], retired = [];
const state = { relicBindings: {}, legacyRelicFlags: {} };
const UnitFlag = { IS_COMMANDER: 1, IS_ENEMY_LEADER: 2, DEFEATED: 4, BANISHED: 8, AMBUSH_DORMANT: 16 };
const UnitFlag2 = { MIRAGE_CLONE: 1 };
const hasEntFlag = (u, bits) => !!(u.flags & bits);
const uEntIdx = u => u.idx;
// Use the very same dimensional normalization as the generator, including
// the independent boss overrides. Keep the fixture independent of build output.
const {rows, params, minPulseIntervalSec} = JSON.parse(require("node:child_process").execFileSync(
    "python", ["-B", "-c", `
import json, sys, tomllib
sys.path.insert(0,"scripts")
from tavern.item_units import relic_value
with open("data/balance/body_forge.toml","rb") as file:
    interval=tomllib.load(file)["server"]["minPulseIntervalSec"]
with open("data/items/boss_relics.json") as file:
    catalog=json.load(file)["relics"]
with open("data/balance/body_forge_specs.jsonl") as file:
    specs={r["id"]:r["params"] for r in map(json.loads,file) if r["record_type"]=="keystone"}
def normalize(row):
    return {k:relic_value(k,v) for k,v in row.items()}
rows=[]
params={}
for uid in ("BR001","BR003","BR029"):
    item=next(r for r in catalog if r["relicUid"]==uid)
    item.update(legacy=True,itemName="item_ot_boss_"+item["id"],bossOverrides=normalize(item.get("bossOverrides",{})))
    params[item["itemName"]]=normalize(specs[item["id"]])
    rows.append(item)
print(json.dumps(dict(rows=rows,params=params,minPulseIntervalSec=interval)))
`], {cwd:root,encoding:"utf8"}));
const [aegis, tread, other] = rows;
const imports = {
    unit_state_soa: { UnitStateSoA: state, uEntIdx, UnitFlag, UnitFlag2, hasEntFlag,
        hasEntFlag2: (u, bits) => !!(u.flags2 & bits), safeRemoveManagedItem: item => retired.push(item) },
    boss_relics: { BOSS_RELICS: rows, BOSS_RELIC_BY_ITEM: Object.fromEntries(rows.map(r => [r.itemName, r])) },
    dota_ts_adapter: { BaseItem: class {}, registerAbilityClass: noop, registerModifier: () => noop },
    overhaul_hooks_bridge: { OverhaulHooks: {} },
    item_base_values_generated: { ITEM_BASE_VALUES: params },
    item_potency_specials_shared: { lookupItemPotencyKeySpec: noop },
    ot_relic_core: { Relic: class {} },
    ot_timewarped_common: { IS_SRV: true, registerRoundBoundaryHook: (key, fn) => { hooks[key] = fn; },
        getItemEventHub: noop, resolveStrongIllusionPotencyFracs: () => [0, 0] },
};
Object.assign(global, {
    math: Math, pairs: Object.entries, IsServer: () => true,
    GameRules: { GetGameModeEntity: () => ({ SetContextThink: (_, fn) => frames.push(fn) }) },
    CreateItem: name => ({ name, SetOwner(u) { this.owner = u; }, IsNull: () => false,
        SetAbsOrigin: noop, SetDroppable: noop, SetSellable: noop, SetShareability: noop, NumModifiersUsingAbility: () => 0 }),
    ItemShareability: {}, DotaTeam: { GOODGUYS: 2, BADGUYS: 3 }, DamageTypes: { MAGICAL: 1 },
    UnitTargetTeam: {}, UnitTargetType: { HERO: 1, BASIC: 2 }, UnitTargetFlags: {}, FindOrder: {},
    FindUnitsInRadius: () => [{ IsNull: () => false, IsAlive: () => true, AddNewModifier: noop }],
});

const Relic = imports.legacy_relics = load(source("shared/legacy_relics"));
const { bindBossRelics, finishRelicStage, releaseBossRelics } = load(source("items/ot_boss_relics"));
const commit = Relic.commitRelicPulses;
const boundary = hooks.boss_relics;
class BaseModifier {
    intervals = [];
    GetParent() { return this.unit; }
    IsNull() { return !!this.destroyed; }
    Destroy() { this.destroyed = true; this.OnDestroy?.(); }
    StartIntervalThink(sec) { this.intervals.push(sec); }
    SetHasCustomTransmitterData() {}
}
const mods = load(section("modifiers/ot_omg_modifiers", "export function pulseLegacyRelic(",
    "@registerModifier(MOD_FILE)\nexport class modifier_ot_keystone_armor_verdict_shred "), {
    Relic, Soa: { UnitStateSoA: state, UnitFlag, UnitFlag2, hasEntFlag, uEntIdx },
    UnitStateSoA: state, UnitFlag, hasEntFlag, uEntIdx,
    Wire: { packTransmitterNumbers: x => x, unpackNumbers: x => x },
    M: {
        emptyKv: {},
        legacyChild: id => ["giant_tread","interlaced","mana_ward","fury_body"].includes(id) ? "modifier_ot_keystone_"+id : undefined,
        isLiveCombatPhaseOnServer: u => u.inCombat,
        hasPrepFreePracticeOnUnit: u => !u.inCombat,
        getServerEventHub: () => ({ addShield: (u, value) => u.shields.push(value) }),
    },
    registerModifier: () => noop, MOD_FILE: "", BaseModifier, OtPermanentHiddenModifier: BaseModifier,
    isLiveCombatPhaseOnServer: u => u.inCombat, hasPrepFreePracticeOnUnit: u => !u.inCombat,
    getServerEventHub: () => ({ addShield: (u, value) => u.shields.push(value) }),
    dealEchoItemDamage: (u, _, item, value, type) => {
        assert.equal(item.owner, u);
        assert.equal(type, DamageTypes.MAGICAL);
        u.hits.push(value);
    },
    Tw: {
        dealEchoItemDamage: (u, _, item, value, type) => {
            assert.equal(item.owner, u);
            assert.equal(type, DamageTypes.MAGICAL);
            u.hits.push(value);
        },
    },
});
const { Clock } = load("export class Clock {" +
    section("core/body_forge_engine", "public OnCombatRoundResetTimers(", "public BuildPostRoundRewardChoices(") +
    "}", { getCfg: () => ({minPulseIntervalSec}), Relic, UnitFlag, hasEntFlag, pulseLegacyRelic: mods.pulseLegacyRelic });
const stompMod = "modifier_ot_keystone_giant_tread";
function wearer(idx, kind, hp, str) {
    const boss = kind === "boss";
    return {
        idx, hp, str, flags: boss ? UnitFlag.IS_ENEMY_LEADER : kind === "cmd" ? UnitFlag.IS_COMMANDER : 0,
        flags2: kind === "mirror" ? UnitFlag2.MIRAGE_CLONE : 0, alive: true, inCombat: false,
        mods: {}, reads: [0, 0], hits: [], shields: [],
        IsIllusion: () => false, IsHero: () => !boss, IsRealHero: () => !boss, IsNull: () => false,
        IsAlive() { return this.alive; }, IsMuted() { return !!this.muted; },
        PassivesDisabled: () => false, GetAbsOrigin: () => ({}),
        GetUnitName: () => boss ? "npc_ot_u_eb001" : "npc_dota_hero_axe",
        GetTeamNumber: () => kind === "cmd" ? DotaTeam.GOODGUYS : DotaTeam.BADGUYS,
        GetMaxHealth() { this.reads[0]++; return this.hp; },
        GetStrength() { assert.ok(!boss); this.reads[1]++; return this.str; },
        AddNewModifier(_, __, name, data) {
            const m = Object.assign(new mods[name](), { unit: this });
            this.mods[name] = m;
            m.OnCreated?.(data);
            return m;
        },
        FindModifierByName(name) { return this.mods[name]; },
        HasModifier(name) { return !!this.mods[name]; },
        RemoveModifierByName(name) { this.mods[name]?.Destroy(); delete this.mods[name]; },
    };
}
const binding = u => state.relicBindings[u.idx];
const equip = (u, powers = [aegis, tread]) => assert.ok(bindBossRelics(u, powers));
const deploy = u => { u.inCombat = true; commit(u); };
const amount = (hp, str, boss = false) => {
    const shield = { ...params[aegis.itemName], ...(boss && aegis.bossOverrides) };
    const stomp = { ...params[tread.itemName], ...(boss && tread.bossOverrides) };
    return {
        shield: hp * shield.shieldMaxHpPct * 0.01 + shield.shieldFlat,
        stomp: (str * stomp.strDmgPct + hp * stomp.maxHpDmgPct) * 0.01,
    };
};
assert.deepEqual(amount(500, 20), { shield: 124, stomp: 66.5 });
const fire = u => {
    u.mods[stompMod].OnIntervalThink();
    binding(u).powers.aegis_body.modifier.OnIntervalThink();
};

const cmd = wearer(1, "cmd", 1000, 50);
const gm = { IsCommanderReady: () => true, commanderHero: cmd };
const clock = new Clock();
clock.HasKeystone = id => !!binding(cmd)?.powers[id];
const tick = now => clock.TickActiveCombatPulses(gm, now);
const delay = params[aegis.itemName].firstPulseDelaySec;
const period = params[aegis.itemName].pulseIntervalSec;
const interval = params[tread.itemName].pulseIntervalSec;
equip(cmd);
assert.deepEqual(cmd.reads, [0, 0]);
assert.deepEqual(cmd.mods[stompMod].intervals, []);
// Each pair gives the final engine values after prep and includes Giant Tread's health bonus.
for (const [change, hp, str] of [["reference", 500, 20], ["fractional", 91.9, 4.2], ["initial", 1000, 50], ["equipment", 1670, 60],
    ["reforge", 2024, 69], ["level", 2131, 72]]) {
    cmd.hp = hp;
    cmd.str = str;
    const before = cmd.reads.slice();
    equip(cmd);
    assert.deepEqual(cmd.reads, before, change);
    boundary(true);
    clock.OnCombatRoundResetTimers(20);
    deploy(cmd);
    const { shield, stomp } = amount(hp, str);
    const after = [before[0] + 1, before[1] + 1];
    assert.deepEqual(cmd.reads, after, change);
    assert.equal(binding(cmd).pulseMaxHp, hp);
    assert.equal(binding(cmd).stompStrength, str);
    const pulse = cmd.mods[stompMod];
    assert.deepEqual(pulse.intervals, [interval]);
    cmd.hp *= 2;
    cmd.str += 77;
    tick(20 + delay - 0.01);
    assert.deepEqual(cmd.shields, []);
    tick(20 + delay);
    pulse.OnIntervalThink();
    cmd.alive = false;
    pulse.OnIntervalThink();
    tick(20 + delay + period);
    cmd.alive = true; // An intercepted lethal hit or revival keeps the binding.
    finishRelicStage();
    commit(cmd);
    tick(20 + delay + period);
    pulse.OnIntervalThink();
    assert.deepEqual(cmd.shields, [shield, shield]);
    assert.deepEqual(cmd.hits, [stomp, stomp]);
    assert.deepEqual(pulse.intervals, [interval]);
    assert.deepEqual(cmd.reads, after, change);
    boundary(false);
    assert.ok(pulse.IsNull());
    assert.equal(binding(cmd), undefined);
    cmd.inCombat = false;
    cmd.hits.length = cmd.shields.length = 0;
}

const mirror = wearer(2, "mirror", 12000, 50);
const leader = wearer(3, "boss", 270000);
const twin = wearer(4, "boss", 160000);
boundary(true);
for (const u of [mirror, leader, twin]) {
    equip(u);
    const { shield, stomp } = amount(u.hp, u.str ?? 0, u !== mirror);
    deploy(u);
    u.hp += 11000;
    u.muted = true;
    fire(u);
    u.muted = false;
    fire(u);
    fire(u);
    assert.deepEqual(u.shields, [shield, shield]);
    assert.deepEqual(u.hits, [stomp, stomp]);
}
assert.deepEqual(mirror.reads, [1, 1]);
for (const u of [leader, twin]) assert.deepEqual(u.reads, [1, 0]);
assert.notEqual(binding(leader).powers.giant_tread.source, binding(twin).powers.giant_tread.source);
leader.alive = false;
releaseBossRelics(leader);
const next = wearer(leader.idx, "boss", 300000);
equip(next);
commit(leader);
assert.equal(binding(next).pulseMaxHp, undefined);
deploy(next);
fire(next);
assert.deepEqual(next.hits, [amount(next.hp, 0, true).stomp]);
assert.deepEqual(next.shields, [amount(next.hp, 0, true).shield]);
assert.equal(binding(twin).pulseMaxHp, 160000);
boundary(false);
assert.equal(retired.length, 0);
frames.splice(0).forEach(fn => fn());
assert.equal(new Set(retired).size, 10);

const alone = wearer(5, "cmd", 5000, 20);
commit(alone);
equip(alone, [other]);
commit(alone);
assert.deepEqual(alone.reads, [0, 0]);
equip(alone, [aegis]);
deploy(alone);
assert.deepEqual(alone.reads, [1, 0]);
alone.hp = 7500;
boundary(true); // A retained preparation binding must discard the previous deployment.
assert.equal(binding(alone).pulseMaxHp, undefined);
assert.equal(binding(alone).powers.aegis_body.pulseShield, undefined);
commit(alone);
assert.equal(binding(alone).powers.aegis_body.pulseShield, amount(7500, 20).shield);
assert.deepEqual(alone.reads, [2, 0]);
equip(alone, [tread]);
boundary(true);
assert.equal(binding(alone).stompStrength, undefined);
assert.equal(binding(alone).powers.giant_tread.stompDamage, undefined);
commit(alone);
assert.deepEqual(alone.reads, [3, 1]);
assert.equal(binding(alone).powers.giant_tread.stompDamage, amount(7500, 20).stomp);
boundary(true);
alone.str += 10;
alone.hp += 1000;
commit(alone);
assert.deepEqual(alone.reads, [4, 2]);
assert.equal(binding(alone).powers.giant_tread.stompDamage, amount(8500, 30).stomp);
boundary(false);
frames.splice(0).forEach(fn => fn());
assert.equal(new Set(retired).size, 11);
console.log("PASS BR001/BR003 per-wearer snapshots, timed pulses, gear/reforge/level redeploys, revival, stage and round cleanup");

// Some live debuffs report no engine references. The handle still has
// to survive every effect, and a delayed destruction must use the exact
// handle that was registered even if the ability is already gone.
const stale = wearer(44,"boss",30000);
equip(stale,[tread]);
const oldSource=binding(stale).powers.giant_tread.source;
function effectFor(source) {
    return { destroyed:false, IsNull(){return this.destroyed;},
        GetAbility(){return this.destroyed?undefined:source;},
        Destroy(){this.destroyed=true;Relic.endTimedEffect(this);} };
}
const debuffs=Array.from({length:3},()=>effectFor(oldSource));
for (const effect of debuffs) {
    Relic.trackTimedEffect(effect);
    Relic.trackTimedEffect(effect);
}
releaseBossRelics(stale);
assert.equal(frames.length,1);
frames.shift()();
assert.ok(Relic.hasTimedSource(oldSource));
assert.ok(!retired.includes(oldSource));
const fresh=wearer(stale.idx,"boss",55000);
equip(fresh,[tread]);
const newSource=binding(fresh).powers.giant_tread.source;
debuffs[0].Destroy();
Relic.endTimedEffect(debuffs[0]);
assert.equal(frames.length,0);
finishRelicStage();
assert.ok(debuffs.every(d=>d.destroyed));
assert.ok(!Relic.hasTimedSource(oldSource));
assert.equal(frames.length,1);
frames.shift()();
assert.equal(retired.filter(s=>s===oldSource).length,1);
assert.ok(!retired.includes(newSource));
let references=1;
newSource.NumModifiersUsingAbility=()=>references;
releaseBossRelics(fresh);
frames.shift()();
assert.ok(!retired.includes(newSource));
assert.equal(frames.length,0); // No per-frame polling on a native reference.
references=0;
boundary(false);
frames.shift()();
assert.equal(retired.filter(s=>s===newSource).length,1);
assert.equal(frames.length,0);
console.log("PASS private source retirement across purge, stale handles, simultaneous debuffs and delayed native references");
