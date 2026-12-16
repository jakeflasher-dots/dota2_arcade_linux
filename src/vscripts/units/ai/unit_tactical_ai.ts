/**
 * 6-Stage Unified Monotonic Branch-and-Bound Tactical & Universal-Item AI Arbiter (`unit_tactical_ai.ts`).
 *
 *   - Stage 0 (`beginUnitAiCombatTick`): Spatial caches, timing budgets & zero-scan Ward/Summon ring tick.
 *   - Stage 1 (Pre-Windup Concoction Deadline, Reflex & Dodge): Runs `tryUrgentAlchemistConcoctionThrow` (`<= 4.2s`) &
 *     `Dodge.stepUnitDodgeAndReflex` BEFORE `atkTimingState === 1` (`myCache.atkTiming[myCacheIdx]`) windup early-exit.
 *   - Stage 2 (Lease, Cogs Breakout, Item & Kit Prepass): `Armlet`, `Silver Edge` Break guard, `Pike` 4-shot pin, `Wind Waker` steering,
 *     and `14` stateful Hero/Summon drivers (`Invoker` 10-spell brain, `Earth Spirit`, `Morphling`, `Pangolier`, `Rubick`, `ET`, `Phoenix`, `3 Spirits`, `Wyvern`).
 *   - Stage 3 & 4 (Monotonic Branch-and-Bound Candidate Scoring): Evaluates active equipment and hero, boss and creature spells
 *     with strict C++ `DONT_CANCEL_CHANNEL` channel safety, `HERO_ONLY_TARGET_ABILITIES` + `PERSISTENT` construct protection,
 *     `TargetDefenseFlag` v2 (`BORROWED_TIME`, `COUNTERSPELL`, `AEON_DISK`, `MIRROR_SHIELD`, `CHEAT_DEATH_1HP` + `axe_culling_blade`),
 *     `<= 2.5s` Linken hold cap (incl. `item_nullifier`), `24` `MicroOp` solvers, and `0 B` scratch `Vector` math.
 *   - Stage 5 & 6 (`CanBreakLinken` Intercept, Zero-Budget `CAST_TOGGLE`, Dispatch & Lanchester Attack/Chase).
 */

import * as Round from "./round_slots";
import { readAbilityDamage } from "../../core/ability_amounts";
import { canCastSpiritBear } from "../../core/spirit_bear_stats";
import { getOverhaulVal } from "../abilities/ot_overhaul_common";
import * as Tw from "../../items/ot_timewarped_common";
import { ACTIVE_ITEM_SLOTS } from "../../shared/equipment_slots";
import { getSafeBehaviorBits } from "../../shared/ability_behavior";
import { registerHullInvalidateHook } from "../../core/entity_lifecycle";
import { syncCommanderSlot15TpOverride } from "./small_grid_nav";
import {
    ENEMY_ROLE_ASSASSIN,
    UnitFlag,
    UnitFlag2,
    UnitStateSoA,
    hasUnitFlag,
    hasUnitFlag2,
    isHeroTargetEligible,
    isTrueLeaderOrBoss,
} from "../../core/unit_state_soa";
import { BALANCE } from "../../data/balance_generated";
import {
    AI_CAST_SPECS,
    AI_CAST_SPEC_INDEX_BY_NAME,
    AI_TACTICAL_TUNING_GEN,
    AiCastTier,
    HERO_ONLY_TARGET_ABILITIES,
    type AiCastSpec,
} from "../../data/ai_cast_specs_generated";
import { UnitEventHub } from "../combat_event_hub";
import * as OmgArbiter from "../../omg/omg_arbiter";
import { isReserveTarget } from "../../omg/mutator_reserve";
import * as Core from "./iaus_core";
import * as Nav from "./small_grid_nav";
import * as Hints from "./unit_ai_hints";
import * as Dodge from "./unit_dodge_and_reflex";
import * as ItemMicro from "./unit_item_micro";
import * as AbilityMicro from "./unit_ability_micro";
import type { TacticalEvalContext } from "./unit_ability_micro";
import * as KitDrivers from "./unit_kit_drivers";

export type { TeamSpatialCache } from "./iaus_core";
export {
    clampUnitArenaX,
    clampUnitArenaY,
    getActiveArenaClampHalfX,
    getActiveArenaClampHalfY,
    getEnemyTeamCache,
    getTeamCache,
    getWarmLiveCombatUnitCount,
    isUnitControllableForAi,
    pruneHazardsAndZonesTick,
    queryEnemiesInRadiusFromSpatialCache,
    setUnitAiArenaBounds,
    stepUnitAttackAndChase,
} from "./iaus_core";

const enum SpecTag {
    UNCACHED = -2,
    BLACKLISTED = -3,
    AUTOCAST_ORB = -4,
    PAIRED_SUB = -5,
    FALLBACK_BASE = -100,
    MAX_CANDS = 24,
}

/** Consolidated Wave-2 & tactical lookup tables + private helpers (`1` LuaJIT upvalue total). */
const W2_MAPS = {
    MIN_CAST_UTILITY: AI_TACTICAL_TUNING_GEN.minCastUtility,
    ZONE_OVERLAP_RATIO: AI_TACTICAL_TUNING_GEN.zoneOverlapRatio,
    SAVE_TTD_SEC: AI_TACTICAL_TUNING_GEN.saveTtdSec,
    OFFENSIVE_PURGE_ABILITIES: {
        shadow_demon_demonic_purge: true,
        oracle_fortunes_end: true,
        brewmaster_storm_dispel_magic: true,
        enchantress_enchant: true,
        ot_enchantress_enchant: true,
        item_nullifier: true,
        item_ot_tw_ancient_nullifier: true,
        item_disperser: true,
        item_ot_tw_disperser: true,
    } as Readonly<Record<string, true>>,
    CHARGE_GATED_ITEMS: {
        item_holy_locket: true, item_magic_wand: true, item_magic_stick: true,
        item_urn_of_shadows: true, item_spirit_vessel: true, item_essence_distiller: true,
    } as Readonly<Record<string, true>>,
    BLINK_LIKE_IDS: {
        item_blink: true, item_overwhelming_blink: true, item_swift_blink: true, item_arcane_blink: true,
        item_ot_tw_overwhelming_blink: true, item_ot_tw_swift_blink: true, item_ot_tw_arcane_blink: true,
        item_fallen_sky: true, antimage_blink: true, queenofpain_blink: true,
        faceless_void_time_walk: true, void_spirit_astral_step: true, morphling_waveform: true,
    } as Readonly<Record<string, true>>,
    POINT_SUMMON_WARD_IDS: {
        juggernaut_healing_ward: true,
        pugna_nether_ward: true,
        venomancer_plague_ward: true,
        shadow_shaman_mass_serpent_ward: true,
        undying_tombstone: true,
        arc_warden_tempest_double: true,
        enigma_demonic_conversion: true,
        warlock_rain_of_chaos: true,
        ot_arc_warden_magnetic_field: true,
        item_wraith_pact: true,
        ot_meepo_divided_we_stand: true,
        ot_arc_warden_tempest_double: true,
        ot_bex_howling_mass: true,
    } as Readonly<Record<string, true>>,
    ROOT_BLOCKED_POINT_MOVER_IDS: {
        ot_life_stealer_infest: true,
        ot_furion_teleportation: true,
        ot_storm_spirit_ball_lightning: true,
        ot_monkey_king_tree_dance: true,
        ot_phantom_lancer_phantom_edge: true,
        ot_nyx_assassin_vendetta: true,
        ot_marci_companion_run: true,
    } as Readonly<Record<string, true>>,
    SUMMON_PROBE_COS: [1.0, 0.70710678, 0.0, -0.70710678, -1.0, -0.70710678, 0.0, 0.70710678] as readonly number[],
    SUMMON_PROBE_SIN: [0.0, 0.70710678, 1.0, 0.70710678, 0.0, -0.70710678, -1.0, -0.70710678] as readonly number[],
    SILENCE_IDS: {
        item_orchid: true,
        item_bloodthorn: true,
        item_ot_tw_bloodthorn: true,
        skywrath_mage_ancient_seal: true,
        drow_ranger_wave_of_silence: true,
        death_prophet_silence: true,
        puck_waning_rift: true,
        silencer_global_silence: true,
        night_stalker_crippling_fear: true,
        riki_smoke_screen: true,
        bloodseeker_blood_bath: true,
        grimstroke_ink_creature: true,
        kez_talon_toss: true,
    } as Readonly<Record<string, true>>,
    DISARM_IDS: {
        item_heavens_halberd: true,
        item_skypiercer: true,
        invoker_deafening_blast_ad: true,
    } as Readonly<Record<string, true>>,
    ROOT_IDS: {
        item_rod_of_atos: true,
        item_gungir: true,
        item_gleipnir: true,
        crystal_maiden_frostbite: true,
        treant_overgrowth: true,
        underlord_pit_of_malice: true,
        meepo_earthbind: true,
        naga_siren_ensnare: true,
        ot_naga_siren_ensnare: true,
        ember_spirit_searing_chains: true,
        dark_willow_bramble_maze: true,
        oracle_fortunes_end: true,
        bex_cosmic_horrors: true,
    } as Readonly<Record<string, true>>,
    NON_HARD_DISABLE_IDS: {
        item_ot_tw_ancient_nullifier: true,
        item_nullifier: true,
    } as Readonly<Record<string, true>>,
    MAGIC_AMP_PRIMER_IDS: {
        item_ot_tw_shotgun_eblade: true,
        item_ethereal_blade: true,
        item_veil_of_discord: true,
        item_ot_tw_shivas_guard: true,
        item_shivas_guard: true,
        item_ot_tw_bloodthorn: true,
        item_bloodthorn: true,
        item_orchid: true,
        skywrath_mage_ancient_seal: true,
        pugna_decrepify: true,
        ot_pugna_decrepify: true,
        ot_rubick_spell_steal: true,
    } as Readonly<Record<string, true>>,
    BREAK_SPELL_IDS: {
        viper_viper_strike: true,
        hoodwink_sharpshooter: true,
        ot_hoodwink_sharpshooter: true,
        nyx_assassin_vendetta: true,
        ot_nyx_assassin_vendetta: true,
        phantom_assassin_fan_of_knives: true,
        shadow_demon_demonic_purge: true,
    } as Readonly<Record<string, true>>,
    MAJOR_REFRESH_ITEMS: {
        item_black_king_bar: true,
        item_ot_tw_black_king_bar: true,
        item_sheepstick: true,
        item_abyssal_blade: true,
        item_ot_tw_abyssal_blade: true,
        item_satanic: true,
        item_ot_tw_satanic: true,
        item_wind_waker: true,
        item_outworld_staff: true,
        item_ot_tw_reality_hourglass: true,
        item_ot_tw_dagon_5: true,
        item_dagon_5: true,
        item_ot_tw_shotgun_eblade: true,
        item_ethereal_blade: true,
        item_ot_tw_bloodthorn: true,
        item_bloodthorn: true,
        item_nullifier: true,
        item_ot_tw_ancient_nullifier: true,
        item_shivas_guard: true,
        item_ot_tw_shivas_guard: true,
        item_ot_tw_starforge: true,
        item_minotaur_horn: true,
        item_ot_tw_manta: true,
        item_manta: true,
        item_crimson_guard: true,
        item_ot_tw_crimson_guard: true,
        item_pipe: true,
        item_ot_tw_pipe: true,
        item_fallen_sky: true,
    } as Readonly<Record<string, true>>,
    SURVIVAL_REFRESH_ITEMS: {
        item_black_king_bar: true,
        item_ot_tw_black_king_bar: true,
        item_satanic: true,
        item_ot_tw_satanic: true,
        item_wind_waker: true,
        item_outworld_staff: true,
        item_ot_tw_reality_hourglass: true,
        item_minotaur_horn: true,
        item_manta: true,
        item_ot_tw_manta: true,
    } as Readonly<Record<string, true>>,
    DARK_ELF_KEYWORDS: [
        "heal", "shield", "guard", "armor", "aura", "bless", "shell", "buff", "surge",
        "shroud", "grace", "attendant", "living", "shallow", "frenzy", "warcry", "overcharge",
        "refraction", "meld", "purification", "aphotic", "bloodlust", "alacrity",
        "press_the_attack", "guardian_angel", "hand_of_god", "tether",
    ] as readonly string[],
    MINOTAUR_KEYWORDS: [
        "blink", "leap", "dash", "charge", "pounce", "waveform", "skewer", "strike",
        "slash", "cleave", "bash", "stomp", "slam", "hook", "roll", "trample", "rush",
        "toss", "step", "walk", "jump", "sprint", "rage", "quill", "anchor_smash",
        "swashbuckle", "burrowstrike", "timber_chain", "omnislash", "sleight",
    ] as readonly string[],
    isHeroOrAttrBear(unit: CDOTA_BaseNPC): boolean {
        return unit.IsHero() || typeof (unit as CDOTA_BaseNPC_Hero).GetStrength === "function";
    },
    initServerTacticalArrays(): void {
        for (let s = 0; s <= Core.MAX_ENTITY_TRAIT_SLOTS; s++) {
            T.abEntIdxToSpecId[s] = SpecTag.UNCACHED;
            T.abEntCacheRef[s] = undefined;
            T.abEntOrbCode[s] = 0;
            T.abToggleNextAt[s] = 0;
            T.reservedDisableUntil[s] = 0;
            T.unitActiveAbilityState[s] = -1;
            T.unitLastActiveProbeTick[s] = -99;
            T.unitLastStepTick[s] = -1;
            T.unitLastCastTick[s] = -1;
            T.linkenHoldTarget[s] = -1;
            T.linkenHoldSince[s] = 0;
            T.lastCastSpellAbEnt[s] = -1;
            T.invisRetreatNextAt[s] = 0;
            T.unitWave2CapMask[s] = -1;
            T.unitWave2CapRev[s] = -1;
            T.unitWave2CapRef[s] = undefined;
        }
        for (let i = 0; i < SpecTag.MAX_CANDS; i++) {
            T.candAb.push(undefined);
            T.candSpec.push(undefined);
            T.candBeh.push(0);
            T.disableEntIndices.push(-1);
        }
    },
    ensureTierDefaultWeights(): void {
        if (T.tierWeightsResolved) return;
        T.tierWeightsResolved = true;
        const sums = [0, 0, 0, 0, 0, 0, 0];
        const cnts = [0, 0, 0, 0, 0, 0, 0];
        const specs = AI_CAST_SPECS;
        for (let i = 0; i < specs.length; i++) {
            const sp = specs[i];
            const tr = sp.tier as number;
            if (tr >= 1 && tr <= 6) {
                sums[tr] += sp.weight;
                cnts[tr] += 1;
            }
        }
        for (let t = 1; t <= 6; t++) {
            if (cnts[t] > 0) T.tierWeights[t] = sums[t] / cnts[t];
        }
    },
    vetoActiveGroundZonePoint(cx: number, cy: number): boolean {
        return UnitEventHub.hasOverlappingGroundZone(T.vetoFamily, T.vetoTeam, cx, cy, T.vetoRadius, W2_MAPS.ZONE_OVERLAP_RATIO);
    },
    findFirstAliveObserver(units: readonly CDOTA_BaseNPC[]): CDOTA_BaseNPC | undefined {
        for (let i = 0; i < units.length; i++) {
            const u = units[i];
            if (u !== undefined && !u.IsNull() && u.IsAlive() && !u.IsOutOfGame()) return u;
        }
        return undefined;
    },
    classifyDisableChannel(id: string, isSpecDisable: boolean): 0 | 1 | 2 | 3 | 4 {
        if (W2_MAPS.NON_HARD_DISABLE_IDS[id] === true) return 0;
        if (W2_MAPS.SILENCE_IDS[id] === true) return 2;
        if (W2_MAPS.DISARM_IDS[id] === true) return 3;
        if (W2_MAPS.ROOT_IDS[id] === true) return 4;
        return isSpecDisable ? 1 : 0;
    },
    hasSubstrInList(low: string, list: readonly string[]): boolean {
        for (let i = 0; i < list.length; i++) {
            const [idx] = string.find(low, list[i], 1, true);
            if (idx !== undefined) return true;
        }
        return false;
    },
    classifyTriumvirateStanceFast(ab: CDOTABaseAbility, id: string): 1 | 2 | 3 {
        const tTeam = ab.GetAbilityTargetTeam();
        const dmgType = ab.GetAbilityDamageType();
        const beh = getSafeBehaviorBits(ab);
        const low = string.lower(id);
        const friendlyOnly = (tTeam & UnitTargetTeam.FRIENDLY) !== 0 && (tTeam & UnitTargetTeam.ENEMY) === 0;
        if (friendlyOnly || W2_MAPS.hasSubstrInList(low, W2_MAPS.DARK_ELF_KEYWORDS)) return 2;
        if (
            dmgType === DamageTypes.PHYSICAL ||
            (beh & AbilityBehavior.ROOT_DISABLES) !== 0 ||
            W2_MAPS.hasSubstrInList(low, W2_MAPS.MINOTAUR_KEYWORDS)
        ) {
            return 1;
        }
        if (dmgType === DamageTypes.NONE) return 2;
        return 3;
    },
    copyDisableHits(count: number, src: readonly number[]): void {
        const c = math.min(SpecTag.MAX_CANDS, count);
        T.disableEntCount = c;
        const dst = T.disableEntIndices;
        for (let i = 0; i < c; i++) dst[i] = src[i];
    },
    setVecTargetRay(originX: number, originY: number, fromX: number, fromY: number, z: number, perpWall: boolean): void {
        const vdx = originX - fromX;
        const vdy = originY - fromY;
        const vLen = math.max(1.0, math.sqrt(vdx * vdx + vdy * vdy));
        T.hasVecEnd = true;
        T.vecEndX = perpWall ? originX - (vdy / vLen) * 240.0 : originX + (vdx / vLen) * 250.0;
        T.vecEndY = perpWall ? originY + (vdx / vLen) * 240.0 : originY + (vdy / vLen) * 250.0;
        T.vecEndZ = z;
    },
    hasOtherTangibleAlliedHero(myCache: Core.TeamSpatialCache, selfKey: number): boolean {
        for (let i = 0; i < myCache.count; i++) {
            if (myCache.isOther[i] || myCache.entIdx[i] === selfKey) continue;
            const ally = myCache.ent[i];
            if (ally !== undefined && isHeroTargetEligible(ally, myCache.entIdx[i])) {
                return true;
            }
        }
        return false;
    },
    hasLeaderNearPoint(enemyCache: Core.TeamSpatialCache, px: number, py: number, rad: number): boolean {
        const rSq = rad * rad;
        for (let j = 0; j < enemyCache.count; j++) {
            if (!hasUnitFlag(enemyCache.entIdx[j], UnitFlag.IS_ENEMY_LEADER | UnitFlag.IS_CAPTAIN)) continue;
            const dx = enemyCache.x[j] - px;
            const dy = enemyCache.y[j] - py;
            if (dx * dx + dy * dy <= rSq) return true;
        }
        return false;
    },
    getLiveOwnedBoggClones(ownerKey: number): readonly CDOTA_BaseNPC[] | undefined {
        if (ownerKey <= 0) return undefined;
        const gBex = globalThis as unknown as {
            __otBexPersistentState?: { activeBoggsByOwnerIdx?: Record<number, CDOTA_BaseNPC[] | undefined> };
        };
        return gBex.__otBexPersistentState?.activeBoggsByOwnerIdx?.[ownerKey];
    },
    hasHealthyBoggLimit(ownerKey: number): boolean {
        const list = W2_MAPS.getLiveOwnedBoggClones(ownerKey);
        if (list === undefined) return false;
        const cap = getOverhaulVal(undefined, "bex_bogg_clone_summon", "clone_cap");
        if (list.length < cap) return false;
        const remaining = getOverhaulVal(undefined, "bex_bogg_clone_summon", "ai_refresh_remaining");
        let healthy = 0;
        for (let i = 0; i < list.length; i++) {
            const c = list[i];
            if (c === undefined || c.IsNull() || !c.IsAlive()) continue;
            const bMod = c.FindModifierByName("modifier_ot_bex_bogg_clone");
            if (bMod !== undefined && !bMod.IsNull() && bMod.GetRemainingTime() > remaining) {
                healthy += 1;
            }
        }
        return healthy >= cap;
    },
    countEnemiesNearBoggClonesForShriek(ownerKey: number, enemyCache: Core.TeamSpatialCache, rad: number): number {
        const list = W2_MAPS.getLiveOwnedBoggClones(ownerKey);
        if (list === undefined) return 0;
        let best = 0;
        for (let i = 0; i < list.length; i++) {
            const c = list[i];
            if (c === undefined || c.IsNull() || !c.IsAlive() || c.HasModifier("modifier_ot_bex_shriek_radial")) continue;
            const cp = c.GetAbsOrigin();
            const cnt = Core.countCachedUnitsNearPoint(enemyCache, cp.x, cp.y, rad);
            if (cnt > best) best = cnt;
        }
        return best;
    },
    countEnemiesNearUngraspedBoggClones(ownerKey: number, enemyCache: Core.TeamSpatialCache, rad: number): number {
        const list = W2_MAPS.getLiveOwnedBoggClones(ownerKey);
        if (list === undefined) return 0;
        let best = 0;
        for (let i = 0; i < list.length; i++) {
            const c = list[i];
            if (c === undefined || c.IsNull() || !c.IsAlive() || c.HasModifier("modifier_bex_eldritch_grasp")) continue;
            const cp = c.GetAbsOrigin();
            const cnt = Core.countCachedUnitsNearPoint(enemyCache, cp.x, cp.y, rad);
            if (cnt > best) best = cnt;
        }
        return best;
    },
    applyFacingDirectionIfSet(unit: CDOTA_BaseNPC): void {
        if (T.faceDirX === 0 && T.faceDirY === 0) return;
        const fLen = math.sqrt(T.faceDirX * T.faceDirX + T.faceDirY * T.faceDirY);
        if (fLen <= 1e-3) return;
        const nx = T.faceDirX / fLen;
        const ny = T.faceDirY / fLen;
        unit.FaceTowards(Core.getScratchOrderVec(T.ux + nx * 300.0, T.uy + ny * 300.0, T.uz));
        unit.SetForwardVector(Core.getScratchOrderVec(nx, ny, 0));
    },
    resolveWave2CapMask(unit: CDOTA_BaseNPC, uKey: number): number {
        const inBounds = uKey > 0 && uKey <= Core.MAX_ENTITY_TRAIT_SLOTS;
        const buildRev = inBounds ? (UnitStateSoA.buildRevision[uKey] ?? 0) : 0;
        if (inBounds && T.unitWave2CapRef[uKey] === unit && T.unitWave2CapRev[uKey] === buildRev) {
            const cached = T.unitWave2CapMask[uKey];
            if (cached !== undefined && cached >= 0) return cached;
        }
        let mask = 0;
        if (
            unit.HasAbility("rubick_spell_steal") ||
            unit.HasAbility("ot_rubick_spell_steal") ||
            unit.HasAbility("morphling_replicate") ||
            unit.HasModifier("modifier_ot_bex_bogg_clone")
        ) {
            mask |= 1;
        }
        if (unit.HasAbility("ot_innate_thaumaturgy_weave")) {
            mask |= 2;
        }
        if (unit.HasAbility("ot_innate_murmurwood_echo")) {
            mask |= 4;
        }
        if (inBounds) {
            T.unitWave2CapMask[uKey] = mask;
            T.unitWave2CapRev[uKey] = buildRev;
            T.unitWave2CapRef[uKey] = unit;
        }
        return mask;
    },
    resolveCasterHasPurgeableHazard(): boolean {
        if (T.casterPurgeableHazardState < 0) {
            const u = T.curUnit;
            T.casterPurgeableHazardState =
                u !== undefined && casterHasPurgableDebuff(u, T.casterSlowed, T.myCache, T.myCacheIdx) ? 1 : 0;
        }
        return T.casterPurgeableHazardState === 1;
    },
    resolveCasterDebuffImmune(): boolean {
        if (T.casterDebuffImmuneState < 0) {
            const u = T.curUnit;
            const imm =
                u !== undefined &&
                (u.IsDebuffImmune() ||
                    u.IsMagicImmune() ||
                    u.HasModifier("modifier_black_king_bar_immune") ||
                    u.HasModifier("modifier_ot_tw_bkb_avatar") ||
                    u.HasModifier("modifier_juggernaut_blade_fury") ||
                    u.HasModifier("modifier_life_stealer_rage"));
            T.casterDebuffImmuneState = imm ? 1 : 0;
        }
        return T.casterDebuffImmuneState === 1;
    },
};

