import { HealCredit, healFromSource } from "../../shared/health_credit";
import { UnitAmountModifier } from "../../shared/amount_modifier";
import { AbilityBarrier } from "./ability_barrier";
import { packNumbers, packTransmitterNumbers, unpackNumbers } from "../../shared/number_wire";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports, `0` `try-finally`, `0` monkey-patches)
 * Custom-Mode Innates, Hero-Only Bridges & Pure-Lua Overrides (Strict Zero-Buff Lock, 0 Hz polling):
 *   1. Hook-Only Innate Bridges & Redesigns (placed prior to `@registerAbility` for strict per-ability VFX attribution):
 *      - `tinker_eureka_amp` (Boss-only Rearm-only Eureka Capacitor overclock)
 *      - `mk_trickster_jab` (Dedicated Cloud-Step Decoy + Ambush Crit, 0 `ON_ATTACK_FAIL` on shared carrier)
 *      - `ns_umbral_eclipse` (Combat night + Nocturnal Rend missing-HP execute & kill CD shave)
 *      - `pb_primal_uproar` (PvE damage -> native Uproar stack bridge + active Seismic Eruption payoff)
 *      - `doom_lvl_pain_pve` (Item/illusion-safe PvE fire-pillar curse with full CP wiring)
 *      - Native PvE bridges (`ancient_apparition_bone_chill`, `bristleback_prickly`, `grimstroke_ink_trail`, `tusk_bitter_chill`, `viper_predator`, `shadow_shaman_mass_serpent_ward`)
 *   2. 2 Act Boss Passive Lua Override (`ot_*`) Innates:
 *      - `ot_ringmaster_dark_carnival_souvenirs` (`ringmaster_carnival_barker`, per-entity 75/50/25% HP Encore)
 *      - `ot_oracle_prognosticate` (`oracle_diviners_deck`, 2.5s Delayed Fate Omen / Deferred Ward duality, Break-respecting)
 *   3. Pure-Lua Slark `ot_slark_saltwater_shiv` attack orb & stacking victim debuff (`modifier_ot_oh_saltwater_loss`, 100% debuff-only on Slark)
 */

import {
    BaseAbility,
    BaseModifier,
    registerAbility,
    registerModifier,
} from "../../lib/dota_ts_adapter";
import { UnitFlag2, UnitStateSoA, type InnateAmpSources } from "../../core/unit_state_soa";
import { OverhaulHooks } from "../../core/overhaul_hooks_bridge";
import { OmgHooks } from "../../omg/omg_hooks_bridge";
import * as Tw from "../../items/ot_timewarped_common";
import * as Oh from "./ot_overhaul_common";
import {
    HERO_ABILITY_EFFECTS,
    HERO_ABILITY_RANK_BONUS,
    HERO_BARRIER_SECONDS,
    HERO_PULSE_RADIUS,
    type HeroAbilityEffect,
} from "../../data/overhauls_generated";

const MOD_FILE = "units/abilities/ot_overhaul_innates.lua";

const enum InnBit {
    TINKER_EUREKA = 1 << 0,
    SHAMAN_WARDS = 1 << 7,
    PB_UPROAR = 1 << 8,
}

const enum BridgeBit {
    AA_BONE_CHILL = 1 << 0,
    BB_PRICKLY = 1 << 1,
    DOOM_LVL_PAIN = 1 << 2,
    GRIM_INK_TRAIL = 1 << 3,
    TUSK_CHILL = 1 << 4,
    VIPER_PREDATOR = 1 << 5,
}

const BRIDGE_FILTER_MASK =
    BridgeBit.AA_BONE_CHILL |
    BridgeBit.BB_PRICKLY |
    BridgeBit.GRIM_INK_TRAIL |
    BridgeBit.VIPER_PREDATOR;

interface ActiveBarkerView {
    resetRoundState(): void;
    IsNull(): boolean;
}

interface ScionCarrierView {
    resetRoundCombatState(): void;
    IsNull(): boolean;
}

interface DoomLvlPainCurseView {
    recordDamage(dmg: number): void;
    IsNull(): boolean;
}

interface OracleFateOmenView {
    recordSpellDamage(dmg: number): void;
    IsNull(): boolean;
}

interface InnatesState {
    roundGen: number;
    nightActiveThisRound: boolean;
    bridgeMaskByEnt: Record<number, number | undefined>;
    bridgeActiveCount: number;
    icdByKey: Record<string, number | undefined>;
    activeBarkers: Record<number, ActiveBarkerView | undefined>;
    nsCarrierEnts: Record<number, CDOTA_BaseNPC | undefined>;
    scionCarriers: Record<number, ScionCarrierView | undefined>;
    // Cached ModifierFunction[] arrays (0 per-frame allocations)
    asSlowFuncs?: ModifierFunction[];
    tooltipOnlyFuncs?: ModifierFunction[];
    carrierFuncs?: ModifierFunction[];
    carrierStatFuncs?: ModifierFunction[];
    saltwaterLossFuncs?: ModifierFunction[];
    saltwaterOrbFuncs?: ModifierFunction[];
    mkCloudStepStates?: Partial<Record<ModifierState, boolean>>;
    mkAmbushFuncs?: ModifierFunction[];
    ringmasterTonicFuncs?: ModifierFunction[];
    oracleWardFuncs?: ModifierFunction[];
    nsPreyFuncs?: ModifierFunction[];
    scionFuncs?: ModifierFunction[];
}

interface TempAttrLedgerBridge {
    setTempAttrSource(unit: CDOTA_BaseNPC, sourceKey: string, str: number, agi: number, int: number): boolean;
    clearTempAttrSource(unit: CDOTA_BaseNPC, sourceKey: string): boolean;
}

function srvRequire<T>(modName: string): T {
    return require(modName) as T;
}

let cachedTempAttrLedger: TempAttrLedgerBridge | undefined;
function getTempAttrLedger(): TempAttrLedgerBridge | undefined {
    if (!Tw.IS_SRV) return undefined;
    if (cachedTempAttrLedger === undefined) {
        cachedTempAttrLedger = srvRequire<TempAttrLedgerBridge>("core.temp_attr_ledger");
    }
    return cachedTempAttrLedger;
}

interface CarrierRuntimeView {
    uproarCredit?: HealCredit;
    innMask: number;
    bridgeMask: number;
    pbDmgAccum: number;
    pbBridgedStacks: number;
    pbLastChargeFxAt: number;
}

const FFI = {
    beginNightstalkerNight(this: void, dur: number): void {
        GameRules.BeginNightstalkerNight(dur);
    },
};

const S: InnatesState = (() => {
    const mk = (): InnatesState => ({
        roundGen: 1,
        nightActiveThisRound: false,
        bridgeMaskByEnt: {},
        bridgeActiveCount: 0,
        icdByKey: {},
        activeBarkers: {},
        nsCarrierEnts: {},
        scionCarriers: {},
    });
    if (!Tw.IS_SRV) return mk();
    const g = globalThis as unknown as { __otOverhaulInnatesState?: InnatesState };
    if (g.__otOverhaulInnatesState !== undefined) {
        const prev = g.__otOverhaulInnatesState;
        prev.nightActiveThisRound ??= false;
        prev.icdByKey = {};
        prev.bridgeMaskByEnt ??= {};
        prev.activeBarkers ??= {};
        prev.nsCarrierEnts ??= {};
        prev.scionCarriers ??= {};
        return prev;
    }
    const created = mk();
    g.__otOverhaulInnatesState = created;
    return created;
})();

