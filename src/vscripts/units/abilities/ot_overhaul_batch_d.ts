import { HealCredit } from "../../shared/health_credit";
import { packNumbers, unpackNumbers } from "../../shared/number_wire";
import { getSafeBehaviorBits } from "../../shared/ability_behavior";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports, `0` `try-finally`, `0` monkey-patches)
 * Wave 3+4 Base Kit Replacements & Intrinsic Hooks (`13` Overhauls + `1` LD True Form Cosmetic Hook):
 *  - Group 1: Underlord (`ot_abyssal_underlord_dark_portal` — Fiend's Siege Gate RD + Scepter),
 *             Lifestealer (`ot_life_stealer_infest` — Parasitic Frenzy KF + Scepter + Shard)
 *  - Group 2: Nature's Prophet (`ot_furion_teleportation` — Sylvan Transit RD),
 *             Io (`ot_wisp_tether` — Astral Anchor RD + Shard, `ot_wisp_relocate` — Harmonic Relocate RD)
 *  - Group 3: Rubick (`ot_rubick_spell_steal` — Grand Magus Mimicry KF + Scepter + Shard)
 *  - Group 4: Morphling (`ot_morphling_morph_agi` — Syntropy Tide RD + Shard + documented STR/AGI exception,
 *                        `ot_morphling_replicate` — Tidal Mirror RD + Scepter)
 *  - Group 5: Shared 0 Hz Summon Focus AI (`modifier_ot_oh_generic_summon_ai`),
 *             Enchantress (`ot_enchantress_enchant` — Sylvan Charm RD + Scepter),
 *             Meepo (`ot_meepo_divided_we_stand` — Pack Ambush KF + Shard)
 *  - Group 6: Lone Druid True Form cosmetic hook,
 *             Earth Spirit (`ot_earth_spirit_geomagnetic_grip` KF + Shard, `earth_spirit_auto_remnant` KF),
 *             Kez (`kez_auto_stance_weaver` — Dual-Discipline Stance Resonance RD)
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
import { summonModel } from "../../data/cosmetic_vfx_generated";

const MOD_FILE = "units/abilities/ot_overhaul_batch_d.lua";

interface LazyLdDresser {
    applyExactPaddedHull?: (u: CDOTA_BaseNPC | undefined, targetEffPadHull: number, fallbackSetHull: number) => void;
    applyMirageVioletTintAndScale?: (u: CDOTA_BaseNPC | undefined, scaleMult: number) => void;
    reassertDressedHeroVisuals?: (u: CDOTA_BaseNPC) => void;
}

const BD = {
    // Verified `pak01_dir.vpk` summon/prop models so `kv_units.py` auto-precaches every rig on `npc_ot_omg_vfx_carrier`:
    summonModels: [
        "models/creeps/item_creeps/i_creep_necro_warrior/necro_warrior.vmdl",
        "models/creeps/neutral_creeps/n_creep_satyr_b/n_creep_satyr_b.vmdl",
        "models/creeps/lane_creeps/creep_radiant_melee/radiant_melee.vmdl",
        "models/creeps/neutral_creeps/n_creep_harpy_a/n_creep_harpy_a.vmdl",
        "models/creeps/neutral_creeps/n_creep_kobold/kobold_c/n_creep_kobold_c.vmdl",
        "models/creeps/neutral_creeps/n_creep_golem_a/neutral_creep_golem_a.vmdl",
        "models/heroes/abyssal_underlord/abyssal_underlord_portal_model.vmdl",
        "models/heroes/lone_druid/spirit_bear.vmdl",
        "models/heroes/lone_druid/true_form.vmdl",
        "models/heroes/morphling/morphling.vmdl",
        "models/heroes/meepo/meepo.vmdl",
        "models/heroes/attachto_ghost/attachto_ghost.vmdl",
    ] as readonly string[],
    rootOnlyStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    rubickHexStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    rubickHexFuncs: undefined as ModifierFunction[] | undefined,
    lsOpenWoundsFuncs: undefined as ModifierFunction[] | undefined,
    wispBondFuncs: undefined as ModifierFunction[] | undefined,
    rubickUnravelFuncs: undefined as ModifierFunction[] | undefined,
    morphPassiveFuncs: undefined as ModifierFunction[] | undefined,
    morphActiveFuncs: undefined as ModifierFunction[] | undefined,
    morphDebuffFuncs: undefined as ModifierFunction[] | undefined,
    enchantSlowFuncs: undefined as ModifierFunction[] | undefined,
    enchantRangeFuncs: undefined as ModifierFunction[] | undefined,
    esHookFuncs: undefined as ModifierFunction[] | undefined,
    esStoneStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    kezParryFuncs: undefined as ModifierFunction[] | undefined,
    ldSkinFuncs: undefined as ModifierFunction[] | undefined,
    esRemnantLastAt: {} as Record<number, number | undefined>,
    esAutoRemnantsByEnt: {} as Record<number, CDOTA_BaseNPC[] | undefined>,
    morphShardCleanseAtByEnt: {} as Record<number, number | undefined>,
    rubickArchCache: {} as Record<string, number | undefined>,
    rubickHexKeys: ["hex", "voodoo", "sheep"] as readonly string[],
    rubickHealKeys: [
        "heal", "hand_of_god", "purification", "shadow_wave", "living_armor",
        "aphotic", "tether", "cold_embrace", "warcry",
    ] as readonly string[],
    rubickSummonKeys: [
        "summon", "wolves", "treant", "spider", "golem", "bear", "familiar",
        "eidolon", "replicate", "phantasm", "divided", "persuasion", "enchant",
    ] as readonly string[],
    rubickStunKeys: [
        "stun", "slam", "ravage", "impale", "fissure", "hoof", "bolt",
        "black_hole", "chrono", "curse", "lasso", "roar", "polarity", "pit", "torrent",
    ] as readonly string[],
    lazyDresser: undefined as LazyLdDresser | undefined,
};

const BD_FFI = {
    srvRequire(this: void, modName: string): unknown {
        return require(modName);
    },
};

if (Tw.IS_SRV) {
    Oh.registerRoundCleanupCallback("batch_d", () => {
        BD.esRemnantLastAt = {};
        BD.esAutoRemnantsByEnt = {};
        BD.morphShardCleanseAtByEnt = {};
    });
}

const Int = {
    sv(ab: CDOTABaseAbility | undefined, key: string, fb: number): number {
        if (ab === undefined || ab.IsNull()) return fb;
        const v = ab.GetSpecialValueFor(key);
        return typeof v === "number" && v > 0 ? v : fb;
    },

    ov(ab: CDOTABaseAbility | undefined, oid: string, key: string, fb: number): number {
        const v = Oh.getOverhaulVal(ab, oid, key);
        return typeof v === "number" && v > 0 ? v : fb;
    },

    fxOwner(u: CDOTA_BaseNPC | undefined): CDOTA_BaseNPC | undefined {
        if (u === undefined || u.IsNull()) return undefined;
        return Oh.resolveIllusionOwnerHero(u) ?? u;
    },

    hasScepter(u: CDOTA_BaseNPC | undefined): boolean {
        if (u === undefined || u.IsNull()) return false;
        if (
            (typeof u.HasScepter === "function" && u.HasScepter()) ||
            u.HasModifier("modifier_item_ultimate_scepter") ||
            u.HasModifier("modifier_item_ultimate_scepter_consumed")
        ) {
            return true;
        }
        if (!Tw.IS_SRV) return false;
        const anchor = Oh.resolveTangibleAllyAnchor(u);
        return (
            anchor !== undefined &&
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
        return (
            anchor !== undefined &&
            anchor !== u &&
            !anchor.IsNull() &&
            anchor.HasModifier("modifier_item_aghanims_shard")
        );
    },

    genuineOwnerSpell(
        p: CDOTA_BaseNPC | undefined,
        event: ModifierAbilityEvent & { otSynthetic?: boolean },
        allowSkipName?: string,
    ): boolean {
        if (
            event === undefined ||
            event.otSynthetic ||
            p === undefined ||
            p.IsNull() ||
            !p.IsAlive() ||
            p.PassivesDisabled() ||
            p.IsIllusion() ||
            event.unit !== p ||
            Tw.hasEntFlag(p, Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP)
        ) {
            return false;
        }
        const ab = event.ability;
        if (
            ab === undefined ||
            ab.IsNull() ||
            ab.GetCaster() !== p ||
            ab.GetLevel() <= 0 ||
            ab.IsItem() ||
            ab.IsPassive() ||
            ab.IsToggle()
        ) {
            return false;
        }
        const nm = ab.GetAbilityName();
        if (allowSkipName !== undefined && nm === allowSkipName) return true;
        return Tw.SKIP_CAST_ABS[nm] !== true;
    },

    isProjectedCast(u: CDOTA_BaseNPC | undefined): boolean {
        if (!Tw.IS_SRV || u === undefined || u.IsNull()) return false;
        return (
            Oh.isSyntheticOrProxyCast(u) ||
            u.GetUnitName() === "npc_ot_omg_vfx_carrier"
        );
    },

    resolvePos(target: CDOTA_BaseNPC | undefined, cursor: Vector | undefined, origin: Vector): Vector {
        if (target !== undefined && !target.IsNull()) return target.GetAbsOrigin();
        if (cursor !== undefined && (cursor.x !== 0 || cursor.y !== 0 || cursor.z !== 0)) return cursor;
        return origin;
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
        if (credit !== undefined) credit.heal(target, amount, ab);
        else target.Heal(amount, ab);
    },

    bossSafePctHp(target: CDOTA_BaseNPC, pct: number, bossCap: number): number {
        const raw = target.GetMaxHealth() * (pct * 0.01);
        if (bossCap > 0 && Oh.isBossUnit(target)) return math.min(raw, bossCap);
        return raw;
    },

    focusSummonOnTarget(unit: CDOTA_BaseNPC | undefined, target: CDOTA_BaseNPC | undefined): void {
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
            return;
        }
        if (unit.GetAttackTarget() !== target) {
            ExecuteOrderFromTable({
                UnitIndex: unit.entindex(),
                OrderType: UnitOrder.ATTACK_TARGET,
                TargetIndex: target.entindex(),
            });
        }
    },

    dressCloneFromUnit(
        clone: CDOTA_BaseNPC,
        sourceUnit: CDOTA_BaseNPC | undefined,
        ownerHero: CDOTA_BaseNPC_Hero | undefined,
        fallbackModel: string,
    ): void {
        if (!Tw.IS_SRV || clone.IsNull()) return;
        if (sourceUnit !== undefined && !sourceUnit.IsNull()) {
            Oh.getRosterBridgeLazy()?.dressSpawnedIllusionOrClone(clone, sourceUnit, ownerHero);
        }
        const curMdl = clone.GetModelName() ?? "";
        const stillCreep =
            curMdl === "" ||
            string.find(curMdl, "satyr", 1, true)[0] !== undefined ||
            string.find(curMdl, "kobold", 1, true)[0] !== undefined;
        if (stillCreep) {
            const srcMdl = sourceUnit !== undefined && !sourceUnit.IsNull() ? (sourceUnit.GetModelName() ?? "") : "";
            const chosen = srcMdl !== "" && string.find(srcMdl, "ghost", 1, true)[0] === undefined ? srcMdl : fallbackModel;
            if (chosen !== "") {
                clone.SetOriginalModel(chosen);
                clone.SetModel(chosen);
            }
        }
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
        if (!Tw.IS_SRV || dist <= 0 || dur <= 0 || enemy.IsNull() || !enemy.IsAlive() || Oh.isDisplacementImmuneUnit(enemy)) {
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

    recalcHeroStats(u: CDOTA_BaseNPC | undefined): void {
        if (Tw.IS_SRV && u !== undefined && !u.IsNull() && u.IsRealHero()) {
            (u as CDOTA_BaseNPC_Hero).CalculateStatBonus(true);
        }
    },

    computeAnchorAtk(caster: CDOTA_BaseNPC, anchor: CDOTA_BaseNPC): number {
        if (anchor.IsNull()) {
            const st = Oh.getSafeHeroStats(caster);
            return math.max(Oh.hook.anchorMinAttack, st.primary * Oh.hook.anchorAttackPerPrimary);
        }
        const raw = anchor.GetAverageTrueAttackDamage(undefined);
        if (typeof raw === "number" && raw >= Oh.hook.anchorAttackThreshold) return raw;
        const st = Oh.getSafeHeroStats(caster);
        return math.max(Oh.hook.anchorMinAttack, st.primary * Oh.hook.anchorAttackPerPrimary);
    },

    isCombatActive(caster: CDOTA_BaseNPC | undefined): boolean {
        if (!Tw.IS_SRV || caster === undefined || caster.IsNull()) return false;
        return Oh.isActiveCombatOrFreePractice(Oh.resolveTangibleAllyAnchor(caster), true);
    },

    getDresserLazy(): LazyLdDresser | undefined {
        if (!Tw.IS_SRV) return undefined;
        if (BD.lazyDresser === undefined) {
            const [ok, mod] = pcall(BD_FFI.srvRequire, "units.unit_dresser");
            if (ok && mod !== undefined) {
                BD.lazyDresser = mod as LazyLdDresser;
            }
        }
        return BD.lazyDresser;
    },
};

// ============================================================================
// GROUP 1: Underlord (Fiend's Siege Gate RD), Lifestealer (Parasitic Frenzy KF)
// ============================================================================

function registerBatchDGroup1(): void {
    // ------------------------------------------------------------------------
    // 1. UNDERLORD — `ot_abyssal_underlord_dark_portal` (`underlord_abyssal_breach`)
    // ------------------------------------------------------------------------

    @registerAbility("ot_abyssal_underlord_dark_portal")
    class ot_abyssal_underlord_dark_portal extends BaseAbility {
        GetBehavior(): AbilityBehavior | Uint64 {
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && caster.HasModifier("modifier_ot_oh_underlord_gate_window")) {
                return AbilityBehavior.NO_TARGET | AbilityBehavior.IMMEDIATE | AbilityBehavior.DONT_RESUME_ATTACK;
            }
            return AbilityBehavior.POINT | AbilityBehavior.AOE;
        }
        GetAOERadius(): number {
            return Int.sv(this, "radius", 425);
        }
        GetManaCost(level: number): number {
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && caster.HasModifier("modifier_ot_oh_underlord_gate_window")) {
                return 0;
            }
            return super.GetManaCost(level);
        }
        GetCooldown(level: number): number {
            const base = super.GetCooldown(level);
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && Int.hasScepter(caster)) {
                const redPct = Int.sv(this, "scepter_cd_reduction", 20);
                return math.max(4.0, base * (1.0 - redPct * 0.01));
            }
            return base;
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;

            // Phase 2 same-slot recast: warp through active Siege Gate for Arrival Shockwave (+ Scepter Pit of Malice).
            const winMod = caster.FindModifierByName("modifier_ot_oh_underlord_gate_window") as
                | modifier_ot_oh_underlord_gate_window
                | undefined;
            if (winMod !== undefined && !winMod.IsNull()) {
                winMod.triggerTeleportArrival();
                return;
            }

            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const pos = GetGroundPosition(Int.resolvePos(target, cursor, origin), caster);

            const radius = Int.sv(this, "radius", 425);
            const duration = Int.sv(this, "duration", 6.0);
            const eruptDmg = Oh.special(this, "eruption_damage");
            const pulseDmg = Oh.special(this, "pulse_damage");
            const maxHpPct = Int.sv(this, "max_hp_dmg_pct", 4);
            const bossCap = Oh.special(this, "boss_hp_cap");
            const tickInt = math.max(0.5, Int.sv(this, "tick_interval", 1.2));
            const waveCount = math.max(1, math.floor(Int.sv(this, "underling_count", 3)));
            const slowPct = Int.sv(this, "slow_pct", 30);
            const pitRootDur = Int.sv(this, "pit_root_duration", 1.5);
            const arrivalDmg = Oh.special(this, "last_will_damage");
            const scepterRootDur = Int.sv(this, "root_duration", 1.8);
            const hasScepter = Int.hasScepter(caster);

            Tw.getItemEventHub()?.emitCombatSound("Hero_AbyssalUnderlord.DarkRift.Cast", caster, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/underlord/underlord_ti8_immortal_weapon/underlord_crimson_ti8_immortal_pitofmalice_cast.vpcf",
                pos,
                owner: caster,
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, radius, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                Oh.dealOverhaulSpellDamage(caster, e, this, eruptDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    Oh.applyGenericMsSlow(e, caster, this, slowPct, 2.5);
                    if (!e.IsMagicImmune()) {
                        e.AddNewModifier(caster, this, "modifier_ot_oh_underlord_pit_root", {
                            duration: Tw.scaleEnemyDebuffDur(caster, e, pitRootDur),
                        });
                    }
                }
            }

            const breach = CreateModifierThinker(
                caster,
                this,
                "modifier_ot_oh_underlord_breach_thinker",
                {
                    duration,
                    r: radius,
                    pd: pulseDmg,
                    hp_pct: maxHpPct,
                    bcap: bossCap,
                    ti: tickInt,
                    wc: waveCount,
                    sp: slowPct,
                    ad: arrivalDmg,
                    srd: scepterRootDur,
                    sc: hasScepter ? 1 : 0,
                },
                pos,
                caster.GetTeamNumber(),
                false,
            );
            Oh.registerTransientOverhaulEntity(breach);

            if (!Int.isProjectedCast(caster)) {
                this.EndCooldown();
                this.StartCooldown(0.45);
                caster.AddNewModifier(caster, this, "modifier_ot_oh_underlord_gate_window", {
                    duration,
                    gx: pos.x,
                    gy: pos.y,
                    gz: pos.z,
                    b_ent: Oh.entIdxOf(breach),
                    r: radius,
                    ad: arrivalDmg,
                    srd: scepterRootDur,
                    sc: hasScepter ? 1 : 0,
                });
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_underlord_pit_root")
    class modifier_ot_oh_underlord_pit_root extends BaseModifier {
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
            return "abyssal_underlord_pit_of_malice";
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            const pos = p.GetAbsOrigin();
            const fx = Oh.createSpellParticle(
                "particles/econ/items/underlord/underlord_2021_immortal/underlord_2021_immortal_darkrift_ambient_inner_ring.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                p,
            );
            ParticleManager.SetParticleControlEnt(fx, 20, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
            this.AddParticle(fx, false, false, -1, false, false);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (BD.rootOnlyStates ??= { [ModifierState.ROOTED]: true });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_underlord_gate_window")
    class modifier_ot_oh_underlord_gate_window extends BaseModifier {
        private gx = 0;
        private gy = 0;
        private gz = 128;
        private breachIdx = -1;
        private rad = 425;
        private arrivalDmg = 0;
        private scepterRootDur = 1.8;
        private hasScepter = false;
        private arrived = false;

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
            return "abyssal_underlord_dark_portal";
        }
        OnCreated(params?: {
            gx?: number;
            gy?: number;
            gz?: number;
            b_ent?: number;
            r?: number;
            ad?: number;
            srd?: number;
            sc?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            this.gx = params?.gx ?? 0;
            this.gy = params?.gy ?? 0;
            this.gz = params?.gz ?? 128;
            this.breachIdx = params?.b_ent ?? -1;
            this.rad = params?.r ?? 425;
            this.arrivalDmg = params?.ad ?? 0;
            this.scepterRootDur = params?.srd ?? 1.8;
            this.hasScepter = (params?.sc ?? 0) === 1;
            this.arrived = false;
        }
        public triggerTeleportArrival(): void {
            if (!Tw.IS_SRV || this.arrived) return;
            this.arrived = true;
            const parent = this.GetParent();
            const ab = this.GetAbility();
            if (parent !== undefined && !parent.IsNull() && parent.IsAlive() && Int.isCombatActive(parent)) {
                const origin = parent.GetAbsOrigin();
                const dest = Vector(this.gx, this.gy, this.gz);
                const landPos = Int.safeDisplaceHero(parent, dest, origin);
                Tw.getItemEventHub()?.emitCombatSound("Hero_AbyssalUnderlord.DarkRift.Complete", parent, 0.15, 2);
                Oh.burstFx({
                    path: "particles/econ/items/underlord/underlord_2021_immortal/underlord_2021_immortal_darkrift_crimson_end_stars.vpcf",
                    pos: landPos,
                    owner: parent,
                    extraPosCps: [2],
                });
                const enemies = Oh.queryOverhaulEnemies(parent.GetTeamNumber(), landPos, this.rad, true);
                for (let i = 0; i < enemies.length; i++) {
                    if (parent.IsNull() || !parent.IsAlive()) break;
                    const e = enemies[i];
                    if (e === undefined || e.IsNull() || !e.IsAlive()) continue;
                    const liveAb = ab !== undefined && !ab.IsNull() ? ab : undefined;
                    Oh.dealOverhaulSpellDamage(parent, e, liveAb, this.arrivalDmg, DamageTypes.MAGICAL);
                    if (
                        this.hasScepter &&
                        !parent.IsNull() &&
                        parent.IsAlive() &&
                        !e.IsNull() &&
                        e.IsAlive() &&
                        !e.IsMagicImmune()
                    ) {
                        e.AddNewModifier(parent, liveAb, "modifier_ot_oh_underlord_pit_root", {
                            duration: Tw.scaleEnemyDebuffDur(parent, e, this.scepterRootDur),
                        });
                    }
                }
                if (this.hasScepter && !parent.IsNull() && parent.IsAlive()) {
                    Tw.getItemEventHub()?.emitCombatSound("Hero_AbyssalUnderlord.PitOfMalice", parent, 0.15, 2);
                }
            }
            if (this.breachIdx > 0) {
                const ent = EntIndexToHScript(this.breachIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
                if (ent !== undefined && !ent.IsNull()) {
                    const bm = ent.FindModifierByName("modifier_ot_oh_underlord_breach_thinker") as
                        | modifier_ot_oh_underlord_breach_thinker
                        | undefined;
                    if (bm !== undefined && !bm.IsNull()) {
                        bm.markArrived();
                        bm.Destroy();
                    }
                }
            }
            if (!this.IsNull()) {
                this.Destroy();
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            if (ab !== undefined && !ab.IsNull()) {
                const cd = ab.GetEffectiveCooldown(math.max(0, ab.GetLevel() - 1));
                ab.EndCooldown();
                if (cd > 0) ab.StartCooldown(cd);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_underlord_breach_thinker")
    class modifier_ot_oh_underlord_breach_thinker extends BaseModifier {
        private gate?: CBaseAnimatingActivity;
        private rad = 425;
        private pulseDmg = 0;
        private maxHpPct = 4;
        private bossCap = 250;
        private tickInt = 1.2;
        private wavesLeft = 3;
        private slowPct = 30;
        private arrivalDmg = 0;
        private scepterRootDur = 1.8;
        private hasScepter = false;
        private arrivalConsumed = false;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        public markArrived(): void {
            this.arrivalConsumed = true;
        }
        OnCreated(params?: {
            r?: number;
            pd?: number;
            hp_pct?: number;
            bcap?: number;
            ti?: number;
            wc?: number;
            sp?: number;
            ad?: number;
            srd?: number;
            sc?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.rad = params?.r ?? Int.sv(ab, "radius", 425);
            this.pulseDmg = params?.pd ?? Oh.special(ab, "pulse_damage");
            this.maxHpPct = params?.hp_pct ?? Int.sv(ab, "max_hp_dmg_pct", 4);
            this.bossCap = params?.bcap ?? Oh.special(ab, "boss_hp_cap");
            this.tickInt = math.max(0.5, params?.ti ?? Int.sv(ab, "tick_interval", 1.2));
            this.wavesLeft = math.max(1, math.floor(params?.wc ?? Int.sv(ab, "underling_count", 3)));
            this.slowPct = params?.sp ?? Int.sv(ab, "slow_pct", 30);
            this.arrivalDmg = params?.ad ?? Oh.special(ab, "last_will_damage");
            this.scepterRootDur = params?.srd ?? Int.sv(ab, "root_duration", 1.8);
            this.hasScepter = (params?.sc ?? 0) === 1;
            this.arrivalConsumed = false;

            const parent = this.GetParent();
            const caster = this.GetCaster();
            if (parent === undefined || parent.IsNull()) {
                this.Destroy();
                return;
            }
            const pos = parent.GetAbsOrigin();
            const gate = Oh.spawnVisualProp(
                "npc_dota_unit_underlord_portal",
                "models/heroes/abyssal_underlord/abyssal_underlord_portal_model.vmdl",
                pos,
            );
            if (gate !== undefined) {
                this.gate = gate;
                gate.SetAngles(0, -90, 0);
            }
            const portalFx = Oh.createSpellParticle(
                "particles/econ/items/underlord/underlord_2021_immortal/underlord_2021_immortal_portal_crimson_dark_swirl_01.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(caster),
            );
            ParticleManager.SetParticleControl(portalFx, 0, Vector(pos.x, pos.y, pos.z + 110));
            this.AddParticle(portalFx, false, false, -1, false, false);

            const zoneFx = Oh.createSpellParticle(
                "particles/econ/items/underlord/underlord_2021_immortal/underlord_2021_immortal_portal_crimson_dark_swirl_02.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(caster),
            );
            ParticleManager.SetParticleControl(zoneFx, 0, pos);
            this.AddParticle(zoneFx, false, false, -1, false, false);

            this.StartIntervalThink(this.tickInt);
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const parent = this.GetParent();
            const caster = this.GetCaster();
            if (
                parent === undefined ||
                parent.IsNull() ||
                caster === undefined ||
                caster.IsNull() ||
                !Int.isCombatActive(caster)
            ) {
                this.Destroy();
                return;
            }
            if (this.wavesLeft <= 0) return;
            this.wavesLeft -= 1;

            const ab = this.GetAbility();
            const pos = parent.GetAbsOrigin();
            const near = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, 760, true);
            const focus = Oh.pickClosestEnemy(near, pos.x, pos.y);
            let dirX = 1;
            let dirY = 0;
            if (focus !== undefined && !focus.IsNull()) {
                const fp = focus.GetAbsOrigin();
                const dx = fp.x - pos.x;
                const dy = fp.y - pos.y;
                const d = math.sqrt(dx * dx + dy * dy);
                if (d > 10) {
                    dirX = dx / d;
                    dirY = dy / d;
                }
            }
            const sweepEnd = Vector(pos.x + dirX * 650, pos.y + dirY * 650, pos.z);
            const sweepMid = Vector(pos.x + dirX * 325, pos.y + dirY * 325, pos.z);
            Tw.getItemEventHub()?.emitCombatSound("Hero_AbyssalUnderlord.DarkRift.Cast", parent, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/underlord/underlord_2021_immortal/underlord_2021_immortal_darkrift_end_stars.vpcf",
                pos: sweepMid,
                owner: caster,
                extraPosCps: [2],
            });
            const targets = FindUnitsInLine(
                caster.GetTeamNumber(),
                pos,
                sweepEnd,
                undefined,
                220,
                UnitTargetTeam.ENEMY,
                UnitTargetType.HERO + UnitTargetType.BASIC,
                UnitTargetFlags.NONE,
            );
            for (let i = 0; i < targets.length; i++) {
                const e = targets[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
                const waveDmg = this.pulseDmg + Int.bossSafePctHp(e, this.maxHpPct, this.bossCap);
                Oh.dealOverhaulSpellDamage(caster, e, ab, waveDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    Oh.applyGenericMsSlow(e, caster, ab, this.slowPct, this.tickInt + 0.4);
                    e.AddNewModifier(caster, ab, "modifier_ot_oh_underlord_pit_root", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, 0.6),
                    });
                }
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Oh.safeRemoveOverhaulUnit(this.gate);
            this.gate = undefined;
            const p = this.GetParent();
            const caster = this.GetCaster();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                if (!this.arrivalConsumed && caster !== undefined && !caster.IsNull() && Int.isCombatActive(caster)) {
                    const ab = this.GetAbility();
                    Oh.burstFx({
                        path: "particles/econ/items/underlord/underlord_2021_immortal/underlord_2021_immortal_darkrift_crimson_end_stars.vpcf",
                        pos,
                        owner: caster,
                        extraPosCps: [2],
                    });
                    Tw.getItemEventHub()?.emitCombatSound("Hero_AbyssalUnderlord.DarkRift.Complete", caster, 0.15, 2);
                    const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, this.rad, true);
                    const rootDur = this.hasScepter ? this.scepterRootDur : Int.sv(ab, "pit_root_duration", 1.5);
                    for (let i = 0; i < enemies.length; i++) {
                        const e = enemies[i];
                        Oh.dealOverhaulSpellDamage(caster, e, ab, this.arrivalDmg, DamageTypes.MAGICAL);
                        if (!e.IsNull() && e.IsAlive() && !e.IsMagicImmune()) {
                            e.AddNewModifier(caster, ab, "modifier_ot_oh_underlord_pit_root", {
                                duration: Tw.scaleEnemyDebuffDur(caster, e, rootDur),
                            });
                        }
                    }
                }
                Oh.safeRemoveOverhaulUnit(p);
            }
        }
    }

    // ------------------------------------------------------------------------
    // 2. LIFESTEALER — `ot_life_stealer_infest` (`lifestealer_parasitic_frenzy`)
    // ------------------------------------------------------------------------

    @registerAbility("ot_life_stealer_infest")
    class ot_life_stealer_infest extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 380);
        }
        GetCastRange(location: Vector, target: CDOTA_BaseNPC | undefined): number {
            const base = super.GetCastRange(location, target);
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && Int.hasScepter(caster)) {
                return base + Int.sv(this, "bonus_range", 300);
            }
            return base;
        }
        GetCooldown(level: number): number {
            const base = super.GetCooldown(level);
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && Int.hasScepter(caster)) {
                const redPct = Int.sv(this, "scepter_cd_reduction", 25);
                return math.max(4.0, base * (1.0 - redPct * 0.01));
            }
            return base;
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
            const buffDur = Int.sv(this, "buff_duration", 6.0);
            const pulseDmg = Oh.special(this, "pulse_damage");
            const pulseHealFrac = Int.sv(this, "pulse_heal_pct", 50) * 0.01;
            const hasScepter = Int.hasScepter(caster);
            const hasShard = Int.hasShard(caster);
            const scepterHealMult = hasScepter ? 1.0 + Int.sv(this, "scepter_heal_pct", 50) * 0.01 : 1.0;

            const landPos = Int.isProjectedCast(caster) ? pos : Int.safeDisplaceHero(caster, pos, origin);
            const anchor = Oh.resolveTangibleAllyAnchor(caster);

            // Detonate existing Frenzy cleanly on recast instead of skipping OnDestroy & double-pulsing.
            const prevMod = !anchor.IsNull() ? anchor.FindModifierByName("modifier_ot_oh_ls_parasitic_frenzy") : undefined;
            if (prevMod !== undefined && !prevMod.IsNull()) {
                prevMod.Destroy();
            }

            Tw.getItemEventHub()?.emitCombatSound("Hero_LifeStealer.Infest", anchor, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/lifestealer/dark_carnival/abilities/lifestealer_dark_carnival_infest_ground_crack.vpcf",
                pos: landPos,
                owner: caster,
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), landPos, radius, true);
            let preAmpTotal = 0;
            for (let i = 0; i < enemies.length; i++) {
                Oh.dealOverhaulSpellDamage(caster, enemies[i], this, pulseDmg, DamageTypes.MAGICAL);
                preAmpTotal += pulseDmg;
            }
            const openingHeal = preAmpTotal * pulseHealFrac * scepterHealMult;
            if (openingHeal > 0) {
                Int.healUnit(anchor, this, openingHeal);
            }

            anchor.AddNewModifier(caster, this, "modifier_ot_oh_ls_parasitic_frenzy", {
                duration: buffDur,
                init_credit: openingHeal,
                sc: hasScepter ? 1 : 0,
                sh: hasShard ? 1 : 0,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_ls_open_wounds")
    class modifier_ot_oh_ls_open_wounds extends BaseModifier {
        private readonly woundCredit = new HealCredit(this);
        private slowPct = 50;
        private lsFrac = 0.5;
        private drenchPct = 4;
        private bossCap = 300;
        private readonly txScratch: { sp: number; ls: number } = { sp: 50, ls: 50 };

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
            return "life_stealer_open_wounds";
        }
        private readVals(): void {
            const ab = this.GetAbility();
            this.slowPct = Int.sv(ab, "slow_pct", 50);
            this.lsFrac = Int.sv(ab, "lifesteal_pct", 50) * 0.01;
            this.drenchPct = Int.sv(ab, "shard_pct_health_damage", 4);
            this.bossCap = Oh.special(ab, "bleed_boss_cap");
        }
        OnCreated(): void {
            this.readVals();
            if (!Tw.IS_SRV) return;
            this.SetHasCustomTransmitterData(true);
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/lifestealer/dark_carnival/abilities/lifestealer_dark_carnival_open_wounds_swoop_parent.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(fx, 3, p, pos);
                this.AddParticle(fx, false, false, -1, false, false);
                Tw.getItemEventHub()?.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onWoundedDamaged, true);
            }
            this.SendBuffRefreshToClients();
            this.StartIntervalThink(1.0);
        }
        OnRefresh(): void {
            this.readVals();
            if (Tw.IS_SRV) this.SendBuffRefreshToClients();
        }
        AddCustomTransmitterData(): { sp: number; ls: number } {
            this.txScratch.sp = this.slowPct;
            this.txScratch.ls = math.floor(this.lsFrac * 100 + 0.5);
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data: { sp?: number; ls?: number }): void {
            data = unpackNumbers(data);
            if (data?.sp !== undefined) this.slowPct = data.sp;
            if (data?.ls !== undefined) this.lsFrac = data.ls * 0.01;
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p === undefined || p.IsNull() || !p.IsAlive() || c === undefined || c.IsNull() || !Int.isCombatActive(c)) {
                return;
            }
            const rawDot = p.GetHealth() * (this.drenchPct * 0.01);
            const drenchDmg = this.bossCap > 0 && Oh.isBossUnit(p) ? math.min(rawDot, this.bossCap) : rawDot;
            if (drenchDmg > 0) {
                Oh.dealOverhaulSpellDamage(
                    c,
                    p,
                    this.GetAbility(),
                    drenchDmg,
                    DamageTypes.MAGICAL,
                    DamageFlag.NO_SPELL_LIFESTEAL,
                );
            }
        }
        private onWoundedDamaged(ev: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || ev === undefined || (ev.damage ?? 0) <= 0) return;
            const flags = ev.damage_flags ?? 0;
            if ((flags & (DamageFlag.HPLOSS + DamageFlag.REFLECTION + DamageFlag.NO_SPELL_LIFESTEAL)) !== 0) {
                return;
            }
            const atk = ev.attacker;
            const c = this.GetCaster();
            if (atk === undefined || atk.IsNull() || !atk.IsAlive() || c === undefined || c.IsNull()) return;
            if (atk.GetTeamNumber() !== c.GetTeamNumber()) return;
            Int.healUnit(atk, this.GetAbility(), (ev.damage ?? 0) * this.lsFrac, this.woundCredit);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BD.lsOpenWoundsFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.TOOLTIP,
                ModifierFunction.TOOLTIP2,
            ]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.slowPct;
        }
        OnTooltip(): number {
            return this.slowPct;
        }
        OnTooltip2(): number {
            return math.floor(this.lsFrac * 100 + 0.5);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_ls_parasitic_frenzy")
    class modifier_ot_oh_ls_parasitic_frenzy extends BaseModifier {
        private readonly pulseCredit = new HealCredit(this);
        private readonly drainCredit = new HealCredit(this);
        private regenPct = 7.5;
        private rad = 380;
        private pulseDmg = 0;
        private tickInt = 1.0;
        private burstDmg = 0;
        private maxBonusBurst = 675;
        private healedScale = 0.5;
        private woundsDur = 5.0;
        private tickHeal = 0;
        private pulseHealFraction = 0.5;
        private burstCredit = 0;
        private burstError = 0;
        private hasScepter = false;
        private hasShard = false;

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
            return "life_stealer_infest";
        }
        private readStats(sc: boolean, sh: boolean): void {
            const ab = this.GetAbility();
            this.hasScepter = sc;
            this.hasShard = sh;
            this.regenPct = Oh.getOverhaulVal(ab, "lifestealer_parasitic_frenzy", "max_hp_regen_pct");
            this.rad = Oh.getOverhaulVal(ab, "lifestealer_parasitic_frenzy", "radius");
            this.pulseDmg = Oh.getOverhaulVal(ab, "lifestealer_parasitic_frenzy", "pulse_damage");
            const baseTick = math.max(0.25, Oh.getOverhaulVal(ab, "lifestealer_parasitic_frenzy", "tick_interval"));
            this.tickInt = sc
                ? math.max(0.35, Int.ov(ab, "lifestealer_parasitic_frenzy", "pulse_interval", 0.65))
                : baseTick;
            this.burstDmg = Oh.getOverhaulVal(ab, "lifestealer_parasitic_frenzy", "burst_damage");
            this.maxBonusBurst = Oh.getOverhaulVal(ab, "lifestealer_parasitic_frenzy", "max_burst_damage");
            this.healedScale = Oh.getOverhaulVal(ab, "lifestealer_parasitic_frenzy", "healed_damage_scale");
            this.woundsDur = Oh.getOverhaulVal(ab, "lifestealer_parasitic_frenzy", "wounds_duration");
            if (Tw.IS_SRV) {
                const parent = this.GetParent();
                const scepterHealMult = sc ? 1.0 + Int.ov(ab, "lifestealer_parasitic_frenzy", "scepter_heal_pct", 50) * 0.01 : 1.0;
                this.tickHeal = !parent.IsNull() ? parent.GetMaxHealth() * (this.regenPct * 0.01) * this.tickInt : 0;
                this.pulseHealFraction =
                    Oh.getOverhaulVal(ab, "lifestealer_parasitic_frenzy", "pulse_heal_pct") * 0.01 * scepterHealMult;
            }
        }
        OnCreated(params?: { init_credit?: number; sc?: number; sh?: number }): void {
            const caster = this.GetCaster();
            const sc = (params?.sc ?? 0) === 1 || Int.hasScepter(caster);
            const sh = (params?.sh ?? 0) === 1 || Int.hasShard(caster);
            this.readStats(sc, sh);
            if (!Tw.IS_SRV) return;
            this.burstCredit = math.max(0, params?.init_credit ?? 0);
            this.burstError = 0;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const swirl = Oh.createSpellParticle(
                    "particles/econ/items/lifestealer/dark_carnival/abilities/lifestealer_dark_carnival_rage_swirl.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(swirl, 2, p, pos);
                this.AddParticle(swirl, false, false, -1, false, false);
            }
            this.StartIntervalThink(this.tickInt);
        }
        private creditBurst(amount: number): void {
            const increment = amount - this.burstError;
            const total = this.burstCredit + increment;
            this.burstError = (total - this.burstCredit) - increment;
            this.burstCredit = total;
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const parent = this.GetParent();
            const caster = this.GetCaster() ?? parent;
            if (
                parent === undefined ||
                parent.IsNull() ||
                !parent.IsAlive() ||
                caster === undefined ||
                caster.IsNull() ||
                !Oh.isActiveCombatOrFreePractice(parent)
            ) {
                return;
            }
            const ab = this.GetAbility();
            const pos = parent.GetAbsOrigin();
            if (this.tickHeal > 0) {
                this.pulseCredit.heal(parent, this.tickHeal, ab);
                this.creditBurst(this.tickHeal);
            }

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, this.rad, true);
            let preAmpTotal = 0;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                Oh.dealOverhaulSpellDamage(caster, e, ab, this.pulseDmg, DamageTypes.MAGICAL);
                preAmpTotal += this.pulseDmg;
                if (!e.IsNull() && e.IsAlive() && Tw.allowImpactFx(i)) {
                    Oh.burstFx({
                        path: "particles/econ/items/lifestealer/dark_carnival/abilities/lifestealer_dark_carnival_open_wounds_swipe.vpcf",
                        ent: e,
                        owner: caster,
                    });
                }
            }
            if (preAmpTotal > 0) {
                const drainHeal = preAmpTotal * this.pulseHealFraction;
                Int.healUnit(parent, ab, drainHeal, this.drainCredit);
                this.creditBurst(drainHeal);
            }
            if (this.hasScepter && enemies.length > 0) {
                const closest = Oh.pickClosestEnemy(enemies, pos.x, pos.y);
                if (closest !== undefined && !closest.IsNull() && closest.IsAlive()) {
                    Oh.fireGuardedAttack(parent, closest, Oh.ProcBit.WINDRUN_COUNTER, true, 100, false);
                }
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const parent = this.GetParent();
            const caster = this.GetCaster() ?? parent;
            if (
                parent === undefined ||
                parent.IsNull() ||
                !parent.IsAlive() ||
                caster === undefined ||
                caster.IsNull() ||
                !Oh.isActiveCombatOrFreePractice(parent, true)
            ) {
                return;
            }
            const ab = this.GetAbility();
            const pos = parent.GetAbsOrigin();
            const bonusDmg = math.min(this.maxBonusBurst, this.burstCredit * this.healedScale);
            const finalDmg = this.burstDmg + bonusDmg;
            Oh.burstFx({
                path: "particles/econ/items/lifestealer/dark_carnival/abilities/lifestealer_dark_carnival_infest.vpcf",
                pos,
                owner: caster,
                extraPosCps: [5],
            });
            Tw.getItemEventHub()?.emitCombatSound("Hero_LifeStealer.consume", parent, 0.15, 2);
            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, this.rad, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                Oh.dealOverhaulSpellDamage(caster, e, ab, finalDmg, DamageTypes.MAGICAL);
                if (this.hasShard && !e.IsNull() && e.IsAlive() && !e.IsMagicImmune()) {
                    e.AddNewModifier(caster, ab, "modifier_ot_oh_ls_open_wounds", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, this.woundsDur),
                    });
                }
            }
        }
    }
}

