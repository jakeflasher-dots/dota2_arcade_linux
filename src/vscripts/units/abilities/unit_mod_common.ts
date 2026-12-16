import { BaseModifier } from "../../lib/dota_ts_adapter";
import type { UnitAmountModifier } from "../../shared/amount_modifier";
import { requireNativeStat, validateProjectedHealth } from "../../shared/native_stat";
import { UNIT_COMBAT } from "../../shared/client_modifier_tuning_generated";
import {
    MAX_COMBINED_DAG_DR_PCT,
    UNIT_DR_BIT_ARCANE_DAMPEN,
    UNIT_DR_BIT_DIR_BULWARK,
    UNIT_DR_BIT_EDICT_AURAS,
    UNIT_DR_BIT_GLACIAL_FROST,
    UNIT_DR_BIT_KEEP_OUT,
    UNIT_DR_BIT_OBSIDIAN_DISDAIN,
    UnitFlag,
    UnitStateSoA,
    computeDagAdditiveDrPct,
    hasEntFlag,
    hasUnitFlag,
    setEntFlag,
    setUnitDrBuffBit,
    setUnitDrBuffBitByIdx,
    uEntIdx,
} from "../../core/unit_state_soa";
import type { UnitAbilitySpec } from "units/data/ability_specs";

/**
 * Tier-0 shared state, ability-spec box, spatial queries, piercing ring, summon/prop helpers,
 * and base modifier classes shared between the server and client.
 */

interface UnitCommonEventHubBridge {
    isUnitInActiveCombat(u: CDOTA_BaseNPC | undefined, allowDead?: boolean): boolean;
    getUnitAoESaturationWeight(u: CDOTA_BaseNPC | undefined): number;
    computeTierAoEMultiplier(
        victim: CDOTA_BaseNPC | undefined,
        weightedN: number,
        fullKnee?: number,
        minMult?: number,
    ): number;
    unsubscribeMod(unit: CDOTA_BaseNPC | undefined, mod: CDOTA_Buff | undefined): void;
    trackCombatSummon(unit: CDOTA_BaseNPC | undefined, team?: DotaTeam): void;
}

const commonSrv = {
    specsLoaded: false,
    abilitySpecsMap: undefined as Readonly<Record<string, UnitAbilitySpec>> | undefined,
    hubLoaded: false,
    eventHub: undefined as UnitCommonEventHubBridge | undefined,
    noDrawLoaded: false,
    noDrawLease: undefined as
        | {
              acquireNoDraw(ent: CBaseEntity | undefined, reason: string): void;
              releaseNoDraw(ent: CBaseEntity | undefined, reason: string): void;
          }
        | undefined,
    iausLoaded: false,
    queryEnemiesFromSpatialCache: undefined as
        | ((
              team: DotaTeam,
              x: number,
              y: number,
              radius: number,
              out: CDOTA_BaseNPC[],
              heroEligibleOnly?: boolean,
          ) => boolean)
        | undefined,
    hasOtherEnemyNearFromSpatialCache: undefined as
        | ((
              team: DotaTeam,
              x: number,
              y: number,
              radius: number,
              excludeEntIdx: number,
          ) => boolean | undefined)
        | undefined,
};

function srvRequire<T>(this: void, modName: string): T {
    return require(modName) as T;
}

function ensureSpatialCacheBridge(): void {
    if (!IsServer() || commonSrv.iausLoaded) {
        return;
    }
    commonSrv.iausLoaded = true;
    const m = srvRequire<{
        queryEnemiesInRadiusFromSpatialCache?: typeof commonSrv.queryEnemiesFromSpatialCache;
        hasOtherEnemyNearInSpatialCache?: typeof commonSrv.hasOtherEnemyNearFromSpatialCache;
    }>("units.ai.iaus_core");
    if (typeof m.queryEnemiesInRadiusFromSpatialCache === "function") {
        commonSrv.queryEnemiesFromSpatialCache = m.queryEnemiesInRadiusFromSpatialCache;
    }
    if (typeof m.hasOtherEnemyNearInSpatialCache === "function") {
        commonSrv.hasOtherEnemyNearFromSpatialCache = m.hasOtherEnemyNearInSpatialCache;
    }
}

function getSpatialCacheQueryFn() {
    if (commonSrv.queryEnemiesFromSpatialCache === undefined) {
        ensureSpatialCacheBridge();
    }
    return commonSrv.queryEnemiesFromSpatialCache;
}

