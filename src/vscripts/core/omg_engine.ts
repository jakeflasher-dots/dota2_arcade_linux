/** 9-Slot Commander OMG Loadout Engine (`OmgLoadoutEngine`):
 *  - Fixed vanilla-style innate, two auto-leveled extra passives, three SP-trained + one auto-leveled Basic (Q/W/E/D),
 *    and one SP-trained + one auto-leveled Ultimate (R/F).
 *    Slot origin stays stable when loot replaces an ability and moves with the skill on reorder. Compare baseAbility
 *    with birthAbility to distinguish the starting spell from a drafted replacement.
 *    `NATIVE_AUGMENT` 0-handle-churn `MutationDriver`, spell blessings, and `<32` C++ ability handle GC.
 */

import { OMG_KEEP_HIDDEN_COMPANIONS } from "../data/ai_cast_specs_generated";
import { getSafeBehaviorBits } from "../shared/ability_behavior";
import { BALANCE } from "../data/balance_generated";
import * as HeroBirthGen from "../data/hero_birth_generated";
import * as OmgCat from "../data/omg_catalog";
import type { OmgAbilitySpec } from "../data/omg_catalog";
import * as MutCat from "../data/omg_mutation_catalog";
import { reloadable } from "../lib/tstl-utils";
import * as OmgMod from "../modifiers/ot_omg_modifiers";
import * as Tw from "../items/ot_timewarped_common";
import type { OtMutationDriverModifier } from "../modifiers/ot_omg_modifiers";
import { refreshAbilityIntrinsicPreservingO02Charges } from "../omg/omg_mutator_common";
import type { OmgMutatorId, OmgMutationVariantSpec } from "../shared/omg_mutation_shared";
import { notifyUnitAbilitiesChanged } from "../units/ai/unit_tactical_ai";
import type { OmgPriorSlotSummary } from "./amon_director";
import type { HeroPrecacheQueue } from "./hero_precache_queue";
import { COMMANDER_BY_HERO, COMMANDER_BY_UID } from "../data/commanders_generated";
import { INVOKER_BIRTH_KITS_BY_UID_GEN, OVERHAUL_TARGET_TO_RUNTIME_AB_GEN } from "../data/overhauls_generated";
import * as FurArmyGuard from "./fur_army_guard";
import * as RpgStats from "./commander_rpg_stats";
import { safeRemoveEntity } from "./entity_lifecycle";
import { OverhaulHooks } from "./overhaul_hooks_bridge";
import { UnitFlag, UnitStateSoA, hasUnitFlag, isEngineManagedHelperUnit, uEntIdx } from "./unit_state_soa";

export interface HeroScepterShardGrantSpec {
    readonly scepter?: readonly string[];
    readonly shard?: readonly string[];
}

const heroBirthExt = HeroBirthGen as {
    GENERATED_HERO_BIRTH_ABILITY_META: typeof HeroBirthGen.GENERATED_HERO_BIRTH_ABILITY_META;
    GENERATED_HERO_SCEPTER_SHARD_GRANTS?: Record<string, HeroScepterShardGrantSpec | undefined>;
    GENERATED_PARENT_TO_SCEPTER_SHARD_COMPANIONS?: Record<string, HeroScepterShardGrantSpec | undefined>;
};

const GENERATED_HERO_BIRTH_ABILITY_META = heroBirthExt.GENERATED_HERO_BIRTH_ABILITY_META;

export const OMG_EMPTY_BASIC_ABILITY = "ot_omg_empty_basic";
export const OMG_EMPTY_ULT_ABILITY = "ot_omg_empty_ult";

function isOmgEmptyPlaceholderName(name: string): boolean {
    return name === OMG_EMPTY_BASIC_ABILITY || name === OMG_EMPTY_ULT_ABILITY;
}

function emptyPlaceholderForCategory(category: OmgSlotCategory): string {
    if (category === "BASIC") return OMG_EMPTY_BASIC_ABILITY;
    if (category === "ULTIMATE") return OMG_EMPTY_ULT_ABILITY;
    return "";
}

function resolveEmptyPlaceholderAtSlot(hero: CDOTA_BaseNPC_Hero, slot: InternalOmgSlot): string {
    if (slot.barIndex >= 0 && slot.barIndex < 6) {
        const occ = hero.GetAbilityByIndex(slot.barIndex);
        if (occ !== undefined && !occ.IsNull()) {
            const occName = occ.GetAbilityName();
            if (isOmgEmptyPlaceholderName(occName)) return occName;
        }
    }
    if (slot.equipped.slotOrigin === "EXTRA") {
        const byCat = emptyPlaceholderForCategory(slot.category);
        if (byCat !== "") {
            const ph = hero.FindAbilityByName(byCat);
            if (ph !== undefined && !ph.IsNull()) return byCat;
        }
    }
    return "";
}

/** Bucket A passive Scepter/Shard grants that remain active as hidden passives at `idx >= 6` (zero D/F button). */
const PASSIVE_HIDDEN_SCEPTER_SHARD_GRANTS: Readonly<Record<string, true | undefined>> = {
    dark_seer_normal_punch: true,
    furion_curse_of_the_forest: true,
    medusa_cold_blooded: true,
    zuus_lightning_hands: true,
    ot_bloodseeker_blood_mist: true,
};

/** Excluded standalone active Scepter/Shard D/F grants (Buckets B/D), folded Bucket C D-slot grants,
 *  and retired twin/sub-button handles that must never occupy D/F (`idx 3/4`) or leak handles. */
export const CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES: Readonly<Record<string, true | undefined>> =
    HeroBirthGen.CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES;

function getHeroScepterShardGrants(heroName: string): HeroScepterShardGrantSpec | undefined {
    return heroBirthExt.GENERATED_HERO_SCEPTER_SHARD_GRANTS?.[heroName];
}

function getParentScepterShardCompanions(parentAb: string): HeroScepterShardGrantSpec | undefined {
    return heroBirthExt.GENERATED_PARENT_TO_SCEPTER_SHARD_COMPANIONS?.[parentAb];
}

function isHeroScepterOrShardGrant(heroName: string, abilityName: string): boolean {
    if (CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES[abilityName] === true) return false;
    const g = getHeroScepterShardGrants(heroName);
    if (g === undefined) return false;
    if (g.scepter !== undefined && g.scepter.indexOf(abilityName) >= 0) return true;
    if (g.shard !== undefined && g.shard.indexOf(abilityName) >= 0) return true;
    return false;
}

/** Applies permanent, death-persistent, zero-stat innate Aghanim's Scepter and Shard modifiers. */
export function grantInnateZeroStatScepterAndShard(unit: CDOTA_BaseNPC | undefined): void {
    if (unit === undefined || unit.IsNull()) return;
    if (!unit.HasModifier("modifier_item_ultimate_scepter_consumed")) {
        unit.AddNewModifier(unit, undefined, "modifier_item_ultimate_scepter_consumed", {
            bonus_all_stats: 0,
            bonus_health: 0,
            bonus_mana: 0,
        });
    }
    if (!unit.HasModifier("modifier_item_aghanims_shard")) {
        unit.AddNewModifier(unit, undefined, "modifier_item_aghanims_shard", {});
    }
    const abCount = unit.GetAbilityCount();
    for (let i = 0; i < abCount; i++) {
        const ab = unit.GetAbilityByIndex(i);
        if (ab === undefined || ab.IsNull()) continue;
        const abName = ab.GetAbilityName();
        if (CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES[abName] === true) {
            ab.SetHidden(true);
            ab.SetActivated(false);
            if (ab.GetLevel() > 0) ab.SetLevel(0);
        } else if (PASSIVE_HIDDEN_SCEPTER_SHARD_GRANTS[abName] === true) {
            ab.SetHidden(true);
            ab.SetActivated(true);
        }
    }
    Tw.notifyUnitItemAmbientVfx(unit);
}

(globalThis as unknown as { __otGrantInnateScepterShard?: typeof grantInnateZeroStatScepterAndShard }).__otGrantInnateScepterShard =
    grantInnateZeroStatScepterAndShard;

function isVisibleCompanionSwappedUnderTempSub(hero: CDOTA_BaseNPC_Hero, compName: string): boolean {
    if (compName === "snapfire_spit_creep") {
        return !hero.HasModifier("modifier_snapfire_gobble_up_belly_has_unit");
    }
    return false;
}

const KEZ_KATANA_UNUSED_ABILITIES: readonly string[] = [
    "kez_shodo_sai_parry_cancel",
    "kez_falcon_rush",
    "kez_talon_toss",
    "kez_shodo_sai",
    "kez_ravens_veil",
];

const KEZ_SAI_UNUSED_ABILITIES: readonly string[] = [
    "kez_echo_slash",
    "kez_grappling_claw",
    "kez_kazurai_katana",
    "kez_raptor_dance",
];

const KEZ_SAI_ACTIVE_ABILITIES: readonly string[] = [
    "kez_falcon_rush",
    "kez_talon_toss",
    "kez_shodo_sai",
    "kez_ravens_veil",
];

const KEZ_KATANA_ACTIVE_ABILITIES: readonly string[] = [
    "kez_echo_slash",
    "kez_grappling_claw",
    "kez_kazurai_katana",
    "kez_raptor_dance",
];

const MAX_SAFE_HERO_ABILITY_HANDLES = 29;

const SLOT_ORDER: readonly OmgSlotId[] = [
    "INNATE_0",
    "INNATE_1",
    "INNATE_2",
    "BASIC_0",
    "BASIC_1",
    "BASIC_2",
    "BASIC_3",
    "ULT_0",
    "ULT_1",
];
const INNATE_SLOT_IDS: readonly OmgSlotId[] = ["INNATE_0", "INNATE_1", "INNATE_2"];

function computeAutoLevelRank(heroLv: number, maxLv: number, milestones: readonly number[]): number {
    const cap = Math.min(milestones.length, Math.max(1, maxLv));
    let rank = 0;
    while (rank < cap && milestones[rank] <= heroLv) {
        rank += 1;
    }
    return rank;
}

function computeNextAutoLevel(heroLv: number, curRank: number, maxLv: number, milestones: readonly number[]): number {
    const cap = Math.min(milestones.length, Math.max(1, maxLv));
    const idx = curRank < 0 ? 0 : curRank;
    if (idx >= cap) return 0;
    const nextLv = milestones[idx];
    return nextLv > heroLv ? nextLv : 0;
}

function isAutoLeveledSlot(slot: InternalOmgSlot): boolean {
    return slot.category === "INNATE" || slot.equipped.slotOrigin === "EXTRA";
}

function computeDesiredAutoSlotLevel(slot: InternalOmgSlot, heroLv: number, maxLv: number): number {
    if (slot.slotId === "INNATE_0") return 1;
    if (slot.category === "INNATE") {
        return computeAutoLevelRank(heroLv, maxLv, BALANCE.omg.autoLevelPassiveLevels);
    }
    if (slot.equipped.slotOrigin !== "EXTRA") return 0;
    const milestones =
        slot.category === "ULTIMATE"
            ? BALANCE.omg.autoLevelUltimateLevels
            : BALANCE.omg.autoLevelBasicLevels;
    return computeAutoLevelRank(heroLv, maxLv, milestones);
}

interface OmgEquippedSkillState {
    abilityName: string;
    abilityTier: number;
    currentLevel: number;
    maxLevel: number;
    slotOrigin: OmgSlotOriginWire;
    birthAbility: string;
    baseAbility: string;
    variantId: string;
    mutatorId: OmgMutatorId;
    activeDriverModName: string;
}

interface InternalOmgSlot {
    slotId: OmgSlotId;
    category: OmgSlotCategory;
    hotkey: string;
    barIndex: number;
    unlocked: boolean;
    equipped: OmgEquippedSkillState;
}

export interface MirageKitStakeOverride {
    readonly slotId: OmgSlotId;
    readonly mutatorIdx: MutCat.OmgMutatorIndex;
}

export interface MirageExternalDriverInput {
    readonly ability: CDOTABaseAbility;
    readonly mutatorIdx: MutCat.OmgMutatorIndex;
    readonly slotId: OmgSlotId;
}

export interface MirageKitMirrorResult {
    readonly driverEntries: MirageExternalDriverInput[];
}

export interface CommanderBazaarSlotView {
    slotId: OmgSlotId;
    category: OmgSlotCategory;
    hotkey: string;
    unlocked: boolean;
    abilityName: string;
    baseAbility: string;
    birthAbility: string;
    abilityTier: number;
    currentLevel: number;
    mutatorId: OmgMutatorId;
    variantId: string;
    slotOrigin: OmgSlotOriginWire;
}

export interface BazaarUndoTxMeta {
    readonly scoreCost: number;
    readonly cellIndex: number;
    readonly gridRollGen: number;
    readonly boughtTitle: string;
}

interface LastBazaarPurchaseSnapshot {
    slotId: OmgSlotId;
    readonly baseAbility: string;
    readonly variantId: string;
    readonly scoreCost: number;
    readonly cellIndex: number;
    readonly gridRollGen: number;
    readonly boughtTitle: string;
}

interface DeferredAbilityRemoveEntry {
    hero: CDOTA_BaseNPC_Hero;
    ability: CDOTABaseAbility;
    readyAt: number;
}

interface AbilityCapacity {
    free: number;
    present: Record<string, true | undefined>;
    retiring: Record<string, true | undefined>;
}

const helperNamesByAbility: Record<string, readonly string[] | undefined> = {};
const syntheticBirthSpecCache: Record<string, OmgAbilitySpec | undefined> = {};

function safeNow(): number {
    return GameRules.GetGameTime();
}

const TEMP_ATTR_PURGE_MODS_BY_ABILITY: Readonly<Record<string, readonly string[] | undefined>> = {
    slark_essence_shift: [
        "mod_ot_u_essence_shift_buff",
        "modifier_ot_slark_leader_passive",
        "modifier_slark_essence_shift_buff",
        "modifier_slark_essence_shift_buff_counter",
    ],
    silencer_glaives_of_wisdom: [
        "mod_ot_u_glaives_int_buff",
        "modifier_silencer_glaives_of_wisdom_buff",
        "modifier_silencer_glaives_of_wisdom_buff_counter",
    ],
    ot_skywrath_mage_shield_of_the_scion: [
        "modifier_ot_skywrath_scion_passive",
        "modifier_ot_oh_scion_shield",
    ],
    skywrath_mage_shield_of_the_scion: [
        "modifier_ot_skywrath_scion_passive",
        "modifier_ot_oh_scion_shield",
    ],
    omniknight_repel: ["modifier_omniknight_repel"],
    magnataur_reverse_polarity: ["modifier_magnataur_reverse_polarity_stats"],
    treant_overgrowth: ["modifier_treant_super_bloom"],
    undying_flesh_golem: ["modifier_undying_flesh_golem"],
    centaur_double_edge: ["modifier_centaur_doubleedge_buff"],
};

function drainAllModifiersByName(hero: CDOTA_BaseNPC_Hero, modName: string): void {
    const mods = hero.FindAllModifiersByName(modName);
    for (let i = 0; i < mods.length; i++) {
        const m = mods[i];
        if (m !== undefined && !m.IsNull()) {
            m.Destroy();
        }
    }
}

function invalidateAbilityCaches(hero: CDOTA_BaseNPC_Hero): void {
    const idx = uEntIdx(hero);
    if (idx < 0) return;
    UnitStateSoA.attackBridge[idx] = undefined;
    notifyUnitAbilitiesChanged(idx);
}

function publishServerOmgUpgradesSnap(snap: OtOmgUpgradesNetTable | undefined): void {
    (globalThis as unknown as { __otServerOmgUpgradesSnap?: OtOmgUpgradesNetTable }).__otServerOmgUpgradesSnap = snap;
}

function isIgnoredSystemAbility(name: string): boolean {
    if (
        name === "" ||
        name === "generic_hidden" ||
        name === OMG_EMPTY_BASIC_ABILITY ||
        name === OMG_EMPTY_ULT_ABILITY ||
        name === "attribute_bonus" ||
        name === "default_attack"
    ) {
        return true;
    }
    return (
        name.indexOf("special_bonus_") === 0 ||
        name.indexOf("ad_special_bonus_") === 0 ||
        name.indexOf("ot_talent_") === 0 ||
        name.indexOf("ot_mut_helper_") === 0 ||
        name === "ability_capture" ||
        name === "abyssal_underlord_portal_warp" ||
        name === "twin_gate_portal_warp" ||
        name === "lamp_use" ||
        name === "plus_high_five" ||
        name === "plus_guild_banner"
    );
}

function isPlaceholderEmptyOrHiddenAbility(name: string): boolean {
    return name === "" || name === "generic_hidden" || name.indexOf("_empty") >= 0 || name.indexOf("_hidden") >= 0;
}

function isCloneOrDoubleSourceName(name: string): boolean {
    return (
        name === "npc_dota_hero_arc_warden" ||
        name === "npc_dota_hero_meepo" ||
        name === "npc_dota_hero_monkey_king" ||
        name === "npc_dota_hero_morphling" ||
        name === "npc_dota_hero_vengefulspirit" ||
        name === "arc_warden_tempest_double" ||
        name === "meepo_divided_we_stand" ||
        name === "monkey_king_wukongs_command" ||
        name === "morphling_replicate" ||
        name === "morphling_morph" ||
        name === "vengefulspirit_command_aura"
    );
}

function isCosmeticOrSystemPropClass(cls: string): boolean {
    return (
        cls === "dota_item_wearable" ||
        cls === "prop_dynamic" ||
        cls === "ent_dota_shop" ||
        cls === "dota_shop" ||
        cls === "npc_dota_companion"
    );
}

function isProtectedUnit(u: CBaseEntity): boolean {
    return hasUnitFlag(uEntIdx(u), UnitFlag.PERSISTENT | UnitFlag.COSMETIC_PROP | UnitFlag.OMG_PROXY);
}

/** One ownership sweep on a kit reset. Persistent clones are synchronized
 * separately and only the bear's own ability can retire a Spirit Bear. */
function purgeCommanderSummons(commander: CDOTA_BaseNPC_Hero, removedAb?: string): void {
    const binding = UnitStateSoA.spiritBears[uEntIdx(commander)];
    const bear = binding?.owner === commander ? binding : undefined;
    if (bear && (removedAb === undefined || removedAb === "lone_druid_spirit_bear" || removedAb === "ot_lone_druid_spirit_bear")) {
        bear.release();
    }
    if (removedAb === "monkey_king_wukongs_command" ||
        (removedAb === undefined && commander.HasAbility("monkey_king_wukongs_command"))) {
        FurArmyGuard.onOwnerAbilityRemoving(commander);
    }
    const heroPid = commander.GetPlayerOwnerID();

    const allFriendly = FindUnitsInRadius(
        commander.GetTeamNumber(),
        commander.GetAbsOrigin(),
        undefined,
        FIND_UNITS_EVERYWHERE,
        UnitTargetTeam.FRIENDLY,
        UnitTargetType.ALL,
        UnitTargetFlags.INVULNERABLE | UnitTargetFlags.OUT_OF_WORLD | UnitTargetFlags.MAGIC_IMMUNE_ENEMIES,
        FindOrder.ANY,
        false,
    );

    for (let i = 0; i < allFriendly.length; i++) {
        const u = allFriendly[i];
        if (u === undefined || u.IsNull() || u === commander || u === bear?.body) continue;
        if (isCosmeticOrSystemPropClass(u.GetClassname()) || isProtectedUnit(u)) continue;
        if (isEngineManagedHelperUnit(u, false)) continue;

        const isFurStatue =
            u.HasModifier("modifier_monkey_king_fur_army_soldier") ||
            u.HasModifier("modifier_monkey_king_fur_army_soldier_hidden") ||
            u.HasModifier("modifier_monkey_king_fur_army_soldier_inactive") ||
            u.HasModifier("modifier_monkey_king_fur_army_soldier_in_position");
        if (isFurStatue) continue;

        if (u.IsClone() || (u.IsRealHero() && !u.IsIllusion() && !u.IsTempestDouble())) continue;

        const ownerEnt = u.GetOwnerEntity();
        if (ownerEnt !== undefined && !ownerEnt.IsNull() && ownerEnt !== commander && isProtectedUnit(ownerEnt)) {
            continue;
        }
        if (ownerEnt === commander || (heroPid >= 0 && u.GetPlayerOwnerID() === heroPid)) safeRemoveEntity(u);
    }
}

function purgeOrphanedAbilityModifiers(hero: CDOTA_BaseNPC_Hero, removedAb: CDOTABaseAbility | undefined): void {
    if (removedAb === undefined || removedAb.IsNull()) return;
    if (
        removedAb.GetAbilityName() === "slark_dark_pact" &&
        removedAb.GetLevel() <= 0 &&
        hero.HasModifier("modifier_slark_dark_pact")
    ) {
        removedAb.SetLevel(1);
    }
    for (let pass = 0; pass < 2; pass++) {
        const mods = hero.FindAllModifiers();
        let destroyedAny = false;
        for (let i = 0; i < mods.length; i++) {
            const m = mods[i];
            if (m === undefined || m.IsNull() || m.GetAbility() !== removedAb) continue;
            const mn = m.GetName();
            if (mn === "modifier_kez_katana" || mn === "modifier_kez_sai") continue;
            m.Destroy();
            destroyedAny = true;
        }
        if (!destroyedAny) break;
    }
}

function resolveRuntimeAbilityName(
    baseAb: string,
    hero?: CDOTA_BaseNPC,
): string {
    const spawned = GENERATED_HERO_BIRTH_ABILITY_META[baseAb]?.spawnName;
    if (spawned !== undefined) return spawned;
    return OverhaulHooks.resolveRuntimeAbility !== undefined
        ? OverhaulHooks.resolveRuntimeAbility(hero, baseAb)
        : baseAb;
}

/** Offer native trainable spells and explicitly curated `ot_*` catalog abilities.
 *  Internal/uncurated `ot_*` helpers remain blocked unless registered in `OMG_ABILITY_MAP`. */
export function isEligibleAbilityLootSpec(spec: OmgAbilitySpec | undefined): spec is OmgAbilitySpec {
    if (!spec || (spec.category !== "BASIC" && spec.category !== "ULTIMATE") || spec.isActiveInnate) return false;
    const name = spec.abilityName;
    if (name === "" || CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES[name]) return false;
    if (name.indexOf("ot_") === 0) {
        if (OmgCat.OMG_ABILITY_MAP[name] === undefined) return false;
    } else {
        const runtime = OVERHAUL_TARGET_TO_RUNTIME_AB_GEN[name];
        if (runtime !== undefined && runtime !== name) return false;
    }
    const meta = GENERATED_HERO_BIRTH_ABILITY_META[name];
    return meta !== undefined && meta.category === spec.category && !meta.isActiveInnate &&
        meta.isPassive === spec.isPassive && meta.heroNpc === spec.heroNpc && meta.maxLevel > 0;
}

/** Passive skills eligible for extra passive slots (`INNATE_1..2`). Fresh offers also require `isEligibleAbilityLootSpec`. */
export function isEligibleLootPassiveSpec(spec: OmgAbilitySpec | undefined): boolean {
    if (spec === undefined || spec.isPassive !== true || spec.isActiveInnate === true) return false;
    if (spec.category !== "INNATE" && spec.category !== "BASIC") return false;
    const rtName = OVERHAUL_TARGET_TO_RUNTIME_AB_GEN[spec.abilityName] ?? spec.abilityName;
    const rtMeta = rtName !== "" ? GENERATED_HERO_BIRTH_ABILITY_META[rtName] : undefined;
    if (rtMeta !== undefined && (rtMeta.isPassive !== true || rtMeta.isActiveInnate === true)) {
        return false;
    }
    return true;
}

function setEquippedSkill(
    eq: OmgEquippedSkillState,
    spec: OmgAbilitySpec,
    runtimeName: string,
    variant?: OmgMutationVariantSpec,
): void {
    eq.abilityName = runtimeName;
    eq.baseAbility = spec.abilityName;
    eq.abilityTier = spec.tier;
    eq.variantId = variant?.variantId ?? "";
    eq.mutatorId = variant?.mutatorId ?? "";
}

