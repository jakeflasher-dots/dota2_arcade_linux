import { HealCredit } from "../../shared/health_credit";
import { UnitAmountModifier } from "../../shared/amount_modifier";
import { AbilityBarrier } from "./ability_barrier";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports, `0` `try-finally`, `0` monkey-patches)
 * Wave 3+4 Base Kit Replacements (`16` Overhauls + `1` Familiar Elite Passive):
 *  - Group 1a: Arc Warden (`ot_arc_warden_tempest_double` Redesign + Shard),
 *              Brewmaster (`ot_brewmaster_primal_split` Keep+Fix + Scepter)
 *  - Group 1b: Familiar Elite (`ot_ec_familiar_stone_dive`),
 *              Elder Titan (`ot_elder_titan_ancestral_spirit` Keep+Fix + Scepter,
 *                           `ot_elder_titan_echo_stomp` Keep+Fix + Shard)
 *  - Group 2a: Dazzle (`ot_dazzle_nothl_projection` Redesign Nothl Ascendance + Shard)
 *  - Group 2b: Phantom Lancer (`ot_phantom_lancer_juxtapose` Keep+Fix + Shard,
 *                              `ot_phantom_lancer_phantom_edge` Redesign Phalanx Charge + Scepter)
 *  - Group 2c: Spectre (`ot_spectre_shadow_step` Redesign Phantom Ambush,
 *                       `ot_spectre_haunt` Keep+Fix + Scepter)
 *  - Group 3a: Monkey King (`ot_monkey_king_wukongs_command` Redesign Entity-Free Ring + Scepter,
 *                           `ot_monkey_king_tree_dance` Keep+Fix)
 *  - Group 3b: Omniknight (`omniknight_guardian_angel` Redesign Sanctified Reckoning + Scepter)
 *  - Group 4:  Ember Spirit (`ot_ember_spirit_fire_remnant` Keep+Fix + Scepter + Shard),
 *              Puck (`ot_puck_illusory_orb` Redesign 1-Slot Jaunt Orb,
 *                    `ot_puck_phase_shift` Redesign Dimensional Slip + Shard)
 *  - Group 5:  Bloodseeker (`ot_bloodseeker_blood_mist` Keep+Fix 2 Hz + Hysteresis + Leak Fix)
 */

import { setPfxControlEntHitloc } from "../../modifiers/particle_bindings";
import {
    BaseAbility,
    BaseModifier,
    registerAbility,
    registerModifier,
} from "../../lib/dota_ts_adapter";
import * as Tw from "../../items/ot_timewarped_common";
import * as Oh from "./ot_overhaul_common";
import { OverhaulHooks } from "../../core/overhaul_hooks_bridge";

const MOD_FILE = "units/abilities/ot_overhaul_batch_f1.lua";

const PROC_BIT_MK_RING = (1 << 10) as Oh.ProcBit;
const PROC_BIT_MK_SCEPTER = (1 << 11) as Oh.ProcBit;
const PROC_BIT_PUCK_SHARD = (1 << 12) as Oh.ProcBit;
const PROC_BIT_SPECTRE_ECHO = (1 << 13) as Oh.ProcBit;
const PROC_BIT_PL_PHALANX = (1 << 14) as Oh.ProcBit;

interface PuckActiveOrbRec {
    projId: ProjectileID;
    ox: number;
    oy: number;
    oz: number;
    ux: number;
    uy: number;
    speed: number;
    dist: number;
    startTime: number;
    fullCd: number;
    rad: number;
    apexDmg: number;
    blindPct: number;
    slowPct: number;
    blindDur: number;
    done: boolean;
}

const BF1 = {
    // Verified `pak01_dir.vpk` summon & hero rigs so `kv_units.py` auto-precaches every model on `npc_ot_omg_vfx_carrier`:
    summonModels: [
        "models/heroes/arc_warden/arc_warden.vmdl",
        "models/heroes/brewmaster/brewmaster_earthspirit.vmdl",
        "models/heroes/brewmaster/brewmaster_windspirit.vmdl",
        "models/heroes/brewmaster/brewmaster_firespirit.vmdl",
        "models/heroes/brewmaster/brewmaster_voidspirit.vmdl",
        "models/heroes/elder_titan/ancestral_spirit.vmdl",
        "models/heroes/phantom_lancer/phantom_lancer.vmdl",
        "models/heroes/spectre/spectre.vmdl",
        "models/creeps/lane_creeps/creep_radiant_melee/radiant_melee.vmdl",
        "models/creeps/lane_creeps/creep_radiant_ranged/radiant_ranged.vmdl",
    ] as readonly string[],
    arcBlindFuncs: undefined as ModifierFunction[] | undefined,
    arcFluxFuncs: undefined as ModifierFunction[] | undefined,
    arcRuneFuncs: undefined as ModifierFunction[] | undefined,
    arcRuneStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    etScepterBkbFuncs: undefined as ModifierFunction[] | undefined,
    etScepterBkbStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    dazzleAscFuncs: undefined as ModifierFunction[] | undefined,
    dazzleArmorFuncs: undefined as ModifierFunction[] | undefined,
    dazzleHexFuncs: undefined as ModifierFunction[] | undefined,
    dazzleHexStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    plGlideStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    plMarkFuncs: undefined as ModifierFunction[] | undefined,
    plTrueStrikeStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    spectreShadeStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    spectreDreadFuncs: undefined as ModifierFunction[] | undefined,
    spectreFearFuncs: undefined as ModifierFunction[] | undefined,
    spectreFearStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    spectreFearBossStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    omniReckoningFuncs: undefined as ModifierFunction[] | undefined,
    emberBurnFuncs: undefined as ModifierFunction[] | undefined,
    emberShardFuncs: undefined as ModifierFunction[] | undefined,
    puckBlindFuncs: undefined as ModifierFunction[] | undefined,
    puckPhaseFuncs: undefined as ModifierFunction[] | undefined,
    puckPhaseStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    bloodMistSlowFuncs: undefined as ModifierFunction[] | undefined,
    bloodMistBarrierFuncs: undefined as ModifierFunction[] | undefined,
    activeArcTwinByOwner: {} as Record<number, CDOTA_BaseNPC | undefined>,
    activeEtSpiritsByAnchor: {} as Record<number, CDOTA_BaseNPC | undefined>,
    etReturnFxByAnchor: {} as Record<number, CDOTA_Buff | undefined>,
    plLancersByOwner: {} as Record<number, CDOTA_BaseNPC[] | undefined>,
    plProcLastAt: {} as Record<number, number | undefined>,
    plVolleySeq: 0,
    plVolleyHits: {} as Record<number, Record<number, number | undefined> | undefined>,
    puckOrbByAb: {} as Record<number, PuckActiveOrbRec | undefined>,
    bloodMistCarriers: {} as Record<number, CDOTA_BaseNPC | undefined>,
    spawnPlSpiritLancer: undefined as
        | ((
              caster: CDOTA_BaseNPC,
              ab: CDOTABaseAbility | undefined,
              pos: Vector,
              dur: number,
              outPct: number,
              maxCap: number,
          ) => CDOTA_BaseNPC | undefined)
        | undefined,
};

if (Tw.IS_SRV) {
    Oh.registerRoundCleanupCallback("batch_f1", () => {
        for (const [, fxMod] of pairs(BF1.etReturnFxByAnchor)) {
            if (fxMod !== undefined && !fxMod.IsNull()) fxMod.Destroy();
        }
        BF1.activeArcTwinByOwner = {};
        BF1.activeEtSpiritsByAnchor = {};
        BF1.etReturnFxByAnchor = {};
        BF1.plLancersByOwner = {};
        BF1.plProcLastAt = {};
        BF1.plVolleyHits = {};
        BF1.puckOrbByAb = {};
    });
}

const Int = {
    sv(ab: CDOTABaseAbility | undefined, key: string, fb: number): number {
        if (ab === undefined || ab.IsNull()) return fb;
        const v = ab.GetSpecialValueFor(key);
        return typeof v === "number" && v > 0 ? v : fb;
    },

    val(ab: CDOTABaseAbility | undefined, overhaulId: string, key: string, fb: number): number {
        const v = Oh.getOverhaulVal(ab, overhaulId, key);
        if (v !== 0 || Oh.hasOverhaulValKey(overhaulId, key)) return v;
        return fb;
    },

    hasShard(u: CDOTA_BaseNPC | undefined): boolean {
        if (u === undefined || u.IsNull()) return false;
        if (u.HasModifier("modifier_item_aghanims_shard")) return true;
        if (!Tw.IS_SRV) return false;
        const anchor = Oh.resolveTangibleAllyAnchor(u);
        return anchor !== u && !anchor.IsNull() && anchor.HasModifier("modifier_item_aghanims_shard");
    },

    fxOwner(u: CDOTA_BaseNPC | undefined): CDOTA_BaseNPC | undefined {
        if (u === undefined || u.IsNull()) return undefined;
        return Oh.resolveIllusionOwnerHero(u) ?? u;
    },

    isProjectedCast(u: CDOTA_BaseNPC | undefined): boolean {
        if (!Tw.IS_SRV || u === undefined || u.IsNull()) return false;
        return Oh.isSyntheticOrProxyCast(u) || u.GetUnitName() === "npc_ot_omg_vfx_carrier";
    },

    resolvePos(target: CDOTA_BaseNPC | undefined, cursor: Vector | undefined, origin: Vector): Vector {
        if (target !== undefined && !target.IsNull() && target.IsAlive()) return target.GetAbsOrigin();
        if (cursor !== undefined && (cursor.x !== 0 || cursor.y !== 0 || cursor.z !== 0)) return cursor;
        return origin;
    },

    resolveNoTargetCenter(
        caster: CDOTA_BaseNPC,
        anchor: CDOTA_BaseNPC,
        origin: Vector,
        radius: number,
        skipMagicImmune: boolean,
    ): Vector {
        if (Int.isProjectedCast(caster)) {
            const nearOrigin = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), origin, radius, skipMagicImmune);
            if (nearOrigin.length > 0) return origin;
        }
        return anchor.GetAbsOrigin();
    },

    safeDisplaceHero(caster: CDOTA_BaseNPC, dest: Vector, origin: Vector): Vector {
        if (!Tw.IS_SRV || caster.IsNull()) return origin;
        if (Int.isProjectedCast(caster) || caster.IsRooted() || Oh.isDisplacementImmuneUnit(caster)) {
            return origin;
        }
        const gDest = GetGroundPosition(dest, caster);
        const hub = Tw.getItemEventHub();
        if (hub !== undefined) {
            return hub.displaceUnitAirSafe(caster, gDest, origin);
        }
        FindClearSpaceForUnit(caster, gDest, true);
        return caster.GetAbsOrigin();
    },

    findTangibleAllies(team: DotaTeam, center: Vector, radius: number): CDOTA_BaseNPC[] {
        const out: CDOTA_BaseNPC[] = [];
        if (!Tw.IS_SRV || radius <= 0) return out;
        const raw = FindUnitsInRadius(
            team,
            center,
            undefined,
            radius,
            UnitTargetTeam.FRIENDLY,
            UnitTargetType.HERO + UnitTargetType.BASIC,
            UnitTargetFlags.NONE,
            FindOrder.CLOSEST,
            false,
        );
        for (let i = 0; i < raw.length; i++) {
            const u = raw[i];
            if (
                u === undefined ||
                u.IsNull() ||
                !u.IsAlive() ||
                u.IsInvulnerable() ||
                u.IsBuilding() ||
                u.IsOther() ||
                Oh.isUnitDefeatedOrDead(u)
            ) {
                continue;
            }
            out.push(u);
        }
        return out;
    },

    healUnit(
        target: CDOTA_BaseNPC | undefined,
        ab: CDOTABaseAbility | undefined,
        amount: number,
        credit?: HealCredit,
    ): void {
        if (
            !Tw.IS_SRV ||
            amount <= 0 ||
            target === undefined ||
            target.IsNull() ||
            !target.IsAlive() ||
            Oh.isUnitDefeatedOrDead(target)
        ) {
            return;
        }
        if (credit) credit.heal(target, amount, ab);
        else target.Heal(amount, ab);
    },

    knockbackEnemy(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        enemy: CDOTA_BaseNPC,
        cx: number,
        cy: number,
        cz: number,
        dist: number,
        dur: number,
        height: number,
    ): void {
        if (
            !Tw.IS_SRV ||
            dist <= 0 ||
            dur <= 0 ||
            enemy.IsNull() ||
            !enemy.IsAlive() ||
            enemy.IsMagicImmune() ||
            enemy.IsDebuffImmune() ||
            Oh.isDisplacementImmuneUnit(enemy)
        ) {
            return;
        }
        enemy.AddNewModifier(caster, ab, "modifier_knockback", {
            center_x: cx,
            center_y: cy,
            center_z: cz,
            duration: dur,
            knockback_duration: dur,
            knockback_distance: dist,
            knockback_height: height,
            should_stun: 0,
        });
    },

    pullEnemyInward(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        enemy: CDOTA_BaseNPC,
        center: Vector,
        maxPull: number,
        dur: number,
    ): void {
        if (
            !Tw.IS_SRV ||
            maxPull <= 0 ||
            dur <= 0 ||
            enemy.IsNull() ||
            !enemy.IsAlive() ||
            enemy.IsMagicImmune() ||
            enemy.IsDebuffImmune() ||
            Oh.isDisplacementImmuneUnit(enemy)
        ) {
            return;
        }
        const ep = enemy.GetAbsOrigin();
        const dx = center.x - ep.x;
        const dy = center.y - ep.y;
        const dist = math.sqrt(dx * dx + dy * dy);
        const effPull = math.min(maxPull, math.max(0, dist - 68));
        if (effPull <= 10 || dist <= 1) return;
        const ux = dx / dist;
        const uy = dy / dist;
        enemy.AddNewModifier(caster, ab, "modifier_knockback", {
            center_x: ep.x - ux * 100,
            center_y: ep.y - uy * 100,
            center_z: center.z,
            duration: dur,
            knockback_duration: dur,
            knockback_distance: effPull,
            knockback_height: 0,
            should_stun: 0,
        });
    },

    stripNativeAbilities(unit: CDOTA_BaseNPC): void {
        if (!Tw.IS_SRV || unit.IsNull()) return;
        const cnt = math.min(8, unit.GetAbilityCount());
        for (let i = 0; i < cnt; i++) {
            const a = unit.GetAbilityByIndex(i);
            if (a !== undefined && !a.IsNull()) {
                const intr = a.GetIntrinsicModifierName();
                a.SetLevel(0);
                if (intr !== undefined && intr !== "") {
                    unit.RemoveModifierByName(intr);
                }
            }
        }
    },

    dressCloneAsHero(
        clone: CDOTA_BaseNPC,
        caster: CDOTA_BaseNPC,
        fallbackModel: string,
        fallbackRangedProj?: string,
    ): void {
        if (!Tw.IS_SRV || clone.IsNull()) return;
        const beforeMdl = clone.GetModelName() ?? "";
        const actor = Oh.unwrapProxyOnly(caster);
        const dressSrc = actor.IsHero() ? actor : (Oh.resolveIllusionOwnerHero(caster) ?? actor);
        if (!dressSrc.IsNull()) {
            Oh.getRosterBridgeLazy()?.dressSpawnedIllusionOrClone(clone, dressSrc, Oh.getLiveMainCommander());
        }
        const afterMdl = clone.GetModelName() ?? "";
        if (fallbackModel !== "" && (afterMdl === "" || afterMdl === beforeMdl)) {
            clone.SetOriginalModel(fallbackModel);
            clone.SetModel(fallbackModel);
        }
        if (clone.IsRangedAttacker()) {
            const liveProj = actor.GetRangedProjectileName();
            if (liveProj !== undefined && liveProj !== "") {
                clone.SetRangedProjectileName(liveProj);
            } else if (fallbackRangedProj !== undefined && fallbackRangedProj !== "") {
                clone.SetRangedProjectileName(Oh.spellParticle(fallbackRangedProj));
            }
        }
        clone.SetBaseAttackTime(1.5);
    },

    orderSummonAttack(unit: CDOTA_BaseNPC | undefined, target: CDOTA_BaseNPC | undefined): boolean {
        if (
            !Tw.IS_SRV ||
            unit === undefined ||
            unit.IsNull() ||
            !unit.IsAlive() ||
            target === undefined ||
            target.IsNull() ||
            !target.IsAlive() ||
            target.IsInvulnerable() ||
            target.IsAttackImmune() ||
            Oh.isUnitDefeatedOrDead(target)
        ) {
            return false;
        }
        if (unit.GetAttackTarget() !== target) {
            ExecuteOrderFromTable({
                UnitIndex: unit.entindex(),
                OrderType: UnitOrder.ATTACK_TARGET,
                TargetIndex: target.entindex(),
            });
        }
        return true;
    },

    acquireSummonTarget(unit: CDOTA_BaseNPC | undefined, owner: CDOTA_BaseNPC | undefined): void {
        if (!Tw.IS_SRV || unit === undefined || unit.IsNull() || !unit.IsAlive()) return;
        const anchor = owner !== undefined && !owner.IsNull() ? Oh.resolveTangibleAllyAnchor(owner) : undefined;
        if (anchor !== undefined && !anchor.IsNull() && !Oh.isUnitDefeatedOrDead(anchor)) {
            if (Int.orderSummonAttack(unit, anchor.GetAttackTarget())) return;
        }
        const cp = unit.GetAbsOrigin();
        let enemies = Oh.queryOverhaulEnemies(unit.GetTeamNumber(), cp, 1200, false, true);
        if (enemies.length === 0 && anchor !== undefined && !anchor.IsNull()) {
            enemies = Oh.queryOverhaulEnemies(unit.GetTeamNumber(), anchor.GetAbsOrigin(), 1500, false, true);
        }
        const closest = Oh.pickClosestEnemy(enemies, cp.x, cp.y);
        if (closest !== undefined) {
            Int.orderSummonAttack(unit, closest);
        }
    },

    pickPriorityEnemies(
        enemies: readonly CDOTA_BaseNPC[],
        ox: number,
        oy: number,
        maxCount: number,
    ): CDOTA_BaseNPC[] {
        const out: CDOTA_BaseNPC[] = [];
        if (maxCount <= 0 || enemies.length === 0) return out;
        const used: Record<number, true | undefined> = {};
        const cap = math.min(maxCount, enemies.length);
        for (let k = 0; k < cap; k++) {
            let best: CDOTA_BaseNPC | undefined;
            let bestScore = -1e18;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable()) continue;
                const idx = Oh.entIdxOf(e);
                if (idx < 0 || used[idx] === true) continue;
                const ep = e.GetAbsOrigin();
                const dx = ep.x - ox;
                const dy = ep.y - oy;
                const dist = math.sqrt(dx * dx + dy * dy);
                let tierBonus = 0;
                if (Oh.isBossUnit(e)) tierBonus = 20000;
                else if (Oh.isCaptainOrEliteUnit(e)) tierBonus = 10000;
                const score = tierBonus - dist;
                if (score > bestScore) {
                    bestScore = score;
                    best = e;
                }
            }
            if (best === undefined) break;
            used[Oh.entIdxOf(best)] = true;
            out.push(best);
        }
        return out;
    },

    distSqPointToSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
        const vx = bx - ax;
        const vy = by - ay;
        const wx = px - ax;
        const wy = py - ay;
        const c1 = wx * vx + wy * vy;
        if (c1 <= 0) return wx * wx + wy * wy;
        const c2 = vx * vx + vy * vy;
        if (c2 <= c1) {
            const dx = px - bx;
            const dy = py - by;
            return dx * dx + dy * dy;
        }
        const t = c1 / c2;
        const dx = px - (ax + t * vx);
        const dy = py - (ay + t * vy);
        return dx * dx + dy * dy;
    },

    computeAnchorAtk(caster: CDOTA_BaseNPC, anchor: CDOTA_BaseNPC): number {
        const raw = anchor.GetAverageTrueAttackDamage(undefined);
        if (typeof raw === "number" && raw >= Oh.hook.anchorAttackThreshold) return raw;
        const st = Oh.getSafeHeroStats(caster);
        return math.max(Oh.hook.anchorMinAttack, st.primary * Oh.hook.anchorAttackPerPrimary);
    },

    isCombatActive(caster: CDOTA_BaseNPC | undefined): boolean {
        if (!Tw.IS_SRV || caster === undefined || caster.IsNull()) return false;
        return Oh.isActiveCombatOrFreePractice(Oh.resolveTangibleAllyAnchor(caster), true);
    },

    shaveBasicCooldowns(
        unit: CDOTA_BaseNPC,
        excludeAb: CDOTABaseAbility | undefined,
        flatSec: number,
        pctShave: number,
    ): void {
        if (!Tw.IS_SRV || unit.IsNull()) return;
        const cnt = math.min(12, unit.GetAbilityCount());
        for (let i = 0; i < cnt; i++) {
            const a = unit.GetAbilityByIndex(i);
            if (
                a === undefined ||
                a.IsNull() ||
                a === excludeAb ||
                a.IsItem() ||
                a.GetLevel() <= 0 ||
                a.IsPassive() ||
                a.IsHidden() ||
                a.IsToggle()
            ) {
                continue;
            }
            if (a.GetAbilityType() === AbilityTypes.ULTIMATE) continue;
            if (
                typeof a.GetMaxAbilityCharges === "function" &&
                a.GetMaxAbilityCharges(math.max(0, a.GetLevel() - 1)) > 0
            ) {
                continue;
            }
            const rem = a.GetCooldownTimeRemaining();
            if (rem <= 0.05) continue;
            let nextRem = rem;
            if (flatSec > 0) nextRem = math.max(0, nextRem - flatSec);
            if (pctShave > 0) nextRem = math.max(0, nextRem * (1 - pctShave * 0.01));
            a.EndCooldown();
            if (nextRem > 0.05) a.StartCooldown(nextRem);
        }
    },
};

// ============================================================================
// GROUP 1a: Arc Warden (Redesign + Shard), Brewmaster (Keep+Fix + Scepter)
// ============================================================================