function getSpatialCacheNeighborProbeFn() {
    if (commonSrv.hasOtherEnemyNearFromSpatialCache === undefined) {
        ensureSpatialCacheBridge();
    }
    return commonSrv.hasOtherEnemyNearFromSpatialCache;
}

function getServerAbilitySpecs(): Readonly<Record<string, UnitAbilitySpec>> | undefined {
    if (commonSrv.abilitySpecsMap !== undefined) {
        return commonSrv.abilitySpecsMap;
    }
    if (!IsServer() || commonSrv.specsLoaded) {
        return undefined;
    }
    commonSrv.specsLoaded = true;
    commonSrv.abilitySpecsMap = srvRequire<{
        UNIT_ABILITY_SPECS?: Readonly<Record<string, UnitAbilitySpec>>;
    }>("units.data.ability_specs").UNIT_ABILITY_SPECS;
    return commonSrv.abilitySpecsMap;
}

function getServerEventHub(): UnitCommonEventHubBridge | undefined {
    if (commonSrv.eventHub !== undefined) {
        return commonSrv.eventHub;
    }
    if (!IsServer() || commonSrv.hubLoaded) {
        return undefined;
    }
    commonSrv.hubLoaded = true;
    commonSrv.eventHub = srvRequire<{
        UnitEventHub?: UnitCommonEventHubBridge;
    }>("units.combat_event_hub").UnitEventHub;
    return commonSrv.eventHub;
}

export function setUnitAbilitySpecsMap(nextSpecs: Readonly<Record<string, UnitAbilitySpec>>): void {
    commonSrv.abilitySpecsMap = nextSpecs;
    commonSrv.specsLoaded = true;
}

export function getUnitAbilitySpec(abName: string | undefined): UnitAbilitySpec | undefined {
    if (abName === undefined || abName === "") {
        return undefined;
    }
    const specs = getServerAbilitySpecs();
    return specs !== undefined ? specs[abName] : undefined;
}

export function sv(ability: CDOTABaseAbility | undefined, key: string, fallback = 0): number {
    if (ability === undefined || ability.IsNull()) {
        return fallback;
    }
    const specs = getServerAbilitySpecs();
    const spec = specs !== undefined ? specs[ability.GetAbilityName()] : undefined;
    if (spec !== undefined) {
        const val = spec.vals[key];
        return val !== undefined ? val : fallback;
    }
    const kvVal = ability.GetSpecialValueFor(key);
    return kvVal ?? fallback;
}

export function resolveModAbName(mod: BaseModifier & { abName?: string }): string {
    const ab = mod.GetAbility();
    if (ab !== undefined && !ab.IsNull()) {
        const nm = ab.GetAbilityName();
        if (nm !== "") {
            mod.abName = nm;
            return nm;
        }
    }
    return mod.abName ?? "";
}

export const MAX_COMBINED_ADDITIVE_DR_PCT = MAX_COMBINED_DAG_DR_PCT;

export {
    MAX_COMBINED_DAG_DR_PCT,
    UNIT_DR_BIT_ARCANE_DAMPEN,
    UNIT_DR_BIT_DIR_BULWARK,
    UNIT_DR_BIT_EDICT_AURAS,
    UNIT_DR_BIT_GLACIAL_FROST,
    UNIT_DR_BIT_KEEP_OUT,
    UNIT_DR_BIT_OBSIDIAN_DISDAIN,
    computeDagAdditiveDrPct,
    setUnitDrBuffBit,
    setUnitDrBuffBitByIdx,
};

export function svMod(mod: BaseModifier & { abName?: string }, key: string, fallback = 0): number {
    const nm = resolveModAbName(mod);
    if (nm !== "") {
        const specs = getServerAbilitySpecs();
        const spec = specs !== undefined ? specs[nm] : undefined;
        if (spec !== undefined) {
            const val = spec.vals[key];
            return val !== undefined ? val : fallback;
        }
    }
    return sv(mod.GetAbility(), key, fallback);
}

const EMPTY_UNITS: CDOTA_BaseNPC[] = [];
export const EMPTY_FUNCS: ModifierFunction[] = [];
export const EMPTY_MODIFIER_STATE: Partial<Record<ModifierState, boolean>> = {};

