/**
 * `13` Stateful Multi-Slot Hero & Summon/Ward Drivers (`unit_kit_drivers.ts`).
 *
 *   1. `Earth Spirit` (`Stone Remnant` budget >= 1 before `Smash`/`Roll`/`Grip` + `Magnetize` refresh + locked-zone knockback guard)
 *   3. `Morphling` (`Morph AGI/STR` `[32%, 78%]` HP sweet-spot band using `getIncomingSpellAndProjBurstOnEnt`, hero-attribute gated)
 *   4. `Pangolier` (`Rolling Thunder` active steering toward nearest un-stunned enemy during `modifier_pangolier_gyroshell`)
 *   5. `Rubick` (`Spell Steal` enemy high-tier spell + dynamic `AI_CAST_SPECS` dispatch on stolen slot)
 *   6. `Elder Titan` (`Astral Spirit -> Echo Stomp -> Earth Splitter` sequence)
 *   7. `Phoenix` (`Fire Spirits` spread + `Icarus Dive` + `Sun Ray` live tracking aim + `Supernova`)
 *   8. `Storm / Ember / Void Spirit` (`>= 20%` MP reserve, Overload hops, `Sleight -> Searing Chains`, Remnant burst/escape)
 *   9. `Winter Wyvern` (`Arctic Burn` multi-target tag spread across un-burned enemies)
 *  10. Active `Juggernaut Healing Ward` (`250u` kite behind lowest-HP ally away from enemy ranged)
 *  11. Static `Shadow Shaman Serpent` / `Venomancer Plague` / `Witch Doctor Death` Wards (lowest-EHP focus)
 *  12. `Clockwerk Power Cogs` melee breakout (`activeCogsUntil`-gated -> `0` idle `FindUnitsInRadius` churn)
 *  13. `Brewmaster Primal Split Pandas` (`Storm Dispel`/`Cyclone`, `Earth Hurl Boulder`, `Void Pulse`)
 *  14. `Warlock Chaotic Golem` & `Arc Warden Tempest Double` full kit/item routing (`GOODGUYS` & `BADGUYS` multi-pass `0.35s + 0.75s` ring)
 */

import * as Round from "./round_slots";
import { getSafeBehaviorBits } from "../../shared/ability_behavior";
import { UnitFlag, UnitStateSoA, hasUnitFlag, isHeroTargetEligible } from "../../core/unit_state_soa";
import { AI_CAST_SPECS, AI_CAST_SPEC_INDEX_BY_NAME, AiCastTier } from "../../data/ai_cast_specs_generated";
import * as Core from "./iaus_core";
import * as Nav from "./small_grid_nav";
import * as Hints from "./unit_ai_hints";
import type { TacticalEvalContext } from "./unit_ability_micro";

const enum WardSlotKind {
    NONE = 0,
    HEALING_WARD = 1,
    STATIC_ATTACK_WARD = 2,
    MOBILE_SUMMON = 3,
}

const enum UnitKitArchetype {
    UNCACHED = 0,
    GENERIC = 1,
    HEALING_WARD = 2,
    STATIC_ATTACK_WARD = 3,
    BREW_STORM = 4,
    BREW_EARTH = 5,
    RATTLETRAP_COG = 7,
    CLOCKWERK = 8,
}

const enum KitCapBit {
    HEALING_WARD = 1 << 0,
    STATIC_ATTACK_WARD = 1 << 1,
    BREW_STORM = 1 << 2,
    BREW_EARTH = 1 << 3,
    MORPHLING = 1 << 6,
    EARTH_SPIRIT = 1 << 8,
    RUBICK = 1 << 9,
    ELDER_TITAN_OR_PHOENIX = 1 << 10,
    SPIRITS_OR_WYVERN = 1 << 11,
    PANGOLIER = 1 << 13,
}

const MAX_WARD_SLOTS = 32;
const MAX_PENDING_SCANS = 8;

const SUMMON_SPAWN_TRIGGERS: Readonly<Record<string, number>> = {
    juggernaut_healing_ward: 26.0,
    shadow_shaman_mass_serpent_ward: 45.0,
    venomancer_plague_ward: 40.0,
    witch_doctor_death_ward: 10.0,
    brewmaster_primal_split: 22.0,
    ot_brewmaster_primal_split: 12.0,
    warlock_rain_of_chaos: 60.0,
    arc_warden_tempest_double: 30.0,
    ot_arc_warden_tempest_double: 14.0,
    ot_bex_howling_mass: 16.0,
};

// Walkable-clamped Healing Ward probe table: away@220u, ±45°/±90°/±135°/180°@180u, then anchor@0u:
const WARD_PROBE_COS: readonly number[] = [1.0, 0.70710678, 0.70710678, 0.0, 0.0, -0.70710678, -0.70710678, -1.0, 0.0];
const WARD_PROBE_SIN: readonly number[] = [0.0, 0.70710678, -0.70710678, 1.0, -1.0, 0.70710678, -0.70710678, 0.0, 0.0];
const WARD_PROBE_DIST: readonly number[] = [220.0, 180.0, 180.0, 180.0, 180.0, 180.0, 180.0, 180.0, 0.0];

/** Single module state (`1` LuaJIT upvalue across all 14 drivers). */
const KD = {
    unitArchetype: [] as number[],
    unitArchetypeRef: [] as (CDOTA_BaseNPC | undefined)[],
    kitCapabilityMask: [] as number[],
    rubickReprobeAt: [] as number[],

    earthStonePlacedAt: [] as number[],
    earthStoneX: [] as number[],
    earthStoneY: [] as number[],
    morphCheckNextAt: [] as number[],
    rubickStealNextAt: [] as number[],
    rubickStealTargetNextAt: [] as number[],
    sunRayAimNextAt: [] as number[],
    pangoSteerNextAt: [] as number[],
    dissimilateSteerNextAt: [] as number[],
    etOtSpiritX: [] as number[],
    etOtSpiritY: [] as number[],
    etOtSpiritUntil: [] as number[],
    wyvernSpreadNextAt: [] as number[],
    cogsCheckNextAt: [] as number[],
    unitStuckTicks: [] as number[],
    staticWardNextAt: [] as number[],

    // 32-slot zero-scan Ward & Special Summon tracker + 8-slot `0.35s + 0.75s` multi-pass spawn discovery ring:
    wardEnt: [] as (CDOTA_BaseNPC | undefined)[],
    wardKind: [] as number[],
    wardTeam: [] as DotaTeam[],
    wardExpireAt: [] as number[],
    wardNextActAt: [] as number[],
    scanCursor: 0,
    scanDueAt: [] as number[],
    scanSecondPass: [] as number[],
    scanTeam: [] as DotaTeam[],
    scanX: [] as number[],
    scanY: [] as number[],
    scanDur: [] as number[],
    tacticalStepCb: undefined as ((u: CDOTA_BaseNPC, now: number) => boolean) | undefined,
};

if (IsServer()) {
    for (let s = 0; s <= Core.MAX_ENTITY_TRAIT_SLOTS; s++) {
        KD.unitArchetype[s] = UnitKitArchetype.UNCACHED;
        KD.unitArchetypeRef[s] = undefined;
        KD.kitCapabilityMask[s] = -1;
        KD.rubickReprobeAt[s] = 0;
        KD.earthStonePlacedAt[s] = -10;
        KD.earthStoneX[s] = 0;
        KD.earthStoneY[s] = 0;
        KD.morphCheckNextAt[s] = 0;
        KD.rubickStealNextAt[s] = 0;
        KD.rubickStealTargetNextAt[s] = 0;
        KD.sunRayAimNextAt[s] = 0;
        KD.pangoSteerNextAt[s] = 0;
        KD.dissimilateSteerNextAt[s] = 0;
        KD.etOtSpiritX[s] = 0;
        KD.etOtSpiritY[s] = 0;
        KD.etOtSpiritUntil[s] = 0;
        KD.wyvernSpreadNextAt[s] = 0;
        KD.cogsCheckNextAt[s] = 0;
        KD.unitStuckTicks[s] = 0;
        KD.staticWardNextAt[s] = 0;
    }
    for (let w = 0; w < MAX_WARD_SLOTS; w++) {
        KD.wardEnt[w] = undefined;
        KD.wardKind[w] = WardSlotKind.NONE;
        KD.wardTeam[w] = DotaTeam.GOODGUYS;
        KD.wardExpireAt[w] = 0;
        KD.wardNextActAt[w] = 0;
    }
    for (let p = 0; p < MAX_PENDING_SCANS; p++) {
        KD.scanDueAt[p] = 0;
        KD.scanSecondPass[p] = 0;
        KD.scanTeam[p] = DotaTeam.GOODGUYS;
        KD.scanX[p] = 0;
        KD.scanY[p] = 0;
        KD.scanDur[p] = 30.0;
    }
}

export function bindKitDriverTacticalCallback(cb: (u: CDOTA_BaseNPC, now: number) => boolean): void {
    KD.tacticalStepCb = cb;
}

export function resetKitDriverState(): void {
    if (!IsServer()) return;
    KD.scanCursor = 0;
    for (let p = 0; p < MAX_PENDING_SCANS; p++) {
        KD.scanDueAt[p] = 0;
        KD.scanSecondPass[p] = 0;
    }
    for (let w = 0; w < MAX_WARD_SLOTS; w++) {
        KD.wardEnt[w] = undefined;
        KD.wardKind[w] = WardSlotKind.NONE;
        KD.wardExpireAt[w] = 0;
        KD.wardNextActAt[w] = 0;
    }
    const units = Round.actors;
    for (let i = 0; i < units.count; i++) {
        resetKitDriverUnitSlot(units.ids[i]);
    }
}

export function invalidateKitCapabilityMask(uKey: number): void {
    if (!IsServer() || uKey < 0 || uKey > Core.MAX_ENTITY_TRAIT_SLOTS) return;
    KD.kitCapabilityMask[uKey] = -1;
}

export function resetKitDriverUnitSlot(uKey: number): void {
    if (!IsServer() || uKey < 0 || uKey > Core.MAX_ENTITY_TRAIT_SLOTS) return;
    KD.unitArchetype[uKey] = UnitKitArchetype.UNCACHED;
    KD.unitArchetypeRef[uKey] = undefined;
    KD.kitCapabilityMask[uKey] = -1;
    KD.rubickReprobeAt[uKey] = 0;
    KD.earthStonePlacedAt[uKey] = -10;
    KD.earthStoneX[uKey] = 0;
    KD.earthStoneY[uKey] = 0;
    KD.morphCheckNextAt[uKey] = 0;
    KD.rubickStealNextAt[uKey] = 0;
    KD.rubickStealTargetNextAt[uKey] = 0;
    KD.sunRayAimNextAt[uKey] = 0;
    KD.pangoSteerNextAt[uKey] = 0;
    KD.dissimilateSteerNextAt[uKey] = 0;
    KD.etOtSpiritX[uKey] = 0;
    KD.etOtSpiritY[uKey] = 0;
    KD.etOtSpiritUntil[uKey] = 0;
    KD.wyvernSpreadNextAt[uKey] = 0;
    KD.cogsCheckNextAt[uKey] = 0;
    KD.unitStuckTicks[uKey] = 0;
    KD.staticWardNextAt[uKey] = 0;
}

