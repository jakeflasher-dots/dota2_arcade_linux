/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports, `0` `try-finally`, `0` monkey-patches)
 * Wave 3+4 Polished & Redesigned Non-Innate Hero Abilities (`19` Specs across 8 scoped registration groups):
 *  - Group 1a (`3`): Centaur (`ot_centaur_stampede`), Bloodseeker (`ot_bloodseeker_thirst`, `ot_bloodseeker_bloodrage`)
 *  - Group 1b (`2`): Lion (`ot_lion_mana_drain`), Arc Warden (`ot_arc_warden_magnetic_field`)
 *  - Group 2  (`3`): Hoodwink (`ot_hoodwink_scurry`), Sniper (`ot_sniper_take_aim`), Slardar Q (`ot_slardar_sprint`)
 *  - Group 2b (`2`): Slardar W (`ot_slardar_slithereen_crush`), Slardar R (`ot_slardar_amplify_damage`)
 *  - Group 3a (`3`): Undying (`ot_undying_decay`), Night Stalker (`ot_night_stalker_darkness`), Marci (`ot_marci_bodyguard`)
 *  - Group 3b (`2`): Dark Seer (`ot_dark_seer_surge`), Wisp (`ot_wisp_overcharge`)
 *  - Group 4a (`2`): Shadow Fiend (`ot_nevermore_frenzy`), Clinkz (`ot_clinkz_strafe`)
 *  - Group 4b (`2`): Sven (`ot_sven_gods_strength`), Brewmaster (`ot_brewmaster_drunken_brawler`)
 */

import { HealCredit } from "../../shared/health_credit";
import { UnitAmountModifier } from "../../shared/amount_modifier";
import { AbilityBarrier } from "./ability_barrier";
import { packTransmitterNumbers, unpackNumbers } from "../../shared/number_wire";
import { setPfxControlEntHitloc } from "../../modifiers/particle_bindings";
import {
    BaseAbility,
    BaseModifier,
    BaseModifierMotionHorizontal,
    registerAbility,
    registerModifier,
} from "../../lib/dota_ts_adapter";
import * as Tw from "../../items/ot_timewarped_common";
import * as Oh from "./ot_overhaul_common";

const MOD_FILE = "units/abilities/ot_overhaul_redistributed.lua";

interface SlardarPuddleRec {
    id: number;
    team: DotaTeam;
    x: number;
    y: number;
    rSq: number;
    expiresAt: number;
    isWR: boolean;
}

const RD = {
    registered: false,
    inCounter: false,
    nextPuddleId: 1,
    slardarPuddles: [] as SlardarPuddleRec[],
    arcDisarmStampByEnt: {} as Record<number, number | undefined>,
    tooltipOnlyFuncs: undefined as ModifierFunction[] | undefined,
    slowTooltipFuncs: undefined as ModifierFunction[] | undefined,
    armorTooltipFuncs: undefined as ModifierFunction[] | undefined,
    shredDualFuncs: undefined as ModifierFunction[] | undefined,
    mrTooltipFuncs: undefined as ModifierFunction[] | undefined,
    soakFuncs: undefined as ModifierFunction[] | undefined,
    hazeFuncs: undefined as ModifierFunction[] | undefined,
    hazeStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    phasedSlowImmFuncs: undefined as ModifierFunction[] | undefined,
    phasedStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    flyingStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    trueStrikeStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    canopyFuncs: undefined as ModifierFunction[] | undefined,
    witherFuncs: undefined as ModifierFunction[] | undefined,
    terrorFuncs: undefined as ModifierFunction[] | undefined,
    terrorStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    shardWardFuncs: undefined as ModifierFunction[] | undefined,
    shardWardStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    barrierFuncs: undefined as ModifierFunction[] | undefined,
    voidDebuffFuncs: undefined as ModifierFunction[] | undefined,
    slowImmFuncs: undefined as ModifierFunction[] | undefined,
    thinkerStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
};

if (Tw.IS_SRV) {
    Oh.registerRoundCleanupCallback("redistributed", () => {
        RD.inCounter = false;
        RD.slardarPuddles.length = 0;
        RD.arcDisarmStampByEnt = {};
    });
}

const Int = {
    sv(ab: CDOTABaseAbility | undefined, key: string, fb: number): number {
        if (ab === undefined || ab.IsNull()) return fb;
        const v = Oh.special(ab, key);
        return typeof v === "number" && v > 0 ? v : fb;
    },

    fxOwner(u: CDOTA_BaseNPC | undefined): CDOTA_BaseNPC | undefined {
        if (u === undefined || u.IsNull()) return undefined;
        return Oh.resolveIllusionOwnerHero(u) ?? u;
    },

    isCombatActive(u: CDOTA_BaseNPC | undefined): boolean {
        if (!Tw.IS_SRV || u === undefined || u.IsNull()) return false;
        return Oh.isActiveCombatOrFreePractice(Oh.resolveTangibleAllyAnchor(u), true);
    },

    playSfx(soundName: string, emitter: CDOTA_BaseNPC | undefined, minIntervalSec = 0.12, maxPerTick = 3): void {
        if (!Tw.IS_SRV || emitter === undefined || emitter.IsNull()) return;
        const hub = Tw.getItemEventHub();
        if (hub !== undefined) hub.emitCombatSound(soundName, emitter, minIntervalSec, maxPerTick);
    },

    hasScepter(caster: CDOTA_BaseNPC | undefined): boolean {
        if (caster === undefined || caster.IsNull()) return false;
        if (caster.HasScepter() || caster.HasModifier("modifier_item_ultimate_scepter_consumed")) return true;
        if (!Tw.IS_SRV) return false;
        const anchor = Oh.resolveTangibleAllyAnchor(caster);
        return (
            anchor !== caster &&
            !anchor.IsNull() &&
            (anchor.HasScepter() || anchor.HasModifier("modifier_item_ultimate_scepter_consumed"))
        );
    },

    hasShard(caster: CDOTA_BaseNPC | undefined): boolean {
        if (caster === undefined || caster.IsNull()) return false;
        if (caster.HasModifier("modifier_item_aghanims_shard")) return true;
        if (!Tw.IS_SRV) return false;
        const anchor = Oh.resolveTangibleAllyAnchor(caster);
        return anchor !== caster && !anchor.IsNull() && anchor.HasModifier("modifier_item_aghanims_shard");
    },

    isGenuineSpell(ab: CDOTABaseAbility | undefined, excludeAb?: CDOTABaseAbility): boolean {
        if (ab === undefined || ab.IsNull() || ab === excludeAb) return false;
        if (ab.IsItem() || ab.IsToggle() || ab.IsPassive()) return false;
        return Tw.SKIP_CAST_ABS[ab.GetAbilityName()] !== true;
    },

    shaveOtherBasicCooldowns(
        unit: CDOTA_BaseNPC,
        excludeAb: CDOTABaseAbility | undefined,
        flatSec: number,
        resetAll = false,
    ): void {
        if (!Tw.IS_SRV || unit.IsNull()) return;
        const excludeNm = excludeAb !== undefined && !excludeAb.IsNull() ? excludeAb.GetAbilityName() : "";
        const abCnt = math.min(24, unit.GetAbilityCount());
        for (let i = 0; i < abCnt; i++) {
            const ab = unit.GetAbilityByIndex(i);
            if (
                ab === undefined ||
                ab.IsNull() ||
                ab === excludeAb ||
                (excludeNm !== "" && ab.GetAbilityName() === excludeNm) ||
                ab.GetLevel() <= 0 ||
                ab.IsHidden() ||
                !ab.IsActivated() ||
                ab.IsPassive() ||
                ab.IsToggle() ||
                ab.GetAbilityType() === AbilityTypes.ULTIMATE
            ) {
                continue;
            }
            const lvIdx = math.max(0, ab.GetLevel() - 1);
            const maxC = typeof ab.GetMaxAbilityCharges === "function" ? ab.GetMaxAbilityCharges(lvIdx) : 0;
            if (maxC > 1) {
                if (resetAll && typeof ab.SetCurrentAbilityCharges === "function") {
                    ab.SetCurrentAbilityCharges(maxC);
                }
                continue;
            }
            const rem = ab.GetCooldownTimeRemaining();
            if (rem > 0.05) {
                ab.EndCooldown();
                if (!resetAll) {
                    const nextRem = math.max(0, rem - flatSec);
                    if (nextRem > 0.05) ab.StartCooldown(nextRem);
                }
            }
        }
    },

    shaveSingleCooldownPct(ab: CDOTABaseAbility | undefined, pct: number): void {
        if (!Tw.IS_SRV || ab === undefined || ab.IsNull() || pct <= 0) return;
        const lvIdx = math.max(0, ab.GetLevel() - 1);
        if (typeof ab.GetMaxAbilityCharges === "function" && ab.GetMaxAbilityCharges(lvIdx) > 0) {
            return;
        }
        const rem = ab.GetCooldownTimeRemaining();
        if (rem <= 0.08) return;
        const nextRem = rem * math.max(0, 1.0 - pct * 0.01);
        ab.EndCooldown();
        if (nextRem > 0.05) ab.StartCooldown(nextRem);
    },

    resolveCastCenter(
        caster: CDOTA_BaseNPC,
        origin: Vector,
        target: CDOTA_BaseNPC | undefined,
        cursor: Vector,
        fallbackSearchRad = 900,
    ): Vector {
        if (target !== undefined && !target.IsNull() && target.IsAlive()) {
            return GetGroundPosition(target.GetAbsOrigin(), caster);
        }
        if (cursor.x !== 0 || cursor.y !== 0) {
            return GetGroundPosition(cursor, caster);
        }
        const near = Oh.pickClosestEnemy(
            Oh.queryOverhaulEnemies(caster.GetTeamNumber(), origin, fallbackSearchRad, false),
            origin.x,
            origin.y,
        );
        if (near !== undefined && !near.IsNull()) {
            return GetGroundPosition(near.GetAbsOrigin(), caster);
        }
        return GetGroundPosition(origin, caster);
    },

    dir2D(from: Vector, to: Vector, caster: CDOTA_BaseNPC): { ux: number; uy: number; dist: number } {
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const dist = math.sqrt(dx * dx + dy * dy);
        if (dist > 1) return { ux: dx / dist, uy: dy / dist, dist };
        const fwd = caster.GetForwardVector();
        const fl = math.sqrt(fwd.x * fwd.x + fwd.y * fwd.y);
        return fl > 0.01 ? { ux: fwd.x / fl, uy: fwd.y / fl, dist: 0 } : { ux: 1, uy: 0, dist: 0 };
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
        const qx = ax + t * vx;
        const qy = ay + t * vy;
        const dx = px - qx;
        const dy = py - qy;
        return dx * dx + dy * dy;
    },

    pullEnemyInward(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        enemy: CDOTA_BaseNPC,
        cx: number,
        cy: number,
        cz: number,
        maxPull: number,
        dur: number,
    ): void {
        if (!Tw.IS_SRV || maxPull <= 0 || enemy.IsNull() || !enemy.IsAlive() || Oh.isDisplacementImmuneUnit(enemy)) {
            return;
        }
        const ep = enemy.GetAbsOrigin();
        const dx = cx - ep.x;
        const dy = cy - ep.y;
        const dist = math.sqrt(dx * dx + dy * dy);
        const pullDist = math.min(maxPull, math.max(0, dist - 72));
        if (pullDist <= 8 || dist <= 1) return;
        const ux = dx / dist;
        const uy = dy / dist;
        enemy.AddNewModifier(caster, ab, "modifier_knockback", {
            center_x: ep.x - ux * 100,
            center_y: ep.y - uy * 100,
            center_z: cz,
            duration: dur,
            knockback_duration: dur,
            knockback_distance: pullDist,
            knockback_height: 0,
            should_stun: 0,
        });
    },

    pushEnemyOutward(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        enemy: CDOTA_BaseNPC,
        ox: number,
        oy: number,
        oz: number,
        pushDist: number,
        dur: number,
    ): void {
        if (!Tw.IS_SRV || pushDist <= 0 || enemy.IsNull() || !enemy.IsAlive() || Oh.isDisplacementImmuneUnit(enemy)) {
            return;
        }
        enemy.AddNewModifier(caster, ab, "modifier_knockback", {
            center_x: ox,
            center_y: oy,
            center_z: oz,
            duration: dur,
            knockback_duration: dur,
            knockback_distance: pushDist,
            knockback_height: 0,
            should_stun: 0,
        });
    },

    registerSlardarPuddle(team: DotaTeam, x: number, y: number, r: number, dur: number, isWR: boolean): number {
        const id = RD.nextPuddleId++;
        RD.slardarPuddles.push({
            id,
            team,
            x,
            y,
            rSq: r * r,
            expiresAt: GameRules.GetGameTime() + dur + 0.1,
            isWR,
        });
        return id;
    },

    unregisterSlardarPuddle(id: number): void {
        const list = RD.slardarPuddles;
        for (let i = list.length - 1; i >= 0; i--) {
            if (list[i].id === id) {
                list[i] = list[list.length - 1];
                list.pop();
                return;
            }
        }
    },

    findSlardarPuddleAt(team: DotaTeam, pos: Vector, onlyWR = false): SlardarPuddleRec | undefined {
        const now = GameRules.GetGameTime();
        const list = RD.slardarPuddles;
        let hit: SlardarPuddleRec | undefined;
        for (let i = list.length - 1; i >= 0; i--) {
            const p = list[i];
            if (now > p.expiresAt) {
                list[i] = list[list.length - 1];
                list.pop();
                continue;
            }
            if (p.team !== team) continue;
            if (onlyWR && !p.isWR) continue;
            const dx = pos.x - p.x;
            const dy = pos.y - p.y;
            if (dx * dx + dy * dy <= p.rSq) {
                hit = p;
            }
        }
        return hit;
    },
};

// ============================================================================
// GROUP 1a: Centaur R (#1), Bloodseeker E (#2), Bloodseeker Q (#3)
// ============================================================================