export function isPeaceOrStandbyUnit(u: CDOTA_BaseNPC | undefined): boolean {
    const eIdx = uEntIdx(u);
    if (eIdx < 0 || u === undefined) {
        return true;
    }
    if (hasUnitFlag(eIdx, UnitFlag.DEFEATED | UnitFlag.BANISHED)) {
        return true;
    }
    if (u.GetTeamNumber() === DotaTeam.BADGUYS) {
        return false;
    }
    return (UnitStateSoA.peaceStandbyCount[eIdx] ?? 0) > 0;
}

export function findUnitEnemies(caster: CDOTA_BaseNPC | undefined, center: Vector, radius: number): CDOTA_BaseNPC[] {
    if (!IsServer() || caster === undefined || caster.IsNull() || radius <= 0) {
        return EMPTY_UNITS;
    }
    const team = caster.GetTeamNumber();
    if (
        (team === DotaTeam.GOODGUYS || team === DotaTeam.BADGUYS) &&
        (globalThis as { __otCombatActive?: boolean }).__otCombatActive === true
    ) {
        const querySpatial = getSpatialCacheQueryFn();
        if (querySpatial !== undefined) {
            const out: CDOTA_BaseNPC[] = [];
            if (querySpatial(team, center.x, center.y, radius, out, false)) {
                for (let i = out.length - 1; i >= 0; i--) {
                    const u = out[i];
                    if (
                        isPeaceOrStandbyUnit(u) ||
                        u.IsBuilding() ||
                        u.IsMagicImmune() ||
                        hasEntFlag(u, UnitFlag.COSMETIC_PROP | UnitFlag.OMG_PROXY)
                    ) {
                        table.remove(out, i + 1);
                    }
                }
                return out;
            }
        }
    }
    const raw = FindUnitsInRadius(
        team,
        center,
        undefined,
        radius,
        UnitTargetTeam.ENEMY,
        UnitTargetType.HERO + UnitTargetType.BASIC,
        UnitTargetFlags.NONE,
        FindOrder.ANY,
        false,
    );
    for (let i = raw.length - 1; i >= 0; i--) {
        if (isPeaceOrStandbyUnit(raw[i])) {
            table.remove(raw, i + 1);
        }
    }
    return raw;
}

/** Zero-allocation check for whether any enemy other than `excludeUnit` is within `radius` of `center`. */
export function hasOtherUnitEnemyNear(
    caster: CDOTA_BaseNPC | undefined,
    center: Vector,
    radius: number,
    excludeUnit: CDOTA_BaseNPC | undefined,
): boolean {
    if (!IsServer() || caster === undefined || caster.IsNull() || radius <= 0) {
        return false;
    }
    const team = caster.GetTeamNumber();
    if (
        (team === DotaTeam.GOODGUYS || team === DotaTeam.BADGUYS) &&
        (globalThis as { __otCombatActive?: boolean }).__otCombatActive === true
    ) {
        const probeFn = getSpatialCacheNeighborProbeFn();
        if (probeFn !== undefined) {
            const res = probeFn(team, center.x, center.y, radius, uEntIdx(excludeUnit));
            if (res !== undefined) {
                return res;
            }
        }
    }
    const raw = FindUnitsInRadius(
        team,
        center,
        undefined,
        radius,
        UnitTargetTeam.ENEMY,
        UnitTargetType.HERO + UnitTargetType.BASIC,
        UnitTargetFlags.NONE,
        FindOrder.ANY,
        false,
    );
    for (let i = 0; i < raw.length; i++) {
        const u = raw[i];
        if (u !== undefined && u !== excludeUnit && !isPeaceOrStandbyUnit(u)) {
            return true;
        }
    }
    return false;
}

export function findUnitAllies(caster: CDOTA_BaseNPC | undefined, center: Vector, radius: number): CDOTA_BaseNPC[] {
    if (!IsServer() || caster === undefined || caster.IsNull() || radius <= 0) {
        return EMPTY_UNITS;
    }
    const raw = FindUnitsInRadius(
        caster.GetTeamNumber(),
        center,
        undefined,
        radius,
        UnitTargetTeam.FRIENDLY,
        UnitTargetType.HERO + UnitTargetType.BASIC,
        UnitTargetFlags.NONE,
        FindOrder.ANY,
        false,
    );
    for (let i = raw.length - 1; i >= 0; i--) {
        if (isPeaceOrStandbyUnit(raw[i])) {
            table.remove(raw, i + 1);
        }
    }
    return raw;
}

export function clearScratch<T>(arr: T[]): void {
    while (arr.length > 0) {
        arr.pop();
    }
}

