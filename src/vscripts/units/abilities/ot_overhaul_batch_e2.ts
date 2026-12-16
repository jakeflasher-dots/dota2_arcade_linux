import { HealCredit } from "../../shared/health_credit";
import { UnitAmountModifier } from "../../shared/amount_modifier";
import { AbilityBarrier } from "./ability_barrier";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports, `0` `try-finally`, `0` monkey-patches)
 * Wave 3+4 Base Ability Replacements & Hooks (`12` Specs, 100% Binary-Verified VFX, Full Scepter/Shard Parity):
 *  1.  Vengeful Spirit   (`ot_vengefulspirit_nether_swap`       — Phantom Swap)
 *  2.  Phoenix           (`ot_phoenix_fire_spirits`             — Sunfire Volley, Shard)
 *  3.  Phoenix           (`ot_phoenix_supernova`                — Solar Rebirth, Scepter)
 *  4.  Templar Assassin  (`ot_templar_assassin_psionic_trap`    — Psionic Resonance, Scepter)
 *  5.  Clockwerk         (`ot_rattletrap_power_cogs`            — Magnetic Pinball Cogs)
 *  6.  Storm Spirit      (`ot_storm_spirit_ball_lightning`      — Lightning Surge)
 *  7.  Broodmother       (`ot_broodmother_spin_web`             — Predator's Web, Scepter)
 *  8.  Broodmother       (`ot_broodmother_spawn_spiderlings`    — Brood Swarm)
 *  9.  Broodmother       (`broodmother_insatiable_hunger`       — Brood Frenzy, Shard)
 *  10. Spirit Breaker    (`ot_spirit_breaker_nether_strike`     — Nether Rift Bash, Scepter + Shard)
 *  11. Zeus              (`ot_zuus_thundergods_wrath`           — Arena Wrath)
 *  12. Batrider          (`ot_batrider_flaming_lasso`           — Napalm Lash, Scepter)
 */

import { setPfxControlEntHitloc } from "../../modifiers/particle_bindings";
import { createCrystalWarning } from "../../shared/ground_telegraph";
import {
    BaseAbility,
    BaseModifier,
    BaseModifierMotionHorizontal,
    registerAbility,
    registerModifier,
} from "../../lib/dota_ts_adapter";
import * as Tw from "../../items/ot_timewarped_common";
import * as Oh from "./ot_overhaul_common";

const MOD_FILE = "units/abilities/ot_overhaul_batch_e2.lua";

const S = {
    vengeMarkFuncs: undefined as ModifierFunction[] | undefined,
    phoenixBurnFuncs: undefined as ModifierFunction[] | undefined,
    phoenixShellFuncs: undefined as ModifierFunction[] | undefined,
    taSlowFuncs: undefined as ModifierFunction[] | undefined,
    stormDashStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    broodTangleFuncs: undefined as ModifierFunction[] | undefined,
    broodPredatorFuncs: undefined as ModifierFunction[] | undefined,
    broodPredatorStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    broodPoisonFuncs: undefined as ModifierFunction[] | undefined,
    broodFrenzyStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    broodVenomFuncs: undefined as ModifierFunction[] | undefined,
    sbPhaseStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    sbWakeFuncs: undefined as ModifierFunction[] | undefined,
    sbBreakStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    lassoFuncs: undefined as ModifierFunction[] | undefined,
    lassoStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    broodWebsByCaster: {} as Record<number, CDOTA_BaseNPC[] | undefined>,
    broodSpideritesByCaster: {} as Record<number, CDOTA_BaseNPC[] | undefined>,
};

Oh.registerRoundCleanupCallback("batch_e2_cleanup", () => {
    S.broodWebsByCaster = {};
    S.broodSpideritesByCaster = {};
});

const Int = {
    abVal(ab: CDOTABaseAbility | undefined, key: string, fallback: number): number {
        return Oh.readOverhaulOrAbilityVal(ab, key, fallback);
    },

    pfxOwner(u: CDOTA_BaseNPC | undefined): CDOTA_BaseNPC | undefined {
        if (u === undefined || u.IsNull()) return undefined;
        return Oh.resolveIllusionOwnerHero(u) ?? u;
    },

    hasScepter(u: CDOTA_BaseNPC | undefined): boolean {
        if (u === undefined || u.IsNull()) return false;
        if (!Tw.IS_SRV) {
            return (
                u.HasModifier("modifier_item_ultimate_scepter") ||
                u.HasModifier("modifier_item_ultimate_scepter_consumed")
            );
        }
        if (u.HasScepter() || u.HasModifier("modifier_item_ultimate_scepter_consumed")) return true;
        const anchor = Oh.resolveTangibleAllyAnchor(u);
        return (
            anchor !== u &&
            !anchor.IsNull() &&
            (anchor.HasScepter() || anchor.HasModifier("modifier_item_ultimate_scepter_consumed"))
        );
    },

    hasShard(u: CDOTA_BaseNPC | undefined): boolean {
        if (u === undefined || u.IsNull()) return false;
        if (u.HasModifier("modifier_item_aghanims_shard")) return true;
        if (!Tw.IS_SRV) return false;
        const anchor = Oh.resolveTangibleAllyAnchor(u);
        return anchor !== u && !anchor.IsNull() && anchor.HasModifier("modifier_item_aghanims_shard");
    },

    safeRemove(ent: CBaseEntity | undefined): void {
        if (!Tw.IS_SRV || ent === undefined || ent.IsNull()) return;
        const rb = Oh.getRosterBridgeLazy();
        if (rb !== undefined) rb.safeRemoveEntity(ent);
    },

    bindPropPoint(
        fx: ParticleID,
        cp: number,
        prop: CBaseAnimatingActivity | undefined,
        fallback: Vector,
    ): void {
        if (prop !== undefined && !prop.IsNull() && prop.ScriptLookupAttachment("attach_hitloc") > 0) {
            setPfxControlEntHitloc(fx, cp, prop, fallback);
        } else {
            ParticleManager.SetParticleControl(fx, cp, fallback);
        }
    },

    canTranslateCaster(caster: CDOTA_BaseNPC): boolean {
        if (caster.IsNull() || !caster.IsAlive()) return false;
        if (Oh.isSyntheticOrProxyCast(caster)) return false;
        if (caster.GetUnitName() === "npc_ot_omg_vfx_carrier") return false;
        return true;
    },

    playSfx(soundName: string, emitter: CDOTA_BaseNPC | undefined, minIntervalSec?: number, maxPerTick?: number): void {
        if (!Tw.IS_SRV || emitter === undefined || emitter.IsNull()) return;
        const hub = Tw.getItemEventHub();
        if (hub !== undefined) hub.emitCombatSound(soundName, emitter, minIntervalSec, maxPerTick);
    },

    safeMoveUnit(unit: CDOTA_BaseNPC, dest: Vector, fallbackOrigin: Vector): void {
        if (!Tw.IS_SRV || unit.IsNull()) return;
        const hub = Tw.getItemEventHub();
        if (hub !== undefined) {
            hub.displaceUnitAirSafe(unit, dest, fallbackOrigin);
            return;
        }
        FindClearSpaceForUnit(unit, GetGroundPosition(dest, unit), true);
    },

    resolveCursorPos(origin: Vector, rawCursor: Vector, caster: CDOTA_BaseNPC): Vector {
        if (rawCursor.x === 0 && rawCursor.y === 0 && rawCursor.z === 0) {
            const fwd = caster.GetForwardVector();
            return GetGroundPosition(Vector(origin.x + fwd.x * 300, origin.y + fwd.y * 300, origin.z), caster);
        }
        return GetGroundPosition(rawCursor, caster);
    },

    resolvePointTarget(
        origin: Vector,
        target: CDOTA_BaseNPC | undefined,
        rawCursor: Vector,
        caster: CDOTA_BaseNPC,
    ): Vector {
        if (target !== undefined && !target.IsNull() && target.IsAlive()) {
            return GetGroundPosition(target.GetAbsOrigin(), caster);
        }
        return Int.resolveCursorPos(origin, rawCursor, caster);
    },

    dir2D(from: Vector, to: Vector, caster: CDOTA_BaseNPC): { ux: number; uy: number; dist: number } {
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const dist = math.sqrt(dx * dx + dy * dy);
        if (dist > 1) {
            return { ux: dx / dist, uy: dy / dist, dist };
        }
        const fwd = caster.GetForwardVector();
        const fl = math.sqrt(fwd.x * fwd.x + fwd.y * fwd.y);
        return fl > 0.01 ? { ux: fwd.x / fl, uy: fwd.y / fl, dist: 0 } : { ux: 1, uy: 0, dist: 0 };
    },

    applyPullInward(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        enemy: CDOTA_BaseNPC,
        cx: number,
        cy: number,
        cz: number,
        maxPull: number,
        dur: number,
    ): void {
        if (maxPull <= 0 || enemy.IsNull() || !enemy.IsAlive() || Oh.isDisplacementImmuneUnit(enemy)) return;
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

    applyPushOutward(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        enemy: CDOTA_BaseNPC,
        cx: number,
        cy: number,
        cz: number,
        pushDist: number,
        dur: number,
        height: number,
    ): void {
        if (pushDist <= 0 || enemy.IsNull() || !enemy.IsAlive() || Oh.isDisplacementImmuneUnit(enemy)) return;
        enemy.AddNewModifier(caster, ab, "modifier_knockback", {
            center_x: cx,
            center_y: cy,
            center_z: cz,
            duration: dur,
            knockback_duration: dur,
            knockback_distance: pushDist,
            knockback_height: height,
            should_stun: 0,
        });
    },

    applyForwardBowl(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        enemy: CDOTA_BaseNPC,
        ux: number,
        uy: number,
        pushDist: number,
        dur: number,
        height: number,
    ): void {
        if (pushDist <= 0 || enemy.IsNull() || !enemy.IsAlive() || Oh.isDisplacementImmuneUnit(enemy)) return;
        const ep = enemy.GetAbsOrigin();
        enemy.AddNewModifier(caster, ab, "modifier_knockback", {
            center_x: ep.x - ux * 120,
            center_y: ep.y - uy * 120,
            center_z: ep.z,
            duration: dur,
            knockback_duration: dur,
            knockback_distance: pushDist,
            knockback_height: height,
            should_stun: 0,
        });
    },

    sortBucketByMaxHpAndDist(list: CDOTA_BaseNPC[], cx: number, cy: number): void {
        const n = list.length;
        for (let i = 1; i < n; i++) {
            const cur = list[i];
            const curHp = cur.GetMaxHealth();
            const cp = cur.GetAbsOrigin();
            const curDsq = (cp.x - cx) * (cp.x - cx) + (cp.y - cy) * (cp.y - cy);
            let j = i - 1;
            while (j >= 0) {
                const prev = list[j];
                const prevHp = prev.GetMaxHealth();
                const pp = prev.GetAbsOrigin();
                const prevDsq = (pp.x - cx) * (pp.x - cx) + (pp.y - cy) * (pp.y - cy);
                if (prevHp > curHp || (prevHp === curHp && prevDsq <= curDsq)) break;
                list[j + 1] = prev;
                j -= 1;
            }
            list[j + 1] = cur;
        }
    },

    refreshNonUltAbilities(unit: CDOTA_BaseNPC, skipAb: CDOTABaseAbility | undefined): void {
        if (!Tw.IS_SRV || unit.IsNull()) return;
        const count = unit.GetAbilityCount();
        for (let i = 0; i < count; i++) {
            const ab = unit.GetAbilityByIndex(i);
            if (ab === undefined || ab.IsNull() || ab === skipAb) continue;
            if (ab.GetLevel() <= 0 || ab.IsItem() || ab.IsPassive()) continue;
            if (ab.GetAbilityType() === AbilityTypes.ULTIMATE) continue;
            const lvIdx = math.max(0, ab.GetLevel() - 1);
            if (
                typeof ab.GetMaxAbilityCharges === "function" &&
                typeof ab.SetCurrentAbilityCharges === "function" &&
                ab.GetMaxAbilityCharges(lvIdx) > 0
            ) {
                ab.SetCurrentAbilityCharges(ab.GetMaxAbilityCharges(lvIdx));
            }
            if (!ab.IsCooldownReady()) ab.EndCooldown();
        }
    },
};

// ============================================================================
// GROUP 1: Vengeful Spirit, Phoenix (Fire Spirits & Supernova)
// ============================================================================

function registerBatchE2Group1(): void {
    // ------------------------------------------------------------------------
    // 1. VENGEFUL SPIRIT — `ot_vengefulspirit_nether_swap` (`venge_rift_projection`)
    // ------------------------------------------------------------------------

    @registerAbility("ot_vengefulspirit_nether_swap")
    class ot_vengefulspirit_nether_swap extends BaseAbility {
        GetAOERadius(): number {
            return Int.abVal(this, "radius", 325);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = Int.resolvePointTarget(origin, target, this.GetCursorPosition(), caster);

            const rad = Int.abVal(this, "radius", 325);
            const dmg = Oh.special(this, "damage");
            const rupturePct = Int.abVal(this, "rupture_bonus_pct", 35);
            const debuffDur = Int.abVal(this, "debuff_duration", 6.0);
            const peelRange = Int.abVal(this, "peel_range", 300);
            const peelDist = Int.abVal(this, "peel_distance", 550);
            const abductCap = math.max(1, math.floor(Int.abVal(this, "abduct_targets", 3)));
            const barrierBase = Oh.special(this, "barrier_amount");
            const barrierDmgPct = Int.abVal(this, "barrier_dmg_pct", 25);
            const barrierCap = Oh.special(this, "barrier_cap");

            const fxOwn = Int.pfxOwner(caster);
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const srcEnt = !anchor.IsNull() && anchor.IsAlive() ? anchor : caster;
            const srcPos = srcEnt.GetAbsOrigin();
            const dir = Int.dir2D(srcPos, cursor, caster);
            const isPeel = dir.dist <= peelRange;
            const pocketDist = srcEnt.IsRangedAttacker() ? 420 : 160;

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), cursor, rad, false);
            const focusEnt =
                target !== undefined && !target.IsNull() && target.IsAlive()
                    ? target
                    : Oh.pickClosestEnemy(enemies, cursor.x, cursor.y);

            const tetherFx = Oh.createSpellParticle(
                "particles/econ/items/vengeful/vengeful_arcana/vengeful_arcana_forcestaff_v2.vpcf",
                ParticleAttachment.CUSTOMORIGIN,
                fxOwn,
            );
            setPfxControlEntHitloc(tetherFx, 0, srcEnt);
            if (focusEnt !== undefined && !focusEnt.IsNull()) {
                setPfxControlEntHitloc(tetherFx, 1, focusEnt);
            } else {
                ParticleManager.SetParticleControl(tetherFx, 1, cursor);
            }
            Tw.destroyTimedParticle(tetherFx, 0.7);

            const groundFx = Oh.createSpellParticle(
                "particles/econ/items/vengeful/vengeful_arcana/vengeful_arcana_forcestaff_v2_ground_crack_spawner.vpcf",
                ParticleAttachment.WORLDORIGIN,
                fxOwn,
            );
            ParticleManager.SetParticleControl(groundFx, 0, cursor);
            Tw.destroyTimedParticle(groundFx, 1.0);

            const burstFx = Oh.createSpellParticle(
                "particles/econ/items/vengeful/vengeful_arcana/vengeful_arcana_aura_cast_v2.vpcf",
                ParticleAttachment.WORLDORIGIN,
                fxOwn,
            );
            ParticleManager.SetParticleControl(burstFx, 0, cursor);
            ParticleManager.SetParticleControl(burstFx, 2, cursor);
            Tw.destroyTimedParticle(burstFx, 1.0);

            Int.playSfx("Hero_VengefulSpirit.NetherSwap", caster);

            // Pick primary + nearest foes up to abductCap for directional displacement.
            const swapChosen: Record<number, number | undefined> = {};
            let swapCount = 0;
            if (focusEnt !== undefined && !focusEnt.IsNull() && focusEnt.IsAlive() && !focusEnt.IsInvulnerable()) {
                const fIdx = Oh.entIdxOf(focusEnt);
                if (fIdx >= 0) {
                    swapChosen[fIdx] = swapCount;
                    swapCount += 1;
                }
            }
            while (swapCount < abductCap) {
                let best: CDOTA_BaseNPC | undefined;
                let bestDsq = 1e18;
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable()) continue;
                    const eIdx = Oh.entIdxOf(e);
                    if (eIdx < 0 || swapChosen[eIdx] !== undefined) continue;
                    const ep = e.GetAbsOrigin();
                    const dsq = (ep.x - cursor.x) * (ep.x - cursor.x) + (ep.y - cursor.y) * (ep.y - cursor.y);
                    if (dsq < bestDsq) {
                        bestDsq = dsq;
                        best = e;
                    }
                }
                if (best === undefined) break;
                swapChosen[Oh.entIdxOf(best)] = swapCount;
                swapCount += 1;
            }

            let totalDealt = 0;
            const perpX = -dir.uy;
            const perpY = dir.ux;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable()) continue;
                e.Interrupt();
                const eIdx = Oh.entIdxOf(e);
                const slot = eIdx >= 0 ? swapChosen[eIdx] : undefined;
                let hitDmg = dmg;
                if (slot !== undefined) {
                    if (Oh.isDisplacementImmuneUnit(e)) {
                        hitDmg = dmg * (1 + rupturePct * 0.01);
                    } else {
                        const lateral = slot === 0 ? 0 : slot === 1 ? 85 : -85;
                        const targetDist = isPeel ? peelDist : pocketDist;
                        const destPos = Vector(
                            srcPos.x + dir.ux * targetDist + perpX * lateral,
                            srcPos.y + dir.uy * targetDist + perpY * lateral,
                            srcPos.z,
                        );
                        Int.safeMoveUnit(e, destPos, e.GetAbsOrigin());
                    }
                }
                totalDealt += Oh.dealOverhaulSpellDamage(caster, e, this, hitDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    e.AddNewModifier(caster, this, "modifier_ot_oh_venge_rift_armor", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, debuffDur),
                    });
                }
            }

            const barrierAmt = math.min(
                math.max(barrierBase, barrierCap),
                barrierBase + totalDealt * barrierDmgPct * 0.01,
            );
            Oh.applyAllDamageBarrier(anchor, caster, this, barrierAmt, debuffDur, barrierCap > 0 ? barrierCap : undefined);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_venge_rift_armor")
    class modifier_ot_oh_venge_rift_armor extends UnitAmountModifier {
        private ampPct = 15;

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
            return "vengefulspirit_nether_swap";
        }
        private syncVals(): void {
            const v = Int.abVal(this.GetAbility(), "dmg_amp_pct", 15);
            this.ampPct = v;
            this.setAmount(v);
        }
        OnCreated(): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.syncVals();
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/vengeful/vengeful_arcana/vengeful_arcana_buff_overhead_v3.vpcf",
                    ParticleAttachment.OVERHEAD_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControlEnt(
                    fx,
                    2,
                    p,
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    "attach_hitloc",
                    p.GetAbsOrigin(),
                    true,
                );
                this.AddParticle(fx, false, false, -1, false, false);
            }
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.syncVals();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.vengeMarkFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierIncomingDamage_Percentage(): number {
            return Tw.IS_SRV ? this.ampPct : Int.abVal(this.GetAbility(), "dmg_amp_pct", this.amount);
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    // ------------------------------------------------------------------------
    // 2. PHOENIX — `ot_phoenix_fire_spirits` (`phoenix_sunfire_volley`, Shard)
    // ------------------------------------------------------------------------

    @registerAbility("ot_phoenix_fire_spirits")
    class ot_phoenix_fire_spirits extends BaseAbility {
        GetAOERadius(): number {
            return Int.abVal(this, "radius", 340);
        }
        GetIntrinsicModifierName(): string {
            return "modifier_ot_oh_phoenix_spirits_shard";
        }
        GetCooldown(level: number): number {
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && Int.hasShard(caster)) {
                return Int.abVal(this, "shard_charge_restore_time", 7.0);
            }
            return super.GetCooldown(level);
        }
        OnUpgrade(): void {
            if (!Tw.IS_SRV) return;
            this.syncShardHolder();
        }
        OnInventoryContentsChanged(): void {
            if (!Tw.IS_SRV) return;
            this.syncShardHolder();
        }
        private syncShardHolder(): modifier_ot_oh_phoenix_spirits_shard | undefined {
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return undefined;
            const mod = caster.FindModifierByName("modifier_ot_oh_phoenix_spirits_shard") as
                | modifier_ot_oh_phoenix_spirits_shard
                | undefined;
            if (mod !== undefined && !mod.IsNull()) {
                mod.syncShardState();
                return mod;
            }
            return undefined;
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const center = Int.resolvePointTarget(origin, target, this.GetCursorPosition(), caster);

            const hasShard = Int.hasShard(caster);
            const shardMod = this.syncShardHolder();
            if (hasShard && shardMod !== undefined) {
                shardMod.consumeShardCharge();
            }

            const rad = Int.abVal(this, "radius", 340);
            const baseCount = math.max(1, math.floor(Int.abVal(this, "spirit_count", 4)));
            const bonusCount = hasShard ? math.max(0, math.floor(Int.abVal(this, "shard_bonus_spirits", 1))) : 0;
            const count = baseCount + bonusCount;
            const spreadR = math.min(rad * 0.42, 145);
            const travelDur = 0.26;
            const repeatScale = Int.abVal(this, "repeat_hit_pct", 35) * 0.01;
            const isSynthetic = Oh.isSyntheticOrProxyCast(caster);
            const hitCounts: Record<number, number | undefined> = {};

            for (let i = 0; i < count; i++) {
                let landX = center.x;
                let landY = center.y;
                if (i > 0) {
                    const ang = (2.0 * math.pi * (i - 1)) / math.max(1, count - 1);
                    landX = center.x + math.cos(ang) * spreadR;
                    landY = center.y + math.sin(ang) * spreadR;
                }
                const landPos = GetGroundPosition(Vector(landX, landY, center.z), caster);
                const launchDelay = i * 0.14;

                const fireLaunchFx = (): boolean => {
                    if (caster.IsNull() || this.IsNull() || !Oh.isActiveCombatOrFreePractice(caster, isSynthetic)) {
                        return false;
                    }
                    if (!isSynthetic && !caster.IsAlive()) return false;
                    const curOrg = caster.GetAbsOrigin();
                    const liveLaunch = Vector(curOrg.x, curOrg.y, curOrg.z + 72);
                    const lfx = Oh.createSpellParticle(
                        "particles/econ/items/phoenix/phoenix_ti10_immortal/phoenix_ti10_fire_spirit_launch_elements.vpcf",
                        ParticleAttachment.WORLDORIGIN,
                        Int.pfxOwner(caster),
                    );
                    ParticleManager.SetParticleControl(lfx, 0, liveLaunch);
                    ParticleManager.SetParticleControl(lfx, 3, landPos);
                    Tw.destroyTimedParticle(lfx, travelDur + 0.08);
                    Int.playSfx("Hero_Phoenix.FireSpirits.Launch", caster, 0.08, 4);
                    return true;
                };

                const scheduleImpact = (): void => {
                    Oh.scheduleOverhaulTimer(travelDur, () => {
                        if (caster.IsNull() || this.IsNull() || !Oh.isActiveCombatOrFreePractice(caster, true)) {
                            return undefined;
                        }
                        const effRad = Int.abVal(this, "radius", 340);
                        const impDmg = Oh.special(this, "impact_damage");
                        const burnDur = Int.abVal(this, "burn_duration", 4.0);

                        Oh.burstFx({
                            path: "particles/econ/items/phoenix/phoenix_ti10_immortal/phoenix_ti10_fire_spirit_ground_vertical_spray.vpcf",
                            pos: landPos,
                            owner: caster,
                            extraPosCps: [3],
                        });
                        Oh.burstFx({
                            path: "particles/econ/events/fall_2022/blink/blink_dagger_fall_2022_shockwave.vpcf",
                            pos: landPos,
                            owner: caster,
                        });
                        Int.playSfx("Hero_Phoenix.FireSpirits.Target", caster, 0.08, 4);

                        const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), landPos, effRad, true);
                        for (let k = 0; k < enemies.length; k++) {
                            const e = enemies[k];
                            if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) {
                                continue;
                            }
                            const eIdx = Oh.entIdxOf(e);
                            const prevHits = eIdx >= 0 ? (hitCounts[eIdx] ?? 0) : 0;
                            if (eIdx >= 0) hitCounts[eIdx] = prevHits + 1;
                            const hitDmg = prevHits === 0 ? impDmg : impDmg * repeatScale;
                            Oh.dealOverhaulSpellDamage(caster, e, this, hitDmg, DamageTypes.MAGICAL);
                            if (!e.IsNull() && e.IsAlive()) {
                                e.AddNewModifier(caster, this, "modifier_ot_oh_phoenix_sunfire_burn", {
                                    duration: Tw.scaleEnemyDebuffDur(caster, e, burnDur),
                                });
                            }
                        }
                        return undefined;
                    });
                };

                if (launchDelay <= 0.01) {
                    if (fireLaunchFx()) scheduleImpact();
                } else {
                    Oh.scheduleOverhaulTimer(launchDelay, () => {
                        if (fireLaunchFx()) scheduleImpact();
                        return undefined;
                    });
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_phoenix_spirits_shard")
    class modifier_ot_oh_phoenix_spirits_shard extends BaseModifier {
        private shardActive = false;
        private charges = 0;
        private maxCharges = 2;
        private nextRestoreAt = 0;
        private orbitFx?: ParticleID;

        IsHidden(): boolean {
            return !Int.hasShard(this.GetParent());
        }
        IsBuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        IsPermanent(): boolean {
            return true;
        }
        RemoveOnDeath(): boolean {
            return false;
        }
        GetTexture(): string {
            return "phoenix_fire_spirits";
        }
        private destroyOrbitFx(): void {
            if (this.orbitFx !== undefined) {
                ParticleManager.DestroyParticle(this.orbitFx, false);
                ParticleManager.ReleaseParticleIndex(this.orbitFx);
                this.orbitFx = undefined;
            }
        }
        private syncOrbitFx(): void {
            const p = this.GetParent();
            if (!this.shardActive || p === undefined || p.IsNull() || !p.IsAlive()) {
                this.destroyOrbitFx();
                return;
            }
            if (this.orbitFx === undefined) {
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/phoenix/phoenix_ti10_immortal/phoenix_ti10_fire_spirits_feather.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(fx, 1, Vector(this.charges, 0, 0));
                setPfxControlEntHitloc(fx, 3, p);
                ParticleManager.SetParticleControlEnt(
                    fx,
                    5,
                    p,
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    "attach_hitloc",
                    p.GetAbsOrigin(),
                    true,
                );
                this.orbitFx = fx;
            } else {
                ParticleManager.SetParticleControl(this.orbitFx, 1, Vector(this.charges, 0, 0));
            }
        }
        public syncShardState(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || ab === undefined || ab.IsNull()) return;
            const has = Int.hasShard(p) && ab.GetLevel() > 0 && !Tw.isWeakIllusion(p);
            const wantMax = math.max(1, math.floor(Int.abVal(ab, "shard_charges", 2)));
            this.maxCharges = wantMax;
            if (!has) {
                if (this.shardActive) {
                    this.shardActive = false;
                    this.charges = 0;
                    this.SetStackCount(0);
                    this.StartIntervalThink(-1);
                    this.destroyOrbitFx();
                }
                return;
            }
            if (!this.shardActive) {
                this.shardActive = true;
                this.charges = wantMax;
                this.nextRestoreAt = 0;
                this.SetStackCount(this.charges);
                this.StartIntervalThink(-1);
            } else if (this.charges > wantMax) {
                this.charges = wantMax;
                this.SetStackCount(this.charges);
            }
            this.syncOrbitFx();
        }
        public consumeShardCharge(): void {
            if (!Tw.IS_SRV) return;
            this.syncShardState();
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (!this.shardActive || p === undefined || p.IsNull() || ab === undefined || ab.IsNull()) return;
            const now = GameRules.GetGameTime();
            if (this.charges <= 0) {
                // Refresher / round reset refreshed ability cooldown: restore full charge pool before consuming 1.
                this.charges = this.maxCharges;
                this.nextRestoreAt = 0;
            }
            this.charges = math.max(0, this.charges - 1);
            this.SetStackCount(this.charges);
            const restoreBase = math.max(1.0, Int.abVal(ab, "shard_charge_restore_time", 7.0));
            const effRestore = math.max(0.5, restoreBase * p.GetCooldownReduction());
            if (this.nextRestoreAt <= now) {
                this.nextRestoreAt = now + effRestore;
                this.StartIntervalThink(effRestore);
            }
            ab.EndCooldown();
            if (this.charges > 0) {
                ab.StartCooldown(0.35);
            } else {
                ab.StartCooldown(math.max(0.25, this.nextRestoreAt - now));
            }
            this.syncOrbitFx();
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onOwnerCast, true);
                hub.subscribeTarget(p, "ON_DEATH", this, this.onOwnerDeath);
            }
            this.syncShardState();
        }
        private onOwnerDeath(): void {
            if (!Tw.IS_SRV) return;
            this.destroyOrbitFx();
        }
        private onOwnerCast(): void {
            if (!Tw.IS_SRV) return;
            this.syncShardState();
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (!this.shardActive || p === undefined || p.IsNull() || ab === undefined || ab.IsNull()) {
                this.StartIntervalThink(-1);
                return;
            }
            const now = GameRules.GetGameTime();
            this.charges = math.min(this.maxCharges, this.charges + 1);
            this.SetStackCount(this.charges);
            if (this.charges > 0 && ab.GetCooldownTimeRemaining() > 0.35) {
                ab.EndCooldown();
            }
            if (this.charges < this.maxCharges) {
                const restoreBase = math.max(1.0, Int.abVal(ab, "shard_charge_restore_time", 7.0));
                const effRestore = math.max(0.5, restoreBase * p.GetCooldownReduction());
                this.nextRestoreAt = now + effRestore;
                this.StartIntervalThink(effRestore);
            } else {
                this.nextRestoreAt = 0;
                this.StartIntervalThink(-1);
            }
            this.syncOrbitFx();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            this.destroyOrbitFx();
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) hub.unsubscribeMod(this.GetParent(), this);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_phoenix_sunfire_burn")
    class modifier_ot_oh_phoenix_sunfire_burn extends UnitAmountModifier {
        private burnDps = 0;
        private tickInt = 1.0;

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
            return "phoenix_fire_spirits";
        }
        GetEffectName(): string {
            return Oh.spellParticle("particles/econ/events/fall_2022/radiance/radiance_owner_fire_fall2022.vpcf");
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        private syncVals(): void {
            const ab = this.GetAbility();
            this.burnDps = Oh.special(ab, "burn_dps");
            this.tickInt = math.max(0.25, Int.abVal(ab, "tick_interval", 1.0));
            const asSlow = Int.abVal(ab, "attack_slow", 60);
            this.setAmount(asSlow);
        }
        OnCreated(): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.syncVals();
            this.StartIntervalThink(this.tickInt);
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.syncVals();
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || !p.IsAlive() || c === undefined || c.IsNull()) return;
            if (p.IsInvulnerable() || p.IsMagicImmune() || !Oh.isActiveCombatOrFreePractice(p)) return;
            Oh.dealOverhaulSpellDamage(c, p, ab, this.burnDps * this.tickInt, DamageTypes.MAGICAL);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.phoenixBurnFuncs ??= [ModifierFunction.ATTACKSPEED_BONUS_CONSTANT, ModifierFunction.TOOLTIP]);
        }
        GetModifierAttackSpeedBonus_Constant(): number {
            return -this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    // ------------------------------------------------------------------------
    // 3. PHOENIX — `ot_phoenix_supernova` (`phoenix_solar_rebirth`, Scepter)
    // ------------------------------------------------------------------------

    @registerAbility("ot_phoenix_supernova")
    class ot_phoenix_supernova extends BaseAbility {
        GetAOERadius(): number {
            return Int.abVal(this, "radius", 700);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const coronaDur = Int.abVal(this, "corona_duration", 3.5);
            const hasScepter = Int.hasScepter(caster);

            if (Oh.isSyntheticOrProxyCast(caster)) {
                const thinker = CreateModifierThinker(
                    caster,
                    this,
                    "modifier_ot_oh_phoenix_corona_thinker",
                    { duration: coronaDur, dmg_mult: 1.0 },
                    GetGroundPosition(origin, caster),
                    caster.GetTeamNumber(),
                    false,
                );
                Oh.registerTransientOverhaulEntity(thinker);
                Int.playSfx("Hero_Phoenix.SuperNova.Cast", thinker);
                return;
            }

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            Int.playSfx("Hero_Phoenix.SuperNova.Cast", anchor);
            const tick = math.max(0.2, Int.abVal(this, "tick_interval", 0.5));
            const baseBarrierPct = Oh.special(this, "barrier_pct");
            const scepterBonusPct = hasScepter ? Int.abVal(this, "scepter_barrier_bonus_pct", 50) : 0;
            const effBarrier = anchor.GetMaxHealth() * (baseBarrierPct * 0.01) * (1 + scepterBonusPct * 0.01);

            anchor.AddNewModifier(caster, this, "modifier_ot_oh_phoenix_solar_corona", {
                duration: coronaDur,
                tick,
                radius: Int.abVal(this, "radius", 700),
                tick_damage: Oh.special(this, "burn_dps") * tick,
                shield: effBarrier,
                has_scepter: hasScepter ? 1 : 0,
            });

            // Scepter: drop a twin stationary Solar Sun at cast origin (40% overlap dmg) & shield active summons.
            if (hasScepter && !anchor.IsNull() && anchor.IsAlive()) {
                const twinMult = Int.abVal(this, "scepter_twin_sun_dmg_pct", 40) * 0.01;
                const twinPos = GetGroundPosition(anchor.GetAbsOrigin(), caster);
                const twinThinker = CreateModifierThinker(
                    caster,
                    this,
                    "modifier_ot_oh_phoenix_corona_thinker",
                    { duration: coronaDur, dmg_mult: twinMult },
                    twinPos,
                    caster.GetTeamNumber(),
                    false,
                );
                Oh.registerTransientOverhaulEntity(twinThinker);

                const allyPct = Int.abVal(this, "ally_barrier_pct", 25) * 0.01;
                if (allyPct > 0) {
                    const allies = FindUnitsInRadius(
                        caster.GetTeamNumber(),
                        twinPos,
                        undefined,
                        800,
                        UnitTargetTeam.FRIENDLY,
                        UnitTargetType.HERO + UnitTargetType.BASIC,
                        UnitTargetFlags.NONE,
                        FindOrder.CLOSEST,
                        false,
                    );
                    for (let i = 0; i < allies.length; i++) {
                        const a = allies[i];
                        if (
                            a === undefined ||
                            a === anchor ||
                            a.IsNull() ||
                            !a.IsAlive() ||
                            a.IsBuilding() ||
                            a.IsOther() ||
                            a.GetUnitName() === "npc_ot_omg_vfx_carrier"
                        ) {
                            continue;
                        }
                        Oh.applyAllDamageBarrier(a, caster, this, a.GetMaxHealth() * allyPct, coronaDur);
                    }
                }
            }
        }
    }

    function detonatePhoenixRebirth(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        pos: Vector,
        emitter: CDOTA_BaseNPC,
        fullRebirth: boolean,
        dmgScale: number,
    ): void {
        if (caster.IsNull() || ab === undefined || ab.IsNull()) return;
        const rad = Int.abVal(ab, "radius", 700);
        const baseNova = Oh.special(ab, "nova_damage");
        const shatterMult = Int.abVal(ab, "shatter_dmg_pct", 50) * 0.01;
        const novaDmg = baseNova * (fullRebirth ? 1.0 : shatterMult) * dmgScale;
        const baseStun = Int.abVal(ab, "stun_duration", 2.0);
        const stunDur = fullRebirth ? baseStun : baseStun * 0.5;

        if (fullRebirth) {
            Oh.burstFx({
                path: "particles/econ/items/phoenix/eye_of_the_sun/phoenix_supernova_egg_eye_sun_flare_loadout.vpcf",
                pos,
                owner: caster,
            });
        }
        Oh.burstFx({
            path: "particles/econ/items/phoenix/phoenix_taunt/phoenix_taunt.vpcf",
            pos,
            owner: caster,
        });
        Int.playSfx("Hero_Phoenix.SuperNova.Explode", emitter, 0.1, 3);

        const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, rad, !fullRebirth);
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable()) continue;
            if (!fullRebirth && e.IsMagicImmune()) continue;
            Oh.dealOverhaulSpellDamage(caster, e, ab, novaDmg, DamageTypes.MAGICAL);
            if (!e.IsNull() && e.IsAlive() && stunDur > 0) {
                e.AddNewModifier(caster, ab, "modifier_stunned", {
                    duration: Tw.scaleEnemyDebuffDur(caster, e, stunDur),
                });
            }
        }
    }

    interface CoronaShellParams {
        tick?: number;
        radius?: number;
        tick_damage?: number;
        shield?: number;
        has_scepter?: number;
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_phoenix_solar_corona")
    class modifier_ot_oh_phoenix_solar_corona extends AbilityBarrier {
        private readonly rebirthCredit = new HealCredit(this);
        private tickDamage = 0;
        private radius = 700;
        private hasScepter = false;
        private shattered = false;
        private shatterPending = false;
        private deathDefied = false;
        private resolved = false;
        private refreshEpoch = 0;

        public hasReadyLethalSave(): boolean {
            return this.hasScepter && !this.deathDefied && !this.resolved;
        }
        override IsHidden(): boolean {
            return false;
        }
        IsBuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            return "phoenix_supernova";
        }
        protected override setBarrier(amount: number): void {
            if (amount > 0) {
                super.setBarrier(amount);
                return;
            }
            this.setAmount(0, this.maximumAmount);
            if (this.resolved) return;
            if (this.hasScepter && !this.deathDefied) {
                // Defer shatter 1 frame so a single overkill hit still reaches our Scepter lethal interceptor.
                if (!this.shatterPending) {
                    this.shatterPending = true;
                    const epoch = this.refreshEpoch;
                    Oh.scheduleOverhaulTimer(0.03, () => {
                        if (
                            !this.IsNull() &&
                            this.refreshEpoch === epoch &&
                            this.amount <= 0 &&
                            !this.resolved &&
                            !this.deathDefied
                        ) {
                            this.shattered = true;
                            this.Destroy();
                        }
                        return undefined;
                    });
                }
                return;
            }
            this.shattered = true;
            this.Destroy();
        }
        private tryScepterDeathDefiance(): boolean {
            if (!Tw.IS_SRV || !this.hasScepter || this.deathDefied || this.resolved) return false;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !p.IsAlive() || !Oh.isActiveCombatOrFreePractice(p, false)) {
                return false;
            }
            this.deathDefied = true;
            this.shattered = false;
            this.shatterPending = false;
            p.SetHealth(math.max(1, p.GetHealth()));
            this.resolveRebirth(true);
            if (!this.IsNull()) {
                this.Destroy();
            }
            return true;
        }
        private resolveRebirth(fullRebirth: boolean): void {
            if (this.resolved) return;
            this.resolved = true;
            const p = this.GetParent();
            const c = this.GetCaster() ?? p;
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || !p.IsAlive() || c === undefined || c.IsNull()) return;
            if (!Oh.isActiveCombatOrFreePractice(p, false)) return;
            const pos = p.GetAbsOrigin();
            if (fullRebirth) {
                const restoreFrac = Int.abVal(ab, "rebirth_restore_pct", 50) * 0.01;
                if (restoreFrac > 0) {
                    this.rebirthCredit.heal(p, p.GetMaxHealth() * restoreFrac, ab);
                    if (p.GetMaxMana() > 0) p.GiveMana(p.GetMaxMana() * restoreFrac);
                }
                Int.refreshNonUltAbilities(p, ab);
            }
            detonatePhoenixRebirth(c, ab, pos, p, fullRebirth, 1.0);
        }
        private syncParams(params?: CoronaShellParams): void {
            if (!params) return;
            this.tickDamage = params.tick_damage ?? this.tickDamage;
            this.radius = params.radius ?? this.radius;
            this.hasScepter = (params.has_scepter ?? 0) >= 1;
            if (params.shield !== undefined && params.shield > 0) {
                this.setBarrier(params.shield);
            }
            if (params.tick !== undefined) this.StartIntervalThink(params.tick);
        }
        OnCreated(params: CoronaShellParams): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.shattered = false;
            this.shatterPending = false;
            this.deathDefied = false;
            this.resolved = false;
            this.syncParams(params);
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const eggFx = Oh.createSpellParticle(
                    "particles/units/heroes/hero_phoenix/phoenix_supernova_egg.vpcf",
                    ParticleAttachment.OVERHEAD_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(eggFx, 1, p);
                setPfxControlEntHitloc(eggFx, 3, p);
                this.AddParticle(eggFx, false, false, -1, false, false);

                const auraFx = Oh.createSpellParticle(
                    "particles/econ/items/phoenix/phoenix_solar_forge/phoenix_sunray_solar_forge_ground.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(auraFx, 1, p);
                setPfxControlEntHitloc(auraFx, 3, p);
                ParticleManager.SetParticleControl(auraFx, 4, Vector(1, 0, 0));
                this.AddParticle(auraFx, false, false, -1, false, false);

                if (this.hasScepter) {
                    const hub = Tw.getItemEventHub();
                    if (hub !== undefined) {
                        hub.registerLethalInterceptor(p, this, () => this.tryScepterDeathDefiance());
                    }
                }
            }
        }
        OnRefresh(params?: CoronaShellParams): void {
            if (!Tw.IS_SRV) return;
            if (!this.resolved) {
                this.resolveRebirth(!this.shattered);
            }
            if (this.IsNull()) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !p.IsAlive()) return;
            this.refreshEpoch += 1;
            this.shattered = false;
            this.shatterPending = false;
            this.deathDefied = false;
            this.resolved = false;
            this.syncParams(params);
            if (this.hasScepter) {
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.registerLethalInterceptor(p, this, () => this.tryScepterDeathDefiance());
                }
            }
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const c = this.GetCaster() ?? p;
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || !p.IsAlive() || c === undefined || c.IsNull()) return;
            if (!Oh.isActiveCombatOrFreePractice(p)) return;

            const pos = p.GetAbsOrigin();
            const enemies = Oh.queryOverhaulEnemies(c.GetTeamNumber(), pos, this.radius, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
                Oh.dealOverhaulSpellDamage(c, e, ab, this.tickDamage, DamageTypes.MAGICAL);
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.phoenixShellFuncs ??= [ModifierFunction.INCOMING_DAMAGE_CONSTANT]);
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) {
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) hub.unsubscribeMod(this.GetParent(), this);
                if (!this.resolved) {
                    this.resolveRebirth(!this.shattered);
                }
            }
            super.OnDestroy();
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_phoenix_corona_thinker")
    class modifier_ot_oh_phoenix_corona_thinker extends BaseModifier {
        private tickInt = 0.5;
        private dmgMult = 1.0;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params?: { dmg_mult?: number }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.tickInt = math.max(0.2, Int.abVal(ab, "tick_interval", 0.5));
            this.dmgMult = params?.dmg_mult ?? 1.0;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const sunFx = Oh.createSpellParticle(
                    "particles/econ/items/phoenix/phoenix_solar_forge/phoenix_sunray_solar_forge_tgt.vpcf",
                    ParticleAttachment.WORLDORIGIN,
                    Int.pfxOwner(this.GetCaster()),
                );
                ParticleManager.SetParticleControl(sunFx, 0, pos);
                ParticleManager.SetParticleControl(sunFx, 1, Vector(pos.x, pos.y, pos.z + 96));
                ParticleManager.SetParticleControl(sunFx, 3, pos);
                this.AddParticle(sunFx, false, false, -1, false, false);
            }
            this.StartIntervalThink(this.tickInt);
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || c === undefined || c.IsNull()) return;
            if (!Oh.isActiveCombatOrFreePractice(c, true)) return;
            const rad = Int.abVal(ab, "radius", 700);
            const tickDmg = Oh.special(ab, "burn_dps") * this.tickInt * this.dmgMult;
            const enemies = Oh.queryOverhaulEnemies(c.GetTeamNumber(), p.GetAbsOrigin(), rad, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
                Oh.dealOverhaulSpellDamage(c, e, ab, tickDmg, DamageTypes.MAGICAL);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p !== undefined && !p.IsNull() && c !== undefined && !c.IsNull() && Oh.isActiveCombatOrFreePractice(c, true)) {
                detonatePhoenixRebirth(c, this.GetAbility(), p.GetAbsOrigin(), p, true, this.dmgMult);
            }
            Int.safeRemove(p);
        }
    }
}