function registerRedistGroup1a(): void {
    // ------------------------------------------------------------------------
    // 1. CENTAUR R — `ot_centaur_stampede` (`centaur_hellfire_meteor`)
    //    Three-Lane Spectral Warherd Stampede + Vanguard Rush + Scepter Cross-Stampede
    // ------------------------------------------------------------------------

    @registerAbility("ot_centaur_stampede")
    class ot_centaur_stampede extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 450);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const origin = anchor.GetAbsOrigin();
            const rawCenter = Int.resolveCastCenter(caster, origin, this.GetCursorTarget(), this.GetCursorPosition(), 1000);
            const { ux, uy } = Int.dir2D(origin, rawCenter, anchor);

            const distance = Int.sv(this, "distance", 1000);
            const laneOffset = Int.sv(this, "lane_offset", 250);
            const laneWidth = Tw.resolveUnitEffectiveRadius(caster, Int.sv(this, "lane_width", 160));
            const speed = math.max(500, Int.sv(this, "speed", 1100));
            const baseDmg = Oh.special(this, "base_damage");
            const strMult = Int.sv(this, "str_scale", 2.0);
            const slowPct = Int.sv(this, "trample_slow_pct", 100);
            const slowDur = Int.sv(this, "slow_duration", 1.8);
            const shieldPctPerHit = Int.sv(this, "barrier_max_hp_pct", 6);
            const maxShieldPct = Int.sv(this, "max_shield_pct", 40);
            const shieldDur = Int.sv(this, "shield_duration", 6.0);

            const stats = Oh.getSafeHeroStats(caster);
            const snapStat = math.max(stats.str, stats.primary, anchor.GetMaxHealth() / 22);
            const trampleDmg = baseDmg + snapStat * strMult;
            const maxShieldCap = anchor.GetMaxHealth() * (maxShieldPct * 0.01);
            const shieldPerHit = anchor.GetMaxHealth() * (shieldPctPerHit * 0.01);

            const px = -uy;
            const py = ux;
            const hitSet: Record<number, true | undefined> = {};

            Int.playSfx("Hero_Centaur.Stampede.Cast", anchor, 0.15, 2);
            Int.playSfx("Hero_Centaur.HoofStomp", anchor, 0.15, 2);

            for (let lane = -1; lane <= 1; lane++) {
                const startPos = GetGroundPosition(
                    Vector(origin.x + px * lane * laneOffset, origin.y + py * lane * laneOffset, origin.z),
                    anchor,
                );
                Oh.burstFx({
                    path: "particles/econ/items/centaur/centaur_2022_immortal/centaur_2022_immortal_stampede_cast_crimson_ground_warp.vpcf",
                    pos: startPos,
                    owner: caster,
                });
                Oh.launchOverhaulLinearProj({
                    caster,
                    ability: this,
                    effectName: "",
                    origin: Vector(startPos.x, startPos.y, startPos.z + 48),
                    dirX: ux,
                    dirY: uy,
                    distance,
                    speed,
                    startWidth: laneWidth,
                    endWidth: laneWidth,
                    dmg: trampleDmg,
                    dmgType: DamageTypes.MAGICAL,
                    onHit: (target, _loc, slot) => {
                        if (
                            target === undefined ||
                            target.IsNull() ||
                            !target.IsAlive() ||
                            slot.caster === undefined ||
                            slot.caster.IsNull()
                        ) {
                            return false;
                        }
                        const tIdx = Oh.entIdxOf(target);
                        if (tIdx >= 0 && hitSet[tIdx] === true) return false;
                        if (tIdx >= 0) hitSet[tIdx] = true;

                        Oh.dealOverhaulSpellDamage(slot.caster, target, slot.ability, slot.dmg, DamageTypes.MAGICAL);
                        if (!target.IsNull() && target.IsAlive() && !target.IsMagicImmune()) {
                            Oh.applyGenericMsSlow(target, slot.caster, slot.ability, slowPct, slowDur);
                        }
                        if (!anchor.IsNull() && anchor.IsAlive() && shieldPerHit > 0) {
                            Oh.applyOverhaulAllBarrier(anchor, slot.caster, slot.ability, shieldPerHit, shieldDur, maxShieldCap);
                        }
                        if (Tw.allowImpactFx(0)) {
                            Oh.burstFx({
                                path: "particles/econ/items/centaur/centaur_ti9/centaur_double_edge_ti9_hit_tgt.vpcf",
                                pos: target.GetAbsOrigin(),
                                owner: slot.caster,
                                extraPosCps: [1, 2, 3, 4, 5, 6, 10],
                            });
                        }
                        Int.playSfx("Hero_Centaur.DoubleEdge", target, 0.12, 3);
                        return false;
                    },
                });
            }

            // Vanguard unstoppable rush along center lane (non-proxy only).
            const rushDist = math.min(distance * 0.65, math.max(250, Int.dir2D(origin, rawCenter, anchor).dist));
            const rushDur = math.max(0.2, math.min(0.85, rushDist / speed));
            if (!Oh.isSyntheticOrProxyCast(caster) && !anchor.IsRooted()) {
                anchor.AddNewModifier(caster, this, "modifier_ot_oh_centaur_vanguard", {
                    duration: rushDur,
                    dx: ux,
                    dy: uy,
                    spd: rushDist / rushDur,
                });
            }

            // Aghanim's Scepter: Cross-Stampede Flanking Herd 1.0s later via single zero-polling OnDestroy thinker.
            if (Int.hasScepter(caster)) {
                const scepterDelay = math.max(0.25, Int.sv(this, "scepter_delay", 1.0));
                const midDist = math.min(distance * 0.5, math.max(250, Int.dir2D(origin, rawCenter, anchor).dist));
                const crossCenter = GetGroundPosition(
                    Vector(origin.x + ux * midDist, origin.y + uy * midDist, origin.z),
                    anchor,
                );
                const th = CreateModifierThinker(
                    caster,
                    this,
                    "modifier_ot_oh_centaur_scepter_flank",
                    {
                        duration: scepterDelay,
                        ux,
                        uy,
                        stat: snapStat,
                    },
                    crossCenter,
                    caster.GetTeamNumber(),
                    false,
                );
                Oh.registerTransientOverhaulEntity(th);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_centaur_vanguard")
    class modifier_ot_oh_centaur_vanguard extends BaseModifierMotionHorizontal {
        private ux = 1;
        private uy = 0;
        private spd = 900;
        private cancelKey = "";
        private motionApplied = false;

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
            return "centaur_stampede";
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (RD.phasedStates ??= { [ModifierState.NO_UNIT_COLLISION]: true });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.slowImmFuncs ??= [ModifierFunction.SLOW_RESISTANCE_STACKING]);
        }
        GetModifierSlowResistance_Stacking(): number {
            return 100;
        }
        OnCreated(params?: { dx?: number; dy?: number; spd?: number }): void {
            if (!Tw.IS_SRV) return;
            this.ux = params?.dx ?? 1;
            this.uy = params?.dy ?? 0;
            this.spd = math.max(300, params?.spd ?? 900);
            this.motionApplied = false;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !this.ApplyHorizontalMotionController()) {
                this.Destroy();
                return;
            }
            this.motionApplied = true;
            const fx = Oh.createSpellParticle(
                "particles/econ/items/centaur/centaur_2022_immortal/centaur_2022_immortal_stampede_crimson.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                p,
            );
            ParticleManager.SetParticleControl(fx, 1, Vector(1, 0, 0));
            this.AddParticle(fx, false, false, -1, false, false);
            this.cancelKey = `centaur_van_${Oh.entIdxOf(p)}`;
            Oh.registerMotionCancelHook(this.cancelKey, () => {
                if (!this.IsNull()) this.Destroy();
            });
        }
        UpdateHorizontalMotion(me: CDOTA_BaseNPC, dt: number): void {
            if (!Tw.IS_SRV || me.IsNull() || !me.IsAlive() || !Int.isCombatActive(me)) {
                this.Destroy();
                return;
            }
            const cur = me.GetAbsOrigin();
            const rawNext = Vector(cur.x + this.ux * this.spd * dt, cur.y + this.uy * this.spd * dt, cur.z);
            const hub = Tw.getItemEventHub();
            const safePos =
                hub !== undefined ? hub.resolveAirSafeGroundPos(rawNext, me, cur) : GetGroundPosition(rawNext, me);
            me.SetAbsOrigin(safePos);
            me.SetForwardVector(Vector(this.ux, this.uy, 0));
        }
        OnHorizontalMotionInterrupted(): void {
            if (Tw.IS_SRV && !this.IsNull()) this.Destroy();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            if (this.cancelKey !== "") Oh.registerMotionCancelHook(this.cancelKey, undefined);
            const p = this.GetParent();
            if (this.motionApplied && p !== undefined && !p.IsNull()) {
                this.motionApplied = false;
                p.RemoveHorizontalMotionController(this);
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.displaceUnitAirSafe(p, p.GetAbsOrigin());
                } else {
                    FindClearSpaceForUnit(p, p.GetAbsOrigin(), true);
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_centaur_scepter_flank")
    class modifier_ot_oh_centaur_scepter_flank extends BaseModifier {
        private ux = 1;
        private uy = 0;
        private snapStat = 0;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params?: { ux?: number; uy?: number; stat?: number }): void {
            if (!Tw.IS_SRV) return;
            this.ux = params?.ux ?? 1;
            this.uy = params?.uy ?? 0;
            this.snapStat = params?.stat ?? 0;
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            const ab = this.GetAbility();
            if (
                p !== undefined &&
                !p.IsNull() &&
                c !== undefined &&
                !c.IsNull() &&
                this.GetRemainingTime() <= FrameTime() &&
                Int.isCombatActive(c)
            ) {
                const center = GetGroundPosition(p.GetAbsOrigin(), c);
                const scepterRad = Tw.resolveUnitEffectiveRadius(c, Int.sv(ab, "scepter_radius", 450));
                const scepterDmg = Oh.special(ab, "damage_scepter") + this.snapStat * Int.sv(ab, "str_scale", 2.0) * 0.6;
                const stunDur = Int.sv(ab, "scepter_stun_duration", 1.4);

                Oh.burstFx({
                    path: "particles/econ/items/centaur/centaur_ti6_gold/centaur_ti6_warstomp_gold_ring_progressive.vpcf",
                    pos: center,
                    owner: c,
                    radiusCp: 1,
                    radius: scepterRad,
                    extraPosCps: [3, 4],
                });
                Int.playSfx("Hero_Centaur.HoofStomp", p, 0.12, 2);

                const hitSet: Record<number, true | undefined> = {};
                const enemies = Oh.queryOverhaulEnemies(c.GetTeamNumber(), center, scepterRad, false);
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    const eIdx = Oh.entIdxOf(e);
                    if (eIdx >= 0) hitSet[eIdx] = true;
                    Oh.dealOverhaulSpellDamage(c, e, ab, scepterDmg, DamageTypes.MAGICAL);
                    if (!e.IsNull() && e.IsAlive() && stunDur > 0) {
                        e.AddNewModifier(c, ab, "modifier_stunned", {
                            duration: Tw.scaleEnemyDebuffDur(c, e, stunDur),
                        });
                    }
                }

                // Perpendicular flanking linear waves sweeping across the intersection.
                const px = -this.uy;
                const py = this.ux;
                const laneW = Tw.resolveUnitEffectiveRadius(c, Int.sv(ab, "lane_width", 160));
                const spd = math.max(500, Int.sv(ab, "speed", 1100));
                const slowPct = Int.sv(ab, "trample_slow_pct", 100);
                const slowDur = Int.sv(ab, "slow_duration", 1.8);
                for (let sign = -1; sign <= 1; sign += 2) {
                    const startPos = Vector(center.x - px * sign * 500, center.y - py * sign * 500, center.z + 48);
                    Oh.launchOverhaulLinearProj({
                        caster: c,
                        ability: ab,
                        effectName: "",
                        origin: startPos,
                        dirX: px * sign,
                        dirY: py * sign,
                        distance: 1000,
                        speed: spd,
                        startWidth: laneW,
                        endWidth: laneW,
                        dmg: scepterDmg * 0.75,
                        dmgType: DamageTypes.MAGICAL,
                        onHit: (target, _loc, slot) => {
                            if (
                                target === undefined ||
                                target.IsNull() ||
                                !target.IsAlive() ||
                                slot.caster === undefined ||
                                slot.caster.IsNull()
                            ) {
                                return false;
                            }
                            const tIdx = Oh.entIdxOf(target);
                            if (tIdx >= 0 && hitSet[tIdx] === true) return false;
                            if (tIdx >= 0) hitSet[tIdx] = true;
                            Oh.dealOverhaulSpellDamage(slot.caster, target, slot.ability, slot.dmg, DamageTypes.MAGICAL);
                            if (!target.IsNull() && target.IsAlive() && !target.IsMagicImmune()) {
                                Oh.applyGenericMsSlow(target, slot.caster, slot.ability, slowPct, slowDur);
                            }
                            return false;
                        },
                    });
                }
            }
            Oh.safeRemoveOverhaulUnit(p);
        }
    }

    // ------------------------------------------------------------------------
    // 2. BLOODSEEKER E — `ot_bloodseeker_thirst` (`bloodseeker_blood_bond`)
    //    Pure O(1) Passive: Missing-HP Hemorrhage + Lone-Prey Bonus + Blood Scent
    // ------------------------------------------------------------------------

    @registerAbility("ot_bloodseeker_thirst")
    class ot_bloodseeker_thirst extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_oh_bs_thirst_passive";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_bs_thirst_passive")
    class modifier_ot_oh_bs_thirst_passive extends BaseModifier {
        private readonly scentCredit = new HealCredit(this);
        private nextProcAt = 0;
        private scentCdByEnt: Record<number, number | undefined> = {};

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        IsPermanent(): boolean {
            return true;
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.nextProcAt = 0;
            this.scentCdByEnt = {};
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.subscribeSource(p, "ON_TAKEDAMAGE", this, this.onDealDamage, true);
            }
        }
        private onDealDamage(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || event.damage <= 0) return;
            const flags = event.damage_flags ?? 0;
            if ((flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0) return;
            if (event.inflictor !== undefined && !event.inflictor.IsNull() && event.inflictor.IsItem()) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            const victim = event.unit;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                p.PassivesDisabled() ||
                Tw.isWeakIllusion(p) ||
                ab === undefined ||
                ab.IsNull() ||
                ab.GetLevel() <= 0 ||
                victim === undefined ||
                victim.IsNull() ||
                !victim.IsAlive() ||
                victim.GetTeamNumber() === p.GetTeamNumber() ||
                victim.IsBuilding() ||
                victim.IsOther() ||
                !Int.isCombatActive(p)
            ) {
                return;
            }
            const now = GameRules.GetGameTime();
            const maxHp = math.max(1, victim.GetMaxHealth());
            const hpPct = (victim.GetHealth() / maxHp) * 100;
            const anchor = Oh.resolveTangibleAllyAnchor(p);

            // Blood Scent: enemy first drops below 30% HP -> instant heal + 2.5s phased & slow-immune pursuit.
            const scentPct = Int.sv(ab, "health_threshold_pct", 30);
            const vIdx = Oh.entIdxOf(victim);
            if (hpPct <= scentPct && vIdx >= 0 && now >= (this.scentCdByEnt[vIdx] ?? 0)) {
                this.scentCdByEnt[vIdx] = now + 10.0;
                const healAmt = anchor.GetMaxHealth() * (Int.sv(ab, "heal_max_hp_pct", 8) * 0.01);
                if (healAmt > 0 && !anchor.IsNull() && anchor.IsAlive()) {
                    this.scentCredit.heal(anchor, healAmt, ab);
                    anchor.AddNewModifier(p, ab, "modifier_ot_oh_bs_scent", {
                        duration: Int.sv(ab, "scent_duration", 2.5),
                    });
                    Oh.burstFx({
                        path: "particles/econ/items/bloodseeker/bloodseeker_crownfall_immortal/bloodseeker_crownfall_immortal_rupturef.vpcf",
                        pos: anchor.GetAbsOrigin(),
                        owner: p,
                        extraPosCps: [2, 5],
                    });
                    Int.playSfx("Hero_Bloodseeker.Thirst", anchor, 0.25, 2);
                }
            }

            // Hemorrhage Execution: strikes vs foes below 75% HP deal smooth missing-HP bonus damage.
            if (event.inflictor === ab) return;
            const threshPct = Int.sv(ab, "hp_threshold_pct", 75);
            if (hpPct >= threshPct || now < this.nextProcAt) return;

            const scale = math.min(1.0, (threshPct - hpPct) / math.max(1, threshPct - 15));
            const maxBonus = Int.sv(ab, "max_bonus_pct", 30);
            const loneRad = Int.sv(ab, "lone_prey_radius", 900);
            const nearCount = Oh.queryOverhaulEnemies(p.GetTeamNumber(), victim.GetAbsOrigin(), loneRad, false).length;
            const loneMult = nearCount <= 2 ? Int.sv(ab, "lone_prey_mult", 1.5) : 1.0;
            const effBonusPct = maxBonus * scale * loneMult;
            const bonusDmg = event.damage * (effBonusPct * 0.01);
            if (bonusDmg <= 1) return;
            this.nextProcAt = now + math.max(0.1, Int.sv(ab, "proc_icd", 0.25));

            Oh.dealOverhaulSpellDamage(
                p,
                victim,
                ab,
                bonusDmg,
                DamageTypes.MAGICAL,
                DamageFlag.REFLECTION | DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL,
            );
            if (!victim.IsNull() && victim.IsAlive() && !victim.IsMagicImmune()) {
                victim.AddNewModifier(p, ab, "modifier_ot_oh_bs_blood_bond", {
                    duration: Tw.scaleEnemyDebuffDur(p, victim, 3.0),
                    pct: math.floor(effBonusPct + 0.5),
                });
                if (Tw.allowImpactFx(0)) {
                    Oh.burstFx({
                        path: "particles/econ/items/bloodseeker/2022_taunt/bloodseeker_taunt_scratch.vpcf",
                        pos: victim.GetAbsOrigin(),
                        owner: p,
                        extraPosCps: [2, 3, 4, 10, 11],
                    });
                }
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.unsubscribeMod(p, this);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_bs_blood_bond")
    class modifier_ot_oh_bs_blood_bond extends UnitAmountModifier {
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
            return "bloodseeker_thirst";
        }
        GetEffectName(): string {
            return Oh.spellParticle(
                "particles/econ/items/bloodseeker/bloodseeker_crownfall_immortal/bloodseeker_crownfall_immortal_rupture_lvf.vpcf",
            );
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        OnCreated(params?: { pct?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.setAmount(params?.pct ?? Int.sv(this.GetAbility(), "max_bonus_pct", 30));
        }
        OnRefresh(params?: { pct?: number }): void {
            if (!Tw.IS_SRV) return;
            this.setAmount(params?.pct ?? Int.sv(this.GetAbility(), "max_bonus_pct", 30));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.tooltipOnlyFuncs ??= [ModifierFunction.TOOLTIP]);
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_bs_scent")
    class modifier_ot_oh_bs_scent extends BaseModifier {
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
            return "bloodseeker_thirst";
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (RD.phasedStates ??= { [ModifierState.NO_UNIT_COLLISION]: true });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.slowImmFuncs ??= [ModifierFunction.SLOW_RESISTANCE_STACKING]);
        }
        GetModifierSlowResistance_Stacking(): number {
            return 100;
        }
    }

    // ------------------------------------------------------------------------
    // 3. BLOODSEEKER Q — `ot_bloodseeker_bloodrage` (`bloodseeker_blood_boil`)
    //    O(1) Sanguine Pact + Kill Harvest + Restored Aghanim's Shard Pure Slice
    // ------------------------------------------------------------------------

    @registerAbility("ot_bloodseeker_bloodrage")
    class ot_bloodseeker_bloodrage extends BaseAbility {
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const dur = Int.sv(this, "duration", 8.0);
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            Int.playSfx("hero_bloodseeker.bloodRage", anchor, 0.12, 2);
            anchor.AddNewModifier(caster, this, "modifier_ot_oh_bs_blood_boil", { duration: dur });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_bs_blood_boil")
    class modifier_ot_oh_bs_blood_boil extends BaseModifier {
        private readonly pactCredit = new HealCredit(this);
        private hpCostPct = 2.0;
        private procIcd = 0.2;
        private echoPct = 24;
        private lowHpThresh = 50;
        private lowHpMult = 1.5;
        private killHealPct = 22;
        private shardPurePct = 2.0;
        private shardBossCap = 160;
        private nextProcAt = 0;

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
            return "bloodseeker_bloodrage";
        }
        private readCfg(): void {
            const ab = this.GetAbility();
            this.hpCostPct = Int.sv(ab, "hp_cost_pct", 2.0);
            this.procIcd = math.max(0.1, Int.sv(ab, "proc_icd", 0.2));
            this.echoPct = Int.sv(ab, "sanguine_echo_pct", 24);
            this.lowHpThresh = Int.sv(ab, "low_hp_pct", 50);
            this.lowHpMult = Int.sv(ab, "low_bonus_mult", 1.5);
            this.killHealPct = Int.sv(ab, "heal_max_hp_pct", 22);
            this.shardPurePct = Int.sv(ab, "max_hp_dmg_pct", 2.0);
            this.shardBossCap = Int.sv(ab, "boss_hp_cap", 160);
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.readCfg();
            this.nextProcAt = 0;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull()) {
                const arcFx = Oh.createSpellParticle(
                    "particles/econ/items/bloodseeker/bloodseeker_eztzhok_weapon/bloodseeker_bloodrage_eztzhok_ovr_arc.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(arcFx, 3, p);
                this.AddParticle(arcFx, false, false, -1, false, false);
                if (hub !== undefined) {
                    hub.subscribeSource(p, "ON_TAKEDAMAGE", this, this.onDealDamage, true);
                    hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
                    hub.subscribeAnyDeath(p, this, this.onAnyDeath);
                }
            }
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.readCfg();
        }
        private onDealDamage(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || event.damage <= 0) return;
            const flags = event.damage_flags ?? 0;
            if ((flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0) return;
            if (event.inflictor !== undefined && !event.inflictor.IsNull() && event.inflictor.IsItem()) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            const victim = event.unit;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                event.inflictor === ab ||
                victim === undefined ||
                victim.IsNull() ||
                !victim.IsAlive() ||
                victim.GetTeamNumber() === p.GetTeamNumber() ||
                victim.IsBuilding() ||
                victim.IsOther() ||
                !Int.isCombatActive(p)
            ) {
                return;
            }
            const now = GameRules.GetGameTime();
            if (now < this.nextProcAt) return;

            const vHpPct = (victim.GetHealth() / math.max(1, victim.GetMaxHealth())) * 100;
            const mult = vHpPct < this.lowHpThresh ? this.lowHpMult : 1.0;
            const echoDmg = event.damage * (this.echoPct * 0.01) * mult;
            if (echoDmg <= 1) return;
            this.nextProcAt = now + this.procIcd;

            // Non-lethal 2% current HP sacrifice.
            const curHp = p.GetHealth();
            const cost = math.floor(curHp * (this.hpCostPct * 0.01));
            if (cost > 0 && curHp > 1) {
                p.ModifyHealth(math.max(1, curHp - cost), ab, false, 0);
            }

            Oh.dealOverhaulSpellDamage(
                p,
                victim,
                ab,
                echoDmg,
                DamageTypes.MAGICAL,
                DamageFlag.REFLECTION | DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL,
            );
            if (Tw.allowImpactFx(0)) {
                Oh.burstFx({
                    path: "particles/econ/items/bloodseeker/2022_taunt/bloodseeker_taunt_scratch_trail.vpcf",
                    ent: victim,
                    owner: p,
                    extraPosCps: [10, 11],
                });
            }
        }
        private onAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            const target = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                params.attacker !== p ||
                target === undefined ||
                target.IsNull() ||
                !target.IsAlive() ||
                target.GetTeamNumber() === p.GetTeamNumber() ||
                target.IsBuilding() ||
                target.IsOther() ||
                !Int.isCombatActive(p) ||
                !Int.hasShard(p)
            ) {
                return;
            }
            let pureDmg = target.GetMaxHealth() * (this.shardPurePct * 0.01);
            if (Oh.isBossUnit(target) && this.shardBossCap > 0) {
                pureDmg = math.min(this.shardBossCap, pureDmg);
            }
            if (pureDmg <= 0.5) return;
            const dealt = Oh.dealOverhaulSpellDamage(
                p,
                target,
                ab,
                pureDmg,
                DamageTypes.PURE,
                DamageFlag.REFLECTION | DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL,
            );
            if (dealt > 0 && !p.IsNull() && p.IsAlive()) {
                this.pactCredit.heal(p, dealt, ab);
            }
        }
        private onAnyDeath(deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                deadUnit === undefined ||
                deadUnit.IsNull() ||
                deadUnit.GetTeamNumber() === p.GetTeamNumber() ||
                !Int.isCombatActive(p)
            ) {
                return;
            }
            if (!Tw.isKillCreditedToCarrier(p, deadUnit, killer)) return;
            const rawHeal = deadUnit.GetMaxHealth() * (this.killHealPct * 0.01);
            const cappedHeal = math.min(p.GetMaxHealth() * 0.5, rawHeal);
            if (cappedHeal > 0) {
                this.pactCredit.heal(p, cappedHeal, ab);
                Oh.burstFx({
                    path: "particles/econ/items/bloodseeker/2022_taunt/bloodseeker_taunt_ice_explosion.vpcf",
                    pos: p.GetAbsOrigin(),
                    owner: p,
                    extraPosCps: [1],
                });
                Int.playSfx("Hero_Bloodseeker.Bloodbath", p, 0.2, 2);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.unsubscribeMod(p, this);
            }
        }
    }
}

// ============================================================================
// GROUP 1b: Lion E (#4), Arc Warden W (#5)
// ============================================================================

