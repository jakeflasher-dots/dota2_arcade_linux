/**
 * Portable 6-Tier Enemy `CM*` Hero Encounter Spawner (`core/enemy_cm_encounter_spawner.ts`).
 *
 * Spawns real `DOTA_TEAM_BADGUYS` `CDOTA_BaseNPC_Hero` (`m_iPlayerID = -1`, `UnitFlag2.ENEMY_CM_HERO`)
 * with `CM*` cosmetics, leveled birth kit (+ Invoker/Kez UID kits, safe-disabling Meepo/Arc Warden clone ults),
 * procedural role-matched shop and neutral items, Shard/Scepter, compatible ability mutations,
 * and double `CalculateStatBonus(true)` positive-delta stat baking (`statusRes <= 65%`).
 *
 * Optional Twin Boss spawning is gated behind `BALANCE.combat.optionalMechanics.twinBossesEnabled`.
 * Optional Amon Director scaling is gated behind `BALANCE.combat.optionalMechanics.amonDirectorEnabled`.
 * Purged: 5-door draft rolling, `CAMPAIGN_ROUNDS_GEN`, `last_encounter` report tracker, `GameModeHost`.
 */

import { BALANCE } from "../data/balance_generated";
import { COMMANDERS, type CommanderMeta } from "../data/commanders_generated";
import {
    ENEMY_CM_ARCHETYPE_BUILDS_GEN,
    ENEMY_CM_HERO_ARCHETYPE_GEN,
    HERO_ENCOUNTER_TIERS_GEN,
    type EnemyCmArchetypeBuildSpecGen,
    type HeroEncounterTierNumber,
    type HeroEncounterTierSpecGen,
} from "../data/encounters_generated";
import * as HeroBirthGen from "../data/hero_birth_generated";
import { ITEM_PROFILES, SHOP_ITEMS, NEUTRAL_ITEMS, type ItemRoleTag } from "../data/items_server_generated";
import * as OmgCat from "../data/omg_catalog";
import * as MutCat from "../data/omg_mutation_catalog";
import { INVOKER_BIRTH_KITS_BY_UID_GEN, OVERHAUL_TARGET_TO_RUNTIME_AB_GEN } from "../data/overhauls_generated";
import { refreshCarrierCustomItemSpecials } from "../items/ot_timewarped_common";
import * as Mods from "../modifiers/ot_modifiers";
import * as OmgMod from "../modifiers/ot_omg_modifiers";
import * as OmgArbiter from "../omg/omg_arbiter";
import type { ExternalUnitDriverSpec } from "../omg/omg_arbiter";
import { getSafeBehaviorBits } from "../shared/ability_behavior";
import { isAegisItem, NEUTRAL_SLOTS } from "../shared/equipment_slots";
import { NEUTRAL_SLOT_BY_ITEM } from "../shared/neutral_slots_generated";
import * as NativeStat from "../shared/native_stat";
import * as EnemyDispenser from "../units/ai/enemy_item_dispenser";
import * as UnitAi from "../units/ai/unit_tactical_ai";
import { UnitEventHub } from "../units/combat_event_hub";
import * as Dresser from "../units/unit_dresser";
import { isAmonDirectorEnabled, makeNeutralAmonScalingPlan, type AmonScalingPlan } from "./amon_director";
import { isTwinBossesEnabled } from "./boss_rotation";
import { getRuntimeHost } from "./combat_runtime_host";
import { KillBountyTier, registerEnemyKillBountyTarget } from "./enemy_kill_bounty";
import { grantInnateZeroStatScepterAndShard } from "./omg_engine";
import { OverhaulHooks } from "./overhaul_hooks_bridge";
import { SeededRng } from "./seeded_rng";
import * as BearStats from "./spirit_bear_stats";
import * as SoA from "./unit_state_soa";
import { UnitFlag, UnitFlag2 } from "./unit_state_soa";

const EXCLUDED_ENEMY_SHOP_ITEMS: Readonly<Record<string, true | undefined>> = {
    item_ot_tw_cheese_shield: true,
    item_moon_shard: true,
    item_ot_tw_devils_bargain_blessing: true,
    item_ot_tw_seed_of_growth_blessing: true,
    item_ot_tw_investor_blessing: true,
    item_ot_tw_hand_of_midas: true,
    item_travel_boots_2: true,
};

const EXCLUDED_ENEMY_NEUTRAL_ITEMS: Readonly<Record<string, true | undefined>> = {
    item_ot_spoons_stash: true,
    item_pirate_hat: true,
    item_phoenix_ash: true,
};

const BOOT_ITEMS_BY_ROLE: Readonly<Record<ItemRoleTag, readonly string[]>> = {
    PHYSICAL: ["item_ot_tw_berserkers_sabatons", "item_ot_tw_boots_of_bearing"],
    MAGICAL: ["item_ot_tw_guardian_greaves", "item_ot_tw_boots_of_bearing"],
    TANK_AURA: ["item_ot_tw_guardian_greaves", "item_ot_tw_boots_of_bearing"],
    UNIVERSAL: ["item_ot_tw_boots_of_bearing", "item_ot_tw_guardian_greaves"],
};

const UNSAFE_ENEMY_HERO_ABILITIES: Readonly<Record<string, true | undefined>> = {
    meepo_divided_we_stand: true,
    arc_warden_tempest_double: true,
    abyssal_underlord_portal_warp: true,
    twin_gate_portal_warp: true,
    generic_hidden: true,
    ot_omg_empty_basic: true,
    ot_omg_empty_ult: true,
    attribute_bonus: true,
    ability_capture: true,
    lamp_use: true,
};

const KEZ_KATANA_ABILITIES: readonly string[] = [
    "kez_echo_slash",
    "kez_grappling_claw",
    "kez_kazurai_katana",
    "kez_raptor_dance",
];
const KEZ_SAI_ABILITIES: readonly string[] = [
    "kez_falcon_rush",
    "kez_talon_toss",
    "kez_shodo_sai",
    "kez_ravens_veil",
];

const DEFAULT_MUTATOR_SLOT_IDS: readonly OmgSlotId[] = ["BASIC_0", "BASIC_1", "BASIC_2", "ULT_0"];

const ENEMY_CM_AMBUSH_BURST_VPCF =
    "particles/econ/items/queen_of_pain/qop_arcana/qop_arcana_blink_v2_end.vpcf";

let commanderLookupBuilt = false;
const COMMANDER_BY_KEY: Record<string, CommanderMeta | undefined> = {};

function lookupCommanderMeta(uidOrId: string): CommanderMeta | undefined {
    if (!commanderLookupBuilt) {
        commanderLookupBuilt = true;
        for (let i = 0; i < COMMANDERS.length; i++) {
            const cm = COMMANDERS[i];
            if (cm.uid !== "") {
                COMMANDER_BY_KEY[cm.uid] = cm;
                COMMANDER_BY_KEY[cm.uid.toLowerCase()] = cm;
            }
            COMMANDER_BY_KEY[cm.commanderId] = cm;
            COMMANDER_BY_KEY[cm.heroNpc] = cm;
        }
    }
    return COMMANDER_BY_KEY[uidOrId];
}