function registerBatchF1Group1a(): void {
    // ------------------------------------------------------------------------
    // 1. ARC WARDEN — `ot_arc_warden_tempest_double` (`arc_tempest_simulacrum`)
    //    Stage-2 Redesign: Single O(1) Event-Driven Tempest Twin + Shard Rune Surge
    // ------------------------------------------------------------------------

    @registerAbility("ot_arc_warden_tempest_double")
    class ot_arc_warden_tempest_double extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 380);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const pos = GetGroundPosition(Int.resolvePos(target, cursor, origin), caster);

            const radius = Int.sv(this, "radius", 380);
            const riftDmg = Oh.special(this, "rift_damage");
            const cloneDur = Int.sv(this, "clone_duration", 12.0);
            const outPct = Int.sv(this, "outgoing_pct", 80);
            const blindPct = Int.sv(this, "blind_pct", 35);
            const slowPct = Int.sv(this, "slow_pct", 30);
            const slowDur = Int.sv(this, "slow_duration", 3.0);
            const fieldRad = Int.sv(this, "bubble_radius", 340);
            const fieldDur = Int.sv(this, "barrier_duration", 3.5);
            const fieldBarrier = Oh.special(this, "field_barrier");
            const dischargeIcd = Int.sv(this, "proc_icd", 1.2);
            const dischargeRange = Int.sv(this, "max_range", 950);
            const dischargeRad = Int.sv(this, "burst_radius", 300);
            const fluxBurst = Oh.special(this, "burst_damage");
            const fluxDps = Oh.special(this, "flux_dps");
            const hpPct = Int.sv(this, "clone_hp_pct", 90);
            const armorPct = Int.sv(this, "inherit_pct", 80);

            Tw.getItemEventHub()?.emitCombatSound("Hero_ArcWarden.TempestDouble", caster, 0.15, 2);
            Oh.burstFx({
                path: "particles/units/heroes/hero_arc_warden/arc_warden_tempest_cast.vpcf",
                pos,
                owner: caster,
                extraPosCps: [3],
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, radius, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                Oh.dealOverhaulSpellDamage(caster, e, this, riftDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    e.AddNewModifier(caster, this, "modifier_ot_oh_arc_rift_blind", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, slowDur),
                        bp: blindPct,
                        sp: slowPct,
                    });
                }
            }

            const field = CreateModifierThinker(
                caster,
                this,
                "modifier_ot_oh_arc_field_thinker",
                { duration: fieldDur, r: fieldRad, barrier: fieldBarrier },
                pos,
                caster.GetTeamNumber(),
                false,
            );
            Oh.registerTransientOverhaulEntity(field);

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const cIdx = Oh.entIdxOf(anchor);
            if (cIdx >= 0) {
                const oldTwin = BF1.activeArcTwinByOwner[cIdx];
                if (oldTwin !== undefined && !oldTwin.IsNull()) {
                    Oh.safeRemoveOverhaulUnit(oldTwin);
                }
                BF1.activeArcTwinByOwner[cIdx] = undefined;
            }

            const st = Oh.getSafeHeroStats(caster);
            const anchorHp = math.max(Oh.hook.tempestOwnerMinHealth, anchor.GetMaxHealth(), st.str * Oh.hook.ownerHealthPerStr);
            const anchorAtk = Int.computeAnchorAtk(caster, anchor);
            const cloneHp = math.max(Oh.hook.tempestMinHealth, anchorHp * (hpPct * 0.01));
            const cloneAtk = math.max(Oh.hook.tempestMinAttack, anchorAtk * (outPct * 0.01));
            const cloneArmor = math.max(4, anchor.GetPhysicalArmorValue(false) * (armorPct * 0.01));
            const actor = Oh.unwrapProxyOnly(caster);
            const baseUnit = actor.IsRangedAttacker()
                ? "npc_dota_creep_goodguys_ranged"
                : "npc_dota_creep_goodguys_melee";

            const clone = Oh.spawnRoundBoundSummon(
                caster,
                baseUnit,
                pos,
                cloneDur,
                cloneHp,
                cloneAtk * 0.92,
                cloneAtk * 1.08,
                cloneArmor,
                true,
            );
            if (clone !== undefined && !clone.IsNull()) {
                Oh.inheritOverhaulEnemyFlag(clone, caster);
                Int.stripNativeAbilities(clone);
                Int.dressCloneAsHero(
                    clone,
                    caster,
                    "models/heroes/arc_warden/arc_warden.vmdl",
                    "particles/units/heroes/hero_arc_warden/arc_warden_base_attack.vpcf",
                );
                clone.SetRenderColor(150, 215, 255);
                clone.SetBaseMoveSpeed(365);
                if (cIdx >= 0) BF1.activeArcTwinByOwner[cIdx] = clone;
                clone.AddNewModifier(caster, this, "modifier_ot_oh_arc_simulacrum_ai", {
                    duration: cloneDur,
                    icd: dischargeIcd,
                    dr: dischargeRange,
                    ar: dischargeRad,
                    fb: fluxBurst,
                    fd: fluxDps,
                    sp: slowPct,
                    sd: slowDur,
                });
            }

            // Aghanim's Shard: Rune Surge (phased unslowable haste + Arcane CDR pulse, zero AI-breaking invisibility)
            if (Int.hasShard(anchor)) {
                const runeDur = Int.sv(this, "rune_dur", 6.0);
                const cdrPct = Int.sv(this, "bonus_cdr_pct", 20);
                Int.shaveBasicCooldowns(anchor, this, 0, cdrPct);
                anchor.AddNewModifier(caster, this, "modifier_ot_oh_arc_rune_surge", {
                    duration: runeDur,
                    cdr: cdrPct,
                });
                if (clone !== undefined && !clone.IsNull()) {
                    clone.AddNewModifier(caster, this, "modifier_ot_oh_arc_rune_surge", {
                        duration: runeDur,
                        cdr: cdrPct,
                    });
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_arc_rift_blind")
    class modifier_ot_oh_arc_rift_blind extends BaseModifier {
        private blindPct = 35;
        private slowPct = 30;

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
            return "arc_warden_flux";
        }
        private readVals(params?: { bp?: number; sp?: number }): void {
            const ab = this.GetAbility();
            this.blindPct = params?.bp ?? Int.val(ab, "arc_tempest_simulacrum", "blind_pct", 35);
            this.slowPct = params?.sp ?? Int.val(ab, "arc_tempest_simulacrum", "slow_pct", 30);
        }
        OnCreated(params?: { bp?: number; sp?: number }): void {
            this.readVals(params);
        }
        OnRefresh(params?: { bp?: number; sp?: number }): void {
            this.readVals(params);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BF1.arcBlindFuncs ??= [
                ModifierFunction.MISS_PERCENTAGE,
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierMiss_Percentage(): number {
            return this.blindPct;
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.slowPct;
        }
        OnTooltip(): number {
            return this.blindPct;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_arc_flux_debuff")
    class modifier_ot_oh_arc_flux_debuff extends UnitAmountModifier {
        private slowPct = 30;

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
            return "arc_warden_flux";
        }
        private readVals(params?: { fd?: number; sp?: number }): void {
            const ab = this.GetAbility();
            const dps = params?.fd ?? Oh.getOverhaulVal(ab, "arc_tempest_simulacrum", "flux_dps");
            this.slowPct = params?.sp ?? Int.val(ab, "arc_tempest_simulacrum", "slow_pct", 30);
            if (Tw.IS_SRV) this.setAmount(dps);
        }
        OnCreated(params?: { fd?: number; sp?: number }): void {
            super.OnCreated();
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const fx = Oh.createSpellParticle(
                    "particles/econ/events/fall_2022/mjollnir/mjollnir_shield_fall2022_beam_zap.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(fx, 1, p);
                this.AddParticle(fx, false, false, -1, false, false);
            }
            this.StartIntervalThink(0.5);
        }
        OnRefresh(params?: { fd?: number; sp?: number }): void {
            this.readVals(params);
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const caster = this.GetCaster();
            if (p === undefined || p.IsNull() || !p.IsAlive() || caster === undefined || caster.IsNull() || !Int.isCombatActive(caster)) {
                this.Destroy();
                return;
            }
            if (!p.IsMagicImmune()) {
                Oh.dealOverhaulSpellDamage(caster, p, this.GetAbility(), this.amount * 0.5, DamageTypes.MAGICAL);
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BF1.arcFluxFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.slowPct;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_arc_rune_surge")
    class modifier_ot_oh_arc_rune_surge extends UnitAmountModifier {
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
            return "arc_warden_tempest_double";
        }
        OnCreated(params?: { cdr?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            const cdr = params?.cdr ?? Int.val(this.GetAbility(), "arc_tempest_simulacrum", "bonus_cdr_pct", 20);
            this.setAmount(cdr);
        }
        OnRefresh(params?: { cdr?: number }): void {
            if (!Tw.IS_SRV) return;
            const cdr = params?.cdr ?? Int.val(this.GetAbility(), "arc_tempest_simulacrum", "bonus_cdr_pct", 20);
            this.setAmount(cdr);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (BF1.arcRuneStates ??= {
                [ModifierState.NO_UNIT_COLLISION]: true,
                [ModifierState.UNSLOWABLE]: true,
            });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BF1.arcRuneFuncs ??= [
                ModifierFunction.COOLDOWN_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierPercentageCooldown(): number {
            return this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_arc_field_thinker")
    class modifier_ot_oh_arc_field_thinker extends BaseModifier {
        private rad = 340;
        private barrier = 0;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params?: { r?: number; barrier?: number }): void {
            if (!Tw.IS_SRV) return;
            this.rad = math.max(220, params?.r ?? 340);
            this.barrier = math.max(0, params?.barrier ?? Oh.getOverhaulVal(this.GetAbility(), "arc_tempest_simulacrum", "field_barrier"));
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) {
                this.Destroy();
                return;
            }
            const pos = p.GetAbsOrigin();
            const fx = Oh.createSpellParticle(
                "particles/econ/events/frostivus/frostivus_fireworks_illumination.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(this.GetCaster()),
            );
            ParticleManager.SetParticleControl(fx, 0, pos);
            ParticleManager.SetParticleControl(fx, 1, Vector(this.rad, 1, 1));
            ParticleManager.SetParticleControl(fx, 15, Vector(90, 210, 255));
            ParticleManager.SetParticleControl(fx, 16, Vector(1, 0, 0));
            this.AddParticle(fx, false, false, -1, false, false);
            this.buffAllies(pos);
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) Oh.safeRemoveOverhaulUnit(this.GetParent());
        }
        private buffAllies(pos: Vector): void {
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const ab = this.GetAbility();
            const allies = Int.findTangibleAllies(caster.GetTeamNumber(), pos, this.rad);
            for (let i = 0; i < allies.length; i++) {
                Oh.applyAllDamageBarrier(allies[i], caster, ab, this.barrier, this.GetDuration());
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_arc_simulacrum_ai")
    class modifier_ot_oh_arc_simulacrum_ai extends BaseModifier {
        private dischargeIcd = 1.2;
        private dischargeRange = 950;
        private dischargeRad = 300;
        private fluxBurst = 110;
        private fluxDps = 45;
        private slowPct = 30;
        private slowDur = 3.0;
        private nextDischargeAt = 0;
        private anchorEnt: CDOTA_BaseNPC | undefined;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params?: {
            icd?: number;
            dr?: number;
            ar?: number;
            fb?: number;
            fd?: number;
            sp?: number;
            sd?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.dischargeIcd = math.max(0.4, params?.icd ?? Int.val(ab, "arc_tempest_simulacrum", "proc_icd", 1.2));
            this.dischargeRange = params?.dr ?? Int.val(ab, "arc_tempest_simulacrum", "max_range", 950);
            this.dischargeRad = params?.ar ?? Int.val(ab, "arc_tempest_simulacrum", "burst_radius", 300);
            this.fluxBurst = params?.fb ?? Oh.getOverhaulVal(ab, "arc_tempest_simulacrum", "burst_damage");
            this.fluxDps = params?.fd ?? Oh.getOverhaulVal(ab, "arc_tempest_simulacrum", "flux_dps");
            this.slowPct = params?.sp ?? Int.val(ab, "arc_tempest_simulacrum", "slow_pct", 30);
            this.slowDur = params?.sd ?? Int.val(ab, "arc_tempest_simulacrum", "slow_duration", 3.0);
            this.nextDischargeAt = 0;

            const u = this.GetParent();
            const caster = this.GetCaster();
            if (u === undefined || u.IsNull() || caster === undefined || caster.IsNull()) {
                this.Destroy();
                return;
            }
            const fx = Oh.createSpellParticle(
                "particles/econ/events/fall_2022/teleport/teleport_start_fall2022_twister.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                u,
            );
            this.AddParticle(fx, false, false, -1, false, false);

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            this.anchorEnt = anchor;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.subscribeSource(anchor, "ON_ATTACK_LANDED", this, this.onAnchorAttack, true);
                hub.subscribeSource(anchor, "ON_ABILITY_FULLY_CAST", this, this.onAnchorSpellCast, true);
                hub.subscribeAnyDeath(u, this, this.onAnyDeath);
            }
            Int.acquireSummonTarget(u, caster);
        }
        private onAnchorAttack(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
            const u = this.GetParent();
            if (u === undefined || u.IsNull() || !u.IsAlive()) return;
            if (params.target.GetTeamNumber() !== u.GetTeamNumber()) {
                Int.orderSummonAttack(u, params.target);
            }
        }
        private onAnyDeath(deadUnit: CDOTA_BaseNPC): void {
            if (!Tw.IS_SRV) return;
            const u = this.GetParent();
            const caster = this.GetCaster();
            if (u === undefined || u.IsNull() || !u.IsAlive()) return;
            if (deadUnit === this.anchorEnt) {
                Oh.safeRemoveOverhaulUnit(u);
                if (!this.IsNull()) this.Destroy();
                return;
            }
            if (u.GetAttackTarget() === deadUnit || u.GetAttackTarget() === undefined) {
                Int.acquireSummonTarget(u, caster);
            }
        }
        private onAnchorSpellCast(params: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
            if (params.ability.IsItem() || params.ability === this.GetAbility()) return;
            const u = this.GetParent();
            const caster = this.GetCaster();
            if (u === undefined || u.IsNull() || !u.IsAlive() || caster === undefined || caster.IsNull() || !Int.isCombatActive(caster)) {
                return;
            }
            const now = GameRules.GetGameTime();
            if (now < this.nextDischargeAt) return;

            const uPos = u.GetAbsOrigin();
            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), uPos, this.dischargeRange, true);
            const picks = Int.pickPriorityEnemies(enemies, uPos.x, uPos.y, 1);
            if (picks.length === 0) return;

            this.nextDischargeAt = now + this.dischargeIcd;
            const tgt = picks[0];
            const tgtPos = tgt.GetAbsOrigin();
            const ab = this.GetAbility();
            Tw.getItemEventHub()?.emitCombatSound("Hero_ArcWarden.Flux.Cast", u, 0.2, 2);
            Oh.burstFx({
                path: "particles/econ/items/arc_warden/arc_warden_ti9_immortal/arc_warden_ti9_wraith_cast.vpcf",
                pos: Vector(uPos.x, uPos.y, uPos.z + 64),
                owner: caster,
                cp1Hitloc: tgt,
            });
            Oh.burstFx({
                path: "particles/econ/items/arc_warden/arc_warden_ti9_immortal/arc_warden_wraith_ti9_prj_shards.vpcf",
                pos: tgtPos,
                owner: caster,
                cp1Pos: tgtPos,
            });
            const aoeEnemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), tgtPos, this.dischargeRad, true);
            for (let i = 0; i < aoeEnemies.length; i++) {
                const e = aoeEnemies[i];
                Oh.dealOverhaulSpellDamage(caster, e, ab, this.fluxBurst, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    e.AddNewModifier(caster, ab, "modifier_ot_oh_arc_flux_debuff", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, this.slowDur),
                        fd: this.fluxDps,
                        sp: this.slowPct,
                    });
                }
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const hub = Tw.getItemEventHub();
            hub?.unsubscribeMod(this.GetParent(), this);
            if (this.anchorEnt !== undefined && !this.anchorEnt.IsNull()) {
                hub?.unsubscribeMod(this.anchorEnt, this);
                const cIdx = Oh.entIdxOf(this.anchorEnt);
                if (cIdx >= 0 && BF1.activeArcTwinByOwner[cIdx] === this.GetParent()) {
                    BF1.activeArcTwinByOwner[cIdx] = undefined;
                }
            }
        }
    }

    // ------------------------------------------------------------------------
    // 2. BREWMASTER — `ot_brewmaster_primal_split` (`brew_elemental_triad`)
    //    Keep+Fix: Anchor-scaled Brewlings, exact 0.5s Fire cadence, O(1) focus, Scepter Brewed Up
    // ------------------------------------------------------------------------

    @registerAbility("ot_brewmaster_primal_split")
    class ot_brewmaster_primal_split extends BaseAbility {
        GetAOERadius(): number {
            const baseRad = Int.sv(this, "radius", 450);
            const c = this.GetCaster();
            if (c !== undefined && !c.IsNull() && c.HasScepter()) {
                return baseRad + Int.sv(this, "aoe_radius", 120);
            }
            return baseRad;
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const hasScepter = anchor.HasScepter();

            const radius =
                Int.sv(this, "radius", 450) +
                (hasScepter ? Int.sv(this, "aoe_radius", 120) : 0);
            const duration = Int.sv(this, "duration", 10.0);
            anchor.AddNewModifier(caster, this, "modifier_ot_oh_brew_triad_stance", { duration });

            const flatHp = Oh.special(this, "spirit_hp");
            const flatAtk = Oh.special(this, "spirit_atk");
            const hpAnchorPct = Int.sv(this, "summon_health_pct", 65);
            const atkAnchorPct = Int.sv(this, "outgoing_pct", 55);
            const scepStatMul = hasScepter ? 1 + Int.sv(this, "scepter_stat_pct", 35) * 0.01 : 1;
            const scepCdMul = hasScepter ? math.max(0.4, 1 - Int.sv(this, "scepter_cd_reduction", 30) * 0.01) : 1;
            const scepDmgMul = hasScepter ? 1 + Int.sv(this, "scepter_pct_damage", 25) * 0.01 : 1;

            const anchorHp = math.max(Oh.hook.tempestOwnerMinHealth, anchor.GetMaxHealth());
            const anchorAtk = Int.computeAnchorAtk(caster, anchor);
            const anchorArmor = math.max(6, anchor.GetPhysicalArmorValue(false) * 0.65);
            const spiritHp = math.max(flatHp, anchorHp * (hpAnchorPct * 0.01)) * scepStatMul;
            const spiritAtk = math.max(flatAtk, anchorAtk * (atkAnchorPct * 0.01)) * scepStatMul;

            const boulderDmg = Oh.special(this, "boulder_damage") * scepDmgMul;
            const boulderRad = Int.sv(this, "impact_radius", 240);
            const stunDur = Int.sv(this, "stun_duration", 1.2);
            const immoDps = Oh.special(this, "immolation_dps") * scepDmgMul;
            const immoRad = Int.sv(this, "burn_radius", 320);

            const pos = Int.resolveNoTargetCenter(caster, anchor, origin, radius, true);
            Tw.getItemEventHub()?.emitCombatSound("Hero_Brewmaster.PrimalSplit.Cast", anchor, 0.15, 2);
            Oh.burstFx({
                path: "particles/units/heroes/hero_brewmaster/brewmaster_primal_split_explosion.vpcf",
                pos,
                owner: caster,
            });
            Oh.burstFx({
                path: "particles/econ/items/brewmaster/brewmaster_offhand_elixir/brewmaster_offhand_elixir_ground.vpcf",
                pos,
                owner: caster,
                maxDurSec: 1.5,
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, radius, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                Oh.dealOverhaulSpellDamage(caster, e, this, boulderDmg * 0.65, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    Oh.applyGenericMsSlow(e, caster, this, 30, 2.2);
                }
            }

            const spiritUnits = [
                "npc_dota_brewmaster_earth_1",
                "npc_dota_brewmaster_storm_1",
                "npc_dota_brewmaster_fire_1",
                "npc_dota_brewmaster_void_1",
            ];
            for (let i = 0; i < spiritUnits.length; i++) {
                const ang = (2.0 * math.pi * i) / spiritUnits.length;
                const sp = GetGroundPosition(Vector(pos.x + math.cos(ang) * 125, pos.y + math.sin(ang) * 125, pos.z), caster);
                const hpMul = i === 0 ? 1.25 : i === 2 ? 0.95 : 1.0;
                const atkMul = i === 2 ? 1.25 : i === 3 ? 1.15 : 1.0;
                const baseArm = (i === 0 ? math.max(10, anchorArmor * 1.2) : anchorArmor) * scepStatMul;
                const spUnit = Oh.spawnRoundBoundSummon(
                    caster,
                    spiritUnits[i],
                    sp,
                    duration,
                    spiritHp * hpMul,
                    spiritAtk * atkMul * 0.92,
                    spiritAtk * atkMul * 1.08,
                    baseArm,
                    true,
                );
                if (spUnit !== undefined && !spUnit.IsNull()) {
                    Oh.inheritOverhaulEnemyFlag(spUnit, caster);
                    Int.stripNativeAbilities(spUnit);
                    spUnit.RemoveModifierByName("modifier_brewmaster_fire_permanent_immolation");
                    spUnit.RemoveModifierByName("modifier_brewmaster_earth_spell_immunity");
                    spUnit.SetBaseMoveSpeed(i === 2 ? 420 : 375);
                    spUnit.SetBaseAttackTime(i === 2 ? 1.25 : 1.4);
                    spUnit.AddNewModifier(caster, this, "modifier_ot_oh_brew_spirit_ai", {
                        duration,
                        kind: i + 1,
                        bd: boulderDmg,
                        br: boulderRad,
                        sd: stunDur,
                        idps: immoDps,
                        ir: immoRad,
                        cm: scepCdMul,
                    });
                }
            }
        }
        OnProjectileHit_ExtraData(
            target: CDOTA_BaseNPC | undefined,
            location: Vector,
            extraData: { dmg?: number; stun?: number; rad?: number },
        ): boolean {
            if (!Tw.IS_SRV) return true;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || !Int.isCombatActive(caster)) return true;
            const hitPos = target !== undefined && !target.IsNull() ? target.GetAbsOrigin() : location;
            const dmg = extraData?.dmg ?? Oh.special(this, "boulder_damage");
            const stunDur = extraData?.stun ?? Int.sv(this, "stun_duration", 1.2);
            const rad = extraData?.rad ?? Int.sv(this, "impact_radius", 240);

            Oh.burstFx({
                path: "particles/units/heroes/hero_brewmaster/brewmaster_hurl_boulder_explode.vpcf",
                pos: hitPos,
                owner: caster,
                extraPosCps: [1, 3],
            });
            Tw.getItemEventHub()?.emitCombatSound("Hero_Brewmaster.Barrel.Explode", caster, 0.12, 3);

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), hitPos, rad, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                Oh.dealOverhaulSpellDamage(caster, e, this, dmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive() && stunDur > 0) {
                    e.AddNewModifier(caster, this, "modifier_stunned", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, stunDur),
                    });
                }
            }
            return true;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_brew_spirit_ai")
    class modifier_ot_oh_brew_spirit_ai extends BaseModifier {
        // kind: 1 = Earth (Hurl Boulder), 2 = Storm (Dispel Zap), 3 = Fire (0.5s Immolation), 4 = Void (Astral Pull)
        private kind = 1;
        private boulderDmg = 120;
        private boulderRad = 240;
        private stunDur = 1.2;
        private immoDps = 40;
        private immoRad = 320;
        private anchorEnt: CDOTA_BaseNPC | undefined;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params?: {
            kind?: number;
            bd?: number;
            br?: number;
            sd?: number;
            idps?: number;
            ir?: number;
            cm?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.kind = params?.kind ?? 1;
            this.boulderDmg = params?.bd ?? Oh.getOverhaulVal(ab, "brew_elemental_triad", "boulder_damage");
            this.boulderRad = params?.br ?? Int.val(ab, "brew_elemental_triad", "impact_radius", 240);
            this.stunDur = params?.sd ?? Int.val(ab, "brew_elemental_triad", "stun_duration", 1.2);
            this.immoDps = params?.idps ?? Oh.getOverhaulVal(ab, "brew_elemental_triad", "immolation_dps");
            this.immoRad = params?.ir ?? Int.val(ab, "brew_elemental_triad", "burn_radius", 320);
            const cdMul = math.max(0.4, params?.cm ?? 1.0);

            const u = this.GetParent();
            const caster = this.GetCaster();
            if (u === undefined || u.IsNull() || caster === undefined || caster.IsNull()) {
                this.Destroy();
                return;
            }
            const uPos = u.GetAbsOrigin();
            if (this.kind === 3) {
                const fx = Oh.createSpellParticle(
                    "particles/econ/events/diretide_2020/emblem/fall20_emblem_gem_green_twinkle.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    u,
                );
                ParticleManager.SetParticleControlEnt(fx, 3, u, ParticleAttachment.ABSORIGIN_FOLLOW, "", uPos, true);
                ParticleManager.SetParticleControl(fx, 5, Vector(math.max(1.5, this.GetDuration()), 0, 0));
                this.AddParticle(fx, false, false, -1, false, false);
            } else if (this.kind === 4) {
                const fx = Oh.createSpellParticle(
                    "particles/econ/events/fall_2022/teleport/teleport_start_fall2022_energy.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    u,
                );
                this.AddParticle(fx, false, false, -1, false, false);
            }

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            this.anchorEnt = anchor;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.subscribeSource(anchor, "ON_ATTACK_LANDED", this, this.onAnchorAttack, true);
                hub.subscribeAnyDeath(u, this, this.onAnyDeath);
            }
            Int.acquireSummonTarget(u, caster);

            // Exact natural spell cadence: 0.5s Fire (zero timer drift!), ~2.0-3.4s Earth/Storm/Void
            const cadence =
                this.kind === 3
                    ? 0.5
                    : this.kind === 1
                      ? 3.4 * cdMul
                      : this.kind === 2
                        ? 3.0 * cdMul
                        : 2.8 * cdMul;
            this.StartIntervalThink(cadence);
        }
        private onAnchorAttack(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
            const u = this.GetParent();
            if (u === undefined || u.IsNull() || !u.IsAlive()) return;
            if (params.target.GetTeamNumber() !== u.GetTeamNumber()) {
                Int.orderSummonAttack(u, params.target);
            }
        }
        private onAnyDeath(deadUnit: CDOTA_BaseNPC): void {
            if (!Tw.IS_SRV) return;
            const u = this.GetParent();
            if (u === undefined || u.IsNull() || !u.IsAlive()) return;
            if (deadUnit === this.anchorEnt) {
                Oh.safeRemoveOverhaulUnit(u);
                if (!this.IsNull()) this.Destroy();
                return;
            }
            if (u.GetAttackTarget() === deadUnit || u.GetAttackTarget() === undefined) {
                Int.acquireSummonTarget(u, this.GetCaster());
            }
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const u = this.GetParent();
            const caster = this.GetCaster();
            if (u === undefined || u.IsNull() || !u.IsAlive() || caster === undefined || caster.IsNull() || !Int.isCombatActive(caster)) {
                Oh.safeRemoveOverhaulUnit(u);
                if (!this.IsNull()) this.Destroy();
                return;
            }
            const pos = u.GetAbsOrigin();
            const ab = this.GetAbility();

            if (this.kind === 3) {
                const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, this.immoRad, true);
                for (let i = 0; i < enemies.length; i++) {
                    Oh.dealOverhaulSpellDamage(caster, enemies[i], ab, this.immoDps * 0.5, DamageTypes.MAGICAL);
                }
            } else if (this.kind === 1) {
                const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, 760, true);
                const picks = Int.pickPriorityEnemies(enemies, pos.x, pos.y, 1);
                if (picks.length > 0 && ab !== undefined && !ab.IsNull()) {
                    Tw.getItemEventHub()?.emitCombatSound("Hero_Brewmaster.Barrel.Cast", u, 0.2, 2);
                    ProjectileManager.CreateTrackingProjectile({
                        Target: picks[0],
                        Source: u,
                        Ability: ab,
                        EffectName: Oh.spellParticle("particles/units/heroes/hero_brewmaster/brewmaster_hurl_boulder.vpcf"),
                        iMoveSpeed: 1050,
                        bDodgeable: false,
                        bProvidesVision: false,
                        vSourceLoc: Vector(pos.x, pos.y, pos.z + 64),
                        ExtraData: { dmg: this.boulderDmg, stun: this.stunDur, rad: this.boulderRad },
                    });
                }
            } else if (this.kind === 2) {
                const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, 680, true);
                const picks = Int.pickPriorityEnemies(enemies, pos.x, pos.y, 3);
                if (picks.length > 0) {
                    Tw.getItemEventHub()?.emitCombatSound("Hero_Brewmaster.DispelMagic", u, 0.2, 2);
                    for (let i = 0; i < picks.length; i++) {
                        const e = picks[i];
                        const ep = e.GetAbsOrigin();
                        Oh.burstFx({
                            path: "particles/econ/events/frostivus/frostivus_tree_cast_ability.vpcf",
                            pos: ep,
                            cp1Pos: ep,
                            owner: caster,
                            extraPosCps: [2, 5],
                        });
                        e.Purge(true, false, false, false, false);
                        Oh.dealOverhaulSpellDamage(caster, e, ab, this.boulderDmg * 0.72, DamageTypes.MAGICAL);
                        if (!e.IsNull() && e.IsAlive()) {
                            Oh.applyGenericMsSlow(e, caster, ab, 30, 2.2);
                        }
                    }
                }
            } else {
                const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, 360, true);
                if (enemies.length > 0) {
                    Tw.getItemEventHub()?.emitCombatSound("Hero_Brewmaster.CinderBrew.Cast", u, 0.2, 2);
                    Oh.burstFx({
                        path: "particles/econ/events/frostivus/frostivus_tree_cast_burst.vpcf",
                        pos,
                        owner: caster,
                    });
                    for (let i = 0; i < enemies.length; i++) {
                        const e = enemies[i];
                        Oh.dealOverhaulSpellDamage(caster, e, ab, this.boulderDmg * 0.85, DamageTypes.MAGICAL);
                        if (!e.IsNull() && e.IsAlive()) {
                            Oh.applyGenericMsSlow(e, caster, ab, 35, 2.5);
                            Int.pullEnemyInward(caster, ab, e, pos, 140, 0.25);
                        }
                    }
                }
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const hub = Tw.getItemEventHub();
            hub?.unsubscribeMod(this.GetParent(), this);
            if (this.anchorEnt !== undefined && !this.anchorEnt.IsNull()) {
                hub?.unsubscribeMod(this.anchorEnt, this);
            }
        }
    }

    // AI recast lock referenced by `unit_ai_hints.ts`. No stat properties or periodic updates.
    @registerModifier(MOD_FILE, "modifier_ot_oh_brew_triad_stance")
    class modifier_ot_oh_brew_triad_stance extends BaseModifier {
        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
    }
}

