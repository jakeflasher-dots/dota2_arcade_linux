import { BaseModifier, registerModifier } from "../lib/dota_ts_adapter";
import { bindCarrierModifier, unbindCarrierModifier } from "../shared/client_carrier_modifiers";
import { BAT_ENGINE_SAFETY_FLOOR } from "../shared/client_modifier_tuning_generated";
import { packTransmitterNumbers, unpackNumbers } from "../shared/number_wire";
import {
    UnitFlag,
    UnitFlag2,
    UnitStateSoA,
    clearUnitFlag,
    clearUnitFlag2,
    hasUnitFlag,
    hasUnitFlag2,
    markCommanderBatAdjustDirty,
    setUnitFlag,
    setUnitFlag2,
    uEntIdx,
} from "../core/unit_state_soa";
import {
    OtHiddenModifier,
    OtPermanentHiddenModifier,
    decPeaceStandbyCount,
    incPeaceStandbyCount,
    lazyConst,
} from "./ot_client_modifiers";

/**
 * Core Stat, Creep Combat Tuning, Facing, and Banishment modifiers
 * (`modifiers/ot_core_stat_modifiers.ts`).
 *
 * `IsServer()`-guarded lazy `nodraw_lease` loader ensures `0` server module imports when
 * C++ `LinkLuaModifier` replicates this file onto the Client Modifier VM.
 */

const MOD_FILE = "modifiers/ot_core_stat_modifiers.lua";

interface NoDrawLeaseModule {
    acquireNoDraw?: (ent: CBaseEntity | undefined, reason: string) => void;
    releaseNoDraw?: (ent: CBaseEntity | undefined, reason: string) => void;
}

interface TempAttrLedgerModule {
    syncTempAttrClientCarrier?: (unit: CDOTA_BaseNPC) => void;
}

function srvRequire<T>(modName: string): T {
    return require(modName) as T;
}

let cachedNoDrawMod: NoDrawLeaseModule | undefined;
let cachedTempAttrLedgerMod: TempAttrLedgerModule | undefined;

function getServerNoDrawLease(): NoDrawLeaseModule | undefined {
    if (!IsServer()) {
        return undefined;
    }
    if (cachedNoDrawMod === undefined) {
        cachedNoDrawMod = srvRequire<NoDrawLeaseModule>("core.nodraw_lease");
    }
    return cachedNoDrawMod;
}

function getServerTempAttrLedger(): TempAttrLedgerModule | undefined {
    if (!IsServer()) {
        return undefined;
    }
    if (cachedTempAttrLedgerMod === undefined) {
        cachedTempAttrLedgerMod = srvRequire<TempAttrLedgerModule>("core.temp_attr_ledger");
    }
    return cachedTempAttrLedgerMod;
}

const getBanishedStates = lazyConst<Partial<Record<ModifierState, boolean>>>(() => ({
    [ModifierState.INVULNERABLE]: true,
    [ModifierState.OUT_OF_GAME]: true,
    [ModifierState.STUNNED]: true,
    [ModifierState.SILENCED]: true,
    [ModifierState.DISARMED]: true,
    [ModifierState.NO_HEALTH_BAR]: true,
    [ModifierState.NO_UNIT_COLLISION]: true,
    [ModifierState.UNSELECTABLE]: true,
    [ModifierState.UNTARGETABLE]: true,
}));

const getBanishedFuncs = lazyConst<ModifierFunction[]>(() => [ModifierFunction.BONUS_VISION_PERCENTAGE]);

// `ON_TAKEDAMAGE` is intentionally omitted and routed through centralized `CombatDamageHub` (`SetDamageFilter`).
// 5-way aspect split (12 + 12 + 4 + 1 + 1 = 30 functions, 0 overlaps, 100% green bonus):
// - `modifier_ot_squad_stats`: 12 core combat/attribute functions (+ full cached fields/getters & txData for inspectors/Lua callers).
// - `modifier_ot_squad_caster_def`: 12 caster/defensive functions (attached only when any of the 12 is non-zero).
// - `modifier_ot_squad_range_util`: 4 range/utility functions (attached only when any of the 4 is non-zero; removes `GetAttackRange` O(N*M) crossing).
// - `modifier_ot_bat_adjust`: single-owner stacked `BASE_ATTACK_TIME_CONSTANT_ADJUST` aggregator (Forge + Butterfly + `fury_body`).
// - `modifier_ot_persistent_min_hp`: 1 `MIN_HEALTH` function (attached only on persistent real non-illusion heroes).
const getSquadStatCoreFuncs = lazyConst<ModifierFunction[]>(() => [
    ModifierFunction.HEALTH_BONUS,
    ModifierFunction.HEALTH_REGEN_CONSTANT,
    ModifierFunction.MANA_BONUS,
    ModifierFunction.MANA_REGEN_CONSTANT,
    ModifierFunction.PREATTACK_BONUS_DAMAGE,
    ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
    ModifierFunction.PHYSICAL_ARMOR_BONUS,
    ModifierFunction.STATS_STRENGTH_BONUS,
    ModifierFunction.STATS_AGILITY_BONUS,
    ModifierFunction.STATS_INTELLECT_BONUS,
    ModifierFunction.EVASION_CONSTANT,
    ModifierFunction.MOVESPEED_BONUS_CONSTANT,
]);

const getSquadCasterDefFuncs = lazyConst<ModifierFunction[]>(() => [
    ModifierFunction.EXTRA_HEALTH_PERCENTAGE,
    ModifierFunction.HEALTH_REGEN_PERCENTAGE,
    ModifierFunction.MAGICAL_RESISTANCE_BONUS,
    ModifierFunction.INCOMING_DAMAGE_PERCENTAGE,
    ModifierFunction.TOTALDAMAGEOUTGOING_PERCENTAGE,
    ModifierFunction.SPELL_AMPLIFY_PERCENTAGE,
    ModifierFunction.PHYSICAL_CONSTANT_BLOCK,
    ModifierFunction.COOLDOWN_PERCENTAGE,
    ModifierFunction.MANACOST_PERCENTAGE_STACKING,
    ModifierFunction.STATUS_RESISTANCE_STACKING,
    ModifierFunction.BUFF_AMPLIFICATION,
    ModifierFunction.STATUS_RESISTANCE_CASTER,
]);

const getSquadRangeUtilFuncs = lazyConst<ModifierFunction[]>(() => [
    ModifierFunction.ATTACK_RANGE_BONUS,
    ModifierFunction.MOVESPEED_MAX_BONUS_CONSTANT,
    ModifierFunction.AOE_BONUS_CONSTANT_STACKING,
    ModifierFunction.CAST_RANGE_BONUS_STACKING,
]);

const getBatAdjustFuncs = lazyConst<ModifierFunction[]>(() => [
    ModifierFunction.BASE_ATTACK_TIME_CONSTANT_ADJUST,
]);

const getPersistentMinHpFuncs = lazyConst<ModifierFunction[]>(() => [ModifierFunction.MIN_HEALTH]);

const getTempAttrScalingFuncs = lazyConst<ModifierFunction[]>(() => [ModifierFunction.SPELL_AMPLIFY_PERCENTAGE]);

const getCreepCombatTuningAsOnlyFuncs = lazyConst<ModifierFunction[]>(() => [
    ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
]);

const getCreepCombatTuningWithRangeFuncs = lazyConst<ModifierFunction[]>(() => [
    ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
    ModifierFunction.ATTACK_RANGE_BONUS,
]);

/**
 * Twist-free stationary facing (`server.dll` verified):
 * - `SetForwardVector` writes only `m_angRotation`; `StopFacing` only clears `loco+0xb1`.
 * - `Stop()` (`CDOTA_UnitNavigation::OnStop`) copies `loco->m_flDesiredYaw (+0xb4)` — `0°` East on spawn or stale
 *   combat yaw — into a `goalType = 6` hold-yaw goal, which `Navigation::Update` re-arms whenever it differs by `> 5°`,
 *   turning the unit back and writing networked `m_anglediff` -> client `pose_turn` torso/leg twist; it also restarts
 *   `ACT_DOTA_IDLE` from frame 0.
 * So: prime `FaceTowards(look)` (sets `+0xb4`) BEFORE any `Stop()`, re-assert after it, and never call `StopFacing()`
 * (one `0°`-diff `Locomotor_Yaw` tick zeroes `m_anglediff` and clears the hold goal). Only pass `issueStop = true` when
 * live combat/practice orders must be flushed; fresh/swapped Prep units have empty order queues.
 */