function registerRedistGroup1b(): void {
    // ------------------------------------------------------------------------
    // 4. LION E — `ot_lion_mana_drain` (`lion_abyssal_vortex`)
    //    O(1) Zero-Polling Demonic Siphon Tether + Spell-Surge + Mana Implosion + Shard Demon Ward
    // ------------------------------------------------------------------------

    @registerAbility("ot_lion_mana_drain")
    class ot_lion_mana_drain extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 600);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const rawTarget = this.GetCursorTarget();
            if (
                rawTarget !== undefined &&
                !rawTarget.IsNull() &&
                rawTarget.GetTeamNumber() !== caster.GetTeamNumber() &&
                rawTarget.TriggerSpellAbsorb(this)
            ) {
                return;
            }

            const hasShard = Int.hasShard(caster);
            const radius = Tw.resolveUnitEffectiveRadius(caster, Int.sv(this, "radius", 600));
            const maxTargets =
                1 +
                math.floor(Int.sv(this, "extra_targets", 2)) +
                (hasShard ? math.floor(Int.sv(this, "shard_bonus_targets", 2)) : 0);
            const dur = math.max(1.5, Int.sv(this, "duration", 4.0));
            const initDmg = Oh.special(this, "initial_damage");
            const slowPct = Int.sv(this, "slow_pct", 30);
            const center = Int.resolveCastCenter(caster, anchor.GetAbsOrigin(), rawTarget, this.GetCursorPosition(), 900);

            const candidates = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, radius, true);
            const picked: CDOTA_BaseNPC[] = [];
            if (
                rawTarget !== undefined &&
                !rawTarget.IsNull() &&
                rawTarget.IsAlive() &&
                !rawTarget.IsMagicImmune() &&
                rawTarget.GetTeamNumber() !== caster.GetTeamNumber()
            ) {
                picked.push(rawTarget);
            }
            for (let i = 0; i < candidates.length && picked.length < maxTargets; i++) {
                const e = candidates[i];
                if (e !== rawTarget && !e.IsNull() && e.IsAlive() && !e.IsMagicImmune()) {
                    picked.push(e);
                }
            }
            if (picked.length === 0) return;

            Int.playSfx("Hero_Lion.ManaDrain", anchor, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/lion/dungeon_poacher/dungeon_poacher_finger_charge.vpcf",
                ent: anchor,
                owner: caster,
            });

            const liveTethered: CDOTA_BaseNPC[] = [];
            const srcOrigin = anchor.GetAbsOrigin();
            const casterHitPos = Vector(srcOrigin.x, srcOrigin.y, srcOrigin.z + 88);
            for (let i = 0; i < picked.length; i++) {
                const e = picked[i];
                Oh.burstFx({
                    path: "particles/econ/items/lion/dungeon_poacher/dungeon_poacher_finger_beam.vpcf",
                    pos: casterHitPos,
                    owner: caster,
                    cp1Hitloc: e,
                    extraPosCps: [5, 6],
                });
                // Instantly shatter non-boss weak illusions.
                if (
                    e.IsIllusion() &&
                    !Oh.isBossUnit(e) &&
                    !Tw.hasEntFlag2(e, Tw.TwUnitFlag2.STRONG_ILLUSION)
                ) {
                    e.Kill(this, caster);
                    continue;
                }
                if (initDmg > 0) Oh.dealOverhaulSpellDamage(caster, e, this, initDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    if (e.GetMaxMana() > 0) {
                        const drain = math.min(e.GetMana(), Int.sv(this, "mana_restore", 45));
                        if (drain > 0) {
                            e.Script_ReduceMana(drain, this);
                            anchor.GiveMana(drain);
                        }
                    }
                    liveTethered.push(e);
                }
            }
            if (liveTethered.length === 0) return;

            const host = anchor.AddNewModifier(caster, this, "modifier_ot_oh_lion_siphon_host", {
                duration: dur,
                shard: hasShard ? 1 : 0,
            }) as modifier_ot_oh_lion_siphon_host | undefined;
            const bindGen = host !== undefined && !host.IsNull() ? host.bindTargets(liveTethered) : 0;

            for (let i = 0; i < liveTethered.length; i++) {
                const e = liveTethered[i];
                const deb = e.AddNewModifier(caster, this, "modifier_ot_oh_lion_vortex_slow", {
                    duration: Tw.scaleEnemyDebuffDur(caster, e, dur),
                    slow: slowPct,
                }) as modifier_ot_oh_lion_vortex_slow | undefined;
                if (deb !== undefined && !deb.IsNull()) {
                    deb.bindHost(host, bindGen);
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_lion_siphon_host")
    class modifier_ot_oh_lion_siphon_host extends BaseModifier {
        private targets: CDOTA_BaseNPC[] = [];
        private activeCount = 0;
        private bindGen = 0;
        private hasShardWard = false;
        private shardMr = 50;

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
            return "lion_mana_drain";
        }
        public bindTargets(list: CDOTA_BaseNPC[]): number {
            this.bindGen += 1;
            this.targets = list;
            this.activeCount = list.length;
            this.SetStackCount(list.length);
            return this.bindGen;
        }
        public notifyTargetEnded(gen: number): void {
            if (!Tw.IS_SRV || gen !== this.bindGen) return;
            this.activeCount = math.max(0, this.activeCount - 1);
            this.SetStackCount(this.activeCount);
            if (this.activeCount <= 0 && !this.IsNull()) {
                this.Destroy();
            }
        }
        OnCreated(params?: { shard?: number }): void {
            if (!Tw.IS_SRV) return;
            this.hasShardWard = (params?.shard ?? 0) === 1;
            this.shardMr = Int.sv(this.GetAbility(), "shard_magic_resist_pct", 50);
            this.SetHasCustomTransmitterData(true);
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull()) {
                const wardFx = Oh.createSpellParticle(
                    "particles/econ/items/lion/fish_stick/lion_fish_stick_trail.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                const pos = p.GetAbsOrigin();
                ParticleManager.SetParticleControl(wardFx, 1, pos);
                ParticleManager.SetParticleControl(wardFx, 2, Vector(1, 0, 0));
                ParticleManager.SetParticleControl(wardFx, 3, pos);
                ParticleManager.SetParticleControl(wardFx, 9, pos);
                this.AddParticle(wardFx, false, false, -1, false, false);
                if (hub !== undefined) {
                    hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onOwnerSpellCast, true);
                }
            }
        }
        OnRefresh(params?: { shard?: number }): void {
            if (!Tw.IS_SRV) return;
            const nextShard = (params?.shard ?? 0) === 1;
            if (nextShard !== this.hasShardWard) {
                this.hasShardWard = nextShard;
                this.SendBuffRefreshToClients();
            }
        }
        AddCustomTransmitterData(): { sw: number; mr: number } {
            return packTransmitterNumbers({ sw: this.hasShardWard ? 1 : 0, mr: this.shardMr });
        }
        HandleCustomTransmitterData(data: { sw?: number; mr?: number }): void {
            const v = unpackNumbers(data);
            this.hasShardWard = (v?.sw ?? 0) === 1;
            this.shardMr = v?.mr ?? 50;
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            if (!this.hasShardWard) return Tw.EMPTY_MOD_STATES;
            return (RD.shardWardStates ??= { [ModifierState.DEBUFF_IMMUNE]: true });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.shardWardFuncs ??= [ModifierFunction.MAGICAL_RESISTANCE_BONUS]);
        }
        GetModifierMagicalResistanceBonus(): number {
            return this.hasShardWard ? this.shardMr : 0;
        }
        private onOwnerSpellCast(event: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            const castAb = event.ability;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                ab === undefined ||
                ab.IsNull() ||
                !Int.isGenuineSpell(castAb, ab) ||
                !Int.isCombatActive(p)
            ) {
                return;
            }
            const breakDist = Int.sv(ab, "break_distance", 1100) + (this.hasShardWard ? 200 : 0);
            const breakSq = breakDist * breakDist;
            const surgeDmg = Oh.special(ab, "pulse_damage");
            const manaRestore = Int.sv(ab, "mana_restore", 45);
            const pPos = p.GetAbsOrigin();
            const casterHitPos = Vector(pPos.x, pPos.y, pPos.z + 88);
            const c = this.GetCaster() ?? p;

            let aliveAny = false;
            for (let i = 0; i < this.targets.length; i++) {
                const t = this.targets[i];
                if (t === undefined || t.IsNull() || !t.IsAlive() || t.IsMagicImmune()) continue;
                const deb = t.FindModifierByNameAndCaster("modifier_ot_oh_lion_vortex_slow", c);
                if (deb === undefined || deb.IsNull()) continue;
                const tp = t.GetAbsOrigin();
                const dx = tp.x - pPos.x;
                const dy = tp.y - pPos.y;
                if (dx * dx + dy * dy > breakSq) {
                    deb.Destroy();
                    continue;
                }
                aliveAny = true;
                Oh.burstFx({
                    path: "particles/econ/items/lion/dungeon_poacher/dungeon_poacher_finger_beam.vpcf",
                    pos: casterHitPos,
                    owner: c,
                    cp1Hitloc: t,
                    extraPosCps: [5, 6],
                });
                Oh.dealOverhaulSpellDamage(c, t, ab, surgeDmg, DamageTypes.MAGICAL);
                if (!t.IsNull() && t.IsAlive() && t.GetMaxMana() > 0) {
                    t.Script_ReduceMana(math.min(t.GetMana(), manaRestore), ab);
                }
                p.GiveMana(manaRestore);
            }
            if (aliveAny) {
                Int.playSfx("Hero_Lion.FingerOfDeathImpact", p, 0.15, 2);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.unsubscribeMod(p, this);
            }
            this.targets.length = 0;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_lion_vortex_slow")
    class modifier_ot_oh_lion_vortex_slow extends UnitAmountModifier {
        private host?: modifier_ot_oh_lion_siphon_host;
        private hostGen = 0;
        private notifiedHost = false;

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
            return "lion_mana_drain";
        }
        public bindHost(h: modifier_ot_oh_lion_siphon_host | undefined, gen: number): void {
            this.host = h;
            this.hostGen = gen;
            this.notifiedHost = false;
        }
        OnCreated(params?: { slow?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.notifiedHost = false;
            this.setAmount(params?.slow ?? Int.sv(this.GetAbility(), "slow_pct", 30));
        }
        OnRefresh(params?: { slow?: number }): void {
            if (!Tw.IS_SRV) return;
            this.setAmount(params?.slow ?? Int.sv(this.GetAbility(), "slow_pct", 30));
        }
        OnDestroy(): void {
            super.OnDestroy();
            if (!Tw.IS_SRV) return;
            if (!this.notifiedHost && this.host !== undefined && !this.host.IsNull()) {
                this.notifiedHost = true;
                this.host.notifyTargetEnded(this.hostGen);
            }
            const p = this.GetParent();
            const c = this.GetCaster();
            const ab = this.GetAbility();
            const naturalOrDeath = this.GetRemainingTime() <= FrameTime() || (p !== undefined && !p.IsNull() && !p.IsAlive());
            if (
                naturalOrDeath &&
                p !== undefined &&
                !p.IsNull() &&
                c !== undefined &&
                !c.IsNull() &&
                Int.isCombatActive(c)
            ) {
                const pos = p.GetAbsOrigin();
                const maxMp = p.GetMaxMana();
                const missingFrac = maxMp > 0 ? math.max(0.25, 1.0 - p.GetMana() / maxMp) : 0.5;
                const impDmg = Oh.special(ab, "explosion_damage") * (0.5 + 0.5 * missingFrac);
                const impRad = Tw.resolveUnitEffectiveRadius(c, Int.sv(ab, "implosion_radius", 275));
                if (impDmg > 0) {
                    Oh.burstFx({
                        path: "particles/econ/items/lion/dungeon_poacher/dungeon_poacher_finger_ground_parent.vpcf",
                        pos,
                        cp1Pos: pos,
                        owner: c,
                    });
                    Int.playSfx("Hero_Lion.ImpaleHitTarget", p, 0.12, 3);
                    const foes = Oh.queryOverhaulEnemies(c.GetTeamNumber(), pos, impRad, true);
                    for (let i = 0; i < foes.length; i++) {
                        Oh.dealOverhaulSpellDamage(c, foes[i], ab, impDmg, DamageTypes.MAGICAL);
                    }
                }
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.slowTooltipFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    // ------------------------------------------------------------------------
    // 5. ARC WARDEN W — `ot_arc_warden_magnetic_field` (`arc_astral_pylon`, KEEP_FIX)
    //    Fixed disarm permalock (ICD + 0.75s disarm), natural-expiry detonation, AoE scaling & strict VFX
    // ------------------------------------------------------------------------

    @registerAbility("ot_arc_warden_magnetic_field")
    class ot_arc_warden_magnetic_field extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "explosion_radius", 425);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const dur = Int.sv(this, "duration", 6.0);
            const target = this.GetCursorTarget();
            if (target !== undefined && !target.IsNull() && target.GetTeamNumber() === caster.GetTeamNumber()) {
                target.AddNewModifier(caster, this, "modifier_ot_oh_arc_pylon_buff", { duration: dur });
                Int.playSfx("Hero_ArcWarden.MagneticField.Cast", target, 0.15, 2);
                return;
            }
            const mult = Int.sv(this, "coil_duration_mult", 1.5);
            const pos = Int.resolveCastCenter(caster, caster.GetAbsOrigin(), target, this.GetCursorPosition(), 850);
            const th = CreateModifierThinker(
                caster,
                this,
                "modifier_ot_oh_arc_pylon_thinker",
                { duration: dur * mult },
                pos,
                caster.GetTeamNumber(),
                false,
            );
            Oh.registerTransientOverhaulEntity(th);
            Int.playSfx("Hero_ArcWarden.MagneticField.Cast", caster, 0.15, 2);
        }
    }

    function applyArcPylonDisarm(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        enemy: CDOTA_BaseNPC,
        disarmDur: number,
        disarmIcd: number,
    ): void {
        if (disarmDur <= 0 || enemy.IsNull() || !enemy.IsAlive() || enemy.IsMagicImmune()) return;
        const eIdx = Oh.entIdxOf(enemy);
        const now = GameRules.GetGameTime();
        if (eIdx >= 0 && now < (RD.arcDisarmStampByEnt[eIdx] ?? 0)) return;
        if (eIdx >= 0) RD.arcDisarmStampByEnt[eIdx] = now + disarmIcd;
        enemy.AddNewModifier(caster, ab, "modifier_disarmed", {
            duration: Tw.scaleEnemyDebuffDur(caster, enemy, disarmDur),
        });
    }

    function fireArcPylonZap(
        caster: CDOTA_BaseNPC,
        origin: Vector,
        ab: CDOTABaseAbility | undefined,
        radius: number,
        dmg: number,
        disarmDur: number,
        disarmIcd: number,
    ): boolean {
        if (!Tw.IS_SRV || caster.IsNull()) return false;
        const effRad = Tw.resolveUnitEffectiveRadius(caster, radius);
        const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), origin, effRad, true);
        const best = Oh.pickClosestEnemy(enemies, origin.x, origin.y);
        if (best === undefined) return false;

        Oh.burstFx({
            path: "particles/econ/items/arc_warden/arc_warden_ti9_immortal/arc_warden_ti9_wraith_start.vpcf",
            pos: Vector(origin.x, origin.y, origin.z + 80),
            owner: caster,
        });
        Oh.burstFx({
            path: "particles/econ/events/fall_2022/maelstrom/maelstrom_arcs_fall2022.vpcf",
            ent: best,
            owner: caster,
        });

        best.Purge(true, false, false, false, false);
        Oh.dealOverhaulSpellDamage(caster, best, ab, dmg, DamageTypes.MAGICAL);
        if (!best.IsNull() && best.IsAlive()) {
            applyArcPylonDisarm(caster, ab, best, disarmDur, disarmIcd);
        }
        Int.playSfx("Hero_ArcWarden.Flux.Target", best, 0.2, 2);
        return true;
    }

    function detonateArcPylon(
        caster: CDOTA_BaseNPC | undefined,
        origin: Vector,
        ab: CDOTABaseAbility | undefined,
        radius: number,
        dmg: number,
        disarmDur: number,
        disarmIcd: number,
    ): void {
        if (!Tw.IS_SRV || caster === undefined || caster.IsNull() || !Int.isCombatActive(caster)) return;
        const effRad = Tw.resolveUnitEffectiveRadius(caster, radius);
        Oh.burstFx({
            path: "particles/econ/events/frostivus_2023/dashboard_treasure_ambient_stars.vpcf",
            pos: origin,
            owner: caster,
            extraPosCps: [3],
        });
        Int.playSfx("Hero_ArcWarden.SparkWraith.Damage", caster, 0.12, 3);
        const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), origin, effRad, true);
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            Oh.dealOverhaulSpellDamage(caster, e, ab, dmg, DamageTypes.MAGICAL);
            if (!e.IsNull() && e.IsAlive()) {
                applyArcPylonDisarm(caster, ab, e, disarmDur, disarmIcd);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_arc_pylon_buff")
    class modifier_ot_oh_arc_pylon_buff extends BaseModifier {
        private shockRad = 425;
        private expRad = 425;
        private shockDmg = 0;
        private expDmg = 0;
        private disarmDur = 0.75;
        private disarmIcd = 2.5;
        private atkInt = 1.0;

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
            return "arc_warden_magnetic_field_tempest";
        }
        private readCfg(): void {
            const ab = this.GetAbility();
            this.shockRad = math.max(220, Int.sv(ab, "shock_radius", 425));
            this.expRad = math.max(220, Int.sv(ab, "explosion_radius", 425));
            this.shockDmg = Oh.special(ab, "base_shock_damage");
            this.expDmg = Oh.special(ab, "damage");
            this.disarmDur = Int.sv(ab, "disarm_duration", 0.75);
            this.disarmIcd = Int.sv(ab, "disarm_icd", 2.5);
            this.atkInt = math.max(0.25, Int.sv(ab, "attack_interval", 1.0));
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.readCfg();
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const effRad = Tw.resolveUnitEffectiveRadius(this.GetCaster(), this.shockRad);
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/arc_warden/arc_warden_frostivus_2023/arc_warden_magnetic_frostivus_ring.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(fx, 1, Vector(effRad, 1, 1));
                ParticleManager.SetParticleControl(fx, 15, Vector(80, 190, 255));
                ParticleManager.SetParticleControl(fx, 16, Vector(1, 0, 0));
                this.AddParticle(fx, false, false, -1, false, false);
            }
            this.OnIntervalThink();
            this.StartIntervalThink(this.atkInt);
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.readCfg();
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p === undefined || p.IsNull() || !p.IsAlive() || c === undefined || c.IsNull() || !Int.isCombatActive(c)) {
                return;
            }
            fireArcPylonZap(c, p.GetAbsOrigin(), this.GetAbility(), this.shockRad, this.shockDmg, this.disarmDur, this.disarmIcd);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !p.IsAlive() || this.GetRemainingTime() > FrameTime()) return;
            detonateArcPylon(this.GetCaster(), p.GetAbsOrigin(), this.GetAbility(), this.expRad, this.expDmg, this.disarmDur, this.disarmIcd);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_arc_pylon_thinker")
    class modifier_ot_oh_arc_pylon_thinker extends BaseModifier {
        private shockRad = 425;
        private expRad = 425;
        private shockDmg = 0;
        private expDmg = 0;
        private disarmDur = 0.75;
        private disarmIcd = 2.5;
        private atkInt = 1.0;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (RD.thinkerStates ??= {
                [ModifierState.INVULNERABLE]: true,
                [ModifierState.NO_HEALTH_BAR]: true,
                [ModifierState.NO_UNIT_COLLISION]: true,
                [ModifierState.UNSELECTABLE]: true,
                [ModifierState.NOT_ON_MINIMAP]: true,
            });
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.shockRad = math.max(220, Int.sv(ab, "shock_radius", 425));
            this.expRad = math.max(220, Int.sv(ab, "explosion_radius", 425));
            this.shockDmg = Oh.special(ab, "base_shock_damage");
            this.expDmg = Oh.special(ab, "damage");
            this.disarmDur = Int.sv(ab, "disarm_duration", 0.75);
            this.disarmIcd = Int.sv(ab, "disarm_icd", 2.5);
            this.atkInt = math.max(0.25, Int.sv(ab, "attack_interval", 1.0));

            const p = this.GetParent();
            const c = this.GetCaster();
            if (p === undefined || p.IsNull()) return;
            const pos = p.GetAbsOrigin();
            const effRad = Tw.resolveUnitEffectiveRadius(c, this.shockRad);
            const fieldFx = Oh.createSpellParticle(
                "particles/econ/items/arc_warden/arc_warden_frostivus_2023/arc_warden_magnetic_frostivus_ring.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(c),
            );
            ParticleManager.SetParticleControl(fieldFx, 0, pos);
            ParticleManager.SetParticleControl(fieldFx, 1, Vector(effRad, 1, 1));
            ParticleManager.SetParticleControl(fieldFx, 15, Vector(80, 190, 255));
            ParticleManager.SetParticleControl(fieldFx, 16, Vector(1, 0, 0));
            this.AddParticle(fieldFx, false, false, -1, false, false);

            const corePos = Vector(pos.x, pos.y, pos.z + 72);
            const coreFx = Oh.createSpellParticle(
                "particles/econ/items/arc_warden/arc_warden_frostivus_2023/arc_warden_magnetic_frostivus_sprite.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(c),
            );
            ParticleManager.SetParticleControl(coreFx, 0, corePos);
            ParticleManager.SetParticleControl(coreFx, 1, Vector(math.min(180, effRad * 0.5), 0, 0));
            this.AddParticle(coreFx, false, false, -1, false, false);

            this.OnIntervalThink();
            this.StartIntervalThink(this.atkInt);
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p === undefined || p.IsNull() || c === undefined || c.IsNull() || !Int.isCombatActive(c)) {
                this.Destroy();
                return;
            }
            fireArcPylonZap(c, p.GetAbsOrigin(), this.GetAbility(), this.shockRad, this.shockDmg, this.disarmDur, this.disarmIcd);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            if (this.GetRemainingTime() <= FrameTime()) {
                detonateArcPylon(this.GetCaster(), p.GetAbsOrigin(), this.GetAbility(), this.expRad, this.expDmg, this.disarmDur, this.disarmIcd);
            }
            Oh.safeRemoveOverhaulUnit(p);
        }
    }
}

// ============================================================================
// GROUP 2: Hoodwink E (#6), Sniper E (#7), Slardar Q (#8)
// ============================================================================