// ============================================================================
// GROUP 2: Nature's Prophet (Sylvan Transit RD), Io (Astral Anchor RD, Harmonic Relocate RD)
// ============================================================================

function registerBatchDGroup2(): void {
    // ------------------------------------------------------------------------
    // 3. NATURE'S PROPHET — `ot_furion_teleportation` (`furion_oldgrowth_step`)
    // ------------------------------------------------------------------------

    @registerAbility("ot_furion_teleportation")
    class ot_furion_teleportation extends BaseAbility {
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
            const rawPos = GetGroundPosition(Int.resolvePos(target, cursor, origin), caster);

            const radius = Int.sv(this, "radius", 375);
            const burstDmg = Oh.special(this, "burst_damage");
            const slowPct = Int.sv(this, "slow_pct", 30);
            const slowDur = Int.sv(this, "slow_duration", 2.5);
            const barrierAmt = Oh.special(this, "barrier_amount");
            const buffDur = Int.sv(this, "buff_duration", 6.0);
            const atkCount = math.max(1, math.floor(Int.sv(this, "attack_count", 3)));
            const volleyBase = Oh.special(this, "bonus_magic_damage");
            const perNature = Oh.special(this, "dps_per_tree");
            const treeCount = math.max(1, math.floor(Int.sv(this, "target_count", 2)));
            const treeDur = Int.sv(this, "duration", 6.0);

            const enemiesAtCursor = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), rawPos, radius, true);
            const isEnemyTargeted =
                (target !== undefined && !target.IsNull() && target.GetTeamNumber() !== caster.GetTeamNumber()) ||
                enemiesAtCursor.length > 0;

            let ambushPos = rawPos;
            let landPos = rawPos;
            const atkRange = math.max(300, caster.Script_GetAttackRange());
            if (isEnemyTargeted) {
                if (target !== undefined && !target.IsNull()) ambushPos = target.GetAbsOrigin();
                // AI-safe flanking kite position at ~80% attack range away from the enemy cluster (never suiciding into melee).
                const kiteDist = math.min(620, math.max(280, atkRange * 0.8));
                let dx = origin.x - ambushPos.x;
                let dy = origin.y - ambushPos.y;
                const d = math.sqrt(dx * dx + dy * dy);
                if (d < 40) {
                    const fwd = caster.GetForwardVector();
                    dx = -fwd.x;
                    dy = -fwd.y;
                } else {
                    dx /= d;
                    dy /= d;
                }
                landPos = GetGroundPosition(
                    Vector(ambushPos.x + dx * kiteDist, ambushPos.y + dy * kiteDist, ambushPos.z),
                    caster,
                );
            } else {
                const nearCluster = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), rawPos, 950, true);
                const closest = Oh.pickClosestEnemy(nearCluster, rawPos.x, rawPos.y);
                if (closest !== undefined && !closest.IsNull()) ambushPos = closest.GetAbsOrigin();
            }

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (!Int.isProjectedCast(caster) && !caster.IsRooted() && !Oh.isDisplacementImmuneUnit(caster)) {
                Oh.burstFx({
                    path: "particles/econ/items/natures_prophet/natures_prophet_weapon_sufferwood/furion_teleport_sufferwood_ground.vpcf",
                    pos: origin,
                    owner: caster,
                    extraPosCps: [1],
                });
                const actualLand = Int.safeDisplaceHero(caster, landPos, origin);
                Oh.burstFx({
                    path: "particles/econ/items/natures_prophet/natures_prophet_weapon_sufferwood/furion_teleport_end_team_sufferwood.vpcf",
                    pos: actualLand,
                    owner: caster,
                    extraPosCps: [1, 2],
                });
            }

            Tw.getItemEventHub()?.emitCombatSound("Hero_Furion.Teleport_Appear", anchor, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/natures_prophet/natures_prophet_weapon_sufferwood/furion_teleport_end_sufferwood_bud_burst.vpcf",
                pos: ambushPos,
                owner: caster,
                extraPosCps: [1, 2],
            });

            // Warp all active friendly summons into an encircling ambush ring around ambushPos.
            const allies = Int.findTangibleAllies(caster.GetTeamNumber(), origin, 1600);
            const summons: CDOTA_BaseNPC[] = [];
            for (let i = 0; i < allies.length && summons.length < 8; i++) {
                const a = allies[i];
                if (a === caster || a === anchor || a.IsHero()) continue;
                const nm = a.GetUnitName();
                if (a.IsSummoned() || string.find(nm, "treant", 1, true)[0] !== undefined) {
                    summons.push(a);
                }
            }
            const ambushEnemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), ambushPos, radius, true);
            const focusEnemy = Oh.pickClosestEnemy(ambushEnemies, ambushPos.x, ambushPos.y);
            for (let i = 0; i < summons.length; i++) {
                const s = summons[i];
                const ang = (2.0 * math.pi * i) / summons.length;
                const ringPos = GetGroundPosition(
                    Vector(ambushPos.x + math.cos(ang) * 115, ambushPos.y + math.sin(ang) * 115, ambushPos.z),
                    s,
                );
                FindClearSpaceForUnit(s, ringPos, true);
                if (focusEnemy !== undefined) Int.focusSummonOnTarget(s, focusEnemy);
            }

            // If fewer than 2 summons warped, sprout temporary Living Trees around ambushPos (feeds Spirit of the Forest & Force of Nature).
            let treesSprouted = 0;
            if (summons.length < 2) {
                for (let i = 0; i < treeCount; i++) {
                    const ang = (2.0 * math.pi * i) / treeCount;
                    const tPos = GetGroundPosition(
                        Vector(ambushPos.x + math.cos(ang) * 155, ambushPos.y + math.sin(ang) * 155, ambushPos.z),
                        caster,
                    );
                    CreateTempTree(tPos, treeDur);
                    treesSprouted += 1;
                }
            }

            for (let i = 0; i < ambushEnemies.length; i++) {
                const e = ambushEnemies[i];
                Oh.dealOverhaulSpellDamage(caster, e, this, burstDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    Oh.applyGenericMsSlow(e, caster, this, slowPct, slowDur);
                }
            }

            if (!anchor.IsNull() && anchor.IsAlive()) {
                Oh.applyOverhaulAllBarrier(anchor, caster, this, barrierAmt, buffDur);
                const natureCount = math.min(8, summons.length + treesSprouted);
                anchor.AddNewModifier(caster, this, "modifier_ot_oh_furion_transit_volley", {
                    duration: buffDur,
                    charges: atkCount,
                    dmg: volleyBase + natureCount * perNature,
                });
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_furion_transit_volley")
    class modifier_ot_oh_furion_transit_volley extends BaseModifier {
        private volleyDmg = 0;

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
            return "furion_teleportation";
        }
        OnCreated(params?: { charges?: number; dmg?: number }): void {
            if (!Tw.IS_SRV) return;
            this.volleyDmg = params?.dmg ?? 0;
            this.SetStackCount(math.max(1, math.floor(params?.charges ?? 3)));
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/natures_prophet/natures_prophet_ti9_immortal/natures_prophet_ti9_immortal_flowers.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControlEnt(fx, 1, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                this.AddParticle(fx, false, false, -1, false, false);
                Tw.getItemEventHub()?.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onOwnerAttack, true);
            }
        }
        OnRefresh(params?: { charges?: number; dmg?: number }): void {
            if (!Tw.IS_SRV) return;
            if (params?.dmg !== undefined) this.volleyDmg = params.dmg;
            if (params?.charges !== undefined) this.SetStackCount(math.max(1, math.floor(params.charges)));
        }
        private onOwnerAttack(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
            const p = this.GetParent();
            const caster = this.GetCaster() ?? p;
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                caster === undefined ||
                caster.IsNull() ||
                tgt.GetTeamNumber() === p.GetTeamNumber() ||
                tgt.IsBuilding() ||
                tgt.IsInvulnerable()
            ) {
                return;
            }
            const rem = this.GetStackCount();
            if (rem <= 0) {
                this.Destroy();
                return;
            }
            const ab = this.GetAbility();
            const tp = tgt.GetAbsOrigin();
            Oh.dealOverhaulSpellDamage(caster, tgt, ab, this.volleyDmg, DamageTypes.MAGICAL);
            // Bounce to 1 additional nearby enemy within 350u for crisp Nature Volley AoE feel.
            if (!p.IsNull() && p.IsAlive() && !caster.IsNull() && caster.IsAlive()) {
                const liveAb = ab !== undefined && !ab.IsNull() ? ab : undefined;
                const near = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), tp, 350, true);
                for (let i = 0; i < near.length; i++) {
                    if (near[i] !== tgt && !near[i].IsNull() && near[i].IsAlive()) {
                        Oh.dealOverhaulSpellDamage(caster, near[i], liveAb, this.volleyDmg, DamageTypes.MAGICAL);
                        break;
                    }
                }
            }
            if (!this.IsNull()) {
                if (rem <= 1) {
                    this.Destroy();
                } else {
                    this.SetStackCount(rem - 1);
                }
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }

    // ------------------------------------------------------------------------
    // 4. IO — `ot_wisp_tether` (`wisp_astral_bond` — Astral Anchor RD + Shard)
    // ------------------------------------------------------------------------

    @registerAbility("ot_wisp_tether")
    class ot_wisp_tether extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 300);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (anchor.IsNull() || !anchor.IsAlive()) return;
            const aPos = anchor.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();

            const linkDur = Int.sv(this, "link_duration", 8.0);
            const resRad = Int.sv(this, "radius", 300);
            const msPct = Int.sv(this, "bonus_ms_pct", 10);
            const healPerSec = Oh.special(this, "heal_per_sec");
            const healAmpPct = Int.sv(this, "tether_heal_amp", 60);
            const beamDps = Oh.special(this, "beam_dps");
            const beamSlow = Int.sv(this, "beam_slow_pct", 30);
            const tickInt = math.max(0.25, Int.sv(this, "tick_interval", 0.5));
            const maxResBurst = Oh.special(this, "max_burst_damage");
            const hasShard = Int.hasShard(caster);
            const shardDpsBonus = hasShard ? Int.sv(this, "shard_bonus_damage_pct", 100) : 0;
            const shardHealPct = hasShard ? Int.sv(this, "beam_heal_pct", 50) : 0;

            Tw.getItemEventHub()?.emitCombatSound("Hero_Wisp.Tether", anchor, 0.15, 2);

            // Replace any previous tether cleanly (avoiding orphaned beacons).
            const prevBond = anchor.FindModifierByName("modifier_ot_oh_wisp_bond_buff");
            if (prevBond !== undefined && !prevBond.IsNull()) {
                prevBond.Destroy();
            }

            let peerEnt: CDOTA_BaseNPC | undefined;
            let isBeacon = 0;

            // Friendly summon/ally latch: pull Io closer if >400u away.
            if (
                target !== undefined &&
                !target.IsNull() &&
                target.IsAlive() &&
                target !== anchor &&
                target !== caster &&
                target.GetTeamNumber() === caster.GetTeamNumber() &&
                !target.IsBuilding() &&
                !target.IsOther()
            ) {
                peerEnt = target;
                const tp = target.GetAbsOrigin();
                const dx = tp.x - aPos.x;
                const dy = tp.y - aPos.y;
                const dist = math.sqrt(dx * dx + dy * dy);
                if (dist > 400 && !Int.isProjectedCast(caster)) {
                    const pullPos = Vector(tp.x - (dx / dist) * 240, tp.y - (dy / dist) * 240, tp.z);
                    Int.safeDisplaceHero(anchor, pullPos, aPos);
                }
            } else {
                // Solo default / ground / enemy target: plant an untargetable Astral Beacon past enemy or at cursor.
                let bPos: Vector;
                if (target !== undefined && !target.IsNull() && target.GetTeamNumber() !== caster.GetTeamNumber()) {
                    const ep = target.GetAbsOrigin();
                    let dx = ep.x - aPos.x;
                    let dy = ep.y - aPos.y;
                    const dist = math.sqrt(dx * dx + dy * dy);
                    if (dist < 20) {
                        const fwd = anchor.GetForwardVector();
                        dx = fwd.x;
                        dy = fwd.y;
                    } else {
                        dx /= dist;
                        dy /= dist;
                    }
                    const reach = math.min(850, dist + 420);
                    bPos = GetGroundPosition(Vector(aPos.x + dx * reach, aPos.y + dy * reach, aPos.z), caster);
                } else {
                    const raw = Int.resolvePos(undefined, cursor, Vector(aPos.x + anchor.GetForwardVector().x * 520, aPos.y + anchor.GetForwardVector().y * 520, aPos.z));
                    const dx = raw.x - aPos.x;
                    const dy = raw.y - aPos.y;
                    const dist = math.sqrt(dx * dx + dy * dy);
                    if (dist > 850) {
                        bPos = GetGroundPosition(Vector(aPos.x + (dx / dist) * 850, aPos.y + (dy / dist) * 850, aPos.z), caster);
                    } else if (dist < 160) {
                        const fwd = anchor.GetForwardVector();
                        bPos = GetGroundPosition(Vector(aPos.x + fwd.x * 460, aPos.y + fwd.y * 460, aPos.z), caster);
                    } else {
                        bPos = GetGroundPosition(raw, caster);
                    }
                }
                const beacon = CreateModifierThinker(
                    caster,
                    this,
                    "modifier_ot_oh_wisp_beacon_thinker",
                    { duration: linkDur },
                    bPos,
                    caster.GetTeamNumber(),
                    false,
                );
                Oh.registerTransientOverhaulEntity(beacon);
                peerEnt = beacon;
                isBeacon = 1;
            }

            if (peerEnt === undefined || peerEnt.IsNull()) return;
            anchor.AddNewModifier(caster, this, "modifier_ot_oh_wisp_bond_buff", {
                duration: linkDur,
                peer: Oh.entIdxOf(peerEnt),
                bcn: isBeacon,
                rad: resRad,
                ms: msPct,
                hps: healPerSec,
                amp: healAmpPct,
                dps: beamDps * (1.0 + shardDpsBonus * 0.01),
                slow: beamSlow,
                ti: tickInt,
                cap: maxResBurst,
                sh_hpct: shardHealPct,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_wisp_beacon_thinker")
    class modifier_ot_oh_wisp_beacon_thinker extends BaseModifier {
        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            const fx = Oh.createSpellParticle(
                "particles/econ/items/wisp/calavera/io_calavera_relocate_channel.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(this.GetCaster()),
            );
            ParticleManager.SetParticleControl(fx, 0, p.GetAbsOrigin());
            this.AddParticle(fx, false, false, -1, false, false);
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) Oh.safeRemoveOverhaulUnit(this.GetParent());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_wisp_bond_buff")
    class modifier_ot_oh_wisp_bond_buff extends BaseModifier {
        private readonly sustainCredit = new HealCredit(this);
        private readonly beamCredit = new HealCredit(this);
        private readonly echoCredit = new HealCredit(this);
        private peer?: CDOTA_BaseNPC;
        private isBeacon = false;
        private resRad = 300;
        private msPct = 10;
        private healPerSec = 25;
        private healAmpFrac = 0.6;
        private effBeamDps = 55;
        private beamSlow = 30;
        private tickInt = 0.5;
        private maxResBurst = 160;
        private shardHealFrac = 0;
        private inTetherHeal = false;
        private lastEchoAt = -99;
        private readonly txScratch: { ms: number } = { ms: 10 };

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
            return "wisp_tether";
        }
        public getTetheredSummon(): CDOTA_BaseNPC | undefined {
            if (this.isBeacon || this.peer === undefined || this.peer.IsNull() || !this.peer.IsAlive()) return undefined;
            return this.peer;
        }
        OnCreated(params?: {
            peer?: number;
            bcn?: number;
            rad?: number;
            ms?: number;
            hps?: number;
            amp?: number;
            dps?: number;
            slow?: number;
            ti?: number;
            cap?: number;
            sh_hpct?: number;
        }): void {
            const ab = this.GetAbility();
            this.msPct = params?.ms ?? Int.sv(ab, "bonus_ms_pct", 10);
            if (!Tw.IS_SRV) return;
            this.SetHasCustomTransmitterData(true);
            this.isBeacon = (params?.bcn ?? 0) === 1;
            this.resRad = params?.rad ?? Int.sv(ab, "radius", 300);
            this.healPerSec = params?.hps ?? Oh.special(ab, "heal_per_sec");
            this.healAmpFrac = (params?.amp ?? Int.sv(ab, "tether_heal_amp", 60)) * 0.01;
            this.effBeamDps = params?.dps ?? Oh.special(ab, "beam_dps");
            this.beamSlow = params?.slow ?? Int.sv(ab, "beam_slow_pct", 30);
            this.tickInt = math.max(0.25, params?.ti ?? Int.sv(ab, "tick_interval", 0.5));
            this.maxResBurst = params?.cap ?? Oh.special(ab, "max_burst_damage");
            this.shardHealFrac = (params?.sh_hpct ?? 0) * 0.01;
            this.inTetherHeal = false;
            this.lastEchoAt = -99;

            const idx = params?.peer ?? 0;
            if (idx > 0) {
                const ent = EntIndexToHScript(idx as EntityIndex) as CDOTA_BaseNPC | undefined;
                if (ent !== undefined && !ent.IsNull()) this.peer = ent;
            }
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || this.peer === undefined || this.peer.IsNull()) {
                this.Destroy();
                return;
            }
            const fx = Oh.createSpellParticle(
                "particles/econ/items/wisp/calavera/io_calavera_tether.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                Int.fxOwner(this.GetCaster() ?? p),
            );
            setPfxControlEntHitloc(fx, 0, p);
            setPfxControlEntHitloc(fx, 1, this.peer);
            ParticleManager.SetParticleControlEnt(
                fx,
                3,
                this.peer,
                ParticleAttachment.ABSORIGIN_FOLLOW,
                "",
                this.peer.GetAbsOrigin(),
                true,
            );
            this.AddParticle(fx, false, false, -1, false, false);
            this.SendBuffRefreshToClients();
            this.StartIntervalThink(this.tickInt);
        }
        AddCustomTransmitterData(): { ms: number } {
            this.txScratch.ms = this.msPct;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data: { ms?: number }): void {
            data = unpackNumbers(data);
            if (data?.ms !== undefined) this.msPct = data.ms;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BD.wispBondFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.ON_HEAL_RECEIVED,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return this.msPct;
        }
        OnTooltip(): number {
            return this.msPct;
        }
        OnHealReceived(event: ModifierHealEvent): void {
            if (!Tw.IS_SRV || this.inTetherHeal) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !p.IsAlive() || event.unit !== p) return;
            const gain = event.gain ?? 0;
            if (gain <= 0.1) return;
            const now = GameRules.GetGameTime();
            if (now - this.lastEchoAt < 0.5) return;
            const peer = this.peer;
            const caster = this.GetCaster() ?? p;
            if (peer === undefined || peer.IsNull() || caster === undefined || caster.IsNull() || !Int.isCombatActive(caster)) {
                return;
            }
            this.lastEchoAt = now;
            const ab = this.GetAbility();
            const echoed = gain * this.healAmpFrac;
            if (!this.isBeacon && peer.IsAlive()) {
                this.inTetherHeal = true;
                Int.healUnit(peer, ab, echoed, this.echoCredit);
                this.inTetherHeal = false;
            }
            // Starlight Resonance shock around the Astral Beacon / tethered ally (flagged NO_SPELL_LIFESTEAL).
            const resDmg = math.min(this.maxResBurst, echoed * 0.65);
            if (resDmg >= 1) {
                const bp = peer.GetAbsOrigin();
                const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), bp, this.resRad, true);
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    Oh.dealOverhaulSpellDamage(
                        caster,
                        e,
                        ab,
                        resDmg,
                        DamageTypes.MAGICAL,
                        DamageFlag.NO_SPELL_LIFESTEAL,
                    );
                }
            }
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const caster = this.GetCaster() ?? p;
            const peer = this.peer;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                caster === undefined ||
                caster.IsNull() ||
                peer === undefined ||
                peer.IsNull() ||
                (!this.isBeacon && !peer.IsAlive()) ||
                !Int.isCombatActive(caster)
            ) {
                this.Destroy();
                return;
            }
            const hp = p.GetAbsOrigin();
            const pp = peer.GetAbsOrigin();
            const distSq = (pp.x - hp.x) * (pp.x - hp.x) + (pp.y - hp.y) * (pp.y - hp.y);
            // Uncapped leash during Harmonic Relocate foray so Tether slices the entire battlefield!
            if (distSq > 1000 * 1000 && !p.HasModifier("modifier_ot_oh_wisp_relocate_foray")) {
                this.Destroy();
                return;
            }
            const ab = this.GetAbility();
            const tickHeal = this.healPerSec * this.tickInt;
            if (tickHeal > 0) {
                this.inTetherHeal = true;
                Int.healUnit(p, ab, tickHeal, this.sustainCredit);
                if (!this.isBeacon && peer.IsAlive()) {
                    Int.healUnit(peer, ab, tickHeal, this.sustainCredit);
                }
                this.inTetherHeal = false;
            }

            // Single unified 2 Hz FindUnitsInLine beam check (0 overlapping circles).
            const beamDmg = this.effBeamDps * this.tickInt;
            const lineUnits = FindUnitsInLine(
                caster.GetTeamNumber(),
                hp,
                pp,
                undefined,
                140,
                UnitTargetTeam.ENEMY,
                UnitTargetType.HERO + UnitTargetType.BASIC,
                UnitTargetFlags.NONE,
            );
            let beamDealt = 0;
            for (let k = 0; k < lineUnits.length; k++) {
                const e = lineUnits[k];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable() || e.IsMagicImmune()) continue;
                beamDealt += Oh.dealOverhaulSpellDamage(
                    caster,
                    e,
                    ab,
                    beamDmg,
                    DamageTypes.MAGICAL,
                    DamageFlag.NO_SPELL_LIFESTEAL,
                );
                if (!e.IsNull() && e.IsAlive()) {
                    Oh.applyGenericMsSlow(e, caster, ab, this.beamSlow, this.tickInt + 0.35);
                    if (Tw.allowImpactFx(k)) {
                        Oh.burstFx({
                            path: "particles/econ/items/wisp/calavera/io_calavera_attack_explosion.vpcf",
                            pos: e.GetAbsOrigin(),
                            owner: caster,
                            extraPosCps: [1, 3],
                        });
                    }
                }
            }
            if (beamDealt > 0 && this.shardHealFrac > 0) {
                this.inTetherHeal = true;
                Int.healUnit(p, ab, beamDealt * this.shardHealFrac, this.beamCredit);
                this.inTetherHeal = false;
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            if (this.isBeacon && this.peer !== undefined && !this.peer.IsNull()) {
                Oh.safeRemoveOverhaulUnit(this.peer);
            }
            this.peer = undefined;
        }
    }

    // ------------------------------------------------------------------------
    // 5. IO — `ot_wisp_relocate` (`wisp_starfall_descent` — Harmonic Relocate RD)
    // ------------------------------------------------------------------------

    @registerAbility("ot_wisp_relocate")
    class ot_wisp_relocate extends BaseAbility {
        GetBehavior(): AbilityBehavior | Uint64 {
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && caster.HasModifier("modifier_ot_oh_wisp_relocate_foray")) {
                return AbilityBehavior.NO_TARGET | AbilityBehavior.IMMEDIATE | AbilityBehavior.DONT_RESUME_ATTACK;
            }
            return AbilityBehavior.POINT | AbilityBehavior.AOE;
        }
        GetAOERadius(): number {
            return Int.sv(this, "radius", 380);
        }
        GetManaCost(level: number): number {
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && caster.HasModifier("modifier_ot_oh_wisp_relocate_foray")) {
                return 0;
            }
            return super.GetManaCost(level);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (anchor.IsNull() || !anchor.IsAlive()) return;

            // Early Phase 2 recast: immediately snap back to Return Portal.
            const foray = anchor.FindModifierByName("modifier_ot_oh_wisp_relocate_foray");
            if (foray !== undefined && !foray.IsNull()) {
                foray.Destroy();
                return;
            }

            const origin = anchor.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const pos = GetGroundPosition(Int.resolvePos(target, cursor, origin), caster);

            const radius = Int.sv(this, "radius", 380);
            const starDmg = Oh.special(this, "starfall_damage");
            const stunDur = Int.sv(this, "stun_duration", 1.25);
            const forayDur = Int.sv(this, "duration", 3.5);
            const stopHpPct = Int.sv(this, "stop_hp_pct", 15);
            const healAmt = Oh.special(this, "heal_amount");
            const restorePct = Int.sv(this, "restore_pct", 50);
            const collapseDmg = Oh.special(this, "collapse_damage");

            // Plant Return Portal at departure origin (leaving any active Astral Beacon anchored!).
            const portal = CreateModifierThinker(
                caster,
                this,
                "modifier_ot_oh_wisp_return_portal",
                { duration: forayDur + 0.5 },
                origin,
                caster.GetTeamNumber(),
                false,
            );
            Oh.registerTransientOverhaulEntity(portal);

            // Warp Io (+ tethered allied summon if any) to target position.
            const landPos = Int.isProjectedCast(caster) ? pos : Int.safeDisplaceHero(anchor, pos, origin);
            const bondMod = anchor.FindModifierByName("modifier_ot_oh_wisp_bond_buff") as
                | modifier_ot_oh_wisp_bond_buff
                | undefined;
            const tetheredSummon = bondMod !== undefined && !bondMod.IsNull() ? bondMod.getTetheredSummon() : undefined;
            if (tetheredSummon !== undefined && !tetheredSummon.IsNull() && tetheredSummon.IsAlive()) {
                FindClearSpaceForUnit(tetheredSummon, landPos, true);
            }

            Tw.getItemEventHub()?.emitCombatSound("Hero_Wisp.Relocate", anchor, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/wisp/calavera/io_calavera_relocate_teleport.vpcf",
                pos: landPos,
                owner: caster,
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), landPos, radius, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                Oh.dealOverhaulSpellDamage(caster, e, this, starDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive() && !e.IsMagicImmune()) {
                    e.AddNewModifier(caster, this, "modifier_stunned", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, stunDur),
                    });
                }
            }

            if (!Int.isProjectedCast(caster)) {
                this.EndCooldown();
                this.StartCooldown(0.45);
            }
            anchor.AddNewModifier(caster, this, "modifier_ot_oh_wisp_relocate_foray", {
                duration: forayDur,
                rx: origin.x,
                ry: origin.y,
                rz: origin.z,
                p_ent: Oh.entIdxOf(portal),
                r: radius,
                shp: stopHpPct,
                ha: healAmt,
                rp: restorePct,
                cdmg: collapseDmg,
                proj: Int.isProjectedCast(caster) ? 1 : 0,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_wisp_return_portal")
    class modifier_ot_oh_wisp_return_portal extends BaseModifier {
        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            const pos = p.GetAbsOrigin();
            const fx = Oh.createSpellParticle(
                "particles/econ/items/wisp/calavera/io_calavera_relocate_marker.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(this.GetCaster()),
            );
            ParticleManager.SetParticleControl(fx, 0, pos);
            ParticleManager.SetParticleControl(fx, 1, pos);
            this.AddParticle(fx, false, false, -1, false, false);
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) Oh.safeRemoveOverhaulUnit(this.GetParent());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_wisp_relocate_foray")
    class modifier_ot_oh_wisp_relocate_foray extends BaseModifier {
        private readonly rewindCredit = new HealCredit(this);
        private rx = 0;
        private ry = 0;
        private rz = 128;
        private portalIdx = -1;
        private rad = 380;
        private stopHpPct = 15;
        private healAmt = 200;
        private restoreFrac = 0.5;
        private collapseDmg = 160;
        private isProj = false;
        private takenDmg = 0;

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
            return "wisp_relocate";
        }
        OnCreated(params?: {
            rx?: number;
            ry?: number;
            rz?: number;
            p_ent?: number;
            r?: number;
            shp?: number;
            ha?: number;
            rp?: number;
            cdmg?: number;
            proj?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            this.rx = params?.rx ?? 0;
            this.ry = params?.ry ?? 0;
            this.rz = params?.rz ?? 128;
            this.portalIdx = params?.p_ent ?? -1;
            this.rad = params?.r ?? 380;
            this.stopHpPct = params?.shp ?? 15;
            this.healAmt = params?.ha ?? 200;
            this.restoreFrac = (params?.rp ?? 50) * 0.01;
            this.collapseDmg = params?.cdmg ?? 160;
            this.isProj = (params?.proj ?? 0) === 1;
            this.takenDmg = 0;

            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/wisp/wisp_relocate_channel_ti7.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControlEnt(fx, 1, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                ParticleManager.SetParticleControlEnt(fx, 3, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                this.AddParticle(fx, false, false, -1, false, false);
                Tw.getItemEventHub()?.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onForayDamaged, true);
            }
        }
        private onForayDamaged(ev: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || ev === undefined) return;
            const dmg = ev.damage ?? 0;
            if (dmg <= 0) return;
            this.takenDmg += dmg;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull() && p.IsAlive()) {
                const maxHp = p.GetMaxHealth();
                if (maxHp > 0 && p.GetHealth() * 100 <= maxHp * this.stopHpPct) {
                    this.Destroy();
                }
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const caster = this.GetCaster() ?? p;
            const ab = this.GetAbility();
            Tw.getItemEventHub()?.unsubscribeMod(p, this);

            if (!this.isProj && ab !== undefined && !ab.IsNull()) {
                const cd = ab.GetEffectiveCooldown(math.max(0, ab.GetLevel() - 1));
                ab.EndCooldown();
                if (cd > 0) ab.StartCooldown(cd);
            }

            if (this.portalIdx > 0) {
                const portalEnt = EntIndexToHScript(this.portalIdx as EntityIndex);
                if (portalEnt !== undefined && !portalEnt.IsNull()) {
                    Oh.safeRemoveOverhaulUnit(portalEnt);
                }
            }

            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                caster === undefined ||
                caster.IsNull() ||
                !Int.isCombatActive(caster)
            ) {
                return;
            }

            const departPos = p.GetAbsOrigin();
            const returnPos = GetGroundPosition(Vector(this.rx, this.ry, this.rz), p);

            // Hard dispel + snap back to Return Portal.
            p.Purge(false, true, false, true, true);
            if (!this.isProj) {
                Int.safeDisplaceHero(p, returnPos, departPos);
            }

            Tw.getItemEventHub()?.emitCombatSound("Hero_Wisp.Return", p, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/wisp/calavera/io_calavera_relocate_teleport_out.vpcf",
                pos: departPos,
                owner: caster,
                extraPosCps: [3],
            });
            Oh.burstFx({
                path: "particles/econ/items/wisp/calavera/io_calavera_relocate_teleport_out.vpcf",
                pos: returnPos,
                owner: caster,
                extraPosCps: [3],
            });

            // Dual-portal collapse damage (deduplicated if overlapping).
            const hitSet: Record<number, true | undefined> = {};
            const e1 = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), departPos, this.rad, true);
            for (let i = 0; i < e1.length; i++) {
                const idx = Oh.entIdxOf(e1[i]);
                if (idx >= 0) hitSet[idx] = true;
                Oh.dealOverhaulSpellDamage(caster, e1[i], ab, this.collapseDmg, DamageTypes.MAGICAL);
            }
            const e2 = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), returnPos, this.rad, true);
            for (let i = 0; i < e2.length; i++) {
                const idx = Oh.entIdxOf(e2[i]);
                if (idx >= 0 && hitSet[idx] === true) continue;
                Oh.dealOverhaulSpellDamage(caster, e2[i], ab, this.collapseDmg, DamageTypes.MAGICAL);
            }

            // Rewind heal on Io + nearby allies.
            const rewindHeal = math.min(p.GetMaxHealth(), this.healAmt + this.takenDmg * this.restoreFrac);
            const allies = Int.findTangibleAllies(caster.GetTeamNumber(), returnPos, this.rad);
            let hitParent = false;
            for (let i = 0; i < allies.length; i++) {
                if (allies[i] === p) hitParent = true;
                Int.healUnit(allies[i], ab, rewindHeal, this.rewindCredit);
            }
            if (!hitParent) {
                Int.healUnit(p, ab, rewindHeal, this.rewindCredit);
            }
        }
    }
}

