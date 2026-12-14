// node tests/test_ability_amounts.cjs
// Isolate source readers from Dota. No generated catalog or engine is required.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const src = path.resolve(__dirname, "../addons/outworld_tavern/src");
const read = file => fs.readFileSync(path.join(src, file + ".ts"), "utf8");
const nativeProjection = Math.fround(0.6);
const amounts = {
    BASE_DAMAGE: { test: [0.024, 1.25] },
    FRACTIONAL_MANA_COST: { test: [0.75, 12.5] },
    LEARNED_ATTRIBUTE_RANKS: { ot_morphling_morph_agi: { bonus_str: [0.6, 1.2] } },
};
const OVERHAUL_NATIVE_PROJECTIONS = { [0.6]: nativeProjection, [1.2]: Math.fround(1.2) };
const OhData = {
    OVERHAUL_LINKED_FALLBACK_VALS_GEN: { test: { attack: [0.6, 1.2] } },
    OVERHAUL_BY_ID_GEN: { sample: { runtimeAbility: "test", vals: { attack: [0.6, 1.2] } } },
};
function load(source, deps = {}) {
    const js = ts.transpile(source, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 });
    const result = {};
    const resolve = name => {
        if (name.endsWith("/ability_amounts_generated")) return amounts;
        if (name.endsWith("/ability_projections_generated")) return { OVERHAUL_NATIVE_PROJECTIONS };
        assert.fail(name);
    };
    new Function("exports", "require", "math", ...Object.keys(deps), js)(result, resolve, Math, ...Object.values(deps));
    return result;
}
function reader(source, name) {
    const start = source.indexOf("export function " + name + "(");
    const end = source.indexOf("\n}", start);
    assert.ok(start >= 0 && end > start, name);
    return source.slice(start, end + 2);
}
const { readAbilityDamage, readAbilityManaCost, learnedAttributeAmount } = load(read("vscripts/core/ability_amounts"));
const { requireNativeStat, healthPercent, manaPercent } = load(read("vscripts/shared/native_stat"));
const { manaAtRank } = load(reader(read("panorama/shared/ability_catalog"), "manaAtRank"), amounts);
let level = 1, dmg = 0, mana = 0, special = nativeProjection, name = "test", reads = 0;
const ab = {
    GetLevel: () => level, GetAbilityName: () => name, IsNull: () => false,
    GetAbilityDamage: () => dmg, GetManaCost: () => mana,
    GetSpecialValueFor: () => { reads++; return special; },
    GetLevelSpecialValueFor: (key, rank) => Math.fround(OhData.OVERHAUL_BY_ID_GEN.sample.vals[key][rank]),
    GetLevelSpecialValueNoOverride: () => special,
};
// Restore exact static rank when GetAbilityDamage matches native floor() projection:
assert.equal(readAbilityDamage(ab), 0.024);
// Preserve genuine live overrides (e.g. signature scaling):
dmg = 55;
assert.equal(readAbilityDamage(ab), 55);
dmg = 1;
level = 7;
assert.equal(readAbilityDamage(ab), 1.25);
level = 0;
assert.equal(readAbilityDamage(ab), 0);
// Live Dota 2 7.42a truncates fractional mana via floor(); ceil() is a live override:
for (const [rank, reported, expected] of [[-1, 0, 0], [0, 0, 0.75], [0, 1, 1], [1, 12, 12.5],
                                         [1, 13, 13], [1, 9, 9], [1, 0, 0], [5, 12, 12.5]]) {
    level = rank + 1;
    mana = reported;
    assert.equal(readAbilityManaCost(ab), expected);
    assert.equal(manaAtRank(name, rank, reported), expected);
}
name = "unlisted";
dmg = 55;
assert.equal(readAbilityDamage(ab), 55);
assert.equal(readAbilityManaCost(ab), mana);
name = "ot_morphling_morph_agi";
level = 1;
assert.equal(learnedAttributeAmount(ab, "bonus_str"), 0.6);
special = 0.60000001;
assert.equal(learnedAttributeAmount(ab, "bonus_str"), special);
special = 0;
assert.equal(learnedAttributeAmount(ab, "bonus_str"), 0);

const common = read("vscripts/units/abilities/ot_overhaul_common");
const S = { liveVals: {} };
const { getOverhaulVal, getLinkedAbilitySpecial } = load(
    reader(common, "getOverhaulVal") + "\n" + reader(common, "getLinkedAbilitySpecial"),
    { S, OhData, OVERHAUL_NATIVE_PROJECTIONS,
      Tw: { IS_SRV: true }, findAbilityOrOverhaul: () => ab, OverhaulHooks: { bypassDepth: 0 } },
);
name = "test";
reads = 0;
special = nativeProjection;
assert.equal(getOverhaulVal(ab, "sample", "attack"), 0.6);
assert.equal(reads, 1);
assert.equal(getOverhaulVal(ab, "sample", "attack", 2), 1.2);
assert.equal(getLinkedAbilitySpecial({}, "test", "attack"), 0.6);
special = 0.60000001;
assert.equal(getOverhaulVal(ab, "sample", "attack"), special);
assert.equal(getLinkedAbilitySpecial({}, "test", "attack"), special);
S.liveVals.sample = { attack: 0 };
assert.equal(getOverhaulVal(ab, "sample", "attack"), 0);
S.liveVals.sample.attack = 0.03456789123456;
assert.equal(getOverhaulVal(ab, "sample", "attack"), S.liveVals.sample.attack);

assert.equal(requireNativeStat(0.024, "health"), 0.024);
for (const bad of [NaN, Infinity, -0.5, 2 ** 31]) assert.throws(() => requireNativeStat(bad, "health"), /health/);
assert.equal(healthPercent({ GetMaxHealth: () => 16, GetHealth: () => 5 }), 31.25);
assert.equal(manaPercent({ GetMaxMana: () => 8, GetMana: () => 1.25 }, 0), 15.625);
assert.equal(manaPercent({ GetMaxMana: () => 0 }, 100), 100);
console.log("ability ranks, live overrides, float projections and native resource readers passed");