function registerRedistGroup2(): void {
    // ------------------------------------------------------------------------
    // 6. HOODWINK E — `ot_hoodwink_scurry` (`hoodwink_clockwork_rollers`)
    //    O(1) Mistwoods Vault + Disjoint + Temp Briar-Tree + Canopy Deflection + Piercing Briar Splinter
    // ------------------------------------------------------------------------

    @registerAbility("ot_hoodwink_scurry")
    class ot_hoodwink_scurry extends BaseAbility {
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const origin = anchor.GetAbsOrigin();
            const targetPos = Int.resolveCastCenter(caster, origin, this.GetCursorTarget(), this.GetCursorPosition(), 650);
            const { ux, uy, dist } = Int.dir2D(origin, targetPos, anchor);

            const vaultDist = math.min(Int.sv(this, "vault_distance", 400), math.max(180, dist > 1 ? dist : 400));
            const treeDur = Int.sv(this, "tree_duration", 6.0);
            const canopyDur = Int.sv(this, "canopy_duration", 2.5);

            // Disjoint incoming projectiles on vault.
            ProjectileManager.ProjectileDodge(anchor);
            Int.playSfx("Hero_Hoodwink.Scurry.Cast", anchor, 0.12, 2);

            // Sprout a real temporary Mistwoods Briar-Tree behind launch edge (unlocks Bushwhack & Acorn bounces!).
            if (treeDur > 0) {
                const treePos = GetGroundPosition(Vector(origin.x - ux * 72, origin.y - uy * 72, origin.z), anchor);
                CreateTempTree(treePos, treeDur);
            }

            // Smooth vault dash (non-proxy, unrooted).
            if (!Oh.isSyntheticOrProxyCast(caster) && !anchor.IsRooted()) {
                anchor.AddNewModifier(caster, this, "modifier_ot_oh_hoodwink_vault_motion", {
                    duration: 0.24,
                    ux,
                    uy,
                    spd: vaultDist / 0.24,
                });
            }

            anchor.AddNewModifier(caster, this, "modifier_ot_oh_hoodwink_canopy", {
                duration: canopyDur,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_hoodwink_vault_motion")
    class modifier_ot_oh_hoodwink_vault_motion extends BaseModifierMotionHorizontal {
        private ux = 1;
        private uy = 0;
        private spd = 1600;
        private cancelKey = "";
        private motionApplied = false;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (RD.phasedStates ??= { [ModifierState.NO_UNIT_COLLISION]: true });
        }
        OnCreated(params?: { ux?: number; uy?: number; spd?: number }): void {
            if (!Tw.IS_SRV) return;
            this.ux = params?.ux ?? 1;
            this.uy = params?.uy ?? 0;
            this.spd = math.max(400, params?.spd ?? 1600);
            this.motionApplied = false;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !this.ApplyHorizontalMotionController()) {
                this.Destroy();
                return;
            }
            this.motionApplied = true;
            this.cancelKey = `hoodwink_vault_${Oh.entIdxOf(p)}`;
            Oh.registerMotionCancelHook(this.cancelKey, () => {
                if (!this.IsNull()) this.Destroy();
            });
        }
        UpdateHorizontalMotion(me: CDOTA_BaseNPC, dt: number): void {
            if (!Tw.IS_SRV || me.IsNull() || !me.IsAlive() || me.IsStunned() || me.IsRooted() || !Int.isCombatActive(me)) {
                this.Destroy();
                return;
            }
            const cur = me.GetAbsOrigin();
            const rawNext = Vector(cur.x + this.ux * this.spd * dt, cur.y + this.uy * this.spd * dt, cur.z);
            const hub = Tw.getItemEventHub();
            const safePos =
                hub !== undefined ? hub.resolveAirSafeGroundPos(rawNext, me, cur) : GetGroundPosition(rawNext, me);
            me.SetAbsOrigin(safePos);
            me.SetForwardVector(Vector(this.ux, this.uy, 0));
        }
        OnHorizontalMotionInterrupted(): void {
            if (Tw.IS_SRV && !this.IsNull()) this.Destroy();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            if (this.cancelKey !== "") Oh.registerMotionCancelHook(this.cancelKey, undefined);
            const p = this.GetParent();
            if (this.motionApplied && p !== undefined && !p.IsNull()) {
                this.motionApplied = false;
                p.RemoveHorizontalMotionController(this);
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.displaceUnitAirSafe(p, p.GetAbsOrigin());
                } else {
                    FindClearSpaceForUnit(p, p.GetAbsOrigin(), true);
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_hoodwink_canopy")
    class modifier_ot_oh_hoodwink_canopy extends BaseModifier {
        private deflectPct = 40;
        private splinterReady = true;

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
            return "hoodwink_scurry";
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (RD.phasedStates ??= { [ModifierState.NO_UNIT_COLLISION]: true });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.canopyFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierIncomingDamage_Percentage(): number {
            return -this.deflectPct;
        }
        OnTooltip(): number {
            return this.deflectPct;
        }
        OnCreated(): void {
            this.deflectPct = Int.sv(this.GetAbility(), "canopy_deflect_pct", 40);
            if (!Tw.IS_SRV) return;
            this.splinterReady = true;
            this.SetStackCount(1);
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull()) {
                const auraFx = Oh.createSpellParticle(
                    "particles/econ/items/hoodwink/hood_2021_blossom/hood_2021_blossom_scurry_aura_dust.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(auraFx, 6, Vector(1, 0, 0));
                this.AddParticle(auraFx, false, false, -1, false, false);
                if (hub !== undefined) {
                    hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
                }
            }
        }
        OnRefresh(): void {
            this.deflectPct = Int.sv(this.GetAbility(), "canopy_deflect_pct", 40);
            if (!Tw.IS_SRV) return;
            this.splinterReady = true;
            this.SetStackCount(1);
        }
        private onAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || !this.splinterReady) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                params.attacker !== p ||
                ab === undefined ||
                ab.IsNull() ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.GetTeamNumber() === p.GetTeamNumber() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                !Int.isCombatActive(p)
            ) {
                return;
            }
            this.splinterReady = false;
            this.SetStackCount(0);

            const origin = p.GetAbsOrigin();
            const { ux, uy } = Int.dir2D(origin, tgt.GetAbsOrigin(), p);
            const dist = Int.sv(ab, "splinter_distance", 750);
            const width = Tw.resolveUnitEffectiveRadius(p, Int.sv(ab, "splinter_width", 140));
            const speed = Int.sv(ab, "splinter_speed", 1600);
            const totalDmg = Oh.special(ab, "bolt_damage");
            const armorShred = Int.sv(ab, "armor_shred", 4);
            const mrShred = Int.sv(ab, "shred_pct", 20);
            const debuffDur = Int.sv(ab, "debuff_duration", 4.0);

            Int.playSfx("Hero_Hoodwink.AcornShot.Cast", p, 0.12, 2);
            Oh.launchOverhaulLinearProj({
                caster: p,
                ability: ab,
                effectName: Oh.spellParticle(
                    "particles/econ/items/hoodwink/hoodwink_2022_immortal/hoodwink_2022_immortal_base_attack_blossom.vpcf",
                ),
                origin: Vector(origin.x, origin.y, origin.z + 64),
                dirX: ux,
                dirY: uy,
                distance: dist,
                speed,
                startWidth: width,
                endWidth: width,
                dmg: totalDmg,
                dmgType: DamageTypes.MAGICAL,
                onHit: (hitTarget, loc, slot) => {
                    if (
                        hitTarget === undefined ||
                        hitTarget.IsNull() ||
                        !hitTarget.IsAlive() ||
                        slot.caster === undefined ||
                        slot.caster.IsNull()
                    ) {
                        return false;
                    }
                    const halfDmg = slot.dmg * 0.5;
                    Oh.dealOverhaulSpellDamage(slot.caster, hitTarget, slot.ability, halfDmg, DamageTypes.PHYSICAL);
                    Oh.dealOverhaulSpellDamage(slot.caster, hitTarget, slot.ability, halfDmg, DamageTypes.MAGICAL);
                    if (!hitTarget.IsNull() && hitTarget.IsAlive() && !hitTarget.IsMagicImmune()) {
                        hitTarget.AddNewModifier(slot.caster, slot.ability, "modifier_ot_oh_hoodwink_mine_shred", {
                            duration: Tw.scaleEnemyDebuffDur(slot.caster, hitTarget, debuffDur),
                            mr: mrShred,
                            ar: armorShred,
                        });
                    }
                    Oh.burstFx({
                        path: "particles/econ/items/hoodwink/hoodwink_2022_immortal/hoodwink_2022_immortal_base_attack_blossom_explosion.vpcf",
                        pos: loc,
                        owner: slot.caster,
                        extraPosCps: [3],
                    });
                    Int.playSfx("Hero_Hoodwink.AcornShot.Target", hitTarget, 0.1, 3);
                    return false;
                },
            });
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.unsubscribeMod(p, this);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_hoodwink_mine_shred")
    class modifier_ot_oh_hoodwink_mine_shred extends UnitAmountModifier {
        private armorShred = 4;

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
            return "hoodwink_scurry";
        }
        OnCreated(params?: { mr?: number; ar?: number }): void {
            super.OnCreated();
            this.armorShred = params?.ar ?? Int.sv(this.GetAbility(), "armor_shred", 4);
            if (!Tw.IS_SRV) return;
            this.setAmount(params?.mr ?? Int.sv(this.GetAbility(), "shred_pct", 20));
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/hoodwink/hood_2021_blossom/hood_2021_blossom_scurry_passive.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(fx, 2, p);
                this.AddParticle(fx, false, false, -1, false, false);
            }
        }
        OnRefresh(params?: { mr?: number; ar?: number }): void {
            this.armorShred = params?.ar ?? Int.sv(this.GetAbility(), "armor_shred", 4);
            if (!Tw.IS_SRV) return;
            this.setAmount(params?.mr ?? Int.sv(this.GetAbility(), "shred_pct", 20));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.shredDualFuncs ??= [
                ModifierFunction.MAGICAL_RESISTANCE_BONUS,
                ModifierFunction.PHYSICAL_ARMOR_BONUS,
                ModifierFunction.TOOLTIP,
                ModifierFunction.TOOLTIP2,
            ]);
        }
        GetModifierMagicalResistanceBonus(): number {
            return -this.amount;
        }
        GetModifierPhysicalArmorBonus(): number {
            return -this.armorShred;
        }
        OnTooltip(): number {
            return this.amount;
        }
        OnTooltip2(): number {
            return this.armorShred;
        }
    }

    // ------------------------------------------------------------------------
    // 7. SNIPER E — `ot_sniper_take_aim` (`sniper_overclock_salvo`, 4-rank Basic)
    //    O(1) Deadeye Calibration: True Strike + Self-Contained Headshot + Piercing Railgun Shot + Basic CD Shave
    // ------------------------------------------------------------------------

    @registerAbility("ot_sniper_take_aim")
    class ot_sniper_take_aim extends BaseAbility {
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const dur = Int.sv(this, "duration", 6.0);
            const rounds = math.max(1, math.floor(Int.sv(this, "rounds", 4)));
            Int.playSfx("Hero_Sniper.TakeAim.Cast", anchor, 0.15, 2);
            anchor.AddNewModifier(caster, this, "modifier_ot_oh_sniper_deadeye", {
                duration: dur,
                cnt: rounds,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_sniper_deadeye")
    class modifier_ot_oh_sniper_deadeye extends BaseModifier {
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
            return "sniper_take_aim";
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (RD.trueStrikeStates ??= { [ModifierState.CANNOT_MISS]: true });
        }
        OnCreated(params?: { cnt?: number }): void {
            if (!Tw.IS_SRV) return;
            this.SetStackCount(math.max(1, math.floor(params?.cnt ?? Int.sv(this.GetAbility(), "rounds", 4))));
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
            }
        }
        OnRefresh(params?: { cnt?: number }): void {
            if (!Tw.IS_SRV) return;
            this.SetStackCount(math.max(1, math.floor(params?.cnt ?? Int.sv(this.GetAbility(), "rounds", 4))));
        }
        private onAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                params.attacker !== p ||
                ab === undefined ||
                ab.IsNull() ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.GetTeamNumber() === p.GetTeamNumber() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                !Int.isCombatActive(p)
            ) {
                return;
            }
            const rem = this.GetStackCount();
            if (rem <= 0) {
                this.Destroy();
                return;
            }
            const nextRem = rem - 1;
            this.SetStackCount(nextRem);

            const origin = p.GetAbsOrigin();
            const tPos = tgt.GetAbsOrigin();
            const launchPos = Vector(origin.x, origin.y, origin.z + 90);
            Oh.burstFx({
                path: "particles/econ/items/sniper/sniper_charlie/sniper_base_attack_launch_charlie.vpcf",
                pos: launchPos,
                owner: p,
                cp1Pos: launchPos,
                extraPosCps: [9],
            });

            // Self-contained Headshot bonus physical damage + mini-knockback/slow (OMG-safe).
            const hsDmg = Oh.special(ab, "bash_damage");
            const hsSlow = Int.sv(ab, "headshot_slow_pct", 60);
            const kbDist = Int.sv(ab, "knockback_dist", 40);
            if (hsDmg > 0) {
                Oh.dealOverhaulSpellDamage(
                    p,
                    tgt,
                    ab,
                    hsDmg,
                    DamageTypes.PHYSICAL,
                    DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL,
                );
            }
            if (!tgt.IsNull() && tgt.IsAlive() && !tgt.IsMagicImmune()) {
                Oh.applyGenericMsSlow(tgt, p, ab, hsSlow, 0.5);
                Int.pushEnemyOutward(p, ab, tgt, origin.x, origin.y, origin.z, kbDist, 0.15);
            }

            // Stack Sighted reticle; trigger high-caliber piercing railgun on 3rd Sighted stack or final Deadeye Round.
            const thresh = math.max(1, math.floor(Int.sv(ab, "hits_required", 3)));
            let sightedStacks = 1;
            if (!tgt.IsNull() && tgt.IsAlive()) {
                const mod = tgt.AddNewModifier(p, ab, "modifier_ot_oh_sniper_sighted", { duration: 5.0 });
                if (mod !== undefined && !mod.IsNull()) {
                    sightedStacks = mod.GetStackCount() + 1;
                    mod.SetStackCount(sightedStacks);
                }
            }

            const fireRailgun = sightedStacks >= thresh || nextRem <= 0;
            if (fireRailgun) {
                if (!tgt.IsNull() && tgt.IsAlive() && sightedStacks >= thresh) {
                    const sm = tgt.FindModifierByNameAndCaster("modifier_ot_oh_sniper_sighted", p);
                    if (sm !== undefined && !sm.IsNull()) sm.Destroy();
                }
                const { ux, uy } = Int.dir2D(origin, tPos, p);
                const rDist = Int.sv(ab, "railgun_distance", 1100);
                const rWidth = Tw.resolveUnitEffectiveRadius(p, Int.sv(ab, "railgun_width", 135));
                const rDmg = Oh.special(ab, "line_damage");
                const execPct = Int.sv(ab, "damage_hp_pct", 10);
                const bossCap = Int.sv(ab, "boss_hp_cap", 350);
                const cdShave = Int.sv(ab, "cd_shave", 1.5);

                Oh.burstFx({
                    path: "particles/econ/items/sniper/sniper_charlie/sniper_base_attack_bulletcase_glow_charlie.vpcf",
                    pos: tPos,
                    owner: p,
                });
                Int.playSfx("Hero_Sniper.AssassinateProjectile", p, 0.12, 2);
                Int.shaveOtherBasicCooldowns(p, ab, cdShave, false);

                Oh.launchOverhaulLinearProj({
                    caster: p,
                    ability: ab,
                    effectName: "",
                    origin: launchPos,
                    dirX: ux,
                    dirY: uy,
                    distance: rDist,
                    speed: 2400,
                    startWidth: rWidth,
                    endWidth: rWidth,
                    dmg: rDmg,
                    dmgType: DamageTypes.PHYSICAL,
                    onHit: (hitTgt, loc, slot) => {
                        if (
                            hitTgt === undefined ||
                            hitTgt.IsNull() ||
                            !hitTgt.IsAlive() ||
                            slot.caster === undefined ||
                            slot.caster.IsNull()
                        ) {
                            return false;
                        }
                        const missHp = math.max(0, hitTgt.GetMaxHealth() - hitTgt.GetHealth());
                        let execBonus = missHp * (execPct * 0.01);
                        if (Oh.isBossUnit(hitTgt) && bossCap > 0) {
                            execBonus = math.min(bossCap, execBonus);
                        }
                        Oh.dealOverhaulSpellDamage(
                            slot.caster,
                            hitTgt,
                            slot.ability,
                            slot.dmg + execBonus,
                            DamageTypes.PHYSICAL,
                        );
                        Oh.burstFx({
                            path: "particles/econ/items/sniper/sniper_charlie/sniper_base_attack_explosion_charlie.vpcf",
                            pos: loc,
                            owner: slot.caster,
                            extraPosCps: [3],
                        });
                        Int.playSfx("Hero_Sniper.AssassinateDamage", hitTgt, 0.1, 3);
                        return false;
                    },
                });
            }

            if (nextRem <= 0) this.Destroy();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.unsubscribeMod(p, this);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_sniper_sighted")
    class modifier_ot_oh_sniper_sighted extends BaseModifier {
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
            return "sniper_take_aim";
        }
        GetEffectName(): string {
            return Oh.spellParticle("particles/econ/items/sniper/sniper_charlie/sniper_crosshair_charlie.vpcf");
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.OVERHEAD_FOLLOW;
        }
    }

    // ------------------------------------------------------------------------
    // 8. SLARDAR Q — `ot_slardar_sprint` (`slardar_depth_charge`)
    //    O(1) Melee Abyssal Tidal Lunge + Puddle Synergy (Hydro-Crush Splash + Hydro-Rend Attacks)
    // ------------------------------------------------------------------------

    @registerAbility("ot_slardar_sprint")
    class ot_slardar_sprint extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 300);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const rawTarget = this.GetCursorTarget();
            if (
                rawTarget !== undefined &&
                !rawTarget.IsNull() &&
                rawTarget.GetTeamNumber() !== caster.GetTeamNumber() &&
                rawTarget.TriggerSpellAbsorb(this)
            ) {
                return;
            }
            const origin = anchor.GetAbsOrigin();
            const rawDest = Int.resolveCastCenter(caster, origin, rawTarget, this.GetCursorPosition(), 650);
            const { ux, uy, dist } = Int.dir2D(origin, rawDest, anchor);
            const maxDist = Int.sv(this, "lunge_distance", 550);
            const effDist = math.min(maxDist, dist);
            const landPos = GetGroundPosition(Vector(origin.x + ux * effDist, origin.y + uy * effDist, origin.z), anchor);

            const surgeDur = Int.sv(this, "surge_duration", 2.5);
            Int.playSfx("Hero_Slardar.Sprint", anchor, 0.12, 2);
            anchor.AddNewModifier(caster, this, "modifier_ot_oh_slardar_surge", { duration: surgeDur });

            if (!Oh.isSyntheticOrProxyCast(caster) && !anchor.IsRooted() && effDist > 80) {
                const dur = math.max(0.14, math.min(0.35, effDist / 1600));
                anchor.AddNewModifier(caster, this, "modifier_ot_oh_slardar_lunge_motion", {
                    duration: dur,
                    ux,
                    uy,
                    spd: effDist / dur,
                });
            } else {
                triggerSlardarLungeImpact(caster, this, landPos);
            }
        }
    }

    function triggerSlardarLungeImpact(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility | undefined, pos: Vector): void {
        if (!Tw.IS_SRV || caster.IsNull() || ab === undefined || ab.IsNull()) return;
        const gPos = GetGroundPosition(pos, caster);
        const radius = Tw.resolveUnitEffectiveRadius(caster, Int.sv(ab, "radius", 300));
        const wakeDmg = Oh.special(ab, "wake_damage");
        const puddleBonusDmg = Oh.special(ab, "bonus_damage");
        const armorShred = Int.sv(ab, "armor_shred", 5);
        const debuffDur = Int.sv(ab, "debuff_duration", 5.0);
        const puddleDur = Int.sv(ab, "puddle_duration", 6.0);

        const existingWR = Int.findSlardarPuddleAt(caster.GetTeamNumber(), gPos, true);
        const totalDmg = wakeDmg + (existingWR !== undefined ? puddleBonusDmg : 0);

        Oh.burstFx({
            path: "particles/econ/items/slardar/slardar_takoyaki/slardar_crush_tako_drops.vpcf",
            pos: gPos,
            owner: caster,
            extraPosCps: [3],
        });
        Int.playSfx("Hero_Slardar.Bash", caster, 0.12, 3);

        const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), gPos, radius, false);
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            Oh.dealOverhaulSpellDamage(caster, e, ab, totalDmg, DamageTypes.PHYSICAL);
            if (!e.IsNull() && e.IsAlive()) {
                e.AddNewModifier(caster, ab, "modifier_ot_oh_slardar_shred", {
                    duration: Tw.scaleEnemyDebuffDur(caster, e, debuffDur),
                    as: armorShred,
                });
                if (existingWR !== undefined && !e.IsMagicImmune()) {
                    const soaked = e.FindModifierByNameAndCaster("modifier_ot_oh_slardar_soaked", caster);
                    if (soaked !== undefined && !soaked.IsNull()) {
                        soaked.SetDuration(math.max(soaked.GetRemainingTime(), 3.0), true);
                    }
                }
            }
        }

        if (existingWR === undefined && puddleDur > 0) {
            const th = CreateModifierThinker(
                caster,
                ab,
                "modifier_ot_oh_slardar_q_pool",
                { duration: puddleDur, r: radius },
                gPos,
                caster.GetTeamNumber(),
                false,
            );
            Oh.registerTransientOverhaulEntity(th);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_slardar_lunge_motion")
    class modifier_ot_oh_slardar_lunge_motion extends BaseModifierMotionHorizontal {
        private ux = 1;
        private uy = 0;
        private spd = 1600;
        private cancelKey = "";
        private impacted = false;
        private motionApplied = false;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (RD.phasedStates ??= { [ModifierState.NO_UNIT_COLLISION]: true });
        }
        OnCreated(params?: { ux?: number; uy?: number; spd?: number }): void {
            if (!Tw.IS_SRV) return;
            this.ux = params?.ux ?? 1;
            this.uy = params?.uy ?? 0;
            this.spd = math.max(500, params?.spd ?? 1600);
            this.impacted = false;
            this.motionApplied = false;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !this.ApplyHorizontalMotionController()) {
                this.Destroy();
                return;
            }
            this.motionApplied = true;
            this.cancelKey = `slardar_lunge_${Oh.entIdxOf(p)}`;
            Oh.registerMotionCancelHook(this.cancelKey, () => {
                this.impacted = true;
                if (!this.IsNull()) this.Destroy();
            });
        }
        UpdateHorizontalMotion(me: CDOTA_BaseNPC, dt: number): void {
            if (!Tw.IS_SRV || me.IsNull() || !me.IsAlive() || me.IsStunned() || me.IsRooted() || !Int.isCombatActive(me)) {
                this.Destroy();
                return;
            }
            const cur = me.GetAbsOrigin();
            const rawNext = Vector(cur.x + this.ux * this.spd * dt, cur.y + this.uy * this.spd * dt, cur.z);
            const hub = Tw.getItemEventHub();
            const safePos =
                hub !== undefined ? hub.resolveAirSafeGroundPos(rawNext, me, cur) : GetGroundPosition(rawNext, me);
            me.SetAbsOrigin(safePos);
            me.SetForwardVector(Vector(this.ux, this.uy, 0));
        }
        OnHorizontalMotionInterrupted(): void {
            if (Tw.IS_SRV && !this.IsNull()) this.Destroy();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            if (this.cancelKey !== "") Oh.registerMotionCancelHook(this.cancelKey, undefined);
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p !== undefined && !p.IsNull()) {
                if (this.motionApplied) {
                    this.motionApplied = false;
                    p.RemoveHorizontalMotionController(this);
                    const hub = Tw.getItemEventHub();
                    if (hub !== undefined) {
                        hub.displaceUnitAirSafe(p, p.GetAbsOrigin());
                    } else {
                        FindClearSpaceForUnit(p, p.GetAbsOrigin(), true);
                    }
                }
                if (!this.impacted && p.IsAlive() && c !== undefined && !c.IsNull() && Int.isCombatActive(c)) {
                    this.impacted = true;
                    triggerSlardarLungeImpact(c, this.GetAbility(), p.GetAbsOrigin());
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_slardar_q_pool")
    class modifier_ot_oh_slardar_q_pool extends BaseModifier {
        private puddleId = 0;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params?: { r?: number }): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p === undefined || p.IsNull() || c === undefined || c.IsNull()) return;
            const pos = p.GetAbsOrigin();
            const rad = params?.r ?? 300;
            this.puddleId = Int.registerSlardarPuddle(c.GetTeamNumber(), pos.x, pos.y, rad, this.GetDuration(), false);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            if (this.puddleId > 0) Int.unregisterSlardarPuddle(this.puddleId);
            Oh.safeRemoveOverhaulUnit(this.GetParent());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_slardar_surge")
    class modifier_ot_oh_slardar_surge extends BaseModifier {
        private nextRendAt = 0;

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
            return "slardar_sprint";
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (RD.phasedStates ??= { [ModifierState.NO_UNIT_COLLISION]: true });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.slowImmFuncs ??= [ModifierFunction.SLOW_RESISTANCE_STACKING]);
        }
        GetModifierSlowResistance_Stacking(): number {
            return 100;
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.nextRendAt = 0;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const auraFx = Oh.createSpellParticle(
                    "particles/econ/items/slardar/slardar_ti10_head/slardar_ti10_amp_shark.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(auraFx, 1, pos);
                ParticleManager.SetParticleControl(auraFx, 5, pos);
                this.AddParticle(auraFx, false, false, -1, false, false);
                if (hub !== undefined) {
                    hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
                }
            }
        }
        private onAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                params.attacker !== p ||
                ab === undefined ||
                ab.IsNull() ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.GetTeamNumber() === p.GetTeamNumber() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                !Int.isCombatActive(p)
            ) {
                return;
            }
            const inPool =
                Int.findSlardarPuddleAt(p.GetTeamNumber(), p.GetAbsOrigin(), false) !== undefined ||
                Int.findSlardarPuddleAt(p.GetTeamNumber(), tgt.GetAbsOrigin(), false) !== undefined ||
                tgt.HasModifier("modifier_ot_oh_slardar_soaked");
            if (!inPool) return;

            const rendDmg = Oh.special(ab, "strike_damage");
            if (rendDmg > 0) {
                Oh.dealOverhaulSpellDamage(
                    p,
                    tgt,
                    ab,
                    rendDmg,
                    DamageTypes.PHYSICAL,
                    DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL,
                );
            }
            if (!tgt.IsNull() && tgt.IsAlive()) {
                tgt.AddNewModifier(p, ab, "modifier_ot_oh_slardar_shred", {
                    duration: Tw.scaleEnemyDebuffDur(p, tgt, Int.sv(ab, "debuff_duration", 5.0)),
                    as: Int.sv(ab, "armor_shred", 5),
                });
            }
            Oh.burstFx({
                path: "particles/econ/items/slardar/slardar_takoyaki/slardar_crush_tako_ground_dust_swirl.vpcf",
                pos: tgt.GetAbsOrigin(),
                owner: p,
            });
            Int.playSfx("Hero_Slardar.Bash", tgt, 0.15, 2);

            const now = GameRules.GetGameTime();
            if (now >= this.nextRendAt) {
                this.nextRendAt = now + 0.5;
                const shave = Int.sv(ab, "cd_shave", 1.0);
                const rem = ab.GetCooldownTimeRemaining();
                if (rem > 0.05 && shave > 0) {
                    ab.EndCooldown();
                    const nextRem = math.max(0, rem - shave);
                    if (nextRem > 0.05) ab.StartCooldown(nextRem);
                }
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.unsubscribeMod(p, this);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_slardar_shred")
    class modifier_ot_oh_slardar_shred extends UnitAmountModifier {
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
            return "slardar_sprint";
        }
        GetEffectName(): string {
            return Oh.spellParticle("particles/econ/items/slardar/slardar_ti10_head/slardar_ti10_broken_shield.vpcf");
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.OVERHEAD_FOLLOW;
        }
        OnCreated(params?: { as?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.setAmount(params?.as ?? Int.sv(this.GetAbility(), "armor_shred", 5));
        }
        OnRefresh(params?: { as?: number }): void {
            if (!Tw.IS_SRV) return;
            this.setAmount(params?.as ?? Int.sv(this.GetAbility(), "armor_shred", 5));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.armorTooltipFuncs ??= [ModifierFunction.PHYSICAL_ARMOR_BONUS, ModifierFunction.TOOLTIP]);
        }
        GetModifierPhysicalArmorBonus(): number {
            return -this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }
}

// ============================================================================
// GROUP 2b: Slardar W (#9) & Slardar R (#10) — KEEP_FIX with unique VFX,
// BKB-safe Soak, 0.15s collapse pad, AoE scaling & Q-puddle synergy.
// ============================================================================