/** Single packed tactical state & `TacticalEvalContext` (`1` LuaJIT upvalue across all functions). */
const T: TacticalEvalContext & {
    abEntIdxToSpecId: number[];
    abEntCacheRef: (CDOTABaseAbility | undefined)[];
    abEntOrbCode: number[];
    abToggleNextAt: number[];
    unitActiveAbilityState: number[];
    unitLastActiveProbeTick: number[];
    unitLastStepTick: number[];
    unitLastCastTick: number[];
    linkenHoldTarget: number[];
    linkenHoldSince: number[];
    lastCastSpellAbEnt: number[];
    invisRetreatNextAt: number[];
    unitWave2CapMask: number[]; // -1=uncached, bit1=alch_concoction/dynamic, bit2=thaumaturgy, bit4=murmurwood
    unitWave2CapRev: number[];
    unitWave2CapRef: (CDOTA_BaseNPC | undefined)[];
    rubickCastAbSeen: Record<string, true | undefined>;
    rubickCastDistinctCount: number;
    cmdEntIdx: number;
    cmdKeystoneFlags: number;
    fallbackSpecs: AiCastSpec[];
    fallbackIdxByName: Record<string, number | undefined>;
    groundPoolFamById: Record<string, string | undefined>;
    tierWeights: number[];
    tierWeightsResolved: boolean;
    combatRoundStartTime: number;
    casterIsAssassin: boolean;
    hourglassEscrowBonus: number;
    hasSeerStoneCand: boolean;
    hasWakeSyncCand: boolean;
    hasActiveToggleCand: boolean;
    hasReadyMagicPayoff: boolean;
    longestReadyBasicEnt: number;
    longestReadyBasicCd: number;
    hasEquippedMutators: boolean;
    casterHasThaumPrimed: boolean;
    casterHasMurmurEchoReady: boolean;
    casterHasManaWard: boolean;
    casterHasRubickLegacy: boolean;
    casterTriCurStance: number;
    casterLineSnared: boolean;
    casterDebuffImmuneState: number; // -1=unchecked, 0=false, 1=true
    casterPurgeableHazardState: number; // -1=unchecked, 0=false, 1=true
    immediateOrEmergencyOnly: boolean;
    casterPreSpikeUrgent: boolean;
    casterPreSpikeL12: number;
    casterPreSpikeLockCnt: number;
    casterPreSpikeImmStun: boolean;
    reserveSurvivalMana: number;
    curBonusUtility: number;
    curEffManaAxis: number;
    curMutQ: OmgArbiter.MutatorAiQuery;
    vetoFamily: string;
    vetoTeam: DotaTeam;
    vetoRadius: number;
    blinkScratch: { x: number; y: number; z: number };
} = {
    abEntIdxToSpecId: [],
    abEntCacheRef: [],
    abEntOrbCode: [],
    abToggleNextAt: [],
    reservedDisableUntil: [],
    unitActiveAbilityState: [],
    unitLastActiveProbeTick: [],
    unitLastStepTick: [],
    unitLastCastTick: [],
    linkenHoldTarget: [],
    linkenHoldSince: [],
    lastCastSpellAbEnt: [],
    invisRetreatNextAt: [],
    unitWave2CapMask: [],
    unitWave2CapRev: [],
    unitWave2CapRef: [],
    rubickCastAbSeen: {},
    rubickCastDistinctCount: 0,
    cmdEntIdx: -1,
    cmdKeystoneFlags: 0,

    fallbackSpecs: [],
    fallbackIdxByName: {},
    groundPoolFamById: {},
    tierWeights: [0, 2.85, 2.6, 2.32, 1.78, 1.28, 0.95],
    tierWeightsResolved: false,
    combatRoundStartTime: 0.0,
    casterIsAssassin: false,
    hourglassEscrowBonus: 0.0,
    hasSeerStoneCand: false,
    hasWakeSyncCand: false,
    hasActiveToggleCand: false,
    hasReadyMagicPayoff: false,
    longestReadyBasicEnt: -1,
    longestReadyBasicCd: 0.0,
    hasEquippedMutators: false,
    casterHasThaumPrimed: false,
    casterHasMurmurEchoReady: false,
    casterHasManaWard: false,
    casterHasRubickLegacy: false,
    casterTriCurStance: -1,
    casterLineSnared: false,
    casterDebuffImmuneState: -1,
    casterPurgeableHazardState: -1,
    immediateOrEmergencyOnly: false,
    casterPreSpikeUrgent: false,
    casterPreSpikeL12: 0.0,
    casterPreSpikeLockCnt: 0,
    casterPreSpikeImmStun: false,
    reserveSurvivalMana: 0.0,
    curBonusUtility: 0.0,
    curEffManaAxis: 1.0,
    curMutQ: {
        idx: 0,
        o02Primed: false,
        o24Reserve: 0,
        readyIcd: false,
    },

    candCount: 0,
    candAb: [],
    candSpec: [],
    candBeh: [],

    curUnit: undefined,
    uKey: 0,
    myTeam: DotaTeam.GOODGUYS,
    myCache: Core.goodTeamCache,
    enemyCache: Core.badTeamCache,
    myCacheIdx: -1,
    ux: 0,
    uy: 0,
    uz: 128,
    casterHull: 24,
    casterHpPct: 1.0,
    casterMaxHp: Core.TACTICAL.standardHealth,
    casterIsRanged: false,
    casterSlowed: false,
    curMana: 0,
    maxMana: 1,
    manaRatio: 1.0,
    manaAxis: 1.0,
    nearestDistSq: 1e15,
    nearestCi: -1,
    now: 0,
    combatSec: 0,
    readySpellCount: 0,
    spellCooldownSum: 0,
    itemCooldownSum: 0,

    vetoFamily: "",
    vetoTeam: DotaTeam.GOODGUYS,
    vetoRadius: 320,
    blinkScratch: { x: 0, y: 0, z: 128 },

    utility: W2_MAPS.MIN_CAST_UTILITY,
    tier: 0,
    ab: undefined,
    spec: undefined,
    isItem: false,
    beh: 0,
    order: UnitOrder.NONE,
    target: undefined,
    treeId: -1,
    x: 0,
    y: 0,
    z: 128,
    vecEndX: 0,
    vecEndY: 0,
    vecEndZ: 128,
    hasVecEnd: false,
    faceDirX: 0,
    faceDirY: 0,
    arrival: 0.2,
    castPoint: 0.2,
    estTargetCi: -1,
    estTargetDmg: 0,
    zoneFamily: "",
    zoneRadius: 0,
    zoneDur: 0,
    disableEntIndices: [],
    disableEntCount: 0,

    commitWinner,
    canTarget: canUnitTargetCleanly,
};

if (IsServer()) {
    W2_MAPS.initServerTacticalArrays();
    Hints.registerAiSpecReloadHook(() => {
        resetAbSpecCache();
    });
    KitDrivers.bindKitDriverTacticalCallback((u, now) => stepUnitTacticalAi(u, now));
}

function buildFallbackSpec(abName: string, ab: CDOTABaseAbility): AiCastSpec {
    W2_MAPS.ensureTierDefaultWeights();
    const isItem = ab.IsItem();
    const beh = getSafeBehaviorBits(ab);
    const uSpec = !isItem ? Hints.getUnitAbilitySpec(abName) : undefined;
    if (uSpec !== undefined) {
        const rawCast = uSpec.cast;
        const behavior: AiCastSpec["behavior"] =
            rawCast === "UNIT_TARGET" ? "UNIT_TARGET" : rawCast === "POINT" ? "POINT" : "NO_TARGET";
        const stunDur = uSpec.vals["stun_dur"] ?? uSpec.vals["hex_dur"] ?? uSpec.vals["root_dur"] ?? 0;
        const isDis = stunDur > 0 || uSpec.tpl === "active_pbaoe_crush_call" || uSpec.tpl === "custom_chrono_lock_cube";
        const rad = uSpec.vals["radius"] ?? uSpec.vals["slam_radius"] ?? uSpec.vals["pull_radius"] ?? (uSpec.rng > 0 ? uSpec.rng : 320);
        const isSurvival = uSpec.tpl === "custom_wraith_soul_ascension" || uSpec.tpl === "custom_stone_gargoyle_slumber";
        const tier = isSurvival
            ? AiCastTier.SURVIVAL
            : isDis
              ? AiCastTier.DISABLE_INTERRUPT
              : behavior === "NO_TARGET" || rad >= 260
                ? AiCastTier.AOE_BUFF
                : AiCastTier.DPS;
        return {
            id: abName,
            isItem: false,
            tier,
            weight: T.tierWeights[tier as number],
            behavior,
            targetTeam: isSurvival ? "SELF" : "ENEMY",
            selfHpBelow: isSurvival ? 0.45 : undefined,
            minEnemiesNear: behavior === "NO_TARGET" ? 1 : undefined,
            aoeRadius: rad > 0 ? rad : undefined,
            stopChannel: isDis || undefined,
            isDisable: isDis || undefined,
            disableDur: isDis ? (stunDur > 0 ? stunDur : 1.2) : undefined,
        };
    }

    const isToggle = (beh & AbilityBehavior.TOGGLE) !== 0;
    const isUnitTgt = !isToggle && (beh & AbilityBehavior.UNIT_TARGET) !== 0;
    const isPoint = !isToggle && !isUnitTgt && ((beh & AbilityBehavior.POINT) !== 0 || Hints.STOCK_VECTOR_TARGET_MAP[abName] === true);
    const behavior: AiCastSpec["behavior"] = isToggle ? "TOGGLE" : isUnitTgt ? "UNIT_TARGET" : isPoint ? "POINT" : "NO_TARGET";
    const tTeamFlags = ab.GetAbilityTargetTeam();
    const friendlyOnly = (tTeamFlags & UnitTargetTeam.FRIENDLY) !== 0 && (tTeamFlags & UnitTargetTeam.ENEMY) === 0;
    const targetTeam: AiCastSpec["targetTeam"] = friendlyOnly
        ? "FRIENDLY"
        : behavior === "NO_TARGET" && Hints.STOCK_SELF_BUFF_VETO_MOD[abName] !== undefined
          ? "SELF"
          : "ENEMY";
    const aoeR = ab.GetAOERadius();
    const tier = friendlyOnly ? AiCastTier.SAVE_PURGE : isPoint || aoeR >= 240 ? AiCastTier.AOE_BUFF : AiCastTier.DPS;
    return {
        id: abName,
        isItem,
        tier,
        weight: T.tierWeights[tier as number],
        behavior,
        targetTeam,
        allyHpBelow: friendlyOnly ? 0.75 : undefined,
        minEnemiesNear: behavior === "NO_TARGET" ? 1 : undefined,
        aoeRadius: aoeR > 0 ? aoeR : behavior === "POINT" ? 300 : behavior === "NO_TARGET" ? 600 : undefined,
        checkLotus: isUnitTgt && !friendlyOnly ? true : undefined,
        checkLinken: isUnitTgt && !friendlyOnly ? true : undefined,
        dontCancelChannel: (beh & AbilityBehavior.DONT_CANCEL_CHANNEL) !== 0 ? true : undefined,
    };
}

function resolveCachedAbilityTag(ab: CDOTABaseAbility): number {
    const abIdx = ab.entindex() as number;
    if (abIdx <= 0 || abIdx > Core.MAX_ENTITY_TRAIT_SLOTS) return SpecTag.BLACKLISTED;
    let tag = T.abEntIdxToSpecId[abIdx];
    if (tag !== SpecTag.UNCACHED && T.abEntCacheRef[abIdx] === ab) return tag;

    Round.handle(abIdx);
    T.abEntCacheRef[abIdx] = ab;
    T.abToggleNextAt[abIdx] = 0;
    const abName = ab.GetAbilityName();
    if (abName === "" || abName.indexOf("special_bonus_") === 0 || abName === "attribute_bonus") {
        T.abEntIdxToSpecId[abIdx] = SpecTag.BLACKLISTED;
        return SpecTag.BLACKLISTED;
    }
    if (Hints.STOCK_PAIRED_SUB_ABILITIES[abName] === true) {
        T.abEntIdxToSpecId[abIdx] = SpecTag.PAIRED_SUB;
        return SpecTag.PAIRED_SUB;
    }
    if (Hints.AI_BLACKLIST_NAMES[abName] === true) {
        T.abEntIdxToSpecId[abIdx] = SpecTag.BLACKLISTED;
        return SpecTag.BLACKLISTED;
    }
    const orbKind = Hints.STOCK_AUTOCAST_ORBS[abName];
    if (orbKind !== undefined) {
        T.abEntOrbCode[abIdx] = orbKind === "HP" ? 2 : orbKind === "MANA" ? 1 : 0;
        T.abEntIdxToSpecId[abIdx] = SpecTag.AUTOCAST_ORB;
        return SpecTag.AUTOCAST_ORB;
    }
    const genIdx = AI_CAST_SPEC_INDEX_BY_NAME[abName];
    if (genIdx !== undefined) {
        T.abEntIdxToSpecId[abIdx] = genIdx;
        return genIdx;
    }
    let fbIdx = T.fallbackIdxByName[abName];
    if (fbIdx === undefined) {
        fbIdx = T.fallbackSpecs.length;
        T.fallbackSpecs.push(buildFallbackSpec(abName, ab));
        T.fallbackIdxByName[abName] = fbIdx;
    }
    tag = SpecTag.FALLBACK_BASE - fbIdx;
    T.abEntIdxToSpecId[abIdx] = tag;
    return tag;
}

export function resetAbSpecCache(): void {
    if (!IsServer()) return;
    for (let s = 0; s <= Core.MAX_ENTITY_TRAIT_SLOTS; s++) {
        T.abEntIdxToSpecId[s] = SpecTag.UNCACHED;
        T.abEntCacheRef[s] = undefined;
    }
    T.fallbackSpecs.length = 0;
    T.fallbackIdxByName = {};
    T.tierWeightsResolved = false;
}

export function notifyUnitAbilitiesChanged(entIdx: number): void {
    const k = entIdx as number;
    if (k >= 0 && k <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        Round.actor(k);
        T.unitActiveAbilityState[k] = 1;
        T.unitLastActiveProbeTick[k] = -99;
        T.unitLastCastTick[k] = -1;
        T.unitWave2CapMask[k] = -1;
        T.unitWave2CapRev[k] = -1;
        T.unitWave2CapRef[k] = undefined;
        UnitStateSoA.attackBridge[k] = undefined;
        KitDrivers.invalidateKitCapabilityMask(k);
        Dodge.invalidateDodgeCapabilityMask(k);
        const gRev = globalThis as unknown as { __otUnitAbilityRev?: Record<number, number> };
        const revMap = (gRev.__otUnitAbilityRev ??= {});
        revMap[k] = (revMap[k] ?? 0) + 1;
    }
}

export function invalidateCachedUnitHull(entIdx: number): void {
    const k = entIdx as number;
    if (k < 0) return;
    Core.invalidateCachedUnitHull(k);
    if (k <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        T.abEntIdxToSpecId[k] = SpecTag.UNCACHED;
        T.abEntCacheRef[k] = undefined;
        T.abToggleNextAt[k] = 0;
        T.unitActiveAbilityState[k] = -1;
        T.unitLastActiveProbeTick[k] = -99;
        T.unitLastStepTick[k] = -1;
        T.unitLastCastTick[k] = -1;
        T.reservedDisableUntil[k] = 0;
        T.linkenHoldTarget[k] = -1;
        T.linkenHoldSince[k] = 0;
        T.lastCastSpellAbEnt[k] = -1;
        T.invisRetreatNextAt[k] = 0;
        T.unitWave2CapMask[k] = -1;
        T.unitWave2CapRev[k] = -1;
        T.unitWave2CapRef[k] = undefined;
        ItemMicro.resetItemMicroUnitSlot(k);
        AbilityMicro.resetAbilityMicroUnitSlot(k);
        KitDrivers.resetKitDriverUnitSlot(k);
        Dodge.invalidateDodgeCapabilityMask(k);
        const gRev = globalThis as unknown as { __otUnitAbilityRev?: Record<number, number> };
        const revMap = (gRev.__otUnitAbilityRev ??= {});
        revMap[k] = (revMap[k] ?? 0) + 1;
    }
}

export function resetUnitTacticalAiState(): void {
    if (IsServer()) {
        const handles = Round.handles;
        for (let i = 0; i < handles.count; i++) {
            const h = handles.ids[i];
            T.abToggleNextAt[h] = 0;
            T.abEntCacheRef[h] = undefined;
            T.abEntIdxToSpecId[h] = SpecTag.UNCACHED;
        }
        const units = Round.actors;
        for (let i = 0; i < units.count; i++) {
            const s = units.ids[i];
            T.reservedDisableUntil[s] = 0;
            T.unitActiveAbilityState[s] = -1;
            T.unitLastActiveProbeTick[s] = -99;
            T.unitLastStepTick[s] = -1;
            T.unitLastCastTick[s] = -1;
            T.linkenHoldTarget[s] = -1;
            T.linkenHoldSince[s] = 0;
            T.lastCastSpellAbEnt[s] = -1;
            T.invisRetreatNextAt[s] = 0;
            T.unitWave2CapMask[s] = -1;
            T.unitWave2CapRev[s] = -1;
            T.unitWave2CapRef[s] = undefined;
        }
        T.rubickCastAbSeen = {};
        T.rubickCastDistinctCount = 0;
        T.combatRoundStartTime = GameRules.GetGameTime();
        ItemMicro.resetAllItemMicroState();
        AbilityMicro.resetAllAbilityMicroState();
        KitDrivers.resetKitDriverState();
        Dodge.resetDodgeRoundState();
    }
    Core.clearTeamCache(Core.goodTeamCache);
    Core.clearTeamCache(Core.badTeamCache);
    Core.resetIausChaseState();
    Nav.resetSmallGridNavState();
    Nav.resetSmallGridTimingState();
    if (IsServer()) Round.finishReset();
}

/**
 * Initializes the tactical AI and small-grid navigation bounds for a flat CHC arena fight.
 */
export function initSmallGridCombatArena(origin: Vector, halfX: number, halfY: number): void {
    Core.setUnitAiArenaBounds(origin.x, origin.y, halfX, halfY);
    Nav.setSmallGridArenaBounds(origin.x, origin.y, halfX, halfY, origin.z);
    resetUnitTacticalAiState();
}

if (IsServer()) {
    registerHullInvalidateHook((entIdx: number) => invalidateCachedUnitHull(entIdx));
}

export function reserveDisableWindow(entIdx: number, untilTime: number): void {
    if (entIdx < 0 || entIdx > Core.MAX_ENTITY_TRAIT_SLOTS) return;
    if (untilTime > (T.reservedDisableUntil[entIdx] ?? 0)) {
        Round.actor(entIdx);
        T.reservedDisableUntil[entIdx] = untilTime;
    }
}

export function setRoundKeystoneContext(combatStartTime: number, cmdEntIdx: number, keystoneFlags: number): void {
    if (combatStartTime > 0) {
        T.combatRoundStartTime = combatStartTime;
    }
    T.cmdEntIdx = cmdEntIdx;
    T.cmdKeystoneFlags = keystoneFlags;
    ItemMicro.setItemMicroKeystoneContext(cmdEntIdx, keystoneFlags);
}

export function beginUnitAiCombatTick(goodUnits: readonly CDOTA_BaseNPC[], badUnits: readonly CDOTA_BaseNPC[]): void {
    Core.advanceUnitAiTickSeq();
    const now = GameRules.GetGameTime();
    if (T.combatRoundStartTime <= 0 || now < T.combatRoundStartTime) T.combatRoundStartTime = now;
    const goodObs = W2_MAPS.findFirstAliveObserver(goodUnits);
    const badObs = W2_MAPS.findFirstAliveObserver(badUnits);
    Core.populateTeamCache(Core.goodTeamCache, goodUnits, badObs);
    Core.populateTeamCache(Core.badTeamCache, badUnits, goodObs);
    Core.beginCoreSteeringTick(now);
    KitDrivers.stepTrackedWardsAndSummonsTick(Core.goodTeamCache, Core.badTeamCache, now);
}

