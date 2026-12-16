import { healFromEffect } from "../../shared/health_credit";
import { UnitAmountModifier } from "../../shared/amount_modifier";
import { packNumbers, unpackNumbers } from "../../shared/number_wire";
import { setPfxControlEntHitloc } from "../../modifiers/particle_bindings";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports, `0` `try-finally`, `0` monkey-patches)
 * Strict `4+2` Hero Slot Baking Reworks (`5` Pure-Lua Replacements eliminating twin & D/F sub-buttons):
 *  1. Shadow Fiend (`ot_nevermore_shadowraze`): 3-in-1 Shadowraze (`200/450/700u` cascade, Arcana auto-remap, Necromastery soul scaling, Shard slow + per-cast CDR cap)
 *  2. Jakiro (`ot_jakiro_liquid_fire`): Merged Liquid Fire + Liquid Ice autocast orb (unified single debuff, real attack orb, anti-item/HPLOSS spell-proc, Shard 0 mana & % HP burn)
 *  3. Troll Warlord (`ot_troll_warlord_whirling_axes`): Merged Ranged 5-axe volley + Melee 2-axe swept-arc whirl (stance-free, Scepter dispel + CDR/mana reduction)
 *  4. Naga Siren (`ot_naga_siren_ensnare`): Ensnare + seamless non-channeling horizontal auto-reel (interrupt, GridNav guard, Scepter BKB-pierce + Break + CP3 projectile)
 *  5. Phoenix (`ot_phoenix_sun_ray`): Smooth 30 Hz `BaseModifierMotionHorizontal` gliding Sun Ray (0.5s cancel lock, Shard Supernova cast +20% amp & proper CC cancel)
 */

import {
    BaseAbility,
    BaseModifier,
    BaseModifierMotionHorizontal,
    registerAbility,
    registerModifier,
} from "../../lib/dota_ts_adapter";
import * as Tw from "../../items/ot_timewarped_common";
import * as Oh from "./ot_overhaul_common";

const MOD_FILE = "units/abilities/ot_overhaul_slot_bake.lua";

const SB = {
    sfDebuffFuncs: undefined as ModifierFunction[] | undefined,
    jakDualFuncs: undefined as ModifierFunction[] | undefined,
    jakOrbFuncs: undefined as ModifierFunction[] | undefined,
    trollSlowFuncs: undefined as ModifierFunction[] | undefined,
    trollBlindFuncs: undefined as ModifierFunction[] | undefined,
    nagaRootFuncs: undefined as ModifierFunction[] | undefined,
    nagaRootStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    nagaRootBreakStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    sunRayFuncs: undefined as ModifierFunction[] | undefined,
    sunRayStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    sunRaySlowFuncs: undefined as ModifierFunction[] | undefined,
};

const Int = {
    val(ab: CDOTABaseAbility | undefined, overhaulId: string, key: string, fb: number): number {
        const v = Oh.getOverhaulVal(ab, overhaulId, key);
        if (v !== 0 || Oh.hasOverhaulValKey(overhaulId, key)) return v;
        return fb;
    },

    fxOwner(u: CDOTA_BaseNPC | undefined): CDOTA_BaseNPC | undefined {
        if (u === undefined || u.IsNull()) return undefined;
        return Oh.resolveIllusionOwnerHero(u) ?? u;
    },

    playSfx(soundName: string, emitter: CDOTA_BaseNPC | undefined, minIntervalSec = 0.1, maxPerTick = 3): void {
        if (!Tw.IS_SRV || emitter === undefined || emitter.IsNull()) return;
        const hub = Tw.getItemEventHub();
        if (hub !== undefined) {
            hub.emitCombatSound(soundName, emitter, minIntervalSec, maxPerTick);
        }
    },

    hasScepter(u: CDOTA_BaseNPC | undefined): boolean {
        if (u === undefined || u.IsNull()) return false;
        if (u.HasScepter() || u.HasModifier("modifier_item_ultimate_scepter_consumed")) return true;
        if (!Tw.IS_SRV) return false;
        const anchor = Oh.resolveTangibleAllyAnchor(u);
        return anchor !== u && !anchor.IsNull() && (anchor.HasScepter() || anchor.HasModifier("modifier_item_ultimate_scepter_consumed"));
    },

    hasShard(u: CDOTA_BaseNPC | undefined): boolean {
        if (u === undefined || u.IsNull()) return false;
        if (u.HasModifier("modifier_item_aghanims_shard")) return true;
        if (!Tw.IS_SRV) return false;
        const anchor = Oh.resolveTangibleAllyAnchor(u);
        return anchor !== u && !anchor.IsNull() && anchor.HasModifier("modifier_item_aghanims_shard");
    },

    hasPhoenixSupernova(u: CDOTA_BaseNPC | undefined): boolean {
        if (u === undefined || u.IsNull()) return false;
        return (
            u.HasModifier("modifier_ot_oh_phoenix_solar_corona") ||
            u.HasModifier("modifier_phoenix_supernova_hiding")
        );
    },

    bossSafePctHp(target: CDOTA_BaseNPC, pct: number, bossCapPerSec: number): number {
        const raw = target.GetMaxHealth() * (pct * 0.01);
        if (bossCapPerSec > 0 && Oh.isBossUnit(target)) return math.min(raw, bossCapPerSec);
        return raw;
    },

    angleDiff(target: number, source: number): number {
        let d = target - source;
        while (d > math.pi) d -= 2 * math.pi;
        while (d < -math.pi) d += 2 * math.pi;
        return d;
    },
};

// ============================================================================
// 1. SHADOW FIEND (`CM065`) — `ot_nevermore_shadowraze` (3-in-1 Shadowraze)
// ============================================================================

