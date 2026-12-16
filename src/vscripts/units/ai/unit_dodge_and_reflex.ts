/**
 * 4-Tier Velocity-Obstacle & Capability-Matched Reflex Skill-Dodge Engine (`unit_dodge_and_reflex.ts`).
 *
 *   - Single packed `D` state struct (`1` LuaJIT upvalue, `< 45` locals, `0 B/tick` GC, `0` Client VM cost).
 *   - Evaluates `32`-slot Hazard SoA (`WINDUP` with `ab.IsInAbilityPhase()` fake-cast abort -> `TRAVELING_RAY` /
 *     `DELAYED_CIRCLE` / `CONE` / `UNIT_WINDUP` / `SAFE_EYE_DONUT`) + `64`-slot `NOK` tracking projectiles.
 *   - Per-unit handled sequence memory (`unitHandledHazSeq` / `unitHandledNokSeq`) + active `Counterspell` /
 *     `Carapace` / `Lotus` / `Blade Fury` / `Rage` / `BKB` guard (`0` double-dodge cooldown waste).
 *   - Tier 2 backswing VO sidestep (`atkTimingState !== 1`, bypassed for `AS >= 500` turrets on minor chips) & Tier 3
 *     windup-canceling lethal/stun sidestep (`isPriorityCaster` ONLY, `<= 4/team/tick` reflex budget, locked chirality,
 *     intermediate cell walkability via `Nav.isRayWalkableToGoal`, `Nav.leaseDodgeSidestep` anti-ping-pong).
 *   - Tier 4 capability-matched Hero OR Item evasion (`spell_reflect`, `disjoint`, `invuln_banish`, `debuff_immune`)
 *     with `entindex` item-name caching, `st === 1` pre-cast reflect gate, non-channeling lock-ult protection,
 *     and `shouldReserveEvasionAbility` preserving reactive parry CDs & Storm Spirit `20%` mana floor.
 */

import * as Round from "./round_slots";
import { isEquipmentMuted } from "../../items/ot_timewarped_common";
import { ACTIVE_ITEM_SLOTS } from "../../shared/equipment_slots";
import { getSafeBehaviorBits } from "../../shared/ability_behavior";
import { UnitFlag, UnitStateSoA, hasUnitFlag } from "../../core/unit_state_soa";
import * as OmgArbiter from "../../omg/omg_arbiter";
import * as Core from "./iaus_core";
import type { TeamSpatialCache } from "./iaus_core";
import * as Nav from "./small_grid_nav";
import { canCastTwMantaSafe, castItemSafe } from "./unit_item_micro";

const mathAbs = math.abs;
const mathMax = math.max;
const mathMin = math.min;
const mathSqrt = math.sqrt;

const PURE_REACTIVE_RESERVE_IDS: Readonly<Record<string, true>> = {
    puck_phase_shift: true,
    antimage_counterspell: true,
    nyx_assassin_spiked_carapace: true,
    item_outworld_staff: true,
};

const SELF_REFLECT_PRECAST_SPELLS: readonly string[] = ["antimage_counterspell", "nyx_assassin_spiked_carapace"];
const SELF_REFLECT_POSTCAST_SPELLS: readonly string[] = ["nyx_assassin_spiked_carapace"];
const SELF_DISJOINT_NO_TGT: readonly string[] = [
    "puck_phase_shift",
    "ot_puck_phase_shift",
    "ot_phantom_assassin_blur",
    "kez_ravens_veil",
    "riki_tricks_of_the_trade",
    "mirana_leap",
];
const POSITIONAL_DISJOINT_SPELLS: readonly string[] = [
    "antimage_blink",
    "queenofpain_blink",
    "faceless_void_time_walk",
    "phantom_lancer_doppelwalk",
    "morphling_waveform",
    "void_spirit_astral_step",
    "storm_spirit_ball_lightning",
    "ot_storm_spirit_ball_lightning",
    "ot_furion_teleportation",
    "ot_phantom_lancer_phantom_edge",
];
const SELF_INVULN_NO_TGT: readonly string[] = ["puck_phase_shift", "kez_raptor_dance", "riki_tricks_of_the_trade"];
const SELF_BANISH_UNIT_TGT: readonly string[] = [
    "obsidian_destroyer_astral_imprisonment",
    "shadow_demon_disruption",
];
const DEBUFF_IMMUNE_SPELLS: readonly string[] = ["juggernaut_blade_fury", "life_stealer_rage"];

const D = {
    lockedChiralitySign: [] as number[],
    lockedChiralityUntil: [] as number[],
    lockedHazardSlot: [] as number[],
    unitLastReflexAt: [] as number[],
    unitHandledHazSeq: [] as number[],
    unitHandledNokSeq: [] as number[],
    unitCapMask: [] as number[], // -1=uncached, bit1=lock-windup ult, bit2=kez_shodo_sai
    unitCapMaskRef: [] as (CDOTA_BaseNPC | undefined)[],
    evalImmState: 0, // 0=unchecked, 1=false, 2=true
    evalBladeFury: false,
    evalReflectState: 0, // 0=unchecked, 1=false, 2=true
    evalLotus: false,
    evalSunRayState: 0, // 0=unchecked, 1=false, 2=true

    // `entindex`-keyed item ability-name cache (`0` repeated C++ FFI string copies):
    cachedItemRef: [] as (CDOTA_Item | undefined)[],
    cachedItemName: [] as (string | undefined)[],

    // Single-pass per-unit ready evasion item snapshot (`0` allocations):
    readyLotus: undefined as CDOTA_Item | undefined,
    readyFlicker: undefined as CDOTA_Item | undefined,
    readyManta: undefined as CDOTA_Item | undefined,
    readyTwManta: undefined as CDOTA_Item | undefined,
    readyBlink: undefined as CDOTA_Item | undefined,
    readyOutworldStaff: undefined as CDOTA_Item | undefined,
    readyCyclone: undefined as CDOTA_Item | undefined,
    readyBkb: undefined as CDOTA_Item | undefined,
    readyForce: undefined as CDOTA_Item | undefined,
    readyForceSelfTarget: false,
    readyPhaseBoots: undefined as CDOTA_Item | undefined,

    // Zero-allocation Blink/Dash escape vector output:
    outEscX: 0.0,
    outEscY: 0.0,
    outEscZ: 128.0,

    // Per-unit winning threat scratch (`0` allocations):
    foundThreat: false,
    threatSlot: -1,
    threatSeq: 0,
    threatState: 0,
    threatIsProj: false,
    threatKind: 0, // 0=RAY, 1=CIRCLE, 2=CONE, 3=UNIT_WINDUP, 5=TRACKING_PROJ
    threatTte: 999.0,
    threatClearDist: 0.0,
    threatStepDirX: 0.0,
    threatStepDirY: 0.0,
    threatCrossVal: 0.0,
    threatIsRay: false,
    threatIsHigh: false,
    threatPiercesBkb: false,
    threatDisjointable: false,
    threatReflectable: false,
    threatOriginX: 0.0,
    threatOriginY: 0.0,
    parryAimX: 0.0,
    parryAimY: 0.0,
    mutQ: {
        idx: 0,
        o02Primed: false,
        o24Reserve: 0,
        readyIcd: false,
    } as OmgArbiter.MutatorAiQuery,
    resolveCapMask(unit: CDOTA_BaseNPC, uKey: number): number {
        const inBounds = uKey > 0 && uKey <= Core.MAX_ENTITY_TRAIT_SLOTS;
        if (inBounds && D.unitCapMaskRef[uKey] === unit) {
            const cached = D.unitCapMask[uKey];
            if (cached !== undefined && cached >= 0) return cached;
        }
        if (inBounds && !unit.IsHero() && !hasUnitFlag(uKey, UnitFlag.HAS_ACTIVE_SPELLS)) {
            if (!Round.actors.seen[uKey]) Round.actor(uKey);
            D.unitCapMask[uKey] = 0;
            D.unitCapMaskRef[uKey] = unit;
            return 0;
        }
        let mask = 0;
        if (
            unit.HasAbility("rubick_spell_steal") ||
            unit.HasAbility("ot_rubick_spell_steal") ||
            unit.HasAbility("morphling_replicate") ||
            unit.HasModifier("modifier_ot_bex_bogg_clone")
        ) {
            mask = 3;
        } else {
            if (
                unit.HasAbility("hoodwink_sharpshooter") ||
                unit.HasAbility("primal_beast_onslaught") ||
                unit.HasAbility("dawnbreaker_fire_wreath") ||
                unit.HasAbility("juggernaut_omni_slash") ||
                unit.HasAbility("juggernaut_swift_slash") ||
                unit.HasAbility("kez_raptor_dance")
            ) {
                mask |= 1;
            }
            if (unit.HasAbility("kez_shodo_sai") || unit.HasAbility("kez_switch_weapons")) {
                mask |= 2;
            }
        }
        if (inBounds) {
            if (!Round.actors.seen[uKey]) Round.actor(uKey);
            D.unitCapMask[uKey] = mask;
            D.unitCapMaskRef[uKey] = unit;
        }
        return mask;
    },
    resolveMagicImmune(unit: CDOTA_BaseNPC): boolean {
        if (D.evalImmState !== 0) return D.evalImmState === 2;
        const bf = unit.HasModifier("modifier_juggernaut_blade_fury");
        D.evalBladeFury = bf;
        const imm =
            bf ||
            unit.IsDebuffImmune() ||
            unit.IsMagicImmune() ||
            unit.HasModifier("modifier_life_stealer_rage") ||
            unit.HasModifier("modifier_black_king_bar_immune") ||
            unit.HasModifier("modifier_ot_tw_bkb_avatar");
        D.evalImmState = imm ? 2 : 1;
        return imm;
    },
    resolveActiveReflect(unit: CDOTA_BaseNPC): boolean {
        if (D.evalReflectState !== 0) return D.evalReflectState === 2;
        const lotus = unit.HasModifier("modifier_item_lotus_orb_active");
        D.evalLotus = lotus;
        const refl =
            lotus ||
            unit.HasModifier("modifier_antimage_counterspell") ||
            unit.HasModifier("modifier_nyx_assassin_spiked_carapace") ||
            unit.HasModifier("modifier_kez_shodo_sai_parry");
        D.evalReflectState = refl ? 2 : 1;
        return refl;
    },
    resolveInSunRay(unit: CDOTA_BaseNPC): boolean {
        if (D.evalSunRayState !== 0) return D.evalSunRayState === 2;
        const sr =
            unit.HasModifier("modifier_phoenix_sun_ray") ||
            unit.HasModifier("modifier_ot_oh_phoenix_sun_ray");
        D.evalSunRayState = sr ? 2 : 1;
        return sr;
    },
};

