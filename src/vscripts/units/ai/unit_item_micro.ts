/**
 * Item targeting, sequencing and toggle decisions.
 *
 *   - `CanBreakLinken` 2-step sequencer (pops `Sphere` with lowest-value item/spell before `Hex`/`Doom`/`Duel`/`Scythe`/`Nullifier`/`Abyssal`,
 *     while strictly vetoing reflectable poppers on `MIRROR_SHIELD`/`LOTUS` `EB006`/`EB011`!).
 *   - Adversarial safeguards: `Silver Edge` Break guard, `Pike` 4-shot pin, `Nullifier` vs `tw_ancient_nullifier`, `E-Blade` caster+ally right-click veto,
 *     `Meteor Hammer`/`Starforge` `IsRooted()` support, `Havoc Hammer`/`Pike`/`Psychic Headband` locked-zone knockback guards,
 *     and zero-oscillation `tw_revenants_rapier` / `berserkers_sabatons` toggles.
 */

import * as Round from "./round_slots";
import { ACTIVE_ITEM_SLOTS } from "../../shared/equipment_slots";
import { getRuntimeHost } from "../../core/combat_runtime_host";
import {
    UnitFlag,
    UnitFlag2,
    UnitStateSoA,
    hasUnitFlag,
    hasUnitFlag2,
    isHeroTargetEligible,
} from "../../core/unit_state_soa";
import { AiCastTier, type AiCastSpec } from "../../data/ai_cast_specs_generated";
import { isEquipmentMuted, itemRoundEpoch, resolveItemKvValue, scaledItemValue } from "../../items/ot_timewarped_common";
import { UnitEventHub } from "../combat_event_hub";
import * as Core from "./iaus_core";
import * as Nav from "./small_grid_nav";
import { syncCommanderSlot15TpOverride } from "./small_grid_nav";
import * as Hints from "./unit_ai_hints";
import { isTargetInLockedTeamZone, type TacticalEvalContext } from "./unit_ability_micro";

const enum CachedItemEntKind {
    UNCACHED = 0,
    GENERIC = 1,
    LOCKED_ON_TOGGLE = 3,
}

const HIGH_IMPACT_LINKEN_PAYOFFS: Readonly<Record<string, true>> = {
    item_sheepstick: true, item_abyssal_blade: true, item_ot_tw_abyssal_blade: true,
    item_nullifier: true, item_ot_tw_ancient_nullifier: true, item_bloodthorn: true, item_ot_tw_bloodthorn: true,
    lion_voodoo: true, shadow_shaman_voodoo: true, doom_bringer_doom: true, legion_commander_duel: true,
    batrider_flaming_lasso: true, beastmaster_primal_roar: true, necrolyte_reapers_scythe: true,
    bane_fiends_grip: true, winter_wyvern_winters_curse: true, pudge_dismember: true,
    lina_laguna_blade: true, lion_finger_of_death: true, bloodseeker_rupture: true, morphling_adaptive_strike_str: true,
    ot_winter_wyvern_winters_curse: true, ot_batrider_flaming_lasso: true, ot_terrorblade_sunder: true,
    ot_obsidian_destroyer_astral_imprisonment: true, ot_shadow_demon_disruption: true, ot_rubick_spell_steal: true,
    ot_enchantress_enchant: true, ot_broodmother_spawn_spiderlings: true,
    ot_bane_nightmare: true, ot_spectre_shadow_step: true,
};

const CHEAP_LINKEN_POP_PRIORITY: Readonly<Record<string, number>> = {
    item_medallion_of_courage: 1, item_bullwhip: 2, item_paintball: 2,
    item_psychic_headband: 3, item_force_staff: 4, item_hurricane_pike: 5,
    item_rod_of_atos: 6, item_clumsy_net: 6, item_crippling_crossbow: 7,
    item_diffusal_blade: 8, item_ot_tw_disperser: 8, item_disperser: 9,
    item_heavens_halberd: 10, item_skypiercer: 10, item_ot_tw_solar_crest: 11,
    item_orchid: 13, item_dagon: 14, item_dagon_2: 14, item_dagon_3: 14, item_dagon_4: 14, item_dagon_5: 15,
};

/** Safe harmless non-disabling Linken poppers permitted even when `MIRROR_SHIELD` / `LOTUS` reflects back onto caster. */
const REFLECT_SAFE_LINKEN_POPPERS: Readonly<Record<string, true>> = {
    item_medallion_of_courage: true,
    item_bullwhip: true,
    item_paintball: true,
    item_ot_tw_solar_crest: true,
};

const PASSIVE_HEAVY_HERO_SUBSTR: readonly string[] = [
    "bristleback", "phantom_assassin", "spectre", "huskar", "abaddon",
    "tidehunter", "dragon_knight", "enchantress", "viper", "shredder", "necrol",
    "skeleton_king", "drow_ranger", "juggernaut", "chaos_knight",
];

const FLAT_RESTORE_ITEMS: Readonly<Record<string, true>> = {
    item_magic_wand: true, item_magic_stick: true, item_cheese: true,
    item_faerie_fire: true, item_greater_faerie_fire: true, item_holy_locket: true,
    item_mekansm: true, item_guardian_greaves: true, item_ot_tw_guardian_greaves: true,
    item_arcane_boots: true, item_arcane_ring: true,
};

export function isHighImpactLinkenPayoff(abId: string): boolean {
    return HIGH_IMPACT_LINKEN_PAYOFFS[abId] === true;
}

/** Single module state table (`1` LuaJIT upvalue across all functions). */
const IM = {
    itemEntKind: [] as number[],
    itemEntRef: [] as (CDOTA_Item | undefined)[],
    itemEntName: [] as (string | undefined)[],
    passiveBreakTrait: [] as number[],
    windWakerSteerNextAt: [] as number[],
    pikePinNextAt: [] as number[],
    breakFocusNextAt: [] as number[],
    reservedSilenceUntil: [] as number[],
    reservedDisarmUntil: [] as number[],
    ebladeImpactAt: [] as number[],
    silverEdgeBreakTarget: [] as number[],

    // Per-unit refresh, spell-count & pre-spike context populated by `unit_tactical_ai`:
    readyMajorUltCount: 0,
    readyMajorItemCount: 0,
    spentMajorItemCount: 0,
    spentSurvivalItemOnCd: false,
    postRefreshManaNeed: 0,
    readySpellCount: 0,
    preSpikeUrgent: false,
    preSpikeL12: 0,
    preSpikeLockCnt: 0,
    preSpikeImminentStun: false,
    cmdEntIdx: -1,
    cmdKeystoneFlags: 0,

    // Single-pass current-unit item prepass cache (`0` duplicate `GetItemInSlot` loops!):
    snapUnitKey: -1,
    snapTickSeq: -1,
    snapCount: 0,
    snapItems: [
        undefined, undefined, undefined, undefined, undefined, undefined,
        undefined, undefined, undefined, undefined, undefined,
    ] as (CDOTA_Item | undefined)[],
};

if (IsServer()) {
    for (let s = 0; s <= Core.MAX_ENTITY_TRAIT_SLOTS; s++) {
        IM.itemEntKind[s] = CachedItemEntKind.UNCACHED;
        IM.itemEntRef[s] = undefined;
        IM.itemEntName[s] = undefined;
        IM.passiveBreakTrait[s] = 0;
        IM.windWakerSteerNextAt[s] = 0;
        IM.pikePinNextAt[s] = 0;
        IM.breakFocusNextAt[s] = 0;
        IM.reservedSilenceUntil[s] = 0;
        IM.reservedDisarmUntil[s] = 0;
        IM.ebladeImpactAt[s] = 0;
        IM.silverEdgeBreakTarget[s] = -1;
    }
}

export function reserveSilenceWindow(eIdx: number, untilTime: number): void {
    if (eIdx > 0 && eIdx <= Core.MAX_ENTITY_TRAIT_SLOTS && untilTime > (IM.reservedSilenceUntil[eIdx] ?? 0)) {
        Round.actor(eIdx);
        IM.reservedSilenceUntil[eIdx] = untilTime;
    }
}

export function getReservedSilenceUntil(eIdx: number): number {
    return eIdx > 0 && eIdx <= Core.MAX_ENTITY_TRAIT_SLOTS ? (IM.reservedSilenceUntil[eIdx] ?? 0) : 0;
}

export function reserveDisarmWindow(eIdx: number, untilTime: number): void {
    if (eIdx > 0 && eIdx <= Core.MAX_ENTITY_TRAIT_SLOTS && untilTime > (IM.reservedDisarmUntil[eIdx] ?? 0)) {
        Round.actor(eIdx);
        IM.reservedDisarmUntil[eIdx] = untilTime;
    }
}

export function getReservedDisarmUntil(eIdx: number): number {
    return eIdx > 0 && eIdx <= Core.MAX_ENTITY_TRAIT_SLOTS ? (IM.reservedDisarmUntil[eIdx] ?? 0) : 0;
}

export function recordEbladeInFlight(eIdx: number, impactAt: number): void {
    if (eIdx > 0 && eIdx <= Core.MAX_ENTITY_TRAIT_SLOTS && impactAt > (IM.ebladeImpactAt[eIdx] ?? 0)) {
        Round.actor(eIdx);
        IM.ebladeImpactAt[eIdx] = impactAt;
    }
}

export function getEbladeImpactAt(eIdx: number): number {
    return eIdx > 0 && eIdx <= Core.MAX_ENTITY_TRAIT_SLOTS ? (IM.ebladeImpactAt[eIdx] ?? 0) : 0;
}

export function setRefreshAndEvalContext(
    readyMajorUltCount: number,
    readyMajorItemCount: number,
    spentMajorItemCount: number,
    spentSurvivalItemOnCd: boolean,
    postRefreshManaNeed: number,
    readySpellCount: number,
    preSpikeUrgent: boolean,
    preSpikeL12: number,
    preSpikeLockCnt: number,
    preSpikeImminentStun: boolean,
): void {
    IM.readyMajorUltCount = readyMajorUltCount;
    IM.readyMajorItemCount = readyMajorItemCount;
    IM.spentMajorItemCount = spentMajorItemCount;
    IM.spentSurvivalItemOnCd = spentSurvivalItemOnCd;
    IM.postRefreshManaNeed = postRefreshManaNeed;
    IM.readySpellCount = readySpellCount;
    IM.preSpikeUrgent = preSpikeUrgent;
    IM.preSpikeL12 = preSpikeL12;
    IM.preSpikeLockCnt = preSpikeLockCnt;
    IM.preSpikeImminentStun = preSpikeImminentStun;
}

export function setItemMicroKeystoneContext(cmdEntIdx: number, keystoneFlags: number): void {
    IM.cmdEntIdx = cmdEntIdx;
    IM.cmdKeystoneFlags = keystoneFlags;
}

function unitHasManaWardKeystone(_unit: CDOTA_BaseNPC, uKey: number): boolean {
    if (uKey === IM.cmdEntIdx && (IM.cmdKeystoneFlags & (1 << 3)) !== 0) return true;
    return uKey >= 0 && ((UnitStateSoA.legacyRelicFlags[uKey] ?? 0) & (1 << 3)) !== 0;
}

export function resetItemMicroUnitSlot(uKey: number): void {
    if (!IsServer() || uKey < 0 || uKey > Core.MAX_ENTITY_TRAIT_SLOTS) return;
    clearItemHandle(uKey);
    clearItemOwner(uKey);
}

function clearItemHandle(id: number): void {
    IM.itemEntKind[id] = CachedItemEntKind.UNCACHED;
    IM.itemEntRef[id] = undefined;
    IM.itemEntName[id] = undefined;
}

function clearItemOwner(uKey: number): void {
    IM.passiveBreakTrait[uKey] = 0;
    IM.windWakerSteerNextAt[uKey] = 0;
    IM.pikePinNextAt[uKey] = 0;
    IM.breakFocusNextAt[uKey] = 0;
    IM.reservedSilenceUntil[uKey] = 0;
    IM.reservedDisarmUntil[uKey] = 0;
    IM.ebladeImpactAt[uKey] = 0;
    IM.silverEdgeBreakTarget[uKey] = -1;
    if (IM.snapUnitKey === uKey) {
        IM.snapUnitKey = -1;
        IM.snapTickSeq = -1;
        IM.snapCount = 0;
    }
}

export function resetAllItemMicroState(): void {
    if (!IsServer()) return;
    IM.snapUnitKey = -1;
    IM.snapTickSeq = -1;
    IM.snapCount = 0;
    const units = Round.actors;
    const handles = Round.handles;
    for (let i = 0; i < units.count; i++) clearItemOwner(units.ids[i]);
    for (let i = 0; i < handles.count; i++) clearItemHandle(handles.ids[i]);
}

export function getCachedItemName(it: CDOTA_Item): string {
    const idx = it.entindex() as number;
    if (idx > 0 && idx <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        if (IM.itemEntRef[idx] === it) {
            const cached = IM.itemEntName[idx];
            if (cached !== undefined) return cached;
        }
        const nm = it.GetAbilityName();
        classifyAndStoreItemMeta(it, idx, nm);
        return nm;
    }
    return it.GetAbilityName();
}

function classifyAndStoreItemMeta(it: CDOTA_Item, idx: number, nm: string): CachedItemEntKind {
    let kind = CachedItemEntKind.GENERIC;
    if (nm !== "item_ot_tw_radiance" && Hints.AI_LOCKED_ON_TOGGLE_ITEMS[nm] === true) kind = CachedItemEntKind.LOCKED_ON_TOGGLE;
    if (idx > 0 && idx <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        Round.handle(idx);
        IM.itemEntKind[idx] = kind;
        IM.itemEntRef[idx] = it;
        IM.itemEntName[idx] = nm;
    }
    return kind;
}

function classifyCachedActiveItem(it: CDOTA_Item): CachedItemEntKind {
    const idx = it.entindex() as number;
    if (idx > 0 && idx <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        const cur = IM.itemEntKind[idx] as CachedItemEntKind;
        if (cur !== CachedItemEntKind.UNCACHED && IM.itemEntRef[idx] === it) return cur;
    }
    return classifyAndStoreItemMeta(it, idx, it.GetAbilityName());
}

export function getPrepassActiveItemsForUnit(uKey: number): readonly (CDOTA_Item | undefined)[] | undefined {
    if (IM.snapUnitKey === uKey && IM.snapTickSeq === Core.getUnitAiTickSeq()) {
        return IM.snapItems;
    }
    return undefined;
}

export function getPrepassActiveItemCount(): number {
    return IM.snapCount;
}

/**
 * Reserve mana after paying Manta's current cost, including item potency and mana reductions.
 *   - When `maxMana >= 300`, only allow casting if all ready/imminent high-cost spells/items (`manaCost >= 120`, `cdRem <= 4.0s`)
 *     remain affordable, OR under emergency silence/root with heavy incoming burst (`>= 35%` curHp).
 */
export function canCastTwMantaSafe(
    unit: CDOTA_BaseNPC,
    manta: CDOTABaseAbility,
    uKey: number,
    curMana: number,
    maxMana: number,
    curHp: number,
    now: number,
): boolean {
    if (maxMana < Core.TACTICAL.mantaMana) return true;
    const incoming = Core.getIncomingBurstOnEnt(uKey, now);
    if (unitHasManaWardKeystone(unit, uKey)) {
        return (unit.IsSilenced() || unit.IsRooted()) && incoming >= 0.45 * math.max(1, curHp);
    }
    if ((unit.IsSilenced() || unit.IsRooted()) && incoming >= 0.35 * math.max(1, curHp)) {
        return true;
    }
    const remManaAfterManta = curMana - Core.getEffManaCost(manta);
    const abCount = math.min(28, unit.GetAbilityCount());
    for (let s = 0; s < abCount; s++) {
        const ab = unit.GetAbilityByIndex(s);
        if (ab === undefined || ab.IsNull() || ab.IsPassive() || ab.IsHidden() || !ab.IsActivated() || ab.GetLevel() <= 0) {
            continue;
        }
        const mc = Core.getEffManaCost(ab);
        if (mc >= Core.TACTICAL.reserveMana && ab.GetCooldownTimeRemaining() <= 4.0 && mc > remManaAfterManta) {
            return false;
        }
    }
    if (unit.HasInventory() && !unit.IsMuted()) {
        for (let i = 0; i < ACTIVE_ITEM_SLOTS.length; i++) {
            const it = unit.GetItemInSlot(ACTIVE_ITEM_SLOTS[i]);
            if (it === undefined || it.IsNull() || it.IsPassive() || !it.IsActivated() || isEquipmentMuted(it, unit, ACTIVE_ITEM_SLOTS[i])) continue;
            if (getCachedItemName(it) === "item_ot_tw_manta") continue;
            const mc = Core.getEffManaCost(it);
            if (mc >= Core.TACTICAL.reserveMana && it.GetCooldownTimeRemaining() <= 4.0 && mc > remManaAfterManta) {
                return false;
            }
        }
    }
    return true;
}