export function syncUnitStationaryFacing(
    unit: CDOTA_BaseNPC | undefined,
    forwardDir: Vector,
    origin?: Vector,
    idleAcquire = false,
    issueStop = false,
): void {
    if (!IsServer() || unit === undefined || unit.IsNull()) return;
    if (origin !== undefined) {
        unit.InterruptMotionControllers(true);
        unit.SetAbsOrigin(origin);
    }
    unit.SetIdleAcquire(idleAcquire);
    unit.SetForceAttackTarget(undefined);
    const base = origin ?? unit.GetAbsOrigin();
    const lookPos = Vector(base.x + forwardDir.x * 200, base.y + forwardDir.y * 200, base.z);
    if (unit.IsAlive()) {
        unit.FaceTowards(lookPos);
        if (issueStop) {
            unit.Stop();
            unit.FaceTowards(lookPos);
        }
    }
    unit.SetForwardVector(forwardDir);
}

/** `Stop()` with `FaceTowards` priming so the captured hold-yaw equals `faceDir` / current facing (no `pose_turn` twist). */
export function stopUnitKeepingFacing(unit: CDOTA_BaseNPC | undefined, faceDir?: Vector): void {
    if (!IsServer() || unit === undefined || unit.IsNull()) return;
    const fwd = faceDir ?? unit.GetForwardVector();
    const fl = math.sqrt(fwd.x * fwd.x + fwd.y * fwd.y);
    if (fl < 0.01 || !unit.IsAlive()) {
        unit.Stop();
        return;
    }
    const dir = Vector(fwd.x / fl, fwd.y / fl, 0);
    const o = unit.GetAbsOrigin();
    const lookPos = Vector(o.x + dir.x * 200, o.y + dir.y * 200, o.z);
    unit.FaceTowards(lookPos);
    unit.Stop();
    unit.FaceTowards(lookPos);
    unit.SetForwardVector(dir);
}

/** Banishes a defeated persistent unit at `1 HP` via ref-counted `nodraw_lease` while preserving entity, skills, and level. */
@registerModifier(MOD_FILE)
export class modifier_ot_banished extends OtHiddenModifier {
    private countedPeaceStandby = false;

    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.IGNORE_INVULNERABLE;
    }

    OnCreated(): void {
        if (IsServer()) {
            const p = this.GetParent();
            if (!this.countedPeaceStandby) {
                this.countedPeaceStandby = incPeaceStandbyCount(p);
            }
            const eIdx = uEntIdx(p);
            if (eIdx >= 0) {
                setUnitFlag(eIdx, UnitFlag.BANISHED);
            }
            const nd = getServerNoDrawLease();
            if (nd !== undefined && nd.acquireNoDraw !== undefined) nd.acquireNoDraw(p, "banished");
            stopUnitKeepingFacing(p);
        }
    }
    OnDestroy(): void {
        if (IsServer()) {
            const p = this.GetParent();
            const eIdx = uEntIdx(p);
            if (eIdx >= 0) {
                clearUnitFlag(eIdx, UnitFlag.BANISHED);
            }
            if (this.countedPeaceStandby) {
                this.countedPeaceStandby = false;
                decPeaceStandbyCount(p);
            }
            const nd = getServerNoDrawLease();
            if (nd !== undefined && nd.releaseNoDraw !== undefined) nd.releaseNoDraw(p, "banished");
        }
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return getBanishedStates();
    }
    DeclareFunctions(): ModifierFunction[] {
        return getBanishedFuncs();
    }
    GetBonusVisionPercentage(): number {
        return -100;
    }
}

/** Commit only when a spawn, promotion or equipment change updates the two values. */
@registerModifier(MOD_FILE)
export class modifier_ot_creep_combat_tuning extends OtHiddenModifier {
    private cachedAs = 0;
    private cachedRange = 0;

    OnCreated(): void {
        if (IsServer()) this.SetHasCustomTransmitterData(true);
    }
    commit(as: number, range: number): void {
        if (as === this.cachedAs && range === this.cachedRange) return;
        this.cachedAs = as;
        this.cachedRange = range;
        this.SendBuffRefreshToClients();
    }
    AddCustomTransmitterData(): { speed: number; range: number } {
        return packTransmitterNumbers({ speed: this.cachedAs, range: this.cachedRange });
    }
    HandleCustomTransmitterData(data: { speed: number; range: number }): void {
        data = unpackNumbers(data);
        this.cachedAs = data.speed;
        this.cachedRange = data.range;
    }
    DeclareFunctions(): ModifierFunction[] {
        return getCreepCombatTuningAsOnlyFuncs();
    }
    GetModifierAttackSpeedBonus_Constant(): number { return this.cachedAs; }
    GetModifierAttackRangeBonus(): number { return this.cachedRange; }
}

/** Range-bearing variant (`atkRangeBonus !== 0`): isolates C++ `O(N*M)` `GetAttackRange()` event-table evaluation strictly to units with non-zero range deltas. */
@registerModifier(MOD_FILE)
export class modifier_ot_creep_combat_tuning_range extends modifier_ot_creep_combat_tuning {
    override DeclareFunctions(): ModifierFunction[] {
        return getCreepCombatTuningWithRangeFuncs();
    }
}

export function findCreepCombatTuningModifier(unit: CDOTA_BaseNPC): CDOTA_Buff | undefined {
    const asOnly = unit.FindModifierByName(modifier_ot_creep_combat_tuning.name);
    if (asOnly !== undefined && !asOnly.IsNull()) return asOnly;
    const withRange = unit.FindModifierByName(modifier_ot_creep_combat_tuning_range.name);
    if (withRange !== undefined && !withRange.IsNull()) return withRange;
    return undefined;
}

export function removeCreepCombatTuningModifiers(unit: CDOTA_BaseNPC): void {
    const asOnly = unit.FindModifierByName(modifier_ot_creep_combat_tuning.name);
    if (asOnly !== undefined && !asOnly.IsNull()) asOnly.Destroy();
    const withRange = unit.FindModifierByName(modifier_ot_creep_combat_tuning_range.name);
    if (withRange !== undefined && !withRange.IsNull()) withRange.Destroy();
}

export function applyCreepCombatTuningModifier(
    unit: CDOTA_BaseNPC,
    asBonus: number,
    atkRangeBonus: number,
): void {
    if (!IsServer()) return;
    if (asBonus === 0 && atkRangeBonus === 0) {
        removeCreepCombatTuningModifiers(unit);
        return;
    }
    const wantRangeMod = atkRangeBonus !== 0;
    const keepCls = wantRangeMod ? modifier_ot_creep_combat_tuning_range : modifier_ot_creep_combat_tuning;
    const dropName = wantRangeMod ? modifier_ot_creep_combat_tuning.name : modifier_ot_creep_combat_tuning_range.name;
    const stale = unit.FindModifierByName(dropName);
    if (stale !== undefined && !stale.IsNull()) {
        stale.Destroy();
    }
    const existing = unit.FindModifierByName(keepCls.name);
    const mod =
        existing !== undefined && !existing.IsNull()
            ? existing
            : keepCls.apply(unit, unit, undefined, {});
    if (mod !== undefined && !mod.IsNull()) (mod as modifier_ot_creep_combat_tuning).commit(asBonus, atkRangeBonus);
}

export interface SquadStatParams {
    hp?: number;
    hpPct?: number;
    hpRegenFlat?: number;
    hpRegenPct?: number;
    mp?: number;
    manaRegenFlat?: number;
    atk?: number;
    as?: number;
    armor?: number;
    mr?: number;
    dr?: number;
    relicDr?: number;
    sp?: number;
    relicSp?: number;
    allDmgPct?: number;
    str?: number;
    agi?: number;
    int?: number;
    atkRange?: number;
    evasion?: number;
    relicEva?: number;
    physBlock?: number;
    msFlat?: number;
    msCapBonus?: number;
    cdrPct?: number;
    manaRedPct?: number;
    aoeBonus?: number;
    castRangeBonus?: number;
    statusResPct?: number;
    batAdjust?: number;
    buffAmpPct?: number;
    debuffAmpPct?: number;
}

