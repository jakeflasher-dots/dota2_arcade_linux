import { HealCredit } from "../shared/health_credit";
/**
 * `@both` Hardened Unified Elite & Boss Edict Modifiers — Part A (`E01-E09` + `@both` `ep()` + Shatter Props + Server VM bridges).
 *
 * ZERO top-level imports of server-only modules (`combat_event_hub`, `combat_damage_hub`, `catalog`,
 * `encounters_generated`, `iaus_core`); all server runtime bridges are lazy-required strictly under
 * `IsServer()`. Zero `try/finally`, zero `CDOTA_BaseNPC` monkey-patches, zero raw `UTIL_Remove`.
 */

import { UnitAmountModifier } from "../shared/amount_modifier";
import { BaseModifier, registerModifier } from "../lib/dota_ts_adapter";
import * as Soa from "../core/unit_state_soa";
import { UnitFlag, UnitFlag2, UnitStateSoA } from "../core/unit_state_soa";
import { EDICT_PARAMS_GEN } from "../data/edict_params_generated";
import { UNIT_COMBAT } from "../shared/client_modifier_tuning_generated";
import { OtHiddenModifier, destroyAndClearParticle, lazyConst } from "./ot_client_modifiers";

import { createCrystalWarning, createLinearCorridorPfx } from "../shared/ground_telegraph";
import { hasIceBlastHealBlock } from "../shared/ice_blast";
import { setPfxControlEntHitloc } from "./particle_bindings";
export { createLinearCorridorPfx, setPfxControlEntHitloc };

const MOD_FILE = "modifiers/ot_encounter_edicts_a.lua";

export type EdictParamsRecord = Readonly<Record<string, number | undefined>>;

interface OtLuaPendingDmgBridge {
    __otLuaDmgFlagDepth?: number;
    __otLuaDmgFlags?: number;
    __otLuaDmgEchoPure?: boolean;
    __otLuaDmgWOverride?: number;
    __otLuaDmgAttackerIdx?: number;
    __otLuaDmgVictimIdx?: number;
    __otLuaDmgSynthKey?: string;
    __otLuaDmgItemIdx?: number;
    __otAwaitingItemFilter?: boolean;
}

export interface EdictEventHubBridge {
    getEventHost(): CDOTA_BaseNPC | undefined;
    subscribeTarget: <M extends CDOTA_Buff>(
        unit: CDOTA_BaseNPC | undefined,
        evName: "ON_ATTACK_LANDED" | "ON_TAKEDAMAGE" | "ON_DEATH" | "ON_ABILITY_FULLY_CAST",
        mod: M,
        fn: (this: M, params: any) => void,
        allowLowDamage?: boolean,
    ) => void;
    subscribeSource: <M extends CDOTA_Buff>(
        unit: CDOTA_BaseNPC | undefined,
        evName: "ON_ATTACK_LANDED" | "ON_TAKEDAMAGE" | "ON_DEATH" | "ON_ABILITY_FULLY_CAST",
        mod: M,
        fn: (this: M, params: any) => void,
        allowPrep?: boolean,
        allowLowDamage?: boolean,
    ) => void;
    subscribeCastEcho: <M extends CDOTA_Buff>(
        unit: CDOTA_BaseNPC | undefined,
        mod: M,
        fn: (this: M, caster: CDOTA_BaseNPC, ability: CDOTABaseAbility, target: CDOTA_BaseNPC | undefined) => void,
        matchEnemyTeam?: boolean,
    ) => void;
    subscribeAnyDeath: <M extends CDOTA_Buff>(
        unit: CDOTA_BaseNPC | undefined,
        mod: M,
        fn: (this: M, deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined) => void,
    ) => void;
    unsubscribeMod: (unit: CDOTA_BaseNPC | undefined, mod: CDOTA_Buff | undefined) => void;
    canSpawnFX: () => boolean;
    scheduleTransientFXDestroy: (p: ParticleID | undefined, ttlSeconds: number) => void;
    emitCombatSound: (soundName: string, emitter: CDOTA_BaseNPC | undefined) => boolean;
    isUnitInActiveCombat: (unit: CDOTA_BaseNPC | undefined, allowDead?: boolean) => boolean;
}

export interface EdictGameModeHost {
    readonly commanderHero?: CDOTA_BaseNPC_Hero;
    readonly combatInitialSquadHpTotal?: number;
    readonly round?: number;
    spawningManagedExtraDepth?: number;
    readonly damageHub: {
        RegisterUnit(opts: {
            unit: CDOTA_BaseNPC;
            team: DotaTeam;
            statKey: string;
            grantAttackMana: boolean;
        }): void;
    };
}

export interface EdictRuntimeState {
    packBullchargerCount: Record<number, number | undefined>;
    packActiveBullchargerByPack: Record<number, number | undefined>;
    packNextBullchargeAt: Record<number, number | undefined>;
    packGroundThinkerCount: Record<number, number | undefined>;
    packUnitEdictCounts: Record<number, Record<string, number | undefined> | undefined>;
    bloodLedgerCarriers: Record<number, CDOTA_BaseNPC | undefined>;
    bloodDebtVictims: Record<number, CDOTA_BaseNPC | undefined>;
    arcaneDampenByEntIdx: Record<number, modifier_ot_arcane_dampen | undefined>;
    activeFieldHoldersByKey: Record<string, number[] | undefined>;
    shatterProps: CDOTA_BaseNPC[];
    shatterPropsByKind: Record<string, CDOTA_BaseNPC[] | undefined>;
    prismClones: CDOTA_BaseNPC[];
    voidCores: CDOTA_BaseNPC[];
    voidTroopDeathCounter: number;
    trackedThinkers: CDOTA_BaseNPC[];
    nextBloodChaliceAt: number;
    lastGlobalCarapaceFxAt: number;
    lastGlobalVampFxAt: number;
}

export interface ShatterPropSpawnOpts {
    readonly propUnitName: string;
    readonly kindKey: string;
    readonly pos: Vector;
    readonly carrier: CDOTA_BaseNPC;
    readonly pips: number;
    readonly maxConcurrent: number;
    readonly durationSec?: number;
    readonly despawnWithCarrier?: boolean;
    readonly ringRadius?: number;
    readonly ringR?: number;
    readonly ringG?: number;
    readonly ringB?: number;
    readonly tintR?: number;
    readonly tintG?: number;
    readonly tintB?: number;
    readonly ambientPfx?: string;
    readonly touchRadius?: number;
    readonly touchClaimSec?: number;
    readonly skipDefaultRing?: boolean;
    readonly onBreak?: (prop: CDOTA_BaseNPC, killer?: CDOTA_BaseNPC) => void;
    readonly onExpire?: (prop: CDOTA_BaseNPC) => void;
}

const EDA = {
    hub: undefined as EdictEventHubBridge | undefined,
    hasNoDrawLease: undefined as ((ent: CBaseEntity | undefined, reason: string) => boolean) | undefined,
    dresser: undefined as
        | {
              dressSpawnedIllusionOrClone?: (clone: CDOTA_BaseNPC, parent: CDOTA_BaseNPC) => void;
              applyTintedHeroAndAttachments?: (hero: CDOTA_BaseNPC, r: number, g: number, b: number) => void;
          }
        | undefined,
    runtimeHostMod: undefined as
        | {
              getRuntimeHost?: () => {
                  getCommander(): CDOTA_BaseNPC_Hero | undefined;
                  isCombatActive(): boolean;
                  getArenaCenter(): Vector;
              } | undefined;
          }
        | undefined,
    iausCore: undefined as
        | {
              registerCustomTelegraphHazard?: (
                  sourceEnt: CDOTA_BaseNPC,
                  team: DotaTeam,
                  kind: number,
                  cx: number,
                  cy: number,
                  radius: number,
                  outerRange: number,
                  impactAt: number,
                  estDamage: number,
                  appliesDisable: boolean,
                  piercesBkb: boolean,
              ) => void;
          }
        | undefined,
    dmgScratch: {
        victim: undefined as unknown as CDOTA_BaseNPC,
        attacker: undefined as unknown as CDOTA_BaseNPC,
        ability: undefined as CDOTABaseAbility | undefined,
        damage: 0,
        damage_type: DamageTypes.PURE,
        damage_flags: DamageFlag.NONE,
    } as ApplyDamageOptions,
    nonCombatBgMask:
        UnitFlag.BANISHED |
        UnitFlag.DEFEATED,
    poisonModsFallback: [
        "modifier_venomancer_poison_sting_debuff",
        "modifier_venomancer_poison_sting",
        "modifier_venomancer_venomous_gale",
        "modifier_venomancer_poison_nova",
        "modifier_viper_poison_attack_slow",
        "modifier_viper_corrosive_skin_slow",
        "modifier_viper_viper_strike_slow",
        "modifier_ot_tw_shivas_aura",
        "modifier_ot_tw_shivas_blast_slow",
        "modifier_item_skadi_slow",
        "modifier_ot_tw_skadi_spell_frost",
        "modifier_ot_skadi_ice_blast",
        "modifier_ice_blast",
        "modifier_ancient_apparition_ice_blast",
        "modifier_ot_oh_aa_frostbite_curse",
        "modifier_ot_tw_spirit_vessel_damage",
        "modifier_spirit_vessel_damage",
    ] as readonly string[],
    frostModsFallback: [
        "modifier_item_skadi_slow",
        "modifier_ot_tw_skadi_spell_frost",
        "modifier_ot_skadi_ice_blast",
        "modifier_ot_tw_shivas_aura",
        "modifier_ot_tw_shivas_blast_slow",
        "modifier_crystal_maiden_frostbite",
        "modifier_crystal_maiden_crystal_nova",
        "modifier_crystal_maiden_freezing_field_slow",
        "modifier_lich_frostnova_slow",
        "modifier_lich_sinister_gaze",
        "modifier_ancient_apparition_cold_feet",
        "modifier_ancient_apparition_ice_vortex",
        "modifier_ancient_apparition_chilling_touch_slow",
        "modifier_ancient_apparition_ice_blast",
        "modifier_ot_oh_aa_frostbite_curse",
        "modifier_drow_ranger_frost_arrows_slow",
        "modifier_jakiro_dual_breath_slow",
        "modifier_jakiro_ice_path_stun",
        "modifier_tusk_frozen_sigil_aura",
        "modifier_ot_cryo_chill",
        "modifier_ot_cryo_frozen",
        "modifier_ot_glacial_skate",
        "modifier_ot_mutator_o28_rime",
        "modifier_ot_mutator_o28_freeze",
    ] as readonly string[],
    shatterPropFuncs: lazyConst<ModifierFunction[]>(() => [
        ModifierFunction.MIN_HEALTH,
        ModifierFunction.DISABLE_HEALING,
    ]),
    shatterPropStates: lazyConst<Partial<Record<ModifierState, boolean>>>(() => ({
        [ModifierState.ROOTED]: true,
        [ModifierState.NO_UNIT_COLLISION]: true,
        [ModifierState.DISARMED]: true,
        [ModifierState.NOT_ON_MINIMAP]: true,
    })),
    armorFuncs: lazyConst<ModifierFunction[]>(() => [ModifierFunction.PHYSICAL_ARMOR_BONUS]),
    incomingDmgFuncs: lazyConst<ModifierFunction[]>(() => [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE]),
    msPctFuncs: lazyConst<ModifierFunction[]>(() => [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE]),
    armorEventFuncs: lazyConst<ModifierFunction[]>(() => [
        ModifierFunction.ON_MODIFIER_ADDED,
        ModifierFunction.ON_MODIFIER_REMOVED,
        ModifierFunction.ON_MODIFIER_REFRESHED,
    ]),
    plateFuncs: lazyConst<ModifierFunction[]>(() => [
        ModifierFunction.PHYSICAL_ARMOR_BONUS,
        ModifierFunction.ON_ABILITY_EXECUTED,
    ]),
    enrageFuncs: lazyConst<ModifierFunction[]>(() => [ModifierFunction.ON_ATTACK_FAIL]),
    phaseAegisFuncs: lazyConst<ModifierFunction[]>(() => [
        ModifierFunction.INCOMING_DAMAGE_CONSTANT,
    ]),
    phaseAegisStatesActive: lazyConst<Partial<Record<ModifierState, boolean>>>(() => ({
        [ModifierState.NO_UNIT_COLLISION]: true,
        [ModifierState.UNSLOWABLE]: true,
    })),
    phaseBurnoutStates: lazyConst<Partial<Record<ModifierState, boolean>>>(() => ({
        [ModifierState.ROOTED]: true,
    })),
    emptyStates: {} as Partial<Record<ModifierState, boolean>>,
    searchCos: [1.0, 0.866, 0.866, 0.5, 0.5, 0.0, 0.0, -0.5, -0.5, -0.866, -0.866, -1.0] as readonly number[],
    searchSin: [0.0, 0.5, -0.5, 0.866, -0.866, 1.0, -1.0, 0.866, -0.866, 0.5, -0.5, 0.0] as readonly number[],
    searchDistScales: [1.0, 0.8, 0.6, 0.4] as readonly number[],
};

export function normalizeEdictId(raw: string): string {
    if (raw === "VOLATILE_SWARM") return "VOID_RUPTURE";
    if (raw === "ASTRAL_MIRROR") return "ASTRAL_PRISM";
    return raw;
}

/** `@both` Client + Server `.jsonl` parameter reader (`0` server imports). */
export function ep(id: string, key: string): number {
    const value = EDICT_PARAMS_GEN[id]?.[key];
    if (value === undefined) throw new Error("Missing edict parameter " + id + "." + key);
    return value;
}

/** Refreshing an encounter shield preserves a stronger unspent balance. */
export abstract class EncounterBarrier extends UnitAmountModifier {
    public grantCapacity(amount: number): void {
        if (amount > this.amount) this.setAmount(amount, amount);
    }
}