function isCastableAndAffordable(
    caster: CDOTA_BaseNPC,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    curMana: number,
    isChanneling: boolean,
    now: number,
): boolean {
    if (ab.IsPassive() || ab.IsHidden() || !ab.IsActivated()) return false;
    const abLevel = !spec.isItem ? ab.GetLevel() : 1;
    if (!spec.isItem && abLevel <= 0) return false;
    // Strict C++ `DONT_CANCEL_CHANNEL` requirement: NEVER let `spec.dontCancelChannel` cancel `Black Hole`/`Death Ward`/`Fiend's Grip`/`Starforge`!
    if (isChanneling && (beh & AbilityBehavior.DONT_CANCEL_CHANNEL) === 0) return false;
    if (spec.isItem) {
        const item = ab as CDOTA_Item;
        if (Tw.isEquipmentMuted(item, caster)) return false;
        if (W2_MAPS.CHARGE_GATED_ITEMS[spec.id] === true && item.GetCurrentCharges() <= 0) return false;
    } else if (caster.IsSilenced() && (beh & AbilityBehavior.IGNORE_SILENCE) === 0) {
        return false;
    }
    if (!ab.IsCooldownReady() || ab.GetCooldownTimeRemaining() > 0) return false;
    if (spec.id === "ot_lone_druid_spirit_bear" && !canCastSpiritBear(caster, ab)) return false;
    const abIdx = ab.entindex() as number;
    if ((beh & AbilityBehavior.TOGGLE) !== 0 && abIdx > 0 && abIdx <= Core.MAX_ENTITY_TRAIT_SLOTS && now < (T.abToggleNextAt[abIdx] ?? 0)) {
        return false;
    }
    const ext = ab as CDOTABaseAbility & {
        GetMaxAbilityCharges?: (level: number) => number;
        GetCurrentAbilityCharges?: () => number;
    };
    if (typeof ext.GetMaxAbilityCharges === "function" && typeof ext.GetCurrentAbilityCharges === "function") {
        const lvlIdx = spec.isItem ? math.max(0, ab.GetLevel() - 1) : math.max(0, abLevel - 1);
        if (ext.GetMaxAbilityCharges(lvlIdx) > 0 && ext.GetCurrentAbilityCharges() <= 0) return false;
    }
    if (spec.behavior === "TOGGLE" && ab.GetToggleState()) return true;
    if (!ab.IsFullyCastable() || !ab.IsOwnersManaEnough() || curMana < Core.getEffManaCost(ab)) return false;
    if (spec.id === "troll_warlord_battle_trance" && caster.HasModifier("modifier_ot_overhaul_troll_free_trance")) {
        return false;
    }
    const vetoMod = Hints.STOCK_SELF_BUFF_VETO_MOD[spec.id];
    return vetoMod === undefined || !caster.HasModifier(vetoMod);
}

export function hasEffectiveScepter(u: CDOTA_BaseNPC): boolean {
    return u.HasScepter() || u.HasModifier("modifier_item_ultimate_scepter_consumed");
}

function canUnitTargetCleanly(
    caster: CDOTA_BaseNPC,
    ab: CDOTABaseAbility,
    abId: string,
    target: CDOTA_BaseNPC | undefined,
): target is CDOTA_BaseNPC {
    if (
        target === undefined || target.IsNull() || !target.IsAlive() ||
        target.IsOutOfGame() || target.IsInvulnerable() || target.IsUnselectable()
    ) {
        return false;
    }
    const tEntIdx = target.entindex() as number;
    // Strict Hero-Only Ability Gate (`CM*`, `EB*`, Neutral Gauntlet ONLY — never waste on regular `EC*` creeps):
    if (HERO_ONLY_TARGET_ABILITIES[abId] === true && !isHeroTargetEligible(target, tEntIdx)) {
        return false;
    }
    // Mirror `ExecuteOrderFilter` `BLOCKED_BOSS_TARGET_SPELLS` rejection on Bosses/Leaders/`PERSISTENT` units (`0` silently dropped loop orders!):
    if (
        Hints.BLOCKED_BOSS_TARGET_SPELLS[abId] === true &&
        (hasUnitFlag(
            tEntIdx,
            UnitFlag.PERSISTENT |
                UnitFlag.IS_COMMANDER |
                UnitFlag.IS_CAPTAIN |
                UnitFlag.IS_ENEMY_LEADER,
        ) ||
            target.IsAncient())
    ) {
        return false;
    }
    if (abId === "tiny_toss" && (target.IsOther() || target.IsBuilding())) return false;
    if (target === caster && Hints.CANT_SELF_TARGET_SPELLS[abId] === true) return false;
    const casterTeam = caster.GetTeamNumber();
    const targetTeam = target.GetTeamNumber();
    if (targetTeam !== casterTeam && !caster.CanEntityBeSeenByMyTeam(target)) return false;
    if (target !== caster && targetTeam === casterTeam) {
        if (abId === "earth_spirit_geomagnetic_grip" && !caster.HasModifier("modifier_item_aghanims_shard")) return false;
        if (
            !hasEffectiveScepter(caster) &&
            (abId === "weaver_time_lapse" ||
                abId === "slark_depth_shroud" ||
                abId === "pangolier_shield_crash" ||
                abId === "dark_willow_shadow_realm")
        ) {
            return false;
        }
    }
    const tTeam = ab.GetAbilityTargetTeam();
    const tType = ab.GetAbilityTargetType();
    if (tTeam !== UnitTargetTeam.NONE && tTeam !== UnitTargetTeam.CUSTOM && tType !== UnitTargetType.NONE) {
        if (UnitFilter(target, tTeam, tType, ab.GetAbilityTargetFlags(), casterTeam) !== UnitFilterResult.SUCCESS) {
            return false;
        }
    }
    const maybeLua = ab as CDOTABaseAbility & { CastFilterResultTarget?: (hTarget: CDOTA_BaseNPC) => UnitFilterResult };
    if (typeof maybeLua.CastFilterResultTarget === "function") {
        if (maybeLua.CastFilterResultTarget(target) !== UnitFilterResult.SUCCESS) return false;
    }
    return true;
}

function casterHasPurgableDebuff(
    caster: CDOTA_BaseNPC,
    casterSlowed: boolean,
    myCache: Core.TeamSpatialCache,
    myCacheIdx: number,
): boolean {
    const rooted = myCacheIdx >= 0 ? myCache.isRooted[myCacheIdx] : caster.IsRooted();
    const silenced = myCacheIdx >= 0 ? myCache.isSilenced[myCacheIdx] : caster.IsSilenced();
    if (rooted || silenced || casterSlowed) {
        return true;
    }
    const wdState = myCacheIdx >= 0 ? myCache.weakDispelState[myCacheIdx] : 0;
    if (wdState === 2 || (wdState === 0 && Core.hasHighValueWeakDispellableDebuff(caster))) {
        return true;
    }
    return (
        caster.HasModifier("mod_ot_u_status_injury") || caster.HasModifier("mod_ot_u_status_ice") ||
        caster.HasModifier("mod_ot_u_corrode_debuff") || caster.HasModifier("mod_ot_u_armor_shred") ||
        caster.HasModifier("mod_ot_u_break_debuff") || caster.HasModifier("mod_ot_u_orchid_soulburn")
    );
}

function manageAutocastOrb(ab: CDOTABaseAbility, orbCode: number, casterHpPct: number, curMana: number, manaRatio: number): void {
    const isOn = ab.GetAutoCastState();
    let wantOn = true;
    if (orbCode === 2) {
        wantOn = isOn ? casterHpPct > 0.22 : casterHpPct > 0.28;
    } else if (orbCode === 1) {
        const mc = Core.getEffManaCost(ab);
        wantOn = mc <= 0 || (curMana >= mc + Core.TACTICAL.orbManaReserve && (isOn ? manaRatio > 0.12 : manaRatio > 0.2));
    }
    if (isOn !== wantOn) {
        const c = ab.GetCaster();
        if (
            c !== undefined &&
            !c.IsNull() &&
            c.IsAlive() &&
            ab.GetLevel() > 0 &&
            (getSafeBehaviorBits(ab) & AbilityBehavior.AUTOCAST) !== 0
        ) {
            ab.ToggleAutoCast();
        }
    }
}

function insertSortedCandidate(count: number, ab: CDOTABaseAbility, spec: AiCastSpec, beh: number): number {
    const maxN = SpecTag.MAX_CANDS;
    const w = spec.weight;
    let n = count;
    if (n < maxN) {
        n += 1;
    } else if (w <= T.candSpec[maxN - 1]!.weight) {
        return count;
    }
    let pos = n - 1;
    while (pos > 0 && T.candSpec[pos - 1]!.weight < w) {
        T.candAb[pos] = T.candAb[pos - 1];
        T.candSpec[pos] = T.candSpec[pos - 1];
        T.candBeh[pos] = T.candBeh[pos - 1];
        pos -= 1;
    }
    T.candAb[pos] = ab;
    T.candSpec[pos] = spec;
    T.candBeh[pos] = beh;
    return n;
}

function resetWinnerScratch(ux: number, uy: number, uz: number): void {
    T.utility = W2_MAPS.MIN_CAST_UTILITY;
    T.tier = 0;
    T.ab = undefined;
    T.spec = undefined;
    T.order = UnitOrder.NONE;
    T.target = undefined;
    T.treeId = -1;
    T.x = ux;
    T.y = uy;
    T.z = uz;
    T.hasVecEnd = false;
    T.faceDirX = 0;
    T.faceDirY = 0;
    T.estTargetCi = -1;
    T.estTargetDmg = 0;
    T.zoneFamily = "";
    T.disableEntCount = 0;
    T.curBonusUtility = 0.0;
}

function prepareUnitWave2EvalContext(
    unit: CDOTA_BaseNPC,
    uKey: number,
    myCache: Core.TeamSpatialCache,
    myCacheIdx: number,
    hasInv: boolean,
    now: number,
): void {
    T.hourglassEscrowBonus = Tw.getRealityEscrowAmount(uKey) > 0 ? 0.45 : 0.0;
    T.hasEquippedMutators = OmgArbiter.hasAnyEquippedMutator(uKey);
    T.casterDebuffImmuneState = -1;
    T.casterLineSnared = OmgArbiter.hasArmedEnemySnare(unit) && !W2_MAPS.resolveCasterDebuffImmune();

    const w2Mask = W2_MAPS.resolveWave2CapMask(unit, uKey);
    T.casterHasThaumPrimed = (w2Mask & 2) !== 0 && unit.HasModifier("modifier_ot_innate_thaumaturgy_primed");
    if ((w2Mask & 4) !== 0) {
        const echoMod = unit.FindModifierByName("modifier_ot_innate_murmurwood_echo");
        const echoAb = echoMod !== undefined && !echoMod.IsNull() ? echoMod.GetAbility() : undefined;
        const echoReq =
            echoAb !== undefined && !echoAb.IsNull() ? math.floor(echoAb.GetSpecialValueFor("casts_required")) : 0;
        T.casterHasMurmurEchoReady = echoReq > 0 && echoMod!.GetStackCount() >= echoReq - 1;
    } else {
        T.casterHasMurmurEchoReady = false;
    }

    T.casterPurgeableHazardState = -1;

    const isCmd = uKey === T.cmdEntIdx;
    T.casterHasManaWard =
        (isCmd && (T.cmdKeystoneFlags & (1 << 3)) !== 0) || ((UnitStateSoA.legacyRelicFlags[uKey] ?? 0) & (1 << 3)) !== 0;
    T.casterHasRubickLegacy = isCmd && (T.cmdKeystoneFlags & (1 << 2)) !== 0;

    if (hasInv && unit.HasModifier("modifier_ot_tw_triumvirate_seal_passive")) {
        const stMod = unit.FindModifierByName("modifier_ot_tw_triumvirate_stance");
        T.casterTriCurStance = stMod !== undefined && !stMod.IsNull() ? stMod.GetStackCount() : 0;
    } else {
        T.casterTriCurStance = -1;
    }

    const curHp = myCacheIdx >= 0 ? math.max(1, myCache.hp[myCacheIdx]) : math.max(1, unit.GetHealth());
    const l12 = Core.computeProjected12sSpikeOnUnit(uKey, myCache, myCacheIdx, now);
    const lockCnt = myCacheIdx >= 0 ? myCache.lockAttackerCnt[myCacheIdx] : 0;
    const immStun = Core.hasImminentStunOnUnit(uKey, now);
    T.casterPreSpikeL12 = l12;
    T.casterPreSpikeLockCnt = lockCnt;
    T.casterPreSpikeImmStun = immStun;
    T.casterPreSpikeUrgent =
        (lockCnt >= 2 && (l12 >= 0.60 * curHp || (immStun && l12 >= 0.42 * curHp))) || l12 >= 0.88 * curHp;
}

function prepareCandidateWave2State(
    _unit: CDOTA_BaseNPC,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
): boolean {
    const id = spec.id;
    const mq = T.curMutQ;
    mq.idx = 0;
    mq.o02Primed = false;
    mq.o24Reserve = 0;
    mq.readyIcd = false;

    T.curBonusUtility = 0.0;
    T.curEffManaAxis = T.manaAxis;

    // 1. O33 Spatial Snare anti-self-trap on non-immune mobility spells:
    if (
        T.casterLineSnared &&
        (W2_MAPS.BLINK_LIKE_IDS[id] === true ||
            W2_MAPS.ROOT_BLOCKED_POINT_MOVER_IDS[id] === true ||
            id === "phantom_assassin_phantom_strike" ||
            id === "riki_blink_strike" ||
            (beh & AbilityBehavior.ROOT_DISABLES) !== 0)
    ) {
        return false;
    }

    // 2. Amp-before-nuke primer boost:
    if (T.hasReadyMagicPayoff && W2_MAPS.MAGIC_AMP_PRIMER_IDS[id] === true) {
        T.curBonusUtility += 0.95;
    }

    // 3. Mana Ward 22% MaxMana shield reserve against low-priority poke:
    if (
        T.casterHasManaWard &&
        spec.tier >= AiCastTier.DPS &&
        !spec.isDisable &&
        (Core.getIncomingBurstOnEnt(T.uKey, T.now) > 0 || T.casterHpPct <= 0.55)
    ) {
        if (T.curMana - Core.getEffManaCost(ab) < 0.22 * T.maxMana) {
            return false;
        }
    }

    if (!spec.isItem) {
        const abEnt = ab.entindex() as number;

        // A different spell ends the watch, even after the shield has appeared.
        // Leave the watched skill available if it is the only good option.
        if (T.now < (UnitStateSoA.edictWatchUntil[T.uKey] ?? 0) &&
            abEnt !== UnitStateSoA.edictWatchedAbility[T.uKey] && spec.tier === AiCastTier.DPS &&
            !spec.isDisable && !T.casterPreSpikeUrgent && !ab.IsToggle() &&
            !id.endsWith("_stop") && !id.endsWith("_cancel")) {
            T.curBonusUtility += 0.18;
        }

        // 5. Rubick Legacy (`KS_FLAG_RUBICK_LEGACY`): first-cast diversity bonus until 8 distinct spells:
        if (T.casterHasRubickLegacy && T.rubickCastDistinctCount < 8 && T.rubickCastAbSeen[id] !== true) {
            T.curBonusUtility += 0.26;
        }

        // 6. Triumvirate Seal stance rotation bonus:
        if (T.casterTriCurStance >= 0 && !ab.IsToggle()) {
            const nextSt = W2_MAPS.classifyTriumvirateStanceFast(ab, id);
            if (nextSt !== T.casterTriCurStance) {
                T.curBonusUtility += nextSt === 2 && T.casterHpPct <= 0.65 ? 0.34 : 0.22;
            }
        }

        // 7. Olden Innates (`thaumaturgy_weave`, `murmurwood_echo`):
        if (T.casterHasThaumPrimed) {
            const lastAb = T.lastCastSpellAbEnt[T.uKey] ?? -1;
            if (lastAb > 0) {
                T.curBonusUtility += abEnt === lastAb ? -0.38 : 0.30;
            }
        }
        if (T.casterHasMurmurEchoReady && abEnt === T.longestReadyBasicEnt) {
            T.curBonusUtility += 0.28;
        }

        // Paid attack and counter casts reserve this spell for their own event.
        if (T.hasEquippedMutators) {
            OmgArbiter.queryAbilityMutatorInto(T.uKey, ab, T.now, mq);
            if (mq.idx === 13 || mq.idx === 15) return false;
            if (mq.idx === 2 && mq.o02Primed) {
                T.curBonusUtility += 0.38;
            } else if (mq.idx === 17) {
                if (spec.tier > AiCastTier.SURVIVAL && T.casterHpPct < 0.16) return false;
            }
        }
    }

    return true;
}

function scoreTargetWave2Bonuses(
    cand: CDOTA_BaseNPC,
    eIdx: number,
    ci: number,
    id: string,
    reserveHit: number,
    distSq: number,
    effRange: number,
): number {
    let delta = 0.0;
    // Break spell priority against passive carries and bosses.
    if (W2_MAPS.BREAK_SPELL_IDS[id] === true && !cand.PassivesDisabled() && Core.hasHighValueBreakablePassive(eIdx)) {
        delta += 0.30;
    }

    const mq = T.curMutQ;
    const mIdx = mq.idx;
    if (reserveHit > 0) {
        delta += 0.16 + math.min(0.20, reserveHit / Core.TACTICAL.reserveHitScale);
    }
    if (mIdx === 0) return delta;

    const enemyCache = T.enemyCache;
    if (mIdx === 17) {
        if (enemyCache.isPriorityCaster[ci]) delta += 0.28;
    } else if (mIdx === 26) {
        if (!cand.HasModifier("modifier_ot_mutator_o26_soulbind") && cand.IsMoving()) delta += 0.25;
    } else if (mIdx === 28) {
        const frost = cand.FindModifierByName("modifier_ot_mutator_o28_rime");
        if ((frost && !frost.IsNull() && frost.GetStackCount() >= 2) ||
            cand.HasModifier("modifier_ot_mutator_o28_freeze")) delta += 0.35;
    } else if (mIdx === 29 && T.now >= UnitStateSoA.mutBurstReadyAt[eIdx]) {
        if (cand.HasModifier("modifier_ot_mutator_o17_blood_seal") ||
            cand.HasModifier("modifier_ot_tw_spirit_vessel_damage") ||
            cand.HasModifier("modifier_ot_tw_starforge_burn")) delta += 0.28;
    } else if (mIdx === 30 && cand.HasModifier("modifier_ot_mutator_o30_guillotine")) {
        delta += 0.30;
    } else if (mIdx === 31 && mq.readyIcd) {
        if (cand.HasModifier("modifier_ot_enrage_purge_canary")) delta += 0.30;
    } else if (mIdx === 34) {
        if (mq.readyIcd && AbilityMicro.isTargetInLockedTeamZone(cand, T.myTeam, enemyCache.x[ci], enemyCache.y[ci])) {
            return -999;
        }
        delta += 0.18 * math.min(1.0, math.sqrt(distSq) / math.max(150.0, effRange));
    }

    return delta;
}

function commitWinner(
    u: number,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    order: UnitOrder,
    castPoint: number,
    arrival: number,
): boolean {
    const escrowAdd =
        T.hourglassEscrowBonus > 0 && !spec.isItem && !spec.isDisable && spec.behavior !== "TOGGLE"
            ? T.hourglassEscrowBonus
            : 0.0;
    const effU = u + escrowAdd + T.curBonusUtility;
    if (effU <= T.utility) return false;
    T.utility = effU;
    T.tier = spec.tier;
    T.ab = ab;
    T.spec = spec;
    T.isItem = spec.isItem;
    T.beh = beh;
    T.order = order;
    T.target = undefined;
    T.treeId = -1;
    T.hasVecEnd = false;
    T.faceDirX = 0;
    T.faceDirY = 0;
    T.castPoint = castPoint;
    T.arrival = arrival;
    T.estTargetCi = -1;
    T.estTargetDmg = 0;
    T.zoneFamily = "";
    T.disableEntCount = 0;
    return true;
}

function resolveWalkableBlinkOrDashPoint(
    ux: number, uy: number, refZ: number, dirX: number, dirY: number, desiredDist: number, outPt: { x: number; y: number; z: number },
): boolean {
    for (let step = 0; step < 3; step++) {
        const d = desiredDist * (step === 0 ? 1.0 : step === 1 ? 0.72 : 0.45);
        if (d < 64.0) return false;
        const lx = Core.clampUnitArenaX(ux + dirX * d);
        const ly = Core.clampUnitArenaY(uy + dirY * d);
        if ((lx - ux) * (lx - ux) + (ly - uy) * (ly - uy) < 56.0 * 56.0) continue;
        if (Nav.queryArenaCellWalkableAndZ(lx, ly, refZ, 64.0)) {
            outPt.x = lx;
            outPt.y = ly;
            outPt.z = Nav.getArenaCellZ(lx, ly);
            return true;
        }
    }
    return false;
}

function scoreWalkableSummonCell(cx: number, cy: number, refZ: number, maxDz: number): number {
    if (!Nav.queryArenaCellWalkableAndZ(cx, cy, refZ, maxDz)) return -1;
    let score = Nav.getArenaCellClearance(cx, cy) >= 2 ? 4 : 0;
    if (Nav.getArenaCellWalkFlag(cx + 64.0, cy) === 1) score += 1;
    if (Nav.getArenaCellWalkFlag(cx - 64.0, cy) === 1) score += 1;
    if (Nav.getArenaCellWalkFlag(cx, cy + 64.0) === 1) score += 1;
    if (Nav.getArenaCellWalkFlag(cx, cy - 64.0) === 1) score += 1;
    return score;
}