function resolveCachedKitArchetype(u: CDOTA_BaseNPC, uKey: number): UnitKitArchetype {
    if (uKey > 0 && uKey <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        const ref = KD.unitArchetypeRef[uKey];
        if (ref === u) {
            const cur = KD.unitArchetype[uKey] as UnitKitArchetype;
            if (cur !== UnitKitArchetype.UNCACHED) return cur;
        } else if (ref !== undefined) {
            resetKitDriverUnitSlot(uKey);
        }
    }
    const nm = u.GetUnitName();
    let arch = UnitKitArchetype.GENERIC;
    if (nm === "npc_dota_juggernaut_healing_ward") {
        arch = UnitKitArchetype.HEALING_WARD;
    } else if (
        nm.indexOf("shadow_shaman_ward") >= 0 ||
        nm.indexOf("venomancer_plague_ward") >= 0 ||
        nm.indexOf("witch_doctor_death_ward") >= 0
    ) {
        arch = UnitKitArchetype.STATIC_ATTACK_WARD;
    } else if (nm.indexOf("npc_dota_brewmaster_storm") === 0) {
        arch = UnitKitArchetype.BREW_STORM;
    } else if (nm.indexOf("npc_dota_brewmaster_earth") === 0) {
        arch = UnitKitArchetype.BREW_EARTH;
    } else if (nm === "npc_dota_rattletrap_cog") {
        arch = UnitKitArchetype.RATTLETRAP_COG;
    } else if (nm.indexOf("rattletrap") >= 0 || u.HasAbility("rattletrap_power_cogs") || u.HasAbility("ot_rattletrap_power_cogs")) {
        arch = UnitKitArchetype.CLOCKWERK;
    }
    if (uKey > 0 && uKey <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        if (!Round.actors.seen[uKey]) Round.actor(uKey);
        KD.unitArchetype[uKey] = arch;
        KD.unitArchetypeRef[uKey] = u;
    }
    return arch;
}

function registerTrackedWardOrSummon(ent: CDOTA_BaseNPC, kind: WardSlotKind, team: DotaTeam, expireAt: number): void {
    let freeSlot = -1;
    let oldestSlot = 0;
    let oldestExp = 1e15;
    for (let w = 0; w < MAX_WARD_SLOTS; w++) {
        if (KD.wardEnt[w] === ent) {
            KD.wardExpireAt[w] = math.max(KD.wardExpireAt[w], expireAt);
            return;
        }
        if (freeSlot < 0 && (KD.wardKind[w] === WardSlotKind.NONE || KD.wardEnt[w] === undefined || KD.wardEnt[w]!.IsNull())) {
            freeSlot = w;
        }
        if (KD.wardExpireAt[w] < oldestExp) {
            oldestExp = KD.wardExpireAt[w];
            oldestSlot = w;
        }
    }
    const slot = freeSlot >= 0 ? freeSlot : oldestSlot;
    KD.wardEnt[slot] = ent;
    KD.wardKind[slot] = kind;
    KD.wardTeam[slot] = team;
    KD.wardExpireAt[slot] = expireAt;
    KD.wardNextActAt[slot] = 0;
}

function enqueueSummonDiscoveryScan(team: DotaTeam, x: number, y: number, dur: number, now: number): void {
    let slot = -1;
    for (let p = 0; p < MAX_PENDING_SCANS; p++) {
        if (KD.scanDueAt[p] <= 0) {
            slot = p;
            break;
        }
    }
    if (slot < 0) {
        slot = KD.scanCursor;
        KD.scanCursor = (slot + 1) & (MAX_PENDING_SCANS - 1);
    }
    KD.scanDueAt[slot] = now + 0.35;
    KD.scanSecondPass[slot] = 1; // Automatically re-scans at `+0.75s` (`Primal Split` `0.65s` / `Rain of Chaos` `0.50s`!)
    KD.scanTeam[slot] = team;
    KD.scanX[slot] = x;
    KD.scanY[slot] = y;
    KD.scanDur[slot] = dur;
}

export function notifyKitDriverAbilityDispatched(
    caster: CDOTA_BaseNPC,
    uKey: number,
    abId: string,
    castX: number,
    castY: number,
    now: number,
): void {
    if ((abId === "rubick_spell_steal" || abId === "ot_rubick_spell_steal") && uKey > 0 && uKey <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        KD.kitCapabilityMask[uKey] = -1;
        KD.rubickReprobeAt[uKey] = now + 0.85;
    }
    const sumDur = SUMMON_SPAWN_TRIGGERS[abId];
    if (sumDur !== undefined) {
        enqueueSummonDiscoveryScan(caster.GetTeamNumber(), castX, castY, sumDur, now);
    }
}

function classifyWardOrSpecialSummon(u: CDOTA_BaseNPC): WardSlotKind {
    const nm = u.GetUnitName();
    if (nm === "npc_dota_juggernaut_healing_ward") return WardSlotKind.HEALING_WARD;
    if (
        nm.indexOf("shadow_shaman_ward") >= 0 ||
        nm.indexOf("venomancer_plague_ward") >= 0 ||
        nm.indexOf("witch_doctor_death_ward") >= 0
    ) {
        return WardSlotKind.STATIC_ATTACK_WARD;
    }
    if (
        u.IsTempestDouble?.() === true ||
        nm.indexOf("npc_dota_brewmaster_") === 0 ||
        nm.indexOf("warlock_golem") >= 0
    ) {
        return WardSlotKind.MOBILE_SUMMON;
    }
    return WardSlotKind.NONE;
}

function countWardOpenCardinals(cx: number, cy: number, cz: number, maxDz: number): number {
    let open = 0;
    if (Nav.queryArenaCellWalkableAndZ(cx + 64.0, cy, cz, maxDz)) open += 1;
    if (Nav.queryArenaCellWalkableAndZ(cx - 64.0, cy, cz, maxDz)) open += 1;
    if (Nav.queryArenaCellWalkableAndZ(cx, cy + 64.0, cz, maxDz)) open += 1;
    if (Nav.queryArenaCellWalkableAndZ(cx, cy - 64.0, cz, maxDz)) open += 1;
    return open;
}

/**
 * 10. Active `Juggernaut Healing Ward`: walkable-clamped kite behind the lowest-HP non-ward ally away from enemy ranged centroid!
 */
export function stepHealingWardMicro(
    ward: CDOTA_BaseNPC,
    myCache: Core.TeamSpatialCache,
    enemyCache: Core.TeamSpatialCache,
    now: number,
): boolean {
    if (myCache.count <= 0) return false;
    const wKey = ward.entindex() as number;
    const wCi = wKey > 0 && wKey <= Core.MAX_ENTITY_TRAIT_SLOTS ? myCache.idxByEnt[wKey] : -1;
    if (wCi < 0) Round.actor(wKey);
    let wx: number;
    let wy: number;
    if (wCi >= 0) {
        wx = myCache.x[wCi];
        wy = myCache.y[wCi];
    } else {
        const wp = ward.GetAbsOrigin();
        wx = wp.x;
        wy = wp.y;
    }
    const wardUnwalkable = Nav.getArenaCellWalkFlag(wx, wy) === 0;

    // Select lowest-HP hero-eligible ally (falling back to non-other allies only if 0 heroes exist):
    let anchorIdx = myCache.lowestHeroCacheIdx;
    if (anchorIdx < 0 || anchorIdx >= myCache.count || myCache.isOther[anchorIdx]) {
        anchorIdx = -1;
        let bestHpPct = 2.0;
        const heroOnly = myCache.hasHeroEligible;
        for (let i = 0; i < myCache.count; i++) {
            if (myCache.isOther[i]) continue;
            if (heroOnly && !myCache.isCommander[i] && !myCache.isHeroTargetEligible[i]) continue;
            const pct = myCache.hpPct[i];
            if (pct < bestHpPct) {
                bestHpPct = pct;
                anchorIdx = i;
            }
        }
    }

    let ax: number;
    let ay: number;
    let az: number;
    if (anchorIdx >= 0) {
        ax = myCache.x[anchorIdx];
        ay = myCache.y[anchorIdx];
        az = Nav.getArenaCellWalkFlag(ax, ay) === 1 ? Nav.getArenaCellZ(ax, ay) : myCache.z[anchorIdx];
    } else {
        if (!wardUnwalkable) return false;
        ax = Core.getActiveArenaOriginX();
        ay = Core.getActiveArenaOriginY();
        az = Nav.getArenaCellZ(ax, ay);
    }

    let exSum = 0;
    let eySum = 0;
    let eWeight = 0;
    for (let i = 0; i < enemyCache.count; i++) {
        if (enemyCache.isOther[i]) continue;
        const w = enemyCache.isRanged[i] ? 2.0 : 1.0;
        exSum += enemyCache.x[i] * w;
        eySum += enemyCache.y[i] * w;
        eWeight += w;
    }
    let awayX = 0;
    let awayY = -1;
    if (eWeight > 0) {
        const ecx = exSum / eWeight;
        const ecy = eySum / eWeight;
        const dx = ax - ecx;
        const dy = ay - ecy;
        const dLen = math.sqrt(dx * dx + dy * dy);
        if (dLen > 1.0) {
            awayX = dx / dLen;
            awayY = dy / dLen;
        }
    } else {
        const dx = Core.getActiveArenaOriginX() - ax;
        const dy = Core.getActiveArenaOriginY() - ay;
        const dLen = math.sqrt(dx * dx + dy * dy);
        if (dLen > 1.0) {
            awayX = dx / dLen;
            awayY = dy / dLen;
        }
    }

    let gx = ax;
    let gy = ay;
    let gz = az;
    let bestOpen = -1;
    for (let k = 0; k < 9; k++) {
        const dist = WARD_PROBE_DIST[k];
        const cosA = WARD_PROBE_COS[k];
        const sinA = WARD_PROBE_SIN[k];
        const rx = awayX * cosA - awayY * sinA;
        const ry = awayX * sinA + awayY * cosA;
        const cx = Core.clampUnitArenaX(ax + rx * dist);
        const cy = Core.clampUnitArenaY(ay + ry * dist);
        if (!Nav.queryArenaCellWalkableAndZ(cx, cy, az, 72.0)) continue;
        const cz = Nav.getArenaCellZ(cx, cy);
        const openCnt = countWardOpenCardinals(cx, cy, cz, 72.0);
        if (openCnt > bestOpen) {
            bestOpen = openCnt;
            gx = cx;
            gy = cy;
            gz = cz;
            if (openCnt === 4) break;
        }
    }

    // Fallback when anchor itself sits over unwalkable terrain/cliff: probe wider ring & arena center by walkFlag:
    if (bestOpen < 0) {
        for (let k = 0; k < 8; k++) {
            const cosA = WARD_PROBE_COS[k];
            const sinA = WARD_PROBE_SIN[k];
            const rx = awayX * cosA - awayY * sinA;
            const ry = awayX * sinA + awayY * cosA;
            const cx = Core.clampUnitArenaX(ax + rx * 288.0);
            const cy = Core.clampUnitArenaY(ay + ry * 288.0);
            if (Nav.getArenaCellWalkFlag(cx, cy) === 0) continue;
            const cz = Nav.getArenaCellZ(cx, cy);
            const openCnt = countWardOpenCardinals(cx, cy, cz, 88.0);
            if (openCnt > bestOpen) {
                bestOpen = openCnt;
                gx = cx;
                gy = cy;
                gz = cz;
                if (openCnt === 4) break;
            }
        }
        if (bestOpen < 0) {
            const ox = Core.getActiveArenaOriginX();
            const oy = Core.getActiveArenaOriginY();
            if (Nav.getArenaCellWalkFlag(ox, oy) === 0) return false;
            gx = ox;
            gy = oy;
            gz = Nav.getArenaCellZ(ox, oy);
        }
    }

    if (!wardUnwalkable && (wx - gx) * (wx - gx) + (wy - gy) * (wy - gy) <= 95.0 * 95.0) return false;

    if (wKey > 0 && wKey <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        Core.unitNextMoveTime[wKey] = now + 0.25;
    }
    return Core.issueValidatedOrder(ward.entindex(), UnitOrder.MOVE_TO_POSITION, undefined, undefined, Core.getScratchOrderVec(gx, gy, gz));
}