// ============================================================================
// GROUP 2: Templar Assassin, Clockwerk, Storm Spirit (Ball Lightning)
// ============================================================================

function registerBatchE2Group2(): void {
    // ------------------------------------------------------------------------
    // 4. TEMPLAR ASSASSIN — `ot_templar_assassin_psionic_trap` (`ta_psionic_resonance`, Scepter)
    // ------------------------------------------------------------------------

    @registerAbility("ot_templar_assassin_psionic_trap")
    class ot_templar_assassin_psionic_trap extends BaseAbility {
        GetAOERadius(): number {
            return Int.abVal(this, "radius", 480);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const pos = Int.resolvePointTarget(origin, target, this.GetCursorPosition(), caster);

            const rad = Int.abVal(this, "radius", 480);
            const pulseDmg = Oh.special(this, "pulse_damage");
            const delay = math.max(0.2, Int.abVal(this, "detonate_delay", 1.1));
            const slowDur = Int.abVal(this, "slow_duration", 4.0);

            Int.playSfx("Hero_TemplarAssassin.Trap.Cast", caster, 0.08, 4);
            Oh.burstFx({
                path: "particles/econ/items/lanaya/lanaya_epit_trap/templar_assassin_epit_trap_start_ring.vpcf",
                pos,
                owner: caster,
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, rad, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
                Oh.dealOverhaulSpellDamage(caster, e, this, pulseDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    e.AddNewModifier(caster, this, "modifier_ot_oh_ta_prism_slow", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, slowDur),
                    });
                }
            }

            const thinker = CreateModifierThinker(
                caster,
                this,
                "modifier_ot_oh_ta_prism_thinker",
                { duration: delay },
                pos,
                caster.GetTeamNumber(),
                false,
            );
            Oh.registerTransientOverhaulEntity(thinker);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_ta_prism_slow")
    class modifier_ot_oh_ta_prism_slow extends UnitAmountModifier {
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
            return "templar_assassin_psionic_trap";
        }
        GetEffectName(): string {
            return Oh.spellParticle(
                "particles/econ/items/lanaya/lanaya_epit_trap/templar_assassin_epit_trap_core_glow.vpcf",
            );
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        private syncVals(): void {
            this.setAmount(Int.abVal(this.GetAbility(), "slow_pct", 35));
        }
        OnCreated(): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.syncVals();
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.syncVals();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.taSlowFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_ta_prism_thinker")
    class modifier_ot_oh_ta_prism_thinker extends BaseModifier {
        private trap?: CBaseAnimatingActivity;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                this.trap = Oh.spawnVisualProp(
                    "npc_dota_templar_assassin_psionic_trap",
                    "models/heroes/lanaya/lanaya_trap_crystal_invis.vmdl",
                    pos,
                );
                const pfx = Oh.createSpellParticle(
                    "particles/econ/items/lanaya/lanaya_epit_trap/templar_assassin_epit_trap.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    this.trap ?? p,
                );
                Int.bindPropPoint(pfx, 1, this.trap, Vector(pos.x, pos.y, pos.z + 75));
                this.AddParticle(pfx, false, false, -1, false, false);
                const hostile = p.GetTeamNumber() === DotaTeam.BADGUYS;
                const charge = createCrystalWarning(
                    pos,
                    Int.abVal(this.GetAbility(), "radius", 480),
                    this.GetDuration(),
                    hostile ? Vector(255, 143, 63) : Vector(139, 192, 255),
                );
                this.AddParticle(charge, true, false, -1, false, false);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Int.safeRemove(this.trap);
            const p = this.GetParent();
            const c = this.GetCaster();
            const ab = this.GetAbility();
            if (
                p !== undefined &&
                !p.IsNull() &&
                c !== undefined &&
                !c.IsNull() &&
                ab !== undefined &&
                !ab.IsNull() &&
                Oh.isActiveCombatOrFreePractice(c, true)
            ) {
                const pos = p.GetAbsOrigin();
                const rad = Int.abVal(ab, "radius", 480);
                const hasScepter = Int.hasScepter(c);
                const scepMult = hasScepter ? 1 + Int.abVal(ab, "scepter_bonus_dmg_pct", 25) * 0.01 : 1.0;
                const burstDmg = Oh.special(ab, "burst_damage") * scepMult;
                const scepSilDur = hasScepter ? Int.abVal(ab, "scepter_silence_duration", 2.5) : 0;
                const slowDur = Int.abVal(ab, "slow_duration", 4.0);

                Oh.burstFx({
                    path: "particles/econ/items/lanaya/lanaya_epit_trap/templar_assassin_epit_trap_explode.vpcf",
                    pos,
                    owner: c,
                    cp1Pos: Vector(pos.x, pos.y, pos.z + 75),
                });
                if (hasScepter) {
                    Oh.burstFx({
                        path: "particles/econ/items/lanaya/ta_ti9_immortal_shoulders/ta_ti9_refraction_break.vpcf",
                        pos,
                        owner: c,
                        cp1Pos: pos,
                        extraPosCps: [5],
                    });
                }
                Int.playSfx("Hero_TemplarAssassin.Trap.Explode", p, 0.08, 4);

                const enemies = Oh.queryOverhaulEnemies(c.GetTeamNumber(), pos, rad, true);
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
                    Oh.dealOverhaulSpellDamage(c, e, ab, burstDmg, DamageTypes.MAGICAL);
                    if (!e.IsNull() && e.IsAlive()) {
                        e.AddNewModifier(c, ab, "modifier_ot_oh_ta_prism_slow", {
                            duration: Tw.scaleEnemyDebuffDur(c, e, slowDur),
                        });
                        if (scepSilDur > 0) {
                            e.AddNewModifier(c, ab, "modifier_silence", {
                                duration: Tw.scaleEnemyDebuffDur(c, e, scepSilDur),
                            });
                        }
                    }
                }
            }
            Int.safeRemove(p);
        }
    }

    // ------------------------------------------------------------------------
    // 5. CLOCKWERK — `ot_rattletrap_power_cogs` (`clockwerk_pinball_cogs`)
    // ------------------------------------------------------------------------

    @registerAbility("ot_rattletrap_power_cogs")
    class ot_rattletrap_power_cogs extends BaseAbility {
        GetAOERadius(): number {
            return Int.abVal(this, "radius", 300);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const emitPos = Oh.isSyntheticOrProxyCast(caster) ? origin : anchor.GetAbsOrigin();

            const rad = Int.abVal(this, "radius", 300);
            const cogCount = math.max(1, math.floor(Int.abVal(this, "cog_count", 6)));
            const dur = Int.abVal(this, "duration", 5.0);
            const shockDmg = Oh.special(this, "shock_damage");
            const pinballDmg = Oh.special(this, "pinball_damage");
            const pinballDist = Int.abVal(this, "pinball_distance", 700);
            const pinballWidth = Int.abVal(this, "pinball_width", 150);
            const barrierAmt = Oh.special(this, "barrier_amount");
            const pushDur = Int.abVal(this, "push_duration", 0.35);
            const fxOwn = Int.pfxOwner(caster);

            Oh.applyAllDamageBarrier(anchor, caster, this, barrierAmt, dur);
            if (!anchor.IsNull() && anchor.IsAlive()) {
                anchor.AddNewModifier(caster, this, "modifier_ot_oh_clock_electric_shield", { duration: dur });
            }
            Int.playSfx("Hero_Rattletrap.Power_Cogs", caster);

            Oh.burstFx({
                path: "particles/units/heroes/hero_rattletrap/rattletrap_cog_deploy.vpcf",
                pos: emitPos,
                owner: caster,
                extraPosCps: [1],
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), emitPos, rad, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
                if (Tw.allowImpactFx(i)) {
                    const zapFx = Oh.createSpellParticle(
                        "particles/econ/items/clockwerk/clockwerk_2024_cc2_farm_mechanic/clockwerk_2024_cc2_farm_mechanic_armor_armor_tesla_connect.vpcf",
                        ParticleAttachment.CUSTOMORIGIN,
                        fxOwn,
                    );
                    ParticleManager.SetParticleControl(zapFx, 0, Vector(emitPos.x, emitPos.y, emitPos.z + 64));
                    setPfxControlEntHitloc(zapFx, 3, e);
                    setPfxControlEntHitloc(zapFx, 6, e);
                    Tw.destroyTimedParticle(zapFx, 0.55);
                }
                Oh.dealOverhaulSpellDamage(caster, e, this, shockDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    Int.applyPushOutward(caster, this, e, emitPos.x, emitPos.y, emitPos.z, 120, pushDur, 24);
                }
            }

            // Single shared hitSet across all 6 radial pinball projectiles prevents point-blank 6x shotgunning.
            const hitSet: Record<number, true | undefined> = {};
            const fwd = caster.GetForwardVector();
            const baseAng = math.atan2(fwd.y, fwd.x);
            const speed = 1050;
            for (let i = 0; i < cogCount; i++) {
                const ang = baseAng + (2.0 * math.pi * i) / cogCount;
                const ux = math.cos(ang);
                const uy = math.sin(ang);
                Oh.launchOverhaulLinearProj({
                    caster,
                    ability: this,
                    effectName: "particles/econ/items/clockwerk/clockwerk_ti10_immortal_weapon/clockwerk_ti10_immortal_hookshot_trail.vpcf",
                    origin: emitPos,
                    dirX: ux,
                    dirY: uy,
                    distance: pinballDist,
                    speed,
                    startWidth: pinballWidth * 0.5,
                    endWidth: pinballWidth * 0.5,
                    dmg: pinballDmg,
                    dmgType: DamageTypes.MAGICAL,
                    auxA: pushDur,
                    onHit: (hitTarget, loc, slot) => {
                        if (hitTarget === undefined || hitTarget.IsNull() || !hitTarget.IsAlive()) return false;
                        const eIdx = Oh.entIdxOf(hitTarget);
                        if (eIdx < 0 || hitSet[eIdx] === true) return false;
                        hitSet[eIdx] = true;
                        const c = slot.caster;
                        if (c === undefined || c.IsNull()) return false;
                        Oh.burstFx({
                            path: "particles/econ/items/clockwerk/clockwerk_2022_cc/clockwerk_2022_cc_cog_chomp.vpcf",
                            pos: loc,
                            owner: c,
                        });
                        Int.playSfx("Hero_Rattletrap.Power_Cogs_Impact", hitTarget, 0.12, 3);
                        Oh.dealOverhaulSpellDamage(c, hitTarget, slot.ability, slot.dmg, DamageTypes.MAGICAL);
                        if (!hitTarget.IsNull() && hitTarget.IsAlive()) {
                            Int.applyPushOutward(c, slot.ability, hitTarget, emitPos.x, emitPos.y, emitPos.z, 110, slot.auxA, 20);
                        }
                        return false;
                    },
                });
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_clock_electric_shield")
    class modifier_ot_oh_clock_electric_shield extends BaseModifier {
        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/clockwerk/clockwerk_2024_cc2_farm_mechanic/clockwerk_2024_cc2_farm_mechanic_armor_armor_electrical.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(fx, 1, p);
                this.AddParticle(fx, false, false, -1, false, false);
            }
        }
    }

    // ------------------------------------------------------------------------
    // 6. STORM SPIRIT — `ot_storm_spirit_ball_lightning` (`storm_lightning_surge`)
    // ------------------------------------------------------------------------

    @registerAbility("ot_storm_spirit_ball_lightning")
    class ot_storm_spirit_ball_lightning extends BaseAbility {
        GetAOERadius(): number {
            return Int.abVal(this, "radius", 300);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            let dest = Int.resolvePointTarget(origin, target, this.GetCursorPosition(), caster);

            const rad = Int.abVal(this, "radius", 300);
            const baseDmg = Oh.special(this, "base_damage");
            const distScale = Oh.special(this, "distance_scale");
            const speed = math.max(600, Int.abVal(this, "speed", 1800));
            const barrierAmt = Oh.special(this, "barrier_amount");
            const buffDur = Int.abVal(this, "buff_duration", 4.0);
            const stride = math.max(120, Int.abVal(this, "remnant_stride", 300));

            const maxDist = math.max(400, this.GetCastRange(origin, undefined) + caster.GetCastRangeBonus());
            const dir = Int.dir2D(origin, dest, caster);
            let dist = dir.dist;
            if (dist > maxDist) {
                dist = maxDist;
                dest = GetGroundPosition(
                    Vector(origin.x + dir.ux * maxDist, origin.y + dir.uy * maxDist, origin.z),
                    caster,
                );
            }
            const travelDur = math.max(0.08, dist / speed);

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            Oh.applyAllDamageBarrier(anchor, caster, this, barrierAmt, buffDur);
            Int.playSfx("Hero_StormSpirit.BallLightning", caster);

            if (!Int.canTranslateCaster(caster)) {
                // 0 Hz proxy cast: native linear projectile for path hits + precomputed remnant/arrival timers.
                const hitMap: Record<number, true | undefined> = {};
                Oh.launchOverhaulLinearProj({
                    caster,
                    ability: this,
                    effectName: "",
                    origin,
                    dirX: dir.ux,
                    dirY: dir.uy,
                    distance: math.max(100, dist),
                    speed,
                    startWidth: math.max(160, rad * 0.7),
                    endWidth: rad,
                    dmg: baseDmg,
                    dmgType: DamageTypes.MAGICAL,
                    onHit: (hitTgt, loc, slot) => {
                        if (hitTgt === undefined || hitTgt.IsNull() || !hitTgt.IsAlive()) return false;
                        const eIdx = Oh.entIdxOf(hitTgt);
                        if (eIdx < 0 || hitMap[eIdx] === true) return false;
                        hitMap[eIdx] = true;
                        const c = slot.caster;
                        if (c === undefined || c.IsNull()) return false;
                        const d = math.sqrt((loc.x - origin.x) * (loc.x - origin.x) + (loc.y - origin.y) * (loc.y - origin.y));
                        Oh.dealOverhaulSpellDamage(c, hitTgt, slot.ability, baseDmg + d * distScale, DamageTypes.MAGICAL);
                        return false;
                    },
                });
                const remSteps = math.min(6, math.floor(dist / stride));
                for (let k = 1; k <= remSteps; k++) {
                    const stepDist = k * stride;
                    const remPos = GetGroundPosition(
                        Vector(origin.x + dir.ux * stepDist, origin.y + dir.uy * stepDist, origin.z),
                        caster,
                    );
                    Oh.scheduleOverhaulTimer(stepDist / speed, () => {
                        if (!caster.IsNull() && !this.IsNull()) dropStormRemnant(caster, this, remPos);
                        return undefined;
                    });
                }
                const finalDest = dest;
                const finalDmg = baseDmg + dist * distScale;
                Oh.scheduleOverhaulTimer(travelDur, () => {
                    if (caster.IsNull() || this.IsNull() || !Oh.isActiveCombatOrFreePractice(caster, true)) {
                        return undefined;
                    }
                    Oh.burstFx({
                        path: "particles/econ/items/storm_spirit/storm_spirit_orchid_hat/stormspirit_orchid_ball_end.vpcf",
                        pos: finalDest,
                        owner: caster,
                        extraPosCps: [1],
                    });
                    Int.playSfx("Hero_StormSpirit.Overload", caster, 0.1, 3);
                    const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), finalDest, rad, true);
                    for (let i = 0; i < enemies.length; i++) {
                        const e = enemies[i];
                        if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) {
                            continue;
                        }
                        const eIdx = Oh.entIdxOf(e);
                        if (eIdx >= 0 && hitMap[eIdx] !== true) {
                            hitMap[eIdx] = true;
                            Oh.dealOverhaulSpellDamage(caster, e, this, finalDmg, DamageTypes.MAGICAL);
                        }
                    }
                    return undefined;
                });
                return;
            }

            const dashMod = caster.AddNewModifier(caster, this, "modifier_ot_oh_storm_surge_dash", {
                duration: travelDur + 0.2,
                tx: dest.x,
                ty: dest.y,
                spd: speed,
                base_dmg: baseDmg,
                dist_scale: distScale,
                rad,
            }) as modifier_ot_oh_storm_surge_dash | undefined;
            if (dashMod !== undefined && !dashMod.IsNull()) {
                dashMod.setDamageSnapshot(baseDmg, distScale);
            }
        }
    }

    function dropStormRemnant(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility | undefined, pos: Vector): void {
        if (!Tw.IS_SRV || caster.IsNull() || !Oh.isActiveCombatOrFreePractice(caster, true)) return;
        const remAb = Oh.findAbilityOrOverhaul(caster, "storm_spirit_static_remnant");
        const hasRemAb = remAb !== undefined && !remAb.IsNull() && remAb.GetLevel() > 0;
        const abLv = ab !== undefined && !ab.IsNull() ? math.max(1, ab.GetLevel()) : 1;
        let remDmg = hasRemAb ? Oh.special(remAb, "static_remnant_damage") : 0;
        if (remDmg <= 0) remDmg = Oh.hook.remnantBase + abLv * Oh.hook.remnantPerRank;
        const creditAb = hasRemAb ? remAb : ab;
        const remRad = 300;
        const gPos = GetGroundPosition(pos, caster);

        const statFx = Oh.createSpellParticle(
            "particles/econ/items/storm_spirit/storm_spirit_orchid_hat/stormspirit_orchid_hat_arc.vpcf",
            ParticleAttachment.WORLDORIGIN,
            Int.pfxOwner(caster),
        );
        ParticleManager.SetParticleControl(statFx, 0, gPos);
        ParticleManager.SetParticleControl(statFx, 1, gPos);
        Tw.destroyTimedParticle(statFx, 0.3);

        Oh.scheduleOverhaulTimer(0.28, () => {
            if (caster.IsNull() || !Oh.isActiveCombatOrFreePractice(caster, true)) return undefined;
            Oh.burstFx({
                path: "particles/econ/items/storm_spirit/storm_spirit_orchid_hat_retro/stormspirit_orchid_retro_ball_end.vpcf",
                pos: gPos,
                owner: caster,
                extraPosCps: [1],
            });
            Int.playSfx("Hero_StormSpirit.StaticRemnantExplode", caster, 0.1, 3);
            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), gPos, remRad, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
                Oh.dealOverhaulSpellDamage(caster, e, creditAb, remDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    Oh.applyGenericMsSlow(e, caster, creditAb, 30, 2.0);
                }
            }
            return undefined;
        });
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_storm_surge_dash")
    class modifier_ot_oh_storm_surge_dash extends BaseModifierMotionHorizontal {
        private ox = 0;
        private oy = 0;
        private oz = 128;
        private tx = 0;
        private ty = 0;
        private speed = 1800;
        private baseDmg = 0;
        private distScale = 0;
        private rad = 300;
        private remnantStride = 300;
        private remnantAccum = 0;
        private queryAccum = 0;
        private motionApplied = false;
        private hitMap: Record<number, true | undefined> = {};
        private landed = false;
        private cancelKey = "";

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetEffectName(): string {
            return Oh.spellParticle(
                "particles/econ/items/storm_spirit/storm_spirit_orchid_hat/stormspirit_orchid_ball_sphere.vpcf",
            );
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (S.stormDashStates ??= {
                [ModifierState.INVULNERABLE]: true,
                [ModifierState.NO_UNIT_COLLISION]: true,
            });
        }
        private computeActualDmg(pos: Vector): number {
            const adx = pos.x - this.ox;
            const ady = pos.y - this.oy;
            return this.baseDmg + math.sqrt(adx * adx + ady * ady) * this.distScale;
        }
        private hitEnemiesAt(me: CDOTA_BaseNPC, pos: Vector, searchRad: number): void {
            const ab = this.GetAbility();
            const dmg = this.computeActualDmg(pos);
            const enemies = Oh.queryOverhaulEnemies(me.GetTeamNumber(), pos, searchRad, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
                const idx = Oh.entIdxOf(e);
                if (idx >= 0 && this.hitMap[idx] !== true) {
                    this.hitMap[idx] = true;
                    Oh.dealOverhaulSpellDamage(me, e, ab, dmg, DamageTypes.MAGICAL);
                }
            }
        }
        OnCreated(params: {
            tx?: number;
            ty?: number;
            spd?: number;
            base_dmg?: number;
            dist_scale?: number;
            rad?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) {
                this.Destroy();
                return;
            }
            const org = p.GetAbsOrigin();
            this.ox = org.x;
            this.oy = org.y;
            this.oz = org.z;
            this.tx = params.tx ?? org.x;
            this.ty = params.ty ?? org.y;
            this.speed = math.max(600, params.spd ?? 1800);
            this.baseDmg = params.base_dmg ?? Oh.getOverhaulVal(this.GetAbility(), "storm_lightning_surge", "base_damage");
            this.distScale = params.dist_scale ?? Oh.getOverhaulVal(this.GetAbility(), "storm_lightning_surge", "distance_scale");
            this.rad = math.max(150, params.rad ?? 300);
            this.remnantStride = math.max(120, Int.abVal(this.GetAbility(), "remnant_stride", 300));
            this.remnantAccum = 0;
            this.queryAccum = 150;
            this.hitMap = {};
            this.landed = false;

            if (!this.ApplyHorizontalMotionController()) {
                this.Destroy();
                return;
            }
            this.motionApplied = true;

            const trailFx = Oh.createSpellParticle(
                "particles/econ/items/storm_spirit/storm_spirit_orchid_hat/stormspirit_orchid_ball_trail_ground.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                p,
            );
            setPfxControlEntHitloc(trailFx, 1, p, org);
            this.AddParticle(trailFx, false, false, -1, false, false);

            this.cancelKey = `storm_surge_${Oh.entIdxOf(p)}`;
            Oh.registerMotionCancelHook(this.cancelKey, () => {
                if (!this.IsNull()) this.Destroy();
            });
        }
        OnRefresh(params: {
            tx?: number;
            ty?: number;
            spd?: number;
            base_dmg?: number;
            dist_scale?: number;
            rad?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            const org = p.GetAbsOrigin();
            this.ox = org.x;
            this.oy = org.y;
            this.oz = org.z;
            if (params.tx !== undefined) this.tx = params.tx;
            if (params.ty !== undefined) this.ty = params.ty;
            if (params.spd !== undefined) this.speed = math.max(600, params.spd);
            if (params.base_dmg !== undefined) this.baseDmg = params.base_dmg;
            if (params.dist_scale !== undefined) this.distScale = params.dist_scale;
            if (params.rad !== undefined) this.rad = math.max(150, params.rad);
            this.remnantStride = math.max(120, Int.abVal(this.GetAbility(), "remnant_stride", 300));
            this.remnantAccum = 0;
            this.queryAccum = 150;
            this.hitMap = {};
            this.landed = false;
            if (!this.motionApplied) {
                if (!this.ApplyHorizontalMotionController()) {
                    this.Destroy();
                    return;
                }
                this.motionApplied = true;
            }
        }
        public setDamageSnapshot(baseDmg: number, distScale: number): void {
            this.baseDmg = baseDmg;
            this.distScale = distScale;
        }
        UpdateHorizontalMotion(me: CDOTA_BaseNPC, dt: number): void {
            if (!Tw.IS_SRV || me.IsNull() || !me.IsAlive() || me.IsStunned() || !Oh.isActiveCombatOrFreePractice(me)) {
                this.Destroy();
                return;
            }
            const cur = me.GetAbsOrigin();
            const dx = this.tx - cur.x;
            const dy = this.ty - cur.y;
            const dist = math.sqrt(dx * dx + dy * dy);
            const step = this.speed * dt;
            const arrived = dist <= step + 28;
            const nx = arrived ? this.tx : cur.x + (dx / dist) * step;
            const ny = arrived ? this.ty : cur.y + (dy / dist) * step;
            const nextPos = GetGroundPosition(Vector(nx, ny, cur.z), me);
            const moved = math.sqrt((nextPos.x - cur.x) * (nextPos.x - cur.x) + (nextPos.y - cur.y) * (nextPos.y - cur.y));
            if (dist > 1) {
                me.SetForwardVector(Vector(dx / dist, dy / dist, 0));
            }
            me.SetAbsOrigin(nextPos);

            this.queryAccum += moved;
            if (this.queryAccum >= 150) {
                this.queryAccum -= 150;
                this.hitEnemiesAt(me, nextPos, math.max(160, this.rad * 0.7));
            }

            this.remnantAccum += moved;
            let drops = 0;
            while (this.remnantAccum >= this.remnantStride && drops < 6) {
                this.remnantAccum -= this.remnantStride;
                drops += 1;
                dropStormRemnant(me, this.GetAbility(), nextPos);
            }

            if (arrived) {
                this.landed = true;
                this.hitEnemiesAt(me, nextPos, this.rad);
                Oh.burstFx({
                    path: "particles/econ/items/storm_spirit/storm_spirit_orchid_hat/stormspirit_orchid_ball_end.vpcf",
                    pos: nextPos,
                    owner: me,
                    extraPosCps: [1],
                });
                Int.playSfx("Hero_StormSpirit.Overload", me, 0.1, 3);
                this.Destroy();
            }
        }
        OnHorizontalMotionInterrupted(): void {
            this.Destroy();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            if (this.cancelKey !== "") Oh.registerMotionCancelHook(this.cancelKey, undefined);
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                if (this.motionApplied) {
                    this.motionApplied = false;
                    p.RemoveHorizontalMotionController(this);
                }
                const cur = p.GetAbsOrigin();
                Int.safeMoveUnit(p, cur, Vector(this.ox, this.oy, this.oz));
                if (!this.landed && p.IsAlive() && Oh.isActiveCombatOrFreePractice(p)) {
                    this.hitEnemiesAt(p, p.GetAbsOrigin(), this.rad);
                }
            }
        }
    }
}