const Int = {
    CARRIER_HOOK_ABILITIES: [
        "tinker_eureka",
        "ancient_apparition_bone_chill",
        "bristleback_prickly",
        "doom_bringer_lvl_pain",
        "grimstroke_ink_trail",
        "tusk_bitter_chill",
        "viper_predator",
        "shadow_shaman_mass_serpent_ward",
        "primal_beast_uproar",
    ] as readonly string[],

    sv(ab: CDOTABaseAbility | undefined, key: string, fb: number): number {
        if (ab === undefined || ab.IsNull()) return fb;
        const v = ab.GetSpecialValueFor(key);
        return typeof v === "number" && v !== 0 ? v : fb;
    },

    val(ab: CDOTABaseAbility | undefined, overhaulId: string, key: string, fallback: number): number {
        const v = Oh.getOverhaulVal(ab, overhaulId, key);
        if (v !== 0 || Oh.hasOverhaulValKey(overhaulId, key)) return v;
        return fallback;
    },

    fxOwner(u: CDOTA_BaseNPC | undefined): CDOTA_BaseNPC | undefined {
        if (u === undefined || u.IsNull()) return undefined;
        return Oh.resolveIllusionOwnerHero(u) ?? u;
    },

    hasLearned(u: CDOTA_BaseNPC, abName: string): CDOTABaseAbility | undefined {
        const ab = u.FindAbilityByName(abName);
        if (ab !== undefined && !ab.IsNull() && ab.GetLevel() > 0 && ab.IsActivated()) {
            return ab;
        }
        return undefined;
    },

    isMirageActive(): boolean {
        if (!Tw.IS_SRV) return false;
        if (Oh.getOverhaulRuntimeHost()?.isMirageDuelActive() === true) return true;
        const ms = (globalThis as unknown as {
            __otMirageDuelState?: { activeMirageBoss?: CDOTA_BaseNPC };
        }).__otMirageDuelState;
        return ms?.activeMirageBoss !== undefined && !ms.activeMirageBoss.IsNull();
    },

    isEligibleUnit(u: CDOTA_BaseNPC | undefined): boolean {
        if (!Tw.IS_SRV || u === undefined || u.IsNull()) return false;
        if (u.GetTeamNumber() === DotaTeam.GOODGUYS) return true;
        if (Tw.hasEntFlag2(u, 1 << 9)) return true;
        if (Int.isMirageActive()) return true;
        const ms = (globalThis as unknown as {
            __otMirageDuelState?: { mirageUnitByIdx?: Record<number, true | undefined> };
        }).__otMirageDuelState;
        const idx = Oh.entIdxOf(u);
        return idx >= 0 && ms?.mirageUnitByIdx?.[idx] === true;
    },

    setBridgeMask(entIdx: number, mask: number): void {
        if (!Tw.IS_SRV || entIdx < 0) return;
        const prev = S.bridgeMaskByEnt[entIdx] ?? 0;
        if (prev === mask) return;
        const wasActive = S.bridgeActiveCount > 0;
        if (mask === 0) {
            S.bridgeMaskByEnt[entIdx] = undefined;
            if (prev !== 0) S.bridgeActiveCount = math.max(0, S.bridgeActiveCount - 1);
        } else {
            S.bridgeMaskByEnt[entIdx] = mask;
            if (prev === 0) S.bridgeActiveCount += 1;
        }
        const nowActive = S.bridgeActiveCount > 0;
        if (nowActive !== wasActive) {
            Oh.setOverhaulDamageHookActive("ot_overhaul_innates_bridge", nowActive);
        }
    },

    activateCombatNight(emitter?: CDOTA_BaseNPC): void {
        if (!Tw.IS_SRV) return;
        if (!S.nightActiveThisRound) {
            const nightFlag = Oh.getOverhaulVal(undefined, "ns_umbral_eclipse", "night");
            if (nightFlag <= 0) return;
            S.nightActiveThisRound = true;
            pcall(FFI.beginNightstalkerNight, 1800.0);
        }
        if (emitter !== undefined && !emitter.IsNull() && emitter.IsAlive()) {
            if (Oh.getOverhaulVal(undefined, "ns_umbral_eclipse", "night") > 0) {
                Oh.burstFx({
                    path: "particles/econ/events/fall_2022/teleport/teleport_start_fall2022_m.vpcf",
                    pos: emitter.GetAbsOrigin(),
                    owner: Int.fxOwner(emitter),
                });
            }
        }
    },

    sidestepUnit(u: CDOTA_BaseNPC, awayFrom: Vector | undefined, dist: number): Vector {
        const origin = u.GetAbsOrigin();
        let dx: number;
        let dy: number;
        if (awayFrom !== undefined) {
            const rx = origin.x - awayFrom.x;
            const ry = origin.y - awayFrom.y;
            const len = math.sqrt(rx * rx + ry * ry);
            if (len > 10) {
                // Perpendicular-biased evasive sidestep
                dx = (-ry * 0.7 + rx * 0.7) / len;
                dy = (rx * 0.7 + ry * 0.7) / len;
            } else {
                const fwd = u.GetForwardVector();
                dx = -fwd.y;
                dy = fwd.x;
            }
        } else {
            const fwd = u.GetForwardVector();
            dx = -fwd.y;
            dy = fwd.x;
        }
        const angles: readonly number[] = [0, 0.8, -0.8, 1.6, -1.6, 3.14];
        for (let i = 0; i < angles.length; i++) {
            const c = math.cos(angles[i]);
            const s = math.sin(angles[i]);
            const ux = dx * c - dy * s;
            const uy = dx * s + dy * c;
            const cand = GetGroundPosition(Vector(origin.x + ux * dist, origin.y + uy * dist, origin.z), u);
            if (GridNav.IsTraversable(cand) && !GridNav.IsBlocked(cand)) {
                FindClearSpaceForUnit(u, cand, true);
                return cand;
            }
        }
        return origin;
    },

    spawnTimedDecoyProp(u: CDOTA_BaseNPC, pos: Vector, duration: number): void {
        if (!Tw.IS_SRV || u.IsNull() || duration <= 0) return;
        const model = u.GetModelName();
        if (model === "" || model.indexOf("dummy") >= 0) return;
        const prop = Oh.spawnVisualProp(u.GetUnitName(), model, pos, u.GetModelScale(), "idle");
        if (prop === undefined || prop.IsNull()) return;
        prop.SetForwardVector(u.GetForwardVector());
        Oh.scheduleOverhaulTimer(duration, () => {
            if (!prop.IsNull()) Oh.safeRemoveOverhaulUnit(prop);
            return undefined;
        });
    },

    applyKnockbackFrom(caster: CDOTA_BaseNPC, victim: CDOTA_BaseNPC, ab: CDOTABaseAbility | undefined, center: Vector, dist: number, dur = 0.3): void {
        if (dist <= 0 || victim.IsNull() || !victim.IsAlive() || Oh.isDisplacementImmuneUnit(victim)) return;
        victim.AddNewModifier(caster, ab, "modifier_knockback", {
            center_x: center.x,
            center_y: center.y,
            center_z: center.z,
            duration: dur,
            knockback_duration: dur,
            knockback_distance: dist,
            knockback_height: 36,
            should_stun: 0,
        });
    },

    phaseNearbyShamanWards(p: CDOTA_BaseNPC, anchor: CDOTA_BaseNPC, ab: CDOTABaseAbility | undefined): void {
        const units = FindUnitsInRadius(
            p.GetTeamNumber(),
            anchor.GetAbsOrigin(),
            undefined,
            1800,
            UnitTargetTeam.FRIENDLY,
            UnitTargetType.OTHER + UnitTargetType.BASIC,
            UnitTargetFlags.NONE,
            FindOrder.ANY,
            false,
        );
        for (let i = 0; i < units.length; i++) {
            const u = units[i];
            if (u === undefined || u.IsNull() || !u.IsAlive()) continue;
            if (u.GetUnitName().indexOf("npc_dota_shadow_shaman_ward") === 0) {
                if (!u.HasModifier("modifier_phased")) {
                    u.AddNewModifier(p, ab, "modifier_phased", {});
                }
            }
        }
    },

    scanCarrierMasks(p: CDOTA_BaseNPC): { inn: number; br: number } {
        let inn = 0;
        let br = 0;
        if (Int.hasLearned(p, "tinker_eureka") !== undefined) inn |= InnBit.TINKER_EUREKA;
        if (Int.hasLearned(p, "shadow_shaman_mass_serpent_ward") !== undefined) inn |= InnBit.SHAMAN_WARDS;
        if (Int.hasLearned(p, "primal_beast_uproar") !== undefined) inn |= InnBit.PB_UPROAR;

        if (Int.hasLearned(p, "ancient_apparition_bone_chill") !== undefined) br |= BridgeBit.AA_BONE_CHILL;
        if (Int.hasLearned(p, "bristleback_prickly") !== undefined) br |= BridgeBit.BB_PRICKLY;
        if (Int.hasLearned(p, "doom_bringer_lvl_pain") !== undefined) br |= BridgeBit.DOOM_LVL_PAIN;
        if (Int.hasLearned(p, "grimstroke_ink_trail") !== undefined) br |= BridgeBit.GRIM_INK_TRAIL;
        if (Int.hasLearned(p, "tusk_bitter_chill") !== undefined) br |= BridgeBit.TUSK_CHILL;
        if (Int.hasLearned(p, "viper_predator") !== undefined) br |= BridgeBit.VIPER_PREDATOR;
        return { inn, br };
    },

    // ---- TINKER EUREKA CAPACITOR (Rearm-only Boss Overclock) ----
    triggerTinkerRearmOverclock(p: CDOTA_BaseNPC, eurekaAb: CDOTABaseAbility): void {
        if (p.IsNull() || !p.IsAlive() || p.PassivesDisabled() || !Oh.isActiveCombatOrFreePractice(p)) return;
        const refundPct = Oh.getOverhaulVal(eurekaAb, "tinker_eureka_amp", "rearm_mana_refund_pct");
        if (refundPct > 0) {
            const maxMana = p.GetMaxMana();
            if (maxMana > 0) p.GiveMana(maxMana * (refundPct * 0.01));
        }
        const overclockDur = math.max(1.0, Oh.getOverhaulVal(eurekaAb, "tinker_eureka_amp", "overclock_duration"));
        p.AddNewModifier(p, eurekaAb, "modifier_ot_oh_tinker_overclock", { duration: overclockDur });
        Oh.burstFx({
            path: "particles/econ/items/tinker/tinker_dark_carnival/tinker_dark_carnival_turret_spawn.vpcf",
            pos: p.GetAbsOrigin(),
            owner: Int.fxOwner(p),
        });
        Tw.getItemEventHub()?.emitCombatSound("Hero_Tinker.RearmStart", p, 0.2, 2);
    },

    consumeTinkerOverclock(
        p: CDOTA_BaseNPC,
        eurekaAb: CDOTABaseAbility,
        castAb: CDOTABaseAbility,
        target: CDOTA_BaseNPC | undefined,
    ): void {
        const mod = p.FindModifierByName("modifier_ot_oh_tinker_overclock");
        if (mod === undefined || mod.IsNull()) return;
        mod.Destroy();
        const castName = castAb.GetAbilityName();
        if (
            castName === "tinker_defense_matrix" ||
            (target !== undefined && !target.IsNull() && target.GetTeamNumber() === p.GetTeamNumber())
        ) {
            const ally = target !== undefined && !target.IsNull() && target.IsAlive() ? target : p;
            const barrierPct = Oh.getOverhaulVal(eurekaAb, "tinker_eureka_amp", "overclock_barrier_pct");
            const barrierDur = math.max(1.0, Oh.getOverhaulVal(eurekaAb, "tinker_eureka_amp", "overclock_barrier_duration"));
            if (barrierPct > 0) {
                Oh.applyAllDamageBarrier(ally, p, eurekaAb, ally.GetMaxHealth() * (barrierPct * 0.01), barrierDur);
            }
            Oh.burstFx({
                path: "particles/econ/items/tinker/tinker_dark_carnival/tinker_dark_carnival_linear_missile_launch_flare.vpcf",
                pos: ally.GetAbsOrigin(),
                owner: Int.fxOwner(p),
            });
            return;
        }
        let blastPos: Vector | undefined;
        if (target !== undefined && !target.IsNull() && target.IsAlive() && target.GetTeamNumber() !== p.GetTeamNumber()) {
            blastPos = target.GetAbsOrigin();
        } else {
            const near = Oh.queryOverhaulEnemies(p.GetTeamNumber(), p.GetAbsOrigin(), 1100, true);
            const best = Oh.pickClosestEnemy(near, p.GetAbsOrigin().x, p.GetAbsOrigin().y);
            if (best !== undefined) blastPos = best.GetAbsOrigin();
        }
        if (blastPos === undefined) return;
        const dmg = Oh.getOverhaulVal(eurekaAb, "tinker_eureka_amp", "overclock_damage");
        const rad = Tw.resolveUnitEffectiveRadius(p, math.max(150, Oh.getOverhaulVal(eurekaAb, "tinker_eureka_amp", "overclock_radius")));
        const slowPct = Oh.getOverhaulVal(eurekaAb, "tinker_eureka_amp", "overclock_slow_pct");
        const slowDur = Oh.getOverhaulVal(eurekaAb, "tinker_eureka_amp", "overclock_slow_duration");
        Oh.burstFx({
            path: "particles/econ/items/tinker/tinker_dark_carnival/tinker_dark_carnival_linear_missile_launch_flare.vpcf",
            pos: blastPos,
            owner: Int.fxOwner(p),
        });
        Tw.getItemEventHub()?.emitCombatSound("Hero_Tinker.LaserImpact", p, 0.2, 2);
        const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), blastPos, rad, true);
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsMagicImmune()) continue;
            if (dmg > 0) Oh.dealOverhaulSpellDamage(p, e, eurekaAb, dmg, DamageTypes.MAGICAL);
            if (!e.IsNull() && e.IsAlive() && slowPct > 0 && slowDur > 0) {
                Oh.applyGenericMsSlow(e, p, eurekaAb, slowPct, slowDur);
            }
        }
    },

    // ---- PRIMAL BEAST UPROAR: PvE DAMAGE -> NATIVE STACK BRIDGE + SEISMIC ERUPTION ----
    handlePrimalUproarDamage(
        cv: CarrierRuntimeView,
        p: CDOTA_BaseNPC,
        anchor: CDOTA_BaseNPC,
        attacker: CDOTA_BaseNPC | undefined,
        dmgTaken: number,
        dmgFlags: number,
    ): void {
        if (anchor.IsNull() || !anchor.IsAlive() || !Oh.isActiveCombatOrFreePractice(p)) return;
        if ((cv.innMask & InnBit.PB_UPROAR) === 0 || p.PassivesDisabled() || dmgTaken <= 0) return;
        if ((dmgFlags & (DamageFlag.HPLOSS | DamageFlag.REFLECTION)) !== 0) return;
        if (attacker === undefined || attacker.IsNull() || attacker === anchor || attacker === p) return;
        if (attacker.GetTeamNumber() === anchor.GetTeamNumber()) return;
        // Real enemy heroes already generate native C++ Uproar stacks.
        if (attacker.IsRealHero()) return;

        const ab = Int.hasLearned(p, "primal_beast_uproar");
        if (ab === undefined) return;
        const perSt = math.max(Oh.hook.uproarDamageFloor, Oh.getOverhaulVal(ab, "pb_primal_uproar", "dmg_per_stack"));
        const limit = math.max(1, math.floor(Int.sv(ab, "stack_limit", 5)));
        cv.pbDmgAccum += dmgTaken;
        if (cv.pbDmgAccum < perSt) return;
        const addSt = math.floor(cv.pbDmgAccum / perSt);
        cv.pbDmgAccum -= addSt * perSt;
        cv.pbBridgedStacks = math.min(limit, cv.pbBridgedStacks + addSt);
        const nativeMod = p.FindModifierByName("modifier_primal_beast_uproar");
        if (nativeMod !== undefined && !nativeMod.IsNull()) {
            const nextSt = math.min(limit, nativeMod.GetStackCount() + addSt);
            if (nextSt > nativeMod.GetStackCount()) {
                nativeMod.SetStackCount(nextSt);
                nativeMod.ForceRefresh();
            }
            cv.pbBridgedStacks = math.max(cv.pbBridgedStacks, nextSt);
        }
        const now = GameRules.GetGameTime();
        const chargeFxCd = math.max(0.2, Oh.getOverhaulVal(ab, "pb_primal_uproar", "stack_charge_icd"));
        if (now - cv.pbLastChargeFxAt >= chargeFxCd) {
            cv.pbLastChargeFxAt = now;
            Oh.burstFx({
                path: "particles/econ/items/primal_beast/primal_beast_2022_prestige/primal_beast_2022_prestige_onslaught_charge_active_end.vpcf",
                pos: anchor.GetAbsOrigin(),
                owner: Int.fxOwner(p),
            });
        }
    },

    firePrimalSeismicEruption(cv: CarrierRuntimeView, p: CDOTA_BaseNPC, ab: CDOTABaseAbility): void {
        if (p.IsNull() || !p.IsAlive() || !Oh.isActiveCombatOrFreePractice(p)) return;
        const anchor = Oh.resolveTangibleAllyAnchor(p);
        if (anchor.IsNull() || !anchor.IsAlive()) return;
        const limit = math.max(1, math.floor(Int.sv(ab, "stack_limit", 5)));
        const roared = p.FindModifierByName("modifier_primal_beast_uproar_roared_self");
        const roaredStacks = roared !== undefined && !roared.IsNull() ? roared.GetStackCount() : 0;
        const stacks = math.max(1, math.min(limit, math.max(roaredStacks, cv.pbBridgedStacks)));
        cv.pbBridgedStacks = 0;
        cv.pbDmgAccum = 0;

        const rad = Tw.resolveUnitEffectiveRadius(anchor, math.max(200, Oh.getOverhaulVal(ab, "pb_primal_uproar", "roar_radius")));
        const origin = anchor.GetAbsOrigin();
        const fxOwn = Int.fxOwner(p);
        Oh.burstFx({
            path: "particles/econ/items/primal_beast/primal_beast_2022_prestige/primal_beast_2022_prestige_onslaught_ground_ring.vpcf",
            pos: origin,
            owner: fxOwn,
        });
        Oh.burstFx({
            path: "particles/econ/items/primal_beast/primal_beast_2022_prestige/primal_beast_2022_prestige_onslaught_crack.vpcf",
            pos: origin,
            owner: fxOwn,
        });
        const dmgPerSt = Oh.getOverhaulVal(ab, "pb_primal_uproar", "roar_dmg_per_stack");
        const kbPerSt = Oh.getOverhaulVal(ab, "pb_primal_uproar", "roar_knockback_per_stack");
        const barPerSt = Oh.getOverhaulVal(ab, "pb_primal_uproar", "roar_barrier_per_stack");
        const barDur = Oh.getOverhaulVal(ab, "pb_primal_uproar", "roar_barrier_duration");
        const healPerSt = Oh.getOverhaulVal(ab, "pb_primal_uproar", "roar_heal_per_stack");
        Tw.getItemEventHub()?.emitCombatSound("Hero_PrimalBeast.Uproar.Cast", anchor, 0.2, 2);

        if (barPerSt > 0 && barDur > 0) {
            Oh.applyAllDamageBarrier(anchor, p, ab, barPerSt * stacks, barDur);
        }
        if (healPerSt > 0) {
            (cv.uproarCredit ??= new HealCredit()).heal(anchor, healPerSt * stacks, ab);
        }

        const totalDmg = dmgPerSt * stacks;
        const kbDist = math.min(350, kbPerSt * stacks);
        const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), origin, rad, false);
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable()) continue;
            if (totalDmg > 0) Oh.dealOverhaulSpellDamage(p, e, ab, totalDmg, DamageTypes.PHYSICAL);
            if (!e.IsNull() && e.IsAlive() && kbDist > 0 && !e.IsMagicImmune()) {
                Int.applyKnockbackFrom(p, e, ab, origin, kbDist, 0.3);
            }
        }
    },

    // ---- DOOM LVL? PAIN PVE BRIDGE (KEEP_FIX: item/illusion-safe, AoE-scaled, CP-complete) ----
    handleDoomLvlPainDamage(
        p: CDOTA_BaseNPC,
        victim: CDOTA_BaseNPC | undefined,
        dmg: number,
        inflictor: CDOTABaseAbility | undefined,
        dmgFlags: number,
    ): void {
        if (
            !Tw.IS_SRV ||
            dmg <= 0 ||
            p.IsNull() ||
            !p.IsAlive() ||
            p.IsIllusion() ||
            p.PassivesDisabled() ||
            !Oh.isActiveCombatOrFreePractice(p) ||
            victim === undefined ||
            victim.IsNull() ||
            !victim.IsAlive() ||
            victim.GetTeamNumber() === p.GetTeamNumber() ||
            victim.IsBuilding() ||
            victim.IsOther()
        ) {
            return;
        }
        const ab = Int.hasLearned(p, "doom_bringer_lvl_pain");
        if (ab === undefined || inflictor === ab) return;
        if (inflictor !== undefined && !inflictor.IsNull() && inflictor.IsItem()) return;
        if ((dmgFlags & (DamageFlag.HPLOSS | DamageFlag.REFLECTION)) !== 0) return;
        // Real heroes already receive native C++ Lvl? Pain fire-pillar curses.
        if (victim.IsRealHero() || victim.HasModifier("modifier_doom_bringer_lvl_pain_debuff")) return;

        const existing = victim.FindModifierByNameAndCaster(
            "modifier_ot_oh_doom_lvl_pain_curse",
            p,
        ) as unknown as DoomLvlPainCurseView | undefined;
        if (existing !== undefined && !existing.IsNull()) {
            existing.recordDamage(dmg);
            return;
        }

        const now = GameRules.GetGameTime();
        const aIdx = Oh.entIdxOf(p);
        const vIdx = Oh.entIdxOf(victim);
        if (aIdx < 0 || vIdx < 0) return;
        const k = `dl_${aIdx}_${vIdx}`;
        if (now < (S.icdByKey[k] ?? 0)) return;

        const dur = Oh.getOverhaulVal(ab, "doom_lvl_pain_pve", "pve_duration");
        const baseRad = Oh.getOverhaulVal(ab, "doom_lvl_pain_pve", "pve_radius");
        const burstPct = Oh.getOverhaulVal(ab, "doom_lvl_pain_pve", "pve_burst_pct");
        if (dur <= 0 || baseRad <= 0 || burstPct <= 0) return;
        S.icdByKey[k] = now + dur + 0.25;
        const rad = Tw.resolveUnitEffectiveRadius(p, baseRad);
        const curse = victim.AddNewModifier(p, ab, "modifier_ot_oh_doom_lvl_pain_curse", {
            duration: dur,
            pct: burstPct,
            radius: rad,
        }) as unknown as DoomLvlPainCurseView | undefined;
        if (curse !== undefined && !curse.IsNull()) {
            curse.recordDamage(dmg);
        }
    },

    handleDamageFilter(
        ev: DamageFilterEvent,
        attacker: CDOTA_BaseNPC | undefined,
        victim: CDOTA_BaseNPC,
        inflictor: CDOTABaseAbility | undefined,
    ): boolean {
        if (!Tw.IS_SRV || S.bridgeActiveCount <= 0 || ev.damage <= 0 || attacker === undefined) return true;
        const aIdx = Oh.entIdxOf(attacker);
        if (aIdx < 0) return true;
        const mask = S.bridgeMaskByEnt[aIdx];
        if (mask === undefined || mask === 0) return true;
        if (attacker.IsNull() || attacker.PassivesDisabled()) return true;
        if (victim.IsNull() || !victim.IsAlive() || victim.GetTeamNumber() === attacker.GetTeamNumber()) {
            return true;
        }

        // Real heroes already use their native handlers.
        if (victim.IsRealHero()) return true;

        const anchor = Oh.resolveTangibleAllyAnchor(attacker);
        const isHeroLike = Oh.countsAsHeroForOverhaul(victim);
        const isSpell = inflictor !== undefined && !inflictor.IsNull() && !inflictor.IsItem();
        const now = GameRules.GetGameTime();
        const weight = isHeroLike ? 1.0 : 0.5;

        if ((mask & BridgeBit.AA_BONE_CHILL) !== 0 && isSpell) {
            if (victim.HasModifier("modifier_ot_oh_innate_as_slow")) {
                ev.damage *= 1.0 + 0.1 * weight;
            }
            const vIdx = Oh.entIdxOf(victim);
            const k = `aa_${aIdx}_${vIdx}`;
            if (now >= (S.icdByKey[k] ?? 0)) {
                S.icdByKey[k] = now + 0.6;
                const ab = Int.hasLearned(attacker, "ancient_apparition_bone_chill");
                victim.AddNewModifier(attacker, ab, "modifier_ot_oh_innate_as_slow", {
                    duration: Tw.scaleEnemyDebuffDur(attacker, victim, 4.0),
                    as_slow: 24 * weight,
                });
                Oh.applyGenericMsSlow(victim, attacker, ab, 14 * weight, 3.0);
            }
        }

        if ((mask & BridgeBit.BB_PRICKLY) !== 0) {
            const fwd = attacker.GetForwardVector();
            const ap = attacker.GetAbsOrigin();
            const vp = victim.GetAbsOrigin();
            const dx = vp.x - ap.x;
            const dy = vp.y - ap.y;
            const len = math.sqrt(dx * dx + dy * dy);
            if (len > 1 && (dx * fwd.x + dy * fwd.y) / len < -0.15) {
                ev.damage *= 1.0 + 0.14 * weight;
            }
        }

        if ((mask & BridgeBit.GRIM_INK_TRAIL) !== 0) {
            const boosted = victim.IsSilenced() || victim.IsRooted() || victim.HasModifier("modifier_ot_oh_ms_slow");
            ev.damage *= 1.0 + (boosted ? 0.18 : 0.11) * weight;
            const vIdx = Oh.entIdxOf(victim);
            const k = `gr_${aIdx}_${vIdx}`;
            if (now >= (S.icdByKey[k] ?? 0)) {
                S.icdByKey[k] = now + 1.0;
                Oh.applyGenericMsSlow(victim, attacker, Int.hasLearned(attacker, "grimstroke_ink_trail"), 16, 2.5);
            }
        }

        if ((mask & BridgeBit.VIPER_PREDATOR) !== 0 && !isSpell && (inflictor === undefined || inflictor.IsNull())) {
            const maxHp = math.max(1, victim.GetMaxHealth());
            const missing = math.max(0, 1.0 - victim.GetHealth() / maxHp);
            const levelDamage = Oh.hook.predatorBase + math.max(1, anchor.GetLevel()) * Oh.hook.predatorPerLevel;
            const bonus = math.min(Oh.hook.predatorCap, levelDamage * missing * 2.5 * weight);
            if (bonus > 0) ev.damage += bonus;
        }

        return true;
    },
};