/** Each bond, clone wave or gravity pull owns its cache. A new unit can
 * reuse an entity index without inheriting the old target's damage. */
export function pulseDamage(
    amounts: LuaMap<CDOTA_BaseNPC, number>, target: CDOTA_BaseNPC, baseDps: number, hpPctDps: number, seconds: number,
): number {
    const stored = amounts.get(target);
    if (stored !== undefined) return stored;
    const hpDps = hpPctDps > 0 ? target.GetMaxHealth() * (hpPctDps * 0.01) : 0;
    const damage = (baseDps + hpDps) * seconds;
    amounts.set(target, damage);
    return damage;
}

export function getEdictRuntimeState(): EdictRuntimeState {
    const g = globalThis as unknown as { __otEncounterEdictRuntime?: EdictRuntimeState };
    let rt = g.__otEncounterEdictRuntime;
    if (rt === undefined) {
        rt = {
            packBullchargerCount: {},
            packActiveBullchargerByPack: {},
            packNextBullchargeAt: {},
            packGroundThinkerCount: {},
            packUnitEdictCounts: {},
            bloodLedgerCarriers: {},
            bloodDebtVictims: {},
            arcaneDampenByEntIdx: {},
            activeFieldHoldersByKey: {},
            shatterProps: [],
            shatterPropsByKind: {},
            prismClones: [],
            voidCores: [],
            voidTroopDeathCounter: 0,
            trackedThinkers: [],
            nextBloodChaliceAt: 0,
            lastGlobalCarapaceFxAt: -10,
            lastGlobalVampFxAt: -10,
        };
        g.__otEncounterEdictRuntime = rt;
    } else {
        rt.arcaneDampenByEntIdx ??= {};
        rt.activeFieldHoldersByKey ??= {};
        rt.shatterProps ??= [];
        rt.shatterPropsByKind ??= {};
        rt.prismClones ??= [];
        rt.voidCores ??= [];
        rt.voidTroopDeathCounter ??= 0;
        rt.trackedThinkers ??= [];
        rt.packNextBullchargeAt ??= {};
        rt.nextBloodChaliceAt ??= 0;
    }
    return rt;
}

export function srvRequire<T>(mod: string): T {
    return require(mod) as T;
}

export function getBridgedIncomingDmgFlags(rawFlags?: number): number {
    const g = globalThis as unknown as OtLuaPendingDmgBridge;
    const bridged = (g.__otLuaDmgFlagDepth ?? 0) > 0 ? (g.__otLuaDmgFlags ?? 0) : 0;
    return (rawFlags ?? 0) | bridged;
}

export function hasEntityNoDrawLease(ent: CBaseEntity | undefined, reason: string): boolean {
    if (!IsServer() || ent === undefined || ent.IsNull()) return false;
    if (EDA.hasNoDrawLease === undefined) {
        const mod = srvRequire<{
            hasNoDrawLease?: (e: CBaseEntity | undefined, r: string) => boolean;
        }>("core.nodraw_lease");
        EDA.hasNoDrawLease = mod.hasNoDrawLease;
    }
    return EDA.hasNoDrawLease !== undefined ? EDA.hasNoDrawLease(ent, reason) : false;
}

export function isVoidRuptureSuppressedByRout(): boolean {
    const g = globalThis as unknown as {
        __otSuppressVoidRuptureOnRout?: boolean;
        __otInPostObjectiveRout?: boolean;
    };
    return g.__otSuppressVoidRuptureOnRout === true || g.__otInPostObjectiveRout === true;
}

export function getServerEventHub(): EdictEventHubBridge | undefined {
    if (!IsServer()) return undefined;
    if (EDA.hub === undefined) {
        const mod = srvRequire<{ UnitEventHub?: EdictEventHubBridge }>("units.combat_event_hub");
        EDA.hub = mod.UnitEventHub;
    }
    return EDA.hub;
}

export function emitEdictSound(soundName: string, emitter: CDOTA_BaseNPC | undefined): void {
    const hub = getServerEventHub();
    if (hub !== undefined) {
        hub.emitCombatSound(soundName, emitter);
    }
}

export function canSpawnEdictFx(): boolean {
    const hub = getServerEventHub();
    return hub !== undefined ? hub.canSpawnFX() : true;
}

export function destroyEdictFxTimed(pfx: ParticleID, ttlSec: number): void {
    const hub = getServerEventHub();
    if (hub !== undefined && typeof hub.scheduleTransientFXDestroy === "function") {
        hub.scheduleTransientFXDestroy(pfx, ttlSec);
    } else {
        ParticleManager.ReleaseParticleIndex(pfx);
    }
}

export function registerEdictTelegraphHazard(
    sourceEnt: CDOTA_BaseNPC,
    team: DotaTeam,
    kind: number,
    cx: number,
    cy: number,
    radius: number,
    outerRange: number,
    impactAt: number,
    estDamage: number,
    appliesDisable: boolean,
    piercesBkb: boolean,
): void {
    if (!IsServer()) return;
    if (EDA.iausCore === undefined) {
        EDA.iausCore = srvRequire<typeof EDA.iausCore>("units.ai.iaus_core");
    }
    const regFn = EDA.iausCore?.registerCustomTelegraphHazard;
    if (regFn !== undefined) {
        regFn(sourceEnt, team, kind, cx, cy, radius, outerRange, impactAt, estDamage, appliesDisable, piercesBkb);
    }
}

export function getGameModeHost(): EdictGameModeHost | undefined {
    if (!IsServer()) return undefined;
    return (GameRules as unknown as { OutworldTavern?: EdictGameModeHost }).OutworldTavern;
}

export function resolveMainCommander(): CDOTA_BaseNPC_Hero | undefined {
    if (!IsServer()) return undefined;
    if (EDA.runtimeHostMod === undefined) {
        EDA.runtimeHostMod = srvRequire<typeof EDA.runtimeHostMod>("core.combat_runtime_host");
    }
    const hostCmd = EDA.runtimeHostMod?.getRuntimeHost?.()?.getCommander();
    if (hostCmd !== undefined && !hostCmd.IsNull()) {
        return hostCmd;
    }
    const cmd = getGameModeHost()?.commanderHero;
    if (cmd !== undefined && !cmd.IsNull()) {
        return cmd;
    }
    return undefined;
}

export function isEdictCombatActive(): boolean {
    return (_G as Record<string, unknown>).__otCombatActive === true;
}

export function isPrepEliteActiveAggroBlocked(_parent: CDOTA_BaseNPC): boolean {
    return false;
}

export function isSuppressedByDormantOrPatrol(_unit: CDOTA_BaseNPC | undefined): boolean {
    return false;
}

export function isCombatActiveEdictUnit(u: CDOTA_BaseNPC | undefined): boolean {
    if (u === undefined || u.IsNull() || !u.IsAlive() || u.IsOutOfGame()) return false;
    const eIdx = Soa.uEntIdx(u);
    if (eIdx < 0) return false;
    return (UnitStateSoA.peaceStandbyCount[eIdx] ?? 0) === 0 && !Soa.hasUnitFlag(eIdx, EDA.nonCombatBgMask);
}

export function isEdictActiveHero(u: CDOTA_BaseNPC | undefined): boolean {
    if (!isCombatActiveEdictUnit(u) || u === undefined) return false;
    if (Soa.hasEntFlag(u, UnitFlag.OMG_PROXY)) return false;
    return u.IsHero() || Soa.hasEntFlag(u, UnitFlag.IS_COMMANDER);
}

export function isEdictHeroAuraRejected(target: CDOTA_BaseNPC): boolean {
    if (!IsServer()) return false;
    return !isEdictActiveHero(target);
}

export function resolveProxyToCommander(u: CDOTA_BaseNPC): CDOTA_BaseNPC {
    if (!IsServer() || u.IsNull()) return u;
    const eIdx = Soa.uEntIdx(u);
    if (eIdx >= 0 && Soa.hasUnitFlag(eIdx, UnitFlag.OMG_PROXY)) {
        const cmd = resolveMainCommander();
        if (cmd !== undefined && !cmd.IsNull()) {
            return cmd;
        }
    }
    return u;
}

export function isRootedOrTethered(u: CDOTA_BaseNPC): boolean {
    if (u.IsNull()) return false;
    if (u.IsRooted()) return true;
    const ext = u as unknown as { IsLeashed?: () => boolean; IsTethered?: () => boolean };
    if (typeof ext.IsLeashed === "function" && ext.IsLeashed()) return true;
    if (typeof ext.IsTethered === "function" && ext.IsTethered()) return true;
    return (
        u.HasModifier("modifier_slark_pounce_leash") ||
        u.HasModifier("mod_ot_u_pounce_leash") ||
        u.HasModifier("modifier_grimstroke_soul_chain") ||
        u.HasModifier("modifier_puck_coiled") ||
        u.HasModifier("mod_ot_u_dream_coil_creature")
    );
}

export { hasIceBlastHealBlock };

export function hasPoisonOrHealCut(u: CDOTA_BaseNPC): boolean {
    const g = globalThis as unknown as { __otHasRoundPoisonCut?: (unit: CDOTA_BaseNPC) => boolean };
    if (g.__otHasRoundPoisonCut !== undefined) {
        return g.__otHasRoundPoisonCut(u);
    }
    for (let i = 0; i < EDA.poisonModsFallback.length; i++) {
        if (u.HasModifier(EDA.poisonModsFallback[i])) return true;
    }
    return false;
}

export function isUnitFrostChilled(u: CDOTA_BaseNPC): boolean {
    if (u.IsNull()) return false;
    if (u.IsFrozen()) return true;
    const g = globalThis as unknown as { __otHasRoundFrostChill?: (unit: CDOTA_BaseNPC) => boolean };
    if (g.__otHasRoundFrostChill !== undefined) {
        return g.__otHasRoundFrostChill(u);
    }
    for (let i = 0; i < EDA.frostModsFallback.length; i++) {
        if (u.HasModifier(EDA.frostModsFallback[i])) return true;
    }
    return false;
}

export function creditEdictHealCutBlocked(victim: CDOTA_BaseNPC, blockedAmt: number): void {
    if (blockedAmt <= 0) return;
    const g = globalThis as unknown as {
        __otCreditHealCutBlocked?: (victim: CDOTA_BaseNPC, blockedAmt: number) => void;
    };
    if (g.__otCreditHealCutBlocked !== undefined) {
        g.__otCreditHealCutBlocked(victim, blockedAmt);
    }
}

/** Synchronously destroys every modifier on `ent` so thinker ground VFX vanish before deferred `safeRemoveEntity`. */
export function destroyAllEntityModifiersSync(ent: CDOTA_BaseNPC | undefined): void {
    if (!IsServer() || ent === undefined || ent.IsNull() || typeof ent.FindAllModifiers !== "function") return;
    const mods = ent.FindAllModifiers();
    for (let i = 0; i < mods.length; i++) {
        const m = mods[i];
        if (m !== undefined && !m.IsNull()) {
            m.Destroy();
        }
    }
}

export function snapEdictBattlegroundOrigin(x: number): [number, number] {
    return [x > 5440 ? 10880 : 0, 0];
}

export function isInsideActiveArenaBounds(x: number, y: number, margin = 120): boolean {
    const [bgX, bgY] = snapEdictBattlegroundOrigin(x);
    const adx = math.abs(x - bgX);
    const ady = math.abs(y - bgY);
    if (bgX > 5000) {
        const half = 4608 - margin;
        const diag = 6516 - margin * 1.4142;
        return adx <= half && ady <= half && adx + ady <= diag;
    }
    const maxDx = 1700 - margin;
    const maxDy = 740 - margin;
    return adx <= maxDx && ady <= maxDy;
}

export function findWalkableArenaPos(
    origin: Vector,
    dirX: number,
    dirY: number,
    desiredDist: number,
    refUnit: CDOTA_BaseNPC,
    margin = 140,
): Vector {
    let dx = dirX;
    let dy = dirY;
    const len = math.sqrt(dx * dx + dy * dy);
    if (len > 1e-3) {
        dx /= len;
        dy /= len;
    } else {
        dx = 1;
        dy = 0;
    }
    for (let si = 0; si < EDA.searchDistScales.length; si++) {
        const dist = math.max(80, math.floor(desiredDist * EDA.searchDistScales[si]));
        for (let ai = 0; ai < EDA.searchCos.length; ai++) {
            const c = EDA.searchCos[ai];
            const s = EDA.searchSin[ai];
            const vx = dx * c - dy * s;
            const vy = dy * c + dx * s;
            const nx = origin.x + vx * dist;
            const ny = origin.y + vy * dist;
            if (!isInsideActiveArenaBounds(nx, ny, margin)) continue;
            const gz = GetGroundHeight !== undefined ? GetGroundHeight(Vector(nx, ny, origin.z + 256), refUnit) : origin.z;
            if (math.abs(gz - origin.z) >= 96) continue;
            const cand = Vector(nx, ny, gz);
            if (
                GridNav === undefined ||
                (GridNav.IsTraversable(cand) && !GridNav.IsBlocked(cand) && GridNav.CanFindPath(origin, cand))
            ) {
                return cand;
            }
        }
    }
    return origin;
}

export function pruneNpcList(list: CDOTA_BaseNPC[], reqAlive = false): void {
    let w = 0;
    for (let i = 0; i < list.length; i++) {
        const u = list[i];
        if (u !== undefined && !u.IsNull() && (!reqAlive || u.IsAlive())) {
            list[w] = u;
            w += 1;
        }
    }
    list.length = w;
}

export function trackThinkerNpc(ent: CDOTA_BaseNPC | undefined): void {
    if (!IsServer() || ent === undefined || ent.IsNull()) return;
    const rt = getEdictRuntimeState();
    pruneNpcList(rt.trackedThinkers, false);
    rt.trackedThinkers.push(ent);
}