function resolveBaseAbilitySpec(
    abilityName: string,
    fallbackCategory: OmgSlotCategory = "BASIC",
    slotIndexInCat = 0,
): OmgAbilitySpec {
    const curated = OmgCat.OMG_ABILITY_MAP[abilityName];
    if (curated !== undefined) return curated;
    const cached = syntheticBirthSpecCache[abilityName];
    if (cached !== undefined) return cached;

    const meta = GENERATED_HERO_BIRTH_ABILITY_META[abilityName];
    const cat: OmgSlotCategory = meta !== undefined ? meta.category : fallbackCategory;
    const tier = OmgCat.resolveFallbackBirthTier(cat, slotIndexInCat, abilityName);
    const syn: OmgAbilitySpec = {
        abilityName,
        label: meta !== undefined ? meta.cnName : abilityName,
        category: cat,
        tier,
        heroNpc: meta !== undefined ? meta.heroNpc : "",
        iconUri: OmgCat.resolveAbilityIconUri(abilityName),
        maxLevel: meta !== undefined ? meta.maxLevel : cat === "INNATE" ? 1 : cat === "ULTIMATE" ? 3 : 4,
        isPassive: meta !== undefined ? meta.isPassive : false,
        isActiveInnate: meta?.isActiveInnate,
        linkedCompanions: OmgCat.LINKED_COMPANIONS[abilityName],
        purgeModifiers: OmgCat.PERMANENT_PURGE_MODIFIERS[abilityName],
        hasScepter: meta?.hasScepter ?? false,
        hasShard: meta?.hasShard ?? false,
        roleTag: meta !== undefined ? meta.roleTag : "UNIVERSAL",
        synergyTag: "",
        desc: "",
    };
    syntheticBirthSpecCache[abilityName] = syn;
    return syn;
}

function makeInitialSlot(
    slotId: OmgSlotId,
    category: OmgSlotCategory,
    hotkey: string,
    barIndex: number,
    unlocked: boolean,
    tier: number,
    currentLevel: number,
    maxLevel: number,
    slotOrigin: OmgSlotOriginWire = unlocked ? "BIRTH" : "EXTRA",
): InternalOmgSlot {
    return {
        slotId, category, hotkey, barIndex, unlocked,
        equipped: {
            abilityName: "", abilityTier: tier,
            currentLevel, maxLevel, slotOrigin, birthAbility: "", baseAbility: "",
            variantId: "", mutatorId: "",
            activeDriverModName: "",
        },
    };
}

@reloadable
export class OmgLoadoutEngine {
    private commander?: CDOTA_BaseNPC_Hero;
    private precacheQueue?: HeroPrecacheQueue;

    private slots: Record<OmgSlotId, InternalOmgSlot>;
    private companionRefCounts: Record<string, number> = {};
    private scepterShardGrantedCompanions: Record<string, true | undefined> = {};
    private suppressPuckJauntUntil = 0;
    private clonePlacedBodies: Record<number, CDOTA_BaseNPC_Hero | undefined> = {};
    private clonePlacedSlots: Record<number, Partial<Record<OmgSlotId, string>> | undefined> = {};
    private clonePlacedCompanions: Record<number, Record<string, boolean | undefined> | undefined> = {};
    private readonly deferredRemoveQueue: DeferredAbilityRemoveEntry[] = [];
    private lastSpSyncedHeroLv = 0;
    private observedTotalSpAtSync = 0;
    private lastAutoLeveledHeroLv = 0;
    private birthHandleBaseline = 16;
    private hasCloneOrDoubleSource = false;

    private signatureSlotId: OmgSlotId | "" = "ULT_0";

    private autoCastSeededAbilities: Record<string, boolean | undefined> = {};
    private lastBazaarUndo?: LastBazaarPurchaseSnapshot;

    private onUpgradesDirtyCb?: () => void;

    constructor() {
        this.slots = this.createInitialSlots();
    }

    private createInitialSlots(): Record<OmgSlotId, InternalOmgSlot> {
        return {
            INNATE_0: makeInitialSlot("INNATE_0", "INNATE", "Innate", 6, true, 1, 1, 1, "BIRTH"),
            INNATE_1: makeInitialSlot("INNATE_1", "INNATE", "Passive 1", 7, true, 0, 0, 1, "EXTRA"),
            INNATE_2: makeInitialSlot("INNATE_2", "INNATE", "Passive 2", 8, true, 0, 0, 1, "EXTRA"),
            BASIC_0: makeInitialSlot("BASIC_0", "BASIC", "Q", 0, true, 1, 0, 4, "BIRTH"),
            BASIC_1: makeInitialSlot("BASIC_1", "BASIC", "W", 1, true, 1, 0, 4, "BIRTH"),
            BASIC_2: makeInitialSlot("BASIC_2", "BASIC", "E", 2, true, 1, 0, 4, "BIRTH"),
            BASIC_3: makeInitialSlot("BASIC_3", "BASIC", "D", 3, true, 0, 0, 4, "EXTRA"),
            ULT_0: makeInitialSlot("ULT_0", "ULTIMATE", "R", 5, true, 2, 0, 3, "BIRTH"),
            ULT_1: makeInitialSlot("ULT_1", "ULTIMATE", "F", 4, true, 0, 0, 3, "EXTRA"),
        };
    }

    public SetUpgradesDirtyCallback(cb?: () => void): void {
        this.onUpgradesDirtyCb = cb;
    }

    public GetSignatureSlotId(): string {
        return this.signatureSlotId;
    }