if (IsServer()) {
    for (let s = 0; s <= Core.MAX_ENTITY_TRAIT_SLOTS; s++) {
        D.lockedChiralitySign[s] = 1;
        D.lockedChiralityUntil[s] = 0;
        D.lockedHazardSlot[s] = -1;
        D.unitLastReflexAt[s] = 0;
        D.unitHandledHazSeq[s] = 0;
        D.unitHandledNokSeq[s] = 0;
        D.unitCapMask[s] = -1;
        D.unitCapMaskRef[s] = undefined;
    }
}

export function invalidateDodgeCapabilityMask(eIdx: number): void {
    if (eIdx > 0 && eIdx <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        D.unitCapMask[eIdx] = -1;
        D.unitCapMaskRef[eIdx] = undefined;
    }
}

export function resetDodgeRoundState(): void {
    if (!IsServer()) return;
    const units = Round.actors;
    for (let i = 0; i < units.count; i++) {
        const s = units.ids[i];
        D.lockedChiralitySign[s] = 1;
        D.lockedChiralityUntil[s] = 0;
        D.lockedHazardSlot[s] = -1;
        D.unitLastReflexAt[s] = 0;
        D.unitHandledHazSeq[s] = 0;
        D.unitHandledNokSeq[s] = 0;
        D.unitCapMask[s] = -1;
        D.unitCapMaskRef[s] = undefined;
    }
    const handles = Round.handles;
    for (let i = 0; i < handles.count; i++) {
        const h = handles.ids[i];
        D.cachedItemRef[h] = undefined;
        D.cachedItemName[h] = undefined;
    }
    D.readyLotus = undefined;
    D.readyFlicker = undefined;
    D.readyManta = undefined;
    D.readyTwManta = undefined;
    D.readyBlink = undefined;
    D.readyOutworldStaff = undefined;
    D.readyCyclone = undefined;
    D.readyBkb = undefined;
    D.readyForce = undefined;
    D.readyPhaseBoots = undefined;
}

function getCachedItemAbilityName(it: CDOTA_Item): string {
    const idx = it.entindex() as number;
    if (idx >= 0 && idx <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        if (D.cachedItemRef[idx] === it) {
            const cached = D.cachedItemName[idx];
            if (cached !== undefined) return cached;
        }
        const nm = it.GetAbilityName();
        Round.handle(idx);
        D.cachedItemRef[idx] = it;
        D.cachedItemName[idx] = nm;
        return nm;
    }
    return it.GetAbilityName();
}

function isReadyAffordable(ab: CDOTABaseAbility | undefined, curMana: number, silenced: boolean): ab is CDOTABaseAbility {
    if (ab === undefined || ab.IsNull() || ab.IsPassive() || ab.IsHidden() || !ab.IsActivated()) return false;
    if (ab.IsItem()) {
        if (isEquipmentMuted(ab as CDOTA_Item)) return false;
    } else {
        if (silenced || ab.GetLevel() <= 0) return false;
    }
    return ab.IsCooldownReady() && ab.IsFullyCastable() && ab.IsOwnersManaEnough() && curMana >= Core.getEffManaCost(ab);
}

function findReadyHeroAbilityFromList(
    unit: CDOTA_BaseNPC,
    names: readonly string[],
    curMana: number,
    silenced: boolean,
): CDOTABaseAbility | undefined {
    if (silenced) return undefined;
    for (let i = 0; i < names.length; i++) {
        const ab = unit.FindAbilityByName(names[i]);
        if (isReadyAffordable(ab, curMana, false)) return ab;
    }
    return undefined;
}

function snapshotReadyEvasionItems(unit: CDOTA_BaseNPC, curMana: number): void {
    D.readyLotus = undefined;
    D.readyFlicker = undefined;
    D.readyManta = undefined;
    D.readyTwManta = undefined;
    D.readyBlink = undefined;
    D.readyOutworldStaff = undefined;
    D.readyCyclone = undefined;
    D.readyBkb = undefined;
    D.readyForce = undefined;
    D.readyForceSelfTarget = false;
    D.readyPhaseBoots = undefined;
    if (!unit.HasInventory()) return;

    let blinkPrio = 99;
    let cycPrio = 99;
    let bkbPrio = 99;
    for (let i = 0; i < ACTIVE_ITEM_SLOTS.length; i++) {
        const it = unit.GetItemInSlot(ACTIVE_ITEM_SLOTS[i]);
        if (it === undefined || it.IsNull() || !isReadyAffordable(it, curMana, false)) continue;
        const nm = getCachedItemAbilityName(it);
        if (nm === "item_lotus_orb") {
            if (D.readyLotus === undefined) D.readyLotus = it;
        } else if (nm === "item_flicker") {
            if (D.readyFlicker === undefined) D.readyFlicker = it;
        } else if (nm === "item_manta") {
            if (D.readyManta === undefined) D.readyManta = it;
        } else if (nm === "item_ot_tw_manta") {
            if (D.readyTwManta === undefined) D.readyTwManta = it;
        } else if (nm === "item_outworld_staff") {
            if (D.readyOutworldStaff === undefined) D.readyOutworldStaff = it;
        } else if (nm === "item_phase_boots") {
            if (D.readyPhaseBoots === undefined) D.readyPhaseBoots = it;
        } else if (nm === "item_force_boots" || nm === "item_force_staff" || nm === "item_hurricane_pike") {
            if (D.readyForce === undefined || nm === "item_force_boots") {
                D.readyForce = it;
                D.readyForceSelfTarget = nm !== "item_force_boots";
            }
        } else if (
            nm === "item_blink" ||
            nm === "item_overwhelming_blink" ||
            nm === "item_swift_blink" ||
            nm === "item_arcane_blink" ||
            nm === "item_ot_tw_arcane_blink"
        ) {
            const p = nm === "item_blink" ? 1 : 2;
            if (p < blinkPrio) {
                blinkPrio = p;
                D.readyBlink = it;
            }
        } else if (nm === "item_wind_waker" || nm === "item_cyclone") {
            const p = nm === "item_wind_waker" ? 1 : 2;
            if (p < cycPrio) {
                cycPrio = p;
                D.readyCyclone = it;
            }
        } else if (nm === "item_ot_tw_black_king_bar" || nm === "item_black_king_bar" || nm === "item_minotaur_horn") {
            const p = nm === "item_ot_tw_black_king_bar" ? 1 : nm === "item_black_king_bar" ? 2 : 3;
            if (p < bkbPrio) {
                bkbPrio = p;
                D.readyBkb = it;
            }
        }
    }
}