function registerRedistGroup2b(): void {
    function applySlardarSoakCore(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility,
        target: CDOTA_BaseNPC,
        soakDur: number,
        ms: number,
        as: number,
    ): CDOTA_Buff | undefined {
        if (soakDur <= 0 || target.IsNull() || !target.IsAlive() || target.IsMagicImmune()) return undefined;
        const wanted = soakDur + 0.15;
        const existing = target.FindModifierByNameAndCaster("modifier_ot_oh_slardar_soaked", caster);
        const finalDur =
            existing !== undefined && !existing.IsNull() ? math.max(wanted, existing.GetRemainingTime()) : wanted;
        return target.AddNewModifier(caster, ab, "modifier_ot_oh_slardar_soaked", {
            duration: finalDur,
            ms,
            as,
        });
    }

    function applySlardarHazeCore(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility,
        target: CDOTA_BaseNPC,
        dur: number,
        armorRed: number,
    ): CDOTA_Buff | undefined {
        if (dur <= 0 || target.IsNull() || !target.IsAlive()) return undefined;
        const existing = target.FindModifierByNameAndCaster("modifier_ot_oh_slardar_haze", caster);
        const finalDur =
            existing !== undefined && !existing.IsNull() ? math.max(dur, existing.GetRemainingTime()) : dur;
        return target.AddNewModifier(caster, ab, "modifier_ot_oh_slardar_haze", {
            duration: finalDur,
            ar: armorRed,
        });
    }

    function collapseSlardarRiptideCore(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        pos: Vector,
        radius: number,
        dmg: number,
        rootDur: number,
    ): void {
        if (dmg <= 0 && rootDur <= 0) return;
        Int.playSfx("Hero_Slardar.Bash", caster, 0.12, 3);
        const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, radius, false);
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            const soaked = rootDur > 0 ? e.FindModifierByNameAndCaster("modifier_ot_oh_slardar_soaked", caster) : undefined;
            Oh.dealOverhaulSpellDamage(caster, e, ab, dmg, DamageTypes.PHYSICAL);
            if (soaked === undefined || soaked.IsNull()) continue;
            if (soaked.GetRemainingTime() <= 0.2) {
                soaked.Destroy();
            }
            if (e.IsNull() || !e.IsAlive() || e.IsMagicImmune()) continue;
            const scaledRoot = Tw.scaleEnemyDebuffDur(caster, e, rootDur);
            if (scaledRoot <= 0) continue;
            const curRoot = e.FindModifierByName("modifier_rooted");
            const finalRoot =
                curRoot !== undefined && !curRoot.IsNull() ? math.max(scaledRoot, curRoot.GetRemainingTime()) : scaledRoot;
            e.AddNewModifier(caster, ab, "modifier_rooted", { duration: finalRoot });
        }
    }

    // ------------------------------------------------------------------------
    // 9. SLARDAR W — `ot_slardar_slithereen_crush` (`slardar_riptide_crush`, KEEP_FIX)
    // ------------------------------------------------------------------------

    @registerAbility("ot_slardar_slithereen_crush")
    class ot_slardar_slithereen_crush extends BaseAbility {
        GetAOERadius(): number {
            return Oh.special(this, "radius");
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const pos = GetGroundPosition(caster.GetAbsOrigin(), caster);
            const radius = Tw.resolveUnitEffectiveRadius(caster, Oh.special(this, "radius"));
            const dmg = Oh.special(this, "damage");
            const stunDur = Oh.special(this, "stun_duration");
            const soakDur = Oh.special(this, "soak_duration");
            const ms = Oh.special(this, "soak_move_slow_pct");
            const as = Oh.special(this, "soak_attack_slow");
            const puddleDur = Oh.special(this, "puddle_duration");
            const scepter = Int.hasScepter(caster);
            const wPuddleRad = Tw.resolveUnitEffectiveRadius(
                caster,
                Oh.special(this, "puddle_radius") + (scepter ? Oh.special(this, "scepter_puddle_radius_bonus") : 0),
            );

            Oh.burstFx({
                path: "particles/econ/items/slardar/slardar_takoyaki/slardar_crush_tako.vpcf",
                pos,
                owner: caster,
                radiusCp: 1,
                radius,
                extraPosCps: [2, 3],
            });
            Int.playSfx("Hero_Slardar.Slithereen_Crush", caster, 0.12, 3);

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, radius, false);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                Oh.dealOverhaulSpellDamage(caster, e, this, dmg, DamageTypes.PHYSICAL);
                if (e.IsNull() || !e.IsAlive()) continue;
                if (stunDur > 0 && !e.IsMagicImmune()) {
                    e.AddNewModifier(caster, this, "modifier_stunned", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, stunDur),
                    });
                }
                applySlardarSoakCore(caster, this, e, soakDur, ms, as);
            }

            // If Scepter enlarges puddle past crush radius, soak any outer-ring enemies once.
            if (wPuddleRad > radius + 1 && soakDur > 0) {
                const outer = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, wPuddleRad, true);
                for (let i = 0; i < outer.length; i++) {
                    applySlardarSoakCore(caster, this, outer[i], soakDur, ms, as);
                }
            }

            if (puddleDur > 0 && wPuddleRad > 0) {
                const th = CreateModifierThinker(
                    caster,
                    this,
                    "modifier_ot_oh_slardar_riptide_thinker",
                    {
                        duration: puddleDur,
                        r: wPuddleRad,
                        cd: Oh.special(this, "collapse_damage"),
                        rd: Oh.special(this, "collapse_root_duration"),
                    },
                    pos,
                    caster.GetTeamNumber(),
                    false,
                );
                Oh.registerTransientOverhaulEntity(th);
            }

            if (!Int.hasShard(caster) || enemies.length === 0) return;

            const shardAmpDur = Oh.special(this, "shard_amp_duration");
            const shardMaxPuddles = math.floor(Oh.special(this, "shard_max_puddles"));
            if (shardAmpDur <= 0 && shardMaxPuddles <= 0) return;

            const ultAb = caster.FindAbilityByName("ot_slardar_amplify_damage");
            const hasUlt = ultAb !== undefined && !ultAb.IsNull() && ultAb.GetLevel() > 0;
            const srcAb: CDOTABaseAbility = hasUlt ? ultAb : this;

            if (shardAmpDur > 0) {
                const hazeArmor = hasUlt ? Oh.special(ultAb, "armor_reduction") : Oh.special(this, "shard_armor_reduction");
                let hazedAny = false;
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    if (e.IsNull() || !e.IsAlive()) continue;
                    const hMod = applySlardarHazeCore(
                        caster,
                        srcAb,
                        e,
                        Tw.scaleEnemyDebuffDur(caster, e, shardAmpDur),
                        hazeArmor,
                    ) as (CDOTA_Buff & { claimShardFx?: () => boolean }) | undefined;
                    if (hMod !== undefined && !hMod.IsNull() && hMod.claimShardFx !== undefined && hMod.claimShardFx()) {
                        const shardFx = Oh.createSpellParticle(
                            "particles/econ/events/fall_2022/fall_2022_emblem_effect_loadout_dry_ice_ground.vpcf",
                            ParticleAttachment.ABSORIGIN_FOLLOW,
                            e,
                        );
                        hMod.AddParticle(shardFx, false, false, -1, false, false);
                    }
                    hazedAny = true;
                }
                if (hazedAny) Int.playSfx("Hero_Slardar.Amplify_Damage", caster, 0.12, 3);
            }

            if (shardMaxPuddles <= 0) return;
            const sPuddleDur = hasUlt ? Oh.special(ultAb, "puddle_duration") : Oh.special(this, "shard_puddle_duration");
            const sPuddleRad = Tw.resolveUnitEffectiveRadius(
                caster,
                (hasUlt ? Oh.special(ultAb, "puddle_radius") : Oh.special(this, "shard_puddle_radius")) +
                    (scepter
                        ? hasUlt
                            ? Oh.special(ultAb, "scepter_puddle_radius_bonus")
                            : Oh.special(this, "shard_scepter_puddle_radius_bonus")
                        : 0),
            );
            const sSoakDur = hasUlt ? Oh.special(ultAb, "soak_duration") : soakDur;
            const sSoakMs = hasUlt ? Oh.special(ultAb, "soak_move_slow_pct") : ms;
            const sSoakAs = hasUlt ? Oh.special(ultAb, "soak_attack_slow") : as;
            const sCollapseDmg = hasUlt ? Oh.special(ultAb, "collapse_damage") : Oh.special(this, "shard_collapse_damage");
            const sCollapseRoot = hasUlt
                ? Oh.special(ultAb, "collapse_root_duration")
                : Oh.special(this, "shard_collapse_root_duration");

            const used: Record<number, boolean | undefined> = {};
            for (let p = 0; p < shardMaxPuddles; p++) {
                let bestIdx = -1;
                let bestHero = false;
                let bestDistSq = 1e18;
                for (let i = 0; i < enemies.length; i++) {
                    if (used[i]) continue;
                    const e = enemies[i];
                    if (e.IsNull() || !e.IsAlive()) continue;
                    const isH = e.IsRealHero() || e.IsHero();
                    const ep = e.GetAbsOrigin();
                    const dx = ep.x - pos.x;
                    const dy = ep.y - pos.y;
                    const dSq = dx * dx + dy * dy;
                    if (bestIdx < 0 || (isH && !bestHero) || (isH === bestHero && dSq < bestDistSq)) {
                        bestIdx = i;
                        bestHero = isH;
                        bestDistSq = dSq;
                    }
                }
                if (bestIdx < 0) break;
                used[bestIdx] = true;
                const spPos = GetGroundPosition(enemies[bestIdx].GetAbsOrigin(), caster);
                if (sSoakDur > 0) {
                    const sTargets = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), spPos, sPuddleRad, true);
                    for (let j = 0; j < sTargets.length; j++) {
                        applySlardarSoakCore(caster, srcAb, sTargets[j], sSoakDur, sSoakMs, sSoakAs);
                    }
                }
                if (sPuddleDur > 0 && sPuddleRad > 0) {
                    const th = CreateModifierThinker(
                        caster,
                        srcAb,
                        "modifier_ot_oh_slardar_r_puddle_thinker",
                        { duration: sPuddleDur, r: sPuddleRad, cd: sCollapseDmg, rd: sCollapseRoot },
                        spPos,
                        caster.GetTeamNumber(),
                        false,
                    );
                    Oh.registerTransientOverhaulEntity(th);
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_slardar_soaked")
    class modifier_ot_oh_slardar_soaked extends BaseModifier {
        private moveSlow = 0;
        private attackSlow = 0;
        private hasBubbleFx = false;

        public claimBubbleFx(): boolean {
            if (!Tw.IS_SRV || this.hasBubbleFx) return false;
            this.hasBubbleFx = true;
            return true;
        }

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
            return "slardar_slithereen_crush";
        }
        OnCreated(params?: { ms?: number; as?: number }): void {
            if (!Tw.IS_SRV) return;
            this.SetHasCustomTransmitterData(true);
            const ab = this.GetAbility();
            this.moveSlow = params?.ms ?? Oh.special(ab, "soak_move_slow_pct");
            this.attackSlow = params?.as ?? Oh.special(ab, "soak_attack_slow");
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const soakFx = Oh.createSpellParticle(
                    "particles/econ/items/slardar/slardar_ti10_head/slardar_ti10_gold_amp_shark.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(soakFx, 1, pos);
                ParticleManager.SetParticleControl(soakFx, 5, pos);
                this.AddParticle(soakFx, false, false, -1, false, false);
            }
        }
        OnRefresh(params?: { ms?: number; as?: number }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            const ms = math.max(this.moveSlow, params?.ms ?? Oh.special(ab, "soak_move_slow_pct"));
            const as = math.max(this.attackSlow, params?.as ?? Oh.special(ab, "soak_attack_slow"));
            if (ms === this.moveSlow && as === this.attackSlow) return;
            this.moveSlow = ms;
            this.attackSlow = as;
            this.SendBuffRefreshToClients();
        }
        AddCustomTransmitterData(): { ms: number; as: number } {
            return packTransmitterNumbers({ ms: this.moveSlow, as: this.attackSlow });
        }
        HandleCustomTransmitterData(data: { ms?: number; as?: number }): void {
            const v = unpackNumbers(data);
            this.moveSlow = v?.ms ?? 0;
            this.attackSlow = v?.as ?? 0;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.soakFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
                ModifierFunction.TOOLTIP,
                ModifierFunction.TOOLTIP2,
            ]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.moveSlow;
        }
        GetModifierAttackSpeedBonus_Constant(): number {
            return -this.attackSlow;
        }
        OnTooltip(): number {
            return this.moveSlow;
        }
        OnTooltip2(): number {
            return this.attackSlow;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_slardar_riptide_thinker")
    class modifier_ot_oh_slardar_riptide_thinker extends BaseModifier {
        private radius = 0;
        private collapseDmg = 0;
        private rootDur = 0;
        private puddleId = 0;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params?: { r?: number; cd?: number; rd?: number }): void {
            if (!Tw.IS_SRV) return;
            this.radius = params?.r ?? 0;
            this.collapseDmg = params?.cd ?? 0;
            this.rootDur = params?.rd ?? 0;
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p === undefined || p.IsNull()) return;
            const pos = p.GetAbsOrigin();
            if (c !== undefined && !c.IsNull() && this.radius > 0) {
                this.puddleId = Int.registerSlardarPuddle(c.GetTeamNumber(), pos.x, pos.y, this.radius, this.GetDuration(), true);
            }
            const puddleFx = Oh.createSpellParticle(
                "particles/econ/items/slardar/slardar_ti10_head/slardar_ti10_gold_rope_a.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(c),
            );
            ParticleManager.SetParticleControl(puddleFx, 0, pos);
            ParticleManager.SetParticleControl(puddleFx, 1, pos);
            ParticleManager.SetParticleControl(puddleFx, 2, pos);
            this.AddParticle(puddleFx, false, false, -1, false, false);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            if (this.puddleId > 0) Int.unregisterSlardarPuddle(this.puddleId);
            const p = this.GetParent();
            const c = this.GetCaster();
            if (
                p !== undefined &&
                !p.IsNull() &&
                c !== undefined &&
                !c.IsNull() &&
                this.GetRemainingTime() <= FrameTime() &&
                Int.isCombatActive(c)
            ) {
                const pos = p.GetAbsOrigin();
                Oh.burstFx({
                    path: "particles/econ/items/slardar/slardar_takoyaki/slardar_crush_tako_puddle.vpcf",
                    pos,
                    owner: c,
                    extraPosCps: [3],
                });
                collapseSlardarRiptideCore(c, this.GetAbility(), pos, this.radius, this.collapseDmg, this.rootDur);
            }
            Oh.safeRemoveOverhaulUnit(p);
        }
    }

    // ------------------------------------------------------------------------
    // 10. SLARDAR R — `ot_slardar_amplify_damage` (`slardar_corrosive_tide`, KEEP_FIX)
    // ------------------------------------------------------------------------

    @registerAbility("ot_slardar_amplify_damage")
    class ot_slardar_amplify_damage extends BaseAbility {
        GetAOERadius(): number {
            const baseRad = Oh.special(this, "puddle_radius");
            return baseRad + (Int.hasScepter(this.GetCaster()) ? Oh.special(this, "scepter_puddle_radius_bonus") : 0);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            const target = this.GetCursorTarget();
            if (caster === undefined || caster.IsNull() || target === undefined || target.IsNull() || !target.IsAlive()) {
                return;
            }
            if (target.TriggerSpellAbsorb(this)) return;

            const tPos = GetGroundPosition(target.GetAbsOrigin(), caster);
            Int.playSfx("Hero_Slardar.Amplify_Damage", target, 0.12, 3);
            Oh.burstFx({
                path: "particles/econ/items/slardar/slardar_takoyaki/slardar_crush_tako_shockwave_ring.vpcf",
                pos: tPos,
                owner: caster,
            });

            const dur = Tw.scaleEnemyDebuffDur(caster, target, Oh.special(this, "duration"));
            applySlardarHazeCore(caster, this, target, dur, Oh.special(this, "armor_reduction"));

            const puddleRad = Tw.resolveUnitEffectiveRadius(
                caster,
                Oh.special(this, "puddle_radius") +
                    (Int.hasScepter(caster) ? Oh.special(this, "scepter_puddle_radius_bonus") : 0),
            );
            const soakDur = Oh.special(this, "soak_duration");
            const ms = Oh.special(this, "soak_move_slow_pct");
            const as = Oh.special(this, "soak_attack_slow");
            if (soakDur > 0 && puddleRad > 0) {
                const soakedTargets = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), tPos, puddleRad, true);
                for (let i = 0; i < soakedTargets.length; i++) {
                    const st = soakedTargets[i];
                    const sm = applySlardarSoakCore(caster, this, st, soakDur, ms, as) as
                        | (CDOTA_Buff & { claimBubbleFx?: () => boolean })
                        | undefined;
                    if (sm !== undefined && !sm.IsNull() && sm.claimBubbleFx !== undefined && sm.claimBubbleFx()) {
                        const bubFx = Oh.createSpellParticle(
                            "particles/econ/events/fall_2022/forcestaff/forcestaff_bubbles_fall2022.vpcf",
                            ParticleAttachment.ABSORIGIN_FOLLOW,
                            st,
                        );
                        sm.AddParticle(bubFx, false, false, -1, false, false);
                    }
                }
            }

            const puddleDur = Oh.special(this, "puddle_duration");
            if (puddleDur > 0 && puddleRad > 0) {
                const th = CreateModifierThinker(
                    caster,
                    this,
                    "modifier_ot_oh_slardar_r_puddle_thinker",
                    {
                        duration: puddleDur,
                        r: puddleRad,
                        cd: Oh.special(this, "collapse_damage"),
                        rd: Oh.special(this, "collapse_root_duration"),
                    },
                    tPos,
                    caster.GetTeamNumber(),
                    false,
                );
                Oh.registerTransientOverhaulEntity(th);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_slardar_haze")
    class modifier_ot_oh_slardar_haze extends UnitAmountModifier {
        private hasShardFx = false;

        public claimShardFx(): boolean {
            if (!Tw.IS_SRV || this.hasShardFx) return false;
            this.hasShardFx = true;
            return true;
        }
        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetPriority(): ModifierPriority {
            return ModifierPriority.HIGH;
        }
        GetTexture(): string {
            return "slardar_amplify_damage";
        }
        GetEffectName(): string {
            return Oh.spellParticle(
                "particles/econ/items/slardar/slardar_ti10_head/slardar_ti10_gold_broken_shield.vpcf",
            );
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.OVERHEAD_FOLLOW;
        }
        OnCreated(params?: { ar?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.setAmount(params?.ar ?? Oh.special(this.GetAbility(), "armor_reduction"));
        }
        OnRefresh(params?: { ar?: number }): void {
            if (!Tw.IS_SRV) return;
            const ar = params?.ar ?? Oh.special(this.GetAbility(), "armor_reduction");
            this.setAmount(math.max(this.amount, ar));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.hazeFuncs ??= [
                ModifierFunction.PHYSICAL_ARMOR_BONUS,
                ModifierFunction.PROVIDES_FOW_POSITION,
                ModifierFunction.TOOLTIP,
            ]);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (RD.hazeStates ??= {
                [ModifierState.PROVIDES_VISION]: true,
                [ModifierState.INVISIBLE]: false,
            });
        }
        GetModifierPhysicalArmorBonus(): number {
            return -this.amount;
        }
        GetModifierProvidesFOWVision(): 0 | 1 {
            return 1;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_slardar_r_puddle_thinker")
    class modifier_ot_oh_slardar_r_puddle_thinker extends BaseModifier {
        private radius = 0;
        private collapseDmg = 0;
        private rootDur = 0;
        private puddleId = 0;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params?: { r?: number; cd?: number; rd?: number }): void {
            if (!Tw.IS_SRV) return;
            this.radius = params?.r ?? 0;
            this.collapseDmg = params?.cd ?? 0;
            this.rootDur = params?.rd ?? 0;
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p === undefined || p.IsNull()) return;
            const pos = p.GetAbsOrigin();
            if (c !== undefined && !c.IsNull() && this.radius > 0) {
                this.puddleId = Int.registerSlardarPuddle(c.GetTeamNumber(), pos.x, pos.y, this.radius, this.GetDuration(), true);
            }
            const puddleFx = Oh.createSpellParticle(
                "particles/units/heroes/hero_slardar/slardar_water_puddle.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(c),
            );
            ParticleManager.SetParticleControl(puddleFx, 0, pos);
            ParticleManager.SetParticleControl(puddleFx, 1, Vector(this.radius, 1, 1));
            ParticleManager.SetParticleControl(puddleFx, 2, Vector(this.GetDuration(), 0, 0));
            ParticleManager.SetParticleControl(puddleFx, 15, Vector(40, 150, 255));
            ParticleManager.SetParticleControl(puddleFx, 16, Vector(1, 0, 0));
            this.AddParticle(puddleFx, false, false, -1, false, false);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            if (this.puddleId > 0) Int.unregisterSlardarPuddle(this.puddleId);
            const p = this.GetParent();
            const c = this.GetCaster();
            if (
                p !== undefined &&
                !p.IsNull() &&
                c !== undefined &&
                !c.IsNull() &&
                this.GetRemainingTime() <= FrameTime() &&
                Int.isCombatActive(c)
            ) {
                const pos = p.GetAbsOrigin();
                Oh.burstFx({
                    path: "particles/econ/items/slardar/slardar_takoyaki_gold/slardar_crush_tako_puddle_gold.vpcf",
                    pos,
                    owner: c,
                    extraPosCps: [3],
                });
                collapseSlardarRiptideCore(c, this.GetAbility(), pos, this.radius, this.collapseDmg, this.rootDur);
            }
            Oh.safeRemoveOverhaulUnit(p);
        }
    }
}

// ============================================================================
// GROUP 3a: Undying Q (#11), Night Stalker R (#12), Marci E (#13)
// ============================================================================