export interface SquadStatsTxPayload {
    hp: number;
    hpPct: number;
    hreg: number;
    hpRegenPct: number;
    mp: number;
    mreg: number;
    atk: number;
    as: number;
    armor: number;
    mr: number;
    dr: number;
    sp: number;
    allDmg: number;
    str: number;
    agi: number;
    int: number;
    rng: number;
    eva: number;
    blk: number;
    ms: number;
    msCap: number;
    cdr: number;
    mred: number;
    aoe: number;
    crng: number;
    sr: number;
    batAdj: number;
    bamp: number;
    damp: number;
    cap: number;
    attrSp: number;
    mDr: number;
    mSp: number;
    mEva: number;
}

function destroyModifierByName(unit: CDOTA_BaseNPC, modName: string): void {
    const existing = unit.FindModifierByName(modName);
    if (existing !== undefined && !existing.IsNull()) {
        existing.Destroy();
    }
}

interface SquadCasterDefTxPayload {
    hpPct: number;
    hpRegenPct: number;
    mr: number;
    dr: number;
    allDmg: number;
    sp: number;
    blk: number;
    cdr: number;
    mred: number;
    sr: number;
    bamp: number;
    damp: number;
    mDr: number;
    mSp: number;
}

/** Conditional caster/defensive companion to `modifier_ot_squad_stats` (attached only when any of its 12 stats is non-zero). */
@registerModifier(MOD_FILE)
export class modifier_ot_squad_caster_def extends OtPermanentHiddenModifier {
    private hpPctBonus = 0;
    private hpRegenPctBonus = 0;
    private mrBonus = 0;
    private dmgReducPct = 0;
    private mutableDmgReducPct = 0;
    private allDmgPctBonus = 0;
    private totalSpellAmpPct = 0;
    private mutableSpellAmpPct = 0;
    private physBlockBonus = 0;
    private cdrPctBonus = 0;
    private manaRedPctBonus = 0;
    private statusResPctBonus = 0;
    private buffAmpPctBonus = 0;
    private debuffAmpPctBonus = 0;
    private txSynced = false;
    private readonly txData: SquadCasterDefTxPayload = {
        hpPct: 0,
        hpRegenPct: 0,
        mr: 0,
        dr: 0,
        allDmg: 0,
        sp: 0,
        blk: 0,
        cdr: 0,
        mred: 0,
        sr: 0,
        bamp: 0,
        damp: 0,
        mDr: 0,
        mSp: 0,
    };

    OnCreated(): void {
        if (IsServer()) {
            this.SetHasCustomTransmitterData(true);
        }
    }

    commit(
        hpPct: number,
        hpRegenPct: number,
        mr: number,
        dr: number,
        allDmg: number,
        totalSp: number,
        blk: number,
        cdr: number,
        mred: number,
        sr: number,
        bamp: number,
        damp: number,
        mutableDr = 0,
        mutableSp = 0,
    ): void {
        if (!IsServer()) return;
        const changed =
            !this.txSynced ||
            this.hpPctBonus !== hpPct ||
            this.hpRegenPctBonus !== hpRegenPct ||
            this.mrBonus !== mr ||
            this.dmgReducPct !== dr ||
            this.mutableDmgReducPct !== mutableDr ||
            this.allDmgPctBonus !== allDmg ||
            this.totalSpellAmpPct !== totalSp ||
            this.mutableSpellAmpPct !== mutableSp ||
            this.physBlockBonus !== blk ||
            this.cdrPctBonus !== cdr ||
            this.manaRedPctBonus !== mred ||
            this.statusResPctBonus !== sr ||
            this.buffAmpPctBonus !== bamp ||
            this.debuffAmpPctBonus !== damp;
        this.hpPctBonus = hpPct;
        this.hpRegenPctBonus = hpRegenPct;
        this.mrBonus = mr;
        this.dmgReducPct = dr;
        this.mutableDmgReducPct = mutableDr;
        this.allDmgPctBonus = allDmg;
        this.totalSpellAmpPct = totalSp;
        this.mutableSpellAmpPct = mutableSp;
        this.physBlockBonus = blk;
        this.cdrPctBonus = cdr;
        this.manaRedPctBonus = mred;
        this.statusResPctBonus = sr;
        this.buffAmpPctBonus = bamp;
        this.debuffAmpPctBonus = damp;
        if (changed) {
            this.txSynced = true;
            this.SendBuffRefreshToClients();
        }
    }

    AddCustomTransmitterData(): SquadCasterDefTxPayload {
        const tx = this.txData;
        tx.hpPct = this.hpPctBonus;
        tx.hpRegenPct = this.hpRegenPctBonus;
        tx.mr = this.mrBonus;
        tx.dr = this.dmgReducPct;
        tx.allDmg = this.allDmgPctBonus;
        tx.sp = this.totalSpellAmpPct;
        tx.blk = this.physBlockBonus;
        tx.cdr = this.cdrPctBonus;
        tx.mred = this.manaRedPctBonus;
        tx.sr = this.statusResPctBonus;
        tx.bamp = this.buffAmpPctBonus;
        tx.damp = this.debuffAmpPctBonus;
        tx.mDr = this.mutableDmgReducPct;
        tx.mSp = this.mutableSpellAmpPct;
        return packTransmitterNumbers(tx);
    }

    HandleCustomTransmitterData(data: Partial<SquadCasterDefTxPayload>): void {
        data = unpackNumbers(data);
        this.hpPctBonus = data.hpPct ?? 0;
        this.hpRegenPctBonus = data.hpRegenPct ?? 0;
        this.mrBonus = data.mr ?? 0;
        this.dmgReducPct = data.dr ?? 0;
        this.allDmgPctBonus = data.allDmg ?? 0;
        this.totalSpellAmpPct = data.sp ?? 0;
        this.physBlockBonus = data.blk ?? 0;
        this.cdrPctBonus = data.cdr ?? 0;
        this.manaRedPctBonus = data.mred ?? 0;
        this.statusResPctBonus = data.sr ?? 0;
        this.buffAmpPctBonus = data.bamp ?? 0;
        this.debuffAmpPctBonus = data.damp ?? 0;
        this.mutableDmgReducPct = data.mDr ?? 0;
        this.mutableSpellAmpPct = data.mSp ?? 0;
    }

    private isParentMuted(): boolean {
        const p = this.GetParent();
        return p !== undefined && !p.IsNull() && typeof p.IsMuted === "function" && p.IsMuted();
    }

    DeclareFunctions(): ModifierFunction[] {
        return getSquadCasterDefFuncs();
    }

    GetModifierExtraHealthPercentage(): number {
        return this.hpPctBonus ?? 0;
    }
    GetModifierHealthRegenPercentage(): number {
        return this.hpRegenPctBonus ?? 0;
    }
    GetModifierMagicalResistanceBonus(): number {
        return this.mrBonus ?? 0;
    }
    GetModifierIncomingDamage_Percentage(): number {
        const dr = this.dmgReducPct ?? 0;
        const mDr = this.mutableDmgReducPct ?? 0;
        const eff = mDr !== 0 && this.isParentMuted() ? dr - mDr : dr;
        return eff !== 0 ? -eff : 0;
    }
    GetModifierTotalDamageOutgoing_Percentage(): number {
        return this.allDmgPctBonus ?? 0;
    }
    GetModifierSpellAmplify_Percentage(): number {
        const sp = this.totalSpellAmpPct ?? 0;
        const mSp = this.mutableSpellAmpPct ?? 0;
        return mSp !== 0 && this.isParentMuted() ? sp - mSp : sp;
    }
    GetModifierPhysical_ConstantBlock(): number {
        return this.physBlockBonus ?? 0;
    }
    GetModifierPercentageCooldown(): number {
        return this.cdrPctBonus ?? 0;
    }
    GetModifierPercentageManacostStacking(): number {
        return this.manaRedPctBonus ?? 0;
    }
    GetModifierStatusResistanceStacking(): number {
        return this.statusResPctBonus ?? 0;
    }
    GetBuffAmplification(): void {
        return (this.buffAmpPctBonus ?? 0) as unknown as void;
    }
    GetModifierStatusResistanceCaster(): number {
        const d = this.debuffAmpPctBonus ?? 0;
        return d > 0 ? -d : 0;
    }
}

interface SquadRangeUtilTxPayload {
    rng: number;
    msCap: number;
    aoe: number;
    crng: number;
}