// ============================================================================
// GROUP 1b: Familiar Elite (`EC047`), Elder Titan (`×2` Keep+Fix + Scepter/Shard)
// ============================================================================

function registerBatchF1Group1b(): void {
    // ------------------------------------------------------------------------
    // 3. FAMILIAR ELITE (`EC047` `大石像鬼`) — `ot_ec_familiar_stone_dive`
    // ------------------------------------------------------------------------

    @registerAbility("ot_ec_familiar_stone_dive")
    class ot_ec_familiar_stone_dive extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_ec_familiar_stone_dive";
        }
        GetAOERadius(): number {
            return Int.sv(this, "radius", 360);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_ec_familiar_stone_dive")
    class modifier_ot_ec_familiar_stone_dive extends BaseModifier {
        private readonly diveCredit = new HealCredit(this);
        private nextDiveAt = 0;
        private diveHeal?: number;
        private diving = false;

        IsHidden(): boolean {
            return true;
        }
        IsPermanent(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        public rebindHubSubscriptions(): void {
            if (!Tw.IS_SRV) return;
            const u = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (u !== undefined && !u.IsNull() && hub !== undefined) {
                hub.subscribeTarget(u, "ON_TAKEDAMAGE", this, this.onOwnerTakeDamage, true);
            }
        }
        public resetRoundCombatState(): void {
            if (!Tw.IS_SRV) return;
            this.nextDiveAt = 0;
            this.diveHeal = undefined;
            this.diving = false;
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.nextDiveAt = 0;
            this.diveHeal = undefined;
            this.diving = false;
            this.rebindHubSubscriptions();
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.diveHeal = undefined;
            this.rebindHubSubscriptions();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        private onOwnerTakeDamage(params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || this.diving || params === undefined) return;
            const u = this.GetParent();
            if (u === undefined || u.IsNull() || !u.IsAlive() || params.unit !== u) return;
            if ((params.damage ?? 0) <= 0) return;
            if (u.PassivesDisabled() || u.IsStunned() || u.IsRooted() || u.IsHexed() || u.IsOutOfGame()) return;
            if (!Oh.isActiveCombatOrFreePractice(u)) return;
            if (u.GetHealthPercent() > 80) return;

            const now = GameRules.GetGameTime();
            if (now < this.nextDiveAt) return;

            const ab = this.GetAbility();
            const lv = ab !== undefined && !ab.IsNull() ? math.max(1, math.min(4, ab.GetLevel())) : 1;
            const rad = math.max(120, Int.sv(ab, "radius", 360));
            const slamDmg = Oh.special(ab, "slam_damage");
            const stunDur = Int.sv(ab, "stun_duration", 0.85 + 0.15 * lv);
            const diveInt = math.max(2.0, Int.sv(ab, "dive_interval", 5.0));
            const up = u.GetAbsOrigin();
            const enemies = Oh.queryOverhaulEnemies(u.GetTeamNumber(), up, 880, true);
            if (enemies.length === 0) {
                this.nextDiveAt = now + 0.75;
                return;
            }
            this.nextDiveAt = now + diveInt;
            this.diving = true;

            let bestPos = enemies[0].GetAbsOrigin();
            let bestScore = -1;
            const rSq = rad * rad;
            const limit = math.min(enemies.length, 12);
            for (let i = 0; i < limit; i++) {
                const ep = enemies[i].GetAbsOrigin();
                const candGround = GetGroundPosition(ep, u);
                if (GridNav !== undefined && (!GridNav.IsTraversable(candGround) || GridNav.IsBlocked(candGround))) {
                    continue;
                }
                let score = 0;
                for (let j = 0; j < enemies.length; j++) {
                    const op = enemies[j].GetAbsOrigin();
                    const dx = op.x - ep.x;
                    const dy = op.y - ep.y;
                    if (dx * dx + dy * dy <= rSq) score += 1;
                }
                if (Oh.isBossUnit(enemies[i]) || Oh.isCaptainOrEliteUnit(enemies[i]) || enemies[i].IsRealHero()) {
                    score += 2;
                }
                if (score > bestScore) {
                    bestScore = score;
                    bestPos = candGround;
                }
            }

            let landPos = GetGroundPosition(bestPos, u);
            if (GridNav !== undefined && (!GridNav.IsTraversable(landPos) || GridNav.IsBlocked(landPos))) {
                landPos = GetGroundPosition(up, u);
            }

            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.displaceUnitAirSafe(u, landPos, up);
            } else {
                FindClearSpaceForUnit(u, landPos, true);
            }
            if (!u.IsNull() && u.IsAlive()) {
                this.diveHeal ??= u.GetMaxHealth() * (Int.sv(ab, "self_heal_pct", 15) * 0.01);
                Int.healUnit(u, ab, this.diveHeal, this.diveCredit);
            }

            const finalPos = u.GetAbsOrigin();
            Oh.burstFx({
                path: "particles/units/heroes/hero_visage/visage_stone_form_area_smoke.vpcf",
                pos: finalPos,
                owner: u,
                radiusCp: 1,
                radius: rad,
            });
            Oh.burstFx({
                path: "particles/units/heroes/hero_visage/visage_stoneform_blast.vpcf",
                pos: finalPos,
                owner: u,
            });
            if (hub !== undefined) {
                hub.emitCombatSound("Hero_Visage.SummonFamiliars.Cast", u, 0.15, 3);
            }

            const hitEnemies = Oh.queryOverhaulEnemies(u.GetTeamNumber(), finalPos, rad, true);
            for (let i = 0; i < hitEnemies.length; i++) {
                const e = hitEnemies[i];
                Oh.dealOverhaulSpellDamage(u, e, ab, slamDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive() && !e.IsMagicImmune() && stunDur > 0) {
                    e.AddNewModifier(u, ab, "modifier_stunned", {
                        duration: Tw.scaleEnemyDebuffDur(u, e, stunDur),
                    });
                }
            }
            this.diving = false;
        }
    }

    // ------------------------------------------------------------------------
    // 4a. ELDER TITAN — `ot_elder_titan_ancestral_spirit` (`et_astral_sweep`)
    //     Keep+Fix: 10 Hz + 96u stride sweep, zero oscillation, AddParticle return aura, Scepter BKB
    // ------------------------------------------------------------------------

    @registerAbility("ot_elder_titan_ancestral_spirit")
    class ot_elder_titan_ancestral_spirit extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 320);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const dest = GetGroundPosition(Int.resolvePos(target, cursor, origin), caster);

            const radius = Int.sv(this, "radius", 320);
            const passDmg = Oh.special(this, "pass_damage");
            const buffDur = Int.sv(this, "buff_duration", 8.0);
            const slowPct = Int.sv(this, "slow_pct", 20);
            const slowDur = Int.sv(this, "slow_duration", 2.0);

            Tw.getItemEventHub()?.emitCombatSound("Hero_ElderTitan.AncestralSpirit.Cast", caster, 0.15, 2);
            Oh.burstFx({
                path: "particles/units/heroes/hero_elder_titan/elder_titan_ancestral_spirit_cast.vpcf",
                pos: dest,
                owner: caster,
                extraPosCps: [2],
            });

            const spirit = CreateModifierThinker(
                caster,
                this,
                "modifier_ot_oh_et_astral_spirit_thinker",
                {
                    duration: 2.8,
                    r: radius,
                    pd: passDmg,
                    bd: buffDur,
                    sp: slowPct,
                    sd: slowDur,
                    dx: dest.x,
                    dy: dest.y,
                    dz: dest.z,
                },
                origin,
                caster.GetTeamNumber(),
                false,
            );
            Oh.registerTransientOverhaulEntity(spirit);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_et_scepter_bkb")
    class modifier_ot_oh_et_scepter_bkb extends UnitAmountModifier {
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
            return "elder_titan_ancestral_spirit";
        }
        OnCreated(params?: { mr?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            const mr = params?.mr ?? Int.val(this.GetAbility(), "et_astral_sweep", "bonus_mr_pct", 60);
            this.setAmount(mr);
        }
        OnRefresh(params?: { mr?: number }): void {
            if (!Tw.IS_SRV) return;
            const mr = params?.mr ?? Int.val(this.GetAbility(), "et_astral_sweep", "bonus_mr_pct", 60);
            this.setAmount(mr);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (BF1.etScepterBkbStates ??= {
                [ModifierState.DEBUFF_IMMUNE]: true,
            });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BF1.etScepterBkbFuncs ??= [
                ModifierFunction.MAGICAL_RESISTANCE_BONUS,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierMagicalResistanceBonus(): number {
            return this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_et_astral_return_fx")
    class modifier_ot_oh_et_astral_return_fx extends BaseModifier {
        private anchorIdx = -1;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) {
                this.Destroy();
                return;
            }
            this.anchorIdx = Oh.entIdxOf(p);
            if (this.anchorIdx >= 0) BF1.etReturnFxByAnchor[this.anchorIdx] = this;
            const pos = p.GetAbsOrigin();
            const fx = Oh.createSpellParticle(
                "particles/econ/items/elder_titan/elder_titan_2021/elder_titan_2021_earth_splitter_projectile.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                p,
            );
            ParticleManager.SetParticleControlEnt(fx, 1, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
            ParticleManager.SetParticleControlEnt(fx, 3, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
            ParticleManager.SetParticleControlEnt(fx, 7, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
            ParticleManager.SetParticleControl(fx, 5, Vector(255, 195, 95));
            this.AddParticle(fx, false, false, -1, false, false);
            Tw.getItemEventHub()?.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onOwnerDamaged, true);
        }
        private onOwnerDamaged(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !p.IsAlive() || !p.HasModifier("modifier_ot_oh_all_barrier")) {
                this.Destroy();
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
            if (this.anchorIdx >= 0 && BF1.etReturnFxByAnchor[this.anchorIdx] === this) {
                BF1.etReturnFxByAnchor[this.anchorIdx] = undefined;
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_et_astral_spirit_thinker")
    class modifier_ot_oh_et_astral_spirit_thinker extends BaseModifier {
        private rad = 320;
        private passDmg = 0;
        private buffDur = 8.0;
        private slowPct = 20;
        private slowDur = 2.0;
        private anchorIdx = -1;
        private destX = 0;
        private destY = 0;
        private lastSweepX = 0;
        private lastSweepY = 0;
        private elapsed = 0;
        private curvedToNext = false;
        private returning = false;
        private delivered = false;
        private unitHits = 0;
        private heroHits = 0;
        private hitEnts: Record<number, true | undefined> = {};
        private spirit?: CBaseAnimatingActivity;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params?: {
            r?: number;
            pd?: number;
            bd?: number;
            sp?: number;
            sd?: number;
            dx?: number;
            dy?: number;
            dz?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.rad = params?.r ?? Int.val(ab, "et_astral_sweep", "radius", 320);
            this.passDmg = params?.pd ?? Oh.getOverhaulVal(ab, "et_astral_sweep", "pass_damage");
            this.buffDur = params?.bd ?? Int.val(ab, "et_astral_sweep", "buff_duration", 8.0);
            this.slowPct = params?.sp ?? Int.val(ab, "et_astral_sweep", "slow_pct", 20);
            this.slowDur = params?.sd ?? Int.val(ab, "et_astral_sweep", "slow_duration", 2.0);
            const p = this.GetParent();
            const caster = this.GetCaster();
            if (p === undefined || p.IsNull() || caster === undefined || caster.IsNull()) {
                this.Destroy();
                return;
            }
            const pos = p.GetAbsOrigin();
            this.destX = params?.dx ?? pos.x;
            this.destY = params?.dy ?? pos.y;
            this.lastSweepX = pos.x;
            this.lastSweepY = pos.y;
            this.elapsed = 0;
            this.curvedToNext = false;
            this.returning = false;
            this.delivered = false;
            this.unitHits = 0;
            this.heroHits = 0;
            this.hitEnts = {};

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            this.anchorIdx = Oh.entIdxOf(anchor);
            if (this.anchorIdx >= 0) {
                BF1.activeEtSpiritsByAnchor[this.anchorIdx] = p;
            }

            this.spirit = Oh.spawnVisualProp(
                "npc_dota_elder_titan_ancestral_spirit",
                "models/heroes/elder_titan/ancestral_spirit.vmdl",
                pos,
                1,
                "run",
            );
            const source = this.spirit ?? p;
            const fx = Oh.createSpellParticle(
                "particles/econ/items/elder_titan/elder_titan_2021/elder_titan_2021_earth_splitter_side_branch.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                source,
            );
            ParticleManager.SetParticleControlEnt(fx, 1, source, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
            this.AddParticle(fx, false, false, -1, false, false);

            this.sweepHitAt(pos);
            this.StartIntervalThink(0.1);
        }
        private sweepHitAt(pos: Vector): void {
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const ab = this.GetAbility();
            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, this.rad, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                const idx = Oh.entIdxOf(e);
                if (idx < 0 || this.hitEnts[idx] === true) continue;
                this.hitEnts[idx] = true;
                if (Oh.countsAsHeroForOverhaul(e, 1)) this.heroHits += 1;
                else this.unitHits += 1;
                if (Tw.allowImpactFx(i)) {
                    Oh.burstFx({
                        path: "particles/econ/items/elder_titan/elder_titan_ti7/elder_titan_echo_stomp_ti7_end.vpcf",
                        pos: e.GetAbsOrigin(),
                        owner: caster,
                    });
                }
                Oh.dealOverhaulSpellDamage(caster, e, ab, this.passDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    Oh.applyGenericMsSlow(e, caster, ab, this.slowPct, this.slowDur);
                }
                Tw.getItemEventHub()?.emitCombatSound("Hero_ElderTitan.AncestralSpirit.Damage", e, 0.08, 4);
            }
        }
        private deliverReturnBuff(): void {
            if (this.delivered) return;
            this.delivered = true;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || !Int.isCombatActive(caster)) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (anchor === undefined || anchor.IsNull() || !anchor.IsAlive() || Oh.isUnitDefeatedOrDead(anchor)) return;
            const ab = this.GetAbility();
            const weightedHits = this.unitHits + this.heroHits * 2;
            const effHits = math.max(1, math.min(12, weightedHits));
            const base = Oh.getOverhaulVal(ab, "et_astral_sweep", "return_barrier");
            const perHit = Oh.getOverhaulVal(ab, "et_astral_sweep", "return_barrier_per_hit");
            Oh.applyAllDamageBarrier(anchor, caster, ab, base + effHits * perHit, this.buffDur);
            anchor.AddNewModifier(caster, ab, "modifier_ot_oh_et_astral_return_fx", { duration: this.buffDur });
            Tw.getItemEventHub()?.emitCombatSound("Hero_ElderTitan.AncestralSpirit.Buff", anchor, 0.15, 2);

            // Aghanim's Scepter: return Debuff Immunity + Magic Resistance scaled by hits
            if (anchor.HasScepter() && this.unitHits + this.heroHits > 0) {
                const perUnit = Oh.getOverhaulVal(ab, "et_astral_sweep", "dur_ext_per_new_enemy");
                const perHero = Oh.getOverhaulVal(ab, "et_astral_sweep", "immune_dur");
                const maxDur = Oh.getOverhaulVal(ab, "et_astral_sweep", "max_duration");
                const mrPct = Oh.getOverhaulVal(ab, "et_astral_sweep", "bonus_mr_pct");
                const bkbDur = math.min(maxDur, this.unitHits * perUnit + this.heroHits * perHero);
                if (bkbDur > 0.1) {
                    anchor.AddNewModifier(caster, ab, "modifier_ot_oh_et_scepter_bkb", {
                        duration: bkbDur,
                        mr: mrPct,
                    });
                }
            }
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const caster = this.GetCaster();
            if (p === undefined || p.IsNull() || caster === undefined || caster.IsNull() || !Int.isCombatActive(caster)) {
                this.Destroy();
                return;
            }
            const elapsed = this.GetElapsedTime();
            const dt = elapsed - this.elapsed;
            this.elapsed = elapsed;
            const cur = p.GetAbsOrigin();
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (this.elapsed >= 1.55 && !this.returning) {
                this.returning = true;
                Tw.getItemEventHub()?.emitCombatSound("Hero_ElderTitan.AncestralSpirit.Return", anchor, 0.15, 2);
            }

            let tx = this.destX;
            let ty = this.destY;
            let speed = 820;
            if (this.returning) {
                const ap = anchor.GetAbsOrigin();
                tx = ap.x;
                ty = ap.y;
                speed = 1150;
            } else if (!this.curvedToNext) {
                const dDestX = this.destX - cur.x;
                const dDestY = this.destY - cur.y;
                if (dDestX * dDestX + dDestY * dDestY < 4900) {
                    this.curvedToNext = true;
                    const near = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), cur, this.rad + 260, true);
                    for (let i = 0; i < near.length; i++) {
                        const idx = Oh.entIdxOf(near[i]);
                        if (idx >= 0 && this.hitEnts[idx] !== true) {
                            const np = near[i].GetAbsOrigin();
                            this.destX = np.x;
                            this.destY = np.y;
                            tx = np.x;
                            ty = np.y;
                            break;
                        }
                    }
                }
            }

            const dx = tx - cur.x;
            const dy = ty - cur.y;
            const dist = math.sqrt(dx * dx + dy * dy);
            let nextPos = cur;
            const step = speed * dt;
            if (dist > 4) {
                const move = math.min(dist, step);
                nextPos = GetGroundPosition(Vector(cur.x + (dx / dist) * move, cur.y + (dy / dist) * move, cur.z), p);
                p.SetAbsOrigin(nextPos);
                if (this.spirit !== undefined && !this.spirit.IsNull()) {
                    this.spirit.SetForwardVector(Vector(dx / dist, dy / dist, 0));
                    this.spirit.SetAbsOrigin(nextPos);
                }
            }

            // Stride-gate sweep checks (>= 96u traveled) to cut spatial queries 4-5x
            const sdx = nextPos.x - this.lastSweepX;
            const sdy = nextPos.y - this.lastSweepY;
            if (sdx * sdx + sdy * sdy >= 9216) {
                this.lastSweepX = nextPos.x;
                this.lastSweepY = nextPos.y;
                this.sweepHitAt(nextPos);
            }

            if (this.returning && (dist <= 115 || this.elapsed >= 2.65)) {
                this.sweepHitAt(nextPos);
                this.deliverReturnBuff();
                this.Destroy();
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (this.anchorIdx >= 0 && BF1.activeEtSpiritsByAnchor[this.anchorIdx] === p) {
                BF1.activeEtSpiritsByAnchor[this.anchorIdx] = undefined;
            }
            if (!this.delivered) {
                this.deliverReturnBuff();
            }
            const br = Oh.getRosterBridgeLazy();
            br?.safeRemoveEntity(this.spirit);
            br?.safeRemoveEntity(p);
        }
    }

    // ------------------------------------------------------------------------
    // 4b. ELDER TITAN — `ot_elder_titan_echo_stomp` (`et_twin_stomp`)
    //     Keep+Fix: BKB-safe stun/pull, additive echo stun extension, Shard CD + resonance echo
    // ------------------------------------------------------------------------

    @registerAbility("ot_elder_titan_echo_stomp")
    class ot_elder_titan_echo_stomp extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 475);
        }
        GetCooldown(level: number): number {
            const baseCd = super.GetCooldown(level);
            const caster = this.GetCaster();
            if (Int.hasShard(caster)) {
                return math.max(1.0, baseCd - Oh.getOverhaulVal(this, "et_twin_stomp", "shard_cd_reduction"));
            }
            return baseCd;
        }
        private applyStompStun(
            caster: CDOTA_BaseNPC,
            enemy: CDOTA_BaseNPC,
            dur: number,
            isEchoExt: boolean,
        ): void {
            if (dur <= 0 || enemy.IsNull() || !enemy.IsAlive() || enemy.IsMagicImmune() || enemy.IsDebuffImmune()) return;
            const scaled = Tw.scaleEnemyDebuffDur(caster, enemy, dur);
            if (isEchoExt) {
                const cur = enemy.FindModifierByName("modifier_stunned");
                const rem = cur !== undefined && !cur.IsNull() ? math.max(0, cur.GetRemainingTime()) : 0;
                enemy.AddNewModifier(caster, this, "modifier_stunned", { duration: rem + scaled });
            } else {
                enemy.AddNewModifier(caster, this, "modifier_stunned", { duration: scaled });
            }
        }
        private executeStompWave(
            caster: CDOTA_BaseNPC,
            center: Vector,
            spiritPos: Vector | undefined,
            radius: number,
            stompDmg: number,
            stunOrExt: number,
            pullDist: number,
            overlapMul: number,
            isEcho: boolean,
        ): void {
            if (isEcho) {
                Oh.burstFx({
                    path: "particles/econ/items/elder_titan/elder_titan_2021/elder_titan_2021_earth_splitter_cracks.vpcf",
                    pos: center,
                    owner: caster,
                    cp1Pos: spiritPos ?? center,
                });
            } else {
                Oh.burstFx({
                    path: "particles/econ/items/elder_titan/elder_titan_ti7/elder_titan_echo_stomp_ti7.vpcf",
                    pos: center,
                    owner: caster,
                    radiusCp: 1,
                    radius,
                    extraPosCps: [3],
                });
                Oh.burstFx({
                    path: "particles/econ/items/elder_titan/elder_titan_ti7/elder_titan_echo_stomp_cast_combined_detail_ti7.vpcf",
                    pos: center,
                    owner: caster,
                    extraPosCps: [6],
                });
                if (spiritPos !== undefined) {
                    Oh.burstFx({
                        path: "particles/econ/items/elder_titan/elder_titan_ti7/elder_titan_echo_stomp_cast_spirit_arc_ti7.vpcf",
                        pos: spiritPos,
                        owner: caster,
                        extraPosCps: [6],
                    });
                }
            }
            Tw.getItemEventHub()?.emitCombatSound("Hero_ElderTitan.EchoStomp", caster, 0.12, 3);

            const hitMap: Record<number, true | undefined> = {};
            const halfDmg = stompDmg * 0.5;
            const primaryEnemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, radius, false);
            for (let i = 0; i < primaryEnemies.length; i++) {
                const e = primaryEnemies[i];
                const idx = Oh.entIdxOf(e);
                if (idx >= 0) hitMap[idx] = true;
                Oh.dealOverhaulSpellDamage(caster, e, this, halfDmg, DamageTypes.PHYSICAL);
                if (!e.IsNull() && e.IsAlive() && !e.IsMagicImmune()) {
                    Oh.dealOverhaulSpellDamage(caster, e, this, halfDmg, DamageTypes.MAGICAL);
                }
                if (!e.IsNull() && e.IsAlive() && !e.IsMagicImmune() && !e.IsDebuffImmune()) {
                    this.applyStompStun(caster, e, stunOrExt, isEcho);
                    if (pullDist > 0) {
                        Int.pullEnemyInward(caster, this, e, center, pullDist, 0.25);
                    }
                }
            }

            if (spiritPos !== undefined) {
                const spEnemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), spiritPos, radius, true);
                for (let i = 0; i < spEnemies.length; i++) {
                    const e = spEnemies[i];
                    const idx = Oh.entIdxOf(e);
                    const alreadyHit = idx >= 0 && hitMap[idx] === true;
                    Oh.dealOverhaulSpellDamage(
                        caster,
                        e,
                        this,
                        alreadyHit ? stompDmg * overlapMul : stompDmg,
                        DamageTypes.MAGICAL,
                    );
                    if (!alreadyHit && !e.IsNull() && e.IsAlive() && !e.IsMagicImmune() && !e.IsDebuffImmune()) {
                        this.applyStompStun(caster, e, stunOrExt, isEcho);
                        if (pullDist > 0) {
                            Int.pullEnemyInward(caster, this, e, spiritPos, pullDist, 0.25);
                        }
                    }
                }
            }
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const hasShard = Int.hasShard(anchor);

            const radius = Int.sv(this, "radius", 475);
            const stompDmg = Oh.special(this, "stomp_damage");
            const stunDur = Int.sv(this, "stun_duration", 1.2);
            const pullDist = Int.sv(this, "pull_distance", 165);
            const echoDelay = Int.sv(this, "delay", 0.45);
            const echoDmgPct = Int.sv(this, "echo_pct", 55);
            const echoStunExt = Int.sv(this, "stun_dur", 0.4);
            const overlapMul = Int.sv(this, "bonus_dmg_pct", 45) * 0.01;
            const shardEchoBonus = hasShard ? 1 + Int.sv(this, "shard_bonus_damage_pct", 35) * 0.01 : 1.0;
            const shardPull = hasShard ? Int.sv(this, "shard_distance", 160) : 0;

            const center = Int.resolveNoTargetCenter(caster, anchor, origin, radius, false);
            const anchorIdx = Oh.entIdxOf(anchor);
            const spEnt = anchorIdx >= 0 ? BF1.activeEtSpiritsByAnchor[anchorIdx] : undefined;
            const spiritPos = spEnt !== undefined && !spEnt.IsNull() ? spEnt.GetAbsOrigin() : undefined;

            this.executeStompWave(caster, center, spiritPos, radius, stompDmg, stunDur, pullDist, overlapMul, false);

            const echoDmg = stompDmg * (echoDmgPct * 0.01) * shardEchoBonus;
            Oh.scheduleOverhaulTimer(echoDelay, () => {
                if (caster.IsNull() || this.IsNull() || !Int.isCombatActive(caster)) return undefined;
                const liveCenter = Int.isProjectedCast(caster) ? center : anchor.GetAbsOrigin();
                const liveSp = anchorIdx >= 0 ? BF1.activeEtSpiritsByAnchor[anchorIdx] : undefined;
                const liveSpPos = liveSp !== undefined && !liveSp.IsNull() ? liveSp.GetAbsOrigin() : undefined;
                this.executeStompWave(
                    caster,
                    liveCenter,
                    liveSpPos,
                    radius,
                    echoDmg,
                    echoStunExt,
                    shardPull,
                    overlapMul,
                    true,
                );
                return undefined;
            });
        }
    }
}

// ============================================================================
// GROUP 2a: Dazzle (`ot_dazzle_nothl_projection` Redesign Nothl Ascendance + Shard)
// ============================================================================