// ============================================================================
// GROUP 3: Broodmother Full Kit (Spin Web, Spawn Spiderlings, Insatiable Hunger)
// ============================================================================

function registerBatchE2Group3(): void {
    // ------------------------------------------------------------------------
    // 7. BROODMOTHER — `ot_broodmother_spin_web` (`brood_silken_snare`, Scepter)
    // ------------------------------------------------------------------------

    @registerAbility("ot_broodmother_spin_web")
    class ot_broodmother_spin_web extends BaseAbility {
        GetAOERadius(): number {
            return Int.abVal(this, "radius", 500);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const pos = Int.resolvePointTarget(origin, target, this.GetCursorPosition(), caster);

            const effRad = Int.abVal(this, "radius", 500);
            const dur = Int.abVal(this, "duration", 8.0);
            const maxWebs = math.max(1, math.floor(Int.abVal(this, "max_webs", 2)));
            const dmg = Oh.special(this, "damage");
            const bindDur = Int.abVal(this, "bind_duration", 0.9);
            const hasScepter = Int.hasScepter(caster);

            Int.playSfx("Hero_Broodmother.SpinWebCast", caster);
            Oh.burstFx({
                path: "particles/econ/items/broodmother/broodmother_2022_immortal/broodmother_2022_immortal_web_spin_cast_setup.vpcf",
                pos,
                owner: caster,
                extraPosCps: [3],
            });
            Oh.burstFx({
                path: "particles/econ/items/broodmother/broodmother_2022_immortal/broodmother_2022_immortal_web_spin_cast_child.vpcf",
                pos: caster.GetAbsOrigin(),
                cp1Pos: pos,
                owner: caster,
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, effRad, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
                Oh.dealOverhaulSpellDamage(caster, e, this, dmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive() && bindDur > 0) {
                    e.AddNewModifier(caster, this, "modifier_rooted", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, bindDur),
                    });
                }
            }

            // FIFO cap of max_webs active webs per caster.
            const cIdx = Oh.entIdxOf(caster);
            if (cIdx >= 0) {
                const list = (S.broodWebsByCaster[cIdx] ??= []);
                let keep = 0;
                for (let i = 0; i < list.length; i++) {
                    const w = list[i];
                    if (w !== undefined && !w.IsNull() && w.HasModifier("modifier_ot_oh_brood_web_zone")) {
                        list[keep++] = w;
                    }
                }
                list.length = keep;
                while (list.length >= maxWebs) {
                    const oldest = list.shift();
                    if (oldest !== undefined && !oldest.IsNull()) {
                        oldest.RemoveModifierByName("modifier_ot_oh_brood_web_ally_aura");
                        oldest.RemoveModifierByName("modifier_ot_oh_brood_web_zone");
                    }
                }
            }

            const thinker = CreateModifierThinker(
                caster,
                this,
                "modifier_ot_oh_brood_web_zone",
                { duration: dur, radius: effRad, has_scepter: hasScepter ? 1 : 0 },
                pos,
                caster.GetTeamNumber(),
                false,
            );
            thinker.AddNewModifier(caster, this, "modifier_ot_oh_brood_web_ally_aura", {
                duration: dur,
                radius: effRad,
            });
            Oh.registerTransientOverhaulEntity(thinker);
            if (cIdx >= 0) {
                const list = (S.broodWebsByCaster[cIdx] ??= []);
                list.push(thinker);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_brood_web_zone")
    class modifier_ot_oh_brood_web_zone extends BaseModifier {
        private rad = 500;
        private hasScepter = false;
        private snaredSet: Record<number, true | undefined> = {};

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
            return "modifier_ot_oh_brood_snare_debuff";
        }
        GetAuraRadius(): number {
            return this.rad;
        }
        GetAuraDuration(): number {
            return 0.25;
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
        public tryTriggerScepterTripwire(enemy: CDOTA_BaseNPC): void {
            if (!Tw.IS_SRV || !this.hasScepter || enemy.IsNull() || !enemy.IsAlive()) return;
            if (enemy.IsInvulnerable() || enemy.IsMagicImmune()) return;
            const eIdx = Oh.entIdxOf(enemy);
            if (eIdx < 0 || this.snaredSet[eIdx] === true) return;
            const c = this.GetCaster();
            const ab = this.GetAbility();
            if (c === undefined || c.IsNull() || !Oh.isActiveCombatOrFreePractice(c, true)) return;
            this.snaredSet[eIdx] = true;
            const rootDur = Int.abVal(ab, "scepter_root_duration", 1.75);
            const snareDmg = Oh.special(ab, "scepter_snare_damage");
            Int.playSfx("Hero_Broodmother.Silken_Bola.Target", enemy, 0.12, 3);
            Oh.dealOverhaulSpellDamage(c, enemy, ab, snareDmg, DamageTypes.MAGICAL);
            if (!enemy.IsNull() && enemy.IsAlive() && rootDur > 0) {
                const effDur = Tw.scaleEnemyDebuffDur(c, enemy, rootDur);
                enemy.AddNewModifier(c, ab, "modifier_rooted", { duration: effDur });
                enemy.AddNewModifier(c, ab, "modifier_truesight", { duration: effDur });
            }
        }
        OnCreated(params?: { radius?: number; has_scepter?: number }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.rad = math.max(180, params?.radius ?? Int.abVal(ab, "radius", 500));
            this.hasScepter = (params?.has_scepter ?? 0) >= 1;
            this.snaredSet = {};
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const owner = Int.pfxOwner(c);
                const webPfx = Oh.createSpellParticle(
                    "particles/econ/items/broodmother/bm_lycosidaes/bm_lycosidaes_web_cast_c_child.vpcf",
                    ParticleAttachment.WORLDORIGIN,
                    owner,
                );
                ParticleManager.SetParticleControl(webPfx, 0, pos);
                ParticleManager.SetParticleControl(webPfx, 1, pos);
                ParticleManager.SetParticleControl(webPfx, 2, Vector(1, 0, 0));
                ParticleManager.SetParticleControl(webPfx, 3, pos);
                this.AddParticle(webPfx, false, false, -1, false, false);

                if (this.hasScepter) {
                    const spanHalf = this.rad * 0.85;
                    for (let k = 0; k < 3; k++) {
                        const ang = (k * math.pi) / 3.0;
                        const dx = math.cos(ang) * spanHalf;
                        const dy = math.sin(ang) * spanHalf;
                        const p0 = GetGroundPosition(Vector(pos.x - dx, pos.y - dy, pos.z), p);
                        const p1 = GetGroundPosition(Vector(pos.x + dx, pos.y + dy, pos.z), p);
                        const snarePfx = Oh.createSpellParticle(
                            "particles/units/heroes/hero_broodmother/broodmother_scepter_sticky_snare.vpcf",
                            ParticleAttachment.WORLDORIGIN,
                            owner,
                        );
                        ParticleManager.SetParticleControl(snarePfx, 0, p0);
                        ParticleManager.SetParticleControl(snarePfx, 1, p1);
                        this.AddParticle(snarePfx, false, false, -1, false, false);
                    }
                }
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Int.safeRemove(this.GetParent());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_brood_web_ally_aura")
    class modifier_ot_oh_brood_web_ally_aura extends BaseModifier {
        private rad = 500;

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
            return "modifier_ot_oh_brood_web_predator";
        }
        GetAuraRadius(): number {
            return this.rad;
        }
        GetAuraDuration(): number {
            return 0.25;
        }
        GetAuraSearchTeam(): UnitTargetTeam {
            return UnitTargetTeam.FRIENDLY;
        }
        GetAuraSearchType(): UnitTargetType {
            return UnitTargetType.HERO + UnitTargetType.BASIC;
        }
        GetAuraSearchFlags(): UnitTargetFlags {
            return UnitTargetFlags.NONE;
        }
        GetAuraEntityReject(ent: CDOTA_BaseNPC): boolean {
            if (ent === undefined || ent.IsNull() || ent.IsBuilding() || ent.IsOther()) return true;
            if (ent.GetUnitName() === "npc_ot_omg_vfx_carrier") return true;
            const c = this.GetCaster();
            if (c === undefined || c.IsNull()) return true;
            const owner = Oh.resolveTangibleAllyAnchor(c);
            if (owner.IsNull()) return true;
            const oPid = owner.GetPlayerOwnerID();
            return ent !== owner && ent.GetOwnerEntity() !== owner && !(oPid >= 0 && ent.GetPlayerOwnerID() === oPid);
        }
        OnCreated(params?: { radius?: number }): void {
            if (!Tw.IS_SRV) return;
            this.rad = math.max(180, params?.radius ?? Int.abVal(this.GetAbility(), "radius", 500));
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_brood_web_predator")
    class modifier_ot_oh_brood_web_predator extends UnitAmountModifier {
        private slowResist = 25;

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
            return "broodmother_spin_web";
        }
        private syncVals(): void {
            const sr = Int.abVal(this.GetAbility(), "slow_resist_pct", 25);
            this.slowResist = sr;
            this.setAmount(sr);
        }
        OnCreated(): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.syncVals();
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.syncVals();
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (S.broodPredatorStates ??= {
                [ModifierState.NO_UNIT_COLLISION]: true,
                [ModifierState.FLYING_FOR_PATHING_PURPOSES_ONLY]: true,
            });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.broodPredatorFuncs ??= [
                ModifierFunction.SLOW_RESISTANCE_STACKING,
                ModifierFunction.TURN_RATE_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierSlowResistance_Stacking(): number {
            return Tw.IS_SRV ? this.slowResist : Int.abVal(this.GetAbility(), "slow_resist_pct", this.amount);
        }
        GetModifierTurnRate_Percentage(): number {
            return 40;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_brood_snare_debuff")
    class modifier_ot_oh_brood_snare_debuff extends UnitAmountModifier {
        private attackAmp = 12;
        private summonAmp = 25;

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
            return "broodmother_spin_web";
        }
        private syncVals(): void {
            const ab = this.GetAbility();
            this.attackAmp = Int.abVal(ab, "attack_amp_pct", 12);
            this.summonAmp = Int.abVal(ab, "summon_amp_pct", 25);
            this.setAmount(Int.abVal(ab, "slow_pct", 20));
        }
        OnCreated(): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.syncVals();
            const owner = this.GetAuraOwner();
            const parent = this.GetParent();
            if (owner !== undefined && !owner.IsNull() && parent !== undefined && !parent.IsNull()) {
                const webZone = owner.FindModifierByName("modifier_ot_oh_brood_web_zone") as
                    | modifier_ot_oh_brood_web_zone
                    | undefined;
                if (webZone !== undefined && !webZone.IsNull()) {
                    webZone.tryTriggerScepterTripwire(parent);
                }
            }
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.syncVals();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.broodTangleFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.INCOMING_DAMAGE_PERCENTAGE,
                ModifierFunction.TOOLTIP,
                ModifierFunction.TOOLTIP2,
            ]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.amount;
        }
        GetModifierIncomingDamage_Percentage(event: ModifierAttackEvent): number {
            if (!Tw.IS_SRV || event === undefined) return 0;
            const atk = event.attacker;
            if (atk === undefined || atk.IsNull()) return 0;
            let amp = event.damage_category === DamageCategory.ATTACK ? this.attackAmp : 0;
            if (!atk.IsRealHero() && !atk.IsBuilding()) {
                amp += this.summonAmp;
            }
            return amp;
        }
        OnTooltip(): number {
            return this.amount;
        }
        OnTooltip2(): number {
            return Tw.IS_SRV ? this.attackAmp : Int.abVal(this.GetAbility(), "attack_amp_pct", 12);
        }
    }

    // ------------------------------------------------------------------------
    // 8. BROODMOTHER — `ot_broodmother_spawn_spiderlings` (`brood_swarm_hatch`)
    // ------------------------------------------------------------------------

    @registerAbility("ot_broodmother_spawn_spiderlings")
    class ot_broodmother_spawn_spiderlings extends BaseAbility {
        GetAOERadius(): number {
            return Int.abVal(this, "radius", 340);
        }
        private detonateSwarmAt(
            caster: CDOTA_BaseNPC,
            center: Vector,
            hitTarget: CDOTA_BaseNPC | undefined,
        ): void {
            const rad = Int.abVal(this, "radius", 340);
            const dmg = Oh.special(this, "damage");
            const spiderCount = math.max(1, math.floor(Int.abVal(this, "spider_count", 5)));
            const spiderDur = Int.abVal(this, "spider_duration", 14.0);
            const spiderHp = Oh.special(this, "spider_hp");
            const spiderAtk = Oh.special(this, "spider_atk");
            const rootDur = Int.abVal(this, "root_duration", 1.6);
            const poisonDur = Int.abVal(this, "poison_duration", 5.0);
            const soundEnt = hitTarget !== undefined && !hitTarget.IsNull() ? hitTarget : caster;

            Int.playSfx("Hero_Broodmother.SpawnSpiderlings", soundEnt, 0.1, 3);
            Oh.burstFx({
                path: "particles/econ/items/broodmother/brood_monster/brood_monster_spiderlings_spawn_spurt_b.vpcf",
                pos: center,
                owner: caster,
                extraPosCps: [2, 4],
            });
            Oh.burstFx({
                path: "particles/econ/items/broodmother/brood_monster/brood_monster_spiderlings_spawn_ground.vpcf",
                pos: center,
                owner: caster,
                extraPosCps: [3],
            });
            Oh.burstFx({
                path: "particles/econ/items/broodmother/brood_monster/brood_monster_spiderlings_spawn_warp.vpcf",
                pos: center,
                owner: caster,
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, rad, true);
            let focusTgt = hitTarget;
            if (focusTgt === undefined && enemies.length > 0) {
                focusTgt = Oh.pickClosestEnemy(enemies, center.x, center.y);
            }
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
                Oh.dealOverhaulSpellDamage(caster, e, this, dmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    e.AddNewModifier(caster, this, "modifier_ot_oh_brood_spider_poison", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, poisonDur),
                    });
                    if (rootDur > 0) {
                        e.AddNewModifier(caster, this, "modifier_rooted", {
                            duration: Tw.scaleEnemyDebuffDur(caster, e, rootDur),
                        });
                    }
                }
            }

            const abLv = math.max(1, this.GetLevel());
            for (let i = 0; i < spiderCount; i++) {
                const ang = (2.0 * math.pi * i) / spiderCount;
                const sPos = GetGroundPosition(
                    Vector(center.x + math.cos(ang) * 72, center.y + math.sin(ang) * 72, center.z),
                    caster,
                );
                const spider = Oh.spawnRoundBoundSummon(
                    caster,
                    "npc_dota_broodmother_spiderling",
                    sPos,
                    spiderDur,
                    spiderHp,
                    spiderAtk,
                    spiderAtk,
                    2,
                    true,
                    "broodmother_poison_sting",
                );
                if (spider !== undefined && !spider.IsNull() && spider.IsAlive()) {
                    spider.SetIdleAcquire(true);
                    spider.SetAcquisitionRange(9999);
                    const sting = spider.FindAbilityByName("broodmother_poison_sting");
                    if (sting !== undefined && !sting.IsNull()) {
                        sting.SetLevel(math.min(abLv, math.max(1, sting.GetMaxLevel())));
                    }
                    if (focusTgt !== undefined && !focusTgt.IsNull() && focusTgt.IsAlive()) {
                        spider.MoveToTargetToAttack(focusTgt);
                    }
                }
            }
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const rawTarget = this.GetCursorTarget();
            const cursor = Int.resolveCursorPos(origin, this.GetCursorPosition(), caster);
            const rad = Int.abVal(this, "radius", 340);

            let primary: CDOTA_BaseNPC | undefined;
            let center = cursor;
            if (
                rawTarget !== undefined &&
                !rawTarget.IsNull() &&
                rawTarget.IsAlive() &&
                rawTarget.GetTeamNumber() !== caster.GetTeamNumber()
            ) {
                primary = rawTarget;
                center = GetGroundPosition(rawTarget.GetAbsOrigin(), caster);
            } else {
                const near = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, rad, true);
                if (near.length > 0) {
                    primary = Oh.pickClosestEnemy(near, center.x, center.y);
                }
            }

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const launchSrc = !anchor.IsNull() && anchor.IsAlive() ? anchor : caster;
            const srcPos = launchSrc.GetAbsOrigin();
            Int.playSfx("Hero_Broodmother.SpawnSpiderlingsCast", launchSrc, 0.1, 3);

            if (primary !== undefined && !primary.IsNull() && primary.IsAlive()) {
                ProjectileManager.CreateTrackingProjectile({
                    Target: primary,
                    Source: launchSrc,
                    Ability: this,
                    EffectName: Oh.spellParticle(
                        "particles/econ/items/broodmother/brood_monster/brood_monster_spiderlings_cast_child.vpcf",
                    ),
                    iMoveSpeed: 1350,
                    bDodgeable: false,
                    bProvidesVision: false,
                    iSourceAttachment: ProjectileAttachment.ATTACK_1,
                    vSourceLoc: Vector(srcPos.x, srcPos.y, srcPos.z + 84),
                    ExtraData: { unit_tgt: rawTarget !== undefined && !rawTarget.IsNull() ? 1 : 0 },
                });
                return;
            }
            this.detonateSwarmAt(caster, center, undefined);
        }
        OnProjectileHit_ExtraData(
            target: CDOTA_BaseNPC | undefined,
            location: Vector,
            extraData?: { unit_tgt?: number },
        ): boolean | void {
            if (!Tw.IS_SRV) return true;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return true;
            if (!Oh.isActiveCombatOrFreePractice(caster, true)) return true;
            const validTgt = target !== undefined && !target.IsNull() && target.IsAlive() ? target : undefined;
            if ((extraData?.unit_tgt ?? 0) === 1 && validTgt !== undefined && validTgt.TriggerSpellAbsorb(this)) return true;
            const center = GetGroundPosition(validTgt !== undefined ? validTgt.GetAbsOrigin() : location, caster);
            this.detonateSwarmAt(caster, center, validTgt);
            return true;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_brood_spider_poison")
    class modifier_ot_oh_brood_spider_poison extends UnitAmountModifier {
        private poisonDps = 0;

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
            return "broodmother_spawn_spiderlings";
        }
        private syncVals(): void {
            const ab = this.GetAbility();
            this.poisonDps = Oh.special(ab, "poison_dps");
            this.setAmount(Int.abVal(ab, "slow_pct", 25));
        }
        OnCreated(): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.syncVals();
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const cloudFx = Oh.createSpellParticle(
                    "particles/econ/events/diretide_2020/emblem/fall20_emblem_gem_green_cloud.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(cloudFx, 3, p);
                ParticleManager.SetParticleControl(cloudFx, 5, Vector(math.max(1.5, this.GetDuration()), 0, 0));
                this.AddParticle(cloudFx, false, false, -1, false, false);
            }
            this.StartIntervalThink(1.0);
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.syncVals();
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || !p.IsAlive() || c === undefined || c.IsNull()) return;
            if (p.IsInvulnerable() || p.IsMagicImmune()) return;
            if (!Oh.isActiveCombatOrFreePractice(c, true) && !Oh.isActiveCombatOrFreePractice(p)) return;
            Oh.dealOverhaulSpellDamage(c, p, ab, this.poisonDps, DamageTypes.MAGICAL);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.broodPoisonFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    // ------------------------------------------------------------------------
    // 9. BROODMOTHER — `broodmother_insatiable_hunger` (`brood_spotlight_hunger`, Shard)
    // ------------------------------------------------------------------------

    @registerModifier(MOD_FILE, "modifier_ot_oh_brood_spotlight_box")
    class modifier_ot_oh_brood_spotlight_box extends BaseModifier {
        private readonly siphonCredit = new HealCredit(this);
        private siphonDmg = 25;
        private venomDur = 3.0;
        private barrierCap = 420;
        private shardHitsPerTier = 3;
        private shardAmpPerTier = 12;
        private shardMaxTiers = 5;
        private shardHits = 0;
        private shardTier = 0;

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
            return true;
        }
        GetTexture(): string {
            return "broodmother_insatiable_hunger";
        }
        private syncVals(): void {
            const ab = this.GetAbility();
            this.siphonDmg = Oh.getOverhaulVal(ab, "brood_spotlight_hunger", "siphon_damage");
            this.venomDur = Oh.getOverhaulVal(ab, "brood_spotlight_hunger", "venom_duration");
            this.barrierCap = Oh.getOverhaulVal(ab, "brood_spotlight_hunger", "barrier_cap");
            this.shardHitsPerTier = math.max(1, math.floor(Oh.getOverhaulVal(ab, "brood_spotlight_hunger", "shard_hits_per_tier")));
            this.shardAmpPerTier = Oh.getOverhaulVal(ab, "brood_spotlight_hunger", "shard_amp_per_tier");
            this.shardMaxTiers = math.max(1, math.floor(Oh.getOverhaulVal(ab, "brood_spotlight_hunger", "shard_max_tiers")));
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.syncVals();
            this.shardHits = 0;
            this.shardTier = 0;
            this.SetStackCount(0);
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (p !== undefined && !p.IsNull()) {
                this.siphonDmg = Oh.getOverhaulVal(ab, "brood_spotlight_hunger", "siphon_damage");
                const auraFx = Oh.createSpellParticle(
                    "particles/econ/events/diretide_2020/emblem/fall20_emblem_gem_green_fire.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(auraFx, 3, p);
                ParticleManager.SetParticleControl(auraFx, 5, Vector(math.max(1.5, this.GetDuration()), 0, 0));
                this.AddParticle(auraFx, false, false, -1, false, false);

                this.barrierCap = Oh.getOverhaulVal(ab, "brood_spotlight_hunger", "barrier_cap");
                const shieldFx = Oh.createSpellParticle(
                    "particles/econ/events/diretide_2020/emblem/fall20_emblem_effect_attachments_container_green.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(shieldFx, 3, p);
                ParticleManager.SetParticleControl(shieldFx, 5, Vector(math.max(1.5, this.GetDuration()), 0, 0));
                this.AddParticle(shieldFx, false, false, -1, false, false);

                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onOwnerAttack);
                }
            }
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.syncVals();
        }
        public recordSwarmStrike(target: CDOTA_BaseNPC): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || !p.IsAlive() || !Int.hasShard(p)) return;
            this.shardHits += 1;
            const nextTier = math.min(this.shardMaxTiers, math.floor(this.shardHits / this.shardHitsPerTier));
            if (nextTier > this.shardTier) {
                this.shardTier = nextTier;
                this.SetStackCount(this.shardTier);
                const pos = !target.IsNull() ? target.GetAbsOrigin() : p.GetAbsOrigin();
                const ampPerTier = Oh.getOverhaulVal(ab, "brood_spotlight_hunger", "shard_amp_per_tier");
                Oh.burstFx({
                    path: "particles/econ/items/broodmother/broodmother_2022_immortal/broodmother_2022_immortal_web_spin_cast_parent.vpcf",
                    pos,
                    owner: p,
                    extraPosCps: [3],
                });
                const novaDmg = this.siphonDmg * (1 + this.shardTier * ampPerTier * 0.01) * 0.6;
                const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), pos, 260, true);
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
                    Oh.dealOverhaulSpellDamage(p, e, ab, novaDmg, DamageTypes.MAGICAL);
                }
            }
        }
        private onOwnerAttack(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            const p = this.GetParent();
            const tgt = params.target;
            const ab = this.GetAbility();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                tgt.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return;
            }
            if (!Oh.isActiveCombatOrFreePractice(p)) return;
            const effBite = this.siphonDmg * (1 + this.shardTier * this.shardAmpPerTier * 0.01);
            if (!tgt.IsMagicImmune() && !tgt.IsInvulnerable()) {
                Oh.dealOverhaulSpellDamage(p, tgt, ab, effBite, DamageTypes.MAGICAL);
                if (this.IsNull() || p.IsNull() || !p.IsAlive()) return;
                if (!tgt.IsNull() && tgt.IsAlive()) {
                    tgt.AddNewModifier(p, ab, "modifier_ot_oh_brood_digestive_venom", {
                        duration: Tw.scaleEnemyDebuffDur(p, tgt, this.venomDur),
                    });
                }
            }
            if (this.IsNull() || p.IsNull() || !p.IsAlive()) return;
            const remDur = math.max(1.0, this.GetRemainingTime());
            Oh.applyAllDamageBarrier(p, p, ab, effBite, remDur, this.barrierCap);
            const allies = FindUnitsInRadius(
                p.GetTeamNumber(),
                p.GetAbsOrigin(),
                undefined,
                700,
                UnitTargetTeam.FRIENDLY,
                UnitTargetType.BASIC,
                UnitTargetFlags.NONE,
                FindOrder.CLOSEST,
                false,
            );
            const pPid = p.GetPlayerOwnerID();
            let healed = 0;
            for (let i = 0; i < allies.length && healed < 12; i++) {
                const a = allies[i];
                if (a === undefined || a.IsNull() || !a.IsAlive() || a.IsBuilding() || a.IsOther()) continue;
                if (a.GetOwnerEntity() !== p && !(pPid >= 0 && a.GetPlayerOwnerID() === pPid)) continue;
                this.siphonCredit.heal(a, effBite, ab);
                healed += 1;
            }
            if (Int.hasShard(p)) {
                this.recordSwarmStrike(tgt);
            }
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (S.broodFrenzyStates ??= { [ModifierState.NO_UNIT_COLLISION]: true });
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) hub.unsubscribeMod(this.GetParent(), this);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_brood_digestive_venom")
    class modifier_ot_oh_brood_digestive_venom extends UnitAmountModifier {
        private summonVuln = 30;
        private hatched = false;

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
            return "broodmother_insatiable_hunger";
        }
        private syncVals(): void {
            const v = Oh.getOverhaulVal(this.GetAbility(), "brood_spotlight_hunger", "summon_vuln_pct");
            this.summonVuln = v;
            this.setAmount(v);
        }
        OnCreated(): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.hatched = false;
            this.syncVals();
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.subscribeTarget(p, "ON_ATTACK_LANDED", this, this.onVenomedAttacked);
                hub.subscribeTarget(p, "ON_DEATH", this, this.onVenomedDeath);
            }
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.syncVals();
        }
        private onVenomedAttacked(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            const atk = params.attacker;
            const c = this.GetCaster();
            const p = this.GetParent();
            if (
                atk === undefined ||
                atk.IsNull() ||
                c === undefined ||
                c.IsNull() ||
                p === undefined ||
                p.IsNull() ||
                atk === c ||
                atk.IsRealHero() ||
                atk.GetTeamNumber() !== c.GetTeamNumber()
            ) {
                return;
            }
            const boxMod = c.FindModifierByName("modifier_ot_oh_brood_spotlight_box") as
                | modifier_ot_oh_brood_spotlight_box
                | undefined;
            if (boxMod !== undefined && !boxMod.IsNull()) {
                boxMod.recordSwarmStrike(p);
            }
        }
        private onVenomedDeath(): void {
            if (!Tw.IS_SRV || this.hatched) return;
            this.hatched = true;
            const c = this.GetCaster();
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (c === undefined || c.IsNull() || p === undefined || p.IsNull()) return;
            if (!Oh.isActiveCombatOrFreePractice(c, true)) return;
            const cIdx = Oh.entIdxOf(c);
            const cap = math.max(1, math.floor(Oh.getOverhaulVal(ab, "brood_spotlight_hunger", "spiderite_cap")));
            const hatchCnt = math.max(1, math.floor(Oh.getOverhaulVal(ab, "brood_spotlight_hunger", "spiderite_hatch_count")));
            const dur = Oh.getOverhaulVal(ab, "brood_spotlight_hunger", "spiderite_duration");
            const hp = Oh.getOverhaulVal(ab, "brood_spotlight_hunger", "spiderite_hp");
            const atk = Oh.getOverhaulVal(ab, "brood_spotlight_hunger", "spiderite_atk");

            const list = cIdx >= 0 ? (S.broodSpideritesByCaster[cIdx] ??= []) : undefined;
            if (list !== undefined) {
                let keep = 0;
                for (let i = 0; i < list.length; i++) {
                    const u = list[i];
                    if (u !== undefined && !u.IsNull() && u.IsAlive()) list[keep++] = u;
                }
                list.length = keep;
            }
            const room = list !== undefined ? math.max(0, cap - list.length) : hatchCnt;
            const toSpawn = math.min(hatchCnt, room);
            if (toSpawn <= 0) return;
            const pos = p.GetAbsOrigin();
            for (let i = 0; i < toSpawn; i++) {
                const ang = i * math.pi;
                const sPos = GetGroundPosition(
                    Vector(pos.x + math.cos(ang) * 48, pos.y + math.sin(ang) * 48, pos.z),
                    c,
                );
                const sp = Oh.spawnRoundBoundSummon(c, "npc_dota_broodmother_spiderite", sPos, dur, hp, atk, atk, 1, true);
                if (sp !== undefined && !sp.IsNull() && list !== undefined) {
                    list.push(sp);
                }
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.broodVenomFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierIncomingDamage_Percentage(event: ModifierAttackEvent): number {
            if (!Tw.IS_SRV || event === undefined) return 0;
            const atk = event.attacker;
            if (atk === undefined || atk.IsNull() || atk.IsRealHero() || atk.IsBuilding()) return 0;
            return this.summonVuln;
        }
        OnTooltip(): number {
            return this.amount;
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) {
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) hub.unsubscribeMod(this.GetParent(), this);
            }
            super.OnDestroy();
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_overhaul_brood_hunger_hook")
    class modifier_ot_overhaul_brood_hunger_hook extends BaseModifier {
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
            const hungerAb = params.ability;
            if (hungerAb.GetAbilityName() !== "broodmother_insatiable_hunger" || hungerAb.GetLevel() <= 0) return;
            const caster = this.GetParent();
            if (
                caster === undefined ||
                caster.IsNull() ||
                Tw.isWeakIllusion(caster) ||
                !Oh.isOverhaulActiveForUnit(caster) ||
                !Oh.isActiveCombatOrFreePractice(caster)
            ) {
                return;
            }
            if (!caster.IsAlive()) return;

            const syncBox = Oh.hasOverhaulValKey("brood_spotlight_hunger", "box_duration_sync")
                ? Oh.getOverhaulVal(hungerAb, "brood_spotlight_hunger", "box_duration_sync") >= 1
                : true;
            const hungerMod = caster.FindModifierByName("modifier_broodmother_insatiable_hunger");
            const modRem = hungerMod !== undefined && !hungerMod.IsNull() ? hungerMod.GetRemainingTime() : 0;
            const kvDur = hungerAb.GetSpecialValueFor("duration");
            const fbDur = Oh.getOverhaulVal(hungerAb, "brood_spotlight_hunger", "box_fallback_duration");
            const boxDur = syncBox ? math.max(modRem, kvDur > 0 ? kvDur : fbDur) : fbDur;
            const barrierAmt = Oh.getOverhaulVal(hungerAb, "brood_spotlight_hunger", "barrier_amount");
            const barrierCap = Oh.getOverhaulVal(hungerAb, "brood_spotlight_hunger", "barrier_cap");

            Int.playSfx("Hero_Broodmother.InsatiableHunger", caster, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/broodmother/brood_monster/brood_monster_spiderlings_spawn_mist.vpcf",
                pos: caster.GetAbsOrigin(),
                owner: caster,
            });

            caster.AddNewModifier(caster, hungerAb, "modifier_ot_oh_brood_spotlight_box", {
                duration: boxDur,
            });
            if (barrierAmt > 0) {
                Oh.applyAllDamageBarrier(caster, caster, hungerAb, barrierAmt, boxDur, barrierCap);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) hub.unsubscribeMod(this.GetParent(), this);
        }
    }
    Oh.registerIntrinsicOverhaulHook("broodmother_insatiable_hunger", "modifier_ot_overhaul_brood_hunger_hook");
}