export function aimDir2D(caster: CDOTA_BaseNPC, cpos: Vector, targetPos: Vector): Vector {
    const dx = targetPos.x - cpos.x;
    const dy = targetPos.y - cpos.y;
    const len = math.sqrt(dx * dx + dy * dy);
    if (len < 10) {
        return caster.GetForwardVector();
    }
    return Vector(dx / len, dy / len, 0);
}

export function dist2D(a: Vector, b: Vector): number {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    return math.sqrt(dx * dx + dy * dy);
}

export function applyUnitSlow(
    caster: CDOTA_BaseNPC,
    target: CDOTA_BaseNPC,
    ability: CDOTABaseAbility | undefined,
    duration: number,
    slowPct: number,
): void {
    if (duration <= 0 || slowPct <= 0 || target.IsNull() || !target.IsAlive() || isPeaceOrStandbyUnit(target)) {
        return;
    }
    const sm = target.AddNewModifier(caster, ability, "mod_ot_u_generic_slow", { duration });
    if (sm !== undefined && !sm.IsNull()) {
        (sm as UnitAmountModifier).setAmount(slowPct);
    }
}

export function isValidAttackProc(
    u: CDOTA_BaseNPC | undefined,
    tgt: CDOTA_BaseNPC | undefined,
    ab: CDOTABaseAbility | undefined,
    checkPassive = true,
    requireTargetAlive = false,
    requireAbility = true,
    requireUnitAlive = true,
): tgt is CDOTA_BaseNPC {
    const hub = getServerEventHub();
    if (
        hub === undefined ||
        u === undefined ||
        u.IsNull() ||
        (requireUnitAlive && !u.IsAlive()) ||
        !hub.isUnitInActiveCombat(u, !requireUnitAlive) ||
        (checkPassive && u.PassivesDisabled()) ||
        (requireAbility && (ab === undefined || ab.IsNull())) ||
        tgt === undefined ||
        tgt.IsNull() ||
        (requireTargetAlive && !tgt.IsAlive()) ||
        isPeaceOrStandbyUnit(tgt) ||
        tgt.GetTeamNumber() === u.GetTeamNumber()
    ) {
        return false;
    }
    return true;
}

export interface UnitPiercingRing {
    slot: number;
    gen: number;
    alloc(ttlSec: number): void;
    recordHit(slot: number, gen: number, target: CDOTA_BaseNPC, fullKnee?: number, minMult?: number): number;
}

export function createPiercingRing(cap: number): UnitPiercingRing {
    const effCap = typeof IsServer === "function" && IsServer() ? cap : 0;
    const slots: Array<{ weightedHits: number; gen: number; expiresAt: number }> = [];
    for (let i = 0; i < effCap; i++) {
        slots.push({ weightedHits: 0, gen: 0, expiresAt: -1 });
    }
    let cursor = 0;
    let nextGen = 1;
    const ring: UnitPiercingRing = {
        slot: 0,
        gen: 0,
        alloc(ttlSec: number): void {
            if (effCap <= 0) {
                return;
            }
            const now = GameRules.GetGameTime();
            let chosen = -1;
            for (let step = 0; step < effCap; step++) {
                const idx = (cursor + step) % effCap;
                if (now > slots[idx].expiresAt) {
                    chosen = idx;
                    break;
                }
            }
            if (chosen < 0) {
                chosen = cursor;
            }
            cursor = (chosen + 1) % effCap;
            const gen = nextGen;
            nextGen = (gen % 1000000) + 1;
            const slotObj = slots[chosen];
            slotObj.weightedHits = 0.0;
            slotObj.gen = gen;
            slotObj.expiresAt = now + math.max(0.5, ttlSec);
            ring.slot = chosen;
            ring.gen = gen;
        },
        recordHit(slot: number, gen: number, target: CDOTA_BaseNPC, fullKnee = 5, minMult = 0.30): number {
            if (slot < 0 || slot >= effCap || gen <= 0) {
                return 1.0;
            }
            const hub = getServerEventHub();
            if (hub === undefined) {
                return 1.0;
            }
            const s = slots[slot];
            if (s.gen !== gen || GameRules.GetGameTime() > s.expiresAt) {
                return 1.0;
            }
            s.weightedHits += hub.getUnitAoESaturationWeight(target);
            return hub.computeTierAoEMultiplier(target, s.weightedHits, fullKnee, minMult);
        },
    };
    return ring;
}

export const sharedPiercingRing = createPiercingRing(128);