function registerShadowFiendSlotBake(): void {
    const OID = "nevermore_triple_shadowraze";

    @registerAbility("ot_nevermore_shadowraze")
    class ot_nevermore_shadowraze extends BaseAbility {
        GetAOERadius(): number {
            return Tw.resolveUnitEffectiveRadius(this.GetCaster(), Int.val(this, OID, "shadowraze_radius", 250));
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const cursor = this.GetCursorPosition();
            let dx = cursor.x - origin.x;
            let dy = cursor.y - origin.y;
            const dLen = math.sqrt(dx * dx + dy * dy);
            if (dLen > 10) {
                dx /= dLen;
                dy /= dLen;
            } else {
                const fwd = caster.GetForwardVector();
                dx = fwd.x;
                dy = fwd.y;
            }

            const radius = Tw.resolveUnitEffectiveRadius(caster, Int.val(this, OID, "shadowraze_radius", 250));
            const baseDmg = Int.val(this, OID, "shadowraze_damage", 0);
            const stackDmg = Int.val(this, OID, "stack_bonus_damage", 0);
            const dmgPerSoul = Int.val(this, OID, "damage_per_soul", 0);
            const debuffDur = Int.val(this, OID, "duration", 6.0);
            const stagger = Int.val(this, OID, "stagger_delay", 0.07);
            const hasShard = Int.hasShard(caster);
            const shardSlow = Int.val(this, OID, "shard_move_slow_pct", 12);
            const shardSlowCap = Int.val(this, OID, "shard_slow_cap_pct", 60);
            const shardCdr = Int.val(this, OID, "shard_cdr_per_hero", 2.0);
            const shardMaxCdr = Int.val(this, OID, "shard_max_cdr_per_cast", 4.0);
            const shardCdFloor = Int.val(this, OID, "shard_min_cd_floor", 0.5);

            // Read-only Necromastery soul synergy (zero edits to nevermore_necromastery!)
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const soulMod =
                caster.FindModifierByName("modifier_nevermore_necromastery") ??
                anchor.FindModifierByName("modifier_nevermore_necromastery");
            const souls = soulMod !== undefined && !soulMod.IsNull() ? soulMod.GetStackCount() : 0;
            const soulBonus = souls * dmgPerSoul;

            const dists: readonly number[] = [
                Int.val(this, OID, "range_near", 200),
                Int.val(this, OID, "range_mid", 450),
                Int.val(this, OID, "range_far", 700),
            ];
            const hitHeroes: Record<number, true | undefined> = {};
            const cdrState = { applied: 0 };
            const epoch = Tw.itemRoundEpoch();

            for (let k = 0; k < dists.length; k++) {
                const pt = Vector(origin.x + dx * dists[k], origin.y + dy * dists[k], origin.z);
                if (k === 0) {
                    detonateRazeCircle(
                        caster, this, pt, radius, baseDmg, stackDmg, soulBonus, debuffDur,
                        hasShard, shardSlow, shardSlowCap, shardCdr, shardMaxCdr, shardCdFloor, hitHeroes, cdrState,
                    );
                } else {
                    const abRef = this;
                    Oh.scheduleOverhaulTimer(stagger * k, () => {
                        if (epoch !== Tw.itemRoundEpoch() || caster.IsNull() || abRef.IsNull()) return undefined;
                        detonateRazeCircle(
                            caster, abRef, pt, radius, baseDmg, stackDmg, soulBonus, debuffDur,
                            hasShard, shardSlow, shardSlowCap, shardCdr, shardMaxCdr, shardCdFloor, hitHeroes, cdrState,
                        );
                        return undefined;
                    });
                }
            }
        }
    }

    const detonateRazeCircle = (
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility,
        center: Vector,
        radius: number,
        baseDmg: number,
        stackDmg: number,
        soulBonus: number,
        debuffDur: number,
        hasShard: boolean,
        shardSlow: number,
        shardSlowCap: number,
        shardCdrPerHero: number,
        shardMaxCdr: number,
        shardCdFloor: number,
        hitHeroes: Record<number, true | undefined>,
        cdrState: { applied: number },
    ): void => {
        if (caster.IsNull() || ab.IsNull()) return;
        const ground = GetGroundPosition(center, caster);
        const ownerFx = Int.fxOwner(caster);
        Oh.burstFx({
            path: "particles/units/heroes/hero_nevermore/nevermore_shadowraze.vpcf",
            pos: ground,
            radiusCp: 1,
            radius,
            extraPosCps: [3],
            owner: ownerFx,
            hero: "npc_dota_hero_nevermore",
        });
        EmitSoundOnLocationWithCaster(ground, "Hero_Nevermore.Shadowraze", caster);

        const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), ground, radius, true);
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsMagicImmune() || e.IsInvulnerable()) continue;
            const prevMod = e.FindModifierByName("modifier_ot_oh_sf_shadowraze_debuff");
            const priorStacks = prevMod !== undefined && !prevMod.IsNull() ? prevMod.GetStackCount() : 0;
            const totalDmg = baseDmg + priorStacks * stackDmg + soulBonus;
            Oh.dealOverhaulSpellDamage(caster, e, ab, totalDmg, DamageTypes.MAGICAL);
            if (caster.IsNull() || ab.IsNull()) return;

            if (!e.IsNull() && e.IsAlive()) {
                e.AddNewModifier(caster, ab, "modifier_ot_oh_sf_shadowraze_debuff", {
                    duration: Tw.scaleEnemyDebuffDur(caster, e, debuffDur),
                    slow: hasShard ? shardSlow : 0,
                    cap: shardSlowCap,
                });
                const newStacks = priorStacks + 1;
                if (newStacks === 2) {
                    Oh.burstFx({
                        path: "particles/econ/items/shadow_fiend/sf_desolation/sf_base_attack_desolation_explosion.vpcf",
                        ent: e,
                        pos: e.GetAbsOrigin(),
                        extraPosCps: [3],
                        owner: ownerFx,
                    });
                } else if (newStacks >= 3) {
                    Oh.burstFx({
                        path: "particles/econ/items/shadow_fiend/sf_desolation/sf_desolation_scratch.vpcf",
                        ent: e,
                        pos: e.GetAbsOrigin(),
                        extraPosCps: [1, 9],
                        owner: ownerFx,
                    });
                }
            }

            if (hasShard && shardCdrPerHero > 0 && !e.IsNull() && Oh.countsAsHeroForOverhaul(e, 1)) {
                const eIdx = Oh.entIdxOf(e);
                if (eIdx >= 0 && hitHeroes[eIdx] !== true && cdrState.applied < shardMaxCdr) {
                    hitHeroes[eIdx] = true;
                    const grant = math.min(shardCdrPerHero, shardMaxCdr - cdrState.applied);
                    cdrState.applied += grant;
                    const rem = ab.GetCooldownTimeRemaining();
                    if (rem > 0.1) {
                        ab.EndCooldown();
                        const nextCd = math.max(shardCdFloor, rem - grant);
                        ab.StartCooldown(nextCd);
                    }
                }
            }
        }
    };

    @registerModifier(MOD_FILE, "modifier_ot_oh_sf_shadowraze_debuff")
    class modifier_ot_oh_sf_shadowraze_debuff extends BaseModifier {
        private slowPerStack = 0;
        private slowCap = 60;
        private readonly txScratch: { sp: number; cap: number } = { sp: 0, cap: 60 };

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
            return "nevermore_shadowraze1";
        }
        OnCreated(params?: { slow?: number; cap?: number }): void {
            if (!Tw.IS_SRV) return;
            this.SetHasCustomTransmitterData(true);
            const ab = this.GetAbility();
            const resolvedSlow =
                params?.slow !== undefined
                    ? params.slow
                    : Int.hasShard(this.GetCaster())
                      ? Int.val(ab, OID, "shard_move_slow_pct", 12)
                      : 0;
            this.slowPerStack = math.max(0, resolvedSlow);
            this.slowCap = math.max(10, params?.cap ?? Int.val(ab, OID, "shard_slow_cap_pct", 60));
            this.SetStackCount(1);
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const debuffFx = Oh.createSpellParticle(
                    "particles/units/heroes/hero_nevermore/nevermore_shadowraze_debuff.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(debuffFx, 3, p);
                this.AddParticle(debuffFx, false, false, -1, false, false);
            }
            this.SendBuffRefreshToClients();
        }
        OnRefresh(params?: { slow?: number; cap?: number }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            const resolvedSlow =
                params?.slow !== undefined
                    ? params.slow
                    : Int.hasShard(this.GetCaster())
                      ? Int.val(ab, OID, "shard_move_slow_pct", 12)
                      : 0;
            const nextSlow = math.max(0, resolvedSlow);
            if (nextSlow > this.slowPerStack) {
                this.slowPerStack = nextSlow;
            }
            if (params?.cap !== undefined && params.cap > this.slowCap) {
                this.slowCap = params.cap;
            }
            this.IncrementStackCount();
            this.SendBuffRefreshToClients();
        }
        AddCustomTransmitterData(): { sp: number; cap: number } {
            this.txScratch.sp = this.slowPerStack;
            this.txScratch.cap = this.slowCap;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data?: { sp?: number; cap?: number }): void {
            const u = unpackNumbers(data);
            if (u?.sp !== undefined) this.slowPerStack = u.sp;
            if (u?.cap !== undefined) this.slowCap = u.cap;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (SB.sfDebuffFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            if (this.slowPerStack <= 0) return 0;
            return -math.min(this.slowCap, this.slowPerStack * this.GetStackCount());
        }
        OnTooltip(): number {
            return this.GetStackCount();
        }
    }
}

// ============================================================================
// 2. JAKIRO (`CM033`) — `ot_jakiro_liquid_fire` (Merged Liquid Fire + Liquid Ice)
// ============================================================================

