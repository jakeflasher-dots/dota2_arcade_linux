// node tests/test_druid_loadout.cjs
// Use the real slot manager and synthetic engine handles for a Druid and two kinds of copy.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const code = fs.readFileSync(path.resolve(__dirname, "../addons/outworld_tavern/src/vscripts/core/omg_engine.ts"), "utf8");
const data = require("../addons/outworld_tavern/data/balance/ability_overhauls.json");
const npc = "npc_dota_hero_lone_druid";
const kit = data.overhauls.filter(r => r.hero_npc === npc && r.birth_slot);
const summon = kit.find(r => r.birth_slot === "basic1");
const link = kit.find(r => r.birth_slot === "innate0");
const bear = summon.runtime_ability;
const passive = link.runtime_ability;
const raw = { basic0: "lone_druid_entangle", basic1: summon.target_ability, basic2: "lone_druid_savage_roar",
    ult0: "lone_druid_true_form", innate0: link.target_ability };
const meta = {};
for (const row of kit) {
    const innate = row === link;
    meta[row.target_ability] = meta[row.runtime_ability] = {
        spawnName: row.runtime_ability, heroNpc: npc, cnName: row.zh[0], category: innate ? "INNATE" : "BASIC",
        isPassive: innate, maxLevel: innate ? 1 : 4,
    };
}
const noop = () => {};
const spiritBears = {};
const modules = {
    "../lib/tstl-utils": { reloadable: ctor => ctor },
    "../data/hero_birth_generated": { GENERATED_HERO_BIRTH_ABILITY_META: meta },
    "../data/overhauls_generated": { INVOKER_BIRTH_KITS_BY_UID_GEN: {} },
    "../data/factions_generated": { COMMANDER_BY_HERO: {}, COMMANDER_BY_UID: {} },
    "../data/omg_catalog": { HERO_BIRTH_NORMALIZATION_OVERRIDES: { [npc]: raw }, HERO_NATIVE_SUB_ABILITIES: {},
        OMG_ABILITY_MAP: {}, LINKED_COMPANIONS: {}, PERMANENT_PURGE_MODIFIERS: {},
        resolveFallbackBirthTier: () => 1, resolveAbilityIconUri: () => "" },
    "../data/omg_mutation_catalog": { resolveMutationVariantById: noop },
    "./unit_state_soa": { uEntIdx: hero => hero.entindex(), UnitStateSoA: { spiritBears, kvAuraState: {} } },
    "../units/ai/unit_tactical_ai": { notifyUnitAbilitiesChanged: noop },
    "./overhaul_hooks_bridge": { OverhaulHooks: {} },
};
Object.assign(global, { math: Math, IsServer: () => true, GameRules: { GetGameTime: () => 1 },
    AbilityBehavior: { AUTOCAST: 4, HIDDEN: 1 }, FIND_UNITS_EVERYWHERE: -1,
    UnitTargetTeam: {}, UnitTargetType: {}, UnitTargetFlags: {}, FindOrder: {}, FindUnitsInRadius: () => [] });
const engine = {};
new Function("require", "exports", ts.transpile(code, {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true,
}))(name => modules[name] ?? {}, engine);