/**
 * 11. Static `Shadow Shaman Serpent` / `Venomancer Plague` / `Witch Doctor Death` Wards: lowest-EHP focus in range!
 */
export function stepStaticAttackWardMicro(
    ward: CDOTA_BaseNPC,
    myTeam: DotaTeam,
    enemyCache: Core.TeamSpatialCache,
    now: number,
): boolean {
    if (ward.GetAttackCapability() === UnitAttackCapability.NO_ATTACK || enemyCache.count <= 0) return false;
    const myCache = Core.getTeamCache(myTeam);
    const wKey = ward.entindex() as number;
    if (wKey > 0 && wKey <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        if (now < (UnitStateSoA.manualOrderHoldUntil[wKey] ?? 0)) return false;
        KD.staticWardNextAt[wKey] = now + 0.2;
    }
    const wCi = wKey > 0 && wKey <= Core.MAX_ENTITY_TRAIT_SLOTS ? myCache.idxByEnt[wKey] : -1;
    if (wCi < 0) Round.actor(wKey);
    let wx: number;
    let wy: number;
    if (wCi >= 0) {
        wx = myCache.x[wCi];
        wy = myCache.y[wCi];
    } else {
        const wp = ward.GetAbsOrigin();
        wx = wp.x;
        wy = wp.y;
    }
    const atkR = math.max(300.0, ward.Script_GetAttackRange()) + ward.GetHullRadius();
    const allInEgg = Core.shouldAllInSupernovaEgg(myTeam);

    let bestTgt: CDOTA_BaseNPC | undefined;
    let bestScore = 1e15;

    for (let i = 0; i < enemyCache.count; i++) {
        const cand = enemyCache.ent[i];
        if (
            cand === undefined ||
            cand.IsNull() ||
            !cand.IsAlive() ||
            cand.IsAttackImmune() ||
            cand.IsUnselectable() ||
            !ward.CanEntityBeSeenByMyTeam(cand)
        ) {
            continue;
        }
        const maxR = atkR + enemyCache.hull[i];
        const offsetX = enemyCache.x[i] - wx;
        const offsetY = enemyCache.y[i] - wy;
        const dSq = offsetX * offsetX + offsetY * offsetY;
        if (dSq > maxR * maxR) continue;

        const def = Core.getTargetDefenseFlags(enemyCache, i);
        if ((def & (Core.TargetDefenseFlag.BORROWED_TIME | Core.TargetDefenseFlag.AEON_DISK | Core.TargetDefenseFlag.ETHEREAL_GHOST | Core.TargetDefenseFlag.WRAITH_GHOST | Core.TargetDefenseFlag.WINTERS_CURSE)) !== 0) {
            continue;
        }
        if ((def & Core.TargetDefenseFlag.SUPERNOVA_EGG) !== 0 && allInEgg) {
            bestTgt = cand;
            break;
        }
        const remHp = math.max(1.0, enemyCache.hp[i] - Core.getInFlightDamageOnEnt(enemyCache.entIdx[i], now));
        const armorMult = 1.0 + math.max(-0.5, enemyCache.armor[i] * 0.05);
        let ehpScore = remHp * armorMult;
        if (enemyCache.isMarked[i]) ehpScore *= 0.45;
        if ((def & Core.TargetDefenseFlag.ILLUSION) !== 0) ehpScore *= 4.0;
        if (ehpScore < bestScore) {
            bestScore = ehpScore;
            bestTgt = cand;
        }
    }

    if (bestTgt !== undefined && ward.GetAttackTarget() !== bestTgt) {
        return Core.issueDirectAttackTarget(ward, ward.entindex(), bestTgt, bestTgt.entindex());
    }
    return false;
}

/**
 * Idempotent `0.20s`-throttled bridge entry for `driveImmobileConstruct` (`unit_roster_bridge.ts`) so `IsOther()` static
 * attack wards (`Serpent`/`Plague`/`Death` Wards) use lowest-EHP + `SUPERNOVA_EGG` targeting without `10 Hz` order clobbering.
 */
export function tryStepStaticWardFromBridge(unit: CDOTA_BaseNPC, now: number): boolean {
    if (unit.IsNull() || !unit.IsAlive() || unit.IsOutOfGame() || unit.IsStunned() || unit.IsDisarmed()) {
        return false;
    }
    const wKey = unit.entindex() as number;
    if (wKey <= 0 || wKey > Core.MAX_ENTITY_TRAIT_SLOTS) return false;
    if (now < (UnitStateSoA.manualOrderHoldUntil[wKey] ?? 0)) return false;
    const nextAt = KD.staticWardNextAt[wKey] ?? 0;
    if (now < nextAt && nextAt - now <= 1.0) return false;
    KD.staticWardNextAt[wKey] = now + 0.2;
    const myTeam = unit.GetTeamNumber();
    return stepStaticAttackWardMicro(unit, myTeam, Core.getEnemyTeamCache(myTeam), now);
}

/**
 * Stepped once per `10 Hz` combat tick in `beginUnitAiCombatTick`:
 *   - Discovers newly spawned `IsOther()` wards & summons (`GOODGUYS` & `BADGUYS`) at `+0.35s` and `+0.75s` after cast (`0` steady-state scans!).
 *   - Drives tracked wards & mobile summons (`Pandas`, `Warlock Golem`, `Tempest Double`).
 */
export function stepTrackedWardsAndSummonsTick(
    goodCache: Core.TeamSpatialCache,
    badCache: Core.TeamSpatialCache,
    now: number,
): void {
    for (let p = 0; p < MAX_PENDING_SCANS; p++) {
        const due = KD.scanDueAt[p];
        if (due <= 0 || now < due) continue;
        const sTeam = KD.scanTeam[p];
        const sx = KD.scanX[p];
        const sy = KD.scanY[p];
        const sDur = KD.scanDur[p];
        if (KD.scanSecondPass[p] === 1) {
            KD.scanSecondPass[p] = 0;
            KD.scanDueAt[p] = now + 0.40; // `+0.75s` second pass catches `Primal Split` (`0.65s`) & `Rain of Chaos` (`0.50s`)!
        } else {
            KD.scanDueAt[p] = 0;
        }

        const found = FindUnitsInRadius(
            sTeam,
            Core.getScratchOrderVec(sx, sy, 128),
            undefined,
            1600.0,
            UnitTargetTeam.FRIENDLY,
            UnitTargetType.ALL,
            UnitTargetFlags.INVULNERABLE,
            FindOrder.ANY,
            false,
        );
        for (let i = 0; i < found.length; i++) {
            const u = found[i];
            if (u === undefined || u.IsNull() || !u.IsAlive()) continue;
            const eIdx = u.entindex() as number;
            if (hasUnitFlag(eIdx, UnitFlag.IS_COMMANDER | UnitFlag.OMG_PROXY)) continue;
            const kind = classifyWardOrSpecialSummon(u);
            if (kind !== WardSlotKind.NONE) {
                registerTrackedWardOrSummon(u, kind, sTeam, now + sDur);
            }
        }
    }

    // O(specialCount <= 16) instant adoption for Healing Wards before scan delay:
    for (let teamPass = 0; teamPass < 2; teamPass++) {
        const sc = teamPass === 0 ? goodCache : badCache;
        const st = teamPass === 0 ? DotaTeam.GOODGUYS : DotaTeam.BADGUYS;
        for (let s = 0; s < sc.specialCount; s++) {
            const ci = sc.specialCacheIdx[s];
            const su = sc.ent[ci];
            if (su === undefined || su.IsNull() || !su.IsAlive()) continue;
            const seIdx = sc.entIdx[ci];
            if (resolveCachedKitArchetype(su, seIdx) === UnitKitArchetype.HEALING_WARD) {
                registerTrackedWardOrSummon(su, WardSlotKind.HEALING_WARD, st, now + 26.0);
            }
        }
    }

    for (let w = 0; w < MAX_WARD_SLOTS; w++) {
        const kind = KD.wardKind[w];
        if (kind === WardSlotKind.NONE) continue;
        const u = KD.wardEnt[w];
        if (u === undefined || u.IsNull() || !u.IsAlive() || now > KD.wardExpireAt[w]) {
            KD.wardEnt[w] = undefined;
            KD.wardKind[w] = WardSlotKind.NONE;
            continue;
        }
        if (now < KD.wardNextActAt[w]) continue;
        KD.wardNextActAt[w] = now + 0.2;

        const team = KD.wardTeam[w];
        const myCache = team === DotaTeam.GOODGUYS ? goodCache : badCache;
        const enemyCache = team === DotaTeam.GOODGUYS ? badCache : goodCache;

        if (kind === WardSlotKind.HEALING_WARD) {
            stepHealingWardMicro(u, myCache, enemyCache, now);
        } else if (kind === WardSlotKind.STATIC_ATTACK_WARD) {
            stepStaticAttackWardMicro(u, team, enemyCache, now);
        } else if (kind === WardSlotKind.MOBILE_SUMMON) {
            const eIdx = u.entindex() as number;
            if (
                !hasUnitFlag(eIdx, UnitFlag.IS_COMMANDER | UnitFlag.IS_ENEMY_LEADER) &&
                Core.isUnitControllableForAi(u, now) &&
                KD.tacticalStepCb !== undefined
            ) {
                KD.tacticalStepCb(u, now);
            }
        }
    }
}

/**
 * 12. `Clockwerk Power Cogs` Breakout (`0` `FindUnitsInRadius` GC/FFI churn in `200v200`!):
 *   - Immediately exits when neither `enemyCache.hasAnyPowerCog` nor (`isClockwerk && myCache.hasAnyPowerCog`) is set.
 *   - Scans `enemyCache` (`+ myCache` ONLY for Clockwerk himself) in pure zero-GC Lua (`0` attacking friendly Cogs!).
 */
export function tryEscapePowerCogsTrap(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    myCache: Core.TeamSpatialCache,
    enemyCache: Core.TeamSpatialCache,
    myCacheIdx: number,
    ux: number,
    uy: number,
    nearestDistSq: number,
    now: number,
): boolean {
    const isClockwerk = resolveCachedKitArchetype(unit, uKey) === UnitKitArchetype.CLOCKWERK;
    if (!enemyCache.hasAnyPowerCog && !(isClockwerk && myCache.hasAnyPowerCog)) {
        KD.unitStuckTicks[uKey] = 0;
        return false;
    }
    if (myCacheIdx >= 0 && (myCache.isRanged[myCacheIdx] || unit.HasFlyMovementCapability())) return false;

    const atkLim = (myCacheIdx >= 0 ? myCache.atkRange[myCacheIdx] + myCache.hull[myCacheIdx] : 165.0) + 28.0;
    if (nearestDistSq <= atkLim * atkLim) {
        KD.unitStuckTicks[uKey] = 0;
        return false;
    }

    const pushedByCog = unit.HasModifier("modifier_rattletrap_cog_push");
    const spd = myCacheIdx >= 0 ? myCache.actualSpeed[myCacheIdx] : 100;
    if (!pushedByCog) {
        if (unit.IsMoving() && spd < 32.0) {
            KD.unitStuckTicks[uKey] = (KD.unitStuckTicks[uKey] ?? 0) + 1;
        } else {
            KD.unitStuckTicks[uKey] = 0;
            return false;
        }
        if (KD.unitStuckTicks[uKey] < 3) return false;
    }

    if (now < (KD.cogsCheckNextAt[uKey] ?? 0)) return false;
    KD.cogsCheckNextAt[uKey] = now + 0.45;

    let bestCog: CDOTA_BaseNPC | undefined;
    let bestCogDistSq = 235.0 * 235.0;

    for (let pass = 0; pass < (isClockwerk ? 2 : 1); pass++) {
        const src = pass === 0 ? enemyCache : myCache;
        if (!src.hasAnyPowerCog) continue;
        for (let i = 0; i < src.count; i++) {
            if (!src.isOther[i]) continue;
            const dSq = (src.x[i] - ux) * (src.x[i] - ux) + (src.y[i] - uy) * (src.y[i] - uy);
            if (dSq > bestCogDistSq) continue;
            const c = src.ent[i];
            const cKey = src.entIdx[i];
            if (
                c !== undefined &&
                !c.IsNull() &&
                c.IsAlive() &&
                !c.IsAttackImmune() &&
                !c.IsUnselectable() &&
                resolveCachedKitArchetype(c, cKey) === UnitKitArchetype.RATTLETRAP_COG
            ) {
                bestCogDistSq = dSq;
                bestCog = c;
            }
        }
    }

    if (bestCog !== undefined) {
        KD.unitStuckTicks[uKey] = 0;
        return Core.issueDirectAttackTarget(unit, uEntIdx, bestCog, bestCog.entindex());
    }
    return false;
}