export class UnitHiddenPassiveModifier extends BaseModifier {
    declare abName?: string;
    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.MULTIPLE + ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
    }
    OnDestroy(): void {
        if (IsServer()) {
            getServerEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }
}

export class UnitAuraEmitterModifier extends UnitHiddenPassiveModifier {
    IsAura(): boolean {
        if (!IsServer()) {
            return true;
        }
        const p = this.GetParent();
        if (
            p === undefined ||
            p.IsNull() ||
            !p.IsAlive() ||
            p.PassivesDisabled() ||
            isPeaceOrStandbyUnit(p)
        ) {
            return false;
        }
        if ((globalThis as { __otCombatActive?: boolean }).__otCombatActive !== true) {
            return false;
        }
        return true;
    }
    GetAuraRadius(): number {
        return svMod(this, "radius", 850);
    }
    GetAuraSearchTeam(): UnitTargetTeam {
        return UnitTargetTeam.FRIENDLY;
    }
    GetAuraSearchType(): UnitTargetType {
        return UnitTargetType.HERO + UnitTargetType.BASIC;
    }
    GetAuraEntityReject(ent: CDOTA_BaseNPC): boolean {
        if (!IsServer() || ent === undefined || ent.IsNull()) {
            return false;
        }
        return isPeaceOrStandbyUnit(ent);
    }
}

export const EF_NODRAW_MOD = 32;

export interface UnitNightPredatorRuntimeSpec {
    dayRig: string;
    dayProps: CBaseEntity[];
    nightRig: string;
    nightW: readonly string[];
    tint?: readonly [number, number, number];
}