if (Tw.IS_SRV) {
    const refresh = (entry: InnateAmpSources, id?: string): void => {
        if (id === undefined || id === "oracle_diviners_deck") entry.tarot?.refreshValues();
    };
    OverhaulHooks.refreshInnateAmps = (unit, id) => {
        if (unit) {
            const entry = UnitStateSoA.innateAmps[Oh.entIdxOf(unit)];
            if (entry?.carrier === unit) refresh(entry);
        } else if (id === undefined || id === "oracle_diviners_deck") {
            for (const [, entry] of pairs(UnitStateSoA.innateAmps)) if (entry !== undefined) refresh(entry, id);
        }
    };
    Tw.registerRoundBoundaryHook("ot_overhaul_innates", (isStarting: boolean) => {
        if (isStarting) {
            S.roundGen += 1;
            S.icdByKey = {};
            for (const [idx, entry] of pairs(UnitStateSoA.innateAmps)) {
                if (!entry || entry.carrier.IsNull() || !entry.tarot) {
                    UnitStateSoA.innateAmps[idx] = undefined;
                } else {
                    entry.tarot.grantOpeningBarrier();
                }
            }
            for (const [idx, ent] of pairs(S.nsCarrierEnts)) {
                if (ent === undefined || ent.IsNull() || !ent.HasModifier("modifier_ot_oh_ns_eclipse")) {
                    S.nsCarrierEnts[idx] = undefined;
                } else {
                    const nsMod = ent.FindModifierByName("modifier_ot_oh_ns_eclipse") as
                        | (CDOTA_Buff & { resetRoundState?: () => void })
                        | undefined;
                    if (nsMod !== undefined && !nsMod.IsNull() && nsMod.resetRoundState !== undefined) {
                        nsMod.resetRoundState();
                    }
                    if (ent.IsAlive() && Int.isEligibleUnit(ent) && !ent.PassivesDisabled()) {
                        Int.activateCombatNight(ent);
                    }
                }
            }
            for (const [idx, barker] of pairs(S.activeBarkers)) {
                if (barker === undefined || barker.IsNull()) {
                    S.activeBarkers[idx] = undefined;
                } else {
                    barker.resetRoundState();
                }
            }
        } else {
            S.icdByKey = {};
            if (S.nightActiveThisRound) {
                S.nightActiveThisRound = false;
                pcall(FFI.beginNightstalkerNight, 0.01);
            }
            for (const [idx, barker] of pairs(S.activeBarkers)) {
                if (barker === undefined || barker.IsNull()) {
                    S.activeBarkers[idx] = undefined;
                } else {
                    barker.resetRoundState();
                }
            }
            for (const [idx, ent] of pairs(S.nsCarrierEnts)) {
                if (ent === undefined || ent.IsNull() || !ent.HasModifier("modifier_ot_oh_ns_eclipse")) {
                    S.nsCarrierEnts[idx] = undefined;
                } else {
                    const nsMod = ent.FindModifierByName("modifier_ot_oh_ns_eclipse") as
                        | (CDOTA_Buff & { resetRoundState?: () => void })
                        | undefined;
                    if (nsMod !== undefined && !nsMod.IsNull() && nsMod.resetRoundState !== undefined) {
                        nsMod.resetRoundState();
                    }
                }
            }
            let alive = 0;
            for (const [k, v] of pairs(S.bridgeMaskByEnt)) {
                const ent = EntIndexToHScript(k as EntityIndex) as CDOTA_BaseNPC | undefined;
                if (v !== undefined && ent !== undefined && !ent.IsNull() && ent.HasModifier("modifier_ot_oh_innate_carrier")) {
                    alive += 1;
                } else {
                    S.bridgeMaskByEnt[k] = undefined;
                }
            }
            S.bridgeActiveCount = alive;
            Oh.setOverhaulDamageHookActive("ot_overhaul_innates_bridge", alive > 0);
        }
        for (const [idx, scion] of pairs(S.scionCarriers)) {
            if (scion === undefined || scion.IsNull()) {
                S.scionCarriers[idx] = undefined;
            } else {
                scion.resetRoundCombatState();
            }
        }
    });

    Oh.registerOverhaulHook({
        id: "ot_overhaul_innates_bridge",
        onDamageFilter(ev, attacker, victim, inflictor): boolean {
            return Int.handleDamageFilter(ev, attacker, victim, inflictor);
        },
    });
    Oh.setOverhaulDamageHookActive("ot_overhaul_innates_bridge", S.bridgeActiveCount > 0);
}

// ============================================================================
// GROUP A: HOOK-ONLY INNATE MODIFIERS (BEFORE ANY `@registerAbility` FOR STRICT VFX ATTRIBUTION)
// ============================================================================