/** Conditional range/utility companion to `modifier_ot_squad_stats` (attached only when any of its 4 stats is non-zero). */
@registerModifier(MOD_FILE)
export class modifier_ot_squad_range_util extends OtPermanentHiddenModifier {
    private atkRangeBonus = 0;
    private msCapBonusVal = 0;
    private aoeBonusVal = 0;
    private castRangeBonusVal = 0;
    private txSynced = false;
    private readonly txData: SquadRangeUtilTxPayload = {
        rng: 0,
        msCap: 0,
        aoe: 0,
        crng: 0,
    };

    OnCreated(): void {
        if (IsServer()) {
            this.SetHasCustomTransmitterData(true);
        }
    }

    commit(rng: number, msCap: number, aoe: number, crng: number): void {
        if (!IsServer()) return;
        const changed =
            !this.txSynced ||
            this.atkRangeBonus !== rng ||
            this.msCapBonusVal !== msCap ||
            this.aoeBonusVal !== aoe ||
            this.castRangeBonusVal !== crng;
        this.atkRangeBonus = rng;
        this.msCapBonusVal = msCap;
        this.aoeBonusVal = aoe;
        this.castRangeBonusVal = crng;
        if (changed) {
            this.txSynced = true;
            this.SendBuffRefreshToClients();
        }
    }

    AddCustomTransmitterData(): SquadRangeUtilTxPayload {
        const tx = this.txData;
        tx.rng = this.atkRangeBonus;
        tx.msCap = this.msCapBonusVal;
        tx.aoe = this.aoeBonusVal;
        tx.crng = this.castRangeBonusVal;
        return packTransmitterNumbers(tx);
    }

    HandleCustomTransmitterData(data: Partial<SquadRangeUtilTxPayload>): void {
        data = unpackNumbers(data);
        this.atkRangeBonus = data.rng ?? 0;
        this.msCapBonusVal = data.msCap ?? 0;
        this.aoeBonusVal = data.aoe ?? 0;
        this.castRangeBonusVal = data.crng ?? 0;
    }

    DeclareFunctions(): ModifierFunction[] {
        return getSquadRangeUtilFuncs();
    }

    GetModifierAttackRangeBonus(): number {
        return this.atkRangeBonus ?? 0;
    }
    GetModifierMoveSpeedMax_BonusConstant(): number {
        return this.msCapBonusVal ?? 0;
    }
    GetModifierAoEBonusConstantStacking(): number {
        return this.aoeBonusVal ?? 0;
    }
    GetModifierCastRangeBonusStacking(): number {
        return this.castRangeBonusVal ?? 0;
    }
}

interface BatAdjustTxPayload {
    f: number;
    m: number;
}

/**
 * Single-owner stacked flat BAT adjuster (`MODIFIER_PROPERTY_BASE_ATTACK_TIME_CONSTANT_ADJUST`).
 *
 * Verified in Dota 2 7.42 `server.dll` (`0x1820601e0`, `0x181e33c60`) and `client.dll` (`0x181a6fb90`, `0x181915e00`):
 * 1. `GetBaseAttackTime(false)` computes `(effectiveBase - adjust) * pctMult` (`subss`), so POSITIVE values
 *    REDUCE BAT (faster attacks) and NEGATIVE values INCREASE BAT (slower attacks).
 * 2. Property `0x27` (`BASE_ATTACK_TIME_CONSTANT_ADJUST`) uses `GetHighestPriority` (NOT sum), so only one
 *    modifier per unit can supply flat BAT adjustment. Forge, Butterfly and Boss Relic `fury_body` register into
 *    `UnitStateSoA.batAdjustSources` and project their combined adjustment through this single modifier.
 */
@registerModifier(MOD_FILE)
export class modifier_ot_bat_adjust extends OtPermanentHiddenModifier {
    private fixedAdj = 0;
    private mutableAdj = 0;
    private txSynced = false;
    private readonly txData: BatAdjustTxPayload = { f: 0, m: 0 };

    OnCreated(): void {
        if (IsServer()) {
            this.SetHasCustomTransmitterData(true);
        }
    }

    commit(fixedAdj: number, mutableAdj: number): void {
        if (!IsServer()) return;
        const changed = !this.txSynced || this.fixedAdj !== fixedAdj || this.mutableAdj !== mutableAdj;
        this.fixedAdj = fixedAdj;
        this.mutableAdj = mutableAdj;
        if (changed) {
            this.txSynced = true;
            this.SendBuffRefreshToClients();
        }
    }

    AddCustomTransmitterData(): BatAdjustTxPayload {
        this.txData.f = this.fixedAdj;
        this.txData.m = this.mutableAdj;
        return packTransmitterNumbers(this.txData);
    }

    HandleCustomTransmitterData(data: Partial<BatAdjustTxPayload>): void {
        data = unpackNumbers(data);
        this.fixedAdj = data.f ?? 0;
        this.mutableAdj = data.m ?? 0;
    }

    GetPriority(): ModifierPriority {
        return ModifierPriority.ULTRA;
    }

    DeclareFunctions(): ModifierFunction[] {
        return getBatAdjustFuncs();
    }

    GetModifierBaseAttackTimeConstant_Adjust(): number {
        const p = this.GetParent();
        if (p === undefined || p.IsNull()) return 0;
        const muted = typeof p.IsMuted === "function" && p.IsMuted();
        const raw = muted ? this.fixedAdj : this.fixedAdj + this.mutableAdj;
        if (raw <= 0) return raw;
        let effBase =
            typeof p.GetBaseAttackTime === "function"
                ? (p as unknown as { GetBaseAttackTime(ignoreMods: boolean): number }).GetBaseAttackTime(true)
                : 1.7;
        if (
            typeof p.HasModifier === "function" &&
            (p.HasModifier("modifier_alchemist_chemical_rage") || p.HasModifier("modifier_snapfire_lil_shredder_buff"))
        ) {
            effBase = math.min(effBase, 1.0);
        }
        const maxSafe = math.max(0, effBase - BAT_ENGINE_SAFETY_FLOOR);
        return raw > maxSafe ? maxSafe : raw;
    }
}

/**
 * Register or update one modifier's flat BAT adjustment (positive = shorter BAT / faster attacks).
 * Aggregates all live grants in `UnitStateSoA.batAdjustSources` into the single `modifier_ot_bat_adjust`
 * carrier and destroys that carrier whenever the unit has no remaining BAT adjustments.
 */
export function setUnitBatAdjust(
    u: CDOTA_BaseNPC | undefined,
    source: CDOTA_Buff,
    amount: number,
    mutable: boolean,
): void {
    if (!IsServer() || u === undefined || u.IsNull()) return;
    const idx = uEntIdx(u);
    if (idx < 0) return;
    const remove = math.abs(amount) < 1e-6;
    let grants = UnitStateSoA.batAdjustSources[idx];
    if (!grants) {
        if (remove) return;
        grants = UnitStateSoA.batAdjustSources[idx] = [];
    }
    let found = false;
    let dirty = false;
    let write = 0;
    let fixedAdj = 0;
    let mutableAdj = 0;
    for (let i = 0; i < grants.length; i++) {
        const g = grants[i];
        if (g.source === source) {
            found = true;
            if (remove || g.amount !== amount || g.mutable !== mutable) dirty = true;
            if (remove) continue;
            g.amount = amount;
            g.mutable = mutable;
        } else if (g.source.IsNull()) {
            dirty = true;
            continue;
        }
        if (g.mutable) mutableAdj += g.amount;
        else fixedAdj += g.amount;
        grants[write++] = g;
    }
    while (grants.length > write) grants.pop();
    if (!found && !remove) {
        dirty = true;
        grants.push({ source, amount, mutable });
        if (mutable) mutableAdj += amount;
        else fixedAdj += amount;
    }
    if (dirty) markCommanderBatAdjustDirty(idx);
    if (math.abs(fixedAdj) < 1e-6) fixedAdj = 0;
    if (math.abs(mutableAdj) < 1e-6) mutableAdj = 0;
    if (grants.length === 0) {
        UnitStateSoA.batAdjustSources[idx] = undefined;
        destroyModifierByName(u, modifier_ot_bat_adjust.name);
        return;
    }
    if (fixedAdj === 0 && mutableAdj === 0) {
        destroyModifierByName(u, modifier_ot_bat_adjust.name);
        return;
    }
    const existing = u.FindModifierByName(modifier_ot_bat_adjust.name) as modifier_ot_bat_adjust | undefined;
    const mod =
        existing !== undefined && !existing.IsNull()
            ? existing
            : modifier_ot_bat_adjust.apply(u, u, undefined, {});
    if (mod !== undefined && !mod.IsNull()) {
        mod.commit(fixedAdj, mutableAdj);
    }
}