function computeSafeBlinkEscapeCoords(
    ux: number,
    uy: number,
    uz: number,
    prefDirX: number,
    prefDirY: number,
    minStep: number,
    maxStep: number,
    targetStep: number,
    maxDz: number,
): boolean {
    const d1 = mathMin(maxStep, mathMax(minStep, targetStep));
    for (let attempt = 0; attempt < 3; attempt++) {
        const dx = attempt === 0 ? prefDirX : attempt === 1 ? -prefDirY : prefDirY;
        const dy = attempt === 0 ? prefDirY : attempt === 1 ? prefDirX : -prefDirX;
        const gx = Core.clampUnitArenaX(ux + dx * d1);
        const gy = Core.clampUnitArenaY(uy + dy * d1);
        if ((gx - ux) * (gx - ux) + (gy - uy) * (gy - uy) >= 96.0 * 96.0 && Nav.queryArenaCellWalkableAndZ(gx, gy, uz, maxDz)) {
            D.outEscX = gx;
            D.outEscY = gy;
            D.outEscZ = Nav.getArenaCellZ(gx, gy);
            return true;
        }
    }
    return false;
}

export function hasActiveLockWindupUltimate(unit: CDOTA_BaseNPC, uKey?: number): boolean {
    const k = uKey !== undefined ? uKey : (unit.entindex() as number);
    if ((D.resolveCapMask(unit, k) & 1) === 0) return false;
    return (
        unit.HasModifier("modifier_hoodwink_sharpshooter_windup") ||
        unit.HasModifier("modifier_primal_beast_onslaught_windup") ||
        unit.HasModifier("modifier_primal_beast_onslaught_movement_adjustable") ||
        unit.HasModifier("modifier_dawnbreaker_fire_wreath_caster") ||
        unit.HasModifier("modifier_juggernaut_omnislash") ||
        unit.HasModifier("modifier_juggernaut_swiftslash") ||
        unit.HasModifier("modifier_kez_raptor_dance_immune") ||
        unit.HasModifier("modifier_kez_raptor_dance")
    );
}

function markThreatHandledByTier4(
    uKey: number,
    myTeam: DotaTeam,
    ab: CDOTABaseAbility,
    didDisjoint: boolean,
    now: number,
    markSeq = true,
): void {
    Nav.consumeSpellBudget(myTeam, true);
    if (!Round.actors.seen[uKey]) Round.actor(uKey);
    D.unitLastReflexAt[uKey] = now;
    if (!ab.IsItem()) {
        const cp = mathMax(0.0, ab.GetCastPoint());
        if (cp > 0.0) {
            UnitStateSoA.castPhaseUntil[uKey] = now + cp + 0.08;
            Core.unitNextMoveTime[uKey] = now + mathMax(0.22, cp + 0.12);
        }
    }
    if (!markSeq) return;
    if (D.threatIsProj) {
        if (D.threatSeq > 0) D.unitHandledNokSeq[uKey] = D.threatSeq;
        if (didDisjoint) Core.clearNokProjectilesOnEnt(uKey, true);
    } else if (D.threatSeq > 0) {
        D.unitHandledHazSeq[uKey] = D.threatSeq;
    }
}

function scanImminentThreatsOnUnit(
    unit: CDOTA_BaseNPC,
    uKey: number,
    myTeam: DotaTeam,
    ux: number,
    uy: number,
    myPadHull: number,
    myHp: number,
    myHpPct: number,
    now: number,
): void {
    D.foundThreat = false;
    D.threatSlot = -1;
    D.threatSeq = 0;
    D.threatState = 0;
    D.threatIsProj = false;
    D.threatTte = 999.0;
    D.threatClearDist = 0.0;
    D.threatIsRay = false;
    D.threatIsHigh = false;
    D.threatPiercesBkb = false;
    D.threatDisjointable = false;
    D.threatReflectable = false;
    D.threatOriginX = ux;
    D.threatOriginY = uy;

    const L = Core.getInternalHazardAndNokView();
    const handledHazSeq = D.unitHandledHazSeq[uKey] ?? 0;
    const handledNokSeq = D.unitHandledNokSeq[uKey] ?? 0;
    const enemyHazSlot = myTeam === DotaTeam.GOODGUYS ? 1 : 0;

    // 1. Scan `32`-slot Hazard SoA (`WINDUP` & `ACTIVE_POST_CAST`) ONLY when opposing team has active hazards:
    const hState = L.hazState;
    const hSeqArr = L.hazSeq;
    const hLimit = L.nokGlobalStamp > 0 && L.activeHazCountByTeam[enemyHazSlot] <= 0 ? 0 : 32;
    for (let h = 0; h < hLimit; h++) {
        const st = hState[h];
        if (st === 0 || L.hazTeam[h] === myTeam) continue;
        const hSeq = hSeqArr[h] ?? 0;
        if (hSeq > 0 && hSeq === handledHazSeq) continue;
        if (now > L.hazImpactAt[h] + 0.04) continue;
        const pierces = L.hazPiercesBkb[h] === 1;

        const kind = L.hazKind[h];
        const rad = L.hazRadius[h];
        const estDmg = L.hazEstDmg[h];
        const isHigh = L.hazIsStunOrLethal[h] === 1 || estDmg >= myHp * 0.34 || myHpPct <= 0.38;

        if (kind === 0) {
            // `RAY` (`WINDUP` or `TRAVELING_RAY`):
            const sx = L.hazStartX[h];
            const sy = L.hazStartY[h];
            const dirX = L.hazDirX[h];
            const dirY = L.hazDirY[h];
            const spd = L.hazSpeed[h];
            const headDist = st === 2 && spd > 0 ? mathMax(0.0, (now - L.hazCastCompleteAt[h]) * spd) : 0.0;
            const rx = ux - sx;
            const ry = uy - sy;
            const proj = rx * dirX + ry * dirY;
            const corridorR = rad + myPadHull + 28.0;
            if (proj < headDist - rad - myPadHull || proj > L.hazRange[h] + myPadHull) continue;
            const crossVal = rx * dirY - ry * dirX;
            const absPerp = mathAbs(crossVal);
            if (absPerp > corridorR) continue;

            const tte =
                st === 1
                    ? mathMax(0.0, L.hazCastCompleteAt[h] - now) + (spd > 0 ? mathMax(0.0, proj) / spd : 0.0)
                    : spd > 0
                      ? mathMax(0.02, (proj - headDist) / spd)
                      : mathMax(0.02, L.hazImpactAt[h] - now);
            if (tte > 1.35) continue;
            if (!pierces && myHpPct > 0.20 && D.resolveMagicImmune(unit)) continue;

            const prioWin = !D.foundThreat || (isHigh && !D.threatIsHigh) || (isHigh === D.threatIsHigh && tte < D.threatTte);
            if (prioWin) {
                D.foundThreat = true;
                D.threatSlot = h;
                D.threatSeq = hSeq;
                D.threatState = st;
                D.threatIsProj = false;
                D.threatKind = 0;
                D.threatTte = tte;
                D.threatClearDist = corridorR - absPerp + 32.0;
                D.threatStepDirX = dirY;
                D.threatStepDirY = -dirX;
                D.threatCrossVal = crossVal;
                D.threatIsRay = true;
                D.threatIsHigh = isHigh;
                D.threatPiercesBkb = pierces;
                D.threatDisjointable = false;
                D.threatReflectable = false;
                D.threatOriginX = sx;
                D.threatOriginY = sy;
            }
        } else if (kind === 1 || kind === 2) {
            // `CIRCLE` (`DELAYED_CIRCLE`) or `CONE` / PBAoE / Expanding Wave:
            const cx = kind === 1 ? L.hazEndX[h] : L.hazStartX[h];
            const cy = kind === 1 ? L.hazEndY[h] : L.hazStartY[h];
            const dx = ux - cx;
            const dy = uy - cy;
            const dSq = dx * dx + dy * dy;
            const hitR = rad + myPadHull + 26.0;
            if (dSq > hitR * hitR) continue;
            const dist = mathSqrt(dSq);
            const spd = L.hazSpeed[h];
            let tte: number;
            if (kind === 2 && spd > 0) {
                if (st === 2) {
                    const waveFront = mathMax(0.0, (now - L.hazCastCompleteAt[h]) * spd);
                    if (waveFront > dist + myPadHull + 36.0) continue; // Expanding wave ring already passed unit
                    tte = mathMax(0.02, (dist - waveFront) / spd);
                } else {
                    tte = mathMax(0.0, L.hazCastCompleteAt[h] - now) + dist / spd;
                }
            } else {
                tte = mathMax(0.02, L.hazImpactAt[h] - now);
            }
            if (tte > 1.45) continue;
            if (!pierces && myHpPct > 0.20 && D.resolveMagicImmune(unit)) continue;

            const prioWin = !D.foundThreat || (isHigh && !D.threatIsHigh) || (isHigh === D.threatIsHigh && tte < D.threatTte);
            if (prioWin) {
                D.foundThreat = true;
                D.threatSlot = h;
                D.threatSeq = hSeq;
                D.threatState = st;
                D.threatIsProj = false;
                D.threatKind = kind;
                D.threatTte = tte;
                D.threatClearDist = hitR - dist + 34.0;
                D.threatStepDirX = dist > 4.0 ? dx / dist : (uKey & 1) === 0 ? 1.0 : -1.0;
                D.threatStepDirY = dist > 4.0 ? dy / dist : 0.0;
                D.threatCrossVal = 0.0;
                D.threatIsRay = false;
                D.threatIsHigh = isHigh;
                D.threatPiercesBkb = pierces;
                D.threatDisjointable = false;
                D.threatReflectable = false;
                const origX = L.hazStartX[h];
                const origY = L.hazStartY[h];
                D.threatOriginX = origX !== 0 || origY !== 0 ? origX : cx;
                D.threatOriginY = origX !== 0 || origY !== 0 ? origY : cy;
            }
        } else if (kind === 3 && L.hazTargetEnt[h] === uKey) {
            // `UNIT_WINDUP` (`Laguna Blade`, `Finger`, `Reaper's Scythe`, `Doom`, `Duel`, `Roar`, `Lasso`, `Grip`):
            const tte = mathMax(0.02, L.hazImpactAt[h] - now);
            if (tte > 0.65) continue;
            if (!pierces && myHpPct > 0.20 && D.resolveMagicImmune(unit)) continue;
            if (st === 1 && D.resolveActiveReflect(unit)) continue;
            if (!D.foundThreat || !D.threatIsHigh || tte < D.threatTte) {
                const dx = ux - L.hazStartX[h];
                const dy = uy - L.hazStartY[h];
                const dist = mathMax(1.0, mathSqrt(dx * dx + dy * dy));
                D.foundThreat = true;
                D.threatSlot = h;
                D.threatSeq = hSeq;
                D.threatState = st;
                D.threatIsProj = false;
                D.threatKind = 3;
                D.threatTte = tte;
                D.threatClearDist = 9999.0;
                D.threatStepDirX = dx / dist;
                D.threatStepDirY = dy / dist;
                D.threatIsRay = false;
                D.threatIsHigh = true;
                D.threatPiercesBkb = pierces;
                D.threatDisjointable = false;
                D.threatReflectable = true;
                D.threatOriginX = L.hazStartX[h];
                D.threatOriginY = L.hazStartY[h];
            }
        }
    }

    // 2. Scan `64`-slot `NOK` tracking projectiles targeting `uKey` ONLY when `nokAccFlags` reports live incoming NOK:
    const nokTgt = L.nokTargetEnt;
    const nokSeqArr = L.nokSeq;
    const kLimit =
        L.nokGlobalStamp > 0 && (L.nokAccStamp[uKey] !== L.nokGlobalStamp || (L.nokAccFlags[uKey] & 1) === 0) ? 0 : 64;
    for (let k = 0; k < kLimit; k++) {
        if (nokTgt[k] !== uKey) continue;
        const kSeq = nokSeqArr[k] ?? 0;
        if (kSeq > 0 && kSeq === handledNokSeq) continue;
        const impAt = L.nokImpactAt[k];
        if (impAt <= now) continue;
        const tte = impAt - now;
        if (tte > 0.42) continue;

        const isSpell = L.nokIsSpell[k] === 1;
        const dmg = L.nokDmg[k];
        const dodgeable = L.nokDodgeable[k] === 1;
        const reflectable = L.nokReflectable[k] === 1;
        if (isSpell && reflectable && D.resolveActiveReflect(unit)) continue;
        const worthySpell =
            isSpell &&
            (L.nokIsStunOrHeavy[k] === 1 || dmg >= myHp * 0.28 || myHpPct <= 0.42) &&
            !D.resolveMagicImmune(unit);
        const lethalAtk = !isSpell && dodgeable && dmg >= myHp * 0.85;
        if (!worthySpell && !lethalAtk) continue;

        if (!D.foundThreat || tte < D.threatTte) {
            D.foundThreat = true;
            D.threatSlot = k;
            D.threatSeq = kSeq;
            D.threatState = 1;
            D.threatIsProj = true;
            D.threatKind = 5;
            D.threatTte = tte;
            D.threatClearDist = 9999.0;
            D.threatStepDirX = (uKey & 1) === 0 ? 1.0 : -1.0;
            D.threatStepDirY = 0.0;
            D.threatIsRay = false;
            D.threatIsHigh = true;
            D.threatPiercesBkb = !isSpell;
            D.threatDisjointable = dodgeable;
            D.threatReflectable = reflectable;
            D.threatOriginX = ux;
            D.threatOriginY = uy;
        }
    }
}