function registerHookOnlyInnates(): void {
    // 1. Tinker Eureka Capacitor Overclock indicator
    @registerModifier(MOD_FILE, "modifier_ot_oh_tinker_overclock")
    class modifier_ot_oh_tinker_overclock extends BaseModifier {
        IsHidden(): boolean {
            return false;
        }
        IsBuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return "tinker_eureka";
        }
    }

    // 2. Monkey King Cloud-Step Decoy (`mk_trickster_jab` — dedicated 0 Hz hook, 0 global ON_ATTACK_FAIL)
    @registerModifier(MOD_FILE, "modifier_ot_oh_mk_cloud_step")
    class modifier_ot_oh_mk_cloud_step extends BaseModifier {
        IsHidden(): boolean {
            return false;
        }
        IsBuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            return "monkey_king_mischief";
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (S.mkCloudStepStates ??= {
                [ModifierState.INVULNERABLE]: true,
                [ModifierState.NO_UNIT_COLLISION]: true,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_mk_ambush_strike")
    class modifier_ot_oh_mk_ambush_strike extends BaseModifier {
        private critPct = 135;

        IsHidden(): boolean {
            return false;
        }
        IsBuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return "monkey_king_mischief";
        }
        OnCreated(params?: { crit?: number }): void {
            this.critPct =
                (Tw.IS_SRV ? params?.crit : undefined) ??
                math.max(100, Oh.getOverhaulVal(this.GetAbility(), "mk_trickster_jab", "crit_pct"));
        }
        OnRefresh(params?: { crit?: number }): void {
            this.critPct =
                (Tw.IS_SRV ? params?.crit : undefined) ??
                math.max(100, Oh.getOverhaulVal(this.GetAbility(), "mk_trickster_jab", "crit_pct"));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.mkAmbushFuncs ??= [
                ModifierFunction.PREATTACK_CRITICALSTRIKE,
                ModifierFunction.ON_ATTACK_LANDED,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierPreAttack_CriticalStrike(event: ModifierAttackEvent): number {
            if (!Tw.IS_SRV || event.target === undefined || event.target.IsNull()) return 0;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || event.target.GetTeamNumber() === p.GetTeamNumber() || event.target.IsBuilding()) {
                return 0;
            }
            return this.critPct;
        }
        OnAttackLanded(event: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || event.attacker !== this.GetParent()) return;
            const p = this.GetParent();
            const tgt = event.target;
            if (p === undefined || p.IsNull() || tgt === undefined || tgt.IsNull() || tgt.GetTeamNumber() === p.GetTeamNumber()) {
                return;
            }
            const _mkCritRef = Oh.getOverhaulVal(this.GetAbility(), "mk_trickster_jab", "crit_pct");
            if (_mkCritRef >= 0) {
                Oh.burstFx({
                    path: "particles/econ/items/monkey_king/arcana/death/monkey_king_spring_death_ring_glyph.vpcf",
                    pos: tgt.GetAbsOrigin(),
                    owner: Int.fxOwner(p),
                });
            }
            Tw.getItemEventHub()?.emitCombatSound("Hero_MonkeyKing.Strike.Impact", tgt, 0.2, 2);
            this.Destroy();
        }
        OnTooltip(): number {
            return this.critPct;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_mk_trickster")
    class modifier_ot_oh_mk_trickster extends BaseModifier {
        private lastProcAt = -99;

        IsHidden(): boolean {
            return true;
        }
        IsPermanent(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        RemoveOnDeath(): boolean {
            return false;
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.rebindHubSubscriptions();
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.rebindHubSubscriptions();
        }
        public rebindHubSubscriptions(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p === undefined || p.IsNull() || hub === undefined) return;
            hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onCast, true);
            hub.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onSelfDamaged, true);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        private triggerCloudStep(p: CDOTA_BaseNPC, attacker: CDOTA_BaseNPC | undefined): void {
            if (p.IsNull() || !p.IsAlive() || p.IsIllusion() || p.PassivesDisabled() || !Oh.isActiveCombatOrFreePractice(p)) return;
            const ab = Int.hasLearned(p, "monkey_king_mischief");
            if (ab === undefined) return;
            const icd = math.max(1.0, Oh.getOverhaulVal(ab, "mk_trickster_jab", "icd"));
            const now = GameRules.GetGameTime();
            if (now - this.lastProcAt < icd) return;
            this.lastProcAt = now;

            const oldPos = p.GetAbsOrigin();
            const invulnDur = Oh.getOverhaulVal(ab, "mk_trickster_jab", "invuln_duration");
            const stepDist = Oh.getOverhaulVal(ab, "mk_trickster_jab", "step_distance");
            const decoyDur = Oh.getOverhaulVal(ab, "mk_trickster_jab", "decoy_duration");

            ProjectileManager.ProjectileDodge(p);
            if (invulnDur > 0) {
                p.AddNewModifier(p, ab, "modifier_ot_oh_mk_cloud_step", { duration: invulnDur });
            }
            if (stepDist > 0) {
                Int.sidestepUnit(p, attacker !== undefined && !attacker.IsNull() ? attacker.GetAbsOrigin() : undefined, stepDist);
            }
            Int.spawnTimedDecoyProp(p, oldPos, decoyDur);
            const sweepRad = Tw.resolveUnitEffectiveRadius(p, math.max(150, Oh.getOverhaulVal(ab, "mk_trickster_jab", "sweep_radius")));
            const sweepDmg = Oh.getOverhaulVal(ab, "mk_trickster_jab", "sweep_damage");
            const disruptDur = Oh.getOverhaulVal(ab, "mk_trickster_jab", "taunt_duration");
            const critPct = Oh.getOverhaulVal(ab, "mk_trickster_jab", "crit_pct");
            const critWin = Oh.getOverhaulVal(ab, "mk_trickster_jab", "crit_window");
            Oh.burstFx({
                path: "particles/econ/items/monkey_king/arcana/fire/mk_arcana_fire_spring_ring_glyph.vpcf",
                pos: oldPos,
                radiusCp: 1,
                radius: sweepRad,
                owner: Int.fxOwner(p),
            });
            Tw.getItemEventHub()?.emitCombatSound("Hero_MonkeyKing.Transform.On", p, 0.25, 2);

            const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), oldPos, sweepRad, false);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable()) continue;
                if (sweepDmg > 0) Oh.dealOverhaulSpellDamage(p, e, ab, sweepDmg, DamageTypes.PHYSICAL);
                if (!e.IsNull() && e.IsAlive() && disruptDur > 0 && !e.IsMagicImmune()) {
                    Oh.applyGenericMsSlow(e, p, ab, 60, disruptDur);
                }
            }
            if (attacker !== undefined && !attacker.IsNull() && attacker.IsAlive() && attacker.GetTeamNumber() !== p.GetTeamNumber()) {
                attacker.Interrupt();
            }
            if (critWin > 0 && critPct > 100) {
                p.AddNewModifier(p, ab, "modifier_ot_oh_mk_ambush_strike", { duration: critWin, crit: critPct });
            }
        }
        private onCast(event: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || event?.ability === undefined || event.ability.IsNull()) return;
            if (event.ability.GetAbilityName() !== "monkey_king_mischief") return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull() && Int.isEligibleUnit(p)) {
                this.triggerCloudStep(p, undefined);
            }
        }
        private onSelfDamaged(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || event === undefined || event.damage <= 0) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || event.unit !== p || !Int.isEligibleUnit(p)) return;
            if (((event.damage_flags ?? 0) & (DamageFlag.HPLOSS | DamageFlag.REFLECTION)) !== 0) return;
            const att = event.attacker;
            if (att === undefined || att.IsNull() || att.GetTeamNumber() === p.GetTeamNumber()) return;
            const ab = Int.hasLearned(p, "monkey_king_mischief");
            if (ab === undefined) return;
            const threshPct = Oh.getOverhaulVal(ab, "mk_trickster_jab", "trigger_hp_pct");
            if (threshPct <= 0) return;
            const maxHp = math.max(1, p.GetMaxHealth());
            if (event.damage >= maxHp * (threshPct * 0.01) || p.IsStunned()) {
                this.triggerCloudStep(p, att);
            }
        }
    }

    // 3. Night Stalker Umbral Eclipse & Nocturnal Rend (`ns_umbral_eclipse`)
    @registerModifier(MOD_FILE, "modifier_ot_oh_ns_night_prey")
    class modifier_ot_oh_ns_night_prey extends UnitAmountModifier {
        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return "night_stalker_hunter_in_the_night";
        }
        OnCreated(params?: { as_slow?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            const slow = params?.as_slow ?? Oh.getOverhaulVal(this.GetAbility(), "ns_umbral_eclipse", "rend_as_slow");
            this.setAmount(math.max(0, slow));
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/nightstalker/nightstalker_ti10_silence/nightstalker_ti10_crimson_hands.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                const pp = p.GetAbsOrigin();
                ParticleManager.SetParticleControl(fx, 1, pp);
                ParticleManager.SetParticleControl(fx, 3, pp);
                this.AddParticle(fx, false, false, -1, false, false);
            }
        }
        OnRefresh(params?: { as_slow?: number }): void {
            if (!Tw.IS_SRV) return;
            if (params?.as_slow !== undefined) this.setAmount(math.max(this.amount, params.as_slow));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.nsPreyFuncs ??= [ModifierFunction.ATTACKSPEED_BONUS_CONSTANT, ModifierFunction.TOOLTIP]);
        }
        GetModifierAttackSpeedBonus_Constant(): number {
            return -this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_ns_eclipse")
    class modifier_ot_oh_ns_eclipse extends BaseModifier {
        private rendIcdByEnt: Record<number, number | undefined> = {};
        private healCredit?: HealCredit;
        private regIdx = -1;

        IsHidden(): boolean {
            return true;
        }
        IsPermanent(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        RemoveOnDeath(): boolean {
            return false;
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.rebindHubSubscriptions();
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.rebindHubSubscriptions();
        }
        public resetRoundState(): void {
            if (!Tw.IS_SRV) return;
            this.rendIcdByEnt = {};
        }
        public rebindHubSubscriptions(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            const idx = Oh.entIdxOf(p);
            this.regIdx = idx;
            if (idx >= 0 && Int.isEligibleUnit(p)) {
                S.nsCarrierEnts[idx] = p;
                if (p.IsAlive() && !p.PassivesDisabled() && Oh.isActiveCombatOrFreePractice(p)) {
                    Int.activateCombatNight(p);
                }
            }
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
                hub.subscribeAnyDeath(p, this, this.onAnyDeath);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (this.regIdx >= 0 && S.nsCarrierEnts[this.regIdx] === p) {
                S.nsCarrierEnts[this.regIdx] = undefined;
            }
            this.rendIcdByEnt = {};
            this.healCredit = undefined;
            Tw.getItemEventHub()?.unsubscribeMod(p, this);
        }
        private onAttackLanded(event: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || event === undefined || event.attacker !== this.GetParent()) return;
            const p = this.GetParent();
            const tgt = event.target;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                p.IsIllusion() ||
                p.PassivesDisabled() ||
                !Int.isEligibleUnit(p) ||
                !Oh.isActiveCombatOrFreePractice(p) ||
                GameRules.IsDaytime()
            ) {
                return;
            }
            if (
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.GetTeamNumber() === p.GetTeamNumber() ||
                tgt.IsBuilding() ||
                tgt.IsOther()
            ) {
                return;
            }
            const ab = Int.hasLearned(p, "night_stalker_hunter_in_the_night");
            if (ab === undefined) return;
            const tIdx = Oh.entIdxOf(tgt);
            if (tIdx < 0) return;
            const now = GameRules.GetGameTime();
            const prevAt = this.rendIcdByEnt[tIdx];
            const icd = math.max(1.0, Oh.getOverhaulVal(ab, "ns_umbral_eclipse", "rend_icd"));
            if (prevAt !== undefined) {
                const lowPct = Oh.getOverhaulVal(ab, "ns_umbral_eclipse", "rend_low_hp_pct");
                const hpPct = (tgt.GetHealth() / math.max(1, tgt.GetMaxHealth())) * 100;
                if (now - prevAt < icd || hpPct > lowPct) return;
            }
            this.rendIcdByEnt[tIdx] = now;

            const baseDmg = Oh.getOverhaulVal(ab, "ns_umbral_eclipse", "rend_base_damage");
            const missPct = Oh.getOverhaulVal(ab, "ns_umbral_eclipse", "rend_missing_hp_pct");
            const bossCap = Oh.getOverhaulVal(ab, "ns_umbral_eclipse", "rend_boss_cap");
            const healPct = Oh.getOverhaulVal(ab, "ns_umbral_eclipse", "rend_heal_pct");
            const asSlow = Oh.getOverhaulVal(ab, "ns_umbral_eclipse", "rend_as_slow");
            const slowDur = Oh.getOverhaulVal(ab, "ns_umbral_eclipse", "rend_slow_duration");
            const missingHp = math.max(0, tgt.GetMaxHealth() - tgt.GetHealth());
            let missPart = missingHp * (missPct * 0.01);
            if (bossCap > 0 && Oh.isBossUnit(tgt)) missPart = math.min(missPart, bossCap);
            const totalDmg = baseDmg + missPart;
            if (totalDmg > 0) {
                const dealt = Oh.dealOverhaulSpellDamage(p, tgt, ab, totalDmg, DamageTypes.PHYSICAL);
                if (dealt > 0 && healPct > 0 && !p.IsNull() && p.IsAlive()) {
                    (this.healCredit ??= new HealCredit()).heal(p, dealt * (healPct * 0.01), ab);
                }
            }
            if (!tgt.IsNull() && tgt.IsAlive() && !tgt.IsMagicImmune() && asSlow > 0 && slowDur > 0) {
                tgt.AddNewModifier(p, ab, "modifier_ot_oh_ns_night_prey", {
                    duration: Tw.scaleEnemyDebuffDur(p, tgt, slowDur),
                    as_slow: asSlow,
                });
            }
            Tw.getItemEventHub()?.emitCombatSound("Hero_Nightstalker.Void", tgt, 0.25, 2);
        }
        private onAnyDeath(dead: CDOTA_BaseNPC, attacker: CDOTA_BaseNPC | undefined): void {
            if (!Tw.IS_SRV || dead.IsNull()) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !p.IsAlive() || p.PassivesDisabled() || !Oh.isActiveCombatOrFreePractice(p)) return;
            if (dead.GetTeamNumber() === p.GetTeamNumber()) return;
            const marked = dead.FindModifierByNameAndCaster("modifier_ot_oh_ns_night_prey", p) !== undefined;
            if (attacker !== p && !marked) return;
            this.rendIcdByEnt = {};
            const ab = Int.hasLearned(p, "night_stalker_hunter_in_the_night");
            if (ab === undefined) return;
            const shave = Oh.getOverhaulVal(ab, "ns_umbral_eclipse", "kill_cd_shave");
            if (shave <= 0) return;
            const count = math.min(16, p.GetAbilityCount());
            for (let i = 0; i < count; i++) {
                const slotAb = p.GetAbilityByIndex(i);
                if (
                    slotAb === undefined ||
                    slotAb.IsNull() ||
                    slotAb.IsItem() ||
                    slotAb.IsPassive() ||
                    slotAb.IsHidden() ||
                    slotAb.IsToggle() ||
                    slotAb.GetLevel() <= 0 ||
                    slotAb.GetAbilityType() === AbilityTypes.ULTIMATE
                ) {
                    continue;
                }
                if (
                    typeof slotAb.GetMaxAbilityCharges === "function" &&
                    slotAb.GetMaxAbilityCharges(math.max(0, slotAb.GetLevel() - 1)) > 0
                ) {
                    continue;
                }
                const rem = slotAb.GetCooldownTimeRemaining();
                if (rem > 0.05) {
                    slotAb.EndCooldown();
                    const nextCd = rem - shave;
                    if (nextCd > 0.05) slotAb.StartCooldown(nextCd);
                }
            }
        }
    }

    // 4. Native PvE Bridge Visible Debuffs (`ancient_apparition_bone_chill`, `tusk_bitter_chill`, `doom_bringer_lvl_pain`)
    @registerModifier(MOD_FILE, "modifier_ot_oh_innate_as_slow")
    class modifier_ot_oh_innate_as_slow extends UnitAmountModifier {
        IsHidden(): boolean {
            return this.amount <= 0;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return "ancient_apparition_bone_chill";
        }
        OnCreated(params: { as_slow?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.setAmount(params?.as_slow ?? 25);
        }
        OnRefresh(params: { as_slow?: number }): void {
            if (!Tw.IS_SRV) return;
            this.setAmount(math.max(this.amount, params?.as_slow ?? 25));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.asSlowFuncs ??= [ModifierFunction.ATTACKSPEED_BONUS_CONSTANT, ModifierFunction.TOOLTIP]);
        }
        GetModifierAttackSpeedBonus_Constant(): number {
            return -this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_tusk_chill_aura")
    class modifier_ot_oh_tusk_chill_aura extends BaseModifier {
        IsHidden(): boolean {
            return true;
        }
        IsPermanent(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        RemoveOnDeath(): boolean {
            return false;
        }
        IsAura(): boolean {
            return true;
        }
        IsAuraActiveOnDeath(): boolean {
            return false;
        }
        GetModifierAura(): string {
            return "modifier_ot_oh_tusk_chill_debuff";
        }
        GetAuraRadius(): number {
            const ab = this.GetAbility();
            const r = ab !== undefined && !ab.IsNull() ? ab.GetSpecialValueFor("radius") : 0;
            return r > 0 ? r : 350;
        }
        GetAuraDuration(): number {
            return 0.5;
        }
        GetAuraSearchTeam(): UnitTargetTeam {
            return UnitTargetTeam.ENEMY;
        }
        GetAuraSearchType(): UnitTargetType {
            return UnitTargetType.HERO + UnitTargetType.BASIC;
        }
        GetAuraSearchFlags(): UnitTargetFlags {
            return UnitTargetFlags.NONE;
        }
        GetAuraEntityReject(target: CDOTA_BaseNPC): boolean {
            if (!Tw.IS_SRV) return false;
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                p.PassivesDisabled() ||
                !Oh.isActiveCombatOrFreePractice(p) ||
                target === undefined ||
                target.IsNull() ||
                target.IsRealHero()
            ) {
                return true;
            }
            return false;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_tusk_chill_debuff")
    class modifier_ot_oh_tusk_chill_debuff extends UnitAmountModifier {
        IsHidden(): boolean {
            return this.amount <= 0;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            return "tusk_bitter_chill";
        }
        private syncSlow(): void {
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull()) return;
            const raw = ab !== undefined && !ab.IsNull() ? ab.GetSpecialValueFor("attack_speed_slow") : 0;
            const baseSlow = raw > 0 ? raw : 20;
            const mult = Oh.countsAsHeroForOverhaul(p) ? 1.0 : 0.5;
            this.setAmount(math.max(1, math.floor(baseSlow * mult + 0.5)));
        }
        OnCreated(): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.syncSlow();
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.syncSlow();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.asSlowFuncs ??= [ModifierFunction.ATTACKSPEED_BONUS_CONSTANT, ModifierFunction.TOOLTIP]);
        }
        GetModifierAttackSpeedBonus_Constant(): number {
            return -this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_doom_lvl_pain_curse")
    class modifier_ot_oh_doom_lvl_pain_curse extends BaseModifier implements DoomLvlPainCurseView {
        private accumDmg = 0;
        private burstPct = 0;
        private radius = 0;
        private erupted = false;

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
            return "doom_bringer_lvl_pain";
        }
        OnCreated(params: { pct?: number; radius?: number }): void {
            if (!Tw.IS_SRV) return;
            this.accumDmg = 0;
            this.erupted = false;
            const ab = this.GetAbility();
            const p = this.GetParent();
            this.burstPct = math.max(0, params?.pct ?? Oh.getOverhaulVal(ab, "doom_lvl_pain_pve", "pve_burst_pct"));
            this.radius = math.max(0, params?.radius ?? Oh.getOverhaulVal(ab, "doom_lvl_pain_pve", "pve_radius"));
            if (p !== undefined && !p.IsNull()) {
                const dur = math.max(0.5, this.GetDuration());
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/units/heroes/hero_doom_bringer/doom_bringer_lvl_pain.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(fx, 1, Vector(this.radius, dur, 0));
                ParticleManager.SetParticleControl(fx, 3, pos);
                ParticleManager.SetParticleControl(fx, 10, Vector(dur, 0, 0));
                ParticleManager.SetParticleControl(fx, 12, Vector(1, 0, 0));
                this.AddParticle(fx, false, false, -1, false, false);
            }
        }
        public recordDamage(dmg: number): void {
            if (!Tw.IS_SRV || this.erupted || dmg <= 0) return;
            this.accumDmg += dmg;
            const pending = math.floor(this.accumDmg * (this.burstPct * 0.01) + 0.5);
            if (pending !== this.GetStackCount()) this.SetStackCount(pending);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV || this.erupted) return;
            this.erupted = true;
            if ((globalThis as { __otInPostObjectiveRout?: boolean }).__otInPostObjectiveRout === true) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            const ab = this.GetAbility();
            if (
                p === undefined ||
                p.IsNull() ||
                c === undefined ||
                c.IsNull() ||
                !Oh.isActiveCombatOrFreePractice(c, true)
            ) {
                return;
            }
            const effPct = this.burstPct > 0 ? this.burstPct : Oh.getOverhaulVal(ab, "doom_lvl_pain_pve", "pve_burst_pct");
            const burstDmg = this.accumDmg * (effPct * 0.01);
            if (burstDmg <= 0 || this.radius <= 0) return;
            const pos = p.GetAbsOrigin();
            const fxOwn = Int.fxOwner(c);
            Oh.burstFx({
                path: "particles/econ/items/doom/doom_f2p_death_effect/doom_bringer_f2p_death_ground.vpcf",
                pos,
                owner: fxOwn,
            });
            const effRad = this.radius > 0 ? this.radius : Oh.getOverhaulVal(ab, "doom_lvl_pain_pve", "pve_radius");
            Oh.burstFx({
                path: "particles/econ/events/fall_2022/shivas/shivas_guard_fall2022_active_h.vpcf",
                pos,
                owner: fxOwn,
            });
            Tw.getItemEventHub()?.emitCombatSound("Hero_DoomBringer.InfernalBlade.Target", p, 0.18, 2);
            const enemies = Oh.queryOverhaulEnemies(c.GetTeamNumber(), pos, effRad, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsMagicImmune()) continue;
                Oh.dealOverhaulSpellDamage(
                    c,
                    e,
                    ab,
                    burstDmg,
                    DamageTypes.MAGICAL,
                    DamageFlag.NO_SPELL_AMPLIFICATION,
                );
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.tooltipOnlyFuncs ??= [ModifierFunction.TOOLTIP]);
        }
        OnTooltip(): number {
            return this.GetStackCount();
        }
    }

    // 5. Consolidated Innate Carrier (0 Hz, zero global ON_ATTACK_FAIL, zero passive Spell Amp stat-stick)
    @registerModifier(MOD_FILE, "modifier_ot_oh_innate_carrier")
    class modifier_ot_oh_innate_carrier extends BaseModifier implements CarrierRuntimeView {
        public uproarCredit?: HealCredit;
        public innMask = 0;
        public bridgeMask = 0;
        public pbDmgAccum = 0;
        public pbBridgedStacks = 0;
        public pbLastChargeFxAt = -99;

        private subCast = false;
        private subDoomDmg = false;
        private subDmgUnit?: CDOTA_BaseNPC;
        private damageRoundGen = -1;
        private rearmStartedAt = -1;
        private rearmChanDur = 0;

        IsHidden(): boolean {
            return true;
        }
        IsPermanent(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.refreshCarrierState();
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.refreshCarrierState();
        }
        OnRespawn(event: ModifierUnitEvent): void {
            if (Tw.IS_SRV && event.unit === this.GetParent()) this.rebindHubSubscriptions();
        }
        public rebindHubSubscriptions(): void {
            if (!Tw.IS_SRV) return;
            this.subCast = false;
            this.subDoomDmg = false;
            if (this.subDmgUnit && !this.subDmgUnit.IsNull() && this.subDmgUnit !== this.GetParent()) {
                Tw.getItemEventHub()?.unsubscribeMod(this.subDmgUnit, this);
            }
            this.subDmgUnit = undefined;
            this.refreshCarrierState();
        }
        private syncSubscriptions(p: CDOTA_BaseNPC, anchor: CDOTA_BaseNPC): void {
            const hub = Tw.getItemEventHub();
            if (hub === undefined) return;
            const needCast = (this.innMask & (InnBit.SHAMAN_WARDS | InnBit.TINKER_EUREKA | InnBit.PB_UPROAR)) !== 0;
            if (needCast && !this.subCast) {
                this.subCast = true;
                hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onCast, true);
            }
            const needDmg = (this.innMask & InnBit.PB_UPROAR) !== 0;
            if (needDmg && this.subDmgUnit !== anchor && !anchor.IsNull()) {
                if (this.subDmgUnit !== undefined && !this.subDmgUnit.IsNull() && this.subDmgUnit !== p) {
                    hub.unsubscribeMod(this.subDmgUnit, this);
                }
                this.subDmgUnit = anchor;
                hub.subscribeTarget(anchor, "ON_TAKEDAMAGE", this, this.onAnchorDamaged, true);
            }
            if ((this.bridgeMask & BridgeBit.DOOM_LVL_PAIN) !== 0 && !this.subDoomDmg) {
                this.subDoomDmg = true;
                hub.subscribeSource(p, "ON_TAKEDAMAGE", this, this.onDealDamage, true, true);
            }
        }
        permanentSpellAmp(): number {
            return 0;
        }
        private refreshCarrierState(): void {
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            const masks = Int.scanCarrierMasks(p);
            this.innMask = masks.inn;
            if ((masks.inn & InnBit.PB_UPROAR) === 0) {
                this.uproarCredit = undefined;
                this.pbBridgedStacks = 0;
            }
            this.bridgeMask = masks.br;
            const eligible = Int.isEligibleUnit(p);
            const idx = Oh.entIdxOf(p);
            Int.setBridgeMask(idx, eligible ? (this.bridgeMask & BRIDGE_FILTER_MASK) : 0);

            if (eligible && (this.bridgeMask & BridgeBit.TUSK_CHILL) !== 0) {
                const tuskAb = Int.hasLearned(p, "tusk_bitter_chill");
                const existingAura = p.FindModifierByName("modifier_ot_oh_tusk_chill_aura");
                if (existingAura === undefined || existingAura.IsNull()) {
                    p.AddNewModifier(p, tuskAb ?? this.GetAbility(), "modifier_ot_oh_tusk_chill_aura", {});
                } else {
                    existingAura.ForceRefresh();
                }
            } else {
                p.RemoveModifierByName("modifier_ot_oh_tusk_chill_aura");
            }

            const anchor = Oh.resolveTangibleAllyAnchor(p);
            if (eligible) {
                this.syncSubscriptions(p, anchor);
            }
        }
        private onAnchorDamaged(params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || params.unit !== this.subDmgUnit || params.damage <= 0) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !Int.isEligibleUnit(p)) return;
            if (this.damageRoundGen !== S.roundGen) {
                this.damageRoundGen = S.roundGen;
                this.pbDmgAccum = 0;
                this.pbBridgedStacks = 0;
            }
            Int.handlePrimalUproarDamage(this, p, params.unit, params.attacker, params.damage, params.damage_flags ?? 0);
        }
        private onDealDamage(params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || (this.bridgeMask & BridgeBit.DOOM_LVL_PAIN) === 0 || params === undefined) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !Int.isEligibleUnit(p)) return;
            Int.handleDoomLvlPainDamage(p, params.unit, params.damage ?? 0, params.inflictor, params.damage_flags ?? 0);
        }
        private onCast(params: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || params?.ability === undefined || params.ability.IsNull()) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !Int.isEligibleUnit(p)) return;
            const ab = params.ability;
            const abName = ab.GetAbilityName();
            if (
                (this.innMask & InnBit.SHAMAN_WARDS) !== 0 &&
                (abName === "shadow_shaman_mass_serpent_ward" ||
                    abName === "shadow_shaman_voodoo" ||
                    abName === "shadow_shaman_urnaconda")
            ) {
                Oh.scheduleOverhaulTimer(0.1, () => {
                    if (!p.IsNull() && p.IsAlive()) Int.phaseNearbyShamanWards(p, Oh.resolveTangibleAllyAnchor(p), ab);
                    return undefined;
                });
                Oh.scheduleOverhaulTimer(0.4, () => {
                    if (!p.IsNull() && p.IsAlive()) Int.phaseNearbyShamanWards(p, Oh.resolveTangibleAllyAnchor(p), ab);
                    return undefined;
                });
            }
            if ((this.innMask & InnBit.TINKER_EUREKA) !== 0 && !ab.IsItem() && !p.PassivesDisabled()) {
                const eurekaAb = Int.hasLearned(p, "tinker_eureka");
                if (eurekaAb !== undefined) {
                    if (abName === "tinker_rearm") {
                        const chanDur = typeof ab.GetChannelTime === "function" ? ab.GetChannelTime() : 0;
                        if (chanDur <= 0.05) {
                            Int.triggerTinkerRearmOverclock(p, eurekaAb);
                        } else {
                            this.rearmStartedAt = GameRules.GetGameTime();
                            this.rearmChanDur = chanDur;
                        }
                    } else if (!ab.IsPassive() && !ab.IsToggle() && p.HasModifier("modifier_ot_oh_tinker_overclock")) {
                        Int.consumeTinkerOverclock(p, eurekaAb, ab, params.target);
                    }
                }
            }
            if ((this.innMask & InnBit.PB_UPROAR) !== 0 && abName === "primal_beast_uproar") {
                Int.firePrimalSeismicEruption(this, p, ab);
            }
        }
        OnAbilityEndChannel(event: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || (this.innMask & InnBit.TINKER_EUREKA) === 0 || event === undefined) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || event.unit !== p || !p.IsAlive() || p.PassivesDisabled()) return;
            if (!Int.isEligibleUnit(p)) return;
            const ab = event.ability;
            if (ab === undefined || ab.IsNull() || ab.GetAbilityName() !== "tinker_rearm") return;
            const startedAt = this.rearmStartedAt;
            const chanDur = this.rearmChanDur;
            this.rearmStartedAt = -1;
            this.rearmChanDur = 0;
            if (startedAt < 0 || chanDur <= 0) return;
            if (GameRules.GetGameTime() - startedAt < chanDur - 0.15) return;
            const eurekaAb = Int.hasLearned(p, "tinker_eureka");
            if (eurekaAb !== undefined) {
                Int.triggerTinkerRearmOverclock(p, eurekaAb);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const idx = Oh.entIdxOf(p);
            if (p !== undefined && !p.IsNull()) {
                p.RemoveModifierByName("modifier_ot_oh_tusk_chill_aura");
                p.RemoveModifierByName("modifier_ot_oh_tinker_overclock");
            }
            Int.setBridgeMask(idx, 0);
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.unsubscribeMod(p, this);
                if (this.subDmgUnit !== undefined && !this.subDmgUnit.IsNull() && this.subDmgUnit !== p) {
                    hub.unsubscribeMod(this.subDmgUnit, this);
                }
            }
            this.subDmgUnit = undefined;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.carrierFuncs ??= [
                ModifierFunction.ON_RESPAWN,
                ModifierFunction.ON_ABILITY_END_CHANNEL,
            ]);
        }
    }

    /** Retained client-VM registration symbol (inert under Strict Zero-Buff Lock). */
    @registerModifier(MOD_FILE, "modifier_ot_oh_innate_carrier_stats")
    class modifier_ot_oh_innate_carrier_stats extends UnitAmountModifier {
        IsHidden(): boolean {
            return true;
        }
        IsPermanent(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        RemoveOnDeath(): boolean {
            return false;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.carrierStatFuncs ??= [ModifierFunction.SPELL_AMPLIFY_PERCENTAGE]);
        }
        GetModifierSpellAmplify_Percentage(): number {
            return this.amount;
        }
    }
}

