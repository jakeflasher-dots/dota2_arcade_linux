// node tests/test_innate_amplifiers.cjs
// Run the actual Act Boss Oracle Lua modifier source against mocked Dota notifications.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const ts = require("typescript");
const root = path.resolve(__dirname, "../addons/outworld_tavern");
const data = require(path.join(root, "data/balance/ability_overhauls.json"));
const values = Object.fromEntries(data.overhauls.map(row => [row.id, { ...row.vals }]));
const combat = fs.readFileSync(path.join(root, "data/balance/combat_and_scaling.toml"), "utf8");
const divisor = Number(combat.match(/^combatDivisor\s*=\s*(\d+)/m)[1]);
values.oracle_diviners_deck.round_barrier /= divisor;
const source = fs.readFileSync(path.join(root, "src/vscripts/units/abilities/ot_overhaul_innates.ts"), "utf8");
const js = ts.transpile(source, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true });
const classes = {}, hooks = {}, frames = [], barriers = [], revisions = [], invalidated = [];
const amps = {};
const callbacks = { onPermanentSourceChanged: unit => revisions.push(unit) };
const ignores = () => {};
const imports = {
    dota_ts_adapter: {
        BaseAbility: class {},
        BaseModifier: class {
            GetParent() { return this.unit; }
            GetAbility() { return {}; }
            IsNull() { return false; }
            StartIntervalThink() { assert.fail("amplifier installed a recurring timer"); }
            SetHasCustomTransmitterData() {}
            SendBuffRefreshToClients() { this.packets = (this.packets ?? 0) + 1; }
        },
        registerAbility: () => ignores,
        registerModifier: (_, name) => cls => { classes[name] = cls; },
    },
    unit_state_soa: { UnitStateSoA: { innateAmps: amps } },
    overhaul_hooks_bridge: { OverhaulHooks: callbacks },
    ot_timewarped_common: {
        IS_SRV: true,
        registerRoundBoundaryHook: (key, fn) => { hooks[key] = fn; },
        getItemEventHub: ignores,
    },
    ot_overhaul_common: {
        registerOverhaulHook: ignores, registerPersistentStackSyncCallback: ignores, registerIntrinsicOverhaulHook: ignores,
        entIdxOf: u => u.idx, scheduleOverhaulTimer: (_, fn) => frames.push(fn),
        isActiveCombatOrFreePractice: u => u.active, resolveTangibleAllyAnchor: u => u,
        resolveIllusionOwnerHero: ignores, createSpellParticle: ignores,
        applyAllDamageBarrier: (target, caster, ab, amount, duration) => barriers.push([target.idx, amount, duration]),
        getOverhaulVal: (_, id, key) => { reads++; return values[id][key]; },
    },
    overhauls_generated: { HERO_ABILITY_EFFECTS: {} },
};
let reads = 0;
Object.assign(global, {
    math: Object.assign(Object.create(Math), { huge: Infinity }), pairs: Object.entries, HeroList: { GetAllHeroes: () => [] },
    string: {
        find(text, pattern) {
            const index = text.search(new RegExp(pattern.replace(/%d/g, "\\d").replace(/%\./g, "\\.")));
            return index < 0 ? [] : [index+1];
        },
        sub: (text, start, end) => text.slice(start-1, end),
    },
    IsServer: () => true, tostring: String, tonumber: Number,
    ParticleManager: { ReleaseParticleIndex: ignores }, ParticleAttachment: { ABSORIGIN_FOLLOW: 1 },
    ModifierFunction: new Proxy({}, { get: (_, key) => key }),
    GameRules: { OutworldTavern: { damageHub: { InvalidateLiveSpellAmp: idx => invalidated.push(idx) } } },
});
// Exercise the real transport. Loading these two leaf modules needs only
// the modifier base and Lua scalar/iteration primitives already emulated.
for (const name of ["number_wire", "amount_modifier"]) {
    const text = fs.readFileSync(path.join(root, "src/vscripts/shared", name + ".ts"), "utf8");
    const compiled = ts.transpile(text, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 });
    const exports = imports[name] = {};
    new Function("exports", "require", compiled)(exports, key => imports[path.basename(key)] ?? {});
}
new Function("exports", "require", js)({}, key => imports[path.basename(key)] ?? {});
const unit = idx => ({ idx, active: true, alive: true, broken: false, IsAlive() { return this.alive; },
    IsNull: () => false, PassivesDisabled() { return this.broken; } });