export const NS_FALLBACK_WEARABLE_MAP: Readonly<Record<string, string>> = {
    "models/heroes/nightstalker/nightstalker_wings.vmdl": "models/heroes/nightstalker/nightstalker_wings_night.vmdl",
    "models/heroes/nightstalker/nightstalker_tail.vmdl": "models/heroes/nightstalker/nightstalker_tail_night.vmdl",
    "models/heroes/nightstalker/nightstalker_legarmor.vmdl": "models/heroes/nightstalker/nightstalker_legarmor_night.vmdl",
    "models/items/nightstalker/black_nihility/black_nihility_arms.vmdl": "models/items/nightstalker/black_nihility/black_nihility_night_arms.vmdl",
    "models/items/nightstalker/black_nihility/black_nihility_back.vmdl": "models/items/nightstalker/black_nihility/black_nihility_night_back.vmdl",
    "models/items/nightstalker/black_nihility/black_nihility_head.vmdl": "models/items/nightstalker/black_nihility/black_nihility_night_head.vmdl",
    "models/items/nightstalker/black_nihility/black_nihility_legs.vmdl": "models/items/nightstalker/black_nihility/black_nihility_night_legs.vmdl",
    "models/items/nightstalker/black_nihility/black_nihility_tail.vmdl": "models/items/nightstalker/black_nihility/black_nihility_night_tail.vmdl",
    "models/items/nightstalker/darkness_wailing_arms/darkness_wailing_arms.vmdl": "models/items/nightstalker/darkness_wailing_arms/darkness_wailing_arms_night.vmdl",
    "models/items/nightstalker/darkness_wailing_back/darkness_wailing_back.vmdl": "models/items/nightstalker/darkness_wailing_back/darkness_wailing_back_night.vmdl",
    "models/items/nightstalker/darkness_wailing_head/darkness_wailing_head.vmdl": "models/items/nightstalker/darkness_wailing_head/darkness_wailing_head_night.vmdl",
    "models/items/nightstalker/darkness_wailing_legs/darkness_wailing_legs.vmdl": "models/items/nightstalker/darkness_wailing_legs/darkness_wailing_legs_night.vmdl",
    "models/items/nightstalker/darkness_wailing_tail/darkness_wailing_tail.vmdl": "models/items/nightstalker/darkness_wailing_tail/darkness_wailing_tail_night.vmdl",
    "models/items/nightstalker/dusk_reaper_arms/dusk_reaper_arms.vmdl": "models/items/nightstalker/dusk_reaper_arms/dusk_reaper_arms_night.vmdl",
    "models/items/nightstalker/dusk_reaper_back/dusk_reaper_back.vmdl": "models/items/nightstalker/dusk_reaper_back/dusk_reaper_back_night.vmdl",
    "models/items/nightstalker/dusk_reaper_head/dusk_reaper_head.vmdl": "models/items/nightstalker/dusk_reaper_head/dusk_reaper_head_night.vmdl",
    "models/items/nightstalker/dusk_reaper_legs/dusk_reaper_legs.vmdl": "models/items/nightstalker/dusk_reaper_legs/dusk_reaper_legs_night.vmdl",
    "models/items/nightstalker/dusk_reaper_tail/dusk_reaper_tail.vmdl": "models/items/nightstalker/dusk_reaper_tail/dusk_reaper_tail_night.vmdl",
    "models/items/nightstalker/endless_nightmare_arms/endless_nightmare_arms.vmdl": "models/items/nightstalker/endless_nightmare_arms/endless_nightmare_arms_night.vmdl",
    "models/items/nightstalker/endless_nightmare_arms_v2/endless_nightmare_arms_v2.vmdl": "models/items/nightstalker/endless_nightmare_arms_v2/endless_nightmare_arms_v2_night.vmdl",
    "models/items/nightstalker/endless_nightmare_back/endless_nightmare_back.vmdl": "models/items/nightstalker/endless_nightmare_back/endless_nightmare_back_night.vmdl",
    "models/items/nightstalker/endless_nightmare_back_v2/endless_nightmare_back_v2.vmdl": "models/items/nightstalker/endless_nightmare_back_v2/endless_nightmare_back_v2_night.vmdl",
    "models/items/nightstalker/endless_nightmare_head_v2/endless_nightmare_head_v2.vmdl": "models/items/nightstalker/endless_nightmare_head_v2/endless_nightmare_head_v2_night.vmdl",
    "models/items/nightstalker/endless_nightmare_head_v3/endless_nightmare_head_v3.vmdl": "models/items/nightstalker/endless_nightmare_head_v3/endless_nightmare_head_v3_night.vmdl",
    "models/items/nightstalker/endless_nightmare_legs/endless_nightmare_legs.vmdl": "models/items/nightstalker/endless_nightmare_legs/endless_nightmare_legs_night.vmdl",
    "models/items/nightstalker/endless_nightmare_legs_v2/endless_nightmare_legs_v2.vmdl": "models/items/nightstalker/endless_nightmare_legs_v2/endless_nightmare_legs_v2_night.vmdl",
    "models/items/nightstalker/endless_nightmare_tail/endless_nightmare_tail.vmdl": "models/items/nightstalker/endless_nightmare_tail/endless_nightmare_tail_night.vmdl",
    "models/items/nightstalker/evil_eyednightstalker_arms/evil_eyednightstalker_arms.vmdl": "models/items/nightstalker/evil_eyednightstalker_arms/evil_eyednightstalker_arms_night.vmdl",
    "models/items/nightstalker/evil_eyednightstalker_back/evil_eyednightstalker_back.vmdl": "models/items/nightstalker/evil_eyednightstalker_back/evil_eyednightstalker_back_night.vmdl",
    "models/items/nightstalker/evil_eyednightstalker_head/evil_eyednightstalker_head.vmdl": "models/items/nightstalker/evil_eyednightstalker_head/evil_eyednightstalker_head_night.vmdl",
    "models/items/nightstalker/evil_eyednightstalker_legs/evil_eyednightstalker_legs.vmdl": "models/items/nightstalker/evil_eyednightstalker_legs/evil_eyednightstalker_legs_night.vmdl",
    "models/items/nightstalker/evil_eyednightstalker_tail/evil_eyednightstalker_tail.vmdl": "models/items/nightstalker/evil_eyednightstalker_tail/evil_eyednightstalker_tail_night.vmdl",
    "models/items/nightstalker/nightstalker_night_slaughter_arms/nightstalker_night_slaughter_arms.vmdl": "models/items/nightstalker/nightstalker_night_slaughter_arms/nightstalker_night_slaughter_arms_night.vmdl",
    "models/items/nightstalker/nightstalker_night_slaughter_back/nightstalker_night_slaughter_back.vmdl": "models/items/nightstalker/nightstalker_night_slaughter_back/nightstalker_night_slaughter_back_night.vmdl",
    "models/items/nightstalker/nightstalker_night_slaughter_head/nightstalker_night_slaughter_head.vmdl": "models/items/nightstalker/nightstalker_night_slaughter_head/nightstalker_night_slaughter_head_night.vmdl",
    "models/items/nightstalker/nightstalker_night_slaughter_legs/nightstalker_night_slaughter_legs.vmdl": "models/items/nightstalker/nightstalker_night_slaughter_legs/nightstalker_night_slaughter_legs_night.vmdl",
    "models/items/nightstalker/nightstalker_night_slaughter_tail/nightstalker_night_slaughter_tail.vmdl": "models/items/nightstalker/nightstalker_night_slaughter_tail/nightstalker_night_slaughter_tail_night.vmdl",
    "models/items/nightstalker/noble_raiment_of_bloodlust_arms/noble_raiment_of_bloodlust_arms.vmdl": "models/items/nightstalker/noble_raiment_of_bloodlust_arms/noble_raiment_of_bloodlust_arms_night.vmdl",
    "models/items/nightstalker/noble_raiment_of_bloodlust_back/noble_raiment_of_bloodlust_back.vmdl": "models/items/nightstalker/noble_raiment_of_bloodlust_back/noble_raiment_of_bloodlust_back_night.vmdl",
    "models/items/nightstalker/noble_raiment_of_bloodlust_head/noble_raiment_of_bloodlust_head.vmdl": "models/items/nightstalker/noble_raiment_of_bloodlust_head/noble_raiment_of_bloodlust_head_night.vmdl",
    "models/items/nightstalker/noble_raiment_of_bloodlust_legs/noble_raiment_of_bloodlust_legs.vmdl": "models/items/nightstalker/noble_raiment_of_bloodlust_legs/noble_raiment_of_bloodlust_legs_night.vmdl",
    "models/items/nightstalker/noble_raiment_of_bloodlust_tail/noble_raiment_of_bloodlust_tail.vmdl": "models/items/nightstalker/noble_raiment_of_bloodlust_tail/noble_raiment_of_bloodlust_tail_night.vmdl",
    "models/items/nightstalker/ns_ti10_immortal_arms/ns_ti10_immortal_arms.vmdl": "models/items/nightstalker/ns_ti10_immortal_arms/ns_ti10_immortal_arms_night.vmdl",
    "models/items/nightstalker/ns_twilight_manticore_arms/ns_twilight_manticore_arms.vmdl": "models/items/nightstalker/ns_twilight_manticore_arms/ns_twilight_manticore_arms_night.vmdl",
    "models/items/nightstalker/ns_twilight_manticore_back/ns_twilight_manticore_back.vmdl": "models/items/nightstalker/ns_twilight_manticore_back/ns_twilight_manticore_back_night.vmdl",
    "models/items/nightstalker/ns_twilight_manticore_head/ns_twilight_manticore_head.vmdl": "models/items/nightstalker/ns_twilight_manticore_head/ns_twilight_manticore_head_night.vmdl",
    "models/items/nightstalker/ns_twilight_manticore_legs/ns_twilight_manticore_legs.vmdl": "models/items/nightstalker/ns_twilight_manticore_legs/ns_twilight_manticore_legs_night.vmdl",
    "models/items/nightstalker/ns_twilight_manticore_tail/ns_twilight_manticore_tail.vmdl": "models/items/nightstalker/ns_twilight_manticore_tail/ns_twilight_manticore_tail_night.vmdl",
    "models/items/nightstalker/shivering_souls_bracers/shivering_souls_bracers.vmdl": "models/items/nightstalker/shivering_souls_bracers/shivering_souls_bracers_night.vmdl",
    "models/items/nightstalker/shivering_souls_head/shivering_souls_head.vmdl": "models/items/nightstalker/shivering_souls_head/shivering_souls_head_night.vmdl",
    "models/items/nightstalker/shivering_souls_pants/shivering_souls_pants.vmdl": "models/items/nightstalker/shivering_souls_pants/shivering_souls_pants_night.vmdl",
    "models/items/nightstalker/shivering_souls_tail/shivering_souls_tail.vmdl": "models/items/nightstalker/shivering_souls_tail/shivering_souls_tail_night.vmdl",
    "models/items/nightstalker/shivering_souls_wings/shivering_souls_wings.vmdl": "models/items/nightstalker/shivering_souls_wings/shivering_souls_wings_night.vmdl",
};