// ============================================================================
// GROUP B: BOSS-ONLY `ot_ringmaster_dark_carnival_souvenirs` (75/50/25% HP ENCORE)
// ============================================================================

function registerRingmasterBossInnate(): void {
    @registerAbility("ot_ringmaster_dark_carnival_souvenirs")
    class ot_ringmaster_dark_carnival_souvenirs extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_oh_ringmaster_barker";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_ringmaster_tonic")
    class modifier_ot_oh_ringmaster_tonic extends UnitAmountModifier {
        IsHidden(): boolean {
            return false;
        }
        IsBuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return "ringmaster_dark_carnival_souvenirs";
        }
        OnCreated(params?: { sr?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.setAmount(params?.sr ?? Oh.getOverhaulVal(this.GetAbility(), "ringmaster_carnival_barker", "tonic_status_res_pct"));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.ringmasterTonicFuncs ??= [
                ModifierFunction.STATUS_RESISTANCE_STACKING,
                ModifierFunction.MODEL_SCALE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierStatusResistanceStacking(): number {
            return this.amount;
        }
        GetModifierModelScale(): number {
            return 25;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_ringmaster_barker")
    class modifier_ot_oh_ringmaster_barker extends BaseModifier implements ActiveBarkerView {
        private firedMask = 0;
        private regIdx = -1;

        IsHidden(): boolean {
            return false;
        }
        IsPermanent(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            return "ringmaster_dark_carnival_souvenirs";
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                this.regIdx = Oh.entIdxOf(p);
                if (this.regIdx >= 0) S.activeBarkers[this.regIdx] = this;
                Tw.getItemEventHub()?.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onSelfDamaged, true);
            }
            this.resetRoundState();
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                Tw.getItemEventHub()?.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onSelfDamaged, true);
            }
        }
        public resetRoundState(): void {
            if (!Tw.IS_SRV || this.IsNull()) return;
            this.firedMask = 0;
            const p = this.GetParent();
            // Keep stack count 0 during prep on GOODGUYS so boss_valuation never inflates budget.
            const showCount = p !== undefined && !p.IsNull() && p.GetTeamNumber() === DotaTeam.BADGUYS ? 3 : 0;
            if (this.GetStackCount() !== showCount) this.SetStackCount(showCount);
        }
        private updateRemainingBadge(p: CDOTA_BaseNPC): void {
            if (p.GetTeamNumber() !== DotaTeam.BADGUYS) return;
            let rem = 0;
            if ((this.firedMask & 1) === 0) rem += 1;
            if ((this.firedMask & 2) === 0) rem += 1;
            if ((this.firedMask & 4) === 0) rem += 1;
            if (this.GetStackCount() !== rem) this.SetStackCount(rem);
        }
        private onSelfDamaged(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || event === undefined || event.damage <= 0) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || event.unit !== p || !p.IsAlive() || p.PassivesDisabled()) return;
            if (!Oh.isActiveCombatOrFreePractice(p)) return;
            if (this.firedMask === 7) return;
            const ab = this.GetAbility();
            const hpPct = (p.GetHealth() / math.max(1, p.GetMaxHealth())) * 100;
            const fxOwn = Int.fxOwner(p);

            // 75% HP — Funhouse Mirror: dispel + disjoint + 350u sidestep + brief decoy prop
            const mirrorThresh = Int.val(ab, "ringmaster_carnival_barker", "mirror_hp_pct", 75);
            if ((this.firedMask & 1) === 0 && hpPct <= mirrorThresh) {
                this.firedMask |= 1;
                this.updateRemainingBadge(p);
                const oldPos = p.GetAbsOrigin();
                p.Purge(false, true, false, false, false);
                ProjectileManager.ProjectileDodge(p);
                const leap = Int.val(ab, "ringmaster_carnival_barker", "mirror_leap_distance", 350);
                const decoyDur = Int.val(ab, "ringmaster_carnival_barker", "mirror_decoy_duration", 1.5);
                Int.sidestepUnit(p, event.attacker !== undefined && !event.attacker.IsNull() ? event.attacker.GetAbsOrigin() : undefined, leap);
                Int.spawnTimedDecoyProp(p, oldPos, decoyDur);
                Oh.burstFx({
                    path: "particles/econ/items/ringmaster/cogliacci/cogliacci_base_attack_hit.vpcf",
                    pos: oldPos,
                    extraPosCps: [3],
                    owner: fxOwn,
                });
                Tw.getItemEventHub()?.emitCombatSound("Hero_Ringmaster.EscapeAct.Cast", p, 0.25, 2);
            }

            // 50% HP — Strongman Tonic: scale-up + max-HP barrier + 50% Status Resistance
            const tonicThresh = Int.val(ab, "ringmaster_carnival_barker", "tonic_hp_pct", 50);
            if ((this.firedMask & 2) === 0 && hpPct <= tonicThresh) {
                this.firedMask |= 2;
                this.updateRemainingBadge(p);
                const barPct = Int.val(ab, "ringmaster_carnival_barker", "tonic_barrier_pct", 18);
                const srPct = Int.val(ab, "ringmaster_carnival_barker", "tonic_status_res_pct", 50);
                const tonicDur = math.max(1.0, Int.val(ab, "ringmaster_carnival_barker", "tonic_duration", 5.0));
                if (barPct > 0) {
                    Oh.applyAllDamageBarrier(p, p, ab, p.GetMaxHealth() * (barPct * 0.01), tonicDur);
                }
                p.AddNewModifier(p, ab, "modifier_ot_oh_ringmaster_tonic", { duration: tonicDur, sr: srPct });
                Oh.burstFx({
                    path: "particles/econ/items/ringmaster/cogliacci/cogliacci_base_attack_hit.vpcf",
                    ent: p,
                    pos: p.GetAbsOrigin(),
                    extraPosCps: [3],
                    owner: fxOwn,
                });
                Tw.getItemEventHub()?.emitCombatSound("Hero_Ringmaster.Spotlight.Cast", p, 0.25, 2);
            }

            // 25% HP — Whoopee Cushion: telegraphed 380r gag-cloud burst + slow + melee knockback
            const cushionThresh = Int.val(ab, "ringmaster_carnival_barker", "cushion_hp_pct", 25);
            if ((this.firedMask & 4) === 0 && hpPct <= cushionThresh) {
                this.firedMask |= 4;
                this.updateRemainingBadge(p);
                const blastPos = p.GetAbsOrigin();
                const delay = math.max(0.2, Int.val(ab, "ringmaster_carnival_barker", "cushion_delay", 0.6));
                const rad = Tw.resolveUnitEffectiveRadius(p, math.max(180, Int.val(ab, "ringmaster_carnival_barker", "cushion_radius", 380)));
                const dmg = Int.val(ab, "ringmaster_carnival_barker", "cushion_damage", 0);
                const slowPct = Int.val(ab, "ringmaster_carnival_barker", "cushion_slow_pct", 35);
                const slowDur = Int.val(ab, "ringmaster_carnival_barker", "cushion_slow_duration", 2.5);
                const kb = Int.val(ab, "ringmaster_carnival_barker", "cushion_knockback", 320);

                Oh.burstFx({
                    path: "particles/econ/items/ringmaster/cogliacci/cogliacci_dagger_target_impact.vpcf",
                    pos: blastPos,
                    owner: fxOwn,
                });
                const epoch = Tw.itemRoundEpoch();
                Oh.scheduleOverhaulTimer(delay, () => {
                    if (epoch !== Tw.itemRoundEpoch() || p.IsNull()) return undefined;
                    Oh.burstFx({
                        path: "particles/econ/items/ringmaster/cogliacci/cogliacci_whip_ground_slash.vpcf",
                        pos: blastPos,
                        cp1Pos: blastPos,
                        owner: fxOwn,
                    });
                    Tw.getItemEventHub()?.emitCombatSound("Hero_Ringmaster.WhoopeeCushion.Landed", p, 0.25, 2);
                    const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), blastPos, rad, true);
                    for (let i = 0; i < enemies.length; i++) {
                        const e = enemies[i];
                        if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsMagicImmune()) continue;
                        if (dmg > 0) Oh.dealOverhaulSpellDamage(p, e, ab, dmg, DamageTypes.MAGICAL);
                        if (!e.IsNull() && e.IsAlive()) {
                            if (slowPct > 0 && slowDur > 0) Oh.applyGenericMsSlow(e, p, ab, slowPct, slowDur);
                            if (kb > 0) Int.applyKnockbackFrom(p, e, ab, blastPos, kb, 0.35);
                        }
                    }
                    return undefined;
                });
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            if (this.regIdx >= 0 && S.activeBarkers[this.regIdx] === this) {
                S.activeBarkers[this.regIdx] = undefined;
            }
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }
}