function tryCastDirectionalShodoSaiParry(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    myTeam: DotaTeam,
    ux: number,
    uy: number,
    uz: number,
    tx: number,
    ty: number,
    curMana: number,
    silenced: boolean,
    now: number,
    markThreat: boolean,
): boolean {
    if (silenced || unit.HasModifier("modifier_kez_shodo_sai_parry")) return false;
    const shodoAb = unit.FindAbilityByName("kez_shodo_sai");
    if (!isReadyAffordable(shodoAb, curMana, false)) return false;

    let adx = tx - ux;
    let ady = ty - uy;
    const dSq = adx * adx + ady * ady;
    if (dSq < 4.0) {
        const fwd = unit.GetForwardVector();
        adx = fwd.x;
        ady = fwd.y;
        const fSq = adx * adx + ady * ady;
        if (fSq < 1e-4) {
            adx = 1.0;
            ady = 0.0;
        } else {
            const invF = 1.0 / mathSqrt(fSq);
            adx *= invF;
            ady *= invF;
        }
    } else {
        const invD = 1.0 / mathSqrt(dSq);
        adx *= invD;
        ady *= invD;
    }

    const aimVec = Core.getScratchOrderVec(ux + adx * 200.0, uy + ady * 200.0, uz);
    if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_POSITION, undefined, shodoAb.entindex(), aimVec)) {
        if (markThreat) {
            markThreatHandledByTier4(uKey, myTeam, shodoAb, false, now);
        } else {
            Nav.consumeSpellBudget(myTeam, true);
            if (!Round.actors.seen[uKey]) Round.actor(uKey);
            D.unitLastReflexAt[uKey] = now;
        }
        return true;
    }
    return false;
}

function resolveNokSourcePosIntoD(
    enemyCache: TeamSpatialCache,
    srcEnt: number,
    fallbackX: number,
    fallbackY: number,
): void {
    D.parryAimX = fallbackX;
    D.parryAimY = fallbackY;
    if (srcEnt >= 0 && srcEnt <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        const ci = enemyCache.idxByEnt[srcEnt];
        if (ci >= 0) {
            D.parryAimX = enemyCache.x[ci];
            D.parryAimY = enemyCache.y[ci];
            return;
        }
        const srcH = EntIndexToHScript(srcEnt as EntityIndex) as CDOTA_BaseNPC | undefined;
        if (srcH !== undefined && !srcH.IsNull()) {
            const sp = srcH.GetAbsOrigin();
            D.parryAimX = sp.x;
            D.parryAimY = sp.y;
        }
    }
}