function registerBatchF1Group2a(): void {
    // ------------------------------------------------------------------------
    // 5. DAZZLE — `ot_dazzle_nothl_projection` (`dazzle_nothl_twin`)
    //    Stage-2 Redesign: Lv6/12/18 O(1) Nothl Ascendance (zero frozen body, zero summon bot)
    // ------------------------------------------------------------------------

    @registerAbility("ot_dazzle_nothl_projection")
    class ot_dazzle_nothl_projection extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 380);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const pos = GetGroundPosition(Int.resolvePos(target, cursor, origin), caster);
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const hasShard = Int.hasShard(anchor);

            const radius = Int.sv(this, "radius", 380);
            const baseDur = Int.sv(this, "soul_duration", 8.0);
            const dur = baseDur + (hasShard ? Int.sv(this, "buff_duration", 2.0) : 0);
            const impactDmg = Oh.special(this, "impact_damage");
            const waveDmg = Oh.special(this, "wave_damage");
            const armorShred = Int.sv(this, "armor_shred", 3);
            const healRatio = Int.sv(this, "body_heal_ratio", 0.3);
            const cdrPct = Int.sv(this, "bonus_cdr_pct", 20);
            const cdShave = Int.sv(this, "cd_shave_sec", 0.75);
            const echoIcd = Int.sv(this, "icd", 0.6);
            const hexDur = Int.sv(this, "hex_dur", 1.25);
            const shardRange = hasShard ? Int.sv(this, "bonus_range", 250) : 0;

            if (hasShard) {
                anchor.Purge(false, true, false, false, false);
            }

            Tw.getItemEventHub()?.emitCombatSound("Hero_Dazzle.NothlProjection.Soul", anchor, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/events/fall_2022/phase_boots/phase_boots_fall_2022_body_magic.vpcf",
                pos,
                owner: caster,
            });
            Oh.burstFx({
                path: "particles/econ/items/dazzle/dazzle_ti6/dazzle_ti6_shallow_grave_glyph.vpcf",
                pos: anchor.GetAbsOrigin(),
                owner: caster,
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, radius, false);
            let totalDealt = 0;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                totalDealt += Oh.dealOverhaulSpellDamage(caster, e, this, impactDmg, DamageTypes.PHYSICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    e.AddNewModifier(caster, this, "modifier_ot_oh_dazzle_nothl_armor", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, 5.0),
                        sh: armorShred,
                    });
                }
            }
            if (totalDealt > 0) {
                Int.healUnit(anchor, this, totalDealt * healRatio);
            }

            anchor.AddNewModifier(caster, this, "modifier_ot_oh_dazzle_nothl_ascendance", {
                duration: dur,
                r: radius,
                wd: waveDmg,
                sh: armorShred,
                hr: healRatio,
                cdr: cdrPct,
                shave: cdShave,
                icd: echoIcd,
                hex: hexDur,
                cr: shardRange,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_dazzle_nothl_ascendance")
    class modifier_ot_oh_dazzle_nothl_ascendance extends UnitAmountModifier {
        private readonly echoCredit = new HealCredit(this);
        private rad = 380;
        private waveDmg = 115;
        private armorShred = 3;
        private healRatio = 0.3;
        private cdShave = 0.75;
        private echoIcd = 0.6;
        private hexDur = 1.25;
        private nextEchoAt = 0;
        private hexedEnts: Record<number, true | undefined> = {};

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
            return "dazzle_nothl_projection";
        }
        private readParams(params?: {
            r?: number;
            wd?: number;
            sh?: number;
            hr?: number;
            cdr?: number;
            shave?: number;
            icd?: number;
            hex?: number;
            cr?: number;
        }): void {
            const ab = this.GetAbility();
            this.rad = params?.r ?? Int.val(ab, "dazzle_nothl_twin", "radius", 380);
            this.waveDmg = params?.wd ?? Oh.getOverhaulVal(ab, "dazzle_nothl_twin", "wave_damage");
            this.armorShred = params?.sh ?? Int.val(ab, "dazzle_nothl_twin", "armor_shred", 3);
            this.healRatio = params?.hr ?? Int.val(ab, "dazzle_nothl_twin", "body_heal_ratio", 0.3);
            this.cdShave = params?.shave ?? Int.val(ab, "dazzle_nothl_twin", "cd_shave_sec", 0.75);
            this.echoIcd = math.max(0.25, params?.icd ?? Int.val(ab, "dazzle_nothl_twin", "icd", 0.6));
            this.hexDur = params?.hex ?? Int.val(ab, "dazzle_nothl_twin", "hex_dur", 1.25);
            const cdr = params?.cdr ?? Int.val(ab, "dazzle_nothl_twin", "bonus_cdr_pct", 20);
            const cr = params?.cr ?? 0;
            this.setAmount(cdr, cr);
        }
        OnCreated(params?: {
            r?: number;
            wd?: number;
            sh?: number;
            hr?: number;
            cdr?: number;
            shave?: number;
            icd?: number;
            hex?: number;
            cr?: number;
        }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.readParams(params);
            this.nextEchoAt = 0;
            this.hexedEnts = {};
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/dazzle/dazzle_ti6/dazzle_ti6_shallow_grave_halo.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(fx, 7, Vector(1, 0, 0));
                ParticleManager.SetParticleControlEnt(fx, 8, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                this.AddParticle(fx, false, false, -1, false, false);
                Tw.getItemEventHub()?.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onSpellCast, true);
            }
        }
        OnRefresh(params?: {
            r?: number;
            wd?: number;
            sh?: number;
            hr?: number;
            cdr?: number;
            shave?: number;
            icd?: number;
            hex?: number;
            cr?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            this.readParams(params);
            this.hexedEnts = {};
        }
        private onSpellCast(params: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
            if (params.ability.IsItem() || params.ability === this.GetAbility()) return;
            const p = this.GetParent();
            const caster = this.GetCaster() ?? p;
            if (p === undefined || p.IsNull() || !p.IsAlive() || caster.IsNull() || !Int.isCombatActive(caster)) return;

            const now = GameRules.GetGameTime();
            if (now < this.nextEchoAt) return;
            this.nextEchoAt = now + this.echoIcd;

            const ab = this.GetAbility();
            const castTgt = params.target;
            let echoPos = p.GetAbsOrigin();
            if (castTgt !== undefined && !castTgt.IsNull() && castTgt.IsAlive() && castTgt.GetTeamNumber() !== p.GetTeamNumber()) {
                echoPos = castTgt.GetAbsOrigin();
            } else {
                const near = Oh.queryOverhaulEnemies(p.GetTeamNumber(), echoPos, 850, false);
                const closest = Oh.pickClosestEnemy(near, echoPos.x, echoPos.y);
                if (closest !== undefined) echoPos = closest.GetAbsOrigin();
            }

            Tw.getItemEventHub()?.emitCombatSound("Hero_Dazzle.Shadow_Wave", p, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/dazzle/dazzle_ti6_gold/dazzle_ti6_shallow_grave_gold_glyph.vpcf",
                pos: echoPos,
                owner: caster,
            });

            Int.shaveBasicCooldowns(p, params.ability, this.cdShave, 0);

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), echoPos, this.rad, false);
            let totalDealt = 0;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                const ePos = e.GetAbsOrigin();
                if (Tw.allowImpactFx(i)) {
                    Oh.burstFx({
                        path: "particles/econ/items/dazzle/dazzle_darkclaw/dazzle_darkclaw_poison_touch_cast.vpcf",
                        pos: ePos,
                        owner: caster,
                    });
                }
                totalDealt += Oh.dealOverhaulSpellDamage(caster, e, ab, this.waveDmg, DamageTypes.PHYSICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    e.AddNewModifier(caster, ab, "modifier_ot_oh_dazzle_nothl_armor", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, 4.5),
                        sh: this.armorShred,
                    });
                    const idx = Oh.entIdxOf(e);
                    if (idx >= 0 && this.hexedEnts[idx] !== true) {
                        this.hexedEnts[idx] = true;
                        if (!e.IsMagicImmune() && !e.IsDebuffImmune() && !Oh.isBossUnit(e)) {
                            e.AddNewModifier(caster, ab, "modifier_ot_oh_dazzle_nothl_hex", {
                                duration: Tw.scaleEnemyDebuffDur(caster, e, this.hexDur),
                            });
                        } else if (!e.IsMagicImmune() && !e.IsDebuffImmune()) {
                            Oh.applyGenericMsSlow(e, caster, ab, 40, this.hexDur);
                        }
                    }
                }
            }
            const healAmt = math.max(this.waveDmg * 0.4, totalDealt * this.healRatio);
            Int.healUnit(p, ab, healAmt, this.echoCredit);
        }
        OnDestroy(): void {
            super.OnDestroy();
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BF1.dazzleAscFuncs ??= [
                ModifierFunction.COOLDOWN_PERCENTAGE,
                ModifierFunction.CAST_RANGE_BONUS_STACKING,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierPercentageCooldown(): number {
            return this.amount;
        }
        GetModifierCastRangeBonusStacking(): number {
            return this.maximumAmount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_dazzle_nothl_armor")
    class modifier_ot_oh_dazzle_nothl_armor extends UnitAmountModifier {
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
            return "dazzle_nothl_projection";
        }
        private readVals(params?: { sh?: number }): void {
            if (!Tw.IS_SRV) return;
            const sh = params?.sh ?? Int.val(this.GetAbility(), "dazzle_nothl_twin", "armor_shred", 3);
            this.setAmount(sh);
        }
        OnCreated(params?: { sh?: number }): void {
            super.OnCreated();
            this.readVals(params);
        }
        OnRefresh(params?: { sh?: number }): void {
            this.readVals(params);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BF1.dazzleArmorFuncs ??= [
                ModifierFunction.PHYSICAL_ARMOR_BONUS,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierPhysicalArmorBonus(): number {
            return -this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_dazzle_nothl_hex")
    class modifier_ot_oh_dazzle_nothl_hex extends BaseModifier {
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
            return "dazzle_poison_touch";
        }
        GetEffectName(): string {
            return Oh.spellParticle("particles/econ/items/dazzle/dazzle_pipe_dezun/dazzle_pipe_dezun_beam_rope.vpcf");
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (BF1.dazzleHexStates ??= {
                [ModifierState.HEXED]: true,
                [ModifierState.SILENCED]: true,
                [ModifierState.DISARMED]: true,
            });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BF1.dazzleHexFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -40;
        }
        OnTooltip(): number {
            return 40;
        }
    }
}

// ============================================================================
// GROUP 2b: Phantom Lancer (`×2` — Juxtapose Keep+Fix + Shard, Phantom Edge Redesign + Scepter)
// ============================================================================

function registerBatchF1Group2b(): void {
    // ------------------------------------------------------------------------
    // 6a. PHANTOM LANCER — `ot_phantom_lancer_juxtapose` (`pl_spirit_lancers`)
    //     Keep+Fix: FIFO Lancer Cap, Repeat-Lance DR, 0 Hz O(1) AI, OMG Ranged, Shard Mirage Decoy
    // ------------------------------------------------------------------------

    @registerAbility("ot_phantom_lancer_juxtapose")
    class ot_phantom_lancer_juxtapose extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_oh_pl_juxtapose_passive";
        }
        GetAOERadius(): number {
            return Int.sv(this, "radius", 700);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const hasShard = Int.hasShard(anchor);

            const radius = Int.sv(this, "radius", 700);
            const count = math.max(1, math.floor(Int.sv(this, "lancer_count", 5)));
            const lancerDur = Int.sv(this, "lancer_duration", 8.0);
            const lanceDmg = Oh.special(this, "lance_damage");
            const outPct = Int.sv(this, "outgoing_pct", 30);
            const slowPct = Int.sv(this, "slow_pct", 30);
            const slowDur = Int.sv(this, "slow_duration", 3.0);
            const bounceRad = Int.sv(this, "bounce_radius", 550);
            const maxCap =
                math.max(1, math.floor(Int.sv(this, "clone_cap", 8))) +
                (hasShard ? math.floor(Int.sv(this, "shard_count", 2)) : 0);

            const center = Int.resolveNoTargetCenter(caster, anchor, origin, radius, true);
            Tw.getItemEventHub()?.emitCombatSound("Hero_PhantomLancer.Doppelganger.Appear", anchor, 0.15, 2);

            const ringFx = Oh.createSpellParticle(
                "particles/econ/items/phantom_lancer/phantom_lancer_fall20_immortal/phantom_lancer_fall20_immortal_doppelganger_aoe.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(caster),
            );
            ParticleManager.SetParticleControl(ringFx, 0, center);
            ParticleManager.SetParticleControl(ringFx, 1, Vector(radius, 0, 0));
            ParticleManager.SetParticleControl(ringFx, 3, center);
            ParticleManager.SetParticleControl(ringFx, 4, center);
            Tw.destroyTimedParticle(ringFx, 0.8);

            Oh.burstFx({
                path: "particles/econ/items/phantom_lancer/phantom_lancer_immortal_ti6/phantom_lancer_immortal_ti6_spiritlance_cast_flare.vpcf",
                pos: center,
                owner: caster,
                extraPosCps: [1],
            });

            // Aghanim's Shard: Mirage Decoy taunt + projectile disjoint + phased glide (zero AI-breaking invis)
            if (hasShard) {
                ProjectileManager.ProjectileDodge(anchor);
                const glideDur = Int.sv(this, "buff_duration", 2.0);
                const tauntDur = Int.sv(this, "debuff_dur", 1.5);
                anchor.AddNewModifier(caster, this, "modifier_ot_oh_pl_shard_glide", { duration: glideDur });
                const decoy = spawnCappedPlLancer(caster, this, anchor.GetAbsOrigin(), lancerDur, outPct, maxCap);
                if (decoy !== undefined && !decoy.IsNull()) {
                    const decoyMod = decoy.FindModifierByName("modifier_ot_oh_pl_lancer_ai") as
                        | (CDOTA_Buff & { trackTaunted?: (u: CDOTA_BaseNPC) => void })
                        | undefined;
                    const nearTaunt = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), anchor.GetAbsOrigin(), 360, true);
                    const dIdx = Oh.entIdxOf(decoy);
                    for (let i = 0; i < nearTaunt.length; i++) {
                        const te = nearTaunt[i];
                        if (te.IsMagicImmune() || te.IsDebuffImmune()) continue;
                        te.AddNewModifier(caster, this, "modifier_ot_oh_pl_decoy_taunt", {
                            duration: Tw.scaleEnemyDebuffDur(caster, te, tauntDur),
                            decoy: dIdx,
                        });
                        if (decoyMod !== undefined && !decoyMod.IsNull() && decoyMod.trackTaunted !== undefined) {
                            decoyMod.trackTaunted(te);
                        }
                    }
                }
            }

            BF1.plVolleySeq += 1;
            const castId = BF1.plVolleySeq;
            BF1.plVolleyHits[castId] = {};
            const oldCast = castId - 16;
            if (oldCast > 0) BF1.plVolleyHits[oldCast] = undefined;

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, radius, true);
            const picks = Int.pickPriorityEnemies(enemies, center.x, center.y, math.max(count, 4));
            if (picks.length > 0) {
                Tw.getItemEventHub()?.emitCombatSound("Hero_PhantomLancer.SpiritLance.Throw", anchor, 0.15, 2);
            }

            for (let i = 0; i < count; i++) {
                const ang = (2.0 * math.pi * i) / count;
                const sp = GetGroundPosition(
                    Vector(center.x + math.cos(ang) * 125, center.y + math.sin(ang) * 125, center.z),
                    caster,
                );
                const lancer = spawnCappedPlLancer(caster, this, sp, lancerDur, outPct, maxCap);
                if (picks.length > 0) {
                    const tgt = picks[i % picks.length];
                    ProjectileManager.CreateTrackingProjectile({
                        Target: tgt,
                        Source: lancer ?? anchor,
                        Ability: this,
                        EffectName: Oh.spellParticle(
                            "particles/econ/items/phantom_lancer/phantom_lancer_immortal_ti6/phantom_lancer_immortal_ti6_spiritlance.vpcf",
                        ),
                        iMoveSpeed: 1150,
                        bDodgeable: false,
                        bProvidesVision: false,
                        vSourceLoc: Vector(sp.x, sp.y, sp.z + 64),
                        ExtraData: {
                            dmg: lanceDmg,
                            slow: slowPct,
                            sdur: slowDur,
                            brad: bounceRad,
                            rem: 1,
                            prev: -1,
                            cid: castId,
                        },
                    });
                }
            }
        }
        OnProjectileHit_ExtraData(
            target: CDOTA_BaseNPC | undefined,
            location: Vector,
            extraData: {
                dmg?: number;
                slow?: number;
                sdur?: number;
                brad?: number;
                rem?: number;
                prev?: number;
                cid?: number;
            },
        ): boolean {
            if (!Tw.IS_SRV || target === undefined || target.IsNull() || !target.IsAlive()) return true;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || !Int.isCombatActive(caster)) return true;
            if (target.IsMagicImmune()) return true;

            const baseDmg = extraData?.dmg ?? Oh.special(this, "lance_damage");
            const slowPct = extraData?.slow ?? Int.sv(this, "slow_pct", 30);
            const slowDur = extraData?.sdur ?? Int.sv(this, "slow_duration", 3.0);
            const bounceRad = extraData?.brad ?? Int.sv(this, "bounce_radius", 550);
            const rem = extraData?.rem ?? 0;
            const prevIdx = extraData?.prev ?? -1;
            const cid = extraData?.cid ?? 0;

            let effDmg = baseDmg;
            const curIdx = Oh.entIdxOf(target);
            if (cid > 0 && curIdx >= 0) {
                const hitRec = (BF1.plVolleyHits[cid] ??= {});
                const prevHits = hitRec[curIdx] ?? 0;
                hitRec[curIdx] = prevHits + 1;
                if (prevHits > 0) {
                    const repMult = Int.sv(this, "bounce_dmg_pct", 35) * 0.01;
                    effDmg = baseDmg * repMult;
                }
            }

            Oh.burstFx({
                path: "particles/econ/items/phantom_lancer/phantom_lancer_immortal_ti6/phantom_lancer_immortal_ti6_spiritlance_purple_cast_flare.vpcf",
                pos: location,
                owner: caster,
                extraPosCps: [1],
            });
            Tw.getItemEventHub()?.emitCombatSound("Hero_PhantomLancer.SpiritLance.Impact", target, 0.08, 4);
            Oh.dealOverhaulSpellDamage(caster, target, this, effDmg, DamageTypes.MAGICAL);
            if (!target.IsNull() && target.IsAlive()) {
                Oh.applyGenericMsSlow(target, caster, this, slowPct, slowDur);
            }
            if (rem > 0) {
                const near = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), location, bounceRad, true);
                let nextTgt: CDOTA_BaseNPC | undefined;
                let bestDsq = 1e18;
                for (let i = 0; i < near.length; i++) {
                    const e = near[i];
                    const idx = Oh.entIdxOf(e);
                    if (idx === curIdx || idx === prevIdx) continue;
                    const ep = e.GetAbsOrigin();
                    const bx = ep.x - location.x;
                    const by = ep.y - location.y;
                    const dsq = bx * bx + by * by;
                    if (dsq < bestDsq) {
                        bestDsq = dsq;
                        nextTgt = e;
                    }
                }
                if (nextTgt !== undefined) {
                    ProjectileManager.CreateTrackingProjectile({
                        Target: nextTgt,
                        Source: caster,
                        Ability: this,
                        EffectName: Oh.spellParticle(
                            "particles/econ/items/phantom_lancer/phantom_lancer_immortal_ti6/phantom_lancer_immortal_ti6_spiritlance.vpcf",
                        ),
                        iMoveSpeed: 1150,
                        bDodgeable: false,
                        bProvidesVision: false,
                        vSourceLoc: Vector(location.x, location.y, location.z + 64),
                        ExtraData: {
                            dmg: baseDmg,
                            slow: slowPct,
                            sdur: slowDur,
                            brad: bounceRad,
                            rem: rem - 1,
                            prev: curIdx,
                            cid,
                        },
                    });
                }
            }
            return true;
        }
    }

    function spawnCappedPlLancer(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        pos: Vector,
        dur: number,
        outPct: number,
        maxCap: number,
    ): CDOTA_BaseNPC | undefined {
        if (!Tw.IS_SRV || caster.IsNull()) return undefined;
        const anchor = Oh.resolveTangibleAllyAnchor(caster);
        const ownerIdx = Oh.entIdxOf(anchor);
        const cap = math.max(1, math.floor(maxCap));
        if (ownerIdx >= 0) {
            const raw = (BF1.plLancersByOwner[ownerIdx] ??= []);
            let w = 0;
            for (let i = 0; i < raw.length; i++) {
                const u = raw[i];
                if (u !== undefined && !u.IsNull() && u.IsAlive()) {
                    raw[w] = u;
                    w += 1;
                }
            }
            raw.length = w;
            while (raw.length >= cap) {
                const oldest = raw.shift();
                if (oldest !== undefined && !oldest.IsNull()) {
                    Oh.safeRemoveOverhaulUnit(oldest);
                }
            }
        }

        const anchorHp = math.max(Oh.hook.lancerOwnerMinHealth, anchor.GetMaxHealth());
        const anchorAtk = Int.computeAnchorAtk(caster, anchor);
        const armor = math.max(3, anchor.GetPhysicalArmorValue(false) * 0.55);
        const lancerHp = math.max(Oh.hook.lancerMinHealth, anchorHp * 0.42);
        const lancerAtk = math.max(Oh.hook.lancerMinAttack, anchorAtk * (outPct * 0.01));
        const sp = GetGroundPosition(pos, caster);
        const actor = Oh.unwrapProxyOnly(caster);
        const baseUnit = actor.IsRangedAttacker()
            ? "npc_dota_creep_goodguys_ranged"
            : "npc_dota_creep_goodguys_melee";

        const lancer = Oh.spawnRoundBoundSummon(
            caster,
            baseUnit,
            sp,
            dur,
            lancerHp,
            lancerAtk * 0.9,
            lancerAtk * 1.1,
            armor,
            true,
        );
        if (lancer !== undefined && !lancer.IsNull()) {
            Oh.inheritOverhaulEnemyFlag(lancer, caster);
            Int.stripNativeAbilities(lancer);
            Int.dressCloneAsHero(lancer, caster, "models/heroes/phantom_lancer/phantom_lancer.vmdl");
            lancer.SetRenderColor(145, 225, 255);
            lancer.SetBaseMoveSpeed(390);
            lancer.SetBaseAttackTime(1.4);
            lancer.AddNewModifier(caster, ab, "modifier_ot_oh_pl_lancer_ai", { duration: dur });
            if (ownerIdx >= 0) {
                (BF1.plLancersByOwner[ownerIdx] ??= []).push(lancer);
            }
            Oh.burstFx({
                path: "particles/econ/items/phantom_lancer/phantom_lancer_fall20_immortal/phantom_lancer_fall20_immortal_spawn_rope_fast.vpcf",
                pos: sp,
                owner: caster,
                cp1Hitloc: anchor,
                extraPosCps: [2, 5],
            });
        }
        return lancer;
    }

    BF1.spawnPlSpiritLancer = spawnCappedPlLancer;

    @registerModifier(MOD_FILE, "modifier_ot_oh_pl_lancer_ai")
    class modifier_ot_oh_pl_lancer_ai extends BaseModifier {
        private anchorEnt: CDOTA_BaseNPC | undefined;
        private tauntedUnits: CDOTA_BaseNPC[] | undefined;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        public trackTaunted(u: CDOTA_BaseNPC): void {
            if (!Tw.IS_SRV || u.IsNull()) return;
            (this.tauntedUnits ??= []).push(u);
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            const u = this.GetParent();
            const caster = this.GetCaster();
            if (u === undefined || u.IsNull() || caster === undefined || caster.IsNull()) {
                this.Destroy();
                return;
            }
            this.anchorEnt = Oh.resolveTangibleAllyAnchor(caster);
            Tw.getItemEventHub()?.subscribeAnyDeath(u, this, this.onAnyDeath);
            Int.acquireSummonTarget(u, caster);
        }
        private onAnyDeath(deadUnit: CDOTA_BaseNPC): void {
            if (!Tw.IS_SRV) return;
            const u = this.GetParent();
            if (u === undefined || u.IsNull() || !u.IsAlive()) return;
            if (deadUnit === this.anchorEnt) {
                Oh.safeRemoveOverhaulUnit(u);
                if (!this.IsNull()) this.Destroy();
                return;
            }
            if (u.GetAttackTarget() === deadUnit || u.GetAttackTarget() === undefined) {
                Int.acquireSummonTarget(u, this.GetCaster());
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const me = this.GetParent();
            Tw.getItemEventHub()?.unsubscribeMod(me, this);
            if (this.tauntedUnits !== undefined) {
                for (let i = 0; i < this.tauntedUnits.length; i++) {
                    const tu = this.tauntedUnits[i];
                    if (tu !== undefined && !tu.IsNull()) {
                        const tm = tu.FindModifierByName("modifier_ot_oh_pl_decoy_taunt") as
                            | (CDOTA_Buff & { clearIfDecoy?: (d: CDOTA_BaseNPC | undefined) => void })
                            | undefined;
                        if (tm !== undefined && !tm.IsNull() && tm.clearIfDecoy !== undefined) {
                            tm.clearIfDecoy(me);
                        }
                    }
                }
                this.tauntedUnits = undefined;
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_pl_juxtapose_passive")
    class modifier_ot_oh_pl_juxtapose_passive extends BaseModifier {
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
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
            }
        }
        private onAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (
                p === undefined ||
                p.IsNull() ||
                ab === undefined ||
                ab.IsNull() ||
                ab.GetLevel() <= 0 ||
                p.IsIllusion() ||
                p.PassivesDisabled() ||
                params.target.GetTeamNumber() === p.GetTeamNumber() ||
                params.target.IsBuilding() ||
                !Oh.isActiveCombatOrFreePractice(p)
            ) {
                return;
            }
            const pIdx = Oh.entIdxOf(p);

            // O(1) owner focus sync for active Spirit Lancers (replaces 0.35s per-lancer polling)
            if (pIdx >= 0) {
                const activeList = BF1.plLancersByOwner[pIdx];
                if (activeList !== undefined && params.target.IsAlive()) {
                    for (let i = 0; i < activeList.length; i++) {
                        const l = activeList[i];
                        if (l !== undefined && !l.IsNull() && l.IsAlive() && l.GetAttackTarget() === undefined) {
                            Int.orderSummonAttack(l, params.target);
                        }
                    }
                }
            }

            const now = GameRules.GetGameTime();
            if (pIdx >= 0 && now - (BF1.plProcLastAt[pIdx] ?? -99) < 0.45) return;

            const chance = Int.sv(ab, "proc_chance_pct", 24);
            if (RandomFloat(0, 100) > chance) return;
            if (pIdx >= 0) BF1.plProcLastAt[pIdx] = now;

            const dur = Int.sv(ab, "lancer_duration", 8.0);
            const outPct = Int.sv(ab, "outgoing_pct", 30);
            const maxCap =
                math.max(1, math.floor(Int.sv(ab, "clone_cap", 8))) +
                (Int.hasShard(p) ? math.floor(Int.sv(ab, "shard_count", 2)) : 0);
            const tp = params.target.GetAbsOrigin();
            const ang = RandomFloat(0, 2.0 * math.pi);
            const sp = Vector(tp.x + math.cos(ang) * 90, tp.y + math.sin(ang) * 90, tp.z);
            spawnCappedPlLancer(p, ab, sp, dur, outPct, maxCap);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_pl_shard_glide")
    class modifier_ot_oh_pl_shard_glide extends BaseModifier {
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
            return "phantom_lancer_juxtapose";
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (BF1.plGlideStates ??= {
                [ModifierState.NO_UNIT_COLLISION]: true,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_pl_decoy_taunt")
    class modifier_ot_oh_pl_decoy_taunt extends BaseModifier {
        private decoyEnt: CDOTA_BaseNPC | undefined;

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
            return "phantom_lancer_juxtapose";
        }
        private bindDecoy(params?: { decoy?: number }): void {
            if (!Tw.IS_SRV) return;
            if (this.decoyEnt !== undefined && !this.decoyEnt.IsNull()) {
                Tw.getItemEventHub()?.unsubscribeMod(this.decoyEnt, this);
            }
            this.decoyEnt = undefined;
            const p = this.GetParent();
            const dIdx = params?.decoy ?? -1;
            const decoy = dIdx >= 0 ? (EntIndexToHScript(dIdx as EntityIndex) as CDOTA_BaseNPC | undefined) : undefined;
            if (p === undefined || p.IsNull() || decoy === undefined || decoy.IsNull() || !decoy.IsAlive()) {
                if (!this.IsNull()) this.Destroy();
                return;
            }
            this.decoyEnt = decoy;
            p.SetForceAttackTarget(decoy);
            Tw.getItemEventHub()?.subscribeTarget(decoy, "ON_DEATH", this, this.onDecoyDeath, true);
        }
        public clearIfDecoy(d: CDOTA_BaseNPC | undefined): void {
            if (!Tw.IS_SRV || d === undefined || this.decoyEnt !== d) return;
            if (!this.IsNull()) this.Destroy();
        }
        OnCreated(params?: { decoy?: number }): void {
            this.bindDecoy(params);
        }
        OnRefresh(params?: { decoy?: number }): void {
            this.bindDecoy(params);
        }
        private onDecoyDeath(): void {
            if (!Tw.IS_SRV || this.IsNull()) return;
            this.Destroy();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Oh.clearForceAttackTargetIfUntaunted(this.GetParent(), "modifier_ot_oh_pl_decoy_taunt");
            if (this.decoyEnt !== undefined && !this.decoyEnt.IsNull()) {
                Tw.getItemEventHub()?.unsubscribeMod(this.decoyEnt, this);
            }
        }
    }

    // ------------------------------------------------------------------------
    // 6b. PHANTOM LANCER — `ot_phantom_lancer_phantom_edge` (`pl_phantom_rush_dash`)
    //     Stage-2 Redesign: 0 Hz O(1) Phantom Phalanx Charge + Synchronized Convergence + Scepter
    // ------------------------------------------------------------------------

    @registerAbility("ot_phantom_lancer_phantom_edge")
    class ot_phantom_lancer_phantom_edge extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 260);
        }
        GetCastRange(location: Vector, target: CDOTA_BaseNPC | undefined): number {
            const baseR = super.GetCastRange(location, target);
            const c = this.GetCaster();
            if (c !== undefined && !c.IsNull() && c.HasScepter()) {
                return baseR + Oh.getOverhaulVal(this, "pl_phantom_rush_dash", "bonus_range");
            }
            return baseR;
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const dest = GetGroundPosition(Int.resolvePos(target, cursor, origin), caster);
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const hasScepter = anchor.HasScepter();

            const radius = Int.sv(this, "radius", 260);
            const corridorW = Int.sv(this, "width", 220);
            const dashDmg = Oh.special(this, "dash_damage");
            const lancerCount = math.max(1, math.floor(Int.sv(this, "lancer_count", 1)));
            const lancerDur = Int.sv(this, "lancer_duration", 6.5);
            const lancerOutPct = Int.sv(this, "outgoing_pct", 35);
            const markDur = Int.sv(this, "mark_duration", 3.0);
            const markBonusPct = Int.sv(this, "bonus_dmg_pct", 12);
            const convergeRad = Int.sv(this, "search_radius", 900);
            const convergeDmgPct = Int.sv(this, "attack_damage_pct", 75);
            const scepCritPct = hasScepter ? Int.sv(this, "crit_damage", 150) : 100;
            const scepStride = Int.sv(this, "distance_per_clone", 250);

            const juxAb = anchor.FindAbilityByName("ot_phantom_lancer_juxtapose");
            const maxCap =
                (juxAb !== undefined && !juxAb.IsNull() && juxAb.GetLevel() > 0
                    ? math.max(1, math.floor(Oh.getOverhaulVal(juxAb, "pl_spirit_lancers", "clone_cap")))
                    : 8) + (Int.hasShard(anchor) ? 2 : 0);

            const landPos = Int.isProjectedCast(caster) ? dest : Int.safeDisplaceHero(caster, dest, origin);
            const pathDx = landPos.x - origin.x;
            const pathDy = landPos.y - origin.y;
            const pathDist = math.sqrt(pathDx * pathDx + pathDy * pathDy);
            if (pathDist > 16) {
                anchor.SetForwardVector(Vector(pathDx / pathDist, pathDy / pathDist, 0));
            }

            Tw.getItemEventHub()?.emitCombatSound("Hero_PhantomLancer.PhantomEdge", anchor, 0.15, 2);

            if (hasScepter) {
                const trail = Oh.createSpellParticle(
                    "particles/econ/items/phantom_lancer/ti7_immortal_shoulder/pl_ti7_crimson_edge_boost_rope.vpcf",
                    ParticleAttachment.WORLDORIGIN,
                    Int.fxOwner(caster),
                );
                ParticleManager.SetParticleControl(trail, 0, origin);
                ParticleManager.SetParticleControl(trail, 1, landPos);
                ParticleManager.SetParticleControl(trail, 2, origin);
                ParticleManager.SetParticleControl(trail, 5, landPos);
                Tw.destroyTimedParticle(trail, 0.6);
            } else {
                const trail = Oh.createSpellParticle(
                    "particles/econ/items/phantom_lancer/ti7_immortal_shoulder/pl_ti7_edge_boost_rope.vpcf",
                    ParticleAttachment.WORLDORIGIN,
                    Int.fxOwner(caster),
                );
                ParticleManager.SetParticleControl(trail, 0, origin);
                ParticleManager.SetParticleControl(trail, 1, landPos);
                ParticleManager.SetParticleControl(trail, 2, origin);
                ParticleManager.SetParticleControl(trail, 5, landPos);
                Tw.destroyTimedParticle(trail, 0.55);
            }

            Oh.burstFx({
                path: "particles/econ/items/phantom_lancer/phantom_lancer_fall20_immortal/phantom_lancer_fall20_immortal_illusion_destroy.vpcf",
                pos: landPos,
                cp1Pos: landPos,
                owner: caster,
                maxDurSec: 0.5,
            });

            const mid = Vector((origin.x + landPos.x) * 0.5, (origin.y + landPos.y) * 0.5, landPos.z);
            const halfLen = pathDist * 0.5;
            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), mid, halfLen + radius + 60, false);
            const pathWSq = (corridorW * 0.5) * (corridorW * 0.5);
            const radSq = radius * radius;
            const hitDmg = dashDmg * (scepCritPct * 0.01);
            let primaryTarget: CDOTA_BaseNPC | undefined;
            let bestLandDsq = 1e18;

            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                const ep = e.GetAbsOrigin();
                const onPath = Int.distSqPointToSeg(ep.x, ep.y, origin.x, origin.y, landPos.x, landPos.y) <= pathWSq;
                const dLx = ep.x - landPos.x;
                const dLy = ep.y - landPos.y;
                const dLandSq = dLx * dLx + dLy * dLy;
                if (!onPath && dLandSq > radSq) continue;
                if (dLandSq < bestLandDsq) {
                    bestLandDsq = dLandSq;
                    primaryTarget = e;
                }
                Oh.dealOverhaulSpellDamage(caster, e, this, hitDmg, DamageTypes.PHYSICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    e.AddNewModifier(caster, this, "modifier_ot_oh_pl_phantom_mark", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, markDur),
                        pct: markBonusPct,
                    });
                }
            }

            // Scepter True Strike + 1.5x crit charge attack on primary target
            if (hasScepter && primaryTarget !== undefined && !primaryTarget.IsNull() && primaryTarget.IsAlive()) {
                const tsMod = anchor.AddNewModifier(caster, this, "modifier_ot_oh_pl_scepter_truestrike", {
                    duration: 0.1,
                });
                Oh.fireGuardedAttack(anchor, primaryTarget, PROC_BIT_PL_PHALANX, true, scepCritPct, false);
                if (tsMod !== undefined && !tsMod.IsNull()) tsMod.Destroy();
            }

            // Synchronized Phalanx Convergence: existing Spirit Lancers within 900r converge on landPos
            const ownerIdx = Oh.entIdxOf(anchor);
            const convSq = convergeRad * convergeRad;
            const landEnemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), landPos, radius + 120, false);
            if (ownerIdx >= 0) {
                const existing = BF1.plLancersByOwner[ownerIdx];
                if (existing !== undefined && existing.length > 0) {
                    let fxDrawn = 0;
                    for (let i = 0; i < existing.length; i++) {
                        const l = existing[i];
                        if (l === undefined || l.IsNull() || !l.IsAlive()) continue;
                        const lp = l.GetAbsOrigin();
                        const dx = lp.x - landPos.x;
                        const dy = lp.y - landPos.y;
                        if (dx * dx + dy * dy > convSq) continue;
                        const ang = (2.0 * math.pi * i) / math.max(1, existing.length);
                        const dst = GetGroundPosition(
                            Vector(landPos.x + math.cos(ang) * 85, landPos.y + math.sin(ang) * 85, landPos.z),
                            l,
                        );
                        FindClearSpaceForUnit(l, dst, true);
                        if (fxDrawn < 6) {
                            fxDrawn += 1;
                            const arc = Oh.createSpellParticle(
                                "particles/econ/items/phantom_lancer/phantom_lancer_fall20_immortal/phantom_lancer_fall20_immortal_ambient_rope_frayed.vpcf",
                                ParticleAttachment.WORLDORIGIN,
                                Int.fxOwner(caster),
                            );
                            ParticleManager.SetParticleControl(arc, 0, lp);
                            ParticleManager.SetParticleControl(arc, 1, dst);
                            ParticleManager.SetParticleControl(arc, 2, lp);
                            ParticleManager.SetParticleControl(arc, 3, dst);
                            Tw.destroyTimedParticle(arc, 0.55);
                        }
                        if (landEnemies.length > 0) {
                            const tgt = landEnemies[i % landEnemies.length];
                            if (!tgt.IsNull() && tgt.IsAlive()) {
                                const lAtk = math.max(Oh.hook.lancerMinAttack, l.GetAverageTrueAttackDamage(tgt));
                                Oh.dealOverhaulSpellDamage(
                                    caster,
                                    tgt,
                                    this,
                                    lAtk * (convergeDmgPct * 0.01),
                                    DamageTypes.PHYSICAL,
                                    DamageFlag.NO_SPELL_AMPLIFICATION,
                                );
                                Int.orderSummonAttack(l, tgt);
                            }
                        }
                    }
                }
            }

            // Aghanim's Scepter trail Lancers every 250u rushed along path (capped)
            if (hasScepter && scepStride > 50 && pathDist >= scepStride && BF1.spawnPlSpiritLancer !== undefined) {
                const trailCount = math.min(4, math.floor(pathDist / scepStride));
                for (let i = 1; i <= trailCount; i++) {
                    const frac = i / (trailCount + 1);
                    const tp = Vector(origin.x + pathDx * frac, origin.y + pathDy * frac, landPos.z);
                    BF1.spawnPlSpiritLancer(caster, this, tp, lancerDur, lancerOutPct, maxCap);
                }
            }

            // Spawn landing Lancers (OMG-safe even without Juxtapose)
            if (BF1.spawnPlSpiritLancer !== undefined) {
                for (let i = 0; i < lancerCount; i++) {
                    const ang = (2.0 * math.pi * i) / lancerCount;
                    const sp = Vector(landPos.x + math.cos(ang) * 95, landPos.y + math.sin(ang) * 95, landPos.z);
                    BF1.spawnPlSpiritLancer(caster, this, sp, lancerDur, lancerOutPct, maxCap);
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_pl_phantom_mark")
    class modifier_ot_oh_pl_phantom_mark extends UnitAmountModifier {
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
            return "phantom_lancer_phantom_edge";
        }
        OnCreated(params?: { pct?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            const pct = params?.pct ?? Int.val(this.GetAbility(), "pl_phantom_rush_dash", "bonus_dmg_pct", 12);
            this.setAmount(pct);
        }
        OnRefresh(params?: { pct?: number }): void {
            if (!Tw.IS_SRV) return;
            const pct = params?.pct ?? Int.val(this.GetAbility(), "pl_phantom_rush_dash", "bonus_dmg_pct", 12);
            this.setAmount(math.max(this.amount, pct));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BF1.plMarkFuncs ??= [
                ModifierFunction.INCOMING_DAMAGE_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierIncomingDamage_Percentage(event: ModifierAttackEvent): number {
            if (!Tw.IS_SRV) return this.amount;
            if (event === undefined || event.attacker === undefined || event.attacker.IsNull()) return 0;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return 0;
            if (event.attacker === caster) return this.amount;
            const atkOwner = Oh.resolveIllusionOwnerHero(event.attacker);
            const castOwner = Oh.resolveIllusionOwnerHero(caster);
            if (
                (atkOwner !== undefined && castOwner !== undefined && atkOwner === castOwner) ||
                event.attacker.GetOwnerEntity() === caster
            ) {
                return this.amount;
            }
            return 0;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_pl_scepter_truestrike")
    class modifier_ot_oh_pl_scepter_truestrike extends BaseModifier {
        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (BF1.plTrueStrikeStates ??= {
                [ModifierState.CANNOT_MISS]: true,
            });
        }
    }
}

// ============================================================================
// GROUP 2c: Spectre (`×2` — Shadow Step Redesign Ambush, Haunt Keep+Fix + Scepter)
// ============================================================================

function registerBatchF1Group2c(): void {
    // ------------------------------------------------------------------------
    // 7a. SPECTRE — `ot_spectre_shadow_step` (`spectre_desolate_step`)
    //     Stage-2 Redesign: 0 Hz O(1) Phantom Ambush (Shadow Step + Reality fused, shadow afterimage echoes)
    // ------------------------------------------------------------------------

    @registerAbility("ot_spectre_shadow_step")
    class ot_spectre_shadow_step extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 320);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            if (
                target !== undefined &&
                !target.IsNull() &&
                target.GetTeamNumber() !== caster.GetTeamNumber() &&
                target.TriggerSpellAbsorb(this)
            ) {
                return;
            }

            const targetPos = GetGroundPosition(Int.resolvePos(target, cursor, origin), caster);
            const radius = Int.sv(this, "radius", 320);
            const baseDmg = Oh.special(this, "damage");
            const isoBonusPct = Int.sv(this, "bonus_dmg_pct", 35);
            const slowPct = Int.sv(this, "slow_pct", 35);
            const slowDur = Int.sv(this, "slow_duration", 3.0);
            const echoWindow = Int.sv(this, "damage_echo_duration", 4.5);
            const echoAttacks = math.max(1, math.floor(Int.sv(this, "attack_count", 2)));
            const echoDesolate = Oh.special(this, "echo_damage");
            const echoAtkPct = Int.sv(this, "echo_pct", 50);

            Tw.getItemEventHub()?.emitCombatSound("Hero_Spectre.ShadowStep.Cast", anchor, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/spectre/spectre_arcana/spectre_arcana_haunt_caster_dust.vpcf",
                pos: anchor.GetAbsOrigin(),
                owner: caster,
            });

            // Phase-blink behind target + disjoint projectiles
            let blinkDest = targetPos;
            if (target !== undefined && !target.IsNull() && target.IsAlive()) {
                const tf = target.GetForwardVector();
                blinkDest = GetGroundPosition(
                    Vector(targetPos.x - tf.x * 105, targetPos.y - tf.y * 105, targetPos.z),
                    anchor,
                );
            }
            if (!Int.isProjectedCast(caster)) {
                ProjectileManager.ProjectileDodge(anchor);
                const landed = Int.safeDisplaceHero(anchor, blinkDest, anchor.GetAbsOrigin());
                const fx = targetPos.x - landed.x;
                const fy = targetPos.y - landed.y;
                const fl = math.sqrt(fx * fx + fy * fy);
                if (fl > 8) anchor.SetForwardVector(Vector(fx / fl, fy / fl, 0));
            }

            Oh.burstFx({
                path: "particles/econ/items/spectre/spectre_arcana/spectre_arcana_death_burst.vpcf",
                pos: targetPos,
                owner: caster,
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), targetPos, radius, false);
            const isIsolated = enemies.length === 1;
            const cleaveDmg = isIsolated ? baseDmg * (1 + isoBonusPct * 0.01) : baseDmg;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                Oh.dealOverhaulSpellDamage(caster, e, this, cleaveDmg, DamageTypes.PURE);
                if (!e.IsNull() && e.IsAlive() && !e.IsMagicImmune() && !e.IsDebuffImmune()) {
                    Oh.applyGenericMsSlow(e, caster, this, slowPct, slowDur);
                }
            }

            if (target !== undefined && !target.IsNull() && target.IsAlive() && !Int.isProjectedCast(caster)) {
                Int.orderSummonAttack(anchor, target);
            }

            // Leave stationary Shadow Afterimage echo charges (0 Hz O(1) ON_ATTACK_LANDED)
            anchor.AddNewModifier(caster, this, "modifier_ot_oh_spectre_ambush_echo", {
                duration: echoWindow,
                charges: echoAttacks,
                ed: echoDesolate,
                ap: echoAtkPct,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_spectre_ambush_echo")
    class modifier_ot_oh_spectre_ambush_echo extends BaseModifier {
        private echoDesolate = 55;
        private echoAtkPct = 50;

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
            return "spectre_shadow_step";
        }
        GetEffectName(): string {
            return Oh.spellParticle("particles/econ/items/spectre/spectre_arcana/spectre_arcana_debut_dagger_ribbon.vpcf");
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        private readParams(params?: { charges?: number; ed?: number; ap?: number }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.echoDesolate = params?.ed ?? Oh.getOverhaulVal(ab, "spectre_desolate_step", "echo_damage");
            this.echoAtkPct = params?.ap ?? Int.val(ab, "spectre_desolate_step", "echo_pct", 50);
            const ch = math.max(1, math.floor(params?.charges ?? Int.val(ab, "spectre_desolate_step", "attack_count", 2)));
            this.SetStackCount(ch);
        }
        OnCreated(params?: { charges?: number; ed?: number; ap?: number }): void {
            this.readParams(params);
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                Tw.getItemEventHub()?.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onOwnerAttack, true);
            }
        }
        OnRefresh(params?: { charges?: number; ed?: number; ap?: number }): void {
            this.readParams(params);
        }
        private onOwnerAttack(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
            const p = this.GetParent();
            const caster = this.GetCaster() ?? p;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                Oh.hasProcBit(p, PROC_BIT_SPECTRE_ECHO) ||
                params.target.GetTeamNumber() === p.GetTeamNumber() ||
                params.target.IsBuilding() ||
                !params.target.IsAlive() ||
                params.target.IsInvulnerable() ||
                !Int.isCombatActive(caster)
            ) {
                return;
            }
            const rem = this.GetStackCount();
            if (rem <= 0) {
                this.Destroy();
                return;
            }
            const ab = this.GetAbility();
            const echoDesolate = this.echoDesolate;
            const echoAtkPct = this.echoAtkPct;
            const tPos = params.target.GetAbsOrigin();
            if (rem <= 1) {
                this.Destroy();
            } else {
                this.SetStackCount(rem - 1);
            }
            Oh.burstFx({
                path: "particles/econ/items/spectre/spectre_arcana/spectre_arcana_desolate.vpcf",
                pos: tPos,
                owner: caster,
                extraPosCps: [1, 2, 3, 4, 5],
            });
            Tw.getItemEventHub()?.emitCombatSound("Hero_Spectre.Desolate", params.target, 0.12, 3);
            Oh.dealOverhaulSpellDamage(caster, params.target, ab, echoDesolate, DamageTypes.PURE);
            if (!params.target.IsNull() && params.target.IsAlive()) {
                Oh.fireGuardedAttack(p, params.target, PROC_BIT_SPECTRE_ECHO, false, echoAtkPct, false);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            Tw.getItemEventHub()?.unsubscribeMod(p, this);
            if (p !== undefined && !p.IsNull()) {
                Oh.burstFx({
                    path: "particles/econ/items/spectre/spectre_arcana/spectre_arcana_death_v2_burst.vpcf",
                    pos: p.GetAbsOrigin(),
                    owner: this.GetCaster() ?? p,
                });
            }
        }
    }

    // ------------------------------------------------------------------------
    // 7b. SPECTRE — `ot_spectre_haunt` (`spectre_nemesis_haunt`)
    //     Keep+Fix: Bound haunted target + O(1) retarget, NO_UNIT_COLLISION, solo-boss cap, Scepter Fear
    // ------------------------------------------------------------------------

    @registerAbility("ot_spectre_haunt")
    class ot_spectre_haunt extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 1400);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const hasScepter = anchor.HasScepter();

            const radius = Int.sv(this, "radius", 1400);
            const count = math.max(1, math.floor(Int.sv(this, "shade_count", 5)));
            const shadeDur = Int.sv(this, "shade_duration", 7.0);
            const shadeAtkRatio = Int.sv(this, "shade_atk_ratio", 0.65);
            const arrDmg = Oh.special(this, "arrival_damage");
            const repArrivalMul = Int.sv(this, "echo_pct", 25) * 0.01;
            const desolateBonus = Oh.special(this, "desolate_bonus");
            const dreadRad = Int.sv(this, "debuff_radius", 320);
            const dreadDur = Int.sv(this, "curse_duration", 3.0);
            const dreadStun = Int.sv(this, "stun_dur", 0.75);
            const scepBonusMul = hasScepter ? 1 + Int.sv(this, "bonus_dmg_pct", 25) * 0.01 : 1.0;

            const center = Int.resolveNoTargetCenter(caster, anchor, origin, radius, false);
            Tw.getItemEventHub()?.emitCombatSound("Hero_Spectre.HauntCast", anchor, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/spectre/spectre_arcana/spectre_arcana_haunt_caster_flare.vpcf",
                pos: anchor.GetAbsOrigin(),
                owner: caster,
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, radius, false);
            const picks = Int.pickPriorityEnemies(enemies, center.x, center.y, count);
            const hitCounts: Record<number, number | undefined> = {};

            const anchorHp = math.max(Oh.hook.shadeOwnerMinHealth, anchor.GetMaxHealth());
            const anchorAtk = Int.computeAnchorAtk(caster, anchor);
            const armor = math.max(4, anchor.GetPhysicalArmorValue(false) * 0.65);
            const shadeHp = math.max(Oh.hook.shadeMinHealth, anchorHp * 0.55);
            const shadeAtk = math.max(Oh.hook.shadeMinAttack, anchorAtk * shadeAtkRatio);
            const actor = Oh.unwrapProxyOnly(caster);
            const baseUnit = actor.IsRangedAttacker()
                ? "npc_dota_creep_goodguys_ranged"
                : "npc_dota_creep_goodguys_melee";

            for (let i = 0; i < count; i++) {
                const tgt = picks.length > 0 ? picks[i % picks.length] : undefined;
                const basePos = tgt !== undefined && !tgt.IsNull() && tgt.IsAlive() ? tgt.GetAbsOrigin() : center;
                const ang = (2.0 * math.pi * i) / count;
                const sp = GetGroundPosition(
                    Vector(basePos.x + math.cos(ang) * 105, basePos.y + math.sin(ang) * 105, basePos.z),
                    caster,
                );

                Oh.burstFx({
                    path: "particles/econ/items/spectre/spectre_arcana/spectre_arcana_debut_illusion_spawn.vpcf",
                    pos: sp,
                    owner: caster,
                });

                if (tgt !== undefined && !tgt.IsNull() && tgt.IsAlive()) {
                    const tIdx = Oh.entIdxOf(tgt);
                    const prevHits = tIdx >= 0 ? (hitCounts[tIdx] ?? 0) : 0;
                    if (tIdx >= 0) hitCounts[tIdx] = prevHits + 1;
                    // Cap solo-boss arrival burst at primary + max 2 repeat ticks (1.5x total vs old 3.1x)
                    if (prevHits <= 2) {
                        const mult = prevHits === 0 ? scepBonusMul : repArrivalMul;
                        Oh.dealOverhaulSpellDamage(caster, tgt, this, arrDmg * mult, DamageTypes.PURE);
                    }
                    if (prevHits === 0) {
                        Oh.burstFx({
                            path: "particles/econ/items/spectre/spectre_arcana/spectre_arcana_death_v2.vpcf",
                            pos: basePos,
                            owner: caster,
                            extraPosCps: [1],
                        });
                        const dreadEnemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), basePos, dreadRad, true);
                        for (let j = 0; j < dreadEnemies.length; j++) {
                            const de = dreadEnemies[j];
                            if (de.IsMagicImmune() || de.IsDebuffImmune()) continue;
                            de.AddNewModifier(caster, this, "modifier_ot_oh_spectre_haunt_dread", {
                                duration: Tw.scaleEnemyDebuffDur(caster, de, dreadDur),
                            });
                            if (dreadStun > 0) {
                                de.AddNewModifier(caster, this, "modifier_stunned", {
                                    duration: Tw.scaleEnemyDebuffDur(caster, de, dreadStun),
                                });
                            }
                        }
                    }
                }

                const shade = Oh.spawnRoundBoundSummon(
                    caster,
                    baseUnit,
                    sp,
                    shadeDur,
                    shadeHp,
                    shadeAtk * 0.92,
                    shadeAtk * 1.08,
                    armor,
                    true,
                );
                if (shade !== undefined && !shade.IsNull()) {
                    Oh.inheritOverhaulEnemyFlag(shade, caster);
                    Int.stripNativeAbilities(shade);
                    Int.dressCloneAsHero(shade, caster, "models/heroes/spectre/spectre.vmdl");
                    shade.SetRenderColor(135, 75, 195);
                    shade.SetBaseMoveSpeed(410);
                    shade.SetBaseAttackTime(1.4);
                    shade.AddNewModifier(caster, this, "modifier_ot_oh_spectre_shade_ai", {
                        duration: shadeDur,
                        db: desolateBonus,
                        ht: tgt !== undefined ? Oh.entIdxOf(tgt) : -1,
                    });
                }
            }

            // Aghanim's Scepter: Haunt Terror pulse around primary haunted target
            if (hasScepter && picks.length > 0 && !picks[0].IsNull() && picks[0].IsAlive()) {
                const fearPos = picks[0].GetAbsOrigin();
                const fearAoe = Int.sv(this, "aoe_radius", 400);
                const fearDur = Int.sv(this, "debuff_duration", 1.5);
                const fearEnemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), fearPos, fearAoe, true);
                for (let j = 0; j < fearEnemies.length; j++) {
                    const fe = fearEnemies[j];
                    if (fe.IsMagicImmune() || fe.IsDebuffImmune()) continue;
                    fe.AddNewModifier(caster, this, "modifier_ot_oh_spectre_scepter_fear", {
                        duration: Tw.scaleEnemyDebuffDur(caster, fe, fearDur),
                        cx: fearPos.x,
                        cy: fearPos.y,
                    });
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_spectre_shade_ai")
    class modifier_ot_oh_spectre_shade_ai extends BaseModifier {
        private desolateBonus = 0;
        private hauntedEntIdx = -1;
        private anchorEnt: CDOTA_BaseNPC | undefined;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (BF1.spectreShadeStates ??= {
                [ModifierState.NO_UNIT_COLLISION]: true,
            });
        }
        OnCreated(params?: { db?: number; ht?: number }): void {
            if (!Tw.IS_SRV) return;
            this.desolateBonus = math.max(0, params?.db ?? Oh.getOverhaulVal(this.GetAbility(), "spectre_nemesis_haunt", "desolate_bonus"));
            this.hauntedEntIdx = params?.ht ?? -1;
            const u = this.GetParent();
            const caster = this.GetCaster();
            if (u === undefined || u.IsNull() || caster === undefined || caster.IsNull()) {
                this.Destroy();
                return;
            }
            this.anchorEnt = Oh.resolveTangibleAllyAnchor(caster);
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.subscribeSource(u, "ON_ATTACK_LANDED", this, this.onShadeAttack, true);
                hub.subscribeAnyDeath(u, this, this.onAnyDeath);
            }
            this.focusHauntedOrNearest(u, caster);
        }
        private focusHauntedOrNearest(u: CDOTA_BaseNPC, caster: CDOTA_BaseNPC): void {
            if (this.hauntedEntIdx >= 0) {
                const ht = EntIndexToHScript(this.hauntedEntIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
                if (Int.orderSummonAttack(u, ht)) return;
                this.hauntedEntIdx = -1;
            }
            const up = u.GetAbsOrigin();
            const enemies = Oh.queryOverhaulEnemies(u.GetTeamNumber(), up, 1400, false, true);
            const next = Oh.pickClosestEnemy(enemies, up.x, up.y);
            if (next !== undefined && Int.orderSummonAttack(u, next)) {
                this.hauntedEntIdx = Oh.entIdxOf(next);
            } else {
                Int.acquireSummonTarget(u, caster);
            }
        }
        private onAnyDeath(deadUnit: CDOTA_BaseNPC): void {
            if (!Tw.IS_SRV) return;
            const u = this.GetParent();
            const caster = this.GetCaster();
            if (u === undefined || u.IsNull() || !u.IsAlive() || caster === undefined || caster.IsNull()) return;
            if (deadUnit === this.anchorEnt) {
                Oh.safeRemoveOverhaulUnit(u);
                if (!this.IsNull()) this.Destroy();
                return;
            }
            const dIdx = Oh.entIdxOf(deadUnit);
            if (dIdx === this.hauntedEntIdx || u.GetAttackTarget() === deadUnit || u.GetAttackTarget() === undefined) {
                this.hauntedEntIdx = -1;
                this.focusHauntedOrNearest(u, caster);
            }
        }
        private onShadeAttack(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || this.desolateBonus <= 0 || params === undefined || params.target === undefined || params.target.IsNull()) {
                return;
            }
            const u = this.GetParent();
            const caster = this.GetCaster();
            if (
                u === undefined ||
                u.IsNull() ||
                caster === undefined ||
                caster.IsNull() ||
                !params.target.IsAlive() ||
                params.target.IsInvulnerable() ||
                Oh.isUnitDefeatedOrDead(params.target) ||
                params.target.GetTeamNumber() === u.GetTeamNumber() ||
                params.target.IsBuilding()
            ) {
                return;
            }
            Oh.burstFx({
                path: "particles/econ/items/spectre/spectre_arcana/spectre_arcana_desolate_blood_burst.vpcf",
                pos: params.target.GetAbsOrigin(),
                owner: caster,
                cp1Pos: u.GetAbsOrigin(),
            });
            Tw.getItemEventHub()?.emitCombatSound("Hero_Spectre.Desolate", params.target, 0.12, 3);
            Oh.dealOverhaulSpellDamage(caster, params.target, this.GetAbility(), this.desolateBonus, DamageTypes.PURE);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_spectre_haunt_dread")
    class modifier_ot_oh_spectre_haunt_dread extends BaseModifier {
        private slowPct = 35;
        private missPct = 35;
        private vulnPct = 12;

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
            return "spectre_haunt";
        }
        private readVals(): void {
            const ab = this.GetAbility();
            this.slowPct = Int.val(ab, "spectre_nemesis_haunt", "slow_pct", 35);
            this.missPct = Int.val(ab, "spectre_nemesis_haunt", "miss_pct", 35);
            this.vulnPct = Int.val(ab, "spectre_nemesis_haunt", "incoming_amp_pct", 12);
        }
        OnCreated(): void {
            this.readVals();
        }
        OnRefresh(): void {
            this.readVals();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BF1.spectreDreadFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.MISS_PERCENTAGE,
                ModifierFunction.INCOMING_DAMAGE_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.slowPct;
        }
        GetModifierMiss_Percentage(): number {
            return this.missPct;
        }
        GetModifierIncomingDamage_Percentage(): number {
            return this.vulnPct;
        }
        OnTooltip(): number {
            return this.slowPct;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_spectre_scepter_fear")
    class modifier_ot_oh_spectre_scepter_fear extends BaseModifier {
        private isBossLike = false;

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
            return "spectre_haunt";
        }
        OnCreated(params?: { cx?: number; cy?: number }): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !p.IsAlive()) return;
            this.isBossLike = Oh.isDisplacementImmuneUnit(p);
            this.SetStackCount(this.isBossLike ? 1 : 0);
            if (!this.isBossLike) {
                const pp = p.GetAbsOrigin();
                const cx = params?.cx ?? pp.x;
                const cy = params?.cy ?? pp.y;
                const dx = pp.x - cx;
                const dy = pp.y - cy;
                const len = math.sqrt(dx * dx + dy * dy);
                const ux = len > 4 ? dx / len : 1;
                const uy = len > 4 ? dy / len : 0;
                const fleePos = GetGroundPosition(Vector(pp.x + ux * 420, pp.y + uy * 420, pp.z), p);
                p.MoveToPosition(fleePos);
            }
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            const bossLike = Tw.IS_SRV ? this.isBossLike : this.GetStackCount() === 1;
            if (bossLike) {
                return (BF1.spectreFearBossStates ??= {
                    [ModifierState.DISARMED]: true,
                });
            }
            return (BF1.spectreFearStates ??= {
                [ModifierState.COMMAND_RESTRICTED]: true,
                [ModifierState.DISARMED]: true,
                [ModifierState.SILENCED]: true,
            });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BF1.spectreFearFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -35;
        }
    }
}