function hashStr32(s: string): number {
    let h = 2166136261;
    for (let i = 1; i <= s.length; i++) {
        const b = string.byte(s, i) ?? 0;
        h = (h * 16777619 + b) % 2147483647;
    }
    return h > 0 ? h : 1;
}

export function resolveCampaignActNumber(round: number): 1 | 2 | 3 | 4 | 5 {
    const r = math.max(1, math.floor(round));
    if (r <= 7) return 1;
    if (r <= 14) return 2;
    if (r <= 21) return 3;
    if (r <= 28) return 4;
    return 5;
}

export function resolveHeroEncounterTierSpec(tier: number): HeroEncounterTierSpecGen {
    const clamped = math.max(1, math.min(6, math.floor(tier))) as HeroEncounterTierNumber;
    return HERO_ENCOUNTER_TIERS_GEN[clamped];
}

function getEnemyCmArchetypeBuild(cmUid: string): EnemyCmArchetypeBuildSpecGen | undefined {
    const archId = ENEMY_CM_HERO_ARCHETYPE_GEN[cmUid];
    if (archId === undefined) return undefined;
    return ENEMY_CM_ARCHETYPE_BUILDS_GEN[archId];
}

/** Deterministically selects an enemy `CM*` UID excluding the player's hero NPC and optional already-used UIDs. */
export function pickRandomEnemyCommanderUid(
    excludeHeroNpc: string,
    excludeUids: readonly string[],
    seed: number,
): string | undefined {
    const fresh: CommanderMeta[] = [];
    const fallback: CommanderMeta[] = [];
    for (let i = 0; i < COMMANDERS.length; i++) {
        const cm = COMMANDERS[i];
        if (cm.heroNpc === "" || cm.heroNpc === excludeHeroNpc) continue;
        fallback.push(cm);
        if (excludeUids.indexOf(cm.uid) < 0) {
            fresh.push(cm);
        }
    }
    const pool = fresh.length > 0 ? fresh : fallback;
    if (pool.length === 0) return undefined;
    const rng = new SeededRng(seed);
    return pool[rng.nextInt(0, pool.length - 1)].uid;
}

function resolveRuntimeAbilityName(hero: CDOTA_BaseNPC_Hero, rawName: string): string {
    const resolver = OverhaulHooks.resolveRuntimeAbility;
    if (resolver !== undefined) {
        return resolver(hero, rawName);
    }
    return OVERHAUL_TARGET_TO_RUNTIME_AB_GEN[rawName] ?? rawName;
}

function syncHeroOverhaulsSafe(hero: CDOTA_BaseNPC_Hero): void {
    const syncFn = OverhaulHooks.syncUnitOverhauls;
    if (syncFn !== undefined) {
        syncFn(hero);
    }
}

function getCompatibleEnemyMutators(
    abilityName: string,
    useChampionPool: boolean,
): readonly MutCat.OmgAbilityMutatorSpec[] {
    const allowed = MutCat.getCompatibleMutatorsForAbility(
        abilityName,
        useChampionPool ? "ENEMY_CHAMPION" : "ENEMY_HERO",
    );
    return allowed.filter(spec => spec.idx !== 21 && spec.idx !== 24 && spec.idx !== 30);
}

function pickAffinityWeightedMutator(
    abilityName: string,
    compat: readonly MutCat.OmgAbilityMutatorSpec[],
    rng: SeededRng,
): number {
    if (compat.length === 0) return 0;
    const mask = MutCat.getAbilityCompatMask(abilityName);
    const affTagMult = MutCat.MUTATOR_POOL_CONFIG_GEN.affinityTagWeightMult;
    let totalW = 0;
    const weights: number[] = [];
    for (let i = 0; i < compat.length; i++) {
        const sp = compat[i];
        const w = mask !== 0 && sp.affinityMask !== 0 && (mask & sp.affinityMask) !== 0 ? affTagMult : 1.0;
        weights.push(w);
        totalW += w;
    }
    let roll = rng.nextFloat() * totalW;
    for (let i = 0; i < compat.length; i++) {
        roll -= weights[i];
        if (roll <= 0) return compat[i].idx;
    }
    return compat[compat.length - 1].idx;
}

function inferHeroPrimaryRole(hero: CDOTA_BaseNPC_Hero): ItemRoleTag {
    const attr = hero.GetPrimaryAttribute();
    if (attr === Attributes.INTELLECT) return "MAGICAL";
    if (attr === Attributes.STRENGTH) return "TANK_AURA";
    if (attr === Attributes.AGILITY) return "PHYSICAL";
    return "UNIVERSAL";
}

function sanitizeEnemyBadguyPassives(hero: CDOTA_BaseNPC_Hero): void {
    const dirge = hero.FindAbilityByName("undying_ceaseless_dirge");
    if (dirge !== undefined && !dirge.IsNull()) {
        if (dirge.GetLevel() < 1) dirge.SetLevel(1);
        dirge.StartCooldown(99999);
        dirge.SetActivated(false);
        hero.RemoveModifierByName("modifier_undying_ceaseless_dirge");
    }
    const cutpurse = hero.FindAbilityByName("bounty_hunter_cutpurse");
    if (cutpurse !== undefined && !cutpurse.IsNull()) {
        cutpurse.SetLevel(0);
        cutpurse.SetActivated(false);
        hero.RemoveModifierByName("modifier_bounty_hunter_cutpurse");
    }
}

function syncEnemyKezFixedStance(hero: CDOTA_BaseNPC_Hero, isSai: boolean): void {
    const eIdx = SoA.uEntIdx(hero);
    const wantMode = isSai ? 1 : 0;
    const hideList = isSai ? KEZ_KATANA_ABILITIES : KEZ_SAI_ABILITIES;
    const showList = isSai ? KEZ_SAI_ABILITIES : KEZ_KATANA_ABILITIES;
    const swAb = hero.FindAbilityByName("kez_switch_weapons");
    if (swAb !== undefined && !swAb.IsNull()) {
        swAb.SetActivated(true);
        if (swAb.GetLevel() < 1) swAb.SetLevel(1);
        if (eIdx >= 0 && (SoA.UnitStateSoA.kezWeaponMode[eIdx] ?? 0) !== wantMode) {
            for (let i = 0; i < showList.length; i++) {
                const inc = hero.FindAbilityByName(showList[i]);
                if (inc !== undefined && !inc.IsNull() && inc.GetAbilityIndex() >= 6) {
                    inc.SetHidden(true);
                }
            }
            swAb.OnSpellStart();
            SoA.UnitStateSoA.kezWeaponMode[eIdx] = wantMode;
        }
        hero.RemoveModifierByName("modifier_kez_switch_weapons_flutter_katana");
        hero.RemoveModifierByName("modifier_kez_switch_weapons_flutter_sai");
        swAb.EndCooldown();
        swAb.SetHidden(true);
        swAb.SetActivated(true);
    }
    for (let i = 0; i < hideList.length; i++) {
        const ab = hero.FindAbilityByName(hideList[i]);
        if (ab !== undefined && !ab.IsNull()) {
            ab.SetLevel(0);
            ab.SetHidden(true);
            ab.SetActivated(false);
        }
    }
    for (let i = 0; i < showList.length; i++) {
        const ab = hero.FindAbilityByName(showList[i]);
        if (ab !== undefined && !ab.IsNull()) {
            ab.SetHidden(false);
            ab.SetActivated(true);
        }
    }
    const wantMod = isSai ? "modifier_kez_sai" : "modifier_kez_katana";
    hero.RemoveModifierByName(isSai ? "modifier_kez_katana" : "modifier_kez_sai");
    if (hero.IsAlive() && !hero.HasModifier(wantMod)) {
        const weaponAbName = isSai ? "kez_shodo_sai" : "kez_kazurai_katana";
        const wAb = hero.FindAbilityByName(weaponAbName);
        if (wAb !== undefined && !wAb.IsNull() && wAb.GetLevel() >= 1) {
            wAb.RefreshIntrinsicModifier();
        }
        if (!hero.HasModifier(wantMod)) {
            hero.AddNewModifier(hero, wAb ?? swAb, wantMod, {});
        }
    }
}