function tryReactiveMeleeOrProjShodoSaiParry(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    myTeam: DotaTeam,
    enemyCache: TeamSpatialCache,
    ux: number,
    uy: number,
    uz: number,
    myPadHull: number,
    myHp: number,
    myHpPct: number,
    curMana: number,
    now: number,
): boolean {
    if (
        unit.IsSilenced() ||
        unit.HasModifier("modifier_kez_shodo_sai_parry") ||
        (myHpPct >= 0.35 && unit.HasModifier("modifier_kez_falcon_rush")) ||
        unit.HasModifier("modifier_phoenix_sun_ray") ||
        unit.HasModifier("modifier_ot_oh_phoenix_sun_ray") ||
        unit.HasModifier("modifier_juggernaut_blade_fury") ||
        !Nav.canSpendSpellBudget(myTeam, true)
    ) {
        return false;
    }
    const shodoAb = unit.FindAbilityByName("kez_shodo_sai");
    if (!isReadyAffordable(shodoAb, curMana, false)) return false;
    const saiOffenseReady =
        myHpPct > 0.72 &&
        (isReadyAffordable(unit.FindAbilityByName("kez_falcon_rush"), curMana, false) ||
            isReadyAffordable(unit.FindAbilityByName("kez_talon_toss"), curMana, false));

    const L = Core.getInternalHazardAndNokView();
    const handledNokSeq = D.unitHandledNokSeq[uKey] ?? 0;
    const hasLiveNok =
        L.nokGlobalStamp <= 0 ||
        (L.nokAccStamp[uKey] === L.nokGlobalStamp &&
            (L.nokAccFlags[uKey] & 1) !== 0 &&
            L.nokAccMinImpactAt[uKey] > now);
    if (hasLiveNok) {
        let bestK = -1;
        let bestTte = 0.36;
        for (let k = 0; k < 64; k++) {
            if (L.nokTargetEnt[k] !== uKey || L.nokIsSpell[k] !== 0) continue;
            const kSeq = L.nokSeq[k] ?? 0;
            if (kSeq > 0 && kSeq === handledNokSeq) continue;
            const impAt = L.nokImpactAt[k];
            if (impAt <= now) continue;
            const tte = impAt - now;
            if (tte > bestTte) continue;
            if (L.nokDmg[k] < myHp * (saiOffenseReady ? 0.24 : 0.12) && myHpPct > 0.65) continue;
            bestTte = tte;
            bestK = k;
        }
        if (bestK >= 0) {
            resolveNokSourcePosIntoD(enemyCache, L.nokSourceEnt[bestK] ?? -1, ux, uy);
            if (tryCastDirectionalShodoSaiParry(unit, uEntIdx, uKey, myTeam, ux, uy, uz, D.parryAimX, D.parryAimY, curMana, false, now, false)) {
                const kSeq = L.nokSeq[bestK] ?? 0;
                if (kSeq > 0) {
                    if (!Round.actors.seen[uKey]) Round.actor(uKey);
                    D.unitHandledNokSeq[uKey] = kSeq;
                }
                return true;
            }
        }
    }

    if (saiOffenseReady) return false;
    const n = enemyCache.count;
    let bestIdx = -1;
    let bestScore = -1.0;
    for (let i = 0; i < n; i++) {
        if (enemyCache.isOther[i] || enemyCache.isRanged[i] || enemyCache.isStunned[i] || enemyCache.isHexed[i]) continue;
        if (!enemyCache.isAttacking[i] || enemyCache.atkTgtEnt[i] !== uKey) continue;
        const dx = enemyCache.x[i] - ux;
        const dy = enemyCache.y[i] - uy;
        const reach = enemyCache.atkRange[i] + enemyCache.padHull[i] + myPadHull + 90.0;
        if (dx * dx + dy * dy > reach * reach) continue;
        const avgDmg = enemyCache.avgAtkDmg[i];
        if (!enemyCache.isPriorityCaster[i] && avgDmg < myHp * 0.08 && myHpPct > 0.65) continue;
        const sc = (enemyCache.isPriorityCaster[i] ? Core.TACTICAL.priorityCasterAttack : 0.0) + avgDmg;
        if (sc > bestScore) {
            bestScore = sc;
            bestIdx = i;
        }
    }
    if (bestIdx >= 0) {
        return tryCastDirectionalShodoSaiParry(
            unit, uEntIdx, uKey, myTeam, ux, uy, uz, enemyCache.x[bestIdx], enemyCache.y[bestIdx], curMana, false, now, false,
        );
    }
    return false;
}

function findWarmEnemyForSleight700(_myTeam: DotaTeam, enemyCache: TeamSpatialCache, ux: number, uy: number): number {
    const n = enemyCache.count;
    if (n <= 0) return -1;
    let bestIdx = -1;
    let bestDistSq = 700.0 * 700.0;
    for (let i = 0; i < n; i++) {
        if (enemyCache.isOther[i]) continue;
        const dx = enemyCache.x[i] - ux;
        const dy = enemyCache.y[i] - uy;
        const dSq = dx * dx + dy * dy;
        if (dSq <= bestDistSq) {
            bestDistSq = dSq;
            bestIdx = i;
        }
    }
    return bestIdx;
}

function tryCastO32ReactiveParry(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    myTeam: DotaTeam,
    enemyCache: TeamSpatialCache,
    ux: number,
    uy: number,
    uz: number,
    curMana: number,
    silenced: boolean,
    lineSnared: boolean,
    now: number,
): boolean {
    if (silenced || !D.threatIsHigh || D.threatTte > 0.35 || !OmgArbiter.hasAnyEquippedMutator(uKey)) {
        return false;
    }
    const abCnt = mathMin(28, unit.GetAbilityCount());
    const rooted = unit.IsRooted();
    const castRangeBonus = unit.GetCastRangeBonus();
    for (let i = 0; i < abCnt; i++) {
        const ab = unit.GetAbilityByIndex(i);
        if (!isReadyAffordable(ab, curMana, false) || ab.IsToggle()) continue;
        if (mathMax(0.0, ab.GetCastPoint()) > 0.25) continue;
        if (!OmgArbiter.queryAbilityMutatorInto(uKey, ab, now, D.mutQ)) continue;
        if (D.mutQ.idx !== 32 || !D.mutQ.readyIcd) continue;

        const beh = getSafeBehaviorBits(ab);
        if ((beh & AbilityBehavior.ROOT_DISABLES) !== 0 && (rooted || lineSnared)) continue;
        if ((beh & AbilityBehavior.NO_TARGET) !== 0) {
            if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, ab.entindex())) {
                markThreatHandledByTier4(uKey, myTeam, ab, false, now);
                return true;
            }
            continue;
        }
        const rawR = ab.GetCastRange(Core.ZERO_VEC, undefined);
        const effR = (rawR > 0 ? rawR : 600.0) + castRangeBonus;
        if ((beh & AbilityBehavior.UNIT_TARGET) !== 0) {
            const tTeam = ab.GetAbilityTargetTeam();
            if ((tTeam & UnitTargetTeam.FRIENDLY) !== 0) {
                if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_TARGET, uEntIdx, ab.entindex())) {
                    markThreatHandledByTier4(uKey, myTeam, ab, false, now);
                    return true;
                }
            }
            if ((tTeam & UnitTargetTeam.ENEMY) !== 0) {
                let bestCi = -1;
                let bestDSq = effR * effR;
                for (let ci = 0; ci < enemyCache.count; ci++) {
                    if (enemyCache.isOther[ci]) continue;
                    const dx = enemyCache.x[ci] - ux;
                    const dy = enemyCache.y[ci] - uy;
                    const dSq = dx * dx + dy * dy;
                    if (dSq <= bestDSq) {
                        bestDSq = dSq;
                        bestCi = ci;
                    }
                }
                if (
                    bestCi >= 0 &&
                    Core.issueValidatedOrder(
                        uEntIdx,
                        UnitOrder.CAST_TARGET,
                        enemyCache.entIdx[bestCi] as EntityIndex,
                        ab.entindex(),
                    )
                ) {
                    markThreatHandledByTier4(uKey, myTeam, ab, false, now);
                    return true;
                }
            }
            continue;
        }
        if ((beh & AbilityBehavior.POINT) !== 0) {
            let aimX = Core.clampUnitArenaX(ux + D.threatStepDirX * 140.0);
            let aimY = Core.clampUnitArenaY(uy + D.threatStepDirY * 140.0);
            let aimZ = uz;
            let bestDSq = effR * effR;
            for (let ci = 0; ci < enemyCache.count; ci++) {
                if (enemyCache.isOther[ci]) continue;
                const dx = enemyCache.x[ci] - ux;
                const dy = enemyCache.y[ci] - uy;
                const dSq = dx * dx + dy * dy;
                if (dSq <= bestDSq) {
                    bestDSq = dSq;
                    aimX = enemyCache.x[ci];
                    aimY = enemyCache.y[ci];
                    aimZ = enemyCache.z[ci];
                }
            }
            const pVec = Core.getScratchOrderVec(aimX, aimY, aimZ);
            if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_POSITION, undefined, ab.entindex(), pVec)) {
                markThreatHandledByTier4(uKey, myTeam, ab, false, now);
                return true;
            }
        }
    }
    return false;
}