export const tryPowerCogsBreakout = tryEscapePowerCogsTrap;

function isEnemyInLockedZoneForSmash(cand: CDOTA_BaseNPC | undefined): boolean {
    if (cand === undefined || cand.IsNull()) return false;
    return (
        cand.HasModifier("modifier_faceless_void_chronosphere_freeze") ||
        cand.HasModifier("mod_ot_u_chrono_freeze") ||
        cand.HasModifier("modifier_enigma_black_hole_pull") ||
        cand.HasModifier("modifier_legion_commander_duel") ||
        cand.HasModifier("mod_ot_u_creature_duel")
    );
}

function commitKitAbilityCast(
    uKey: number,
    myTeam: DotaTeam,
    isPriorityCaster: boolean,
    ab: CDOTABaseAbility,
    now: number,
): void {
    Nav.consumeSpellBudget(myTeam, isPriorityCaster);
    if (uKey >= 0 && uKey <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        const cp = math.max(0.0, ab.GetCastPoint());
        if (cp > 0.0) {
            UnitStateSoA.castPhaseUntil[uKey] = now + cp + 0.08;
            Core.unitNextMoveTime[uKey] = now + math.max(0.22, cp + 0.12);
        }
    }
}

function isRubickStealableSpell(ab: CDOTABaseAbility | undefined, abName: string): boolean {
    if (ab === undefined || ab.IsNull() || ab.IsPassive() || ab.IsHidden() || ab.GetLevel() <= 0 || ab.IsItem()) return false;
    if (
        abName === "" ||
        Hints.AI_BLACKLIST_NAMES[abName] === true ||
        Hints.STOCK_PAIRED_SUB_ABILITIES[abName] === true ||
        Hints.STOCK_AUTOCAST_ORBS[abName] !== undefined ||
        abName.indexOf("ot_u_") === 0 ||
        abName.indexOf("special_bonus_") === 0
    ) {
        return false;
    }
    const ext = ab as CDOTABaseAbility & { IsStealable?: () => boolean };
    return typeof ext.IsStealable !== "function" || ext.IsStealable();
}

function findElderTitanSpirit(
    unit: CDOTA_BaseNPC,
    myTeam: DotaTeam,
    ux: number,
    uy: number,
    uz: number,
): CDOTA_BaseNPC | undefined {
    const friends = FindUnitsInRadius(
        myTeam,
        Core.getScratchOrderVec(ux, uy, uz),
        undefined,
        2800.0,
        UnitTargetTeam.FRIENDLY,
        UnitTargetType.ALL,
        UnitTargetFlags.INVULNERABLE | UnitTargetFlags.OUT_OF_WORLD,
        FindOrder.ANY,
        false,
    );
    const unitOwner = unit.GetOwner();
    let fallback: CDOTA_BaseNPC | undefined;
    for (let i = 0; i < friends.length; i++) {
        const f = friends[i];
        if (f === undefined || f.IsNull() || !f.IsAlive()) continue;
        if (f.GetUnitName() !== "npc_dota_elder_titan_ancestral_spirit") continue;
        if (f.HasModifier("modifier_elder_titan_ancestral_spirit_hidden")) continue;
        const fOwner = f.GetOwner();
        if (fOwner === unit) return f;
        if (fallback === undefined && ((unitOwner !== undefined && fOwner === unitOwner) || fOwner === undefined)) {
            fallback = f;
        }
    }
    return fallback;
}

function countUnsleptLiveEnemiesNearPoint(
    enemyCache: Core.TeamSpatialCache,
    px: number,
    py: number,
    radius: number,
): number {
    const rSq = radius * radius;
    let cnt = 0;
    for (let i = 0; i < enemyCache.count; i++) {
        if (enemyCache.isOther[i]) continue;
        const dx = enemyCache.x[i] - px;
        const dy = enemyCache.y[i] - py;
        if (dx * dx + dy * dy > rSq) continue;
        const cand = enemyCache.ent[i];
        if (cand === undefined || cand.IsNull() || !cand.IsAlive()) continue;
        if (cand.HasModifier("modifier_elder_titan_echo_stomp")) continue;
        cnt += 1;
    }
    return cnt;
}

function tryStepOverhaulElderTitanCombo(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    myTeam: DotaTeam,
    enemyCache: Core.TeamSpatialCache,
    ux: number,
    uy: number,
    uz: number,
    isPriorityCaster: boolean,
    now: number,
): boolean {
    const otSpirit = unit.FindAbilityByName("ot_elder_titan_ancestral_spirit");
    const otStomp = unit.FindAbilityByName("ot_elder_titan_echo_stomp");
    const spiritReady =
        otSpirit !== undefined &&
        !otSpirit.IsNull() &&
        otSpirit.GetLevel() > 0 &&
        otSpirit.IsCooldownReady() &&
        otSpirit.IsFullyCastable() &&
        otSpirit.IsOwnersManaEnough();
    const stompReady =
        otStomp !== undefined &&
        !otStomp.IsNull() &&
        otStomp.GetLevel() > 0 &&
        otStomp.IsCooldownReady() &&
        otStomp.IsFullyCastable() &&
        otStomp.IsOwnersManaEnough();

    if (
        spiritReady &&
        (stompReady || (otStomp !== undefined && !otStomp.IsNull() && otStomp.GetCooldownTimeRemaining() <= 1.2))
    ) {
        const castR = 1150.0 + unit.GetCastRangeBonus();
        const cRes = Core.solveBestCircleAoE(
            ux,
            uy,
            uz,
            enemyCache,
            320.0,
            castR,
            false,
            0.35,
            now,
            undefined,
            0,
            undefined,
            0.15,
            false,
        );
        if (cRes.found && cRes.hits >= 1) {
            if (
                Core.issueValidatedOrder(
                    uEntIdx,
                    UnitOrder.CAST_POSITION,
                    undefined,
                    otSpirit!.entindex(),
                    Core.getScratchOrderVec(cRes.x, cRes.y, cRes.z),
                )
            ) {
                KD.etOtSpiritX[uKey] = cRes.x;
                KD.etOtSpiritY[uKey] = cRes.y;
                KD.etOtSpiritUntil[uKey] = now + 2.5;
                commitKitAbilityCast(uKey, myTeam, isPriorityCaster, otSpirit!, now);
                return true;
            }
        }
    }

    if (stompReady) {
        const nearSelf = countUnsleptLiveEnemiesNearPoint(enemyCache, ux, uy, 475.0);
        const spActive = now < (KD.etOtSpiritUntil[uKey] ?? 0);
        const nearSpirit = spActive
            ? countUnsleptLiveEnemiesNearPoint(enemyCache, KD.etOtSpiritX[uKey], KD.etOtSpiritY[uKey], 475.0)
            : 0;
        if (nearSelf >= 1 || nearSpirit >= 1) {
            if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, otStomp!.entindex())) {
                commitKitAbilityCast(uKey, myTeam, isPriorityCaster, otStomp!, now);
                return true;
            }
        }
    }
    return false;
}

function tryStepOverhaulEarthSpiritGrip(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    myTeam: DotaTeam,
    enemyCache: Core.TeamSpatialCache,
    ux: number,
    uy: number,
    uz: number,
    casterHpPct: number,
    isPriorityCaster: boolean,
    now: number,
): boolean {
    if (casterHpPct < 0.45) return false;
    const otGripAb = unit.FindAbilityByName("ot_earth_spirit_geomagnetic_grip");
    if (
        otGripAb === undefined ||
        otGripAb.IsNull() ||
        otGripAb.GetLevel() <= 0 ||
        !otGripAb.IsCooldownReady() ||
        !otGripAb.IsFullyCastable() ||
        !otGripAb.IsOwnersManaEnough()
    ) {
        return false;
    }
    const baseR = otGripAb.GetCastRange(Core.ZERO_VEC, undefined);
    const effR = (baseR > 150.0 ? baseR : 1100.0) + math.max(0, unit.GetCastRangeBonus());
    const lineRes = Core.solveBestLineAoE(
        ux,
        uy,
        uz,
        enemyCache,
        120.0,
        effR,
        effR,
        false,
        1200.0,
        0.1,
        now,
        undefined,
        0,
        0.1,
        false,
    );
    if (!lineRes.found || lineRes.hits < 1) return false;
    if (
        Core.issueValidatedOrder(
            uEntIdx,
            UnitOrder.CAST_POSITION,
            undefined,
            otGripAb.entindex(),
            Core.getScratchOrderVec(lineRes.aimX, lineRes.aimY, lineRes.aimZ),
        )
    ) {
        commitKitAbilityCast(uKey, myTeam, isPriorityCaster, otGripAb, now);
        return true;
    }
    return false;
}

function stepElderTitanDriver(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    myTeam: DotaTeam,
    enemyCache: Core.TeamSpatialCache,
    ux: number,
    uy: number,
    uz: number,
    isPriorityCaster: boolean,
    now: number,
): boolean {
    if (
        tryStepOverhaulElderTitanCombo(
            unit,
            uEntIdx,
            uKey,
            myTeam,
            enemyCache,
            ux,
            uy,
            uz,
            isPriorityCaster,
            now,
        )
    ) {
        return true;
    }
    const retSpirit = unit.FindAbilityByName("elder_titan_return_spirit");
    if (retSpirit === undefined || retSpirit.IsNull() || retSpirit.IsHidden()) {
        return false;
    }

    const spirit = findElderTitanSpirit(unit, myTeam, ux, uy, uz);
    let sx = ux;
    let sy = uy;
    let hasSpirit = false;
    if (spirit !== undefined) {
        const sp = spirit.GetAbsOrigin();
        sx = sp.x;
        sy = sp.y;
        hasSpirit = true;
    }

    const nearSelf = countUnsleptLiveEnemiesNearPoint(enemyCache, ux, uy, 475.0);
    const nearSpirit = hasSpirit ? countUnsleptLiveEnemiesNearPoint(enemyCache, sx, sy, 475.0) : 0;

    if (nearSelf >= 1 || nearSpirit >= 1) {
        const stomp = unit.FindAbilityByName("elder_titan_echo_stomp");
        if (stomp !== undefined && !stomp.IsNull() && stomp.GetLevel() > 0 && stomp.IsCooldownReady() && stomp.IsFullyCastable()) {
            if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, stomp.entindex())) {
                commitKitAbilityCast(uKey, myTeam, isPriorityCaster, stomp, now);
                return true;
            }
        }
    }
    return false;
}

