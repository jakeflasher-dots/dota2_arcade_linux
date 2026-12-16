/**
 * `24` `MicroOp` Geometric Solvers, Paired Sub-Ability Releases, Post-Banish Wake Sync & Anti-Grief Gates (`unit_ability_micro.ts`).
 *
 *   - `Blink -> Payoff` 2-spell lookahead (`Echo Slam`, `RP`, `Black Hole`, `Ravage`, `Call`, `Hoof Stomp`, `Crush`, `Chrono`, `Epicenter`).
 *   - `Wall-Pin` & Two-Unit/Tree Line Geometry (`Mars Spear` hero-only + downhill-safe pin, `Windranger Shackleshot` `23°` cone, `Marci Rebound`, `Dark Seer Vacuum`, `Tusk Kick`).
 *   - `Displace-Toward-Ally` (`Skewer` forward-corridor check, `Flamebreak`/`Blinding Light` solo push-away vs frontline knock-in, `Boulder Smash` — hard veto vs `Chronosphere`/`Black Hole`/`Duel`!).
 *   - `Tiny Toss` (closest `275u` tossable unit validation — filters `IsAncient()` Bosses, `IsOther()` Wards/Eggs & `Chrono`!).
 *   - `Vector Chord` (`Void Remnant`, `Wall of Replica`, `Burning Army`, `Muerta Dead Shot` ricochet, `Puck` low-HP safety orb).
 *   - `MOVE_TO_DIRECTION` turn alignment (`Shadowraze 1/2/3`, `Slark Pounce`, `Mirana Leap`), `ab.entindex()`-keyed paired sub-ability releases
 *     (including channeled `Onslaught`/`Illuminate`, pre-windup `<= 4.2s` `Alchemist Concoction`, exact `2.0s`/`3.4s` `Kunkka X Return`,
 *     uncapped `AA Release`, `>= 450u` `Puck Jaunt`, `Phoenix` healthy apex vs `< 40%` full return, `Rubick` `375u` lift throw, `Bane` ally-only wake),
 *     `Nav.notifyDynamicTerrainBlocker` arming, and `0 B` scratch userdata/centroid math.
 */

import * as Round from "./round_slots";
import { getSafeBehaviorBits } from "../../shared/ability_behavior";
import { UnitFlag, UnitFlag2, UnitStateSoA, hasUnitFlag, hasUnitFlag2, isHeroTargetEligible } from "../../core/unit_state_soa";
import type { AiCastSpec } from "../../data/ai_cast_specs_generated";
import { UnitEventHub } from "../combat_event_hub";
import * as Core from "./iaus_core";
import { getRuntimeHost } from "../../core/combat_runtime_host";
import * as Nav from "./small_grid_nav";

export interface TacticalEvalContext {
    curUnit: CDOTA_BaseNPC | undefined;
    uKey: number;
    myTeam: DotaTeam;
    myCache: Core.TeamSpatialCache;
    enemyCache: Core.TeamSpatialCache;
    myCacheIdx: number;
    ux: number;
    uy: number;
    uz: number;
    casterHull: number;
    casterHpPct: number;
    casterMaxHp: number;
    casterIsRanged: boolean;
    casterSlowed: boolean;
    curMana: number;
    maxMana: number;
    manaRatio: number;
    manaAxis: number;
    nearestDistSq: number;
    nearestCi: number;
    now: number;
    combatSec: number;
    readySpellCount: number;
    spellCooldownSum: number;
    itemCooldownSum: number;
    candCount: number;
    candAb: (CDOTABaseAbility | undefined)[];
    candSpec: (AiCastSpec | undefined)[];
    candBeh: number[];
    reservedDisableUntil: number[];

    utility: number;
    tier: number;
    ab: CDOTABaseAbility | undefined;
    spec: AiCastSpec | undefined;
    isItem: boolean;
    beh: number;
    order: UnitOrder;
    target: CDOTA_BaseNPC | undefined;
    treeId: number;
    x: number;
    y: number;
    z: number;
    vecEndX: number;
    vecEndY: number;
    vecEndZ: number;
    hasVecEnd: boolean;
    faceDirX: number;
    faceDirY: number;
    arrival: number;
    castPoint: number;
    estTargetCi: number;
    estTargetDmg: number;
    zoneFamily: string;
    zoneRadius: number;
    zoneDur: number;
    disableEntIndices: number[];
    disableEntCount: number;

    commitWinner: (
        u: number,
        ab: CDOTABaseAbility,
        spec: AiCastSpec,
        beh: number,
        order: UnitOrder,
        castPoint: number,
        arrival: number,
    ) => boolean;
    canTarget: (
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility,
        abId: string,
        target: CDOTA_BaseNPC | undefined,
    ) => target is CDOTA_BaseNPC;
}

const BLINK_PAYOFF_SPELLS: Readonly<Record<string, { readonly rad: number; readonly minHits: number }>> = {
    earthshaker_echo_slam: { rad: 575, minHits: 2 },
    magnataur_reverse_polarity: { rad: 410, minHits: 2 },
    enigma_black_hole: { rad: 420, minHits: 2 },
    tidehunter_ravage: { rad: 950, minHits: 2 },
    axe_berserkers_call: { rad: 300, minHits: 1 },
    ot_axe_berserkers_call: { rad: 315, minHits: 1 },
    centaur_hoof_stomp: { rad: 340, minHits: 1 },
    slardar_slithereen_crush: { rad: 350, minHits: 1 },
    ot_slardar_slithereen_crush: { rad: 350, minHits: 1 },
    faceless_void_chronosphere: { rad: 425, minHits: 2 },
    ot_phoenix_supernova: { rad: 700, minHits: 1 },
    ot_rattletrap_power_cogs: { rad: 550, minHits: 1 },
    ot_elder_titan_echo_stomp: { rad: 475, minHits: 2 },
    ot_naga_siren_song_of_the_siren: { rad: 750, minHits: 2 },
    ot_brewmaster_primal_split: { rad: 450, minHits: 1 },
    brewmaster_thunder_clap: { rad: 400, minHits: 2 },
    ursa_earthshock: { rad: 385, minHits: 1 },
    puck_waning_rift: { rad: 400, minHits: 2 },
};

const WAKE_SYNC_DELAY_SEC: Readonly<Record<string, number>> = {
    kunkka_torrent: 1.6,
    leshrac_split_earth: 0.35,
    lina_light_strike_array: 0.5,
    jakiro_ice_path: 0.5,
    skywrath_mage_mystic_flare: 0.1,
    bloodseeker_blood_bath: 2.6,
};

export function isWakeSyncAbilityId(id: string): boolean {
    return WAKE_SYNC_DELAY_SEC[id] !== undefined;
}

const BANISH_DURATION_BY_ID: Readonly<Record<string, number>> = {
    item_cyclone: 2.5,
    obsidian_destroyer_astral_imprisonment: 4.0,
    shadow_demon_disruption: 2.75,
};

const DYNAMIC_BLOCKER_DURATION_BY_ID: Readonly<Record<string, number>> = {
    earthshaker_fissure: 8.0,
    furion_sprout: 5.0,
    tusk_ice_shards: 7.0,
    rattletrap_power_cogs: 8.5,
    mars_arena_of_blood: 7.0,
};

/** Single packed module state (`1` LuaJIT upvalue across all `MicroOp` solvers). */
const AM = {
    subAbRef: [] as (CDOTABaseAbility | undefined)[],
    subAbSinceByAbEnt: [] as number[],
    subAbNextFireByAbEnt: [] as number[],
    puckOrbX: [] as number[],
    puckOrbY: [] as number[],
    puckOrbDirX: [] as number[],
    puckOrbDirY: [] as number[],
    puckOrbAt: [] as number[],
    aaTracerDist: [] as number[],
    aaTracerLaunchAt: [] as number[],
    kunkkaXTargetEnt: [] as number[],
    kunkkaXIsAlly: [] as number[],
    kunkkaXReturnAt: [] as number[],
    kunkkaXExpireAt: [] as number[],
    rubickLiftTargetEnt: [] as number[],
    dbHammerX: [] as number[],
    dbHammerY: [] as number[],
    dbHammerUntil: [] as number[],
    localRazeStacks: [] as number[],
    tinkerRearmHoldSince: [] as number[],
    kazuraiNextCastAt: [] as number[],
    emberLastRemX: [] as number[],
    emberLastRemY: [] as number[],
    emberLastRemAt: [] as number[],
    dynamicTreesUntil: 0,
    centroidX: 0,
    centroidY: 0,
    centroidCount: 0,
    vetoFam: "",
    vetoTeam: DotaTeam.GOODGUYS as DotaTeam,
    vetoRad: 400,
    otHybridZones: {
        ot_legion_commander_duel: { rad: 450, dur: 5.5, fam: "ot_lc_arena", minScore: 1.0, allyW: 0.5 },
        ot_wisp_relocate: { rad: 380, dur: 3.5, fam: "", minScore: 1.0, allyW: 0.5 },
        ot_abyssal_underlord_dark_portal: { rad: 425, dur: 6.0, fam: "ot_underlord_rift", minScore: 1.0, allyW: 0.5 },
        ot_broodmother_spin_web: { rad: 500, dur: 8.0, fam: "ot_brood_web", minScore: 1.0, allyW: 0.5 },
        ot_monkey_king_wukongs_command: { rad: 550, dur: 8.0, fam: "ot_mk_ring", minScore: 1.5, allyW: 0.5 },
        ot_arc_warden_magnetic_field: { rad: 350, dur: 6.5, fam: "ot_arc_pylon", minScore: 1.0, allyW: 0.6 },
    } as Readonly<Record<string, { readonly rad: number; readonly dur: number; readonly fam: string; readonly minScore: number; readonly allyW: number } | undefined>>,
    otUnitTargetAoes: {
        ot_terrorblade_sunder: { rad: 325, isHpPct: true, minNear: 0 },
        ot_winter_wyvern_winters_curse: { rad: 500, isHpPct: false, minNear: 1 },
        ot_obsidian_destroyer_astral_imprisonment: { rad: 460, isHpPct: false, minNear: 0 },
        ot_shadow_demon_disruption: { rad: 240, isHpPct: false, minNear: 0 },
        ot_broodmother_spawn_spiderlings: { rad: 340, isHpPct: false, minNear: 0 },
        ot_batrider_flaming_lasso: { rad: 350, isHpPct: false, minNear: 0 },
        ot_enchantress_enchant: { rad: 260, isHpPct: false, minNear: 0 },
        ot_rubick_spell_steal: { rad: 380, isHpPct: false, minNear: 0 },
    } as Readonly<Record<string, { readonly rad: number; readonly isHpPct: boolean; readonly minNear: number } | undefined>>,
    otLineCones: {
        ot_earth_spirit_geomagnetic_grip: { halfW: 120, speed: 1200, fam: "", dur: 0, rootGate: false },
        ot_hoodwink_sharpshooter: { halfW: 100, speed: 2200, fam: "", dur: 0, rootGate: false },
        ot_shadow_demon_shadow_poison: { halfW: 120, speed: 1150, fam: "", dur: 0, rootGate: false },
        ot_puck_illusory_orb: { halfW: 130, speed: 900, fam: "", dur: 0, rootGate: false },
        ot_tusk_snowball: { halfW: 160, speed: 950, fam: "", dur: 0, rootGate: false },
        ot_clinkz_wind_walk: { halfW: 130, speed: 1600, fam: "", dur: 0, rootGate: false },
        ot_phantom_lancer_phantom_edge: { halfW: 130, speed: 1200, fam: "", dur: 0, rootGate: true },
        ot_dark_seer_surge: { halfW: 220, speed: 1400, fam: "", dur: 0, rootGate: true },
        ot_troll_warlord_whirling_axes: { halfW: 160, speed: 1500, fam: "", dur: 0, rootGate: false },
    } as Readonly<Record<string, { readonly halfW: number; readonly speed: number; readonly fam: string; readonly dur: number; readonly rootGate: boolean } | undefined>>,
};

if (IsServer()) {
    for (let s = 0; s <= Core.MAX_ENTITY_TRAIT_SLOTS; s++) {
        AM.subAbSinceByAbEnt[s] = 0;
        AM.subAbNextFireByAbEnt[s] = 0;
        AM.puckOrbX[s] = 0;
        AM.puckOrbY[s] = 0;
        AM.puckOrbDirX[s] = 0;
        AM.puckOrbDirY[s] = 0;
        AM.puckOrbAt[s] = -99;
        AM.aaTracerDist[s] = 900;
        AM.aaTracerLaunchAt[s] = 0;
        AM.kunkkaXTargetEnt[s] = -1;
        AM.kunkkaXIsAlly[s] = 0;
        AM.kunkkaXReturnAt[s] = 0;
        AM.kunkkaXExpireAt[s] = 0;
        AM.rubickLiftTargetEnt[s] = -1;
        AM.dbHammerX[s] = 0;
        AM.dbHammerY[s] = 0;
        AM.dbHammerUntil[s] = 0;
        AM.tinkerRearmHoldSince[s] = 0;
        AM.kazuraiNextCastAt[s] = 0;
        AM.emberLastRemX[s] = 0;
        AM.emberLastRemY[s] = 0;
        AM.emberLastRemAt[s] = -99;
    }
}

export function notifySubAbilityHidden(abEntIdx: number): void {
    if (abEntIdx > 0 && abEntIdx <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        AM.subAbSinceByAbEnt[abEntIdx] = 0;
    }
}

export function markDynamicTreesActive(untilTime: number): void {
    if (untilTime > AM.dynamicTreesUntil) {
        AM.dynamicTreesUntil = untilTime;
    }
}

export function areDynamicTreesActive(now: number): boolean {
    return now <= AM.dynamicTreesUntil;
}

export function resetAbilityMicroUnitSlot(uKey: number): void {
    if (!IsServer() || uKey < 0 || uKey > Core.MAX_ENTITY_TRAIT_SLOTS) return;
    resetSubAbility(uKey);
    clearCaster(uKey);
}

function resetSubAbility(index: number): void {
    AM.subAbSinceByAbEnt[index] = 0;
    AM.subAbNextFireByAbEnt[index] = 0;
    AM.subAbRef[index] = undefined;
}

function clearCaster(uKey: number): void {
    AM.puckOrbAt[uKey] = -99;
    AM.aaTracerDist[uKey] = 900;
    AM.aaTracerLaunchAt[uKey] = 0;
    AM.kunkkaXTargetEnt[uKey] = -1;
    AM.kunkkaXIsAlly[uKey] = 0;
    AM.kunkkaXReturnAt[uKey] = 0;
    AM.kunkkaXExpireAt[uKey] = 0;
    AM.rubickLiftTargetEnt[uKey] = -1;
    AM.dbHammerUntil[uKey] = 0;
    AM.tinkerRearmHoldSince[uKey] = 0;
    AM.kazuraiNextCastAt[uKey] = 0;
    AM.emberLastRemX[uKey] = 0;
    AM.emberLastRemY[uKey] = 0;
    AM.emberLastRemAt[uKey] = -99;
}

export function resetAllAbilityMicroState(): void {
    if (!IsServer()) return;
    AM.dynamicTreesUntil = 0;
    const units = Round.actors;
    const handles = Round.handles;
    for (let i = 0; i < units.count; i++) clearCaster(units.ids[i]);
    for (let i = 0; i < handles.count; i++) resetSubAbility(handles.ids[i]);
}

export function notifyAbilityMicroDispatched(
    uKey: number,
    ab: CDOTABaseAbility,
    abId: string,
    ux: number,
    uy: number,
    tx: number,
    ty: number,
    target: CDOTA_BaseNPC | undefined,
    arrival: number,
    now: number,
): void {
    const dynBlockerDur = DYNAMIC_BLOCKER_DURATION_BY_ID[abId];
    if (dynBlockerDur !== undefined) {
        Nav.notifyDynamicTerrainBlocker(dynBlockerDur);
    }
    if (abId === "furion_sprout") {
        markDynamicTreesActive(now + 5.5);
    } else if (abId === "item_ironwood_tree") {
        markDynamicTreesActive(now + 20.5);
    } else if (abId === "hoodwink_bushwhack" || abId === "furion_force_of_nature") {
        markDynamicTreesActive(now + 6.0);
    }

    if (uKey < 0 || uKey > Core.MAX_ENTITY_TRAIT_SLOTS) return;
    Round.actor(uKey);
    const casterTeam = ab.GetCaster()?.GetTeamNumber() ?? DotaTeam.GOODGUYS;

    if (abId === "puck_illusory_orb") {
        const dx = tx - ux;
        const dy = ty - uy;
        const dLen = math.max(1.0, math.sqrt(dx * dx + dy * dy));
        AM.puckOrbX[uKey] = ux;
        AM.puckOrbY[uKey] = uy;
        AM.puckOrbDirX[uKey] = dx / dLen;
        AM.puckOrbDirY[uKey] = dy / dLen;
        AM.puckOrbAt[uKey] = now + arrival;
    } else if (abId === "ancient_apparition_ice_blast") {
        const dx = tx - ux;
        const dy = ty - uy;
        AM.aaTracerDist[uKey] = math.max(250.0, math.sqrt(dx * dx + dy * dy));
        AM.aaTracerLaunchAt[uKey] = now + arrival;
    } else if (abId === "kunkka_x_marks_the_spot" && target !== undefined && !target.IsNull()) {
        AM.kunkkaXTargetEnt[uKey] = target.entindex() as number;
        if (target.GetTeamNumber() === casterTeam) {
            AM.kunkkaXIsAlly[uKey] = 1;
            AM.kunkkaXExpireAt[uKey] = now + arrival + 7.9;
            AM.kunkkaXReturnAt[uKey] = 0;
        } else {
            AM.kunkkaXIsAlly[uKey] = 0;
            AM.kunkkaXExpireAt[uKey] = now + arrival + 3.9;
            AM.kunkkaXReturnAt[uKey] = now + arrival + 2.4;
        }
    } else if (
        abId === "kunkka_torrent" &&
        AM.kunkkaXTargetEnt[uKey] > 0 &&
        AM.kunkkaXIsAlly[uKey] === 0 &&
        now < AM.kunkkaXExpireAt[uKey]
    ) {
        // `arrival` = Torrent `0.40s` cast point; Torrent erupts `1.60s` after `OnSpellStart` (`2.00s` total)!
        AM.kunkkaXReturnAt[uKey] = math.min(AM.kunkkaXExpireAt[uKey], now + arrival + 1.60);
    } else if (
        abId === "kunkka_ghostship" &&
        AM.kunkkaXTargetEnt[uKey] > 0 &&
        AM.kunkkaXIsAlly[uKey] === 0 &&
        now < AM.kunkkaXExpireAt[uKey]
    ) {
        // `arrival` = Boat `0.30s` cast point; Boat impacts `~3.10s` after `OnSpellStart` (`3.40s` total)!
        AM.kunkkaXReturnAt[uKey] = math.min(AM.kunkkaXExpireAt[uKey], now + arrival + 3.10);
    } else if (abId === "rubick_telekinesis" && target !== undefined && !target.IsNull()) {
        AM.rubickLiftTargetEnt[uKey] = target.entindex() as number;
    } else if (abId === "dawnbreaker_celestial_hammer") {
        AM.dbHammerX[uKey] = tx;
        AM.dbHammerY[uKey] = ty;
        AM.dbHammerUntil[uKey] = now + arrival + 2.6;
    } else if (abId === "ember_spirit_fire_remnant") {
        AM.emberLastRemX[uKey] = tx;
        AM.emberLastRemY[uKey] = ty;
        AM.emberLastRemAt[uKey] = now;
    } else if (abId === "kez_kazurai_katana") {
        AM.kazuraiNextCastAt[uKey] = now + 1.15;
    }

    // Record exact banish wake timestamps & anchor coordinates for `1-Frame Post-Banish Wake Alignment`:
    if (target !== undefined && !target.IsNull() && target.GetTeamNumber() !== casterTeam) {
        const tIdx = target.entindex() as number;
        let duration: number | undefined;
        if (abId === "item_wind_waker" || abId === "item_cyclone") {
            const rawCyclone = ab.GetSpecialValueFor("cyclone_duration");
            duration = rawCyclone > 0 ? rawCyclone : 2.5;
        } else {
            duration = BANISH_DURATION_BY_ID[abId];
        }
        if (duration !== undefined && duration > 0 && tIdx > 0) {
            Core.setPostBanishWakeTimeOnEnt(
                tIdx,
                now + arrival + duration,
                target.GetTeamNumber(),
                tx,
                ty,
                Nav.getArenaCellZ(tx, ty),
                now + arrival + 0.35,
                target,
            );
        }
    }
}