function swapAbilityIntoBarSlot(
    hero: CDOTA_BaseNPC_Hero,
    targetAbName: string,
    slotIdx: number,
): CDOTABaseAbility | undefined {
    let ab = hero.FindAbilityByName(targetAbName);
    if (ab === undefined || ab.IsNull()) {
        ab = hero.AddAbility(targetAbName);
    }
    if (ab === undefined || ab.IsNull()) return undefined;
    const curSlot = hero.GetAbilityByIndex(slotIdx);
    if (curSlot !== undefined && !curSlot.IsNull()) {
        const curName = curSlot.GetAbilityName();
        if (curName !== "" && curName !== targetAbName) {
            hero.SwapAbilities(curName, targetAbName, false, true);
        }
    }
    const resolved = hero.FindAbilityByName(targetAbName);
    if (resolved !== undefined && !resolved.IsNull()) {
        resolved.SetHidden(false);
        resolved.SetActivated(true);
        return resolved;
    }
    return undefined;
}

function setupEnemyCustomBirthKit(
    hero: CDOTA_BaseNPC_Hero,
    customKit: NonNullable<(typeof INVOKER_BIRTH_KITS_BY_UID_GEN)[string]>,
    basicRank: number,
    ultRank: number,
): CDOTABaseAbility[] {
    const keepSet: Record<string, true | undefined> = {};
    const markKeep = (rawName: string | undefined): void => {
        if (rawName === undefined || rawName === "") return;
        keepSet[rawName] = true;
        const rt = resolveRuntimeAbilityName(hero, rawName);
        if (rt !== "") keepSet[rt] = true;
    };
    markKeep(customKit.innate0);
    markKeep(customKit.basic0);
    markKeep(customKit.basic1);
    markKeep(customKit.basic2);
    markKeep(customKit.ult0);

    const cap = hero.GetAbilityCount();
    for (let i = 0; i < cap; i++) {
        const ab = hero.GetAbilityByIndex(i);
        if (ab === undefined || ab.IsNull()) continue;
        const abName = ab.GetAbilityName();
        if (
            abName === "" ||
            abName === "generic_hidden" ||
            abName === "ot_omg_empty_basic" ||
            abName === "ot_omg_empty_ult" ||
            abName === "attribute_bonus" ||
            string.sub(abName, 1, 14) === "special_bonus_" ||
            string.sub(abName, 1, 17) === "ad_special_bonus_" ||
            keepSet[abName] === true
        ) {
            continue;
        }
        const intr = ab.GetIntrinsicModifierName();
        if (intr !== undefined && intr !== "") {
            hero.RemoveModifierByName(intr);
        }
        ab.SetHidden(true);
        ab.SetActivated(false);
        if (ab.NumModifiersUsingAbility() === 0 && ab.GetLevel() > 0) {
            ab.SetLevel(0);
        }
    }

    const tracked: CDOTABaseAbility[] = [];
    const kitSlots: readonly [string, number, boolean][] = [
        [customKit.basic0, 0, false],
        [customKit.basic1, 1, false],
        [customKit.basic2, 2, false],
        [customKit.ult0, 5, true],
    ];
    for (let i = 0; i < kitSlots.length; i++) {
        const [rawName, barIdx, isUlt] = kitSlots[i];
        if (rawName === "") continue;
        const rtName = resolveRuntimeAbilityName(hero, rawName);
        if (rtName !== rawName) {
            const origAb = hero.FindAbilityByName(rawName);
            if (origAb !== undefined && !origAb.IsNull()) {
                origAb.SetHidden(true);
                origAb.SetActivated(false);
                if (origAb.NumModifiersUsingAbility() === 0 && origAb.GetLevel() > 0) {
                    origAb.SetLevel(0);
                }
            }
        }
        const ab = swapAbilityIntoBarSlot(hero, rtName, barIdx);
        if (ab !== undefined && !ab.IsNull()) {
            const maxLv = math.max(1, ab.GetMaxLevel());
            if (isUlt && ultRank === 0) {
                if (ab.GetLevel() > 0) ab.SetLevel(0);
                ab.SetActivated(false);
                continue;
            }
            ab.SetLevel(math.min(maxLv, isUlt ? ultRank : basicRank));
            ab.RefreshIntrinsicModifier();
            tracked.push(ab);
        }
    }

    if (customKit.innate0 !== undefined && customKit.innate0 !== "") {
        const rtInn = resolveRuntimeAbilityName(hero, customKit.innate0);
        let innAb = hero.FindAbilityByName(rtInn);
        if (innAb === undefined || innAb.IsNull()) innAb = hero.AddAbility(rtInn);
        if (innAb !== undefined && !innAb.IsNull()) {
            innAb.SetLevel(1);
            const innMeta = HeroBirthGen.GENERATED_HERO_BIRTH_ABILITY_META[rtInn];
            innAb.SetHidden(innMeta?.isActiveInnate !== true);
            innAb.SetActivated(true);
            innAb.RefreshIntrinsicModifier();
            const innIntr = innAb.GetIntrinsicModifierName();
            if (innIntr !== undefined && innIntr !== "") {
                hero.FindModifierByName(innIntr)?.ForceRefresh();
            }
        }
    }
    return tracked;
}

function levelLinkedCompanionsForCore(
    hero: CDOTA_BaseNPC_Hero,
    coreAbilities: readonly CDOTABaseAbility[],
): void {
    const levelOne = (compName: string, refLv: number): void => {
        if (compName === "" || UNSAFE_ENEMY_HERO_ABILITIES[compName] === true) return;
        const cAb = hero.FindAbilityByName(compName);
        if (cAb !== undefined && !cAb.IsNull()) {
            const maxLv = math.max(1, cAb.GetMaxLevel());
            if (cAb.GetLevel() < 1) {
                cAb.SetLevel(math.min(maxLv, math.max(1, refLv)));
            }
            cAb.SetActivated(true);
        }
    };
    for (let i = 0; i < coreAbilities.length; i++) {
        const ab = coreAbilities[i];
        if (ab === undefined || ab.IsNull()) continue;
        const refLv = math.max(1, ab.GetLevel());
        const compsRt = OmgCat.LINKED_COMPANIONS[ab.GetAbilityName()];
        if (compsRt !== undefined) {
            for (let k = 0; k < compsRt.length; k++) levelOne(compsRt[k], refLv);
        }
    }
}