// ============================================================================
// GROUP 4: Spirit Breaker, Zeus, Batrider
// ============================================================================

function registerBatchE2Group4(): void {
    // ------------------------------------------------------------------------
    // 10. SPIRIT BREAKER — `ot_spirit_breaker_nether_strike` (`sb_nether_slam`, Scepter + Shard)
    // ------------------------------------------------------------------------

    @registerAbility("ot_spirit_breaker_nether_strike")
    class ot_spirit_breaker_nether_strike extends BaseAbility {
        GetAOERadius(): number {
            return Int.abVal(this, "radius", 360);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const dest = Int.resolvePointTarget(origin, target, this.GetCursorPosition(), caster);
            const dir = Int.dir2D(origin, dest, caster);
            const fadeDur = math.max(0.1, Int.abVal(this, "fade_time", 0.3));
            const hasScepter = Int.hasScepter(caster);
            const hasShard = Int.hasShard(caster);

            Oh.burstFx({
                path: "particles/econ/items/spirit_breaker/spirit_breaker_weapon_ti8/spirit_breaker_bash_ti8_bits_glow.vpcf",
                pos: origin,
                owner: caster,
            });
            Int.playSfx("Hero_Spirit_Breaker.NetherStrike.Begin", caster);

            const payload = {
                duration: fadeDur,
                ox: origin.x,
                oy: origin.y,
                oz: origin.z,
                dx: dest.x,
                dy: dest.y,
                dz: dest.z,
                ux: dir.ux,
                uy: dir.uy,
                has_scepter: hasScepter ? 1 : 0,
                has_shard: hasShard ? 1 : 0,
            };
            if (Int.canTranslateCaster(caster)) {
                caster.AddNewModifier(caster, this, "modifier_ot_oh_sb_nether_phase", payload);
                return;
            }
            const thinker = CreateModifierThinker(
                caster,
                this,
                "modifier_ot_oh_sb_nether_phase_thinker",
                payload,
                dest,
                caster.GetTeamNumber(),
                false,
            );
            Oh.registerTransientOverhaulEntity(thinker);
        }
    }

    interface SbPhaseParams {
        ox?: number;
        oy?: number;
        oz?: number;
        dx?: number;
        dy?: number;
        dz?: number;
        ux?: number;
        uy?: number;
        has_scepter?: number;
        has_shard?: number;
    }

    function executeSbNetherEmerge(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        origin: Vector,
        dest: Vector,
        ux: number,
        uy: number,
        hasScepter: boolean,
        hasShard: boolean,
    ): void {
        if (caster.IsNull() || ab === undefined || ab.IsNull()) return;
        if (!Oh.isActiveCombatOrFreePractice(caster, true)) return;
        const rad = Int.abVal(ab, "radius", 360);
        const wakeLen = Int.abVal(ab, "wake_distance", 450);
        const baseDmg = Oh.special(ab, "damage");
        const stunDur = Int.abVal(ab, "stun_duration", 1.3);
        const baseKb = Int.abVal(ab, "knockback_distance", 280);
        const scepKb = Int.abVal(ab, "scepter_knockback_dist", 520);
        const kbDist = hasScepter ? scepKb : baseKb;
        const msScale = Oh.special(ab, "ms_scale");
        const shardDmg = hasShard ? Oh.special(ab, "shard_bonus_damage") : 0;
        const shardBreakDur = hasShard ? Int.abVal(ab, "shard_break_duration", 2.5) : 0;
        const fxOwn = Int.pfxOwner(caster);

        const anchor = Oh.resolveTangibleAllyAnchor(caster);
        const effMs = math.max(caster.GetIdealSpeed(), anchor.GetIdealSpeed());
        const gbAb = Oh.findAbilityOrOverhaul(caster, "spirit_breaker_greater_bash");
        const gbPct =
            gbAb !== undefined && !gbAb.IsNull() && gbAb.GetLevel() > 0 ? Oh.special(gbAb, "damage") * 0.01 : 0;
        const totalDmg = baseDmg + shardDmg + effMs * math.max(msScale, gbPct);

        if (Int.canTranslateCaster(caster)) {
            const landPos = Vector(dest.x - ux * 56, dest.y - uy * 56, dest.z);
            Int.safeMoveUnit(caster, landPos, origin);
            caster.SetForwardVector(Vector(ux, uy, 0));
        }

        const waveFx = Oh.createSpellParticle(
            "particles/econ/items/spirit_breaker/spirit_breaker_iron_surge/spirit_breaker_charge_target_iron.vpcf",
            ParticleAttachment.WORLDORIGIN,
            fxOwn,
        );
        ParticleManager.SetParticleControl(waveFx, 0, dest);
        ParticleManager.SetParticleControl(waveFx, 1, dest);
        ParticleManager.SetParticleControlForward(waveFx, 0, Vector(ux, uy, 0));
        Tw.destroyTimedParticle(waveFx, 0.7);

        const crackFx = Oh.createSpellParticle(
            "particles/econ/items/spirit_breaker/spirit_breaker_iron_surge/spirit_breaker_purple_charge_cracks_iron.vpcf",
            ParticleAttachment.WORLDORIGIN,
            fxOwn,
        );
        ParticleManager.SetParticleControl(crackFx, 0, dest);
        Tw.destroyTimedParticle(crackFx, 1.0);

        Int.playSfx("Hero_Spirit_Breaker.NetherStrike.End", caster);

        if (hasScepter && !anchor.IsNull() && anchor.IsAlive()) {
            const srDur = Int.abVal(ab, "scepter_sr_dur", 3.0);
            anchor.AddNewModifier(caster, ab, "modifier_ot_oh_sb_nether_wake", { duration: srDur });
        }

        const wakeMid = Vector(dest.x + ux * (wakeLen * 0.5), dest.y + uy * (wakeLen * 0.5), dest.z);
        const queryRad = rad + wakeLen * 0.5;
        const wakeHalfW = rad * 0.65;
        const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), wakeMid, queryRad, false);
        const bowledForCrash: CDOTA_BaseNPC[] = [];

        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable()) continue;
            const ep = e.GetAbsOrigin();
            const rx = ep.x - dest.x;
            const ry = ep.y - dest.y;
            const distSq = rx * rx + ry * ry;
            let inHit = distSq <= rad * rad;
            if (!inHit && wakeLen > 0) {
                const along = rx * ux + ry * uy;
                if (along >= 0 && along <= wakeLen) {
                    const perp = math.abs(rx * -uy + ry * ux);
                    if (perp <= wakeHalfW) inHit = true;
                }
            }
            if (!inHit) continue;

            if (Tw.allowImpactFx(i)) {
                Oh.burstFx({
                    path: "particles/econ/items/spirit_breaker/spirit_breaker_weapon_ti8/spirit_breaker_bash_ti8_fire.vpcf",
                    pos: ep,
                    owner: caster,
                });
            }
            Oh.dealOverhaulSpellDamage(caster, e, ab, totalDmg, DamageTypes.MAGICAL);
            if (!e.IsNull() && e.IsAlive()) {
                if (stunDur > 0) {
                    e.AddNewModifier(caster, ab, "modifier_stunned", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, stunDur),
                    });
                }
                if (shardBreakDur > 0) {
                    e.AddNewModifier(caster, ab, "modifier_ot_oh_sb_nether_break", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, shardBreakDur),
                    });
                }
                if (!Oh.isDisplacementImmuneUnit(e)) {
                    Int.applyForwardBowl(caster, ab, e, ux, uy, kbDist, 0.4, hasScepter ? 75 : 45);
                    if (hasScepter && kbDist > 300 && bowledForCrash.length < 3) {
                        bowledForCrash.push(e);
                    }
                }
            }
        }

        if (hasScepter && bowledForCrash.length > 0) {
            const crashRad = Int.abVal(ab, "scepter_crash_radius", 240);
            const crashDmg = totalDmg * Int.abVal(ab, "scepter_crash_dmg_pct", 50) * 0.01;
            const crashStun = Int.abVal(ab, "scepter_crash_stun", 0.8);
            Oh.scheduleOverhaulTimer(0.42, () => {
                if (caster.IsNull() || ab.IsNull() || !Oh.isActiveCombatOrFreePractice(caster, true)) return undefined;
                const crashed: Record<number, true | undefined> = {};
                for (let b = 0; b < bowledForCrash.length; b++) {
                    const src = bowledForCrash[b];
                    if (src === undefined || src.IsNull() || !src.IsAlive()) continue;
                    const cp = src.GetAbsOrigin();
                    Oh.burstFx({
                        path: "particles/econ/items/spirit_breaker/spirit_breaker_weapon_ti8/spirit_breaker_bash_ti8_fire.vpcf",
                        pos: cp,
                        owner: caster,
                    });
                    const near = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), cp, crashRad, false);
                    for (let j = 0; j < near.length; j++) {
                        const t = near[j];
                        if (t === undefined || t.IsNull() || !t.IsAlive() || t.IsInvulnerable()) continue;
                        const tIdx = Oh.entIdxOf(t);
                        if (tIdx < 0 || crashed[tIdx] === true) continue;
                        crashed[tIdx] = true;
                        Oh.dealOverhaulSpellDamage(caster, t, ab, crashDmg, DamageTypes.MAGICAL);
                        if (!t.IsNull() && t.IsAlive() && crashStun > 0) {
                            t.AddNewModifier(caster, ab, "modifier_stunned", {
                                duration: Tw.scaleEnemyDebuffDur(caster, t, crashStun),
                            });
                        }
                    }
                }
                return undefined;
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_sb_nether_phase")
    class modifier_ot_oh_sb_nether_phase extends BaseModifier {
        private ox = 0;
        private oy = 0;
        private oz = 128;
        private dx = 0;
        private dy = 0;
        private dz = 128;
        private ux = 1;
        private uy = 0;
        private hasScepter = false;
        private hasShard = false;
        private leasedNoDraw = false;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (S.sbPhaseStates ??= {
                [ModifierState.INVULNERABLE]: true,
                [ModifierState.STUNNED]: true,
                [ModifierState.NO_UNIT_COLLISION]: true,
            });
        }
        OnCreated(params: SbPhaseParams): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            const cur = p.GetAbsOrigin();
            this.ox = params.ox ?? cur.x;
            this.oy = params.oy ?? cur.y;
            this.oz = params.oz ?? cur.z;
            this.dx = params.dx ?? cur.x;
            this.dy = params.dy ?? cur.y;
            this.dz = params.dz ?? cur.z;
            this.ux = params.ux ?? 1;
            this.uy = params.uy ?? 0;
            this.hasScepter = (params.has_scepter ?? 0) >= 1;
            this.hasShard = (params.has_shard ?? 0) >= 1;

            Oh.acquireNoDraw(p, "sb_nether_phase");
            this.leasedNoDraw = true;

            const destPos = Vector(this.dx, this.dy, this.dz);
            const markFx = Oh.createSpellParticle(
                "particles/econ/items/spirit_breaker/spirit_breaker_iron_surge/spirit_breaker_charge_target_mark_iron.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.pfxOwner(p),
            );
            ParticleManager.SetParticleControl(markFx, 0, destPos);
            ParticleManager.SetParticleControl(markFx, 1, destPos);
            this.AddParticle(markFx, false, false, -1, false, false);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (this.leasedNoDraw) {
                this.leasedNoDraw = false;
                Oh.releaseNoDraw(p, "sb_nether_phase");
            }
            if (p === undefined || p.IsNull() || !p.IsAlive()) return;
            executeSbNetherEmerge(
                p,
                this.GetAbility(),
                Vector(this.ox, this.oy, this.oz),
                Vector(this.dx, this.dy, this.dz),
                this.ux,
                this.uy,
                this.hasScepter,
                this.hasShard,
            );
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_sb_nether_phase_thinker")
    class modifier_ot_oh_sb_nether_phase_thinker extends BaseModifier {
        private ox = 0;
        private oy = 0;
        private oz = 128;
        private dx = 0;
        private dy = 0;
        private dz = 128;
        private ux = 1;
        private uy = 0;
        private hasScepter = false;
        private hasShard = false;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params: SbPhaseParams): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const cur = p !== undefined && !p.IsNull() ? p.GetAbsOrigin() : Vector(0, 0, 128);
            this.ox = params.ox ?? cur.x;
            this.oy = params.oy ?? cur.y;
            this.oz = params.oz ?? cur.z;
            this.dx = params.dx ?? cur.x;
            this.dy = params.dy ?? cur.y;
            this.dz = params.dz ?? cur.z;
            this.ux = params.ux ?? 1;
            this.uy = params.uy ?? 0;
            this.hasScepter = (params.has_scepter ?? 0) >= 1;
            this.hasShard = (params.has_shard ?? 0) >= 1;
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const c = this.GetCaster();
            if (c !== undefined && !c.IsNull()) {
                executeSbNetherEmerge(
                    c,
                    this.GetAbility(),
                    Vector(this.ox, this.oy, this.oz),
                    Vector(this.dx, this.dy, this.dz),
                    this.ux,
                    this.uy,
                    this.hasScepter,
                    this.hasShard,
                );
            }
            Int.safeRemove(this.GetParent());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_sb_nether_wake")
    class modifier_ot_oh_sb_nether_wake extends UnitAmountModifier {
        private srPct = 60;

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
            return "spirit_breaker_nether_strike";
        }
        private syncVals(): void {
            const v = Int.abVal(this.GetAbility(), "scepter_sr_pct", 60);
            this.srPct = v;
            this.setAmount(v);
        }
        OnCreated(): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.syncVals();
        }
        OnRefresh(): void {
            if (!Tw.IS_SRV) return;
            this.syncVals();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.sbWakeFuncs ??= [ModifierFunction.STATUS_RESISTANCE_STACKING, ModifierFunction.TOOLTIP]);
        }
        GetModifierStatusResistanceStacking(): number {
            return Tw.IS_SRV ? this.srPct : Int.abVal(this.GetAbility(), "scepter_sr_pct", this.amount);
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_sb_nether_break")
    class modifier_ot_oh_sb_nether_break extends BaseModifier {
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
            return "spirit_breaker_nether_strike";
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (S.sbBreakStates ??= { [ModifierState.PASSIVES_DISABLED]: true });
        }
    }

    // ------------------------------------------------------------------------
    // 11. ZEUS — `ot_zuus_thundergods_wrath` (`zuus_arena_wrath`)
    // ------------------------------------------------------------------------

    @registerAbility("ot_zuus_thundergods_wrath")
    class ot_zuus_thundergods_wrath extends BaseAbility {
        GetAOERadius(): number {
            return Int.abVal(this, "radius", 1400);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const source = Oh.isSyntheticOrProxyCast(caster) ? caster : anchor;
            const center = source === caster ? origin : source.GetAbsOrigin();

            const rad = Int.abVal(this, "radius", 1400);
            const maxTargets = math.max(1, math.floor(Int.abVal(this, "target_count", 10)));
            const baseDmg = Oh.special(this, "damage");
            const maxHpPct = Int.abVal(this, "max_hp_pct", 5);
            const bossHpCap = Oh.special(this, "boss_hp_cap");
            const miniStun = Int.abVal(this, "mini_stun", 0.2);
            const nimbusDur = Int.abVal(this, "nimbus_duration", 6.0);
            const nimbusRad = Int.abVal(this, "nimbus_radius", 450);
            const nimbusInt = Int.abVal(this, "nimbus_interval", 1.5);
            const nimbusDmgPct = Int.abVal(this, "nimbus_dmg_pct", 50);

            Int.playSfx("Hero_Zuus.GodsWrath", caster);
            Oh.burstFx({
                path: "particles/econ/items/zeus/arcana_chariot/zeus_arcana_tgw_thundergods_wrath_start_bolt_child.vpcf",
                pos: center,
                owner: caster,
                cp1Pos: center,
            });
            Oh.burstFx({
                path: "particles/econ/items/zeus/arcana_chariot/zeus_arcana_thundergods_wrath_start_light.vpcf",
                pos: center,
                owner: caster,
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, rad, true);
            const bosses: CDOTA_BaseNPC[] = [];
            const elites: CDOTA_BaseNPC[] = [];
            const creeps: CDOTA_BaseNPC[] = [];
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
                if (Oh.isBossUnit(e)) {
                    bosses.push(e);
                } else if (Oh.isCaptainOrEliteUnit(e) || Oh.countsAsHeroForOverhaul(e)) {
                    elites.push(e);
                } else {
                    creeps.push(e);
                }
            }
            Int.sortBucketByMaxHpAndDist(bosses, center.x, center.y);
            Int.sortBucketByMaxHpAndDist(elites, center.x, center.y);
            Int.sortBucketByMaxHpAndDist(creeps, center.x, center.y);

            const targets: CDOTA_BaseNPC[] = [];
            const pushBucket = (list: readonly CDOTA_BaseNPC[]): void => {
                for (let i = 0; i < list.length && targets.length < maxTargets; i++) {
                    targets.push(list[i]);
                }
            };
            pushBucket(bosses);
            pushBucket(elites);
            pushBucket(creeps);

            for (let i = 0; i < targets.length; i++) {
                const e = targets[i];
                const ep = e.GetAbsOrigin();
                if (i === 0 || Tw.allowImpactFx(i)) {
                    Oh.burstFx({
                        path: "particles/econ/items/zeus/arcana_chariot/zeus_arcana_tgw_bolt_child_b.vpcf",
                        pos: Vector(ep.x, ep.y, ep.z + 1800),
                        owner: caster,
                        cp1Hitloc: e,
                    });
                    Oh.burstFx({
                        path: "particles/econ/items/zeus/arcana_chariot/zeus_arcana_kill_groundcrack.vpcf",
                        pos: ep,
                        owner: caster,
                        extraPosCps: [1],
                    });
                } else if (Tw.allowImpactFx(i, 6)) {
                    Oh.burstFx({
                        path: "particles/econ/items/zeus/arcana_chariot/zeus_arcana_kill_explosion.vpcf",
                        pos: ep,
                        owner: caster,
                        extraPosCps: [1, 2],
                    });
                }
                Int.playSfx("Hero_Zuus.GodsWrath.Target", e, 0.08, 4);

                e.AddNewModifier(caster, this, "modifier_truesight", { duration: 3.0 });

                const rawHpBonus = e.GetMaxHealth() * (maxHpPct * 0.01);
                const hpBonus = Oh.isBossUnit(e) && bossHpCap > 0 ? math.min(rawHpBonus, bossHpCap) : rawHpBonus;
                const totalDmg = baseDmg + hpBonus;
                if (totalDmg > 0) {
                    Oh.dealOverhaulSpellDamage(caster, e, this, totalDmg, DamageTypes.MAGICAL);
                }
                if (!e.IsNull() && e.IsAlive() && miniStun > 0) {
                    e.AddNewModifier(caster, this, "modifier_stunned", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, miniStun),
                    });
                }
            }

            // Pick the first ALIVE priority target so Nimbus never spawns on a corpse.
            let nimbusPos = center;
            for (let i = 0; i < targets.length; i++) {
                const t = targets[i];
                if (t !== undefined && !t.IsNull() && t.IsAlive()) {
                    nimbusPos = GetGroundPosition(t.GetAbsOrigin(), caster);
                    break;
                }
            }
            const nimbus = CreateModifierThinker(
                caster,
                this,
                "modifier_ot_oh_zuus_nimbus_thinker",
                {
                    duration: nimbusDur,
                    radius: nimbusRad,
                    interval: nimbusInt,
                    dmg: baseDmg * (nimbusDmgPct * 0.01),
                    stun: miniStun,
                },
                nimbusPos,
                caster.GetTeamNumber(),
                false,
            );
            Oh.registerTransientOverhaulEntity(nimbus);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_zuus_nimbus_thinker")
    class modifier_ot_oh_zuus_nimbus_thinker extends BaseModifier {
        private radius = 450;
        private boltDmg = 0;
        private miniStun = 0.2;
        private interval = 1.5;
        private firstTickDone = false;
        private sigil?: CBaseAnimatingActivity;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params: { radius?: number; interval?: number; dmg?: number; stun?: number }): void {
            if (!Tw.IS_SRV) return;
            this.radius = math.max(250, params?.radius ?? 450);
            this.interval = math.max(0.5, params?.interval ?? 1.5);
            this.boltDmg = math.max(Oh.hook.wrathMinBolt, params?.dmg ?? 0);
            this.miniStun = math.max(0.1, params?.stun ?? 0.2);
            this.firstTickDone = false;
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                this.sigil = Oh.spawnVisualProp("npc_dota_zeus_cloud", "models/heroes/zeus/zeus_sigil.vmdl", pos);
                const cloudFx = Oh.createSpellParticle(
                    "particles/units/heroes/hero_zeus/zeus_cloud.vpcf",
                    ParticleAttachment.CUSTOMORIGIN,
                    Int.pfxOwner(c),
                );
                ParticleManager.SetParticleControl(cloudFx, 0, pos);
                ParticleManager.SetParticleControl(cloudFx, 1, Vector(this.radius, 0, 0));
                Int.bindPropPoint(cloudFx, 2, this.sigil, Vector(pos.x, pos.y, pos.z + 450));
                ParticleManager.SetParticleControl(cloudFx, 5, pos);
                this.AddParticle(cloudFx, false, false, -1, false, false);
                Int.playSfx("Hero_Zuus.Cloud.Cast", p, 0.15, 2);
            }
            // Initial bolt at 0.5s, then every `interval` (1.5s) -> guaranteed 4 bolts in 6.0s.
            this.StartIntervalThink(0.5);
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            if (!this.firstTickDone) {
                this.firstTickDone = true;
                this.StartIntervalThink(this.interval);
            }
            const p = this.GetParent();
            const c = this.GetCaster();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || c === undefined || c.IsNull() || !Oh.isActiveCombatOrFreePractice(c, true)) {
                this.Destroy();
                return;
            }
            const pos = p.GetAbsOrigin();
            const enemies = Oh.queryOverhaulEnemies(c.GetTeamNumber(), pos, this.radius, true);
            if (enemies.length <= 0) return;
            let best: CDOTA_BaseNPC | undefined;
            let bestScore = -1;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
                const tier = Oh.isBossUnit(e) ? 3e9 : Oh.isCaptainOrEliteUnit(e) ? 2e9 : 0;
                const sc = tier + e.GetMaxHealth();
                if (sc > bestScore) {
                    bestScore = sc;
                    best = e;
                }
            }
            if (best === undefined) return;
            const ep = best.GetAbsOrigin();
            Oh.burstFx({
                path: "particles/econ/items/zeus/arcana_chariot/zeus_arcana_blink_bolt_down.vpcf",
                pos: ep,
                owner: c,
                extraPosCps: [7],
            });
            Int.playSfx("Hero_Zuus.LightningBolt", best, 0.1, 3);

            best.AddNewModifier(c, ab, "modifier_truesight", { duration: 2.5 });
            Oh.dealOverhaulSpellDamage(c, best, ab, this.boltDmg, DamageTypes.MAGICAL);
            if (!best.IsNull() && best.IsAlive() && this.miniStun > 0) {
                best.AddNewModifier(c, ab, "modifier_stunned", {
                    duration: Tw.scaleEnemyDebuffDur(c, best, this.miniStun),
                });
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Int.safeRemove(this.sigil);
            Int.safeRemove(this.GetParent());
        }
    }

    // ------------------------------------------------------------------------
    // 12. BATRIDER — `ot_batrider_flaming_lasso` (`batrider_burning_whip`, Scepter)
    // ------------------------------------------------------------------------

    @registerAbility("ot_batrider_flaming_lasso")
    class ot_batrider_flaming_lasso extends BaseAbility {
        GetAOERadius(): number {
            return Int.abVal(this, "radius", 350);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const rawTarget = this.GetCursorTarget();
            const cursor = Int.resolveCursorPos(origin, this.GetCursorPosition(), caster);

            const oilRad = Int.abVal(this, "radius", 350);
            const dur = Int.abVal(this, "duration", 2.5);
            const pullDist = Int.abVal(this, "pull_distance", 280);
            const oilDur = Int.abVal(this, "oil_duration", 5.0);
            const napalmStacks = math.max(1, math.floor(Int.abVal(this, "napalm_stacks", 3)));
            const hasScepter = Int.hasScepter(caster);
            const scepGrabRad = Int.abVal(this, "scepter_grab_radius", 450);
            const scepExtraCap = hasScepter ? math.max(1, math.floor(Int.abVal(this, "scepter_extra_targets", 1))) : 0;

            let primary: CDOTA_BaseNPC | undefined;
            let center = cursor;
            if (
                rawTarget !== undefined &&
                !rawTarget.IsNull() &&
                rawTarget.IsAlive() &&
                rawTarget.GetTeamNumber() !== caster.GetTeamNumber()
            ) {
                if (rawTarget.TriggerSpellAbsorb(this)) return;
                primary = rawTarget;
                center = GetGroundPosition(rawTarget.GetAbsOrigin(), caster);
            } else {
                const near = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, oilRad, false);
                if (near.length > 0) {
                    primary = Oh.pickClosestEnemy(near, center.x, center.y);
                    if (primary !== undefined) center = GetGroundPosition(primary.GetAbsOrigin(), caster);
                }
            }
            if (primary === undefined || primary.IsNull() || !primary.IsAlive() || primary.IsInvulnerable()) return;

            Int.playSfx("Hero_Batrider.FlamingLasso.Cast", caster);

            // Scepter: grab primary + nearest secondary enemy within scepter_grab_radius (2 linked targets).
            let secondary: CDOTA_BaseNPC | undefined;
            if (scepExtraCap > 0) {
                const extraPool = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, scepGrabRad, false);
                let bestDsq = 1e18;
                for (let i = 0; i < extraPool.length; i++) {
                    const e = extraPool[i];
                    if (e === undefined || e === primary || e.IsNull() || !e.IsAlive() || e.IsInvulnerable()) continue;
                    const ep = e.GetAbsOrigin();
                    const dsq = (ep.x - center.x) * (ep.x - center.x) + (ep.y - center.y) * (ep.y - center.y);
                    if (dsq < bestDsq) {
                        bestDsq = dsq;
                        secondary = e;
                    }
                }
            }

            // Single engine whip-slam pull toward Batrider (0 Hz movement polling!).
            const dir = Int.dir2D(origin, center, caster);
            const anchorPos =
                !Oh.isSyntheticOrProxyCast(caster) && dir.dist > 220
                    ? GetGroundPosition(Vector(origin.x + dir.ux * 190, origin.y + dir.uy * 190, origin.z), caster)
                    : center;

            Int.applyPullInward(caster, this, primary, anchorPos.x, anchorPos.y, anchorPos.z, pullDist, 0.35);
            if (secondary !== undefined) {
                Int.applyPullInward(caster, this, secondary, anchorPos.x, anchorPos.y, anchorPos.z, pullDist, 0.35);
            }

            // Apply instant Sticky Napalm stacks across the oil zone when learned.
            const napalmAb = Oh.findAbilityOrOverhaul(caster, "batrider_sticky_napalm");
            if (napalmAb !== undefined && !napalmAb.IsNull() && napalmAb.GetLevel() > 0) {
                const napalmDur = math.max(4.0, Oh.special(napalmAb, "duration"));
                const maxStk = math.max(10, Oh.special(napalmAb, "max_stacks"));
                const oilFoes = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), anchorPos, oilRad, true);
                for (let i = 0; i < oilFoes.length; i++) {
                    const e = oilFoes[i];
                    if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
                    const nm = e.AddNewModifier(caster, napalmAb, "modifier_batrider_sticky_napalm", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, napalmDur),
                    });
                    if (nm !== undefined && !nm.IsNull()) {
                        const want = math.min(maxStk, nm.GetStackCount() + napalmStacks);
                        nm.SetStackCount(want);
                    }
                }
            }

            // Drop Firefly Oil Patch at anchorPos.
            const oilPatch = CreateModifierThinker(
                caster,
                this,
                "modifier_ot_oh_batrider_molten_stake",
                { duration: oilDur, radius: oilRad },
                anchorPos,
                caster.GetTeamNumber(),
                false,
            );
            Oh.registerTransientOverhaulEntity(oilPatch);

            const pMod = primary.AddNewModifier(caster, this, "modifier_ot_oh_batrider_burning_whip", {
                duration: Tw.scaleEnemyDebuffDur(caster, primary, dur),
                ax: anchorPos.x,
                ay: anchorPos.y,
                az: anchorPos.z,
                total_dur: dur,
            }) as modifier_ot_oh_batrider_burning_whip | undefined;

            if (secondary !== undefined) {
                const sMod = secondary.AddNewModifier(caster, this, "modifier_ot_oh_batrider_burning_whip", {
                    duration: Tw.scaleEnemyDebuffDur(caster, secondary, dur),
                    ax: anchorPos.x,
                    ay: anchorPos.y,
                    az: anchorPos.z,
                    total_dur: dur,
                }) as modifier_ot_oh_batrider_burning_whip | undefined;
                if (pMod !== undefined && !pMod.IsNull()) pMod.setLinkedPartner(secondary);
                if (sMod !== undefined && !sMod.IsNull()) sMod.setLinkedPartner(primary);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_batrider_molten_stake")
    class modifier_ot_oh_batrider_molten_stake extends BaseModifier {
        private rad = 350;
        private tickDmg = 25;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params?: { radius?: number }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.rad = math.max(150, params?.radius ?? Int.abVal(ab, "radius", 350));
            const tickInt = math.max(0.25, Int.abVal(ab, "tick_interval", 0.5));
            this.tickDmg = Oh.special(ab, "oil_dps") * tickInt;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const owner = Int.pfxOwner(this.GetCaster());
                const pillarFx = Oh.createSpellParticle(
                    "particles/econ/items/batrider/batrider_ti8_immortal_mount/batrider_ti8_immortal_firefly_path_c.vpcf",
                    ParticleAttachment.WORLDORIGIN,
                    owner,
                );
                ParticleManager.SetParticleControl(pillarFx, 0, pos);
                ParticleManager.SetParticleControl(pillarFx, 3, pos);
                ParticleManager.SetParticleControl(pillarFx, 11, Vector(1, 0, 0));
                this.AddParticle(pillarFx, false, false, -1, false, false);

                const ringFx = Oh.createSpellParticle(
                    "particles/econ/items/batrider/batrider_ti8_immortal_mount/batrider_ti8_immortal_firefly_path_dark.vpcf",
                    ParticleAttachment.WORLDORIGIN,
                    owner,
                );
                ParticleManager.SetParticleControl(ringFx, 0, pos);
                ParticleManager.SetParticleControl(ringFx, 3, pos);
                ParticleManager.SetParticleControl(ringFx, 5, Vector(1, 0, 0));
                ParticleManager.SetParticleControl(ringFx, 11, Vector(1, 0, 0));
                this.AddParticle(ringFx, false, false, -1, false, false);
            }
            this.StartIntervalThink(tickInt);
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || c === undefined || c.IsNull()) return;
            if (!Oh.isActiveCombatOrFreePractice(c, true)) return;
            const enemies = Oh.queryOverhaulEnemies(c.GetTeamNumber(), p.GetAbsOrigin(), this.rad, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
                Oh.dealOverhaulSpellDamage(c, e, ab, this.tickDmg, DamageTypes.MAGICAL);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Int.safeRemove(this.GetParent());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_batrider_burning_whip")
    class modifier_ot_oh_batrider_burning_whip extends UnitAmountModifier {
        private lasso?: ParticleID;
        private ax = 0;
        private ay = 0;
        private az = 128;
        private totalDur = 2.5;
        private tickInt = 0.5;
        private tickDmg = 0;
        private splashRad = 260;
        private splashFrac = 0.35;
        private linkSplashFrac = 0.5;
        private linkedPartner?: CDOTA_BaseNPC;
        private splashing = false;
        private lastFxAt = -99;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        IsPurgeException(): boolean {
            return true;
        }
        GetTexture(): string {
            return "batrider_flaming_lasso";
        }
        public setLinkedPartner(partner: CDOTA_BaseNPC | undefined): void {
            this.linkedPartner = partner;
        }
        private readParams(params: { ax?: number; ay?: number; az?: number; total_dur?: number }): void {
            const ab = this.GetAbility();
            this.totalDur = math.max(0.5, params.total_dur ?? Int.abVal(ab, "duration", 2.5));
            this.tickInt = math.max(0.25, Int.abVal(ab, "tick_interval", 0.5));
            this.splashRad = Int.abVal(ab, "splash_radius", 260);
            this.splashFrac = Int.abVal(ab, "splash_pct", 35) * 0.01;
            this.linkSplashFrac = Int.abVal(ab, "scepter_link_splash_pct", 50) * 0.01;
            if (params.ax !== undefined) this.ax = params.ax;
            if (params.ay !== undefined) this.ay = params.ay;
            if (params.az !== undefined) this.az = params.az;
            const totDmg = Oh.special(ab, "total_damage");
            const durRef = math.max(0.5, Int.abVal(ab, "duration", this.totalDur));
            this.tickDmg = totDmg * (this.tickInt / durRef);
            this.setAmount(totDmg / this.totalDur);
        }
        OnCreated(params: { ax?: number; ay?: number; az?: number; total_dur?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.readParams(params);
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p !== undefined && !p.IsNull()) {
                const pfx = Oh.createSpellParticle(
                    "particles/econ/items/batrider/batrider_ti8_immortal_mount/batrider_ti8_immortal_firefly_path_b.vpcf",
                    ParticleAttachment.CUSTOMORIGIN,
                    Int.pfxOwner(c),
                );
                this.lasso = pfx;
                ParticleManager.SetParticleControl(pfx, 0, Vector(this.ax, this.ay, this.az + 56));
                setPfxControlEntHitloc(pfx, 1, p);
                setPfxControlEntHitloc(pfx, 3, p);
                ParticleManager.SetParticleControl(pfx, 11, Vector(1, 0, 0));
                this.AddParticle(pfx, false, false, -1, false, false);

                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onTargetSpellDamaged);
                }
            }
            this.StartIntervalThink(this.tickInt);
        }
        OnRefresh(params: { ax?: number; ay?: number; az?: number; total_dur?: number }): void {
            if (!Tw.IS_SRV) return;
            this.readParams(params);
            if (this.lasso !== undefined) {
                ParticleManager.SetParticleControl(this.lasso, 0, Vector(this.ax, this.ay, this.az + 56));
            }
        }
        private emitScorchFx(c: CDOTA_BaseNPC, pos: Vector): void {
            const now = GameRules.GetGameTime();
            if (now - this.lastFxAt < 0.35) return;
            this.lastFxAt = now;
            Oh.burstFx({
                path: "particles/econ/items/batrider/crownfall_immortal/batrider_crownfall_immortal__stickynapalm_impact.vpcf",
                pos,
                owner: c,
                radiusCp: 1,
                radius: 300,
                extraPosCps: [2, 3],
            });
        }
        private onTargetSpellDamaged(ev: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || this.splashing || ev === undefined) return;
            const c = this.GetCaster();
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (c === undefined || c.IsNull() || p === undefined || p.IsNull() || !p.IsAlive()) return;
            if (ev.attacker !== c || ev.damage <= 0) return;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && hub.isReflectOrHpLoss(ev.damage_flags)) return;
            if (ev.inflictor !== undefined && !ev.inflictor.IsNull() && ev.inflictor.IsItem()) return;
            if (ev.damage_type !== DamageTypes.MAGICAL) return;

            this.splashing = true;
            const flags = DamageFlag.REFLECTION + DamageFlag.NO_SPELL_AMPLIFICATION;
            const partner = this.linkedPartner;
            if (partner !== undefined && !partner.IsNull() && partner.IsAlive() && !partner.IsInvulnerable()) {
                Oh.dealOverhaulSpellDamage(c, partner, ab, ev.damage * this.linkSplashFrac, DamageTypes.MAGICAL, flags);
            }
            const ep = p.GetAbsOrigin();
            const adj = Oh.queryOverhaulEnemies(c.GetTeamNumber(), ep, this.splashRad, true);
            const adjDmg = ev.damage * this.splashFrac;
            for (let i = 0; i < adj.length; i++) {
                const e = adj[i];
                if (e === undefined || e === p || e === partner || e.IsNull() || !e.IsAlive()) continue;
                if (e.IsInvulnerable() || e.IsMagicImmune()) continue;
                Oh.dealOverhaulSpellDamage(c, e, ab, adjDmg, DamageTypes.MAGICAL, flags);
            }
            this.emitScorchFx(c, ep);
            this.splashing = false;
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || !p.IsAlive() || c === undefined || c.IsNull()) {
                this.Destroy();
                return;
            }
            if (!Oh.isActiveCombatOrFreePractice(c, true) && !Oh.isActiveCombatOrFreePractice(p)) return;
            Oh.dealOverhaulSpellDamage(c, p, ab, this.tickDmg, DamageTypes.MAGICAL);
            this.emitScorchFx(c, p.GetAbsOrigin());
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (S.lassoStates ??= {
                [ModifierState.STUNNED]: true,
                [ModifierState.PROVIDES_VISION]: true,
            });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (S.lassoFuncs ??= [ModifierFunction.TOOLTIP]);
        }
        OnTooltip(): number {
            return this.amount;
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) {
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) hub.unsubscribeMod(this.GetParent(), this);
            }
            super.OnDestroy();
        }
    }
}

registerBatchE2Group1();
registerBatchE2Group2();
registerBatchE2Group3();
registerBatchE2Group4();