// ============================================================================
// GROUP 3a: Monkey King (`×2` — Entity-Free Ring Redesign + Scepter, Somersault Keep+Fix)
// ============================================================================

function registerBatchF1Group3a(): void {
    // ------------------------------------------------------------------------
    // 8a. MONKEY KING — `ot_monkey_king_wukongs_command` (`mk_untethered_ring`)
    //     Stage-2 Redesign: Entity-Free Virtual Soldier Ring with real PerformAttack + Scepter Roving
    // ------------------------------------------------------------------------

    @registerAbility("ot_monkey_king_wukongs_command")
    class ot_monkey_king_wukongs_command extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_oh_mk_scepter_roving";
        }
        GetAOERadius(): number {
            return Int.sv(this, "radius", 550);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const pos = GetGroundPosition(Int.resolvePos(target, cursor, origin), caster);

            const radius = Oh.getOverhaulVal(this, "mk_untethered_ring", "radius");
            const duration = Oh.getOverhaulVal(this, "mk_untethered_ring", "duration");
            const soldiers = math.max(4, math.floor(Oh.getOverhaulVal(this, "mk_untethered_ring", "soldier_count")));
            const reach = Oh.getOverhaulVal(this, "mk_untethered_ring", "soldier_reach");
            const maxHitsPerTgt = math.max(1, math.floor(Oh.getOverhaulVal(this, "mk_untethered_ring", "max_hits")));
            const strikeInt = Oh.getOverhaulVal(this, "mk_untethered_ring", "strike_interval");
            const atkDmgPct = Oh.getOverhaulVal(this, "mk_untethered_ring", "attack_dmg_pct");
            const baseFallbackDmg = Oh.getOverhaulVal(this, "mk_untethered_ring", "base_strike_dmg");

            Tw.getItemEventHub()?.emitCombatSound("Hero_MonkeyKing.FurArmy", caster, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/monkey_king/arcana/death/monkey_king_spring_arcana_death.vpcf",
                pos,
                owner: caster,
                radiusCp: 1,
                radius,
                extraPosCps: [2, 3, 6],
            });

            const ring = CreateModifierThinker(
                caster,
                this,
                "modifier_ot_oh_mk_jingu_ring_thinker",
                {
                    duration,
                    r: radius,
                    sc: soldiers,
                    sr: reach,
                    mh: maxHitsPerTgt,
                    si: strikeInt,
                    ap: atkDmgPct,
                    bd: baseFallbackDmg,
                },
                pos,
                caster.GetTeamNumber(),
                false,
            );
            Oh.registerTransientOverhaulEntity(ring);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_mk_jingu_ring_thinker")
    class modifier_ot_oh_mk_jingu_ring_thinker extends BaseModifier {
        private rad = 550;
        private soldierCount = 6;
        private reach = 320;
        private maxHitsPerTgt = 2;
        private strikeInt = 0.85;
        private atkDmgPct = 80;
        private baseFallbackDmg = 75;
        private readonly soldierPositions: Vector[] = [];

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params?: {
            r?: number;
            sc?: number;
            sr?: number;
            mh?: number;
            si?: number;
            ap?: number;
            bd?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.rad = params?.r ?? Oh.getOverhaulVal(ab, "mk_untethered_ring", "radius");
            this.soldierCount = math.max(
                4,
                math.floor(params?.sc ?? Oh.getOverhaulVal(ab, "mk_untethered_ring", "soldier_count")),
            );
            this.reach = math.max(180, params?.sr ?? Int.val(ab, "mk_untethered_ring", "soldier_reach", 320));
            this.maxHitsPerTgt = math.max(1, math.floor(params?.mh ?? Int.val(ab, "mk_untethered_ring", "max_hits", 2)));
            this.strikeInt = math.max(0.35, params?.si ?? Int.val(ab, "mk_untethered_ring", "strike_interval", 0.85));
            this.atkDmgPct = params?.ap ?? Int.val(ab, "mk_untethered_ring", "attack_dmg_pct", 80);
            this.baseFallbackDmg = params?.bd ?? Oh.getOverhaulVal(ab, "mk_untethered_ring", "base_strike_dmg");

            const p = this.GetParent();
            if (p === undefined || p.IsNull()) {
                this.Destroy();
                return;
            }
            const pos = p.GetAbsOrigin();
            const owner = Int.fxOwner(this.GetCaster());
            const fx = Oh.createSpellParticle(
                "particles/econ/items/monkey_king/arcana/death/monkey_king_spring_cast_arcana_death.vpcf",
                ParticleAttachment.WORLDORIGIN,
                owner,
            );
            ParticleManager.SetParticleControl(fx, 0, pos);
            ParticleManager.SetParticleControl(fx, 2, pos);
            ParticleManager.SetParticleControl(fx, 3, pos);
            ParticleManager.SetParticleControl(fx, 4, pos);
            ParticleManager.SetParticleControl(fx, 8, Vector(this.rad, 0, 0));
            this.AddParticle(fx, false, false, -1, false, false);

            // Virtual perimeter soldier posts (zero entity spam, zero 33-particle cast burst)
            for (let i = 0; i < this.soldierCount; i++) {
                const angle = (2 * math.pi * i) / this.soldierCount;
                const ringR = i % 2 === 0 ? this.rad * 0.82 : this.rad * 0.45;
                this.soldierPositions.push(
                    GetGroundPosition(
                        Vector(pos.x + math.cos(angle) * ringR, pos.y + math.sin(angle) * ringR, pos.z),
                        p,
                    ),
                );
            }
            this.pulseRing(pos);
            if (!this.IsNull()) {
                this.StartIntervalThink(this.strikeInt);
            }
        }
        private pulseRing(pos: Vector): void {
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (anchor.IsNull() || !anchor.IsAlive() || !Int.isCombatActive(caster)) {
                this.Destroy();
                return;
            }
            const ab = this.GetAbility();
            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, this.rad, false);
            if (enemies.length === 0) return;

            const reachSq = this.reach * this.reach;
            const hitsByEnt: Record<number, number | undefined> = {};
            let anyStrike = false;
            let fxBudget = 0;

            for (let s = 0; s < this.soldierPositions.length; s++) {
                const sp = this.soldierPositions[s];
                let best: CDOTA_BaseNPC | undefined;
                let bestDsq = reachSq;
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable()) continue;
                    const idx = Oh.entIdxOf(e);
                    if (idx < 0 || (hitsByEnt[idx] ?? 0) >= this.maxHitsPerTgt) continue;
                    const ep = e.GetAbsOrigin();
                    const dx = ep.x - sp.x;
                    const dy = ep.y - sp.y;
                    const dsq = dx * dx + dy * dy;
                    if (dsq <= bestDsq) {
                        bestDsq = dsq;
                        best = e;
                    }
                }
                if (best === undefined) continue;
                const bIdx = Oh.entIdxOf(best);
                if (bIdx >= 0) hitsByEnt[bIdx] = (hitsByEnt[bIdx] ?? 0) + 1;
                anyStrike = true;

                if (fxBudget < 5) {
                    fxBudget += 1;
                    Oh.burstFx({
                        path: "particles/econ/items/monkey_king/arcana/death/mk_spring_arcana_death_souls.vpcf",
                        pos: best.GetAbsOrigin(),
                        owner: caster,
                        extraPosCps: [6],
                    });
                }

                // Real guarded PerformAttack inherits attack modifiers + Jingu Mastery without Spell Amp double-dip
                if (!Oh.fireGuardedAttack(anchor, best, PROC_BIT_MK_RING, true, this.atkDmgPct, false)) {
                    const fallbackDmg = this.baseFallbackDmg + Int.computeAnchorAtk(caster, anchor) * (this.atkDmgPct * 0.01);
                    Oh.dealOverhaulSpellDamage(
                        caster,
                        best,
                        ab,
                        fallbackDmg,
                        DamageTypes.PHYSICAL,
                        DamageFlag.NO_SPELL_AMPLIFICATION,
                    );
                }
            }
            if (anyStrike) {
                Tw.getItemEventHub()?.emitCombatSound("Hero_MonkeyKing.IronCudgel", anchor, 0.15, 3);
            }
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const caster = this.GetCaster();
            if (p === undefined || p.IsNull() || caster === undefined || caster.IsNull() || !Int.isCombatActive(caster)) {
                this.Destroy();
                return;
            }
            this.pulseRing(p.GetAbsOrigin());
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull()) {
                Tw.getItemEventHub()?.emitCombatSound("Hero_MonkeyKing.FurArmy.End", caster, 0.2, 2);
            }
            Oh.safeRemoveOverhaulUnit(this.GetParent());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_mk_scepter_roving")
    class modifier_ot_oh_mk_scepter_roving extends BaseModifier {
        private nextRovingAt = 0;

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
            this.nextRovingAt = 0;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onCombatAction, true);
                hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onSpellAction, true);
            }
        }
        private tryRovingStrike(): void {
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                p.PassivesDisabled() ||
                Tw.isWeakIllusion(p) ||
                !p.HasScepter() ||
                ab === undefined ||
                ab.IsNull() ||
                ab.GetLevel() <= 0 ||
                Oh.hasProcBit(p, PROC_BIT_MK_SCEPTER) ||
                !Oh.isActiveCombatOrFreePractice(p)
            ) {
                return;
            }
            const now = GameRules.GetGameTime();
            if (now < this.nextRovingAt) return;

            const icd = math.max(1.0, Int.val(ab, "mk_untethered_ring", "spawn_interval", 3.5));
            const range = Int.val(ab, "mk_untethered_ring", "spawn_distance", 350);
            const dmgPct = Int.val(ab, "mk_untethered_ring", "scepter_attack_damage_pct", 100);
            const pos = p.GetAbsOrigin();
            const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), pos, range, false, true);
            const tgt = Oh.pickClosestEnemy(enemies, pos.x, pos.y);
            if (tgt === undefined) return;

            this.nextRovingAt = now + icd;
            Oh.burstFx({
                path: "particles/econ/items/monkey_king/arcana/death/mk_arcana_spring_cast_outer_death_ring_line.vpcf",
                pos: tgt.GetAbsOrigin(),
                owner: p,
                extraPosCps: [4],
            });
            Tw.getItemEventHub()?.emitCombatSound("Hero_MonkeyKing.IronCudgel", p, 0.15, 2);
            Oh.fireGuardedAttack(p, tgt, PROC_BIT_MK_SCEPTER, true, dmgPct, false);
        }
        private onCombatAction(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull() && params.target.GetTeamNumber() !== p.GetTeamNumber()) {
                this.tryRovingStrike();
            }
        }
        private onSpellAction(params: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
            if (params.ability.IsItem()) return;
            this.tryRovingStrike();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }

    // ------------------------------------------------------------------------
    // 8b. MONKEY KING — `ot_monkey_king_tree_dance` (`mk_cloud_somersault`)
    //     Keep+Fix: Root-guarded trail, facing vector update, BKB-safe stun, tunable vals
    // ------------------------------------------------------------------------

    @registerAbility("ot_monkey_king_tree_dance")
    class ot_monkey_king_tree_dance extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 375);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const dest = GetGroundPosition(Int.resolvePos(target, cursor, origin), caster);

            const radius = Int.sv(this, "radius", 375);
            const dmg = Oh.special(this, "damage");
            const slowPct = Int.sv(this, "slow_pct", 35);
            const slowDur = Int.sv(this, "slow_duration", 3.5);
            const staffLen = Int.sv(this, "max_range", 650);
            const staffWidth = Int.sv(this, "width", 180);
            const staffDmgPct = Int.sv(this, "attack_damage_pct", 65);
            const staffStun = Int.sv(this, "stun_duration", 0.9);

            const dx = dest.x - origin.x;
            const dy = dest.y - origin.y;
            const dLen = math.sqrt(dx * dx + dy * dy);
            const fwd = caster.GetForwardVector();
            const ux = dLen > 10 ? dx / dLen : fwd.x;
            const uy = dLen > 10 ? dy / dLen : fwd.y;

            Tw.getItemEventHub()?.emitCombatSound("Hero_MonkeyKing.TreeJump.Cast", caster, 0.15, 2);
            const landPos = Int.isProjectedCast(caster) ? dest : Int.safeDisplaceHero(caster, dest, origin);
            const mdx = landPos.x - origin.x;
            const mdy = landPos.y - origin.y;
            if (!caster.IsRooted() && mdx * mdx + mdy * mdy > 1024) {
                const trail = Oh.createSpellParticle(
                    "particles/econ/items/monkey_king/arcana/fire/mk_arcana_spring_jump_trail.vpcf",
                    ParticleAttachment.WORLDORIGIN,
                    Int.fxOwner(caster),
                );
                ParticleManager.SetParticleControl(trail, 0, origin);
                ParticleManager.SetParticleControl(trail, 1, origin);
                ParticleManager.SetParticleControl(trail, 3, landPos);
                ParticleManager.SetParticleControl(trail, 12, landPos);
                Tw.destroyTimedParticle(trail, 0.65);
            }
            if (!Int.isProjectedCast(caster)) {
                caster.SetForwardVector(Vector(ux, uy, 0));
            }

            Tw.getItemEventHub()?.emitCombatSound("Hero_MonkeyKing.Spring.Impact", caster, 0.12, 3);
            Oh.burstFx({
                path: "particles/econ/items/monkey_king/arcana/fire/monkey_king_spring_arcana_fire.vpcf",
                pos: landPos,
                owner: caster,
                radiusCp: 1,
                radius,
                extraPosCps: [2, 3],
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), landPos, radius, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                Oh.dealOverhaulSpellDamage(caster, e, this, dmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    Oh.applyGenericMsSlow(e, caster, this, slowPct, slowDur);
                }
            }

            const staffEnd = GetGroundPosition(
                Vector(landPos.x + ux * staffLen, landPos.y + uy * staffLen, landPos.z),
                caster,
            );
            const mid = Vector((landPos.x + staffEnd.x) * 0.5, (landPos.y + staffEnd.y) * 0.5, landPos.z);
            Oh.burstFx({
                path: "particles/econ/items/monkey_king/arcana/fire/mk_arcana_fire_spring_cast_ring_target_rope.vpcf",
                pos: staffEnd,
                owner: caster,
                extraPosCps: [4, 5],
            });
            Oh.burstFx({
                path: "particles/econ/items/monkey_king/arcana/fire/mk_arcana_fire_grnd.vpcf",
                pos: mid,
                owner: caster,
                radiusCp: 1,
                radius: staffWidth,
            });
            Tw.getItemEventHub()?.emitCombatSound("Hero_MonkeyKing.IronCudgel", caster, 0.15, 2);

            const lineEnemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), mid, staffLen * 0.5 + staffWidth, false);
            const wSq = staffWidth * staffWidth;
            const shockDmg = dmg * (staffDmgPct * 0.01);
            for (let i = 0; i < lineEnemies.length; i++) {
                const e = lineEnemies[i];
                const ep = e.GetAbsOrigin();
                if (Int.distSqPointToSeg(ep.x, ep.y, landPos.x, landPos.y, staffEnd.x, staffEnd.y) > wSq) {
                    continue;
                }
                Oh.dealOverhaulSpellDamage(caster, e, this, shockDmg, DamageTypes.PHYSICAL);
                if (!e.IsNull() && e.IsAlive() && !e.IsMagicImmune() && !e.IsDebuffImmune() && staffStun > 0) {
                    e.AddNewModifier(caster, this, "modifier_stunned", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, staffStun),
                    });
                }
            }
        }
    }
}