function enemyUltimateRank(level: number): number {
    let rank = 0;
    for (const threshold of BALANCE.combat.enemyCmUltimateLevels) {
        if (level < threshold) break;
        rank++;
    }
    return rank;
}

function levelEnemyCmBirthAbilities(
    hero: CDOTA_BaseNPC_Hero,
    cm: CommanderMeta,
    targetLevel: number,
): CDOTABaseAbility[] {
    const curLv = math.max(1, hero.GetLevel());
    for (let lv = curLv; lv < targetLevel; lv++) {
        hero.HeroLevelUp(false);
    }

    const ultRank = enemyUltimateRank(targetLevel);
    const basicRank = targetLevel >= 11 ? 4 : targetLevel >= 7 ? 3 : targetLevel >= 4 ? 2 : 1;

    const customKit = INVOKER_BIRTH_KITS_BY_UID_GEN[cm.uid];
    if (customKit !== undefined && cm.heroNpc !== "npc_dota_hero_kez") {
        const customCore = setupEnemyCustomBirthKit(hero, customKit, basicRank, ultRank);
        levelLinkedCompanionsForCore(hero, customCore);
        syncHeroOverhaulsSafe(hero);
        sanitizeEnemyBadguyPassives(hero);
        hero.SetAbilityPoints(0);
        return customCore;
    }

    const isKez = cm.heroNpc === "npc_dota_hero_kez";
    const isKezSai = isKez && customKit?.basic2 === "kez_shodo_sai";
    if (isKez) {
        syncEnemyKezFixedStance(hero, isKezSai);
    }

    const activeAbByOrigName: Record<string, CDOTABaseAbility | undefined> = {};
    const fallbackCore: CDOTABaseAbility[] = [];
    const handledNames: Record<string, true | undefined> = {};
    const abCount = hero.GetAbilityCount();
    for (let i = 0; i < abCount; i++) {
        const ab = hero.GetAbilityByIndex(i);
        if (ab === undefined || ab.IsNull()) continue;
        const abName = ab.GetAbilityName();
        if (abName === "" || handledNames[abName] === true) continue;

        if (UNSAFE_ENEMY_HERO_ABILITIES[abName] === true) {
            ab.SetLevel(0);
            ab.SetActivated(false);
            continue;
        }
        if (isKez && abName === "kez_switch_weapons") continue;
        if (string.sub(abName, 1, 14) === "special_bonus_" || string.sub(abName, 1, 17) === "ad_special_bonus_") {
            continue;
        }
        const birthMeta = HeroBirthGen.GENERATED_HERO_BIRTH_ABILITY_META[abName];
        const isBirthInnate =
            birthMeta?.category === "INNATE" ||
            (ab as CDOTABaseAbility & { IsInnateAbility?: () => boolean }).IsInnateAbility?.() === true;
        if (ab.IsHidden() && !isBirthInnate) continue;

        let activeAb = ab;
        const rtName = resolveRuntimeAbilityName(hero, abName);
        if (rtName !== "" && rtName !== abName && UNSAFE_ENEMY_HERO_ABILITIES[rtName] !== true) {
            let rtAb = hero.FindAbilityByName(rtName);
            if (rtAb === undefined || rtAb.IsNull()) {
                rtAb = hero.AddAbility(rtName);
            }
            if (rtAb !== undefined && !rtAb.IsNull()) {
                hero.SwapAbilities(abName, rtName, false, true);
                if (ab.GetLevel() > 0) ab.SetLevel(0);
                const oldIntr = ab.GetIntrinsicModifierName();
                if (oldIntr !== undefined && oldIntr !== "") {
                    hero.RemoveModifierByName(oldIntr);
                }
                ab.SetHidden(true);
                ab.SetActivated(false);
                rtAb.SetHidden(
                    isBirthInnate
                        ? HeroBirthGen.GENERATED_HERO_BIRTH_ABILITY_META[rtName]?.isActiveInnate !== true
                        : false,
                );
                rtAb.SetActivated(true);
                activeAb = rtAb;
                handledNames[rtName] = true;
            }
        }
        handledNames[abName] = true;
        activeAbByOrigName[abName] = activeAb;
        if (rtName !== "" && rtName !== abName) {
            activeAbByOrigName[rtName] = activeAb;
        }

        const effName = activeAb.GetAbilityName();
        const maxLv = math.max(1, activeAb.GetMaxLevel());
        const isUlt = activeAb.GetAbilityType() === AbilityTypes.ULTIMATE;
        const meta =
            HeroBirthGen.GENERATED_HERO_BIRTH_ABILITY_META[effName] ??
            HeroBirthGen.GENERATED_HERO_BIRTH_ABILITY_META[abName];
        const abExt = activeAb as CDOTABaseAbility & { IsInnateAbility?: () => boolean };
        const isInnate = isBirthInnate || meta?.category === "INNATE" || abExt.IsInnateAbility?.() === true;
        if (isInnate) {
            activeAb.SetLevel(1);
            activeAb.SetActivated(true);
        } else {
            const wantLv = math.min(maxLv, isUlt || meta?.category === "ULTIMATE" ? ultRank : basicRank);
            if (wantLv === 0) {
                if (activeAb.GetLevel() > 0) activeAb.SetLevel(0);
                activeAb.SetActivated(false);
                continue;
            }
            activeAb.SetLevel(wantLv);
            activeAb.SetActivated(true);
            if (fallbackCore.length < 4) {
                fallbackCore.push(activeAb);
            }
        }
        activeAb.RefreshIntrinsicModifier();
        const intr = activeAb.GetIntrinsicModifierName();
        if (intr !== undefined && intr !== "") {
            hero.FindModifierByName(intr)?.ForceRefresh();
        }
    }

    const trackedCore: CDOTABaseAbility[] = [];
    const layout = HeroBirthGen.GENERATED_HERO_BIRTH_LAYOUTS[cm.heroNpc];
    const layoutNames: readonly string[] | undefined = isKez
        ? isKezSai
            ? KEZ_SAI_ABILITIES
            : KEZ_KATANA_ABILITIES
        : layout !== undefined
          ? [layout.basic0 ?? "", layout.basic1 ?? "", layout.basic2 ?? "", layout.ult0 ?? ""]
          : undefined;
    if (layoutNames !== undefined) {
        for (let k = 0; k < layoutNames.length; k++) {
            const rawName = layoutNames[k];
            if (rawName === "" || UNSAFE_ENEMY_HERO_ABILITIES[rawName] === true) continue;
            const rtName = resolveRuntimeAbilityName(hero, rawName);
            if (UNSAFE_ENEMY_HERO_ABILITIES[rtName] === true) continue;
            const ab =
                activeAbByOrigName[rawName] ??
                (rtName !== rawName ? hero.FindAbilityByName(rtName) : undefined) ??
                hero.FindAbilityByName(rawName);
            if (ab !== undefined && !ab.IsNull() && !ab.IsHidden()) {
                const isUltSlot = k === 3 || ab.GetAbilityType() === AbilityTypes.ULTIMATE;
                if (isUltSlot && ultRank === 0) {
                    if (ab.GetLevel() > 0) ab.SetLevel(0);
                    ab.SetActivated(false);
                    continue;
                }
                if (ab.GetLevel() < 1) {
                    const maxLv = math.max(1, ab.GetMaxLevel());
                    ab.SetLevel(math.max(1, isUltSlot ? math.min(maxLv, ultRank) : math.min(maxLv, basicRank)));
                    ab.SetActivated(true);
                    ab.RefreshIntrinsicModifier();
                }
                trackedCore.push(ab);
            }
        }
    }
    if (trackedCore.length === 0) {
        for (let k = 0; k < fallbackCore.length && trackedCore.length < 4; k++) {
            trackedCore.push(fallbackCore[k]);
        }
    }

    if (isKez) {
        syncEnemyKezFixedStance(hero, isKezSai);
    }
    levelLinkedCompanionsForCore(hero, trackedCore);
    syncHeroOverhaulsSafe(hero);
    sanitizeEnemyBadguyPassives(hero);
    hero.SetAbilityPoints(0);
    return trackedCore;
}