// ============================================================================
// GROUP 3: Rubick (Grand Magus Mimicry KF + Scepter + Shard)
// ============================================================================

function registerBatchDGroup3(): void {
    // ------------------------------------------------------------------------
    // 6. RUBICK — `ot_rubick_spell_steal` (`rubick_grand_mimicry`)
    // ------------------------------------------------------------------------

    @registerAbility("ot_rubick_spell_steal")
    class ot_rubick_spell_steal extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 380);
        }
        GetCastRange(location: Vector, target: CDOTA_BaseNPC | undefined): number {
            const base = super.GetCastRange(location, target);
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && Int.hasScepter(caster)) {
                return base + Int.sv(this, "bonus_range", 300);
            }
            return base;
        }
        private launchStealRibbon(
            srcEnt: CDOTA_BaseNPC | undefined,
            anchor: CDOTA_BaseNPC,
            pos: Vector,
            arch: number,
            isUlt: number,
            isHex: number,
        ): void {
            if (srcEnt === undefined || srcEnt.IsNull() || srcEnt === anchor) {
                const caster = this.GetCaster();
                if (caster === undefined || caster.IsNull()) return;
                Oh.scheduleOverhaulTimer(0.15, () => {
                    if (caster.IsNull() || !caster.IsAlive() || this.IsNull()) return undefined;
                    executeRubickMimicPayoff(caster, this, arch, isUlt === 1, isHex === 1, pos);
                    return undefined;
                });
                return;
            }
            const sp = srcEnt.GetAbsOrigin();
            ProjectileManager.CreateTrackingProjectile({
                Target: anchor,
                Source: srcEnt,
                vSourceLoc: Vector(sp.x, sp.y, sp.z + 64),
                Ability: this,
                EffectName: Oh.spellParticle("particles/econ/items/rubick/rubick_arcana/rbck_arc_skeletonking_hellfireblast_trail_detail.vpcf"),
                iMoveSpeed: 1500,
                bDodgeable: false,
                bProvidesVision: false,
                ExtraData: { arch, ult: isUlt, hex: isHex, tx: pos.x, ty: pos.y, tz: pos.z },
            });
        }
        OnProjectileHit_ExtraData(
            _target: CDOTA_BaseNPC | undefined,
            _loc: Vector,
            extraData: { arch?: number; ult?: number; hex?: number; tx?: number; ty?: number; tz?: number },
        ): boolean {
            if (!Tw.IS_SRV) return true;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || !caster.IsAlive()) return true;
            const pos = Vector(extraData?.tx ?? 0, extraData?.ty ?? 0, extraData?.tz ?? 128);
            executeRubickMimicPayoff(
                caster,
                this,
                tonumber(extraData?.arch) ?? 3,
                (tonumber(extraData?.ult) ?? 0) === 1,
                (tonumber(extraData?.hex) ?? 0) === 1,
                pos,
            );
            return true;
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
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
            const pos = GetGroundPosition(Int.resolvePos(target, cursor, origin), caster);

            const radius = Int.sv(this, "radius", 380);
            const dmg = Oh.special(this, "damage");
            const echoDmg = Oh.special(this, "echo_damage");
            const echoCount = math.max(1, math.floor(Int.sv(this, "echo_count", 2)));
            const debuffDur = Int.sv(this, "debuff_duration", 6.0);
            const hasScepter = Int.hasScepter(caster);
            const anchor = Oh.resolveTangibleAllyAnchor(caster);

            // Capture steal source BEFORE opening damage so lethal opening bursts still steal properly!
            let stealSrc: CDOTA_BaseNPC | undefined =
                target !== undefined && !target.IsNull() && target.IsAlive() && target.GetTeamNumber() !== caster.GetTeamNumber()
                    ? target
                    : undefined;
            const scanPool = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, radius + 450, false);
            if (stealSrc === undefined) {
                for (let i = 0; i < scanPool.length; i++) {
                    const c = scanPool[i];
                    if (Oh.isBossUnit(c) || Oh.isCaptainOrEliteUnit(c)) {
                        stealSrc = c;
                        break;
                    }
                }
                if (stealSrc === undefined && scanPool.length > 0) stealSrc = scanPool[0];
            }
            const stolen1 = classifyRubickSteal(stealSrc);

            let secondSrc: CDOTA_BaseNPC | undefined;
            if (hasScepter) {
                for (let i = 0; i < scanPool.length; i++) {
                    if (scanPool[i] !== stealSrc && scanPool[i].IsAlive()) {
                        secondSrc = scanPool[i];
                        if (Oh.isBossUnit(secondSrc) || Oh.isCaptainOrEliteUnit(secondSrc)) break;
                    }
                }
            }
            const stolen2 =
                hasScepter && secondSrc !== undefined
                    ? classifyRubickSteal(secondSrc)
                    : { arch: stolen1.arch === 1 ? 3 : 1, isUlt: 1, isHex: 0 };

            Tw.getItemEventHub()?.emitCombatSound("Hero_Rubick.SpellSteal.Cast", caster, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/rubick/rubick_arcana/rbck_arc_sandking_epicenter_ring_mid.vpcf",
                pos,
                owner: caster,
                radiusCp: 1,
                radius,
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, radius, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                e.AddNewModifier(caster, this, "modifier_ot_oh_rubick_unravel_debuff", {
                    duration: Tw.scaleEnemyDebuffDur(caster, e, debuffDur),
                });
                Oh.dealOverhaulSpellDamage(caster, e, this, dmg, DamageTypes.MAGICAL);
            }

            // Base R steals 1 spell cleanly; Aghanim's Scepter restores Rubick's 2-spell Grand Mimicry!
            this.launchStealRibbon(stealSrc, anchor, pos, stolen1.arch, stolen1.isUlt, stolen1.isHex);
            if (hasScepter) {
                Oh.scheduleOverhaulTimer(0.18, () => {
                    if (caster.IsNull() || !caster.IsAlive() || this.IsNull() || anchor.IsNull() || !anchor.IsAlive()) {
                        return undefined;
                    }
                    const s2 = secondSrc !== undefined && !secondSrc.IsNull() && secondSrc.IsAlive() ? secondSrc : stealSrc;
                    this.launchStealRibbon(s2, anchor, pos, stolen2.arch, stolen2.isUlt, stolen2.isHex);
                    return undefined;
                });
            }

            // 2 focused Arcane Echoes (0.20s / 0.40s) instead of 6x Fade Bolt spam.
            const echoStep = 0.2;
            for (let k = 1; k <= echoCount; k++) {
                Oh.scheduleOverhaulTimer(k * echoStep, () => {
                    if (caster.IsNull() || !caster.IsAlive() || this.IsNull() || !Int.isCombatActive(caster)) {
                        return undefined;
                    }
                    const liveOrg = !anchor.IsNull() && anchor.IsAlive() ? anchor.GetAbsOrigin() : caster.GetAbsOrigin();
                    let pool = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, radius + 240, true);
                    if (pool.length === 0) {
                        pool = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), liveOrg, radius + 360, true);
                    }
                    if (pool.length === 0) return undefined;
                    const pick = pool[RandomInt(0, pool.length - 1)];
                    if (pick === undefined || pick.IsNull() || !pick.IsAlive()) return undefined;
                    const ep = pick.GetAbsOrigin();
                    Oh.burstFx({
                        path: "particles/econ/items/rubick/rubick_arcana/rbck_arc_skeletonking_hellfireblast_explosion.vpcf",
                        pos: ep,
                        owner: caster,
                        extraPosCps: [1, 3],
                    });
                    Tw.getItemEventHub()?.emitCombatSound("Hero_Rubick.SpellSteal.Target", pick, 0.12, 3);
                    pick.AddNewModifier(caster, this, "modifier_ot_oh_rubick_unravel_debuff", {
                        duration: Tw.scaleEnemyDebuffDur(caster, pick, debuffDur),
                    });
                    Oh.dealOverhaulSpellDamage(caster, pick, this, echoDmg, DamageTypes.MAGICAL);
                    return undefined;
                });
            }
        }
    }

    function classifyRubickSteal(focus: CDOTA_BaseNPC | undefined): { arch: number; isUlt: number; isHex: number } {
        if (!Tw.IS_SRV || focus === undefined || focus.IsNull()) {
            return { arch: 3, isUlt: 0, isHex: 0 };
        }
        let bestAb: CDOTABaseAbility | undefined;
        let bestScore = -1;
        const cnt = math.min(16, focus.GetAbilityCount());
        for (let i = 0; i < cnt; i++) {
            const a = focus.GetAbilityByIndex(i);
            if (a === undefined || a.IsNull() || a.GetLevel() <= 0 || a.IsPassive() || a.IsHidden()) continue;
            const nm = a.GetAbilityName();
            if (
                nm === "rubick_spell_steal" ||
                nm === "ot_rubick_spell_steal" ||
                nm === "ot_overhaul_proj_router" ||
                nm === "attribute_bonus" ||
                nm === "generic_hidden"
            ) {
                continue;
            }
            const beh = getSafeBehaviorBits(a);
            if ((beh & AbilityBehavior.TOGGLE) !== 0) continue;
            const score = (a.GetAbilityType() === AbilityTypes.ULTIMATE ? 100 : 20) + a.GetLevel() * 4;
            if (score > bestScore) {
                bestScore = score;
                bestAb = a;
            }
        }
        if (bestAb === undefined) return { arch: 3, isUlt: 0, isHex: 0 };
        const rawNm = bestAb.GetAbilityName();
        const isUlt = bestAb.GetAbilityType() === AbilityTypes.ULTIMATE ? 1 : 0;
        let code = BD.rubickArchCache[rawNm];
        if (code === undefined) {
            const nm = string.lower(rawNm);
            code = 3;
            for (let i = 0; i < BD.rubickHexKeys.length; i++) {
                if (string.find(nm, BD.rubickHexKeys[i], 1, true)[0] !== undefined) {
                    code = 1;
                    break;
                }
            }
            if (code === 3) {
                for (let i = 0; i < BD.rubickHealKeys.length; i++) {
                    if (string.find(nm, BD.rubickHealKeys[i], 1, true)[0] !== undefined) {
                        code = 2;
                        break;
                    }
                }
            }
            if (code === 3) {
                for (let i = 0; i < BD.rubickSummonKeys.length; i++) {
                    if (string.find(nm, BD.rubickSummonKeys[i], 1, true)[0] !== undefined) {
                        code = 4;
                        break;
                    }
                }
            }
            if (code === 3) {
                for (let i = 0; i < BD.rubickStunKeys.length; i++) {
                    if (string.find(nm, BD.rubickStunKeys[i], 1, true)[0] !== undefined) {
                        code = 5;
                        break;
                    }
                }
            }
            BD.rubickArchCache[rawNm] = code;
        }
        if (code === 1) return { arch: 1, isUlt, isHex: 1 };
        if (code === 5) return { arch: 1, isUlt, isHex: 0 };
        return { arch: code, isUlt, isHex: 0 };
    }

    function executeRubickMimicPayoff(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility,
        arch: number,
        isUlt: boolean,
        isHex: boolean,
        fallbackPos: Vector,
    ): void {
        if (!Tw.IS_SRV || caster.IsNull() || !caster.IsAlive() || !Int.isCombatActive(caster)) return;
        const anchor = Oh.resolveTangibleAllyAnchor(caster);
        const liveOrg = !anchor.IsNull() ? anchor.GetAbsOrigin() : caster.GetAbsOrigin();

        const baseDmg = Oh.special(ab, "damage");
        const baseRad = Int.sv(ab, "radius", 380);
        const debuffDur = Int.sv(ab, "debuff_duration", 6.0);
        const hexDur = Int.sv(ab, "hex_dur", 1.8);
        const stunDur = Int.sv(ab, "stun_dur", 1.45);
        const healRatio = Int.sv(ab, "heal_pct", 85) * 0.01;
        const slowPct = Int.sv(ab, "slow_pct", 35);
        const slowDur = Int.sv(ab, "slow_duration", 2.5);
        const hasScepter = Int.hasScepter(caster);
        const hasShard = Int.hasShard(caster);

        let mult = isUlt ? 1.15 : 0.95;
        if (hasScepter) mult *= 1.0 + Int.sv(ab, "scepter_pct_damage", 25) * 0.01;
        if (hasShard) mult *= 1.0 + Int.sv(ab, "shard_bonus_damage_pct", 25) * 0.01;
        const effRad = hasShard ? math.floor(baseRad * 1.25) : baseRad;

        let center = fallbackPos;
        const nearFallback = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), fallbackPos, effRad + 240, true);
        if (nearFallback.length === 0) {
            const nearAnchor = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), liveOrg, 900, true);
            const cl = Oh.pickClosestEnemy(nearAnchor, liveOrg.x, liveOrg.y);
            if (cl !== undefined) center = cl.GetAbsOrigin();
        }
        Tw.getItemEventHub()?.emitCombatSound("Hero_Rubick.SpellSteal.Complete", anchor, 0.15, 2);

        if (arch === 1) {
            Oh.burstFx({
                path: "particles/econ/items/rubick/rubick_arcana/rubick_arc_spell_steal_default_cubes_glow.vpcf",
                pos: center,
                owner: caster,
            });
            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, effRad, true);
            const dmg = baseDmg * 0.85 * mult;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                Oh.dealOverhaulSpellDamage(caster, e, ab, dmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive() && !e.IsMagicImmune()) {
                    e.AddNewModifier(caster, ab, isHex ? "modifier_ot_oh_rubick_hex" : "modifier_stunned", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, isHex ? hexDur : stunDur),
                    });
                }
            }
        } else if (arch === 2) {
            const healAmt = baseDmg * healRatio * mult;
            const allies = Int.findTangibleAllies(caster.GetTeamNumber(), liveOrg, 520);
            let hitAnchor = false;
            for (let i = 0; i < allies.length; i++) {
                const a = allies[i];
                if (a === anchor) hitAnchor = true;
                if (hasShard) a.Purge(false, true, false, false, false);
                Int.healUnit(a, ab, healAmt);
                Oh.applyOverhaulAllBarrier(a, caster, ab, healAmt * 0.75, 5.0);
            }
            if (!hitAnchor && !anchor.IsNull() && anchor.IsAlive()) {
                if (hasShard) anchor.Purge(false, true, false, false, false);
                Int.healUnit(anchor, ab, healAmt);
                Oh.applyOverhaulAllBarrier(anchor, caster, ab, healAmt * 0.75, 5.0);
            }
            Oh.burstFx({
                path: "particles/econ/items/rubick/rubick_arcana/rubick_arc_spell_steal_default_cubes_target_glow.vpcf",
                pos: liveOrg,
                owner: caster,
            });
            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), liveOrg, effRad, true);
            for (let i = 0; i < enemies.length; i++) {
                Oh.dealOverhaulSpellDamage(caster, enemies[i], ab, baseDmg * 0.7 * mult, DamageTypes.MAGICAL);
            }
        } else if (arch === 4) {
            const sp = GetGroundPosition(center, caster);
            const st = Oh.getSafeHeroStats(caster);
            const anchorHp = !anchor.IsNull() ? anchor.GetMaxHealth() : 0;
            const cHp = math.max(Oh.hook.constructMinHealth, anchorHp * 0.45 * (hasShard ? 1.25 : 1.0));
            const cAtk = math.max(
                Oh.hook.constructMinAttack,
                (Int.computeAnchorAtk(caster, anchor) * 0.65 + st.int * Oh.hook.constructAttackPerInt) *
                    (hasShard ? 1.25 : 1.0),
            );
            const construct = Oh.spawnRoundBoundSummon(
                caster,
                "npc_dota_necronomicon_warrior_1",
                sp,
                8.0,
                cHp,
                cAtk * 0.9,
                cAtk * 1.1,
                5,
                true,
            );
            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), sp, effRad, true);
            const focus = Oh.pickClosestEnemy(enemies, sp.x, sp.y);
            if (construct !== undefined && !construct.IsNull()) {
                construct.SetRenderColor(80, 255, 140);
                construct.SetModelScale(1.12);
                construct.AddNewModifier(caster, ab, "modifier_ot_oh_generic_summon_ai", {
                    duration: 8.0,
                    tgt: focus !== undefined ? Oh.entIdxOf(focus) : 0,
                });
            }
            Oh.burstFx({
                path: "particles/econ/items/rubick/rubick_arcana/rbck_arc_kunkka_boat_splash_end.vpcf",
                pos: sp,
                owner: caster,
                extraPosCps: [3],
            });
            for (let i = 0; i < enemies.length; i++) {
                Oh.dealOverhaulSpellDamage(caster, enemies[i], ab, baseDmg * 0.7 * mult, DamageTypes.MAGICAL);
            }
        } else {
            Oh.burstFx({
                path: "particles/econ/items/rubick/rubick_arcana/rbck_arc_sandking_epicenter.vpcf",
                pos: center,
                owner: caster,
                radiusCp: 1,
                radius: effRad,
            });
            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, effRad, true);
            const dmg = baseDmg * 1.05 * mult;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                e.AddNewModifier(caster, ab, "modifier_ot_oh_rubick_unravel_debuff", {
                    duration: Tw.scaleEnemyDebuffDur(caster, e, debuffDur),
                });
                Oh.dealOverhaulSpellDamage(caster, e, ab, dmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    Oh.applyGenericMsSlow(e, caster, ab, slowPct, slowDur);
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_rubick_unravel_debuff")
    class modifier_ot_oh_rubick_unravel_debuff extends BaseModifier {
        private magicAmp = 16;
        private readonly txScratch: { amp: number } = { amp: 16 };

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
            return "rubick_spell_steal";
        }
        private readVals(): void {
            this.magicAmp = Int.sv(this.GetAbility(), "magic_amp_pct", 16);
        }
        OnCreated(): void {
            this.readVals();
            if (!Tw.IS_SRV) return;
            this.SetHasCustomTransmitterData(true);
            this.SendBuffRefreshToClients();
        }
        OnRefresh(): void {
            this.readVals();
            if (Tw.IS_SRV) this.SendBuffRefreshToClients();
        }
        AddCustomTransmitterData(): { amp: number } {
            this.txScratch.amp = this.magicAmp;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data: { amp?: number }): void {
            data = unpackNumbers(data);
            if (data?.amp !== undefined) this.magicAmp = data.amp;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BD.rubickUnravelFuncs ??= [ModifierFunction.MAGICAL_RESISTANCE_BONUS, ModifierFunction.TOOLTIP]);
        }
        GetModifierMagicalResistanceBonus(): number {
            return -this.magicAmp;
        }
        OnTooltip(): number {
            return this.magicAmp;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_rubick_hex")
    class modifier_ot_oh_rubick_hex extends BaseModifier {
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
            return "rubick_spell_steal";
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (BD.rubickHexStates ??= {
                [ModifierState.HEXED]: true,
                [ModifierState.SILENCED]: true,
                [ModifierState.DISARMED]: true,
                [ModifierState.MUTED]: true,
            });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BD.rubickHexFuncs ??= [ModifierFunction.MOVESPEED_ABSOLUTE]);
        }
        GetModifierMoveSpeed_Absolute(): number {
            return 140;
        }
    }
}