/** Persistent non-lethal protection (`MIN_HEALTH = 1`) attached only to persistent real non-illusion heroes (Commander). */
@registerModifier(MOD_FILE)
export class modifier_ot_persistent_min_hp extends OtPermanentHiddenModifier {
    private trackedEntIdx = -1;
    private isRealNonIllusionHero = false;
    private cachedAbRev = -1;
    private reincarnationAb?: CDOTABaseAbility;
    private vampiricSpiritAb?: CDOTABaseAbility;

    private syncWkAbilities(p: CDOTA_BaseNPC, eIdx: number): void {
        const revMap = (globalThis as unknown as { __otUnitAbilityRev?: Record<number, number> }).__otUnitAbilityRev;
        this.cachedAbRev = revMap !== undefined ? (revMap[eIdx] ?? 0) : 0;
        this.reincarnationAb = p.HasAbility("skeleton_king_reincarnation")
            ? p.FindAbilityByName("skeleton_king_reincarnation")
            : undefined;
        this.vampiricSpiritAb = p.HasAbility("skeleton_king_vampiric_spirit")
            ? p.FindAbilityByName("skeleton_king_vampiric_spirit")
            : undefined;
    }

    syncParentState(p: CDOTA_BaseNPC, eIdx: number): void {
        if (!IsServer()) return;
        this.trackedEntIdx = eIdx;
        this.isRealNonIllusionHero =
            typeof p.IsRealHero === "function" && p.IsRealHero() && !p.IsIllusion();
        if (eIdx >= 0) {
            this.syncWkAbilities(p, eIdx);
        } else {
            this.cachedAbRev = -1;
            this.reincarnationAb = undefined;
            this.vampiricSpiritAb = undefined;
        }
    }

    OnCreated(): void {
        if (!IsServer()) return;
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull()) {
            this.syncParentState(p, uEntIdx(p));
        }
    }

    OnDestroy(): void {
        if (!IsServer()) return;
        this.trackedEntIdx = -1;
        this.isRealNonIllusionHero = false;
        this.cachedAbRev = -1;
        this.reincarnationAb = undefined;
        this.vampiricSpiritAb = undefined;
    }

    DeclareFunctions(): ModifierFunction[] {
        return getPersistentMinHpFuncs();
    }

    GetMinHealth(): number {
        if (!IsServer()) return 0;
        const p = this.GetParent();
        if (p === undefined || p.IsNull()) return 0;
        const eIdx = this.trackedEntIdx >= 0 ? this.trackedEntIdx : (p.entindex() as number);
        if (eIdx < 0 || !hasUnitFlag(eIdx, UnitFlag.PERSISTENT)) return 0;
        const willReinc = (p as CDOTA_BaseNPC_Hero & { WillReincarnate?: () => boolean }).WillReincarnate;
        if (typeof willReinc === "function" && willReinc.call(p) === true) {
            return 0;
        }
        const revMap = (globalThis as unknown as { __otUnitAbilityRev?: Record<number, number> }).__otUnitAbilityRev;
        const abRev = revMap !== undefined ? (revMap[eIdx] ?? 0) : 0;
        if (abRev !== this.cachedAbRev) {
            this.syncWkAbilities(p, eIdx);
        }
        const reinc = this.reincarnationAb;
        if (
            reinc !== undefined &&
            !reinc.IsNull() &&
            reinc.GetLevel() > 0 &&
            reinc.IsActivated() &&
            reinc.IsCooldownReady() &&
            p.GetMana() >= reinc.GetManaCost(-1)
        ) {
            return 0;
        }
        if (this.isRealNonIllusionHero) {
            if (!p.HasModifier("modifier_skeleton_king_reincarnation_scepter_active")) {
                if (p.HasModifier("modifier_skeleton_king_reincarnation_scepter")) {
                    return 0;
                }
                const vs = this.vampiricSpiritAb;
                if (
                    vs !== undefined &&
                    !vs.IsNull() &&
                    !p.PassivesDisabled() &&
                    vs.GetLevel() > 0 &&
                    vs.IsActivated()
                ) {
                    return 0;
                }
            }
        }
        return 1;
    }
}

// Keep the full application in Lua. Passing the stat table to AddNewModifier
// would let an engine KeyValues conversion narrow the build before first use.
export function applySquadStats(unit: CDOTA_BaseNPC, stats: SquadStatParams): void {
    if (!IsServer() || unit.IsNull()) return;
    const cls = modifier_ot_squad_stats;
    const current = unit.FindModifierByName(cls.name) as modifier_ot_squad_stats | undefined;
    const mod = current && !current.IsNull() ? current : cls.apply(unit, unit, undefined, {});
    if (mod && !mod.IsNull()) mod.CommitStats(stats);
}

/** Squad and Body Forge visible core modifier (12 core combat/attribute callbacks; companion modifiers own caster/def, range/util, and persistent min-HP). */
@registerModifier(MOD_FILE)
export class modifier_ot_squad_stats extends BaseModifier {
    private hpBonus = 0;
    private hpPctBonus = 0;
    private hpRegenFlatBonus = 0;
    private hpRegenPctBonus = 0;
    private mpBonus = 0;
    private manaRegenFlatBonus = 0;
    private atkBonus = 0;
    private asBonus = 0;
    private armorBonus = 0;
    private mrBonus = 0;
    private dmgReducPct = 0;
    private mutableDmgReducPct = 0;
    private spellAmpPct = 0;
    private mutableSpellAmpPct = 0;
    private allDmgPctBonus = 0;
    private strBonus = 0;
    private agiBonus = 0;
    private intBonus = 0;
    private atkRangeBonus = 0;
    private evasionBonus = 0;
    private mutableEvasionBonus = 0;
    private physBlockBonus = 0;
    private msFlatBonus = 0;
    private msCapBonusVal = 0;
    private cdrPctBonus = 0;
    private manaRedPctBonus = 0;
    private aoeBonusVal = 0;
    private castRangeBonusVal = 0;
    private statusResPctBonus = 0;
    private batAdjust = 0;
    private buffAmpPctBonus = 0;
    private debuffAmpPctBonus = 0;
    private canAttack = true;
    private canMove = true;
    private attrSpellAmpPct = 0;
    private cachedHidden = true;
    private txSynced = false;
    private trackedEntIdx = -1;
    private readonly txData: SquadStatsTxPayload = {
        hp: 0,
        hpPct: 0,
        hreg: 0,
        hpRegenPct: 0,
        mp: 0,
        mreg: 0,
        atk: 0,
        as: 0,
        armor: 0,
        mr: 0,
        dr: 0,
        sp: 0,
        allDmg: 0,
        str: 0,
        agi: 0,
        int: 0,
        rng: 0,
        eva: 0,
        blk: 0,
        ms: 0,
        msCap: 0,
        cdr: 0,
        mred: 0,
        aoe: 0,
        crng: 0,
        sr: 0,
        batAdj: 0,
        bamp: 0,
        damp: 0,
        cap: 3,
        attrSp: 0,
        mDr: 0,
        mSp: 0,
        mEva: 0,
    };