function computeKitCapabilityMask(unit: CDOTA_BaseNPC, uKey: number): number {
    const kitArch = resolveCachedKitArchetype(unit, uKey);
    let mask = 0;
    if (kitArch === UnitKitArchetype.HEALING_WARD) mask |= KitCapBit.HEALING_WARD;
    else if (kitArch === UnitKitArchetype.STATIC_ATTACK_WARD) mask |= KitCapBit.STATIC_ATTACK_WARD;
    else if (kitArch === UnitKitArchetype.BREW_STORM) mask |= KitCapBit.BREW_STORM;
    else if (kitArch === UnitKitArchetype.BREW_EARTH) mask |= KitCapBit.BREW_EARTH;
    if (unit.HasAbility("ot_morphling_morph_agi")) {
        mask |= KitCapBit.MORPHLING;
    }
    if (unit.HasAbility("earth_spirit_stone_caller") || unit.HasAbility("ot_earth_spirit_geomagnetic_grip")) {
        mask |= KitCapBit.EARTH_SPIRIT;
    }
    if (unit.HasAbility("rubick_spell_steal") || unit.HasAbility("ot_rubick_spell_steal")) {
        mask |= KitCapBit.RUBICK;
    }
    if (
        unit.HasAbility("elder_titan_echo_stomp") ||
        unit.HasAbility("elder_titan_ancestral_spirit") ||
        unit.HasAbility("ot_elder_titan_echo_stomp") ||
        unit.HasAbility("ot_elder_titan_ancestral_spirit") ||
        unit.HasAbility("phoenix_sun_ray") ||
        unit.HasAbility("ot_phoenix_sun_ray")
    ) {
        mask |= KitCapBit.ELDER_TITAN_OR_PHOENIX;
    }
    if (
        unit.HasAbility("ember_spirit_searing_chains") ||
        unit.HasAbility("storm_spirit_ball_lightning") ||
        unit.HasAbility("ot_storm_spirit_ball_lightning") ||
        unit.HasAbility("void_spirit_dissimilate") ||
        unit.HasAbility("winter_wyvern_arctic_burn")
    ) {
        mask |= KitCapBit.SPIRITS_OR_WYVERN;
    }
    if (unit.HasAbility("pangolier_gyroshell")) {
        mask |= KitCapBit.PANGOLIER;
    }
    if (uKey > 0 && uKey <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        KD.kitCapabilityMask[uKey] = mask;
    }
    return mask;
}

function resolveUnitKitCapabilityMask(unit: CDOTA_BaseNPC, uKey: number, now: number): number {
    if (uKey > 0 && uKey <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        const ref = KD.unitArchetypeRef[uKey];
        if (ref !== unit) {
            if (ref !== undefined) resetKitDriverUnitSlot(uKey);
            return computeKitCapabilityMask(unit, uKey);
        }
        const repAt = KD.rubickReprobeAt[uKey] ?? 0;
        if (repAt > 0 && now >= repAt) {
            KD.rubickReprobeAt[uKey] = 0;
            return computeKitCapabilityMask(unit, uKey);
        }
        const cached = KD.kitCapabilityMask[uKey] ?? -1;
        if (cached >= 0) {
            return cached;
        }
    }
    return computeKitCapabilityMask(unit, uKey);
}

function tryStepOtMorphlingDriver(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    myTeam: DotaTeam,
    enemyCache: Core.TeamSpatialCache,
    casterHpPct: number,
    nearestCi: number,
    nearestDistSq: number,
    isPriorityCaster: boolean,
    now: number,
): boolean {
    const otMorph = unit.FindAbilityByName("ot_morphling_morph_agi");
    if (otMorph === undefined || otMorph.IsNull() || otMorph.GetLevel() <= 0) return false;
    KD.morphCheckNextAt[uKey] = now + 0.35;
    if (!otMorph.IsCooldownReady() || !otMorph.IsFullyCastable()) {
        return false;
    }
    if (unit.IsRooted() || Core.hasHighValueWeakDispellableDebuff(unit)) {
        if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, otMorph.entindex())) {
            commitKitAbilityCast(uKey, myTeam, isPriorityCaster, otMorph, now);
            return true;
        }
        return false;
    }
    if (nearestCi < 0 || unit.HasModifier("modifier_ot_oh_morph_syntropy_active")) {
        return false;
    }
    const incBurst = Core.getIncomingSpellAndProjBurstOnEnt(uKey, now);
    if (casterHpPct < 0.72 || nearestDistSq <= 450 * 450 || incBurst > 0) {
        if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, otMorph.entindex())) {
            commitKitAbilityCast(uKey, myTeam, isPriorityCaster, otMorph, now);
            return true;
        }
    }
    return false;
}

function tryStepOtStormDriver(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    myTeam: DotaTeam,
    enemyCache: Core.TeamSpatialCache,
    ux: number,
    uy: number,
    uz: number,
    casterHpPct: number,
    curMana: number,
    nearestCi: number,
    nearestDistSq: number,
    isPriorityCaster: boolean,
    now: number,
): boolean {
    const otBall = unit.FindAbilityByName("ot_storm_spirit_ball_lightning");
    if (
        otBall === undefined ||
        otBall.IsNull() ||
        otBall.GetLevel() <= 0 ||
        !otBall.IsCooldownReady() ||
        !otBall.IsFullyCastable() ||
        unit.IsRooted() ||
        nearestCi < 0
    ) {
        return false;
    }
    const fixedMc = Core.getEffManaCost(otBall);
    if (curMana < fixedMc) return false;
    if (casterHpPct < 0.35 && nearestDistSq <= 550 * 550) {
        const dx = ux - enemyCache.x[nearestCi];
        const dy = uy - enemyCache.y[nearestCi];
        const dLen = math.max(1.0, math.sqrt(dx * dx + dy * dy));
        const zx = Core.clampUnitArenaX(ux + (dx / dLen) * 520.0);
        const zy = Core.clampUnitArenaY(uy + (dy / dLen) * 520.0);
        const offsetX = zx - ux;
        const offsetY = zy - uy;
        if (offsetX * offsetX + offsetY * offsetY >= 140 * 140 && Nav.queryArenaCellWalkableAndZ(zx, zy, uz, 64.0)) {
            if (
                Core.issueValidatedOrder(
                    uEntIdx,
                    UnitOrder.CAST_POSITION,
                    undefined,
                    otBall.entindex(),
                    Core.getScratchOrderVec(zx, zy, Nav.getArenaCellZ(zx, zy)),
                )
            ) {
                commitKitAbilityCast(uKey, myTeam, isPriorityCaster, otBall, now);
                return true;
            }
        }
    }
    return false;
}

function tryStepVoidSpiritDissimilateSteer(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    enemyCache: Core.TeamSpatialCache,
    ux: number,
    uy: number,
    uz: number,
    casterHpPct: number,
    now: number,
): boolean {
    if (!unit.HasModifier("modifier_void_spirit_dissimilate_phase")) return false;
    if (now < (KD.dissimilateSteerNextAt[uKey] ?? 0)) return true;
    KD.dissimilateSteerNextAt[uKey] = now + 0.18;

    const wantRetreat = casterHpPct < 0.38;
    const skipDef =
        Core.TargetDefenseFlag.BORROWED_TIME |
        Core.TargetDefenseFlag.WINTERS_CURSE |
        Core.TargetDefenseFlag.WRAITH_GHOST |
        Core.TargetDefenseFlag.AEON_DISK;
    let bestScore = -1e9;
    let bestX = ux;
    let bestY = uy;
    for (let k = 0; k < 7; k++) {
        let px = ux;
        let py = uy;
        if (k > 0) {
            const ang = (k - 1) * (math.pi / 3.0);
            px = Core.clampUnitArenaX(ux + math.cos(ang) * 520.0);
            py = Core.clampUnitArenaY(uy + math.sin(ang) * 520.0);
            if (!Nav.queryArenaCellWalkableAndZ(px, py, uz, 72.0)) continue;
        }
        let score: number;
        if (wantRetreat) {
            const nearCnt = Core.countCachedUnitsNearPoint(enemyCache, px, py, 380.0);
            let minDSq = 1e12;
            for (let i = 0; i < enemyCache.count; i++) {
                if (enemyCache.isOther[i]) continue;
                const offsetX = enemyCache.x[i] - px;
                const offsetY = enemyCache.y[i] - py;
                const dSq = offsetX * offsetX + offsetY * offsetY;
                if (dSq < minDSq) minDSq = dSq;
            }
            score = (nearCnt === 0 ? 2000.0 : -nearCnt * 450.0) + math.sqrt(minDSq);
        } else {
            score = 0.0;
            let minDSq = 1e12;
            for (let i = 0; i < enemyCache.count; i++) {
                if (enemyCache.isOther[i]) continue;
                const offsetX = enemyCache.x[i] - px;
                const offsetY = enemyCache.y[i] - py;
                const dSq = offsetX * offsetX + offsetY * offsetY;
                if (dSq < minDSq) minDSq = dSq;
                if (dSq <= 275.0 * 275.0) {
                    const def = Core.getTargetDefenseFlags(enemyCache, i);
                    if ((def & skipDef) !== 0) continue;
                    const e = enemyCache.ent[i];
                    const eIdx = enemyCache.entIdx[i];
                    score +=
                        1.0 +
                        (e !== undefined && isHeroTargetEligible(e, eIdx) ? 0.35 : 0.0) +
                        (enemyCache.hpPct[i] < 0.40 ? 0.25 : 0.0);
                }
            }
            score -= math.sqrt(minDSq) * 0.0005;
        }
        if (score > bestScore) {
            bestScore = score;
            bestX = px;
            bestY = py;
        }
    }
    Core.issueValidatedOrder(
        uEntIdx,
        UnitOrder.MOVE_TO_POSITION,
        undefined,
        undefined,
        Core.getScratchOrderVec(bestX, bestY, Nav.getArenaCellZ(bestX, bestY)),
    );
    return true;
}

function stepPangolierGyroshellSteer(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    enemyCache: Core.TeamSpatialCache,
    ux: number,
    uy: number,
    nearestCi: number,
    now: number,
): boolean {
    if (!unit.HasModifier("modifier_pangolier_gyroshell") || now < (KD.pangoSteerNextAt[uKey] ?? 0)) {
        return false;
    }
    let bestCi = -1;
    let bestDSq = 1e15;
    let fallbackCi = -1;
    let fallbackDSq = 1e15;
    for (let i = 0; i < enemyCache.count; i++) {
        if (enemyCache.isOther[i]) continue;
        const dx = enemyCache.x[i] - ux;
        const dy = enemyCache.y[i] - uy;
        const dSq = dx * dx + dy * dy;
        if (!enemyCache.isStunned[i] && enemyCache.disableRem[i] <= 0.2) {
            if (dSq < bestDSq) {
                bestDSq = dSq;
                bestCi = i;
            }
        }
        if (dSq < fallbackDSq) {
            fallbackDSq = dSq;
            fallbackCi = i;
        }
    }
    const targetCi = bestCi >= 0 ? bestCi : (fallbackCi >= 0 ? fallbackCi : nearestCi);
    if (targetCi < 0) return false;

    KD.pangoSteerNextAt[uKey] = now + 0.38;
    const tx = enemyCache.x[targetCi];
    const ty = enemyCache.y[targetCi];
    const tz = enemyCache.z[targetCi];
    if (Core.issueValidatedOrder(uEntIdx, UnitOrder.MOVE_TO_POSITION, undefined, undefined, Core.getScratchOrderVec(tx, ty, tz))) {
        Core.unitNextMoveTime[uKey] = now + 0.35;
        return true;
    }
    return false;
}