export const DEFAULT_NS_NIGHT_WEARABLES: readonly string[] = [
    "models/heroes/nightstalker/nightstalker_wings_night.vmdl",
    "models/heroes/nightstalker/nightstalker_tail_night.vmdl",
    "models/heroes/nightstalker/nightstalker_legarmor_night.vmdl",
];

export function resolveSummonNpcName(preferred: string, fallback: string): string {
    if (typeof GetUnitKeyValuesByName === "function" && GetUnitKeyValuesByName(preferred) !== undefined) {
        return preferred;
    }
    return fallback;
}

export function spawnConfiguredCombatSummon(
    summoner: CDOTA_BaseNPC,
    owner: CDOTA_BaseNPC | undefined,
    ab: CDOTABaseAbility,
    npcName: string,
    spos: Vector,
    hp: number,
    dmg: number,
    dur: number,
    attackTarget: CDOTA_BaseNPC | undefined,
): CDOTA_BaseNPC | undefined {
    const team = summoner.GetTeamNumber();
    const unit = CreateUnitByName(npcName, spos, true, owner, owner, team);
    if (unit === undefined || unit.IsNull()) {
        return undefined;
    }
    const sumIdx = uEntIdx(summoner);
    const uIdx = uEntIdx(unit);
    const sumIsCmd = sumIdx >= 0 && hasUnitFlag(sumIdx, UnitFlag.IS_COMMANDER);
    if (sumIdx >= 0 && uIdx >= 0 && (sumIsCmd || hasUnitFlag(sumIdx, UnitFlag.COMMANDER_OWNED))) {
        setEntFlag(unit, UnitFlag.COMMANDER_OWNED, true);
    }
    getServerEventHub()?.trackCombatSummon(unit, team);
    validateProjectedHealth(hp, "summon health");
    unit.SetBaseMaxHealth(hp);
    unit.SetMaxHealth(hp);
    unit.SetHealth(hp);
    unit.SetBaseDamageMin(requireNativeStat(dmg - UNIT_COMBAT.summonSpread, "minimum summon attack"));
    unit.SetBaseDamageMax(requireNativeStat(dmg + UNIT_COMBAT.summonSpread, "maximum summon attack"));
    const pid = summoner.GetPlayerOwnerID();
    if (PlayerResource.IsValidPlayerID(pid) && summoner.IsControllableByAnyPlayer() && sumIsCmd) {
        unit.SetControllableByPlayer(pid, true);
    }
    unit.AddNewModifier(summoner, ab, "modifier_kill", { duration: dur });
    FindClearSpaceForUnit(unit, spos, true);
    if (attackTarget !== undefined) {
        unit.MoveToTargetToAttack(attackTarget);
    }
    return unit;
}