function registerRedistGroup3a(): void {
    // ------------------------------------------------------------------------
    // 11. UNDYING Q — `ot_undying_decay` (`undying_plague_mire`)
    //     O(1) Zero-Polling Withered Flesh Slam + Necrotic Barrier + Corpse Contagion + Scepter
    // ------------------------------------------------------------------------

    @registerAbility("ot_undying_decay")
    class ot_undying_decay extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 375);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const pos = Int.resolveCastCenter(caster, anchor.GetAbsOrigin(), this.GetCursorTarget(), this.GetCursorPosition(), 750);

            const radius = Tw.resolveUnitEffectiveRadius(caster, Int.sv(this, "radius", 375));
            const dmg = Oh.special(this, "damage");
            const witherDur = Int.sv(this, "wither_duration", 12.0);
            const hasScepter = Int.hasScepter(caster);
            const maxStacks =
                math.floor(Int.sv(this, "wither_max_stacks", 5)) +
                (hasScepter ? math.floor(Int.sv(this, "scepter_wither_cap_bonus", 3)) : 0);
            const barrierMult = hasScepter ? Int.sv(this, "scepter_scale_mult", 2.0) : 1.0;
            const barrierPerHit = Oh.special(this, "return_barrier_per_hit") * barrierMult;
            const maxBarrier = Oh.special(this, "max_shield") * barrierMult;
            const siphonHealPct = hasScepter ? Int.sv(this, "damage_to_heal", 35) : 0;
            const zombieDur = hasScepter ? Int.sv(this, "scepter_zombie_duration", 8.0) : 0;

            Oh.burstFx({
                path: "particles/econ/items/undying/undying_pale_augur/undying_pale_augur_decay_cast.vpcf",
                pos,
                owner: caster,
                radiusCp: 3,
                radius,
            });
            Oh.burstFx({
                path: "particles/econ/items/undying/fall20_undying_head/fall20_undying_soul_rip_damage_impact_ground.vpcf",
                pos,
                owner: caster,
            });
            Int.playSfx("Hero_Undying.Decay.Cast", anchor, 0.15, 2);

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, radius, true);
            if (enemies.length === 0) return;

            let totalBarrier = 0;
            let totalSiphonHeal = 0;
            let zombiesSpawned = 0;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                const dealt = Oh.dealOverhaulSpellDamage(caster, e, this, dmg, DamageTypes.MAGICAL);
                totalBarrier += barrierPerHit;
                if (hasScepter && dealt > 0) {
                    totalSiphonHeal += dealt * (siphonHealPct * 0.01);
                    Oh.burstFx({
                        path: "particles/econ/items/undying/direstones_corruption/direstones_corruption_decay_xfer.vpcf",
                        pos: e.GetAbsOrigin(),
                        owner: caster,
                        cp1Hitloc: anchor,
                        cp3Hitloc: anchor,
                        extraPosCps: [2],
                    });
                }
                if (!e.IsNull() && e.IsAlive()) {
                    e.AddNewModifier(caster, this, "modifier_ot_oh_undying_mire_shred", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, witherDur),
                        cap: maxStacks,
                    });

                    if (hasScepter && zombieDur > 0 && zombiesSpawned < 4 && Oh.countsAsHeroForOverhaul(e, 1)) {
                        const hp = math.max(Oh.hook.wardMinHealth, math.floor(anchor.GetMaxHealth() * 0.1));
                        const atk = math.max(Oh.hook.wardMinAttack, math.floor(dmg * 0.25));
                        const z = Oh.spawnRoundBoundSummon(
                            caster,
                            "npc_dota_unit_undying_zombie",
                            e.GetAbsOrigin(),
                            zombieDur,
                            hp,
                            atk,
                            atk,
                            2,
                            true,
                        );
                        if (z !== undefined && !z.IsNull()) {
                            Oh.inheritOverhaulEnemyFlag(z, caster);
                            z.MoveToTargetToAttack(e);
                            zombiesSpawned += 1;
                        }
                    }
                }
            }

            if (totalBarrier > 0 && !anchor.IsNull() && anchor.IsAlive()) {
                Oh.applyOverhaulAllBarrier(anchor, caster, this, totalBarrier, witherDur, maxBarrier);
            }
            if (totalSiphonHeal > 0 && !anchor.IsNull() && anchor.IsAlive()) {
                anchor.HealWithParams(totalSiphonHeal, this, false, true, caster, false);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_undying_mire_shred")
    class modifier_ot_oh_undying_mire_shred extends UnitAmountModifier {
        private ampPerStack = 6;
        private healCutPct = 20;
        private maxStacks = 5;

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
            return "undying_decay";
        }
        GetEffectName(): string {
            return Oh.spellParticle(
                "particles/econ/items/undying/undying_scourge/undying_scourge_blade_energy.vpcf",
            );
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        private syncAmp(): void {
            const stacks = math.max(1, this.GetStackCount());
            this.setAmount(stacks * this.ampPerStack);
        }
        OnCreated(params?: { cap?: number }): void {
            super.OnCreated();
            const ab = this.GetAbility();
            this.ampPerStack = Int.sv(ab, "wither_amp_pct", 6);
            this.healCutPct = Int.sv(ab, "heal_cut_pct", 20);
            this.maxStacks = math.max(1, params?.cap ?? math.floor(Int.sv(ab, "wither_max_stacks", 5)));
            if (!Tw.IS_SRV) return;
            this.SetStackCount(1);
            this.syncAmp();
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.subscribeTarget(p, "ON_DEATH", this, this.onHostDeath);
            }
        }
        OnRefresh(params?: { cap?: number }): void {
            const ab = this.GetAbility();
            this.ampPerStack = Int.sv(ab, "wither_amp_pct", 6);
            this.healCutPct = Int.sv(ab, "heal_cut_pct", 20);
            if (params?.cap !== undefined) this.maxStacks = math.max(this.maxStacks, params.cap);
            if (!Tw.IS_SRV) return;
            this.SetStackCount(math.min(this.maxStacks, this.GetStackCount() + 1));
            this.syncAmp();
        }
        OnStackCountChanged(_oldStackCount: number): void {
            if (!Tw.IS_SRV) return;
            this.syncAmp();
        }
        private onHostDeath(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || c === undefined || c.IsNull() || !Int.isCombatActive(c)) return;
            const pos = p.GetAbsOrigin();
            const rupRad = Tw.resolveUnitEffectiveRadius(c, Int.sv(ab, "rupture_radius", 250));
            const rupDmg = Oh.special(ab, "explosion_damage");
            const witherDur = Int.sv(ab, "wither_duration", 12.0);
            Oh.burstFx({
                path: "particles/econ/items/undying/undying_pale_augur/undying_pale_augur_decay_grubs.vpcf",
                pos,
                owner: c,
            });
            Int.playSfx("Hero_Undying.Decay.Target", p, 0.12, 3);
            const near = Oh.queryOverhaulEnemies(c.GetTeamNumber(), pos, rupRad, true);
            for (let i = 0; i < near.length; i++) {
                const e = near[i];
                if (e === p) continue;
                Oh.dealOverhaulSpellDamage(c, e, ab, rupDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    e.AddNewModifier(c, ab, "modifier_ot_oh_undying_mire_shred", {
                        duration: Tw.scaleEnemyDebuffDur(c, e, witherDur),
                        cap: this.maxStacks,
                    });
                }
            }
        }
        OnDestroy(): void {
            super.OnDestroy();
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.unsubscribeMod(p, this);
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.witherFuncs ??= [
                ModifierFunction.INCOMING_DAMAGE_PERCENTAGE,
                Tw.MODIFIER_PROPERTY_RESTORATION_AMPLIFICATION,
                ModifierFunction.TOOLTIP,
                ModifierFunction.TOOLTIP2,
            ]);
        }
        GetModifierIncomingDamage_Percentage(): number {
            return this.amount;
        }
        GetModifierPropertyRestorationAmplification(): number {
            return -this.healCutPct;
        }
        OnTooltip(): number {
            return this.amount;
        }
        OnTooltip2(): number {
            return this.healCutPct;
        }
    }

    // ------------------------------------------------------------------------
    // 12. NIGHT STALKER R — `ot_night_stalker_darkness` (`ns_eclipse_tempest`)
    //     O(1) Forced Night + Flying + Basic CD Reset + Apex Swoop (First Hit/Target) + Kill Extension
    // ------------------------------------------------------------------------

    @registerAbility("ot_night_stalker_darkness")
    class ot_night_stalker_darkness extends BaseAbility {
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const dur = math.max(4.0, Int.sv(this, "duration", 12.0));

            GameRules.BeginNightstalkerNight(dur);
            Int.shaveOtherBasicCooldowns(anchor, this, 0, true);

            Oh.burstFx({
                path: "particles/econ/items/nightstalker/nightstalker_black_nihility/ns_bn_void_cast.vpcf",
                pos: anchor.GetAbsOrigin(),
                owner: caster,
            });
            Int.playSfx("Hero_Nightstalker.Darkness", anchor, 0.2, 2);
            anchor.AddNewModifier(caster, this, "modifier_ot_oh_ns_eclipse_dome", { duration: dur });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_ns_eclipse_dome")
    class modifier_ot_oh_ns_eclipse_dome extends BaseModifier {
        private readonly killCredit = new HealCredit(this);
        private swoopedEnts: Record<number, true | undefined> = {};
        private extendedSec = 0;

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
            return "night_stalker_darkness";
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (RD.flyingStates ??= { [ModifierState.FLYING]: true });
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.swoopedEnts = {};
            this.extendedSec = 0;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull()) {
                const vortexFx = Oh.createSpellParticle(
                    "particles/econ/items/nightstalker/nightstalker_ti10_silence/nightstalker_ti10_vortex.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControlEnt(vortexFx, 1, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", p.GetAbsOrigin(), true);
                setPfxControlEntHitloc(vortexFx, 3, p);
                this.AddParticle(vortexFx, false, false, -1, false, false);
                if (hub !== undefined) {
                    hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
                    hub.subscribeAnyDeath(p, this, this.onAnyDeath);
                }
            }
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.swoopedEnts = {};
            this.extendedSec = 0;
        }
        private onAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                params.attacker !== p ||
                ab === undefined ||
                ab.IsNull() ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.GetTeamNumber() === p.GetTeamNumber() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                !Int.isCombatActive(p)
            ) {
                return;
            }
            const tIdx = Oh.entIdxOf(tgt);
            if (tIdx < 0 || this.swoopedEnts[tIdx] === true) return;
            this.swoopedEnts[tIdx] = true;

            const baseDmg = Oh.special(ab, "base_damage");
            const missPct = Int.sv(ab, "damage_hp_pct", 12);
            const bossCap = Int.sv(ab, "boss_hp_cap", 320);
            const missHp = math.max(0, tgt.GetMaxHealth() - tgt.GetHealth());
            let missBonus = missHp * (missPct * 0.01);
            if (Oh.isBossUnit(tgt) && bossCap > 0) missBonus = math.min(bossCap, missBonus);

            Oh.dealOverhaulSpellDamage(
                p,
                tgt,
                ab,
                baseDmg + missBonus,
                DamageTypes.PURE,
                DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL,
            );
            Oh.burstFx({
                path: "particles/econ/items/nightstalker/nightstalker_ti10_silence/nightstalker_ti10_aura_burst_ringdark.vpcf",
                pos: tgt.GetAbsOrigin(),
                owner: p,
            });
            Int.playSfx("Hero_Nightstalker.Void", tgt, 0.15, 2);

            const terrorDur = Int.sv(ab, "terror_duration", 1.2);
            if (!tgt.IsNull() && tgt.IsAlive() && !tgt.IsMagicImmune() && terrorDur > 0) {
                tgt.AddNewModifier(p, ab, "modifier_ot_oh_ns_eclipse_silence", {
                    duration: Tw.scaleEnemyDebuffDur(p, tgt, terrorDur),
                });
            }
        }
        private onAnyDeath(deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                ab === undefined ||
                ab.IsNull() ||
                deadUnit === undefined ||
                deadUnit.IsNull() ||
                deadUnit.GetTeamNumber() === p.GetTeamNumber() ||
                !Int.isCombatActive(p)
            ) {
                return;
            }
            if (!Tw.isKillCreditedToCarrier(p, deadUnit, killer)) return;

            const healPct = Int.sv(ab, "heal_max_hp_pct", 10);
            const healAmt = p.GetMaxHealth() * (healPct * 0.01);
            if (healAmt > 0) this.killCredit.heal(p, healAmt, ab);

            const ext = Int.sv(ab, "kill_extend_sec", 2.0);
            const maxExt = Int.sv(ab, "max_extend_sec", 8.0);
            if (ext > 0 && this.extendedSec < maxExt) {
                const addSec = math.min(ext, maxExt - this.extendedSec);
                this.extendedSec += addSec;
                const nextRem = math.max(0.1, this.GetRemainingTime() + addSec);
                this.SetDuration(nextRem, true);
                GameRules.BeginNightstalkerNight(nextRem);
            }

            Oh.burstFx({
                path: "particles/econ/items/nightstalker/nightstalker_black_nihility/nightstalker_black_nihility_void_hit_ring.vpcf",
                pos: p.GetAbsOrigin(),
                owner: p,
            });
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull()) {
                hub?.unsubscribeMod(p, this);
                if (p.IsAlive()) {
                    hub?.displaceUnitAirSafe(p, p.GetAbsOrigin());
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_ns_eclipse_silence")
    class modifier_ot_oh_ns_eclipse_silence extends BaseModifier {
        private slowPct = 50;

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
            return "night_stalker_darkness";
        }
        OnCreated(): void {
            this.slowPct = Int.sv(this.GetAbility(), "terror_slow_pct", 50);
        }
        OnRefresh(): void {
            this.slowPct = Int.sv(this.GetAbility(), "terror_slow_pct", 50);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (RD.terrorStates ??= {
                [ModifierState.SILENCED]: true,
            });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.terrorFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.slowPct;
        }
    }

    // ------------------------------------------------------------------------
    // 13. MARCI E — `ot_marci_bodyguard` (`marci_radiant_implosion`)
    //     O(1) Martial Guard Barrier + Reactive PerformAttack Riposte + Absorbed-Damage Shockwave
    // ------------------------------------------------------------------------

    @registerAbility("ot_marci_bodyguard")
    class ot_marci_bodyguard extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 350);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const dur = Int.sv(this, "duration", 5.0);
            const shieldAmt =
                Oh.special(this, "barrier_amount") +
                anchor.GetMaxHealth() * (Int.sv(this, "barrier_max_hp_pct", 12) * 0.01);

            Int.playSfx("Hero_Marci.Guardian.Cast", anchor, 0.12, 2);
            anchor.AddNewModifier(caster, this, "modifier_ot_oh_marci_guard", {
                duration: dur,
                shield: shieldAmt,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_marci_guard")
    class modifier_ot_oh_marci_guard extends AbilityBarrier {
        private readonly riposteCredit = new HealCredit(this);
        private totalAbsorbed = 0;
        private nextCounterAt = 0;

        IsBuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return "marci_guardian";
        }
        OnCreated(params?: { shield?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.totalAbsorbed = 0;
            this.nextCounterAt = 0;
            const shield = params?.shield ?? Oh.special(this.GetAbility(), "barrier_amount");
            this.setBarrier(math.max(1, shield));
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const guardFx = Oh.createSpellParticle(
                    "particles/econ/events/diretide_2020/emblem/fall20_emblem_gem_yellow.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(guardFx, 3, pos);
                ParticleManager.SetParticleControl(guardFx, 5, Vector(math.max(1.5, this.GetDuration()), 0, 0));
                ParticleManager.SetParticleControl(guardFx, 8, Vector(1, 0, 0));
                this.AddParticle(guardFx, false, false, -1, false, false);
                if (hub !== undefined) {
                    hub.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onHostDamaged, true);
                }
            }
        }
        OnRefresh(params?: { shield?: number }): void {
            if (!Tw.IS_SRV) return;
            const shield = params?.shield ?? Oh.special(this.GetAbility(), "barrier_amount");
            this.setBarrier(math.max(this.amount, shield));
        }
        private tryCounter(attacker: CDOTA_BaseNPC | undefined): void {
            if (!Tw.IS_SRV || RD.inCounter) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                ab === undefined ||
                ab.IsNull() ||
                attacker === undefined ||
                attacker.IsNull() ||
                !attacker.IsAlive() ||
                attacker.GetTeamNumber() === p.GetTeamNumber() ||
                attacker.IsBuilding() ||
                attacker.IsOther() ||
                !Int.isCombatActive(p)
            ) {
                return;
            }
            const now = GameRules.GetGameTime();
            const icd = math.max(0.2, Int.sv(ab, "counter_icd", 0.35));
            if (now < this.nextCounterAt) return;
            const range = Int.sv(ab, "counter_range", 500);
            const pp = p.GetAbsOrigin();
            const ap = attacker.GetAbsOrigin();
            const dx = ap.x - pp.x;
            const dy = ap.y - pp.y;
            if (dx * dx + dy * dy > range * range) return;

            this.nextCounterAt = now + icd;
            RD.inCounter = true;
            Oh.fireGuardedAttack(p, attacker, Oh.ProcBit.WINDRUN_COUNTER, true, 100, false);
            const bonusDmg = Oh.special(ab, "counter_damage");
            if (bonusDmg > 0 && !attacker.IsNull() && attacker.IsAlive()) {
                Oh.dealOverhaulSpellDamage(
                    p,
                    attacker,
                    ab,
                    bonusDmg,
                    DamageTypes.PHYSICAL,
                    DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL,
                );
            }
            RD.inCounter = false;

            const healAmt = Oh.special(ab, "heal_per_trigger");
            if (healAmt > 0 && !p.IsNull() && p.IsAlive()) {
                this.riposteCredit.heal(p, healAmt, ab);
            }
            Oh.burstFx({
                path: "particles/econ/items/marci/marci_lotus_keeper/marci_lotus_back_ambient_flower_glow.vpcf",
                ent: attacker,
                owner: p,
            });
            Int.playSfx("Hero_Marci.Unleash.Pulse", p, 0.15, 2);
        }
        private onHostDamaged(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || event.damage <= 0) return;
            const flags = event.damage_flags ?? 0;
            if ((flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0) return;
            this.tryCounter(event.attacker);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.barrierFuncs ??= [ModifierFunction.INCOMING_DAMAGE_CONSTANT]);
        }
        GetModifierIncomingDamageConstant(event: ModifierAttackEvent): number {
            if (!Tw.IS_SRV) return super.GetModifierIncomingDamageConstant(event);
            if (this.amount <= 0 || event === undefined || ((event.damage_flags ?? 0) & DamageFlag.HPLOSS) !== 0) {
                return 0;
            }
            const dmg = event.damage ?? 0;
            if (dmg <= 0) return 0;
            const absorbed = math.min(this.amount, dmg);
            const next = math.max(0, this.amount - absorbed);
            this.totalAbsorbed += absorbed;
            if (next > 0) {
                this.setBarrier(next);
            } else {
                this.amount = 0;
            }
            if (((event.damage_flags ?? 0) & DamageFlag.REFLECTION) === 0) {
                this.tryCounter(event.attacker);
            }
            if (next <= 0 && !this.IsNull() && this.amount <= 0) {
                this.setBarrier(0);
            }
            return -absorbed;
        }
        OnDestroy(): void {
            super.OnDestroy();
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.unsubscribeMod(p, this);
            }
            const ab = this.GetAbility();
            const shouldErupt = this.amount <= 0 || this.GetRemainingTime() <= FrameTime();
            if (
                shouldErupt &&
                p !== undefined &&
                !p.IsNull() &&
                p.IsAlive() &&
                ab !== undefined &&
                !ab.IsNull() &&
                Int.isCombatActive(p)
            ) {
                const pos = p.GetAbsOrigin();
                const rad = Tw.resolveUnitEffectiveRadius(p, Int.sv(ab, "radius", 350));
                const retPct = Int.sv(ab, "accumulated_damage_pct", 40);
                const waveDmg = Oh.special(ab, "wave_damage") + this.totalAbsorbed * (retPct * 0.01);
                const stunDur = Int.sv(ab, "stun_duration", 1.0);

                Oh.burstFx({
                    path: "particles/econ/events/fall_2022/mekanism/mekanism_shock_fall2022.vpcf",
                    pos,
                    owner: p,
                });
                Oh.burstFx({
                    path: "particles/econ/events/fall_2022/mekanism/mekanism_wave_fall2022.vpcf",
                    pos,
                    owner: p,
                });
                Int.playSfx("Hero_Marci.Grapple.Impact", p, 0.12, 2);

                const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), pos, rad, true);
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    Oh.dealOverhaulSpellDamage(p, e, ab, waveDmg, DamageTypes.MAGICAL);
                    if (!e.IsNull() && e.IsAlive() && stunDur > 0) {
                        e.AddNewModifier(p, ab, "modifier_stunned", {
                            duration: Tw.scaleEnemyDebuffDur(p, e, stunDur),
                        });
                    }
                }
            }
        }
    }
}

// ============================================================================
// GROUP 3b: Dark Seer E (#14), Wisp E (#15)
// ============================================================================