    private hasAnyActiveBonus(): boolean {
        return (
            (this.hpBonus ?? 0) !== 0 ||
            (this.hpPctBonus ?? 0) !== 0 ||
            (this.hpRegenFlatBonus ?? 0) !== 0 ||
            (this.hpRegenPctBonus ?? 0) !== 0 ||
            (this.mpBonus ?? 0) !== 0 ||
            (this.manaRegenFlatBonus ?? 0) !== 0 ||
            (this.atkBonus ?? 0) !== 0 ||
            (this.asBonus ?? 0) !== 0 ||
            (this.armorBonus ?? 0) !== 0 ||
            (this.mrBonus ?? 0) !== 0 ||
            (this.dmgReducPct ?? 0) !== 0 ||
            (this.spellAmpPct ?? 0) !== 0 ||
            (this.attrSpellAmpPct ?? 0) !== 0 ||
            (this.allDmgPctBonus ?? 0) !== 0 ||
            (this.strBonus ?? 0) !== 0 ||
            (this.agiBonus ?? 0) !== 0 ||
            (this.intBonus ?? 0) !== 0 ||
            (this.atkRangeBonus ?? 0) !== 0 ||
            (this.evasionBonus ?? 0) !== 0 ||
            (this.physBlockBonus ?? 0) !== 0 ||
            (this.msFlatBonus ?? 0) !== 0 ||
            (this.msCapBonusVal ?? 0) !== 0 ||
            (this.cdrPctBonus ?? 0) !== 0 ||
            (this.manaRedPctBonus ?? 0) !== 0 ||
            (this.aoeBonusVal ?? 0) !== 0 ||
            (this.castRangeBonusVal ?? 0) !== 0 ||
            (this.statusResPctBonus ?? 0) !== 0 ||
            (this.batAdjust ?? 0) !== 0 ||
            (this.buffAmpPctBonus ?? 0) !== 0 ||
            (this.debuffAmpPctBonus ?? 0) !== 0
        );
    }

    IsHidden(): boolean {
        return this.cachedHidden !== false;
    }
    IsPurgable(): boolean {
        return false;
    }
    IsPermanent(): boolean {
        return true;
    }
    IsDebuff(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
    }
    GetTexture(): string {
        return "invoker_invoke";
    }

    private syncCompanionModifiers(p: CDOTA_BaseNPC, eIdx: number, isRealNonIllusionHero: boolean): void {
        const totalSpellAmp = this.spellAmpPct + this.attrSpellAmpPct;
        const needCasterDef =
            this.hpPctBonus !== 0 ||
            this.hpRegenPctBonus !== 0 ||
            this.mrBonus !== 0 ||
            this.dmgReducPct !== 0 ||
            this.allDmgPctBonus !== 0 ||
            totalSpellAmp !== 0 ||
            this.physBlockBonus !== 0 ||
            this.cdrPctBonus !== 0 ||
            this.manaRedPctBonus !== 0 ||
            this.statusResPctBonus !== 0 ||
            this.buffAmpPctBonus !== 0 ||
            this.debuffAmpPctBonus !== 0;
        if (needCasterDef) {
            const existing = p.FindModifierByName(modifier_ot_squad_caster_def.name) as
                | modifier_ot_squad_caster_def
                | undefined;
            const mod =
                existing !== undefined && !existing.IsNull()
                    ? existing
                    : modifier_ot_squad_caster_def.apply(p, p, undefined, {});
            if (mod !== undefined && !mod.IsNull()) {
                mod.commit(
                    this.hpPctBonus,
                    this.hpRegenPctBonus,
                    this.mrBonus,
                    this.dmgReducPct,
                    this.allDmgPctBonus,
                    totalSpellAmp,
                    this.physBlockBonus,
                    this.cdrPctBonus,
                    this.manaRedPctBonus,
                    this.statusResPctBonus,
                    this.buffAmpPctBonus,
                    this.debuffAmpPctBonus,
                    this.mutableDmgReducPct,
                    this.mutableSpellAmpPct,
                );
            }
        } else {
            destroyModifierByName(p, modifier_ot_squad_caster_def.name);
        }

        const effAtkRange = this.canAttack ? this.atkRangeBonus : 0;
        const effMsCap = this.canMove ? this.msCapBonusVal : 0;
        const effBatAdj = this.canAttack ? this.batAdjust : 0;
        const needRangeUtil =
            effAtkRange !== 0 ||
            effMsCap !== 0 ||
            this.aoeBonusVal !== 0 ||
            this.castRangeBonusVal !== 0;
        if (needRangeUtil) {
            const existing = p.FindModifierByName(modifier_ot_squad_range_util.name) as
                | modifier_ot_squad_range_util
                | undefined;
            const mod =
                existing !== undefined && !existing.IsNull()
                    ? existing
                    : modifier_ot_squad_range_util.apply(p, p, undefined, {});
            if (mod !== undefined && !mod.IsNull()) {
                mod.commit(effAtkRange, effMsCap, this.aoeBonusVal, this.castRangeBonusVal);
            }
        } else {
            destroyModifierByName(p, modifier_ot_squad_range_util.name);
        }
        setUnitBatAdjust(p, this, effBatAdj, false);

        const needMinHp = eIdx >= 0 && hasUnitFlag(eIdx, UnitFlag.PERSISTENT) && isRealNonIllusionHero;
        if (needMinHp) {
            const existing = p.FindModifierByName(modifier_ot_persistent_min_hp.name) as
                | modifier_ot_persistent_min_hp
                | undefined;
            const mod =
                existing !== undefined && !existing.IsNull()
                    ? existing
                    : modifier_ot_persistent_min_hp.apply(p, p, undefined, {});
            if (mod !== undefined && !mod.IsNull()) {
                mod.syncParentState(p, eIdx);
            }
        } else {
            destroyModifierByName(p, modifier_ot_persistent_min_hp.name);
        }
    }

    OnCreated(): void {
        if (IsServer()) {
            this.SetHasCustomTransmitterData(true);
        }
    }