function equip(name, wearer) {
    const m = new classes["modifier_ot_oh_" + name]();
    m.unit = wearer;
    m.OnCreated();
    assert.ok(m.DeclareFunctions().includes("ON_STATE_CHANGED"));
    assert.ok(m.DeclareFunctions().includes("ON_RESPAWN"));
    return m;
}
const flush = () => frames.splice(0).forEach(fn => assert.equal(fn(), undefined));
const boundary = hooks.ot_overhaul_innates_round;
const p = unit(9);
const oracle = equip("oracle_tarot", p);
flush();
assert.deepEqual(barriers, [[9, 48, 12]]);
assert.deepEqual(oracle.AddCustomTransmitterData(), { amp: 14, regen: 18, cdr: 10 });
const before = [reads, revisions.length, invalidated.length];
oracle.OnStateChanged({ unit: unit(77) });
oracle.OnStateChanged({ unit: p });
assert.equal(oracle.packets, 1);
assert.deepEqual([reads, revisions.length, invalidated.length], before);
p.broken = true;
oracle.OnStateChanged({ unit: p });
assert.deepEqual(oracle.AddCustomTransmitterData(), { amp: 0, regen: 0, cdr: 0 });
assert.equal(oracle.packets, 2);
assert.equal(reads, before[0]);
assert.equal(revisions.length, before[1]);
assert.equal(invalidated.length, before[2] + 1);
boundary(true);
assert.equal(barriers.length, 2); // Break suppresses passive bonuses, not the opening barrier.
values.oracle_diviners_deck.bonus_spell_amp = 21.01625;
callbacks.refreshInnateAmps(undefined, "oracle_diviners_deck");
assert.equal(oracle.packets, 2);
assert.equal(revisions.length, before[1] + 1);
p.broken = false;
oracle.OnStateChanged({ unit: p });
assert.equal(oracle.GetModifierSpellAmplify_Percentage(), 21.01625);
const clientOracle = new classes.modifier_ot_oh_oracle_tarot();
clientOracle.HandleCustomTransmitterData(oracle.AddCustomTransmitterData());
assert.equal(clientOracle.GetModifierSpellAmplify_Percentage(), 21.01625);
assert.equal(oracle.GetModifierHealAmplify_PercentageTarget(), 18);
assert.equal(oracle.GetModifierPercentageCooldown(), 10);
oracle.OnRespawn({ unit: p });
oracle.OnDestroy();
const replacement = equip("oracle_tarot", p);
flush();
assert.equal(barriers.length, 2);
p.alive = false;
boundary(true);
assert.equal(barriers.length, 2);
p.alive = true;
replacement.OnRespawn({ unit: p });
replacement.OnRespawn({ unit: p });
assert.equal(barriers.length, 3);
const enemy = unit(12);
enemy.active = false;
equip("oracle_tarot", enemy);
flush();
assert.equal(barriers.length, 3);
enemy.active = true;
amps[12].tarot.grantOpeningBarrier();
amps[12].tarot.grantOpeningBarrier();
assert.equal(barriers.length, 4);
const stale = equip("oracle_tarot", unit(13));
const reuse = equip("oracle_tarot", unit(13));
stale.OnDestroy();
flush();
assert.equal(amps[13].tarot, reuse);
assert.equal(barriers.length, 5);
values.oracle_diviners_deck.round_barrier = 0;
boundary(true);
assert.equal(barriers.length, 5);
console.log("PASS Oracle Break, overrides, same-frame amp invalidation, practice, deployment, ambush, respawn and entity reuse");