export function isTargetInLockedTeamZone(cand: CDOTA_BaseNPC, myTeam: DotaTeam, ex: number, ey: number): boolean {
    if (
        cand.HasModifier("modifier_faceless_void_chronosphere_freeze") ||
        cand.HasModifier("mod_ot_u_chrono_freeze") ||
        cand.HasModifier("modifier_enigma_black_hole_pull") ||
        cand.HasModifier("modifier_legion_commander_duel") ||
        cand.HasModifier("mod_ot_u_creature_duel")
    ) {
        return true;
    }
    return (
        UnitEventHub.hasOverlappingGroundZone("chrono_cube", myTeam, ex, ey, 90, 0.2) ||
        UnitEventHub.hasOverlappingGroundZone("static_storm", myTeam, ex, ey, 90, 0.2)
    );
}

/** Zero-allocation centroid calculation writing into `AM.centroidX/Y/Count`. */
function computeCacheCentroidIntoScratch(
    cache: Core.TeamSpatialCache,
    fallbackX: number,
    fallbackY: number,
    excludeEntIdx = -1,
): void {
    let sx = 0;
    let sy = 0;
    let cnt = 0;
    for (let i = 0; i < cache.count; i++) {
        if (cache.entIdx[i] === excludeEntIdx || cache.isOther[i]) continue;
        sx += cache.x[i];
        sy += cache.y[i];
        cnt += 1;
    }
    AM.centroidCount = cnt;
    if (cnt > 0) {
        AM.centroidX = sx / cnt;
        AM.centroidY = sy / cnt;
    } else {
        AM.centroidX = fallbackX;
        AM.centroidY = fallbackY;
    }
}

/**
 * Paired Sub-Ability Release (`ab.entindex()`-keyed independent timers + channeled `Onslaught`/`Illuminate` support):
 */
export function tryReleasePairedSubAbility(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    isChanneling: boolean,
): boolean {
    const unit = ctx.curUnit!;
    const uEntIdx = unit.entindex();
    const uKey = ctx.uKey;
    const now = ctx.now;
    const enemyCache = ctx.enemyCache;
    const myCache = ctx.myCache;

    const abIdx = ab.entindex() as number;
    if (abIdx <= 0 || abIdx > Core.MAX_ENTITY_TRAIT_SLOTS) return false;

    if (AM.subAbRef[abIdx] !== ab) {
        Round.handle(abIdx);
        AM.subAbRef[abIdx] = ab;
        AM.subAbSinceByAbEnt[abIdx] = 0;
        AM.subAbNextFireByAbEnt[abIdx] = 0;
    }
    let since = AM.subAbSinceByAbEnt[abIdx];
    if (since <= 0 || now < since || now - since > 18.0) {
        since = now;
        AM.subAbSinceByAbEnt[abIdx] = now;
    }

    if (ab.GetLevel() <= 0 || !ab.IsActivated() || !ab.IsCooldownReady() || !ab.IsFullyCastable() || !ab.IsOwnersManaEnough()) {
        return false;
    }

    const abName = ab.GetAbilityName();
    if (
        isChanneling &&
        abName !== "primal_beast_onslaught_release" &&
        abName !== "hoodwink_sharpshooter_release" &&
        abName !== "keeper_of_the_light_illuminate_end" &&
        abName !== "keeper_of_the_light_spirit_form_illuminate_end" &&
        (getSafeBehaviorBits(ab) & AbilityBehavior.DONT_CANCEL_CHANNEL) === 0
    ) {
        return false;
    }

    const elapsed = now - since;
    const hpPct = ctx.casterHpPct;

    if (abName === "phoenix_launch_fire_spirit") {
        if (now < (AM.subAbNextFireByAbEnt[abIdx] ?? 0) || Core.localEnemyCount <= 0) return false;
        let bestCi = -1;
        let bestVal = -1;
        for (let i = 0; i < Core.localEnemyCount; i++) {
            const ci = Core.localCacheIdx[i];
            if (Core.localDistSq[i] > 1380 * 1380) continue;
            const cand = enemyCache.ent[ci];
            if (cand === undefined || cand.IsMagicImmune()) continue;
            const unburned = !cand.HasModifier("modifier_phoenix_fire_spirit_burn");
            const val = (unburned ? 2.0 : 0.25) + enemyCache.avgAtkDmg[ci] * Core.TACTICAL.unburnedThreat;
            if (val > bestVal) {
                bestVal = val;
                bestCi = ci;
            }
        }
        if (bestCi < 0) return false;
        const offsetX = enemyCache.x[bestCi] - ctx.ux;
        const offsetY = enemyCache.y[bestCi] - ctx.uy;
        const leadT = math.min(0.45, math.sqrt(offsetX * offsetX + offsetY * offsetY) / 900.0);
        const aimX = Core.clampUnitArenaX(enemyCache.x[bestCi] + enemyCache.velX[bestCi] * leadT);
        const aimY = Core.clampUnitArenaY(enemyCache.y[bestCi] + enemyCache.velY[bestCi] * leadT);
        const ok = Core.issueValidatedOrder(
            uEntIdx, UnitOrder.CAST_POSITION, undefined, ab.entindex(),
            Core.getScratchOrderVec(aimX, aimY, enemyCache.z[bestCi]),
        );
        if (ok) AM.subAbNextFireByAbEnt[abIdx] = now + 0.45;
        return ok;
    }

    if (abName === "puck_ethereal_jaunt") {
        const orbDt = now - AM.puckOrbAt[uKey];
        if (orbDt < 0.35 || orbDt > 2.95) return false;
        const ox = Core.clampUnitArenaX(AM.puckOrbX[uKey] + AM.puckOrbDirX[uKey] * 651.0 * orbDt);
        const oy = Core.clampUnitArenaY(AM.puckOrbY[uKey] + AM.puckOrbDirY[uKey] * 651.0 * orbDt);
        const travelSq = (ox - ctx.ux) * (ox - ctx.ux) + (oy - ctx.uy) * (oy - ctx.uy);
        if (travelSq < 450.0 * 450.0) return false;
        if (!Nav.queryArenaCellWalkableAndZ(ox, oy, ctx.uz, 72.0)) return false;

        const enemiesAtOrb = Core.countCachedUnitsNearPoint(enemyCache, ox, oy, 385.0);
        let minEnemyDistAtOrbSq = 1e15;
        for (let i = 0; i < enemyCache.count; i++) {
            const offsetX = enemyCache.x[i] - ox;
            const offsetY = enemyCache.y[i] - oy;
            const dSq = offsetX * offsetX + offsetY * offsetY;
            if (dSq < minEnemyDistAtOrbSq) minEnemyDistAtOrbSq = dSq;
        }
        const curNearDist = math.sqrt(ctx.nearestDistSq);
        const fleeingSafe =
            hpPct < 0.42 &&
            enemiesAtOrb === 0 &&
            math.sqrt(minEnemyDistAtOrbSq) > curNearDist + 220.0;
        const riftAb = unit.FindAbilityByName("puck_waning_rift");
        const coilAb = unit.FindAbilityByName("puck_dream_coil");
        const riftReady =
            riftAb !== undefined &&
            !riftAb.IsNull() &&
            riftAb.GetLevel() > 0 &&
            riftAb.IsCooldownReady() &&
            riftAb.IsOwnersManaEnough();
        const coilReady =
            coilAb !== undefined &&
            !coilAb.IsNull() &&
            coilAb.GetLevel() > 0 &&
            coilAb.IsCooldownReady() &&
            coilAb.IsOwnersManaEnough();
        const comboReady = hpPct >= 0.55 && enemiesAtOrb >= 2 && (riftReady || coilReady);
        if (!fleeingSafe && !comboReady) return false;
        const ok = Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, ab.entindex());
        if (ok) AM.subAbSinceByAbEnt[abIdx] = 0;
        return ok;
    }

    if (abName === "rubick_telekinesis_land") {
        if (elapsed < 0.25) return false;
        // Solve AoE landing within `375u` throw range around the LIFTED TARGET (not `1100u` around Rubick!):
        let liftCi = -1;
        const trackedLiftEnt = AM.rubickLiftTargetEnt[uKey];
        if (trackedLiftEnt > 0 && trackedLiftEnt <= Core.MAX_ENTITY_TRAIT_SLOTS) {
            liftCi = enemyCache.idxByEnt[trackedLiftEnt];
        }
        if (liftCi < 0) {
            for (let i = 0; i < enemyCache.count; i++) {
                if (enemyCache.ent[i]?.HasModifier("modifier_rubick_telekinesis") === true) {
                    liftCi = i;
                    break;
                }
            }
        }
        if (liftCi < 0) return false;
        const lx = enemyCache.x[liftCi];
        const ly = enemyCache.y[liftCi];
        const lz = enemyCache.z[liftCi];
        const liftedEnt = enemyCache.entIdx[liftCi];

        let bestX = 0;
        let bestY = 0;
        let bestZ = lz;
        let bestHits = 0;
        for (let i = 0; i < enemyCache.count; i++) {
            if (i === liftCi) continue;
            const dx = enemyCache.x[i] - lx;
            const dy = enemyCache.y[i] - ly;
            const d = math.sqrt(dx * dx + dy * dy);
            if (d > 680.0) continue;
            const step = math.min(375.0, d);
            const tx = d > 1.0 ? Core.clampUnitArenaX(lx + (dx / d) * step) : lx;
            const ty = d > 1.0 ? Core.clampUnitArenaY(ly + (dy / d) * step) : ly;
            if (!Nav.queryArenaCellWalkableAndZ(tx, ty, lz, 64.0)) continue;
            const hits = Core.countCachedUnitsNearPoint(enemyCache, tx, ty, 325.0, liftedEnt);
            if (hits > bestHits) {
                bestHits = hits;
                bestX = tx;
                bestY = ty;
                bestZ = Nav.getArenaCellZ(tx, ty);
            }
        }
        if (bestHits <= 0) {
            // Solo target: toss 350u toward allied centroid!
            computeCacheCentroidIntoScratch(myCache, ctx.ux, ctx.uy);
            const dx = AM.centroidX - lx;
            const dy = AM.centroidY - ly;
            const d = math.max(1.0, math.sqrt(dx * dx + dy * dy));
            bestX = Core.clampUnitArenaX(lx + (dx / d) * math.min(375.0, d));
            bestY = Core.clampUnitArenaY(ly + (dy / d) * math.min(375.0, d));
            if (!Nav.queryArenaCellWalkableAndZ(bestX, bestY, lz, 64.0)) return false;
            bestZ = Nav.getArenaCellZ(bestX, bestY);
        }
        const ok = Core.issueValidatedOrder(
            uEntIdx, UnitOrder.CAST_POSITION, undefined, ab.entindex(), Core.getScratchOrderVec(bestX, bestY, bestZ),
        );
        if (ok) {
            AM.subAbSinceByAbEnt[abIdx] = 0;
            AM.rubickLiftTargetEnt[uKey] = -1;
        }
        return ok;
    }

    if (abName === "ot_marci_grapple_throw") {
        if (elapsed < 0.20) return false;
        const maxThrowR = 850.0 + unit.GetCastRangeBonus();
        const cRes = Core.solveBestCircleAoE(
            ctx.ux, ctx.uy, ctx.uz, enemyCache, 300.0, maxThrowR, false, 0.1, now, ctx.reservedDisableUntil, 0, undefined, 0.15,
        );
        let aimX = ctx.ux;
        let aimY = ctx.uy;
        let aimZ = ctx.uz;
        if (cRes.found) {
            aimX = cRes.x;
            aimY = cRes.y;
            aimZ = cRes.z;
        } else if (ctx.nearestCi >= 0) {
            const nCi = ctx.nearestCi;
            const dx = enemyCache.x[nCi] - ctx.ux;
            const dy = enemyCache.y[nCi] - ctx.uy;
            const d = math.max(1.0, math.sqrt(dx * dx + dy * dy));
            const step = math.min(maxThrowR, d);
            aimX = Core.clampUnitArenaX(ctx.ux + (dx / d) * step);
            aimY = Core.clampUnitArenaY(ctx.uy + (dy / d) * step);
            aimZ = Nav.getArenaCellZ(aimX, aimY);
        } else {
            const fwd = unit.GetForwardVector();
            aimX = Core.clampUnitArenaX(ctx.ux - fwd.x * 275.0);
            aimY = Core.clampUnitArenaY(ctx.uy - fwd.y * 275.0);
            aimZ = Nav.getArenaCellZ(aimX, aimY);
        }
        const ok = Core.issueValidatedOrder(
            uEntIdx, UnitOrder.CAST_POSITION, undefined, ab.entindex(), Core.getScratchOrderVec(aimX, aimY, aimZ),
        );
        if (ok) AM.subAbSinceByAbEnt[abIdx] = 0;
        return ok;
    }

    if (abName === "ember_spirit_activate_fire_remnant") {
        if (
            elapsed < 0.25 ||
            Core.localEnemyCount <= 0 ||
            unit.HasModifier("modifier_ember_spirit_sleight_of_fist_caster")
        ) {
            return false;
        }
        const hasTrackedRem = AM.emberLastRemAt[uKey] > 0 && now - AM.emberLastRemAt[uKey] <= 42.0;
        if (hpPct < 0.35) {
            if (!hasTrackedRem) return false;
            const rx = AM.emberLastRemX[uKey];
            const ry = AM.emberLastRemY[uKey];
            if (Core.countCachedUnitsNearPoint(enemyCache, rx, ry, 380.0) > 0) return false;
            const ok = Core.issueValidatedOrder(
                uEntIdx, UnitOrder.CAST_POSITION, undefined, ab.entindex(),
                Core.getScratchOrderVec(rx, ry, Nav.getArenaCellZ(rx, ry)),
            );
            if (ok) {
                AM.subAbSinceByAbEnt[abIdx] = 0;
                AM.emberLastRemAt[uKey] = -99;
            }
            return ok;
        }
        if (
            hasTrackedRem &&
            Core.countCachedUnitsNearPoint(enemyCache, AM.emberLastRemX[uKey], AM.emberLastRemY[uKey], 450.0) <= 0
        ) {
            return false;
        }
        const ci = Core.localCacheIdx[0];
        const ok = Core.issueValidatedOrder(
            uEntIdx, UnitOrder.CAST_POSITION, undefined, ab.entindex(),
            Core.getScratchOrderVec(enemyCache.x[ci], enemyCache.y[ci], enemyCache.z[ci]),
        );
        if (ok) {
            AM.subAbSinceByAbEnt[abIdx] = 0;
            AM.emberLastRemAt[uKey] = -99;
        }
        return ok;
    }

    if (abName === "ancient_apparition_ice_blast_release") {
        // Uncapped `dist / 1500` measured from exact tracer launch timestamp (`AM.aaTracerLaunchAt`)!
        const tracerElapsed = AM.aaTracerLaunchAt[uKey] > 0 ? now - AM.aaTracerLaunchAt[uKey] : elapsed;
        const targetFlightSec = math.max(0.20, AM.aaTracerDist[uKey] / 1500.0);
        if (tracerElapsed < targetFlightSec - 0.06) return false;
        const ok = Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, ab.entindex());
        if (ok) {
            AM.subAbSinceByAbEnt[abIdx] = 0;
            AM.aaTracerLaunchAt[uKey] = 0;
        }
        return ok;
    }

    if (abName === "kunkka_return") {
        if (AM.kunkkaXExpireAt[uKey] > 0 && now >= AM.kunkkaXExpireAt[uKey]) {
            AM.kunkkaXTargetEnt[uKey] = -1;
            AM.kunkkaXReturnAt[uKey] = 0;
            AM.kunkkaXExpireAt[uKey] = 0;
            return false;
        }
        if (AM.kunkkaXIsAlly[uKey] === 1) {
            const aEnt = AM.kunkkaXTargetEnt[uKey];
            const aCi = aEnt > 0 && aEnt <= Core.MAX_ENTITY_TRAIT_SLOTS ? myCache.idxByEnt[aEnt] : -1;
            if (aCi < 0 || myCache.hpPct[aCi] > 0.30) return false;
        } else {
            const retCp = math.max(0.0, ab.GetCastPoint());
            const due =
                AM.kunkkaXReturnAt[uKey] > 0
                    ? now + retCp >= AM.kunkkaXReturnAt[uKey] - 0.05
                    : elapsed >= 1.85;
            if (!due) return false;
        }
        const ok = Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, ab.entindex());
        if (ok) {
            AM.kunkkaXTargetEnt[uKey] = -1;
            AM.kunkkaXIsAlly[uKey] = 0;
            AM.kunkkaXReturnAt[uKey] = 0;
            AM.kunkkaXExpireAt[uKey] = 0;
            AM.subAbSinceByAbEnt[abIdx] = 0;
        }
        return ok;
    }

    if (abName === "phoenix_icarus_dive_stop") {
        const novaAb =
            unit.FindAbilityByName("phoenix_supernova") ?? unit.FindAbilityByName("ot_phoenix_supernova");
        const novaReady = novaAb !== undefined && !novaAb.IsNull() && novaAb.GetLevel() > 0 && novaAb.IsCooldownReady();
        const enemiesNear900 = Core.countCachedUnitsNearPoint(enemyCache, ctx.ux, ctx.uy, 900.0);
        const enemiesNear550 = Core.countCachedUnitsNearPoint(enemyCache, ctx.ux, ctx.uy, 550.0);
        // `< 40% HP` without Supernova: NEVER stop at far apex — ride the full `2.0s` return ellipse safely back!
        const novaApexDrop = hpPct <= 0.45 && novaReady && elapsed >= 0.90 && elapsed <= 1.15 && enemiesNear900 >= 2;
        const healthyApexStop =
            hpPct >= 0.55 &&
            elapsed >= 0.98 &&
            elapsed <= 1.12 &&
            enemiesNear550 >= 1 &&
            enemiesNear550 <= 3;
        if (!novaApexDrop && !healthyApexStop) return false;
        const ok = Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, ab.entindex());
        if (ok) AM.subAbSinceByAbEnt[abIdx] = 0;
        return ok;
    }

    if (abName === "bane_nightmare_end") {
        // Wake Nightmared ALLIES ONLY — never cancel Nightmare on an enemy!
        if (elapsed < 0.9) return false;
        let hasSafeNightmaredAlly = false;
        for (let i = 0; i < myCache.count; i++) {
            const ally = myCache.ent[i];
            if (
                ally !== undefined &&
                !ally.IsNull() &&
                ally.IsAlive() &&
                ally.HasModifier("modifier_bane_nightmare") &&
                (myCache.hpPct[i] >= 0.25 || Core.getIncomingSpellAndProjBurstOnEnt(myCache.entIdx[i], now) <= 0)
            ) {
                hasSafeNightmaredAlly = true;
                break;
            }
        }
        if (!hasSafeNightmaredAlly) return false;
        const ok = Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, ab.entindex());
        if (ok) AM.subAbSinceByAbEnt[abIdx] = 0;
        return ok;
    }

    if (abName === "dawnbreaker_converge") {
        if (elapsed < 0.75) return false;
        const hammerTracked = now <= AM.dbHammerUntil[uKey];
        const enemiesNearHammer = hammerTracked
            ? Core.countCachedUnitsNearPoint(enemyCache, AM.dbHammerX[uKey], AM.dbHammerY[uKey], 400.0)
            : Core.countCachedUnitsNearPoint(enemyCache, ctx.ux, ctx.uy, 600.0);
        const offensiveConverge = hpPct >= 0.50 && enemiesNearHammer >= 1;
        const defensiveEscape = hpPct < 0.42 && hammerTracked && enemiesNearHammer === 0 && ctx.nearestDistSq <= 340 * 340;
        if (!offensiveConverge && !defensiveEscape) return false;
        const ok = Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, ab.entindex());
        if (ok) AM.subAbSinceByAbEnt[abIdx] = 0;
        return ok;
    }

    if (abName === "hoodwink_sharpshooter_release") {
        if (hpPct < 0.30 && elapsed >= 1.0) {
            const ok = Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, ab.entindex());
            if (ok) AM.subAbSinceByAbEnt[abIdx] = 0;
            return ok;
        }
        if (elapsed < 1.55) return false;
        const fwd = unit.GetForwardVector();
        let inCone = false;
        let leavingEdge = false;
        for (let i = 0; i < enemyCache.count; i++) {
            const rx = enemyCache.x[i] - ctx.ux;
            const ry = enemyCache.y[i] - ctx.uy;
            const proj = rx * fwd.x + ry * fwd.y;
            if (proj > 40.0 && proj <= 3000.0) {
                const perpSq = rx * rx + ry * ry - proj * proj;
                if (perpSq <= 135.0 * 135.0) {
                    inCone = true;
                    if (perpSq >= 82.0 * 82.0) leavingEdge = true;
                }
            }
        }
        if (!(inCone && (elapsed >= 2.95 || leavingEdge))) return false;
        const ok = Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, ab.entindex());
        if (ok) AM.subAbSinceByAbEnt[abIdx] = 0;
        return ok;
    }

    if (abName === "elder_titan_return_spirit") {
        if (isChanneling || elapsed < 3.2) return false;
        const stompAb = unit.FindAbilityByName("elder_titan_echo_stomp");
        if (
            stompAb !== undefined &&
            !stompAb.IsNull() &&
            stompAb.GetLevel() > 0 &&
            stompAb.GetCooldownTimeRemaining() <= 0.8 &&
            stompAb.IsOwnersManaEnough() &&
            elapsed < 6.5
        ) {
            return false;
        }
        const ok = Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, ab.entindex());
        if (ok) AM.subAbSinceByAbEnt[abIdx] = 0;
        return ok;
    }

    const shouldRelease =
        ((abName === "keeper_of_the_light_illuminate_end" || abName === "keeper_of_the_light_spirit_form_illuminate_end") &&
            ((elapsed >= 2.8 && Core.localEnemyCount > 0) || (hpPct < 0.35 && elapsed >= 1.0))) ||
        (abName === "pangolier_rollup_stop" && elapsed >= 1.2 && Core.countCachedUnitsNearPoint(enemyCache, ctx.ux, ctx.uy, 420) === 0) ||
        (abName === "pangolier_gyroshell_stop" && elapsed >= 2.0 && enemyCache.count === 0) ||
        (abName === "life_stealer_consume" && (elapsed >= 1.4 || hpPct >= 0.9)) ||
        ((abName === "shredder_return_chakram" || abName === "shredder_return_chakram_2") &&
            (elapsed >= 3.2 || ctx.manaRatio < 0.18 || Core.localEnemyCount <= 0)) ||
        (abName === "nyx_assassin_unburrow" &&
            elapsed >= 2.5 &&
            Core.countCachedUnitsNearPoint(enemyCache, ctx.ux, ctx.uy, 850) === 0) ||
        (abName === "templar_assassin_trap" && elapsed >= 0.55 && Core.localEnemyCount > 0) ||
        (abName === "tusk_launch_snowball" && elapsed >= 0.4) ||
        (abName === "primal_beast_onslaught_release" &&
            (unit.HasModifier("modifier_primal_beast_onslaught_movement_adjustable")
                ? ctx.nearestDistSq <= 220 * 220 && elapsed >= 0.2
                : elapsed >= math.min(1.45, math.max(0.35, math.sqrt(ctx.nearestDistSq) / 1150.0)))) ||
        (abName === "naga_siren_song_of_the_siren_cancel" && (elapsed >= 2.8 || hpPct >= 0.72)) ||
        (abName === "kez_shodo_sai_parry_cancel" &&
            elapsed >= 0.55 &&
            ((ctx.myCacheIdx >= 0 ? ctx.myCache.lockAttackerCnt[ctx.myCacheIdx] : 0) === 0 ||
                Core.countCachedUnitsNearPoint(enemyCache, ctx.ux, ctx.uy, 360) === 0)) ||
        (abName === "shadow_demon_shadow_poison_release" && elapsed >= 4.0);

    if (!shouldRelease) return false;
    const ok = Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, ab.entindex());
    if (ok) AM.subAbSinceByAbEnt[abIdx] = 0;
    return ok;
}