function tryStepRubickDriver(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    myTeam: DotaTeam,
    enemyCache: Core.TeamSpatialCache,
    ux: number,
    uy: number,
    uz: number,
    isPriorityCaster: boolean,
    canTarget: TacticalEvalContext["canTarget"],
    now: number,
): boolean {
    const otStealAb = unit.FindAbilityByName("ot_rubick_spell_steal");
    if (otStealAb !== undefined && !otStealAb.IsNull()) {
        if (
            otStealAb.GetLevel() <= 0 ||
            !otStealAb.IsCooldownReady() ||
            !otStealAb.IsFullyCastable() ||
            !otStealAb.IsOwnersManaEnough()
        ) {
            KD.rubickStealNextAt[uKey] = now + 2.0;
            return false;
        }
        KD.rubickStealNextAt[uKey] = now + 0.8;
        const beh = getSafeBehaviorBits(otStealAb);
        const rawAoe = otStealAb.GetAOERadius();
        const aoeRad = rawAoe > 0 ? rawAoe : 380.0;
        const baseR = otStealAb.GetCastRange(Core.ZERO_VEC, undefined);
        const maxR = (baseR > 100.0 ? baseR : 1350.0) + math.max(0.0, unit.GetCastRangeBonus());
        const uHull = unit.GetHullRadius();

        if ((beh & AbilityBehavior.UNIT_TARGET) !== 0) {
            let bestEnemy: CDOTA_BaseNPC | undefined;
            let bestScore = -1.0;
            for (let i = 0; i < enemyCache.count; i++) {
                if (enemyCache.isOther[i]) continue;
                const cand = enemyCache.ent[i];
                const eIdx = enemyCache.entIdx[i];
                if (cand === undefined || !canTarget(unit, otStealAb, "ot_rubick_spell_steal", cand)) continue;
                const reach = maxR + uHull + enemyCache.hull[i];
                const offsetX = enemyCache.x[i] - ux;
                const offsetY = enemyCache.y[i] - uy;
                if (offsetX * offsetX + offsetY * offsetY > reach * reach) continue;
                const def = Core.getTargetDefenseFlags(enemyCache, i);
                if (
                    (def &
                        (Core.TargetDefenseFlag.MAGIC_IMMUNE |
                            Core.TargetDefenseFlag.COUNTERSPELL |
                            Core.TargetDefenseFlag.WINTERS_CURSE |
                            Core.TargetDefenseFlag.BORROWED_TIME |
                            Core.TargetDefenseFlag.LINKENS |
                            Core.TargetDefenseFlag.LOTUS |
                            Core.TargetDefenseFlag.MIRROR_SHIELD)) !==
                    0
                ) {
                    continue;
                }
                const nearOthers = Core.countCachedUnitsNearPoint(enemyCache, enemyCache.x[i], enemyCache.y[i], aoeRad, eIdx);
                let s = 1.0 + nearOthers * 0.35 + (isHeroTargetEligible(cand, eIdx) ? 0.8 : 0.0) + (enemyCache.isMarked[i] ? 0.3 : 0.0);
                const abCnt = math.min(16, cand.GetAbilityCount());
                for (let k = 0; k < abCnt; k++) {
                    const eAb = cand.GetAbilityByIndex(k);
                    if (
                        eAb !== undefined &&
                        !eAb.IsNull() &&
                        eAb.GetLevel() > 0 &&
                        !eAb.IsPassive() &&
                        !eAb.IsHidden() &&
                        eAb.GetAbilityType() === AbilityTypes.ULTIMATE
                    ) {
                        s += 0.35;
                        break;
                    }
                }
                if (s > bestScore) {
                    bestScore = s;
                    bestEnemy = cand;
                }
            }
            if (bestEnemy !== undefined) {
                if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_TARGET, bestEnemy.entindex(), otStealAb.entindex())) {
                    commitKitAbilityCast(uKey, myTeam, isPriorityCaster, otStealAb, now);
                    return true;
                }
            } else if (
                (beh & AbilityBehavior.POINT) === 0 &&
                Core.countCachedUnitsNearPoint(enemyCache, ux, uy, aoeRad + 350.0) >= 1 &&
                canTarget(unit, otStealAb, "ot_rubick_spell_steal", unit) &&
                Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_TARGET, uEntIdx, otStealAb.entindex())
            ) {
                commitKitAbilityCast(uKey, myTeam, isPriorityCaster, otStealAb, now);
                return true;
            }
        }
        if ((beh & AbilityBehavior.POINT) !== 0) {
            const cRes = Core.solveBestCircleAoE(ux, uy, uz, enemyCache, aoeRad, maxR, false, 0.2, now, undefined, 0, undefined, 0.15, false);
            if (
                cRes.found &&
                cRes.hits >= 1 &&
                Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_POSITION, undefined, otStealAb.entindex(), Core.getScratchOrderVec(cRes.x, cRes.y, cRes.z))
            ) {
                commitKitAbilityCast(uKey, myTeam, isPriorityCaster, otStealAb, now);
                return true;
            }
        }
        if ((beh & AbilityBehavior.NO_TARGET) !== 0 && Core.countCachedUnitsNearPoint(enemyCache, ux, uy, aoeRad + 350.0) >= 1) {
            if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, otStealAb.entindex())) {
                commitKitAbilityCast(uKey, myTeam, isPriorityCaster, otStealAb, now);
                return true;
            }
        }
        return false;
    }

    const stealAb = unit.FindAbilityByName("rubick_spell_steal");
    if (stealAb !== undefined && !stealAb.IsNull() && stealAb.GetLevel() > 0 && stealAb.IsCooldownReady() && stealAb.IsFullyCastable()) {
        KD.rubickStealNextAt[uKey] = now + 0.8;
        const hasScepter = unit.HasScepter() || unit.HasModifier("modifier_item_ultimate_scepter_consumed");
        const maxStolenSlots = hasScepter ? 2 : 1;
        let stolenCount = 0;
        let curStolenWeight = 0;
        const myAbCnt = math.min(16, unit.GetAbilityCount());
        for (let k = 0; k < myAbCnt; k++) {
            const slotAb = unit.GetAbilityByIndex(k);
            if (
                slotAb === undefined ||
                slotAb.IsNull() ||
                slotAb.IsHidden() ||
                (slotAb as CDOTABaseAbility & { IsStolen?: () => boolean }).IsStolen?.() !== true
            ) {
                continue;
            }
            stolenCount += 1;
            if (slotAb.IsCooldownReady()) {
                const s0Name = slotAb.GetAbilityName();
                if (isRubickStealableSpell(slotAb, s0Name)) {
                    const sIdx = AI_CAST_SPEC_INDEX_BY_NAME[s0Name];
                    const w = sIdx !== undefined ? AI_CAST_SPECS[sIdx].weight : 1.5;
                    if (curStolenWeight === 0 || w < curStolenWeight) {
                        curStolenWeight = w;
                    }
                }
            }
        }
        if (stolenCount < maxStolenSlots) {
            curStolenWeight = 0;
        }
        const maxR = 1000.0 + unit.GetCastRangeBonus() + unit.GetHullRadius();
        let bestEnemy: CDOTA_BaseNPC | undefined;
        let bestEnemyIdx = -1;
        let bestWeight = curStolenWeight + 0.14;
        for (let i = 0; i < enemyCache.count; i++) {
            if (enemyCache.isOther[i]) continue;
            const cand = enemyCache.ent[i];
            const eIdx = enemyCache.entIdx[i];
            if (eIdx <= 0 || eIdx > Core.MAX_ENTITY_TRAIT_SLOTS || now < (KD.rubickStealTargetNextAt[eIdx] ?? 0)) continue;
            if (cand === undefined || !cand.IsHero() || !isHeroTargetEligible(cand, eIdx) || !canTarget(unit, stealAb, "rubick_spell_steal", cand)) continue;
            const offsetX = enemyCache.x[i] - ux;
            const offsetY = enemyCache.y[i] - uy;
            const offsetLimit = maxR + enemyCache.hull[i];
            if (offsetX * offsetX + offsetY * offsetY > offsetLimit * offsetLimit) continue;
            const def = Core.getTargetDefenseFlags(enemyCache, i);
            if ((def & (Core.TargetDefenseFlag.LINKENS | Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD | Core.TargetDefenseFlag.COUNTERSPELL)) !== 0) {
                continue;
            }

            const abCnt = math.min(16, cand.GetAbilityCount());
            for (let s = 0; s < abCnt; s++) {
                const eAb = cand.GetAbilityByIndex(s);
                if (eAb === undefined || eAb.IsNull()) continue;
                const eName = eAb.GetAbilityName();
                if (!isRubickStealableSpell(eAb, eName) || unit.FindAbilityByName(eName) !== undefined) continue;
                if (eAb.GetCooldownTimeRemaining() <= 0) continue;
                const gIdx = AI_CAST_SPEC_INDEX_BY_NAME[eName];
                if (gIdx !== undefined) {
                    const sp = AI_CAST_SPECS[gIdx];
                    if (sp.tier <= AiCastTier.AOE_BUFF && sp.weight > bestWeight) {
                        bestWeight = sp.weight;
                        bestEnemy = cand;
                        bestEnemyIdx = eIdx;
                    }
                }
            }
        }
        if (bestEnemy !== undefined && bestEnemyIdx > 0) {
            KD.rubickStealTargetNextAt[bestEnemyIdx] = now + 4.0;
            if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_TARGET, bestEnemy.entindex(), stealAb.entindex())) {
                KD.kitCapabilityMask[uKey] = -1;
                KD.rubickReprobeAt[uKey] = now + 0.85;
                commitKitAbilityCast(uKey, myTeam, isPriorityCaster, stealAb, now);
                return true;
            }
        }
    } else {
        KD.rubickStealNextAt[uKey] = now + 2.0;
    }
    return false;
}

/**
 * Stateful Pre-Candidate Kit Drivers (`#1..#14`):
 *   - Gated by 12-bit `KD.kitCapabilityMask[uKey]` (`0` `FindAbilityByName`/`HasModifier` FFI for generic units).
 *   - Runs for the Commander (`CM*`), Enemy Heroes/Bosses (`CM*`/`EB*`), and Summons/Wards (`Healing Ward`, `Pandas`, `Golem`, `Tempest Double`).
 *   - Returns `true` if a decisive kit order consumed the unit's action this tick.
 */