function tryExecuteTier4CapabilityEvasion(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    myTeam: DotaTeam,
    enemyCache: TeamSpatialCache,
    ux: number,
    uy: number,
    uz: number,
    myHp: number,
    curMana: number,
    maxMana: number,
    inSunRay: boolean,
    inBladeFury: boolean,
    hasActiveLotus: boolean,
    isMagicImmune: boolean,
    now: number,
): boolean {
    if (D.threatTte > 0.38 || !Nav.canSpendSpellBudget(myTeam, true)) {
        return false;
    }
    const silenced = unit.IsSilenced();
    const forbidSelfBanishOrBlink = inSunRay || inBladeFury;
    const lineSnared = !isMagicImmune && OmgArbiter.hasArmedEnemySnare(unit);

    snapshotReadyEvasionItems(unit, curMana);

    // 1. `spell_reflect`: `Counterspell` / `Lotus Orb` ONLY when `D.threatIsProj` or `UNIT_WINDUP` is still pre-cast (`st === 1`);
    //    `Spiked Carapace` works on post-cast damage delay (`st === 2`) as well:
    if (D.threatReflectable) {
        const allowSpellAbsorb = D.threatIsProj || D.threatState === 1;
        const refList = allowSpellAbsorb ? SELF_REFLECT_PRECAST_SPELLS : SELF_REFLECT_POSTCAST_SPELLS;
        const refAb = findReadyHeroAbilityFromList(unit, refList, curMana, silenced);
        if (refAb !== undefined && Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, refAb.entindex())) {
            markThreatHandledByTier4(uKey, myTeam, refAb, false, now);
            return true;
        }
        if (
            allowSpellAbsorb &&
            D.readyLotus !== undefined &&
            !hasActiveLotus &&
            castItemSafe(unit, uEntIdx, D.readyLotus, UnitOrder.CAST_TARGET, unit)
        ) {
            markThreatHandledByTier4(uKey, myTeam, D.readyLotus, false, now);
            return true;
        }
    }

    // 1b. Directional `POINT` reactive parry (`kez_shodo_sai`) aimed toward threat / attacker origin:
    if (!forbidSelfBanishOrBlink && !silenced) {
        let tx = D.threatOriginX;
        let ty = D.threatOriginY;
        if (D.threatIsProj && D.threatSlot >= 0) {
            const L = Core.getInternalHazardAndNokView();
            resolveNokSourcePosIntoD(enemyCache, L.nokSourceEnt[D.threatSlot] ?? -1, ux, uy);
            tx = D.parryAimX;
            ty = D.parryAimY;
        }
        if (tryCastDirectionalShodoSaiParry(unit, uEntIdx, uKey, myTeam, ux, uy, uz, tx, ty, curMana, false, now, true)) {
            return true;
        }
    }

    // A real cast windup can block an imminent heavy hit.
    if (tryCastO32ReactiveParry(unit, uEntIdx, uKey, myTeam, enemyCache, ux, uy, uz, curMana, silenced, lineSnared, now)) {
        return true;
    }

    // 2. `disjoint`: stationary disjoint (`Phase Shift`, `Sleight`, `Flicker`, normal `Manta`; `tw_manta` ranked AFTER `Blink`/`Outworld Staff`/`Wind Waker` when `maxMana >= 300`!):
    if (D.threatDisjointable && !forbidSelfBanishOrBlink) {
        const selfDisj = findReadyHeroAbilityFromList(unit, SELF_DISJOINT_NO_TGT, curMana, silenced);
        if (selfDisj !== undefined && Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, selfDisj.entindex())) {
            markThreatHandledByTier4(uKey, myTeam, selfDisj, true, now);
            return true;
        }
        if (!silenced) {
            const sleight = unit.FindAbilityByName("ember_spirit_sleight_of_fist");
            if (isReadyAffordable(sleight, curMana, false)) {
                const sIdx = findWarmEnemyForSleight700(myTeam, enemyCache, ux, uy);
                if (sIdx >= 0) {
                    const posVec = Core.getScratchOrderVec(enemyCache.x[sIdx], enemyCache.y[sIdx], enemyCache.z[sIdx]);
                    if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_POSITION, undefined, sleight.entindex(), posVec)) {
                        markThreatHandledByTier4(uKey, myTeam, sleight, true, now);
                        return true;
                    }
                }
            }
        }
        if (!lineSnared && D.readyFlicker !== undefined && castItemSafe(unit, uEntIdx, D.readyFlicker, UnitOrder.CAST_NO_TARGET)) {
            markThreatHandledByTier4(uKey, myTeam, D.readyFlicker, true, now);
            return true;
        }
        if (D.readyManta !== undefined && castItemSafe(unit, uEntIdx, D.readyManta, UnitOrder.CAST_NO_TARGET)) {
            markThreatHandledByTier4(uKey, myTeam, D.readyManta, true, now);
            return true;
        }
        if (
            maxMana < Core.TACTICAL.mantaMana &&
            D.readyTwManta !== undefined &&
            castItemSafe(unit, uEntIdx, D.readyTwManta, UnitOrder.CAST_NO_TARGET)
        ) {
            markThreatHandledByTier4(uKey, myTeam, D.readyTwManta, true, now);
            return true;
        }
    }

    // Positional Blink / Mobility Dash (works for BOTH `disjoint` AND unavoidable `RAY`/`CIRCLE`/`CONE` AoEs):
    if ((D.threatDisjointable || D.threatKind <= 2) && !forbidSelfBanishOrBlink && !unit.IsRooted() && !lineSnared) {
        let escDirX = D.threatStepDirX;
        let escDirY = D.threatStepDirY;
        if (D.threatIsRay) {
            const cv = D.threatCrossVal;
            const sgn = mathAbs(cv) >= 4.0 ? (cv > 0.0 ? 1 : -1) : (uKey & 1) === 0 ? 1 : -1;
            escDirX *= sgn;
            escDirY *= sgn;
        }
        if (computeSafeBlinkEscapeCoords(ux, uy, uz, escDirX, escDirY, 220.0, 480.0, 380.0, 64.0)) {
            if (D.readyBlink !== undefined) {
                const bVec = Core.getScratchOrderVec(D.outEscX, D.outEscY, D.outEscZ);
                if (castItemSafe(unit, uEntIdx, D.readyBlink, UnitOrder.CAST_POSITION, undefined, bVec)) {
                    markThreatHandledByTier4(uKey, myTeam, D.readyBlink, true, now);
                    return true;
                }
            }
            const dashAb = findReadyHeroAbilityFromList(unit, POSITIONAL_DISJOINT_SPELLS, curMana, silenced);
            if (dashAb !== undefined) {
                const dashNm = dashAb.GetAbilityName();
                const isVanillaBall = dashNm === "storm_spirit_ball_lightning";
                const isOtBall = dashNm === "ot_storm_spirit_ball_lightning";
                let okZip = true;
                if (isVanillaBall) {
                    okZip =
                        curMana >= Core.getEffManaCost(dashAb) + (Core.TACTICAL.spiritZipFlatMana + 0.0065 * maxMana) * 2.35 &&
                        computeSafeBlinkEscapeCoords(ux, uy, uz, escDirX, escDirY, 135.0, 225.0, 165.0, 88.0);
                } else if (isOtBall) {
                    okZip = curMana >= Core.getEffManaCost(dashAb);
                }
                if (okZip) {
                    const zVec = Core.getScratchOrderVec(D.outEscX, D.outEscY, D.outEscZ);
                    if (Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_POSITION, undefined, dashAb.entindex(), zVec)) {
                        markThreatHandledByTier4(uKey, myTeam, dashAb, true, now);
                        return true;
                    }
                }
            }
        }
    }

    // 3. `invuln_banish`: `Phase Shift`, `Raptor Dance`, `Tricks`, `Outworld Staff`, `Eul's`, `Wind Waker`, `Astral`, `Disruption`:
    if (D.threatTte <= 0.32 && !forbidSelfBanishOrBlink) {
        const invAb = findReadyHeroAbilityFromList(unit, SELF_INVULN_NO_TGT, curMana, silenced);
        if (invAb !== undefined && Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, invAb.entindex())) {
            markThreatHandledByTier4(uKey, myTeam, invAb, true, now);
            return true;
        }
        if (
            D.readyOutworldStaff !== undefined &&
            !isMagicImmune &&
            !unit.HasModifier("modifier_life_stealer_rage") &&
            !unit.HasModifier("modifier_item_satanic_unholy") &&
            !unit.HasModifier("modifier_ot_tw_satanic_unholy") &&
            Core.getIncomingSpellAndProjBurstOnEnt(uKey, now) >= myHp * 0.90 &&
            castItemSafe(unit, uEntIdx, D.readyOutworldStaff, UnitOrder.CAST_NO_TARGET)
        ) {
            markThreatHandledByTier4(uKey, myTeam, D.readyOutworldStaff, true, now);
            return true;
        }
        const selfBanishAb = findReadyHeroAbilityFromList(unit, SELF_BANISH_UNIT_TGT, curMana, silenced);
        if (selfBanishAb !== undefined && Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_TARGET, uEntIdx, selfBanishAb.entindex())) {
            markThreatHandledByTier4(uKey, myTeam, selfBanishAb, true, now);
            return true;
        }
        if (D.readyCyclone !== undefined && castItemSafe(unit, uEntIdx, D.readyCyclone, UnitOrder.CAST_TARGET, unit)) {
            markThreatHandledByTier4(uKey, myTeam, D.readyCyclone, true, now);
            return true;
        }
    }

    // 3b. Preserve the mana reserve for Manta after trying the cheaper escapes.
    if (
        D.readyTwManta !== undefined &&
        !forbidSelfBanishOrBlink &&
        (D.threatDisjointable || D.threatTte <= 0.32) &&
        canCastTwMantaSafe(unit, D.readyTwManta, uKey, curMana, maxMana, myHp, now) &&
        castItemSafe(unit, uEntIdx, D.readyTwManta, UnitOrder.CAST_NO_TARGET)
    ) {
        markThreatHandledByTier4(uKey, myTeam, D.readyTwManta, true, now);
        return true;
    }

    // 4. `debuff_immune`: `Blade Fury`, `Rage`, `BKB`, `tw_black_king_bar`, `Minotaur Horn` against non-piercing magic stuns/burst:
    if (!D.threatPiercesBkb && D.threatIsHigh && !isMagicImmune) {
        const immAb = findReadyHeroAbilityFromList(unit, DEBUFF_IMMUNE_SPELLS, curMana, silenced);
        if (immAb !== undefined && Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, immAb.entindex())) {
            markThreatHandledByTier4(uKey, myTeam, immAb, false, now);
            return true;
        }
        if (D.readyBkb !== undefined && castItemSafe(unit, uEntIdx, D.readyBkb, UnitOrder.CAST_NO_TARGET)) {
            markThreatHandledByTier4(uKey, myTeam, D.readyBkb, false, now);
            return true;
        }
    }

    return false;
}