function unlockEnemyCmScepterAndShardCompanions(
    hero: CDOTA_BaseNPC_Hero,
    coreAbilities: readonly CDOTABaseAbility[],
    targetLevel: number,
): void {
    grantInnateZeroStatScepterAndShard(hero);

    const grantedAbs: string[] = [];
    const directGrants: Record<string, true | undefined> = {};
    const pushGrantWithComps = (abName: string): void => {
        if (
            abName === "" ||
            UNSAFE_ENEMY_HERO_ABILITIES[abName] === true ||
            HeroBirthGen.CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES[abName] === true
        ) {
            return;
        }
        if (
            MutCat.GENERATED_COMPANION_TO_PARENT_MAP[abName] === undefined &&
            HeroBirthGen.CHAINED_SUB_ABILITY_EXCLUDED_ABILITIES[abName] !== true
        ) {
            directGrants[abName] = true;
        }
        if (grantedAbs.indexOf(abName) < 0) grantedAbs.push(abName);
        const comps = MutCat.GENERATED_PARENT_TO_COMPANIONS_MAP[abName];
        if (comps !== undefined) {
            for (let i = 0; i < comps.length; i++) {
                const c = comps[i];
                if (
                    c !== "" &&
                    UNSAFE_ENEMY_HERO_ABILITIES[c] !== true &&
                    HeroBirthGen.CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES[c] !== true &&
                    grantedAbs.indexOf(c) < 0
                ) {
                    grantedAbs.push(c);
                }
            }
        }
    };
    const pushSpec = (spec: HeroBirthGen.HeroScepterShardGrantSpec | undefined): void => {
        if (spec === undefined) return;
        if (spec.scepter !== undefined) {
            for (let i = 0; i < spec.scepter.length; i++) pushGrantWithComps(spec.scepter[i]);
        }
        if (spec.shard !== undefined) {
            for (let i = 0; i < spec.shard.length; i++) pushGrantWithComps(spec.shard[i]);
        }
    };

    pushSpec(HeroBirthGen.GENERATED_HERO_SCEPTER_SHARD_GRANTS[hero.GetUnitName()]);
    const p2ss = HeroBirthGen.GENERATED_PARENT_TO_SCEPTER_SHARD_COMPANIONS;
    for (let i = 0; i < coreAbilities.length; i++) {
        const ab = coreAbilities[i];
        if (ab === undefined || ab.IsNull()) continue;
        const abName = ab.GetAbilityName();
        pushSpec(p2ss[abName]);
        if (string.sub(abName, 1, 3) === "ot_") {
            pushSpec(p2ss[string.sub(abName, 4)]);
        }
    }

    const ultRank = math.max(1, enemyUltimateRank(targetLevel));
    for (let i = 0; i < grantedAbs.length; i++) {
        const gName = grantedAbs[i];
        let gAb = hero.FindAbilityByName(gName);
        if (gAb === undefined || gAb.IsNull()) {
            gAb = hero.AddAbility(gName);
        }
        if (gAb !== undefined && !gAb.IsNull()) {
            const wantLv = math.min(math.max(1, gAb.GetMaxLevel()), ultRank);
            if (gAb.GetLevel() < wantLv) {
                gAb.SetLevel(wantLv);
            }
            gAb.SetActivated(true);
            const isHiddenPassiveGrant = gAb.IsPassive() && (getSafeBehaviorBits(gAb) & AbilityBehavior.HIDDEN) !== 0;
            if (
                directGrants[gName] === true &&
                HeroBirthGen.CHAINED_SUB_ABILITY_EXCLUDED_ABILITIES[gName] !== true &&
                !isHiddenPassiveGrant
            ) {
                gAb.SetHidden(false);
            } else if (gName === "snapfire_spit_creep") {
                gAb.SetHidden(!hero.HasModifier("modifier_snapfire_gobble_up_belly_has_unit"));
            } else {
                gAb.SetHidden((getSafeBehaviorBits(gAb) & AbilityBehavior.HIDDEN) !== 0);
            }
            gAb.EndCooldown();
            (gAb as CDOTABaseAbility & { RefreshCharges?: () => void }).RefreshCharges?.();
            gAb.RefreshIntrinsicModifier();
        }
    }

    const abCnt = math.min(32, hero.GetAbilityCount());
    for (let i = 0; i < abCnt; i++) {
        const ab = hero.GetAbilityByIndex(i);
        if (ab === undefined || ab.IsNull()) continue;
        const nm = ab.GetAbilityName();
        if (HeroBirthGen.CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES[nm] === true) {
            if (ab.GetLevel() > 0) ab.SetLevel(0);
            ab.SetActivated(false);
            ab.SetHidden(true);
        }
    }
    syncHeroOverhaulsSafe(hero);
    hero.SetAbilityPoints(0);
}

function isShopItemAllowedForEnemyCm(
    itemName: string,
    isRanged: boolean,
    allowLuxury: boolean,
    chosen: readonly string[],
): boolean {
    if (itemName === "" || isAegisItem(itemName) || EXCLUDED_ENEMY_SHOP_ITEMS[itemName] === true) return false;
    if (NEUTRAL_SLOT_BY_ITEM[itemName] !== undefined) return false;
    if (chosen.indexOf(itemName) >= 0) return false;
    if (isRanged && itemName === "item_bfury") return false;
    if (!isRanged && itemName === "item_hurricane_pike") return false;
    if (!allowLuxury) {
        if ((ITEM_PROFILES[itemName]?.enemyAvailabilityTier ?? 1) >= 3) return false;
    }
    return true;
}