    OnDestroy(): void {
        if (!IsServer()) return;
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull()) {
            destroyModifierByName(p, modifier_ot_squad_caster_def.name);
            destroyModifierByName(p, modifier_ot_squad_range_util.name);
            destroyModifierByName(p, modifier_ot_persistent_min_hp.name);
            setUnitBatAdjust(p, this, 0, false);
        }
        if (this.trackedEntIdx >= 0) {
            clearUnitFlag2(this.trackedEntIdx, UnitFlag2.HAS_SQUAD_STATS);
            this.trackedEntIdx = -1;
        }
    }

    CommitStats(params: SquadStatParams): void {
        if (!IsServer()) return;
        const limits = srvRequire<typeof import("../data/balance_generated")>("data.balance_generated").BALANCE.bodyForge;
        const p = this.GetParent();
        const eIdx = uEntIdx(p);
        if (eIdx >= 0) {
            this.trackedEntIdx = eIdx;
            setUnitFlag2(eIdx, UnitFlag2.HAS_SQUAD_STATS);
        }
        const validParent = p !== undefined && !p.IsNull();
        this.canAttack =
            validParent &&
            (typeof p.GetAttackCapability !== "function" || p.GetAttackCapability() !== UnitAttackCapability.NO_ATTACK);
        this.canMove = validParent && (typeof p.HasMovementCapability !== "function" || p.HasMovementCapability());
        const capBits = (this.canAttack ? 1 : 0) | (this.canMove ? 2 : 0);
        this.attrSpellAmpPct = eIdx >= 0 && validParent && p.GetTeamNumber() === DotaTeam.GOODGUYS
            ? (UnitStateSoA.attrSpellAmpFrac[eIdx] ?? 0) * 100
            : 0;

        this.hpBonus = params.hp ?? (eIdx >= 0 ? UnitStateSoA.bonusHp[eIdx] : 0);
        this.hpPctBonus = params.hpPct ?? (eIdx >= 0 ? UnitStateSoA.bonusHpPct[eIdx] : 0);
        this.hpRegenFlatBonus = params.hpRegenFlat ?? 0;
        this.hpRegenPctBonus = params.hpRegenPct ?? (eIdx >= 0 ? UnitStateSoA.bonusHpRegenPct[eIdx] : 0);
        this.mpBonus = params.mp ?? 0;
        this.manaRegenFlatBonus = params.manaRegenFlat ?? 0;
        this.atkBonus = params.atk ?? (eIdx >= 0 ? UnitStateSoA.bonusAtk[eIdx] : 0);
        this.asBonus = params.as ?? (eIdx >= 0 ? UnitStateSoA.bonusAs[eIdx] : 0);
        this.armorBonus = params.armor ?? (eIdx >= 0 ? UnitStateSoA.bonusArmor[eIdx] : 0);
        this.mrBonus = params.mr ?? (eIdx >= 0 ? UnitStateSoA.bonusMr[eIdx] : 0);
        const rawFixedDr =
            params.dr ?? (eIdx >= 0 && params.relicDr === undefined ? UnitStateSoA.damageReducPct[eIdx] : 0);
        const fixedDr = math.max(0, math.min(limits.squadDrCapPct, rawFixedDr));
        const rawRelicDr = math.max(0, params.relicDr ?? 0);
        this.dmgReducPct = math.max(0, math.min(limits.squadDrCapPct, fixedDr + rawRelicDr));
        this.mutableDmgReducPct = math.max(0, this.dmgReducPct - fixedDr);
        if (eIdx >= 0) {
            UnitStateSoA.damageReducPct[eIdx] = this.dmgReducPct;
        }
        const fixedSp =
            params.sp ?? (eIdx >= 0 && params.relicSp === undefined ? UnitStateSoA.spellAmpPct[eIdx] : 0);
        const relicSp = params.relicSp ?? 0;
        this.spellAmpPct = fixedSp + relicSp;
        this.mutableSpellAmpPct = relicSp;
        this.allDmgPctBonus = params.allDmgPct ?? (eIdx >= 0 ? UnitStateSoA.bonusAllDmgPct[eIdx] : 0);
        this.strBonus = params.str ?? (eIdx >= 0 ? UnitStateSoA.bonusStr[eIdx] : 0);
        this.agiBonus = params.agi ?? (eIdx >= 0 ? UnitStateSoA.bonusAgi[eIdx] : 0);
        this.intBonus = params.int ?? (eIdx >= 0 ? UnitStateSoA.bonusInt[eIdx] : 0);
        this.atkRangeBonus = params.atkRange ?? (eIdx >= 0 ? UnitStateSoA.bonusAtkRange[eIdx] : 0);
        const fixedEva =
            params.evasion ?? (eIdx >= 0 && params.relicEva === undefined ? UnitStateSoA.bonusEvasion[eIdx] : 0);
        const relicEva = math.max(0, params.relicEva ?? 0);
        this.evasionBonus = fixedEva + relicEva;
        this.mutableEvasionBonus = relicEva;
        this.physBlockBonus = params.physBlock ?? (eIdx >= 0 ? UnitStateSoA.bonusPhysBlock[eIdx] : 0);
        this.msFlatBonus = params.msFlat ?? 0;
        this.msCapBonusVal = params.msCapBonus ?? 0;
        this.cdrPctBonus = math.max(0, math.min(limits.squadUtilityCapPct, params.cdrPct ?? 0));
        this.manaRedPctBonus = math.max(0, math.min(limits.squadUtilityCapPct, params.manaRedPct ?? 0));
        this.aoeBonusVal = params.aoeBonus ?? 0;
        this.castRangeBonusVal = params.castRangeBonus ?? 0;
        this.statusResPctBonus = math.max(0, math.min(limits.squadUtilityCapPct, params.statusResPct ?? 0));
        this.buffAmpPctBonus = math.max(0, math.min(limits.squadUtilityCapPct, params.buffAmpPct ?? 0));
        this.debuffAmpPctBonus = math.max(0, math.min(limits.squadUtilityCapPct, params.debuffAmpPct ?? 0));
        this.batAdjust = 0;
        const reqBatAdj = params.batAdjust ?? 0;
        if (reqBatAdj > 0 && this.canAttack && validParent && typeof p.GetBaseAttackTime === "function") {
            // Read raw unmodified BAT (`ignoreMods = true`) so Forge clamping is never polluted by items/relics/transforms.
            const rawBat = (p as unknown as { GetBaseAttackTime(ignoreMods: boolean): number }).GetBaseAttackTime(true);
            const maxForgeAdj = limits.squadMinBat > 0 ? math.max(0, rawBat - limits.squadMinBat) : reqBatAdj;
            this.batAdjust = math.max(0, math.min(reqBatAdj, maxForgeAdj));
        }
        const isRealNonIllusionHero =
            validParent && typeof p.IsRealHero === "function" && p.IsRealHero() && !p.IsIllusion();
        if (validParent) {
            this.syncCompanionModifiers(p, eIdx, isRealNonIllusionHero);
            if (p.GetTeamNumber() === DotaTeam.GOODGUYS || (eIdx >= 0 && hasUnitFlag2(eIdx, UnitFlag2.MIRAGE_CLONE))) {
                const ledger = getServerTempAttrLedger();
                if (ledger !== undefined && ledger.syncTempAttrClientCarrier !== undefined) {
                    ledger.syncTempAttrClientCarrier(p);
                }
            }
        }
        this.cachedHidden = !this.hasAnyActiveBonus();

        const tx = this.txData;
        const changed =
            !this.txSynced ||
            tx.hp !== this.hpBonus ||
            tx.hpPct !== this.hpPctBonus ||
            tx.hreg !== this.hpRegenFlatBonus ||
            tx.hpRegenPct !== this.hpRegenPctBonus ||
            tx.mp !== this.mpBonus ||
            tx.mreg !== this.manaRegenFlatBonus ||
            tx.atk !== this.atkBonus ||
            tx.as !== this.asBonus ||
            tx.armor !== this.armorBonus ||
            tx.mr !== this.mrBonus ||
            tx.dr !== this.dmgReducPct ||
            tx.sp !== this.spellAmpPct ||
            tx.allDmg !== this.allDmgPctBonus ||
            tx.str !== this.strBonus ||
            tx.agi !== this.agiBonus ||
            tx.int !== this.intBonus ||
            tx.rng !== this.atkRangeBonus ||
            tx.eva !== this.evasionBonus ||
            tx.blk !== this.physBlockBonus ||
            tx.ms !== this.msFlatBonus ||
            tx.msCap !== this.msCapBonusVal ||
            tx.cdr !== this.cdrPctBonus ||
            tx.mred !== this.manaRedPctBonus ||
            tx.aoe !== this.aoeBonusVal ||
            tx.crng !== this.castRangeBonusVal ||
            tx.sr !== this.statusResPctBonus ||
            tx.batAdj !== this.batAdjust ||
            tx.bamp !== this.buffAmpPctBonus ||
            tx.damp !== this.debuffAmpPctBonus ||
            tx.cap !== capBits ||
            tx.attrSp !== this.attrSpellAmpPct ||
            tx.mDr !== this.mutableDmgReducPct ||
            tx.mSp !== this.mutableSpellAmpPct ||
            tx.mEva !== this.mutableEvasionBonus;
        if (changed) {
            this.txSynced = true;
            this.SendBuffRefreshToClients();
        }
    }

    AddCustomTransmitterData(): SquadStatsTxPayload {
        this.txData.hp = this.hpBonus;
        this.txData.hpPct = this.hpPctBonus;
        this.txData.hreg = this.hpRegenFlatBonus;
        this.txData.hpRegenPct = this.hpRegenPctBonus;
        this.txData.mp = this.mpBonus;
        this.txData.mreg = this.manaRegenFlatBonus;
        this.txData.atk = this.atkBonus;
        this.txData.as = this.asBonus;
        this.txData.armor = this.armorBonus;
        this.txData.mr = this.mrBonus;
        this.txData.dr = this.dmgReducPct;
        this.txData.sp = this.spellAmpPct;
        this.txData.allDmg = this.allDmgPctBonus;
        this.txData.str = this.strBonus;
        this.txData.agi = this.agiBonus;
        this.txData.int = this.intBonus;
        this.txData.rng = this.atkRangeBonus;
        this.txData.eva = this.evasionBonus;
        this.txData.blk = this.physBlockBonus;
        this.txData.ms = this.msFlatBonus;
        this.txData.msCap = this.msCapBonusVal;
        this.txData.cdr = this.cdrPctBonus;
        this.txData.mred = this.manaRedPctBonus;
        this.txData.aoe = this.aoeBonusVal;
        this.txData.crng = this.castRangeBonusVal;
        this.txData.sr = this.statusResPctBonus;
        this.txData.batAdj = this.batAdjust;
        this.txData.bamp = this.buffAmpPctBonus;
        this.txData.damp = this.debuffAmpPctBonus;
        this.txData.cap = (this.canAttack ? 1 : 0) | (this.canMove ? 2 : 0);
        this.txData.attrSp = this.attrSpellAmpPct;
        this.txData.mDr = this.mutableDmgReducPct;
        this.txData.mSp = this.mutableSpellAmpPct;
        this.txData.mEva = this.mutableEvasionBonus;
        return packTransmitterNumbers(this.txData);
    }

    HandleCustomTransmitterData(data: Partial<SquadStatsTxPayload>): void {
        data = unpackNumbers(data);
        this.hpBonus = data.hp ?? 0;
        this.hpPctBonus = data.hpPct ?? 0;
        this.hpRegenFlatBonus = data.hreg ?? 0;
        this.hpRegenPctBonus = data.hpRegenPct ?? 0;
        this.mpBonus = data.mp ?? 0;
        this.manaRegenFlatBonus = data.mreg ?? 0;
        this.atkBonus = data.atk ?? 0;
        this.asBonus = data.as ?? 0;
        this.armorBonus = data.armor ?? 0;
        this.mrBonus = data.mr ?? 0;
        this.dmgReducPct = data.dr ?? 0;
        this.spellAmpPct = data.sp ?? 0;
        this.allDmgPctBonus = data.allDmg ?? 0;
        this.strBonus = data.str ?? 0;
        this.agiBonus = data.agi ?? 0;
        this.intBonus = data.int ?? 0;
        this.atkRangeBonus = data.rng ?? 0;
        this.evasionBonus = data.eva ?? 0;
        this.physBlockBonus = data.blk ?? 0;
        this.msFlatBonus = data.ms ?? 0;
        this.msCapBonusVal = data.msCap ?? 0;
        this.cdrPctBonus = data.cdr ?? 0;
        this.manaRedPctBonus = data.mred ?? 0;
        this.aoeBonusVal = data.aoe ?? 0;
        this.castRangeBonusVal = data.crng ?? 0;
        this.statusResPctBonus = data.sr ?? 0;
        this.batAdjust = data.batAdj ?? 0;
        this.buffAmpPctBonus = data.bamp ?? 0;
        this.debuffAmpPctBonus = data.damp ?? 0;
        const cap = data.cap ?? 3;
        this.canAttack = (cap & 1) !== 0;
        this.canMove = (cap & 2) !== 0;
        this.attrSpellAmpPct = data.attrSp ?? 0;
        this.mutableDmgReducPct = data.mDr ?? 0;
        this.mutableSpellAmpPct = data.mSp ?? 0;
        this.mutableEvasionBonus = data.mEva ?? 0;
        this.cachedHidden = !this.hasAnyActiveBonus();
    }

    private isParentMuted(): boolean {
        const p = this.GetParent();
        return p !== undefined && !p.IsNull() && typeof p.IsMuted === "function" && p.IsMuted();
    }

    DeclareFunctions(): ModifierFunction[] {
        return getSquadStatCoreFuncs();
    }

    GetModifierHealthBonus(): number {
        return this.hpBonus ?? 0;
    }
    GetModifierConstantHealthRegen(): number {
        return this.hpRegenFlatBonus ?? 0;
    }
    GetModifierManaBonus(): number {
        return this.mpBonus ?? 0;
    }
    GetModifierConstantManaRegen(): number {
        return this.manaRegenFlatBonus ?? 0;
    }
    GetModifierPreAttack_BonusDamage(): number {
        return this.canAttack !== false ? (this.atkBonus ?? 0) : 0;
    }
    GetModifierAttackSpeedBonus_Constant(): number {
        return this.canAttack !== false ? (this.asBonus ?? 0) : 0;
    }
    GetModifierPhysicalArmorBonus(): number {
        return this.armorBonus ?? 0;
    }
    GetModifierBonusStats_Strength(): number {
        return this.strBonus ?? 0;
    }
    GetModifierBonusStats_Agility(): number {
        return this.agiBonus ?? 0;
    }
    GetModifierBonusStats_Intellect(): number {
        return this.intBonus ?? 0;
    }
    GetModifierEvasion_Constant(): number {
        const eva = this.evasionBonus ?? 0;
        const mEva = this.mutableEvasionBonus ?? 0;
        return mEva !== 0 && this.isParentMuted() ? eva - mEva : eva;
    }
    GetModifierMoveSpeedBonus_Constant(): number {
        return this.canMove !== false ? (this.msFlatBonus ?? 0) : 0;
    }
    // Non-declared Lua helper getters retained strictly for live external callers
    // (`ot_overhaul_bex`, `ot_timewarped_common`, `ot_omg_modifiers`, `spirit_bear_stats`).
    GetModifierSpellAmplify_Percentage(): number {
        const sp = this.spellAmpPct ?? 0;
        const mSp = this.mutableSpellAmpPct ?? 0;
        const effSp = mSp !== 0 && this.isParentMuted() ? sp - mSp : sp;
        return effSp + (this.attrSpellAmpPct ?? 0);
    }
    GetModifierPercentageManacostStacking(): number {
        return this.manaRedPctBonus ?? 0;
    }
    GetModifierAoEBonusConstantStacking(): number {
        return this.aoeBonusVal ?? 0;
    }
    GetBuffAmplification(): void {
        return (this.buffAmpPctBonus ?? 0) as unknown as void;
    }
    GetModifierStatusResistanceCaster(): number {
        const d = this.debuffAmpPctBonus ?? 0;
        return d > 0 ? -d : 0;
    }
}