// ============================================================================
// GROUP 3b: Omniknight (`omniknight_guardian_angel` Redesign Sanctified Reckoning + Scepter)
// ============================================================================

function registerBatchF1Group3b(): void {
    // ------------------------------------------------------------------------
    // 9. OMNIKNIGHT — `omniknight_guardian_angel` (`omni_seraph_ward_volley`)
    //    Stage-2 Redesign: 0 Hz O(1) Sanctified Reckoning Ledger + Consecration Pillar + Scepter
    // ------------------------------------------------------------------------

    @registerModifier(MOD_FILE, "modifier_ot_oh_omni_ward_volley")
    class modifier_ot_oh_omni_ward_volley extends UnitAmountModifier {
        private readonly pillarCredit = new HealCredit(this);
        private pillarRad = 450;
        private pillarRange = 650;
        private baseFloor = 180;
        private chargeCap = 450;
        private physBankPct = 75;
        private spellBankPct = 40;
        private minAttackBank = 45;
        private healPct = 35;
        private dischargeIcd = 0.75;
        private scepterMr = 0;
        private scepterSr = 0;
        private nextDischargeAt = 0;
        private dischargedOnce = false;

        IsHidden(): boolean {
            return false;
        }
        IsBuff(): boolean {
            return true;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            return "omniknight_guardian_angel";
        }
        private readReckoningParams(): void {
            const ab = this.GetAbility();
            const p = this.GetParent();
            const hasScepter = p !== undefined && !p.IsNull() && p.HasScepter();
            this.pillarRad = math.max(200, Int.val(ab, "omni_seraph_ward_volley", "pulse_radius", 450));
            this.pillarRange = math.max(300, Int.val(ab, "omni_seraph_ward_volley", "max_range", 650));
            this.baseFloor = math.max(1, Oh.getOverhaulVal(ab, "omni_seraph_ward_volley", "base_pulse_damage"));
            const baseCap = math.max(this.baseFloor, Oh.getOverhaulVal(ab, "omni_seraph_ward_volley", "max_burst_damage"));
            const scepCapMul = hasScepter ? Int.val(ab, "omni_seraph_ward_volley", "damage_multiplier", 2.0) : 1.0;
            this.chargeCap = baseCap * scepCapMul;
            this.physBankPct = Int.val(ab, "omni_seraph_ward_volley", "damage_absorb_pct", 75);
            this.spellBankPct = Int.val(ab, "omni_seraph_ward_volley", "accumulated_damage_pct", 40);
            this.minAttackBank = math.max(1, Oh.getOverhaulVal(ab, "omni_seraph_ward_volley", "min_damage"));
            this.healPct = Int.val(ab, "omni_seraph_ward_volley", "heal_pct", 35);
            this.dischargeIcd = math.max(0.25, Int.val(ab, "omni_seraph_ward_volley", "icd", 0.75));
            this.scepterMr = hasScepter ? Int.val(ab, "omni_seraph_ward_volley", "bonus_mr_pct", 35) : 0;
            this.scepterSr = hasScepter ? Int.val(ab, "omni_seraph_ward_volley", "status_resist_pct", 35) : 0;
            if (Tw.IS_SRV) {
                this.setAmount(math.min(this.amount, this.chargeCap), this.chargeCap);
            }
        }
        private bankCharge(add: number): void {
            if (!Tw.IS_SRV || add <= 0 || this.chargeCap <= 0) return;
            const next = math.min(this.chargeCap, this.amount + add);
            if (next !== this.amount) {
                this.setAmount(next, this.chargeCap);
            }
        }
        private fireConsecrationPillar(rawDmg: number): void {
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || !p.IsAlive() || Oh.isUnitDefeatedOrDead(p) || !Int.isCombatActive(p)) {
                return;
            }
            const caster = this.GetCaster() ?? p;
            const pPos = p.GetAbsOrigin();
            const effRange = Tw.resolveUnitEffectiveRadius(p, this.pillarRange);
            const near = Oh.queryOverhaulEnemies(p.GetTeamNumber(), pPos, effRange, false);
            const picks = Int.pickPriorityEnemies(near, pPos.x, pPos.y, 1);
            const targetPos = picks.length > 0 ? picks[0].GetAbsOrigin() : pPos;

            Tw.getItemEventHub()?.emitCombatSound("Hero_Omniknight.Purification", p, 0.15, 2);
            const pillarRad = math.max(200, Oh.getOverhaulVal(ab, "omni_seraph_ward_volley", "pulse_radius"));
            Oh.burstFx({
                path: "particles/econ/items/omniknight/hammer_ti6_immortal/omniknight_purification_immortal_cast.vpcf",
                pos: targetPos,
                cp1Pos: targetPos,
                owner: caster,
            });
            const _keepOmniAttr = Oh.getOverhaulVal(ab, "omni_seraph_ward_volley", "max_range");
            if (_keepOmniAttr > 0) {
                Oh.burstFx({
                    path: "particles/econ/items/omniknight/hammer_ti6_immortal/omniknight_pur_ti6_immortal_beams.vpcf",
                    pos: targetPos,
                    owner: caster,
                    extraPosCps: [3],
                });
            }

            const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), targetPos, pillarRad, false);
            let totalDealt = 0;
            for (let i = 0; i < enemies.length; i++) {
                totalDealt += Oh.dealOverhaulSpellDamage(caster, enemies[i], ab, rawDmg, DamageTypes.PURE);
            }
            if (totalDealt > 0) {
                const healAmt = math.min(totalDealt * (this.healPct * 0.01), p.GetMaxHealth() * 0.5);
                Int.healUnit(p, ab, healAmt, this.pillarCredit);
            }
        }
        OnCreated(): void {
            super.OnCreated();
            this.readReckoningParams();
            if (!Tw.IS_SRV) return;
            this.dischargedOnce = false;
            this.nextDischargeAt = 0;

            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !p.IsAlive()) {
                this.Destroy();
                return;
            }
            const ab = this.GetAbility();
            const _keepAttr = Oh.getOverhaulVal(ab, "omni_seraph_ward_volley", "pulse_radius");
            const auraFx = Oh.createSpellParticle(
                "particles/econ/items/omniknight/omni_2021_immortal/omni_2021_immortal_buff_ring.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                p,
            );
            this.AddParticle(auraFx, false, false, -1, false, false);

            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.subscribeTarget(p, "ON_ATTACK_LANDED", this, this.onPhysicalHitTaken, true);
                hub.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onNonPhysicalDamageTaken, true);
                hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onOwnerSpellCast, true);
            }

            // Aghanim's Scepter: immediate Consecration Pulse on Guardian Angel cast
            if (p.HasScepter() && _keepAttr > 0) {
                this.fireConsecrationPillar(this.baseFloor);
            }
        }
        OnRefresh(): void {
            this.readReckoningParams();
            if (!Tw.IS_SRV) return;
            this.dischargedOnce = false;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull() && p.HasScepter()) {
                this.fireConsecrationPillar(this.baseFloor);
            }
        }
        private onPhysicalHitTaken(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.attacker === undefined || params.attacker.IsNull()) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || params.attacker.GetTeamNumber() === p.GetTeamNumber()) return;
            const rawAtk = params.attacker.GetAverageTrueAttackDamage(p);
            const banked = math.max(this.minAttackBank, rawAtk * (this.physBankPct * 0.01));
            this.bankCharge(banked);
        }
        private onNonPhysicalDamageTaken(params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || params.unit !== p) return;
            if (params.damage_type === DamageTypes.PHYSICAL) return;
            const dmg = params.damage ?? 0;
            if (dmg > 0) {
                this.bankCharge(dmg * (this.spellBankPct * 0.01));
            }
        }
        private onOwnerSpellCast(params: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
            if (params.ability.IsItem() || params.ability.GetAbilityName() === "omniknight_guardian_angel") return;
            const now = GameRules.GetGameTime();
            if (now < this.nextDischargeAt) return;
            if (this.amount <= 0 && this.dischargedOnce) return;

            this.nextDischargeAt = now + this.dischargeIcd;
            this.dischargedOnce = true;
            const dmg = math.max(this.baseFloor, this.amount);
            this.setAmount(0, this.chargeCap);
            this.fireConsecrationPillar(dmg);
        }
        OnDestroy(): void {
            super.OnDestroy();
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            Tw.getItemEventHub()?.unsubscribeMod(p, this);
            if (p !== undefined && !p.IsNull() && p.IsAlive() && Int.isCombatActive(p)) {
                if (this.amount > 0 || !this.dischargedOnce) {
                    const dmg = math.max(this.baseFloor, this.amount);
                    this.amount = 0;
                    this.fireConsecrationPillar(dmg);
                }
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BF1.omniReckoningFuncs ??= [
                ModifierFunction.MAGICAL_RESISTANCE_BONUS,
                ModifierFunction.STATUS_RESISTANCE_STACKING,
                ModifierFunction.TOOLTIP,
                ModifierFunction.TOOLTIP2,
            ]);
        }
        GetModifierMagicalResistanceBonus(): number {
            return this.scepterMr;
        }
        GetModifierStatusResistanceStacking(): number {
            return this.scepterSr;
        }
        OnTooltip(): number {
            return math.floor(this.amount);
        }
        OnTooltip2(): number {
            return math.floor(this.maximumAmount);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_overhaul_omni_guardian_hook")
    class modifier_ot_overhaul_omni_guardian_hook extends BaseModifier {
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
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onCast, true);
            }
        }
        private onCast(params: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
            const gaAb = params.ability;
            if (gaAb.GetAbilityName() !== "omniknight_guardian_angel" || gaAb.GetLevel() <= 0) return;
            const caster = this.GetParent();
            if (
                caster === undefined ||
                caster.IsNull() ||
                !caster.IsAlive() ||
                Tw.isWeakIllusion(caster) ||
                !Oh.isOverhaulActiveForUnit(caster) ||
                !Oh.isActiveCombatOrFreePractice(caster)
            ) {
                return;
            }

            const gaMod = caster.FindModifierByName("modifier_omniknight_guardian_angel");
            const modRem = gaMod !== undefined && !gaMod.IsNull() ? gaMod.GetRemainingTime() : 0;
            const kvDur = gaAb.GetSpecialValueFor("duration");
            const dur = math.max(modRem, kvDur > 0 ? kvDur : 5.0);
            const _keepAttr = Oh.getOverhaulVal(gaAb, "omni_seraph_ward_volley", "pulse_radius");

            Tw.getItemEventHub()?.emitCombatSound("Hero_Omniknight.GuardianAngel.Cast", caster, 0.15, 2);
            if (_keepAttr > 0) {
                Oh.burstFx({
                    path: "particles/econ/items/omniknight/hammer_ti6_immortal/omniknight_pur_immortal_cast_e_flash.vpcf",
                    pos: caster.GetAbsOrigin(),
                    owner: caster,
                });
            }
            caster.AddNewModifier(caster, gaAb, "modifier_ot_oh_omni_ward_volley", { duration: dur });
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }
}