function hasAcuteMeleeFocusBurstCandidate(myCache: TeamSpatialCache, myCacheIdx: number): boolean {
    if (myCacheIdx < 0 || myCacheIdx >= myCache.count) return false;
    if (myCache.hpPct[myCacheIdx] > 0.42) return false;
    return (myCache.lockAttackerCnt[myCacheIdx] ?? 0) >= 1 || (myCache.focusDps15s[myCacheIdx] ?? 0.0) > 0.0;
}

function tryEmergencyAcuteFocusImmunityReflex(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    myTeam: DotaTeam,
    myCache: TeamSpatialCache,
    myCacheIdx: number,
    myHp: number,
    hpPct: number,
    curMana: number,
    inSunRay: boolean,
    isMagicImmune: boolean,
    now: number,
): boolean {
    if (isMagicImmune || inSunRay || myCacheIdx < 0 || myCacheIdx >= myCache.count) return false;
    if (hpPct > 0.42) return false;
    const lockAttackerCnt = myCache.lockAttackerCnt[myCacheIdx] ?? 0;
    const focusDps15s = myCache.focusDps15s[myCacheIdx] ?? 0.0;
    if (lockAttackerCnt < 1 && focusDps15s <= 0.0) return false;

    const burstNow = (myCache.estIncomingDmg[myCacheIdx] ?? 0.0) * 0.5 + Core.getIncomingSpellAndProjBurstOnEnt(uKey, now);
    const dpsPerSec = focusDps15s * (2.0 / 3.0);
    const remHp = mathMax(0.0, myHp - burstNow);
    const estTtd = dpsPerSec > Core.TACTICAL.emergencyDpsMin ? remHp / dpsPerSec : burstNow >= myHp ? 0.0 : 999.0;
    if (estTtd > 2.2 && !(hpPct <= 0.30 && lockAttackerCnt >= 1)) return false;
    if (!Nav.canSpendSpellBudget(myTeam, true)) return false;

    const silenced = myCache.isSilenced[myCacheIdx] || unit.IsSilenced();
    const immAb = findReadyHeroAbilityFromList(unit, DEBUFF_IMMUNE_SPELLS, curMana, silenced);
    if (immAb !== undefined && Core.issueValidatedOrder(uEntIdx, UnitOrder.CAST_NO_TARGET, undefined, immAb.entindex())) {
        markThreatHandledByTier4(uKey, myTeam, immAb, false, now, false);
        return true;
    }
    if (!unit.IsMuted()) {
        snapshotReadyEvasionItems(unit, curMana);
        if (D.readyBkb !== undefined && castItemSafe(unit, uEntIdx, D.readyBkb, UnitOrder.CAST_NO_TARGET)) {
            markThreatHandledByTier4(uKey, myTeam, D.readyBkb, false, now, false);
            return true;
        }
    }
    return false;
}