const tempPropSpawnKv = { model: "", origin: undefined as unknown as Vector };

function spawnTempPropSafe(this: void, mdl: string, origin: Vector): CBaseEntity | undefined {
    tempPropSpawnKv.model = mdl;
    tempPropSpawnKv.origin = origin;
    return SpawnEntityFromTableSynchronous("prop_dynamic", tempPropSpawnKv);
}

export function acquireUnitNoDraw(ent: CBaseEntity | undefined, reason: string): void {
    if (!IsServer() || ent === undefined || ent.IsNull()) {
        return;
    }
    if (!commonSrv.noDrawLoaded) {
        commonSrv.noDrawLoaded = true;
        const [ok, mod] = pcall(srvRequire, "core.nodraw_lease");
        if (ok && mod !== undefined) {
            commonSrv.noDrawLease = mod as typeof commonSrv.noDrawLease;
        }
    }
    const nd = commonSrv.noDrawLease;
    if (nd !== undefined) {
        nd.acquireNoDraw(ent, reason);
    }
}

export function releaseUnitNoDraw(ent: CBaseEntity | undefined, reason: string): void {
    if (!IsServer() || ent === undefined || ent.IsNull()) {
        return;
    }
    const nd = commonSrv.noDrawLease;
    if (nd !== undefined) {
        nd.releaseNoDraw(ent, reason);
    }
}

export function spawnBonemergedTempProp(
    parent: CDOTA_BaseNPC,
    mdl: string,
    tint?: readonly [number, number, number],
    _markCmdCosmetic = false,
): CBaseEntity | undefined {
    const [ok, prop] = pcall(spawnTempPropSafe, mdl, parent.GetAbsOrigin());
    if (ok && prop !== undefined && !prop.IsNull()) {
        setEntFlag(prop, UnitFlag.COSMETIC_PROP, true);
        prop.SetOwner(parent);
        prop.FollowEntity(parent, true);
        if (tint !== undefined) {
            (prop as CBaseAnimatingActivity).SetRenderColor(tint[0], tint[1], tint[2]);
        }
        return prop;
    }
    return undefined;
}