interface TempAttrScalingTxPayload {
    pPot: number;
    tPot: number;
    tAmp: number;
}

/**
 * Conditional hidden carrier for temporary-attribute Spell Amp delta and Client VM
 * permanent + temporary Item Potency replication via `CustomTransmitterData` (`0` NetTable churn).
 */
@registerModifier(MOD_FILE)
export class modifier_ot_temp_attr_scaling extends OtPermanentHiddenModifier {
    private permAttrPotencyFrac = 0;
    private tempAttrPotencyDeltaFrac = 0;
    private tempAttrSpellAmpDeltaFrac = 0;
    private txSynced = false;
    private readonly txData: TempAttrScalingTxPayload = { pPot: 0, tPot: 0, tAmp: 0 };

    AllowIllusionDuplicate(): boolean {
        return false;
    }

    OnCreated(): void {
        if (IsServer()) {
            this.SetHasCustomTransmitterData(true);
        } else {
            bindCarrierModifier(this, "temp_attr");
        }
    }

    OnDestroy(): void {
        if (!IsServer()) {
            unbindCarrierModifier(this, "temp_attr");
        }
    }

    commit(permPotFrac: number, tempPotDeltaFrac: number, tempAmpDeltaFrac: number): void {
        if (!IsServer()) return;
        const changed =
            !this.txSynced ||
            this.permAttrPotencyFrac !== permPotFrac ||
            this.tempAttrPotencyDeltaFrac !== tempPotDeltaFrac ||
            this.tempAttrSpellAmpDeltaFrac !== tempAmpDeltaFrac;
        this.permAttrPotencyFrac = permPotFrac;
        this.tempAttrPotencyDeltaFrac = tempPotDeltaFrac;
        this.tempAttrSpellAmpDeltaFrac = tempAmpDeltaFrac;
        if (changed) {
            this.txSynced = true;
            this.SendBuffRefreshToClients();
        }
    }

    AddCustomTransmitterData(): TempAttrScalingTxPayload {
        this.txData.pPot = this.permAttrPotencyFrac;
        this.txData.tPot = this.tempAttrPotencyDeltaFrac;
        this.txData.tAmp = this.tempAttrSpellAmpDeltaFrac;
        return packTransmitterNumbers(this.txData);
    }

    HandleCustomTransmitterData(data: Partial<TempAttrScalingTxPayload>): void {
        data = unpackNumbers(data);
        this.permAttrPotencyFrac = data.pPot ?? 0;
        this.tempAttrPotencyDeltaFrac = data.tPot ?? 0;
        this.tempAttrSpellAmpDeltaFrac = data.tAmp ?? 0;
        bindCarrierModifier(this, "temp_attr");
    }

    DeclareFunctions(): ModifierFunction[] {
        return getTempAttrScalingFuncs();
    }

    GetModifierSpellAmplify_Percentage(): number {
        return (this.tempAttrSpellAmpDeltaFrac ?? 0) * 100;
    }

    public getClientPermAttrPotencyFrac(): number {
        return this.permAttrPotencyFrac ?? 0;
    }

    public getClientTempAttrPotencyDeltaFrac(): number {
        return this.tempAttrPotencyDeltaFrac ?? 0;
    }

    public getClientEffAttrPotencyFrac(): number {
        return math.max(0, (this.permAttrPotencyFrac ?? 0) + (this.tempAttrPotencyDeltaFrac ?? 0));
    }

    public getClientTempAttrSpellAmpDeltaFrac(): number {
        return this.tempAttrSpellAmpDeltaFrac ?? 0;
    }
}