function equipEnemyCmProceduralItems(
    hero: CDOTA_BaseNPC_Hero,
    cmUid: string,
    tierSpec: HeroEncounterTierSpecGen,
    actNum: 1 | 2 | 3 | 4 | 5,
    round: number,
    isTwin: boolean,
    rng: SeededRng,
): void {
    const actIdx = actNum - 1;
    const activeCount = math.max(0, math.min(6, math.floor(tierSpec.activeItemsByAct[actIdx] ?? 0)));
    const neutralSlots = math.max(0, math.min(2, math.floor(tierSpec.neutralSlots ?? 0)));
    const neutralMaxRarity = math.max(1, math.min(4, math.floor(tierSpec.neutralRarityByAct[actIdx] ?? 1)));
    const role = inferHeroPrimaryRole(hero);
    const isRanged = hero.IsRangedAttacker();
    const allowLuxury = actNum >= 3 || tierSpec.tier >= 5;
    const archBuild = getEnemyCmArchetypeBuild(cmUid);

    const eIdx = SoA.uEntIdx(hero);
    if (eIdx >= 0) SoA.setUnitFlag(eIdx, UnitFlag.ALLOW_ITEM_SYNC);

    const chosenActive: string[] = [];
    if (archBuild !== undefined) {
        const slotPools = isTwin ? archBuild.twinSlots : archBuild.mainSlots;
        for (let s = 0; s < activeCount && s < slotPools.length; s++) {
            const pool = slotPools[s];
            const valid: string[] = [];
            for (let k = 0; k < pool.length; k++) {
                if (isShopItemAllowedForEnemyCm(pool[k], isRanged, allowLuxury, chosenActive)) {
                    valid.push(pool[k]);
                }
            }
            if (valid.length > 0) {
                chosenActive.push(valid[rng.nextInt(0, valid.length - 1)]);
            }
        }
    }

    const pickShopFallback = (wantRole: ItemRoleTag | "ANY"): string | undefined => {
        const cands: string[] = [];
        for (let i = 0; i < SHOP_ITEMS.length; i++) {
            const it = SHOP_ITEMS[i];
            if (!isShopItemAllowedForEnemyCm(it.itemName, isRanged, allowLuxury, chosenActive)) continue;
            if (wantRole !== "ANY" && it.roleTag !== wantRole && it.roleTag !== "UNIVERSAL") continue;
            cands.push(it.itemName);
        }
        if (cands.length === 0) return undefined;
        return cands[rng.nextInt(0, cands.length - 1)];
    };

    if (chosenActive.length === 0 && activeCount >= 2) {
        const boots = BOOT_ITEMS_BY_ROLE[role] ?? BOOT_ITEMS_BY_ROLE.UNIVERSAL;
        const bootPick = boots[rng.nextInt(0, boots.length - 1)];
        if (bootPick !== undefined) chosenActive.push(bootPick);
    }
    while (chosenActive.length < activeCount) {
        const wantRole: ItemRoleTag | "ANY" =
            !isTwin && chosenActive.length === activeCount - 1 && activeCount >= 4 ? "TANK_AURA" : role;
        const pick = pickShopFallback(wantRole) ?? pickShopFallback("ANY");
        if (pick === undefined) break;
        chosenActive.push(pick);
    }

    for (let s = 0; s < chosenActive.length && s < 6; s++) {
        EnemyDispenser.addLockedActiveSlotItem(hero, chosenActive[s], s);
    }

    const pickArchNeutral = (slot: 15 | 16): string | undefined => {
        if (archBuild === undefined) return undefined;
        const nMap = isTwin ? archBuild.twinNeutrals : archBuild.mainNeutrals;
        for (let r = neutralMaxRarity; r >= 1; r--) {
            const pool = nMap[tostring(r)];
            if (pool === undefined) continue;
            const valid: string[] = [];
            for (let k = 0; k < pool.length; k++) {
                const nm = pool[k];
                if (EXCLUDED_ENEMY_NEUTRAL_ITEMS[nm] === true || NEUTRAL_SLOT_BY_ITEM[nm] !== slot) continue;
                valid.push(nm);
            }
            if (valid.length > 0) return valid[rng.nextInt(0, valid.length - 1)];
        }
        return undefined;
    };
    const pickFallbackNeutral = (slot: 15 | 16, exactRarity: boolean, matchRole: boolean): string | undefined => {
        const cands: string[] = [];
        for (let i = 0; i < NEUTRAL_ITEMS.length; i++) {
            const it = NEUTRAL_ITEMS[i];
            if (EXCLUDED_ENEMY_NEUTRAL_ITEMS[it.itemName] === true) continue;
            if (NEUTRAL_SLOT_BY_ITEM[it.itemName] !== slot) continue;
            if (exactRarity ? it.rarity !== neutralMaxRarity : it.rarity > neutralMaxRarity) continue;
            if (matchRole && it.roleTag !== role && it.roleTag !== "UNIVERSAL") continue;
            cands.push(it.itemName);
        }
        if (cands.length === 0) return undefined;
        return cands[rng.nextInt(0, cands.length - 1)];
    };

    for (let n = 0; n < neutralSlots && n < NEUTRAL_SLOTS.length; n++) {
        const slot = NEUTRAL_SLOTS[n];
        const pick =
            pickArchNeutral(slot) ??
            pickFallbackNeutral(slot, true, true) ??
            pickFallbackNeutral(slot, true, false) ??
            pickFallbackNeutral(slot, false, true) ??
            pickFallbackNeutral(slot, false, false);
        if (pick !== undefined) EnemyDispenser.addLockedNeutralOrTpSlotItem(hero, pick, slot);
    }

    if (eIdx >= 0) SoA.clearUnitFlag(eIdx, UnitFlag.ALLOW_ITEM_SYNC);

    (globalThis as { __otSyncPakItemHooks?: (u: CDOTA_BaseNPC) => void }).__otSyncPakItemHooks?.(hero);
    EnemyDispenser.ensureEnemyInnateHeartPassive(hero, round, false);
}

function mountEnemyCmMutators(
    hero: CDOTA_BaseNPC_Hero,
    coreAbilities: readonly CDOTABaseAbility[],
    tierSpec: HeroEncounterTierSpecGen,
    previewMutIdx: number,
    isTwin: boolean,
    rng: SeededRng,
): void {
    const eIdx = SoA.uEntIdx(hero);
    if (eIdx <= 0 || coreAbilities.length === 0) return;

    const limit = isTwin ? tierSpec.twinMutCount : tierSpec.mutCount;
    const useChampionPool = tierSpec.useChampionMutPool ?? tierSpec.tier >= 5;
    const driverEntries: ExternalUnitDriverSpec[] = [];
    const order: number[] = [];
    let previewHost = -1;
    for (let i = coreAbilities.length - 1; i >= 0 && limit > 0; i--) {
        const ab = coreAbilities[i];
        if (ab === undefined || ab.IsNull()) continue;
        const compat = getCompatibleEnemyMutators(ab.GetAbilityName(), useChampionPool);
        if (compat.length === 0) continue;
        if (previewHost < 0 && previewMutIdx > 0 && compat.some(spec => spec.idx === previewMutIdx)) {
            previewHost = i;
            order.unshift(i);
        } else {
            order.push(i);
        }
    }

    for (let i = 0; i < order.length && driverEntries.length < limit; i++) {
        const sIdx = order[i];
        const ab = coreAbilities[sIdx];
        const abName = ab.GetAbilityName();
        const chosenMutIdx =
            sIdx === previewHost
                ? previewMutIdx
                : pickAffinityWeightedMutator(abName, getCompatibleEnemyMutators(abName, useChampionPool), rng);
        if (chosenMutIdx <= 0) continue;
        driverEntries.push({
            ability: ab,
            mutatorIdx: chosenMutIdx as MutCat.OmgMutatorIndex,
            slotId: DEFAULT_MUTATOR_SLOT_IDS[math.min(sIdx, DEFAULT_MUTATOR_SLOT_IDS.length - 1)],
        });
    }
    if (!hero.HasModifier(OmgMod.modifier_ot_external_spell_overrides.name)) {
        hero.AddNewModifier(hero, undefined, OmgMod.modifier_ot_external_spell_overrides.name, {});
    }
    if (driverEntries.length > 0) {
        OmgArbiter.registerExternalUnitDrivers(hero, driverEntries);
    }
}