let nextUnit = 0;
function druid() {
    const id = ++nextUnit;
    const bar = [];
    const modifiers = new Set(["modifier_item_ultimate_scepter_consumed", "modifier_item_aghanims_shard"]);
    function add(name, index = bar.length) {
        assert.ok(!find(name), "no duplicate " + name);
        const ab = {
            name, level: name === passive ? 1 : 0, hidden: false, active: true,
            GetAbilityName: () => name, GetAbilityIndex: () => bar.indexOf(ab), IsNull: () => false,
            GetLevel: () => ab.level, SetLevel: n => { ab.level = n; }, GetMaxLevel: () => meta[name]?.maxLevel ?? 4,
            GetBehaviorInt: () => 0, GetToggleState: () => false, GetAutoCastState: () => false,
            SetHidden: v => { ab.hidden = v; }, SetActivated: v => { ab.active = v; },
            IsHidden: () => ab.hidden, IsActivated: () => ab.active, NumModifiersUsingAbility: () => 0,
            GetIntrinsicModifierName: () => name === passive ? "modifier_ot_oh_spirit_link" : "",
            RefreshIntrinsicModifier: () => { if (name === passive) modifiers.add(ab.GetIntrinsicModifierName()); },
        };
        bar[index] = ab;
        return ab;
    }
    const find = name => bar.find(a => a?.name === name);
    add(raw.basic0, 0);
    add(bear, 1);
    add(raw.basic2, 2);
    add(passive, 3);
    add(raw.ult0, 5);
    return {
        bar, IsNull: () => false, GetUnitName: () => npc, GetLevel: () => 9, entindex: () => id,
        GetPlayerOwnerID: () => 0, GetTeamNumber: () => 2, GetAbsOrigin: () => ({}),
        GetAbilityByIndex: i => bar[i], FindAbilityByName: find, GetAbilityCount: () => bar.length,
        AddAbility: add, SetAbilityPoints: noop, CalculateStatBonus: noop, FindAllModifiersByName: () => [],
        FindAllModifiers: () => [], FindModifierByName: noop, HasModifier: nm => modifiers.has(nm),
        RemoveModifierByName: nm => modifiers.delete(nm),
        SwapAbilities(a, b, keepA, keepB) {
            const A = find(a), B = find(b);
            assert.ok(A && B, "swap existing handles only");
            const x = A.GetAbilityIndex(), y = B.GetAbilityIndex();
            [bar[x], bar[y]] = [B, A];
            A.SetActivated(keepA);
            B.SetActivated(keepB);
        },
    };
}
function checkHero(hero, names, rank) {
    assert.deepEqual(hero.bar.slice(0, 3).map(a => a.name), names);
    assert.ok(hero.bar.slice(0, 3).every(a => a.active && !a.hidden));
    const innate = hero.FindAbilityByName(passive);
    assert.ok(innate.active && innate.hidden && innate.level === 1);
    assert.ok(hero.HasModifier("modifier_ot_oh_spirit_link"));
    const original = hero.FindAbilityByName(bear);
    if (names.includes(bear)) assert.equal(original.level, rank);
    else assert.ok(!original || (original.hidden && !original.active));
    assert.equal(hero.bar[names.includes(bear) ? names.indexOf(bear) : names.indexOf("draft")].level, rank);
}
for (const reordered of [false, true]) {
    const owner = druid();
    const kit = new engine.OmgLoadoutEngine();
    Object.assign(kit, {
        commander: owner, syncUnitCastingCore: noop, prepareFixedKitHeroPrepass: noop, ensureUnitSpellBlessings: noop,
        resolveCompanionsForAbility: noop, acquireCompanions: () => true, releaseCompanions: noop,
        collectScepterShardCompanionsForSlots: noop, activateUnlockedNativeScepterShardAbilities: noop,
        ensureCommanderModifiersAndBlessings: noop, SyncAllLiveClones: noop, syncEquippedCompanions: noop,
        hasActiveTwoStageSwapOnSlot: () => false, countLiveAbilityHandles: hero => hero.bar.length,
        GetCommanderExcludedCrossAbilities: () => ({}), helperNames: () => [],
        detachSlotDriverModifier: noop, attachSlotDriverModifier: () => true, refreshLiveIntrinsicAfterMutUpdate: noop,
        deactivateAndQueueGC: (_, ab) => { ab.SetHidden(true); ab.SetActivated(false); },
    });
    kit.initializeBirthLoadoutFromHero(owner);
    assert.ok(kit.CanTrainCommanderAbility(bear));
    assert.ok(!kit.CanTrainCommanderAbility(passive));
    checkHero(owner, [raw.basic0, bear, raw.basic2], 0);
    owner.FindAbilityByName(bear).SetLevel(3);
    if (reordered) assert.equal(kit.ReorderBasicSlots("BASIC_0", "BASIC_1").ok, true);
    const names = name => reordered ? [name, raw.basic0, raw.basic2] : [raw.basic0, name, raw.basic2];
    function checkCopies(name) {
        checkHero(owner, names(name), 3);
        const enemy = druid(), clone = druid();
        kit.MirrorCommanderKitOntoHero(enemy);
        kit.SyncCloneOrTempestDouble(clone);
        checkHero(enemy, names(name), 3);
        checkHero(clone, names(name), 3);
    }
    checkCopies(bear);
    const slot = reordered ? kit.slots.BASIC_0 : kit.slots.BASIC_1;
    let releases = 0;
    const body = druid();
    spiritBears[owner.entindex()] = { owner, body, release() { releases++; delete spiritBears[owner.entindex()]; } };
    global.FindUnitsInRadius = () => { assert.equal(releases, 1); return [body]; };
    const placed = kit.equipResolvedSpecIntoSlot(owner, slot, { abilityName: "draft", tier: 1 }, undefined, 0, true);
    assert.equal(placed.ok, true);
    assert.equal(releases, 1);
    assert.ok(!kit.CanTrainCommanderAbility(bear));
    checkCopies("draft");
}
console.log("Druid W and fixed innate retained across training, reorder, draft, Mirage and clone creation");