// ============================================================================
// GROUP 4: Morphling (Syntropy Tide RD + Shard + STR/AGI Exception, Tidal Mirror RD + Scepter)
// ============================================================================

function registerBatchDGroup4(): void {
    // ------------------------------------------------------------------------
    // 7. MORPHLING — `ot_morphling_morph_agi` (`morphling_syntropy_tide`)
    // ------------------------------------------------------------------------

    @registerAbility("ot_morphling_morph_agi")
    class ot_morphling_morph_agi extends BaseAbility {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_oh_morph_syntropy_passive";
        }
        GetBehavior(): AbilityBehavior | Uint64 {
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && Int.hasShard(caster)) {
                return AbilityBehavior.NO_TARGET | AbilityBehavior.IMMEDIATE | AbilityBehavior.UNRESTRICTED;
            }
            return AbilityBehavior.NO_TARGET | AbilityBehavior.IMMEDIATE;
        }
        GetAOERadius(): number {
            return Int.sv(this, "radius", 425);
        }
        GetCooldown(level: number): number {
            const base = super.GetCooldown(level);
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && Int.hasShard(caster)) {
                const redPct = Int.sv(this, "shard_cd_reduction", 35);
                return math.max(2.0, base * (1.0 - redPct * 0.01));
            }
            return base;
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();

            const radius = Int.sv(this, "radius", 425);
            const waveDmg = Oh.special(this, "wave_damage");
            const kbDist = Int.sv(this, "knockback_distance", 220);
            const slowPct = Int.sv(this, "slow_pct", 35);
            const slowDur = Int.sv(this, "slow_duration", 2.5);
            const buffDur = Int.sv(this, "buff_duration", 5.0);
            const healPct = Int.sv(this, "heal_pct", 12);
            const drPct = Int.sv(this, "damage_reduction_pct", 18);
            const atkReq = math.max(1, math.floor(Int.sv(this, "attacks_per_proc", 3)));
            const lancePct = Int.sv(this, "splash_dps_pct", 60);
            const hasShard = Int.hasShard(caster);

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const prevMod = !anchor.IsNull() ? anchor.FindModifierByName("modifier_ot_oh_morph_syntropy_active") : undefined;
            const prevStance = prevMod !== undefined && !prevMod.IsNull() ? prevMod.GetStackCount() : 0;

            // Smart Polarity Flip: Bulwark Tide (2) when stunned/low HP/alternating from Blade; Blade Tide (1) otherwise.
            const needBulwark =
                !anchor.IsNull() &&
                (anchor.IsStunned() ||
                    anchor.IsRooted() ||
                    anchor.GetHealth() * 100 < anchor.GetMaxHealth() * 50 ||
                    prevStance === 1);
            const stance = needBulwark ? 2 : 1;

            Tw.getItemEventHub()?.emitCombatSound(
                stance === 2 ? "Hero_Morphling.MorphStrengh" : "Hero_Morphling.MorphAgi",
                caster,
                0.15,
                2,
            );
            Oh.burstFx({
                path: "particles/econ/items/morphling/tritons_revenge/tritons_revenge_splash_ring.vpcf",
                pos: origin,
                owner: caster,
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), origin, radius, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (Tw.allowImpactFx(i)) {
                    Oh.burstFx({
                        path: "particles/econ/items/morphling/morphling_dark_carnival/morphling_dark_carnival_death.vpcf",
                        pos: e.GetAbsOrigin(),
                        owner: caster,
                    });
                }
                Oh.dealOverhaulSpellDamage(caster, e, this, waveDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    Oh.applyGenericMsSlow(e, caster, this, slowPct, slowDur);
                    Int.knockbackEnemy(caster, this, e, origin.x, origin.y, origin.z, kbDist, 0.3, 35);
                }
            }

            if (!anchor.IsNull() && anchor.IsAlive()) {
                if (stance === 2) {
                    // Bulwark Tide: Weak Dispel (Shard: Strong Dispel) + Liquid Surge missing-HP heal.
                    anchor.Purge(false, true, false, hasShard, hasShard);
                    const missingHp = math.max(0, anchor.GetMaxHealth() - anchor.GetHealth());
                    Int.healUnit(anchor, this, missingHp * (healPct * 0.01));
                }
                anchor.AddNewModifier(caster, this, "modifier_ot_oh_morph_syntropy_active", {
                    duration: buffDur,
                    stance,
                    dr: drPct,
                    req: atkReq,
                    lance: waveDmg * (lancePct * 0.01),
                });
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_morph_syntropy_passive")
    class modifier_ot_oh_morph_syntropy_passive extends BaseModifier {
        private readonly saveCredit = new HealCredit(this);
        private cachedLevel = -1;
        private cachedOmgRev = -1;
        private cachedBonusAgi = 0;
        private cachedBonusStr = 0;

        IsHidden(): boolean {
            return true;
        }
        IsPermanent(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        private syncBonusStats(): void {
            const ab = this.GetAbility();
            if (ab === undefined || ab.IsNull()) {
                this.cachedLevel = 0;
                this.cachedBonusAgi = 0;
                this.cachedBonusStr = 0;
                return;
            }
            const lv = ab.GetLevel();
            if (lv <= 0) {
                this.cachedLevel = 0;
                this.cachedBonusAgi = 0;
                this.cachedBonusStr = 0;
                return;
            }
            if (Tw.IS_SRV) {
                const omgRev =
                    (globalThis as unknown as { __otServerOmgUpgradesSnap?: { rev?: number } })
                        .__otServerOmgUpgradesSnap?.rev ?? -1;
                if (lv === this.cachedLevel && omgRev === this.cachedOmgRev) return;
                this.cachedLevel = lv;
                this.cachedOmgRev = omgRev;
            } else {
                // Avoid per-frame GetFrameCount() GetSpecialValueFor churn on Client VM.
                if (lv === this.cachedLevel) return;
                this.cachedLevel = lv;
            }
            this.cachedBonusAgi = ab.GetSpecialValueFor("bonus_agi");
            this.cachedBonusStr = ab.GetSpecialValueFor("bonus_str");
        }
        OnCreated(): void {
            this.cachedLevel = -1;
            this.syncBonusStats();
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            Int.recalcHeroStats(p);
            if (p !== undefined && !p.IsNull()) {
                Tw.getItemEventHub()?.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onOwnerDamaged, true);
            }
        }
        OnRefresh(): void {
            this.cachedLevel = -1;
            this.syncBonusStats();
            Int.recalcHeroStats(this.GetParent());
        }
        private onOwnerDamaged(ev: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || ev === undefined || (ev.damage ?? 0) <= 0) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                p.PassivesDisabled() ||
                ab === undefined ||
                ab.IsNull() ||
                ab.GetLevel() <= 0 ||
                Int.isProjectedCast(p) ||
                !Oh.isActiveCombatOrFreePractice(p)
            ) {
                return;
            }
            const threshPct = Int.sv(ab, "hp_threshold_pct", 35);
            const maxHp = p.GetMaxHealth();
            if (maxHp <= 0 || p.GetHealth() * 100 > maxHp * threshPct) return;
            const pIdx = Oh.entIdxOf(p);
            const now = GameRules.GetGameTime();
            const icd = Int.sv(ab, "cleanse_icd", 18.0);
            if (pIdx >= 0 && now - (BD.morphShardCleanseAtByEnt[pIdx] ?? -99) < icd) return;
            if (pIdx >= 0) BD.morphShardCleanseAtByEnt[pIdx] = now;

            const hasShard = Int.hasShard(p);
            p.Purge(false, true, false, hasShard, hasShard);
            const healPct = Int.sv(ab, "heal_pct", 12);
            const drPct = Int.sv(ab, "damage_reduction_pct", 18);
            const missingHp = math.max(0, maxHp - p.GetHealth());
            Int.healUnit(p, ab, missingHp * (healPct * 0.01), this.saveCredit);
            Tw.getItemEventHub()?.emitCombatSound("Hero_Morphling.MorphStrengh", p, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/morphling/tritons_revenge/tritons_revenge_splash_ring.vpcf",
                pos: p.GetAbsOrigin(),
                owner: p,
            });
            p.AddNewModifier(p, ab, "modifier_ot_oh_morph_syntropy_active", {
                duration: 3.0,
                stance: 2,
                dr: drPct,
                req: 3,
                lance: 0,
            });
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BD.morphPassiveFuncs ??= [
                ModifierFunction.STATS_AGILITY_BONUS,
                ModifierFunction.STATS_STRENGTH_BONUS,
            ]);
        }
        GetModifierBonusStats_Agility(): number {
            this.syncBonusStats();
            return this.cachedBonusAgi;
        }
        GetModifierBonusStats_Strength(): number {
            this.syncBonusStats();
            return this.cachedBonusStr;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_morph_syntropy_active")
    class modifier_ot_oh_morph_syntropy_active extends BaseModifier {
        private stance = 1;
        private drPct = 18;
        private atkReq = 3;
        private atkCnt = 0;
        private lanceDmg = 0;
        private lastSpellLanceAt = -99;
        private readonly txScratch: { st: number; dr: number } = { st: 1, dr: 18 };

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
            return this.GetStackCount() === 2 ? "morphling_morph_str" : "morphling_morph_agi";
        }
        private applyParams(params?: { stance?: number; dr?: number; req?: number; lance?: number }): void {
            this.stance = params?.stance === 2 ? 2 : 1;
            this.drPct = params?.dr ?? 18;
            this.atkReq = math.max(1, math.floor(params?.req ?? 3));
            this.lanceDmg = params?.lance ?? 0;
            this.atkCnt = 0;
            this.SetStackCount(this.stance);
        }
        OnCreated(params?: { stance?: number; dr?: number; req?: number; lance?: number }): void {
            if (!Tw.IS_SRV) return;
            this.SetHasCustomTransmitterData(true);
            this.applyParams(params);
            this.lastSpellLanceAt = -99;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/events/diretide_2020/emblem/fall20_emblem_effect_attachments_blue.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControlEnt(fx, 3, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                ParticleManager.SetParticleControl(fx, 5, Vector(math.max(1.5, this.GetDuration()), 0, 0));
                this.AddParticle(fx, false, false, -1, false, false);
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onBladeAttack, true);
                    hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onBladeSpell, true);
                }
            }
            this.SendBuffRefreshToClients();
        }
        OnRefresh(params?: { stance?: number; dr?: number; req?: number; lance?: number }): void {
            if (!Tw.IS_SRV) return;
            this.applyParams(params);
            this.SendBuffRefreshToClients();
        }
        AddCustomTransmitterData(): { st: number; dr: number } {
            this.txScratch.st = this.stance;
            this.txScratch.dr = this.drPct;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data: { st?: number; dr?: number }): void {
            data = unpackNumbers(data);
            if (data?.st !== undefined) this.stance = data.st;
            if (data?.dr !== undefined) this.drPct = data.dr;
        }
        private fireHydroLance(center: Vector): void {
            const p = this.GetParent();
            const caster = this.GetCaster() ?? p;
            if (p === undefined || p.IsNull() || caster === undefined || caster.IsNull() || this.lanceDmg <= 0) return;
            const ab = this.GetAbility();
            Oh.burstFx({
                path: "particles/econ/items/morphling/morphling_dark_carnival/morphling_dark_carnival_death.vpcf",
                pos: center,
                owner: caster,
            });
            const foes = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, 240, true);
            for (let i = 0; i < foes.length; i++) {
                Oh.dealOverhaulSpellDamage(caster, foes[i], ab, this.lanceDmg, DamageTypes.MAGICAL);
            }
        }
        private onBladeAttack(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || this.stance !== 1 || params === undefined || params.target === undefined || params.target.IsNull()) {
                return;
            }
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || params.target.GetTeamNumber() === p.GetTeamNumber() || params.target.IsBuilding()) {
                return;
            }
            this.atkCnt += 1;
            if (this.atkCnt < this.atkReq) return;
            this.atkCnt = 0;
            this.fireHydroLance(params.target.GetAbsOrigin());
        }
        private onBladeSpell(event: ModifierAbilityEvent & { otSynthetic?: boolean }): void {
            if (!Tw.IS_SRV || this.stance !== 1) return;
            const p = this.GetParent();
            if (!Int.genuineOwnerSpell(p, event)) return;
            if (event.ability !== undefined && event.ability.GetAbilityName() === "ot_morphling_morph_agi") return;
            const now = GameRules.GetGameTime();
            if (now - this.lastSpellLanceAt < 0.8) return;
            this.lastSpellLanceAt = now;
            if (p === undefined || p.IsNull()) return;
            const near = Oh.queryOverhaulEnemies(p.GetTeamNumber(), p.GetAbsOrigin(), 750, true);
            const focus = Oh.pickClosestEnemy(near, p.GetAbsOrigin().x, p.GetAbsOrigin().y);
            if (focus !== undefined && !focus.IsNull()) {
                this.fireHydroLance(focus.GetAbsOrigin());
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BD.morphActiveFuncs ??= [
                ModifierFunction.INCOMING_DAMAGE_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierIncomingDamage_Percentage(): number {
            return this.stance === 2 ? -this.drPct : 0;
        }
        OnTooltip(): number {
            return this.stance === 2 ? this.drPct : 0;
        }
    }

    // ------------------------------------------------------------------------
    // 8. MORPHLING — `ot_morphling_replicate` (`morphling_hydro_mirage` — Tidal Mirror RD + Scepter)
    // ------------------------------------------------------------------------

    @registerAbility("ot_morphling_replicate")
    class ot_morphling_replicate extends BaseAbility {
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
            if (
                target !== undefined &&
                !target.IsNull() &&
                target.GetTeamNumber() !== caster.GetTeamNumber() &&
                target.TriggerSpellAbsorb(this)
            ) {
                return;
            }
            const pos = GetGroundPosition(Int.resolvePos(target, cursor, origin), caster);

            const radius = Int.sv(this, "radius", 380);
            const dmg = Oh.special(this, "damage");
            const dur = Int.sv(this, "mirage_duration", 8.0);
            const outPct = Int.sv(this, "mirage_outgoing_pct", 45);
            const echoDmg = Oh.special(this, "wave_echo_damage");
            const spellIcd = Int.sv(this, "icd", 1.0);
            const hasScepter = Int.hasScepter(caster);
            const scepterAmpPct = hasScepter ? Int.sv(this, "scepter_echo_damage_outgoing_pct", 35) : 0;

            Tw.getItemEventHub()?.emitCombatSound("Hero_Morphling.Replicate", caster, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/events/frostivus/snowman_call_aoe_ring.vpcf",
                pos,
                owner: caster,
                radiusCp: 2,
                radius,
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, radius, true);
            let mirrorVictim: CDOTA_BaseNPC | undefined =
                target !== undefined && !target.IsNull() && target.IsAlive() && target.GetTeamNumber() !== caster.GetTeamNumber()
                    ? target
                    : undefined;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (mirrorVictim === undefined && (Oh.isBossUnit(e) || Oh.isCaptainOrEliteUnit(e))) {
                    mirrorVictim = e;
                }
                Oh.dealOverhaulSpellDamage(caster, e, this, dmg, DamageTypes.MAGICAL);
            }
            if (mirrorVictim === undefined && enemies.length > 0) mirrorVictim = enemies[0];

            // Aghanim's Scepter: debuff mirrored target's armor/attack-damage/MS + fire an immediate bonus Tidal Echo Wave!
            if (hasScepter) {
                const armorShred = Int.sv(this, "armor_reduction", 6);
                const atkRed = Int.sv(this, "atk_dmg_reduction_pct", 20);
                const msSlow = Int.sv(this, "move_slow_pct", 25);
                if (mirrorVictim !== undefined && !mirrorVictim.IsNull() && mirrorVictim.IsAlive() && !mirrorVictim.IsMagicImmune()) {
                    mirrorVictim.AddNewModifier(caster, this, "modifier_ot_oh_morph_mirror_debuff", {
                        duration: Tw.scaleEnemyDebuffDur(caster, mirrorVictim, dur),
                        arm: armorShred,
                        atk: atkRed,
                        ms: msSlow,
                    });
                }
                launchTidalMirrorWave(
                    caster,
                    caster,
                    this,
                    echoDmg * (1.0 + scepterAmpPct * 0.01),
                    pos,
                );
            }

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (!anchor.IsNull() && anchor.IsAlive()) {
                anchor.AddNewModifier(caster, this, "modifier_ot_oh_morph_tidal_mirror", {
                    duration: dur,
                    out_pct: outPct * (1.0 + scepterAmpPct * 0.01),
                    wd: echoDmg * (1.0 + scepterAmpPct * 0.01),
                    icd: spellIcd,
                    sc: hasScepter ? 1 : 0,
                });
            }
        }
    }

    function launchTidalMirrorWave(
        source: CDOTA_BaseNPC,
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        dmg: number,
        aimPos?: Vector,
    ): void {
        if (!Tw.IS_SRV || source.IsNull() || caster.IsNull()) return;
        const pos = source.GetAbsOrigin();
        let dirX = 0;
        let dirY = 0;
        if (aimPos !== undefined) {
            dirX = aimPos.x - pos.x;
            dirY = aimPos.y - pos.y;
        }
        if (dirX * dirX + dirY * dirY < 25) {
            const near = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, 950, true);
            const tgt = Oh.pickClosestEnemy(near, pos.x, pos.y);
            if (tgt !== undefined && !tgt.IsNull()) {
                const tp = tgt.GetAbsOrigin();
                dirX = tp.x - pos.x;
                dirY = tp.y - pos.y;
            } else {
                const fwd = source.GetForwardVector();
                dirX = fwd.x;
                dirY = fwd.y;
            }
        }
        if (dirX * dirX + dirY * dirY < 0.01) {
            dirX = 1;
            dirY = 0;
        }
        Tw.getItemEventHub()?.emitCombatSound("Hero_Morphling.AdaptiveStrikeAgi.Cast", source, 0.14, 2);
        Oh.launchOverhaulLinearProj({
            caster,
            ability: ab,
            effectName: "particles/econ/items/morphling/morphling_dark_carnival/morphling_dark_carnival_waveform.vpcf",
            origin: Vector(pos.x, pos.y, pos.z + 32),
            dirX,
            dirY,
            distance: 620,
            speed: 1300,
            startWidth: 200,
            endWidth: 200,
            dmg,
            dmgType: DamageTypes.MAGICAL,
            onHit: (hit, _loc, slot) => {
                if (hit !== undefined && !hit.IsNull() && hit.IsAlive() && slot.caster !== undefined && !slot.caster.IsNull()) {
                    Oh.dealOverhaulSpellDamage(slot.caster, hit, slot.ability, slot.dmg, DamageTypes.MAGICAL);
                }
                return false;
            },
        });
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_morph_tidal_mirror")
    class modifier_ot_oh_morph_tidal_mirror extends BaseModifier {
        private outFrac = 0.45;
        private waveDmg = 150;
        private spellIcd = 1.0;
        private hasScepter = false;
        private lastAtkEchoAt = -99;
        private lastSpellEchoAt = -99;
        private echoCounter = 0;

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
            return "morphling_replicate";
        }
        private readParams(params?: { out_pct?: number; wd?: number; icd?: number; sc?: number }): void {
            this.outFrac = (params?.out_pct ?? 45) * 0.01;
            this.waveDmg = params?.wd ?? 150;
            this.spellIcd = math.max(0.5, params?.icd ?? 1.0);
            this.hasScepter = (params?.sc ?? 0) === 1;
        }
        OnCreated(params?: { out_pct?: number; wd?: number; icd?: number; sc?: number }): void {
            if (!Tw.IS_SRV) return;
            this.readParams(params);
            this.lastAtkEchoAt = -99;
            this.lastSpellEchoAt = -99;
            this.echoCounter = 0;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/events/diretide_2020/emblem/fall20_emblem_effect_attachments_container_blue.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControlEnt(fx, 3, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                ParticleManager.SetParticleControl(fx, 5, Vector(math.max(1.5, this.GetDuration()), 0, 0));
                this.AddParticle(fx, false, false, -1, false, false);
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onOwnerAttack, true);
                    hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onOwnerSpell, true);
                }
            }
        }
        OnRefresh(params?: { out_pct?: number; wd?: number; icd?: number; sc?: number }): void {
            if (Tw.IS_SRV) this.readParams(params);
        }
        private onOwnerAttack(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
            const p = this.GetParent();
            const caster = this.GetCaster() ?? p;
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                caster === undefined ||
                caster.IsNull() ||
                tgt.GetTeamNumber() === p.GetTeamNumber() ||
                tgt.IsBuilding() ||
                tgt.IsInvulnerable()
            ) {
                return;
            }
            const now = GameRules.GetGameTime();
            if (now - this.lastAtkEchoAt < 0.4) return;
            this.lastAtkEchoAt = now;
            const echoAtkDmg = math.max(1, (params.original_damage ?? Int.computeAnchorAtk(caster, p)) * this.outFrac);
            Oh.dealOverhaulSpellDamage(
                caster,
                tgt,
                this.GetAbility(),
                echoAtkDmg,
                DamageTypes.PHYSICAL,
                DamageFlag.NO_SPELL_AMPLIFICATION,
            );
            this.echoCounter += 1;
            if (this.hasScepter && this.echoCounter >= 3) {
                this.echoCounter = 0;
                launchTidalMirrorWave(p, caster, this.GetAbility(), this.waveDmg, tgt.GetAbsOrigin());
            }
        }
        private onOwnerSpell(event: ModifierAbilityEvent & { otSynthetic?: boolean }): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const caster = this.GetCaster() ?? p;
            if (!Int.genuineOwnerSpell(p, event)) return;
            if (event.ability !== undefined && event.ability.GetAbilityName() === "ot_morphling_replicate") return;
            if (p === undefined || p.IsNull() || !p.IsAlive() || caster === undefined || caster.IsNull()) return;
            const now = GameRules.GetGameTime();
            if (now - this.lastSpellEchoAt < this.spellIcd) return;
            this.lastSpellEchoAt = now;
            const aim =
                event.target !== undefined && !event.target.IsNull() ? event.target.GetAbsOrigin() : undefined;
            launchTidalMirrorWave(p, caster, this.GetAbility(), this.waveDmg, aim);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_morph_mirror_debuff")
    class modifier_ot_oh_morph_mirror_debuff extends BaseModifier {
        private armorShred = 6;
        private atkRed = 20;
        private msSlow = 25;
        private readonly txScratch: { arm: number; atk: number; ms: number } = { arm: 6, atk: 20, ms: 25 };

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
            return "morphling_replicate";
        }
        OnCreated(params?: { arm?: number; atk?: number; ms?: number }): void {
            if (!Tw.IS_SRV) return;
            this.SetHasCustomTransmitterData(true);
            this.armorShred = params?.arm ?? 6;
            this.atkRed = params?.atk ?? 20;
            this.msSlow = params?.ms ?? 25;
            this.SendBuffRefreshToClients();
        }
        OnRefresh(params?: { arm?: number; atk?: number; ms?: number }): void {
            if (!Tw.IS_SRV) return;
            if (params?.arm !== undefined) this.armorShred = params.arm;
            if (params?.atk !== undefined) this.atkRed = params.atk;
            if (params?.ms !== undefined) this.msSlow = params.ms;
            this.SendBuffRefreshToClients();
        }
        AddCustomTransmitterData(): { arm: number; atk: number; ms: number } {
            this.txScratch.arm = this.armorShred;
            this.txScratch.atk = this.atkRed;
            this.txScratch.ms = this.msSlow;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data: { arm?: number; atk?: number; ms?: number }): void {
            data = unpackNumbers(data);
            if (data?.arm !== undefined) this.armorShred = data.arm;
            if (data?.atk !== undefined) this.atkRed = data.atk;
            if (data?.ms !== undefined) this.msSlow = data.ms;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BD.morphDebuffFuncs ??= [
                ModifierFunction.PHYSICAL_ARMOR_BONUS,
                ModifierFunction.DAMAGEOUTGOING_PERCENTAGE,
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.TOOLTIP,
                ModifierFunction.TOOLTIP2,
            ]);
        }
        GetModifierPhysicalArmorBonus(): number {
            return -this.armorShred;
        }
        GetModifierDamageOutgoing_Percentage(): number {
            return -this.atkRed;
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.msSlow;
        }
        OnTooltip(): number {
            return this.armorShred;
        }
        OnTooltip2(): number {
            return this.atkRed;
        }
    }
}