function registerRedistGroup3b(): void {
    // ------------------------------------------------------------------------
    // 14. DARK SEER E — `ot_dark_seer_surge` (`dark_seer_astral_rift`)
    //     Zero-Polling Dimensional Surge Warp-Dash + Spatial Slipstream Pull + Shard Singularity Wake
    // ------------------------------------------------------------------------

    @registerAbility("ot_dark_seer_surge")
    class ot_dark_seer_surge extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "width", 220);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const origin = GetGroundPosition(anchor.GetAbsOrigin(), anchor);
            const rawTarget = Int.resolveCastCenter(caster, origin, this.GetCursorTarget(), this.GetCursorPosition(), 700);
            const { ux, uy, dist } = Int.dir2D(origin, rawTarget, anchor);

            const maxDist = Int.sv(this, "distance", 650);
            const effDist = math.min(maxDist, math.max(150, dist > 1 ? dist : maxDist));
            const dest = GetGroundPosition(Vector(origin.x + ux * effDist, origin.y + uy * effDist, origin.z), anchor);
            const mid = GetGroundPosition(
                Vector((origin.x + dest.x) * 0.5, (origin.y + dest.y) * 0.5, origin.z),
                anchor,
            );

            const width = Tw.resolveUnitEffectiveRadius(caster, Int.sv(this, "width", 220));
            const pullDist = Int.sv(this, "pull_distance", 180);
            const surgeDur = Int.sv(this, "surge_duration", 3.5);
            const baseDmg = Oh.special(this, "base_damage");
            const dmgPerTgt = Oh.special(this, "damage_per_target");
            const slowPct = Int.sv(this, "slow_pct", 45);
            const slowDur = Int.sv(this, "slow_duration", 2.0);

            Int.playSfx("Hero_Dark_Seer.Surge", anchor, 0.12, 2);
            Int.playSfx("Hero_Dark_Seer.Vacuum", anchor, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/events/fall_2022/teleport/teleport_start_fall2022_beam_end.vpcf",
                pos: origin,
                owner: caster,
            });

            if (!Oh.isSyntheticOrProxyCast(caster) && !anchor.IsRooted()) {
                const dashDur = math.max(0.15, math.min(0.28, effDist / 2400));
                anchor.AddNewModifier(caster, this, "modifier_ot_oh_ds_surge_dash", {
                    duration: dashDur,
                    ux,
                    uy,
                    spd: effDist / dashDur,
                });
            }
            anchor.AddNewModifier(caster, this, "modifier_ot_oh_ds_surge_phase", { duration: surgeDur });

            // Spatial Slipstream single O(1) capsule sweep along origin -> dest.
            const boundRad = effDist * 0.5 + width;
            const halfWSq = width * width;
            const candidates = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), mid, boundRad, true);
            const hitList: CDOTA_BaseNPC[] = [];
            for (let i = 0; i < candidates.length; i++) {
                const e = candidates[i];
                const ep = e.GetAbsOrigin();
                if (Int.distSqPointToSeg(ep.x, ep.y, origin.x, origin.y, dest.x, dest.y) > halfWSq) {
                    continue;
                }
                hitList.push(e);
            }
            const dmg = baseDmg + math.max(0, hitList.length - 1) * dmgPerTgt;
            const isGoldFx = hitList.length >= 3;
            for (let i = 0; i < hitList.length; i++) {
                const e = hitList[i];
                const ep = e.GetAbsOrigin();
                Int.pullEnemyInward(caster, this, e, mid.x, mid.y, mid.z, pullDist, 0.28);
                Oh.dealOverhaulSpellDamage(caster, e, this, dmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    Oh.applyGenericMsSlow(e, caster, this, slowPct, slowDur);
                }
                if (isGoldFx) {
                    Oh.burstFx({
                        path: "particles/econ/items/dark_seer/dark_seer_ti8_immortal_arms/dark_seer_ti8_immortal_ion_shell_dmg_golden.vpcf",
                        pos: ep,
                        owner: caster,
                        cp1Pos: mid,
                        extraPosCps: [2],
                    });
                } else {
                    Oh.burstFx({
                        path: "particles/econ/items/dark_seer/dark_seer_ti8_immortal_arms/dark_seer_ti8_immortal_ion_shell_dmg.vpcf",
                        pos: ep,
                        owner: caster,
                        cp1Pos: mid,
                        extraPosCps: [2],
                    });
                }
            }

            // Aghanim's Shard: 4.0s Dimensional Singularity Wake (native IsAura slow + O(1) Ionized Resonance).
            if (Int.hasShard(caster)) {
                const wakeDur = Int.sv(this, "shard_wake_dur", 4.0);
                const th = CreateModifierThinker(
                    caster,
                    this,
                    "modifier_ot_oh_ds_shard_wake_thinker",
                    {
                        duration: wakeDur,
                        ax: origin.x,
                        ay: origin.y,
                        az: origin.z,
                        bx: dest.x,
                        by: dest.y,
                        bz: dest.z,
                        r: math.min(420, effDist * 0.5 + 120),
                    },
                    mid,
                    caster.GetTeamNumber(),
                    false,
                );
                Oh.registerTransientOverhaulEntity(th);
                Int.playSfx("Hero_Dark_Seer.Ion_Shield_Start", anchor, 0.15, 2);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_ds_surge_dash")
    class modifier_ot_oh_ds_surge_dash extends BaseModifierMotionHorizontal {
        private ux = 1;
        private uy = 0;
        private spd = 2400;
        private cancelKey = "";
        private motionApplied = false;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (RD.phasedStates ??= { [ModifierState.NO_UNIT_COLLISION]: true });
        }
        OnCreated(params?: { ux?: number; uy?: number; spd?: number }): void {
            if (!Tw.IS_SRV) return;
            this.ux = params?.ux ?? 1;
            this.uy = params?.uy ?? 0;
            this.spd = math.max(800, params?.spd ?? 2400);
            this.motionApplied = false;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !this.ApplyHorizontalMotionController()) {
                this.Destroy();
                return;
            }
            this.motionApplied = true;
            this.cancelKey = `ds_surge_${Oh.entIdxOf(p)}`;
            Oh.registerMotionCancelHook(this.cancelKey, () => {
                if (!this.IsNull()) this.Destroy();
            });
        }
        UpdateHorizontalMotion(me: CDOTA_BaseNPC, dt: number): void {
            if (!Tw.IS_SRV || me.IsNull() || !me.IsAlive() || me.IsStunned() || me.IsRooted() || !Int.isCombatActive(me)) {
                this.Destroy();
                return;
            }
            const cur = me.GetAbsOrigin();
            const rawNext = Vector(cur.x + this.ux * this.spd * dt, cur.y + this.uy * this.spd * dt, cur.z);
            const hub = Tw.getItemEventHub();
            const safePos =
                hub !== undefined ? hub.resolveAirSafeGroundPos(rawNext, me, cur) : GetGroundPosition(rawNext, me);
            me.SetAbsOrigin(safePos);
            me.SetForwardVector(Vector(this.ux, this.uy, 0));
        }
        OnHorizontalMotionInterrupted(): void {
            if (Tw.IS_SRV && !this.IsNull()) this.Destroy();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            if (this.cancelKey !== "") Oh.registerMotionCancelHook(this.cancelKey, undefined);
            const p = this.GetParent();
            if (this.motionApplied && p !== undefined && !p.IsNull()) {
                this.motionApplied = false;
                p.RemoveHorizontalMotionController(this);
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.displaceUnitAirSafe(p, p.GetAbsOrigin());
                } else {
                    FindClearSpaceForUnit(p, p.GetAbsOrigin(), true);
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_ds_surge_phase")
    class modifier_ot_oh_ds_surge_phase extends BaseModifier {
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
            return "dark_seer_surge";
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (RD.phasedStates ??= { [ModifierState.NO_UNIT_COLLISION]: true });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.slowImmFuncs ??= [ModifierFunction.SLOW_RESISTANCE_STACKING]);
        }
        GetModifierSlowResistance_Stacking(): number {
            return 100;
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const auraFx = Oh.createSpellParticle(
                    "particles/econ/items/dark_seer/dark_seer_tactician/dark_seer_tactician_back_ropes_swirl.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(auraFx, 1, p.GetAbsOrigin());
                this.AddParticle(auraFx, false, false, -1, false, false);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_ds_shard_wake_thinker")
    class modifier_ot_oh_ds_shard_wake_thinker extends BaseModifier {
        private auraRad = 360;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        IsAura(): boolean {
            return true;
        }
        GetModifierAura(): string {
            return "modifier_ot_oh_ds_shard_wake_debuff";
        }
        GetAuraRadius(): number {
            return this.auraRad;
        }
        GetAuraDuration(): number {
            return 0.4;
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
        OnCreated(params?: { ax?: number; ay?: number; az?: number; bx?: number; by?: number; bz?: number; r?: number }): void {
            if (!Tw.IS_SRV) return;
            this.auraRad = params?.r ?? 360;
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p === undefined || p.IsNull()) return;
            const pos = p.GetAbsOrigin();
            const pA = params?.ax !== undefined ? Vector(params.ax, params.ay ?? pos.y, params.az ?? pos.z) : pos;
            const pB = params?.bx !== undefined ? Vector(params.bx, params.by ?? pos.y, params.bz ?? pos.z) : pos;
            const wakeFx = Oh.createSpellParticle(
                "particles/econ/items/dark_seer/dark_seer_2022_immortal_head/2022_wall_of_replica_wall_main.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(c),
            );
            ParticleManager.SetParticleControl(wakeFx, 0, pA);
            ParticleManager.SetParticleControl(wakeFx, 1, pB);
            ParticleManager.SetParticleControl(wakeFx, 2, Vector(1, 0, 0));
            this.AddParticle(wakeFx, false, false, -1, false, false);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Oh.safeRemoveOverhaulUnit(this.GetParent());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_ds_shard_wake_debuff")
    class modifier_ot_oh_ds_shard_wake_debuff extends BaseModifier {
        private slowPct = 30;
        private resDmg = 75;
        private resIcd = 0.5;
        private nextResAt = 0;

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
            return "dark_seer_surge";
        }
        OnCreated(): void {
            const ab = this.GetAbility();
            this.slowPct = Int.sv(ab, "shard_wake_slow_pct", 30);
            this.resDmg = Oh.special(ab, "shard_damage");
            this.resIcd = math.max(0.2, Int.sv(ab, "shard_resonance_icd", 0.5));
            this.nextResAt = 0;
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onDamaged, true);
            }
        }
        OnRefresh(): void {
            const ab = this.GetAbility();
            this.slowPct = Int.sv(ab, "shard_wake_slow_pct", 30);
            this.resDmg = Oh.special(ab, "shard_damage");
            this.resIcd = math.max(0.2, Int.sv(ab, "shard_resonance_icd", 0.5));
        }
        private onDamaged(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || event.damage <= 0) return;
            const flags = event.damage_flags ?? 0;
            if ((flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0) return;
            if (event.inflictor !== undefined && !event.inflictor.IsNull() && event.inflictor.IsItem()) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            const ab = this.GetAbility();
            const atk = event.attacker;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                p.IsMagicImmune() ||
                c === undefined ||
                c.IsNull() ||
                atk === undefined ||
                atk.IsNull() ||
                !Int.isCombatActive(c)
            ) {
                return;
            }
            const cOwner = Oh.resolveIllusionOwnerHero(c) ?? c;
            const aOwner = Oh.resolveIllusionOwnerHero(atk) ?? atk;
            const samePlayerIllu =
                atk.IsIllusion() &&
                atk.GetTeamNumber() === c.GetTeamNumber() &&
                c.GetPlayerOwnerID() >= 0 &&
                atk.GetPlayerOwnerID() === c.GetPlayerOwnerID();
            if (atk !== c && aOwner !== cOwner && atk.GetOwnerEntity() !== c && !samePlayerIllu) return;

            const now = GameRules.GetGameTime();
            if (now < this.nextResAt) return;
            this.nextResAt = now + this.resIcd;
            if (this.resDmg > 0) {
                Oh.dealOverhaulSpellDamage(
                    c,
                    p,
                    ab,
                    this.resDmg,
                    DamageTypes.MAGICAL,
                    DamageFlag.REFLECTION,
                );
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.unsubscribeMod(p, this);
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.slowTooltipFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.slowPct;
        }
        OnTooltip(): number {
            return this.slowPct;
        }
    }

    // ------------------------------------------------------------------------
    // 15. WISP E — `ot_wisp_overcharge` (`wisp_starlight_anchor`)
    //     O(1) Zero-Polling Harmonic Overcharge: Damage-Driven Tether Pulse + Heal + Supernova Expiry
    // ------------------------------------------------------------------------

    @registerAbility("ot_wisp_overcharge")
    class ot_wisp_overcharge extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 400);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const origin = anchor.GetAbsOrigin();
            const rawTgt = this.GetCursorTarget();
            let tgt: CDOTA_BaseNPC | undefined;
            if (
                rawTgt !== undefined &&
                !rawTgt.IsNull() &&
                rawTgt.IsAlive() &&
                rawTgt.GetTeamNumber() !== caster.GetTeamNumber()
            ) {
                if (rawTgt.TriggerSpellAbsorb(this)) return;
                tgt = rawTgt;
            } else {
                const center = Int.resolveCastCenter(caster, origin, undefined, this.GetCursorPosition(), 750);
                tgt = Oh.pickClosestEnemy(
                    Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, 750, true),
                    center.x,
                    center.y,
                );
            }
            if (tgt === undefined || tgt.IsNull() || !tgt.IsAlive()) return;

            const dur = math.max(2.0, Int.sv(this, "duration", 6.0));
            const slowPct = Int.sv(this, "tether_slow_pct", 25);
            Int.playSfx("Hero_Wisp.Overcharge", anchor, 0.12, 2);
            Int.playSfx("Hero_Wisp.Tether", anchor, 0.15, 2);

            tgt.AddNewModifier(caster, this, "modifier_ot_oh_wisp_tether_target", {
                duration: Tw.scaleEnemyDebuffDur(caster, tgt, dur),
                slow: slowPct,
            });
            anchor.AddNewModifier(caster, this, "modifier_ot_oh_wisp_overcharge_host", {
                duration: dur,
                tgt_idx: tgt.entindex(),
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_wisp_tether_target")
    class modifier_ot_oh_wisp_tether_target extends UnitAmountModifier {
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
            return "wisp_overcharge";
        }
        OnCreated(params?: { slow?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.setAmount(params?.slow ?? Int.sv(this.GetAbility(), "tether_slow_pct", 25));
        }
        OnRefresh(params?: { slow?: number }): void {
            if (!Tw.IS_SRV) return;
            this.setAmount(params?.slow ?? Int.sv(this.GetAbility(), "tether_slow_pct", 25));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.slowTooltipFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_wisp_overcharge_host")
    class modifier_ot_oh_wisp_overcharge_host extends BaseModifier {
        private readonly pulseCredit = new HealCredit(this);
        private target?: CDOTA_BaseNPC;
        private beamFx?: ParticleID;
        private charges = 0;
        private maxCharges = 10;
        private nextPulseAt = 0;
        private lastTgtPos = Vector(0, 0, 128);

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
            return "wisp_overcharge";
        }
        private clearBeam(): void {
            if (this.beamFx !== undefined) {
                ParticleManager.DestroyParticle(this.beamFx, false);
                ParticleManager.ReleaseParticleIndex(this.beamFx);
                this.beamFx = undefined;
            }
        }
        private rebindBeam(): void {
            this.clearBeam();
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || this.target === undefined || this.target.IsNull() || !this.target.IsAlive()) {
                return;
            }
            this.lastTgtPos = this.target.GetAbsOrigin();
            const fx = Oh.createSpellParticle(
                "particles/econ/items/wisp/wisp_guardian_ti7.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                p,
            );
            setPfxControlEntHitloc(fx, 1, this.target);
            this.beamFx = fx;
        }
        OnCreated(params?: { tgt_idx?: number }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.charges = 0;
            this.maxCharges = math.max(1, math.floor(Int.sv(ab, "max_charges", 10)));
            this.nextPulseAt = 0;
            this.SetStackCount(0);
            if (params?.tgt_idx !== undefined && params.tgt_idx >= 0) {
                this.target = EntIndexToHScript(params.tgt_idx as EntityIndex) as CDOTA_BaseNPC | undefined;
            }
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const mFx = Oh.createSpellParticle(
                    "particles/econ/items/wisp/calavera/io_calavera_attack.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(mFx, 1, pos);
                ParticleManager.SetParticleControl(mFx, 2, pos);
                ParticleManager.SetParticleControl(mFx, 3, pos);
                this.AddParticle(mFx, false, false, -1, false, false);

                const orbFx = Oh.createSpellParticle(
                    "particles/econ/items/wisp/calavera/io_calavera_guardian.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(orbFx, 1, Vector(pos.x, pos.y, pos.z + 90));
                this.AddParticle(orbFx, false, false, -1, false, false);

                if (hub !== undefined) {
                    hub.subscribeSource(p, "ON_TAKEDAMAGE", this, this.onOwnerDealDamage, true);
                }
            }
            this.rebindBeam();
        }
        OnRefresh(params?: { tgt_idx?: number }): void {
            if (!Tw.IS_SRV) return;
            if (params?.tgt_idx !== undefined && params.tgt_idx >= 0) {
                this.target = EntIndexToHScript(params.tgt_idx as EntityIndex) as CDOTA_BaseNPC | undefined;
                this.rebindBeam();
            }
        }
        private onOwnerDealDamage(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || event.damage <= 0) return;
            const flags = event.damage_flags ?? 0;
            if ((flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0) return;
            if (event.inflictor !== undefined && !event.inflictor.IsNull() && event.inflictor.IsItem()) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || !p.IsAlive() || ab === undefined || ab.IsNull() || !Int.isCombatActive(p)) {
                return;
            }
            const now = GameRules.GetGameTime();
            const icd = math.max(0.2, Int.sv(ab, "pulse_icd", 0.4));
            if (now < this.nextPulseAt) return;

            const pPos = p.GetAbsOrigin();
            const breakDist = Int.sv(ab, "break_distance", 1000);
            const breakSq = breakDist * breakDist;

            // Validate tether target & break distance (attempt one auto-relink if target died/broke).
            let validTgt =
                this.target !== undefined &&
                !this.target.IsNull() &&
                this.target.IsAlive() &&
                !this.target.IsMagicImmune();
            if (validTgt) {
                const tp = this.target!.GetAbsOrigin();
                const dx = tp.x - pPos.x;
                const dy = tp.y - pPos.y;
                if (dx * dx + dy * dy > breakSq) validTgt = false;
            }
            if (!validTgt) {
                const near = Oh.pickClosestEnemy(
                    Oh.queryOverhaulEnemies(p.GetTeamNumber(), pPos, 700, true),
                    pPos.x,
                    pPos.y,
                );
                if (near === undefined) {
                    this.Destroy();
                    return;
                }
                this.target = near;
                this.rebindBeam();
            }

            this.nextPulseAt = now + icd;
            this.charges = math.min(this.maxCharges, this.charges + 1);
            this.SetStackCount(this.charges);

            const tgt = this.target!;
            const tPos = tgt.GetAbsOrigin();
            this.lastTgtPos = tPos;
            const mid = Vector((pPos.x + tPos.x) * 0.5, (pPos.y + tPos.y) * 0.5, pPos.z);
            const dx = tPos.x - pPos.x;
            const dy = tPos.y - pPos.y;
            const segLen = math.sqrt(dx * dx + dy * dy);
            const halfW = Tw.resolveUnitEffectiveRadius(p, Int.sv(ab, "line_width", 180)) * 0.5;
            const halfWSq = halfW * halfW;
            const pulseDmg = Oh.special(ab, "pulse_damage");
            const healPct = Int.sv(ab, "heal_pct", 35);

            const cands = Oh.queryOverhaulEnemies(p.GetTeamNumber(), mid, segLen * 0.5 + halfW + 48, true);
            let totalDealt = 0;
            for (let i = 0; i < cands.length; i++) {
                const e = cands[i];
                const ep = e.GetAbsOrigin();
                if (e !== tgt && Int.distSqPointToSeg(ep.x, ep.y, pPos.x, pPos.y, tPos.x, tPos.y) > halfWSq) {
                    continue;
                }
                totalDealt += Oh.dealOverhaulSpellDamage(p, e, ab, pulseDmg, DamageTypes.MAGICAL, DamageFlag.REFLECTION);
            }

            if (totalDealt > 0 && healPct > 0) {
                const healAmt = totalDealt * (healPct * 0.01);
                this.pulseCredit.heal(p, healAmt, ab);
                const allies = FindUnitsInRadius(
                    p.GetTeamNumber(),
                    pPos,
                    undefined,
                    Int.sv(ab, "radius", 400),
                    UnitTargetTeam.FRIENDLY,
                    UnitTargetType.BASIC,
                    UnitTargetFlags.NONE,
                    FindOrder.ANY,
                    false,
                );
                for (let i = 0; i < allies.length; i++) {
                    const a = allies[i];
                    if (a !== undefined && a !== p && !a.IsNull() && a.IsAlive() && a.GetOwnerEntity() === p) {
                        a.HealWithParams(healAmt, ab, false, true, p, false);
                    }
                }
            }

            Oh.burstFx({
                path: "particles/econ/items/wisp/wisp_guardian_explosion_small_ti7.vpcf",
                pos: tPos,
                owner: p,
            });
            Int.playSfx("Hero_Wisp.Spirits.Target", tgt, 0.15, 2);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            this.clearBeam();
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.unsubscribeMod(p, this);
            }
            const ab = this.GetAbility();
            if (
                p !== undefined &&
                !p.IsNull() &&
                ab !== undefined &&
                !ab.IsNull() &&
                Int.isCombatActive(p)
            ) {
                const blastPos =
                    this.target !== undefined && !this.target.IsNull() && this.target.IsAlive()
                        ? this.target.GetAbsOrigin()
                        : this.charges > 0
                          ? this.lastTgtPos
                          : p.GetAbsOrigin();
                const rad = Tw.resolveUnitEffectiveRadius(p, Int.sv(ab, "radius", 400));
                const novaDmg =
                    Oh.special(ab, "nova_damage") + this.charges * Oh.special(ab, "damage_per_stack");
                Oh.burstFx({
                    path: "particles/econ/items/wisp/calavera/io_calavera_guardian_explosion.vpcf",
                    pos: blastPos,
                    owner: p,
                });
                Int.playSfx("Hero_Wisp.Relocate", p, 0.15, 2);
                const foes = Oh.queryOverhaulEnemies(p.GetTeamNumber(), blastPos, rad, true);
                for (let i = 0; i < foes.length; i++) {
                    Oh.dealOverhaulSpellDamage(p, foes[i], ab, novaDmg, DamageTypes.MAGICAL);
                }
            }
        }
    }
}

// ============================================================================
// GROUP 4a: Shadow Fiend W (#16), Clinkz Q (#17)
// ============================================================================

function registerRedistGroup4a(): void {
    // ------------------------------------------------------------------------
    // 16. SHADOW FIEND W — `ot_nevermore_frenzy` (`sf_soul_blight`)
    //     O(1) Soul Overdrive: Spell CD Shave + Attack-Banked Soul Resonance + Soul-Raze Afterburn (-MR)
    // ------------------------------------------------------------------------

    @registerAbility("ot_nevermore_frenzy")
    class ot_nevermore_frenzy extends BaseAbility {
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const dur = math.max(2.0, Int.sv(this, "duration", 6.0));
            Oh.burstFx({
                path: "particles/econ/items/shadow_fiend/sf_desolation/sf_desolation_haste.vpcf",
                pos: anchor.GetAbsOrigin(),
                owner: caster,
                extraPosCps: [1, 2, 3],
            });
            Int.playSfx("Hero_Nevermore.RequiemOfSoulsCast", anchor, 0.15, 2);
            anchor.AddNewModifier(caster, this, "modifier_ot_oh_sf_overdrive", { duration: dur });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_sf_overdrive")
    class modifier_ot_oh_sf_overdrive extends BaseModifier {
        private activeResPct = 0;
        private activeResInfIdx = -1;
        private activeResSeq = 0;
        private activeResUntil = 0;
        private resHitByEnt: Record<number, number | undefined> = {};
        private afterburnCdByKey: Record<string, number | undefined> = {};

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
            return "nevermore_frenzy";
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.activeResPct = 0;
            this.activeResInfIdx = -1;
            this.activeResSeq = 0;
            this.activeResUntil = 0;
            this.resHitByEnt = {};
            this.afterburnCdByKey = {};
            this.SetStackCount(0);
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const auraFx = Oh.createSpellParticle(
                    "particles/econ/items/shadow_fiend/sf_desolation/sf_base_attack_desolation_arc_pnt_sml.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(auraFx, 3, pos);
                ParticleManager.SetParticleControl(auraFx, 4, pos);
                this.AddParticle(auraFx, false, false, -1, false, false);
                if (hub !== undefined) {
                    hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
                    hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onSpellCast, true);
                    hub.subscribeSource(p, "ON_TAKEDAMAGE", this, this.onDealDamage, true);
                }
            }
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.afterburnCdByKey = {};
        }
        private onAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                params.attacker !== p ||
                ab === undefined ||
                ab.IsNull() ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.GetTeamNumber() === p.GetTeamNumber() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                !Int.isCombatActive(p)
            ) {
                return;
            }
            const cap = math.max(1, math.floor(Int.sv(ab, "max_stacks", 8)));
            this.SetStackCount(math.min(cap, this.GetStackCount() + 1));
            if (Tw.allowImpactFx(0)) {
                Oh.burstFx({
                    path: "particles/econ/items/shadow_fiend/sf_desolation/nvm_atk_blur_b_dso.vpcf",
                    pos: tgt.GetAbsOrigin(),
                    owner: p,
                    extraPosCps: [1],
                });
            }
        }
        private onSpellCast(event: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            const castAb = event.ability;
            if (
                p === undefined ||
                p.IsNull() ||
                ab === undefined ||
                ab.IsNull() ||
                !Int.isGenuineSpell(castAb, ab) ||
                !Int.isCombatActive(p)
            ) {
                return;
            }
            const shavePct = Int.sv(ab, "cd_shave_pct", 30);
            const targetAb = castAb!;
            Oh.scheduleOverhaulTimer(0.03, () => {
                Int.shaveSingleCooldownPct(targetAb, shavePct);
                return undefined;
            });
        }
        private onDealDamage(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || event.damage <= 0) return;
            const flags = event.damage_flags ?? 0;
            if ((flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0) return;
            const inf = event.inflictor;
            const p = this.GetParent();
            const ab = this.GetAbility();
            const victim = event.unit;
            if (
                inf === undefined ||
                inf.IsNull() ||
                inf.IsItem() ||
                inf === ab ||
                p === undefined ||
                p.IsNull() ||
                ab === undefined ||
                ab.IsNull() ||
                victim === undefined ||
                victim.IsNull() ||
                !victim.IsAlive() ||
                victim.GetTeamNumber() === p.GetTeamNumber() ||
                victim.IsMagicImmune() ||
                !Int.isCombatActive(p)
            ) {
                return;
            }
            const vIdx = Oh.entIdxOf(victim);
            const infIdx = Oh.entIdxOf(inf);
            if (vIdx < 0 || infIdx < 0) return;
            const now = GameRules.GetGameTime();

            // Lazily consume banked Soul Resonance stacks on the first hit of an incoming spell cast (handles instant Shadowraze + delayed Requiem/OMG projectiles).
            const banked = this.GetStackCount();
            if (banked > 0 && (now > this.activeResUntil || infIdx !== this.activeResInfIdx)) {
                this.SetStackCount(0);
                this.activeResPct = banked * Int.sv(ab, "amp_per_stack", 8);
                this.activeResInfIdx = infIdx;
                this.activeResSeq += 1;
                this.activeResUntil = now + 0.9;
                Oh.burstFx({
                    path: "particles/econ/items/shadow_fiend/sf_desolation/nvm_atk_blur_dso.vpcf",
                    pos: p.GetAbsOrigin(),
                    owner: p,
                    extraPosCps: [1],
                });
                Int.playSfx("Hero_Nevermore.Shadowraze", p, 0.15, 2);
            }

            // Soul Resonance spell amp echo (once per victim per empowered cast).
            if (
                this.activeResPct > 0 &&
                now <= this.activeResUntil &&
                infIdx === this.activeResInfIdx &&
                this.resHitByEnt[vIdx] !== this.activeResSeq
            ) {
                this.resHitByEnt[vIdx] = this.activeResSeq;
                const resBonus = event.damage * (this.activeResPct * 0.01);
                if (resBonus > 1) {
                    Oh.dealOverhaulSpellDamage(
                        p,
                        victim,
                        ab,
                        resBonus,
                        DamageTypes.MAGICAL,
                        DamageFlag.REFLECTION | DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL,
                    );
                }
            }

            // Per-(victim, inflictor) throttled Necromastery-scaled Soul-Raze Afterburn + stacking -4% MR shred.
            const cdKey = `${vIdx}_${infIdx}`;
            if (now < (this.afterburnCdByKey[cdKey] ?? 0)) return;
            this.afterburnCdByKey[cdKey] = now + 0.45;

            if (!victim.IsNull() && victim.IsAlive()) {
                const necroMod = p.FindModifierByName("modifier_nevermore_necromastery");
                const souls = necroMod !== undefined && !necroMod.IsNull() ? necroMod.GetStackCount() : p.GetLevel();
                const burnDmg = Oh.special(ab, "burn_damage") + souls * Oh.special(ab, "damage_per_soul");
                Oh.dealOverhaulSpellDamage(p, victim, ab, burnDmg, DamageTypes.MAGICAL, DamageFlag.REFLECTION);
                if (!victim.IsNull() && victim.IsAlive()) {
                    victim.AddNewModifier(p, ab, "modifier_ot_oh_sf_soul_blight", {
                        duration: Tw.scaleEnemyDebuffDur(p, victim, Int.sv(ab, "burn_duration", 5.0)),
                    });
                }
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.unsubscribeMod(p, this);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_sf_soul_blight")
    class modifier_ot_oh_sf_soul_blight extends UnitAmountModifier {
        private mrPerStack = 4;
        private maxStacks = 5;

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
            return "nevermore_frenzy";
        }
        private syncMr(): void {
            this.setAmount(math.max(1, this.GetStackCount()) * this.mrPerStack);
        }
        OnCreated(): void {
            super.OnCreated();
            const ab = this.GetAbility();
            this.mrPerStack = Int.sv(ab, "mr_shred_per_stack", 4);
            this.maxStacks = math.max(1, math.floor(Int.sv(ab, "blight_max_stacks", 5)));
            if (!Tw.IS_SRV) return;
            this.SetStackCount(1);
            this.syncMr();
        }
        OnRefresh(): void {
            const ab = this.GetAbility();
            this.mrPerStack = Int.sv(ab, "mr_shred_per_stack", 4);
            this.maxStacks = math.max(1, math.floor(Int.sv(ab, "blight_max_stacks", 5)));
            if (!Tw.IS_SRV) return;
            this.SetStackCount(math.min(this.maxStacks, this.GetStackCount() + 1));
            this.syncMr();
        }
        OnStackCountChanged(_oldStackCount: number): void {
            if (!Tw.IS_SRV) return;
            this.syncMr();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.mrTooltipFuncs ??= [ModifierFunction.MAGICAL_RESISTANCE_BONUS, ModifierFunction.TOOLTIP]);
        }
        GetModifierMagicalResistanceBonus(): number {
            return -this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    // ------------------------------------------------------------------------
    // 17. CLINKZ Q — `ot_clinkz_strafe` (`clinkz_hellfire_volley`)
    //     O(1) Searing Barrage: Strafe Projectile Disjoint + 3-Arrow Focused Burst + Archer Salvo + 3-Stack Cinder Mark
    // ------------------------------------------------------------------------

    @registerAbility("ot_clinkz_strafe")
    class ot_clinkz_strafe extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 750);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const dur = Int.sv(this, "duration", 8.0);
            const cnt = math.max(1, math.floor(Int.sv(this, "attack_count", 4)));

            ProjectileManager.ProjectileDodge(anchor);
            Oh.burstFx({
                path: "particles/econ/items/clinkz/clinkz_ti9_immortal/clinkz_ti9_summon_start_lava_burst.vpcf",
                pos: anchor.GetAbsOrigin(),
                owner: caster,
            });
            Int.playSfx("Hero_Clinkz.Strafe", anchor, 0.12, 2);
            anchor.AddNewModifier(caster, this, "modifier_ot_oh_clinkz_volley", { duration: dur, cnt });
        }
        OnProjectileHit_ExtraData(
            target: CDOTA_BaseNPC | undefined,
            loc: Vector,
            extraData: { dmg?: number },
        ): boolean {
            if (!Tw.IS_SRV) return true;
            const caster = this.GetCaster();
            if (
                caster === undefined ||
                caster.IsNull() ||
                !Int.isCombatActive(caster) ||
                target === undefined ||
                target.IsNull() ||
                !target.IsAlive() ||
                target.IsInvulnerable()
            ) {
                return true;
            }
            const dmg = tonumber(extraData?.dmg) ?? math.max(1, caster.GetAverageTrueAttackDamage(target) * 0.75);
            Oh.dealOverhaulSpellDamage(
                caster,
                target,
                this,
                dmg,
                DamageTypes.PHYSICAL,
                DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL,
            );
            applyClinkzCinderMark(caster, this, target, loc);
            return true;
        }
    }

    function applyClinkzCinderMark(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        target: CDOTA_BaseNPC,
        loc: Vector,
    ): void {
        if (!Tw.IS_SRV || caster.IsNull() || ab === undefined || ab.IsNull() || target.IsNull() || !target.IsAlive()) {
            return;
        }
        const thresh = math.max(2, math.floor(Int.sv(ab, "hits_required", 3)));
        const markDur = Int.sv(ab, "cinder_duration", 5.0);
        const mod = target.AddNewModifier(caster, ab, "modifier_ot_oh_clinkz_cinder_mark", {
            duration: Tw.scaleEnemyDebuffDur(caster, target, markDur),
        });
        if (mod === undefined || mod.IsNull()) return;
        const nextStacks = mod.GetStackCount() + 1;
        if (nextStacks >= thresh) {
            mod.Destroy();
            const rad = Tw.resolveUnitEffectiveRadius(caster, Int.sv(ab, "cinder_radius", 275));
            const burstDmg = Oh.special(ab, "burst_damage");
            Oh.burstFx({
                path: "particles/econ/items/clinkz/clinkz_ti9_immortal/clinkz_ti9_strafe_lava_splash.vpcf",
                pos: loc,
                owner: caster,
            });
            Int.playSfx("Hero_Clinkz.TarBomb.Target", target, 0.1, 3);
            const foes = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), loc, rad, true);
            for (let i = 0; i < foes.length; i++) {
                Oh.dealOverhaulSpellDamage(caster, foes[i], ab, burstDmg, DamageTypes.MAGICAL);
            }
        } else {
            mod.SetStackCount(nextStacks);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_clinkz_volley")
    class modifier_ot_oh_clinkz_volley extends BaseModifier {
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
            return "clinkz_strafe";
        }
        OnCreated(params?: { cnt?: number }): void {
            if (!Tw.IS_SRV) return;
            this.SetStackCount(math.max(1, math.floor(params?.cnt ?? Int.sv(this.GetAbility(), "attack_count", 4))));
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull()) {
                const auraFx = Oh.createSpellParticle(
                    "particles/econ/items/clinkz/clinkz_dark_carnival/clinkz_dark_carnival_summon_projectile_missile_linger.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(auraFx, 3, p);
                this.AddParticle(auraFx, false, false, -1, false, false);
                if (hub !== undefined) {
                    hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
                }
            }
        }
        OnRefresh(params?: { cnt?: number }): void {
            if (!Tw.IS_SRV) return;
            this.SetStackCount(math.max(1, math.floor(params?.cnt ?? Int.sv(this.GetAbility(), "attack_count", 4))));
        }
        private onAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                params.attacker !== p ||
                ab === undefined ||
                ab.IsNull() ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.GetTeamNumber() === p.GetTeamNumber() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                !Int.isCombatActive(p)
            ) {
                return;
            }
            const rem = this.GetStackCount();
            if (rem <= 0) {
                this.Destroy();
                return;
            }
            const nextRem = rem - 1;
            this.SetStackCount(nextRem);

            // Classic Strafe dodge on every barrage strike.
            ProjectileManager.ProjectileDodge(p);
            applyClinkzCinderMark(p, ab, tgt, tgt.GetAbsOrigin());

            const org = p.GetAbsOrigin();
            const launchLoc = Vector(org.x, org.y, org.z + 80);
            const arrowPct = Int.sv(ab, "arrow_damage_pct", 75) * 0.01;
            const arrowDmg = math.max(1, p.GetAverageTrueAttackDamage(tgt) * arrowPct);
            const rad = Int.sv(ab, "radius", 750);
            const extraCap = math.max(1, math.floor(Int.sv(ab, "extra_targets", 2)));
            const projEffect = Oh.spellParticle(
                "particles/econ/items/clinkz/clinkz_maraxiform/clinkz_maraxiform_searing_lava.vpcf",
            );

            Int.playSfx("Hero_Clinkz.SearingArrows", p, 0.1, 3);
            // Focused 3-arrow burst: 1 bonus arrow at primary + up to 2 nearby foes.
            ProjectileManager.CreateTrackingProjectile({
                Target: tgt,
                Source: p,
                vSourceLoc: launchLoc,
                Ability: ab,
                EffectName: projEffect,
                iMoveSpeed: 1350,
                bDodgeable: true,
                bProvidesVision: false,
                ExtraData: { dmg: arrowDmg },
            });

            const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), org, rad, false, true);
            let extras = 0;
            for (let i = 0; i < enemies.length && extras < extraCap; i++) {
                const e = enemies[i];
                if (e === tgt || e.IsBuilding() || e.IsOther()) continue;
                ProjectileManager.CreateTrackingProjectile({
                    Target: e,
                    Source: p,
                    vSourceLoc: launchLoc,
                    Ability: ab,
                    EffectName: projEffect,
                    iMoveSpeed: 1350,
                    bDodgeable: true,
                    bProvidesVision: false,
                    ExtraData: { dmg: arrowDmg },
                });
                extras += 1;
            }

            // Synchronized Skeleton Archer salvo (up to 6 owned archers within 1100u; archers use WARD/OTHER relationship class).
            const pPid = p.GetPlayerOwnerID();
            const allies = FindUnitsInRadius(
                p.GetTeamNumber(),
                org,
                undefined,
                1100,
                UnitTargetTeam.FRIENDLY,
                UnitTargetType.BASIC + UnitTargetType.OTHER,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
                false,
            );
            let archerShots = 0;
            for (let i = 0; i < allies.length && archerShots < 6; i++) {
                const a = allies[i];
                if (
                    a === undefined ||
                    a.IsNull() ||
                    !a.IsAlive() ||
                    a.GetUnitName() !== "npc_dota_clinkz_skeleton_archer"
                ) {
                    continue;
                }
                const isOwned = a.GetOwnerEntity() === p || (pPid >= 0 && a.GetPlayerOwnerID() === pPid);
                if (!isOwned) continue;
                const ap = a.GetAbsOrigin();
                const aDmg = math.max(1, a.GetAverageTrueAttackDamage(tgt));
                ProjectileManager.CreateTrackingProjectile({
                    Target: tgt,
                    Source: a,
                    vSourceLoc: Vector(ap.x, ap.y, ap.z + 72),
                    Ability: ab,
                    EffectName: projEffect,
                    iMoveSpeed: 1350,
                    bDodgeable: true,
                    bProvidesVision: false,
                    ExtraData: { dmg: aDmg },
                });
                archerShots += 1;
            }

            if (nextRem <= 0) this.Destroy();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.unsubscribeMod(p, this);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_clinkz_cinder_mark")
    class modifier_ot_oh_clinkz_cinder_mark extends BaseModifier {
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
            return "clinkz_strafe";
        }
        GetEffectName(): string {
            return Oh.spellParticle("particles/units/heroes/hero_clinkz/clinkz_burning_army_ground_fire.vpcf");
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
    }
}