function bakeEnemyCmHeroStats(
    hero: CDOTA_BaseNPC_Hero,
    tierSpec: HeroEncounterTierSpecGen,
    plan: AmonScalingPlan,
    opts: {
        extraArmor: number;
        hpScale: number;
        atkScale: number;
        roundAsBonus: number;
        roundSpellAmpPct: number;
        isTwin: boolean;
        soloWaveAtkScale: number;
    },
): void {
    hero.CalculateStatBonus(true);

    const effHpScale =
        opts.hpScale <= 1.0 ? opts.hpScale : 1.0 + math.pow(opts.hpScale - 1.0, 1.16) * 0.84;
    const effAtkScale = 1.0 + (opts.atkScale - 1.0) * 0.36;
    const twinHpFactor = opts.isTwin ? (tierSpec.assassinHpMult > 0 ? tierSpec.assassinHpMult : 0.65) : 1.0;
    const twinAtkFactor = opts.isTwin ? (tierSpec.assassinAtkMult > 0 ? tierSpec.assassinAtkMult : 0.90) : 1.0;

    const limits = BALANCE.director.encounters;
    const curMaxHp = hero.GetMaxHealth();
    const logicalCurHp = math.max(curMaxHp, BearStats.computeLogicalHeroMaxHp(hero));
    const minHpFloor = BALANCE.combat.enemyCmBaseHpFloor * effHpScale * tierSpec.hpMult * twinHpFactor;
    const targetHp = math.max(
        limits.heroHpMinimum,
        math.max(minHpFloor, logicalCurHp * effHpScale * tierSpec.hpMult * twinHpFactor),
    );
    const projectedFinalHp = NativeStat.validateProjectedHealth(
        targetHp * (1 + plan.hpBonusPct * 0.01),
        "projected enemy hero health",
    );
    const hpDelta = targetHp - curMaxHp;
    let negHpFlat = 0;
    if (hpDelta > 0) {
        hero.SetBaseMaxHealth(
            NativeStat.validateProjectedHealth(hero.GetBaseMaxHealth() + hpDelta, "enemy hero base health"),
        );
    } else if (hpDelta < 0) {
        const curBaseHp = hero.GetBaseMaxHealth();
        const nextBaseHp = math.max(1, curBaseHp + hpDelta);
        const appliedBaseDelta = nextBaseHp - curBaseHp;
        if (appliedBaseDelta !== 0) {
            hero.SetBaseMaxHealth(nextBaseHp);
        }
        const remDelta = hpDelta - appliedBaseDelta;
        if (remDelta < 0) {
            negHpFlat = remDelta;
        }
    }

    const nativeAtkAvg = (hero.GetBaseDamageMin() + hero.GetBaseDamageMax()) * 0.5;
    const logicalAtkAvg = math.max(
        limits.heroAttackReference,
        math.max(nativeAtkAvg, BearStats.computeLogicalHeroBaseAttack(hero)),
    );
    const targetAtk = math.max(
        logicalAtkAvg,
        logicalAtkAvg * effAtkScale * tierSpec.atkMult * twinAtkFactor * opts.soloWaveAtkScale,
    );
    const atkDelta = math.max(0, targetAtk - nativeAtkAvg);
    if (atkDelta > 0) {
        const min = hero.GetBaseDamageMin() + atkDelta;
        const max = hero.GetBaseDamageMax() + atkDelta;
        NativeStat.validateProjectedAttack(math.abs(min), "enemy hero minimum damage");
        NativeStat.validateProjectedAttack(math.abs(max), "enemy hero maximum damage");
        hero.SetBaseDamageMin(min);
        hero.SetBaseDamageMax(max);
    }

    const extraArmor = math.max(0, tierSpec.armorBonus + math.max(0, opts.extraArmor * 0.35));
    if (extraArmor > 0) {
        hero.SetPhysicalArmorBaseValue(hero.GetPhysicalArmorBaseValue() + extraArmor);
    }

    const totalAs = math.max(0, opts.roundAsBonus + (tierSpec.asBonus ?? 0) + plan.attackSpeedBonus);
    const totalSpellAmp = math.max(0, opts.roundSpellAmpPct + (tierSpec.spellAmpPct ?? 0) + plan.spellAmpBonusPct);
    const combinedMr = math.min(60, math.max(0, tierSpec.mrBonusPct + plan.magicResistBonusPct));
    const combinedSr = math.min(65, math.max(0, tierSpec.statusResPct + plan.statusResistPct));
    Mods.applyAstralProjection(hero, {
        hp_pct: math.max(0, plan.hpBonusPct),
        hp_flat: math.max(-limits.heroNegativeHpLimit, negHpFlat),
        atk_pct: math.max(0, plan.atkBonusPct),
        as_bonus: totalAs,
        armor_bonus: math.max(0, plan.armorBonus),
        mr_bonus: combinedMr,
        status_res: combinedSr,
        spell_amp: totalSpellAmp,
    });
    const eIdx = SoA.uEntIdx(hero);
    if (eIdx > 0) {
        SoA.UnitStateSoA.spellAmpPct[eIdx] = 0;
        SoA.UnitStateSoA.logicalMaxHp[eIdx] = projectedFinalHp;
    }

    hero.CalculateStatBonus(true);
    if (hero.GetMaxMana() < limits.heroManaMinimum) {
        hero.SetMaxMana(limits.heroManaMinimum);
    }
    hero.SetHealth(hero.GetMaxHealth());
    hero.SetMana(hero.GetMaxMana());
}

export interface EnemyHeroSpawnParams {
    readonly cmUid: string;
    readonly tier: number;
    readonly anchor: Vector;
    readonly faceDir: Vector;
    readonly act?: 1 | 2 | 3 | 4 | 5;
    readonly round?: number;
    readonly targetLevel?: number;
    readonly runSeed?: number;
    readonly extraArmor?: number;
    readonly hpScale?: number;
    readonly atkScale?: number;
    readonly roundAsBonus?: number;
    readonly roundSpellAmpPct?: number;
    readonly edicts?: readonly string[];
    readonly previewMutIdx?: number;
    readonly soloWaveAtkScale?: number;
    readonly isTwin?: boolean;
    readonly tankUnit?: CDOTA_BaseNPC;
    readonly amonPlan?: AmonScalingPlan;
    readonly applyEdictsToEnemy?: (e: CDOTA_BaseNPC, edicts: readonly string[], isCaptain: boolean) => void;
    readonly registerDamageUnit?: (hero: CDOTA_BaseNPC_Hero) => void;
    readonly onHeroSpawned?: (hero: CDOTA_BaseNPC_Hero) => void;
}