function resolveWalkableSummonPoint(
    rawX: number,
    rawY: number,
    rawRefZ: number,
    ux: number,
    uy: number,
    uz: number,
    effRange: number,
    outPt: { x: number; y: number; z: number },
): boolean {
    const bx = Core.clampUnitArenaX(rawX);
    const by = Core.clampUnitArenaY(rawY);
    const baseWalk = Nav.getArenaCellWalkFlag(bx, by) === 1;
    const baseCellZ = Nav.getArenaCellZ(bx, by);
    const isAirborneRef = math.abs(rawRefZ - baseCellZ) > 72.0;
    const casterZ = Nav.getArenaCellWalkFlag(ux, uy) === 1 ? Nav.getArenaCellZ(ux, uy) : uz;
    const refZ = baseWalk ? baseCellZ : casterZ;
    const maxDz = isAirborneRef ? 144.0 : 72.0;

    const baseScore = scoreWalkableSummonCell(bx, by, refZ, maxDz);
    if (baseScore >= 8) {
        outPt.x = bx;
        outPt.y = by;
        outPt.z = baseCellZ;
        return true;
    }

    let bestScore = baseScore;
    let bestX = bx;
    let bestY = by;
    const maxRangeSq = (effRange + 24.0) * (effRange + 24.0);

    const toCastX = ux - bx;
    const toCastY = uy - by;
    const toCastLen = math.sqrt(toCastX * toCastX + toCastY * toCastY);
    const cDirX = toCastLen > 8.0 ? toCastX / toCastLen : 0.0;
    const cDirY = toCastLen > 8.0 ? toCastY / toCastLen : 0.0;

    const toOrigX = Core.getActiveArenaOriginX() - bx;
    const toOrigY = Core.getActiveArenaOriginY() - by;
    const toOrigLen = math.sqrt(toOrigX * toOrigX + toOrigY * toOrigY);
    const oDirX = toOrigLen > 8.0 ? toOrigX / toOrigLen : 1.0;
    const oDirY = toOrigLen > 8.0 ? toOrigY / toOrigLen : 0.0;

    for (let ring = 0; ring < 2; ring++) {
        const rad = ring === 0 ? 96.0 : 160.0;
        for (let p = 0; p < 2; p++) {
            const dx = p === 0 ? cDirX : oDirX;
            const dy = p === 0 ? cDirY : oDirY;
            if (dx === 0.0 && dy === 0.0) continue;
            const cx = Core.clampUnitArenaX(bx + dx * rad);
            const cy = Core.clampUnitArenaY(by + dy * rad);
            if ((cx - ux) * (cx - ux) + (cy - uy) * (cy - uy) > maxRangeSq) continue;
            const sc = scoreWalkableSummonCell(cx, cy, refZ, maxDz);
            if (sc > bestScore) {
                bestScore = sc;
                bestX = cx;
                bestY = cy;
                if (sc >= 8) {
                    outPt.x = bestX;
                    outPt.y = bestY;
                    outPt.z = Nav.getArenaCellZ(bestX, bestY);
                    return true;
                }
            }
        }
        for (let k = 0; k < 8; k++) {
            const cosA = W2_MAPS.SUMMON_PROBE_COS[k];
            const sinA = W2_MAPS.SUMMON_PROBE_SIN[k];
            const rx = oDirX * cosA - oDirY * sinA;
            const ry = oDirX * sinA + oDirY * cosA;
            const cx = Core.clampUnitArenaX(bx + rx * rad);
            const cy = Core.clampUnitArenaY(by + ry * rad);
            if ((cx - ux) * (cx - ux) + (cy - uy) * (cy - uy) > maxRangeSq) continue;
            const sc = scoreWalkableSummonCell(cx, cy, refZ, maxDz);
            if (sc > bestScore) {
                bestScore = sc;
                bestX = cx;
                bestY = cy;
                if (sc >= 8) {
                    outPt.x = bestX;
                    outPt.y = bestY;
                    outPt.z = Nav.getArenaCellZ(bestX, bestY);
                    return true;
                }
            }
        }
    }

    // Only fall back to caster's feet when no walkable cell exists near (bx, by) AND caster is already within 220u:
    if (bestScore < 0 && (ux - bx) * (ux - bx) + (uy - by) * (uy - by) <= 220.0 * 220.0) {
        const selfSc = scoreWalkableSummonCell(ux, uy, refZ, maxDz);
        if (selfSc >= 0) {
            bestScore = selfSc;
            bestX = ux;
            bestY = uy;
        }
    }
    if (bestScore < 0) return false;
    outPt.x = bestX;
    outPt.y = bestY;
    outPt.z = Nav.getArenaCellZ(bestX, bestY);
    return true;
}

function resolveCastRange(ab: CDOTABaseAbility, spec: AiCastSpec, beh: number, castBonus: number): number {
    if (spec.id === "kez_shodo_sai") return spec.aoeRadius ?? 210;
    const raw = ab.GetCastRange(Core.ZERO_VEC, undefined);
    if (raw > 0) return math.min(2500, math.max(150, raw)) + castBonus;
    if (
        spec.aoeRadius !== undefined &&
        spec.aoeRadius > 0 &&
        (beh & AbilityBehavior.POINT) === 0 &&
        (beh & AbilityBehavior.UNIT_TARGET) === 0
    ) {
        return spec.aoeRadius;
    }
    return (spec.isItem ? 600 : 650) + castBonus;
}

function estimateSpellOrItemRawDmg(ab: CDOTABaseAbility, spec: AiCastSpec): number {
    if (spec.isItem) {
        return spec.id === "item_ot_tw_dagon_5" || spec.id.indexOf("item_dagon") === 0
            ? ItemMicro.estimateDagonRawDamage(ab, spec.id) : 0;
    }
    const uSpec = Hints.getUnitAbilitySpec(spec.id);
    if (uSpec !== undefined) {
        return uSpec.vals["damage"] ?? uSpec.vals["base_dmg"] ?? uSpec.vals["init_dmg"] ?? Core.TACTICAL.hazardDamage;
    }
    const d = readAbilityDamage(ab, spec.id);
    return d > 0 ? d : Core.TACTICAL.spellBaseDamage + ab.GetLevel() * Core.TACTICAL.spellDamagePerRank;
}

function evalToggleCandidate(ab: CDOTABaseAbility, spec: AiCastSpec, beh: number): void {
    const unit = T.curUnit!;
    const isOn = ab.GetToggleState();
    const id = spec.id;
    const ux = T.ux;
    const uy = T.uy;
    const curMana = T.curMana;
    const manaRatio = T.manaRatio;
    const hpPct = T.casterHpPct;
    let wantOn = isOn;

    if (id === "muerta_gunslinger" || id === "phantom_lancer_phantom_edge") {
        wantOn = true;
    } else if (id === "ot_mars_bulwark") {
        wantOn = T.nearestDistSq <= (isOn ? 1550 * 1550 : 1400 * 1400);
    } else if (id === "medusa_split_shot") {
        wantOn = Core.countCachedUnitsNearPoint(T.enemyCache, ux, uy, isOn ? 880 : 815) >= 2;
    } else if (id === "troll_warlord_switch_stance") {
        // Melee stance (`ON` / `modifier_troll_warlord_berserkers_rage`) when `<= 310u` or low-HP armor need; Ranged when `> 380u`:
        const inMeleeStance = isOn || unit.HasModifier("modifier_troll_warlord_berserkers_rage");
        wantOn = inMeleeStance
            ? T.nearestDistSq <= 380 * 380 || (hpPct < 0.52 && T.nearestDistSq <= 550 * 550)
            : T.nearestDistSq <= 310 * 310 || (hpPct < 0.45 && T.nearestDistSq <= 500 * 500);
        if (inMeleeStance === wantOn) return;
    } else if (id === "leshrac_pulse_nova") {
        const near = Core.countCachedUnitsNearPoint(T.enemyCache, ux, uy, isOn ? 625 : 515);
        wantOn = isOn ? manaRatio > 0.18 && curMana >= Core.TACTICAL.pulseNovaSustainMana && near >= 1 : manaRatio > 0.26 && curMana >= Core.TACTICAL.pulseNovaStartMana && near >= 1;
    } else if (id === "pudge_rot") {
        const near = Core.countCachedUnitsNearPoint(T.enemyCache, ux, uy, isOn ? 305 : 250);
        wantOn = isOn ? hpPct > 0.24 && near >= 1 : hpPct > 0.3 && near >= 1;
    } else if (id === "medusa_mana_shield") {
        const near = Core.countCachedUnitsNearPoint(T.enemyCache, ux, uy, 800);
        wantOn = isOn ? manaRatio > 0.12 && near >= 1 : manaRatio > 0.25 && near >= 1;
    }

    if (wantOn === isOn && id !== "troll_warlord_switch_stance") return;
    if (wantOn && (!ab.IsFullyCastable() || !ab.IsOwnersManaEnough() || curMana < Core.getEffManaCost(ab))) return;
    commitWinner(spec.weight * 0.92, ab, spec, beh, UnitOrder.CAST_TOGGLE, 0, 0);
}