// ============================================================================
// GROUP C: BOSS-ONLY `ot_oracle_prognosticate` (PROPHECY OF DUALITY, BREAK-RESPECTING)
// ============================================================================

function registerOracleBossInnate(): void {
    @registerAbility("ot_oracle_prognosticate")
    class ot_oracle_prognosticate extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_oh_oracle_tarot";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_oracle_fate_omen")
    class modifier_ot_oh_oracle_fate_omen extends BaseModifier implements OracleFateOmenView {
        private accumDmg = 0;
        private burstPct = 25;
        private minDmg = 12;
        private omenRad = 320;
        private detonated = false;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return "oracle_false_promise";
        }
        OnCreated(params?: { pct?: number; min?: number; rad?: number }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.accumDmg = 0;
            this.detonated = false;
            this.burstPct = params?.pct ?? Int.val(ab, "oracle_diviners_deck", "ruin_burst_pct", 25);
            this.minDmg = params?.min ?? Int.val(ab, "oracle_diviners_deck", "ruin_min_damage", 0);
            this.omenRad = params?.rad ?? Int.val(ab, "oracle_diviners_deck", "omen_radius", 320);
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                Tw.getItemEventHub()?.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onVictimDamaged, true);
            }
        }
        private onVictimDamaged(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || this.detonated || event === undefined || event.damage <= 0) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p === undefined || p.IsNull() || event.unit !== p || c === undefined || c.IsNull()) return;
            if (event.attacker !== c) return;
            const inf = event.inflictor;
            if (inf === undefined || inf.IsNull() || inf.IsItem() || inf === this.GetAbility()) return;
            if (((event.damage_flags ?? 0) & (DamageFlag.HPLOSS | DamageFlag.REFLECTION | DamageFlag.NO_SPELL_AMPLIFICATION)) !== 0) {
                return;
            }
            this.recordSpellDamage(event.damage);
        }
        public recordSpellDamage(dmg: number): void {
            if (!Tw.IS_SRV || this.detonated || dmg <= 0) return;
            this.accumDmg += dmg;
            const pending = math.floor(math.max(this.minDmg, this.accumDmg * (this.burstPct * 0.01)) + 0.5);
            if (pending !== this.GetStackCount()) this.SetStackCount(pending);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV || this.detonated) return;
            this.detonated = true;
            const p = this.GetParent();
            Tw.getItemEventHub()?.unsubscribeMod(p, this);
            // Dispelled early -> clean counterplay with zero detonation.
            if (this.GetRemainingTime() > 0.08) return;
            const c = this.GetCaster();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || !p.IsAlive() || c === undefined || c.IsNull() || !Oh.isActiveCombatOrFreePractice(c)) {
                return;
            }
            const totalDmg = math.max(this.minDmg, this.accumDmg * (this.burstPct * 0.01));
            const pos = p.GetAbsOrigin();
            Oh.burstFx({
                path: "particles/econ/items/oracle/oracle_carnival/oracle_carnival_fortune_aoe.vpcf",
                pos,
                radiusCp: 2,
                radius: this.omenRad,
                owner: Int.fxOwner(c),
            });
            Tw.getItemEventHub()?.emitCombatSound("Hero_Oracle.PurifyingFlames.Damage", p, 0.2, 2);
            if (totalDmg > 0) {
                const foes = Oh.queryOverhaulEnemies(c.GetTeamNumber(), pos, this.omenRad, true);
                let hitMarked = false;
                for (let i = 0; i < foes.length; i++) {
                    const e = foes[i];
                    if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsMagicImmune()) continue;
                    if (e === p) hitMarked = true;
                    Oh.dealOverhaulSpellDamage(c, e, ab, totalDmg, DamageTypes.MAGICAL, DamageFlag.NO_SPELL_AMPLIFICATION);
                }
                if (!hitMarked && !p.IsNull() && p.IsAlive() && !p.IsMagicImmune()) {
                    Oh.dealOverhaulSpellDamage(c, p, ab, totalDmg, DamageTypes.MAGICAL, DamageFlag.NO_SPELL_AMPLIFICATION);
                }
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.tooltipOnlyFuncs ??= [ModifierFunction.TOOLTIP]);
        }
        OnTooltip(): number {
            return this.GetStackCount();
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_oracle_deferred_ward")
    class modifier_ot_oh_oracle_deferred_ward extends AbilityBarrier {
        private healPct = 50;

        IsHidden(): boolean {
            return false;
        }
        IsBuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return "oracle_false_promise";
        }
        GetEffectName(): string {
            return "particles/econ/items/oracle/oracle_final_prophecy/oracle_final_prophecy_arm_rays.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        OnCreated(params?: { shield?: number; heal_pct?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.healPct = params?.heal_pct ?? Int.val(this.GetAbility(), "oracle_diviners_deck", "grace_heal_pct", 50);
            if (params?.shield !== undefined && params.shield > 0) {
                this.setBarrier(params.shield);
            }
        }
        OnRefresh(params?: { shield?: number; heal_pct?: number }): void {
            if (!Tw.IS_SRV) return;
            if (params?.heal_pct !== undefined) this.healPct = params.heal_pct;
            if (params?.shield !== undefined && params.shield > 0) {
                this.setBarrier(math.max(this.amount, params.shield));
            }
        }
        OnDestroy(): void {
            super.OnDestroy();
            if (!Tw.IS_SRV) return;
            // On natural expiry (not dispelled early), convert unspent barrier into burst heal.
            if (this.GetRemainingTime() > 0.08 || this.amount <= 0 || this.healPct <= 0) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || !p.IsAlive() || ab === undefined || ab.IsNull() || !Oh.isActiveCombatOrFreePractice(p)) return;
            healFromSource(ab, p, this.amount * (this.healPct * 0.01));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.oracleWardFuncs ??= [ModifierFunction.INCOMING_DAMAGE_CONSTANT]);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_oracle_tarot")
    class modifier_ot_oh_oracle_tarot extends BaseModifier {
        private owner?: CDOTA_BaseNPC;
        private index = -1;
        private nextIsMoon = false;

        IsHidden(): boolean {
            return false;
        }
        IsPermanent(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return false;
        }
        RemoveOnDeath(): boolean {
            return false;
        }
        GetTexture(): string {
            return "oracle_false_promise";
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const idx = Oh.entIdxOf(p);
            if (idx < 0) return;
            this.owner = p;
            this.index = idx;
            this.nextIsMoon = false;
            this.SetStackCount(1);
            const map = UnitStateSoA.innateAmps;
            let record = map[idx];
            if (record?.carrier !== p) record = map[idx] = { carrier: p };
            record.tarot = this;
            Tw.getItemEventHub()?.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onOwnerCast, true);
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            if (!this.owner) {
                this.OnCreated();
            } else {
                Tw.getItemEventHub()?.subscribeSource(this.owner, "ON_ABILITY_FULLY_CAST", this, this.onOwnerCast, true);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
            const record = UnitStateSoA.innateAmps[this.index];
            if (record?.tarot === this) {
                record.tarot = undefined;
                if (record.barrierRound !== S.roundGen) {
                    UnitStateSoA.innateAmps[this.index] = undefined;
                }
            }
        }
        public refreshValues(): void {
            // Prophecy of Duality carries zero permanent stat-stick values (Strict Zero-Buff Lock).
        }
        public grantOpeningBarrier(): void {
            // Reset per-unit duality cycle at round start (Sun = 1, Moon = 2).
            if (!Tw.IS_SRV || this.IsNull()) return;
            this.nextIsMoon = false;
            this.SetStackCount(1);
        }
        private pickLowestHpAlly(p: CDOTA_BaseNPC): CDOTA_BaseNPC {
            const allies = FindUnitsInRadius(
                p.GetTeamNumber(),
                p.GetAbsOrigin(),
                undefined,
                1600,
                UnitTargetTeam.FRIENDLY,
                UnitTargetType.HERO,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
                false,
            );
            let best: CDOTA_BaseNPC = p;
            let bestFrac = p.GetHealth() / math.max(1, p.GetMaxHealth());
            for (let i = 0; i < allies.length; i++) {
                const a = allies[i];
                if (a === undefined || a.IsNull() || !a.IsAlive() || a.IsIllusion()) continue;
                const frac = a.GetHealth() / math.max(1, a.GetMaxHealth());
                if (frac < bestFrac) {
                    bestFrac = frac;
                    best = a;
                }
            }
            return best;
        }
        private onOwnerCast(event: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || event?.ability === undefined || event.ability.IsNull()) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !p.IsAlive() || p.PassivesDisabled()) return;
            if (!Oh.isActiveCombatOrFreePractice(p)) return;
            const castAb = event.ability;
            if (castAb.IsItem() || castAb.IsPassive() || castAb.IsToggle()) return;
            const ab = this.GetAbility();
            const dur = math.max(0.8, Int.val(ab, "oracle_diviners_deck", "omen_duration", 2.5));
            const isMoon = this.nextIsMoon;
            this.nextIsMoon = !isMoon;
            this.SetStackCount(this.nextIsMoon ? 2 : 1);

            if (!isMoon) {
                // Foretold Ruin (Sun): stamp enemy with 2.5s Delayed Fate Omen
                let enemy =
                    event.target !== undefined &&
                    !event.target.IsNull() &&
                    event.target.IsAlive() &&
                    event.target.GetTeamNumber() !== p.GetTeamNumber()
                        ? event.target
                        : undefined;
                if (enemy === undefined) {
                    const search = Int.val(ab, "oracle_diviners_deck", "omen_search_radius", 1200);
                    const near = Oh.queryOverhaulEnemies(p.GetTeamNumber(), p.GetAbsOrigin(), search, true);
                    enemy = Oh.pickClosestEnemy(near, p.GetAbsOrigin().x, p.GetAbsOrigin().y);
                }
                if (enemy === undefined || enemy.IsMagicImmune()) return;
                enemy.AddNewModifier(p, ab, "modifier_ot_oh_oracle_fate_omen", {
                    duration: Tw.scaleEnemyDebuffDur(p, enemy, dur),
                    pct: Int.val(ab, "oracle_diviners_deck", "ruin_burst_pct", 25),
                    min: Int.val(ab, "oracle_diviners_deck", "ruin_min_damage", 0),
                    rad: Int.val(ab, "oracle_diviners_deck", "omen_radius", 320),
                });
            } else {
                // Foretold Grace (Moon): wrap Oracle or lower-HP Twin in 2.5s Deferred Ward
                const ally = this.pickLowestHpAlly(p);
                const barrierPct = Int.val(ab, "oracle_diviners_deck", "grace_barrier_pct", 12);
                const healPct = Int.val(ab, "oracle_diviners_deck", "grace_heal_pct", 50);
                const shield = ally.GetMaxHealth() * (barrierPct * 0.01);
                if (shield > 0) {
                    ally.AddNewModifier(p, ab, "modifier_ot_oh_oracle_deferred_ward", {
                        duration: dur,
                        shield,
                        heal_pct: healPct,
                    });
                    Oh.burstFx({
                        path: "particles/econ/items/oracle/oracle_carnival/oracle_carnival_base_attack_explosion.vpcf",
                        ent: ally,
                        pos: ally.GetAbsOrigin(),
                        extraPosCps: [3],
                        owner: Int.fxOwner(p),
                    });
                    Tw.getItemEventHub()?.emitCombatSound("Hero_Oracle.FalsePromise.Cast", ally, 0.25, 2);
                }
            }
        }
    }
}

// ============================================================================
// GROUP D: SLARK `ot_slark_saltwater_shiv` (100% DEBUFF-ONLY ON SLARK + BRINE RUPTURE)
// ============================================================================