/**
 * `Blink -> Payoff` 2-Spell Lookahead:
 */
export function tryEvalBlinkIntoPayoffCombo(ctx: TacticalEvalContext, castBonus: number): void {
    const unit = ctx.curUnit!;
    if (unit.IsRooted() || !unit.HasMovementCapability() || ctx.casterHpPct < 0.45) return;

    let blinkAb: CDOTABaseAbility | undefined;
    let blinkSpec: AiCastSpec | undefined;
    let blinkBeh = 0;
    let payoffSpec: AiCastSpec | undefined;
    let payoffAb: CDOTABaseAbility | undefined;
    let payoffMeta: { readonly rad: number; readonly minHits: number } | undefined;

    for (let c = 0; c < ctx.candCount; c++) {
        const sp = ctx.candSpec[c]!;
        const ab = ctx.candAb[c]!;
        if (
            blinkAb === undefined &&
            (sp.id === "item_blink" ||
                sp.id === "item_overwhelming_blink" ||
                sp.id === "item_swift_blink" ||
                sp.id === "item_arcane_blink" ||
                sp.id === "item_ot_tw_arcane_blink" ||
                sp.id === "antimage_blink" ||
                sp.id === "queenofpain_blink")
        ) {
            blinkAb = ab;
            blinkSpec = sp;
            blinkBeh = ctx.candBeh[c];
        }
        const pm = BLINK_PAYOFF_SPELLS[sp.id];
        if (pm !== undefined && payoffMeta === undefined) {
            payoffSpec = sp;
            payoffAb = ab;
            payoffMeta = pm;
        }
    }

    const hasActiveEpicenter = unit.HasModifier("modifier_sandking_epicenter");
    if (blinkAb === undefined || blinkSpec === undefined) return;
    if (!hasActiveEpicenter && (payoffAb === undefined || payoffSpec === undefined || payoffMeta === undefined)) return;

    const blinkMana = math.floor(Core.getEffManaCost(blinkAb));
    const payoffMana = payoffAb !== undefined ? math.floor(Core.getEffManaCost(payoffAb)) : 0;
    if (!blinkAb.IsOwnersManaEnough() || (payoffAb !== undefined && (!payoffAb.IsOwnersManaEnough() || ctx.curMana < blinkMana + payoffMana))) {
        return;
    }

    const rawBlinkR = blinkAb.GetCastRange(Core.ZERO_VEC, undefined);
    const blinkR = (rawBlinkR > 0 ? math.min(1600, rawBlinkR) : 1200) + castBonus;
    const rad = hasActiveEpicenter ? 450 : payoffMeta!.rad;
    let minHits = hasActiveEpicenter ? 1 : payoffMeta!.minHits;
    if (ctx.enemyCache.nonOtherCount <= 2) {
        minHits = 1;
    }

    if (Core.countCachedUnitsNearPoint(ctx.enemyCache, ctx.ux, ctx.uy, rad * 0.85) >= minHits) return;

    const cRes = Core.solveBestCircleAoE(
        ctx.ux, ctx.uy, ctx.uz, ctx.enemyCache, rad, blinkR, !hasActiveEpicenter && payoffSpec?.isDisable === true, 0.25, ctx.now, ctx.reservedDisableUntil, 0, undefined, 0.0,
        !hasActiveEpicenter && payoffSpec?.piercesBkb === true,
    );
    if (!cRes.found) return;
    if (cRes.hits < minHits) {
        let hitsBossOrLeader = false;
        if (cRes.hits >= 1) {
            for (let m = 0; m < Core.outAoEHitCount; m++) {
                const hitEnt = Core.outAoEHitEntIndices[m];
                if (
                    hitEnt > 0 &&
                    (hasUnitFlag(hitEnt, UnitFlag.IS_ENEMY_LEADER | UnitFlag.IS_COMMANDER) ||
                        hasUnitFlag2(hitEnt, UnitFlag2.ENEMY_CM_HERO))
                ) {
                    hitsBossOrLeader = true;
                    break;
                }
            }
        }
        if (!hitsBossOrLeader) return;
        const bdx = cRes.x - ctx.ux;
        const bdy = cRes.y - ctx.uy;
        const nearRad = rad * 0.85;
        if (bdx * bdx + bdy * bdy <= nearRad * nearRad) return;
    }
    if (!Nav.queryArenaCellWalkableAndZ(cRes.x, cRes.y, cRes.z, 64.0)) return;

    const baseWeight = hasActiveEpicenter ? 2.46 : math.max(2.38, payoffSpec!.weight - 0.01);
    const cp = blinkSpec.isItem ? 0.0 : math.max(0, blinkAb.GetCastPoint());
    if (ctx.commitWinner(baseWeight, blinkAb, blinkSpec, blinkBeh, UnitOrder.CAST_POSITION, cp, cp)) {
        ctx.x = cRes.x;
        ctx.y = cRes.y;
        ctx.z = Nav.getArenaCellZ(cRes.x, cRes.y);
    }
}

function isUnitTossGrabEligible(u: CDOTA_BaseNPC | undefined, _eIdx: number): boolean {
    if (
        u === undefined ||
        u.IsNull() ||
        !u.IsAlive() ||
        u.IsAncient() ||
        u.IsOther() ||
        u.IsBuilding() ||
        u.IsInvulnerable() ||
        u.IsOutOfGame()
    ) {
        return false;
    }
    return !u.HasModifier("modifier_faceless_void_chronosphere_freeze") && !u.HasModifier("mod_ot_u_chrono_freeze");
}

function evalShredderLifelineMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
    cp: number,
): "HANDLED" {
    const unit = ctx.curUnit!;
    if (unit.IsRooted() || !unit.HasMovementCapability()) return "HANDLED";
    const ux = ctx.ux;
    const uy = ctx.uy;
    const uz = ctx.uz;
    const enemyCache = ctx.enemyCache;

    const cRes = Core.solveBestCircleAoE(
        ux, uy, uz, enemyCache, 225.0, effRange, false, cp, ctx.now, undefined, 0, undefined, 0.15,
    );
    let aimX = 0;
    let aimY = 0;
    let aimZ = uz;
    let hasAim = false;
    if (cRes.found && cRes.hits >= 1) {
        aimX = cRes.x;
        aimY = cRes.y;
        aimZ = cRes.z;
        hasAim = true;
    } else if (ctx.nearestCi >= 0 && ctx.nearestDistSq <= (effRange + 140.0) * (effRange + 140.0)) {
        const nCi = ctx.nearestCi;
        const dx = enemyCache.x[nCi] - ux;
        const dy = enemyCache.y[nCi] - uy;
        const d = math.max(1.0, math.sqrt(dx * dx + dy * dy));
        const step = math.min(effRange, d);
        aimX = Core.clampUnitArenaX(ux + (dx / d) * step);
        aimY = Core.clampUnitArenaY(uy + (dy / d) * step);
        aimZ = Nav.getArenaCellZ(aimX, aimY);
        hasAim = true;
    }
    if (hasAim && ctx.commitWinner(spec.weight * Core.iausCompensate(0.86 * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp + 0.25)) {
        ctx.x = aimX;
        ctx.y = aimY;
        ctx.z = aimZ;
    }
    return "HANDLED";
}

function evalVenomancerBroodUrnMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
    cp: number,
): "HANDLED" | "PASS" {
    const unit = ctx.curUnit!;
    if (!unit.HasModifier("modifier_ot_overhaul_brood_urn_hook")) return "PASS";
    const ux = ctx.ux;
    const uy = ctx.uy;
    const uz = ctx.uz;
    const enemyCache = ctx.enemyCache;

    const allies = FindUnitsInRadius(
        ctx.myTeam,
        Core.getScratchOrderVec(ux, uy, uz),
        undefined,
        effRange + 150.0,
        UnitTargetTeam.FRIENDLY,
        UnitTargetType.OTHER + UnitTargetType.BASIC,
        UnitTargetFlags.NONE,
        FindOrder.ANY,
        false,
    );
    const mergeMap = UnitStateSoA.wardMerged;

    let bestScore = -1;
    let bestX = 0;
    let bestY = 0;
    let bestZ = uz;
    for (let i = 0; i < allies.length; i++) {
        const w = allies[i];
        if (w === undefined || w.IsNull() || !w.IsAlive()) continue;
        if (string.find(w.GetUnitName(), "npc_dota_venomancer_plague_ward", 1, true)[0] !== 1) continue;
        const record = mergeMap[w.entindex() as number];
        const merges = record?.unit === w ? record.count : 0;
        if (merges >= 15) continue;

        const wp = w.GetAbsOrigin();
        const enemiesNear = Core.countCachedUnitsNearPoint(enemyCache, wp.x, wp.y, 650.0);
        if (enemiesNear <= 0) continue;

        const dx = wp.x - ux;
        const dy = wp.y - uy;
        const d = math.sqrt(dx * dx + dy * dy);
        if (d > effRange + 132.0) continue;

        let cx: number;
        let cy: number;
        if (d > effRange) {
            const pull = d - effRange + 12.0;
            if (pull > 138.0) continue;
            cx = Core.clampUnitArenaX(wp.x - (dx / d) * pull);
            cy = Core.clampUnitArenaY(wp.y - (dy / d) * pull);
        } else {
            const off = math.min(48.0, d);
            cx = Core.clampUnitArenaX(d > 1.0 ? wp.x - (dx / d) * off : wp.x + 48.0);
            cy = Core.clampUnitArenaY(d > 1.0 ? wp.y - (dy / d) * off : wp.y);
        }
        if ((cx - wp.x) * (cx - wp.x) + (cy - wp.y) * (cy - wp.y) > 140.0 * 140.0) continue;
        if (!Nav.queryArenaCellWalkableAndZ(cx, cy, wp.z, 72.0)) {
            if (d <= effRange && Nav.queryArenaCellWalkableAndZ(wp.x, wp.y, wp.z, 72.0)) {
                cx = wp.x;
                cy = wp.y;
            } else {
                continue;
            }
        }
        const s = merges * 10.0 + enemiesNear;
        if (s > bestScore) {
            bestScore = s;
            bestX = cx;
            bestY = cy;
            bestZ = Nav.getArenaCellZ(cx, cy);
        }
    }
    if (bestScore >= 0) {
        if (ctx.commitWinner(spec.weight * Core.iausCompensate(0.92 * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp)) {
            ctx.x = bestX;
            ctx.y = bestY;
            ctx.z = bestZ;
        }
        return "HANDLED";
    }
    return "PASS";
}

function evalTinyTossTreeMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
    cp: number,
): "HANDLED" | "PASS" {
    const unit = ctx.curUnit!;
    const grabMod = unit.FindModifierByName("modifier_tiny_tree_grab");
    const stacks = grabMod !== undefined && !grabMod.IsNull() ? grabMod.GetStackCount() : 0;
    if (stacks <= 1 || ctx.nearestDistSq > 450.0 * 450.0) {
        return "PASS";
    }

    const enemyCache = ctx.enemyCache;
    const now = ctx.now;
    const rawBonus = ab.GetSpecialValueFor("bonus_damage");
    const bonusPct = (rawBonus > 0 ? rawBonus : 20) * 0.01;
    let lethalTgt: CDOTA_BaseNPC | undefined;
    let lethalCi = -1;
    let lethalDmg = 0;

    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        if (enemyCache.isOther[ci]) continue;
        const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
        if (Core.localDistSq[i] > maxR * maxR) continue;
        const cand = enemyCache.ent[ci];
        const eIdx = enemyCache.entIdx[ci];
        if (!ctx.canTarget(unit, ab, spec.id, cand)) continue;
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if ((def & (Core.TargetDefenseFlag.BORROWED_TIME | Core.TargetDefenseFlag.AEON_DISK | Core.TargetDefenseFlag.WRAITH_GHOST)) !== 0) {
            continue;
        }
        const rawToss = math.max(Core.TACTICAL.tinyTossMinAttack, unit.GetAverageTrueAttackDamage(cand)) * (1.0 + bonusPct);
        const estDmg = Core.estimateMitigatedDamage(rawToss, "PHYSICAL", enemyCache.armor[ci], enemyCache.mr[ci]);
        const remHp = enemyCache.hp[ci] - enemyCache.estIncomingDmg[ci] - Core.getInFlightDamageOnEnt(eIdx, now);
        if (remHp > 0 && estDmg >= remHp) {
            lethalTgt = cand;
            lethalCi = ci;
            lethalDmg = estDmg;
            break;
        }
    }

    if (lethalTgt !== undefined && ctx.commitWinner(spec.weight * 0.96, ab, spec, beh, UnitOrder.CAST_TARGET, cp, cp + 0.25)) {
        ctx.target = lethalTgt;
        ctx.estTargetCi = lethalCi;
        ctx.estTargetDmg = lethalDmg;
    }
    return "HANDLED";
}

function evalOracleFatesEdictMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
    cp: number,
): "HANDLED" {
    const unit = ctx.curUnit!;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const myCache = ctx.myCache;
    const enemyCache = ctx.enemyCache;
    const now = ctx.now;

    const flamesAb = unit.FindAbilityByName("oracle_purifying_flames");
    const flamesReady =
        flamesAb !== undefined &&
        !flamesAb.IsNull() &&
        flamesAb.GetLevel() > 0 &&
        flamesAb.IsCooldownReady() &&
        ctx.curMana >= Core.getEffManaCost(ab) + Core.getEffManaCost(flamesAb);

    let bestAlly: CDOTA_BaseNPC | undefined;
    let bestAllyScore = -1;
    let anyAllyCastingSpell = false;
    let cmdAtkTarget: CDOTA_BaseNPC | undefined;

    if (ctx.myTeam === DotaTeam.GOODGUYS) {
        const cmd = getRuntimeHost()?.getCommander();
        if (cmd !== undefined && !cmd.IsNull() && cmd.IsAlive()) {
            cmdAtkTarget = cmd.GetAttackTarget();
        }
    }

    const allyHeroOnly = myCache.hasHeroEligible;
    for (let i = 0; i < myCache.count; i++) {
        if (myCache.isOther[i]) continue;
        const ally = myCache.ent[i];
        const aEnt = myCache.entIdx[i];
        if (ally === undefined || ally.IsNull()) continue;
        const isHeroAlly = myCache.isCommander[i] || myCache.isHeroTargetEligible[i];
        if (aEnt !== ctx.uKey && myCache.isCasting[i] && (!allyHeroOnly || isHeroAlly)) {
            anyAllyCastingSpell = true;
        }
        if (cmdAtkTarget === undefined && myCache.isCommander[i]) {
            cmdAtkTarget = ally.GetAttackTarget();
        }
        if (allyHeroOnly && !isHeroAlly) continue;
        if (ally.HasModifier("modifier_oracle_fates_edict") || ally.IsMagicImmune()) continue;
        const dx = myCache.x[i] - ux;
        const dy = myCache.y[i] - uy;
        const maxR = effRange + ctx.casterHull + myCache.hull[i];
        if (dx * dx + dy * dy > maxR * maxR || !ctx.canTarget(unit, ab, spec.id, ally)) continue;

        const hpPct = myCache.hpPct[i];
        const incSpell = Core.getIncomingSpellAndProjBurstOnEnt(aEnt, now);
        const incAll = Core.getIncomingBurstOnEnt(aEnt, now);
        const cmdBoost = myCache.isCommander[i] ? 0.06 : 0.0;
        if (hpPct <= 0.58 && (incSpell > 0 || incAll >= myCache.maxHp[i] * 0.12)) {
            const s = math.min(1.0, 0.86 + (0.58 - hpPct) * 0.4 + cmdBoost);
            if (s > bestAllyScore) {
                bestAllyScore = s;
                bestAlly = ally;
            }
        } else if (flamesReady && hpPct <= 0.65) {
            const s = math.min(1.0, 0.78 + (0.65 - hpPct) * 0.3 + cmdBoost);
            if (s > bestAllyScore) {
                bestAllyScore = s;
                bestAlly = ally;
            }
        }
    }

    if (bestAlly !== undefined) {
        if (ctx.commitWinner(spec.weight * bestAllyScore, ab, spec, beh, UnitOrder.CAST_TARGET, cp, cp)) {
            ctx.target = bestAlly;
        }
        return "HANDLED";
    }

    if (anyAllyCastingSpell) return "HANDLED";

    let bestEnemy: CDOTA_BaseNPC | undefined;
    let bestEnemyAtk = 0;
    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        if (enemyCache.isOther[ci]) continue;
        const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
        if (Core.localDistSq[i] > maxR * maxR) continue;
        const cand = enemyCache.ent[ci];
        const eIdx = enemyCache.entIdx[ci];
        if (cand === undefined || !ctx.canTarget(unit, ab, spec.id, cand)) continue;
        if (cand.IsDisarmed() || enemyCache.disableRem[ci] > 0.3) continue;
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if (
            (def &
                (Core.TargetDefenseFlag.MAGIC_IMMUNE |
                    Core.TargetDefenseFlag.LOTUS |
                    Core.TargetDefenseFlag.COUNTERSPELL |
                    Core.TargetDefenseFlag.MIRROR_SHIELD)) !==
            0
        ) {
            continue;
        }
        if (Core.getInFlightDamageOnEnt(eIdx, now) > 0 || cand.HasModifier("modifier_oracle_purifying_flames")) {
            continue;
        }
        const isBossOrCap =
            hasUnitFlag(eIdx, UnitFlag.IS_CAPTAIN | UnitFlag.IS_ENEMY_LEADER) ||
            (cand.IsAncient() && !cand.IsRealHero());
        const isFocused = enemyCache.isMarked[ci] || (cmdAtkTarget !== undefined && cmdAtkTarget === cand);
        const atkDmg = enemyCache.avgAtkDmg[ci];
        const isHighPhysRightClicker = atkDmg >= Core.TACTICAL.strongAttack && (cand.IsAttacking() || cand.GetAttackTarget() !== undefined);
        if ((isBossOrCap || isFocused) && !isHighPhysRightClicker) {
            continue;
        }
        if (!isBossOrCap && !isFocused && atkDmg < Core.TACTICAL.threatAttack) {
            continue;
        }
        if (atkDmg > bestEnemyAtk) {
            bestEnemyAtk = atkDmg;
            bestEnemy = cand;
        }
    }

    if (bestEnemy !== undefined && ctx.commitWinner(spec.weight * 0.82, ab, spec, beh, UnitOrder.CAST_TARGET, cp, cp)) {
        ctx.target = bestEnemy;
    }
    return "HANDLED";
}

function evalWinterColdEmbraceMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
    cp: number,
): "HANDLED" {
    const unit = ctx.curUnit!;
    const id = spec.id;
    const myCache = ctx.myCache;
    const enemyCache = ctx.enemyCache;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const isOverhaul = id === "ot_winter_wyvern_cold_embrace";
    const hpGate = isOverhaul ? (spec.allyHpBelow ?? 0.85) : 0.38;
    const burstRad = isOverhaul ? (spec.aoeRadius !== undefined && spec.aoeRadius > 0 ? spec.aoeRadius : 425.0) : 0.0;
    let bestAlly: CDOTA_BaseNPC | undefined;
    let bestScore = -1.0;
    const allyHeroOnly = myCache.hasHeroEligible;
    for (let i = 0; i < myCache.count; i++) {
        if (myCache.isOther[i]) continue;
        if (allyHeroOnly && !myCache.isCommander[i] && !myCache.isHeroTargetEligible[i]) continue;
        const ally = myCache.ent[i];
        if (ally === undefined) continue;
        if (isOverhaul && ally.HasModifier("modifier_ot_oh_wyvern_diamondize")) continue;
        if (!isOverhaul && (myCache.hpPct[i] > hpGate || isAllyHasActiveOffensiveUlt(ally))) continue;
        const dx = myCache.x[i] - ux;
        const dy = myCache.y[i] - uy;
        const maxR = effRange + ctx.casterHull + myCache.hull[i];
        if (dx * dx + dy * dy > maxR * maxR || !ctx.canTarget(unit, ab, id, ally)) continue;
        const allyEnt = myCache.entIdx[i];
        let physAttackers = 0;
        for (let e = 0; e < enemyCache.count; e++) {
            if (enemyCache.isAttacking[e] && enemyCache.atkTgtEnt[e] === allyEnt) physAttackers += 1;
        }
        if (!isOverhaul) {
            if (physAttackers >= 1 && ctx.commitWinner(spec.weight * 0.9, ab, spec, beh, UnitOrder.CAST_TARGET, cp, cp)) {
                ctx.target = ally;
                return "HANDLED";
            }
            continue;
        }
        const nearEnemies = Core.countCachedUnitsNearPoint(enemyCache, myCache.x[i], myCache.y[i], burstRad);
        if (myCache.hpPct[i] > hpGate && physAttackers === 0 && nearEnemies === 0) continue;
        const s =
            0.70 +
            math.max(0, hpGate - myCache.hpPct[i]) * 0.45 +
            (physAttackers > 0 ? 0.14 : 0.0) +
            math.min(0.18, nearEnemies * 0.06) +
            (myCache.isCommander[i] ? 0.12 : 0.0);
        if (s > bestScore) {
            bestScore = s;
            bestAlly = ally;
        }
    }
    if (
        bestAlly !== undefined &&
        ctx.commitWinner(spec.weight * Core.iausCompensate(math.min(1.0, bestScore) * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_TARGET, cp, cp)
    ) {
        ctx.target = bestAlly;
    }
    return "HANDLED";
}

/**
 * Anti-Grief Gate & Specialized Ability `MicroOp` Solver:
 */
export function tryEvalAbilityMicroAndGates(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
): "HANDLED" | "PASS" {
    const id = spec.id;
    const solve = MICRO[id];
    const forward = spec.aheadCircleOffset !== undefined && spec.aheadCircleOffset > 0;
    const escape = id === "puck_illusory_orb" && ctx.casterHpPct < 0.42 && ctx.nearestCi >= 0 && ctx.nearestDistSq <= 650 * 650;
    if (!solve && !forward && !escape && WAKE_SYNC_DELAY_SEC[id] === undefined) return "PASS";
    const cp = math.max(0, ab.GetCastPoint());
    const enemyCache = ctx.enemyCache;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const now = ctx.now;
    // Synchronized wakeups precede every skill-specific targeting decision.
    if (WAKE_SYNC_DELAY_SEC[id] !== undefined) {
        const delay = cp + WAKE_SYNC_DELAY_SEC[id]!;
        const wake = Core.queryEnemyPostBanishWakeSync(ctx.myTeam, ux, uy, effRange + 80, delay, now);
        if (wake.status === 2) {
            if (ctx.commitWinner(math.max(2.42, spec.weight + 0.35), ab, spec, beh, UnitOrder.CAST_POSITION, cp, delay)) {
                ctx.x = wake.x;
                ctx.y = wake.y;
                ctx.z = wake.z;
            }
            return "HANDLED";
        }
        if (wake.status === 1 && Core.localEnemyCount <= 2) {
            return "HANDLED";
        }
        if (Core.localEnemyCount <= 0) {
            return "HANDLED";
        }
    }
    if (escape) {
        computeCacheCentroidIntoScratch(enemyCache, enemyCache.x[ctx.nearestCi], enemyCache.y[ctx.nearestCi]);
        const awayX = ux - AM.centroidX;
        const awayY = uy - AM.centroidY;
        const aLen = math.max(1.0, math.sqrt(awayX * awayX + awayY * awayY));
        const safeX = Core.clampUnitArenaX(ux + (awayX / aLen) * math.min(1350.0, effRange));
        const safeY = Core.clampUnitArenaY(uy + (awayY / aLen) * math.min(1350.0, effRange));
        if (ctx.commitWinner(math.max(2.62, spec.weight), ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp)) {
            ctx.x = safeX;
            ctx.y = safeY;
            ctx.z = Nav.getArenaCellZ(safeX, safeY);
        }
        return "HANDLED";
    }
    // The ahead-circle geometry applies after targeted solvers and before these two leaps.
    if (forward && (!solve || id === "slark_pounce" || id === "mirana_leap")) {
        return evalAheadCircleShadowrazeMicro(ctx, ab, spec, beh, cp);
    }
    return solve ? solve(ctx, ab, spec, beh, effRange, cp) : "PASS";
}

function isAllyHasActiveOffensiveUlt(ally: CDOTA_BaseNPC): boolean {
    return (
        ally.IsChanneling() ||
        ally.HasModifier("modifier_black_king_bar_immune") ||
        ally.HasModifier("modifier_ot_tw_bkb_avatar") ||
        ally.HasModifier("modifier_juggernaut_blade_fury") ||
        ally.HasModifier("modifier_life_stealer_rage") ||
        ally.HasModifier("modifier_troll_warlord_battle_trance") ||
        ally.HasModifier("modifier_ot_overhaul_troll_free_trance")
    );
}

function vetoAmGroundZonePoint(cx: number, cy: number): boolean {
    return UnitEventHub.hasOverlappingGroundZone(AM.vetoFam, AM.vetoTeam, cx, cy, AM.vetoRad, 0.55);
}

function evalOtHybridGroundZoneMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
    cp: number,
): "HANDLED" | "PASS" {
    const meta = AM.otHybridZones[spec.id];
    if (meta === undefined) return "PASS";
    const effRad = spec.aoeRadius !== undefined && spec.aoeRadius > 0 ? spec.aoeRadius : meta.rad;
    let vetoFn: ((cx: number, cy: number) => boolean) | undefined;
    if (meta.fam !== "") {
        AM.vetoFam = meta.fam;
        AM.vetoTeam = ctx.myTeam;
        AM.vetoRad = effRad;
        vetoFn = vetoAmGroundZonePoint;
    }
    const cRes = Core.solveBestCircleAoE(
        ctx.ux,
        ctx.uy,
        ctx.uz,
        ctx.enemyCache,
        effRad,
        effRange,
        spec.isDisable === true,
        cp,
        ctx.now,
        ctx.reservedDisableUntil,
        0,
        vetoFn,
        0.1,
        spec.piercesBkb === true,
    );
    if (!cRes.found || cRes.hits < 1) return "HANDLED";
    const alliesInside = Core.countCachedUnitsNearPoint(ctx.myCache, cRes.x, cRes.y, effRad, ctx.uKey);
    const hybridScore = cRes.score + alliesInside * meta.allyW;
    if (hybridScore < meta.minScore && ctx.enemyCache.nonOtherCount > 1) return "HANDLED";
    const u = spec.weight * Core.iausCompensate(math.min(1.0, 0.60 + 0.16 * hybridScore) * ctx.manaAxis, 2);
    if (ctx.commitWinner(u, ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp)) {
        ctx.x = cRes.x;
        ctx.y = cRes.y;
        ctx.z = cRes.z;
        if (meta.fam !== "") {
            ctx.zoneFamily = meta.fam;
            ctx.zoneRadius = effRad;
            ctx.zoneDur = meta.dur;
        }
        if (spec.isDisable) {
            const cnt = math.min(Core.outAoEHitCount, 12);
            for (let k = 0; k < cnt; k++) ctx.disableEntIndices[k] = Core.outAoEHitEntIndices[k];
            ctx.disableEntCount = cnt;
        }
    }
    return "HANDLED";
}

function evalOtUnitTargetAoeMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
    cp: number,
): "HANDLED" | "PASS" {
    const meta = AM.otUnitTargetAoes[spec.id];
    const unit = ctx.curUnit;
    if (meta === undefined || unit === undefined) return "PASS";
    const id = spec.id;
    const enemyCache = ctx.enemyCache;
    const aoeRad = spec.aoeRadius !== undefined && spec.aoeRadius > 0 ? spec.aoeRadius : meta.rad;
    const isBkbPierce =
        spec.piercesBkb === true ||
        id === "ot_batrider_flaming_lasso" ||
        id === "ot_winter_wyvern_winters_curse" ||
        id === "ot_terrorblade_sunder";

    let bestTgt: CDOTA_BaseNPC | undefined;
    let bestCi = -1;
    let bestScore = -1;
    let bestFlightBoost = 0.0;
    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        if (enemyCache.isOther[ci]) continue;
        const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
        if (Core.localDistSq[i] > maxR * maxR) continue;
        const cand = enemyCache.ent[ci];
        const eIdx = enemyCache.entIdx[ci];
        if (!ctx.canTarget(unit, ab, id, cand)) continue;
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if (!isBkbPierce && (def & Core.TargetDefenseFlag.MAGIC_IMMUNE) !== 0) continue;
        if ((def & (Core.TargetDefenseFlag.COUNTERSPELL | Core.TargetDefenseFlag.WINTERS_CURSE | Core.TargetDefenseFlag.BORROWED_TIME)) !== 0) continue;
        if (
            (def & Core.TargetDefenseFlag.SPIKED_CARAPACE) !== 0 &&
            !unit.IsDebuffImmune() &&
            !unit.IsMagicImmune() &&
            cand.HasModifier("modifier_nyx_assassin_spiked_carapace")
        ) {
            continue;
        }
        if ((def & (Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD)) !== 0 && (!unit.IsMagicImmune() || isBkbPierce)) continue;

        const nearOthers = Core.countCachedUnitsNearPoint(enemyCache, enemyCache.x[ci], enemyCache.y[ci], aoeRad, eIdx);
        if (meta.minNear > 0 && nearOthers < meta.minNear && enemyCache.nonOtherCount > 2) continue;

        let s: number;
        const isHero = isHeroTargetEligible(cand, eIdx);
        if (meta.isHpPct) {
            // `ot_terrorblade_sunder`: prioritize high-current-HP Bosses/Captains in dense clusters!
            s =
                0.42 +
                enemyCache.hpPct[ci] * 0.25 +
                math.min(0.28, enemyCache.hp[ci] / Core.TACTICAL.currentHealthWeight) +
                (isHero ? 0.16 : 0) +
                math.min(0.22, nearOthers * 0.06);
        } else {
            s =
                0.62 +
                math.min(0.30, nearOthers * 0.085) +
                (enemyCache.isChanneling[ci] ? 0.22 : 0) +
                (isHero ? 0.10 : 0) +
                (spec.isDisable && enemyCache.isCasting[ci] ? 0.10 : 0);
            if (id === "ot_enchantress_enchant") {
                if (
                    (def & Core.TargetDefenseFlag.AEON_DISK) !== 0 &&
                    (cand.HasModifier("modifier_ot_tw_aeon_disk_buff") || cand.HasModifier("modifier_item_aeon_disk_buff"))
                ) {
                    s += 0.35;
                }
                const alliesNear = Core.countCachedUnitsNearPoint(ctx.myCache, enemyCache.x[ci], enemyCache.y[ci], aoeRad);
                if (alliesNear > 0) {
                    s += math.min(0.16, alliesNear * 0.05);
                }
            }
        }
        if ((def & Core.TargetDefenseFlag.LINKENS) !== 0) s -= 0.14;
        if (enemyCache.isMarked[ci]) s += 0.10;
        const clampedS = math.min(1.0, s);
        if (clampedS > bestScore + bestFlightBoost) {
            bestScore = clampedS;
            bestFlightBoost = 0.0;
            bestTgt = cand;
            bestCi = ci;
        }
    }
    if (bestTgt !== undefined && bestCi >= 0) {
        const u = spec.weight * Core.iausCompensate(bestScore * ctx.manaAxis, 2) + bestFlightBoost;
        if (ctx.commitWinner(u, ab, spec, beh, UnitOrder.CAST_TARGET, cp, cp)) {
            ctx.target = bestTgt;
            if (spec.isDisable) {
                ctx.disableEntIndices[0] = enemyCache.entIdx[bestCi];
                ctx.disableEntCount = 1;
            }
        }
        return "HANDLED";
    }
    return spec.dualTeam === true ? "PASS" : "HANDLED";
}

function evalOtFeastExecuteMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
    cp: number,
): "HANDLED" {
    const unit = ctx.curUnit;
    if (unit === undefined) return "HANDLED";
    const id = spec.id;
    const enemyCache = ctx.enemyCache;
    const aoeRad = spec.aoeRadius !== undefined && spec.aoeRadius > 0 ? spec.aoeRadius : 300;
    const hasSelfBuff =
        id === "ot_doom_bringer_devour"
            ? unit.HasModifier("modifier_ot_oh_doom_devour_soul")
            : false;

    let bestTgt: CDOTA_BaseNPC | undefined;
    let bestScore = -1;
    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        if (enemyCache.isOther[ci]) continue;
        const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
        if (Core.localDistSq[i] > maxR * maxR) continue;
        const cand = enemyCache.ent[ci];
        const eIdx = enemyCache.entIdx[ci];
        if (!ctx.canTarget(unit, ab, id, cand)) continue;
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if ((def & (Core.TargetDefenseFlag.MAGIC_IMMUNE | Core.TargetDefenseFlag.COUNTERSPELL | Core.TargetDefenseFlag.WINTERS_CURSE | Core.TargetDefenseFlag.BORROWED_TIME)) !== 0) {
            continue;
        }
        if (
            (def & Core.TargetDefenseFlag.SPIKED_CARAPACE) !== 0 &&
            !unit.IsDebuffImmune() &&
            !unit.IsMagicImmune() &&
            cand.HasModifier("modifier_nyx_assassin_spiked_carapace")
        ) {
            continue;
        }
        if ((def & (Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD)) !== 0 && !unit.IsMagicImmune()) {
            continue;
        }

        const isHero = isHeroTargetEligible(cand, eIdx);
        const nearOthers = Core.countCachedUnitsNearPoint(enemyCache, enemyCache.x[ci], enemyCache.y[ci], aoeRad, eIdx);
        let s: number;
        if (!isHero && !cand.IsAncient() && enemyCache.hpPct[ci] <= 0.5) {
            // Instant <= 50% HP non-leader creep execute + AoE splash + self-buff
            s = 0.92 + math.min(0.18, enemyCache.maxHp[ci] / Core.TACTICAL.areaHealthWeight) + math.min(0.10, nearOthers * 0.035);
        } else {
            // 300u AoE nuke + self-buff / heal / skeleton archer against Bosses & Heroes
            s =
                0.60 +
                (isHero ? 0.14 : 0.0) +
                (!hasSelfBuff ? 0.15 : 0.0) +
                (id !== "ot_doom_bringer_devour" && ctx.casterHpPct < 0.72 ? 0.10 : 0.0) +
                math.min(0.16, nearOthers * 0.05);
        }
        if ((def & Core.TargetDefenseFlag.LINKENS) !== 0) s -= 0.14;
        if (enemyCache.isMarked[ci]) s += 0.08;
        if (s > bestScore) {
            bestScore = math.min(1.12, s);
            bestTgt = cand;
        }
    }
    if (bestTgt !== undefined) {
        const u = spec.weight * Core.iausCompensate(math.min(1.0, bestScore) * ctx.manaAxis, 2);
        if (ctx.commitWinner(u, ab, spec, beh, UnitOrder.CAST_TARGET, cp, cp)) {
            ctx.target = bestTgt;
        }
    }
    return "HANDLED";
}

function evalOtLineConeMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
    cp: number,
): "HANDLED" | "PASS" {
    const meta = AM.otLineCones[spec.id];
    const unit = ctx.curUnit;
    if (meta === undefined || unit === undefined) return "PASS";
    if (meta.rootGate && unit.IsRooted()) return "HANDLED";
    const lineRes = Core.solveBestLineAoE(
        ctx.ux,
        ctx.uy,
        ctx.uz,
        ctx.enemyCache,
        meta.halfW,
        effRange,
        effRange,
        spec.isDisable === true,
        meta.speed,
        cp,
        ctx.now,
        ctx.reservedDisableUntil,
        0,
        0.1,
        spec.piercesBkb === true,
    );
    if (!lineRes.found || lineRes.hits < 1) return "HANDLED";
    if (
        meta.fam !== "" &&
        UnitEventHub.hasOverlappingGroundZone(meta.fam, ctx.myTeam, lineRes.aimX, lineRes.aimY, meta.halfW * 2.0, 0.55)
    ) {
        return "HANDLED";
    }
    const u = spec.weight * Core.iausCompensate(math.min(1.0, 0.60 + 0.17 * lineRes.score) * ctx.manaAxis, 2);
    if (ctx.commitWinner(u, ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp)) {
        ctx.x = lineRes.aimX;
        ctx.y = lineRes.aimY;
        ctx.z = lineRes.aimZ;
        if (meta.fam !== "") {
            ctx.zoneFamily = meta.fam;
            ctx.zoneRadius = meta.halfW * 2.0;
            ctx.zoneDur = meta.dur;
        }
        if (spec.isDisable) {
            const cnt = math.min(Core.outAoEHitCount, 12);
            for (let k = 0; k < cnt; k++) ctx.disableEntIndices[k] = Core.outAoEHitEntIndices[k];
            ctx.disableEntCount = cnt;
        }
    }
    return "HANDLED";
}

function evalKezFalconRushMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    cp: number,
): "HANDLED" {
    const unit = ctx.curUnit!;
    if (
        unit.IsDisarmed() ||
        unit.HasModifier("modifier_kez_falcon_rush") ||
        unit.HasModifier("modifier_kez_shodo_sai_parry")
    ) {
        return "HANDLED";
    }
    const enemyCache = ctx.enemyCache;
    let hits = 0;
    let hasHero = false;
    let minDistSq = 1e18;
    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        if (enemyCache.isOther[ci]) continue;
        const maxR = 775.0 + ctx.casterHull + enemyCache.hull[ci];
        const dSq = Core.localDistSq[i];
        if (dSq > maxR * maxR) continue;
        const cand = enemyCache.ent[ci];
        if (cand === undefined || cand.IsNull() || cand.IsAttackImmune() || cand.IsInvulnerable()) continue;
        hits += 1;
        if (dSq < minDistSq) minDistSq = dSq;
        if (isHeroTargetEligible(cand, enemyCache.entIdx[ci])) hasHero = true;
    }
    if (hits < 1) return "HANDLED";
    const veilCombo = unit.HasModifier("modifier_kez_ravens_veil_buff");
    const baseScore = math.min(
        1.0,
        0.82 +
            math.min(0.12, (hits - 1) * 0.04) +
            (hasHero ? 0.06 : 0.0) +
            (minDistSq >= 220.0 * 220.0 ? 0.06 : 0.0),
    );
    const u = spec.weight * Core.iausCompensate(baseScore * ctx.manaAxis, 2) + (veilCombo ? 0.28 : 0.0);
    ctx.commitWinner(u, ab, spec, beh, UnitOrder.CAST_NO_TARGET, cp, cp);
    return "HANDLED";
}

function evalKezTalonTossMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
    cp: number,
): "HANDLED" {
    const unit = ctx.curUnit!;
    if (unit.HasModifier("modifier_kez_shodo_sai_parry")) return "HANDLED";
    const enemyCache = ctx.enemyCache;
    const castR = math.max(1200.0, effRange);
    const skipDef =
        Core.TargetDefenseFlag.COUNTERSPELL |
        Core.TargetDefenseFlag.WINTERS_CURSE |
        Core.TargetDefenseFlag.BORROWED_TIME |
        Core.TargetDefenseFlag.LOTUS |
        Core.TargetDefenseFlag.MIRROR_SHIELD;

    let bestTgt: CDOTA_BaseNPC | undefined;
    let bestEIdx = -1;
    let bestScore = -1.0;
    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        if (enemyCache.isOther[ci]) continue;
        const maxR = castR + ctx.casterHull + enemyCache.hull[ci];
        const dSq = Core.localDistSq[i];
        if (dSq > maxR * maxR) continue;
        const cand = enemyCache.ent[ci];
        const eIdx = enemyCache.entIdx[ci];
        if (!ctx.canTarget(unit, ab, spec.id, cand)) continue;
        if (cand.IsMagicImmune() || cand.IsDebuffImmune()) continue;
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if ((def & skipDef) !== 0) continue;

        const bounceCnt = math.max(0, Core.countCachedUnitsNearPoint(enemyCache, enemyCache.x[ci], enemyCache.y[ci], 500.0) - 1);
        const isHero = isHeroTargetEligible(cand, eIdx);
        let s =
            0.76 +
            (enemyCache.isChanneling[ci] ? 0.18 : 0.0) +
            (!cand.IsSilenced() && (enemyCache.isPriorityCaster[ci] || isHero) ? 0.12 : 0.0) +
            math.min(3, bounceCnt) * 0.08 +
            (dSq >= 340.0 * 340.0 ? 0.05 : 0.0) +
            (enemyCache.hpPct[ci] <= 0.35 ? 0.08 : 0.0);
        if ((def & Core.TargetDefenseFlag.LINKENS) !== 0) s -= 0.16;
        const clamped = math.min(1.0, s);
        if (clamped > bestScore) {
            bestScore = clamped;
            bestTgt = cand;
            bestEIdx = eIdx;
        }
    }
    if (bestTgt !== undefined) {
        const u = spec.weight * Core.iausCompensate(bestScore * ctx.manaAxis, 2);
        if (ctx.commitWinner(u, ab, spec, beh, UnitOrder.CAST_TARGET, cp, cp)) {
            ctx.target = bestTgt;
            if (bestEIdx > 0) {
                ctx.disableEntIndices[0] = bestEIdx;
                ctx.disableEntCount = 1;
            }
        }
    }
    return "HANDLED";
}

function evalKezRavensVeilMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    cp: number,
): "HANDLED" {
    const unit = ctx.curUnit!;
    const hits = Core.countCachedUnitsNearPoint(ctx.enemyCache, ctx.ux, ctx.uy, 385.0);
    if (hits < 1) return "HANDLED";
    const rushAb = unit.FindAbilityByName("kez_falcon_rush");
    const rushCombo =
        unit.HasModifier("modifier_kez_falcon_rush") ||
        (rushAb !== undefined && !rushAb.IsNull() && rushAb.GetLevel() > 0 && rushAb.IsCooldownReady() && rushAb.IsFullyCastable());
    const u =
        spec.weight * Core.iausCompensate(math.min(1.0, 0.72 + hits * 0.12) * ctx.manaAxis, 2) +
        (rushCombo ? 0.24 : 0.0);
    ctx.commitWinner(u, ab, spec, beh, UnitOrder.CAST_NO_TARGET, cp, cp);
    return "HANDLED";
}

function evalKezShodoSaiMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    cp: number,
): "HANDLED" {
    const unit = ctx.curUnit!;
    if (unit.HasModifier("modifier_kez_shodo_sai_parry")) return "HANDLED";
    const enemyCache = ctx.enemyCache;
    const lockedAttackers = ctx.myCacheIdx >= 0 ? ctx.myCache.lockAttackerCnt[ctx.myCacheIdx] : 0;
    let aimCi = ctx.nearestCi;
    let hasCloseEnemy = aimCi >= 0 && ctx.nearestDistSq <= 340.0 * 340.0;
    if (!hasCloseEnemy) {
        for (let i = 0; i < Core.localEnemyCount; i++) {
            const ci = Core.localCacheIdx[i];
            if (!enemyCache.isOther[ci] && Core.localDistSq[i] <= 340.0 * 340.0) {
                hasCloseEnemy = true;
                aimCi = ci;
                break;
            }
        }
    }
    if ((lockedAttackers < 1 && !hasCloseEnemy) || aimCi < 0) return "HANDLED";
    const urgency = lockedAttackers >= 2 || ctx.casterHpPct <= 0.60 ? 0.96 : 0.86;
    const u = spec.weight * Core.iausCompensate(urgency * ctx.manaAxis, 2);
    if (ctx.commitWinner(u, ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp)) {
        ctx.x = enemyCache.x[aimCi];
        ctx.y = enemyCache.y[aimCi];
        ctx.z = enemyCache.z[aimCi];
    }
    return "HANDLED";
}

function evalKezKazuraiKatanaMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
    cp: number,
): "HANDLED" {
    const unit = ctx.curUnit!;
    if (
        unit.IsDisarmed() ||
        ctx.now < (AM.kazuraiNextCastAt[ctx.uKey] ?? 0)
    ) {
        return "HANDLED";
    }
    const enemyCache = ctx.enemyCache;
    const atkR = ctx.myCacheIdx >= 0 ? ctx.myCache.atkRange[ctx.myCacheIdx] : unit.Script_GetAttackRange();
    const meleeReach = math.min(effRange, atkR + 165.0);
    const skipDef =
        Core.TargetDefenseFlag.COUNTERSPELL |
        Core.TargetDefenseFlag.WINTERS_CURSE |
        Core.TargetDefenseFlag.BORROWED_TIME |
        Core.TargetDefenseFlag.WRAITH_GHOST |
        Core.TargetDefenseFlag.AEON_DISK |
        Core.TargetDefenseFlag.LOTUS |
        Core.TargetDefenseFlag.MIRROR_SHIELD;

    let bestTgt: CDOTA_BaseNPC | undefined;
    let bestScore = -1.0;
    let bestFinisher = false;
    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        if (enemyCache.isOther[ci]) continue;
        const maxR = meleeReach + ctx.casterHull + enemyCache.hull[ci];
        if (Core.localDistSq[i] > maxR * maxR) continue;
        const cand = enemyCache.ent[ci];
        const eIdx = enemyCache.entIdx[ci];
        if (!ctx.canTarget(unit, ab, spec.id, cand)) continue;
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if ((def & skipDef) !== 0) continue;
        if (
            (def & Core.TargetDefenseFlag.SPIKED_CARAPACE) !== 0 &&
            !unit.IsDebuffImmune() &&
            !unit.IsMagicImmune() &&
            cand.HasModifier("modifier_nyx_assassin_spiked_carapace")
        ) {
            continue;
        }
        const bleedMod =
            cand.FindModifierByName("modifier_kez_katana_bleed") ??
            cand.FindModifierByName("modifier_kez_kazurai_katana_bleed");
        const hasBleed = bleedMod !== undefined && !bleedMod.IsNull();
        const hpPct = enemyCache.hpPct[ci];
        const channeling = enemyCache.isChanneling[ci];
        if (!hasBleed && !channeling && hpPct > 0.45) continue;

        const stacks = hasBleed ? math.max(1, bleedMod.GetStackCount()) : 0;
        const isFinisher = stacks >= 3 || hpPct <= 0.28;
        let s =
            0.68 +
            math.min(0.24, stacks * 0.06) +
            (hpPct <= 0.28 ? 0.16 : hpPct <= 0.45 ? 0.08 : 0.0) +
            (channeling ? 0.16 : 0.0) +
            (isHeroTargetEligible(cand, eIdx) ? 0.08 : 0.0);
        if ((def & Core.TargetDefenseFlag.LINKENS) !== 0) s -= 0.14;
        const clampedS = math.min(1.0, s);
        const sortVal = clampedS + (isFinisher ? 0.36 : 0.0);
        if (sortVal > bestScore + (bestFinisher ? 0.36 : 0.0)) {
            bestScore = clampedS;
            bestFinisher = isFinisher;
            bestTgt = cand;
        }
    }
    if (bestTgt !== undefined) {
        const u = spec.weight * Core.iausCompensate(bestScore * ctx.manaAxis, 2) + (bestFinisher ? 0.36 : 0.0);
        if (ctx.commitWinner(u, ab, spec, beh, UnitOrder.CAST_TARGET, cp, cp)) {
            ctx.target = bestTgt;
        }
    }
    return "HANDLED";
}

function evalOtMorphlingMorphAgiGate(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    cp: number,
): "HANDLED" | "PASS" {
    const unit = ctx.curUnit!;
    if (unit.IsRooted() || Core.hasHighValueWeakDispellableDebuff(unit)) {
        ctx.commitWinner(spec.weight + 0.35, ab, spec, beh, UnitOrder.CAST_NO_TARGET, cp, cp);
        return "HANDLED";
    }
    return "PASS";
}

function evalStormBallLightningMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
    cp: number,
): "HANDLED" {
    const unit = ctx.curUnit!;
    if (unit.IsRooted() || !unit.HasMovementCapability()) return "HANDLED";
    const enemyCache = ctx.enemyCache;
    const isOt = spec.id === "ot_storm_spirit_ball_lightning";
    const startMc = Core.getEffManaCost(ab);
    const costPerUnit = isOt ? 0.0 : (Core.TACTICAL.spiritZipFlatMana + 0.0065 * math.max(1.0, ctx.maxMana)) * 0.01;
    const maxAffordDist = isOt
        ? math.min(effRange, 1100.0)
        : costPerUnit > 0
          ? math.min(950.0, math.max(0.0, (ctx.curMana - startMc) * 0.65) / costPerUnit)
          : 0.0;
    const atkReach =
        (ctx.myCacheIdx >= 0 ? ctx.myCache.atkRange[ctx.myCacheIdx] : unit.Script_GetAttackRange()) + ctx.casterHull;

    // Discipline gate: keep >= 38% mana and never overwrite unspent Overload when an enemy is already in attack range!
    if (ctx.manaRatio < 0.38) return "HANDLED";
    if (unit.HasModifier("modifier_storm_spirit_overload") && ctx.nearestCi >= 0) {
        const spendLim = atkReach + enemyCache.hull[ctx.nearestCi] + 60.0;
        if (ctx.nearestDistSq <= spendLim * spendLim) return "HANDLED";
    }

    const zipCap = isOt ? math.min(effRange, 1100.0) : math.min(550.0, maxAffordDist * 0.75);
    if (zipCap < 150.0) return "HANDLED";
    const cRes = Core.solveBestCircleAoE(
        ctx.ux,
        ctx.uy,
        ctx.uz,
        enemyCache,
        isOt ? 300.0 : 250.0,
        zipCap,
        false,
        cp,
        ctx.now,
        undefined,
        0.15,
        undefined,
        0.10,
        false,
    );
    if (!cRes.found || cRes.hits < 1 || !Nav.queryArenaCellWalkableAndZ(cRes.x, cRes.y, ctx.uz, 64.0)) {
        return "HANDLED";
    }
    const u = spec.weight * Core.iausCompensate(math.min(1.0, 0.66 + 0.16 * cRes.score) * ctx.manaAxis, 2);
    if (ctx.commitWinner(u, ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp + 0.25)) {
        ctx.x = cRes.x;
        ctx.y = cRes.y;
        ctx.z = Nav.getArenaCellZ(cRes.x, cRes.y);
    }
    return "HANDLED";
}

function evalEmberFireRemnantMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
    cp: number,
): "HANDLED" {
    const unit = ctx.curUnit!;
    if (unit.HasModifier("modifier_ember_spirit_sleight_of_fist_caster")) return "HANDLED";
    const enemyCache = ctx.enemyCache;
    const isOt = spec.id === "ot_ember_spirit_fire_remnant";

    if (!isOt) {
        if (ctx.now - (AM.emberLastRemAt[ctx.uKey] ?? -99) < 2.2) return "HANDLED";
        if (ctx.casterHpPct < 0.35 && ctx.nearestCi >= 0) {
            computeCacheCentroidIntoScratch(enemyCache, enemyCache.x[ctx.nearestCi], enemyCache.y[ctx.nearestCi]);
            const awayX = ctx.ux - AM.centroidX;
            const awayY = ctx.uy - AM.centroidY;
            const aLen = math.max(1.0, math.sqrt(awayX * awayX + awayY * awayY));
            const escDist = math.min(1150.0, effRange);
            const ex = Core.clampUnitArenaX(ctx.ux + (awayX / aLen) * escDist);
            const ey = Core.clampUnitArenaY(ctx.uy + (awayY / aLen) * escDist);
            if (
                Nav.queryArenaCellWalkableAndZ(ex, ey, ctx.uz, 64.0) &&
                Core.countCachedUnitsNearPoint(enemyCache, ex, ey, 420.0) === 0
            ) {
                if (ctx.commitWinner(math.max(2.35, spec.weight + 0.55), ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp)) {
                    ctx.x = ex;
                    ctx.y = ey;
                    ctx.z = Nav.getArenaCellZ(ex, ey);
                }
            }
            return "HANDLED";
        }
    } else if (unit.IsRooted() || !unit.HasMovementCapability()) {
        return "HANDLED";
    }

    const cRes = Core.solveBestCircleAoE(
        ctx.ux,
        ctx.uy,
        ctx.uz,
        enemyCache,
        isOt ? 375.0 : 350.0,
        math.min(effRange, isOt ? 1650.0 : 1200.0),
        false,
        cp,
        ctx.now,
        undefined,
        0.18,
        undefined,
        0.10,
        false,
    );
    if (!cRes.found || cRes.hits < 1) return "HANDLED";
    if (isOt && !Nav.queryArenaCellWalkableAndZ(cRes.x, cRes.y, ctx.uz, 64.0)) return "HANDLED";
    const u = spec.weight * Core.iausCompensate(math.min(1.0, 0.66 + 0.16 * cRes.score) * ctx.manaAxis, 2);
    if (ctx.commitWinner(u, ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp + 0.2)) {
        ctx.x = cRes.x;
        ctx.y = cRes.y;
        ctx.z = Nav.getArenaCellZ(cRes.x, cRes.y);
    }
    return "HANDLED";
}

function evalVoidSpiritAstralStepMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    _spec: AiCastSpec,
    _beh: number,
    _effRange: number,
    _cp: number,
): "HANDLED" | "PASS" {
    const unit = ctx.curUnit!;
    if (unit.IsRooted() || !unit.HasMovementCapability()) return "HANDLED";

    // Hold last charge when < 55% HP and already in melee range (`<= 320u`):
    const extAb = ab as CDOTABaseAbility & { GetCurrentAbilityCharges?: () => number };
    const charges = extAb.GetCurrentAbilityCharges !== undefined ? extAb.GetCurrentAbilityCharges() : 2;
    if (charges <= 1 && ctx.casterHpPct < 0.55 && ctx.nearestCi >= 0 && ctx.nearestDistSq <= 320.0 * 320.0) {
        return "HANDLED";
    }
    return "PASS";
}

function evalAheadCircleShadowrazeMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    cp: number,
): "HANDLED" {
    const enemyCache = ctx.enemyCache;
    const offset = spec.aheadCircleOffset!;
    const rad = spec.aoeRadius !== undefined && spec.aoeRadius > 0 ? spec.aoeRadius : 250.0;
    const minR = math.max(25.0, offset - rad + 25.0);
    const maxR = offset + rad - 25.0;
    const minRSq = minR * minR;
    const maxRSq = maxR * maxR;
    const hitRSq = rad * rad;
    const skipDef =
        Core.TargetDefenseFlag.MAGIC_IMMUNE |
        Core.TargetDefenseFlag.BORROWED_TIME |
        Core.TargetDefenseFlag.WINTERS_CURSE |
        Core.TargetDefenseFlag.WRAITH_GHOST |
        Core.TargetDefenseFlag.AEON_DISK;

    // Precompute eligibility & shadowraze stacks in O(N) instead of O(N^2) FindModifierByName calls:
    const localCount = Core.localEnemyCount;
    const localStacks = AM.localRazeStacks;
    for (let j = 0; j < localCount; j++) {
        const cj = Core.localCacheIdx[j];
        if (enemyCache.isOther[cj] || (Core.getTargetDefenseFlags(enemyCache, cj) & skipDef) !== 0) {
            localStacks[j] = -1;
            continue;
        }
        const candJ = enemyCache.ent[cj];
        const rMod =
            candJ !== undefined
                ? (candJ.FindModifierByName("modifier_ot_oh_sf_shadowraze_debuff") ??
                    candJ.FindModifierByName("modifier_nevermore_shadowraze_debuff"))
                : undefined;
        localStacks[j] = rMod !== undefined && !rMod.IsNull() ? rMod.GetStackCount() : 0;
    }

    let bestScore = 0.0;
    let bestHits = 0;
    let bestStackBonus = 0.0;
    let bestDirX = 0.0;
    let bestDirY = 0.0;
    for (let i = 0; i < localCount; i++) {
        if (localStacks[i] < 0) continue;
        const ci = Core.localCacheIdx[i];
        const dx = enemyCache.x[ci] + enemyCache.velX[ci] * 0.45 - ctx.ux;
        const dy = enemyCache.y[ci] + enemyCache.velY[ci] * 0.45 - ctx.uy;
        const dSq = dx * dx + dy * dy;
        if (dSq < minRSq || dSq > maxRSq) continue;
        const invD = 1.0 / math.max(1.0, math.sqrt(dSq));
        const dirX = dx * invD;
        const dirY = dy * invD;
        const razeX = ctx.ux + dirX * offset;
        const razeY = ctx.uy + dirY * offset;

        let hits = 0;
        let stackBonus = 0.0;
        let score = 0.0;
        for (let j = 0; j < localCount; j++) {
            const stacks = localStacks[j];
            if (stacks < 0) continue;
            const cj = Core.localCacheIdx[j];
            const jx = enemyCache.x[cj] + enemyCache.velX[cj] * 0.45 - razeX;
            const jy = enemyCache.y[cj] + enemyCache.velY[cj] * 0.45 - razeY;
            if (jx * jx + jy * jy <= hitRSq) {
                hits += 1;
                const candJ = enemyCache.ent[cj];
                const stB = stacks * 0.22;
                stackBonus += stB;
                score +=
                    1.0 +
                    stB +
                    (candJ !== undefined && isHeroTargetEligible(candJ, enemyCache.entIdx[cj]) ? 0.15 : 0.0);
            }
        }
        if (score > bestScore) {
            bestScore = score;
            bestHits = hits;
            bestStackBonus = stackBonus;
            bestDirX = dirX;
            bestDirY = dirY;
        }
    }

    if (bestScore > 0.0) {
        const u =
            spec.weight * Core.iausCompensate(math.min(1.0, 0.76 + 0.14 * bestHits) * ctx.manaAxis, 2) +
            math.min(0.66, bestStackBonus);
        if (ctx.commitWinner(u, ab, spec, beh, UnitOrder.CAST_NO_TARGET, cp, cp)) {
            ctx.faceDirX = bestDirX;
            ctx.faceDirY = bestDirY;
        }
    }
    return "HANDLED";
}

function evalSlarkPounceMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    cp: number,
): "HANDLED" {
    const unit = ctx.curUnit!;
    if (unit.IsRooted() || !unit.HasMovementCapability()) return "HANDLED";
    const enemyCache = ctx.enemyCache;
    const skipDef =
        Core.TargetDefenseFlag.BORROWED_TIME |
        Core.TargetDefenseFlag.WINTERS_CURSE |
        Core.TargetDefenseFlag.WRAITH_GHOST |
        Core.TargetDefenseFlag.AEON_DISK;

    let bestScore = -1.0;
    let bestDirX = 0.0;
    let bestDirY = 0.0;
    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        if (enemyCache.isOther[ci]) continue;
        if (Core.localDistSq[i] > 680.0 * 680.0) continue;
        const cand = enemyCache.ent[ci];
        const eIdx = enemyCache.entIdx[ci];
        if (
            cand === undefined ||
            cand.HasModifier("modifier_slark_pounce_leash") ||
            cand.HasModifier("mod_ot_u_pounce_leash") ||
            (Core.getTargetDefenseFlags(enemyCache, ci) & skipDef) !== 0
        ) {
            continue;
        }
        const dist = math.sqrt(Core.localDistSq[i]);
        const leadT = dist / 933.3;
        const lx = enemyCache.x[ci] + enemyCache.velX[ci] * leadT - ctx.ux;
        const ly = enemyCache.y[ci] + enemyCache.velY[ci] * leadT - ctx.uy;
        const lLen = math.max(1.0, math.sqrt(lx * lx + ly * ly));
        if (lLen > 700.0) continue;
        const dirX = lx / lLen;
        const dirY = ly / lLen;
        const landX = Core.clampUnitArenaX(ctx.ux + dirX * math.min(700.0, lLen));
        const landY = Core.clampUnitArenaY(ctx.uy + dirY * math.min(700.0, lLen));
        if (!Nav.queryArenaCellWalkableAndZ(landX, landY, ctx.uz, 64.0)) continue;

        const s =
            0.72 +
            (isHeroTargetEligible(cand, eIdx) ? 0.16 : 0.0) +
            (enemyCache.isMarked[ci] ? 0.08 : 0.0) -
            dist * 0.0002;
        if (s > bestScore) {
            bestScore = s;
            bestDirX = dirX;
            bestDirY = dirY;
        }
    }

    if (bestScore > 0.0) {
        const u = spec.weight * Core.iausCompensate(0.88 * ctx.manaAxis, 2);
        if (ctx.commitWinner(u, ab, spec, beh, UnitOrder.CAST_NO_TARGET, cp, cp + 0.25)) {
            ctx.faceDirX = bestDirX;
            ctx.faceDirY = bestDirY;
        }
    }
    return "HANDLED";
}

function evalInvokerDeafeningBlastMicro(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
    cp: number,
): "HANDLED" {
    const enemyCache = ctx.enemyCache;
    const maxRad = 950.0;
    const maxRadSq = maxRad * maxRad;

    let hits = 0;
    let weightedHits = 0.0;
    let bestCi = -1;
    let bestPriority = -1.0;
    let disCnt = 0;

    for (let i = 0; i < Core.localEnemyCount; i++) {
        const dSq = Core.localDistSq[i];
        if (dSq > maxRadSq) continue;
        const ci = Core.localCacheIdx[i];
        if (enemyCache.isOther[ci]) continue;
        const cand = enemyCache.ent[ci];
        if (cand === undefined || cand.IsNull() || !cand.IsAlive()) continue;
        const eIdx = enemyCache.entIdx[ci];
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if ((def & Core.TargetDefenseFlag.MAGIC_IMMUNE) !== 0 || cand.IsMagicImmune()) continue;

        hits += 1;
        if (spec.isDisable && disCnt < 12) {
            Core.outAoEHitEntIndices[disCnt] = eIdx;
            disCnt += 1;
        }
        const isHero = isHeroTargetEligible(cand, eIdx);
        const channeling = enemyCache.isChanneling[ci];
        const resUntil =
            eIdx >= 0 && eIdx <= Core.MAX_ENTITY_TRAIT_SLOTS ? (ctx.reservedDisableUntil[eIdx] ?? 0) : 0;
        const unstunned = math.max(enemyCache.disableRem[ci], resUntil - ctx.now) <= cp + 0.15;
        weightedHits += (isHero ? 1.25 : 0.85) + (channeling ? 0.5 : 0.0) + (unstunned ? 0.15 : 0.0);

        const prio =
            (isHero ? 2.0 : 1.0) +
            (channeling ? 1.5 : 0.0) +
            (unstunned ? 0.25 : 0.0) -
            dSq / (maxRadSq * 4.0);
        if (prio > bestPriority) {
            bestPriority = prio;
            bestCi = ci;
        }
    }

    if (hits < 1 || bestCi < 0) return "HANDLED";

    let aimX = enemyCache.x[bestCi];
    let aimY = enemyCache.y[bestCi];
    let aimZ = enemyCache.z[bestCi];
    const dx = aimX - ctx.ux;
    const dy = aimY - ctx.uy;
    const dist = math.sqrt(dx * dx + dy * dy);
    if (dist < 1.0) {
        const fwd = ctx.curUnit!.GetForwardVector();
        aimX = Core.clampUnitArenaX(ctx.ux + fwd.x * 150.0);
        aimY = Core.clampUnitArenaY(ctx.uy + fwd.y * 150.0);
        aimZ = ctx.uz;
    } else if (effRange > 64.0 && dist > effRange - 24.0) {
        const scale = (effRange - 24.0) / dist;
        aimX = Core.clampUnitArenaX(ctx.ux + dx * scale);
        aimY = Core.clampUnitArenaY(ctx.uy + dy * scale);
        aimZ = Nav.getArenaCellZ(aimX, aimY);
    }

    const score = math.min(1.0, 0.66 + 0.14 * weightedHits);
    const u = spec.weight * Core.iausCompensate(score * ctx.manaAxis, 2);
    if (ctx.commitWinner(u, ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp + 0.15)) {
        ctx.x = aimX;
        ctx.y = aimY;
        ctx.z = aimZ;
        if (spec.isDisable) {
            for (let k = 0; k < disCnt; k++) ctx.disableEntIndices[k] = Core.outAoEHitEntIndices[k];
            ctx.disableEntCount = disCnt;
        }
    }
    return "HANDLED";
}

// Register at module initialization only. Later registrations take precedence
// over shared geometry, preserving the original order of specialization.
type MicroSolver = (ctx: TacticalEvalContext, ab: CDOTABaseAbility, spec: AiCastSpec,
    beh: number, effRange: number, cp: number) => "HANDLED" | "PASS";
const MICRO: Record<string, MicroSolver | undefined> = {};