function evalTreeCandidate(ab: CDOTABaseAbility, spec: AiCastSpec, beh: number, effRange: number): void {
    const unit = T.curUnit!;
    const ux = T.ux;
    const uy = T.uy;
    const uz = T.uz;
    if (spec.id === "tiny_tree_grab" && unit.HasModifier("modifier_tiny_tree_grab")) return;
    if (spec.id === "monkey_king_tree_dance") {
        if (unit.HasModifier("modifier_monkey_king_bounce_perch") || unit.HasModifier("modifier_monkey_king_tree_dance")) {
            return;
        }
        const psAb = unit.FindAbilityByName("monkey_king_primal_spring");
        if (psAb === undefined || psAb.IsNull() || psAb.GetLevel() <= 0 || psAb.GetCooldownTimeRemaining() > 0.5) {
            return;
        }
    }
    const cp = math.max(0, ab.GetCastPoint());
    if ((beh & AbilityBehavior.POINT) !== 0) {
        const nCi = T.nearestCi;
        if (nCi < 0) return;
        const tx = T.enemyCache.x[nCi];
        const ty = T.enemyCache.y[nCi];
        if ((tx - ux) * (tx - ux) + (ty - uy) * (ty - uy) > (effRange + 80) * (effRange + 80)) return;
        if (commitWinner(spec.weight * Core.iausCompensate(0.82 * T.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp)) {
            T.x = tx;
            T.y = ty;
            T.z = T.enemyCache.z[nCi];
        }
        return;
    }
    // Submaps have `0` static `ent_dota_tree` (`AGENTS.md` §2); skip `GridNav.GetAllTreesAroundPoint` unless dynamic trees (`Sprout`) exist!
    if (!AbilityMicro.areDynamicTreesActive(T.now)) return;
    const trees = GridNav.GetAllTreesAroundPoint(Core.getScratchOrderVec(ux, uy, uz), math.min(550, effRange + 80), true);
    if (trees.length <= 0) return;
    let bestTree = trees[0];
    let bestDSq = 1e15;
    for (let i = 0; i < trees.length; i++) {
        const tp = trees[i].GetAbsOrigin();
        const dSq = (tp.x - ux) * (tp.x - ux) + (tp.y - uy) * (tp.y - uy);
        if (dSq < bestDSq) {
            bestDSq = dSq;
            bestTree = trees[i];
        }
    }
    if (commitWinner(spec.weight * Core.iausCompensate(0.84 * T.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_TARGET_TREE, cp, cp)) {
        T.treeId = GetTreeIdForEntityIndex(bestTree.entindex());
    }
}

function evalNoTargetCandidate(ab: CDOTABaseAbility, spec: AiCastSpec, beh: number, effRange: number): void {
    const unit = T.curUnit!;
    const id = spec.id;
    const ux = T.ux;
    const uy = T.uy;
    const uz = T.uz;
    const enemyCache = T.enemyCache;
    const nearDSq = T.nearestDistSq;
    const nearCi = T.nearestCi;
    if (id === "item_flicker" && unit.IsRooted()) return;
    if (id === "item_ninja_gear" && (nearDSq <= 1060 * 1060 || nearDSq > 2600 * 2600)) return;
    if (id === "ogre_seal_flop" && (unit.IsRooted() || !unit.HasMovementCapability())) return;
    if (id === "ot_bex_howling_mass" && W2_MAPS.hasHealthyBoggLimit(T.uKey)) return;

    const castPoint = spec.isItem ? 0.0 : math.max(0, ab.GetCastPoint());

    if (spec.targetTeam === "FRIENDLY") {
        const healRad = spec.aoeRadius !== undefined && spec.aoeRadius > 0 ? spec.aoeRadius : 900;
        const casterIsHero =
            T.myCacheIdx >= 0
                ? T.myCache.isCommander[T.myCacheIdx] || T.myCache.isHeroTargetEligible[T.myCacheIdx]
                : isHeroTargetEligible(unit, T.uKey);
        const lowNear = math.min(
            T.casterHpPct,
            casterIsHero
                ? Core.getLowestHeroAllyHpPctNearPoint(T.myCache, ux, uy, healRad)
                : Core.getLowestAllyHpPctNearPoint(T.myCache, ux, uy, healRad),
        );
        const gate = spec.allyHpBelow ?? spec.selfHpBelow ?? 0.72;
        const urgentTtd = Core.getIncomingBurstOnEnt(T.uKey, T.now) * W2_MAPS.SAVE_TTD_SEC >= unit.GetHealth() * 0.85;
        if (!urgentTtd && lowNear > gate && (spec.selfHpBelow === undefined || T.casterHpPct > spec.selfHpBelow)) return;
        const urgency = urgentTtd ? 0.98 : math.min(1.0, 0.76 + math.max(0, gate - lowNear) * 0.7);
        const scepPoint =
            spec.targetPosOverride === true &&
            hasEffectiveScepter(unit) &&
            (beh & AbilityBehavior.POINT) !== 0 &&
            Nav.queryArenaCellWalkableAndZ(ux, uy, uz, 64.0);
        const ord = scepPoint ? UnitOrder.CAST_POSITION : UnitOrder.CAST_NO_TARGET;
        if (ord === UnitOrder.CAST_NO_TARGET && (beh & AbilityBehavior.NO_TARGET) === 0) return;
        if (commitWinner(spec.weight * Core.iausCompensate(urgency * T.manaAxis, 2), ab, spec, beh, ord, castPoint, castPoint) && scepPoint) {
            T.x = ux;
            T.y = uy;
            T.z = uz;
        }
        return;
    }

    const rawAoeR = spec.aoeRadius !== undefined && spec.aoeRadius > 0 ? spec.aoeRadius : 0;
    const aoeR = rawAoeR > 0 ? rawAoeR : 0;
    const minNear = spec.minEnemiesNear ?? (spec.targetTeam === "ENEMY" ? 1 : 0);
    const disChan = W2_MAPS.classifyDisableChannel(id, spec.isDisable === true);
    const recordDisableHits = disChan === 1 || disChan === 2 || disChan === 3;

    if (spec.targetPosOverride === true && hasEffectiveScepter(unit) && (beh & AbilityBehavior.POINT) !== 0) {
        if (id === "earthshaker_enchant_totem" && unit.IsRooted()) {
            if ((beh & AbilityBehavior.NO_TARGET) === 0) {
                if ((beh & AbilityBehavior.UNIT_TARGET) !== 0 && Core.countCachedUnitsNearPoint(enemyCache, ux, uy, 300) >= 1) {
                    if (commitWinner(spec.weight * Core.iausCompensate(0.76 * T.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_TARGET, castPoint, castPoint)) {
                        T.target = unit;
                    }
                }
                return;
            }
        } else {
            const scepRad = aoeR > 0 ? aoeR : 320;
            const othW = spec.tier <= AiCastTier.DISABLE_INTERRUPT ? 0.0 : 0.15;
            const cRes = Core.solveBestCircleAoE(
                ux, uy, uz, enemyCache, scepRad, effRange, spec.isDisable === true,
                castPoint, T.now, T.reservedDisableUntil, 0, undefined, othW,
            );
            if (!cRes.found || cRes.hits < math.max(1, minNear)) return;
            let lx = cRes.x;
            let ly = cRes.y;
            let lz = cRes.z;
            if (!Nav.queryArenaCellWalkableAndZ(lx, ly, lz, 64.0)) {
                const dx = lx - ux;
                const dy = ly - uy;
                const dist = math.max(1.0, math.sqrt(dx * dx + dy * dy));
                if (!resolveWalkableBlinkOrDashPoint(ux, uy, lz, dx / dist, dy / dist, math.min(effRange, dist), T.blinkScratch)) {
                    return;
                }
                lx = T.blinkScratch.x;
                ly = T.blinkScratch.y;
                lz = T.blinkScratch.z;
            } else {
                lz = Nav.getArenaCellZ(lx, ly);
            }
            if ((lx - ux) * (lx - ux) + (ly - uy) * (ly - uy) > (effRange + 16.0) * (effRange + 16.0)) return;
            const sScore = math.min(1.0, 0.66 + 0.15 * cRes.score);
            const sUtil = spec.weight * (spec.tier === AiCastTier.SURVIVAL ? sScore : Core.iausCompensate(sScore * T.manaAxis, 2));
            if (commitWinner(sUtil, ab, spec, beh, UnitOrder.CAST_POSITION, castPoint, castPoint)) {
                T.x = lx;
                T.y = ly;
                T.z = lz;
                if (spec.isDisable) W2_MAPS.copyDisableHits(Core.outAoEHitCount, Core.outAoEHitEntIndices);
            }
            return;
        }
    }

    if ((beh & AbilityBehavior.NO_TARGET) === 0) return;

    let hits = 0;
    let unstunned = 0;
    let chanHits = 0;
    const allowEggHit = spec.targetTeam === "SELF" && !spec.isDisable && Core.shouldAllInSupernovaEgg(T.myTeam);
    if (aoeR > 0 || minNear > 0) {
        const checkR = aoeR > 0 ? aoeR : 680;
        for (let i = 0; i < Core.localEnemyCount; i++) {
            const ci = Core.localCacheIdx[i];
            const effR = checkR + (enemyCache.hull[ci] ?? 0);
            if (Core.localDistSq[i] <= effR * effR) {
                const def = Core.getTargetDefenseFlags(enemyCache, ci);
                if (enemyCache.isOther[ci] && !(allowEggHit && (def & Core.TargetDefenseFlag.SUPERNOVA_EGG) !== 0)) continue;
                if (spec.targetTeam === "ENEMY") {
                    if (!spec.piercesBkb && (def & Core.TargetDefenseFlag.MAGIC_IMMUNE) !== 0) continue;
                    if (!spec.isDisable && (def & Core.TargetDefenseFlag.BORROWED_TIME) !== 0) continue;
                }
                const eIdx = enemyCache.entIdx[ci];
                if (recordDisableHits && hits < SpecTag.MAX_CANDS) Core.outAoEHitEntIndices[hits] = eIdx;
                hits += 1;
                if (disChan === 2) {
                    const cand = enemyCache.ent[ci];
                    const silRem = ItemMicro.getReservedSilenceUntil(eIdx) - T.now;
                    if (cand !== undefined && !cand.IsSilenced() && !cand.IsHexed() && silRem <= castPoint + 0.35) {
                        unstunned += 1;
                        if (enemyCache.isChanneling[ci]) chanHits += 1;
                    }
                } else if (disChan === 3) {
                    const cand = enemyCache.ent[ci];
                    const resUntil = eIdx >= 0 && eIdx <= Core.MAX_ENTITY_TRAIT_SLOTS ? (T.reservedDisableUntil[eIdx] ?? 0) : 0;
                    const dRem = math.max(enemyCache.disableRem[ci], math.max(resUntil - T.now, ItemMicro.getReservedDisarmUntil(eIdx) - T.now));
                    if (cand !== undefined && !cand.IsDisarmed() && !cand.IsHexed() && dRem <= castPoint + 0.45) {
                        unstunned += 1;
                    }
                } else {
                    const resUntil = eIdx >= 0 && eIdx <= Core.MAX_ENTITY_TRAIT_SLOTS ? (T.reservedDisableUntil[eIdx] ?? 0) : 0;
                    if (math.max(enemyCache.disableRem[ci], resUntil - T.now) <= castPoint + 0.15) {
                        unstunned += 1;
                        if (enemyCache.isChanneling[ci]) chanHits += 1;
                    }
                }
            }
        }
        if (id === "ot_bex_shriek") {
            const boggHits = W2_MAPS.countEnemiesNearBoggClonesForShriek(T.uKey, enemyCache, checkR);
            if (boggHits > 0) {
                hits += boggHits;
            }
        }
        if (hits < math.max(1, minNear) || (spec.isDisable && unstunned < 1)) {
            const bypassSelfThreatGate =
                !spec.isDisable &&
                spec.targetTeam === "SELF" &&
                spec.tier <= AiCastTier.SAVE_PURGE &&
                id !== "item_satanic" &&
                id !== "item_ot_tw_satanic" &&
                (T.casterPreSpikeUrgent ||
                    W2_MAPS.resolveCasterHasPurgeableHazard() ||
                    (T.myCacheIdx >= 0 &&
                        (T.myCache.focusDps15s[T.myCacheIdx] > 0 || T.myCache.lockAttackerCnt[T.myCacheIdx] > 0)) ||
                    (T.nearestCi >= 0 && T.nearestDistSq <= 1400 * 1400 && T.casterHpPct <= (spec.selfHpBelow ?? 0.70)));
            if (!bypassSelfThreatGate) return;
        }
    } else if (
        nearDSq > 1200 * 1200 &&
        spec.tier > AiCastTier.SURVIVAL &&
        !(allowEggHit && Core.getAllInEggDistSq(T.myTeam, ux, uy) <= 1200 * 1200)
    ) {
        return;
    }

    let score = 0.8;
    if (spec.selfHpBelow !== undefined) {
        score = math.min(1.0, 0.82 + math.max(0, spec.selfHpBelow - T.casterHpPct) * 0.8);
    } else if (hits > 0) {
        score = math.min(1.0, 0.66 + 0.15 * (spec.isDisable ? unstunned : hits) + (spec.stopChannel && chanHits > 0 ? 0.24 : 0));
    }
    const u = spec.weight * (spec.tier === AiCastTier.SURVIVAL ? score : Core.iausCompensate(score * T.manaAxis, 2));
    if (!commitWinner(u, ab, spec, beh, UnitOrder.CAST_NO_TARGET, castPoint, castPoint)) return;

    if ((id === "shredder_flamethrower" || id === "kez_echo_slash") && nearCi >= 0) {
        T.faceDirX = enemyCache.x[nearCi] - ux;
        T.faceDirY = enemyCache.y[nearCi] - uy;
    }
    if (recordDisableHits && hits > 0) W2_MAPS.copyDisableHits(hits, Core.outAoEHitEntIndices);
}

function tryEvalBexEldritchGraspTarget(
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
    castPoint: number,
): boolean {
    const unit = T.curUnit!;
    const enemyCache = T.enemyCache;
    if (enemyCache.count <= 0) return false;
    const rawTentRange = ab.GetSpecialValueFor("tentacle_range");
    const tentacleRange = (rawTentRange > 0 ? rawTentRange : 475);
    const searchRad = effRange + T.casterHull + 120;
    const allies = FindUnitsInRadius(
        T.myTeam,
        Core.getScratchOrderVec(T.ux, T.uy, T.uz),
        undefined,
        searchRad,
        UnitTargetTeam.FRIENDLY,
        UnitTargetType.HERO + UnitTargetType.BASIC + UnitTargetType.OTHER,
        UnitTargetFlags.NONE,
        FindOrder.ANY,
        false,
    );
    const skipAllyMask =
        UnitFlag.OMG_PROXY | UnitFlag.DEFEATED | UnitFlag.BANISHED;
    let bestCand: CDOTA_BaseNPC | undefined;
    let bestScore = -1;
    for (let i = 0; i < allies.length; i++) {
        const cand = allies[i];
        if (cand === undefined || cand.IsNull() || !cand.IsAlive() || cand.IsBuilding()) continue;
        if (cand !== unit && hasUnitFlag(cand.entindex() as number, skipAllyMask)) continue;
        if (cand.HasModifier("modifier_bex_eldritch_grasp")) continue;
        if (!canUnitTargetCleanly(unit, ab, spec.id, cand)) continue;
        const cp = cand.GetAbsOrigin();
        const dx = cp.x - T.ux;
        const dy = cp.y - T.uy;
        const reach = effRange + T.casterHull + cand.GetHullRadius() + 25;
        if (dx * dx + dy * dy > reach * reach) continue;
        const nearSelfCnt = Core.countCachedUnitsNearPoint(enemyCache, cp.x, cp.y, tentacleRange);
        const boggMirrorCnt =
            cand === unit ? W2_MAPS.countEnemiesNearUngraspedBoggClones(T.uKey, enemyCache, tentacleRange) : 0;
        const nearCnt = nearSelfCnt + boggMirrorCnt;
        if (nearCnt < 1) continue;
        const cName = cand.GetUnitName();
        const isPriorityCarrier =
            cand === unit ||
            cName === "npc_ot_bex_bogg_shuggoth" ||
            cName === "npc_dota_bex_cosmic_horror" ||
            cName === "npc_dota_bex_cosmic_horror_lesser" ||
            cName === "npc_dota_bex_tendril";
        const leaderBonus = W2_MAPS.hasLeaderNearPoint(enemyCache, cp.x, cp.y, tentacleRange) ? 0.22 : 0;
        const selfTie = cand === unit ? 0.04 : 0;
        const score = math.min(1.0, 0.56 + 0.14 * nearCnt + leaderBonus + (isPriorityCarrier ? 0.08 : 0) + selfTie);
        if (score > bestScore) {
            bestScore = score;
            bestCand = cand;
        }
    }
    if (bestCand === undefined) return false;
    const u = spec.weight * Core.iausCompensate(bestScore * T.manaAxis, 2);
    if (commitWinner(u, ab, spec, beh, UnitOrder.CAST_TARGET, castPoint, castPoint)) {
        T.target = bestCand;
    }
    return true;
}

function tryEvalFriendlyUnitTarget(
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
    castPoint: number,
): boolean {
    const unit = T.curUnit!;
    const id = spec.id;
    if (id === "bex_eldritch_grasp") {
        return tryEvalBexEldritchGraspTarget(ab, spec, beh, effRange, castPoint);
    }
    const myCache = T.myCache;
    const enemyCache = T.enemyCache;
    const hpGate = spec.allyHpBelow ?? spec.selfHpBelow ?? 1.0;
    const allInEgg = Core.shouldAllInSupernovaEgg(T.myTeam);
    const role =
        spec.tier === AiCastTier.SURVIVAL || (hpGate <= 0.42 && spec.tier === AiCastTier.SAVE_PURGE)
            ? "SAVE"
            : spec.tier === AiCastTier.SAVE_PURGE
              ? id === "legion_commander_press_the_attack" ||
                id === "abaddon_aphotic_shield" ||
                id === "omniknight_martyr" ||
                id === "item_lotus_orb" ||
                (id === "item_solar_crest" && allInEgg)
                  ? "PURGE_SHIELD"
                  : "HEAL"
              : id === "keeper_of_the_light_chakra_magic"
                ? "MANA_RESTORE"
                : "COMBAT_BUFF";
    const allowSelf = Hints.CANT_SELF_TARGET_SPELLS[id] !== true && !(id === "item_solar_crest" && allInEgg && T.casterHpPct > 0.78);
    const vetoMod = Hints.ALLY_BUFF_VETO_MOD[id] ?? Hints.STOCK_SELF_BUFF_VETO_MOD[id];
    const requireHeroOnly = HERO_ONLY_TARGET_ABILITIES[id] === true || id === "item_wind_waker";
    const fIdx = Core.findBestFriendlyTargetInRange(
        T.ux, T.uy, T.casterHull, T.uKey, myCache, enemyCache, effRange, role, hpGate,
        allowSelf, vetoMod, requireHeroOnly,
    );
    if (fIdx < 0) return false;
    const allyCand = myCache.ent[fIdx];
    const aEntIdx = myCache.entIdx[fIdx];
    const ttdUrgent = Core.getIncomingBurstOnEnt(aEntIdx, T.now) * W2_MAPS.SAVE_TTD_SEC >= myCache.hp[fIdx] * 0.85;
    const selfGateOk =
        ttdUrgent || allyCand !== unit || spec.selfHpBelow === undefined || T.casterHpPct <= spec.selfHpBelow || role === "PURGE_SHIELD";
    const fleeOk = !spec.fleeing || (allyCand !== undefined && ItemMicro.isFleeingPushSafe(allyCand, myCache.x[fIdx], myCache.y[fIdx], myCache.z[fIdx], enemyCache));
    if (!selfGateOk || !fleeOk || !canUnitTargetCleanly(unit, ab, id, allyCand)) return false;
    const baseScore = ttdUrgent ? 0.98 : math.max(0.55, Core.outFriendlyTargetScore);
    const u = spec.weight * Core.iausCompensate(baseScore * T.manaAxis, 2);
    if (commitWinner(u, ab, spec, beh, UnitOrder.CAST_TARGET, castPoint, castPoint)) {
        T.target = allyCand;
        if (Hints.STOCK_VECTOR_TARGET_MAP[id] === true && T.nearestCi >= 0) {
            T.hasVecEnd = true;
            T.vecEndX = enemyCache.x[T.nearestCi];
            T.vecEndY = enemyCache.y[T.nearestCi];
            T.vecEndZ = enemyCache.z[T.nearestCi];
        }
    }
    return true;
}

function evalUnitTargetCandidate(ab: CDOTABaseAbility, spec: AiCastSpec, beh: number, effRange: number): void {
    const unit = T.curUnit!;
    const id = spec.id;
    const ux = T.ux;
    const uy = T.uy;
    const myCache = T.myCache;
    const enemyCache = T.enemyCache;
    const castPoint = spec.isItem ? 0.0 : math.max(0, ab.GetCastPoint());

    if ((id === "phantom_assassin_phantom_strike" || id === "riki_blink_strike") && unit.IsRooted()) return;

    if (spec.targetTeam === "SELF") {
        if (!canUnitTargetCleanly(unit, ab, id, unit)) return;
        if (spec.fleeing && !ItemMicro.isFleeingPushSafe(unit, ux, uy, T.uz, enemyCache)) return;
        if (commitWinner(spec.weight * Core.iausCompensate(0.88 * T.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_TARGET, castPoint, castPoint)) {
            T.target = unit;
        }
        return;
    }

    if (spec.targetTeam === "FRIENDLY") {
        if (tryEvalFriendlyUnitTarget(ab, spec, beh, effRange, castPoint) || !spec.dualTeam) {
            return;
        }
    }

    const rawDmg = estimateSpellOrItemRawDmg(ab, spec);
    const dmgKind: "PHYSICAL" | "MAGICAL" | "PURE" | "NONE" =
        rawDmg <= 0
            ? "NONE"
            : ab.GetAbilityDamageType() === DamageTypes.PURE
              ? "PURE"
              : ab.GetAbilityDamageType() === DamageTypes.PHYSICAL
                ? "PHYSICAL"
                : "MAGICAL";
    const cdFull = ab.GetCooldown(math.max(0, ab.GetLevel() - 1));
    const isCullingBlade = id === "axe_culling_blade";
    const isLifeBreak = id === "huskar_life_break";
    const isOffensivePurge = W2_MAPS.OFFENSIVE_PURGE_ABILITIES[id] === true || (T.curMutQ.idx === 31 && T.curMutQ.readyIcd);
    const disChan = W2_MAPS.classifyDisableChannel(id, spec.isDisable === true);
    const casterCurHp = T.myCacheIdx >= 0 ? math.max(1, myCache.hp[T.myCacheIdx]) : math.max(1, unit.GetHealth());
    const isHighLinkenPayoff = ItemMicro.isHighImpactLinkenPayoff(id) || cdFull >= 15 || (!spec.isItem && spec.tier <= AiCastTier.DISABLE_INTERRUPT);
    let cullingKillThresh = 0;
    if (isCullingBlade) {
        const heroCombat = BALANCE.combat.heroCombat;
        const rawKillThresh = ab.GetSpecialValueFor("kill_threshold");
        cullingKillThresh = math.max(
            heroCombat.cullingBase + heroCombat.cullingPerRank,
            rawKillThresh > 0 ? rawKillThresh : heroCombat.cullingBase + ab.GetLevel() * heroCombat.cullingPerRank,
        );
    }
    if (Core.getTeamPowerSpikeMode(T.myTeam) === 1 && !spec.piercesBkb && !spec.isDisable && cdFull >= 40.0) return;

    const casterIsHeroOrAssassin =
        T.casterIsAssassin ||
        (T.myCacheIdx >= 0
            ? myCache.isCommander[T.myCacheIdx] || myCache.isHeroTargetEligible[T.myCacheIdx]
            : isHeroTargetEligible(unit, T.uKey));
    const isHighHeroPayoff = ItemMicro.isHighImpactLinkenPayoff(id) || cdFull >= 30.0;
    // bit0 = any hero-eligible (incl. EC* Hero-Creep) near, bit1 = any true CM*/EB*/Commander leader near:
    let heroNearMask = 0;
    if (casterIsHeroOrAssassin && enemyCache.hasHeroEligible && (isHighHeroPayoff || cdFull >= 24.0)) {
        const holdR = effRange + T.casterHull + 380.0;
        const holdRSq = holdR * holdR;
        for (let k = 0; k < Core.localEnemyCount; k++) {
            if (Core.localDistSq[k] > holdRSq) continue;
            const hci = Core.localCacheIdx[k];
            if (enemyCache.isOther[hci]) continue;
            if (enemyCache.isCommander[hci] || isTrueLeaderOrBoss(enemyCache.ent[hci], enemyCache.entIdx[hci])) {
                heroNearMask = 3;
                break;
            }
            if (enemyCache.isHeroTargetEligible[hci]) {
                heroNearMask |= 1;
            }
        }
    }

    let bestTarget: CDOTA_BaseNPC | undefined;
    let bestCi = -1;
    let bestScore = -1e9;
    let bestArrival = castPoint;
    let bestEstDmg = 0;
    let bestIsAeonPurge = false;

    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        if (enemyCache.isOther[ci] && spec.tier <= AiCastTier.DISABLE_INTERRUPT) continue;
        const maxReach = effRange + T.casterHull + enemyCache.hull[ci];
        if (Core.localDistSq[i] > maxReach * maxReach) continue;
        const cand = enemyCache.ent[ci];
        if (cand === undefined) continue;
        const eIdx = enemyCache.entIdx[ci];
        const isTargetHeroElig = enemyCache.isCommander[ci] || enemyCache.isHeroTargetEligible[ci];
        if (
            casterIsHeroOrAssassin &&
            !isTargetHeroElig &&
            !isCullingBlade &&
            !spec.nonHeroCreepOnly &&
            id !== "enchantress_enchant" &&
            id !== "ot_enchantress_enchant" &&
            enemyCache.hasHeroEligible &&
            isHighHeroPayoff &&
            ((heroNearMask & 1) !== 0 || enemyCache.maxHp[ci] < Core.TACTICAL.heroCastHealth)
        ) {
            continue;
        }
        if (spec.nonHeroCreepOnly && (isHeroTargetEligible(cand, eIdx) || hasUnitFlag(eIdx, UnitFlag.PERSISTENT) || cand.IsAncient())) continue;
        if (ItemMicro.isAntiGriefBanishOrSleepTarget(id, cand, eIdx, ci, T.myTeam, myCache, enemyCache)) continue;
        // Vanilla `terrorblade_sunder` only (overhauled `ot_terrorblade_sunder` works on Bosses via `evalOtUnitTargetAoeMicro` + `boss_hp_dmg_cap`).
        if (id === "terrorblade_sunder" && cand.IsAncient()) continue;
        if (isLifeBreak && enemyCache.nonOtherCount > 2 && !isHeroTargetEligible(cand, eIdx) && enemyCache.maxHp[ci] < Core.TACTICAL.lifeBreakHealth) continue;

        if (spec.reqDisabled) {
            const resRem = eIdx >= 0 && eIdx <= Core.MAX_ENTITY_TRAIT_SLOTS ? (T.reservedDisableUntil[eIdx] ?? 0) - T.now : 0;
            if (math.max(enemyCache.disableRem[ci], resRem) < 0.85 && !cand.IsRooted()) continue;
        }

        const hp = enemyCache.hp[ci];
        const hpPct = enemyCache.hpPct[ci];
        const isBossLeader = isTrueLeaderOrBoss(cand, eIdx);
        const execMarkMod = isCullingBlade ? cand.FindModifierByName("modifier_ot_overhaul_axe_execution_mark") : undefined;
        const effCullingThresh = cullingKillThresh * (
            execMarkMod !== undefined && !execMarkMod.IsNull()
                ? 1 + ((execMarkMod as unknown as { amount?: number }).amount ?? 0) * 0.01
                : 1
        );
        if (isCullingBlade && hp > effCullingThresh) continue;
        if (!isCullingBlade && ((spec.targetHpBelow !== undefined && hpPct > spec.targetHpBelow) || (spec.targetHpAbove !== undefined && hpPct < spec.targetHpAbove))) {
            continue;
        }

        const defFlags = Core.getTargetDefenseFlags(enemyCache, ci);
        if (!spec.piercesBkb && (defFlags & Core.TargetDefenseFlag.MAGIC_IMMUNE) !== 0) continue;
        if ((defFlags & Core.TargetDefenseFlag.COUNTERSPELL) !== 0) continue;
        if ((defFlags & Core.TargetDefenseFlag.BORROWED_TIME) !== 0 && rawDmg > 0 && !isCullingBlade) continue;
        if ((defFlags & Core.TargetDefenseFlag.WINTERS_CURSE) !== 0) continue;
        if ((defFlags & Core.TargetDefenseFlag.WRAITH_GHOST) !== 0 && !spec.isDisable) continue;
        if ((defFlags & Core.TargetDefenseFlag.ILLUSION) !== 0 && cdFull >= 16.0) continue;
        if (
            !isOffensivePurge &&
            (defFlags & Core.TargetDefenseFlag.SPIKED_CARAPACE) !== 0 &&
            !W2_MAPS.resolveCasterDebuffImmune() &&
            cand.HasModifier("modifier_nyx_assassin_spiked_carapace")
        ) {
            continue;
        }
        const hasAeonNegation = (defFlags & Core.TargetDefenseFlag.AEON_DISK) !== 0;
        const hasPurgableAeon =
            hasAeonNegation &&
            (cand.HasModifier("modifier_item_aeon_disk_buff") || cand.HasModifier("modifier_ot_tw_aeon_disk_buff"));
        if (hasAeonNegation && !(isOffensivePurge && hasPurgableAeon) && (rawDmg > 0 || cdFull >= 14.0)) {
            continue;
        }
        if (
            !isCullingBlade &&
            (defFlags & Core.TargetDefenseFlag.CHEAT_DEATH_1HP) !== 0 &&
            hpPct <= 0.16 &&
            rawDmg > 0 &&
            !spec.isDisable
        ) {
            continue;
        }

        const channeling = enemyCache.isChanneling[ci];
        const remHp = hp - enemyCache.estIncomingDmg[ci] - Core.getInFlightDamageOnEnt(eIdx, T.now);
        if (!isCullingBlade && remHp <= 0 && !channeling && enemyCache.nonOtherCount > 1 && enemyCache.tier[ci] < 6) continue;

        const reflects = (defFlags & (Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD)) !== 0;
        if (spec.checkLotus && reflects && (spec.isDisable || spec.tier <= AiCastTier.DISABLE_INTERRUPT || cdFull >= 14 || isHighLinkenPayoff)) {
            if (!unit.IsMagicImmune() || spec.piercesBkb) continue;
        }

        let linkenBonus = 0;
        if (spec.checkLinken && (defFlags & Core.TargetDefenseFlag.LINKENS) !== 0) {
            if (isHighLinkenPayoff && ItemMicro.hasReadyLinkenPopperInCands(T)) {
                if (T.linkenHoldTarget[T.uKey] !== eIdx || T.linkenHoldSince[T.uKey] <= 0 || T.now - T.linkenHoldSince[T.uKey] > 8.0) {
                    T.linkenHoldTarget[T.uKey] = eIdx;
                    T.linkenHoldSince[T.uKey] = T.now;
                }
                if (T.now - T.linkenHoldSince[T.uKey] <= 2.5) continue;
            } else if (!isHighLinkenPayoff && !reflects) {
                linkenBonus = 0.22;
            }
        }

        const arrival = castPoint + (spec.isItem ? 0 : math.min(0.45, math.sqrt(Core.localDistSq[i]) / 1400.0));
        const resUntil = eIdx >= 0 && eIdx <= Core.MAX_ENTITY_TRAIT_SLOTS ? (T.reservedDisableUntil[eIdx] ?? 0) : 0;
        if (disChan === 1) {
            if (math.max(enemyCache.disableRem[ci], resUntil - T.now) > arrival + 0.15) continue;
            if (!channeling && hpPct < 0.12 && enemyCache.nonOtherCount > 1) continue;
        } else if (disChan === 2) {
            if (cand.IsSilenced() || cand.IsHexed() || ItemMicro.getReservedSilenceUntil(eIdx) - T.now > arrival + 0.35) continue;
        } else if (disChan === 3) {
            const dRem = math.max(enemyCache.disableRem[ci], math.max(resUntil - T.now, ItemMicro.getReservedDisarmUntil(eIdx) - T.now));
            if (cand.IsDisarmed() || cand.IsHexed() || dRem > arrival + 0.45) continue;
        } else if (disChan === 4) {
            if (cand.IsRooted() || math.max(enemyCache.disableRem[ci], resUntil - T.now) > arrival + 0.35) continue;
        }
        if (!canUnitTargetCleanly(unit, ab, id, cand)) continue;

        const isEth = (defFlags & Core.TargetDefenseFlag.ETHEREAL_GHOST) !== 0;
        const mq = T.curMutQ;
        const reserveHit = rawDmg > 0 && mq.o24Reserve > 0 && (mq.idx !== 24 || mq.readyIcd) &&
            isReserveTarget(cand, eIdx, undefined, unit)
            ? mq.o24Reserve : 0;
        const estDmg = isCullingBlade
            ? hp + Core.TACTICAL.cullingMargin
            : Core.estimateMitigatedDamage(
                  rawDmg + reserveHit,
                  dmgKind,
                  enemyCache.armor[ci],
                  enemyCache.mr[ci],
              );
        // Sync Shotgun E-Blade projectile arrival for instant magical nukes (`<= 0.45s` hold when un-amped doesn't kill):
        if (dmgKind === "MAGICAL" && estDmg > 0 && !isEth) {
            const ebImp = ItemMicro.getEbladeImpactAt(eIdx);
            if (ebImp > T.now && ebImp - T.now <= 0.45 && estDmg < remHp) continue;
        }
        if (
            !isCullingBlade &&
            estDmg > 0 &&
            (defFlags & (Core.TargetDefenseFlag.BLADE_MAIL | Core.TargetDefenseFlag.SPIKED_CARAPACE)) !== 0 &&
            !W2_MAPS.resolveCasterDebuffImmune()
        ) {
            if ((defFlags & Core.TargetDefenseFlag.BLADE_MAIL) !== 0 && estDmg >= 0.45 * casterCurHp) continue;
            if ((defFlags & Core.TargetDefenseFlag.SPIKED_CARAPACE) !== 0 && estDmg * 0.35 >= 0.45 * casterCurHp) continue;
        }

        const w2Delta = scoreTargetWave2Bonuses(
            cand, eIdx, ci, id, reserveHit, Core.localDistSq[i], effRange,
        );
        if (w2Delta <= -500) continue;

        const allowCreepHighPrio = !casterIsHeroOrAssassin || isTargetHeroElig || !enemyCache.hasHeroEligible;
        const isAeonPurge = hasPurgableAeon && isOffensivePurge;
        let s = 0.72 + linkenBonus + w2Delta;
        if (isAeonPurge) {
            s = 1.0;
        } else if (isCullingBlade) {
            s = execMarkMod !== undefined && !isTargetHeroElig && W2_MAPS.hasLeaderNearPoint(enemyCache, enemyCache.x[ci], enemyCache.y[ci], 450.0)
                ? 1.08
                : 1.0;
        } else if (spec.stopChannel && channeling) {
            s = allowCreepHighPrio ? 1.0 : 0.76;
        } else if (id === "enchantress_enchant" || id === "ot_enchantress_enchant") {
            s = !isTargetHeroElig && !cand.IsAncient() ? 0.94 : 0.78;
        } else if (isLifeBreak) {
            s = isTargetHeroElig || enemyCache.maxHp[ci] >= Core.TACTICAL.priorityHealth ? 0.92 : 0.74;
        } else if (disChan === 2) {
            if (enemyCache.isStunned[ci] && allowCreepHighPrio) s += 0.18;
            if (enemyCache.isCasting[ci] && allowCreepHighPrio) s += 0.14;
        } else if (spec.isDisable) {
            if (enemyCache.isCasting[ci] && allowCreepHighPrio) s += 0.16;
            if (enemyCache.maxHp[ci] >= Core.TACTICAL.lifeBreakHealth) s += 0.08;
        } else if (estDmg > 0 && estDmg >= remHp && hp > Core.TACTICAL.killSecureHp) {
            if (allowCreepHighPrio && (cdFull < 24.0 || isBossLeader || (heroNearMask & 2) === 0)) {
                s = math.max(s, 0.96);
            }
        } else if (spec.targetHpBelow !== undefined) {
            s = math.max(s, math.min(1.0, 0.78 + math.max(0, spec.targetHpBelow - hpPct) * 0.65));
        }
        if (dmgKind === "MAGICAL" && isEth) s += 0.25;
        if (T.casterIsAssassin && !enemyCache.isOther[ci]) {
            const sqFactor = math.max(0.0, 1.0 - enemyCache.maxHp[ci] / Core.TACTICAL.casterTargetScale);
            s += (1.0 - hpPct) * 0.14 + (enemyCache.isRanged[ci] ? 0.08 : 0.0) + sqFactor * 0.08;
        }
        if (enemyCache.isMarked[ci]) s += 0.14;
        if (casterIsHeroOrAssassin && !spec.nonHeroCreepOnly && id !== "enchantress_enchant" && id !== "ot_enchantress_enchant") {
            if (enemyCache.isCommander[ci]) {
                s += 1.10;
            } else if (isBossLeader) {
                s +=
                    0.80 +
                    (cdFull >= 24.0 || spec.weight >= 2.25 || ab.GetAbilityType() === AbilityTypes.ULTIMATE
                        ? 0.35
                        : 0.0);
            } else if (isTargetHeroElig) {
                s += 0.35;
            } else {
                s -= 0.30;
            }
        }

        if (
            (isAeonPurge && !bestIsAeonPurge) ||
            ((!bestIsAeonPurge || isAeonPurge) && s > bestScore)
        ) {
            bestScore = s;
            bestTarget = cand;
            bestCi = ci;
            bestArrival = arrival;
            bestEstDmg = estDmg;
            bestIsAeonPurge = isAeonPurge;
        }
    }

    if (bestTarget === undefined || bestCi < 0) {
        // Bidirectional `dualTeam` fallback (`ENEMY -> FRIENDLY` for `shadow_wave`, `purifying_flames`, `mist_coil`, etc.):
        if (spec.dualTeam && spec.targetTeam !== "FRIENDLY") {
            tryEvalFriendlyUnitTarget(ab, spec, beh, effRange, castPoint);
        }
        return;
    }
    const tx = enemyCache.x[bestCi];
    const ty = enemyCache.y[bestCi];
    const tz = enemyCache.z[bestCi];
    const scepPoint =
        (beh & AbilityBehavior.POINT) !== 0 &&
        ((beh & AbilityBehavior.UNIT_TARGET) === 0 || (spec.targetPosOverride === true && hasEffectiveScepter(unit)));
    if (scepPoint && id === "sandking_burrowstrike" && (unit.IsRooted() || !Nav.queryArenaCellWalkableAndZ(tx, ty, tz, 64.0))) {
        return;
    }
    const ord = scepPoint ? UnitOrder.CAST_POSITION : UnitOrder.CAST_TARGET;
    const clampedBest = math.min(1.25, bestScore);
    const baseClamped = math.min(1.0, math.max(0.1, clampedBest));
    const overflowBonus = clampedBest > 1.0 ? clampedBest - 1.0 : 0.0;
    const tgtUtil =
        spec.weight * Core.iausCompensate(baseClamped * T.manaAxis, 2) +
        overflowBonus +
        (bestIsAeonPurge ? 1.15 : 0.0);
    if (!commitWinner(tgtUtil, ab, spec, beh, ord, castPoint, bestArrival)) {
        return;
    }
    if (scepPoint) {
        const pdx = tx - ux;
        const pdy = ty - uy;
        const pDistSq = pdx * pdx + pdy * pdy;
        if (pDistSq > effRange * effRange && pDistSq > 1.0) {
            const scale = math.max(0, effRange - 8.0) / math.sqrt(pDistSq);
            T.x = Core.clampUnitArenaX(ux + pdx * scale);
            T.y = Core.clampUnitArenaY(uy + pdy * scale);
            T.z = Nav.getArenaCellZ(T.x, T.y);
        } else {
            T.x = tx;
            T.y = ty;
            T.z = tz;
        }
    } else {
        T.target = bestTarget;
        if (Hints.STOCK_VECTOR_TARGET_MAP[id] === true) W2_MAPS.setVecTargetRay(tx, ty, ux, uy, tz, false);
    }
    if (disChan === 1 || disChan === 2 || disChan === 3) {
        T.disableEntIndices[0] = enemyCache.entIdx[bestCi];
        T.disableEntCount = 1;
    }
    if (bestEstDmg > 0) {
        T.estTargetCi = bestCi;
        T.estTargetDmg = bestEstDmg;
    }
}

function evalPointCandidate(ab: CDOTABaseAbility, spec: AiCastSpec, beh: number, effRange: number): void {
    const unit = T.curUnit!;
    const id = spec.id;
    const ux = T.ux;
    const uy = T.uy;
    const uz = T.uz;
    const myCache = T.myCache;
    const enemyCache = T.enemyCache;
    const nearCi = T.nearestCi;
    const nearDSq = T.nearestDistSq;
    const castPoint = spec.isItem ? 0.0 : math.max(0, ab.GetCastPoint());

    if (W2_MAPS.ROOT_BLOCKED_POINT_MOVER_IDS[id] === true && unit.IsRooted()) return;

    if (W2_MAPS.BLINK_LIKE_IDS[id] === true || spec.fleeing) {
        if (unit.IsRooted() || !unit.HasMovementCapability() || nearCi < 0 || spec.fleeing) return;
        const nz = enemyCache.z[nearCi];

        if (T.casterIsRanged && spec.meleeOrTankOnly) return;
        const minDiveSq = id === "item_blink" || id === "antimage_blink" || id === "queenofpain_blink" ? 320 * 320 : 180 * 180;
        if (nearDSq < minDiveSq || nearDSq > (effRange + 120) * (effRange + 120)) return;

        let diveCi = nearCi;
        if (T.casterIsAssassin) {
            let bestDiveScore = -1e9;
            const maxBlinkSq = (effRange + 140.0) * (effRange + 140.0);
            for (let i = 0; i < Core.localEnemyCount; i++) {
                const dSqI = Core.localDistSq[i];
                if (dSqI > maxBlinkSq) continue;
                const ci = Core.localCacheIdx[i];
                if (enemyCache.isOther[ci]) continue;
                const sqF = math.max(0.0, 1.0 - enemyCache.maxHp[ci] / Core.TACTICAL.casterTargetScale);
                const heroBias = enemyCache.isCommander[ci]
                    ? 1.10
                    : isTrueLeaderOrBoss(enemyCache.ent[ci], enemyCache.entIdx[ci])
                      ? 0.80
                      : enemyCache.isHeroTargetEligible[ci]
                        ? 0.35
                        : -0.30;
                const dScore =
                    heroBias +
                    (enemyCache.isMarked[ci] ? 1.5 : 0.0) +
                    (1.0 - enemyCache.hpPct[ci]) * 0.55 +
                    (enemyCache.isRanged[ci] ? 0.35 : 0.0) +
                    sqF * 0.30;
                if (dScore > bestDiveScore) {
                    bestDiveScore = dScore;
                    diveCi = ci;
                }
            }
        } else {
            let bestNonAsnScore = -1e9;
            const casterIsHero =
                T.myCacheIdx >= 0
                    ? myCache.isCommander[T.myCacheIdx] || myCache.isHeroTargetEligible[T.myCacheIdx]
                    : isHeroTargetEligible(unit, T.uKey);
            for (let i = 0; i < Core.localEnemyCount; i++) {
                const ci = Core.localCacheIdx[i];
                if (enemyCache.isOther[ci] || Core.localDistSq[i] > effRange * effRange) continue;
                if (enemyCache.isMarked[ci]) {
                    diveCi = ci;
                    break;
                }
                if (casterIsHero) {
                    const hScore =
                        (enemyCache.isCommander[ci]
                            ? 1.10
                            : isTrueLeaderOrBoss(enemyCache.ent[ci], enemyCache.entIdx[ci])
                              ? 0.80
                              : enemyCache.isHeroTargetEligible[ci]
                                ? 0.35
                                : -0.30) +
                        (1.0 - enemyCache.hpPct[ci]) * 0.25;
                    if (hScore > bestNonAsnScore) {
                        bestNonAsnScore = hScore;
                        diveCi = ci;
                    }
                }
            }
        }
        const dx = enemyCache.x[diveCi] - ux;
        const dy = enemyCache.y[diveCi] - uy;
        const dist = math.max(1.0, math.sqrt(dx * dx + dy * dy));
        const desired = id === "item_fallen_sky" ? math.min(effRange, dist) : math.min(effRange, math.max(90.0, dist - 85.0));
        if (!resolveWalkableBlinkOrDashPoint(ux, uy, nz, dx / dist, dy / dist, desired, T.blinkScratch)) return;
        if (
            !T.casterIsAssassin &&
            Core.countCachedUnitsNearPoint(enemyCache, T.blinkScratch.x, T.blinkScratch.y, 360.0) >= 4 &&
            Core.countCachedUnitsNearPoint(myCache, T.blinkScratch.x, T.blinkScratch.y, 480.0, T.uKey) === 0 &&
            T.casterHpPct < 0.52
        ) {
            return;
        }
        const arr = castPoint + (id === "item_fallen_sky" ? ab.GetSpecialValueFor("land_time") : 0.0);
        if (commitWinner(spec.weight * Core.iausCompensate(0.84 * T.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_POSITION, castPoint, arr)) {
            T.x = T.blinkScratch.x;
            T.y = T.blinkScratch.y;
            T.z = T.blinkScratch.z;
            if (spec.isDisable) {
                T.disableEntIndices[0] = enemyCache.entIdx[diveCi];
                T.disableEntCount = 1;
            }
        }
        return;
    }

    if (spec.targetTeam === "SELF") {
        if (nearDSq > (effRange + 250) * (effRange + 250)) return;
        let sx = ux;
        let sy = uy;
        let sz = uz;
        if (W2_MAPS.POINT_SUMMON_WARD_IDS[id] === true) {
            if (!resolveWalkableSummonPoint(ux, uy, uz, ux, uy, uz, effRange, T.blinkScratch)) return;
            sx = T.blinkScratch.x;
            sy = T.blinkScratch.y;
            sz = T.blinkScratch.z;
        }
        if (commitWinner(spec.weight * Core.iausCompensate(0.84 * T.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_POSITION, castPoint, castPoint)) {
            T.x = sx;
            T.y = sy;
            T.z = sz;
        }
        return;
    }

    if (spec.targetTeam === "FRIENDLY") {
        const hpGate = spec.allyHpBelow ?? spec.selfHpBelow ?? 0.8;
        const soloDawn = id === "dawnbreaker_solar_guardian" && !W2_MAPS.hasOtherTangibleAlliedHero(myCache, T.uKey);
        if (soloDawn) {
            const cRes = Core.solveBestCircleAoE(
                ux, uy, uz, enemyCache, spec.aoeRadius ?? 450, effRange, true, castPoint, T.now, T.reservedDisableUntil, 0, undefined, 0.0, spec.piercesBkb === true,
            );
            if (cRes.found && cRes.hits >= 1) {
                const u = spec.weight * Core.iausCompensate(math.min(1.0, 0.62 + 0.16 * cRes.score) * T.manaAxis, 2);
                if (commitWinner(u, ab, spec, beh, UnitOrder.CAST_POSITION, castPoint, castPoint)) {
                    T.x = cRes.x;
                    T.y = cRes.y;
                    T.z = cRes.z;
                }
                return;
            }
        }
        const allowSelf = id !== "dawnbreaker_solar_guardian" || soloDawn;
        const fIdx = Core.findBestFriendlyTargetInRange(
            ux, uy, T.casterHull, T.uKey, myCache, enemyCache, effRange,
            hpGate <= 0.78 ? "HEAL" : "COMBAT_BUFF", hpGate, allowSelf,
        );
        if (fIdx < 0) return;
        let fx = myCache.x[fIdx];
        let fy = myCache.y[fIdx];
        let fz = myCache.z[fIdx];
        if (W2_MAPS.POINT_SUMMON_WARD_IDS[id] === true || Nav.getArenaCellWalkFlag(fx, fy) === 0) {
            if (!resolveWalkableSummonPoint(fx, fy, fz, ux, uy, uz, effRange, T.blinkScratch)) return;
            fx = T.blinkScratch.x;
            fy = T.blinkScratch.y;
            fz = T.blinkScratch.z;
        }
        const u = spec.weight * Core.iausCompensate(math.max(0.6, Core.outFriendlyTargetScore) * T.manaAxis, 2);
        if (commitWinner(u, ab, spec, beh, UnitOrder.CAST_POSITION, castPoint, castPoint)) {
            T.x = fx;
            T.y = fy;
            T.z = fz;
        }
        return;
    }

    const uSpec = !spec.isItem ? Hints.getUnitAbilitySpec(id) : undefined;
    const lineWidth = uSpec !== undefined ? (uSpec.vals["width"] ?? 0) : 0;
    const zoneMeta = Hints.STOCK_GROUND_ZONE_MAP[id];
    const baseRad = zoneMeta !== undefined ? zoneMeta.radius : spec.aoeRadius !== undefined && spec.aoeRadius > 0 ? spec.aoeRadius : 0;
    const rad = baseRad > 0 ? baseRad : 0;
    const aoeOtherWeight = spec.tier <= AiCastTier.DISABLE_INTERRUPT ? 0.0 : 0.15;
    const disChan = W2_MAPS.classifyDisableChannel(id, spec.isDisable === true);
    const reqUnstunned = disChan === 1 || disChan === 4;
    const recordDisableHits = disChan === 1 || disChan === 2 || disChan === 3;

    if (lineWidth > 0 && rad <= 0) {
        const lineRes = Core.solveBestLineAoE(
            ux, uy, uz, enemyCache, math.max(70, lineWidth * 0.5), effRange, effRange,
            reqUnstunned, uSpec?.vals["proj_speed"] ?? 0, castPoint, T.now, T.reservedDisableUntil, 0, aoeOtherWeight, spec.piercesBkb === true,
        );
        const minLineHits = spec.minEnemiesNear ?? 1;
        if (!lineRes.found || lineRes.hits < minLineHits) return;
        const u = spec.weight * Core.iausCompensate(math.min(1.0, 0.58 + 0.18 * lineRes.score) * T.manaAxis, 2);
        if (commitWinner(u, ab, spec, beh, UnitOrder.CAST_POSITION, castPoint, castPoint)) {
            T.x = lineRes.aimX;
            T.y = lineRes.aimY;
            T.z = lineRes.aimZ;
            if (Hints.STOCK_VECTOR_TARGET_MAP[id] === true) W2_MAPS.setVecTargetRay(lineRes.aimX, lineRes.aimY, ux, uy, lineRes.aimZ, false);
            if (recordDisableHits) W2_MAPS.copyDisableHits(Core.outAoEHitCount, Core.outAoEHitEntIndices);
        }
        return;
    }

    const effRad = rad > 0 ? rad : 280;
    const zFam =
        zoneMeta !== undefined
            ? zoneMeta.family
            : uSpec !== undefined && (uSpec.vals["ground_dps"] ?? 0) > 0
              ? (T.groundPoolFamById[id] ?? (T.groundPoolFamById[id] = "ground_pool:" + id))
              : "";
    let vetoFn: ((cx: number, cy: number) => boolean) | undefined;
    if (zFam !== "") {
        T.vetoFamily = zFam;
        T.vetoTeam = T.myTeam;
        T.vetoRadius = effRad;
        vetoFn = W2_MAPS.vetoActiveGroundZonePoint;
    }
    const extraDelay = uSpec !== undefined ? (uSpec.vals["delay"] ?? 0) : 0;
    const arrival = castPoint + extraDelay;
    const cRes = Core.solveBestCircleAoE(
        ux, uy, uz, enemyCache, effRad, effRange, reqUnstunned,
        arrival, T.now, T.reservedDisableUntil, extraDelay > 0 ? math.min(0.4, extraDelay * 0.45) : 0, vetoFn, aoeOtherWeight, spec.piercesBkb === true,
    );
    if (!cRes.found || cRes.hits <= 0) return;
    if (spec.reqDisabled && cRes.hits === cRes.unstunnedHits) return;
    const reqCircleHits = spec.minEnemiesNear;
    if (reqCircleHits !== undefined && cRes.hits < reqCircleHits && enemyCache.nonOtherCount >= reqCircleHits) return;

    let cx = cRes.x;
    let cy = cRes.y;
    let cz = cRes.z;
    if (id === "bex_cosmic_horrors") {
        const mdx = cx - ux;
        const mdy = cy - uy;
        const mdSq = mdx * mdx + mdy * mdy;
        if (mdSq < 210.0 * 210.0) {
            let dirX: number;
            let dirY: number;
            if (mdSq > 16.0) {
                const invD = 1.0 / math.sqrt(mdSq);
                dirX = mdx * invD;
                dirY = mdy * invD;
            } else {
                const fwd = unit.GetForwardVector();
                dirX = fwd.x;
                dirY = fwd.y;
            }
            cx = Core.clampUnitArenaX(ux + dirX * 215.0);
            cy = Core.clampUnitArenaY(uy + dirY * 215.0);
            cz = Nav.getArenaCellZ(cx, cy);
        }
    }
    if (W2_MAPS.POINT_SUMMON_WARD_IDS[id] === true) {
        if (!resolveWalkableSummonPoint(cx, cy, cz, ux, uy, uz, effRange, T.blinkScratch)) return;
        cx = T.blinkScratch.x;
        cy = T.blinkScratch.y;
        cz = T.blinkScratch.z;
    }

    const u = spec.weight * Core.iausCompensate(math.min(1.0, 0.56 + 0.18 * cRes.score) * T.manaAxis, 2);
    if (commitWinner(u, ab, spec, beh, UnitOrder.CAST_POSITION, castPoint, arrival)) {
        T.x = cx;
        T.y = cy;
        T.z = cz;
        if (Hints.STOCK_VECTOR_TARGET_MAP[id] === true) {
            W2_MAPS.setVecTargetRay(cx, cy, ux, uy, cz, id === "dark_seer_wall_of_replica");
        }
        if (recordDisableHits) W2_MAPS.copyDisableHits(Core.outAoEHitCount, Core.outAoEHitEntIndices);
        T.zoneFamily = zFam;
        T.zoneRadius = effRad;
        T.zoneDur = zoneMeta !== undefined ? zoneMeta.dur : 4.0;
    }
}

function dispatchWinningCast(
    unit: CDOTA_BaseNPC, uEntIdx: EntityIndex, uKey: number, myTeam: DotaTeam, isPriorityCaster: boolean,
    enemyCache: Core.TeamSpatialCache, tickSeq: number, now: number,
): boolean {
    const bAb = T.ab;
    const bSpec = T.spec;
    const bOrder = T.order;
    if (bAb === undefined || bSpec === undefined || bOrder === UnitOrder.NONE || bAb.IsNull()) return false;

    const isToggleOrder = bOrder === UnitOrder.CAST_TOGGLE;
    // Instant `CAST_TOGGLE` (`tw_revenants_rapier`, `berserkers_sabatons`, `split_shot`) & Tier-1 `SURVIVAL` saves NEVER starve on `spellBudget`!
    if (!isToggleOrder && bSpec.tier !== AiCastTier.SURVIVAL && !Nav.canSpendSpellBudget(myTeam, isPriorityCaster)) return false;


    const abEntNum = bAb.entindex() as number;
    const itemChan = T.isItem ? math.max(0, bAb.GetChannelTime()) : 0;

    let issued = false;
    if (T.isItem) {
        if (!unit.HasInventory()) return false;
        const castItem = bAb as CDOTA_Item;
        if (!castItem.IsCooldownReady() || Tw.isEquipmentMuted(castItem, unit)) return false;
        if (!isToggleOrder && !castItem.IsFullyCastable()) return false;
    }

    const isSlot15Item = T.isItem && unit.GetItemInSlot(15) === bAb;
    const isSlot16Item = !isSlot15Item && T.isItem && unit.GetItemInSlot(16) === bAb;
    if (isSlot15Item || isSlot16Item) {
        const castItem = bAb as CDOTA_Item;
        if (isToggleOrder) {
            const mode = isSlot15Item ? GameRules.GetGameModeEntity() : undefined;
            if (isSlot15Item && mode !== undefined && !mode.IsNull()) mode.SetTPScrollSlotItemOverride(castItem.GetAbilityName());
            castItem.ToggleAbility();
            issued = true;
            if (isSlot15Item) syncCommanderSlot15TpOverride(mode);
            Core.recordExternalAiOrder();
        } else {
            const slot15Range = resolveCastRange(castItem, bSpec, T.beh, unit.GetCastRangeBonus());
            if (bOrder === UnitOrder.CAST_TARGET) {
                if (
                    !canUnitTargetCleanly(unit, castItem, bSpec.id, T.target) ||
                    (T.target.GetTeamNumber() !== myTeam && !unit.CanEntityBeSeenByMyTeam(T.target))
                ) {
                    return false;
                }
                const tp = T.target.GetAbsOrigin();
                const tgtHull = math.max(0, T.target.GetHullRadius());
                const maxR = slot15Range + T.casterHull + tgtHull + 24.0;
                if ((tp.x - T.ux) * (tp.x - T.ux) + (tp.y - T.uy) * (tp.y - T.uy) > maxR * maxR) {
                    if (T.immediateOrEmergencyOnly) return false;
                    if (uKey >= 0 && uKey <= Core.MAX_ENTITY_TRAIT_SLOTS) Core.unitNextMoveTime[uKey] = now + 0.25;
                    return Core.issueValidatedOrder(
                        uEntIdx, UnitOrder.MOVE_TO_POSITION, undefined, undefined, Core.getScratchOrderVec(tp.x, tp.y, tp.z),
                    );
                }
                const mode = isSlot15Item ? GameRules.GetGameModeEntity() : undefined;
                if (isSlot15Item && mode !== undefined && !mode.IsNull()) mode.SetTPScrollSlotItemOverride(castItem.GetAbilityName());
                unit.SetCursorCastTarget(T.target);
                issued = castItem.CastAbility() === true;
                if (isSlot15Item) syncCommanderSlot15TpOverride(mode);
                if (issued) Core.recordExternalAiOrder();
            } else if (bOrder === UnitOrder.CAST_POSITION) {
                const maxR = slot15Range + T.casterHull + 24.0;
                if (
                    (T.beh & AbilityBehavior.DIRECTIONAL) === 0 &&
                    (T.x - T.ux) * (T.x - T.ux) + (T.y - T.uy) * (T.y - T.uy) > maxR * maxR
                ) {
                    if (T.immediateOrEmergencyOnly) return false;
                    if (uKey >= 0 && uKey <= Core.MAX_ENTITY_TRAIT_SLOTS) Core.unitNextMoveTime[uKey] = now + 0.25;
                    return Core.issueValidatedOrder(
                        uEntIdx, UnitOrder.MOVE_TO_POSITION, undefined, undefined, Core.getScratchOrderVec(T.x, T.y, T.z),
                    );
                }
                const mode = isSlot15Item ? GameRules.GetGameModeEntity() : undefined;
                if (isSlot15Item && mode !== undefined && !mode.IsNull()) mode.SetTPScrollSlotItemOverride(castItem.GetAbilityName());
                unit.SetCursorPosition(Core.getScratchOrderVec(T.x, T.y, T.z));
                issued = castItem.CastAbility() === true;
                if (isSlot15Item) syncCommanderSlot15TpOverride(mode);
                if (issued) Core.recordExternalAiOrder();
            } else if (bOrder === UnitOrder.CAST_NO_TARGET) {
                W2_MAPS.applyFacingDirectionIfSet(unit);
                const mode = isSlot15Item ? GameRules.GetGameModeEntity() : undefined;
                if (isSlot15Item && mode !== undefined && !mode.IsNull()) mode.SetTPScrollSlotItemOverride(castItem.GetAbilityName());
                unit.SetCursorTargetingNothing(true);
                issued = castItem.CastAbility() === true;
                if (isSlot15Item) syncCommanderSlot15TpOverride(mode);
                if (issued) Core.recordExternalAiOrder();
            }
        }
    } else {
        const bestAbIdx = abEntNum as EntityIndex;
        if (isToggleOrder) {
            bAb.ToggleAbility();
            Core.recordExternalAiOrder();
            issued = true;
        } else if (bOrder === UnitOrder.CAST_NO_TARGET) {
            W2_MAPS.applyFacingDirectionIfSet(unit);
            issued = Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, bestAbIdx);
        } else if (bOrder === UnitOrder.CAST_TARGET_TREE && T.treeId >= 0) {
            issued = Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_TARGET_TREE, T.treeId as EntityIndex, bestAbIdx);
        } else if (
            bOrder === UnitOrder.CAST_TARGET &&
            canUnitTargetCleanly(unit, bAb, bSpec.id, T.target) &&
            (T.target.GetTeamNumber() === myTeam || unit.CanEntityBeSeenByMyTeam(T.target))
        ) {
            if (T.hasVecEnd) {
                Core.issueValidatedOrder(
                    uEntIdx, UnitOrder.VECTOR_TARGET_POSITION, undefined, bestAbIdx,
                    Core.getScratchOrderVec(T.vecEndX, T.vecEndY, T.vecEndZ),
                );
            }
            issued = Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_TARGET, T.target.entindex(), bestAbIdx);
        } else if (bOrder === UnitOrder.CAST_POSITION) {
            if (T.hasVecEnd) {
                Core.issueValidatedOrder(
                    uEntIdx, UnitOrder.VECTOR_TARGET_POSITION, undefined, bestAbIdx,
                    Core.getScratchOrderVec(T.vecEndX, T.vecEndY, T.vecEndZ),
                );
            }
            issued = Core.issueValidatedOrder(
                uEntIdx, UnitOrder.CAST_POSITION, undefined, bestAbIdx, Core.getScratchOrderVec(T.x, T.y, T.z),
            );
        }
    }

    if (!issued) return false;

    if (isToggleOrder) {
        if (abEntNum > 0 && abEntNum <= Core.MAX_ENTITY_TRAIT_SLOTS) {
            Round.handle(abEntNum);
            T.abToggleNextAt[abEntNum] = now + 0.65;
        }
        return false; // Zero-cost toggle complete: let unit still attack/move this tick without spending `spellBudget`!
    }

    Nav.consumeSpellBudget(myTeam, isPriorityCaster);

    if (uKey >= 0 && uKey <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        T.unitLastCastTick[uKey] = tickSeq;
        if (!T.isItem || itemChan > 0) {
            const holdSec = math.min(1.8, math.max(T.castPoint, itemChan > 0 ? math.min(0.45, itemChan) : 0));
            const isInstantImmediate = holdSec <= 0 && (T.beh & AbilityBehavior.IMMEDIATE) !== 0;
            if (!isInstantImmediate) {
                UnitStateSoA.castPhaseUntil[uKey] = now + holdSec + 0.08;
                Core.unitNextMoveTime[uKey] = now + math.max(0.22, holdSec + 0.12);
            }
        }
    }

    if (unit.IsNull()) return true;

    let castTx = T.x;
    let castTy = T.y;
    if (T.target !== undefined && !T.target.IsNull()) {
        const tNum = T.target.entindex() as number;
        const eCi = tNum > 0 && tNum <= Core.MAX_ENTITY_TRAIT_SLOTS ? enemyCache.idxByEnt[tNum] : -1;
        const aCi = eCi < 0 && tNum > 0 && tNum <= Core.MAX_ENTITY_TRAIT_SLOTS ? T.myCache.idxByEnt[tNum] : -1;
        if (eCi >= 0) {
            castTx = enemyCache.x[eCi];
            castTy = enemyCache.y[eCi];
        } else if (aCi >= 0) {
            castTx = T.myCache.x[aCi];
            castTy = T.myCache.y[aCi];
        } else {
            const tp = T.target.GetAbsOrigin();
            castTx = tp.x;
            castTy = tp.y;
        }
        if (T.linkenHoldTarget[uKey] === tNum) {
            T.linkenHoldTarget[uKey] = -1;
            T.linkenHoldSince[uKey] = 0;
        }
    }
    if (!bAb.IsNull()) {
        AbilityMicro.notifyAbilityMicroDispatched(uKey, bAb, bSpec.id, T.ux, T.uy, castTx, castTy, T.target, T.arrival, now);
    }
    KitDrivers.notifyKitDriverAbilityDispatched(unit, uKey, bSpec.id, castTx, castTy, now);

    // Record spell memory (`thaumaturgy_weave`, `rubick_legacy`) & Shotgun E-Blade projectile ETA:
    if (!T.isItem && !bSpec.isItem) {
        if (uKey >= 0 && uKey <= Core.MAX_ENTITY_TRAIT_SLOTS) {
            T.lastCastSpellAbEnt[uKey] = abEntNum;
        }
        if (T.casterHasRubickLegacy && T.rubickCastDistinctCount < 8 && T.rubickCastAbSeen[bSpec.id] !== true) {
            T.rubickCastAbSeen[bSpec.id] = true;
            T.rubickCastDistinctCount += 1;
        }
    } else if (
        (bSpec.id === "item_ethereal_blade" || bSpec.id === "item_ot_tw_shotgun_eblade") &&
        T.target !== undefined &&
        !T.target.IsNull()
    ) {
        const dist = math.sqrt((castTx - T.ux) * (castTx - T.ux) + (castTy - T.uy) * (castTy - T.uy));
        ItemMicro.recordEbladeInFlight(T.target.entindex() as number, now + dist / 1275.0 + 0.04);
    }

    // 3-Channel Disable Reservation (`1` Hard Stun/Hex, `2` Silence, `3` Disarm; never roots or Ancient Nullifier!):
    const disChan = W2_MAPS.classifyDisableChannel(bSpec.id, bSpec.isDisable === true);
    if (disChan === 1 || disChan === 2 || disChan === 3) {
        const dur = !bAb.IsNull() && (bSpec.id === "item_ot_tw_abyssal_blade" || bSpec.id === "item_ot_tw_starforge" || bSpec.id === "item_fallen_sky")
            ? bAb.GetSpecialValueFor("stun_duration")
            : bSpec.disableDur !== undefined && bSpec.disableDur > 0 ? bSpec.disableDur : 1.6;
        const lockUntil = now + T.arrival + dur;
        const cnt = T.disableEntCount;
        if (cnt > 0) {
            for (let m = 0; m < cnt; m++) {
                const tIdx = T.disableEntIndices[m];
                if (disChan === 1) {
                    if (tIdx >= 0 && tIdx <= Core.MAX_ENTITY_TRAIT_SLOTS && lockUntil > (T.reservedDisableUntil[tIdx] ?? 0)) {
                        Round.actor(tIdx);
                        T.reservedDisableUntil[tIdx] = lockUntil;
                    }
                } else if (disChan === 2) {
                    ItemMicro.reserveSilenceWindow(tIdx, lockUntil);
                } else {
                    ItemMicro.reserveDisarmWindow(tIdx, lockUntil);
                }
            }
        } else if (T.target !== undefined && !T.target.IsNull() && T.target.GetTeamNumber() !== myTeam) {
            const tIdx = T.target.entindex() as number;
            if (disChan === 1) {
                if (tIdx >= 0 && tIdx <= Core.MAX_ENTITY_TRAIT_SLOTS && lockUntil > (T.reservedDisableUntil[tIdx] ?? 0)) {
                    Round.actor(tIdx);
                    T.reservedDisableUntil[tIdx] = lockUntil;
                }
            } else if (disChan === 2) {
                ItemMicro.reserveSilenceWindow(tIdx, lockUntil);
            } else {
                ItemMicro.reserveDisarmWindow(tIdx, lockUntil);
            }
        }
    }

    if (T.estTargetCi >= 0 && T.estTargetDmg > 0) {
        Core.recordCommittedDamage(enemyCache, T.estTargetCi, T.estTargetDmg);
    }
    if (T.zoneFamily !== "" && bOrder === UnitOrder.CAST_POSITION) {
        UnitEventHub.registerGroundZone(T.zoneFamily, myTeam, T.x, T.y, T.zoneRadius, T.castPoint + math.max(0.5, T.zoneDur));
    }
    return true;
}

/**
 * Scans abilities (`0..min(28, count)`) and active items (`0..8, 15, 16`),
 * returning `> 0` candidate count, `0` when none ready, or `-1` when a paired sub-ability immediately fired!
 */
function collectUnitTacticalCandidates(
    unit: CDOTA_BaseNPC,
    uKey: number,
    myTeam: DotaTeam,
    enemyCache: Core.TeamSpatialCache,
    isChanneling: boolean,
    inLockWindupUlt: boolean,
    hasInv: boolean,
    holdWindwalkBreak: boolean,
    escapeInvisHold: boolean,
    isPriorityCaster: boolean,
    immediateOrEmergencyOnly: boolean,
    tickSeq: number,
    now: number,
): number {
    const castSpecs = AI_CAST_SPECS;
    const casterHpPct = T.casterHpPct;
    const curMana = T.curMana;
    const maxMana = T.maxMana;
    const manaRatio = T.manaRatio;
    const myCache = T.myCache;
    const myCacheIdx = T.myCacheIdx;
    const allowEmergencySurvival = casterHpPct <= 0.50 || T.casterPreSpikeUrgent;
    const invisSurvivalAllowed =
        (myCacheIdx >= 0 && (myCache.focusDps15s[myCacheIdx] > 0 || myCache.lockAttackerCnt[myCacheIdx] > 0)) ||
        T.casterPreSpikeUrgent ||
        !unit.IsInvisible() ||
        unit.HasModifier("modifier_truesight") ||
        casterHpPct < 0.35;
    const blockInvisSurvival = escapeInvisHold && !invisSurvivalAllowed;

    let candCount = 0;
    let anyNonPassiveSpell = false;
    let readySpellCount = 0;
    let spellCooldownSum = 0.0;
    let itemCooldownSum = 0.0;
    let readyMajorUltCount = 0;
    let readyMajorItemCount = 0;
    let spentMajorItemCount = 0;
    let spentSurvivalItemOnCd = false;
    let postRefreshManaNeed = 0.0;
    let reserveSurvivalMana = 0.0;
    const wakeOnlyMode = enemyCache.count <= 0;
    T.hasSeerStoneCand = false;
    T.hasWakeSyncCand = false;
    T.hasActiveToggleCand = false;
    T.hasReadyMagicPayoff = false;
    T.longestReadyBasicEnt = -1;
    T.longestReadyBasicCd = 0.0;

    const abCount = math.min(32, unit.GetAbilityCount());
    for (let slot = 0; slot < abCount; slot++) {
        const ab = unit.GetAbilityByIndex(slot);
        if (ab === undefined || ab.IsNull() || ab.GetLevel() <= 0) continue;
        if (ab.IsHidden()) {
            AbilityMicro.notifySubAbilityHidden(ab.entindex() as number);
            continue;
        }
        if (ab.IsPassive()) continue;
        anyNonPassiveSpell = true;

        const tag = resolveCachedAbilityTag(ab);
        if (tag === SpecTag.BLACKLISTED) continue;
        if (tag === SpecTag.AUTOCAST_ORB) {
            if (!wakeOnlyMode && !isChanneling && !inLockWindupUlt) {
                manageAutocastOrb(ab, T.abEntOrbCode[ab.entindex() as number] ?? 0, casterHpPct, curMana, manaRatio);
            }
            continue;
        }
        if (tag === SpecTag.PAIRED_SUB) {
            if (wakeOnlyMode) continue;
            const subBeh = getSafeBehaviorBits(ab);
            if (immediateOrEmergencyOnly && (subBeh & AbilityBehavior.IMMEDIATE) === 0) continue;
            const subCp = math.max(0.0, ab.GetCastPoint());
            if (!escapeInvisHold && AbilityMicro.tryReleasePairedSubAbility(T, ab, isChanneling || inLockWindupUlt)) {
                if ((subBeh & AbilityBehavior.IMMEDIATE) === 0) {
                    Nav.consumeSpellBudget(myTeam, isPriorityCaster);
                }
                if (subCp > 0.0) {
                    UnitStateSoA.castPhaseUntil[uKey] = now + subCp + 0.08;
                    Core.unitNextMoveTime[uKey] = now + math.max(0.22, subCp + 0.12);
                }
                T.unitActiveAbilityState[uKey] = 1;
                T.unitLastCastTick[uKey] = tickSeq;
                return -1;
            }
            continue;
        }
        if (inLockWindupUlt) continue;

        const lv = math.max(0, ab.GetLevel() - 1);
        const cdFull = ab.GetCooldown(lv);
        const cdRem = ab.GetCooldownTimeRemaining();
        if (cdRem > 0.1) {
            spellCooldownSum += cdRem;
            if (cdFull >= 40.0) {
                postRefreshManaNeed += Core.getEffManaCost(ab);
            }
            continue;
        }
        const spec = tag >= 0 ? castSpecs[tag] : T.fallbackSpecs[SpecTag.FALLBACK_BASE - tag];
        if (spec === undefined) continue;
        const isWakeSyncSpell = AbilityMicro.isWakeSyncAbilityId(spec.id);
        if (wakeOnlyMode && !isWakeSyncSpell) continue;
        if (holdWindwalkBreak && (spec.tier > AiCastTier.SURVIVAL || blockInvisSurvival)) continue;
        if (
            spec.tier > AiCastTier.SURVIVAL &&
            Dodge.shouldReserveEvasionAbility(unit, spec.id, myTeam, enemyCache, casterHpPct, curMana, maxMana)
        ) {
            continue;
        }
        const beh = getSafeBehaviorBits(ab);
        if (immediateOrEmergencyOnly) {
            const isSurvEmerg = spec.tier === AiCastTier.SURVIVAL && allowEmergencySurvival;
            const isImmNonMove =
                (beh & AbilityBehavior.IMMEDIATE) !== 0 &&
                W2_MAPS.BLINK_LIKE_IDS[spec.id] !== true &&
                W2_MAPS.ROOT_BLOCKED_POINT_MOVER_IDS[spec.id] !== true &&
                (spec.tier === AiCastTier.SURVIVAL || (beh & AbilityBehavior.ROOT_DISABLES) === 0);
            if (!isSurvEmerg && !isImmNonMove) continue;
        }
        if (!isCastableAndAffordable(unit, ab, spec, beh, curMana, isChanneling, now)) continue;
        if (spec.behavior !== "TOGGLE" && spec.tier < AiCastTier.REFRESH) {
            readySpellCount += 1;
            if (cdFull >= 40.0) readyMajorUltCount += 1;
            if (spec.tier === AiCastTier.SURVIVAL) {
                reserveSurvivalMana = math.max(reserveSurvivalMana, Core.getEffManaCost(ab));
            }
            if (
                !spec.isDisable &&
                spec.targetTeam === "ENEMY" &&
                W2_MAPS.MAGIC_AMP_PRIMER_IDS[spec.id] !== true &&
                spec.tier <= AiCastTier.DPS &&
                ab.GetAbilityDamageType() === DamageTypes.MAGICAL &&
                estimateSpellOrItemRawDmg(ab, spec) >= Core.TACTICAL.refreshDamage
            ) {
                T.hasReadyMagicPayoff = true;
            }
            if (ab.GetAbilityType() !== AbilityTypes.ULTIMATE && cdFull > T.longestReadyBasicCd) {
                T.longestReadyBasicCd = cdFull;
                T.longestReadyBasicEnt = ab.entindex() as number;
            }
        }
        if (isWakeSyncSpell) T.hasWakeSyncCand = true;
        if ((beh & AbilityBehavior.TOGGLE) !== 0 && ab.GetToggleState()) T.hasActiveToggleCand = true;
        candCount = insertSortedCandidate(candCount, ab, spec, beh);
    }
    T.unitActiveAbilityState[uKey] = anyNonPassiveSpell ? 1 : 0;

    if (hasInv && !wakeOnlyMode) {
        const snapItems = ItemMicro.getPrepassActiveItemsForUnit(uKey);
        const snapLen = snapItems !== undefined ? ItemMicro.getPrepassActiveItemCount() : ACTIVE_ITEM_SLOTS.length;
        for (let sIdx = 0; sIdx < snapLen; sIdx++) {
            const item = snapItems !== undefined ? snapItems[sIdx] : unit.GetItemInSlot(ACTIVE_ITEM_SLOTS[sIdx]);
            if (item === undefined || item.IsNull() || item.IsPassive() || !item.IsActivated()) continue;
            const tag = resolveCachedAbilityTag(item);
            if (tag === SpecTag.BLACKLISTED) continue;
            const cdRem = item.GetCooldownTimeRemaining();
            const spec = tag >= 0 ? castSpecs[tag] : T.fallbackSpecs[SpecTag.FALLBACK_BASE - tag];
            if (cdRem > 0.1) {
                if (spec === undefined || spec.tier < AiCastTier.REFRESH) itemCooldownSum += cdRem;
                if (spec !== undefined && W2_MAPS.MAJOR_REFRESH_ITEMS[spec.id] === true) {
                    spentMajorItemCount += 1;
                    postRefreshManaNeed += Core.getEffManaCost(item);
                    if (W2_MAPS.SURVIVAL_REFRESH_ITEMS[spec.id] === true) spentSurvivalItemOnCd = true;
                }
                continue;
            }
            if (spec === undefined) continue;
            if (holdWindwalkBreak && (spec.tier > AiCastTier.SURVIVAL || blockInvisSurvival)) continue;
            if (
                spec.tier > AiCastTier.SURVIVAL &&
                Dodge.shouldReserveEvasionAbility(unit, spec.id, myTeam, enemyCache, casterHpPct, curMana, maxMana)
            ) {
                continue;
            }
            const beh = getSafeBehaviorBits(item);
            if (immediateOrEmergencyOnly) {
                const isSurvEmerg = spec.tier === AiCastTier.SURVIVAL && allowEmergencySurvival;
                const isImmNonMove =
                    (beh & AbilityBehavior.IMMEDIATE) !== 0 &&
                    W2_MAPS.BLINK_LIKE_IDS[spec.id] !== true &&
                    (spec.tier === AiCastTier.SURVIVAL || (beh & AbilityBehavior.ROOT_DISABLES) === 0);
                if (!isSurvEmerg && !isImmNonMove) continue;
            }
            if (
                inLockWindupUlt &&
                ((beh & AbilityBehavior.DONT_CANCEL_CHANNEL) === 0 || (beh & AbilityBehavior.IMMEDIATE) === 0)
            ) {
                continue;
            }
            if (spec.isItem && (beh & AbilityBehavior.TOGGLE) !== 0 && spec.behavior !== "TOGGLE") continue;
            if (!isCastableAndAffordable(unit, item, spec, beh, curMana, isChanneling, now)) continue;
            if (spec.id === "item_seer_stone") T.hasSeerStoneCand = true;
            if ((beh & AbilityBehavior.TOGGLE) !== 0 && item.GetToggleState()) T.hasActiveToggleCand = true;
            if (W2_MAPS.MAJOR_REFRESH_ITEMS[spec.id] === true) readyMajorItemCount += 1;
            if (W2_MAPS.SURVIVAL_REFRESH_ITEMS[spec.id] === true) {
                reserveSurvivalMana = math.max(reserveSurvivalMana, Core.getEffManaCost(item));
            }
            if (spec.id === "item_ot_tw_dagon_5" || spec.id.indexOf("item_dagon") === 0) {
                T.hasReadyMagicPayoff = true;
            }
            candCount = insertSortedCandidate(candCount, item, spec, beh);
        }
    }

    T.candCount = candCount;
    T.readySpellCount = readySpellCount;
    T.spellCooldownSum = spellCooldownSum;
    T.itemCooldownSum = itemCooldownSum;
    T.reserveSurvivalMana = math.min(Core.TACTICAL.survivalManaLimit, reserveSurvivalMana);
    ItemMicro.setRefreshAndEvalContext(
        readyMajorUltCount,
        readyMajorItemCount,
        spentMajorItemCount,
        spentSurvivalItemOnCd,
        math.min(Core.TACTICAL.refreshMana, postRefreshManaNeed),
        readySpellCount,
        T.casterPreSpikeUrgent,
        T.casterPreSpikeL12,
        T.casterPreSpikeLockCnt,
        T.casterPreSpikeImmStun,
    );
    return candCount;
}

function evaluateAndDispatchTacticalCandidates(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    myTeam: DotaTeam,
    myCache: Core.TeamSpatialCache,
    enemyCache: Core.TeamSpatialCache,
    myCacheIdx: number,
    isPriorityCaster: boolean,
    isChanneling: boolean,
    inLockWindupUlt: boolean,
    holdWindwalkBreak: boolean,
    preferBackline: boolean,
    hasEnemyWakeAnchor: boolean,
    tickSeq: number,
    now: number,
): boolean {
    const candCount = T.candCount;
    const castBonus = unit.GetCastRangeBonus();
    const rawRanged = myCacheIdx >= 0 ? myCache.isRanged[myCacheIdx] : unit.IsRangedAttacker();
    const kiteAsRanged = rawRanged || (preferBackline && T.casterMaxHp < Core.TACTICAL.meleeHp);
    const combatSec = math.max(0.0, now - T.combatRoundStartTime);
    const cooldownSum = T.spellCooldownSum + T.itemCooldownSum;
    const noLocalEnemies = Core.localEnemyCount <= 0;

    const baseManaAxis = math.min(1.0, 0.65 + 0.35 * T.manaRatio);
    T.combatSec = combatSec;
    T.casterHull = myCacheIdx >= 0 ? myCache.hull[myCacheIdx] : math.max(0, unit.GetHullRadius());
    T.casterIsRanged = kiteAsRanged;
    T.manaAxis = baseManaAxis;

    resetWinnerScratch(T.ux, T.uy, T.uz);
    if (!T.immediateOrEmergencyOnly && !noLocalEnemies && !isChanneling && !inLockWindupUlt && !holdWindwalkBreak) {
        AbilityMicro.tryEvalBlinkIntoPayoffCombo(T, castBonus);
    }

    let candidatesChecked = 0;
    let prunedCount = 0;
    let anyEnemyHasAeon = false;
    for (let i = 0; i < Core.localEnemyCount; i++) {
        const lci = Core.localCacheIdx[i];
        if ((Core.getTargetDefenseFlags(enemyCache, lci) & Core.TargetDefenseFlag.AEON_DISK) !== 0) {
            anyEnemyHasAeon = true;
            break;
        }
    }
    const unitBonusCeiling =
        (T.hasEquippedMutators ? 0.76 : 0.0) +
        (now < (UnitStateSoA.edictWatchUntil[uKey] ?? 0) && !T.casterPreSpikeUrgent ? 0.18 : 0.0) +
        (T.casterHasThaumPrimed ? 0.30 : 0.0) +
        (T.casterHasMurmurEchoReady ? 0.28 : 0.0) +
        (T.casterTriCurStance >= 0 ? (T.casterHpPct <= 0.65 ? 0.34 : 0.22) : 0.0) +
        (T.casterHasRubickLegacy && T.rubickCastDistinctCount < 8 ? 0.26 : 0.0);
    const maxCandBoost =
        T.hourglassEscrowBonus +
        (T.hasReadyMagicPayoff ? 0.95 : 0.0) +
        (anyEnemyHasAeon ? 1.15 : 0.0) +
        unitBonusCeiling +
        1.35;

    for (let c = 0; c < candCount; c++) {
        const spec = T.candSpec[c]!;
        const ab = T.candAb[c]!;
        const beh = T.candBeh[c];
        const isActiveToggle = (beh & AbilityBehavior.TOGGLE) !== 0 && ab.GetToggleState();
        if (noLocalEnemies && !isActiveToggle) {
            const allowSeer = enemyCache.count > 0 && spec.id === "item_seer_stone";
            const allowWake = hasEnemyWakeAnchor && AbilityMicro.isWakeSyncAbilityId(spec.id);
            if (!allowSeer && !allowWake) continue;
        }
        if (spec.weight + maxCandBoost <= T.utility) {
            prunedCount += candCount - c;
            break;
        }
        if (!isActiveToggle && spec.minSelfHpPct !== undefined && T.casterHpPct < spec.minSelfHpPct) continue;
        if (spec.noReadySpells && T.readySpellCount > 0 && !(spec.id === "item_ot_tw_refresher" && (T.spellCooldownSum >= 35 || T.itemCooldownSum >= 35))) {
            continue;
        }
        if (spec.cooldownSumGte !== undefined && cooldownSum < spec.cooldownSumGte) continue;
        if (spec.minCombatSec !== undefined && combatSec < spec.minCombatSec) continue;
        if (spec.inAttackRange) {
            if (unit.IsDisarmed()) continue;
            const atkLim = (myCacheIdx >= 0 ? myCache.atkRange[myCacheIdx] : unit.Script_GetAttackRange()) + 175.0;
            if (math.min(T.nearestDistSq, Core.getAllInEggDistSq(myTeam, T.ux, T.uy)) > atkLim * atkLim) continue;
        }

        T.manaAxis = baseManaAxis;
        if (!prepareCandidateWave2State(unit, ab, spec, beh)) continue;
        T.manaAxis = T.curEffManaAxis;
        const effRange = resolveCastRange(ab, spec, beh, castBonus);

        if (spec.isItem && ItemMicro.tryEvalSpecialItemCandidate(T, ab, spec, beh, effRange)) {
            candidatesChecked += 1;
            continue;
        }
        if (!spec.isItem && AbilityMicro.tryEvalAbilityMicroAndGates(T, ab, spec, beh, effRange) === "HANDLED") {
            candidatesChecked += 1;
            continue;
        }
        if (noLocalEnemies && !isActiveToggle) continue;

        if (spec.targetTeam === "FRIENDLY" && !spec.dualTeam) {
            const bypassEggAsBuff =
                (spec.id === "legion_commander_press_the_attack" || spec.id === "item_solar_crest") &&
                Core.shouldAllInSupernovaEgg(myTeam);
            const bypassSoloDawn =
                spec.id === "dawnbreaker_solar_guardian" && !W2_MAPS.hasOtherTangibleAlliedHero(myCache, uKey);
            if (!bypassEggAsBuff && !bypassSoloDawn) {
                const casterIsHero =
                    myCacheIdx >= 0
                        ? myCache.isCommander[myCacheIdx] || myCache.isHeroTargetEligible[myCacheIdx]
                        : isHeroTargetEligible(unit, uKey);
                const teamLowPct = casterIsHero ? myCache.lowestHeroHpPct : myCache.lowestHpPct;
                const hasRelevantDispel =
                    myCache.dispelNeedIdx >= 0 &&
                    (!casterIsHero ||
                        !myCache.hasHeroEligible ||
                        myCache.isCommander[myCache.dispelNeedIdx] ||
                        myCache.isHeroTargetEligible[myCache.dispelNeedIdx]);
                if (spec.selfHpBelow !== undefined && spec.allyHpBelow !== undefined) {
                    if (T.casterHpPct > spec.selfHpBelow && teamLowPct > spec.allyHpBelow && !hasRelevantDispel) continue;
                } else if (spec.allyHpBelow !== undefined && teamLowPct > spec.allyHpBelow && !hasRelevantDispel) {
                    continue;
                }
            }
        } else if (spec.targetTeam !== "FRIENDLY" && spec.selfHpBelow !== undefined && T.casterHpPct > spec.selfHpBelow) {
            const allowPreSpikeSave = spec.tier === AiCastTier.SURVIVAL && T.casterPreSpikeUrgent;
            const allowOffensiveSupernova =
                spec.id === "ot_phoenix_supernova" && T.nearestDistSq <= 700 * 700;
            const allowOffensiveRage =
                spec.id === "life_stealer_rage" &&
                T.nearestCi >= 0 &&
                T.nearestDistSq <= 420 * 420 &&
                !unit.IsDisarmed() &&
                isHeroTargetEligible(enemyCache.ent[T.nearestCi], enemyCache.entIdx[T.nearestCi]);
            const allowPurge =
                (spec.id === "life_stealer_rage" ||
                    spec.id === "ursa_enrage" ||
                    spec.id === "tidehunter_kraken_shell" ||
                    spec.id === "item_flicker" ||
                    spec.id === "item_manta") &&
                casterHasPurgableDebuff(unit, T.casterSlowed, myCache, myCacheIdx);
            if (!allowPreSpikeSave && !allowOffensiveSupernova && !allowOffensiveRage && !allowPurge) continue;
        }

        if (spec.meleeOrTankOnly && kiteAsRanged && T.casterMaxHp < Core.TACTICAL.meleeHp) {
            continue;
        }

        candidatesChecked += 1;

        if (spec.behavior === "TREE") {
            evalTreeCandidate(ab, spec, beh, effRange);
        } else if ((beh & AbilityBehavior.TOGGLE) !== 0) {
            evalToggleCandidate(ab, spec, beh);
        } else if (
            spec.behavior === "NO_TARGET" &&
            spec.targetPosOverride === true &&
            hasEffectiveScepter(unit) &&
            (beh & AbilityBehavior.POINT) !== 0
        ) {
            evalNoTargetCandidate(ab, spec, beh, effRange);
        } else if (
            (beh & AbilityBehavior.UNIT_TARGET) !== 0 &&
            !(spec.behavior === "POINT" && (beh & AbilityBehavior.POINT) !== 0)
        ) {
            evalUnitTargetCandidate(ab, spec, beh, effRange);
        } else if ((beh & AbilityBehavior.POINT) !== 0) {
            evalPointCandidate(ab, spec, beh, effRange);
        } else if ((beh & AbilityBehavior.NO_TARGET) !== 0) {
            evalNoTargetCandidate(ab, spec, beh, effRange);
        }
    }

    T.curBonusUtility = 0.0;
    T.manaAxis = baseManaAxis;
    if (!noLocalEnemies && !isChanneling && !inLockWindupUlt) {
        ItemMicro.tryInterceptWithLinkenBreaker(T, castBonus);
    }

    Core.emitAiProbeTelemetry(T.tier, candidatesChecked, prunedCount);
    return dispatchWinningCast(unit, uEntIdx, uKey, myTeam, isPriorityCaster, enemyCache, tickSeq, now);
}

export function stepUnitTacticalAi(unit: CDOTA_BaseNPC, now: number, preferBackline = false): boolean {
    const uEntIdx = unit.entindex();
    const uKey = uEntIdx as number;
    if (uKey <= 0 || uKey > Core.MAX_ENTITY_TRAIT_SLOTS) return false;
    const tickSeq = Core.getUnitAiTickSeq();
    if (T.unitLastStepTick[uKey] === tickSeq) return false;
    if (T.unitLastStepTick[uKey] < 0) Round.actor(uKey);
    T.unitLastStepTick[uKey] = tickSeq;
    if (!Core.isUnitControllableForAi(unit, now)) return false;
    const inWindWaker = Core.wasLastControllableWindWaker();
    if (Core.isUnitInCastPhase(unit, uKey, now)) return false;

    const myTeam = unit.GetTeamNumber();
    const myCache: Core.TeamSpatialCache = Core.getTeamCache(myTeam);
    const enemyCache: Core.TeamSpatialCache = Core.getEnemyTeamCache(myTeam);
    const myCacheIdx = myCache.idxByEnt[uKey];
    const isChanneling = myCacheIdx >= 0 ? myCache.isChanneling[myCacheIdx] : unit.IsChanneling();
    // The summon repeats its owner's casts from the ability event. Never
    // inspect its borrowed kit, even for reflex casts and emergency saves.
    if (hasUnitFlag2(uKey, UnitFlag2.SPIRIT_BEAR)) {
        if (isChanneling || Nav.hasActiveLocoLease(uKey, now)) return false;
        if (myCacheIdx >= 0) {
            if (myCache.atkTiming[myCacheIdx] === 1) return false;
            return Core.stepUnitAttackAndChase(unit, myCache.x[myCacheIdx], myCache.y[myCacheIdx],
                myCache.z[myCacheIdx], enemyCache, now, myCache);
        }
        if (Nav.getAttackTimingState(unit, now) === 1) return false;
        const p = unit.GetAbsOrigin();
        return Core.stepUnitAttackAndChase(unit, p.x, p.y, p.z, enemyCache, now, myCache);
    }
    const inLockWindupUlt = !isChanneling && Dodge.hasActiveLockWindupUltimate(unit, uKey);

    let ux: number;
    let uy: number;
    let uz: number;
    let casterHpPct: number;
    let casterSlowed = false;
    let isPriorityCaster = false;
    let casterMaxHp = Core.TACTICAL.standardHealth;
    if (myCacheIdx >= 0) {
        ux = myCache.x[myCacheIdx];
        uy = myCache.y[myCacheIdx];
        uz = myCache.z[myCacheIdx];
        casterHpPct = myCache.hpPct[myCacheIdx];
        casterSlowed = myCache.isSlowed[myCacheIdx];
        isPriorityCaster = myCache.isPriorityCaster[myCacheIdx];
        casterMaxHp = myCache.maxHp[myCacheIdx];
    } else {
        const p = unit.GetAbsOrigin();
        ux = p.x;
        uy = p.y;
        uz = p.z;
        casterMaxHp = math.max(1, unit.GetMaxHealth());
        casterHpPct = math.max(0.0, math.min(1.0, unit.GetHealth() / casterMaxHp));
        casterSlowed = unit.GetIdealSpeed() < math.max(1, unit.GetBaseMoveSpeed()) * 0.9;
        isPriorityCaster =
            W2_MAPS.isHeroOrAttrBear(unit) ||
            isTrueLeaderOrBoss(unit, uKey) ||
            hasUnitFlag(uKey, UnitFlag.HAS_ACTIVE_SPELLS);
    }

    const hasEnemyWakeAnchor = Core.hasActiveEnemyPostBanishWake(myTeam, now);
    if (enemyCache.count <= 0 && !hasEnemyWakeAnchor) {
        return false;
    }

    const atkTimingState =
        isChanneling || inLockWindupUlt
            ? 0
            : myCacheIdx >= 0
              ? myCache.atkTiming[myCacheIdx]
              : Nav.getAttackTimingState(unit, now);

    // Stage 1: Pre-Windup 4-Tier Dodge & Reflex (`BEFORE` `atkTimingState === 1` so Tier 3/4 lethal dodges interrupt windup!):
    if (!isChanneling && !inLockWindupUlt) {
        if (
            Dodge.stepUnitDodgeAndReflex(
                unit, uEntIdx, uKey, myTeam, myCache, enemyCache, myCacheIdx,
                ux, uy, uz, atkTimingState, isPriorityCaster, now,
            )
        ) {
            return true;
        }
    }
    const isHeroOrPriority = W2_MAPS.isHeroOrAttrBear(unit) || isPriorityCaster;
    const inNonHeroWindup = !isChanneling && !inLockWindupUlt && !isHeroOrPriority && atkTimingState === 1;

    // Stage 2: Locomotion Lease & Wind Waker steering:
    let hasActiveLocoLease = false;
    if (!isChanneling && !inLockWindupUlt) {
        if (
            !inNonHeroWindup &&
            Nav.checkResumeAttackAfterLease(unit, uEntIdx, uKey, enemyCache, now, Core.issueDirectAttackTarget)
        ) {
            return true;
        }
        hasActiveLocoLease = Nav.hasActiveLocoLease(uKey, now);
    }
    const immediateOrEmergencyOnly = !isChanneling && !inLockWindupUlt && (inNonHeroWindup || hasActiveLocoLease);

    if (inWindWaker) {
        if (enemyCache.count > 0) {
            ItemMicro.stepUnitItemMicroPrepass(
                unit, uEntIdx, uKey, myCache, enemyCache, myCacheIdx, ux, uy, uz, casterHpPct, 1e15, now, true, false,
            );
        }
        return true;
    }

    const escapeInvisHold = !isChanneling && !inLockWindupUlt && ItemMicro.hasLowHpEscapeInvis(unit, casterHpPct);
    const activeState = T.unitActiveAbilityState[uKey];
    const hasInv = unit.HasInventory() && !unit.IsMuted();
    const isMassBattle = myCache.count + enemyCache.count >= 160;
    const canProbe =
        (inLockWindupUlt ||
            (immediateOrEmergencyOnly && casterHpPct <= 0.50) ||
            Nav.canSpendSpellBudget(myTeam, isPriorityCaster)) &&
        T.unitLastCastTick[uKey] !== tickSeq &&
        (!isMassBattle || isPriorityCaster || tickSeq - T.unitLastActiveProbeTick[uKey] >= 4) &&
        (hasInv || activeState !== 0 || (W2_MAPS.isHeroOrAttrBear(unit) && tickSeq - T.unitLastActiveProbeTick[uKey] >= 8));

    if (canProbe) {
        if (!immediateOrEmergencyOnly) {
            T.unitLastActiveProbeTick[uKey] = tickSeq;
        }
        const curMana = myCacheIdx >= 0 ? myCache.mana[myCacheIdx] : unit.GetMana();
        const maxMana = myCacheIdx >= 0 ? math.max(1, myCache.maxMana[myCacheIdx]) : math.max(1, unit.GetMaxMana());
        const manaRatio = math.min(1.0, curMana / maxMana);

        Core.populateLocalEnemyScratch(ux, uy, enemyCache, undefined, myTeam, uKey);
        let nearestDistSq = 1e15;
        let nearestCi = -1;
        let fallbackOtherDistSq = 1e15;
        let fallbackOtherCi = -1;
        for (let i = 0; i < Core.localEnemyCount; i++) {
            const ci = Core.localCacheIdx[i];
            const dSq = Core.localDistSq[i];
            if (!enemyCache.isOther[ci]) {
                if (dSq < nearestDistSq) {
                    nearestDistSq = dSq;
                    nearestCi = ci;
                }
            } else if (dSq < fallbackOtherDistSq) {
                fallbackOtherDistSq = dSq;
                fallbackOtherCi = ci;
            }
        }
        if (nearestCi < 0 && fallbackOtherCi >= 0) {
            nearestCi = fallbackOtherCi;
            nearestDistSq = fallbackOtherDistSq;
        }

        if (enemyCache.count > 0 && !immediateOrEmergencyOnly && !isChanneling && !inLockWindupUlt && !escapeInvisHold) {
            if (KitDrivers.tryPowerCogsBreakout(unit, uEntIdx, uKey, myCache, enemyCache, myCacheIdx, ux, uy, nearestDistSq, now)) {
                return true;
            }
        }

        let holdWindwalkBreak = escapeInvisHold;
        if (enemyCache.count > 0 && !immediateOrEmergencyOnly && !isChanneling && !inLockWindupUlt) {
            const preRes = ItemMicro.stepUnitItemMicroPrepass(
                unit, uEntIdx, uKey, myCache, enemyCache, myCacheIdx, ux, uy, uz,
                casterHpPct, nearestDistSq, now, false, escapeInvisHold,
            );
            if (preRes === "CAST_ISSUED") return true;
            if (preRes === "HOLD_WINDWALK_BREAK") holdWindwalkBreak = true;

            if (
                !holdWindwalkBreak &&
                isPriorityCaster &&
                KitDrivers.stepHeroAndSummonKitPrepass(
                    unit, uEntIdx, uKey, myTeam, myCache, enemyCache, myCacheIdx,
                    ux, uy, uz, casterHpPct, curMana, manaRatio, nearestDistSq, nearestCi,
                    isPriorityCaster, canUnitTargetCleanly, now,
                )
            ) {
                return true;
            }
        }

        T.curUnit = unit;
        T.uKey = uKey;
        T.myTeam = myTeam;
        T.myCache = myCache;
        T.enemyCache = enemyCache;
        T.myCacheIdx = myCacheIdx;
        T.ux = ux;
        T.uy = uy;
        T.uz = uz;
        T.casterHpPct = casterHpPct;
        T.casterMaxHp = casterMaxHp;
        T.casterSlowed = casterSlowed;
        T.curMana = curMana;
        T.maxMana = maxMana;
        T.manaRatio = manaRatio;
        T.nearestDistSq = nearestDistSq;
        T.nearestCi = nearestCi;
        T.now = now;
        T.immediateOrEmergencyOnly = immediateOrEmergencyOnly;
        T.casterIsAssassin = UnitStateSoA.enemyCombatRole[uKey] === ENEMY_ROLE_ASSASSIN;
        prepareUnitWave2EvalContext(unit, uKey, myCache, myCacheIdx, hasInv, now);

        const candCount = collectUnitTacticalCandidates(
            unit, uKey, myTeam, enemyCache, isChanneling, inLockWindupUlt,
            hasInv, holdWindwalkBreak, escapeInvisHold, isPriorityCaster, immediateOrEmergencyOnly, tickSeq, now,
        );
        if (candCount < 0) return true;

        if (
            candCount > 0 &&
            (Core.localEnemyCount > 0 || T.hasSeerStoneCand || T.hasActiveToggleCand || (hasEnemyWakeAnchor && T.hasWakeSyncCand))
        ) {
            if (
                evaluateAndDispatchTacticalCandidates(
                    unit, uEntIdx, uKey, myTeam, myCache, enemyCache, myCacheIdx,
                    isPriorityCaster, isChanneling, inLockWindupUlt, holdWindwalkBreak,
                    preferBackline, hasEnemyWakeAnchor, tickSeq, now,
                )
            ) {
                return true;
            }
        }

    }

    if (enemyCache.count <= 0) {
        return false;
    }
    if (isChanneling || inLockWindupUlt || hasActiveLocoLease || atkTimingState === 1) return false;
    if (escapeInvisHold) {
        return stepTetheredEscapeInvisRetreat(unit, uEntIdx, uKey, enemyCache, ux, uy, uz, now);
    }
    return Core.stepUnitAttackAndChase(unit, ux, uy, uz, enemyCache, now, myCache);
}

function stepTetheredEscapeInvisRetreat(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    enemyCache: Core.TeamSpatialCache,
    ux: number,
    uy: number,
    uz: number,
    now: number,
): boolean {
    if (uKey <= 0 || uKey > Core.MAX_ENTITY_TRAIT_SLOTS || !unit.HasMovementCapability() || unit.IsRooted()) {
        return false;
    }
    if (now < (T.invisRetreatNextAt[uKey] ?? 0)) return false;
    const nextMoveRem = (Core.unitNextMoveTime[uKey] ?? 0) - now;
    if (nextMoveRem > 0.25) return false;
    Round.actor(uKey);
    T.invisRetreatNextAt[uKey] = now + 0.30;

    let awayX = 0;
    let awayY = 0;
    for (let i = 0; i < enemyCache.count; i++) {
        if (enemyCache.isOther[i]) continue;
        const dx = ux - enemyCache.x[i];
        const dy = uy - enemyCache.y[i];
        const dSq = dx * dx + dy * dy;
        if (dSq > 1 && dSq <= 950.0 * 950.0) {
            const inv = 1.0 / math.sqrt(dSq);
            awayX += dx * inv;
            awayY += dy * inv;
        }
    }
    const aLen = math.sqrt(awayX * awayX + awayY * awayY);
    if (aLen <= 0.05) return false;
    const gx = Core.clampUnitArenaX(ux + (awayX / aLen) * 460.0);
    const gy = Core.clampUnitArenaY(uy + (awayY / aLen) * 460.0);
    if (!Nav.queryArenaCellWalkableAndZ(gx, gy, uz, 96.0)) return false;
    const gz = Nav.getArenaCellZ(gx, gy);
    Core.unitNextMoveTime[uKey] = now + 0.28;
    return Core.issueValidatedOrder(
        uEntIdx,
        UnitOrder.MOVE_TO_POSITION,
        undefined,
        undefined,
        Core.getScratchOrderVec(gx, gy, gz),
    );
}