function isPassiveHeavyBreakTarget(cand: CDOTA_BaseNPC, eIdx: number): boolean {
    if (hasUnitFlag(eIdx, UnitFlag.IS_ENEMY_LEADER | UnitFlag.IS_CAPTAIN)) return true;
    if (eIdx > 0 && eIdx <= Core.MAX_ENTITY_TRAIT_SLOTS && IM.passiveBreakTrait[eIdx] !== 0) {
        return IM.passiveBreakTrait[eIdx] === 1;
    }
    const nm = cand.GetUnitName();
    let hit = false;
    for (let i = 0; i < PASSIVE_HEAVY_HERO_SUBSTR.length; i++) {
        if (nm.indexOf(PASSIVE_HEAVY_HERO_SUBSTR[i]) >= 0) {
            hit = true;
            break;
        }
    }
    if (eIdx > 0 && eIdx <= Core.MAX_ENTITY_TRAIT_SLOTS) {
        if (!Round.actors.seen[eIdx]) Round.actor(eIdx);
        IM.passiveBreakTrait[eIdx] = hit ? 1 : 2;
    }
    return hit;
}

function hasSilverEdgeOrShadowWalk(unit: CDOTA_BaseNPC): boolean {
    return (
        unit.HasModifier("modifier_item_silver_edge_windwalk") ||
        unit.HasModifier("modifier_ot_tw_silver_edge_windwalk") ||
        unit.HasModifier("modifier_item_invis_sword_windwalk")
    );
}

export function hasLowHpEscapeInvis(unit: CDOTA_BaseNPC, selfHpPct: number): boolean {
    if (selfHpPct >= 0.55) return false;
    if (unit.HasModifier("modifier_invoker_ghost_walk_self")) return true;
    if (selfHpPct >= 0.45) return false;
    return (
        unit.HasModifier("modifier_item_glimmer_cape_fade") ||
        unit.HasModifier("modifier_clinkz_wind_walk") ||
        unit.HasModifier("modifier_bounty_hunter_wind_walk") ||
        unit.HasModifier("modifier_nyx_assassin_vendetta") ||
        unit.HasModifier("modifier_weaver_shukuchi") ||
        (selfHpPct < 0.30 && hasSilverEdgeOrShadowWalk(unit))
    );
}

function isStationaryConstructOrProp(u: CDOTA_BaseNPC | undefined, _eIdx: number): boolean {
    return u !== undefined && !u.IsNull() && u.HasModifier("modifier_ot_edict_shatter_prop");
}

function hasPurgableAeonDiskBuff(u: CDOTA_BaseNPC): boolean {
    return u.HasModifier("modifier_item_aeon_disk_buff") || u.HasModifier("modifier_ot_tw_aeon_disk_buff");
}

function hasAeonDiskDamageNegation(u: CDOTA_BaseNPC, defFlags = 0): boolean {
    return (defFlags & Core.TargetDefenseFlag.AEON_DISK) !== 0 || hasPurgableAeonDiskBuff(u);
}

function hasBkbOrSpellImmunity(u: CDOTA_BaseNPC): boolean {
    return (
        u.IsMagicImmune() ||
        u.IsDebuffImmune() ||
        u.HasModifier("modifier_black_king_bar_immune") ||
        u.HasModifier("modifier_ot_tw_bkb_avatar")
    );
}

function hasEnemyPurgableBuff(cand: CDOTA_BaseNPC, defFlags: number): boolean {
    if (
        (defFlags & (Core.TargetDefenseFlag.ETHEREAL_GHOST | Core.TargetDefenseFlag.SOLAR_BARRIER)) !== 0 ||
        hasPurgableAeonDiskBuff(cand)
    ) {
        return true;
    }
    return (
        cand.HasModifier("modifier_eul_cyclone") ||
        cand.HasModifier("modifier_wind_waker") ||
        cand.HasModifier("modifier_item_glimmer_cape_fade") ||
        cand.HasModifier("modifier_item_force_staff_active") ||
        cand.HasModifier("modifier_item_pipe_barrier") ||
        cand.HasModifier("modifier_ot_tw_pipe_barrier") ||
        cand.HasModifier("modifier_item_crimson_guard_extra") ||
        cand.HasModifier("modifier_ot_tw_crimson_guard_active") ||
        cand.HasModifier("modifier_item_boots_of_bearing_active") ||
        cand.HasModifier("modifier_ot_tw_boots_of_bearing_active") ||
        cand.HasModifier("modifier_ot_tw_crellas_active") ||
        cand.HasModifier("modifier_windrunner_windrun") ||
        cand.HasModifier("modifier_omniknight_guardian_angel") ||
        cand.HasModifier("modifier_pugna_decrepify")
    );
}

function isEnemyUltingRightClickCarry(cand: CDOTA_BaseNPC): boolean {
    return (
        cand.HasModifier("modifier_item_satanic_unholy") ||
        cand.HasModifier("modifier_ot_tw_satanic_unholy") ||
        cand.HasModifier("modifier_life_stealer_rage") ||
        cand.HasModifier("modifier_sven_gods_strength") ||
        cand.HasModifier("modifier_ot_oh_sven_crusade") ||
        cand.HasModifier("modifier_ot_oh_clinkz_volley") ||
        cand.HasModifier("modifier_troll_warlord_battle_trance") ||
        cand.HasModifier("modifier_ursa_enrage") ||
        cand.HasModifier("modifier_terrorblade_metamorphosis") ||
        cand.HasModifier("modifier_marci_unleash") ||
        cand.HasModifier("modifier_muerta_pierce_the_veil_buff")
    );
}

function isAllyUltingOrBkbActive(ally: CDOTA_BaseNPC): boolean {
    return (
        ally.IsChanneling() ||
        hasBkbOrSpellImmunity(ally) ||
        isEnemyUltingRightClickCarry(ally)
    );
}

function hasBkbRageOrSatanicActive(u: CDOTA_BaseNPC): boolean {
    return (
        hasBkbOrSpellImmunity(u) ||
        u.HasModifier("modifier_life_stealer_rage") ||
        u.HasModifier("modifier_item_satanic_unholy") ||
        u.HasModifier("modifier_ot_tw_satanic_unholy")
    );
}

function hasAlliedMeleeNearPoint(
    myCache: Core.TeamSpatialCache,
    px: number,
    py: number,
    rad: number,
    excludeKey: number,
): boolean {
    const rSq = rad * rad;
    const n = myCache.count;
    for (let i = 0; i < n; i++) {
        if (myCache.isRanged[i] || myCache.isOther[i] || myCache.entIdx[i] === excludeKey) continue;
        const dx = myCache.x[i] - px;
        const dy = myCache.y[i] - py;
        if (dx * dx + dy * dy <= rSq) return true;
    }
    return false;
}

export function isFleeingPushSafe(
    allyUnit: CDOTA_BaseNPC,
    ax: number,
    ay: number,
    az: number,
    enemyCache: Core.TeamSpatialCache,
): boolean {
    const fwd = allyUnit.GetForwardVector();
    if (Core.localEnemyCount <= 0) return false;
    let nearEx = enemyCache.x[Core.localCacheIdx[0]];
    let nearEy = enemyCache.y[Core.localCacheIdx[0]];
    let minDSq = 1e15;
    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        const dSq = (enemyCache.x[ci] - ax) * (enemyCache.x[ci] - ax) + (enemyCache.y[ci] - ay) * (enemyCache.y[ci] - ay);
        if (dSq < minDSq) {
            minDSq = dSq;
            nearEx = enemyCache.x[ci];
            nearEy = enemyCache.y[ci];
        }
    }
    const tx = nearEx - ax;
    const ty = nearEy - ay;
    const tLen = math.sqrt(tx * tx + ty * ty);
    if (tLen < 1.0) return false;
    if ((fwd.x * tx + fwd.y * ty) / tLen >= -0.65) return false;

    const landX = Core.clampUnitArenaX(ax + fwd.x * 550.0);
    const landY = Core.clampUnitArenaY(ay + fwd.y * 550.0);
    if (!Nav.queryArenaCellWalkableAndZ(landX, landY, az, 64.0)) return false;
    return Core.countCachedUnitsNearPoint(enemyCache, landX, landY, 380.0) <= Core.countCachedUnitsNearPoint(enemyCache, ax, ay, 380.0);
}

export function isAntiGriefBanishOrSleepTarget(
    id: string,
    cand: CDOTA_BaseNPC,
    eIdx: number,
    ci: number,
    myTeam: DotaTeam,
    myCache: Core.TeamSpatialCache,
    enemyCache: Core.TeamSpatialCache,
): boolean {
    if (id === "item_cyclone" || id === "item_wind_waker") {
        // Allow enemy Cyclone / Wind Waker strictly to interrupt an active channel.
        return !enemyCache.isChanneling[ci];
    }
    if (
        id !== "bane_nightmare" &&
        id !== "shadow_demon_disruption" &&
        id !== "obsidian_destroyer_astral_imprisonment" &&
        id !== "item_book_of_shadows"
    ) {
        return false;
    }
    if (enemyCache.nonOtherCount <= 1) return true;
    if (enemyCache.isMarked[ci]) return true;

    if (myTeam === DotaTeam.GOODGUYS) {
        const cmd = getRuntimeHost()?.getCommander();
        if (cmd !== undefined && !cmd.IsNull() && cmd.IsAlive() && cmd.GetAttackTarget() === cand) {
            return true;
        }
    }
    for (let a = 0; a < myCache.count; a++) {
        if (!myCache.isAttacking[a] || myCache.atkTgtEnt[a] !== eIdx) continue;
        if (myCache.isCommander[a]) {
            return true;
        }
        if (id === "bane_nightmare" && !myCache.isRanged[a] && !myCache.isOther[a]) {
            return true;
        }
    }

    const isEbBoss = cand.IsAncient() && !cand.IsRealHero();
    if (isEbBoss && !enemyCache.isChanneling[ci] && enemyCache.hpPct[ci] > 0.25) {
        return true;
    }
    return false;
}

/** Counts allied right-clickers (INCLUDING `caster` itself!) actively attacking `target` — prevents E-Blade self-disarm! */
function countAlliedRightClickersOnTarget(myCache: Core.TeamSpatialCache, target: CDOTA_BaseNPC): number {
    let cnt = 0;
    const n = myCache.count;
    const tEnt = target.entindex() as number;
    for (let i = 0; i < n; i++) {
        if (myCache.isAttacking[i] && myCache.atkTgtEnt[i] === tEnt && myCache.avgAtkDmg[i] >= Core.TACTICAL.focusedAttack) {
            cnt += 1;
        }
    }
    return cnt;
}

export function castItemSafe(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    item: CDOTA_Item,
    order: UnitOrder,
    target?: CDOTA_BaseNPC,
    pos?: Vector,
): boolean {
    const isSlot15 = unit.GetItemInSlot(15) === item;
    const isSlot16 = !isSlot15 && unit.GetItemInSlot(16) === item;
    if (isSlot15 || isSlot16) {
        const mode = isSlot15 ? GameRules.GetGameModeEntity() : undefined;
        if (isSlot15 && mode !== undefined && !mode.IsNull()) {
            mode.SetTPScrollSlotItemOverride(item.GetAbilityName());
        }
        if (order === UnitOrder.CAST_TARGET && target !== undefined) {
            unit.SetCursorCastTarget(target);
        } else if (order === UnitOrder.CAST_POSITION && pos !== undefined) {
            unit.SetCursorPosition(pos);
        } else {
            unit.SetCursorTargetingNothing(true);
        }
        const ok = item.CastAbility() === true;
        if (isSlot15) syncCommanderSlot15TpOverride(mode);
        if (ok) Core.recordExternalAiOrder();
        return ok;
    }
    return Core.issueValidatedOrder(
        uEntIdx,
        order,
        target !== undefined ? target.entindex() : undefined,
        item.entindex(),
        pos,
    );
}

/**
 * Pre-candidate item state machine:
 */
export function stepUnitItemMicroPrepass(
    unit: CDOTA_BaseNPC,
    uEntIdx: EntityIndex,
    uKey: number,
    _myCache: Core.TeamSpatialCache,
    enemyCache: Core.TeamSpatialCache,
    _myCacheIdx: number,
    ux: number,
    uy: number,
    _uz: number,
    casterHpPct: number,
    _nearestDistSq: number,
    now: number,
    inWindWaker?: boolean,
    escapeInvisHold?: boolean,
): "CONTINUE" | "CAST_ISSUED" | "HOLD_WINDWALK_BREAK" {
    // 1. Wind Waker self-cyclone retreat steering (`300 MS` movable invulnerable tornado — symmetric BOTH teams!):
    if (inWindWaker !== undefined ? inWindWaker : unit.HasModifier("modifier_wind_waker")) {
        if (now >= (IM.windWakerSteerNextAt[uKey] ?? 0)) {
            IM.windWakerSteerNextAt[uKey] = now + 0.25;
            let awayX = 0;
            let awayY = 0;
            for (let i = 0; i < enemyCache.count; i++) {
                const dx = ux - enemyCache.x[i];
                const dy = uy - enemyCache.y[i];
                const dSq = dx * dx + dy * dy;
                if (dSq > 1 && dSq <= 950 * 950) {
                    const inv = 1.0 / math.sqrt(dSq);
                    awayX += dx * inv;
                    awayY += dy * inv;
                }
            }
            const aLen = math.sqrt(awayX * awayX + awayY * awayY);
            if (aLen > 0.05) {
                const rx = Core.clampUnitArenaX(ux + (awayX / aLen) * 420.0);
                const ry = Core.clampUnitArenaY(uy + (awayY / aLen) * 420.0);
                const rz = Nav.getArenaCellZ(rx, ry);
                Core.issueValidatedOrder(
                    uEntIdx,
                    UnitOrder.MOVE_TO_POSITION,
                    undefined,
                    undefined,
                    Core.getScratchOrderVec(rx, ry, rz),
                );
            }
        }
        return "CAST_ISSUED";
    }

    // 1B. Low-HP Escape Invisibility Preservation (`Ghost Walk`, `Glimmer`, `Shukuchi`, `Wind Walk`, `Vendetta` `< 45% HP`):
    if (escapeInvisHold !== undefined ? escapeInvisHold : hasLowHpEscapeInvis(unit, casterHpPct)) {
        return "HOLD_WINDWALK_BREAK";
    }

    if (!unit.HasInventory() || unit.IsMuted()) {
        IM.snapUnitKey = uKey;
        IM.snapTickSeq = Core.getUnitAiTickSeq();
        IM.snapCount = 0;
        return "CONTINUE";
    }

    // Single-pass active item snapshot and persistent toggle setup.
    let snapN = 0;
    IM.snapUnitKey = uKey;
    IM.snapTickSeq = Core.getUnitAiTickSeq();

    let hasWindwalkItem = false;
    let hasPikeItem = false;
    for (let i = 0; i < ACTIVE_ITEM_SLOTS.length; i++) {
        const it = unit.GetItemInSlot(ACTIVE_ITEM_SLOTS[i]);
        if (it === undefined || it.IsNull() || !it.IsActivated() || isEquipmentMuted(it, unit, ACTIVE_ITEM_SLOTS[i])) continue;
        IM.snapItems[snapN] = it;
        snapN += 1;

        const kind = classifyCachedActiveItem(it);
        if (kind === CachedItemEntKind.LOCKED_ON_TOGGLE && !it.GetToggleState() && it.IsCooldownReady()) {
            toggleUnitItemSlotSafe(unit, it);
        }

        const nm = getCachedItemName(it);
        if (nm === "item_silver_edge" || nm === "item_invis_sword" || nm === "item_ot_tw_silver_edge") {
            hasWindwalkItem = true;
        } else if (nm === "item_hurricane_pike") {
            hasPikeItem = true;
        }
    }
    IM.snapCount = snapN;

    // 2. Silver Edge / Shadow Blade Windwalk Break Guard:
    if (hasWindwalkItem && casterHpPct > 0.30 && hasSilverEdgeOrShadowWalk(unit)) {
        const incBurst = Core.getIncomingSpellAndProjBurstOnEnt(uKey, now);
        if (incBurst < unit.GetHealth() * 0.45) {
            if (now >= (IM.breakFocusNextAt[uKey] ?? 0)) {
                IM.breakFocusNextAt[uKey] = now + 0.25;
                let bestCand: CDOTA_BaseNPC | undefined;
                let bestScore = -1e9;
                for (let i = 0; i < enemyCache.count; i++) {
                    if (enemyCache.isOther[i]) continue;
                    const cand = enemyCache.ent[i];
                    if (
                        cand === undefined ||
                        cand.IsNull() ||
                        !cand.IsAlive() ||
                        cand.IsAttackImmune() ||
                        cand.IsUnselectable() ||
                        !unit.CanEntityBeSeenByMyTeam(cand)
                    ) {
                        continue;
                    }
                    const def = Core.getTargetDefenseFlags(enemyCache, i);
                    if (
                        (def & (Core.TargetDefenseFlag.ETHEREAL_GHOST | Core.TargetDefenseFlag.BORROWED_TIME | Core.TargetDefenseFlag.ILLUSION)) !== 0 ||
                        hasAeonDiskDamageNegation(cand, def)
                    ) {
                        continue;
                    }
                    const dx = enemyCache.x[i] - ux;
                    const dy = enemyCache.y[i] - uy;
                    const dist = math.sqrt(dx * dx + dy * dy);
                    if (dist > 1350) continue;
                    const eIdx = enemyCache.entIdx[i];
                    const latchedBonus = eIdx === IM.silverEdgeBreakTarget[uKey] && !cand.PassivesDisabled() ? 1200 : 0;
                    const breakableBonus =
                        !cand.PassivesDisabled() && Core.hasHighValueBreakablePassive(eIdx)
                            ? 850
                            : isPassiveHeavyBreakTarget(cand, eIdx)
                              ? 450
                              : 0;
                    const s = latchedBonus + breakableBonus - dist * 0.55 + (enemyCache.isMarked[i] ? 220 : 0);
                    if (s > bestScore) {
                        bestScore = s;
                        bestCand = cand;
                    }
                }
                if (bestCand !== undefined && unit.GetAttackTarget() !== bestCand) {
                    Core.issueDirectAttackTarget(unit, uEntIdx, bestCand, bestCand.entindex());
                }
            }
            return "HOLD_WINDWALK_BREAK";
        }
    }

    // 5. Hurricane Pike 4-Shot Non-Starving Steering Lock (`modifier_item_hurricane_pike_range`, strictly suppressed in `FLIGHT`):
    if (hasPikeItem && casterHpPct > 0.28 && unit.HasModifier("modifier_item_hurricane_pike_range") && !unit.IsDisarmed()) {
        for (let i = 0; i < enemyCache.count; i++) {
            const cand = enemyCache.ent[i];
            if (
                cand !== undefined &&
                !cand.IsNull() &&
                cand.IsAlive() &&
                !cand.IsAttackImmune() &&
                !cand.IsUnselectable() &&
                unit.CanEntityBeSeenByMyTeam(cand) &&
                cand.HasModifier("modifier_item_hurricane_pike_enemy")
            ) {
                Core.setForcedPikeTarget(uKey, cand.entindex() as number, now + 0.25);
                break;
            }
        }
    }

    return "CONTINUE";
}