MICRO.mirana_leap = (ctx, ab, spec, beh, _effRange, cp) => {
    const unit = ctx.curUnit!;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const uz = ctx.uz;
    const enemyCache = ctx.enemyCache;
    if (unit.IsRooted() || !unit.HasMovementCapability()) return "HANDLED";
    if (ctx.nearestCi < 0) return "HANDLED";
    const ci = ctx.nearestCi;
    const dist = math.sqrt(ctx.nearestDistSq);
    if (dist < 520.0 || dist > 950.0 || ctx.casterHpPct < 0.55) return "HANDLED";
    const rx = (enemyCache.x[ci] - ux) / dist;
    const ry = (enemyCache.y[ci] - uy) / dist;
    const dirX = -ry;
    const dirY = rx;
    const jumpDist = 420.0;

    const landX = Core.clampUnitArenaX(ux + dirX * jumpDist);
    const landY = Core.clampUnitArenaY(uy + dirY * jumpDist);
    if (!Nav.queryArenaCellWalkableAndZ(landX, landY, uz, 64.0)) return "HANDLED";
    if (Core.countCachedUnitsNearPoint(enemyCache, landX, landY, 340.0) >= 2) return "HANDLED";

    if (ctx.commitWinner(spec.weight * Core.iausCompensate(0.86 * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_NO_TARGET, cp, cp + 0.25)) {
        ctx.faceDirX = dirX;
        ctx.faceDirY = dirY;
    }
    return "HANDLED";
};

MICRO.slark_pounce = (ctx, ab, spec, beh, _range, cp) => evalSlarkPounceMicro(ctx, ab, spec, beh, cp);

MICRO.ot_nevermore_shadowraze = (ctx, ab, spec, beh, effRange, cp) => {
    const enemyCache = ctx.enemyCache;
    const rad = spec.aoeRadius !== undefined && spec.aoeRadius > 0 ? spec.aoeRadius : 250.0;
    const maxR = 700.0 + rad - 25.0;
    const maxRSq = maxR * maxR;
    const hitRSq = rad * rad;
    const skipDef =
        Core.TargetDefenseFlag.MAGIC_IMMUNE |
        Core.TargetDefenseFlag.BORROWED_TIME |
        Core.TargetDefenseFlag.WINTERS_CURSE |
        Core.TargetDefenseFlag.WRAITH_GHOST |
        Core.TargetDefenseFlag.AEON_DISK;

    const localCount = Core.localEnemyCount;
    const localStacks = AM.localRazeStacks;
    for (let j = 0; j < localCount; j++) {
        const cj = Core.localCacheIdx[j];
        if (enemyCache.isOther[cj] || (Core.getTargetDefenseFlags(enemyCache, cj) & skipDef) !== 0) {
            localStacks[j] = -1;
            continue;
        }
        const candJ = enemyCache.ent[cj];
        const rMod =
            candJ !== undefined
                ? (candJ.FindModifierByName("modifier_ot_oh_sf_shadowraze_debuff") ??
                    candJ.FindModifierByName("modifier_nevermore_shadowraze_debuff"))
                : undefined;
        localStacks[j] = rMod !== undefined && !rMod.IsNull() ? rMod.GetStackCount() : 0;
    }

    let bestScore = 0.0;
    let bestHits = 0;
    let bestStackBonus = 0.0;
    let bestDirX = 0.0;
    let bestDirY = 0.0;
    const ux = ctx.ux;
    const uy = ctx.uy;
    for (let i = 0; i < localCount; i++) {
        if (localStacks[i] < 0) continue;
        const ci = Core.localCacheIdx[i];
        const dx = enemyCache.x[ci] + enemyCache.velX[ci] * 0.45 - ux;
        const dy = enemyCache.y[ci] + enemyCache.velY[ci] * 0.45 - uy;
        const dSq = dx * dx + dy * dy;
        if (dSq > maxRSq) continue;
        let dirX = 1.0;
        let dirY = 0.0;
        if (dSq >= 1.0) {
            const invD = 1.0 / math.sqrt(dSq);
            dirX = dx * invD;
            dirY = dy * invD;
        }

        let hits = 0;
        let stackBonus = 0.0;
        let score = 0.0;
        for (let j = 0; j < localCount; j++) {
            const stacks = localStacks[j];
            if (stacks < 0) continue;
            const cj = Core.localCacheIdx[j];
            const predX = enemyCache.x[cj] + enemyCache.velX[cj] * 0.45;
            const predY = enemyCache.y[cj] + enemyCache.velY[cj] * 0.45;
            let hitCount = 0;
            for (let k = 0; k < 3; k++) {
                const kDist = k === 0 ? 200.0 : k === 1 ? 450.0 : 700.0;
                const kx = predX - (ux + dirX * kDist);
                const ky = predY - (uy + dirY * kDist);
                if (kx * kx + ky * ky <= hitRSq) {
                    hitCount += 1;
                }
            }
            if (hitCount > 0) {
                hits += 1;
                const candJ = enemyCache.ent[cj];
                const stB = stacks * 0.22;
                stackBonus += stB;
                const overlapBonus = hitCount > 1 ? 0.45 * (hitCount - 1) : 0.0;
                score +=
                    1.0 +
                    overlapBonus +
                    stB +
                    (candJ !== undefined && isHeroTargetEligible(candJ, enemyCache.entIdx[cj]) ? 0.15 : 0.0);
            }
        }
        if (score > bestScore) {
            bestScore = score;
            bestHits = hits;
            bestStackBonus = stackBonus;
            bestDirX = dirX;
            bestDirY = dirY;
        }
    }

    if (bestScore > 0.0) {
        const u =
            spec.weight * Core.iausCompensate(math.min(1.0, 0.76 + 0.14 * bestHits) * ctx.manaAxis, 2) +
            math.min(0.66, bestStackBonus);
        const aimDist = effRange > 0 ? math.min(450.0, effRange) : 450.0;
        const aimX = Core.clampUnitArenaX(ux + bestDirX * aimDist);
        const aimY = Core.clampUnitArenaY(uy + bestDirY * aimDist);
        if (ctx.commitWinner(u, ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp)) {
            ctx.x = aimX;
            ctx.y = aimY;
            ctx.z = Nav.getArenaCellZ(aimX, aimY);
        }
    }
    return "HANDLED";
};

MICRO.clinkz_burning_army = (ctx, ab, spec, beh, effRange, cp) => {
    const id = spec.id;
    const unit = ctx.curUnit!;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const uz = ctx.uz;
    const enemyCache = ctx.enemyCache;
    const now = ctx.now;
    if (id === "pangolier_swashbuckle" && (unit.IsRooted() || !unit.HasMovementCapability())) return "HANDLED";
    const othW = id === "void_spirit_aether_remnant" ? 0.0 : 0.15;
    const leadSec = id === "void_spirit_aether_remnant" ? 0.40 : 0.0;
    const cRes = Core.solveBestCircleAoE(ux, uy, uz, enemyCache, 340, effRange, false, cp, now, undefined, leadSec, undefined, othW, spec.piercesBkb === true);
    if (!cRes.found || cRes.hits < 1) return "HANDLED";
    const dx = cRes.x - ux;
    const dy = cRes.y - uy;
    const d = math.max(1.0, math.sqrt(dx * dx + dy * dy));
    const nx = dx / d;
    const ny = dy / d;

    let startX = cRes.x;
    let startY = cRes.y;
    let endX = cRes.x + nx * 280.0;
    let endY = cRes.y + ny * 280.0;
    if (id === "pangolier_swashbuckle") {
        startX = Core.clampUnitArenaX(cRes.x - nx * 220.0 - ny * 140.0);
        startY = Core.clampUnitArenaY(cRes.y - ny * 220.0 + nx * 140.0);
        if (!Nav.queryArenaCellWalkableAndZ(startX, startY, uz, 64.0)) return "HANDLED";
        endX = cRes.x + nx * 180.0;
        endY = cRes.y + ny * 180.0;
    } else if (id === "clinkz_burning_army") {
        startX = Core.clampUnitArenaX(cRes.x - ny * 320.0);
        startY = Core.clampUnitArenaY(cRes.y + nx * 320.0);
        endX = Core.clampUnitArenaX(cRes.x + ny * 320.0);
        endY = Core.clampUnitArenaY(cRes.y - nx * 320.0);
    } else {
        startX = Core.clampUnitArenaX(cRes.x - ny * 140.0);
        startY = Core.clampUnitArenaY(cRes.y + nx * 140.0);
        endX = cRes.x + ny * 180.0;
        endY = cRes.y - nx * 180.0;
    }
    if (ctx.commitWinner(spec.weight * Core.iausCompensate(0.86 * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp + 0.25)) {
        ctx.x = startX;
        ctx.y = startY;
        ctx.z = Nav.getArenaCellZ(startX, startY);
        ctx.hasVecEnd = true;
        ctx.vecEndX = endX;
        ctx.vecEndY = endY;
        ctx.vecEndZ = cRes.z;
    }
    return "HANDLED";
};
MICRO.pangolier_swashbuckle = MICRO.clinkz_burning_army;
MICRO.void_spirit_aether_remnant = MICRO.clinkz_burning_army;

MICRO.muerta_dead_shot = (ctx, ab, spec, beh, effRange, cp) => {
    const id = spec.id;
    const unit = ctx.curUnit!;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const uz = ctx.uz;
    const enemyCache = ctx.enemyCache;
    let bestTgt: CDOTA_BaseNPC | undefined;
    let bestVecX = 0;
    let bestVecY = 0;
    let bestVecZ = uz;
    let bestScore = -1;
    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
        if (Core.localDistSq[i] > maxR * maxR) continue;
        const cand = enemyCache.ent[ci];
        if (!ctx.canTarget(unit, ab, id, cand)) continue;
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if ((def & (Core.TargetDefenseFlag.MAGIC_IMMUNE | Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD)) !== 0) {
            continue;
        }

        const tx = enemyCache.x[ci];
        const ty = enemyCache.y[ci];
        let secX = tx + (tx - ux);
        let secY = ty + (ty - uy);
        let hasSecond = false;
        const minGr = Core.toSpatialGridCell(ty - 650.0);
        const maxGr = Core.toSpatialGridCell(ty + 650.0);
        const minC = Core.toSpatialGridCell(tx - 650.0);
        const maxC = Core.toSpatialGridCell(tx + 650.0);
        for (let gr = minGr; gr <= maxGr && !hasSecond; gr++) {
            const rowOff = gr * 256;
            for (let gc = minC; gc <= maxC; gc++) {
                let j = enemyCache.gridHead[rowOff + gc];
                while (j >= 0) {
                    if (j !== ci && !enemyCache.isOther[j]) {
                        const dx2 = enemyCache.x[j] - tx;
                        const dy2 = enemyCache.y[j] - ty;
                        if (dx2 * dx2 + dy2 * dy2 <= 650.0 * 650.0) {
                            secX = enemyCache.x[j];
                            secY = enemyCache.y[j];
                            hasSecond = true;
                            break;
                        }
                    }
                    j = enemyCache.gridNext[j];
                }
                if (hasSecond) break;
            }
        }
        const s = hasSecond ? 0.94 : 0.74;
        if (s > bestScore) {
            bestScore = s;
            bestTgt = cand;
            bestVecX = secX;
            bestVecY = secY;
            bestVecZ = enemyCache.z[ci];
        }
    }
    if (bestTgt !== undefined && ctx.commitWinner(spec.weight * Core.iausCompensate(bestScore * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_TARGET, cp, cp + 0.25)) {
        ctx.target = bestTgt;
        ctx.hasVecEnd = true;
        ctx.vecEndX = bestVecX;
        ctx.vecEndY = bestVecY;
        ctx.vecEndZ = bestVecZ;
    }
    return "HANDLED";
};

MICRO.tiny_toss = (ctx, _ab, _spec, _beh, _effRange, _cp) => {
    const uKey = ctx.uKey;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const myCache = ctx.myCache;
    const enemyCache = ctx.enemyCache;
    let closestSq = 275.0 * 275.0;
    let closestIsEnemy = false;
    let closestAllyCi = -1;

    for (let i = 0; i < Core.localEnemyCount; i++) {
        const dSq = Core.localDistSq[i];
        if (dSq < closestSq) {
            const ci = Core.localCacheIdx[i];
            if (isUnitTossGrabEligible(enemyCache.ent[ci], enemyCache.entIdx[ci])) {
                closestSq = dSq;
                closestIsEnemy = true;
                closestAllyCi = -1;
            }
        }
    }
    for (let a = 0; a < myCache.count; a++) {
        const aEnt = myCache.entIdx[a];
        if (aEnt === uKey) continue;
        const offsetX = myCache.x[a] - ux;
        const offsetY = myCache.y[a] - uy;
        const dSq = offsetX * offsetX + offsetY * offsetY;
        if (dSq < closestSq && isUnitTossGrabEligible(myCache.ent[a], aEnt)) {
            closestSq = dSq;
            closestIsEnemy = false;
            closestAllyCi = a;
        }
    }

    if (!closestIsEnemy) {
        if (
            closestAllyCi < 0 ||
            myCache.isRanged[closestAllyCi] ||
            myCache.hpPct[closestAllyCi] < 0.70 ||
            myCache.isChanneling[closestAllyCi]
        ) {
            return "HANDLED";
        }
    }
    return "PASS";
};

MICRO.magnataur_skewer = (ctx, ab, spec, beh, effRange, cp) => {
    const id = spec.id;
    const unit = ctx.curUnit!;
    const uKey = ctx.uKey;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const uz = ctx.uz;
    const myCache = ctx.myCache;
    const enemyCache = ctx.enemyCache;
    if (id === "magnataur_skewer" && (unit.IsRooted() || !unit.HasMovementCapability())) return "HANDLED";
    if (ctx.nearestCi < 0) return "HANDLED";
    const nearCand = enemyCache.ent[ctx.nearestCi];
    const ex = enemyCache.x[ctx.nearestCi];
    const ey = enemyCache.y[ctx.nearestCi];
    if (nearCand === undefined || isTargetInLockedTeamZone(nearCand, ctx.myTeam, ex, ey)) return "HANDLED";

    computeCacheCentroidIntoScratch(myCache, ux, uy, uKey);
    if (id === "magnataur_skewer") {
        if (AM.centroidCount <= 0) return "HANDLED";
        const dx = AM.centroidX - ux;
        const dy = AM.centroidY - uy;
        const dLen = math.sqrt(dx * dx + dy * dy);
        if (dLen < 220.0) return "HANDLED";
        const nx = dx / dLen;
        const ny = dy / dLen;
        const dashLen = math.min(effRange, dLen);

        // Verify >= 1 non-magic-immune Hero-eligible enemy actually stands inside the FORWARD Skewer corridor!
        let hitInCorridor = false;
        for (let i = 0; i < Core.localEnemyCount; i++) {
            const ci = Core.localCacheIdx[i];
            const cand = enemyCache.ent[ci];
            if (cand === undefined || !isHeroTargetEligible(cand, enemyCache.entIdx[ci])) continue;
            const def = Core.getTargetDefenseFlags(enemyCache, ci);
            if ((def & Core.TargetDefenseFlag.MAGIC_IMMUNE) !== 0) continue;
            if (isTargetInLockedTeamZone(cand, ctx.myTeam, enemyCache.x[ci], enemyCache.y[ci])) return "HANDLED";
            const rx = enemyCache.x[ci] - ux;
            const ry = enemyCache.y[ci] - uy;
            const proj = rx * nx + ry * ny;
            if (proj >= -45.0 && proj <= math.min(260.0, dashLen)) {
                const perpSq = rx * rx + ry * ry - proj * proj;
                if (perpSq <= 145.0 * 145.0) {
                    hitInCorridor = true;
                }
            }
        }
        if (!hitInCorridor) return "HANDLED";

        const destX = Core.clampUnitArenaX(ux + nx * dashLen);
        const destY = Core.clampUnitArenaY(uy + ny * dashLen);
        if (!Nav.queryArenaCellWalkableAndZ(destX, destY, uz, 64.0)) return "HANDLED";
        if (ctx.commitWinner(spec.weight * 0.88, ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp + 0.3)) {
            ctx.x = destX;
            ctx.y = destY;
            ctx.z = Nav.getArenaCellZ(destX, destY);
        }
        return "HANDLED";
    }

    // `tusk_walrus_kick`: only kick if target -> allyCentroid aligns with Tusk -> target kick direction!
    if (AM.centroidCount <= 0 || ctx.nearestDistSq > 260 * 260 || !ctx.canTarget(unit, ab, id, nearCand)) return "HANDLED";
    const kx = ex - ux;
    const ky = ey - uy;
    const ax = AM.centroidX - ex;
    const ay = AM.centroidY - ey;
    if (kx * ax + ky * ay <= 0) return "HANDLED";
    if (ctx.commitWinner(spec.weight * 0.88, ab, spec, beh, UnitOrder.CAST_TARGET, cp, cp)) {
        ctx.target = nearCand;
    }
    return "HANDLED";
};
MICRO.tusk_walrus_kick = MICRO.magnataur_skewer;

MICRO.earth_spirit_boulder_smash = (ctx, ab, spec, beh, _effRange, cp) => {
    const id = spec.id;
    const unit = ctx.curUnit!;
    const uKey = ctx.uKey;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const myCache = ctx.myCache;
    const enemyCache = ctx.enemyCache;
    // Direct unit-kick fallback when `charges === 0`: never kick out of `Chrono`/`Black Hole` or melee surround!
    if (ctx.nearestCi < 0 || ctx.nearestDistSq > 240 * 240) return "HANDLED";
    const nearCand = enemyCache.ent[ctx.nearestCi];
    const ex = enemyCache.x[ctx.nearestCi];
    const ey = enemyCache.y[ctx.nearestCi];
    if (nearCand === undefined || isTargetInLockedTeamZone(nearCand, ctx.myTeam, ex, ey) || !ctx.canTarget(unit, ab, id, nearCand)) {
        return "HANDLED";
    }
    if (enemyCache.hpPct[ctx.nearestCi] < 0.40 && Core.countCachedUnitsNearPoint(myCache, ex, ey, 260.0, uKey) >= 2) {
        return "HANDLED";
    }
    computeCacheCentroidIntoScratch(myCache, ux, uy, uKey);
    if (AM.centroidCount > 0) {
        const kx = ex - ux;
        const ky = ey - uy;
        const ax = AM.centroidX - ex;
        const ay = AM.centroidY - ey;
        if (kx * ax + ky * ay <= 0) return "HANDLED";
    }
    if (ctx.commitWinner(spec.weight * 0.84, ab, spec, beh, UnitOrder.CAST_TARGET, cp, cp)) {
        ctx.target = nearCand;
    }
    return "HANDLED";
};

MICRO.batrider_flamebreak = (ctx, ab, spec, beh, effRange, cp) => {
    const uKey = ctx.uKey;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const uz = ctx.uz;
    const myCache = ctx.myCache;
    const enemyCache = ctx.enemyCache;
    if (Core.localEnemyCount <= 0) return "HANDLED";
    computeCacheCentroidIntoScratch(myCache, ux, uy, uKey);
    const otherAllies = AM.centroidCount;
    const acX = AM.centroidX;
    const acY = AM.centroidY;

    let bestX = 0;
    let bestY = 0;
    let bestZ = uz;
    let found = false;

    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        if (Core.localDistSq[i] > effRange * effRange) continue;
        const cand = enemyCache.ent[ci];
        const ex = enemyCache.x[ci];
        const ey = enemyCache.y[ci];
        if (cand === undefined || isTargetInLockedTeamZone(cand, ctx.myTeam, ex, ey)) continue;

        const toEx = ex - ux;
        const toEy = ey - uy;
        const toEDist = math.max(1.0, math.sqrt(toEx * toEx + toEy * toEy));

        // Solo ranged caster OR melee bruiser on top of squishy ranged caster: blast enemy AWAY from self!
        if (ctx.casterIsRanged && (otherAllies === 0 || (toEDist <= 380.0 && ctx.casterHpPct < 0.65))) {
            const cx = Core.clampUnitArenaX(ex - (toEx / toEDist) * 165.0);
            const cy = Core.clampUnitArenaY(ey - (toEy / toEDist) * 165.0);
            const offsetX = cx - ux;
            const offsetY = cy - uy;
            const offsetLimit = effRange + 40;
            if (offsetX * offsetX + offsetY * offsetY <= offsetLimit * offsetLimit) {
                bestX = cx;
                bestY = cy;
                bestZ = enemyCache.z[ci];
                found = true;
                break;
            }
            continue;
        }

        if (otherAllies <= 0) continue;
        const awayX = ex - acX;
        const awayY = ey - acY;
        const aLen = math.sqrt(awayX * awayX + awayY * awayY);
        if (aLen < 180.0) continue; // Already inside allied melee pile — don't scatter them!

        // Ensure knockback toward `ac` does not blast enemy onto squishy ranged caster:
        const landX = ex - (awayX / aLen) * 380.0;
        const landY = ey - (awayY / aLen) * 380.0;
        if (ctx.casterIsRanged) {
            const landingX = landX - ux;
            const landingY = landY - uy;
            if (landingX * landingX + landingY * landingY <= 220.0 * 220.0) continue;
        }

        const cx = Core.clampUnitArenaX(ex + (awayX / aLen) * 175.0);
        const cy = Core.clampUnitArenaY(ey + (awayY / aLen) * 175.0);
        const offsetX = cx - ux;
        const offsetY = cy - uy;
        const offsetLimit = effRange + 40;
        if (offsetX * offsetX + offsetY * offsetY <= offsetLimit * offsetLimit) {
            bestX = cx;
            bestY = cy;
            bestZ = enemyCache.z[ci];
            found = true;
            break;
        }
    }
    if (found && ctx.commitWinner(spec.weight * Core.iausCompensate(0.86 * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp + 0.3)) {
        ctx.x = bestX;
        ctx.y = bestY;
        ctx.z = bestZ;
    }
    return "HANDLED";
};
MICRO.keeper_of_the_light_blinding_light = MICRO.batrider_flamebreak;

MICRO.marci_companion_run = (ctx, ab, spec, beh, effRange, cp) => {
    const id = spec.id;
    const unit = ctx.curUnit!;
    const uKey = ctx.uKey;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const myCache = ctx.myCache;
    const enemyCache = ctx.enemyCache;
    if (unit.IsRooted() || Core.localEnemyCount <= 0) return "HANDLED";
    const eCi = Core.localCacheIdx[0];
    const ex = enemyCache.x[eCi];
    const ey = enemyCache.y[eCi];
    const ez = enemyCache.z[eCi];
    let bestAlly: CDOTA_BaseNPC | undefined;
    let bestDistSq = 1e15;
    for (let a = 0; a < myCache.count; a++) {
        if (myCache.entIdx[a] === uKey) continue;
        const ally = myCache.ent[a];
        if (ally === undefined || !ctx.canTarget(unit, ab, id, ally)) continue;
        const offsetX = myCache.x[a] - ux;
        const offsetY = myCache.y[a] - uy;
        const dCasterSq = offsetX * offsetX + offsetY * offsetY;
        const enemyOffsetX = myCache.x[a] - ex;
        const enemyOffsetY = myCache.y[a] - ey;
        const dEnemySq = enemyOffsetX * enemyOffsetX + enemyOffsetY * enemyOffsetY;
        if (dCasterSq <= effRange * effRange && dEnemySq <= 750 * 750 && dEnemySq < bestDistSq) {
            bestDistSq = dEnemySq;
            bestAlly = ally;
        }
    }
    if (bestAlly !== undefined && Nav.queryArenaCellWalkableAndZ(ex, ey, ez, 64.0)) {
        if (ctx.commitWinner(spec.weight * Core.iausCompensate(0.88 * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_TARGET, cp, cp + 0.35)) {
            ctx.target = bestAlly;
            ctx.hasVecEnd = true;
            ctx.vecEndX = ex;
            ctx.vecEndY = ey;
            ctx.vecEndZ = ez;
        }
    }
    return "HANDLED";
};

MICRO.windrunner_shackleshot = (ctx, ab, spec, beh, effRange, cp) => {
    const id = spec.id;
    const unit = ctx.curUnit!;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const enemyCache = ctx.enemyCache;
    const now = ctx.now;
    let bestTgt: CDOTA_BaseNPC | undefined;
    let bestScore = -1;
    const hasTrees = areDynamicTreesActive(now);
    // Exact C++ `23°` half-angle latch cone (`tan(23°) = 0.4245`):
    const TAN_23_DEG = 0.4245;

    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
        if (Core.localDistSq[i] > maxR * maxR) continue;
        const cand = enemyCache.ent[ci];
        if (!ctx.canTarget(unit, ab, id, cand)) continue;
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if ((def & (Core.TargetDefenseFlag.MAGIC_IMMUNE | Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD)) !== 0) {
            continue;
        }

        const ex = enemyCache.x[ci];
        const ey = enemyCache.y[ci];
        const ez = enemyCache.z[ci];
        const dx = ex - ux;
        const dy = ey - uy;
        const d = math.max(1.0, math.sqrt(dx * dx + dy * dy));
        const nx = dx / d;
        const ny = dy / d;

        let latchFound =
            hasTrees &&
            (GridNav.IsNearbyTree(Core.getScratchOrderVec(ex + nx * 240.0, ey + ny * 240.0, ez), 95.0, true) ||
                GridNav.IsNearbyTree(Core.getScratchOrderVec(ex + nx * 440.0, ey + ny * 440.0, ez), 115.0, true));
        if (!latchFound) {
            const endX = ex + nx * 555.0;
            const endY = ey + ny * 555.0;
            const minR = Core.toSpatialGridCell(math.min(ey, endY) - 240.0);
            const maxR = Core.toSpatialGridCell(math.max(ey, endY) + 240.0);
            const minC = Core.toSpatialGridCell(math.min(ex, endX) - 240.0);
            const maxC = Core.toSpatialGridCell(math.max(ex, endX) + 240.0);
            for (let gr = minR; gr <= maxR && !latchFound; gr++) {
                const rowOff = gr * 256;
                for (let gc = minC; gc <= maxC; gc++) {
                    let j = enemyCache.gridHead[rowOff + gc];
                    while (j >= 0) {
                        if (j !== ci && !enemyCache.isOther[j]) {
                            const rx = enemyCache.x[j] - ex;
                            const ry = enemyCache.y[j] - ey;
                            const proj = rx * nx + ry * ny;
                            if (proj > 70.0 && proj <= 555.0) {
                                const maxPerp = proj * TAN_23_DEG;
                                const perpSq = rx * rx + ry * ry - proj * proj;
                                if (perpSq <= maxPerp * maxPerp) {
                                    latchFound = true;
                                    break;
                                }
                            }
                        }
                        j = enemyCache.gridNext[j];
                    }
                    if (latchFound) break;
                }
            }
        }
        if (!latchFound && !enemyCache.isChanneling[ci]) continue;
        const s = latchFound ? 0.96 : 0.78;
        if (s > bestScore) {
            bestScore = s;
            bestTgt = cand;
        }
    }
    if (bestTgt !== undefined && ctx.commitWinner(spec.weight * Core.iausCompensate(bestScore * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_TARGET, cp, cp + 0.25)) {
        ctx.target = bestTgt;
    }
    return "HANDLED";
};

MICRO.mars_spear = (ctx, ab, spec, beh, effRange, cp) => {
    const ux = ctx.ux;
    const uy = ctx.uy;
    const uz = ctx.uz;
    const enemyCache = ctx.enemyCache;
    const now = ctx.now;
    let bestAimX = 0;
    let bestAimY = 0;
    let bestAimZ = uz;
    let bestScore = -1;
    const hasTrees = areDynamicTreesActive(now);

    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        if (Core.localDistSq[i] > effRange * effRange) continue;
        const cand = enemyCache.ent[ci];
        const eIdx = enemyCache.entIdx[ci];
        // Only impale Hero-eligible targets (never waste Spear on fodder creeps!):
        if (cand === undefined || !isHeroTargetEligible(cand, eIdx)) continue;
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if ((def & Core.TargetDefenseFlag.MAGIC_IMMUNE) !== 0) continue;

        const ex = enemyCache.x[ci];
        const ey = enemyCache.y[ci];
        const ez = enemyCache.z[ci];
        const dx = ex - ux;
        const dy = ey - uy;
        const d = math.max(1.0, math.sqrt(dx * dx + dy * dy));
        const nx = dx / d;
        const ny = dy / d;

        // Check no intervening hero blocker sits between Mars and `cand` (`128u` spatial hash AABB):
        let blockedEarlier = false;
        if (d > 90.0) {
            const minR = Core.toSpatialGridCell(math.min(uy, ey) - 140.0);
            const maxR = Core.toSpatialGridCell(math.max(uy, ey) + 140.0);
            const minC = Core.toSpatialGridCell(math.min(ux, ex) - 140.0);
            const maxC = Core.toSpatialGridCell(math.max(ux, ex) + 140.0);
            for (let gr = minR; gr <= maxR && !blockedEarlier; gr++) {
                const rowOff = gr * 256;
                for (let gc = minC; gc <= maxC; gc++) {
                    let j = enemyCache.gridHead[rowOff + gc];
                    while (j >= 0) {
                        if (j !== ci) {
                            const oc = enemyCache.ent[j];
                            if (oc !== undefined && isHeroTargetEligible(oc, enemyCache.entIdx[j])) {
                                const rx = enemyCache.x[j] - ux;
                                const ry = enemyCache.y[j] - uy;
                                const proj = rx * nx + ry * ny;
                                if (proj > 40.0 && proj < d - 50.0) {
                                    const perpSq = rx * rx + ry * ry - proj * proj;
                                    if (perpSq <= 135.0 * 135.0) {
                                        blockedEarlier = true;
                                        break;
                                    }
                                }
                            }
                        }
                        j = enemyCache.gridNext[j];
                    }
                    if (blockedEarlier) break;
                }
            }
        }
        if (blockedEarlier) continue;

        let pinBonus = 0;
        for (let step = 140; step <= 420; step += 140) {
            const px = ex + nx * step;
            const py = ey + ny * step;
            const pz = Nav.getArenaCellZ(px, py);
            // True impassable wall/cliff (`pz - ez > 56` uphill cliff OR unwalkable cell at its own `pz`, never false-positiving downhill ramps!):
            const wallHit =
                pz - ez > 56.0 ||
                !Nav.queryArenaCellWalkableAndZ(px, py, pz, 64.0) ||
                (hasTrees && GridNav.IsNearbyTree(Core.getScratchOrderVec(px, py, ez), 95.0, true));
            if (wallHit) {
                pinBonus = 0.30;
                break;
            }
        }
        const s = pinBonus > 0 ? 0.68 + pinBonus : enemyCache.isChanneling[ci] ? 0.85 : 0.45;
        if (s > bestScore) {
            bestScore = s;
            bestAimX = ex;
            bestAimY = ey;
            bestAimZ = ez;
        }
    }
    if (bestScore >= 0.65 && ctx.commitWinner(spec.weight * Core.iausCompensate(bestScore * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp + 0.25)) {
        ctx.x = bestAimX;
        ctx.y = bestAimY;
        ctx.z = bestAimZ;
    }
    return "HANDLED";
};

MICRO.shredder_timber_chain = (ctx, ab, spec, beh, effRange, cp) => {
    const unit = ctx.curUnit!;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const uz = ctx.uz;
    const enemyCache = ctx.enemyCache;
    const now = ctx.now;
    // Submaps have `0` static `ent_dota_tree` (`AGENTS.md` §2); skip `GridNav` scan unless dynamic trees (`Sprout`) exist!
    if (!areDynamicTreesActive(now) || unit.IsRooted() || !unit.HasMovementCapability()) return "HANDLED";
    const trees = GridNav.GetAllTreesAroundPoint(Core.getScratchOrderVec(ux, uy, uz), math.min(1250, effRange), true);
    if (trees.length <= 0) return "HANDLED";
    let bestTx = 0;
    let bestTy = 0;
    let bestTz = uz;
    let bestVal = -1;
    for (let t = 0; t < trees.length; t++) {
        const tp = trees[t].GetAbsOrigin();
        const dx = tp.x - ux;
        const dy = tp.y - uy;
        const d = math.sqrt(dx * dx + dy * dy);
        if (d < 420 || d > effRange) continue;
        const enemiesNearTree = Core.countCachedUnitsNearPoint(enemyCache, tp.x, tp.y, 280.0);
        const val = ctx.casterHpPct < 0.38 ? (enemiesNearTree === 0 ? 0.92 : -1) : enemiesNearTree >= 1 ? 0.75 + enemiesNearTree * 0.08 : -1;
        if (val > bestVal) {
            bestVal = val;
            bestTx = tp.x;
            bestTy = tp.y;
            bestTz = tp.z;
        }
    }
    if (bestVal > 0 && ctx.commitWinner(spec.weight * bestVal, ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp + 0.3)) {
        ctx.x = bestTx;
        ctx.y = bestTy;
        ctx.z = bestTz;
    }
    return "HANDLED";
};

for (const id in AM.otLineCones) MICRO[id] = evalOtLineConeMicro;

for (const id in AM.otUnitTargetAoes) MICRO[id] = evalOtUnitTargetAoeMicro;

for (const id in AM.otHybridZones) MICRO[id] = evalOtHybridGroundZoneMicro;

MICRO.void_spirit_astral_step = evalVoidSpiritAstralStepMicro;

MICRO.void_spirit_resonant_pulse = (ctx, ab, spec, beh, _effRange, cp) => {
    const ux = ctx.ux;
    const uy = ctx.uy;
    const enemyCache = ctx.enemyCache;
    const hits = Core.countCachedUnitsNearPoint(enemyCache, ux, uy, 465.0);
    if (hits < 1) return "HANDLED";
    const u = spec.weight * Core.iausCompensate(math.min(1.0, 0.72 + hits * 0.12) * ctx.manaAxis, 2);
    ctx.commitWinner(u, ab, spec, beh, UnitOrder.CAST_NO_TARGET, cp, cp);
    return "HANDLED";
};

MICRO.ember_spirit_fire_remnant = evalEmberFireRemnantMicro;
MICRO.ot_ember_spirit_fire_remnant = MICRO.ember_spirit_fire_remnant;

MICRO.storm_spirit_ball_lightning = evalStormBallLightningMicro;
MICRO.ot_storm_spirit_ball_lightning = MICRO.storm_spirit_ball_lightning;

MICRO.ot_morphling_morph_agi = (ctx, ab, spec, beh, _range, cp) => evalOtMorphlingMorphAgiGate(ctx, ab, spec, beh, cp);

MICRO.invoker_deafening_blast_ad = evalInvokerDeafeningBlastMicro;

MICRO.kez_kazurai_katana = evalKezKazuraiKatanaMicro;

MICRO.kez_ravens_veil = (ctx, ab, spec, beh, _range, cp) => evalKezRavensVeilMicro(ctx, ab, spec, beh, cp);

MICRO.kez_shodo_sai = (ctx, ab, spec, beh, _range, cp) => evalKezShodoSaiMicro(ctx, ab, spec, beh, cp);

MICRO.kez_talon_toss = evalKezTalonTossMicro;

MICRO.kez_falcon_rush = (ctx, ab, spec, beh, _range, cp) => evalKezFalconRushMicro(ctx, ab, spec, beh, cp);

MICRO.ot_doom_bringer_devour = evalOtFeastExecuteMicro;
MICRO.ot_clinkz_death_pact = MICRO.ot_doom_bringer_devour;
MICRO.ot_night_stalker_midnight_feast = MICRO.ot_doom_bringer_devour;

MICRO.oracle_fates_edict = evalOracleFatesEdictMicro;

MICRO.tiny_toss_tree = evalTinyTossTreeMicro;

MICRO.venomancer_plague_ward = evalVenomancerBroodUrnMicro;

MICRO.ot_shredder_timber_chain = evalShredderLifelineMicro;

MICRO.dark_seer_vacuum = (ctx, ab, spec, beh, effRange, cp) => {
    const unit = ctx.curUnit!;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const uz = ctx.uz;
    const enemyCache = ctx.enemyCache;
    const now = ctx.now;
    const effRad = spec.aoeRadius ?? 420;
    const cRes = Core.solveBestCircleAoE(ux, uy, uz, enemyCache, effRad, effRange, true, cp, now, ctx.reservedDisableUntil, 0, undefined, 0.0, spec.piercesBkb === true);
    if (!cRes.found || cRes.hits < 2) return "HANDLED";
    const effRadSq = effRad * effRad;
    for (let i = 0; i < enemyCache.count; i++) {
        const offsetX = enemyCache.x[i] - cRes.x;
        const offsetY = enemyCache.y[i] - cRes.y;
        if (offsetX * offsetX + offsetY * offsetY > effRadSq) continue;
        const cand = enemyCache.ent[i];
        if (cand !== undefined && isTargetInLockedTeamZone(cand, ctx.myTeam, enemyCache.x[i], enemyCache.y[i])) {
            return "HANDLED";
        }
    }
    const wallAb = unit.FindAbilityByName("dark_seer_wall_of_replica");
    const wallBonus = wallAb !== undefined && !wallAb.IsNull() && wallAb.GetLevel() > 0 ? 0.14 : 0;
    if (ctx.commitWinner(spec.weight * math.min(1.0, 0.78 + wallBonus), ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp + 0.4)) {
        ctx.x = cRes.x;
        ctx.y = cRes.y;
        ctx.z = cRes.z;
    }
    return "HANDLED";
};

MICRO.wisp_relocate = (ctx, ab, spec, beh, _effRange, cp) => {
    const unit = ctx.curUnit!;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const uz = ctx.uz;
    const myCache = ctx.myCache;
    const enemyCache = ctx.enemyCache;
    if (!unit.HasModifier("modifier_wisp_tether") || myCache.lowestHeroHpPct > 0.24) return "HANDLED";
    computeCacheCentroidIntoScratch(myCache, ux, uy);
    const ax = AM.centroidX;
    const ay = AM.centroidY;
    computeCacheCentroidIntoScratch(enemyCache, ux + 400, uy);
    const dx = ax - AM.centroidX;
    const dy = ay - AM.centroidY;
    const dLen = math.max(1.0, math.sqrt(dx * dx + dy * dy));
    const rx = Core.clampUnitArenaX(ux + (dx / dLen) * 1400.0);
    const ry = Core.clampUnitArenaY(uy + (dy / dLen) * 1400.0);
    if (!Nav.queryArenaCellWalkableAndZ(rx, ry, uz, 72.0)) return "HANDLED";
    if (Core.countCachedUnitsNearPoint(enemyCache, rx, ry, 550.0) > 0) return "HANDLED";
    if (ctx.commitWinner(spec.weight * 0.9, ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp + 2.2)) {
        ctx.x = rx;
        ctx.y = ry;
        ctx.z = Nav.getArenaCellZ(rx, ry);
    }
    return "HANDLED";
};

MICRO.rattletrap_power_cogs = (ctx, ab, spec, beh, _effRange, cp) => {
    const uKey = ctx.uKey;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const myCache = ctx.myCache;
    const enemyCache = ctx.enemyCache;
    if (Core.countCachedUnitsNearPoint(enemyCache, ux, uy, 190.0) < 1) return "HANDLED";
    if (Core.countCachedUnitsNearPoint(myCache, ux, uy, 215.0, uKey) > 0) return "HANDLED";
    ctx.commitWinner(spec.weight * 0.88, ab, spec, beh, UnitOrder.CAST_NO_TARGET, cp, cp);
    return "HANDLED";
};

MICRO.pugna_decrepify = (ctx, ab, spec, beh, effRange, cp) => {
    const id = spec.id;
    const unit = ctx.curUnit!;
    const myCache = ctx.myCache;
    const enemyCache = ctx.enemyCache;
    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
        if (Core.localDistSq[i] > maxR * maxR) continue;
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if (
            (def &
                (Core.TargetDefenseFlag.MAGIC_IMMUNE |
                    Core.TargetDefenseFlag.LOTUS |
                    Core.TargetDefenseFlag.MIRROR_SHIELD |
                    Core.TargetDefenseFlag.COUNTERSPELL)) !==
            0
        ) {
            continue;
        }
        const cand = enemyCache.ent[ci];
        if (!ctx.canTarget(unit, ab, id, cand)) continue;
        const candEnt = enemyCache.entIdx[ci];
        let allyRightClicking = false;
        for (let a = 0; a < myCache.count; a++) {
            if (myCache.isAttacking[a] && myCache.atkTgtEnt[a] === candEnt && myCache.avgAtkDmg[a] >= Core.TACTICAL.focusedAttack) {
                allyRightClicking = true;
                break;
            }
        }
        if (allyRightClicking) continue;
        if (ctx.commitWinner(spec.weight * 0.84, ab, spec, beh, UnitOrder.CAST_TARGET, cp, cp)) {
            ctx.target = cand;
            return "HANDLED";
        }
    }
    return "HANDLED";
};

MICRO.oracle_purifying_flames = (ctx, ab, spec, beh, effRange, cp) => {
    const id = spec.id;
    const unit = ctx.curUnit!;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const myCache = ctx.myCache;
    const enemyCache = ctx.enemyCache;
    const now = ctx.now;
    const specDmg = ab.GetSpecialValueFor("damage");
    const rawFlames = specDmg > 0 ? specDmg : Core.TACTICAL.spellBaseDamage * ab.GetLevel();
    let bestTgt: CDOTA_BaseNPC | undefined;
    let bestScore = -1;
    let bestCi = -1;
    let bestDmg = 0;

    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
        if (Core.localDistSq[i] > maxR * maxR) continue;
        const cand = enemyCache.ent[ci];
        const eIdx = enemyCache.entIdx[ci];
        if (!ctx.canTarget(unit, ab, id, cand)) continue;
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if ((def & (Core.TargetDefenseFlag.MAGIC_IMMUNE | Core.TargetDefenseFlag.BORROWED_TIME | Core.TargetDefenseFlag.AEON_DISK)) !== 0) {
            continue;
        }
        const estDmg = Core.estimateMitigatedDamage(rawFlames, "MAGICAL", enemyCache.armor[ci], enemyCache.mr[ci]);
        const remHp = enemyCache.hp[ci] - enemyCache.estIncomingDmg[ci] - Core.getInFlightDamageOnEnt(eIdx, now);
        if (remHp > 0 && estDmg >= remHp) {
            bestScore = 0.98;
            bestTgt = cand;
            bestCi = ci;
            bestDmg = estDmg;
            break;
        }
    }

    if (bestTgt === undefined) {
        const allyHeroOnly = myCache.hasHeroEligible;
        for (let i = 0; i < myCache.count; i++) {
            if (myCache.isOther[i] || myCache.hpPct[i] > 0.78) continue;
            if (allyHeroOnly && !myCache.isCommander[i] && !myCache.isHeroTargetEligible[i]) continue;
            const ally = myCache.ent[i];
            if (ally === undefined) continue;
            const dx = myCache.x[i] - ux;
            const dy = myCache.y[i] - uy;
            const maxR = effRange + ctx.casterHull + myCache.hull[i];
            if (dx * dx + dy * dy > maxR * maxR || !ctx.canTarget(unit, ab, id, ally)) continue;
            const protectedHeal =
                ally.HasModifier("modifier_oracle_false_promise") ||
                ally.HasModifier("modifier_oracle_fates_edict") ||
                ally.IsMagicImmune();
            if (!protectedHeal && (myCache.hp[i] < rawFlames + Core.TACTICAL.oracleHealMargin || Core.countCachedUnitsNearPoint(enemyCache, myCache.x[i], myCache.y[i], 550) > 0)) {
                continue;
            }
            const s = (protectedHeal ? 0.94 : 0.72) + (myCache.isCommander[i] ? 0.04 : 0.0);
            if (s > bestScore) {
                bestScore = s;
                bestTgt = ally;
            }
        }
    }

    if (bestTgt !== undefined && ctx.commitWinner(spec.weight * bestScore, ab, spec, beh, UnitOrder.CAST_TARGET, cp, cp)) {
        ctx.target = bestTgt;
        if (bestCi >= 0) {
            ctx.estTargetCi = bestCi;
            ctx.estTargetDmg = bestDmg;
        }
    }
    return "HANDLED";
};

MICRO.winter_wyvern_cold_embrace = evalWinterColdEmbraceMicro;
MICRO.ot_winter_wyvern_cold_embrace = MICRO.winter_wyvern_cold_embrace;

MICRO.naga_siren_song_of_the_siren = (ctx, ab, spec, beh, _effRange, cp) => {
    const myCache = ctx.myCache;
    const enemyCache = ctx.enemyCache;
    if (ctx.casterHpPct > 0.35 && myCache.lowestHeroHpPct > 0.28) return "HANDLED";
    for (let i = 0; i < enemyCache.count; i++) {
        if (enemyCache.isOther[i]) continue;
        if (enemyCache.hpPct[i] < 0.35 || enemyCache.isStunned[i]) return "HANDLED";
    }
    ctx.commitWinner(spec.weight * 0.92, ab, spec, beh, UnitOrder.CAST_NO_TARGET, cp, cp);
    return "HANDLED";
};

MICRO.winter_wyvern_winters_curse = (ctx, ab, spec, beh, effRange, cp) => {
    const id = spec.id;
    const unit = ctx.curUnit!;
    const enemyCache = ctx.enemyCache;
    let bestTgt: CDOTA_BaseNPC | undefined;
    let bestCount = 0;
    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
        if (Core.localDistSq[i] > maxR * maxR) continue;
        const cand = enemyCache.ent[ci];
        if (!ctx.canTarget(unit, ab, id, cand)) continue;
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if ((def & (Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD)) !== 0) continue;
        const nearOthers = Core.countCachedUnitsNearPoint(enemyCache, enemyCache.x[ci], enemyCache.y[ci], 500.0, enemyCache.entIdx[ci]);
        if (nearOthers >= 2 && nearOthers > bestCount) {
            bestCount = nearOthers;
            bestTgt = cand;
        }
    }
    if (bestTgt !== undefined && ctx.commitWinner(spec.weight * Core.iausCompensate(math.min(1.0, 0.72 + bestCount * 0.1) * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_TARGET, cp, cp)) {
        ctx.target = bestTgt;
    }
    return "HANDLED";
};

MICRO.faceless_void_chronosphere = (ctx, ab, spec, beh, effRange, cp) => {
    const uKey = ctx.uKey;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const uz = ctx.uz;
    const myCache = ctx.myCache;
    const enemyCache = ctx.enemyCache;
    const now = ctx.now;
    const effRad = spec.aoeRadius ?? 425;
    const cRes = Core.solveBestCircleAoE(ux, uy, uz, enemyCache, effRad, effRange, true, cp, now, ctx.reservedDisableUntil, 0, undefined, 0.0, true);
    if (!cRes.found || cRes.hits < 1) return "HANDLED";
    const allyCheckRadSq = (effRad + 45.0) * (effRad + 45.0);
    let nonHeroAlliesInside = 0;
    for (let i = 0; i < myCache.count; i++) {
        if (myCache.isOther[i] || myCache.entIdx[i] === uKey) continue;
        const adx = myCache.x[i] - cRes.x;
        const ady = myCache.y[i] - cRes.y;
        if (adx * adx + ady * ady > allyCheckRadSq) continue;
        if (myCache.isCommander[i] || myCache.isHeroTargetEligible[i]) {
            return "HANDLED";
        }
        nonHeroAlliesInside += 1;
    }
    let caughtEnemyHero = false;
    for (let i = 0; i < enemyCache.count; i++) {
        if (enemyCache.isOther[i]) continue;
        if (!enemyCache.isCommander[i] && !enemyCache.isHeroTargetEligible[i]) continue;
        const eLim = effRad + enemyCache.hull[i];
        const edx = enemyCache.x[i] - cRes.x;
        const edy = enemyCache.y[i] - cRes.y;
        if (edx * edx + edy * edy <= eLim * eLim) {
            caughtEnemyHero = true;
            break;
        }
    }
    if (caughtEnemyHero || cRes.hits >= 3) {
        if (nonHeroAlliesInside > 1) return "HANDLED";
    } else {
        if (nonHeroAlliesInside > 1 || nonHeroAlliesInside >= cRes.hits) return "HANDLED";
    }
    const u = spec.weight * Core.iausCompensate(math.min(1.0, 0.62 + 0.18 * cRes.score) * ctx.manaAxis, 2);
    if (ctx.commitWinner(u, ab, spec, beh, UnitOrder.CAST_POSITION, cp, cp)) {
        ctx.x = cRes.x;
        ctx.y = cRes.y;
        ctx.z = cRes.z;
        ctx.zoneFamily = "chrono_cube";
        ctx.zoneRadius = effRad;
        ctx.zoneDur = 4.2;
    }
    return "HANDLED";
};