// ============================================================================
// GROUP 5: Shared 0 Hz Summon AI, Enchantress (Sylvan Charm RD + Scepter), Meepo (Pack Ambush KF + Shard)
// ============================================================================

function registerBatchDGroup5(): void {
    // Shared 0 Hz event-driven summon focus sync (replaces 0.35s polling loops across batch_d summons).
    @registerModifier(MOD_FILE, "modifier_ot_oh_generic_summon_ai")
    class modifier_ot_oh_generic_summon_ai extends BaseModifier {
        private watchedAnchor: CDOTA_BaseNPC | undefined;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params?: { tgt?: number }): void {
            if (!Tw.IS_SRV) return;
            const u = this.GetParent();
            const caster = this.GetCaster();
            if (u === undefined || u.IsNull()) return;
            if (params?.tgt !== undefined && params.tgt > 0) {
                const initTgt = EntIndexToHScript(params.tgt as EntityIndex) as CDOTA_BaseNPC | undefined;
                Int.focusSummonOnTarget(u, initTgt);
            }
            if (caster !== undefined && !caster.IsNull()) {
                const anchor = Oh.resolveTangibleAllyAnchor(caster);
                const hub = Tw.getItemEventHub();
                if (!anchor.IsNull() && hub !== undefined) {
                    this.watchedAnchor = anchor;
                    hub.subscribeSource(anchor, "ON_ATTACK_LANDED", this, this.onAnchorAttack, true);
                    hub.subscribeTarget(anchor, "ON_DEATH", this, this.onAnchorDeath);
                }
            }
        }
        private onAnchorAttack(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            Int.focusSummonOnTarget(this.GetParent(), params.target);
        }
        private onAnchorDeath(): void {
            if (!Tw.IS_SRV) return;
            const u = this.GetParent();
            if (u !== undefined && !u.IsNull()) {
                Oh.acquireNoDraw(u, "overhaul_remove");
                Oh.getRosterBridgeLazy()?.safeRemoveEntity(u);
            }
            if (!this.IsNull()) this.Destroy();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            if (this.watchedAnchor !== undefined && !this.watchedAnchor.IsNull()) {
                Tw.getItemEventHub()?.unsubscribeMod(this.watchedAnchor, this);
            }
            this.watchedAnchor = undefined;
        }
    }

    // ------------------------------------------------------------------------
    // 9. ENCHANTRESS — `ot_enchantress_enchant` (`enchantress_sylvan_glade` — Sylvan Charm RD + Scepter)
    // ------------------------------------------------------------------------

    @registerAbility("ot_enchantress_enchant")
    class ot_enchantress_enchant extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 260);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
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
            const pos = GetGroundPosition(Int.resolvePos(target, cursor, origin), caster);

            const radius = Int.sv(this, "radius", 260);
            const dmg = Oh.special(this, "damage");
            const debuffDur = Int.sv(this, "debuff_duration", 5.0);
            const buffDur = Int.sv(this, "buff_duration", 4.5);
            const bonusRange = Int.sv(this, "bonus_attack_range", 150);
            const distScale = Oh.special(this, "distance_scale");
            const spiritDur = Int.sv(this, "dryad_duration", 12.0);
            const hpPct = Int.sv(this, "summon_health_pct", 45);
            const atkPct = Int.sv(this, "attack_damage_pct", 45);
            const hasScepter = Int.hasScepter(caster);
            const spiritCount = math.max(
                1,
                math.floor(hasScepter ? Int.sv(this, "spirit_count", 2) : Int.sv(this, "dryad_count", 1)),
            );
            const scepterImpetusPct = hasScepter ? Int.sv(this, "scepter_pct_damage", 40) : 0;

            Tw.getItemEventHub()?.emitCombatSound("Hero_Enchantress.EnchantCreep", caster, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/enchantress/enchantress_2022_immortal/enchantress_2022_immortal_ambient_flap_butterfly_sparks.vpcf",
                pos,
                owner: caster,
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, radius, true);
            let prey: CDOTA_BaseNPC | undefined =
                target !== undefined &&
                !target.IsNull() &&
                target.IsAlive() &&
                !target.IsMagicImmune() &&
                !target.IsDebuffImmune() &&
                target.GetTeamNumber() !== caster.GetTeamNumber()
                    ? target
                    : undefined;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                e.Purge(true, false, false, false, false);
                Oh.dealOverhaulSpellDamage(caster, e, this, dmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive() && !e.IsMagicImmune() && !e.IsDebuffImmune()) {
                    e.AddNewModifier(caster, this, "modifier_ot_oh_enchant_glade_debuff", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, debuffDur),
                    });
                }
            }
            if (prey === undefined) prey = Oh.pickClosestEnemy(enemies, pos.x, pos.y);
            if (prey !== undefined && !prey.IsNull() && prey.IsAlive() && !prey.IsMagicImmune() && !prey.IsDebuffImmune()) {
                prey.AddNewModifier(caster, this, "modifier_ot_oh_enchant_prey_mark", {
                    duration: Tw.scaleEnemyDebuffDur(caster, prey, debuffDur),
                    rad: radius,
                    ds: distScale,
                });
            }

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (!anchor.IsNull() && anchor.IsAlive()) {
                anchor.AddNewModifier(caster, this, "modifier_ot_oh_enchant_range_buff", {
                    duration: buffDur,
                    rng: bonusRange,
                });
            }

            const anchorHp = !anchor.IsNull() ? math.max(Oh.hook.summonMinHealth, anchor.GetMaxHealth()) : Oh.hook.summonMinHealth;
            const spiritHp = math.max(Oh.hook.summonMinHealth, anchorHp * (hpPct * 0.01));
            const spiritAtk = math.max(Oh.hook.summonMinAttack, Int.computeAnchorAtk(caster, anchor) * (atkPct * 0.01));
            const preyIdx = prey !== undefined && !prey.IsNull() ? Oh.entIdxOf(prey) : 0;

            // Spawn anchor-scaled Forest Spirit(s) near Enchantress/cursor and focus ALL friendly summons on Prey.
            for (let i = 0; i < spiritCount; i++) {
                const offset = spiritCount > 1 ? (i === 0 ? -85 : 85) : 0;
                const sp = GetGroundPosition(Vector(origin.x + offset, origin.y + 85, origin.z), caster);
                const spirit = Oh.spawnRoundBoundSummon(
                    caster,
                    "npc_dota_neutral_harpy_scout",
                    sp,
                    spiritDur,
                    spiritHp,
                    spiritAtk * 0.9,
                    spiritAtk * 1.1,
                    3,
                    true,
                );
                if (spirit !== undefined && !spirit.IsNull()) {
                    Oh.burstFx({
                        path: "particles/econ/items/enchantress/enchantress_lodestar/ench_lodestar_transform.vpcf",
                        pos: sp,
                        owner: caster,
                    });
                    spirit.SetRenderColor(150, 245, 190);
                    spirit.SetModelScale(1.1);
                    spirit.SetBaseMoveSpeed(345);
                    spirit.AddNewModifier(caster, this, "modifier_ot_oh_enchant_spirit", {
                        duration: spiritDur,
                        ds: distScale,
                        imp: scepterImpetusPct,
                    });
                    spirit.AddNewModifier(caster, this, "modifier_ot_oh_generic_summon_ai", {
                        duration: spiritDur,
                        tgt: preyIdx,
                    });
                }
            }

            if (prey !== undefined && !prey.IsNull() && prey.IsAlive()) {
                const allies = Int.findTangibleAllies(caster.GetTeamNumber(), origin, 900);
                for (let i = 0; i < allies.length; i++) {
                    const a = allies[i];
                    if (a !== caster && a !== anchor && !a.IsHero()) {
                        Int.focusSummonOnTarget(a, prey);
                    }
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_enchant_glade_debuff")
    class modifier_ot_oh_enchant_glade_debuff extends BaseModifier {
        private slowPct = 40;
        private readonly txScratch: { sp: number } = { sp: 40 };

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
            return "enchantress_enchant";
        }
        GetEffectName(): string {
            return Oh.spellParticle(
                "particles/econ/items/enchantress/enchantress_2021_crimson/enchantress_2021_crimson_ground_area.vpcf",
            );
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        private readVals(): void {
            this.slowPct = Int.sv(this.GetAbility(), "slow_pct", 40);
        }
        OnCreated(): void {
            this.readVals();
            if (!Tw.IS_SRV) return;
            this.SetHasCustomTransmitterData(true);
            this.SendBuffRefreshToClients();
        }
        OnRefresh(): void {
            this.readVals();
            if (Tw.IS_SRV) this.SendBuffRefreshToClients();
        }
        AddCustomTransmitterData(): { sp: number } {
            this.txScratch.sp = this.slowPct;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data: { sp?: number }): void {
            data = unpackNumbers(data);
            if (data?.sp !== undefined) this.slowPct = data.sp;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BD.enchantSlowFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.slowPct;
        }
        OnTooltip(): number {
            return this.slowPct;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_enchant_prey_mark")
    class modifier_ot_oh_enchant_prey_mark extends BaseModifier {
        private distScale = 0;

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
            return "enchantress_impetus";
        }
        OnCreated(params?: { rad?: number; ds?: number }): void {
            if (!Tw.IS_SRV) return;
            this.distScale = params?.ds ?? Oh.special(this.GetAbility(), "distance_scale");
            const rad = params?.rad ?? 260;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/enchantress/enchantress_2021_immortal/enchantress_2021_immortal_ground_plants.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(fx, 2, Vector(rad, 0, 0));
                this.AddParticle(fx, false, false, -1, false, false);
                Tw.getItemEventHub()?.subscribeTarget(p, "ON_ATTACK_LANDED", this, this.onPreyAttacked, true);
            }
        }
        OnRefresh(params?: { ds?: number }): void {
            if (Tw.IS_SRV && params?.ds !== undefined) this.distScale = params.ds;
        }
        private onPreyAttacked(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || this.distScale <= 0) return;
            const atk = params.attacker;
            const victim = this.GetParent();
            const caster = this.GetCaster();
            if (
                atk === undefined ||
                atk.IsNull() ||
                victim === undefined ||
                victim.IsNull() ||
                !victim.IsAlive() ||
                caster === undefined ||
                caster.IsNull() ||
                atk.GetTeamNumber() !== caster.GetTeamNumber()
            ) {
                return;
            }
            const ap = atk.GetAbsOrigin();
            const vp = victim.GetAbsOrigin();
            const dist = math.min(1200, math.sqrt((vp.x - ap.x) * (vp.x - ap.x) + (vp.y - ap.y) * (vp.y - ap.y)));
            const pureDmg = (dist * 0.01) * this.distScale;
            if (pureDmg > 0) {
                Oh.dealOverhaulSpellDamage(caster, victim, this.GetAbility(), pureDmg, DamageTypes.PURE);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_enchant_range_buff")
    class modifier_ot_oh_enchant_range_buff extends BaseModifier {
        private bonusRange = 150;
        private readonly txScratch: { rng: number } = { rng: 150 };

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
            return "enchantress_enchant";
        }
        OnCreated(params?: { rng?: number }): void {
            this.bonusRange = params?.rng ?? Int.sv(this.GetAbility(), "bonus_attack_range", 150);
            if (!Tw.IS_SRV) return;
            this.SetHasCustomTransmitterData(true);
            this.SendBuffRefreshToClients();
        }
        OnRefresh(params?: { rng?: number }): void {
            this.bonusRange = params?.rng ?? Int.sv(this.GetAbility(), "bonus_attack_range", 150);
            if (Tw.IS_SRV) this.SendBuffRefreshToClients();
        }
        AddCustomTransmitterData(): { rng: number } {
            this.txScratch.rng = this.bonusRange;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data: { rng?: number }): void {
            data = unpackNumbers(data);
            if (data?.rng !== undefined) this.bonusRange = data.rng;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BD.enchantRangeFuncs ??= [ModifierFunction.ATTACK_RANGE_BONUS, ModifierFunction.TOOLTIP]);
        }
        GetModifierAttackRangeBonus(): number {
            return this.bonusRange;
        }
        OnTooltip(): number {
            return this.bonusRange;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_enchant_spirit")
    class modifier_ot_oh_enchant_spirit extends BaseModifier {
        private distScale = 0;
        private impFrac = 0;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params?: { ds?: number; imp?: number }): void {
            if (!Tw.IS_SRV) return;
            this.distScale = params?.ds ?? 0;
            this.impFrac = (params?.imp ?? 0) * 0.01;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/events/diretide_2020/emblem/fall20_emblem_gem_green.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControlEnt(fx, 3, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                ParticleManager.SetParticleControl(fx, 5, Vector(math.max(1.5, this.GetDuration()), 0, 0));
                ParticleManager.SetParticleControl(fx, 8, Vector(1, 0, 0));
                this.AddParticle(fx, false, false, -1, false, false);
                if (this.impFrac > 0 && this.distScale > 0) {
                    Tw.getItemEventHub()?.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onSpiritAttack, true);
                }
            }
        }
        private onSpiritAttack(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
            const p = this.GetParent();
            const caster = this.GetCaster();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                caster === undefined ||
                caster.IsNull() ||
                tgt.GetTeamNumber() === p.GetTeamNumber() ||
                tgt.IsBuilding() ||
                tgt.IsInvulnerable()
            ) {
                return;
            }
            const ap = p.GetAbsOrigin();
            const tp = tgt.GetAbsOrigin();
            const dist = math.min(1200, math.sqrt((tp.x - ap.x) * (tp.x - ap.x) + (tp.y - ap.y) * (tp.y - ap.y)));
            const pureDmg = (dist * 0.01) * this.distScale * this.impFrac;
            if (pureDmg > 0) {
                Oh.dealOverhaulSpellDamage(caster, tgt, this.GetAbility(), pureDmg, DamageTypes.PURE);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }

    // ------------------------------------------------------------------------
    // 10. MEEPO — `ot_meepo_divided_we_stand` (`meepo_pack_ambush` KF + Shard)
    // ------------------------------------------------------------------------

    @registerAbility("ot_meepo_divided_we_stand")
    class ot_meepo_divided_we_stand extends BaseAbility {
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
            const pos = GetGroundPosition(Int.resolvePos(target, cursor, origin), caster);

            const radius = Int.sv(this, "radius", 375);
            const poofDmg = Oh.special(this, "poof_damage");
            const cloneCount = math.max(1, math.floor(Int.sv(this, "clone_count", 3)));
            const cloneDur = Int.sv(this, "clone_duration", 9.0);
            const cloneHp = Oh.special(this, "clone_hp");
            const cloneAtk = Oh.special(this, "clone_atk");
            const inheritFrac = Int.sv(this, "inherit_pct", 40) * 0.01;
            const rootDur = Int.sv(this, "root_duration", 1.5);
            const expiryRootDur = Int.sv(this, "root_dur", 0.75);
            const ransackHeal = Oh.special(this, "ransack_heal");
            const barrierPct = Int.sv(this, "barrier_max_hp_pct", 25);
            const lowHpPct = Int.sv(this, "low_hp_pct", 35);
            const lowHpHealPct = Int.sv(this, "low_hp_heal_pct", 25);
            const hasShard = Int.hasShard(caster);
            const flingDmg = hasShard ? Oh.special(this, "fling_damage") : 0;
            const repeatFrac = Int.sv(this, "second_target_dmg_pct", 25) * 0.01;
            const flingSlow = Int.sv(this, "slow_pct", 40);
            const flingSlowDur = Int.sv(this, "slow_duration", 2.5);

            Tw.getItemEventHub()?.emitCombatSound("Hero_Meepo.Poof.End00", caster, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/meepo/meepo_diggers_divining_rod/meepo_divining_rod_poof_end.vpcf",
                pos,
                owner: caster,
            });

            // Single spatial query reused across Poof arrival + Shard Pack-Fling (eliminates 11-query frame spike!).
            const searchRad = hasShard ? math.max(radius, 520) : radius;
            const pool = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, searchRad, true);
            const radSq = radius * radius;
            for (let i = 0; i < pool.length; i++) {
                const e = pool[i];
                const ep = e.GetAbsOrigin();
                if ((ep.x - pos.x) * (ep.x - pos.x) + (ep.y - pos.y) * (ep.y - pos.y) > radSq) continue;
                Oh.dealOverhaulSpellDamage(caster, e, this, poofDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive() && !e.IsMagicImmune()) {
                    applyMeepoEarthbind(caster, this, e, rootDur);
                }
            }

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            let sharedHp = cloneHp;
            let sharedAtk = cloneAtk;
            let sharedArmor = 5;
            if (!anchor.IsNull() && anchor.IsAlive()) {
                const aMaxHp = anchor.GetMaxHealth();
                sharedHp = cloneHp + aMaxHp * inheritFrac;
                sharedAtk = cloneAtk + Int.computeAnchorAtk(caster, anchor) * inheritFrac;
                sharedArmor = math.max(5, 5 + anchor.GetPhysicalArmorValue(false) * inheritFrac);

                Oh.applyOverhaulAllBarrier(anchor, caster, this, aMaxHp * (barrierPct * 0.01), cloneDur);
                if (anchor.GetHealth() * 100 < aMaxHp * lowHpPct) {
                    Int.healUnit(anchor, this, aMaxHp * (lowHpHealPct * 0.01));
                    Oh.burstFx({
                        path: "particles/econ/items/meepo/meepo_diggers_divining_rod/meepo_divining_rod_poof_start_arcs.vpcf",
                        pos: anchor.GetAbsOrigin(),
                        owner: caster,
                        extraPosCps: [1, 3],
                    });
                }
            }

            const unwrapped = Oh.unwrapProxyOnly(caster);
            const meepoSrc =
                !unwrapped.IsNull() && unwrapped.GetUnitName() === "npc_dota_hero_meepo"
                    ? unwrapped
                    : !anchor.IsNull() && anchor.GetUnitName() === "npc_dota_hero_meepo"
                      ? anchor
                      : undefined;
            const ownerHero = Oh.resolveIllusionOwnerHero(caster);
            const focusEnemy = Oh.pickClosestEnemy(pool, pos.x, pos.y);
            const focusIdx = focusEnemy !== undefined && !focusEnemy.IsNull() ? Oh.entIdxOf(focusEnemy) : 0;

            // Aghanim's Shard: Pack-Fling arrival toss with shared diminishing repeat multiplier (100% + 25% per extra clone).
            const flingHitCounts: Record<number, number | undefined> = {};

            for (let i = 0; i < cloneCount; i++) {
                const ang = (2.0 * math.pi * i) / cloneCount;
                const sp = GetGroundPosition(Vector(pos.x + math.cos(ang) * 105, pos.y + math.sin(ang) * 105, pos.z), caster);
                const clone = Oh.spawnRoundBoundSummon(
                    caster,
                    "npc_dota_neutral_kobold",
                    sp,
                    cloneDur,
                    sharedHp,
                    sharedAtk * 0.9,
                    sharedAtk * 1.1,
                    sharedArmor,
                    true,
                );
                if (clone !== undefined && !clone.IsNull()) {
                    Int.dressCloneFromUnit(clone, meepoSrc, ownerHero, "models/heroes/meepo/meepo.vmdl");
                    clone.SetBaseMoveSpeed(355);
                    clone.SetBaseAttackTime(1.6);
                    clone.AddNewModifier(caster, this, "modifier_ot_oh_meepo_pack_clone", {
                        duration: cloneDur,
                        pd: poofDmg,
                        r: radius,
                        rh: ransackHeal,
                        erd: expiryRootDur,
                        tgt: focusIdx,
                    });
                    if (hasShard && flingDmg > 0 && pool.length > 0) {
                        const fTgt = Oh.pickClosestEnemy(pool, sp.x, sp.y);
                        if (fTgt !== undefined && !fTgt.IsNull() && fTgt.IsAlive()) {
                            const fp = fTgt.GetAbsOrigin();
                            if (i === 0 || Tw.allowImpactFx(i)) {
                                Oh.burstFx({
                                    path: "particles/econ/items/meepo/meepo_colossal_crystal_chorus/meepo_divining_rod_poof_end_ring_warp.vpcf",
                                    pos: fp,
                                    owner: caster,
                                    extraPosCps: [1],
                                });
                            }
                            const fRadSq = 250 * 250;
                            for (let k = 0; k < pool.length; k++) {
                                const se = pool[k];
                                if (se === undefined || se.IsNull() || !se.IsAlive()) continue;
                                const sep = se.GetAbsOrigin();
                                if ((sep.x - fp.x) * (sep.x - fp.x) + (sep.y - fp.y) * (sep.y - fp.y) > fRadSq) continue;
                                const sIdx = Oh.entIdxOf(se);
                                const prevHits = sIdx >= 0 ? (flingHitCounts[sIdx] ?? 0) : 0;
                                if (sIdx >= 0) flingHitCounts[sIdx] = prevHits + 1;
                                const hitDmg = prevHits === 0 ? flingDmg : flingDmg * repeatFrac;
                                Oh.dealOverhaulSpellDamage(caster, se, this, hitDmg, DamageTypes.MAGICAL);
                                if (!se.IsNull() && se.IsAlive()) {
                                    Oh.applyGenericMsSlow(se, caster, this, flingSlow, flingSlowDur);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    function applyMeepoEarthbind(
        caster: CDOTA_BaseNPC,
        ability: CDOTABaseAbility | undefined,
        target: CDOTA_BaseNPC,
        baseDuration: number,
    ): void {
        if (!Tw.IS_SRV || target.IsNull() || !target.IsAlive() || target.IsMagicImmune()) return;
        Oh.burstFx({
            path: "particles/econ/items/meepo/meepo_colossal_crystal_chorus/meepo_divining_rod_poof_end_rays_burst.vpcf",
            pos: target.GetAbsOrigin(),
            owner: caster,
        });
        target.AddNewModifier(caster, ability, "modifier_ot_oh_meepo_earthbind", {
            duration: Tw.scaleEnemyDebuffDur(caster, target, baseDuration),
        });
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_meepo_earthbind")
    class modifier_ot_oh_meepo_earthbind extends BaseModifier {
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
            return "meepo_earthbind";
        }
        GetEffectName(): string {
            return Oh.spellParticle(
                "particles/econ/events/fall_2022/player/fall_2022_emblem_effect_player_ground_crack_darken.vpcf",
            );
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (BD.rootOnlyStates ??= { [ModifierState.ROOTED]: true });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_meepo_pack_clone")
    class modifier_ot_oh_meepo_pack_clone extends BaseModifier {
        private readonly ransackCredit = new HealCredit(this);
        private poofDmg = 0;
        private rad = 375;
        private ransackHeal = 0;
        private expiryRootDur = 0.75;
        private detonated = false;
        private watchedAnchor: CDOTA_BaseNPC | undefined;
        private watchedCaster: CDOTA_BaseNPC | undefined;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params?: { pd?: number; r?: number; rh?: number; erd?: number; tgt?: number }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.poofDmg = params?.pd ?? Oh.special(ab, "poof_damage");
            this.rad = params?.r ?? Int.sv(ab, "radius", 375);
            this.ransackHeal = params?.rh ?? Oh.special(ab, "ransack_heal");
            this.expiryRootDur = params?.erd ?? Int.sv(ab, "root_dur", 0.75);
            this.detonated = false;

            const u = this.GetParent();
            const caster = this.GetCaster();
            const hub = Tw.getItemEventHub();
            if (u !== undefined && !u.IsNull()) {
                if (params?.tgt !== undefined && params.tgt > 0) {
                    const initTgt = EntIndexToHScript(params.tgt as EntityIndex) as CDOTA_BaseNPC | undefined;
                    Int.focusSummonOnTarget(u, initTgt);
                }
                if (hub !== undefined) {
                    hub.subscribeSource(u, "ON_ATTACK_LANDED", this, this.onCloneAttack, true);
                }
            }
            if (caster !== undefined && !caster.IsNull() && hub !== undefined) {
                const anchor = Oh.resolveTangibleAllyAnchor(caster);
                if (!anchor.IsNull()) {
                    this.watchedAnchor = anchor;
                    hub.subscribeSource(anchor, "ON_ATTACK_LANDED", this, this.onOwnerAttack, true);
                    hub.subscribeSource(anchor, "ON_ABILITY_FULLY_CAST", this, this.onOwnerSpellCast, true);
                    hub.subscribeTarget(anchor, "ON_DEATH", this, this.onAnchorDeath);
                }
                if (caster !== anchor) {
                    this.watchedCaster = caster;
                    hub.subscribeSource(caster, "ON_ABILITY_FULLY_CAST", this, this.onOwnerSpellCast, true);
                }
            }
        }
        private onOwnerAttack(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            Int.focusSummonOnTarget(this.GetParent(), params.target);
        }
        private onAnchorDeath(): void {
            if (!Tw.IS_SRV) return;
            this.detonated = true;
            const u = this.GetParent();
            if (u !== undefined && !u.IsNull()) {
                Oh.acquireNoDraw(u, "overhaul_remove");
                Oh.getRosterBridgeLazy()?.safeRemoveEntity(u);
            }
            if (!this.IsNull()) this.Destroy();
        }
        private onOwnerSpellCast(params: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || params?.ability === undefined || params.ability.IsNull()) return;
            const abNm = params.ability.GetAbilityName();
            if (abNm !== "meepo_poof" && abNm !== "meepo_earthbind") return;
            const u = this.GetParent();
            const caster = this.GetCaster();
            if (u === undefined || u.IsNull() || !u.IsAlive() || caster === undefined || caster.IsNull()) return;
            const pos = u.GetAbsOrigin();
            const ab = this.GetAbility();
            if (abNm === "meepo_poof") {
                const castPoof = params.ability.GetSpecialValueFor("poof_damage");
                const echoDmg = (castPoof > 0 ? castPoof : this.poofDmg) * 0.5;
                Oh.burstFx({
                    path: "particles/econ/items/meepo/meepo_colossal_crystal_chorus/meepo_divining_rod_poof_end_ring_warp.vpcf",
                    pos,
                    owner: caster,
                    extraPosCps: [1],
                });
                Tw.getItemEventHub()?.emitCombatSound("Hero_Meepo.Poof.End00", u, 0.12, 3);
                const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, this.rad, true);
                for (let i = 0; i < enemies.length; i++) {
                    Oh.dealOverhaulSpellDamage(caster, enemies[i], ab, echoDmg, DamageTypes.MAGICAL);
                }
            } else {
                const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, 550, true);
                const best = Oh.pickClosestEnemy(enemies, pos.x, pos.y);
                if (best !== undefined && !best.IsNull() && best.IsAlive()) {
                    applyMeepoEarthbind(caster, ab, best, 1.25);
                }
            }
        }
        private onCloneAttack(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
            const u = this.GetParent();
            const caster = this.GetCaster();
            if (
                u === undefined ||
                u.IsNull() ||
                caster === undefined ||
                caster.IsNull() ||
                params.target.GetTeamNumber() === u.GetTeamNumber() ||
                params.target.IsBuilding()
            ) {
                return;
            }
            const ab = this.GetAbility();
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            Int.healUnit(anchor, ab, this.ransackHeal, this.ransackCredit);
            Int.healUnit(u, ab, this.ransackHeal, this.ransackCredit);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const u = this.GetParent();
            const hub = Tw.getItemEventHub();
            hub?.unsubscribeMod(u, this);
            if (this.watchedAnchor !== undefined && !this.watchedAnchor.IsNull()) {
                hub?.unsubscribeMod(this.watchedAnchor, this);
            }
            if (this.watchedCaster !== undefined && !this.watchedCaster.IsNull()) {
                hub?.unsubscribeMod(this.watchedCaster, this);
            }
            this.watchedAnchor = undefined;
            this.watchedCaster = undefined;
            if (this.detonated) return;
            this.detonated = true;
            const caster = this.GetCaster();
            if (
                u === undefined ||
                u.IsNull() ||
                caster === undefined ||
                caster.IsNull() ||
                !Int.isCombatActive(caster)
            ) {
                return;
            }
            const ab = this.GetAbility();
            const pos = u.GetAbsOrigin();
            Oh.burstFx({
                path: "particles/econ/items/meepo/meepo_diggers_divining_rod/meepo_divining_rod_poof_end.vpcf",
                pos,
                owner: caster,
            });
            Tw.getItemEventHub()?.emitCombatSound("Hero_Meepo.Poof.End00", caster, 0.12, 3);
            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, this.rad, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                Oh.dealOverhaulSpellDamage(caster, e, ab, this.poofDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive() && this.expiryRootDur > 0) {
                    applyMeepoEarthbind(caster, ab, e, this.expiryRootDur);
                }
            }
        }
    }
}

// ============================================================================
// GROUP 6: Lone Druid True Form Hook, Earth Spirit (Crush KF + Shard, Auto-Remnant KF), Kez (Stance Resonance RD)
// ============================================================================

function registerBatchDGroup6(): void {
    // ------------------------------------------------------------------------
    // Lone Druid True Form retains its native cosmetic lifecycle.
    // ------------------------------------------------------------------------
    @registerModifier(MOD_FILE, "modifier_ot_overhaul_ld_true_form_skin")
    class modifier_ot_overhaul_ld_true_form_skin extends BaseModifier {
        private lastTrueForm = false;
        private wakeUntil = 0;
        private thinkRate = -1;
        private hiddenChildProps: CBaseEntity[] = [];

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
        GetPriority(): ModifierPriority {
            return ModifierPriority.SUPER_ULTRA;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BD.ldSkinFuncs ??= [ModifierFunction.MODEL_CHANGE]);
        }
        GetModifierModelChange(): string {
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull() && p.HasModifier("modifier_lone_druid_true_form")) {
                const base = "models/heroes/lone_druid/true_form.vmdl";
                return summonModel(base, base);
            }
            return "";
        }
        private syncHumanoidWearablesVisibility(parent: CDOTA_BaseNPC, hide: boolean): void {
            const [okNd, ndModRaw] = pcall(BD_FFI.srvRequire, "core.nodraw_lease");
            const ndMod = okNd
                ? (ndModRaw as {
                      acquireNoDraw?: (ent: CBaseEntity | undefined, reason: string) => void;
                      releaseNoDraw?: (ent: CBaseEntity | undefined, reason: string) => void;
                  })
                : undefined;
            if (hide) {
                const pIdx = Oh.entIdxOf(parent);
                const dresserSoA = (globalThis as unknown as {
                    __otDresserSoA?: { attachedProps?: Record<number, CBaseEntity[] | undefined> };
                }).__otDresserSoA;
                const managedArr = pIdx >= 0 ? dresserSoA?.attachedProps?.[pIdx] : undefined;
                const hasTransformSync = parent.HasModifier("modifier_ot_transform_cosmetic_sync");
                let child = parent.FirstMoveChild();
                while (child !== undefined && !child.IsNull()) {
                    const cls = child.GetClassname();
                    if (cls === "prop_dynamic" || cls === "dota_item_wearable") {
                        const isDresserProp =
                            hasTransformSync && managedArr !== undefined && managedArr.indexOf(child) >= 0;
                        if (!isDresserProp) {
                            if (ndMod?.acquireNoDraw !== undefined) {
                                ndMod.acquireNoDraw(child, "true_form");
                            } else {
                                child.AddEffects(EntityEffects.EF_NODRAW);
                            }
                            if (this.hiddenChildProps.indexOf(child) < 0) {
                                this.hiddenChildProps.push(child);
                            }
                        }
                    }
                    child = child.NextMovePeer();
                }
            } else {
                for (let i = 0; i < this.hiddenChildProps.length; i++) {
                    const child = this.hiddenChildProps[i];
                    if (child !== undefined && !child.IsNull()) {
                        if (ndMod?.releaseNoDraw !== undefined) {
                            ndMod.releaseNoDraw(child, "true_form");
                        } else {
                            child.RemoveEffects(EntityEffects.EF_NODRAW);
                        }
                    }
                }
                this.hiddenChildProps = [];
                const dresser = Int.getDresserLazy();
                dresser?.reassertDressedHeroVisuals?.(parent);
            }
            const syncMod = parent.FindModifierByName("modifier_ot_transform_cosmetic_sync") as
                | { wakeForTransform?: (sec?: number) => void }
                | undefined;
            syncMod?.wakeForTransform?.(0.8);
        }
        private onTransformCast(params: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV) return;
            const ab = params?.ability;
            if (ab === undefined || ab.IsNull()) return;
            const nm = ab.GetAbilityName();
            if (nm !== "lone_druid_true_form" && nm !== "lone_druid_druid_form") return;
            this.wakeUntil = math.max(this.wakeUntil, GameRules.GetGameTime() + 3.0);
            if (this.thinkRate !== 0.1) {
                this.thinkRate = 0.1;
                this.StartIntervalThink(0.1);
            }
            this.OnIntervalThink();
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.lastTrueForm = false;
            this.wakeUntil = 0;
            this.thinkRate = -1;
            const parent = this.GetParent();
            if (parent !== undefined && !parent.IsNull()) {
                Tw.getItemEventHub()?.subscribeSource(parent, "ON_ABILITY_FULLY_CAST", this, this.onTransformCast, true);
            }
            this.OnIntervalThink();
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const parent = this.GetParent();
            if (parent === undefined || parent.IsNull()) {
                this.thinkRate = -1;
                this.StartIntervalThink(-1);
                return;
            }
            const curTf = parent.HasModifier("modifier_lone_druid_true_form");
            if (curTf !== this.lastTrueForm) {
                this.lastTrueForm = curTf;
                this.syncHumanoidWearablesVisibility(parent, curTf);
            }
            const wantRate = curTf ? 0.25 : GameRules.GetGameTime() < this.wakeUntil ? 0.1 : -1;
            if (wantRate !== this.thinkRate) {
                this.thinkRate = wantRate;
                this.StartIntervalThink(wantRate);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const parent = this.GetParent();
            Tw.getItemEventHub()?.unsubscribeMod(parent, this);
            if (this.lastTrueForm && parent !== undefined && !parent.IsNull()) {
                this.syncHumanoidWearablesVisibility(parent, false);
            }
            this.hiddenChildProps = [];
        }
    }
    Oh.registerIntrinsicOverhaulHook("lone_druid_true_form", "modifier_ot_overhaul_ld_true_form_skin");

    // ------------------------------------------------------------------------
    // 11. EARTH SPIRIT — `ot_earth_spirit_geomagnetic_grip` (`earth_spirit_geomagnetic_crush` KF + Shard)
    // ------------------------------------------------------------------------

    @registerAbility("ot_earth_spirit_geomagnetic_grip")
    class ot_earth_spirit_geomagnetic_grip extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 260);
        }
        GetCooldown(level: number): number {
            const base = super.GetCooldown(level);
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && Int.hasShard(caster)) {
                return math.max(1.5, base - Int.sv(this, "shard_cd_reduction", 3.0));
            }
            return base;
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const pos = GetGroundPosition(Int.resolvePos(target, cursor, origin), caster);

            const radius = Int.sv(this, "radius", 260);
            const baseDmg = Oh.special(this, "damage");
            const baseSilDur = Int.sv(this, "silence_duration", 2.0);
            const pullDist = Int.sv(this, "pull_distance", 220);
            const baseSpeed = Int.sv(this, "pull_speed", 1200);
            const baseBarrier = Oh.special(this, "ally_barrier");
            const barrierDur = Int.sv(this, "barrier_duration", 5.0);
            const shatterDmgPct = Int.sv(this, "bonus_dmg_pct", 25);
            const shatterSilAdd = Int.sv(this, "silence_dur", 1.0);
            const hasShard = Int.hasShard(caster);
            const speed = hasShard ? baseSpeed * (1.0 + Int.sv(this, "speed_bonus", 40) * 0.01) : baseSpeed;
            const allyBarrier = hasShard ? baseBarrier * (Int.sv(this, "ally_barrier_pct", 150) * 0.01) : baseBarrier;

            // Shatter ONLY allied Stone Remnants (team check prevents deleting enemy remnants!).
            let shatteredStone = false;
            const myTeam = caster.GetTeamNumber();
            const stones = Entities.FindAllByClassnameWithin(
                "npc_dota_earth_spirit_stone",
                pos,
                radius + 120,
            ) as unknown as CDOTA_BaseNPC[];
            const br = Oh.getRosterBridgeLazy();
            for (let i = 0; i < stones.length; i++) {
                const st = stones[i];
                if (
                    st !== undefined &&
                    !st.IsNull() &&
                    typeof st.IsAlive === "function" &&
                    st.IsAlive() &&
                    st.GetTeamNumber() === myTeam &&
                    (st.HasModifier("modifier_earth_spirit_stone_thinker") ||
                        st.HasModifier("modifier_ot_oh_es_stone_remnant"))
                ) {
                    shatteredStone = true;
                    Oh.burstFx({
                        path: "particles/econ/items/earth_spirit/earth_spirit_ti6_boulder/espirit_ti6_rollingboulder_destroy.vpcf",
                        pos: st.GetAbsOrigin(),
                        owner: caster,
                        extraPosCps: [4],
                    });
                    Oh.acquireNoDraw(st, "overhaul_remove");
                    br?.safeRemoveEntity(st);
                }
            }
            const dmg = shatteredStone ? baseDmg * (1.0 + shatterDmgPct * 0.01) : baseDmg;
            const silDur = shatteredStone ? baseSilDur + shatterSilAdd : baseSilDur;

            let dx = origin.x - pos.x;
            let dy = origin.y - pos.y;
            let dist = math.sqrt(dx * dx + dy * dy);
            if (dist < 40) {
                const fwd = caster.GetForwardVector();
                dx = -fwd.x;
                dy = -fwd.y;
                dist = 240;
            }
            const ux = dx / math.max(1, dist);
            const uy = dy / math.max(1, dist);

            Tw.getItemEventHub()?.emitCombatSound("Hero_EarthSpirit.GeomagneticGrip.Cast", caster, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/earth_spirit/earth_spirit_ti6_boulder/espirit_ti6_rollingboulder_stone.vpcf",
                pos,
                owner: caster,
                extraPosCps: [3],
            });

            // 0 Hz C++ Linear Projectile from cursor back to caster (fixes 25 Hz polling AND 0.5s visual desync!).
            Oh.launchOverhaulLinearProj({
                caster,
                ability: this,
                effectName:
                    "particles/econ/items/earth_spirit/earth_spirit_ti6_boulder/espirit_ti6_rollingboulder_trail_dark.vpcf",
                origin: Vector(pos.x, pos.y, pos.z + 32),
                dirX: ux,
                dirY: uy,
                distance: math.max(180, dist),
                speed,
                startWidth: radius,
                endWidth: radius,
                dmg,
                dmgType: DamageTypes.MAGICAL,
                auxA: silDur,
                auxB: pullDist,
                onHit: (hit, _loc, slot) => {
                    if (hit === undefined || hit.IsNull() || !hit.IsAlive() || slot.caster === undefined || slot.caster.IsNull()) {
                        return false;
                    }
                    const c = slot.caster;
                    Oh.dealOverhaulSpellDamage(c, hit, slot.ability, slot.dmg, DamageTypes.MAGICAL);
                    Oh.burstFx({
                        path: "particles/econ/items/earth_spirit/earth_spirit_ti6_boulder/espirit_ti6_rollingboulder_impact.vpcf",
                        pos: hit.GetAbsOrigin(),
                        owner: c,
                        extraPosCps: [4],
                    });
                    if (!hit.IsNull() && hit.IsAlive() && !hit.IsMagicImmune()) {
                        hit.AddNewModifier(c, slot.ability, "modifier_silence", {
                            duration: Tw.scaleEnemyDebuffDur(c, hit, slot.auxA),
                        });
                        const ep = hit.GetAbsOrigin();
                        const co = c.GetAbsOrigin();
                        const toX = co.x - ep.x;
                        const toY = co.y - ep.y;
                        const dOrg = math.sqrt(toX * toX + toY * toY);
                        const effPull = math.min(slot.auxB, math.max(0, dOrg - 90));
                        if (effPull > 20) {
                            const pux = dOrg > 1 ? toX / dOrg : ux;
                            const puy = dOrg > 1 ? toY / dOrg : uy;
                            Int.knockbackEnemy(c, slot.ability, hit, ep.x - pux * 100, ep.y - puy * 100, ep.z, effPull, 0.3, 25);
                        }
                    }
                    return false;
                },
            });

            // Arrival shatter burst & corridor barrier synchronized with projectile arrival time.
            const travelSec = math.max(0.08, math.max(180, dist) / math.max(200, speed));
            Oh.scheduleOverhaulTimer(travelSec, () => {
                if (caster.IsNull() || this.IsNull()) return undefined;
                const endPos = caster.GetAbsOrigin();
                Tw.getItemEventHub()?.emitCombatSound("Hero_EarthSpirit.GeomagneticGrip.Target", caster, 0.15, 2);
                Oh.burstFx({
                    path: "particles/econ/items/earth_spirit/earth_spirit_ti6_boulder/espirit_ti6_rollingboulder_destroy.vpcf",
                    pos: endPos,
                    owner: caster,
                    extraPosCps: [4],
                });
                return undefined;
            });

            const mid = Vector((pos.x + origin.x) * 0.5, (pos.y + origin.y) * 0.5, pos.z);
            const searchRad = dist * 0.5 + radius + 50;
            const rSq = radius * radius;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const allies = Int.findTangibleAllies(myTeam, mid, searchRad);
            let hitAnchor = false;
            for (let i = 0; i < allies.length; i++) {
                const a = allies[i];
                const ap = a.GetAbsOrigin();
                if (a === anchor || Int.distSqPointToSeg(ap.x, ap.y, pos.x, pos.y, origin.x, origin.y) <= rSq) {
                    if (a === anchor) hitAnchor = true;
                    Oh.applyOverhaulAllBarrier(a, caster, this, allyBarrier, barrierDur);
                }
            }
            if (!hitAnchor && !anchor.IsNull() && anchor.IsAlive() && !Oh.isUnitDefeatedOrDead(anchor)) {
                Oh.applyOverhaulAllBarrier(anchor, caster, this, allyBarrier, barrierDur);
            }
        }
    }

    // ------------------------------------------------------------------------
    // 12. EARTH SPIRIT — `earth_spirit_auto_remnant` (Intrinsic Hook KF)
    // ------------------------------------------------------------------------

    @registerModifier(MOD_FILE, "modifier_ot_oh_es_stone_remnant")
    class modifier_ot_oh_es_stone_remnant extends BaseModifier {
        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            const _lifeRef = Oh.getOverhaulVal(this.GetAbility(), "earth_spirit_auto_remnant", "remnant_lifetime");
            const pos = p.GetAbsOrigin();
            const stone = Oh.createSpellParticle(
                "particles/econ/items/earth_spirit/earth_spirit_ti6_boulder/espirit_ti6_rollingboulder_trail_char.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                p,
            );
            ParticleManager.SetParticleControlEnt(stone, 3, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
            ParticleManager.SetParticleControl(stone, 6, Vector(1, 0, 0));
            this.AddParticle(stone, false, false, -1, false, false);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (BD.esStoneStates ??= {
                [ModifierState.INVULNERABLE]: true,
                [ModifierState.UNSELECTABLE]: true,
                [ModifierState.NO_HEALTH_BAR]: true,
                [ModifierState.NO_UNIT_COLLISION]: true,
                [ModifierState.NOT_ON_MINIMAP]: true,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_es_auto_remnant")
    class modifier_ot_oh_es_auto_remnant extends BaseModifier {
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
                hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onCastEvent, true);
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BD.esHookFuncs ??= [ModifierFunction.ON_ABILITY_START]);
        }
        OnAbilityStart(params: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || params.unit !== p) return;
            this.tryEnsureRemnant(p, params.ability);
        }
        private onCastEvent(params: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            this.tryEnsureRemnant(p, params.ability);
        }
        private tryEnsureRemnant(p: CDOTA_BaseNPC, castAb: CDOTABaseAbility | undefined): void {
            if (
                castAb === undefined ||
                castAb.IsNull() ||
                !p.IsAlive() ||
                p.IsIllusion() ||
                p.PassivesDisabled() ||
                !Oh.isActiveCombatOrFreePractice(p)
            ) {
                return;
            }
            const nm = castAb.GetAbilityName();
            if (
                nm !== "earth_spirit_boulder_smash" &&
                nm !== "earth_spirit_rolling_boulder" &&
                nm !== "earth_spirit_magnetize"
            ) {
                return;
            }
            const org = p.GetAbsOrigin();
            const cTgt = castAb.GetCursorTarget();
            // Skip auto-remnant on unit-targeted melee Boulder Smash enemy kicks so we don't intercept the kick!
            if (
                nm === "earth_spirit_boulder_smash" &&
                cTgt !== undefined &&
                !cTgt.IsNull() &&
                cTgt.GetTeamNumber() !== p.GetTeamNumber()
            ) {
                const tp = cTgt.GetAbsOrigin();
                if ((tp.x - org.x) * (tp.x - org.x) + (tp.y - org.y) * (tp.y - org.y) <= 260 * 260) {
                    return;
                }
            }

            const pIdx = Oh.entIdxOf(p);
            const now = GameRules.GetGameTime();
            if (pIdx >= 0 && now - (BD.esRemnantLastAt[pIdx] ?? -99) < 0.6) return;

            const stoneAb = p.FindAbilityByName("earth_spirit_stone_caller") ?? this.GetAbility() ?? castAb;
            const searchRad = Oh.getOverhaulVal(stoneAb, "earth_spirit_auto_remnant", "search_radius");
            const life = Oh.getOverhaulVal(stoneAb, "earth_spirit_auto_remnant", "remnant_lifetime");
            const maxLive = math.max(1, math.floor(Oh.getOverhaulVal(stoneAb, "earth_spirit_auto_remnant", "max_charges")));
            const myTeam = p.GetTeamNumber();

            const existing = Entities.FindAllByClassnameWithin(
                "npc_dota_earth_spirit_stone",
                org,
                searchRad > 0 ? searchRad : 240,
            ) as unknown as CDOTA_BaseNPC[];
            for (let i = 0; i < existing.length; i++) {
                const st = existing[i];
                if (
                    st !== undefined &&
                    !st.IsNull() &&
                    typeof st.IsAlive === "function" &&
                    st.IsAlive() &&
                    st.GetTeamNumber() === myTeam &&
                    (st.HasModifier("modifier_earth_spirit_stone_thinker") ||
                        st.HasModifier("modifier_ot_oh_es_stone_remnant"))
                ) {
                    return;
                }
            }

            // FIFO cap live auto-remnants per caster at maxLive (prevents stop-cancel 'S' flood exploit!).
            if (pIdx >= 0) {
                BD.esRemnantLastAt[pIdx] = now;
                let liveList = BD.esAutoRemnantsByEnt[pIdx];
                if (liveList === undefined) {
                    liveList = [];
                    BD.esAutoRemnantsByEnt[pIdx] = liveList;
                }
                const kept: CDOTA_BaseNPC[] = [];
                for (let i = 0; i < liveList.length; i++) {
                    const st = liveList[i];
                    if (st !== undefined && !st.IsNull() && typeof st.IsAlive === "function" && st.IsAlive()) {
                        kept.push(st);
                    }
                }
                while (kept.length >= maxLive) {
                    const oldest = kept.shift();
                    if (oldest !== undefined) Oh.safeRemoveOverhaulUnit(oldest);
                }
                BD.esAutoRemnantsByEnt[pIdx] = kept;
            }

            const cPos = cTgt !== undefined && !cTgt.IsNull() ? cTgt.GetAbsOrigin() : castAb.GetCursorPosition();
            let dx = cPos !== undefined ? cPos.x - org.x : 0;
            let dy = cPos !== undefined ? cPos.y - org.y : 0;
            const dLen = math.sqrt(dx * dx + dy * dy);
            if (dLen < 10) {
                const fwd = p.GetForwardVector();
                dx = fwd.x;
                dy = fwd.y;
            } else {
                dx /= dLen;
                dy /= dLen;
            }
            const sp = GetGroundPosition(Vector(org.x + dx * 100, org.y + dy * 100, org.z), p);
            const effLife = life > 0 ? life : 12.0;
            const stone = CreateUnitByName("npc_dota_earth_spirit_stone", sp, false, p, p, myTeam);
            if (stone !== undefined && !stone.IsNull()) {
                Oh.registerTransientOverhaulEntity(stone);
                if (pIdx >= 0) BD.esAutoRemnantsByEnt[pIdx]?.push(stone);
                stone.AddNewModifier(p, stoneAb, "modifier_earth_spirit_stone_thinker", { duration: effLife });
                if (!stone.HasModifier("modifier_earth_spirit_stone_thinker")) {
                    stone.AddNewModifier(p, stoneAb, "modifier_ot_oh_es_stone_remnant", { duration: effLife });
                }
                // Safe timed cleanup (avoids modifier_kill ON_DEATH event noise).
                Oh.scheduleOverhaulTimer(effLife, () => {
                    if (!stone.IsNull()) Oh.safeRemoveOverhaulUnit(stone);
                    return undefined;
                });
                const _radRef = Oh.getOverhaulVal(stoneAb, "earth_spirit_auto_remnant", "search_radius");
                Oh.burstFx({
                    path: "particles/units/heroes/hero_earth_spirit/espirit_spawn_ground.vpcf",
                    pos: sp,
                    owner: p,
                });
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }
    Oh.registerIntrinsicOverhaulHook(
        "earth_spirit_stone_caller",
        "modifier_ot_oh_es_auto_remnant",
        "earth_spirit_auto_remnant",
    );
    Oh.registerIntrinsicOverhaulHook(
        "earth_spirit_boulder_smash",
        "modifier_ot_oh_es_auto_remnant",
        "earth_spirit_auto_remnant",
    );
    Oh.registerIntrinsicOverhaulHook(
        "earth_spirit_rolling_boulder",
        "modifier_ot_oh_es_auto_remnant",
        "earth_spirit_auto_remnant",
    );
    Oh.registerIntrinsicOverhaulHook(
        "earth_spirit_magnetize",
        "modifier_ot_oh_es_auto_remnant",
        "earth_spirit_auto_remnant",
    );

    // ------------------------------------------------------------------------
    // 13. KEZ — `kez_auto_stance_weaver` (Dual-Discipline Stance Resonance RD)
    // ------------------------------------------------------------------------

    @registerModifier(MOD_FILE, "modifier_ot_oh_kez_parry_guard")
    class modifier_ot_oh_kez_parry_guard extends BaseModifier {
        private drPct = 35;
        private readonly txScratch: { dr: number } = { dr: 35 };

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
            return "kez_shodo_sai";
        }
        OnCreated(params?: { dr?: number }): void {
            this.drPct = params?.dr ?? 35;
            if (!Tw.IS_SRV) return;
            this.SetHasCustomTransmitterData(true);
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                Tw.getItemEventHub()?.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onParryHit, false);
            }
            this.SendBuffRefreshToClients();
        }
        OnRefresh(params?: { dr?: number }): void {
            if (params?.dr !== undefined) this.drPct = params.dr;
            if (Tw.IS_SRV) this.SendBuffRefreshToClients();
        }
        AddCustomTransmitterData(): { dr: number } {
            this.txScratch.dr = this.drPct;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data: { dr?: number }): void {
            data = unpackNumbers(data);
            if (data?.dr !== undefined) this.drPct = data.dr;
        }
        private onParryHit(ev: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || ev === undefined || (ev.damage ?? 0) <= 0) return;
            this.Destroy();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BD.kezParryFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierIncomingDamage_Percentage(): number {
            return -this.drPct;
        }
        OnTooltip(): number {
            return this.drPct;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_kez_sai_mark")
    class modifier_ot_oh_kez_sai_mark extends BaseModifier {
        private thirdLv = 1;
        private hasShard = false;
        private stunDur = 0.5;
        private consumed = false;
        private armedAt = -1;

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
            return "kez_shodo_sai";
        }
        private readMarkParams(params?: { lv?: number; shard?: number; sd?: number }): void {
            if (params?.lv !== undefined) {
                this.thirdLv = math.max(1, math.min(4, math.floor(params.lv)));
            }
            if (params?.shard !== undefined) {
                this.hasShard = params.shard !== 0;
            }
            if (params?.sd !== undefined) {
                this.stunDur = params.sd;
            }
            this.consumed = false;
            if (Tw.IS_SRV) {
                this.armedAt = GameRules.GetGameTime();
            }
        }
        OnCreated(params?: { lv?: number; shard?: number; sd?: number }): void {
            this.readMarkParams(params);
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const _markDurRef = Oh.getOverhaulVal(this.GetAbility(), "kez_auto_stance_weaver", "mark_duration");
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/events/diretide_2020/emblem/fall20_emblem_effect_attachments_red.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControlEnt(fx, 3, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                ParticleManager.SetParticleControl(fx, 5, Vector(math.max(1.5, this.GetDuration()), 0, 0));
                this.AddParticle(fx, false, false, -1, false, false);
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.subscribeTarget(p, "ON_ATTACK_LANDED", this, this.onVictimAttacked, true);
                    hub.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onVictimDamaged, false);
                }
            }
        }
        OnRefresh(params?: { lv?: number; shard?: number; sd?: number }): void {
            this.readMarkParams(params);
        }
        private detonateMark(attacker: CDOTA_BaseNPC): void {
            if (this.consumed || GameRules.GetGameTime() <= this.armedAt) return;
            const victim = this.GetParent();
            if (victim === undefined || victim.IsNull() || !victim.IsAlive()) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (attacker !== caster && attacker !== anchor) return;

            this.consumed = true;
            const ab = this.GetAbility();
            let rawAtk = caster.GetAverageTrueAttackDamage(victim);
            if (rawAtk <= 0 && anchor !== caster) {
                rawAtk = anchor.GetAverageTrueAttackDamage(victim) * 0.5;
            }
            const bonusCritPct = 25 * this.thirdLv + (this.hasShard ? 50 : 0);
            const bonusDmg = math.max(0, rawAtk * (bonusCritPct * 0.01));
            const effStun = this.stunDur + 0.08 * this.thirdLv + (this.hasShard ? 0.15 : 0);

            Tw.getItemEventHub()?.emitCombatSound("Hero_Kez.Sai.Proc", victim, 0.1, 3);
            const _critRef = Oh.getOverhaulVal(ab, "kez_auto_stance_weaver", "stun_dur");
            Oh.burstFx({
                path: "particles/units/heroes/hero_kez/kez_sai_ultimate_crit.vpcf",
                ent: victim,
                owner: caster,
                cp1Hitloc: victim,
                extraPosCps: [6, 10],
            });
            // Precision armor-piercing physical crit strike (NO_SPELL_AMPLIFICATION).
            Oh.dealOverhaulSpellDamage(
                caster,
                victim,
                ab,
                bonusDmg,
                DamageTypes.PURE,
                DamageFlag.NO_SPELL_AMPLIFICATION,
            );
            if (!victim.IsNull() && victim.IsAlive() && !victim.IsMagicImmune() && !caster.IsNull()) {
                const liveAb = ab !== undefined && !ab.IsNull() ? ab : undefined;
                victim.AddNewModifier(caster, liveAb, "modifier_stunned", {
                    duration: Tw.scaleEnemyDebuffDur(caster, victim, effStun),
                });
            }
            if (!this.IsNull()) {
                this.Destroy();
            }
        }
        private onVictimAttacked(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || this.consumed || params === undefined || params.attacker === undefined || params.attacker.IsNull()) {
                return;
            }
            this.detonateMark(params.attacker);
        }
        private onVictimDamaged(params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || this.consumed || params === undefined || params.attacker === undefined || params.attacker.IsNull()) {
                return;
            }
            if ((params.damage ?? 0) <= 0 || params.inflictor === undefined || params.inflictor.IsNull()) {
                return;
            }
            // Ignore item DoTs and passive katana/switch procs.
            if (params.inflictor.IsItem()) return;
            const infName = params.inflictor.GetAbilityName();
            if (infName === "kez_switch_weapons" || infName === "kez_kazurai_katana") return;
            this.detonateMark(params.attacker);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_kez_stance_weaver")
    class modifier_ot_oh_kez_stance_weaver extends BaseModifier {
        private readonly ruptureCredit = new HealCredit(this);
        private atkCount = 0;
        private armedDiscipline = 0; // 0 = unarmed, 1 = Katana Resonance, 2 = Sai Resonance
        private nextDiscipline = 1;
        private lastArmAt = -99;
        private lastProcAt = -99;

        IsHidden(): boolean {
            return false;
        }
        IsBuff(): boolean {
            return true;
        }
        IsPermanent(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            const st = this.GetStackCount();
            if (st === 1) return "kez_kazurai_katana";
            if (st === 2) return "kez_shodo_sai";
            return "kez_switch_weapons";
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.atkCount = 0;
            this.armedDiscipline = 0;
            this.nextDiscipline = 1;
            this.lastArmAt = -99;
            this.lastProcAt = -99;
            this.SetStackCount(0);
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onSpellCast, true);
                hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
            }
        }
        private armNextDiscipline(now: number): void {
            if (this.armedDiscipline !== 0) return;
            this.armedDiscipline = this.nextDiscipline;
            this.nextDiscipline = this.nextDiscipline === 1 ? 2 : 1;
            this.lastArmAt = now;
            this.atkCount = 0;
            this.SetStackCount(this.armedDiscipline);
        }
        private onSpellCast(event: ModifierAbilityEvent & { otSynthetic?: boolean }): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            // Casting any genuine active ability OR switching weapon arms alternating Dual-Discipline Resonance!
            if (!Int.genuineOwnerSpell(p, event, "kez_switch_weapons")) return;
            const now = GameRules.GetGameTime();
            const icd = Int.ov(this.GetAbility(), "kez_auto_stance_weaver", "icd", 0.4);
            if (now - this.lastArmAt < icd) return;
            this.armNextDiscipline(now);
        }
        private onAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
            const p = this.GetParent();
            const target = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                p.IsIllusion() ||
                p.PassivesDisabled() ||
                target.GetTeamNumber() === p.GetTeamNumber() ||
                target.IsBuilding() ||
                target.IsInvulnerable()
            ) {
                return;
            }
            const ab = this.GetAbility();
            const now = GameRules.GetGameTime();
            const icd = Oh.getOverhaulVal(ab, "kez_auto_stance_weaver", "icd");
            if (now - this.lastProcAt < (icd > 0 ? icd : 0.4)) return;

            if (this.armedDiscipline === 0) {
                const need = math.max(1, math.floor(Oh.getOverhaulVal(ab, "kez_auto_stance_weaver", "attacks_per_weave")));
                this.atkCount += 1;
                if (this.atkCount < need) return;
                this.armNextDiscipline(now);
            }

            const disc = this.armedDiscipline;
            this.armedDiscipline = 0;
            this.lastProcAt = now;
            this.SetStackCount(0);

            const anchor = Oh.resolveTangibleAllyAnchor(p);
            const hasShard = Int.hasShard(p);
            const katanaAb = p.FindAbilityByName("kez_kazurai_katana");
            const saiAb = p.FindAbilityByName("kez_shodo_sai");
            let effThirdLv = 1;
            if (katanaAb !== undefined && !katanaAb.IsNull() && katanaAb.GetLevel() > 0) {
                effThirdLv = math.min(4, katanaAb.GetLevel());
            } else if (saiAb !== undefined && !saiAb.IsNull() && saiAb.GetLevel() > 0) {
                effThirdLv = math.min(4, saiAb.GetLevel());
            } else {
                const pLv = p.GetLevel();
                effThirdLv = pLv >= 14 ? 4 : pLv >= 9 ? 3 : pLv >= 4 ? 2 : 1;
            }

            const hub = Tw.getItemEventHub();
            const tPos = target.GetAbsOrigin();

            if (disc === 1) {
                // Discipline 1: Kazurai Katana Resonance — Frontal Slash AoE + Owned Bleed Rupture + Non-BKB Stun!
                const rad = Oh.getOverhaulVal(ab, "kez_auto_stance_weaver", "radius");
                const finDmg = Oh.getOverhaulVal(ab, "kez_auto_stance_weaver", "finisher_damage");
                const bleedCap = Oh.getOverhaulVal(ab, "kez_auto_stance_weaver", "bleed_damage_cap");
                const stunDur = Oh.getOverhaulVal(ab, "kez_auto_stance_weaver", "stun_dur");
                const effRad = rad > 0 ? rad : 280;

                hub?.emitCombatSound("Hero_Kez.RaptorDance.Katana.Slash", p, 0.12, 3);
                Oh.burstFx({
                    path: "particles/units/heroes/hero_kez/kez_sai_toss_impact.vpcf",
                    pos: tPos,
                    owner: p,
                    radiusCp: 1,
                    radius: effRad,
                    extraPosCps: [2],
                });
                Oh.burstFx({
                    path: "particles/econ/events/fall_2022/forcestaff/forcestaff_front_fall2022.vpcf",
                    pos: tPos,
                    owner: p,
                    extraPosCps: [3],
                });

                const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), tPos, effRad, false);
                let hitPrimary = false;
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    if (e === target) hitPrimary = true;
                    if (e === target || Tw.allowImpactFx(i)) {
                        const sparkDmg = Oh.getOverhaulVal(ab, "kez_auto_stance_weaver", "finisher_damage");
                        if (sparkDmg >= 0) {
                            Oh.burstFx({
                                path: "particles/units/heroes/hero_kez/kez_katana_bleed_hit_burst.vpcf",
                                pos: e.GetAbsOrigin(),
                                owner: p,
                            });
                        }
                    }
                    Oh.dealOverhaulSpellDamage(p, e, ab, finDmg, DamageTypes.PHYSICAL);
                }
                if (!hitPrimary && !target.IsNull() && target.IsAlive() && !target.IsInvulnerable()) {
                    Oh.dealOverhaulSpellDamage(p, target, ab, finDmg, DamageTypes.PHYSICAL);
                }

                if (!target.IsNull() && target.IsAlive() && !target.IsInvulnerable()) {
                    const rawAtk = math.max(0, p.GetAverageTrueAttackDamage(target));
                    const ruptureMult = hasShard ? 1.0 : 0.65;
                    const floorBurst = rawAtk * (0.18 + 0.08 * effThirdLv) * ruptureMult;
                    // Filter strictly by caster so another Kez's bleed is never consumed!
                    const bleedMod = target.FindModifierByNameAndCaster("modifier_kez_katana_bleed", p);
                    let ruptureDmg = floorBurst;
                    if (bleedMod !== undefined && !bleedMod.IsNull()) {
                        const stackedBurst = bleedMod.GetStackCount() * 1.5 * ruptureMult;
                        if (stackedBurst > ruptureDmg) ruptureDmg = stackedBurst;
                        bleedMod.Destroy();
                    }
                    if (bleedCap > 0) ruptureDmg = math.min(bleedCap, ruptureDmg);
                    const srcKatanaAb =
                        katanaAb !== undefined && !katanaAb.IsNull() && katanaAb.GetLevel() > 0 ? katanaAb : ab;
                    hub?.emitCombatSound("Hero_Kez.Katana.Impale.Start", target, 0.12, 3);
                    const _ruptureRef = Oh.getOverhaulVal(ab, "kez_auto_stance_weaver", "bleed_damage_cap");
                    Oh.burstFx({
                        path: "particles/econ/events/fall_2022/blink/blink_dagger_fall_2022_start_dark_under.vpcf",
                        pos: target.GetAbsOrigin(),
                        owner: p,
                    });
                    Oh.dealOverhaulSpellDamage(p, target, srcKatanaAb, ruptureDmg, DamageTypes.PHYSICAL);
                    if (hasShard && !anchor.IsNull() && anchor.IsAlive()) {
                        const lsMult = Oh.isHeroTargetEligible(target) ? 1.0 : 0.6;
                        Int.healUnit(anchor, srcKatanaAb, ruptureDmg * lsMult, this.ruptureCredit);
                    }
                    if (!target.IsNull() && target.IsAlive() && !target.IsMagicImmune()) {
                        target.AddNewModifier(p, srcKatanaAb, "modifier_stunned", {
                            duration: Tw.scaleEnemyDebuffDur(p, target, stunDur > 0 ? stunDur : 0.5),
                        });
                    }
                }
            } else {
                // Discipline 2: Shodo Sai Resonance — 1-Hit Parry Guard + Shodo Sai Armor-Piercing Crit Mark!
                const markDur = Oh.getOverhaulVal(ab, "kez_auto_stance_weaver", "mark_duration");
                const stunDur = Oh.getOverhaulVal(ab, "kez_auto_stance_weaver", "stun_dur");
                const drPct = Oh.getOverhaulVal(ab, "kez_auto_stance_weaver", "damage_reduction_pct");
                const parryDur = Oh.getOverhaulVal(ab, "kez_auto_stance_weaver", "buff_duration");

                if (!anchor.IsNull() && anchor.IsAlive()) {
                    anchor.AddNewModifier(p, ab, "modifier_ot_oh_kez_parry_guard", {
                        duration: parryDur > 0 ? parryDur : 1.5,
                        dr: drPct > 0 ? drPct : 35,
                    });
                }
                if (!target.IsNull() && target.IsAlive() && !target.IsInvulnerable()) {
                    hub?.emitCombatSound("Hero_Kez.Sai.Proc", target, 0.12, 3);
                    target.AddNewModifier(p, ab, "modifier_ot_oh_kez_sai_mark", {
                        duration: markDur > 0 ? markDur : 8.0,
                        lv: effThirdLv,
                        shard: hasShard ? 1 : 0,
                        sd: stunDur > 0 ? stunDur : 0.5,
                    });
                }
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }
    Oh.registerIntrinsicOverhaulHook(
        "kez_switch_weapons",
        "modifier_ot_oh_kez_stance_weaver",
        "kez_auto_stance_weaver",
    );
}

registerBatchDGroup1();
registerBatchDGroup2();
registerBatchDGroup3();
registerBatchDGroup4();
registerBatchDGroup5();
registerBatchDGroup6();