/**
 * Core real-hero spawner for enemy `CM*` Hero Encounters (and optional TI2022-emblem Assassin Twin
 * when `BALANCE.combat.optionalMechanics.twinBossesEnabled === true`).
 */
export function spawnEnemyHeroEncounter(params: EnemyHeroSpawnParams): CDOTA_BaseNPC_Hero | undefined {
    const isTwin = params.isTwin === true;
    if (isTwin && !isTwinBossesEnabled()) {
        return undefined;
    }

    const cm = lookupCommanderMeta(params.cmUid);
    if (cm === undefined || cm.heroNpc === "") return undefined;

    const host = getRuntimeHost();
    const round = math.max(1, math.floor(params.round ?? host?.getRound() ?? 1));
    const actNum = params.act ?? resolveCampaignActNumber(round);
    const tierSpec = resolveHeroEncounterTierSpec(params.tier);
    const lvOffset = tierSpec.levelOffset ?? (tierSpec.tier - 2);
    const defaultLv = math.max(2, math.min(30, math.min(30, 1 + round) + lvOffset));
    const baseTargetLv = params.targetLevel !== undefined ? math.max(1, math.min(30, math.floor(params.targetLevel))) : defaultLv;
    const targetLevel = isTwin && tierSpec.tier <= 4 ? math.max(2, baseTargetLv - 1) : baseTargetLv;

    const hero = CreateUnitByName(
        cm.heroNpc,
        params.anchor,
        false,
        undefined,
        undefined,
        DotaTeam.BADGUYS,
    ) as CDOTA_BaseNPC_Hero | undefined;
    if (hero === undefined || hero.IsNull()) return undefined;

    hero.SetRespawnsDisabled(false);
    hero.SetTimeUntilRespawn(9999.0);
    hero.SetIdleAcquire(true);
    hero.SetAcquisitionRange(9999);

    const eIdx = SoA.uEntIdx(hero);
    if (eIdx >= 0) {
        SoA.UnitStateSoA.enemyCombatRole[eIdx] = isTwin ? SoA.ENEMY_ROLE_ASSASSIN : SoA.ENEMY_ROLE_TANK;
        SoA.UnitStateSoA.assassinReinforceState[eIdx] = SoA.ASSASSIN_STATE_NONE;
        SoA.UnitStateSoA.pairPartnerEntIdx[eIdx] = -1;
        SoA.setUnitFlag(eIdx, UnitFlag.IS_ENEMY_LEADER | UnitFlag.IS_CAPTAIN | UnitFlag.HAS_ACTIVE_SPELLS);
        SoA.setUnitFlag2(eIdx, UnitFlag2.ENEMY_CM_HERO);
    }

    Dresser.dressRosterHero(hero, cm.uid);
    if (isTwin) {
        Mods.modifier_ot_enemy_assassin_ti2022_emblem.apply(hero, hero, undefined, {});
    }

    FindClearSpaceForUnit(hero, params.anchor, true);
    hero.SetForwardVector(params.faceDir);

    const coreAbilities = levelEnemyCmBirthAbilities(hero, cm, targetLevel);
    const upgradesFrom = BALANCE.combat.enemyCmUpgradesFromRound;
    if (upgradesFrom > 0 && round >= upgradesFrom) {
        unlockEnemyCmScepterAndShardCompanions(hero, coreAbilities, targetLevel);
    }
    const seedVal = params.runSeed ?? host?.runSeed ?? 1;
    const rng = new SeededRng(hashStr32(`cm:${seedVal}:${round}:${cm.uid}:${isTwin ? "twin" : "main"}`));

    const gearFrom = BALANCE.combat.enemyCmEquipmentFromRound;
    if (gearFrom > 0 && round >= gearFrom) {
        equipEnemyCmProceduralItems(hero, cm.uid, tierSpec, actNum, round, isTwin, rng);
    }

    mountEnemyCmMutators(hero, coreAbilities, tierSpec, params.previewMutIdx ?? 0, isTwin, rng);

    const plan =
        isAmonDirectorEnabled() && params.amonPlan !== undefined
            ? params.amonPlan
            : makeNeutralAmonScalingPlan(round);

    bakeEnemyCmHeroStats(hero, tierSpec, plan, {
        extraArmor: params.extraArmor ?? 0,
        hpScale: params.hpScale ?? 1.0,
        atkScale: params.atkScale ?? 1.0,
        roundAsBonus: params.roundAsBonus ?? 0,
        roundSpellAmpPct: params.roundSpellAmpPct ?? 0,
        isTwin,
        soloWaveAtkScale: params.soloWaveAtkScale ?? 1.0,
    });
    if (eIdx >= 0 && (SoA.UnitStateSoA.equipItemPotencyFrac[eIdx] ?? 0) > 0) {
        refreshCarrierCustomItemSpecials(hero, -1, true);
    }

    BearStats.commitSpiritBearBuild(hero);
    if (params.applyEdictsToEnemy !== undefined && params.edicts !== undefined && params.edicts.length > 0) {
        params.applyEdictsToEnemy(hero, params.edicts, true);
    }

    const abCnt = hero.GetAbilityCount();
    for (let i = 0; i < abCnt; i++) {
        const ab = hero.GetAbilityByIndex(i);
        if (ab !== undefined && !ab.IsNull()) {
            const abNm = ab.GetAbilityName();
            if (abNm === "undying_ceaseless_dirge" || abNm === "bounty_hunter_cutpurse") continue;
            ab.EndCooldown();
        }
    }
    sanitizeEnemyBadguyPassives(hero);

    if (eIdx >= 0) {
        UnitAi.notifyUnitAbilitiesChanged(eIdx);
    }

    if (params.registerDamageUnit !== undefined) {
        params.registerDamageUnit(hero);
    }
    registerEnemyKillBountyTarget(hero, KillBountyTier.HERO);
    UnitEventHub.rebindUnitPassives(hero);

    if (isTwin) {
        const pos = hero.GetAbsOrigin();
        const fx = ParticleManager.CreateParticle(
            ENEMY_CM_AMBUSH_BURST_VPCF,
            ParticleAttachment.WORLDORIGIN,
            undefined,
        );
        ParticleManager.SetParticleControl(fx, 0, pos);
        ParticleManager.ReleaseParticleIndex(fx);
        EmitSoundOnLocationWithCaster(pos, "Hero_QueenOfPain.Blink_in", hero);

        if (params.tankUnit !== undefined && !params.tankUnit.IsNull() && eIdx >= 0) {
            const tankIdx = SoA.uEntIdx(params.tankUnit);
            if (tankIdx >= 0) {
                SoA.UnitStateSoA.pairPartnerEntIdx[tankIdx] = eIdx;
                SoA.UnitStateSoA.pairPartnerEntIdx[eIdx] = tankIdx;
            }
        }
    }

    if (params.onHeroSpawned !== undefined) {
        params.onHeroSpawned(hero);
    }
    return hero;
}
