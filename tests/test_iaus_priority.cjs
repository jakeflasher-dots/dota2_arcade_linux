// node tests/test_iaus_priority.cjs [prior-iaus-core.ts]
// Isolate the source classifier with synthetic units. No game or addon build.
const fs = require("node:fs");
const assert = require("node:assert/strict");
const ts = require("typescript");
const current = fs.readFileSync("addons/outworld_tavern/src/vscripts/units/ai/iaus_core.ts", "utf8");
const {director, combat} = require("./encounter_fixture.cjs");
const scale = combat.numericScale.combatDivisor;
const slots = [0,1,2,3,4,5,6,7,8,15,16];
const S = {
    breakablePassiveSet: { passive: 1 }, mobilityAbilitySet: { dash: 1 }, summonKitAbilitySet: { wolves: 1, helm: 1 },
    mobilityItemSet: { blink: 1 }, cachedUnitArchetype: [], cachedHasBreakablePassive: [], ownerLiveSummonCount: [],
    cachedUnitArmor: [], cachedUnitAvgDmg: [], teamMedianMaxHp: [1500 / scale, 3000 / scale], teamMedianEhp: [2000 / scale, 4000 / scale],
    cachedHasMobility: [], cachedMaxSpellRange: [],
};
const soa = { drBuffMask: [], damageReducPct: [], spellAmpPct: [], enemyCombatRole: [] };
const counters = { amp: 0, range: 0, slots: 0, damage: 0 };
function classifier(source) {
    const start = source.indexOf("function isBreakableCustomPassive(");
    const end = source.indexOf("function tallyTeamSummonsAndMedians(", start);
    assert.ok(start >= 0 && end > start);
    const js = ts.transpile(source.slice(start, end), { target: ts.ScriptTarget.ES2020 });
    return new Function("S", "UnitStateSoA", "mathMin", "mathMax", "getCachedAbilityName",
        "readUnitDisplayAttackSpeed", "ACTIVE_ITEM_SLOTS", "ZERO_VEC", "UNIT_DR_BIT_SOVEREIGN_AUTH",
        "ENEMY_ROLE_ASSASSIN", "TACTICAL", "readAbilityDamage", js + "\nreturn refreshSecondaryArchetypeAndBreakable;")(
        S, soa, Math.min, Math.max, ab => ab.name, u => u.display, slots, {}, 1, 2, director.tactical, a => a.GetAbilityDamage());
}
const evaluate = classifier(current);
const prior = process.argv[2] ? classifier(fs.readFileSync(process.argv[2], "utf8")) : undefined;
let seed = 0x1742;
function random(n) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 4294967296 * n);
}
const pick = arr => arr[random(arr.length)];
function spell() {
    const name = pick(["nuke", "heal", "dash", "passive", "ot_u_thorn", "wolves"]);
    const hidden = random(7) === 0;
    const rank = random(5);
    const passive = name === "passive" || name === "ot_u_thorn";
    const toggle = random(7) === 0;
    const cd = pick([0,2.9,3,3.5,12,24,24.1]);
    const damage = pick([0,0,90,120,400]) / scale;
    const cost = pick([0,44,45,200]) / scale;
    return { name, hidden, rank, passive, toggle, cd, damage, cost, IsHidden: () => hidden, GetLevel: () => rank,
        IsNull: () => false, IsPassive: () => passive, IsToggle: () => toggle, GetCooldown: () => cd,
        GetEffectiveManaCost: () => cost, GetAbilityDamage() { counters.damage++; return damage; },
        GetCastRange() { counters.range++; return 650; } };
}
// Reference rules use eager, full enumeration and the original precedence.
function reference(u, ranged, priority, hp, maxHp, speed, range, side) {
    if (!priority) return [ranged ? 2 : 1, 0];
    const kit = u.abilities.slice(0, 24).filter(a => !a.hidden && a.rank > 0);
    const moves = kit.some(a => a.name === "dash") || u.items.some(a => a?.name === "blink");
    const summons = kit.some(a => a.name === "wolves") || u.items.some(a => a?.name === "helm");
    const nukes = kit.filter(a => !a.passive && !a.toggle && (a.damage > 0 || (a.cost >= 45 / scale && a.cd >= 3 && a.cd <= 24)));
    const amp = Math.max(soa.spellAmpPct[1], u.amp * 100);
    const magic = nukes.reduce((v, a) => v + Math.max(120 / scale, a.damage) / Math.max(3.5, a.cd), 0) * (1 + 0.01 * Math.max(0, amp));
    const phys = S.cachedUnitAvgDmg[1] * (u.display / 170);
    const ehp = Math.max(1, hp) * (1 + 0.06 * Math.max(0, S.cachedUnitArmor[1])) / Math.max(0.25, 1 - 0.01 * soa.damageReducPct[1]);
    const count = S.ownerLiveSummonCount[1];
    const arch = soa.drBuffMask[1] & 1 ? 1 :
        count >= 3 || (count >= 1 && summons) ? 6 :
        soa.enemyCombatRole[1] === 2 || (!ranged && moves && phys / Math.max(1, ehp) >= 0.085 && maxHp < 0.82 * S.teamMedianMaxHp[side]) ? 4 :
        ranged && range >= 575 && phys >= 1.15 * magic ? 2 :
        u.mana >= 650 / scale && (amp >= 18 || phys < 0.045 * maxHp) && nukes.length >= 2 ? 5 :
        moves && (speed >= 365 || (ranged && range < 575) || nukes.length >= 2) ? 3 :
        !ranged || ehp >= 1.35 * S.teamMedianEhp[side] ? 1 : 2;
    return [arch, Number(kit.some(a => a.passive))];
}
const seen = new Set();
const total = 25000;
for (let i = 0; i < total; ++i) {
    const abilities = Array.from({length: i % 31 === 0 ? 30 : random(11)}, spell);
    const items = [];
    if (random(3) === 0) items[pick(slots)] = {name:"blink", IsNull:()=>false};
    if (random(4) === 0) items[pick(slots)] = {name:"helm", IsNull:()=>false};
    const unit = {abilities, items, mana: pick([0,649,650,1600]) / scale, display: pick([80,100,170,250,450]),
        amp: pick([-0.5,0,0.17999,0.18,0.65]), GetAbilityCount: () => abilities.length,
        GetAbilityByIndex: j => abilities[j], HasInventory: () => items.length > 0, GetMaxMana() { return this.mana; },
        GetSpellAmplification() { counters.amp++; return this.amp; }, GetItemInSlot(j) { counters.slots++; return items[j]; }};
    const maxHp = pick([500,1200,3000,6000]);
    const args = [!!random(2), random(10) > 0, random(maxHp + 1) / scale, maxHp / scale, pick([200,364,365,520]), pick([100,574,575,900])];
    const side = random(2);
    S.cachedUnitAvgDmg[1] = pick([1,50,100,150,300,600]) / scale;
    S.cachedUnitArmor[1] = pick([-10,0,15,20,40]);
    S.ownerLiveSummonCount[1] = random(5);
    soa.drBuffMask[1] = random(8) === 0 ? 1 : 0;
    soa.enemyCombatRole[1] = random(6) === 0 ? 2 : 0;
    soa.spellAmpPct[1] = pick([0,0,17,18,30]);
    soa.damageReducPct[1] = pick([0,25,80]);
    const expected = reference(unit, ...args, side);
    const getResult = () => [S.cachedUnitArchetype[1], S.cachedHasBreakablePassive[1]];
    if (prior) {
        prior(unit, 1, ...args, side);
        assert.deepEqual(getResult(), expected, "reference mismatch " + i);
    }
    const before = {...counters};
    evaluate(unit, 1, ...args, unit.display, unit.mana, side);
    assert.deepEqual(getResult(), expected, "classification mismatch " + i);
    assert.equal(counters.range, before.range);
    if (soa.drBuffMask[1] || soa.enemyCombatRole[1] === 2 || S.ownerLiveSummonCount[1] >= 3) {
        assert.equal(counters.amp, before.amp);
        assert.equal(counters.damage, before.damage);
    }
    seen.add(expected[0]);
}
assert.equal(seen.size, 6);
console.log(total, "priority classification cases matched across all six roles and Break eligibility.");