export function stepHeroAndSummonKitPrepass(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    myTeam: DotaTeam,
    myCache: Core.TeamSpatialCache,
    enemyCache: Core.TeamSpatialCache,
    myCacheIdx: number,
    ux: number,
    uy: number,
    uz: number,
    casterHpPct: number,
    curMana: number,
    manaRatio: number,
    nearestDistSq: number,
    nearestCi: number,
    isPriorityCaster: boolean,
    canTarget: TacticalEvalContext["canTarget"],
    now: number,
): boolean {
    const capMask = resolveUnitKitCapabilityMask(unit, uKey, now);
    if (capMask === 0) return false;

    // --- #10 & #11: Direct Ward / Summon Dispatch if invoked directly ---
    if ((capMask & KitCapBit.HEALING_WARD) !== 0) {
        return stepHealingWardMicro(unit, myCache, enemyCache, now);
    }
    if ((capMask & KitCapBit.STATIC_ATTACK_WARD) !== 0) {
        return stepStaticAttackWardMicro(unit, myTeam, enemyCache, now);
    }

    // --- #13: Brewmaster Primal Split Pandas (`Storm` / `Earth` / `Void`) ---
    if ((capMask & KitCapBit.BREW_STORM) !== 0 && !unit.IsSilenced()) {
        const dispelAb = unit.FindAbilityByName("brewmaster_storm_dispel_magic");
        if (dispelAb !== undefined && dispelAb.IsCooldownReady() && dispelAb.IsFullyCastable()) {
            if (myCache.dispelNeedIdx >= 0) {
                const ai = myCache.dispelNeedIdx;
                const offsetX = myCache.x[ai] - ux;
                const offsetY = myCache.y[ai] - uy;
                if (offsetX * offsetX + offsetY * offsetY <= 950 * 950 &&
                    (!myCache.hasHeroEligible || myCache.isCommander[ai] || myCache.isHeroTargetEligible[ai])) {
                    if (
                        Core.issueValidatedOrder(
                            uEntIdx, UnitOrder.CAST_POSITION, undefined, dispelAb.entindex(),
                            Core.getScratchOrderVec(myCache.x[ai], myCache.y[ai], myCache.z[ai]),
                        )
                    ) {
                        commitKitAbilityCast(uKey, myTeam, isPriorityCaster, dispelAb, now);
                        return true;
                    }
                }
            }
            let bestEnemyDispelCi = -1;
            let bestEnemyDispelPrio = 0;
            for (let i = 0; i < enemyCache.count; i++) {
                if (enemyCache.isOther[i]) continue;
                const cand = enemyCache.ent[i];
                if (cand === undefined) continue;
                const offsetX = enemyCache.x[i] - ux;
                const offsetY = enemyCache.y[i] - uy;
                if (offsetX * offsetX + offsetY * offsetY > 950 * 950) continue;
                const def = Core.getTargetDefenseFlags(enemyCache, i);
                let prio = 0;
                if (
                    (def & Core.TargetDefenseFlag.AEON_DISK) !== 0 &&
                    (cand.HasModifier("modifier_item_aeon_disk_buff") || cand.HasModifier("modifier_ot_tw_aeon_disk_buff"))
                ) {
                    prio = 3; // Top priority: offensive Aeon Disk Combo Breaker purge!
                } else if (cand.IsSummoned()) {
                    prio = 2;
                } else if (
                    (def & (Core.TargetDefenseFlag.ETHEREAL_GHOST | Core.TargetDefenseFlag.SOLAR_BARRIER)) !== 0 ||
                    cand.HasModifier("modifier_omniknight_guardian_angel") ||
                    cand.HasModifier("modifier_windrunner_windrun")
                ) {
                    prio = 1;
                }
                if (prio > bestEnemyDispelPrio) {
                    bestEnemyDispelPrio = prio;
                    bestEnemyDispelCi = i;
                    if (prio >= 3) break;
                }
            }
            if (bestEnemyDispelCi >= 0) {
                if (
                    Core.issueValidatedOrder(
                        uEntIdx, UnitOrder.CAST_POSITION, undefined, dispelAb.entindex(),
                        Core.getScratchOrderVec(
                            enemyCache.x[bestEnemyDispelCi],
                            enemyCache.y[bestEnemyDispelCi],
                            enemyCache.z[bestEnemyDispelCi],
                        ),
                    )
                ) {
                    commitKitAbilityCast(uKey, myTeam, isPriorityCaster, dispelAb, now);
                    return true;
                }
            }
        }
        const cycAb = unit.FindAbilityByName("brewmaster_storm_cyclone");
        if (cycAb !== undefined && cycAb.IsCooldownReady() && cycAb.IsFullyCastable() && enemyCache.nonOtherCount >= 2) {
            // Lift SECONDARY high-DPS enemy (never lift the lowest-HP target being killed or wards/cogs!)
            let secTgt: CDOTA_BaseNPC | undefined;
            let bestAtk = 0;
            for (let i = 0; i < enemyCache.count; i++) {
                if (enemyCache.isOther[i] || enemyCache.hpPct[i] < 0.35 || enemyCache.isMarked[i]) continue;
                const cand = enemyCache.ent[i];
                if (cand === undefined || cand.IsMagicImmune()) continue;
                const offsetX = enemyCache.x[i] - ux;
                const offsetY = enemyCache.y[i] - uy;
                if (offsetX * offsetX + offsetY * offsetY > 680 * 680 ||
                    !canTarget(unit, cycAb, "brewmaster_storm_cyclone", cand)) continue;
                if (enemyCache.avgAtkDmg[i] > bestAtk) {
                    bestAtk = enemyCache.avgAtkDmg[i];
                    secTgt = cand;
                }
            }
            if (secTgt !== undefined && Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_TARGET, secTgt.entindex(), cycAb.entindex())) {
                commitKitAbilityCast(uKey, myTeam, isPriorityCaster, cycAb, now);
                return true;
            }
        }
    }
    if ((capMask & KitCapBit.BREW_EARTH) !== 0 && !unit.IsSilenced()) {
        const hurlAb = unit.FindAbilityByName("brewmaster_earth_hurl_boulder");
        if (
            hurlAb !== undefined &&
            hurlAb.IsCooldownReady() &&
            hurlAb.IsFullyCastable() &&
            nearestCi >= 0 &&
            !enemyCache.isOther[nearestCi] &&
            nearestDistSq <= 850 * 850
        ) {
            const tgt = enemyCache.ent[nearestCi];
            if (canTarget(unit, hurlAb, "brewmaster_earth_hurl_boulder", tgt) && !tgt.IsMagicImmune()) {
                if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_TARGET, tgt.entindex(), hurlAb.entindex())) {
                    commitKitAbilityCast(uKey, myTeam, isPriorityCaster, hurlAb, now);
                    return true;
                }
            }
        }
    }

    // --- Pangolier Gyroshell Wall-Bounce Avoidance (`> 0.35s` steering toward nearest un-stunned enemy) ---
    if ((capMask & KitCapBit.PANGOLIER) !== 0 && stepPangolierGyroshellSteer(unit, uEntIdx, uKey, enemyCache, ux, uy, nearestCi, now)) {
        return true;
    }

    // --- Void Spirit Dissimilate Phase Portal Steering (`MOVE_TO_POSITION` retreat or offensive `520u` outer portal) ---
    if (
        (capMask & KitCapBit.SPIRITS_OR_WYVERN) !== 0 &&
        tryStepVoidSpiritDissimilateSteer(unit, uEntIdx, uKey, enemyCache, ux, uy, uz, casterHpPct, now)
    ) {
        return true;
    }

    if (unit.IsSilenced()) return false;

    // --- #4: Morphling `ot_morphling_morph_agi` Syntropy Tide ---
    if ((capMask & KitCapBit.MORPHLING) !== 0 && now >= (KD.morphCheckNextAt[uKey] ?? 0)) {
        if (
            tryStepOtMorphlingDriver(
                unit,
                uEntIdx,
                uKey,
                myTeam,
                enemyCache,
                casterHpPct,
                nearestCi,
                nearestDistSq,
                isPriorityCaster,
                now,
            )
        ) {
            return true;
        }
        KD.morphCheckNextAt[uKey] = now + 0.6;
    }

    // --- #2: Earth Spirit Stone Remnant + Smash/Roll/Grip/Magnetize ---
    if ((capMask & KitCapBit.EARTH_SPIRIT) !== 0) {
        const stoneAb = unit.FindAbilityByName("earth_spirit_stone_caller");
        if (stoneAb !== undefined && !stoneAb.IsNull() && stoneAb.GetLevel() > 0 && nearestCi >= 0 && !enemyCache.isOther[nearestCi]) {
            const extStone = stoneAb as CDOTABaseAbility & { GetCurrentAbilityCharges?: () => number };
            const charges = typeof extStone.GetCurrentAbilityCharges === "function" ? extStone.GetCurrentAbilityCharges() : (stoneAb.IsCooldownReady() ? 1 : 0);
            const canDropStone = charges >= 1 && stoneAb.IsCooldownReady() && stoneAb.IsFullyCastable() && stoneAb.IsOwnersManaEnough();
            const smashAb = unit.FindAbilityByName("earth_spirit_boulder_smash");
            const rollAb = unit.FindAbilityByName("earth_spirit_rolling_boulder");
            const hasOtGrip = unit.HasAbility("ot_earth_spirit_geomagnetic_grip");
            const gripAb = hasOtGrip ? undefined : unit.FindAbilityByName("earth_spirit_geomagnetic_grip");
            const magAb = unit.FindAbilityByName("earth_spirit_magnetize");

            if (magAb !== undefined && magAb.GetLevel() > 0 && magAb.IsCooldownReady() && magAb.IsFullyCastable() && nearestDistSq <= 330 * 330) {
                if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, magAb.entindex())) {
                    commitKitAbilityCast(uKey, myTeam, isPriorityCaster, magAb, now);
                    return true;
                }
            }

            let recentStoneNearSelf = false;
            if (now - KD.earthStonePlacedAt[uKey] < 3.5) {
                const offsetX = KD.earthStoneX[uKey] - ux;
                const offsetY = KD.earthStoneY[uKey] - uy;
                recentStoneNearSelf = offsetX * offsetX + offsetY * offsetY <= 195 * 195;
            }

            const ex = enemyCache.x[nearestCi];
            const ey = enemyCache.y[nearestCi];
            const ez = enemyCache.z[nearestCi];
            const dist = math.sqrt(nearestDistSq);
            const cand = enemyCache.ent[nearestCi];

            if (canDropStone && !recentStoneNearSelf && dist <= 1350.0 && !isEnemyInLockedZoneForSmash(cand)) {
                const magMod = cand?.FindModifierByName("modifier_earth_spirit_magnetize");
                if (
                    magMod !== undefined &&
                    !magMod.IsNull() &&
                    magMod.GetRemainingTime() < 1.8 &&
                    dist <= 1050.0 &&
                    Nav.queryArenaCellWalkableAndZ(ex, ey, ez, 88.0)
                ) {
                    KD.earthStonePlacedAt[uKey] = now;
                    KD.earthStoneX[uKey] = ex;
                    KD.earthStoneY[uKey] = ey;
                    if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_POSITION, undefined, stoneAb.entindex(), Core.getScratchOrderVec(ex, ey, ez))) {
                        commitKitAbilityCast(uKey, myTeam, isPriorityCaster, stoneAb, now);
                        return true;
                    }
                }
                const stoneMc = Core.getEffManaCost(stoneAb);
                const canSmash =
                    smashAb !== undefined &&
                    !smashAb.IsNull() &&
                    smashAb.GetLevel() > 0 &&
                    smashAb.IsCooldownReady() &&
                    smashAb.IsFullyCastable() &&
                    curMana >= stoneMc + Core.getEffManaCost(smashAb);
                const canRoll =
                    rollAb !== undefined &&
                    !rollAb.IsNull() &&
                    rollAb.GetLevel() > 0 &&
                    rollAb.IsCooldownReady() &&
                    rollAb.IsFullyCastable() &&
                    !unit.IsRooted() &&
                    dist <= 1250.0 &&
                    Nav.queryArenaCellWalkableAndZ(ex, ey, ez, 64.0) &&
                    curMana >= stoneMc + Core.getEffManaCost(rollAb);
                const canGrip =
                    gripAb !== undefined &&
                    !gripAb.IsNull() &&
                    gripAb.GetLevel() > 0 &&
                    gripAb.IsCooldownReady() &&
                    gripAb.IsFullyCastable() &&
                    dist <= 1050.0 &&
                    (Core.getTargetDefenseFlags(enemyCache, nearestCi) & Core.TargetDefenseFlag.MAGIC_IMMUNE) === 0 &&
                    Nav.queryArenaCellWalkableAndZ(ex, ey, ez, 88.0) &&
                    curMana >= stoneMc + Core.getEffManaCost(gripAb);
                if (canSmash || canRoll) {
                    const dx = (ex - ux) / math.max(1.0, dist);
                    const dy = (ey - uy) / math.max(1.0, dist);
                    const sx = Core.clampUnitArenaX(ux + dx * 115.0);
                    const sy = Core.clampUnitArenaY(uy + dy * 115.0);
                    if (Nav.queryArenaCellWalkableAndZ(sx, sy, uz, 88.0)) {
                        KD.earthStonePlacedAt[uKey] = now;
                        KD.earthStoneX[uKey] = sx;
                        KD.earthStoneY[uKey] = sy;
                        unit.SetCursorPosition(Core.getScratchOrderVec(sx, sy, uz));
                        stoneAb.CastAbility();
                        Core.recordExternalAiOrder();
                        const followAb = canSmash ? smashAb! : rollAb!;
                        if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_POSITION, undefined, followAb.entindex(), Core.getScratchOrderVec(ex, ey, ez))) {
                            commitKitAbilityCast(uKey, myTeam, isPriorityCaster, followAb, now);
                            return true;
                        }
                        commitKitAbilityCast(uKey, myTeam, isPriorityCaster, stoneAb, now);
                        return true;
                    }
                } else if (canGrip) {
                    KD.earthStonePlacedAt[uKey] = now;
                    KD.earthStoneX[uKey] = ex;
                    KD.earthStoneY[uKey] = ey;
                    unit.SetCursorPosition(Core.getScratchOrderVec(ex, ey, ez));
                    stoneAb.CastAbility();
                    Core.recordExternalAiOrder();
                    if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_POSITION, undefined, gripAb!.entindex(), Core.getScratchOrderVec(ex, ey, ez))) {
                        commitKitAbilityCast(uKey, myTeam, isPriorityCaster, gripAb!, now);
                        return true;
                    }
                    commitKitAbilityCast(uKey, myTeam, isPriorityCaster, stoneAb, now);
                    return true;
                }
            }
        }
        if (
            nearestCi >= 0 &&
            !enemyCache.isOther[nearestCi] &&
            tryStepOverhaulEarthSpiritGrip(
                unit,
                uEntIdx,
                uKey,
                myTeam,
                enemyCache,
                ux,
                uy,
                uz,
                casterHpPct,
                isPriorityCaster,
                now,
            )
        ) {
            return true;
        }
    }

    // --- #5: Rubick Spell Steal / `ot_rubick_spell_steal` Grand Magus Mimicry ---
    if ((capMask & KitCapBit.RUBICK) !== 0 && now >= (KD.rubickStealNextAt[uKey] ?? 0)) {
        if (tryStepRubickDriver(unit, uEntIdx, uKey, myTeam, enemyCache, ux, uy, uz, isPriorityCaster, canTarget, now)) {
            return true;
        }
    }

    // --- #6 & #7: Elder Titan `Astral Spirit -> Move Spirit / Echo Stomp` & Phoenix `Sun Ray` Active Tracking Aim ---
    if ((capMask & KitCapBit.ELDER_TITAN_OR_PHOENIX) !== 0) {
        if (
            stepElderTitanDriver(
                unit, uEntIdx, uKey, myTeam, enemyCache, ux, uy, uz, isPriorityCaster, now,
            )
        ) {
            return true;
        }

        const inOtSunRay = unit.HasModifier("modifier_ot_oh_phoenix_sun_ray");
        const inNativeSunRay = !inOtSunRay && unit.HasModifier("modifier_phoenix_sun_ray");
        if ((inOtSunRay || inNativeSunRay) && now >= (KD.sunRayAimNextAt[uKey] ?? 0)) {
            KD.sunRayAimNextAt[uKey] = now + 0.22;
            const novaAb =
                unit.FindAbilityByName("phoenix_supernova") ?? unit.FindAbilityByName("ot_phoenix_supernova");
            const wantStop =
                nearestCi < 0 ||
                nearestDistSq > 1300 * 1300 ||
                (casterHpPct < 0.42 &&
                    novaAb !== undefined &&
                    novaAb.GetLevel() > 0 &&
                    novaAb.IsCooldownReady() &&
                    novaAb.IsFullyCastable());
            if (wantStop) {
                const cancelAb = inOtSunRay
                    ? unit.FindAbilityByName("ot_phoenix_sun_ray")
                    : unit.FindAbilityByName("phoenix_sun_ray_stop");
                if (cancelAb !== undefined && !cancelAb.IsNull() && !cancelAb.IsHidden()) {
                    return Core.issueValidatedOrder(
                        uEntIdx,
                        UnitOrder.CAST_NO_TARGET,
                        undefined,
                        cancelAb.entindex(),
                    );
                }
            }
            if (nearestCi >= 0) {
                const tx = enemyCache.x[nearestCi];
                const ty = enemyCache.y[nearestCi];
                const tz = enemyCache.z[nearestCi];
                unit.FaceTowards(Core.getScratchOrderVec(tx, ty, tz));
                return Core.issueValidatedOrder(
                    uEntIdx, UnitOrder.MOVE_TO_POSITION, undefined, undefined, Core.getScratchOrderVec(tx, ty, tz),
                );
            }
        }
    }

    // --- #8 & #9: Storm / Ember Spirit Combos & Winter Wyvern `Arctic Burn` Multi-Target Tag Spread ---
    if ((capMask & KitCapBit.SPIRITS_OR_WYVERN) !== 0) {
        if (unit.HasModifier("modifier_ember_spirit_sleight_of_fist_caster")) {
            const chains = unit.FindAbilityByName("ember_spirit_searing_chains");
            if (chains !== undefined && chains.GetLevel() > 0 && chains.IsCooldownReady() && chains.IsFullyCastable()) {
                const curPos = unit.GetAbsOrigin();
                if (Core.countCachedUnitsNearPoint(enemyCache, curPos.x, curPos.y, 390.0) >= 1) {
                    if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, chains.entindex())) {
                        commitKitAbilityCast(uKey, myTeam, isPriorityCaster, chains, now);
                        return true;
                    }
                }
            }
        }
        const ballAb = unit.FindAbilityByName("storm_spirit_ball_lightning");
        if (ballAb !== undefined && !ballAb.IsNull() && ballAb.GetLevel() > 0 && ballAb.IsCooldownReady() && ballAb.IsFullyCastable() && !unit.IsRooted()) {
            const maxMp = myCacheIdx >= 0 ? math.max(1.0, myCache.maxMana[myCacheIdx]) : math.max(1.0, unit.GetMaxMana());
            const startMc = Core.getEffManaCost(ballAb);
            const costPerUnit = (Core.TACTICAL.spiritZipFlatMana + 0.0065 * maxMp) * 0.01;
            if (casterHpPct < 0.35 && manaRatio >= 0.14 && nearestCi >= 0 && nearestDistSq <= 550 * 550) {
                const maxAffordDist = costPerUnit > 0 ? math.max(0.0, (curMana - startMc) * 0.60) / costPerUnit : 0.0;
                if (maxAffordDist >= 180.0) {
                    const zipDist = math.min(680.0, maxAffordDist);
                    const dx = ux - enemyCache.x[nearestCi];
                    const dy = uy - enemyCache.y[nearestCi];
                    const dLen = math.max(1.0, math.sqrt(dx * dx + dy * dy));
                    for (let step = 0; step < 2; step++) {
                        const tryDist = step === 0 ? zipDist : zipDist * 0.72;
                        if (tryDist < 165.0) break;
                        const zx = Core.clampUnitArenaX(ux + (dx / dLen) * tryDist);
                        const zy = Core.clampUnitArenaY(uy + (dy / dLen) * tryDist);
                        const offsetX = zx - ux;
                        const offsetY = zy - uy;
                        if (offsetX * offsetX + offsetY * offsetY >= 120 * 120 && Nav.queryArenaCellWalkableAndZ(zx, zy, uz, 64.0)) {
                            if (
                                Core.issueValidatedOrder(
                                    uEntIdx, UnitOrder.CAST_POSITION, undefined, ballAb.entindex(),
                                    Core.getScratchOrderVec(zx, zy, Nav.getArenaCellZ(zx, zy)),
                                )
                            ) {
                                commitKitAbilityCast(uKey, myTeam, isPriorityCaster, ballAb, now);
                                return true;
                            }
                            break;
                        }
                    }
                }
            } else if (
                manaRatio >= 0.48 &&
                curMana >= startMc + costPerUnit * 220.0 &&
                !unit.HasModifier("modifier_storm_spirit_overload") &&
                nearestCi >= 0 &&
                nearestDistSq <= 650 * 650
            ) {
                const dx = enemyCache.x[nearestCi] - ux;
                const dy = enemyCache.y[nearestCi] - uy;
                const dLen = math.max(1.0, math.sqrt(dx * dx + dy * dy));
                for (let side = 0; side < 2; side++) {
                    const sign = side === 0 ? 1.0 : -1.0;
                    const ox = Core.clampUnitArenaX(ux - sign * (dy / dLen) * 185.0);
                    const oy = Core.clampUnitArenaY(uy + sign * (dx / dLen) * 185.0);
                    const offsetX = ox - ux;
                    const offsetY = oy - uy;
                    if (offsetX * offsetX + offsetY * offsetY >= 100 * 100 && Nav.queryArenaCellWalkableAndZ(ox, oy, uz, 64.0)) {
                        if (
                            Core.issueValidatedOrder(
                                uEntIdx, UnitOrder.CAST_POSITION, undefined, ballAb.entindex(),
                                Core.getScratchOrderVec(ox, oy, Nav.getArenaCellZ(ox, oy)),
                            )
                        ) {
                            commitKitAbilityCast(uKey, myTeam, isPriorityCaster, ballAb, now);
                            return true;
                        }
                        break;
                    }
                }
            }
        } else if (
            tryStepOtStormDriver(
                unit,
                uEntIdx,
                uKey,
                myTeam,
                enemyCache,
                ux,
                uy,
                uz,
                casterHpPct,
                curMana,
                nearestCi,
                nearestDistSq,
                isPriorityCaster,
                now,
            )
        ) {
            return true;
        }

        const wyvAtkTiming = myCacheIdx >= 0 ? myCache.atkTiming[myCacheIdx] : Nav.getAttackTimingState(unit, now);
        if (
            unit.HasModifier("modifier_winter_wyvern_arctic_burn_flight") &&
            !unit.IsDisarmed() &&
            now >= (KD.wyvernSpreadNextAt[uKey] ?? 0) &&
            wyvAtkTiming !== 1
        ) {
            const curTgt = unit.GetAttackTarget();
            if (curTgt === undefined || curTgt.IsNull() || curTgt.HasModifier("modifier_winter_wyvern_arctic_burn_slow")) {
                const atkR = (myCacheIdx >= 0 ? myCache.atkRange[myCacheIdx] : unit.Script_GetAttackRange()) + unit.GetHullRadius();
                let unburnedTgt: CDOTA_BaseNPC | undefined;
                let bestHp = 0;
                for (let i = 0; i < enemyCache.count; i++) {
                    if (enemyCache.isOther[i] || enemyCache.isAtkImmune[i]) continue;
                    const cand = enemyCache.ent[i];
                    if (
                        cand === undefined ||
                        cand.IsNull() ||
                        !cand.IsAlive() ||
                        cand.IsMagicImmune() ||
                        cand.IsUnselectable() ||
                        !unit.CanEntityBeSeenByMyTeam(cand)
                    ) {
                        continue;
                    }
                    if (cand.HasModifier("modifier_winter_wyvern_arctic_burn_slow")) continue;
                    const lim = atkR + enemyCache.hull[i];
                    const offsetX = enemyCache.x[i] - ux;
                    const offsetY = enemyCache.y[i] - uy;
                    if (offsetX * offsetX + offsetY * offsetY > lim * lim) continue;
                    if (enemyCache.hp[i] > bestHp) {
                        bestHp = enemyCache.hp[i];
                        unburnedTgt = cand;
                    }
                }
                if (unburnedTgt !== undefined && unburnedTgt !== curTgt) {
                    KD.wyvernSpreadNextAt[uKey] = now + 0.35;
                    return Core.issueDirectAttackTarget(unit, uEntIdx, unburnedTgt, unburnedTgt.entindex());
                }
            }
        }
    }

    return false;
}