function registerSlarkSaltwaterShiv(): void {
    const OID = "slark_saltwater_shiv";

    interface SaltwaterOrbModApi extends CDOTA_Buff {
        queuePrepaidManual(target?: CDOTA_BaseNPC): void;
        clearPrepaidManual(): void;
    }

    @registerAbility("ot_slark_saltwater_shiv")
    class ot_slark_saltwater_shiv extends BaseAbility {
        GetCastRange(location: Vector, target: CDOTA_BaseNPC | undefined): number {
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && typeof caster.Script_GetAttackRange === "function") {
                const isRanged = typeof caster.IsRangedAttacker === "function" && caster.IsRangedAttacker();
                const buf = isRanged ? 0 : Int.val(this, OID, "melee_range_buffer", 50);
                return caster.Script_GetAttackRange() + buf;
            }
            return super.GetCastRange(location, target);
        }
        GetIntrinsicModifierName(): string {
            return "modifier_ot_oh_saltwater_orb";
        }
        OnUpgrade(): void {
            if (Tw.IS_SRV && this.GetLevel() === 1 && !this.GetAutoCastState()) {
                this.ToggleAutoCast();
            }
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            const target = this.GetCursorTarget();
            if (caster === undefined || caster.IsNull() || target === undefined || target.IsNull() || !target.IsAlive()) return;
            if (target.IsBuilding() || target.IsOther() || target.IsMagicImmune()) return;
            if (target.TriggerSpellAbsorb(this)) return;
            const orb = caster.FindModifierByName("modifier_ot_oh_saltwater_orb") as SaltwaterOrbModApi | undefined;
            if (
                orb !== undefined &&
                !orb.IsNull() &&
                !Oh.isSyntheticOrProxyCast(caster) &&
                !caster.IsDisarmed() &&
                !target.IsAttackImmune() &&
                caster.GetAttackCapability() !== UnitAttackCapability.NO_ATTACK
            ) {
                orb.queuePrepaidManual(target);
                caster.PerformAttack(target, false, true, true, false, caster.IsRangedAttacker(), false, false);
                if (!orb.IsNull()) orb.clearPrepaidManual();
                return;
            }
            triggerSaltwaterShivPayload(caster, this, target);
        }
    }

    const triggerSaltwaterShivPayload = (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC): void => {
        if (caster.IsNull() || ab.IsNull() || target.IsNull() || !target.IsAlive()) return;
        if (target.IsMagicImmune() || target.IsBuilding() || target.IsOther()) return;
        const dur = math.max(1.0, Int.val(ab, OID, "duration", 12));
        const lossPct = math.max(1, Int.val(ab, OID, "loss_pct", 4));
        const maxStacks = math.max(1, math.floor(Int.val(ab, OID, "max_stacks", 4)));
        const bonusDmg = Int.val(ab, OID, "bonus_damage", 0);
        const siphonPerStack = Int.val(ab, OID, "siphon_heal_per_stack", 0);
        const rupturePct = Int.val(ab, OID, "rupture_missing_hp_pct", 0);
        const ruptureCap = Int.val(ab, OID, "rupture_boss_cap", 0);
        const ruptureRad = Tw.resolveUnitEffectiveRadius(caster, Int.val(ab, OID, "rupture_radius", 260));

        const prevMod = target.FindModifierByName("modifier_ot_oh_saltwater_loss");
        const prevStacks = prevMod !== undefined && !prevMod.IsNull() ? prevMod.GetStackCount() : 0;
        const fxOwn = Int.fxOwner(caster);

        Oh.burstFx({
            path: "particles/econ/items/slark/slark_head_immortal/slark_immortal_dark_pact_pulses_dark_base.vpcf",
            ent: target,
            owner: fxOwn,
        });
        Tw.getItemEventHub()?.emitCombatSound("Hero_Slark.Attack", target, 0.12, 3);

        if (bonusDmg > 0) {
            Oh.dealOverhaulSpellDamage(caster, target, ab, bonusDmg, DamageTypes.MAGICAL);
        }
        if (prevStacks > 0 && siphonPerStack > 0 && !caster.IsNull() && caster.IsAlive()) {
            healFromSource(ab, caster, siphonPerStack * prevStacks);
        }

        if (!target.IsNull() && target.IsAlive()) {
            const effDur = Tw.scaleEnemyDebuffDur(caster, target, dur);
            if (effDur > 0.05) {
                target.AddNewModifier(caster, ab, "modifier_ot_oh_saltwater_loss", {
                    duration: effDur,
                    loss_pct: lossPct,
                    max_stacks: maxStacks,
                });
            }
            if (prevStacks + 1 >= maxStacks && rupturePct > 0 && ruptureRad > 0 && !caster.IsNull()) {
                const tPos = target.GetAbsOrigin();
                const missingHp = math.max(0, target.GetMaxHealth() - target.GetHealth());
                let rupDmg = missingHp * (rupturePct * 0.01);
                if (ruptureCap > 0 && Oh.isBossUnit(target)) rupDmg = math.min(rupDmg, ruptureCap);
                Oh.burstFx({
                    path: "particles/econ/items/slark/slark_ti6_blade/slark_blade_spin_gold.vpcf",
                    pos: tPos,
                    extraPosCps: [3],
                    owner: fxOwn,
                });
                Tw.getItemEventHub()?.emitCombatSound("Hero_Slark.DarkPact.Cast", target, 0.2, 2);
                if (rupDmg > 0) {
                    const foes = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), tPos, ruptureRad, true);
                    for (let i = 0; i < foes.length; i++) {
                        const f = foes[i];
                        if (f === undefined || f.IsNull() || !f.IsAlive() || f.IsMagicImmune()) continue;
                        Oh.dealOverhaulSpellDamage(caster, f, ab, rupDmg, DamageTypes.MAGICAL);
                    }
                }
            }
        }
    };

    // Pure-Lua Saltwater Shiv victim debuff (stacking 1..max_stacks, zero buffs on Slark).
    @registerModifier(MOD_FILE, "modifier_ot_oh_saltwater_loss")
    class modifier_ot_oh_saltwater_loss extends UnitAmountModifier {
        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return "slark_saltwater_shiv";
        }
        OnCreated(params?: { loss_pct?: number; max_stacks?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            const perStack = math.max(1, params?.loss_pct ?? Int.val(ab, OID, "loss_pct", 4));
            const maxStacks = math.max(1, math.floor(params?.max_stacks ?? Int.val(ab, OID, "max_stacks", 4)));
            const stacks = math.min(maxStacks, 1);
            this.SetStackCount(stacks);
            this.setAmount(perStack * stacks);
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/slark/slark_fall20_immortal/slark_fall20_shadow_dance_ground_energy.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(fx, 1, Vector(80, 1, 1));
                ParticleManager.SetParticleControl(fx, 2, p.GetAbsOrigin());
                this.AddParticle(fx, false, false, -1, false, false);
            }
        }
        OnRefresh(params?: { loss_pct?: number; max_stacks?: number }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            const perStack = math.max(1, params?.loss_pct ?? Int.val(ab, OID, "loss_pct", 4));
            const maxStacks = math.max(1, math.floor(params?.max_stacks ?? Int.val(ab, OID, "max_stacks", 4)));
            const stacks = math.min(maxStacks, this.GetStackCount() + 1);
            this.SetStackCount(stacks);
            this.setAmount(perStack * stacks);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.saltwaterLossFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                Tw.MODIFIER_PROPERTY_RESTORATION_AMPLIFICATION,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.amount;
        }
        GetModifierPropertyRestorationAmplification(): number {
            return -this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_saltwater_orb")
    class modifier_ot_oh_saltwater_orb extends BaseModifier implements SaltwaterOrbModApi {
        private recordIds: Record<number, 1 | 2 | undefined> = {};
        private manualQueued = false;
        private manualTarget?: CDOTA_BaseNPC;
        private prepaidQueued = false;
        private prepaidTarget?: CDOTA_BaseNPC;

        IsHidden(): boolean {
            return true;
        }
        IsPermanent(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        public queuePrepaidManual(target?: CDOTA_BaseNPC): void {
            this.prepaidQueued = true;
            this.prepaidTarget = target;
        }
        public clearPrepaidManual(): void {
            this.prepaidQueued = false;
            this.prepaidTarget = undefined;
        }
        private shouldProcOrb(
            parent: CDOTA_BaseNPC,
            target: CDOTA_BaseNPC | undefined,
            ab: CDOTABaseAbility | undefined,
        ): 0 | 1 | 2 {
            if (ab === undefined || ab.IsNull() || ab.GetLevel() <= 0 || !ab.IsActivated()) return 0;
            if (parent.IsSilenced() || parent.IsIllusion()) return 0;
            if (target === undefined || target.IsNull() || !target.IsAlive() || target.GetTeamNumber() === parent.GetTeamNumber()) {
                return 0;
            }
            if (target.IsMagicImmune() || target.IsBuilding() || target.IsOther()) return 0;
            if (this.prepaidQueued && (this.prepaidTarget === undefined || this.prepaidTarget === target)) {
                return 2;
            }
            if (!ab.IsCooldownReady() || !ab.IsOwnersManaEnough()) return 0;
            const manualMatch =
                this.manualQueued && (this.manualTarget === undefined || this.manualTarget === target);
            return manualMatch || ab.GetAutoCastState() ? 1 : 0;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.saltwaterOrbFuncs ??= [
                ModifierFunction.ON_ORDER,
                ModifierFunction.ON_ATTACK_RECORD,
                ModifierFunction.ON_ATTACK,
                ModifierFunction.ON_ATTACK_LANDED,
                ModifierFunction.ON_ATTACK_RECORD_DESTROY,
            ]);
        }
        OnOrder(params: ModifierUnitEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            const p = this.GetParent();
            if (params.unit !== p || p === undefined || p.IsNull()) return;
            const ord = params.order_type;
            const ab = this.GetAbility();
            const abEv = params as ModifierAbilityEvent;
            if (ord === UnitOrder.CAST_TARGET && ab !== undefined && !ab.IsNull() && abEv.ability === ab) {
                if (
                    ab.GetLevel() > 0 &&
                    ab.IsActivated() &&
                    ab.IsCooldownReady() &&
                    ab.IsOwnersManaEnough() &&
                    !p.IsSilenced() &&
                    !p.IsIllusion()
                ) {
                    this.manualQueued = true;
                    this.manualTarget = abEv.target;
                } else {
                    this.manualQueued = false;
                    this.manualTarget = undefined;
                }
            } else if (ord !== UnitOrder.CAST_TOGGLE_AUTO) {
                this.manualQueued = false;
                this.manualTarget = undefined;
            }
        }
        OnAttackRecord(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (params.attacker !== p || p === undefined || p.IsNull()) return;
            const ab = this.GetAbility();
            const mode = this.shouldProcOrb(p, params.target, ab);
            if (mode !== 0) {
                this.recordIds[params.record] = mode;
            }
            this.manualQueued = false;
            this.manualTarget = undefined;
            this.prepaidQueued = false;
            this.prepaidTarget = undefined;
        }
        OnAttack(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const mode = this.recordIds[params.record];
            if (params.attacker !== p || mode === undefined) return;
            if (mode === 1) {
                const ab = this.GetAbility();
                if (ab === undefined || ab.IsNull() || !ab.IsCooldownReady() || !ab.IsOwnersManaEnough()) {
                    delete this.recordIds[params.record];
                    return;
                }
                ab.UseResources(true, false, false, true);
            }
        }
        OnAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (params.attacker !== p || this.recordIds[params.record] === undefined) return;
            delete this.recordIds[params.record];
            const ab = this.GetAbility();
            if (p !== undefined && !p.IsNull() && ab !== undefined && !ab.IsNull() && params.target !== undefined) {
                triggerSaltwaterShivPayload(p, ab, params.target);
            }
        }
        OnAttackRecordDestroy(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV) return;
            if (this.recordIds[params.record] !== undefined) {
                delete this.recordIds[params.record];
            }
        }
    }
}

// ============================================================================
// GROUP E: SKYWRATH MAGE `ot_skywrath_mage_shield_of_the_scion` (0 Hz TEMP INT + ARMOR, NO MAGIC SHIELD)
// ============================================================================