// ============================================================================
// GROUP 4: Ember Spirit (Keep+Fix + Scepter + Shard), Puck (`×2` Redesigns + Shard)
// ============================================================================

function registerBatchF1Group4(): void {
    // ------------------------------------------------------------------------
    // 11. EMBER SPIRIT — `ot_ember_spirit_fire_remnant` (`ember_blazing_remnant`)
    //     Keep+Fix: ProjectileDodge, combat/BKB-safe burn, UnitAmountModifier, Scepter + Shard
    // ------------------------------------------------------------------------

    @registerAbility("ot_ember_spirit_fire_remnant")
    class ot_ember_spirit_fire_remnant extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_oh_ember_shard_intrinsic";
        }
        GetAOERadius(): number {
            const baseR = Int.sv(this, "radius", 375);
            const c = this.GetCaster();
            if (c !== undefined && !c.IsNull() && c.HasScepter()) {
                return baseR + Int.sv(this, "aoe_radius", 100);
            }
            return baseR;
        }
        GetCastRange(location: Vector, target: CDOTA_BaseNPC | undefined): number {
            const baseR = super.GetCastRange(location, target);
            const c = this.GetCaster();
            if (c !== undefined && !c.IsNull() && c.HasScepter()) {
                return baseR + Oh.getOverhaulVal(this, "ember_blazing_remnant", "bonus_range");
            }
            return baseR;
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const hasScepter = anchor.HasScepter();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const dest = GetGroundPosition(Int.resolvePos(target, cursor, origin), caster);

            const scepRadBonus = hasScepter ? Int.sv(this, "aoe_radius", 100) : 0;
            const radius = Int.sv(this, "radius", 375) + scepRadBonus;
            const dmg = Oh.special(this, "damage");
            const burnDps = Oh.special(this, "burn_dps");
            const burnDur = Int.sv(this, "burn_duration", 3.5);
            const pathW = Int.sv(this, "trail_width", 185);
            const pathDmgMul = Int.sv(this, "impact_damage_pct", 65) * 0.01;
            const echoDelay = Int.sv(this, "delay", 0.35);
            const echoBaseRad = Int.sv(this, "explode_radius", 450);
            const echoDmgMul = Int.sv(this, "echo_pct", 65) * 0.01;

            if (!Int.isProjectedCast(caster)) {
                ProjectileManager.ProjectileDodge(anchor);
            }
            const landPos = Int.isProjectedCast(caster) ? dest : Int.safeDisplaceHero(caster, dest, origin);

            Tw.getItemEventHub()?.emitCombatSound("Hero_EmberSpirit.FireRemnant.Activate", caster, 0.12, 3);
            Tw.getItemEventHub()?.emitCombatSound("Hero_EmberSpirit.FireRemnant.Explode", caster, 0.12, 3);

            const dashFx = Oh.createSpellParticle(
                "particles/econ/items/ember_spirit/ember_ti9/ember_ti9_flameguard_flamepillar_ribbon.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(caster),
            );
            ParticleManager.SetParticleControl(dashFx, 0, origin);
            ParticleManager.SetParticleControl(dashFx, 1, landPos);
            ParticleManager.SetParticleControl(dashFx, 20, landPos);
            Tw.destroyTimedParticle(dashFx, 0.35);

            const secRad = echoBaseRad + scepRadBonus;
            const ringFx = Oh.createSpellParticle(
                "particles/econ/items/ember_spirit/ember_ti9/ember_ti9_flameguard_aoe.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(caster),
            );
            ParticleManager.SetParticleControl(ringFx, 0, landPos);
            ParticleManager.SetParticleControl(ringFx, 1, landPos);
            Tw.destroyTimedParticle(ringFx, echoDelay);

            Oh.burstFx({
                path: "particles/econ/items/ember_spirit/ember_spirit_ashes/ember_spirit_ashes_weapon_blur_ember.vpcf",
                pos: landPos,
                owner: caster,
            });

            // Blitz singe along travel path + primary explosion at destination
            const hitMap: Record<number, true | undefined> = {};
            const blastEnemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), landPos, radius, true);
            for (let i = 0; i < blastEnemies.length; i++) {
                const e = blastEnemies[i];
                const idx = Oh.entIdxOf(e);
                if (idx >= 0) hitMap[idx] = true;
                Oh.dealOverhaulSpellDamage(caster, e, this, dmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    e.AddNewModifier(caster, this, "modifier_ot_oh_ember_remnant_burn", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, burnDur),
                        dps: burnDps,
                    });
                }
            }

            const dRemX = landPos.x - origin.x;
            const dRemY = landPos.y - origin.y;
            const halfDist = math.sqrt(dRemX * dRemX + dRemY * dRemY) * 0.5;
            if (halfDist > 90) {
                const mid = Vector((origin.x + landPos.x) * 0.5, (origin.y + landPos.y) * 0.5, landPos.z);
                const pathEnemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), mid, halfDist + pathW + 15, true);
                const wSq = pathW * pathW;
                for (let i = 0; i < pathEnemies.length; i++) {
                    const e = pathEnemies[i];
                    const idx = Oh.entIdxOf(e);
                    if (idx >= 0 && hitMap[idx] === true) continue;
                    const ep = e.GetAbsOrigin();
                    if (Int.distSqPointToSeg(ep.x, ep.y, origin.x, origin.y, landPos.x, landPos.y) > wSq) {
                        continue;
                    }
                    Oh.dealOverhaulSpellDamage(caster, e, this, dmg * pathDmgMul, DamageTypes.MAGICAL);
                    if (!e.IsNull() && e.IsAlive()) {
                        e.AddNewModifier(caster, this, "modifier_ot_oh_ember_remnant_burn", {
                            duration: Tw.scaleEnemyDebuffDur(caster, e, burnDur),
                            dps: burnDps,
                        });
                    }
                }
            }

            Oh.scheduleOverhaulTimer(echoDelay, () => {
                if (caster.IsNull() || this.IsNull() || !Int.isCombatActive(caster)) return undefined;
                Oh.burstFx({
                    path: "particles/econ/items/ember_spirit/ember_spirit_ashes/ember_spirit_ashes_weapon_blur_overhead_ember.vpcf",
                    pos: landPos,
                    owner: caster,
                });
                Tw.getItemEventHub()?.emitCombatSound("Hero_EmberSpirit.FireRemnant.Explode", caster, 0.12, 3);
                const secEnemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), landPos, secRad, true);
                for (let i = 0; i < secEnemies.length; i++) {
                    const e = secEnemies[i];
                    Oh.dealOverhaulSpellDamage(caster, e, this, dmg * echoDmgMul, DamageTypes.MAGICAL);
                    if (!e.IsNull() && e.IsAlive()) {
                        e.AddNewModifier(caster, this, "modifier_ot_oh_ember_remnant_burn", {
                            duration: Tw.scaleEnemyDebuffDur(caster, e, burnDur),
                            dps: burnDps,
                        });
                    }
                }
                return undefined;
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_ember_remnant_burn")
    class modifier_ot_oh_ember_remnant_burn extends UnitAmountModifier {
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
            return "ember_spirit_fire_remnant";
        }
        GetEffectName(): string {
            return Oh.spellParticle("particles/econ/items/ember_spirit/ember_ti10_cache/ember_ti10_cache_offhand_flamelick.vpcf");
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        private readVals(params?: { dps?: number }): void {
            if (!Tw.IS_SRV) return;
            const dps = params?.dps ?? Oh.getOverhaulVal(this.GetAbility(), "ember_blazing_remnant", "burn_dps");
            this.setAmount(dps);
        }
        OnCreated(params?: { dps?: number }): void {
            super.OnCreated();
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            this.StartIntervalThink(0.5);
        }
        OnRefresh(params?: { dps?: number }): void {
            this.readVals(params);
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const caster = this.GetCaster();
            if (p === undefined || p.IsNull() || !p.IsAlive() || caster === undefined || caster.IsNull() || !Int.isCombatActive(caster)) {
                this.Destroy();
                return;
            }
            if (!p.IsMagicImmune()) {
                Oh.dealOverhaulSpellDamage(caster, p, this.GetAbility(), this.amount * 0.5, DamageTypes.MAGICAL);
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BF1.emberBurnFuncs ??= [ModifierFunction.TOOLTIP]);
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_ember_shard_intrinsic")
    class modifier_ot_oh_ember_shard_intrinsic extends BaseModifier {
        private creepKillCount = 0;
        private lastDeathBlastAt = -99;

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
            this.creepKillCount = 0;
            this.lastDeathBlastAt = -99;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.subscribeAnyDeath(p, this, this.onAnyDeath);
                hub.subscribeTarget(p, "ON_DEATH", this, this.onOwnerDeath, true);
            }
        }
        private refundCharge(ab: CDOTABaseAbility): void {
            const lvIdx = math.max(0, ab.GetLevel() - 1);
            if (
                typeof ab.GetMaxAbilityCharges === "function" &&
                typeof ab.GetCurrentAbilityCharges === "function" &&
                typeof ab.SetCurrentAbilityCharges === "function"
            ) {
                const maxC = ab.GetMaxAbilityCharges(lvIdx);
                const curC = ab.GetCurrentAbilityCharges();
                if (maxC > 0 && curC < maxC) {
                    ab.SetCurrentAbilityCharges(math.min(maxC, curC + 1));
                }
            }
        }
        private onOwnerDeath(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (
                p === undefined ||
                p.IsNull() ||
                ab === undefined ||
                ab.IsNull() ||
                ab.GetLevel() <= 0 ||
                Tw.isWeakIllusion(p) ||
                !Int.hasShard(p) ||
                !Oh.isActiveCombatOrFreePractice(p, true)
            ) {
                return;
            }
            const now = GameRules.GetGameTime();
            if (now - this.lastDeathBlastAt < 0.25) return;
            this.lastDeathBlastAt = now;

            const pos = p.GetAbsOrigin();
            const rad =
                Int.val(ab, "ember_blazing_remnant", "radius", 375) +
                (p.HasScepter() ? Int.val(ab, "ember_blazing_remnant", "aoe_radius", 100) : 0);
            const mult = Int.val(ab, "ember_blazing_remnant", "damage_multiplier", 1.0);
            const dmg = Oh.getOverhaulVal(ab, "ember_blazing_remnant", "damage") * mult;
            const burnDps = Oh.getOverhaulVal(ab, "ember_blazing_remnant", "burn_dps");
            const burnDur = Int.val(ab, "ember_blazing_remnant", "burn_duration", 3.5);
            Oh.burstFx({
                path: "particles/econ/items/ember_spirit/ember_spirit_ashes/ember_spirit_ashes_weapon_blur_ember.vpcf",
                pos,
                owner: p,
            });
            Tw.getItemEventHub()?.emitCombatSound("Hero_EmberSpirit.FireRemnant.Explode", p, 0.12, 3);
            const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), pos, rad, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                Oh.dealOverhaulSpellDamage(p, e, ab, dmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive() && !e.IsDebuffImmune()) {
                    e.AddNewModifier(p, ab, "modifier_ot_oh_ember_remnant_burn", {
                        duration: Tw.scaleEnemyDebuffDur(p, e, burnDur),
                        dps: burnDps,
                    });
                }
            }
        }
        private onAnyDeath(deadUnit: CDOTA_BaseNPC): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (
                p === undefined ||
                p.IsNull() ||
                ab === undefined ||
                ab.IsNull() ||
                ab.GetLevel() <= 0 ||
                Tw.isWeakIllusion(p) ||
                !Int.hasShard(p) ||
                !Oh.isActiveCombatOrFreePractice(p, true)
            ) {
                return;
            }
            if (deadUnit === p) return;

            // Nearby enemy death -> charge refund
            if (!p.IsAlive() || deadUnit.GetTeamNumber() === p.GetTeamNumber()) return;
            const pp = p.GetAbsOrigin();
            const dp = deadUnit.GetAbsOrigin();
            const killRad = Int.val(ab, "ember_blazing_remnant", "search_radius", 900);
            const dx = dp.x - pp.x;
            const dy = dp.y - pp.y;
            if (dx * dx + dy * dy > killRad * killRad) return;

            if (Oh.countsAsHeroForOverhaul(deadUnit, 1)) {
                this.refundCharge(ab);
            } else {
                const perCharge = math.max(1, math.floor(Int.val(ab, "ember_blazing_remnant", "shard_count", 4)));
                this.creepKillCount += 1;
                if (this.creepKillCount >= perCharge) {
                    this.creepKillCount = 0;
                    this.refundCharge(ab);
                }
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }

    // ------------------------------------------------------------------------
    // 12a. PUCK — `ot_puck_illusory_orb` (`puck_apex_orb`)
    //      Stage-2 Redesign: O(1) 1-Slot Phase Orb with same-button Recast-to-Jaunt (zero D-slot, AI-safe)
    // ------------------------------------------------------------------------

    @registerAbility("ot_puck_illusory_orb")
    class ot_puck_illusory_orb extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 320);
        }
        GetBehavior(): AbilityBehavior | Uint64 {
            const c = this.GetCaster();
            if (c !== undefined && !c.IsNull() && c.HasModifier("modifier_ot_oh_puck_orb_flight")) {
                return AbilityBehavior.NO_TARGET | AbilityBehavior.IMMEDIATE;
            }
            return AbilityBehavior.POINT;
        }
        GetManaCost(level: number): number {
            const c = this.GetCaster();
            if (c !== undefined && !c.IsNull() && c.HasModifier("modifier_ot_oh_puck_orb_flight")) {
                return 0;
            }
            return super.GetManaCost(level);
        }
        private detonatePhasePulse(
            caster: CDOTA_BaseNPC,
            pos: Vector,
            rad: number,
            apexDmg: number,
            blindPct: number,
            slowPct: number,
            blindDur: number,
        ): void {
            Oh.burstFx({
                path: "particles/econ/items/puck/puck_alliance_set/puck_illusory_orb_explode_aproset.vpcf",
                pos,
                owner: caster,
                extraPosCps: [3],
            });
            Oh.burstFx({
                path: "particles/econ/items/puck/puck_alliance_set/puck_illusory_orb_blink_out_aproset.vpcf",
                pos,
                owner: caster,
            });
            Tw.getItemEventHub()?.emitCombatSound("Hero_Puck.EtherealJaunt", caster, 0.12, 3);

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, rad, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                Oh.dealOverhaulSpellDamage(caster, e, this, apexDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    e.AddNewModifier(caster, this, "modifier_ot_oh_puck_orb_blind", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, blindDur),
                        bp: blindPct,
                        sp: slowPct,
                    });
                }
            }
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const abIdx = Oh.entIdxOf(this);

            // In-place same-button Recast-to-Jaunt while orb is in flight
            if (caster.HasModifier("modifier_ot_oh_puck_orb_flight")) {
                const rec = BF1.puckOrbByAb[abIdx];
                if (rec !== undefined && !rec.done) {
                    rec.done = true;
                    BF1.puckOrbByAb[abIdx] = undefined;
                    ProjectileManager.DestroyLinearProjectile(rec.projId);
                    const elapsed = math.max(0, GameRules.GetGameTime() - rec.startTime);
                    const traveled = math.min(rec.dist, elapsed * rec.speed);
                    const jauntPos = GetGroundPosition(
                        Vector(rec.ox + rec.ux * traveled, rec.oy + rec.uy * traveled, rec.oz),
                        caster,
                    );
                    if (!Int.isProjectedCast(caster)) {
                        ProjectileManager.ProjectileDodge(caster);
                        Int.safeDisplaceHero(caster, jauntPos, caster.GetAbsOrigin());
                    }
                    this.detonatePhasePulse(
                        caster,
                        jauntPos,
                        rec.rad,
                        rec.apexDmg,
                        rec.blindPct,
                        rec.slowPct,
                        rec.blindDur,
                    );
                    caster.RemoveModifierByName("modifier_ot_oh_puck_orb_flight");
                    const remCd = math.max(0.2, rec.fullCd - elapsed);
                    this.EndCooldown();
                    this.StartCooldown(remCd);
                } else {
                    caster.RemoveModifierByName("modifier_ot_oh_puck_orb_flight");
                }
                return;
            }

            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const dest = GetGroundPosition(Int.resolvePos(target, cursor, origin), caster);

            const radius = Int.sv(this, "radius", 320);
            const orbSpeed = math.max(400, Int.sv(this, "orb_speed", 900));
            const orbWidth = Int.sv(this, "width", 210);
            const dmg = Oh.special(this, "damage");
            const apexDmg = Oh.special(this, "apex_damage");
            const blindPct = Int.sv(this, "blind_pct", 35);
            const slowPct = Int.sv(this, "slow_pct", 25);
            const blindDur = Int.sv(this, "blind_duration", 2.5);

            const dx = dest.x - origin.x;
            const dy = dest.y - origin.y;
            const rawDist = math.sqrt(dx * dx + dy * dy);
            const fwd = caster.GetForwardVector();
            const ux = rawDist > 5 ? dx / rawDist : fwd.x;
            const uy = rawDist > 5 ? dy / rawDist : fwd.y;
            const travelDist = math.max(260, math.min(1150, rawDist > 5 ? rawDist : 750));
            const flightDur = travelDist / orbSpeed;
            const fullCd = math.max(0.5, this.GetEffectiveCooldown(math.max(0, this.GetLevel() - 1)));

            Tw.getItemEventHub()?.emitCombatSound("Hero_Puck.Illusory_Orb", caster, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/puck/puck_alliance_set/puck_illusory_orb_launch_aproset.vpcf",
                pos: origin,
                owner: caster,
                extraPosCps: [3],
            });

            const projId = ProjectileManager.CreateLinearProjectile({
                Ability: this,
                EffectName: Oh.spellParticle(
                    "particles/econ/items/puck/puck_alliance_set/puck_illusory_orb_aproset_linear_projectile.vpcf",
                ),
                vSpawnOrigin: Vector(origin.x, origin.y, origin.z + 64),
                fDistance: travelDist,
                fStartRadius: orbWidth,
                fEndRadius: orbWidth,
                Source: caster,
                bHasFrontalCone: false,
                iUnitTargetTeam: UnitTargetTeam.ENEMY,
                iUnitTargetFlags: UnitTargetFlags.NONE,
                iUnitTargetType: UnitTargetType.HERO + UnitTargetType.BASIC,
                fExpireTime: GameRules.GetGameTime() + flightDur + 0.5,
                vVelocity: Vector(ux * orbSpeed, uy * orbSpeed, 0),
                bProvidesVision: false,
                ExtraData: {
                    dmg,
                    apex: apexDmg,
                    rad: radius,
                    bp: blindPct,
                    sp: slowPct,
                    bdur: blindDur,
                    abIdx,
                },
            });

            if (abIdx >= 0 && !Int.isProjectedCast(caster)) {
                BF1.puckOrbByAb[abIdx] = {
                    projId,
                    ox: origin.x,
                    oy: origin.y,
                    oz: origin.z,
                    ux,
                    uy,
                    speed: orbSpeed,
                    dist: travelDist,
                    startTime: GameRules.GetGameTime(),
                    fullCd,
                    rad: radius,
                    apexDmg,
                    blindPct,
                    slowPct,
                    blindDur,
                    done: false,
                };
                caster.AddNewModifier(caster, this, "modifier_ot_oh_puck_orb_flight", {
                    duration: flightDur + 0.1,
                    abIdx,
                });
                // Enable instant same-button recast after a 0.12s anti-double-tap guard
                this.EndCooldown();
                this.StartCooldown(0.12);
            }
        }
        OnProjectileHit_ExtraData(
            target: CDOTA_BaseNPC | undefined,
            location: Vector,
            extraData: {
                dmg?: number;
                apex?: number;
                rad?: number;
                bp?: number;
                sp?: number;
                bdur?: number;
                abIdx?: number;
            },
        ): boolean {
            if (!Tw.IS_SRV) return false;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || !Int.isCombatActive(caster)) return true;
            const blindPct = extraData?.bp ?? Int.sv(this, "blind_pct", 35);
            const slowPct = extraData?.sp ?? Int.sv(this, "slow_pct", 25);
            const blindDur = extraData?.bdur ?? Int.sv(this, "blind_duration", 2.5);

            if (target !== undefined) {
                if (target.IsNull() || !target.IsAlive() || target.IsInvulnerable() || target.IsMagicImmune()) {
                    return false;
                }
                const dmg = extraData?.dmg ?? Oh.special(this, "damage");
                Oh.dealOverhaulSpellDamage(caster, target, this, dmg, DamageTypes.MAGICAL);
                if (!target.IsNull() && target.IsAlive() && !target.IsDebuffImmune()) {
                    target.AddNewModifier(caster, this, "modifier_ot_oh_puck_orb_blind", {
                        duration: Tw.scaleEnemyDebuffDur(caster, target, blindDur),
                        bp: blindPct,
                        sp: slowPct,
                    });
                }
                return false;
            }

            // Orb expired without recast: detonate Apex Phase-Pulse cleanly (AI never suicides!)
            const abIdx = extraData?.abIdx ?? Oh.entIdxOf(this);
            const rec = abIdx >= 0 ? BF1.puckOrbByAb[abIdx] : undefined;
            if (rec !== undefined) {
                if (rec.done) return true;
                rec.done = true;
                BF1.puckOrbByAb[abIdx] = undefined;
            }
            const apexPos = GetGroundPosition(location, caster);
            const rad = extraData?.rad ?? Int.sv(this, "radius", 320);
            const apexDmg = extraData?.apex ?? Oh.special(this, "apex_damage");
            this.detonatePhasePulse(caster, apexPos, rad, apexDmg, blindPct, slowPct, blindDur);
            if (caster.HasModifier("modifier_ot_oh_puck_orb_flight")) {
                caster.RemoveModifierByName("modifier_ot_oh_puck_orb_flight");
            }
            if (rec !== undefined) {
                const elapsed = math.max(0, GameRules.GetGameTime() - rec.startTime);
                const remCd = math.max(0.2, rec.fullCd - elapsed);
                this.EndCooldown();
                this.StartCooldown(remCd);
            }
            return true;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_puck_orb_flight")
    class modifier_ot_oh_puck_orb_flight extends BaseModifier {
        private abIdx = -1;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params?: { abIdx?: number }): void {
            if (!Tw.IS_SRV) return;
            this.abIdx = params?.abIdx ?? -1;
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV || this.abIdx < 0) return;
            const rec = BF1.puckOrbByAb[this.abIdx];
            if (rec !== undefined && !rec.done) {
                rec.done = true;
                BF1.puckOrbByAb[this.abIdx] = undefined;
                const ab = this.GetAbility();
                if (ab !== undefined && !ab.IsNull()) {
                    const elapsed = math.max(0, GameRules.GetGameTime() - rec.startTime);
                    const remCd = math.max(0.2, rec.fullCd - elapsed);
                    ab.EndCooldown();
                    ab.StartCooldown(remCd);
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_puck_orb_blind")
    class modifier_ot_oh_puck_orb_blind extends BaseModifier {
        private blindPct = 35;
        private slowPct = 25;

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
            return "puck_illusory_orb";
        }
        private readVals(params?: { bp?: number; sp?: number }): void {
            const ab = this.GetAbility();
            this.blindPct = params?.bp ?? Int.val(ab, "puck_apex_orb", "blind_pct", 35);
            this.slowPct = params?.sp ?? Int.val(ab, "puck_apex_orb", "slow_pct", 25);
        }
        OnCreated(params?: { bp?: number; sp?: number }): void {
            this.readVals(params);
        }
        OnRefresh(params?: { bp?: number; sp?: number }): void {
            this.readVals(params);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BF1.puckBlindFuncs ??= [
                ModifierFunction.MISS_PERCENTAGE,
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierMiss_Percentage(): number {
            return this.blindPct;
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.slowPct;
        }
        OnTooltip(): number {
            return this.blindPct;
        }
    }

    // ------------------------------------------------------------------------
    // 12b. PUCK — `ot_puck_phase_shift` (`puck_fae_phase`)
    //      Stage-2 Redesign: 0 Hz Dimensional Slip (invuln mobile dodge, emergence CD shave + volley, Shard)
    // ------------------------------------------------------------------------

    @registerAbility("ot_puck_phase_shift")
    class ot_puck_phase_shift extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_oh_puck_shard_intrinsic";
        }
        GetAOERadius(): number {
            return Int.sv(this, "radius", 550);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const duration = Int.sv(this, "duration", 0.6);

            ProjectileManager.ProjectileDodge(anchor);
            Tw.getItemEventHub()?.emitCombatSound("Hero_Puck.Phase_Shift", anchor, 0.15, 2);
            anchor.AddNewModifier(caster, this, "modifier_ot_oh_puck_fae_phase", { duration });
        }
        OnProjectileHit_ExtraData(
            target: CDOTA_BaseNPC | undefined,
            location: Vector,
            extraData: { dmg?: number; sp?: number; sdur?: number },
        ): boolean {
            if (!Tw.IS_SRV || target === undefined || target.IsNull() || !target.IsAlive()) return true;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || !Int.isCombatActive(caster)) return true;
            if (target.IsMagicImmune() || target.IsDebuffImmune()) return true;

            const dmg = extraData?.dmg ?? Oh.special(this, "bolt_damage");
            const slowPct = extraData?.sp ?? Int.sv(this, "slow_pct", 25);
            const slowDur = extraData?.sdur ?? Int.sv(this, "slow_duration", 1.5);

            Oh.burstFx({
                path: "particles/econ/items/puck/puck_alliance_set/puck_base_attack_explosion_aproset.vpcf",
                pos: location,
                owner: caster,
                extraPosCps: [3],
            });
            Oh.dealOverhaulSpellDamage(caster, target, this, dmg, DamageTypes.MAGICAL);
            if (!target.IsNull() && target.IsAlive()) {
                Oh.applyGenericMsSlow(target, caster, this, slowPct, slowDur);
            }
            return true;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_puck_fae_phase")
    class modifier_ot_oh_puck_fae_phase extends BaseModifier {
        private glideMsPct = 25;
        private emerging = false;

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
            return "puck_phase_shift";
        }
        GetEffectName(): string {
            return Oh.spellParticle("particles/econ/items/puck/puck_alliance_set/puck_dreamcoil_waves_aproset.vpcf");
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        private readVals(): void {
            this.glideMsPct = Int.val(this.GetAbility(), "puck_fae_phase", "bonus_ms_pct", 25);
        }
        OnCreated(): void {
            this.emerging = false;
            this.readVals();
        }
        OnRefresh(): void {
            this.emerging = false;
            this.readVals();
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            if (this.emerging) return {};
            return (BF1.puckPhaseStates ??= {
                [ModifierState.INVULNERABLE]: true,
                [ModifierState.UNTARGETABLE]: true,
                [ModifierState.NO_UNIT_COLLISION]: true,
                [ModifierState.DISARMED]: true,
            });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BF1.puckPhaseFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return this.glideMsPct;
        }
        OnTooltip(): number {
            return this.glideMsPct;
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            this.emerging = true;
            const p = this.GetParent();
            const caster = this.GetCaster() ?? p;
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || !p.IsAlive() || caster.IsNull() || !Int.isCombatActive(caster)) {
                return;
            }

            const pos = p.GetAbsOrigin();
            const rad = Int.val(ab, "puck_fae_phase", "radius", 550);
            const pushRad = Int.val(ab, "puck_fae_phase", "burst_radius", 280);
            const kbDist = Int.val(ab, "puck_fae_phase", "knockback_dist", 150);
            const targetCount = math.max(1, math.floor(Int.val(ab, "puck_fae_phase", "target_count", 3)));
            const boltDmg = Oh.getOverhaulVal(ab, "puck_fae_phase", "bolt_damage");
            const slowPct = Int.val(ab, "puck_fae_phase", "slow_pct", 25);
            const slowDur = Int.val(ab, "puck_fae_phase", "slow_duration", 1.5);
            const cdShave = Int.val(ab, "puck_fae_phase", "cd_shave_sec", 0.6);

            // Shave basic ability cooldowns (Illusory Orb, Waning Rift, or OMG basic abilities)
            Int.shaveBasicCooldowns(p, ab, cdShave, 0);

            // Push melee threats away on emergence
            const closeFoes = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, pushRad, true);
            for (let i = 0; i < closeFoes.length; i++) {
                Int.knockbackEnemy(caster, ab, closeFoes[i], pos.x, pos.y, pos.z, kbDist, 0.22, 16);
            }

            // Aghanim's Shard: upgrade emergence into real PerformAttack strikes vs all foes in attack_range + 200
            if (Int.hasShard(p)) {
                const shardBonusRange = Int.val(ab, "puck_fae_phase", "bonus_attack_range", 200);
                const atkRange = math.max(rad, p.Script_GetAttackRange() + shardBonusRange);
                Oh.scheduleOverhaulTimer(0.01, () => {
                    if (p.IsNull() || !p.IsAlive() || !Int.isCombatActive(p)) return undefined;
                    const livePos = p.GetAbsOrigin();
                    const atkFoes = Oh.queryOverhaulEnemies(p.GetTeamNumber(), livePos, atkRange, false, true);
                    for (let i = 0; i < atkFoes.length; i++) {
                        Oh.fireGuardedAttack(p, atkFoes[i], PROC_BIT_PUCK_SHARD, true, 100, true);
                    }
                    return undefined;
                });
                return;
            }

            // Non-Shard: fire Fae Shimmer tracking bolts
            if (ab === undefined || ab.IsNull()) return;
            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, rad, true);
            const picks = Int.pickPriorityEnemies(enemies, pos.x, pos.y, targetCount);
            const srcLoc = Vector(pos.x, pos.y, pos.z + 72);
            for (let i = 0; i < picks.length; i++) {
                ProjectileManager.CreateTrackingProjectile({
                    Target: picks[i],
                    Source: p,
                    Ability: ab,
                    EffectName: Oh.spellParticle(
                        "particles/econ/items/puck/puck_alliance_set/puck_base_attack_aproset.vpcf",
                    ),
                    iMoveSpeed: 1450,
                    bDodgeable: false,
                    bProvidesVision: false,
                    vSourceLoc: srcLoc,
                    ExtraData: {
                        dmg: boltDmg,
                        sp: slowPct,
                        sdur: slowDur,
                    },
                });
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_puck_shard_intrinsic")
    class modifier_ot_oh_puck_shard_intrinsic extends BaseModifier {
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
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                Tw.getItemEventHub()?.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onOwnerAttack, true);
            }
        }
        private onOwnerAttack(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                !Int.hasShard(p) ||
                p.PassivesDisabled() ||
                Tw.isWeakIllusion(p) ||
                ab === undefined ||
                ab.IsNull() ||
                ab.GetLevel() <= 0 ||
                params.target.GetTeamNumber() === p.GetTeamNumber() ||
                params.target.IsBuilding() ||
                !params.target.IsAlive() ||
                params.target.IsMagicImmune() ||
                params.target.IsDebuffImmune()
            ) {
                return;
            }
            const bonusDmg = Oh.getOverhaulVal(ab, "puck_fae_phase", "shard_bonus_damage");
            if (bonusDmg > 0) {
                Oh.dealOverhaulSpellDamage(p, params.target, ab, bonusDmg, DamageTypes.MAGICAL);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }
}