export function getFieldClaimantPriority(ent: CDOTA_BaseNPC): number {
    if (Soa.isTrueLeaderOrBoss(ent)) return 3;
    if (Soa.hasEntFlag(ent, UnitFlag.IS_CAPTAIN | UnitFlag.IS_HERO_CREEP)) {
        return 2;
    }
    return 1;
}

export function tryClaimArenaFieldSlot(
    fieldKey: string,
    carrierIdx: number,
    maxConcurrent: number,
    reqModName?: string,
): boolean {
    if (!IsServer() || carrierIdx < 0) return false;
    const rt = getEdictRuntimeState();
    let holders = rt.activeFieldHoldersByKey[fieldKey];
    if (holders === undefined) {
        holders = [];
        rt.activeFieldHoldersByKey[fieldKey] = holders;
    }
    let w = 0;
    let alreadyOwned = false;
    for (let i = 0; i < holders.length; i++) {
        const hIdx = holders[i];
        const ent = EntIndexToHScript(hIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
        if (
            ent !== undefined &&
            !ent.IsNull() &&
            ent.IsAlive() &&
            (reqModName === undefined || ent.HasModifier(reqModName))
        ) {
            holders[w] = hIdx;
            w += 1;
            if (hIdx === carrierIdx) alreadyOwned = true;
        }
    }
    holders.length = w;
    if (alreadyOwned) return true;
    const cap = math.max(1, math.floor(maxConcurrent));
    if (holders.length >= cap) {
        const claimantEnt = EntIndexToHScript(carrierIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
        if (claimantEnt === undefined || claimantEnt.IsNull() || !claimantEnt.IsAlive()) return false;
        const claimantPrio = getFieldClaimantPriority(claimantEnt);
        let lowestIdx = -1;
        let lowestPrio = claimantPrio;
        for (let i = 0; i < holders.length; i++) {
            const hEnt = EntIndexToHScript(holders[i] as EntityIndex) as CDOTA_BaseNPC | undefined;
            const hPrio = hEnt !== undefined && !hEnt.IsNull() ? getFieldClaimantPriority(hEnt) : 0;
            if (hPrio < lowestPrio) {
                lowestPrio = hPrio;
                lowestIdx = i;
            }
        }
        if (lowestIdx >= 0) {
            holders[lowestIdx] = carrierIdx;
            return true;
        }
        return false;
    }
    holders.push(carrierIdx);
    return true;
}

export function releaseArenaFieldSlot(fieldKey: string, carrierIdx: number): void {
    if (!IsServer() || carrierIdx < 0) return;
    const rt = getEdictRuntimeState();
    const holders = rt.activeFieldHoldersByKey[fieldKey];
    if (holders === undefined) return;
    let w = 0;
    for (let i = 0; i < holders.length; i++) {
        if (holders[i] !== carrierIdx) {
            holders[w] = holders[i];
            w += 1;
        }
    }
    holders.length = w;
}

export function dressAndRegisterPrismClone(clone: CDOTA_BaseNPC, parent: CDOTA_BaseNPC): void {
    if (!IsServer() || clone.IsNull() || parent.IsNull()) return;
    if (EDA.dresser === undefined) {
        EDA.dresser = srvRequire<typeof EDA.dresser>("units.unit_dresser");
    }
    const dressFn = EDA.dresser?.dressSpawnedIllusionOrClone;
    if (dressFn !== undefined) {
        dressFn(clone, parent);
    }
    const tintFn = EDA.dresser?.applyTintedHeroAndAttachments;
    if (tintFn !== undefined) {
        tintFn(clone, 145, 195, 255);
    } else {
        clone.SetRenderColor(145, 195, 255);
    }
    clone.SetIdleAcquire(true);
    clone.SetAcquisitionRange(9999);
}

export function applyEdictDamageWithFlags(
    attacker: CDOTA_BaseNPC,
    victim: CDOTA_BaseNPC,
    damage: number,
    dmgType: DamageTypes,
    dmgFlags: DamageFlag,
    ability?: CDOTABaseAbility,
    synthSourceKey?: string,
): number {
    if (!IsServer() || damage <= 0 || attacker.IsNull() || victim.IsNull() || !victim.IsAlive()) {
        return 0;
    }
    const g = globalThis as unknown as OtLuaPendingDmgBridge;
    const prevDepth = g.__otLuaDmgFlagDepth ?? 0;
    const prevFlags = g.__otLuaDmgFlags;
    const prevEcho = g.__otLuaDmgEchoPure;
    const prevW = g.__otLuaDmgWOverride;
    const prevAttIdx = g.__otLuaDmgAttackerIdx;
    const prevVicIdx = g.__otLuaDmgVictimIdx;
    const prevSynthKey = g.__otLuaDmgSynthKey;
    const prevItem = g.__otLuaDmgItemIdx;
    const prevAwaiting = g.__otAwaitingItemFilter;
    g.__otLuaDmgItemIdx = undefined;
    g.__otAwaitingItemFilter = false;

    g.__otLuaDmgFlagDepth = prevDepth + 1;
    g.__otLuaDmgFlags = dmgFlags;
    g.__otLuaDmgEchoPure = false;
    g.__otLuaDmgWOverride = undefined;
    g.__otLuaDmgAttackerIdx = Soa.uEntIdx(attacker);
    g.__otLuaDmgVictimIdx = Soa.uEntIdx(victim);
    g.__otLuaDmgSynthKey = synthSourceKey;

    const pkt = EDA.dmgScratch;
    pkt.victim = victim;
    pkt.attacker = attacker;
    pkt.ability = ability;
    pkt.damage = damage;
    pkt.damage_type = dmgType;
    pkt.damage_flags = dmgFlags;

    const [ok, res] = pcall(ApplyDamage, pkt);

    pkt.victim = undefined as unknown as CDOTA_BaseNPC;
    pkt.attacker = undefined as unknown as CDOTA_BaseNPC;
    pkt.ability = undefined;
    g.__otLuaDmgFlagDepth = prevDepth;
    g.__otLuaDmgFlags = prevFlags;
    g.__otLuaDmgEchoPure = prevEcho;
    g.__otLuaDmgWOverride = prevW;
    g.__otLuaDmgAttackerIdx = prevAttIdx;
    g.__otLuaDmgVictimIdx = prevVicIdx;
    g.__otLuaDmgSynthKey = prevSynthKey;
    g.__otLuaDmgItemIdx = prevItem;
    g.__otAwaitingItemFilter = prevAwaiting;

    return ok && typeof res === "number" ? res : 0;
}

// =============================================================================
// SHARED MULTI-PIP BREAKABLE SHATTER PROP (`EP002..EP004`, Void Cores, Pact Conduits)
// =============================================================================
@registerModifier(MOD_FILE)
export class modifier_ot_edict_shatter_prop extends BaseModifier {
    public pipsLeft = 3;
    public kindKey = "";
    private maxPips = 3;
    private ringRadius = 90;
    private lastHitAt = -10;
    private expiresAt = 0;
    private despawnWithCarrier = true;
    private carrierEntIdx = -1;
    private touchRadius = 0;
    private touchClaimSec = 0;
    private touchAccum = 0;
    private broken = false;
    private cleaningUp = false;
    private ringPfx?: ParticleID;
    private ambientPfx?: ParticleID;
    private extraPfxs: ParticleID[] = [];
    private onBreakCb?: (prop: CDOTA_BaseNPC, killer?: CDOTA_BaseNPC) => void;
    private onExpireCb?: (prop: CDOTA_BaseNPC) => void;

    public AttachExtraPfx(pfx: ParticleID): void {
        if (this.cleaningUp) {
            destroyAndClearParticle(pfx);
            return;
        }
        this.extraPfxs.push(pfx);
    }
    private clearAllPfxs(): void {
        this.ringPfx = destroyAndClearParticle(this.ringPfx);
        this.ambientPfx = destroyAndClearParticle(this.ambientPfx);
        for (let i = 0; i < this.extraPfxs.length; i++) {
            destroyAndClearParticle(this.extraPfxs[i]);
        }
        this.extraPfxs.length = 0;
    }

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "item_aegis";
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return EDA.shatterPropStates();
    }
    DeclareFunctions(): ModifierFunction[] {
        return EDA.shatterPropFuncs();
    }
    GetMinHealth(): number {
        if (!IsServer()) return 0;
        return this.broken || this.cleaningUp ? 0 : math.max(1, this.pipsLeft - 1);
    }
    GetDisableHealing(): 0 | 1 {
        return 1;
    }
    public ConfigureProp(opts: ShatterPropSpawnOpts): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        this.pipsLeft = math.max(1, math.floor(opts.pips));
        this.maxPips = this.pipsLeft;
        this.kindKey = opts.kindKey;
        this.SetStackCount(this.pipsLeft);
        this.lastHitAt = -10;
        this.broken = false;
        this.cleaningUp = false;
        this.despawnWithCarrier = opts.despawnWithCarrier !== false;
        this.carrierEntIdx = Soa.uEntIdx(opts.carrier);
        this.expiresAt = opts.durationSec !== undefined && opts.durationSec > 0 ? GameRules.GetGameTime() + opts.durationSec : 0;
        this.touchRadius = opts.touchRadius ?? 0;
        this.touchClaimSec = opts.touchClaimSec ?? 0;
        this.touchAccum = 0;
        this.onBreakCb = opts.onBreak;
        this.onExpireCb = opts.onExpire;

        const pos = parent.GetAbsOrigin();
        this.ringRadius = opts.ringRadius ?? 90;
        this.clearAllPfxs();
        if (opts.skipDefaultRing !== true) {
            this.ringPfx = ParticleManager.CreateParticle(
                "particles/generic_gameplay/launchpad_progress_ring.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(this.ringPfx, 0, pos);
            // CP1 uses world units for both the boundary and the remaining radius.
            ParticleManager.SetParticleControl(this.ringPfx, 1, Vector(this.ringRadius, this.ringRadius, 0));
        }
        if (opts.ambientPfx !== undefined && opts.ambientPfx !== "") {
            this.ambientPfx = ParticleManager.CreateParticle(opts.ambientPfx, ParticleAttachment.ABSORIGIN_FOLLOW, parent);
        }
        const hub = getServerEventHub();
        if (hub !== undefined) {
            hub.subscribeTarget(parent, "ON_TAKEDAMAGE", this, this.onTakeDamage, true);
            hub.subscribeTarget(parent, "ON_DEATH", this, this.onPropDeath);
        }
        this.StartIntervalThink(this.touchRadius > 0 ? 0.15 : 0.25);
    }
    private removeFromTracking(parent: CDOTA_BaseNPC): void {
        const rt = getEdictRuntimeState();
        const strip = (arr: CDOTA_BaseNPC[] | undefined): void => {
            if (arr === undefined) return;
            let w = 0;
            for (let i = 0; i < arr.length; i++) {
                const u = arr[i];
                if (u !== undefined && u !== parent && !u.IsNull()) {
                    arr[w] = u;
                    w += 1;
                }
            }
            arr.length = w;
        };
        strip(rt.shatterProps);
        if (this.kindKey !== "") {
            strip(rt.shatterPropsByKind[this.kindKey]);
        }
        strip(rt.voidCores);
    }
    public SafeTeardownProp(invokeExpire = false): void {
        if (!IsServer() || this.cleaningUp) return;
        this.cleaningUp = true;
        this.StartIntervalThink(-1);
        this.clearAllPfxs();
        const parent = this.GetParent();
        const hub = getServerEventHub();
        if (hub !== undefined) {
            hub.unsubscribeMod(parent, this);
        }
        if (parent !== undefined && !parent.IsNull()) {
            this.removeFromTracking(parent);
            if (invokeExpire && !this.broken) {
                const cb = this.onExpireCb;
                this.onExpireCb = undefined;
                if (cb !== undefined) cb(parent);
            }
        }
        this.onBreakCb = undefined;
        this.onExpireCb = undefined;
        if (!this.IsNull()) {
            this.Destroy();
        }
        if (parent !== undefined && !parent.IsNull()) {
            parent.AddNoDraw();
            Soa.safeRemoveManagedNpc(parent);
        }
    }
    private triggerBreak(killer?: CDOTA_BaseNPC): void {
        if (!IsServer() || this.broken || this.cleaningUp) return;
        this.broken = true;
        this.pipsLeft = 0;
        this.SetStackCount(0);
        const parent = this.GetParent();
        const cb = this.onBreakCb;
        this.onBreakCb = undefined;
        this.onExpireCb = undefined;
        if (parent !== undefined && !parent.IsNull()) {
            if (canSpawnEdictFx()) {
                const sfx = ParticleManager.CreateParticle(
                    "particles/units/heroes/hero_abaddon/abaddon_aphotic_shield_explosion.vpcf",
                    ParticleAttachment.WORLDORIGIN,
                    undefined,
                );
                ParticleManager.SetParticleControl(sfx, 0, parent.GetAbsOrigin());
                ParticleManager.ReleaseParticleIndex(sfx);
            }
            emitEdictSound("Item.LotusOrb.Destroy", parent);
            if (cb !== undefined) {
                cb(parent, killer);
            }
        }
        this.SafeTeardownProp(false);
    }
    private onTakeDamage(params: ModifierInstanceEvent): void {
        if (!IsServer() || this.broken || this.cleaningUp) return;
        const parent = this.GetParent();
        if (parent.IsNull()) return;
        const att = params.attacker;
        if (att === undefined || att.IsNull() || att.GetTeamNumber() === parent.GetTeamNumber()) {
            if (parent.IsAlive()) parent.SetHealth(math.max(1, this.pipsLeft));
            return;
        }
        const rawDmg = math.max(params.original_damage ?? 0, params.damage ?? 0);
        const now = GameRules.GetGameTime();
        if (rawDmg < UNIT_COMBAT.edictPipMinDamage || now - this.lastHitAt < 0.08) {
            if (parent.IsAlive()) parent.SetHealth(math.max(1, this.pipsLeft));
            return;
        }
        this.lastHitAt = now;
        this.pipsLeft -= 1;
        this.SetStackCount(math.max(0, this.pipsLeft));
        if (this.pipsLeft <= 0) {
            this.triggerBreak(resolveProxyToCommander(att));
        } else {
            if (this.ringPfx !== undefined) {
                ParticleManager.SetParticleControl(
                    this.ringPfx,
                    1,
                    Vector(this.ringRadius, this.ringRadius * this.pipsLeft / math.max(1, this.maxPips), 0),
                );
            }
            if (parent.IsAlive()) {
                parent.SetHealth(this.pipsLeft);
            }
        }
    }
    private onPropDeath(params: ModifierInstanceEvent): void {
        if (!IsServer() || params.unit !== this.GetParent()) return;
        if (!this.broken && !this.cleaningUp) {
            const att = params.attacker !== undefined && !params.attacker.IsNull() ? resolveProxyToCommander(params.attacker) : undefined;
            this.triggerBreak(att);
        }
    }
    OnIntervalThink(): void {
        if (!IsServer() || this.cleaningUp) return;
        const parent = this.GetParent();
        if (parent.IsNull() || !parent.IsAlive() || !isEdictCombatActive()) {
            this.SafeTeardownProp(false);
            return;
        }
        if (this.despawnWithCarrier && this.carrierEntIdx >= 0) {
            const carrier = EntIndexToHScript(this.carrierEntIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
            if (carrier === undefined || carrier.IsNull() || !carrier.IsAlive()) {
                this.SafeTeardownProp(false);
                return;
            }
        }
        const now = GameRules.GetGameTime();
        if (this.touchRadius > 0 && this.touchClaimSec > 0) {
            const pos = parent.GetAbsOrigin();
            const cmd = resolveMainCommander();
            let touching = false;
            if (cmd !== undefined && isEdictActiveHero(cmd)) {
                const cp = cmd.GetAbsOrigin();
                const dx = cp.x - pos.x;
                const dy = cp.y - pos.y;
                if (dx * dx + dy * dy <= this.touchRadius * this.touchRadius) {
                    touching = true;
                    this.touchAccum += 0.15;
                }
            }
            if (this.ringPfx !== undefined && touching) {
                const remFrac = math.max(0.05, 1.0 - this.touchAccum / math.max(0.1, this.touchClaimSec));
                ParticleManager.SetParticleControl(this.ringPfx, 1, Vector(this.ringRadius, this.ringRadius * remFrac, 0));
            }
            if (this.touchAccum >= this.touchClaimSec) {
                this.triggerBreak(cmd);
                return;
            }
        }
        if (this.expiresAt > 0 && now >= this.expiresAt) {
            this.SafeTeardownProp(true);
        }
    }
    OnDestroy(): void {
        if (!IsServer() || this.cleaningUp) return;
        this.cleaningUp = true;
        this.StartIntervalThink(-1);
        this.clearAllPfxs();
        const parent = this.GetParent();
        const hub = getServerEventHub();
        if (hub !== undefined) {
            hub.unsubscribeMod(parent, this);
        }
        if (parent !== undefined && !parent.IsNull()) {
            this.removeFromTracking(parent);
        }
    }
}

export function spawnEdictShatterProp(opts: ShatterPropSpawnOpts): CDOTA_BaseNPC | undefined {
    if (!IsServer() || !isEdictCombatActive()) return undefined;
    const rt = getEdictRuntimeState();
    let kindArr = rt.shatterPropsByKind[opts.kindKey];
    if (kindArr === undefined) {
        kindArr = [];
        rt.shatterPropsByKind[opts.kindKey] = kindArr;
    }
    pruneNpcList(kindArr, true);
    if (kindArr.length >= math.max(1, math.floor(opts.maxConcurrent))) {
        return undefined;
    }
    const gm = getGameModeHost();
    if (gm !== undefined) gm.spawningManagedExtraDepth = (gm.spawningManagedExtraDepth ?? 0) + 1;
    const prop = CreateUnitByName(opts.propUnitName, opts.pos, false, undefined, undefined, DotaTeam.BADGUYS);
    if (gm !== undefined) gm.spawningManagedExtraDepth = math.max(0, (gm.spawningManagedExtraDepth ?? 1) - 1);
    if (prop === undefined || prop.IsNull()) {
        return undefined;
    }
    const maxPips = math.max(1, math.floor(opts.pips));
    prop.SetMinimumGoldBounty(0);
    prop.SetMaximumGoldBounty(0);
    prop.SetDeathXP(0);
    prop.SetBaseHealthRegen(0);
    prop.SetBaseMaxHealth(maxPips);
    prop.SetMaxHealth(maxPips);
    prop.SetHealth(maxPips);
    prop.SetIdleAcquire(false);
    prop.SetAcquisitionRange(0);
    if (opts.tintR !== undefined && opts.tintG !== undefined && opts.tintB !== undefined) {
        prop.SetRenderColor(opts.tintR, opts.tintG, opts.tintB);
    }
    FindClearSpaceForUnit(prop, opts.pos, true);

    gm?.damageHub.RegisterUnit({ unit: prop, team: DotaTeam.BADGUYS, statKey: "", grantAttackMana: false });

    const mod = modifier_ot_edict_shatter_prop.apply(prop, opts.carrier, undefined, {}) as
        | modifier_ot_edict_shatter_prop
        | undefined;
    if (mod === undefined || mod.IsNull()) {
        Soa.safeRemoveManagedNpc(prop);
        return undefined;
    }
    mod.ConfigureProp(opts);
    pruneNpcList(rt.shatterProps, false);
    rt.shatterProps.push(prop);
    kindArr.push(prop);
    return prop;
}

// =============================================================================
// E01: PRISMATIC_CARAPACE (反伤甲壳 — reflect + shatter shrapnel & vulnerability)
// =============================================================================
@registerModifier(MOD_FILE)
export class modifier_ot_prismatic_shattered extends BaseModifier {
    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "nyx_assassin_spiked_carapace";
    }
    DeclareFunctions(): ModifierFunction[] {
        return EDA.incomingDmgFuncs();
    }
    GetModifierIncomingDamage_Percentage(): number {
        return ep("PRISMATIC_CARAPACE", "shatterVulnPct");
    }
}

// One engine listener for the encounter, even when both edicts affect a whole
// pack. Changes are coalesced until native modifier addition/removal has settled.
@registerModifier(MOD_FILE)
export class modifier_ot_edict_armor_changes extends OtHiddenModifier {
    DeclareFunctions(): ModifierFunction[] { return IsServer() ? EDA.armorEventFuncs() : []; }
    OnModifierAdded(event: ModifierAddedEvent): void {
        if (!IsServer() || !event) return;
        const idx = Soa.uEntIdx(event.unit);
        const watches = UnitStateSoA.armorWatches[idx];
        if (watches && watches.carrier === event.unit) {
            const first = watches.carapace;
            const second = watches.bulwark;
            if (first && !first.IsNull()) first.queueArmorCheck();
            if (second && !second.IsNull()) second.queueArmorCheck();
        }
        const dampen = getEdictRuntimeState().arcaneDampenByEntIdx[idx];
        if (dampen && !dampen.IsNull() && dampen.GetParent() === event.unit) {
            dampen.queueBreakCheck();
        }
    }
    OnModifierRemoved(event: ModifierAddedEvent): void { this.OnModifierAdded(event); }
    OnModifierRefreshed(event: ModifierAddedEvent): void { this.OnModifierAdded(event); }
}

function maybeReleaseModChangeWatcher(host: CDOTA_BaseNPC | undefined): void {
    if (
        host &&
        !host.IsNull() &&
        next(UnitStateSoA.armorWatches)[0] === undefined &&
        next(getEdictRuntimeState().arcaneDampenByEntIdx)[0] === undefined
    ) {
        host.RemoveModifierByName(modifier_ot_edict_armor_changes.name);
    }
}

abstract class ArmorThresholdEdict extends BaseModifier {
    private queued = false;
    private watchIdx = -1;
    private watch?: Soa.ArmorWatch;
    private eventHost?: CDOTA_BaseNPC;

    protected watchArmor(key: "carapace" | "bulwark"): void {
        const unit = this.GetParent();
        const idx = Soa.uEntIdx(unit);
        if (idx < 0) return;
        this.watchIdx = idx;
        let watch = UnitStateSoA.armorWatches[idx];
        if (!watch || watch.carrier !== unit) {
            UnitStateSoA.armorWatches[idx] = watch = { carrier: unit };
        }
        this.watch = watch;
        watch[key] = this;
        const host = getServerEventHub()?.getEventHost();
        this.eventHost = host;
        if (host && !host.IsNull() && !host.HasModifier(modifier_ot_edict_armor_changes.name)) {
            modifier_ot_edict_armor_changes.apply(host, host, undefined, {});
        }
        this.queueArmorCheck();
    }
    protected stopWatchingArmor(): void {
        this.StartIntervalThink(-1);
        const watch = this.watch;
        if (!watch) return;
        if (watch.carapace === this) watch.carapace = undefined;
        if (watch.bulwark === this) watch.bulwark = undefined;
        if (watch.carapace || watch.bulwark) return;
        const all = UnitStateSoA.armorWatches;
        if (all[this.watchIdx] === watch) all[this.watchIdx] = undefined;
        maybeReleaseModChangeWatcher(this.eventHost);
    }
    public queueArmorCheck(): void {
        if (this.queued) return;
        this.queued = true;
        this.StartIntervalThink(0);
    }
    OnIntervalThink(): void {
        if (!IsServer()) return;
        this.StartIntervalThink(-1);
        this.queued = false;
        if (UnitStateSoA.armorWatches[this.watchIdx] !== this.watch || !isEdictCombatActive()) return;
        const parent = this.GetParent();
        if (isCombatActiveEdictUnit(parent)) this.checkArmor(parent);
    }
    protected abstract checkArmor(parent: CDOTA_BaseNPC): void;
}

@registerModifier(MOD_FILE)
export class modifier_ot_prismatic_carapace extends ArmorThresholdEdict {
    private damageMitigation = 0;
    public baseReflectPct = 20;
    private carapacePfx?: ParticleID;
    private shattered = false;
    private spellDamageAccum = 0;
    private lastHitFxAt = -10;
    private lastAttacker?: CDOTA_BaseNPC;

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "nyx_assassin_spiked_carapace";
    }
    OnCreated(params?: { base_reflect_pct?: number; mit_pct?: number }): void {
        if (!IsServer()) return;
        this.baseReflectPct =
            params?.base_reflect_pct !== undefined && params.base_reflect_pct > 0
                ? params.base_reflect_pct
                : ep("PRISMATIC_CARAPACE", "reflectPct");
        const mitPct =
            params?.mit_pct !== undefined
                ? math.max(0, math.min(95, params.mit_pct))
                : 0;
        this.damageMitigation = mitPct;
        this.shattered = false;
        this.spellDamageAccum = 0;
        this.lastAttacker = undefined;
        const parent = this.GetParent();
        this.carapacePfx = destroyAndClearParticle(this.carapacePfx);
        this.carapacePfx = ParticleManager.CreateParticle(
            "particles/econ/items/nyx_assassin/nyx_ti9_immortal/nyx_ti9_carapace.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            parent,
        );
        const hub = getServerEventHub();
        if (hub !== undefined) {
            hub.subscribeTarget(parent, "ON_TAKEDAMAGE", this, this.onTakeDamage, true);
            hub.subscribeTarget(parent, "ON_ATTACK_LANDED", this, this.queueArmorCheck);
        }
        this.watchArmor("carapace");
    }
    private onTakeDamage(params: ModifierInstanceEvent): void {
        if (!IsServer() || this.shattered || !isEdictCombatActive()) return;
        const parent = this.GetParent();
        if (parent.IsNull() || !parent.IsAlive()) return;
        const flags = getBridgedIncomingDmgFlags(params.damage_flags);
        if ((flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0) return;
        const rawAtt = params.attacker;
        if (rawAtt === undefined || rawAtt.IsNull() || rawAtt === parent) return;
        if (rawAtt.GetTeamNumber() === parent.GetTeamNumber()) return;
        const dmg = params.damage ?? 0;
        if (dmg <= 0) return;

        const reflectTarget = resolveProxyToCommander(rawAtt);
        this.lastAttacker = reflectTarget;
        const shatterArmorBelow = ep("PRISMATIC_CARAPACE", "shatterArmorBelow");
        const shatterSpellPct = ep("PRISMATIC_CARAPACE", "shatterSpellMaxHpPct");
        if (
            params.damage_category !== DamageCategory.ATTACK &&
            ((params.inflictor !== undefined && !params.inflictor.IsNull()) ||
                params.damage_category === DamageCategory.SPELL)
        ) {
            this.spellDamageAccum += dmg;
        }
        const maxHp = math.max(1, parent.GetMaxHealth());
        if (
            parent.GetPhysicalArmorValue(false) < shatterArmorBelow ||
            this.spellDamageAccum >= maxHp * (shatterSpellPct * 0.01)
        ) {
            this.ShatterAndDestroy();
            return;
        }

        const mitPct = this.damageMitigation;
        const reflectDmg = dmg * (this.baseReflectPct * 0.01) * (1.0 - mitPct * 0.01);
        if (reflectDmg <= 0) return;
        if (
            reflectTarget.IsNull() ||
            !reflectTarget.IsAlive() ||
            reflectTarget.IsInvulnerable() ||
            reflectTarget.IsOutOfGame()
        ) {
            return;
        }

        const now = GameRules.GetGameTime();
        const rt = getEdictRuntimeState();
        if (now - this.lastHitFxAt >= 0.35 && now - rt.lastGlobalCarapaceFxAt >= 0.30) {
            this.lastHitFxAt = now;
            rt.lastGlobalCarapaceFxAt = now;
            if (canSpawnEdictFx()) {
                const hfx = ParticleManager.CreateParticle(
                    "particles/units/heroes/hero_nyx_assassin/nyx_assassin_spiked_carapace_hit.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    parent,
                );
                ParticleManager.ReleaseParticleIndex(hfx);
            }
            emitEdictSound("Miniboss.Tormenter.Reflect1", parent);
        }

        applyEdictDamageWithFlags(
            parent,
            reflectTarget,
            reflectDmg,
            DamageTypes.PURE,
            (DamageFlag.REFLECTION | DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL) as DamageFlag,
            undefined,
            "edict_prismatic_carapace",
        );
    }
    protected checkArmor(parent: CDOTA_BaseNPC): void {
        const shatterBelow = ep("PRISMATIC_CARAPACE", "shatterArmorBelow");
        if (parent.GetPhysicalArmorValue(false) < shatterBelow && !this.shattered) {
            this.ShatterAndDestroy();
        }
    }
    public ShatterCarapaceVisual(): void {
        this.ShatterAndDestroy();
    }
    private ShatterAndDestroy(): void {
        if (!IsServer() || this.shattered) return;
        this.shattered = true;
        this.StartIntervalThink(-1);
        this.carapacePfx = destroyAndClearParticle(this.carapacePfx);
        const parent = this.GetParent();
        if (!parent.IsNull() && parent.IsAlive()) {
            const pos = parent.GetAbsOrigin();
            const blastR = ep("PRISMATIC_CARAPACE", "shatterBlastRadius");
            const pctDmg = ep("PRISMATIC_CARAPACE", "shatterMaxHpPctDmg");
            const vulnDur = ep("PRISMATIC_CARAPACE", "shatterVulnDurSec");
            const shrapnelDmg = parent.GetMaxHealth() * (pctDmg * 0.01);
            const creditAtt =
                this.lastAttacker !== undefined && !this.lastAttacker.IsNull()
                    ? this.lastAttacker
                    : (resolveMainCommander() ?? parent);

            if (canSpawnEdictFx()) {
                const sfx = ParticleManager.CreateParticle(
                    "particles/units/heroes/hero_abaddon/abaddon_aphotic_shield_explosion.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    parent,
                );
                ParticleManager.ReleaseParticleIndex(sfx);
            }
            emitEdictSound("Item.LotusOrb.Destroy", parent);
            modifier_ot_prismatic_shattered.apply(parent, creditAtt, undefined, { duration: vulnDur });

            const allies = FindUnitsInRadius(
                parent.GetTeamNumber(),
                pos,
                undefined,
                blastR,
                UnitTargetTeam.FRIENDLY,
                UnitTargetType.HERO + UnitTargetType.BASIC,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
                false,
            );
            let hitSelf = false;
            for (let i = 0; i < allies.length; i++) {
                const u = allies[i];
                if (!isCombatActiveEdictUnit(u) || u.IsBuilding() || u.HasModifier(modifier_ot_edict_shatter_prop.name)) {
                    continue;
                }
                if (u === parent) hitSelf = true;
                applyEdictDamageWithFlags(
                    creditAtt,
                    u,
                    shrapnelDmg,
                    DamageTypes.PURE,
                    (DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL) as DamageFlag,
                    undefined,
                    "edict_prismatic_carapace",
                );
            }
            if (!hitSelf && !parent.IsNull() && parent.IsAlive()) {
                applyEdictDamageWithFlags(
                    creditAtt,
                    parent,
                    shrapnelDmg,
                    DamageTypes.PURE,
                    (DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL) as DamageFlag,
                    undefined,
                    "edict_prismatic_carapace",
                );
            }
        }
        if (!this.IsNull()) {
            this.Destroy();
        }
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.stopWatchingArmor();
        this.carapacePfx = destroyAndClearParticle(this.carapacePfx);
        const hub = getServerEventHub();
        if (hub !== undefined) {
            hub.unsubscribeMod(this.GetParent(), this);
        }
    }
}

// =============================================================================
// E02: IRON_BULWARK. Each source family counts once. Pure attack builds can wear all layers down.
// =============================================================================
export function isCommanderBasicHit(hit: ModifierAttackEvent): boolean {
    if (!IsServer() || hit.no_attack_cooldown || !isEdictCombatActive()) return false;
    const cmd = resolveMainCommander();
    return cmd !== undefined && hit.attacker === cmd && isCombatActiveEdictUnit(cmd) &&
        (getBridgedIncomingDmgFlags(hit.damage_flags) & (DamageFlag.HPLOSS | DamageFlag.REFLECTION)) === 0;
}

export function isEdictSyntheticCast(): boolean {
    if (!IsServer()) return false;
    return srvRequire<{ readonly inSyntheticCast: boolean }>("omg.omg_arbiter").inSyntheticCast === true;
}

@registerModifier(MOD_FILE)
export class modifier_ot_iron_bulwark_exposed extends BaseModifier {
    IsHidden(): boolean { return false; }
    IsDebuff(): boolean { return true; }
    IsPurgable(): boolean { return false; }
    GetTexture(): string { return "sven_warcry"; }
    DeclareFunctions(): ModifierFunction[] { return EDA.armorFuncs(); }
    GetModifierPhysicalArmorBonus(): number { return -ep("IRON_BULWARK", "exposedArmorPenalty"); }
}

@registerModifier(MOD_FILE)
export class modifier_ot_iron_bulwark extends ArmorThresholdEdict {
    private shieldPfx?: ParticleID;
    private used = 0;
    private attacks = 0;
    private itemUntil: Record<number, number | undefined> = {};

    IsHidden(): boolean { return false; }
    IsPurgable(): boolean { return false; }
    GetTexture(): string { return "sven_warcry"; }
    DeclareFunctions(): ModifierFunction[] { return EDA.plateFuncs(); }
    GetModifierPhysicalArmorBonus(): number {
        // Keep one fixed bonus until the last plate, without stat recalc on each hit.
        return ep("IRON_BULWARK", "bonusArmor");
    }
    OnCreated(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        this.SetStackCount(ep("IRON_BULWARK", "plates"));
        this.shieldPfx = ParticleManager.CreateParticle(
            "particles/items2_fx/medallion_of_courage_friend.vpcf", ParticleAttachment.OVERHEAD_FOLLOW, parent,
        );
        const hub = getServerEventHub();
        if (hub) {
            hub.subscribeTarget(parent, "ON_ATTACK_LANDED", this, this.onHit);
            hub.subscribeTarget(parent, "ON_TAKEDAMAGE", this, this.onDamage, true);
        }
        this.watchArmor("bulwark");
    }
    OnAbilityExecuted(event: ModifierAbilityEvent): void {
        if (!IsServer() || (this.used & 4) !== 0 || !isEdictCombatActive()) return;
        const ab = event.ability;
        if (!ab || ab.IsNull() || !ab.IsItem() || ab.IsPassive() || ab.IsToggle() ||
            event.unit !== resolveMainCommander() || isEdictSyntheticCast()) return;
        // A later defensive item must not erase the activation of an outgoing projectile.
        this.itemUntil[ab.entindex()] = GameRules.GetGameTime() + ep("IRON_BULWARK", "itemWindowSec");
    }
    private onHit(event: ModifierAttackEvent): void {
        this.queueArmorCheck();
        if (!isCommanderBasicHit(event)) return;
        this.attacks++;
        if (this.attacks >= ep("IRON_BULWARK", "soloAttacks")) this.shatter();
        else this.strip(1);
    }
    private onDamage(event: ModifierInstanceEvent): void {
        this.queueArmorCheck();
        if (!IsServer() || !isEdictCombatActive() || (event.damage ?? 0) <= 0 ||
            event.damage_category === DamageCategory.ATTACK ||
            (getBridgedIncomingDmgFlags(event.damage_flags) & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0) return;
        const actor = event.attacker;
        const ab = event.inflictor;
        if (!actor || actor.IsNull() || actor.GetTeamNumber() !== DotaTeam.GOODGUYS || !ab || ab.IsNull() ||
            ab.IsPassive() || ab.GetCaster() !== actor || Soa.hasEntFlag(actor, UnitFlag.OMG_PROXY)) return;
        if (actor === resolveMainCommander()) {
            if (ab.IsItem()) {
                if ((this.used & 4) !== 0) return;
                const activated = GameRules.GetGameTime() <= (this.itemUntil[ab.entindex()] ?? -1) ||
                    ab === actor.GetCurrentActiveAbility();
                if (activated && !isEdictSyntheticCast()) this.strip(4);
            } else if ((this.used & 2) === 0 && !isEdictSyntheticCast()) this.strip(2);
        }
    }
    private strip(bit: number): void {
        if ((this.used & bit) !== 0) return;
        this.used |= bit;
        if (this.GetStackCount() <= 1) this.shatter();
        else {
            this.DecrementStackCount();
            emitEdictSound("Hero_Mars.Shield.BlockSmall", this.GetParent());
        }
    }
    protected checkArmor(parent: CDOTA_BaseNPC): void {
        if (parent.GetPhysicalArmorValue(false) < ep("IRON_BULWARK", "shatterArmorBelow")) {
            this.shatter();
        }
    }
    private shatter(): void {
        const parent = this.GetParent();
        if (this.GetStackCount() <= 0 || !isCombatActiveEdictUnit(parent)) return;
        this.SetStackCount(0);
        if (canSpawnEdictFx()) {
            const fx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_abaddon/abaddon_aphotic_shield_explosion.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW, parent,
            );
            ParticleManager.ReleaseParticleIndex(fx);
        }
        emitEdictSound("Item.LotusOrb.Destroy", parent);
        modifier_ot_iron_bulwark_exposed.apply(parent, parent, undefined, { duration: ep("IRON_BULWARK", "exposedDurSec") });
        this.Destroy();
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.stopWatchingArmor();
        this.shieldPfx = destroyAndClearParticle(this.shieldPfx);
        getServerEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
}

// =============================================================================
// E03: VOID_RUPTURE (亡语爆晶 — 2-pip Volatile Core friendly-fire chain blast)
// =============================================================================
function detonateVoidCoreAt(
    pos: Vector,
    radius: number,
    wardMult: number,
    enemyAttacker: CDOTA_BaseNPC,
    friendlyFireCredit?: CDOTA_BaseNPC,
): void {
    if (!IsServer() || !isEdictCombatActive() || isVoidRuptureSuppressedByRout()) return;
    if (canSpawnEdictFx()) {
        const bfx = ParticleManager.CreateParticle(
            "particles/units/heroes/hero_void_spirit/pulse/void_spirit_pulse.vpcf",
            ParticleAttachment.WORLDORIGIN,
            undefined,
        );
        ParticleManager.SetParticleControl(bfx, 0, pos);
        ParticleManager.SetParticleControl(bfx, 1, Vector(radius, 1200, 1));
        ParticleManager.ReleaseParticleIndex(bfx);
    }
    emitEdictSound("Hero_Pugna.NetherBlast", enemyAttacker);

    const baseDmg = ep("VOID_RUPTURE", "baseDamage");
    const maxHpPct = ep("VOID_RUPTURE", "victimMaxHpPct") * 0.01;
    const enemyStunSec = ep("VOID_RUPTURE", "enemyStunSec");
    const ffCredit =
        friendlyFireCredit !== undefined && !friendlyFireCredit.IsNull()
            ? friendlyFireCredit
            : (resolveMainCommander() ?? enemyAttacker);

    const victims = FindUnitsInRadius(
        DotaTeam.BADGUYS,
        pos,
        undefined,
        radius,
        UnitTargetTeam.BOTH,
        UnitTargetType.HERO + UnitTargetType.BASIC,
        UnitTargetFlags.NONE,
        FindOrder.ANY,
        false,
    );
    for (let i = 0; i < victims.length; i++) {
        const v = victims[i];
        if (!isCombatActiveEdictUnit(v) || v.IsBuilding()) continue;
        if (Soa.hasEntFlag(v, UnitFlag.OMG_PROXY)) continue;
        if (v.HasModifier(modifier_ot_edict_shatter_prop.name)) continue;

        const isGoodguy = v.GetTeamNumber() === DotaTeam.GOODGUYS;
        const dmg = (baseDmg + v.GetMaxHealth() * maxHpPct) * (isGoodguy ? wardMult : 1.0);
        applyEdictDamageWithFlags(
            isGoodguy ? enemyAttacker : ffCredit,
            v,
            dmg,
            DamageTypes.MAGICAL,
            (DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL) as DamageFlag,
            undefined,
            "edict_void_rupture",
        );
        if (!isGoodguy && !v.IsNull() && v.IsAlive() && !v.IsMagicImmune() && enemyStunSec > 0) {
            v.AddNewModifier(ffCredit, undefined, "modifier_stunned", { duration: enemyStunSec });
        }
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_void_rupture_blast extends OtHiddenModifier {
    private radius = 300;
    private wardMult = 1.0;
    private detonateAt = 0;
    private aborted = false;
    private cleaningUp = false;
    private prePfx?: ParticleID;

    private safeTeardown(): void {
        if (this.cleaningUp) return;
        this.cleaningUp = true;
        this.StartIntervalThink(-1);
        this.prePfx = destroyAndClearParticle(this.prePfx);
        const thinker = this.GetParent();
        if (!this.IsNull()) {
            this.Destroy();
        }
        if (thinker !== undefined && !thinker.IsNull()) {
            Soa.safeRemoveManagedNpc(thinker);
        }
    }
    OnCreated(params?: { radius?: number; ward_mult?: number }): void {
        if (!IsServer()) return;
        const thinker = this.GetParent();
        if (!isEdictCombatActive() || isVoidRuptureSuppressedByRout()) {
            this.aborted = true;
            this.StartIntervalThink(0.03);
            return;
        }
        const delaySec = ep("VOID_RUPTURE", "delaySec");
        this.radius = params?.radius ?? ep("VOID_RUPTURE", "radius");
        this.wardMult = params?.ward_mult ?? 1.0;
        this.detonateAt = GameRules.GetGameTime() + delaySec;
        const pos = thinker.GetAbsOrigin();
        this.prePfx = createCrystalWarning(pos, this.radius, delaySec, Vector(235, 95, 255));
        registerEdictTelegraphHazard(
            thinker,
            thinker.GetTeamNumber(),
            1,
            pos.x,
            pos.y,
            this.radius,
            this.radius,
            this.detonateAt,
            ep("VOID_RUPTURE", "baseDamage") + ep("VOID_RUPTURE", "estimatedBonus"),
            false,
            false,
        );
        emitEdictSound("Hero_Pugna.NetherBlastPreCast", thinker);
        trackThinkerNpc(thinker);
        this.StartIntervalThink(math.min(0.10, delaySec));
    }
    OnIntervalThink(): void {
        if (!IsServer()) return;
        const thinker = this.GetParent();
        if (this.aborted || thinker.IsNull() || !isEdictCombatActive() || isVoidRuptureSuppressedByRout()) {
            this.safeTeardown();
            return;
        }
        if (GameRules.GetGameTime() < this.detonateAt) return;
        this.StartIntervalThink(-1);
        this.prePfx = destroyAndClearParticle(this.prePfx);
        const caster = this.GetCaster();
        const validAtt = caster !== undefined && !caster.IsNull() ? caster : thinker;
        detonateVoidCoreAt(thinker.GetAbsOrigin(), this.radius, this.wardMult, validAtt, undefined);
        this.safeTeardown();
    }
    OnDestroy(): void {
        if (!IsServer() || this.cleaningUp) return;
        this.cleaningUp = true;
        this.StartIntervalThink(-1);
        this.prePfx = destroyAndClearParticle(this.prePfx);
        const thinker = this.GetParent();
        if (thinker !== undefined && !thinker.IsNull()) {
            Soa.safeRemoveManagedNpc(thinker);
        }
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_void_rupture extends BaseModifier {
    private corePfx?: ParticleID;
    private triggered = false;
    private allyDeathCount = 0;
    private lastCoreAt = 0;

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "pugna_nether_blast";
    }
    private spawnVoidCoreAtPos(pos: Vector, killerCredit?: CDOTA_BaseNPC): boolean {
        if (!IsServer() || isVoidRuptureSuppressedByRout() || !isEdictCombatActive()) return false;
        const parent = this.GetParent();
        if (parent.IsNull()) return false;

        const rt = getEdictRuntimeState();
        const maxCores = ep("VOID_RUPTURE", "maxConcurrentCores");
        pruneNpcList(rt.voidCores, true);
        if (rt.voidCores.length >= maxCores) return false;

        const radius = ep("VOID_RUPTURE", "radius");
        const delaySec = ep("VOID_RUPTURE", "delaySec");
        const corePips = ep("VOID_RUPTURE", "corePips");
        const wardMult = this.GetStackCount() > 0 ? 0.45 : 1.0;

        const core = spawnEdictShatterProp({
            propUnitName: "ot_prop_chrono_dial",
            kindKey: "VOID_CORE",
            pos,
            carrier: parent,
            pips: corePips,
            maxConcurrent: maxCores,
            durationSec: delaySec,
            despawnWithCarrier: false,
            ringRadius: 110,
            ringR: 185,
            ringG: 75,
            ringB: 255,
            tintR: 180,
            tintG: 75,
            tintB: 255,
            onBreak: (prop, killer) => {
                const att = !parent.IsNull() ? parent : prop;
                detonateVoidCoreAt(prop.GetAbsOrigin(), radius, wardMult, att, killer ?? killerCredit);
            },
            onExpire: (prop) => {
                const att = !parent.IsNull() ? parent : prop;
                detonateVoidCoreAt(prop.GetAbsOrigin(), radius, wardMult, att, killerCredit);
            },
        });
        if (core !== undefined && !core.IsNull()) {
            rt.voidCores.push(core);
            const prePfx = createCrystalWarning(pos, radius, delaySec, Vector(235, 95, 255));
            const propMod = core.FindModifierByName(modifier_ot_edict_shatter_prop.name) as
                | modifier_ot_edict_shatter_prop
                | undefined;
            if (propMod !== undefined && !propMod.IsNull()) {
                propMod.AttachExtraPfx(prePfx);
            } else {
                destroyAndClearParticle(prePfx);
            }
            registerEdictTelegraphHazard(
                core,
                DotaTeam.BADGUYS,
                1,
                pos.x,
                pos.y,
                radius,
                radius,
                GameRules.GetGameTime() + delaySec,
                ep("VOID_RUPTURE", "baseDamage") + ep("VOID_RUPTURE", "estimatedBonus"),
                false,
                false,
            );
            emitEdictSound("Hero_Pugna.NetherBlastPreCast", core);
            return true;
        }
        CreateModifierThinker(
            parent,
            undefined,
            modifier_ot_void_rupture_blast.name,
            { duration: delaySec + 0.5, radius, ward_mult: wardMult },
            pos,
            parent.GetTeamNumber(),
            false,
        );
        return true;
    }
    OnCreated(): void {
        if (!IsServer()) return;
        this.triggered = false;
        this.allyDeathCount = 0;
        this.lastCoreAt = GameRules.GetGameTime();
        const parent = this.GetParent();
        this.corePfx = ParticleManager.CreateParticle(
            "particles/units/heroes/hero_obsidian_destroyer/obsidian_destroyer_matter_manasteal.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            parent,
        );
        const hub = getServerEventHub();
        if (hub !== undefined) {
            hub.subscribeTarget(parent, "ON_DEATH", this, this.onUnitDeath);
            if (Soa.isTrueLeaderOrBoss(parent)) {
                hub.subscribeAnyDeath(parent, this, this.onAnyUnitDeath);
            }
        }
        if (Soa.isTrueLeaderOrBoss(parent)) {
            this.StartIntervalThink(0.5);
        }
    }
    private onUnitDeath(params: ModifierInstanceEvent): void {
        if (!IsServer() || this.triggered) return;
        const parent = this.GetParent();
        if (params.unit !== parent) return;
        this.triggered = true;
        this.StartIntervalThink(-1);
        this.corePfx = destroyAndClearParticle(this.corePfx);
        const rawAtt = params.attacker;
        const killerCredit =
            rawAtt !== undefined && !rawAtt.IsNull() && rawAtt.GetTeamNumber() === DotaTeam.GOODGUYS
                ? resolveProxyToCommander(rawAtt)
                : undefined;
        this.spawnVoidCoreAtPos(parent.GetAbsOrigin(), killerCredit);
    }
    private onAnyUnitDeath(deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined): void {
        if (!IsServer() || this.triggered || !isEdictCombatActive() || isVoidRuptureSuppressedByRout()) return;
        const parent = this.GetParent();
        if (parent.IsNull() || !parent.IsAlive() || !Soa.isTrueLeaderOrBoss(parent)) return;
        if (isSuppressedByDormantOrPatrol(parent) || isPrepEliteActiveAggroBlocked(parent)) return;
        if (deadUnit === undefined || deadUnit.IsNull() || deadUnit === parent) return;
        if (deadUnit.GetTeamNumber() !== parent.GetTeamNumber()) return;
        if (deadUnit.IsOther() || deadUnit.IsBuilding()) return;
        if (Soa.hasEntFlag(deadUnit, UnitFlag.BANISHED | UnitFlag.COSMETIC_PROP | UnitFlag.OMG_PROXY)) return;
        if (deadUnit.HasModifier(modifier_ot_edict_shatter_prop.name)) return;
        if (deadUnit.HasModifier("modifier_ot_mirror_tether")) return;

        const catR = ep("VOID_RUPTURE", "catalystRadius");
        const pPos = parent.GetAbsOrigin();
        const dPos = deadUnit.GetAbsOrigin();
        const dx = dPos.x - pPos.x;
        const dy = dPos.y - pPos.y;
        if (dx * dx + dy * dy > catR * catR) return;

        this.allyDeathCount += 1;
        const perCore = math.max(1, math.floor(ep("VOID_RUPTURE", "troopDeathsPerCore")));
        if (this.allyDeathCount % perCore !== 0) return;

        this.lastCoreAt = GameRules.GetGameTime();
        const killerCredit =
            killer !== undefined && !killer.IsNull() && killer.GetTeamNumber() === DotaTeam.GOODGUYS
                ? resolveProxyToCommander(killer)
                : undefined;
        this.spawnVoidCoreAtPos(dPos, killerCredit);
    }
    OnIntervalThink(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (parent.IsNull() || !parent.IsAlive() || !Soa.isTrueLeaderOrBoss(parent)) {
            this.StartIntervalThink(-1);
            return;
        }
        const now = GameRules.GetGameTime();
        if (
            !isEdictCombatActive() ||
            isVoidRuptureSuppressedByRout() ||
            isSuppressedByDormantOrPatrol(parent) ||
            isPrepEliteActiveAggroBlocked(parent)
        ) {
            this.lastCoreAt = now;
            return;
        }
        const soloInterval = ep("VOID_RUPTURE", "soloDropIntervalSec");
        if (now - this.lastCoreAt < soloInterval) return;

        const pPos = parent.GetAbsOrigin();
        const cmd = resolveMainCommander();
        let dirX = 1;
        let dirY = 0;
        if (cmd !== undefined && !cmd.IsNull() && cmd.IsAlive()) {
            const cPos = cmd.GetAbsOrigin();
            const dx = cPos.x - pPos.x;
            const dy = cPos.y - pPos.y;
            const dLen = math.sqrt(dx * dx + dy * dy);
            if (dLen > 1e-3) {
                dirX = dx / dLen;
                dirY = dy / dLen;
            }
        } else {
            const fwd = parent.GetForwardVector();
            dirX = fwd.x;
            dirY = fwd.y;
        }
        const dropPos = findWalkableArenaPos(pPos, dirX, dirY, 220, parent, 140);
        this.lastCoreAt = now;
        this.spawnVoidCoreAtPos(dropPos, undefined);
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.StartIntervalThink(-1);
        this.corePfx = destroyAndClearParticle(this.corePfx);
        const hub = getServerEventHub();
        if (hub !== undefined) {
            hub.unsubscribeMod(this.GetParent(), this);
        }
    }
}

// =============================================================================
// E04: ARCANE_DAMPEN (法伤抑制 — magic DR + 6 physical attacks Overload flip)
// =============================================================================
@registerModifier(MOD_FILE)
export class modifier_ot_arcane_overload extends BaseModifier {
    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "antimage_counterspell";
    }
    DeclareFunctions(): ModifierFunction[] {
        return EDA.incomingDmgFuncs();
    }
    GetModifierIncomingDamage_Percentage(event?: ModifierAttackEvent): number {
        if (!IsServer()) return ep("ARCANE_DAMPEN", "overloadMagicVulnPct");
        if (event === undefined || event.damage_type !== DamageTypes.MAGICAL) return 0;
        const flags = getBridgedIncomingDmgFlags(event.damage_flags);
        if ((flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0) return 0;
        return ep("ARCANE_DAMPEN", "overloadMagicVulnPct");
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_arcane_dampen extends BaseModifier {
    private spherePfx?: ParticleID;
    private trackedDrEntIdx = -1;
    private physHitCount = 0;
    private lastPhysHitAt = -10;
    private overloadUntil = -10;
    private breakCheckQueued = false;
    private eventHost?: CDOTA_BaseNPC;

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "antimage_counterspell";
    }
    private attachSpherePfx(parent: CDOTA_BaseNPC): void {
        this.spherePfx = destroyAndClearParticle(this.spherePfx);
        this.spherePfx = ParticleManager.CreateParticle(
            "particles/items_fx/immunity_sphere_buff.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            parent,
        );
        setPfxControlEntHitloc(this.spherePfx, 0, parent);
    }
    public queueBreakCheck(): void {
        if (!IsServer() || this.breakCheckQueued) return;
        if (this.overloadUntil > 0 && GameRules.GetGameTime() < this.overloadUntil) return;
        this.breakCheckQueued = true;
        this.StartIntervalThink(0);
    }
    private triggerOverload(now: number): void {
        const parent = this.GetParent();
        const dur = ep("ARCANE_DAMPEN", "overloadDurSec");
        this.breakCheckQueued = false;
        this.overloadUntil = now + dur;
        this.physHitCount = 0;
        const idx = this.trackedDrEntIdx >= 0 ? this.trackedDrEntIdx : Soa.uEntIdx(parent);
        Soa.setUnitDrBuffBitByIdx(idx, Soa.UNIT_DR_BIT_ARCANE_DAMPEN, false);
        this.spherePfx = destroyAndClearParticle(this.spherePfx);
        if (!parent.IsNull() && parent.IsAlive()) {
            modifier_ot_arcane_overload.apply(parent, parent, undefined, { duration: dur });
            if (canSpawnEdictFx()) {
                const sfx = ParticleManager.CreateParticle(
                    "particles/units/heroes/hero_medusa/medusa_mana_shield_shatter.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    parent,
                );
                ParticleManager.ReleaseParticleIndex(sfx);
            }
            emitEdictSound("Item.LotusOrb.Destroy", parent);
            this.StartIntervalThink(math.max(0.03, dur));
        } else {
            this.StartIntervalThink(-1);
        }
    }
    OnCreated(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        this.trackedDrEntIdx = Soa.uEntIdx(parent);
        this.physHitCount = 0;
        this.lastPhysHitAt = -10;
        this.overloadUntil = -10;
        this.breakCheckQueued = false;
        Soa.setUnitDrBuffBitByIdx(this.trackedDrEntIdx, Soa.UNIT_DR_BIT_ARCANE_DAMPEN, true);
        this.attachSpherePfx(parent);
        if (this.trackedDrEntIdx >= 0) {
            getEdictRuntimeState().arcaneDampenByEntIdx[this.trackedDrEntIdx] = this;
        }
        const hub = getServerEventHub();
        if (hub !== undefined) {
            hub.subscribeTarget(parent, "ON_ATTACK_LANDED", this, this.onAttackLanded);
            hub.subscribeTarget(parent, "ON_DEATH", this, this.onCarrierDeath);
            const host = hub.getEventHost();
            this.eventHost = host;
            if (host && !host.IsNull() && !host.HasModifier(modifier_ot_edict_armor_changes.name)) {
                modifier_ot_edict_armor_changes.apply(host, host, undefined, {});
            }
        }
        if (parent.PassivesDisabled() && isEdictCombatActive()) {
            this.queueBreakCheck();
        }
    }
    private onCarrierDeath(params: ModifierInstanceEvent): void {
        if (!IsServer() || params.unit !== this.GetParent()) return;
        this.spherePfx = destroyAndClearParticle(this.spherePfx);
        this.StartIntervalThink(-1);
    }
    private onAttackLanded(params: ModifierAttackEvent): void {
        if (!IsServer() || !isEdictCombatActive()) return;
        const parent = this.GetParent();
        if (parent.IsNull() || !parent.IsAlive()) return;
        const now = GameRules.GetGameTime();
        if (now < this.overloadUntil) return;
        const att = params.attacker;
        if (att === undefined || att.IsNull() || att.GetTeamNumber() === parent.GetTeamNumber()) return;
        if (parent.PassivesDisabled()) {
            this.triggerOverload(now);
            return;
        }
        if (now - this.lastPhysHitAt < 0.08) return;
        this.lastPhysHitAt = now;
        this.physHitCount += 1;
        if (this.physHitCount >= ep("ARCANE_DAMPEN", "attacksToOverload")) {
            this.triggerOverload(now);
        }
    }
    OnIntervalThink(): void {
        if (!IsServer()) return;
        this.breakCheckQueued = false;
        const parent = this.GetParent();
        if (parent.IsNull() || !parent.IsAlive()) {
            this.spherePfx = destroyAndClearParticle(this.spherePfx);
            this.StartIntervalThink(-1);
            return;
        }
        const now = GameRules.GetGameTime();
        if (this.overloadUntil > 0) {
            if (now < this.overloadUntil) {
                this.StartIntervalThink(math.max(0.03, this.overloadUntil - now));
                return;
            }
            if (!parent.PassivesDisabled()) {
                this.overloadUntil = -10;
                const idx = this.trackedDrEntIdx >= 0 ? this.trackedDrEntIdx : Soa.uEntIdx(parent);
                Soa.setUnitDrBuffBitByIdx(idx, Soa.UNIT_DR_BIT_ARCANE_DAMPEN, true);
                this.attachSpherePfx(parent);
                this.StartIntervalThink(-1);
            } else {
                // Keep a slow fallback only while Break outlasts the overload window;
                // ON_MODIFIER_REMOVED also wakes us immediately when Break clears.
                this.StartIntervalThink(0.5);
            }
            return;
        }
        if (parent.PassivesDisabled() && isEdictCombatActive()) {
            this.triggerOverload(now);
        } else {
            this.StartIntervalThink(-1);
        }
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.StartIntervalThink(-1);
        this.breakCheckQueued = false;
        const idx = this.trackedDrEntIdx >= 0 ? this.trackedDrEntIdx : Soa.uEntIdx(this.GetParent());
        Soa.setUnitDrBuffBitByIdx(idx, Soa.UNIT_DR_BIT_ARCANE_DAMPEN, false);
        const map = getEdictRuntimeState().arcaneDampenByEntIdx;
        if (idx >= 0 && map[idx] === this) {
            map[idx] = undefined;
        }
        maybeReleaseModChangeWatcher(this.eventHost);
        this.eventHost = undefined;
        this.trackedDrEntIdx = -1;
        this.spherePfx = destroyAndClearParticle(this.spherePfx);
        const hub = getServerEventHub();
        if (hub !== undefined) {
            hub.unsubscribeMod(this.GetParent(), this);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return EDA.incomingDmgFuncs();
    }
    GetModifierIncomingDamage_Percentage(event?: ModifierAttackEvent): number {
        if (!IsServer() || event === undefined) return 0;
        if (event.damage_type !== DamageTypes.MAGICAL) return 0;
        if (GameRules.GetGameTime() < this.overloadUntil) return 0;
        const flags = getBridgedIncomingDmgFlags(event.damage_flags);
        if ((flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0) return 0;
        const parent = this.GetParent();
        if (parent.IsNull()) return 0;
        if (parent.PassivesDisabled()) {
            if (isEdictCombatActive()) this.queueBreakCheck();
            return 0;
        }

        const reduction = EDICT_PARAMS_GEN.ARCANE_DAMPEN.magicDamageReductionPct;
        return Soa.computeDagAdditiveDrPct(
            parent,
            Soa.UNIT_DR_BIT_ARCANE_DAMPEN,
            reduction,
            reduction,
            true,
            Soa.MAX_COMBINED_DAG_DR_PCT,
            event.damage_type,
            event.inflictor,
            event.attacker,
        );
    }
}

// =============================================================================
// E05: KEEP_OUT (远距壁垒 — >600u DR, <=350u close-range Kiss-Curse +15% dmg)
// =============================================================================
@registerModifier(MOD_FILE)
export class modifier_ot_keep_out extends BaseModifier {
    private trackedDrEntIdx = -1;

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "arc_warden_magnetic_field";
    }
    OnCreated(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        this.trackedDrEntIdx = Soa.uEntIdx(parent);
        Soa.setUnitDrBuffBitByIdx(this.trackedDrEntIdx, Soa.UNIT_DR_BIT_KEEP_OUT, true);
        if (Soa.isTrueLeaderOrBoss(parent) || Soa.hasEntFlag(parent, UnitFlag.IS_CAPTAIN)) {
            const rng = ep("KEEP_OUT", "range");
            const field = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_arc_warden/arc_warden_magnetic.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                parent,
            );
            ParticleManager.SetParticleControl(field, 1, Vector(rng, 0, 0));
            this.AddParticle(field, true, false, -1, false, false);
        }
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        const idx = this.trackedDrEntIdx >= 0 ? this.trackedDrEntIdx : Soa.uEntIdx(this.GetParent());
        Soa.setUnitDrBuffBitByIdx(idx, Soa.UNIT_DR_BIT_KEEP_OUT, false);
        this.trackedDrEntIdx = -1;
    }
    DeclareFunctions(): ModifierFunction[] {
        return EDA.incomingDmgFuncs();
    }
    public getRawKeepOutDrPct(attacker?: CDOTA_BaseNPC): number {
        if (!IsServer()) return 0;
        const parent = this.GetParent();
        if (parent.IsNull() || parent.PassivesDisabled()) return 0;
        if (attacker !== undefined) {
            if (attacker.IsNull()) return 0;
            const att = resolveProxyToCommander(attacker);
            const aPos = att.GetAbsOrigin();
            const pPos = parent.GetAbsOrigin();
            const dx = aPos.x - pPos.x;
            const dy = aPos.y - pPos.y;
            const farRng = ep("KEEP_OUT", "range");
            if (dx * dx + dy * dy <= farRng * farRng) return 0;
        }
        return ep("KEEP_OUT", "damageReductionPct");
    }
    GetModifierIncomingDamage_Percentage(event?: ModifierAttackEvent): number {
        if (!IsServer() || event === undefined) return 0;
        const parent = this.GetParent();
        if (parent.IsNull()) return 0;
        const flags = getBridgedIncomingDmgFlags(event.damage_flags);
        if ((flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0) return 0;
        const rawAtt = event.attacker;
        if (rawAtt === undefined || rawAtt.IsNull()) return 0;
        const att = resolveProxyToCommander(rawAtt);
        const aPos = att.GetAbsOrigin();
        const pPos = parent.GetAbsOrigin();
        const dx = aPos.x - pPos.x;
        const dy = aPos.y - pPos.y;
        const dSq = dx * dx + dy * dy;

        const closeRng = ep("KEEP_OUT", "closeRange");
        if (dSq <= closeRng * closeRng) {
            return ep("KEEP_OUT", "closeVulnPct");
        }
        if (parent.PassivesDisabled()) return 0;
        const rng = ep("KEEP_OUT", "range");
        if (dSq <= rng * rng) return 0;
        const raw = ep("KEEP_OUT", "damageReductionPct");
        return Soa.computeDagAdditiveDrPct(
            parent,
            Soa.UNIT_DR_BIT_KEEP_OUT,
            raw,
            raw,
            event.damage_type === DamageTypes.MAGICAL,
            Soa.MAX_COMBINED_DAG_DR_PCT,
            event.damage_type,
            event.inflictor,
            rawAtt,
        );
    }
}

// =============================================================================
// E06: VAMPIRIC. One fixed claim window per carrier, even under very high attack speed.
// =============================================================================
@registerModifier(MOD_FILE)
export class modifier_ot_vampiric extends BaseModifier {
    private readonly healing = new HealCredit(this);
    private bank = 0;
    private deadline = 0;
    private combo = 0;
    private commander?: CDOTA_BaseNPC;
    private claimPfx?: ParticleID;

    IsHidden(): boolean { return false; }
    IsPurgable(): boolean { return false; }
    GetTexture(): string { return "leoric_lifesteal_aura"; }
    OnCreated(): void {
        if (!IsServer()) return;
        this.commander = resolveMainCommander();
        const hub = getServerEventHub();
        if (hub) {
            hub.subscribeSource(this.GetParent(), "ON_TAKEDAMAGE", this, this.onDealDamage, false, true);
            // Listen on the attacker so switching targets actually resets consecutive hits.
            if (this.commander) hub.subscribeSource(this.commander, "ON_ATTACK_LANDED", this, this.onReturnHit);
        }
    }
    private onDealDamage(event: ModifierInstanceEvent): void {
        if (!IsServer() || !isEdictCombatActive() || event.damage_category !== DamageCategory.ATTACK ||
            event.no_attack_cooldown || (event.damage ?? 0) <= 0 ||
            (getBridgedIncomingDmgFlags(event.damage_flags) & (DamageFlag.HPLOSS | DamageFlag.REFLECTION)) !== 0) return;
        const parent = this.GetParent();
        const cmd = this.commander;
        if (!cmd || event.unit !== cmd || !isCombatActiveEdictUnit(cmd) || !isCombatActiveEdictUnit(parent) ||
            parent.PassivesDisabled() || isSuppressedByDormantOrPatrol(parent)) return;
        const now = GameRules.GetGameTime();
        if (this.bank > 0 && now >= this.deadline) this.settle(false);
        const limit = cmd.GetMaxHealth() * ep("VAMPIRIC", "maxStoredHpPct") * 0.01;
        if (this.bank >= limit) return;
        const amount = event.damage * ep("VAMPIRIC", "lifestealPct") * 0.01;
        const actual = hasIceBlastHealBlock(parent) ? 0 : hasPoisonOrHealCut(parent)
            ? event.damage * ep("VAMPIRIC", "poisonLifestealPct") * 0.01 : amount;
        const remaining = limit - this.bank;
        const accepted = math.min(remaining, actual);
        const prevented = math.min(remaining, amount) - accepted;
        if (prevented > 0) creditEdictHealCutBlocked(cmd, prevented);
        if (accepted <= 0) return;
        if (this.bank <= 0) {
            const duration = ep("VAMPIRIC", "claimSec");
            this.deadline = now + duration;
            this.combo = 0;
            this.SetStackCount(ep("VAMPIRIC", "claimHits"));
            this.claimPfx = ParticleManager.CreateParticle(
                "particles/items_fx/aura_vlads.vpcf", ParticleAttachment.ABSORIGIN_FOLLOW, parent,
            );
            this.StartIntervalThink(duration);
        }
        this.bank += accepted;
    }
    private onReturnHit(hit: ModifierAttackEvent): void {
        if (!IsServer() || this.bank <= 0 || !isCommanderBasicHit(hit)) return;
        if (GameRules.GetGameTime() >= this.deadline) {
            this.settle(false);
            return;
        }
        this.combo = hit.target === this.GetParent() ? this.combo + 1 : 0;
        const left = ep("VAMPIRIC", "claimHits") - this.combo;
        if (left <= 0) this.settle(true);
        else {
            this.SetStackCount(left);
            this.updateClaimFocus();
        }
    }
    OnIntervalThink(): void {
        if (!IsServer()) return;
        this.settle(false);
    }
    private updateClaimFocus(): void {
        const idx = Soa.uEntIdx(this.GetParent());
        if (idx >= 0) UnitStateSoA.edictClaimUntil[idx] = this.combo > 0 ? this.deadline : 0;
    }
    private settle(claimed: boolean): void {
        const amount = this.bank;
        this.bank = 0;
        this.combo = 0;
        this.updateClaimFocus();
        this.SetStackCount(0);
        this.StartIntervalThink(-1);
        this.claimPfx = destroyAndClearParticle(this.claimPfx);
        const parent = this.GetParent();
        const cmd = this.commander;
        if (amount <= 0 || !cmd || cmd !== resolveMainCommander() || !isEdictCombatActive() ||
            isVoidRuptureSuppressedByRout() || !isCombatActiveEdictUnit(parent) || !isCombatActiveEdictUnit(cmd)) return;
        const recipient = claimed ? cmd : parent;
        if (hasIceBlastHealBlock(recipient)) {
            if (!claimed) creditEdictHealCutBlocked(cmd, amount);
            return;
        }
        this.healing.heal(recipient, amount, undefined, undefined, true);
        const now = GameRules.GetGameTime();
        const rt = getEdictRuntimeState();
        if (now - rt.lastGlobalVampFxAt >= 0.25 && canSpawnEdictFx()) {
            rt.lastGlobalVampFxAt = now;
            const fx = ParticleManager.CreateParticle(
                "particles/generic_gameplay/generic_lifesteal.vpcf", ParticleAttachment.ABSORIGIN_FOLLOW, recipient,
            );
            ParticleManager.ReleaseParticleIndex(fx);
        }
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.combo = 0;
        this.updateClaimFocus();
        this.StartIntervalThink(-1);
        this.claimPfx = destroyAndClearParticle(this.claimPfx);
        const hub = getServerEventHub();
        if (hub) {
            hub.unsubscribeMod(this.GetParent(), this);
            if (this.commander) hub.unsubscribeMod(this.commander, this);
        }
    }
}

// =============================================================================
// E07: ENRAGE. A purgable charge counter with one pending attack result at most.
// =============================================================================
@registerModifier(MOD_FILE)
export class modifier_ot_enrage_purge_canary extends OtHiddenModifier {
    IsPurgable(): boolean { return true; }
    OnDestroy(): void {
        if (!IsServer() || !isEdictCombatActive()) return;
        const parent = this.GetParent();
        if (!isCombatActiveEdictUnit(parent) || hasEntityNoDrawLease(parent, "dead_corpse")) return;
        const enrage = parent.FindModifierByName(modifier_ot_enrage.name) as modifier_ot_enrage | undefined;
        if (enrage && !enrage.IsNull() && enrage.GetStackCount() > 0) enrage.clearCharge();
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_enrage extends BaseModifier {
    private armedPfx?: ParticleID;
    private damageRecord = -1;
    private damageAt = -10;
    private pendingRecord = -1;
    private pendingAt = -10;
    private pendingTarget?: CDOTA_BaseNPC;

    IsHidden(): boolean { return false; }
    IsPurgable(): boolean { return false; }
    GetTexture(): string { return "ursa_enrage"; }
    DeclareFunctions(): ModifierFunction[] { return EDA.enrageFuncs(); }
    OnCreated(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        const hub = getServerEventHub();
        if (hub) {
            hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onLanded);
            hub.subscribeSource(parent, "ON_TAKEDAMAGE", this, this.onDamage, false, true);
        }
        this.StartIntervalThink(ep("ENRAGE", "intervalSec"));
    }
    private validCarrier(): boolean {
        const parent = this.GetParent();
        return isEdictCombatActive() && !isVoidRuptureSuppressedByRout() && isCombatActiveEdictUnit(parent) &&
            !isSuppressedByDormantOrPatrol(parent) && !isPrepEliteActiveAggroBlocked(parent) && !parent.PassivesDisabled();
    }
    OnIntervalThink(): void {
        if (!IsServer()) return;
        if (this.pendingTarget) {
            const cmd = this.pendingTarget;
            this.pendingTarget = undefined;
            this.StartIntervalThink(ep("ENRAGE", "intervalSec"));
            if (!this.validCarrier() || !isCombatActiveEdictUnit(cmd) || cmd !== resolveMainCommander()) return;
            // ON_ATTACK_LANDED alone does not distinguish an absorbed blow. The hub
            // delivers positive damage only. Reconcile both event orders next frame.
            const landed = math.abs(this.pendingAt - this.damageAt) <= 0.06 &&
                (this.pendingRecord < 0 || this.damageRecord < 0 || this.pendingRecord === this.damageRecord);
            this.damageAt = -10;
            this.impact(cmd, landed);
            return;
        }
        if (!this.validCarrier()) return;
        const parent = this.GetParent();
        const max = ep("ENRAGE", "maxStacks");
        const charges = this.GetStackCount();
        if (charges >= max) return;
        this.SetStackCount(charges + 1);
        if (!parent.HasModifier(modifier_ot_enrage_purge_canary.name)) {
            modifier_ot_enrage_purge_canary.apply(parent, parent, undefined, {});
        }
        if (charges + 1 >= max) {
            this.armedPfx = ParticleManager.CreateParticle(
                "particles/generic_gameplay/rune_haste_owner.vpcf", ParticleAttachment.ABSORIGIN_FOLLOW, parent,
            );
            emitEdictSound("Rune.Haste", parent);
        }
    }
    public clearCharge(): void {
        this.SetStackCount(0);
        this.armedPfx = destroyAndClearParticle(this.armedPfx);
    }
    private consume(event: ModifierAttackEvent): boolean {
        if (event.attacker !== this.GetParent() || event.no_attack_cooldown || this.pendingTarget ||
            this.GetStackCount() < ep("ENRAGE", "maxStacks") || event.target !== resolveMainCommander() ||
            !isCombatActiveEdictUnit(event.target) || !this.validCarrier()) return false;
        this.clearCharge();
        this.GetParent().RemoveModifierByName(modifier_ot_enrage_purge_canary.name);
        return true;
    }
    OnAttackFail(event: ModifierAttackEvent): void {
        if (IsServer() && this.consume(event)) this.impact(event.target, false);
    }
    private onLanded(event: ModifierAttackEvent): void {
        if (!IsServer() || !this.consume(event)) return;
        this.pendingTarget = event.target;
        this.pendingAt = GameRules.GetGameTime();
        this.pendingRecord = event.record ?? -1;
        this.StartIntervalThink(0.03);
    }
    private onDamage(event: ModifierInstanceEvent): void {
        if (!IsServer() || event.damage_category !== DamageCategory.ATTACK || event.no_attack_cooldown ||
            event.unit !== resolveMainCommander() || (event.damage ?? 0) <= 0 ||
            (getBridgedIncomingDmgFlags(event.damage_flags) & (DamageFlag.HPLOSS | DamageFlag.REFLECTION)) !== 0) return;
        const record = event.record ?? -1;
        if (this.pendingTarget && record >= 0 && this.pendingRecord >= 0 && record !== this.pendingRecord) return;
        this.damageRecord = record;
        this.damageAt = GameRules.GetGameTime();
    }
    private impact(cmd: CDOTA_BaseNPC, landed: boolean): void {
        const parent = this.GetParent();
        const victim = landed ? cmd : parent;
        const damage = landed
            ? ep("ENRAGE", "heavyDamage") + cmd.GetMaxHealth() * ep("ENRAGE", "heavyHpPct") * 0.01
            : math.min(ep("ENRAGE", "backlashCap"), parent.GetMaxHealth() * ep("ENRAGE", "backlashHpPct") * 0.01);
        if (canSpawnEdictFx()) {
            const fx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_abaddon/abaddon_aphotic_shield_explosion.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW, victim,
            );
            ParticleManager.ReleaseParticleIndex(fx);
        }
        applyEdictDamageWithFlags(
            landed ? parent : cmd, victim, damage, landed ? DamageTypes.PHYSICAL : DamageTypes.MAGICAL,
            (DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL) as DamageFlag,
            undefined, "edict_enrage",
        );
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.StartIntervalThink(-1);
        this.pendingTarget = undefined;
        this.clearCharge();
        const parent = this.GetParent();
        if (!parent.IsNull()) parent.RemoveModifierByName(modifier_ot_enrage_purge_canary.name);
        getServerEventHub()?.unsubscribeMod(parent, this);
    }
}

// =============================================================================
// E09: PHASE_AEGIS (相位灵壳 — barrier + tactical blink + Phase Burnout shatter)
// =============================================================================
@registerModifier(MOD_FILE)
export class modifier_ot_phase_burnout extends BaseModifier {
    private rootPfx?: ParticleID;

    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "void_spirit_resonant_pulse";
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return EDA.phaseBurnoutStates();
    }
    DeclareFunctions(): ModifierFunction[] {
        return EDA.incomingDmgFuncs();
    }
    GetModifierIncomingDamage_Percentage(): number {
        return ep("PHASE_AEGIS", "burnoutVulnPct");
    }
    OnCreated(): void {
        if (!IsServer()) return;
        this.rootPfx = ParticleManager.CreateParticle(
            "particles/items3_fx/gleipnir_root.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            this.GetParent(),
        );
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.rootPfx = destroyAndClearParticle(this.rootPfx);
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_phase_aegis extends EncounterBarrier {
    private shieldPfx?: ParticleID;
    private blinkCdUntil = -10;
    private pendingBlink = false;
    private blinkAwayFromX = 0;
    private blinkAwayFromY = 0;

    IsHidden(): boolean {
        return this.amount <= 0;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "void_spirit_resonant_pulse";
    }
    resetCapacity(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        const maxHp = parent.GetMaxHealth();
        const capacity = math.max(ep("PHASE_AEGIS", "barrierFloor"), maxHp * ep("PHASE_AEGIS", "barrierMaxHpPct") * 0.01);
        this.setAmount(capacity, capacity);
    }
    override OnCreated(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        super.OnCreated();
        this.resetCapacity();
        this.blinkCdUntil = -10;
        this.pendingBlink = false;
        this.shieldPfx = destroyAndClearParticle(this.shieldPfx);
        this.shieldPfx = ParticleManager.CreateParticle(
            "particles/units/heroes/hero_void_spirit/pulse/void_spirit_pulse_shield.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            parent,
        );
        ParticleManager.SetParticleControl(this.shieldPfx, 1, Vector(105, 1, 1));
    }
    OnIntervalThink(): void {
        if (!IsServer()) return;
        this.StartIntervalThink(-1);
        if (!this.pendingBlink) return;
        this.pendingBlink = false;
        const parent = this.GetParent();
        if (parent.IsNull() || !parent.IsAlive() || this.amount <= 0 || !isEdictCombatActive()) {
            return;
        }
        if (
            isRootedOrTethered(parent) ||
            parent.IsStunned() ||
            parent.IsHexed() ||
            parent.IsCurrentlyHorizontalMotionControlled()
        ) {
            return;
        }
        const cur = parent.GetAbsOrigin();
        let dx = cur.x - this.blinkAwayFromX;
        let dy = cur.y - this.blinkAwayFromY;
        const len = math.sqrt(dx * dx + dy * dy);
        if (len > 1e-3) {
            dx /= len;
            dy /= len;
        } else {
            const fwd = parent.GetForwardVector();
            dx = -fwd.x;
            dy = -fwd.y;
        }
        const baseBlinkDist = ep("PHASE_AEGIS", "blinkDist");
        const dest = findWalkableArenaPos(cur, dx, dy, baseBlinkDist, parent, 140);
        if (dest === cur) return;
        this.blinkCdUntil = GameRules.GetGameTime() + ep("PHASE_AEGIS", "blinkCooldownSec");
        if (canSpawnEdictFx()) {
            const sfx = ParticleManager.CreateParticle(
                "particles/items3_fx/blink_arcane_start.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(sfx, 0, cur);
            ParticleManager.ReleaseParticleIndex(sfx);
        }
        FindClearSpaceForUnit(parent, dest, true);
        if (canSpawnEdictFx()) {
            const efx = ParticleManager.CreateParticle(
                "particles/items3_fx/blink_arcane_end.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                parent,
            );
            ParticleManager.ReleaseParticleIndex(efx);
        }
        emitEdictSound("DOTA_Item.BlinkDagger.Activate", parent);
    }
    OnDestroy(): void {
        super.OnDestroy();
        if (!IsServer()) return;
        this.StartIntervalThink(-1);
        this.pendingBlink = false;
        this.shieldPfx = destroyAndClearParticle(this.shieldPfx);
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return this.amount > 0 ? EDA.phaseAegisStatesActive() : EDA.emptyStates;
    }
    DeclareFunctions(): ModifierFunction[] {
        return EDA.phaseAegisFuncs();
    }
    GetModifierIncomingDamageConstant(event?: ModifierAttackEvent): number {
        if (!IsServer()) {
            const cur = math.max(0, this.amount);
            if ((event as { report_max?: boolean | number } | undefined)?.report_max) {
                return math.max(cur, this.maximumAmount);
            }
            return cur;
        }
        if (event === undefined) return 0;
        if ((getBridgedIncomingDmgFlags(event.damage_flags) & DamageFlag.HPLOSS) !== 0) return 0;
        const stack = this.amount;
        const dmg = event.damage ?? 0;
        if (stack <= 0 || dmg <= 0) return 0;

        const parent = this.GetParent();
        const now = GameRules.GetGameTime();
        if (
            !this.pendingBlink &&
            now >= this.blinkCdUntil &&
            !parent.IsNull() &&
            parent.IsAlive() &&
            event.attacker !== undefined &&
            !event.attacker.IsNull() &&
            !isSuppressedByDormantOrPatrol(parent) &&
            !isRootedOrTethered(parent) &&
            !parent.IsStunned() &&
            !parent.IsHexed() &&
            !parent.IsCurrentlyHorizontalMotionControlled()
        ) {
            const att = resolveProxyToCommander(event.attacker);
            if (!att.IsNull() && att !== parent && att.GetTeamNumber() !== parent.GetTeamNumber()) {
                const aPos = att.GetAbsOrigin();
                const pPos = parent.GetAbsOrigin();
                const dx = aPos.x - pPos.x;
                const dy = aPos.y - pPos.y;
                const trigR = ep("PHASE_AEGIS", "blinkTriggerRange");
                if (dx * dx + dy * dy < trigR * trigR) {
                    this.pendingBlink = true;
                    this.blinkAwayFromX = aPos.x;
                    this.blinkAwayFromY = aPos.y;
                    this.StartIntervalThink(0.03);
                }
            }
        }
        const absorbed = math.min(stack, dmg);
        const next = stack - absorbed;
        if (next <= 0) {
            this.setAmount(0);
            this.pendingBlink = false;
            this.shieldPfx = destroyAndClearParticle(this.shieldPfx);
            emitEdictSound("Item.LotusOrb.Destroy", parent);
            const burnoutSec = ep("PHASE_AEGIS", "burnoutRootSec");
            if (burnoutSec > 0 && !parent.IsNull() && parent.IsAlive()) {
                modifier_ot_phase_burnout.apply(parent, parent, undefined, { duration: burnoutSec });
            }
            this.Destroy();
        } else {
            this.setAmount(next);
        }
        return -absorbed;
    }
}