function registerSkywrathShieldOfTheScion(): void {
    const OID = "skywrath_shield_of_the_scion";

    const isPrimaryCarrier = (u: CDOTA_BaseNPC | undefined): u is CDOTA_BaseNPC => {
        if (u === undefined || u.IsNull() || !u.IsAlive() || u.PassivesDisabled()) return false;
        if (
            u.IsIllusion() &&
            !Tw.hasEntFlag2(u, UnitFlag2.STRONG_ILLUSION) &&
            !u.HasModifier("modifier_ot_tw_manta_strong_illusion")
        ) {
            return false;
        }
        return true;
    };

    const isExcludedSecondaryInflictor = (name: string): boolean => {
        if (name === "") return true;
        return (
            name.indexOf("ot_mutator_") === 0 ||
            name.indexOf("ot_mut_helper_") === 0 ||
            name.indexOf("ot_boss_relic_") === 0 ||
            name.indexOf("ot_relic_") === 0 ||
            name.indexOf("ot_innate_") === 0 ||
            name === "ot_overhaul_proj_router"
        );
    };

    @registerAbility("ot_skywrath_mage_shield_of_the_scion")
    class ot_skywrath_mage_shield_of_the_scion extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_skywrath_scion_passive";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_skywrath_scion_passive")
    class modifier_ot_skywrath_scion_passive extends BaseModifier {
        private regIdx = -1;
        private nextProcAt = 0;
        private lastProcAt = -1;
        private lastProcWasHero = false;

        IsHidden(): boolean {
            return true;
        }
        IsPermanent(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        RemoveOnDeath(): boolean {
            return false;
        }
        rebindHubSubscriptions(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            if (
                p.IsIllusion() &&
                !Tw.hasEntFlag2(p, UnitFlag2.STRONG_ILLUSION) &&
                !p.HasModifier("modifier_ot_tw_manta_strong_illusion")
            ) {
                return;
            }
            Tw.getItemEventHub()?.subscribeSource(p, "ON_TAKEDAMAGE", this, this.onOwnerSpellDamage, false, true);
        }
        resetRoundCombatState(): void {
            this.nextProcAt = 0;
            this.lastProcAt = -1;
            this.lastProcWasHero = false;
            if (!Tw.IS_SRV || this.IsNull()) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull() && p.HasModifier("modifier_ot_oh_scion_shield")) {
                p.RemoveModifierByName("modifier_ot_oh_scion_shield");
            }
        }
        OnCreated(): void {
            if (Tw.IS_SRV) {
                this.nextProcAt = 0;
                this.lastProcAt = -1;
                this.lastProcWasHero = false;
                const p = this.GetParent();
                if (p !== undefined && !p.IsNull()) {
                    this.regIdx = Oh.entIdxOf(p);
                    if (this.regIdx >= 0) S.scionCarriers[this.regIdx] = this;
                }
                this.rebindHubSubscriptions();
            }
        }
        OnRefresh(): void {
            if (Tw.IS_SRV) {
                const p = this.GetParent();
                if (p !== undefined && !p.IsNull()) {
                    const idx = Oh.entIdxOf(p);
                    if (idx >= 0) {
                        this.regIdx = idx;
                        S.scionCarriers[idx] = this;
                    }
                }
                this.rebindHubSubscriptions();
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            if (this.regIdx >= 0 && S.scionCarriers[this.regIdx] === this) {
                S.scionCarriers[this.regIdx] = undefined;
            }
            this.regIdx = -1;
            const p = this.GetParent();
            Tw.getItemEventHub()?.unsubscribeMod(p, this);
            if (p !== undefined && !p.IsNull() && p.HasModifier("modifier_ot_oh_scion_shield")) {
                p.RemoveModifierByName("modifier_ot_oh_scion_shield");
            }
        }
        private onOwnerSpellDamage(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || event === undefined || (event.damage ?? 0) <= 0) return;
            if (OmgHooks.bypassDepth !== 0) return;
            const p = this.GetParent();
            if (!isPrimaryCarrier(p) || event.attacker !== p) return;
            if (!Oh.isActiveCombatOrFreePractice(p)) return;
            const victim = event.unit;
            if (
                victim === undefined ||
                victim.IsNull() ||
                victim.GetTeamNumber() === p.GetTeamNumber() ||
                victim.IsBuilding() ||
                victim.IsOther()
            ) {
                return;
            }
            if (event.damage_category === DamageCategory.ATTACK) return;
            const flags = event.damage_flags ?? 0;
            if ((flags & (DamageFlag.HPLOSS | DamageFlag.REFLECTION)) !== 0) return;
            const inf = event.inflictor;
            const selfAb = this.GetAbility();
            if (
                inf === undefined ||
                inf.IsNull() ||
                inf.IsItem() ||
                selfAb === undefined ||
                selfAb.IsNull() ||
                inf === selfAb ||
                inf.GetCaster() !== p
            ) {
                return;
            }
            if (isExcludedSecondaryInflictor(inf.GetAbilityName())) return;
            const now = GameRules.GetGameTime();
            const isSameTickUpgrade = now < this.nextProcAt;
            if (isSameTickUpgrade && (now !== this.lastProcAt || this.lastProcWasHero)) return;
            const isHero = Oh.countsAsHeroForOverhaul(victim);
            if (isSameTickUpgrade && !isHero) return;
            const heroStacks = math.max(1, math.floor(Int.val(selfAb, OID, "hero_stacks", 2)));
            const creepStacks = math.max(1, math.floor(Int.val(selfAb, OID, "creep_stacks", 1)));
            let addStacks: number;
            if (isSameTickUpgrade) {
                addStacks = heroStacks - creepStacks;
                if (addStacks <= 0) return;
                this.lastProcWasHero = true;
            } else {
                const icd = math.max(0.05, Int.val(selfAb, OID, "icd", 0.5));
                this.nextProcAt = now + icd;
                this.lastProcAt = now;
                this.lastProcWasHero = isHero;
                addStacks = isHero ? heroStacks : creepStacks;
            }
            const dur = math.max(0.5, Int.val(selfAb, OID, "stack_duration", 12));
            const maxStacks = math.max(1, math.floor(Int.val(selfAb, OID, "max_stacks", 15)));
            const intPerStack = math.max(0, Int.val(selfAb, OID, "bonus_intelligence", 2));
            const armorPerStack = math.max(0, Int.val(selfAb, OID, "armor_per_stack", 1.5));
            p.AddNewModifier(p, selfAb, "modifier_ot_oh_scion_shield", {
                duration: dur,
                add_stacks: addStacks,
                max_stacks: maxStacks,
                int_per_stack: intPerStack,
                armor_per_stack: armorPerStack,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_scion_shield")
    class modifier_ot_oh_scion_shield extends BaseModifier {
        private intPerStack = 2;
        private armorPerStack = 1.5;
        private maxStacks = 15;
        private appliedInt = 0;
        private appliedArmor = 0;

        IsHidden(): boolean {
            return this.GetStackCount() <= 0;
        }
        IsBuff(): boolean {
            return true;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return true;
        }
        RemoveOnDeath(): boolean {
            return true;
        }
        GetTexture(): string {
            return "skywrath_mage_shield_of_the_scion";
        }
        private applyStacks(nextStacks: number): void {
            const clamped = math.min(this.maxStacks, math.max(0, nextStacks));
            const prevStacks = this.GetStackCount();
            const nextInt = clamped * this.intPerStack;
            const nextArmor = clamped * this.armorPerStack;
            if (clamped === prevStacks && nextInt === this.appliedInt && nextArmor === this.appliedArmor) {
                return;
            }
            if (clamped !== prevStacks) {
                this.SetStackCount(clamped);
            }
            const intChanged = nextInt !== this.appliedInt;
            this.appliedInt = nextInt;
            this.appliedArmor = nextArmor;
            if (intChanged) {
                const p = this.GetParent();
                if (p !== undefined && !p.IsNull() && typeof p.IsRealHero === "function" && p.IsRealHero()) {
                    const ledger = getTempAttrLedger();
                    if (ledger !== undefined) {
                        ledger.setTempAttrSource(p, "ot_scion_int", 0, 0, nextInt);
                    }
                    if (p.IsAlive()) {
                        (p as CDOTA_BaseNPC_Hero).CalculateStatBonus(true);
                    }
                }
            }
            this.SendBuffRefreshToClients();
        }
        OnCreated(params?: {
            add_stacks?: number;
            max_stacks?: number;
            int_per_stack?: number;
            armor_per_stack?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            this.SetHasCustomTransmitterData(true);
            const ab = this.GetAbility();
            this.maxStacks = math.max(1, math.floor(params?.max_stacks ?? Int.val(ab, OID, "max_stacks", 15)));
            this.intPerStack = math.max(0, params?.int_per_stack ?? Int.val(ab, OID, "bonus_intelligence", 2));
            this.armorPerStack = math.max(0, params?.armor_per_stack ?? Int.val(ab, OID, "armor_per_stack", 1.5));
            this.appliedInt = 0;
            this.appliedArmor = 0;
            this.applyStacks(math.max(1, math.floor(params?.add_stacks ?? 1)));
        }
        OnRefresh(params?: {
            add_stacks?: number;
            max_stacks?: number;
            int_per_stack?: number;
            armor_per_stack?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            if (params?.max_stacks !== undefined) this.maxStacks = math.max(1, math.floor(params.max_stacks));
            if (params?.int_per_stack !== undefined) this.intPerStack = math.max(0, params.int_per_stack);
            if (params?.armor_per_stack !== undefined) this.armorPerStack = math.max(0, params.armor_per_stack);
            const add = math.max(1, math.floor(params?.add_stacks ?? 1));
            this.applyStacks(this.GetStackCount() + add);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const hadInt = this.appliedInt !== 0;
            this.appliedInt = 0;
            this.appliedArmor = 0;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull() && typeof p.IsRealHero === "function" && p.IsRealHero()) {
                const ledger = getTempAttrLedger();
                if (ledger !== undefined) {
                    ledger.clearTempAttrSource(p, "ot_scion_int");
                }
                if (hadInt && p.IsAlive()) {
                    (p as CDOTA_BaseNPC_Hero).CalculateStatBonus(true);
                }
            }
        }
        AddCustomTransmitterData(): { i: number; a: number } {
            return packTransmitterNumbers({ i: this.appliedInt, a: this.appliedArmor });
        }
        HandleCustomTransmitterData(data: { i?: number; a?: number }): void {
            const u = unpackNumbers(data);
            this.appliedInt = u.i ?? 0;
            this.appliedArmor = u.a ?? 0;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.scionFuncs ??= [
                ModifierFunction.STATS_INTELLECT_BONUS,
                ModifierFunction.PHYSICAL_ARMOR_BONUS,
                ModifierFunction.TOOLTIP,
                ModifierFunction.TOOLTIP2,
            ]);
        }
        GetModifierBonusStats_Intellect(): number {
            return this.appliedInt;
        }
        GetModifierPhysicalArmorBonus(): number {
            return this.appliedArmor;
        }
        OnTooltip(): number {
            return this.appliedInt;
        }
        OnTooltip2(): number {
            return this.appliedArmor;
        }
    }
}

registerHookOnlyInnates();
registerRingmasterBossInnate();
registerOracleBossInnate();
registerSlarkSaltwaterShiv();
registerSkywrathShieldOfTheScion();

Oh.registerIntrinsicOverhaulHook("monkey_king_mischief", "modifier_ot_oh_mk_trickster", "mk_trickster_jab");
Oh.registerIntrinsicOverhaulHook("night_stalker_hunter_in_the_night", "modifier_ot_oh_ns_eclipse", "ns_umbral_eclipse");
for (let i = 0; i < Int.CARRIER_HOOK_ABILITIES.length; i++) {
    Oh.registerIntrinsicOverhaulHook(Int.CARRIER_HOOK_ABILITIES[i], "modifier_ot_oh_innate_carrier");
}

// ============================================================================
// HERO ABILITY EFFECTS (NON-INNATE PASSIVES & ACTIVE CASTS)
// ============================================================================

const HERO_PASSIVE_PROPERTIES = [
    ModifierFunction.PREATTACK_BONUS_DAMAGE,
    ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
    ModifierFunction.MOVESPEED_BONUS_CONSTANT,
    ModifierFunction.PHYSICAL_ARMOR_BONUS,
    ModifierFunction.HEALTH_REGEN_CONSTANT,
    ModifierFunction.EVASION_CONSTANT,
    ModifierFunction.STATUS_RESISTANCE_STACKING,
    ModifierFunction.AOE_BONUS_CONSTANT_STACKING,
];

function hasHeroPassiveEffect(effect: HeroAbilityEffect): boolean {
    return (
        effect.attack !== undefined ||
        effect.speed !== undefined ||
        effect.move !== undefined ||
        effect.armor !== undefined ||
        effect.regen !== undefined ||
        effect.evade !== undefined ||
        effect.status !== undefined ||
        effect.area !== undefined
    );
}

function hasHeroCastEffect(effect: HeroAbilityEffect): boolean {
    return effect.heal !== undefined || effect.barrier !== undefined || effect.pulse !== undefined;
}

function quantizeHeroAbilityAmount(v: number): number {
    if (v === 0) return 0;
    const sign = v < 0 ? -1 : 1;
    const mag = math.abs(v);
    if (mag >= 1) return sign * math.floor(mag + 0.5 + 1e-9);
    if (mag >= 0.1) {
        const tenths = math.floor(mag * 10 + 0.5 + 1e-9);
        return tenths >= 10 ? sign : (sign * tenths) / 10;
    }
    const hundredths = math.max(1, math.floor(mag * 100 + 0.5 + 1e-9));
    return hundredths >= 10 ? sign * 0.1 : (sign * hundredths) / 100;
}

/** 0-func cast-only listener for active-only `[casts]` hero abilities (avoids attaching the 8-func passive modifier). */
@registerModifier(MOD_FILE, "modifier_ot_oh_hero_ability_casts")
class modifier_ot_oh_hero_ability_casts extends BaseModifier {
    private watchingCasts = false;

    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    rebindHubSubscriptions(): void {
        if (!Tw.IS_SRV) return;
        const parent = this.GetParent();
        const hub = Tw.getItemEventHub();
        if (hub !== undefined && parent !== undefined && !parent.IsNull()) {
            this.watchingCasts = true;
            hub.subscribeSource(parent, "ON_ABILITY_FULLY_CAST", this, this.onCast, true);
        }
    }
    OnCreated(): void {
        this.rebindHubSubscriptions();
    }
    OnRefresh(): void {
        if (!this.watchingCasts) {
            this.rebindHubSubscriptions();
        }
    }
    OnDestroy(): void {
        if (Tw.IS_SRV && this.watchingCasts) {
            this.watchingCasts = false;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }
    private onCast(event: ModifierAbilityEvent): void {
        applyHeroAbilityCastEffects(this.GetParent(), event.ability, event.target);
    }
}

/** Passive-stat hero ability effects (attached ONLY when the unit owns at least one passive-stat skill). */
@registerModifier(MOD_FILE, "modifier_ot_oh_hero_ability_effects")
class modifier_ot_oh_hero_ability_effects extends BaseModifier {
    private totals?: HeroAbilityEffect;

    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        this.SetHasCustomTransmitterData(true);
        this.OnRefresh();
    }
    OnRefresh(): void {
        if (!Tw.IS_SRV) return;
        const parent = this.GetParent();
        const count = math.min(parent.GetAbilityCount(), 32);
        const sum: HeroAbilityEffect = {};
        for (let i = 0; i < count; i++) {
            const ab = parent.GetAbilityByIndex(i);
            if (ab === undefined || ab.IsNull() || !ab.IsActivated() || ab.GetLevel() <= 0) continue;
            const effect = HERO_ABILITY_EFFECTS[ab.GetAbilityName()];
            if (effect === undefined || !hasHeroPassiveEffect(effect)) continue;
            const rank = 1 + HERO_ABILITY_RANK_BONUS * (ab.GetLevel() - 1);
            if (effect.attack !== undefined) sum.attack = (sum.attack ?? 0) + quantizeHeroAbilityAmount(effect.attack * rank);
            if (effect.speed !== undefined) sum.speed = (sum.speed ?? 0) + quantizeHeroAbilityAmount(effect.speed * rank);
            if (effect.move !== undefined) sum.move = (sum.move ?? 0) + quantizeHeroAbilityAmount(effect.move * rank);
            if (effect.armor !== undefined) sum.armor = (sum.armor ?? 0) + quantizeHeroAbilityAmount(effect.armor * rank);
            if (effect.regen !== undefined) sum.regen = (sum.regen ?? 0) + quantizeHeroAbilityAmount(effect.regen * rank);
            if (effect.evade !== undefined) sum.evade = (sum.evade ?? 0) + quantizeHeroAbilityAmount(effect.evade * rank);
            if (effect.status !== undefined) sum.status = (sum.status ?? 0) + quantizeHeroAbilityAmount(effect.status * rank);
            if (effect.area !== undefined) sum.area = (sum.area ?? 0) + quantizeHeroAbilityAmount(effect.area * rank);
        }
        const prev = this.totals;
        const changed =
            prev === undefined ||
            (prev.attack ?? 0) !== (sum.attack ?? 0) ||
            (prev.speed ?? 0) !== (sum.speed ?? 0) ||
            (prev.move ?? 0) !== (sum.move ?? 0) ||
            (prev.armor ?? 0) !== (sum.armor ?? 0) ||
            (prev.regen ?? 0) !== (sum.regen ?? 0) ||
            (prev.evade ?? 0) !== (sum.evade ?? 0) ||
            (prev.status ?? 0) !== (sum.status ?? 0) ||
            (prev.area ?? 0) !== (sum.area ?? 0);
        this.totals = sum;
        if (changed) {
            this.SendBuffRefreshToClients();
        }
    }
    permanentBonuses(): Readonly<HeroAbilityEffect> | undefined {
        return this.totals;
    }
    AddCustomTransmitterData(): HeroAbilityEffect {
        return packNumbers(this.totals ?? {});
    }
    HandleCustomTransmitterData(data: HeroAbilityEffect): void {
        data = unpackNumbers(data);
        this.totals = data;
    }
    DeclareFunctions(): ModifierFunction[] {
        return HERO_PASSIVE_PROPERTIES;
    }
    GetModifierPreAttack_BonusDamage(): number {
        return this.totals?.attack ?? 0;
    }
    GetModifierAttackSpeedBonus_Constant(): number {
        return this.totals?.speed ?? 0;
    }
    GetModifierMoveSpeedBonus_Constant(): number {
        return this.totals?.move ?? 0;
    }
    GetModifierPhysicalArmorBonus(): number {
        return this.totals?.armor ?? 0;
    }
    GetModifierConstantHealthRegen(): number {
        return this.totals?.regen ?? 0;
    }
    GetModifierEvasion_Constant(): number {
        return this.totals?.evade ?? 0;
    }
    GetModifierStatusResistanceStacking(): number {
        return this.totals?.status ?? 0;
    }
    GetModifierAoEBonusConstantStacking(): number {
        return this.totals?.area ?? 0;
    }
}
for (const [name, effect] of pairs(HERO_ABILITY_EFFECTS)) {
    if (effect === undefined) continue;
    if (hasHeroPassiveEffect(effect)) {
        Oh.registerIntrinsicOverhaulHook(name, "modifier_ot_oh_hero_ability_effects");
    }
    if (hasHeroCastEffect(effect)) {
        Oh.registerIntrinsicOverhaulHook(name, "modifier_ot_oh_hero_ability_casts");
    }
}

/** Active-cast portion of `modifier_ot_oh_hero_ability_effects` for mirrored
 * casts (Spirit Bear / Bogg) without scanning passives or copying equipment. */
export function applyHeroAbilityCastEffects(
    caster: CDOTA_BaseNPC,
    ab: CDOTABaseAbility | undefined,
    target?: CDOTA_BaseNPC,
): void {
    if (!Tw.IS_SRV || caster === undefined || caster.IsNull() || ab === undefined || ab.IsNull() || ab.IsItem()) return;
    if (!Oh.isActiveCombatOrFreePractice(caster)) return;
    const effect = HERO_ABILITY_EFFECTS[ab.GetAbilityName()];
    if (effect === undefined) return;
    if (effect.heal === undefined && effect.barrier === undefined && effect.pulse === undefined) return;
    const ally =
        target !== undefined && !target.IsNull() && target.IsAlive() && target.GetTeamNumber() === caster.GetTeamNumber()
            ? Oh.resolveTangibleAllyAnchor(target)
            : Oh.resolveTangibleAllyAnchor(caster);
    if (ally.IsNull() || !ally.IsAlive()) return;
    const rank = 1 + HERO_ABILITY_RANK_BONUS * (math.max(1, ab.GetLevel()) - 1);
    if (effect.heal !== undefined) healFromSource(ab, ally, quantizeHeroAbilityAmount(effect.heal * rank));
    if (effect.barrier !== undefined) {
        Oh.applyAllDamageBarrier(ally, caster, ab, quantizeHeroAbilityAmount(effect.barrier * rank), HERO_BARRIER_SECONDS);
    }
    if (effect.pulse !== undefined) {
        const pulseDmg = quantizeHeroAbilityAmount(effect.pulse * rank);
        const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), ally.GetAbsOrigin(), HERO_PULSE_RADIUS, false);
        for (let i = 0; i < enemies.length; i++) {
            Oh.dealOverhaulSpellDamage(caster, enemies[i], ab, pulseDmg, DamageTypes.PHYSICAL);
        }
    }
}