// ============================================================================
// GROUP 5: Bloodseeker (`ot_bloodseeker_blood_mist` Keep+Fix: 2 Hz, Hysteresis, Leak Fix)
// ============================================================================

function registerBatchF1Group5(): void {
    // ------------------------------------------------------------------------
    // 10. BLOODSEEKER (`CM059`) — `ot_bloodseeker_blood_mist` (`bloodseeker_blood_mist_scepter`)
    //     Keep+Fix: 0-shield destroy, ai_on/off/stop hysteresis, 2 Hz tick, AddParticle + 1SHOT pulse
    // ------------------------------------------------------------------------

    @registerAbility("ot_bloodseeker_blood_mist")
    class ot_bloodseeker_blood_mist extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 450);
        }
        GetIntrinsicModifierName(): string {
            return "modifier_ot_oh_blood_mist_intrinsic";
        }
        OnToggle(): void {
            // Pure hidden passive in 4+2; Blood Mist triggers via O(1) combat events with hysteresis.
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_blood_mist_barrier")
    class modifier_ot_oh_blood_mist_barrier extends AbilityBarrier {
        private cap = 0;
        private decayPerTick = 0;

        IsBuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            return "bloodseeker_blood_mist";
        }
        public addBarrierAmount(amount: number): void {
            if (!Tw.IS_SRV || amount <= 0 || this.cap <= 0) return;
            this.setBarrier(math.min(this.cap, this.amount + amount));
        }
        OnCreated(params?: { shield?: number; cap?: number; decay?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.cap = params?.cap ?? 0;
            this.decayPerTick = params?.decay ?? 0;
            const shield = params?.shield ?? 0;
            if (shield <= 0 || this.cap <= 0) {
                this.Destroy();
                return;
            }
            this.addBarrierAmount(shield);
            this.StartIntervalThink(0.5);
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !p.IsAlive() || !Oh.isActiveCombatOrFreePractice(p) || this.amount <= 0) {
                this.Destroy();
                return;
            }
            const next = this.amount - this.decayPerTick;
            if (next <= 0) {
                this.setBarrier(0);
                return;
            }
            this.setBarrier(next);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BF1.bloodMistBarrierFuncs ??= [ModifierFunction.INCOMING_DAMAGE_CONSTANT]);
        }
    }

    const creditBloodMistOverheal = (
        target: CDOTA_BaseNPC,
        overflow: number,
        _inflictorIndex: number,
        targetMaxHp: number,
    ): void => {
        if (overflow <= 0 || !Oh.isActiveCombatOrFreePractice(target)) return;
        let carrier = BF1.bloodMistCarriers[Oh.entIdxOf(target)];
        if (carrier !== target) {
            carrier = undefined;
            for (const [k, ent] of pairs(BF1.bloodMistCarriers)) {
                if (!ent || ent.IsNull()) {
                    BF1.bloodMistCarriers[k] = undefined;
                } else if (ent.GetTeamNumber() === target.GetTeamNumber() && Oh.resolveTangibleAllyAnchor(ent) === target) {
                    const source = ent.FindAbilityByName("ot_bloodseeker_blood_mist");
                    if (source && !source.IsNull() && source.GetLevel() > 0 && source.IsActivated()) {
                        carrier = ent;
                        break;
                    }
                }
            }
        }
        if (!carrier || carrier.PassivesDisabled()) return;
        const ab = carrier.FindAbilityByName("ot_bloodseeker_blood_mist");
        if (!ab || ab.IsNull() || ab.GetLevel() <= 0 || !ab.IsActivated()) return;
        const anchor = Oh.resolveTangibleAllyAnchor(carrier);
        if (anchor.IsNull() || !anchor.IsAlive()) return;
        const existing = anchor.FindModifierByName("modifier_ot_oh_blood_mist_barrier") as
            | modifier_ot_oh_blood_mist_barrier
            | undefined;
        if (existing !== undefined && !existing.IsNull()) {
            existing.addBarrierAmount(overflow);
            return;
        }
        const maxHp = anchor === target ? targetMaxHp : anchor.GetMaxHealth();
        const cap = maxHp * Oh.getOverhaulVal(ab, "bloodseeker_blood_mist_scepter", "max_barrier_pct") * 0.01;
        if (cap <= 0) return;
        anchor.AddNewModifier(carrier, ab, "modifier_ot_oh_blood_mist_barrier", {
            shield: overflow,
            cap,
            decay: maxHp * Oh.getOverhaulVal(ab, "bloodseeker_blood_mist_scepter", "barrier_decay_pct") * 0.01 * 0.5,
        });
    };

    @registerModifier(MOD_FILE, "modifier_ot_oh_blood_mist_slow")
    class modifier_ot_oh_blood_mist_slow extends UnitAmountModifier {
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
            return "bloodseeker_blood_mist";
        }
        OnCreated(params?: { slow?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            const s = params?.slow ?? Int.val(this.GetAbility(), "bloodseeker_blood_mist_scepter", "movement_slow", 30);
            this.setAmount(s);
        }
        OnRefresh(params?: { slow?: number }): void {
            if (!Tw.IS_SRV) return;
            const s = params?.slow ?? Int.val(this.GetAbility(), "bloodseeker_blood_mist_scepter", "movement_slow", 30);
            this.setAmount(math.max(this.amount, s));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BF1.bloodMistSlowFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_blood_mist_active")
    class modifier_ot_oh_blood_mist_active extends BaseModifier {
        private radius = 450;
        private tickDamage = 0;
        private slowPct = 30;
        private maxHp = 1;
        private stopFraction = 0.2;
        private selfBudget = 0;
        private tickCount = 0;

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
            return "bloodseeker_blood_mist";
        }
        private readVals(): void {
            const ab = this.GetAbility();
            const p = this.GetParent();
            this.radius = math.max(150, Oh.getOverhaulVal(ab, "bloodseeker_blood_mist_scepter", "radius"));
            this.slowPct = Oh.getOverhaulVal(ab, "bloodseeker_blood_mist_scepter", "movement_slow");
            this.maxHp = math.max(1, p.GetMaxHealth());
            // 2 Hz (0.5s) tick preserves exact max_hp_dps_pct DPS at half the query frequency
            this.tickDamage = this.maxHp * Oh.getOverhaulVal(ab, "bloodseeker_blood_mist_scepter", "max_hp_dps_pct") * 0.01 * 0.5;
            this.stopFraction = Oh.getOverhaulVal(ab, "bloodseeker_blood_mist_scepter", "stop_hp_pct") * 0.01;
            this.selfBudget = p.GetHealth() - this.maxHp * this.stopFraction;
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.readVals();
            this.tickCount = 0;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const coreFx = Oh.createSpellParticle(
                    "particles/econ/items/bloodseeker/bloodseeker_crownfall_immortal/bloodseeker_crownfall_immortal_rupture_lvb.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControlEnt(coreFx, 7, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                ParticleManager.SetParticleControlEnt(coreFx, 10, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                ParticleManager.SetParticleControlEnt(coreFx, 11, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                this.AddParticle(coreFx, false, false, -1, false, false);

                const mistFx = Oh.createSpellParticle(
                    "particles/econ/events/fall_2022/radiance/radiance_owner_black_fall2022.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                this.AddParticle(mistFx, false, false, -1, false, false);

                Tw.getItemEventHub()?.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onSelfTakeDamage, true);
            }
            this.StartIntervalThink(0.5);
        }
        private onSelfTakeDamage(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !p.IsAlive()) {
                this.Destroy();
                return;
            }
            const curHpPct = p.GetHealth() / math.max(1, this.maxHp);
            if (curHpPct <= this.stopFraction) {
                this.Destroy();
            }
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.readVals();
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const caster = this.GetCaster() ?? p;
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || !p.IsAlive() || caster.IsNull() || !Oh.isActiveCombatOrFreePractice(p)) {
                this.Destroy();
                return;
            }
            const hp = Oh.getCachedVitalFraction(p);
            if (hp !== undefined) this.selfBudget = (hp - this.stopFraction) * this.maxHp;
            if (this.selfBudget <= 0) {
                this.Destroy();
                return;
            }
            const tickDmg = this.tickDamage;
            const pos = p.GetAbsOrigin();
            const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), pos, this.radius, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                Oh.dealOverhaulSpellDamage(caster, e, ab, tickDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    e.AddNewModifier(caster, ab, "modifier_ot_oh_blood_mist_slow", {
                        duration: 0.85,
                        slow: this.slowPct,
                    });
                }
            }

            // 1SHOT periodic pulse ring every 1.0s (2 ticks) — zero looping particle leak!
            this.tickCount += 1;
            if (this.tickCount % 2 === 0 && enemies.length > 0) {
                Oh.burstFx({
                    path: "particles/econ/items/bloodseeker/2022_taunt/bloodseeker_taunt_ice_scratch.vpcf",
                    pos,
                    owner: caster,
                    extraPosCps: [2, 3, 4, 5, 10, 11],
                });
            }

            if (!p.IsDebuffImmune() && !p.IsMagicImmune() && tickDmg > 0) {
                const dealt = Tw.dealNoSpellAmpItemDamage(
                    p,
                    p,
                    ab,
                    tickDmg,
                    DamageTypes.MAGICAL,
                    undefined,
                    DamageFlag.HPLOSS | DamageFlag.NON_LETHAL | DamageFlag.NO_SPELL_LIFESTEAL,
                );
                this.selfBudget -= dealt;
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_blood_mist_intrinsic")
    class modifier_ot_oh_blood_mist_intrinsic extends BaseModifier {
        private aiOnFraction = 0.38;
        private aiOffFraction = 0.22;
        private auraDuration = 5.0;
        private trackedEntIdx = -1;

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
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                this.OnRefresh();
                this.trackedEntIdx = Oh.entIdxOf(p);
                if (this.trackedEntIdx >= 0) {
                    BF1.bloodMistCarriers[this.trackedEntIdx] = p;
                    OverhaulHooks.onBloodMistOverheal = creditBloodMistOverheal;
                }
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onAbilityTrigger, true);
                    hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackTrigger, true);
                }
            }
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            const onPct = Oh.getOverhaulVal(ab, "bloodseeker_blood_mist_scepter", "ai_on_hp_pct");
            const offPct = Oh.getOverhaulVal(ab, "bloodseeker_blood_mist_scepter", "ai_off_hp_pct");
            this.aiOnFraction = (onPct > 0 ? onPct : 38) * 0.01;
            this.aiOffFraction = (offPct > 0 ? offPct : 22) * 0.01;
            const dur = Oh.getOverhaulVal(ab, "bloodseeker_blood_mist_scepter", "duration");
            this.auraDuration = dur > 0 ? dur : 5.0;
        }
        private tryActivateBloodMist(p: CDOTA_BaseNPC): void {
            const ab = this.GetAbility();
            if (
                p.IsNull() ||
                !p.IsAlive() ||
                p.PassivesDisabled() ||
                Tw.isWeakIllusion(p) ||
                ab === undefined ||
                ab.IsNull() ||
                ab.GetLevel() <= 0 ||
                !ab.IsActivated() ||
                !Oh.isActiveCombatOrFreePractice(p)
            ) {
                return;
            }
            const hpPct = Oh.getCachedVitalFraction(p) ?? p.GetHealth() / math.max(1, p.GetMaxHealth());
            const wasActive = p.HasModifier("modifier_ot_oh_blood_mist_active");
            // Hysteresis: require >= ai_on_hp_pct (38%) to ignite, > ai_off_hp_pct (22%) to sustain refresh
            if (wasActive ? hpPct <= this.aiOffFraction : hpPct < this.aiOnFraction) {
                return;
            }
            p.AddNewModifier(p, ab, "modifier_ot_oh_blood_mist_active", { duration: this.auraDuration });
            if (!wasActive) {
                Oh.burstFx({
                    path: "particles/econ/items/bloodseeker/2022_taunt/bloodseeker_taunt_ice_scratcha.vpcf",
                    pos: p.GetAbsOrigin(),
                    owner: p,
                    extraPosCps: [10, 11],
                });
                Tw.getItemEventHub()?.emitCombatSound("Hero_Bloodseeker.BloodMist", p, 0.2, 2);
            }
        }
        private onAbilityTrigger(params: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
            if (params.ability.IsItem() || params.ability === this.GetAbility()) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) this.tryActivateBloodMist(p);
        }
        private onAttackTrigger(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || params.target.GetTeamNumber() === p.GetTeamNumber()) return;
            this.tryActivateBloodMist(p);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
            if (this.trackedEntIdx >= 0 && BF1.bloodMistCarriers[this.trackedEntIdx] === this.GetParent()) {
                BF1.bloodMistCarriers[this.trackedEntIdx] = undefined;
                if (next(BF1.bloodMistCarriers)[0] === undefined) OverhaulHooks.onBloodMistOverheal = undefined;
            }
        }
    }
}

registerBatchF1Group1a();
registerBatchF1Group1b();
registerBatchF1Group2a();
registerBatchF1Group2b();
registerBatchF1Group2c();
registerBatchF1Group3a();
registerBatchF1Group3b();
registerBatchF1Group4();
registerBatchF1Group5();

Oh.registerIntrinsicOverhaulHook("omniknight_guardian_angel", "modifier_ot_overhaul_omni_guardian_hook");