    public GetArchetypeSlotBalance(): { passiveOrAtkSlots: number; activeSpellSlots: number } {
        let passiveOrAtkSlots = 0;
        let activeSpellSlots = 0;
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const s = this.slots[SLOT_ORDER[i]];
            const eq = s.equipped;
            if (!s.unlocked || eq.abilityName === "") continue;
            const baseLookup = eq.baseAbility !== "" ? eq.baseAbility : eq.abilityName;
            const rtLookup = eq.abilityName;
            const rtMetaSpec = rtLookup !== "" ? GENERATED_HERO_BIRTH_ABILITY_META[rtLookup] : undefined;
            const spec = baseLookup !== "" ? resolveBaseAbilitySpec(baseLookup, s.category) : undefined;
            const isPass = rtMetaSpec?.isPassive ?? spec?.isPassive === true;
            if (isPass || spec?.roleTag === "PHYSICAL") {
                passiveOrAtkSlots += 1;
            } else {
                activeSpellSlots += 1;
            }
        }
        return { passiveOrAtkSlots, activeSpellSlots };
    }

    public SuppressPuckJauntAcrossTeleport(durationSec = 4.0): void {
        this.suppressPuckJauntUntil = Math.max(this.suppressPuckJauntUntil, safeNow() + Math.max(0.5, durationSec));
    }

    private selectedCommanderUid = "";

    public BindCommanderHero(
        hero: CDOTA_BaseNPC_Hero | undefined,
        precacheQueue?: HeroPrecacheQueue,
        commanderUid?: string,
    ): void {
        if (precacheQueue !== undefined) this.precacheQueue = precacheQueue;
        if (hero === undefined || hero.IsNull()) return;
        const nextUid = commanderUid ?? this.selectedCommanderUid;
        const uidChanged = nextUid !== "" && nextUid !== this.selectedCommanderUid;
        this.selectedCommanderUid = nextUid;
        const alreadyBoundSameHero =
            !uidChanged && this.commander === hero && this.slots.BASIC_0.equipped.abilityName !== "";
        this.commander = hero;
        this.precacheQueue?.MarkAlreadyPrecached(hero.GetUnitName());

        if (!alreadyBoundSameHero) {
            this.initializeBirthLoadoutFromHero(hero);
        }

        this.ensureCommanderModifiersAndBlessings(hero);
        this.SyncCommanderProgression(hero);
    }

    private getSafeHeroAbilityHandleCap(): number {
        return Math.max(MAX_SAFE_HERO_ABILITY_HANDLES, Math.min(31, this.birthHandleBaseline + 6));
    }

    private resolveFixedBirthKit(heroName: string) {
        const uid = this.selectedCommanderUid;
        const uidMatchesHero = uid !== "" && COMMANDER_BY_UID[uid]?.heroNpc === heroName;
        const uidKit = uidMatchesHero ? INVOKER_BIRTH_KITS_BY_UID_GEN[uid] : undefined;
        if (heroName === "npc_dota_hero_kez") {
            return uidKit !== undefined && uidKit.innate0 === "kez_switch_weapons"
                ? uidKit
                : INVOKER_BIRTH_KITS_BY_UID_GEN["CM022"];
        }
        if (uidKit !== undefined) {
            return uidKit;
        }
        const fallbackUid = COMMANDER_BY_HERO[heroName]?.uid;
        return fallbackUid !== undefined ? INVOKER_BIRTH_KITS_BY_UID_GEN[fallbackUid] : undefined;
    }

    private isKezSaiBirthKit(fixedKit = this.resolveFixedBirthKit("npc_dota_hero_kez")): boolean {
        return fixedKit?.basic2 === "kez_shodo_sai";
    }

    private syncKezSwitchWeaponsStance(hero: CDOTA_BaseNPC_Hero, isSai: boolean): void {
        const eIdx = uEntIdx(hero);
        const wantMode = isSai ? 1 : 0;
        const activeList = isSai ? KEZ_SAI_ACTIVE_ABILITIES : KEZ_KATANA_ACTIVE_ABILITIES;
        const swAb = hero.FindAbilityByName("kez_switch_weapons");
        if (swAb !== undefined && !swAb.IsNull()) {
            swAb.SetActivated(true);
            if (swAb.GetLevel() < 1) swAb.SetLevel(1);
            if (eIdx >= 0 && (UnitStateSoA.kezWeaponMode[eIdx] ?? 0) !== wantMode) {
                for (let i = 0; i < activeList.length; i++) {
                    const inc = hero.FindAbilityByName(activeList[i]);
                    if (inc !== undefined && !inc.IsNull() && inc.GetAbilityIndex() >= 6) {
                        inc.SetHidden(true);
                    }
                }
                swAb.OnSpellStart();
                UnitStateSoA.kezWeaponMode[eIdx] = wantMode;
            }
            hero.RemoveModifierByName("modifier_kez_switch_weapons_flutter_katana");
            hero.RemoveModifierByName("modifier_kez_switch_weapons_flutter_sai");
            swAb.EndCooldown();
            swAb.SetHidden(true);
            swAb.SetActivated(true);
        }

        const wantMod = isSai ? "modifier_kez_sai" : "modifier_kez_katana";
        const dropMod = isSai ? "modifier_kez_katana" : "modifier_kez_sai";
        const weaponAbName = isSai ? "kez_shodo_sai" : "kez_kazurai_katana";
        hero.RemoveModifierByName(dropMod);

        const checkEquipped = this.slots.BASIC_0.equipped.abilityName !== "";
        for (let i = 0; i < activeList.length; i++) {
            const abName = activeList[i];
            if (checkEquipped && !this.isAbilityEquipped(abName)) continue;
            const ab = hero.FindAbilityByName(abName);
            if (ab !== undefined && !ab.IsNull()) {
                ab.SetHidden(false);
                ab.SetActivated(true);
            }
        }

        if (hero.IsAlive() && !hero.HasModifier(wantMod)) {
            const wAb = hero.FindAbilityByName(weaponAbName);
            if (wAb !== undefined && !wAb.IsNull() && wAb.GetLevel() >= 1 && wAb.IsActivated()) {
                wAb.RefreshIntrinsicModifier();
            }
            if (!hero.HasModifier(wantMod)) {
                const srcAb =
                    wAb !== undefined && !wAb.IsNull() && wAb.IsActivated()
                        ? wAb
                        : swAb !== undefined && !swAb.IsNull()
                          ? swAb
                          : undefined;
                hero.AddNewModifier(hero, srcAb, wantMod, {});
            }
        }
    }

    private clearUnusedKezAbilities(hero: CDOTA_BaseNPC_Hero, isSai: boolean, _removeHandles: boolean): void {
        const unused = isSai ? KEZ_SAI_UNUSED_ABILITIES : KEZ_KATANA_UNUSED_ABILITIES;
        for (let i = 0; i < unused.length; i++) {
            const abName = unused[i];
            const ab = hero.FindAbilityByName(abName);
            if (ab !== undefined && !ab.IsNull()) {
                if (ab.GetLevel() > 0) {
                    const intr = ab.GetIntrinsicModifierName();
                    ab.SetLevel(0);
                    if (
                        intr !== undefined &&
                        intr !== "" &&
                        intr !== "modifier_kez_katana" &&
                        intr !== "modifier_kez_sai"
                    ) {
                        hero.RemoveModifierByName(intr);
                    }
                }
                ab.SetHidden(true);
                ab.SetActivated(false);
            }
        }
        this.syncKezSwitchWeaponsStance(hero, isSai);
    }

    private prepareFixedKitHeroPrepass(hero: CDOTA_BaseNPC_Hero, isKezSai: boolean): void {
        const heroName = hero.GetUnitName();
        if (heroName === "npc_dota_hero_kez") {
            this.clearUnusedKezAbilities(hero, isKezSai, false);
            return;
        }
        const fixedKit = this.resolveFixedBirthKit(heroName);
        if (fixedKit === undefined) return;
        const keepSet: Record<string, true | undefined> = {};
        const markKeep = (abName: string): void => {
            if (abName === "") return;
            keepSet[abName] = true;
            const rt = resolveRuntimeAbilityName(abName, hero);
            if (rt !== "") keepSet[rt] = true;
            const comps = this.resolveCompanionsForAbility(abName);
            if (comps !== undefined) {
                for (let k = 0; k < comps.length; k++) keepSet[comps[k]] = true;
            }
            if (rt !== "" && rt !== abName) {
                const rtComps = this.resolveCompanionsForAbility(rt);
                if (rtComps !== undefined) {
                    for (let k = 0; k < rtComps.length; k++) keepSet[rtComps[k]] = true;
                }
            }
        };
        markKeep(fixedKit.innate0);
        markKeep(fixedKit.basic0);
        markKeep(fixedKit.basic1);
        markKeep(fixedKit.basic2);
        markKeep(fixedKit.ult0);

        const abCount = hero.GetAbilityCount();
        for (let i = 0; i < abCount; i++) {
            const ab = hero.GetAbilityByIndex(i);
            if (ab === undefined || ab.IsNull()) continue;
            const abName = ab.GetAbilityName();
            if (
                isIgnoredSystemAbility(abName) ||
                keepSet[abName] === true ||
                isHeroScepterOrShardGrant(heroName, abName) ||
                (hero !== this.commander && this.isAbilityEquipped(abName))
            ) {
                continue;
            }
            const intr = ab.GetIntrinsicModifierName();
            if (intr !== undefined && intr !== "") {
                hero.RemoveModifierByName(intr);
            }
            purgeOrphanedAbilityModifiers(hero, ab);
            ab.SetHidden(true);
            ab.SetActivated(false);
            if (ab.GetLevel() > 0) {
                ab.SetLevel(0);
            }
        }
    }

    private isHeroNativeBirthAbility(hero: CDOTA_BaseNPC_Hero, abilityName: string): boolean {
        if (abilityName === "") return false;
        const heroName = hero.GetUnitName();
        const meta = GENERATED_HERO_BIRTH_ABILITY_META[abilityName];
        if (meta?.spawnName === abilityName && meta.heroNpc === heroName) return true;
        const fixedKit = this.resolveFixedBirthKit(heroName);
        const subs = OmgCat.HERO_NATIVE_SUB_ABILITIES[heroName];
        if (subs !== undefined && subs.indexOf(abilityName) >= 0) return true;
        if (
            fixedKit !== undefined &&
            (abilityName === fixedKit.innate0 ||
                abilityName === fixedKit.basic0 ||
                abilityName === fixedKit.basic1 ||
                abilityName === fixedKit.basic2 ||
                abilityName === fixedKit.ult0)
        ) {
            return true;
        }
        if (fixedKit !== undefined) return false;
        const ov = OmgCat.HERO_BIRTH_NORMALIZATION_OVERRIDES[heroName];
        return (
            ov !== undefined &&
            (abilityName === ov.innate0 ||
                abilityName === ov.basic0 ||
                abilityName === ov.basic1 ||
                abilityName === ov.basic2 ||
                abilityName === ov.ult0)
        );
    }

    private initializeBirthLoadoutFromHero(hero: CDOTA_BaseNPC_Hero): void {
        this.slots = this.createInitialSlots();
        this.companionRefCounts = {};
        this.scepterShardGrantedCompanions = {};
        this.suppressPuckJauntUntil = 0;
        this.clonePlacedBodies = {};
        this.clonePlacedSlots = {};
        this.clonePlacedCompanions = {};
        this.lastSpSyncedHeroLv = 0;
        this.observedTotalSpAtSync = 0;
        this.lastAutoLeveledHeroLv = 0;
        this.lastBazaarUndo = undefined;
        this.birthHandleBaseline = this.countLiveAbilityHandles(hero);

        const heroName = hero.GetUnitName();
        const fixedKit = this.resolveFixedBirthKit(heroName);
        const isKez = heroName === "npc_dota_hero_kez";
        const isKezSai = isKez && this.isKezSaiBirthKit(fixedKit);
        this.prepareFixedKitHeroPrepass(hero, isKezSai);
        const ov = fixedKit ?? OmgCat.HERO_BIRTH_NORMALIZATION_OVERRIDES[heroName];
        this.bindBirthSlot(hero, "BASIC_0", ov?.basic0 ?? "", 0);
        this.bindBirthSlot(hero, "BASIC_1", ov?.basic1 ?? "", 1);
        this.bindBirthSlot(hero, "BASIC_2", ov?.basic2 ?? "", 2);
        this.bindBirthSlot(hero, "ULT_0", ov?.ult0 ?? "", 0);
        this.bindBirthSlot(hero, "INNATE_0", ov?.innate0 ?? "", 0);
        if (isKez) {
            this.clearUnusedKezAbilities(hero, isKezSai, true);
        }

        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const eq = this.slots[SLOT_ORDER[i]].equipped;
            if (eq.abilityName !== "") this.acquireCompanions(hero, eq.abilityName, eq.currentLevel);
        }
        this.sweepUnbakedInheritedAbilities(hero);
        this.ensureEmptyExtraPlaceholders(hero);
        this.birthHandleBaseline = Math.max(this.birthHandleBaseline, this.countLiveAbilityHandles(hero));
        this.autoLevelSlots(hero);
        const initHeroLv = hero.GetLevel();
        const spentInit = this.computeSpentSpOnCommander(hero);
        if (spentInit === 0) {
            hero.SetAbilityPoints(this.expectedTotalSpForLevel(hero, initHeroLv));
        }
        this.lastSpSyncedHeroLv = initHeroLv;
        this.observedTotalSpAtSync = spentInit + hero.GetAbilityPoints();
        invalidateAbilityCaches(hero);
        this.recomputeHasCloneOrDoubleSource();
        OverhaulHooks.syncUnitOverhauls?.(hero);
    }

    /** One-shot spawn sweep: remove any excluded Scepter/Shard or retired inherited base
     *  ability handles that Source 2 KV inheritance may have left on `override_hero`. */
    private sweepUnbakedInheritedAbilities(hero: CDOTA_BaseNPC_Hero): void {
        const now = safeNow();
        const heroName = hero.GetUnitName();
        const keepSet: Record<string, true | undefined> = {};
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const eq = this.slots[SLOT_ORDER[i]].equipped;
            if (eq.abilityName !== "") keepSet[eq.abilityName] = true;
            if (eq.baseAbility !== "") keepSet[eq.baseAbility] = true;
            if (eq.birthAbility !== "") keepSet[eq.birthAbility] = true;
        }
        const abCount = hero.GetAbilityCount();
        for (let i = abCount - 1; i >= 0; i--) {
            const ab = hero.GetAbilityByIndex(i);
            if (ab === undefined || ab.IsNull()) continue;
            const abName = ab.GetAbilityName();
            if (
                CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES[abName] !== true ||
                keepSet[abName] === true ||
                isIgnoredSystemAbility(abName) ||
                isHeroScepterOrShardGrant(heroName, abName)
            ) {
                continue;
            }
            const intr = ab.GetIntrinsicModifierName();
            if (intr !== undefined && intr !== "") {
                hero.RemoveModifierByName(intr);
            }
            purgeOrphanedAbilityModifiers(hero, ab);
            ab.SetHidden(true);
            ab.SetActivated(false);
            if (ab.GetLevel() > 0 && ab.NumModifiersUsingAbility() === 0) {
                ab.SetLevel(0);
            }
            if (ab.NumModifiersUsingAbility() === 0) {
                hero.RemoveAbilityByHandle(ab);
            } else {
                this.enqueueDeferredAbilityRemove(hero, ab, now + 0.5);
            }
        }
    }

    /** Ensure distinct visible placeholders occupy empty extra active slots (`D` / `F` or
     *  whichever `BASIC`/`ULTIMATE` slot holds `slotOrigin === "EXTRA"` after reorder),
     *  keeping the 6-slot `Q/W/E/D/F/R` bar from collapsing and preventing `AddAbility` theft. */
    private ensureEmptyExtraPlaceholders(hero: CDOTA_BaseNPC_Hero): void {
        const ensureSlotPlaceholder = (slot: InternalOmgSlot, phName: string): void => {
            if (slot.equipped.abilityName !== "") return;
            const idx = slot.barIndex;
            if (idx < 0 || idx >= 6) return;
            let ph = hero.FindAbilityByName(phName);
            if (ph === undefined || ph.IsNull()) {
                if (this.countLiveAbilityHandles(hero) >= 31) return;
                ph = hero.AddAbility(phName);
            }
            if (ph === undefined || ph.IsNull()) return;
            ph.SetHidden(false);
            ph.SetActivated(false);
            if (ph.GetAbilityIndex() !== idx) {
                const occ = hero.GetAbilityByIndex(idx);
                if (occ === undefined || occ.IsNull()) {
                    ph.SetAbilityIndex(idx);
                } else {
                    const occName = occ.GetAbilityName();
                    if (
                        occName !== phName &&
                        !this.isAbilityEquipped(occName) &&
                        occName.indexOf("special_bonus_") !== 0 &&
                        occName.indexOf("ad_special_bonus_") !== 0
                    ) {
                        hero.SwapAbilities(occName, phName, !occ.IsHidden(), true);
                        this.restorePassiveInnateAfterSwap(hero, occ, occName);
                    }
                }
            }
            ph.SetHidden(false);
            ph.SetActivated(false);
        };
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const slot = this.slots[SLOT_ORDER[i]];
            if (slot.category === "INNATE" || slot.equipped.abilityName !== "") continue;
            if (slot.equipped.slotOrigin !== "EXTRA") continue;
            const phName = emptyPlaceholderForCategory(slot.category);
            if (phName !== "") ensureSlotPlaceholder(slot, phName);
        }
    }

    private recomputeHasCloneOrDoubleSource(): void {
        const cmd = this.commander;
        if (cmd !== undefined && !cmd.IsNull() && isCloneOrDoubleSourceName(cmd.GetUnitName())) {
            this.hasCloneOrDoubleSource = true;
            return;
        }
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const eq = this.slots[SLOT_ORDER[i]].equipped;
            if (
                isCloneOrDoubleSourceName(eq.abilityName) ||
                isCloneOrDoubleSourceName(eq.baseAbility) ||
                isCloneOrDoubleSourceName(eq.birthAbility)
            ) {
                this.hasCloneOrDoubleSource = true;
                return;
            }
        }
        for (const _ in this.clonePlacedSlots) {
            this.hasCloneOrDoubleSource = true;
            return;
        }
        this.hasCloneOrDoubleSource = false;
    }

    private resolveSlotInnateKeepVisible(slot: InternalOmgSlot): boolean {
        const eq = slot.equipped;
        if (eq.slotOrigin === "EXTRA") {
            return eq.abilityName !== "";
        }
        const rtLookup = eq.abilityName;
        const rtMeta = rtLookup !== "" ? GENERATED_HERO_BIRTH_ABILITY_META[rtLookup] : undefined;
        if (rtMeta !== undefined) {
            return rtMeta.isActiveInnate === true;
        }
        const lookupAb = eq.baseAbility !== "" ? eq.baseAbility : eq.abilityName;
        return lookupAb !== "" && resolveBaseAbilitySpec(lookupAb, "INNATE").isActiveInnate === true;
    }

    private isEquippedPassiveInnate(occName: string): boolean {
        for (let i = 0; i < INNATE_SLOT_IDS.length; i++) {
            const s = this.slots[INNATE_SLOT_IDS[i]];
            if (
                s.unlocked &&
                s.equipped.abilityName === occName &&
                !this.resolveSlotInnateKeepVisible(s)
            ) {
                return true;
            }
        }
        return false;
    }

    private bindBirthSlot(hero: CDOTA_BaseNPC_Hero, slotId: OmgSlotId, abilityName: string, slotIndexInCat: number): void {
        const slot = this.slots[slotId];
        const eq = slot.equipped;
        eq.slotOrigin = abilityName !== "" ? "BIRTH" : "EMPTY";
        eq.birthAbility = abilityName;
        eq.baseAbility = abilityName;
        eq.variantId = "";
        eq.mutatorId = "";
        eq.activeDriverModName = "";

        if (abilityName === "") {
            eq.abilityName = "";
            eq.abilityTier = 1;
            eq.currentLevel = 0;
            return;
        }

        const rtName = resolveRuntimeAbilityName(abilityName, hero);
        let ab = hero.FindAbilityByName(rtName);
        if (ab === undefined || ab.IsNull()) {
            this.StepDeferredAbilityGC(safeNow(), true);
            if (this.countLiveAbilityHandles(hero) < 31) ab = hero.AddAbility(rtName);
        }
        if (rtName !== abilityName) {
            const origAb = hero.FindAbilityByName(abilityName);
            if (origAb !== undefined && !origAb.IsNull()) {
                origAb.SetHidden(true);
                origAb.SetActivated(false);
            }
        }

        const spec = resolveBaseAbilitySpec(abilityName, slot.category, slotIndexInCat);
        const rtMeta = GENERATED_HERO_BIRTH_ABILITY_META[rtName];
        eq.abilityName = rtName;
            eq.abilityTier = spec.tier;

        if (ab !== undefined && !ab.IsNull()) {
            eq.maxLevel = Math.max(1, rtMeta?.maxLevel ?? ab.GetMaxLevel());
            if (slot.category === "INNATE") {
                if (rtName === "kez_switch_weapons") {
                    slot.barIndex = -1;
                    ab.SetHidden(true);
                    ab.SetActivated(true);
                    if (ab.GetLevel() < 1) ab.SetLevel(1);
                } else {
                    const nativeIdx = ab.GetAbilityIndex();
                    slot.barIndex = nativeIdx >= 0 ? nativeIdx : 6;
                    ab.SetHidden(!((rtMeta ?? spec).isActiveInnate === true));
                    ab.SetActivated(true);
                    const desired = 1;
                    if (ab.GetLevel() !== desired) ab.SetLevel(desired);
                    if (rtMeta?.spawnName === rtName && desired > 0) {
                        // A same-hero reset can purge the intrinsic while retaining
                        // this directly spawned, already trained handle.
                        const intr = ab.GetIntrinsicModifierName();
                        if (intr && !hero.HasModifier(intr)) ab.RefreshIntrinsicModifier();
                    }
                }
            } else {
                const targetBarIdx =
                    slotId === "BASIC_0" ? 0 : slotId === "BASIC_1" ? 1 : slotId === "BASIC_2" ? 2 : 5;
                const hName = hero.GetUnitName();
                const curIdx = ab.GetAbilityIndex();
                if (curIdx !== targetBarIdx) {
                    const occ = hero.GetAbilityByIndex(targetBarIdx);
                    if (occ === undefined || occ.IsNull()) {
                        ab.SetAbilityIndex(targetBarIdx);
                        this.finalizePlacedBarAbility(hero, ab, slot);
                    } else if (
                        occ !== ab &&
                        !this.isAbilityEquipped(occ.GetAbilityName(), slotId) &&
                        occ.GetAbilityName().indexOf("special_bonus_") !== 0 &&
                        occ.GetAbilityName().indexOf("ad_special_bonus_") !== 0
                    ) {
                        const occName = occ.GetAbilityName();
                        hero.SwapAbilities(occName, rtName, !occ.IsHidden(), true);
                        this.restorePassiveInnateAfterSwap(hero, occ, occName);
                        this.finalizePlacedBarAbility(hero, ab, slot);
                    } else {
                        this.placeAbilityIntoBarIndex(hero, targetBarIdx, ab, abilityName !== rtName ? abilityName : "", slot);
                    }
                } else if (rtName !== abilityName || this.resolveFixedBirthKit(hName) !== undefined || hName === "npc_dota_hero_kez") {
                    this.placeAbilityIntoBarIndex(hero, targetBarIdx, ab, abilityName !== rtName ? abilityName : "", slot);
                } else {
                    if (curIdx >= 0) slot.barIndex = curIdx;
                    ab.SetHidden(false);
                    ab.SetActivated(true);
                }
            }
            eq.currentLevel = ab.GetLevel();
        } else {
            eq.currentLevel = 0;
        }
    }

    private isProtectedNativeBarAbility(hero: CDOTA_BaseNPC_Hero, occName: string): boolean {
        if (
            occName === "" ||
            occName === "generic_hidden" ||
            occName === OMG_EMPTY_BASIC_ABILITY ||
            occName === OMG_EMPTY_ULT_ABILITY
        ) {
            return false;
        }
        if (CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES[occName] === true) return false;
        const heroName = hero.GetUnitName();
        const fixedKit = this.resolveFixedBirthKit(heroName);
        if (fixedKit !== undefined) {
            if (
                heroName === "npc_dota_hero_kez" &&
                (occName === "kez_switch_weapons" ||
                    (occName === "kez_shodo_sai_parry_cancel" && !this.isKezSaiBirthKit(fixedKit)))
            ) {
                return false;
            }
            if (isHeroScepterOrShardGrant(heroName, occName)) return true;
            if ((this.companionRefCounts[occName] ?? 0) > 0 || this.scepterShardGrantedCompanions[occName] === true) {
                return true;
            }
            const matchesKitSlot = (kitAb: string): boolean =>
                kitAb !== "" && (occName === kitAb || occName === resolveRuntimeAbilityName(kitAb, hero));
            if (
                matchesKitSlot(fixedKit.basic0) ||
                matchesKitSlot(fixedKit.basic1) ||
                matchesKitSlot(fixedKit.basic2) ||
                matchesKitSlot(fixedKit.ult0)
            ) {
                return true;
            }
            if (matchesKitSlot(fixedKit.innate0)) {
                return true;
            }
            return false;
        }
        const subs = OmgCat.HERO_NATIVE_SUB_ABILITIES[heroName];
        if (subs !== undefined && subs.indexOf(occName) >= 0) return true;
        if (isHeroScepterOrShardGrant(heroName, occName)) return true;
        if ((this.companionRefCounts[occName] ?? 0) > 0 || this.scepterShardGrantedCompanions[occName] === true) {
            return true;
        }
        const ov = OmgCat.HERO_BIRTH_NORMALIZATION_OVERRIDES[heroName];
        if (ov !== undefined) {
            if (
                occName === ov.basic0 ||
                occName === ov.basic1 ||
                occName === ov.basic2 ||
                occName === ov.ult0
            ) {
                return true;
            }
            if (ov.innate0 !== undefined && ov.innate0 !== "" && (occName === ov.innate0 || occName === resolveRuntimeAbilityName(ov.innate0, hero))) {
                return true;
            }
        }
        return false;
    }

    private isProtectedBarIndexOccupant(hero: CDOTA_BaseNPC_Hero, occ: CDOTABaseAbility): boolean {
        const occName = occ.GetAbilityName();
        if (occName === "generic_hidden") return false;
        if (occName.indexOf("special_bonus_") === 0 || occName.indexOf("ad_special_bonus_") === 0) return true;
        if (this.isProtectedNativeBarAbility(hero, occName)) return true;
        if (this.isProtectedByKeepHiddenCompanions(occName)) return true;
        if (occName !== "kez_switch_weapons" && this.isAbilityEquipped(occName)) {
            return true;
        }
        if (!occ.IsHidden() && !isPlaceholderEmptyOrHiddenAbility(occName) && !isIgnoredSystemAbility(occName)) {
            return true;
        }
        return false;
    }

    private isBarIndexReservedByOtherSlot(idx: number, slotToUpdate?: InternalOmgSlot): boolean {
        if (idx === 6 && slotToUpdate?.slotId !== "INNATE_0") return true;
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const s = this.slots[SLOT_ORDER[i]];
            if (s === slotToUpdate) continue;
            if (s.slotId === "INNATE_0") {
                if (s.barIndex >= 0 && s.barIndex === idx) return true;
                continue;
            }
            if (
                s.category === "INNATE" &&
                (s.equipped.slotOrigin !== "EXTRA" ||
                    s.equipped.abilityName === "" ||
                    !this.resolveSlotInnateKeepVisible(s))
            ) {
                continue;
            }
            if (s.barIndex === idx) return true;
        }
        return false;
    }

    private isReplaceableHiddenBarOccupant(
        hero: CDOTA_BaseNPC_Hero,
        occ: CDOTABaseAbility,
        newAb: CDOTABaseAbility,
    ): boolean {
        if (occ === newAb) return false;
        if (this.isProtectedBarIndexOccupant(hero, occ)) return false;
        const occName = occ.GetAbilityName();
        if (occName === "generic_hidden") return true;
        return occ.IsHidden() || isPlaceholderEmptyOrHiddenAbility(occName) || isIgnoredSystemAbility(occName);
    }

    private restorePassiveInnateAfterSwap(hero: CDOTA_BaseNPC_Hero, occ: CDOTABaseAbility, occName: string): void {
        if (occName === "kez_switch_weapons") {
            occ.SetHidden(true);
            occ.SetActivated(true);
            return;
        }
        if (this.isEquippedPassiveInnate(occName) || (this.isHeroNativeBirthAbility(hero, occName) && occ.GetLevel() > 0)) {
            occ.SetHidden(true);
            occ.SetActivated(true);
        }
    }

    private finalizePlacedBarAbility(
        hero: CDOTA_BaseNPC_Hero,
        newAb: CDOTABaseAbility,
        slotToUpdate?: InternalOmgSlot,
    ): void {
        newAb.SetHidden(false);
        newAb.SetActivated(true);
        if (slotToUpdate !== undefined && hero === this.commander) {
            const idx = newAb.GetAbilityIndex();
            if (idx >= 0) slotToUpdate.barIndex = idx;
        }
    }

    private placeAbilityIntoBarIndex(
        hero: CDOTA_BaseNPC_Hero,
        barIndex: number,
        newAb: CDOTABaseAbility,
        oldAbilityName: string,
        slotToUpdate?: InternalOmgSlot,
    ): void {
        const newName = newAb.GetAbilityName();
        const isExtraBarSlot = slotToUpdate !== undefined
            ? slotToUpdate.category === "INNATE" && (slotToUpdate.equipped.slotOrigin === "EXTRA" || barIndex >= 7)
            : barIndex >= 7;
        const curIdx = newAb.GetAbilityIndex();
        if (barIndex >= 0 && curIdx === barIndex) {
            this.finalizePlacedBarAbility(hero, newAb, slotToUpdate);
            return;
        }
        if (oldAbilityName !== "" && oldAbilityName !== newName) {
            const oldAb = hero.FindAbilityByName(oldAbilityName);
            if (
                oldAb !== undefined &&
                !oldAb.IsNull() &&
                (isExtraBarSlot
                    ? oldAb.GetAbilityIndex() >= 7
                    : barIndex < 0 || barIndex >= 6 || oldAb.GetAbilityIndex() === barIndex)
            ) {
                const retainOther = hero !== this.commander && this.isAbilityEquipped(oldAbilityName, slotToUpdate?.slotId);
                hero.SwapAbilities(oldAbilityName, newName, retainOther, true);
                this.finalizePlacedBarAbility(hero, newAb, slotToUpdate);
                return;
            }
        }

        const trySwapAt = (idx: number, genericHiddenOnly: boolean): boolean => {
            if (idx < 0 || idx > 30) return false;
            if (isExtraBarSlot && idx < 7) return false;
            if (this.isBarIndexReservedByOtherSlot(idx, slotToUpdate)) return false;
            const occ = hero.GetAbilityByIndex(idx);
            if (occ === undefined || occ.IsNull() || occ === newAb) return false;
            const occName = occ.GetAbilityName();
            if (
                occName === "attribute_bonus" ||
                occName.indexOf("special_bonus_") === 0 ||
                occName.indexOf("ad_special_bonus_") === 0 ||
                occName.indexOf("ot_talent_") === 0
            ) {
                return false;
            }
            if (genericHiddenOnly && occName !== "generic_hidden") return false;
            if (!this.isReplaceableHiddenBarOccupant(hero, occ, newAb)) return false;
            hero.SwapAbilities(occName, newName, false, true);
            this.restorePassiveInnateAfterSwap(hero, occ, occName);
            this.finalizePlacedBarAbility(hero, newAb, slotToUpdate);
            return true;
        };

        if (
            barIndex >= 0 &&
            (!isExtraBarSlot || barIndex >= 7) &&
            !this.isBarIndexReservedByOtherSlot(barIndex, slotToUpdate)
        ) {
            const occAtTarget = hero.GetAbilityByIndex(barIndex);
            if (occAtTarget === undefined || occAtTarget.IsNull()) {
                newAb.SetAbilityIndex(barIndex);
                if (newAb.GetAbilityIndex() === barIndex && hero.GetAbilityByIndex(barIndex) === newAb) {
                    this.finalizePlacedBarAbility(hero, newAb, slotToUpdate);
                    return;
                }
            }
        }

        if (trySwapAt(barIndex, false)) return;

        // Adding a passive can fill a free D/F button or index 6 before any extra index.
        // Leave D/F free for active slots and index 6 reserved for birth INNATE_0.
        if (isExtraBarSlot && curIdx < 7) {
            for (let idx = 7; idx <= 30; idx++) {
                if (this.isBarIndexReservedByOtherSlot(idx, slotToUpdate)) continue;
                const occ = hero.GetAbilityByIndex(idx);
                if (occ && !occ.IsNull()) continue;
                newAb.SetAbilityIndex(idx);
                if (newAb.GetAbilityIndex() === idx && hero.GetAbilityByIndex(idx) === newAb) {
                    this.finalizePlacedBarAbility(hero, newAb, slotToUpdate);
                    return;
                }
            }
        }

        if (isExtraBarSlot && curIdx >= 7 && curIdx <= 30) {
            for (let scanIdx = 7; scanIdx < curIdx; scanIdx++) {
                if (trySwapAt(scanIdx, true)) return;
            }
            for (let scanIdx = 7; scanIdx < curIdx; scanIdx++) {
                if (trySwapAt(scanIdx, false)) return;
            }
            this.finalizePlacedBarAbility(hero, newAb, slotToUpdate);
            return;
        }

        const startIdx = isExtraBarSlot ? 7 : 0;
        const maxGenericIdx = isExtraBarSlot ? 30 : 23;
        const maxFallbackIdx = isExtraBarSlot ? 30 : 7;
        for (let scanIdx = startIdx; scanIdx <= maxGenericIdx; scanIdx++) {
            if (trySwapAt(scanIdx, true)) return;
        }
        for (let scanIdx = startIdx; scanIdx <= maxFallbackIdx; scanIdx++) {
            if (trySwapAt(scanIdx, false)) return;
        }
        this.finalizePlacedBarAbility(hero, newAb, slotToUpdate);
    }

    /** Retired in 4+2: indices 3 (D) and 4 (F) belong exclusively to `BASIC_3` and `ULT_1`.
     *  Bucket A passive Scepter/Shard grants remain active while hidden at `idx >= 6`. */
    private ensureActiveScepterShardSlotPlacement(_hero: CDOTA_BaseNPC_Hero, compAb: CDOTABaseAbility): void {
        const compName = compAb.GetAbilityName();
        if (PASSIVE_HIDDEN_SCEPTER_SHARD_GRANTS[compName] === true) {
            compAb.SetHidden(true);
            compAb.SetActivated(true);
        }
    }

    private activateUnlockedNativeScepterShardAbilities(unit: CDOTA_BaseNPC_Hero): void {
        const unitName = unit.GetUnitName();
        const hasScepter = unit.HasScepter() || unit.HasModifier("modifier_item_ultimate_scepter_consumed");
        const hasShard = unit.HasModifier("modifier_item_aghanims_shard");
        const now = safeNow();
        const activateList = (list: readonly string[] | undefined, isExplicitGrant: boolean): void => {
            if (list === undefined) return;
            for (let i = 0; i < list.length; i++) {
                const nm = list[i];
                if (CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES[nm] === true) continue;
                let ab = unit.FindAbilityByName(nm);
                if ((ab === undefined || ab.IsNull()) && isExplicitGrant && this.countLiveAbilityHandles(unit) < 31) {
                    ab = unit.AddAbility(nm);
                }
                if (ab === undefined || ab.IsNull()) continue;
                if (isExplicitGrant) {
                    const maxLv = Math.max(1, ab.GetMaxLevel());
                    const heroLv = Math.max(1, unit.GetLevel());
                    const rankByHero = heroLv >= 11 ? 4 : heroLv >= 7 ? 3 : heroLv >= 4 ? 2 : 1;
                    const wantLv = maxLv <= 1 ? 1 : Math.min(maxLv, Math.max(1, rankByHero));
                    if (ab.GetLevel() < wantLv) {
                        ab.SetLevel(wantLv);
                        ab.RefreshIntrinsicModifier();
                    }
                }
                if (PASSIVE_HIDDEN_SCEPTER_SHARD_GRANTS[nm] === true) {
                    if (ab.GetLevel() < 1) {
                        ab.SetLevel(1);
                        ab.RefreshIntrinsicModifier();
                    }
                    ab.SetHidden(true);
                    ab.SetActivated(true);
                    continue;
                }
                if (ab.GetLevel() > 0 && !ab.IsHidden()) {
                    if (nm === "puck_ethereal_jaunt") {
                        if (now < this.suppressPuckJauntUntil) {
                            ab.SetActivated(false);
                        }
                    } else {
                        ab.SetActivated(true);
                    }
                }
                if (ab.GetLevel() > 0) {
                    const subs = OmgCat.LINKED_COMPANIONS[nm];
                    if (subs !== undefined) {
                        for (let k = 0; k < subs.length; k++) {
                            const subName = subs[k];
                            if (CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES[subName] === true) continue;
                            const subAb = unit.FindAbilityByName(subName);
                            if (subAb !== undefined && !subAb.IsNull()) {
                                this.syncSingleCompanionAbility(unit, subName, subAb, ab.GetLevel(), false);
                            }
                        }
                    }
                }
            }
        };
        const grants = getHeroScepterShardGrants(unitName);
        if (grants !== undefined) {
            if (hasScepter) activateList(grants.scepter, true);
            if (hasShard) activateList(grants.shard, true);
        } else if ((hasScepter || hasShard) && unitName !== "npc_dota_hero_kez") {
            activateList(OmgCat.HERO_NATIVE_SUB_ABILITIES[unitName], false);
        }
    }

    private ensureUnitSpellBlessings(unit: CDOTA_BaseNPC_Hero): void {
        if (!unit.HasModifier(OmgMod.modifier_ot_omg_spell_upgrade.name)) {
            unit.AddNewModifier(unit, undefined, OmgMod.modifier_ot_omg_spell_upgrade.name, {});
        }
        grantInnateZeroStatScepterAndShard(unit);
        const cmd = this.commander;
        if (cmd !== undefined && !cmd.IsNull() && unit !== cmd) {
            if (cmd.HasModifier("modifier_ot_moon_shard_blessing") && !unit.HasModifier("modifier_ot_moon_shard_blessing")) {
                unit.AddNewModifier(unit, undefined, "modifier_ot_moon_shard_blessing", {});
            }
            if (cmd.HasModifier("modifier_ot_tw_cheese_shield_blessing") && !unit.HasModifier("modifier_ot_tw_cheese_shield_blessing")) {
                unit.AddNewModifier(unit, undefined, "modifier_ot_tw_cheese_shield_blessing", {});
            }
        }
        this.activateUnlockedNativeScepterShardAbilities(unit);
    }

    private syncUnitCastingCore(unit: CDOTA_BaseNPC_Hero): void {
        let coreMod = unit.FindModifierByName(OmgMod.modifier_ot_omg_casting_core.name);
        if (coreMod === undefined || coreMod.IsNull()) {
            coreMod = unit.AddNewModifier(unit, undefined, OmgMod.modifier_ot_omg_casting_core.name, {});
        }
        if (coreMod !== undefined && !coreMod.IsNull()) {
            const unitName = unit.GetUnitName();
            let wantCoreStack = 0;
            if (unitName === "npc_dota_hero_medusa") {
                const ms = unit.FindAbilityByName("medusa_mana_shield");
                if (ms === undefined || ms.IsNull() || !ms.IsActivated() || ms.GetLevel() <= 0) wantCoreStack = 2;
            }
            if (coreMod.GetStackCount() !== wantCoreStack) {
                coreMod.SetStackCount(wantCoreStack);
                unit.CalculateStatBonus(true);
            }
            (coreMod as OmgMod.modifier_ot_omg_casting_core).refreshCachedAbilities?.();
        }
    }

    private ensureCommanderModifiersAndBlessings(hero: CDOTA_BaseNPC_Hero): void {
        if (hero.GetUnitName() === "npc_dota_hero_kez") {
            this.syncKezSwitchWeaponsStance(hero, this.isKezSaiBirthKit());
        }
        this.ensureUnitSpellBlessings(hero);
        this.syncUnitCastingCore(hero);
        if (hero.IsAlive() && !hero.IsReincarnating()) {
            let lastDriverName = "";
            let drivers: CDOTA_Buff[] | undefined;
            for (let i = 0; i < SLOT_ORDER.length; i++) {
                const s = this.slots[SLOT_ORDER[i]];
                const eq = s.equipped;
                if (!s.unlocked || eq.variantId === "") continue;
                const v = MutCat.getMutationVariantById(eq.variantId);
                const drvName = v?.customModifierName ?? "";
                if (drvName === "") continue;
                const liveName = eq.abilityName;
                const liveAb = liveName !== "" ? hero.FindAbilityByName(liveName) : undefined;
                if (liveAb === undefined || liveAb.IsNull() || liveAb.GetLevel() <= 0) continue;
                let hasLiveDrv = false;
                if (!drivers || lastDriverName !== drvName) {
                    lastDriverName = drvName;
                    drivers = hero.FindAllModifiersByName(drvName);
                }
                for (let m = 0; m < drivers.length; m++) {
                    const cand = drivers[m] as (CDOTA_Buff & OtMutationDriverModifier) | undefined;
                    if (cand !== undefined && !cand.IsNull() && (cand.boundSlotId === s.slotId || cand.GetAbility() === liveAb)) {
                        hasLiveDrv = true;
                        break;
                    }
                }
                if (!hasLiveDrv) {
                    this.attachSlotDriverModifier(hero, s, v, liveAb);
                } else if (eq.activeDriverModName !== drvName) {
                    eq.activeDriverModName = drvName;
                }
            }
        }
    }

    public EnsureCommanderBlessings(): void {
        if (this.commander !== undefined && !this.commander.IsNull()) {
            this.ensureCommanderModifiersAndBlessings(this.commander);
        }
    }

    private inOverhaulSwapSync = false;

    private syncOverhaulRuntimeSwaps(hero: CDOTA_BaseNPC_Hero): void {
        if (this.inOverhaulSwapSync) return;
        this.inOverhaulSwapSync = true;
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const sid = SLOT_ORDER[i];
            const s = this.slots[sid];
            const eq = s.equipped;
            if (!s.unlocked || eq.baseAbility === "") continue;
            const curVariant =
                eq.variantId !== "" ? MutCat.getMutationVariantById(eq.variantId) : undefined;
            const wantRt = resolveRuntimeAbilityName(eq.baseAbility, hero);
            const curRt = eq.abilityName;
            if (wantRt !== "" && wantRt !== curRt) {
                const spec = resolveBaseAbilitySpec(eq.baseAbility, s.category);
                const curAb = hero.FindAbilityByName(curRt);
                const prevLv = curAb !== undefined && !curAb.IsNull() ? curAb.GetLevel() : eq.currentLevel;
                this.equipResolvedSpecIntoSlot(hero, s, spec, curVariant, Math.max(0, prevLv));
            }
        }
        this.inOverhaulSwapSync = false;
    }

    public SyncCommanderProgression(hero?: CDOTA_BaseNPC_Hero, targetLevelOverride?: number): void {
        const cmd = hero !== undefined && !hero.IsNull() ? hero : this.commander;
        if (cmd === undefined || cmd.IsNull()) return;
        this.commander = cmd;

        const targetLv = targetLevelOverride ?? cmd.GetLevel();
        for (let guard = 0; cmd.GetLevel() < targetLv && guard < 30; guard++) {
            cmd.HeroLevelUp(false);
        }
        RpgStats.syncCommanderRpgLevelAttributes(cmd, RpgStats.getActiveCommanderRpgAlloc(), cmd.GetLevel());

        this.syncOverhaulRuntimeSwaps(cmd);
        grantInnateZeroStatScepterAndShard(cmd);
        this.refreshLiveSlotLevels(cmd);
        this.autoLevelSlots(cmd);
        this.syncCommanderSpDelta(cmd);
        this.syncEquippedCompanions(cmd);
        this.ensureCommanderModifiersAndBlessings(cmd);
        OverhaulHooks.syncUnitOverhauls?.(cmd);
        this.SyncAllLiveClones();
    }

    /** Sandbox-only: levels Commander to Lv. 30, upgrades all SP-trained OMG slots & talents to max, and clears unspent SP. */
    public MaxCommanderToMaxLevelForSandbox(hero?: CDOTA_BaseNPC_Hero): void {
        const cmd = hero !== undefined && !hero.IsNull() ? hero : this.commander;
        if (cmd === undefined || cmd.IsNull()) return;
        this.commander = cmd;

        for (let guard = 0; cmd.GetLevel() < 30 && guard < 30; guard++) {
            cmd.HeroLevelUp(false);
        }
        this.SyncCommanderProgression(cmd, 30);

        cmd.SetAbilityPoints(99);
        const activeSlots: readonly OmgSlotId[] = ["BASIC_0", "BASIC_1", "BASIC_2", "BASIC_3", "ULT_0", "ULT_1"];
        for (let i = 0; i < activeSlots.length; i++) {
            const s = this.slots[activeSlots[i]];
            if (!s.unlocked || isAutoLeveledSlot(s)) continue;
            const eq = s.equipped;
            const abName = eq.abilityName;
            if (abName === "") continue;
            const ab = cmd.FindAbilityByName(abName);
            if (ab === undefined || ab.IsNull()) continue;
            const maxLv = Math.max(1, ab.GetMaxLevel());
            while (ab.GetLevel() < maxLv) {
                const prev = ab.GetLevel();
                ab.UpgradeAbility(true);
                if (ab.GetLevel() <= prev) {
                    ab.SetLevel(maxLv);
                    break;
                }
            }
            if (ab.GetLevel() > 0) {
                ab.RefreshIntrinsicModifier();
                const intr = ab.GetIntrinsicModifierName();
                if (intr !== undefined && intr !== "") {
                    cmd.FindModifierByName(intr)?.ForceRefresh();
                }
            }
        }

        const abCount = cmd.GetAbilityCount();
        for (let i = 0; i < abCount; i++) {
            const ab = cmd.GetAbilityByIndex(i);
            if (ab === undefined || ab.IsNull()) continue;
            const nm = ab.GetAbilityName();
            const isTalent = nm.indexOf("special_bonus_") === 0 || nm.indexOf("ad_special_bonus_") === 0;
            if (!isTalent && nm !== "attribute_bonus") continue;
            const maxLv = Math.max(1, ab.GetMaxLevel());
            while (ab.GetLevel() < maxLv) {
                const prev = ab.GetLevel();
                ab.UpgradeAbility(true);
                if (ab.GetLevel() <= prev) {
                    if (isTalent) ab.SetLevel(maxLv);
                    break;
                }
            }
            if (ab.GetLevel() > 0) {
                ab.RefreshIntrinsicModifier();
            }
        }

        cmd.SetAbilityPoints(0);
        cmd.CalculateStatBonus(true);
        this.SyncCommanderProgression(cmd, 30);
    }

    private expectedTotalSpForLevel(cmd: CDOTA_BaseNPC_Hero, heroLv: number): number {
        let birthActiveMaxSum = 0;
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const s = this.slots[SLOT_ORDER[i]];
            if (s.category === "INNATE" || s.equipped.slotOrigin !== "BIRTH") continue;
            const ab = s.equipped.abilityName !== "" ? cmd.FindAbilityByName(s.equipped.abilityName) : undefined;
            const mx = ab !== undefined && !ab.IsNull() ? Math.max(1, ab.GetMaxLevel()) : Math.max(1, s.equipped.maxLevel);
            birthActiveMaxSum += mx;
        }
        const attrAb =
            cmd.FindAbilityByName("special_bonus_attributes") ?? cmd.FindAbilityByName("attribute_bonus");
        const attrMax = attrAb !== undefined && !attrAb.IsNull() ? Math.max(1, attrAb.GetMaxLevel()) : 7;
        const cap = birthActiveMaxSum + 4 + attrMax;
        return Math.min(Math.max(0, Math.floor(heroLv)), cap);
    }

    private computeSpentSpOnCommander(cmd: CDOTA_BaseNPC_Hero): number {
        let spent = 0;
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const s = this.slots[SLOT_ORDER[i]];
            if (s.category === "INNATE" || s.equipped.slotOrigin !== "BIRTH") continue;
            const ab = s.equipped.abilityName !== "" ? cmd.FindAbilityByName(s.equipped.abilityName) : undefined;
            if (ab !== undefined && !ab.IsNull()) {
                spent += Math.max(0, ab.GetLevel());
            } else {
                spent += Math.max(0, s.equipped.currentLevel);
            }
        }
        const talentTrained: boolean[] = [];
        const abCount = cmd.GetAbilityCount();
        for (let i = 0; i < abCount; i++) {
            const ab = cmd.GetAbilityByIndex(i);
            if (ab === undefined || ab.IsNull()) continue;
            const nm = ab.GetAbilityName();
            if (nm === "special_bonus_attributes" || nm === "attribute_bonus") {
                spent += Math.max(0, ab.GetLevel());
            } else if (
                nm.indexOf("special_bonus_") === 0 ||
                nm.indexOf("ad_special_bonus_") === 0 ||
                nm.indexOf("ot_talent_") === 0
            ) {
                talentTrained.push(ab.GetLevel() > 0);
            }
        }
        for (let p = 0; p < talentTrained.length; p += 2) {
            if (talentTrained[p] || (p + 1 < talentTrained.length && talentTrained[p + 1])) {
                spent += 1;
            }
        }
        return spent;
    }

    private syncCommanderSpDelta(cmd: CDOTA_BaseNPC_Hero): void {
        const curLv = cmd.GetLevel();
        const curSpent = this.computeSpentSpOnCommander(cmd);
        const curUnspent = cmd.GetAbilityPoints();
        const curTotalSp = curSpent + curUnspent;
        if (this.lastSpSyncedHeroLv > 0 && curLv > this.lastSpSyncedHeroLv) {
            const expectedDelta =
                this.expectedTotalSpForLevel(cmd, curLv) -
                this.expectedTotalSpForLevel(cmd, this.lastSpSyncedHeroLv);
            const actualDelta = curTotalSp - this.observedTotalSpAtSync;
            const deficit = expectedDelta - actualDelta;
            if (deficit > 0) {
                const nextUnspent = curUnspent + deficit;
                cmd.SetAbilityPoints(nextUnspent);
                this.observedTotalSpAtSync = curSpent + nextUnspent;
            } else {
                this.observedTotalSpAtSync = curTotalSp;
            }
            this.lastSpSyncedHeroLv = curLv;
        } else {
            this.lastSpSyncedHeroLv = curLv;
            this.observedTotalSpAtSync = curTotalSp;
        }
    }

    /** Reconciles Commander unspent SP against exact `expectedTotalSpForLevel - spent`. */
    public ReconcileCommanderSpBudget(hero?: CDOTA_BaseNPC_Hero): void {
        const cmd = hero !== undefined && !hero.IsNull() ? hero : this.commander;
        if (cmd === undefined || cmd.IsNull()) return;
        const curLv = cmd.GetLevel();
        const expected = this.expectedTotalSpForLevel(cmd, curLv);
        const spent = this.computeSpentSpOnCommander(cmd);
        const wantUnspent = Math.max(0, expected - spent);
        if (cmd.GetAbilityPoints() !== wantUnspent) {
            cmd.SetAbilityPoints(wantUnspent);
        }
        this.lastSpSyncedHeroLv = curLv;
        this.observedTotalSpAtSync = spent + wantUnspent;
    }

    /** Resets the observed SP baseline to match `hero`'s live points. */
    public SyncSpBaselineFromHero(hero?: CDOTA_BaseNPC_Hero): void {
        const cmd = hero !== undefined && !hero.IsNull() ? hero : this.commander;
        if (cmd === undefined || cmd.IsNull()) return;
        this.lastSpSyncedHeroLv = cmd.GetLevel();
        this.observedTotalSpAtSync = this.computeSpentSpOnCommander(cmd) + cmd.GetAbilityPoints();
    }

    /** Safety net for `dota_player_learned_ability`: if an auto-leveled extra slot or innate
     *  ever gained a rank outside `ExecuteOrderFilter`, clamp it back and refund the spent SP. */
    public GuardLearnedAutoOrInnateAbility(hero: CDOTA_BaseNPC_Hero, abName: string): boolean {
        if (hero === undefined || hero.IsNull() || abName === "") return false;
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const s = this.slots[SLOT_ORDER[i]];
            if (!s.unlocked || !isAutoLeveledSlot(s) || s.equipped.abilityName !== abName) continue;
            const ab = hero.FindAbilityByName(abName);
            if (ab === undefined || ab.IsNull()) return false;
            const desired = computeDesiredAutoSlotLevel(s, hero.GetLevel(), Math.max(1, ab.GetMaxLevel()));
            const liveLv = ab.GetLevel();
            if (liveLv > desired) {
                const refund = liveLv - desired;
                ab.SetLevel(desired);
                const intr = ab.GetIntrinsicModifierName();
                if (desired > 0) {
                    ab.RefreshIntrinsicModifier();
                    if (intr !== undefined && intr !== "") hero.FindModifierByName(intr)?.ForceRefresh();
                } else if (intr !== undefined && intr !== "") {
                    hero.RemoveModifierByName(intr);
                }
                hero.SetAbilityPoints(hero.GetAbilityPoints() + refund);
                s.equipped.currentLevel = desired;
                return true;
            }
            return false;
        }
        return false;
    }

    /** Restores any Commander active OMG slot whose two-stage sub-ability is currently swapped
     *  onto `slot.barIndex` (covers every vanilla and `ot_*` two-stage spell across PREP <-> COMBAT). */
    public RestoreTwoStageSlotsForPrep(hero?: CDOTA_BaseNPC_Hero): void {
        const cmd = hero !== undefined && !hero.IsNull() ? hero : this.commander;
        if (cmd === undefined || cmd.IsNull()) return;
        let anyRestored = false;
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const s = this.slots[SLOT_ORDER[i]];
            if (!s.unlocked || s.category === "INNATE" || s.barIndex < 0) continue;
            const liveName = s.equipped.abilityName;
            if (liveName === "") continue;
            const mainAb = cmd.FindAbilityByName(liveName);
            if (mainAb === undefined || mainAb.IsNull()) continue;

            const occAtBar = cmd.GetAbilityByIndex(s.barIndex);
            if (occAtBar !== undefined && !occAtBar.IsNull() && occAtBar !== mainAb) {
                const occName = occAtBar.GetAbilityName();
                if (occName !== "" && !this.isAbilityEquipped(occName) && !isIgnoredSystemAbility(occName)) {
                    cmd.SwapAbilities(occName, liveName, false, true);
                    occAtBar.SetHidden(true);
                    if (occName === "puck_ethereal_jaunt" || occName === "ot_marci_grapple_throw") {
                        occAtBar.SetActivated(false);
                    }
                    anyRestored = true;
                }
            }
            if (mainAb.IsHidden()) {
                mainAb.SetHidden(false);
                anyRestored = true;
            }
            if (!mainAb.IsActivated()) {
                mainAb.SetActivated(true);
            }

            const comps = this.resolveCompanionsForAbility(liveName);
            if (comps !== undefined) {
                for (let c = 0; c < comps.length; c++) {
                    const compName = comps[c];
                    if (this.isAbilityEquipped(compName)) continue;
                    const compAb = cmd.FindAbilityByName(compName);
                    if (compAb === undefined || compAb.IsNull()) continue;
                    if (compName === "puck_ethereal_jaunt") {
                        if (!compAb.IsHidden() && compAb.IsActivated()) {
                            compAb.SetActivated(false);
                            this.SuppressPuckJauntAcrossTeleport(4.0);
                        }
                    } else if (compName === "snapfire_spit_creep") {
                        if (!compAb.IsHidden()) {
                            compAb.SetHidden(true);
                            anyRestored = true;
                        }
                    } else if (
                        (getSafeBehaviorBits(compAb) & AbilityBehavior.HIDDEN) !== 0 &&
                        !compAb.IsHidden()
                    ) {
                        compAb.SetHidden(true);
                        anyRestored = true;
                    }
                }
            }
        }
        const puckJauntAb = cmd.FindAbilityByName("puck_ethereal_jaunt");
        if (puckJauntAb !== undefined && !puckJauntAb.IsNull() && !puckJauntAb.IsHidden() && puckJauntAb.IsActivated()) {
            puckJauntAb.SetActivated(false);
            this.SuppressPuckJauntAcrossTeleport(4.0);
        }
        if (anyRestored) {
            invalidateAbilityCaches(cmd);
        }
    }

    private autoLevelSlots(hero: CDOTA_BaseNPC_Hero): void {
        const heroLv = hero.GetLevel();
        const lvChanged = hero === this.commander && this.lastAutoLeveledHeroLv !== heroLv;
        if (hero === this.commander) this.lastAutoLeveledHeroLv = heroLv;
        let anyUnlockedFromZero = false;

        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const s = this.slots[SLOT_ORDER[i]];
            if (!isAutoLeveledSlot(s)) continue;
            const eq = s.equipped;
            if (!s.unlocked || eq.abilityName === "") continue;
            const ab = hero.FindAbilityByName(eq.abilityName);
            if (ab === undefined || ab.IsNull()) continue;
            if (eq.abilityName === "kez_switch_weapons") {
                s.barIndex = -1;
                this.syncKezSwitchWeaponsStance(hero, this.isKezSaiBirthKit());
                eq.maxLevel = Math.max(1, ab.GetMaxLevel());
                eq.currentLevel = ab.GetLevel();
                continue;
            }
            const maxLv = Math.max(1, ab.GetMaxLevel());
            eq.maxLevel = maxLv;
            if (s.category === "INNATE") {
                const keepVisible = this.resolveSlotInnateKeepVisible(s);
                if (eq.slotOrigin !== "EXTRA") {
                    const nativeIdx = ab.GetAbilityIndex();
                    s.barIndex = nativeIdx >= 0 ? nativeIdx : 6;
                }
                if (!keepVisible && !ab.IsHidden()) {
                    ab.SetHidden(true);
                } else if (keepVisible && eq.slotOrigin === "EXTRA") {
                    const curIdx = ab.GetAbilityIndex();
                    if (curIdx < 7) {
                        const targetBarIdx = s.barIndex >= 7 ? s.barIndex : 7;
                        this.placeAbilityIntoBarIndex(hero, targetBarIdx, ab, "", s);
                    } else {
                        if (ab.IsHidden()) ab.SetHidden(false);
                        s.barIndex = curIdx;
                    }
                }
                if (!ab.IsActivated()) {
                    ab.SetActivated(true);
                }
            }
            const prevLv = ab.GetLevel();
            const desiredLv = computeDesiredAutoSlotLevel(s, heroLv, maxLv);
            if (prevLv !== desiredLv) {
                ab.SetLevel(desiredLv);
                if (desiredLv > 0) {
                    ab.RefreshIntrinsicModifier();
                    const intr = ab.GetIntrinsicModifierName();
                    if (intr !== undefined && intr !== "") {
                        hero.FindModifierByName(intr)?.ForceRefresh();
                    }
                    if (prevLv <= 0) {
                        anyUnlockedFromZero = true;
                        if (s.category !== "INNATE" && this.autoCastSeededAbilities[eq.abilityName] !== true) {
                            this.autoCastSeededAbilities[eq.abilityName] = true;
                            if ((getSafeBehaviorBits(ab) & AbilityBehavior.AUTOCAST) !== 0 && !ab.GetAutoCastState()) {
                                ab.ToggleAutoCast();
                            }
                        }
                    }
                } else {
                    const intr = ab.GetIntrinsicModifierName();
                    if (intr !== undefined && intr !== "") {
                        hero.RemoveModifierByName(intr);
                    }
                }
            } else if (s.slotId === "INNATE_0" && lvChanged && desiredLv > 0) {
                ab.RefreshIntrinsicModifier();
                const intr = ab.GetIntrinsicModifierName();
                if (intr !== undefined && intr !== "") {
                    hero.FindModifierByName(intr)?.ForceRefresh();
                }
            }
            eq.currentLevel = desiredLv;
        }
        if (anyUnlockedFromZero) {
            invalidateAbilityCaches(hero);
        }
    }

    private refreshLiveSlotLevels(hero: CDOTA_BaseNPC_Hero): void {
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const s = this.slots[SLOT_ORDER[i]];
            const eq = s.equipped;
            if (!s.unlocked || eq.abilityName === "") {
                eq.currentLevel = 0;
                continue;
            }
            const ab = hero.FindAbilityByName(eq.abilityName);
            if (ab !== undefined && !ab.IsNull()) {
                eq.currentLevel = ab.GetLevel();
                eq.maxLevel = Math.max(1, ab.GetMaxLevel());
                if (s.category !== "INNATE" && eq.currentLevel > 0 && this.autoCastSeededAbilities[eq.abilityName] !== true) {
                    this.autoCastSeededAbilities[eq.abilityName] = true;
                    if ((getSafeBehaviorBits(ab) & AbilityBehavior.AUTOCAST) !== 0 && !ab.GetAutoCastState()) {
                        ab.ToggleAutoCast();
                    }
                }
            } else {
                eq.currentLevel = 0;
            }
        }
    }

    /** A cast may keep a removed ability handle alive during deferred cleanup.
     * Only the live SP-trained Q/W/E/R handles (`slotOrigin === "BIRTH"`) spend skill points;
     * innates and auto-leveled extra slots (`D`/`F`/`Passive 1`/`Passive 2`) never consume SP. */
    public CanTrainCommanderAbility(name: string): boolean {
        if (!this.commander || this.commander.IsNull()) return true;
        if (name === "attribute_bonus" || name.indexOf("special_bonus_") === 0 ||
            name.indexOf("ad_special_bonus_") === 0 || name.indexOf("ot_talent_") === 0) return true;
        for (const id of SLOT_ORDER) {
            const s = this.slots[id];
            if (s.unlocked && !isAutoLeveledSlot(s) && name !== "" && s.equipped.abilityName === name) return true;
        }
        return false;
    }

    private isAbilityEquipped(abilityName: string, excludeSlotId?: OmgSlotId): boolean {
        if (abilityName === "") return false;
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const id = SLOT_ORDER[i];
            if (excludeSlotId !== undefined && id === excludeSlotId) continue;
            const eq = this.slots[id].equipped;
            if (eq.abilityName === abilityName || eq.baseAbility === abilityName) {
                return true;
            }
        }
        return false;
    }

    private isProtectedByKeepHiddenCompanions(abilityName: string): boolean {
        if (abilityName === "") return false;
        if ((this.companionRefCounts[abilityName] ?? 0) > 0 || this.scepterShardGrantedCompanions[abilityName] === true) {
            return true;
        }
        const hasParentKeep = (parentAb: string): boolean => {
            const list = parentAb !== "" ? OMG_KEEP_HIDDEN_COMPANIONS[parentAb] : undefined;
            return list !== undefined && list.indexOf(abilityName) >= 0;
        };
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const s = this.slots[SLOT_ORDER[i]];
            const eq = s.equipped;
            if (!s.unlocked) continue;
            if (hasParentKeep(eq.abilityName) || hasParentKeep(eq.baseAbility)) {
                return true;
            }
        }
        return false;
    }

    private countLiveAbilityHandles(hero: CDOTA_BaseNPC_Hero): number {
        let occupied = 0;
        const cap = hero.GetAbilityCount();
        for (let i = 0; i < cap; i++) {
            const ab = hero.GetAbilityByIndex(i);
            if (ab !== undefined && !ab.IsNull()) occupied += 1;
        }
        return occupied;
    }

    private resolveCompanionsForAbility(abilityName: string): readonly string[] | undefined {
        if (abilityName.indexOf("ot_") === 0 && abilityName !== "ot_marci_grapple") {
            return OmgCat.LINKED_COMPANIONS[abilityName];
        }
        const baseAb =
            OverhaulHooks.resolveBaseAbility !== undefined
                ? OverhaulHooks.resolveBaseAbility(abilityName)
                : abilityName;
        return (
            OmgCat.LINKED_COMPANIONS[abilityName] ??
            OmgCat.LINKED_COMPANIONS[baseAb] ??
            OmgCat.OMG_ABILITY_MAP[abilityName]?.linkedCompanions ??
            OmgCat.OMG_ABILITY_MAP[baseAb]?.linkedCompanions
        );
    }

    /** The donor's linked buttons and all bonus abilities imported with
     * Scepter and Shard. Cache names only, never a unit or an engine handle. */
    private helperNames(name: string): readonly string[] {
        const cached = helperNamesByAbility[name];
        if (cached !== undefined) return cached;
        const names: string[] = [];
        const add = (child: string): void => {
            if (child !== name && !CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES[child] && names.indexOf(child) < 0) {
                names.push(child);
            }
        };
        const linked = this.resolveCompanionsForAbility(name);
        if (linked !== undefined) for (const child of linked) add(child);
        const base = OverhaulHooks.resolveBaseAbility?.(name) ?? name;
        const grants = getParentScepterShardCompanions(base) ?? getParentScepterShardCompanions(name);
        const include = (list?: readonly string[]): void => {
            if (!list) return;
            for (const grant of list) {
                if (CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES[grant]) continue;
                add(grant);
                const chain = OmgCat.LINKED_COMPANIONS[grant];
                if (chain !== undefined) for (const child of chain) add(child);
            }
        };
        include(grants?.scepter);
        include(grants?.shard);
        helperNamesByAbility[name] = names;
        return names;
    }

    private readAbilityCapacity(hero: CDOTA_BaseNPC_Hero, excluded?: Record<string, true | undefined>): AbilityCapacity {
        const present: AbilityCapacity["present"] = {};
        const retiring: AbilityCapacity["retiring"] = {};
        let free = this.getSafeHeroAbilityHandleCap();
        const count = hero.GetAbilityCount();
        for (let i = 0; i < count; i++) {
            const ab = hero.GetAbilityByIndex(i);
            if (!ab || ab.IsNull()) continue;
            free--;
            const name = ab.GetAbilityName();
            present[name] = true;
            if (excluded) {
                excluded[name] = true;
                excluded[OverhaulHooks.resolveBaseAbility?.(name) ?? name] = true;
            }
        }
        // A live modifier can postpone deletion. Never adopt its retiring
        // parent/child as a new ability, even when the name is identical.
        for (const entry of this.deferredRemoveQueue) {
            if (entry.hero !== hero || entry.ability.IsNull()) continue;
            const name = entry.ability.GetAbilityName();
            retiring[name] = true;
            if (excluded) excluded[name] = true;
        }
        // A rank-zero skill may not instantiate all its grants until learned.
        // Reserve each missing helper once, even across several later picks.
        for (const id of SLOT_ORDER) {
            const eq = this.slots[id].equipped;
            if (eq.abilityName === "") continue;
            for (const child of this.helperNames(eq.abilityName)) {
                if (present[child]) continue;
                free--;
                present[child] = true;
                if (excluded) excluded[child] = true;
            }
        }
        return { free, present, retiring };
    }

    private hasSpaceForAbility(capacity: AbilityCapacity, name: string): boolean {
        if (capacity.retiring[name]) return false;
        let needed = capacity.present[name] ? 0 : 1;
        for (const child of this.helperNames(name)) {
            if (capacity.retiring[child]) return false;
            if (!capacity.present[child]) needed++;
        }
        return needed <= capacity.free;
    }

    private enqueueDeferredAbilityRemove(hero: CDOTA_BaseNPC_Hero, ability: CDOTABaseAbility | undefined, readyAt: number): void {
        if (ability === undefined || ability.IsNull()) return;
        for (let i = 0; i < this.deferredRemoveQueue.length; i++) {
            const existing = this.deferredRemoveQueue[i];
            if (existing.ability === ability) {
                if (readyAt < existing.readyAt) existing.readyAt = readyAt;
                return;
            }
        }
        this.deferredRemoveQueue.push({ hero, ability, readyAt });
    }

    private acquireCompanions(hero: CDOTA_BaseNPC_Hero, parentAbilityName: string, level: number): boolean {
        const list = this.resolveCompanionsForAbility(parentAbilityName);
        return list === undefined ? true : this.acquireCompanionList(hero, list, level);
    }

    private syncSingleCompanionAbility(
        unit: CDOTA_BaseNPC_Hero,
        compName: string,
        compAb: CDOTABaseAbility,
        maxParentLv: number,
        wasFreshlyAdded = false,
    ): void {
        if (maxParentLv <= 0) {
            if (compAb.GetLevel() !== 0) compAb.SetLevel(0);
            compAb.SetHidden(true);
            compAb.SetActivated(false);
            return;
        }
        const desiredLv = Math.min(Math.max(1, compAb.GetMaxLevel()), maxParentLv);
        if (compAb.GetLevel() !== desiredLv) compAb.SetLevel(desiredLv);
        if (compName === "puck_ethereal_jaunt") {
            if (wasFreshlyAdded || safeNow() < this.suppressPuckJauntUntil) {
                compAb.SetActivated(false);
            }
        } else {
            compAb.SetActivated(true);
        }
        if (PASSIVE_HIDDEN_SCEPTER_SHARD_GRANTS[compName] === true) {
            compAb.SetHidden(true);
            compAb.SetActivated(true);
            return;
        }
        const isHiddenBehavior = (getSafeBehaviorBits(compAb) & AbilityBehavior.HIDDEN) !== 0;
        if (!isHiddenBehavior) {
            if (compName === "snapfire_spit_creep") {
                const shouldHide = isVisibleCompanionSwappedUnderTempSub(unit, compName);
                if (compAb.IsHidden() !== shouldHide) {
                    compAb.SetHidden(shouldHide);
                }
            } else if (compAb.IsHidden() && !isVisibleCompanionSwappedUnderTempSub(unit, compName)) {
                compAb.SetHidden(false);
            }
        } else if (wasFreshlyAdded) {
            compAb.SetHidden(true);
        }
    }

    private acquireCompanionList(hero: CDOTA_BaseNPC_Hero, list: readonly string[], level: number): boolean {
        let allOk = true;
        for (let i = 0; i < list.length; i++) {
            const compName = list[i];
            let compAb = hero.FindAbilityByName(compName);
            let wasFreshlyAdded = false;
            if (compAb === undefined || compAb.IsNull()) {
                this.StepDeferredAbilityGC(safeNow(), true);
                if (this.countLiveAbilityHandles(hero) < 31) {
                    compAb = hero.AddAbility(compName);
                    wasFreshlyAdded = compAb !== undefined && !compAb.IsNull();
                }
            }
            if (compAb !== undefined && !compAb.IsNull()) {
                this.companionRefCounts[compName] = (this.companionRefCounts[compName] ?? 0) + 1;
                this.syncSingleCompanionAbility(hero, compName, compAb, level, wasFreshlyAdded);
            } else {
                allOk = false;
            }
        }
        return allOk;
    }

    public VerifyNativeBarIntegrity(hero: CDOTA_BaseNPC_Hero | undefined): boolean {
        if (hero === undefined || hero.IsNull()) return false;
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const s = this.slots[SLOT_ORDER[i]];
            if (!s.unlocked) continue;
            const eq = s.equipped;
            if (eq.abilityName === "") continue;
            const ab = hero.FindAbilityByName(eq.abilityName);
            if (ab === undefined || ab.IsNull()) return false;
            if (s.category === "INNATE" && eq.slotOrigin === "EXTRA") {
                const idx = ab.GetAbilityIndex();
                if (idx < 7 || idx !== s.barIndex || hero.GetAbilityByIndex(idx) !== ab) return false;
            } else if (s.category !== "INNATE" && s.barIndex >= 0) {
                const idx = ab.GetAbilityIndex();
                if (idx !== s.barIndex || hero.GetAbilityByIndex(idx) !== ab) return false;
            }
            const comps = this.resolveCompanionsForAbility(eq.abilityName);
            if (comps !== undefined) {
                for (let c = 0; c < comps.length; c++) {
                    const cAb = hero.FindAbilityByName(comps[c]);
                    if (cAb === undefined || cAb.IsNull()) return false;
                }
            }
            let reqDrv = eq.activeDriverModName;
            if (reqDrv === "" && eq.variantId !== "" && ab.GetLevel() > 0) {
                reqDrv = MutCat.getMutationVariantById(eq.variantId)?.customModifierName ?? "";
            }
            if (reqDrv !== "") {
                if (!hero.HasModifier(reqDrv)) return false;
                const mods = hero.FindAllModifiersByName(reqDrv);
                let bound = false;
                for (let m = 0; m < mods.length; m++) {
                    const cand = mods[m] as (CDOTA_Buff & OtMutationDriverModifier) | undefined;
                    if (cand !== undefined && !cand.IsNull() && (cand.boundSlotId === s.slotId || cand.GetAbility() === ab)) {
                        bound = true;
                        break;
                    }
                }
                if (!bound) return false;
            }
        }
        return true;
    }

    public ReleaseClonePlacementCache(cloneIdx: number): void {
        if (cloneIdx < 0) return;
        this.clonePlacedBodies[cloneIdx] = undefined;
        this.clonePlacedSlots[cloneIdx] = undefined;
        this.clonePlacedCompanions[cloneIdx] = undefined;
    }

    public collectScepterShardCompanionsForSlots(
        unit: CDOTA_BaseNPC_Hero,
        outMaxLv: Record<string, number | undefined>,
        outDirectGrants?: Record<string, true | undefined>,
    ): void {
        const hasScepter = unit.HasScepter() || unit.HasModifier("modifier_item_ultimate_scepter_consumed");
        const hasShard = unit.HasModifier("modifier_item_aghanims_shard");
        if (!hasScepter && !hasShard) return;
        const recordList = (list: readonly string[] | undefined, pLv: number): void => {
            if (list === undefined) return;
            for (let i = 0; i < list.length; i++) {
                const nm = list[i];
                if (CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES[nm] === true) continue;
                const prev = outMaxLv[nm] ?? -1;
                if (pLv > prev) outMaxLv[nm] = pLv;
                if (outDirectGrants !== undefined && MutCat.GENERATED_COMPANION_TO_PARENT_MAP[nm] === undefined) {
                    outDirectGrants[nm] = true;
                }
                const chained = OmgCat.LINKED_COMPANIONS[nm];
                if (chained !== undefined) {
                    for (let k = 0; k < chained.length; k++) {
                        const cNm = chained[k];
                        if (CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES[cNm] === true) continue;
                        const cPrev = outMaxLv[cNm] ?? -1;
                        if (pLv > cPrev) outMaxLv[cNm] = pLv;
                    }
                }
            }
        };
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const s = this.slots[SLOT_ORDER[i]];
            if (!s.unlocked) continue;
            const eq = s.equipped;
            const liveName = eq.abilityName;
            if (liveName === "") continue;
            const baseName = eq.baseAbility !== "" ? eq.baseAbility : liveName;
            const spec =
                getParentScepterShardCompanions(baseName) ??
                (liveName !== baseName ? getParentScepterShardCompanions(liveName) : undefined);
            if (spec === undefined) continue;
            const pAb = unit === this.commander ? unit.FindAbilityByName(liveName) : undefined;
            const pLv = pAb !== undefined && !pAb.IsNull() ? pAb.GetLevel() : eq.currentLevel;
            if (hasScepter) recordList(spec.scepter, pLv);
            if (hasShard) recordList(spec.shard, pLv);
        }
    }

    private hasVisibleChainedSubAbility(unit: CDOTA_BaseNPC_Hero, abilityName: string): boolean {
        const chained = OmgCat.LINKED_COMPANIONS[abilityName];
        if (chained === undefined) return false;
        for (let i = 0; i < chained.length; i++) {
            const subName = chained[i];
            const subAb = unit.FindAbilityByName(subName);
            if (
                subAb !== undefined &&
                !subAb.IsNull() &&
                !subAb.IsHidden() &&
                ((getSafeBehaviorBits(subAb) & AbilityBehavior.HIDDEN) !== 0 ||
                    (subName === "snapfire_spit_creep" &&
                        unit.HasModifier("modifier_snapfire_gobble_up_belly_has_unit")))
            ) {
                return true;
            }
        }
        return false;
    }

    private syncCrossHeroScepterShardCompanions(hero: CDOTA_BaseNPC_Hero): void {
        const desired: Record<string, number | undefined> = {};
        const directGrants: Record<string, true | undefined> = {};
        this.collectScepterShardCompanionsForSlots(hero, desired, directGrants);
        const now = safeNow();
        let mutated = false;
        for (const oldComp in this.scepterShardGrantedCompanions) {
            if (this.scepterShardGrantedCompanions[oldComp] !== true) continue;
            if (desired[oldComp] !== undefined) continue;
            this.scepterShardGrantedCompanions[oldComp] = undefined;
            if (
                !this.isAbilityEquipped(oldComp) &&
                (this.companionRefCounts[oldComp] ?? 0) <= 0 &&
                !this.isHeroNativeBirthAbility(hero, oldComp)
            ) {
                const oldAb = hero.FindAbilityByName(oldComp);
                if (oldAb !== undefined && !oldAb.IsNull()) {
                    mutated = true;
                }
                this.deactivateAndQueueGC(hero, oldAb, now + 1.0);
            }
        }
        const heroName = hero.GetUnitName();
        const heroLv = Math.max(1, hero.GetLevel());
        const rankByHero = heroLv >= 11 ? 4 : heroLv >= 7 ? 3 : heroLv >= 4 ? 2 : 1;
        for (const compName in desired) {
            if (this.isAbilityEquipped(compName)) continue;
            if (CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES[compName] === true) continue;
            const rawParentLv = desired[compName] ?? 0;
            const isHeroGrant = isHeroScepterOrShardGrant(heroName, compName);
            let compAb = hero.FindAbilityByName(compName);
            let wasFreshlyAdded = false;
            if ((compAb === undefined || compAb.IsNull()) && (rawParentLv > 0 || isHeroGrant)) {
                this.StepDeferredAbilityGC(now, true);
                if (this.countLiveAbilityHandles(hero) < 31) {
                    compAb = hero.AddAbility(compName);
                    wasFreshlyAdded = compAb !== undefined && !compAb.IsNull();
                }
            }
            if (compAb === undefined || compAb.IsNull()) continue;
            const wasTracked = this.scepterShardGrantedCompanions[compName] === true;
            this.scepterShardGrantedCompanions[compName] = true;
            if (wasFreshlyAdded || !wasTracked) {
                mutated = true;
            }
            const targetLv =
                isHeroGrant
                    ? (compAb.GetMaxLevel() > 1 ? Math.max(rawParentLv, rankByHero) : 1)
                    : rawParentLv;
            if (targetLv <= 0 && (this.isHeroNativeBirthAbility(hero, compName) || isHeroGrant)) {
                continue;
            }
            this.syncSingleCompanionAbility(hero, compName, compAb, targetLv, wasFreshlyAdded);
            if (targetLv > 0 && PASSIVE_HIDDEN_SCEPTER_SHARD_GRANTS[compName] === true) {
                compAb.SetHidden(true);
                compAb.SetActivated(true);
            }
        }
        if (mutated) {
            invalidateAbilityCaches(hero);
        }
    }

    private syncEquippedCompanions(hero: CDOTA_BaseNPC_Hero): void {
        for (const compName in this.companionRefCounts) {
            if ((this.companionRefCounts[compName] ?? 0) <= 0 || this.isAbilityEquipped(compName)) continue;

            let maxParentLv = 0;
            for (let i = 0; i < SLOT_ORDER.length; i++) {
                const s = this.slots[SLOT_ORDER[i]];
                if (!s.unlocked) continue;
                const eq = s.equipped;
                const liveName = eq.abilityName;
                if (liveName === "") continue;
                const comps = this.resolveCompanionsForAbility(liveName);
                if (comps === undefined || comps.indexOf(compName) < 0) continue;

                const pAb = hero.FindAbilityByName(liveName);
                const pLv = pAb !== undefined && !pAb.IsNull() ? pAb.GetLevel() : eq.currentLevel;
                if (pLv > maxParentLv) maxParentLv = pLv;
            }

            const compAb = hero.FindAbilityByName(compName);
            if (compAb === undefined || compAb.IsNull()) continue;
            this.syncSingleCompanionAbility(hero, compName, compAb, maxParentLv, false);
        }
        this.syncCrossHeroScepterShardCompanions(hero);
    }

    private deactivateAndQueueGC(hero: CDOTA_BaseNPC_Hero, ability: CDOTABaseAbility | undefined, readyAt: number): void {
        if (ability === undefined || ability.IsNull()) return;
        const intr = ability.GetIntrinsicModifierName();
        if (intr !== undefined && intr !== "") hero.RemoveModifierByName(intr);
        purgeOrphanedAbilityModifiers(hero, ability);
        ability.SetHidden(true);
        ability.SetActivated(false);
        if (ability.GetLevel() > 0 && ability.NumModifiersUsingAbility() === 0) {
            ability.SetLevel(0);
        }
        this.enqueueDeferredAbilityRemove(hero, ability, readyAt);
    }

    private releaseCompanions(hero: CDOTA_BaseNPC_Hero, parentAbilityName: string, now: number): void {
        const list = this.resolveCompanionsForAbility(parentAbilityName);
        if (list !== undefined) this.releaseCompanionList(hero, list, now);
    }

    private releaseCompanionList(hero: CDOTA_BaseNPC_Hero, list: readonly string[], now: number): void {
        for (let i = 0; i < list.length; i++) {
            const compName = list[i];
            const next = Math.max(0, (this.companionRefCounts[compName] ?? 1) - 1);
            this.companionRefCounts[compName] = next;
            if (next === 0 && !this.isAbilityEquipped(compName) && !this.isProtectedByKeepHiddenCompanions(compName)) {
                this.deactivateAndQueueGC(hero, hero.FindAbilityByName(compName), now + 1.0);
            }
        }
    }

    private purgeReplacedAbilityState(
        hero: CDOTA_BaseNPC_Hero,
        oldAb: CDOTABaseAbility | undefined,
        oldName: string,
    ): void {
        if (oldAb !== undefined && !oldAb.IsNull()) {
            if (oldAb.GetToggleState()) {
                const wasHidden = oldAb.IsHidden();
                const wasAct = oldAb.IsActivated();
                if (wasHidden) oldAb.SetHidden(false);
                if (!wasAct) oldAb.SetActivated(true);
                oldAb.ToggleAbility();
                if (wasHidden) oldAb.SetHidden(true);
                if (!wasAct) oldAb.SetActivated(false);
            }
            if (oldAb.GetAutoCastState()) oldAb.ToggleAutoCast();
            const intr = oldAb.GetIntrinsicModifierName();
            if (intr !== undefined && intr !== "") hero.RemoveModifierByName(intr);
            purgeOrphanedAbilityModifiers(hero, oldAb);
        }

        const base = OverhaulHooks.resolveBaseAbility?.(oldName) ?? oldName;
        const permanent = OmgCat.PERMANENT_PURGE_MODIFIERS[oldName] ?? OmgCat.PERMANENT_PURGE_MODIFIERS[base];
        const authored = OmgCat.OMG_ABILITY_MAP[oldName]?.purgeModifiers ?? OmgCat.OMG_ABILITY_MAP[base]?.purgeModifiers;
        if (permanent !== undefined) for (const name of permanent) drainAllModifiersByName(hero, name);
        if (authored !== undefined) for (const name of authored) drainAllModifiersByName(hero, name);
        if (oldName === "elder_titan_ancestral_spirit") {
            drainAllModifiersByName(hero, "modifier_ot_universal_et_scepter_immunity");
        }
        if (oldName === "pangolier_shield_crash") drainAllModifiersByName(hero, "modifier_ot_universal_shield_crash_barrier");
        if (oldName === "void_spirit_resonant_pulse") drainAllModifiersByName(hero, "modifier_ot_universal_resonant_pulse_barrier");
        const tempAttrMods = TEMP_ATTR_PURGE_MODS_BY_ABILITY[oldName] ?? TEMP_ATTR_PURGE_MODS_BY_ABILITY[base];
        if (tempAttrMods !== undefined) {
            for (let i = 0; i < tempAttrMods.length; i++) {
                drainAllModifiersByName(hero, tempAttrMods[i]);
            }
        }
        if (oldName === "huskar_blood_magic" || oldName === "medusa_mana_shield" || tempAttrMods !== undefined) {
            hero.CalculateStatBonus(true);
        }
        const hIdx = uEntIdx(hero);
        if (hIdx >= 0) {
            UnitStateSoA.attackBridge[hIdx] = undefined;
        }
        if (hero === this.commander) this.autoCastSeededAbilities[oldName] = undefined;
    }

    private detachSlotDriverModifier(hero: CDOTA_BaseNPC_Hero, slot: InternalOmgSlot): void {
        const eq = slot.equipped;
        const drvName = eq.activeDriverModName !== "" ? eq.activeDriverModName : MutCat.MUTATION_SLOT_DRIVER_MODIFIER;
        eq.activeDriverModName = "";
        if (drvName !== "") {
            const oldAbName = eq.abilityName;
            const oldAb = oldAbName !== "" ? hero.FindAbilityByName(oldAbName) : undefined;
            const mods = hero.FindAllModifiersByName(drvName);
            for (let i = 0; i < mods.length; i++) {
                const m = mods[i] as (CDOTA_Buff & OtMutationDriverModifier) | undefined;
                if (m === undefined || m.IsNull()) continue;
                const matchBySlot = m.boundSlotId === slot.slotId;
                const matchByAb =
                    m.boundSlotId === undefined && oldAb !== undefined && !oldAb.IsNull() && m.GetAbility() === oldAb;
                if (matchBySlot || matchByAb) {
                    m.OnMutationUnequipped?.(slot.slotId);
                    m.Destroy();
                }
            }
        }
    }

    private attachSlotDriverModifier(
        hero: CDOTA_BaseNPC_Hero,
        slot: InternalOmgSlot,
        variant: OmgMutationVariantSpec | undefined,
        runtimeAb: CDOTABaseAbility | undefined,
    ): boolean {
        const drvName = variant?.customModifierName ?? "";
        if (drvName === "" || variant === undefined) {
            slot.equipped.activeDriverModName = "";
            return true;
        }
        if (runtimeAb === undefined || runtimeAb.IsNull()) {
            slot.equipped.activeDriverModName = "";
            return false;
        }
        // A rank-zero spell can hold a mutation. Subscribe on its learned event
        // so passive/other-cast triggers cannot fire before the first rank.
        if (runtimeAb.GetLevel() <= 0) {
            slot.equipped.activeDriverModName = "";
            return true;
        }
        const mod = hero.AddNewModifier(hero, runtimeAb, drvName, {}) as (CDOTA_Buff & OtMutationDriverModifier) | undefined;
        if (mod !== undefined && !mod.IsNull()) {
            slot.equipped.activeDriverModName = drvName;
            mod.boundSlotId = slot.slotId;
            mod.boundVariantId = variant.variantId;
            mod.OnMutationEquipped?.(slot.slotId, runtimeAb, variant.variantId);
            return true;
        }
        slot.equipped.activeDriverModName = "";
        return false;
    }

    private refreshLiveIntrinsicAfterMutUpdate(
        hero: CDOTA_BaseNPC_Hero,
        ab: CDOTABaseAbility | undefined,
        slot?: InternalOmgSlot,
    ): void {
        this.onUpgradesDirtyCb?.();
        if (ab !== undefined && !ab.IsNull() && ab.GetLevel() > 0) {
            const isO02Slot = slot !== undefined && slot.equipped.mutatorId === "M02";
            refreshAbilityIntrinsicPreservingO02Charges(hero, ab, isO02Slot);
        }
        hero.CalculateStatBonus(true);
        this.ensureCommanderModifiersAndBlessings(hero);
        if (OverhaulHooks.syncUnitOverhauls !== undefined) {
            OverhaulHooks.syncUnitOverhauls(hero);
        }
        this.recomputeHasCloneOrDoubleSource();
        this.SyncAllLiveClones();
    }

    public SyncAllLiveClones(): void {
        if (!this.hasCloneOrDoubleSource) return;
        const cmd = this.commander;
        if (cmd === undefined || cmd.IsNull()) return;
        const heroPid = cmd.GetPlayerOwnerID();
        const allFriendly = FindUnitsInRadius(
            cmd.GetTeamNumber(),
            cmd.GetAbsOrigin(),
            undefined,
            FIND_UNITS_EVERYWHERE,
            UnitTargetTeam.FRIENDLY,
            UnitTargetType.HERO,
            UnitTargetFlags.INVULNERABLE + UnitTargetFlags.OUT_OF_WORLD + UnitTargetFlags.MAGIC_IMMUNE_ENEMIES,
            FindOrder.ANY,
            false,
        );
        for (let i = 0; i < allFriendly.length; i++) {
            const u = allFriendly[i];
            if (u === undefined || u.IsNull() || u === cmd || u.IsIllusion()) continue;
            if (
                !u.IsClone() &&
                !u.IsTempestDouble() &&
                !u.HasModifier("modifier_dazzle_nothl_projection_soul_clone")
            ) {
                continue;
            }
            if (
                isProtectedUnit(u) ||
                u.HasModifier("modifier_ot_mutator_phantom_visual") ||
                u.HasModifier("modifier_monkey_king_fur_army_soldier") ||
                u.HasModifier("modifier_monkey_king_fur_army_soldier_hidden") ||
                u.HasModifier("modifier_monkey_king_fur_army_soldier_inactive") ||
                u.HasModifier("modifier_monkey_king_fur_army_soldier_in_position")
            ) {
                continue;
            }
            if (u.GetOwnerEntity() === cmd || (heroPid >= 0 && u.GetPlayerOwnerID() === heroPid)) {
                this.SyncCloneOrTempestDouble(u as CDOTA_BaseNPC_Hero);
            }
        }
    }

    private alignSpawnedBirthBar(hero: CDOTA_BaseNPC_Hero): void {
        // Fresh Clones and Mirage copies spawn with original birth bar indices.
        // Match Q/W/E <-> D and R <-> F reorders on ALL heroes before installing drafted spells.
        for (const id of SLOT_ORDER) {
            const slot = this.slots[id];
            if (slot.category !== "BASIC" && slot.category !== "ULTIMATE") continue;
            const targetIdx = slot.barIndex;
            if (targetIdx < 0 || targetIdx > 5) continue;
            const saved = slot.equipped.birthAbility;
            if (saved === "") continue;
            const spawnName = GENERATED_HERO_BIRTH_ABILITY_META[saved]?.spawnName ?? saved;
            let wanted = hero.FindAbilityByName(spawnName);
            if (!wanted || wanted.IsNull()) {
                const rtName = resolveRuntimeAbilityName(saved, hero);
                if (rtName !== spawnName) wanted = hero.FindAbilityByName(rtName);
            }
            if (!wanted || wanted.IsNull()) continue;
            const wantedIdx = wanted.GetAbilityIndex();
            if (wantedIdx === targetIdx || wantedIdx < 0 || wantedIdx > 5) continue;
            const wantedName = wanted.GetAbilityName();
            const current = hero.GetAbilityByIndex(targetIdx);
            if (!current || current.IsNull()) {
                wanted.SetAbilityIndex(targetIdx);
                continue;
            }
            const curName = current.GetAbilityName();
            if (curName === wantedName) continue;
            if (curName.indexOf("special_bonus_") === 0 || curName.indexOf("ad_special_bonus_") === 0) continue;
            const canSwap =
                this.isHeroNativeBirthAbility(hero, curName) ||
                curName === "generic_hidden" ||
                isPlaceholderEmptyOrHiddenAbility(curName) ||
                current.IsHidden();
            if (!canSwap) continue;
            hero.SwapAbilities(curName, wantedName, !current.IsHidden(), !wanted.IsHidden());
        }
    }

    private deactivateReplacedBirthAbility(hero: CDOTA_BaseNPC_Hero, birthName: string): void {
        const origAb = hero.FindAbilityByName(birthName);
        if (origAb === undefined || origAb.IsNull()) return;
        const origIntr = origAb.GetIntrinsicModifierName();
        if (origIntr !== undefined && origIntr !== "") {
            hero.RemoveModifierByName(origIntr);
        }
        purgeOrphanedAbilityModifiers(hero, origAb);
        const purgeList = OmgCat.PERMANENT_PURGE_MODIFIERS[birthName];
        if (purgeList !== undefined) {
            for (let p = 0; p < purgeList.length; p++) {
                hero.RemoveModifierByName(purgeList[p]);
            }
        }
        if (origAb.GetLevel() > 0 && origAb.NumModifiersUsingAbility() === 0) {
            origAb.SetLevel(0);
        }
        origAb.SetHidden(true);
        origAb.SetActivated(false);
    }

    public SyncCloneOrTempestDouble(unit: CDOTA_BaseNPC_Hero): void {
        if (unit === undefined || unit.IsNull() || this.commander === undefined || this.commander.IsNull() || unit === this.commander) {
            return;
        }
        this.hasCloneOrDoubleSource = true;
        const now = safeNow();
        this.StepDeferredAbilityGC(now, true);
        this.ensureUnitSpellBlessings(unit);
        const isKezClone = unit.GetUnitName() === "npc_dota_hero_kez";
        this.prepareFixedKitHeroPrepass(unit, isKezClone && this.isKezSaiBirthKit());

        const cloneIdx = unit.entindex() as number;
        const isNewCloneBody = this.clonePlacedBodies[cloneIdx] !== unit;
        const isNothlSoul = unit.HasModifier("modifier_dazzle_nothl_projection_soul_clone");
        if (isNewCloneBody) {
            this.clonePlacedBodies[cloneIdx] = unit;
            this.clonePlacedSlots[cloneIdx] = {};
            this.clonePlacedCompanions[cloneIdx] = {};
        }
        RpgStats.applyCommanderRpgBaseStats(unit, RpgStats.getActiveCommanderRpgAlloc());
        if (isNewCloneBody && !isNothlSoul && unit.IsAlive()) {
            unit.SetHealth(unit.GetMaxHealth());
            if (unit.GetMaxMana() > 0) {
                unit.SetMana(unit.GetMaxMana());
            }
        }
        const prevSlotMap = (this.clonePlacedSlots[cloneIdx] ??= {});
        const prevCompMap = (this.clonePlacedCompanions[cloneIdx] ??= {});
        if (prevSlotMap.BASIC_0 === undefined) {
            this.sweepUnbakedInheritedAbilities(unit);
            this.alignSpawnedBirthBar(unit);
        }
        let changed = false;

        const desiredSlotAb: Record<string, OmgSlotId | undefined> = {};
        const desiredCompMaxLv: Record<string, number | undefined> = {};
        const desiredDirectScepterShard: Record<string, true | undefined> = {};
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const s = this.slots[SLOT_ORDER[i]];
            if (!s.unlocked) continue;
            const eq = s.equipped;
            const liveName = eq.abilityName;
            if (liveName === "" || liveName === "arc_warden_tempest_double" || liveName === "meepo_divided_we_stand") {
                continue;
            }
            desiredSlotAb[liveName] = s.slotId;
            const comps = this.resolveCompanionsForAbility(liveName);
            if (comps !== undefined) {
                const pLv = Math.max(0, eq.currentLevel);
                for (let c = 0; c < comps.length; c++) {
                    const compName = comps[c];
                    const prevLv = desiredCompMaxLv[compName] ?? -1;
                    if (pLv > prevLv) desiredCompMaxLv[compName] = pLv;
                }
            }
        }
        this.collectScepterShardCompanionsForSlots(unit, desiredCompMaxLv, desiredDirectScepterShard);

        // Match by ability before matching hotkeys. A reorder moves existing
        // counters and cooldowns, while a replacement destroys the old driver.
        const retained: Partial<Record<OmgSlotId, OtMutationDriverModifier>> = {};
        const drivers = unit.FindAllModifiersByName(MutCat.MUTATION_SLOT_DRIVER_MODIFIER);
        for (const raw of drivers) {
            const driver = raw as OtMutationDriverModifier;
            if (driver.IsNull()) continue;
            const source = driver.GetAbility();
            const sid = source && !source.IsNull() ? desiredSlotAb[source.GetAbilityName()] : undefined;
            if (sid !== undefined && !retained[sid] && this.slots[sid].equipped.activeDriverModName !== "") {
                retained[sid] = driver;
            } else {
                driver.OnMutationUnequipped?.(driver.boundSlotId ?? "BASIC_0");
                driver.Destroy();
            }
        }

        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const sid = SLOT_ORDER[i];
            const s = this.slots[sid];
            const eq = s.equipped;
            const liveName = s.unlocked ? eq.abilityName : "";
            const isRecursiveCloneUlt = liveName === "arc_warden_tempest_double" || liveName === "meepo_divided_we_stand";
            const prevPlaced = prevSlotMap[sid] ?? "";
            if (prevPlaced !== liveName) changed = true;
            const spawned = GENERATED_HERO_BIRTH_ABILITY_META[eq.birthAbility]?.spawnName ?? eq.birthAbility;
            const previousName = prevPlaced !== "" ? prevPlaced : spawned;
            const oldBarAb = previousName !== liveName ? previousName : "";

            if (!s.unlocked || liveName === "") {
                if (prevPlaced !== "") {
                    prevSlotMap[sid] = undefined;
                    if (desiredSlotAb[prevPlaced] === undefined && desiredCompMaxLv[prevPlaced] === undefined &&
                        !this.isHeroNativeBirthAbility(unit, prevPlaced)) {
                        this.deactivateAndQueueGC(unit, unit.FindAbilityByName(prevPlaced), now);
                    }
                }
                continue;
            }

            let uAb = unit.FindAbilityByName(liveName);
            const wasAddedNow = (uAb === undefined || uAb.IsNull()) && !isRecursiveCloneUlt && this.countLiveAbilityHandles(unit) < 30;
            if (wasAddedNow) {
                uAb = unit.AddAbility(liveName);
                changed = true;
            }
            if (uAb === undefined || uAb.IsNull()) continue;

            if (!isRecursiveCloneUlt) {
                const replacedBirth = spawned !== liveName ? spawned : "";
                if (replacedBirth !== "" && (prevPlaced === "" || wasAddedNow)) {
                    this.deactivateReplacedBirthAbility(unit, replacedBirth);
                }
                if (s.category === "INNATE") {
                    const keepVisible = this.resolveSlotInnateKeepVisible(s);
                    if (keepVisible && eq.slotOrigin === "EXTRA") {
                        const targetBarIdx = s.barIndex >= 7 ? s.barIndex : 7;
                        if (wasAddedNow || prevPlaced !== liveName || uAb.IsHidden() || uAb.GetAbilityIndex() < 7) {
                            this.placeAbilityIntoBarIndex(unit, targetBarIdx, uAb, oldBarAb, s);
                        }
                    } else {
                        uAb.SetHidden(!keepVisible);
                        uAb.SetActivated(true);
                    }
                } else {
                    const phName = resolveEmptyPlaceholderAtSlot(unit, s);
                    const phAb = phName !== "" ? unit.FindAbilityByName(phName) : undefined;
                    if (
                        wasAddedNow ||
                        prevPlaced !== liveName ||
                        uAb.IsHidden() ||
                        (s.barIndex >= 0 && unit.GetAbilityByIndex(s.barIndex) !== uAb)
                    ) {
                        const phAtBar =
                            phAb !== undefined && !phAb.IsNull() && phAb.GetAbilityIndex() === s.barIndex ? phName : "";
                        const swapHint = oldBarAb !== "" ? oldBarAb : replacedBirth !== "" ? replacedBirth : phAtBar;
                        this.placeAbilityIntoBarIndex(unit, s.barIndex, uAb, swapHint, s);
                    }
                    if (
                        phAb !== undefined &&
                        !phAb.IsNull() &&
                        (s.equipped.slotOrigin === "EXTRA" || uAb.GetAbilityIndex() === s.barIndex)
                    ) {
                        unit.RemoveAbilityByHandle(phAb);
                    }
                }
                prevSlotMap[sid] = liveName;
            }

            if (
                oldBarAb !== "" &&
                oldBarAb !== liveName &&
                desiredSlotAb[oldBarAb] === undefined &&
                desiredCompMaxLv[oldBarAb] === undefined
            ) {
                const oldAb = unit.FindAbilityByName(oldBarAb);
                if (oldAb !== undefined && !oldAb.IsNull()) {
                    this.purgeReplacedAbilityState(unit, oldAb, oldBarAb);
                    if (oldAb.GetLevel() > 0 && oldAb.NumModifiersUsingAbility() === 0) oldAb.SetLevel(0);
                    oldAb.SetHidden(true);
                    oldAb.SetActivated(false);
                    if (
                        !this.isHeroNativeBirthAbility(unit, oldBarAb) &&
                        !this.isAbilityEquipped(oldBarAb) &&
                        !this.isProtectedByKeepHiddenCompanions(oldBarAb)
                    ) {
                        if (oldAb.NumModifiersUsingAbility() === 0) {
                            unit.RemoveAbilityByHandle(oldAb);
                        } else {
                            this.enqueueDeferredAbilityRemove(unit, oldAb, now + 1.0);
                        }
                    }
                }
            }

            if (!isRecursiveCloneUlt && uAb.GetLevel() !== eq.currentLevel) {
                uAb.SetLevel(Math.min(Math.max(1, uAb.GetMaxLevel()), eq.currentLevel));
            }
            if (!isRecursiveCloneUlt && eq.activeDriverModName !== "" && uAb.GetLevel() > 0) {
                const drv = retained[sid] ?? unit.AddNewModifier(unit, uAb, eq.activeDriverModName, {}) as OtMutationDriverModifier | undefined;
                if (drv && !drv.IsNull() && (drv.boundSlotId !== sid || drv.boundVariantId !== eq.variantId)) {
                    drv.boundSlotId = sid;
                    drv.boundVariantId = eq.variantId;
                    drv.OnMutationEquipped?.(sid, uAb, eq.variantId);
                }
            }
            if (uAb.GetLevel() > 0 && liveName !== "kez_switch_weapons") {
                uAb.RefreshIntrinsicModifier();
                const intr = uAb.GetIntrinsicModifierName();
                if (intr !== undefined && intr !== "") unit.FindModifierByName(intr)?.ForceRefresh();
            }
        }

        for (const oldComp in prevCompMap) {
            if (prevCompMap[oldComp] !== true) continue;
            if (desiredCompMaxLv[oldComp] !== undefined || desiredSlotAb[oldComp] !== undefined) continue;
            prevCompMap[oldComp] = false;
            const cAb = unit.FindAbilityByName(oldComp);
            if (cAb !== undefined && !cAb.IsNull()) {
                this.purgeReplacedAbilityState(unit, cAb, oldComp);
                if (cAb.GetLevel() > 0 && cAb.NumModifiersUsingAbility() === 0) cAb.SetLevel(0);
                cAb.SetHidden(true);
                cAb.SetActivated(false);
                if (
                    !this.isHeroNativeBirthAbility(unit, oldComp) &&
                    !this.isAbilityEquipped(oldComp) &&
                    !this.isProtectedByKeepHiddenCompanions(oldComp)
                ) {
                    if (cAb.NumModifiersUsingAbility() === 0) {
                        unit.RemoveAbilityByHandle(cAb);
                    } else {
                        this.enqueueDeferredAbilityRemove(unit, cAb, now + 1.0);
                    }
                }
            }
        }

        const cloneHeroName = unit.GetUnitName();
        const cloneHeroLv = Math.max(1, unit.GetLevel());
        const cloneRankByHero = cloneHeroLv >= 11 ? 4 : cloneHeroLv >= 7 ? 3 : cloneHeroLv >= 4 ? 2 : 1;
        for (const compName in desiredCompMaxLv) {
            if (desiredSlotAb[compName] !== undefined) continue;
            const rawParentLv = desiredCompMaxLv[compName] ?? 0;
            const isHeroGrant = isHeroScepterOrShardGrant(cloneHeroName, compName);
            let compAb = unit.FindAbilityByName(compName);
            let wasFreshlyAdded = false;
            if ((compAb === undefined || compAb.IsNull()) && this.countLiveAbilityHandles(unit) < 30) {
                compAb = unit.AddAbility(compName);
                wasFreshlyAdded = compAb !== undefined && !compAb.IsNull();
            }
            if (compAb === undefined || compAb.IsNull()) continue;
            prevCompMap[compName] = true;
            const targetLv =
                isHeroGrant
                    ? (compAb.GetMaxLevel() > 1 ? Math.max(rawParentLv, cloneRankByHero) : 1)
                    : rawParentLv;
            if (targetLv <= 0 && (this.isHeroNativeBirthAbility(unit, compName) || isHeroGrant)) {
                continue;
            }
            this.syncSingleCompanionAbility(unit, compName, compAb, targetLv, wasFreshlyAdded);
            if (targetLv > 0 && PASSIVE_HIDDEN_SCEPTER_SHARD_GRANTS[compName] === true) {
                compAb.SetHidden(true);
                compAb.SetActivated(true);
            }
        }

        if (changed) invalidateAbilityCaches(unit);
        this.syncUnitCastingCore(unit);
        OverhaulHooks.syncUnitOverhauls?.(unit);
        unit.CalculateStatBonus(true);
    }

    /**
     * Mirrors Commander's live level, 9 OMG slots (`INNATE_0..2` + `Q/W/E/D/R/F`), linked
     * sub-abilities, and casting core onto any target `CDOTA_BaseNPC_Hero` (including `BADGUYS` Mirage Boss),
     * skipping recursive clone ults (`meepo_divided_we_stand`, `arc_warden_tempest_double`) and returning
     * the matching external drivers for the mirrored kit.
     */
    public MirrorCommanderKitOntoHero(
        targetHero: CDOTA_BaseNPC_Hero,
        stakeOverride?: MirageKitStakeOverride,
    ): MirageKitMirrorResult {
        const empty: MirageKitMirrorResult = { driverEntries: [] };
        const cmd = this.commander;
        if (
            targetHero === undefined ||
            targetHero.IsNull() ||
            cmd === undefined ||
            cmd.IsNull() ||
            targetHero === cmd
        ) {
            return empty;
        }

        const cmdLv = Math.max(1, Math.min(30, cmd.GetLevel()));
        for (let guard = 0; targetHero.GetLevel() < cmdLv && guard < 30; guard++) {
            targetHero.HeroLevelUp(false);
        }
        targetHero.SetAbilityPoints(0);
        this.refreshLiveSlotLevels(cmd);

        const disableRecursiveUlt = (abName: string): void => {
            const ab = targetHero.FindAbilityByName(abName);
            if (ab !== undefined && !ab.IsNull()) {
                if (ab.GetLevel() > 0) {
                    const intr = ab.GetIntrinsicModifierName();
                    ab.SetLevel(0);
                    if (intr !== undefined && intr !== "") targetHero.RemoveModifierByName(intr);
                }
                ab.SetHidden(true);
                ab.SetActivated(false);
            }
        };
        disableRecursiveUlt("arc_warden_tempest_double");
        disableRecursiveUlt("meepo_divided_we_stand");
        const isKezMirage = targetHero.GetUnitName() === "npc_dota_hero_kez";
        const kezMirageSai = isKezMirage && this.isKezSaiBirthKit();
        this.prepareFixedKitHeroPrepass(targetHero, kezMirageSai);
        this.sweepUnbakedInheritedAbilities(targetHero);
        this.alignSpawnedBirthBar(targetHero);

        const desiredSlotAb: Record<string, true | undefined> = {};
        const desiredCompMaxLv: Record<string, number | undefined> = {};
        const desiredDirectScepterShard: Record<string, true | undefined> = {};
        const driverEntries: MirageExternalDriverInput[] = [];

        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const sid = SLOT_ORDER[i];
            const s = this.slots[sid];
            if (!s.unlocked) continue;
            const eq = s.equipped;
            const liveName = eq.abilityName;
            if (
                liveName === "" ||
                liveName === "arc_warden_tempest_double" ||
                liveName === "meepo_divided_we_stand"
            ) {
                continue;
            }
            const baseName = eq.baseAbility !== "" ? eq.baseAbility : liveName;
            const isStake = stakeOverride !== undefined && stakeOverride.slotId === sid;
            const effVariant = MutCat.resolveMutationVariantById(isStake
                ? `${baseName}:${MutCat.formatMutatorCode(stakeOverride.mutatorIdx)}`
                : eq.variantId);

            let uAb = targetHero.FindAbilityByName(liveName);
            const wasAddedNow =
                (uAb === undefined || uAb.IsNull()) && this.countLiveAbilityHandles(targetHero) < 30;
            if (wasAddedNow) {
                uAb = targetHero.AddAbility(liveName);
            }
            if (uAb === undefined || uAb.IsNull()) continue;
            desiredSlotAb[liveName] = true;

            const spawned = GENERATED_HERO_BIRTH_ABILITY_META[eq.birthAbility]?.spawnName ?? eq.birthAbility;
            const replacedBirth = spawned !== liveName ? spawned : "";
            if (replacedBirth !== "") {
                this.deactivateReplacedBirthAbility(targetHero, replacedBirth);
            }

            if (s.category === "INNATE") {
                if (liveName === "kez_switch_weapons") {
                    uAb.SetHidden(true);
                    uAb.SetActivated(true);
                    if (uAb.GetLevel() < 1) uAb.SetLevel(1);
                } else {
                    const keepVisible = this.resolveSlotInnateKeepVisible(s);
                    if (keepVisible && eq.slotOrigin === "EXTRA") {
                        const targetBarIdx = s.barIndex >= 7 ? s.barIndex : 7;
                        if (wasAddedNow || uAb.IsHidden() || uAb.GetAbilityIndex() < 7) {
                            this.placeAbilityIntoBarIndex(targetHero, targetBarIdx, uAb, "", s);
                        }
                    } else {
                        uAb.SetHidden(!keepVisible);
                        uAb.SetActivated(true);
                    }
                    const wantInnateLv = computeDesiredAutoSlotLevel(s, cmdLv, Math.max(1, uAb.GetMaxLevel()));
                    if (uAb.GetLevel() !== wantInnateLv) {
                        uAb.SetLevel(wantInnateLv);
                    }
                }
            } else {
                const phName = resolveEmptyPlaceholderAtSlot(targetHero, s);
                const phAb = phName !== "" ? targetHero.FindAbilityByName(phName) : undefined;
                if (
                    wasAddedNow ||
                    uAb.IsHidden() ||
                    (s.barIndex >= 0 && targetHero.GetAbilityByIndex(s.barIndex) !== uAb)
                ) {
                    const phAtBar =
                        phAb !== undefined && !phAb.IsNull() && phAb.GetAbilityIndex() === s.barIndex ? phName : "";
                    const swapHint = replacedBirth !== "" ? replacedBirth : phAtBar;
                    this.placeAbilityIntoBarIndex(targetHero, s.barIndex, uAb, swapHint, s);
                }
                if (
                    phAb !== undefined &&
                    !phAb.IsNull() &&
                    (s.equipped.slotOrigin === "EXTRA" || uAb.GetAbilityIndex() === s.barIndex)
                ) {
                    targetHero.RemoveAbilityByHandle(phAb);
                }
                const maxLv = Math.max(1, uAb.GetMaxLevel());
                const wantLv = isAutoLeveledSlot(s)
                    ? computeDesiredAutoSlotLevel(s, cmdLv, maxLv)
                    : Math.min(maxLv, eq.currentLevel);
                if (uAb.GetLevel() !== wantLv) {
                    uAb.SetLevel(wantLv);
                }
            }

            const comps = this.resolveCompanionsForAbility(liveName);
            if (comps !== undefined) {
                const pLv = uAb.GetLevel();
                for (let c = 0; c < comps.length; c++) {
                    const compName = comps[c];
                    if ((desiredCompMaxLv[compName] ?? -1) < pLv) desiredCompMaxLv[compName] = pLv;
                }
            }

            if (effVariant !== undefined && uAb.GetLevel() > 0) {
                driverEntries.push({
                    ability: uAb,
                    mutatorIdx: effVariant.mutatorIdx,
                    slotId: sid,
                });
            }

            if (uAb.GetLevel() > 0 && liveName !== "kez_switch_weapons") {
                uAb.RefreshIntrinsicModifier();
                const intr = uAb.GetIntrinsicModifierName();
                if (intr !== undefined && intr !== "") targetHero.FindModifierByName(intr)?.ForceRefresh();
            }
        }

        if (isKezMirage) {
            this.clearUnusedKezAbilities(targetHero, kezMirageSai, true);
        }
        grantInnateZeroStatScepterAndShard(targetHero);
        this.collectScepterShardCompanionsForSlots(targetHero, desiredCompMaxLv, desiredDirectScepterShard);

        const mirageHeroName = targetHero.GetUnitName();
        const mirageRankByHero = cmdLv >= 11 ? 4 : cmdLv >= 7 ? 3 : cmdLv >= 4 ? 2 : 1;
        for (const compName in desiredCompMaxLv) {
            if (desiredSlotAb[compName] === true) continue;
            const rawParentLv = desiredCompMaxLv[compName] ?? 0;
            const isHeroGrant = isHeroScepterOrShardGrant(mirageHeroName, compName);
            let compAb = targetHero.FindAbilityByName(compName);
            let wasFresh = false;
            if ((compAb === undefined || compAb.IsNull()) && this.countLiveAbilityHandles(targetHero) < 30) {
                compAb = targetHero.AddAbility(compName);
                wasFresh = compAb !== undefined && !compAb.IsNull();
            }
            if (compAb === undefined || compAb.IsNull()) continue;
            const targetLv =
                isHeroGrant
                    ? (compAb.GetMaxLevel() > 1 ? Math.max(rawParentLv, mirageRankByHero) : 1)
                    : rawParentLv;
            this.syncSingleCompanionAbility(targetHero, compName, compAb, targetLv, wasFresh);
            if (targetLv > 0 && PASSIVE_HIDDEN_SCEPTER_SHARD_GRANTS[compName] === true) {
                compAb.SetHidden(true);
                compAb.SetActivated(true);
            }
        }

        this.mirrorCommanderTalentsAndAttributes(targetHero, cmd);
        this.activateUnlockedNativeScepterShardAbilities(targetHero);
        this.syncUnitCastingCore(targetHero);
        OverhaulHooks.syncUnitOverhauls?.(targetHero);
        targetHero.SetAbilityPoints(0);
        targetHero.CalculateStatBonus(true);

        return {
            driverEntries,
        };
    }

    private mirrorCommanderTalentsAndAttributes(targetHero: CDOTA_BaseNPC_Hero, cmd: CDOTA_BaseNPC_Hero): void {
        targetHero.SetAbilityPoints(99);
        const cmdAbCount = cmd.GetAbilityCount();
        for (let i = 0; i < cmdAbCount; i++) {
            const srcAb = cmd.GetAbilityByIndex(i);
            if (srcAb === undefined || srcAb.IsNull()) continue;
            const nm = srcAb.GetAbilityName();
            const isAttrOrTalent =
                nm === "special_bonus_attributes" ||
                nm === "attribute_bonus" ||
                nm.indexOf("special_bonus_") === 0 ||
                nm.indexOf("ad_special_bonus_") === 0 ||
                nm.indexOf("ot_talent_") === 0;
            if (!isAttrOrTalent) continue;
            const dstAb = targetHero.FindAbilityByName(nm);
            if (dstAb === undefined || dstAb.IsNull()) continue;
            const wantLv = Math.min(Math.max(1, dstAb.GetMaxLevel()), Math.max(0, srcAb.GetLevel()));
            if (wantLv > dstAb.GetLevel()) {
                while (dstAb.GetLevel() < wantLv) {
                    const prev = dstAb.GetLevel();
                    dstAb.UpgradeAbility(true);
                    if (dstAb.GetLevel() <= prev) {
                        dstAb.SetLevel(wantLv);
                        break;
                    }
                }
            } else if (dstAb.GetLevel() > wantLv) {
                dstAb.SetLevel(wantLv);
            }
            if (dstAb.GetLevel() > 0) {
                dstAb.RefreshIntrinsicModifier();
                const intr = dstAb.GetIntrinsicModifierName();
                if (intr !== undefined && intr !== "") {
                    targetHero.FindModifierByName(intr)?.ForceRefresh();
                }
            }
        }
        targetHero.SetAbilityPoints(0);
    }

    public StepDeferredAbilityGC(now?: number, ignoreReadyAt = false): void {
        if (this.deferredRemoveQueue.length === 0) return;
        const t = now ?? safeNow();
        let w = 0;
        const len = this.deferredRemoveQueue.length;
        for (let i = 0; i < len; i++) {
            const entry = this.deferredRemoveQueue[i];
            if (entry.hero === undefined || entry.hero.IsNull() || entry.ability === undefined || entry.ability.IsNull()) {
                continue;
            }
            let duplicate = false;
            for (let k = 0; k < w; k++) {
                if (this.deferredRemoveQueue[k].ability === entry.ability) {
                    duplicate = true;
                    break;
                }
            }
            if (duplicate) continue;

            const abName = entry.ability.GetAbilityName();
            if (this.isAbilityEquipped(abName) || this.isProtectedByKeepHiddenCompanions(abName)) continue;

            if (ignoreReadyAt || t >= entry.readyAt) {
                purgeOrphanedAbilityModifiers(entry.hero, entry.ability);
                if (entry.ability.NumModifiersUsingAbility() === 0) {
                    if (entry.ability.GetLevel() > 0) entry.ability.SetLevel(0);
                    const ownerHero = entry.hero;
                    ownerHero.RemoveAbilityByHandle(entry.ability);
                    if (abName === "monkey_king_wukongs_command") {
                        FurArmyGuard.scheduleOwnerFurArmyGC(ownerHero);
                    }
                    continue;
                }
            }
            this.deferredRemoveQueue[w] = entry;
            w += 1;
        }
        this.deferredRemoveQueue.length = w;
    }

    /** Stage a newly dealt native spell while the previous skill, mutation and points
     * are still intact. A failed engine operation retires only handles created here. */
    private stageLootPlacement(hero: CDOTA_BaseNPC_Hero, slot: InternalOmgSlot, donor: CDOTABaseAbility,
        previous: CDOTABaseAbility | undefined, trained: boolean, now: number): boolean {
        const name = donor.GetAbilityName();
        const staged: CDOTABaseAbility[] = [donor];
        const rollback = (): false => {
            for (let i = staged.length - 1; i >= 0; i--) {
                this.deactivateAndQueueGC(hero, staged[i], now);
            }
            this.StepDeferredAbilityGC(now);
            return false;
        };
        // A linked button must never take the final free passive index.
        const isEmptyExtraInnate = (!previous || previous.IsNull()) && slot.category === "INNATE";
        const isEmptyExtraTrainable = (!previous || previous.IsNull()) && slot.category !== "INNATE";
        if (isEmptyExtraInnate) {
            if (slot.equipped.slotOrigin !== "EXTRA" || slot.equipped.abilityName !== "") return rollback();
            if (donor.GetAbilityIndex() < 7) {
                const index = this.openExtraIndex(hero, slot);
                if (index < 7) return rollback();
                donor.SetAbilityIndex(index);
            }
            const idx = donor.GetAbilityIndex();
            if (idx < 7 || hero.GetAbilityByIndex(idx) !== donor) return rollback();
        } else if (isEmptyExtraTrainable) {
            if (slot.equipped.slotOrigin !== "EXTRA" || slot.equipped.abilityName !== "" || slot.barIndex < 0 || slot.barIndex >= 6) {
                return rollback();
            }
        }
        // Rank-zero parents reserve future upgrade grants. Their own linked
        // buttons are installed immediately even before the first skill point.
        const helpers = trained ? this.helperNames(name) : this.resolveCompanionsForAbility(name);
        if (helpers) for (const child of helpers) {
            const existing = hero.FindAbilityByName(child);
            if (existing && !existing.IsNull()) continue;
            const added = hero.AddAbility(child);
            if (!added || added.IsNull()) return rollback();
            added.SetHidden(true);
            added.SetActivated(false);
            staged.push(added);
        }
        if (previous && !previous.IsNull()) {
            const expected = previous.GetAbilityIndex();
            const oldName = previous.GetAbilityName();
            const activated = previous.IsActivated();
            const hidden = previous.IsHidden();
            const wasToggled = previous.GetToggleState();
            if (wasToggled) previous.ToggleAbility();
            hero.SwapAbilities(oldName, name, false, true);
            if (hero.GetAbilityByIndex(expected) !== donor || donor.GetAbilityIndex() !== expected) {
                if (previous.GetAbilityIndex() !== expected) hero.SwapAbilities(name, oldName, false, activated);
                previous.SetHidden(hidden);
                previous.SetActivated(activated);
                if (wasToggled && !previous.GetToggleState()) previous.ToggleAbility();
                return rollback();
            }
        } else if (isEmptyExtraTrainable) {
            const wantIdx = slot.barIndex;
            const phName = resolveEmptyPlaceholderAtSlot(hero, slot);
            const phAb = phName !== "" ? hero.FindAbilityByName(phName) : undefined;
            if (donor.GetAbilityIndex() !== wantIdx) {
                if (phAb !== undefined && !phAb.IsNull() && phAb.GetAbilityIndex() === wantIdx) {
                    hero.SwapAbilities(phName, name, false, true);
                } else {
                    const occ = hero.GetAbilityByIndex(wantIdx);
                    if (occ === undefined || occ.IsNull()) {
                        donor.SetAbilityIndex(wantIdx);
                    } else if (this.isReplaceableHiddenBarOccupant(hero, occ, donor)) {
                        const occName = occ.GetAbilityName();
                        hero.SwapAbilities(occName, name, false, true);
                        this.restorePassiveInnateAfterSwap(hero, occ, occName);
                    }
                }
            }
            if (hero.GetAbilityByIndex(wantIdx) !== donor || donor.GetAbilityIndex() !== wantIdx) {
                if (phAb !== undefined && !phAb.IsNull() && phAb.GetAbilityIndex() !== wantIdx) {
                    hero.SwapAbilities(name, phName, false, true);
                    phAb.SetHidden(false);
                    phAb.SetActivated(false);
                }
                return rollback();
            }
            if (phAb !== undefined && !phAb.IsNull()) {
                hero.RemoveAbilityByHandle(phAb);
            }
        }
        this.finalizePlacedBarAbility(hero, donor, slot);
        return true;
    }

    private openExtraIndex(hero: CDOTA_BaseNPC_Hero, slot: InternalOmgSlot): number {
        for (let i = 7; i < 31; i++) {
            const ab = hero.GetAbilityByIndex(i);
            if ((!ab || ab.IsNull()) && !this.isBarIndexReservedByOtherSlot(i, slot)) return i;
        }
        return -1;
    }

    /** The caller preloads a dealt hand before equipping. All handle
     * allocation and validation finish before detaching the old mutation.
     * Nothing can subsequently land on a different hero or a later round. */
    private equipResolvedSpecIntoSlot(
        hero: CDOTA_BaseNPC_Hero,
        slot: InternalOmgSlot,
        spec: OmgAbilitySpec,
        variant: OmgMutationVariantSpec | undefined,
        minInitialLevel = 0,
        draft = false,
    ): { ok: boolean; runtimeAbilityName: string; reason?: string } {
        const eq = slot.equipped;
        const oldName = eq.abilityName;
        const runtimeAbilityName = resolveRuntimeAbilityName(spec.abilityName, hero);
        const oldAb = oldName !== "" ? hero.FindAbilityByName(oldName) : undefined;
        if (draft && (runtimeAbilityName !== spec.abilityName ||
            (oldName !== "" && (!oldAb || oldAb.IsNull())) || runtimeAbilityName === oldName)) {
            return { ok: false, runtimeAbilityName: "", reason: "Ability slots changed. Pick again." };
        }
        if (runtimeAbilityName === oldName) {
            if (!oldAb || oldAb.IsNull()) {
                return { ok: false, runtimeAbilityName: "", reason: "Ability is not ready yet." };
            }
            const prevVariant = eq.variantId !== "" ? MutCat.getMutationVariantById(eq.variantId) : undefined;
            this.detachSlotDriverModifier(hero, slot);
            setEquippedSkill(eq, spec, runtimeAbilityName, variant);
            if (!this.attachSlotDriverModifier(hero, slot, variant, oldAb)) {
                setEquippedSkill(eq, spec, runtimeAbilityName, prevVariant);
                this.attachSlotDriverModifier(hero, slot, prevVariant, oldAb);
                this.refreshLiveIntrinsicAfterMutUpdate(hero, oldAb, slot);
                return { ok: false, runtimeAbilityName: "", reason: "Mutation failed to apply. Try again." };
            }
            this.refreshLiveIntrinsicAfterMutUpdate(hero, oldAb, slot);
            return { ok: true, runtimeAbilityName };
        }

        if (eq.baseAbility !== spec.abilityName && this.precacheQueue && !this.precacheQueue.IsAbilityReady(spec.abilityName, spec.heroNpc)) {
            this.precacheQueue.EnqueueAbilityPriority(spec.abilityName, spec.heroNpc);
            return { ok: false, runtimeAbilityName: "", reason: "Loading ability..." };
        }
        if (eq.baseAbility !== spec.abilityName) {
            if (this.GetCommanderExcludedCrossAbilities([spec])[spec.abilityName]) {
                return { ok: false, runtimeAbilityName: "", reason: "Duplicate ability, conflicting skill or no free slot." };
            }
        } else if (!this.hasSpaceForAbility(this.readAbilityCapacity(hero), runtimeAbilityName)) {
            return { ok: false, runtimeAbilityName: "", reason: "Slots full. Wait for active effects to end." };
        }
        let rawNewAb = hero.FindAbilityByName(runtimeAbilityName);
        if (draft && rawNewAb && !rawNewAb.IsNull()) return { ok: false, runtimeAbilityName: "", reason: "You already have this ability." };
        const addedNewAb = !rawNewAb || rawNewAb.IsNull();
        const prevNewLv = !addedNewAb && rawNewAb ? rawNewAb.GetLevel() : 0;
        const prevNewHidden = !addedNewAb && rawNewAb ? rawNewAb.IsHidden() : true;
        const prevNewActivated = !addedNewAb && rawNewAb ? rawNewAb.IsActivated() : false;
        if (addedNewAb) rawNewAb = hero.AddAbility(runtimeAbilityName);
        if (!rawNewAb || rawNewAb.IsNull()) {
            return { ok: false, runtimeAbilityName: "", reason: "Could not equip ability. Try again." };
        }
        const newAb: CDOTABaseAbility = rawNewAb;

        const now = safeNow();
        const oldLv = oldAb && !oldAb.IsNull() ? oldAb.GetLevel() : 0;
        const maxLv = Math.max(1, newAb.GetMaxLevel());
        const level = hero.GetLevel();
        const isAuto = isAutoLeveledSlot(slot);
        let targetLevel: number;
        if (isAuto) {
            targetLevel = computeDesiredAutoSlotLevel(slot, level, maxLv);
        } else {
            const legal = slot.category === "BASIC" ? Math.ceil(level / 2)
                : OverhaulHooks.isLevelOneUltAbility?.(runtimeAbilityName)
                  ? level >= 16 ? maxLv : level >= 11 ? 3 : level >= 6 ? 2 : 1
                  : level >= 18 ? maxLv : level >= 12 ? 2 : level >= 6 ? 1 : 0;
            targetLevel = Math.min(maxLv, Math.max(minInitialLevel, Math.min(oldLv, legal)));
        }

        const occPhName =
            oldName === "" && slot.category !== "INNATE"
                ? resolveEmptyPlaceholderAtSlot(hero, slot)
                : "";
        const snap = {
            eq: { ...eq } as OmgEquippedSkillState,
            barIndex: slot.barIndex,
            variant: eq.variantId !== "" ? MutCat.getMutationVariantById(eq.variantId) : undefined,
            oldIdx: oldAb && !oldAb.IsNull() ? oldAb.GetAbilityIndex() : -1,
            oldHidden: oldAb && !oldAb.IsNull() ? oldAb.IsHidden() : true,
            oldActivated: oldAb && !oldAb.IsNull() ? oldAb.IsActivated() : false,
            oldToggled: oldAb && !oldAb.IsNull() ? oldAb.GetToggleState() : false,
            phName: occPhName,
            addedNewAb,
            prevNewLv,
            prevNewHidden,
            prevNewActivated,
            driverDetached: false,
            compList: this.helperNames(runtimeAbilityName),
            compCounts: {} as Record<string, number>,
            compPresent: {} as Record<string, true | undefined>,
        };
        for (let i = 0; i < snap.compList.length; i++) {
            const cname = snap.compList[i];
            snap.compCounts[cname] = this.companionRefCounts[cname] ?? 0;
            const existingComp = hero.FindAbilityByName(cname);
            if (existingComp !== undefined && !existingComp.IsNull()) {
                snap.compPresent[cname] = true;
            }
        }

        if (draft && !this.stageLootPlacement(hero, slot, newAb, oldAb, slot.category === "INNATE" || targetLevel > 0, now)) {
            return { ok: false, runtimeAbilityName: "", reason: "Could not equip the full ability set. Pick again." };
        }

        const rollbackEquip = (reason: string): { ok: false; runtimeAbilityName: string; reason: string } => {
            if (snap.driverDetached) {
                this.detachSlotDriverModifier(hero, slot);
            }
            const pe = snap.eq;
            eq.abilityName = pe.abilityName;
            eq.abilityTier = pe.abilityTier;
            eq.currentLevel = pe.currentLevel;
            eq.maxLevel = pe.maxLevel;
            eq.slotOrigin = pe.slotOrigin;
            eq.birthAbility = pe.birthAbility;
            eq.baseAbility = pe.baseAbility;
            eq.variantId = pe.variantId;
            eq.mutatorId = pe.mutatorId;
            eq.activeDriverModName = pe.activeDriverModName;
            slot.barIndex = snap.barIndex;

            for (let i = 0; i < snap.compList.length; i++) {
                const cname = snap.compList[i];
                const prevCnt = snap.compCounts[cname] ?? 0;
                if ((this.companionRefCounts[cname] ?? 0) > prevCnt) {
                    this.companionRefCounts[cname] = prevCnt;
                }
                if (
                    prevCnt === 0 &&
                    snap.compPresent[cname] !== true &&
                    !this.isAbilityEquipped(cname) &&
                    !this.isProtectedByKeepHiddenCompanions(cname)
                ) {
                    this.deactivateAndQueueGC(hero, hero.FindAbilityByName(cname), now);
                }
            }

            if (oldAb && !oldAb.IsNull() && snap.oldIdx >= 0) {
                if (oldAb.GetAbilityIndex() !== snap.oldIdx) {
                    if (!newAb.IsNull() && newAb.GetAbilityIndex() === snap.oldIdx) {
                        hero.SwapAbilities(runtimeAbilityName, oldName, false, snap.oldActivated);
                    } else {
                        const occ = hero.GetAbilityByIndex(snap.oldIdx);
                        if (!occ || occ.IsNull()) {
                            oldAb.SetAbilityIndex(snap.oldIdx);
                        } else if (occ !== oldAb) {
                            hero.SwapAbilities(occ.GetAbilityName(), oldName, !occ.IsHidden(), snap.oldActivated);
                        }
                    }
                }
                oldAb.SetHidden(snap.oldHidden);
                oldAb.SetActivated(snap.oldActivated);
                if (snap.oldToggled && !oldAb.GetToggleState()) oldAb.ToggleAbility();
            }

            if (snap.addedNewAb) {
                if (!newAb.IsNull()) this.deactivateAndQueueGC(hero, newAb, now);
            } else if (!newAb.IsNull()) {
                if (newAb.GetLevel() !== snap.prevNewLv) newAb.SetLevel(snap.prevNewLv);
                newAb.SetHidden(snap.prevNewHidden);
                newAb.SetActivated(snap.prevNewActivated);
            }
            this.StepDeferredAbilityGC(now);
            if (snap.phName !== "") {
                this.ensureEmptyExtraPlaceholders(hero);
            }
            if (snap.driverDetached && oldAb && !oldAb.IsNull()) {
                this.attachSlotDriverModifier(hero, slot, snap.variant, oldAb);
                this.refreshLiveIntrinsicAfterMutUpdate(hero, oldAb, slot);
            }
            invalidateAbilityCaches(hero);
            return { ok: false, runtimeAbilityName: "", reason };
        };

        let placedOk = true;
        if (!draft) {
            if (oldAb !== undefined && !oldAb.IsNull() && oldAb.GetToggleState()) {
                oldAb.ToggleAbility();
            }
            if (slot.category === "INNATE") {
                if (eq.slotOrigin === "EXTRA") {
                    this.placeAbilityIntoBarIndex(hero, Math.max(7, slot.barIndex), newAb, oldName, slot);
                    const placedIdx = newAb.GetAbilityIndex();
                    placedOk = placedIdx >= 7 && slot.barIndex === placedIdx && hero.GetAbilityByIndex(placedIdx) === newAb;
                } else {
                    const rtMeta = GENERATED_HERO_BIRTH_ABILITY_META[runtimeAbilityName];
                    const keepVis = rtMeta !== undefined
                        ? rtMeta.isActiveInnate === true
                        : resolveBaseAbilitySpec(spec.abilityName, "INNATE").isActiveInnate === true;
                    newAb.SetHidden(!keepVis);
                    newAb.SetActivated(true);
                }
            } else {
                const wantBarIdx = slot.barIndex;
                this.placeAbilityIntoBarIndex(hero, wantBarIdx, newAb, oldName !== "" ? oldName : snap.phName, slot);
                const placedIdx = newAb.GetAbilityIndex();
                placedOk = placedIdx >= 0 &&
                    (wantBarIdx < 0 || placedIdx === wantBarIdx) &&
                    slot.barIndex === placedIdx &&
                    hero.GetAbilityByIndex(placedIdx) === newAb;
            }
        }
        if (!placedOk || newAb.IsNull() || hero.FindAbilityByName(runtimeAbilityName) !== newAb) {
            return rollbackEquip("Could not equip ability. Try again.");
        }

        const compOk = this.acquireCompanions(hero, runtimeAbilityName, targetLevel);
        if (!compOk || newAb.IsNull() || hero.FindAbilityByName(runtimeAbilityName) !== newAb) {
            return rollbackEquip("Could not equip ability. Try again.");
        }

        if (newAb.GetLevel() !== targetLevel) newAb.SetLevel(targetLevel);
        this.detachSlotDriverModifier(hero, slot);
        snap.driverDetached = true;
        const drvOk = this.attachSlotDriverModifier(hero, slot, variant, newAb);
        if (!drvOk || newAb.IsNull() || hero.FindAbilityByName(runtimeAbilityName) !== newAb) {
            return rollbackEquip(!drvOk ? "Mutation failed to apply. Try again." : "Could not equip ability. Try again.");
        }

        // All placement, companion, and driver checks succeeded — commit slot state and retire oldAb.
        const attachedDrvName = eq.activeDriverModName;
        setEquippedSkill(eq, spec, runtimeAbilityName, variant);
        eq.activeDriverModName = attachedDrvName;
        eq.maxLevel = maxLv;
        eq.currentLevel = targetLevel;
        if (slot.category !== "INNATE") {
            if (!draft && snap.phName !== "") {
                const phAb = hero.FindAbilityByName(snap.phName);
                if (phAb !== undefined && !phAb.IsNull()) hero.RemoveAbilityByHandle(phAb);
            }
            if (!isAuto) {
                if (oldLv > eq.currentLevel) hero.SetAbilityPoints(hero.GetAbilityPoints() + oldLv - eq.currentLevel);
                if (hero === this.commander) {
                    const maxUnspent = Math.max(
                        0,
                        this.expectedTotalSpForLevel(hero, level) - this.computeSpentSpOnCommander(hero),
                    );
                    if (hero.GetAbilityPoints() > maxUnspent) {
                        hero.SetAbilityPoints(maxUnspent);
                        this.SyncSpBaselineFromHero(hero);
                    } else if (this.lastSpSyncedHeroLv === level) {
                        this.SyncSpBaselineFromHero(hero);
                    }
                }
            }
            if (eq.currentLevel > 0 && (getSafeBehaviorBits(newAb) & AbilityBehavior.AUTOCAST) !== 0) {
                if (!newAb.GetAutoCastState()) newAb.ToggleAutoCast();
                if (newAb.GetAutoCastState()) this.autoCastSeededAbilities[runtimeAbilityName] = true;
            }
        }

        if (oldName !== "") {
            this.purgeReplacedAbilityState(hero, oldAb, oldName);
            purgeCommanderSummons(hero, oldName);
            this.releaseCompanions(hero, oldName, now);
            this.deactivateAndQueueGC(hero, oldAb, now + (oldName === "monkey_king_wukongs_command" ? 0.03 : 1.0));
        }
        this.autoLevelSlots(hero);
        this.syncEquippedCompanions(hero);
        invalidateAbilityCaches(hero);
        this.refreshLiveIntrinsicAfterMutUpdate(hero, newAb, slot);
        return { ok: true, runtimeAbilityName };
    }

    private hasActiveTwoStageSwapOnSlot(hero: CDOTA_BaseNPC_Hero, slot: InternalOmgSlot): boolean {
        if (slot.category === "INNATE" || slot.barIndex < 0) return false;
        const eq = slot.equipped;
        const liveName = eq.abilityName;
        if (liveName === "") return false;
        const mainAb = hero.FindAbilityByName(liveName);
        if (mainAb === undefined || mainAb.IsNull() || !mainAb.IsHidden()) return false;
        const occAtBar = hero.GetAbilityByIndex(slot.barIndex);
        if (occAtBar !== undefined && !occAtBar.IsNull() && occAtBar.GetAbilityName() !== liveName) {
            return true;
        }
        const comps = this.resolveCompanionsForAbility(liveName);
        if (comps !== undefined) {
            for (let i = 0; i < comps.length; i++) {
                const cAb = hero.FindAbilityByName(comps[i]);
                if (
                    cAb !== undefined &&
                    !cAb.IsNull() &&
                    !cAb.IsHidden() &&
                    (getSafeBehaviorBits(cAb) & AbilityBehavior.HIDDEN) !== 0
                ) {
                    return true;
                }
            }
        }
        return false;
    }

    public IsLootDestinationReady(slotId: OmgSlotId): boolean {
        const hero = this.commander;
        const slot = this.slots[slotId];
        if (!hero || hero.IsNull() || !slot?.unlocked || slot.slotId === "INNATE_0" ||
            slot.equipped.slotOrigin === "EMPTY") return false;
        const name = slot.equipped.abilityName;
        if (name === "") {
            if (slot.equipped.slotOrigin !== "EXTRA") return false;
            if (slot.category === "INNATE") return this.openExtraIndex(hero, slot) >= 7;
            if (slot.barIndex < 0 || slot.barIndex >= 6) return false;
            const occ = hero.GetAbilityByIndex(slot.barIndex);
            if (occ === undefined || occ.IsNull()) return true;
            const occName = occ.GetAbilityName();
            return isOmgEmptyPlaceholderName(occName) || isPlaceholderEmptyOrHiddenAbility(occName);
        }
        const live = hero.FindAbilityByName(name);
        if (!live || live.IsNull() || live.GetAbilityIndex() !== slot.barIndex ||
            hero.GetAbilityByIndex(slot.barIndex) !== live) return false;
        if (slot.category === "INNATE" && slot.equipped.slotOrigin === "EXTRA") return slot.barIndex >= 7;
        return !this.hasActiveTwoStageSwapOnSlot(hero, slot);
    }

    /** A cold donor can complete after a rebind or change to a prerequisite.
     * Sample just the eight equipped handles on selection and callback. */
    public LootDestinationKey(slotId: OmgSlotId, hero: CDOTA_BaseNPC_Hero): string {
        if (hero !== this.commander || !this.IsLootDestinationReady(slotId)) return "";
        const parts = [slotId, tostring(hero.GetLevel()), this.signatureSlotId];
        for (const id of SLOT_ORDER) {
            const slot = this.slots[id];
            const eq = slot.equipped;
            const ab = eq.abilityName !== "" ? hero.FindAbilityByName(eq.abilityName) : undefined;
            const live = ab && !ab.IsNull() ? ab : undefined;
            parts.push(`${eq.abilityName}:${live?.entindex() ?? -1}:${live?.GetLevel() ?? 0}:${eq.variantId}:${slot.barIndex}`);
        }
        return parts.join("|");
    }

    /** The caller owns round eligibility and the dealt cards. Commit a pick
     * only after its handle is live, so a failed load never consumes a draft. */
    public EquipAbilityLoot(
        slotId: string,
        baseAbilityName: string,
    ): { ok: boolean; abilityName: string; reason?: string } {
        const hero = this.commander;
        const slot = (this.slots as Record<string, InternalOmgSlot | undefined>)[slotId];
        const spec = OmgCat.OMG_ABILITY_MAP[baseAbilityName];
        if (!IsServer() || !hero || hero.IsNull() || !hero.IsAlive()) {
            return { ok: false, abilityName: "", reason: "Commander is not ready yet." };
        }
        if (!slot?.unlocked || slot.slotId === "INNATE_0" || slot.equipped.slotOrigin === "EMPTY" ||
            !isEligibleAbilityLootSpec(spec) ||
            (slot.category === "INNATE" ? !isEligibleLootPassiveSpec(spec) : slot.category !== spec.category)) {
            return { ok: false, abilityName: "", reason: "This ability does not fit that slot." };
        }
        if (!this.IsLootDestinationReady(slot.slotId)) {
            return { ok: false, abilityName: "", reason: "Finish the recast or free up an ability slot." };
        }
        this.StepDeferredAbilityGC(safeNow(), true);
        this.refreshLiveSlotLevels(hero);
        const result = this.equipResolvedSpecIntoSlot(hero, slot, spec, undefined, 0, true);
        if (!result.ok) return { ok: false, abilityName: "", reason: result.reason };
        this.lastBazaarUndo = undefined;
        return { ok: true, abilityName: result.runtimeAbilityName };
    }

    /** One engine census per deal. The same exclusions and capacity budget
     * are checked again synchronously when committing a selected card. */
    public GetCommanderExcludedCrossAbilities(candidates: readonly OmgAbilitySpec[]): Record<string, true | undefined> {
        this.StepDeferredAbilityGC(safeNow(), false);
        const out: Record<string, true | undefined> = {};
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const eq = this.slots[SLOT_ORDER[i]].equipped;
            const markWithNorm = (abName: string): void => {
                if (abName === "") return;
                out[abName] = true;
                const rt = OVERHAUL_TARGET_TO_RUNTIME_AB_GEN[abName];
                if (rt !== undefined && rt !== "") out[rt] = true;
                if (OverhaulHooks.resolveBaseAbility !== undefined) {
                    const base = OverhaulHooks.resolveBaseAbility(abName);
                    if (base !== "") out[base] = true;
                }
            };
            markWithNorm(eq.birthAbility);
            markWithNorm(eq.baseAbility);
            markWithNorm(eq.abilityName);
        }
        for (const comp in this.companionRefCounts) {
            if ((this.companionRefCounts[comp] ?? 0) > 0) out[comp] = true;
        }
        for (const sc in this.scepterShardGrantedCompanions) {
            if (this.scepterShardGrantedCompanions[sc] === true) out[sc] = true;
        }
        let capacity: AbilityCapacity | undefined;
        const cmd = this.commander;
        if (cmd !== undefined && !cmd.IsNull()) {
            const heroName = cmd.GetUnitName();
            const subs = OmgCat.HERO_NATIVE_SUB_ABILITIES[heroName];
            if (subs !== undefined) {
                for (let i = 0; i < subs.length; i++) out[subs[i]] = true;
            }
            const grants = getHeroScepterShardGrants(heroName);
            if (grants !== undefined) {
                const markGrant = (list: readonly string[] | undefined): void => {
                    if (list === undefined) return;
                    for (let i = 0; i < list.length; i++) {
                        const gAb = list[i];
                        if (gAb === "" || CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES[gAb] === true) continue;
                        out[gAb] = true;
                        const baseAb =
                            OverhaulHooks.resolveBaseAbility !== undefined
                                ? OverhaulHooks.resolveBaseAbility(gAb)
                                : gAb;
                        if (baseAb !== "") out[baseAb] = true;
                    }
                };
                markGrant(grants.scepter);
                markGrant(grants.shard);
            }
            const ov = OmgCat.HERO_BIRTH_NORMALIZATION_OVERRIDES[heroName];
            if (ov !== undefined) {
                if (ov.innate0) out[ov.innate0] = true;
                if (ov.basic0) out[ov.basic0] = true;
                if (ov.basic1) out[ov.basic1] = true;
                if (ov.basic2) out[ov.basic2] = true;
                if (ov.ult0) out[ov.ult0] = true;
            }
            capacity = this.readAbilityCapacity(cmd, out);
        }
        for (const primary in OmgCat.HERO_TWIN_FAMILY_ABILITIES) {
            const sibs = OmgCat.HERO_TWIN_FAMILY_ABILITIES[primary];
            if (sibs === undefined) continue;
            let hit = out[primary] === true;
            if (!hit) {
                for (let i = 0; i < sibs.length; i++) {
                    if (out[sibs[i]] === true) {
                        hit = true;
                        break;
                    }
                }
            }
            if (hit) {
                out[primary] = true;
                for (let i = 0; i < sibs.length; i++) out[sibs[i]] = true;
            }
        }
        if (capacity) {
            for (const spec of candidates) {
                if (out[spec.abilityName]) continue;
                const name = OVERHAUL_TARGET_TO_RUNTIME_AB_GEN[spec.abilityName] ?? spec.abilityName;
                if (out[name] || !this.hasSpaceForAbility(capacity, name)) out[spec.abilityName] = true;
            }
        }
        return out;
    }

    public GetCommanderBazaarSlotStates(): CommanderBazaarSlotView[] {
        const out: CommanderBazaarSlotView[] = [];
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const s = this.slots[SLOT_ORDER[i]];
            const eq = s.equipped;
            out.push({
                slotId: s.slotId,
                category: s.category,
                hotkey: s.hotkey,
                unlocked: s.unlocked,
                abilityName: eq.abilityName,
                baseAbility: eq.baseAbility,
                birthAbility: eq.birthAbility,
                abilityTier: eq.abilityTier,
                currentLevel: eq.currentLevel,
                mutatorId: eq.mutatorId,
                variantId: eq.variantId,
                slotOrigin: eq.slotOrigin,
            });
        }
        return out;
    }

    private captureSlotUndoSnapshot(
        slot: InternalOmgSlot,
        offer: OtTimewarpMutOfferPayload,
        txMeta?: BazaarUndoTxMeta,
    ): LastBazaarPurchaseSnapshot {
        const eq = slot.equipped;
        const scoreCost = Math.max(0, Math.floor(txMeta?.scoreCost ?? offer.score_cost ?? 0));
        const boughtTitle =
            txMeta?.boughtTitle !== undefined && txMeta.boughtTitle !== ""
                ? txMeta.boughtTitle
                : offer.name !== ""
                  ? offer.name
                  : offer.ability_name;
        return {
            slotId: slot.slotId,
            baseAbility: eq.baseAbility,
            variantId: eq.variantId,
            scoreCost,
            cellIndex: txMeta?.cellIndex ?? offer.cell_index ?? -1,
            gridRollGen: txMeta?.gridRollGen ?? -1,
            boughtTitle,
        };
    }

    public GetLastBazaarUndoMeta(): { canUndo: boolean; label: string; slotId: OmgSlotId } | undefined {
        const u = this.lastBazaarUndo;
        if (u === undefined) return undefined;
        const refund = u.scoreCost > 0 ? ` · Refund ${u.scoreCost} Score` : "";
        return { canUndo: true, label: `Undo [${this.slots[u.slotId].hotkey}] ${u.boughtTitle}${refund}`, slotId: u.slotId };
    }

    public ClearLastBazaarUndo(): void {
        this.lastBazaarUndo = undefined;
    }

    public RevertLastBazaarCommanderOffer(hero: CDOTA_BaseNPC_Hero | undefined): {
        ok: boolean;
        reason?: string;
        scoreCost?: number;
        cellIndex?: number;
        gridRollGen?: number;
        revertedSlotId?: OmgSlotId;
    } {
        const targetHero = hero !== undefined && !hero.IsNull() ? hero : this.commander;
        if (targetHero === undefined || targetHero.IsNull()) {
            return { ok: false, reason: "Commander is not ready yet." };
        }
        const snap = this.lastBazaarUndo;
        if (snap === undefined) {
            return { ok: false, reason: "No mutation to undo." };
        }
        const slot = (this.slots as Record<string, InternalOmgSlot | undefined>)[snap.slotId];
        if (slot === undefined || !slot.unlocked) {
            this.lastBazaarUndo = undefined;
            return { ok: false, reason: "Cannot undo purchases in this slot." };
        }
        if (this.hasActiveTwoStageSwapOnSlot(targetHero, slot)) {
            return { ok: false, reason: "Wait for the recast window to close before undoing." };
        }

        this.StepDeferredAbilityGC(safeNow(), true);
        this.refreshLiveSlotLevels(targetHero);

        // Undo is strictly mutation-only. Never restore a displaced spell or
        // change its current rank, signature, cooldown or slot provenance.
        if (slot.equipped.baseAbility !== snap.baseAbility) {
            this.lastBazaarUndo = undefined;
            return { ok: false, reason: "Replacing the ability prevents undo." };
        }
        const spec = resolveBaseAbilitySpec(snap.baseAbility, slot.category);
        const variant = MutCat.resolveMutationVariantById(snap.variantId);
        if (snap.variantId !== "" && !variant) {
            this.lastBazaarUndo = undefined;
            return { ok: false, reason: "The previous mutation is unavailable." };
        }
        const restored = this.equipResolvedSpecIntoSlot(targetHero, slot, spec, variant);
        if (!restored.ok) return { ok: false, reason: restored.reason ?? "Undo failed. Try again." };

        this.lastBazaarUndo = undefined;
        return {
            ok: true,
            scoreCost: snap.scoreCost,
            cellIndex: snap.cellIndex,
            gridRollGen: snap.gridRollGen,
            revertedSlotId: snap.slotId,
        };
    }

    public ApplyBazaarCommanderOffer(
        hero: CDOTA_BaseNPC_Hero | undefined,
        offer: OtTimewarpMutOfferPayload,
        txMeta?: BazaarUndoTxMeta,
    ): { ok: boolean; abilityName: string; reason?: string } {
        const targetHero = hero !== undefined && !hero.IsNull() ? hero : this.commander;
        if (targetHero === undefined || targetHero.IsNull()) {
            return { ok: false, abilityName: "", reason: "Commander is not ready yet." };
        }
        const slot = this.slots[offer.target_slot_id];
        if (targetHero !== this.commander || offer.offer_kind !== "mutation" || !slot?.unlocked ||
            slot.equipped.baseAbility === "" ||
            slot.equipped.baseAbility !== offer.ability_name) {
            return { ok: false, abilityName: "", reason: "Ability changed. Refresh the Bazaar." };
        }
        if (this.hasActiveTwoStageSwapOnSlot(targetHero, slot)) {
            return { ok: false, abilityName: "", reason: "Wait for the recast window to close before changing mutations." };
        }
        const variant = MutCat.resolveMutationVariantById(offer.variant_id);
        if (!variant || variant.baseAbilityName !== offer.ability_name || variant.variantId !== offer.variant_id ||
            variant.mutatorId !== offer.mutator_id || !MutCat.isMutatorAllowedInPool(variant.mutatorIdx, "COMMANDER")) {
            return { ok: false, abilityName: "", reason: "Mutation unavailable." };
        }
        if (slot.equipped.variantId === variant.variantId) {
            return { ok: false, abilityName: "", reason: "Mutation already equipped." };
        }
        this.StepDeferredAbilityGC(safeNow(), true);
        this.refreshLiveSlotLevels(targetHero);
        const snap = this.captureSlotUndoSnapshot(slot, offer, txMeta);
        const spec = resolveBaseAbilitySpec(variant.baseAbilityName, slot.category);
        const installed = this.equipResolvedSpecIntoSlot(targetHero, slot, spec, variant);
        if (!installed.ok) return { ok: false, abilityName: "", reason: installed.reason };
        this.lastBazaarUndo = snap;
        return { ok: true, abilityName: installed.runtimeAbilityName };
    }

    public ReorderBasicSlots(slotIdA: string, slotIdB: string, allowEmptyActiveSwap = false): { ok: boolean; reason?: string } {
        if (this.commander === undefined || this.commander.IsNull()) return { ok: false, reason: "Commander is not ready yet." };
        if (slotIdA === slotIdB) return { ok: false, reason: "Pick another slot." };
        const slotMap = this.slots as Record<string, InternalOmgSlot | undefined>;
        const slotA = slotMap[slotIdA];
        const slotB = slotMap[slotIdB];
        if (slotA === undefined || slotB === undefined) return { ok: false, reason: "Ability slot unavailable." };
        if (slotA.slotId === "INNATE_0" || slotB.slotId === "INNATE_0") {
            return { ok: false, reason: "The innate slot is fixed." };
        }
        if (slotA.category !== slotB.category) {
            return { ok: false, reason: "Swap within basics (Q/W/E/D), ultimates (R/F) or passives." };
        }
        if (!slotA.unlocked || !slotB.unlocked) return { ok: false, reason: "Slot still locked." };
        if (slotA.equipped.slotOrigin === "EMPTY" || slotB.equipped.slotOrigin === "EMPTY") {
            return { ok: false, reason: "Ability slot unavailable." };
        }
        const hero = this.commander;
        if (this.hasActiveTwoStageSwapOnSlot(hero, slotA) || this.hasActiveTwoStageSwapOnSlot(hero, slotB)) {
            return { ok: false, reason: "Wait for the recast window to close before swapping." };
        }
        this.refreshLiveSlotLevels(hero);

        const nameA = slotA.equipped.abilityName;
        const nameB = slotB.equipped.abilityName;
        if (nameA === nameB) return { ok: false, reason: "Both slots have the same ability." };
        const abA = nameA !== "" ? hero.FindAbilityByName(nameA) : undefined;
        const abB = nameB !== "" ? hero.FindAbilityByName(nameB) : undefined;
        if ((nameA !== "" && (!abA || abA.IsNull())) || (nameB !== "" && (!abB || abB.IsNull()))) {
            return { ok: false, reason: "Ability is not ready. Try again soon." };
        }
        const bothInnate = slotA.category === "INNATE";
        if (abA && abB) {
            hero.SwapAbilities(nameA, nameB, true, true);
            abA.SetHidden(false);
            abA.SetActivated(true);
            abB.SetHidden(false);
            abB.SetActivated(true);
        } else if (bothInnate) {
            // Moving one extra passive to an empty socket changes no handles.
            [slotA.barIndex, slotB.barIndex] = [slotB.barIndex, slotA.barIndex];
        } else if (allowEmptyActiveSwap && (abA || abB)) {
            const emptySlot = abA ? slotB : slotA;
            const filledAb = (abA ?? abB)!;
            const filledName = abA ? nameA : nameB;
            const occ = emptySlot.barIndex >= 0 ? hero.GetAbilityByIndex(emptySlot.barIndex) : undefined;
            if (occ && !occ.IsNull() && occ !== filledAb && !this.isAbilityEquipped(occ.GetAbilityName())) {
                const occName = occ.GetAbilityName();
                const keepOccVisible = isOmgEmptyPlaceholderName(occName);
                hero.SwapAbilities(occName, filledName, keepOccVisible, true);
                occ.SetHidden(!keepOccVisible);
                occ.SetActivated(false);
            } else if (emptySlot.barIndex >= 0) {
                filledAb.SetAbilityIndex(emptySlot.barIndex);
            }
            filledAb.SetHidden(false);
            filledAb.SetActivated(true);
        } else {
            return { ok: false, reason: "Fill the empty slot before swapping." };
        }

        [slotA.equipped, slotB.equipped] = [slotB.equipped, slotA.equipped];
        if (this.signatureSlotId === slotA.slotId) this.signatureSlotId = slotB.slotId;
        else if (this.signatureSlotId === slotB.slotId) this.signatureSlotId = slotA.slotId;
        if (this.lastBazaarUndo !== undefined) {
            if (this.lastBazaarUndo.slotId === slotA.slotId) {
                this.lastBazaarUndo.slotId = slotB.slotId;
            } else if (this.lastBazaarUndo.slotId === slotB.slotId) {
                this.lastBazaarUndo.slotId = slotA.slotId;
            }
        }

        if (slotA.equipped.activeDriverModName !== "" || slotB.equipped.activeDriverModName !== "") {
            for (const raw of hero.FindAllModifiersByName(MutCat.MUTATION_SLOT_DRIVER_MODIFIER)) {
                const driver = raw as OtMutationDriverModifier;
                if (driver.IsNull()) continue;
                const ab = driver.GetAbility();
                if (!ab || ab.IsNull()) continue;
                const dest = ab === abA ? slotB : ab === abB ? slotA : undefined;
                if (dest) driver.OnMutationEquipped?.(dest.slotId, ab, dest.equipped.variantId);
            }
        }
        this.autoLevelSlots(hero);
        invalidateAbilityCaches(hero);
        this.ensureCommanderModifiersAndBlessings(hero);
        this.SyncAllLiveClones();
        return { ok: true };
    }

    public SetSignatureSlot(slotId: string): boolean {
        const slot = (this.slots as Record<string, InternalOmgSlot | undefined>)[slotId];
        if (slot === undefined || !slot.unlocked || slot.equipped.abilityName === "") return false;
        this.signatureSlotId = this.signatureSlotId === slot.slotId ? "" : slot.slotId;
        return true;
    }

    public BuildOmgNetTable(rev = 1): OtOmgNetTable {
        const cmd = this.commander !== undefined && !this.commander.IsNull() ? this.commander : undefined;
        const heroLv = cmd !== undefined ? cmd.GetLevel() : 1;

        const slotMap: Record<string, OtOmgSlotPayload> = {};
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const id = SLOT_ORDER[i];
            const s = this.slots[id];
            const eq = s.equipped;
            const baseLookup = eq.baseAbility !== "" ? eq.baseAbility : eq.abilityName;
            const rtLookup = eq.abilityName;
            const rtMetaSpec = rtLookup !== "" ? GENERATED_HERO_BIRTH_ABILITY_META[rtLookup] : undefined;
            const spec = baseLookup !== "" ? resolveBaseAbilitySpec(baseLookup, s.category) : undefined;
            const isPass = rtMetaSpec?.isPassive ?? spec?.isPassive === true;
            const liveAb = cmd !== undefined && eq.abilityName !== "" ? cmd.FindAbilityByName(eq.abilityName) : undefined;
            const hasLive = liveAb !== undefined && !liveAb.IsNull();
            const curLevel = hasLive ? liveAb.GetLevel() : eq.currentLevel;
            const maxLevel = hasLive ? Math.max(1, liveAb.GetMaxLevel()) : eq.maxLevel;

            let levelMode: OtOmgSlotLevelMode;
            let nextAutoLevel = 0;
            if (s.slotId === "INNATE_0") {
                const birthMeta =
                    rtMetaSpec ?? (baseLookup !== "" ? GENERATED_HERO_BIRTH_ABILITY_META[baseLookup] : undefined);
                levelMode = birthMeta?.scalesWithHeroLevel === true ? "AUTO_INNATE" : "FIXED";
            } else if (s.category === "INNATE") {
                levelMode = "AUTO_PASSIVE";
                if (eq.abilityName !== "") {
                    nextAutoLevel = computeNextAutoLevel(heroLv, curLevel, maxLevel, BALANCE.omg.autoLevelPassiveLevels);
                }
            } else if (eq.slotOrigin === "EXTRA") {
                if (s.category === "ULTIMATE") {
                    levelMode = "AUTO_ULT";
                    if (eq.abilityName !== "") {
                        nextAutoLevel = computeNextAutoLevel(
                            heroLv,
                            curLevel,
                            maxLevel,
                            BALANCE.omg.autoLevelUltimateLevels,
                        );
                    }
                } else {
                    levelMode = "AUTO_BASIC";
                    if (eq.abilityName !== "") {
                        nextAutoLevel = computeNextAutoLevel(
                            heroLv,
                            curLevel,
                            maxLevel,
                            BALANCE.omg.autoLevelBasicLevels,
                        );
                    }
                }
            } else {
                levelMode = "SP";
            }

            const slotPayload: OtOmgSlotPayload = {
                slot_id: s.slotId,
                category: s.category,
                hotkey: s.hotkey,
                unlocked: s.unlocked ? 1 : 0,
                ability_name: eq.abilityName,
                current_tier: eq.abilityTier,
                current_level: curLevel,
                max_level: maxLevel,
                is_birth: eq.slotOrigin === "BIRTH" && eq.baseAbility === eq.birthAbility ? 1 : 0,
                is_signature: this.signatureSlotId === s.slotId ? 1 : 0,
                is_passive: isPass ? 1 : 0,
                slot_origin: eq.slotOrigin,
                birth_ability: eq.birthAbility,
                base_ability: eq.baseAbility,
                variant_id: eq.variantId,
                is_mutated: eq.variantId !== "" ? 1 : 0,
                mutator_id: eq.mutatorId,
                level_mode: levelMode,
                next_auto_level: nextAutoLevel,
            };
            if (eq.abilityName === "" && eq.slotOrigin === "EMPTY") {
                slotPayload.label = "No innate";
            }
            slotMap[id] = slotPayload;
        }

        return {
            rev,
            commander_hero: cmd !== undefined ? cmd.GetUnitName() : "npc_dota_hero_sven",
            slots: slotMap,
        };
    }

    public PopulateOmgPriorSlotSummaries(out: OmgPriorSlotSummary[]): OmgPriorSlotSummary[] {
        out.length = 0;
        const optMech = (BALANCE.combat as { optionalMechanics?: { amonDirectorEnabled?: boolean } }).optionalMechanics;
        if (optMech !== undefined && optMech.amonDirectorEnabled !== true) {
            return out;
        }
        for (let i = 0; i < SLOT_ORDER.length; i++) {
            const s = this.slots[SLOT_ORDER[i]];
            const eq = s.equipped;
            const baseLookup = eq.baseAbility !== "" ? eq.baseAbility : eq.abilityName;
            const spec = baseLookup !== "" ? resolveBaseAbilitySpec(baseLookup, s.category) : undefined;
            out.push({
                unlocked: s.unlocked,
                isBirth: eq.slotOrigin === "BIRTH" && eq.baseAbility === eq.birthAbility,
                abilityTier: eq.abilityTier,
                synergyTag: spec?.synergyTag ?? "",
                roleTag: spec?.roleTag ?? "UNIVERSAL",
            });
        }
        return out;
    }

    public BuildUpgradesNetTable(rev = 1): OtOmgUpgradesNetTable {
        const sigSlot = this.signatureSlotId !== "" ? this.slots[this.signatureSlotId] : undefined;
        const sigAb = sigSlot?.unlocked ? sigSlot.equipped.abilityName : "";
        const out: OtOmgUpgradesNetTable = {
            rev,
            sig_ability_name: sigAb,
            overhaul_csv: OverhaulHooks.getWireOverridesCsv?.() ?? "",
        };
        return out;
    }

    public ResetForNewRun(hero?: CDOTA_BaseNPC_Hero, skipRebind = false): void {
        const now = safeNow();
        this.lastBazaarUndo = undefined;
        publishServerOmgUpgradesSnap(undefined);

        const targetHero = hero !== undefined && !hero.IsNull() ? hero : this.commander;
        if (targetHero !== undefined && !targetHero.IsNull()) {
            const equippedNames: string[] = [];
            const equippedWasBirth: Record<string, boolean> = {};

            for (let i = 0; i < SLOT_ORDER.length; i++) {
                const s = this.slots[SLOT_ORDER[i]];
                const eq = s.equipped;
                if (
                    s.category !== "INNATE" &&
                    eq.slotOrigin !== "EXTRA" &&
                    eq.abilityName !== "" &&
                    eq.abilityName !== eq.birthAbility
                ) {
                    const ab = targetHero.FindAbilityByName(eq.abilityName);
                    if (ab && !ab.IsNull() && ab.GetLevel() > 0) {
                        targetHero.SetAbilityPoints(targetHero.GetAbilityPoints() + ab.GetLevel());
                    }
                }
                this.detachSlotDriverModifier(targetHero, s);

                const name = eq.abilityName;
                if (name !== "" && equippedNames.indexOf(name) < 0) {
                    equippedNames.push(name);
                    if (name === eq.birthAbility) equippedWasBirth[name] = true;
                }
                eq.abilityName = "";
                eq.baseAbility = "";
                eq.variantId = "";
                eq.mutatorId = "";
                s.barIndex =
                    s.slotId === "BASIC_0" ? 0
                    : s.slotId === "BASIC_1" ? 1
                    : s.slotId === "BASIC_2" ? 2
                    : s.slotId === "BASIC_3" ? 3
                    : s.slotId === "ULT_1" ? 4
                    : s.slotId === "ULT_0" ? 5
                    : s.slotId === "INNATE_0" ? 6
                    : s.slotId === "INNATE_1" ? 7
                    : 8;
            }

            for (let i = 0; i < equippedNames.length; i++) {
                const abName = equippedNames[i];
                const ab = targetHero.FindAbilityByName(abName);
                this.purgeReplacedAbilityState(targetHero, ab, abName);
                this.releaseCompanions(targetHero, abName, now);
                if (equippedWasBirth[abName] !== true && !this.isHeroNativeBirthAbility(targetHero, abName)) {
                    this.deactivateAndQueueGC(targetHero, ab, now);
                }
            }

            if (equippedNames.length > 0) purgeCommanderSummons(targetHero);
            for (const compName in this.companionRefCounts) {
                if ((this.companionRefCounts[compName] ?? 0) > 0) {
                    this.companionRefCounts[compName] = 0;
                    if (!this.isHeroNativeBirthAbility(targetHero, compName)) {
                        this.deactivateAndQueueGC(targetHero, targetHero.FindAbilityByName(compName), now);
                    }
                }
            }
            this.companionRefCounts = {};
            for (const scName in this.scepterShardGrantedCompanions) {
                if (this.scepterShardGrantedCompanions[scName] === true) {
                    this.scepterShardGrantedCompanions[scName] = undefined;
                    if (!this.isHeroNativeBirthAbility(targetHero, scName)) {
                        this.deactivateAndQueueGC(targetHero, targetHero.FindAbilityByName(scName), now);
                    }
                }
            }
            this.scepterShardGrantedCompanions = {};
            this.suppressPuckJauntUntil = 0;
            targetHero.CalculateStatBonus(true);
        }

        this.StepDeferredAbilityGC(now + 999, true);

        this.signatureSlotId = "ULT_0";
        this.autoCastSeededAbilities = {};
        this.clonePlacedBodies = {};
        this.clonePlacedSlots = {};
        this.clonePlacedCompanions = {};
        this.hasCloneOrDoubleSource = false;

        if (targetHero !== undefined && !targetHero.IsNull()) {
            this.commander = undefined;
            if (skipRebind) {
                this.slots = this.createInitialSlots();
                this.lastSpSyncedHeroLv = 0;
                this.observedTotalSpAtSync = 0;
                this.lastAutoLeveledHeroLv = 0;
            } else {
                this.BindCommanderHero(targetHero);
                this.onUpgradesDirtyCb?.();
            }
        } else {
            this.slots = this.createInitialSlots();
            this.lastSpSyncedHeroLv = 0;
            this.observedTotalSpAtSync = 0;
            this.lastAutoLeveledHeroLv = 0;
        }
    }
}