export function stepUnitDodgeAndReflex(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    myTeam: DotaTeam,
    myCache: TeamSpatialCache,
    enemyCache: TeamSpatialCache,
    myCacheIdx: number,
    ux: number,
    uy: number,
    uz: number,
    atkTimingState: number,
    isPriorityCaster: boolean,
    now: number,
): boolean {
    if (!IsServer() || uKey <= 0 || uKey > Core.MAX_ENTITY_TRAIT_SLOTS) return false;
    if (!isPriorityCaster) return false;

    if (now - (D.unitLastReflexAt[uKey] ?? 0) < 0.16) return false;

    const L = Core.getInternalHazardAndNokView();
    let hasHazOrNok = true;
    let hasAcuteFocus = false;
    let capMask = -1;
    if (L.nokGlobalStamp > 0) {
        const enemyTeamSlot = myTeam === DotaTeam.GOODGUYS ? 1 : 0;
        const hasEnemyHaz = L.activeHazCountByTeam[enemyTeamSlot] > 0;
        const hasLiveNok =
            L.nokAccStamp[uKey] === L.nokGlobalStamp &&
            (L.nokAccFlags[uKey] & 1) !== 0 &&
            L.nokAccMinImpactAt[uKey] > now;
        hasHazOrNok = hasEnemyHaz || hasLiveNok;
        if (!hasHazOrNok) {
            hasAcuteFocus = hasAcuteMeleeFocusBurstCandidate(myCache, myCacheIdx);
            if (!hasAcuteFocus) {
                capMask = D.resolveCapMask(unit, uKey);
                if ((capMask & 2) === 0) return false;
            }
        }
    }

    D.evalImmState = 0;
    D.evalBladeFury = false;
    D.evalReflectState = 0;
    D.evalLotus = false;
    D.evalSunRayState = 0;

    const myPadHull = myCacheIdx >= 0 ? myCache.padHull[myCacheIdx] : mathMax(12, unit.GetPaddedCollisionRadius());
    const myHp = myCacheIdx >= 0 ? myCache.hp[myCacheIdx] : unit.GetHealth();
    const myHpPct = myCacheIdx >= 0 ? myCache.hpPct[myCacheIdx] : mathMax(0.01, myHp / mathMax(1, unit.GetMaxHealth()));
    const myIdealMs = myCacheIdx >= 0 ? myCache.idealMs[myCacheIdx] : unit.GetIdealSpeed();
    const curMana = myCacheIdx >= 0 ? myCache.mana[myCacheIdx] : unit.GetMana();

    if (hasHazOrNok) {
        scanImminentThreatsOnUnit(
            unit,
            uKey,
            myTeam,
            ux,
            uy,
            myPadHull,
            myHp,
            myHpPct,
            now,
        );
    } else {
        D.foundThreat = false;
    }
    if (!D.foundThreat) {
        if (capMask < 0) capMask = D.resolveCapMask(unit, uKey);
        if (
            (capMask & 2) !== 0 &&
            tryReactiveMeleeOrProjShodoSaiParry(
                unit,
                uEntIdx,
                uKey,
                myTeam,
                enemyCache,
                ux,
                uy,
                uz,
                myPadHull,
                myHp,
                myHpPct,
                curMana,
                now,
            )
        ) {
            return true;
        }
        if (hasHazOrNok) {
            hasAcuteFocus = hasAcuteMeleeFocusBurstCandidate(myCache, myCacheIdx);
        }
        if (!hasAcuteFocus) return false;
        return tryEmergencyAcuteFocusImmunityReflex(
            unit,
            uEntIdx,
            uKey,
            myTeam,
            myCache,
            myCacheIdx,
            myHp,
            myHpPct,
            curMana,
            D.resolveInSunRay(unit),
            D.resolveMagicImmune(unit),
            now,
        );
    }

    const inSunRay = D.resolveInSunRay(unit);
    const canMove = !inSunRay && unit.HasMovementCapability() && !unit.IsRooted() && myIdealMs >= 80.0;
    let canOutwalk =
        canMove &&
        D.threatKind <= 2 &&
        D.threatClearDist > 0.0 &&
        D.threatClearDist / mathMax(110.0, myIdealMs) <= D.threatTte + 0.07;

    // Already actively executing a dodge sidestep lease that can outwalk this AoE -> don't burn a second token or Tier-4 CD:
    if (canOutwalk && Nav.hasActiveDodgeLease(uKey, now) && (myCacheIdx >= 0 ? myCache.isMoving[myCacheIdx] : unit.IsMoving())) {
        return false;
    }

    // Tier 2 (Backswing / Free-Move VO Sidestep, suppressed for `AS >= 500` Turrets while actively attacking) & Tier 3 (Lethal/Stun):
    if (canOutwalk && Nav.canSpendReflexDodgeBudget(myTeam)) {
        const dispAs = myCacheIdx >= 0 ? myCache.displayAs[myCacheIdx] : unit.GetDisplayAttackSpeed();
        const turretSuppressMinor =
            !D.threatIsHigh &&
            Core.isUnitHighAsTurret(unit, uKey, dispAs) &&
            ((myCacheIdx >= 0 && myCache.isAttacking[myCacheIdx]) || atkTimingState !== 0 || unit.IsAttacking());
        const allowFootwork = D.threatIsHigh ? true : !turretSuppressMinor && atkTimingState !== 1;

        if (allowFootwork) {
            let dirX = D.threatStepDirX;
            let dirY = D.threatStepDirY;

            if (D.threatIsRay) {
                let sgn: number;
                if (now < (D.lockedChiralityUntil[uKey] ?? 0) && D.lockedHazardSlot[uKey] === D.threatSlot) {
                    sgn = D.lockedChiralitySign[uKey] >= 0 ? 1 : -1;
                } else {
                    const cv = D.threatCrossVal;
                    sgn = mathAbs(cv) >= 4.0 ? (cv > 0.0 ? 1 : -1) : (uKey & 1) === 0 ? 1 : -1;
                }
                dirX = D.threatStepDirX * sgn;
                dirY = D.threatStepDirY * sgn;

                const stepDist = mathMax(88.0, mathMin(240.0, D.threatClearDist));
                let gx = Core.clampUnitArenaX(ux + dirX * stepDist);
                let gy = Core.clampUnitArenaY(uy + dirY * stepDist);
                let okWalk = Nav.isRayWalkableToGoal(ux, uy, uz, gx, gy, 48.0);
                if (!okWalk) {
                    sgn = -sgn;
                    dirX = D.threatStepDirX * sgn;
                    dirY = D.threatStepDirY * sgn;
                    gx = Core.clampUnitArenaX(ux + dirX * (stepDist + 48.0));
                    gy = Core.clampUnitArenaY(uy + dirY * (stepDist + 48.0));
                    okWalk = Nav.isRayWalkableToGoal(ux, uy, uz, gx, gy, 48.0);
                }

                if (okWalk && (gx - ux) * (gx - ux) + (gy - uy) * (gy - uy) >= 24.0 * 24.0) {
                    const gz = Nav.getArenaCellZ(gx, gy);
                    let resumeEnt = -1;
                    const atkTgt = unit.GetAttackTarget();
                    if (atkTgt !== undefined && !atkTgt.IsNull() && atkTgt.IsAlive()) {
                        resumeEnt = atkTgt.entindex() as number;
                    }
                    const leaseDur = mathMax(0.18, mathMin(0.42, D.threatTte + 0.08));
                    const moveVec = Core.getScratchOrderVec(gx, gy, gz);
                    if (Core.issueValidatedOrder(uEntIdx, UnitOrder.MOVE_TO_POSITION, undefined, undefined, moveVec)) {
                        if (!Round.actors.seen[uKey]) Round.actor(uKey);
                        D.lockedChiralitySign[uKey] = sgn;
                        D.lockedChiralityUntil[uKey] = now + 0.55;
                        D.lockedHazardSlot[uKey] = D.threatSlot;
                        D.unitLastReflexAt[uKey] = now;
                        Nav.consumeReflexDodgeBudget(myTeam);
                        Nav.leaseDodgeSidestep(uKey, resumeEnt, now + leaseDur, now);
                        return true;
                    }
                } else if (!okWalk) {
                    canOutwalk = false;
                }
            } else {
                const stepDist = mathMax(92.0, mathMin(260.0, D.threatClearDist));
                const rawGx = ux + dirX * stepDist;
                const rawGy = uy + dirY * stepDist;
                if (
                    Nav.computeCornerEscapePoint(
                        uKey,
                        ux,
                        uy,
                        uz,
                        ux - dirX * 120.0,
                        uy - dirY * 120.0,
                        rawGx,
                        rawGy,
                        Core.getActiveArenaOriginX(),
                        Core.getActiveArenaOriginY(),
                        Core.getActiveArenaClampHalfX(),
                        Core.getActiveArenaClampHalfY(),
                        now,
                        Core.clampUnitArenaX,
                        Core.clampUnitArenaY,
                    )
                ) {
                    const gx = Nav.getOutCarrotX();
                    const gy = Nav.getOutCarrotY();
                    const gz = Nav.getOutCarrotZ();
                    let resumeEnt = -1;
                    const atkTgt = unit.GetAttackTarget();
                    if (atkTgt !== undefined && !atkTgt.IsNull() && atkTgt.IsAlive()) {
                        resumeEnt = atkTgt.entindex() as number;
                    }
                    const leaseDur = mathMax(0.18, mathMin(0.42, D.threatTte + 0.08));
                    const moveVec = Core.getScratchOrderVec(gx, gy, gz);
                    if (Core.issueValidatedOrder(uEntIdx, UnitOrder.MOVE_TO_POSITION, undefined, undefined, moveVec)) {
                        if (!Round.actors.seen[uKey]) Round.actor(uKey);
                        D.unitLastReflexAt[uKey] = now;
                        Nav.consumeReflexDodgeBudget(myTeam);
                        Nav.leaseDodgeSidestep(uKey, resumeEnt, now + leaseDur, now);
                        return true;
                    }
                } else {
                    canOutwalk = false;
                }
            }
        }
    }

    // Tier 4: Capability-Matched Hero OR Item Evasion ONLY when footwork physically cannot clear or vs projectiles/unit-windups:
    if (!canOutwalk || D.threatIsProj || D.threatKind === 3) {
        const maxMana = myCacheIdx >= 0 ? mathMax(1, myCache.maxMana[myCacheIdx]) : mathMax(1, unit.GetMaxMana());
        const isMagicImmune = D.resolveMagicImmune(unit);
        const hasActiveLotus =
            D.evalReflectState !== 0 ? D.evalLotus : unit.HasModifier("modifier_item_lotus_orb_active");
        if (
            tryExecuteTier4CapabilityEvasion(
                unit,
                uEntIdx,
                uKey,
                myTeam,
                enemyCache,
                ux,
                uy,
                uz,
                myHp,
                curMana,
                maxMana,
                inSunRay,
                D.evalBladeFury,
                hasActiveLotus,
                isMagicImmune,
                now,
            )
        ) {
            return true;
        }
    }

    if (!hasAcuteMeleeFocusBurstCandidate(myCache, myCacheIdx)) return false;
    return tryEmergencyAcuteFocusImmunityReflex(
        unit,
        uEntIdx,
        uKey,
        myTeam,
        myCache,
        myCacheIdx,
        myHp,
        myHpPct,
        curMana,
        inSunRay,
        D.resolveMagicImmune(unit),
        now,
    );
}

export function shouldReserveEvasionAbility(
    unit: CDOTA_BaseNPC,
    abName: string,
    _myTeam: DotaTeam,
    enemyCache: TeamSpatialCache,
    casterHpPct: number,
    curMana: number,
    maxMana: number,
): boolean {
    if (!IsServer() || enemyCache.count <= 0) return false;

    // Storm Spirit `>= 20%` mana reserve for vanilla Ball Lightning, or fixed mana cost for `ot_storm_spirit_ball_lightning`:
    if (maxMana >= Core.TACTICAL.escapeMana && casterHpPct > 0.28) {
        if (abName === "storm_spirit_ball_lightning") {
            if (curMana < maxMana * 0.26 && casterHpPct > 0.35) return true;
        } else if (unit.HasAbility("storm_spirit_ball_lightning")) {
            if (curMana < maxMana * 0.20) return true;
        } else if (abName !== "ot_storm_spirit_ball_lightning") {
            const otBall = unit.FindAbilityByName("ot_storm_spirit_ball_lightning");
            if (otBall !== undefined && !otBall.IsNull() && otBall.GetLevel() > 0 && otBall.IsCooldownReady()) {
                const fixedReserve = mathMax(Core.TACTICAL.spiritReserveMana, Core.getEffManaCost(otBall));
                if (curMana < fixedReserve + Core.TACTICAL.spiritExtraMana && casterHpPct > 0.35) return true;
            }
        }
    }

    // Hold pure reactive parry/phase cooldowns until actual projectile or hazard windup arrives:
    if (PURE_REACTIVE_RESERVE_IDS[abName] === true) {
        if (casterHpPct <= 0.24) return false;
        const uKey = unit.entindex() as number;
        const now = GameRules.GetGameTime();
        if (Core.getIncomingImpactEtaOnEnt(uKey, now) <= 0.45) return false;
        if (Core.getIncomingSpellAndProjBurstOnEnt(uKey, now) >= mathMax(Core.TACTICAL.escapeBurst, unit.GetHealth() * 0.25)) return false;
        return true;
    }

    return false;
}