function registerJakiroSlotBake(): void {
    const OID = "jakiro_liquid_dual";

    interface JakiroOrbModApi extends CDOTA_Buff {
        queuePrepaidManual(target?: CDOTA_BaseNPC): void;
        clearPrepaidManual(): void;
    }

    @registerAbility("ot_jakiro_liquid_fire")
    class ot_jakiro_liquid_fire extends BaseAbility {
        GetAOERadius(): number {
            return Tw.resolveUnitEffectiveRadius(this.GetCaster(), Int.val(this, OID, "radius", 300));
        }
        GetManaCost(level: number): number {
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && Int.hasShard(caster)) return 0;
            return super.GetManaCost(level);
        }
        GetCooldown(level: number): number {
            const baseCd = super.GetCooldown(level);
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && Int.hasShard(caster)) {
                const floor = Int.val(this, OID, "shard_cd_floor", 1.5);
                return math.max(floor, baseCd - Int.val(this, OID, "shard_cd_reduction", 1.5));
            }
            return baseCd;
        }
        GetIntrinsicModifierName(): string {
            return "modifier_ot_oh_jakiro_liquid_orb";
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
            if (target.IsMagicImmune() && !target.IsBuilding()) return;
            if (target.TriggerSpellAbsorb(this)) return;
            const orb = caster.FindModifierByName("modifier_ot_oh_jakiro_liquid_orb") as JakiroOrbModApi | undefined;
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
            triggerJakiroLiquidPayload(caster, this, target);
        }
    }

    const triggerJakiroLiquidPayload = (caster: CDOTA_BaseNPC, ab: CDOTABaseAbility, target: CDOTA_BaseNPC): void => {
        if (caster.IsNull() || ab.IsNull() || target.IsNull() || !target.IsAlive()) return;
        const center = target.GetAbsOrigin();
        const radius = Tw.resolveUnitEffectiveRadius(caster, Int.val(ab, OID, "radius", 300));
        const dur = Int.val(ab, OID, "duration", 5.0);
        const asSlow = Int.val(ab, OID, "slow_attack_speed_pct", 40);
        const msSlow = Int.val(ab, OID, "movement_slow", 20);
        const fireDps = Int.val(ab, OID, "fire_damage", 0);
        const iceDps = Int.val(ab, OID, "ice_damage", 0);
        const bonusSpell = Int.val(ab, OID, "bonus_instance_damage", 0);
        const bldgPct = Int.val(ab, OID, "building_dmg_pct", 75);
        const hasShard = Int.hasShard(caster);
        const shardPctHp = hasShard ? Int.val(ab, OID, "shard_pct_health_damage", 3.5) : 0;
        const bossCapDps = Int.val(ab, OID, "boss_max_hp_dps_cap", 0);

        const ownerFx = Int.fxOwner(caster);
        Oh.burstFx({
            path: "particles/econ/items/jakiro/jakiro_ti10_immortal/jakiro_ti10_macropyre_projectile_flame.vpcf",
            pos: center,
            extraPosCps: [1, 3, 4],
            owner: ownerFx,
        });
        Oh.burstFx({
            path: "particles/econ/items/jakiro/jakiro_ti7_immortal_head/jakiro_ti7_immortal_head_ice_path_flash.vpcf",
            pos: center,
            owner: ownerFx,
        });
        Int.playSfx("Hero_Jakiro.LiquidFire", target, 0.1, 3);
        Int.playSfx("Hero_Jakiro.LiquidFrost", target, 0.1, 3);

        const enemies = FindUnitsInRadius(
            caster.GetTeamNumber(),
            center,
            undefined,
            radius,
            UnitTargetTeam.ENEMY,
            UnitTargetType.HERO + UnitTargetType.BASIC + UnitTargetType.BUILDING,
            UnitTargetFlags.MAGIC_IMMUNE_ENEMIES,
            FindOrder.ANY,
            false,
        );
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            if (e === undefined || e.IsNull() || !e.IsAlive() || (e.IsMagicImmune() && !e.IsBuilding())) continue;
            const effDur = Tw.scaleEnemyDebuffDur(caster, e, dur);
            e.AddNewModifier(caster, ab, "modifier_ot_oh_jakiro_liquid_fire_debuff", {
                duration: effDur,
                as: asSlow,
                ms: msSlow,
                fdps: fireDps,
                idps: iceDps,
                pct: shardPctHp,
                bp: bldgPct,
                cap: bossCapDps,
                bonus: bonusSpell,
            });
        }
    };

    /** Unified Liquid Fire + Liquid Ice debuff (single 0.5s think timer, building-safe, Item-Potency isolated). */
    @registerModifier(MOD_FILE, "modifier_ot_oh_jakiro_liquid_fire_debuff")
    class modifier_ot_oh_jakiro_liquid_fire_debuff extends BaseModifier {
        public amount = 0;
        private asSlow = 0;
        private msSlow = 0;
        private fireDps = 0;
        private iceDps = 0;
        private pctHpDps = 0;
        private bldgPct = 75;
        private bossCapDps = 0;
        private bonusPerSpell = 0;
        private isBuildingTarget = false;
        private inBonusProc = false;
        private readonly txScratch: { as: number; ms: number; b: number } = { as: 0, ms: 0, b: 0 };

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
            return "jakiro_liquid_fire";
        }
        GetEffectName(): string {
            return "particles/econ/items/jakiro/jakiro_ancestral_heritage/jakiro_ancestral_heritage_back_fire_4v_beam_fire.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        private readParams(
            params: { as?: number; ms?: number; fdps?: number; idps?: number; pct?: number; bp?: number; cap?: number; bonus?: number } | undefined,
            isRefresh: boolean,
        ): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            const nAs = params?.as ?? Int.val(ab, OID, "slow_attack_speed_pct", 40);
            const nMs = params?.ms ?? Int.val(ab, OID, "movement_slow", 20);
            const nFire = params?.fdps ?? Int.val(ab, OID, "fire_damage", 0);
            const nIce = params?.idps ?? Int.val(ab, OID, "ice_damage", 0);
            const nPct = params?.pct ?? 0;
            const nBp = params?.bp ?? Int.val(ab, OID, "building_dmg_pct", 75);
            const nCap = params?.cap ?? Int.val(ab, OID, "boss_max_hp_dps_cap", 0);
            const nBonus = params?.bonus ?? Int.val(ab, OID, "bonus_instance_damage", 0);
            if (isRefresh) {
                this.asSlow = math.max(this.asSlow, nAs);
                this.msSlow = math.max(this.msSlow, nMs);
                this.fireDps = math.max(this.fireDps, nFire);
                this.iceDps = math.max(this.iceDps, nIce);
                this.pctHpDps = math.max(this.pctHpDps, nPct);
                this.bldgPct = math.max(this.bldgPct, nBp);
                this.bossCapDps = math.max(this.bossCapDps, nCap);
                this.bonusPerSpell = math.max(this.bonusPerSpell, nBonus);
            } else {
                this.asSlow = nAs;
                this.msSlow = nMs;
                this.fireDps = nFire;
                this.iceDps = nIce;
                this.pctHpDps = nPct;
                this.bldgPct = nBp;
                this.bossCapDps = nCap;
                this.bonusPerSpell = nBonus;
            }
            this.amount = this.asSlow;
            this.SendBuffRefreshToClients();
        }
        OnCreated(params?: { as?: number; ms?: number; fdps?: number; idps?: number; pct?: number; bp?: number; cap?: number; bonus?: number }): void {
            if (!Tw.IS_SRV) return;
            this.SetHasCustomTransmitterData(true);
            const p = this.GetParent();
            this.isBuildingTarget = p !== undefined && !p.IsNull() && p.IsBuilding();
            this.readParams(params, false);
            if (p !== undefined && !p.IsNull() && !this.isBuildingTarget) {
                const frostFx = Oh.createSpellParticle(
                    "particles/econ/items/jakiro/jakiro_ti8_immortal_head/jakiro_ti8_dual_breath_fire_split.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                const pp = p.GetAbsOrigin();
                setPfxControlEntHitloc(frostFx, 3, p);
                ParticleManager.SetParticleControl(frostFx, 4, pp);
                ParticleManager.SetParticleControl(frostFx, 5, pp);
                ParticleManager.SetParticleControl(frostFx, 6, pp);
                this.AddParticle(frostFx, false, false, -1, false, false);
            }
            this.StartIntervalThink(0.5);
        }
        OnRefresh(params?: { as?: number; ms?: number; fdps?: number; idps?: number; pct?: number; bp?: number; cap?: number; bonus?: number }): void {
            if (!Tw.IS_SRV) return;
            this.readParams(params, true);
        }
        AddCustomTransmitterData(): { as: number; ms: number; b: number } {
            this.txScratch.as = this.asSlow;
            this.txScratch.ms = this.msSlow;
            this.txScratch.b = this.isBuildingTarget ? 1 : 0;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data?: { as?: number; ms?: number; b?: number }): void {
            const u = unpackNumbers(data);
            if (u?.as !== undefined) {
                this.asSlow = u.as;
                this.amount = u.as;
            }
            if (u?.ms !== undefined) this.msSlow = u.ms;
            if (u?.b !== undefined) this.isBuildingTarget = u.b === 1;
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
            let tick = this.fireDps * 0.5;
            if (this.isBuildingTarget) {
                tick *= this.bldgPct * 0.01;
            } else {
                tick += this.iceDps * 0.5;
                if (this.pctHpDps > 0) {
                    tick += Int.bossSafePctHp(p, this.pctHpDps, this.bossCapDps) * 0.5;
                }
            }
            if (tick > 0) {
                Oh.dealOverhaulSpellDamage(c, p, ab, tick, DamageTypes.MAGICAL);
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (SB.jakDualFuncs ??= [
                ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.ON_TAKEDAMAGE,
                ModifierFunction.TOOLTIP,
                ModifierFunction.TOOLTIP2,
            ]);
        }
        GetModifierAttackSpeedBonus_Constant(): number {
            return -this.asSlow;
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return this.isBuildingTarget ? 0 : -this.msSlow;
        }
        OnTakeDamage(params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || this.inBonusProc || this.isBuildingTarget || this.bonusPerSpell <= 0) return;
            const p = this.GetParent();
            if (params.unit !== p || params.attacker === p || p === undefined || p.IsNull() || !p.IsAlive()) return;
            if (params.attacker === undefined || params.attacker.IsNull() || params.attacker.GetTeamNumber() === p.GetTeamNumber()) return;
            if (((params.damage_flags ?? 0) & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0) return;
            const inflictor = params.inflictor;
            const myAb = this.GetAbility();
            if (inflictor === undefined || inflictor.IsNull() || inflictor === myAb || inflictor.IsItem()) return;
            if (params.damage <= 0) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            this.inBonusProc = true;
            ApplyDamage({
                victim: p,
                attacker: caster,
                ability: myAb,
                damage: this.bonusPerSpell,
                damage_type: DamageTypes.MAGICAL,
                damage_flags: DamageFlag.REFLECTION | DamageFlag.NO_SPELL_AMPLIFICATION,
            });
            this.inBonusProc = false;
        }
        OnTooltip(): number {
            return this.asSlow;
        }
        OnTooltip2(): number {
            return this.isBuildingTarget ? 0 : this.msSlow;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_jakiro_liquid_orb")
    class modifier_ot_oh_jakiro_liquid_orb extends BaseModifier implements JakiroOrbModApi {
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
        private shouldProcOrb(parent: CDOTA_BaseNPC, target: CDOTA_BaseNPC | undefined, ab: CDOTABaseAbility | undefined): 0 | 1 | 2 {
            if (ab === undefined || ab.IsNull() || ab.GetLevel() <= 0 || !ab.IsActivated()) return 0;
            if (parent.IsSilenced() || parent.IsIllusion()) return 0;
            if (target === undefined || target.IsNull() || !target.IsAlive() || target.GetTeamNumber() === parent.GetTeamNumber()) return 0;
            if (target.IsMagicImmune() && !target.IsBuilding()) return 0;
            if (this.prepaidQueued && (this.prepaidTarget === undefined || this.prepaidTarget === target)) {
                return 2;
            }
            if (!ab.IsCooldownReady() || !ab.IsOwnersManaEnough()) return 0;
            const manualMatch =
                this.manualQueued && (this.manualTarget === undefined || this.manualTarget === target);
            return manualMatch || ab.GetAutoCastState() ? 1 : 0;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (SB.jakOrbFuncs ??= [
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
            const ab = this.GetAbility();
            if (mode === 1) {
                if (ab === undefined || ab.IsNull() || !ab.IsCooldownReady() || !ab.IsOwnersManaEnough()) {
                    delete this.recordIds[params.record];
                    return;
                }
                ab.UseResources(true, false, false, true);
            }
            Oh.burstFx({
                path: "particles/econ/items/jakiro/jakiro_ti8_immortal_head/jakiro_ti8_dual_breath_ice_launch_mouth.vpcf",
                ent: p,
                pos: p.GetAbsOrigin(),
                extraPosCps: [1, 9],
                owner: Int.fxOwner(p),
            });
        }
        OnAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (params.attacker !== p || this.recordIds[params.record] === undefined) return;
            delete this.recordIds[params.record];
            const ab = this.GetAbility();
            if (p !== undefined && !p.IsNull() && ab !== undefined && !ab.IsNull() && params.target !== undefined) {
                triggerJakiroLiquidPayload(p, ab, params.target);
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
// 3. TROLL WARLORD (`CM104`) — `ot_troll_warlord_whirling_axes` (Merged Ranged + Melee)
// ============================================================================

function registerTrollWarlordSlotBake(): void {
    const OID = "troll_warlord_whirling_axes_merged";

    @registerAbility("ot_troll_warlord_whirling_axes")
    class ot_troll_warlord_whirling_axes extends BaseAbility {
        GetCooldown(level: number): number {
            const baseCd = super.GetCooldown(level);
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && Int.hasScepter(caster)) {
                const floor = Int.val(this, OID, "scepter_cd_floor", 2.0);
                return math.max(floor, baseCd - Int.val(this, OID, "scepter_cd_reduction", 5.0));
            }
            return baseCd;
        }
        GetManaCost(level: number): number {
            const baseMana = super.GetManaCost(level);
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && Int.hasScepter(caster)) {
                return math.max(0, baseMana - math.max(0, Int.val(this, OID, "scepter_mana_reduction", 0)));
            }
            return baseMana;
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = target !== undefined && !target.IsNull() ? target.GetAbsOrigin() : this.GetCursorPosition();
            let dx = cursor.x - origin.x;
            let dy = cursor.y - origin.y;
            const dLen = math.sqrt(dx * dx + dy * dy);
            if (dLen > 10) {
                dx /= dLen;
                dy /= dLen;
            } else {
                const fwd = caster.GetForwardVector();
                dx = fwd.x;
                dy = fwd.y;
            }

            const hasScepter = Int.hasScepter(caster);
            if (hasScepter) {
                caster.Purge(false, true, false, false, false);
            }

            // (a) Ranged 5-axe cone volley
            const rangedDmg = Int.val(this, OID, "axe_damage", 0);
            const axeRange = Int.val(this, OID, "axe_range", 950);
            const axeSpeed = Int.val(this, OID, "axe_speed", 1500);
            const axeWidth = Tw.resolveUnitEffectiveRadius(caster, Int.val(this, OID, "axe_width", 100));
            const axeCount = math.max(1, math.floor(Int.val(this, OID, "axe_count", 5)));
            const spreadDeg = Int.val(this, OID, "axe_spread", 25);
            const slowPct = Int.val(this, OID, "movement_speed", 40);
            const slowDur = Int.val(this, OID, "axe_slow_duration", 3.0);
            const baseAngle = math.atan2(dy, dx);
            const spreadRad = (spreadDeg * math.pi) / 180;
            const rangedHit: Record<number, true | undefined> = {};
            const fxBudget = { count: 0 };
            const abRef = this;

            Int.playSfx("Hero_TrollWarlord.WhirlingAxes.Ranged", caster, 0.1, 3);
            for (let i = 0; i < axeCount; i++) {
                const frac = axeCount > 1 ? i / (axeCount - 1) - 0.5 : 0;
                const ang = baseAngle + frac * spreadRad;
                Oh.launchOverhaulLinearProj({
                    caster,
                    ability: this,
                    effectName: "particles/econ/items/troll_warlord/troll_ti10_shoulder/troll_ti10_whirling_axe_ranged_fire.vpcf",
                    origin: Vector(origin.x, origin.y, origin.z + 64),
                    dirX: math.cos(ang),
                    dirY: math.sin(ang),
                    distance: axeRange,
                    speed: axeSpeed,
                    startWidth: axeWidth,
                    dmg: rangedDmg,
                    dmgType: DamageTypes.MAGICAL,
                    onHit: (hitUnit) => {
                        if (caster.IsNull() || abRef.IsNull()) return false;
                        if (hitUnit === undefined || hitUnit.IsNull() || !hitUnit.IsAlive() || hitUnit.IsMagicImmune()) return false;
                        const hIdx = Oh.entIdxOf(hitUnit);
                        if (hIdx < 0 || rangedHit[hIdx] === true) return false;
                        rangedHit[hIdx] = true;
                        if (hasScepter) {
                            hitUnit.Purge(true, false, false, false, false);
                        }
                        if (Tw.allowImpactFx(fxBudget.count)) {
                            fxBudget.count += 1;
                            Oh.burstFx({
                                path: "particles/econ/items/troll_warlord/troll_warlord_ti7_axe/troll_ti7_axe_bash_impact_burst.vpcf",
                                ent: hitUnit,
                                pos: hitUnit.GetAbsOrigin(),
                                cp1Hitloc: hitUnit,
                                extraPosCps: [3],
                                owner: Int.fxOwner(caster),
                            });
                        }
                        Oh.dealOverhaulSpellDamage(caster, hitUnit, abRef, rangedDmg, DamageTypes.MAGICAL);
                        if (!hitUnit.IsNull() && hitUnit.IsAlive()) {
                            hitUnit.AddNewModifier(caster, abRef, "modifier_ot_oh_troll_axe_slow", {
                                duration: Tw.scaleEnemyDebuffDur(caster, hitUnit, slowDur),
                                slow: slowPct,
                            });
                        }
                        return false;
                    },
                });
            }

            // (b) Melee 2-axe orbit whirl
            const whirlDur = Int.val(this, OID, "whirl_duration", 3.0);
            Int.playSfx("Hero_TrollWarlord.WhirlingAxes.Melee", caster, 0.1, 3);
            caster.AddNewModifier(caster, this, "modifier_ot_oh_troll_melee_whirl", {
                duration: whirlDur,
                dmg: Int.val(this, OID, "melee_damage", 0),
                rad: Tw.resolveUnitEffectiveRadius(caster, Int.val(this, OID, "hit_radius", 110)),
                mr: Tw.resolveUnitEffectiveRadius(caster, Int.val(this, OID, "max_range", 450)),
                bp: Int.val(this, OID, "blind_pct", 60),
                bd: Int.val(this, OID, "blind_duration", 5.0),
                sc: hasScepter ? 1 : 0,
                dur: whirlDur,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_troll_axe_slow")
    class modifier_ot_oh_troll_axe_slow extends UnitAmountModifier {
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
            return "troll_warlord_whirling_axes_ranged";
        }
        OnCreated(params?: { slow?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.setAmount(params?.slow ?? Int.val(this.GetAbility(), OID, "movement_speed", 40));
        }
        OnRefresh(params?: { slow?: number }): void {
            if (!Tw.IS_SRV) return;
            this.setAmount(math.max(this.amount, params?.slow ?? Int.val(this.GetAbility(), OID, "movement_speed", 40)));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (SB.trollSlowFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_troll_axe_blind")
    class modifier_ot_oh_troll_axe_blind extends UnitAmountModifier {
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
            return "troll_warlord_whirling_axes_melee";
        }
        OnCreated(params?: { blind?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.setAmount(params?.blind ?? Int.val(this.GetAbility(), OID, "blind_pct", 60));
        }
        OnRefresh(params?: { blind?: number }): void {
            if (!Tw.IS_SRV) return;
            this.setAmount(math.max(this.amount, params?.blind ?? Int.val(this.GetAbility(), OID, "blind_pct", 60)));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (SB.trollBlindFuncs ??= [ModifierFunction.MISS_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierMiss_Percentage(): number {
            return this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_troll_melee_whirl")
    class modifier_ot_oh_troll_melee_whirl extends BaseModifier {
        private damage = 0;
        private maxRange = 450;
        private hitRadius = 110;
        private blindPct = 60;
        private blindDur = 5.0;
        private hasScepter = false;
        private elapsed = 0;
        private totalDur = 3.0;
        private angle = 0;
        private lastCheckAngle = 0;
        private lastCheckOrbitR = 0;
        private tickCount = 0;
        private hitTargets: Record<number, true | undefined> = {};
        private axeFxA?: ParticleID;
        private axeFxB?: ParticleID;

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
            return "troll_warlord_whirling_axes_melee";
        }
        private cleanupFx(): void {
            if (this.axeFxA !== undefined) {
                ParticleManager.DestroyParticle(this.axeFxA, false);
                ParticleManager.ReleaseParticleIndex(this.axeFxA);
                this.axeFxA = undefined;
            }
            if (this.axeFxB !== undefined) {
                ParticleManager.DestroyParticle(this.axeFxB, false);
                ParticleManager.ReleaseParticleIndex(this.axeFxB);
                this.axeFxB = undefined;
            }
        }
        private bindAxeCps(fx: ParticleID, origin: Vector, axePos: Vector): void {
            ParticleManager.SetParticleControl(fx, 0, origin);
            ParticleManager.SetParticleControl(fx, 1, axePos);
            ParticleManager.SetParticleControl(fx, 3, axePos);
            ParticleManager.SetParticleControl(fx, 4, Vector(this.totalDur, 0, 0));
            ParticleManager.SetParticleControl(fx, 7, axePos);
            ParticleManager.SetParticleControl(fx, 9, Vector(this.hitRadius, 0, 0));
        }
        OnCreated(params?: { dmg?: number; rad?: number; mr?: number; bp?: number; bd?: number; sc?: number; dur?: number }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.damage = params?.dmg ?? Int.val(ab, OID, "melee_damage", 0);
            this.hitRadius = params?.rad ?? Int.val(ab, OID, "hit_radius", 110);
            this.maxRange = params?.mr ?? Int.val(ab, OID, "max_range", 450);
            this.blindPct = params?.bp ?? Int.val(ab, OID, "blind_pct", 60);
            this.blindDur = params?.bd ?? Int.val(ab, OID, "blind_duration", 5.0);
            this.hasScepter = (params?.sc ?? 0) === 1;
            this.totalDur = math.max(0.5, params?.dur ?? Int.val(ab, OID, "whirl_duration", 3.0));
            this.elapsed = 0;
            this.angle = 0;
            this.lastCheckAngle = 0;
            this.lastCheckOrbitR = 0;
            this.tickCount = 0;
            this.hitTargets = {};

            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const zPos = Vector(pos.x, pos.y, pos.z + 70);
                const ownerFx = Int.fxOwner(p);
                this.axeFxA = Oh.createSpellParticle(
                    "particles/units/heroes/hero_troll_warlord/troll_warlord_whirling_axe_melee.vpcf",
                    ParticleAttachment.WORLDORIGIN,
                    ownerFx,
                );
                this.axeFxB = Oh.createSpellParticle(
                    "particles/units/heroes/hero_troll_warlord/troll_warlord_whirling_axe_melee.vpcf",
                    ParticleAttachment.WORLDORIGIN,
                    ownerFx,
                );
                this.bindAxeCps(this.axeFxA, pos, zPos);
                this.bindAxeCps(this.axeFxB, pos, zPos);
            }
            this.StartIntervalThink(0.05);
        }
        OnRefresh(params?: { dmg?: number; rad?: number; mr?: number; bp?: number; bd?: number; sc?: number; dur?: number }): void {
            if (!Tw.IS_SRV) return;
            this.cleanupFx();
            this.OnCreated(params);
        }
        private angleInSweptArc(enemyAng: number, startAng: number, sweepRad: number, padRad: number): boolean {
            const rel = Int.angleDiff(enemyAng, startAng);
            if (rel >= -padRad && rel <= sweepRad + padRad) return true;
            const relOpp = Int.angleDiff(enemyAng, startAng + math.pi);
            return relOpp >= -padRad && relOpp <= sweepRad + padRad;
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || !p.IsAlive() || !Oh.isActiveCombatOrFreePractice(p)) {
                this.Destroy();
                return;
            }
            const dt = 0.05;
            this.elapsed += dt;
            this.angle += 0.275;
            const frac = math.min(1.0, this.elapsed / this.totalDur);
            const orbitR = math.sin(frac * math.pi) * this.maxRange;
            const pos = p.GetAbsOrigin();
            const z = pos.z + 70;
            const cosA = math.cos(this.angle);
            const sinA = math.sin(this.angle);
            const ax1 = Vector(pos.x + cosA * orbitR, pos.y + sinA * orbitR, z);
            const ax2 = Vector(pos.x - cosA * orbitR, pos.y - sinA * orbitR, z);

            if (this.axeFxA !== undefined) {
                ParticleManager.SetParticleControl(this.axeFxA, 0, pos);
                ParticleManager.SetParticleControl(this.axeFxA, 1, ax1);
                ParticleManager.SetParticleControl(this.axeFxA, 3, ax1);
                ParticleManager.SetParticleControl(this.axeFxA, 7, ax1);
            }
            if (this.axeFxB !== undefined) {
                ParticleManager.SetParticleControl(this.axeFxB, 0, pos);
                ParticleManager.SetParticleControl(this.axeFxB, 1, ax2);
                ParticleManager.SetParticleControl(this.axeFxB, 3, ax2);
                ParticleManager.SetParticleControl(this.axeFxB, 7, ax2);
            }

            this.tickCount += 1;
            if ((this.tickCount & 1) !== 0) return;

            // Single caster-centered spatial query per 0.1s with swept radial-band + angular-arc check (0 gap skipping, 50% fewer queries).
            const rMin = math.max(0, math.min(this.lastCheckOrbitR, orbitR) - this.hitRadius);
            const rMax = math.max(this.lastCheckOrbitR, orbitR) + this.hitRadius;
            const sweepRad = math.max(0.05, this.angle - this.lastCheckAngle);
            const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), pos, rMax, true);
            const ownerFx = Int.fxOwner(p);
            let fxHits = 0;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsMagicImmune()) continue;
                const eIdx = Oh.entIdxOf(e);
                if (eIdx < 0 || this.hitTargets[eIdx] === true) continue;
                const ep = e.GetAbsOrigin();
                const edx = ep.x - pos.x;
                const edy = ep.y - pos.y;
                const dist = math.sqrt(edx * edx + edy * edy);
                if (dist < rMin || dist > rMax) continue;
                const pad = math.atan2(this.hitRadius, math.max(30, dist));
                if (dist > this.hitRadius && !this.angleInSweptArc(math.atan2(edy, edx), this.lastCheckAngle, sweepRad, pad)) {
                    continue;
                }
                this.hitTargets[eIdx] = true;
                if (this.hasScepter) {
                    e.Purge(true, false, false, false, false);
                }
                if (Tw.allowImpactFx(fxHits)) {
                    fxHits += 1;
                    Oh.burstFx({
                        path: "particles/econ/items/troll_warlord/troll_warlord_ti7_axe/troll_ti7_axe_bash_impact_burst.vpcf",
                        ent: e,
                        pos: ep,
                        cp1Hitloc: e,
                        extraPosCps: [3],
                        owner: ownerFx,
                    });
                }
                Oh.dealOverhaulSpellDamage(p, e, ab, this.damage, DamageTypes.MAGICAL);
                if (p.IsNull() || this.IsNull()) return;
                if (!e.IsNull() && e.IsAlive()) {
                    e.AddNewModifier(p, ab, "modifier_ot_oh_troll_axe_blind", {
                        duration: Tw.scaleEnemyDebuffDur(p, e, this.blindDur),
                        blind: this.blindPct,
                    });
                }
            }
            this.lastCheckAngle = this.angle;
            this.lastCheckOrbitR = orbitR;
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            this.cleanupFx();
        }
    }
}

// ============================================================================
// 4. NAGA SIREN (`CM112`) — `ot_naga_siren_ensnare` (Ensnare + Auto-Reel)
// ============================================================================

function registerNagaSirenSlotBake(): void {
    const OID = "naga_siren_ensnare_reel";

    @registerAbility("ot_naga_siren_ensnare")
    class ot_naga_siren_ensnare extends BaseAbility {
        GetCastRange(location: Vector, target: CDOTA_BaseNPC | undefined): number {
            const baseR = super.GetCastRange(location, target);
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && Int.hasScepter(caster)) {
                return math.floor(baseR * Int.val(this, OID, "scepter_cast_range_mult", 1.5));
            }
            return baseR;
        }
        GetAbilityTargetFlags(): UnitTargetFlags {
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && Int.hasScepter(caster)) {
                return UnitTargetFlags.MAGIC_IMMUNE_ENEMIES;
            }
            return UnitTargetFlags.NONE;
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            const target = this.GetCursorTarget();
            if (caster === undefined || caster.IsNull() || target === undefined || target.IsNull() || !target.IsAlive()) return;
            const hasScepter = Int.hasScepter(caster);
            const speedMult = hasScepter ? Int.val(this, OID, "scepter_speed_mult", 1.6) : 1.0;
            const speed = Int.val(this, OID, "net_speed", 1500) * speedMult;
            Int.playSfx("Hero_NagaSiren.Ensnare.Cast", caster, 0.1, 3);
            ProjectileManager.CreateTrackingProjectile({
                Target: target,
                Source: caster,
                Ability: this,
                EffectName: Oh.spellParticle("particles/econ/events/fall_2022/fall_2022_emblem_effect_loadout_device_dry_ice.vpcf"),
                iMoveSpeed: speed,
                bDodgeable: true,
                bVisibleToEnemies: true,
                bProvidesVision: false,
                ExtraData: { sc: hasScepter ? 1 : 0 },
            });
        }
        OnProjectileHit_ExtraData(
            target: CDOTA_BaseNPC | undefined,
            _location: Vector,
            extraData: { sc?: number },
        ): boolean {
            if (!Tw.IS_SRV || target === undefined || target.IsNull() || !target.IsAlive()) return true;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return true;
            const hasScepter = extraData?.sc === 1 || Int.hasScepter(caster);
            if (!hasScepter && target.IsMagicImmune()) return true;
            if (target.TriggerSpellAbsorb(this)) return true;

            const dur = Int.val(this, OID, "duration", 3.5);
            const pull = Int.val(this, OID, "pull_strength", 200);
            const minD = Int.val(this, OID, "min_pull_distance", 100);
            const maxD = Int.val(this, OID, "reel_radius", 1600);
            target.Interrupt();
            Int.playSfx("Hero_NagaSiren.Ensnare.Target", target, 0.1, 3);
            Oh.burstFx({
                path: "particles/econ/items/naga/naga_ti8_immortal_tail/naga_ti8_immortal_riptide.vpcf",
                pos: target.GetAbsOrigin(),
                radiusCp: 1,
                radius: 160,
                extraPosCps: [2, 3, 6],
                owner: Int.fxOwner(caster),
            });
            target.AddNewModifier(caster, this, "modifier_ot_oh_naga_ensnare_root", {
                duration: Tw.scaleEnemyDebuffDur(caster, target, dur),
                pull,
                min_d: minD,
                max_d: maxD,
                brk: hasScepter ? 1 : 0,
            });
            return true;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_naga_ensnare_root")
    class modifier_ot_oh_naga_ensnare_root extends BaseModifierMotionHorizontal {
        private pullSpeed = 200;
        private minDist = 100;
        private maxPullDist = 1600;
        private doesBreak = false;
        private motionApplied = false;
        private cancelKey = "";
        private readonly txScratch: { brk: number } = { brk: 0 };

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
            return "naga_siren_ensnare";
        }
        GetEffectName(): string {
            return "particles/econ/items/naga/naga_ti10_immortal_head/naga_ti10_immortal_song_debuff_sparkles.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        OnCreated(params?: { pull?: number; min_d?: number; max_d?: number; brk?: number }): void {
            if (!Tw.IS_SRV) return;
            this.SetHasCustomTransmitterData(true);
            const ab = this.GetAbility();
            this.pullSpeed = params?.pull ?? Int.val(ab, OID, "pull_strength", 200);
            this.minDist = params?.min_d ?? Int.val(ab, OID, "min_pull_distance", 100);
            this.maxPullDist = params?.max_d ?? Int.val(ab, OID, "reel_radius", 1600);
            this.doesBreak = (params?.brk ?? 0) === 1;
            this.SendBuffRefreshToClients();
            this.motionApplied = false;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const waveFx = Oh.createSpellParticle(
                    "particles/econ/items/naga/naga_ti10_immortal_head/naga_ti10_immortal_song_debuff_wave.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                this.AddParticle(waveFx, false, false, -1, false, false);
                Int.playSfx("Hero_NagaSiren.ReelIn", p, 0.2, 2);
                if (!Oh.isDisplacementImmuneUnit(p)) {
                    this.motionApplied = this.ApplyHorizontalMotionController() === true;
                    if (this.motionApplied) {
                        this.cancelKey = `naga_ensnare_${Oh.entIdxOf(p)}`;
                        Oh.registerMotionCancelHook(this.cancelKey, () => {
                            if (!this.IsNull()) this.stopReelMotion();
                        });
                    }
                }
            }
        }
        OnRefresh(params?: { pull?: number; min_d?: number; max_d?: number; brk?: number }): void {
            if (!Tw.IS_SRV) return;
            if (params?.pull !== undefined) this.pullSpeed = params.pull;
            if (params?.brk === 1) {
                this.doesBreak = true;
                this.SendBuffRefreshToClients();
            }
            const p = this.GetParent();
            if (!this.motionApplied && p !== undefined && !p.IsNull() && !Oh.isDisplacementImmuneUnit(p)) {
                this.motionApplied = this.ApplyHorizontalMotionController() === true;
                if (this.motionApplied) {
                    this.cancelKey = `naga_ensnare_${Oh.entIdxOf(p)}`;
                    Oh.registerMotionCancelHook(this.cancelKey, () => {
                        if (!this.IsNull()) this.stopReelMotion();
                    });
                }
            }
        }
        private stopReelMotion(): void {
            if (!Tw.IS_SRV) return;
            if (this.cancelKey !== "") {
                Oh.registerMotionCancelHook(this.cancelKey, undefined);
                this.cancelKey = "";
            }
            if (!this.motionApplied) return;
            this.motionApplied = false;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                p.RemoveHorizontalMotionController(this);
                if (p.IsAlive()) {
                    const hub = Tw.getItemEventHub();
                    if (hub !== undefined) hub.displaceUnitAirSafe(p, p.GetAbsOrigin());
                    else FindClearSpaceForUnit(p, p.GetAbsOrigin(), true);
                }
            }
        }
        AddCustomTransmitterData(): { brk: number } {
            this.txScratch.brk = this.doesBreak ? 1 : 0;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data?: { brk?: number }): void {
            const u = unpackNumbers(data);
            if (u?.brk !== undefined) this.doesBreak = u.brk === 1;
        }
        UpdateHorizontalMotion(me: CDOTA_BaseNPC, dt: number): void {
            if (!Tw.IS_SRV || me.IsNull() || !me.IsAlive() || me.IsInvulnerable() || me.IsOutOfGame()) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) {
                this.stopReelMotion();
                return;
            }
            if (!Oh.isActiveCombatOrFreePractice(caster)) {
                this.Destroy();
                return;
            }
            if (!caster.IsAlive()) {
                // Keep Root/Break/TrueSight intact for its duration if Naga dies; only stop the reel pull.
                this.stopReelMotion();
                return;
            }
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (anchor.IsNull() || !anchor.IsAlive()) {
                this.stopReelMotion();
                return;
            }
            const mp = me.GetAbsOrigin();
            const ap = anchor.GetAbsOrigin();
            const dx = ap.x - mp.x;
            const dy = ap.y - mp.y;
            const dist = math.sqrt(dx * dx + dy * dy);
            if (dist <= this.minDist || dist > this.maxPullDist) return;
            const step = math.min(this.pullSpeed * dt, dist - this.minDist);
            const nx = mp.x + (dx / dist) * step;
            const ny = mp.y + (dy / dist) * step;
            const hub = Tw.getItemEventHub();
            const rawNext = Vector(nx, ny, mp.z);
            const nextPos = hub !== undefined ? hub.resolveAirSafeGroundPos(rawNext, me, mp) : GetGroundPosition(rawNext, me);
            if (GridNav.IsTraversable(nextPos) && !GridNav.IsBlocked(nextPos)) {
                me.SetAbsOrigin(nextPos);
            }
        }
        OnHorizontalMotionInterrupted(): void {
            // Root persists even if another displacement interrupts the reel pull.
            if (this.cancelKey !== "") {
                Oh.registerMotionCancelHook(this.cancelKey, undefined);
                this.cancelKey = "";
            }
            this.motionApplied = false;
        }
        OnDestroy(): void {
            this.stopReelMotion();
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            if (this.doesBreak) {
                return (SB.nagaRootBreakStates ??= {
                    [ModifierState.ROOTED]: true,
                    [ModifierState.PROVIDES_VISION]: true,
                    [ModifierState.INVISIBLE]: false,
                    [ModifierState.PASSIVES_DISABLED]: true,
                });
            }
            return (SB.nagaRootStates ??= {
                [ModifierState.ROOTED]: true,
                [ModifierState.PROVIDES_VISION]: true,
                [ModifierState.INVISIBLE]: false,
            });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (SB.nagaRootFuncs ??= [ModifierFunction.PROVIDES_FOW_POSITION]);
        }
        GetModifierProvidesFOWVision(): 0 | 1 {
            return 1;
        }
    }
}

// ============================================================================
// 5. PHOENIX (`CM066`) — `ot_phoenix_sun_ray` (Smooth 30 Hz Glide + Shard Supernova)
// ============================================================================

function registerPhoenixSlotBake(): void {
    const OID = "phoenix_sun_ray_glide";

    interface SunRayModView extends CDOTA_Buff {
        startedAt: number;
    }

    @registerAbility("ot_phoenix_sun_ray")
    class ot_phoenix_sun_ray extends BaseAbility {
        GetBehavior(): AbilityBehavior | Uint64 {
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull()) {
                const shardNova = Int.hasShard(caster) && Int.hasPhoenixSupernova(caster);
                if (caster.HasModifier("modifier_ot_oh_phoenix_sun_ray")) {
                    const cancelBeh =
                        AbilityBehavior.NO_TARGET | AbilityBehavior.IMMEDIATE | AbilityBehavior.DONT_RESUME_ATTACK;
                    return shardNova ? cancelBeh | AbilityBehavior.UNRESTRICTED : cancelBeh;
                }
                if (shardNova) {
                    return (
                        AbilityBehavior.POINT |
                        AbilityBehavior.IGNORE_BACKSWING |
                        AbilityBehavior.UNRESTRICTED |
                        AbilityBehavior.IMMEDIATE
                    );
                }
            }
            return AbilityBehavior.POINT | AbilityBehavior.IGNORE_BACKSWING;
        }
        GetManaCost(level: number): number {
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && caster.HasModifier("modifier_ot_oh_phoenix_sun_ray")) {
                return 0;
            }
            return super.GetManaCost(level);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;

            // In-place recast cancel with 0.5s lock so AI/accidental double-taps cannot insta-cancel at 0.1s.
            const active = caster.FindModifierByName("modifier_ot_oh_phoenix_sun_ray") as SunRayModView | undefined;
            if (active !== undefined && !active.IsNull()) {
                if (GameRules.GetGameTime() - active.startedAt < 0.5) {
                    return;
                }
                active.Destroy();
                return;
            }

            const origin = caster.GetAbsOrigin();
            const cursor = this.GetCursorPosition();
            const dx = cursor.x - origin.x;
            const dy = cursor.y - origin.y;
            const ang =
                dx * dx + dy * dy > 25
                    ? math.atan2(dy, dx)
                    : math.atan2(caster.GetForwardVector().y, caster.GetForwardVector().x);
            const dur = Int.val(this, OID, "duration", 6.0);

            // Brief 0.5s cancel lock before E becomes an in-place cancel button;
            // full cooldown is started by modifier_ot_oh_phoenix_sun_ray:OnDestroy().
            this.EndCooldown();
            this.StartCooldown(0.5);
            caster.AddNewModifier(caster, this, "modifier_ot_oh_phoenix_sun_ray", {
                duration: dur,
                ang,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_phoenix_sun_ray_slow")
    class modifier_ot_oh_phoenix_sun_ray_slow extends UnitAmountModifier {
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
            return "phoenix_sun_ray";
        }
        OnCreated(params?: { slow?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.setAmount(params?.slow ?? Int.val(this.GetAbility(), OID, "shard_move_slow_pct", 25));
        }
        OnRefresh(params?: { slow?: number }): void {
            if (!Tw.IS_SRV) return;
            this.setAmount(math.max(this.amount, params?.slow ?? Int.val(this.GetAbility(), OID, "shard_move_slow_pct", 25)));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (SB.sunRaySlowFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_phoenix_sun_ray")
    class modifier_ot_oh_phoenix_sun_ray extends BaseModifierMotionHorizontal implements SunRayModView {
        public startedAt = 0;
        private beamLen = 1200;
        private beamRad = 130;
        private baseDmg = 0;
        private hpPctDmg = 3.0;
        private baseHeal = 0;
        private hpPctHeal = 0.8;
        private bossCapDps = 0;
        private hpCostPct = 5.0;
        private glideSpeed = 250;
        private turnRateRad = 0.55;
        private totalDur = 6.0;
        private hasShard = false;
        private shardSlow = 25;
        private shardSupernovaAmpPct = 20;
        private curAngle = 0;
        private targetAngle = 0;
        private elapsed = 0;
        private motionApplied = false;
        private cancelKey = "";
        private beamFx?: ParticleID;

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
            return "phoenix_sun_ray";
        }
        OnCreated(params?: { ang?: number }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            const p = this.GetParent();
            this.startedAt = GameRules.GetGameTime();
            this.beamLen = Int.val(ab, OID, "beam_length", 1200);
            this.beamRad = Tw.resolveUnitEffectiveRadius(p, Int.val(ab, OID, "radius", 130));
            this.baseDmg = Int.val(ab, OID, "base_damage", 0);
            this.hpPctDmg = Int.val(ab, OID, "hp_perc_damage", 3.0);
            this.baseHeal = Int.val(ab, OID, "base_heal", 0);
            this.hpPctHeal = Int.val(ab, OID, "hp_perc_heal", 0.8);
            this.bossCapDps = Int.val(ab, OID, "boss_max_hp_dps_cap", 0);
            this.hpCostPct = Int.val(ab, OID, "hp_cost_perc_per_second", 5.0);
            this.glideSpeed = Int.val(ab, OID, "forward_move_speed", 250);
            this.turnRateRad = (Int.val(ab, OID, "turn_rate", 30) * math.pi) / 180;
            this.totalDur = math.max(1.0, Int.val(ab, OID, "duration", 6.0));
            this.hasShard = Int.hasShard(p);
            this.shardSlow = Int.val(ab, OID, "shard_move_slow_pct", 25);
            this.shardSupernovaAmpPct = Int.val(ab, OID, "shard_supernova_amp_pct", 20);
            this.elapsed = 0;
            this.curAngle = params?.ang ?? 0;
            this.targetAngle = this.curAngle;
            this.motionApplied = false;

            if (p !== undefined && !p.IsNull()) {
                const start = p.GetAbsOrigin();
                const endPt = GetGroundPosition(
                    Vector(
                        start.x + math.cos(this.curAngle) * this.beamLen,
                        start.y + math.sin(this.curAngle) * this.beamLen,
                        start.z,
                    ),
                    p,
                );
                const beamEnd = Vector(endPt.x, endPt.y, endPt.z + 96);
                const fx = Oh.createSpellParticle(
                    "particles/units/heroes/hero_phoenix/phoenix_sunray.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    Int.fxOwner(p),
                );
                setPfxControlEntHitloc(fx, 0, p, start);
                ParticleManager.SetParticleControl(fx, 1, beamEnd);
                ParticleManager.SetParticleControl(fx, 2, start);
                ParticleManager.SetParticleControl(fx, 3, endPt);
                ParticleManager.SetParticleControl(fx, 4, Vector(this.beamRad, 0, 0));
                ParticleManager.SetParticleControl(fx, 9, beamEnd);
                this.beamFx = fx;
                this.AddParticle(fx, false, false, -1, false, false);
                Int.playSfx("Hero_Phoenix.SunRay.Cast", p, 0.15, 2);
                this.motionApplied = this.ApplyHorizontalMotionController() === true;
                if (this.motionApplied) {
                    this.cancelKey = `phoenix_sunray_${Oh.entIdxOf(p)}`;
                    Oh.registerMotionCancelHook(this.cancelKey, () => {
                        if (!this.IsNull()) this.Destroy();
                    });
                }
            }
            this.StartIntervalThink(0.2);
        }
        private computeBeamEndpoints(p: CDOTA_BaseNPC): { start: Vector; endPt: Vector; beamEnd: Vector } {
            const start = p.GetAbsOrigin();
            const dirX = math.cos(this.curAngle);
            const dirY = math.sin(this.curAngle);
            const endPt = GetGroundPosition(
                Vector(start.x + dirX * this.beamLen, start.y + dirY * this.beamLen, start.z),
                p,
            );
            return { start, endPt, beamEnd: Vector(endPt.x, endPt.y, endPt.z + 96) };
        }
        UpdateHorizontalMotion(me: CDOTA_BaseNPC, dt: number): void {
            if (!Tw.IS_SRV || me.IsNull() || !me.IsAlive() || dt <= 0) return;
            if (!Oh.isActiveCombatOrFreePractice(me)) {
                this.Destroy();
                return;
            }
            this.elapsed += dt;
            const diff = Int.angleDiff(this.targetAngle, this.curAngle);
            const maxStep = this.turnRateRad * dt;
            if (math.abs(diff) <= maxStep) {
                this.curAngle = this.targetAngle;
            } else {
                this.curAngle += (diff > 0 ? 1 : -1) * maxStep;
            }
            const dirX = math.cos(this.curAngle);
            const dirY = math.sin(this.curAngle);
            me.SetForwardVector(Vector(dirX, dirY, 0));

            const pos = me.GetAbsOrigin();
            if (!me.IsRooted() && !me.IsStunned() && !me.HasModifier("modifier_phoenix_supernova_hiding")) {
                const rawCand = Vector(pos.x + dirX * this.glideSpeed * dt, pos.y + dirY * this.glideSpeed * dt, pos.z);
                const hub = Tw.getItemEventHub();
                const candidate =
                    hub !== undefined ? hub.resolveAirSafeGroundPos(rawCand, me, pos) : GetGroundPosition(rawCand, me);
                if (GridNav.IsTraversable(candidate) && !GridNav.IsBlocked(candidate)) {
                    me.SetAbsOrigin(candidate);
                }
            }

            if (this.beamFx !== undefined) {
                const { start, endPt, beamEnd } = this.computeBeamEndpoints(me);
                ParticleManager.SetParticleControl(this.beamFx, 1, beamEnd);
                ParticleManager.SetParticleControl(this.beamFx, 2, start);
                ParticleManager.SetParticleControl(this.beamFx, 3, endPt);
                ParticleManager.SetParticleControl(this.beamFx, 9, beamEnd);
            }
        }
        OnHorizontalMotionInterrupted(): void {
            this.motionApplied = false;
        }
        private stepBeamDamageAndHeal(p: CDOTA_BaseNPC, ab: CDOTABaseAbility | undefined, start: Vector, endPt: Vector): void {
            const ramp = 1.0 + math.min(1.0, this.elapsed / this.totalDur);
            const novaMult =
                this.hasShard && Int.hasPhoenixSupernova(p) ? 1.0 + this.shardSupernovaAmpPct * 0.01 : 1.0;
            const dt = 0.2;
            // Non-lethal HP cost
            const selfCost = p.GetHealth() * (this.hpCostPct * 0.01) * dt;
            if (selfCost > 0.2 && p.GetHealth() > selfCost + 1) {
                Tw.dealNoSpellAmpItemDamage(
                    p, p, ab, selfCost, DamageTypes.PURE, undefined,
                    DamageFlag.HPLOSS | DamageFlag.NON_LETHAL | DamageFlag.NO_SPELL_LIFESTEAL,
                );
            }

            const units = FindUnitsInLine(
                p.GetTeamNumber(),
                start,
                endPt,
                undefined,
                this.beamRad,
                UnitTargetTeam.BOTH,
                UnitTargetType.HERO + UnitTargetType.BASIC,
                UnitTargetFlags.NONE,
            );
            const myTeam = p.GetTeamNumber();
            const ownerFx = Int.fxOwner(p);
            for (let i = 0; i < units.length; i++) {
                const u = units[i];
                if (u === undefined || u.IsNull() || !u.IsAlive() || u === p) continue;
                if (u.GetTeamNumber() !== myTeam) {
                    if (u.IsMagicImmune() || u.IsInvulnerable()) continue;
                    const pctPart = Int.bossSafePctHp(u, this.hpPctDmg, this.bossCapDps);
                    const dmg = (this.baseDmg + pctPart) * ramp * novaMult * dt;
                    Oh.dealOverhaulSpellDamage(p, u, ab, dmg, DamageTypes.MAGICAL);
                    if (p.IsNull() || this.IsNull()) return;
                    if (!u.IsNull() && u.IsAlive() && this.hasShard && this.shardSlow > 0) {
                        u.AddNewModifier(p, ab, "modifier_ot_oh_phoenix_sun_ray_slow", {
                            duration: 0.45,
                            slow: this.shardSlow,
                        });
                    }
                    if (!u.IsNull() && Tw.allowImpactFx(i)) {
                        Oh.burstFx({
                            path: "particles/econ/items/phoenix/phoenix_ti10_immortal/phoenix_ti10_icarus_dive_dirt_rope.vpcf",
                            ent: u,
                            owner: ownerFx,
                        });
                    }
                } else {
                    const heal = (this.baseHeal + u.GetMaxHealth() * (this.hpPctHeal * 0.01)) * ramp * novaMult * dt;
                    if (heal > 0) {
                        healFromEffect(this, u, heal, ab);
                        if (Tw.allowImpactFx(i)) {
                            Oh.burstFx({
                                path: "particles/econ/items/phoenix/phoenix_solar_forge/phoenix_sunray_solar_forge_energy.vpcf",
                                ent: u,
                                owner: ownerFx,
                                extraPosCps: [3],
                            });
                        }
                    }
                }
            }
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || !p.IsAlive() || !Oh.isActiveCombatOrFreePractice(p)) {
                this.Destroy();
                return;
            }
            const shardNovaImmune = this.hasShard && Int.hasPhoenixSupernova(p);
            if (!shardNovaImmune && (p.IsStunned() || p.IsSilenced() || p.IsHexed())) {
                this.Destroy();
                return;
            }
            // Fallback beam update if horizontal motion was interrupted (e.g. knockback)
            const { start, endPt, beamEnd } = this.computeBeamEndpoints(p);
            if (!this.motionApplied) {
                this.elapsed += 0.2;
                if (this.beamFx !== undefined) {
                    ParticleManager.SetParticleControl(this.beamFx, 1, beamEnd);
                    ParticleManager.SetParticleControl(this.beamFx, 2, start);
                    ParticleManager.SetParticleControl(this.beamFx, 3, endPt);
                    ParticleManager.SetParticleControl(this.beamFx, 9, beamEnd);
                }
            }
            this.stepBeamDamageAndHeal(p, ab, start, endPt);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            if (this.cancelKey !== "") {
                Oh.registerMotionCancelHook(this.cancelKey, undefined);
                this.cancelKey = "";
            }
            this.beamFx = undefined;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                if (this.motionApplied) {
                    this.motionApplied = false;
                    p.RemoveHorizontalMotionController(this);
                    if (p.IsAlive()) {
                        const hub = Tw.getItemEventHub();
                        if (hub !== undefined) hub.displaceUnitAirSafe(p, p.GetAbsOrigin());
                        else FindClearSpaceForUnit(p, p.GetAbsOrigin(), true);
                    }
                }
                Int.playSfx("Hero_Phoenix.SunRay.Stop", p, 0.15, 2);
            }
            const ab = this.GetAbility();
            if (ab !== undefined && !ab.IsNull() && ab.GetLevel() > 0) {
                ab.EndCooldown();
                ab.UseResources(false, false, false, true);
            }
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (SB.sunRayStates ??= {
                [ModifierState.DISARMED]: true,
                [ModifierState.NO_UNIT_COLLISION]: true,
                [ModifierState.FLYING_FOR_PATHING_PURPOSES_ONLY]: true,
            });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (SB.sunRayFuncs ??= [ModifierFunction.ON_ORDER, ModifierFunction.IGNORE_CAST_ANGLE]);
        }
        GetModifierIgnoreCastAngle(): 0 | 1 {
            return 1;
        }
        OnOrder(params: ModifierUnitEvent): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (params.unit !== p || p === undefined || p.IsNull()) return;
            const ord = params.order_type;
            if (
                ord !== UnitOrder.MOVE_TO_POSITION &&
                ord !== UnitOrder.MOVE_TO_TARGET &&
                ord !== UnitOrder.ATTACK_MOVE &&
                ord !== UnitOrder.ATTACK_TARGET
            ) {
                return;
            }
            let tx = 0;
            let ty = 0;
            const tgt = (params as ModifierAbilityEvent).target;
            if (tgt !== undefined && !tgt.IsNull()) {
                const tp = tgt.GetAbsOrigin();
                tx = tp.x;
                ty = tp.y;
            } else if (params.new_pos !== undefined) {
                tx = params.new_pos.x;
                ty = params.new_pos.y;
            } else {
                return;
            }
            const pos = p.GetAbsOrigin();
            const dx = tx - pos.x;
            const dy = ty - pos.y;
            if (dx * dx + dy * dy > 25) {
                this.targetAngle = math.atan2(dy, dx);
            }
        }
    }
}

export function registerOverhaulSlotBakeAbilities(): void {
    registerShadowFiendSlotBake();
    registerJakiroSlotBake();
    registerTrollWarlordSlotBake();
    registerNagaSirenSlotBake();
    registerPhoenixSlotBake();
}

registerOverhaulSlotBakeAbilities();