// ============================================================================
// GROUP 4b: Sven R (#18), Brewmaster E (#19)
// ============================================================================

function registerRedistGroup4b(): void {
    // ------------------------------------------------------------------------
    // 18. SVEN R — `ot_sven_gods_strength` (`sven_paladin_crusade`)
    //     O(1) Crimson Transformation: Dispel + Slow-Immunity + Attribute-Scaled Blade Wave + Overkill Blast
    // ------------------------------------------------------------------------

    @registerAbility("ot_sven_gods_strength")
    class ot_sven_gods_strength extends BaseAbility {
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const dur = math.max(4.0, Int.sv(this, "duration", 12.0));

            // Basic dispel on transformation.
            anchor.Purge(false, true, false, false, false);
            Oh.burstFx({
                path: "particles/econ/items/sven/dark_carnival/sven_carnival_great_cleave_gods_strength_b.vpcf",
                pos: anchor.GetAbsOrigin(),
                owner: caster,
            });
            Int.playSfx("Hero_Sven.GodsStrength", anchor, 0.15, 2);
            anchor.AddNewModifier(caster, this, "modifier_ot_oh_sven_crusade", { duration: dur });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_sven_crusade")
    class modifier_ot_oh_sven_crusade extends BaseModifier {
        private snapAttr = 0;
        private lastVictimIdx = -1;
        private lastVictimPreHp = 0;
        private lastStrikeTotal = 0;
        private lastStrikeAt = 0;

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
            return "sven_gods_strength";
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.slowImmFuncs ??= [ModifierFunction.SLOW_RESISTANCE_STACKING]);
        }
        GetModifierSlowResistance_Stacking(): number {
            return 100;
        }
        private snapshotPrimary(): void {
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            const stats = Oh.getSafeHeroStats(p);
            this.snapAttr = math.max(stats.primary, p.GetMaxHealth() / 22);
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.snapshotPrimary();
            this.lastVictimIdx = -1;
            this.lastVictimPreHp = 0;
            this.lastStrikeTotal = 0;
            this.lastStrikeAt = 0;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const auraFx = Oh.createSpellParticle(
                    "particles/econ/events/diretide_2020/emblem/fall20_emblem_gem_red.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(auraFx, 3, pos);
                ParticleManager.SetParticleControl(auraFx, 5, Vector(math.max(1.5, this.GetDuration()), 0, 0));
                ParticleManager.SetParticleControl(auraFx, 8, Vector(1, 0, 0));
                this.AddParticle(auraFx, false, false, -1, false, false);
                if (hub !== undefined) {
                    hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
                    hub.subscribeAnyDeath(p, this, this.onAnyDeath);
                }
            }
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.snapshotPrimary();
        }
        private onAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                params.attacker !== p ||
                ab === undefined ||
                ab.IsNull() ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.GetTeamNumber() === p.GetTeamNumber() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                !Int.isCombatActive(p)
            ) {
                return;
            }
            const bonusDmg =
                Oh.special(ab, "strike_damage") +
                this.snapAttr * (Int.sv(ab, "stat_dmg_pct", 120) * 0.01);
            const pPos = p.GetAbsOrigin();
            const tPos = tgt.GetAbsOrigin();
            const { ux, uy } = Int.dir2D(pPos, tPos, p);

            this.lastVictimIdx = Oh.entIdxOf(tgt);
            this.lastVictimPreHp = tgt.GetHealth();
            this.lastStrikeTotal = (params.damage ?? 0) + bonusDmg;
            this.lastStrikeAt = GameRules.GetGameTime();

            Oh.dealOverhaulSpellDamage(
                p,
                tgt,
                ab,
                bonusDmg,
                DamageTypes.PHYSICAL,
                DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL,
            );
            Oh.burstFx({
                path: "particles/econ/items/sven/dark_carnival/sven_carnival_great_cleave_gods_strength.vpcf",
                pos: pPos,
                owner: p,
                cp1Pos: Vector(2, 2, 1),
                cp2Pos: tPos,
            });
            Int.playSfx("Hero_Sven.GreatCleave", tgt, 0.12, 3);

            // Project 700u piercing crimson blade-wave behind the target.
            const waveDist = Int.sv(ab, "wave_distance", 700);
            const waveWidth = Tw.resolveUnitEffectiveRadius(p, Int.sv(ab, "wave_width", 220));
            Oh.launchOverhaulLinearProj({
                caster: p,
                ability: ab,
                effectName: "",
                origin: Vector(pPos.x, pPos.y, pPos.z + 64),
                dirX: ux,
                dirY: uy,
                distance: waveDist,
                speed: 1600,
                startWidth: waveWidth,
                endWidth: waveWidth,
                dmg: bonusDmg,
                dmgType: DamageTypes.PHYSICAL,
                ignoreEntIdx: Oh.entIdxOf(tgt),
                onHit: (hitTgt, _loc, slot) => {
                    if (
                        hitTgt === undefined ||
                        hitTgt.IsNull() ||
                        !hitTgt.IsAlive() ||
                        slot.caster === undefined ||
                        slot.caster.IsNull()
                    ) {
                        return false;
                    }
                    Oh.dealOverhaulSpellDamage(
                        slot.caster,
                        hitTgt,
                        slot.ability,
                        slot.dmg,
                        DamageTypes.PHYSICAL,
                        DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL,
                    );
                    return false;
                },
            });
        }
        private onAnyDeath(deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                ab === undefined ||
                ab.IsNull() ||
                deadUnit === undefined ||
                deadUnit.IsNull() ||
                deadUnit.GetTeamNumber() === p.GetTeamNumber() ||
                !Int.isCombatActive(p)
            ) {
                return;
            }
            if (!Tw.isKillCreditedToCarrier(p, deadUnit, killer)) return;

            const dPos = deadUnit.GetAbsOrigin();
            const okRad = Tw.resolveUnitEffectiveRadius(p, Int.sv(ab, "overkill_radius", 650));
            const near = Oh.pickClosestEnemy(
                Oh.queryOverhaulEnemies(p.GetTeamNumber(), dPos, okRad, false),
                dPos.x,
                dPos.y,
                deadUnit,
            );
            if (near === undefined) return;

            const now = GameRules.GetGameTime();
            const matchedStrike =
                Oh.entIdxOf(deadUnit) === this.lastVictimIdx && now - this.lastStrikeAt <= 0.25;
            const rawExcess = matchedStrike ? math.max(0, this.lastStrikeTotal - this.lastVictimPreHp) : 0;
            const okPct = Int.sv(ab, "overkill_pct", 50);
            const minDmg = Oh.special(ab, "min_damage");
            const maxDmg = Oh.special(ab, "max_damage");
            const blastDmg = math.min(maxDmg, math.max(minDmg, minDmg + rawExcess * (okPct * 0.01)));
            const nextPos = near.GetAbsOrigin();

            Oh.dealOverhaulSpellDamage(
                p,
                near,
                ab,
                blastDmg,
                DamageTypes.PHYSICAL,
                DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL,
            );
            Oh.burstFx({
                path: "particles/econ/items/sven/dark_carnival/sven_carnival_great_cleave_gods_strength_crit.vpcf",
                pos: dPos,
                owner: p,
                cp1Pos: Vector(2, 2, 1),
                cp2Pos: nextPos,
            });
            Oh.burstFx({
                path: "particles/econ/events/fall_2022/blink/blink_dagger_fall_2022_crack_spawner_crack_bright.vpcf",
                pos: nextPos,
                owner: p,
            });
            Int.playSfx("Hero_Sven.GreatCleave", near, 0.12, 3);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.unsubscribeMod(p, this);
            }
        }
    }

    // ------------------------------------------------------------------------
    // 19. BREWMASTER E — `ot_brewmaster_drunken_brawler` (`brewmaster_flying_keg`)
    //     O(1) Drunken Kata: 4-Element Sequential Martial Stance (Earth -> Storm -> Fire -> Void)
    // ------------------------------------------------------------------------

    @registerAbility("ot_brewmaster_drunken_brawler")
    class ot_brewmaster_drunken_brawler extends BaseAbility {
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const dur = Int.sv(this, "duration", 8.0);
            Int.playSfx("Hero_Brewmaster.Brawler.Crit", anchor, 0.12, 2);
            anchor.AddNewModifier(caster, this, "modifier_ot_oh_brew_kata", { duration: dur });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_brew_kata")
    class modifier_ot_oh_brew_kata extends BaseModifier {
        private formIdx = 0;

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
            return "brewmaster_drunken_brawler";
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.formIdx = 0;
            this.SetStackCount(4);
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const stanceFx = Oh.createSpellParticle(
                    "particles/econ/events/diretide_2020/emblem/fall20_emblem_gem_green_base.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(stanceFx, 3, pos);
                ParticleManager.SetParticleControl(stanceFx, 5, Vector(math.max(1.5, this.GetDuration()), 0, 0));
                this.AddParticle(stanceFx, false, false, -1, false, false);
                if (hub !== undefined) {
                    hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
                }
            }
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.formIdx = 0;
            this.SetStackCount(4);
        }
        private onAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                params.attacker !== p ||
                ab === undefined ||
                ab.IsNull() ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.GetTeamNumber() === p.GetTeamNumber() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                !Int.isCombatActive(p)
            ) {
                return;
            }
            const form = this.formIdx;
            this.formIdx += 1;
            const remCharges = math.max(0, 4 - this.formIdx);
            this.SetStackCount(remCharges);

            const pPos = p.GetAbsOrigin();
            const tPos = tgt.GetAbsOrigin();

            if (form === 0) {
                // Form 1 — Earth: Single-target Boulder Smash + 0.7s stun + Rock Barrier.
                const earthDmg = Oh.special(ab, "stomp_damage");
                const earthStun = Int.sv(ab, "earth_stun", 0.7);
                const rockBar = Oh.special(ab, "self_barrier");
                Oh.dealOverhaulSpellDamage(p, tgt, ab, earthDmg, DamageTypes.PHYSICAL);
                if (!tgt.IsNull() && tgt.IsAlive() && !tgt.IsMagicImmune() && earthStun > 0) {
                    tgt.AddNewModifier(p, ab, "modifier_stunned", {
                        duration: Tw.scaleEnemyDebuffDur(p, tgt, earthStun),
                    });
                }
                if (rockBar > 0) Oh.applyOverhaulAllBarrier(p, p, ab, rockBar, 3.0);
                Oh.burstFx({
                    path: "particles/econ/events/fall_2022/forcestaff/forcestaff_front_rocks_fall2022.vpcf",
                    pos: tPos,
                    owner: p,
                });
                Int.playSfx("Hero_Brewmaster.Brawler.Crit", tgt, 0.12, 2);
            } else if (form === 1) {
                // Form 2 — Storm: Cyclonic gust disarming target + 1 adjacent foe + brief Wind Deflection.
                const stormRad = Tw.resolveUnitEffectiveRadius(p, Int.sv(ab, "storm_radius", 400));
                const stormDmg = Oh.special(ab, "shock_damage");
                const stormDisarm = Int.sv(ab, "storm_disarm", 1.8);
                const stormTargets: CDOTA_BaseNPC[] = [tgt];
                const adj = Oh.pickClosestEnemy(
                    Oh.queryOverhaulEnemies(p.GetTeamNumber(), tPos, stormRad, true),
                    tPos.x,
                    tPos.y,
                    tgt,
                );
                if (adj !== undefined) stormTargets.push(adj);
                for (let i = 0; i < stormTargets.length; i++) {
                    const e = stormTargets[i];
                    if (e.IsMagicImmune()) continue;
                    Oh.dealOverhaulSpellDamage(p, e, ab, stormDmg, DamageTypes.MAGICAL);
                    if (!e.IsNull() && e.IsAlive() && stormDisarm > 0) {
                        e.AddNewModifier(p, ab, "modifier_disarmed", {
                            duration: Tw.scaleEnemyDebuffDur(p, e, stormDisarm),
                        });
                    }
                }
                p.AddNewModifier(p, ab, "modifier_ot_oh_brew_wind_deflect", { duration: 1.5 });
                Oh.burstFx({
                    path: "particles/econ/events/fall_2022/cyclone/cyclone_initial_fall2022.vpcf",
                    pos: tPos,
                    owner: p,
                });
                Int.playSfx("Hero_Brewmaster.WindWalk", p, 0.12, 2);
            } else if (form === 2) {
                // Form 3 — Fire: Forward 350u flame cone that auto-ignites Cinder Brew.
                const coneDist = Tw.resolveUnitEffectiveRadius(p, Int.sv(ab, "fire_cone_distance", 350));
                const fireDmg = Oh.special(ab, "fire_damage");
                const { ux, uy } = Int.dir2D(pPos, tPos, p);
                const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), pPos, coneDist, true);
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    const ep = e.GetAbsOrigin();
                    const dx = ep.x - pPos.x;
                    const dy = ep.y - pPos.y;
                    const d = math.sqrt(dx * dx + dy * dy);
                    if (e !== tgt && d > 48 && (dx * ux + dy * uy) / d < 0.55) continue;
                    const hasBrew = e.HasModifier("modifier_brewmaster_cinder_brew");
                    Oh.dealOverhaulSpellDamage(p, e, ab, hasBrew ? fireDmg * 1.3 : fireDmg, DamageTypes.MAGICAL);
                }
                Oh.burstFx({
                    path: "particles/econ/events/fall_2022/blink/cyclone_lava_splat_ground_fall2022.vpcf",
                    pos: tPos,
                    owner: p,
                });
                Int.playSfx("Hero_Brewmaster.CinderBrew.Ignite", tgt, 0.12, 2);
            } else {
                // Form 4 — Void: Inward 375u astral pull + -20% Status & Magic Resistance + 25% Kata CD refund.
                const voidRad = Tw.resolveUnitEffectiveRadius(p, Int.sv(ab, "void_radius", 375));
                const voidDmg = Oh.special(ab, "pulse_damage");
                const debDur = Int.sv(ab, "void_debuff_duration", 3.0);
                const refundPct = Int.sv(ab, "cd_refund_pct", 25);
                const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), tPos, voidRad, true);
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    Int.pullEnemyInward(p, ab, e, tPos.x, tPos.y, tPos.z, 140, 0.25);
                    Oh.dealOverhaulSpellDamage(p, e, ab, voidDmg, DamageTypes.MAGICAL);
                    if (!e.IsNull() && e.IsAlive()) {
                        e.AddNewModifier(p, ab, "modifier_ot_oh_brew_void_debuff", {
                            duration: Tw.scaleEnemyDebuffDur(p, e, debDur),
                        });
                    }
                }
                Int.shaveSingleCooldownPct(ab, refundPct);
                Oh.burstFx({
                    path: "particles/econ/events/frostivus/frostivus_tree_cast.vpcf",
                    pos: tPos,
                    owner: p,
                });
                Int.playSfx("Hero_Brewmaster.Void.AstralPulse", tgt, 0.12, 2);
            }

            if (remCharges <= 0) this.Destroy();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.unsubscribeMod(p, this);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_brew_wind_deflect")
    class modifier_ot_oh_brew_wind_deflect extends BaseModifier {
        private deflectPct = 35;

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
            return "brewmaster_drunken_brawler";
        }
        OnCreated(): void {
            this.deflectPct = Int.sv(this.GetAbility(), "wind_deflect_pct", 35);
        }
        OnRefresh(): void {
            this.deflectPct = Int.sv(this.GetAbility(), "wind_deflect_pct", 35);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.canopyFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierIncomingDamage_Percentage(): number {
            return -this.deflectPct;
        }
        OnTooltip(): number {
            return this.deflectPct;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_brew_void_debuff")
    class modifier_ot_oh_brew_void_debuff extends BaseModifier {
        private resistShred = 20;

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
            return "brewmaster_void_astral_pulse";
        }
        OnCreated(): void {
            this.resistShred = Int.sv(this.GetAbility(), "void_resist_shred", 20);
        }
        OnRefresh(): void {
            this.resistShred = Int.sv(this.GetAbility(), "void_resist_shred", 20);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (RD.voidDebuffFuncs ??= [
                ModifierFunction.MAGICAL_RESISTANCE_BONUS,
                ModifierFunction.STATUS_RESISTANCE_STACKING,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierMagicalResistanceBonus(): number {
            return -this.resistShred;
        }
        GetModifierStatusResistanceStacking(): number {
            return -this.resistShred;
        }
        OnTooltip(): number {
            return this.resistShred;
        }
    }
}

export function registerOverhaulRedistributedAbilities(): void {
    if (RD.registered) return;
    RD.registered = true;
    registerRedistGroup1a();
    registerRedistGroup1b();
    registerRedistGroup2();
    registerRedistGroup2b();
    registerRedistGroup3a();
    registerRedistGroup3b();
    registerRedistGroup4a();
    registerRedistGroup4b();
}

registerOverhaulRedistributedAbilities();