function toggleUnitItemSlotSafe(unit: CDOTA_BaseNPC, item: CDOTA_Item): void {
    const isSlot15 = unit.GetItemInSlot(15) === item;
    const mode = isSlot15 ? GameRules.GetGameModeEntity() : undefined;
    if (isSlot15 && mode !== undefined && !mode.IsNull()) {
        mode.SetTPScrollSlotItemOverride(item.GetAbilityName());
    }
    item.ToggleAbility();
    if (isSlot15) {
        syncCommanderSlot15TpOverride(mode);
    }
    Core.recordExternalAiOrder();
}

function evalItemTwManta(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
): true {
    const unit = ctx.curUnit!;
    const curHp = unit.GetHealth();
    if (!canCastTwMantaSafe(unit, ab, ctx.uKey, ctx.curMana, ctx.maxMana, curHp, ctx.now)) {
        return true;
    }
    const incoming = Core.getIncomingBurstOnEnt(ctx.uKey, ctx.now);
    const hasDebuff =
        unit.IsSilenced() ||
        unit.IsRooted() ||
        Core.hasHighValueWeakDispellableDebuff(unit) ||
        (ctx.casterSlowed && ctx.casterHpPct <= 0.60);
    const hpGate = spec.selfHpBelow ?? 0.55;
    if (!hasDebuff && ctx.casterHpPct > hpGate && incoming < 0.30 * math.max(1, curHp)) {
        return true;
    }
    if (ctx.nearestDistSq > 950 * 950 && !hasDebuff && incoming <= 0) {
        return true;
    }
    const urgency = incoming >= 0.35 * math.max(1, curHp) || hasDebuff ? 0.94 : 0.86;
    ctx.commitWinner(spec.weight * urgency, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
    return true;
}

function evalItemRealityHourglass(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
): true {
    const unit = ctx.curUnit!;
    if (
        unit.HasModifier("modifier_ot_tw_reality_hourglass_escrow") ||
        unit.HasModifier("modifier_abaddon_borrowed_time") ||
        unit.HasModifier("modifier_dazzle_shallow_grave") ||
        unit.HasModifier("modifier_oracle_false_promise") ||
        unit.HasModifier("modifier_ot_tw_sny_undying") ||
        hasAeonDiskDamageNegation(unit)
    ) {
        return true;
    }
    const curHp = math.max(1, unit.GetHealth());
    const incomingBurst = Core.getIncomingBurstOnEnt(ctx.uKey, ctx.now);
    if (!IM.preSpikeUrgent && ctx.casterHpPct > 0.38 && incomingBurst < 0.32 * curHp) {
        return true;
    }
    if (!IM.preSpikeUrgent && ctx.nearestDistSq > 1100 * 1100 && incomingBurst <= 0) {
        return true;
    }
    const urgency = IM.preSpikeUrgent || ctx.casterHpPct <= 0.25 || incomingBurst >= 0.45 * curHp ? 0.98 : 0.92;
    ctx.commitWinner(spec.weight * urgency, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
    return true;
}

function evalItemRefreshers(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
): true {
    const id = spec.id;
    if (id === "item_ex_machina" || id === "item_ot_tw_ex_machina") {
        if (ctx.itemCooldownSum < 20.0 || ctx.combatSec < 3.0) return true;
        if (
            IM.readyMajorItemCount > 0 &&
            !(ctx.casterHpPct <= 0.35 && IM.spentSurvivalItemOnCd)
        ) {
            return true;
        }
        if (IM.spentMajorItemCount <= 0 && ctx.itemCooldownSum < 45.0) return true;
        ctx.commitWinner(spec.weight * 0.94, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
        return true;
    }
    const isTw = id === "item_ot_tw_refresher";
    const mc = Core.getEffManaCost(ab);
    if (ctx.combatSec < (isTw ? 3.0 : 3.5)) return true;
    if (IM.readyMajorUltCount > 0) return true;
    if (IM.readyMajorItemCount >= 2 && ctx.casterHpPct > 0.35) return true;
    if (ctx.curMana < mc + math.max(Core.TACTICAL.refreshReserve, IM.postRefreshManaNeed)) return true;
    if (isTw) {
        const gear = ctx.spellCooldownSum >= resolveItemKvValue(id, "equipment_threshold") ? ctx.itemCooldownSum : 0;
        if (ctx.spellCooldownSum + gear < 18.0 || (ctx.spellCooldownSum < 12.0 && gear < 15.0)) return true;
        ctx.commitWinner(spec.weight * 0.96, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
        return true;
    }
    if (ctx.spellCooldownSum < 20.0) return true;
    ctx.commitWinner(spec.weight * 0.94, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
    return true;
}

function evalItemSilverEdge(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
): boolean {
    const unit = ctx.curUnit!;
    if (unit.IsDisarmed() || hasSilverEdgeOrShadowWalk(unit)) return true;
    const enemyCache = ctx.enemyCache;
    const atkR = (ctx.myCacheIdx >= 0 ? ctx.myCache.atkRange[ctx.myCacheIdx] : unit.Script_GetAttackRange()) + 420.0;
    let bestEIdx = -1;
    let bestScore = -1e9;
    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        const maxR = atkR + ctx.casterHull + enemyCache.hull[ci];
        if (Core.localDistSq[i] > maxR * maxR) continue;
        const cand = enemyCache.ent[ci];
        const eIdx = enemyCache.entIdx[ci];
        if (cand === undefined || cand.IsAttackImmune() || cand.PassivesDisabled()) continue;
        if (isStationaryConstructOrProp(cand, eIdx)) continue;
        if (!Core.hasHighValueBreakablePassive(eIdx)) continue;
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if (
            (def & (Core.TargetDefenseFlag.ETHEREAL_GHOST | Core.TargetDefenseFlag.BORROWED_TIME | Core.TargetDefenseFlag.ILLUSION)) !== 0 ||
            hasAeonDiskDamageNegation(cand, def)
        ) {
            continue;
        }
        const leaderBonus = hasUnitFlag(eIdx, UnitFlag.IS_ENEMY_LEADER | UnitFlag.IS_CAPTAIN) ? 600.0 : 0.0;
        const sc = leaderBonus + (enemyCache.isMarked[ci] ? 250.0 : 0.0) - math.sqrt(Core.localDistSq[i]) * 0.4;
        if (sc > bestScore) {
            bestScore = sc;
            bestEIdx = eIdx;
        }
    }
    if (bestEIdx > 0) {
        const util = math.max(spec.weight * 0.96, 2.52);
        if (ctx.commitWinner(util, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0)) {
            IM.silverEdgeBreakTarget[ctx.uKey] = bestEIdx;
        }
        return true;
    }
    return false;
}

function evalItemBloodstone(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
): true {
    const unit = ctx.curUnit!;
    if (unit.HasModifier("modifier_ot_tw_bloodstone_pact") || unit.HasModifier("modifier_item_bloodstone_active")) {
        return true;
    }
    if (ctx.nearestDistSq > 750.0 * 750.0) return true;
    const hasMagicAura =
        unit.HasModifier("modifier_leshrac_pulse_nova") ||
        unit.HasModifier("modifier_pudge_rot") ||
        unit.HasModifier("modifier_razor_eye_of_the_storm") ||
        unit.HasModifier("modifier_death_prophet_exorcism") ||
        unit.HasModifier("modifier_sandking_sand_storm") ||
        unit.HasModifier("modifier_gyrocopter_rocket_barrage") ||
        unit.HasModifier("modifier_juggernaut_blade_fury") ||
        unit.HasModifier("modifier_item_radiance") ||
        unit.HasModifier("modifier_ot_tw_radiance_passive");
    if (!hasMagicAura && IM.readySpellCount <= 0) return true;
    const manaWardEmerg = unitHasManaWardKeystone(unit, ctx.uKey) && ctx.manaRatio <= 0.30;
    if (!manaWardEmerg && ctx.manaRatio > 0.32 && ctx.casterHpPct > 0.62 && !IM.preSpikeUrgent) {
        return true;
    }
    const util = manaWardEmerg ? math.max(spec.weight * 0.98, 2.35) : spec.weight * (IM.preSpikeUrgent ? 0.96 : 0.92);
    ctx.commitWinner(util, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
    return true;
}

function isHighRegenVampTarget(cand: CDOTA_BaseNPC, eIdx: number): boolean {
    return (
        cand.HasModifier("modifier_item_satanic_unholy") ||
        cand.HasModifier("modifier_ot_tw_satanic_unholy") ||
        cand.HasModifier("modifier_ot_oh_sven_crusade") ||
        cand.HasModifier("modifier_huskar_berserkers_blood") ||
        cand.HasModifier("modifier_item_heart") ||
        (isHeroTargetEligible(cand, eIdx) && cand.HasModifier("modifier_ot_tw_heart_passive")) ||
        hasUnitFlag(eIdx, UnitFlag.IS_ENEMY_LEADER | UnitFlag.IS_CAPTAIN)
    );
}

function evalItemSpiritVessel(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
): true {
    const unit = ctx.curUnit!;
    const myCache = ctx.myCache;
    const enemyCache = ctx.enemyCache;
    const ux = ctx.ux;
    const uy = ctx.uy;
    let bestTgt: CDOTA_BaseNPC | undefined;
    let bestScore = -1;

    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
        if (Core.localDistSq[i] > maxR * maxR) continue;
        const cand = enemyCache.ent[ci];
        const eIdx = enemyCache.entIdx[ci];
        if (cand === undefined || isStationaryConstructOrProp(cand, eIdx)) continue;
        if (cand.HasModifier("modifier_ot_tw_spirit_vessel_damage") || !ctx.canTarget(unit, ab, spec.id, cand)) continue;
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if (
            (def &
                (Core.TargetDefenseFlag.MAGIC_IMMUNE |
                    Core.TargetDefenseFlag.LOTUS |
                    Core.TargetDefenseFlag.MIRROR_SHIELD |
                    Core.TargetDefenseFlag.COUNTERSPELL |
                    Core.TargetDefenseFlag.ILLUSION)) !==
            0
        ) {
            continue;
        }
        const highRegen = isHighRegenVampTarget(cand, eIdx);
        const s = highRegen ? 0.95 : isHeroTargetEligible(cand, eIdx) ? 0.78 : -1;
        if (s > bestScore) {
            bestScore = s;
            bestTgt = cand;
        }
    }

    for (let i = 0; i < myCache.count; i++) {
        const ally = myCache.ent[i];
        const aIdx = myCache.entIdx[i];
        if (ally === undefined || !isHeroTargetEligible(ally, aIdx)) continue;
        if (ally.HasModifier("modifier_ot_tw_spirit_vessel_heal")) continue;
        const dx = myCache.x[i] - ux;
        const dy = myCache.y[i] - uy;
        const maxR = effRange + ctx.casterHull + myCache.hull[i];
        if (dx * dx + dy * dy > maxR * maxR || !ctx.canTarget(unit, ab, spec.id, ally)) continue;
        let s = -1;
        if (myCache.hpPct[i] <= 0.68) {
            s = 0.85 + (0.68 - myCache.hpPct[i]) * 0.28;
        }
        if (s > bestScore) {
            bestScore = s;
            bestTgt = ally;
        }
    }

    if (bestTgt !== undefined && bestScore > 0 && ctx.commitWinner(spec.weight * bestScore, ab, spec, beh, UnitOrder.CAST_TARGET, 0, 0)) {
        ctx.target = bestTgt;
    }
    return true;
}

function evalItemTwSphere(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
): true {
    const unit = ctx.curUnit!;
    const myCache = ctx.myCache;
    const lv = math.max(0, ab.GetLevel() - 1);
    const charges =
        typeof ab.GetCurrentAbilityCharges === "function" && ab.GetMaxAbilityCharges(lv) > 0
            ? ab.GetCurrentAbilityCharges()
            : (ab as CDOTA_Item).GetCurrentCharges();
    let bestAlly: CDOTA_BaseNPC | undefined;
    let bestScore = -1;
    for (let i = 0; i < myCache.count; i++) {
        const ally = myCache.ent[i];
        const aIdx = myCache.entIdx[i];
        if (ally === undefined || ally === unit || !isHeroTargetEligible(ally, aIdx)) continue;
        if (ally.HasModifier("modifier_item_sphere_target") || ally.HasModifier("modifier_item_sphere")) continue;
        const dx = myCache.x[i] - ctx.ux;
        const dy = myCache.y[i] - ctx.uy;
        const maxR = effRange + ctx.casterHull + myCache.hull[i];
        if (dx * dx + dy * dy > maxR * maxR || !ctx.canTarget(unit, ab, spec.id, ally)) continue;
        const inc = Core.getIncomingSpellAndProjBurstOnEnt(aIdx, ctx.now);
        if (myCache.hpPct[i] > 0.72 && inc <= 0 && charges < 2) continue;
        const s = (inc > 0 ? 0.96 : 0.84) + (1.0 - myCache.hpPct[i]) * 0.14;
        if (s > bestScore) {
            bestScore = s;
            bestAlly = ally;
        }
    }
    if (bestAlly !== undefined && ctx.commitWinner(spec.weight * math.min(1.0, bestScore), ab, spec, beh, UnitOrder.CAST_TARGET, 0, 0)) {
        ctx.target = bestAlly;
    }
    return true;
}

function evalItemDefensiveNeutralAura(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
): true {
    const unit = ctx.curUnit!;
    const inc = Core.getIncomingBurstOnEnt(ctx.uKey, ctx.now);
    if (spec.id === "item_gale_guard") {
        if (unit.HasModifier("modifier_item_gale_guard")) return true;
        if (!IM.preSpikeUrgent && inc <= 0 && ctx.casterHpPct > 0.72 && !(ctx.casterSlowed && ctx.nearestDistSq <= 950 * 950)) {
            return true;
        }
        const urg = IM.preSpikeUrgent || inc > 0 || ctx.casterHpPct <= 0.45 ? 0.95 : 0.86;
        ctx.commitWinner(spec.weight * urg, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
        return true;
    }
    if (unit.HasModifier("modifier_ot_relic_polarity")) return true;
    if (ctx.nearestDistSq > 1150 * 1150 && inc <= 0 && !IM.preSpikeUrgent) return true;
    if (!IM.preSpikeUrgent && inc <= 0 && ctx.casterHpPct > (spec.selfHpBelow ?? 0.75)) return true;
    const urg = IM.preSpikeUrgent || inc > 0 || ctx.casterHpPct <= 0.55 ? 0.94 : 0.86;
    ctx.commitWinner(spec.weight * urg, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
    return true;
}

function evalItemRippersLash(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
): true {
    const unit = ctx.curUnit!;
    const enemyCache = ctx.enemyCache;
    let aimX = 0;
    let aimY = 0;
    let aimZ = ctx.uz;
    let found = false;
    const atkTgt = unit.GetAttackTarget();
    if (atkTgt !== undefined && !atkTgt.IsNull() && atkTgt.IsAlive()) {
        const tIdx = atkTgt.entindex() as number;
        const ci = tIdx > 0 && tIdx <= Core.MAX_ENTITY_TRAIT_SLOTS ? enemyCache.idxByEnt[tIdx] : -1;
        if (ci >= 0) {
            const dx = enemyCache.x[ci] - ctx.ux;
            const dy = enemyCache.y[ci] - ctx.uy;
            if (dx * dx + dy * dy <= effRange * effRange) {
                aimX = enemyCache.x[ci];
                aimY = enemyCache.y[ci];
                aimZ = enemyCache.z[ci];
                found = true;
            }
        }
    }
    if (!found) {
        for (let i = 0; i < Core.localEnemyCount; i++) {
            const ci = Core.localCacheIdx[i];
            if (Core.localDistSq[i] > effRange * effRange) continue;
            if (enemyCache.isMarked[ci] || hasUnitFlag(enemyCache.entIdx[ci], UnitFlag.IS_ENEMY_LEADER)) {
                aimX = enemyCache.x[ci];
                aimY = enemyCache.y[ci];
                aimZ = enemyCache.z[ci];
                found = true;
                break;
            }
        }
    }
    if (!found) {
        const cRes = Core.solveBestCircleAoE(ctx.ux, ctx.uy, ctx.uz, enemyCache, 250, effRange, false, 0.25, ctx.now, undefined, 0, undefined, 0.15, false);
        if (cRes.found && cRes.hits >= 1) {
            aimX = cRes.x;
            aimY = cRes.y;
            aimZ = cRes.z;
            found = true;
        }
    }
    if (found && ctx.commitWinner(spec.weight * Core.iausCompensate(0.88 * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_POSITION, 0, 0)) {
        ctx.x = aimX;
        ctx.y = aimY;
        ctx.z = aimZ;
    }
    return true;
}

function evalItemCripplingCrossbow(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
): true {
    const unit = ctx.curUnit!;
    const enemyCache = ctx.enemyCache;
    let bestTgt: CDOTA_BaseNPC | undefined;
    let bestScore = -1;
    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
        if (Core.localDistSq[i] > maxR * maxR) continue;
        const cand = enemyCache.ent[ci];
        const eIdx = enemyCache.entIdx[ci];
        if (cand === undefined || isStationaryConstructOrProp(cand, eIdx)) continue;
        if (!ctx.canTarget(unit, ab, spec.id, cand)) continue;
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if (
            (def &
                (Core.TargetDefenseFlag.MAGIC_IMMUNE |
                    Core.TargetDefenseFlag.LOTUS |
                    Core.TargetDefenseFlag.MIRROR_SHIELD |
                    Core.TargetDefenseFlag.COUNTERSPELL |
                    Core.TargetDefenseFlag.ILLUSION)) !==
            0
        ) {
            continue;
        }
        const highRegen = isHighRegenVampTarget(cand, eIdx);
        let s = isHeroTargetEligible(cand, eIdx) ? 0.78 : 0.62;
        if (highRegen) s += 0.18;
        if (enemyCache.isMarked[ci]) s += 0.06;
        if (s > bestScore) {
            bestScore = math.min(1.0, s);
            bestTgt = cand;
        }
    }
    if (
        bestTgt !== undefined &&
        ctx.commitWinner(
            spec.weight * Core.iausCompensate(bestScore * ctx.manaAxis, 2),
            ab,
            spec,
            beh,
            UnitOrder.CAST_TARGET,
            0,
            0,
        )
    ) {
        ctx.target = bestTgt;
    }
    return true;
}

function evalItemArcaneBlink(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
): true {
    const unit = ctx.curUnit!;
    if (unit.IsRooted() || !unit.HasMovementCapability() || ctx.nearestCi < 0) return true;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const uz = ctx.uz;
    const myCache = ctx.myCache;
    const enemyCache = ctx.enemyCache;

    // Standard ranged standoff / gap-close Arcane Blink:
    const nx = enemyCache.x[ctx.nearestCi];
    const ny = enemyCache.y[ctx.nearestCi];
    const dist = math.sqrt(ctx.nearestDistSq);
    let dirX: number;
    let dirY: number;
    let hopDist: number;
    if (dist < 360.0) {
        const dispAs = ctx.myCacheIdx >= 0 ? myCache.displayAs[ctx.myCacheIdx] : unit.GetDisplayAttackSpeed();
        if (Core.isUnitHighAsTurret(unit, ctx.uKey, dispAs) && ctx.casterHpPct > 0.40) return true;
        dirX = (ux - nx) / math.max(1.0, dist);
        dirY = (uy - ny) / math.max(1.0, dist);
        hopDist = math.min(effRange, 520.0);
    } else if (dist > 780.0 && dist <= effRange + 560.0) {
        dirX = (nx - ux) / dist;
        dirY = (ny - uy) / dist;
        hopDist = math.min(effRange, math.max(180.0, dist - 540.0));
    } else {
        return true;
    }
    const lx = Core.clampUnitArenaX(ux + dirX * hopDist);
    const ly = Core.clampUnitArenaY(uy + dirY * hopDist);
    if (!Nav.queryArenaCellWalkableAndZ(lx, ly, uz, 64.0)) return true;
    if (Core.countCachedUnitsNearPoint(enemyCache, lx, ly, 340.0) >= 2) return true;
    if (ctx.commitWinner(spec.weight * Core.iausCompensate(0.86 * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_POSITION, 0, 0)) {
        ctx.x = lx;
        ctx.y = ly;
        ctx.z = Nav.getArenaCellZ(lx, ly);
    }
    return true;
}

function evalItemHarpoon(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
): true {
    const unit = ctx.curUnit!;
    const enemyCache = ctx.enemyCache;
    const holdForPopper = hasReadyLinkenPopperInCands(ctx);
    let bestTgt: CDOTA_BaseNPC | undefined;
    let bestScore = -1;
    const minDistance = ab.GetSpecialValueFor("ai_pull_min_distance");
    let bestDistSq = 0;
    for (let i = 0; i < Core.localEnemyCount; i++) {
        if (Core.localDistSq[i] < minDistance * minDistance) continue;
        const ci = Core.localCacheIdx[i];
        const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
        if (Core.localDistSq[i] > maxR * maxR) continue;
        const cand = enemyCache.ent[ci];
        const eIdx = enemyCache.entIdx[ci];
        if (cand === undefined || isStationaryConstructOrProp(cand, eIdx)) continue;
        if (!ctx.canTarget(unit, ab, spec.id, cand)) continue;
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
        if (holdForPopper && (def & Core.TargetDefenseFlag.LINKENS) !== 0) continue;
        const s =
            (isHeroTargetEligible(cand, eIdx) ? 0.90 : 0.72) +
            (enemyCache.isMarked[ci] ? 0.06 : 0.0);
        if (s > bestScore) {
            bestScore = math.min(1.0, s);
            bestTgt = cand;
            bestDistSq = Core.localDistSq[i];
        }
    }
    if (bestTgt !== undefined) {
        const util = spec.weight * Core.iausCompensate(bestScore * ctx.manaAxis, 2);
        const speed = ab.GetSpecialValueFor("projectile_speed");
        const flight = speed > 0 ? math.sqrt(bestDistSq) / speed : 0;
        if (ctx.commitWinner(util, ab, spec, beh, UnitOrder.CAST_TARGET, ab.GetCastPoint(), flight)) {
            ctx.target = bestTgt;
        }
    }
    return true;
}

function evalItemHurricanePike(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    casterBkb: boolean,
): boolean {
    const unit = ctx.curUnit!;
    const myCache = ctx.myCache;
    const enemyCache = ctx.enemyCache;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const uz = ctx.uz;
    const dispAs = ctx.myCacheIdx >= 0 ? myCache.displayAs[ctx.myCacheIdx] : unit.GetDisplayAttackSpeed();
    const highAsTurretHold = Core.isUnitHighAsTurret(unit, ctx.uKey, dispAs) && ctx.casterHpPct >= 0.55;

    if (!highAsTurretHold && ctx.casterIsRanged && ctx.nearestCi >= 0 && ctx.nearestDistSq <= 350 * 350) {
        const eCand = enemyCache.ent[ctx.nearestCi];
        const ex = enemyCache.x[ctx.nearestCi];
        const ey = enemyCache.y[ctx.nearestCi];
        const def = Core.getTargetDefenseFlags(enemyCache, ctx.nearestCi);
        const blocked =
            isStationaryConstructOrProp(eCand, enemyCache.entIdx[ctx.nearestCi]) ||
            (def & (Core.TargetDefenseFlag.MAGIC_IMMUNE | Core.TargetDefenseFlag.COUNTERSPELL)) !== 0 ||
            (!casterBkb && (def & (Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD)) !== 0) ||
            (ctx.casterHpPct >= 0.45 && hasAlliedMeleeNearPoint(myCache, ex, ey, 260.0, ctx.uKey));
        if (!blocked && eCand !== undefined && !isTargetInLockedTeamZone(eCand, ctx.myTeam, ex, ey)) {
            const dx = ux - ex;
            const dy = uy - ey;
            const dLen = math.max(1.0, math.sqrt(dx * dx + dy * dy));
            const backX = Core.clampUnitArenaX(ux + (dx / dLen) * 450.0);
            const backY = Core.clampUnitArenaY(uy + (dy / dLen) * 450.0);
            if (Nav.queryArenaCellWalkableAndZ(backX, backY, uz, 64.0) && ctx.canTarget(unit, ab, spec.id, eCand)) {
                if (ctx.commitWinner(spec.weight * 0.96, ab, spec, beh, UnitOrder.CAST_TARGET, 0, 0)) {
                    ctx.target = eCand;
                }
                return true;
            }
        }
    }
    // Offensive ranged Hurricane Pike (`4`-shot burst opener; vetoed for `AS >= 500` turrets or enemies engaged by allied melee within `260u`):
    if (
        !highAsTurretHold &&
        ctx.casterIsRanged &&
        !unit.IsDisarmed() &&
        ctx.casterHpPct >= 0.58 &&
        !unit.HasModifier("modifier_item_hurricane_pike_range")
    ) {
        const offRange = 425.0 + unit.GetCastRangeBonus();
        let bestCand: CDOTA_BaseNPC | undefined;
        let bestScore = -1;
        for (let i = 0; i < Core.localEnemyCount; i++) {
            const ci = Core.localCacheIdx[i];
            const maxR = offRange + ctx.casterHull + enemyCache.hull[ci];
            if (Core.localDistSq[i] > maxR * maxR) continue;
            const eCand = enemyCache.ent[ci];
            const eIdx = enemyCache.entIdx[ci];
            if (eCand === undefined || eCand.IsAttackImmune() || isStationaryConstructOrProp(eCand, eIdx)) continue;
            const def = Core.getTargetDefenseFlags(enemyCache, ci);
            if (
                (def &
                    (Core.TargetDefenseFlag.MAGIC_IMMUNE |
                        Core.TargetDefenseFlag.ETHEREAL_GHOST |
                        Core.TargetDefenseFlag.ILLUSION |
                        Core.TargetDefenseFlag.COUNTERSPELL)) !==
                    0 ||
                (!casterBkb && (def & (Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD)) !== 0)
            ) {
                continue;
            }
            const ex = enemyCache.x[ci];
            const ey = enemyCache.y[ci];
            if (isTargetInLockedTeamZone(eCand, ctx.myTeam, ex, ey)) continue;
            if (hasAlliedMeleeNearPoint(myCache, ex, ey, 260.0, ctx.uKey)) continue;
            const dx = ux - ex;
            const dy = uy - ey;
            const dLen = math.max(1.0, math.sqrt(dx * dx + dy * dy));
            const backX = Core.clampUnitArenaX(ux + (dx / dLen) * 450.0);
            const backY = Core.clampUnitArenaY(uy + (dy / dLen) * 450.0);
            if (!Nav.queryArenaCellWalkableAndZ(backX, backY, uz, 64.0)) continue;
            if (Core.countCachedUnitsNearPoint(enemyCache, backX, backY, 300.0) > 0) continue;
            if (!ctx.canTarget(unit, ab, spec.id, eCand)) continue;
            const sc = (isHeroTargetEligible(eCand, eIdx) ? 0.90 : 0.72) + (enemyCache.isMarked[ci] ? 0.06 : 0);
            if (sc > bestScore) {
                bestScore = sc;
                bestCand = eCand;
            }
        }
        if (bestCand !== undefined && ctx.commitWinner(spec.weight * math.min(0.94, bestScore), ab, spec, beh, UnitOrder.CAST_TARGET, 0, 0)) {
            ctx.target = bestCand;
            return true;
        }
    }
    return false;
}

export function estimateDagonRawDamage(ab: CDOTABaseAbility, id: string): number {
    // Custom damage is scaled in the damage hub, so its live server special is still the base.
    if (id !== "item_ot_tw_dagon_5") return ab.GetSpecialValueFor("damage");
    const caster = ab.GetCaster();
    const item = ab as CDOTABaseAbility & { peakEpoch?: number; peakCost?: number };
    const cost = item.peakEpoch === itemRoundEpoch() ? item.peakCost ?? 0 : 0;
    const base = scaledItemValue(caster, id, "damage");
    return cost > 0 ? base + cost * scaledItemValue(caster, id, "charge_pct") * 0.01 : base;
}

function evalItemDagon(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
    casterBkb: boolean,
): true {
    const id = spec.id;
    const unit = ctx.curUnit!;
    const enemyCache = ctx.enemyCache;
    const now = ctx.now;
    const holdForPopper = hasReadyLinkenPopperInCands(ctx);
    const curHp = math.max(1, unit.GetHealth());
    const rawBurst = estimateDagonRawDamage(ab, id);
    const heroHoldRad = effRange + ctx.casterHull + 220.0;
    const heroHoldRadSq = heroHoldRad * heroHoldRad;
    let hasHeroInHoldRange = false;
    if (enemyCache.hasHeroEligible) {
        for (let k = 0; k < Core.localEnemyCount; k++) {
            if (Core.localDistSq[k] > heroHoldRadSq) continue;
            const hci = Core.localCacheIdx[k];
            if (!enemyCache.isOther[hci] && (enemyCache.isCommander[hci] || enemyCache.isHeroTargetEligible[hci])) {
                hasHeroInHoldRange = true;
                break;
            }
        }
    }
    let bestTgt: CDOTA_BaseNPC | undefined;
    let bestCi = -1;
    let bestScore = -1;
    let bestDmg = 0;
    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
        if (Core.localDistSq[i] > maxR * maxR) continue;
        const cand = enemyCache.ent[ci];
        const eIdx = enemyCache.entIdx[ci];
        if (!ctx.canTarget(unit, ab, id, cand)) continue;
        if (cand.HasModifier("modifier_ot_edict_shatter_prop")) continue;
        const isHeroTarget = enemyCache.isCommander[ci] || enemyCache.isHeroTargetEligible[ci];
        if (hasHeroInHoldRange && !isHeroTarget) {
            continue;
        }
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if (
            (def &
                (Core.TargetDefenseFlag.MAGIC_IMMUNE |
                    Core.TargetDefenseFlag.BORROWED_TIME |
                    Core.TargetDefenseFlag.WRAITH_GHOST |
                    Core.TargetDefenseFlag.LOTUS |
                    Core.TargetDefenseFlag.MIRROR_SHIELD |
                    Core.TargetDefenseFlag.COUNTERSPELL)) !==
                0 ||
            hasAeonDiskDamageNegation(cand, def)
        ) {
            continue;
        }
        if (!casterBkb && (def & Core.TargetDefenseFlag.SPIKED_CARAPACE) !== 0 && cand.HasModifier("modifier_nyx_assassin_spiked_carapace")) {
            continue;
        }
        if (holdForPopper && (def & Core.TargetDefenseFlag.LINKENS) !== 0) continue;
        if ((def & Core.TargetDefenseFlag.ILLUSION) !== 0) {
            if (0.86 > bestScore) {
                bestScore = 0.86;
                bestTgt = cand;
                bestCi = ci;
                bestDmg = enemyCache.hp[ci];
            }
            continue;
        }
        const remHp = enemyCache.hp[ci] - enemyCache.estIncomingDmg[ci] - Core.getInFlightDamageOnEnt(eIdx, now);
        if (remHp <= 0) continue;
        const isEth = (def & Core.TargetDefenseFlag.ETHEREAL_GHOST) !== 0;
        // Live magic resistance already includes the ethereal debuff.
        const estDmg = Core.estimateMitigatedDamage(rawBurst, "MAGICAL", enemyCache.armor[ci], enemyCache.mr[ci]);
        // Sync Shotgun E-Blade projectile arrival (hold up to `0.55s` unless Dagon already kills without ethereal amp):
        const ebladeImp = IM.ebladeImpactAt[eIdx] ?? 0;
        if (!isEth && ebladeImp > now && ebladeImp - now <= 0.55 && estDmg < remHp) {
            continue;
        }
        if (!casterBkb && (def & Core.TargetDefenseFlag.BLADE_MAIL) !== 0 && estDmg >= 0.45 * curHp) {
            continue;
        }
        const healUrgency = id === "item_ot_tw_dagon_5" && ctx.casterHpPct < 0.65 ? (0.65 - ctx.casterHpPct) * 0.35 : 0;
        const ethBonus = isEth ? 0.25 : 0.0;
        const heroPrio = enemyCache.isCommander[ci] ? 0.45 : isHeroTarget ? 0.25 : 0.0;
        const s =
            (estDmg >= remHp ? 0.98 : 0.78 + math.min(0.14, (estDmg / math.max(1.0, remHp)) * 0.16)) +
            healUrgency +
            ethBonus +
            heroPrio;
        if (s > bestScore) {
            bestScore = s;
            bestTgt = cand;
            bestCi = ci;
            bestDmg = estDmg;
        }
    }
    const clampedScore = math.min(1.18, bestScore);
    if (
        bestTgt !== undefined &&
        ctx.commitWinner(spec.weight * Core.iausCompensate(math.min(1.0, clampedScore) * ctx.manaAxis, 2) + (clampedScore > 1.0 ? clampedScore - 1.0 : 0), ab, spec, beh, UnitOrder.CAST_TARGET, 0, 0)
    ) {
        ctx.target = bestTgt;
        ctx.estTargetCi = bestCi;
        ctx.estTargetDmg = bestDmg;
    }
    return true;
}

function evalItemHandOfMidas(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
): true {
    const id = spec.id;
    const unit = ctx.curUnit!;
    const enemyCache = ctx.enemyCache;
    const now = ctx.now;
    const casterBkb = hasBkbOrSpellImmunity(unit);
    const holdForPopper = hasReadyLinkenPopperInCands(ctx);

    let bestCreep: CDOTA_BaseNPC | undefined;
    let bestCreepCi = -1;
    let bestCreepAuthentic = false;
    let bestCreepHp = -1;

    let bestHero: CDOTA_BaseNPC | undefined;
    let bestHeroCi = -1;
    let bestHeroScore = -1;

    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
        if (Core.localDistSq[i] > maxR * maxR) continue;
        const cand = enemyCache.ent[ci];
        if (cand === undefined) continue;
        const eIdx = enemyCache.entIdx[ci];
        if (
            enemyCache.isOther[ci] ||
            cand.IsBuilding() ||
            cand.IsOther() ||
            cand.IsCourier() ||
            isStationaryConstructOrProp(cand, eIdx) ||
            hasUnitFlag(eIdx, UnitFlag.OMG_PROXY | UnitFlag.COSMETIC_PROP)
        ) {
            continue;
        }
        if (!ctx.canTarget(unit, ab, id, cand)) continue;
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if ((def & (Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD | Core.TargetDefenseFlag.COUNTERSPELL)) !== 0) {
            continue;
        }
        if (holdForPopper && (def & Core.TargetDefenseFlag.LINKENS) !== 0) continue;

        const isWeakIllu = cand.IsIllusion() && !hasUnitFlag2(eIdx, UnitFlag2.STRONG_ILLUSION);
        const isProtected =
            !isWeakIllu &&
            (cand.IsHero() ||
                cand.IsAncient() ||
                cand.IsRealHero() ||
                cand.IsCreepHero() ||
                hasUnitFlag(
                    eIdx,
                    UnitFlag.IS_ENEMY_LEADER |
                        UnitFlag.IS_CAPTAIN |
                        UnitFlag.IS_COMMANDER |
                        UnitFlag.PERSISTENT,
                ) ||
                hasUnitFlag2(
                    eIdx,
                    UnitFlag2.ENEMY_CM_HERO |
                        UnitFlag2.MIRAGE_CLONE |
                        UnitFlag2.STRONG_ILLUSION |
                        UnitFlag2.SPIRIT_BEAR,
                ));

        if (!isProtected) {
            const isAuthentic = !cand.IsSummoned() && !cand.IsIllusion();
            const hp = enemyCache.hp[ci];
            if (
                bestCreep === undefined ||
                (isAuthentic && !bestCreepAuthentic) ||
                (isAuthentic === bestCreepAuthentic && hp > bestCreepHp)
            ) {
                bestCreep = cand;
                bestCreepCi = ci;
                bestCreepAuthentic = isAuthentic;
                bestCreepHp = hp;
            }
            continue;
        }

        if (bestCreep !== undefined) continue;
        if (
            (def & (Core.TargetDefenseFlag.BORROWED_TIME | Core.TargetDefenseFlag.WRAITH_GHOST)) !== 0 ||
            hasAeonDiskDamageNegation(cand, def)
        ) {
            continue;
        }
        if (!casterBkb && (def & Core.TargetDefenseFlag.SPIKED_CARAPACE) !== 0 && cand.HasModifier("modifier_nyx_assassin_spiked_carapace")) {
            continue;
        }
        if (!casterBkb && (def & Core.TargetDefenseFlag.BLADE_MAIL) !== 0 && ctx.casterHpPct < 0.35) {
            continue;
        }
        const remHp = enemyCache.hp[ci] - enemyCache.estIncomingDmg[ci] - Core.getInFlightDamageOnEnt(eIdx, now);
        if (remHp <= 0) continue;

        const s = math.min(
            0.94,
            0.72 +
                (enemyCache.isCommander[ci] ? 0.24 : 0) +
                (hasUnitFlag(eIdx, UnitFlag.IS_ENEMY_LEADER)
                    ? 0.18
                    : enemyCache.isHeroTargetEligible[ci]
                      ? 0.12
                      : 0) +
                (enemyCache.isMarked[ci] ? 0.08 : 0) +
                (enemyCache.hpPct[ci] <= 0.35 ? 0.06 : 0) +
                math.min(0.10, enemyCache.maxHp[ci] * 0.00004),
        );
        if (s > bestHeroScore) {
            bestHero = cand;
            bestHeroCi = ci;
            bestHeroScore = s;
        }
    }

    const chosen = bestCreep ?? bestHero;
    if (chosen === undefined) return true;
    const chosenCi = bestCreep !== undefined ? bestCreepCi : bestHeroCi;
    const chosenScore = bestCreep !== undefined ? (bestCreepAuthentic ? 0.96 : 0.90) : bestHeroScore;
    if (
        ctx.commitWinner(
            spec.weight * Core.iausCompensate(chosenScore * ctx.manaAxis, 2),
            ab,
            spec,
            beh,
            UnitOrder.CAST_TARGET,
            0,
            0,
        )
    ) {
        ctx.target = chosen;
        ctx.estTargetCi = chosenCi;
        if (bestCreep !== undefined) {
            ctx.estTargetDmg = enemyCache.hp[chosenCi];
        } else {
            const baseDmg = scaledItemValue(unit, id, "boss_base_damage");
            const hpPct = scaledItemValue(unit, id, "boss_max_hp_pct");
            const hpCap = scaledItemValue(unit, id, "boss_max_hp_cap");
            ctx.estTargetDmg = baseDmg + math.min(hpCap, enemyCache.maxHp[chosenCi] * hpPct * 0.01);
        }
    }
    return true;
}

function evalItemHalberdOrSkypiercer(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
): true {
    const unit = ctx.curUnit!;
    const enemyCache = ctx.enemyCache;
    const now = ctx.now;
    const holdForPopper = hasReadyLinkenPopperInCands(ctx);
    let bestTgt: CDOTA_BaseNPC | undefined;
    let bestAtk = 0;
    for (let i = 0; i < Core.localEnemyCount; i++) {
        const ci = Core.localCacheIdx[i];
        const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
        if (Core.localDistSq[i] > maxR * maxR) continue;
        const cand = enemyCache.ent[ci];
        const eIdx = enemyCache.entIdx[ci];
        if (isStationaryConstructOrProp(cand, eIdx)) continue;
        if (cand === undefined || cand.IsDisarmed() || cand.IsHexed() || !ctx.canTarget(unit, ab, spec.id, cand)) continue;
        // 3-Channel Disarm Stagger: do not waste Halberd/Skypiercer on already stunned/hexed/disarmed targets:
        const disRem = math.max(
            enemyCache.disableRem[ci],
            math.max((ctx.reservedDisableUntil[eIdx] ?? 0) - now, (IM.reservedDisarmUntil[eIdx] ?? 0) - now),
        );
        if (disRem > 0.45) continue;
        const def = Core.getTargetDefenseFlags(enemyCache, ci);
        if ((def & (Core.TargetDefenseFlag.MAGIC_IMMUNE | Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD | Core.TargetDefenseFlag.COUNTERSPELL)) !== 0) {
            continue;
        }
        if (holdForPopper && (def & Core.TargetDefenseFlag.LINKENS) !== 0) continue;
        const atkScore = enemyCache.avgAtkDmg[ci] * (isHeroTargetEligible(cand, eIdx) ? 1.5 : 0.6);
        if (atkScore > bestAtk) {
            bestAtk = atkScore;
            bestTgt = cand;
        }
    }
    if (bestTgt !== undefined && ctx.commitWinner(spec.weight * Core.iausCompensate(0.9 * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_TARGET, 0, 0)) {
        ctx.target = bestTgt;
    }
    return true;
}

function evalItemDarkTerror(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
): true {
    const rad = ab.GetAOERadius();
    if (rad <= 0) return true;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const uz = ctx.uz;
    const myCache = ctx.myCache;
    const enemyCache = ctx.enemyCache;
    const myTeam = ctx.myTeam;
    const rSq = rad * rad;

    let bestScore = -1;
    let bestX = ux;
    let bestY = uy;
    let bestZ = uz;

    // Candidate 0: Centered on caster (`+0.55` self-buff guarantee):
    const selfEn = Core.countCachedUnitsNearPoint(enemyCache, ux, uy, rad);
    if (selfEn >= 1 && !UnitEventHub.hasOverlappingGroundZone("ot_tw_dark_terror", myTeam, ux, uy, rad, 0.55)) {
        const selfAl = Core.countCachedUnitsNearPoint(myCache, ux, uy, rad);
        bestScore = selfAl * 0.9 + selfEn + 0.55;
        bestX = ux;
        bestY = uy;
        bestZ = uz;
    }

    // Candidate 1: Midpoint between caster & nearest enemy (clamped inside `rad - 40` so caster is still buffed!):
    if (ctx.nearestCi >= 0) {
        const ex = enemyCache.x[ctx.nearestCi];
        const ey = enemyCache.y[ctx.nearestCi];
        const dx = ex - ux;
        const dy = ey - uy;
        const dist = math.sqrt(dx * dx + dy * dy);
        if (dist > 40.0 && dist <= effRange + rad) {
            const step = math.min(effRange, math.min(rad - 48.0, dist * 0.55));
            const mx = Core.clampUnitArenaX(ux + (dx / dist) * step);
            const my = Core.clampUnitArenaY(uy + (dy / dist) * step);
            const mEn = Core.countCachedUnitsNearPoint(enemyCache, mx, my, rad);
            if (mEn >= 1 && !UnitEventHub.hasOverlappingGroundZone("ot_tw_dark_terror", myTeam, mx, my, rad, 0.55)) {
                const mAl = Core.countCachedUnitsNearPoint(myCache, mx, my, rad);
                const coversCaster = (mx - ux) * (mx - ux) + (my - uy) * (my - uy) <= rSq;
                const sc = mAl * 0.9 + mEn + (coversCaster ? 0.55 : 0.0);
                if (sc > bestScore) {
                    bestScore = sc;
                    bestX = mx;
                    bestY = my;
                    bestZ = Nav.getArenaCellZ(mx, my);
                }
            }
        }
    }

    // Candidate 2: Optimal enemy cluster (pierces BKB):
    const cRes = Core.solveBestCircleAoE(
        ux, uy, uz, enemyCache, rad, effRange, false, 0.0, ctx.now, undefined, 0, undefined, 0.15, true,
    );
    if (cRes.found && cRes.hits >= 1 && !UnitEventHub.hasOverlappingGroundZone("ot_tw_dark_terror", myTeam, cRes.x, cRes.y, rad, 0.55)) {
        const cAl = Core.countCachedUnitsNearPoint(myCache, cRes.x, cRes.y, rad);
        const coversCaster = (cRes.x - ux) * (cRes.x - ux) + (cRes.y - uy) * (cRes.y - uy) <= rSq;
        const sc = cAl * 0.9 + cRes.hits + (coversCaster ? 0.55 : 0.0);
        if (sc > bestScore) {
            bestScore = sc;
            bestX = cRes.x;
            bestY = cRes.y;
            bestZ = cRes.z;
        }
    }

    if (bestScore > 0) {
        const u = spec.weight * Core.iausCompensate(math.min(1.0, 0.66 + 0.12 * bestScore) * ctx.manaAxis, 2);
        if (ctx.commitWinner(u, ab, spec, beh, UnitOrder.CAST_POSITION, 0, 0)) {
            ctx.x = bestX;
            ctx.y = bestY;
            ctx.z = bestZ;
            ctx.zoneFamily = "ot_tw_dark_terror";
            ctx.zoneRadius = rad;
            ctx.zoneDur = 5.0;
        }
    }
    return true;
}

function evalItemSeerStone(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
): true {
    const unit = ctx.curUnit!;
    const enemyCache = ctx.enemyCache;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const maxSq = (effRange + 400.0) * (effRange + 400.0);
    let bestCi = -1;
    let bestDSq = 1e15;
    for (let i = 0; i < enemyCache.count; i++) {
        if (enemyCache.isOther[i]) continue;
        const cand = enemyCache.ent[i];
        const unseen =
            enemyCache.seenByOpponent[i] !== 1 ||
            (cand !== undefined && !cand.IsNull() && !unit.CanEntityBeSeenByMyTeam(cand));
        if (!unseen) continue;
        const dx = enemyCache.x[i] - ux;
        const dy = enemyCache.y[i] - uy;
        const dSq = dx * dx + dy * dy;
        if (dSq <= maxSq && dSq < bestDSq) {
            bestDSq = dSq;
            bestCi = i;
        }
    }
    if (bestCi >= 0) {
        let tx = enemyCache.x[bestCi];
        let ty = enemyCache.y[bestCi];
        let tz = enemyCache.z[bestCi];
        if (bestDSq > effRange * effRange && bestDSq > 1.0) {
            const scale = math.max(0, effRange - 16.0) / math.sqrt(bestDSq);
            tx = Core.clampUnitArenaX(ux + (tx - ux) * scale);
            ty = Core.clampUnitArenaY(uy + (ty - uy) * scale);
            tz = Nav.getArenaCellZ(tx, ty);
        }
        if (ctx.commitWinner(spec.weight * 0.90, ab, spec, beh, UnitOrder.CAST_POSITION, 0, 0)) {
            ctx.x = tx;
            ctx.y = ty;
            ctx.z = tz;
        }
    }
    return true;
}

/**
 * Evaluates specialized custom/neutral/`7.42` items (`TOGGLE`, `TEAM_BOTH`, `Refresher`/`Ex Machina`, `Nullifier`,
 * `E-Blade`, `Hurricane Pike`, `Havoc Hammer`, `Ogre Seal Totem`, `Starforge`/`Meteor Hammer`, `Arcane Blink` standoff).
 */
export function tryEvalSpecialItemCandidate(
    ctx: TacticalEvalContext,
    ab: CDOTABaseAbility,
    spec: AiCastSpec,
    beh: number,
    effRange: number,
): boolean {
    const id = spec.id;
    const unit = ctx.curUnit!;
    const uKey = ctx.uKey;
    const ux = ctx.ux;
    const uy = ctx.uy;
    const uz = ctx.uz;
    const myCache = ctx.myCache;
    const enemyCache = ctx.enemyCache;
    const now = ctx.now;

    // --- 1. TOGGLE Items (`0` `spellBudget` spent in `dispatchWinningCast`) ---
    if ((beh & AbilityBehavior.TOGGLE) !== 0) {
        if (id !== "item_ot_tw_radiance" && Hints.AI_LOCKED_ON_TOGGLE_ITEMS[id] === true) {
            if (!ab.GetToggleState()) {
                ctx.commitWinner(spec.weight * 0.95, ab, spec, beh, UnitOrder.CAST_TOGGLE, 0, 0);
            }
            return true;
        }
        if (id === "item_ot_tw_berserkers_sabatons") {
            const isOn = ab.GetToggleState();
            const atkRange = ctx.myCacheIdx >= 0 ? myCache.atkRange[ctx.myCacheIdx] : unit.Script_GetAttackRange();
            const onDist = math.max(650, atkRange + 120);
            const offDist = onDist + 300;
            const wantOn = isOn
                ? ctx.casterHpPct > 0.30 && ctx.nearestDistSq <= offDist * offDist
                : ctx.casterHpPct >= 0.38 && ctx.nearestDistSq <= onDist * onDist;
            if (wantOn !== isOn) {
                ctx.commitWinner(spec.weight * 0.92, ab, spec, beh, UnitOrder.CAST_TOGGLE, 0, 0);
            }
            return true;
        }
        return false;
    }

    // --- 2. Refreshers (`Ex Machina` vs `Refresher` vs `item_ot_tw_refresher`) ---
    if (
        id === "item_ex_machina" ||
        id === "item_ot_tw_ex_machina" ||
        id === "item_refresher" ||
        id === "item_refresher_shard" ||
        id === "item_ot_tw_refresher"
    ) {
        return evalItemRefreshers(ctx, ab, spec, beh);
    }

    // --- 3. Summon Cap Gate (`item_demonicon`, `item_necronomicon*`) ---
    if (
        id === "item_demonicon" ||
        id === "item_necronomicon_3" ||
        id === "item_necronomicon_2" ||
        id === "item_necronomicon"
    ) {
        if (myCache.count + enemyCache.count > 80) return true;
        return false;
    }

    // --- 4. Self-Buff / Survival / Custom Timewarped / PBAoE Knockback Safeguards ---
    if (id === "item_silver_edge") return evalItemSilverEdge(ctx, ab, spec, beh);
    if (id === "item_ot_tw_manta") return evalItemTwManta(ctx, ab, spec, beh);
    if (id === "item_ot_tw_reality_hourglass") return evalItemRealityHourglass(ctx, ab, spec, beh);
    if (id === "item_ot_tw_dark_terror") return evalItemDarkTerror(ctx, ab, spec, beh, effRange);
    if (id === "item_ot_tw_bloodstone" || id === "item_bloodstone") return evalItemBloodstone(ctx, ab, spec, beh);
    if (id === "item_ot_tw_spirit_vessel") return evalItemSpiritVessel(ctx, ab, spec, beh, effRange);
    if (id === "item_ot_tw_sphere") return evalItemTwSphere(ctx, ab, spec, beh, effRange);
    if (id === "item_gale_guard" || id === "item_force_field") return evalItemDefensiveNeutralAura(ctx, ab, spec, beh);
    if (id === "item_rippers_lash") return evalItemRippersLash(ctx, ab, spec, beh, effRange);
    if (id === "item_crippling_crossbow") return evalItemCripplingCrossbow(ctx, ab, spec, beh, effRange);
    if (id === "item_seer_stone") return evalItemSeerStone(ctx, ab, spec, beh, effRange);
    if (id === "item_arcane_ring" || id === "item_arcane_boots") {
        if (unitHasManaWardKeystone(unit, uKey) && ctx.manaRatio <= 0.30) {
            ctx.commitWinner(math.max(spec.weight, 2.35) * 0.98, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
            return true;
        }
        return false;
    }
    if (id === "item_soul_ring") {
        if (ctx.manaRatio > 0.72 || ctx.casterHpPct < 0.45 || ctx.nearestDistSq > 950 * 950) return true;
        ctx.commitWinner(spec.weight * 0.88, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
        return true;
    }
    if (id === "item_havoc_hammer") {
        let validHits = 0;
        for (let i = 0; i < Core.localEnemyCount; i++) {
            if (Core.localDistSq[i] > 380 * 380) continue;
            const ci = Core.localCacheIdx[i];
            const cand = enemyCache.ent[ci];
            if (cand === undefined) continue;
            const ex = enemyCache.x[ci];
            const ey = enemyCache.y[ci];
            // VETO knocking enemies out of `Chrono`/`Black Hole`/`Duel` or allied melee kill-surround!
            if (isTargetInLockedTeamZone(cand, ctx.myTeam, ex, ey)) return true;
            if (enemyCache.hpPct[ci] < 0.35 && Core.countCachedUnitsNearPoint(myCache, ex, ey, 260.0, uKey) >= 2) {
                return true;
            }
            const def = Core.getTargetDefenseFlags(enemyCache, ci);
            if ((def & Core.TargetDefenseFlag.MAGIC_IMMUNE) === 0 && Core.localDistSq[i] <= 350 * 350) {
                validHits += 1;
            }
        }
        if (validHits <= 0) return true;
        ctx.commitWinner(spec.weight * Core.iausCompensate(0.86 * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
        return true;
    }
    if (id === "item_martyrs_plate") {
        if (ctx.casterHpPct < 0.50 || myCache.lowestHeroHpPct > 0.82 || ctx.nearestDistSq > 1100 * 1100) return true;
        ctx.commitWinner(spec.weight * 0.88, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
        return true;
    }
    if (id === "item_outworld_staff") {
        if (hasBkbRageOrSatanicActive(unit)) return true;
        const incBurst = math.max(Core.getIncomingSpellAndProjBurstOnEnt(uKey, now), IM.preSpikeL12);
        if (incBurst < unit.GetHealth() * 0.90) return true;
        ctx.commitWinner(spec.weight * 0.96, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
        return true;
    }
    if (id === "item_cyclone" || id === "item_wind_waker") {
        if (
            !hasBkbOrSpellImmunity(unit) &&
            !unit.HasModifier("modifier_eul_cyclone") &&
            !unit.HasModifier("modifier_wind_waker") &&
            ctx.canTarget(unit, ab, id, unit)
        ) {
            const needSelfSave =
                IM.preSpikeUrgent ||
                (id === "item_cyclone" &&
                    !unit.IsChanneling() &&
                    (unit.IsSilenced() ||
                        unit.IsRooted() ||
                        (unit.IsDisarmed() && !unit.HasModifier("modifier_heavens_halberd_debuff")) ||
                        Core.hasHighValueWeakDispellableDebuff(unit) ||
                        (ctx.casterHpPct <= 0.32 &&
                            ctx.nearestDistSq <= 650 * 650 &&
                            (myCache.nonOtherCount > 1 || ctx.spellCooldownSum > 0 || ctx.itemCooldownSum > 0))));
            if (needSelfSave) {
                if (
                    ctx.commitWinner(
                        spec.weight * (IM.preSpikeUrgent ? 0.95 : 0.92),
                        ab,
                        spec,
                        beh,
                        UnitOrder.CAST_TARGET,
                        0,
                        0,
                    )
                ) {
                    ctx.target = unit;
                }
                return true;
            }
        }
        return false;
    }
    if (id === "item_ot_tw_greater_crit") {
        return unit.IsDisarmed() || unit.HasModifier("modifier_ot_tw_daedalus_whirlwind");
    }
    if (
        id === "item_satanic" ||
        id === "item_ot_tw_satanic" ||
        id === "item_flayers_bota"
    ) {
        if (unit.IsDisarmed()) return true;
        const atkR = (ctx.myCacheIdx >= 0 ? myCache.atkRange[ctx.myCacheIdx] : unit.Script_GetAttackRange()) + 165.0;
        const isSatanic = id === "item_satanic" || id === "item_ot_tw_satanic";
        const effDistSq = isSatanic ? ctx.nearestDistSq : math.min(ctx.nearestDistSq, Core.getAllInEggDistSq(ctx.myTeam, ux, uy));
        if (effDistSq > atkR * atkR) return true;
        const preSpikeSatanic = isSatanic && ctx.casterHpPct <= 0.68 && IM.preSpikeL12 >= 0.50 * math.max(1, unit.GetHealth());
        if (isSatanic && ctx.casterHpPct > 0.60 && !preSpikeSatanic) {
            if (!(id === "item_ot_tw_satanic" && (unit.IsRooted() || ctx.casterSlowed) && ctx.casterHpPct <= 0.74)) {
                return true;
            }
        }
        if (preSpikeSatanic) {
            ctx.commitWinner(spec.weight * 0.96, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
            return true;
        }
        return false;
    }
    if (id === "item_blade_mail") {
        if ((beh & AbilityBehavior.NO_TARGET) === 0 || unit.HasModifier("modifier_item_blade_mail_reflect")) {
            return true;
        }
        const incBurst = Core.getIncomingSpellAndProjBurstOnEnt(uKey, now);
        if (ctx.casterHpPct > 0.85 && incBurst <= 0) return true;
        if (ctx.nearestDistSq > 950 * 950 && incBurst <= 0) return true;
        const urgency = incBurst > 0 || ctx.casterHpPct <= 0.60 ? 0.94 : 0.86;
        ctx.commitWinner(spec.weight * urgency, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
        return true;
    }
    if (id === "item_hood_of_defiance") {
        if (ctx.casterHpPct > 0.82 && Core.getIncomingSpellAndProjBurstOnEnt(uKey, now) <= 0) return true;
        if (ctx.nearestDistSq > 900 * 900) return true;
        ctx.commitWinner(spec.weight * 0.88, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
        return true;
    }
    if (id === "item_guardian_greaves" || id === "item_ot_tw_guardian_greaves") {
        if (
            unit.IsSilenced() ||
            unit.IsRooted() ||
            Core.hasHighValueWeakDispellableDebuff(unit) ||
            (ctx.casterSlowed && ctx.casterHpPct <= 0.72)
        ) {
            ctx.commitWinner(spec.weight * 0.96, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
            return true;
        }
        return false;
    }
    if (id === "item_pipe" || id === "item_ot_tw_pipe") {
        if (unit.HasModifier("modifier_item_pipe_barrier") || unit.HasModifier("modifier_ot_tw_pipe_barrier")) {
            return true;
        }
        if (ctx.nearestDistSq > 1250 * 1250 && Core.getIncomingSpellAndProjBurstOnEnt(uKey, now) <= 0) return true;
        return false;
    }
    if (id === "item_crimson_guard" || id === "item_ot_tw_crimson_guard") {
        if (
            unit.HasModifier("modifier_item_crimson_guard_nostack") ||
            unit.HasModifier("modifier_item_crimson_guard_extra") ||
            unit.HasModifier("modifier_ot_tw_crimson_guard_active")
        ) {
            return true;
        }
        if (ctx.nearestDistSq > 1200 * 1200) return true;
        return false;
    }
    if (id === "item_boots_of_bearing" || id === "item_ot_tw_boots_of_bearing") {
        if (
            unit.HasModifier("modifier_item_boots_of_bearing_active") ||
            unit.HasModifier("modifier_ot_tw_boots_of_bearing_active")
        ) {
            return true;
        }
        if (ctx.nearestDistSq > 1400 * 1400) return true;
        return false;
    }
    if (id === "item_ghost" || id === "item_crellas_crozier" || id === "item_ot_tw_crellas_crozier") {
        if (unit.HasModifier("modifier_ot_tw_crellas_active") || unit.HasModifier("modifier_ghost_state")) {
            return true;
        }
        if (hasBkbOrSpellImmunity(unit)) return true;
        if (IM.preSpikeUrgent && IM.preSpikeLockCnt >= 2) {
            ctx.commitWinner(spec.weight * 0.95, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
            return true;
        }
        if (id === "item_ghost") return false;
        if (ctx.nearestDistSq > 880 * 880) return true;
        if (id === "item_ot_tw_crellas_crozier") {
            const urgency = ctx.casterHpPct <= 0.65 ? 0.94 : 0.86;
            ctx.commitWinner(spec.weight * urgency, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
            return true;
        }
        return false;
    }
    if (id === "item_black_king_bar" || id === "item_ot_tw_black_king_bar" || id === "item_minotaur_horn") {
        if (unit.HasModifier("modifier_black_king_bar_immune") || unit.HasModifier("modifier_ot_tw_bkb_avatar")) {
            return true;
        }
        if (
            IM.preSpikeUrgent &&
            (IM.preSpikeImminentStun ||
                Core.getIncomingSpellAndProjBurstOnEnt(uKey, now) >= 0.25 * math.max(1, unit.GetHealth()) ||
                Core.localEnemyCount >= 2)
        ) {
            ctx.commitWinner(spec.weight * 0.96, ab, spec, beh, UnitOrder.CAST_NO_TARGET, 0, 0);
            return true;
        }
        return false;
    }
    if (id === "item_ogre_seal_totem") {
        if (ctx.casterIsRanged) return true;
        const dispAs = ctx.myCacheIdx >= 0 ? myCache.displayAs[ctx.myCacheIdx] : unit.GetDisplayAttackSpeed();
        if (Core.isUnitHighAsTurret(unit, uKey, dispAs)) return true;
        if (unit.IsRooted() || !unit.HasMovementCapability()) return true;
        const radius = ab.GetSpecialValueFor("radius");
        const leap = ab.GetSpecialValueFor("leap_distance");
        const bounces = math.floor(ab.GetSpecialValueFor("max_bounces"));
        const speed = ab.GetSpecialValueFor("leap_speed");
        if (leap <= 0 || radius <= 0 || speed <= 0 || bounces <= 0) return true;
        const castPoint = ab.GetCastPoint();
        const firstImpact = castPoint + leap / speed;
        const cRes = Core.solveBestCircleAoE(ux, uy, uz, enemyCache, radius, leap * bounces, false, firstImpact, now, ctx.reservedDisableUntil, 0.2, undefined, 0.0);
        if (!cRes.found || cRes.hits < 1) return true;
        const dx = cRes.x - ux;
        const dy = cRes.y - uy;
        const dist = math.sqrt(dx * dx + dy * dy);
        if (dist < math.max(1, leap - radius) || dist > leap * bounces + radius) return true;
        const nx = dx / dist;
        const ny = dy / dist;
        for (let bounce = 1; bounce <= bounces; bounce++) {
            const x = Core.clampUnitArenaX(ux + nx * leap * bounce);
            const y = Core.clampUnitArenaY(uy + ny * leap * bounce);
            if (!Nav.queryArenaCellWalkableAndZ(x, y, uz, 72.0)) return true;
        }
        if (ctx.commitWinner(spec.weight * Core.iausCompensate(0.84 * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_NO_TARGET, castPoint, firstImpact)) {
            ctx.faceDirX = nx;
            ctx.faceDirY = ny;
        }
        return true;
    }

    // --- 5. Ranged Standoff `Arcane Blink` / `item_ot_tw_arcane_blink` & `item_ot_tw_starforge` / `item_meteor_hammer` ---
    if ((id === "item_arcane_blink" || id === "item_ot_tw_arcane_blink") && ctx.casterIsRanged) {
        return evalItemArcaneBlink(ctx, ab, spec, beh, effRange);
    }
    if (id === "item_ot_tw_starforge") {
        const landTime = ab.GetSpecialValueFor("land_time");
        const cRes = Core.solveBestCircleAoE(
            ux,
            uy,
            uz,
            enemyCache,
            ab.GetAOERadius(),
            effRange,
            false,
            landTime,
            now,
            ctx.reservedDisableUntil,
            0.25,
            undefined,
            0.0,
        );
        if (!cRes.found || cRes.hits < 1) return true;
        if (ctx.commitWinner(spec.weight * Core.iausCompensate(0.92 * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_POSITION, 0, landTime)) {
            ctx.x = cRes.x;
            ctx.y = cRes.y;
            ctx.z = cRes.z;
        }
        return true;
    }
    if (id === "item_meteor_hammer") {
        if (ctx.nearestDistSq <= 250 * 250 && !hasBkbOrSpellImmunity(unit)) return true;
        let bestCi = -1;
        let bestRem = 0;
        for (let i = 0; i < Core.localEnemyCount; i++) {
            const ci = Core.localCacheIdx[i];
            if (Core.localDistSq[i] > (effRange + 150) * (effRange + 150)) continue;
            const eIdx = enemyCache.entIdx[ci];
            const resRem = (ctx.reservedDisableUntil[eIdx] ?? 0) - now;
            // Include `IsRooted()` (`Overgrowth`, `Atos`, `Gleipnir`, `Pit of Malice`):
            const rootRem = enemyCache.isRooted[ci] ? 1.55 : 0.0;
            const rem = math.max(enemyCache.disableRem[ci], math.max(resRem, rootRem));
            if (rem >= 1.15 && rem > bestRem) {
                bestRem = rem;
                bestCi = ci;
            }
        }
        if (bestCi < 0) return true;
        if (ctx.commitWinner(spec.weight * Core.iausCompensate(0.9 * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_POSITION, 0, 2.0)) {
            ctx.x = enemyCache.x[bestCi];
            ctx.y = enemyCache.y[bestCi];
            ctx.z = enemyCache.z[bestCi];
        }
        return true;
    }
    if (id === "item_heavy_blade") {
        let bestX = 0;
        let bestY = 0;
        let bestZ = uz;
        let bestVal = 0;
        for (let i = 0; i < Core.localEnemyCount; i++) {
            const ci = Core.localCacheIdx[i];
            if (Core.localDistSq[i] > effRange * effRange) continue;
            const cand = enemyCache.ent[ci];
            if (cand === undefined) continue;
            const def = Core.getTargetDefenseFlags(enemyCache, ci);
            if (hasEnemyPurgableBuff(cand, def)) {
                const v = 0.88;
                if (v > bestVal) {
                    bestVal = v;
                    bestX = enemyCache.x[ci];
                    bestY = enemyCache.y[ci];
                    bestZ = enemyCache.z[ci];
                }
            }
        }
        if (myCache.dispelNeedIdx >= 0) {
            const ai = myCache.dispelNeedIdx;
            if (!myCache.hasHeroEligible || myCache.isCommander[ai] || myCache.isHeroTargetEligible[ai]) {
                const dx = myCache.x[ai] - ux;
                const dy = myCache.y[ai] - uy;
                if (dx * dx + dy * dy <= effRange * effRange && 0.92 > bestVal) {
                    bestVal = 0.92;
                    bestX = myCache.x[ai];
                    bestY = myCache.y[ai];
                    bestZ = myCache.z[ai];
                }
            }
        }
        if (bestVal <= 0) return true;
        if (ctx.commitWinner(spec.weight * Core.iausCompensate(bestVal * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_POSITION, 0, 0)) {
            ctx.x = bestX;
            ctx.y = bestY;
            ctx.z = bestZ;
        }
        return true;
    }

    // --- 6. Specialized `UNIT_TARGET` & `TEAM_BOTH` Items ---
    const casterBkb = hasBkbOrSpellImmunity(unit);

    if (id === "item_harpoon") {
        return evalItemHarpoon(ctx, ab, spec, beh, effRange);
    }

    if (id === "item_hurricane_pike") {
        return evalItemHurricanePike(ctx, ab, spec, beh, casterBkb);
    }

    if (id === "item_psychic_headband") {
        const dispAs = ctx.myCacheIdx >= 0 ? myCache.displayAs[ctx.myCacheIdx] : unit.GetDisplayAttackSpeed();
        if (Core.isUnitHighAsTurret(unit, uKey, dispAs) && ctx.casterHpPct > 0.40) return true;
        if (!ctx.casterIsRanged && ctx.casterHpPct > 0.50) return true;
        if (ctx.nearestCi < 0 || ctx.nearestDistSq > 320 * 320) return true;
        const eCand = enemyCache.ent[ctx.nearestCi];
        const def = Core.getTargetDefenseFlags(enemyCache, ctx.nearestCi);
        if (
            isStationaryConstructOrProp(eCand, enemyCache.entIdx[ctx.nearestCi]) ||
            (def & (Core.TargetDefenseFlag.MAGIC_IMMUNE | Core.TargetDefenseFlag.COUNTERSPELL)) !== 0 ||
            (!casterBkb && (def & (Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD)) !== 0)
        ) {
            return true;
        }
        if (!ctx.canTarget(unit, ab, id, eCand)) return true;
        const ex = enemyCache.x[ctx.nearestCi];
        const ey = enemyCache.y[ctx.nearestCi];
        if (isTargetInLockedTeamZone(eCand, ctx.myTeam, ex, ey)) return true;
        if (enemyCache.hpPct[ctx.nearestCi] < 0.35 && Core.countCachedUnitsNearPoint(myCache, ex, ey, 260.0, uKey) >= 2) {
            return true;
        }
        if (ctx.commitWinner(spec.weight * 0.9, ab, spec, beh, UnitOrder.CAST_TARGET, 0, 0)) {
            ctx.target = eCand;
        }
        return true;
    }

    if (id === "item_nullifier" || id === "item_ot_tw_ancient_nullifier") {
        const isAncientMute = id === "item_ot_tw_ancient_nullifier";
        const holdForPopper = hasReadyLinkenPopperInCands(ctx);
        let bestTgt: CDOTA_BaseNPC | undefined;
        let bestScore = -1;
        let bestIsAeonPurge = false;
        for (let i = 0; i < Core.localEnemyCount; i++) {
            const ci = Core.localCacheIdx[i];
            const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
            if (Core.localDistSq[i] > maxR * maxR) continue;
            const cand = enemyCache.ent[ci];
            const eIdx = enemyCache.entIdx[ci];
            if (isStationaryConstructOrProp(cand, eIdx)) continue;
            if (!ctx.canTarget(unit, ab, id, cand)) continue;
            const def = Core.getTargetDefenseFlags(enemyCache, ci);
            if ((def & (Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD | Core.TargetDefenseFlag.COUNTERSPELL)) !== 0) continue;
            if (holdForPopper && (def & Core.TargetDefenseFlag.LINKENS) !== 0) continue;

            const isAeon = (def & Core.TargetDefenseFlag.AEON_DISK) !== 0 && hasPurgableAeonDiskBuff(cand);
            let s = -1;
            if (isAncientMute) {
                if (cand.HasModifier("modifier_ot_tw_ancient_nullifier_mute")) continue;
                const hasInv = cand.HasInventory() && isHeroTargetEligible(cand, eIdx);
                if (!hasInv && !isAeon && enemyCache.count > 2) continue;
                s = isAeon ? 1.0 : (hasInv ? 0.92 : 0.45) + (hasEnemyPurgableBuff(cand, def) ? 0.08 : 0);
            } else {
                if (cand.HasModifier("modifier_item_nullifier_mute") && !isAeon) continue;
                const hasBuff = hasEnemyPurgableBuff(cand, def);
                const isLeader = isHeroTargetEligible(cand, eIdx);
                if (!hasBuff && !isLeader) continue;
                s = isAeon ? 1.0 : hasBuff ? 0.96 : 0.76;
            }
            if ((isAeon && !bestIsAeonPurge) || ((!bestIsAeonPurge || isAeon) && s > bestScore)) {
                bestScore = math.min(1.0, s);
                bestTgt = cand;
                bestIsAeonPurge = isAeon;
            }
        }
        const util =
            spec.weight * Core.iausCompensate(bestScore * ctx.manaAxis, 2) +
            (bestIsAeonPurge ? 1.15 : 0.0);
        if (bestTgt !== undefined && ctx.commitWinner(util, ab, spec, beh, UnitOrder.CAST_TARGET, 0, 0.25)) {
            ctx.target = bestTgt;
        }
        return true;
    }

    if (id === "item_ethereal_blade" || id === "item_ot_tw_shotgun_eblade") {
        let hasReadyMagicFollowup = false;
        const ebladeCost = Core.getEffManaCost(ab);
        for (let c = 0; c < ctx.candCount; c++) {
            const sp = ctx.candSpec[c];
            const cab = ctx.candAb[c];
            if (sp === undefined || cab === undefined || cab.IsNull() || sp.id === id) continue;
            const isMagicFollowup =
                sp.id.indexOf("dagon") >= 0 ||
                (!sp.isItem && sp.tier === AiCastTier.DPS && cab.GetAbilityDamageType() === DamageTypes.MAGICAL);
            if (!isMagicFollowup) continue;
            if (ctx.curMana >= ebladeCost + Core.getEffManaCost(cab)) {
                hasReadyMagicFollowup = true;
                break;
            }
        }
        const casterAvgAtk = ctx.myCacheIdx >= 0 ? myCache.avgAtkDmg[ctx.myCacheIdx] : unit.GetAverageTrueAttackDamage(undefined);
        const selfIsPhysCarry = !unit.IsDisarmed() && casterAvgAtk >= Core.TACTICAL.ebladeCarryAttack && !hasReadyMagicFollowup;
        let rawMrShift = id === "item_ot_tw_shotgun_eblade"
            ? math.abs(scaledItemValue(unit, id, "ethereal_magic_resist"))
            : math.abs(ab.GetSpecialValueFor("ethereal_damage_bonus"));
        if (rawMrShift <= 0) rawMrShift = math.abs(ab.GetSpecialValueFor("ethereal_magic_resist"));
        if (rawMrShift <= 0) rawMrShift = math.abs(ab.GetSpecialValueFor("magic_resistance_reduction"));
        const mrShift = rawMrShift > 0 ? rawMrShift * 0.01 : 0.40;

        const ebHeroRad = effRange + ctx.casterHull + 220.0;
        const ebHeroRadSq = ebHeroRad * ebHeroRad;
        let hasHeroForEb = false;
        if (enemyCache.hasHeroEligible) {
            for (let k = 0; k < Core.localEnemyCount; k++) {
                if (Core.localDistSq[k] > ebHeroRadSq) continue;
                const hci = Core.localCacheIdx[k];
                if (!enemyCache.isOther[hci] && (enemyCache.isCommander[hci] || enemyCache.isHeroTargetEligible[hci])) {
                    hasHeroForEb = true;
                    break;
                }
            }
        }
        let bestTgt: CDOTA_BaseNPC | undefined;
        let bestCi = -1;
        let bestScore = -1;
        let bestDmg = 0;
        for (let i = 0; i < Core.localEnemyCount; i++) {
            const ci = Core.localCacheIdx[i];
            const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
            if (Core.localDistSq[i] > maxR * maxR) continue;
            const cand = enemyCache.ent[ci];
            const eIdx = enemyCache.entIdx[ci];
            if (isStationaryConstructOrProp(cand, eIdx)) continue;
            const isHeroTarget = enemyCache.isCommander[ci] || enemyCache.isHeroTargetEligible[ci];
            if (hasHeroForEb && !isHeroTarget) continue;
            if (!ctx.canTarget(unit, ab, id, cand)) continue;
            const def = Core.getTargetDefenseFlags(enemyCache, ci);
            if (
                (def & (Core.TargetDefenseFlag.MAGIC_IMMUNE | Core.TargetDefenseFlag.ETHEREAL_GHOST | Core.TargetDefenseFlag.BORROWED_TIME | Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD | Core.TargetDefenseFlag.COUNTERSPELL)) !== 0 ||
                hasAeonDiskDamageNegation(cand, def)
            ) {
                continue;
            }
            const remHp = enemyCache.hp[ci] - enemyCache.estIncomingDmg[ci] - Core.getInFlightDamageOnEnt(eIdx, now);
            if (remHp <= 0) continue;

            const estMagicBurst = Core.estimateMitigatedDamage(hasReadyMagicFollowup ? Core.TACTICAL.burstWithFollowup : Core.TACTICAL.burstStandalone, "MAGICAL", enemyCache.armor[ci], enemyCache.mr[ci] - mrShift);
            const physAllies = countAlliedRightClickersOnTarget(myCache, cand);
            // VETO making enemy attack-immune when caster itself is a physical carry OR >= 2 allies (incl. caster) are right-clicking it unless burst kills!
            if ((selfIsPhysCarry || physAllies >= 2) && estMagicBurst < remHp) continue;

            const heroPrio = enemyCache.isCommander[ci] ? 0.45 : isHeroTarget ? 0.25 : 0.0;
            const s = (estMagicBurst >= remHp ? 0.98 : hasReadyMagicFollowup ? 0.9 : 0.74) + heroPrio;
            if (s > bestScore) {
                bestScore = s;
                bestTgt = cand;
                bestCi = ci;
                bestDmg = math.min(estMagicBurst, Core.TACTICAL.burstReservation);
            }
        }
        if (bestTgt !== undefined && ctx.commitWinner(spec.weight * Core.iausCompensate(math.min(1.0, bestScore) * ctx.manaAxis, 2), ab, spec, beh, UnitOrder.CAST_TARGET, 0, 0.25)) {
            ctx.target = bestTgt;
            ctx.estTargetCi = bestCi;
            ctx.estTargetDmg = bestDmg;
        }
        return true;
    }

    if (
        id === "item_ot_tw_dagon_5" ||
        id === "item_dagon_5" ||
        id === "item_dagon_4" ||
        id === "item_dagon_3" ||
        id === "item_dagon_2" ||
        id === "item_dagon"
    ) {
        return evalItemDagon(ctx, ab, spec, beh, effRange, casterBkb);
    }

    if (id === "item_ot_tw_hand_of_midas") {
        return evalItemHandOfMidas(ctx, ab, spec, beh, effRange);
    }

    if (id === "item_book_of_shadows") {
        let bestTgt: CDOTA_BaseNPC | undefined;
        let bestScore = -1;
        const allyHeroOnly = myCache.hasHeroEligible;
        for (let i = 0; i < myCache.count; i++) {
            if (allyHeroOnly && !myCache.isCommander[i] && !myCache.isHeroTargetEligible[i]) continue;
            const ally = myCache.ent[i];
            if (ally === undefined || hasBkbRageOrSatanicActive(ally) || isAllyUltingOrBkbActive(ally)) continue;
            const dx = myCache.x[i] - ux;
            const dy = myCache.y[i] - uy;
            const maxR = effRange + ctx.casterHull + myCache.hull[i];
            if (dx * dx + dy * dy > maxR * maxR) continue;
            const aIdx = myCache.entIdx[i];
            const curHp = math.max(1, ally === unit ? unit.GetHealth() : myCache.hp[i]);
            const incBurst = math.max(
                Core.getIncomingSpellAndProjBurstOnEnt(aIdx, now),
                ally === unit ? IM.preSpikeL12 : Core.getIncomingBurstOnEnt(aIdx, now),
            );
            if (incBurst < curHp * 0.90) continue;
            if (ctx.canTarget(unit, ab, id, ally)) {
                const s = myCache.isCommander[i] ? 0.98 : 0.96;
                if (s > bestScore) {
                    bestScore = s;
                    bestTgt = ally;
                    if (s >= 0.98) break;
                }
            }
        }
        if (bestTgt === undefined) {
            for (let i = 0; i < Core.localEnemyCount; i++) {
                const ci = Core.localCacheIdx[i];
                const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
                if (Core.localDistSq[i] > maxR * maxR || enemyCache.hpPct[ci] < 0.25) continue;
                const cand = enemyCache.ent[ci];
                const eIdx = enemyCache.entIdx[ci];
                if (cand === undefined || !isEnemyUltingRightClickCarry(cand)) continue;
                if (isAntiGriefBanishOrSleepTarget(id, cand, eIdx, ci, ctx.myTeam, myCache, enemyCache)) continue;
                const def = Core.getTargetDefenseFlags(enemyCache, ci);
                if (
                    (def & (Core.TargetDefenseFlag.MAGIC_IMMUNE | Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD | Core.TargetDefenseFlag.COUNTERSPELL)) !== 0 ||
                    hasAeonDiskDamageNegation(cand, def)
                ) {
                    continue;
                }
                if (countAlliedRightClickersOnTarget(myCache, cand) >= 2 && enemyCache.hpPct[ci] < 0.45) continue;
                if (ctx.canTarget(unit, ab, id, cand)) {
                    bestScore = 0.88;
                    bestTgt = cand;
                    break;
                }
            }
        }
        if (bestTgt !== undefined && ctx.commitWinner(spec.weight * bestScore, ab, spec, beh, UnitOrder.CAST_TARGET, 0, 0)) {
            ctx.target = bestTgt;
        }
        return true;
    }

    if (
        id === "item_disperser" ||
        id === "item_ot_tw_disperser" ||
        id === "item_ot_tw_solar_crest" ||
        id === "item_medallion_of_courage" ||
        id === "item_caduceus"
    ) {
        if (id === "item_medallion_of_courage" && ctx.casterHpPct < 0.55 && ctx.nearestDistSq <= 480 * 480) {
            return true;
        }

        let bestTgt: CDOTA_BaseNPC | undefined;
        let bestScore = -1;
        let bestIsAeonPurge = false;

        const allyHeroOnly = myCache.hasHeroEligible;
        for (let i = 0; i < myCache.count; i++) {
            if (allyHeroOnly && !myCache.isCommander[i] && !myCache.isHeroTargetEligible[i]) continue;
            const ally = myCache.ent[i];
            if (ally === undefined) continue;
            if (id === "item_medallion_of_courage" && ally === unit) continue;
            const dx = myCache.x[i] - ux;
            const dy = myCache.y[i] - uy;
            const maxR = effRange + ctx.casterHull + myCache.hull[i];
            if (dx * dx + dy * dy > maxR * maxR || !ctx.canTarget(unit, ab, id, ally)) continue;

            let s = -1;
            if (id === "item_disperser" || id === "item_ot_tw_disperser") {
                if (
                    myCache.isRooted[i] ||
                    myCache.isSilenced[i] ||
                    Core.hasHighValueWeakDispellableDebuff(ally) ||
                    (myCache.isSlowed[i] && myCache.hpPct[i] < 0.65)
                ) {
                    s = myCache.isCommander[i] ? 0.96 : myCache.isHeroTargetEligible[i] ? 0.93 : 0.72;
                }
            } else if (id === "item_ot_tw_solar_crest" || id === "item_medallion_of_courage") {
                if (!ally.HasModifier("modifier_ot_tw_solar_crest_ally") && (!allyHeroOnly || myCache.isCommander[i] || myCache.isHeroTargetEligible[i])) {
                    if (myCache.hpPct[i] <= 0.76) {
                        s = 0.82 + (0.76 - myCache.hpPct[i]) * 0.25 + (myCache.isCommander[i] ? 0.08 : 0.0);
                    } else if (id === "item_ot_tw_solar_crest") {
                        const eLim = myCache.isRanged[i] ? 820.0 : 480.0;
                        if (Core.getAllInEggDistSq(ctx.myTeam, myCache.x[i], myCache.y[i]) <= eLim * eLim) {
                            s = myCache.isCommander[i] ? 0.92 : 0.88;
                        }
                    }
                }
            } else if (id === "item_caduceus") {
                if (
                    myCache.hpPct[i] <= 0.48 &&
                    myCache.isMoving[i] &&
                    isFleeingPushSafe(ally, myCache.x[i], myCache.y[i], myCache.z[i], enemyCache)
                ) {
                    s = myCache.isCommander[i] ? 0.90 : 0.84;
                }
            }
            if (s > bestScore) {
                bestScore = s;
                bestTgt = ally;
            }
        }

        if (id !== "item_caduceus") {
            for (let i = 0; i < Core.localEnemyCount; i++) {
                const ci = Core.localCacheIdx[i];
                const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
                if (Core.localDistSq[i] > maxR * maxR) continue;
                const cand = enemyCache.ent[ci];
                const eIdx = enemyCache.entIdx[ci];
                if (isStationaryConstructOrProp(cand, eIdx)) continue;
                if (!ctx.canTarget(unit, ab, id, cand)) continue;
                const def = Core.getTargetDefenseFlags(enemyCache, ci);
                if ((def & (Core.TargetDefenseFlag.MAGIC_IMMUNE | Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD | Core.TargetDefenseFlag.COUNTERSPELL)) !== 0) {
                    continue;
                }

                let s = -1;
                let isAeon = false;
                if (id === "item_ot_tw_disperser" || id === "item_disperser") {
                    isAeon = (def & Core.TargetDefenseFlag.AEON_DISK) !== 0 && hasPurgableAeonDiskBuff(cand);
                    if (isAeon) {
                        s = 1.0;
                    } else if (id === "item_ot_tw_disperser" && cand.IsSummoned() && !isHeroTargetEligible(cand, eIdx)) {
                        s = 0.97;
                    } else if (id === "item_ot_tw_disperser" ? !cand.HasModifier("modifier_ot_tw_disperser_purge") : true) {
                        s = hasEnemyPurgableBuff(cand, def) ? 0.92 : isHeroTargetEligible(cand, eIdx) ? 0.78 : -1;
                    }
                } else if (id === "item_ot_tw_solar_crest" || id === "item_medallion_of_courage") {
                    if (!cand.HasModifier("modifier_ot_tw_solar_crest_enemy")) {
                        s = enemyCache.isMarked[ci] || hasUnitFlag(eIdx, UnitFlag.IS_ENEMY_LEADER) ? 0.86 : 0.72;
                    }
                }
                if ((isAeon && !bestIsAeonPurge) || ((!bestIsAeonPurge || isAeon) && s > bestScore)) {
                    bestScore = s;
                    bestTgt = cand;
                    bestIsAeonPurge = isAeon;
                }
            }
        }

        const dispUtil =
            spec.weight * Core.iausCompensate(math.min(1.0, bestScore) * ctx.manaAxis, 2) +
            (bestIsAeonPurge ? 1.15 : 0.0);
        if (bestTgt !== undefined && bestScore > 0 && ctx.commitWinner(dispUtil, ab, spec, beh, UnitOrder.CAST_TARGET, 0, 0)) {
            ctx.target = bestTgt;
        }
        return true;
    }

    if (id === "item_heavens_halberd" || id === "item_skypiercer") {
        return evalItemHalberdOrSkypiercer(ctx, ab, spec, beh, effRange);
    }

    if (id === "item_pyrrhic_cloak") {
        if (ctx.casterHpPct > 0.85 || (Core.getIncomingSpellAndProjBurstOnEnt(uKey, now) <= 0 && ctx.nearestDistSq > 480 * 480)) return true;
        let bestTgt: CDOTA_BaseNPC | undefined;
        let bestHp = 0;
        for (let i = 0; i < Core.localEnemyCount; i++) {
            const ci = Core.localCacheIdx[i];
            const maxR = effRange + ctx.casterHull + enemyCache.hull[ci];
            if (Core.localDistSq[i] > maxR * maxR) continue;
            const cand = enemyCache.ent[ci];
            if (isStationaryConstructOrProp(cand, enemyCache.entIdx[ci])) continue;
            if (!ctx.canTarget(unit, ab, id, cand)) continue;
            const def = Core.getTargetDefenseFlags(enemyCache, ci);
            if (
                (def & (Core.TargetDefenseFlag.MAGIC_IMMUNE | Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD | Core.TargetDefenseFlag.BORROWED_TIME | Core.TargetDefenseFlag.COUNTERSPELL)) !== 0 ||
                hasAeonDiskDamageNegation(cand, def)
            ) {
                continue;
            }
            if (enemyCache.hp[ci] > bestHp) {
                bestHp = enemyCache.hp[ci];
                bestTgt = cand;
            }
        }
        if (bestTgt !== undefined && ctx.commitWinner(spec.weight * 0.88, ab, spec, beh, UnitOrder.CAST_TARGET, 0, 0)) {
            ctx.target = bestTgt;
        }
        return true;
    }

    return false;
}

export function hasReadyLinkenPopperInCands(ctx: TacticalEvalContext): boolean {
    for (let c = 0; c < ctx.candCount; c++) {
        const sp = ctx.candSpec[c];
        const ab = ctx.candAb[c];
        if (sp === undefined || ab === undefined || HIGH_IMPACT_LINKEN_PAYOFFS[sp.id] === true) continue;
        if ((ctx.candBeh[c] & AbilityBehavior.UNIT_TARGET) === 0) continue;
        if (CHEAP_LINKEN_POP_PRIORITY[sp.id] !== undefined) return true;
        if (!sp.isItem && sp.targetTeam === "ENEMY") {
            const cd = ab.GetCooldown(math.max(0, ab.GetLevel() - 1));
            if (cd > 0 && cd <= 14.0) return true;
        }
    }
    return false;
}

/**
 * `CanBreakLinken` 2-Step Sequencer:
 *   - Pops `Sphere` with the lowest-value single-target Linken-breaker before high-impact disables/ults.
 *   - Strictly vetoes reflectable disables/banishes/stuns on `MIRROR_SHIELD` / `LOTUS` (`EB006` / `EB011`) unless caster is BKB-immune!
 */
export function tryInterceptWithLinkenBreaker(ctx: TacticalEvalContext, castBonus: number): void {
    const unit = ctx.curUnit!;
    const enemyCache = ctx.enemyCache;
    const casterMagicImmune = hasBkbOrSpellImmunity(unit);

    let linkenTarget: CDOTA_BaseNPC | undefined;
    let linkenCi = -1;
    let linkenDef = 0;
    let payoffWeight = 0;

    if (
        ctx.ab !== undefined &&
        ctx.spec !== undefined &&
        ctx.order === UnitOrder.CAST_TARGET &&
        ctx.target !== undefined &&
        ctx.target.GetTeamNumber() !== ctx.myTeam
    ) {
        const tIdx = ctx.target.entindex() as number;
        const ci = tIdx >= 0 && tIdx <= Core.MAX_ENTITY_TRAIT_SLOTS ? enemyCache.idxByEnt[tIdx] : -1;
        if (ci >= 0) {
            const def = Core.getTargetDefenseFlags(enemyCache, ci);
            if ((def & Core.TargetDefenseFlag.LINKENS) !== 0 && (def & Core.TargetDefenseFlag.COUNTERSPELL) === 0) {
                if (HIGH_IMPACT_LINKEN_PAYOFFS[ctx.spec.id] === true || ctx.spec.tier <= AiCastTier.DISABLE_INTERRUPT) {
                    linkenTarget = ctx.target;
                    linkenCi = ci;
                    linkenDef = def;
                    payoffWeight = ctx.spec.weight;
                }
            }
        }
    }

    if (linkenTarget === undefined) {
        for (let c = 0; c < ctx.candCount; c++) {
            const sp = ctx.candSpec[c]!;
            if (HIGH_IMPACT_LINKEN_PAYOFFS[sp.id] !== true) continue;
            const ab = ctx.candAb[c]!;
            const rawR = ab.GetCastRange(Core.ZERO_VEC, undefined);
            const effR = (rawR > 0 ? math.min(2500, math.max(150, rawR)) : 600) + castBonus;
            for (let i = 0; i < Core.localEnemyCount; i++) {
                const ci = Core.localCacheIdx[i];
                const maxR = effR + ctx.casterHull + enemyCache.hull[ci];
                if (Core.localDistSq[i] > maxR * maxR) continue;
                const def = Core.getTargetDefenseFlags(enemyCache, ci);
                if ((def & Core.TargetDefenseFlag.LINKENS) === 0 || (def & Core.TargetDefenseFlag.COUNTERSPELL) !== 0) continue;
                const reflects = (def & (Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD)) !== 0;
                if (reflects && !casterMagicImmune) continue;
                if (!sp.piercesBkb && (def & Core.TargetDefenseFlag.MAGIC_IMMUNE) !== 0) continue;
                const cand = enemyCache.ent[ci];
                if (cand !== undefined && ctx.canTarget(unit, ab, sp.id, cand)) {
                    linkenTarget = cand;
                    linkenCi = ci;
                    linkenDef = def;
                    payoffWeight = sp.weight;
                    break;
                }
            }
            if (linkenTarget !== undefined) break;
        }
    }

    if (linkenTarget === undefined || linkenCi < 0) return;

    const targetReflects = (linkenDef & (Core.TargetDefenseFlag.LOTUS | Core.TargetDefenseFlag.MIRROR_SHIELD)) !== 0;

    let bestBreakerAb: CDOTABaseAbility | undefined;
    let bestBreakerSpec: AiCastSpec | undefined;
    let bestBreakerBeh = 0;
    let bestBreakerRank = 999;

    const dSqToTgt =
        (enemyCache.x[linkenCi] - ctx.ux) * (enemyCache.x[linkenCi] - ctx.ux) +
        (enemyCache.y[linkenCi] - ctx.uy) * (enemyCache.y[linkenCi] - ctx.uy);

    for (let c = 0; c < ctx.candCount; c++) {
        const sp = ctx.candSpec[c]!;
        const ab = ctx.candAb[c]!;
        const beh = ctx.candBeh[c];
        if (HIGH_IMPACT_LINKEN_PAYOFFS[sp.id] === true) continue;
        if ((beh & AbilityBehavior.UNIT_TARGET) === 0) continue;

        // VETO firing `Eul's`/`Halberd`/`Atos`/`Orchid`/stuns into `Mirror Shield`/`Lotus` (`EB006`/`EB011`) when not BKB-immune!
        if (targetReflects && !casterMagicImmune) {
            if (REFLECT_SAFE_LINKEN_POPPERS[sp.id] !== true) continue;
        } else if (targetReflects && casterMagicImmune) {
            if (sp.piercesBkb === true) continue;
        }

        let rank = CHEAP_LINKEN_POP_PRIORITY[sp.id] ?? -1;
        if (rank < 0 && !sp.isItem && sp.targetTeam === "ENEMY" && sp.weight < payoffWeight - 0.1) {
            if (!targetReflects || (casterMagicImmune && !sp.piercesBkb)) {
                const cd = ab.GetCooldown(math.max(0, ab.GetLevel() - 1));
                if (cd > 0 && cd <= 14.0) rank = 20 + math.floor(cd);
            }
        }
        if (rank < 0 || rank >= bestBreakerRank) continue;

        const rawR = ab.GetCastRange(Core.ZERO_VEC, undefined);
        const effR = (rawR > 0 ? math.min(2500, math.max(150, rawR)) : 600) + castBonus + ctx.casterHull + enemyCache.hull[linkenCi];
        if (dSqToTgt > effR * effR) continue;
        if (!ctx.canTarget(unit, ab, sp.id, linkenTarget)) continue;

        bestBreakerRank = rank;
        bestBreakerAb = ab;
        bestBreakerSpec = sp;
        bestBreakerBeh = beh;
    }

    if (bestBreakerAb === undefined || bestBreakerSpec === undefined) return;

    const cp = bestBreakerSpec.isItem ? 0.0 : math.max(0, bestBreakerAb.GetCastPoint());
    const boostUtil = math.max(ctx.utility + 0.05, payoffWeight + 0.02);
    if (ctx.commitWinner(boostUtil, bestBreakerAb, bestBreakerSpec, bestBreakerBeh, UnitOrder.CAST_TARGET, cp, cp)) {
        ctx.target = linkenTarget;
    }
}
